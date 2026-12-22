'use strict';
// PLAN-capp-S1-admission r4 (APPROVED 12-05) §2.1–§2.3 — ONE admission decision for new SDK card attempts, shared by the placement
// intake and the public status read; the status read's identity through the ONE eligibility step; the status endpoint's HTTP contract.
// Every flag value is WRITTEN through the honest RTDB model and classified from the snapshot read back (#664 P1-1: an empty list
// vanishes, {"0":x} reads back as an array). Run: node payments/sdk/s1-admission.test.js
const assert = require('assert');
const http = require('http');
const express = require('express');
const { makeHonestDb } = require('../../_honest-rtdb-model');

let pass = 0; const fails = [];
const cell = async (L, fn) => { try { await fn(L); pass += 1; console.log(`  ✓ ${L}`); } catch (e) { fails.push(L); console.log(`  ✗ ${L}: ${String((e && e.message) || e).split('\n')[0]}`); } };
const FLAG = () => require('./sdk-pay-flag');
const INTAKE = () => require('./intake');
const EP = () => require('./endpoints');

const RID = 'tb_rest';
const OP = 'u_op_000001';
const OTHER = 'u_other_000002';
const BASE = { available: true, retry_after_s: 120, restaurants: { [RID]: true, tb_shut: false } };
let reads = 0;
const world = (seed = {}) => makeHonestDb({ ...seed }, { beforeRead: async (p) => { if (p === 'platform_config/sdk_pay') reads += 1; } });
// the flag as an Admin writes it: set() → the snapshot the readers see
async function put(db, v) { await db.ref('platform_config/sdk_pay').set(v); return db; }
const flagged = async (v) => put(world(), v);

// §2.1 the matrix: [label, stored value, rid, { identity: expected decision }]
const R = (extra) => ({ ...BASE, ...extra });
const MANY = Array.from({ length: 21 }, (_, i) => (i === 0 ? OP : `u_many_${String(i).padStart(6, '0')}`));
const MATRIX = [
  ['no admit_mode (today)', R({}), RID, { null: 'open', [OP]: 'open', [OTHER]: 'open' }],
  ['admit_mode open + a list (ignored)', R({ admit_mode: 'open', admit_uids: [OTHER] }), RID, { null: 'open', [OP]: 'open', [OTHER]: 'open' }],
  ['restricted to the operator', R({ admit_mode: 'restricted', admit_uids: [OP] }), RID, { null: 'operator_only_refused', [OP]: 'operator_only_admitted', [OTHER]: 'operator_only_refused' }],
  ['restricted + [] (vanishes)', R({ admit_mode: 'restricted', admit_uids: [] }), RID, { null: 'operator_only_refused', [OP]: 'operator_only_refused' }],
  ['restricted + {} (vanishes)', R({ admit_mode: 'restricted', admit_uids: {} }), RID, { null: 'operator_only_refused', [OP]: 'operator_only_refused' }],
  ['restricted + [null] (vanishes)', R({ admit_mode: 'restricted', admit_uids: [null] }), RID, { [OP]: 'operator_only_refused' }],
  ['restricted, no list at all', R({ admit_mode: 'restricted' }), RID, { null: 'operator_only_refused', [OP]: 'operator_only_refused' }],
  ['restricted + {"0":op} (reads back as an array)', R({ admit_mode: 'restricted', admit_uids: { 0: OP } }), RID, { [OP]: 'operator_only_admitted', [OTHER]: 'operator_only_refused' }],
  ['restricted + {"a":op} (an object)', R({ admit_mode: 'restricted', admit_uids: { a: OP } }), RID, { [OP]: 'operator_only_refused' }],
  ['restricted + a non-string', R({ admit_mode: 'restricted', admit_uids: [OP, 7] }), RID, { [OP]: 'operator_only_refused' }],
  ['restricted + a bad uid', R({ admit_mode: 'restricted', admit_uids: [OP, 'bad/uid'] }), RID, { [OP]: 'operator_only_refused' }],
  ['restricted + a duplicate', R({ admit_mode: 'restricted', admit_uids: [OP, OP] }), RID, { [OP]: 'operator_only_refused' }],
  ['restricted + 21 uids', R({ admit_mode: 'restricted', admit_uids: MANY }), RID, { [OP]: 'operator_only_refused' }],
  ['restricted + 20 uids', R({ admit_mode: 'restricted', admit_uids: MANY.slice(0, 20) }), RID, { [OP]: 'operator_only_admitted' }],
  ['admit_mode typo', R({ admit_mode: 'Restricted', admit_uids: [OP] }), RID, { null: 'operator_only_refused', [OP]: 'operator_only_refused' }],
  ['admit_mode a number', R({ admit_mode: 1, admit_uids: [OP] }), RID, { [OP]: 'operator_only_refused' }],
  ['flag off', R({ available: false }), RID, { null: 'off', [OP]: 'off' }],
  ['flag off, restricted', R({ available: false, admit_mode: 'restricted', admit_uids: [OP] }), RID, { [OP]: 'off' }],
  ['restaurant false in the map', R({ admit_mode: 'restricted', admit_uids: [OP] }), 'tb_shut', { [OP]: 'off' }],
  ['restaurant absent from the map', R({}), 'tb_absent', { null: 'off' }],
  ['malformed rid with an exact-true entry', R({ restaurants: { 'BAD RID': true } }), 'BAD RID', { null: 'off', [OP]: 'off' }],
  ['malformed rid (upper case) with an exact-true entry', R({ restaurants: { TB_REST: true } }), 'TB_REST', { null: 'off' }],
];
const idOf = (k) => (k === 'null' ? null : k);

(async () => {
  // ═══ S1-1 / S1-1b: the ONE decision over the post-write snapshot ═══
  await cell('S1-1: the admission matrix over the post-write snapshot', async () => {
    for (const [label, v, rid, want] of MATRIX) {
      const db = await flagged(v);
      for (const [k, exp] of Object.entries(want)) {
        const got = (await FLAG().admitDecision(db, rid, idOf(k))).decision;
        if (label.startsWith('malformed rid')) assert.strictEqual(got, exp, `S1-1b: malformed RID with an exact-true entry is off (${label}, ${k})`);
        else if (/vanishes|no list|typo|a number/.test(label)) assert.strictEqual(got, exp, `S1-1: a restriction with no list denies everyone (${label}, ${k})`);
        else assert.strictEqual(got, exp, `S1-1: ${label} for ${k}`);
      }
    }
  });
  await cell('S1-1c: the snapshot really normalizes (premise: the honest model)', async () => {
    const db = await flagged(R({ admit_mode: 'restricted', admit_uids: [] }));
    assert.strictEqual((await db.ref('platform_config/sdk_pay/admit_uids').once('value')).val(), null, 'premise: [] vanished');
    const db2 = await flagged(R({ admit_mode: 'restricted', admit_uids: { 0: OP } }));
    assert.ok(Array.isArray((await db2.ref('platform_config/sdk_pay/admit_uids').once('value')).val()), 'premise: {"0":x} reads back as an array');
  });
  await cell('S1-1d: no uid, token or list in any answer', async () => {
    const db = await flagged(R({ admit_mode: 'restricted', admit_uids: [OP] }));
    const out = await FLAG().admitDecision(db, RID, OP);
    assert.deepStrictEqual(Object.keys(out).sort(), ['decision', 'retry_after_s'], 'S1-1d: the decision carries no list');
    const s = JSON.stringify(await FLAG().sdkPayStatusCore(db, RID, OP));
    assert.ok(!s.includes(OP), 'S1-1d: the status body never names a uid');
  });

  // ═══ S1-2: intake and status decide together, through the ONE shared decision ═══
  await cell('S1-2: status and intake decide together on every row', async () => {
    for (const [label, v, rid, want] of MATRIX) {
      for (const k of Object.keys(want)) {
        const db = await flagged(v);
        const st = await FLAG().sdkPayStatusCore(db, rid, idOf(k));
        const ad = await INTAKE().admit({ db }, { restaurantId: rid, scheduledFor: null, uid: idOf(k) });
        assert.strictEqual(st.available, ad === null, `S1-2: status and intake decide together (${label}, ${k})`);
        if (ad) assert.deepStrictEqual(ad, { status: 200, body: { outcome: 'unavailable', retry_after_s: st.retry_after_s } }, `S1-2: the same refusal (${label})`);
      }
    }
  });
  await cell('S1-2b: both paths call the shared decision', async () => {
    const M = FLAG(); const real = M.admitDecision; const calls = [];
    M.admitDecision = async (...a) => { calls.push(a[1]); return real(...a); };
    try {
      const db = await flagged(R({ admit_mode: 'restricted', admit_uids: [OP] }));
      await M.sdkPayStatusCore(db, RID, OP);
      assert.strictEqual(calls.length, 1, 'S1-2b: status reaches admitDecision');
      await INTAKE().admit({ db }, { restaurantId: RID, scheduledFor: null, uid: OP });
      assert.strictEqual(calls.length, 2, 'S1-2b: intake reaches admitDecision');
    } finally { M.admitDecision = real; }
  });

  // ═══ S1-3: the status shapes ═══
  await cell('S1-3: every status shape', async () => {
    const shapes = [
      [R({}), RID, null, { available: true, retry_after_s: 120, admission: 'open' }],
      [R({ available: false }), RID, OP, { available: false, retry_after_s: 120, admission: 'off' }],
      [R({ admit_mode: 'restricted', admit_uids: [OP] }), RID, OP, { available: true, retry_after_s: 120, admission: 'operator_only' }],
      [R({ admit_mode: 'restricted', admit_uids: [OP] }), RID, null, { available: false, retry_after_s: 120, admission: 'operator_only' }],
      [R({ admit_mode: 'restricted', admit_uids: [OP] }), 'BAD RID', OP, { available: false, retry_after_s: 120, admission: 'off' }],
    ];
    for (const [v, rid, id, want] of shapes) assert.deepStrictEqual(await FLAG().sdkPayStatusCore(await flagged(v), rid, id), want, `S1-3: every status shape (${JSON.stringify(want)})`);
    // the rid-less read: GLOBAL flag information, byte-identical to today, never an identity admission (Q-S1-2)
    assert.deepStrictEqual(await FLAG().sdkPayStatusCore(await flagged(R({ admit_mode: 'restricted', admit_uids: [OP] })), undefined, null), { available: true, retry_after_s: 120 }, 'S1-3: the rid-less shape is today\'s');
    assert.deepStrictEqual(await FLAG().sdkPayStatusCore(await flagged(R({ available: false })), undefined, OP), { available: false, retry_after_s: 120 }, 'S1-3: the rid-less shape is today\'s (off)');
    assert.deepStrictEqual(await FLAG().sdkPayStatusCore(world(), undefined), { available: false, retry_after_s: 300 }, 'S1-3: absent flag, rid-less');
  });

  // ═══ S1-4a: the status read resolves identity through the ONE eligibility step (unit; both real boundaries: the emulator cell) ═══
  const TOK = { tk_cust_op: { uid: OP, customer: true }, tk_noncust_op: { uid: OP }, tk_handheld_op: { uid: OP, customer: true, handheld: true },
    tk_tomb: { uid: 'u_tomb_000003', customer: true }, tk_pend: { uid: 'u_pend_000004', customer: true }, tk_priv: { uid: 'u_priv_000005', customer: true } };
  const eligWorld = async () => {
    const db = world({ deleted_uids: { u_tomb_000003: { at: 1 } }, user_profiles: { u_pend_000004: { deleting_at: 1 } }, user_private: { u_priv_000005: { deleted_at: 1 } } });
    await put(db, R({ admit_mode: 'restricted', admit_uids: [OP, 'u_tomb_000003', 'u_pend_000004', 'u_priv_000005'] }));
    return db;
  };
  const verifyIdToken = async (t) => { if (Object.prototype.hasOwnProperty.call(TOK, t)) return { ...TOK[t] }; throw new Error('auth_invalid'); };
  const statusVia = async (db, headers, { deps = {}, method = 'GET', query = { restaurant_id: RID } } = {}) => {
    const H = EP().makeHandlers(() => ({ db, clock: () => 1, verifyIdToken, ...deps }));
    return httpCall(H.sdkPayStatus, { method, headers, query });
  };
  await cell('S1-4a: a non-customer operator token is public on the status read', async () => {
    const db = await eligWorld();
    const cases = [['tk_cust_op', true], ['tk_noncust_op', false], ['tk_tomb', false], ['tk_pend', false], ['tk_priv', false], ['tk_unknown', false], [null, false]];
    for (const [t, avail] of cases) {
      const r = await statusVia(db, t ? { authorization: `Bearer ${t}` } : {});
      assert.strictEqual(r.status, 200, `S1-4: the status read answers 200 (${t})`);
      assert.strictEqual(r.json.available, avail, `S1-4: a non-customer operator token is public (${t})`);
    }
  });
  await cell('S1-4c: a verify slower than the deadline answers as public, in time', async () => {
    const db = await eligWorld();
    const slow = async (t) => { await new Promise((res) => setTimeout(res, 2500)); return verifyIdToken(t); };
    const t0 = Date.now();
    const r = await statusVia(db, { authorization: 'Bearer tk_cust_op' }, { deps: { verifyIdToken: slow } });
    assert.ok(Date.now() - t0 < 2200, 'S1-4c: the 1500 ms deadline holds');
    assert.deepStrictEqual([r.status, r.json.available], [200, false], 'S1-4c: a late identity is public');
  });

  // ═══ S1-5: the HTTP contract through the REAL Express response ═══
  await cell('S1-5: a conditional read never 304s; headers on every exit', async () => {
    const db = await eligWorld();
    const a = await statusVia(db, { authorization: 'Bearer tk_cust_op' });
    assert.strictEqual(a.status, 200);
    assert.strictEqual(a.headers['cache-control'], 'private, no-store', 'S1-5: Cache-Control on 200');
    assert.ok(/authorization/i.test(a.headers.vary || ''), 'S1-5: Vary: Authorization on 200');
    assert.strictEqual(a.headers.etag, undefined, 'S1-5: a conditional read never 304s (no ETag emitted)');
    for (const inm of ['*', 'W/"x"', '"anything"']) {
      const b = await statusVia(db, { authorization: 'Bearer tk_cust_op', 'if-none-match': inm });
      assert.deepStrictEqual([b.status, b.json && b.json.available], [200, true], `S1-5: a conditional read never 304s (${inm})`);
    }
    const m = await statusVia(db, {}, { method: 'POST' });
    assert.deepStrictEqual([m.status, m.headers['cache-control'], /authorization/i.test(m.headers.vary || '')], [405, 'private, no-store', true], 'S1-5: headers set before the 405');
    const boom = { ref: () => { throw new Error('rtdb down'); } };
    const e = await statusVia(boom, {});
    assert.deepStrictEqual([e.status, e.headers['cache-control'], e.json], [500, 'private, no-store', { error: 'internal' }], 'S1-5: headers set before the 500');
    const logged = JSON.stringify([a.json, e.json]);
    assert.ok(!logged.includes(OP) && !logged.includes('tk_cust_op'), 'S1-5: no uid or token in a body');
  });
  await cell('S1-5b: every other endpoint keeps its own response path', async () => {
    const H = EP().makeHandlers(() => ({ db: world(), clock: () => 1, verifyIdToken }));
    const r = await httpCall(H.listCards, { method: 'GET', headers: {} });
    assert.strictEqual(r.headers['cache-control'], undefined, 'S1-5b: listCards unchanged (no new cache header)');
  });

  // ═══ S1-6: CORS preflight admits Authorization (pin) ═══
  await cell('S1-6: the preflight admits Authorization', async () => {
    const fns = require('./functions');
    const w = express(); w.use(fns.sdkPayStatus);
    const r = await raw(w, { method: 'OPTIONS', headers: { origin: 'https://app.example', 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } });
    assert.ok(r.status === 204 || r.status === 200, `S1-6: preflight status (${r.status})`);
    assert.ok(/authorization/i.test(r.headers['access-control-allow-headers'] || ''), 'S1-6: the preflight admits Authorization');
  });

  // ═══ S1-7: intake passes the identity; one flag read per refusal ═══
  await cell('S1-7: the operator\'s own order is admitted; a guest is refused, one read', async () => {
    const db = await flagged(R({ admit_mode: 'restricted', admit_uids: [OP] }));
    reads = 0;
    const g = await INTAKE().admit({ db }, { restaurantId: RID, scheduledFor: null, uid: null });
    assert.deepStrictEqual(g, { status: 200, body: { outcome: 'unavailable', retry_after_s: 120 } }, 'S1-7: a guest under restricted is unavailable');
    assert.strictEqual(reads, 1, 'S1-7: ONE flag read per refusal');
    reads = 0;
    assert.strictEqual(await INTAKE().admit({ db }, { restaurantId: RID, scheduledFor: null, uid: OP }), null, 'S1-7: the operator\'s own order is admitted');
    assert.strictEqual(reads, 1, 'S1-7: ONE flag read per admission');
    assert.deepStrictEqual(await INTAKE().admit({ db }, { restaurantId: RID, scheduledFor: 5, uid: OP }), { status: 200, body: { outcome: 'not_allowed', reason: 'scheduled' } }, 'S1-7: scheduled first, unchanged');
  });

  // ═══ S1-8: opening to all ═══
  await cell('S1-8: «open to all» opens every otherwise-enabled restaurant in the same read', async () => {
    const db = await flagged(R({ admit_mode: 'restricted', admit_uids: [OP] }));
    assert.strictEqual((await FLAG().admitDecision(db, RID, OTHER)).decision, 'operator_only_refused', 'premise');
    await db.ref('platform_config/sdk_pay').update({ admit_mode: 'open' });
    assert.strictEqual((await FLAG().admitDecision(db, RID, OTHER)).decision, 'open', 'S1-8: open to all');
    assert.strictEqual((await FLAG().admitDecision(db, 'tb_shut', OTHER)).decision, 'off', 'S1-8: a restaurant off in the map stays off');
    await db.ref('platform_config/sdk_pay/admit_mode').remove();
    assert.strictEqual((await FLAG().admitDecision(db, RID, null)).decision, 'open', 'S1-8: removing the marker opens too');
    const db2 = await flagged(R({ admit_mode: 'restricted', admit_uids: [OP] }));
    await db2.ref('platform_config/sdk_pay/admit_uids').remove();
    assert.strictEqual((await FLAG().admitDecision(db2, RID, OP)).decision, 'operator_only_refused', 'S1-8: removing only the list never opens');
  });

  // ═══ S1-PEEL: the slice's own pin — every owned file minus the S-1 hunks is e6ba1065e:<file>, byte for byte ═══
  await cell('S1-PEEL: index.js and cards.js minus the S-1 hunks are their base', async () => {
    const fs = require('fs'); const path = require('path'); const cp = require('child_process');
    const INV = require('../../tools/s1-module-inverse');
    const FN = path.join(__dirname, '..', '..');
    assert.deepStrictEqual([...INV.FILES], ['index.js', 'payments/sdk/cards.js'], 'S1-PEEL: the owned files');
    for (const F of INV.FILES) {
      const raw = fs.readFileSync(path.join(FN, F), 'utf8');
      const base = cp.execFileSync('git', ['show', `${INV.BASE}:xpizza-functions/${F}`], { cwd: FN, encoding: 'utf8', maxBuffer: 1 << 27 });
      assert.notStrictEqual(raw, base, `non-vacuity — ${F} carries the S-1 edits`);
      assert.strictEqual(INV.unapplyS1Admission(F, require('../../tools/d9-inverse').unapplyD9(F, require('../../tools/merit-index-inverse').unapplyMeritIndex(F, require('../../tools/gcp-cost-p1a-inverse').unapplyGcpCostP1a(F, require('../../tools/minver-inverse').unapplyMinVersion(F, require('../../tools/duid-inverse').unapplyDuidGate(F, raw)))))), base,   // D-9 (newer than S-1) peels first
        `S1-PEEL: ${F} minus the S-1 hunks is ${INV.BASE}:${F}`);
      for (const h of INV.HUNKS.filter((x) => x.file === F)) { const k = Math.floor(h.now.length / 2); assert.throws(() => INV.unapplyS1Admission(F, raw.replace(h.now, h.now.slice(0, k) + '\u0000' + h.now.slice(k + 1))), /occurs 0 times/, `S1-PEEL: ${F}: a byte inside a hunk is noticed`); }
      // the non-INNER peel: cards.js only (index.js keeps its one path, the post-asm11 INNER swaps)
      assert.strictEqual(INV.unapplyS1NonInner(F, raw), F === 'payments/sdk/cards.js' ? base : raw, `S1-PEEL: unapplyS1NonInner scope (${F})`);
    }
  });

  console.log(`\ns1-admission: ${pass} passed, ${fails.length} failed`);
  if (fails.length) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exitCode = 1; });

// a real Express app around one handler, over a real socket (the REAL response object: ETag / 304 / headers as production)
function raw(app, { method = 'GET', headers = {}, path = '/' } = {}) {
  return new Promise((resolve, reject) => {
    const s = http.createServer(app).listen(0, '127.0.0.1', async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${s.address().port}${path}`, { method, headers });
        const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (_) {}
        const h = {}; r.headers.forEach((v, k) => { h[k] = v; });
        s.close(() => resolve({ status: r.status, headers: h, json: j, text: t }));
      } catch (e) { s.close(() => reject(e)); }
    });
  });
}
function httpCall(handler, { method = 'GET', headers = {}, query = {} } = {}) {
  const w = express(); w.use(express.json()); w.all('/', handler);
  const qs = new URLSearchParams(query).toString();
  return raw(w, { method, headers, path: `/${qs ? `?${qs}` : ''}` });
}
