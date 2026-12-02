'use strict';
// PLAN-5f-pending-sweep r0 R2 — the REAL sweepStalePending on the emulator. The parked state is written by the REAL sweep itself (a hosted
// checkout past expiry + the 15-min grace ⇒ manual_reconciliation, index.js stale-hosted flag); the next sweeps raise the aging alert
// through the REAL paymentAlert (dispatcher_alerts, type payment_manual_queue_aging):
//   PS-AGED:  an order ≥ 48 h old, parked ⇒ the next sweep alerts ONCE; a third sweep the same day adds none; the order is never changed
//             by the aging step (only the flag sweep wrote it)
//   PS-YOUNG: parked but under 48 h ⇒ no aging alert
//   R3-DISCARD / R3-PARK / R3-WINDOW / R3-ONCE / R3-HOLD: PLAN r3 — provably never issued ⇒ discarded; the rest ⇒ parked; inside the window untouched;
//            the discarded order's hold released by the existing safe path
// Run: npm run test:pending-sweep
require('./_emulator-required')('database');
const assert = require('assert');
process.env.PIXELPAY_MODE = 'sandbox';
process.env.MAKE_SECRET = process.env.MAKE_SECRET || 'ps-make-secret';
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
const app = require('../index.js');
const { getDatabase } = require('firebase-admin/database');
const db = getDatabase();

let n = 0; let FINISHED = false;
const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('pending-sweep(emulator): FAILED — exited without completing'); process.exitCode = 1; } });
const H = 3600000;
async function hosted(oid, ageMs) {
  const now = Date.now();
  await db.ref(`orders/${oid}`).set({ order_id: oid, order_type: 'pickup', payment_method: 'online', payment_status: 'pending', status: 'pending_payment',
    total: 299, total_cents: 29900, customer_name: 'Ps', items_text: 'x', restaurant_id: 'x_pizza', active_attempt_id: `A_${oid}`, created_at: now - ageMs });
  await db.ref(`payment_attempts/A_${oid}`).set({ order_id: oid, status: 'active', hosted_state: 'created', hosted_expires_at: now - 16 * 60000, created_at: now - ageMs });
}
const order = async (oid) => (await db.ref(`orders/${oid}`).once('value')).val();
const aging = async (oid) => Object.values((await db.ref('dispatcher_alerts').once('value')).val() || {}).filter((a) => a && a.type === 'payment_manual_queue_aging' && a.detail && a.detail.orderId === oid);

(async () => {
  const url = db.ref().toString();
  assert.match(url, /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\//, `🔴 refusing to wipe: ${url}`);
  await db.ref().remove();
  await hosted('PS_OLD', 49 * H); await hosted('PS_NEW', 47 * H);

  await app.sweepStalePending.run({});
  const flagged = await order('PS_OLD');
  assert.deepStrictEqual([flagged.status, flagged.payment_status, (await order('PS_NEW')).payment_status], ['pending_payment', 'manual_reconciliation', 'manual_reconciliation'], 'premise: the REAL sweep parked both for a person');
  assert.strictEqual((await aging('PS_OLD')).length, 0, 'premise: the flagging sweep itself raises no aging alert');

  await app.sweepStalePending.run({});
  const a = await aging('PS_OLD');
  assert.strictEqual(a.length, 1, `🔴 PS-AGED: the next sweep alerts once (${JSON.stringify(a)})`);
  assert.deepStrictEqual([a[0].detail.payment_status, a[0].detail.age_hours], ['manual_reconciliation', 49], 'PS-AGED: the alert detail');
  await app.sweepStalePending.run({});
  assert.strictEqual((await aging('PS_OLD')).length, 1, '🔴 PS-AGED: a third sweep the same HN day adds none');
  assert.deepStrictEqual(await order('PS_OLD'), flagged, 'PS-AGED: the aging step never changes the order');
  ok('PS-AGED: the REAL sweep parks it; the next sweep raises ONE payment_manual_queue_aging alert per HN day; the order is untouched');

  assert.strictEqual((await aging('PS_NEW')).length, 0, '🔴 PS-YOUNG: under 48 h ⇒ no aging alert');
  ok('PS-YOUNG: parked under 48 h ⇒ no aging alert');

  // ── PLAN r3 (owner 11-19): past the window the REAL sweep DISCARDS what is provably never issued (D1) and PARKS the rest ──
  {
    const now = Date.now(); const OLD = now - 3 * H; const FRESH = now - 20 * 60000;
    const base = (oid, created, extra = {}) => ({ order_id: oid, order_type: 'pickup', payment_method: 'online', payment_status: 'pending', status: 'pending_payment',
      total: 299, total_cents: 29900, customer_name: 'Ps', items_text: 'x', restaurant_id: 'x_pizza', created_at: created, ...extra });
    const REJ = (oid) => ({ order_id: oid, hosted_state: 'failed_create', failed_create_reason: 'quote_gate_refused', hosted_order_id: `${oid}-x`, hosted_created_at: OLD });   // our gate refused: PixelPay never called
    const alertsOf = async (oid) => Object.values((await db.ref('dispatcher_alerts').once('value')).val() || {}).filter((x) => x && x.detail && x.detail.orderId === oid);
    // D1 shapes (PixelPay NEVER called): a pointer to a missing record (no attempts at all); no pointer at all; a gate-refused failed_create
    await db.ref('orders/D1_PTR').set(base('D1_PTR', OLD, { active_attempt_id: 'A_MISSING' }));
    await db.ref('orders/D1_NOPTR').set(base('D1_NOPTR', OLD));
    await db.ref('orders/D1_GATE').set(base('D1_GATE', OLD, { active_attempt_id: 'A_D1_GATE' }));
    await db.ref('payment_attempts/A_D1_GATE').set(REJ('D1_GATE'));
    // D1 + a REAL reward reservation (the checkout's own writer): released afterwards by the existing safe path
    { const { reserveRedemption } = require('../rewards-reserve'); const { REDEMPTION_CONFIG_VERSION } = require('../rewards-redeem-config');
      const canonical = { restaurant_id: 'x_pizza', model: 'add_free', type: 'free_pizza_choice', config_version: REDEMPTION_CONFIG_VERSION, cost: 8, discount_cents: 0, free_item_key: 'Margherita' };
      await db.ref('user_rewards/u_d1rw/x_pizza').set({ balance: 100, reserved: 0 });
      const rr = await reserveRedemption(db, { uid: 'u_d1rw', rid: 'x_pizza', orderId: 'D1_RW', cost: 8, canonical, orderFingerprint: 'fp-d1rw', configVersion: REDEMPTION_CONFIG_VERSION, now: OLD, hostedExpiresAt: OLD + 45 * 60000 });
      assert.ok(rr && rr.ok, `premise: the real writer reserved the reward (${JSON.stringify(rr)})`);
      await db.ref('orders/D1_RW').set(base('D1_RW', OLD, { active_attempt_id: 'A_D1_RW', customer_uid: 'u_d1rw', redemption: canonical }));
      await db.ref('payment_attempts/A_D1_RW').set(REJ('D1_RW')); }
    // PARK shapes: L3 a created attempt with no expiry; L4 a network failed_create (PixelPay may have created it); a rotation history with ONE issued attempt
    await db.ref('orders/P_L3').set(base('P_L3', OLD, { active_attempt_id: 'A_P_L3' }));
    await db.ref('payment_attempts/A_P_L3').set({ order_id: 'P_L3', hosted_state: 'created', hosted_created_at: OLD });
    await db.ref('orders/P_NET').set(base('P_NET', OLD, { active_attempt_id: 'A_P_NET' }));
    await db.ref('payment_attempts/A_P_NET').set({ ...REJ('P_NET'), failed_create_reason: 'network' });
    await db.ref('orders/P_ROT').set(base('P_ROT', OLD, { active_attempt_id: 'A_P_ROT2' }));
    await db.ref('payment_attempts/A_P_ROT1').set({ order_id: 'P_ROT', hosted_state: 'expired', hosted_checkout_url: 'https://pay/old', hosted_order_id: 'P_ROT-1', hosted_created_at: OLD });
    await db.ref('payment_attempts/A_P_ROT2').set(REJ('P_ROT'));
    // a CLEAN gateway rejection (PixelPay was called and said no, success:false, no URL — the 7 orphans' shape) parks: it reached PixelPay
    await db.ref('orders/P_GW').set(base('P_GW', OLD, { active_attempt_id: 'A_P_GW' }));
    await db.ref('payment_attempts/A_P_GW').set({ order_id: 'P_GW', hosted_state: 'failed_create', failed_create_reason: '{"code":"rejected"}', create_evidence: { success: false, url_present: false, http: 422 }, hosted_order_id: 'P_GW-x', hosted_created_at: OLD });
    // a HISTORICAL error-only rejection (no stored evidence — Codex #203 P1-2) parks, never discarded
    await db.ref('orders/P_HIST').set(base('P_HIST', OLD, { active_attempt_id: 'A_P_HIST' }));
    await db.ref('payment_attempts/A_P_HIST').set({ order_id: 'P_HIST', hosted_state: 'failed_create', failed_create_reason: '{"code":"rejected"}', hosted_order_id: 'P_HIST-x', hosted_created_at: OLD });
    // inside the window: a D1 shape 20 minutes old
    await db.ref('orders/D1_IN').set(base('D1_IN', FRESH, { active_attempt_id: 'A_D1_IN' }));
    await db.ref('payment_attempts/A_D1_IN').set({ ...REJ('D1_IN'), hosted_created_at: FRESH });

    await app.sweepStalePending.run({});
    for (const oid of ['D1_PTR', 'D1_NOPTR', 'D1_GATE', 'D1_RW']) {
      const o = await order(oid);
      assert.deepStrictEqual([o.status, o.payment_status, o.abandoned_by], ['cancelled', 'abandoned', 'sweep_never_issued'], `🔴 R3-DISCARD ${oid}: provably never issued ⇒ discarded as «Descartar»`);
    }
    assert.strictEqual((await db.ref('payment_attempts/A_MISSING').once('value')).val(), null, 'R3-DISCARD: no partial attempt record is created');
    assert.deepStrictEqual((await db.ref('payment_attempts/A_D1_GATE').once('value')).val(), REJ('D1_GATE'), 'R3-DISCARD: the attempt history is untouched');
    ok('R3-DISCARD: PixelPay never called — pointer-without-record / no pointer / gate-refused (+ a redeemed one) past the window ⇒ cancelled / abandoned by the REAL sweep');
    for (const oid of ['P_L3', 'P_NET', 'P_ROT', 'P_HIST', 'P_GW']) {
      const o = await order(oid);
      assert.deepStrictEqual([o.status, o.payment_status, o.sweep_park && o.sweep_park.reason], ['pending_payment', 'manual_reconciliation', 'sweep_unclassified'], `🔴 R3-PARK ${oid}: not provably unpaid ⇒ parked for a person, never discarded`);
      assert.strictEqual((await alertsOf(oid)).length, 0, `R3-PARK ${oid}: the park writes no alert (the panel + the daily re-raise surface it)`);
    }
    ok('R3-PARK: no-expiry created / network failure / a history with an issued attempt / a historical error-only or a CLEAN gateway rejection ⇒ parked, no alert');
    const inw = await order('D1_IN');
    assert.deepStrictEqual([inw.status, inw.payment_status], ['pending_payment', 'pending'], '🔴 R3-WINDOW: inside the window the order is untouched');
    ok('R3-WINDOW: the same D1 shape inside the hosted window is left alone');
    await app.sweepStalePending.run({});
    assert.strictEqual((await order('P_NET')).payment_status, 'manual_reconciliation', 'R3-ONCE: a parked order stays parked (closed to automation)');
    ok('R3-ONCE: the next sweep changes nothing');
    // the hold of the discarded redeemed order: released by the EXISTING safe path (reconcilePayments → sweepStaleReservations)
    await app.reconcilePayments.run({});
    const w = (await db.ref('user_rewards/u_d1rw/x_pizza').once('value')).val();
    assert.deepStrictEqual([w.reservations.D1_RW.state, w.balance], ['released', 100], '🔴 R3-HOLD: the discarded order\'s hold is released by the existing safe path, balance untouched');
    ok('R3-HOLD: the REAL reconcilePayments (sweepStaleReservations) releases the discarded order\'s reserved points');
  }

  FINISHED = true;
  console.log(`pending-sweep(emulator): OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
