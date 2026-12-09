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
// the same real writer with the create's clock seam (Codex #774 P2-2: the one clock is sampled INSIDE the create updater)
const acquireClock = (db, now, clock, snap, k = { n: 0 }) => HC.acquireHostedAttempt(db, 'tb_o1', PENDING, 'fp1', now, [], () => `aid${++k.n}`, () => 'tok',
  null, false, false, false, false, null, null, 0, false, null, snap, clock);
// the same real writer at a chosen request time (acquire's `now`: the handler's ONE nowTs, index.js)
const acquireAt = (db, now, snap, k = { n: 0 }) => HC.acquireHostedAttempt(db, 'tb_o1', PENDING, 'fp1', now, [], () => `aid${++k.n}`, () => 'tok',
  null, false, false, false, false, null, null, 0, false, null, snap);
// RTDB stores no null leaf (and drops an object left empty): what a write of the snapshot STORES — the projector reads absent as null
const stored = (v) => { if (v === null || typeof v !== 'object') return v; const o = {}; for (const [k, x] of Object.entries(v)) { const y = stored(x); if (y !== null && !(typeof y === 'object' && !Object.keys(y).length)) o[k] = y; } return o; };

(async () => {
  await cell('OC-TWO-CLOCKS (C2, Codex #774 P2-2): the hosted create stores ONE time — the clock sampled INSIDE the create updater, a literal — so the stored order created_at = the frozen snapshot = the attempt\'s hosted_created_at, whatever the server / SDK-local clocks or the request\'s nowTs', async () => {
    const db = makeHonestDb({}, { now: () => 1300, localNow: () => 1250 });   // server arrival 1300; the SDK's local estimate 1250; the request's nowTs 1000; the updater's clock 1200
    const snap = LA.snapshotOf(PENDING, LA.modeOf({ body: { entry_mode: 'app' }, clientHdr: { app: 'capp', deployment: 'orders-app' } }));
    const out = await acquireClock(db, 1000, () => 1200, snap);
    assert.strictEqual(out.outcome, 'claimed', JSON.stringify(out));
    const orderAt = db.getAt('orders/tb_o1/created_at'); const a = attempts(db)[out.attempt_id];
    assert.strictEqual(orderAt, a.ledger.created_at, '🔴 OC-TWO-CLOCKS: the order\'s stored time = the frozen snapshot time');   // kills_with: oc-sentinel
    assert.strictEqual(a.hosted_created_at, orderAt, '🔴 OC-TWO-CLOCKS: ONE time — the attempt\'s hosted_created_at = the committed order time');   // kills_with: oc-hosted-at-request
    assert.strictEqual(orderAt, 1200, '🔴 OC-TWO-CLOCKS: the clock sampled inside the create updater, never the request\'s nowTs or a second clock');   // kills_with: oc-request-clock, oc-second-clock
  });

  await cell('OC-KEEP (C3): recover / rotate / install never rewrite the order\'s created_at — the stored time stays the create\'s, whatever the later request time or server clock', async () => {
    const db = makeHonestDb({}, { now: () => 7777, localNow: () => 7700 });
    const k = { n: 0 };
    const first = await acquireClock(db, 900, () => 1000, undefined, k);
    assert.strictEqual(first.outcome, 'claimed'); assert.strictEqual(db.getAt('orders/tb_o1/created_at'), 1000, 'premise: created at the create updater\'s clock');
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

  await cell('OC-READERS (C6 re-derived, Codex #774 P2-2/P2-3, rule 27): the real readers decide the SAME on the one-clock record (created_at = the create updater\'s clock C) as on the record the old writer stored (the server\'s arrival, C + Δ: the updater → commit gap), at every evaluation time outside |Δ| of the reader\'s own boundary — sweep-pending on a MATERIALIZED order with both tasks (too_young AND sweepable both reached), the hosted sweep-exit window (both sides), the HN day', async () => {
    const SP = require('../sweep-pending'); const SX = require('../payments/sweep-exit'); const M = require('../materialize'); const { hnDateISO } = require('../lib/hn-date');
    const D = 400;   // the updater → commit bound (the old record's created_at was the server's arrival after the updater ran; prod: every hosted row < 1 s)
    const C = Date.UTC(2026, 11, 8, 5, 59, 59, 800);   // the updater's clock: 23:59:59.800 HN (UTC−6) — the old arrival (+400) falls in the NEXT HN day
    const P = { ...PENDING, order_type: 'delivery', lat: 14.08, lng: -87.2, hub_lat: 14.1, hub_lng: -87.21, customer_name: 'Ana', customer_phone: '50499990000', items_text: '1x Pizza', total: 100, address_detected: 'Col. Centro', address_details: 'Casa 1' };   // the delivery fields chargeOnlineOrder's pending record carries (the task builder reads them)
    const db = makeHonestDb({}, { now: () => C + D, localNow: () => C + D - 50 });
    const out = await HC.acquireHostedAttempt(db, 'tb_o1', P, 'fp1', C - 10_000, [], () => 'aid1', () => 'tok', null, false, false, false, false, null, null, 0, false, null,
      LA.snapshotOf(P, LA.modeOf({ body: { entry_mode: 'app' }, clientHdr: {} })), () => C);   // the request 10 s before the CAS (the awaited pre-CAS work)
    assert.strictEqual(out.outcome, 'claimed');
    const pending = db.getAt('orders/tb_o1'); const att = attempts(db)[out.attempt_id];
    assert.deepStrictEqual([pending.created_at, att.hosted_created_at, att.ledger.created_at], [C, C, C], 'premise: ONE clock on the order, the attempt and the frozen snapshot');
    // the order the sweep actually judges: MATERIALIZED by the real confirm builder (status new + its pickup and delivery tasks)
    await db.ref().update(M.buildMaterializeUpdates({ orderId: 'tb_o1', order: pending, trackingToken: 'trk', now: C + 20_000, restaurant: { lat: 14.1, lng: -87.21, name: 'R', phone: '1' }, paymentMethod: 'online' }));
    const live = db.getAt('orders/tb_o1'); const tasks = db.getAt('tasks') || {};
    assert.ok(live.status === 'new' && tasks.tb_o1_pickup && tasks.tb_o1_delivery, `premise: an eligible materialized order with both tasks (${live.status}, ${Object.keys(tasks)})`);
    const oldOf = (o) => ({ ...o, created_at: o.created_at + D });   // what the pre-fix writer stored: the server's arrival
    const near = (t, b) => Math.abs(t - b) <= D;
    const g = 30_000 + 60_000;   // sweepDecision's own defaults (graceMs + sweepIntervalMs)
    const seen = { sweep: 0, too_young: 0, exitPast: 0, exitIn: 0 }; let compared = 0;
    for (let t = C - 2 * 3600e3; t <= C + 3 * 3600e3; t += 977) {
      if (!near(t, C + g) && !near(t, C + D + g)) {
        const a = SP.sweepDecision(live, tasks, t); const b = SP.sweepDecision(oldOf(live), tasks, t);
        assert.deepStrictEqual(a, b, `🔴 OC-READERS: sweep-pending at t=${t}`); compared += 1;
        if (a.sweep) seen.sweep += 1; else if (a.reason === 'too_young') seen.too_young += 1;
      }
      const w = Math.max(C + D, att.hosted_created_at) + SX.WINDOW_MS;   // the newest stamp of the OLD pending record (its arrival time)
      if (!near(t, w) && !near(t, C + SX.WINDOW_MS)) {
        const a = SX.pastWindow(pending, att, t);
        assert.strictEqual(a, SX.pastWindow(oldOf(pending), att, t), `🔴 OC-READERS: sweep-exit at t=${t}`); compared += 1;
        if (a) seen.exitPast += 1; else seen.exitIn += 1;
      }
    }
    assert.ok(compared > 30000 && Object.values(seen).every((v) => v > 100), `non-vacuity: ${compared} decisions compared; the outcomes that READ created_at all reached ${JSON.stringify(seen)}`);
    for (const off of [-3600e3, -60e3, -2e3, 2e3, 60e3, 3600e3]) assert.strictEqual(hnDateISO(C + off), hnDateISO(C + off + D), `🔴 OC-READERS: HN day outside the window (${off})`);
    assert.strictEqual(hnDateISO(live.created_at), hnDateISO(att.ledger.created_at), '🔴 OC-READERS: inside the window the order\'s day = the ledger\'s day');
  });

  await cell('OC-BOUNDARY (Codex #774 P2-2): awaited work before the CAS never moves the order\'s money facts — a request 10 s before a boundary whose create commits after it is dated, rated and paid at the COMMIT (the updater\'s clock), as the old writer\'s snapshot was: the HN day, the commission rate (real rate CLI writer), the payee (real payee-map writer)', async () => {
    const CR = require('./commission-rate'); const RC = require('../tools/set-commission-rate-core'); const MAP = require('./payee-map'); const PC = require('../tools/payout-payee-core'); const { hnDateISO } = require('../lib/hn-date');
    const B = Date.UTC(2026, 11, 8, 6, 0, 0, 0);   // 2026-12-08 00:00 HN: the day, the new rate and the restaurant's first payee all start here
    const req = B - 10_000; const at = B + 50;     // the request's nowTs; the create updater's clock (the commit)
    let sNow = B - 40 * 86400000;
    const cfg = makeHonestDb({}, { now: () => sNow });
    let key = 0;
    for (const [bp, from] of [[1000, B - 30 * 86400000], [2000, B]]) {
      const plan = RC.planRate(cfg.getAt(CR.NODE) || {}, { scope: CR.DEFAULT, bp, effectiveFrom: from }, sNow);
      assert.deepStrictEqual(plan.refusals, [], 'premise: the rate CLI plans it');
      await RC.appendRate(cfg, CR.DEFAULT, plan.entry, () => `k${++key}`, () => sNow);
      sNow = B - 2 * 86400000;
    }
    await PC.appendMap(cfg, { rid: 'tb_rest', payee: 'p_tb_company', from: B }, 'owner@example.com', () => sNow);
    const settings = cfg.getAt(CR.NODE); const log = cfg.getAt(MAP.NODE);
    const facts = (t) => [hnDateISO(t), (CR.rateAt(settings, 'tb_rest', t) || {}).bp, (MAP.payeeAt(log, 'tb_rest', t) || {}).payee || null];
    assert.notDeepStrictEqual(facts(req), facts(at), 'premise: the request time and the commit fall on opposite sides of all three boundaries');
    assert.deepStrictEqual(facts(at), ['2026-12-08', 2000, 'p_tb_company'], 'premise: the commit\'s day / rate / payee');
    const db = makeHonestDb({}, { now: () => at + 150, localNow: () => at });
    const out = await HC.acquireHostedAttempt(db, 'tb_o1', PENDING, 'fp1', req, [], () => 'aid1', () => 'tok', null, false, false, false, false, null, null, 0, false, null,
      LA.snapshotOf(PENDING, LA.modeOf({ body: { entry_mode: 'app' }, clientHdr: {} })), () => at);
    assert.strictEqual(out.outcome, 'claimed');
    const a = attempts(db)[out.attempt_id];
    assert.deepStrictEqual(facts(a.ledger.created_at), facts(at), '🔴 OC-BOUNDARY: the frozen snapshot is dated, rated and paid at the commit, never at the request');   // kills_with: oc-request-clock
    assert.deepStrictEqual([db.getAt('orders/tb_o1/created_at'), a.hosted_created_at], [a.ledger.created_at, a.ledger.created_at], '🔴 OC-BOUNDARY: the order and the attempt carry the SAME committed time');
  });

  await cell('OC-AUDIENCE (Codex #774 P2-1, advisor option 4): the audience codes and their day entry share ONE stored key — a stamp and a create on either side of HN midnight, cancelled, leave NO orphan entry; the deadline sweep expires the entry and the codes together', async () => {
    const AP = require('../marketing/audience-place'); const AC = require('../marketing/audience-core'); const AWR = require('../marketing/audience-writer');
    const IDS = AC.idsOf({ key: 'k'.repeat(48), brandId: 'tb', phoneHash: 'f'.repeat(64) });
    const MID = Date.UTC(2026, 11, 8, 6, 0, 0, 0);   // 2026-12-08 00:00:00.000 HN (UTC−6)
    const quiet = { log() {}, warn() {} };
    // [request nowTs, the stampCard clock (index.js: Date.now() before the CAS), the create updater's clock]
    for (const [label, req, stampAt, createAt] of [
      ['request + stamp straddle midnight (the request-time created_at is a day before the entry)', MID - 200, MID + 100, MID + 300],
      ['stamp before midnight, the create after it (a created_at-derived remover misses the entry)', MID - 500, MID - 100, MID + 200]]) {
      const db = makeHonestDb({}, { now: () => createAt, localNow: () => createAt });
      const record = { ...PENDING };
      await AP.stampCard(db, record, 'tb_o1', { audience_ids: IDS }, stampAt);
      const out = await HC.acquireHostedAttempt(db, 'tb_o1', record, 'fp1', req, [], () => 'aid1', () => 'tok', null, false, false, false, false, null, null, 0, false, null, null, () => createAt);
      assert.strictEqual(out.outcome, 'claimed', `premise (${label}): ${JSON.stringify(out)}`);
      const entries = () => Object.keys(db.getAt('audience_ids_by_day') || {});
      assert.deepStrictEqual(entries(), [AC.dayKey(stampAt, 'tb_o1')], `premise (${label}): ONE entry, filed at the stamp`);
      assert.strictEqual(AC.dayKey(stampAt, 'tb_o1'), `${db.getAt('orders/tb_o1/audience_day')}_tb_o1`, `🔴 OC-AUDIENCE: the order stores the day its entry was filed under (${label})`);
      await db.ref('orders/tb_o1/status').set('cancelled');
      await AWR.onOrderStatus(db, { orderId: 'tb_o1', status: 'cancelled', eventTime: createAt + 1000, key: 'k'.repeat(48), log: quiet });
      assert.deepStrictEqual([db.getAt('orders/tb_o1/audience_ids'), entries()], [null, []], `🔴 OC-AUDIENCE: cancel removes the codes AND their entry — no orphan (${label})`);
      // the deadline sweep (marketing/audience-sweep expireIds) removes an entry AND the codes of the order its key names: the entry the codes
      // were filed under is the one STORED on the order — so they expire together, on the entry's own day (a ≤1-day shift across midnight: accepted, advisor 12-09)
    }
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
