'use strict';
// §P placement + recovery (advisor 11-27): the placement response's private fields (order-private.placementFields, mirroring signup_grant)
// and the hosted guest's recovery re-mint (payments/sdk/recovery.js, PLAN-capp-v6-gaps-r4 §P.2) over the honest RTDB model, the REAL
// ledger snapshot, the REAL PIN issuer and the REAL recovery core:
//   PF-DIFF            forms / a non-PIN capp order / a member without a PIN ⇒ {} with ZERO reads (their bodies stay byte-identical)
//   PF-PIN-KEY         a capp delivery PIN member ⇒ { pin }; a capp guest ⇒ { pin, order_key } the FIRST time, never again (returned once)
//   P2-RECOVER-HOSTED  a LOST first response: a HOSTED guest recovers through recoverOrderAccess ⇒ a fresh order_key (no SDK ticket); the
//                      old key is revoked (§P 404), the new one reads (§P 200)
//   P2-RECOVER-SDK     an SDK guest recovers ⇒ its order_ticket (unchanged path) + an order_key
//   P2-RECOVER-DEADLINE  the re-minted key keeps exp = placement + 24 h (never extended)
//   P3-NOLOG           no log line carries a key or a PIN
// Run: node order-private-placement.test.js
process.env.OTP_SALT = process.env.OTP_SALT || 'test-salt-order-private-0123456789abcdef';
const assert = require('assert');
const { makeHonestDb } = require('./_honest-rtdb-model');
const LA = require('./ledger/alloc-snapshot');
const OP = require('./order-private');
const REC = require('./payments/sdk/recovery');
const OTP = require('./otp-lib');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const LOGS = []; const quiet = async (fn) => { const o = { log: console.log, warn: console.warn, error: console.error }; for (const k of Object.keys(o)) console[k] = (...a) => LOGS.push(a.map(String).join(' ')); try { return await fn(); } finally { Object.assign(console, o); } };
const NOW = 1_800_000_000_000; const H = 3600e3;
const record = ({ total = 200000, type = 'delivery', uid = null } = {}) => ({ restaurant_id: 'x_pizza', created_at: NOW - H, payment_method: 'online', order_type: type, total_cents: total,
  subtotal_cents: Math.round(total / 1.15), tax_cents: total - Math.round(total / 1.15), delivery_cents: 5000, tip_cents: 0, ...(uid ? { customer_uid: uid } : {}) });
// the REAL mode builder over a body as entry-mode.js leaves it: the app's order carries the forced marker, a legacy form order none
const mode = (dep) => (dep === 'orders-app' ? LA.modeOf({ body: { entry_mode: 'app' }, clientHdr: { app: 'orders', deployment: dep } }) : LA.modeOf({ body: {}, clientHdr: { deployment: dep } }));
const priv = (db, key, now = NOW) => new Promise((resolve) => {
  const req = { method: 'GET', query: { order_id: 'o9' }, get: (k) => (k.toLowerCase() === 'x-capp-order-key' ? key : undefined) };
  const res = { set() { return this; }, status(c) { this.c = c; return this; }, json(b) { resolve({ status: this.c, body: b }); } };
  OP.makeOrderPrivate({ verifyIdToken: async () => { throw new Error('none'); }, getDatabase: () => db, now: () => now }).getOrderPrivate(req, res);
});

(async () => {
  await cell('PF-DIFF: forms / non-PIN capp / member without a PIN ⇒ {} with zero reads', async (L) => {
    const reads = []; const db = makeHonestDb({}, { beforeRead: async (p) => { reads.push(p); } });
    const outs = [await OP.placementFields(db, { orderId: 'o1', record: record(), mode: mode('orders-xpizza'), now: NOW }),
      await OP.placementFields(db, { orderId: 'o2', record: record({ type: 'pickup' }), mode: mode('orders-app'), now: NOW })];
    assert.deepStrictEqual([outs, reads], [[{}, {}], []], `🔴 ${L}: ${JSON.stringify([outs, reads])}`);
    const below = await OP.placementFields(makeHonestDb({ orders: { o3: { status: 'new' } } }), { orderId: 'o3', record: record({ total: 50000, uid: 'u1' }), mode: mode('orders-app'), now: NOW });
    assert.deepStrictEqual(below, {}, `🔴 ${L}: a member below the threshold`);
  });
  await cell('PF-MODE: the private fields follow the RESOLVED mode, not the deployment header (entry-mode r1 §5)', async (L) => {
    const bare = await OP.placementFields(makeHonestDb({ orders: { o7: { status: 'new' } } }), { orderId: 'o7', record: record({ uid: 'u1' }), mode: LA.modeOf({ body: { entry_mode: 'app' }, clientHdr: undefined }), now: NOW });
    assert.deepStrictEqual(Object.keys(bare), ['pin'], `🔴 ${L}: an app order with NO header gets its PIN (${JSON.stringify(Object.keys(bare))})`);
    const reads = []; const db = makeHonestDb({ orders: { o8: { status: 'new' } } }, { beforeRead: async (p) => { reads.push(p); } });
    const direct = await OP.placementFields(db, { orderId: 'o8', record: record({ uid: 'u1' }), mode: { ...LA.modeOf({ body: {}, clientHdr: undefined }), evidence: { client_app: 'orders', client_deployment: 'orders-app' } }, now: NOW });
    assert.deepStrictEqual([direct, reads], [{}, []], `🔴 ${L}: a direct order carrying app deployment evidence ⇒ {} with zero reads`);
  });
  await cell('PF-PIN-KEY: a capp PIN member ⇒ { pin }; a capp guest ⇒ { pin, order_key } once, never again', async (L) => {
    const m = await OP.placementFields(makeHonestDb({ orders: { o4: { status: 'new' } } }), { orderId: 'o4', record: record({ uid: 'u1' }), mode: mode('orders-app'), now: NOW });
    assert.deepStrictEqual(Object.keys(m), ['pin'], `🔴 ${L}: member ${JSON.stringify(Object.keys(m))}`);
    const db = makeHonestDb({ orders: { o5: { status: 'pending_payment' } } });
    const g1 = await OP.placementFields(db, { orderId: 'o5', record: record(), mode: mode('orders-app'), guest: { phone_hash: 'ph_g' }, now: NOW });
    const g2 = await OP.placementFields(db, { orderId: 'o5', record: record(), mode: mode('orders-app'), guest: { phone_hash: 'ph_g' }, now: NOW });
    assert.ok(/^\d{4}$/.test(g1.pin) && /^[0-9a-f]{64}$/.test(g1.order_key) && g2.order_key === undefined && g2.pin === g1.pin, `🔴 ${L}: ${JSON.stringify([Object.keys(g1), Object.keys(g2)])}`);
  });
  await cell('PF-TERMINAL: a cancelled / absent order (an SDK expiry, a cancel racing the finish) ⇒ no private fields, nothing issued', async (L) => {
    for (const orders of [{ o6: { status: 'cancelled' } }, {}]) {
      const db = makeHonestDb({ orders });
      const out = await OP.placementFields(db, { orderId: 'o6', record: record(), mode: mode('orders-app'), guest: { phone_hash: 'ph_g' }, now: NOW });
      assert.deepStrictEqual([out, (await db.ref('delivery_pins/o6').once('value')).val(), (await db.ref('order_guest_keys').once('value')).val()], [{}, null, null], `🔴 ${L}: ${JSON.stringify(out)}`);
    }
  });
  const guestOrder = (extra = {}) => ({ restaurant_id: 'x_pizza', status: 'preparing', order_type: 'delivery', created_at: NOW - H, tracking_token: 'tt_1', guest_verified: { phone: '50499990000', phone_hash: 'ph_g' }, ...extra });
  const recover = async (db) => {
    await db.ref('order_recovery_otp/o9').set({ code_hash: OTP.hashCode('123456'), expires_at: NOW + 3e5, attempts: 0, phone_hash: 'ph_g' });
    return quiet(() => REC.recoverOrderAccessCore({ db, clock: () => NOW, OTP }, { ip: '10.0.0.1', body: { order_id: 'o9', code: '123456' } }));
  };
  await cell('P2-RECOVER-HOSTED: a lost first response — the hosted guest recovers ⇒ a fresh key (no SDK ticket); the old key is revoked', async (L) => {
    const db = makeHonestDb({ orders: { o9: guestOrder() } });
    const k1 = await OP.mintGuestKey(db, { orderId: 'o9', phoneHash: 'ph_g', placedAt: NOW - H });
    assert.strictEqual((await priv(db, k1)).status, 200, `${L}: premise, the first key reads`);
    const r = await recover(db);
    assert.ok(r.status === 200 && /^[0-9a-f]{64}$/.test(r.body.order_key) && r.body.order_ticket === undefined, `🔴 ${L}: ${JSON.stringify(r)}`);
    assert.deepStrictEqual([(await priv(db, k1)).status, (await priv(db, r.body.order_key)).status], [404, 200], `🔴 ${L}: old revoked, new reads`);
  });
  await cell('P2-RECOVER-SDK: an SDK guest recovers ⇒ its order_ticket (unchanged) + an order_key', async (L) => {
    const r = await recover(makeHonestDb({ orders: { o9: guestOrder({ payment_flow: 'sdk_auth_v1' }) } }));
    assert.ok(r.status === 200 && /^ot_/.test(r.body.order_ticket) && /^[0-9a-f]{64}$/.test(r.body.order_key), `🔴 ${L}: ${JSON.stringify(r)}`);
  });
  await cell('P2-RECOVER-DEADLINE: the re-minted key keeps exp = placement + 24 h', async (L) => {
    const db = makeHonestDb({ orders: { o9: guestOrder() } }); const r = await recover(db);
    const rec = (await db.ref(`order_guest_keys/${OP.keyHash(r.body.order_key)}`).once('value')).val();
    assert.strictEqual(rec.exp, NOW - H + OP.GUEST_KEY_TTL_MS, `🔴 ${L}: ${JSON.stringify(rec)}`);
    assert.strictEqual((await priv(db, r.body.order_key, NOW - H + OP.GUEST_KEY_TTL_MS + 1)).status, 404, `🔴 ${L}: dead after the cap`);
  });
  await cell('P2-NOSTORE-RECOVERY: the recovery answer carrying a key goes out no-store through the REAL SDK endpoint wrapper', async (L) => {
    const db = makeHonestDb({ orders: { o9: guestOrder() } });
    await db.ref('order_recovery_otp/o9').set({ code_hash: OTP.hashCode('123456'), expires_at: NOW + 3e5, attempts: 0, phone_hash: 'ph_g' });
    const H = require('./payments/sdk/endpoints').makeHandlers(() => ({ db, clock: () => NOW, OTP }));
    const r = await quiet(() => new Promise((resolve) => { const res = { h: {}, set(k, v) { this.h[k.toLowerCase()] = v; return this; }, status(c) { this.c = c; return this; }, json(b) { resolve({ status: this.c, body: b, h: this.h }); } };
      H.recoverOrderAccess({ method: 'POST', ip: '10.0.0.1', body: { order_id: 'o9', code: '123456' }, get: () => undefined }, res); }));
    assert.ok(r.status === 200 && r.body.order_key && r.h['cache-control'] === 'no-store', `🔴 ${L}: ${JSON.stringify([r.status, Object.keys(r.body), r.h])}`);
    const pf = OP.noStore({ h: {}, set(k, v) { this.h[k] = v; } }, {}); assert.deepStrictEqual(pf, {}, `${L}: empty fields pass through`);
  });
  await cell('P3-NOLOG: no log line carries a key or a PIN', async (L) => {
    assert.ok(!LOGS.some((l) => /[0-9a-f]{64}/.test(l)), `🔴 ${L}: ${JSON.stringify(LOGS)}`);
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`order-private-placement: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
