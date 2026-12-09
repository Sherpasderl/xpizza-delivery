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
 *   R8  (owner 12-08 «a branch never changes company») the payee record revisions, the payee map log and the payout tree are SERVER-ONLY:
 *       a brand owner and a dispatcher can neither read nor write them — the owner CLI (Admin SDK) is the only writer, so its for-life
 *       refusals (payee-map planEntry onboard_as_new_restaurant, payee-record planRev rtn_change_onboard_as_new) cannot be bypassed
 * Run: npm run test:payouts-fiscal-rules
 */
require('./_emulator-required')('database');
const fs = require('fs');
const path = require('path');
const RC = require('./_payouts-recreate');   // the shared re-create transition (Codex #629)
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');

const RULES = fs.readFileSync(path.join(__dirname, '..', '..', 'xpizza-reference', 'database.rules.json'), 'utf8');
const DISP = 'u_tbfisdisp0000000000000'; const CUST = 'u_tbfiscust0000000000000'; const DRV = 'u_tbfisdrv00000000000000'; const KIT = 'u_tbfiskit00000000000000';
const RID = 'tb_rest_fis'; const OWN = 'u_tbfisown00000000000000';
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
      tb_route: order({ order_type: 'delivery', delivered_by_driver_uid: DRV }),       tb_del: order(), tb_del_cx: order({ status: 'cancelled', cancelled_at: T + 7200000 }), tb_del_sdk: order({ payment_method: 'online', payment_flow: 'sdk_auth_v1', payment_status: 'captured' }),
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
  // THE shared transition (test/_payouts-recreate.js, Codex #629) — the SAME helper pagos-reads NC-ALLOC-ORDER runs in memory
  await ok('R7: delete + re-create, ASSIGN, the FULL real completion batch, the delivered_at overwrite — every write under the canonical rules', RC.recreateDelivered({
    recreate: async () => {
      await disp.ref('orders/tb_route').remove();   // the dispatcher's delete (R6)
      await asAdmin((db) => db.ref('orders/tb_route').set({ restaurant_id: RID, status: 'new', order_type: 'delivery', payment_method: 'cash', created_at: T + 86400000, total: 300 }));   // createOrder (server)
      await no('R7: a dispatcher cannot write a driver onto the re-created (new, driverless) order', disp.ref('orders/tb_route/delivered_by_driver_uid').set(DRV));
    },
    dispatcherDb: disp, driverDb: env.authenticatedContext(DRV).database(), orderId: 'tb_route', driverUid: DRV, assignedAt: T + 86400000, completedAt: Date.now(), originalDeliveredAt: T + 1800000,
  }));
  const after = await asAdmin(async (db) => (await db.ref('orders/tb_route').get()).val());
  if (!(after && after.status === 'delivered' && after.delivered_by_driver_uid === DRV && after.delivered_at === T + 1800000)) throw new Error('🔴 R7: the re-created order did not end delivered by the driver at the original time');
  console.log(`  ok ${++n} R7: the re-created order ends delivered, by the assigned driver, at the original time`);

  // ═══ R8 (owner 12-08) ═══ server-only payee + payout nodes: a brand owner and a dispatcher, read AND write, each refused
  {
    const REV = 'ledger_settings/payees/records/p_xpizza/revs/r000001'; const LOG = 'ledger_settings/payees/log/e000001'; const PAY = 'ledger/payout/live_from/p_xpizza';
    await asAdmin(async (db) => {
      await db.ref('brand_members/x_pizza/owners/' + OWN).set({ granted_at: 1, granted_by: 'cli:op' });   // a REAL brand owner (the roster shape)
      await db.ref(REV).set({ razon_social: 'Pizzas S.A.', rtn: '08011999123456', address: 'Col. Centro', billing_email: 'pagos@x.hn', bank: { bank_name: 'BAC', account_type: 'ahorro', account_number: '000123456789', holder: 'X' }, recorded_at: T, actor: 'owner@example.com' });
      await db.ref(LOG).set({ rid: 'x_pizza', payee: 'p_xpizza', from: T + 3600000, recorded_at: T, actor: 'owner@example.com' });
      await db.ref(PAY).set(T);
    });
    const own = env.authenticatedContext(OWN).database();
    for (const [who, db] of [['a brand owner', own], ['a dispatcher', disp]]) {
      await no(`R8: ${who} cannot READ a payee record revision`, db.ref(REV).once('value'));
      await no(`R8: ${who} cannot WRITE a payee record revision (a new RTN)`, db.ref('ledger_settings/payees/records/p_xpizza/revs/r000002').set({ rtn: '08011999654321' }));
      await no(`R8: ${who} cannot READ the payee map log`, db.ref(LOG).once('value'));
      await no(`R8: ${who} cannot WRITE a payee map entry (a branch to another company)`, db.ref('ledger_settings/payees/log/e000002').set({ rid: 'x_pizza', payee: 'p_other', from: T + 7200000 }));
      await no(`R8: ${who} cannot READ the payout tree`, db.ref(PAY).once('value'));
      await no(`R8: ${who} cannot WRITE the payout tree`, db.ref(PAY).set(T + 1));
    }
  }

  // ═══ A1 NC-ALLOC-ORDER — STATE TRANSFER under the canonical rules (Codex #625 → #630, advisor ruling: THE proof of the allocation order) ═══
  // The emulator runs on the REAL server clock, and two server guarantees need SIMULATED time: S2's payee appender takes an entry only after
  // its own recording (payout-payee-core: from > recorded_at) and the seal stamps its cut with the server time (seal-run: sealed_at TS). So
  // every SERVER step runs the real server writers in the honest in-memory model on controlled time — createOrder's builder + the
  // allocation snapshot, the payee + rate appenders, S3's handoff callable + deriver, the nightly rebuild, the seal — and EVERY CLIENT step
  // goes through asClient(): the WHOLE in-memory root is copied into the emulator, the steps run there AS their actors under the canonical
  // rules (a rejected write fails the scenario), the WHOLE root is copied back. Client steps: Central's driver record (the dispatcher-
  // maintained drivers/{uid} with its name), the dispatcher's task assignment, the driver's FULL completion batch, the dispatcher's delete
  // and delivered_at restore — through test/_payouts-recreate.js, the SAME helper the in-memory smoke cell uses.
  // 10 % in W, re-created at 20 % in W+3, re-created at 10 % in W+4 ⇒ the W+4 NC credits W+3 (newest first).
  {
    const { makeHonestDb } = require('../_honest-rtdb-model');
    const DL = require('../driver-ledger/ledger-core'); const SC = require('../ledger/seal-core'); const SR = require('../ledger/seal-run');
    const RB = require('../ledger/rebuild'); const EV = require('../ledger/evidence'); const PJ = require('../ledger/projector'); const LA = require('../ledger/alloc-snapshot');
    const P = require('../delivery/delivery-pricing'); const DW = require('../delivery/delivery-wire'); const { buildCreateOrderUpdates } = require('../create-order-build');
    const MAPCORE = require('../tools/payout-payee-core'); const { appendRate } = require('../tools/set-commission-rate-core');
    const { makeEvidenceCallables } = require('../payouts/evidence-callables'); const { assertDispatcherCaller } = require('../lib/driver-admin-ops');
    class HttpsError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
    const H = 3600000; const DAY = 24 * H; const T0 = Date.UTC(2026, 11, 7, 18); const OWNER = 'owner@example.com'; const PAYEE = 'p_xpizza'; const OID = 'tb_alloc_c1';
    const W = DL.weekOf(T0); const W1 = DL.nextWeek(W); const W2 = DL.nextWeek(W1); const W3 = DL.nextWeek(W2); const W4 = DL.nextWeek(W3);
    const FAC = (wk) => SC.docKeyOf('factura', PAYEE, wk);
    const c = { t: T0 - 31 * DAY }; const clock = () => c.t;
    const mem = makeHonestDb({ dispatchers: { [DISP]: { name: 'Central' } } }, { now: clock });   // the server world, on controlled time
    const stored = (v) => { if (v === null || typeof v !== 'object') return v; const o = {}; for (const [k, x] of Object.entries(v)) { const y = stored(x); if (y !== null && !(typeof y === 'object' && !Object.keys(y).length)) o[k] = y; } return o; };
    // THE transfer: the WHOLE in-memory root into the emulator, the client steps AS their actors under the canonical rules, the WHOLE root back
    const asClient = async (steps) => {
      await asAdmin((db) => db.ref('/').set(mem.root));
      await steps();
      const back = await asAdmin(async (db) => (await db.ref('/').once('value')).val());
      mem.setAt('', back || {});
    };
    const builderUpdates = (at) => {   // createOrder's REAL builder + its allocation snapshot, as index.js composes them
      const ctx = P.storedCtx({ delivery_snapshot: { mode: 'delivery', policy_version: 1, km: 3.2, band: 1, promo: null }, delivery_cents: 4000, promo_discount_cents: 0, tip_cents: 1000 });
      const bd = DW.withDelivery({ ctx }, { total_cents: 30000, subtotal_cents: 26087, tax_cents: 3913 });
      const u = buildCreateOrderUpdates({ orderId: OID, orderType: 'delivery', now: at, trackingToken: `tk${OID}`, total: bd.total_cents / 100, lat: 14.07, lng: -87.19,
        fields: { customer_name: 'Cli', customer_phone: '50411112222', items_text: '2x Margherita', notes: '', payment_method: 'cash', address_detected: 'Col. Centro', address_details: 'casa', address_area: 'Centro' },
        hubSnap: { hub_lat: 1, hub_lng: 2, restaurant_name: 'R', restaurant_phone: '1' }, restaurantId: 'x_pizza', priceBreakdown: bd, facturaPriced: { items: null }, cashTenderedCents: 50000 });
      u[LA.allocPath(OID)] = stored(LA.snapshotOf(u[`orders/${OID}`], LA.modeOf({ body: { entry_mode: 'app' }, clientHdr: { app: 'capp', deployment: 'orders-app' } })));
      const w = {}; for (const [p, v] of Object.entries(u)) if (p.startsWith('orders/') || p.startsWith('ledger_alloc/')) w[p] = stored(v);
      return w;
    };
    const drvDb = env.authenticatedContext(DRV).database();
    const sealWeek = async (wk) => {
      const e = DL.weekBounds(wk).end; c.t = e + 3 * H; await RB.runNightly({ db: mem, clock }, { slot: 'run' });
      c.t = e + 5 * H; const s = await SR.sealAttempt({ db: mem, clock }, { payee: PAYEE, week: wk });
      if (s.outcome !== 'committed') throw new Error(`🔴 A1 premise: ${wk} sealed ${s.outcome} ${s.reason || ''}`);
    };
    // server: the payee map + record (S2's REAL appenders), the rates (the REAL appender), live_from
    await MAPCORE.appendMap(mem, { rid: 'x_pizza', payee: PAYEE, from: T0 - 30 * DAY }, OWNER, clock);
    await MAPCORE.appendRev(mem, PAYEE, { razon_social: 'Pizzas S.A.', rtn: '08011999123456', address: 'Col. Centro', billing_email: 'pagos@x.hn', bank: { bank_name: 'BAC', account_type: 'ahorro', account_number: '000123456789', holder: 'X' } }, OWNER);
    await appendRate(mem, '_default', { bp: 1000, effective_from: T0 - 20 * DAY }, () => 'r10', () => T0 - 25 * DAY);
    await appendRate(mem, '_default', { bp: 2000, effective_from: DL.weekBounds(W3).start }, () => 'r20', () => DL.weekBounds(W3).start - 2 * H);
    await appendRate(mem, '_default', { bp: 1000, effective_from: DL.weekBounds(W4).start }, () => 'r10b', () => DL.weekBounds(W4).start - 2 * H);
    mem.setAt(`${SR.ROOT}/live_from/${PAYEE}`, DL.weekBounds(W).start);
    // client: Central writes the driver's record WITH its name (the dispatcher-maintained drivers/{uid} node)
    await asClient(() => ok('A1: Central writes the driver\'s record with its name (canonical rules)', disp.ref(`drivers/${DRV}`).update({ name: 'Repartidor Uno', status: 'available' })));
    // W: server places the order; client: assign + the FULL completion batch; server: the handoff, the deriver; seals W..W+2
    c.t = T0; await mem.ref().update(builderUpdates(T0));
    await asClient(() => ok('A1: W — the dispatcher assigns, the driver completes with the FULL batch (canonical rules)',
      RC.completeDelivery({ dispatcherDb: disp, driverDb: drvDb, orderId: OID, driverUid: DRV, assignedAt: T0 + H / 2, completedAt: T0 + H })));
    const orig = mem.getAt(`orders/${OID}/delivered_at`);
    c.t = T0 + 2 * H;
    const CB = makeEvidenceCallables({ getDatabase: () => mem, getAuth: () => ({ getUser: async () => ({ disabled: false }) }), HttpsError, assertDispatcherCaller, clock });
    await CB.recordCashHandoff({ auth: { uid: DISP, token: {} }, data: { driver_uid: DRV, order_ids: [OID], received_cents: PJ.foodParts(mem.getAt(`ledger_alloc/${OID}`)).total, handoff_id: `ho_${OID}_000001` } });
    await EV.runDeriver({ db: mem, clock }); await sealWeek(W); await sealWeek(W1); await sealWeek(W2);
    // W+3 and W+4: client delete; server re-create (the builder); client: the NEGATIVE step, then assign + full batch + delivered_at restore
    for (const wk of [W3, W4]) {
      c.t = DL.weekBounds(wk).start + DAY; const at = c.t;
      await asClient(() => ok(`A1: ${wk} — the dispatcher deletes the delivered cash order (canonical rules)`, disp.ref(`orders/${OID}`).remove()));
      await mem.ref().update(builderUpdates(at));   // createOrder re-creates the SAME id (server)
      await asClient(async () => {
        await no(`A1: ${wk} — the transfer ENFORCES the rules: a dispatcher cannot put a driver on the re-created order`, disp.ref(`orders/${OID}/delivered_by_driver_uid`).set(DRV));
        await ok(`A1: ${wk} — assign + the FULL batch + the delivered_at restore (canonical rules)`, RC.recreateDelivered({ recreate: async () => {}, dispatcherDb: disp, driverDb: drvDb,
          orderId: OID, driverUid: DRV, assignedAt: at + H / 2, completedAt: at + H, originalDeliveredAt: orig }));
      });
      c.t = at + 2 * H; await EV.runDeriver({ db: mem, clock });
      if (mem.getAt(`ledger/evidence_open/${OID}`) !== null) throw new Error(`🔴 A1 premise: ${wk}: the cash routing must match the frozen one (held ${JSON.stringify(mem.getAt(`ledger/evidence_open/${OID}`))})`);
      await sealWeek(wk);
    }
    const f = mem.getAt(`${SR.ROOT}/fis/${PAYEE}/${OID}`);
    const m4 = mem.getAt(`${SR.ROOT}/bundle/${PAYEE}/${W4}/${mem.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W4}/build_id`)}/manifest`);
    if (!(f && f.inv && f.inv[W] && f.inv[W3] && f.inv[W3].commission > 0 && FAC(W) < FAC(W3))) throw new Error(`🔴 A1 premise: two invoiced weeks for one order, FAC(W) < FAC(W3) (${JSON.stringify(f && f.inv && Object.keys(f.inv))})`);
    const credited = Object.keys((m4 && m4.ncs) || {});
    if (JSON.stringify(credited) !== JSON.stringify([FAC(W3)])) throw new Error(`🔴 NC-ALLOC-ORDER (rules): the reduction credits the NEWEST invoiced week (got ${JSON.stringify(credited)})`);
    console.log(`  ok ${++n} NC-ALLOC-ORDER (rules): two outstanding capacities from the real writers, every client write under the canonical rules; the W+4 NC credits W+3, the newest invoiced week`);
  }

  await env.cleanup();
  FINISHED = true;
  console.log(`\npayouts-fiscal-rules: OK (${n})`);
})().catch((e) => { console.error(e && e.message ? e.message : e); process.exit(1); });
