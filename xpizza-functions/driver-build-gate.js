'use strict';
// PLAN-driver-min-version-gate r2 part B (advisor rulings 12-13) — THE server minimum-driver-build gate for NEW AUTOMATIC placement.
// ONE place, two calls, used by all three automatic routes (autoAssignOnOrderCreate, monitorAssignmentTimeout's reassign,
// sweepPendingOrders):
//   keepEligible(db, eligible, drivers)  — inside pickEligibleDriver: drops every candidate the floor excludes (in place); → whether
//                                          any candidate is left (false ⇒ the route's existing no-taker branch)
//   refusedAfterClaim(db, uid)           — right after the route's delivery claim, before its finalize write (the auto-accept-stacked
//                                          finalize included): FRESH floor + report + current_shift_id; true ⇒ the route rolls the
//                                          claim back / releases it, with its existing no-taker alert
// Floor = config/driver_min_version (owner-set):
//   absent            → OFF: every candidate kept, nothing refused, ONLY the floor is read (driver_build stays inert) — today, verbatim
//   positive integer  → a driver is admitted iff driver_build/{uid} (the driver client's report, rules-bound: own uid, shift_id ===
//                       the live shift, reported_at = server now) carries the CURRENT drivers/{uid}/current_shift_id AND
//                       build_code ≥ floor. No TTL: a backgrounded driver keeps a live-shift report.
//   anything else, or ANY gate read failing → fail-closed: no automatic placement + ONE keyed alert (set-if-absent)
// BOUNDED (Codex #864): every gate read and the alert write race a deadline — the caller's claim deadline (`end`) after a claim,
// else GATE_MS (= sequencing/writer POST_CLAIM_MS: one budget). A stall IS a failed read ⇒ fail-closed + the alert, within the bound.
// RUN SCOPE (advisor 12-14): a sweep run passes ONE runScope(): the first unavailable read marks the floor «unknown» for the rest of
// that run (no more reads, no more waiting, ONE alert); the next run reads fresh. autoAssign / timeout run one order each (no scope).
// Manual Dispatch assign and reassign are EXEMPT (owner-decided; Central shows «app desactualizada»). Held work is never gated: this
// only ever skips / refuses a NEW automatic placement. No brand branching. No PII (uids only in logs).
const { bounded } = require('./sequencing/bounded');
const GATE_MS = 3000;   // = sequencing/writer.js POST_CLAIM_MS (driver-build-gate.test pins the equality)
const FLOOR_PATH = 'config/driver_min_version';
const NODE = 'driver_build';
const ALERT_PATH = 'dispatcher_alerts/driver_min_version_invalid';
// (the ref() calls spell these paths as LITERALS so tools/rtdb-ref-scan.js resolves them — out of the gated families)
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isFloor = (v) => Number.isSafeInteger(v) && v > 0;

const runScope = ({ ms = GATE_MS } = {}) => ({ unknown: false, alerted: false, ms });
const left = (end) => Math.max(0, end - Date.now());
const ALERT_MS = 500;   // the last slice of every gate budget is the keyed alert's: a stalled read never eats the alert's time
const readLeft = (end) => Math.max(0, end - ALERT_MS - Date.now());
const unavailable = (run) => { if (run) run.unknown = true; return { state: 'bad', reason: 'unavailable' }; };

async function readFloor(db, end = Date.now() + GATE_MS, run = null) {
  if (run && run.unknown) return { state: 'bad', reason: 'unavailable' };   // this run already saw the floor stall: fail-closed, no wait
  let v;
  try { v = (await bounded(db.ref('config/driver_min_version').once('value'), readLeft(end))).val(); } catch (_) { return unavailable(run); }
  if (v === null || v === undefined) return { state: 'off' };
  return isFloor(v) ? { state: 'on', floor: v } : { state: 'bad', reason: 'invalid' };
}
const buildOk = (floor, rec, currentShiftId) => isObj(rec) && Number.isSafeInteger(rec.build_code) && rec.build_code >= floor
  && typeof currentShiftId === 'string' && currentShiftId.length > 0 && rec.shift_id === currentShiftId;

// ONE keyed alert per bad state (set-if-absent: a person clears it after fixing the floor; never repeated per order / per run)
async function alertBad(db, reason, end, run) {
  if (run) { if (run.alerted) return; run.alerted = true; }   // one alert per run
  console.error(`driver-min-version: floor ${reason} — automatic placement held`);
  try {
    await bounded(db.ref('dispatcher_alerts/driver_min_version_invalid').transaction((cur) => (cur == null ? { type: 'driver_min_version_invalid', reason, created_at: Date.now() } : undefined), undefined, false), left(end));
  } catch (e) { console.error('driver-min-version: alert failed', e && e.message); }
}

// ONE floor read per call (never per candidate); before any claim, bounded by the run's / its own GATE_MS
async function keepEligible(db, eligible, drivers, run = null) {
  const ms = (run && run.ms) || GATE_MS; const end = Date.now() + ms;
  let f = await readFloor(db, end, run);
  if (f.state === 'off') return eligible.length > 0;
  let builds = null;
  if (f.state === 'on') { try { builds = (await bounded(db.ref('driver_build').once('value'), readLeft(end))).val() || {}; } catch (_) { f = unavailable(run); } }
  if (f.state === 'bad') { eligible.splice(0, eligible.length); await alertBad(db, f.reason, Date.now() + ms, run); return false; }
  const kept = eligible.filter((c) => buildOk(f.floor, builds[c.driverId], drivers && drivers[c.driverId] && drivers[c.driverId].current_shift_id));
  eligible.splice(0, eligible.length, ...kept);
  return eligible.length > 0;
}

// after the claim: FRESH reads, all within the caller's claim deadline `end` (none given ⇒ its own GATE_MS); never throws
async function refusedAfterClaim(db, uid, end = null, run = null) {
  if (!(end > 0)) end = Date.now() + ((run && run.ms) || GATE_MS);
  const f = await readFloor(db, end, run);
  if (f.state === 'off') return false;
  if (f.state === 'bad') { await alertBad(db, f.reason, end, run); return true; }
  let rec, shift;
  try {
    [rec, shift] = await bounded(Promise.all([db.ref(`driver_build/${uid}`).once('value'), db.ref(`drivers/${uid}/current_shift_id`).once('value')]), readLeft(end));
  } catch (_) { unavailable(run); await alertBad(db, 'unavailable', end, run); return true; }
  const okNow = buildOk(f.floor, rec.val(), shift.val());
  if (!okNow) console.warn(`driver-min-version: ${uid} below the floor / not reported on the live shift at the claim — refused`);
  return !okNow;
}

module.exports = {
  ALERT_MS, FLOOR_PATH, NODE, ALERT_PATH, GATE_MS, runScope, readFloor, buildOk, keepEligible, refusedAfterClaim };
