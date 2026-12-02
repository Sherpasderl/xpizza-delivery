// delivery-pin.js — PURE V-6 delivery-PIN client logic (no DOM, no Firebase, no fetch). The SDK (xpizza-delivery.js)
// does the HTTP — a Bearer Firebase ID token to the us-central1 onRequest endpoints, caller = the delivery task
// owner — and index.html owns the sheet DOM; this module decides what each response MEANS. The driver never reads or
// writes the PIN or the clearance (delivery_pins/{oid} is server-only). 5f contract (feat/capp-v6-pin-5f):
//   deliveryPinState → { ok:true, state } state ∈ not_required | bypassed | open | cleared | locked (+ attempts_left on open)
//   verifyDeliveryPin → 200 { ok:true, state:'cleared' } | 422 { reason:'pin_mismatch', attempts_left } | 423 { reason:'locked' }
'use strict';

// Build the endpoint URL. Region is pinned us-central1 (index.js); the project id comes from the app's Firebase
// config, never hard-coded (5f). name ∈ 'deliveryPinState' | 'verifyDeliveryPin'.
function deliveryPinUrl(name, projectId, region = 'us-central1') {
  return `https://${region}-${projectId}.cloudfunctions.net/${name}`;
}

// The PIN is exactly 4 digits (PLAN-delivery-pin r4.2). Gates «Confirmar entrega» and pre-validates before a POST.
function isValidPin(pin) { return typeof pin === 'string' && /^[0-9]{4}$/.test(pin); }

// Map a deliveryPinState outcome to the hand-off decision. `status` = HTTP status (0 = network/other failure),
// `body` = parsed JSON (or null). Returns { action: 'proceed' | 'sheet', state?: 'open'|'locked', attemptsLeft? }.
//   open   ⇒ sheet (entry), carrying attempts_left (a number, or null when absent).
//   locked ⇒ sheet (locked).
//   not_required | bypassed | cleared ⇒ proceed — today's hand-off, no sheet (a no-PIN order, a bypassed/canary-off
//     order, or one this driver already cleared).
//   a failed / unauthorized / unknown read ⇒ proceed: the sheet is NOT shown and the normal hand-off is attempted.
//     Fail-OPEN is safe because the SERVER rule, not this read, gates the delivered transition — a still-enforced PIN
//     order is then denied at the write and the app re-asks (plan V-6).
function classifyPinStateResponse(status, body) {
  const state = body && body.ok === true ? body.state : null;
  if (state === 'open') return { action: 'sheet', state: 'open', attemptsLeft: (typeof body.attempts_left === 'number' ? body.attempts_left : null) };
  if (state === 'locked') return { action: 'sheet', state: 'locked' };
  return { action: 'proceed' };   // not_required | bypassed | cleared | failed/unknown
}

// Map a verifyDeliveryPin outcome. Returns { ok:true } on success (proceed to completeTask), else
// { ok:false, reason, attemptsLeft? }. 200 cleared ⇒ ok; 422 ⇒ mismatch (+attemptsLeft); 423 ⇒ locked;
// 400 bad_pin ⇒ bad_pin; anything else (401/403/409/network) ⇒ error.
function classifyVerifyResponse(status, body) {
  if (status === 200 && body && body.ok === true) return { ok: true };
  if (status === 422) return { ok: false, reason: 'mismatch', attemptsLeft: (body && typeof body.attempts_left === 'number' ? body.attempts_left : null) };
  if (status === 423) return { ok: false, reason: 'locked' };
  if (status === 400 && body && body.reason === 'bad_pin') return { ok: false, reason: 'bad_pin' };
  return { ok: false, reason: 'error' };
}

// «Te quedan N intentos» (vos), singular at 1; a null/unknown/negative count ⇒ a generic retry line.
function attemptsText(attemptsLeft) {
  if (typeof attemptsLeft !== 'number' || attemptsLeft < 0) return 'Código incorrecto. Intentá de nuevo.';
  if (attemptsLeft === 1) return 'Código incorrecto. Te queda 1 intento.';
  return `Código incorrecto. Te quedan ${attemptsLeft} intentos.`;
}

// The driver-facing message when the delivered-transition write is DENIED because the order is an ENFORCED PIN order
// with no clearance — the case a failed deliveryPinState read let fall through to the write (fail-open), which the
// rules then correctly deny. Showing this (instead of today's generic error) tells the driver to retry; the slide
// resets, the hook re-reads deliveryPinState — now 'open' — and opens the sheet (advisor 11-27).
const PIN_REQUIRED_MESSAGE = 'Este pedido necesita el código del cliente';

// Decide whether a DENIED completion was the PIN-enforcement rule. `denied` = the write was PERMISSION_DENIED;
// `pinGate` = classifyPinStateResponse of a FRESH deliveryPinState re-read after the denial. Returns the message to
// show (the slide then resets → retry → the hook re-reads 'open' and opens the sheet), or null to fall through to
// today's error handling (a dual-role / revocation denial is NOT a PIN denial).
function pinDenialMessage(denied, pinGate) {
  return (denied === true && pinGate && pinGate.action === 'sheet') ? PIN_REQUIRED_MESSAGE : null;
}

export { deliveryPinUrl, isValidPin, classifyPinStateResponse, classifyVerifyResponse, attemptsText, pinDenialMessage, PIN_REQUIRED_MESSAGE };
