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
const snap = (o) => LA.snapshotOf(o, { mode: 'app', mismatch: false, evidence: {} });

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
    assert.strictEqual(DP.decide(APP, at, snap(at), cfg), true, `🔴 ${L}: = min ⇒ PIN`);
    assert.strictEqual(DP.decide(APP, below, snap(below), cfg), false, `🔴 ${L}: min − 1 ⇒ none`);
    assert.strictEqual(DP.decide(APP, promo, snap(promo), cfg), true, `🔴 ${L}: a promo lowers NET envío (food 151000) ⇒ PIN`);
    assert.strictEqual(DP.decide(FORM, at, snap(at), cfg), false, `🔴 ${L}: forms never`);
    const pk = orderOf({ total: 900000, type: 'pickup' }); assert.strictEqual(DP.decide(APP, pk, snap(pk), cfg), false, `🔴 ${L}: pickup never`);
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
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`delivery-pin: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
