'use strict';
// Codex #776 P2-3 — tools/sdk-config-check.js, the owner's READ-ONLY SDK_PP_CONFIG compatibility check. Through the REAL
// google-auth-library / gaxios stack (only gaxios's own transport answers). The payload comes from the REAL writer: tools/sdk-config-set.js
// run with a scripted terminal; its addVersion body is captured here and served back as versions/latest.
//   SCC-1  compatible: the set tool's own payload ⇒ «compatible: yes (ok)», exit 0
//   SCC-2  incompatible: that payload with mode production (namespace sandbox) — which the BASE parser (e6ba1065e) accepted — ⇒
//          «compatible: no · reason: malformed», exit 1
//   SCC-3  missing: versions/latest answers 404 ⇒ «compatible: no · reason: missing», exit 1
//   SCC-7  the placeholder: the documented {"mode":"off"} (payments/sdk/secrets.js) ⇒ «compatible: yes (off)», exit 0
//   SCC-4  no value, key or fragment: across ok / malformed / missing / off / 403, every output line is one of the fixed forms
//          AND no 4-character fragment of any config value (raw, base64, hex) appears in the output
//   SCC-5  pinned to --project xpizza-delivery: any other argument list is refused before any request
//   SCC-6  read-only: exactly one GET, to versions/latest:access of xpizza-delivery; the env binding is removed; no child process
// Run: node tools/sdk-config-check.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const cp = require('child_process');
const { EventEmitter } = require('events');

let pass = 0; const fails = [];
const cell = async (L, fn) => { try { await fn(L); pass += 1; console.log(`  ✓ ${L}`); } catch (e) { fails.push(L); console.log(`  ✗ ${L}: ${String((e && e.message) || e).split('\n')[0]}`); } };
const FN = path.join(__dirname, '..');
const ACCESS = 'https://secretmanager.googleapis.com/v1/projects/xpizza-delivery/secrets/SDK_PP_CONFIG/versions/latest:access';   // a fixed literal, never the tool's constant
const BASE = 'e6ba1065e';   // C-9b's base: the parser production ran before the strict mode ⇔ namespace pairing

// test credentials (an authorized_user ADC file, the only kind the vetting accepts besides a service account)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scc-'));
const adc = path.join(tmp, 'adc.json');
fs.writeFileSync(adc, JSON.stringify({ type: 'authorized_user', client_id: 'scc-client', client_secret: 'scc-client-secret', refresh_token: 'scc-refresh' }));
process.env.GOOGLE_APPLICATION_CREDENTIALS = adc;
delete process.env.SDK_PP_CONFIG;

// the network, answered by gaxios's own transport
const NET = { access: 'ok', served: null, captured: null, calls: [] };
const { Gaxios } = require('gaxios');
Gaxios.prototype._defaultAdapter = async function adapter(opts) {
  const url = String(opts.url); const method = String(opts.method || 'GET').toUpperCase();
  const ans = (status, data) => ({ config: opts, status, statusText: status < 400 ? 'OK' : 'Error', headers: {}, data, request: { responseURL: url } });   // gaxios itself turns a 4xx into its error
  if (/oauth2\.googleapis\.com\/token/.test(url)) return ans(200, { access_token: 'scc-at', expires_in: 3600, token_type: 'Bearer' });
  NET.calls.push({ url, method });
  if (url.endsWith(':addVersion')) {
    const body = opts.data !== undefined ? (typeof opts.data === 'string' ? JSON.parse(opts.data) : opts.data) : JSON.parse(String(opts.body));
    NET.captured = { data: body.payload.data, dataCrc32c: body.payload.dataCrc32c };
    return ans(200, { name: 'projects/123456/secrets/SDK_PP_CONFIG/versions/9', state: 'ENABLED' });
  }
  if (NET.access === '404') return ans(404, { error: { code: 404, status: 'NOT_FOUND' } });
  if (NET.access === '403') return ans(403, { error: { code: 403, status: 'PERMISSION_DENIED' } });
  return ans(200, { name: 'projects/123456/secrets/SDK_PP_CONFIG/versions/9', payload: NET.served });
};

// the REAL writer: tools/sdk-config-set.js through a scripted terminal
const VALUES = { mode: 'sandbox', namespace: 'sandbox', endpoint: 'https://sandbox.pixelpay-scc.test/', app_url: 'https://app-scc.test', key_id: 'KID-9q7w3e5v', auth_hash: 'AH-5t1y8u2k', secret: 'SEC-4r6p2z7j', merchant_email: 'merchant-scc@x.test', gw_token: 'GWT-8m3n1b6h' };
function tty(keys) {
  const t = new EventEmitter();
  Object.assign(t, { isTTY: true, isRaw: false, fd: 0, setRawMode(v) { t.isRaw = v; return t; }, pause() { return t; }, setEncoding() { return t; },
    resume() { const k = keys.shift(); if (k !== undefined) setImmediate(() => t.emit('data', `${k}\r`)); return t; } });
  return t;
}
const sink = () => { const s = { text: '', write(c) { s.text += String(c); return true; } }; return s; };
async function writtenPayload() {
  const SET = require('./sdk-config-set');
  const keys = SET.FIELDS.map((f) => VALUES[f]);
  const o = sink();
  const code = await SET.run({ input: tty(keys), output: o, out: o });
  assert.strictEqual(code, 0, 'the set tool wrote the config');
  assert.ok(NET.captured && typeof NET.captured.data === 'string', 'the addVersion payload was captured');
  return NET.captured;
}
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const textOf = (p) => Buffer.from(p.data, 'base64').toString('utf8');

// one check run: its output, exit code, the requests it made, and whether it touched child_process
async function check({ access = 'ok', served = null, argv = ['--project', 'xpizza-delivery'] } = {}) {
  NET.access = access; NET.served = served; NET.calls = [];
  const spawned = []; const saved = {};
  for (const k of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) { saved[k] = cp[k]; cp[k] = () => { spawned.push(k); throw new Error('child_process refused in this test'); }; }
  const o = sink();
  let code;
  try { code = await require('./sdk-config-check').run({ argv, out: o }); } finally { for (const k of Object.keys(saved)) cp[k] = saved[k]; }
  return { code, out: o.text, calls: NET.calls.slice(), spawned, envAfter: process.env.SDK_PP_CONFIG };
}
// the base parser, loaded from git at its own path (so its relative requires resolve)
function baseParse(raw) {
  const rel = 'xpizza-functions/payments/sdk/pixelpay-adapter.js';
  const src = cp.execFileSync('git', ['show', `${BASE}:${rel}`], { cwd: FN, encoding: 'utf8' });
  const file = path.join(FN, 'payments', 'sdk', 'pixelpay-adapter.js');
  const m = new Module(file, module); m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file));
  m._compile(src, file);
  return m.exports.parseConfig(raw);
}

const LINE = /^(compatible: yes \((ok|off)\)|compatible: no · reason: (missing|empty|unreadable|malformed|read_failed \((HTTP \d{3}|[A-Z]+|network|unreadable answer|checksum)\))|usage: --project xpizza-delivery)$/;
function fragments(v) {
  const out = new Set();
  for (const s of [v, b64(v), Buffer.from(v, 'utf8').toString('hex')]) for (let i = 0; i + 4 <= s.length; i += 1) out.add(s.slice(i, i + 4));
  return [...out];
}

(async () => {
  const written = await writtenPayload();
  const goodRaw = textOf(written);
  const bad = JSON.parse(goodRaw); bad.mode = 'production';
  const badRaw = JSON.stringify(bad);
  const runs = {};

  await cell('SCC-1: the set tool\'s own config is compatible', async () => {
    runs.ok = await check({ served: written });
    assert.strictEqual(runs.ok.out, 'compatible: yes (ok)\n');
    assert.strictEqual(runs.ok.code, 0);
  });
  await cell('SCC-2: a config the base parser accepted is malformed now', async () => {
    assert.ok(baseParse(badRaw), 'the base parser (e6ba1065e) accepted production + sandbox');
    assert.strictEqual(require('../payments/sdk/pixelpay-adapter').parseConfig(badRaw), null, 'this parser rejects it');
    runs.bad = await check({ served: { data: b64(badRaw) } });
    assert.strictEqual(runs.bad.out, 'compatible: no · reason: malformed\n');
    assert.strictEqual(runs.bad.code, 1);
  });
  await cell('SCC-3: no version is the missing config', async () => {
    runs.missing = await check({ access: '404' });
    assert.strictEqual(runs.missing.out, 'compatible: no · reason: missing\n');
    assert.strictEqual(runs.missing.code, 1);
  });
  await cell('SCC-7: the off placeholder is compatible', async () => {
    runs.off = await check({ served: { data: b64('{"mode":"off"}') } });
    assert.strictEqual(runs.off.out, 'compatible: yes (off)\n');
    assert.strictEqual(runs.off.code, 0);
  });
  await cell('SCC-4: no value, key or fragment in any output', async () => {
    runs.denied = await check({ access: '403' });
    assert.strictEqual(runs.denied.out, 'compatible: no · reason: read_failed (HTTP 403)\n');
    const needles = new Set();
    for (const v of [...Object.values(VALUES), goodRaw, badRaw]) for (const f of fragments(v)) needles.add(f);
    for (const [name, r] of Object.entries(runs)) {
      assert.ok(r && typeof r.out === 'string', `the ${name} run happened`);
      for (const line of r.out.split('\n').filter(Boolean)) assert.ok(LINE.test(line), `the ${name} output is not one of the fixed lines`);
      for (const n of needles) assert.ok(!r.out.includes(n), `a value fragment reached the ${name} output`);
    }
  });
  await cell('SCC-5: only --project xpizza-delivery is accepted', async () => {
    for (const argv of [[], ['--project'], ['--project', 'xpizza-staging'], ['--project', 'xpizza-delivery', '--version'], ['xpizza-delivery']]) {
      const r = await check({ served: written, argv });
      assert.strictEqual(r.out, 'usage: --project xpizza-delivery\n', `refused: ${JSON.stringify(argv)}`);
      assert.strictEqual(r.code, 2);
      assert.deepStrictEqual(r.calls, [], 'no request before the argument check');
    }
  });
  await cell('SCC-6: one GET of versions/latest:access, nothing left bound, no child process', async () => {
    for (const r of [runs.ok, runs.bad, runs.missing, runs.off]) {
      assert.deepStrictEqual(r.calls, [{ url: ACCESS, method: 'GET' }]);
      assert.strictEqual(r.envAfter, undefined, 'SDK_PP_CONFIG is not left in the environment');
      assert.deepStrictEqual(r.spawned, []);
    }
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nsdk-config-check: ${pass} passed, ${fails.length} failed`);
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.log(`  ✗ harness: ${String((e && e.message) || e).split('\n')[0]}`); process.exit(1); });
