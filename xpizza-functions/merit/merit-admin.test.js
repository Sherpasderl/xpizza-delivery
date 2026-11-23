'use strict';
// MERIT B (PLAN-merit-server-r0 §2) — the Sherpa-admin config writer: platform_admins only, authorization BEFORE any other read, the ONE
// validator, a version CAS in one transaction. Run: node merit/merit-admin.test.js
const assert = require('assert');
const { createFakeDb } = require('../merchant/_fake-db');
const A = require('./config-admin');
let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const CFG = (version) => ({ version, levels: ['base', 'ascenso', 'cumbre'], min_ratings: 10, cumbre_needs_ratings: true,
  targets: { ascenso: { orders_min: 30, rating_min: 4.2, accept: { p90_s: 600 }, paused_max_s: 14400 }, cumbre: { orders_min: 30, rating_min: 4.5, accept: { median_s: 120, p90_s: 300 }, paused_max_s: 7200 } },
  benefits: { ascenso: { badge: false, app_section: false, ranking_signal: true, priority_support: false, free_anuncio_week: false }, cumbre: { badge: true, app_section: true, ranking_signal: true, priority_support: true, free_anuncio_week: true } } });
const world = () => createFakeDb({ platform_admins: { uAdmin: true, uNot: false } });
const call = (fn, db, uid, method, body) => fn({ db, verifyIdToken: async (t) => { if (t !== 'x') throw new Error('bad'); return { uid }; } },
  { method, body, get: (h) => (h.toLowerCase() === 'authorization' ? 'Bearer x' : undefined) });
const quiet = async (f) => { const l = console.log; console.log = () => {}; try { return await f(); } finally { console.log = l; } };

(async () => {
  await cell('MA-WRITE: an admin writes version 1 over nothing, then 2 over 1; the stored node IS the config', async (L) => {
    const db = world();
    assert.deepStrictEqual((await quiet(() => call(A.setMeritConfigCore, db, 'uAdmin', 'POST', { expected_version: 0, config: CFG(1) }))).body, { version: 1 }, L);
    assert.deepStrictEqual((await quiet(() => call(A.setMeritConfigCore, db, 'uAdmin', 'POST', { expected_version: 1, config: CFG(2) }))).status, 200, L);
    assert.deepStrictEqual(db.get(A.PATH), CFG(2), L);
    assert.deepStrictEqual((await call(A.getMeritConfigCore, db, 'uAdmin', 'GET')).body, { config: CFG(2), valid: true }, `${L}: the read`);
  });
  await cell('MA-AUTH: a non-admin / a customer token is refused BEFORE the config is read or written', async (L) => {
    const db = world(); const log = [];
    const spy = { ref: (p) => { log.push(p); return db.ref(p); } };
    const r = await call(A.setMeritConfigCore, spy, 'uNot', 'POST', { expected_version: 0, config: CFG(1) });
    assert.deepStrictEqual([r.status, log], [403, ['platform_admins/uNot']], `${L}: only the admin flag was read`);
    const c = await A.setMeritConfigCore({ db: spy, verifyIdToken: async () => ({ uid: 'uAdmin', customer: true }) }, { method: 'POST', body: {}, get: () => 'Bearer x' });
    assert.strictEqual(c.status, 403, `${L}: customer`);
    assert.strictEqual(db.get(A.PATH), null, L);
  });
  await cell('MA-CAS: a stale expected_version ⇒ 409 version_conflict, nothing written; the version must be expected + 1', async (L) => {
    const db = world();
    await quiet(() => call(A.setMeritConfigCore, db, 'uAdmin', 'POST', { expected_version: 0, config: CFG(1) }));
    const r = await call(A.setMeritConfigCore, db, 'uAdmin', 'POST', { expected_version: 0, config: CFG(1) });
    assert.deepStrictEqual([r.status, r.body.error], [409, 'version_conflict'], L);
    assert.strictEqual((await call(A.setMeritConfigCore, db, 'uAdmin', 'POST', { expected_version: 1, config: CFG(3) })).body.field, 'config.version', L);
    assert.strictEqual(db.get(A.PATH).version, 1, L);
  });
  await cell('MA-VALIDATE: an invalid config (Cumbre laxer than Ascenso) ⇒ 400 with the problem, nothing written', async (L) => {
    const db = world(); const c = CFG(1); c.targets.cumbre.rating_min = 4.0;
    const r = await call(A.setMeritConfigCore, db, 'uAdmin', 'POST', { expected_version: 0, config: c });
    assert.deepStrictEqual([r.status, r.body.field], [400, 'config'], L);
    assert.strictEqual(db.get(A.PATH), null, L);
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`merit-admin: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
