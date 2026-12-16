'use strict';
// G6 S5a (PLAN-5f-G6-B13-admin-cores r0 D-6, r1 §4 §5 §9, r2 §3; PLAN-5f-B13-S5-build-order §8) — THE ONE READINESS EVALUATOR.
// «Is this branch ready to take orders?» is answered here and nowhere else: the Sherpa-admin preview (adminGetReadiness), the brand
// activation's own commit (branch-store activate_brand re-runs it under the brand lock) and the single-branch open (E8) all read
// their facts through branchFacts and judge them with the item functions below.
//
// PURE DECISIONS + INJECTED READS. This module requires no store. `io` = { val(path), liveOrders(rid), unrevoked(handhelds),
// readers } is handed in by the writer (branches/branch-store.js), `readers` by the endpoint (branches/activation-readers.js):
//   teamCount(rid) → number                      catalog(brandId) → { published, certified, generation, version } — ONE pointer read
//   catalogMoved(brandId, thoseFacts) → boolean   (the pointer moved since ⇒ the evaluation answers `stale`)
//   integrity(brandId) → { generation, state, obs_ms, open_violations } | null
//   config(rid) → the drift state                routing(brandId, rid) → boolean          menuPublished(brandId) → boolean
// A reader that is absent FAILS CLOSED (its item is unmet); a reader that throws is an outage — the throw goes to the caller.
//
// THE CONTRACT (r1 §9, agreed with portal-ui — its parity cell reads KEYS and HINTS): items { key, ok, fix_hint? }, one per key, in
// KEYS order, per branch that would be OPEN; plus one `closing` item per branch the commit would CLOSE.
//   identity           the stored identity's first gap (branch-ops readinessOf)
//   team               ≥ 1 owner of the brand or manager of the branch
//   handheld           an unrevoked handheld that has been seen
//   catalog            published with its pricing pair (the B12b verdict) AND its version record certified
//   catalog_integrity  the monitor's observation of THE ACTIVE GENERATION: clean, with coverage, at most 30 min old — never an older
//                      generation's green (r1 §5: a publish between preview and commit ⇒ integrity_pending)
//   config             the platform config projection equals a fresh generation of its source
//   routing            a routing-valid identity, and the address router can route to the rid. The router's check is G1's: until it
//                      exists no reader is passed, and a brand that was NEVER on answers routing_not_ready (no half gate); a brand
//                      that was on before keeps the identity check alone.
//   closing            a branch the commit would close holds no order that is not terminal (scheduled ones included)
// THE SINGLE-BRANCH OPEN asks only for BRANCH_FACTS — today's four (advisor 2026-12-15, option B): its answers are unchanged. It
// gains config + routing in the G1 slice, as one declared tightening (BUILD-ORDER-convergence.md «G1 ALSO CARRIES»).
const P = require('./branch-ops');
const { isRoutingValid } = require('../restaurant-config');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const KEYS = Object.freeze(['identity', 'team', 'handheld', 'catalog', 'catalog_integrity', 'config', 'routing']);
const BRANCH_FACTS = Object.freeze(['identity', 'team', 'handheld', 'catalog']);
const HINTS = Object.freeze({
  identity: Object.freeze(['identity_location', 'identity_zone', 'identity_hours', 'identity_prep', 'identity_other']),
  team: Object.freeze(['no_owner_or_manager']),
  handheld: Object.freeze(['no_handheld_online']),
  catalog: Object.freeze(['catalog_not_published', 'catalog_not_certified']),
  catalog_integrity: Object.freeze(['integrity_pending', 'integrity_red', 'integrity_stale']),
  config: Object.freeze(['config_unconfigured', 'config_behind', 'config_invalid']),
  routing: Object.freeze(['routing_not_ready', 'routing_invalid']),
  closing: Object.freeze(['branch_has_live_orders']),
});
const INTEGRITY_FRESH_MS = 30 * 60 * 1000;   // two monitor periods

const met = (key) => ({ key, ok: true });
const unmet = (key, hint) => ({ key, ok: false, fix_hint: hint });
const GAP_HINT = Object.freeze({ location: 'identity_location', zone: 'identity_zone', hours: 'identity_hours', prep: 'identity_prep', integrity: 'identity_other' });

// ── the items: each a pure judgement of ONE fact ────────────────────────────────────────────────────────────────────────────
const ITEM = {
  identity: (f) => (f.gaps.length ? unmet('identity', GAP_HINT[f.gaps[0]] || 'identity_other') : met('identity')),
  team: (f) => (f.teamCount >= 1 ? met('team') : unmet('team', 'no_owner_or_manager')),
  handheld: (f) => (f.handheldSeen === true ? met('handheld') : unmet('handheld', 'no_handheld_online')),
  catalog: (f) => {
    const c = isObj(f.catalog) ? f.catalog : {};
    if (c.published !== true) return unmet('catalog', 'catalog_not_published');
    return c.certified === true ? met('catalog') : unmet('catalog', 'catalog_not_certified');
  },
  catalog_integrity: (f, now) => {
    const c = isObj(f.catalog) ? f.catalog : {}; const o = isObj(f.integrity) ? f.integrity : null;
    if (!o || !Number.isSafeInteger(c.generation) || o.generation !== c.generation) return unmet('catalog_integrity', 'integrity_pending');
    if (o.state !== 'ok') return unmet('catalog_integrity', o.state === 'unavailable' ? 'integrity_stale' : 'integrity_red');
    if (!(o.open_violations === 0)) return unmet('catalog_integrity', 'integrity_red');
    if (!Number.isFinite(o.obs_ms) || !Number.isFinite(now) || now - o.obs_ms > INTEGRITY_FRESH_MS) return unmet('catalog_integrity', 'integrity_stale');
    return met('catalog_integrity');
  },
  config: (f) => {
    if (f.config === 'in_sync') return met('config');
    if (f.config === 'not_projected' || f.config === 'behind') return unmet('config', 'config_behind');
    return unmet('config', f.config === 'drift' || f.config === 'orphan_projection' || f.config === 'source_invalid' ? 'config_invalid' : 'config_unconfigured');
  },
  routing: (f) => {
    if (!isRoutingValid(f.identity)) return unmet('routing', 'routing_invalid');
    if (f.routing === undefined) return f.everActivated === true ? met('routing') : unmet('routing', 'routing_not_ready');
    return f.routing === true ? met('routing') : unmet('routing', 'routing_not_ready');
  },
};
const itemsOf = (facts, keys, now) => keys.map((k) => ITEM[k](facts, now));

// ── the facts of ONE branch, each from its authority, only those `keys` ask for ─────────────────────────────────────────────
// `shared` = the brand-level facts already read for this evaluation (catalog, integrity): read once, the same for every branch.
// Without it (the single-branch open) the catalog fact is the published-menu verdict alone: the menuPublished reader, else the
// brand's menu node — exactly what that path has always read. `devices` = the branch's unrevoked handhelds when the caller has them.
async function branchFacts(io, { rid, brandId, brand, identity, keys = KEYS, shared = {}, devices }) {
  const r = isObj(io.readers) ? io.readers : {};
  const want = (k) => keys.includes(k);
  const f = { identity, everActivated: isObj(brand) && brand.ever_activated === true,
    membership: isObj(brand) && isObj(brand.locations) ? brand.locations[rid] : undefined,
    brandState: isObj(brand) && isObj(brand.activation) ? brand.activation.state : undefined };
  if (want('identity')) f.gaps = P.readinessOf(identity, brandId).gaps;
  if (want('handheld')) f.handheldSeen = (Array.isArray(devices) ? devices : io.unrevoked(await io.val(`restaurants/${rid}/handhelds`))).some((h) => Number.isFinite(h.last_seen));
  if (want('team')) f.teamCount = typeof r.teamCount === 'function' ? await r.teamCount(rid) : 0;
  if (want('catalog') || want('catalog_integrity')) {
    f.catalog = shared.catalog !== undefined ? shared.catalog
      : { published: typeof r.menuPublished === 'function' ? (await r.menuPublished(brandId)) === true : (await io.val(`menus/${brandId}`)) != null };
  }
  if (want('catalog_integrity')) f.integrity = shared.integrity;
  if (want('config')) f.config = typeof r.config === 'function' ? await r.config(rid) : 'unconfigured';
  if (want('routing')) f.routing = typeof r.routing === 'function' ? (await r.routing(brandId, rid)) === true : undefined;
  return f;
}

// ── the evaluation of a BRAND ACTIVATION: `open` = the complete set of branches open after the commit ────────────────────────
// → { ok: false, error, extra? }                                 it cannot be evaluated (nothing is ever written on these)
// → { ok: true, ready, generation, branches: [{ rid, items }], closes: [rid], closing: [{ rid, key: 'closing', ok, fix_hint? }],
//     seen: { rid: identity version }, first }                   `first` = the node of the commit's first durable write
async function evaluateReadiness(io, { brandId, open, now }) {
  const brand = await io.val(`brands/${brandId}`);
  if (!isObj(brand)) return { ok: false, error: 'brand_not_found' };
  const state = isObj(brand.activation) ? brand.activation.state : undefined;
  if (state === 'legacy') return { ok: false, error: 'legacy_cutover_is_o3' };
  if (state === 'on') return { ok: false, error: 'brand_already_on' };
  const want = Array.isArray(open) ? open : [];
  if (!want.length || want.some((r) => typeof r !== 'string' || !r) || new Set(want).size !== want.length) return { ok: false, error: 'open_required' };
  const locs = isObj(brand.locations) ? brand.locations : {};
  const bad = want.filter((rid) => locs[rid] !== 'staged' && locs[rid] !== 'member');
  if (bad.length) return { ok: false, error: 'not_staged', extra: { rids: bad } };
  // a brand that was never on opens WITH its first branch (the one it was created with)
  if (brand.ever_activated !== true && typeof brand.founding_rid === 'string' && !want.includes(brand.founding_rid)) return { ok: false, error: 'open_required', extra: { rid: brand.founding_rid } };
  const r = isObj(io.readers) ? io.readers : {};
  const catalog = typeof r.catalog === 'function' ? await r.catalog(brandId) : { published: false, certified: false, generation: null };
  const integrity = typeof r.integrity === 'function' ? await r.integrity(brandId) : null;
  const seen = {}; const branches = []; const closes = []; const closing = [];
  for (const rid of want.slice().sort()) {
    const identity = await io.val(`restaurants/${rid}/identity`);
    seen[rid] = isObj(identity) && Number.isSafeInteger(identity.version) ? identity.version : null;
    const facts = await branchFacts(io, { rid, brandId, brand, identity, keys: KEYS, shared: { catalog, integrity } });
    branches.push({ rid, items: itemsOf(facts, KEYS, now) });
  }
  // every other branch of the brand that is open today is CLOSED by the commit — and may hold no outstanding order
  for (const rid of Object.keys(locs).filter((x) => (locs[x] === 'staged' || locs[x] === 'member') && !want.includes(x)).sort()) {
    const identity = await io.val(`restaurants/${rid}/identity`);
    if (!(isObj(identity) && identity.active === true)) continue;
    seen[rid] = Number.isSafeInteger(identity.version) ? identity.version : null;
    closes.push(rid);
    closing.push((await io.liveOrders(rid)).length ? { rid, ...unmet('closing', 'branch_has_live_orders') } : { rid, ...met('closing') });
  }
  // the catalog facts above came from ONE read of the active pointer; if it moved while the rest was read, this evaluation mixes
  // nothing: it is stale (Codex #912 P2-1). Asked last, after every other read.
  if (typeof r.catalogMoved === 'function' && (await r.catalogMoved(brandId, catalog)) === true) return { ok: false, error: 'stale' };
  const ready = branches.every((b) => b.items.every((i) => i.ok)) && closing.every((c) => c.ok) && Object.values(seen).every((v) => v !== null);
  return { ok: true, ready, generation: brand.projection_gen || 0, branches, closes, closing, seen, first: closes.length ? `restaurants/${closes[0]}/identity` : `brands/${brandId}` };
}

module.exports = { KEYS, HINTS, BRANCH_FACTS, INTEGRITY_FRESH_MS, ITEM, itemsOf, branchFacts, evaluateReadiness };
