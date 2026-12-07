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

// S-3 (PLAN-capp-C1-account-deletion r3 §4.6): at the capp identity resolvers ONLY (deployment 'orders-app'), a requested, claimed or
// deleted account resolves to NO member (null) — the existing capp guest gate then refuses it / prices it as a guest. A failed read
// fails CLOSED (null). Every other caller gets `uid` back with ZERO reads (forms byte-identical).
async function cappMemberUid(db, mode, uid) {   // mode: the request's RESOLVED entry mode (entry-mode.js) — a client header is never the authority
  if (!uid || mode !== 'app') return uid;
  try { return (await isMemberTombstoned(db, uid)) ? null : uid; } catch (_) { return null; }
}

// S-1 (PLAN-capp-S1-admission r4 §2.2, #664-7 / #666-2): THE identity-eligibility step, extracted LINE FOR LINE from the hosted card
// handler (the index.js online-charge placement) so the SDK status read resolves a caller exactly as placement does: a decoded token that is a
// customer → the deleted_uids read (ONLY after the customer guard) → attributionUid → cappMemberUid (app mode: the three tombstones,
// fail-closed; OUTSIDE app mode the attributed uid passes through unchanged, the forms / hosted contract). Each CALLER keeps its own
// deadline and its try / catch ⇒ null.
async function cappEligibleUid(db, mode, decoded) {
  if (!(decoded && decoded.customer === true && decoded.uid)) return null;
  const tomb = await require('./lib/rtdb-gate').gatedGet(db.ref('deleted_uids/' + decoded.uid));
  return cappMemberUid(db, mode, require('./create-order-build').attributionUid(decoded, tomb.exists()));
}

module.exports = { memberUidOf, verifiedMemberUid, isMemberTombstoned, cappMemberUid, cappEligibleUid };
