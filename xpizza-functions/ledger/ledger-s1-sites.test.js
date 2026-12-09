'use strict';
// LEDGER S1 (PLAN-5f-ledger-shadow-s1-r3 §1) — the CARD sites, through the REAL writers over the honest RTDB model (_honest-rtdb-model:
// Firebase-valid values only, real transactions): the hosted snapshot rides the EXCLUSIVE payment_attempts claim
// (pixelpay-hosted-charge.js acquireHostedAttempt), the SDK snapshot rides the payment_sdk record create (payments/sdk/coordinator.js
// placeOriginal), both create-once. The cash sites (the order's own multi-path update) run on the emulator: test/ledger-s1.emulator.
// Run: node ledger/ledger-s1-sites.test.js
const assert = require('assert');
const { makeHonestDb } = require('../_honest-rtdb-model');
const LA = require('./alloc-snapshot');
const HC = require('../pixelpay-hosted-charge');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
async function cell(label, fn) { try { await fn(); } catch (e) { console.error(`  ✗ ${label}`); throw e; } ok(label); }

// created_at = ServerValue.TIMESTAMP, exactly as chargeOnlineOrder's pendingOrderRecord (index.js:1981) — Codex #110
const PENDING = { order_id: 'tb_o1', restaurant_id: 'tb_rest', status: 'pending_payment', payment_status: 'pending', payment_method: 'online', order_type: 'pickup',
  created_at: require('firebase-admin/database').ServerValue.TIMESTAMP, total_cents: 10000, subtotal_cents: 8696, tax_cents: 1304 };
const acquire = (db, snap, k = { n: 0 }) => HC.acquireHostedAttempt(db, 'tb_o1', PENDING, 'fp1', 1000, [], () => `aid${++k.n}`, () => 'tok',
  null, false, false, false, false, null, null, 0, false, null, snap);
const attempts = (db) => db.getAt('payment_attempts') || {};
// the same real writer at a chosen request time (acquire's `now`: the handler's ONE nowTs, index.js)
const acquireAt = (db, now, snap, k = { n: 0 }) => HC.acquireHostedAttempt(db, 'tb_o1', PENDING, 'fp1', now, [], () => `aid${++k.n}`, () => 'tok',
  null, false, false, false, false, null, null, 0, false, null, snap);
// RTDB stores no null leaf (and drops an object left empty): what a write of the snapshot STORES — the projector reads absent as null
const stored = (v) => { if (v === null || typeof v !== 'object') return v; const o = {}; for (const [k, x] of Object.entries(v)) { const y = stored(x); if (y !== null && !(typeof y === 'object' && !Object.keys(y).length)) o[k] = y; } return o; };

(async () => {
  await cell('OC-TWO-CLOCKS (C2, payouts one-clock fix): the SDK returns the CAS node resolved on its LOCAL clock while the server stores ITS clock (the honest model\'s localNow, as @firebase/database) ⇒ the hosted create still freezes ONE time: stored order created_at = the snapshot\'s = the request\'s nowTs', async () => {
    const db = makeHonestDb({}, { now: () => 1300, localNow: () => 1250 });   // server arrival 1300; the SDK's estimate 1250; the request's nowTs 1000
    const snap = LA.snapshotOf(PENDING, LA.modeOf({ body: { entry_mode: 'app' }, clientHdr: { app: 'capp', deployment: 'orders-app' } }));
    const out = await acquireAt(db, 1000, snap);
    assert.strictEqual(out.outcome, 'claimed', JSON.stringify(out));
    const orderAt = db.getAt('orders/tb_o1/created_at'); const a = attempts(db)[out.attempt_id];
    assert.deepStrictEqual([orderAt, a.ledger.created_at], [a.ledger.created_at, orderAt], '🔴 OC-TWO-CLOCKS: the order\'s stored time = the frozen snapshot time');   // kills_with: oc-sentinel
    assert.deepStrictEqual([orderAt, a.hosted_created_at], [1000, 1000], '🔴 OC-TWO-CLOCKS: ONE time — the request\'s nowTs, the attempt\'s own hosted_created_at');
  });

  await cell('OC-KEEP (C3): recover / rotate / install never rewrite the order\'s created_at — the stored time stays the create\'s, whatever the later request time or server clock', async () => {
    const db = makeHonestDb({}, { now: () => 7777, localNow: () => 7700 });
    const k = { n: 0 };
    const first = await acquireAt(db, 1000, undefined, k);
    assert.strictEqual(first.outcome, 'claimed'); assert.strictEqual(db.getAt('orders/tb_o1/created_at'), 1000, 'premise: created at the request time');
    db.setAt(`payment_attempts/${first.attempt_id}`, null);   // the hosted flow's own «pointer set, record missing» state
    const rec = await acquireAt(db, 5000, undefined, k);
    assert.strictEqual(rec.outcome, 'claimed', `premise: recover ${JSON.stringify(rec)}`);
    assert.strictEqual(db.getAt('orders/tb_o1/created_at'), 1000, '🔴 OC-KEEP: recover');   // kills_with: oc-keep
    db.setAt(`payment_attempts/${db.getAt('orders/tb_o1/active_attempt_id')}/hosted_state`, 'expired');   // a non-money terminal ⇒ rotate
    const rot = await acquireAt(db, 9000, undefined, k);
    assert.ok(rot.outcome === 'claimed' && db.getAt('orders/tb_o1/active_attempt_id') === rot.attempt_id, `premise: rotate ${JSON.stringify(rot)}`);
    assert.strictEqual(db.getAt('orders/tb_o1/created_at'), 1000, '🔴 OC-KEEP: rotate');
    db.setAt('orders/tb_o1/active_attempt_id', null);   // order exists, no pointer ⇒ install
    const ins = await acquireAt(db, 11000, undefined, k);
    assert.ok(ins.outcome === 'claimed' && db.getAt('orders/tb_o1/active_attempt_id') === ins.attempt_id, `premise: install ${JSON.stringify(ins)}`);
    assert.strictEqual(db.getAt('orders/tb_o1/created_at'), 1000, '🔴 OC-KEEP: install');
  });

  await cell('OC-READERS (C6, rule 27): the real readers decide the SAME on the one-clock record as on the record the old writer stored (server arrival, Δ later), at every evaluation time outside |Δ| of the reader\'s own boundary — sweep-pending (30 s grace), the hosted exit window (60 min), the HN day', async () => {
    const SP = require('../sweep-pending'); const SX = require('../payments/sweep-exit'); const { hnDateISO } = require('../lib/hn-date');
    const D = 400;   // |Δ| above prod's worst (34/34 hosted rows, every one < 1 s is the bound we cite; 400 ms here, the window scales)
    const nowTs = Date.UTC(2026, 11, 8, 5, 59, 59, 800);   // 23:59:59.800 HN (UTC−6): the old arrival stamp (+400) falls in the NEXT HN day
    const db = makeHonestDb({}, { now: () => nowTs + D, localNow: () => nowTs + D - 50 });
    const out = await acquireAt(db, nowTs, LA.snapshotOf(PENDING, LA.modeOf({ body: { entry_mode: 'app' }, clientHdr: {} })));
    assert.strictEqual(out.outcome, 'claimed');
    const fixed = db.getAt('orders/tb_o1'); const att = attempts(db)[out.attempt_id];
    const old = { ...fixed, created_at: nowTs + D };   // what the pre-fix writer stored: the server's arrival time
    assert.deepStrictEqual([fixed.created_at, old.created_at - fixed.created_at], [nowTs, D], 'premise: the two records differ ONLY by Δ in created_at');
    const near = (t, b) => Math.abs(t - b) <= D;
    let compared = 0;
    for (let t = nowTs - 2 * 3600e3; t <= nowTs + 3 * 3600e3; t += 977) {
      const g = 30_000 + 60_000;   // sweepDecision's own defaults (graceMs + sweepIntervalMs)
      if (!near(t, nowTs + g) && !near(t, nowTs + D + g)) {
        assert.deepStrictEqual(SP.sweepDecision(fixed, {}, t), SP.sweepDecision(old, {}, t), `🔴 OC-READERS: sweep-pending at t=${t}`); compared += 1;
      }
      const w = Math.max(nowTs + D, att.hosted_created_at) + SX.WINDOW_MS;   // the newest stamp of the OLD record (its arrival time)
      if (!near(t, w) && !near(t, nowTs + SX.WINDOW_MS)) {
        assert.strictEqual(SX.pastWindow(fixed, att, t), SX.pastWindow(old, att, t), `🔴 OC-READERS: sweep-exit at t=${t}`); compared += 1;
      }
    }
    assert.ok(compared > 30000, `non-vacuity: ${compared} decisions compared`);
    // the HN day: equal for every order time outside |Δ| of HN midnight; INSIDE it (this world) the fixed record takes the day the LEDGER already
    // froze — the snapshot's created_at — so the day surfaces now AGREE with the ledger where they used to disagree
    for (const off of [-3600e3, -60e3, -2e3, 2e3, 60e3, 3600e3]) assert.strictEqual(hnDateISO(nowTs + off), hnDateISO(nowTs + off + D), `🔴 OC-READERS: HN day outside the window (${off})`);
    assert.deepStrictEqual([hnDateISO(fixed.created_at), hnDateISO(att.ledger.created_at)], [hnDateISO(nowTs), hnDateISO(nowTs)], '🔴 OC-READERS: inside the window the order\'s day = the ledger\'s day');
    assert.notStrictEqual(hnDateISO(old.created_at), hnDateISO(nowTs), 'premise: this world straddles HN midnight (the old record\'s day differed from the ledger\'s)');
  });

  await cell('S1-HOSTED: the snapshot rides the EXCLUSIVE payment_attempts claim, equal to snapshotOf(the pending record, the request mode)', async () => {
    const db = makeHonestDb({}, { now: () => 5 });
    const snap = LA.snapshotOf(PENDING, LA.modeOf({ body: { entry_mode: 'app' }, clientHdr: { app: 'capp', deployment: 'orders-app' } }));
    const out = await acquire(db, snap);
    assert.strictEqual(out.outcome, 'claimed', JSON.stringify(out));
    const a = attempts(db)[out.attempt_id];
    const orderAt = db.getAt('orders/tb_o1/created_at');
    assert.ok(Number.isSafeInteger(orderAt) && orderAt > 0, 'premise: the order\'s created_at resolved to a number');
    assert.deepStrictEqual(a.ledger, stored({ ...snap, created_at: orderAt }), '🔴 S1-HOSTED: the claimed attempt carries the snapshot with the COMMITTED order time (as RTDB stores it)');
    assert.deepStrictEqual([a.ledger.mode, a.ledger.total_cents, a.ledger.order_type], ['app', 10000, 'pickup']);
    assert.strictEqual(db.getAt('orders/tb_o1/ledger'), null, '🔴 S1-HOSTED: never on the dispatcher-writable order');
  });

  await cell('S1-HOSTED-ABSENT: a caller that passes no snapshot (older callers / tests) writes the claim exactly as before — no `ledger` key', async () => {
    const db = makeHonestDb({}, { now: () => 5 });
    const out = await acquire(db, undefined);
    assert.strictEqual(out.outcome, 'claimed');
    assert.ok(!('ledger' in attempts(db)[out.attempt_id]), '🔴 S1-HOSTED-ABSENT');
  });

  await cell('S1-HOSTED-ONCE: a re-run that finds the claim taken never rewrites it (the claim is create-once)', async () => {
    const db = makeHonestDb({}, { now: () => 5 });
    const k = { n: 0 };
    const first = LA.snapshotOf(PENDING, LA.modeOf({ body: { entry_mode: 'app' }, clientHdr: {} }));
    const out = await acquire(db, first, k);
    const other = LA.snapshotOf({ ...PENDING, total_cents: 1 }, LA.modeOf({ body: {}, clientHdr: {} }));
    await acquire(db, other, { n: 0 });   // the same attempt id is generated again → the claim exists → aborts / re-reads
    assert.deepStrictEqual(attempts(db)[out.attempt_id].ledger, stored({ ...first, created_at: db.getAt('orders/tb_o1/created_at') }), '🔴 S1-HOSTED-ONCE: the first snapshot stands');
  });

  await cell('S1-SDK: the snapshot (mode sdk, trusted) rides the payment_sdk record create through the REAL placeOriginal', async () => {
    const { makeAdapter } = require('../payments/sdk/psp-adapter');
    const { makeFakePsp } = require('../payments/sdk/fake-adapter');
    const OID = 'tb_sdk_1';
    const order = { restaurant_id: 'tb_rest', payment_flow: 'sdk_auth_v1', status: 'pending_payment', payment_status: 'pending', payment_method: 'online', order_type: 'delivery',
      hub_lat: 14.1, hub_lng: -87.2, items: [{ name: 'tb_item', qty: 1, unit: 100 }], total_cents: 10000, subtotal_cents: 7000, tax_cents: 0, delivery_cents: 3000, created_at: 900 };
    let t = 100000;
    const db = makeHonestDb({ orders: { [OID]: order } }, { now: () => t });
    const fake = makeFakePsp({}, {});
    const deps = { db, psp: makeAdapter(fake.impl), clock: () => t, voidEligible: () => false, releaseResources: async () => {}, goLive: async () => ({ ok: true }) };
    await require('../payments/sdk/coordinator').placeOriginal(deps, { attempt_id: 'att_fixed_l00001', orderId: OID, token: 'T-tb', amount_cents: 10000 });
    const rec = db.getAt(`payment_sdk/${OID}`);
    assert.deepStrictEqual(rec.ledger, stored(LA.snapshotOf(order, LA.modeOf({ sdk: true, clientHdr: { app: null, deployment: 'orders-app' } }))), '🔴 S1-SDK: the record carries the snapshot (as RTDB stores it)');
    assert.deepStrictEqual([rec.ledger.mode, rec.ledger.mismatch, rec.ledger.envio.delivery_cents, rec.ledger.evidence.client_deployment], ['sdk', false, 3000, 'orders-app']);
  });
  console.log(`ledger-s1-sites: OK (${n})`);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
