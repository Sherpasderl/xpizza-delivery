'use strict';
/**
 * PLAN-driver-min-version-gate r2 part B (advisor rulings 12-13) — the server min-driver-build gate through the REAL automatic routes
 * (index.js autoAssignOnOrderCreate / sweepPendingOrders / monitorAssignmentTimeout through .run, in-process against the RTDB
 * emulator, real 30 s grace + 60 s accept timers), with every driver_build report WRITTEN BY THE REAL CLIENT WRITER
 * (xpizza-driver/build-sync.js reportDriverBuild on the real driver Web SDK db via _web-sdk-loader, under production rules).
 *   MV-OFF-EQ   floor ABSENT ⇒ all three routes place exactly as today: an UNREPORTED driver is offered (auto, sweep, timeout) and
 *               driver_build is never read (rule 27: the node is inert until the floor is set).
 *   MV-AUTO     floor set: a below-floor driver at the hub is skipped for an at-floor driver farther away; only below-floor /
 *               unreported / stale-shift drivers ⇒ no assignment + no_drivers_available.
 *   MV-SWEEP    the sweep re-offer skips a below-floor driver.        MV-TIMEOUT  the timeout reassign skips a below-floor driver.
 *   MV-POST-*   the floor RISES between selection and the claim (the gap seam runs just before the delivery claim transaction):
 *               autoAssign, autoAssign's AUTO-ACCEPT-STACKED finalize (no driver-accept write), sweep and timeout reassign are each
 *               REFUSED after the claim — rolled back / released to SIN ASIGNAR, no assignment survives; the held order is untouched.
 *   MV-SHIFT    a new shift (not yet re-reported) between selection and the claim ⇒ refused.
 *   MV-BAD      a malformed floor ⇒ no automatic placement + ONE keyed dispatcher alert.
 *   MV-HELD     a below-floor driver's already-held task (manual Dispatch, exempt) is still accepted through the real driver SDK
 *               under production rules — held work is never gated.
 *   Codex #864 / advisor 12-14:
 *   MV-READS    floor absent ⇒ exactly TWO floor reads per placement (the candidate filter — once per call, never per candidate —
 *               and the FRESH post-claim check), zero driver_build / current_shift_id reads, on all three routes.
 *   MV-LATE     the floor rises DURING the post-claim reads (after the claim) ⇒ refused on all three routes (the gate is LAST).
 *   MV-HANG     a hanging post-claim floor read ⇒ rolled back within the 3 s bound + the alerts, never finalized late.
 *   MV-ISOLATE  autoAssign: a stalled gate on one order never delays another order's invocation; sweep: ONE gate scope per run —
 *               a floor stall costs the run ONE bound, every order is still visited, ONE alert; the next run reads fresh.
 * Synthetic tb_ data only. Run: npm run test:driver-min-version (~8 min: real timers)
 */
require('./_emulator-required')('database');
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
process.env.MAKE_SECRET = process.env.MAKE_SECRET || 'minver-secret';

const path = require('path');
const assert = require('assert');
const { pathToFileURL } = require('url');
require('../lib/admin');
const { getDatabase } = require('firebase-admin/database');
const { getAuth } = require('firebase-admin/auth');
const fns = require('../index');
Object.getPrototypeOf(getAuth()).getUser = async (uid) => ({ uid, disabled: false, tokensValidAfterTime: null });

const db = getDatabase();
assert.match(db.ref().toString(), /^http:\/\/(127\.0\.0\.1|localhost)/);
const ADMIN_NS = 'xpizza-delivery-default-rtdb';   // lib/admin.js databaseURL — the namespace index.js's triggers read
let n = 0;
const ok = (l) => console.log(`  ok ${++n} ${l}`);
const val = async (p) => (await db.ref(p).once('value')).val();
const NOW = Date.now();
const HUB = { hub_lat: 15.53, hub_lng: -88.01 };
const IDENT = { name: 'Tb Mv', ...HUB, phone: '+504', whatsapp_instance: 'i', whatsapp_enabled: false, delivery_radius_km: 9, version: 1, active: true,
  hours: Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((d) => [d, { open: true, start: '00:00', end: '23:59' }])) };
const order = (oid, over = {}) => ({ order_id: oid, restaurant_id: 'tb_mv', status: 'new', order_type: 'delivery', recipient_name: 'Cliente', total: 100, created_at: NOW - 10 * 60000, ...HUB, ...over });
const pk = (oid, over = {}) => ({ order_id: oid, type: 'pickup', status: 'pending', assigned_driver_id: null, restaurant_id: 'tb_mv', destination_lat: HUB.hub_lat, destination_lng: HUB.hub_lng, ...over });
const dl = (oid, over = {}) => ({ order_id: oid, type: 'delivery', status: 'pending', assigned_driver_id: null, ...over });
const taskUpd = (oid, over = {}) => ({ [`tasks/${oid}_pickup`]: pk(oid, over), [`tasks/${oid}_delivery`]: dl(oid, over) });
const driver = (name, shift, over = {}) => ({ name, status: 'available', push_reachable: true, lat: HUB.hub_lat, lng: HUB.hub_lng, active: true, current_shift_id: shift, ...over });
const far = (name, shift, over = {}) => driver(name, shift, { lat: HUB.hub_lat + 0.05, ...over });   // ~5.5 km away
const written = (before, after, ref) => ({ params: { orderId: ref, taskId: ref }, data: { before: { val: () => before }, after: { val: () => after } } });
const alertsOf = async (oid) => Object.values((await val('dispatcher_alerts')) || {}).filter((a) => a && a.order_id === oid).map((a) => a.type);
const auto = (oid) => val(`orders/${oid}`).then((o) => fns.autoAssignOnOrderCreate.run(written(null, o, oid)));
const mon = (oid, drv) => fns.monitorAssignmentTimeout.run(written(null, drv, `${oid}_pickup`));
const sweep = () => fns.sweepPendingOrders.run({});
const assigned = (oid) => val(`tasks/${oid}_delivery/assigned_driver_id`);
const offShiftAllBut = async (keep) => {
  const all = (await val('drivers')) || {};
  await db.ref().update(Object.fromEntries(Object.keys(all).filter((k) => !keep.includes(k)).flatMap((k) => [[`drivers/${k}/status`, 'off_shift'], [`drivers/${k}/active`, false]])));
};
const retire = (oids) => db.ref().update(Object.fromEntries(oids.map((o) => [`orders/${o}/status`, 'cancelled'])));

// READ SPY — every once() path the routes issue (MV-OFF-EQ: driver_build is never read while the floor is absent)
const reads = [];
const readLog = [];   // { p, t } — every once() with its time
const firstRead = (p, since) => (readLog.find((x) => x.p === p && x.t >= since) || {}).t;
const onRead = new Map();     // path → one-shot async action run just before that read
const hangRead = new Map();   // path → how many reads of it stall
const FLOOR = 'config/driver_min_version';
const count = (p) => reads.filter((x) => x === p).length;
const gateNodeReads = () => reads.filter((x) => x === 'driver_build' || x.startsWith('driver_build/') || /^drivers\/[^/]+\/current_shift_id$/.test(x));
(() => {
  let o = Object.getPrototypeOf(db.ref('x'));
  while (o && !Object.prototype.hasOwnProperty.call(o, 'once')) o = Object.getPrototypeOf(o);
  const orig = o.once;
  o.once = function (...a) {
    const p = decodeURIComponent(new URL(this.toString()).pathname).replace(/^\//, ''); reads.push(p); readLog.push({ p, t: Date.now() });
    const h = hangRead.get(p); if (h > 0) { hangRead.set(p, h - 1); return new Promise(() => {}); }   // a stalled read (never settles)
    const act = onRead.get(p); if (act) { onRead.delete(p); return Promise.resolve(act()).then(() => orig.apply(this, a)); }
    return orig.apply(this, a);
  };
})();
// GAP SEAM — an async action run just before a given claim transaction (between selection and the claim)
const gapAt = new Map();
(() => {
  let o = Object.getPrototypeOf(db.ref('x'));
  while (o && !Object.prototype.hasOwnProperty.call(o, 'transaction')) o = Object.getPrototypeOf(o);
  const orig = o.transaction;
  o.transaction = async function (...a) {
    const p = decodeURIComponent(new URL(this.toString()).pathname).replace(/^\//, '');
    const act = gapAt.get(p); if (act) { gapAt.delete(p); await act(); }
    return orig.apply(this, a);
  };
})();

(async () => {
  const { makeWebSdkLoader } = await import(pathToFileURL(path.join(__dirname, '_web-sdk-loader.mjs')).href);
  const fbm = await import(pathToFileURL(path.join(__dirname, '..', 'node_modules', 'firebase', 'database', 'dist', 'index.mjs')).href);
  const fb = { ref: fbm.ref, update: fbm.update, onValue: fbm.onValue, serverTimestamp: fbm.serverTimestamp };
  const BS = await import(pathToFileURL(path.join(__dirname, '..', '..', 'xpizza-driver', 'build-sync.js')).href);
  const clients = new Map(); const loaders = [];
  const client = async (uid) => {
    if (!clients.has(uid)) { const L = makeWebSdkLoader({ project: 'demo-xpizza', site: 'xpizza-driver', uid, ns: ADMIN_NS }); loaders.push(L); clients.set(uid, await L.load()); }
    return clients.get(uid);
  };
  // the REAL client report (rules-bound: own uid, the live shift id, server now)
  const report = async (uid, code) => {
    const X = await client(uid); const shift = await val(`drivers/${uid}/current_shift_id`);
    assert.strictEqual(await BS.reportDriverBuild(fb, X.getDb(), uid, shift, code), true, `the real report for ${uid} commits`);
  };
  try {
    await db.ref().set({ config: { auto_assign_enabled: true, sweep_pending_enabled: true }, restaurants: { tb_mv: { identity: IDENT } } });

    // ── MV-OFF-EQ: floor absent ⇒ today, on all three routes; driver_build never read ──
    await db.ref().update({ 'drivers/dU': driver('U', 'sU1'), 'drivers/dV': far('V', 'sV1'), 'orders/e1': order('e1'), ...taskUpd('e1') });   // TWO candidates (dV farther)
    reads.length = 0;
    await auto('e1');
    assert.strictEqual(count(FLOOR), 2, `🔴 MV-READS auto: floor absent ⇒ exactly 2 floor reads (filter once per call + the fresh post-claim check), got ${count(FLOOR)}`);
    assert.deepStrictEqual(gateNodeReads(), [], '🔴 MV-READS auto: no driver_build / current_shift_id read');
    assert.strictEqual(await assigned('e1'), 'dU', '🔴 MV-OFF-EQ auto: floor absent ⇒ the unreported driver is offered (today)');
    await db.ref().update({ 'drivers/dU/status': 'available', 'orders/e2': order('e2', { created_at: NOW - 30 * 60000 }), ...taskUpd('e2') });
    await retire(['e1']); await db.ref().update(taskUpd('e1', { status: 'cancelled' }));
    reads.length = 0;
    await sweep();
    assert.strictEqual(count(FLOOR), 2, `🔴 MV-READS sweep: exactly 2 floor reads for the one placement, got ${count(FLOOR)}`);
    assert.deepStrictEqual(gateNodeReads(), [], '🔴 MV-READS sweep: no driver_build / current_shift_id read');
    assert.strictEqual(await assigned('e2'), 'dU', '🔴 MV-OFF-EQ sweep: floor absent ⇒ the unreported driver is offered');
    await retire(['e2']); await db.ref().update(taskUpd('e2', { status: 'cancelled' }));
    await db.ref().update({ 'drivers/dX': far('X', 'sX1', { status: 'assigned' }), 'orders/e3': order('e3', { status: 'preparing' }),
      ...taskUpd('e3', { status: 'assigned', assigned_driver_id: 'dX', assignment_attempts: 1 }) });
    reads.length = 0;
    await mon('e3', 'dX');
    assert.strictEqual(count(FLOOR), 2, `🔴 MV-READS timeout: exactly 2 floor reads, got ${count(FLOOR)}`);
    assert.deepStrictEqual(gateNodeReads(), [], '🔴 MV-READS timeout: no driver_build / current_shift_id read');
    assert.strictEqual(await assigned('e3'), 'dU', '🔴 MV-OFF-EQ timeout: floor absent ⇒ the reassign offers the unreported driver');
    await retire(['e3']); await db.ref().update(taskUpd('e3', { status: 'cancelled' }));
    await db.ref().update({ 'drivers/dV/status': 'off_shift', 'drivers/dV/active': false });
    ok('MV-OFF-EQ + MV-READS: floor absent ⇒ all three routes offer an UNREPORTED driver as today, with exactly 2 floor reads per placement (once per filter call, never per candidate) and no driver_build / shift read');

    // ── MV-AUTO ──
    await db.ref().update({ 'config/driver_min_version': 5,
      'drivers/dL': driver('L', 'sL1'), 'drivers/dK': far('K', 'sK1'), 'orders/a1': order('a1'), 'orders/a2': order('a2'), ...taskUpd('a1'), ...taskUpd('a2') });
    await offShiftAllBut(['dL', 'dK']);
    await report('dL', 4); await report('dK', 5);
    await auto('a1');
    assert.strictEqual(await assigned('a1'), 'dK', '🔴 MV-AUTO: the below-floor driver at the hub is skipped; the at-floor driver farther away is offered');
    // only below-floor (dL), unreported (dN) and stale-shift (dK: a new shift, not re-reported) remain
    await db.ref().update({ 'drivers/dK/current_shift_id': 'sK2', 'drivers/dK/status': 'available', 'drivers/dN': driver('N', 'sN1') });
    await retire(['a1']); await db.ref().update(taskUpd('a1', { status: 'cancelled' }));
    await auto('a2');
    assert.strictEqual(await assigned('a2'), null, '🔴 MV-AUTO: only below-floor / unreported / stale-shift drivers ⇒ no assignment');
    assert.ok((await alertsOf('a2')).includes('no_drivers_available'), 'MV-AUTO: ⇒ no_drivers_available');
    await retire(['a2']);
    ok('MV-AUTO: below-floor skipped for an at-floor driver farther away; only below / unreported / stale-shift ⇒ no assignment + alert');

    // ── MV-SWEEP ──
    await report('dK', 5);   // dK re-reports on its new shift sK2
    await db.ref().update({ 'drivers/dK/lat': HUB.hub_lat + 0.05, 'orders/s1': order('s1', { created_at: NOW - 30 * 60000 }), ...taskUpd('s1') });
    await offShiftAllBut(['dL', 'dK']); await db.ref().update({ 'drivers/dL/status': 'available', 'drivers/dL/active': true, 'drivers/dK/status': 'available', 'drivers/dK/active': true });
    await sweep();
    assert.strictEqual(await assigned('s1'), 'dK', '🔴 MV-SWEEP: the sweep re-offer skips the below-floor driver at the hub');
    await retire(['s1']); await db.ref().update(taskUpd('s1', { status: 'cancelled' })); await db.ref('drivers/dK/status').set('available');
    ok('MV-SWEEP: the sweep re-offer skips the below-floor driver');

    // ── MV-TIMEOUT ──
    await db.ref().update({ 'drivers/dX': far('X', 'sX1', { status: 'assigned', active: true }), 'orders/m1': order('m1', { status: 'preparing' }),
      ...taskUpd('m1', { status: 'assigned', assigned_driver_id: 'dX', assignment_attempts: 1 }) });
    await offShiftAllBut(['dL', 'dK', 'dX']); await db.ref().update({ 'drivers/dL/status': 'available', 'drivers/dL/active': true, 'drivers/dK/status': 'available', 'drivers/dK/active': true });
    await mon('m1', 'dX');
    assert.strictEqual(await assigned('m1'), 'dK', '🔴 MV-TIMEOUT: the timeout reassign skips the below-floor driver at the hub');
    await retire(['m1']); await db.ref().update(taskUpd('m1', { status: 'cancelled' })); await db.ref('drivers/dK/status').set('available');
    ok('MV-TIMEOUT: the timeout reassign skips the below-floor driver');

    // ── MV-POST-*: the floor rises between selection and the claim ⇒ refused after the claim ──
    const raise = (v) => () => db.ref('config/driver_min_version').set(v);
    await offShiftAllBut(['dK']); await db.ref().update({ 'drivers/dK/status': 'available', 'drivers/dK/active': true, 'drivers/dK/timeout_until': null });
    // autoAssign
    await db.ref().update({ 'config/driver_min_version': 5, 'orders/p1': order('p1'), ...taskUpd('p1') });
    gapAt.set('tasks/p1_delivery/assigned_driver_id', raise(6));
    await auto('p1');
    assert.strictEqual(await assigned('p1'), null, '🔴 MV-POST-AUTO: the floor rose after selection ⇒ refused after the claim; the claim rolled back');
    assert.strictEqual(await val('tasks/p1_pickup/assigned_driver_id'), null, 'MV-POST-AUTO: no pickup assignment');
    assert.ok((await alertsOf('p1')).includes('no_drivers_available'), 'MV-POST-AUTO: the existing no-taker alert');
    await retire(['p1']); await db.ref('config/driver_min_version').set(5);
    // autoAssign — the AUTO-ACCEPT-STACKED finalize: dK already holds an ACCEPTED same-hub order
    await db.ref().update({ 'orders/h1': order('h1', { status: 'preparing' }), ...taskUpd('h1', { status: 'accepted', assigned_driver_id: 'dK' }),
      'drivers/dK/status': 'at_restaurant', 'drivers/dK/current_task_id': 'h1_pickup', 'orders/p2': order('p2'), ...taskUpd('p2') });
    gapAt.set('tasks/p2_delivery/assigned_driver_id', raise(6));
    await auto('p2');
    assert.strictEqual(await assigned('p2'), null, '🔴 MV-POST-STACK: the auto-accept-stacked placement is refused after the claim (no driver-accept write could have caught it)');
    assert.strictEqual(await val('tasks/p2_pickup/status'), 'pending', 'MV-POST-STACK: never force-accepted');
    assert.strictEqual(await val('tasks/h1_pickup/status'), 'accepted', 'MV-POST-STACK: the HELD order is untouched');
    assert.strictEqual(await assigned('h1'), 'dK');
    await retire(['p2', 'h1']); await db.ref().update({ ...taskUpd('h1', { status: 'cancelled' }), 'drivers/dK/status': 'available', 'drivers/dK/current_task_id': null, 'config/driver_min_version': 5 });
    // sweep
    await db.ref().update({ 'orders/p3': order('p3', { created_at: NOW - 30 * 60000 }), ...taskUpd('p3') });
    gapAt.set('tasks/p3_delivery/assigned_driver_id', raise(6));
    await sweep();
    assert.strictEqual(await assigned('p3'), null, '🔴 MV-POST-SWEEP: refused after the claim; rolled back');
    assert.strictEqual(await val('tasks/p3_pickup/assigned_driver_id'), null);
    assert.ok((await alertsOf('p3')).includes('no_drivers_available'), '🔴 MV-POST-SWEEP: the sweep refusal raises no_drivers_available (Codex #864 P2-3)');
    await retire(['p3']); await db.ref('config/driver_min_version').set(5);
    // timeout reassign: released to SIN ASIGNAR (never restoring the expired owner)
    await db.ref().update({ 'drivers/dX': far('X', 'sX1', { status: 'assigned', active: true }), 'orders/p4': order('p4', { status: 'preparing' }),
      ...taskUpd('p4', { status: 'assigned', assigned_driver_id: 'dX', assignment_attempts: 1 }) });
    gapAt.set('tasks/p4_delivery/assigned_driver_id', raise(6));
    await mon('p4', 'dX');
    assert.strictEqual(await assigned('p4'), null, '🔴 MV-POST-TIMEOUT: refused after the reassign claim ⇒ released to SIN ASIGNAR');
    assert.strictEqual(await val('tasks/p4_pickup/assigned_driver_id'), null, 'MV-POST-TIMEOUT: the expired owner is not restored');
    assert.strictEqual(await val('tasks/p4_pickup/status'), 'pending');
    assert.ok((await alertsOf('p4')).includes('no_drivers_available'), 'MV-POST-TIMEOUT: the no-taker alert');
    await retire(['p4']); await db.ref('config/driver_min_version').set(5);
    ok('MV-POST: a floor raised between selection and the claim ⇒ autoAssign, its auto-accept-stacked finalize, sweep and timeout reassign are each refused after the claim (rolled back / released); the held order untouched');

    // ── MV-LATE (Codex #864 P1-1): the floor rises DURING the post-claim reads ⇒ refused (the gate is the LAST check) ──
    const freeK = () => db.ref().update({ 'drivers/dK/status': 'available', 'drivers/dK/active': true, 'drivers/dK/timeout_until': null, 'drivers/dK/current_task_id': null });
    await freeK();
    await db.ref().update({ 'orders/l1': order('l1'), ...taskUpd('l1') });
    gapAt.set('tasks/l1_delivery/assigned_driver_id', () => { onRead.set('orders/l1', raise(6)); });   // holdAfterClaim's read, after the claim
    await auto('l1');
    assert.strictEqual(await assigned('l1'), null, '🔴 MV-LATE auto: a floor raised during the post-claim hold read ⇒ refused');
    assert.ok((await alertsOf('l1')).includes('no_drivers_available'), 'MV-LATE auto: the no-taker alert');
    await retire(['l1']); await db.ref(FLOOR).set(5); await freeK();
    await db.ref().update({ 'orders/l2': order('l2', { created_at: NOW - 30 * 60000 }), ...taskUpd('l2') });
    gapAt.set('tasks/l2_delivery/assigned_driver_id', () => { onRead.set('orders/l2/dispatch_parked', raise(6)); });   // the sweep's fresh re-check, after the claim
    await sweep();
    assert.strictEqual(await assigned('l2'), null, '🔴 MV-LATE sweep: a floor raised during the post-claim fresh reads ⇒ refused');
    assert.ok((await alertsOf('l2')).includes('no_drivers_available'), 'MV-LATE sweep: the no-taker alert');
    await retire(['l2']); await db.ref().update(taskUpd('l2', { status: 'cancelled' })); await db.ref(FLOOR).set(5); await freeK();
    await db.ref().update({ 'drivers/dX': far('X', 'sX1', { status: 'assigned', active: true }), 'orders/l3': order('l3', { status: 'preparing' }),
      ...taskUpd('l3', { status: 'assigned', assigned_driver_id: 'dX', assignment_attempts: 1 }) });
    gapAt.set('tasks/l3_delivery/assigned_driver_id', () => { onRead.set('orders/l3', raise(6)); });   // the reassign's hold read, after the claim
    await mon('l3', 'dX');
    assert.strictEqual(await assigned('l3'), null, '🔴 MV-LATE timeout: a floor raised during the post-claim hold read ⇒ released');
    await retire(['l3']); await db.ref().update(taskUpd('l3', { status: 'cancelled' })); await db.ref(FLOOR).set(5); await freeK();
    ok('MV-LATE: a floor raised DURING the post-claim reads ⇒ autoAssign, sweep and timeout reassign each refuse (the gate is the LAST check)');

    // ── MV-HANG (Codex #864 P1-2): a hanging post-claim floor read ⇒ rolled back within the bound, never finalized late ──
    await db.ref().update({ 'orders/g1': order('g1'), ...taskUpd('g1'), 'dispatcher_alerts/driver_min_version_invalid': null });
    let tg = 0; gapAt.set('tasks/g1_delivery/assigned_driver_id', () => { tg = Date.now(); hangRead.set(FLOOR, 1); });   // timed from the CLAIM (autoAssign sleeps a 30 s grace first)
    await auto('g1'); const gms = Date.now() - tg;
    assert.ok(tg > 0, 'premise: the claim ran');
    assert.strictEqual(await assigned('g1'), null, '🔴 MV-HANG: a hanging post-claim floor read ⇒ rolled back, never finalized');
    assert.ok(gms < 4500, `🔴 MV-HANG: bounded by the 3 s post-claim budget from the claim, took ${gms} ms`);
    assert.ok((await alertsOf('g1')).includes('no_drivers_available'), 'MV-HANG: the no-taker alert');
    assert.strictEqual(((await val('dispatcher_alerts/driver_min_version_invalid')) || {}).reason, 'unavailable', 'MV-HANG: the keyed alert (unavailable)');
    hangRead.clear(); await retire(['g1']); await db.ref('dispatcher_alerts/driver_min_version_invalid').set(null); await freeK();
    ok('MV-HANG: a hanging post-claim floor read ⇒ rolled back within the 3 s bound + the alerts; never finalized late');

    // ── MV-ISOLATE (advisor 12-14 (b)) ──
    // autoAssign: one invocation per order — a stalled gate on i1 holds only i1; i2 places at once meanwhile
    await db.ref().update({ 'orders/i1': order('i1'), ...taskUpd('i1'), 'orders/i2': order('i2'), ...taskUpd('i2') });
    hangRead.set(FLOOR, 1);   // the FIRST floor read to arrive stalls: i1's (it starts 300 ms ahead; both sleep the same 30 s grace)
    const t0 = Date.now(); let aDone = 0, bDone = 0;
    const pA = auto('i1').then(() => { aDone = Date.now(); });
    await new Promise((r) => setTimeout(r, 300));
    const pB = auto('i2').then(() => { bDone = Date.now(); });
    await Promise.all([pA, pB]);
    const aGate = firstRead(FLOOR, t0); const bGate = readLog.filter((x) => x.p === FLOOR && x.t >= t0)[1] && readLog.filter((x) => x.p === FLOOR && x.t >= t0)[1].t;
    assert.strictEqual(hangRead.get(FLOOR), 0, 'premise: one floor read stalled');
    assert.strictEqual(await assigned('i1'), null, 'MV-ISOLATE auto: the stalled order places nothing (fail-closed)');
    assert.strictEqual(await assigned('i2'), 'dK', '🔴 MV-ISOLATE auto: the other order places while i1 is stalled');
    assert.ok(bDone < aDone, `🔴 MV-ISOLATE auto: i2 finished BEFORE the stalled i1 (i2 ${bDone - t0} ms, i1 ${aDone - t0} ms)`);
    assert.ok(bDone - bGate < 2500, `🔴 MV-ISOLATE auto: i2 is not delayed by i1's stall (gate → done ${bDone - bGate} ms)`);
    assert.ok(aDone - aGate < 4500, `MV-ISOLATE auto: the stalled order is bounded (gate → done ${aDone - aGate} ms)`);
    hangRead.clear(); await retire(['i1', 'i2']); await db.ref().update(taskUpd('i2', { status: 'cancelled' })); await db.ref('dispatcher_alerts/driver_min_version_invalid').set(null); await freeK();
    // sweep: ONE gate scope per run — a floor stall costs the run ONE bound, every order is visited, ONE alert; the next run reads fresh
    await db.ref().update({ ...Object.fromEntries(['w1', 'w2', 'w3'].map((o) => [`orders/${o}`, order(o, { created_at: NOW - 30 * 60000 })])), ...taskUpd('w1'), ...taskUpd('w2'), ...taskUpd('w3') });
    hangRead.set(FLOOR, Infinity); reads.length = 0;
    const tw = Date.now(); await sweep(); const wms = Date.now() - tw;
    assert.ok(wms < 3000 + 3000, `🔴 MV-ISOLATE sweep: three orders cost the run ONE stall bound, not three (took ${wms} ms)`);
    assert.strictEqual(count(FLOOR), 1, `🔴 MV-ISOLATE sweep: ONE floor read attempted for the whole run (the rest fail closed at once), got ${count(FLOOR)}`);
    assert.ok(count('drivers') >= 3, `MV-ISOLATE sweep: every order is still visited (the candidate read ran per order: ${count('drivers')})`);
    for (const o of ['w1', 'w2', 'w3']) assert.strictEqual(await assigned(o), null, `MV-ISOLATE sweep: ${o} not placed (fail-closed)`);
    assert.strictEqual(((await val('dispatcher_alerts/driver_min_version_invalid')) || {}).reason, 'unavailable', 'MV-ISOLATE sweep: ONE keyed alert');
    hangRead.clear();
    await sweep();
    assert.ok((await Promise.all(['w1', 'w2', 'w3'].map(assigned))).includes('dK'), '🔴 MV-ISOLATE sweep: the NEXT run reads the floor fresh and places again');
    await retire(['w1', 'w2', 'w3']); await db.ref().update({ ...taskUpd('w1', { status: 'cancelled' }), ...taskUpd('w2', { status: 'cancelled' }), ...taskUpd('w3', { status: 'cancelled' }) });
    await db.ref('dispatcher_alerts/driver_min_version_invalid').set(null); await freeK();
    ok('MV-ISOLATE: autoAssign — a stalled gate on one order never delays another; sweep — one stall bound per run, every order visited, one alert, the next run reads fresh');

    // ── MV-SHIFT: a new shift between selection and the claim ⇒ refused ──
    await db.ref().update({ 'orders/p5': order('p5'), ...taskUpd('p5'), 'drivers/dK/status': 'available', 'drivers/dK/timeout_until': null });
    gapAt.set('tasks/p5_delivery/assigned_driver_id', () => db.ref('drivers/dK/current_shift_id').set('sK3'));
    await auto('p5');
    assert.strictEqual(await assigned('p5'), null, '🔴 MV-SHIFT: a new (unreported) shift after selection ⇒ refused after the claim');
    await retire(['p5']);
    ok('MV-SHIFT: a new shift between selection and the claim ⇒ refused');

    // ── MV-BAD ──
    await report('dK', 5);
    await db.ref().update({ 'config/driver_min_version': 'x', 'dispatcher_alerts/driver_min_version_invalid': null, 'orders/b1': order('b1'), ...taskUpd('b1') });
    await auto('b1');
    assert.strictEqual(await assigned('b1'), null, '🔴 MV-BAD: a malformed floor ⇒ no automatic placement');
    const a = await val('dispatcher_alerts/driver_min_version_invalid');
    assert.strictEqual(a && a.type, 'driver_min_version_invalid', '🔴 MV-BAD: ONE keyed alert');
    await sweep();
    assert.deepStrictEqual(await val('dispatcher_alerts/driver_min_version_invalid'), a, 'MV-BAD: the keyed alert is never rewritten');
    assert.strictEqual(await assigned('b1'), null, 'MV-BAD: the sweep places nothing either');
    await retire(['b1']); await db.ref('config/driver_min_version').set(5);
    ok('MV-BAD: a malformed floor ⇒ no automatic placement on any route + ONE keyed, set-if-absent alert');

    // ── MV-HELD: a below-floor driver's held (manually placed) task is still accepted through the real driver SDK ──
    await db.ref().update({ 'orders/k1': order('k1', { status: 'preparing' }), ...taskUpd('k1', { status: 'assigned', assigned_driver_id: 'dL' }),
      'drivers/dL/status': 'available', 'drivers/dL/active': true });
    const XL = await client('dL');
    await XL.acceptTask('dL', 'k1_pickup');
    assert.strictEqual(await val('tasks/k1_pickup/status'), 'accepted', '🔴 MV-HELD: a below-floor driver still accepts a held task under production rules');
    ok('MV-HELD: held work is never gated — the below-floor driver accepts a manually placed task through the real SDK');

    console.log(`driver-min-version: OK (${n})`);
  } finally {
    for (const L of loaders) { try { L.cleanup(); } catch (_) { /* best-effort */ } }
  }
  process.exit(0);
})().catch((e) => { console.error('driver-min-version: FAIL —', e && e.stack || e); process.exit(1); });
