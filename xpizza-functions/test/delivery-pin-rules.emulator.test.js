/**
 * V-6 delivery PIN (PLAN-capp-v6-gaps-r4 V-6) under the REAL database rules, with the PIN issued by the REAL issuer and the driver's
 * REAL completion batch (xpizza-driver/driver-complete.js buildCompleteTaskUpdates). Run: npm run test:delivery-pin-rules
 *   V6-R-READS    delivery_pins/{oid}: the customer, the driver, another user and anon cannot read it (premise: the node exists)
 *   V6-R-GATE     an ENFORCED PIN order: the real batch is DENIED without clearance, ALLOWED after the real verify for the current
 *                 owner; a clearance for a PREVIOUS assignment does not count
 *   V6-R-CANARY   enforce_rids = { A }: an A order is gated, a B order with a PIN is not; enforce_all gates both
 *   V6-D-PARITY-CONFIG  an out-of-domain number or a malformed selector in the config, an existing PIN: the driver state, the real
 *                 verify and the rules' completion gate agree (a bad number never changes who is enforced)
 *   V6-D-PARITY   for every {node yes/no} × {enforce_all on/off} × {rid in/out of enforce_rids}: delivery-pin.pinEnforced(cfg, rid) && node
 *                 ⇔ the rules require clearance (the driver state can never disagree with what the rules accept)
 *   PA-AUDIT-SDK  the PIN setting's waiting audit payloads on the REAL database (pending_audit/{1..n} comes back as an array): a failed
 *                 projection survives the next commits of both writers and is recovered (Codex #512 P2-1)
 * Synthetic tb_ ids only.
 */
require('./_emulator-required')('database');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { pathToFileURL } = require('url');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const DP = require('../delivery-pin');

const RULES = fs.readFileSync(path.join(__dirname, '..', '..', 'xpizza-reference', 'database.rules.json'), 'utf8');
const DRV = 'u_tbdrvpin00000000000000'; const PREV = 'u_tbdrvprev0000000000000'; const CUST = 'u_tbcustpin0000000000000'; const OTHER = 'u_tbotherpin000000000000';
const RID_A = 'tb_rest_a'; const RID_B = 'tb_rest_b';

(async () => {
  const { buildCompleteTaskUpdates } = await import(pathToFileURL(path.join(__dirname, '..', '..', 'xpizza-driver', 'driver-complete.js')).href);
  const env = await initializeTestEnvironment({ projectId: 'demo-xpizza-pin', database: { rules: RULES } });
  let n = 0; let FINISHED = false;
  process.on('exit', (c) => { if (c === 0 && !FINISHED) { process.stderr.write('🔴 delivery-pin-rules: exited without completing\n'); process.exitCode = 1; } });
  const ok = async (label, pr) => { try { await assertSucceeds(pr); } catch (e) { throw new Error(`🔴 ${label} — ${e && e.message}`); } console.log(`  ok ${++n} ${label}`); };
  const no = async (label, pr) => { try { await assertFails(pr); } catch (e) { throw new Error(`🔴 ${label} — ${e && e.message}`); } console.log(`  ok ${++n} ${label}`); };
  const asAdmin = async (fn) => { let v; await env.withSecurityRulesDisabled(async (ctx) => { v = await fn(ctx.database()); }); return v; };
  const seed = (oid, rid, { pin = true, cfg = {}, driver = DRV, assignedAt = 100 } = {}) => asAdmin(async (db) => {
    await db.ref('/').set(null);
    await db.ref(`orders/${oid}`).set({ restaurant_id: rid, status: 'out_for_delivery', order_type: 'delivery', payment_method: 'cash', customer_uid: CUST });
    await db.ref(`tasks/${oid}_delivery`).set({ order_id: oid, type: 'delivery', status: 'in_progress', assigned_driver_id: driver, assigned_at: assignedAt });
    // the driver RECORD the completion batch also writes (drivers/{uid}/status + current_task_id): the rules validate it has a name — without it
    // every batch is refused for THAT reason and the PIN cells prove nothing (first real run, confirm slot 11-28)
    await db.ref(`drivers/${driver}`).set({ name: 'Driver Pin', active: true, status: 'en_route_delivery', current_task_id: `${oid}_delivery` });
    await db.ref('platform_config/delivery_pin').set(Object.keys(cfg).length ? cfg : null);
    if (pin) await DP.issuePinIfAbsent(db, oid, { owner_uid: CUST, now: 1 });
  });
  const batch = (oid, driver = DRV) => asAdmin(async (db) => {
    const task = (await db.ref(`tasks/${oid}_delivery`).get()).val();
    return buildCompleteTaskUpdates({ driverId: driver, taskId: `${oid}_delivery`, task, allTasks: {}, now: Date.now() });
  });
  const complete = async (oid, driver = DRV) => env.authenticatedContext(driver).database().ref().update(await batch(oid, driver));

  // ═══ V6-R-READS ═══
  await seed('tb_o1', RID_A, { cfg: { enforce_all: true } });
  for (const [who, db] of [['the customer', env.authenticatedContext(CUST, { customer: true }).database()], ['the driver', env.authenticatedContext(DRV).database()], ['another user', env.authenticatedContext(OTHER).database()], ['anon', env.unauthenticatedContext().database()]]) {
    await no(`V6-R-READS: ${who} cannot read delivery_pins/{oid}`, db.ref('delivery_pins/tb_o1').get());
  }
  // ═══ V6-R-GATE ═══
  await seed('tb_o2', RID_A, { cfg: { enforce_rids: { [RID_A]: true } } });
  await no('V6-R-GATE: the real batch WITHOUT clearance is DENIED', complete('tb_o2'));
  const pin = await asAdmin(async (db) => (await db.ref('delivery_pins/tb_o2/pin').get()).val());
  assert.strictEqual((await asAdmin((db) => DP.verifyCore(db, { uid: DRV, orderId: 'tb_o2', pin, now: Date.now() }))).status, 200, 'premise: the real verify cleared it');
  await ok('V6-R-GATE: after the real verify, the same batch is ALLOWED', complete('tb_o2'));
  await seed('tb_o3', RID_A, { cfg: { enforce_rids: { [RID_A]: true } } });
  await asAdmin((db) => db.ref('delivery_pins/tb_o3/cleared').set({ via: 'pin', for_driver: OTHER, by: OTHER, at: Date.now() }));   // the SAME assignment, ANOTHER driver's clearance
  await no('V6-R-GATE: a clearance for ANOTHER driver does not count (UID-only clearance)', complete('tb_o3'));
  // ═══ V6-R-CANCEL: the atomic «not cancelled» + cancelled is terminal for every client writer ═══
  await seed('tb_c1', RID_A, { cfg: { enforce_all: true } });
  await asAdmin((db) => db.ref('orders/tb_c1/status').set('cancelled'));
  await no('V6-R-CANCEL: cancel → deliver is DENIED', complete('tb_c1'));
  await seed('tb_c2', RID_A, { cfg: { enforce_all: true } });
  const pinC = await asAdmin(async (db) => (await db.ref('delivery_pins/tb_c2/pin').get()).val());
  assert.strictEqual((await asAdmin((db) => DP.verifyCore(db, { uid: DRV, orderId: 'tb_c2', pin: pinC, now: Date.now() }))).status, 200, 'premise: cleared');
  await asAdmin((db) => db.ref('orders/tb_c2/status').set('cancelled'));
  await no('V6-R-CANCEL: clearance → cancel → deliver is DENIED', complete('tb_c2'));
  await asAdmin((db) => db.ref('kitchen/u_tbkitchen00000000000000').set(true));
  await no('V6-R-CANCEL: a kitchen preparing write on a cancelled order is DENIED (cancelled is terminal)', env.authenticatedContext('u_tbkitchen00000000000000').database().ref('orders/tb_c2/status').set('preparing'));
  // ═══ #437 P1-1: cancelled is permanent at the ORDER level (no status removal, no delete of a cancelled order) ═══
  const disp = env.authenticatedContext('u_tbdisp0000000000000000').database();
  await seed('tb_cx', RID_A, { cfg: { enforce_all: true } });   // seed() resets the database — the dispatcher role is granted AFTER it (#438 P2)
  await asAdmin(async (db) => { await db.ref('dispatchers/u_tbdisp0000000000000000').set({ name: 'D' }); await db.ref('orders/tb_live').set({ restaurant_id: RID_A, status: 'new', order_type: 'delivery' }); await db.ref('orders/tb_cx/status').set('cancelled'); });
  await ok('V6-R-CANCEL-PERM: control — the SAME dispatcher may move a LIVE order to preparing (the role is real)', disp.ref('orders/tb_live/status').set('preparing'));
  await no('V6-R-CANCEL-PERM: a dispatcher cannot REMOVE a cancelled status', disp.ref('orders/tb_cx/status').remove());
  await no('V6-R-CANCEL-PERM: a dispatcher cannot DELETE a cancelled order (no delete-then-recreate)', disp.ref('orders/tb_cx').remove());
  await no('V6-R-CANCEL-PERM: a dispatcher cannot move a cancelled order to preparing', disp.ref('orders/tb_cx/status').set('preparing'));
  // ═══ #437 P1-2: the task identity is immutable for clients; the coupling reads the PRE-write identity ═══
  await seed('tb_ti', RID_A, { cfg: { enforce_all: true } });
  const drv = env.authenticatedContext(DRV).database();
  // the identity ALONE (no completion in the same write): only the immutability refuses it — the status coupling below reads the PRE-write
  // type, so a flip-and-complete is refused twice over and cannot isolate this rule (mutant v6-r-04 survived the first real run)
  await no('V6-R-TASK-TYPE: the driver cannot change the task type at all', drv.ref('tasks/tb_ti_delivery/type').set('pickup'));
  await no('V6-R-TASK-OID: the driver cannot change the task order_id at all', drv.ref('tasks/tb_ti_delivery/order_id').set('tb_other'));
  await no('V6-R-TASK-TYPE: the driver cannot complete by flipping type to pickup', drv.ref('tasks/tb_ti_delivery').update({ type: 'pickup', status: 'completed' }));
  await asAdmin((db) => db.ref('orders/tb_free').set({ restaurant_id: RID_B, status: 'out_for_delivery', order_type: 'delivery' }));
  await no('V6-R-TASK-OID: the driver cannot swap order_id to an order without a PIN and complete', drv.ref('tasks/tb_ti_delivery').update({ order_id: 'tb_free', status: 'completed' }));
  // ═══ #438 P1: no task CREATED completed; no client DELETE of an enforced PIN order's task — in ALL 3 rules variants ═══
  for (const [vname, vrules] of [['base', RULES], ['N-human', fs.readFileSync(path.join(__dirname, '..', '..', 'xpizza-reference', 'f2-narrow', 'N-human.rules.json'), 'utf8')], ['N-full', fs.readFileSync(path.join(__dirname, '..', '..', 'xpizza-reference', 'f2-narrow', 'N-full.rules.json'), 'utf8')]]) {
    const venv = await initializeTestEnvironment({ projectId: `demo-xpizza-pin-${vname.toLowerCase()}`, database: { rules: vrules } });
    await venv.withSecurityRulesDisabled(async (ctx) => { const db = ctx.database(); await db.ref('/').set(null);
      await db.ref('orders/tb_v1').set({ restaurant_id: RID_A, status: 'out_for_delivery', order_type: 'delivery', payment_method: 'cash' });
      await db.ref('tasks/tb_v1_delivery').set({ order_id: 'tb_v1', type: 'delivery', status: 'in_progress', assigned_driver_id: DRV, assigned_at: 100 });
      await db.ref('platform_config/delivery_pin').set({ enforce_all: true }); await DP.issuePinIfAbsent(db, 'tb_v1', { owner_uid: CUST, now: 1, checkOrder: false });
      await db.ref('dispatchers/u_tbdisp0000000000000000').set({ name: 'D' }); });
    const vd = venv.authenticatedContext(DRV).database(); const vdisp = venv.authenticatedContext('u_tbdisp0000000000000000').database();
    await no(`V6-R-TASK-DELETE [${vname}]: the assigned driver cannot DELETE the task of an enforced PIN order`, vd.ref('tasks/tb_v1_delivery').remove());
    await no(`V6-R-TASK-DELETE [${vname}]: a dispatcher cannot either`, vdisp.ref('tasks/tb_v1_delivery').remove());
    await no(`V6-R-TASK-CREATE-COMPLETED [${vname}]: a dispatcher cannot CREATE a delivery task already completed`, vdisp.ref('tasks/tb_v2_delivery').set({ order_id: 'tb_v1', type: 'delivery', status: 'completed', assigned_driver_id: DRV }));
    await ok(`V6-R-TASK-CREATE-COMPLETED [${vname}]: control — the same dispatcher creates it at its initial status`, vdisp.ref('tasks/tb_v2_delivery').set({ order_id: 'tb_v1', type: 'delivery', status: 'pending' }));
    await venv.cleanup();
  }
  // ═══ V6-R-NOEXEMPT / -TASKONLY / -POST ═══
  await seed('tb_x1', RID_A, { cfg: { enforce_all: true } });
  await asAdmin((db) => db.ref('dispatchers/u_tbdisp0000000000000000').set({ name: 'D' }));
  await no('V6-R-NOEXEMPT: a DISPATCHER cannot mark an enforced PIN order delivered (Central uses the audited override)', env.authenticatedContext('u_tbdisp0000000000000000').database().ref('orders/tb_x1/status').set('delivered'));
  await no('V6-R-TASKONLY: completing the delivery task WITHOUT delivering the order is DENIED', env.authenticatedContext(DRV).database().ref('tasks/tb_x1_delivery/status').set('completed'));
  const pinX = await asAdmin(async (db) => (await db.ref('delivery_pins/tb_x1/pin').get()).val());
  assert.strictEqual((await asAdmin((db) => DP.verifyCore(db, { uid: DRV, orderId: 'tb_x1', pin: pinX, now: Date.now() }))).status, 200, 'premise: cleared');
  const stale = { ...(await batch('tb_x1')), 'orders/tb_x1/delivered_at': Date.now() - 10 * 60e3 };
  await no('V6-R-POST: a delivered_at outside ±120 s is DENIED', env.authenticatedContext(DRV).database().ref().update(stale));
  const foreign = { ...(await batch('tb_x1')), 'orders/tb_x1/delivered_by_driver_uid': OTHER };
  await no('V6-R-POST: delivered_by_driver_uid ≠ the caller is DENIED', env.authenticatedContext(DRV).database().ref().update(foreign));
  await ok('V6-R-POST: the real batch after clearance is ALLOWED', complete('tb_x1'));
  // ═══ V6-R-CANARY ═══
  await seed('tb_o4', RID_B, { cfg: { enforce_rids: { [RID_A]: true } } });
  await ok('V6-R-CANARY: enforce_rids = {A}: a B order WITH a PIN completes without clearance', complete('tb_o4'));
  await seed('tb_o5', RID_B, { cfg: { enforce_all: true } });
  await no('V6-R-CANARY: enforce_all gates the B order', complete('tb_o5'));
  // ═══ V6-D-PARITY ═══
  for (const node of [true, false]) for (const all of [true, false]) for (const ridIn of [true, false]) {
    const cfg = { ...(all ? { enforce_all: true } : {}), ...(ridIn ? { enforce_rids: { [RID_A]: true } } : { enforce_rids: { [RID_B]: true } }) };
    await seed('tb_p', RID_A, { pin: node, cfg });
    const needs = node && DP.pinEnforced(cfg, RID_A);
    const label = `V6-D-PARITY: node=${node} enforce_all=${all} rid_in=${ridIn} ⇒ ${needs ? 'clearance required' : 'today\'s hand-off'}`;
    if (needs) await no(label, complete('tb_p')); else await ok(label, complete('tb_p'));
  }
  // ═══ V6-D-PARITY-CONFIG (PLAN-5f-pin-config-validator-rollout r1 §2): a config node with an out-of-domain NUMBER or a malformed
  //     SELECTOR, an EXISTING PIN — the driver's state, the real verify and the rules' completion gate give the SAME answer. A bad
  //     number never changes who is enforced; only a strict `true` enforces, on both sides. ═══
  for (const [what, cfg, needs, left] of [
    ['an out-of-domain threshold beside a restaurant selector', { min_food_cents: 1, enforce_rids: { [RID_A]: true } }, true, 5],
    ['an out-of-domain attempts value beside enforce_all', { max_attempts: 99, enforce_all: true }, true, 5],
    ['both numbers out of the domain beside enforce_all', { min_food_cents: 'lots', max_attempts: 0, enforce_all: true }, true, 5],
    ['a valid attempts value beside enforce_all', { max_attempts: 7, enforce_all: true }, true, 7],
    ['enforce_all stored as the string "true"', { enforce_all: 'true' }, false, null],
    ['enforce_all stored as 1', { enforce_all: 1 }, false, null],
    ['a rid stored as the string "true"', { enforce_rids: { [RID_A]: 'true' } }, false, null],
    ['a rid stored as false', { enforce_rids: { [RID_A]: false } }, false, null],
    ['enforce_rids stored as a string', { enforce_rids: RID_A }, false, null],
    ['a node that is not an object', 'on', false, null],
  ]) {
    await seed('tb_c', RID_A, { cfg });
    const read = await asAdmin((db) => DP.readPinConfig(db));
    assert.strictEqual(DP.pinEnforced(read.cfg, RID_A), needs, `🔴 V6-D-PARITY-CONFIG ${what}: the server's selector read`);
    const st = await asAdmin((db) => DP.stateCore(db, { uid: DRV, orderId: 'tb_c', now: Date.now() }));
    assert.deepStrictEqual([st.status, st.body.state, st.body.attempts_left === undefined ? null : st.body.attempts_left], [200, needs ? 'open' : 'bypassed', left], `🔴 V6-D-PARITY-CONFIG ${what}: the driver state (${JSON.stringify(st.body)})`);
    if (needs) {
      await no(`V6-D-PARITY-CONFIG: ${what} ⇒ the rules REQUIRE clearance (as the driver state says)`, complete('tb_c'));
      const pinC = await asAdmin(async (db) => (await db.ref('delivery_pins/tb_c/pin').get()).val());
      const v = await asAdmin((db) => DP.verifyCore(db, { uid: DRV, orderId: 'tb_c', pin: pinC, now: Date.now() }));
      assert.deepStrictEqual([v.status, v.body.state], [200, 'cleared'], `🔴 V6-D-PARITY-CONFIG ${what}: the real verify clears it`);
      await ok(`V6-D-PARITY-CONFIG: ${what} ⇒ after the real verify the batch is ALLOWED`, complete('tb_c'));
    } else {
      await ok(`V6-D-PARITY-CONFIG: ${what} ⇒ NOT enforced on either side: the hand-off completes with no clearance`, complete('tb_c'));
    }
  }
  // ═══ PA-AUDIT-SDK ═══ (Codex #512 P2-1) the REAL database returns pending_audit/{1..n} as an ARRAY: a payload whose projection failed
  // survives the next commits of BOTH writers and is recovered by the sweep
  {
    const { makePinAdmin, setRolloutCore } = require('../delivery-pin-admin');
    const AUD = require('../delivery-pin-config-audit');
    const ADMIN = 'u_tbadminpin000000000000';
    await asAdmin(async (real) => {
      await real.ref('/').set(null); await real.ref(`platform_admins/${ADMIN}`).set(true);
      let auditDown = true;   // fault injection on the audit node only; every other path is the real database
      const db = { ref: (p) => { if (auditDown && typeof p === 'string' && p.startsWith('admin_audit/')) throw new Error('audit write down'); return p === undefined ? real.ref() : real.ref(p); } };
      const readRegistry = async () => ({ ok: true, ids: [RID_A, RID_B] });
      let clock = Date.UTC(2026, 10, 29, 12, 0, 0);
      const A = makePinAdmin({ verifyIdToken: async () => ({ uid: ADMIN }), getDatabase: () => db, readRegistry, now: () => clock });
      const post = (body) => new Promise((resolve) => { const res = { set() { return this; }, status(c) { this.c = c; return this; }, json(b) { resolve({ status: this.c, body: b }); } };
        A.setDeliveryPinConfig({ method: 'POST', body, query: {}, get: (k) => (k.toLowerCase() === 'authorization' ? 'Bearer t' : undefined) }, res); });
      const pending = async () => (await real.ref('platform_config/delivery_pin/pending_audit').get()).val();
      const err = console.error; const log = console.log; console.error = () => {}; console.log = () => {};
      let c1, raw1, r2, keys2, c3, keys3, rec;
      try {
        c1 = await post({ expected_rev: 0, min_food_cents: 90000 }); raw1 = await pending();
        clock += 1000; r2 = await setRolloutCore({ db, readRegistry, now: () => clock }, { stage: 'all_ok', apply: true }); keys2 = Object.keys(AUD.pendingOf(await pending())).sort();
        clock += 1000; c3 = await post({ expected_rev: 2, max_attempts: 7 }); keys3 = Object.keys(AUD.pendingOf(await pending())).sort();
        auditDown = false; rec = await AUD.projectPending(db);
      } finally { console.error = err; console.log = log; }
      assert.deepStrictEqual([c1.status, c1.body.rev, Array.isArray(raw1), raw1 && raw1[1] && raw1[1].new_rev], [200, 1, true, 1], '🔴 PA-AUDIT-SDK premise: revision 1 committed, its projection failed, and the database returns pending_audit/{1} as an ARRAY');
      assert.deepStrictEqual([r2.ok, r2.rev, keys2], [true, 2, ['1', '2']], `🔴 PA-AUDIT-SDK: the rollout CLI's commit keeps revision 1's waiting payload (${JSON.stringify(keys2)})`);
      assert.deepStrictEqual([c3.status, c3.body.rev, keys3], [200, 3, ['1', '2', '3']], `🔴 PA-AUDIT-SDK: the portal writer's commit keeps both waiting payloads (${JSON.stringify(keys3)})`);
      const audit = (await real.ref('admin_audit').get()).val() || {};
      const month = audit[AUD.monthOf(clock)] || {};
      assert.deepStrictEqual([rec, Object.keys(month).sort(), [1, 2, 3].map((k) => month[`pin_${k}`] && [month[`pin_${k}`].op, month[`pin_${k}`].prior_rev, month[`pin_${k}`].new_rev]), await pending()],
        [{ projected: 3, kept: 0, failed: 0 }, ['pin_1', 'pin_2', 'pin_3'], [['pin_config_set', 0, 1], ['pin_rollout_set', 1, 2], ['pin_config_set', 2, 3]], null], `🔴 PA-AUDIT-SDK: recovery projects every revision once and empties the waiting list (${JSON.stringify(rec)})`);
    });
    console.log(`  ok ${++n} PA-AUDIT-SDK: a failed projection survives the next commits of both writers on the REAL database (array form) and is recovered`);
  }
  FINISHED = true; console.log(`delivery-pin-rules: OK (${n})`);
  await env.cleanup(); process.exit(0);
})().catch((e) => { console.error(e && e.message ? e.message : e); process.exit(1); });
