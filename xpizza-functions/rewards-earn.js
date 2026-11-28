'use strict';

// Impure earn engine (Phase A) — Admin-SDK writes ONLY. Crash-safe + idempotent by construction:
// EVERY mutation is a SINGLE transaction on user_rewards/{uid}/{rid} keyed by a DETERMINISTIC ledger id
// (earn_${orderId} / welcome_${phoneHash}_${rid} / reverse_${orderId}). Inside the transaction: if that
// ledger key already exists → abort unchanged (idempotent); else apply balance + lifetime + the ledger
// entry TOGETHER (no partial-state window, and a crash-retry re-applies because the key isn't there yet).
// The ledger key is the sole authority — there is no separate order-node marker to lose or desync.
//
// Guards (codex R1):
//   • deleted_uids/{uid} tombstone → NEVER recreate a purged node (no zombie ledger after account deletion).
//   • reversal clamps balance to >= 0 and NEVER recreates an absent node; lifetime never decrements.
// All functions fail-open (log, never throw) — earn is additive, not money-path. Timestamps from `now`.
const { computeEarn, ledgerEntry, REWARDS_CONFIG } = require('./rewards-core');

async function isDeleted(db, uid) {
  return (await require('./lib/rtdb-gate').gatedGet(db.ref(`deleted_uids/${uid}`))).val() != null;   // user-initiated deletion tombstone
}

// Atomic CREDIT (positive delta: earn / welcome) on the per-brand node, idempotent on `ledgerId`.
// Applies balance + lifetime + ledger entry in ONE transaction. Returns { applied } — true only when THIS
// call landed the entry (a duplicate/idempotent retry returns false). Creates the node on first credit.
//
// TOCTOU close (codex R2): the caller's pre-guard reads deleted_uids BEFORE this tx, so a deletion can land
// in the gap and this tx would recreate a just-purged node. We RE-CHECK deleted_uids AFTER committing and
// compensate — null user_rewards/{uid} — if it's now tombstoned. Deletion writes the tombstone and the
// user_rewards/{uid} null ATOMICALLY (account-lib's single update map), so this read either sees the
// tombstone (→ we purge our zombie) or the deletion's own null removes the node. No residual window.
// `blockedBy` (earn only): the order's reverse_${orderId} key — a reversal that landed first (its 0-delta tombstone) blocks the credit in
// this SAME transaction (PLAN-5f-earn-tombstone: whichever of earn / reversal commits second sees the first).
async function creditNode(db, uid, rid, ledgerId, delta, entry, blockedBy = null) {
  const ref = db.ref(`user_rewards/${uid}/${rid}`);
  const tx = await ref.transaction((cur) => {
    cur = cur || {};
    if (cur.ledger && cur.ledger[ledgerId] !== undefined) return;                 // already applied → idempotent abort
    if (blockedBy && cur.ledger && cur.ledger[blockedBy] !== undefined) return;   // the order was already reversed → never credit it
    const next = { ...cur, balance: (Number(cur.balance) || 0) + delta, ledger: { ...(cur.ledger || {}), [ledgerId]: entry } };
    next.lifetime = (Number(cur.lifetime) || 0) + (delta > 0 ? delta : 0);         // lifetime = cumulative EARNED only
    return next;
  });
  if (tx.committed && await isDeleted(db, uid)) {                                  // a deletion raced in around our write
    await db.ref(`user_rewards/${uid}`).set(null);                                 // compensate: purge the recreated zombie node
    return { applied: false };
  }
  return { applied: !!tx.committed };
}

// Credit earn for a completed order. NO-OP for guest / zero-delta / a tombstoned (deleted) uid. At-most-once
// via the earn_${orderId} ledger key — which is ALSO the authoritative earned amount the reversal reads back.
async function creditEarnForOrder(db, { orderId, order, now }) {
  try {
    if (!order || !order.customer_uid) return { credited: false, delta: 0 };
    const uid = order.customer_uid;
    const rid = order.restaurant_id || 'x_pizza';
    // v2: NO redemption adjustment. Both brands are ADD-FREE — the free item never enters order.items (X. Pizza
    // punch counts Σqty of the PAID cart only) and is a 0-price line absent from subtotal_cents (La Musa points),
    // so computeEarn over the PAID order already earns the correct amount (design-gate refinement #7).
    const { delta: earnDelta } = computeEarn({ items: order.items, subtotalCents: Number(order.subtotal_cents), restaurantId: rid });
    if (!Number.isInteger(earnDelta) || earnDelta <= 0) return { credited: false, delta: 0 };
    if (await isDeleted(db, uid)) return { credited: false, delta: 0 };            // never recreate a purged node
    const { applied } = await creditNode(db, uid, rid, `earn_${orderId}`, earnDelta, ledgerEntry({ type: 'earn', delta: earnDelta, orderId, now }), `reverse_${orderId}`);
    return { credited: applied, delta: applied ? earnDelta : 0 };
  } catch (e) { console.error(`rewards earn: failed ${orderId}`, e && e.message); return { credited: false, delta: 0 }; }
}

// Welcome bonus — once per phone_hash per brand. The reward_welcome/{phoneHash}/{rid} tombstone (server-only,
// survives account deletion — account-lib does NOT delete it) is the cross-uid un-farmable gate; the
// welcome_${phoneHash}_${rid} ledger key makes the balance apply crash-safe within the uid.
async function creditWelcome(db, { uid, phoneHash, restaurantId, now }) {
  try {
    if (!uid || !phoneHash) return { credited: false };
    const cfg = REWARDS_CONFIG[restaurantId];
    if (!cfg || !(cfg.welcome > 0)) return { credited: false };
    if (await isDeleted(db, uid)) return { credited: false };                      // never recreate a purged node
    let claim;
    try { claim = await db.ref(`reward_welcome/${phoneHash}/${restaurantId}`).transaction((cur) => (cur ? undefined : now)); }
    catch (e) { console.warn(`rewards welcome: claim failed`, e && e.message); return { credited: false }; }
    if (!claim.committed) return { credited: false };                              // already welcomed on this brand (any uid)
    const { applied } = await creditNode(db, uid, restaurantId, `welcome_${phoneHash}_${restaurantId}`, cfg.welcome,
      ledgerEntry({ type: 'welcome', delta: cfg.welcome, now }));
    return { credited: applied };
  } catch (e) { console.error(`rewards welcome: failed`, e && e.message); return { credited: false }; }
}

// Reverse earn on refund/cancel. Idempotent (reverse_${orderId} ledger key). A clawback reclaims only UNCOMMITTED balance
// (balance − reserved), so it can never drop balance below the points already held by an in-flight redemption — maintaining the
// balance >= reserved invariant the B1 reservation layer depends on (Phase-B1 money-gate: a clawback of the earning order must not under-
// collateralize a live reserve → free discount + minted points). Lifetime is untouched (clawback ≠ un-earn).
// PLAN-5f-earn-tombstone (Codex #214 P2-6): the earned amount is read INSIDE the node transaction (never a pre-read), and an order that has
// NOT earned (yet) gets a 0-delta reverse_${orderId} TOMBSTONE, so a delayed / retried completion earn that commits later aborts on it
// (creditNode's blockedBy). Whichever of the two commits second sees the first. An absent node (a member who never earned) is created at 0
// for the tombstone — with creditNode's own deleted-uid rules (pre-check + post-commit purge), so a purged account is never recreated.
// Returns { reversed, ok }. `ok:false` ONLY on a real FAILURE (exception, or the transaction needed to land and didn't) → the caller journals
// a durable ledger-repair retry (cancel-order-core A). A tombstone or an already-reversed order is ok:true, reversed:false.
async function reverseEarnForOrder(db, { orderId, order, now }) {
  try {
    if (!order || !order.customer_uid) return { reversed: false, ok: true };
    const uid = order.customer_uid;
    const rid = order.restaurant_id || 'x_pizza';
    if (await isDeleted(db, uid)) {                                                // a deleted account: nothing to reverse, never recreate —
      await db.ref(`user_rewards/${uid}`).set(null);                               // and ALWAYS purge a residual node an earlier failed compensation
      return { reversed: false, ok: true };                                        // left (Codex #215); a failed purge throws → ok:false, the repair stays
    }
    const reverseId = `reverse_${orderId}`;
    const earnId = `earn_${orderId}`;
    let clawed = false;
    const tx = await db.ref(`user_rewards/${uid}/${rid}`).transaction((cur) => {
      clawed = false;
      if (cur && cur.ledger && cur.ledger[reverseId] !== undefined) return;       // already reversed / tombstoned → idempotent abort
      const earnEntry = cur && cur.ledger ? cur.ledger[earnId] : null;
      const earned = earnEntry ? Number(earnEntry.delta) : 0;
      if (!Number.isFinite(earned) || earned <= 0) {                               // not earned (yet) → the tombstone blocks a later earn
        const tomb = ledgerEntry({ type: 'clawback', delta: 0, orderId, now });
        return cur ? { ...cur, ledger: { ...(cur.ledger || {}), [reverseId]: tomb } } : { balance: 0, lifetime: 0, ledger: { [reverseId]: tomb } };
      }
      clawed = true;
      const oldBal = Number(cur.balance) || 0;
      const reserved = Number(cur.reserved) || 0;
      const reduction = Math.min(earned, Math.max(0, oldBal - reserved));          // reclaim ONLY uncommitted balance
      const balance = oldBal - reduction;                                          // ≥ reserved (and ≥ 0); never mints
      return { ...cur, balance, ledger: { ...(cur.ledger || {}), [reverseId]: ledgerEntry({ type: 'clawback', delta: -reduction, orderId, now }) } };   // delta = ACTUAL reduction → Σledger survives the clamp
    });
    if (tx.committed && await isDeleted(db, uid)) {                                // a deletion raced in around our write (as creditNode)
      await db.ref(`user_rewards/${uid}`).set(null);                               // compensate: purge a recreated zombie node
      return { reversed: false, ok: true };
    }
    const v = tx.snapshot.val();
    const present = !!(v && v.ledger && v.ledger[reverseId] !== undefined);        // the reverse entry / tombstone landed (by us now, or already there)
    return { reversed: !!(tx.committed && clawed && present), ok: present };
  } catch (e) { console.error(`rewards reverse: failed ${orderId}`, e && e.message); return { reversed: false, ok: false }; }
}

module.exports = { creditEarnForOrder, creditWelcome, reverseEarnForOrder };
