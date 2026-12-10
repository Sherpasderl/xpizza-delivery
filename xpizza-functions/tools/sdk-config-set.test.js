'use strict';
// PLAN-capp-S1-admission r4 §2.4 — the owner's SDK_PP_CONFIG tool, its launch guard, its hidden prompt and its core-dump wrapper.
//   S1-13   the secret appears nowhere — success, a validation refusal, HTTP 403, a network failure, a cancel — through the REAL
//           google-auth-library / gaxios stack (gaxios's transport answers), scanning stdout, stderr and every NEW or MODIFIED file
//           under the run's cwd, TMPDIR and HOME/.config for the sentinel AND the whole payload, raw / base64 / base64url / hex /
//           Buffer-JSON / byte-array; no child process; no unhandled rejection
//   S1-13b  the failure path reduces the error (never printed, never rethrown)
//   S1-13c  the REAL default transport (node-fetch + node https; substituted only below tls.connect) with a synthetic ADC token: a
//           normal launch leaks neither the token nor the payload; NODE_DEBUG=https is refused before authentication
//   S1-13d  every unsafe diagnostic launch (env or flag, any spelling) is refused before any input — from a FIXED literal list here,
//           never the tool's own constant (dropping an entry there leaves its input here, and that input goes red)
//   S1-14   the hidden prompt: TTY only, no echo, cancel / EOF / SIGINT, the terminal always restored
// Run: node tools/sdk-config-set.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawnSync, spawn } = require('child_process');   // spawnSync: the shell wrapper cells only
const { EventEmitter } = require('events');

let pass = 0; const fails = [];
const cell = async (L, fn) => { try { await fn(L); pass += 1; console.log(`  ✓ ${L}`); } catch (e) { fails.push(L); console.log(`  ✗ ${L}: ${String((e && e.message) || e).split('\n')[0]}`); } };
const FN = path.join(__dirname, '..');
const RUNNER = path.join(FN, 'test', 'fixtures', 's1-tool-runner.js');
const SAFE_ENV = () => { const e = { PATH: process.env.PATH }; return e; };   // a clean launch: none of the inherited diagnostics

// ── a sandboxed run: its own cwd / TMPDIR / HOME, the files there snapshotted before and after ──
function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 's1-tool-'));
  const dirs = { cwd: path.join(root, 'cwd'), tmp: path.join(root, 'tmp'), home: path.join(root, 'home'), out: path.join(root, 'out') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  fs.mkdirSync(path.join(dirs.home, '.config'), { recursive: true });
  fs.writeFileSync(path.join(dirs.home, '.config', 'pre-existing.txt'), 'untouched');
  return { root, ...dirs };
}
function snap(dirs) {
  const m = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { const b = fs.readFileSync(p); m[p] = crypto.createHash('sha256').update(b).digest('hex'); } } };
  for (const d of dirs) if (fs.existsSync(d)) walk(d);
  return m;
}
const changed = (a, b) => Object.keys(b).filter((p) => a[p] !== b[p]);
// every recoverable form of a secret string
function forms(s) {
  const b = Buffer.from(s, 'utf8');
  return [s, b.toString('base64'), b.toString('base64url'), b.toString('hex'), JSON.stringify({ type: 'Buffer', data: [...b] }), JSON.stringify([...b]), [...b].join(',')];
}
function scan(texts, needles, label) {
  for (const n of needles) for (const f of forms(n)) for (const [where, t] of texts) assert.ok(!t.includes(f), `${label} (found in ${where})`);
}
// async (spawn, not spawnSync): S1-13c's server answers from THIS process while the child runs
async function launch({ env = {}, args = [], keys = [], net = 'none', eof = false, box = sandbox(), adc = null } = {}) {
  if (adc) fs.writeFileSync(path.join(box.home, 'adc.json'), JSON.stringify(adc));
  const report = path.join(box.out, 'report.json');
  const before = snap([box.cwd, box.tmp, path.join(box.home, '.config')]);
  const r = await new Promise((resolve) => {
    const c = spawn(process.execPath, [...args, RUNNER], {
      cwd: box.cwd, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...SAFE_ENV(), HOME: box.home, TMPDIR: box.tmp, S1_RUNNER_KEYS: JSON.stringify(keys), S1_RUNNER_NET: net, S1_RUNNER_REPORT: report, S1_RUNNER_EOF: eof ? '1' : '0', ...(adc ? { GOOGLE_APPLICATION_CREDENTIALS: path.join(box.home, 'adc.json') } : {}), ...env },
    });
    let stdout = ''; let stderr = '';
    c.stdout.setEncoding('utf8'); c.stderr.setEncoding('utf8');
    // --inspect-brk holds the process before ANY code until a debugger attaches: attach a real one (the inspector protocol) and let it
    // run — exactly an owner launching under a debugger — so the launch guard, the first statement, is what answers
    // (attached once the command is acknowledged, then detached — a session still open at exit would hold the process)
    let attached = !args.some((a) => /^--inspect-brk(=|$)/.test(a));
    const attach = (url) => { attached = true; const ws = new WebSocket(url); ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.runIfWaitingForDebugger' })); ws.onmessage = (e) => { if (JSON.parse(String(e.data)).id === 1) ws.close(); }; ws.onerror = () => {}; };
    c.stdout.on('data', (d) => { stdout += d; });
    c.stderr.on('data', (d) => { stderr += d; const m = !attached && /Debugger listening on (ws:\/\/\S+)/.exec(stderr); if (m) attach(m[1]); });
    const t = setTimeout(() => c.kill('SIGKILL'), 20000);
    c.on('close', (status) => { clearTimeout(t); resolve({ status, stdout, stderr }); });
  });
  const after = snap([box.cwd, box.tmp, path.join(box.home, '.config')]);
  let rep = null; try { rep = JSON.parse(fs.readFileSync(report, 'utf8')); } catch (_) { rep = null; }
  const files = changed(before, after).map((p) => [p, fs.readFileSync(p, 'latin1')]);
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', files, report: rep, box };
}
const SENT = () => `S1SENTINEL${crypto.randomBytes(6).toString('hex')}`;
// a config whose enum fields are valid and whose every free-text field carries the sentinel
const answers = (s, over = {}) => {
  const c = { mode: 'production', namespace: 'prod', endpoint: `https://pay.example.hn/${s}`, app_url: `https://app.example.hn/${s}`, key_id: `k_${s}`, auth_hash: `h_${s}`, secret: `x_${s}`, merchant_email: `${s}@example.hn`, gw_token: `g_${s}`, ...over };
  return [c.mode, c.namespace, c.endpoint, c.app_url, c.key_id, c.auth_hash, c.secret, c.merchant_email, c.gw_token];
};
const payloadOf = (keys) => JSON.stringify({ mode: keys[0], namespace: keys[1], endpoint: keys[2], app_url: keys[3], key_id: keys[4], auth_hash: keys[5], secret: keys[6], merchant_email: keys[7], gw_token: keys[8] === '' ? null : keys[8] });
const ADC = (rt) => ({ type: 'authorized_user', client_id: 'cid.apps.googleusercontent.com', client_secret: 'csec', refresh_token: rt });

(async () => {
  // ═══ S1-14: the hidden prompt ═══
  await cell('S1-14: the terminal is always restored; nothing echoed', async () => {
    const { hiddenPrompt } = require('./lib/hidden-prompt');
    const fake = () => { const t = new EventEmitter(); Object.assign(t, { isTTY: true, isRaw: false, raw: [], setRawMode(v) { t.raw.push(v); t.isRaw = v; }, resume() {}, pause() {} }); return t; };
    const sink = () => { const o = { text: '', write(s) { o.text += s; return true; } }; return o; };
    await assert.rejects(hiddenPrompt('x: ', { input: { isTTY: false }, output: sink() }), (e) => e.code === 'not_tty', 'S1-14: a non-terminal is refused');
    { const t = fake(); const o = sink(); const p = hiddenPrompt('secret: ', { input: t, output: o }); t.emit('data', 'ab'); t.emit('data', 'X\u007fc\r');
      assert.strictEqual(await p, 'abc', 'S1-14: the typed line (backspace honoured)');
      assert.deepStrictEqual([o.text, t.raw, t.isRaw], ['secret: \n', [true, false], false], 'S1-14: no echo; the terminal is always restored'); }
    for (const [label, act] of [['Ctrl-C', (t) => t.emit('data', 'ab\u0003')], ['Ctrl-D', (t) => t.emit('data', '\u0004')], ['EOF', (t) => t.emit('end')], ['SIGINT', () => process.emit('SIGINT')]]) {
      const t = fake(); const o = sink(); const p = hiddenPrompt('s: ', { input: t, output: o }); act(t);
      await assert.rejects(p, (e) => e.code === 'cancelled', `S1-14: ${label} cancels`);
      assert.deepStrictEqual([t.raw, t.isRaw, o.text], [[true, false], false, 's: \n'], `S1-14: the terminal is always restored (${label})`);
    }
    // Codex #698 P3: a failure DURING setup (after raw mode is on) still restores the terminal and removes every listener
    for (const [label, over] of [['resume() throws', (t) => { t.resume = () => { throw new Error('boom'); }; }], ['a listener cannot be added', (t) => { t.on = () => { throw new Error('boom'); }; }]]) {
      const t = fake(); over(t); const o = sink();
      await assert.rejects(hiddenPrompt('s: ', { input: t, output: o }), (e) => e && e.code === 'failed', `S1-14: a setup failure rejects as failed (${label})`);
      assert.deepStrictEqual([t.raw, t.isRaw, t.listenerCount('data'), t.listenerCount('end'), process.listenerCount('SIGINT')], [[true, false], false, 0, 0, 0], `S1-14: the terminal is restored on a thrown setup (${label})`);
    }
    assert.strictEqual(process.listenerCount('SIGINT'), 0, 'S1-14: no SIGINT listener left behind');
  });

  // ═══ S1-13d: every unsafe launch is refused before any input (a FIXED literal list) ═══
  await cell('S1-13d: unsafe diagnostics fail before secret input', async () => {
    const ENV_CASES = [['NODE_DEBUG', 'https'], ['NODE_DEBUG', ''], ['NODE_OPTIONS', '--no-warnings'], ['DEBUG', '*'], ['GOOGLE_SDK_NODE_LOGGING', '*'], ['GAXIOS_DEBUG', '1'], ['SSLKEYLOGFILE', 'KEYLOGFILE_PATH'], ['NODE_V8_COVERAGE', 'COVDIR'],
      ['GOOGLE_EXTERNAL_ACCOUNT_ALLOW_EXECUTABLES', '1']];   // Codex #698 P2-2: a credential helper may never be executed
    const FLAG_CASES = [['--inspect=0', '--inspect'], ['--inspect-brk=0', '--inspect-brk'], ['--heapsnapshot-signal=SIGUSR2', '--heapsnapshot-signal'], ['--heapsnapshot_signal=SIGUSR2', '--heapsnapshot-signal'],
      ['--heapsnapshot-near-heap-limit=1', '--heapsnapshot-near-heap-limit'], ['--abort-on-uncaught-exception', '--abort-on-uncaught-exception'], ['--abort_on_uncaught_exception', '--abort-on-uncaught-exception'],
      ['--report-on-signal', '--report-on-signal'], ['--report-uncaught-exception', '--report-uncaught-exception'], ['--prof', '--prof'], ['--trace-warnings', '--trace-warnings'], ['--trace_uncaught', '--trace-uncaught'],
      ['--tls-keylog=KEYLOG', '--tls-keylog'], ['--diagnostic-dir=DIAG', '--diagnostic-dir'], ['--heap-prof', '--heap-prof'], ['--cpu-prof', '--cpu-prof'],
      // Codex #698 P1: the heap-snapshot family the old prefix list missed, both spellings — and a harmless flag: the tool accepts NO flag at all
      ['--heap-snapshot-on-oom', '--heap-snapshot-on-oom'], ['--heap_snapshot_on_gc=1', '--heap-snapshot-on-gc'], ['--no-deprecation', '--no-deprecation']];
    const S = SENT(); const keys = answers(S);
    const check = (r, name, label) => {
      assert.strictEqual(r.status, 2, `S1-13d: unsafe diagnostics fail before secret input (${label}: exit ${r.status}; ${r.stderr.slice(0, 160)})`);
      assert.ok(r.stderr.includes(name), `S1-13d: the setting's NAME is printed (${label})`);
      assert.ok(!/mode: /.test(r.stderr), `S1-13d: unsafe diagnostics fail before secret input (${label}: a prompt was shown)`);
      assert.ok(r.report && r.report.rawCalls.length === 0 && !r.report.loaded.some((m) => /google-auth-library|hidden-prompt/.test(m)), `S1-13d: unsafe diagnostics fail before secret input (${label}: nothing loaded, no terminal)`);
      scan([['stdout', r.stdout], ['stderr', r.stderr]], [S], `S1-13d: no value printed (${label})`);
    };
    for (const [name, value] of ENV_CASES) {
      const box = sandbox();
      const v = value === 'KEYLOGFILE_PATH' ? path.join(box.tmp, 'k.log') : value === 'COVDIR' ? path.join(box.tmp, 'cov') : value;
      const r = await launch({ env: { [name]: v }, keys, box });
      check(r, name, `env ${name}`);
      if (v) assert.ok(!r.stderr.includes(v) || v === '*' || v === '1', `S1-13d: never the value (${name})`);
    }
    for (const [flag, name] of FLAG_CASES) {
      const box = sandbox();
      const f = flag.replace('KEYLOG', path.join(box.tmp, 'k.log')).replace('DIAG', path.join(box.tmp, 'diag'));
      const r = await launch({ args: [f], keys, box });
      check(r, name, `flag ${flag}`);
    }
  });
  await cell('S1-13d-sh: the wrapper refuses while core dumps are on', async () => {
    const sh = path.join(FN, 'tools', 'sdk-config-set.sh');
    const on = spawnSync('/bin/sh', ['-c', `ulimit -c unlimited 2>/dev/null || exit 9; exec /bin/sh '${sh}'`], { encoding: 'utf8', env: SAFE_ENV(), input: '' });
    if (on.status !== 9) assert.deepStrictEqual([on.status, /core dumps are on/.test(on.stderr), /mode: |terminal/.test(on.stderr)], [2, true, false], `S1-13d: unsafe diagnostics fail before secret input (core dumps on: ${on.stderr.slice(0, 120)})`);
    const cbox = sandbox(); const cpath = path.join(cbox.home, 'adc.json'); fs.writeFileSync(cpath, JSON.stringify(ADC('r_sh')));   // an allowed source (#698 P2-2)
    const off = spawnSync('/bin/sh', ['-c', `ulimit -c 0; exec /bin/sh '${sh}'`], { encoding: 'utf8', env: { ...SAFE_ENV(), GOOGLE_APPLICATION_CREDENTIALS: cpath }, input: '' });
    assert.deepStrictEqual([off.status, /run this in your own terminal/.test(off.stderr)], [2, true], `S1-13d: core dumps off ⇒ the tool runs (and, with no terminal, refuses there: ${off.stderr.slice(0, 120)})`);
  });

  // ═══ S1-13 / S1-13b: the secret appears nowhere, on every path ═══
  await cell('S1-13: the secret appears nowhere (success, refusal, 403, network, cancel)', async () => {
    const S = SENT(); const AT = `S1AUTHSENTINEL${crypto.randomBytes(6).toString('hex')}`; const RT = `S1REFRESH${crypto.randomBytes(6).toString('hex')}`;
    const good = answers(S);
    const cases = [
      ['success', good, 'adapter:ok', 0, /^valid · production · prod · pay\.example\.hn\nwritten · version 7\nredeploy \(owner\): firebase deploy --only functions:[A-Za-z,:]+ --project xpizza-delivery\n$/],
      ['a validation refusal', answers(S, { namespace: 'sandbox' }), 'adapter:ok', 1, /^$/],
      ['HTTP 403', good, 'adapter:403', 1, /^valid · production · prod · pay\.example\.hn\n$/],
      ['a network failure', good, 'adapter:net', 1, /^valid · production · prod · pay\.example\.hn\n$/],
      ['a cancel at the third field', [good[0], good[1], '\u0003'], 'adapter:ok', 2, /^$/],
    ];
    for (const [label, keys, net, code, outRe] of cases) {
      const r = await launch({ keys, net, adc: ADC(RT), env: { S1_RUNNER_ATOKEN: AT } });
      assert.ok(r.report && r.report.spawned.length === 0, `S1-13: no child process — checked first: a spawn also fails the exit code (${label})`);
      assert.strictEqual(r.status, code, `S1-13: ${label} exits ${code} (got ${r.status}: ${r.stderr.slice(-160)})`);
      assert.ok(outRe.test(r.stdout), `S1-13: ${label} prints exactly its lines (${JSON.stringify(r.stdout)})`);
      if (label === 'HTTP 403') assert.ok(/\nwrite failed: HTTP 403\n$/.test(r.stderr), `S1-13b: SDK diagnostics disclose no payload (403 reduced: ${JSON.stringify(r.stderr.slice(-80))})`);
      if (label === 'a network failure') assert.ok(/\nwrite failed: (ECONNRESET|network)\n$/.test(r.stderr), `S1-13b: SDK diagnostics disclose no payload (network reduced: ${JSON.stringify(r.stderr.slice(-80))})`);
      if (label === 'a validation refusal') assert.ok(/\nrefused: malformed\n$/.test(r.stderr), `S1-13: the refusal names only its reason (${JSON.stringify(r.stderr.slice(-80))})`);
      scan([['stdout', r.stdout], ['stderr', r.stderr], ...r.files], [S, payloadOf(keys.length === 9 ? keys : good), AT, RT], `S1-13: the secret appears nowhere (${label})`);
      assert.strictEqual(r.report && r.report.unhandled, 0, `S1-13b: SDK diagnostics disclose no payload (no unhandled rejection, ${label})`);
    }
    // Codex #698 P2-2: the credential SOURCE is allowlisted before the first prompt (authorized_user | service_account) — an executable
    // external account (its helper is a child process) never runs, with or without GOOGLE_EXTERNAL_ACCOUNT_ALLOW_EXECUTABLES
    const EXT = { type: 'external_account', audience: '//iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/p/providers/q', subject_token_type: 'urn:ietf:params:oauth:token-type:jwt', token_url: 'https://sts.googleapis.com/v1/token', credential_source: { executable: { command: '/bin/echo S1EXEC', timeout_millis: 5000 } } };
    for (const [label, adc, env, re] of [
      ['an executable external account, executables allowed', EXT, { GOOGLE_EXTERNAL_ACCOUNT_ALLOW_EXECUTABLES: '1' }, /GOOGLE_EXTERNAL_ACCOUNT_ALLOW_EXECUTABLES/],
      ['an executable external account', EXT, {}, /^credentials: /m],
      ['no credential source at all', null, {}, /^credentials: /m],
      ['a credentials file that is not an object', 'NOT AN OBJECT', {}, /^credentials: /m],
    ]) {
      const r = await launch({ keys: good, net: 'adapter:ok', adc, env: { S1_RUNNER_ATOKEN: AT, ...env } });
      assert.ok(r.report && r.report.spawned.length === 0, `S1-13: no child process — checked first: a spawn also fails the exit code (${label})`);
      assert.strictEqual(r.status, 2, `S1-13: an unvetted credential source is refused before the prompt (${label}: exit ${r.status}; ${r.stderr.slice(-160)})`);
      assert.ok(re.test(r.stderr) && !/mode: /.test(r.stderr) && r.report.rawCalls.length === 0 && !r.report.loaded.some((m) => /google-auth-library|hidden-prompt/.test(m)), `S1-13: an unvetted credential source is refused before the prompt (${label}: ${JSON.stringify(r.stderr.slice(-120))})`);
      scan([['stdout', r.stdout], ['stderr', r.stderr], ...r.files], [S, AT], `S1-13: the secret appears nowhere (${label})`);
    }
    { // the other allowed source: a service account key (signed JWT) writes like a user login — no child process
      const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }); const PK = privateKey.export({ type: 'pkcs8', format: 'pem' });
      const SA = { type: 'service_account', project_id: 'xpizza-delivery', private_key_id: 'k1', private_key: PK, client_email: 's1-test@xpizza-delivery.iam.gserviceaccount.com', token_uri: 'https://oauth2.googleapis.com/token' };
      const r = await launch({ keys: good, net: 'adapter:ok', adc: SA, env: { S1_RUNNER_ATOKEN: AT } });
      assert.ok(r.report && r.report.spawned.length === 0, 'S1-13: no child process — checked first: a spawn also fails the exit code (a service account)');
      assert.strictEqual(r.status, 0, `S1-13: a service account key is an allowed source (exit ${r.status}; ${r.stderr.slice(-160)})`);
      scan([['stdout', r.stdout], ['stderr', r.stderr], ...r.files], [S, payloadOf(good), AT, PK.split('\n')[1]], 'S1-13: the secret appears nowhere (a service account)');
    }
  });

  // ═══ S1-13f (Codex #701 P2): google-auth-library also honours a lowercase google_application_credentials — any case variant of
  // the name other than the exact uppercase one is refused at launch, so the selector and the library can never pick different files ═══
  await cell('S1-13f: a case-variant credentials variable is refused before the prompt', async () => {
    const S = SENT(); const AT = `S1AUTHSENTINEL${crypto.randomBytes(6).toString('hex')}`; const RT = `S1REFRESH${crypto.randomBytes(6).toString('hex')}`;
    const EXT = { type: 'external_account', audience: '//iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/p/providers/q', subject_token_type: 'urn:ietf:params:oauth:token-type:jwt', token_url: 'https://sts.googleapis.com/v1/token', credential_source: { executable: { command: '/bin/echo S1EXEC', timeout_millis: 5000 } } };
    for (const name of ['google_application_credentials', 'Google_Application_Credentials']) {
      const box = sandbox();
      fs.mkdirSync(path.join(box.home, '.config', 'gcloud'), { recursive: true });
      fs.writeFileSync(path.join(box.home, '.config', 'gcloud', 'application_default_credentials.json'), JSON.stringify(ADC(RT)));   // a well-known user ADC exists
      const other = path.join(box.home, 'other.json'); fs.writeFileSync(other, JSON.stringify(EXT));   // the file the variant names
      const r = await launch({ keys: answers(S), net: 'adapter:ok', box, env: { S1_RUNNER_ATOKEN: AT, [name]: other } });
      assert.ok(r.report && r.report.spawned.length === 0, `S1-13: no child process — checked first: a spawn also fails the exit code (${name})`);
      assert.strictEqual(r.status, 2, `S1-13f: a case-variant credentials variable is refused before the prompt (${name}: exit ${r.status}; ${r.stderr.slice(-120)})`);
      assert.ok(r.stderr.includes(`unset ${name} and run again`) && !/mode: /.test(r.stderr) && r.report.rawCalls.length === 0 && !r.report.loaded.some((m) => /google-auth-library|hidden-prompt/.test(m)), `S1-13f: a case-variant credentials variable is refused before the prompt (${name}: ${JSON.stringify(r.stderr.slice(-120))})`);
      assert.ok(!r.stderr.includes(other), `S1-13f: never the value (${name})`);
      scan([['stdout', r.stdout], ['stderr', r.stderr], ...r.files], [S, AT, RT], `S1-13: the secret appears nowhere (${name})`);
    }
  });

  // ═══ S1-13c: the real default transport, a synthetic ADC token ═══
  await cell('S1-13c: transport diagnostics disclose no credentials', async () => {
    const S = SENT(); const AT = `S1AUTHSENTINEL${crypto.randomBytes(6).toString('hex')}`; const RT = `S1REFRESH${crypto.randomBytes(6).toString('hex')}`;
    const seen = [];
    const srv = http.createServer((q, s) => { let b = ''; q.on('data', (c) => { b += c; }); q.on('end', () => {
      seen.push(`${q.method} ${q.headers.host}${q.url}`);
      s.setHeader('Content-Type', 'application/json');
      if (/\/token/.test(q.url)) s.end(JSON.stringify({ access_token: AT, expires_in: 3600, token_type: 'Bearer' }));
      else s.end(JSON.stringify({ name: 'projects/123456/secrets/SDK_PP_CONFIG/versions/7', state: 'ENABLED' }));
    }); });
    await new Promise((res) => srv.listen(0, '127.0.0.1', res));
    try {
      const keys = answers(S);
      const a = await launch({ keys, net: `tls:${srv.address().port}`, adc: ADC(RT) });
      assert.strictEqual(a.status, 0, `premise: the run wrote through the real transport (${a.status} ${a.stderr.slice(-160)})`);
      assert.ok(seen.some((x) => /\/token/.test(x)) && seen.some((x) => /:addVersion$/.test(x)), `premise: the token exchange and the write went over the real https path (${seen.join(' | ')})`);
      scan([['stdout', a.stdout], ['stderr', a.stderr], ...a.files], [S, payloadOf(keys), AT, RT], 'S1-13c: transport diagnostics disclose no credentials (a normal launch)');
      const n0 = seen.length;
      const b = await launch({ keys, net: `tls:${srv.address().port}`, adc: ADC(RT), env: { NODE_DEBUG: 'https,http,net,tls' } });
      assert.strictEqual(b.status, 2, 'S1-13c: NODE_DEBUG=https is refused');
      assert.strictEqual(seen.length, n0, 'S1-13c: transport diagnostics disclose no credentials (refused before any request)');
      scan([['stdout', b.stdout], ['stderr', b.stderr], ...b.files], [S, AT, RT], 'S1-13c: transport diagnostics disclose no credentials (NODE_DEBUG launch)');
    } finally { srv.close(); }
  });

  // ═══ the pieces: crc32c against the reference, the failure reducer ═══
  await cell('S1-13e: crc32c matches the reference implementation; failures reduce to a status or a code', async () => {
    const T = require('./sdk-config-set');
    const { CRC32C } = require('@google-cloud/storage');
    for (const s of ['', 'a', '{"mode":"production"}', crypto.randomBytes(300).toString('hex')]) {
      const ref = new CRC32C(); ref.update(Buffer.from(s)); assert.strictEqual(T.crc32c(Buffer.from(s)), ref.toBuffer().readUInt32BE(0), `S1-13e: crc32c matches the reference (${s.slice(0, 12)})`);
    }
    assert.strictEqual(T.writeFailure({ response: { status: 403 }, config: { data: 'SECRET' } }), 'write failed: HTTP 403');
    assert.strictEqual(T.writeFailure({ code: 'ECONNRESET', config: { data: 'SECRET' } }), 'write failed: ECONNRESET');
    assert.strictEqual(T.writeFailure({ code: 'SECRET_CODE' }), 'write failed: network');
    assert.strictEqual(T.writeFailure(null), 'write failed: network');
  });

  console.log(`\nsdk-config-set: ${pass} passed, ${fails.length} failed`);
  if (fails.length) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exitCode = 1; });
