'use strict';
// PLAN-capp-S1-admission r4 §2.5.4 — GET sdkConfigReadiness: the Sherpa-admin read of WHETHER the card-payment config is usable, never
// WHAT it holds. Gated FIRST by the ONE Sherpa-admin gate (access/platform-admin.js admit, asm18 §2a; was pricing-admin-core.admit: 401 absent / invalid credentials, 403 not an admin,
// 503 the admin lookup failed) — before any secret or metadata read. The answer carries exactly
//   { parsed, reason, mode, namespace, latest_version, latest_state, admission }
// mode / namespace only when parsed; latest_version / latest_state from Secret Manager VERSION METADATA (never the payload) — null on
// any error (403 before the owner's IAM grant, network, an unparsable answer); admission = off | open | operator_only (never the list).
// The A4 step-5 gate is config-health.readinessGate(answer, printedVersion).
const SECRET_LATEST = 'https://secretmanager.googleapis.com/v1/projects/xpizza-delivery/secrets/SDK_PP_CONFIG/versions/latest';
const VERSION_NAME_RE = /^projects\/[^/]+\/secrets\/SDK_PP_CONFIG\/versions\/([1-9]\d{0,9})$/;
const STATES = new Set(['ENABLED', 'DISABLED', 'DESTROYED']);

// the metadata read through the function's own credentials (google-auth-library, scope cloud-platform; secretmanager.versions.get)
async function latestVersionMeta() {
  const { GoogleAuth } = require('google-auth-library');
  const client = await new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] }).getClient();
  const r = await client.request({ url: SECRET_LATEST, method: 'GET', timeout: 5000, retry: false });
  return r && r.data;
}
// metadata → { latest_version, latest_state } (numbers / a known state only), or nulls
function metaOf(data) {
  const m = data && typeof data.name === 'string' ? data.name.match(VERSION_NAME_RE) : null;
  if (!m || !STATES.has(data.state)) return { latest_version: null, latest_state: null };
  return { latest_version: Number(m[1]), latest_state: data.state };
}

async function sdkConfigReadinessCore(deps, req) {
  const a = await require('../../access/platform-admin').admit(deps, req);   // asm18 §2a: the ONE gate (G6 S1 moved it out of pricing-admin-core, which no longer exports it)
  if (a.fail) return a.fail;
  const H = require('./config-health');
  const { reason, cfg } = H.classifyConfig(H.readSecretResult(require('./secrets').SDK_PP_CONFIG));
  let meta = { latest_version: null, latest_state: null };
  try { meta = metaOf(await (deps.secretMeta || latestVersionMeta)()); } catch (_) { /* unknown ⇒ null (the gate fails closed) */ }
  let admission = null;
  try { admission = await require('./sdk-pay-flag').admissionSummary(deps.db); } catch (_) { admission = null; }
  return { status: 200, noStore: true, body: { parsed: reason === 'ok', reason, mode: cfg ? cfg.mode : null, namespace: cfg ? cfg.namespace : null, ...meta, admission } };
}

module.exports = { sdkConfigReadinessCore, metaOf, SECRET_LATEST };
