'use strict';
// PLAN-3a-capp-member-reads r4 §R2.1 (security, Codex r1 #2) — THE member predicate of the capp's member reads (getMyOrders,
// getMyFavorites, setFavorite, getMyLastTip): the same owner predicate the RTDB rules give a member's own nodes.
//   memberUidOf(db, idToken, verifyIdToken) → { uid } | { status: 401, reason: 'unauthenticated' } | { status: 403, reason: 'deleted' }
//   401: no / bad token; not a customer token; a HANDHELD token (the rules' auth.token.handheld !== true); no uid.
//   403: ANY of the three account tombstones — deleted_uids/{uid} (deletion), user_private/{uid}/deleted_at (deletion), and
//        user_profiles/{uid}/deleting_at (the inactivity sweep's claim, set before its deletion) — read in parallel.
// The two steps are exported too, so a caller that rate-limits by the VERIFIED uid between them (getMyOrders) keeps its order.
// The token arrives in a HEADER only (x-firebase-id-token); the caller passes it in, never from a URL or a body (rule 20).

const UNAUTH = Object.freeze({ status: 401, reason: 'unauthenticated' });
const DELETED = Object.freeze({ status: 403, reason: 'deleted' });

// step 1 — the verified customer uid (never a handheld), or null
async function verifiedMemberUid(idToken, verifyIdToken) {
  if (typeof idToken !== 'string' || !idToken) return null;
  let dec;
  try { dec = await verifyIdToken(idToken); } catch (_) { return null; }
  if (!dec || dec.customer !== true || dec.handheld === true || typeof dec.uid !== 'string' || !dec.uid) return null;
  return dec.uid;
}

// step 2 — any of the three account tombstones present
async function isMemberTombstoned(db, uid) {
  const [gone, priv, claim] = await Promise.all([
    require('./lib/rtdb-gate').afterGets(db.ref(`deleted_uids/${uid}`), (r) => r.once('value')),
    db.ref(`user_private/${uid}/deleted_at`).once('value'),
    db.ref(`user_profiles/${uid}/deleting_at`).once('value'),
  ]);
  return gone.exists() || priv.exists() || claim.exists();
}

async function memberUidOf(db, idToken, verifyIdToken) {
  const uid = await verifiedMemberUid(idToken, verifyIdToken);
  if (!uid) return { ...UNAUTH };
  if (await isMemberTombstoned(db, uid)) return { ...DELETED };
  return { uid };
}

// 5f 12-22 (Codex #1045 P2, rule 6b; advisor ruling B): an UNKNOWN tombstone read is never a guest. A failed read THROWS an error whose
// code is TOMB_UNKNOWN; every order-identity caller (createOrder, quoteRedemption, quoteDeliveryFor, chargeUidOf, the card charge via
// cappEligibleUid) maps it to its own retryable answer before any write, hold or charge. A bad / foreign / non-customer token stays a guest.
const TOMB_UNKNOWN = 'TOMB_UNKNOWN';
const tombUnknown = () => Object.assign(new Error('tombstone read failed'), { code: TOMB_UNKNOWN });
const isTombUnknown = (e) => !!e && e.code === TOMB_UNKNOWN;
// THE retryable answer of an HTTP identity caller (createOrder, the card charge, quoteRedemption): 503 unavailable + retryable +
// Retry-After 2, before any write, hold or charge — the generic retryable code the capp and the forms already treat as «try again»
// (capp-api definitive() ⇒ the same id, never guest_cash_not_allowed). `shape`: the endpoint's own envelope ({ ok: false } on the quote).
// The log line names the endpoint only (rule 20: never a uid).
// The card charge's identity deadline, ONE place, keyed on the RESOLVED entry mode (owner 12-22: «members… seamless, no friction»):
// app — the identity read waits up to APP_IDENTITY_DEADLINE_MS (a cold instance's first RTDB connection + the Google cert fetch fit; a
//       warm read is tens of ms; the function's 30 s budget keeps the rest of the charge), and only a true timeout is UNKNOWN ⇒ the
//       503 retryable answer — never a guest (a member with no ticket was refused guest_ticket_invalid ⇒ a forced re-sign-in);
// forms (direct) — 1.5 s then a guest, EXACTLY as before (owner 12-22: unchanged; the earn stays recoverable through the profile-claim retro-credit).
const APP_IDENTITY_DEADLINE_MS = 8000;
const FORMS_IDENTITY_DEADLINE_MS = 1500;
function identityDeadline(mode, { setTimer = null } = {}) {   // setTimer: tests only; production calls setTimeout itself (census timerReview)
  const app = mode === 'app';
  const ms = app ? APP_IDENTITY_DEADLINE_MS : FORMS_IDENTITY_DEADLINE_MS;
  return new Promise((resolve, reject) => { const fire = () => (app ? reject(tombUnknown()) : resolve(null)); if (setTimer) setTimer(fire, ms); else setTimeout(fire, ms); });
}
function answerTombUnknown(res, endpoint, shape = {}) {
  console.warn(`${endpoint}: 503 unavailable (identity read failed or timed out)`);
  res.set('Retry-After', '2');
  return res.status(503).json({ ...shape, error: 'unavailable', retryable: true });
}
// THE deleted_uids read of the order identity paths and of the redemption reserve (rewards-reserve isDeleted): gated (lib/rtdb-gate —
// cappMemberUid's gated listener runs on this path in the same instance, SDK #10653) → its snapshot (exists() ⇔ deleted); a failed read
// throws TOMB_UNKNOWN.
async function readTomb(db, uid) {
  let snap;
  try { snap = await require('./lib/rtdb-gate').gatedGet(db.ref(`deleted_uids/${uid}`)); } catch (_) { throw tombUnknown(); }
  return snap;
}

// S-3 (PLAN-capp-C1-account-deletion r3 §4.6): at the capp identity resolvers ONLY (deployment 'orders-app'), a requested, claimed or
// deleted account resolves to NO member (null) — the existing capp guest gate then refuses it / prices it as a guest. A failed read
// THROWS TOMB_UNKNOWN (5f 12-22: was null ⇒ a live member refused as a guest). Every other caller gets `uid` back with ZERO reads (forms
// byte-identical).
async function cappMemberUid(db, mode, uid) {   // mode: the request's RESOLVED entry mode (entry-mode.js) — a client header is never the authority
  if (!uid || mode !== 'app') return uid;
  try { return (await isMemberTombstoned(db, uid)) ? null : uid; } catch (_) { throw tombUnknown(); }
}

// S-1 (PLAN-capp-S1-admission r4 §2.2, #664-7 / #666-2): THE identity-eligibility step, extracted LINE FOR LINE from the hosted card
// handler (the index.js online-charge placement) so the SDK status read resolves a caller exactly as placement does: a decoded token that is a
// customer → the deleted_uids read (ONLY after the customer guard) → attributionUid → cappMemberUid (app mode: the three tombstones,
// fail-closed; OUTSIDE app mode the attributed uid passes through unchanged, the forms / hosted contract). Each CALLER keeps its own
// deadline and its try / catch ⇒ null.
async function cappEligibleUid(db, mode, decoded) {
  if (!(decoded && decoded.customer === true && decoded.uid)) return null;
  const tomb = await readTomb(db, decoded.uid);   // 5f 12-22: an unknown read throws TOMB_UNKNOWN (the caller's retryable answer)
  return cappMemberUid(db, mode, require('./create-order-build').attributionUid(decoded, tomb.exists()));
}

module.exports = { memberUidOf, verifiedMemberUid, isMemberTombstoned, cappMemberUid, cappEligibleUid, readTomb, isTombUnknown, answerTombUnknown, identityDeadline, APP_IDENTITY_DEADLINE_MS, FORMS_IDENTITY_DEADLINE_MS, TOMB_UNKNOWN };
