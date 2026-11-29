// PORTAL SPEED P1 (PLAN-portal-speed rev 3 §1) — paymentAlert, moved UNCHANGED from index.js so the full load and the
// isolated portal entrypoints share ONE function object. Sloppy mode on purpose (index.js's semantics).
const { ServerValue } = require('firebase-admin/database');

// fix/payment-alert-log-kind (rule 20, advisor 11-19): the console carries the KIND only — the detail (order / attempt ids) lives in the
// dispatcher_alerts record a person reads. A failed record write logs the kind + the error CODE (a message can echo a path holding an id),
// flagged «money» for the one-shot money kinds with no durable twin (D4c-grill/alert-log-kind/KIND-TABLE.md class 3).
const MONEY_ONE_SHOT = new Set(['cancel_manual_review', 'materialized_into_inactive_restaurant', 'refund_audit_write_failed', 'expired_attempt_rotated',
  'confirm_voided_inactive', 'capture_mismatch', 'hosted_cancel_void', 'stale_reversing_reclaimed']);

// Write a dispatcher alert (best-effort) for money-safety events that need a human.
async function paymentAlert(db, kind, detail) {
  console.warn(`paymentAlert[${kind}]`);
  try {
    await db.ref('dispatcher_alerts').push({
      type: `payment_${kind}`,
      detail: detail || null,
      created_at: ServerValue.TIMESTAMP
    });
  } catch (e) {
    console.error(`paymentAlert[${kind}]: write failed${MONEY_ONE_SHOT.has(kind) ? ' (money)' : ''}`, (e && e.code) || 'error');
  }
}

module.exports = { paymentAlert };
