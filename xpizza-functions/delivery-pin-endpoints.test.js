'use strict';
// V-6 PIN endpoints (delivery-pin-endpoints.js) over the honest RTDB model with a REAL issued PIN and the real cores:
//   V6-E-AUTH      verify / state: no token, a bad token, a handheld token, svc-assigner, a deactivated driver ⇒ 401; nothing written
//   V6-E-VERIFY    the task owner verifies (200), then state reads «cleared»; responses are no-store and never carry the PIN
//   V6-E-OVERRIDE  a dispatcher clears (200, audited by its uid); the recon secret ⇒ 403; a non-dispatcher ⇒ its auth code
//   V6-E-LOGS      no log line carries the PIN, the order id or a uid
// Run: node delivery-pin-endpoints.test.js
const assert = require('assert');
const { makeHonestDb } = require('./_honest-rtdb-model');
const DP = require('./delivery-pin');
const { makePinEndpoints } = require('./delivery-pin-endpoints');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const LOGS = []; const quiet = async (fn) => { const o = { log: console.log, warn: console.warn, error: console.error }; for (const k of Object.keys(o)) console[k] = (...a) => LOGS.push(a.map(String).join(' ')); try { return await fn(); } finally { Object.assign(console, o); } };
const TOK = { t_drv: { uid: 'drv_a' }, t_hh: { uid: 'drv_a', handheld: true }, t_svc: { uid: 'svc-assigner' }, t_off: { uid: 'drv_off' }, t_other: { uid: 'drv_b' } };
const getAuth = () => ({ verifyIdToken: async (t) => { if (!TOK[t]) throw new Error('bad'); return TOK[t]; } });
const call = (h, method, { tok, body = {}, query = {} } = {}) => quiet(() => new Promise((resolve) => {
  const headers = {}; const req = { method, body, query, get: (k) => (k.toLowerCase() === 'authorization' && tok ? `Bearer ${tok}` : undefined) };
  const res = { set(k, v) { headers[k.toLowerCase()] = v; return this; }, status(c) { this.c = c; return this; }, json(b) { resolve({ status: this.c, body: b, headers }); } };
  h(req, res);
}));
async function world() {
  const db = makeHonestDb({ orders: { o9: { restaurant_id: 'x_pizza', status: 'out_for_delivery' } }, tasks: { o9_delivery: { assigned_driver_id: 'drv_a', status: 'accepted', assigned_at: 100 } },
    driver_accounts: { drv_a: {}, drv_off: { deactivated: true } }, dispatchers: { disp_1: true }, platform_config: { delivery_pin: { enforce_rids: { x_pizza: true } } } });
  const rec = await DP.issuePinIfAbsent(db, 'o9', { owner_uid: 'u1', now: 1 });
  const E = makePinEndpoints({ getAuth, getDatabase: () => db, now: () => 5, authorizeDispatcher: async (req) => { const h = req.get('authorization') || ''; if (h === 'Bearer RECON') return { ok: true, byKind: 'recon_secret', uid: null }; if (h === 'Bearer t_disp') return { ok: true, uid: 'disp_1' }; return { ok: false, code: 403 }; } });
  return { db, rec, E };
}

(async () => {
  await cell('V6-E-AUTH: no / bad / handheld / svc-assigner / deactivated ⇒ 401, nothing written', async (L) => {
    const { db, rec, E } = await world(); const before = JSON.stringify((await db.ref('delivery_pins/o9').once('value')).val());
    for (const tok of [undefined, 'nope', 't_hh', 't_svc', 't_off']) {
      const v = await call(E.verifyDeliveryPin, 'POST', { tok, body: { order_id: 'o9', pin: rec.pin } }); const s = await call(E.deliveryPinState, 'GET', { tok, query: { order_id: 'o9' } });
      assert.deepStrictEqual([v.status, s.status], [401, 401], `🔴 ${L}: ${tok}`);
    }
    assert.strictEqual(JSON.stringify((await db.ref('delivery_pins/o9').once('value')).val()), before, `🔴 ${L}: nothing written`);
  });
  await cell('V6-E-VERIFY: the task owner verifies; state then reads cleared; no-store; never the PIN', async (L) => {
    const { rec, E } = await world();
    const s0 = await call(E.deliveryPinState, 'GET', { tok: 't_drv', query: { order_id: 'o9' } });
    const v = await call(E.verifyDeliveryPin, 'POST', { tok: 't_drv', body: { order_id: 'o9', pin: rec.pin } });
    const s1 = await call(E.deliveryPinState, 'GET', { tok: 't_drv', query: { order_id: 'o9' } });
    assert.deepStrictEqual([s0.body.state, v.status, s1.body.state, v.headers['cache-control']], ['open', 200, 'cleared', 'no-store'], `🔴 ${L}: ${JSON.stringify([s0, v, s1])}`);
    assert.ok(![s0, v, s1].some((r) => JSON.stringify(r.body).includes(rec.pin)), `🔴 ${L}: never the PIN`);
    const o = await call(E.verifyDeliveryPin, 'POST', { tok: 't_other', body: { order_id: 'o9', pin: rec.pin } });
    assert.strictEqual(o.status, 403, `🔴 ${L}: another driver`);
  });
  await cell('V6-E-OVERRIDE: a dispatcher clears (audited by its uid); the recon secret ⇒ 403; others ⇒ their auth code', async (L) => {
    const { db, E } = await world();
    const r = await call(E.overrideDeliveryPin, 'POST', { tok: 'RECON', body: { order_id: 'o9', reason: 'no_contesta' } });
    const x = await call(E.overrideDeliveryPin, 'POST', { tok: 't_drv', body: { order_id: 'o9', reason: 'no_contesta' } });
    const d = await call(E.overrideDeliveryPin, 'POST', { tok: 't_disp', body: { order_id: 'o9', reason: 'no_contesta' } });
    assert.deepStrictEqual([r.status, x.status, d.status, (await db.ref('delivery_pins/o9/cleared/by').once('value')).val()], [403, 403, 200, 'disp_1'], `🔴 ${L}: ${JSON.stringify([r, x, d])}`);
  });
  await cell('V6-E-LOGS: no log line carries the PIN, the order id or a uid', async (L) => {
    assert.ok(LOGS.length >= 3, `${L}: premise (${LOGS.length})`);
    assert.deepStrictEqual(LOGS.filter((l) => /o9|drv_a|drv_b|disp_1|u1/.test(l)), [], `🔴 ${L}: ${JSON.stringify(LOGS)}`);
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`delivery-pin-endpoints: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
