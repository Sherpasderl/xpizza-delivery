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
// Manual Dispatch assign and reassign are EXEMPT (owner-decided; Central shows «app desactualizada»). Held work is never gated: this
// only ever skips / refuses a NEW automatic placement. No brand branching. No PII (uids only in logs).
const FLOOR_PATH = 'config/driver_min_version';
const NODE = 'driver_build';
const ALERT_PATH = 'dispatcher_alerts/driver_min_version_invalid';
// (the ref() calls spell these paths as LITERALS so tools/rtdb-ref-scan.js resolves them — out of the gated families)
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isFloor = (v) => Number.isSafeInteger(v) && v > 0;

async function readFloor(db) {
  let v;
  try { v = (await db.ref('config/driver_min_version').once('value')).val(); } catch (_) { return { state: 'bad', reason: 'unavailable' }; }
  if (v === null || v === undefined) return { state: 'off' };
  return isFloor(v) ? { state: 'on', floor: v } : { state: 'bad', reason: 'invalid' };
}
const buildOk = (floor, rec, currentShiftId) => isObj(rec) && Number.isSafeInteger(rec.build_code) && rec.build_code >= floor
  && typeof currentShiftId === 'string' && currentShiftId.length > 0 && rec.shift_id === currentShiftId;

// ONE keyed alert per bad state (set-if-absent: a person clears it after fixing the floor; never repeated per order / per run)
async function alertBad(db, reason) {
  console.error(`driver-min-version: floor ${reason} — automatic placement held`);
  try {
    await db.ref('dispatcher_alerts/driver_min_version_invalid').transaction((cur) => (cur == null ? { type: 'driver_min_version_invalid', reason, created_at: Date.now() } : undefined), undefined, false);
  } catch (e) { console.error('driver-min-version: alert failed', e && e.message); }
}

async function keepEligible(db, eligible, drivers) {
  const f = await readFloor(db);
  if (f.state === 'off') return eligible.length > 0;
  let builds = null;
  if (f.state === 'on') { try { builds = (await db.ref('driver_build').once('value')).val() || {}; } catch (_) { f.state = 'bad'; f.reason = 'unavailable'; } }
  if (f.state === 'bad') { eligible.splice(0, eligible.length); await alertBad(db, f.reason); return false; }
  const kept = eligible.filter((c) => buildOk(f.floor, builds[c.driverId], drivers && drivers[c.driverId] && drivers[c.driverId].current_shift_id));
  eligible.splice(0, eligible.length, ...kept);
  return eligible.length > 0;
}

async function refusedAfterClaim(db, uid) {
  const f = await readFloor(db);
  if (f.state === 'off') return false;
  if (f.state === 'bad') { await alertBad(db, f.reason); return true; }
  let rec, shift;
  try {
    [rec, shift] = await Promise.all([db.ref(`driver_build/${uid}`).once('value'), db.ref(`drivers/${uid}/current_shift_id`).once('value')]);
  } catch (_) { await alertBad(db, 'unavailable'); return true; }
  const okNow = buildOk(f.floor, rec.val(), shift.val());
  if (!okNow) console.warn(`driver-min-version: ${uid} below the floor / not reported on the live shift at the claim — refused`);
  return !okNow;
}

module.exports = { FLOOR_PATH, NODE, ALERT_PATH, readFloor, buildOk, keepEligible, refusedAfterClaim };
