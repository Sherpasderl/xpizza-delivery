'use strict';
// Codex #192 P1 (#10, money, rule 17): a STALE sweep escalation must never reopen an order a resolver is already refunding. Codex's exact
// interleaving, through the REAL writers on the honest RTDB model (the pixelpay-hosted-unverified.test.js harness):
//   sweep A escalates an L3 order (no expiry, past the window) → a REAL verified paid callback records the payment → resolver A claims
//   resolving_refund, stamps side_effect_started and enters the provider void → INSIDE that void a DELAYED sweep B (holding the order it
//   read before any of this) runs the same escalation → resolver B tries to refund.
//   SXR-ONE-VOID  exactly ONE provider void; sweep B's escalation is a no-op (the order is not the pending order it judged)
//   SXR-STATE     the order ends refunded by resolver A; never back in manual_reconciliation
//   SXR-RECOVER   Codex #198 P2-2: same-pointer recovery vs the sweep, both orders of commit — no exit on a fresh attempt, no checkout on a discarded order
//   SXR-STALE-ACQUIRE  Codex #203 P1-1: a discard between acquisition's read and its transaction ⇒ nothing issued (install / recovery / rotation)
//   SXD-AFTER     PLAN r3 §3: after a D1 discard — the REAL hold sweep releases the points, no customer message, a late paid callback is auto-voided
// Run: node payments/sweep-exit-race.test.js
process.env.PIXELPAY_MODE = 'sandbox';
const assert = require('assert');
const { handleHostedCallback } = require('../pixelpay-hosted-webhook');
const { resolveManualReconciliationCore } = require('../resolve-manual');
const { buildMaterializeUpdates } = require('../materialize');
const { paymentHash } = require('../pixelpay');
const realClient = require('../pixelpay-client');
const { voidOrRefund } = require('../pixelpay-cancel');
const { paymentAlert } = require('../lib/payment-alert');
const { makeHonestDb: makeDb } = require('../_honest-rtdb-model');
const PP = require('../pixelpay'); const { resolvePixelPayConfig } = require('../pixelpay-config');
const SX = require('./sweep-exit');

const KEY = '1234567890', SECRET = '@s4ndb0x-abcd-1234-n1l4-p1x3l';
const OID = 'SXR1', AID = 'feedface00c0ffee', HOID = `${OID}-${AID}`;
const H = 3600000; const NOW = 1_800_000_000_000;

let voidCalls = []; let insideVoid = null; let HOID_NOW = HOID;   // the hosted order id the stub's void signature is checked against
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (!u.endsWith('/api/v2/transaction/void')) throw new Error(`unexpected fetch ${u}`);
  const cfg = resolvePixelPayConfig(); const body = JSON.parse(init.body);
  if (body.void_signature !== PP.voidSignature(cfg.merchant_email, HOID_NOW, cfg.secret)) throw new Error('provider stub: bad void signature');
  voidCalls.push(body);
  if (insideVoid) { const f = insideVoid; insideVoid = null; await f(); }   // the delayed sweep lands while resolver A is mid-void
  return new Response(JSON.stringify({ success: true, message: 'anulada' }), { status: 200 });
};

const ORDER = { order_id: OID, order_type: 'pickup', status: 'pending_payment', payment_status: 'pending', payment_method: 'online', total: 299, total_cents: 29900,
  customer_name: 'T', items_text: 'x', restaurant_id: 'x_pizza', active_attempt_id: AID, created_at: NOW - 3 * H };
const ATT = { order_id: OID, hosted_state: 'created', hosted_order_id: HOID, hosted_created_at: NOW - 3 * H, hosted_checkout_url: 'https://pay/x' };   // L3: no expiry
const cb = (uuid) => ({ order: HOID, status: 'paid', amount: 299, uuid, transaction_id: `TXN-${uuid}`, payment_hash: paymentHash(HOID, KEY, SECRET) });
const deps = (db) => ({ db, restaurant: { lat: 15.5, lng: -88, name: 'TB', phone: 'p' }, buildMaterializeUpdates, alert: (k, d) => paymentAlert(db, k, d), genToken: () => 'TOK', client: realClient, voidOrRefund });
const rdeps = (db) => ({ ...deps(db), sanitizeText: (s) => String(s), serverTimestamp: 0 });
const quiet = async (f) => { const w = console.warn, e = console.error, l = console.log; console.warn = () => {}; console.error = () => {}; console.log = () => {}; try { return await f(); } finally { console.warn = w; console.error = e; console.log = l; } };
const escalate = (db, order, now) => SX.parkForPerson(db, { orderId: OID, order, now, reason: 'sweep_unclassified' });   // L3 (an issued checkout, no expiry) ⇒ parked

(async () => {
  const db = makeDb({ orders: { [OID]: ORDER }, payment_attempts: { [AID]: ATT } });
  const staleOrder = JSON.parse(JSON.stringify(ORDER));   // what BOTH sweeps read at the top of their run
  await quiet(() => escalate(db, staleOrder, NOW));                                                   // sweep A
  assert.strictEqual(db.getAt(`orders/${OID}`).payment_status, 'manual_reconciliation', 'SXR premise: sweep A parks the order');
  const r = await quiet(() => handleHostedCallback(deps(db), cb('PAY-1'), NOW + 1000));            // the REAL verified paid callback
  assert.ok(r && r.outcome, 'SXR premise: the real callback ran');
  let rbResult = null; let sweepB = null;   // Codex #198 P2-3: resolver B's result kept OUTSIDE the stub (the stub nulls insideVoid before calling it)
  insideVoid = async () => {                                                                        // sweep B, delayed, with its stale read
    sweepB = await quiet(() => escalate(db, staleOrder, NOW + 3000));
    rbResult = await quiet(() => resolveManualReconciliationCore(rdeps(db), { orderId: OID, action: 'refund', actor: 'disp-B', note: '', now: NOW + 4000, claimId: 'claim-B' }));
  };
  const ra = await quiet(() => resolveManualReconciliationCore(rdeps(db), { orderId: OID, action: 'refund', actor: 'disp-A', note: '', now: NOW + 2000, claimId: 'claim-A' }));
  assert.ok(ra && typeof ra.status === 'number', 'SXR premise: resolver A ran');
  assert.strictEqual(voidCalls.length, 1, `🔴 SXR-ONE-VOID: exactly one provider void (got ${voidCalls.length})`);
  assert.strictEqual(sweepB, false, '🔴 SXR-ONE-VOID: the delayed sweep\'s escalation is a no-op (returns false)');
  assert.ok(rbResult && rbResult.status !== 200 && !(rbResult.body && rbResult.body.ok), `🔴 SXR-ONE-VOID: resolver B is REJECTED (got ${JSON.stringify(rbResult)})`);
  assert.strictEqual(ra.body && ra.body.outcome, 'refunded', `SXR: resolver A completes its refund (${JSON.stringify(ra.body).slice(0, 160)})`);
  console.log('  ✓ 1 SXR-ONE-VOID: a delayed sweep escalation inside resolver A\'s void is a no-op — resolver B cannot claim — ONE provider void');
  const o = db.getAt(`orders/${OID}`);
  assert.notStrictEqual(o.payment_status, 'manual_reconciliation', `🔴 SXR-STATE: the refunded order was reopened to manual_reconciliation (${o.payment_status})`);
  console.log(`  ✓ 2 SXR-STATE: the order ends ${o.payment_status} — never reopened by the stale sweep`);
  // ── SXR-RECOVER (Codex #198 P2-2): same-pointer RECOVERY races the sweep — whichever commits first wins, with no window ──
  {
    const { acquireHostedAttempt } = require('../pixelpay-hosted-charge');
    const RID2 = 'SXR2', P2 = 'feedface00c0ff02';
    const aged = { ...ORDER, order_id: RID2, active_attempt_id: P2, payment_fingerprint: 'fp' };   // L1: a pointer whose record is missing
    const pending = { ...aged, active_attempt_id: undefined };
    // (a) the sweep read it, THEN the customer's real acquisition recovers the pointer, THEN the sweep's escalation lands
    const db2 = makeDb({ orders: { [RID2]: aged } });
    const stale = JSON.parse(JSON.stringify(aged));
    const acq = await quiet(() => acquireHostedAttempt(db2, RID2, pending, 'fp', NOW, [], () => 'feedface00c0ff99', () => 'TOK'));
    assert.strictEqual(acq.outcome, 'claimed', `SXR-RECOVER premise: the real acquisition recovers the pointer (${JSON.stringify(acq)})`);
    const late = await quiet(() => SX.exitPastWindow(db2, { orderId: RID2, order: stale, now: NOW + 1000, reason: 'sweep_unclassified' }));
    assert.strictEqual(late, 'noop', '🔴 SXR-RECOVER: a sweep that judged the order BEFORE the recovery never discards or parks it');
    assert.deepStrictEqual([db2.getAt(`orders/${RID2}/payment_status`), db2.getAt(`payment_attempts/${P2}/hosted_state`)], ['pending', 'creating'], '🔴 SXR-RECOVER: the fresh checkout stays live');
    // (b) the sweep's escalation lands FIRST, then the customer retries: acquisition answers closed, no fresh checkout on a parked order
    const db3 = makeDb({ orders: { [RID2]: aged } });
    const first = await quiet(() => SX.exitPastWindow(db3, { orderId: RID2, order: JSON.parse(JSON.stringify(aged)), now: NOW + 1000, reason: 'sweep_unclassified' }));
    assert.strictEqual(first, 'discarded', 'SXR-RECOVER premise: the never-issued order (pointer, no record, no attempts) is discarded first');
    const acq3 = await quiet(() => acquireHostedAttempt(db3, RID2, pending, 'fp', NOW + 2000, [], () => 'feedface00c0ff98', () => 'TOK'));
    assert.deepStrictEqual([acq3.outcome, db3.getAt(`payment_attempts/${P2}`)], ['closed', null], `🔴 SXR-RECOVER: a discarded order issues no fresh checkout (${JSON.stringify(acq3)})`);
    // (c) the sweep PARKS (a network failure in the history: not provably unpaid), then the customer retries: acquisition answers closed
    const db5 = makeDb({ orders: { [RID2]: aged }, payment_attempts: { feedface00c0ff04: { order_id: RID2, hosted_state: 'failed_create', failed_create_reason: 'network', hosted_order_id: `${RID2}-feedface00c0ff04`, hosted_created_at: NOW - 3 * H } } });
    const parked = await quiet(() => SX.exitPastWindow(db5, { orderId: RID2, order: JSON.parse(JSON.stringify(aged)), now: NOW + 1000, reason: 'sweep_unclassified' }));
    assert.deepStrictEqual([parked, db5.getAt(`orders/${RID2}/payment_status`)], ['parked', 'manual_reconciliation'], 'SXR-RECOVER premise: not provably unpaid ⇒ parked');
    const acq5 = await quiet(() => acquireHostedAttempt(db5, RID2, pending, 'fp', NOW + 2000, [], () => 'feedface00c0ff97', () => 'TOK'));
    assert.deepStrictEqual([acq5.outcome, db5.getAt(`payment_attempts/${P2}`)], ['closed', null], `🔴 SXR-RECOVER: a PARKED order issues no fresh checkout (${JSON.stringify(acq5)})`);
    console.log('  ✓ 3 SXR-RECOVER: same-pointer recovery vs the sweep — recovery first ⇒ the stale exit no-ops; the discard first, or a park first ⇒ acquisition answers closed');
  }
  // ── SXR-STALE-ACQUIRE (Codex #203 P1-1): acquisition READ the order pending, the sweep DISCARDS it, THEN acquisition's transaction runs ⇒
  // nothing is issued — no pointer write, no attempt claim, no gateway call — for install, recovery and rotation alike ──
  {
    const { acquireHostedAttempt } = require('../pixelpay-hosted-charge');
    const RID4 = 'SXA4', OLDA = 'feedface00c0ff05';
    const REJ4 = { order_id: RID4, hosted_state: 'failed_create', failed_create_reason: 'quote_gate_refused', hosted_order_id: `${RID4}-${OLDA}`, hosted_created_at: NOW - 3 * H };
    for (const [label, ord, atts] of [
      ['install (no pointer)', { ...ORDER, order_id: RID4, active_attempt_id: undefined, payment_fingerprint: 'fp' }, {}],
      ['recovery (pointer, no record)', { ...ORDER, order_id: RID4, active_attempt_id: OLDA, payment_fingerprint: 'fp' }, {}],
      ['rotation (a gate-refused failed_create)', { ...ORDER, order_id: RID4, active_attempt_id: OLDA, payment_fingerprint: 'fp' }, { [OLDA]: REJ4 }],
    ]) {
      const dbx = makeDb({ orders: { [RID4]: ord }, payment_attempts: atts });
      const stale = JSON.parse(JSON.stringify(ord));
      const realRef = dbx.ref.bind(dbx); let fired = false;
      dbx.ref = (p) => { const r = realRef(p); if (p === `orders/${RID4}` && !fired) { const tx = r.transaction.bind(r); r.transaction = async (fn) => { fired = true; const d = await quiet(() => SX.exitPastWindow(dbx, { orderId: RID4, order: stale, now: NOW, reason: 'sweep_unclassified' })); assert.strictEqual(d, 'discarded', `SXR-STALE-ACQUIRE premise (${label}): the sweep discards between acquisition's read and its transaction`); return tx(fn); }; } return r; };
      const a = await quiet(() => acquireHostedAttempt(dbx, RID4, { ...ord, active_attempt_id: undefined }, 'fp', NOW + 1000, [], () => 'feedface00c0ff96', () => 'TOK'));
      assert.ok(fired, `SXR-STALE-ACQUIRE premise (${label}): the interleaving ran`);
      const o = dbx.getAt(`orders/${RID4}`);
      assert.deepStrictEqual([a.outcome, o.status, o.payment_status, o.active_attempt_id || null, dbx.getAt('payment_attempts/feedface00c0ff96')],
        ['closed', 'cancelled', 'abandoned', ord.active_attempt_id || null, null], `🔴 SXR-STALE-ACQUIRE (${label}): a discarded order issues NOTHING (${JSON.stringify(a)})`);
    }
    console.log('  ✓ 4 SXR-STALE-ACQUIRE: a discard landing between acquisition\'s read and its transaction ⇒ closed, no pointer write, no claim (install / recovery / rotation)');
  }
  // ── SXD-AFTER (PLAN r3 §3): after a D1 discard — a late paid callback is auto-voided + alerted; the hold goes through the existing safe
  // path; the customer is never messaged ──
  {
    const { sweepStaleReservations, reserveRedemption } = require('../rewards-reserve');
    const { REDEMPTION_CONFIG_VERSION } = require('../rewards-redeem-config');
    const { suppressCancelledNotification } = require('../cancel-notify');
    const RID3 = 'SXD3', A3 = 'feedface00c0ff03', H3 = `${RID3}-${A3}`;
    const canonical = { restaurant_id: 'x_pizza', model: 'add_free', type: 'free_pizza_choice', config_version: REDEMPTION_CONFIG_VERSION, cost: 8, discount_cents: 0, free_item_key: 'Margherita' };
    const o3 = { ...ORDER, order_id: RID3, active_attempt_id: A3, customer_uid: 'u_sxd', redemption: canonical };
    const db4 = makeDb({ orders: { [RID3]: o3 }, user_rewards: { u_sxd: { x_pizza: { balance: 100, reserved: 0 } } },
      payment_attempts: { [A3]: { order_id: RID3, hosted_state: 'failed_create', failed_create_reason: 'quote_gate_refused', hosted_order_id: H3, hosted_created_at: NOW - 3 * H } } });
    const rr = await quiet(() => reserveRedemption(db4, { uid: 'u_sxd', rid: 'x_pizza', orderId: RID3, cost: 8, canonical, orderFingerprint: 'fp', configVersion: REDEMPTION_CONFIG_VERSION, now: NOW - 3 * H, hostedExpiresAt: NOW - 2 * H }));
    assert.ok(rr && rr.ok, `SXD premise: the REAL writer reserved the points (${JSON.stringify(rr)})`);
    const d = await quiet(() => SX.exitPastWindow(db4, { orderId: RID3, order: o3, now: NOW, reason: 'sweep_unclassified' }));
    assert.strictEqual(d, 'discarded', 'SXD premise: the never-issued order is discarded');
    const sw = await quiet(() => sweepStaleReservations(db4, { now: NOW + 1000 }));
    assert.strictEqual(db4.getAt(`user_rewards/u_sxd/x_pizza/reservations/${RID3}/state`), 'released', `🔴 SXD-HOLD: the REAL sweepStaleReservations releases the hold of a discarded order (${JSON.stringify(sw)})`);
    assert.strictEqual(suppressCancelledNotification(db4.getAt(`orders/${RID3}`)), true, '🔴 SXD-QUIET: cancel-notify suppresses any customer message for the discarded order');
    voidCalls = []; HOID_NOW = H3;
    const cbr = await quiet(() => handleHostedCallback(deps(db4), { order: H3, status: 'paid', amount: 299, uuid: 'PAY-LATE', transaction_id: 'TXN-LATE', payment_hash: paymentHash(H3, KEY, SECRET) }, NOW + 2000));
    assert.strictEqual(voidCalls.length, 1, `🔴 SXD-LATE: a late paid callback on a discarded order is auto-voided (${JSON.stringify(cbr)})`);
    assert.strictEqual(db4.getAt(`orders/${RID3}/status`), 'cancelled', 'SXD-LATE: the order is never revived');
    console.log('  ✓ 5 SXD-AFTER: after a D1 discard the REAL hold sweep releases the points, no customer message, a late paid callback is auto-voided');
  }
  console.log('sweep-exit-race: OK (5)');
})().catch((e) => { console.error(e); process.exit(1); });
