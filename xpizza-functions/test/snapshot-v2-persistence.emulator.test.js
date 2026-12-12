/**
 * PLAN-3a-capp-member-reads (4) R2.7 — price_snapshot v2 PERSISTENCE round-trips on the RTDB emulator, through the REAL writers:
 *   cash   attachCustomerAttribution (createOrder's intake) → user_orders/{uid}/{oid}.price_snapshot
 *   hosted index.js's sd:begin hunk (chargeOnlineApp's pending record, run as written) → orders/{oid}.reorder_price_snapshot →
 *          the REAL materialize (buildMaterializeUpdates) → user_orders
 *   SDK    the same pending hunk on an sdk_auth_v1 order → the REAL go-live (pixelpay-confirm.confirmAndMaterialize, sdkGoLive) → user_orders
 *   claim  the REAL claimOrderCore over a committed order carrying reorder_price_snapshot → user_orders
 * Each with a line whose extras are the catalog-valid but RTDB-key-INVALID names «Salsa BBQ.», «Queso/Cheddar», «a#b», «x$y», «[z]»
 * plus a line without extras: the commit SUCCEEDS, the read-back equals the written snapshot, and the no-extras line has no `extras`.
 * RED premise: an object KEYED by «Salsa BBQ.» (the shape R2.7 rejected) is refused by RTDB itself.
 * Run: npm run test:snapshot-v2-persistence
 */
require('./_emulator-required')('database');
process.env.OTP_SALT = process.env.OTP_SALT || 'z'.repeat(40);

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');
const { MENU_BY_RESTAURANT } = require('../menu-pricing');
const RN = require('../reorder-normalize');
const { attachCustomerAttribution } = require('../create-order-build');
const { buildMaterializeUpdates } = require('../materialize');
const { claimOrderCore } = require('../claim-order');
const { confirmAndMaterialize } = require('../pixelpay-confirm');
const { phoneHash } = require('../otp-lib');

const UNSAFE = ['Salsa BBQ.', 'Queso/Cheddar', 'a#b', 'x$y', '[z]'];
const CT = require('./_code-tables');
const T = CT.tablesWith({ restaurantId: 'x_pizza', menu: { ...MENU_BY_RESTAURANT.x_pizza }, extras: Object.fromEntries(UNSAFE.map((nm, i) => [nm, 11 + i * 4])) }, CT.pairOf('x_pizza'));   // B5: tables state their pair (the code seed's own)
const [D1, D2] = Object.keys(MENU_BY_RESTAURANT.x_pizza);
const CART = [{ name: D1, qty: 2, extras: UNSAFE.map((name) => ({ name })) }, { name: D2, qty: 1 }];
const A = 'u_' + 'a'.repeat(24);
const PHONE = '50499990000';
const clone = (v) => JSON.parse(JSON.stringify(v));

// index.js's sd:begin hunk, run as written (the online pending record: chargeOnlineApp, shared by chargeOnlineOrder and placeSdkOrder)
const IDX = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
const B = '  /* sd:begin reorder-price-snapshot */\n', E = '  /* sd:end reorder-price-snapshot */\n';
assert.ok(IDX.split(B).length === 2 && IDX.split(E).length === 2, 'premise: the index.js hunk is present once');
const HUNK = IDX.slice(IDX.indexOf(B), IDX.indexOf(E) + E.length);
const pendingOf = (base) => { const ctx = { customer_uid: A, body: { items: CART }, restaurantId: 'x_pizza', pricingTables: T,
  pendingOrderRecord: { ...base, customer_uid: A, reorder_items: RN.normalizeReorderItems(CART, 'x_pizza', T) } };
  vm.runInNewContext(HUNK, { require: (m) => require(m.startsWith('./') ? path.join(__dirname, '..', m) : m), ...ctx }); return ctx.pendingOrderRecord; };

const WANT = RN.reorderPriceSnapshot(CART, 'x_pizza', T);
function checkSnap(got, label) {
  assert.deepStrictEqual(got, WANT, `🔴 ${label}: the read-back equals the written v2 snapshot`);
  assert.deepStrictEqual(got.lines[0].extras.map((e) => e.k), UNSAFE, `🔴 ${label}: the unsafe names persisted as VALUES`);
  assert.ok(!('extras' in got.lines[1]), `🔴 ${label}: the no-extras line has no extras key`);
}

(async () => {
  assert.ok(WANT && WANT.v === 2 && WANT.lines.length === 2, 'premise: the writer produces a v2 snapshot for the cart');
  const env = await initializeTestEnvironment({ projectId: 'demo-xpizza', database: { rules: '{ "rules": { ".read": true, ".write": true } }' } });
  let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
  try {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.database();
      const read = async (p) => (await db.ref(p).get()).val();

      // RED premise: the object-keyed shape R2.7 rejected cannot persist
      let refused = false;
      try { await db.ref('probe/obj').set({ 'Salsa BBQ.': 1100 }); } catch (_) { refused = true; }
      assert.ok(refused, '🔴 premise: an object keyed by «Salsa BBQ.» is REFUSED by RTDB (why v2 is an entry array)');
      ok('RED premise: an object keyed by «Salsa BBQ.» is refused by RTDB itself');

      // 1. CASH — the intake writer, committed as ONE multi-path update
      {
        const u = { 'orders/XPZ-cash': { status: 'new', restaurant_id: 'x_pizza' } };
        attachCustomerAttribution(u, 'XPZ-cash', A, { now: 10, total: 1, orderType: 'delivery', items_text: 'x', restaurantId: 'x_pizza', items: CART, tables: T });
        await db.ref().update(u);
        assert.ok(await read('orders/XPZ-cash'), '🔴 cash: the commit SUCCEEDED');
        checkSnap((await read(`user_orders/${A}/XPZ-cash`)).price_snapshot, 'cash');
      }
      ok('cash (attachCustomerAttribution → user_orders): the commit succeeds; the read-back equals the v2 snapshot; unsafe names as values; no-extras line has no extras');

      // 2. HOSTED — the pending record (the hunk) → the real materialize
      {
        const pending = pendingOf({ total: 1, order_type: 'delivery', items_text: 'x', restaurant_id: 'x_pizza', payment_method: 'online', status: 'pending_payment',
          hub_lat: 14.1, hub_lng: -87.2, lat: 14.08, lng: -87.19, address_detected: 'calle 1', address_details: 'casa azul', customer_name: 'Cliente', customer_phone: '+' + PHONE,
          restaurant_name: 'R', restaurant_phone: '+50400000000', created_at: 1000 });   // a hosted DELIVERY order carries its pin + hub (create-order), as the SDK cell's
        await db.ref('orders/XPZ-host').set(pending);
        const stored = await read('orders/XPZ-host');
        checkSnap(stored.reorder_price_snapshot, 'hosted pending');
        await db.ref().update(buildMaterializeUpdates({ orderId: 'XPZ-host', order: stored, trackingToken: 'trkhost', now: 20, restaurant: { lat: 1, lng: 1, name: 'R', phone: '+504' }, paymentMethod: 'online' }));
        checkSnap((await read(`user_orders/${A}/XPZ-host`)).price_snapshot, 'hosted materialized');
      }
      ok('hosted (the sd pending hunk → orders.reorder_price_snapshot → the real materialize → user_orders): both writes succeed and read back equal');

      // 3. SDK — the same hunk on an sdk_auth_v1 order → the real go-live
      {
        const pending = pendingOf({ restaurant_id: 'x_pizza', payment_flow: 'sdk_auth_v1', status: 'pending_payment', payment_status: 'pending', payment_method: 'online',
          order_type: 'delivery', hub_lat: 14.1, hub_lng: -87.2, items: [{ name: D1, qty: 2, unit: 100 }], items_text: 'x', lat: 14.08, lng: -87.19,
          address_detected: 'calle 1', address_details: 'casa azul', customer_name: 'Cliente', customer_phone: '+' + PHONE, restaurant_name: 'R', restaurant_phone: '+50400000000',
          total: 100, total_cents: 10000, created_at: 1000, payment_placed: { leg_id: 'L1', at: 1 } });
        await db.ref('orders/XPZ-sdk').set(pending);
        checkSnap((await read('orders/XPZ-sdk')).reorder_price_snapshot, 'sdk pending');
        const r = await confirmAndMaterialize({ db, buildMaterializeUpdates, restaurant: { lat: 1, lng: 1, name: 'R', phone: '+504' } }, { orderId: 'XPZ-sdk', attemptId: null, now: 30, trackingToken: 'trksdk', sdkGoLive: true });
        assert.strictEqual(r.outcome, 'confirmed', `premise: the SDK go-live materialized (${JSON.stringify(r)})`);
        checkSnap((await read(`user_orders/${A}/XPZ-sdk`)).price_snapshot, 'sdk go-live');
      }
      ok('SDK (the same hunk on an sdk_auth_v1 order → the real confirmAndMaterialize go-live → user_orders): confirmed; reads back equal');

      // 4. CLAIM — the real claimOrderCore copies the committed order's snapshot
      {
        await db.ref(`user_profiles/${A}`).set({ phone: PHONE, phone_hash: phoneHash(PHONE), created_at: 1 });
        await db.ref('orders/XPZ-claim').set({ customer_phone: PHONE, status: 'out_for_delivery', total: 99, order_type: 'delivery', items_text: 'x', restaurant_id: 'x_pizza', created_at: 1,
          reorder_items: RN.normalizeReorderItems(CART, 'x_pizza', T), reorder_price_snapshot: clone(WANT) });
        await claimOrderCore(db, { uid: A, orderId: 'XPZ-claim', now: 40 });
        const e = await read(`user_orders/${A}/XPZ-claim`);
        assert.ok(e, '🔴 claim: the entry was written');
        checkSnap(e.price_snapshot, 'claim');
      }
      ok('claim (the real claimOrderCore over a committed order) → user_orders: written and reads back equal');
    });
  } finally { await env.cleanup(); }
  console.log(`snapshot-v2-persistence: OK (${n})`);
})().catch((e) => { console.error(`  ✗ ${(e && e.message) || e}`); console.error('snapshot-v2-persistence: FAILED', (e && e.stack) || e); process.exit(1); });
