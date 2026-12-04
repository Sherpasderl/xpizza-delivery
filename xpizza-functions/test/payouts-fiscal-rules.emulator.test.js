'use strict';
/**
 * PAYOUTS S8b (Codex #621 fold, P2-7; advisor 12-03) — the order transitions the fiscal cells rely on, under the REAL canonical database
 * rules (xpizza-reference/database.rules.json), written by the clients that make them (a dispatcher; a customer, a driver and a kitchen
 * account as the refused writers). The money consequences run in payouts/pagos-reads.test.js over exactly these transitions:
 *   R1  a dispatcher CANCELS a delivered cash order — permitted (the whole-charge reduction: NC-WHOLE / multiweek)
 *   R2  a cancelled order can never be re-opened or re-delivered, by anyone (the vanish is permanent: no stated "reappear")
 *   R3  an in-app card (payment_flow) order can never leave delivered (no reopen on the SDK flow)
 *   R4  a dispatcher may REOPEN a delivered cash order (delivered → preparing) — permitted, and the seal CARRIES it (REOPEN-CARRIED)
 *   R6  a dispatcher may DELETE a delivered, offer-free cash order (never a cancelled or an SDK one): the delete + re-create sequence
 *       of pagos-reads NC-ALLOC-ORDER (Codex #625)
 *   R7  the RE-CREATED order's real transition (Codex #628): a dispatcher cannot put a driver on it, assigns the delivery task, the
 *       driver completes it (the REAL batch), then the dispatcher overwrites delivered_at with the original (NC-ALLOC-ORDER)
 *   R5  orders/{id}/created_at: a dispatcher may edit it (the reason the ledger keys on the FROZEN snapshot time: CREATED-AT-EDIT);
 *       a customer, a driver and a kitchen account may not
 * Run: npm run test:payouts-fiscal-rules
 */
require('./_emulator-required')('database');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');

const RULES = fs.readFileSync(path.join(__dirname, '..', '..', 'xpizza-reference', 'database.rules.json'), 'utf8');
const DISP = 'u_tbfisdisp0000000000000'; const CUST = 'u_tbfiscust0000000000000'; const DRV = 'u_tbfisdrv00000000000000'; const KIT = 'u_tbfiskit00000000000000';
const RID = 'tb_rest_fis';
const T = 1797000000000;

(async () => {
  const env = await initializeTestEnvironment({ projectId: 'demo-xpizza-fiscal', database: { rules: RULES } });
  let n = 0; let FINISHED = false;
  process.on('exit', (c) => { if (c === 0 && !FINISHED) { process.stderr.write('🔴 payouts-fiscal-rules: exited without completing\n'); process.exitCode = 1; } });
  const ok = async (label, pr) => { try { await assertSucceeds(pr); } catch (e) { throw new Error(`🔴 ${label} — ${e && e.message}`); } console.log(`  ok ${++n} ${label}`); };
  const no = async (label, pr) => { try { await assertFails(pr); } catch (e) { throw new Error(`🔴 ${label} — ${e && e.message}`); } console.log(`  ok ${++n} ${label}`); };
  const asAdmin = async (fn) => { let v; await env.withSecurityRulesDisabled(async (ctx) => { v = await fn(ctx.database()); }); return v; };
  const order = (x = {}) => ({ restaurant_id: RID, status: 'delivered', order_type: 'pickup', payment_method: 'cash', created_at: T, delivered_at: T + 3600000, total: 300, ...x });
  await asAdmin(async (db) => {
    await db.ref('/').set(null);
    await db.ref(`dispatchers/${DISP}`).set({ name: 'Central' });
    await db.ref(`kitchen/${KIT}`).set({ restaurant_id: RID });
    await db.ref(`drivers/${DRV}`).set({ name: 'Driver Fis', active: true, status: 'en_route_delivery', current_task_id: 'tb_route_delivery' });   // the record the completion batch writes
    await db.ref('orders').set({
      tb_cash_cx: order(), tb_cash_re: order(), tb_cash_at: order(), tb_cancelled: order({ status: 'cancelled', cancelled_at: T + 7200000 }),
      tb_sdk: order({ payment_method: 'online', payment_flow: 'sdk_auth_v1', payment_status: 'captured' }),
      tb_route: { restaurant_id: RID, status: 'new', order_type: 'delivery', payment_method: 'cash', created_at: T + 86400000, total: 300 },       tb_del: order(), tb_del_cx: order({ status: 'cancelled', cancelled_at: T + 7200000 }), tb_del_sdk: order({ payment_method: 'online', payment_flow: 'sdk_auth_v1', payment_status: 'captured' }),
    });
  });
  const disp = env.authenticatedContext(DISP).database();

  // ═══ R1 ═══
  await ok('R1: a dispatcher cancels a DELIVERED cash order', disp.ref('orders/tb_cash_cx').update({ status: 'cancelled', cancelled_at: T + 86400000 }));
  // ═══ R2 ═══
  await no('R2: a dispatcher cannot re-deliver a CANCELLED order', disp.ref('orders/tb_cancelled').update({ status: 'delivered' }));
  await no('R2: a dispatcher cannot re-open a CANCELLED order', disp.ref('orders/tb_cancelled/status').set('preparing'));
  await no('R2: the order R1 cancelled cannot come back either', disp.ref('orders/tb_cash_cx/status').set('delivered'));
  // ═══ R3 ═══
  await no('R3: an in-app card (payment_flow) order cannot leave delivered', disp.ref('orders/tb_sdk/status').set('preparing'));
  await no('R3: … nor through the whole-order write', disp.ref('orders/tb_sdk').update({ status: 'preparing' }));
  // ═══ R4 ═══
  await ok('R4: a dispatcher reopens a delivered cash order (delivered → preparing)', disp.ref('orders/tb_cash_re/status').set('preparing'));
  await ok('R4: … and delivers it again', disp.ref('orders/tb_cash_re/status').set('delivered'));
  // ═══ R5 ═══
  await ok('R5: a dispatcher may edit orders/{id}/created_at (the ledger keys on the frozen snapshot time instead)', disp.ref('orders/tb_cash_at/created_at').set(T - 40 * 86400000));
  await no('R5: a customer may not', env.authenticatedContext(CUST, { customer: true }).database().ref('orders/tb_cash_at/created_at').set(T));
  await no('R5: a driver may not', env.authenticatedContext(DRV).database().ref('orders/tb_cash_at/created_at').set(T));
  await no('R5: a kitchen account may not', env.authenticatedContext(KIT).database().ref('orders/tb_cash_at/created_at').set(T));
  // ═══ R6 (Codex #625) ═══ the delete half of the delete + re-create sequence (pagos-reads NC-ALLOC-ORDER): createOrder re-creates the same id
  await ok('R6: a dispatcher may DELETE a delivered, offer-free cash order', disp.ref('orders/tb_del').remove());
  await no('R6: … never a cancelled one', disp.ref('orders/tb_del_cx').remove());
  await no('R6: … never an in-app card (payment_flow) order', disp.ref('orders/tb_del_sdk').remove());
  // ═══ R7 (Codex #625 / #628) ═══ the RE-CREATED order's real transition: it is 'new' with no driver, so a dispatcher can NOT write the
  // driver onto it (rules: a dispatcher overwrites delivered_by_driver_uid only once it exists); the dispatcher ASSIGNS the delivery task,
  // the driver completes it through the REAL completion batch (delivered_by_driver_uid created by the driver), and only THEN the dispatcher
  // overwrites delivered_at with the original time — exactly pagos-reads NC-ALLOC-ORDER's re-create step
  await no('R7: a dispatcher cannot write a driver onto the re-created (new, driverless) order', disp.ref('orders/tb_route/delivered_by_driver_uid').set(DRV));
  await ok('R7: a dispatcher assigns the delivery task', disp.ref('tasks/tb_route_delivery').set({ order_id: 'tb_route', type: 'delivery', status: 'accepted', assigned_driver_id: DRV, assigned_at: T + 86400000 }));
  const { buildCompleteTaskUpdates } = await import(pathToFileURL(path.join(__dirname, '..', '..', 'xpizza-driver', 'driver-complete.js')).href);
  const task = await asAdmin(async (db) => (await db.ref('tasks/tb_route_delivery').get()).val());
  await ok('R7: the assigned driver completes it through the REAL completion batch', env.authenticatedContext(DRV).database().ref().update(buildCompleteTaskUpdates({ driverId: DRV, taskId: 'tb_route_delivery', task, allTasks: {}, now: Date.now() })));
  await ok('R7: … then the dispatcher overwrites delivered_at with the original delivery time', disp.ref('orders/tb_route/delivered_at').set(T + 1800000));
  const after = await asAdmin(async (db) => (await db.ref('orders/tb_route').get()).val());
  if (!(after && after.status === 'delivered' && after.delivered_by_driver_uid === DRV && after.delivered_at === T + 1800000)) throw new Error('🔴 R7: the re-created order did not end delivered by the driver at the original time');
  console.log(`  ok ${++n} R7: the re-created order ends delivered, by the assigned driver, at the original time`);

  await env.cleanup();
  FINISHED = true;
  console.log(`\npayouts-fiscal-rules: OK (${n})`);
})().catch((e) => { console.error(e && e.message ? e.message : e); process.exit(1); });
