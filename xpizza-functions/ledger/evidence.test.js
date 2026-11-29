'use strict';
// PAYOUTS S3 — the evidence deriver, the two evidence callables, the card fee split and the paged scan, on the honest RTDB model.
// Sources come from the REAL writers: the order record from create-order-build.buildCreateOrderUpdates (createOrder's builder) with its
// allocation snapshot as index.js composes it (alloc-snapshot.snapshotOf over the record + modeOf), the delivered fields from the REAL
// driver completion batch (xpizza-driver/driver-complete.js), the payee map from S2's REAL appender, the handoff from the REAL callable
// core behind the REAL dispatcher gate (lib/driver-admin-ops.assertDispatcherCaller). The card-at-door confirm's own writer is the driver
// app step (another lane, not built): the cells write the node in the exact shape its NEW rules block enforces (rules emulator, S3).
// Run: node ledger/evidence.test.js
const assert = require('assert');
const { makeHonestDb } = require('../_honest-rtdb-model');
const { buildCreateOrderUpdates } = require('../create-order-build');
const DW = require('../delivery/delivery-wire');
const P = require('../delivery/delivery-pricing');
const LA = require('./alloc-snapshot');
const PJ = require('./projector');
const EV = require('./evidence');
const MAPCORE = require('../tools/payout-payee-core');
const { feeSplit } = require('./card-fee');
const { pagedScan } = require('./paged-scan');
const { makeEvidenceCallables } = require('../payouts/evidence-callables');
const { h0DismissUpdate } = require('../../xpizza-dispatch/dispatch-h0-dismiss.js');   // the REAL dispatch ×
const { assertDispatcherCaller } = require('../lib/driver-admin-ops');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
// a rejection that must satisfy pred — failing with THIS message (assert.rejects drops a custom message when a validator returns false)
const rejectsWith = async (fn, pred, msg) => { let e = null; try { await fn(); } catch (x) { e = x; } assert.ok(e && (pred instanceof RegExp ? pred.test(e.message) : pred(e)), msg); };
async function cell(label, fn) { try { await fn(); } catch (e) { console.error(`  ✗ ${label}`); throw e; } ok(label); }
const stored = (v) => { if (v === null || typeof v !== 'object') return v; const o = {}; for (const [k, x] of Object.entries(v)) { const y = stored(x); if (y !== null && !(typeof y === 'object' && !Object.keys(y).length)) o[k] = y; } return o; };
const T0 = Date.UTC(2026, 11, 7, 18); const H = 3600000; const DAY = 24 * H;
const DRIVER = 'drv_ana'; const CENTRAL = 'disp_1'; const OWNER = 'owner@example.com';
class HttpsError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const sum = (lines, side) => lines.reduce((s, l) => s + (l[side] || 0), 0);

// a Sherpa-app delivery order through createOrder's REAL builder + its snapshot as index.js composes it
function placed(db, id, { method = 'cash', at = T0, mode = 'app' } = {}) {
  const ctx = P.storedCtx({ delivery_snapshot: { mode: 'delivery', policy_version: 1, km: 3.2, band: 1, promo: null }, delivery_cents: 4000, promo_discount_cents: 0, tip_cents: 1000 });
  const bd = DW.withDelivery({ ctx }, { total_cents: 30000, subtotal_cents: 26087, tax_cents: 3913 });
  const u = buildCreateOrderUpdates({ orderId: id, orderType: 'delivery', now: at, trackingToken: `tk${id}`, total: bd.total_cents / 100, lat: 14.07, lng: -87.19,
    fields: { customer_name: 'Ana', customer_phone: '50499990000', items_text: '2x Margherita', notes: '', payment_method: method, address_detected: 'Col. Palmira', address_details: 'casa azul', address_area: 'Palmira' },
    hubSnap: { hub_lat: 1, hub_lng: 2, restaurant_name: 'R', restaurant_phone: '1' }, restaurantId: 'x_pizza', priceBreakdown: bd, facturaPriced: { items: null }, cashTenderedCents: method === 'cash' ? 50000 : null });
  const rec = u[`orders/${id}`];
  u[LA.allocPath(id)] = stored(LA.snapshotOf(rec, LA.modeOf(mode === 'direct' ? { body: {}, clientHdr: {} } : { body: { entry_mode: 'app' }, clientHdr: { app: 'capp', deployment: 'orders-app' } })));
  for (const [p, v] of Object.entries(u)) if (p.startsWith('orders/') || p.startsWith('ledger_alloc/')) db.setAt(p, stored(v));
  return rec;
}
// the REAL driver completion batch's order fields
async function deliver(db, id, at) {
  const DC = await import('../../xpizza-driver/driver-complete.js');
  const u = DC.buildCompleteTaskUpdates({ driverId: DRIVER, taskId: `${id}_delivery`, task: { type: DC.TASK_TYPE.DELIVERY, status: 'accepted', order_id: id }, allTasks: {}, now: at });
  for (const [p, v] of Object.entries(u)) if (p.startsWith(`orders/${id}/`)) db.setAt(p, v);
}
// hk.tx(path) ⇒ true makes that transaction throw (a kill); hk.reads counts every read (the hot-path budget)
async function world({ now = T0, hk = { tx: () => false, reads: [] } } = {}) {
  const c = { t: T0 - 31 * DAY };
  const db = makeHonestDb({ dispatchers: { [CENTRAL]: true } }, { now: () => c.t, beforeRead: async (p) => { hk.reads.push(p); },
    beforeTx: async (p) => { if (hk.before) await hk.before(p); if (hk.tx(p)) throw Object.assign(new Error('killed'), { code: 'killed' }); },
    beforeWrite: async (p, v) => { if (hk.write && hk.write(p, v)) throw Object.assign(new Error('killed'), { code: 'killed' }); } });
  // the mapping is RECORDED a month earlier (the server clock then) — S2's reader ignores an entry recorded after it takes effect
  await MAPCORE.appendMap(db, { rid: 'x_pizza', payee: 'p_xpizza', from: T0 - 30 * DAY }, OWNER, () => c.t);
  c.t = now;
  return { c, db };
}
const callables = (db, c) => makeEvidenceCallables({ getDatabase: () => db, getAuth: () => ({ getUser: async () => ({ disabled: false }) }), HttpsError, assertDispatcherCaller, clock: () => c.t });
const asCentral = { auth: { uid: CENTRAL, token: {} } };
// Central's × on an alert, exactly as the dispatch page sends it (xpizza-delivery.js dismissDispatcherAlert: the REAL h0 decision, else a remove)
async function dismiss(db, alertId) {
  const u = h0DismissUpdate(alertId, db.getAt(`dispatcher_alerts/${alertId}`));
  if (u) await db.ref().update(u); else await db.ref(`dispatcher_alerts/${alertId}`).remove();
}
const opsOf = (db, family) => Object.values(db.getAt('ledger/ops') || {}).filter((o) => o.family === family);

(async () => {
  await cell('FEE-SPLIT (rule 18, the ONE source): the restaurant bears floor(fee × food / total), Sherpa the rest; exact, rounding and edges; malformed ⇒ null', async () => {
    assert.deepStrictEqual(feeSplit(1000, 25000, 30000), { restaurant: 833, sherpa: 167 }, '🔴 FEE-SPLIT: floor(1000 × 25000 / 30000) = 833');
    assert.deepStrictEqual(feeSplit(0, 25000, 30000), { restaurant: 0, sherpa: 0 });
    assert.deepStrictEqual(feeSplit(999, 30000, 30000), { restaurant: 999, sherpa: 0 }, 'all food ⇒ all restaurant');
    assert.deepStrictEqual(feeSplit(999, 0, 30000), { restaurant: 0, sherpa: 999 }, 'no food ⇒ all Sherpa');
    assert.deepStrictEqual(feeSplit(Number.MAX_SAFE_INTEGER, 3, 7).restaurant, Number((BigInt(Number.MAX_SAFE_INTEGER) * 3n) / 7n), 'no precision loss');
    for (const bad of [[-1, 1, 2], [1, 3, 2], [1, 1, 0], [1.5, 1, 2], [1, -1, 2]]) assert.strictEqual(feeSplit(...bad), null, `🔴 FEE-SPLIT: ${bad} ⇒ null`);
  });

  await cell('PAGED: 450 orders sharing ONE delivered_at across 3 pages ⇒ each exactly once, in (ts, key) order; the window bounds hold; the first page carries no key', async () => {
    const db = makeHonestDb({}, { now: () => T0 });
    for (let i = 0; i < 450; i++) db.setAt(`orders/O${String(i).padStart(4, '0')}`, { delivered_at: T0 });
    db.setAt('orders/Oearly', { delivered_at: T0 - 1 }); db.setAt('orders/Olate', { delivered_at: T0 + 10 }); db.setAt('orders/Ostr', { delivered_at: 'x' });
    const seen = []; for await (const [k] of pagedScan(db, 'orders', 'delivered_at', T0, T0 + 10)) seen.push(k);
    assert.strictEqual(seen.length, 450, '🔴 PAGED: all 450 ties'); assert.strictEqual(new Set(seen).size, 450, '🔴 PAGED: none twice');
    assert.deepStrictEqual(seen, [...seen].sort(), 'in key order within the tie');
    assert.ok(!seen.includes('Oearly') && !seen.includes('Olate') && !seen.includes('Ostr'), 'outside the window / not a time ⇒ excluded');
    // Codex #488 #8: a FRACTIONAL value at a page boundary never ends the scan (1, 1.5, 2, 3; page 2)
    const fd = makeHonestDb({ f: { a: { t: 1 }, b: { t: 1.5 }, c: { t: 2 }, d: { t: 3 } } });
    const fr = []; for await (const [k] of pagedScan(fd, 'f', 't', 0, 10, { page: 2 })) fr.push(k);
    assert.deepStrictEqual(fr, ['a', 'c', 'd'], '🔴 PAGED: past a fractional boundary');
  });

  await cell('EV-CASH: a delivered Sherpa-app CASH order ⇒ ONE cash_collection op (Dr cash_with_driver total / Cr restaurant_payable food, delivery_revenue envío, tip_liability tip — the projector\'s split) at delivered_at; held cash_not_handed until Central receives it', async () => {
    const { c, db } = await world();
    placed(db, 'C1'); await deliver(db, 'C1', T0 + H); c.t = T0 + 2 * H;
    await EV.runDeriver({ db, clock: () => c.t });
    const [op] = opsOf(db, 'cash_collection');
    const { total, food, tip, gross } = PJ.foodParts(db.getAt('ledger_alloc/C1'));
    assert.deepStrictEqual(op.lines, [{ account: 'cash_with_driver', dr: total }, { account: 'restaurant_payable', cr: food }, { account: 'delivery_revenue', cr: gross }, { account: 'tip_liability', cr: tip }], '🔴 EV-CASH: the lines');
    assert.strictEqual(sum(op.lines, 'dr'), sum(op.lines, 'cr'));
    assert.deepStrictEqual([op.payee_id, op.rid, op.order_id, op.recognized_at], ['p_xpizza', 'x_pizza', 'C1', T0 + H]);
    assert.strictEqual(db.getAt('ledger/evidence_open/C1/reason'), 'cash_not_handed', '🔴 EV-CASH: held until the handoff');
    assert.deepStrictEqual(await EV.runDeriver({ db, clock: () => c.t }).then((r) => [r.created, r.exists]), [0, 1], '🔴 EV-CASH: a re-run makes nothing new');
  });

  await cell('EV-HANDOFF: Central\'s REAL handoff ⇒ ONE cash_handoff op per order (Dr cash_at_sherpa / Cr cash_with_driver) and the hold clears; a partial handoff leaves the unticked order held', async () => {
    const { c, db } = await world();
    placed(db, 'C1'); placed(db, 'C2'); await deliver(db, 'C1', T0 + H); await deliver(db, 'C2', T0 + H + 1); c.t = T0 + 3 * H;
    const total = PJ.foodParts(db.getAt('ledger_alloc/C1')).total;
    const r = await callables(db, c).recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids: ['C1'], received_cents: total, handoff_id: 'ho_abcdefgh01' } });
    assert.deepStrictEqual([r.ok, r.expected_cents, r.shortage_cents, r.partitions], [true, total, 0, 1]);
    await EV.runDeriver({ db, clock: () => c.t });
    const hs = opsOf(db, 'cash_handoff');
    assert.deepStrictEqual(hs.map((o) => [o.order_id, o.lines]), [['C1', [{ account: 'cash_at_sherpa', dr: total }, { account: 'cash_with_driver', cr: total }]]], '🔴 EV-HANDOFF: exactly C1\'s handoff');
    assert.strictEqual(db.getAt('ledger/evidence_open/C1'), null, '🔴 EV-HANDOFF: C1 clears');
    assert.strictEqual(db.getAt('ledger/evidence_open/C2/reason'), 'cash_not_handed', '🔴 EV-HANDOFF: the unticked C2 stays held');
  });

  await cell('HANDOFF-ONCE: the same order through a second handoff ⇒ already_handed; a replay of the SAME handoff_id ⇒ idempotent; a forged partition / unknown field ⇒ bad_request; another driver\'s order, received > expected, a non-dispatcher ⇒ refused', async () => {
    const { c, db } = await world();
    placed(db, 'C1'); await deliver(db, 'C1', T0 + H); c.t = T0 + 3 * H;
    const total = PJ.foodParts(db.getAt('ledger_alloc/C1')).total; const C = callables(db, c);
    const req = (data, who = asCentral) => C.recordCashHandoff({ ...who, data });
    await req({ driver_uid: DRIVER, order_ids: ['C1'], received_cents: total, handoff_id: 'ho_abcdefgh01' });
    assert.strictEqual((await req({ driver_uid: DRIVER, order_ids: ['C1'], received_cents: total, handoff_id: 'ho_abcdefgh01' })).ok, true, '🔴 HANDOFF-ONCE: a replay is idempotent');
    await rejectsWith(() => req({ driver_uid: DRIVER, order_ids: ['C1'], received_cents: total, handoff_id: 'ho_abcdefgh02' }), (e) => e.message === 'already_handed', '🔴 HANDOFF-ONCE: a second handoff of C1');
    await rejectsWith(() => req({ driver_uid: DRIVER, order_ids: ['C1'], received_cents: total, handoff_id: 'ho_abcdefgh03', partition: '2026-12-01' }), (e) => e.message === 'bad_request', '🔴 HANDOFF-ONCE: a client-sent partition is refused');
    await rejectsWith(() => req({ driver_uid: 'drv_otro', order_ids: ['C1'], received_cents: total, handoff_id: 'ho_abcdefgh04' }), (e) => e.message === 'not_a_driver_cash_order', 'another driver');
    placed(db, 'C9'); await deliver(db, 'C9', T0 + H);
    await rejectsWith(() => req({ driver_uid: DRIVER, order_ids: ['C9'], received_cents: total + 1, handoff_id: 'ho_abcdefgh05' }), (e) => e.message === 'received_exceeds_expected', 'received > expected');
    await rejectsWith(() => req({ driver_uid: DRIVER, order_ids: ['C9'], received_cents: total, handoff_id: 'ho_abcdefgh06' }, { auth: { uid: 'not_central', token: {} } }), (e) => e.code === 'permission-denied', '🔴 HANDOFF-ONCE: Central only');
    const node = db.getAt(`${EV.CASH_NODE}/${DRIVER}/${EV.partitionOf(T0 + H)}`);
    assert.deepStrictEqual(Object.keys(node.handoffs), ['ho_abcdefgh01'], 'one record for C1');
  });

  await cell('HANDOFF-MIDNIGHT: a shift crossing HN midnight ⇒ 2 partition records under ONE handoff_id, received allocated in date order, the aggregate + SHORTAGE on the bind record + ONE alert; one handoff op per order; a crash between the two transactions + a resubmit ⇒ no duplicate claim', async () => {
    const hk = { tx: () => false, reads: [] }; const { c, db } = await world({ hk });
    const late = Date.UTC(2026, 11, 8, 5, 50); const early = Date.UTC(2026, 11, 8, 6, 10);   // 23:50 and 00:10 HN
    placed(db, 'N1', { at: late - H }); placed(db, 'N2', { at: late - H }); await deliver(db, 'N1', late); await deliver(db, 'N2', early);
    assert.notStrictEqual(EV.partitionOf(late), EV.partitionOf(early), 'premise: two HN dates');
    c.t = early + H; const each = PJ.foodParts(db.getAt('ledger_alloc/N1')).total;
    const r = await callables(db, c).recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids: ['N1', 'N2'], received_cents: 2 * each - 500, handoff_id: 'ho_midnight01' } });
    assert.deepStrictEqual([r.partitions, r.shortage_cents], [2, 500], '🔴 HANDOFF-MIDNIGHT: the persisted shortage is returned');
    const rec = (at) => db.getAt(`${EV.CASH_NODE}/${DRIVER}/${EV.partitionOf(at)}/handoffs/ho_midnight01`);
    assert.deepStrictEqual([rec(late).received_cents, rec(late).expected_cents, rec(early).received_cents, rec(early).expected_cents], [each, each, each - 500, each], '🔴 HANDOFF-MIDNIGHT: the shortage on the LAST partition');
    const b = db.getAt(`${EV.HANDOFFS}/ho_midnight01`);
    assert.deepStrictEqual([b.expected_cents, b.received_cents, b.status, b.plan[EV.partitionOf(early)].received_cents, rec(early).shortage_cents], [2 * each, 2 * each - 500, 'complete', each - 500, undefined], '🔴 HANDOFF-MIDNIGHT: the aggregate lives on the bind record');
    assert.strictEqual(db.getAt('dispatcher_alerts/cash_shortage_ho_midnight01/shortage_cents'), 500, '🔴 HANDOFF-MIDNIGHT: one Central alert');
    await EV.runDeriver({ db, clock: () => c.t });
    assert.deepStrictEqual(opsOf(db, 'cash_handoff').map((o) => o.order_id).sort(), ['N1', 'N2'], '🔴 HANDOFF-MIDNIGHT: one handoff op per order');
    // a crash after the FIRST partition only (N3 on the late date, N4 on the early one), then Central resubmits the same handoff
    placed(db, 'N3', { at: late - H }); placed(db, 'N4', { at: late - H }); await deliver(db, 'N3', late + 1); await deliver(db, 'N4', early + 1);
    hk.tx = (p) => p === `${EV.CASH_NODE}/${DRIVER}/${EV.partitionOf(early)}`;   // the REAL callable is killed before the second partition commits
    await rejectsWith(() => callables(db, c).recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids: ['N3', 'N4'], received_cents: 2 * each, handoff_id: 'ho_crash00001' } }), (e) => e.code === 'killed', 'premise: the kill');
    assert.strictEqual(db.getAt(`${EV.CASH_NODE}/${DRIVER}/${EV.partitionOf(early)}/orders/N4`), null, 'premise: only the first partition committed');
    hk.tx = () => false;
    await rejectsWith(() => callables(db, c).recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids: ['N3', 'N4'], received_cents: 2 * each - 1, handoff_id: 'ho_crash00001' } }), (e) => e.message === 'handoff_id_reused', '🔴 HANDOFF-MIDNIGHT: a resubmit with DIFFERENT money is refused');
    const again = await callables(db, c).recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids: ['N3', 'N4'], received_cents: 2 * each, handoff_id: 'ho_crash00001' } });
    assert.strictEqual(again.ok, true, '🔴 HANDOFF-MIDNIGHT: the resubmit completes the second partition');
    assert.strictEqual(db.getAt(`${EV.CASH_NODE}/${DRIVER}/${EV.partitionOf(late)}/orders/N3`), 'ho_crash00001', 'N3 still claimed once');
    assert.strictEqual(db.getAt(`${EV.CASH_NODE}/${DRIVER}/${EV.partitionOf(early)}/orders/N4`), 'ho_crash00001', 'N4 now claimed');
  });

  await cell('EV-CARD: a card-at-door order with no confirm ⇒ card_unconfirmed (+ ONE «Falta confirmar tarjeta» alert after 24 h); a confirm of a DIFFERENT amount ⇒ NO receipt, card_amount_mismatch + ONE alert; the matching confirm ⇒ ONE card_door_receipt (Dr processor_receivable …) at the confirm\'s time', async () => {
    const { c, db } = await world();
    placed(db, 'K1', { method: 'card_delivery' }); await deliver(db, 'K1', T0 + H); c.t = T0 + 2 * H;
    await EV.runDeriver({ db, clock: () => c.t });
    assert.strictEqual(db.getAt('ledger/evidence_open/K1/reason'), 'card_unconfirmed'); assert.strictEqual(db.getAt('dispatcher_alerts/card_unconfirmed_K1'), null, 'no alert before 24 h');
    c.t = T0 + 26 * H; await EV.runDeriver({ db, clock: () => c.t }); await EV.runDeriver({ db, clock: () => c.t });
    assert.strictEqual(db.getAt('dispatcher_alerts/card_unconfirmed_K1/type'), 'card_unconfirmed', '🔴 EV-CARD: the 24 h alert, once');
    const total = PJ.foodParts(db.getAt('ledger_alloc/K1')).total;
    db.setAt('card_door_confirm/K1', { auth_code: '123456', amount_cents: total - 100, driver_uid: DRIVER, at: c.t });   // the driver edited the amount (PAY-MK-9)
    await EV.runDeriver({ db, clock: () => c.t });
    assert.deepStrictEqual([opsOf(db, 'card_door_receipt').length, db.getAt('ledger/evidence_open/K1/reason'), db.getAt('dispatcher_alerts/card_amount_mismatch_K1/type')], [0, 'card_amount_mismatch', 'card_amount_mismatch'], '🔴 EV-CARD: never a receipt for an unverified amount');
    c.t += 5;   // Central's AUDITED correction (Codex #488 #5) through the REAL callable — the driver's confirm stays untouched
    const K = callables(db, c);
    await rejectsWith(() => K.correctCardConfirm({ auth: { uid: 'not_central', token: {} }, data: { order_id: 'K1', auth_code: '123456', amount_cents: total } }), (e) => e.code === 'permission-denied', '🔴 CORRECT: Central only');
    await rejectsWith(() => K.correctCardConfirm({ ...asCentral, data: { order_id: 'K1', auth_code: '123456', amount_cents: total - 100 } }), (e) => e.message === 'amount_differs_from_order', '🔴 CORRECT: only to the order\'s own total');
    assert.strictEqual((await K.correctCardConfirm({ ...asCentral, data: { order_id: 'K1', auth_code: '123456', amount_cents: total } })).outcome, 'written');
    assert.strictEqual((await K.correctCardConfirm({ ...asCentral, data: { order_id: 'K1', auth_code: '123456', amount_cents: total } })).outcome, 'replay');
    await rejectsWith(() => K.correctCardConfirm({ ...asCentral, data: { order_id: 'K1', auth_code: '654321', amount_cents: total } }), (e) => e.message === 'already_corrected', '🔴 CORRECT: create-once');
    assert.deepStrictEqual([db.getAt('card_door_confirm/K1/amount_cents'), db.getAt('card_door_corrections/K1/replaces/amount_cents'), db.getAt('card_door_corrections/K1/by')], [total - 100, total - 100, CENTRAL], 'the driver\'s evidence untouched; the correction audited');
    await EV.runDeriver({ db, clock: () => c.t });
    const [rc] = opsOf(db, 'card_door_receipt');
    assert.deepStrictEqual([rc.lines[0], rc.recognized_at, rc.source_ref, db.getAt('ledger/evidence_open/K1')], [{ account: 'processor_receivable', dr: total }, c.t, 'card_door_corrections/K1', null], '🔴 EV-CARD: the receipt from the correction');
    await rejectsWith(() => K.correctCardConfirm({ ...asCentral, data: { order_id: 'C404', auth_code: '123456', amount_cents: total } }), (e) => e.message === 'not_a_card_door_order', 'not a card-at-door order');
  });

  await cell('EV-SCOPE: a FORMS (direct) cash order ⇒ no op (the restaurant\'s cash); an order without a payee ⇒ held no_payee, no op; an online card order ⇒ nothing (the projector + BAC settle it)', async () => {
    const { c, db } = await world();
    placed(db, 'F1', { mode: 'direct' }); await deliver(db, 'F1', T0 + H);
    placed(db, 'G1', { method: 'online' }); await deliver(db, 'G1', T0 + H);
    const db2 = makeHonestDb({}, { now: () => c.t }); placed(db2, 'X1'); await deliver(db2, 'X1', T0 + H);
    c.t = T0 + 2 * H;
    await EV.runDeriver({ db, clock: () => c.t }); await EV.runDeriver({ db: db2, clock: () => c.t });
    assert.strictEqual(db.getAt('ledger/ops'), null, '🔴 EV-SCOPE: no op for forms cash / online card');
    assert.deepStrictEqual([db2.getAt('ledger/ops'), db2.getAt('ledger/evidence_open/X1/reason')], [null, 'no_payee'], '🔴 EV-SCOPE: no payee ⇒ held');
  });

  await cell('EV-ATTRIBUTION (advisor 11-29): a dispatcher edits orders/{id}/restaurant_id AFTER placement (to a restaurant of ANOTHER payee) ⇒ every evidence op keeps the SNAPSHOT rid and its payee — money is never re-attributed by a live edit', async () => {
    const { c, db } = await world();
    const t = c.t; c.t = T0 - 31 * DAY;   // a second restaurant mapped to another payee, recorded a month earlier (S2's REAL appender)
    await MAPCORE.appendMap(db, { rid: 'rid_b', payee: 'p_other', from: T0 - 30 * DAY }, OWNER, () => c.t); c.t = t;
    placed(db, 'A9'); await deliver(db, 'A9', T0 + H); c.t = T0 + 2 * H;
    const total = PJ.foodParts(db.getAt('ledger_alloc/A9')).total;
    await callables(db, c).recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids: ['A9'], received_cents: total, handoff_id: 'ho_attrib0001' } });
    db.setAt('orders/A9/restaurant_id', 'rid_b');   // the live edit
    await EV.runDeriver({ db, clock: () => c.t });
    const ops = Object.values(db.getAt('ledger/ops') || {}).filter((o) => o.order_id === 'A9');
    assert.deepStrictEqual(ops.map((o) => o.family).sort(), ['cash_collection', 'cash_handoff'], 'premise: both evidence ops');
    assert.deepStrictEqual([...new Set(ops.map((o) => `${o.rid}|${o.payee_id}`))], ['x_pizza|p_xpizza'], '🔴 EV-ATTRIBUTION: the snapshot rid and payee, never the edited one');
  });

  await cell('EV-INTERRUPT (r4 recovery gate): a kill after delivered / after the handoff / after the card confirm (no deriver ran) ⇒ the NEXT run makes exactly one op each; two more runs ⇒ no duplicate', async () => {
    const { c, db } = await world();
    placed(db, 'I1'); placed(db, 'I2', { method: 'card_delivery' }); await deliver(db, 'I1', T0 + H); await deliver(db, 'I2', T0 + H); c.t = T0 + 2 * H;
    const t1 = PJ.foodParts(db.getAt('ledger_alloc/I1')).total; const t2 = PJ.foodParts(db.getAt('ledger_alloc/I2')).total;
    await callables(db, c).recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids: ['I1'], received_cents: t1, handoff_id: 'ho_interrupt1' } });
    db.setAt('card_door_confirm/I2', { auth_code: '7788', amount_cents: t2, driver_uid: DRIVER, at: c.t });
    for (let i = 0; i < 3; i++) await EV.runDeriver({ db, clock: () => c.t });
    assert.deepStrictEqual(['cash_collection', 'cash_handoff', 'card_door_receipt'].map((f) => opsOf(db, f).length), [1, 1, 1], '🔴 EV-INTERRUPT: exactly one op each');
  });

  await cell('METHOD-CHANGE (Codex #488 #1): a derived CASH order later edited to card_delivery + a matching confirm ⇒ NO card receipt, held method_changed + ONE alert; restaurant_payable credited ONCE', async () => {
    const { c, db } = await world();
    placed(db, 'M1'); await deliver(db, 'M1', T0 + H); c.t = T0 + 2 * H;
    await EV.runDeriver({ db, clock: () => c.t });
    const total = PJ.foodParts(db.getAt('ledger_alloc/M1')).total;
    db.setAt('orders/M1/payment_method', 'card_delivery');   // a dispatcher edit the order rules allow
    db.setAt('card_door_confirm/M1', { auth_code: '123456', amount_cents: total, driver_uid: DRIVER, at: c.t });
    await EV.runDeriver({ db, clock: () => c.t });
    assert.strictEqual(opsOf(db, 'card_door_receipt').length, 0, '🔴 METHOD-CHANGE: never a second sale');
    const rp = Object.values(db.getAt('ledger/ops')).flatMap((o) => o.lines).filter((l) => l.account === 'restaurant_payable');
    assert.strictEqual(sum(rp, 'cr'), PJ.foodParts(db.getAt('ledger_alloc/M1')).food, '🔴 METHOD-CHANGE: the restaurant is credited once');
    assert.deepStrictEqual([db.getAt('ledger/evidence_open/M1/reason'), db.getAt('dispatcher_alerts/method_changed_M1/type')], ['method_changed', 'method_changed'], '🔴 METHOD-CHANGE: held + ONE alert');
    await rejectsWith(() => callables(db, c).recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids: ['M1'], received_cents: total, handoff_id: 'ho_method0001' } }), (e) => e.message === 'method_changed', '🔴 METHOD-CHANGE: no handoff either');
  });

  await cell('ROUTE-CHANGE (Codex #488 #2): after a handoff, delivered_at moved across HN midnight ⇒ a second handoff is refused routing_changed; the deriver holds it + ONE alert; ONE handoff op; cash_with_driver never negative', async () => {
    const { c, db } = await world();
    placed(db, 'R1'); await deliver(db, 'R1', T0 + H); c.t = T0 + 3 * H;
    const total = PJ.foodParts(db.getAt('ledger_alloc/R1')).total; const C = callables(db, c);
    await C.recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids: ['R1'], received_cents: total, handoff_id: 'ho_route00001' } });
    db.setAt('orders/R1/delivered_at', T0 + H + DAY);   // a dispatcher edit across midnight
    assert.notStrictEqual(EV.partitionOf(T0 + H + DAY), EV.partitionOf(T0 + H), 'premise: another partition');
    await rejectsWith(() => C.recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids: ['R1'], received_cents: total, handoff_id: 'ho_route00002' } }), (e) => e.message === 'routing_changed', '🔴 ROUTE-CHANGE: no second partition');
    db.setAt('orders/R1/delivered_by_driver_uid', 'drv_otro');
    await rejectsWith(() => C.recordCashHandoff({ ...asCentral, data: { driver_uid: 'drv_otro', order_ids: ['R1'], received_cents: total, handoff_id: 'ho_route00003' } }), (e) => e.message === 'routing_changed', '🔴 ROUTE-CHANGE: nor another driver');
    await EV.runDeriver({ db, clock: () => c.t });
    assert.strictEqual(opsOf(db, 'cash_handoff').length, 0, 'held: no handoff op while the routing disagrees');
    assert.deepStrictEqual([db.getAt('ledger/evidence_open/R1/reason'), db.getAt('dispatcher_alerts/routing_changed_R1/type')], ['routing_changed', 'routing_changed']);
    const cw = Object.values(db.getAt('ledger/ops')).flatMap((o) => o.lines).filter((l) => l.account === 'cash_with_driver');
    assert.ok(sum(cw, 'dr') - sum(cw, 'cr') >= 0, '🔴 ROUTE-CHANGE: cash_with_driver never negative');
  });

  await cell('REPLAY-DIGEST (Codex #488 #3): a replay with DIFFERENT money ⇒ handoff_id_reused; the true replay returns the PERSISTED amounts; no invented shortage', async () => {
    const { c, db } = await world();
    placed(db, 'D1'); await deliver(db, 'D1', T0 + H); c.t = T0 + 3 * H;
    const total = PJ.foodParts(db.getAt('ledger_alloc/D1')).total; const C = callables(db, c);
    const req = (received) => C.recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids: ['D1'], received_cents: received, handoff_id: 'ho_digest0001' } });
    await req(total);
    await rejectsWith(() => req(total - 1000), (e) => e.message === 'handoff_id_reused', '🔴 REPLAY-DIGEST: different money is refused');
    const again = await req(total);
    assert.deepStrictEqual([again.received_cents, again.shortage_cents], [total, 0], '🔴 REPLAY-DIGEST: the persisted amounts');
    assert.strictEqual(db.getAt('dispatcher_alerts/cash_shortage_ho_digest0001'), null, '🔴 REPLAY-DIGEST: no invented shortage');
  });

  await cell('HANDOFF-BIND (Codex #497/#498): the handoff_id is bound to its COMPLETE request BEFORE any partition claim — a reuse over A+B (B in an EARLIER partition) and a DISJOINT reuse are refused with NOTHING claimed; a partition lost to another handoff (sequential OR interleaved) leaves the bind record PARTIAL + ONE alert; a crash with no resubmit becomes PARTIAL after the grace (even with nothing committed); a SYNCHRONOUS refusal with nothing committed is REFUSED, no alert', async () => {
    const hk = { tx: () => false, reads: [] }; const { c, db } = await world({ hk });
    const late = Date.UTC(2026, 11, 8, 5, 50); const early = Date.UTC(2026, 11, 8, 6, 10);   // 23:50 and 00:10 HN: two partitions
    for (const id of ['A1', 'D2', 'N1', 'B2', 'C8']) placed(db, id, { at: late - H });
    for (const id of ['B1', 'D1', 'M1', 'A2', 'C7']) placed(db, id, { at: late - 2 * H });
    for (const id of ['B1', 'D1', 'M1', 'A2', 'C7']) await deliver(db, id, late);
    for (const id of ['A1', 'D2', 'N1', 'B2', 'C8']) await deliver(db, id, early);
    c.t = early + H; const each = PJ.foodParts(db.getAt('ledger_alloc/A1')).total; const C = callables(db, c);
    const req = (order_ids, received_cents, handoff_id) => C.recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids, received_cents, handoff_id } });
    const claimOf = (at, id) => db.getAt(`${EV.CASH_NODE}/${DRIVER}/${EV.partitionOf(at)}/orders/${id}`);
    const bindOf = (hid) => db.getAt(`${EV.HANDOFFS}/${hid}`);
    // (a) A recorded; its id reused for B (EARLIER partition) + A with more money ⇒ refused at the binding: B never claimed
    await req(['A1'], each, 'ho_bind000001');
    await rejectsWith(() => req(['A1', 'B1'], 2 * each, 'ho_bind000001'), (e) => e.message === 'handoff_id_reused', '🔴 HANDOFF-BIND: the A+B reuse is refused');
    assert.strictEqual(claimOf(late, 'B1'), null, '🔴 HANDOFF-BIND: B (the earlier partition) was never claimed');
    assert.strictEqual(db.getAt(`${EV.CASH_NODE}/${DRIVER}/${EV.partitionOf(late)}/handoffs/ho_bind000001`), null, '🔴 HANDOFF-BIND: no record in B\'s partition');
    const again = await req(['A1'], each, 'ho_bind000001');
    assert.deepStrictEqual([again.received_cents, again.partitions, bindOf('ho_bind000001').status], [each, 1, 'complete'], 'the identical replay returns the persisted result');
    // (b) a DISJOINT reuse (another partition, other orders) ⇒ refused; only the first shortage exists
    await req(['D1'], each - 1000, 'ho_bind000002');
    await rejectsWith(() => req(['D2'], each - 5000, 'ho_bind000002'), (e) => e.message === 'handoff_id_reused', '🔴 HANDOFF-BIND: the disjoint reuse is refused');
    assert.strictEqual(claimOf(early, 'D2'), null, '🔴 HANDOFF-BIND: D2 never claimed');
    assert.strictEqual(db.getAt('dispatcher_alerts/cash_shortage_ho_bind000002/shortage_cents'), 1000, 'the first shortage only');
    // (c) SEQUENTIAL: N1 (the later partition) already handed ⇒ M1 + N1 commits M1's partition, then fails ⇒ PARTIAL + ONE alert
    await req(['N1'], each, 'ho_bind000003');
    await rejectsWith(() => req(['M1', 'N1'], 2 * each, 'ho_bind000004'), (e) => e.message === 'already_handed', '🔴 HANDOFF-BIND: an order held by another handoff');
    assert.deepStrictEqual([claimOf(late, 'M1'), bindOf('ho_bind000004').status], ['ho_bind000004', 'partial'], '🔴 HANDOFF-BIND: the committed partition stays, the bind record is PARTIAL');
    // (d) INTERLEAVED (Codex #498): H2 claims B2 between H1's bind and H1's B2 partition ⇒ H1 PARTIAL, its committed money flagged
    let fired = false;
    hk.before = async (p) => { if (!fired && p === `${EV.CASH_NODE}/${DRIVER}/${EV.partitionOf(early)}` && bindOf('ho_bind000005')) { fired = true; await req(['B2'], each, 'ho_bind000006'); } };
    await rejectsWith(() => req(['A2', 'B2'], 2 * each, 'ho_bind000005'), (e) => e.message === 'already_handed', 'premise: H1 loses B2 to H2');
    hk.before = null;
    assert.ok(fired, 'premise: H2 ran between H1\'s bind and its second partition');
    const b5 = bindOf('ho_bind000005'); const a5 = db.getAt('dispatcher_alerts/cash_handoff_partial_ho_bind000005');
    assert.deepStrictEqual([b5.status, b5.committed, claimOf(late, 'A2'), claimOf(early, 'B2')], ['partial', { [EV.partitionOf(late)]: true }, 'ho_bind000005', 'ho_bind000006'], '🔴 HANDOFF-BIND: the raced handoff is PARTIAL + ONE alert');
    assert.deepStrictEqual([a5.committed_expected_cents, a5.received_cents, a5.committed_partitions, a5.partitions], [each, 2 * each, 1, 2], '🔴 HANDOFF-BIND: the alert carries the COMMITTED expected vs the cash received');
    assert.strictEqual(db.getAt('dispatcher_alerts/cash_shortage_ho_bind000005'), null, 'a partial handoff is never a silent shortage');
    await dismiss(db, 'cash_handoff_partial_ho_bind000005'); await EV.runDeriver({ db, clock: () => c.t });
    assert.strictEqual(db.getAt('dispatcher_alerts/cash_handoff_partial_ho_bind000005'), null, '🔴 HANDOFF-BIND: a dismissed partial alert is never re-created');
    // (e) a CRASH before the second partition and no resubmit ⇒ in flight within the grace, PARTIAL + ONE alert after it (the deriver)
    hk.tx = (p) => p === `${EV.CASH_NODE}/${DRIVER}/${EV.partitionOf(early)}`;
    await rejectsWith(() => req(['C7', 'C8'], 2 * each, 'ho_bind000007'), (e) => e.code === 'killed', 'premise: the kill');
    hk.tx = () => false;
    await EV.runDeriver({ db, clock: () => c.t });
    assert.deepStrictEqual([bindOf('ho_bind000007').status, db.getAt('dispatcher_alerts/cash_handoff_partial_ho_bind000007')], [undefined, null], 'within the grace: still in flight');
    c.t += EV.GRACE_MS;
    await EV.runDeriver({ db, clock: () => c.t });
    assert.deepStrictEqual([bindOf('ho_bind000007').status, db.getAt('dispatcher_alerts/cash_handoff_partial_ho_bind000007/committed_expected_cents')], ['partial', each], '🔴 HANDOFF-BIND: a crashed handoff is PARTIAL after the grace');
    // (f) the FIRST partition refused SYNCHRONOUSLY, nothing committed ⇒ refused: no money, no alert, not even after the grace
    await rejectsWith(() => req(['D1', 'D2'], 2 * each, 'ho_bind000008'), (e) => e.message === 'already_handed', 'premise: D1 (the first partition) is already handed');
    c.t += EV.GRACE_MS; await EV.runDeriver({ db, clock: () => c.t });
    assert.deepStrictEqual([bindOf('ho_bind000008').status, db.getAt('dispatcher_alerts/cash_handoff_partial_ho_bind000008'), claimOf(early, 'D2')], ['refused', null, null], '🔴 HANDOFF-BIND: a synchronous refusal with nothing committed is REFUSED, no alert');
    // (g) a CRASH in the first partition, nothing committed, no answer ⇒ PARTIAL + ONE alert after the grace (committed 0 vs received)
    hk.tx = (p) => p === `${EV.CASH_NODE}/${DRIVER}/${EV.partitionOf(late)}`;
    await rejectsWith(() => req(['B1', 'C8'], 2 * each, 'ho_bind000009'), (e) => e.code === 'killed', 'premise: the kill before any partition');
    hk.tx = () => false;
    c.t += EV.GRACE_MS; await EV.runDeriver({ db, clock: () => c.t });
    const a9 = db.getAt('dispatcher_alerts/cash_handoff_partial_ho_bind000009');
    assert.deepStrictEqual([bindOf('ho_bind000009').status, a9 && a9.committed_expected_cents, a9 && a9.received_cents], ['partial', 0, 2 * each], '🔴 HANDOFF-BIND: a crash with nothing committed still alerts after the grace');
    // the ops post ONLY what was committed
    assert.deepStrictEqual(opsOf(db, 'cash_handoff').map((o) => o.order_id).sort(), ['A1', 'A2', 'B2', 'C7', 'D1', 'M1', 'N1'], '🔴 HANDOFF-BIND: one handoff op per COMMITTED claim, none for B1 / D2 / C8');
  });

  await cell('SHORTAGE (Codex #488 #4/#10): a shortage LARGER than the last partition ⇒ the earlier record is short too, the aggregate lives on the bind record; a LOST alert write is repaired by the deriver from the stored record; a DISMISSED alert is never re-created (Codex #501)', async () => {
    const hk = { tx: () => false, reads: [] }; const { c, db } = await world({ hk });
    const late = Date.UTC(2026, 11, 8, 5, 50); const early = Date.UTC(2026, 11, 8, 6, 10);
    placed(db, 'S1', { at: late - H }); placed(db, 'S2', { at: late - H }); await deliver(db, 'S1', late); await deliver(db, 'S2', early);
    c.t = early + H; const each = PJ.foodParts(db.getAt('ledger_alloc/S1')).total; const got = Math.floor(each / 3);
    hk.write = (p, v) => !!v && typeof v === 'object' && Object.keys(v).some((k) => k.startsWith('dispatcher_alerts/cash_shortage_'));   // the alert write is lost
    await rejectsWith(() => callables(db, c).recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids: ['S1', 'S2'], received_cents: got, handoff_id: 'ho_short00001' } }), (e) => e.code === 'killed', 'premise: the alert write failed');
    hk.write = null;
    const rec = (at) => db.getAt(`${EV.CASH_NODE}/${DRIVER}/${EV.partitionOf(at)}/handoffs/ho_short00001`);
    const b = db.getAt(`${EV.HANDOFFS}/ho_short00001`);
    assert.deepStrictEqual([rec(late).received_cents, rec(early).received_cents, b.expected_cents - b.received_cents, b.received_cents], [got, 0, 2 * each - got, got], '🔴 SHORTAGE: date-order fill; the AGGREGATE on the bind record');
    assert.strictEqual(db.getAt('dispatcher_alerts/cash_shortage_ho_short00001'), null, 'premise: no alert yet');
    await EV.runDeriver({ db, clock: () => c.t });
    assert.strictEqual(db.getAt('dispatcher_alerts/cash_shortage_ho_short00001/shortage_cents'), 2 * each - got, '🔴 SHORTAGE: the deriver repairs the lost alert');
    // Codex #501: Central dismisses it (the × DELETES the node) ⇒ the next sweeps never re-create it — «alerted» lives on the bind record
    await dismiss(db, 'cash_shortage_ho_short00001');
    assert.strictEqual(db.getAt('dispatcher_alerts/cash_shortage_ho_short00001'), null, 'premise: the × removed it');
    await EV.runDeriver({ db, clock: () => c.t }); c.t += EV.GRACE_MS; await EV.runDeriver({ db, clock: () => c.t });
    assert.strictEqual(db.getAt('dispatcher_alerts/cash_shortage_ho_short00001'), null, '🔴 SHORTAGE: a dismissed alert is never re-created');
  });

  await cell('HOT-PATH (Codex #488): a 100-order handoff reads each order through the NARROW reader — ≤ 2 reads + 1 freeze per order, ZERO payment_attempts queries', async () => {
    const hk = { tx: () => false, reads: [] }; const { c, db } = await world({ hk });
    const ids = []; for (let i = 0; i < 100; i++) { const id = `H${String(i).padStart(3, '0')}`; placed(db, id); await deliver(db, id, T0 + H + i); ids.push(id); }
    c.t = T0 + 3 * H; const each = PJ.foodParts(db.getAt('ledger_alloc/H000')).total;
    hk.reads.length = 0;
    const r = await callables(db, c).recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids: ids, received_cents: 100 * each, handoff_id: 'ho_hotpath001' } });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(hk.reads.filter((p) => p === 'payment_attempts').length, 0, '🔴 HOT-PATH: no attempts query');
    const orderReads = hk.reads.filter((p) => /^(orders|ledger_alloc|payment_sdk)\//.test(p)).length;
    assert.ok(orderReads <= 2 * 100, `🔴 HOT-PATH: ${orderReads} order reads for 100 orders`);
  });

  await cell('PENDING: myPendingCardConfirms lists the CALLER\'s own card-at-door orders of the last 48 h with no confirm — never another driver\'s, never a confirmed one, never an older one; order id + total only', async () => {
    const { c, db } = await world();
    placed(db, 'P1', { method: 'card_delivery' }); await deliver(db, 'P1', T0 + H);
    placed(db, 'P2', { method: 'card_delivery' }); await deliver(db, 'P2', T0 + H); db.setAt('card_door_confirm/P2', { auth_code: '1234', amount_cents: 1, driver_uid: DRIVER, at: T0 + H });
    placed(db, 'P3', { method: 'card_delivery' }); await deliver(db, 'P3', T0 - 3 * DAY);
    placed(db, 'P4'); await deliver(db, 'P4', T0 + H);
    c.t = T0 + 2 * H;
    const r = await callables(db, c).myPendingCardConfirms({ auth: { uid: DRIVER, token: {} }, data: {} });
    assert.deepStrictEqual(r.pending.map((x) => x.order_id), ['P1'], '🔴 PENDING: only P1');
    assert.deepStrictEqual(Object.keys(r.pending[0]).sort(), ['order_id', 'total_cents'], 'no PII');
    assert.deepStrictEqual((await callables(db, c).myPendingCardConfirms({ auth: { uid: 'drv_otro', token: {} }, data: {} })).pending, [], '🔴 PENDING: another driver sees nothing');
    await rejectsWith(() => callables(db, c).myPendingCardConfirms({ auth: { uid: 'cust', token: { customer: true } }, data: {} }), (e) => e.code === 'unauthenticated', 'a customer token');
  });

  console.log(`\nledger/evidence: OK (${n})`);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\nledger/evidence: FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });
