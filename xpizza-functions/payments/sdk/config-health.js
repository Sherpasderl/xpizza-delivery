'use strict';
// PLAN-capp-S1-admission r4 §2.5 (A2.3–A2.4) — THE ONE classifier of the SDK_PP_CONFIG secret, read by the runtime (deps.sdkPsp), the
// misconfiguration alert (raised ONCE, at the very start of sweepSdkPayments — advisor 12-05, 6c: one place) and the Sherpa-admin
// readiness read. Never a value of the secret in any answer, log or alert: only a reason code.
//   readSecretResult(param) → { state: 'absent' } | { state: 'present', raw } | { state: 'thrown' }
//     the same env boundary SecretParam.runtimeValue() reads (process.env[param.name]) — but absence is KEPT (runtimeValue returns
//     val || "", which collapses «not bound» into «empty», #664-4)
//   classifyConfig(result) → { reason: 'ok'|'off'|'missing'|'empty'|'unreadable'|'malformed', cfg }   (cfg only when ok)
const { parseConfig } = require('./pixelpay-adapter');

function readSecretResult(param) {
  try {
    const name = param.name;
    const v = process.env[name];
    return v === undefined ? { state: 'absent' } : { state: 'present', raw: String(v) };
  } catch (_) { return { state: 'thrown' }; }
}

// the placeholder the owner sets while card payments are not configured: EXACTLY {"mode":"off"} (one key) — silent
function isOffPlaceholder(raw) {
  let v; try { v = JSON.parse(raw); } catch (_) { return false; }
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && v.mode === 'off';
}

function classifyConfig(r) {
  if (!r || r.state === 'thrown') return { reason: 'unreadable', cfg: null };
  if (r.state === 'absent') return { reason: 'missing', cfg: null };
  if (r.raw === '') return { reason: 'empty', cfg: null };
  if (isOffPlaceholder(r.raw)) return { reason: 'off', cfg: null };
  const cfg = parseConfig(r.raw);
  return cfg ? { reason: 'ok', cfg } : { reason: 'malformed', cfg: null };
}

// the alert: ONE create-once record per reason (coordinator.alertSubjectOnce), only for a reason that is neither ok nor the
// placeholder; raised at most once per instance (the record's existence is the signal; it lives until a person deletes it)
const SILENT = new Set(['ok', 'off']);
const raised = new Set();
async function raiseConfigAlert(deps) {
  const reason = deps && deps.configReason;
  if (typeof reason !== 'string' || SILENT.has(reason) || raised.has(reason)) return;
  raised.add(reason);
  await require('./coordinator').alertSubjectOnce(deps, 'config_unparsed', reason, { reason });
}

// THE A4 step-5 gate (RUNBOOK-d4): the readiness answer and the version the credential tool printed. Unknown ⇒ false (Q-S1-3).
function readinessGate(answer, printedVersion) {
  return !!answer && answer.parsed === true && answer.latest_state === 'ENABLED'
    && Number.isInteger(answer.latest_version) && Number.isInteger(printedVersion) && answer.latest_version === printedVersion;
}

module.exports = { readSecretResult, classifyConfig, raiseConfigAlert, readinessGate };
