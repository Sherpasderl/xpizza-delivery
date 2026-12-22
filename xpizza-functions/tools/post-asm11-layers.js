'use strict';
// PLAN-3a-order-owner (advisor GO Option 1, 2026-11-18; rule 6c: ONE place) — THE POST-ASM11 LAYERS HOOK. Every index.js fold guard
// peels the newer layers at its own raw read, newest innermost; ledgers1 (asm11 17) is the newest such layer and is composed at every
// raw-read site. Instead of adding one more per-site layer to ~83 guards, a lane landing AFTER the asm11 tip (BASE) appends its
// exact-text hunks HERE, and ledgers1-module-inverse's unapplyLedgerS1Module calls stripPostAsm11 FIRST — so every guard that peels
// ledgers1 peels these too, innermost, on the raw read.
//   HUNKS        landing order (oldest → newest); each { layer, label, file, now, was }, generated from `git diff -U0 BASE`
//   stripPostAsm11(file, src)   peels them NEWEST FIRST; each hunk must occur EXACTLY once (else it throws: tamper / duplicate);
//                               a file no hunk owns passes through unchanged
// post-asm11-layers.guard.test.js pins: the peeled index.js === BASE:index.js byte-for-byte; every hunk once; tamper + duplicate
// refused; the order. Assembly rule (PLAN-3a-order-owner §9): a held branch that still ships a PER-SITE layer keeps it; this hook
// always peels first (innermost of all), so per-site layers see a raw read minus only the post-asm11 hunks.
const BASE = '31f05c8a40c35fe0c442be8839593954c3afc8b1';
// the LANDING order of the layers (oldest → newest): a new lane APPENDS its name here and its hunks at the end of HUNKS
// (payouts-s3, payouts-s5 and payouts-s11 are declared before the INNER layers they landed after: each ONE hunk is a pure insertion, so it is a HUNK — and every HUNK layer
// precedes the INNER tail; its line sits after every older index.js hunk and before v6-pin's, so the per-file diff order still holds)
const ORDER = Object.freeze(['order-owner', 'uid-path', 'payouts-s3', 'payouts-s5', 'payouts-s11', 'account-delete-s3-signup', 'merit', 'v6-pin', 'rtdb-gate', 'entry-mode', 'account-delete-s3', 'v6-pin-inner', 's1-admission', 'staff-push-s2', 'staff-push-b3', 'pin-rollout', 'payouts-s8b-l', 'g6-s1', 'payouts-oneclock', 'd9-server-now', 'gcp-cost-p1a', 'min-version', 'duid-gate']);   // asm18 §2a: payouts-s10's only entry (its admit move) is superseded by g6-s1, so the layer is dropped. gcp-cost-p1a (INNER, newest): the sweepPendingOrders P1a bounded-read cutover — 3 both-sided swaps (Codex #827 P1-2: orders acquired IN PARALLEL in the batch), flag default OFF ⇒ byte-equivalent. min-version (INNER, newest; asm20 step 5): the driver min-version gate's index.js swaps
const HUNKS = Object.freeze([
 {
  "layer": "order-owner",
  "label": "createOrder: ownerOf on the existing order, non_owner ⇒ the constant 409 (before every recompute + the classifier)",
  "file": "index.js",
  "now": "      const own = require('./order-owner').ownerOf(ev, customer_uid); if (own === 'non_owner') return res.status(409).json(OE.orderExistsBody(require('./order-owner').NON_OWNER_REASON, orderId));   // PLAN-3a-order-owner: a DIFFERENT verified identity learns nothing (owner §5 = A)\n",
  "was": ""
 },
 {
  "layer": "order-owner",
  "label": "createOrder: the idempotent 200's tracking_token for the OWNER only",
  "file": "index.js",
  "now": "      return res.status(200).json({ ok: true, idempotent: true, order_id: orderId, tracking_token: own === 'owner' ? (ev.tracking_token || null) : null });\n",
  "was": "      return res.status(200).json({ ok: true, idempotent: true, order_id: orderId, tracking_token: ev.tracking_token || null });\n"
 },
 {
  "layer": "order-owner",
  "label": "chargeOnlineOrder r1 (Codex #172 P1-a): the ONE probe read + the cross-restaurant guard + ownerOf, hoisted to the first point the verified uid is known (before every admission + bookkeeping write) + chargeOnlineOrder r1b (advisor ruling (b)): the malformed binding tag decided on the hoisted probe's snapshot, with classify's precedence (one order read, as before r1)",
  "file": "index.js",
  "now": "  // Read-only reuse probe (#3): config is read ONLY when creating a fresh pending order, so a\n  // customer reusing a live hosted checkout during a config outage is NOT failed closed. The CAS\n  // in acquireHostedAttempt stays authoritative; on a probe-fresh/CAS-reuse race the only cost is\n  // one wasted config read.\n  // PLAN-3a-order-owner r1 (Codex #172 P1-a): the SAME single read, at the first point the verified uid is known — ownership is\n  // decided BEFORE every order-dependent admission (bound reuse, the redemption prepare, the delivery context, classify) and every\n  // bookkeeping write (content stamp / prune, rate limits, the audience stamp); acquireHostedAttempt re-applies it to the records it observes\n  let probeOrder;\n  try {\n    probeOrder = (await db.ref(`orders/${orderId}`).once('value')).val();\n  } catch (e) {\n    console.error(`chargeOnlineOrder: order probe failed for ${orderId}`, e.message);\n    return res.status(500).json({ error: 'Database error', detail: e.message });\n  }\n  // Cross-restaurant reuse guard (legacy-normalized): a charge must not attach to an existing\n  // order_id owned by a different restaurant. Runs before the CAS/fingerprint in acquireHostedAttempt.\n  if (probeOrder && !sameRestaurant(probeOrder.restaurant_id, restaurantId)) {\n    console.warn(`chargeOnlineOrder: ${orderId} exists for a different restaurant — conflict`);\n    return res.status(409).json(OE.orderExistsBody('conflict', orderId));   // D4-c5 P1: no disclosure of the other restaurant\n  }\n  if (probeOrder && require('./order-owner').ownerOf(probeOrder, customer_uid) === 'non_owner') return res.status(409).json(OE.orderExistsBody(require('./order-owner').NON_OWNER_REASON, orderId));   // PLAN-3a-order-owner: before every admission, bookkeeping write, reserve and acquire\n  // PLAN-3a-order-owner r1b (advisor ruling (b)): a malformed binding tag is decided HERE, on this request's own probe snapshot\n  // (read above, before any write), with classify's precedence (pixelpay-hosted-charge.js malformedBindingOf) — so the refusal\n  // reads the order ONCE, as before r1, and writes nothing; classify's binding_format_invalid branch below stays the race backstop\n  if (require('./pixelpay-hosted-charge').malformedBindingOf(probeOrder, TIP.ofBody(body))) return res.status(409).json(OE.orderExistsBody('binding_format_invalid', orderId));\n",
  "was": ""
 },
 {
  "layer": "order-owner",
  "label": "chargeOnlineOrder r2 (Codex #174 P2): bound reuse consumes the hoisted probe's snapshot (no second read)",
  "file": "index.js",
  "now": "    const boundAcq = await BR.probeBoundReuse(db, { orderId, uid: customer_uid, rid: restaurantId, body, now: Date.now(), probed: { order: probeOrder } });   // r2: the hoisted probe's snapshot (no second read)\n",
  "was": "    const boundAcq = await BR.probeBoundReuse(db, { orderId, uid: customer_uid, rid: restaurantId, body, now: Date.now() });\n"
 },
 {
  "layer": "order-owner",
  "label": "chargeOnlineOrder r1: the probe block's former place (after the audience stamp) — a pointer comment",
  "file": "index.js",
  "now": "  // (probeOrder — the read-only order probe — is read ABOVE, where ownership is decided: PLAN-3a-order-owner r1, Codex #172 P1-a)\n",
  "was": "  // Read-only reuse probe (#3): config is read ONLY when creating a fresh pending order, so a\n  // customer reusing a live hosted checkout during a config outage is NOT failed closed. The CAS\n  // in acquireHostedAttempt stays authoritative; on a probe-fresh/CAS-reuse race the only cost is\n  // one wasted config read.\n  let probeOrder;\n  try {\n    probeOrder = (await db.ref(`orders/${orderId}`).once('value')).val();\n  } catch (e) {\n    console.error(`chargeOnlineOrder: order probe failed for ${orderId}`, e.message);\n    return res.status(500).json({ error: 'Database error', detail: e.message });\n  }\n  // Cross-restaurant reuse guard (legacy-normalized): a charge must not attach to an existing\n  // order_id owned by a different restaurant. Runs before the CAS/fingerprint in acquireHostedAttempt.\n  if (probeOrder && !sameRestaurant(probeOrder.restaurant_id, restaurantId)) {\n    console.warn(`chargeOnlineOrder: ${orderId} exists for a different restaurant — conflict`);\n    return res.status(409).json(OE.orderExistsBody('conflict', orderId));   // D4-c5 P1: no disclosure of the other restaurant\n  }\n"
 },
 {
  "layer": "order-owner",
  "label": "r1b: the text-version module for malformedBindingOf",
  "file": "pixelpay-hosted-charge.js",
  "now": "const TV = require('./catalog/text-version');   // r1b: malformedBindingOf's text-version marker check\n",
  "was": ""
 },
 {
  "layer": "order-owner",
  "label": "acquire r1 (Codex #172 P1-b): memberForeign — the handler's ownerOf on every record the acquire observes",
  "file": "pixelpay-hosted-charge.js",
  "now": "/* PLAN-3a-order-owner r1 (Codex #172 P1-b): the handler's ONE ownership predicate, on EVERY order record this acquire observes — the\n   pre-read, inside the CAS, the authoritative record after it — so the probe→acquire race (B's probe saw no order; A created it) never\n   hands a different verified member A's checkout_url / poll_token, nor installs / recovers / rotates A's attempt. The request's verified\n   uid is the pending record's customer_uid (absent ⇒ unverifiable ⇒ every existing path unchanged). Answered as the handler's constant 409. */\nconst OWN = require('./order-owner');\nconst memberForeign = (order, pending) => OWN.ownerOf(order, pending && pending.customer_uid) === 'non_owner';\n",
  "was": ""
 },
 {
  "layer": "order-owner",
  "label": "acquire r1: the pre-read refuses a foreign member before ANY answer",
  "file": "pixelpay-hosted-charge.js",
  "now": "    if (order && memberForeign(order, pendingOrderRecord)) return { outcome: 'conflict', reason: OWN.NON_OWNER_REASON };   // r1: before ANY answer about it\n",
  "was": ""
 },
 {
  "layer": "order-owner",
  "label": "acquire r1: inside the CAS — a foreign member never mutates the order",
  "file": "pixelpay-hosted-charge.js",
  "now": "      if (memberForeign(c, pendingOrderRecord)) return c;                   // r1: nor a foreign member (the authoritative re-check below refuses)\n",
  "was": ""
 },
 {
  "layer": "order-owner",
  "label": "acquire r1: the authoritative record after the CAS — refused before every claim / recovery write",
  "file": "pixelpay-hosted-charge.js",
  "now": "    if (memberForeign(committed, pendingOrderRecord)) return { outcome: 'conflict', reason: OWN.NON_OWNER_REASON };   // r1: before every claim / recovery write\n",
  "was": ""
 },
 {
  "layer": "order-owner",
  "label": "r1b: malformedBindingOf — classifyFromOrder's precedence on an order snapshot alone",
  "file": "pixelpay-hosted-charge.js",
  "now": "// PLAN-3a-order-owner r1b (advisor ruling (b)): does the order SNAPSHOT alone classify as a malformed binding tag? —\n// classifyFromOrder's own precedence (already_paid, then a changed tip, decide first; then paymentBindingConflict's first two\n// checks: the fp_format tag, the text-version marker). The charge handler applies it to the hoisted probe's snapshot so that\n// refusal reads the order ONCE; classify's own binding_format_invalid branch stays the race backstop. Parity with\n// classifyHostedAttempt: hosted-classify-parity.test.js (MALFORMED-PARITY).\nfunction malformedBindingOf(order, incomingTip = 0) {\n  if (!order || order.payment_status === 'confirmed' || tipBindingConflict(order, incomingTip)) return false;\n  return !formatOf(order, 'fp_format').ok || !TV.textVersionOf(order, TV.ORDER_FIELD).ok;\n}\n",
  "was": ""
 },
 {
  "layer": "order-owner",
  "label": "r1b: malformedBindingOf exported",
  "file": "pixelpay-hosted-charge.js",
  "now": "module.exports = { freshIssueRefusal, guestForeign, acquireHostedAttempt, classifyHostedAttempt, malformedBindingOf, genPollToken, HOSTED_TTL_MS, genAttemptId, orderFingerprint, centsToLempiras };\n",
  "was": "module.exports = { freshIssueRefusal, guestForeign, acquireHostedAttempt, classifyHostedAttempt, genPollToken, HOSTED_TTL_MS, genAttemptId, orderFingerprint, centsToLempiras };\n"
 },
 {
  "layer": "uid-path",
  "label": "setDeliveryPricing / getDeliveryPricing admission: the ONE path-safe uid rule (access/membership isPathUid) before platform_admins/{uid} (Codex C 11-23)",
  "file": "delivery/pricing-admin-core.js",
  "now": "  if (!require('../access/membership').isPathUid(uid)) return { fail: reply(403, { error: 'not_authorized' }) };   // Codex C 11-23: the ONE path-safe uid rule — a '/'-bearing verified uid aliased platform_admins/<admin>\n",
  "was": "  if (!uidOk(uid)) return { fail: reply(403, { error: 'not_authorized' }) };\n"
 },
 {
  "layer": "payouts-s3",
  "label": "PAYOUTS S3: the evidence layer's four exports (ONE index.js line after rebuildLedgerNightly)",
  "file": "index.js",
  "now": "exports.recordCashHandoff = require('./payouts/functions').recordCashHandoff; exports.myPendingCardConfirms = require('./payouts/functions').myPendingCardConfirms; exports.correctCardConfirm = require('./payouts/functions').correctCardConfirm; exports.deriveEvidence = require('./payouts/functions').deriveEvidence;   // PAYOUTS S3: the evidence layer (payouts/functions.js)\n",
  "was": ""
 },
 {
  "layer": "payouts-s5",
  "label": "PAYOUTS S5 (+ S8b): the weekly seal's scheduled export and, on the next line, the fiscal issue worker's (after the S3 evidence exports and their blank line)",
  "file": "index.js",
  "now": "exports.payoutSealRun = require('./payouts/seal-function').payoutSealRun;   // PAYOUTS S5: the weekly seal (payouts/seal-function.js)\nexports.payoutFiscalIssue = require('./payouts/fiscal-function').payoutFiscalIssue;   // PAYOUTS S8b: the fiscal issue worker (payouts/fiscal-function.js; inert until S8c)\nexports.payoutHeldReminder = require('./payouts/held-reminder-function').payoutHeldReminder;   // PAYOUTS S7 §2.7: the daily held/confirming batch reminder (payouts/held-reminder-function.js)\n",
  "was": ""
 },
 {
  "layer": "payouts-s11",
  "label": "PAYOUTS S11 (+ S8b getFiscalDoc): the portal Pagos read exports (ONE index.js line after clearTrackerMirrorOnDone — its own diff hunk, never adjacent to the S3 / S5 lines)",
  "file": "index.js",
  "now": "const PAGOS = require('./payouts/pagos-functions'); exports.pagosAccess = PAGOS.pagosAccess; exports.getPagos = PAGOS.getPagos; exports.getStatement = PAGOS.getStatement; exports.getStatementOrders = PAGOS.getStatementOrders; exports.getPagosOrder = PAGOS.getPagosOrder; exports.getFiscalDoc = PAGOS.getFiscalDoc;   // PAYOUTS S11 + S8b: the portal Pagos reads (payouts/pagos-functions.js)\n// PAYOUTS S10 (PLAN-payouts-s10-FINAL): the disputes endpoints + the 10-min worker (payouts/dispute-functions.js; deploy AFTER the rules)\nconst DISPUTES = require('./payouts/dispute-functions').makeDisputeHandlers({ checkRateLimit }); const DISPUTE_OPTS = require('./payouts/dispute-functions').OPTS;\nexports.openDispute = onRequest(DISPUTE_OPTS, DISPUTES.openDispute);\nexports.disputePhotoStart = onRequest(DISPUTE_OPTS, DISPUTES.disputePhotoStart);\nexports.getDisputeMine = onRequest(DISPUTE_OPTS, DISPUTES.getDisputeMine);\nexports.decideDispute = onRequest(DISPUTE_OPTS, DISPUTES.decideDispute);\nexports.getDisputes = onRequest(DISPUTE_OPTS, DISPUTES.getDisputes);\nexports.getDisputeEvidence = onRequest(DISPUTE_OPTS, DISPUTES.getDisputeEvidence);\nexports.payoutDisputeWorker = require('./payouts/dispute-functions').payoutDisputeWorker;   // PAYOUTS S10: the disputes worker (repair, SLA, poster, photo sweep)\n",
  "was": ""
 },
 {
  "layer": "account-delete-s3-signup",
  "label": "signup-endpoints.js — S-3 deleteAccount: the cleanup obligation in deleteAccountCore / the drains in pruneResidual (PLAN-capp-C1-account-deletion r3 §4.5, §4.7); a PLAIN layer (pure insertions cannot be INNER swaps)",
  "file": "signup-endpoints.js",
  "now": "async function deleteAccountCore(db, ACCOUNT, { uid, phoneHash, now, sweepCutoff = null, revoke = defaultRevoke, revokeDeadlineMs = REVOKE_DEADLINE_MS, owed = null }) {\n",
  "was": "async function deleteAccountCore(db, ACCOUNT, { uid, phoneHash, now, sweepCutoff = null, revoke = defaultRevoke, revokeDeadlineMs = REVOKE_DEADLINE_MS }) {\n"
 },
 {
  "layer": "account-delete-s3-signup",
  "label": "signup-endpoints.js — S-3 deleteAccount: the cleanup obligation in deleteAccountCore / the drains in pruneResidual (PLAN-capp-C1-account-deletion r3 §4.5, §4.7); a PLAIN layer (pure insertions cannot be INNER swaps)",
  "file": "signup-endpoints.js",
  "now": "  // S-3 (PLAN-capp-C1 r3 §4.5): a user request carries its cleanup obligation (the phone hash read while the profile existed); its\n  // cleanup after the commit never fails the request — a failure leaves the obligation, and pruneResidual finishes it\n  if (owed) { try { await require('./account-delete').finishCleanup(db, uid, owed); } catch (e) { console.error(`deleteAccountCore: cleanup failed (${e && e.code ? e.code : 'error'}) — deletion_cleanup_owed keeps it open`); } }\n",
  "was": ""
 },
 {
  "layer": "account-delete-s3-signup",
  "label": "signup-endpoints.js — S-3 deleteAccount: the cleanup obligation in deleteAccountCore / the drains in pruneResidual (PLAN-capp-C1-account-deletion r3 §4.5, §4.7); a PLAIN layer (pure insertions cannot be INNER swaps)",
  "file": "signup-endpoints.js",
  "now": "  if (!owed) await S.removeLinks(db, uid);\n",
  "was": "  await S.removeLinks(db, uid);\n"
 },
 {
  "layer": "account-delete-s3-signup",
  "label": "signup-endpoints.js — S-3 deleteAccount: the cleanup obligation in deleteAccountCore / the drains in pruneResidual (PLAN-capp-C1-account-deletion r3 §4.5, §4.7); a PLAIN layer (pure insertions cannot be INNER swaps)",
  "file": "signup-endpoints.js",
  "now": "  // S-3 (PLAN-capp-C1 r3 §4.5 / §4.7): open cleanup obligations of committed deletions are finished, then the residue pass (isolated)\n  try { await require('./account-delete').drainCleanupOwed(db); } catch (e) { console.error('pruneResidual: cleanup drain failed', e && e.code ? e.code : 'error'); }\n  try { await require('./account-delete').residuePass(db, now); } catch (e) { console.error('pruneResidual: residue pass failed', e && e.code ? e.code : 'error'); }\n",
  "was": ""
 },
 {
  "layer": "account-delete-s3-signup",
  "label": "signup-endpoints.js — S-3 deleteAccount: the cleanup obligation in deleteAccountCore / the drains in pruneResidual (PLAN-capp-C1-account-deletion r3 §4.5, §4.7); a PLAIN layer (pure insertions cannot be INNER swaps)",
  "file": "signup-endpoints.js",
  "now": "module.exports = { redactRatings, drainRatingRedactions, REDACT_RETAIN_MS, REDACT_GRACE_FLOOR_MS, makeSignup, bindOtpTicket, redeemOtpTicket, refreshActivity, deleteAccountCore, revokeSessions, defaultRevoke, claimPhoneUid, loginUid, backfillDeletedUids, REVOKE_DEADLINE_MS, REVOKE_REASON_CODES, pruneDeadLinks, pruneResidual, challengeIdOf, SIGNUP_RATE, ACTIVITY_DEADLINE_MS };\n",
  "was": "module.exports = { redactRatings, drainRatingRedactions, REDACT_RETAIN_MS, REDACT_GRACE_FLOOR_MS, makeSignup, bindOtpTicket, redeemOtpTicket, refreshActivity, deleteAccountCore, revokeSessions, claimPhoneUid, loginUid, backfillDeletedUids, REVOKE_DEADLINE_MS, REVOKE_REASON_CODES, pruneDeadLinks, pruneResidual, challengeIdOf, SIGNUP_RATE, ACTIVITY_DEADLINE_MS };\n"
 },
 {
  "layer": "merit",
  "label": "the merit exports: getMerchantLevel / getMeritConfig / setMeritConfig / meritNightly / payoutAnuncioPost (PLAN-5f-merit-rebase-r5; same-line on the resetDraftToLive line)",
  "file": "index.js",
  "now": "exports.resetDraftToLive = require('./portal/reset-draft').resetDraftToLive; exports.getMyBranches = require('./portal/ops-functions').getMyBranches; exports.updateBranch = require('./portal/ops-functions').updateBranch; exports.setBranchPause = require('./portal/ops-functions').setBranchPause; exports.getBranchAvailability = require('./portal/ops-functions').getBranchAvailability; exports.setBranchAvailability = require('./portal/ops-functions').setBranchAvailability; exports.getBranchDevices = require('./portal/ops-functions').getBranchDevices; exports.revokeBranchDevice = require('./portal/ops-functions').revokeBranchDevice; exports.createBranchDraft = require('./portal/ops-functions').createBranchDraft; exports.updateBranchProfile = require('./portal/ops-functions').updateBranchProfile; exports.setBranchActive = require('./portal/ops-functions').setBranchActive; exports.deleteBranchDraft = require('./portal/ops-functions').deleteBranchDraft; exports.photoUploadStart = require('./photos/functions').photoUploadStart; exports.photoProcess = require('./photos/functions').photoProcess; exports.photoSweep = require('./photos/functions').photoSweep; exports.getDeliveryPricing = require('./delivery/pricing-admin-functions').getDeliveryPricing; exports.setDeliveryPricing = require('./delivery/pricing-admin-functions').setDeliveryPricing; exports.getMerchantLevel = require('./merit/functions').getMerchantLevel; exports.getMeritConfig = require('./merit/functions').getMeritConfig; exports.setMeritConfig = require('./merit/functions').setMeritConfig; exports.meritNightly = require('./merit/functions').meritNightly; exports.payoutAnuncioPost = require('./ledger/anuncio-function').payoutAnuncioPost;   // PLAN-merit-server-r0: «Tu nivel» (+ the Sherpa-admin config, the nightly) · PORTAL-UI 1a + slice 2: + the branch-ops endpoints (portal/ops-functions.js, full load) · 1D add-product A §0.1: \"Volver al menú publicado\" (full load; not an isolated portal fn)\n",
  "was": "exports.resetDraftToLive = require('./portal/reset-draft').resetDraftToLive; exports.getMyBranches = require('./portal/ops-functions').getMyBranches; exports.updateBranch = require('./portal/ops-functions').updateBranch; exports.setBranchPause = require('./portal/ops-functions').setBranchPause; exports.getBranchAvailability = require('./portal/ops-functions').getBranchAvailability; exports.setBranchAvailability = require('./portal/ops-functions').setBranchAvailability; exports.getBranchDevices = require('./portal/ops-functions').getBranchDevices; exports.revokeBranchDevice = require('./portal/ops-functions').revokeBranchDevice; exports.createBranchDraft = require('./portal/ops-functions').createBranchDraft; exports.updateBranchProfile = require('./portal/ops-functions').updateBranchProfile; exports.setBranchActive = require('./portal/ops-functions').setBranchActive; exports.deleteBranchDraft = require('./portal/ops-functions').deleteBranchDraft; exports.photoUploadStart = require('./photos/functions').photoUploadStart; exports.photoProcess = require('./photos/functions').photoProcess; exports.photoSweep = require('./photos/functions').photoSweep; exports.getDeliveryPricing = require('./delivery/pricing-admin-functions').getDeliveryPricing; exports.setDeliveryPricing = require('./delivery/pricing-admin-functions').setDeliveryPricing;   // PORTAL-UI 1a + slice 2: + the branch-ops endpoints (portal/ops-functions.js, full load) · 1D add-product A §0.1: \"Volver al menú publicado\" (full load; not an isolated portal fn)\n"
 },
 {
  "layer": "merit",
  "label": "restaurant-config getIdentity: the read-failure reason carries an error CODE only, never the message (merit Codex #280)",
  "file": "restaurant-config.js",
  "now": "    reason = `read_error:${e && typeof e.code === 'string' && /^[A-Za-z0-9/_-]{1,40}$/.test(e.code) ? e.code : 'error'}`;   // merit Codex #280: a CODE only, never the message (it can carry paths / data)\n",
  "was": "    reason = `read_error:${e && e.name}/${e && e.code}:${e && e.message}`;\n"
 },
 {
  "layer": "v6-pin",
  "label": "index.js:7962 — V-6 / V-7 / §P endpoints + triggers (PLAN-capp-v6-gaps-r4; #436–#438)",
  "file": "index.js",
  "now": "\n// V-6 delivery PIN on high-value capp orders (PLAN-capp-v6-gaps-r4 V-6): the driver's verify / state reads, Central's audited override\n// (delivery-pin-endpoints.js over delivery-pin.js's cores), and the terminal purge of the PIN value (decision + audit kept)\nconst PIN_EP = require('./delivery-pin-endpoints').makePinEndpoints({ getAuth, getDatabase, authorizeDispatcher: authorizeDispatcherActionWithUid });\nexports.verifyDeliveryPin = onRequest({ region: 'us-central1', cors: true, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 }, PIN_EP.verifyDeliveryPin);\nexports.deliveryPinState = onRequest({ region: 'us-central1', cors: true, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 }, PIN_EP.deliveryPinState);\nexports.overrideDeliveryPin = onRequest({ region: 'us-central1', cors: true, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 }, PIN_EP.overrideDeliveryPin);\nexports.projectDeliveryPin = onValueWritten({ ref: '/delivery_pins/{orderId}', region: 'us-central1', retry: true }, async (event) => { await require('./delivery-pin').projectPin(getDatabase(), event.params.orderId); });   // r4.2 §2.5 the audit / alert / active-index projector\nexports.pinOnOrderStatus = onValueWritten({ ref: '/orders/{orderId}/status', region: 'us-central1', retry: true }, async (event) => {\n  const status = event.data.after.val();\n  try { await require('./delivery-pin').pinOnOrderStatus(getDatabase(), event.params.orderId, status, Date.now()); if (require('./sweep-pending').HEAL_TERMINAL_STATUSES.has(status)) await require('./order-private').revokeGuestKeys(getDatabase(), event.params.orderId); } catch (e) { console.error('pinOnOrderStatus: purge failed', e && e.code ? e.code : 'error'); throw e; }\n});\n// the PIN setting in the portal's Sherpa-admin area (the Envío gate admit(), CAS on version; the portal field is portal-ui's)\nconst PIN_ADMIN = require('./delivery-pin-admin').makePinAdmin({ verifyIdToken: (t) => getAuth().verifyIdToken(t), getDatabase });\nexports.getDeliveryPinConfig = onRequest({ region: 'us-central1', cors: require('./portal/origins').PORTAL_ORIGINS, timeoutSeconds: 30, memory: '256MiB', maxInstances: 2 }, PIN_ADMIN.getDeliveryPinConfig);\nexports.setDeliveryPinConfig = onRequest({ region: 'us-central1', cors: require('./portal/origins').PORTAL_ORIGINS, timeoutSeconds: 30, memory: '256MiB', maxInstances: 2 }, PIN_ADMIN.setDeliveryPinConfig);\n// §P the owner-checked private read (PLAN-capp-v6-gaps-r4 §P): the PIN + the consenting driver's phone, to the order's owner only\nconst ORDER_PRIVATE = require('./order-private').makeOrderPrivate({ verifyIdToken: (t) => getAuth().verifyIdToken(t), getDatabase });\nexports.getOrderPrivate = onRequest({ region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 }, ORDER_PRIVATE.getOrderPrivate);\n",
  "was": ""
 },
 {
  "layer": "v6-pin",
  "label": "delivery/pricing-admin-core.js:311 — V-6 exports admit (the ONE Sherpa-admin gate)",
  "file": "delivery/pricing-admin-core.js",
  "now": "module.exports = { PATH, CAPS, LIMITS, HISTORY_MAX, READ_BYTES_AT_CAPS, validateWrite, historyOk, getDeliveryPricingCore, setDeliveryPricingCore, admit };   // admit: the ONE Sherpa-admin gate (V-6 reuses it)\n",
  "was": "module.exports = { PATH, CAPS, LIMITS, HISTORY_MAX, READ_BYTES_AT_CAPS, validateWrite, historyOk, getDeliveryPricingCore, setDeliveryPricingCore };\n"
 }

]);
// INNER (advisor ruling (A), 11-25): the NEWEST layer's exact-line swaps that interleave with, or sit inside, the HUNKS above (one
// file's HUNKS must stay in diff order AND grouped by layer, so a scattered newer layer cannot be appended to them). Peeled FIRST,
// newest-first, each exactly once (else it throws: tamper / duplicate); the HUNKS are then the diff of (file − INNER) vs BASE.
// Each swap is framed '\n<line>\n', so a less-indented twin line never matches inside a longer one.
const INNER = Object.freeze([
 {
  "layer": "payouts-oneclock",
  "label": "pixelpay-hosted-charge.js:99 — PAYOUTS one-clock (Codex #774 P2-2): the create's clock seam (clock = Date.now)",
  "file": "pixelpay-hosted-charge.js",
  "now": "\nasync function acquireHostedAttempt(db, orderId, pendingOrderRecord, fingerprint, now, cartBlocked = [], genId = genAttemptId, genTok = genPollToken, canonicalFp = null, refuseFresh = false, controlRefuseFresh = false, menuRefuseFresh = false, choiceRefuseFresh = false, extrasRefuseFresh = null, textBinding = null, incomingTip = 0, payerRefuseFresh = false, reuseGuard = null, ledgerSnap = null, clock = Date.now) {\n",
  "was": "\nasync function acquireHostedAttempt(db, orderId, pendingOrderRecord, fingerprint, now, cartBlocked = [], genId = genAttemptId, genTok = genPollToken, canonicalFp = null, refuseFresh = false, controlRefuseFresh = false, menuRefuseFresh = false, choiceRefuseFresh = false, extrasRefuseFresh = null, textBinding = null, incomingTip = 0, payerRefuseFresh = false, reuseGuard = null, ledgerSnap = null) {\n"
 },
 {
  "layer": "rtdb-gate",
  "label": "pixelpay-hosted-charge.js:104 — the RTDB in-flight-get gate wrap (PLAN-rtdb-get-once-race r9, lib/rtdb-gate)",
  "file": "pixelpay-hosted-charge.js",
  "now": "\n    const order = (await require('./lib/rtdb-gate').afterGets(orderRef, (r) => r.once('value'))).val();\n",
  "was": "\n    const order = (await orderRef.once('value')).val();\n"
 },
 {
  "layer": "rtdb-gate",
  "label": "pixelpay-hosted-charge.js:126 — the RTDB in-flight-get gate wrap (PLAN-rtdb-get-once-race r9, lib/rtdb-gate)",
  "file": "pixelpay-hosted-charge.js",
  "now": "\n      const att = (await require('./lib/rtdb-gate').afterGets(db.ref(`payment_attempts/${order.active_attempt_id}`), (r) => r.once('value'))).val();\n",
  "was": "\n      const att = (await db.ref(`payment_attempts/${order.active_attempt_id}`).once('value')).val();\n"
 },
 {
  "layer": "payouts-oneclock",
  "label": "pixelpay-hosted-charge.js:170 — PAYOUTS one-clock (advisor 12-08/12-09, Codex #774 P2-2, NOTE-payouts-hosted-one-clock-reader-proof): the hosted create stores the clock sampled inside the create updater, never the server sentinel nor the request nowTs",
  "file": "pixelpay-hosted-charge.js",
  "now": "\n        // ONE CLOCK (payouts, advisor 12-08/12-09; NOTE-payouts-hosted-created-at-two-clocks; Codex #774 P2-2): a CONCRETE created_at sampled\n        // HERE, inside the create updater — never the server sentinel (the SDK sends the raw node, the server would stamp ITS arrival time, but\n        // hands back the LOCAL estimate, which withCommittedCreatedAt freezes into the ledger snapshot) and never the request's nowTs (the awaited\n        // work before this CAS would move the ledger day / rate / payee). Every reader takes the COMMITTED value: the order's created_at = the\n        // frozen snapshot's = the attempt's hosted_created_at; the gap to the commit is this updater's own run.\n        return { ...pendingOrderRecord, created_at: clock(), active_attempt_id: decided.newAaid, payment_fingerprint: freshFp };\n",
  "was": "\n        return { ...pendingOrderRecord, active_attempt_id: decided.newAaid, payment_fingerprint: freshFp };\n"
 },
 {
  "layer": "payouts-oneclock",
  "label": "pixelpay-hosted-charge.js:234 — PAYOUTS one-clock (Codex #774 P2-2): a create's attempt is timed by the COMMITTED order",
  "file": "pixelpay-hosted-charge.js",
  "now": "\n          hosted_created_at: decided.kind === 'create' ? committed.created_at : now,   // a create's attempt is timed by the COMMITTED order (one clock); install / recover / rotate: the attempt's own time\n",
  "was": "\n          hosted_created_at: now,\n"
 },
 {
  "layer": "rtdb-gate",
  "label": "pixelpay-hosted-charge.js:252 — the RTDB in-flight-get gate wrap (PLAN-rtdb-get-once-race r9, lib/rtdb-gate)",
  "file": "pixelpay-hosted-charge.js",
  "now": "\n  const order = (await require('./lib/rtdb-gate').afterGets(db.ref(`orders/${orderId}`), (r) => r.once('value'))).val();\n",
  "was": "\n  const order = (await db.ref(`orders/${orderId}`).once('value')).val();\n"
 },
 {
  "layer": "rtdb-gate",
  "label": "pixelpay-hosted-charge.js:285 — the RTDB in-flight-get gate wrap (PLAN-rtdb-get-once-race r9, lib/rtdb-gate)",
  "file": "pixelpay-hosted-charge.js",
  "now": "\n  const att = (await require('./lib/rtdb-gate').afterGets(db.ref(`payment_attempts/${order.active_attempt_id}`), (r) => r.once('value'))).val();\n",
  "was": "\n  const att = (await db.ref(`payment_attempts/${order.active_attempt_id}`).once('value')).val();\n"
 },
 {
  "layer": "duid-gate",
  "label": "rewards-reserve.js — 5f deleted_uids gate r2 (Codex #1045, advisor 12-22): line 34 — THE gated tomb read (member-auth readTomb) / an unknown tombstone read is never a guest",
  "file": "rewards-reserve.js",
  "now": "\n  return (await require('./member-auth').readTomb(db, uid)).exists();   // 5f 12-22 (Codex #1045 P1): THE gated tomb read (SDK #10653 beside cappMemberUid's listener); a failure throws, caught below ⇒ today's {ok:false, reason:'error'}\n",
  "was": "\n  return (await db.ref(`deleted_uids/${uid}`).get()).val() != null;\n"
 },
 {
  "layer": "rtdb-gate",
  "label": "rewards-reserve.js:59 — the RTDB in-flight-get gate wrap (PLAN-rtdb-get-once-race r9, lib/rtdb-gate)",
  "file": "rewards-reserve.js",
  "now": "\n    const rec = (await require('./lib/rtdb-gate').gatedGet(db.ref(`user_rewards/${uid}/${rid}/reservations/${orderId}`))).val();\n",
  "was": "\n    const rec = (await db.ref(`user_rewards/${uid}/${rid}/reservations/${orderId}`).get()).val();\n"
 },
 {
  "layer": "rtdb-gate",
  "label": "rewards-reserve.js:532 — the RTDB in-flight-get gate wrap (PLAN-rtdb-get-once-race r9, lib/rtdb-gate)",
  "file": "rewards-reserve.js",
  "now": "\n          const order = (await require('./lib/rtdb-gate').gatedGet(db.ref(`orders/${orderId}`))).val();\n",
  "was": "\n          const order = (await db.ref(`orders/${orderId}`).get()).val();\n"
 },
 {
  "layer": "rtdb-gate",
  "label": "pixelpay-confirm.js:238 — the RTDB in-flight-get gate wrap (PLAN-rtdb-get-once-race r9, lib/rtdb-gate)",
  "file": "pixelpay-confirm.js",
  "now": "\n  const preOrder = (await require('./lib/rtdb-gate').afterGets(orderRef, (r) => r.once('value'))).val();\n",
  "was": "\n  const preOrder = (await orderRef.once('value')).val();\n"
 },
 {
  "layer": "rtdb-gate",
  "label": "delivery/zone-resume.js:40 — the RTDB in-flight-get gate wrap (PLAN-rtdb-get-once-race r9, lib/rtdb-gate)",
  "file": "delivery/zone-resume.js",
  "now": "\n  return deliveryResumeRefusal(db, (await require('../lib/rtdb-gate').gatedGet(db.ref(`orders/${orderId}`))).val(), pricingP);\n",
  "was": "\n  return deliveryResumeRefusal(db, (await db.ref(`orders/${orderId}`).get()).val(), pricingP);\n"
 },
 {
  "layer": "min-version",
  "label": "index.js — min-version gate (PLAN-driver-min-version-gate r2 B): the gate module (one require, on the sequencing require line)",
  "file": "index.js",
  "now": "\nconst { stackCopies } = require('./sequencing/plan-stack'); const BG = require('./driver-build-gate');   // PLAN-driver-min-version-gate r2 B: the min driver build gate\n",
  "was": "\nconst { stackCopies } = require('./sequencing/plan-stack');\n"
 },
 {
  "layer": "entry-mode",
  "label": "index.js — entry-mode r1 (PLAN-5f-entry-mode-verified): «app order» from the resolved mode",
  "file": "index.js",
  "now": "\n  if (!ridDefaulted) console.log(`createOrder: restaurant_id=${restaurantId}`); const entryMode = require('./entry-mode').applyEntryMode(body, { rid: restaurantId, clientHdr }); if (entryMode.refuse) return res.status(400).json({ error: entryMode.refuse });   // entry-mode r1: «app order» from VERIFIED facts (the manifest), resolved ONCE here (createOrder), before the tip check and the guest gates\n",
  "was": "\n  if (!ridDefaulted) console.log(`createOrder: restaurant_id=${restaurantId}`);\n"
 },
 {
  "layer": "duid-gate",
  "label": "index.js — 5f deleted_uids gate (advisor 12-21): createOrder's attribution read of deleted_uids through lib/rtdb-gate gatedGet (cappMemberUid's gated listener on this path — SDK #10653)",
  "file": "index.js",
  "now": "\n        const tomb = await require('./member-auth').readTomb(getDatabase(), dec.uid);   // H10: a tombstoned account never re-accrues; 5f 12-21: GATED (cappMemberUid's gated listener on this path runs in this function — SDK #10653); 12-22: an unknown read throws TOMB_UNKNOWN\n",
  "was": "\n        const tomb = await getDatabase().ref('deleted_uids/' + dec.uid).get();   // H10: a tombstoned account never re-accrues\n"
 },
 {
  "layer": "account-delete-s3",
  "label": "index.js:866 — S-3 deleteAccount refuses mid-order (PLAN-capp-C1-account-deletion r3 §4) · entry-mode r1: reads the RESOLVED mode, not the client header",
  "file": "index.js",
  "now": "\n        customer_uid = await require('./member-auth').cappMemberUid(getDatabase(), entryMode.mode, attributionUid(dec, tomb.exists()));   // S-3: app orders only (the RESOLVED mode)\n",
  "was": "\n        customer_uid = attributionUid(dec, tomb.exists());\n"
 },
 {
  "layer": "duid-gate",
  "label": "index.js — 5f deleted_uids gate r2 (Codex #1045, advisor 12-22): line 870 — THE gated tomb read (member-auth readTomb) / an unknown tombstone read is never a guest",
  "file": "index.js",
  "now": "\n    } catch (e) { if (require('./member-auth').isTombUnknown(e)) return require('./member-auth').answerTombUnknown(res, 'createOrder'); /* malformed/expired/foreign → ignore, treat as guest; 5f 12-22: an UNKNOWN tombstone read is never a guest (Codex #1045 P2) — refused retryable before any write */ }\n",
  "was": "\n    } catch (_) { /* malformed/expired/foreign/tomb-read-failure → ignore, treat as guest */ }\n"
 },
 {
  "layer": "entry-mode",
  "label": "index.js — entry-mode r1 (PLAN-5f-entry-mode-verified): «app order» from the resolved mode",
  "file": "index.js",
  "now": "\n  const cappGuestRefusal = require('./checkout-guest-gate').createOrderRefusal(entryMode.mode, customer_uid, body);\n",
  "was": "\n  const cappGuestRefusal = require('./checkout-guest-gate').createOrderRefusal(clientHdr, customer_uid, body);\n"
 },
 {
  "layer": "v6-pin-inner",
  "label": "index.js:1294 — V-6 / V-7 / §P one-line swap (PLAN-capp-v6-gaps-r4; #436–#438) (+ PAYOUTS S8b-L: snapshotOf is handed the order's priced lines)",
  "file": "index.js",
  "now": "\n    heldUpdates[LA().allocPath(orderId)] = LA().snapshotOf(heldUpdates[`orders/${orderId}`], LA().modeOf({ body, clientHdr }), require('./ledger/alloc-lines').linesFor({ record: heldUpdates[`orders/${orderId}`], body, restaurantId, tables: pricingTables })); Object.assign(heldUpdates, await require('./delivery-pin').pinUpdatesFor(db, orderId, heldUpdates[LA().allocPath(orderId)], { owner_uid: customer_uid, now: Date.now() }));   // LEDGER S1: rides the held order's own multi-path update\n",
  "was": "\n    heldUpdates[LA().allocPath(orderId)] = LA().snapshotOf(heldUpdates[`orders/${orderId}`], LA().modeOf({ body, clientHdr }));   // LEDGER S1: rides the held order's own multi-path update\n"
 },
 {
  "layer": "v6-pin-inner",
  "label": "index.js:1343 — V-6 / V-7 / §P one-line swap (PLAN-capp-v6-gaps-r4; #436–#438) (+ PAYOUTS S8b-L: snapshotOf is handed the order's priced lines)",
  "file": "index.js",
  "now": "\n  updates[LA().allocPath(orderId)] = LA().snapshotOf(updates[`orders/${orderId}`], LA().modeOf({ body, clientHdr }), require('./ledger/alloc-lines').linesFor({ record: updates[`orders/${orderId}`], body, restaurantId, tables: pricingTables })); Object.assign(updates, await require('./delivery-pin').pinUpdatesFor(db, orderId, updates[LA().allocPath(orderId)], { owner_uid: customer_uid, now: Date.now() }));   // LEDGER S1: rides the order's own multi-path update\n",
  "was": "\n  updates[LA().allocPath(orderId)] = LA().snapshotOf(updates[`orders/${orderId}`], LA().modeOf({ body, clientHdr }));   // LEDGER S1: rides the order's own multi-path update\n"
 },
 {
  "layer": "v6-pin-inner",
  "label": "index.js:1435 — V-6 / V-7 / §P one-line swap (PLAN-capp-v6-gaps-r4; #436–#438)",
  "file": "index.js",
  "now": "\n  return res.status(200).json({ ok: true, order_id: orderId, tracking_token: trackingToken, ...(require('./order-private').noStore(res, await require('./order-private').placementFields(db, { orderId, record: updates[`orders/${orderId}`], mode: LA().modeOf({ body, clientHdr }), now: Date.now() }))) });\n",
  "was": "\n  return res.status(200).json({ ok: true, order_id: orderId, tracking_token: trackingToken });\n"
 },
 {
  "layer": "rtdb-gate",
  "label": "index.js:1511 — the RTDB in-flight-get gate wrap (PLAN-rtdb-get-once-race r9, lib/rtdb-gate)",
  "file": "index.js",
  "now": "\n      verifyIdToken: (t) => getAuth().verifyIdToken(t), isTombstoned: async (uid) => (await require('./lib/rtdb-gate').gatedGet(getDatabase().ref('deleted_uids/' + uid))).exists(),\n",
  "was": "\n      verifyIdToken: (t) => getAuth().verifyIdToken(t), isTombstoned: async (uid) => (await getDatabase().ref('deleted_uids/' + uid).get()).exists(),\n"
 },
 {
  "layer": "entry-mode",
  "label": "index.js — entry-mode r1 (PLAN-5f-entry-mode-verified): «app order» from the resolved mode",
  "file": "index.js",
  "now": "\n  if (!ridDefaulted) console.log(`chargeOnlineOrder: restaurant_id=${restaurantId}`); const entryMode = require('./entry-mode').applyEntryMode(body, { rid: restaurantId, clientHdr }); if (entryMode.refuse) return res.status(400).json({ error: entryMode.refuse });   // entry-mode r1: «app order» from VERIFIED facts (the manifest), resolved ONCE here (chargeOnlineOrder), before the tip check and the guest gates\n",
  "was": "\n  if (!ridDefaulted) console.log(`chargeOnlineOrder: restaurant_id=${restaurantId}`);\n"
 },
 {
  "layer": "entry-mode",
  "label": "index.js — entry-mode r1 (PLAN-5f-entry-mode-verified): «app order» from the resolved mode",
  "file": "index.js",
  "now": "\n  if (fields.payment_method !== 'online' && entryMode.mode === 'app'\n    && (await require('./checkout-guest-gate').chargeUidOf(req, { getAuth, getDatabase, attributionUid, mode: entryMode.mode })) === null) {\n",
  "was": "\n  if (fields.payment_method !== 'online' && clientHdr.deployment === 'orders-app'\n    && (await require('./checkout-guest-gate').chargeUidOf(req, { getAuth, getDatabase, attributionUid })) === null) {\n"
 },
 {
  "layer": "duid-gate",
  "label": "index.js — 5f deleted_uids gate r2 (Codex #1045, advisor 12-22): line 1620 — THE gated tomb read (member-auth readTomb) / an unknown tombstone read is never a guest",
  "file": "index.js",
  "now": "\n  // (missing/malformed/expired/tombstoned/guest → null → the charge is UNAFFECTED). Deadline: member-auth.identityDeadline — forms 1.5 s\n",
  "was": "\n  // (missing/malformed/expired/tombstoned/guest/timeout → null → the charge is UNAFFECTED). 1.5s deadline so a\n"
 },
 {
  "layer": "duid-gate",
  "label": "index.js — 5f deleted_uids gate r2 (Codex #1045, advisor 12-22): line 1621 — THE gated tomb read (member-auth readTomb) / an unknown tombstone read is never a guest",
  "file": "index.js",
  "now": "\n  // → guest (unchanged); app 8 s → 503 retryable (owner 12-22: latency, never a member's re-sign-in). A client-supplied uid is never trusted.\n",
  "was": "\n  // hung verifyIdToken/tomb-read never delays the hosted-checkout mint. A client-supplied uid is never trusted.\n"
 },
 {
  "layer": "s1-admission",
  "label": "index.js:1621 — S-3 account-delete + S-1 eligibility extraction (PLAN-capp-C1-account-deletion r3 §4.6 · PLAN-capp-S1-admission r4 §2.2.1: the card handler calls member-auth.cappEligibleUid; ONE combined swap, advisor 12-05 option A)",
  "file": "index.js",
  "now": "\n          return require('./member-auth').cappEligibleUid(getDatabase(), entryMode.mode, dec);   // S-1: THE eligibility step (S-3: app orders only, the RESOLVED mode)\n",
  "was": "\n          if (dec && dec.customer === true && dec.uid) {\n            const tomb = await getDatabase().ref('deleted_uids/' + dec.uid).get();\n            return attributionUid(dec, tomb.exists());\n          }\n          return null;\n"
 },
 {
  "layer": "duid-gate",
  "label": "index.js — 5f deleted_uids gate r2 (Codex #1045, advisor 12-22): line 1631 — THE gated tomb read (member-auth readTomb) / an unknown tombstone read is never a guest",
  "file": "index.js",
  "now": "\n        require('./member-auth').identityDeadline(entryMode.mode),   // 5f 12-22 (owner: no member friction): app 8 s ⇒ 503 retryable, never a guest; forms 1.5 s ⇒ guest, unchanged\n",
  "was": "\n        new Promise((resolve) => setTimeout(() => resolve(null), 1500)),   // deadline → guest; never delay/fail a payment\n"
 },
 {
  "layer": "duid-gate",
  "label": "index.js — 5f deleted_uids gate r2 (Codex #1045, advisor 12-22): line 1633 — THE gated tomb read (member-auth readTomb) / an unknown tombstone read is never a guest",
  "file": "index.js",
  "now": "\n    } catch (e) { if (require('./member-auth').isTombUnknown(e)) return require('./member-auth').answerTombUnknown(res, 'chargeOnline'); customer_uid = null; }   // any other error → guest; 5f 12-22: an UNKNOWN tombstone read is never a guest — refused retryable before any write, hold or charge\n",
  "was": "\n    } catch (_) { customer_uid = null; }   // any error → guest\n"
 },
 {
  "layer": "entry-mode",
  "label": "index.js — entry-mode r1 (PLAN-5f-entry-mode-verified): «app order» from the resolved mode",
  "file": "index.js",
  "now": "\n    cappGuest = await require('./checkout-guest-gate').chargeGate({ mode: entryMode.mode, uid: customer_uid, body, rid: restaurantId, orderId, db,\n",
  "was": "\n    cappGuest = await require('./checkout-guest-gate').chargeGate({ clientHdr, uid: customer_uid, body, rid: restaurantId, orderId, db,\n"
 },
 {
  "layer": "s1-admission",
  "label": "index.js:1666 — S-1 the SDK intake admits with the SAME eligible identity (PLAN-capp-S1-admission r4 §2.2.3)",
  "file": "index.js",
  "now": "\n      || (await SDKI.admit(sdkDeps, { restaurantId, scheduledFor: Number.isFinite(sf) ? sf : null, uid: customer_uid }));   // S-1: the SAME eligible identity\n",
  "was": "\n      || (await SDKI.admit(sdkDeps, { restaurantId, scheduledFor: Number.isFinite(sf) ? sf : null }));\n"
 },
 {
  "layer": "rtdb-gate",
  "label": "index.js:1682 — the RTDB in-flight-get gate wrap (PLAN-rtdb-get-once-race r9, lib/rtdb-gate)",
  "file": "index.js",
  "now": "\n    probeOrder = (await require('./lib/rtdb-gate').afterGets(db.ref(`orders/${orderId}`), (r) => r.once('value'))).val();\n",
  "was": "\n    probeOrder = (await db.ref(`orders/${orderId}`).once('value')).val();\n"
 },
 {
  "layer": "rtdb-gate",
  "label": "index.js:2132 — the RTDB in-flight-get gate wrap (PLAN-rtdb-get-once-race r9, lib/rtdb-gate)",
  "file": "index.js",
  "now": "\n    returnBase = await resolveReturnBaseForCharge(restaurantId, process.env, { identity: s3bIdentity, entryMode: body.entry_mode, requestOrigin: req.get('origin'), readBrandId: () => require('./lib/rtdb-gate').gatedGet(db.ref(`restaurants/${restaurantId}/identity/brand_id`)).then((s) => s.val()) });\n",
  "was": "\n    returnBase = await resolveReturnBaseForCharge(restaurantId, process.env, { identity: s3bIdentity, entryMode: body.entry_mode, requestOrigin: req.get('origin'), readBrandId: () => db.ref(`restaurants/${restaurantId}/identity/brand_id`).get().then((s) => s.val()) });\n"
 },
 {
  "layer": "payouts-s8b-l",
  "label": "index.js:2250 — PAYOUTS S8b-L: the SDK finish context carries THIS request's priced lines (PLAN-payouts-s8b-L-proof r5)",
  "file": "index.js",
  "now": "\n      pendingOrderRecord, fingerprint, tipCents: TIP.ofBody(body), nowTs, lines: require('./ledger/alloc-lines').linesFor({ record: pendingOrderRecord, body, restaurantId, tables: pricingTables }),   // S8b-L: THIS request's priced lines\n",
  "was": "\n      pendingOrderRecord, fingerprint, tipCents: TIP.ofBody(body), nowTs,\n"
 },
 {
  "layer": "v6-pin-inner",
  "label": "index.js:2256 — V-6 / V-7 / §P one-line swap (PLAN-capp-v6-gaps-r4; #436–#438)",
  "file": "index.js",
  "now": "\n    if (!fin.respond && fin.status === 200 && fin.body && typeof fin.body === 'object') Object.assign(fin.body, require('./order-private').noStore(res, await require('./order-private').placementFields(db, { orderId, record: pendingOrderRecord, mode: LA().modeOf({ sdk: true, body, clientHdr }), guest: cappGuest && cappGuest.guest, now: Date.now() }))); return fin.respond ? fin.respond(res) : res.status(fin.status).json(fin.body);\n",
  "was": "\n    return fin.respond ? fin.respond(res) : res.status(fin.status).json(fin.body);\n"
 },
 {
  "layer": "payouts-s8b-l",
  "label": "index.js:2267 — PAYOUTS S8b-L: the hosted claim's snapshot carries its priced lines (PLAN-payouts-s8b-L-proof r5)",
  "file": "index.js",
  "now": "\n      LA().snapshotOf(pendingOrderRecord, LA().modeOf({ body, clientHdr }), require('./ledger/alloc-lines').linesFor({ record: pendingOrderRecord, body, restaurantId, tables: pricingTables })),   // LEDGER S1: rides the exclusive payment_attempts claim (+ S8b-L lines)\n",
  "was": "\n      LA().snapshotOf(pendingOrderRecord, LA().modeOf({ body, clientHdr })),   // LEDGER S1: rides the exclusive payment_attempts claim\n"
 },
 {
  "layer": "v6-pin-inner",
  "label": "index.js:2291 — V-6 / V-7 / §P one-line swap (PLAN-capp-v6-gaps-r4; #436–#438)",
  "file": "index.js",
  "now": "\n  await require('./delivery-pin').pinAfterAcquire(db, orderId, pendingOrderRecord, LA().modeOf({ body, clientHdr }), Date.now()); /* V-6: the PIN after a successful acquire (advisor 11-27) */ /* ── 1C TASK 5 — THE CARD-PATH MONEY DECISION, AS ONE RUNNABLE UNIT ─────────────────────────\n",
  "was": "\n  /* ── 1C TASK 5 — THE CARD-PATH MONEY DECISION, AS ONE RUNNABLE UNIT ─────────────────────────\n"
 },
 {
  "layer": "v6-pin-inner",
  "label": "index.js:2435 — V-6 / V-7 / §P one-line swap (PLAN-capp-v6-gaps-r4; #436–#438)",
  "file": "index.js",
  "now": "\n    ...(cappGrant ? { signup_grant: cappGrant } : {}), ...(require('./order-private').noStore(res, await require('./order-private').placementFields(db, { orderId, record: pendingOrderRecord, mode: LA().modeOf({ body, clientHdr }), guest: cappGuest && cappGuest.guest, now: Date.now() }))),\n",
  "was": "\n    ...(cappGrant ? { signup_grant: cappGrant } : {}),\n"
 },
 {
  "layer": "staff-push-s2",
  "label": "index.js sendStaffPush — S2 / Codex #414: the failed-send log carries no uid / order id",
  "file": "index.js",
  "now": "\n    console.error(`sendStaffPush: failed status=${res.statusCode} (${String(payload.tag).split(':')[0]})`);   // S2 / Codex #414: no uid, no order id\n",
  "was": "\n    console.error(`sendStaffPush: ${uid} status=${res.statusCode} (${payload.tag})`);\n"
 },
 {
  "layer": "staff-push-s2",
  "label": "index.js fanoutStaffPush — S2: CURRENT dispatchers only; confirmed non-dispatchers pruned (PLAN-brand-agnostic-convergence r9, #334-4)",
  "file": "index.js",
  "now": "\n  const settled = await Promise.allSettled((await require('./staff-push').staffRecipients(db, all)).map((uid) => sendStaffPush(db, uid, payload)));   // S2: CURRENT dispatchers only; confirmed non-dispatchers pruned\n",
  "was": "\n  const settled = await Promise.allSettled(Object.keys(all).map((uid) => sendStaffPush(db, uid, payload)));\n"
 },
 {
  "layer": "staff-push-s2",
  "label": "index.js fanoutStaffPush — S2 / Codex #414: the success log carries the tag category only",
  "file": "index.js",
  "now": "\n  console.log(`fanoutStaffPush: ${sent}/${settled.length} sent (${String(payload.tag).split(':')[0]})`);   // S2 / Codex #414: the tag's category only (no order id)\n",
  "was": "\n  console.log(`fanoutStaffPush: ${sent}/${settled.length} sent (${payload.tag})`);\n"
 },
 {
  "layer": "staff-push-b3",
  "label": "index.js:4016 — B3: the staff push counts + labels every restaurant from data (PLAN-brand-agnostic-convergence r9, audit G4)",
  "file": "index.js",
  "now": "\n    const brand = require('./staff-push').pushRidOf(after);   // B3: the order's OWN restaurant (no founder fallback)\n",
  "was": "\n    const brand = after.restaurant_id === 'la_musa' ? 'la_musa' : 'x_pizza';\n"
 },
 {
  "layer": "staff-push-b3",
  "label": "index.js:4027 — B3: the staff push counts + labels every restaurant from data (PLAN-brand-agnostic-convergence r9, audit G4); this swap also carries the adjacent S2 / Codex #415 redacted catch",
  "file": "index.js",
  "now": "\n      s = s || { last_sent_at: 0, pending: { ids: [] } };\n      if (!s.pending) s.pending = { ids: [] };   // B3: FLAT { <rid>: n, ids } — any restaurant, today's shape\n",
  "was": "\n      s = s || { last_sent_at: 0, pending: { x_pizza: 0, la_musa: 0, ids: [] } };\n      if (!s.pending) s.pending = { x_pizza: 0, la_musa: 0, ids: [] };\n"
 },
 {
  "layer": "staff-push-b3",
  "label": "index.js:4033 — B3: the staff push counts + labels every restaurant from data (PLAN-brand-agnostic-convergence r9, audit G4)",
  "file": "index.js",
  "now": "\n        s.pending = require('./staff-push').addPending(s.pending, brand, orderId);   // B3: fold into the grouped follow-up (a legacy buffer reads the same)\n",
  "was": "\n        s.pending[brand] = (s.pending[brand] || 0) + 1;           // fold into the grouped follow-up\n        s.pending.ids = [...(s.pending.ids || []), orderId];\n"
 },
 {
  "layer": "staff-push-b3",
  "label": "index.js:4040 — B3: the staff push counts + labels every restaurant from data (PLAN-brand-agnostic-convergence r9, audit G4); this swap also carries the adjacent S2 / Codex #415 redacted catch",
  "file": "index.js",
  "now": "\n      try { await fanoutStaffPush(db, { ...formatNewOrder(after, (await require('./staff-push').staffLabels(db, [brand]))[brand]), tag: 'neworder', data: { orderId } }); }   // B3: the label from identity\n      catch (e) { console.error('notifyStaffOnNewOrder: fanout failed', (e && (e.code || e.name)) || 'error'); }   // S2 / Codex #415: no order id, no message (a read error can carry a path)\n",
  "was": "\n      try { await fanoutStaffPush(db, { ...formatNewOrder(after), tag: 'neworder', data: { orderId } }); }\n      catch (e) { console.error(`notifyStaffOnNewOrder: fanout failed for ${orderId}`, e.message); }\n"
 },
 {
  "layer": "staff-push-b3",
  "label": "index.js:4061 — B3: the staff push counts + labels every restaurant from data (PLAN-brand-agnostic-convergence r9, audit G4)",
  "file": "index.js",
  "now": "\n      const total = Object.values(require('./staff-push').pendingCounts(s.pending)).reduce((a, b) => a + b, 0);   // B3: every restaurant\n",
  "was": "\n      const total = (s.pending.x_pizza || 0) + (s.pending.la_musa || 0);\n"
 },
 {
  "layer": "staff-push-b3",
  "label": "index.js:4066 — B3: the staff push counts + labels every restaurant from data (PLAN-brand-agnostic-convergence r9, audit G4)",
  "file": "index.js",
  "now": "\n      s.pending = { ids: [] };   // B3\n",
  "was": "\n      s.pending = { x_pizza: 0, la_musa: 0, ids: [] };\n"
 },
 {
  "layer": "staff-push-b3",
  "label": "index.js:4072 — B3: the staff push counts + labels every restaurant from data (PLAN-brand-agnostic-convergence r9, audit G4); this swap also carries the adjacent S2 / Codex #415 redacted catch",
  "file": "index.js",
  "now": "\n      try { await fanoutStaffPush(db, { ...formatGrouped(toSend, await require('./staff-push').staffLabels(db, Object.keys(require('./staff-push').pendingCounts(toSend)))), tag: 'neworder', data: {} }); }   // B3: labels from identity\n      catch (e) { console.error('flushStaffPushQueue: fanout failed', (e && (e.code || e.name)) || 'error'); }   // S2 / Codex #415: no message (a read error can carry a path)\n",
  "was": "\n      try { await fanoutStaffPush(db, { ...formatGrouped(toSend), tag: 'neworder', data: {} }); }\n      catch (e) { console.error('flushStaffPushQueue: fanout failed', e.message); }\n"
 },
 {
  "layer": "staff-push-s2",
  "label": "index.js sweepStuckOrders — S2 / Codex #415: the fan-out-failure log carries no order id",
  "file": "index.js",
  "now": "\n        } catch (e) { console.error('sweepStuckOrders: fanout failed', (e && (e.code || e.name)) || 'error'); }   // S2 / Codex #415: no order id, no message\n",
  "was": "\n        } catch (e) { console.error(`sweepStuckOrders: fanout failed for ${orderId}`, e.message); }\n"
 },
 {
  "layer": "v6-pin-inner",
  "label": "index.js:4461 — V-6 / V-7 / §P one-line swap (PLAN-capp-v6-gaps-r4; #436–#438)",
  "file": "index.js",
  "now": "\n  await assertDriverCallerActive(uid, request.auth?.token, { db: getDatabase(), auth: getAuth(), HttpsError }); await require('./driver-consent').assertContactConsent(getDatabase(), uid, HttpsError);   // S1a §6; V-7: the contact-consent gate (flagged)\n",
  "was": "\n  await assertDriverCallerActive(uid, request.auth?.token, { db: getDatabase(), auth: getAuth(), HttpsError });   // S1a §6\n"
 },
 {
  "layer": "v6-pin-inner",
  "label": "index.js:5760 — V-6 / V-7 / §P one-line swap (PLAN-capp-v6-gaps-r4; #436–#438)",
  "file": "index.js",
  "now": "\n    const data = await require('./inbound-redact').redactEventData(getDatabase(), event.data || {});   // #436 P2-8 (r4.2 §2.6): an active PIN never reaches a sink\n",
  "was": "\n    const data = event.data || {};\n"
 },
 {
  "layer": "min-version",
  "label": "index.js — min-version gate (PLAN-driver-min-version-gate r2 B + Codex #864/#872): pickEligibleDriver: the candidate filter — ONE bounded floor read per call (the ONLY gate: no post-claim re-check, Codex #872); the sweep run scope rides in opts",
  "file": "index.js",
  "now": "\n  if (!(await BG.keepEligible(db, eligible, drivers, opts && opts.gateRun))) return null;   // min-version gate (ONE floor read per call, bounded): absent ⇒ eligible.length === 0 as before; set ⇒ below-floor / unreported dropped; bad / stalled ⇒ none + one alert\n",
  "was": "\n  if (eligible.length === 0) return null;\n"
 },
 {
  "layer": "min-version",
  "label": "index.js — min-version gate (PLAN-driver-min-version-gate r2 B + Codex #864/#872): sweep: ONE gate scope per run (the first stall fails the rest of THIS run closed, once)",
  "file": "index.js",
  "now": "\n    const seqStart = now; let seqPlans = 0; let seqOn = null; const gateRun = BG.runScope();   // min-version: ONE gate scope per sweep run (a stall fails the rest of THIS run closed, once) · stacked-seq r5 T5: ≤ 2 plans per tick, only while < 60 s of 120 elapsed\n",
  "was": "\n    const seqStart = now; let seqPlans = 0; let seqOn = null;   // stacked-seq r5 T5: ≤ 2 plans per tick, only while < 60 s of 120 elapsed\n"
 },
 {
  "layer": "gcp-cost-p1a",
  "label": "index.js sweepPendingOrders — gcp-cost S2b P1a (Codex #827 P1-2): destructure `orders` from the config/tasks batch (acquired in parallel), replacing ordersSnap",
  "file": "index.js",
  "now": "\n    const [sweepEnabledSnap, autoEnabledSnap, tasksSnap, ordersFeed] = await Promise.all([\n",
  "was": "\n    const [sweepEnabledSnap, autoEnabledSnap, ordersSnap, tasksSnap] = await Promise.all([\n"
 },
 {
  "layer": "gcp-cost-p1a",
  "label": "index.js sweepPendingOrders — gcp-cost S2b P1a (Codex #827 P1-2): the full /orders read leaves the batch and the bounded acquisition (readFeedOrders) JOINS it as a parallel arg (the tasks read gains a trailing comma)",
  "file": "index.js",
  "now": "\n      db.ref('tasks').once('value'),\n      require('./sweep-acquire').readFeedOrders(db, 'p1a', { terminalStatuses: HEAL_TERMINAL_STATUSES })   // gcp-cost S2b (Codex #827 P1-2): bounded P1a status feed acquired IN PARALLEL with config/tasks (asm18 parallel acquisition restored so OFF/fallback stays within the 60s sequencing budget); rule-27 fallback to the full /orders read on OFF / unreadable flag / acquire timeout inside readFeedOrders; flag default OFF ⇒ asm18 byte-equivalent\n",
  "was": "\n      db.ref('orders').once('value'),\n      db.ref('tasks').once('value')\n"
 },
 {
  "layer": "gcp-cost-p1a",
  "label": "index.js sweepPendingOrders — gcp-cost S2b P1a (Codex #827 P1-2): orders = the bounded feed destructured from the parallel batch (ordersFeed), replacing the serial ordersSnap.val()",
  "file": "index.js",
  "now": "\n    const orders = ordersFeed;   // gcp-cost S2b: the bounded feed from the parallel batch above (COMPLEMENT of HEAL_TERMINAL_STATUSES, complete for the heal + offer passes)\n",
  "was": "\n    const orders = ordersSnap.val() || {};\n"
 },
 {
  "layer": "min-version",
  "label": "index.js — min-version gate (PLAN-driver-min-version-gate r2 B + Codex #864/#872): sweep: the run scope rides into pickEligibleDriver",
  "file": "index.js",
  "now": "\n      const chosen = await pickEligibleDriver(db, [], hubLat, hubLng, { ...(seqOn ? { stackFilter: { newOid: orderId } } : {}), gateRun });\n",
  "was": "\n      const chosen = await pickEligibleDriver(db, [], hubLat, hubLng, seqOn ? { stackFilter: { newOid: orderId } } : undefined);\n"
 },
 {
  "layer": "d9-server-now",
  "label": "index.js getPublicMenu — D-9 (BUILD-capp-C8-r4 §2): server_now on the 200 envelope, outside the ETag",
  "file": "index.js",
  "now": "\n        menu: menu.body, server_now: Date.now(),   // D-9 (BUILD-capp-C8-r4 §2): transport time for the capp's «Cierra en N min» — on the ENVELOPE only, outside menu.etag (over menu.body), so never on a 304\n",
  "was": "\n        menu: menu.body,\n"
 },
 {
  "layer": "rtdb-gate",
  "label": "index.js:7325 — the RTDB in-flight-get gate wrap (PLAN-rtdb-get-once-race r9, lib/rtdb-gate)",
  "file": "index.js",
  "now": "\n      const prof = (await require('./lib/rtdb-gate').gatedGet(profRef)).val();\n",
  "was": "\n      const prof = (await profRef.get()).val();\n"
 },
 {
  "layer": "entry-mode",
  "label": "index.js — entry-mode r1 (PLAN-5f-entry-mode-verified): «app order» from the resolved mode",
  "file": "index.js",
  "now": "\n      if (ridError) return res.status(400).json({ ok: false, error: 'bad_request', detail: ridError }); const entryMode = require('./entry-mode').applyEntryMode(body, { rid: restaurantId, clientHdr }); if (entryMode.refuse) return res.status(400).json({ ok: false, error: entryMode.refuse });   // entry-mode r1: «app order» from VERIFIED facts (the manifest), resolved ONCE here (quoteOrder), before the tip check and the guest gates\n",
  "was": "\n      if (ridError) return res.status(400).json({ ok: false, error: 'bad_request', detail: ridError });\n"
 },
 {
  "layer": "entry-mode",
  "label": "index.js — entry-mode r1 (PLAN-5f-entry-mode-verified): «app order» from the resolved mode",
  "file": "index.js",
  "now": "\n      if (ridError) return res.status(400).json({ ok: false, error: 'bad_request', detail: ridError }); const entryMode = require('./entry-mode').applyEntryMode(body, { rid: restaurantId, clientHdr }); if (entryMode.refuse) return res.status(400).json({ ok: false, error: entryMode.refuse });   // entry-mode r1: «app order» from VERIFIED facts (the manifest), resolved ONCE here (quoteRedemption), before the tip check and the guest gates\n",
  "was": "\n      if (ridError) return res.status(400).json({ ok: false, error: 'bad_request', detail: ridError });\n"
 },
 {
  "layer": "duid-gate",
  "label": "index.js — 5f deleted_uids gate (advisor 12-21): quoteRedemption's deleted_uids read through lib/rtdb-gate gatedGet (cappMemberUid's gated listener on this path — SDK #10653)",
  "file": "index.js",
  "now": "\n            const tomb = await require('./member-auth').readTomb(db, dec.uid);   // 5f 12-21: GATED (cappMemberUid's gated listener on this path runs in this function — SDK #10653); 12-22: an unknown read throws TOMB_UNKNOWN\n",
  "was": "\n            const tomb = await db.ref('deleted_uids/' + dec.uid).get();\n"
 },
 {
  "layer": "account-delete-s3",
  "label": "index.js:7463 — S-3 deleteAccount refuses mid-order (PLAN-capp-C1-account-deletion r3 §4) · entry-mode r1: reads the RESOLVED mode, not the client header",
  "file": "index.js",
  "now": "\n            customerUid = await require('./member-auth').cappMemberUid(db, entryMode.mode, attributionUid(dec, tomb.exists()));   // S-3: app orders only (the RESOLVED mode)\n",
  "was": "\n            customerUid = attributionUid(dec, tomb.exists());\n"
 },
 {
  "layer": "duid-gate",
  "label": "index.js — 5f deleted_uids gate r2 (Codex #1045, advisor 12-22): line 7495 — THE gated tomb read (member-auth readTomb) / an unknown tombstone read is never a guest",
  "file": "index.js",
  "now": "\n        } catch (e) { if (require('./member-auth').isTombUnknown(e)) return require('./member-auth').answerTombUnknown(res, 'quoteRedemption', { ok: false }); customerUid = null; }   // malformed/expired/foreign → guest; 5f 12-22: an UNKNOWN tombstone read is never a guest (Codex #1045 P2)\n",
  "was": "\n        } catch (_) { customerUid = null; }   // malformed/expired/foreign/tomb-read-failure → guest\n"
 },
 {
  "layer": "account-delete-s3",
  "label": "index.js:7506 — S-3 deleteAccount refuses mid-order (PLAN-capp-C1-account-deletion r3 §4)",
  "file": "index.js",
  "now": "\n  require('./account-delete').makeDeleteAccountHandler({ getAuth, getDatabase }),   // S-3 (PLAN-capp-C1 r3 §4.4 / §4.8): POST refuses mid-order; GET = status\n",
  "was": "\n  async (req, res) => {\n    try {\n      if (req.method !== 'POST') return res.status(405).json({ ok: false });\n      const idTok = req.get('x-firebase-id-token');\n      if (!idTok) return res.status(401).json({ ok: false });\n      let dec;\n      try { dec = await getAuth().verifyIdToken(idTok); }\n      catch (_) { return res.status(401).json({ ok: false }); }\n      if (!dec || dec.customer !== true || !dec.uid) return res.status(403).json({ ok: false });\n      const uid = dec.uid;   // only ever the CALLER's own account — a client can't pass someone else's uid\n      const db = getDatabase();\n      const pHash = (await db.ref(`user_profiles/${uid}/phone_hash`).get()).val();\n      await SE.deleteAccountCore(db, ACCOUNT, { uid, phoneHash: pHash, now: Date.now() });   // signup BC2: tombstone first, today's removals, auth_links\n      console.log(`deleteAccount: cleared account ${uid}`);\n      return res.status(200).json({ ok: true });\n    } catch (e) {\n      console.error('deleteAccount', e);\n      return res.status(500).json({ ok: false });\n    }\n  }\n"
 },
 {
  "layer": "pin-rollout",
  "label": "index.js — pin-rollout (PLAN-5f-pin-config-validator-rollout): the daily sweep projects the pending PIN audit payloads",
  "file": "index.js",
  "now": "\n    const db = getDatabase(); await require('./delivery-pin-config-audit').projectPending(db);   // the PIN setting's audit records a failed projection left pending (never throws)\n",
  "was": "\n    const db = getDatabase();\n"
 },
 {
  "layer": "account-delete-s3",
  "label": "index.js:7527 — S-3 deleteAccount refuses mid-order (PLAN-capp-C1-account-deletion r3 §4)",
  "file": "index.js",
  "now": "\n    // S-3 (r3 §4.6): every requested account completes once nothing blocks; an inactive account with an order in progress is skipped\n    const sw = await require('./account-delete').sweepAccounts(db, snap.val(), cutoff, Date.now());\n    const count = sw.removed;\n    if (sw.requestedDone || sw.skipped) console.log(`pruneInactiveAccounts: ${sw.requestedDone} requested deletion(s) completed, ${sw.skipped} skipped (order in progress)`);\n",
  "was": "\n    let count = 0;\n    for (const c of ACCOUNT.pruneCandidates(snap.val(), cutoff)) {\n      if (await SE.deleteAccountCore(db, ACCOUNT, { uid: c.uid, phoneHash: c.phoneHash, now: Date.now(), sweepCutoff: cutoff })) count++;\n    }\n"
 },
 {
  "layer": "pin-rollout",
  "label": "index.js — pin-rollout (PLAN-5f-pin-config-validator-rollout): the daily sweep projects the pending PIN audit payloads",
  "file": "index.js",
  "now": "\nconst PIN_ADMIN = require('./delivery-pin-admin').makePinAdmin({ verifyIdToken: (t) => getAuth().verifyIdToken(t), getDatabase, readRegistry: () => restaurantRegistry().readNow() });\n",
  "was": "\nconst PIN_ADMIN = require('./delivery-pin-admin').makePinAdmin({ verifyIdToken: (t) => getAuth().verifyIdToken(t), getDatabase });\n"
 },
 {
  "layer": "g6-s1",
  "label": "index.js — g6-s1 (PLAN-5f-G6-B13-admin-cores S1): the ONE Sherpa-admin gate moved to access/platform-admin.js; the admin reads + getSherpaSettings exported · g6-s2: the first admin writes, the preview read and the audit sweep exported · g6-s2: the first admin writes, the preview read and the audit sweep exported",
  "file": "index.js",
  "now": "\nexports.getOrderPrivate = onRequest({ region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 }, ORDER_PRIVATE.getOrderPrivate); exports.adminListBrands = require('./admin/functions').adminListBrands; exports.adminGetBrand = require('./admin/functions').adminGetBrand; exports.getSherpaSettings = require('./admin/functions').getSherpaSettings; exports.adminInitConfig = require('./admin/functions').adminInitConfig; exports.adminSetConfigSection = require('./admin/functions').adminSetConfigSection; exports.adminPublishConfig = require('./admin/functions').adminPublishConfig; exports.adminMaterialize = require('./admin/functions').adminMaterialize; exports.adminSetLocation = require('./admin/functions').adminSetLocation; exports.adminPreviewMessages = require('./admin/functions').adminPreviewMessages; exports.sweepAdminAudit = require('./admin/functions').sweepAdminAudit; exports.adminRename = require('./admin/functions').adminRename;   // G6 S1 (PLAN-5f-G6-B13-admin-cores): the «Restaurantes» Sherpa-admin reads + the merchant's read-only Sherpa settings; S2: the first admin writes, the preview read, the audit sweep\n",
  "was": "\nexports.getOrderPrivate = onRequest({ region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 }, ORDER_PRIVATE.getOrderPrivate);\n"
 },
 {
  "layer": "rtdb-gate",
  "label": "delivery/delivery-wire.js:57 — the RTDB in-flight-get gate wrap (PLAN-rtdb-get-once-race r9, lib/rtdb-gate)",
  "file": "delivery/delivery-wire.js",
  "now": "\n  const order = (await require('../lib/rtdb-gate').gatedGet(db.ref(`orders/${orderId}`))).val();\n",
  "was": "\n  const order = (await db.ref(`orders/${orderId}`).get()).val();\n"
 },
 {
  "layer": "rtdb-gate",
  "label": "delivery/delivery-wire.js:61 — the RTDB in-flight-get gate wrap (PLAN-rtdb-get-once-race r9, lib/rtdb-gate)",
  "file": "delivery/delivery-wire.js",
  "now": "\n    at = (await require('../lib/rtdb-gate').gatedGet(db.ref(`payment_attempts/${order.active_attempt_id}`))).val();\n",
  "was": "\n    at = (await db.ref(`payment_attempts/${order.active_attempt_id}`).get()).val();\n"
 },
 {
  "layer": "duid-gate",
  "label": "delivery/delivery-wire.js — 5f deleted_uids gate r2 (Codex #1045, advisor 12-22): line 145 — THE gated tomb read (member-auth readTomb) / an unknown tombstone read is never a guest",
  "file": "delivery/delivery-wire.js",
  "now": "\n        const dec = await getAuth().verifyIdToken(idTok).catch(() => null);   // malformed/expired/foreign → guest (pays envío), as before; 5f 12-22: so only the tombstone reads reach the catch below\n",
  "was": "\n        const dec = await getAuth().verifyIdToken(idTok);\n"
 },
 {
  "layer": "account-delete-s3",
  "label": "delivery/delivery-wire.js:146 — S-3 deleteAccount refuses mid-order (PLAN-capp-C1-account-deletion r3 §4) · entry-mode r1: reads the RESOLVED mode, not the client header",
  "file": "delivery/delivery-wire.js",
  "now": "\n        if (dec && dec.customer === true && dec.uid) uid = await require('../member-auth').cappMemberUid(db, isApp(body) ? 'app' : 'direct', attributionUid(dec, (await require('../lib/rtdb-gate').gatedGet(db.ref('deleted_uids/' + dec.uid))).exists()));   // S-3: capp only\n",
  "was": "\n        if (dec && dec.customer === true && dec.uid) uid = attributionUid(dec, (await db.ref('deleted_uids/' + dec.uid).get()).exists());\n"
 },
 {
  "layer": "duid-gate",
  "label": "delivery/delivery-wire.js — 5f deleted_uids gate r2 (Codex #1045, advisor 12-22): line 147 — THE gated tomb read (member-auth readTomb) / an unknown tombstone read is never a guest",
  "file": "delivery/delivery-wire.js",
  "now": "\n      } catch (_) { return { refuse: { ok: false, error: 'unavailable', retryable: true }, httpStatus: 503 }; }   // 5f 12-22 (Codex #1045 P2): a failed tombstone read (the gated get, or cappMemberUid's TOMB_UNKNOWN) is never a guest — retryable\n",
  "was": "\n      } catch (_) { uid = null; }   // malformed/expired/foreign → guest (pays envío)\n"
 },
 {
  "layer": "entry-mode",
  "label": "checkout-guest-gate.js — entry-mode r1 (PLAN-5f-entry-mode-verified): «app order» from the resolved mode",
  "file": "checkout-guest-gate.js",
  "now": "\nconst G = require('./checkout-guest-lib'); const { isAppGuest } = require('./entry-mode');   // entry-mode r1: the guest discriminator is the RESOLVED mode + the verified uid\n",
  "was": "\nconst G = require('./checkout-guest-lib');\n"
 },
 {
  "layer": "entry-mode",
  "label": "checkout-guest-gate.js — entry-mode r1 (PLAN-5f-entry-mode-verified): «app order» from the resolved mode",
  "file": "checkout-guest-gate.js",
  "now": "\nfunction createOrderRefusal(mode, uid, raw) {   // mode: the handler's RESOLVED entry mode (entry-mode.js), never a client header\n  if (!isAppGuest(mode, uid)) return null;\n",
  "was": "\nfunction createOrderRefusal(clientHdr, uid, raw) {\n  if (!G.isCappGuest(clientHdr, uid)) return null;\n"
 },
 {
  "layer": "entry-mode",
  "label": "checkout-guest-gate.js — entry-mode r1 (PLAN-5f-entry-mode-verified): «app order» from the resolved mode",
  "file": "checkout-guest-gate.js",
  "now": "\nasync function chargeGate({ mode, uid, body: raw, rid, orderId, db, now, OTP, normalizePhone }) {\n  if (!isAppGuest(mode, uid)) return null;                     // forms + members: nothing below runs\n",
  "was": "\nasync function chargeGate({ clientHdr, uid, body: raw, rid, orderId, db, now, OTP, normalizePhone }) {\n  if (!G.isCappGuest(clientHdr, uid)) return null;                     // forms + members: nothing below runs\n"
 },
 {
  "layer": "entry-mode",
  "label": "checkout-guest-gate.js — entry-mode r1 (PLAN-5f-entry-mode-verified): «app order» from the resolved mode",
  "file": "checkout-guest-gate.js",
  "now": "\nasync function chargeUidOf(req, { getAuth, getDatabase, attributionUid, deadlineMs = 1500, mode }) {   // mode: the resolved entry mode of this request\n",
  "was": "\nasync function chargeUidOf(req, { getAuth, getDatabase, attributionUid, deadlineMs = 1500 }) {\n"
 },
 {
  "layer": "duid-gate",
  "label": "checkout-guest-gate.js — 5f deleted_uids gate r2 (Codex #1045, advisor 12-22): line 87 — THE gated tomb read (member-auth readTomb) / an unknown tombstone read is never a guest",
  "file": "checkout-guest-gate.js",
  "now": "\n          const tomb = await require('./member-auth').readTomb(getDatabase(), dec.uid);   // 5f 12-22: THE gated tomb read; an unknown read throws ⇒ undefined below (never a guest)\n",
  "was": "\n          const tomb = await require('./lib/rtdb-gate').gatedGet(getDatabase().ref('deleted_uids/' + dec.uid));\n"
 },
 {
  "layer": "account-delete-s3",
  "label": "checkout-guest-gate.js:88 — S-3 deleteAccount refuses mid-order (PLAN-capp-C1-account-deletion r3 §4) · entry-mode r1: reads the RESOLVED mode, not the client header",
  "file": "checkout-guest-gate.js",
  "now": "\n          return require('./member-auth').cappMemberUid(getDatabase(), mode, attributionUid(dec, tomb.exists()));   // S-3: app orders only (the RESOLVED mode)\n",
  "was": "\n          return attributionUid(dec, tomb.exists());\n"
 },
 {
  "layer": "g6-s1",
  "label": "delivery/pricing-admin-core.js — g6-s1 (PLAN-5f-G6-B13-admin-cores S1): the ONE Sherpa-admin gate moved to access/platform-admin.js; the admin reads + getSherpaSettings exported",
  "file": "delivery/pricing-admin-core.js",
  "now": "\nconst { okVersion } = require('../portal/ops-core');\nconst { admit } = require('../access/platform-admin');   // the ONE Sherpa-admin gate (G6 S1 D-1: it lives there now, unchanged)\n",
  "was": "\nconst { verifiedContext, okVersion } = require('../portal/ops-core');\n"
 },
 {
  "layer": "g6-s1",
  "label": "delivery/pricing-admin-core.js — g6-s1 (PLAN-5f-G6-B13-admin-cores S1): the ONE Sherpa-admin gate moved to access/platform-admin.js; the admin reads + getSherpaSettings exported",
  "file": "delivery/pricing-admin-core.js",
  "now": "\n// auth: `admit` (→ { uid } | { fail }) is the ONE Sherpa-admin gate, access/platform-admin.js (G6 S1 D-1: moved there unchanged)\n",
  "was": "\n// auth → { uid } | { fail }\nasync function admit(deps, req) {\n  const v = await verifiedContext({ verifyIdToken: deps.verifyIdToken }, req);\n  if (v.fail) return { fail: v.fail };\n  const uid = v.ctx.uid;\n  if (!require('../access/membership').isPathUid(uid)) return { fail: reply(403, { error: 'not_authorized' }) };   // Codex C 11-23: the ONE path-safe uid rule — a '/'-bearing verified uid aliased platform_admins/<admin>\n  let admin;\n  try { admin = (await deps.db.ref(`platform_admins/${uid}`).once('value')).val(); } catch (_) { return { fail: UNAVAILABLE() }; }\n  if (admin !== true) return { fail: reply(403, { error: 'not_authorized' }) };\n  return { uid };\n}\n"
 },
 {
  "layer": "g6-s1",
  "label": "delivery/pricing-admin-core.js — g6-s1 (PLAN-5f-G6-B13-admin-cores S1): the ONE Sherpa-admin gate moved to access/platform-admin.js; the admin reads + getSherpaSettings exported",
  "file": "delivery/pricing-admin-core.js",
  "now": "\nmodule.exports = { PATH, CAPS, LIMITS, HISTORY_MAX, READ_BYTES_AT_CAPS, validateWrite, historyOk, getDeliveryPricingCore, setDeliveryPricingCore };\n",
  "was": "\nmodule.exports = { PATH, CAPS, LIMITS, HISTORY_MAX, READ_BYTES_AT_CAPS, validateWrite, historyOk, getDeliveryPricingCore, setDeliveryPricingCore, admit };   // admit: the ONE Sherpa-admin gate (V-6 reuses it)\n"
 }
]);
// the files the HUNKS own (=== BASE after the peel) and the files INNER touches (a file outside FILES gets ONLY its INNER swaps peeled:
// the r9 wraps that sit in no hunk of any peel layer, e.g. delivery-wire.js, so every guard reading through the hook sees eb177fe58's text)
const FILES = Object.freeze([...new Set(HUNKS.map((h) => h.file))]);
const INNER_FILES = Object.freeze([...new Set(INNER.map((h) => h.file))]);
function stripInner(file, src) {
  let out = src;
  for (let i = INNER.length - 1; i >= 0; i--) {
    const h = INNER[i];
    if (h.file !== file) continue;
    const n = out.split(h.now).length - 1;
    if (n !== 1) throw new Error(`post-asm11-layers: ${file}: the ${h.layer} inner swap «${h.label}» occurs ${n} times (expected exactly 1)`);
    out = out.replace(h.now, () => h.was);
  }
  return out;
}
function stripHunks(file, src) {
  let out = src;
  for (let i = HUNKS.length - 1; i >= 0; i--) {
    const h = HUNKS[i];
    if (h.file !== file) continue;
    const n = out.split(h.now).length - 1;
    if (n !== 1) throw new Error(`post-asm11-layers: ${file}: the ${h.layer} hunk «${h.label}» occurs ${n} times (expected exactly 1)`);
    out = out.replace(h.now, () => h.was);
  }
  return out;
}
// THE hook: INNER first (newest), then the HUNKS newest-first
function stripPostAsm11(file, src) {
  src = require('./b5-module-inverse').peelB5(file, src);   // B5: the newest layer, peeled FIRST; safe to call again further out (tools/b5-module-inverse.js)
  if (!FILES.includes(file) && !INNER_FILES.includes(file)) return src;
  const inner = INNER_FILES.includes(file) ? stripInner(file, src) : src;
  return FILES.includes(file) ? stripHunks(file, inner) : inner;
}
module.exports = { BASE, ORDER, HUNKS, INNER, FILES, INNER_FILES, stripInner, stripHunks, stripPostAsm11 };
