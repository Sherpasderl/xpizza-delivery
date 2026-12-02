#!/usr/bin/env node
'use strict';
// PORTAL SPEED (PLAN-portal-speed rev 3 §5; PLAN-portal-speed-p2a-r1 §1) — the OWNER-RUN latency probe, before and after a deploy.
// READ endpoints only, from ONE fixed map (getDeliveryPricing, getEditableCatalog, getMyBranches, getMyRestaurants,
// getSalesStats; all GET, no body, as xpizza-portal/api.js buildRequest spells them): this probe never writes anything.
//
//   PORTAL_PROBE_ID_TOKEN=<a portal Firebase ID token>   (read from the env, set with a hidden prompt; NEVER printed or written)
//   node tools/portal-latency-probe.js --label before --mode cold --samples 10 --rid x_pizza --stats-day 2026-10-05 [--endpoints a,b] [--wait-min 20] [--out f.jsonl]
//   node tools/portal-latency-probe.js --label before --mode warm --samples 50 --rid x_pizza --stats-day 2026-10-05 [--endpoints a,b]
//   node tools/portal-latency-probe.js --summarize f.jsonl --logs [--evidence f.attributed.json]   (≥ 5 min after the run)
//   node tools/portal-latency-probe.js --warm-guard before.attributed.json after.attributed.json
//
// THE PRIMARY INTERVAL (§5): from the start of an UNCACHED preflight to the completion of the successful response —
// Node's fetch keeps no preflight cache, so the probe sends the OPTIONS itself, exactly as a browser's first call would,
// and the interval therefore includes any instance startup. Preflight and request legs are recorded separately as
// COMPONENTS, never added on top of the primary interval.
//
// THE DESTINATION (P2a §1) is ONE constant, the deployed project's functions origin. There is NO override: no --base, no
// --emulator, no env switch, so no argv or env value can change where the bearer goes. Tests reach the sampling code
// through the module (`probe(argv, env, print, { fetch })`; the CLI entry passes no fetch).
//
// THE FIXED WORKLOAD (codex build r1 SF2). It is resolved ONCE per run — restaurant, an EXPLICIT settled stats day
// (required; never derived from the clock, so a run crossing midnight or a before/after pair on different days cannot
// silently change the query), the canonical (sorted) SELECTED endpoint set (`--endpoints`, default all five; names resolve
// only through the fixed map, which is the write boundary) and each endpoint's exact path + query — and every sample
// records it with its `workloadId` (sha256 of the canonical workload; nothing secret is in it). A file holds ONE workload
// (an append with a different one is refused) and the warm guard REFUSES to compare different workloads.
//
// OUTPUT IS AN ALLOWLIST (P2a §1, codex #325 F4). Every argument is checked against a fixed spec and the credential's JWT
// shape BEFORE any request. Every failure is a typed ProbeError(code) with a FIXED message; the CLI prints only
// `probe failed: <code>` (anything else: `probe failed: unexpected`), never a message, stack or cause. Only timings,
// statuses, counts, trace ids, validated workload fields and the workload hash are ever written.
//
// COLD ATTRIBUTION (codex build r1 SF1). Every leg (preflight, GET) carries its OWN client-generated trace id
// (`traceparent` + `X-Cloud-Trace-Context`, which Cloud Run records on its request log). `--summarize --logs` reads, READ-ONLY
// (`gcloud logging read`, project pinned to xpizza-delivery), each leg's request log by that trace → its revision and
// instance → THAT instance's "Starting new instance" log. A sample is:
//   cold       — both legs correlated, on the SAME instance, whose startup log lies inside the sample's own window;
//   warm       — both legs correlated and neither leg's instance started inside the window;
//   ambiguous  — legs on different instances where either started in the window, or a leg with several request logs;
//   uncorrelated — a leg with no request log / no instance id (e.g. logs not yet ingested).
// Only cold and warm samples enter statistics (each in its own mode); ambiguous and uncorrelated ones are EXCLUDED and
// counted, never guessed. A startup of some OTHER instance in the window is irrelevant by construction. Every request-log
// hit of a leg is validated and the leg is identified by its (revision, instance) PAIR: two pairs for one trace →
// ambiguous (codex build r2 #3).
//
// ELIGIBILITY (codex build r2 #4): a sample is a measurement only if its preflight SUCCEEDED as a browser requires
// (2xx + Access-Control-Allow-Origin == the portal origin) AND its GET answered 200; anything else is excluded and counted.
//
// THE EVIDENCE ARTIFACT (codex build r2 #1): `--summarize --logs` WRITES `<file>.attributed.json` (or --evidence): the
// workload, when the logs were read, and EVERY row — excluded ones included — with its eligibility and its attribution
// (class, reason, and per leg: trace, revision, instance, request time, startup time).
//
// WARM GUARD (§5; codex build r2 #2): it reads TWO evidence artifacts (never the raw sample files), counts ONLY eligible,
// attributed-WARM samples of warm runs, prints every exclusion per endpoint BEFORE enforcing ≥ 50 per endpoint, and PASSES
// iff p95_after ≤ p95_before + min(0.10 × p95_before, 50 ms) — over the SAME workload.
const crypto = require('crypto');
const fs = require('fs');
const { execFileSync } = require('child_process');

const PROJECT = 'xpizza-delivery';
const REGION = 'us-central1';
const ORIGIN = 'https://sherpa-portal.netlify.app';
const DESTINATION = `https://${REGION}-${PROJECT}.cloudfunctions.net`;   // P2a §1: the ONE destination, no override
const ENDPOINT_NAMES = Object.freeze(['getDeliveryPricing', 'getEditableCatalog', 'getMyBranches', 'getMyRestaurants', 'getSalesStats']);
const DAY_MS = 86400000;
const RID_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;   // three base64url segments: no whitespace / control chars
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// ── the output allowlist ───────────────────────────────────────────────────────────────────────────────────────
const CODES = Object.freeze({
  token_missing: 'set PORTAL_PROBE_ID_TOKEN (a portal Firebase ID token, entered with a hidden prompt; it is never printed)',
  token_malformed: 'PORTAL_PROBE_ID_TOKEN is not a JWT-shaped ID token (three base64url segments, 100-4096 characters)',
  bad_flag: 'unknown, repeated or malformed argument (see the usage at the top of tools/portal-latency-probe.js)',
  bad_endpoints: '--endpoints takes names of the fixed read map, comma-separated, each once, exact case',
  bad_rid: '--rid <restaurant id> is required',
  bad_stats_day: '--stats-day YYYY-MM-DD is required: a real calendar day at least 2 days ago (never derived from the clock)',
  workload_mismatch: 'refused: the samples measure different workloads (rid, stats day or selected endpoints)',
  request_failed: 'a request failed before an HTTP status was received',
  logs_failed: 'the read-only gcloud log read failed',
  logs_too_early: 'run --logs at least 5 minutes after the last sample (log ingestion delay)',
  evidence_invalid: 'not a valid probe file (a sample .jsonl for --summarize, an evidence artifact for --warm-guard)',
});
class ProbeError extends Error {
  constructor(code) {
    if (typeof code !== 'string' || !has(CODES, code)) throw new Error('unknown probe error code');
    super(CODES[code]); this.name = 'ProbeError'; this.code = code;
  }
}
const failLine = (e) => (e instanceof ProbeError ? `probe failed: ${e.code}` : 'probe failed: unexpected');

// ── arguments: a fixed spec per command; a value never starts with `--`; nothing repeats ─────────────────────────
const LABEL_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const INT_RE = /^[1-9][0-9]{0,3}$/;
const PROBE_FLAGS = Object.freeze({ '--label': LABEL_RE, '--mode': /^(cold|warm)$/, '--samples': INT_RE, '--wait-min': INT_RE, '--rid': null, '--stats-day': null, '--endpoints': null, '--out': null });
function parseFlags(argv, spec, booleans = []) {
  const got = Object.create(null);
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (typeof k !== 'string' || k in got) throw new ProbeError('bad_flag');
    if (booleans.includes(k)) { got[k] = true; continue; }
    if (!has(spec, k) || i + 1 >= argv.length) throw new ProbeError('bad_flag');
    const v = argv[++i];
    if (typeof v !== 'string' || v.startsWith('--') || (spec[k] && !spec[k].test(v))) throw new ProbeError('bad_flag');
    got[k] = v;
  }
  return got;
}
// the CLI's three commands, each argv allowlisted
function command(argv) {
  if (argv.includes('--warm-guard')) {
    if (argv.length !== 3 || argv[0] !== '--warm-guard' || argv.slice(1).some((x) => x.startsWith('--'))) throw new ProbeError('bad_flag');
    return { kind: 'warm-guard', before: argv[1], after: argv[2] };
  }
  if (argv.includes('--summarize')) {
    const g = parseFlags(argv, { '--summarize': null, '--evidence': null }, ['--logs']);
    if (!g['--summarize']) throw new ProbeError('bad_flag');
    return { kind: 'summarize', file: g['--summarize'], logs: g['--logs'] === true, evidence: g['--evidence'] };
  }
  return { kind: 'probe' };
}
function checkToken(token) {
  if (token === undefined || token === '') throw new ProbeError('token_missing');
  if (typeof token !== 'string' || token.length < 100 || token.length > 4096 || !TOKEN_RE.test(token)) throw new ProbeError('token_malformed');
  return token;
}
// --endpoints: names resolve ONLY through the fixed map (the write boundary); empty / unknown / duplicate / case-variant refused
function selectEndpoints(raw) {
  if (raw === undefined) return [...ENDPOINT_NAMES];
  if (typeof raw !== 'string') throw new ProbeError('bad_endpoints');
  const names = raw.split(',');
  if (!names.every((n) => ENDPOINT_NAMES.includes(n)) || new Set(names).size !== names.length) throw new ProbeError('bad_endpoints');
  return [...names].sort();
}
function pathFor(fn, rid, statsDay) {
  const r = encodeURIComponent(rid);
  switch (fn) {
    case 'getDeliveryPricing': return '/getDeliveryPricing';
    case 'getEditableCatalog': return `/getEditableCatalog?restaurantId=${r}`;
    case 'getMyBranches': return '/getMyBranches';
    case 'getMyRestaurants': return '/getMyRestaurants';
    case 'getSalesStats': return `/getSalesStats?restaurantId=${r}&from=${statsDay}&to=${statsDay}&compare=none`;
    default: throw new ProbeError('bad_endpoints');
  }
}
const SKEW_MS = 2000;   // tolerated clock skew between this machine and Cloud Logging when placing a startup in a window

const quantile = (xs, q) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]; };
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);

// ── the workload: resolved once ─────────────────────────────────────────────────────────────────────────────────
function realDay(statsDay) {
  const parsed = typeof statsDay === 'string' && DAY_RE.test(statsDay) ? Date.parse(`${statsDay}T00:00:00Z`) : NaN;
  return !Number.isNaN(parsed) && new Date(parsed).toISOString().slice(0, 10) === statsDay;   // round trip: 2026-02-30 is not a day
}
function resolveWorkload({ rid, statsDay, endpoints, nowMs, ...rest }) {
  if (Object.keys(rest).length) throw new ProbeError('bad_flag');   // P2a: no destination (or anything else) is accepted
  if (typeof rid !== 'string' || !RID_RE.test(rid)) throw new ProbeError('bad_rid');
  if (!realDay(statsDay)) throw new ProbeError('bad_stats_day');
  // settled: the whole day ended ≥ 1 day ago in every timezone the platform serves (UTC-6 + a margin)
  if (Date.parse(`${statsDay}T00:00:00Z`) + 2 * DAY_MS > nowMs) throw new ProbeError('bad_stats_day');
  return workloadOf(rid, statsDay, selectEndpoints(endpoints));
}
function workloadOf(rid, statsDay, selected) {
  const paths = Object.fromEntries(selected.map((fn) => [fn, pathFor(fn, rid, statsDay)]));
  const w = { rid, statsDay, destination: DESTINATION, endpoints: selected, paths, origin: ORIGIN };
  return { ...w, workloadId: crypto.createHash('sha256').update(JSON.stringify(canon(w))).digest('hex').slice(0, 16) };
}

// ── one sample: two legs, each with its own trace id ───────────────────────────────────────────────────────────
const traceIds = () => ({ trace: crypto.randomBytes(16).toString('hex'), span: crypto.randomBytes(8).toString('hex') });
const traceHeaders = ({ trace, span }) => ({ traceparent: `00-${trace}-${span}-00`, 'X-Cloud-Trace-Context': `${trace}/${BigInt(`0x${span}`).toString()};o=0` });

// a leg: the response body is drained and DISCARDED; any throw (header construction, network, body) becomes request_failed,
// carrying nothing of the original error
async function leg(fetchFn, url, init) {
  try { const res = await fetchFn(url, { ...init, redirect: 'error' }); await res.arrayBuffer(); return res; } catch (_) { throw new ProbeError('request_failed'); }
}
// response headers are recorded as KNOWN values only (the portal origin / digits), anything else as 'other'
const knownOrigin = (v) => (v === null || v === undefined ? null : v === ORIGIN ? ORIGIN : 'other');
const knownMaxAge = (v) => (v === null || v === undefined ? null : /^[0-9]{1,7}$/.test(v) ? v : 'other');
async function sample(fn, workload, token, label, mode, round, fetchFn) {
  const url = `${DESTINATION}${workload.paths[fn]}`;
  const pfT = traceIds(); const getT = traceIds();
  const startedAt = new Date().toISOString();
  const t0 = performance.now();
  const pf = await leg(fetchFn, url, { method: 'OPTIONS', headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization', ...traceHeaders(pfT) } });
  const t1 = performance.now();
  const r = await leg(fetchFn, url, { headers: { Origin: ORIGIN, Authorization: `Bearer ${token}`, ...traceHeaders(getT) } });
  const t2 = performance.now();
  return {
    label, mode, round, fn, workloadId: workload.workloadId, endpoints: workload.endpoints, rid: workload.rid, statsDay: workload.statsDay,
    destination: workload.destination, path: workload.paths[fn],
    startedAt, endedAt: new Date().toISOString(),
    preflightTrace: pfT.trace, getTrace: getT.trace,
    preflightStatus: pf.status, preflightAllowOrigin: knownOrigin(pf.headers.get('access-control-allow-origin')), preflightMaxAge: knownMaxAge(pf.headers.get('access-control-max-age')), status: r.status,
    primaryMs: +(t2 - t0).toFixed(1), preflightMs: +(t1 - t0).toFixed(1), requestMs: +(t2 - t1).toFixed(1),
  };
}

// ── cold attribution (pure; the log fetch is separate) ──────────────────────────────────────────────────────────
// requestLogs: [{ trace, revision, instance, timestamp }]  (trace = the bare 32-hex id)
// startupLogs: [{ instance, revision, timestamp }]
function classifySample(row, requestLogs, startupLogs, { skewMs = SKEW_MS } = {}) {
  const leg = (trace) => {
    const hits = requestLogs.filter((l) => l.trace === trace);
    if (hits.length === 0) return { ok: false, reason: 'no_request_log' };
    if (hits.some((h) => !h.instance || !h.revision)) return { ok: false, reason: 'request_log_without_instance' };   // EVERY hit validated
    const pairs = [...new Set(hits.map((h) => `${h.revision}\u0000${h.instance}`))];
    if (pairs.length > 1) return { ok: false, ambiguous: true, reason: 'several_instances_for_one_trace', pairs: pairs.map((x) => x.split('\u0000')) };
    const h = hits[0];
    return { ok: true, trace, revision: h.revision, instance: h.instance, at: h.timestamp };
  };
  const pf = leg(row.preflightTrace); const get = leg(row.getTrace);
  const evidence = { preflight: pf, get };
  if (!pf.ok || !get.ok) {
    const amb = pf.ambiguous || get.ambiguous;
    return { cls: amb ? 'ambiguous' : 'uncorrelated', reason: amb ? 'several_instances_for_one_trace' : (!pf.ok ? `preflight_${pf.reason}` : `get_${get.reason}`), evidence };
  }
  const from = Date.parse(row.startedAt) - skewMs; const to = Date.parse(row.endedAt) + skewMs;
  const startedInWindow = (l) => {
    const s = startupLogs.filter((x) => x.instance === l.instance && x.revision === l.revision);
    const inWin = s.filter((x) => { const t = Date.parse(x.timestamp); return t >= from && t <= to; });
    return inWin.length ? inWin[0] : null;
  };
  const pfStart = startedInWindow(pf); const getStart = startedInWindow(get);
  evidence.preflight.startup = pfStart && pfStart.timestamp; evidence.get.startup = getStart && getStart.timestamp;
  if (pf.instance === get.instance && pf.revision === get.revision) {
    return pfStart ? { cls: 'cold', reason: 'instance_started_in_window', evidence } : { cls: 'warm', reason: 'no_startup_in_window', evidence };
  }
  if (pfStart || getStart) return { cls: 'ambiguous', reason: 'legs_on_different_instances_one_started', evidence };
  return { cls: 'warm', reason: 'no_startup_in_window', evidence };
}

// READ-ONLY log fetch. Request logs by the legs' own trace ids; startup logs by the instance ids those logs name.
// stderr is PIPED (never inherited): a gcloud failure's text never reaches the terminal; it becomes logs_failed
function gcloudRead(filter) {
  let out;
  try { out = execFileSync('gcloud', ['logging', 'read', filter, `--project=${PROJECT}`, '--format=json', '--limit=5000'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (_) { throw new ProbeError('logs_failed'); }
  let parsed;
  try { parsed = JSON.parse(out || '[]'); } catch (_) { throw new ProbeError('logs_failed'); }
  if (!Array.isArray(parsed)) throw new ProbeError('logs_failed');
  return parsed;
}
// a kept log field is absent or has its exact format (an absent instance / revision is classifySample's uncorrelated case)
const TRACE_RE = /^[0-9a-f]{32}$/;
const REV_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const INSTANCE_RE = /^[A-Za-z0-9_-]{1,256}$/;
const LOG_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;
const optional = (v, re) => v === undefined || v === null || (typeof v === 'string' && re.test(v));
function logEntry(e, withTrace) {
  if ((withTrace && !TRACE_RE.test(e.trace)) || !optional(e.revision, REV_RE) || !optional(e.instance, INSTANCE_RE) || typeof e.timestamp !== 'string' || !LOG_TS_RE.test(e.timestamp)) throw new ProbeError('logs_failed');
  return withTrace ? { trace: e.trace, revision: e.revision, instance: e.instance, timestamp: e.timestamp } : { instance: e.instance, revision: e.revision, timestamp: e.timestamp };
}
function fetchLogs(rows, read = gcloudRead) {
  const traces = rows.flatMap((r) => [r.preflightTrace, r.getTrace]);
  const from = new Date(Math.min(...rows.map((r) => Date.parse(r.startedAt))) - 60000).toISOString();
  const to = new Date(Math.max(...rows.map((r) => Date.parse(r.endedAt))) + 60000).toISOString();
  const requestLogs = [];
  for (let i = 0; i < traces.length; i += 20) {
    const chunk = traces.slice(i, i + 20).map((t) => `"projects/${PROJECT}/traces/${t}"`).join(' OR ');
    for (const e of read(`resource.type="cloud_run_revision" AND log_id("run.googleapis.com/requests") AND trace=(${chunk}) AND timestamp>="${from}" AND timestamp<="${to}"`)) {
      requestLogs.push(logEntry({ trace: String(e && e.trace || '').split('/').pop(), revision: e && e.resource && e.resource.labels && e.resource.labels.revision_name, instance: e && e.labels && e.labels.instanceId, timestamp: e && e.timestamp }, true));
    }
  }
  const instances = [...new Set(requestLogs.map((l) => l.instance).filter(Boolean))];
  const startupLogs = [];
  for (let i = 0; i < instances.length; i += 20) {
    const chunk = instances.slice(i, i + 20).map((x) => `"${x}"`).join(' OR ');
    for (const e of read(`resource.type="cloud_run_revision" AND textPayload:"Starting new instance" AND labels.instanceId=(${chunk}) AND timestamp>="${from}" AND timestamp<="${to}"`)) {
      startupLogs.push(logEntry({ instance: e && e.labels && e.labels.instanceId, revision: e && e.resource && e.resource.labels && e.resource.labels.revision_name, timestamp: e && e.timestamp }, false));
    }
  }
  return { requestLogs, startupLogs };
}

// ── eligibility: what a browser would have completed ──────────────────────────────────────────────────────────
function eligibility(row) {
  if (!(row.preflightStatus >= 200 && row.preflightStatus < 300)) return { eligible: false, reason: `preflight_status_${row.preflightStatus}` };
  if (row.preflightAllowOrigin !== ORIGIN) return { eligible: false, reason: 'preflight_origin_not_allowed' };
  if (row.status !== 200) return { eligible: false, reason: `get_status_${row.status}` };
  return { eligible: true };
}

// ── files ──────────────────────────────────────────────────────────────────────────────────────────────────────
// P2a §1 output allowlist (codex #502 P1): a row from a file is REBUILT from the approved fields only, each checked against
// its exact format (the workload id recomputed, the path re-derived), so nothing printed or re-serialized is free text
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const isIso = (v) => typeof v === 'string' && ISO_RE.test(v) && new Date(Date.parse(v)).toISOString() === v;
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const isMs = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e8;
function cleanRow(r) {
  const bad = () => { throw new ProbeError('evidence_invalid'); };
  if (!r || typeof r !== 'object' || Array.isArray(r)) bad();
  if (typeof r.label !== 'string' || !LABEL_RE.test(r.label) || !['cold', 'warm'].includes(r.mode) || !isInt(r.round, 0, 9999) || !ENDPOINT_NAMES.includes(r.fn)) bad();
  if (typeof r.rid !== 'string' || !RID_RE.test(r.rid) || !realDay(r.statsDay) || r.destination !== DESTINATION) bad();
  if (!Array.isArray(r.endpoints) || !r.endpoints.every((x) => typeof x === 'string')) bad();
  let w = null;
  try { w = workloadOf(r.rid, r.statsDay, selectEndpoints(r.endpoints.join(','))); } catch (_) { bad(); }
  if (JSON.stringify(w.endpoints) !== JSON.stringify(r.endpoints) || !w.endpoints.includes(r.fn) || r.workloadId !== w.workloadId || r.path !== w.paths[r.fn]) bad();
  if (!isIso(r.startedAt) || !isIso(r.endedAt) || Date.parse(r.endedAt) < Date.parse(r.startedAt)) bad();
  if (typeof r.preflightTrace !== 'string' || !TRACE_RE.test(r.preflightTrace) || typeof r.getTrace !== 'string' || !TRACE_RE.test(r.getTrace) || r.preflightTrace === r.getTrace) bad();
  if (!isInt(r.preflightStatus, 100, 599) || !isInt(r.status, 100, 599)) bad();
  if (![null, ORIGIN, 'other'].includes(r.preflightAllowOrigin) || !(r.preflightMaxAge === null || r.preflightMaxAge === 'other' || (typeof r.preflightMaxAge === 'string' && /^[0-9]{1,7}$/.test(r.preflightMaxAge)))) bad();
  if (!isMs(r.primaryMs) || !isMs(r.preflightMs) || !isMs(r.requestMs)) bad();
  return {
    label: r.label, mode: r.mode, round: r.round, fn: r.fn, workloadId: w.workloadId, endpoints: w.endpoints, rid: r.rid, statsDay: r.statsDay,
    destination: DESTINATION, path: w.paths[r.fn], startedAt: r.startedAt, endedAt: r.endedAt, preflightTrace: r.preflightTrace, getTrace: r.getTrace,
    preflightStatus: r.preflightStatus, preflightAllowOrigin: r.preflightAllowOrigin, preflightMaxAge: r.preflightMaxAge, status: r.status,
    primaryMs: r.primaryMs, preflightMs: r.preflightMs, requestMs: r.requestMs,
  };
}
// an artifact row's attribution, rebuilt the same way: the fixed classes / reasons, each leg's fields in their log formats
const CLASSES = ['cold', 'warm', 'ambiguous', 'uncorrelated'];
const REASONS = ['instance_started_in_window', 'no_startup_in_window', 'legs_on_different_instances_one_started', 'several_instances_for_one_trace',
  'preflight_no_request_log', 'preflight_request_log_without_instance', 'get_no_request_log', 'get_request_log_without_instance'];
function cleanLeg(l, trace) {
  const bad = () => { throw new ProbeError('evidence_invalid'); };
  if (!l || typeof l !== 'object') bad();
  if (l.ok === true) {
    if (l.trace !== trace || typeof l.revision !== 'string' || !REV_RE.test(l.revision) || typeof l.instance !== 'string' || !INSTANCE_RE.test(l.instance) || typeof l.at !== 'string' || !LOG_TS_RE.test(l.at)) bad();
    if (!(l.startup === undefined || l.startup === null || (typeof l.startup === 'string' && LOG_TS_RE.test(l.startup)))) bad();
    return { ok: true, trace, revision: l.revision, instance: l.instance, at: l.at, ...(l.startup === undefined ? {} : { startup: l.startup }) };
  }
  if (l.ok !== false) bad();
  if (l.ambiguous === true) {
    if (l.reason !== 'several_instances_for_one_trace' || !Array.isArray(l.pairs) || !l.pairs.length
      || !l.pairs.every((p) => Array.isArray(p) && p.length === 2 && typeof p[0] === 'string' && REV_RE.test(p[0]) && typeof p[1] === 'string' && INSTANCE_RE.test(p[1]))) bad();
    return { ok: false, ambiguous: true, reason: l.reason, pairs: l.pairs.map((p) => [p[0], p[1]]) };
  }
  if (!['no_request_log', 'request_log_without_instance'].includes(l.reason)) bad();
  return { ok: false, reason: l.reason };
}
function cleanAttribution(a, row) {
  if (!a || typeof a !== 'object' || !CLASSES.includes(a.cls) || !REASONS.includes(a.reason) || !a.evidence || typeof a.evidence !== 'object') throw new ProbeError('evidence_invalid');
  return { cls: a.cls, reason: a.reason, evidence: { preflight: cleanLeg(a.evidence.preflight, row.preflightTrace), get: cleanLeg(a.evidence.get, row.getTrace) } };
}
function loadRows(file) {
  let rows = null;
  try {
    rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch (_) { throw new ProbeError('evidence_invalid'); }
  return rows.map(cleanRow);
}
function singleWorkload(rows) {
  const ids = [...new Set(rows.map((r) => r.workloadId))];
  if (ids.length === 0 || ids.some((x) => typeof x !== 'string' || !x)) throw new ProbeError('evidence_invalid');   // a pre-revision file
  if (ids.length !== 1) throw new ProbeError('workload_mismatch');
  return ids[0];
}
// the selected set every row records: rows are already rebuilt by cleanRow (canonical subset of the fixed map, pinned
// destination, validated rid / day), so this is the cross-row check — every row records the SAME set
function setOf(rows) {
  const key = JSON.stringify(rows[0].endpoints);
  if (!rows.every((r) => JSON.stringify(r.endpoints) === key)) throw new ProbeError('evidence_invalid');
  return rows[0].endpoints;
}

function summarize(file, { logs = false, read = gcloudRead, nowMs = Date.now(), print = console.log, evidenceOut } = {}) {
  const rows = loadRows(file);
  const wid = singleWorkload(rows);
  const endpoints = setOf(rows);
  for (const r of rows) r.eligibility = eligibility(r);
  const eligible = rows.filter((r) => r.eligibility.eligible);
  if (logs) {
    const last = Math.max(...rows.map((r) => Date.parse(r.endedAt)));
    if (!(nowMs - last >= 5 * 60000)) throw new ProbeError('logs_too_early');   // an un-ingested log would read as uncorrelated (NaN refuses too)
    const { requestLogs, startupLogs } = fetchLogs(rows, read);
    for (const r of rows) r.attribution = classifySample(r, requestLogs, startupLogs);   // EVERY row, excluded ones too
  }
  const groups = {}; const excluded = {};
  const exclude = (k) => { excluded[k] = (excluded[k] || 0) + 1; };
  for (const r of rows) {
    if (!r.eligibility.eligible) { exclude(`${r.mode} run → ineligible (${r.eligibility.reason})`); continue; }
    let bucket = r.mode;
    if (r.attribution) {
      if (r.attribution.cls !== r.mode) { exclude(`${r.mode} run → ${r.attribution.cls}`); continue; }   // only matching cold/warm count
    } else if (r.mode === 'cold') bucket = 'cold (UNATTRIBUTED: run with --logs; not evidence of a cold start)';
    (groups[`${r.label} ${bucket} ${r.fn}`] = groups[`${r.label} ${bucket} ${r.fn}`] || []).push(r);
  }
  print(`workload ${wid}: rid=${rows[0].rid} statsDay=${rows[0].statsDay} destination=${rows[0].destination}`);
  for (const [k, rs] of Object.entries(groups).sort()) {
    const p = rs.map((r) => r.primaryMs);
    print(`${k}: n=${rs.length} median ${quantile(p, 0.5)} ms p95 ${quantile(p, 0.95)} ms | preflight median ${quantile(rs.map((r) => r.preflightMs), 0.5)} ms, request median ${quantile(rs.map((r) => r.requestMs), 0.5)} ms`);
  }
  for (const [k, n] of Object.entries(excluded).sort()) print(`EXCLUDED ${k}: ${n}`);
  let evidencePath = null;
  if (logs) {
    evidencePath = evidenceOut || file.replace(/\.jsonl$/, '') + '.attributed.json';
    const artifact = { kind: 'portal-probe-evidence', version: 1, workloadId: wid, endpoints, logsReadAt: new Date(nowMs).toISOString(),
      counts: { rows: rows.length, eligible: eligible.length, excluded }, rows };
    fs.writeFileSync(evidencePath, JSON.stringify(artifact, null, 1));
    print(`wrote evidence (${rows.length} rows, every one with its eligibility and attribution)`);   // the path is never echoed
  }
  return { rows, groups, excluded, workloadId: wid, endpoints, evidencePath };
}

function loadEvidence(file) {
  let a = null;
  try { a = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { /* a raw .jsonl sample file is not one JSON document */ }
  if (!a || typeof a !== 'object' || a.kind !== 'portal-probe-evidence' || a.version !== 1 || !Array.isArray(a.rows) || !a.rows.length) throw new ProbeError('evidence_invalid');   // raw sample files are refused
  const rows = a.rows.map((r) => {
    const c = cleanRow(r);
    const el = eligibility(c);
    if (!r.eligibility || JSON.stringify(r.eligibility) !== JSON.stringify(el)) throw new ProbeError('evidence_invalid');   // recomputed, never trusted
    return { ...c, eligibility: el, attribution: cleanAttribution(r.attribution, c) };
  });
  const wid = singleWorkload(rows);
  if (typeof a.workloadId !== 'string' || a.workloadId !== wid) throw new ProbeError('evidence_invalid');
  const endpoints = setOf(rows);
  if (JSON.stringify(endpoints) !== JSON.stringify(a.endpoints)) throw new ProbeError('evidence_invalid');   // the set recorded in the artifact
  return { workloadId: wid, endpoints, rows };
}

// §5 WARM GUARD: per endpoint, PASS iff p95_after ≤ p95_before + min(0.10 × p95_before, 50 ms) (the stricter bound) —
// only over the SAME workload, and only over ELIGIBLE, attributed-WARM samples of warm runs (from the evidence artifacts).
function warmGuard(beforeFile, afterFile, print = console.log) {
  const B = loadEvidence(beforeFile); const A = loadEvidence(afterFile);
  if (B.workloadId !== A.workloadId) {
    const b = B.rows[0]; const a = A.rows[0];
    print(`workload mismatch in: ${['rid', 'statsDay', 'endpoints'].filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k])).join(', ') || 'paths'}`);   // field NAMES only
    throw new ProbeError('workload_mismatch');
  }
  const split = (art, fn) => {
    const counted = []; const excl = {};
    for (const r of art.rows.filter((x) => x.fn === fn)) {
      const why = r.mode !== 'warm' ? `mode_${r.mode}` : !r.eligibility.eligible ? r.eligibility.reason : r.attribution.cls !== 'warm' ? `attributed_${r.attribution.cls}` : null;
      if (why) excl[why] = (excl[why] || 0) + 1; else counted.push(r.primaryMs);
    }
    return { counted, excl };
  };
  let fail = 0; const results = {};
  for (const fn of B.endpoints) {   // the SELECTED set both artifacts record (equal: same workload), never the global map
    const sb = split(B, fn); const sa = split(A, fn);
    print(`${fn}: counted ${sb.counted.length} before / ${sa.counted.length} after; excluded before ${JSON.stringify(sb.excl)}, after ${JSON.stringify(sa.excl)}`);
    if (sb.counted.length < 50 || sa.counted.length < 50) { print(`${fn}: INSUFFICIENT attributed-warm samples (need ≥ 50 each)`); results[fn] = 'INSUFFICIENT'; fail++; continue; }
    const before = quantile(sb.counted, 0.95); const after = quantile(sa.counted, 0.95); const limit = before + Math.min(0.10 * before, 50);
    const pass = after <= limit; if (!pass) fail++;
    results[fn] = pass ? 'PASS' : 'FAIL';
    print(`${fn}: p95 before ${before} ms, after ${after} ms, limit ${limit.toFixed(1)} ms → ${results[fn]}`);
  }
  return { pass: fail === 0, results, workloadId: B.workloadId };
}

// `fetch` is injectable for tests ONLY through this 4th parameter; the CLI entry never passes it. Every refusal happens
// BEFORE the first request.
async function probe(argv, env = process.env, print = console.log, { fetch: fetchFn = globalThis.fetch } = {}) {
  const g = parseFlags(argv, PROBE_FLAGS);
  const token = checkToken(env.PORTAL_PROBE_ID_TOKEN);
  const label = g['--label']; const mode = g['--mode'] || 'warm';
  if (!label) throw new ProbeError('bad_flag');
  const workload = resolveWorkload({ rid: g['--rid'], statsDay: g['--stats-day'], endpoints: g['--endpoints'], nowMs: Date.now() });   // ONCE
  const samples = Number(g['--samples'] || (mode === 'cold' ? 10 : 50));
  const waitMin = Number(g['--wait-min'] || 20);
  const out = g['--out'] || `portal-probe-${label}-${mode}.jsonl`;
  if (fs.existsSync(out)) singleWorkload([...loadRows(out), { workloadId: workload.workloadId }]);   // never mix workloads in a file
  print(`workload ${workload.workloadId}: rid=${workload.rid} statsDay=${workload.statsDay} endpoints=${workload.endpoints.join(',')} destination=${DESTINATION}`);
  for (let round = 0; round < samples; round++) {
    if (mode === 'cold' && round > 0) { print(`waiting ${waitMin} min for scale-to-zero…`); await new Promise((r) => setTimeout(r, waitMin * 60000)); }
    for (const fn of workload.endpoints) {
      const row = await sample(fn, workload, token, label, mode, round, fetchFn);
      fs.appendFileSync(out, `${JSON.stringify(row)}\n`);
      print(`${mode} r${round} ${fn}: ${row.status} primary ${row.primaryMs} ms (preflight ${row.preflightMs}, request ${row.requestMs})`);
      const el = eligibility(row);
      if (!el.eligible) print(`  ⚠ ${fn}: ${el.reason} — not a measurement (excluded from statistics)`);
    }
  }
  print(`wrote ${samples * workload.endpoints.length} samples`);   // the path is never echoed
  return out;
}

module.exports = { resolveWorkload, sample, classifySample, eligibility, fetchLogs, summarize, loadEvidence, warmGuard, probe, traceHeaders, command, failLine, ProbeError, CODES, DESTINATION, ENDPOINT_NAMES, SKEW_MS };

if (require.main === module) {
  const argv = process.argv.slice(2);
  (async () => {
    const cmd = command(argv);
    if (cmd.kind === 'warm-guard') { const r = warmGuard(cmd.before, cmd.after); process.exitCode = r.pass ? 0 : 1; return; }
    if (cmd.kind === 'summarize') { summarize(cmd.file, { logs: cmd.logs, evidenceOut: cmd.evidence }); return; }
    await probe(argv);
  })().catch((e) => { console.error(failLine(e)); process.exitCode = 2; });
}
