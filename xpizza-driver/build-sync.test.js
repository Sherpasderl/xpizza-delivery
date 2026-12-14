// build-sync.test.js — PLAN-driver-min-version-gate r2 parts A + C (the driver client): the REAL build-sync.js decisions.
//   A  the build REPORT (driver_build/{uid}) fires when the driver record first shows a shift id or a NEW one (shift start, a cold
//      start mid-shift, a reload onto a new build), on foreground, and on accept; never off shift; a failed report is retried.
//   C  the SELF-HEAL hard refresh: below the owner's floor (config/driver_min_version) ⇒ refresh, deferred until OFF-TASK, once per
//      (floor, build) per session (no reload loop on a floor set above the deployed build); a malformed floor never refreshes; a NEW
//      service worker taking control of an already-controlled page ⇒ refresh when off-task (the bootstrap reload handler); the
//      FIRST install (no prior controller) never reloads.
//   Codex #864: a feed ERROR is unknown, never idle (P2-5); the host re-checks idle right before navigating (P2-4); no reload without
//      a PERSISTED (floor, build) marker (P2-6).
// Run: node build-sync.test.js
import assert from 'node:assert/strict';
import { floorOf, needsUpdate, isOffTask, makeBuildSync } from './build-sync.js';

let n = 0; const ok = (l) => console.log(`  ok ${++n} ${l}`);
const UID = 'u_drv_bs_1';
const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };   // the Storage API subset build-sync uses
function rig({ buildCode = 3, reportImpl } = {}) {
  const reports = []; let refreshes = 0; const storage = memStore();
  const sync = makeBuildSync({ buildCode, uid: UID, storage,
    report: async (shiftId) => { reports.push(shiftId); if (reportImpl) return reportImpl(shiftId); return true; },
    hardRefresh: (go) => { if (go()) refreshes++; } });   // a refresh = the host navigates (go() allowed it)
  sync.onReadiness('ready');   // the feed is healthy (P2-5 cells drive readiness through the real feed)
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
  const again = makeBuildSync({ buildCode: 3, uid: UID, storage: r.storage, report: async () => true, hardRefresh: (go) => { if (go()) throw new Error('🔴 BS-LOOP: refreshed twice for the same (floor, build)'); } });
  again.onReadiness('ready'); again.onDriver(onShift('s1')); again.onTasks({}); again.onFloor(4); await flush();
  let raised = 0;
  const later = makeBuildSync({ buildCode: 3, uid: UID, storage: r.storage, report: async () => true, hardRefresh: (go) => { if (go()) raised++; } });
  later.onReadiness('ready'); later.onDriver(onShift('s1')); later.onTasks({}); later.onFloor(5); await flush();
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

// ── Codex #864 P2-5: a feed ERROR is not a confirmed idle state. Through the REAL driver-feed.js controller (wired exactly as
//    index.html wires it: onDriver / onTasks / onReadiness → build-sync), a driver/task subscription error while on an accepted task
//    never refreshes; the refresh waits until BOTH feeds are healthy again and idle. ──
{
  const { makeDriverFeed } = await import('./driver-feed.js');
  const L = { tasks: new Set(), driver: new Set(), hist: { primary: new Set(), legacy: new Set() }, orders: new Map() };
  const val = { tasks: undefined, driver: undefined, hist: {}, orders: new Map() };
  const fire = (set, ...a) => { for (const l of [...set]) l.cb(...a); };
  const err = (set) => { for (const l of [...set]) l.onError && l.onError(new Error('disconnected')); };
  let refreshes = 0;
  const sync = makeBuildSync({ buildCode: 3, uid: UID, storage: memStore(), report: async () => true, hardRefresh: (go) => { if (go()) refreshes++; } });
  makeDriverFeed({
    filterLiveOrders: (m) => m || {},
    subscribeOwnTasks(cb, onError) { const l = { cb, onError }; L.tasks.add(l); if (val.tasks !== undefined) cb(val.tasks); return () => L.tasks.delete(l); },
    subscribeOrder(oid, cb, _rev, onError) { const l = { cb, onError }; if (!L.orders.has(oid)) L.orders.set(oid, new Set()); L.orders.get(oid).add(l); if (val.orders.has(oid)) cb(val.orders.get(oid)); return () => L.orders.get(oid).delete(l); },
    subscribeHistory(w, cb, onError) { const l = { cb, onError }; L.hist[w].add(l); if (val.hist[w] !== undefined) cb(val.hist[w]); return () => L.hist[w].delete(l); },
    reconcileOrderOnce: async () => ({ value: null, keep: false }),
    subscribeOwnDriver(cb, onError) { const l = { cb, onError }; L.driver.add(l); if (val.driver !== undefined) cb(val.driver); return () => L.driver.delete(l); },
    onReconnect: () => () => {},
    emit: { onOrders() {}, onTasks: (t) => sync.onTasks(t), onReadiness: (r) => sync.onReadiness(r), onDriver: (d) => sync.onDriver(d) },
  }).start();
  sync.onFloor(4);
  const busy = { o1_pickup: { order_id: 'o1', type: 'pickup', assigned_driver_id: UID, status: 'accepted' }, o1_delivery: { order_id: 'o1', type: 'delivery', assigned_driver_id: UID, status: 'accepted' } };
  val.orders.set('o1', { status: 'preparing' });
  val.driver = onShift('s1'); fire(L.driver, val.driver);
  val.tasks = busy; fire(L.tasks, busy);
  val.hist.primary = {}; fire(L.hist.primary, {}); val.hist.legacy = {}; fire(L.hist.legacy, {});
  await flush();
  assert.equal(refreshes, 0, 'on an accepted task ⇒ no refresh');
  err(L.tasks); await flush();
  assert.equal(refreshes, 0, '🔴 BS-FEEDERR: a TASK subscription error (onTasks({}), feed loading) with a healthy driver record is not idle ⇒ no refresh mid-task');
  err(L.driver); await flush();
  assert.equal(refreshes, 0, '🔴 BS-FEEDERR: + a driver subscription ERROR (onDriver(null)) is not idle ⇒ no refresh mid-task');
  const done = { o1_pickup: { ...busy.o1_pickup, status: 'completed' }, o1_delivery: { ...busy.o1_delivery, status: 'completed' } };
  val.tasks = done; fire(L.tasks, done); await flush();
  assert.equal(refreshes, 0, '🔴 BS-FEEDERR: the tasks feed recovered but the driver feed is still errored ⇒ still no refresh');
  fire(L.driver, onShift('s1')); await flush();
  assert.equal(refreshes, 1, 'both feeds healthy again and idle ⇒ the refresh');
}
ok('P2-5: a feed error (driver or tasks) is unknown, never idle — no refresh until both feeds are healthy again and the driver is off-task');

// ── Codex #864 P2-4: the host's refresh re-checks "idle now" right before navigating (the REAL hardRefreshForBuild, lifted from
//    index.html): a task accepted during the cache / worker cleanup ⇒ no reload; it defers and refreshes once idle again. ──
{
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const a = html.indexOf('function hardRefreshForBuild('); const z = html.indexOf('\nfunction startBuildSync(', a);
  assert.ok(a > 0 && z > a, 'premise: hardRefreshForBuild found');
  let reloads = 0; let releaseCleanup = null;
  const fakeWindow = { caches: {} };
  const caches = { keys: () => new Promise((r) => { releaseCleanup = () => r(['v1']); }), delete: async () => true };
  const host = new Function('window', 'caches', 'swRegistration', 'location', `${html.slice(a, z)}\nreturn hardRefreshForBuild;`)(fakeWindow, caches, { update: async () => {} }, { reload: () => { reloads++; } });
  const sync = makeBuildSync({ buildCode: 3, uid: UID, storage: memStore(), report: async () => true, hardRefresh: host });
  sync.onReadiness('ready'); sync.onFloor(4); sync.onDriver(onShift('s1')); sync.onTasks({}); await flush();
  assert.ok(releaseCleanup, 'idle + below floor ⇒ the host started its cleanup');
  sync.onTasks({ o9_pickup: { assigned_driver_id: UID, status: 'assigned' } });   // an offer lands DURING the cleanup
  releaseCleanup(); await flush(); await flush();
  assert.equal(reloads, 0, '🔴 BS-NAVCHECK: a task that arrived during the cleanup ⇒ NO reload (re-checked right before navigating)');
  releaseCleanup = null;
  sync.onTasks({ o9_pickup: { assigned_driver_id: UID, status: 'completed' } }); await flush();
  assert.ok(releaseCleanup, '🔴 BS-NAVCHECK: deferred, not dropped — idle again ⇒ the refresh is attempted again');
  releaseCleanup(); await flush(); await flush();
  assert.equal(reloads, 1, 'idle at navigation time ⇒ ONE reload');
}
ok('P2-4: the real host refresh re-checks idle right before navigating — work that arrives during the cleanup cancels the reload; it retries once idle');

// ── Codex #864 P2-6: no automatic reload unless the (floor, build) guard marker PERSISTED — missing / throwing / non-persisting
//    storage ⇒ never auto-reload (Central's «app desactualizada» still shows it; the server gate still holds placements). ──
{
  const stores = {
    missing: null,
    throwing: { getItem: () => { throw new Error('SecurityError'); }, setItem: () => { throw new Error('SecurityError'); } },
    nonPersisting: { getItem: () => null, setItem: () => {} },   // e.g. a private-mode quota of 0: the write "succeeds", nothing is kept
    quotaAtWrite: (() => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), removeItem: (k) => m.delete(k),
      setItem: (k, v) => { if (k === 'driver_build_refresh') throw new Error('QuotaExceededError'); m.set(k, String(v)); } }; })(),   // the probe fits, the marker does not
  };
  for (const [name, storage] of Object.entries(stores)) {
    for (let load = 0; load < 3; load++) {   // three page loads of the same stale build under the same floor
      let refreshes = 0, calls = 0;
      const s = makeBuildSync({ buildCode: 3, uid: UID, storage, report: async () => true, hardRefresh: (go) => { calls++; if (go()) refreshes++; } });
      s.onReadiness('ready'); s.onFloor(4); s.onDriver(onShift('s1')); s.onTasks({}); await flush();
      assert.equal(refreshes, 0, `🔴 BS-STORM: ${name} storage ⇒ no automatic reload (load ${load + 1})`);
      if (name !== 'quotaAtWrite') assert.equal(calls, 0, `🔴 BS-STORM-PROBE: ${name} storage can never remember a refresh ⇒ the host is never called (no cache wipe each load)`);
    }
  }
  let refreshes = 0; const storage = memStore();
  const s = makeBuildSync({ buildCode: 3, uid: UID, storage, report: async () => true, hardRefresh: (go) => { if (go()) refreshes++; } });
  s.onReadiness('ready'); s.onFloor(4); s.onDriver(onShift('s1')); s.onTasks({}); await flush();
  assert.equal(refreshes, 1, 'a working store ⇒ the one refresh');
  assert.equal(storage.getItem('driver_build_refresh'), 'floor:4:3', 'its marker persisted BEFORE navigating');
}
ok('P2-6: the reload needs a persisted (floor, build) marker — missing, throwing or non-persisting storage ⇒ never an automatic reload (no storm)');

console.log(`build-sync: OK (${n})`);
