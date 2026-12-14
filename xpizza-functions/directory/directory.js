'use strict';
// S7a-1 RESTAURANT DIRECTORY (BRIEF-5f-capp-directory r0 + r1/r2/r3; PLAN-capp-S7a r1 §1.2, r2 §1.2, r3 §3-5).
// ONE response schema, built FIELD BY FIELD from an explicit allowlist; a dependency matrix that tells "confirmed absent"
// from "read failed"; a full-body ETag ONLY when complete; a partial or failed build never answers 304.
//
// Every value has ONE server reader, injected (so this module holds no I/O of its own and is testable with fakes):
//   readRegistry()           → restaurantRegistry().readNow()  {ok, ids}            (failure ⇒ 503)
//   readPlatform()           → platform_config/customer_app (allowlisted) | null     (throw ⇒ 503)
//   activity(rid)            → catalog/public-menu.activityWithSource  {active, source, identity}  (throw ⇒ unavailable[])
//   loadSchedule(rid)        → schedule/load-schedule (S4 C′)  {valid, hours, cfg, source}  (throw ⇒ schedule unavailable)
//   readPresentation(rid)    → restaurants/{rid}/presentation | null                  (throw ⇒ degraded, partial)
//   pricingView(rid, id)     → the Sherpa delivery readers (wired later, on a base with the delivery modules):
//                              { fee:{state:'priced',from_cents}|{state:'none'|'invalid'}, promo:{free_delivery,label,basis?}|null,
//                                coverage_km:number|null }                           (throw ⇒ fee unavailable, partial)
// house ids are served UNFILTERED (no catalog dependency; the client MenuCache drops ids its loaded menu lacks).
//   offerFlag(rid)           → catalog/offers-serve offerFlagOf (3a) {offers:[…]} | null  (throw ⇒ absent; never partial)
// THE ONE-SCHEMA EXCEPTION (advisor 11-14): `offer` is the only entry key that may be ABSENT — added after the allowlist, and only when
// marketing offers are on and the store has a live offer, so with offers off the body and its ETag stay byte-identical (no null key, no
// representation bump). Shape { offers: [{ type, pct?, off_cents?, min_cents? }] } ≤ OFFER_MAX, re-allowlisted field by field here.
//   sponsored()              → marketing/sponsored-serve sponsoredOf (3a, Q6) {rid} | null  (throw ⇒ absent; never partial)
// THE SAME EXCEPTION, BODY-LEVEL (advisor 11-14): `sponsored: { rid }` — the week's «Patrocinado» branch — is the only BODY key that may be
// absent: added after the allowlist ONLY when the read names a rid that is one of THIS response's listed rows (the directory stays the ONE
// «listed» authority); off / none / unlisted / an outage ⇒ absent, so the body and its ETag stay byte-identical.
//   rewardsOn(rid)           → directory-deps: the restaurant's Sherpa-set `rewards` section is on (platform-config reader)  (throw ⇒ absent)
// THE SAME EXCEPTION, PER ROW (V-5, owner 11-27): `rewards: true` is present ONLY on a row whose section is on — off / unreadable ⇒ absent,
// so while every restaurant is off (launch) the body and its ETag stay byte-identical. Nothing of the economics is served.
//   merit()                  → merit/rewards-serve meritRewardsOf (3a, PLAN-merit-rewards-r4 §2.1/§2.2/§4) { ok, rows } — started with the
// registry read, awaited after the rows (one bounded, coalesced root read; a warm memo answers at once). DISPLAY only, never money:
//   · the order: a STABLE two-bucket partition — rows whose node has ranking_signal first, each bucket in reg.ids order (O(n));
//   · per row `merit: { badge?: true, section?: true }` — present ONLY when one is on (the V-5 pattern), so with no merit on anywhere
//     the body and its ETag stay byte-identical; the ETag follows the public body (a badge change changes it);
//   · unreadable (no last good within stale max): NO merit keys, plain reg.ids order, and `complete: false` (never stored, never 304).
const crypto = require('crypto');
const { SERVED_FIELDS, pickPresentation } = require('./presentation-shape');
const { toPublicSchedule } = require('../schedule/schedule-only');   // the SAME public schedule shape schedule_only serves

const REPRESENTATION_VERSION = 'directory-2';   // S-B step 4: + the per-store `ratings` entry field (capp-only; old adapters allowlist it out)
// the per-restaurant allowlist, in output order
const ENTRY_FIELDS = Object.freeze(['restaurant_id', 'name', 'kicker', 'unit', 'cuisines', 'logo_url', 'logo_wide', 'hero_url', 'asset_base',
  'branch', 'pickup_addr', 'coverage_km', 'hub_lat', 'hub_lng', 'eta_delivery_min', 'eta_pickup_min', 'payments', 'pickup',
  'schedule', 'schedule_state', 'fee', 'promo', 'order_id_prefix', 'house', 'meals', 'ratings', 'degraded']);
const BODY_FIELDS = Object.freeze(['representation_version', 'complete', 'platform', 'restaurants', 'unavailable']);
const FEE_STATES = new Set(['priced', 'none', 'invalid', 'unavailable']);

const OFFER_MAX = 10;
const amountOk = (v) => v === undefined || (Number.isSafeInteger(v) && v >= 0);   // pct / off_cents / min_cents: absent, or a whole number
const isStr = (v) => typeof v === 'string' && v.length > 0;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// the identity-sourced presentation (existing identity fields only; never the raw identity)
function identityFields(id) {
  return {
    name: isStr(id && id.display_name) ? id.display_name : (isStr(id && id.name) ? id.name : null),
    branch: isStr(id && id.location_name) ? id.location_name : null,
    pickup_addr: isStr(id && id.address_line) ? id.address_line : null,
    hub_lat: num(id && id.hub_lat),
    hub_lng: num(id && id.hub_lng),
  };
}
function feeOf(f) {
  if (!f || !FEE_STATES.has(f.state)) return { state: 'invalid' };
  if (f.state === 'priced') return Number.isInteger(f.from_cents) && f.from_cents >= 0 ? { state: 'priced', from_cents: f.from_cents } : { state: 'invalid' };
  return { state: f.state };
}
function promoOf(p) {
  if (!p || typeof p !== 'object') return null;
  return { free_delivery: p.free_delivery === true, label: typeof p.label === 'string' && p.label.length ? p.label : null, ...(p.basis === 'pricing' ? { basis: 'pricing' } : {}) };   // Q-D: basis only when the promo IS the quote's read (pricing-view.js); capp claims nothing else
}

// the store's offer hint, field by field (the flag's own shape, never trusted blind) ⇒ { offers } | null
function offerOf(flag) {
  if (!flag || typeof flag !== 'object' || !Array.isArray(flag.offers)) return null;
  const offers = [];
  for (const o of flag.offers.slice(0, OFFER_MAX)) {
    if (!o || typeof o !== 'object' || !isStr(o.type)) return null;
    if (!amountOk(o.pct) || !amountOk(o.off_cents) || !amountOk(o.min_cents)) return null;
    offers.push({ type: o.type, ...(o.pct !== undefined ? { pct: o.pct } : {}), ...(o.off_cents !== undefined ? { off_cents: o.off_cents } : {}),
      ...(o.min_cents !== undefined ? { min_cents: o.min_cents } : {}) });
  }
  return offers.length ? { offers } : null;
}

// S-B step 4 (advisor ruling 2026-11-02, directory only): the store's PUBLISHED social proof from public_stats/{rid} (the S-B producer's
// whole-doc, below-threshold-OMITTED projection), re-allowlisted field by field — counts only. Nothing present ⇒ null. A read failure
// is DEGRADED, never partial: an aggregate outage drops the badge, it never blocks or de-validates the directory (plan (b)).
function ratingsOf(doc) {
  if (!doc || typeof doc !== 'object') return null;
  const out = {};
  if (Number.isInteger(doc.rating_count) && doc.rating_count >= 10 && typeof doc.rating_avg === 'number' && doc.rating_avg >= 1 && doc.rating_avg <= 5) {
    out.rating_avg = doc.rating_avg; out.rating_count = doc.rating_count;
  }
  if (Number.isInteger(doc.pct_liked) && doc.pct_liked >= 0 && doc.pct_liked <= 100) out.pct_liked = doc.pct_liked;
  if (Number.isInteger(doc.repeatCustomers) && doc.repeatCustomers >= 25) out.repeat_customers = doc.repeatCustomers;
  if (Number.isFinite(doc.new_until)) out.new_until = doc.new_until;
  return Object.keys(out).length ? out : null;
}

async function buildEntry(rid, identity, deps) {
  let partial = false;
  const degraded = [];
  const row = { restaurant_id: rid, ...identityFields(identity) };
  for (const k of ['name', 'branch', 'pickup_addr', 'hub_lat', 'hub_lng']) if (row[k] === null) degraded.push(k);

  let pres = { fields: {}, invalid: [] };
  try { pres = pickPresentation(await deps.readPresentation(rid)); }
  catch (_) { partial = true; }
  for (const k of SERVED_FIELDS) {
    if (pres.fields[k] !== undefined) row[k] = pres.fields[k];
    else { row[k] = null; degraded.push(k); }
  }

  try {
    const s = await deps.loadSchedule(rid);
    if (s && s.valid) { row.schedule = toPublicSchedule(s); row.schedule_state = 'ok'; }
    else { row.schedule = null; row.schedule_state = 'unavailable'; }
    if (!s || s.source !== 'fresh') partial = true;      // a cache-sourced (or unknown-source) schedule ⇒ partial
  } catch (_) { row.schedule = null; row.schedule_state = 'unavailable'; partial = true; }

  try {
    const pv = await deps.pricingView(rid, identity);
    row.fee = feeOf(pv && pv.fee);
    row.promo = promoOf(pv && pv.promo);
    row.coverage_km = num(pv && pv.coverage_km);
    if (row.fee.state === 'unavailable') partial = true;
  } catch (_) { row.fee = { state: 'unavailable' }; row.promo = null; row.coverage_km = null; partial = true; }

  if (typeof deps.readStats === 'function') {
    try { row.ratings = ratingsOf(await deps.readStats(rid)); } catch (_) { row.ratings = null; degraded.push('ratings'); }
  } else row.ratings = null;

  row.degraded = [...new Set(degraded)].sort();
  const out = {};
  for (const k of ENTRY_FIELDS) out[k] = row[k] === undefined ? null : row[k];   // ONE schema: every allowlisted key, nothing else
  if (typeof deps.offerFlag === 'function') {   // …except the offer hint: present only when on (see the header)
    let offer = null;
    try { offer = offerOf(deps.offerFlag(rid)); } catch (_) { offer = null; }
    if (offer) out.offer = offer;
  }
  if (typeof deps.rewardsOn === 'function') {   // V-5: present only when on (see the header); never partial
    let on = false;
    try { on = (await deps.rewardsOn(rid)) === true; } catch (_) { on = false; }
    if (on) out.rewards = true;
  }
  return { row: out, partial };
}

// → { status: 200, body } | { status: 503 }
async function buildDirectory(deps) {
  let reg;
  try { reg = await deps.readRegistry(); } catch (_) { reg = null; }
  if (!reg || reg.ok !== true || !Array.isArray(reg.ids)) return { status: 503 };
  const meritP = typeof deps.merit === 'function' ? Promise.resolve().then(() => deps.merit()).catch(() => ({ ok: false })) : null;   // in parallel with the rows
  let platform;
  try { platform = await deps.readPlatform(); } catch (_) { return { status: 503 }; }
  let complete = true;
  const restaurants = []; const unavailable = [];
  for (const rid of reg.ids) {
    let act;
    try { act = await deps.activity(rid); } catch (_) { unavailable.push(rid); complete = false; continue; }
    // freshness FIRST (Codex directory r1 P2-4): a cache-served identity makes the response partial even when it leads to an
    // OMISSION — a cached inactive store during an outage must not let a stale full-body ETag answer 304.
    if (!act || act.source !== 'fresh') complete = false;
    if (!act || act.active !== true) continue;                 // inactive (or cannot tell) ⇒ never listed
    const { row, partial } = await buildEntry(rid, act.identity, deps);
    if (partial) complete = false;
    restaurants.push(row);
  }
  if (meritP) {   // …except the merit hint (see the header)
    const m = await meritP;
    if (m && m.ok === true && m.rows && typeof m.rows === 'object') {
      const ranked = []; const rest = [];
      for (const row of restaurants) {
        const node = Object.prototype.hasOwnProperty.call(m.rows, row.restaurant_id) ? m.rows[row.restaurant_id] : null;
        const merit = { ...(node && node.badge === true ? { badge: true } : {}), ...(node && node.section === true ? { section: true } : {}) };
        if (Object.keys(merit).length) row.merit = merit;
        (node && node.rank === true ? ranked : rest).push(row);
      }
      restaurants.splice(0, restaurants.length, ...ranked, ...rest);
    } else complete = false;
  }
  const body = { representation_version: REPRESENTATION_VERSION, complete, platform: platform === undefined ? null : platform, restaurants, unavailable };
  if (typeof deps.sponsored === 'function') {   // …except the sponsored hint (see the header): a listed rid only, exactly { rid }
    let sp = null;
    try { sp = deps.sponsored(); } catch (_) { sp = null; }
    if (sp && typeof sp === 'object' && isStr(sp.rid) && restaurants.some((r) => r.restaurant_id === sp.rid)) body.sponsored = { rid: sp.rid };
  }
  return { status: 200, body };
}

function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
const etagOf = (body) => `"${crypto.createHash('sha256').update(`${REPRESENTATION_VERSION} ${canonicalJson(body)}`).digest('hex')}"`;
function matchesEtag(header, etag) {   // the same semantics as index.js's getPublicMenu matcher (strong/weak, list, *)
  if (!header) return false;
  const c = String(header).split(',').map((s) => s.trim()).filter(Boolean);
  if (c.includes('*')) return true;
  const bare = (v) => v.replace(/^W\//, '');
  return c.some((x) => bare(x) === bare(etag));
}
// raw JSON write: res.end bypasses Express's automatic ETag, so a partial / failed body can never carry a validator
const sendJson = (res, status, obj) => { res.status(status); res.set('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify(obj)); };

// D-9 (BUILD-capp-C8-r4 §2, advisor 12-03): `server_now` — this instance's clock in ms — rides every 200 ENVELOPE (complete or partial) as
// the last key, for the capp's «Cierra en N min». It is transport time, not content: laid on AFTER the ETag is computed over the built
// body, so the clock never moves the validator and an unchanged directory still answers 304 (which has no body, so no clock). Never on
// a row; never on a failure. `deps.now` = test seam only; production passes none.
const withServerNow = (body, deps) => ({ ...body, server_now: (deps && deps.now ? deps.now : Date.now)() });

async function handleDirectory(req, res, deps) {
  res.set('Access-Control-Expose-Headers', 'ETag');
  if (req.method !== 'GET') { res.set('Cache-Control', 'no-store'); return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }); }
  let r;
  try { r = await buildDirectory(deps); } catch (_) { r = { status: 503 }; }
  if (r.status !== 200) { res.set('Cache-Control', 'no-store'); return sendJson(res, 503, { ok: false, error: 'directory_unavailable', retryable: true }); }
  if (!r.body.complete) { res.set('Cache-Control', 'no-store'); return sendJson(res, 200, withServerNow(r.body, deps)); }   // partial: no ETag, never 304
  const etag = etagOf(r.body);
  res.set('ETag', etag);
  res.set('Cache-Control', 'public, max-age=30');
  if (matchesEtag(req.get && req.get('If-None-Match'), etag)) return res.status(304).end();
  return sendJson(res, 200, withServerNow(r.body, deps));
}

module.exports = { ratingsOf, buildDirectory, handleDirectory, ENTRY_FIELDS, BODY_FIELDS, REPRESENTATION_VERSION, etagOf, canonicalJson };
