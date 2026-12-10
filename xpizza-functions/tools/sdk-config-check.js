'use strict';
// Codex #776 P2-3 (asm18) — the OWNER's READ-ONLY compatibility check, run before the money batch deploys: does the SDK_PP_CONFIG
// version the deploy will bind (versions/latest: what `firebase deploy` resolves a defineSecret to) pass THIS code's strict parser?
// A rejected config is UNCONFIGURED at runtime (payments/sdk/deps.js) — for capture, void and reconcile, not only new attempts.
// WHEN (kit note, Codex #779): IMMEDIATELY before the money batch, and the secret is not changed between this check and the deploy —
// «latest» is what that deploy binds; the check says nothing about versions already bound by running functions.
//   · the read: REST secrets.versions.access on versions/latest, project xpizza-delivery (a constant; the only accepted arguments are
//     `--project xpizza-delivery`), over google-auth-library with the owner's VETTED Application Default Credentials
//     (permission secretmanager.versions.access). GET only: it never writes, never deploys, spawns no child, writes no file.
//   · the verdict: the payload is bound exactly as the runtime gets it (process.env[SDK_PP_CONFIG]) and classified by THE classifier
//     (config-health.classifyConfig → pixelpay-adapter.parseConfig), the same modules, never a copy, never edited for this tool.
//   · the output (Codex #779 P2-2): EVERY exit path prints exactly ONE line on stdout, from this fixed vocabulary, and nothing else:
//       compatible: yes (ok) | compatible: yes (off)                                   exit 0
//       compatible: no · reason: missing | empty | unreadable | malformed              exit 1
//       compatible: unknown · reason: usage | launch_refused | read_failed | internal   exit 2
//       compatible: unknown · reason: credentials · run gcloud auth application-default login   exit 2
//     off (the {"mode":"off"} placeholder) is compatible: card payments stay dark before and after this code. Never a value, a key,
//     an error message or a fragment; on «no» / «unknown» the cause is diagnosed separately (advisor 12-09).
// Packaging (Codex #779 P2-1): an owner-run CLI. Like every tools/ file it is uploaded with the functions source, but no runtime module
// ever requires it (sdk-config-check.test.js SCC-8 proves no index.js export's require closure reaches it).
// The launch guard and the credential vetting are sdk-config-set.js's own (6c: one place). Run: tools/sdk-config-check.sh --project xpizza-delivery
const SET = require('./sdk-config-set');

const PROJECT = 'xpizza-delivery';   // rule 23: the one production project, a constant
const ACCESS_LATEST = `https://secretmanager.googleapis.com/v1/projects/${PROJECT}/secrets/SDK_PP_CONFIG/versions/latest:access`;
const LINES = Object.freeze({
  ok: 'compatible: yes (ok)', off: 'compatible: yes (off)',
  missing: 'compatible: no · reason: missing', empty: 'compatible: no · reason: empty',
  unreadable: 'compatible: no · reason: unreadable', malformed: 'compatible: no · reason: malformed',
  usage: 'compatible: unknown · reason: usage', launch_refused: 'compatible: unknown · reason: launch_refused',
  read_failed: 'compatible: unknown · reason: read_failed', internal: 'compatible: unknown · reason: internal',
  credentials: 'compatible: unknown · reason: credentials · run gcloud auth application-default login',
});
const CODE = (key) => (key === 'ok' || key === 'off' ? 0 : LINES[key].startsWith('compatible: no') ? 1 : 2);

const argRefusal = (argv) => (argv.length === 2 && argv[0] === '--project' && argv[1] === PROJECT ? null : 'usage');

// raw: the payload text, or null when no version exists (404). Bound as the runtime binds it, classified, then unbound.
// → a LINES key: the classifier's own reason (ok | off | missing | empty | unreadable | malformed)
function verdictOf(raw) {
  const H = require('../payments/sdk/config-health');
  const param = require('../payments/sdk/secrets').SDK_PP_CONFIG;
  if (raw === null) delete process.env[param.name]; else process.env[param.name] = raw;
  try {
    const { reason } = H.classifyConfig(H.readSecretResult(param));
    return Object.prototype.hasOwnProperty.call(LINES, reason) ? reason : 'internal';
  } finally { delete process.env[param.name]; }
}

// the read and the verdict → a LINES key. Writes nothing itself (the caller prints the ONE line).
async function check({ argv = process.argv.slice(2), authOptions = {}, requestOptions = {} } = {}) {
  if (argRefusal(argv)) return 'usage';
  const vet = SET.vettedCredentials();
  if (vet.refusal) return 'credentials';
  let r = null;
  try {
    const { GoogleAuth } = require('google-auth-library');
    // projectId: the constant (no project lookup, no gcloud child); credentials: the VETTED object (no second lookup)
    const client = await new GoogleAuth({ ...authOptions, credentials: vet.credentials, projectId: PROJECT, scopes: ['https://www.googleapis.com/auth/cloud-platform'] }).getClient();
    r = await client.request({ ...requestOptions, url: ACCESS_LATEST, method: 'GET', retry: false, timeout: 15000 });
  } catch (e) {
    if (!(e && e.response && e.response.status === 404)) return 'read_failed';
    r = null;   // no version: the runtime would see the secret absent
  }
  let buf = null;
  if (r) {
    const p = r.data && r.data.payload;
    if (!p || typeof p.data !== 'string') return 'read_failed';
    buf = Buffer.from(p.data, 'base64');
    if (p.dataCrc32c != null && String(p.dataCrc32c) !== String(SET.crc32c(buf))) { buf.fill(0); return 'read_failed'; }
  }
  try { return verdictOf(buf ? buf.toString('utf8') : null); } finally { if (buf) buf.fill(0); }
}

// THE one output: a fixed line, printed at most once per process
let printed = false;
function emit(key, out = process.stdout) {
  if (printed) return;
  printed = true;
  out.write(`${LINES[key] || LINES.internal}\n`);
}
async function run({ out = process.stdout, ...opts } = {}) {
  let key;
  try { key = await check(opts); } catch (_) { key = 'internal'; }
  emit(key, out);
  return CODE(key);
}

module.exports = { run, check, verdictOf, argRefusal, LINES, CODE, ACCESS_LATEST, PROJECT, resetForTest: () => { printed = false; } };

if (require.main === module) {
  // the launch guard first: any Node flag or diagnostic env (sdk-config-set's own list) ⇒ the fixed refusal line, nothing loaded
  if (SET.launchRefusal()) { emit('launch_refused'); process.exit(CODE('launch_refused')); }
  const fail = () => { emit('internal'); process.exit(CODE('internal')); };
  process.on('unhandledRejection', fail);
  process.on('uncaughtException', fail);
  run().then((code) => process.exit(code), fail);
}
