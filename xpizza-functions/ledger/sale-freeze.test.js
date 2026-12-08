'use strict';
// PAYOUTS S8b (PLAN-payouts-s8b r5 §3, Codex #612-10) — the per-order FREEZE `sale = { day, at, method }` comes ONLY from the seal's own
// resolved snapshot x.alloc (ledger/rebuild.readSources ⇒ snapshotOf: cash ledger_alloc, SDK payment_sdk/{oid}/ledger, hosted the active-or-
// single attempt's ledger) — never an orders/{id} field. The card sites through their REAL writers over the honest RTDB model (the hosted
// claim: pixelpay-hosted-charge.acquireHostedAttempt; the SDK record: payments/sdk/coordinator.placeOriginal — as ledger-s1-sites.test.js
// drives them); the cash site through the REAL seal in payouts/pagos-reads.test.js (SO-PAGES, FREEZE-CASH-DISPATCHER-EDIT).
// Run: node ledger/sale-freeze.test.js
const assert = require('assert');
const { makeHonestDb } = require('../_honest-rtdb-model');
const LA = require('./alloc-snapshot');
const RB = require('./rebuild');
const SC = require('./seal-core');
const DL = require('../driver-ledger/ledger-core');
const HC = require('../pixelpay-hosted-charge');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
async function cell(label, fn) { try { await fn(); } catch (e) { console.error(`  ✗ ${label}`); throw e; } ok(label); }
const day = (t) => new Date(t - DL.HN_OFFSET_MS).toISOString().slice(0, 10);

// created_at = ServerValue.TIMESTAMP, exactly as chargeOnlineOrder's pendingOrderRecord (index.js) — the hosted claim swaps in the COMMITTED time
const PENDING = { order_id: 'tb_o1', restaurant_id: 'tb_rest', status: 'pending_payment', payment_status: 'pending', payment_method: 'online', order_type: 'pickup',
  created_at: require('firebase-admin/database').ServerValue.TIMESTAMP, total_cents: 10000, subtotal_cents: 8696, tax_cents: 1304 };
const acquire = (db, snap, k = { n: 0 }) => HC.acquireHostedAttempt(db, 'tb_o1', PENDING, 'fp1', 1000, [], () => `aid${++k.n}`, () => 'tok',
  null, false, false, false, false, null, null, 0, false, null, snap);
const APP = LA.modeOf({ body: { entry_mode: 'app' }, clientHdr: { app: 'capp', deployment: 'orders-app' } });
// the dispatcher's edit of the order record (orders/$order_id is dispatcher-writable: database.rules.json) — the freeze must ignore it
const dispatcherEdit = async (db, id) => { await db.ref(`orders/${id}`).update({ created_at: 1, payment_method: 'cash' }); };

(async () => {
  await cell('FREEZE-HOSTED: sale = the hosted claim\'s snapshot (the COMMITTED order time, method online); a dispatcher edit of orders/{id}.created_at / payment_method changes nothing', async () => {
    const t = Date.UTC(2026, 11, 8, 15);
    const db = makeHonestDb({}, { now: () => t });
    const out = await acquire(db, LA.snapshotOf(PENDING, APP));
    assert.strictEqual(out.outcome, 'claimed', 'premise: the REAL hosted claim');
    const orderAt = db.getAt('orders/tb_o1/created_at');
    assert.strictEqual(db.getAt(`payment_attempts/${out.attempt_id}/ledger/created_at`), orderAt, 'premise: the claim carries the committed time');
    const want = { day: day(orderAt), at: orderAt, method: 'online' };
    assert.deepStrictEqual(SC.saleOf((await RB.readSources(db, 'tb_o1')).alloc), want, '🔴 FREEZE-HOSTED: from the attempt snapshot');
    await dispatcherEdit(db, 'tb_o1');
    assert.deepStrictEqual(SC.saleOf((await RB.readSources(db, 'tb_o1')).alloc), want, '🔴 FREEZE-HOSTED: a dispatcher edit of the order never reaches the sale');
  });

  await cell('FREEZE-SDK: sale = the payment_sdk record\'s snapshot through the REAL placeOriginal; a dispatcher edit of the order changes nothing', async () => {
    const { makeAdapter } = require('../payments/sdk/psp-adapter');
    const { makeFakePsp } = require('../payments/sdk/fake-adapter');
    const OID = 'tb_sdk_1'; const placedAt = Date.UTC(2026, 11, 9, 2, 30);   // 20:30 HN on the 8th: the HN day differs from the UTC day
    const order = { restaurant_id: 'tb_rest', payment_flow: 'sdk_auth_v1', status: 'pending_payment', payment_status: 'pending', payment_method: 'online', order_type: 'delivery',
      hub_lat: 14.1, hub_lng: -87.2, items: [{ name: 'tb_item', qty: 1, unit: 100 }], total_cents: 10000, subtotal_cents: 7000, tax_cents: 0, delivery_cents: 3000, created_at: placedAt };
    let t = placedAt + 1000;
    const db = makeHonestDb({ orders: { [OID]: order } }, { now: () => t });
    const deps = { db, psp: makeAdapter(makeFakePsp({}, {}).impl), clock: () => t, voidEligible: () => false, releaseResources: async () => {}, goLive: async () => ({ ok: true }) };
    await require('../payments/sdk/coordinator').placeOriginal(deps, { attempt_id: 'att_fixed_f00001', orderId: OID, token: 'T-tb', amount_cents: 10000 });
    assert.strictEqual(db.getAt(`payment_sdk/${OID}/ledger/created_at`), placedAt, 'premise: the REAL coordinator froze the order time in its record');
    const want = { day: '2026-12-08', at: placedAt, method: 'online' };
    assert.deepStrictEqual(SC.saleOf((await RB.readSources(db, OID)).alloc), want, '🔴 FREEZE-SDK: from the SDK record (the HN day, not the UTC day)');
    t += 1000; await dispatcherEdit(db, OID);
    assert.deepStrictEqual(SC.saleOf((await RB.readSources(db, OID)).alloc), want, '🔴 FREEZE-SDK: a dispatcher edit of the order never reaches the sale');
  });

  await cell('FREEZE-AMBIGUOUS: two DIFFERENT attempt snapshots and no active attempt ⇒ snapshotOf has none ⇒ sale null (never the order\'s fields)', async () => {
    const db = makeHonestDb({}, { now: () => 5 });
    const k = { n: 0 };
    await acquire(db, LA.snapshotOf(PENDING, APP), k);
    const a1 = Object.keys(db.getAt('payment_attempts'))[0];
    // a second claim row for the SAME order with a different snapshot (a superseded attempt), and the active pointer cleared
    db.setAt('payment_attempts/aid9', { ...db.getAt(`payment_attempts/${a1}`), ledger: { ...db.getAt(`payment_attempts/${a1}/ledger`), total_cents: 1 } });
    db.setAt('orders/tb_o1/active_attempt_id', null);
    assert.strictEqual((await RB.readSources(db, 'tb_o1')).alloc, null, 'premise: the snapshot is ambiguous');
    assert.strictEqual(SC.saleOf((await RB.readSources(db, 'tb_o1')).alloc), null, '🔴 FREEZE-AMBIGUOUS: no sale, never the order fields');
  });

  await cell('FREEZE-FALLBACK: the quarantined FALLBACK snapshot (no time, no method) and an unknown method ⇒ null / method null; a resolved time stays', async () => {
    assert.strictEqual(SC.saleOf(LA.FALLBACK), null, '🔴 FREEZE-FALLBACK');
    assert.strictEqual(SC.saleOf(null), null);
    assert.deepStrictEqual(SC.saleOf({ created_at: 1765213200000, payment_method: 'bitcoin' }), { day: day(1765213200000), at: 1765213200000, method: null });
    assert.deepStrictEqual(SC.saleOf({ created_at: { '.sv': 'timestamp' }, payment_method: 'cash' }), { day: null, at: null, method: 'cash' }, 'an unresolved sentinel is never a time');
  });

  console.log(`sale-freeze: OK (${n})`);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
