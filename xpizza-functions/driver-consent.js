'use strict';
// V-7 (PLAN-capp-v6-gaps-r4; advisor 11-27, owner: sharing the phone is REQUIRED to drive) — the shift-start consent gate, called ONLY by
// startDriverShift (every other driver callable is unaffected). Behind platform_config/drivers/contact_consent_required: OFF until every
// active driver runs the consent-capable app (rule 27: an older app cannot accept). The flag unreadable ⇒ today's start (a shift is never
// blocked on our own read); with the flag ON, the consent unreadable ⇒ unavailable (retryable), never a silent start.
async function assertContactConsent(db, uid, HttpsError) {
  let required = false;
  try { required = (await db.ref('platform_config/drivers/contact_consent_required').once('value')).val() === true; } catch (_) { required = false; }
  if (!required) return;
  let consent;
  try { consent = (await db.ref(`drivers/${uid}/contact_consent`).once('value')).val(); } catch (_) { throw new HttpsError('unavailable', 'Intentá de nuevo en un momento.'); }
  if (consent !== true) throw new HttpsError('failed-precondition', 'Aceptá compartir tu teléfono con el cliente para empezar tu turno.', { code: 'contact_consent_required' });
}
module.exports = { assertContactConsent };
