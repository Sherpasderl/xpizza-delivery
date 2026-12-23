/**
 * X Pizza — Hosted-payment attempt acquisition (Stage H2).
 *
 * Pure, db-injected create-claim state machine for the Hosted Payment flow, mirroring
 * acquireOnlineAttempt (pixelpay-charge.js) but for the hosted lifecycle. See
 * HOSTED-PAYMENT-PLAN.md invariants I7 (single create-claim, deterministic+pre-persisted
 * hosted_order_id), I10 (exactly one live payable checkout per order), I3 (binding).
 *
 * The defining rule (plan §Authority model): a hosted checkout is PAYABLE until
 * `hosted_expires_at`, so we keep exactly ONE live checkout per order and never hand out a
 * second payable URL while one is live. `paid` → already_paid (never a new checkout).
 */
const crypto = require('crypto');
const { genAttemptId, orderFingerprint, centsToLempiras } = require('./pixelpay-charge');
const { paymentBindingConflict, conflictOutcome, once, formatOf, FORMAT_CANONICAL, installFingerprint } = require('./catalog/canonical-binding');   // 1D D4-b §A.3
const { tipBindingConflict } = require('./tip');   // S2-srv-tip §3.2: the direct stored-tip compare, BEFORE the binding check at every site
const TV = require('./catalog/text-version');   // r1b: malformedBindingOf's text-version marker check

// Hosted checkout validity window (the `expired_at` we send PixelPay). After this, the
// old checkout is no longer payable → a fresh attempt may be created.
const HOSTED_TTL_MS = 45 * 60 * 1000;
const ROTATE_GRACE_MS = 15 * 60 * 1000;   // pending-sweep B3: PixelPay retries the paid callback 3×/15 min after expiry (the sweep's GRACE_MS)
const parkedForPerson = (o) => !!o && (o.status === 'cancelled' || ['manual_reconciliation', 'manual_review', 'abandoned', 'refunded', 'refund_pending'].includes(o.payment_status) || (typeof o.payment_status === 'string' && o.payment_status.startsWith('resolving_')));   // Codex #198 P2-2 + #203 P1-1: a person is deciding, or the order is closed (a sweep discard, a cancel, a refund) — no fresh checkout, checked inside the CAS and before any claim

function genPollToken() {
  return crypto.randomBytes(12).toString('base64url'); // public token for the _complete status poll
}

// Outcomes:
//   { outcome:'claimed', attempt_id, hosted_order_id, poll_token, expires_at }
//        → we own a FRESH attempt, written as hosted_state:'creating' with the deterministic
//          hosted_order_id ALREADY persisted (I7/R2-1). Caller now calls hosted/other, then
//          marks the attempt 'created' with the checkout URL (or 'failed-create' on error).
//   { outcome:'reuse', attempt_id, checkout_url, poll_token }  → a live (un-expired) checkout
//        exists; return its URL (double-submit; I10).
//   { outcome:'in_progress', attempt_id }   → a create is in flight (hosted_state:'creating').
//   { outcome:'already_paid' }               → payment_status confirmed / attempt paid.
//   { outcome:'conflict' }                   → order_id reused for a different cart (fingerprint).
//   { outcome:'closed', reason }             → cancelled / voided / refund / manual_reconciliation
//        → order is closed/ambiguous; no new checkout (avoids double-charge / reopening).
//   { outcome:'item_unavailable', blocked }  → the cart holds a server-"86'd" item AND this call would
//        mint a FRESH/rotated payable checkout URL → ABORT BEFORE the CAS (writes NOTHING). See
//        KDS_2B_PLAN.md §6–8: the authoritative intake gate. A GENUINE reuse of an already-live URL and
//        every stable-terminal outcome (already_paid/closed/conflict/in_progress) return FIRST, above the
//        cartBlocked check — so a paid/closed/live-checkout order is NEVER re-rejected. `cartBlocked` is the
//        caller's checkItemAvailability().blocked labels (fail-open: [] ⇒ the CAS proceeds unchanged).
//   { outcome:'error' }                      → could not converge.
/* 1D D4-b (§A.3): `canonicalFp` — an optional LAZY thunk → { ok, fp } — is consulted ONLY when the order record a
   site is looking at is tagged canonical. Each existing site keeps its kind: the pre-read and the post-txn check
   stay ADVISORY, the transaction stays the authoritative CAS and re-checks the (format, fingerprint) PAIR on the
   record it holds. No new read, write, transaction or reordering on any path; nothing here writes a tag. */
/* P-SELFUPDATE §5 (2): `refuseFresh` — true ONLY for a request BELOW the client compatibility floor that was admitted as a
   live-checkout reuse. At the authoritative fresh-issuance decision (the same point the 86 gate uses, below every terminal
   and genuine-reuse return), such a request is refused with a NON-426 typed conflict before the CAS — it writes nothing.
   Default false → every existing caller and path is unchanged. */
/* D4-c4 §3/§0.2: `controlRefuseFresh` — true ONLY when the pause pre-gate admitted this request while the restaurant is
   PAUSED or its pause state is UNKNOWN (a non-fresh classification: reuse / in_progress / a terminal answer). If the state
   drifted and THIS call would now mint a fresh / rotated payable URL (create / install / recover / rotate), it is refused
   at the same authoritative point, FIRST, before the CAS — the EXISTING conflict shape, reason 'order_control' (the
   caller's conflict cleanup releases only a hold it owns, and answers with the kind its pre-gate recorded). Default
   false → every existing caller and path is unchanged. */
/* PLAN-A A8a step 1: `textBinding` = { a8Fp, fresh } (default null → every existing caller and path unchanged). `a8Fp` is a
   lazy thunk for the untruncated-text candidate, compared ONLY against a record marked 'a8'; `fresh` is the text version of
   THIS request's fresh binding ('legacy' | 'a8'): 'a8' only when a retained 'a8' reservation selected it, and then the
   create CAS writes the a8 fingerprint (pendingOrderRecord already carries the a8 text + marker). */
/* PLAN-guest-checkout-server S2 (Codex r1 P1-2): a capp GUEST's pending record carries `guest_verified` (forms / members never
   do ⇒ every existing path is unchanged). An EXISTING order under the id must carry the SAME verified phone, or this call is a
   foreign phone: it is refused at the pre-read AND inside the CAS (a no-op), so it can never install / recover / rotate another
   guest's attempt — the caller answers guest_ticket_invalid, nothing written. */
const guestForeign = (order, pending) => !!(pending && pending.guest_verified)
  && !(order && order.guest_verified && order.guest_verified.phone_hash === pending.guest_verified.phone_hash);
/* PLAN-3a-order-owner r1 (Codex #172 P1-b): the handler's ONE ownership predicate, on EVERY order record this acquire observes — the
   pre-read, inside the CAS, the authoritative record after it — so the probe→acquire race (B's probe saw no order; A created it) never
   hands a different verified member A's checkout_url / poll_token, nor installs / recovers / rotates A's attempt. The request's verified
   uid is the pending record's customer_uid (absent ⇒ unverifiable ⇒ every existing path unchanged). Answered as the handler's constant 409. */
const OWN = require('./order-owner');
const memberForeign = (order, pending) => OWN.ownerOf(order, pending && pending.customer_uid) === 'non_owner';
// D4 §A3 (PLAN-sdk-d4-r11): the deferred refusals of a FRESH issuance, in today's order — extracted VERBATIM from acquireHostedAttempt
// so the hosted acquire and the SDK finish (B4) answer the same flags the same way. Returns the outcome or null.
function freshIssueRefusal({ controlRefuseFresh = false, menuRefuseFresh = false, choiceRefuseFresh = false, extrasRefuseFresh = null, cartBlocked = [], refuseFresh = false, payerRefuseFresh = false } = {}) {
  if (controlRefuseFresh === true) return { outcome: 'conflict', reason: 'order_control' };   // D4-c4 §0.2: paused / unknown → no fresh URL
  if (menuRefuseFresh === true) return { outcome: 'conflict', reason: 'menu_updating' };   // 1D add-product A §0b.1: a key the gate cannot classify → no fresh URL
  if (choiceRefuseFresh === true) return { outcome: 'conflict', reason: 'choice_required' };   // 1D add-product B: a bare launcher → no fresh URL
  // per-product extras (PLAN rev 2.1 §5): a denied extra / unavailable eligibility under enforce (or an unknown mode) → no
  // fresh URL, at THIS authoritative point (create / install / recover / rotate); bound reuse returned above, never re-judged
  if (extrasRefuseFresh === 'extra_not_allowed' || extrasRefuseFresh === 'eligibility_unavailable') return { outcome: 'conflict', reason: extrasRefuseFresh };
  if (Array.isArray(cartBlocked) && cartBlocked.length > 0) {
    return { outcome: 'item_unavailable', blocked: cartBlocked };
  }
  // P-SELFUPDATE §5 (2): a below-floor request reaching ANY fresh issuance (create / install / recover / rotate) — a race
  // after it was admitted as a reuse — is refused here, before the CAS. NOT a 426: it is not safe-to-reload proof.
  if (refuseFresh === true) return { outcome: 'conflict', reason: 'client_update_race' };
  // S2 P-C (§4.1): no payer email for a FRESH checkout (the pre-reserve check passed on a reuse that raced to fresh, or the
  // classify failed) → refused here, BEFORE the CAS: no attempt is created or retired; the caller releases only its own hold.
  if (payerRefuseFresh === true) return { outcome: 'conflict', reason: 'payer_email_unconfigured' };
  return null;
}

// PLAN-createonce r2.1 (owner 12-23 «quick fix now, full later»): a card attempt is only ever put on an ONLINE order. createOrder's
// unconditional cash write can land on the same id (before the pre-read, or between it and the CAS); installing / recovering a
// pointer there would capture a card on a cash order that confirm then cannot materialize and H0 does not flag. A cash-side order always
// carries its method as a string (createOrder: 'cash' / 'card_delivery', or '' for an unknown one); a record with NO method is never
// refused (advisor 12-23: a pending card order is never refused on recovery). 'method' is in order-exists.js ORDER_EXISTS_REASONS ⇒
// the charge handler answers 409 order_exists. Pure.
function methodRefusal(order) { return order && order.payment_method != null && order.payment_method !== 'online' ? { outcome: 'conflict', reason: 'method' } : null; }
async function acquireHostedAttempt(db, orderId, pendingOrderRecord, fingerprint, now, cartBlocked = [], genId = genAttemptId, genTok = genPollToken, canonicalFp = null, refuseFresh = false, controlRefuseFresh = false, menuRefuseFresh = false, choiceRefuseFresh = false, extrasRefuseFresh = null, textBinding = null, incomingTip = 0, payerRefuseFresh = false, reuseGuard = null, ledgerSnap = null, clock = Date.now) {
  const canon = once(canonicalFp);
  const a8 = once(textBinding && textBinding.a8Fp);
  const freshFp = (textBinding && textBinding.fresh === 'a8') ? a8() : fingerprint;
  const orderRef = db.ref(`orders/${orderId}`);

  for (let i = 0; i < 6; i++) {
    const order = (await require('./lib/rtdb-gate').afterGets(orderRef, (r) => r.once('value'))).val();

    // Order-level terminal reads.
    if (order && memberForeign(order, pendingOrderRecord)) return { outcome: 'conflict', reason: OWN.NON_OWNER_REASON };   // r1: before ANY answer about it
    if (order) { if (require('./payments/sdk/flow').isSdkOrder(order)) return { outcome: 'closed', reason: 'sdk_flow' };
      if (guestForeign(order, pendingOrderRecord)) return { outcome: 'conflict', reason: 'guest_phone' };   // S2: before ANY answer about it
      if (order.payment_status === 'confirmed') return { outcome: 'already_paid' };
      { const t = tipBindingConflict(order, incomingTip); if (t) return conflictOutcome(t); }   // S2: a changed tip → 'tip' (precedes the fingerprint, which also binds it)
      { const d = paymentBindingConflict(order, fingerprint, canon, a8); if (d) return conflictOutcome(d); }   // advisory
      if (['refunded', 'refund_pending'].includes(order.payment_status) || order.status === 'cancelled') {
        return { outcome: 'closed', reason: order.payment_status || order.status };
      }
      { const m = methodRefusal(order); if (m) return m; }   // r2.1 (a): a non-online order — before any decide, attempt read or CAS
    }

    // Decide intent from the pre-read.
    const candidate = genId();
    let decided;
    if (!order) {
      decided = { kind: 'create', newAaid: candidate };
    } else if (!order.active_attempt_id) {
      decided = { kind: 'install', newAaid: candidate };               // order exists, no lock (recovery)
    } else {
      const att = (await require('./lib/rtdb-gate').afterGets(db.ref(`payment_attempts/${order.active_attempt_id}`), (r) => r.once('value'))).val();
      if (!att) {
        decided = { kind: 'recover', reuseAaid: order.active_attempt_id }; // pointer set, record missing
      } else {
        const st = att.hosted_state;
        if (st === 'paid') return { outcome: 'already_paid' };
        if (st === 'creating') return { outcome: 'in_progress', attempt_id: order.active_attempt_id };
        if (st === 'created') {
          if (Number(att.hosted_expires_at) > now && att.hosted_checkout_url) {
            // I10: one live payable checkout → reuse it.
            const rf = reuseGuard ? await reuseGuard({ restaurant_id: order.restaurant_id, order_type: order.order_type, delivery_snapshot: order.delivery_snapshot, hub_lat: order.hub_lat, hub_lng: order.hub_lng, lat: order.lat, lng: order.lng }) : null; if (rf) return { outcome: 'delivery_refused', refusal: rf }; return { outcome: 'reuse', attempt_id: order.active_attempt_id, checkout_url: att.hosted_checkout_url, poll_token: att.poll_token };   // envío limit r5 §2.3(c): a reuse is a resume — the guard judges the stored order first
          }
          // expired 'created' (TTL passed, never paid) → old checkout is dead → fresh attempt — but only past PixelPay's 15-min
          // callback-retry grace (pending-sweep B3, owner Q-B3): inside it a paid callback may still land, so the caller hears in_progress
          const exp = Number(att.hosted_expires_at) || 0;
          if ((exp && exp <= now && now <= exp + ROTATE_GRACE_MS) || (!exp && att.hosted_checkout_url)) return { outcome: 'in_progress', attempt_id: order.active_attempt_id };   // Codex #192 P2-3: an ISSUED checkout with no known expiry is never rotated (B2's L3 exit parks it for a person after the window)
          decided = { kind: 'rotate', newAaid: candidate, fromAaid: order.active_attempt_id, issued: att.hosted_checkout_url ? { hosted_order_id: att.hosted_order_id || `${orderId}-${order.active_attempt_id}` } : null };   // issued = a URL was handed out
        } else if (['cancel_pending', 'cancelled', 'voided', 'refund_pending', 'manual_reconciliation'].includes(st)) {
          return { outcome: 'closed', reason: st };                     // closed/ambiguous → no new checkout
        } else {
          // non-money terminal (expired / failed_create / abandoned) → fresh attempt allowed.
          decided = { kind: 'rotate', newAaid: candidate, fromAaid: order.active_attempt_id };
        }
      }
    }

    // KDS 2b · Slice-4 AUTHORITATIVE intake gate (closes the classify↔acquire TOCTOU, KDS_2B_PLAN.md §6–8).
    // Every stable-terminal and genuine-reuse outcome has already returned ABOVE, so reaching here means
    // `decided.kind` ∈ {create, install, recover, rotate} — i.e. THIS iteration is about to mint a fresh /
    // rotated payable checkout URL. If the caller found the cart holds a server-"86'd" item, ABORT NOW —
    // BEFORE the CAS transaction — so a blocked cart writes NOTHING (no orders/{id}, no payment_attempts,
    // no charge) and can NEVER be handed a payable URL, regardless of what the read-only classify predicted.
    // Fail-open: cartBlocked === [] (the default, and every checkItemAvailability read-error) ⇒ CAS proceeds.
    { const r = freshIssueRefusal({ controlRefuseFresh, menuRefuseFresh, choiceRefuseFresh, extrasRefuseFresh, cartBlocked, refuseFresh, payerRefuseFresh }); if (r) return r; }   // D4 §A3: the ONE deferred-refusal block (the SDK finish calls it too)

    // CAS on orders/{id} (the lock). Admin SDK calls the fn with null on its first uncached
    // invocation; for non-create paths fall back to the pre-read `order` (return a value, never
    // undefined, so the SDK re-checks against the real server value rather than aborting).
    const tx = await orderRef.transaction((cur) => {
      if (decided.kind === 'create') {
        if (cur !== null) return;                                       // exists → abort, re-decide
        if (!freshFp) return;                                           // A8a: an 'a8' fresh binding with no candidate → never a mixed record
        // ONE CLOCK (payouts, advisor 12-08/12-09; NOTE-payouts-hosted-created-at-two-clocks; Codex #774 P2-2): a CONCRETE created_at sampled
        // HERE, inside the create updater — never the server sentinel (the SDK sends the raw node, the server would stamp ITS arrival time, but
        // hands back the LOCAL estimate, which withCommittedCreatedAt freezes into the ledger snapshot) and never the request's nowTs (the awaited
        // work before this CAS would move the ledger day / rate / payee). Every reader takes the COMMITTED value: the order's created_at = the
        // frozen snapshot's = the attempt's hosted_created_at; the gap to the commit is this updater's own run.
        return { ...pendingOrderRecord, created_at: clock(), active_attempt_id: decided.newAaid, payment_fingerprint: freshFp };
      }
      const c = cur || order; if (require('./payments/sdk/flow').isSdkOrder(c)) return;
      if (!c) return;
      if (guestForeign(c, pendingOrderRecord)) return c;                    // S2: a foreign guest phone never mutates the order (re-read refuses)
      if (memberForeign(c, pendingOrderRecord)) return c;                   // r1: nor a foreign member (the authoritative re-check below refuses)
      if (methodRefusal(c)) return c;                                       // r2.1 (b): a non-online order is never mutated (the re-check below refuses)
      if (c.payment_status === 'confirmed') return c;
      if (tipBindingConflict(c, incomingTip) || paymentBindingConflict(c, fingerprint, canon, a8)) return c;     // the CAS: (tip, format, fingerprint) on the record held
      if (parkedForPerson(c)) return c;                                     // a parked order (the sweep / a resolver owns it): no pointer write; refused below
      if (decided.kind === 'install') {
        if (c.active_attempt_id) return c;
        const fill = c.payment_fingerprint || installFingerprint(c, fingerprint, canon, a8);   // 1D D4-b: legacy record → `fingerprint`, unchanged
        if (!fill) return c;                                                              // canonical, uncomputable → no install (the re-read refuses)
        return { ...c, active_attempt_id: decided.newAaid, payment_fingerprint: fill, active_attempt_at: now };   // pending-sweep (Codex #192 P2-2): the pointer's own time on an existing order (a create's is its created_at)
      }
      if (decided.kind === 'recover') {
        if (c.active_attempt_id !== decided.reuseAaid) return c;
        return { ...c, active_attempt_at: now };   // Codex #198 P2-2: a same-pointer recovery stamps its time — a sweep that judged the order before it no-ops
      }
      if (decided.kind === 'rotate') {
        if (c.active_attempt_id !== decided.fromAaid) return c;
        return { ...c, active_attempt_id: decided.newAaid, active_attempt_at: now };   // a rotation's pointer time: the sweep never mistakes it for an aged orphan
      }
      return c;
    });

    if (!tx.committed) continue;
    const committed = tx.snapshot.val();
    // S2 (Codex r2 P1): the guarded CAS answers a foreign phone with the record UNCHANGED — still a committed transaction — so the
    // AUTHORITATIVE record is re-checked here, before every claim / recovery write: a foreign phone writes NO payment_attempts row
    if (guestForeign(committed, pendingOrderRecord)) return { outcome: 'conflict', reason: 'guest_phone' };
    if (memberForeign(committed, pendingOrderRecord)) return { outcome: 'conflict', reason: OWN.NON_OWNER_REASON };   // r1: before every claim / recovery write
    if (committed.payment_status === 'confirmed') return { outcome: 'already_paid' };
    { const t = tipBindingConflict(committed, incomingTip); if (t) return conflictOutcome(t); }   // S2: post-txn tip
    { const d = paymentBindingConflict(committed, fingerprint, canon, a8); if (d) return conflictOutcome(d); }   // advisory post-txn
    { const m = methodRefusal(committed); if (m) return m; }   // r2.1 (c): the race backstop — a cash write between the pre-read and the CAS; before any claim
    const winner = committed.active_attempt_id;
    if (parkedForPerson(committed)) return { outcome: 'closed', reason: committed.payment_status };   // Codex #198 P2-2: whichever commits first wins — a parked order issues nothing

    const wonFresh = (decided.kind === 'create' || decided.kind === 'install' || decided.kind === 'rotate') && winner === decided.newAaid;
    const wonRecover = decided.kind === 'recover' && winner === decided.reuseAaid;
    if (decided.kind === 'rotate' && decided.issued && winner === decided.newAaid) await require('./lib/payment-alert').paymentAlert(db, 'expired_attempt_rotated', { orderId, rotated_attempt_id: decided.fromAaid, hosted_order_id: decided.issued.hosted_order_id });   // pending-sweep B3: OUR committed rotation of an ISSUED checkout — ONE best-effort alert (H0 paid_superseded is the durable backstop)
    if (wonFresh || wonRecover) {
      const attemptId = winner;
      const hostedOrderId = `${orderId}-${attemptId}`;
      const pollToken = genTok();
      const expiresAt = now + HOSTED_TTL_MS;
      // Persist the create-claim BEFORE the caller calls PixelPay (I7/R2-1): the deterministic
      // hosted_order_id is stored now, so a paid callback that races our hosted/other response
      // still finds the binding and can recover a crashed `creating`.
      // The claim is EXCLUSIVE: only the request that moves the attempt record from ABSENT to `creating` may mint a
      // checkout. The order CAS above cannot give that guarantee for `recover` (it commits unchanged for every racer
      // whose pre-read landed between the pointer write and this one), so every racer that loses here re-reads
      // and answers in_progress — one payable checkout per attempt, never N.
      const claim = await db.ref(`payment_attempts/${attemptId}`).transaction((cur) => {
        if (cur !== null) return;                                       // already claimed (or real record) → abort
        return {
          order_id: orderId,
          hosted_state: 'creating',
          hosted_order_id: hostedOrderId,
          hosted_created_at: decided.kind === 'create' ? committed.created_at : now,   // a create's attempt is timed by the COMMITTED order (one clock); install / recover / rotate: the attempt's own time
          hosted_expires_at: expiresAt,
          poll_token: pollToken,
          total_cents: pendingOrderRecord.total_cents,
          ...(ledgerSnap ? { ledger: require('./ledger/alloc-snapshot').withCommittedCreatedAt(ledgerSnap, committed.created_at) } : {})   // LEDGER S1: the frozen allocation snapshot rides the exclusive claim (create-once), timed by the committed order
        };
      });
      if (!claim.committed) continue;                                   // another request claimed it → re-read (→ in_progress)
      return { outcome: 'claimed', attempt_id: attemptId, hosted_order_id: hostedOrderId, poll_token: pollToken, expires_at: expiresAt };
    }
    continue;                                                           // someone else won → re-read (→ reuse/in_progress)
  }
  return { outcome: 'error' };
}

// ── classifyHostedAttempt — READ-ONLY mirror of acquireHostedAttempt's terminal/intent classification.
//
// KDS Phase 2b · Slice 4 (KDS_2B_PLAN.md §6, R4): the online intake availability gate needs to know,
// WITHOUT writing, whether this charge call would issue a FRESH payable checkout URL (create / install /
// recover / rotate) versus resolve to a terminal or already-issued outcome (already_paid / closed /
// conflict / in_progress / reuse). Only a fresh-URL-issuing call is gated for "86'd" items; terminal
// outcomes BYPASS the gate (never re-reject a paid order; never regress the "Already paid" success path).
//
// It performs the SAME read-only reads + decision as acquireHostedAttempt's pre-CAS phase (order-level
// terminal reads, then the active-attempt state), but NEVER runs the CAS/writes. The
// `hosted-classify-parity.test.js` fixtures assert this classifier agrees with acquireHostedAttempt on
// every state (fresh ⟺ outcome 'claimed'; terminal ⟺ the read-only outcomes) so the two cannot drift.
//
// Returns { willIssueFreshUrl: boolean, outcome? }. Read errors propagate to the caller, which fails
// OPEN (treats as "do not gate") — a DB hiccup must never block a sale.
// Codex #890 P1 (advisor ruling 2026-12-15) — the POSITIVE answer behind a non-retryable decline. `willIssueFreshUrl: true` also covers
// states where nothing is positively known (a referenced attempt whose record is missing, an unrecognised hosted_state): right for the
// retryable gates, wrong for the card weekend check's 400. So the classifier REMEMBERS which of its own results are certainly a new
// admission — no order · no attempt referenced · a 'created' attempt whose KNOWN expiry is past the callback grace — in a module-private
// set keyed by the result object. Nothing is added to the result (every gate that reads it sees the same bytes), and nothing outside this
// module can produce a member: a copy, a look-alike or {} is 'unknown'.
const FRESH_CERTAIN = new WeakSet();
const certainFresh = () => { const r = { willIssueFreshUrl: true }; FRESH_CERTAIN.add(r); return r; };
const EXISTING_OUTCOMES = ['already_paid', 'closed', 'conflict', 'in_progress', 'reuse'];
function admissionStanding(cls) {
  if (!cls || typeof cls !== 'object') return 'unknown';
  if (cls.willIssueFreshUrl === true) return FRESH_CERTAIN.has(cls) && cls.outcome === undefined ? 'fresh' : 'unknown';
  return cls.willIssueFreshUrl === false && EXISTING_OUTCOMES.includes(cls.outcome) ? 'existing' : 'unknown';
}
async function classifyHostedAttempt(db, orderId, fingerprint, now, canonicalFp = null, a8Fp = null, incomingTip = 0) {
  const order = (await require('./lib/rtdb-gate').afterGets(db.ref(`orders/${orderId}`), (r) => r.once('value'))).val();
  const r0 = await classifyFromOrder(db, order, fingerprint, now, canonicalFp, a8Fp, incomingTip);
  const r = r0 && r0.willIssueFreshUrl && parkedForPerson(order) ? { willIssueFreshUrl: false, outcome: 'closed' } : r0;   // Codex #198 P2-2 parity: acquire mints nothing on a parked order
  /* 1D D4-b §A.6: the order binding FORMAT this request is bound to, from the SAME snapshot. Reported ONLY when the
     record is tagged canonical, so every untagged result object is byte-identical to today's. */
  const f = formatOf(order, 'fp_format');
  if (!(order && f.ok && f.format === FORMAT_CANONICAL)) return r;
  const tagged = { ...r, bindingFormat: FORMAT_CANONICAL };
  if (FRESH_CERTAIN.has(r)) FRESH_CERTAIN.add(tagged);   // the standing travels with the copy
  return tagged;
}
// PLAN-3a-order-owner r1b (advisor ruling (b)): does the order SNAPSHOT alone classify as a malformed binding tag? —
// classifyFromOrder's own precedence (already_paid, then a changed tip, decide first; then paymentBindingConflict's first two
// checks: the fp_format tag, the text-version marker). The charge handler applies it to the hoisted probe's snapshot so that
// refusal reads the order ONCE; classify's own binding_format_invalid branch stays the race backstop. Parity with
// classifyHostedAttempt: hosted-classify-parity.test.js (MALFORMED-PARITY).
function malformedBindingOf(order, incomingTip = 0) {
  if (!order || order.payment_status === 'confirmed' || tipBindingConflict(order, incomingTip)) return false;
  return !formatOf(order, 'fp_format').ok || !TV.textVersionOf(order, TV.ORDER_FIELD).ok;
}
async function classifyFromOrder(db, order, fingerprint, now, canonicalFp, a8Fp = null, incomingTip = 0) {
  const canon = once(canonicalFp);
  const a8 = once(a8Fp);   // PLAN-A A8a step 1: compared only against a record marked 'a8'

  // Order-level terminal reads (mirror acquireHostedAttempt L44-49).
  if (order) {
    if (order.payment_status === 'confirmed') return { willIssueFreshUrl: false, outcome: 'already_paid' };
    { const t = tipBindingConflict(order, incomingTip); if (t) return conflictOutcome(t, { willIssueFreshUrl: false }); }   // S2: parity with acquire
    { const d = paymentBindingConflict(order, fingerprint, canon, a8); if (d) return conflictOutcome(d, { willIssueFreshUrl: false }); }   // advisory classify
    if (['refunded', 'refund_pending'].includes(order.payment_status) || order.status === 'cancelled') {
      return { willIssueFreshUrl: false, outcome: 'closed' };
    }
    { const m = methodRefusal(order); if (m) return { willIssueFreshUrl: false, ...m }; }   // r2.1 parity with acquire (a)
  }

  if (!order) return certainFresh();                                 // create — certainly a new admission
  if (!order.active_attempt_id) return certainFresh();               // install (recovery, fresh URL) — no attempt referenced: certainly new

  const att = (await require('./lib/rtdb-gate').afterGets(db.ref(`payment_attempts/${order.active_attempt_id}`), (r) => r.once('value'))).val();
  if (!att) return { willIssueFreshUrl: true };                      // recover (pointer set, record gone → fresh URL)

  const st = att.hosted_state;
  if (st === 'paid') return { willIssueFreshUrl: false, outcome: 'already_paid' };
  if (st === 'creating') return { willIssueFreshUrl: false, outcome: 'in_progress' };
  if (st === 'created') {
    if (Number(att.hosted_expires_at) > now && att.hosted_checkout_url) {
      return { willIssueFreshUrl: false, outcome: 'reuse' };         // live checkout → existing URL, no new one
    }
    { const exp = Number(att.hosted_expires_at) || 0; if ((exp && exp <= now && now <= exp + ROTATE_GRACE_MS) || (!exp && att.hosted_checkout_url)) return { willIssueFreshUrl: false, outcome: 'in_progress' }; }   // B3 parity: the callback grace + an issued checkout with no known expiry
    { const exp = Number(att.hosted_expires_at) || 0; if (exp && now > exp + ROTATE_GRACE_MS) return certainFresh(); }   // a KNOWN expiry past the grace: positively unpayable ⇒ certainly new
    return { willIssueFreshUrl: true };                              // urless created → rotate (fresh URL); not certain (no known expiry / not expired)
  }
  if (['cancel_pending', 'cancelled', 'voided', 'refund_pending', 'manual_reconciliation'].includes(st)) {
    return { willIssueFreshUrl: false, outcome: 'closed' };
  }
  return { willIssueFreshUrl: true };                                // non-money terminal → rotate (fresh URL)
}

module.exports = { freshIssueRefusal, guestForeign, acquireHostedAttempt, classifyHostedAttempt, admissionStanding, malformedBindingOf, genPollToken, HOSTED_TTL_MS, genAttemptId, orderFingerprint, centsToLempiras };
