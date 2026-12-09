'use strict';
// Codex #776 P2-3 (asm18) — the OWNER's READ-ONLY compatibility check, run before the money batch deploys: does the SDK_PP_CONFIG
// version the deploy will bind (versions/latest: what `firebase deploy` resolves a defineSecret to) pass THIS code's strict parser?
// A rejected config is UNCONFIGURED at runtime (payments/sdk/deps.js) — for capture, void and reconcile, not only new attempts.
//   · the read: REST secrets.versions.access on versions/latest, project xpizza-delivery (a constant; the only accepted arguments are
//     `--project xpizza-delivery`), over google-auth-library with the owner's VETTED Application Default Credentials
//     (permission secretmanager.versions.access). GET only: it never writes, never deploys, spawns no child, writes no file.
//   · the verdict: the payload is bound exactly as the runtime gets it (process.env[SDK_PP_CONFIG]) and classified by THE classifier
//     (config-health.classifyConfig → pixelpay-adapter.parseConfig), the same modules, never a copy, never edited for this tool.
//   · the output: ONE line — «compatible: yes (ok|off)» | «compatible: no · reason: <reason>», <reason> the classifier's fixed code
//     (missing | empty | unreadable | malformed), or «read_failed (HTTP <n> | <code>)» for a failed read. Never a value, a key or a
//     fragment of either; on «no» the cause is diagnosed separately (advisor 12-09).
//     off (the {"mode":"off"} placeholder) is compatible: it is the placeholder before and after this code — card payments stay dark.
// The launch guard and the credential vetting are sdk-config-set.js's own (6c: one place). Run: tools/sdk-config-check.sh --project xpizza-delivery
const SET = require('./sdk-config-set');

const PROJECT = 'xpizza-delivery';   // rule 23: the one production project, a constant
const ACCESS_LATEST = `https://secretmanager.googleapis.com/v1/projects/${PROJECT}/secrets/SDK_PP_CONFIG/versions/latest:access`;
const NET_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE', 'ECONNABORTED']);

const argRefusal = (argv) => (argv.length === 2 && argv[0] === '--project' && argv[1] === PROJECT ? null : `usage: --project ${PROJECT}`);
// the failure, reduced: an HTTP status or a known network code — never the error object
function readFailure(e) {
  const st = e && e.response && Number.isInteger(e.response.status) ? e.response.status : null;
  if (st) return `HTTP ${st}`;
  return e && typeof e.code === 'string' && NET_CODES.has(e.code) ? e.code : 'network';
}

// raw: the payload text, or null when no version exists (404). Bound as the runtime binds it, classified, then unbound.
function verdictOf(raw) {
  const H = require('../payments/sdk/config-health');
  const param = require('../payments/sdk/secrets').SDK_PP_CONFIG;
  if (raw === null) delete process.env[param.name]; else process.env[param.name] = raw;
  try {
    const { reason } = H.classifyConfig(H.readSecretResult(param));
    if (reason === 'ok' || reason === 'off') return { line: `compatible: yes (${reason})`, code: 0 };
    return { line: `compatible: no · reason: ${reason}`, code: 1 };
  } finally { delete process.env[param.name]; }
}

// run() starts AFTER the launch guard (below, the first statement of the program)
async function run({ argv = process.argv.slice(2), out = process.stdout, authOptions = {}, requestOptions = {} } = {}) {
  const bad = argRefusal(argv);
  if (bad) { out.write(`${bad}\n`); return 2; }
  const vet = SET.vettedCredentials();
  if (vet.refusal) { out.write(`${vet.refusal}\n`); return 2; }
  let r = null;
  try {
    const { GoogleAuth } = require('google-auth-library');
    // projectId: the constant (no project lookup, no gcloud child); credentials: the VETTED object (no second lookup)
    const client = await new GoogleAuth({ ...authOptions, credentials: vet.credentials, projectId: PROJECT, scopes: ['https://www.googleapis.com/auth/cloud-platform'] }).getClient();
    r = await client.request({ ...requestOptions, url: ACCESS_LATEST, method: 'GET', retry: false, timeout: 15000 });
  } catch (e) {
    if (!(e && e.response && e.response.status === 404)) { out.write(`compatible: no · reason: read_failed (${readFailure(e)})\n`); return 1; }
    r = null;   // no version: the runtime would see the secret absent
  }
  let buf = null;
  if (r) {
    const p = r.data && r.data.payload;
    if (!p || typeof p.data !== 'string') { out.write('compatible: no · reason: read_failed (unreadable answer)\n'); return 1; }
    buf = Buffer.from(p.data, 'base64');
    if (p.dataCrc32c != null && String(p.dataCrc32c) !== String(SET.crc32c(buf))) { buf.fill(0); out.write('compatible: no · reason: read_failed (checksum)\n'); return 1; }
  }
  try {
    const v = verdictOf(buf ? buf.toString('utf8') : null);
    out.write(`${v.line}\n`);
    return v.code;
  } finally { if (buf) buf.fill(0); }
}

module.exports = { run, argRefusal, readFailure, verdictOf, ACCESS_LATEST, PROJECT };

if (require.main === module) {
  const refusal = SET.launchRefusal();
  if (refusal) { process.stderr.write(`${refusal}\n`); process.exit(2); }
  process.on('unhandledRejection', () => { process.stderr.write('internal error\n'); process.exit(1); });
  process.on('uncaughtException', () => { process.stderr.write('internal error\n'); process.exit(1); });
  run().then((code) => process.exit(code), () => { process.stderr.write('internal error\n'); process.exit(1); });
}
