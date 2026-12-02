'use strict';
// PORTAL SPEED §5 probe — codex build r1 SF1/SF2 and r2 #1–#5; P2a §1 (PLAN-portal-speed-p2a-r1): the destination is ONE
// constant with no override, so the sampling cells reach the code through the MODULE with an injected `fetch` (the 4th
// parameter of probe(), unreachable from the CLI) that records every URL and forwards to a local server. No network beyond
// 127.0.0.1: the module-level cases inject the log reader, and the CLI cases put a FAKE `gcloud` first on PATH
// (fixture-driven, asserting it is called read-only with the project pinned); every CLI case that would sample exits on a
// refusal BEFORE any request.
// Run: node tools/portal-latency-probe.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const P = require('./portal-latency-probe');

let __finished = false;
process.on('exit', (code) => { if (code === 0 && !__finished) { console.error('🔴 portal-latency-probe: exited before finishing'); process.exit(1); } });
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const NOW = Date.parse('2026-10-07T18:00:00Z');
const ORIGIN = 'https://sherpa-portal.netlify.app';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'));
const silent = () => {};
const f = (name) => path.join(tmp, name);

// a fake `gcloud` (first on PATH): answers `logging read <filter>` from a fixture, refuses anything else
const BIN = f('bin'); fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'gcloud'), `#!${process.execPath}
const a = process.argv.slice(2);
if (a[0] !== 'logging' || a[1] !== 'read' || !a.includes('--project=xpizza-delivery')) { console.error('fake gcloud: refused ' + a.join(' ')); process.exit(3); }
const EG = ${JSON.stringify(fs.realpathSync(path.join(__dirname, 'egress-guard.js')))};   // tools/egress-guard.js's own re-injected preload, exactly
const NO = process.env.NODE_OPTIONS;
if (NO !== undefined && NO !== '--require ' + EG && NO !== '--require "' + EG + '"') { console.error('fake gcloud: refused an inherited NODE_OPTIONS (the child env must be hermetic)'); process.exit(4); }
if (process.env.FAKE_GCLOUD_FAIL) { console.error('ERROR: (gcloud.logging.read) ' + process.env.FAKE_GCLOUD_FAIL); process.exit(1); }
require('fs').appendFileSync(process.env.FAKE_GCLOUD_CALLS, a[2] + '\\n');
const fx = JSON.parse(require('fs').readFileSync(process.env.FAKE_GCLOUD_FIXTURE, 'utf8'));
const filter = a[2];
const req = /log_id\\("run.googleapis.com\\/requests"\\)/.test(filter);
const out = (req ? fx.requests : fx.startups).filter((e) => req ? filter.includes('"' + e.trace + '"') : filter.includes('"' + e.labels.instanceId + '"'));
process.stdout.write(JSON.stringify(out));
`);
fs.chmodSync(path.join(BIN, 'gcloud'), 0o755);

// 🔴 the child env is HERMETIC: gate-all injects tools/count-marks.js into every node process via NODE_OPTIONS, and that
// preload appends a `##CELLS n` trailer to stdout. Inherited by the probe (and through it by the node-based fake gcloud) it
// corrupts the gcloud JSON the probe parses. NODE_OPTIONS is node's only env-borne preload, so it is removed last (after
// the per-call overrides) for every CLI child; the fake gcloud refuses to run if one still reaches it.
function childEnv(extra = {}) {
  const e = { ...process.env, PATH: `${BIN}:${process.env.PATH}`, ...extra };
  delete e.NODE_OPTIONS;
  return e;
}
// `pre` = node flags before the script; the probe-run children pass EGRESS (summarize / warm-guard have no request path,
// and the guard would add itself to the fake gcloud's NODE_OPTIONS, which the hermetic rule refuses)
const EGRESS = ['-r', path.join(__dirname, 'egress-guard.js')];
function cli(args, env = {}, pre = []) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [...pre, path.join(__dirname, 'portal-latency-probe.js'), ...args], { env: childEnv(env) });
    let o = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { o += d; });
    p.on('close', (code) => resolve({ code, o }));
  });
}

(async () => {
  // ── the workload (r1 SF2 + r2 #5; P2a §1: pinned destination, the fixed 5-entry map, the selected set) ─────────────
  {
    const w = P.resolveWorkload({ rid: 'x_pizza', statsDay: '2026-10-04', nowMs: NOW });
    assert.strictEqual(w.paths.getSalesStats, '/getSalesStats?restaurantId=x_pizza&from=2026-10-04&to=2026-10-04&compare=none');
    assert.strictEqual(w.destination, 'https://us-central1-xpizza-delivery.cloudfunctions.net');
    assert.strictEqual(P.DESTINATION, 'https://us-central1-xpizza-delivery.cloudfunctions.net');
    assert.match(w.workloadId, /^[0-9a-f]{16}$/);
    assert.strictEqual(P.resolveWorkload({ rid: 'x_pizza', statsDay: '2026-10-04', nowMs: NOW + 3 * 86400000 }).workloadId, w.workloadId, 'the id does not depend on WHEN it is resolved');
    for (const [k, v] of [['rid', 'la_musa'], ['statsDay', '2026-10-03'], ['endpoints', 'getMyBranches']]) {
      assert.notStrictEqual(P.resolveWorkload({ rid: 'x_pizza', statsDay: '2026-10-04', nowMs: NOW, [k]: v }).workloadId, w.workloadId, `${k} is part of the workload id`);
    }
    const code = (fn, c, why) => assert.throws(fn, (e) => e instanceof P.ProbeError && e.code === c, why);
    code(() => P.resolveWorkload({ rid: 'x_pizza', nowMs: NOW }), 'bad_stats_day', 'no default day');
    code(() => P.resolveWorkload({ rid: 'x_pizza', statsDay: '2026-10-06', nowMs: NOW }), 'bad_stats_day', 'yesterday is not settled');
    for (const bad of ['2026-02-30', '2026-04-31', '2025-02-29', '2026-13-01', '2026-00-10', '2026-1-05', '2026-10-04T00:00']) {
      code(() => P.resolveWorkload({ rid: 'x_pizza', statsDay: bad, nowMs: NOW }), 'bad_stats_day', `🔴 ${bad} is not a real calendar day (Date.parse normalizes it)`);
    }
    assert.strictEqual(P.resolveWorkload({ rid: 'x_pizza', statsDay: '2024-02-29', nowMs: NOW }).statsDay, '2024-02-29', 'a real leap day is accepted');
    code(() => P.resolveWorkload({ rid: undefined, statsDay: '2026-10-04', nowMs: NOW }), 'bad_rid');
    code(() => P.resolveWorkload({ rid: 'x_pizza', statsDay: '2026-10-04', base: 'https://h.example', nowMs: NOW }), 'bad_flag', '🔴 P2a: the workload takes no destination at all');
    assert.ok(!JSON.stringify(w).match(/token|bearer|secret/i), 'nothing secret in the workload');
  }
  ok('workload: resolved once from rid + an EXPLICIT, REAL (round-tripped: 2026-02-30 / 04-31 / non-leap 02-29 refused), settled stats day + the selected endpoint set; the destination is the pinned constant (a `base` is refused); its id changes with rid / day / set and not with the time of resolution');

  // ── P2a §1: the fixed 5-entry map and the --endpoints allowlist ─────────────────────────────────────────────────
  {
    assert.deepStrictEqual([...P.ENDPOINT_NAMES], ['getDeliveryPricing', 'getEditableCatalog', 'getMyBranches', 'getMyRestaurants', 'getSalesStats']);
    assert.ok(Object.isFrozen(P.ENDPOINT_NAMES));
    const w = P.resolveWorkload({ rid: 'x_pizza', statsDay: '2026-10-04', nowMs: NOW });
    assert.deepStrictEqual(w.endpoints, ['getDeliveryPricing', 'getEditableCatalog', 'getMyBranches', 'getMyRestaurants', 'getSalesStats'], 'default = all five, canonical (sorted)');
    assert.deepStrictEqual(w.paths, {
      getDeliveryPricing: '/getDeliveryPricing',
      getEditableCatalog: '/getEditableCatalog?restaurantId=x_pizza',
      getMyBranches: '/getMyBranches',
      getMyRestaurants: '/getMyRestaurants',
      getSalesStats: '/getSalesStats?restaurantId=x_pizza&from=2026-10-04&to=2026-10-04&compare=none',
    }, 'the fixed map, exactly as api.js buildRequest spells each GET');
    const a = P.resolveWorkload({ rid: 'x_pizza', statsDay: '2026-10-04', endpoints: 'getSalesStats,getMyBranches', nowMs: NOW });
    const b = P.resolveWorkload({ rid: 'x_pizza', statsDay: '2026-10-04', endpoints: 'getMyBranches,getSalesStats', nowMs: NOW });
    assert.deepStrictEqual(a.endpoints, ['getMyBranches', 'getSalesStats'], 'the set is canonical: sorted'); assert.strictEqual(a.workloadId, b.workloadId, 'the set is canonical: order does not matter');
    assert.deepStrictEqual(Object.keys(a.paths), ['getMyBranches', 'getSalesStats'], 'only the selected paths are in the workload');
    for (const bad of ['', ',', 'getMyBranches,', 'getmybranches', 'GetMyBranches', 'getMyBranches,getMyBranches', 'setDeliveryPricing', 'memberInvite', 'getFoo', ' getMyBranches', 'constructor', '__proto__']) {
      assert.throws(() => P.resolveWorkload({ rid: 'x_pizza', statsDay: '2026-10-04', endpoints: bad, nowMs: NOW }),
        (e) => e instanceof P.ProbeError && e.code === 'bad_endpoints' && (bad.length < 3 || !e.message.includes(bad.trim())), `🔴 --endpoints ${JSON.stringify(bad)} refused, not echoed`);
    }
  }
  ok('P2a §1 map: exactly five read endpoints (getDeliveryPricing, getEditableCatalog, getMyBranches, getMyRestaurants, getSalesStats), each GET path as api.js builds it; --endpoints resolves ONLY through that map — empty / trailing-comma / unknown / case-variant / duplicate / write names (setDeliveryPricing, memberInvite) / prototype keys refused with no echo; the canonical sorted set is the workload');

  // ── eligibility (r2 #4) ─────────────────────────────────────────────────────────────────────────────────────────
  {
    const base = { preflightStatus: 204, preflightAllowOrigin: ORIGIN, status: 200 };
    assert.deepStrictEqual(P.eligibility(base), { eligible: true });
    assert.deepStrictEqual(P.eligibility({ ...base, preflightStatus: 500 }), { eligible: false, reason: 'preflight_status_500' }, '🔴 OPTIONS 500 + GET 200 is not a measurement');
    assert.deepStrictEqual(P.eligibility({ ...base, preflightAllowOrigin: null }), { eligible: false, reason: 'preflight_origin_not_allowed' }, 'a preflight a browser would reject');
    assert.deepStrictEqual(P.eligibility({ ...base, preflightAllowOrigin: 'https://other.example' }), { eligible: false, reason: 'preflight_origin_not_allowed' });
    assert.deepStrictEqual(P.eligibility({ ...base, status: 403 }), { eligible: false, reason: 'get_status_403' });
    assert.deepStrictEqual(P.eligibility({ ...base, preflightStatus: 200 }), { eligible: true }, '2xx preflight');
  }
  ok('eligibility: a sample counts only if its preflight succeeded as a browser requires (2xx + Access-Control-Allow-Origin == the portal origin) AND its GET answered 200 — OPTIONS 500 + GET 200 is excluded');

  // ── the probe run, through the MODULE seam (P2a §1: the CLI has no destination override) ─────────────────────────
  const SENT = 'SENTINELq7Zx';   // must appear in NO output, file or error, on every exit
  const TOKEN = `eyJ${'A'.repeat(40)}.${SENT}${'B'.repeat(60)}.${'C'.repeat(30)}`;   // JWT-shaped, carries the sentinel
  const seen = []; let failPreflightFor = null; let redirectTo = null;
  const srv = http.createServer((req, res) => {
    if (redirectTo) { res.writeHead(302, { location: redirectTo }); return res.end(); }
    seen.push({ method: req.method, url: req.url, traceparent: req.headers.traceparent, xct: req.headers['x-cloud-trace-context'], auth: req.headers.authorization });
    if (req.method === 'OPTIONS') {
      if (failPreflightFor && req.url.startsWith(`/${failPreflightFor}`)) { res.writeHead(500); return res.end(SENT); }
      res.writeHead(204, { 'access-control-allow-origin': req.headers.origin, 'access-control-max-age': '600' }); return res.end();
    }
    res.writeHead(200, { 'access-control-allow-origin': req.headers.origin }); res.end(JSON.stringify({ body: SENT }));   // sentinel bodies
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;
  // the injected fetch RECORDS every destination, then forwards to the local fake (path + query kept)
  let recorded = []; const redirectModes = [];
  const fwd = (url, opts) => { recorded.push(url); redirectModes.push(opts && opts.redirect); const u = new URL(url); return fetch(`${baseUrl}${u.pathname}${u.search}`, opts); };
  const counting = () => { const calls = []; return { calls, fetch: (url) => { calls.push(url); throw new Error('must not be reached'); } }; };
  const isCode = (c) => (e) => e instanceof P.ProbeError && e.code === c;
  const THREE = 'getMyRestaurants,getEditableCatalog,getSalesStats';
  const runArgs = (o, day = '2026-10-04') => ['--label', 'before', '--mode', 'warm', '--samples', '2', '--rid', 'x_pizza', '--stats-day', day, '--endpoints', THREE, '--out', o];
  const out = f('warm.jsonl');
  const runLines = [];
  failPreflightFor = 'getEditableCatalog';   // r2 #4: OPTIONS 500 followed by a 200 GET, on one endpoint
  await P.probe(runArgs(out), { PORTAL_PROBE_ID_TOKEN: TOKEN }, (l) => runLines.push(l), { fetch: fwd });
  failPreflightFor = null;
  assert.strictEqual(recorded.length, 12, '2 rounds × 3 selected endpoints × 2 legs');
  assert.ok(recorded.every((u) => u.startsWith(`${P.DESTINATION}/`)), '🔴 every request goes to the pinned destination');
  assert.deepStrictEqual(redirectModes, recorded.map(() => 'error'), '🔴 every leg is sent with redirect: error');
  assert.ok(runLines.includes('wrote 6 samples') && !runLines.join('\n').includes(out), 'the --out path is never echoed');
  assert.deepStrictEqual([...new Set(seen.map((x) => x.url.split('?')[0]))].sort(), ['/getEditableCatalog', '/getMyRestaurants', '/getSalesStats'], 'only the SELECTED set is sampled');
  const rows = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.strictEqual(rows.length, 6);
  assert.strictEqual(new Set(rows.map((r) => r.workloadId)).size, 1, 'every sample carries the ONE workload');
  for (const r of rows) for (const k of ['rid', 'statsDay', 'destination', 'path', 'preflightTrace', 'getTrace']) assert.ok(r[k], `row records ${k}`);
  for (const r of rows) assert.deepStrictEqual(r.endpoints, ['getEditableCatalog', 'getMyRestaurants', 'getSalesStats'], 'every row records the selected set');
  assert.strictEqual(new Set(rows.flatMap((r) => [r.preflightTrace, r.getTrace])).size, 12, 'a distinct trace id per leg');
  for (const r of rows) {
    const pf = seen.find((x) => x.method === 'OPTIONS' && x.traceparent && x.traceparent.includes(r.preflightTrace));
    const get = seen.find((x) => x.method === 'GET' && x.traceparent && x.traceparent.includes(r.getTrace));
    assert.ok(pf && get, 'each leg was SENT with its recorded trace id');
    assert.ok(pf.xct.startsWith(`${r.preflightTrace}/`) && get.xct.startsWith(`${r.getTrace}/`), 'X-Cloud-Trace-Context carries the same id');
    assert.strictEqual(pf.auth, undefined); assert.strictEqual(get.auth, `Bearer ${TOKEN}`);
  }
  const failed = rows.filter((r) => r.fn === 'getEditableCatalog');
  assert.ok(failed.every((r) => r.preflightStatus === 500 && r.status === 200), 'fixture: OPTIONS 500 then GET 200 recorded as such');
  assert.ok(rows.filter((r) => r.fn !== 'getEditableCatalog').every((r) => r.preflightAllowOrigin === ORIGIN), 'the preflight ACAO is recorded');
  assert.ok(!runLines.join('\n').includes(SENT) && !fs.readFileSync(out, 'utf8').includes(SENT), '🔴 the sentinel (token + bodies) appears in no output and no file');
  recorded = [];
  await assert.rejects(P.probe(runArgs(out, '2026-10-03'), { PORTAL_PROBE_ID_TOKEN: TOKEN }, silent, { fetch: fwd }), isCode('workload_mismatch'), 'mixing workloads in a file');
  assert.strictEqual(recorded.length, 0, 'refused before any request');
  { const c = counting(); await assert.rejects(P.probe(runArgs(f('n.jsonl')), { PORTAL_PROBE_ID_TOKEN: '' }, silent, { fetch: c.fetch }), isCode('token_missing')); assert.strictEqual(c.calls.length, 0); }
  { // codex #502 P2-2: a 302 from the destination is NOT followed — request_failed, and the redirect target gets nothing
    let sinkHits = 0;
    const sink = http.createServer((req, res) => { sinkHits++; res.writeHead(200); res.end(); });
    await new Promise((r) => sink.listen(0, '127.0.0.1', r));
    redirectTo = `http://127.0.0.1:${sink.address().port}/elsewhere`;
    const lines = [];
    await assert.rejects(P.probe(['--label', 'r', '--samples', '1', '--rid', 'x_pizza', '--stats-day', '2026-10-04', '--endpoints', 'getMyBranches', '--out', f('redir.jsonl')], { PORTAL_PROBE_ID_TOKEN: TOKEN }, (l) => lines.push(l), { fetch: fwd }),
      isCode('request_failed'), '🔴 a redirect → request_failed');
    redirectTo = null;
    assert.strictEqual(sinkHits, 0, '🔴 a redirect never reaches its target (no second request)');
    await new Promise((r) => sink.close(r));
  }
  ok('probe run (module seam, injected fetch): every request goes to the pinned destination and only the SELECTED set is sampled; every sample records the one workload + the set + a DISTINCT trace id per leg, actually sent; the preflight status AND its Allow-Origin are recorded (OPTIONS 500 + GET 200 recorded as such); credentials only on the GET; the sentinel token and bodies are in no output or file; mixing workloads and a missing token are refused before any request');

  // ── P2a §1: flags and the credential, refused BEFORE any request, with no echo ─────────────────────────────────
  {
    const good = ['--label', 'x', '--mode', 'warm', '--rid', 'x_pizza', '--stats-day', '2026-10-04', '--out', f('flags.jsonl')];
    const cases = [
      ['--base', ['--base', `https://evil.example/${SENT}`], 'bad_flag'],
      ['--base (other spelling)', ['--base=https://evil.example'], 'bad_flag'],
      ['--emulator', ['--emulator'], 'bad_flag'],
      ['an unknown flag', [`--${SENT}`, '1'], 'bad_flag'],
      ['a stray positional', [SENT], 'bad_flag'],
      ['a flag with no value', ['--samples'], 'bad_flag'],
      ['a non-integer sample count', ['--samples', `5${SENT}`], 'bad_flag'],
      ['a label that is not a plain word', { '--label': `x/${SENT}` }, 'bad_flag'],
      ['a repeated flag', ['--label', 'y'], 'bad_flag'],
      ['an unknown --mode', { '--mode': `fast${SENT}` }, 'bad_flag'],
      ['bad --endpoints', ['--endpoints', `getMyBranches,${SENT}`], 'bad_endpoints'],
      ['a bad rid', { '--rid': `X ${SENT}` }, 'bad_rid'],
      ['an unsettled stats day', { '--stats-day': '2099-01-01' }, 'bad_stats_day'],
    ];
    for (const [why, extra, want] of cases) {
      const c = counting();
      const args = Array.isArray(extra) ? [...good, ...extra] : good.map((v, i) => (i > 0 && Object.prototype.hasOwnProperty.call(extra, good[i - 1]) ? extra[good[i - 1]] : v));
      const err = await P.probe(args, { PORTAL_PROBE_ID_TOKEN: TOKEN }, silent, { fetch: c.fetch }).then(() => null, (e) => e);
      assert.ok(isCode(want)(err), `🔴 ${why} → ${want} (got ${err && err.code})`);
      assert.strictEqual(c.calls.length, 0, `${why}: zero fetches`);
      assert.ok(!String(err.message).includes(SENT) && !String(err.stack).includes(SENT), `${why}: the supplied value is not echoed`);
    }
    for (const [why, tok] of [['an embedded newline', `${TOKEN.slice(0, 50)}\n${TOKEN.slice(50)}`], ['a trailing space', `${TOKEN} `], ['two segments', `eyJ${'A'.repeat(60)}.${SENT}${'B'.repeat(60)}`],
      ['too short', `a.${SENT}.b`], ['too long', `${TOKEN}${'D'.repeat(4096)}`], ['a control character', TOKEN.replace('.', '\u0007.')], ['a non-base64url char', TOKEN.replace(SENT, `${SENT}+/`)]]) {
      const c = counting();
      const err = await P.probe(good, { PORTAL_PROBE_ID_TOKEN: tok }, silent, { fetch: c.fetch }).then(() => null, (e) => e);
      assert.ok(isCode('token_malformed')(err), `🔴 a token with ${why} → token_malformed (got ${err && err.code})`);
      assert.strictEqual(c.calls.length, 0, `${why}: zero fetches`);
      assert.ok(!String(err.message).includes(SENT) && !String(err.stack).includes(SENT), `${why}: the token is not echoed`);
    }
    // the same refusals through the real CLI entry: the fixed line only (none of these reaches a request)
    for (const [extra, env, line] of [[['--base', `https://evil.example/${SENT}`], { PORTAL_PROBE_ID_TOKEN: TOKEN }, 'probe failed: bad_flag'],
      [['--emulator'], { PORTAL_PROBE_ID_TOKEN: TOKEN }, 'probe failed: bad_flag'],
      [[], { PORTAL_PROBE_ID_TOKEN: `${TOKEN.slice(0, 50)}\n${TOKEN.slice(50)}` }, 'probe failed: token_malformed'],
      [[], { PORTAL_PROBE_ID_TOKEN: '' }, 'probe failed: token_missing']]) {
      // under tools/egress-guard.js (loopback-only): a child that ever reached a request would be refused and print it
      const r = await cli([...good, ...extra], env, EGRESS);
      assert.strictEqual(r.code, 2); assert.strictEqual(r.o, `${line}\n`, `the CLI prints ONLY the fixed line (${line})`);
    }
  }
  ok('P2a §1 refusals before any request: --base (both spellings) / --emulator / unknown flags / stray positionals / valueless flags / bad counts and labels / bad --endpoints and rid each refused with zero fetches and the supplied value never echoed; a token not JWT-shaped (newline, space, 2 segments, < 100 or > 4096 chars, control or non-base64url chars) → token_malformed with zero fetches; through the CLI only the fixed `probe failed: <code>` line is printed');

  // ── P2a §1: the CLI entry passes NO fetch (string pin on the require.main block) ────────────────────────────────
  {
    const src = fs.readFileSync(path.join(__dirname, 'portal-latency-probe.js'), 'utf8');
    const i = src.indexOf('if (require.main === module) {');
    assert.ok(i > -1 && src.indexOf('if (require.main === module) {', i + 1) === -1, 'exactly one CLI entry block');
    const block = src.slice(i);
    assert.match(block, /await probe\(argv\);/, 'the CLI calls probe(argv) with ONE argument');
    assert.ok(!/fetch/.test(block), '🔴 the CLI block never names fetch (it cannot inject a destination)');
    assert.ok(!/process\.env\.[A-Z_]*(BASE|URL|HOST|EMULATOR|DEST)/.test(src), 'no env-var destination switch anywhere');
    assert.match(block, /failLine\(e\)/, 'the terminal catch prints only failLine(e)');
    assert.ok(!/e\.message|e\.stack|e\.cause/.test(block), 'the terminal catch never prints a message, stack or cause');
  }
  ok('P2a §1 CLI pin: one require.main block; it calls probe(argv) with one argument and never names fetch; no env-var destination switch exists; its terminal catch prints only failLine(e), never e.message / stack / cause');

  // ── P2a §1: the output allowlist (#325 F4) ─────────────────────────────────────────────────────────────────────
  {
    assert.strictEqual(P.failLine(new P.ProbeError('logs_failed')), 'probe failed: logs_failed');
    assert.strictEqual(P.failLine(new Error(`boom ${SENT}`)), 'probe failed: unexpected', 'a non-ProbeError prints no message');
    assert.strictEqual(P.failLine(Object.assign(new Error(SENT), { code: 'logs_failed' })), 'probe failed: unexpected', 'a plain Error with a code field is not a ProbeError');
    assert.strictEqual(P.failLine(undefined), 'probe failed: unexpected');
    assert.throws(() => new P.ProbeError(`made_up_${SENT}`), /unknown probe error code/, 'codes come from the fixed list');
    for (const [c, m] of Object.entries(P.CODES)) { const e = new P.ProbeError(c); assert.strictEqual(e.message, m, `${c}: the FIXED message`); assert.strictEqual(e.cause, undefined); }
    // an injected fetch that throws with the sentinel in its message → request_failed, nothing of it kept
    const thrower = () => { throw new Error(`header error: Bearer ${TOKEN}`); };
    const err = await P.probe(['--label', 'x', '--mode', 'warm', '--samples', '1', '--rid', 'x_pizza', '--stats-day', '2026-10-04', '--out', f('throw.jsonl')], { PORTAL_PROBE_ID_TOKEN: TOKEN }, silent, { fetch: thrower }).then(() => null, (e) => e);
    assert.ok(isCode('request_failed')(err), `fetch throw → request_failed (got ${err && err.code})`);
    assert.ok(![err.message, err.stack, JSON.stringify(err), String(err.cause)].join('\n').includes(SENT), '🔴 the thrown message holding the token is not carried');
    assert.strictEqual(P.failLine(err), 'probe failed: request_failed');
  }
  ok('P2a §1 output allowlist: failLine prints `probe failed: <code>` for a ProbeError and `probe failed: unexpected` for anything else; codes come from the fixed list, each with its fixed message and no cause; a fetch throwing the token in its message → request_failed with nothing of the message, stack or cause kept');


  srv.close();

  // ── r2 #1: the CLI retains the evidence (through a fake gcloud) ────────────────────────────────────────────────
  {
    // age the samples past the ingestion guard, and give the fake log store one row per class
    const aged = rows.map((r) => ({ ...r, startedAt: new Date(Date.parse(r.startedAt) - 15 * 60000).toISOString(), endedAt: new Date(Date.parse(r.endedAt) - 15 * 60000).toISOString() }));
    fs.writeFileSync(out, aged.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const ms = aged.filter((r) => r.fn === 'getMyRestaurants');   // round 0 → cold, round 1 → warm
    const ss = aged.filter((r) => r.fn === 'getSalesStats');      // round 0 → ambiguous (pair conflict), round 1 → uncorrelated
    const rq = (trace, instance, revision, at) => ({ trace: `projects/xpizza-delivery/traces/${trace}`, resource: { labels: { revision_name: revision } }, labels: { instanceId: instance }, timestamp: at });
    const fixture = {
      requests: [
        rq(ms[0].preflightTrace, 'A', 'r1', ms[0].endedAt), rq(ms[0].getTrace, 'A', 'r1', ms[0].endedAt),
        rq(ms[1].preflightTrace, 'B', 'r1', ms[1].endedAt), rq(ms[1].getTrace, 'B', 'r1', ms[1].endedAt),
        rq(ss[0].preflightTrace, 'C', 'r1', ss[0].endedAt), rq(ss[0].preflightTrace, 'C', 'r2', ss[0].endedAt), rq(ss[0].getTrace, 'C', 'r1', ss[0].endedAt),
        rq(ss[1].preflightTrace, 'D', 'r1', ss[1].endedAt),   // the GET leg has no request log
        ...aged.filter((r) => r.fn === 'getEditableCatalog').flatMap((r) => [rq(r.preflightTrace, 'E', 'r1', r.endedAt), rq(r.getTrace, 'E', 'r1', r.endedAt)]),
      ],
      startups: [{ labels: { instanceId: 'A' }, resource: { labels: { revision_name: 'r1' } }, timestamp: ms[0].startedAt },
        { labels: { instanceId: 'C' }, resource: { labels: { revision_name: 'r1' } }, timestamp: ss[0].startedAt }],
    };
    fs.writeFileSync(f('fixture.json'), JSON.stringify(fixture));
    const calls = f('gcloud-calls.txt'); fs.writeFileSync(calls, '');
    const sum = await cli(['--summarize', out, '--logs'], { FAKE_GCLOUD_FIXTURE: f('fixture.json'), FAKE_GCLOUD_CALLS: calls });
    assert.strictEqual(sum.code, 0, sum.o);
    const evPath = out.replace(/\.jsonl$/, '') + '.attributed.json';
    assert.match(sum.o, /wrote evidence \(6 rows, /); assert.ok(!sum.o.includes(evPath) && !sum.o.includes(out), 'no path is echoed');
    const ev = JSON.parse(fs.readFileSync(evPath, 'utf8'));
    assert.strictEqual(ev.kind, 'portal-probe-evidence'); assert.strictEqual(ev.workloadId, rows[0].workloadId); assert.ok(ev.logsReadAt);
    assert.deepStrictEqual(ev.endpoints, ['getEditableCatalog', 'getMyRestaurants', 'getSalesStats'], 'P2a: the artifact records the selected set');
    assert.strictEqual(ev.rows.length, 6, '🔴 EVERY row is retained, excluded ones included');
    const byTrace = (t) => ev.rows.find((r) => r.getTrace === t);
    const cold = byTrace(ms[0].getTrace).attribution;
    assert.strictEqual(cold.cls, 'cold');
    assert.deepStrictEqual([cold.evidence.preflight.trace, cold.evidence.preflight.revision, cold.evidence.preflight.instance, cold.evidence.get.instance, cold.evidence.get.startup],
      [ms[0].preflightTrace, 'r1', 'A', 'A', ms[0].startedAt], 'the matched trace / revision / instance / startup are retained');
    assert.strictEqual(byTrace(ms[1].getTrace).attribution.cls, 'warm');
    assert.strictEqual(byTrace(ss[0].getTrace).attribution.cls, 'ambiguous'); assert.deepStrictEqual(byTrace(ss[0].getTrace).attribution.evidence.preflight.pairs, [['r1', 'C'], ['r2', 'C']]);
    assert.strictEqual(byTrace(ss[1].getTrace).attribution.cls, 'uncorrelated');
    for (const r of ev.rows.filter((x) => x.fn === 'getEditableCatalog')) assert.deepStrictEqual(r.eligibility, { eligible: false, reason: 'preflight_status_500' }, 'the excluded OPTIONS-500 rows are retained with their reason');
    assert.ok(!fs.readFileSync(evPath, 'utf8').includes(SENT) && !sum.o.includes(SENT), '🔴 no sentinel (token or body) in the evidence or the summary');
    const filters = fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean);
    assert.ok(filters.length >= 2 && filters.every((x) => /resource\.type="cloud_run_revision"/.test(x)), 'every log read is a scoped, read-only `gcloud logging read` with the project pinned (the fake refuses anything else)');
    assert.match(sum.o, /EXCLUDED warm run → ineligible \(preflight_status_500\): 2/);
    // --evidence names the artifact explicitly
    const sum2 = await cli(['--summarize', out, '--logs', '--evidence', f('named.json')], { FAKE_GCLOUD_FIXTURE: f('fixture.json'), FAKE_GCLOUD_CALLS: calls });
    assert.strictEqual(sum2.code, 0, sum2.o); assert.strictEqual(JSON.parse(fs.readFileSync(f('named.json'), 'utf8')).rows.length, 6);
    // the guard over CLI artifacts: refuses raw files; over the artifact it prints exclusions, then INSUFFICIENT
    const raw = await cli(['--warm-guard', out, evPath]);
    assert.strictEqual(raw.code, 2); assert.strictEqual(raw.o, 'probe failed: evidence_invalid\n');
    const g = await cli(['--warm-guard', evPath, f('named.json')]);
    assert.strictEqual(g.code, 1, g.o);
    const iEx = g.o.indexOf('getEditableCatalog: counted 0 before / 0 after; excluded before {"preflight_status_500":2}');
    assert.ok(iEx > -1 && iEx < g.o.indexOf('getEditableCatalog: INSUFFICIENT'), 'exclusions are reported BEFORE the minimum is enforced');
    assert.match(g.o, /getSalesStats: counted 0 before \/ 0 after; excluded before \{"attributed_ambiguous":1,"attributed_uncorrelated":1\}/);
    assert.match(g.o, /getMyRestaurants: counted 1 before \/ 1 after; excluded before \{"attributed_cold":1\}/);
    assert.deepStrictEqual(g.o.split('\n').filter((l) => / counted \d+ before/.test(l)).map((l) => l.split(':')[0]), ['getEditableCatalog', 'getMyRestaurants', 'getSalesStats'], 'P2a: the guard iterates the SELECTED set, never the global map');
    assert.ok(!g.o.includes(SENT));
    // 🔴 sentinel exits: gcloud failing with the sentinel on stderr; unparseable sample / evidence files holding it
    const failRun = await cli(['--summarize', out, '--logs', '--evidence', f('fail.json')], { FAKE_GCLOUD_FIXTURE: f('fixture.json'), FAKE_GCLOUD_CALLS: calls, FAKE_GCLOUD_FAIL: `token ${TOKEN}` });
    assert.strictEqual(failRun.code, 2); assert.strictEqual(failRun.o, 'probe failed: logs_failed\n', '🔴 gcloud stderr (holding the sentinel) never reaches the output');
    assert.ok(!fs.existsSync(f('fail.json')), 'no artifact from a failed log read');
    fs.writeFileSync(f('garbage.jsonl'), `${SENT} not json\n`); fs.writeFileSync(f('garbage.json'), `{"kind":"portal-probe-evidence","rows":[${SENT}`);
    for (const args of [['--summarize', f('garbage.jsonl')], ['--warm-guard', f('garbage.json'), evPath], ['--warm-guard', evPath, f('garbage.json')]]) {
      const r = await cli(args);
      assert.strictEqual(r.code, 2); assert.strictEqual(r.o, 'probe failed: evidence_invalid\n', `🔴 ${args[0]} over an unparseable file holding the sentinel: the fixed line only`);
    }
    for (const bad of [['--summarize', out, '--logs', '--base', 'x'], ['--warm-guard', evPath], ['--warm-guard', evPath, f('named.json'), SENT], ['--summarize', out, '--warm-guard', evPath, evPath]]) {
      const r = await cli(bad);
      assert.strictEqual(r.code, 2); assert.strictEqual(r.o, 'probe failed: bad_flag\n', `the summarize / warm-guard argv is allowlisted too (${bad.length} args)`);
    }
  }
  ok('CLI evidence retention (fake gcloud on PATH, read-only + project-pinned): `--summarize --logs` WRITES <file>.attributed.json (or --evidence) holding EVERY row — cold, warm, ambiguous (with both conflicting pairs), uncorrelated and the OPTIONS-500 exclusions — each with eligibility, class, reason and per-leg trace/revision/instance/startup; the CLI warm guard refuses the raw file and, over the artifacts, prints every exclusion per endpoint before INSUFFICIENT, over the SELECTED set; a gcloud failure (sentinel on its stderr) and unparseable files (sentinel inside) each print only the fixed line, and the summarize / warm-guard argv is allowlisted');

  // ── the gate's count-marks preload in the PARENT must not reach the CLI children (advisor gate RED at 1a44ccd) ──
  {
    const preload = path.join(__dirname, 'count-marks.js');
    // non-vacuity: the preload really does append its trailer to a node child's stdout (what broke the gcloud JSON)
    const leak = spawnSync(process.execPath, ['-e', 'process.stdout.write("{}")'], { env: { ...process.env, NODE_OPTIONS: `--require "${preload}"` }, encoding: 'utf8' });
    assert.strictEqual(leak.status, 0, leak.stderr); assert.match(leak.stdout, /^\{\}##CELLS \d+\n$/, 'the preload pollutes a child that inherits it');
    const prev = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = `${prev ? `${prev} ` : ''}--require "${preload}"`;
    try {
      const calls = f('gcloud-calls-preload.txt'); fs.writeFileSync(calls, '');
      const r = await cli(['--summarize', out, '--logs', '--evidence', f('preload.json')], { FAKE_GCLOUD_FIXTURE: f('fixture.json'), FAKE_GCLOUD_CALLS: calls });
      assert.strictEqual(r.code, 0, `🔴 the CLI path must pass with the gate's NODE_OPTIONS set in the parent:\n${r.o}`);
      assert.ok(!/##CELLS/.test(r.o), 'the probe child itself ran without the preload');
      assert.ok(fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).length >= 2, 'the fake gcloud was really reached (and it refuses an inherited NODE_OPTIONS)');
      assert.strictEqual(JSON.parse(fs.readFileSync(f('preload.json'), 'utf8')).rows.length, 6);
    } finally {
      if (prev === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = prev;
    }
  }
  ok('hermetic CLI children: with the gate\'s count-marks NODE_OPTIONS set in the parent (a preload proven to append ##CELLS to an inheriting child), `--summarize --logs` through the fake gcloud still exits 0 with all 6 rows — neither the probe nor the fake gcloud inherits it');

  // ── r2 #2: the warm guard counts only eligible, attributed-WARM samples ─────────────────────────────────────────
  // every row below is written by the REAL writer (P.sample over an in-process fetch) and attributed by the REAL classifier
  // over request / startup logs shaped like gcloud's; a scenario sets only its own values (times, latency), in the writer's format
  const realRow = async (w, fn, { label = 'x', mode = 'warm', round = 0, preflightStatus = 204, startedAt, endedAt, primaryMs } = {}) => {
    const inproc = async (url, init) => new Response(null, { status: init.method === 'OPTIONS' ? preflightStatus : 200, headers: { 'access-control-allow-origin': ORIGIN } });
    const r = await P.sample(fn, w, TOKEN, label, mode, round, inproc);
    if (startedAt) { r.startedAt = startedAt; r.endedAt = endedAt; }
    if (primaryMs !== undefined) r.primaryMs = primaryMs;
    return r;
  };
  const attributed = (r, cls) => {
    const at = r.endedAt;
    const legs = cls === 'uncorrelated' ? [] : [{ trace: r.preflightTrace, instance: 'A', revision: 'r1', timestamp: at }, ...(cls === 'ambiguous' ? [{ trace: r.preflightTrace, instance: 'A', revision: 'r2', timestamp: at }] : []),
      { trace: r.getTrace, instance: 'A', revision: 'r1', timestamp: at }];
    const starts = cls === 'cold' ? [{ instance: 'A', revision: 'r1', timestamp: r.startedAt }] : [];
    const a = P.classifySample(r, legs, starts);
    assert.strictEqual(a.cls, cls, `fixture premise: the real classifier says ${cls}`);
    return { ...r, eligibility: P.eligibility(r), attribution: a };
  };
  const artifact = async (file, { rid = 'x_pizza', statsDay = '2026-10-04', endpoints = THREE, slow = 0, cls = 'warm', preflightStatus = 204, mode = 'warm', extraRows = [] } = {}) => {
    const w = P.resolveWorkload({ rid, statsDay, endpoints, nowMs: NOW });
    const R = [];
    for (let i = 0; i < 50; i++) for (const fn of w.endpoints) R.push(attributed(await realRow(w, fn, { mode, round: i, preflightStatus, primaryMs: 100 + i + (fn === 'getSalesStats' ? slow : 0) }), cls));
    fs.writeFileSync(file, JSON.stringify({ kind: 'portal-probe-evidence', version: 1, workloadId: w.workloadId, endpoints: w.endpoints, rows: [...R, ...extraRows] }));
  };
  await artifact(f('b.json')); await artifact(f('a.json'));
  assert.strictEqual(P.warmGuard(f('b.json'), f('a.json'), silent).pass, true, 'same workload, attributed-warm, same latency → PASS');
  await artifact(f('a-slow.json'), { slow: 60 });
  const slow = P.warmGuard(f('b.json'), f('a-slow.json'), silent);
  assert.strictEqual(slow.pass, false); assert.strictEqual(slow.results.getSalesStats, 'FAIL'); assert.strictEqual(slow.results.getMyRestaurants, 'PASS');
  // 🔴 codex r2 repros: 50 UNCORRELATED per endpoint per file, OPTIONS 500 + GET 200, cold- or ambiguous-attributed → never a PASS
  for (const [label, opts] of [['uncorrelated', { cls: 'uncorrelated' }], ['ambiguous', { cls: 'ambiguous' }], ['cold', { cls: 'cold' }], ['OPTIONS 500 + GET 200', { preflightStatus: 500 }], ['a cold-mode run', { mode: 'cold' }]]) {
    await artifact(f('x-b.json'), opts); await artifact(f('x-a.json'), opts);
    const lines = []; const r = P.warmGuard(f('x-b.json'), f('x-a.json'), (l) => lines.push(l));
    assert.strictEqual(r.pass, false, `🔴 ${label} samples must not PASS the warm guard`);
    assert.deepStrictEqual(Object.values(r.results), ['INSUFFICIENT', 'INSUFFICIENT', 'INSUFFICIENT'], `${label}: nothing is counted`);
    assert.ok(lines[0].includes('counted 0 before / 0 after; excluded before {"'), `${label}: the exclusion is reported first (${lines[0]})`);
  }
  const code = (c) => (e) => e instanceof P.ProbeError && e.code === c;
  for (const [name, o, field] of [['rid', { rid: 'la_musa' }, 'rid'], ['statsDay', { statsDay: '2026-10-03' }, 'statsDay'], ['selected set', { endpoints: 'getMyBranches,getSalesStats' }, 'endpoints']]) {
    await artifact(f(`a-${name}.json`), o);
    const lines = [];
    assert.throws(() => P.warmGuard(f('b.json'), f(`a-${name}.json`), (l) => lines.push(l)), code('workload_mismatch'), `🔴 a ${name} mismatch must be REFUSED`);
    assert.deepStrictEqual(lines, [`workload mismatch in: ${field}`], `${name}: only the differing FIELD NAME is printed, never a value`);
  }
  const otherW = P.resolveWorkload({ rid: 'la_musa', statsDay: '2026-10-04', endpoints: THREE, nowMs: NOW });
  await artifact(f('a-mixed.json'), { extraRows: [attributed(await realRow(otherW, 'getSalesStats'), 'warm')] });
  assert.throws(() => P.warmGuard(f('b.json'), f('a-mixed.json'), silent), code('workload_mismatch'), 'a file mixing workloads');
  { const sameW = P.resolveWorkload({ rid: 'x_pizza', statsDay: '2026-10-04', endpoints: THREE, nowMs: NOW }); const r = await realRow(sameW, 'getSalesStats');
    await artifact(f('a-noattr.json'), { extraRows: [{ ...r, eligibility: P.eligibility(r) }] }); }
  assert.throws(() => P.warmGuard(f('b.json'), f('a-noattr.json'), silent), code('evidence_invalid'), 'an unattributed row');
  assert.throws(() => P.warmGuard(out, f('a.json'), silent), code('evidence_invalid'), 'a raw sample file is refused');
  { // an artifact whose recorded set is missing, or names something outside the map, is refused
    const a = JSON.parse(fs.readFileSync(f('a.json'), 'utf8'));
    for (const [why, mut] of [['no set', (x) => { delete x.endpoints; }], ['a write name in the set', (x) => { x.endpoints = ['setDeliveryPricing']; for (const r of x.rows) r.endpoints = x.endpoints; }], ['rows disagree with the set', (x) => { x.rows[0].endpoints = ['getMyBranches']; }]]) {
      const c = JSON.parse(JSON.stringify(a)); mut(c); fs.writeFileSync(f('a-set.json'), JSON.stringify(c));
      assert.throws(() => P.warmGuard(f('b.json'), f('a-set.json'), silent), code('evidence_invalid'), `🔴 ${why}`);
    }
  }
  { await artifact(f('o-b.json'), { endpoints: 'getMyBranches' }); await artifact(f('o-a.json'), { endpoints: 'getMyBranches' });
    const one = P.warmGuard(f('o-b.json'), f('o-a.json'), silent);
    assert.deepStrictEqual(Object.keys(one.results), ['getMyBranches'], 'the guard covers exactly the recorded set'); assert.strictEqual(one.pass, true); }
  fs.writeFileSync(f('old.jsonl'), JSON.stringify({ mode: 'warm', fn: 'getSalesStats', preflightStatus: 204, preflightAllowOrigin: ORIGIN, status: 200, primaryMs: 1, startedAt: 'x', endedAt: 'y' }));
  assert.throws(() => P.summarize(f('old.jsonl'), { print: silent }), code('evidence_invalid'), 'a pre-revision sample file (no workload recorded) is refused, not trusted');
  ok('warm guard: reads only evidence artifacts; counts ONLY eligible, attributed-WARM samples of warm runs — 50 uncorrelated / ambiguous / cold-attributed / OPTIONS-500 / cold-mode samples per endpoint per file are each INSUFFICIENT, never PASS, with the exclusions printed first; the stricter bound as before; mismatched workloads (rid / day / SELECTED SET, printing only the field name), mixed files, unattributed rows, raw files and artifacts with a missing / out-of-map / inconsistent set are REFUSED; a one-endpoint set is guarded over exactly that endpoint');

  // ── codex #502 P1: the output allowlist covers EVERY field read back from a file ─────────────────────────────────
  {
    const w1 = P.resolveWorkload({ rid: 'x_pizza', statsDay: '2026-10-04', endpoints: 'getMyBranches', nowMs: NOW });
    const base = await realRow(w1, 'getMyBranches', { startedAt: '2026-10-07T12:00:00.000Z', endedAt: '2026-10-07T12:00:01.000Z' });
    const FIELDS = ['label', 'mode', 'round', 'fn', 'workloadId', 'endpoints', 'rid', 'statsDay', 'destination', 'path', 'startedAt', 'endedAt', 'preflightTrace', 'getTrace',
      'preflightStatus', 'preflightAllowOrigin', 'preflightMaxAge', 'status', 'primaryMs', 'preflightMs', 'requestMs'];
    assert.deepStrictEqual(Object.keys(base), FIELDS, 'non-vacuity: these are exactly the fields the real writer records');
    const refused = (fn) => { const lines = []; let e = null; try { fn((l) => lines.push(l)); } catch (x) { e = x; } return { e, out: lines.join('\n') }; };
    for (const k of FIELDS) {
      fs.writeFileSync(f('s.jsonl'), `${JSON.stringify({ ...base, [k]: TOKEN })}\n`);
      const r = refused((print) => P.summarize(f('s.jsonl'), { print }));
      assert.ok(isCode('evidence_invalid')(r.e), `🔴 a sample row whose ${k} holds a token → evidence_invalid (got ${r.e && r.e.code})`);
      assert.ok(!r.out.includes(SENT) && !String(r.e.message).includes(SENT), `${k}: nothing of it printed`);
    }
    // an EXTRA field is dropped: neither printed nor re-serialized into the artifact
    fs.writeFileSync(f('x.jsonl'), `${JSON.stringify({ ...base, extra: TOKEN })}\n`);
    const xl = []; const sx = P.summarize(f('x.jsonl'), { logs: true, read: () => [], print: (l) => xl.push(l), evidenceOut: f(`ev-${SENT}.json`) });
    assert.ok(!('extra' in sx.rows[0]) && !xl.join('\n').includes(SENT), '🔴 an extra field is dropped, and the --evidence path is not echoed');
    assert.ok(!fs.readFileSync(f(`ev-${SENT}.json`), 'utf8').includes(SENT), '🔴 the artifact carries no extra field and no path');
    // artifact rows: the eligibility, every attribution field, and the artifact's own fields
    const good = JSON.parse(fs.readFileSync(f(`ev-${SENT}.json`), 'utf8'));
    const warmRow = attributed(base, 'warm');
    good.rows = [warmRow];
    fs.writeFileSync(f('g.json'), JSON.stringify(good));
    assert.strictEqual(P.warmGuard(f('g.json'), f('g.json'), silent).results.getMyBranches, 'INSUFFICIENT', 'premise: the unmutated artifact is accepted');
    const MUTS = [['eligibility.reason', (a) => { a.rows[0].eligibility.reason = TOKEN; }], ['attribution.cls', (a) => { a.rows[0].attribution.cls = TOKEN; }],
      ['attribution.reason', (a) => { a.rows[0].attribution.reason = TOKEN; }], ['attribution.evidence.preflight.instance', (a) => { a.rows[0].attribution.evidence.preflight.instance = TOKEN; }],
      ['attribution.evidence.get.revision', (a) => { a.rows[0].attribution.evidence.get.revision = TOKEN; }], ['attribution.evidence.get.at', (a) => { a.rows[0].attribution.evidence.get.at = TOKEN; }],
      ['attribution.evidence.preflight.trace', (a) => { a.rows[0].attribution.evidence.preflight.trace = TOKEN; }], ['attribution.evidence.get.startup', (a) => { a.rows[0].attribution.evidence.get.startup = TOKEN; }],
      ['workloadId', (a) => { a.workloadId = TOKEN; }], ['endpoints', (a) => { a.endpoints = [TOKEN]; }], ['version', (a) => { a.version = TOKEN; }], ['a row field', (a) => { a.rows[0].label = TOKEN; }]];
    for (const [why, mut] of MUTS) {
      const c = JSON.parse(JSON.stringify(good)); mut(c); fs.writeFileSync(f('m.json'), JSON.stringify(c));
      const r = refused((print) => P.warmGuard(f('m.json'), f('g.json'), print));
      assert.ok(isCode('evidence_invalid')(r.e), `🔴 an artifact whose ${why} holds a token → evidence_invalid (got ${r.e && r.e.code})`);
      assert.ok(!r.out.includes(SENT), `${why}: nothing of it printed`);
    }
    // log fields from gcloud: a token-shaped instance / revision / timestamp / trace fails the read closed
    for (const [why, e] of [['instance', { labels: { instanceId: TOKEN } }], ['revision', { resource: { labels: { revision_name: TOKEN } } }], ['timestamp', { timestamp: TOKEN }], ['trace', { trace: TOKEN }]]) {
      const entry = { trace: `projects/xpizza-delivery/traces/${base.preflightTrace}`, labels: { instanceId: 'A' }, resource: { labels: { revision_name: 'r1' } }, timestamp: '2026-10-07T12:00:00Z', ...e };
      assert.throws(() => P.fetchLogs([base], () => [entry]), isCode('logs_failed'), `🔴 a log entry whose ${why} holds a token → logs_failed`);
    }
    // --out holding the sentinel: written to, never echoed
    const ol = [];
    await P.probe(['--label', 'o', '--samples', '1', '--rid', 'x_pizza', '--stats-day', '2026-10-04', '--endpoints', 'getMyBranches', '--out', f(`out-${SENT}.jsonl`)], { PORTAL_PROBE_ID_TOKEN: TOKEN }, (l) => ol.push(l), { fetch: async () => new Response(null, { status: 200, headers: { 'access-control-allow-origin': ORIGIN } }) });
    assert.ok(fs.existsSync(f(`out-${SENT}.jsonl`)) && !ol.join('\n').includes(SENT), '🔴 the --out path is never echoed');
  }
  ok('codex #502 output allowlist: a sample row with ANY of its 21 writer fields holding a token is refused (evidence_invalid, nothing printed); an extra field is dropped from the summary and the artifact; an artifact whose eligibility / attribution (class, reason, each leg\'s trace / revision / instance / at / startup) / own fields hold one is refused; a token-shaped log field fails the read closed (logs_failed); --out / --evidence paths are never echoed');

  // ── cold attribution (r1 SF1 + r2 #3) ──────────────────────────────────────────────────────────────────────────
  {
    const row = { preflightTrace: 'p1', getTrace: 'g1', startedAt: '2026-10-07T12:00:00.000Z', endedAt: '2026-10-07T12:00:04.000Z' };
    const rq = (trace, instance, revision = 'getsalesstats-00007-abc') => ({ trace, instance, revision, timestamp: '2026-10-07T12:00:03Z' });
    const st = (instance, ts, revision = 'getsalesstats-00007-abc') => ({ instance, revision, timestamp: ts });
    let c = P.classifySample(row, [rq('p1', 'A'), rq('g1', 'A')], [st('A', '2026-10-07T12:00:00.500Z')]);
    assert.strictEqual(c.cls, 'cold'); assert.strictEqual(c.evidence.get.startup, '2026-10-07T12:00:00.500Z');
    // r1 repro: an UNRELATED concurrent startup → NOT cold
    c = P.classifySample(row, [rq('p1', 'A'), rq('g1', 'A')], [st('Z', '2026-10-07T12:00:01Z'), st('A2', '2026-10-07T12:00:01Z', 'rev-new')]);
    assert.strictEqual(c.cls, 'warm');
    assert.strictEqual(P.classifySample(row, [rq('p1', 'A'), rq('g1', 'A')], [st('A', '2026-10-07T12:00:01Z', 'rev-new')]).cls, 'warm', 'an instance is (revision, instance id)');
    // 🔴 r2 #3 repro: preflight trace with (r1,A) AND (r2,A), GET (r1,A), (r1,A) started in the window → NOT cold
    c = P.classifySample(row, [rq('p1', 'A', 'r1'), rq('p1', 'A', 'r2'), rq('g1', 'A', 'r1')], [st('A', '2026-10-07T12:00:01Z', 'r1')]);
    assert.notStrictEqual(c.cls, 'cold', '🔴 conflicting revisions in one trace must not produce cold');
    assert.strictEqual(c.cls, 'ambiguous'); assert.deepStrictEqual(c.evidence.preflight.pairs, [['r1', 'A'], ['r2', 'A']]);
    // the same conflict on the GET leg, and a hit order that puts the conflicting pair first
    assert.strictEqual(P.classifySample(row, [rq('p1', 'A', 'r1'), rq('g1', 'A', 'r2'), rq('g1', 'A', 'r1')], [st('A', '2026-10-07T12:00:01Z', 'r1')]).cls, 'ambiguous');
    // EVERY hit validated: a valid hit + an id-less hit for one leg → uncorrelated (not the first hit's verdict)
    assert.strictEqual(P.classifySample(row, [rq('p1', 'A'), rq('g1', 'A'), { trace: 'g1', revision: 'getsalesstats-00007-abc', instance: undefined, timestamp: 'x' }], [st('A', '2026-10-07T12:00:01Z')]).reason, 'get_request_log_without_instance');
    // duplicate hits of the SAME pair are fine
    assert.strictEqual(P.classifySample(row, [rq('p1', 'A'), rq('p1', 'A'), rq('g1', 'A')], [st('A', '2026-10-07T12:00:01Z')]).cls, 'cold');
    assert.strictEqual(P.classifySample(row, [rq('p1', 'A', 'rev-old'), rq('g1', 'A', 'rev-new')], [st('A', '2026-10-07T12:00:01Z', 'rev-new')]).cls, 'ambiguous', 'legs: same id, different revisions');
    assert.strictEqual(P.classifySample(row, [rq('p1', 'A'), rq('g1', 'A')], [st('A', '2026-10-07T11:40:00Z')]).cls, 'warm', 'pre-warmed');
    assert.strictEqual(P.classifySample(row, [rq('p1', 'A'), rq('g1', 'B')], [st('B', '2026-10-07T12:00:02Z')]).cls, 'ambiguous', 'different instances, one started');
    assert.strictEqual(P.classifySample(row, [rq('p1', 'A'), rq('g1', 'B')], [st('A', '2026-10-07T12:00:00.2Z')]).cls, 'ambiguous');
    assert.strictEqual(P.classifySample(row, [rq('p1', 'A'), rq('g1', 'B')], []).cls, 'warm');
    assert.deepStrictEqual([P.classifySample(row, [rq('g1', 'A')], [st('A', '2026-10-07T12:00:01Z')]).cls, P.classifySample(row, [rq('g1', 'A')], []).reason], ['uncorrelated', 'preflight_no_request_log']);
    assert.strictEqual(P.classifySample(row, [rq('p1', 'A')], []).reason, 'get_no_request_log');
    assert.strictEqual(P.classifySample(row, [rq('p1', 'A'), rq('g1', 'A'), rq('g1', 'B')], []).cls, 'ambiguous', 'one trace on two instances');
    assert.strictEqual(P.classifySample(row, [rq('p1', 'A'), rq('g1', 'A')], [st('A', new Date(Date.parse(row.endedAt) + P.SKEW_MS + 1).toISOString())]).cls, 'warm', 'outside the skew');
  }
  ok('cold attribution: cold ONLY when every request-log hit of both legs validates and names ONE (revision, instance) pair, the same for both legs, whose startup is inside the window — the codex r2 repro ((r1,A)+(r2,A) on the preflight trace, (r1,A) started) is ambiguous with both pairs kept, in either hit order and on either leg; an id-less hit among valid ones → uncorrelated; duplicate hits of one pair are fine; the r1 cases (unrelated startup, other revision, pre-warmed, cross-instance, missing logs, skew) hold');

  // ── summarize composition (module level, injected reader) ──────────────────────────────────────────────────────
  {
    const file = f('cold.jsonl');
    const w = P.resolveWorkload({ rid: 'x_pizza', statsDay: '2026-10-04', nowMs: NOW });
    const mk = async (i, want, { preflightStatus = 204 } = {}) => ({ ...await realRow(w, 'getSalesStats', { label: 'after', mode: 'cold', round: i, preflightStatus,
      startedAt: `2026-10-07T12:0${i}:00.000Z`, endedAt: `2026-10-07T12:0${i}:03.000Z`, primaryMs: want === 'cold' ? 2000 : 150 }), _want: want });   // _want: an EXTRA field, dropped on read
    const rows2 = [await mk(1, 'cold'), await mk(2, 'warm'), await mk(3, 'ambiguous'), await mk(4, 'uncorrelated'), await mk(5, 'cold', { preflightStatus: 500 })];
    fs.writeFileSync(file, rows2.map((r) => JSON.stringify(r)).join('\n'));
    const read = (filter) => {
      if (/log_id\("run.googleapis.com\/requests"\)/.test(filter)) {
        const L = [];
        for (const r of rows2) {
          if (r._want === 'uncorrelated') continue;
          const inst = `i${r.round}`;
          L.push({ trace: `projects/xpizza-delivery/traces/${r.preflightTrace}`, resource: { labels: { revision_name: 'rev1' } }, labels: { instanceId: inst }, timestamp: r.endedAt });
          L.push({ trace: `projects/xpizza-delivery/traces/${r.getTrace}`, resource: { labels: { revision_name: 'rev1' } }, labels: { instanceId: r._want === 'ambiguous' ? `${inst}b` : inst }, timestamp: r.endedAt });
        }
        return L.filter((e) => filter.includes(e.trace));
      }
      const S = [['i1', '2026-10-07T12:01:01Z'], ['i3b', '2026-10-07T12:03:01Z'], ['i5', '2026-10-07T12:05:01Z'], ['unrelated', '2026-10-07T12:02:01Z']]
        .map(([id, t]) => ({ labels: { instanceId: id }, resource: { labels: { revision_name: 'rev1' } }, timestamp: t }));
      return S.filter((e) => filter.includes(`"${e.labels.instanceId}"`));
    };
    const s = P.summarize(file, { logs: true, read, nowMs: Date.parse('2026-10-07T12:30:00Z'), print: silent, evidenceOut: f('cold.attributed.json') });
    assert.deepStrictEqual(s.rows.map((r) => r.attribution.cls), ['cold', 'warm', 'ambiguous', 'uncorrelated', 'cold']);
    assert.strictEqual(s.groups['after cold getSalesStats'].length, 1, 'ONLY the eligible, attributed cold sample enters the cold statistics');
    assert.deepStrictEqual(s.excluded, { 'cold run → ambiguous': 1, 'cold run → uncorrelated': 1, 'cold run → warm': 1, 'cold run → ineligible (preflight_status_500)': 1 },
      'the OPTIONS-500 sample is excluded even though it is attributed cold');
    assert.strictEqual(JSON.parse(fs.readFileSync(f('cold.attributed.json'), 'utf8')).rows.length, 5);
    assert.throws(() => P.summarize(file, { logs: true, read, nowMs: Date.parse('2026-10-07T12:07:00Z'), print: silent }), (e) => e instanceof P.ProbeError && e.code === 'logs_too_early');
    const u = P.summarize(file, { logs: false, print: silent });
    assert.deepStrictEqual(Object.keys(u.groups), ['after cold (UNATTRIBUTED: run with --logs; not evidence of a cold start) getSalesStats']);
    assert.strictEqual(u.evidencePath, null, 'no artifact without --logs');
  }
  ok('summarize: of 5 cold-run samples only the eligible attributed-cold one counts — warm / ambiguous / uncorrelated and an attributed-cold OPTIONS-500 sample are excluded and counted; reads < 5 min after the run are refused; without --logs cold samples are UNATTRIBUTED and no artifact is written');

  fs.rmSync(tmp, { recursive: true, force: true });
  __finished = true;
  console.log(`\nportal-latency-probe: OK (${n})`);
})().catch((e) => { console.error('portal-latency-probe FAILED:', e && e.stack || e); process.exit(1); });
