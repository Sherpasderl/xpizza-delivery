'use strict';
// delivery-pin-config-audit.js — the admin audit trail of the delivery PIN setting (PLAN-5f-pin-config-validator-rollout r1 §7 + r2 §2).
//   admin_audit/{yyyymm}/{id} = { actor_uid, op: 'pin_config_set' | 'pin_rollout_set', at, outcome: 'committed' | 'refused:<code>',
//                                 prior_rev, new_rev, summary }      (server-only: no rule grants the node)
//   (the plan's `target: {}` is not written: this op has no target, and the database stores no empty object — absent IS the stored form)
//   · a COMMITTED change: its payload is written INSIDE the config transaction, as platform_config/delivery_pin/pending_audit/{rev}
//     (payloadFor), so revision N's record survives revision N+1. projectPending then creates admin_audit/{month of the payload's own
//     `at`}/pin_{rev} create-once and removes that one pending child. Idempotent at both ends; run right after the commit AND by the
//     daily sweep, whichever gets there first.
//   · a REFUSED attempt: best-effort, under a push id (nothing to reconcile).
// `summary` holds field NAMES and counts only (delivery-pin-config summaryOf) — never a value, a restaurant id, a name or a request body.
// An actor uid of null is the owner's CLI. Months are UTC.
const OPS = new Set(['pin_config_set', 'pin_rollout_set']);
const NODE = 'platform_config/delivery_pin';

function monthOf(at) {
  const d = new Date(at);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
const okPayload = (p) => !!p && typeof p === 'object' && OPS.has(p.op) && Number.isSafeInteger(p.at) && Number.isSafeInteger(p.new_rev) && p.new_rev > 0 && p.outcome === 'committed';

// the immutable payload a committed write carries in its own transaction
function payloadFor({ actor_uid = null, op, at, prior_rev, new_rev, summary }) {
  if (!OPS.has(op)) throw new Error('delivery-pin-config-audit: unknown op');
  return { ...(actor_uid ? { actor_uid } : {}), op, at, outcome: 'committed', prior_rev, new_rev, summary };
}

// The ONE reader of the waiting payloads. The database hands a map whose keys are small dense integers back as an ARRAY
// (pending_audit/{1} reads as [null, payload]), so both shapes are read here and an empty slot is not a payload.   → { [rev]: payload }
function pendingOf(v) {
  const out = {};
  if (!v || typeof v !== 'object') return out;
  for (const [rev, p] of Object.entries(v)) if (p != null) out[rev] = p;
  return out;
}

const alertLine = (code) => { try { console.error('delivery_pin_audit_alert', code); } catch (_) { /* a log never blocks */ } };

// Project every pending payload. Never throws: a failure is ONE code-only alert line and the child stays for the next run.
//   → { projected, kept, failed }
async function projectPending(db) {
  const out = { projected: 0, kept: 0, failed: 0 };
  let pending;
  try { pending = pendingOf((await db.ref(`${NODE}/pending_audit`).once('value')).val()); } catch (_) { alertLine('pending_unreadable'); out.failed += 1; return out; }
  for (const rev of Object.keys(pending).sort((a, b) => Number(a) - Number(b))) {
    const p = pending[rev];
    try {
      if (!okPayload(p) || String(p.new_rev) !== String(rev)) { alertLine('pending_malformed'); out.failed += 1; continue; }   // kept for a person to look at
      // create-once: a second projection never replaces the first; the ORIGINAL `at` names the month and is the record's time
      const r = await db.ref(`admin_audit/${monthOf(p.at)}/pin_${rev}`).transaction((cur) => (cur == null ? p : undefined));
      if (r.committed) out.projected += 1; else out.kept += 1;
      await db.ref(`${NODE}/pending_audit/${rev}`).transaction(() => null);   // r2 §2: a transaction that deletes ONLY this child; on an already-removed child it is a no-op
    } catch (_) { alertLine('projection_failed'); out.failed += 1; }
  }
  return out;
}

// A refused attempt, best-effort (push id). `code` is the refusal code; `summary` names the fields the request tried to set.
async function recordRefused(db, { actor_uid = null, op, at, code, prior_rev = null, fields = [] }) {
  try {
    await db.ref(`admin_audit/${monthOf(at)}`).push({ ...(actor_uid ? { actor_uid } : {}), op, at, outcome: `refused:${code}`, ...(Number.isSafeInteger(prior_rev) ? { prior_rev } : {}), summary: { fields } });
    return true;
  } catch (_) { alertLine('refused_record_failed'); return false; }
}

module.exports = { monthOf, payloadFor, pendingOf, projectPending, recordRefused, okPayload };
