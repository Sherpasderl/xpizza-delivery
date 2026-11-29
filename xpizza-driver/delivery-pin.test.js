// run: `node delivery-pin.test.js` (no framework, repo idiom). PURE V-6 delivery-PIN client logic — the URL
// builder, the 4-digit validator, and the response classifiers that decide what each endpoint outcome means. The
// SDK transport (the Bearer fetch) and the sheet DOM are exercised by the emulator / browser at the slot; these
// pin the decisions. 5f contract (feat/capp-v6-pin-5f): deliveryPinState → not_required|bypassed|open|cleared|locked
// (+ attempts_left on open); verifyDeliveryPin → 200 cleared | 422 pin_mismatch(+attempts_left) | 423 locked.
import assert from 'node:assert/strict';
import { deliveryPinUrl, isValidPin, classifyPinStateResponse, classifyVerifyResponse, attemptsText, pinDenialMessage, PIN_REQUIRED_MESSAGE } from './delivery-pin.js';

let passed = 0;
function t(name, fn) { fn(); passed++; }

// ---- deliveryPinUrl: project from config, region pinned; never hard-coded ----
t('deliveryPinUrl builds the us-central1 cloudfunctions URL from the project id', () => {
  assert.equal(deliveryPinUrl('deliveryPinState', 'xpizza-delivery'), 'https://us-central1-xpizza-delivery.cloudfunctions.net/deliveryPinState');
  assert.equal(deliveryPinUrl('verifyDeliveryPin', 'xpizza-delivery'), 'https://us-central1-xpizza-delivery.cloudfunctions.net/verifyDeliveryPin');
});

// ---- isValidPin: exactly 4 digits ----
t('isValidPin: exactly four ASCII digits', () => {
  assert.equal(isValidPin('0482'), true);
  for (const v of ['048', '04825', '04a2', '', '  04', '12.4', 482, null, undefined]) assert.equal(isValidPin(v), false);
});

// ---- classifyPinStateResponse: open ⇒ sheet; not_required/bypassed/cleared ⇒ proceed; read-fail ⇒ proceed ----
t('state open ⇒ show the sheet with attemptsLeft', () => {
  assert.deepEqual(classifyPinStateResponse(200, { ok: true, state: 'open', attempts_left: 5 }), { action: 'sheet', state: 'open', attemptsLeft: 5 });
  assert.deepEqual(classifyPinStateResponse(200, { ok: true, state: 'open' }), { action: 'sheet', state: 'open', attemptsLeft: null });
});
t('state locked ⇒ show the sheet (locked)', () => {
  assert.deepEqual(classifyPinStateResponse(200, { ok: true, state: 'locked' }), { action: 'sheet', state: 'locked' });
});
t('not_required / bypassed / cleared ⇒ proceed (today\'s hand-off, no sheet)', () => {
  for (const s of ['not_required', 'bypassed', 'cleared']) assert.deepEqual(classifyPinStateResponse(200, { ok: true, state: s }), { action: 'proceed' });
});
t('a failed / unauthorized / unknown state read ⇒ proceed (rules remain the authority; fail-open is safe)', () => {
  assert.deepEqual(classifyPinStateResponse(0, null), { action: 'proceed' });            // network
  assert.deepEqual(classifyPinStateResponse(403, { ok: false, reason: 'not_task_owner' }), { action: 'proceed' });
  assert.deepEqual(classifyPinStateResponse(200, { ok: true, state: 'wat' }), { action: 'proceed' });
});

// ---- classifyVerifyResponse: 200 ⇒ ok; 422 ⇒ mismatch+N; 423 ⇒ locked; else ⇒ error ----
t('verify 200 cleared ⇒ ok (proceed to completeTask)', () => {
  assert.deepEqual(classifyVerifyResponse(200, { ok: true, state: 'cleared' }), { ok: true });
});
t('verify 422 ⇒ mismatch with attemptsLeft', () => {
  assert.deepEqual(classifyVerifyResponse(422, { ok: false, reason: 'pin_mismatch', attempts_left: 3 }), { ok: false, reason: 'mismatch', attemptsLeft: 3 });
  assert.deepEqual(classifyVerifyResponse(422, { ok: false, reason: 'pin_mismatch' }), { ok: false, reason: 'mismatch', attemptsLeft: null });
});
t('verify 423 ⇒ locked', () => {
  assert.deepEqual(classifyVerifyResponse(423, { ok: false, reason: 'locked' }), { ok: false, reason: 'locked' });
});
t('verify 400 bad_pin ⇒ bad_pin; other statuses ⇒ error', () => {
  assert.deepEqual(classifyVerifyResponse(400, { ok: false, reason: 'bad_pin' }), { ok: false, reason: 'bad_pin' });
  for (const s of [401, 403, 409, 500, 0]) assert.equal(classifyVerifyResponse(s, null).reason, 'error');
});

// ---- attemptsText: «Te quedan N intentos» (vos), singular at 1 ----
t('attemptsText: plural / singular / unknown', () => {
  assert.equal(attemptsText(3), 'Código incorrecto. Te quedan 3 intentos.');
  assert.equal(attemptsText(1), 'Código incorrecto. Te queda 1 intento.');
  assert.equal(attemptsText(null), 'Código incorrecto. Intentá de nuevo.');
  assert.equal(attemptsText(-1), 'Código incorrecto. Intentá de nuevo.');
});

// ---- pinDenialMessage: a denied completion on an ENFORCED PIN order ⇒ the PIN message (fail-open read → rule denial) ----
t('denied completion + a fresh state that needs a PIN ⇒ the PIN-required message (slide retry re-opens the sheet)', () => {
  assert.equal(pinDenialMessage(true, { action: 'sheet', state: 'open' }), PIN_REQUIRED_MESSAGE);
  assert.equal(pinDenialMessage(true, { action: 'sheet', state: 'locked' }), PIN_REQUIRED_MESSAGE);
});
t('denied completion but NOT a PIN order (proceed state), or not denied, or no gate ⇒ null (today\'s error handling)', () => {
  assert.equal(pinDenialMessage(true, { action: 'proceed' }), null);   // a dual-role / revocation denial
  assert.equal(pinDenialMessage(false, { action: 'sheet' }), null);    // not a denial at all
  assert.equal(pinDenialMessage(true, null), null);                    // re-read unavailable
});

console.log(`✓ delivery-pin: ${passed} tests passed`);
