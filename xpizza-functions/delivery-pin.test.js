'use strict';
// V-6 delivery PIN core (PLAN-capp-v6-gaps-r4 V-6; data model PLAN-delivery-pin-r1 §1) over the honest RTDB model:
//   V6-C-CONFIG   platform_config/delivery_pin read: a valid min_food_cents is used; absent ⇒ the default 150000 (no alert);
//                 unreadable / malformed ⇒ the default + ONE code-only alert line (never «PIN on everything», never «no PIN»)
//   V6-C-DECIDE   decide(): capp (orders-app) DELIVERY only; food (the ledger's ONE formula over the order's own snapshot) ≥ min ⇒ PIN;
//                 = min − 1 ⇒ none; pickup / forms ⇒ none
//   V6-C-ENFORCED pinEnforced(cfg, rid): enforce_all === true OR enforce_rids[rid] === true — nothing else enforces
//   V6-C-ISSUE    issuePinIfAbsent: create-if-absent (a 4-digit PIN, attempts 0); a second issue never replaces it (concurrent callers
//                 converge on the first record)
// Run: node delivery-pin.test.js
const assert = require('assert');
const { makeHonestDb } = require('./_honest-rtdb-model');
const DP = require('./delivery-pin');
const LA = require('./ledger/alloc-snapshot');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const capture = () => { const out = []; const o = { log: console.log, warn: console.warn, error: console.error }; for (const k of Object.keys(o)) console[k] = (...a) => out.push(a.map(String).join(' ')); return { out, done: () => Object.assign(console, o) }; };
const APP = { deployment: 'orders-app' }; const FORM = { deployment: 'orders-xpizza' };
// the order record the placement writes (its money fields) → the ledger snapshot built in the same update (the real snapshotOf)
const orderOf = ({ total, delivery = 5000, promo = 0, tip = 2000, type = 'delivery' }) => ({ restaurant_id: 'x_pizza', created_at: 1, payment_method: 'cash', order_type: type,
  total_cents: total, subtotal_cents: Math.round(total / 1.15), tax_cents: total - Math.round(total / 1.15), delivery_cents: delivery, promo_discount_cents: promo, tip_cents: tip });
const snap = (o, dep = 'orders-app') => LA.snapshotOf(o, { mode: 'app', mismatch: false, evidence: { client_app: 'orders', client_deployment: dep } });

(async () => {
  await cell('V6-C-CONFIG: valid min used; absent ⇒ default silently; unreadable / malformed ⇒ default + one code-only alert', async (L) => {
    const rd = async (db) => { const c = capture(); try { return [await DP.readPinConfig(db), c.out]; } finally { c.done(); } };
    let [r, out] = await rd(makeHonestDb({ platform_config: { delivery_pin: { min_food_cents: 90000, enforce_rids: { x_pizza: true } } } }));
    assert.deepStrictEqual([r.cfg.min_food_cents, r.fallback, out], [90000, false, []], `🔴 ${L}: valid`);
    [r, out] = await rd(makeHonestDb({}));
    assert.deepStrictEqual([r.cfg.min_food_cents, r.fallback, out], [150000, false, []], `🔴 ${L}: absent ⇒ the default, no alert`);
    [r, out] = await rd(makeHonestDb({ platform_config: { delivery_pin: { min_food_cents: 'lots' } } }));
    assert.deepStrictEqual([r.cfg.min_food_cents, r.fallback, out], [150000, true, ['delivery_pin_config_fallback malformed']], `🔴 ${L}: malformed`);
    [r, out] = await rd(makeHonestDb({}, { beforeRead: async (p) => { if (p.startsWith('platform_config/delivery_pin')) throw new Error('unavailable'); } }));
    assert.deepStrictEqual([r.cfg.min_food_cents, r.fallback, out], [150000, true, ['delivery_pin_config_fallback unreadable']], `🔴 ${L}: unreadable`);
  });
  await cell('V6-C-DECIDE: capp delivery only; food (total − net envío − tip, over the real snapshot) ≥ min ⇒ PIN', async (L) => {
    const cfg = { min_food_cents: 150000 };
    // food = total − (delivery − promo) − tip: total 157000, delivery 5000, promo 0, tip 2000 ⇒ food 150000 (= min)
    const at = orderOf({ total: 157000 }); const below = orderOf({ total: 156999 }); const promo = orderOf({ total: 154000, promo: 3000 });
    assert.strictEqual(require('./food-total').foodParts(snap(at)).food, 150000, `${L}: premise, the snapshot's food`);
    assert.strictEqual(DP.decide(snap(at), cfg), true, `🔴 ${L}: = min ⇒ PIN`);
    assert.strictEqual(DP.decide(snap(below), cfg), false, `🔴 ${L}: min − 1 ⇒ none`);
    assert.strictEqual(DP.decide(snap(promo), cfg), true, `🔴 ${L}: a promo lowers NET envío (food 151000) ⇒ PIN`);
    assert.strictEqual(DP.decide(snap(at, 'orders-xpizza'), cfg), false, `🔴 ${L}: forms never`);
    const pk = orderOf({ total: 900000, type: 'pickup' }); assert.strictEqual(DP.decide(snap(pk), cfg), false, `🔴 ${L}: pickup never`);
  });
  await cell('V6-C-ENFORCED: enforce_all OR enforce_rids[rid] — nothing else', async (L) => {
    const M = [[{}, 'a', false], [{ enforce_all: true }, 'a', true], [{ enforce_rids: { a: true } }, 'a', true], [{ enforce_rids: { a: true } }, 'b', false], [{ enforce_all: 'yes' }, 'a', false], [{ enforce_rids: { a: 1 } }, 'a', false]];
    for (const [cfg, rid, want] of M) assert.strictEqual(DP.pinEnforced(cfg, rid), want, `🔴 ${L}: ${JSON.stringify([cfg, rid])}`);
  });
  await cell('V6-C-ISSUE: create-if-absent — a 4-digit PIN, attempts 0; a second issue never replaces it', async (L) => {
    const db = makeHonestDb({});
    const a = await DP.issuePinIfAbsent(db, 'o1', { owner_uid: 'u1', now: 10 });
    assert.ok(/^\d{4}$/.test(a.pin) && a.attempts === 0 && a.owner_uid === 'u1' && a.issued_at === 10, `🔴 ${L}: ${JSON.stringify(a)}`);
    const b = await DP.issuePinIfAbsent(db, 'o1', { owner_uid: 'u2', now: 20 });
    assert.deepStrictEqual(b, a, `🔴 ${L}: the first record stands`);
    assert.deepStrictEqual((await db.ref('delivery_pins/o1').once('value')).val(), a, `🔴 ${L}: stored once`);
  });
  await cell('V6-C-CAPP-CONST: the capp deployment id is checkout-guest-lib\'s', async (L) => { assert.strictEqual(DP.CAPP_DEPLOYMENT, require('./checkout-guest-lib').CAPP_DEPLOYMENT, `🔴 ${L}`); });
  // ── the driver / Central cores (r4.2 §2.2–2.5 + r4 state) over a REAL issued PIN ──
  const task = (uid, st = 'accepted', at = 100) => ({ [`o9_delivery`]: { assigned_driver_id: uid, status: st, assigned_at: at } });
  const world = async (extra = {}, cfg = { enforce_rids: { x_pizza: true } }) => {
    const db = makeHonestDb({ orders: { o9: { restaurant_id: 'x_pizza', status: 'out_for_delivery' } }, tasks: task('drv_a'), platform_config: { delivery_pin: cfg }, ...extra });
    const rec = await DP.issuePinIfAbsent(db, 'o9', { owner_uid: 'u1', now: 1 }); return { db, rec };
  };
  await cell('V6-V-MATCH: the current task owner + the right PIN ⇒ 200 cleared for (uid, assigned_at), one event; a repeat is idempotent', async (L) => {
    const { db, rec } = await world();
    const r = await DP.verifyCore(db, { uid: 'drv_a', orderId: 'o9', pin: rec.pin, now: 5 });
    const n1 = (await db.ref('delivery_pins/o9').once('value')).val();
    assert.deepStrictEqual([r.status, n1.cleared && [n1.cleared.via, n1.cleared.for_driver, n1.cleared.for_assigned_at], n1.seq, n1.events && n1.events[1] && n1.events[1].kind], [200, ['pin', 'drv_a', 100], 1, 'verified'], `🔴 ${L}: ${JSON.stringify([r, n1])}`);
    assert.strictEqual((await DP.verifyCore(db, { uid: 'drv_a', orderId: 'o9', pin: rec.pin, now: 6 })).status, 200, `🔴 ${L}: idempotent`);
  });
  await cell('V6-V-MISS-LOCK: a miss ⇒ 422 attempts_left; at max_attempts ⇒ locked (423), even with the right PIN', async (L) => {
    const { db, rec } = await world({}, { enforce_rids: { x_pizza: true }, max_attempts: 3 });
    const wrong = rec.pin === '0000' ? '1111' : '0000';
    const a = await DP.verifyCore(db, { uid: 'drv_a', orderId: 'o9', pin: wrong, now: 5 }); const b = await DP.verifyCore(db, { uid: 'drv_a', orderId: 'o9', pin: wrong, now: 6 });
    const c = await DP.verifyCore(db, { uid: 'drv_a', orderId: 'o9', pin: wrong, now: 7 }); const d = await DP.verifyCore(db, { uid: 'drv_a', orderId: 'o9', pin: rec.pin, now: 8 });
    assert.deepStrictEqual([a.status, a.body.attempts_left, b.body.attempts_left, c.status, d.status], [422, 2, 1, 423, 423], `🔴 ${L}: ${JSON.stringify([a, b, c, d])}`);
  });
  await cell('V6-V-FOREIGN: another driver, a finished task, a final order, a malformed PIN ⇒ refused, nothing written', async (L) => {
    const { db, rec } = await world();
    const before = JSON.stringify((await db.ref('delivery_pins/o9').once('value')).val());
    const r1 = await DP.verifyCore(db, { uid: 'drv_b', orderId: 'o9', pin: rec.pin, now: 5 });
    const r2 = await DP.verifyCore(db, { uid: 'drv_a', orderId: 'o9', pin: '12a4', now: 5 });
    await db.ref('orders/o9/status').set('delivered'); const r3 = await DP.verifyCore(db, { uid: 'drv_a', orderId: 'o9', pin: rec.pin, now: 5 });
    assert.deepStrictEqual([r1.status, r2.status, r3.status], [403, 400, 409], `🔴 ${L}: ${JSON.stringify([r1, r2, r3])}`);
    assert.strictEqual(JSON.stringify((await db.ref('delivery_pins/o9').once('value')).val()), before, `🔴 ${L}: nothing written`);
  });
  await cell('V6-ST-STATE: not_required (no node) / bypassed (not enforced) / open / cleared / locked — secret-free', async (L) => {
    const st = async (db) => (await DP.stateCore(db, { uid: 'drv_a', orderId: 'o9' })).body;
    const none = makeHonestDb({ orders: { o9: { restaurant_id: 'x_pizza', status: 'out_for_delivery' } }, tasks: task('drv_a'), platform_config: { delivery_pin: { enforce_all: true } } });
    const { db: off } = await world({}, {}); const { db: on, rec } = await world();
    const s1 = await st(none); const s2 = await st(off); const s3 = await st(on);
    await DP.verifyCore(on, { uid: 'drv_a', orderId: 'o9', pin: rec.pin, now: 5 }); const s4 = await st(on);
    assert.deepStrictEqual([s1.state, s2.state, s3.state, s4.state], ['not_required', 'bypassed', 'open', 'cleared'], `🔴 ${L}: ${JSON.stringify([s1, s2, s3, s4])}`);
    assert.ok(![s1, s2, s3, s4].some((x) => JSON.stringify(x).includes(rec.pin)), `🔴 ${L}: never the PIN`);
  });
  await cell('V6-O-OVERRIDE: Central clears for the CURRENT task owner, audited (reason, note), one event; a final order is refused', async (L) => {
    const { db } = await world();
    const r = await DP.overrideCore(db, { by: 'disp_1', orderId: 'o9', reason: 'no_contesta', note: '', now: 5 });
    const n1 = (await db.ref('delivery_pins/o9').once('value')).val();
    assert.deepStrictEqual([r.status, n1.cleared.via, n1.cleared.for_driver, n1.cleared.by, n1.cleared.reason, n1.events[1].kind], [200, 'override', 'drv_a', 'disp_1', 'no_contesta', 'override'], `🔴 ${L}: ${JSON.stringify([r, n1])}`);
    assert.strictEqual((await DP.overrideCore(db, { by: 'disp_1', orderId: 'o9', reason: 'otro', note: '', now: 6 })).status, 400, `🔴 ${L}: otro needs a note`);
  });
  await cell('V6-PURGE: terminal ⇒ the PIN value is removed, final + the audit kept', async (L) => {
    const { db } = await world();
    await DP.pinOnOrderStatus(db, 'o9', 'delivered', 9);
    const n1 = (await db.ref('delivery_pins/o9').once('value')).val();
    assert.ok(n1 && n1.pin === undefined && n1.final === 'delivered' && n1.issued_at === 1, `🔴 ${L}: ${JSON.stringify(n1)}`);
  });
  // ── RECOVERY (advisor 11-27) ──
  const recWorld = (alloc, pins) => makeHonestDb({ orders: { o9: { restaurant_id: 'x_pizza', status: 'out_for_delivery', customer_uid: 'u1' } }, tasks: task('drv_a'),
    platform_config: { delivery_pin: { enforce_rids: { x_pizza: true } } }, ...(alloc ? { ledger_alloc: { o9: alloc } } : {}), ...(pins ? { delivery_pins: { o9: pins } } : {}) });
  await cell('V6-REC-LOST: a lost issue (snapshot above threshold, no record) is recovered at the driver\'s read: open, a PIN issued for the owner', async (L) => {
    const db = recWorld(snap(orderOf({ total: 200000 })));
    const s1 = (await DP.stateCore(db, { uid: 'drv_a', orderId: 'o9', now: 3 })).body;
    const rec = (await db.ref('delivery_pins/o9').once('value')).val();
    assert.ok(s1.state === 'open' && rec && /^\d{4}$/.test(rec.pin) && rec.owner_uid === 'u1', `🔴 ${L}: ${JSON.stringify([s1, rec])}`);
  });
  await cell('V6-REC-NEVER-REDECIDED: an existing record stands even when the snapshot now says below threshold', async (L) => {
    const db = recWorld(snap(orderOf({ total: 1000 })), { pin: '4821', issued_at: 1, attempts: 0, seq: 0 });
    assert.strictEqual((await DP.stateCore(db, { uid: 'drv_a', orderId: 'o9', now: 3 })).body.state, 'open', `🔴 ${L}`);
    assert.strictEqual((await db.ref('delivery_pins/o9/pin').once('value')).val(), '4821', `🔴 ${L}: the same PIN`);
  });
  await cell('V6-REC-BELOW / PICKUP: a below-threshold or pickup snapshot never gets a PIN at recovery', async (L) => {
    for (const o of [orderOf({ total: 100000 }), orderOf({ total: 900000, type: 'pickup' })]) {
      const db = recWorld(snap(o));
      assert.strictEqual((await DP.stateCore(db, { uid: 'drv_a', orderId: 'o9', now: 3 })).body.state, 'not_required', `🔴 ${L}: ${o.order_type}`);
      assert.strictEqual((await db.ref('delivery_pins/o9').once('value')).val(), null, `🔴 ${L}: nothing issued`);
    }
  });
  await cell('V6-REC-ABSENT: no snapshot ⇒ not_required + ONE code-only alert (never blocks a delivery on our own missing data)', async (L) => {
    const db = recWorld(null); const c = capture();
    let st; try { st = (await DP.stateCore(db, { uid: 'drv_a', orderId: 'o9', now: 3 })).body.state; } finally { c.done(); }
    assert.deepStrictEqual([st, c.out], ['not_required', ['delivery_pin_snapshot_absent']], `🔴 ${L}: ${JSON.stringify([st, c.out])}`);
  });
  await cell('V6-PLACE: placementPinUpdates carries the record only when the snapshot decides so', async (L) => {
    const cfg = { min_food_cents: 150000 };
    const yes = DP.placementPinUpdates('o1', snap(orderOf({ total: 157000 })), cfg, { owner_uid: 'u1', now: 2 });
    assert.ok(yes['delivery_pins/o1'] && /^\d{4}$/.test(yes['delivery_pins/o1'].pin), `🔴 ${L}: ${JSON.stringify(yes)}`);
    assert.deepStrictEqual(DP.placementPinUpdates('o1', snap(orderOf({ total: 156999 })), cfg, { now: 2 }), {}, `🔴 ${L}: below`);
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`delivery-pin: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
