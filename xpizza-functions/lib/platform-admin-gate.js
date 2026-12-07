'use strict';
// PAYOUTS S10 (PLAN-payouts-s10-FINAL §2.5) — THE ONE Sherpa-admin gate, MOVED here unchanged from delivery/pricing-admin-core.js (Envío,
// V-6 delivery-pin-admin.js and S10's disputes all use it). delivery/pricing-admin-core.js keeps a FORWARDING export: the SAME function
// object (cell GATE-SHARED: pricingAdminCore.admit === platformAdminGate.admit), so its callers are byte-for-byte unchanged.
// AUTH: a verified ID token (customer / handheld refused before any read) → platform_admins/{uid} === true (owner-granted by CLI; RTDB rules
// closed). A failed admin read is an outage (503), never a lower role.
const { verifiedContext } = require('../portal/ops-core');

const reply = (status, body) => ({ status, body });
const UNAVAILABLE = () => reply(503, { error: 'unavailable', retryable: true });

// auth → { uid } | { fail }
async function admit(deps, req) {
  const v = await verifiedContext({ verifyIdToken: deps.verifyIdToken }, req);
  if (v.fail) return { fail: v.fail };
  const uid = v.ctx.uid;
  if (!require('../access/membership').isPathUid(uid)) return { fail: reply(403, { error: 'not_authorized' }) };   // Codex C 11-23: the ONE path-safe uid rule — a '/'-bearing verified uid aliased platform_admins/<admin>
  let admin;
  try { admin = (await deps.db.ref(`platform_admins/${uid}`).once('value')).val(); } catch (_) { return { fail: UNAVAILABLE() }; }
  if (admin !== true) return { fail: reply(403, { error: 'not_authorized' }) };
  return { uid };
}

module.exports = { admit };
