'use strict';
// Codex #776 P2-3 / #779 — tools/sdk-config-check.js, the owner's READ-ONLY SDK_PP_CONFIG compatibility check. Every case runs the
// FULL entry point in a CHILD PROCESS (test/fixtures/sdkcheck-runner.js: the tool AS MAIN, its own launch guard and handlers), with
// synthetic credentials and a synthetic transport below the real google-auth-library / gaxios stack, and the test reads EVERYTHING the
// process printed (stdout, stderr, console). The payload comes from the REAL writer: tools/sdk-config-set.js, run in this process with a
// scripted terminal; its addVersion body is captured and served back as versions/latest.
//   SCC-1  compatible: the set tool's own payload ⇒ «compatible: yes (ok)», exit 0
//   SCC-2  incompatible: that payload with mode production (namespace sandbox) — which the BASE parser (e6ba1065e) accepted — ⇒
//          «compatible: no · reason: malformed», exit 1
//   SCC-3  missing: versions/latest answers 404 ⇒ «compatible: no · reason: missing», exit 1
//   SCC-7  the placeholder: the documented {"mode":"off"} (payments/sdk/secrets.js) ⇒ «compatible: yes (off)», exit 0
//   SCC-9  every other outcome is ONE fixed «unknown» line, exit 2: usage, credentials (+ its one fixed hint), launch_refused (a
//          diagnostic env, a Node flag), read_failed (403, network, an answer without a payload), internal (an uncaught throw)
//   SCC-4  no value, key, message or fragment: on EVERY run above, stdout is exactly one line of the vocabulary, stderr is empty, and
//          no 4-character fragment of any config value, credential, token or error message (raw, base64, hex) appears anywhere
//   SCC-5  pinned to --project xpizza-delivery: any other argument list is the usage line, before any request
//   SCC-6  read-only: exactly one GET, to versions/latest:access of xpizza-delivery; no child process; the env binding is removed
//   SCC-8  never imported at runtime: no module in index.js's static require closure (every deployed export) is the tool
//   SCC-10 the .sh wrapper: core dumps on ⇒ the launch_refused line only; core dumps off ⇒ the tool runs (no args ⇒ the usage line)
//   SCC-11 a clean environment (Codex #781/#783): the wrapper under a hostile caller (NODE_DEBUG=module, an invalid NODE_OPTIONS,
//          --inspect, a malformed OPENSSL_CONF, SSLKEYLOGFILE, PATH=/nonexistent, a junk var) gives the SAME one line as a clean caller,
//          empty stderr, exit 2, and nothing written at SSLKEYLOGFILE; core dumps on with PATH=/nonexistent ⇒ the refusal line only
// Run: node tools/sdk-config-check.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');
const cp = require('child_process');
const { EventEmitter } = require('events');

let pass = 0; const fails = [];
const cell = async (L, fn) => { try { await fn(L); pass += 1; console.log(`  ✓ ${L}`); } catch (e) { fails.push(L); console.log(`  ✗ ${L}: ${String((e && e.message) || e).split('\n')[0]}`); } };
const FN = path.join(__dirname, '..');
const RUNNER = path.join(FN, 'test', 'fixtures', 'sdkcheck-runner.js');
const ACCESS = 'https://secretmanager.googleapis.com/v1/projects/xpizza-delivery/secrets/SDK_PP_CONFIG/versions/latest:access';   // a fixed literal, never the tool's constant
const BASE = 'e6ba1065e';   // C-9b's base: the parser production ran before the strict mode ⇔ namespace pairing
// the vocabulary, written out here (never the tool's own table: dropping or changing a line there goes red here)
const VOCAB = new Set(['compatible: yes (ok)', 'compatible: yes (off)', 'compatible: no · reason: missing', 'compatible: no · reason: empty',
  'compatible: no · reason: unreadable', 'compatible: no · reason: malformed', 'compatible: unknown · reason: usage',
  'compatible: unknown · reason: launch_refused', 'compatible: unknown · reason: read_failed', 'compatible: unknown · reason: internal',
  'compatible: unknown · reason: credentials · run gcloud auth application-default login']);
const S = crypto.randomBytes(5).toString('hex');   // this run's sentinel
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scc-'));
const ADC = { type: 'authorized_user', client_id: `cid${S}.apps.googleusercontent.com`, client_secret: `csec${S}`, refresh_token: `rt${S}` };
const adcPath = path.join(tmp, 'adc.json'); fs.writeFileSync(adcPath, JSON.stringify(ADC));
const ATOKEN = `at${S}`;
const VALUES = { mode: 'sandbox', namespace: 'sandbox', endpoint: `https://pp${S}.test/`, app_url: `https://app${S}.test`, key_id: `KID${S}`, auth_hash: `AH${S}`, secret: `SEC${S}`, merchant_email: `m${S}@x.test`, gw_token: `GWT${S}` };

// ── the REAL writer, in this process: tools/sdk-config-set.js through a scripted terminal and gaxios's own transport ──
let captured = null;
const { Gaxios } = require('gaxios');
Gaxios.prototype._defaultAdapter = async function adapter(opts) {
  const url = String(opts.url);
  const ans = (status, data) => ({ config: opts, status, statusText: 'OK', headers: {}, data, request: { responseURL: url } });
  if (/oauth2\.googleapis\.com\/token/.test(url)) return ans(200, { access_token: ATOKEN, expires_in: 3600, token_type: 'Bearer' });
  const body = opts.data !== undefined ? (typeof opts.data === 'string' ? JSON.parse(opts.data) : opts.data) : JSON.parse(String(opts.body));
  captured = { data: body.payload.data, dataCrc32c: body.payload.dataCrc32c };
  return ans(200, { name: 'projects/123456/secrets/SDK_PP_CONFIG/versions/9', state: 'ENABLED' });
};
function tty(keys) {
  const t = new EventEmitter();
  Object.assign(t, { isTTY: true, isRaw: false, fd: 0, setRawMode(v) { t.isRaw = v; return t; }, pause() { return t; }, setEncoding() { return t; },
    resume() { const k = keys.shift(); if (k !== undefined) setImmediate(() => t.emit('data', `${k}\r`)); return t; } });
  return t;
}
async function writtenPayload() {
  const SET = require('./sdk-config-set');
  process.env.GOOGLE_APPLICATION_CREDENTIALS = adcPath;
  const o = { write() { return true; } };
  const code = await SET.run({ input: tty(SET.FIELDS.map((f) => VALUES[f])), output: o, out: o });
  delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
  assert.strictEqual(code, 0, 'the set tool wrote the config');
  assert.ok(captured && typeof captured.data === 'string', 'the addVersion payload was captured');
  return captured;
}
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const textOf = (p) => Buffer.from(p.data, 'base64').toString('utf8');

// ── one full-entry-point run in a child process ──
let seq = 0;
function launch({ net = 'ok', served = null, args = ['--project', 'xpizza-delivery'], env = {}, nodeArgs = [], adc = adcPath, crash = false } = {}) {
  seq += 1;
  const report = path.join(tmp, `report-${seq}.json`); const payload = path.join(tmp, `payload-${seq}.json`);
  if (served) fs.writeFileSync(payload, JSON.stringify(served));
  const r = cp.spawnSync(process.execPath, [...nodeArgs, RUNNER], {
    cwd: tmp, encoding: 'utf8', timeout: 20000,
    env: { PATH: process.env.PATH, HOME: tmp, TMPDIR: tmp, ...(adc ? { GOOGLE_APPLICATION_CREDENTIALS: adc } : {}), SCC_NET: net, SCC_PAYLOAD: payload, SCC_REPORT: report, SCC_ARGS: JSON.stringify(args), SCC_ATOKEN: ATOKEN, SCC_SENTINEL: `ERR${S}`, ...(crash ? { SCC_CRASH: '1' } : {}), ...env },
  });
  let rep = null; try { rep = JSON.parse(fs.readFileSync(report, 'utf8')); } catch (_) { rep = null; }
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '', report: rep };
}
const only = (r, line, code, label) => {
  assert.strictEqual(r.stdout, `${line}\n`, `${label}: stdout`);
  assert.strictEqual(r.stderr, '', `${label}: stderr is empty`);
  assert.strictEqual(r.code, code, `${label}: exit code`);
};
// the base parser, loaded from git at its own path (so its relative requires resolve)
function baseParse(raw) {
  const rel = 'xpizza-functions/payments/sdk/pixelpay-adapter.js';
  const src = cp.execFileSync('git', ['show', `${BASE}:${rel}`], { cwd: FN, encoding: 'utf8' });
  const file = path.join(FN, 'payments', 'sdk', 'pixelpay-adapter.js');
  const m = new Module(file, module); m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file));
  m._compile(src, file);
  return m.exports.parseConfig(raw);
}
function fragments(v) {
  const out = new Set();
  for (const s of [v, b64(v), Buffer.from(v, 'utf8').toString('hex')]) for (let i = 0; i + 4 <= s.length; i += 1) out.add(s.slice(i, i + 4));
  return [...out];
}
// index.js's static require closure: every relative require('<literal>') of every module it reaches
function requireClosure(entry) {
  const acorn = require('acorn');
  const seen = new Set(); const q = [entry];
  while (q.length) {
    const f = q.pop(); if (seen.has(f)) continue; seen.add(f);
    let ast; try { ast = acorn.parse(fs.readFileSync(f, 'utf8'), { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true }); } catch (_) { continue; }
    const walk = (n) => {
      if (!n || typeof n.type !== 'string') return;
      if (n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'require' && n.arguments[0] && typeof n.arguments[0].value === 'string' && /^\.\.?\//.test(n.arguments[0].value)) {
        const b = path.resolve(path.dirname(f), n.arguments[0].value);
        for (const c of [b, `${b}.js`, path.join(b, 'index.js')]) if (fs.existsSync(c) && fs.statSync(c).isFile()) { q.push(c); break; }
      }
      for (const k of Object.keys(n)) { const v = n[k]; if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v.type === 'string') walk(v); }
    };
    walk(ast);
  }
  return seen;
}

(async () => {
  const written = await writtenPayload();
  const goodRaw = textOf(written);
  const bad = JSON.parse(goodRaw); bad.mode = 'production';
  const badRaw = JSON.stringify(bad);
  const runs = {};

  await cell('SCC-1: the set tool\'s own config is compatible', async () => {
    runs.ok = launch({ served: written });
    only(runs.ok, 'compatible: yes (ok)', 0, 'ok');
  });
  await cell('SCC-2: a config the base parser accepted is malformed now', async () => {
    assert.ok(baseParse(badRaw), 'the base parser (e6ba1065e) accepted production + sandbox');
    assert.strictEqual(require('../payments/sdk/pixelpay-adapter').parseConfig(badRaw), null, 'this parser rejects it');
    runs.bad = launch({ served: { data: b64(badRaw) } });
    only(runs.bad, 'compatible: no · reason: malformed', 1, 'malformed');
  });
  await cell('SCC-3: no version is the missing config', async () => {
    runs.missing = launch({ net: '404' });
    only(runs.missing, 'compatible: no · reason: missing', 1, 'missing');
  });
  await cell('SCC-7: the off placeholder is compatible', async () => {
    runs.off = launch({ served: { data: b64('{"mode":"off"}') } });
    only(runs.off, 'compatible: yes (off)', 0, 'off');
  });
  await cell('SCC-9: every other outcome is one fixed unknown line', async () => {
    const U = (r) => `compatible: unknown · reason: ${r}`;
    runs.usage = launch({ args: [] }); only(runs.usage, U('usage'), 2, 'usage');
    runs.cred = launch({ adc: path.join(tmp, 'no-such-adc.json') }); only(runs.cred, U('credentials · run gcloud auth application-default login'), 2, 'credentials');
    fs.writeFileSync(path.join(tmp, 'ext.json'), JSON.stringify({ type: 'external_account', credential_source: { executable: { command: `x${S}` } } }));
    runs.ext = launch({ adc: path.join(tmp, 'ext.json') }); only(runs.ext, U('credentials · run gcloud auth application-default login'), 2, 'external account');
    runs.flag = launch({ nodeArgs: ['--trace-uncaught'] }); only(runs.flag, U('launch_refused'), 2, 'a Node flag');
    runs.denied = launch({ net: '403' }); only(runs.denied, U('read_failed'), 2, '403');
    runs.net = launch({ net: 'net' }); only(runs.net, U('read_failed'), 2, 'network');
    runs.noPayload = launch({ net: 'bad' }); only(runs.noPayload, U('read_failed'), 2, 'no payload');
    runs.crc = launch({ served: { data: written.data, dataCrc32c: '1' } }); only(runs.crc, U('read_failed'), 2, 'checksum');
    runs.crash = launch({ net: 'hang', crash: true }); only(runs.crash, U('internal'), 2, 'an uncaught throw');
  });
  await cell('SCC-4: no value, key or fragment in any output', async () => {
    const needles = new Set();
    for (const [k, v] of Object.entries(VALUES)) if (k !== 'mode' && k !== 'namespace') for (const f of fragments(v)) needles.add(f);
    for (const v of [ADC.client_id, ADC.client_secret, ADC.refresh_token, ATOKEN, `ERR${S}`, written.data]) for (const f of fragments(v)) needles.add(f);
    for (const [name, r] of Object.entries(runs)) {
      assert.ok(r && typeof r.stdout === 'string', `the ${name} run happened`);
      const lines = r.stdout.split('\n').filter(Boolean);
      assert.strictEqual(lines.length, 1, `the ${name} run printed exactly one line`);
      assert.ok(VOCAB.has(lines[0]), `the ${name} line is in the vocabulary`);
      assert.strictEqual(r.stderr, '', `the ${name} run wrote nothing to stderr`);
      for (const n of needles) assert.ok(!r.stdout.includes(n) && !r.stderr.includes(n), `a value fragment reached the ${name} output`);
      for (const w of ['sandbox', 'production']) assert.ok(!r.stdout.includes(w), `an enum value reached the ${name} output`);
    }
  });
  await cell('SCC-5: only --project xpizza-delivery is accepted', async () => {
    for (const args of [[], ['--project'], ['--project', 'xpizza-staging'], ['--project', 'xpizza-delivery', '--version'], ['xpizza-delivery']]) {
      const r = launch({ served: written, args });
      only(r, 'compatible: unknown · reason: usage', 2, `refused ${JSON.stringify(args)}`);
      assert.deepStrictEqual(r.report && r.report.calls, [], 'no request before the argument check');
    }
  });
  await cell('SCC-6: one GET of versions/latest:access, nothing left bound, no child process', async () => {
    for (const r of [runs.ok, runs.bad, runs.missing, runs.off]) {
      assert.deepStrictEqual(r.report && r.report.calls, [{ url: ACCESS, method: 'GET' }]);
      assert.deepStrictEqual(r.report.spawned, []);
    }
    const T = require('./sdk-config-check');
    delete process.env.SDK_PP_CONFIG;
    assert.strictEqual(T.verdictOf(goodRaw), 'ok');
    assert.strictEqual(process.env.SDK_PP_CONFIG, undefined, 'SDK_PP_CONFIG is not left in the environment');
  });
  await cell('SCC-8: no deployed export can reach the check tool', async () => {
    const c = requireClosure(path.join(FN, 'index.js'));
    assert.ok(c.has(path.join(FN, 'payments', 'sdk', 'deps.js')) && c.has(path.join(FN, 'payments', 'sdk', 'config-health.js')), 'premise: the closure reaches the SDK runtime');
    assert.ok(!c.has(path.join(FN, 'tools', 'sdk-config-check.js')), 'a runtime module requires tools/sdk-config-check.js');
  });
  await cell('SCC-10: the wrapper prints only the fixed line', async () => {
    const sh = path.join(FN, 'tools', 'sdk-config-check.sh');
    const on = cp.spawnSync('/bin/sh', ['-c', `ulimit -c unlimited 2>/dev/null || exit 9; exec /bin/sh '${sh}' --project xpizza-delivery`], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    if (on.status !== 9) { runs.shOn = { stdout: on.stdout, stderr: on.stderr }; only({ code: on.status, stdout: on.stdout, stderr: on.stderr }, 'compatible: unknown · reason: launch_refused', 2, 'core dumps on'); }
    const off = cp.spawnSync('/bin/sh', ['-c', `ulimit -c 0; exec /bin/sh '${sh}'`], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    only({ code: off.status, stdout: off.stdout, stderr: off.stderr }, 'compatible: unknown · reason: usage', 2, 'core dumps off, no args');
  });

  await cell('SCC-11: the wrapper runs node in a clean environment', async () => {
    const sh = path.join(FN, 'tools', 'sdk-config-check.sh');
    const CRED = 'compatible: unknown · reason: credentials · run gcloud auth application-default login';
    const keylog = path.join(tmp, `keylog-${S}.txt`);
    const badSsl = path.join(tmp, 'openssl.cnf'); fs.writeFileSync(badSsl, `[ not a section ${S}\n= = =\n`);
    // the ADC points at a missing file: the tool's own credentials line, before any request — proves node ran, and ran clean
    const base = { HOME: tmp, GOOGLE_APPLICATION_CREDENTIALS: path.join(tmp, 'no-such-adc.json') };
    const hostile = { ...base, NODE_DEBUG: 'module', NODE_OPTIONS: '--no-such-node-flag-scc --inspect=127.0.0.1:0', OPENSSL_CONF: badSsl,
      SSLKEYLOGFILE: keylog, NODE_INSPECT_RESUME_ON_START: '1', SCC_JUNK: `junk${S}`, PATH: '/nonexistent' };
    const wrap = (env, core = 'ulimit -c 0;') => {
      const r = cp.spawnSync('/bin/sh', ['-c', `${core} exec /bin/sh '${sh}' --project xpizza-delivery`], { encoding: 'utf8', timeout: 20000, env });
      return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
    };
    only(wrap(base), CRED, 2, 'a clean caller');
    only(wrap(hostile), CRED, 2, 'a hostile caller (NODE_DEBUG, NODE_OPTIONS, --inspect, OPENSSL_CONF, SSLKEYLOGFILE, PATH, junk)');
    assert.ok(!fs.existsSync(keylog), 'nothing is written at SSLKEYLOGFILE');
    const on = cp.spawnSync('/bin/sh', ['-c', `ulimit -c unlimited 2>/dev/null || exit 9; exec /bin/sh '${sh}' --project xpizza-delivery`], { encoding: 'utf8', env: { ...hostile } });
    if (on.status !== 9) only({ code: on.status, stdout: on.stdout || '', stderr: on.stderr || '' }, 'compatible: unknown · reason: launch_refused', 2, 'core dumps on, PATH=/nonexistent');
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nsdk-config-check: ${pass} passed, ${fails.length} failed`);
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.log(`  ✗ harness: ${String((e && e.message) || e).split('\n')[0]}`); process.exit(1); });
