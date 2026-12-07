'use strict';
// PLAN-capp-S1-admission r4 §2.4 — the OWNER's tool that writes the SDK_PP_CONFIG secret (the card-payment provider config). Run it in
// your own terminal through tools/sdk-config-set.sh (it refuses if core dumps are on). It never deploys, never prints a value, spawns no
// child process, writes no file:
//   0. the LAUNCH GUARD — the very first statement: ANY Node flag (the .sh passes none: an allowlist of zero, Codex #698 P1) and any
//      Node / Google diagnostic env setting ⇒ refused before anything is loaded, authenticated or asked (#668 / #670: NODE_DEBUG=https
//      prints the Authorization header; heap / abort / report / keylog options can write the secret to disk). Only the NAME is printed.
//   0b. the CREDENTIAL SOURCE (Codex #698 P2-2), before the first prompt: the Application Default Credentials file must be a user login
//      (authorized_user) or a service account key — never an external account, whose executable source is a child process. The vetted
//      object itself is what google-auth-library uses (no second lookup).
//   1. one hidden prompt per field (tools/lib/hidden-prompt.js); the JSON validated by the REAL parseConfig (incl. mode ⇔ namespace);
//   2. the write: REST secrets.addVersion over google-auth-library (the owner's Application Default Credentials, scope cloud-platform,
//      permission secretmanager.versions.add); any failure is reduced to «write failed: HTTP <status>» / «write failed: <code>»;
//   3. the output: «valid · …», then «written · version <n>», then the exact scoped redeploy command for the OWNER to run.
const UNSAFE = Object.freeze({
  env: Object.freeze(['NODE_DEBUG', 'NODE_OPTIONS', 'DEBUG', 'GOOGLE_SDK_NODE_LOGGING', 'GAXIOS_DEBUG', 'SSLKEYLOGFILE', 'NODE_V8_COVERAGE', 'GOOGLE_EXTERNAL_ACCOUNT_ALLOW_EXECUTABLES']),
});
const normalizeOption = (a) => String(a).split('=')[0].replace(/_/g, '-');
const CRED_ENV = 'GOOGLE_APPLICATION_CREDENTIALS';
function launchRefusal(env = process.env, execArgv = process.execArgv) {
  for (const k of UNSAFE.env) if (Object.prototype.hasOwnProperty.call(env, k)) return `unset ${k} and run again`;
  // Codex #701: google-auth-library also honours a lowercase google_application_credentials — any case variant other than the exact
  // uppercase name is refused, so the credential selector (0b) and the library can never pick different files
  for (const k of Object.keys(env)) if (k !== CRED_ENV && k.toUpperCase() === CRED_ENV) return `unset ${k} and run again`;
  if (execArgv.length) return `run without ${normalizeOption(execArgv[0])}`;   // no flag is allowed: the next diagnostic spelling cannot slip through
  return null;
}

const PROJECT = 'xpizza-delivery';   // rule 23: the one production project, a constant
const ADD_VERSION = `https://secretmanager.googleapis.com/v1/projects/${PROJECT}/secrets/SDK_PP_CONFIG:addVersion`;
const FIELDS = Object.freeze(['mode', 'namespace', 'endpoint', 'app_url', 'key_id', 'auth_hash', 'secret', 'merchant_email', 'gw_token']);
// 0b: the credential source allowlist. The file google-auth-library would read (GOOGLE_APPLICATION_CREDENTIALS, else the gcloud
// well-known file); refusals are fixed strings (never the path, never the content)
const CRED_TYPES = Object.freeze(['authorized_user', 'service_account']);
const CRED_REFUSAL = 'credentials: only a user login or a service account key — run gcloud auth application-default login';
function adcPath(env = process.env, platform = process.platform) {
  if (env.GOOGLE_APPLICATION_CREDENTIALS) return env.GOOGLE_APPLICATION_CREDENTIALS;
  const base = platform === 'win32' ? env.APPDATA : (env.HOME ? require('path').join(env.HOME, '.config') : null);
  return base ? require('path').join(base, 'gcloud', 'application_default_credentials.json') : null;
}
function vettedCredentials(env = process.env) {
  const p = adcPath(env);
  let j = null; try { j = p ? JSON.parse(require('fs').readFileSync(p, 'utf8')) : null; } catch (_) { j = null; }
  return j && typeof j === 'object' && CRED_TYPES.includes(j.type) ? { credentials: j } : { refusal: CRED_REFUSAL };
}
const NET_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE', 'ECONNABORTED']);

// CRC32C (Castagnoli) — Secret Manager's payload checksum, as an int64 decimal string
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x82f63b78 : c >>> 1; t[i] = c >>> 0; } return t; })();
function crc32c(buf) { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

// the failure, reduced: an HTTP status or a known network code — never the error object (a GaxiosError carries the request body)
function writeFailure(e) {
  const st = e && e.response && Number.isInteger(e.response.status) ? e.response.status : null;
  if (st) return `write failed: HTTP ${st}`;
  const code = e && typeof e.code === 'string' && NET_CODES.has(e.code) ? e.code : 'network';
  return `write failed: ${code}`;
}

// run() starts AFTER the launch guard (below, the first statement of the program) — the guard is not repeated here (6c: one place)
async function run({ input = process.stdin, output = process.stderr, out = process.stdout, authOptions = {}, requestOptions = {} } = {}) {
  const vet = vettedCredentials();
  if (vet.refusal) { output.write(`${vet.refusal}\n`); return 2; }
  const { hiddenPrompt } = require('./lib/hidden-prompt');
  const fields = {};
  try {
    for (const f of FIELDS) fields[f] = await hiddenPrompt(`${f}${f === 'gw_token' ? ' (empty = none)' : ''}: `, { input, output });
  } catch (e) {
    output.write(e && e.code === 'not_tty' ? 'run this in your own terminal\n' : 'cancelled: nothing written\n');
    return 2;
  }
  const cfgObj = {}; for (const f of FIELDS) cfgObj[f] = f === 'gw_token' && fields[f] === '' ? null : fields[f];
  for (const f of FIELDS) fields[f] = '';
  let json = JSON.stringify(cfgObj);
  for (const f of FIELDS) cfgObj[f] = null;
  const H = require('../payments/sdk/config-health');
  const { reason, cfg } = H.classifyConfig({ state: 'present', raw: json });
  if (reason !== 'ok') { json = ''; output.write(`refused: ${reason}\n`); return 1; }
  out.write(`valid · ${cfg.mode} · ${cfg.namespace} · ${new URL(cfg.endpoint).host}\n`);
  const data = Buffer.from(json, 'utf8'); json = '';
  let b64 = data.toString('base64');
  const crc = String(crc32c(data));
  let version = null;
  try {
    const { GoogleAuth } = require('google-auth-library');
    // projectId: the constant — without it google-auth-library looks the project up and SPAWNS `gcloud config config-helper`;
    // credentials: the VETTED object (0b) — no second lookup, so no other source (metadata, an external account) can be reached
    const client = await new GoogleAuth({ ...authOptions, credentials: vet.credentials, projectId: PROJECT, scopes: ['https://www.googleapis.com/auth/cloud-platform'] }).getClient();
    const r = await client.request({ ...requestOptions, url: ADD_VERSION, method: 'POST', data: { payload: { data: b64, dataCrc32c: crc } }, retry: false, timeout: 15000 });
    version = require('../payments/sdk/readiness').metaOf(r && r.data).latest_version;
  } catch (e) {
    output.write(`${writeFailure(e)}\n`);
    return 1;
  } finally {
    data.fill(0); b64 = '';
  }
  if (!Number.isInteger(version)) { output.write('write failed: unreadable answer\n'); return 1; }
  out.write(`written · version ${version}\n`);
  const fns = require('./sdk-config-reach').bindingSet();
  out.write(`redeploy (owner): firebase deploy --only ${fns.map((n) => `functions:${n}`).join(',')} --project ${PROJECT}\n`);
  return 0;
}

module.exports = { run, launchRefusal, normalizeOption, writeFailure, crc32c, vettedCredentials, adcPath, CRED_TYPES, UNSAFE, FIELDS, ADD_VERSION };

if (require.main === module) {
  const refusal = launchRefusal();
  if (refusal) { process.stderr.write(`${refusal}\n`); process.exit(2); }
  process.on('unhandledRejection', () => { process.stderr.write('internal error\n'); process.exit(1); });
  process.on('uncaughtException', () => { process.stderr.write('internal error\n'); process.exit(1); });
  run().then((code) => process.exit(code), () => { process.stderr.write('internal error\n'); process.exit(1); });
}
