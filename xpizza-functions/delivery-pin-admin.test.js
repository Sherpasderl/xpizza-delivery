'use strict';
// V-6 the PIN setting (PLAN-capp-v6-gaps-r4 V-6 «Setting»): written in the portal's Sherpa-admin area by an admin-only callable that reuses
// the Envío gate admit() (delivery/pricing-admin-core.js) with a CAS on the node, like the delivery-fee table.
//   V6-S-SETTING  an admin write moves the threshold (readPinConfig sees it); a non-admin is refused; a stale expected_version ⇒ 409;
//                 malformed values ⇒ 400 and nothing written
// Run: node delivery-pin-admin.test.js
const assert = require('assert');
const { makeHonestDb } = require('./_honest-rtdb-model');
const DP = require('./delivery-pin');
const { makePinAdmin } = require('./delivery-pin-admin');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const TOK = { t_admin: { uid: 'adm_1' }, t_staff: { uid: 'staff_1' }, t_cust: { uid: 'c_1', customer: true } };
const call = (h, method, tok, body = {}) => new Promise((resolve) => {
  const req = { method, body, query: {}, get: (k) => (k.toLowerCase() === 'authorization' && tok ? `Bearer ${tok}` : undefined) };
  const res = { set() { return this; }, status(c) { this.c = c; return this; }, json(b) { resolve({ status: this.c, body: b }); } };
  h(req, res);
});
(async () => {
  await cell('V6-S-SETTING: an admin moves the threshold (CAS); non-admin / customer refused; stale version ⇒ 409; malformed ⇒ 400', async (L) => {
    const db = makeHonestDb({ platform_admins: { adm_1: true } });
    const A = makePinAdmin({ verifyIdToken: async (t) => { if (!TOK[t]) throw new Error('bad'); return TOK[t]; }, getDatabase: () => db, now: () => 7 });
    const g0 = await call(A.getDeliveryPinConfig, 'GET', 't_admin');
    assert.deepStrictEqual([g0.status, g0.body.config.min_food_cents, g0.body.version], [200, 150000, 0], `🔴 ${L}: ${JSON.stringify(g0)}`);
    const w = await call(A.setDeliveryPinConfig, 'POST', 't_admin', { expected_version: 0, min_food_cents: 90000, enforce_rids: { x_pizza: true } });
    assert.deepStrictEqual([w.status, (await DP.readPinConfig(db)).cfg.min_food_cents, DP.pinEnforced((await DP.readPinConfig(db)).cfg, 'x_pizza')], [200, 90000, true], `🔴 ${L}: ${JSON.stringify(w)}`);
    const before = JSON.stringify((await db.ref('platform_config/delivery_pin').once('value')).val());
    const stale = await call(A.setDeliveryPinConfig, 'POST', 't_admin', { expected_version: 0, min_food_cents: 1 });
    const staff = await call(A.setDeliveryPinConfig, 'POST', 't_staff', { expected_version: 1, min_food_cents: 1 });
    const cust = await call(A.setDeliveryPinConfig, 'POST', 't_cust', { expected_version: 1, min_food_cents: 1 });
    const bad = [];
    for (const b of [{ min_food_cents: -1 }, { min_food_cents: 'x' }, { max_attempts: 2 }, { max_attempts: 11 }, { enforce_all: 'yes' }, { enforce_rids: { 'a/b': true } }, { enforce_rids: { x_pizza: false } }, { surprise: 1 }]) bad.push((await call(A.setDeliveryPinConfig, 'POST', 't_admin', { expected_version: 1, ...b })).status);
    assert.deepStrictEqual([stale.status, staff.status, cust.status, bad], [409, 403, 403, [400, 400, 400, 400, 400, 400, 400, 400]], `🔴 ${L}: ${JSON.stringify([stale, staff, cust, bad])}`);
    assert.strictEqual(JSON.stringify((await db.ref('platform_config/delivery_pin').once('value')).val()), before, `🔴 ${L}: nothing written by the refusals`);
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`delivery-pin-admin: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
