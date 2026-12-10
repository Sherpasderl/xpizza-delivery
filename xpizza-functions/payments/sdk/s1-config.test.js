'use strict';
// PLAN-capp-S1-admission r4 §2.4.2 / §2.5 (+ advisor 12-05: the alert is raised ONLY at the very start of sweepSdkPayments) — the mode ⇔
// namespace pairing, THE classifier over the REAL defineSecret param, the create-once config alert, fail-closed handlers with no sweep,
// and the Sherpa-admin readiness read + its gate. Run: node payments/sdk/s1-config.test.js
const assert = require('assert');
const http = require('http');
const express = require('express');
const { makeHonestDb } = require('../../_honest-rtdb-model');
const { defineSecret } = require('firebase-functions/params');

let pass = 0; const fails = [];
const cell = async (L, fn) => { try { await fn(L); pass += 1; console.log(`  ✓ ${L}`); } catch (e) { fails.push(L); console.log(`  ✗ ${L}: ${String((e && e.message) || e).split('\n')[0]}`); } };
const fresh = (rel) => { delete require.cache[require.resolve(rel)]; return require(rel); };
const AD = () => require('./pixelpay-adapter');
const GOOD = { mode: 'production', namespace: 'prod', endpoint: 'https://pay.example.hn', app_url: 'https://app.example.hn', key_id: 'k1', auth_hash: 'h1', secret: 's1', merchant_email: 'owner@example.hn', gw_token: null };
const J = (o) => JSON.stringify(o);
const withEnv = async (name, value, fn) => {
  const had = Object.prototype.hasOwnProperty.call(process.env, name); const was = process.env[name];
  if (value === undefined) delete process.env[name]; else process.env[name] = value;
  try { return await fn(); } finally { if (had) process.env[name] = was; else delete process.env[name]; }
};
const T0 = 1_700_000_000_000;

(async () => {
  // ═══ S1-9: the pairing ═══
  await cell('S1-9: production only with prod; sandbox with sandbox | staging', async () => {
    const table = [['production', 'prod', true], ['production', 'staging', false], ['production', 'sandbox', false], ['sandbox', 'prod', false], ['sandbox', 'staging', true], ['sandbox', 'sandbox', true]];
    for (const [mode, namespace, okk] of table) assert.strictEqual(!!AD().parseConfig(J({ ...GOOD, mode, namespace })), okk, `S1-9: production only with prod (${mode}/${namespace})`);
  });

  // ═══ S1-10: the classifier from the REAL param ═══
  const P = defineSecret('S1_TEST_SDK_CFG');
  await cell('S1-10: only the exact placeholder is silent; every state classified', async () => {
    const H = require('./config-health');
    const at = (v) => withEnv(P.name, v, async () => H.classifyConfig(H.readSecretResult(P)).reason);
    assert.strictEqual(await at(undefined), 'missing', 'S1-10: unset ⇒ missing');
    assert.strictEqual(await at(''), 'empty', 'S1-10: empty');
    assert.strictEqual(await at(J({ mode: 'off' })), 'off', 'S1-10: only the exact placeholder is silent');
    assert.strictEqual(await at('{ "mode" : "off" }'), 'off', 'S1-10: the placeholder with spaces');
    assert.strictEqual(await at(J({ mode: 'off', x: 1 })), 'malformed', 'S1-10: only the exact placeholder is silent (an extra key)');
    assert.strictEqual(await at(J({ mode: 'OFF' })), 'malformed', 'S1-10: only the exact placeholder is silent (case)');
    assert.strictEqual(await at('not json'), 'malformed', 'S1-10: malformed');
    assert.strictEqual(await at(J({ ...GOOD, namespace: 'sandbox' })), 'malformed', 'S1-10: a pairing failure is malformed');
    assert.strictEqual(await at(J(GOOD)), 'ok', 'S1-10: valid');
    // a throwing read of the env boundary
    const realEnv = process.env;
    process.env = new Proxy(realEnv, { get: (t, k) => { if (k === P.name) throw new Error('boom'); return t[k]; } });
    try { assert.strictEqual(H.classifyConfig(H.readSecretResult(P)).reason, 'unreadable', 'S1-10: a throwing read ⇒ unreadable'); } finally { process.env = realEnv; }
  });
  await cell('S1-10b: absence survives the reader (the real SecretParam collapses it)', async () => {
    const H = require('./config-health');
    await withEnv(P.name, undefined, async () => {
      const warn = console.warn; const lg = []; console.warn = (...a) => lg.push(a.join(' '));
      let v; try { v = P.value(); } finally { console.warn = warn; }
      assert.strictEqual(v, '', 'premise: SecretParam.value() turns «not bound» into ""');
      assert.deepStrictEqual(H.readSecretResult(P), { state: 'absent' }, 'S1-10b: absence survives the reader');
    });
  });
  await cell('S1-10c: the runtime reads through the same classifier', async () => {
    const deps = fresh('./deps');
    const of = (v) => withEnv('SDK_PP_CONFIG', v, async () => { const d = deps.productionDeps({}); return [d.configReason, d.ppNamespace]; });
    assert.deepStrictEqual(await of(undefined), ['missing', 'unconfigured'], 'S1-10c: missing');
    assert.deepStrictEqual(await of(J({ mode: 'off' })), ['off', 'unconfigured'], 'S1-10c: off');
    assert.deepStrictEqual(await of(J({ ...GOOD, namespace: 'staging' })), ['malformed', 'unconfigured'], 'S1-10c: a pairing failure stays unconfigured');
    assert.deepStrictEqual(await of(J(GOOD)), ['ok', 'prod'], 'S1-10c: ok');
  });

  // ═══ S1-11: the alert (sweeper-only, advisor 12-05) ═══
  const sweepWorld = () => { const db = makeHonestDb({}, { now: () => T0 }); return db; };
  const sweepWith = async (cfgRaw, db = sweepWorld()) => withEnv('SDK_PP_CONFIG', cfgRaw, async () => {
    fresh('./config-health'); const deps = fresh('./deps').productionDeps(db);
    await fresh('./sweeper').sweepSdkPayments({ ...deps, clock: () => T0 });
    return db;
  });
  await cell('S1-11: the config alert carries the reason only; one record per reason', async () => {
    const db = await sweepWith('not json');
    const alerts = (await db.ref('dispatcher_alerts').once('value')).val() || {};
    assert.deepStrictEqual(Object.keys(alerts), ['sdkpay_config_unparsed_malformed'], 'S1-11: one record per reason');
    assert.deepStrictEqual(alerts.sdkpay_config_unparsed_malformed, { type: 'payment_sdk_config_unparsed', detail: { reason: 'malformed' }, created_at: T0 }, 'S1-11: the config alert carries the reason only');
    // a second sweep on the same instance, and on a fresh instance: still ONE record
    await withEnv('SDK_PP_CONFIG', 'not json', async () => fresh('./sweeper').sweepSdkPayments({ ...require('./deps').productionDeps(db), clock: () => T0 + 1 }));
    await sweepWith('not json', db);
    assert.strictEqual(Object.keys((await db.ref('dispatcher_alerts').once('value')).val()).length, 1, 'S1-11: create-once across sweeps and instances');
    for (const [raw, label] of [[J(GOOD), 'ok'], [J({ mode: 'off' }), 'off']]) {
      const d2 = await sweepWith(raw);
      assert.strictEqual((await d2.ref('dispatcher_alerts').once('value')).val(), null, `S1-11: ${label} writes nothing`);
    }
    const d3 = await sweepWith(undefined);
    assert.ok((await d3.ref('dispatcher_alerts/sdkpay_config_unparsed_missing').once('value')).exists(), 'S1-11: missing alerts');
  });
  await cell('S1-11b: a bad config alerts on a sweep with nothing due', async () => {
    const db = sweepWorld();
    assert.strictEqual((await db.ref('payment_sdk_due').once('value')).val(), null, 'premise: the queue is empty');
    await sweepWith('', db);
    assert.ok((await db.ref('dispatcher_alerts/sdkpay_config_unparsed_empty').once('value')).exists(), 'S1-11b: a bad config alerts on a sweep with nothing due');
  });
  await cell('S1-11c: a malformed config fails closed with no sweep (and no alert)', async () => {
    await withEnv('SDK_PP_CONFIG', J({ ...GOOD, mode: 'sandbox', namespace: 'prod' }), async () => {
      const db = sweepWorld();
      const d = fresh('./deps').productionDeps(db);
      await new Promise((r) => setImmediate(r)); await new Promise((r) => setTimeout(r, 20));   // any stray alert write lands
      assert.deepStrictEqual([d.configReason, d.ppNamespace, d.ppMode], ['malformed', 'unconfigured', 'off'], 'S1-11c: a malformed config fails closed with no sweep');
      assert.strictEqual((await db.ref('dispatcher_alerts').once('value')).val(), null, 'S1-11c: no alert outside the sweeper');
    });
  });
  await cell('S1-11d: alertOnce keeps its keys and records', async () => {
    const db = makeHonestDb({});
    const C = require('./coordinator');
    const deps = { db, clock: () => T0 };
    await C.alertOnce(deps, 'stuck', 'sdk_o1', { a: 1 }, 'x2');
    await C.alertOnce(deps, 'stuck', 'sdk_o2');
    assert.deepStrictEqual((await db.ref('dispatcher_alerts').once('value')).val(), {
      sdkpay_stuck_sdk_o1_x2: { type: 'payment_sdk_stuck', detail: { orderId: 'sdk_o1', a: 1 }, created_at: T0 },
      sdkpay_stuck_sdk_o2: { type: 'payment_sdk_stuck', detail: { orderId: 'sdk_o2' }, created_at: T0 },
    }, 'S1-11d: alertOnce keeps its keys and records');
  });

  // ═══ S1-12: readiness ═══
  const TOK = { tk_admin: { uid: 'u_admin_01' }, tk_staff: { uid: 'u_staff_01' }, tk_customer: { uid: 'u_admin_01', customer: true } };
  const verifyIdToken = async (t) => { if (TOK[t]) return { ...TOK[t] }; throw new Error('bad'); };
  const readyWorld = (over = {}) => makeHonestDb({ platform_admins: { u_admin_01: true }, platform_config: { sdk_pay: { available: true, restaurants: { tb_rest: true }, admit_mode: 'restricted', admit_uids: ['u_op_01'] } }, ...over });
  const META = { name: 'projects/123456/secrets/SDK_PP_CONFIG/versions/7', state: 'ENABLED', createTime: '2026-12-05T00:00:00Z' };
  const readyCall = async (db, headers, { secretMeta = async () => META, method = 'GET' } = {}) => {
    const H = require('./config-health'); const real = H.readSecretResult; let secretReads = 0; let metaReads = 0;
    H.readSecretResult = (...a) => { secretReads += 1; return real(...a); };
    try {
      const EP = require('./endpoints');
      const h = EP.makeHandlers(() => ({ db, clock: () => T0, verifyIdToken, secretMeta: async () => { metaReads += 1; return secretMeta(); } })).sdkConfigReadiness;
      const r = await httpCall(h, { method, headers });
      return { ...r, secretReads, metaReads };
    } finally { H.readSecretResult = real; }
  };
  await cell('S1-12: readiness is Sherpa-admin only, before any secret read', async () => {
    await withEnv('SDK_PP_CONFIG', J(GOOD), async () => {
      const lookupDown = { ref: (p) => { if (String(p).startsWith('platform_admins')) return { once: async () => { throw new Error('down'); } }; return readyWorld().ref(p); } };
      for (const [label, db, h, st] of [['no credential', readyWorld(), {}, 401], ['a bad token', readyWorld(), { authorization: 'Bearer nope' }, 401], ['a customer token', readyWorld(), { authorization: 'Bearer tk_customer' }, 403], ['not an admin', readyWorld(), { authorization: 'Bearer tk_staff' }, 403], ['the admin lookup failed', lookupDown, { authorization: 'Bearer tk_admin' }, 503]]) {
        const r = await readyCall(db, h);
        assert.strictEqual(r.status, st, `S1-12: readiness is Sherpa-admin only (${label})`);
        assert.deepStrictEqual([r.secretReads, r.metaReads], [0, 0], `S1-12: refused before any secret read (${label})`);
      }
      const ok = await readyCall(readyWorld(), { authorization: 'Bearer tk_admin' });
      assert.strictEqual(ok.status, 200);
      assert.strictEqual(ok.headers['cache-control'], 'no-store', 'S1-12: no-store');
      assert.deepStrictEqual(ok.json, { parsed: true, reason: 'ok', mode: 'production', namespace: 'prod', latest_version: 7, latest_state: 'ENABLED', admission: 'operator_only' }, 'S1-12: the exact key set');
      assert.ok(!ok.text.includes('s1') && !ok.text.includes('owner@') && !ok.text.includes('u_op_01'), 'S1-12: no secret field, no list');
      for (const [label, meta] of [['403 before the grant', async () => { throw Object.assign(new Error('403'), { response: { status: 403 } }); }], ['an unparsable answer', async () => ({ name: 'weird', state: 'ENABLED' })], ['an unknown state', async () => ({ ...META, state: 'PENDING' })]]) {
        const r = await readyCall(readyWorld(), { authorization: 'Bearer tk_admin' }, { secretMeta: meta });
        assert.deepStrictEqual([r.status, r.json.latest_version, r.json.latest_state], [200, null, null], `S1-12: unknown metadata ⇒ null (${label})`);
      }
    });
    await withEnv('SDK_PP_CONFIG', 'nope', async () => {
      const r = await readyCall(readyWorld(), { authorization: 'Bearer tk_admin' });
      assert.deepStrictEqual([r.json.parsed, r.json.reason, r.json.mode, r.json.namespace], [false, 'malformed', null, null], 'S1-12: unparsed ⇒ no mode / namespace');
    });
  });
  // Codex #698 P2-3: the REAL exported function (functions.js → its own deps → endpoints), NO injected handler deps. Only the platform
  // boundary is replaced: the database (the same honest world) and Auth (the SAME token table as S1-12: an unknown token is rejected).
  // Every secret read is counted: a SecretParam's value() (any secret) and the readiness classifier's read of SDK_PP_CONFIG
  await cell('S1-12x: the REAL export refuses before any secret read', async () => {
    const H = require('./config-health'); const SP = Object.getPrototypeOf(require('./secrets').SDK_PP_CONFIG);
    const realValue = SP.value; const realRead = H.readSecretResult; let reads = [];
    SP.value = function value() { reads.push(this.name); return realValue.call(this); };
    H.readSecretResult = (p) => { reads.push(`classify:${p && p.name}`); return realRead(p); };
    const ADB = require('firebase-admin/database'); const AAU = require('firebase-admin/auth'); const gd = ADB.getDatabase; const ga = AAU.getAuth;
    const world = readyWorld(); ADB.getDatabase = () => world; AAU.getAuth = () => ({ verifyIdToken });
    try {
      await withEnv('SDK_PP_CONFIG', J(GOOD), () => withEnv('SDK_OTP_SENDER', J({ instance_id: 'i1', token: 't1' }), async () => {
        reads = []; require('./secrets').SDK_OTP_SENDER.value(); H.readSecretResult(require('./secrets').SDK_PP_CONFIG);
        assert.deepStrictEqual(reads, ['SDK_OTP_SENDER', 'classify:SDK_PP_CONFIG'], 'premise: the counter sees both kinds of secret read');
        const fn = fresh('./functions').sdkConfigReadiness;
        for (const [label, headers, st] of [['no credential', {}, 401], ['a bad token', { authorization: 'Bearer nope' }, 401], ['a customer token', { authorization: 'Bearer tk_customer' }, 403], ['not an admin', { authorization: 'Bearer tk_staff' }, 403]]) {
          reads = [];
          const r = await httpCall(fn, { headers });
          assert.strictEqual(r.status, st, `S1-12x: the REAL export answers ${st} (${label})`);
          assert.deepStrictEqual(reads, [], `S1-12x: the REAL export refuses before any secret read (${label}: read ${reads.join(', ')})`);
        }
      }));
    } finally { SP.value = realValue; H.readSecretResult = realRead; ADB.getDatabase = gd; AAU.getAuth = ga; }
  });
  await cell('S1-12b: readiness requires parsed config and the printed version', async () => {
    const { readinessGate } = require('./config-health');
    const A = { parsed: true, reason: 'ok', mode: 'production', namespace: 'prod', latest_version: 7, latest_state: 'ENABLED', admission: 'operator_only' };
    assert.strictEqual(readinessGate(A, 7), true, 'S1-12b: all good ⇒ true');
    for (const [label, a, v] of [['parsed false', { ...A, parsed: false }, 7], ['null metadata', { ...A, latest_version: null, latest_state: null }, 7], ['not ENABLED', { ...A, latest_state: 'DISABLED' }, 7], ['a printed version ≠ latest', A, 6], ['no printed version', A, undefined], ['no answer', null, 7], ['a string version', { ...A, latest_version: '7' }, '7']]) {
      assert.strictEqual(readinessGate(a, v), false, `S1-12b: readiness requires parsed config and the printed version (${label})`);
    }
  });
  await cell('S1-12c: the metadata reader keeps numbers and known states only', async () => {
    const { metaOf } = require('./readiness');
    assert.deepStrictEqual(metaOf(META), { latest_version: 7, latest_state: 'ENABLED' });
    for (const bad of [null, {}, { name: 'projects/1/secrets/OTHER/versions/7', state: 'ENABLED' }, { name: 'projects/1/secrets/SDK_PP_CONFIG/versions/latest', state: 'ENABLED' }, { name: 'projects/1/secrets/SDK_PP_CONFIG/versions/0', state: 'ENABLED' }]) {
      assert.deepStrictEqual(metaOf(bad), { latest_version: null, latest_state: null }, `S1-12c: ${JSON.stringify(bad)}`);
    }
  });

  console.log(`\ns1-config: ${pass} passed, ${fails.length} failed`);
  if (fails.length) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exitCode = 1; });

function httpCall(handler, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const w = express(); w.use(express.json()); w.all('/', handler);
    const s = http.createServer(w).listen(0, '127.0.0.1', async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${s.address().port}/`, { method, headers });
        const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (_) {}
        const h = {}; r.headers.forEach((v, k) => { h[k] = v; });
        s.close(() => resolve({ status: r.status, headers: h, json: j, text: t }));
      } catch (e) { s.close(() => reject(e)); }
    });
  });
}
