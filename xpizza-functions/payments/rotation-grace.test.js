'use strict';
// PLAN-5f-pending-sweep r1 §3 B3 (owner Q-B3 escalate-and-continue, DECISIONS 4871; r2 delta D4, B1 dropped 11-19). An expired 'created'
// attempt (an ISSUED checkout URL) is rotated only past hosted_expires_at + 15 min — PixelPay's callback-retry grace — so a paid
// callback still in flight is never overtaken by a fresh checkout. Inside the grace the caller hears in_progress (like 'creating').
// A rotation raises ONE dispatcher alert carrying the rotated attempt's PixelPay reference, so a person can check PixelPay for a lost
// paid callback; the old attempt record stays (payment_attempts is never pruned; the order_id query is its history). The customer is
// never blocked.
//   RG-GRACE      expired 10 min ago (inside the grace) → in_progress, no new attempt, no alert
//   RG-ROTATE     expired 16 min ago → a fresh claimed attempt; the old record untouched; EXACTLY ONE alert
//                 payment_expired_attempt_rotated { orderId, rotated_attempt_id, hosted_order_id }
//   RG-REFUSED    past the grace but the fresh issuance is refused (a blocked cart) → no alert (the alert follows the committed rotation)
//   RG-UNISSUED   a failed_create attempt (never issued) rotates with no alert
//   RG-LIVE       an unexpired created checkout is reused, unchanged
//   RG-NO-EXPIRY  Codex #192 P2-3: an issued created checkout with no known expiry → in_progress, never rotated
//   RG-CREATED-NO-URL  an expired created attempt that never handed out a URL rotates with no alert (the issued test is the URL)
//   RG-FRESH-POINTER  Codex #192 P2-2: mid-rotation the sweep's L1 window counts from the pointer time (active_attempt_at)
//   RG-H0         advisor 11-19 (KIND-TABLE ruling 1): the rotation alert is best-effort — with its push FAILING, a late paid callback on
//                 the rotated checkout is still found durably by H0 (classify ⇒ paid_superseded; recordEvidence writes the evidence)
// Run: node payments/rotation-grace.test.js
const assert = require('assert');
const { acquireHostedAttempt } = require('../pixelpay-hosted-charge');
const { withPath } = require('../test/_ref-path');   // the SDK's path API on fake refs (main's gated reads derive the ref's path; asm15 rebase)

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const M = 60000; const NOW = 1_000_000_000;

function makeDb(initial = {}) {
  const root = JSON.parse(JSON.stringify(initial));
  const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
  const getAt = (p) => { if (!p) return root; let x = root; for (const k of p.split('/')) { if (x == null) return null; x = x[k]; } return x === undefined ? null : x; };
  const setAt = (p, val) => { const a = p.split('/'); let x = root; for (let i = 0; i < a.length - 1; i++) { if (x[a[i]] == null || typeof x[a[i]] !== 'object') x[a[i]] = {}; x = x[a[i]]; } x[a[a.length - 1]] = val; };
  let pushId = 0;
  const ref = (p = '') => (withPath({
    async once() { return { val: () => clone(getAt(p)) }; },
    async transaction(fn) { fn(null); const cur = clone(getAt(p)); const nx = fn(cur); if (nx === undefined) return { committed: false, snapshot: { val: () => cur } }; setAt(p, clone(nx)); return { committed: true, snapshot: { val: () => clone(getAt(p)) } }; },
    async update(patch) { if (!p) { for (const [k, v] of Object.entries(patch)) setAt(k, clone(v)); return; } setAt(p, Object.assign({}, getAt(p) || {}, clone(patch))); },
    async push(v) { if (failPush.on && p === 'dispatcher_alerts') throw new Error('push down'); setAt(`${p}/k${++pushId}`, clone(v)); },
    async set(v) { setAt(p, clone(v)); },
    async remove() { setAt(p, null); },
    child: (c) => ref(p ? `${p}/${c}` : c),
    key: p.split('/').pop(),
  }, p));
  const failPush = { on: false };
  return { ref, getAt, failPush };
}
const ORDER = { order_id: 'O1', status: 'pending_payment', payment_status: 'pending', payment_method: 'online', total: 299, total_cents: 29900, active_attempt_id: 'AT1', payment_fingerprint: 'fp', created_at: NOW - 2 * 3600000 };
const ATT = (o) => ({ order_id: 'O1', hosted_state: 'created', hosted_order_id: 'O1-AT1', hosted_checkout_url: 'https://pay/AT1', hosted_created_at: NOW - 61 * M, hosted_expires_at: NOW - 16 * M, ...o });
const alerts = (db) => Object.values(db.getAt('dispatcher_alerts') || {}).filter((a) => a && a.type === 'payment_expired_attempt_rotated');
const seq = (...ids) => { let i = 0; return () => ids[i++]; };
const quiet = async (f) => { const w = console.warn; console.warn = () => {}; try { return await f(); } finally { console.warn = w; } };
const acquire = (db, cartBlocked = []) => quiet(() => acquireHostedAttempt(db, 'O1', { ...ORDER, active_attempt_id: undefined }, 'fp', NOW, cartBlocked, seq('AT2', 'AT3'), () => 'TOK'));

(async () => {
  {
    const db = makeDb({ orders: { O1: ORDER }, payment_attempts: { AT1: ATT({ hosted_expires_at: NOW - 10 * M }) } });
    const r = await acquire(db);
    assert.deepStrictEqual([r.outcome, r.attempt_id], ['in_progress', 'AT1'], '🔴 RG-GRACE: inside the 15-min callback grace the expired checkout is not rotated');
    assert.strictEqual(db.getAt('orders/O1/active_attempt_id'), 'AT1', 'RG-GRACE: no new attempt');
    assert.strictEqual(alerts(db).length, 0, 'RG-GRACE: no alert');
    ok('RG-GRACE: expired 10 min ago → in_progress, no new attempt, no alert');
  }
  {
    const db = makeDb({ orders: { O1: ORDER }, payment_attempts: { AT1: ATT() } });
    const r = await acquire(db);
    assert.deepStrictEqual([r.outcome, r.attempt_id], ['claimed', 'AT2'], 'RG-ROTATE premise: past the grace a fresh attempt is claimed');
    assert.deepStrictEqual(db.getAt('payment_attempts/AT1'), ATT(), 'RG-ROTATE: the rotated attempt record is kept untouched');
    const a = alerts(db);
    assert.strictEqual(a.length, 1, '🔴 RG-ROTATE: exactly one alert per rotation');
    assert.deepStrictEqual(a[0].detail, { orderId: 'O1', rotated_attempt_id: 'AT1', hosted_order_id: 'O1-AT1' }, '🔴 RG-ROTATE: the alert carries the rotated attempt\'s PixelPay reference');
    ok('RG-ROTATE: expired 16 min ago → fresh attempt, old record kept, ONE alert { orderId, rotated_attempt_id, hosted_order_id }');
  }
  {
    const db = makeDb({ orders: { O1: ORDER }, payment_attempts: { AT1: ATT() } });
    const r = await acquire(db, ['Margherita']);
    assert.notStrictEqual(r.outcome, 'claimed', 'RG-REFUSED premise: a blocked cart is refused before the CAS');
    assert.strictEqual(alerts(db).length, 0, '🔴 RG-REFUSED: a refused rotation raises no alert');
    ok('RG-REFUSED: a refused fresh issuance raises no alert (the alert follows the committed rotation)');
  }
  {
    const db = makeDb({ orders: { O1: ORDER }, payment_attempts: { AT1: { order_id: 'O1', hosted_state: 'failed_create', hosted_order_id: 'O1-AT1', hosted_created_at: NOW - 61 * M } } });
    const r = await acquire(db);
    assert.strictEqual(r.outcome, 'claimed', 'RG-UNISSUED premise: a never-issued attempt rotates');
    assert.strictEqual(alerts(db).length, 0, '🔴 RG-UNISSUED: a never-issued attempt rotates with no alert');
    ok('RG-UNISSUED: a failed_create (never issued) attempt rotates without an alert');
  }
  {
    const db = makeDb({ orders: { O1: ORDER }, payment_attempts: { AT1: ATT({ hosted_expires_at: NOW + 20 * M }) } });
    const r = await acquire(db);
    assert.strictEqual(r.outcome, 'reuse', 'RG-LIVE: an unexpired checkout is reused');
    assert.strictEqual(alerts(db).length, 0, 'RG-LIVE: no alert');
    ok('RG-LIVE: an unexpired created checkout is reused, unchanged');
  }
  {
    // RG-H0 through the REAL writers (Codex #192 P2-5): the honest RTDB model, the real acquire, the real paid-callback writer, real H0
    const H0 = require('../superseded-capture');
    const { handleHostedCallback } = require('../pixelpay-hosted-webhook');
    const { buildMaterializeUpdates } = require('../materialize');
    const { paymentHash } = require('../pixelpay');
    const { voidOrRefund } = require('../pixelpay-cancel');
    const { paymentAlert } = require('../lib/payment-alert');
    const { makeHonestDb } = require('../_honest-rtdb-model');
    process.env.PIXELPAY_MODE = 'sandbox';
    const OID = 'RGH0', OLD = 'c0ffee00c0ffee01', NEW = 'c0ffee00c0ffee02', HOID = `${OID}-${OLD}`;   // the real callback parses `${orderId}-${16 hex}`
    const db = makeHonestDb({ orders: { [OID]: { ...ORDER, order_id: OID, active_attempt_id: OLD } }, payment_attempts: { [OLD]: ATT({ order_id: OID, hosted_order_id: HOID }) } });
    const realRef = db.ref.bind(db); let failPush = true;
    db.ref = (p) => { const r = realRef(p); if (p === 'dispatcher_alerts' && failPush) r.push = async () => { throw Object.assign(new Error('down'), { code: 'UNAVAILABLE' }); }; return r; };
    const r = await quiet(() => acquireHostedAttempt(db, OID, { ...ORDER, order_id: OID, active_attempt_id: undefined }, 'fp', NOW, [], seq(NEW), () => 'TOK'));
    assert.strictEqual(r.outcome, 'claimed', 'RG-H0 premise: the rotation commits even when the alert push fails');
    failPush = false;
    const deps = { db, restaurant: { lat: 15.5, lng: -88, name: 'TB', phone: 'p' }, buildMaterializeUpdates, alert: (k, d) => paymentAlert(db, k, d), genToken: () => 'TOK', client: require('../pixelpay-client'), voidOrRefund };
    const cbk = await quiet(() => handleHostedCallback(deps, { order: HOID, status: 'paid', amount: 299, uuid: 'U-LATE', transaction_id: 'TXN-U-LATE', payment_hash: paymentHash(HOID, '1234567890', '@s4ndb0x-abcd-1234-n1l4-p1x3l') }, NOW + M));
    assert.ok(cbk && cbk.outcome, `RG-H0 premise: the REAL paid callback ran on the rotated checkout (${JSON.stringify(cbk)})`);
    const order = db.getAt(`orders/${OID}`); const att = db.getAt(`payment_attempts/${OLD}`);
    assert.strictEqual(H0.classify(OID, order, OLD, att, null), 'paid_superseded', `🔴 RG-H0: the late paid callback on the rotated checkout is classified paid_superseded (callback ${cbk.outcome})`);
    await quiet(() => H0.recordEvidence(db, { orderId: OID, attemptId: OLD, now: NOW + 2 * M, clock: () => NOW + 2 * M }));
    assert.ok(JSON.stringify(db.getAt(`orders/${OID}`) || {}).includes('paid_superseded') || JSON.stringify(db.getAt('dispatcher_alerts') || {}).includes('paid_superseded'), '🔴 RG-H0: H0 records the paid_superseded evidence durably');
    ok(`RG-H0: with the rotation alert lost, the REAL paid callback on the rotated checkout (${cbk.outcome}) is found durably by H0 (paid_superseded)`);
  }
  {
    const db = makeDb({ orders: { O1: ORDER }, payment_attempts: { AT1: ATT({ hosted_expires_at: undefined, hosted_created_at: NOW - M }) } });
    const r = await acquire(db);
    assert.deepStrictEqual([r.outcome, r.attempt_id], ['in_progress', 'AT1'], '🔴 RG-NO-EXPIRY: an issued checkout with no known expiry is never rotated (Codex #192 P2-3)');
    assert.strictEqual(alerts(db).length, 0, 'RG-NO-EXPIRY: no alert');
    ok('RG-NO-EXPIRY: an issued created checkout with no expiry → in_progress (B2 L3 parks it for a person after the window)');
  }
  {
    const db = makeDb({ orders: { O1: ORDER }, payment_attempts: { AT1: ATT({ hosted_checkout_url: undefined }) } });
    const r = await acquire(db);
    assert.strictEqual(r.outcome, 'claimed', 'RG-CREATED-NO-URL premise: an expired created attempt that never handed out a URL rotates');
    assert.strictEqual(alerts(db).length, 0, '🔴 RG-CREATED-NO-URL: a created attempt with no URL was never issued — no alert');
    ok('RG-CREATED-NO-URL: an expired created attempt that never handed out a URL rotates without an alert');
  }
  {
    const SX = require('./sweep-exit');
    const db = makeDb({ orders: { O1: ORDER }, payment_attempts: { AT1: ATT() } });
    let seen = null;   // the sweep's L1 judgment taken INSIDE the rotation (pointer set, the new record not yet written)
    const push0 = db.ref('dispatcher_alerts').push;
    const realRef = db.ref; db.ref = (p) => { const r = realRef(p); if (p === 'dispatcher_alerts') r.push = async (v) => { seen = { o: db.getAt('orders/O1'), rec: db.getAt(`payment_attempts/${db.getAt('orders/O1/active_attempt_id')}`) }; return push0.call(r, v); }; return r; };
    const r = await acquire(db);
    assert.strictEqual(r.outcome, 'claimed', 'RG-FRESH-POINTER premise: the rotation claims');
    assert.ok(seen && seen.rec === null, 'RG-FRESH-POINTER premise: the alert lands while the new record is not yet written');
    assert.strictEqual(SX.pastWindow(seen.o, null, NOW), false, '🔴 RG-FRESH-POINTER: the sweep judges a fresh rotation inside the window (active_attempt_at), never an aged orphan (Codex #192 P2-2)');
    ok('RG-FRESH-POINTER: mid-rotation (pointer set, record not yet written) the sweep\'s L1 window counts from the pointer time — left alone');
  }
  console.log(`rotation-grace: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
