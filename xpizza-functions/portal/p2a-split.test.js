'use strict';
// PORTAL SPEED P2a §2 (PLAN-portal-speed-p2a-r1, owner-approved 11-24) — THE SHIP CONTRACT for the four new isolated portal groups.
// Run: node portal/p2a-split.test.js   (no emulator; every load-mode check runs in a FRESH child — FUNCTION_TARGET is read once, at load)
//   1. ROUTING — the four early branches are the exact pinned text, appended to index.js line 6 right after the photos branch (a
//      same-line hunk: no line shifts); each Set is exactly its module's export keys (TEAM's also exactly team-http-core ROUTES);
//      each name loads ONLY its group (+ its marker, once); unset / empty / wrong-case / padded / unknown / Object.prototype → FULL load.
//   2. CLOSURE — each group's STATIC require closure EQUALS its reviewed set (the forbidden writers absent; two named PURE inclusions:
//      factura/eligibility.js, driver-ledger/ledger-core.js); at runtime the group loads a subset of it, no forbidden npm package.
//   3. FULL LOAD — index.js (unset) re-exports every group name as the SAME function object its module exports, and every name the base
//      (main 7d63f41b3, asm15 deployed) exported is still exported.
//   4. CORS — every target, FULL vs ISOLATED, through a real HTTP server: allowed prod / localhost, denied and absent Origin, the
//      requested headers — status and headers IDENTICAL; preflights reach NONE of the group's cores; Access-Control-Max-Age: 600 on
//      resetDraftToLive ONLY (its existing withPreflightMaxAge, Q3: none added anywhere).
//   5. ONE ADMIN APP — the team group, loaded alone, has the [DEFAULT] app (access/team-http.js now requires lib/admin, plan §2).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

let __finished = false;
process.on('exit', (code) => { if (code === 0 && !__finished) { console.error('🔴 p2a-split: exited before finishing'); process.exit(1); } });
const FN = path.join(__dirname, '..');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const BASE = '7d63f41b3ddec1280b8a6d108d3f4e3a2fb6ed9a';   // main = asm15 deployed: the base this cut is built on

const GROUPS = [
  { set: 'ENVIO_TARGETS', marker: 'envio_entry', module: 'delivery/pricing-admin-functions',
    names: ['getDeliveryPricing', 'setDeliveryPricing'], spies: [['delivery/pricing-admin-core', ['getDeliveryPricingCore', 'setDeliveryPricingCore']]], post: ['setDeliveryPricing'] },
  { set: 'MARKETING_TARGETS', marker: 'marketing_entry', module: 'marketing/functions',
    names: ['getMarketing', 'marketingOfferSave', 'marketingOfferSetState', 'marketingOfferRepeat', 'getAnuncioWeeks', 'anuncioBook', 'anuncioCancel'],
    spies: [['marketing/offers-core', ['getMarketingCore', 'marketingOfferSaveCore', 'marketingOfferSetStateCore', 'marketingOfferRepeatCore']], ['marketing/anuncio-core', ['getAnuncioWeeksCore', 'anuncioBookCore', 'anuncioCancelCore']]],
    post: ['marketingOfferSave', 'marketingOfferSetState', 'marketingOfferRepeat', 'anuncioBook', 'anuncioCancel'] },
  { set: 'TEAM_TARGETS', marker: 'team_entry', module: 'access/team-http',
    names: Object.keys(require('../access/team-http-core').ROUTES), spies: [['access/team-http-core', ['handle']]], post: null },
  { set: 'RESET_TARGETS', marker: 'reset_entry', module: 'portal/reset-draft',
    names: ['resetDraftToLive'], spies: [['catalog/reset-draft', ['resetDraftToLiveCore']]], post: ['resetDraftToLive'] },
];
const ALL = GROUPS.flatMap((g) => g.names);
const branchText = (g) => ` const ${g.set} = Object.freeze(new Set([${g.names.map((x) => `'${x}'`).join(', ')}])); if (${g.set}.has(process.env.FUNCTION_TARGET)) { console.log('${g.marker}', process.env.FUNCTION_TARGET); module.exports = require('./${g.module}'); return; }`;
const PHOTOS_END = "if (PHOTOS_TARGETS.has(process.env.FUNCTION_TARGET)) { console.log('photos_entry', process.env.FUNCTION_TARGET); module.exports = require('./photos/functions'); return; }";

const { EXPECTED, KEY, CONDITIONAL, FORBIDDEN_LOCAL, PURE_OK, FORBIDDEN_NPM } = require('../test/p2a-closures');   // the reviewed closures + forbidden surface (one source, shared with test:p2a-handlers)

function staticClosure(entry) {
  const seen = new Set(); const stack = [path.join(FN, entry)];
  while (stack.length) {
    const f = stack.pop(); const rel = path.relative(FN, f).split(path.sep).join('/');
    if (seen.has(rel)) continue; seen.add(rel);
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/require\(\s*(['"])([^'"]+)\1\s*\)/g)) if (m[2].startsWith('.')) stack.push(require.resolve(path.resolve(path.dirname(f), m[2])));
  }
  return [...seen].sort();
}

// ── fresh children ──────────────────────────────────────────────────────────────────────────────────────────────────────────
function child(target, script, extra = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, GCLOUD_PROJECT: 'demo-xpizza' };
    for (const k of ['FUNCTION_TARGET', 'FUNCTIONS_EMULATOR', 'FIREBASE_DATABASE_EMULATOR_HOST', 'FIRESTORE_EMULATOR_HOST', 'FIREBASE_EMULATOR_HUB', 'FIREBASE_AUTH_EMULATOR_HOST', 'K_SERVICE', 'FORCE_COLOR', 'NODE_OPTIONS']) delete env[k];
    if (target !== undefined) env.FUNCTION_TARGET = target;
    Object.assign(env, extra);
    const p = spawn(process.execPath, ['-r', './tools/egress-guard.js', '-r', './tools/app-require-graph.js', '-e', script], { cwd: FN, env });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => { p.kill('SIGKILL'); reject(new Error(`child ${JSON.stringify(target)} timed out\n${err.slice(-800)}`)); }, 90000);
    p.on('close', (code) => {
      clearTimeout(timer);
      const line = out.split('\n').find((l) => l.startsWith('RESULT '));
      if (code !== 0 || !line) return reject(new Error(`child ${JSON.stringify(target)} exit ${code}\n${err.slice(-800)}`));
      resolve({ ...JSON.parse(line.slice(7)), markers: out.split('\n').filter((l) => /^[a-z_]+_entry /.test(l)) });
    });
  });
}
async function pool(items, size, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: size }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}
const LOAD_JS = `
  const m = require('./index.js');
  const apps = require('firebase-admin/app').getApps().map((a) => a.name);
  console.log('RESULT ' + JSON.stringify({ keys: Object.keys(m).sort(), g: appRequireGraph(), apps }));
  process.exit(0);`;
const CORS_JS = (names, spies, posts) => `
(async () => {
  const hits = {};
  for (const [m, ks] of ${JSON.stringify(spies)}) { const mod = require('./' + m); for (const k of ks) { const o = mod[k]; mod[k] = (...a) => { hits[k] = (hits[k] || 0) + 1; return o(...a); }; } }
  const app = require('./index.js');
  const http = require('http');
  const once = (fn, method, headers) => new Promise((resolve) => { const srv = http.createServer((q, s) => {
    q.get = (h) => q.headers[String(h).toLowerCase()]; q.query = {}; s.status = (c) => { s.statusCode = c; return s; }; s.set = (k, v) => { s.setHeader(k, v); return s; };
    s.json = (o) => { s.setHeader('Content-Type', 'application/json'); s.end(JSON.stringify(o)); return s; }; s.send = (o) => { s.end(String(o)); return s; };
    let b = ''; q.on('data', (c) => { b += c; }); q.on('end', () => { try { q.body = b ? JSON.parse(b) : {}; } catch (_) { q.body = {}; } fn(q, s); }); }).listen(0, '127.0.0.1', async () => {
    const r = await fetch('http://127.0.0.1:' + srv.address().port + '/', { method, headers, body: method === 'POST' ? '{}' : undefined }); const text = await r.text();
    const h = {}; for (const [k, v] of r.headers) if (!['date', 'connection', 'keep-alive', 'content-length', 'transfer-encoding', 'etag'].includes(k)) h[k] = v;
    srv.close(() => resolve({ status: r.status, h, body: text })); }); });
  const ORIGINS = { prod: 'https://sherpa-portal.netlify.app', local: 'http://localhost:5173', denied: 'https://evil.example', none: null };
  const out = {};
  for (const t of ${JSON.stringify(names)}) {
    out[t] = {}; const total = () => Object.values(hits).reduce((a, b) => a + b, 0); const h0 = total();   // per target: the counter is shared by the group
    for (const [label, o] of Object.entries(ORIGINS)) {
      const hd = { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' }; if (o) hd.Origin = o;
      out[t]['OPTIONS ' + label] = await once(app[t], 'OPTIONS', hd);
    }
    out[t].preflightHits = total() - h0;   // core calls made by THIS target's four preflights only
    const post = ${JSON.stringify(posts)}; const isPost = post === null || post.includes(t);
    if (t !== 'memberInvitePreview') out[t].normal = await once(app[t], isPost ? 'POST' : 'GET', { Origin: ORIGINS.prod, 'Content-Type': 'application/json' });
  }
  console.log('RESULT ' + JSON.stringify(out));
  process.exit(0);
})().catch((e) => { console.error(e && e.stack); process.exit(1); });`;

(async () => {
  // ── 1. ROUTING ───────────────────────────────────────────────────────────────────────────────────────────────────────────
  const idx = fs.readFileSync(path.join(FN, 'index.js'), 'utf8');
  const line6 = idx.split('\n')[5];
  const want = PHOTOS_END + GROUPS.map(branchText).join('');
  assert.ok(line6.includes(want), '🔴 the four early branches are not the exact pinned text, right after the photos branch on line 6');
  for (const g of GROUPS) assert.strictEqual(idx.split(g.set).length - 1, 2, `${g.set} is declared once and read once`);
  assert.ok(idx.indexOf(want) < idx.indexOf('if (PORTAL_ISOLATED_TARGETS.has(process.env.FUNCTION_TARGET)) {'), 'the branches run before the P1 branch and the full load');
  assert.deepStrictEqual(new Set(ALL).size, ALL.length, 'no name in two groups');
  for (const g of GROUPS) assert.deepStrictEqual(Object.keys(require(`../${g.module}`)).sort(), [...g.names].sort(), `${g.set} == ${g.module}.js exports`);
  assert.deepStrictEqual(GROUPS[2].names.length, 11, 'premise: the 11 team ROUTES');
  ok(`index.js line 6 carries the four EXACT pinned branches after photos (${GROUPS.map((g) => `${g.set} ${g.names.length}`).join(', ')} = ${ALL.length} names); each Set == its module's exports (TEAM == the ROUTES keys)`);

  const iso = await pool(ALL, 4, (t) => child(t, LOAD_JS));
  for (const [i, t] of ALL.entries()) {
    const g = GROUPS.find((x) => x.names.includes(t));
    assert.deepStrictEqual(iso[i].keys, [...g.names].sort(), `${t}: only its group is exported`);
    assert.deepStrictEqual(iso[i].markers, [`${g.marker} ${t}`], `${t}: its marker, exactly once`);
  }
  const FALLBACK = [undefined, '', 'getdeliverypricing', 'GetMarketing', ' memberList', 'resetDraftToLive ', 'memberListX', 'anuncio', 'createOrder', 'toString', '__proto__', 'constructor', 'hasOwnProperty'];
  const full = await pool(FALLBACK, 3, (t) => child(t, LOAD_JS));
  const fullKeys = full[0].keys;
  assert.ok(fullKeys.length >= 70 && full[0].g.local.includes('whatsapp.js') && full[0].g.npm.includes('googleapis'), `premise: the full load loads everything (${fullKeys.length})`);
  for (const [i, t] of FALLBACK.entries()) {
    assert.deepStrictEqual(full[i].keys, fullKeys, `🔴 FUNCTION_TARGET=${JSON.stringify(t)} must take the FULL load`);
    assert.deepStrictEqual(full[i].markers.filter((m) => /^(envio|marketing|team|reset)_entry /.test(m)), [], `${JSON.stringify(t)}: no new marker`);
  }
  ok(`routing: each of the ${ALL.length} names loads ONLY its group with its marker once; ${FALLBACK.length} others (unset, empty, wrong-case, padded, prefix, unknown, Object.prototype) take the FULL load (${fullKeys.length} exports)`);

  // ── 2. CLOSURE ───────────────────────────────────────────────────────────────────────────────────────────────────────────
  for (const g of GROUPS) {
    const k = KEY[g.set]; const c = staticClosure(`${g.module}.js`);
    assert.deepStrictEqual(c, EXPECTED[k], `🔴 ${g.module}: the static closure changed:\n  + ${c.filter((x) => !EXPECTED[k].includes(x)).join(', ')}\n  − ${EXPECTED[k].filter((x) => !c.includes(x)).join(', ')}`);
    assert.deepStrictEqual(c.filter((x) => FORBIDDEN_LOCAL.test(x) && !PURE_OK.includes(x)), [], `${g.module}: no forbidden module`);
    for (const t of g.names) {
      const r = iso[ALL.indexOf(t)];
      const rt = r.g.local.filter((x) => x !== 'index.js');
      assert.deepStrictEqual(rt.filter((x) => !c.includes(x)), [], `🔴 ${t}: a module outside the reviewed closure loaded at runtime`);
      assert.ok(!rt.includes('lib/emulator-endpoint.js'), `${t}: no emulator module without an emulator env`);
      for (const p of FORBIDDEN_NPM) assert.ok(!r.g.npm.includes(p), `🔴 ${t}: ${p} loaded`);
    }
  }
  for (const f of ['whatsapp.js', 'pixelpay-confirm.js', 'driver-push.js', 'create-order-build.js', 'factura/factura-helpers.js'])
    assert.ok(full[0].g.local.includes(f) && FORBIDDEN_LOCAL.test(f), `non-vacuity: ${f} is loaded by the full path and matched by the forbidden pattern`);
  assert.ok(FORBIDDEN_LOCAL.test('driver-ledger/ledger-core.js') && EXPECTED.marketing.includes('driver-ledger/ledger-core.js'), 'the named pure inclusion is real (the pattern would refuse it otherwise)');
  ok(`closure: each group's static closure == its reviewed set (envío ${EXPECTED.envio.length}, marketing ${EXPECTED.marketing.length}, team ${EXPECTED.team.length}, reset ${EXPECTED.reset.length}); the forbidden writers absent; at runtime each target stays inside it, no googleapis / web-push / express / node-fetch`);

  // ── 3. FULL LOAD ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  {
    const same = await child(undefined, `
      const m = require('./index.js');
      const out = {}; for (const [mod, ns] of ${JSON.stringify(GROUPS.map((g) => [g.module, g.names]))}) { const o = require('./' + mod); for (const k of ns) out[k] = m[k] === o[k]; }
      console.log('RESULT ' + JSON.stringify({ same: out }));
      process.exit(0);`);
    assert.deepStrictEqual(Object.entries(same.same).filter(([, v]) => !v).map(([k]) => k), [], '🔴 the full load re-exports the SAME function objects');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p2abase-'));
    try {
      fs.writeFileSync(path.join(tmp, 'index.js'), execFileSync('git', ['show', `${BASE}:xpizza-functions/index.js`], { cwd: FN, maxBuffer: 1 << 28 }));
      const baseNames = [...new Set([...fs.readFileSync(path.join(tmp, 'index.js'), 'utf8').matchAll(/^exports\.([A-Za-z0-9_]+)\s*=/gm)].map((m) => m[1]))];
      for (const k of baseNames) assert.ok(fullKeys.includes(k), `the full load still exports ${k}`);
      for (const k of ALL) assert.ok(fullKeys.includes(k), `${k} is exported by the full load`);
      ok(`full load: the ${ALL.length} are re-exported as the same objects; every one of the base's ${baseNames.length} directly-assigned exports is still there`);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }

  // ── 4. CORS: full vs isolated, identical; preflights reach no core; Max-Age only on reset ───────────────────────────────
  // each plain request's REAL refusal (no forced construction failure): Envío / team — no bearer token; Marketing — the rid check runs
  // before auth; reset — the catalog-edit authorizer refuses the missing restaurantId
  const NO_BEARER = [401, '{"error":"missing_bearer_token"}']; const BAD_RID = [400, '{"error":"bad_rid"}'];
  const PLAIN = { getDeliveryPricing: NO_BEARER, setDeliveryPricing: NO_BEARER, resetDraftToLive: [400, '{"error":"bad_restaurant_id"}'],
    ...Object.fromEntries(['getMarketing', 'marketingOfferSave', 'marketingOfferSetState', 'marketingOfferRepeat', 'getAnuncioWeeks', 'anuncioBook', 'anuncioCancel'].map((x) => [x, BAD_RID])),
    ...Object.fromEntries(['memberInvite', 'memberCancelInvite', 'memberReissueInvite', 'memberRevoke', 'memberSetMenuPermission', 'memberUpdate', 'memberList',
      'memberAcceptInvite', 'memberPasswordSet', 'catalogRequestPublish'].map((x) => [x, NO_BEARER])) };
  assert.deepStrictEqual(Object.keys(PLAIN).sort(), ALL.filter((x) => x !== 'memberInvitePreview').sort(), 'every target but the preview has its plain answer pinned');
  for (const g of GROUPS) {
    // the CORS children run with every emulator host DELETED, under egress-guard: no forced construction failure, so a plain
    // unauthenticated request reaches the handler's REAL refusal (pinned below). memberInvitePreview is the one target whose FIRST act
    // is a data read (the public route reads the writes switch before anything else): its plain answer is proven under the emulator
    // in test:p2a-handlers (complete body, full vs isolated), so here it gets the preflights only.
    const before = await child(undefined, CORS_JS(g.names, g.spies, g.post));
    const after = await child(g.names[0], CORS_JS(g.names, g.spies, g.post));
    for (const t of g.names) {
      for (const k of Object.keys(before[t])) assert.deepStrictEqual(after[t][k], before[t][k], `🔴 ${t} ${k}: the isolated load answers differently from the full load`);
      assert.strictEqual(after[t].preflightHits, 0, `🔴 ${t}: a preflight reached application logic`); assert.strictEqual(before[t].preflightHits, 0, `🔴 ${t}: a preflight reached application logic (full load)`);
      const pf = after[t]['OPTIONS prod'];
      assert.strictEqual(pf.h['access-control-allow-origin'], 'https://sherpa-portal.netlify.app', `${t}: prod origin allowed`);
      assert.ok(!('access-control-allow-origin' in after[t]['OPTIONS denied'].h) && !('access-control-allow-origin' in after[t]['OPTIONS none'].h), `${t}: denied / absent origin get no ACAO`);
      if (t === 'memberInvitePreview') assert.ok(!('normal' in after[t]), 'the preview gets preflights only (its plain answer: test:p2a-handlers)');
      else assert.deepStrictEqual([after[t].normal.status, after[t].normal.body], PLAIN[t], `🔴 ${t}: the plain (unauthenticated) request does not get its handler's real refusal`);
      assert.strictEqual(pf.h['access-control-max-age'], t === 'resetDraftToLive' ? '600' : undefined, `${t}: Max-Age ${t === 'resetDraftToLive' ? 'kept (600)' : 'never added'}`);
    }
  }
  ok(`CORS (real exports, outside the emulator): every target answers OPTIONS (prod / localhost / denied / none) and a plain request IDENTICALLY in the full and the isolated load; preflights reach none of the group's cores; Max-Age 600 on resetDraftToLive only`);

  // ── 5. ONE ADMIN APP under the team group alone ─────────────────────────────────────────────────────────────────────────
  const teamApps = iso[ALL.indexOf('memberList')].apps;
  assert.deepStrictEqual(teamApps, ['[DEFAULT]'], '🔴 the team group loaded alone has the ONE default Admin app (lib/admin)');
  assert.ok(fs.readFileSync(path.join(FN, 'access/team-http.js'), 'utf8').includes("require('../lib/admin');"), 'access/team-http.js requires lib/admin');
  ok('the team group, loaded alone, initializes the ONE [DEFAULT] Admin app (access/team-http.js requires lib/admin, plan §2)');

  __finished = true;
  console.log(`\np2a-split: OK (${n})`);
})().catch((e) => { console.error(`p2a-split FAILED: ${e && e.stack}`); process.exit(1); });
