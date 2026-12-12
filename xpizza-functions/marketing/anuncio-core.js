'use strict';
// PLAN-3a-marketing-server r0 §4 (advisor APPROVED 2026-11-14; step 3) — the «Anuncio» endpoints' decisions, FULLY DARK: every one
// refuses 409 anuncio_disabled while platform_config/marketing.anuncio_enabled is not true; a booking carries NO charge field (the
// restaurant ledger posts it later from state + days; DECISIONS 4747).
//   getAnuncioWeeks  GET  ?rid=                          marketing.read → { weeks: [{ week, starts_at, cancel_until, state }], price_cents, eligibility }
//     eligibility = { eligible, rating, rating_count, reasons: ['config_unavailable'|'not_enough_ratings'|'rating_below'|'paused_heavy'],
//                     thresholds: { rating_min, min_ratings, paused_max_h_30d } | null }
//   anuncioBook      POST { rid, week }                  marketing.edit → one booking; the slot by a create-if-absent transaction; the cap
//                                                        (≤ 2 booked weeks in any 4-week window, owner 11-14) ⇒ 409 { error: 'cap_reached', next_week }
//   anuncioCancel    POST { rid, booking_id }            marketing.edit → before the deadline only; frees ONLY its own slot
// STORAGE (server-only):
//   anuncio_slots/{week}                 = { rid, booking_id }                 ONE per week, platform-wide (Q8)
//   anuncio_bookings/{rid}/{bookingId}   = { v, rid, week, price_cents (copied from config AT booking), state: reserved|cancelled,
//                                            booked_by, booked_at, cancel_deadline, cancelled_at?, days?: { 'YYYY-MM-DD': { state, reason? } } }
// A booking is per BRANCH (the rid the capp home card shows). Slot state never leaks another restaurant's id: «Ocupada» only.
// «Not paused-heavy» (advisor ruling (A) 11-14; PLAN-3a-anuncio-paused r0): paused-while-open hours over 30 HN days ≤
// thresholds.paused_max_h_30d, from merit C's pausedOpenSeconds (merit/paused.js, the ONE source) over the SAME inputs as the merit
// nightly — loadSchedule answered FRESH and valid, and the WHOLE order_control/{rid}/events log (a pause's carry-in). Unknown ⇒ never a verdict.
const crypto = require('crypto');
const { isBrandId } = require('../brands/brand-model');
const CFG = require('./config');
const AM = require('./anuncio-model');
const { admit } = require('./offers-core');
const { pausedOpenSeconds } = require('../merit/paused');
const { loadSchedule } = require('../schedule/load-schedule');
const { hnDateISO } = require('../lib/hn-date');
const { freeWeekEntitlement } = require('../merit/level-read');

const reply = (status, body) => ({ status, body });
const UNAVAILABLE = () => reply(503, { error: 'unavailable', retryable: true });
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const val = async (db, p) => (await db.ref(p).once('value')).val();
const newBookingId = () => AM.bookingIdOf(crypto.randomBytes(12));   // the ONE construction (the portal makes the same: r4 §2.5)
const slotPath = (week) => `anuncio_slots/${week}`;
const bookingsPath = (rid) => `anuncio_bookings/${rid}`;
// PLAN-merit-rewards-r4 §2.4 — the free week's claim, ONE per branch per quarter (the quarter of the booked week's start):
//   anuncio_free_claims/{rid}/{YYYY-Qn} = { booking_id, week, at, booked_by, level_month }   — the free attempt's FIRST durable write
const claimsPath = (rid) => `anuncio_free_claims/${rid}`;
const ORPHAN_AGE_MS = 2 * 60 * 1000;   // discovery releases a claim-only / free-slot orphan only past this age (a live attempt is mid-flight)
const aged = (at, t) => !Number.isSafeInteger(at) || t - at > ORPHAN_AGE_MS;
const FREE_KIND = 'merit_free_week';

// the switch (read fail-closed) → { cfg } | { fail }
async function anuncioOn(db) {
  const cfg = await CFG.readMarketingConfig(db);
  if (cfg.unavailable) return { fail: UNAVAILABLE() };
  if (cfg.anuncio_enabled !== true) return { fail: reply(409, { error: 'anuncio_disabled' }) };
  return { cfg };
}
// HN midnight of an ISO day (UTC−6, fixed — lib/hn-date's clock)
const DAY_MS = 86400000;
const dayStart = (iso) => Date.parse(`${iso}T00:00:00Z`) + 6 * 3600 * 1000;
// THE pause term's inputs → { hours, events }: the merit nightly's own — loadSchedule FRESH and valid, and the WHOLE events log. THROWS
// when unknown (a failed read, or a schedule that is not fresh AND valid: a cached fallback is unknown, as in the merit nightly).
async function pauseInputs(db, rid) {
  const [sched, events] = await Promise.all([loadSchedule(db, rid), val(db, `order_control/${rid}/events`)]);
  if (!(sched && sched.valid && sched.source === 'fresh')) throw new Error('pauses_unavailable');
  return { hours: sched.hours, events };
}
// paused-heavy over [from, to): paused-while-open seconds (merit/paused.js, the ONE source) > paused_max_h_30d hours (≤ is fine)
const pausedHeavy = (inputs, thresholds, from, to) => pausedOpenSeconds({ events: inputs.events, hours: inputs.hours, from, to }) > thresholds.paused_max_h_30d * 3600;
// the eligibility the builder shows and the booking re-checks: the public rating AND not paused-heavy over the last 30 COMPLETE HN days
// [today − 30, today). Config unavailable ⇒ config_unavailable (no pause reads); unknown pause data THROWS (the callers answer 503).
async function eligibilityOf(db, rid, cfg, nowMs) {
  const t = cfg.thresholds;
  const today = dayStart(hnDateISO(nowMs));
  const [stats, pause] = await Promise.all([val(db, `public_stats/${rid}`), isObj(t) ? pauseInputs(db, rid) : null]);
  const r = AM.ratingEligibility(stats, t);
  const reasons = pause && pausedHeavy(pause, t, today - 30 * DAY_MS, today) ? [...r.reasons, 'paused_heavy'] : r.reasons;
  // + the Sherpa thresholds the portal copy names (owner-approved Anuncio delta), READ-ONLY from the same config read; null when unknown
  const thresholds = isObj(t) ? { rating_min: t.rating_min, min_ratings: t.min_ratings, paused_max_h_30d: t.paused_max_h_30d } : null;
  return { eligible: reasons.length === 0, rating: r.rating, rating_count: r.count, reasons, thresholds };
}

// THE orphan cleanup (Codex capp-offers r1 P1-1 / P1-2): a slot naming booking `id` of this rid with no live record is released ONLY
// after `id` is VOIDED on the branch's bookings node — create-only, the SAME node a repair creates the record on, so the two linearize:
// a concurrent repair that created `id` first keeps the slot ('kept'); a repair after the void finds it and refuses (retryable). Then the
// slot is cleared only while it still names `id`. Idempotent (a void stays void); a failure THROWS (the caller answers 503 — never a
// swallowed error). A void is a cancelled record with `void: true` (never counted, never listed; pruned with the cancelled ones).
const isVoid = (b) => isObj(b) && b.void === true;
async function releaseOrphan(db, rid, week, id, t, quarter = null) {
  let real = false;
  await db.ref(bookingsPath(rid)).transaction((cur) => {
    const all = isObj(cur) ? cur : {};
    const x = all[id];
    real = x != null && !isVoid(x);
    if (x != null) return undefined;   // a real record (kept) or already void
    return { ...all, [id]: { v: 1, rid, week, state: 'cancelled', void: true, booked_at: t, cancelled_at: t, ...(quarter ? { free: true } : {}) } };   // a released FREE attempt keeps its intent (r4 §2.5: its stale retry answers free)
  });
  if (real) return 'kept';
  let out = 'kept';
  await db.ref(slotPath(week)).transaction((cur) => {
    if (cur === null) { out = 'released'; return null; }
    if (isObj(cur) && cur.rid === rid && cur.booking_id === id) { out = 'released'; return null; }
    out = 'kept'; return undefined;
  });
  if (quarter) await dropClaim(db, rid, quarter, id);
  return out;
}
// the claim of `quarter` removed only while it still names `id` (a replacement claim is never touched)
async function dropClaim(db, rid, quarter, id) {
  await db.ref(`${claimsPath(rid)}/${quarter}`).transaction((cur) => (cur === null ? null : isObj(cur) && cur.booking_id === id ? null : undefined));
}
// a finished record's leftovers (cancel / release cleanup unfinished): the slot and the claim, each only while still this id
async function clearNames(db, rid, id, week, quarter) {
  await db.ref(slotPath(week)).transaction((cur) => (cur === null ? null : isObj(cur) && cur.rid === rid && cur.booking_id === id ? null : undefined));
  if (quarter) await dropClaim(db, rid, quarter, id);
}
// this rid's own slot whose record is absent or void ⇒ its booking id (an orphan), else null
const orphanOf = (slot, rid, mine) => (isObj(slot) && slot.rid === rid && AM.BOOKING_ID_RE.test(String(slot.booking_id))
  && (!isObj(mine) || mine[slot.booking_id] == null || isVoid(mine[slot.booking_id])) ? slot.booking_id : null);

// the stored records of a branch, the room/cap rules on them (shared by every record write)
// RETENTION (anuncio-ledger r5 §3.5): a booking is pruned 26 weeks after its week ONLY when it is a WELL-FORMED record in a KNOWN-TERMINAL
// state (marketing/anuncio-retention.js: cancelled + cleanup done, or reserved + decided + a final publication; no work item / source
// hold) — anything else (a missing / unknown state, malformed fields, an undecided or unpublished booking) is NEVER pruned. A void record
// keeps the previous rule. `terminal` = the known-terminal ids, read BEFORE the transaction (immutable facts).
const wellFormed = (b) => isObj(b) && Number.isSafeInteger(b.v) && typeof b.rid === 'string' && b.rid.length > 0 && AM.WEEK_RE.test(String(b.week))
  && Number.isSafeInteger(b.price_cents) && b.price_cents >= 0 && (b.state === 'reserved' || b.state === 'cancelled') && Number.isSafeInteger(b.booked_at);
const oldEnough = (b, t) => AM.WEEK_RE.test(String(b.week)) && Number.isSafeInteger(b.booked_at) && t - AM.weekBounds(b.week).end > AM.BOOKING_RETAIN_MS;
const candidatesOf = (all, t) => Object.entries(all).filter(([, b]) => isObj(b) && oldEnough(b, t)
  && (isVoid(b) ? ['ended', 'cancelled'].includes(AM.bookingStatus(b, t)) : wellFormed(b))).map(([id]) => id);
const pruneOf = (all, t, terminal) => candidatesOf(all, t).filter((id) => isVoid(all[id]) || terminal.has(id));
async function terminalOf(db, rid, all, t) {
  const ids = candidatesOf(all, t).filter((id) => !isVoid(all[id]));
  return ids.length ? require('./anuncio-retention').terminalIds(db, rid, all, ids) : new Set();   // lazy: the ledger modules only when needed
}
const fullOf = (all, t, terminal) => Object.values(all).filter((b) => isObj(b) && !isVoid(b)).length - pruneOf(all, t, terminal).filter((id) => !isVoid(all[id])).length >= AM.BOOKINGS_MAX;
// THE record: ONE transaction on the branch's WHOLE bookings node — create-only, the room and the cap decided on the current node, the
// prune riding the same write → { why: 'write'|'already_booked'|'voided'|'too_many_bookings'|'cap_reached'|null, all, committed }
async function writeRecord(db, rid, id, record, t) {
  let d = null; let rec; let terminal;
  try { const pre = await val(db, bookingsPath(rid)); terminal = await terminalOf(db, rid, isObj(pre) ? pre : {}, t); } catch (_) { return { why: null, all: null, committed: false }; }
  try {
    rec = await db.ref(bookingsPath(rid)).transaction((cur) => {
      d = { why: null, all: null };
      const all = isObj(cur) ? cur : {};
      if (all[id] != null) { d.why = isVoid(all[id]) ? 'voided' : 'already_booked'; return undefined; }
      if (fullOf(all, t, terminal)) { d.why = 'too_many_bookings'; return undefined; }
      if (AM.capProblem(all, record.week)) { d.why = 'cap_reached'; d.all = all; return undefined; }
      d.why = 'write';
      const next = { ...all, [id]: record };
      for (const x of pruneOf(all, t, terminal)) delete next[x];
      return next;
    });
  } catch (_) { rec = null; }
  return { why: d && d.why, all: d && d.all, committed: !!(rec && rec.committed) };
}
const freeRecord = (rid, id, c) => ({ v: 1, rid, week: c.week, price_cents: 0, state: 'reserved', booked_by: c.booked_by, booked_at: c.at,
  cancel_deadline: AM.cancelDeadline(c.week), comp: { kind: FREE_KIND, quarter: AM.quarterOf(c.week), level_month: c.level_month } });
const claimOk = (c) => isObj(c) && AM.BOOKING_ID_RE.test(String(c.booking_id)) && AM.WEEK_RE.test(String(c.week));
const live = (b) => isObj(b) && !isVoid(b) && b.state !== 'cancelled';
const quarterOfRec = (b) => (isObj(b) && isObj(b.comp) && AM.QUARTER_RE.test(String(b.comp.quarter)) ? b.comp.quarter : null);

// complete a FREE attempt from its claim (a resume, or discovery's repair): the slot { free } (create-if-absent; already this id is
// fine), then the record from the CLAIM (price 0, comp). Never releases. → { ok, booking } | { refused: reply } | { unavailable }
async function completeFree(db, rid, id, c, t, cap) {
  let why = null;
  try {
    await db.ref(slotPath(c.week)).transaction((cur) => {
      if (cur === null) { why = 'write'; return { rid, booking_id: id, free: true, at: c.at }; }
      why = isObj(cur) && cur.rid === rid && cur.booking_id === id ? 'own' : 'taken';
      return undefined;
    });
  } catch (_) { return { unavailable: true }; }
  if (why === 'taken') return { refused: reply(409, { error: 'week_taken' }) };
  if (why !== 'write' && why !== 'own') return { unavailable: true };
  const record = freeRecord(rid, id, c);
  return outcome(await writeRecord(db, rid, id, record, t), id, record, t, cap);
}
// the cap refusal (today's body) — ONE builder for every caller: a refusal is never null (Codex #811 #1: discovery's aged release keys on it)
const capReplyAt = (t) => (all) => reply(409, { error: 'cap_reached', next_week: AM.nextCapWeek(all, t) });
// a record write's answer (shared by the resumes)
function outcome(w, id, record, t, cap) {
  if (w.why === 'write' && w.committed) return { ok: true, booking: { id, ...record, status: AM.bookingStatus(record, t) } };
  if (w.why === 'already_booked') return { refused: reply(409, { error: 'already_booked', booking_id: id }) };
  if (w.why === 'voided') return { refused: reply(409, { error: 'attempt_released', booking_id: id }) };
  if (w.why === 'cap_reached') return { refused: cap(w.all) };
  if (w.why === 'too_many_bookings') return { refused: reply(409, { error: 'too_many_bookings' }) };
  return { unavailable: true };
}

// ORPHAN DISCOVERY (r4 §2.4; no attempt in hand: getAnuncioWeeks, or another attempt's anuncioBook) for ONE slot of this rid:
//   live record ⇒ nothing; a CANCELLED record (cleanup unfinished) or a record of ANOTHER week (an id reused beyond the window) ⇒ clear
//   the slot (never the record); a paid slot with no live record ⇒ today's release, exactly; a FREE slot with its claim and no record ⇒
//   repair as free; void ⇒ finish the release; a free slot without its claim ⇒ released only past the 2-minute age gate.
function slotPlan(slot, rid, mine, claims, t, week) {
  if (!isObj(slot) || slot.rid !== rid || !AM.BOOKING_ID_RE.test(String(slot.booking_id))) return null;
  const id = slot.booking_id; const rec = isObj(mine) ? mine[id] : undefined;
  if (rec != null && !isVoid(rec)) {
    if (isObj(rec) && rec.state === 'cancelled') return { act: 'clear', id, quarter: quarterOfRec(rec) };
    if (isObj(rec) && rec.week !== week) return { act: 'clear', id, quarter: null };
    return null;
  }
  if (slot.free !== true) return { act: 'release', id, quarter: null };
  const q = AM.quarterOf(week); const c = isObj(claims) ? claims[q] : null;
  if (rec == null && claimOk(c) && c.booking_id === id && c.week === week) return { act: 'repair', id, claim: c, quarter: q };
  if (isVoid(rec)) return { act: 'release', id, quarter: q };
  return aged(slot.at, t) ? { act: 'release', id, quarter: q } : null;
}
// discovery over the given weeks' slots (index-aligned; a released / cleared slot becomes null) and the rid's claims → acted?
async function discover(db, rid, t, weeks, slots, mine, claims, cap) {
  let acted = false; const seen = new Set(); const sellable = AM.bookableWeeks(t);
  for (let i = 0; i < weeks.length; i++) {
    const p = slotPlan(slots[i], rid, mine, claims, t, weeks[i]);
    if (!p) continue;
    acted = true; seen.add(p.id);
    if (p.act === 'release') { if ((await releaseOrphan(db, rid, weeks[i], p.id, t, p.quarter)) === 'released') slots[i] = null; }
    else if (p.act === 'clear') { await clearNames(db, rid, p.id, weeks[i], p.quarter); slots[i] = null; }
    else {
      const r = await completeFree(db, rid, p.id, p.claim, t, cap);
      if (r.unavailable) throw new Error('repair_unavailable');
      if (r.refused && aged(p.claim.at, t)) { if ((await releaseOrphan(db, rid, weeks[i], p.id, t, p.quarter)) === 'released') slots[i] = null; }
    }
  }
  for (const [q, c] of Object.entries(isObj(claims) ? claims : {})) {
    if (!claimOk(c) || seen.has(c.booking_id)) continue;
    const rec = isObj(mine) ? mine[c.booking_id] : undefined;
    if (rec != null && !isVoid(rec)) { if (isObj(rec) && rec.state === 'cancelled') { acted = true; await clearNames(db, rid, c.booking_id, c.week, q); } continue; }
    if (rec == null && !aged(c.at, t)) continue;   // a live attempt mid-flight
    const k = weeks.indexOf(c.week);
    const slot = k >= 0 ? slots[k] : await val(db, slotPath(c.week));
    // a matching slot of a SELLABLE week is the slot pass's (a repair; anuncioBook scans one week and leaves the rest to getAnuncioWeeks);
    // once its week rolled OUT of the sellable window the attempt can never complete (a same-attempt retry is refused the expired week)
    // ⇒ released below: slot, claim, a void free record (Codex #811 #2)
    if (sellable.includes(c.week) && rec == null && isObj(slot) && slot.rid === rid && slot.booking_id === c.booking_id) continue;
    acted = true;
    await releaseOrphan(db, rid, c.week, c.booking_id, t, q);
  }
  return acted;
}

// ── getAnuncioWeeks ─────────────────────────────────────────────────────────────────────────────────────────────────────────
async function getAnuncioWeeksCore(deps, req) {
  const { db, now = () => Date.now() } = deps;
  if (!req || req.method !== 'GET') return reply(405, { error: 'method_not_allowed' });
  const rid = isObj(req.query) ? req.query.rid : undefined;
  if (!isBrandId(rid)) return reply(400, { error: 'bad_rid' });
  const a = await admit(deps, req, rid, 'marketing.read');
  if (a.fail) return a.fail;
  const on = await anuncioOn(db);
  if (on.fail) return on.fail;
  const t = now();
  const weeks = AM.bookableWeeks(t);
  let slots, eligibility, mine, claims;
  try {
    [slots, eligibility, mine, claims] = await Promise.all([Promise.all(weeks.map((w) => val(db, slotPath(w)))), eligibilityOf(db, rid, on.cfg, t), val(db, bookingsPath(rid)), val(db, claimsPath(rid))]);
  } catch (_) { return UNAVAILABLE(); }
  // the entitlement is LIVE and ISOLATED: unreadable ⇒ every week's free = 'unknown' (the paid booking still works)
  const entP = freeWeekEntitlement(db, rid, t).catch(() => null);
  // this branch's orphans (a crashed or failed cleanup, a crashed free attempt) are reconciled here — durably, never shown as «mine» (P1-2)
  try {
    if (await discover(db, rid, t, weeks, slots, mine, claims, capReplyAt(t))) [mine, claims] = await Promise.all([val(db, bookingsPath(rid)), val(db, claimsPath(rid))]);
  } catch (_) { return UNAVAILABLE(); }
  const ent = await entP;
  // r4 §3: each week's quarter and its free state — used (a live free booking holds the quarter), pending (a claim mid-repair), unknown
  // (the entitlement unreadable), not_entitled, available. The builder offers the free week only on 'available'.
  const freeOf = (q) => {
    const c = isObj(claims) ? claims[q] : null;
    if (claimOk(c)) { const b = isObj(mine) ? mine[c.booking_id] : undefined; if (live(b)) return 'used'; if (b == null) return 'pending'; }
    if (!ent) return 'unknown';
    return ent.entitled ? 'available' : 'not_entitled';
  };
  return reply(200, { ok: true, price_cents: on.cfg.anuncio_price_cents, eligibility,
    weeks: weeks.map((w, i) => ({ week: w, starts_at: AM.weekBounds(w).start, cancel_until: AM.cancelDeadline(w),
      state: !isObj(slots[i]) ? (AM.capProblem(mine, w) ? 'capped' : 'free') : slots[i].rid === rid ? 'mine' : 'taken', quarter: AM.quarterOf(w), free: freeOf(AM.quarterOf(w)) })) });
}

// ── anuncioBook ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// r4 §2.5 — body { rid, week, free?, booking_id? }. booking_id (the portal's id, made ONCE per user action) is REQUIRED with free: true and
// optional for paid; without it the server makes the id exactly as today (old clients keep today's path). With it, the SAME ATTEMPT
// outranks everything: a by-id scan (the record, the sellable weeks' slots, the claims) runs before the entitlement, the quarter, the cap
// or the slot — a reserved record ⇒ 200 replay; cancelled ⇒ attempt_cancelled; void ⇒ attempt_released; a claim / slot with no record ⇒
// RESUME with the STORED intent (never releases); nothing ⇒ a fresh attempt. A retry must repeat its week (else 400, nothing written).
// Only a request with free: true, or one whose STORED intent is free, gets `free` in its answer (paid answers are today's bytes).
async function anuncioBookCore(deps, req) {
  const { db, now = () => Date.now() } = deps;
  if (!req || req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  const body = isObj(req.body) ? req.body : {};
  if (!isBrandId(body.rid)) return reply(400, { error: 'bad_rid' });
  if (Object.keys(body).some((k) => k !== 'rid' && k !== 'week' && k !== 'free' && k !== 'booking_id')) return reply(400, { error: 'bad_request', field: 'body' });   // never a price from the client
  if (body.free !== undefined && typeof body.free !== 'boolean') return reply(400, { error: 'bad_request', field: 'free' });
  if (body.booking_id !== undefined && !AM.BOOKING_ID_RE.test(String(body.booking_id))) return reply(400, { error: 'bad_request', field: 'booking_id' });
  const wantFree = body.free === true;
  if (wantFree && body.booking_id === undefined) return reply(400, { error: 'bad_request', field: 'booking_id' });
  const a = await admit(deps, req, body.rid, 'marketing.edit');
  if (a.fail) return a.fail;
  if (a.access.state !== 'member') return reply(409, { error: 'branch_not_live' });
  const on = await anuncioOn(db);
  if (on.fail) return on.fail;
  const t = now();
  if (!AM.isBookable(body.week, t)) return reply(400, { error: 'bad_request', field: 'week', reason: 'not_bookable' });
  const capped = capReplyAt(t);
  const tagged = (r, free) => (wantFree || free ? { ...r, body: { ...r.body, free } } : r);   // `free` only on free requests / free stored intent
  if (body.booking_id !== undefined) {
    const same = await sameAttempt(db, body.rid, body.booking_id, body.week, t, on.cfg, a.ctx.uid, capped, wantFree);
    if (same) return tagged(same.r, same.free);
  }
  const id = body.booking_id !== undefined ? body.booking_id : newBookingId();
  const q = AM.quarterOf(body.week);
  let ent = null;
  if (wantFree) {
    try { ent = await freeWeekEntitlement(db, body.rid, t); } catch (_) { return UNAVAILABLE(); }
    if (!ent.entitled) return tagged(reply(409, { error: 'free_week_not_entitled' }), true);
  }
  let elig, mine, claims;
  try { [elig, mine, claims] = await Promise.all([eligibilityOf(db, body.rid, on.cfg, t), val(db, bookingsPath(body.rid)), val(db, claimsPath(body.rid))]); } catch (_) { return UNAVAILABLE(); }
  if (!elig.eligible) return tagged(reply(409, { error: 'not_eligible', reasons: elig.reasons }), wantFree);
  let mineNow = isObj(mine) ? mine : {};
  // the cheap pre-checks, before the slot is touched (the record transaction below decides on the CURRENT node). This week's own ORPHAN
  // slot (no record, or a void one) is reconciled FIRST when the book is refused anyway, or when it is void — a retry never leaves it (P1-2)
  let slotNow;
  try { slotNow = await val(db, slotPath(body.week)); } catch (_) { return UNAVAILABLE(); }
  // r4 §2.4 discovery on what this request read: the claims (a crashed free attempt's claim, a cancelled / released id's leftovers) and
  // this week's slot when it names a cancelled record or another week's (never the paid orphan rule below, which is today's)
  try {
    const plan = slotPlan(slotNow, body.rid, mineNow, claims, t, body.week);
    // (a repairable free orphan of THIS week is left to the slot step below: it answers the intent, r4 §2.4 «completes the stored intent»)
    const acted = await discover(db, body.rid, t, plan && plan.act !== 'repair' && (plan.act === 'clear' || slotNow.free === true) ? [body.week] : [], [slotNow], mineNow, claims, capped);
    if (acted) {
      [mine, claims, slotNow] = await Promise.all([val(db, bookingsPath(body.rid)), val(db, claimsPath(body.rid)), val(db, slotPath(body.week))]);
      mineNow = isObj(mine) ? mine : {};
    }
  } catch (_) { return UNAVAILABLE(); }
  if (wantFree) {   // the quarter: a DIFFERENT attempt's live free booking holds it; one mid-flight ⇒ retry
    const c = isObj(claims) ? claims[q] : null;
    if (c != null) return claimOk(c) && live(mineNow[c.booking_id]) ? tagged(reply(409, { error: 'free_week_used', quarter: q }), true) : UNAVAILABLE();
  }
  const orphan = orphanOf(slotNow, body.rid, mineNow);
  let terminalNow;
  try { terminalNow = await terminalOf(db, body.rid, mineNow, t); } catch (_) { return UNAVAILABLE(); }
  const refusal = fullOf(mineNow, t, terminalNow) ? reply(409, { error: 'too_many_bookings' }) : AM.capProblem(mineNow, body.week) ? capped(mineNow) : null;
  if (orphan && slotNow.free !== true && (refusal || isVoid(mineNow[orphan]))) {
    try { await releaseOrphan(db, body.rid, body.week, orphan, t); } catch (_) { return UNAVAILABLE(); }
  }
  if (refusal) return tagged(refusal, wantFree);
  // FREE: the claim is the attempt's FIRST durable write (create-if-absent), carrying everything a resume needs
  if (wantFree) {
    let cw = null;
    try {
      await db.ref(`${claimsPath(body.rid)}/${q}`).transaction((cur) => {
        if (cur === null) { cw = 'write'; return { booking_id: id, week: body.week, at: t, booked_by: a.ctx.uid, level_month: ent.level_month }; }
        cw = 'held'; return undefined;
      });
    } catch (_) { return UNAVAILABLE(); }
    if (cw !== 'write') return UNAVAILABLE();   // another attempt claimed the quarter between the read and here: a retry answers it
  }
  // REFUSAL ROLLBACK (fresh free attempts only): what THIS request wrote — void → slot → claim, each only while still this id
  const rollback = async (r, tag = true) => {
    if (!wantFree) return r;
    try { await releaseOrphan(db, body.rid, body.week, id, t, q); } catch (_) { return UNAVAILABLE(); }
    return tag ? tagged(r, true) : r;
  };
  // THE slot: ONE transaction, create-if-absent. Another restaurant's ⇒ week_taken. This rid's own slot with no booking record (a crash
  // between the slot and the record) ⇒ the record is written under the slot's booking id (repair, idempotent); with one ⇒ already_booked.
  let last = null;
  let tx;
  try {
    tx = await db.ref(slotPath(body.week)).transaction((cur) => {
      const d = { why: null, cur: null };
      last = d;
      if (cur === null) { d.why = 'write'; return wantFree ? { rid: body.rid, booking_id: id, free: true, at: t } : { rid: body.rid, booking_id: id }; }   // null-first
      d.cur = cur;
      d.why = isObj(cur) && cur.rid === body.rid ? 'mine' : 'taken';
      return undefined;
    });
  } catch (_) { return rollback(UNAVAILABLE()); }
  if (!last || (last.why === 'write' && !(tx && tx.committed))) return rollback(UNAVAILABLE());
  if (last.why === 'taken') return rollback(reply(409, { error: 'week_taken' }));
  const bookingId = last.why === 'write' ? id : last.cur.booking_id;
  if (!AM.BOOKING_ID_RE.test(String(bookingId))) return rollback(reply(409, { error: 'slot_malformed' }));
  // this rid's OWN orphan of the OTHER intent: its STORED intent is completed, and the answer says so (the client never believes it got
  // what it asked for). A free orphan without its claim is inconsistent: discovery releases it past the age gate ⇒ retry.
  if (last.why === 'mine' && (last.cur.free === true) !== wantFree) {
    if (last.cur.free === true) {
      const c = isObj(claims) ? claims[q] : null;
      if (!(claimOk(c) && c.booking_id === bookingId && c.week === body.week)) return UNAVAILABLE();
      const r = await completeFree(db, body.rid, bookingId, c, t, capped);
      if (r.unavailable) return UNAVAILABLE();
      return r.refused ? r.refused : reply(409, { error: 'intent_mismatch', booking_id: bookingId, free: true });
    }
    const w = await writeRecord(db, body.rid, bookingId, { v: 1, rid: body.rid, week: body.week, price_cents: on.cfg.anuncio_price_cents, state: 'reserved', booked_by: a.ctx.uid, booked_at: t, cancel_deadline: AM.cancelDeadline(body.week) }, t);
    const o = outcome(w, bookingId, null, t, capped);
    return o.ok ? rollback(reply(409, { error: 'intent_mismatch', booking_id: bookingId, free: false }), false) : rollback(o.unavailable ? UNAVAILABLE() : o.refused);
  }
  const record = wantFree
    ? freeRecord(body.rid, bookingId, { week: body.week, at: t, booked_by: a.ctx.uid, level_month: ent.level_month })
    : { v: 1, rid: body.rid, week: body.week, price_cents: on.cfg.anuncio_price_cents, state: 'reserved', booked_by: a.ctx.uid, booked_at: t, cancel_deadline: AM.cancelDeadline(body.week) };
  const rl = await writeRecord(db, body.rid, bookingId, record, t);
  const rwhy = rl.why;
  if (rwhy === 'write' && rl.committed) return tagged(reply(200, { ok: true, booking: { id: bookingId, ...record, status: AM.bookingStatus(record, t) } }), wantFree);
  if (rwhy === 'already_booked') return tagged(reply(409, { error: 'already_booked', booking_id: bookingId }), wantFree);
  if (rwhy === 'voided') return rollback(UNAVAILABLE());   // a reconciler voided this id between the slot and the record: a retry books afresh
  // refused (or failed) after THIS call wrote the slot ⇒ THE orphan cleanup: never deletes a slot whose booking a concurrent request
  // repaired (P1-1); a failed cleanup is a 503 — the retry and the weeks read reconcile it (P1-2), never swallowed
  if (wantFree) return rollback(rwhy === 'cap_reached' ? capped(rl.all) : rwhy === 'too_many_bookings' ? reply(409, { error: 'too_many_bookings' }) : UNAVAILABLE());
  if (last.why === 'write') {
    try { await releaseOrphan(db, body.rid, body.week, id, t); } catch (_) { return UNAVAILABLE(); }
  }
  if (rwhy === 'cap_reached') return capped(rl.all);
  if (rwhy === 'too_many_bookings') return reply(409, { error: 'too_many_bookings' });
  return UNAVAILABLE();
}

// THE SAME ATTEMPT (r4 §2.5): a bounded by-id scan — the id's record, the slots of ALL the sellable weeks, the rid's claims — before any
// other check. → null (nothing names the id: a fresh attempt) | { r: reply, free: the STORED intent }
async function sameAttempt(db, rid, id, week, t, cfg, uid, capped, wantFree) {
  const weeks = AM.bookableWeeks(t);
  let mine, claims, slots;
  try { [mine, claims, slots] = await Promise.all([val(db, bookingsPath(rid)), val(db, claimsPath(rid)), Promise.all(weeks.map((w) => val(db, slotPath(w))))]); } catch (_) { return { r: UNAVAILABLE(), free: false }; }
  const rec = isObj(mine) ? mine[id] : undefined;
  const k = weeks.findIndex((w, i) => isObj(slots[i]) && slots[i].rid === rid && slots[i].booking_id === id);
  const cq = Object.keys(isObj(claims) ? claims : {}).find((x) => claimOk(claims[x]) && claims[x].booking_id === id) || null;
  const storedWeek = (isObj(rec) && AM.WEEK_RE.test(String(rec.week)) ? rec.week : null) || (k >= 0 ? weeks[k] : null) || (cq ? claims[cq].week : null);
  if (storedWeek === null) return rec == null ? null : { r: UNAVAILABLE(), free: false };
  const free = isObj(rec) && !isVoid(rec) ? isObj(rec.comp) : (isVoid(rec) && rec.free === true) || (k >= 0 && slots[k].free === true) || cq !== null;
  if (storedWeek !== week) return { r: reply(400, { error: 'bad_request', field: 'booking_id' }), free };   // a retry repeats its request
  try {
    if (isObj(rec) && !isVoid(rec) && rec.state === 'reserved') {   // a replay — of the SAME intent only (r4 §2.5: a different intent is intent_mismatch)
      if (free !== (wantFree === true)) return { r: reply(409, { error: 'intent_mismatch', booking_id: id, free }), free };
      return { r: reply(200, { ok: true, booking: { id, ...rec, status: AM.bookingStatus(rec, t) } }), free };
    }
    if (isObj(rec) && !isVoid(rec) && rec.state === 'cancelled') { await clearNames(db, rid, id, week, quarterOfRec(rec) || cq); return { r: reply(409, { error: 'attempt_cancelled', booking_id: id }), free }; }
    if (isVoid(rec)) { await clearNames(db, rid, id, week, cq); return { r: reply(409, { error: 'attempt_released', booking_id: id }), free }; }
    if (rec != null) return { r: UNAVAILABLE(), free };
  } catch (_) { return { r: UNAVAILABLE(), free }; }
  // RESUME with the STORED intent, from the step it reached; a refusal answers and writes nothing more (never releases)
  if (free) {
    const q = AM.quarterOf(week); const c = isObj(claims) ? claims[q] : null;
    if (!(claimOk(c) && c.booking_id === id && c.week === week)) return { r: reply(409, { error: 'free_week_used', quarter: q }), free };   // inconsistent: discovery's
    const r = await completeFree(db, rid, id, c, t, capped);
    if (r.unavailable) return { r: UNAVAILABLE(), free };
    if (r.refused) return { r: r.refused, free };
    return { r: wantFree ? reply(200, { ok: true, booking: r.booking }) : reply(409, { error: 'intent_mismatch', booking_id: id, free: true }), free };
  }
  const record = { v: 1, rid, week, price_cents: cfg.anuncio_price_cents, state: 'reserved', booked_by: uid, booked_at: t, cancel_deadline: AM.cancelDeadline(week) };
  const o = outcome(await writeRecord(db, rid, id, record, t), id, record, t, capped);
  if (o.unavailable) return { r: UNAVAILABLE(), free };
  if (o.refused) return { r: o.refused, free };
  return { r: wantFree ? reply(409, { error: 'intent_mismatch', booking_id: id, free: false }) : reply(200, { ok: true, booking: o.booking }), free };
}

// ── anuncioCancel ───────────────────────────────────────────────────────────────────────────────────────────────────────────
// Allowed even while the switch is off (it only ever releases): a reserved booking, before its deadline. The slot is freed only if it
// still names THIS booking (another restaurant's reservation of the freed week is never touched).
async function anuncioCancelCore(deps, req) {
  const { db, now = () => Date.now() } = deps;
  if (!req || req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  const body = isObj(req.body) ? req.body : {};
  if (!isBrandId(body.rid)) return reply(400, { error: 'bad_rid' });
  if (!AM.BOOKING_ID_RE.test(String(body.booking_id))) return reply(400, { error: 'bad_request', field: 'booking_id' });
  const a = await admit(deps, req, body.rid, 'marketing.edit');
  if (a.fail) return a.fail;
  const t = now();
  let last = null;
  let tx;
  try {
    tx = await db.ref(`${bookingsPath(body.rid)}/${body.booking_id}`).transaction((cur) => {
      const d = { why: null, week: null, quarter: null };
      last = d;
      if (cur === null) { d.why = 'not_found'; return null; }   // null-first: re-runs on the real record
      if (!isObj(cur) || !AM.WEEK_RE.test(String(cur.week))) { d.why = 'current_malformed'; return undefined; }
      d.week = cur.week; d.quarter = quarterOfRec(cur);
      if (cur.state === 'cancelled') { d.why = 'already_cancelled'; return undefined; }
      if (t > AM.cancelDeadline(cur.week)) { d.why = 'past_deadline'; return undefined; }
      d.why = 'write';
      return { ...cur, state: 'cancelled', cancelled_at: t };
    });
  } catch (_) { return UNAVAILABLE(); }
  const why = last && last.why;
  if (why === 'not_found') return reply(404, { error: 'not_found' });
  if (why !== 'write' && why !== 'already_cancelled') return reply(409, { error: why || 'refused' });
  if (why === 'write' && !(tx && tx.committed)) return UNAVAILABLE();
  // r4 §2.4: once the cancel is durable, the cleanup always runs — on the already-cancelled retry too (a failed cleanup is never stranded):
  // the slot, then the claim (a free week's quarter given back, Q4), each only while it still names this booking
  try {
    await db.ref(slotPath(last.week)).transaction((cur) => {
      if (cur === null) return null;
      return isObj(cur) && cur.rid === body.rid && cur.booking_id === body.booking_id ? null : undefined;   // Codex #811 #3: ids are client-made — the rid too (as clearNames)
    });
    if (last.quarter) await dropClaim(db, body.rid, last.quarter, body.booking_id);
  } catch (_) { return UNAVAILABLE(); }
  if (why === 'already_cancelled') return reply(409, { error: 'already_cancelled' });   // today's answer, after the cleanup
  return reply(200, { ok: true, booking_id: body.booking_id, state: 'cancelled' });
}

// ── the hidden-day recorder (called by ratings/aggregate-producer after it publishes) ─────────────────────────────────────────
// For each HN day D the producer just CLOSED: ONE read of that week's slot; when it names this rid, the day is recorded on the booking —
// shown, or hidden with its reason — «at the day's close» (the run closes yesterday at 04:30 HN): the rating term against the rating the
// run just published (a later drop marks a day hidden — the restaurant's way, Q7), then the pause term over the 30 HN days ENDING on D,
// [D − 29, D + 1). Precedence: config unknown ⇒ unknown; rating ⇒ rating; pause data unknown ⇒ unknown; paused-heavy ⇒ paused; else
// shown. The pause inputs are read ONCE per call, and only once a closed day's slot names this rid. A hidden day is never charged
// (anuncio-model hiddenDays, the ledger's pro-rata input). → the days written
async function recordAnuncioDays(db, rid, closedDays, publishedStats) {
  const written = [];
  let thresholds; let pauseIn;   // pauseIn: undefined (unread) | { hours, events } | null (unknown)
  for (const day of closedDays) {
    const week = AM.weekOf(Date.parse(`${day}T12:00:00Z`));
    const slot = await val(db, slotPath(week));
    if (!isObj(slot) || slot.rid !== rid || !AM.BOOKING_ID_RE.test(String(slot.booking_id))) continue;
    if (thresholds === undefined) thresholds = (await CFG.readMarketingConfig(db)).thresholds;
    const r = AM.ratingEligibility(publishedStats, thresholds);
    let entry;
    if (!r.ok) entry = { state: 'hidden', reason: r.reasons.includes('config_unavailable') ? 'unknown' : 'rating' };
    else {
      if (pauseIn === undefined) { try { pauseIn = await pauseInputs(db, rid); } catch (_) { pauseIn = null; } }
      const end = dayStart(day) + DAY_MS;
      entry = pauseIn === null ? { state: 'hidden', reason: 'unknown' }
        : pausedHeavy(pauseIn, thresholds, end - 30 * DAY_MS, end) ? { state: 'hidden', reason: 'paused' } : { state: 'shown' };
    }
    await db.ref(`${bookingsPath(rid)}/${slot.booking_id}/days/${day}`).set(entry);
    written.push(day);
  }
  return written;
}

module.exports = { getAnuncioWeeksCore, anuncioBookCore, anuncioCancelCore, recordAnuncioDays, newBookingId, releaseOrphan, isVoid };
