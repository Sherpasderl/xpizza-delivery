// build-sync.test.js — PLAN-driver-min-version-gate r2 parts A + C (the driver client): the REAL build-sync.js decisions.
//   A  the build REPORT (driver_build/{uid}) fires when the driver record first shows a shift id or a NEW one (shift start, a cold
//      start mid-shift, a reload onto a new build), on foreground, and on accept; never off shift; a failed report is retried.
//   C  the SELF-HEAL hard refresh: below the owner's floor (config/driver_min_version) ⇒ refresh, deferred until OFF-TASK, once per
//      (floor, build) per session (no reload loop on a floor set above the deployed build); a malformed floor never refreshes; a NEW
//      service worker taking control of an already-controlled page ⇒ refresh when off-task (the bootstrap reload handler); the
//      FIRST install (no prior controller) never reloads.
// Run: node build-sync.test.js
import assert from 'node:assert/strict';
import { floorOf, needsUpdate, isOffTask, makeBuildSync } from './build-sync.js';

let n = 0; const ok = (l) => console.log(`  ok ${++n} ${l}`);
const UID = 'u_drv_bs_1';
const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };
function rig({ buildCode = 3, reportImpl } = {}) {
  const reports = []; let refreshes = 0; const storage = memStore();
  const sync = makeBuildSync({ buildCode, uid: UID, storage,
    report: async (shiftId) => { reports.push(shiftId); if (reportImpl) return reportImpl(shiftId); return true; },
    hardRefresh: () => { refreshes++; } });
  return { sync, reports, storage, refreshes: () => refreshes };
}
const onShift = (sid, over = {}) => ({ active: true, status: 'available', current_shift_id: sid, ...over });
const flush = () => new Promise((r) => setImmediate(r));

// ── floorOf / needsUpdate: only a positive safe integer is a floor ──
assert.equal(floorOf(5), 5);
for (const bad of [undefined, null, 0, -1, 2.5, '5', NaN, Infinity, {}, true]) assert.equal(floorOf(bad), null, `🔴 BS-FLOOR: ${String(bad)} is no floor`);
assert.equal(needsUpdate(3, 4), true, '🔴 BS-BELOW: build 3 < floor 4 ⇒ update');
assert.equal(needsUpdate(4, 4), false, '🔴 BS-BELOW: build 4 = floor 4 ⇒ none');
assert.equal(needsUpdate(5, 4), false);
assert.equal(needsUpdate(3, null), false, 'absent floor ⇒ none');
assert.equal(needsUpdate(3, 'x'), false, 'malformed floor ⇒ none (a client never refreshes on bad data)');
ok('floorOf / needsUpdate: a positive safe integer only; below ⇒ update, at/above/absent/malformed ⇒ none');

// ── isOffTask: no current task AND no live own task (an offer counts as work) ──
assert.equal(isOffTask(null, {}, UID), true, 'signed-out / no record ⇒ off-task');
assert.equal(isOffTask(onShift('s1'), {}, UID), true);
assert.equal(isOffTask(onShift('s1', { current_task_id: 'o1_pickup' }), {}, UID), false, '🔴 BS-IDLE: a current task is work');
for (const st of ['assigned', 'accepted', 'in_progress']) {
  assert.equal(isOffTask(onShift('s1'), { o2_pickup: { assigned_driver_id: UID, status: st } }, UID), false, `🔴 BS-IDLE: an own ${st} task is work`);
}
assert.equal(isOffTask(onShift('s1'), { o2_pickup: { assigned_driver_id: UID, status: 'completed' }, o3_pickup: { assigned_driver_id: 'other', status: 'assigned' } }, UID), true, 'terminal own / other driver tasks are not work');
ok('isOffTask: a current task or any own assigned/accepted/in_progress task blocks; terminal / other-driver tasks do not');

// ── A: the report triggers ──
{
  const r = rig();
  r.sync.onDriver(null); r.sync.onDriver({ active: false, status: 'off_shift', current_shift_id: null }); await flush();
  assert.deepEqual(r.reports, [], 'off shift ⇒ no report');
  r.sync.onDriver(onShift('s1')); await flush();
  assert.deepEqual(r.reports, ['s1'], '🔴 BS-REPORT: the first shift id seen ⇒ one report (shift start / cold start mid-shift / reload onto a new build)');
  r.sync.onDriver(onShift('s1', { lat: 1 })); await flush();
  assert.deepEqual(r.reports, ['s1'], 'the same shift on a later record ⇒ no re-report');
  r.sync.onForeground(); await flush();
  assert.deepEqual(r.reports, ['s1', 's1'], '🔴 BS-FG: foreground re-reports the current shift');
  r.sync.onAccept(); await flush();
  assert.deepEqual(r.reports, ['s1', 's1', 's1'], '🔴 BS-ACCEPT: accept re-reports the current shift');
  r.sync.onDriver(onShift('s2')); await flush();
  assert.deepEqual(r.reports.at(-1), 's2', '🔴 BS-REPORT: a NEW shift id ⇒ a report stamped with it');
  r.sync.onDriver({ active: false, status: 'off_shift', current_shift_id: null }); r.sync.onForeground(); r.sync.onAccept(); await flush();
  assert.equal(r.reports.length, 4, 'after clock-out: foreground / accept report nothing');
}
{
  let fail = true;
  const r = rig({ reportImpl: async () => { if (fail) throw new Error('offline'); return true; } });
  r.sync.onDriver(onShift('s1')); await flush();
  fail = false;
  r.sync.onDriver(onShift('s1')); await flush();
  assert.deepEqual(r.reports, ['s1', 's1'], '🔴 BS-RETRY: a failed report is retried on the next record of the same shift (never marked done)');
}
ok('A: reports on the first / a new shift id, on foreground and on accept; never off shift; a failed report is retried');

// ── C: the self-heal ──
{
  const r = rig({ buildCode: 3 });
  r.sync.onFloor(4); r.sync.onDriver(onShift('s1', { current_task_id: 'o1_pickup' })); r.sync.onTasks({}); await flush();
  assert.equal(r.refreshes(), 0, '🔴 BS-DEFER: below floor but ON a task ⇒ no refresh yet (held work is never interrupted)');
  r.sync.onTasks({ o1_pickup: { assigned_driver_id: UID, status: 'accepted' } }); r.sync.onDriver(onShift('s1')); await flush();
  assert.equal(r.refreshes(), 0, '🔴 BS-DEFER: an own accepted task still blocks');
  r.sync.onTasks({ o1_pickup: { assigned_driver_id: UID, status: 'completed' } }); await flush();
  assert.equal(r.refreshes(), 1, '🔴 BS-HEAL: below floor + off-task ⇒ ONE hard refresh');
  r.sync.onTasks({}); r.sync.onFloor(4); await flush();
  assert.equal(r.refreshes(), 1, 'no second refresh in this page');
}
{
  const r = rig({ buildCode: 3 });
  r.sync.onDriver(onShift('s1')); r.sync.onTasks({}); r.sync.onFloor(4); await flush();
  assert.equal(r.refreshes(), 1);
  // the reload came back on the SAME (stale) build with the same session storage → never loop
  const again = makeBuildSync({ buildCode: 3, uid: UID, storage: r.storage, report: async () => true, hardRefresh: () => { throw new Error('🔴 BS-LOOP: refreshed twice for the same (floor, build)'); } });
  again.onDriver(onShift('s1')); again.onTasks({}); again.onFloor(4); await flush();
  let raised = 0;
  const later = makeBuildSync({ buildCode: 3, uid: UID, storage: r.storage, report: async () => true, hardRefresh: () => { raised++; } });
  later.onDriver(onShift('s1')); later.onTasks({}); later.onFloor(5); await flush();
  assert.equal(raised, 1, 'a HIGHER floor is a new attempt');
}
{
  const r = rig({ buildCode: 4 });
  r.sync.onDriver(onShift('s1')); r.sync.onTasks({});
  for (const f of [4, 3, null, 'x', -1]) r.sync.onFloor(f);
  await flush();
  assert.equal(r.refreshes(), 0, '🔴 BS-HEAL: at/above/absent/malformed floor ⇒ never refresh');
}
ok('C: below floor ⇒ refresh deferred until off-task; once per (floor, build) per session (no loop); at/above/absent/malformed ⇒ none');

{
  const r = rig({ buildCode: 3 });
  r.sync.onDriver(onShift('s1', { current_task_id: 'o1_pickup' })); r.sync.onTasks({});
  r.sync.onNewWorker({ hadController: false }); await flush();
  r.sync.onDriver(onShift('s1')); await flush();
  assert.equal(r.refreshes(), 0, '🔴 BS-SW: the FIRST install (no prior controller) never reloads');
  r.sync.onDriver(onShift('s1', { current_task_id: 'o1_pickup' }));
  r.sync.onNewWorker({ hadController: true }); await flush();
  assert.equal(r.refreshes(), 0, '🔴 BS-SW: a new worker while on a task ⇒ deferred');
  r.sync.onDriver(onShift('s1')); await flush();
  assert.equal(r.refreshes(), 1, '🔴 BS-SW: a new worker over a controlled page ⇒ refresh once off-task (the bootstrap reload handler)');
}
ok('C bootstrap: a new service worker over an already-controlled page ⇒ refresh when off-task; the first install never reloads');

console.log(`build-sync: OK (${n})`);
