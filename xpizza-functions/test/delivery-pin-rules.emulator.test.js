/**
 * V-6 delivery PIN (PLAN-capp-v6-gaps-r4 V-6) under the REAL database rules, with the PIN issued by the REAL issuer and the driver's
 * REAL completion batch (xpizza-driver/driver-complete.js buildCompleteTaskUpdates). Run: npm run test:delivery-pin-rules
 *   V6-R-READS    delivery_pins/{oid}: the customer, the driver, another user and anon cannot read it (premise: the node exists)
 *   V6-R-GATE     an ENFORCED PIN order: the real batch is DENIED without clearance, ALLOWED after the real verify for the current
 *                 owner; a clearance for a PREVIOUS assignment does not count
 *   V6-R-CANARY   enforce_rids = { A }: an A order is gated, a B order with a PIN is not; enforce_all gates both
 *   V6-D-PARITY   for every {node yes/no} × {enforce_all on/off} × {rid in/out of enforce_rids}: delivery-pin.pinEnforced(cfg, rid) && node
 *                 ⇔ the rules require clearance (the driver state can never disagree with what the rules accept)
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
  let ADMIN = null; await env.withSecurityRulesDisabled(async (ctx) => { ADMIN = ctx.database(); });
  const asAdmin = async (fn) => { let v; await env.withSecurityRulesDisabled(async (ctx) => { v = await fn(ctx.database()); }); return v; };
  const seed = (oid, rid, { pin = true, cfg = {}, driver = DRV, assignedAt = 100 } = {}) => asAdmin(async (db) => {
    await db.ref('/').set(null);
    await db.ref(`orders/${oid}`).set({ restaurant_id: rid, status: 'out_for_delivery', order_type: 'delivery', payment_method: 'cash', customer_uid: CUST });
    await db.ref(`tasks/${oid}_delivery`).set({ order_id: oid, type: 'delivery', status: 'in_progress', assigned_driver_id: driver, assigned_at: assignedAt });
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
  assert.strictEqual((await DP.verifyCore(ADMIN, { uid: DRV, orderId: 'tb_o2', pin, now: 5 })).status, 200, 'premise: the real verify cleared it');
  await ok('V6-R-GATE: after the real verify, the same batch is ALLOWED', complete('tb_o2'));
  await seed('tb_o3', RID_A, { cfg: { enforce_rids: { [RID_A]: true } }, driver: PREV, assignedAt: 50 });
  const pin3 = await asAdmin(async (db) => (await db.ref('delivery_pins/tb_o3/pin').get()).val());
  assert.strictEqual((await DP.verifyCore(ADMIN, { uid: PREV, orderId: 'tb_o3', pin: pin3, now: 5 })).status, 200, 'premise: the previous driver cleared');
  await asAdmin((db) => db.ref('tasks/tb_o3_delivery').update({ assigned_driver_id: DRV, assigned_at: 200 }));
  await no('V6-R-GATE: a clearance for a PREVIOUS assignment does not count (the new owner is DENIED)', complete('tb_o3'));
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
  FINISHED = true; console.log(`delivery-pin-rules: OK (${n})`);
  await env.cleanup(); process.exit(0);
})().catch((e) => { console.error(e && e.message ? e.message : e); process.exit(1); });
