// PLAN-driver-min-version-gate r2 parts A + C — the driver client's BUILD REPORT and SELF-HEAL decisions (pure; index.html owns the I/O).
//   A  report driver_build/{uid} = { build_code, shift_id, reported_at } (rules: own uid, shift_id === drivers/{uid}/current_shift_id,
//      reported_at === now). The server gate admits a driver for NEW automatic placements only when that report carries the CURRENT
//      shift id and build_code ≥ config/driver_min_version — so the report fires on the first / a new shift id (shift start, a cold
//      start mid-shift, a reload onto a new build), on foreground, and on accept. No TTL: a backgrounded driver keeps its report.
//   C  the hard refresh: below the floor ⇒ refresh, deferred until OFF-TASK (held work is never interrupted), at most once per
//      (floor, build) per session (a floor set above the deployed build can never reload-loop); a malformed floor never refreshes.
//      A new service worker taking control of an already-controlled page ⇒ the same deferred refresh (the bootstrap reload handler:
//      the next deploy reaches an open page without a manual reload). Invisible: no copy, no UI.
const LIVE = new Set(['assigned', 'accepted', 'in_progress']);
const KEY = 'driver_build_refresh';   // sessionStorage: the (floor, build) already refreshed for

export const floorOf = (v) => (Number.isSafeInteger(v) && v > 0 ? v : null);
export const needsUpdate = (buildCode, floorVal) => { const f = floorOf(floorVal); return f !== null && buildCode < f; };
const shiftOf = (d) => (d && typeof d.current_shift_id === 'string' && d.current_shift_id ? d.current_shift_id : null);

export function isOffTask(driver, tasks, uid) {
  if (driver && driver.current_task_id) return false;
  for (const t of Object.values(tasks || {})) if (t && t.assigned_driver_id === uid && LIVE.has(t.status)) return false;
  return true;
}

export function makeBuildSync({ buildCode, uid, report, hardRefresh, storage }) {
  let driver = null, tasks = {}, floor = null, newWorker = false, reported = null, done = false, seenDriver = false, seenTasks = false;
  const read = () => { try { return storage && storage.getItem(KEY); } catch (_) { return null; } };
  const mark = (tag) => { try { if (storage) storage.setItem(KEY, tag); } catch (_) { /* best-effort */ } };

  async function send(shiftId) {
    try { if (await report(shiftId)) reported = shiftId; } catch (_) { /* best-effort: retried on the next trigger */ }
  }
  function maybeRefresh() {
    if (done || !seenDriver || !seenTasks || !isOffTask(driver, tasks, uid)) return;   // decide only on a KNOWN state (both feeds delivered)
    let tag = null;
    if (needsUpdate(buildCode, floor)) tag = `floor:${floorOf(floor)}:${buildCode}`;
    else if (newWorker) tag = `worker:${buildCode}`;
    if (!tag || read() === tag) return;
    done = true; mark(tag); hardRefresh();
  }
  return {
    onDriver(rec) {
      driver = rec || null; seenDriver = true;
      const s = shiftOf(driver);
      if (s && s !== reported) send(s);
      maybeRefresh();
    },
    onTasks(t) { tasks = t || {}; seenTasks = true; maybeRefresh(); },
    onForeground() { const s = shiftOf(driver); if (s) send(s); maybeRefresh(); },
    onAccept() { const s = shiftOf(driver); if (s) send(s); },
    onFloor(v) { floor = v; maybeRefresh(); },
    onNewWorker({ hadController }) { if (hadController) newWorker = true; maybeRefresh(); },
  };
}

// ── the I/O (firebase fns INJECTED: fb = { ref, update, onValue, serverTimestamp } — index.html passes its own firebase-database
//    imports, as it does for tasks/{id}/arrived; the SDK module stays frozen) ──
// driver_build/{uid} ← { build_code, shift_id, reported_at: server now }. Best-effort: true when committed, false on any failure
// (a rules denial included) — never throws, never blocks the driver.
export async function reportDriverBuild(fb, db, uid, shiftId, buildCode) {
  try { await fb.update(fb.ref(db, `driver_build/${uid}`), { build_code: buildCode, shift_id: shiftId, reported_at: fb.serverTimestamp() }); return true; }
  catch (_) { return false; }
}
// the owner-set floor, RAW (null when absent or unreadable); makeBuildSync judges it. Returns the unsubscribe.
export function subscribeToDriverMinVersion(fb, db, callback) {
  return fb.onValue(fb.ref(db, 'config/driver_min_version'), (snap) => callback(snap.val()), () => callback(null));
}
