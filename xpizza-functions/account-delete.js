'use strict';
// S-3 (PLAN-capp-C1-account-deletion-r3 §4, advisor 11-26): a member's deletion request never deletes an account that still has an
// order in progress. ONE discovery (blockingOrdersOf) serves the POST pre-check, the post-marker re-check and the sweep:
//   requestDeletion   POST: (a) blocking + no request yet → 409 order_in_progress, nothing written; (b) marker + cleanup obligation,
//                     re-check empty → the ONE deletion core → 200 deleted; (c) blocking after the marker → sessions revoked → 200
//                     requested (the sweep completes it). A discovery / read failure → 503 unavailable (fails closed).
//   deletionStatus    GET: deleted | requested | pending | active
//   sweepAccounts     the daily sweep: every requested account completes once nothing blocks; an inactive account with a blocking
//                     order is skipped, and a stale sweep claim found blocked is released (never a user request)
//   drainCleanupOwed  pruneResidual: a committed deletion whose phone_index / auth_links cleanup failed is finished
//   residuePass       pruneResidual: a late commit admitted before the marker (history, rewards, favorites) is removed / fenced
// The marker lives on user_profiles/{uid} (the node every login gate linearizes on), so login refuses a requested uid with no new code.
// Logs carry codes and counts only.
const { HEAL_TERMINAL_STATUSES } = require('./sweep-pending');
const { unresolvedMoney } = require('./alert-prune');
const F = require('./payments/sdk/flow');

const DAY_MS = 24 * 60 * 60 * 1000;
const RETAIN_MS = 30 * DAY_MS;   // = signup-endpoints REDACT_RETAIN_MS (account-delete.test pins the equality)
const UNAVAILABLE = Object.freeze({ status: 503, body: Object.freeze({ ok: false, reason: 'unavailable' }) });
const IN_PROGRESS = Object.freeze({ status: 409, body: Object.freeze({ ok: false, reason: 'order_in_progress' }) });

// Q4 (approved): an order blocks while it is not terminal AND (placed < 24 h ago OR its payment is unresolved); an unknown age blocks
async function paymentUnresolved(db, id, o) {
  if (o.status === 'pending_payment' || unresolvedMoney(o) || o.extra_payment_review != null) return true;
  return F.isSdkOrder(o) ? !(await require('./payments/sdk/replaces').resolvedOrder({ db }, id, o)) : false;
}
async function blockingOrdersOf(db, uid, now) {
  const all = (await db.ref('orders').orderByChild('customer_uid').equalTo(uid).once('value')).val() || {};
  const blocking = []; const stuck = [];
  for (const [id, o] of Object.entries(all)) {
    if (!o || typeof o !== 'object' || HEAL_TERMINAL_STATUSES.has(o.status)) continue;
    const c = Number(o.created_at);
    if (!(Number.isFinite(c) && now - c >= DAY_MS) || await paymentUnresolved(db, id, o)) blocking.push(id); else stuck.push(id);
  }
  return { blocking, stuck };
}

// the request marker, create-once: deletion_requested + deleting_at (an existing sweep claim keeps its instant)
async function markRequest(db, uid, now) {
  let out = 'absent';
  await db.ref(`user_profiles/${uid}`).transaction((cur) => {
    if (cur === null) { out = 'absent'; return null; }
    if (cur.deletion_requested != null) { out = 'exists'; return undefined; }
    out = 'created'; return { ...cur, deletion_requested: { at: now }, deleting_at: cur.deleting_at != null ? cur.deleting_at : now };
  });
  return out;
}
// ONE cleanup obligation, create-once: { at, phone_hash } — a repeat keeps the first; the core takes the phone hash from HERE
async function oweCleanup(db, uid, at, phoneHash) {
  const rec = typeof phoneHash === 'string' && phoneHash ? { at, phone_hash: phoneHash } : { at };
  const r = await db.ref(`deletion_cleanup_owed/${uid}`).transaction((cur) => (cur == null ? rec : undefined));
  return r.snapshot.val();
}
const sameOwed = (a, b) => !!a && !!b && a.at === b.at && (a.phone_hash || null) === (b.phone_hash || null) && Object.keys(a).length === Object.keys(b).length;
async function clearOwed(db, uid, owed) {
  await db.ref(`deletion_cleanup_owed/${uid}`).transaction((cur) => (cur === null ? null : (sameOwed(cur, owed) ? null : undefined)));
}
// the obligation's work: the phone_index CAS (a phone already reassigned is kept), the auth_links rows, then the exact-payload clear
async function finishCleanup(db, uid, owed) {
  if (owed.phone_hash) await db.ref(`phone_index/${owed.phone_hash}`).transaction((cur) => (cur === null ? null : (cur === uid ? null : undefined)));
  await require('./signup-core').removeLinks(db, uid);
  await clearOwed(db, uid, owed);
}

const tombstoned = async (db, uid) => (await require('./lib/rtdb-gate').afterGets(db.ref(`deleted_uids/${uid}`), (r) => r.once('value'))).exists();
async function deletionStatus(db, uid) {
  const [gone, priv, req, claim] = await Promise.all([
    tombstoned(db, uid),
    db.ref(`user_private/${uid}/deleted_at`).once('value').then((s) => s.exists()),
    db.ref(`user_profiles/${uid}/deletion_requested`).once('value').then((s) => s.exists()),
    db.ref(`user_profiles/${uid}/deleting_at`).once('value').then((s) => s.exists()),
  ]);
  return gone || priv ? 'deleted' : req ? 'requested' : claim ? 'pending' : 'active';
}

// an older non-terminal order whose payment is resolved does not block: ONE create-once alert for a person (counts only)
async function alertStuck(db, uid, count, now) {
  try {
    await db.ref(`dispatcher_alerts/account_delete_stuck_order_${uid}`).transaction((cur) => (cur == null ? { type: 'account_delete_stuck_order', uid, count, created_at: now } : undefined));
  } catch (e) { console.error('account_delete: stuck-order alert failed', e && e.code ? e.code : 'error'); }
}

// the deletion core, revocation and links are required directly (signup-endpoints requires this module lazily: no cycle at load)
async function requestDeletion(db, uid, now) {
  let disc; let requested; let phoneHash;
  try {
    [disc, requested, phoneHash] = await Promise.all([blockingOrdersOf(db, uid, now), db.ref(`user_profiles/${uid}/deletion_requested`).once('value').then((s) => s.exists()), db.ref(`user_profiles/${uid}/phone_hash`).once('value').then((s) => s.val())]);
  } catch (_) { return UNAVAILABLE; }
  if (disc.blocking.length && !requested) return IN_PROGRESS;   // (a) nothing written
  const owed = await oweAfterMarker(db, uid, now, phoneHash);
  let again;
  try { again = await blockingOrdersOf(db, uid, now); } catch (_) { again = null; }
  if (again && !again.blocking.length) {   // (b)
    if (again.stuck.length) await alertStuck(db, uid, again.stuck.length, now);
    await completeDeletion(db, uid, now, owed);
    return { status: 200, body: { ok: true, state: 'deleted' } };
  }
  // (c) an order slipped in (or the re-check could not read): signed out everywhere; the sweep completes it
  const SE = require('./signup-endpoints');
  await SE.revokeSessions(db, uid, now, SE.defaultRevoke, SE.REVOKE_DEADLINE_MS);
  return { status: 200, body: { ok: true, state: 'requested' } };
}
// the marker FIRST, then the obligation (an obligation never exists for an account with no marker and no tombstone)
async function oweAfterMarker(db, uid, now, phoneHash) {
  await markRequest(db, uid, now);
  return oweCleanup(db, uid, now, phoneHash);
}
// the ONE deletion core, its phone hash from the obligation; the cleanup after the commit never fails the request (the obligation stays)
async function completeDeletion(db, uid, now, owed) {
  await require('./signup-endpoints').deleteAccountCore(db, require('./account-lib'), { uid, phoneHash: null, now, owed });
}

// the daily sweep over the profiles it already read: requested accounts complete once nothing blocks (whatever their activity);
// inactivity candidates are checked BEFORE the sweep claims them; a stale sweep claim found blocked is released (compare on its value)
async function sweepAccounts(db, profiles, cutoff, now) {
  let removed = 0; let requestedDone = 0; let skipped = 0;
  for (const [uid, p] of Object.entries(profiles || {})) {
    if (!p || p.deletion_requested == null) continue;
    let d; try { d = await blockingOrdersOf(db, uid, now); } catch (_) { skipped++; continue; }
    if (d.blocking.length) { skipped++; continue; }
    if (d.stuck.length) await alertStuck(db, uid, d.stuck.length, now);
    const owed = await oweCleanup(db, uid, now, p.phone_hash);
    await completeDeletion(db, uid, now, owed); requestedDone++;
  }
  for (const c of require('./account-lib').pruneCandidates(profiles, cutoff)) {
    const p = profiles[c.uid];
    if (p && p.deletion_requested != null) continue;
    let d; try { d = await blockingOrdersOf(db, c.uid, now); } catch (_) { skipped++; continue; }
    if (d.blocking.length) {
      if (p && p.deleting_at != null) await releaseClaim(db, c.uid, p.deleting_at);
      skipped++; continue;
    }
    if (await require('./signup-endpoints').deleteAccountCore(db, require('./account-lib'), { uid: c.uid, phoneHash: c.phoneHash, now, sweepCutoff: cutoff })) removed++;
  }
  return { removed, requestedDone, skipped };
}
// a sweep claim (deleting_at, no request) is released only while it still holds THAT claim — a user request is never released
async function releaseClaim(db, uid, claimAt) {
  await db.ref(`user_profiles/${uid}`).transaction((cur) => {
    if (cur === null) return null;
    if (cur.deletion_requested != null || cur.deleting_at !== claimAt) return undefined;
    const { deleting_at: _gone, ...rest } = cur; return rest;
  });
}

// pruneResidual: every obligation of a COMMITTED deletion (tombstoned) is finished; an obligation of a live account is never touched
async function drainCleanupOwed(db) {
  const rows = (await db.ref('deletion_cleanup_owed').once('value')).val() || {};
  let done = 0;
  for (const [uid, owed] of Object.entries(rows)) {
    if (!(await tombstoned(db, uid))) continue;
    try { await finishCleanup(db, uid, owed); done++; } catch (e) { console.error('account_delete: cleanup drain failed', e && e.code ? e.code : 'error'); }
  }
  return done;
}
// pruneResidual: for accounts deleted within RETAIN_MS, a late commit admitted before the marker is removed (history, rewards) and
// the favorites node is FENCED again by its own parent transaction (anything but the fence → { _deleted: at }; never nulled)
async function residuePass(db, now) {
  const rows = (await db.ref('user_private').orderByChild('deleted_at').startAt(now - RETAIN_MS).once('value')).val() || {};
  let fixed = 0;
  for (const [uid, row] of Object.entries(rows)) {
    if (!row || typeof row.deleted_at !== 'number') continue;
    const at = row.deleted_at;
    if ((await db.ref(`user_orders/${uid}`).once('value')).exists()) { await db.ref(`user_orders/${uid}`).remove(); fixed++; }
    if ((await db.ref(`user_rewards/${uid}`).once('value')).exists()) { await db.ref(`user_rewards/${uid}`).remove(); fixed++; }
    let refenced = false;
    await db.ref(`user_favorites/${uid}`).transaction((cur) => {
      if (cur && typeof cur === 'object' && Object.keys(cur).length === 1 && cur._deleted != null) { refenced = false; return undefined; }
      refenced = cur != null; return { _deleted: at };
    });
    if (refenced) fixed++;
  }
  return fixed;
}

// C-1 (PLAN-capp-C1 r1 §4.8): rewards_held — the earn-program balances (LEAF reads only, never the ledgers), settled independently:
// true if any balance > 0, false if every read succeeded at 0 / absent, null on any read failure (never fails the caller)
async function rewardsHeld(db, uid) {
  const rids = Object.keys(require('./rewards-core').REWARDS_CONFIG);
  const r = await Promise.allSettled(rids.map((rid) => db.ref(`user_rewards/${uid}/${rid}/balance`).once('value').then((s) => s.val())));
  if (r.some((x) => x.status !== 'fulfilled')) return null;
  return r.some((x) => typeof x.value === 'number' && x.value > 0);
}

// THE deleteAccount HTTP handler (index.js mounts it; the capp client harness mounts the same one): deps = { getAuth, getDatabase, now? }
// POST → requestDeletion; GET → the status read (no-store). Auth as before: a verified customer ID token, the caller's own uid only.
function makeDeleteAccountHandler(deps) {
  return async function deleteAccount(req, res) {
    try {
      if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ ok: false });
      const idTok = req.get('x-firebase-id-token');
      if (!idTok) return res.status(401).json({ ok: false });
      let dec;
      try { dec = await deps.getAuth().verifyIdToken(idTok); } catch (_) { return res.status(401).json({ ok: false }); }
      if (!dec || dec.customer !== true || !dec.uid) return res.status(403).json({ ok: false });
      const db = deps.getDatabase(); const uid = dec.uid;   // only ever the CALLER's own account
      if (req.method === 'GET') { res.set('Cache-Control', 'no-store'); return res.status(200).json({ ok: true, state: await deletionStatus(db, uid) }); }
      const out = await requestDeletion(db, uid, deps.now ? deps.now() : Date.now());
      const code = out.body.state || out.body.reason;   // one of the fixed codes above (deleted / requested / order_in_progress / unavailable)
      console.log(`deleteAccount: ${code}`);   // a code only (no uid, never the response text: rule 20)
      return res.status(out.status).json(out.body);
    } catch (e) {
      console.error('deleteAccount', e && e.code ? e.code : 'error');
      return res.status(500).json({ ok: false });
    }
  };
}

module.exports = { makeDeleteAccountHandler, rewardsHeld, DAY_MS, RETAIN_MS, blockingOrdersOf, markRequest, oweCleanup, clearOwed, finishCleanup, deletionStatus, requestDeletion, sweepAccounts, releaseClaim, drainCleanupOwed, residuePass };
