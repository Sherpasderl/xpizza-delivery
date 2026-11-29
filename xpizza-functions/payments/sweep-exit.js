'use strict';
// PLAN-5f-pending-sweep r3 (owner 11-19, advisor-gated) on the SIMPLER base. sweepStalePending used to leave three classes of
// pending_payment order alone forever (left++): L1 no attempt record, L3 a creating/created attempt with no expiry, L4 any other attempt
// state (failed_create, expired, …). Past the hosted window each one now either:
//   • is DISCARDED — D1, PROVABLY never paid (neverIssued below, judged over the order's FULL attempt history): no attempt ever stored a
//     checkout URL (the customer never held a link — issueHostedCheckout persists the URL before returning it), every attempt is a
//     gate refusal (our gate refused BEFORE PixelPay was called — no attempt that reached PixelPay ever qualifies) or there are none, and no
//     payment evidence anywhere. ONE guarded transaction to the «Descartar» end state: the reward hold is then released by the existing
//     safe path (sweepStaleReservations: a cancelled order is definitivelyNotCaptured); a late paid callback is auto-voided by the webhook's
//     cancel branch; cancel-notify suppresses any customer message for payment_status 'abandoned'.
//   • or is PARKED for a person — ONE guarded transaction to manual_reconciliation + sweep_park { reason, at }. Nothing else: the hold is
//     already safe while parked (sweepStaleReservations never releases an ambiguous hold), a paid callback holds it itself, Central lists
//     the order at once and reconcilePayments re-raises it daily. Nothing to resume.
// The stale-hosted branch (an ISSUED checkout that expired with no callback — D2) always parks: no PixelPay lookup can prove it unpaid today.
const { HOSTED_TTL_MS } = require('../pixelpay-hosted-charge');
const H0 = require('../superseded-capture');

const GRACE_MS = 15 * 60 * 1000;   // PixelPay retries the callback 3×/15 min after expiry (the sweep's GRACE_MS)
const WINDOW_MS = HOSTED_TTL_MS + GRACE_MS;

const tsOf = (v) => (Number.isSafeInteger(v) && v > 0 ? v : null);

// Past the window: now > max(order.created_at, order.active_attempt_at, attempt.hosted_created_at) + 45 + 15 min — the newest of the order,
// its current attempt POINTER (a fresh rotation / install whose record is still being written is never an aged orphan) and the attempt. An unknown age is past it: a person decides
// rather than the order sitting silent forever.
function pastWindow(order, attempt, now) {
  const ts = [tsOf(order && order.created_at), tsOf(order && order.active_attempt_at), tsOf(attempt && attempt.hosted_created_at)].filter((v) => v !== null);   // + the pointer's own time (Codex #192 P2-2)
  if (!ts.length) return true;
  return now > Math.max(...ts) + WINDOW_MS;
}

// the exact state the sweep judged — a guard on EVERY write: pending_payment / 'pending' / online, the same active attempt AND the same
// pointer time (any issuance after the sweep's read moves one of them), no resolve claim, no cancel claim, no payment evidence on the order
const judged = (cur, seen) => !!cur && cur.status === 'pending_payment' && cur.payment_status === 'pending' && cur.payment_method === 'online'
  && (cur.active_attempt_id || null) === ((seen && seen.active_attempt_id) || null) && (cur.active_attempt_at || null) === ((seen && seen.active_attempt_at) || null)
  && !cur.resolving_phase && !cur.cancel_claim_id && !cur.paid_during_resolve && !H0.hasEvidenceKeys(cur) && !require('./sdk/flow').isSdkOrder(cur);   // an SDK card order is the coordinator's (the sweep skips it first too)

// D1 over the FULL history: an array of the order's attempt records (an empty array = PixelPay was never called for this order)
// STRUCTURAL (advisor 11-19 after Codex #207, rule 6c): an attempt proves «never issued» ONLY when PixelPay was NEVER called — our gate
// refused before the call (quote_gate_refused). ANY attempt that reached PixelPay parks, whatever it answered: no response parsing ever
// decides a discard. (Its stored create_evidence is data for the person who reviews the park, nothing more.)
const provenNotCreated = (a) => a.failed_create_reason === 'quote_gate_refused';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
function neverIssued(attempts) {
  if (!Array.isArray(attempts)) return false;
  return attempts.every((a) => isObj(a)
    && !a.hosted_checkout_url                                          // the customer never held a link
    && a.hosted_state === 'failed_create' && provenNotCreated(a)                // PixelPay was never called
    && !a.payment_uuid && a.hosted_callback_verified !== true && a.capture_verified !== true && !a.paid_at
    && !(isObj(a.unverified_callbacks) && Object.keys(a.unverified_callbacks).length));
}

// ONE guarded order transaction, two literal outcomes (the census reads every field written): 'discard' = the «Descartar» end state
// (resolve-manual.js abandon) by the sweep; 'park' = a person decides
async function guardedOrderWrite(db, { orderId, order, now, reason }, outcome) {
  let mine = false;
  const tx = await db.ref(`orders/${orderId}`).transaction((cur) => {
    mine = false;
    if (cur === null) return null;                                   // null-first-safe: force the server round trip
    if (!judged(cur, order)) return;                                 // moved since the sweep judged it → no-op
    mine = true;
    return outcome === 'discard'
      ? { ...cur, status: 'cancelled', payment_status: 'abandoned', abandoned_by: 'sweep_never_issued', abandoned_at: now }
      : { ...cur, payment_status: 'manual_reconciliation', sweep_park: { reason, at: now } };
  });
  return !!(tx && tx.committed && mine);
}
// D1: provably never issued → discarded
async function discardNeverIssued(db, x) { return guardedOrderWrite(db, x, 'discard'); }
// everything else: a person decides
async function parkForPerson(db, x) { return guardedOrderWrite(db, x, 'park'); }

// the sweep's ONE exit past the window → 'discarded' | 'parked' | 'noop'. The stale-hosted reason (an issued checkout) always parks;
// otherwise ONE indexed query reads the order's FULL attempt history and D1 decides.
async function exitPastWindow(db, { orderId, order, now, reason }) {
  if (reason !== 'stale_no_callback') {
    const all = (await db.ref('payment_attempts').orderByChild('order_id').equalTo(orderId).once('value')).val();
    if (neverIssued(Object.values(all || {}))) return (await discardNeverIssued(db, { orderId, order, now })) ? 'discarded' : 'noop';
  }
  return (await parkForPerson(db, { orderId, order, now, reason })) ? 'parked' : 'noop';
}

module.exports = { WINDOW_MS, GRACE_MS, pastWindow, neverIssued, discardNeverIssued, parkForPerson, exitPastWindow };
