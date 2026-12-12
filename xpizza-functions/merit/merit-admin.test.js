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
    const { history, ...stored } = db.get(A.PATH);
    assert.deepStrictEqual(stored, CFG(2), `${L}: the stored node minus its audit history IS the config`);
    assert.deepStrictEqual(history.map((h) => [h.actor_uid, h.prev_version, h.new_version]), [['uAdmin', 1, 2], ['uAdmin', 0, 1]], `${L}: the audit history, newest first`);
    const g = (await call(A.getMeritConfigCore, db, 'uAdmin', 'GET')).body;
    assert.deepStrictEqual([g.config, g.valid, g.history.length], [CFG(2), true, 2], `${L}: the read (config without history + the history)`);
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
  // r1 P1-2: a verified uid that is not path-safe ALIASES platform_admins/<admin> (`uAdmin/` ≡ `uAdmin`) — refused 403 on BOTH
  // endpoints before ANY ref is built (the ONE rule: access/membership isPathUid; a space is a legitimate uid character)
  await cell('MA-ALIAS: GET and SET refuse an aliasing uid before any read; a path-safe admin is admitted', async (L) => {
    // the control-character cases (\u0000, \u007f) join when this branch is rebased onto asm13: the validator's control-char fix is
    // uid-path's (access/membership.js isPathUid, Codex #274), one source — not copied here (PLAN-5f-merit-rebase-r5, rebase note)
    for (const bad of ['uAdmin/', 'uAdmin/x', 'uAd.min', 'uAd#min', 'uAd$min', 'uAd[min', 'uAd]min']) {
      const db = world(); const log = []; const spy = { ref: (p) => { log.push(p); return db.ref(p); } };
      const g = await call(A.getMeritConfigCore, spy, bad, 'GET');
      const w = await call(A.setMeritConfigCore, spy, bad, 'POST', { expected_version: 0, config: CFG(1) });
      assert.deepStrictEqual([g.status, w.status, log], [403, 403, []], `${L}: ${JSON.stringify(bad)} (get ${g.status}, set ${w.status}, read ${log.join(',')})`);
    }
    // the space-bearing admin (accepted) joins at the asm13 rebase too — main's isPathUid still refuses \s (uid-path fixes it)
    assert.strictEqual((await call(A.getMeritConfigCore, world(), 'uAdmin', 'GET')).status, 200, `${L}: a path-safe admin still reads`);
  });
  // r1 P3: a version must stay safely incrementable — Number.isSafeInteger and a bound, for the requested AND the stored version
  await cell('MA-VERSION-BOUND: an unsafe or out-of-bound expected_version is refused; an unsafe stored version reads as 0 (recoverable)', async (L) => {
    for (const ev of [2 ** 53, 2 ** 53 - 1, 1e9, -1, 1.5]) {
      const r = await call(A.setMeritConfigCore, world(), 'uAdmin', 'POST', { expected_version: ev, config: CFG(2) });
      assert.deepStrictEqual([r.status, r.body.field], [400, 'expected_version'], `${L}: expected_version ${ev}`);
    }
    const db = createFakeDb({ platform_admins: { uAdmin: true }, platform_config: { merit: { ...CFG(1), version: 2 ** 53 } } });
    assert.strictEqual((await quiet(() => call(A.setMeritConfigCore, db, 'uAdmin', 'POST', { expected_version: 0, config: CFG(1) }))).status, 200, `${L}: recover over an unsafe stored version`);
  });
  // r1 S1: the Admin SDK's first transaction call sees the CACHED value (null on a cold instance); returning undefined there aborts
  // WITHOUT asking the server — every save at expected_version ≥ 1 would be a false 409 (the manual-factura emulator lesson)
  await cell('MA-COLD: on a cold instance a save over a stored v1 commits (no abort on the speculative null pass)', async (L) => {
    const { makeHonestDb } = require('../_honest-rtdb-model');
    const db = makeHonestDb({ platform_admins: { uAdmin: true }, platform_config: { merit: CFG(1) } });
    const r = await quiet(() => call(A.setMeritConfigCore, db, 'uAdmin', 'POST', { expected_version: 1, config: CFG(2) }));
    assert.deepStrictEqual([r.status, (await db.ref(A.PATH).once('value')).val().version], [200, 2], `${L}: got ${r.status} ${JSON.stringify(r.body)}`);
    const s = await call(A.setMeritConfigCore, makeHonestDb({ platform_admins: { uAdmin: true }, platform_config: { merit: CFG(1) } }), 'uAdmin', 'POST', { expected_version: 0, config: CFG(1) });
    assert.deepStrictEqual([s.status, s.body.error], [409, 'version_conflict'], `${L}: a real stale save is still a conflict`);
  });
  // r1 P2-4: logs carry allowlisted codes only — never an exception message, never the actor
  await cell('ML-LOG: a failed request logs {fn, code} only; a config save logs {version} only (sentinels never appear)', async (L) => {
    const SENT = ['SENTINEL_UID_9f3', '+50499990000', 's3cr3t@x.hn', 'eyJhbGciOiJSUzI1NiJ9.SENTINEL'];
    const lines = []; const cap = (...a) => lines.push(a.map(String).join(' '));
    const [o1, o2, o3] = [console.log, console.warn, console.error]; console.log = cap; console.warn = cap; console.error = cap;
    try {
      const db = createFakeDb({ platform_admins: { [SENT[0]]: true } });
      await call(A.setMeritConfigCore, db, SENT[0], 'POST', { expected_version: 0, config: CFG(1) });
      const { handler } = require('./http');   // the HTTP wrapper: a core that throws a sentinel-laden error
      const res = { status(c) { this.c = c; return this; }, json(b) { this.b = b; return this; } };
      await handler('getMerchantLevel', async () => { const e = new Error(`boom ${SENT.join(' ')}`); e.code = 'PERMISSION_DENIED'; throw e; }, () => ({}))({}, res);
    } finally { console.log = o1; console.warn = o2; console.error = o3; }
    const all = lines.join('\n');
    for (const x of SENT) assert.ok(!all.includes(x), `${L}: ${x} leaked into a log line:\n${all}`);
    assert.ok(/merit_config_set \{"version":1\}/.test(all) && /merit_http_failed \{"fn":"getMerchantLevel","code":"permission_denied"\}/.test(all), `${L}: the coded lines\n${all}`);
  });
  await cell('ML-HISTORY: the history is bounded (20, newest first), a malformed history is reset, a submitted history is refused', async (L) => {
    const db = world();
    for (let v = 1; v <= 22; v += 1) await quiet(() => call(A.setMeritConfigCore, db, 'uAdmin', 'POST', { expected_version: v - 1, config: CFG(v) }));
    const h = db.get(A.PATH).history;
    assert.deepStrictEqual([h.length, h[0].new_version, h[19].new_version], [20, 22, 3], `${L}: bound + order`);
    const bad = createFakeDb({ platform_admins: { uAdmin: true }, platform_config: { merit: { ...CFG(1), history: [{ actor_uid: 'a/b', prev_version: 0, new_version: 1, at: 1 }] } } });
    await quiet(() => call(A.setMeritConfigCore, bad, 'uAdmin', 'POST', { expected_version: 1, config: CFG(2) }));
    assert.strictEqual(bad.get(A.PATH).history.length, 1, `${L}: the malformed history was reset, not carried`);
    const r = await call(A.setMeritConfigCore, world(), 'uAdmin', 'POST', { expected_version: 0, config: { ...CFG(1), history: [] } });
    assert.deepStrictEqual([r.status, r.body.field], [400, 'config'], `${L}: a submitted history is not config`);
  });
  // Codex #280: the two remaining boundaries — the SHARED identity loader (restaurant-config getIdentity, called by the nightly through
  // loadSchedule) and the SCHEDULED function's own catch — log codes only; sentinels in the thrown message never reach a log line
  const capture = async (f) => { const lines = []; const cap = (...a) => lines.push(a.map(String).join(' ')); const [o1, o2, o3] = [console.log, console.warn, console.error];
    console.log = cap; console.warn = cap; console.error = cap; try { await f(); } catch (_) { /* the loader fails closed: expected */ } finally { console.log = o1; console.warn = o2; console.error = o3; } return lines.join('\n'); };
  const SENT = ['SENTINEL_PATH_restaurants/x/identity', '+50499990000', 's3cr3t@x.hn'];
  await cell('ML-LOADER: the REAL identity loader logs its read failure as a code, never the message', async (L) => {
    const RC = require('../restaurant-config');
    const db = { ref: () => ({ once: async () => { const e = new Error(`boom ${SENT.join(' ')}`); e.code = 'PERMISSION_DENIED'; throw e; } }) };
    const out = await capture(() => RC.getIdentity(db, 'tb_sentinel_rid', 1));
    for (const x of SENT) assert.ok(!out.includes(x), `🔴 ML-LOADER: ${x} leaked:\n${out}`);
    assert.ok(/reason=read_error:PERMISSION_DENIED/.test(out), `🔴 ML-LOADER: the coded reason\n${out}`);
  });
  await cell('ML-SCHED: the scheduled boundary logs {code} and never rethrows the raw error to the scheduler', async (L) => {
    const { scheduled } = require('./http');
    let thrown = null;
    const out = await capture(async () => { try { await scheduled('merit_nightly', async () => { const e = new Error(`lease ${SENT.join(' ')}`); throw e; })(); } catch (e) { thrown = e; } });
    assert.strictEqual(thrown, null, '🔴 ML-SCHED: nothing is rethrown to the scheduler');
    for (const x of SENT) assert.ok(!out.includes(x), `🔴 ML-SCHED: ${x} leaked:\n${out}`);
    assert.ok(/merit_nightly_failed \{"code":"internal"\}/.test(out), `🔴 ML-SCHED: the coded line\n${out}`);
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`merit-admin: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
