// ── PORTAL SPEED P1 — ISOLATED PORTAL ENTRYPOINTS (PLAN-portal-speed rev 3 §0/§1) ────────────────────────────
// Production gen2 sets FUNCTION_TARGET to the export name; for EXACTLY these five names the instance loads only
// portal/functions.js (the five handlers + their dependencies) and this file stops here. Unset (deploy / emulator
// discovery, tests), unknown, or wrong-case → the FULL load below, exactly as before. Exact, case-sensitive Set.has —
// no lowercasing, prefixes, K_SERVICE or object-property lookup.
const PORTAL_ISOLATED_TARGETS = Object.freeze(new Set(['getMyRestaurants', 'getEditableCatalog', 'editCatalog', 'publishEdited', 'getSalesStats'])); const PORTAL_OPS_TARGETS = Object.freeze(new Set(['getMyBranches', 'updateBranch', 'setBranchPause', 'getBranchAvailability', 'setBranchAvailability', 'getBranchDevices', 'revokeBranchDevice', 'createBranchDraft', 'updateBranchProfile', 'setBranchActive', 'deleteBranchDraft'])); if (PORTAL_OPS_TARGETS.has(process.env.FUNCTION_TARGET)) { console.log('portal_ops_entry', process.env.FUNCTION_TARGET); module.exports = require('./portal/ops-functions'); return; } const PHOTOS_TARGETS = Object.freeze(new Set(['photoUploadStart', 'photoProcess', 'photoSweep'])); if (PHOTOS_TARGETS.has(process.env.FUNCTION_TARGET)) { console.log('photos_entry', process.env.FUNCTION_TARGET); module.exports = require('./photos/functions'); return; } const ENVIO_TARGETS = Object.freeze(new Set(['getDeliveryPricing', 'setDeliveryPricing'])); if (ENVIO_TARGETS.has(process.env.FUNCTION_TARGET)) { console.log('envio_entry', process.env.FUNCTION_TARGET); module.exports = require('./delivery/pricing-admin-functions'); return; } const MARKETING_TARGETS = Object.freeze(new Set(['getMarketing', 'marketingOfferSave', 'marketingOfferSetState', 'marketingOfferRepeat', 'getAnuncioWeeks', 'anuncioBook', 'anuncioCancel'])); if (MARKETING_TARGETS.has(process.env.FUNCTION_TARGET)) { console.log('marketing_entry', process.env.FUNCTION_TARGET); module.exports = require('./marketing/functions'); return; } const TEAM_TARGETS = Object.freeze(new Set(['memberInvite', 'memberCancelInvite', 'memberReissueInvite', 'memberRevoke', 'memberSetMenuPermission', 'memberUpdate', 'memberList', 'memberAcceptInvite', 'memberPasswordSet', 'memberInvitePreview', 'catalogRequestPublish'])); if (TEAM_TARGETS.has(process.env.FUNCTION_TARGET)) { console.log('team_entry', process.env.FUNCTION_TARGET); module.exports = require('./access/team-http'); return; } const RESET_TARGETS = Object.freeze(new Set(['resetDraftToLive'])); if (RESET_TARGETS.has(process.env.FUNCTION_TARGET)) { console.log('reset_entry', process.env.FUNCTION_TARGET); module.exports = require('./portal/reset-draft'); return; }   // PORTAL-UI 1a + slice 2: the branch-ops functions, isolated the same way (portal/ops-functions.js)
if (PORTAL_ISOLATED_TARGETS.has(process.env.FUNCTION_TARGET)) {
  console.log('portal_isolated_entry', process.env.FUNCTION_TARGET);   // §8 deploy check: the isolated branch ran
  module.exports = require('./portal/functions');
  return;
}

/**
 * X Pizza Delivery — Cloud Functions
 * version: 1.8.0
 *
 * Endpoints:
 *   - createOrder                   (HTTPS)   — Make.com → Firebase write proxy + WhatsApp "received"
 *   - chargeOnlineOrder             (HTTPS)   — PixelPay online card: pending-first order + signed sale config (Stage 3b)
 *   - (confirmOnlinePayment — RETIRED 2026-11-12: the retired direct-charge flow's HTTP confirm; its core stays in pixelpay-confirm.js)
 *   - pixelPayWebhook               (HTTPS)   — PixelPay order_callback nudge → confirm (Stage 4)
 *   - sweepStalePending             (sched)   — confirm/abandon backstop for missed nudges (Stage 4)
 *   - reconcilePayments             (sched)   — daily money-safety invariant audit (Stage 4)
 *   - resolveManualReconciliation   (HTTPS)   — audited dispatcher resolver for manual_reconciliation (Stage 4)
 *   - materializeOnConfirm          (DB trig) — re-materialize a confirmed-but-unmaterialized order (Stage 4)
 *   - allocateDisplayNumberOnSale   (DB trig) — per-restaurant daily #N label on live/Sale (display-only, fail-open)
 *   - cancelPaidOrder               (HTTPS)   — dispatcher void/refund + cancel of a paid online order (Stage 6)
 *   - refundReconciler              (sched)   — retry aged refund_pending voids (Stage 6)
 *   - notifyDriverOnAssignment      (DB trig) — Web Push to driver on assignment
 *   - notifyDriverOnCancellation    (DB trig) — Web Push to assigned driver when order is cancelled
 *   - onOrderCancelled              (DB trig) — Sync cancellations to KDS Sheet
 *   - sendOrderStatusNotifications  (DB trig) — Customer WhatsApp on status transitions
 *   - notifyPickupReady             (DB trig) — Customer WhatsApp when a pickup order → ready (at most once)
 *   - onIncomingWhatsApp            (HTTPS)   — UltraMsg webhook for inbound customer messages + auto-reply
 *   - autoAssignOnOrderCreate       (DB trig) — Auto-pick driver after grace period (with continuous-at-restaurant stacking)
 *   - monitorAssignmentTimeout      (DB trig) — Reassign on 60s no-accept timeout
 *   - driverFreshnessMonitor        (sched)   — alarm dispatch when an on-shift driver's pings go dark (C1)
 *   - readyTimeGraduationMonitor    (sched)   — hourly predictor graduation verdicts → ready_time_graduation (1b-i)
 *
 * Why this exists:
 *   Make.com needs a way to create orders in the dispatcher. The naive approach
 *   (give Make a Firebase service account or database secret) means Make holds a
 *   credential with full DB access. That's a big blast radius if leaked.
 *
 *   Instead, this Cloud Function holds the actual Firebase admin credentials
 *   (automatic, since it runs inside the project), and Make only knows a shared
 *   secret. The secret only lets Make hit THIS endpoint — it can't read drivers,
 *   can't see other orders, can't touch dispatcher records.
 *
 * Security model:
 *   - Function is publicly invocable (no Cloud Function IAM auth)
 *   - But every request must include `Authorization: Bearer <MAKE_SECRET>` header
 *   - The secret is set via env var (functions/.env) and deployed with the function
 *   - The Admin SDK has full DB access by virtue of running inside the project,
 *     bypassing security rules. That's correct — the function IS the trusted writer.
 *
 * Idempotency:
 *   - If the same order_id arrives twice (e.g. Make retry after a network blip),
 *     the function returns 200 with idempotent: true and does NOT overwrite.
 *   - This protects against duplicate orders or clobbering an order that's already
 *     been picked up by a driver.
 */

const { onRequest, onCall } = require('firebase-functions/v2/https');
const { onValueWritten, onValueCreated } = require('firebase-functions/v2/database');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');
const ROUTES_API_KEY = defineSecret('ROUTES_API_KEY');   // stacked-seq r5 T3: bound to autoAssign + sweep ONLY (D12: timeout never stacks)
const SEQ = require('./sequencing/writer');   // stacked-seq r5 T5: flag, D7 candidate filter, planning, post-claim checks
const { stackCopies } = require('./sequencing/plan-stack'); const BG = require('./driver-build-gate');   // PLAN-driver-min-version-gate r2 B: the min driver build gate
const routesKey = () => { try { return ROUTES_API_KEY.value() || ''; } catch (_) { return ''; } };   // empty → planStack refuses no_key
const { beforeUserCreated, HttpsError } = require('firebase-functions/v2/identity');
const { initializeApp } = require('firebase-admin/app');
const { getDatabase, ServerValue } = require('firebase-admin/database');
const { getFirestore } = require('firebase-admin/firestore');   // Phase 1b-1 — index.js's FIRST Firestore touch (the pricing catalog)
const { startShadowCheck, reportIdentityShadow } = require('./catalog/identity-shadow-validate');
const { resolveGraceKeys, reportForwardCoverage } = require('./catalog/identity-grace');   // 1D D4-grace — forward resolution, money no-op
const { PRICING_KEY_STAMP } = require('./menu-pricing'); const RL = require('./catalog/resolve-lines');   // S1b — the resolution stage
const { sweepAllIdentityIntegrity } = require('./catalog/identity-sweep');   // 1D D4 — registry integrity, off the order path   // 1D D3 — shadow identity check (reads nothing into a decision)
const { getAuth } = require('firebase-admin/auth');
const webpush = require('web-push');
const { google } = require('googleapis');
const express = require('express');
const whatsapp = require('./whatsapp');
const { resolvePixelPayConfig, pixelPayCallbackUrl, pixelPayChargeAmountLempiras } = require('./pixelpay-config');
const pixelpayClient = require('./pixelpay-client');
const ppCrypto = require('./pixelpay');
const { confirmOnlinePayment, confirmAndMaterialize, escalateStaleCapture } = require('./pixelpay-confirm');
const N2 = require('./n2-paid-strand-decision');   // N2: sweep re-drives a stranded PAID hosted order (paid attempt + still-pending order)
const { buildMaterializeUpdates } = require('./materialize');
const { getIdentity: getRestaurantIdentity, hubSnapshot } = require('./restaurant-config'); const DW = require('./delivery/delivery-wire'); const TIP = require('./tip'); const PE = require('./payer-email');   // S2-srv-tip (tip.js, payer-email.js; tools/s2tip-inverse.js) · S3a envío (delivery/; tools/s3a-inverse.js)
/* tippref:begin require */
const TP = require('./tip-pref');   // PLAN-capp-tip-step r6 §1: the member's last tip, best-effort after acceptance
/* tippref:end require */
const { buildCreateOrderUpdates, buildScheduledOrderRecord, attachCustomerAttribution, attributionUid } = require('./create-order-build');
const LA = () => require('./ledger/alloc-snapshot');   // LEDGER S1 (PLAN-5f-ledger-shadow-s1-r3 §1): the frozen allocation snapshot (pure, non-throwing)
const { claimPrefillCore } = require('./claim-prefill');   // Track A — profile-claim soft-fill (pure core; wrapper below)
const { claimOrderCore } = require('./claim-order');       // claimOrder — retro-credit a guest order's earn (pure core; wrapper below)
const { creditEarnForOrder, creditWelcome } = require('./rewards-earn');   // Rewards Phase A — earn engine (Admin-SDK writes only)
const { shouldEarnOnStatus, earnPreview } = require('./rewards-core');     //   pure terminal-state gate + the reward-card earn_preview
const { resolveRedemptionForOrder, prepareRedemption, quoteRedemptionCore } = require('./rewards-redeem-intake');
/* a1:begin require */
const TV = require('./catalog/text-version');   // PLAN-A A8a step 1: text-version provenance (writeMode hard-wired legacy in A-1)
/* a1:end require */   // Phase B1 intake (cash/online) + B2 read-only quote
const { classifyExistingOrder, computeIncomingFingerprint, computeCanonicalIncomingFingerprint } = require('./createorder-classify');   // F1: method/state/content-aware idempotent-return (no false "order placed")
const OE = require('./order-exists');   // D4-c5 P1: every existing-order refusal → typed 409 order_exists (no form auto-mints on it)
const OC = require('./order-control');   // D4-c4: "Pausar pedidos" — the per-restaurant pause switch (fresh intake only)
const OCS = require('./order-control-state');
const { redemptionFingerprint } = require('./rewards-redeem');   // F1 residual: recompute a redemption order's fp from the RESOLVED reserve (guaranteed present) if the top-level compute blipped
const { duplicateSiblingDecision } = require('./materialize-guard');   // F3 create-side: shared pure sibling-collision decision
const { reserveRedemption, releaseRedemption, attachAttempt, settleRedemptionAtConfirm, holdRedemptionForManual, sweepStaleReservations, sweepConsumeRecovery, reverseRedemptionForOrder } = require('./rewards-reserve');
const { paymentPollState } = require('./payment-poll-state');   // online-return poll state machine (incl. closed_refunded)
const { alertsToPrune } = require('./alert-prune');   // auto-dismiss dispatcher alerts whose orders are resolved
const { recoverRefundingDecision } = require('./materialize-guard');   // stale-recovery for a crash mid-paid-after-close-refund  //   reservation lifecycle + confirm-settle + sweeps + [B] hold-or-alert at manual entries + paid-after-close hold release
const { REDEMPTION_CONFIG_VERSION } = require('./rewards-redeem-config');  //   config version for the reservation binding
const { shouldSendOrderReceived } = require('./order-received');   // order-received WhatsApp (online orders) decision core
const { suppressCancelledNotification } = require('./cancel-notify');   // suppress cancel WhatsApp for never-placed (abandoned) orders
const { alreadyRefundNotified, needsRefundNotifyRecovery } = require('./paid-after-close-notify');   // AT-LEAST-ONCE refund-message reliability (pure)
const { notifyWithinDeadline } = require('./notify-deadline');   // cash createOrder: bound the best-effort "received" WhatsApp so a slow gateway can't hold the 200
const { normalizeReorderItems } = require('./reorder-normalize');   // P3 — menu-allowlisted reorder recipe (online: plumbed onto the pending order here)
const { decideStatusMirror } = require('./status-mirror');          // P3 — status-sync trigger core (update-only-if-exists)
const SCHED = require('./scheduled-orders');                              // Scheduled Orders — pure hours/slot/release core
const { releaseOne: releaseScheduledCore, recoverStaleReleasing } = require('./scheduled-release-core');
const { extractWebhookNudge, classifySweepCandidate } = require('./pixelpay-webhook');
const { voidOrRefund } = require('./pixelpay-cancel');
/* h0:begin require */
const H0 = require('./superseded-capture');   // PLAN-H0 — detect + alert unaccounted card money / uncertain reversals (detective only)
/* h0:end require */
const { handleHostedCallback } = require('./pixelpay-hosted-webhook');
const { getMessaging } = require('firebase-admin/messaging');
// Factura (SAR fiscal document) — logic source of truth is xpizza-factura/src; the four
// logic modules under ./factura are byte-identical deploy copies (see factura/README.md +
// factura/sync.test.js). Allocation/void fire from DB triggers (allocateFacturaOnSale /
// voidFacturaOnCancel) defined below. FACTURA_PLAN.md + ADR-0003/0004.
const { pricedLineItems } = require('./factura/pricing');
const { facturaSaleEligible, facturaVoidEligible, usesPlatformFactura, fiscalKeyModeOk } = require('./factura/eligibility');
const { allocateFacturaNumber, voidFactura } = require('./factura/factura-helpers');
const { decideDisplayNumber, displayNumberEligible } = require('./order-display-number');   // per-restaurant daily #N (display-only)
const { hnDateISO } = require('./factura/build-record');   // YYYY-MM-DD in America/Tegucigalpa (the factura day boundary)
const FACTURA_RESTAURANT_ID = 'x_pizza'; // single restaurant until the config-plane migration
const FACTURA_LAUNCH_CUTOFF_MS = Date.parse('2026-06-26T00:00:00Z'); // never retro-issue pre-launch orders
const {
  computePushReachable,
  selectTransports,
  isTerminalFcmError,
  isTerminalWebPushError,
  buildFcmMessage,
  validateTokenOwner,
  PUSH_TTL_SECONDS
} = require('./driver-push');
// Staff web-push lane (Phase 2b) — pure coalesce/format helpers. Additive; the driver lane above is untouched.
const { coalesceDecision, formatNewOrder, formatGrouped, pushWithCleanup, staffPushCleanupUpdater, isStuck, stuckDedupe, formatStuck } = require('./staff-push');
const { runTestStaffPush, testPushRateUpdater, TEST_PUSH_MIN_INTERVAL_MS } = require('./test-push-core');
const {
  geofenceTransition,
  isHubResolvable,
  syncDriverHubUpdate,
  withReturnCopy,   // brand-agnostic server r3 §A — the shift callables' return-base copy
  driverHasSameHubAccepted,
  sameHubRids,      // brand-agnostic X1 r3 §D — the restaurants reassertAssignable preloads before its final reads
  ingestHubRid,     // brand-agnostic X1 r3 §D — the ingest geofence's restaurant
  ingestHubFor,
  selectIngestPoints,
  hashToken,
  validateIngestToken,
  coerceTs
} = require('./driver-ingest');
const { activeDropOrderId, shouldMirror, shouldMarkStackedWaiting, stackedWaitingTxn } = require('./tracking-mirror');   // stacked-tracker: shouldMarkStackedWaiting (the OFD stacked-WAITING is_active_drop:false decision) + stackedWaitingTxn (its atomic no-downgrade write)
const { trackerFixesEnabled } = require('./tracking/flag');   // TRACKER FIXES (PLAN-tracker-fixes): the dark flag; OFF = today's code verbatim
const { recomputeOrderTracker } = require('./tracking/recompute');
const { driverFanout } = require('./tracking/fanout');
const { makeIngestUpdater, sampleInWindow } = require('./tracking/ingest-txn');
const { tagOf } = require('./tracking/tag');
const { trackerHold } = require('./tracking/hold');   // TRACKER FIXES: test-only hold seam (inert unless a test installs it)
const { sweepDecision, activeOrderCount, assignmentStrandState, HEAL_TERMINAL_STATUSES } = require('./sweep-pending');
const { REALTIME_TERMINAL_STATUSES, entersTerminalEdge } = require('./tasks-retention');   // RTDB egress Stage 1 — /tasks retention (tasksToDelete/confirmTaskDelete now used by retention-sweep.js)
const { resolveDriverName, captureDeliveryAttributionAndDelete } = require('./driver-attribution');   // shared driver-name cascade + durable delivered_by_* attribution at the terminal edge (real-time trigger)
const { runRetentionSweep } = require('./retention-sweep');   // extracted retentionSweepTasks execute body (delete + attribution backstop) — testable
const { claimDelivery, healStrandedOrder, releaseDeliveryFromDriver } = require('./claim-delivery');
const { alertAssignmentConflict } = require('./assignment-conflict');   // release race: the healer's conflict alert
const { countKitchenLoadAhead, countDriverSupply, buildLifecycleEvent, timelineStampKey } = require('./order-lifecycle');
const { computeFreshnessAlerts } = require('./driver-freshness');   // Driver Tracking C1: freshness-alarm reconcile core
const MR = require('./manual-resolve');   // atomic-claim money state machine (RECON_ATOMIC_CLAIM_PLAN rev-5)
const { resolveManualReconciliationCore, recoverStaleResolve } = require('./resolve-manual');   // the resolver core + sweep recovery (emulator-driven)
const { cancelOrderCore, cleanupTasksAndDriver, recoverStaleCancel, retryRewardLedgerRepair, isReconcilerRetryable, noteRefundRetry, escalateConfirmedRefunds } = require('./cancel-order-core');   // universal dispatcher-cancel core (CANCEL_PAID_ORDER_FIX_PLAN rev-5) + [A] ledger-repair retry
const { runPrediction, runLabelAndUpdate } = require('./ready-time-predict-core');   // Phase-1 Step-3 shadow predictor + prediction-logging (PURE SHADOW)
const { computeGraduation, buildGraduationRows } = require('./ready-time-graduation');   // Phase 1b-i graduation core (writes ONLY ready_time_graduation)
const { hashConfig } = require('./ready-time-quality-run');          // reuse the signed-config hash (extended to cover graduation_thresholds)
const { ACTIVE_MODEL_VERSIONS } = require('./ready-time-predict');   // active model version(s) — windows prediction_logs by `<v>/new_at`

require('./lib/admin');   // PORTAL SPEED P1: the ONE Admin app — initializeApp moved verbatim to lib/admin.js (shared with portal/functions.js)
const { pickHandle, svcWriteOrFallback, isExpectedEligibilityDenial } = require('./lib/svc-handle');   // S1a §3 — flag-gated ownership/shift writer handle + tolerant-mode fallback
const { assertDriverCallerActive } = require('./lib/driver-callable-guard');   // S1a §6 — the shared driver-callable hard-stop
/* s1b:begin require */
const adminOps = require('./lib/driver-admin-ops');   // S1b — driver-account admin operations (record = source of truth; Auth derived)
/* s1b:end require */

// VAPID config for Web Push (set via .env, deployed as runtime env vars)
const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY;
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY;
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:admin@xpizza.com';

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
}

// Google Sheets config — for syncing order cancellations back to the kitchen
// display sheet. The function uses Application Default Credentials via the
// Cloud Function service account; that service account must be granted
// editor access to the spreadsheet (share the sheet with the SA email).
const KDS_SHEET_ID = process.env.KDS_SHEET_ID;
const KDS_SHEET_NAME = process.env.KDS_SHEET_NAME || 'Pedidos';

// Restaurant pickup details — keep in sync with xpizza-delivery.js RESTAURANT
const RESTAURANT = {
  lat: 15.507489753573818,
  lng: -88.0398486953722,
  name: 'X Pizza',
  phone: '+50497952893'
};
// RESTAURANT is retained ONLY as the materialize name/phone fallback for in-flight pre-3b pending
// orders (see confirmDeps -> buildMaterializeUpdates); their hub comes from the order's own identity (hubFor, r3 §E). Live intake reads the config
// plane (restaurant-config); the delivery radius now comes from identity.delivery_radius_km.

// hubSnapshot (the ADR-0002 allowlist mapping identity -> immutable per-order snapshot) is
// defined in and imported from restaurant-config.js, above.

// Generate a random URL-safe tracking token. 12 chars from a 54-char alphabet
// gives 54^12 = ~6.3e20 possible tokens — guessing one is impossible. The
// token is part of the public tracking URL, so don't include chars that
// require URL-encoding.
const TOKEN_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';  // no 0/O/1/l/I to avoid confusion if printed
function generateTrackingToken(length = 12) {
  const crypto = require('crypto');
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += TOKEN_ALPHABET[bytes[i] % TOKEN_ALPHABET.length];
  }
  return out;
}

// ---- Helpers ----

function unauthorized(res, msg) {
  return res.status(401).json({ error: 'Unauthorized', detail: msg });
}

function badRequest(res, msg) {
  return res.status(400).json({ error: 'Bad Request', detail: msg });
}

// Authorize a dispatcher money-action (cancelPaidOrder / resolveManualReconciliation).
// Accepts EITHER:
//   (a) the server-only RECON_SECRET as the bearer token — CLI / server-to-server, OR
//   (b) a Firebase ID token belonging to a registered dispatcher — the dashboard
//       browser path: verify the token, then check /dispatchers/{uid}.
// RECON_SECRET is NEVER shipped to the browser; the browser uses path (b) so no
// money-moving secret ever leaves the server. The dispatcher path is independent of
// RECON_SECRET, so these actions still work from the dashboard even if the secret is
// unset. Returns { ok:true, actor } (actor = verified email, or 'recon_secret') or
// { ok:false, code, msg }. constantTimeEqual is length-safe, so a long JWT presented
// as the token simply fails path (a) and falls through to verification.
// UNASSIGN (PLAN-unassign-prepickup r1.2 §1): the uid-returning sibling. authorizeDispatcherAction below is a thin wrapper that
// returns EXACTLY its previous shapes ({ok, actor} / {ok:false, code, msg}) — its three existing callers are unchanged.
async function authorizeDispatcherActionWithUid(req) {
  const authHeader = req.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return { ok: false, code: 401, msg: 'missing bearer token' };

  const SECRET = process.env.RECON_SECRET;
  if (SECRET && constantTimeEqual(token, SECRET)) {
    return { ok: true, actor: 'recon_secret', uid: null, byKind: 'recon_secret' };
  }

  let decoded;
  try {
    decoded = await getAuth().verifyIdToken(token);
  } catch (_) {
    return { ok: false, code: 401, msg: 'invalid credentials' };
  }
  const snap = await getDatabase().ref(`dispatchers/${decoded.uid}`).once('value');
  if (!snap.exists()) return { ok: false, code: 403, msg: 'not authorized (dispatcher only)' };
  return { ok: true, actor: decoded.email || decoded.uid, uid: decoded.uid, byKind: 'dispatcher' };
}
async function authorizeDispatcherAction(req) {
  const r = await authorizeDispatcherActionWithUid(req);
  return r.ok ? { ok: true, actor: r.actor } : r;
}

function isFiniteNumber(n) {
  return typeof n === 'number' && Number.isFinite(n);
}

function asNumber(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}

// Allowed payment methods — mirror the order form's options.
const ALLOWED_PAYMENT_METHODS = ['cash', 'card_delivery', 'online'];

// ---------------------------------------------------------------------------
// Server-side total recomputation lives in ./menu-pricing (pure, restaurant-keyed, unit-tested).
// computeServerTotal(items, restaurantId, tables) recomputes the total (x_pizza → match by name,
// la_musa → by id) from the CATALOG tables this handler resolved.
//
// 2a Task 9 — the raw code tables are no longer imported here. MENU_BY_RESTAURANT, EXTRAS_BY_RESTAURANT,
// EXTRA_PRICES and the MENU_PRICES alias were all still imported but entirely UNUSED: every pricing path
// had already moved to the resolved tables. Dead imports of a retired authority are exactly what a
// future edit reaches for, so they are gone and catalog/no-code-authority.guard.test.js keeps them gone.
// ---------------------------------------------------------------------------
const { computeServerTotal, summaryLines, weekendRefusal, resolvePriceTables, keyModeOfTables } = require('./menu-pricing');
const { orderContentKey, isContentRetap, rateLimitKey } = require('./order-dedup');   // Layer 2 — content-aware phone rate limit; rateLimitKey shared with the F3 guard
/* serial3:begin require */
const { readContentStamp, contentKeysRecord } = require('./order-dedup');   // §3: the content stamp under the order-independent OR the pre-§3 verbatim key; r3: the keys persisted on the pending order
const { rewardAppendText } = require('./order-dedup');   // §3 r5: the exact text the server appends for a reward (provenance)
// the EXACT reward text the server appended to this items_text — provenance for the duplicate guard; null when none / not a suffix
const rewardSuffixOf = (freeItems, itemsText) => { const t = freeItems && freeItems.length ? rewardAppendText(freeItems) : ''; return t && String(itemsText).endsWith(t) ? t : null; };
/* serial3:end require */
const CONTENT_DEDUP_WINDOW_MS = 120000;   // a same-phone same-cart resubmit within 2 min = a re-tap, not a new order
const { checkItemAvailability } = require('./availability-gate');   // KDS 2b — server intake "86" fail-safe (fail-open)

// ── Phase 1b-1: the GUARDED pricing resolver (order-total path only) ────────────────────────────
// Prices are read from the Firestore catalog ONLY when it byte-equals the in-code table; on any
// divergence, read failure, or malformed shape the code table serves and an alarm fires. The SOURCE
// moves, the VALUES never do. The redemption cluster (1b-1b) and the fiscal pricedLineItems path
// (1b-2) pass NO tables and stay entirely on code — no split-brain.
//
// TWO datastores, injected explicitly so they cannot be conflated: the reader is FIRESTORE
// (getRestaurantDocs → db.collection), the alarm is RTDB (paymentAlert → db.ref).
//
// Module-level + lazy so the 1a reader's 5-min per-restaurant cache survives across requests on a
// warm instance — no per-order Firestore round-trip. A cold or unreachable Firestore never blocks
// or misprices an order: the resolver's fail-safe returns the code table and alarms.
const { createCatalogReader } = require('./catalog/catalog');
const { getRestaurantDocs, getActiveVersionId } = require('./catalog/catalog-firestore');
const { createPricingResolver, contextOf: contextOfTables } = require('./catalog/pricing-tables');
const CB = require('./catalog/canonical-binding');   // 1D D4-b §A/§B — canonical branches (dormant: no writer produces a tag)   // 1D D4-b: the request's D4-a context, for canonical branches only
const { createSnapshotFallback, makeRtdbMirrorReader } = require('./catalog/snapshot-fallback');   // 1d 2b
// The ladder is its own singleton so its per-instance memory (lastGood / lastKnownActive) survives
// across requests on a warm instance — that memory IS rung 1.
let _snapshotLadder = null;
function snapshotLadder() {
  if (!_snapshotLadder) {
    _snapshotLadder = createSnapshotFallback({
      mirrorReader: makeRtdbMirrorReader(getDatabase()),   // RTDB /catalog_snapshot — wired now, unread until 2c
      alarm: (kind, detail) => paymentAlert(getDatabase(), kind, detail),
    });
  }
  return _snapshotLadder;
}
let _pricingResolver = null;
function pricingResolver() {
  if (!_pricingResolver) {
    const firestore = getFirestore();
    _pricingResolver = createPricingResolver({
      // 1c-b2: version-aware reader. getRestaurantDocs resolves the active_version pointer → the pointed
      // immutable version's docs (verified) with a flat fallback for an un-migrated restaurant;
      // getActiveVersionId is the cheap pointer probe that lets a warm instance serve the active version
      // from the version cache with no doc fetch (one small pointer read amortized over the short TTL).
      reader: createCatalogReader({
        getRestaurantDocs: (rid) => getRestaurantDocs(firestore, rid),           // FIRESTORE, full resolve+read+verify
        getActiveVersionId: (rid) => getActiveVersionId(firestore, rid),         // FIRESTORE, cheap pointer probe
      }),
      alarm: (kind, detail) => paymentAlert(getDatabase(), kind, detail),                                // RTDB
      // 1d Stage 2b — the disaster-fallback ladder, RECORDING ONLY. getPricingTables never calls
      // snapshotFor in 2b (its failure path still returns the code tables), so the mirror reader below
      // is wired but never read: only the in-memory recorders run. The point is that production WARMS
      // lastGood/lastKnownActive throughout 2b, so 2c's flip is a one-line swap onto a ladder that has
      // been fed real state — rather than one that is cold at the exact moment an outage needs it.
      ladder: snapshotLadder(),
      // 1D D4-a: the second projection. Resolved lazily and wrapped by the resolver, so a context
      // construction failure is a context `unavailable`, never a pricing failure.
      context: { resolve: (served) => contextSource().resolve(served) },
    });
  }
  return _pricingResolver;
}
// ── Portal 2a Task 8 — WHICH RESTAURANTS EXIST ─────────────────────────────────────────────────
// The known-restaurant set was compiled in, so onboarding merchant #3 needed a deploy. It is now the
// code floor UNIONED with the `restaurants` collection's document ids. Union only — the registry can
// never remove a brand, because a Firestore hiccup that un-knows x_pizza would 400 every order.
// Singleton: the cache is what keeps this a per-instance read rather than a per-order one.
const { createRestaurantRegistry, makeFirestoreRegistryReader } = require('./catalog/restaurant-registry');
let _restaurantRegistry = null;
function restaurantRegistry() {
  if (!_restaurantRegistry) {
    _restaurantRegistry = createRestaurantRegistry({ listIds: makeFirestoreRegistryReader(getFirestore()) });
  }
  return _restaurantRegistry;
}

// ── P-SELFUPDATE §5/§6 — the HTTP compatibility floor (client-floor.js). One cached reader per instance; the floor
// path platform_config/client_floor/{app} is read at most once per TTL, each read bounded by a timeout.
const CF = require('./client-floor');
let _clientFloorReader = null;
function clientFloorReader() {
  if (!_clientFloorReader) _clientFloorReader = CF.createFloorReader({ getDb: getDatabase });
  return _clientFloorReader;
}
/* extras:begin wiring */
// PER-PRODUCT EXTRAS (PLAN-per-product-extras rev 2.1 §4/§5) — the runtime mode (platform_config/extras_eligibility:
// off | shadow | enforce; an UNKNOWN cold read refuses fresh issuance), bound to EXACTLY the pricing tables' version
const EI = require('./catalog/extras-intake');
let _extrasModeReader = null;
function extrasModeReader() {
  if (!_extrasModeReader) _extrasModeReader = EI.createExtrasModeReader({ read: async () => (await getDatabase().ref(EI.PATH).once('value')).val() });
  return _extrasModeReader;
}
const extrasEnvelopeOf = (tables) => require('./catalog/pricing-tables').envelopeOf(tables);
const extrasReadEligibility = (rid, versionId) => require('./catalog/extras-eligibility-store').readEligibility(getFirestore(), rid, versionId);
const extrasCheckFor = async (restaurantId, tables, items, body) => EI.extrasCheck({ mode: await require('./catalog/extras-entry').modeFor(body, () => extrasModeReader().getMode()), tables, items, rid: restaurantId,
  envelopeOf: extrasEnvelopeOf, readEligibility: extrasReadEligibility });
/* extras:end wiring */
/* serial3:begin wiring */
// §3 FISCAL (PLAN-menu-ordering §3): the factura's lines in the MENU order of the catalog version that PRICED the order — the
// version the pricing tables' envelope names; its item_order from the gate reader's snapshot of that version (the intake
// gates loaded it; no read of its own), under a tight deadline. Unavailable → the body's order, logged with the order_id.
const MO = require('./catalog/menu-order');
let _menuOrderSource = null;
function menuOrderSource() {
  if (!_menuOrderSource) _menuOrderSource = MO.createMenuOrderSource({ readStructure: MO.fromGateReader(gateReader) });   // the gate reader's cached snapshot: no read of its own
  return _menuOrderSource;
}
const menuOrderVersionOf = (tables) => { const e = require('./catalog/pricing-tables').envelopeOf(tables); return e ? e.versionId : null; };
// §3 r2: the dish names in that version's menu order (the gate reader's cached snapshot; never a read) — what a pre-§3 client
// serialized in, so a legacy content stamp is found from a cart in any line order
const menuNamesOf = (rid, tables) => gateReader().peekMenuNames(rid, menuOrderVersionOf(tables));
/* serial3:end wiring */

// ── Portal 2a Task 5 — the AVAILABILITY GATE reader ────────────────────────────────────────────
// The weekend gate needs CATEGORIES, but the serving path deliberately carries only { menu, extras }
// and the resolver above is money-path-frozen. Rather than widen the money path to carry structure,
// the gate is its own reader: it probes active_version on the same 45s TTL and reads the pointed
// version's menu_structure, cached by the IMMUTABLE version id. Singleton for the same reason the
// resolver is — the caches must survive across requests on a warm instance.
//
// It NEVER throws and never opens: a failure (pointer, structure, timeout, a version that states no
// weekend policy) reports the weekend set as UNKNOWN, and the order handler then takes the policy from
// the tables that priced the request (B5); unknown from both refuses a weekday order, retryably. A
// pre-charge gate that fails OPEN would accept a weekday order for a weekend-only item.
const { createGateReader } = require('./catalog/menu-gates');
const { absentFromMenu, MENU_UPDATING } = require('./catalog/menu-gates');   // 1D add-product A §0b.1: keys the gate snapshot cannot classify
const GI = require('./catalog/group-intake');   // 1D add-product B (rev 6): the group rules at intake / quote (render capability only)
const BR = require('./catalog/bound-reuse');      // 1D add-product B (codex PB-1 r1 P1-3): a reward order's live checkout resumes from its BOUND snapshot
const CI = require('./catalog/charge-inputs');    // 1D add-product B (codex PB-1 r1 P1-3): the ONE charge-input canonicalizer (bound at issuance)
const { resolveHostedAttemptAction: resolveBoundReuse } = require('./hosted-charge-flow');   // the SAME reuse answer acquire's reuse gets
const { groupCapabilities } = require('./catalog/platform-groups');   // 1D add-product B: the two PLATFORM switches (no brand)
const { previewVersion } = require('./catalog/catalog-publish');
let _gateReader = null;
function gateReader() {
  if (!_gateReader) {
    const firestore = getFirestore();
    _gateReader = createGateReader({
      getVersionId: (rid) => getActiveVersionId(firestore, rid),                  // cheap pointer probe, TTL-cached
      getMenu: (rid, versionId) => previewVersion(firestore, rid, versionId),     // items + menu_structure, completeness-gated
    });
  }
  return _gateReader;
}

// ── Portal 1D · D4-a — THE RESOLVED CATALOG CONTEXT (reported only; nothing consumes it yet) ─────────
// The pricing resolver hands each resolution's SERVED provenance to the context source, which answers
// SYNCHRONOUSLY from what it already holds (a miss is `unavailable` and starts a background build). It
// can never alter a price, an acceptance, a fallback choice, a deadline or an alarm. Its caches are NEW
// and separate from the pricing caches. Singletons for the same reason as the resolver: per-instance
// memory survives across requests on a warm instance.
const { createCatalogVerifier } = require('./catalog/catalog-verifier');
const { createContextSource } = require('./catalog/context-source');
const { createContextWriter, CONTEXT_RECONCILE_INTERVAL, CONTEXT_RECONCILE_TIMEOUT_S } = require('./catalog/context-writer');
let _contextSource = null;
function contextSource() {
  if (!_contextSource) {
    const firestore = getFirestore();
    _contextSource = createContextSource({
      db: firestore,
      rtdb: getDatabase(),
      verifier: createCatalogVerifier({ db: firestore }),
      peekGates: (rid, versionId) => gateReader().peek(rid, versionId),   // an ALREADY-cached gate result only
    });
  }
  return _contextSource;
}
let _contextWriter = null;
function contextWriter() {
  if (!_contextWriter) _contextWriter = createContextWriter({ db: getFirestore(), rtdb: getDatabase() });
  return _contextWriter;
}
// 1D D4-c1 — content-addressed identity records (catalog_ctx/{rid}/{versionId}). BACKGROUND ONLY: their own trigger,
// reconciler and verifier below; nothing on the price, order, publish, rollback or bootstrap path calls them.
const { createIdentityRecordWriter, IDENTITY_TRIGGER_DEADLINE_MS, IDENTITY_TRIGGER_TIMEOUT_S, IDENTITY_RECONCILE_INTERVAL, IDENTITY_RECONCILE_TIMEOUT_S } = require('./catalog/identity-record-writer');
const { createIdentityVerifier, IDENTITY_VERIFY_INTERVAL, IDENTITY_VERIFY_TIMEOUT_S } = require('./catalog/identity-record-verifier');
let _identityWriter = null;
function identityWriter() {
  if (!_identityWriter) _identityWriter = createIdentityRecordWriter({ db: getFirestore(), rtdb: getDatabase() });
  return _identityWriter;
}
let _identityVerifier = null;
function identityVerifier() {
  if (!_identityVerifier) _identityVerifier = createIdentityVerifier({ db: getFirestore(), rtdb: getDatabase() });
  return _identityVerifier;
}

// Never throws AND never returns null — always a restaurant-TAGGED { restaurantId, menu, extras }.
//
// The null return this used to have was a latent ORDER DROP. The order-total path reads null as "use the
// code tables" and proceeds, but the redemption hard contract (requireTables) THROWS on null — so the very
// same catastrophic failure that the order total shrugs off would drop a REDEMPTION order (the cash path
// throws inside computeIncomingFingerprint before its own try, so it escapes the handler entirely). A
// fail-safe that returns null turns the contract into the drop the contract exists to prevent.
//
// The fallback is shaped EXACTLY like the resolver's own codeFor() code-serve, so a catastrophic-code-serve
// and an ordinary parity-fallback code-serve are indistinguishable downstream. requireTables stays strict:
// this removes the only LEGITIMATE source of null at a seam, so any remaining null/undefined there is a
// genuine missed thread — precisely what the contract should catch, loudly.
async function resolvePricingTables(restaurantId) {
  try { return await pricingResolver().getPricingTables(restaurantId); }
  catch (e) {
    console.error('resolvePricingTables: unexpected', e && e.message);
    // Distinct from the resolver's own catalog_read_* alarms: this is a resolver-CONSTRUCTION failure
    // (e.g. Firestore init), not a catalog read. Best-effort — alarming must never break pricing.
    try { paymentAlert(getDatabase(), 'pricing_resolver_failed', { restaurantId, error: String(e && e.message).slice(0, 200) }); } catch (_) {}
    // 2c: NO code net. Before the flip this returned the in-code tables so an order could proceed; the
    // catalog is now authoritative, so proceeding on code would charge from a source that is no longer
    // the source of truth. Return null and let every caller REJECT — refusing an order is strictly
    // better than charging a price the system cannot vouch for.
    //
    // A null here is only safe because each of the four call sites guards it as its FIRST statement.
    // It is otherwise a latent order-DROP rather than a clean reject: the cash path's redemption seams
    // (computeIncomingFingerprint, resolveRedemptionForOrder, prepareRedemption) all call requireTables
    // BEFORE their own try, so a null reaching them escapes the handler as a 500 rather than a typed
    // response. Changes 2 and 3 are one change; neither is safe alone.
    return null;
  }
}

// 2c: the typed fail-closed reject. Distinct and RETRYABLE so the client can tell the customer to try
// the same cart again, rather than edit it or proceed on a stale client-side total.
function pricingUnavailable(res) {
  return res.status(503).json({ error: 'pricing_unavailable', retryable: true });
}

// Reward-card display fields for order_tracking — earn_preview (what this order earns + welcome/goal) +
// summary_lines (itemized rows that FOOT to the discounted total). Display-only, writes nothing to balances.
// The redemption line (plan-gate (a)) makes summary_lines foot when redeemed: X. Pizza discount → the freed
// pizza name at −discount; La Musa add_free → the added item as GRATIS.
/* 1D D4-b (F "reward display", advisor Q5): `format` is the format of the artifact the reward came from. Every caller
   today passes nothing (legacy → the code below, unchanged). The canonical branch renders the LABEL from the
   request's own usable context and never a ck / canonical id; an unlabeled item is dropped, not shown raw. */
function buildRewardStamp(items, restaurantId, subtotalCents, redemptionCanonical, freeName, freeItems, tables = null, format = CB.FORMAT_LEGACY) {
  // `items` is the PAID cart (the free reward item is NEVER here) → earnPreview earns the correct amount with
  // no adjustment. v2 is add_free for both brands: the summary emits one 0-cents line per redeemed item (qty-aware).
  const earn_preview = earnPreview({ items, subtotalCents, restaurantId });
  let redArg = null;
  if (redemptionCanonical) {
    const arr = format === CB.FORMAT_CANONICAL
      ? CB.canonicalRewardRows(freeItems, redemptionCanonical.free_item_key, contextOfTables(tables))
      : (Array.isArray(freeItems) && freeItems.length)
        ? freeItems.map((fi) => ({ name: fi.name || fi.item_id, qty: Number(fi.qty) || 1, ...(typeof fi.item_id === 'string' && fi.item_id ? { item_key: fi.item_id } : {}) }))
        : (freeName ? [{ name: freeName, qty: 1, ...(typeof redemptionCanonical.free_item_key === 'string' && redemptionCanonical.free_item_key ? { item_key: redemptionCanonical.free_item_key } : {}) }] : (redemptionCanonical.free_item_key ? [{ name: redemptionCanonical.free_item_key, qty: 1, item_key: redemptionCanonical.free_item_key }] : []));
    redArg = { model: 'add_free', items: arr };
  }
  const summary_lines = summaryLines(items, restaurantId, redArg, tables);   // 1b-1: guarded catalog tables (null → code default)
  return { earn_preview, ...(summary_lines ? { summary_lines } : {}) };
}
const { resolveRestaurantId, sameRestaurant } = require('./restaurant-id');
const { resolveReturnBase, resolveReturnBaseForCharge } = require('./pixelpay-return-url');   // S3b: routing as data (platform/sites.json)
const { resolveAssignHub, hubForFresh, makeHubPeek } = require('./assign-hub');   // brand-agnostic X1: hubs from each restaurant's identity
const hubForPeek = makeHubPeek();   // X1 r3 §D: per-instance identity-hub cache for the high-frequency ingest geofence

// Strip HTML-significant + control chars and cap length. Defense-in-depth vs
// stored XSS: even if a downstream HTML sink forgets to escape, no tag can be
// injected because '<'/'>' never reach storage. We STRIP (not HTML-entity-
// encode) so plain-text consumers (WhatsApp) stay readable.
function sanitizeText(v, maxLen = 500) {
  let s = (v == null ? '' : String(v));
  s = s.replace(/[<>]/g, '').replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

// Normalize a phone to digits (optional leading +). Returns '' if it doesn't
// look like a phone (8–15 digits) so the caller can reject it.
function sanitizePhone(v) {
  const raw = String(v == null ? '' : v).trim();
  const plus = raw.startsWith('+') ? '+' : '';
  const digits = raw.replace(/[^\d]/g, '');
  if (digits.length < 8 || digits.length > 15) return '';
  return plus + digits;
}

// ---------------------------------------------------------------------------
// Canonical money — priceBreakdownCents (ISV 15% tax-inclusive split, the
// platform-factura breakdown) + the restaurant-aware orderBreakdownCents now live
// in ./order-money (pure, unit-tested). Platform-factura restaurants (x_pizza) get
// the 15% split; non-platform (la_musa — Soft Restaurant POS factura) get NO split
// (subtotal == total, tax_cents:0). subtotal_cents + tax_cents === total_cents always.
// ---------------------------------------------------------------------------
const { orderBreakdownCents } = require('./order-money');
const { issueQuote } = require('./quote-issue');   // 1C Task 3 — the ONE quote issuer, shared with the redemption quote
/* THE QUOTE KEY (PLAN-quote-token-secret r3 §2.1): ONE secret, ONE reader. The reader below is the only place the key enters the server: a
   usable key (quote-key.js: a string of at least 32 UTF-8 bytes) or null — unbound, unset, empty or short all read as «no key», so
   quotes issue without a token and a sent token is refused. No environment variable is read for it anywhere in this source
   (tools/quote-key-wiring.guard.test.js). Bound on exactly the functions that sign or verify a quote token (the same guard). */
const QUOTE_TOKEN_KEY_V1 = defineSecret('QUOTE_TOKEN_KEY_V1');
const quoteKey = () => { let v = null; try { v = QUOTE_TOKEN_KEY_V1.value(); } catch (_) { v = null; } return require('./quote-key').usableKey(v); };
const { applyConfirmedNetGate, tokenEnforceEnabled, gateInputFromRequest } = require('./token-gate');   // 1C Task 4 — the ONE confirmed-net decision AND its consequences, shared with the card path
const { resolveAndIssueHostedCheckout, retireUnissuedAttempt } = require('./hosted-charge-flow');   // 1C T5 — resume-safe fresh-only gating, extracted so its effects can be run

function validateOrderPayload(body, restaurantId, tables = null) {
  const errors = [];
  const required = ['order_id', 'customer_name', 'customer_phone', 'items_text', 'order_type'];
  for (const f of required) {
    if (body[f] == null || body[f] === '') errors.push(`Missing required field: ${f}`);
  }

  // order_id is used directly in RTDB paths — restrict to a safe charset/length.
  if (body.order_id != null && !/^[A-Za-z0-9_-]{1,64}$/.test(String(body.order_id))) {
    errors.push('order_id has invalid format');
  }

  const lat = asNumber(body.lat);
  const lng = asNumber(body.lng);

  // Recompute total server-side — NEVER trust body.total. Priced against the order's restaurant menu.
  const { total, error: totalError } = computeServerTotal(body.items, restaurantId, tables);   // 1b-1: guarded catalog tables (null → code default)
  if (totalError) errors.push(totalError);

  if (body.order_type === 'delivery') {
    if (!isFiniteNumber(lat) || lat < -90 || lat > 90) errors.push('lat must be a valid latitude');
    if (!isFiniteNumber(lng) || lng < -180 || lng > 180) errors.push('lng must be a valid longitude');
  }

  if (body.order_type !== 'delivery' && body.order_type !== 'pickup') {
    errors.push('order_type must be "delivery" or "pickup"');
  }

  // Sanitize every free-text field (defense-in-depth vs stored XSS + length caps).
  const phone = sanitizePhone(body.customer_phone);
  if (body.customer_phone && !phone) errors.push('customer_phone must be 8–15 digits');

  let payment = sanitizeText(body.payment_method, 30);
  if (payment && !ALLOWED_PAYMENT_METHODS.includes(payment)) payment = '';

  const fields = {
    customer_name: sanitizeText(body.customer_name, 80),
    customer_phone: phone,
    items_text: sanitizeText(body.items_text, 1500),
    notes: sanitizeText(body.notes, 500),
    payment_method: payment,
    address_detected: sanitizeText(body.address_detected, 300),
    address_details: sanitizeText(body.address_details, 300), address_area: body.order_type === 'delivery' ? require('./address-area').addressAreaFrom(body.address_area) : '',   // colonia (PLAN-colonia r1): server policy, '' = omitted
    pickup_time: sanitizeText(body.pickup_time, 40) || 'standard',
    // Factura-with-RTN (D3). razon_social replaces CLIENTE; rtn_cliente validated server-side
    // as 14 digits (never trust the client) — blank if absent/invalid (= consumidor final).
    razon_social: sanitizeText(body.razon_social, 120),
    rtn_cliente: /^\d{14}$/.test(String(body.rtn_cliente || '')) ? String(body.rtn_cliente) : ''
  };

  return { errors, total, lat, lng, fields };
}

// ---------------------------------------------------------------------------
// Rate limiting for the public createOrder endpoint.
//
// The order-intake bearer secret is, by design, public in the browser, so
// createOrder must defend itself as a public endpoint. These fixed-window
// counters live in RTDB so they're shared across all function instances — an
// in-memory limiter would be useless because Cloud Functions scale out to many
// instances, each with its own memory. The /rate_limits subtree is written
// only by this function (Admin SDK) and is default-denied to all clients (no
// rule grants access), so no security-rule change is needed.
//
// Calibrated to a single low-volume restaurant: generous for real customers,
// throttling for spam. NOTE: many Honduran mobile users share a carrier-grade
// NAT IP, so the IP bucket is a coarse flood-guard only — the per-PHONE bucket
// is the primary control. Tune to operational reality.
// ---------------------------------------------------------------------------
const RATE_LIMIT_BUCKETS = {
  ip:    { windowMs: 10 * 60 * 1000, max: 20 },  // coarse flood guard (CGNAT-aware)
  phone: { windowMs: 10 * 60 * 1000, max: 4 },   // primary: new orders per phone / 10 min
  confirm_ip: { windowMs: 10 * 60 * 1000, max: 80 }, // confirm/poll guard: each payment does
                                                    // ~1 confirm (+ a few polls on 202), so this
                                                    // caps capture-hammering without blocking legit polling
  claim_token: { windowMs: 10 * 60 * 1000, max: 15 }, // Track A claimPrefill: throttle per-TOKEN (the spoof-PROOF
                                                     // capability; on Cloud Run req.ip == the client-appended
                                                     // XFF, spoofable) — caps repeated phone pulls on one leaked
                                                     // link. Generous for legit retries; invalid-token probing
                                                     // is 403'd by the core + bounded by maxInstances.
  quote_ip: { windowMs: 10 * 60 * 1000, max: 120 }, // 1d 2a quoteOrder: a checkout re-quotes on every cart
                                                   // edit, so the ceiling is high; it exists only so a
                                                   // free, unauthenticated pricing read can't be used as
                                                   // an amplifier. Writes nothing, reserves nothing.
  claim_uid: { windowMs: 10 * 60 * 1000, max: 20 }  // claimOrder: throttle per verified UID — protects the
                                                    // TOKENLESS order_id-enumeration path (the per-token bucket
                                                    // can't). The uid is OTP-minted (not spoofable).
};

// Hash a rate-limit key (IP / phone) into an RTDB-safe, non-PII key. Avoids
// storing raw IPs/phones under /rate_limits and dodges forbidden key chars
// ('.', ':', '+', etc).
// rateLimitKey is imported from ./order-dedup (extracted so require-safe modules — the F3 guard — share it).

// Fixed-window rate limit backed by an atomic RTDB transaction (correct across
// concurrent instances). Returns { allowed, retryAfterSec }. FAILS OPEN on any
// DB error — for a small shop a transient RTDB hiccup must never block a real
// customer's order; abuse during such a window is the lesser harm.
async function checkRateLimit(db, bucket, rawKey, cfg) {
  if (!rawKey) return { allowed: true, retryAfterSec: 0 };
  const ref = db.ref(`rate_limits/${bucket}/${rateLimitKey(rawKey)}`);
  const now = Date.now();
  try {
    const res = await ref.transaction((cur) => {
      if (!cur || now - cur.window_start >= cfg.windowMs) {
        return { count: 1, window_start: now };   // new window
      }
      if (cur.count >= cfg.max) {
        return;                                    // over limit → abort (no write)
      }
      return { count: cur.count + 1, window_start: cur.window_start };
    });
    if (res.committed) return { allowed: true, retryAfterSec: 0 };
    const v = res.snapshot.val();
    const retryAfterSec = v
      ? Math.max(1, Math.ceil((v.window_start + cfg.windowMs - now) / 1000))
      : 1;
    return { allowed: false, retryAfterSec };
  } catch (e) {
    console.error(`checkRateLimit: ${bucket} transaction failed (failing open)`, e.message);
    return { allowed: true, retryAfterSec: 0 };
  }
}

// ---- The endpoint ----
//
// createOrder is wrapped in an Express app (rather than being a bare
// (req, res) handler) so that an error-handling middleware can catch
// body-parser failures. Without this, Firebase Functions v2's auto-applied
// JSON body parser, when it encounters malformed JSON, lets the SyntaxError
// fall through to the default error handler which returns HTTP 500. That's
// wrong: malformed JSON is a CLIENT error (the caller sent garbage), so it
// should return 400.
//
// The error middleware below intercepts that specific case and returns a
// proper 400. Other unexpected errors fall through unchanged.
//
// The handler logic itself is identical to what existed before — it's just
// now mounted on `createOrderApp.all('*', ...)` instead of being passed
// directly to onRequest.

const createOrderApp = express();

createOrderApp.all('*', async (req, res) => {
  // Method check
  if (req.method !== 'POST') {
    res.set('Allow', 'POST');
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  // Auth check — shared secret from Authorization: Bearer <secret>
  const SECRET = process.env.MAKE_SECRET;
  if (!SECRET) {
    console.error('MAKE_SECRET env var is not set — refusing all requests');
    return unauthorized(res, 'server misconfigured');
  }
  const authHeader = req.get('authorization') || '';
  const presented = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!presented || presented !== SECRET) {
    console.warn('createOrder: bad/missing bearer token');
    return unauthorized(res, 'invalid bearer token');
  }
  if ((req.body || {}).order_id != null && typeof req.body.order_id !== 'string') return badRequest(res, 'order_id must be a string');   // D4 (Codex r2 P1): a non-string id is refused FIRST — String(['sdk_…']) would persist inside the SDK namespace
  if (require('./payments/sdk/order-id').inSdkNamespace((req.body || {}).order_id)) return badRequest(res, 'order_id_namespace');   // D4: an SDK order id belongs to placeSdkOrder ONLY (a cash / hosted request never writes over an SDK order)

  /* P-SELFUPDATE §5 — client identity log line + the EARLY, side-effect-free floor admission (before pricing, the rate
     limiter, the reserve and any write). Floor OFF (absent) → nothing below changes. A below-floor request is admitted
     ONLY when the order already exists (the idempotency branch below answers it before any write); otherwise it is NEW
     payable work → 426 with ZERO mutation. */
  const clientHdr = CF.readClientHeaders(req);
  CF.logClientVersion('createOrder', clientHdr); { const rc = require('./catalog/client-retired').retiredClientRefusal(clientHdr); if (rc) return res.status(rc.status).json(rc.body); }   // S2b §6: the admission gate (ON only)
  const ordersFloor = (await clientFloorReader().floorFor('orders')).floor;
  let floorAdmittedBelow = false;
  if (CF.isBelowFloor(clientHdr, 'orders', ordersFloor)) {
    if (!(await CF.existingOrderProbe(getDatabase(), (req.body || {}).order_id)).admit) return CF.updateRequired(res, 'orders', ordersFloor);
    floorAdmittedBelow = true;
  }

  // Best-effort client IP for rate limiting. X-Forwarded-For's left-most entry
  // is client-supplied (spoofable), so IP limiting is a soft control only — the
  // per-phone limit below is the stronger signal. Good enough as a flood guard.
  const clientIp = (req.headers['x-forwarded-for'] || '').split(',')[0].trim()
    || req.ip || 'unknown';

  // Parse + validate. Resolve restaurant_id FIRST — it selects the menu the total is priced
  // against and gates idempotency + identity below. Missing → x_pizza; unknown → 400.
  const body = req.body || {};
  // 2a: warm the registry before resolving. A no-op once this instance has read it — the cost is one
  // metadata call per cold start, not one per order.
  await restaurantRegistry().ready();
  const { restaurantId, error: ridError, defaulted: ridDefaulted } = resolveRestaurantId(body.restaurant_id, restaurantRegistry().known());
  if (ridError) return badRequest(res, ridError);
  if (!ridDefaulted) console.log(`createOrder: restaurant_id=${restaurantId}`); const entryMode = require('./entry-mode').applyEntryMode(body, { rid: restaurantId, clientHdr }); if (entryMode.refuse) return res.status(400).json({ error: entryMode.refuse });   // entry-mode r1: «app order» from VERIFIED facts (the manifest), resolved ONCE here (createOrder), before the tip check and the guest gates
  const db = getDatabase(); const dpP = DW.loadPricing(db, restaurantId); if (TIP.refuse(res, body)) return;   // S2: a malformed tip / tip + reward → refused before any read, reserve or write · 1b-1: hoisted above validation (the RTDB alarm sink); S3a: the envío config read starts NOW, in parallel with the first reads
  const pricingTables = await resolvePricingTables(restaurantId);      // 2c: catalog-authoritative; null = fail-closed
  // 2c FAIL-CLOSED GUARD — the FIRST statement after the resolver, deliberately. Everything below can
  // reach a pricing seam: validateOrderPayload → computeServerTotal, which silently falls back to the
  // retired code tables on a null; and the redemption seams call requireTables BEFORE their own try, so
  // a null reaching them escapes this handler as a 500 instead of a typed response. Rejecting here, at
  // the top, is what makes all of those safe at once — guarding them individually would not.
  // It is also the FISCAL barrier: pricedLineItems is reached further down, and fiscal's own
  // resolvePriceTables(null) would fall back to code — so this reject is the only thing preventing a
  // code-priced factura. Nothing has been written and no money has moved at this point.
  if (!pricingTables) return pricingUnavailable(res);
  // 2a Task 6 — the catalog-authored redemption allowlist. Deliberately BELOW the fail-closed guard:
  // that guard must stay the first statement after the resolver, and an order that cannot be priced is
  // rejected regardless. Resolved ONCE per request so the dedupe fingerprint and the reserve cannot see
  // different eligibility — a divergence there flips prep.ok, changes the fingerprint, and false-409s a
  // legit retry into a DOUBLE ORDER. null ⇒ the in-code allowlist (today's answer); never a throw.
  const redeemEligible = await gateReader().redeemEligibleFor(restaurantId);
  // 🔴 ONE READ PER REQUEST. tokenEnforceEnabled fails safe to GRACE, so a config outage degrades the
  // gate to pre-1C behaviour rather than refusing every order in both restaurants. Read once here and
  // passed down — a flag re-read between gates could answer differently about the same order. Sits
  // AFTER the resolver → fail-closed guard → eligibility chain, which is pinned contiguous elsewhere.
  // T6 ships the READING only; the flip to true is an owner action once the client has shipped and the
  // no-token rate has reached ~0 (server and client must both be live before enforcing).
  const tokenEnforce = await tokenEnforceEnabled(db); if (!fiscalKeyModeOk(restaurantId, keyModeOfTables(pricingTables))) return pricingUnavailable(res);   // S0 fiscal fence: refused before any write or hold

  /* ── 1D D4-grace — RESOLVE THE IDENTITY FORWARD, ONCE, BEFORE PRICING ────────────────────────
     Placed here because everything below prices through itemPricingKey, and the stamp is what that
     reads. 🔴 It cannot change a price: a line is stamped only where the registry's answer EQUALS the
     raw legacy accessor computed from the client's own fields, so the key selected is the key that
     would have been selected anyway. A disagreement stamps nothing and is logged.
     getFirestore is passed as a GETTER so a cold-instance throw is caught inside the guard rather than
     failing the request — the lesson D3 paid for. */
  const grace = await resolveGraceKeys(getFirestore, restaurantId, body.items, { stamp: PRICING_KEY_STAMP, keyMode: keyModeOfTables(pricingTables) });
  reportForwardCoverage(String(body.order_id || ''), restaurantId, grace.coverage, grace.disagreements); { const rl = RL.resolveLines(restaurantId, body, pricingTables); if (!rl.ok) { const rf = RL.resolutionRefusal(rl); return res.status(rf.status).json(rf.body); } if (usesPlatformFactura(restaurantId) && RL.labelGap(body, pricingTables)) return res.status(503).json({ error: 'labels_unavailable', retryable: true }); }   // S1b: every line resolves to a key the tables hold, before any check or price

  const { errors, total, lat, lng, fields } = validateOrderPayload(body, restaurantId, pricingTables); require('./phone/wire').applyWireContract(require('./phone/flag').phoneWireStrictNow(db), body, errors, fields);   // INTL S-core step 3 — the flagged wire contract (OFF = no-op) [create]
  if (errors.length > 0) {
    return badRequest(res, errors.join('; '));
  }

  const orderId = String(body.order_id);
  const orderType = body.order_type;

  // Online payments must NEVER enter through createOrder — they enter via chargeOnlineOrder as a
  // pending_payment order that only materializes after a VERIFIED capture. Without this guard a POST with
  // payment_method:'online' (+ scheduled_for) would write a held/live order with NO charge, and at release
  // buildMaterializeUpdates({paymentMethod:'online'}) would flip it to payment_status:'confirmed' → an
  // UNPAID order goes live (Codex-on-diff #1). createOrder is cash / card-on-delivery only.
  if (fields.payment_method === 'online') {
    return badRequest(res, 'online payments must use chargeOnlineOrder');
  }

  // (1b-1: `db` is now obtained above, before validation, so the pricing resolver can alarm on RTDB.)

  // Logged-in attribution (H2) — a SEPARATE `X-Firebase-ID-Token`, verified server-side. Guest path byte-identical
  // (no/malformed/expired/foreign token → guest); a client-supplied customer_uid is NEVER trusted. Derived HERE
  // (moved above the idempotency check) because the content-fingerprint recompute (redemption branch) needs the
  // verified uid. Read-only — no side effect on ordering.
  let customer_uid = null;
  const idTok = req.get('x-firebase-id-token');
  if (idTok) {
    try {
      const dec = await getAuth().verifyIdToken(idTok);
      if (dec && dec.customer === true && dec.uid) {
        const tomb = await require('./member-auth').readTomb(getDatabase(), dec.uid);   // H10: a tombstoned account never re-accrues; 5f 12-21: GATED (cappMemberUid's gated listener on this path runs in this function — SDK #10653); 12-22: an unknown read throws TOMB_UNKNOWN
        customer_uid = await require('./member-auth').cappMemberUid(getDatabase(), entryMode.mode, attributionUid(dec, tomb.exists()));   // S-3: app orders only (the RESOLVED mode)
      }
    } catch (e) { if (require('./member-auth').isTombUnknown(e)) return require('./member-auth').answerTombUnknown(res, 'createOrder'); /* malformed/expired/foreign → ignore, treat as guest; 5f 12-22: an UNKNOWN tombstone read is never a guest (Codex #1045 P2) — refused retryable before any write */ }
  }
  /* checkout:begin gate-create */
  // PLAN-guest-checkout-server r4 §2.3 INVARIANT: createOrder never places a capp-guest order — refused HERE, after identity and
  // BEFORE the existence read and every write. Forms + members: null with zero I/O (checkout-guest-gate.js).
  const cappGuestRefusal = require('./checkout-guest-gate').createOrderRefusal(entryMode.mode, customer_uid, body);
  if (cappGuestRefusal) return res.status(400).json({ error: cappGuestRefusal });
  /* checkout:end gate-create */

  // Content fingerprint for THIS request — computed ONCE, read-only, and threaded to BOTH the idempotency
  // content-check (below) AND the stored payment_fingerprint (create-order-build), so store==compare can never
  // drift (a drift would false-409 every legit retry → double orders). Redemption uses prepareRedemption
  // (read-only — NEVER the reserve). Fail-open → null (case 4 skipped; a recompute failure never blocks a retry).
  const scheduledForRawEarly = SCHED.normalizeScheduledFor(body.scheduled_for);
  /* a1:begin cash-paid-text-full */
  const paidTextFull = sanitizeText(body.items_text, Infinity);   // PLAN-A A8a: the untruncated paid text, kept in memory (the 'a8' candidate's source)
  /* a1:end cash-paid-text-full */
  const incomingFp = await computeIncomingFingerprint(
    { orderId, restaurantId, total, itemsText: fields.items_text, items: body.items, redeem: body.redeem,
      customerUid: customer_uid, scheduledForRaw: scheduledForRawEarly, orderType, tipCents: TIP.ofBody(body) },
    { orderBreakdownCents, prepareRedemption, orderFingerprint, schedFingerprintExtra: SCHED.fingerprintExtra, db, tables: pricingTables, eligible: redeemEligible });   // 1b-1b GRILL-FIX #1: classifier prices redemption on the SAME source as the reserve

  // Idempotency check — a re-submit of an EXISTING order_id returns idempotent-200 ONLY for the SAME LIVE cash
  // order (same restaurant + method + non-terminal + content match); every other state → 409 order_conflict,
  // never a false "order placed" (F1/Miguel: a cash re-submit of an abandoned ONLINE order_id used to 200 with
  // NOTHING on the KDS). Resolved HERE — before config/rate-limit/reserve — so a legit retry short-circuits
  // exactly as today's return did (no 429-on-retry, no re-reserve). See createorder-classify.js.
  try {
    const existing = await db.ref(`orders/${orderId}`).once('value');
    if (existing.exists()) {
      const ev = existing.val();
      const own = require('./order-owner').ownerOf(ev, customer_uid); if (own === 'non_owner') return res.status(409).json(OE.orderExistsBody(require('./order-owner').NON_OWNER_REASON, orderId));   // PLAN-3a-order-owner: a DIFFERENT verified identity learns nothing (owner §5 = A)
      // 1D D4-b: ONLY a record tagged canonical costs a canonical recompute (from the same snapshot `ev`);
      // an untagged record takes today's path with no extra work (call-sequence golden).
      const canonicalIncoming = (ev && ev.fp_format !== undefined && ev.fp_format === 'canonical')
        ? await computeCanonicalIncomingFingerprint(
          { orderId, restaurantId, total, itemsText: fields.items_text, items: body.items, redeem: body.redeem,
            customerUid: customer_uid, scheduledForRaw: scheduledForRawEarly, orderType, tipCents: TIP.ofBody(body) },
          { orderBreakdownCents, prepareRedemption, schedFingerprintExtra: SCHED.fingerprintExtra, db, tables: pricingTables, eligible: redeemEligible, context: contextOfTables(pricingTables) })
        : null;
      /* a1:begin cash-a8-incoming */
      // PLAN-A A8a: ONLY a record marked 'a8' costs the untruncated recompute (from the same snapshot `ev`); unmarked → today's path
      const a8Incoming = (ev && ev[TV.ORDER_FIELD] === TV.TEXT_A8)
        ? await computeIncomingFingerprint(
          { orderId, restaurantId, total, itemsText: paidTextFull, items: body.items, redeem: body.redeem,
            customerUid: customer_uid, scheduledForRaw: scheduledForRawEarly, orderType, tipCents: TIP.ofBody(body) },
          { orderBreakdownCents, prepareRedemption, orderFingerprint, schedFingerprintExtra: SCHED.fingerprintExtra, db, tables: pricingTables, eligible: redeemEligible })
        : null;
      /* a1:end cash-a8-incoming */
      const cls = classifyExistingOrder(ev,
        { paymentMethod: fields.payment_method, restaurantMatches: sameRestaurant(ev.restaurant_id, restaurantId), incomingTip: TIP.ofBody(body) },
        incomingFp, { isPaymentStatusClosed: MR.isStatusChangeClosedToAutomation, canonicalIncoming, a8Incoming });
      if (cls.action === '409') {
        // D4-c5 P1: today's self-heal literal ONLY for a `closed` order provably terminal and money-free (from `ev`, no read)
        const oe = OE.decideCashExistingRefusal(cls.reason, ev);
        if (oe.legacy) {
          console.warn(`createOrder: ${orderId} exists — 409 order_conflict (${cls.reason}, terminal-safe)`);
          return res.status(409).json({ error: 'order_conflict', reason: cls.reason, order_id: orderId });
        }
        console.warn(`createOrder: ${orderId} exists — 409 order_exists (${cls.reason})`);
        return res.status(409).json(OE.orderExistsBody(oe.reason, orderId));
      }
      console.log(`createOrder: order ${orderId} already exists, returning idempotent`);
      return res.status(200).json({ ok: true, idempotent: true, order_id: orderId, tracking_token: own === 'owner' ? (ev.tracking_token || null) : null });
    }
  } catch (e) {
    console.error('createOrder: existence check failed', e);
    return res.status(500).json({ error: 'Database read failed', detail: e.message });
  }
  // P-SELFUPDATE §5 (2) — the AUTHORITATIVE create decision: the order does not exist, so this request would CREATE
  // payable work. A below-floor request admitted on the probe's existence read (a race: the order vanished in between)
  // is refused with a NON-426 typed conflict — never presented as a safe-to-reload 426. Nothing has been written.
  if (floorAdmittedBelow) {
    console.warn(`createOrder: ${orderId} below the client floor reached the create decision — client_update_race`);
    return res.status(409).json(OE.orderExistsBody('client_update_race', orderId));
  }
  // D4 S4 (A2): a cash order that REPLACES the caller's own SDK order (a switch) requires it placed or safe_to_switch; anything else
  // ignored. The ONE rule the SDK finish uses (payments/sdk/replaces.js) — before any reserve, rate-limit token or write.
  { const rr = await require('./payments/sdk/replaces').replacesRefusal({ db }, { orderId, replacesOrderId: body.replaces_order_id, uid: customer_uid }); if (rr) { console.warn(`createOrder: ${orderId} — 409 previous_payment_unresolved (replaces an unresolved SDK order)`); return res.status(rr.status).json(rr.body); } }

  // D4-c4 §3/§0.5 — "Pausar pedidos": this request is NEW work (every existing-order answer and the :839 race returned
  // above, unchanged). The control read starts HERE, alongside the identity read just below; it is decided after it.
  const ctlP = OC.orderControlFor(db, restaurantId);

  // Config-plane identity (ADR-0002): fail-closed read, gate intake on active, zone-check from
  // config. After the idempotency check so idempotent retries don't re-read config; the delivery
  // zone enforcement (clients are bypassable) now uses identity.hub + identity.delivery_radius_km.
  let restIdentity;
  try {
    restIdentity = await getRestaurantIdentity(db, restaurantId);
  } catch (e) {
    console.error(`createOrder: config unavailable for ${orderId}: ${e.message}`);
    res.set('Retry-After', '2');
    return res.status(e.statusCode || 503).json({ error: 'Service temporarily unavailable', detail: 'restaurant config unavailable', retryable: true });
  }
  {
    const ctl = await ctlP;   // D4-c4: PAUSED → 423 ordering_paused; UNKNOWN → the retryable 503 — before any write
    if (ctl) {
      console.warn(`createOrder: ${orderId} — ${OCS.REFUSALS[ctl].status} (order control: ${ctl})`);
      return OC.respond(res, ctl);
    }
  }
  if (!restIdentity.active) {
    console.warn(`createOrder: ${restaurantId} inactive — rejecting ${orderId}`);
    return res.status(400).json({ error: 'Restaurant closed', detail: 'Not accepting orders right now' });
  }
  if (orderType === 'delivery') {
    const distanceKm = haversineKm(lat, lng, restIdentity.hub_lat, restIdentity.hub_lng);
    if (!DW.isApp(body) && distanceKm > restIdentity.delivery_radius_km) {   // owner 2026-11-10: an app order's limit is the platform band table
      console.warn(`createOrder: order ${orderId} rejected — ${distanceKm.toFixed(2)}km > ${restIdentity.delivery_radius_km}km radius`);
      return badRequest(res, `Outside delivery zone (${distanceKm.toFixed(1)}km from restaurant, max ${restIdentity.delivery_radius_km}km)`);
    }
  }
  const hubSnap = hubSnapshot(restIdentity);

  // ── Item availability gate (KDS 2b · KDS_2B_PLAN.md §6/§8). Runs AFTER the idempotency dedupe (an
  // accepted retry already returned above → no re-eval) and validate, but BEFORE the rate-limit
  // increment and any order/scheduled write — so a blocked (86'd) cash attempt writes NOTHING (no
  // orders/{id}, no rate_limits). checkItemAvailability is fail-open internally (a read error/absent
  // node ⇒ blocked:[] ⇒ the sale proceeds), so a Firebase hiccup can never wrongly reject.
  const availGate = await checkItemAvailability(db, body.items, restaurantId, keyModeOfTables(pricingTables));
  if (availGate.blocked.length > 0) {
    console.warn(`createOrder: rejecting ${orderId} — unavailable item(s): ${availGate.blocked.join(', ')}`);
    return res.status(400).json({ error: 'item_unavailable', blocked: availGate.blocked });
  }

  // Rate limiting. Only genuinely-NEW orders reach here — idempotent retries of
  // 18" NY pizzas are WEEKEND-ONLY (Fri/Sat/Sun) — reject BEFORE any write/reserve AND before checkRateLimit:
  // an availability rejection is a legit-user mistake, not abuse, so it must not burn a rate-limit token
  // (the pure check is also cheaper than the rate-limit transaction). Schedule-aware; x_pizza-scoped.
  {
    const fMs = Number.isFinite(SCHED.normalizeScheduledFor(body.scheduled_for)) ? SCHED.normalizeScheduledFor(body.scheduled_for) : Date.now();
    // 2a: the weekend-only set comes from the CATALOG (weekend_only_cats × the dishes in them), so a
    // portal edit takes effect. Falls back to the static set on any failure — never an open gate.
    // 1D add-product A §0b.1: from the SAME snapshot, the known-key membership — a key it cannot classify (a product
    // added after this snapshot, or a portal addition while the read fails) is refused, retryably, before any write.
    const intakeGates = await gateReader().intakeGatesFor(restaurantId);
    const unknownKeys = absentFromMenu(body.items, restaurantId, intakeGates.known, keyModeOfTables(pricingTables));
    if (unknownKeys.length) {
      console.warn(`createOrder: ${orderId} — 503 menu_updating (keys the gate snapshot does not know: ${unknownKeys.join(', ')})`);
      res.set('Retry-After', '2');
      return res.status(503).json({ ...MENU_UPDATING });
    }
    // 1D add-product B (rev 6): the group rules, render capability on only — a bare launcher line or reward → 409
    // choice_required; a choice whose launcher is 86'd → item_unavailable; an unreadable variant map → 503. Same snapshot,
    // after the dedupe, before any write or reserve.
    const groupRefusal = GI.cashRefusal(await GI.groupIssues({ caps: groupCapabilities(), gates: intakeGates, items: body.items, restaurantId, keyMode: keyModeOfTables(pricingTables),
      rewardKeys: GI.rewardKeysOf(body.redeem), rewardNamespace: GI.rewardNamespaceIn(restaurantId, pricingTables), readAvailability: async () => (await db.ref(`restaurants/${restaurantId}/item_availability`).once('value')).val() }));
    if (groupRefusal) { if (groupRefusal.retryAfter) res.set('Retry-After', String(groupRefusal.retryAfter)); return res.status(groupRefusal.status).json(groupRefusal.body); } { const pk = await require('./catalog/pickup-backstop').pickupRefusal({ restaurantId, versionId: menuOrderVersionOf(pricingTables), keyMode: keyModeOfTables(pricingTables), kind: 'binding', body, gates: gateReader() }); if (pk) { if (pk.status === 503) res.set('Retry-After', '2'); return res.status(pk.status).json(pk.body); } }   // S2-8: pickup-only items on a delivery order, before any write or reserve
    /* extras:begin cash */
    {   // per-product extras: after the dedupe and the group rules, before any write or reserve
      const xr = await extrasCheckFor(restaurantId, pricingTables, body.items, body);
      EI.logShadow('createOrder', restaurantId, xr, EI.ordersClientGen(clientHdr));
      if (EI.refuses(xr)) { if (xr.outcome === 'unavailable') res.set('Retry-After', '2'); return res.status(EI.refusalStatus(xr)).json({ ...EI.refusalBody(xr), order_id: orderId }); }
    }
    /* extras:end cash */
    const weekendKeys = intakeGates.weekend;
    const weekendBad = weekendRefusal(body.items, restaurantId, fMs, weekendKeys, pricingTables, RL.redeemedKeys(body, restaurantId));   // B12b: the cart AND the redeemed dish · B5: the policy is this request's gate read, else the tables that priced it; unknown on a weekday ⇒ refused
    if (weekendBad.refused) { console.warn(`weekend_policy_unknown: ${orderId} — 503 menu_updating`); res.set('Retry-After', '2'); return res.status(503).json({ ...MENU_UPDATING }); }
    if (weekendBad.violation) {
      return res.status(400).json({ ok: false, error: 'weekend_only', item: weekendBad.violation,
        message: weekendBad.message });
    }
  } const dqAdmit = await DW.deliveryFor(db, { rid: restaurantId, mode: orderType, pin: DW.orderPin(body), customerUid: customer_uid, getIdentity: getRestaurantIdentity, pricingP: dpP, tip: body.tip_cents, app: DW.isApp(body) }); { const early = await DW.refusalGate(dqAdmit, async () => {}, orderId); if (early) return res.status(early.refuse.status).json(early.refuse.body); }   // envío limit (Codex build r1 P1): the delivery admission (limit + bands) BEFORE the content stamp, prune, rate tokens and reserve — same refusal bytes, nothing written

  // Layer 2 — content-aware phone rate limit: a same-phone same-content re-tap within the window does NOT
  // consume a phone token, so frantic re-taps of ONE cart can't exhaust the abuse quota meant for DISTINCT
  // orders. Best-effort + FAIL-SAFE (any error → count normally). The ip bucket still counts every submit.
  let phoneRetap = false;
  try {
    const _sf = SCHED.normalizeScheduledFor(body.scheduled_for);
    const ck = orderContentKey({ phone: fields.customer_phone, itemsText: fields.items_text, orderType, scheduledFor: Number.isFinite(_sf) ? _sf : null });
    if (fields.customer_phone && ck) {
      const cbase = db.ref(`recent_order_content/${rateLimitKey(fields.customer_phone)}`);
      /* serial3:begin create-stamp */
      // §3: the prior stamp under the order-independent key OR (a stamp from before §3) the LEGACY key — this cart's text
      // re-ordered into the pricing version's menu order (cached snapshot, no read) — latest wins
      const rec = await readContentStamp(db, { phone: fields.customer_phone, itemsText: fields.items_text, orderType, scheduledFor: Number.isFinite(_sf) ? _sf : null },
        { menuNames: menuNamesOf(restaurantId, pricingTables), orderId });
      /* serial3:end create-stamp */
      phoneRetap = isContentRetap(rec, Date.now(), CONTENT_DEDUP_WINDOW_MS);
      // F3 create-side (SECONDARY, NON-BLOCKING): the PRIOR stamp `rec` may hold a live ONLINE sibling X (same
      // cart) — the rare "X already live when this cash order Y is placed" variant. Raise a dispatcher alert
      // linking X+Y; NEVER block the sale. Detection only, fail-open (any error → Y proceeds silently).
      try {
        if (rec && rec.order_id && rec.order_id !== orderId && rec.payment_method === 'online') {
          const _sib = (await db.ref(`orders/${rec.order_id}`).once('value')).val();
          if (duplicateSiblingDecision(orderId, rec, _sib, 'online').collision) {
            await db.ref(`dispatcher_alerts/duplicate_order_${orderId}`).set({
              order_id: orderId, sibling_order_id: rec.order_id, restaurant_id: restaurantId,
              kind: 'duplicate_of_sibling_create', at: Date.now(),
            });
          }
        }
      } catch (_) {}
      // F3 (Task 1): the stamp now carries {order_id, payment_method} so the materialize-side guard can read the
      // most-recent order for this content-key + point-read its live status. Additive — rate-limit reads only .at.
      await cbase.child(ck).set({ at: Date.now(), order_id: orderId, payment_method: fields.payment_method });
      // bounded: prune this phone's expired content stamps (mirror the whatsapp_mute prune)
      const all = (await cbase.once('value')).val() || {};
      const cutoff = Date.now() - CONTENT_DEDUP_WINDOW_MS, dead = {};
      for (const [k, v] of Object.entries(all)) if (!v || !Number.isFinite(v.at) || v.at < cutoff) dead[k] = null;
      if (Object.keys(dead).length) await cbase.update(dead);
    }
  } catch (_) { phoneRetap = false; }

  // an existing order_id already returned above, so legit retries don't burn
  // budget. Reject before the expensive multi-path write + WhatsApp send.
  for (const [bucket, key, cfg] of [
    ['ip', clientIp, RATE_LIMIT_BUCKETS.ip],
    ['phone', fields.customer_phone, RATE_LIMIT_BUCKETS.phone]
  ]) {
    if (bucket === 'phone' && phoneRetap) continue;   // Layer 2: same-cart re-tap → don't burn a phone token
    const { allowed, retryAfterSec } = await checkRateLimit(db, bucket, key, cfg);
    if (!allowed) {
      console.warn(`createOrder: rate limit (${bucket}) hit for order ${orderId}, retry ${retryAfterSec}s`);
      res.set('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        error: 'Too Many Requests',
        detail: `Rate limit exceeded; retry in ${retryAfterSec}s`
      });
    }
  }

  // Multi-path atomic write — one round-trip creates order + both tasks.
  // Schema mirrors createOrderTasks() in xpizza-delivery.js — these field
  // names are load-bearing (driver app reads recipient_name, destination_lat,
  // and the SDK's pickupComplete() reads pickupTask.linked_task_id).
  const now = ServerValue.TIMESTAMP;
  const updates = {};

  // (customer_uid + the content fingerprint were derived above the idempotency check — see there.)

  // ── Placeability gate (§B) — RE-VALIDATE the slot / closed-kitchen BEFORE any redemption reserve, so that
  // NOTHING between the reserve and the order write can fail (the write itself already releases the hold on
  // failure). These checks depend only on restIdentity.hours / scheduledForRaw / orderType — never on the
  // redemption — so proving placeability first eliminates the orphaned-hold class by construction.
  const scheduledForRaw = SCHED.normalizeScheduledFor(body.scheduled_for);
  const isScheduled = Number.isFinite(scheduledForRaw);
  let releaseAt = null;
  if (isScheduled) {
    const v = SCHED.validateScheduledFor(restIdentity.hours, scheduledForRaw, Date.now(), orderType);
    if (!v.valid) return badRequest(res, `Invalid scheduled time (${v.reason})`);
    releaseAt = SCHED.releaseAtFor(scheduledForRaw, orderType);
  } else if (SCHED.asapWhileClosed(restIdentity.hours, scheduledForRaw, Date.now())) {
    return badRequest(res, 'Cerrado — programá tu pedido');   // ASAP while closed → never dump onto a dark kitchen
  }

  // ── Rewards Phase B1: redemption (cash → RESERVE at create; the completion state consumes; cancel releases).
  // Gated by redemption_enabled + a VERIFIED non-guest uid; the discount is ALWAYS server-computed; ALL-OR-
  // NOTHING (any failure → non-payable 409/401, no order written). No `redeem` in the body → today's behavior
  // byte-for-byte (B1 stays inert until B2 flips the flag on and starts sending `redeem`).
  /* a1:begin cash-version-decl */
  let cashTextVersion = TV.TEXT_LEGACY;   // PLAN-A A8a: legacy unless a retained 'a8' reservation selected otherwise
  /* a1:end cash-version-decl */
  let redemptionCanonical = null;    // stamped onto the order when a reward is applied
  let redemptionPriced = null;       // discounted breakdown + factura lines (Task 4)
  let redemptionReserved = null;     // { uid, rid, orderId } ONLY if THIS call owns the hold → release on write failure
  let redemptionFreeName = null;     // first added-free display name (back-compat)
  let redemptionFreeItems = null;    // v2: the full [{item_id,qty,price_cents,name,cost_pts?}] set → summary_lines footing
  let redemptionResolved = null;     // 1C T4: the RESOLVED redemption the quote's token was issued over — the gate must bind this exact object, not a reconstruction
  let quoteProvenance = null;        // 1C T4: {quote_id, confirmed_net_cents} stamped on a GATED order — absent on a grace order, which is how the two are told apart afterwards
  if (body.redeem != null) {
    // cash has no scheduled fingerprint extra at this point (order_id + discounted total + items_text bind the
    // hold); the completion state consumes, cancel releases. See rewards-redeem-intake.resolveRedemptionForOrder.
    const a1Cash = { paidTextFull, writeMode: TV.WRITE_MODE };   // PLAN-A A8a: the reservation's own marker selects the binding
    const rd = await resolveRedemptionForOrder(db, {
      redeem: body.redeem, items: body.items, restaurantId, orderId,
      customerUid: customer_uid, itemsText: fields.items_text, totalLempiras: total, schedExtra: TIP.extraOf(body), now: Date.now(),
      tables: pricingTables,                                                            // 1b-1b: same guarded tables as the order total
      eligible: redeemEligible,                                                         // 2a: same catalog-authored allowlist as the fingerprint above
      context: contextOfTables(pricingTables),   // 1D D4-b
      ...a1Cash,   // PLAN-A A8a
    });
    if (!rd.ok) return res.status(rd.status).json({ ...rd.body, order_id: orderId });   // ALL-OR-NOTHING: non-payable, no order
    fields.items_text = rd.itemsText;                                                   // La Musa free-item display line appended
    redemptionCanonical = rd.canonical;
    redemptionPriced = rd.priced;
    redemptionFreeName = rd.freeName || null;
    redemptionFreeItems = rd.freeItems || null;
    redemptionResolved = rd.redemption || null;   // 1C T4 — same computeRedemption output the issuer fingerprinted
    if (rd.ownsHold) redemptionReserved = { uid: customer_uid, rid: restaurantId, orderId };
    /* a1:begin cash-selected-version */
    if (rd.textVersion === TV.TEXT_A8) cashTextVersion = TV.TEXT_A8;   // a retained 'a8' reservation → the order carries its binding
    /* a1:end cash-selected-version */
  }
  const OFW = require('./marketing/offer-wire'), OFP = require('./marketing/offer-price'); const dqOffer = await OFW.withOffer({ db, rid: restaurantId, items: body.items, tables: pricingTables, baseTotalL: total, dq: dqAdmit, reward: redemptionPriced, app: DW.isApp(body), nowMs: Date.now(), placement: true, placementAud: OFW.placementAudOf(body.quote_token, quoteKey(), Date.now()), placingUid: customer_uid }); const effectiveTotal = redemptionPriced ? redemptionPriced.total_lempiras : OFP.foodLempiras(total, OFW.offerOf(dqOffer));   // discounted total (== total when no redeem / no offer) · MARKETING (PLAN-5f-marketing-price): the app order's restaurant offer, read FRESH at placement

  const trackingToken = generateTrackingToken();
  // Redeemed → the discounted breakdown + split factura lines (Task 4); else today's pricing, byte-identical.
  const dq = dqOffer; const priceBreakdown = DW.withDelivery(dq, redemptionPriced
    ? { total_cents: redemptionPriced.total_cents, subtotal_cents: redemptionPriced.subtotal_cents, tax_cents: redemptionPriced.tax_cents,
        ...(redemptionPriced.desc_rebaja_cents ? { desc_rebaja_cents: redemptionPriced.desc_rebaja_cents } : {}) }  // A-F: factura comp rebaja (x_pizza only)
    : OFP.foodBreakdown(total, restaurantId, OFW.offerOf(dq)));  // platform → ISV 15% incl.; non-platform → no split · marketing: no offer ⇒ exactly orderBreakdownCents(total, restaurantId)

  // Reward-card display fields (earn_preview + summary_lines) — stamped for ALL orders on the order record +
  // order_tracking. summary_lines uses the DISCOUNTED subtotal-driven footing so it matches the charged total.
  const rewardStamp = buildRewardStamp(body.items, restaurantId, priceBreakdown.subtotal_cents, redemptionCanonical, redemptionFreeName, redemptionFreeItems, pricingTables); if (OFP.discountOf(OFW.offerOf(dq)) > 0 && Array.isArray(rewardStamp.summary_lines)) rewardStamp.summary_lines.push({ name: 'Descuento', qty: 1, cents: -OFW.offerOf(dq).discount_cents });   // marketing: the summary foots to the charged food

  // ── A1: free-order intake. The forms grey out both payment methods + submit `free_order:true` ONLY when
  // the server quote zeroed the total (a fully-comping redemption). We RE-DERIVE it here from the
  // authoritative (re-priced) breakdown — the client flag is an optimistic hint, never trusted. If the
  // client claimed free but the total is NOT actually 0 (stale quote / reward invalidated), REJECT (and
  // release the hold) so the forms re-enable a payment method — we never silently place a payable order the
  // customer never paid for. When free, `free_order:true` is stamped onto the order + driver tasks so cash
  // surfaces show nothing to collect and accounting/factura (A-F) treat it as a comp.
  /* ── 🔴 1C TASK 4 — THE CONFIRMED-NET GATE ───────────────────────────────────────────────────
     Placed HERE for three reasons, each load-bearing:
       • AFTER the idempotency check, so an idempotent re-submit of an order that already exists
         returns its existing id without re-gating and without re-charging anything;
       • AFTER resolveRedemptionForOrder, so the reward the gate binds is the RESOLVED object the
         quote's token was issued over — a reconstruction here would be the second source of truth
         Task 1 showed the net cannot arbitrate;
       • BEFORE anything is written, so a refusal leaves no order behind.

     🔴 THE APPROVED AMOUNT IS THE RECORDED AMOUNT. priceBreakdown.total_cents is what this handler
     stores, what the driver collects and what the factura shows. computeServerNet must produce that
     same number for the same inputs — Task 1 proves it for real carts — and if it ever does not, the
     right answer is to refuse rather than to record a number the gate did not approve. Asserting it
     here makes "checked", "stored" and "collected" provably one number rather than three that agree.

     A refusal after the redemption was reserved MUST release the hold, exactly as free_order_stale
     does below: an order that never exists must not strand a customer's reward. */
  {
    const applied = (await DW.refusalGate(dq, async () => { if (redemptionReserved) await releaseRedemption(db, { ...redemptionReserved, now: Date.now() }).catch(() => {}); }, orderId)) || await applyConfirmedNetGate({
      // The request→gate mapping lives in ONE place (token-gate.js) and is driven end-to-end by
      // composition.test.mjs — a renamed field here used to survive the whole suite.
      gateInput: gateInputFromRequest(body, { reward: redemptionResolved, rid: restaurantId,
        tables: pricingTables, secret: quoteKey(), enforce: tokenEnforce, nowMs: Date.now() }),
      recordedTotalCents: priceBreakdown.total_cents,   // what this handler is about to store and collect
      releaseHold: async () => {
        if (redemptionReserved) await releaseRedemption(db, { ...redemptionReserved, now: Date.now() }).catch(() => {});
      },
      orderId, ...DW.gateExtra(dq),
    });
    if (applied.refuse) return res.status(applied.refuse.status).json(applied.refuse.body);
    quoteProvenance = applied.provenance;
  }

  const freeOrder = !!redemptionPriced && priceBreakdown.total_cents === 0;
  if (body.free_order === true && !freeOrder) {
    if (redemptionReserved) await releaseRedemption(db, { ...redemptionReserved, now: Date.now() }).catch(() => {});
    return res.status(409).json({ error: 'free_order_stale', detail: 'El pedido ya no es gratis; seleccioná un método de pago', order_id: orderId, total_cents: priceBreakdown.total_cents });
  }
  // order.items = the PAID cart lines (the earn base + the non-redeemed factura source); order.factura_items =
  // paid + comped (redeemed x_pizza SAR doc — build-record reads factura_items || items). Non-platform
  // (la_musa — Soft Restaurant POS) opts out → both null → order.items/factura_items omitted.
  // 1b-2 / 2a — the NON-redeem X. Pizza factura prices from the GUARDED catalog tables (the SAME
  // pricingTables the order total and the redemption cluster already use — no code-table read here),
  // so one order's charged total and its SAR document can never come from two different sources.
  // PIN B: resolvePriceTables asserts the tables are tagged for THIS restaurant. Fail-safe, no drop —
  // pricingTables is always a valid catalog-sourced tagged object here: post-2c the createOrder null-guard
  // rejects (pricing_unavailable) on ANY catalog failure BEFORE this line, so the fiscal path never sees
  // null and never code-prices; this seam must never throw on catalog trouble.
  const { menu: facturaMenu, extraPrices: facturaExtras } = resolvePriceTables(restaurantId, pricingTables);
  /* serial3:begin factura-cash-head */
  const facturaPricedBody = redemptionPriced
  /* serial3:end factura-cash-head */
    ? { items: (usesPlatformFactura(restaurantId) ? redemptionPriced.items : null),
        factura_items: (usesPlatformFactura(restaurantId) ? redemptionPriced.factura_items : null), error: null }   // items = paid-only (order.items/earn base); factura_items = paid + comped (SAR doc)
    : (usesPlatformFactura(restaurantId)
      ? pricedLineItems(body.items, facturaMenu, facturaExtras, require('./menu-pricing').labelsOfTables(pricingTables), menuOrderVersionOf(pricingTables))
      : { items: null, error: null });
  /* serial3:begin factura-cash-order */
  // §3 FISCAL: the factura's lines in the MENU order of the version that priced this order (byte-identical to before §3,
  // whatever the body's line order) — catalog/menu-order.js; unavailable → body order, logged with this order_id
  const facturaPriced = await MO.facturaInMenuOrder({ source: menuOrderSource(), restaurantId, versionId: menuOrderVersionOf(pricingTables),
    orderId, bodyItems: body.items, priced: facturaPricedBody });
  /* serial3:end factura-cash-order */

  // Cash tendered (FACTURA_PLAN §2): validated >= total (never trust client), defaults to exact
  // (no change) when absent/invalid so a bad value never blocks the order. Money in centavos.
  let cashTenderedCents = 0;
  if (fields.payment_method === 'cash') {
    const ct = Math.round(Number(body.cash_tendered) * 100);
    cashTenderedCents = (Number.isFinite(ct) && ct >= priceBreakdown.total_cents) ? ct : priceBreakdown.total_cents;
  }

  // F1 residual (codex-gate follow-up): guarantee a REDEMPTION order stores a payment_fingerprint even if the
  // top-level computeIncomingFingerprint blipped to null (a transient prepareRedemption read at :500). The order
  // only reaches here because resolveRedemptionForOrder SUCCEEDED, so redemptionPriced/redemptionCanonical are
  // present — recompute the fp from THOSE (no new I/O), using the SAME formula as computeIncomingFingerprint so
  // store==compare still holds (a retry recomputes an identical fp). Non-redemption keeps incomingFp (already
  // present via the pure orderBreakdownCents). Fail-open — never break the write.
  let storeFp = incomingFp;
  if (!storeFp && redemptionCanonical && redemptionPriced) {
    try {
      const _schedExtra = Number.isFinite(scheduledForRaw) ? SCHED.fingerprintExtra({ scheduled_for: scheduledForRaw, order_type: orderType }) : '';
      storeFp = orderFingerprint(orderId, redemptionPriced.total_cents, fields.items_text,
        [_schedExtra, `rf:${redemptionFingerprint(redemptionCanonical)}`, TIP.extraOf(body)].filter(Boolean).join('|'));
    } catch (_) { storeFp = incomingFp; }
  }
  /* a1:begin cash-a8-store-fp */
  if (cashTextVersion === TV.TEXT_A8 && redemptionCanonical && redemptionPriced) {   // the retained binding's text (fields.items_text is the a8 text)
    const _schedExtraA8 = Number.isFinite(scheduledForRaw) ? SCHED.fingerprintExtra({ scheduled_for: scheduledForRaw, order_type: orderType }) : '';
    storeFp = orderFingerprint(orderId, redemptionPriced.total_cents, fields.items_text, [_schedExtraA8, `rf:${redemptionFingerprint(redemptionCanonical)}`, TIP.extraOf(body)].filter(Boolean).join('|'));
  }
  /* a1:end cash-a8-store-fp */

  // ── Scheduled Orders (§B): a cash/card order with a valid scheduled_for is written HELD — no tasks,
  // no tracking token, no order-received WhatsApp, no factura — and materializes only at release. The slot
  // was already RE-VALIDATED above (before the reserve); releaseAt was computed there. No re-validation here
  // (nothing between the reserve and this write may fail — that's the orphaned-hold fix).
  if (isScheduled) {
    const heldUpdates = buildScheduledOrderRecord({
      orderId, orderType, now, trackingToken, total: DW.totalLempiras(dq, effectiveTotal), lat, lng, fields, hubSnap,
      restaurantId, priceBreakdown, facturaPriced, cashTenderedCents, freeOrder, rewardStamp, menuVersionId: menuOrderVersionOf(pricingTables),
      scheduledFor: scheduledForRaw, releaseAt, paymentFingerprint: storeFp,   // F1: computed at :500 (or recomputed from the resolved reserve for a blipped redemption) → store==compare
    });
    attachCustomerAttribution(heldUpdates, orderId, customer_uid, { now, total: DW.totalLempiras(dq, effectiveTotal), orderType, items_text: fields.items_text, restaurantId, items: body.items, tables: pricingTables });   // 2a: the recipe allowlist follows the catalog
    /* sb:begin cash-dish-qty-held */
    // S-B (ruling F1): the order's canonical dish snapshot — every order, guests included — through the ONE resolver (this charge's tables); absent when unusable
    { const dishQty = require('./ratings/dish-qty').dishQtyOf(body.items, restaurantId, contextOfTables(pricingTables), require('./menu-pricing').keyModeOfTables(pricingTables)); if (dishQty) heldUpdates[`orders/${orderId}`].dish_qty = dishQty; }
    /* sb:end cash-dish-qty-held */
    if (redemptionCanonical) heldUpdates[`orders/${orderId}`].redemption = redemptionCanonical;   // bind the reward to the order (reserved until release→completion)
    /* a1:begin cash-marker-held */
    Object.assign(heldUpdates[`orders/${orderId}`], TV.markerFields(cashTextVersion));   // PLAN-A A8a: presence for 'a8' only, beside the fingerprint
    /* a1:end cash-marker-held */
    /* serial3:begin cash-reward-provenance-held */
    if (redemptionCanonical && rewardSuffixOf(redemptionFreeItems, fields.items_text)) heldUpdates[`orders/${orderId}`].reward_text_appended = rewardSuffixOf(redemptionFreeItems, fields.items_text); if (OFW.offerOf(dq)) heldUpdates[`orders/${orderId}`].offer = OFP.frozenOf(OFW.offerOf(dq));   // §3 r5: what the server appended (provenance) · marketing: the frozen order fact (PLAN §1.9)
    /* serial3:end cash-reward-provenance-held */
    /* 1C T4 — PROVENANCE. Stamped only on a GATED order, which is how a gated one is told from a
       grace one afterwards: absent means no token was presented, present means this exact net was
       confirmed under this quote id. Deliberately alongside the redemption stamp — same shape, same
       reason: bind what the order was agreed against to the order itself. */
    if (quoteProvenance) heldUpdates[`orders/${orderId}`].quote = quoteProvenance;
    require('./marketing/audience-place').stampCash(heldUpdates, orderId, dq, Date.now());   // offer-audience: the signed codes + the deadline index, same update
    heldUpdates[LA().allocPath(orderId)] = LA().snapshotOf(heldUpdates[`orders/${orderId}`], LA().modeOf({ body, clientHdr }), require('./ledger/alloc-lines').linesFor({ record: heldUpdates[`orders/${orderId}`], body, restaurantId, tables: pricingTables })); Object.assign(heldUpdates, await require('./delivery-pin').pinUpdatesFor(db, orderId, heldUpdates[LA().allocPath(orderId)], { owner_uid: customer_uid, now: Date.now() }));   // LEDGER S1: rides the held order's own multi-path update
    try {
      await db.ref().update(heldUpdates);
      console.log(`createOrder: HELD scheduled ${orderType} order ${orderId} for ${scheduledForRaw} (release ${releaseAt})`);
    } catch (e) {
      console.error('createOrder: scheduled write failed', e);
      if (redemptionReserved) await releaseRedemption(db, { ...redemptionReserved, now: Date.now() }).catch(() => {});   // all-or-nothing: never leave a hold with no order (the reward's)
      return res.status(500).json({ error: 'Database write failed', detail: e.message });
    }
    /* tippref:begin cash-held */
    await TP.recordLastTip(db, { uid: customer_uid, body, orderType, orderId });   // after the held commit; non-fatal
    /* tippref:end cash-held */
    // No tracking token, no "order received" WhatsApp — the customer got a scheduled confirmation client-side.
    return res.status(200).json({ ok: true, scheduled: true, order_id: orderId, scheduled_for: scheduledForRaw, release_at: releaseAt });
  }

  // ASAP order (no scheduled_for): the closed-kitchen fail-close was already applied above (before the
  // reserve). Fall through to the live-order write.

  // Order record + driver tasks + public tracking — extracted to a pure builder
  // (create-order-build.js) so the cash path is golden-tested for byte-identical output. The
  // field names are load-bearing (driver app, KDS, tracking site, factura trigger).
  Object.assign(updates, buildCreateOrderUpdates({
    orderId, orderType, now, trackingToken, total: DW.totalLempiras(dq, effectiveTotal), lat, lng, fields, hubSnap,
    restaurantId, priceBreakdown, facturaPriced, cashTenderedCents, freeOrder, rewardStamp, menuVersionId: menuOrderVersionOf(pricingTables),
    paymentFingerprint: storeFp,   // F1: computed at :500 (or recomputed from the resolved reserve for a blipped redemption) → store==compare (idempotent retry recomputes identical)
  }));

  attachCustomerAttribution(updates, orderId, customer_uid, { now, total: DW.totalLempiras(dq, effectiveTotal), orderType, items_text: fields.items_text, restaurantId, items: body.items, tables: pricingTables });   // 2a: the recipe allowlist follows the catalog
  /* sb:begin cash-dish-qty */
  // S-B (ruling F1): the order's canonical dish snapshot — every order, guests included — through the ONE resolver (this charge's tables); absent when unusable
  { const dishQty = require('./ratings/dish-qty').dishQtyOf(body.items, restaurantId, contextOfTables(pricingTables), require('./menu-pricing').keyModeOfTables(pricingTables)); if (dishQty) updates[`orders/${orderId}`].dish_qty = dishQty; }
  /* sb:end cash-dish-qty */
  // Track A (MF2): immediate (cash/live) path — order_tracking is built HERE (not via buildMaterializeUpdates),
  // so stamp has_profile from the resolved server customer_uid. Guest → omitted → order_tracking byte-identical.
  if (customer_uid && updates[`order_tracking/${trackingToken}`]) updates[`order_tracking/${trackingToken}`].has_profile = true;
  if (redemptionCanonical) updates[`orders/${orderId}`].redemption = redemptionCanonical;   // bind the reward to the order (reserved until completion consumes)
  /* a1:begin cash-marker */
  Object.assign(updates[`orders/${orderId}`], TV.markerFields(cashTextVersion));   // PLAN-A A8a: presence for 'a8' only, beside the fingerprint
  /* a1:end cash-marker */
  /* serial3:begin cash-reward-provenance */
  if (redemptionCanonical && rewardSuffixOf(redemptionFreeItems, fields.items_text)) updates[`orders/${orderId}`].reward_text_appended = rewardSuffixOf(redemptionFreeItems, fields.items_text); if (OFW.offerOf(dq)) updates[`orders/${orderId}`].offer = OFP.frozenOf(OFW.offerOf(dq));   // §3 r5: what the server appended (provenance) · marketing: the frozen order fact (PLAN §1.9)
  /* serial3:end cash-reward-provenance */
  /* 1C T4 — PROVENANCE. Stamped only on a GATED order, which is how a gated one is told from a
     grace one afterwards: absent means no token was presented, present means this exact net was
     confirmed under this quote id. Deliberately alongside the redemption stamp — same shape, same
     reason: bind what the order was agreed against to the order itself. */
  if (quoteProvenance) updates[`orders/${orderId}`].quote = quoteProvenance;
  require('./marketing/audience-place').stampCash(updates, orderId, dq, Date.now());   // offer-audience: the signed codes + the deadline index, same update
  updates[LA().allocPath(orderId)] = LA().snapshotOf(updates[`orders/${orderId}`], LA().modeOf({ body, clientHdr }), require('./ledger/alloc-lines').linesFor({ record: updates[`orders/${orderId}`], body, restaurantId, tables: pricingTables })); Object.assign(updates, await require('./delivery-pin').pinUpdatesFor(db, orderId, updates[LA().allocPath(orderId)], { owner_uid: customer_uid, now: Date.now() }));   // LEDGER S1: rides the order's own multi-path update

  try {
    await db.ref().update(updates);
    console.log(`createOrder: wrote ${orderType} order ${orderId}`);
  } catch (e) {
    console.error('createOrder: write failed', e);
    if (redemptionReserved) await releaseRedemption(db, { ...redemptionReserved, now: Date.now() }).catch(() => {});   // all-or-nothing: never leave a hold with no order (the reward's)
    return res.status(500).json({ error: 'Database write failed', detail: e.message });
  }
  /* tippref:begin cash-live */
  await TP.recordLastTip(db, { uid: customer_uid, body, orderType, orderId });   // after the live commit; non-fatal
  /* tippref:end cash-live */

  // Send WhatsApp "order received". We AWAIT this — Cloud Functions
  // doesn't guarantee execution of non-awaited promises (the runtime can
  // freeze the instance once the response is sent). Adds ~500-1000ms to
  // createOrder response time, but the order is already in the database
  // by this point so customer-facing timing is unaffected.
  //
  // Wrapped in try/catch so a WhatsApp failure NEVER causes the order
  // creation to fail — order is already written above.
  // Bound the best-effort "order received" WhatsApp so a slow gateway / config read can never hold the
  // customer's confirmation past the deadline. The order is ALREADY written above; past the deadline the
  // notification is fire-and-forget (a slow send may still land — a one-shot "received" is idempotent enough).
  // notifyWithinDeadline RESOLVES either way, never rejects → an order that's written can never be failed by
  // the notify. CASH ONLY — card "received" is a separate decoupled DB trigger; this does not touch it.
  /* ── 1D D3 — SHADOW IDENTITY CHECK, KICKED OFF HERE SO IT RIDES UNDER THE NOTIFY ──────────────
     The order is already WRITTEN at this point, which is the only place this may start: the check must
     never be able to affect whether an order exists. Started now so its reads overlap the WhatsApp
     await below — a few milliseconds of Firestore under several hundred of WhatsApp — and collected
     after it ONLY IF it has already settled.
     🔴 getFirestore(), NOT `db`. The registry lives in Firestore; `db` here is RTDB. Passing `db`
     would make every read fail, and because a read failure is deliberately not a mismatch, the
     validator would report "no mismatches" forever while checking nothing. That is the failure this
     whole module's liveness counting exists to expose, and it is one identifier away at every call
     site — hence the note rather than a silent argument.
     🔴 NOT Promise.all-ed with the notify. The notify settles on success OR failure OR deadline, so
     racing them would make a fast or disabled notify wait for the check — the response must never wait
     for this, on any path. */
  const shadowCheck = startShadowCheck(getFirestore, restaurantId, body.items, { keyMode: keyModeOfTables(pricingTables) });

  const WA_NOTIFY_DEADLINE_MS = parseInt(process.env.CREATEORDER_WA_NOTIFY_MS || '5000', 10);
  await notifyWithinDeadline((async () => {
    if (await whatsapp.isEnabledForRestaurant(db, restaurantId)) {
      try {
        // Pickup vs delivery have different copy. Pickup says "te avisamos
        // cuando esté listo para recoger" instead of "en camino". Delivery
        // template is unchanged.
        let waBody;
        if (orderType === 'pickup') {
          waBody = whatsapp.tplPickupReceived({
            customerName: String(updates[`orders/${orderId}`].customer_name || ''),
            orderId,
            itemsText: String(updates[`orders/${orderId}`].items_text || ''),
            total: effectiveTotal,
            pickupTime: String(updates[`orders/${orderId}`].pickup_time || 'standard'),
            trackingToken,
            restaurantId
          });
        } else {
          waBody = whatsapp.tplOrderReceived({
            customerName: String(updates[`orders/${orderId}`].customer_name || ''),
            orderId,
            itemsText: String(updates[`orders/${orderId}`].items_text || ''),
            total: DW.totalLempiras(dq, effectiveTotal), ...DW.waEnvio(priceBreakdown),   // S3c: the charged total + the «Envío» line
            trackingToken,
            restaurantId
          });
        }
        await whatsapp.sendMessage(updates[`orders/${orderId}`].customer_phone, waBody, restaurantId);
      } catch (e) {
        console.error('createOrder: whatsapp send failed (order still created)', e.message);
      }
    }
  })(), WA_NOTIFY_DEADLINE_MS);

  /* 🔴 COLLECT ONLY IF ALREADY SETTLED — the response is never held. A sample that has not landed by
     here is DROPPED and recorded as such, so the drop RATE is visible in the heartbeat rather than
     being invisible coverage loss. Classified by what is observed AT this boundary: a read still
     outstanding is `dropped` even if it would have resolved a millisecond later, and its later
     settlement reports nothing further. Reporting is synchronous logs plus a detached alert. */
  /* null covers BOTH "not settled in time" and "the kickoff itself could not start" — a handle getter
     that threw. Either way the sample is dropped and the heartbeat says so; neither can fail an order
     that is already written. */
  const shadowResult = (shadowCheck && shadowCheck.isSettled()) ? shadowCheck.value() : null;
  reportIdentityShadow(db, {
    rid: restaurantId, orderId,
    outcome: shadowResult ? (shadowResult.status === 'ok' ? 'reported' : shadowResult.status) : 'dropped',
    result: shadowResult,
  });

  return res.status(200).json({ ok: true, order_id: orderId, tracking_token: trackingToken, ...(require('./order-private').noStore(res, await require('./order-private').placementFields(db, { orderId, record: updates[`orders/${orderId}`], mode: LA().modeOf({ body, clientHdr }), now: Date.now() }))) });
});

// Error middleware: catches SyntaxError / 'entity.parse.failed' from the
// auto-applied JSON body parser and returns 400 instead of letting it fall
// through to the default 500. Express invokes error middleware (4-arg
// signature) when ANY upstream middleware calls next(err).
//
// If the error isn't a parse failure, fall through to the default handler.
createOrderApp.use((err, req, res, next) => {
  if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
    console.warn('createOrder: malformed JSON in request body (parse_failed)');   // rule 20: never err.message — it quotes the body
    return res.status(400).json({ error: 'Bad Request', detail: 'Malformed JSON in request body' });
  }
  // eslint-disable-next-line no-unused-vars
  next(err);
});

exports.createOrder = onRequest(
  {
    region: 'us-central1',
    cors: true,            // browser-callable — order form posts directly (no Make.com relay)
    timeoutSeconds: 30,
    memory: '512MiB',
    minInstances: 1,       // keep one warm — the cash order path is customer-facing; avoid cold-start lag
    secrets: [QUOTE_TOKEN_KEY_V1],   // the quote key: this handler verifies a sent quote token (price gate, audience evidence)
    maxInstances: 10       // blast-radius cap: the intake secret is public, so bound
                           // how much concurrent order-spam can fan out. Tune up if
                           // real peak traffic ever approaches this.
  },
  createOrderApp
);

// ============================================================
// chargeOnlineOrder — open an online-payment attempt (AUTH+CAPTURE)
// ============================================================
//
// The pending-first entry point for PIXELPAY online card orders. It is the ONLY
// writer that creates an online order, and it writes it as a HIDDEN `pending_payment`
// order with NO tasks/tracking — those are materialized only after the payment is
// server-CAPTURED + confirmed (confirmOnlinePayment). This function NEVER calls
// PixelPay and returns NO signature: the browser SDK runs a 3DS AUTH with the public
// app_key + auth_hash, and the server confirms authoritatively later via doCapture.
//
// Money-safety (see PAYMENT-PLAN.md invariants I1-I8):
//   - A single CAS transaction on orders/{id} installs `active_attempt_id` — the
//     atomic charge lock — so two concurrent submits can't open two attempts.
//   - Each attempt is bound to PixelPay by `pixelpay_order_id = ${order_id}-${attempt_id}`,
//     which the browser auths and the server captures, so a late/old/second auth is
//     distinguishable at capture time and can't be mistaken for the active one.
//   - An economic `payment_fingerprint` (order_id + total_cents + items) is
//     pinned on first write; a later call with the same order_id but a different
//     cart/total is rejected 409 (can't mutate the charged amount).
//   - Recovery: if `active_attempt_id` is set but the attempt record is missing
//     (crash between the order write and the attempt write), we recreate THAT
//     attempt id — never mint a second one (Codex R4 caution #3).
//
// Auth + abuse posture mirrors createOrder: same public bearer secret, same
// IP+phone rate-limit buckets. The pure helpers (attempt acquisition, fingerprint,
// money conversion) live in ./pixelpay-charge so they're unit-testable in isolation.
const { orderFingerprint, centsToLempiras } = require('./pixelpay-charge');
const { acquireHostedAttempt, classifyHostedAttempt, HOSTED_TTL_MS } = require('./pixelpay-hosted-charge');
const { createHostedCharge, formatPixelPayExpiry } = require('./pixelpay-hosted');

const chargeOnlineApp = express();

chargeOnlineApp.all('*', async (req, res) => {
  if (req.method !== 'POST') {
    res.set('Allow', 'POST');
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  // D4 §A1: the mode comes ONLY from which export was invoked (placeSdkApp's middleware sets it; nothing in the request can)
  const SDK_MODE = res.locals.sdkMode === true;
  if (SDK_MODE) {   // D4 §A2 B1: exactly ONE credential kind (member ID token | guest ticket), validated HERE, no fail-open; app semantics
    const b1 = await require('./payments/sdk/intake').authorize(req, {
      db: getDatabase(), clock: () => Date.now(), deadlineMs: 1500, attributionUid,
      verifyIdToken: (t) => getAuth().verifyIdToken(t), isTombstoned: async (uid) => (await require('./lib/rtdb-gate').gatedGet(getDatabase().ref('deleted_uids/' + uid))).exists(),
      normalizePhone: require('./whatsapp').normalizePhone, phoneHash: (d) => require('./otp-lib').phoneHash(d), cartFpFromBody: require('./checkout-guest-lib').cartFpFromBody,
    });
    if (b1.refuse) return res.status(b1.refuse.status).json(b1.refuse.body);
  } else {
    // Same public bearer secret as createOrder (it's by-design public in the
    // browser; the rate limiter + server-recomputed total are the real defense).
    const SECRET = process.env.MAKE_SECRET;
    if (!SECRET) {
      console.error('chargeOnlineOrder: MAKE_SECRET not set — refusing all requests');
      return unauthorized(res, 'server misconfigured');
    }
    const authHeader = req.get('authorization') || '';
    const presented = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!presented || !constantTimeEqual(presented, SECRET)) {
      console.warn('chargeOnlineOrder: bad/missing bearer token');
      return unauthorized(res, 'invalid bearer token');
    }
    if ((req.body || {}).order_id != null && typeof req.body.order_id !== 'string') return badRequest(res, 'order_id must be a string');   // D4 (Codex r2 P1): a non-string id is refused FIRST — String(['sdk_…']) would persist inside the SDK namespace
    if (require('./payments/sdk/order-id').inSdkNamespace((req.body || {}).order_id)) return badRequest(res, 'order_id_namespace');   // D4: an SDK order id belongs to placeSdkOrder ONLY (a cash / hosted request never writes over an SDK order)
  }

  /* P-SELFUPDATE §5 — client identity log line + the EARLY floor admission. Floor OFF → nothing below changes. A
     below-floor request continues ONLY if a read-only probe finds a still-LIVE checkout for this order (a genuine
     reuse); it must then also be classified `reuse` below, and acquire refuses any fresh issuance for it (refuseFresh).
     Everything else is NEW payable work → 426 here, before pricing, bookkeeping, the reserve or any write. */
  const clientHdr = CF.readClientHeaders(req);
  CF.logClientVersion('chargeOnlineOrder', clientHdr); { const rc = require('./catalog/client-retired').retiredClientRefusal(clientHdr); if (rc) return res.status(rc.status).json(rc.body); }   // S2b §6: the admission gate (ON only)
  const ordersFloor = (await clientFloorReader().floorFor('orders')).floor;
  const floorBelow = CF.isBelowFloor(clientHdr, 'orders', ordersFloor);
  if (floorBelow && !(await CF.liveCheckoutProbe(getDatabase(), (req.body || {}).order_id, Date.now())).admit) {
    return CF.updateRequired(res, 'orders', ordersFloor);
  }

  const body = req.body || {};
  // 2a: warm the registry before resolving. A no-op once this instance has read it — the cost is one
  // metadata call per cold start, not one per order.
  await restaurantRegistry().ready();
  const { restaurantId, error: ridError, defaulted: ridDefaulted } = resolveRestaurantId(body.restaurant_id, restaurantRegistry().known());
  if (ridError) return badRequest(res, ridError);
  if (!ridDefaulted) console.log(`chargeOnlineOrder: restaurant_id=${restaurantId}`); const entryMode = require('./entry-mode').applyEntryMode(body, { rid: restaurantId, clientHdr }); if (entryMode.refuse) return res.status(400).json({ error: entryMode.refuse });   // entry-mode r1: «app order» from VERIFIED facts (the manifest), resolved ONCE here (chargeOnlineOrder), before the tip check and the guest gates
  const db = getDatabase(); const dpP = DW.loadPricing(db, restaurantId); if (TIP.refuse(res, body)) return;   // S2: a malformed tip / tip + reward → refused before any read, reserve or write · 1b-1: hoisted above validation (the RTDB alarm sink); S3a: the envío config read starts NOW, in parallel with the first reads
  const pricingTables = await resolvePricingTables(restaurantId);      // 2c: catalog-authoritative; null = fail-closed
  // 2c FAIL-CLOSED GUARD — first statement after the resolver, ahead of pending-order assembly, the
  // availability read, the rate-limit write, the reward reserve, acquireHostedAttempt and
  // createHostedCharge. Placed here NO money moves and NO pending order is stranded; a guard even a
  // little later could reach PixelPay carrying prices from the retired code tables.
  if (!pricingTables) return pricingUnavailable(res);
  // 2a Task 6 — the catalog-authored redemption allowlist. Deliberately BELOW the fail-closed guard:
  // that guard must stay the first statement after the resolver, and an order that cannot be priced is
  // rejected regardless. Resolved ONCE per request so the dedupe fingerprint and the reserve cannot see
  // different eligibility — a divergence there flips prep.ok, changes the fingerprint, and false-409s a
  // legit retry into a DOUBLE ORDER. null ⇒ the in-code allowlist (today's answer); never a throw.
  const redeemEligible = await gateReader().redeemEligibleFor(restaurantId);
  // 🔴 ONE READ PER REQUEST. tokenEnforceEnabled fails safe to GRACE, so a config outage degrades the
  // gate to pre-1C behaviour rather than refusing every order in both restaurants. Read once here and
  // passed down — a flag re-read between gates could answer differently about the same order. Sits
  // AFTER the resolver → fail-closed guard → eligibility chain, which is pinned contiguous elsewhere.
  // T6 ships the READING only; the flip to true is an owner action once the client has shipped and the
  // no-token rate has reached ~0 (server and client must both be live before enforcing).
  const tokenEnforce = await tokenEnforceEnabled(db); if (!fiscalKeyModeOk(restaurantId, keyModeOfTables(pricingTables))) return pricingUnavailable(res);   // S0 fiscal fence: refused before any write or hold

  /* ── 1D D4-grace — RESOLVE THE IDENTITY FORWARD, ONCE, BEFORE PRICING ────────────────────────
     Placed here because everything below prices through itemPricingKey, and the stamp is what that
     reads. 🔴 It cannot change a price: a line is stamped only where the registry's answer EQUALS the
     raw legacy accessor computed from the client's own fields, so the key selected is the key that
     would have been selected anyway. A disagreement stamps nothing and is logged.
     getFirestore is passed as a GETTER so a cold-instance throw is caught inside the guard rather than
     failing the request — the lesson D3 paid for. */
  const grace = await resolveGraceKeys(getFirestore, restaurantId, body.items, { stamp: PRICING_KEY_STAMP, keyMode: keyModeOfTables(pricingTables) });
  reportForwardCoverage(String(body.order_id || ''), restaurantId, grace.coverage, grace.disagreements); { const rl = RL.resolveLines(restaurantId, body, pricingTables); if (!rl.ok) { const rf = RL.resolutionRefusal(rl); return res.status(rf.status).json(rf.body); } if (usesPlatformFactura(restaurantId) && RL.labelGap(body, pricingTables)) return res.status(503).json({ error: 'labels_unavailable', retryable: true }); }   // S1b: every line resolves to a key the tables hold, before any check or price

  const { errors, total, lat, lng, fields } = validateOrderPayload(body, restaurantId, pricingTables); require('./phone/wire').applyWireContract(require('./phone/flag').phoneWireStrictNow(db), body, errors, fields);   // INTL S-core step 3 — the flagged wire contract (OFF = no-op) [charge]
  if (errors.length > 0) return badRequest(res, errors.join('; '));

  /* checkout:begin gate-method */
  // PLAN-guest-checkout-server §2.2 (Codex r1 P2-4): a capp GUEST's non-online body is answered with its typed reason, not the
  // generic online-only 400 below. Only a request stamped orders-app pays the identity check here (the handler's own rules,
  // checkout-guest-gate.js chargeUidOf); forms do no I/O and members get the line below, byte-identical.
  if (fields.payment_method !== 'online' && entryMode.mode === 'app'
    && (await require('./checkout-guest-gate').chargeUidOf(req, { getAuth, getDatabase, attributionUid, mode: entryMode.mode })) === null) {
    return res.status(400).json({ error: 'guest_cash_not_allowed' });
  }
  /* checkout:end gate-method */
  // This endpoint is ONLY for online card payments. cash/card_delivery use createOrder.
  if (fields.payment_method !== 'online') {
    return badRequest(res, 'chargeOnlineOrder is for payment_method "online" only');
  }

  const orderId = String(body.order_id);
  const orderType = body.order_type;

  // NOTE (A1 · #2, R7): the PixelPay config + return-base reads were MOVED DOWN — to just before the
  // reserve/acquire, after the reprice + $0 guard + all non-PixelPay gates. Rationale: a $0 (free) order
  // must return BEFORE ever touching PixelPay config (it never charges), AND a payable order must prove
  // PixelPay is signable AFTER the gates but BEFORE opening any attempt/hold — preserving "never open an
  // attempt we can't sign" while never 500-ing a free order on a config read. See the reserve block below.

  const clientIp = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || 'unknown';
  // (1b-1: `db` is now obtained above, before validation, so the pricing resolver can alarm on RTDB.)

  // Optional verified logged-in attribution (H2) — resolved EARLY here because the redemption path needs the
  // verified uid and both fingerprint sites need the discounted total. Fail-open to guest EXACTLY as before
  // (missing/malformed/expired/tombstoned/guest → null → the charge is UNAFFECTED). Deadline: member-auth.identityDeadline — forms 1.5 s
  // → guest (unchanged); app 8 s → 503 retryable (owner 12-22: latency, never a member's re-sign-in). A client-supplied uid is never trusted.
  let customer_uid = null;
  const idTok = req.get('x-firebase-id-token');
  if (idTok) {
    try {
      customer_uid = await Promise.race([
        (async () => {
          const dec = await getAuth().verifyIdToken(idTok);
          return require('./member-auth').cappEligibleUid(getDatabase(), entryMode.mode, dec);   // S-1: THE eligibility step (S-3: app orders only, the RESOLVED mode)
        })(),
        require('./member-auth').identityDeadline(entryMode.mode),   // 5f 12-22 (owner: no member friction): app 8 s ⇒ 503 retryable, never a guest; forms 1.5 s ⇒ guest, unchanged
      ]);
    } catch (e) { if (require('./member-auth').isTombUnknown(e)) return require('./member-auth').answerTombUnknown(res, 'chargeOnline'); customer_uid = null; }   // any other error → guest; 5f 12-22: an UNKNOWN tombstone read is never a guest — refused retryable before any write, hold or charge
  }
  /* checkout:begin gate-charge */
  // PLAN-guest-checkout-server r4 §2.2/§2.3: the capp-guest gate — refusals (payment → scheduling → email → ticket) returned
  // DIRECTLY, before any write. Forms + members: null with zero I/O. otp-lib loads lazily (guest path only).
  let cappGuest = null;
  try {
    cappGuest = await require('./checkout-guest-gate').chargeGate({ mode: entryMode.mode, uid: customer_uid, body, rid: restaurantId, orderId, db,
      now: Date.now(), OTP: { phoneHash: (d) => require('./otp-lib').phoneHash(d) }, normalizePhone: require('./whatsapp').normalizePhone });
  } catch (e) {
    console.error(`chargeOnlineOrder: capp-guest gate failed for ${orderId}`, e.message);
    return res.status(500).json({ error: 'Database error', detail: 'guest gate unavailable' });
  }
  if (cappGuest && cappGuest.refuse) return res.status(400).json({ error: cappGuest.refuse });
  /* checkout:end gate-charge */

  // ── Rewards Phase B1 (online): PREPARE the redemption BEFORE both fingerprint sites, so the reservation
  // binding AND the PixelPay payment fingerprint carry the discounted total + appended items_text. The RESERVE
  // (the debit) happens later — right before acquireHostedAttempt, after all placeability — so an abandoned
  // acquire releases it. Gated by redemption_enabled + a VERIFIED uid; ALL-OR-NOTHING (any failure → non-payable
  // 409/401, no attempt/URL). No `redeem` → byte-identical online path (effTotal===total, items_text unchanged).
  let redemptionCanonical = null, redemptionPriced = null, redemptionCost = 0, redemptionFreeName = null;
  let redemptionFreeItems = null, redemptionFp = '';   // v2: full free-item set (summary) + canonical-set hash (fingerprint fold-in)
  let redemptionResolved = null;   // 1C T5: the RESOLVED redemption the quote's token was issued over — the gate must bind this exact object (the cash path captures the same thing)
  let effTotal = total;
  /* a1:begin card-paid-text */
  // PLAN-A A8a: the untruncated paid text (the 'a8' candidate's source) and today's legacy paid text, BEFORE any reward append
  const paidTextFullC = sanitizeText(body.items_text, Infinity);
  const legacyPaidTextC = fields.items_text;
  let cardTextVersion = TV.TEXT_LEGACY;   // legacy unless a retained 'a8' reservation selects otherwise (A-1: writeMode is legacy)
  /* a1:end card-paid-text */
  /* 1D add-product B (codex PB-1 r1 P1-3; plan §0d.1) — BOUND REUSE, before any re-preparation: a reward order whose live
     checkout was issued under the render capability resumes from its BOUND snapshot (same charge inputs, same verified
     customer, a live URL by the existing classifier, the hold still this order's) — never re-priced, re-gated or re-checked
     against today's catalog. Read-only; any doubt or error → null → the current path below (fresh issuance and rotation
     always meet current enforcement). Answered exactly as acquire's reuse is (the same hosted-flow reuse branch). */
  if (SDK_MODE) {   // D4 §A2 B2: the bound-reuse probe is never an SDK path (B1 refused redeem); a KNOWN attempt of THIS caller answers and returns, before any gate, reserve or claim; then the pre-write admit (scheduled / the card flag)
    const sdkDeps = require('./payments/sdk/deps').productionDeps(db); const SDKI = require('./payments/sdk/intake'); const sf = SCHED.normalizeScheduledFor(body.scheduled_for);
    const b2 = (await SDKI.replay(sdkDeps, { orderId, attemptId: body.attempt_id, uid: customer_uid, guestPhoneHash: cappGuest && cappGuest.guest ? cappGuest.guest.phone_hash : null }))
      || (await SDKI.admit(sdkDeps, { restaurantId, scheduledFor: Number.isFinite(sf) ? sf : null, uid: customer_uid }));   // S-1: the SAME eligible identity
    if (b2) return res.status(b2.status).json(b2.body);
  }
  // Read-only reuse probe (#3): config is read ONLY when creating a fresh pending order, so a
  // customer reusing a live hosted checkout during a config outage is NOT failed closed. The CAS
  // in acquireHostedAttempt stays authoritative; on a probe-fresh/CAS-reuse race the only cost is
  // one wasted config read.
  // PLAN-3a-order-owner r1 (Codex #172 P1-a): the SAME single read, at the first point the verified uid is known — ownership is
  // decided BEFORE every order-dependent admission (bound reuse, the redemption prepare, the delivery context, classify) and every
  // bookkeeping write (content stamp / prune, rate limits, the audience stamp); acquireHostedAttempt re-applies it to the records it observes
  let probeOrder;
  try {
    probeOrder = (await require('./lib/rtdb-gate').afterGets(db.ref(`orders/${orderId}`), (r) => r.once('value'))).val();
  } catch (e) {
    console.error(`chargeOnlineOrder: order probe failed for ${orderId}`, e.message);
    return res.status(500).json({ error: 'Database error', detail: e.message });
  }
  // Cross-restaurant reuse guard (legacy-normalized): a charge must not attach to an existing
  // order_id owned by a different restaurant. Runs before the CAS/fingerprint in acquireHostedAttempt.
  if (probeOrder && !sameRestaurant(probeOrder.restaurant_id, restaurantId)) {
    console.warn(`chargeOnlineOrder: ${orderId} exists for a different restaurant — conflict`);
    return res.status(409).json(OE.orderExistsBody('conflict', orderId));   // D4-c5 P1: no disclosure of the other restaurant
  }
  if (probeOrder && require('./order-owner').ownerOf(probeOrder, customer_uid) === 'non_owner') return res.status(409).json(OE.orderExistsBody(require('./order-owner').NON_OWNER_REASON, orderId));   // PLAN-3a-order-owner: before every admission, bookkeeping write, reserve and acquire
  // PLAN-3a-order-owner r1b (advisor ruling (b)): a malformed binding tag is decided HERE, on this request's own probe snapshot
  // (read above, before any write), with classify's precedence (pixelpay-hosted-charge.js malformedBindingOf) — so the refusal
  // reads the order ONCE, as before r1, and writes nothing; classify's binding_format_invalid branch below stays the race backstop
  if (require('./pixelpay-hosted-charge').malformedBindingOf(probeOrder, TIP.ofBody(body))) return res.status(409).json(OE.orderExistsBody('binding_format_invalid', orderId));
  if (body.redeem != null && customer_uid && groupCapabilities().render) {
    const boundAcq = await BR.probeBoundReuse(db, { orderId, uid: customer_uid, rid: restaurantId, body, now: Date.now(), probed: { order: probeOrder } });   // r2: the hoisted probe's snapshot (no second read)
    if (boundAcq) { const zr = await DW.deliveryResumeRefusal(db, boundAcq.order, dpP); if (zr) return res.status(zr.httpStatus).json({ error: zr.refusal, ...(zr.httpStatus === 503 ? { retryable: true } : {}), order_id: orderId });   // envío step 2 (F1): a stored app delivery in a zone is not resumed
      const never = () => { throw new Error('bound reuse never gates, releases or retires'); };
      const flow = await resolveBoundReuse({ acq: boundAcq, orderId, totalCents: null, releaseHold: never, retireAttempt: never, runGate: never, log: console });
      return res.status(flow.respond.status).json(flow.respond.body);
    }
  }
  if (body.redeem != null) {
    const prep = await prepareRedemption(db, { redeem: body.redeem, items: body.items, restaurantId,
      itemsText: fields.items_text, totalLempiras: total, customerUid: customer_uid, tables: pricingTables, eligible: redeemEligible });   // 1b-1b + 2a eligibility
    if (!prep.ok) {
      // 1D add-product B (codex PB-1 r1 P1-3): a failed preparation whose reward is a bare launcher (or unclassifiable by the
      // gate snapshot) answers choice_required / menu_updating rather than its own error — render capability only.
      // render capability FIRST (codex PB-1 r2 P2-a): with it off this branch reads nothing and returns the preparation's error
      if (groupCapabilities().render) {
        const pr = GI.prepFailureRefusal(await GI.groupIssues({ caps: groupCapabilities(), gates: await gateReader().intakeGatesFor(restaurantId),
          items: body.items, restaurantId, keyMode: keyModeOfTables(pricingTables), rewardKeys: GI.rewardKeysOf(body.redeem), rewardNamespace: GI.rewardNamespaceIn(restaurantId, pricingTables) }));
        if (pr) { if (pr.retryAfter) res.set('Retry-After', String(pr.retryAfter)); return res.status(pr.status).json({ ...pr.body, order_id: orderId }); }
      }
      return res.status(prep.status).json({ ...prep.body, order_id: orderId });   // non-payable, nothing written, NO reserve yet
    }
    redemptionCanonical = prep.canonical;
    redemptionPriced = prep.priced;
    redemptionCost = prep.redemption.cost;
    redemptionFreeName = prep.freeName || null;
    redemptionFreeItems = prep.freeItems || null;
    redemptionFp = prep.redemptionFp || '';
    redemptionResolved = prep.redemption || null;   // 1C T5 — same computeRedemption output the issuer fingerprinted
    effTotal = prep.priced.total_lempiras;
    fields.items_text = prep.itemsText;   // free-item display line → flows into BOTH fingerprints + the pending order
  }
  // Effective (discounted) breakdown used by both fingerprint sites, the pending record, and the charge amount.
  const dq0 = await DW.chargeContext(db, orderId, await DW.deliveryFor(db, { rid: restaurantId, mode: orderType, pin: DW.orderPin(body), customerUid: customer_uid, getIdentity: getRestaurantIdentity, pricingP: dpP, tip: body.tip_cents, app: DW.isApp(body) }), body, Date.now(), dpP); if (dq0 && dq0.refusal) return res.status(dq0.httpStatus).json({ error: dq0.refusal, ...(dq0.httpStatus === 503 ? { retryable: true } : {}), order_id: orderId }); const OFW = require('./marketing/offer-wire'), OFP = require('./marketing/offer-price'); const dq = await OFW.withOffer({ db, rid: restaurantId, items: body.items, tables: pricingTables, baseTotalL: total, dq: dq0, reward: redemptionPriced, app: DW.isApp(body), orderId, nowMs: Date.now(), placement: true, placementAud: OFW.placementAudOf(body.quote_token, quoteKey(), Date.now()), placingUid: customer_uid }); if (dq && dq.refusal) return res.status(dq.httpStatus).json({ error: dq.refusal, order_id: orderId });   /* v1: a stored envío waiver is never resumed (offer-wire) */ const effBreakdown = DW.withDelivery(dq, redemptionPriced
    ? { total_cents: redemptionPriced.total_cents, subtotal_cents: redemptionPriced.subtotal_cents, tax_cents: redemptionPriced.tax_cents,
        ...(redemptionPriced.desc_rebaja_cents ? { desc_rebaja_cents: redemptionPriced.desc_rebaja_cents } : {}) }  // A-F: factura comp rebaja (x_pizza only)
    : OFP.foodBreakdown(total, restaurantId, OFW.offerOf(dq))); if (!redemptionPriced && OFW.offerOf(dq)) effTotal = OFP.foodLempiras(total, OFW.offerOf(dq));   // marketing: no offer ⇒ exactly orderBreakdownCents(total, restaurantId)

  // Reward-card display fields — stamped on the pending order (materialize copies them onto order_tracking at confirm/release).
  const onlineRewardStamp = buildRewardStamp(body.items, restaurantId, effBreakdown.subtotal_cents, redemptionCanonical, redemptionFreeName, redemptionFreeItems, pricingTables); if (OFP.discountOf(OFW.offerOf(dq)) > 0 && Array.isArray(onlineRewardStamp.summary_lines)) onlineRewardStamp.summary_lines.push({ name: 'Descuento', qty: 1, cents: -OFW.offerOf(dq).discount_cents });

  // ── A1 (#2, R7): a $0 order is NOT chargeable online. The forms route a fully-comped ($0) order to
  // createOrder (the free path); this is the DEFENSIVE server guard for a stale/direct $0 request. Return a
  // typed non-payable response HERE — after the reprice, but BEFORE any config read, availability read,
  // rate-limit write, reserve, or acquire — so a $0 request opens no attempt and holds no reward, and the
  // client re-routes to the free path. (Sub-min online is a forms-side concern — cash-only routing — and is
  // unreachable server-side given min-order + redemption economics, so no server threshold is invented.)
  if (effBreakdown.total_cents === 0) {
    return res.status(409).json({ error: 'not_payable_online', reason: 'free_order', detail: 'El pedido es gratis; confirmá sin pago', order_id: orderId });
  }

  // ── Item availability gate (KDS 2b · KDS_2B_PLAN.md §6/§7/§8, R4). AUTHORITATIVE placement (Slice-4 fix,
  // closes the classify↔acquire TOCTOU):
  //   1. Capture `nowTs` ONCE and feed the SAME value to BOTH classifyHostedAttempt (here) and
  //      acquireHostedAttempt (below), so their freshness/expiry math can't drift between the two calls.
  //   2. A READ-ONLY classify runs FIRST — but ONLY to skip the availability read for a MONOTONIC-terminal
  //      order (already_paid / conflict / closed): those can never become a fresh-URL path within a request,
  //      so we never re-reject a paid/closed order and never regress the "Already paid" success path.
  //   3. For EVERYTHING ELSE — a predicted fresh attempt, an in_progress or a reuse (both of which can drift
  //      to a rotate over the multi-await gap before the CAS), or a classify read error — we read
  //      availability ONCE and thread `cartBlocked` INTO acquireHostedAttempt. The block is then enforced at
  //      the AUTHORITATIVE fresh-issuance point INSIDE the CAS state machine (create/install/recover/rotate),
  //      NOT on classify's unreliable prediction. A genuine reuse of a still-live URL returns from acquire
  //      BEFORE the cartBlocked check, so it still proceeds (plan §7 accepted post-issue race).
  //   4. The read happens BEFORE any orders/{id}, payment_attempts/{id}, OR rate_limits write (before the
  //      rate-limit increment below and before acquireHostedAttempt), so a blocked (86'd) attempt writes
  //      NOTHING and cannot burn the phone/IP quota.
  //   5. FAIL-OPEN throughout: classify throw ⇒ read availability anyway (the CAS stays authoritative);
  //      checkItemAvailability is itself fail-open (read error ⇒ blocked:[] ⇒ acquire proceeds). A DB hiccup
  //      can never block a sale. materialize/scheduled-release do NOT re-check.
  // The fingerprint/slot here are recomputed read-only (pure, from the same inputs as the authoritative
  // computation below) purely to classify already_paid/conflict — the CAS remains the source of truth.
  const nowTs = Date.now();
  let cartBlocked = [];
  /* 1D D4-b §A.6 (codex r2 N1; advisor B1-c): the format of the order record this request binds to is ALWAYS taken from
     an order SNAPSHOT, never defaulted. classify's snapshot decides it when classify succeeds; when classify THROWS it is
     `null` (unknown) until the authoritative order probe below decides it. */
  let orderBindingFormat = null;
  let classifyFailed = false;
  let controlArmed = null;   // D4-c4 §0.2: the race guard's refusal kind ('paused' | 'unavailable'), armed by the pre-gate below
  let menuArmed = false;     // 1D add-product A §0b.1: a non-fresh request carrying a key the gate snapshot does not know
  let clsForMenu = null;     // 1D add-product A: the preliminary classification, for the menu pre-gate below (null = failed)
  let choiceArmed = false;   // 1D add-product B: a non-fresh request carrying a bare launcher (line or reward) — no fresh URL
  /* extras:begin card-arm */
  let extrasArmed = null;    // per-product extras: the acquire guard's reason ('extra_not_allowed' | 'eligibility_unavailable') or null
  let extrasArmedDenied = [];   // ...and THIS request's denied pairs, so a race-mapped refusal still names them (codex r1 P2-5)
  /* extras:end card-arm */
  let canonicalFpG = null;   // the canonical recompute for the classify + probe checks — a request-local memoizer (the reserve/acquire
                             // site has its own request-local memoizer, canonicalChargeFp, over the same inputs)
  {
    const schedForRawG = SCHED.normalizeScheduledFor(body.scheduled_for);
    const isScheduledG = Number.isFinite(schedForRawG);
    const totalCentsG = effBreakdown.total_cents;   // discounted when redeemed → the read-only classify fingerprint matches the authoritative one
    const fingerprintG = orderFingerprint(orderId, totalCentsG, fields.items_text, [isScheduledG ? SCHED.fingerprintExtra({ scheduled_for: schedForRawG, order_type: orderType }) : '', redemptionFp ? `rf:${redemptionFp}` : '', TIP.extraOf(body)].filter(Boolean).join('|'));   // v2: bind the redeemed SET into payment_fingerprint (design-gate #2)
    let clsG;
    // 1D D4-b: a LAZY, request-local memoized thunk — evaluated only for a canonical-tagged order.
    canonicalFpG = CB.once(() => CB.canonicalOrderFingerprint({ orderId, totalCents: totalCentsG,
      items: body.items, redemption: redemptionResolved, rid: restaurantId, context: contextOfTables(pricingTables), keyMode: keyModeOfTables(pricingTables),
      schedExtra: [isScheduledG ? SCHED.fingerprintExtra({ scheduled_for: schedForRawG, order_type: orderType }) : '', TIP.extraOf(body)].filter(Boolean).join('|') }));
    const ctlP = OC.orderControlFor(db, restaurantId);   // D4-c4: read alongside the classify below; decided at the pre-gate
    try {
      /* a1:begin card-classify-a8 */
      const a8FpG = () => orderFingerprint(orderId, totalCentsG, `${paidTextFullC}${fields.items_text.slice(legacyPaidTextC.length)}`, [isScheduledG ? SCHED.fingerprintExtra({ scheduled_for: schedForRawG, order_type: orderType }) : '', redemptionFp ? `rf:${redemptionFp}` : '', TIP.extraOf(body)].filter(Boolean).join('|'));
      /* a1:end card-classify-a8 */
      clsG = await classifyHostedAttempt(db, orderId, fingerprintG, nowTs, canonicalFpG, a8FpG, TIP.ofBody(body));
      clsForMenu = clsG;   // 1D add-product A
      orderBindingFormat = (clsG && clsG.bindingFormat === CB.FORMAT_CANONICAL) ? CB.FORMAT_CANONICAL : CB.FORMAT_LEGACY;   // classify's snapshot
    } catch (e) {
      console.error(`chargeOnlineOrder: availability classify failed for ${orderId} (failing open, reading availability + deferring to the CAS)`, e && e.message);
      clsG = null;   // unknown → treat as non-terminal → read availability; acquireHostedAttempt stays authoritative
      classifyFailed = true;   // B1-c(1): the order probe below decides the binding format
    }
    /* B1-c(2): on the NORMAL path a refusal decided by classify's snapshot is returned HERE — before the dedup stamp and
       the rate-limit writes, and before any reserve — so it writes NOTHING (the 86 placement precedent):
         · a malformed binding tag (codex r3 S1) → 409 binding_format_invalid;
         · a canonical order whose canonical fingerprint cannot be computed → 409 cart_unverifiable. */
    if (clsG && clsG.outcome === 'conflict' && clsG.reason === 'binding_format_invalid') {
      return res.status(409).json(OE.orderExistsBody('binding_format_invalid', orderId));
    }
    if (orderBindingFormat === CB.FORMAT_CANONICAL) {
      const c = canonicalFpG();
      if (!c || !c.ok) return res.status(409).json({ error: 'redemption_reserve_failed', reason: 'cart_unverifiable', order_id: orderId });
    }
    // P-SELFUPDATE §5 (1) — a below-floor request proceeds ONLY as a classified genuine reuse of a live checkout. A
    // classify failure, or any other outcome, is NEW (or unprovable) work → 426, still before any write.
    if (floorBelow && !(clsG && clsG.outcome === 'reuse')) return CF.updateRequired(res, 'orders', ordersFloor);
    /* D4-c4 §3/§0.2 — the PAUSE PRE-GATE: after the client-floor / classify step, BEFORE the availability read, the
       bookkeeping writes, the probe refusals and the reward reserve — a refusal here reserved and released NOTHING. A fresh
       classification is refused with this request's decision (PAUSED 423 / UNKNOWN 503); a failed classifier → 503 (a
       retry re-classifies); anything else (reuse, in_progress, …) is honoured and ARMS the race guard with the decision. */
    {
      const g = OCS.chargePreGate(await ctlP, clsG);
      if (g.refuse) {
        console.warn(`chargeOnlineOrder: ${orderId} — ${OCS.REFUSALS[g.refuse].status} (order control pre-gate: ${g.refuse}; classify ${clsG ? (clsG.outcome || 'fresh') : 'failed'})`);
        return OC.respond(res, g.refuse);
      }
      controlArmed = g.arm;
    }
    // Skip the read ONLY for a MONOTONIC-terminal order — one that provably can't drift into a fresh-URL
    // path within this request. in_progress / reuse are DELIBERATELY excluded (they can rotate → fresh),
    // so we read + let the CAS decide. acquire returns in_progress/reuse before the cartBlocked check.
    const MONOTONIC_TERMINAL = ['already_paid', 'conflict', 'closed'];
    const bypassGate = clsG && MONOTONIC_TERMINAL.includes(clsG.outcome);
    if (!bypassGate) {
      const availGate = await checkItemAvailability(db, body.items, restaurantId, keyModeOfTables(pricingTables));
      cartBlocked = availGate.blocked;
    }
  }

  // 18" NY pizzas are WEEKEND-ONLY (Fri/Sat/Sun) — reject BEFORE opening the payment attempt AND before
  // checkRateLimit: an availability rejection must not burn a rate-limit token. Schedule-aware; x_pizza-scoped.
  {
    const fMs = Number.isFinite(SCHED.normalizeScheduledFor(body.scheduled_for)) ? SCHED.normalizeScheduledFor(body.scheduled_for) : Date.now();
    // 2a: the weekend-only set comes from the CATALOG (weekend_only_cats × the dishes in them), so a
    // portal edit takes effect. Falls back to the static set on any failure — never an open gate.
    // 1D add-product A §0b.1: the known-key membership from the SAME snapshot, enforced like c4's race guard — a
    // FRESH checkout (or a failed classifier) is refused here, before reserving; anything else (reuse, in_progress,
    // paid, closed) is honoured and ARMS the guard in acquireHostedAttempt against a drift to a fresh issuance.
    const intakeGates = await gateReader().intakeGatesFor(restaurantId);
    const unknownKeys = absentFromMenu(body.items, restaurantId, intakeGates.known, keyModeOfTables(pricingTables));
    if (unknownKeys.length) {
      const mg = OCS.chargePreGate('menu_updating', clsForMenu);
      if (mg.refuse) {
        console.warn(`chargeOnlineOrder: ${orderId} — 503 menu_updating (keys the gate snapshot does not know: ${unknownKeys.join(', ')})`);
        res.set('Retry-After', '2');
        return res.status(503).json({ ...MENU_UPDATING });
      }
      menuArmed = true;
    }
    // 1D add-product B (rev 6): the group rules (render capability only), decided like the guard above — a FRESH issuance
    // is refused here; a verified reuse keeps its BOUND snapshot and only arms the guard in acquireHostedAttempt (so a
    // reuse → fresh rotation is refused there); parent-86'd choices join cartBlocked (acquire enforces it the same way).
    {
      const gd = GI.chargeDecision(await GI.groupIssues({ caps: groupCapabilities(), gates: intakeGates, items: body.items, restaurantId, keyMode: keyModeOfTables(pricingTables),
        rewardKeys: (redemptionFreeItems || []).map((fi) => fi.item_id), rewardNamespace: GI.rewardNamespaceIn(restaurantId, pricingTables),
        readAvailability: async () => (await db.ref(`restaurants/${restaurantId}/item_availability`).once('value')).val() }), clsForMenu);
      if (gd.respond) { if (gd.respond.retryAfter) res.set('Retry-After', String(gd.respond.retryAfter)); return res.status(gd.respond.status).json({ ...gd.respond.body, order_id: orderId }); }
      if (gd.armMenu) menuArmed = true;
      if (gd.armChoice) choiceArmed = true;
      for (const b of gd.block) if (!cartBlocked.includes(b)) cartBlocked.push(b);
    }
    /* extras:begin card */
    {   // per-product extras (§5): refused here when the classification says FRESH (or cannot say); a reuse only arms the guard
      const xr = await extrasCheckFor(restaurantId, pricingTables, body.items, body);
      EI.logShadow('chargeOnlineOrder', restaurantId, xr, EI.ordersClientGen(clientHdr));
      if (EI.refuses(xr)) {
        if (!clsForMenu || clsForMenu.willIssueFreshUrl || xr.outcome === 'malformed') { if (xr.outcome === 'unavailable') res.set('Retry-After', '2'); return res.status(EI.refusalStatus(xr)).json({ ...EI.refusalBody(xr), order_id: orderId }); }   // malformed: refused even on reuse
        extrasArmed = EI.guardReason(xr); extrasArmedDenied = xr.denied;
      }
    }
    /* extras:end card */
    const weekendKeys = intakeGates.weekend;
    const weekendBad = weekendRefusal(body.items, restaurantId, fMs, weekendKeys, pricingTables, RL.redeemedKeys(body, restaurantId));   // B12b: the cart AND the redeemed dish · B5: the policy is this request's gate read, else the tables that priced it; unknown on a weekday ⇒ refused
    // Codex #874: judged like the gates above. Only a NEW admission (a FRESH issuance, or a classifier that cannot say) is refused here, before any
    // hold. An existing attempt (reuse, in_progress, paid, closed) resolves through its normal path and ARMS the menu guard in acquireHostedAttempt,
    // so a drift to a fresh issuance inside this request is refused there (503, retryable) and the retry is judged here as the new admission it is.
    const weekendGate = OCS.chargePreGate(weekendBad.refused || weekendBad.violation ? 'weekend' : null, clsForMenu);
    if (weekendGate.arm) menuArmed = true;
    if ((weekendGate.refuse || weekendGate.arm) && ((weekendGate.refuse && weekendBad.refused) || require('./pixelpay-hosted-charge').admissionStanding(clsForMenu) === 'unknown')) { console.warn(`${weekendGate.refuse && weekendBad.refused ? 'weekend_policy_unknown' : 'weekend_classify_unknown'}: ${orderId} — 503 menu_updating`); res.set('Retry-After', '2'); return res.status(503).json({ ...MENU_UPDATING }); }   // Codex #889 + #890 (rule 17): the decline below needs a POSITIVELY new admission (no order · no attempt referenced · a 'created' attempt past its known expiry and grace). A classification that failed, is malformed, or rests on a missing attempt record or an unrecognised state is UNKNOWN — the retryable 503, never the decline (the checkout may be live or paid)
    if (weekendGate.refuse && weekendBad.violation) {
      return res.status(400).json({ ok: false, error: 'weekend_only', item: weekendBad.violation,
        message: weekendBad.message });
    }
  }

  // Rate limit (same buckets as createOrder). A genuine retry of an in-flight
  // submit re-enters acquireHostedAttempt and reuses the live checkout, so this throttles
  // distinct submit bursts, not 3DS polling.
  // SLICE-4 (Codex fix #2): checkRateLimit is the ONLY DB write between the availability read and the
  // authoritative acquireHostedAttempt below. A blocked (86'd) cart is decided by acquire and can ONLY
  // resolve to item_unavailable / reuse / in_progress / terminal — NONE mint a fresh attempt — so it must
  // NOT burn rate-limit quota. Run checkRateLimit ONLY on the unblocked path (cartBlocked === []), where a
  // fresh write may proceed and must be throttled. So a state-drift-blocked fresh attempt writes NOTHING —
  // no order, no payment_attempt, AND no rate_limits.
  if (SDK_MODE) { const sa = await require('./payments/sdk/stored-admission').storedAdmission(db, orderId, (o) => DW.deliveryResumeRefusal(db, o, dpP)); if (sa.refusal) return res.status(sa.refusal.status).json(sa.refusal.body); }   // D4 asm7 gate P2: an SDK reuse's STORED delivery facts (Envío's guard; dq exists, so the pre-bookkeeping check below skips it) BEFORE any stamp / prune / rate write; B4 re-checks (the race backstop)
  { const lr = await DW.preBookkeepingRefusal(db, orderId, dq, dpP); if (lr) return res.status(lr.httpStatus).json({ error: lr.refusal, ...(lr.httpStatus === 503 ? { retryable: true } : {}), order_id: orderId }); } if (cartBlocked.length === 0) {   // envío limit r5 §2.4: a resume refusal BEFORE any stamp / prune / rate / reserve / acquire write
    // Layer 2 — content-aware phone rate limit (same as createOrder): a same-phone same-content re-tap within
    // the window does NOT consume a phone token. Best-effort + FAIL-SAFE. ip still counts every submit.
    let phoneRetap = false;
    try {
      const _sf = SCHED.normalizeScheduledFor(body.scheduled_for);
      const ck = orderContentKey({ phone: fields.customer_phone, itemsText: fields.items_text, orderType, scheduledFor: Number.isFinite(_sf) ? _sf : null });
      if (fields.customer_phone && ck) {
        const cbase = db.ref(`recent_order_content/${rateLimitKey(fields.customer_phone)}`);
        const rec = (await cbase.child(ck).once('value')).val();
        phoneRetap = isContentRetap(rec, Date.now(), CONTENT_DEDUP_WINDOW_MS);
        // F3 (Task 1): stamp carries {order_id, payment_method} for the materialize-side guard. Additive.
        await cbase.child(ck).set({ at: Date.now(), order_id: orderId, payment_method: fields.payment_method });
        const all = (await cbase.once('value')).val() || {};
        const cutoff = Date.now() - CONTENT_DEDUP_WINDOW_MS, dead = {};
        for (const [k, v] of Object.entries(all)) if (!v || !Number.isFinite(v.at) || v.at < cutoff) dead[k] = null;
        if (Object.keys(dead).length) await cbase.update(dead);
      }
    } catch (_) { phoneRetap = false; }
    for (const [bucket, key, cfg] of [
      ['ip', clientIp, RATE_LIMIT_BUCKETS.ip],
      ['phone', fields.customer_phone, RATE_LIMIT_BUCKETS.phone]
    ]) {
      if (bucket === 'phone' && phoneRetap) continue;   // Layer 2: same-cart re-tap → don't burn a phone token
      const { allowed, retryAfterSec } = await checkRateLimit(db, bucket, key, cfg);
      if (!allowed) {
        res.set('Retry-After', String(retryAfterSec));
        return res.status(429).json({ error: 'Too Many Requests', detail: `Rate limit exceeded; retry in ${retryAfterSec}s` });
      }
    }
  }

  // Scheduled Orders (§B): an online order may be scheduled. Validate the slot SERVER-SIDE (open hours,
  // lead/horizon, granularity, UTC−6) BEFORE opening a payment attempt — fail-closed on a config outage.
  // Normalize absence BEFORE Number() — guards the Number(null)===0 trap (see SCHED.normalizeScheduledFor):
  // the forms send `scheduled_for: null` for a normal ASAP order → NaN → not finite → the ASAP path.
  const scheduledForRaw = SCHED.normalizeScheduledFor(body.scheduled_for);
  const isScheduled = Number.isFinite(scheduledForRaw);
  let scheduledReleaseAt = null;
  // Read hours for BOTH paths: validate the slot (scheduled) OR fail-close an ASAP order while CLOSED
  // (the client moved scheduling to Checkout and no longer blocks Paso 1). Fail-closed on a config outage.
  let schedIdentity;
  try {
    schedIdentity = await getRestaurantIdentity(db, restaurantId);
  } catch (e) {
    res.set('Retry-After', '2');
    return res.status(e.statusCode || 503).json({ error: 'Service temporarily unavailable', detail: 'restaurant config unavailable', retryable: true });
  }
  if (isScheduled) {
    const v = SCHED.validateScheduledFor(schedIdentity.hours, scheduledForRaw, Date.now(), orderType);
    if (!v.valid) return badRequest(res, `Invalid scheduled time (${v.reason})`);
    scheduledReleaseAt = SCHED.releaseAtFor(scheduledForRaw, orderType);
  } else if (SCHED.asapWhileClosed(schedIdentity.hours, scheduledForRaw, Date.now())) {
    return badRequest(res, 'Cerrado — programá tu pedido');
  }

  const { total_cents, subtotal_cents, tax_cents } = effBreakdown;   // discounted when redeemed (Task 4); else today's breakdown
  // Bind the slot into the fingerprint (R2-#3): a reused cart can't be charged against a different slot. When
  // redeemed, total_cents (discounted) + items_text (free line appended) make this fingerprint carry the reward
  // — the SAME fingerprint the reservation binds to (below), so hold ↔ order ↔ charge are one identity.
  const fingerprint = orderFingerprint(orderId, total_cents, fields.items_text, [isScheduled ? SCHED.fingerprintExtra({ scheduled_for: scheduledForRaw, order_type: orderType }) : '', redemptionFp ? `rf:${redemptionFp}` : '', TIP.extraOf(body)].filter(Boolean).join('|'));   // v2: + redeemed-SET hash (design-gate #2)
  /* a1:begin card-a8-candidate */
  const a8TextC = `${paidTextFullC}${fields.items_text.slice(legacyPaidTextC.length)}`;   // the same reward append over the untruncated paid text
  const a8FingerprintC = orderFingerprint(orderId, total_cents, a8TextC, [isScheduled ? SCHED.fingerprintExtra({ scheduled_for: scheduledForRaw, order_type: orderType }) : '', redemptionFp ? `rf:${redemptionFp}` : '', TIP.extraOf(body)].filter(Boolean).join('|'));
  /* a1:end card-a8-candidate */
  // 1D D4-b §B.3: the CANONICAL counterpart of `fingerprint` — same inputs, items_text → the canonical digest. A lazy,
  // memoized thunk: only a canonical-tagged order or reservation record ever evaluates it.
  const canonicalChargeFp = CB.once(() => CB.canonicalOrderFingerprint({ orderId, totalCents: total_cents, items: body.items,
    redemption: redemptionResolved, rid: restaurantId, context: contextOfTables(pricingTables), keyMode: keyModeOfTables(pricingTables),
    schedExtra: [isScheduled ? SCHED.fingerprintExtra({ scheduled_for: scheduledForRaw, order_type: orderType }) : '', TIP.extraOf(body)].filter(Boolean).join('|') }));

  // Factura inputs (FACTURA_PLAN §2) — structured priced items for the factura trigger.
  // factura_status starts 'not_due': a pending_payment order is NOT yet a Sale, so it's
  // never reconciled; the trigger only acts once it materializes (status:new + confirmed).
  // 1b-2 / 2a — the NON-redeem X. Pizza factura prices from the GUARDED catalog tables (the SAME
  // pricingTables the order total and the redemption cluster already use — no code-table read here),
  // so one order's charged total and its SAR document can never come from two different sources.
  // PIN B: resolvePriceTables asserts the tables are tagged for THIS restaurant. Fail-safe, no drop —
  // pricingTables is always a valid catalog-sourced tagged object here: post-2c the createOrder null-guard
  // rejects (pricing_unavailable) on ANY catalog failure BEFORE this line, so the fiscal path never sees
  // null and never code-prices; this seam must never throw on catalog trouble.
  const { menu: facturaMenu, extraPrices: facturaExtras } = resolvePriceTables(restaurantId, pricingTables);
  /* serial3:begin factura-card-head */
  const facturaPricedBody = redemptionPriced
  /* serial3:end factura-card-head */
    ? { items: (usesPlatformFactura(restaurantId) ? redemptionPriced.items : null),
        factura_items: (usesPlatformFactura(restaurantId) ? redemptionPriced.factura_items : null), error: null }   // items = paid-only (order.items/earn); factura_items = paid + comped (SAR doc)
    : (usesPlatformFactura(restaurantId)
      ? pricedLineItems(body.items, facturaMenu, facturaExtras, require('./menu-pricing').labelsOfTables(pricingTables), menuOrderVersionOf(pricingTables))
      : { items: null, error: null });  // non-platform (la_musa) → no factura line items
  /* serial3:begin factura-card-order */
  // §3 FISCAL: the factura's lines in the MENU order of the version that priced this order (byte-identical to before §3,
  // whatever the body's line order) — catalog/menu-order.js; unavailable → body order, logged with this order_id
  const facturaPriced = await MO.facturaInMenuOrder({ source: menuOrderSource(), restaurantId, versionId: menuOrderVersionOf(pricingTables),
    orderId, bodyItems: body.items, priced: facturaPricedBody });
  /* serial3:end factura-card-order */

  // (customer_uid was resolved EARLY, above — the redemption prepare + both fingerprint sites need it.)

  // The HIDDEN pending order. Mirrors createOrder's orderRecord (so Stage-4
  // confirm can materialize tasks/tracking from it) but status=pending_payment,
  // payment_status=pending, and NO tasks/tracking/WhatsApp yet.
  const now = ServerValue.TIMESTAMP;
  const pendingOrderRecord = {
    order_id: orderId,
    customer_name: fields.customer_name,
    customer_phone: fields.customer_phone,
    items_text: fields.items_text,            // includes the La Musa free-item display line when redeemed
    total: DW.totalLempiras(dq, effTotal),    // discounted total (== total when no redeem); + net envío when active (S3a)
    total_cents, subtotal_cents, tax_cents,   // discounted breakdown when redeemed; else x_pizza ISV 15% incl. / la_musa no split
    ...(effBreakdown.desc_rebaja_cents ? { desc_rebaja_cents: effBreakdown.desc_rebaja_cents } : {}), ...DW.orderFields(effBreakdown), ...(OFW.offerOf(dq) ? { offer: OFP.frozenOf(OFW.offerOf(dq)) } : {}),   // A-F: factura comp rebaja (x_pizza only)
    ...onlineRewardStamp,   // reward-card earn_preview + summary_lines (materialize copies to order_tracking at confirm/release)
    ...(redemptionCanonical ? { redemption: redemptionCanonical } : {}),   // bind the reward to the order (reserved until confirm consumes/holds)
    // 1D add-product B (codex PB-1 r1 P1-3): the CHARGE-INPUT fingerprint this reward order is bound to (render capability only)
    ...(redemptionCanonical && groupCapabilities().render && CI.chargeInputsFingerprint(body) ? { charge_inputs_fp: CI.chargeInputsFingerprint(body) } : {}),
    notes: fields.notes,
    payment_method: 'online',
    payment_status: 'pending',
    order_type: orderType,
    status: 'pending_payment',
    created_at: now,
    // --- factura (SAR) fields ---
    restaurant_id: restaurantId,
    factura_status: 'not_due',
    cash_tendered_cents: 0, menu_version_id: menuOrderVersionOf(pricingTables),   // online: no cash, CAMBIO 0; S1d: the pricing version (additive)
    ...(facturaPriced.items ? { items: facturaPriced.items } : {}),
    ...(facturaPriced.factura_items ? { factura_items: facturaPriced.factura_items } : {}),   // A-F: paid + comped SAR line set (redeemed x_pizza only; build-record reads factura_items || items)
    ...(fields.razon_social ? { razon_social: fields.razon_social } : {}),
    ...(fields.rtn_cliente ? { rtn_cliente: fields.rtn_cliente } : {}),
    ...(customer_uid ? { customer_uid } : {}),   // H2: verified logged-in attribution (guest → absent)
    // P3: the ONLY place the online path has body.items — plumb the normalized reorder recipe onto the
    // pending order so materialize.js can copy it into user_orders/{uid}.items at CONFIRM (never pending).
    ...(customer_uid ? { reorder_items: normalizeReorderItems(body.items, restaurantId, pricingTables) } : {})   // 2a: allowlist = the CATALOG menu
  };
  /* sd:begin reorder-price-snapshot */
  // S-D (PLAN §S-D): the reorder price snapshot beside reorder_items — the committed prices of THIS charge (pricingTables), aligned
  // 1:1 with the recipe; materialize / claim copy it verbatim into user_orders.price_snapshot (never re-priced).
  if (customer_uid) {
    const reorderPriceSnapshot = require('./reorder-normalize').reorderPriceSnapshot(body.items, restaurantId, pricingTables);
    if (reorderPriceSnapshot) pendingOrderRecord.reorder_price_snapshot = reorderPriceSnapshot;
  }
  /* sd:end reorder-price-snapshot */
  /* sb:begin online-dish-qty */
  // S-B (ruling F1): the order's canonical dish snapshot — every order, guests included — through the ONE resolver (this charge's tables); absent when unusable
  { const dishQty = require('./ratings/dish-qty').dishQtyOf(body.items, restaurantId, contextOfTables(pricingTables), require('./menu-pricing').keyModeOfTables(pricingTables)); if (dishQty) pendingOrderRecord.dish_qty = dishQty; }
  /* sb:end online-dish-qty */
  /* serial3:begin card-content-keys */
  // §3 r3 (codex r3 P1): the order's content keys, computed HERE where the pricing version's catalog snapshot is warm, and
  // persisted on the pending order — the confirm-side duplicate guard (other instances, cold cache) reads them, never menu names.
  const rewardSuffix = redemptionCanonical ? rewardSuffixOf(redemptionFreeItems, fields.items_text) : null;   // r5: the reward lines by PROVENANCE
  if (rewardSuffix) pendingOrderRecord.reward_text_appended = rewardSuffix;
  Object.assign(pendingOrderRecord, contentKeysRecord({ phone: fields.customer_phone, itemsText: fields.items_text, orderType, scheduledFor: isScheduled ? scheduledForRaw : null },
    { menuNames: menuNamesOf(restaurantId, pricingTables), orderId, suffix: rewardSuffix }));
  /* serial3:end card-content-keys */
  if (orderType === 'delivery') {
    pendingOrderRecord.lat = lat;
    pendingOrderRecord.lng = lng;
    pendingOrderRecord.address_detected = fields.address_detected;
    pendingOrderRecord.address_details = fields.address_details; if (fields.address_area) pendingOrderRecord.address_area = fields.address_area;   // colonia: only when kept
    pendingOrderRecord.maps_link = `https://www.google.com/maps?q=${lat},${lng}`;
  } else {
    pendingOrderRecord.pickup_time = fields.pickup_time;
  }
  // Scheduled Orders: carry the slot on the pending record. Confirm HOLDS it (status:scheduled, no
  // materialize); the sweep releases it at release_at. Stays factura not_due + no tracking until release.
  if (isScheduled) {
    pendingOrderRecord.scheduled_for = scheduledForRaw;
    pendingOrderRecord.release_at = scheduledReleaseAt;
  }

  /* checkout:begin gate-verified */
  if (cappGuest && cappGuest.guest) pendingOrderRecord.guest_verified = { phone: cappGuest.guest.phone, phone_hash: cappGuest.guest.phone_hash };   // §2.3: in the SAME CAS write, capp guests only
  /* checkout:end gate-verified */
  await require('./marketing/audience-place').stampCard(db, pendingOrderRecord, orderId, dq, Date.now());   // offer-audience: the deadline index FIRST, then the signed codes on the record
  // (probeOrder — the read-only order probe — is read ABOVE, where ownership is decided: PLAN-3a-order-owner r1, Codex #172 P1-a)
  /* 1D D4-b B1-c(1)/(3) — the DEGRADED path: classify threw, so THIS snapshot decides the order's binding format. A legacy
     (or absent) order continues exactly as today's fail-open. A malformed tag refuses. A canonical order is checked here,
     before any reserve: an uncomputable canonical fingerprint refuses (the earlier bookkeeping writes already happened —
     today's behaviour for any post-probe refusal — but never a reservation, wallet or order write). */
  if (classifyFailed) {
    const f = CB.formatOf(probeOrder, 'fp_format');
    if (!f.ok || !TV.textVersionOf(probeOrder, TV.ORDER_FIELD).ok) return res.status(409).json(OE.orderExistsBody('binding_format_invalid', orderId));   // PLAN-A A8a: + a malformed text-version marker
    orderBindingFormat = f.format;
    if (orderBindingFormat === CB.FORMAT_CANONICAL) {
      const c = canonicalFpG();
      if (!c || !c.ok) return res.status(409).json({ error: 'redemption_reserve_failed', reason: 'cart_unverifiable', order_id: orderId });
    }
  }
  let s3bIdentity = null; if (!probeOrder) {   // S3b: the identity a fresh order reads also selects its return site
    // Fresh pending-order creation → gate + zone + immutable charge-time snapshot BEFORE persistence.
    let id;
    try {
      id = await getRestaurantIdentity(db, restaurantId); s3bIdentity = id;
    } catch (e) {
      console.error(`chargeOnlineOrder: config unavailable for ${orderId}: ${e.message}`);
      res.set('Retry-After', '2');
      return res.status(e.statusCode || 503).json({ error: 'Service temporarily unavailable', detail: 'restaurant config unavailable', retryable: true });
    }
    if (!id.active) {
      console.warn(`chargeOnlineOrder: ${restaurantId} inactive — rejecting ${orderId}`);
      return res.status(400).json({ error: 'Restaurant closed', detail: 'Not accepting orders right now' });
    }
    if (orderType === 'delivery') {
      const distanceKm = haversineKm(lat, lng, id.hub_lat, id.hub_lng);
      if (!DW.isApp(body) && distanceKm > id.delivery_radius_km) {   // owner 2026-11-10: an app order's limit is the platform band table
        return badRequest(res, `Outside delivery zone (${distanceKm.toFixed(1)}km from restaurant, max ${id.delivery_radius_km}km)`);
      }
    }
    Object.assign(pendingOrderRecord, hubSnapshot(id)); // immutable snapshot on the fresh pending order
  }

  // ── A1 (#2, R7): PixelPay config + return-base — resolved HERE, after the reprice + $0 guard + ALL
  // non-PixelPay gates (availability / rate-limit / schedule / active / zone), but BEFORE the reserve +
  // acquire. Fail fast (500) if production creds / the return URL are missing, so we NEVER open an attempt
  // (reserve/acquire) we can't sign — while a $0 (free) order already returned above and never reaches this.
  // FAIL-CLOSED for la_musa if the return base is unconfigured (never fall back to the x_pizza origin).
  let pp; let returnBase = null; let redemptionOwnsHold = false;
  if (SDK_MODE) {   // D4 §A2 B3: hosted-provider facts only — its config, its return site, its payer email; the SDK's provider is S0's adapter (dark behind SDK_PP_CONFIG)
  } else {
    try {
      pp = resolvePixelPayConfig();
    } catch (e) {
      console.error('chargeOnlineOrder: PixelPay config error', e.message);
      return res.status(500).json({ error: 'Payment not configured', detail: e.message });
    }
    returnBase = await resolveReturnBaseForCharge(restaurantId, process.env, { identity: s3bIdentity, entryMode: body.entry_mode, requestOrigin: req.get('origin'), readBrandId: () => require('./lib/rtdb-gate').gatedGet(db.ref(`restaurants/${restaurantId}/identity/brand_id`)).then((s) => s.val()) });
    if (returnBase.error) {
      console.error(`chargeOnlineOrder: ${returnBase.error} for ${orderId} (${restaurantId})`);
      return res.status(500).json({ error: 'Payment not configured', detail: 'return URL not configured for restaurant' });
    }

    if (await PE.refusesFresh(clsForMenu, body, process.env, () => classifyHostedAttempt(db, orderId, fingerprint, nowTs, canonicalChargeFp, () => a8FingerprintC, TIP.ofBody(body)))) return PE.refuse(res, orderId);   // S2 P-C: a FRESH checkout with no payer email → refused before the reserve and the acquire (recovery is never refused)
  }
  // ── Rewards Phase B1 (online): RESERVE the hold NOW — after ALL placeability (slot/closed/active/zone),
  // so the only post-reserve failures are the acquire outcomes + hosted-create, each released below. Bound to
  // the SAME payment fingerprint the attempt uses → hold ↔ order ↔ charge are one identity. Idempotent: a
  // retry/reuse returns 'reused' (a prior attempt's hold → we do NOT own the debit).
  if (redemptionCanonical) {
    // hosted_expires_at bound AT RESERVE = nowTs + HOSTED_TTL_MS — IDENTICAL to acquireHostedAttempt's
    // expires_at (same nowTs, same TTL) — so an unattached hold is sweep-visible immediately; attach refines
    // to the exact attempt expiry (same value). Closes the crash/attach-fail orphan by construction.
    /* 1D D4-b §A.6/§B.4 (codex r1 B1; advisor B1-a/B1-b): the reservation binds the order value AS SELECTED for this
       request — ALWAYS. A legacy order passes the bare `fingerprint` (today's bytes); a canonical order passes
       "c1:<canonical fp>", and an uncomputable canonical fp REFUSES here, before any reserve or write (B1-b). */
    let selectedOrder = fingerprint;
    if (orderBindingFormat !== CB.FORMAT_LEGACY && orderBindingFormat !== CB.FORMAT_CANONICAL) {
      return res.status(500).json({ error: 'internal', detail: 'order binding format undetermined', order_id: orderId });   // unreachable: always set from a snapshot above
    }
    if (orderBindingFormat === CB.FORMAT_CANONICAL) {
      const c = canonicalChargeFp();
      if (!c || !c.ok) return res.status(409).json({ error: 'redemption_reserve_failed', reason: 'cart_unverifiable', order_id: orderId });
      selectedOrder = CB.selectedOrderBinding(CB.FORMAT_CANONICAL, c.fp);
    }
    const rr = await reserveRedemption(db, { uid: customer_uid, rid: restaurantId, orderId, cost: redemptionCost,
      canonical: redemptionCanonical, orderFingerprint: selectedOrder, configVersion: REDEMPTION_CONFIG_VERSION, now: nowTs, hostedExpiresAt: nowTs + HOSTED_TTL_MS,
      selectedFormat: orderBindingFormat,
      canonicalBinding: () => CB.canonicalReservationFields({ redemption: redemptionResolved, context: contextOfTables(pricingTables), selectedOrderBinding: selectedOrder, configVersion: REDEMPTION_CONFIG_VERSION }),
      /* a1:begin card-reserve-candidates */
      // the EXISTING order's text version (probeOrder, this request's snapshot) takes precedence over the reservation and the write mode
      ...(orderBindingFormat === CB.FORMAT_LEGACY ? { a8OrderFingerprint: a8FingerprintC, writeMode: TV.WRITE_MODE,
        orderTextVersion: probeOrder ? (TV.textVersionOf(probeOrder, TV.ORDER_FIELD).ok ? TV.textVersionOf(probeOrder, TV.ORDER_FIELD).version : 'invalid') : null } : {}),
      /* a1:end card-reserve-candidates */
    });
    if (!rr.ok) return res.status(409).json({ error: 'redemption_reserve_failed', reason: rr.reason, order_id: orderId });
    redemptionOwnsHold = (rr.action === 'created' || rr.action === 're_reserved');
    /* a1:begin card-retained-a8 */
    // PLAN-A A8a step 1 + Q4 (c): a RETAINED 'a8' reservation → the pending record carries ITS binding: the a8 text, the
    // marker, and (recomputed HERE, only on this branch) the reward provenance, the §3 content keys and the content stamp.
    if (rr.selected_text_version === TV.TEXT_A8) {
      cardTextVersion = TV.TEXT_A8;
      fields.items_text = a8TextC;
      pendingOrderRecord.items_text = a8TextC;
      Object.assign(pendingOrderRecord, TV.markerFields(TV.TEXT_A8));
      const rsA8 = redemptionCanonical ? rewardSuffixOf(redemptionFreeItems, a8TextC) : null;
      if (rsA8) pendingOrderRecord.reward_text_appended = rsA8; else delete pendingOrderRecord.reward_text_appended;
      Object.assign(pendingOrderRecord, contentKeysRecord({ phone: fields.customer_phone, itemsText: a8TextC, orderType, scheduledFor: isScheduled ? scheduledForRaw : null },
        { menuNames: menuNamesOf(restaurantId, pricingTables), orderId, suffix: rsA8 }));
      try {
        const _sfA8 = SCHED.normalizeScheduledFor(body.scheduled_for);
        const ckA8 = orderContentKey({ phone: fields.customer_phone, itemsText: a8TextC, orderType, scheduledFor: Number.isFinite(_sfA8) ? _sfA8 : null });
        if (fields.customer_phone && ckA8) await db.ref(`recent_order_content/${rateLimitKey(fields.customer_phone)}/${ckA8}`).set({ at: Date.now(), order_id: orderId, payment_method: fields.payment_method });
      } catch (_) { /* best-effort, like the original stamp */ }
    }
    /* a1:end card-retained-a8 */
  }
  // Release THIS call's hold on a truly-ABANDONED acquire/hosted-create outcome — ONLY if we own the debit
  // (created/re_reserved). A 'reused' hold belongs to a prior in-flight attempt → NEVER release. in_progress /
  // reuse PRESERVE the hold (a creating/live checkout is backed by it — releasing would strand a payable URL).
  const releaseHoldIfOwned = async () => {
    if (redemptionOwnsHold) await releaseRedemption(db, { uid: customer_uid, rid: restaurantId, orderId, now: Date.now() }).catch(() => {});
  }; const pickupGate = (releaseHold = releaseHoldIfOwned) => require('./catalog/pickup-backstop').pickupGateRefusal({ restaurantId, versionId: menuOrderVersionOf(pricingTables), keyMode: keyModeOfTables(pricingTables), kind: 'binding', body, gates: gateReader() }, releaseHold);   // S2-8: the pickup-only backstop in the card path's fresh-only gate chain
  // D4 §A2 B4 (r7): the fresh-issuance gate, HOISTED with the release as a parameter — hosted passes releaseHoldIfOwned, the SDK finish a no-op (no hold: §A00)
  const runGate = async (recordedTotalCents, releaseHold) => (await DW.refusalGate(dq, releaseHold, orderId)) || (await pickupGate(releaseHold)) || applyConfirmedNetGate({
    gateInput: gateInputFromRequest(body, { reward: redemptionResolved, rid: restaurantId,
      tables: pricingTables, secret: quoteKey(), enforce: tokenEnforce, nowMs: Date.now() }),
    recordedTotalCents,                        // === totalCents === the amount handed to createHostedCharge
    releaseHold,
    orderId, ...DW.gateExtra(dq),
  });

  /* D4 §A3: hosted's answer for a refused / closed acquire — ONE mapping (hosted after its own release; the SDK finish for its
     deferred refusals and create-once conflicts). Returns a responder (res) => …, byte-identical to the inline answers it replaced. */
  const acquireRefusal = (acq) => (res) => {
    if (acq.outcome === 'item_unavailable') {
      console.warn(`chargeOnlineOrder: rejecting ${orderId} at the CAS — unavailable item(s): ${(acq.blocked || []).join(', ')}`);
      return res.status(400).json({ error: 'item_unavailable', blocked: acq.blocked || [] });
    }
    if (acq.outcome === 'already_paid') {
      return res.status(409).json({ error: 'Already paid', detail: 'This order is already confirmed paid', order_id: orderId });
    }
    if (acq.outcome === 'conflict') {
      if (acq.reason === 'order_control') {   // D4-c4 §0.2: the race guard refused a drift to a fresh URL — this request's kind
        console.warn(`chargeOnlineOrder: ${orderId} — ${OCS.REFUSALS[controlArmed].status} (order control race guard: ${controlArmed})`);
        return OC.respond(res, controlArmed);
      }
      if (acq.reason === 'menu_updating') {   // 1D add-product A §0b.1: a drift to a fresh issuance with a key the gate cannot classify
        console.warn(`chargeOnlineOrder: ${orderId} — 503 menu_updating (menu guard)`);
        res.set('Retry-After', '2');
        return res.status(503).json({ ...MENU_UPDATING });
      }
      if (acq.reason === 'choice_required') {   // 1D add-product B: a drift to a fresh issuance carrying a bare launcher
        console.warn(`chargeOnlineOrder: ${orderId} — 409 choice_required (group guard)`);
        return res.status(409).json({ ...GI.CHOICE_REQUIRED, order_id: orderId });
      }
      /* extras:begin card-map */
      if (acq.reason === 'extra_not_allowed' || acq.reason === 'eligibility_unavailable') {   // per-product extras: a drift to a fresh issuance
        console.warn(`chargeOnlineOrder: ${orderId} — ${acq.reason} (extras guard)`);
        const xr = { outcome: acq.reason === 'extra_not_allowed' ? 'denied' : 'unavailable', denied: acq.reason === 'extra_not_allowed' ? extrasArmedDenied : [] };
        if (xr.outcome === 'unavailable') res.set('Retry-After', '2');
        return res.status(EI.refusalStatus(xr)).json({ ...EI.refusalBody(xr), order_id: orderId });
      }
      /* extras:end card-map */
      // 1D D4-b: a TYPED conflict (binding_format_invalid / cart_unverifiable) keeps its reason; a legacy mismatch → the neutral 'conflict'
      console.warn(`chargeOnlineOrder: ${orderId} — ${acq.reason === 'payer_email_unconfigured' ? '503 payer_email_unconfigured' : '409 order_exists'} (acquire conflict${acq.reason ? `: ${acq.reason}` : ''})`);   // S2 P-C: the log names the status actually sent
      return acq.reason === 'payer_email_unconfigured' ? PE.refuse(res, orderId) : res.status(409).json(OE.orderExistsBody(acq.reason || 'conflict', orderId));   // S2 P-C: the acquire's fresh-issuance payer check (no attempt written; the hold was released above)
    }
    console.warn(`chargeOnlineOrder: ${orderId} — 409 order_exists (acquire closed: ${acq.reason})`);   // the order's state: log only, never the body
    return res.status(409).json(OE.orderExistsBody('closed', orderId));
  };
  if (SDK_MODE) {   // D4 §A2 B4: the SDK finish (hosted's order: refusal → create-once → gate), then RETURN — hosted's acquire and checkout never run in SDK mode
    const fin = await require('./payments/sdk/finish').finishSdk(require('./payments/sdk/deps').productionDeps(db), {
      orderId, kind: customer_uid ? 'member' : 'guest', uid: customer_uid, guestPhoneHash: cappGuest && cappGuest.guest ? cappGuest.guest.phone_hash : null,
      attemptId: body.attempt_id, card: body.card, replacesOrderId: body.replaces_order_id == null ? null : body.replaces_order_id,
      pendingOrderRecord, fingerprint, tipCents: TIP.ofBody(body), nowTs, lines: require('./ledger/alloc-lines').linesFor({ record: pendingOrderRecord, body, restaurantId, tables: pricingTables }),   // S8b-L: THIS request's priced lines
      flags: { controlRefuseFresh: controlArmed !== null, menuRefuseFresh: menuArmed, choiceRefuseFresh: choiceArmed, extrasRefuseFresh: extrasArmed, cartBlocked, refuseFresh: floorBelow, payerRefuseFresh: false },
      runGate: (recordedTotalCents) => runGate(recordedTotalCents, async () => {}),   // no hold to release (§A00)
      deliveryResume: (o) => DW.deliveryResumeRefusal(db, o, dpP),   // asm7 gate P1: the stored order's delivery facts, Envío's ONE guard, the request's ONE pricing read
      answerRefusal: (r) => ({ respond: acquireRefusal(r) }),
    });
    if (!fin.respond && fin.status === 200 && fin.body && typeof fin.body === 'object') Object.assign(fin.body, require('./order-private').noStore(res, await require('./order-private').placementFields(db, { orderId, record: pendingOrderRecord, mode: LA().modeOf({ sdk: true, body, clientHdr }), guest: cappGuest && cappGuest.guest, now: Date.now() }))); return fin.respond ? fin.respond(res) : res.status(fin.status).json(fin.body);
  }

  // Acquire the hosted-charge lock + attempt (create-claim state machine; HOSTED-PAYMENT-PLAN.md).
  let acq;
  try {
    /* extras:begin card-acquire */
    acq = await acquireHostedAttempt(db, orderId, pendingOrderRecord, fingerprint, nowTs, cartBlocked, undefined, undefined, canonicalChargeFp, floorBelow, controlArmed !== null, menuArmed, choiceArmed, extrasArmed,
      /* a1:begin card-acquire-binding */
      { a8Fp: () => a8FingerprintC, fresh: cardTextVersion }, TIP.ofBody(body), PE.unconfigured(body, process.env), (o) => DW.deliveryResumeRefusal(db, o, dpP),   // PLAN-A A8a: the a8 candidate (compared only against an 'a8' record) + this request's fresh version
      /* a1:end card-acquire-binding */
      LA().snapshotOf(pendingOrderRecord, LA().modeOf({ body, clientHdr }), require('./ledger/alloc-lines').linesFor({ record: pendingOrderRecord, body, restaurantId, tables: pricingTables })),   // LEDGER S1: rides the exclusive payment_attempts claim (+ S8b-L lines)
    );   // P-SELFUPDATE §5 (2): refuseFresh; D4-c4: the race guard; add-product A: the menu guard; per-product extras: the extras guard
    /* extras:end card-acquire */
  } catch (e) {
    console.error(`chargeOnlineOrder: hosted acquire failed for ${orderId}`, e.message);
    await releaseHoldIfOwned();   // abandoned: no attempt written → release our hold
    return res.status(500).json({ error: 'Database error', detail: e.message });
  }

  /* checkout:begin gate-bind */
  // §2.5: an order that now exists under this id must carry THIS request's verified phone, before any outcome answers with it.
  // No hold to release: a capp guest has no verified uid, so it can never have reserved a redemption hold.
  if (cappGuest && cappGuest.guest && !(await require('./checkout-guest-gate').boundToGuest({ db, orderId, guest: cappGuest.guest }))) {
    return res.status(400).json({ error: 'guest_ticket_invalid' });
  }
  /* checkout:end gate-bind */
  // Authoritative intake gate (Slice-4): a fresh/rotated payable URL was about to be minted for a 86'd
  // cart → the CAS aborted BEFORE any write. Respond 400 with the blocked labels; nothing was persisted.
  // item_unavailable / already_paid / conflict / closed: abandoned for THIS call → release our hold, then hosted's answer (D4 §A3: the
  // ONE mapping, acquireRefusal, which the SDK finish answers its refusals with too)
  if (['item_unavailable', 'already_paid', 'conflict', 'closed'].includes(acq.outcome)) {
    await releaseHoldIfOwned();
    return acquireRefusal(acq)(res);
  }
  await require('./delivery-pin').pinAfterAcquire(db, orderId, pendingOrderRecord, LA().modeOf({ body, clientHdr }), Date.now()); /* V-6: the PIN after a successful acquire (advisor 11-27) */ /* ── 1C TASK 5 — THE CARD-PATH MONEY DECISION, AS ONE RUNNABLE UNIT ─────────────────────────
     resolveAndIssueHostedCheckout owns: what to do about the acquire outcome, the confirmed-net gate,
     the gated-vs-outgoing amount binding, the gateway call, and every post-claim bailout. It is built
     here and invoked below, once the request fields exist.
     Placement is still the subtlety: `reuse` (200, the SAME checkout_url) and `in_progress` (202)
     answer BEFORE the gate, which is what makes a customer RESUMING from PixelPay immune to a price
     that moved while they were on the payment page — re-gating a payment already in flight is the
     worst possible moment for friction. payment_fingerprint independently binds the amount, so a
     resume whose total changed is a `conflict` 409, never a silent re-charge.
     All of it lives behind INJECTED effects so the guarantees can be RUN — "no checkout was created",
     "the hold was released", "the attempt was retired", "the gateway got exactly the gated amount" —
     instead of inferred from where the code sits, which is a thing source-order tests cannot see. */
  const hostedFlowOpts = {
    acq, orderId, log: console, dropOwnStamps: () => DW.dropOwnStamps(db, fields.customer_phone ? rateLimitKey(fields.customer_phone) : null, orderId),   // envío limit r5 §2.4: the backstop's compensation
    totalCents: effBreakdown.total_cents,   // the SERVER total: gated against, and charged — one value, named once
    releaseHold: releaseHoldIfOwned,            // owned-only: a reused / in-progress hold is preserved
    retireAttempt: (aid, reason, ev) => retireUnissuedAttempt(db, aid, reason, Date.now(), ev),   // + the create evidence (pending-sweep r3, Codex #203 P1-2)
    // 🔴 ONE number. The module passes back the very total it will charge, so the gate cannot be
    // checking a different figure from the one that travels to PixelPay.
    runGate: (recordedTotalCents) => runGate(recordedTotalCents, releaseHoldIfOwned),
    // Stamped on the pending order, which already exists by now — the same two facts the cash path
    // records. Best-effort: an audit write must not cost the customer a checkout they are entitled to.
    stampProvenance: (prov) => db.ref(`orders/${orderId}/quote`).set(prov).catch(() => {}),
    /* Bind the claimed attempt to the reservation (attempt_id + hosted_expires_at) for the sweep +
       Task-7 consume/hold at confirm. Idempotent; only when this order carries a reward. The flow
       invokes it ONLY on an accepted fresh claim — a resume must never rewrite a live hold's expiry. */
    attachReservation: redemptionCanonical
      ? ({ attemptId: aid, hostedExpiresAt }) => attachAttempt(db, { uid: customer_uid, rid: restaurantId, orderId, attemptId: aid, hostedExpiresAt, now: nowTs }).catch(() => {})
      : null,
  };

  // We own a FRESH attempt in hosted_state:'creating' (hosted_order_id already persisted by the
  // claim, so a racing paid callback can still bind/recover — I7). Create the hosted checkout with
  // the SERVER-SET amount, then mark the attempt 'created'.
  const attemptId = acq.attempt_id;
  const pixelpayOrderId = acq.hosted_order_id;            // `${orderId}-${attemptId}`
  const pollToken = acq.poll_token;

  // PixelPay requires first+last name (each ≥3 chars) and a valid email. Pad short parts with
  // dots so a short / single-word name never blocks checkout (the real name is on the order record).
  const pad3 = (s) => { s = String(s || '').trim(); while (s.length < 3) s += '.'; return s; };
  const nameParts = String(fields.customer_name || '').trim().split(/\s+/).filter(Boolean);
  const firstName = pad3(nameParts[0] || 'Cliente');
  const lastName = pad3(nameParts.slice(1).join(' ') || nameParts[0] || 'Cliente');
  const rawEmail = body.customer_email;
  // Fallback when the customer leaves the (optional) email blank: it MUST be a deliverable, PixelPay-accepted
  // address. The former 'pedidos@xpizza.hn' is on a domain with NO MX record → PixelPay's email validation
  // intermittently rejects it ({"_email": invalid}), failing card checkout for every blank-email order.
  // PIXELPAY_MERCHANT_EMAIL is PixelPay's own registered merchant user (a real gmail.com address, valid MX)
  // so it can never be rejected. A customer-supplied valid email is used unchanged — only the fallback moves.
  const fallbackEmail = PE.validEmail(process.env.PIXELPAY_MERCHANT_EMAIL);   // S2 P-C: the env ONLY, fail-closed (no brand literal; a fresh checkout without it was refused before the reserve)
  const email = (typeof rawEmail === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(rawEmail.trim())) ? rawEmail.trim() : fallbackEmail;

  // Customer-facing return URLs + the AUTHENTICATED server callback (?secret=…).
  // IMPORTANT: the return URLs use the ORDER-SITE origin (where the return/poll page lives),
  // NOT pp.app_url — that's the PixelPay ENDPOINT (it's the x-client-signature app_url, a
  // different thing; reusing it would redirect the paid customer to the bank's domain).
  // Restaurant-aware base, resolved + fail-closed up front (see resolveReturnBase above).
  // x_pizza → PIXELPAY_RETURN_URL || the orders site (unchanged); la_musa → its own origin.
  const siteBase = returnBase.base;
  const completeUrl = `${siteBase}/?pay=complete&order=${encodeURIComponent(orderId)}&t=${encodeURIComponent(pollToken)}`;
  const cancelUrl = `${siteBase}/?pay=cancel&order=${encodeURIComponent(orderId)}&t=${encodeURIComponent(pollToken)}`;   // S3b: the poll token, so a paid order landing on cancel verifies even with the stash cleared
  const wsecret = process.env.PIXELPAY_WEBHOOK_SECRET || '';
  if (!wsecret) console.warn('chargeOnlineOrder: PIXELPAY_WEBHOOK_SECRET not set — hosted callback will be unauthenticated');
  const callbackUrl = pixelPayCallbackUrl() + (wsecret ? `?secret=${encodeURIComponent(wsecret)}` : '');

  /* 🔴 ONE CALL DECIDES AND CHARGES. A refusal cannot reach the gateway because there is no path
     from one to the other — not because a `return` is watched. The amount is formatted INSIDE, from
     the same total the gate approved, and asserted equal to it before it travels. */
  /* ── 1D D3 — the shadow check STARTS inside the flow, at the accepted-fresh seam ──────────────
     Assigned from a callback rather than started here, because here is too early: the reuse,
     in-progress, unclaimed and quote-gate refusals are all still ahead inside resolveAndIssue…, and a
     check started here would run — and read — for requests that are about to be refused. The callback
     fires past every one of them. It stays null for any refused or reused request, which is what makes
     "zero registry reads on a rejected charge" true rather than merely unreported. */
  let cardShadow = null;
  /* 🔴 STARTED vs SUCCEEDED, tracked separately. The flow invokes this callback in a try/catch, so a
     kickoff that threw would be swallowed and cardShadow would stay null — indistinguishable from a
     refused or reused request, which correctly reports nothing. A successful issuance would then emit
     NO heartbeat at all, understating coverage and hiding exactly the getFirestore failure the
     heartbeat exists to expose. The flag says "this issuance was eligible"; cardShadow says "and the
     check got off the ground". */
  let cardShadowStarted = false;
  const flow = await resolveAndIssueHostedCheckout({
    ...hostedFlowOpts,
    onAcceptedFresh: () => {
      cardShadowStarted = true;
      // 🔴 getFirestore, never the RTDB `db` in scope here — see the note on the cash path. Passed as
      // the GETTER so a throw is caught inside startShadowCheck rather than here.
      cardShadow = startShadowCheck(getFirestore, restaurantId, body.items, { keyMode: keyModeOfTables(pricingTables) });
    },
    attemptId, toLempiras: centsToLempiras,
    chargeRequest: {
      pixelpayOrderId, firstName, lastName, email,
      completeUrl, cancelUrl, callbackUrl,
      expiresAt: formatPixelPayExpiry(acq.expires_at),
    },
    createCheckout: createHostedCharge,
    persistCreated: (url) => db.ref(`payment_attempts/${attemptId}`).update({ hosted_state: 'created', hosted_checkout_url: url, updated_at: now }),
  });
  /* 🔴 EVERY NON-ISSUING PATH LEAVES HERE, AND NONE OF THEM REPORTS. `flow.respond` carries the
     refusals, the reuse, AND a checkout-creation or persistence failure — so returning on it means a
     charge that never issued emits no heartbeat and no alert, without that being a separate rule
     somebody has to remember. Reporting below is reached only by a charge that actually issued. */
  /* checkout:begin gate-grant */
  // §2.5: the stateless signup grant, recomputed from the STORED order (same bytes on replay / reuse / concurrent success)
  let cappGrant = null;
  if (cappGuest && cappGuest.guest && (!flow.respond || flow.respond.status === 200)) {
    let grantSecret = '';
    try { grantSecret = SIGNUP_GRANT_SECRET.value() || ''; } catch (_) { grantSecret = ''; }
    const g = await require('./checkout-guest-gate').grantFor({ db, orderId, guest: cappGuest.guest, secret: grantSecret, now: Date.now() });
    if (g.refuse) return res.status(400).json({ error: g.refuse });
    cappGrant = g.grant;
    if (cappGrant && flow.respond) flow.respond.body = { ...flow.respond.body, signup_grant: cappGrant };
  }
  /* checkout:end gate-grant */
  if (flow.respond) return res.status(flow.respond.status).json(flow.respond.body);
  /* tippref:begin card-issued */
  await TP.recordLastTip(db, { uid: customer_uid, body, orderType, orderId });   // a charge that actually ISSUED: every acceptance check, the gate and the claim passed; non-fatal
  /* tippref:end card-issued */
  const hosted = flow.hosted;

  /* Collect-if-settled, exactly as the cash path does — the response is never held. Keyed by
     attempt_id as well as order_id because an expired checkout ROTATES into a fresh attempt for the
     same order: each issuance is its own check and emits its own heartbeat, and without the attempt
     id two legitimate heartbeats for one order would be indistinguishable from a double-report. */
  if (cardShadowStarted) {
    const r = (cardShadow && cardShadow.isSettled()) ? cardShadow.value() : null;
    reportIdentityShadow(db, {
      rid: restaurantId, orderId, attemptId,
      outcome: r ? (r.status === 'ok' ? 'reported' : r.status) : 'dropped',
      result: r,
    });
  }

  console.log(`chargeOnlineOrder: created hosted checkout ${pixelpayOrderId} (mode=${pp.mode}, ${flow.amountLempiras} HNL)`);
  return res.status(200).json({
    ok: true,
    order_id: orderId,
    attempt_id: attemptId,
    pixelpay_order_id: pixelpayOrderId,
    poll_token: pollToken,
    checkout_url: hosted.url,
    /* checkout:begin gate-grant-field */
    ...(cappGrant ? { signup_grant: cappGrant } : {}), ...(require('./order-private').noStore(res, await require('./order-private').placementFields(db, { orderId, record: pendingOrderRecord, mode: LA().modeOf({ body, clientHdr }), guest: cappGuest && cappGuest.guest, now: Date.now() }))),
    /* checkout:end gate-grant-field */
    payment_status: 'pending'
  });
});

chargeOnlineApp.use((err, req, res, next) => {
  if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
    console.warn('chargeOnlineOrder: malformed JSON (parse_failed)');   // rule 20: never err.message — it quotes the body
    return res.status(400).json({ error: 'Bad Request', detail: 'Malformed JSON in request body' });
  }
  // eslint-disable-next-line no-unused-vars
  next(err);
});

/* checkout:begin grant-secret */
const SIGNUP_GRANT_SECRET = defineSecret('SIGNUP_GRANT_SECRET');   // PLAN-guest-checkout-server §2.5: the signup-grant HMAC key (owner-set; ≥ 32 chars)
// OTP_SALT for the three NEW otp-lib readers ONLY (requestCheckoutCode, verifyCheckoutCode, redeemSignupGrant): a new function gets no
// plain env at a dotenv-free deploy. The EXISTING readers keep their deployed plain OTP_SALT — never bound here (no secret/plain
// overlap). The owner creates the secret with the SAME value as the live plain OTP_SALT (cross-function phone hashes must match).
const OTP_SALT_SECRET = defineSecret('OTP_SALT');
/* checkout:end grant-secret */
exports.chargeOnlineOrder = onRequest(
  {
    region: 'us-central1',
    cors: true,
    /* checkout:begin grant-secret-bind */
    secrets: [SIGNUP_GRANT_SECRET, QUOTE_TOKEN_KEY_V1],
    /* checkout:end grant-secret-bind */
    timeoutSeconds: 30,
    memory: '512MiB',
    maxInstances: 10
  },
  chargeOnlineApp
);
// D4 §A1 (PLAN-sdk-d4-r11): the in-app card payment intake is the SAME handler — a second export whose ONLY middleware marks the
// mode server-side (nothing in the request can set it); every gate, price and check is the hosted card handler's own (B1–B4 branch it)
const placeSdkApp = express();
placeSdkApp.use((req, res, next) => { res.locals.sdkMode = true; next(); });
placeSdkApp.use(chargeOnlineApp);
exports.placeSdkOrder = onRequest(
  {
    region: 'us-central1',
    cors: true,
    secrets: [SIGNUP_GRANT_SECRET, OTP_SALT_SECRET, require('./payments/sdk/secrets').SDK_PP_CONFIG, QUOTE_TOKEN_KEY_V1],
    timeoutSeconds: 30,
    memory: '512MiB',
    maxInstances: 10
  },
  placeSdkApp
);

// confirmOnlinePayment (the retired SDK direct-charge flow's HTTP confirm) was RETIRED 2026-11-12 (NOTE-security-confirm-tracking-token): no live
// client called it (the hosted flow polls paymentStatus with the per-attempt poll_token); the core stays in pixelpay-confirm.js.
const { paymentAlert } = require('./lib/payment-alert');   // PORTAL SPEED P1: moved verbatim; the SAME function object portal/functions.js uses

// Shared deps + entrypoint for the confirm machine (used by webhook + sweep).
// Post-close materialize grace (paid-after-close), in ms. config/order_grace_minutes; default 15 on
// unset / non-finite / non-positive. Fail-open to 15 on a read error (never strand captured money).
async function getGraceMinutes(db) {
  try {
    const v = (await db.ref('config/order_grace_minutes').once('value')).val();
    const n = Number(v);
    return (Number.isFinite(n) && n > 0) ? n : 15;
  } catch (_) { return 15; }
}

// Paid-after-close AUTO-REFUND customer message — the SINGLE channel for this message (the generic
// "tu pedido fue cancelado" is suppressed for these orders, see cancel-notify.js). Called from the finalize
// paths right after a CONFIRMED reversal AND re-driven by the refundReconciler sweep.
//
// 🔴 CONTRACT: AT-LEAST-ONCE, not exactly-once. A fire-and-forget WhatsApp send plus a possible crash between the
// terminal write and the send make "exactly one" provably impossible; for a REFUND notice the right failure
// direction is never-SILENT (a refunded customer must hear about it), so a rare duplicate is accepted (both
// messages are true, money is safe — the same low-harm class as the concurrent-manual-cancel double we accept).
//   • Dedupe on `paid_after_close_refund_sent_at` — the source of truth, written ONLY after a CONFIRMED send.
//     Once set, this and the sweep both skip → no re-send. (A stale read can at worst cause one extra message.)
//   • TRUTHFUL sent-marker (load-bearing): `sent_at` means "the provider ACCEPTED the message," never merely
//     "the HTTP call returned." whatsapp.sendMessage returns a truthy `{}` on an HTTP-200 with an unreadable body
//     (whatsapp.js `resp.json().catch(()=>({}))`) — treating that as success would permanently disable recovery
//     and SILENTLY leave a refunded customer un-notified (the exact failure this change exists to prevent). So we
//     stamp ONLY on whatsapp.isSendConfirmed(res) (a real `sent`/`id` acceptance signal), NOT on `res != null`.
//   • DURABLE failure/unconfirmed: a null (bad phone / provider error) OR an unconfirmed `{}` → do NOT mark sent;
//     record `paid_after_close_refund_send_unresolved_at` and leave sent_at unset → the sweep re-drives on its
//     next pass. A failed/unconfirmed send never un-does the refund.
//   • Un-sendable (no customer_phone): record a durable `paid_after_close_refund_unsendable_at` marker (visible to
//     ops) — the sweep's needsRefundNotifyRecovery also skips phone-less orders so this never churns recovery.
//   • Crash-safe: a crash after the terminal write but before sent_at lands leaves sent_at unset → the sweep
//     re-drives (§refundReconciler notification-recovery branch). Closes the zero-message gap.
// total = the whole-lempira refunded amount.
async function sendPaidAfterCloseRefund(db, { orderId, order }) {
  try {
    const rid = (order && order.restaurant_id) || 'x_pizza';
    if (!order || !order.customer_phone) {
      // Permanently un-sendable (no phone) → record a durable, visible marker. The sweep selector skips phone-less
      // orders (needsRefundNotifyRecovery) so this can't churn every pass; a re-drive could never succeed anyway.
      console.warn(`sendPaidAfterCloseRefund: ${orderId} has no customer_phone`);
      if (order) {
        try { await db.ref(`orders/${orderId}`).update({ paid_after_close_refund_unsendable_at: ServerValue.TIMESTAMP, paid_after_close_refund_unsendable_reason: 'no_customer_phone' }); }
        catch (e) { console.warn(`sendPaidAfterCloseRefund: unsendable-marker write failed ${orderId}`, e && e.message); }
      }
      return;
    }
    if (alreadyRefundNotified(order)) return;   // CONFIRMED-sent already → idempotent skip (at-least-once dedupe)
    if (!(await whatsapp.isEnabledForRestaurant(db, rid))) { console.log(`sendPaidAfterCloseRefund: whatsapp disabled for ${rid}, skip`); return; }
    const total = Number.isFinite(Number(order.total_cents)) ? Math.round(Number(order.total_cents) / 100) : (Number(order.total) || 0);
    const body = inbound.tplPaidAfterCloseRefunded({ customerName: order.customer_name, total, restaurantId: rid });
    let res = null;
    try { res = await whatsapp.sendMessage(order.customer_phone, body, rid); }
    catch (e) { console.error(`sendPaidAfterCloseRefund: send threw ${orderId}`, e.message); }
    if (!whatsapp.isSendConfirmed(res)) {
      // NOT positively accepted (null, or a truthy-but-unconfirmed `{}`) → record durably (visible) and leave
      // sent_at UNSET so the sweep re-drives. NEVER stamp sent_at on an unconfirmed send. Not swallowed.
      try { await db.ref(`orders/${orderId}/paid_after_close_refund_send_unresolved_at`).set(ServerValue.TIMESTAMP); }
      catch (e) { console.warn(`sendPaidAfterCloseRefund: unresolved-marker write failed ${orderId} (sweep will re-drive)`, e && e.message); }
      console.warn(`sendPaidAfterCloseRefund: send unresolved ${orderId} — sweep will re-drive`);
      return;
    }
    // CONFIRMED accepted by the provider → stamp the source-of-truth marker (dedupes every later finalize/sweep pass).
    try { await db.ref(`orders/${orderId}/paid_after_close_refund_sent_at`).set(ServerValue.TIMESTAMP); }
    catch (e) { console.warn(`sendPaidAfterCloseRefund: sent-marker write failed ${orderId} (may re-send once)`, e && e.message); }
    console.log(`sendPaidAfterCloseRefund: ${orderId} → refund WhatsApp sent`);
  } catch (e) { console.warn(`sendPaidAfterCloseRefund failed for ${orderId}`, e && e.message); }
}

// F2: paid SCHEDULED order whose slot CLOSED at confirm → held (manual_review, NOT refunded). Keep the
// "un agente te contactará" promise even after the customer leaves the return screen (the primary channel —
// the late confirm usually lands after they're gone). VERBATIM owner-locked copy. Idempotency is enforced by
// the CALLER (pixelpay-confirm sends only on the FIRST transition into manual_review); this is comms-only + fail-open.
async function sendScheduledSlotClosed(db, { orderId, order }) {
  try {
    const rid = (order && order.restaurant_id) || 'x_pizza';
    if (!order || !order.customer_phone) { console.warn(`sendScheduledSlotClosed: ${orderId} has no customer_phone`); return; }
    if (!(await whatsapp.isEnabledForRestaurant(db, rid))) { console.log(`sendScheduledSlotClosed: whatsapp disabled for ${rid}, skip`); return; }
    await whatsapp.sendMessage(order.customer_phone, inbound.tplScheduledSlotClosed(), rid);
    console.log(`sendScheduledSlotClosed: ${orderId} → slot-closed WhatsApp sent`);
  } catch (e) { console.warn(`sendScheduledSlotClosed failed for ${orderId}`, e && e.message); }
}

function confirmDeps(db) {
  return {
    db,
    client: pixelpayClient,
    restaurant: RESTAURANT,
    hubFor: (rid) => hubForFresh(db, rid),   // brand-agnostic server r3 §E: a pre-snapshot order's hub = its own identity's
    buildMaterializeUpdates,
    getIdentity: getRestaurantIdentity,   // 3c: confirm-time active-recheck (plan 10b)
    getGraceMinutes,   // paid-after-close: post-close materialize grace window
    // Release a redemption hold on a paid-after-close auto-refund — the EXACT cancel-path call
    // (reverseRedemptionForOrder disposition:'refund'). Idempotent; no-op for a non-redeemed order.
    releaseRewardHold: (db2, { orderId, order, now }) => reverseRedemptionForOrder(db2, { orderId, order, disposition: 'refund', now }),
    sendPaidAfterCloseRefund,   // brand-aware customer refund message (only after a CONFIRMED reversal)
    sendScheduledSlotClosed,    // F2: paid-scheduled slot-closed customer message (only on the FIRST manual_review transition)
    // Config-aware capture amount: sandbox → 1-14 test amount; production → real total.
    chargeAmountLempiras: (totalCents) => {
      try { return pixelPayChargeAmountLempiras(resolvePixelPayConfig(), totalCents); }
      catch (_) { return Number((Number(totalCents) / 100).toFixed(2)); }
    },
    voidOrRefund,   // cancel-vs-confirm race guard (I8)
    alert: (kind, detail) => paymentAlert(db, kind, detail)
  };
}
function runConfirm(db, orderId, paymentUuid) {
  return confirmOnlinePayment(confirmDeps(db), { orderId, paymentUuid, now: Date.now(), trackingToken: generateTrackingToken() });
}

// ============================================================
// pixelPayWebhook — Stage 4 sub-stage 3: durable confirm nudge
// ============================================================
//
// PixelPay's order_callback posts here when a transaction settles. The webhook is
// a NUDGE ONLY: we extract the order + (claimed) payment_uuid and run the SERVER-
// authoritative confirm (which re-verifies via doCapture), so a malformed/forged
// payload can never cause a bad confirm. We dedupe by event id in /webhook_events
// and ALWAYS return 200 (never trigger a PixelPay retry storm — the confirm is
// idempotent and the sweep is the backstop). A shared-secret query param is
// checked as defense-in-depth when configured.
exports.pixelPayWebhook = onRequest(
  { region: 'us-central1', cors: false, timeoutSeconds: 60, memory: '256MiB', maxInstances: 10 },
  async (req, res) => {
    if (req.method !== 'POST') { res.set('Allow', 'POST'); return res.status(405).send('Method Not Allowed'); }

    // Defense-in-depth: if PIXELPAY_WEBHOOK_SECRET is set, require it (?secret= or header).
    // Mismatch → 200 + ignore (don't 401, to avoid retry storms; the sweep still recovers).
    const expected = process.env.PIXELPAY_WEBHOOK_SECRET;
    if (expected) {
      const presented = (req.query && req.query.secret) || req.get('x-webhook-secret') || '';
      if (!presented || !constantTimeEqual(String(presented), expected)) {
        console.warn('pixelPayWebhook: bad/missing shared secret, ignoring nudge');
        return res.status(200).json({ ok: true, ignored: 'auth' });
      }
    }

    // Parse + handle the hosted callback (the authoritative paid signal). Dedup by a unique
    // event id (transaction_id) so PixelPay's 3x/15min retries don't double-process; the
    // handler is also idempotent (materialized_at) as a backstop.
    const db = getDatabase();
    const b = req.body || {};
    const eventId = rateLimitKey(String(b.transaction_id || b.uuid || b.order || b.ref || 'unknown'));
    try {
      const claim = await db.ref(`webhook_events/${eventId}`).transaction((cur) => {
        if (cur && cur.state === 'done') return;                                    // already handled
        if (cur && cur.state === 'processing' && Date.now() - (cur.at || 0) < 120000) return; // in flight
        return { state: 'processing', at: Date.now(), order: String(b.order || b.ref || '') };
      });
      if (!claim.committed) return res.status(200).json({ ok: true, deduped: true });
    } catch (e) {
      console.error('pixelPayWebhook: event claim failed (proceeding)', e.message);
    }

    let result = { code: 500, outcome: 'error' };
    try {
      const deps = { ...confirmDeps(db), genToken: generateTrackingToken };
      result = await handleHostedCallback(deps, b, Date.now());
    } catch (e) {
      console.error('pixelPayWebhook: handler threw', e.message);
      result = { code: 500, outcome: 'handler_error' };
    }
    // 2xx → durable decision (done); 5xx → transient (failed) so a PixelPay retry re-runs (I5/R2-3).
    const finalState = (result.code >= 200 && result.code < 300) ? 'done' : 'failed';
    try { await db.ref(`webhook_events/${eventId}`).update({ state: finalState, outcome: result.outcome, done_at: Date.now() }); } catch (_) {}

    console.log(`pixelPayWebhook: ${String(b.order || b.ref || '?')} -> ${result.outcome} (${result.code})`);
    return res.status(result.code).json({ ok: result.code < 300, outcome: result.outcome });
  }
);

// ============================================================
// paymentStatus — public hosted-payment status poll (for the _complete return page)
// ============================================================
//
// After paying on the hosted checkout the customer returns to ?pay=complete&order&t; the page
// polls this to learn the outcome (the webhook remains the money authority). Gated by the
// per-attempt poll_token (only the customer who started THIS payment can read it). Returns a
// COARSE state + the tracking_token once paid — never order PII.
exports.paymentStatus = onRequest(
  { region: 'us-central1', cors: true, timeoutSeconds: 10, memory: '256MiB', maxInstances: 10 },
  async (req, res) => {
    const orderId = String((req.query && req.query.order_id) || (req.body && req.body.order_id) || '').trim();
    const token = String((req.query && (req.query.t || req.query.token)) || (req.body && req.body.token) || '').trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(orderId) || !token || token.length > 128) {
      return res.status(400).json({ error: 'bad request' });
    }
    const db = getDatabase();
    const order = (await db.ref(`orders/${orderId}`).once('value')).val();
    if (!order) return res.status(404).json({ error: 'not found' });

    // Gate on the active attempt's poll_token (constant-time). No match → no info.
    const attemptId = order.active_attempt_id;
    const attempt = attemptId ? (await db.ref(`payment_attempts/${attemptId}`).once('value')).val() : null;
    if (!attempt || !attempt.poll_token || !constantTimeEqual(String(attempt.poll_token), token)) {
      return res.status(403).json({ error: 'forbidden' });
    }

    // Coarse, public-safe state.
    const ps = order.payment_status, st = order.status;
    // A2/A5/#6 — poll-token-gated SAFE SUMMARY for the online-return success screen. After the PixelPay
    // redirect the in-memory redeem quote is gone, so the return page can't recompute the discounted total.
    // This gives it the SERVER-CONFIRMED total_cents + a minimal redemption summary (discount + freed/added
    // item name + model) so the success Total + reward display come from the server, not stale client values.
    // Poll-token-gated (only the customer who started THIS payment) → their own order money/reward, no PII.
    /* 1D D4-b (advisor Q5): the order's binding FORMAT decides how its reward is shown. Legacy (every order today):
       the stored key, unchanged. Canonical: the CURRENT pricing context's label for that identity — resolved only in
       this branch — or null; a malformed tag shows null. A canonical id never reaches the customer. */
    const fmtR = CB.formatOf(order, 'fp_format');
    let freeItemShown = order.redemption ? (order.redemption.free_item_key || null) : null;
    if (order.redemption && !(fmtR.ok && fmtR.format === CB.FORMAT_LEGACY)) {
      freeItemShown = null;
      if (fmtR.ok && order.redemption.free_item_key) {
        try { freeItemShown = CB.displayLabel(order.redemption.free_item_key, contextOfTables(await resolvePricingTables(order.restaurant_id))); } catch (_) { freeItemShown = null; }
      }
    }
    const redeemSummary = order.redemption
      ? { discount_cents: Number(order.redemption.discount_cents) || 0, free_item: freeItemShown, model: order.redemption.model || null,
          // v2: La Musa is a multiset (no single free_item_key) → carry the redeemed unit count so the success screen shows "N premios".
          free_count: Array.isArray(order.redemption.items) ? order.redemption.items.reduce((s, it) => s + (Number(it && it.qty) || 0), 0) : (order.redemption.free_item_key ? 1 : 0) }
      : null;
    const state = paymentPollState(order); const offerShown = require('./marketing/offer-price').pollOfferOf(order.offer);   // marketing (Q5): the order screen's «Descuento», never the offer id · pure state machine (payment-poll-state.js, unit-tested)
    // Scheduled Orders (§B.4 / R2-#4): a paid-and-HELD order (or one mid-release) is confirmed but NOT
    // cooking. Distinct scheduled_paid carrying scheduled_for (no token) → "programado para <slot>".
    if (state === 'scheduled_paid') {
      return res.status(200).json({ ok: true, state: 'scheduled_paid', scheduled_for: order.scheduled_for || null, tracking_token: null,
        total_cents: Number.isFinite(order.total_cents) ? order.total_cents : null, redemption: redeemSummary, ...(offerShown ? { offer: offerShown } : {}) });
    }
    // Paid-after-close AUTO-REFUND: distinct terminal state so the return page shows the honest
    // "te reembolsamos L{total}" screen (not the generic "cancelled"). blocked_reason is the guard's sentinel.
    if (state === 'closed_refunded') {
      return res.status(200).json({ ok: true, state: 'closed_refunded', refunded_total_cents: Number.isFinite(order.total_cents) ? order.total_cents : null });
    }

    return res.status(200).json({ ok: true, state, tracking_token: state === 'paid' ? (order.tracking_token || null) : null,
      total_cents: state === 'paid' ? (Number.isFinite(order.total_cents) ? order.total_cents : null) : null,
      redemption: state === 'paid' ? redeemSummary : null, ...(state === 'paid' && offerShown ? { offer: offerShown } : {}) });
  }
);

// ============================================================
// claimPrefill — Track A: token-gated name+phone lookup for the profile-claim soft-fill
// ============================================================
//
// The tracker's "Crear mi perfil" deep-links to the order form with ?claim=<order_id>#t=<tracking_token>
// (token in the URL FRAGMENT — never sent to servers/Referer/logs; MF1). The order form POSTs {order_id,
// token} here to soft-fill the create-profile sheet with the just-ordered customer's OWN name+phone (one tap
// → OTP, no re-type). Capability = the tracking_token, which is bound to exactly ONE order: we return the
// phone ONLY when order_tracking/{token}.order_id STRICTLY equals the requested order_id. Read-only, returns
// NO other PII (no address/items/uid), per-IP throttled (MF3 — this returns phone PII), and account creation
// stays OTP-gated so a leaked token can't hijack. Money path untouched.
exports.claimPrefill = onRequest(
  { region: 'us-central1', cors: true, timeoutSeconds: 10, memory: '256MiB', maxInstances: 5 },
  async (req, res) => {
    // MF-A: POST-only, and read {order_id, token} from the JSON BODY ONLY. A query-string token would
    // reintroduce the exact URL / access-log leak the fragment transport (MF1) exists to prevent.
    if (req.method !== 'POST') { res.set('Allow', 'POST'); return res.status(405).json({ error: 'Method Not Allowed' }); }
    const orderId = String((req.body && req.body.order_id) || '').trim();
    const token = String((req.body && req.body.token) || '').trim();
    // Missing/malformed order_id → 403 (no info). Token must be present + RTDB-path-safe (real tokens are 12
    // alphanumerics) so `order_tracking/{token}` can never be a path-injection.
    const db = getDatabase();
    // MF-B (R2) — throttle per-TOKEN, not per-IP. On Cloud Run the Functions Framework enables `trust proxy`,
    // so req.ip resolves to the client-APPENDED left-most X-Forwarded-For (spoofable) — an IP key is bypassable
    // by rotating the header. The tracking_token is the spoof-PROOF capability, and the real abuse is repeated
    // pulls of ONE leaked link's phone → a per-token cap limits that directly, independent of IP spoofability.
    // checkRateLimit hashes the key (the token never sits in rate_limits in the clear). BEFORE the DB read.
    // An empty token → checkRateLimit no-ops (allowed) → the core 403s it (missing token).
    const rl = await checkRateLimit(db, 'claim_token', token, RATE_LIMIT_BUCKETS.claim_token);
    if (!rl.allowed) { res.set('Retry-After', String(rl.retryAfterSec)); return res.status(429).json({ error: 'Too Many Requests' }); }
    // Validation + token↔order STRICT bind + phone lookup — pure core (claim-prefill.js), emulator-tested.
    const r = await claimPrefillCore(db, orderId, token);
    return res.status(r.status).json(r.body);
  }
);

// ============================================================
// claimOrder — retro-credit a guest order's loyalty earn on profile-claim (MONEY-PATH)
// ============================================================
//
// After creating a profile from a Track A claim card / deep-link, the client calls this with the new ID
// token + { order_id, token? } to bind THAT ONE guest order to the uid and credit its earn. Token is OPTIONAL
// (success-card scheduled orders have no tracking_token) — the PHONE-MATCH is the required gate. Auth here
// (verified customer ID token → uid, tombstone guard); the token↔order bind / phone-match / atomic bind /
// credit live in the pure claim-order.js core (emulator-tested). Grants loyalty points → money-gated.
exports.claimOrder = onRequest(
  { region: 'us-central1', cors: true, timeoutSeconds: 10, memory: '256MiB', maxInstances: 5 },
  async (req, res) => {
    if (req.method !== 'POST') { res.set('Allow', 'POST'); return res.status(405).json({ error: 'Method Not Allowed' }); }
    // Auth: a VERIFIED customer ID token (never a body-supplied uid). Mirrors the attribution guards.
    const idTok = req.get('x-firebase-id-token');
    if (!idTok) return res.status(401).json({ error: 'unauthorized' });
    let uid = null;
    try {
      const dec = await getAuth().verifyIdToken(idTok);
      if (!dec || dec.customer !== true || !dec.uid) return res.status(401).json({ error: 'unauthorized' });
      uid = dec.uid;
    } catch (_) { return res.status(401).json({ error: 'unauthorized' }); }
    const db = getDatabase();
    // H10 durability: a tombstoned (deleted) uid never binds/earns.
    if ((await db.ref('deleted_uids/' + uid).get()).exists()) return res.status(403).json({ error: 'forbidden' });
    const orderId = String((req.body && req.body.order_id) || '').trim();
    const token = String((req.body && req.body.token) || '').trim();
    // Rate-limit: per-UID ALWAYS (guards the tokenless order_id-enumeration path); per-TOKEN when presented.
    const ru = await checkRateLimit(db, 'claim_uid', uid, RATE_LIMIT_BUCKETS.claim_uid);
    if (!ru.allowed) { res.set('Retry-After', String(ru.retryAfterSec)); return res.status(429).json({ error: 'Too Many Requests' }); }
    if (token) {
      const rt = await checkRateLimit(db, 'claim_token', token, RATE_LIMIT_BUCKETS.claim_token);
      if (!rt.allowed) { res.set('Retry-After', String(rt.retryAfterSec)); return res.status(429).json({ error: 'Too Many Requests' }); }
    }
    const r = await claimOrderCore(db, { uid, orderId, token: token || null, now: Date.now() });
    return res.status(r.status).json(r.body);
  }
);

// ============================================================
// sweepStalePending — Stage 4 sub-stage 3: capture/abandon backstop (~5 min)
// ============================================================
//
// Recovers orders the live nudge missed: confirms ones with a recorded payment_uuid
// (or a stuck capturing claim) past the confirm TTL; abandons ones with no usable
// payment_uuid past the abandon TTL (the PixelPay auth has expired — no money moved,
// a *missed order* not a *lost charge*). See PAYMENT-PLAN §G + classifySweepCandidate.
/* d4c2b:begin */
/* 1D D4-c2b — THE IDENTITY INTEGRITY MONITOR (PLAN-D4c2b rev 14): alert-only, off every request path. Every 15 min it
   checks each enumerated restaurant's ACTIVE binding against c2a's evidence and audits every activation generation since the
   boundary, in read-only transactions, paced and budgeted; its only writes are catalog_integrity/{rid} (RTDB). Own
   instance (maxInstances 1, concurrency 1), NO platform retry (the next run is the retry), 512 MiB, 300 s. This block is
   additive; tools/d4c2b-inverse.js removes exactly it (the index.js guards fold it away before comparing). */
const IIM = require('./catalog/identity-integrity-monitor');
exports.verifyIdentityIntegrity = onSchedule(
  { schedule: IIM.INTEGRITY_SCHEDULE, region: 'us-central1', timeoutSeconds: IIM.INTEGRITY_TIMEOUT_S, memory: IIM.INTEGRITY_MEMORY,
    maxInstances: 1, concurrency: 1, retryCount: 0 },
  async () => {
    try {
      // the monitor's OWN bounded reader: one limited query, its cost reserved before it is issued (never an unrestricted listDocuments)
      await IIM.createIdentityIntegrityMonitor({ db: getFirestore(), rtdb: getDatabase() }).run({ listIds: IIM.makeBoundedRegistryReader(getFirestore()) });
    } catch (e) {
      console.error('identity_integrity_failed', (e && e.message) || String(e));
    }
  },
);
/* d4c2b:end */
/* ── 1D D4 — THE REGISTRY INTEGRITY SWEEP ────────────────────────────────────────────────────
   The durable half of the self-heal. The writer guard in ensureIdentity repairs an orphan that a
   write happens to touch; this reaches the ones nothing touches — an object served id-less generates
   no lookup and no write, so traffic-driven repair never visits it at all.
   Hourly rather than by the minute: this is corruption that should not occur, not a queue. Off the
   order path entirely, idempotent, and it only ever writes a MISSING reverse row — it never mints,
   never retires, and refuses to arbitrate between two live ids claiming one key. */
exports.sweepIdentityRegistry = onSchedule(
  { schedule: 'every 60 minutes', region: 'us-central1', timeoutSeconds: 300, memory: '256MiB' },
  async () => {
    try {
      await sweepAllIdentityIntegrity(getFirestore(), ['x_pizza', 'la_musa']);
    } catch (e) {
      // A failed sweep is retryable by its own schedule and must never page: it repairs an
      // inconsistency nothing on the order path reads.
      console.error('identity_sweep_failed', (e && e.message) || String(e));
    }
  },
);

/* ── Portal 1D · D4-a — THE CONTEXT WRITER'S TWO INVOKERS (plan rev 9 step 8, owner option B) ────────
   Neither is in the publish path: catalog-publish.js is untouched, so publish/rollback outcomes, the
   lease, response timing and alarms are today's by construction. Both run the SAME bounded, fenced,
   idempotent writer, which reads the authoritative pointer itself.
   🔴 PROMPTNESS — a wake-up on every legacy mirror write. The event's payload is never trusted: an
   out-of-order, duplicated or stale event just makes the writer write the CURRENT activation's context
   (fenced). It writes a different path, so it cannot re-trigger itself. No platform retry, like every
   other trigger here: the reconciler IS the retry. maxInstances caps a burst of mirror writes.
   🔴 COMPLETENESS — a scheduled reconciler over EVERY restaurant, enumerated by the brand-agnostic
   registry reader, never a list: a third restaurant is covered with no code change. Overlapping
   invocations are PERMITTED (maxInstances is not mutual exclusion); the fence + idempotence make
   overlap harmless, and every invocation is bounded (parallelism cap, writer deadline, a function
   timeout below the interval). A failure raises no existing alarm. */
exports.writeCatalogContextOnMirror = onValueWritten(
  { ref: '/catalog_snapshot/{rid}', region: 'us-central1', timeoutSeconds: 60, memory: '256MiB', maxInstances: 3 },
  async (event) => {
    try {
      await contextWriter().writeActiveContext(event.params.rid);
    } catch (e) {
      console.error('context_write_trigger_failed', (e && e.message) || String(e));
    }
  },
);

exports.reconcileCatalogContexts = onSchedule(
  { schedule: CONTEXT_RECONCILE_INTERVAL, region: 'us-central1', timeoutSeconds: CONTEXT_RECONCILE_TIMEOUT_S, memory: '256MiB', maxInstances: 1 },
  async () => {
    try {
      await contextWriter().reconcile({ listIds: makeFirestoreRegistryReader(getFirestore()) });
    } catch (e) {
      console.error('context_reconcile_failed', (e && e.message) || String(e));
    }
  },
);

// 1D D4-c1 — a NEW, separate identity-only trigger on the same mirror path: its own invocation, instances, timeout and
// memory, NO platform retry. It establishes the record for the version NAMED in the written mirror value (45 s deadline).
// writeCatalogContextOnMirror above is byte-unchanged.
exports.writeIdentityRecordOnMirror = onValueWritten(
  { ref: '/catalog_snapshot/{rid}', region: 'us-central1', timeoutSeconds: IDENTITY_TRIGGER_TIMEOUT_S, memory: '256MiB', maxInstances: 3 },
  async (event) => {
    try {
      const after = event && event.data && event.data.after;
      const value = after && typeof after.val === 'function' ? after.val() : null;
      await identityWriter().onMirrorWritten(event.params.rid, value, { deadlineMs: IDENTITY_TRIGGER_DEADLINE_MS });
    } catch (e) {
      console.error('identity_record_trigger_failed', (e && e.message) || String(e));
    }
  },
);

exports.reconcileIdentityRecords = onSchedule(
  { schedule: IDENTITY_RECONCILE_INTERVAL, region: 'us-central1', timeoutSeconds: IDENTITY_RECONCILE_TIMEOUT_S, memory: '256MiB', maxInstances: 1 },
  async () => {
    try {
      await identityWriter().reconcile({ listIds: makeFirestoreRegistryReader(getFirestore()) });
    } catch (e) {
      console.error('identity_reconcile_failed', (e && e.message) || String(e));
    }
  },
);

exports.verifyIdentityRecords = onSchedule(
  { schedule: IDENTITY_VERIFY_INTERVAL, region: 'us-central1', timeoutSeconds: IDENTITY_VERIFY_TIMEOUT_S, memory: '256MiB', maxInstances: 1 },
  async () => {
    try {
      await identityVerifier().verify({ listIds: makeFirestoreRegistryReader(getFirestore()) });
    } catch (e) {
      console.error('identity_verify_failed', (e && e.message) || String(e));
    }
  },
);

exports.sweepStalePending = onSchedule(
  { schedule: 'every 5 minutes', region: 'us-central1', timeoutSeconds: 300, memory: '256MiB' },
  async () => {
    const db = getDatabase();
    const now = Date.now();
    const GRACE_MS = 15 * 60 * 1000; const SX = require('./payments/sweep-exit');   // PixelPay retries the callback 3x/15min after expiry; SX = pending-sweep r3 (the window + the ONE exit: D1 discard or park; same line: index.js positions are pinned)
    const RESOLVE_STALE_MS = 10 * 60 * 1000;   // recover a CRASHED resolve: >> the 60s fn timeout so an in-flight resolve is never reverted
    const PAID_STRAND_GRACE_MS = 20 * 60 * 1000;   // N2: a paid order still unrecovered after 20min of re-drives → flag a human
    const snap = await db.ref('orders').orderByChild('status').equalTo('pending_payment').once('value');
    const orders = snap.val() || {};
    let flagged = 0, left = 0, recovered = 0;

    for (const orderId of Object.keys(orders)) {
      const order = orders[orderId]; if (require('./payments/sdk/flow').isSdkOrder(order)) continue;
      if (order.payment_method !== 'online') continue;
      // [rev-5 D / R2-#2] Phase-aware recovery for a CRASHED resolve. Pre-side-effect stale → revert to
      // manual_reconciliation (safe, no money moved); post-side-effect stale → manual_review + alert, NEVER
      // back to re-resolvable (a 2nd resolver could re-void). CAS on the claim_id so a live resolve is untouched.
      if (MR.isResolving(order.payment_status)) {
        await recoverStaleResolve(resolveDeps(db), orderId, order, now, RESOLVE_STALE_MS); // [D] phase-aware CAS recovery
        continue;
      }
      if (MR.isStatusChangeClosedToAutomation(order.payment_status)) { await require('./payments/manual-aging').noteManualAging(db, { orderId, order, now, alert: (k, d) => paymentAlert(db, k, d) }); continue; } // skip terminal / manual_reconciliation · R2 (pending-sweep): a person's queue ≥ 48 h ⇒ one dispatcher alert per HN day, never a change
      const attempt = order.active_attempt_id
        ? (await db.ref(`payment_attempts/${order.active_attempt_id}`).once('value')).val()
        : null;
      const toPerson = async (reason) => { try { const r = await SX.exitPastWindow(db, { orderId, order, now, reason }); if (r === 'noop') left++; else flagged++; } catch (e) { console.error('sweep: exit failed', e && e.message); } }; if (!attempt) { if (SX.pastWindow(order, null, now)) await toPerson('sweep_unclassified', 'hosted_unclassified_pending', false); else left++; continue; } if (attempt.status === 'capturing' || attempt.status === 'capture_unverified') { if (await escalateStaleCapture(confirmDeps(db), { orderId, attemptId: order.active_attempt_id, now })) flagged++; else left++; continue; }   // a lost/crashed SDK capture → durable manual escalation (never re-captured, never declined)   // pending-sweep r3: toPerson = ONE exit (D1 discard, else park; no ids in the log)
      if (attempt.hosted_state === 'paid') {
        // N2: a paid hosted attempt whose ORDER is still pending_payment (not confirmed/materialized) is STRANDED
        // — the webhook captured the money but confirmAndMaterialize threw before the confirm-claim committed →
        // captured money, no KDS, no notify. RE-DRIVE the IDEMPOTENT confirmAndMaterialize (routes through every
        // guard: confirm-claim, paid-after-close hold, F3 duplicate hold) instead of skipping. A genuinely-done
        // paid order (confirmed/materialized) is untouched. Bounded: still stranded past PAID_STRAND_GRACE_MS →
        // manual_reconciliation + dispatcher alert (a human resolves it). Fail-open throughout (never break the sweep).
        if (!N2.isPaidStranded(order)) { left++; continue; }   // paid + confirmed/materialized → genuinely done (unchanged)
        try {
          await confirmAndMaterialize(confirmDeps(db), { orderId, attemptId: order.active_attempt_id, now, trackingToken: generateTrackingToken() });
        } catch (e) { console.warn(`sweep: paid-strand re-drive failed for ${orderId}: ${e && e.message}`); }
        try {
          const after = (await db.ref(`orders/${orderId}`).once('value')).val() || order;
          const dec = N2.postRedrivePaidStrand(after, now, PAID_STRAND_GRACE_MS);
          if (dec.outcome === 'recovered') {
            if (Number.isFinite(after.paid_strand_seen_at)) await db.ref(`orders/${orderId}/paid_strand_seen_at`).remove();   // clear so a later re-strand re-stamps fresh
            recovered++;
          } else if (dec.outcome === 'stamp') {
            await db.ref(`orders/${orderId}/paid_strand_seen_at`).set(now);   // first detection → start the grace clock
            left++;
          } else if (dec.outcome === 'flag') {
            await db.ref(`orders/${orderId}`).update({ payment_status: 'manual_reconciliation', blocked_reason: 'paid_strand_unrecovered' });
            await holdRedemptionForManual(db, { orderId, order, now, alert: (k, d) => paymentAlert(db, k, d) });   // REVISE (parity with the stale-hosted flag :1908): secure the reward as held_paid (idempotent; no-op if non-redeemed); a race that already freed it → reward_hold_lost_possibly_paid alert, never a silent mint
            await db.ref(`dispatcher_alerts/paid_strand_${orderId}`).set({ order_id: orderId, restaurant_id: after.restaurant_id || null, at: now, kind: 'paid_strand' });
            await paymentAlert(db, 'paid_strand_unrecovered', { orderId, total: order.total || null });
            flagged++;
          } else { left++; }   // leave — within grace, re-drive again next sweep
        } catch (e) { console.warn(`sweep: paid-strand post-redrive handling failed for ${orderId}: ${e && e.message}`); left++; }
        continue;
      }

      // Hosted: a checkout is payable until hosted_expires_at. Past expiry + the callback-retry
      // grace with no paid callback is AMBIGUOUS (paid-but-lost is possible; no uuid to query) →
      // manual_reconciliation, NEVER failed (I6). Within the window → leave (live flow may finish).
      if (attempt.hosted_state === 'creating' || attempt.hosted_state === 'created') {
        const expires = Number(attempt.hosted_expires_at) || 0;
        if (expires && now > expires + GRACE_MS) {
          // [B] stale hosted (an ISSUED checkout, POSSIBLY paid — D2) → a person: ONE guarded park (payments/sweep-exit.js parkForPerson):
          // manual_reconciliation + sweep_park { reason }. The hold stays safe while parked (sweepStaleReservations never releases an ambiguous
          // hold); Central lists it at once; reconcilePayments re-raises it daily. No PixelPay lookup can prove it unpaid today (PLAN r3 §2).
          await toPerson('stale_no_callback', 'hosted_stale_no_callback', true);
          // pending-sweep r3 (owner 11-19): L3 a creating/created attempt with NO expiry, and L4 any other state (failed_create, …), past the window:
          // PROVABLY never issued over the order's FULL attempt history (D1) → discarded as «Descartar»; anything else → parked (rule 17).
          // Inside the window they are left for the live flow, as before. L1 (no attempt record) takes the same exit on the line above.
        } else if (!expires && SX.pastWindow(order, attempt, now)) { await toPerson('sweep_unclassified', 'hosted_unclassified_pending', true); } else { left++; }
      } else if (SX.pastWindow(order, attempt, now)) { await toPerson('sweep_unclassified', 'hosted_unclassified_pending', true); } else { left++; }
    }
    // [A — ledger atomicity] heal any durable ledger-repair records (a cancel whose earn-clawback/redemption-
    // reversal failed): re-run both reversals (idempotent), clear when consistent. Fail-open — never breaks the sweep.
    let repair = { healed: 0, pending: 0 };
    try { repair = await retryRewardLedgerRepair({ db, alert: (k, d) => paymentAlert(db, k, d) }, { now }); }
    catch (e) { console.error('sweepStalePending: ledger-repair retry failed', e && e.message); } try { await require('./extra-payment-repair').repairPendingExtraPayments({ db, now }); } catch (e) { console.warn('sweepStalePending: extra-payment repair failed', e && e.message); }
    console.log(`sweepStalePending: manual_flagged=${flagged} left=${left} paid_strand_recovered=${recovered} ledger_healed=${repair.healed} ledger_pending=${repair.pending}`);
  }
); const SDK_PAY_FUNCTIONS = require('./payments/sdk/functions'); exports.sweepSdkPayments = SDK_PAY_FUNCTIONS.sweepSdkPayments; exports.settleSdkOnStatus = SDK_PAY_FUNCTIONS.settleSdkOnStatus; for (const k of SDK_PAY_FUNCTIONS.ENDPOINT_EXPORTS) exports[k] = SDK_PAY_FUNCTIONS[k]; require('./payments/sdk/deps').setSdkGoLive((db, orderId) => { const { voidOrRefund, client, ...sdkConfirm } = confirmDeps(db); return confirmAndMaterialize(sdkConfirm, { orderId, attemptId: null, now: Date.now(), trackingToken: generateTrackingToken(), sdkGoLive: true }); });

// ============================================================
// resetItemAvailability — KDS Phase 2b: end-of-business-day availability auto-reset
// ============================================================
//
// Every 30 min (Tegucigalpa clock), returns each restaurant's sold-out ("86'd") items to available WHILE
// CLOSED, once per America/Tegucigalpa calendar date (Square's default; see availability-reset.js
// "CALENDAR-DAY SEMANTICS"). Logic lives in ./availability-reset.js (unit-tested with an injected clock, and
// against the real RTDB emulator — test/availability-reset.emulator.test.js). ISOLATION: reads/writes ONLY item_availability + availability_reset_marker under
// /restaurants/{rid}; only WIDENS (sold-out → available); a crashed partial run self-heals on the next tick.
// R4: the cutoff is the RTDB server-time started_at (ServerValue.TIMESTAMP, read back), never Date.now().
exports.resetItemAvailability = onSchedule(
  { schedule: 'every 30 minutes', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 300, memory: '256MiB' },
  async () => {
    const { runAvailabilityReset } = require('./availability-reset');
    // Config parsed INSIDE the handler (never module top-level) with a local try/catch + default, so a bad
    // env var can't break the co-resident HTTPS/payment/sweep functions at cold start.
    let restaurants;
    try {
      const raw = process.env.AVAILABILITY_RESET_RESTAURANTS;
      const parsed = raw ? JSON.parse(raw) : null;
      restaurants = Array.isArray(parsed) && parsed.every((x) => typeof x === 'string') ? parsed : undefined;
    } catch (e) {
      console.error('resetItemAvailability: bad AVAILABILITY_RESET_RESTAURANTS — using default', e.message);
      restaurants = undefined;
    }
    // now = wall clock (closed-gate + marker date); the server-time cutoff comes from ServerValue.TIMESTAMP.
    const results = await runAvailabilityReset({ db: getDatabase(), ServerValue, now: Date.now(), restaurants });
    // Per-restaurant outcome on EVERY tick (incl. already_done / newer_marker / skipped:<reason>) — the
    // result used to be discarded, so prod could not tell "nothing stale" from "never ran".
    const { outcomeLogLines } = require('./availability-reset');
    for (const line of outcomeLogLines(results)) console.log(line);
  }
);

// ============================================================
// driverFreshnessMonitor — Driver Tracking C1: the missing safety net. A scheduled sweep (~every 1 min,
// America/Tegucigalpa) that alarms dispatch when an ON-SHIFT driver's phone goes dark — a freeze, revoked
// permission, or dead battery that dispatch would otherwise catch only by staring at pins.
//
// Freshness = drivers/<uid>/last_ping (SERVER-received ServerValue.TIMESTAMP — the same field dispatch
// stales pins on, clock-consistent with Date.now(); NOT last_location_ts, which is device GPS-fix time).
// Dispatch already ambers a pin at 90s; this ALARM sits higher (config default 180s) so it fires on genuine
// freezes, not routine GPS gaps. Threshold = config/driver_freshness_alert_sec (tunable WITHOUT a redeploy).
//
// Alerts are KEYED at dispatcher_alerts/driver_stale_<uid> (the existing floating-alerts channel), so the
// pure reconcile core (driver-freshness.js) raises exactly ONE alert per silence episode (no per-tick storm),
// auto-clears on recovery / clock-off / disappearance, and never touches other alert types. Off-shift drivers
// never alert. Needs NO env (RTDB reads + an alert write). Fail-safe: any read failure skips the tick (no writes).
exports.driverFreshnessMonitor = onSchedule(
  { schedule: 'every 1 minutes', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 120, memory: '256MiB' },
  async () => {
    const db = getDatabase();
    const now = Date.now();

    // Threshold from config (tunable without a redeploy); default 180s. Fail-safe to the default on any issue.
    let thresholdSec = 180;
    try {
      const v = (await db.ref('config/driver_freshness_alert_sec').once('value')).val();
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) thresholdSec = v;
    } catch (e) {
      console.warn('driverFreshnessMonitor: config read failed, using default 180s', e.message);
    }

    let drivers, existingAlerts;
    try {
      const [dSnap, aSnap] = await Promise.all([
        db.ref('drivers').once('value'),
        db.ref('dispatcher_alerts').once('value'),
      ]);
      drivers = dSnap.val() || {};
      existingAlerts = aSnap.val() || {};
    } catch (e) {
      console.error('driverFreshnessMonitor: read failed, skipping tick', e.message);
      return;   // fail-safe: no reads ⇒ no writes
    }

    const keyed = computeFreshnessAlerts({
      drivers, existingAlerts, now, thresholdMs: thresholdSec * 1000, createdAt: ServerValue.TIMESTAMP,
    });
    const keys = Object.keys(keyed);
    if (keys.length === 0) return;

    const updates = {};
    for (const k of keys) updates[`dispatcher_alerts/${k}`] = keyed[k];
    const raised = keys.filter((k) => keyed[k] !== null).length;
    try {
      await db.ref().update(updates);
      console.log(`driverFreshnessMonitor: ${raised} raised, ${keys.length - raised} cleared (threshold ${thresholdSec}s)`);
    } catch (e) {
      console.error('driverFreshnessMonitor: alert write failed', e.message);
    }
  }
);

// ============================================================
// reconcilePayments — Stage 4 sub-stage 3: daily invariant audit (backstop)
// ============================================================
//
// RTDB-internal money-safety audit → dispatcher alerts. (A full PixelPay-ledger
// cross-check needs a list/ledger API the SDK doesn't expose; this catches the
// states we CAN see: aged manual_reconciliation / refund_pending / capturing,
// confirmed-online-without-a-captured-attempt.) The inline guards in §B are the
// primary controls; this is the safety net.
exports.reconcilePayments = onSchedule(
  { schedule: 'every 24 hours', region: 'us-central1', timeoutSeconds: 300, memory: '256MiB' },
  async () => {
    const db = getDatabase();
    const now = Date.now();
    const [ordersSnap, attemptsSnap] = await Promise.all([
      db.ref('orders').once('value'),
      db.ref('payment_attempts').once('value')
    ]);
    const orders = ordersSnap.val() || {};
    const attempts = attemptsSnap.val() || {};
    const breaches = [];

    for (const orderId of Object.keys(orders)) {
      const o = orders[orderId]; if (require('./payments/sdk/flow').isSdkOrder(o)) continue;
      // [B.10] Phase-aware recovery for a stale resolving_action='cancel' claim (ANY method — a crashed cancel;
      // checked BEFORE the online-only filter since cash cancels can strand a claim too). Full order scan is the
      // only place these live claims are reachable (they aren't pending_payment). CAS on cancel_claim_id.
      if (o.resolving_action === 'cancel') {
        await recoverStaleCancel({ db, alert: (k, d) => paymentAlert(db, k, d) }, orderId, o, now, 6 * 3600 * 1000);
        continue;                                                      // mid-cancel — skip the payment breach-checks
      }
      // Scheduled Orders (§E / R1-#7,#14): a held (scheduled/releasing) order is LEGITIMATE until its
      // release_at — NEVER flag it by charged_at age. Only alert when it's genuinely overdue: past
      // release_at+SLA (still unreleased) or past scheduled_for+grace (never served, capture-now liability).
      if (o.status === 'scheduled' || o.status === 'releasing') {
        const ov = SCHED.scheduledOverdue(o, now);
        if (ov.overdue) breaches.push({ orderId, kind: ov.kind });
        if (!require('./alert-prune').unresolvedMoney(o)) continue;   // Codex #211 P2-4: an unresolved money state is never exempt — it meets the aged rules below
      }
      if (o.payment_method !== 'online' && o.payment_status !== 'manual_review') continue;   // owner 11-19: a review (cash-labelled too) gets its daily reminder
      const a = o.active_attempt_id ? attempts[o.active_attempt_id] : null;
      // I2: a confirmed online order must have a VERIFIED payment — a verified hosted callback
      // (hosted_callback_verified) or, for legacy auth+capture orders, a captured attempt.
      if (o.payment_status === 'confirmed' && !(a && (a.hosted_callback_verified || a.status === 'captured' || a.capture_verified))) {
        breaches.push({ orderId, kind: 'confirmed_without_verified_payment' });
      }
      // Aged operator-queue states.
      const age = now - (Number(o.charged_at || o.created_at) || now);
      if (o.payment_status === 'manual_reconciliation' && age > 6 * 3600 * 1000) breaches.push({ orderId, kind: 'aged_manual_reconciliation' }); if (o.payment_status === 'manual_review' && age > 6 * 3600 * 1000 && !(await require('./payments/review-attest').isClosed(db, orderId))) breaches.push({ orderId, kind: 'aged_manual_review' });   // + cancel-park option A: a parked (manual_review) order is re-raised daily
      if (o.payment_status === 'refund_pending' && age > 6 * 3600 * 1000) breaches.push({ orderId, kind: 'aged_refund_pending' });
      if (MR.isResolving(o.payment_status) && (now - (Number(o.resolving_claimed_at) || 0)) > 6 * 3600 * 1000) breaches.push({ orderId, kind: 'aged_resolving' }); // [D] sweep-recovery backstop

    }
    // Stuck claims never recovered: legacy capturing (crash mid-capture) or hosted creating
    // (crashed after the create-claim but the checkout/callback never resolved).
    for (const id of Object.keys(attempts)) {
      const a = attempts[id];
      if (a.status === 'capturing' && now - (Number(a.capturing_started_at) || now) > 3600 * 1000) {
        breaches.push({ attemptId: id, orderId: a.order_id, kind: 'stuck_capturing' });
      }
      if (a.hosted_state === 'creating' && now - (Number(a.hosted_created_at) || now) > 3600 * 1000) {
        breaches.push({ attemptId: id, orderId: a.order_id, kind: 'stuck_creating' });
      }
    }

    if (breaches.length) {
      console.warn('reconcilePayments: breaches', JSON.stringify(breaches));
      await paymentAlert(db, 'reconcile_breaches', { count: breaches.length, breaches: breaches.slice(0, 50) });
    } else {
      console.log('reconcilePayments: no breaches');
    }

    // Task 8 — auto-dismiss STALE dispatcher alerts: an order-scoped alert whose referenced orders are all
    // resolved (cancelled/refunded/gone) no longer needs attention. Best-effort + idempotent. The breach
    // alert just pushed references currently-breaching (still-flagged) orders → it is never pruned. Only
    // detail-referenced alerts are touched (keyed factura_/reward_ alerts have their own clearing).
    try {
      const alerts = (await db.ref('dispatcher_alerts').once('value')).val() || {};
      const stale = alertsToPrune(alerts, orders);
      if (stale.length) {
        const updates = {};
        for (const k of stale) updates[`dispatcher_alerts/${k}`] = null;
        await db.ref().update(updates);
        console.log(`reconcilePayments: auto-dismissed ${stale.length} stale dispatcher alert(s)`);
      }
    } catch (e) { console.error('reconcilePayments: alert prune failed', e && e.message); }

    // ── Rewards Phase B1: reconcile redemption reservations (money-safety backstops) ──
    // (1) release ABANDONED holds — online past hosted_expires_at, cash orphan/cancelled (sweepStaleReservations);
    // (2) consume-recovery — holds stuck 'reserved' on an order that already materialized/delivered/completed
    // (orders/* and user_rewards/* are NOT one atomic write, so a failed primary consume must be caught here).
    // Both are idempotent + fail-open; alert on aged/audited so a human sees a persistent stuck hold.
    try {
      // Order matters (belt-and-suspenders — the online-release branch is now self-guarding anyway):
      // realize paid-but-consume-failed holds FIRST, THEN release genuinely-abandoned ones.
      const rec = await sweepConsumeRecovery(db, { now });
      const rel = await sweepStaleReservations(db, { now });
      if (rel.audited.length || rec.aged.length) {
        await paymentAlert(db, 'redemption_sweep', { released: rel.released.length, audited: rel.audited.slice(0, 20), consume_recovered: rec.consumed.length, aged: rec.aged.slice(0, 20) });
      }
      if (rel.released.length || rec.consumed.length) console.log(`reconcilePayments: redemption sweep — released ${rel.released.length}, consume-recovered ${rec.consumed.length}`);
    } catch (e) { console.error('reconcilePayments: redemption sweep failed', e && e.message); }
    /* h0:begin reconcile-daily */
    // PLAN-H0 — the daily full pass over the maps loaded above (no new enumeration read), budgeted against the REMAINING
    // invocation time and in its own error boundary, so it can never prevent the reconciliation work above.
    try {
      const h0 = await H0.dailyPass(db, { orders, attempts, invocationStartedAt: now, now });
      console.log(`reconcilePayments: superseded-capture daily — visited ${h0.visited}/${h0.total}, alerted ${h0.alerted}, redelivered ${h0.redelivered}${h0.outOfTime ? ' (budget reached; continues next run)' : ''}`);
    } catch (e) { console.error('reconcilePayments: superseded-capture daily pass failed', e && e.message); }
    /* h0:end reconcile-daily */
  }
);

/* h0:begin sweep-fn */
// ============================================================
// detectSupersededCaptures — PLAN-H0: the frequent detective sweep (every 10 min)
// ============================================================
// Card money the order does not account for (a capture on a rotated-away attempt) and reversals whose outcome is
// uncertain are surfaced to staff as durable dispatcher alerts; nothing here moves money. Cursor-paged over the indexed
// recent attempts (paid_at / uncertain_at), then the outstanding work items. The daily full pass runs at the end of
// reconcilePayments. See superseded-capture.js.
exports.detectSupersededCaptures = onSchedule(
  { schedule: 'every 10 minutes', region: 'us-central1', timeoutSeconds: 120, memory: '256MiB' },
  async () => {
    const db = getDatabase();
    const r = await H0.frequentPass(db, { now: Date.now() });
    console.log(`detectSupersededCaptures: paid ${r.paid}, uncertain ${r.uncertain}, items ${r.items}`);
  }
);
/* h0:end sweep-fn */

// ============================================================
// resolveManualReconciliation — Stage 4 sub-stage 3: audited manual resolver
// ============================================================
//
// Dispatcher-triggered resolution of a `manual_reconciliation` order (paid-but-
// lost-capture-response). NEVER raw DB editing — actions are audited.
//   action 'materialize' → ledger-verified paid: confirm + materialize the order.
//   action 'refund'      → void/refund the payment, close the order failed.
//   action 'keep'        → leave queued (no-op; for re-checking later).
//   action 'abandon'     → dispatcher verified NO charge on the PixelPay portal: a
//                          missed order, not a lost charge. Terminal — clears the queue.
//                          Refused if a payment_uuid is recorded (real charge → refund).
// Auth: RECON_SECRET (server) OR a dispatcher Firebase ID token (the dashboard
// Pedidos view). Records an audit entry keyed by the verified actor.
// Deps for the extracted manual-resolve money state machine (resolve-manual.js) — mirrors confirmDeps.
function resolveDeps(db) {
  return {
    db,
    client: pixelpayClient,
    buildMaterializeUpdates,
    restaurant: RESTAURANT,
    hubFor: (rid) => hubForFresh(db, rid),   // brand-agnostic server r3 §E: a pre-snapshot order's hub = its own identity's
    genToken: generateTrackingToken,
    getIdentity: getRestaurantIdentity,   // paid-after-close re-check at manual materialize (Codex-on-diff)
    /* 🔴 THE SAME GRACE READER THE CONFIRM PATH USES. materialize-guard falls back to a hardcoded 15
       when this dep is absent, and confirmDeps supplied the configured reader while this factory did
       not — so the two callers of one "shared" decision read different inputs. At 20 minutes past
       close with a configured grace of 30, the dispatcher path required a refund while the automatic
       path permitted materialization. Inert today (config/order_grace_minutes is unset in production,
       so both resolve to 15) but a shared head that reads different inputs is not shared. */
    getGraceMinutes,
    alert: (kind, detail) => paymentAlert(db, kind, detail),
    sanitizeText,
    serverTimestamp: ServerValue.TIMESTAMP,
  };
}

// Deps for the universal dispatcher-cancel core (cancel-order-core.js).
function cancelDeps(db) {
  return {
    db,
    client: pixelpayClient,     // voidOrRefund needs the PixelPay client
    voidOrRefund,               // shared void helper (honors the pre-void markSideEffectStarted hook)
    alert: (kind, detail) => paymentAlert(db, kind, detail),
    serverTimestamp: ServerValue.TIMESTAMP,
  };
}

exports.resolveManualReconciliation = onRequest(
  { region: 'us-central1', cors: true, timeoutSeconds: 60, memory: '256MiB', maxInstances: 5 },
  async (req, res) => {
    if (req.method !== 'POST') { res.set('Allow', 'POST'); return res.status(405).json({ error: 'Method Not Allowed' }); }
    // DISPATCHER-ONLY money action (can materialize an order or trigger a void/refund).
    // Gated by authorizeDispatcherAction: the server-only RECON_SECRET, or a verified
    // dispatcher's Firebase ID token — NEVER the public order-intake secret (MAKE_SECRET).
    const auth = await authorizeDispatcherAction(req);
    if (!auth.ok) return res.status(auth.code).json({ error: 'Unauthorized', detail: auth.msg });

    const body = req.body || {};
    const orderId = String(body.order_id || '');
    const action = String(body.action || '');
    // Audit actor: a verified dispatcher's email can't be spoofed; only the server
    // RECON_SECRET path may pass a free-text actor label.
    const actor = auth.actor === 'recon_secret' ? sanitizeText(body.actor || 'server', 80) : auth.actor;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(orderId)) return badRequest(res, 'order_id invalid');
    if (!['materialize', 'refund', 'keep', 'abandon', 'close_fulfilled'].includes(action)) return badRequest(res, 'action must be materialize|refund|keep|abandon|close_fulfilled');

    const db = getDatabase();
    const crypto = require('crypto');
    // The money state machine lives in resolve-manual.js (deps injected) so the emulator F-matrix drives it
    // with REAL concurrent transactions. This wrapper is a thin adapter: auth (above) → core → HTTP.
    const result = await resolveManualReconciliationCore(resolveDeps(db), {
      orderId, action, actor, note: body.note, now: Date.now(), claimId: crypto.randomUUID(),
    });
    return res.status(result.status).json(result.body);
  }
);   exports.attestManualReview = require('./payments/review-attest').endpoint({ onRequest, authorize: authorizeDispatcherActionWithUid, getDatabase, sanitizeText }); exports.markReviewEpisodeOnPaymentStatus = onValueWritten({ ref: '/orders/{orderId}/payment_status', region: 'us-central1', retry: true, timeoutSeconds: 60 }, (event) => require('./payments/review-attest').onPaymentStatus(getDatabase(), { orderId: event.params.orderId, before: event.data.before.val(), after: event.data.after.val(), eventTime: Date.parse(event.time) }));   // «Marcar como revisado» (owner 11-19, option B): a recorded attestation only
exports.bulkDiscardStaleCheckouts = require('./payments/bulk-discard').endpoint({ onRequest, authorize: authorizeDispatcherActionWithUid, getDatabase, resolveDeps, sanitizeText });   // bulk «Descartar» (PLAN-5f-bulk-descartar r0): a loop over the single «Descartar» core   (asm15: on its OWN line — main's «Marcar como revisado» export took the line the approved branch appended to, and its layer pins that line)

// ============================================================
// materializeOnConfirm — recovery trigger (crash between confirm-claim + materialize)
// ============================================================
//
// If a write leaves an order `payment_status:'confirmed'` but with no
// `materialized_at` (the confirm claim landed but materialize didn't), re-run
// materialization idempotently. confirmAndMaterialize is a no-op once materialized,
// so this can't loop. (PAYMENT-PLAN §C.4.)
exports.materializeOnConfirm = onValueWritten(
  { ref: '/orders/{orderId}', region: 'us-central1' },
  async (event) => {
    const after = event.data.after.val();
    if (!after) return;
    if (after.payment_status !== 'confirmed') return;
    if (after.materialized_at) return;               // already materialized → nothing to do
    if (after.status === 'cancelled') return;
    // A TERMINAL order must never (re)materialize. "Cerrar como entregado" (resolve-manual close_fulfilled) sets
    // confirmed + status:'completed' for an order delivered off-system — re-materializing here would build the
    // phantom live order + late customer notification this whole action exists to avoid.
    if (after.status === 'completed' || after.status === 'delivered') return;
    // Scheduled Orders: a paid-scheduled order is confirmed + unmaterialized but must NOT auto-release
    // here — it materializes ONLY at release (scheduled→releasing→new, scheduled-release-core). Gate this
    // recovery trigger to pending_payment-origin confirms only.
    if (after.status === 'scheduled' || after.status === 'releasing') return;
    const orderId = event.params.orderId;
    console.warn(`materializeOnConfirm: recovering unmaterialized confirmed order ${orderId}`);
    const db = getDatabase();
    try {
      const r = await confirmAndMaterialize(confirmDeps(db), { orderId, attemptId: after.active_attempt_id, now: Date.now(), trackingToken: generateTrackingToken() });
      console.log(`materializeOnConfirm: ${orderId} → ${r.outcome}`);
    } catch (e) {
      console.error(`materializeOnConfirm: ${orderId} failed`, e.message);
    }
  }
);

// ============================================================
// allocateFacturaOnSale — issue a SAR factura when an order becomes a Sale (ADR-0003)
// ============================================================
//
// Fires on every /orders write but acts only when the order is a fresh Sale still owing a
// factura (facturaSaleEligible: status:new + online-confirmed + factura_status:'not_due' +
// past the launch cutoff). Covers cash/card_delivery (Sale at creation) AND every online
// materialize route (confirm, hosted webhook, recovery, manual reconciliation) uniformly,
// because they all land the same order state. Idempotent + race-safe in allocateFacturaNumber
// (the sequence reservation), so concurrent re-fires never double-burn a number. Non-blocking:
// a failure marks factura_status and alerts; it never affects the customer order.
exports.allocateFacturaOnSale = onValueWritten(
  { ref: '/orders/{orderId}', region: 'us-central1' },
  async (event) => {
    const after = event.data.after.val();
    if (!facturaSaleEligible(after, FACTURA_LAUNCH_CUTOFF_MS)) return;
    const orderId = event.params.orderId;
    const db = getDatabase();
    const restaurantId = after.restaurant_id || FACTURA_RESTAURANT_ID;

    // External-POS restaurants (e.g. La Musa → Soft Restaurant) are NOT on the platform factura
    // pipeline: skip allocation entirely and mark the Sale `external_pos` — no config_missing alert,
    // never reconciled here. Skips BEFORE both alert paths. x_pizza is in-set → no-op.
    if (!usesPlatformFactura(restaurantId)) {
      if (after.factura_status !== 'external_pos') {
        await db.ref(`orders/${orderId}/factura_status`).set('external_pos').catch(() => {});
      }
      return;
    }

    // Field-presence is checked HERE (not in the predicate) so a Sale missing priced data is
    // surfaced as failed+alert, never silently skipped (Codex R2-#4).
    if (!Array.isArray(after.items) || after.items.length === 0 ||
        after.total_cents == null || after.subtotal_cents == null || after.tax_cents == null) {
      console.error(`[factura] order ${orderId} reached Sale state without priced fields — marking failed`);
      await db.ref(`orders/${orderId}/factura_status`).set('failed').catch(() => {});
      await db.ref(`dispatcher_alerts/factura_${orderId}`).set({
        kind: 'factura_missing_fields', order_id: orderId, at: Date.now()
      }).catch(() => {});
      return;
    }

    try {
      const r = await allocateFacturaNumber(db, {
        restaurantId,
        orderId,
        order: { ...after, orderId, razon_social: after.razon_social || '', rtn_cliente: after.rtn_cliente || '' },
        now: Date.now(),
      });
      if (r.ok) {
        console.log(`[factura] ${orderId} → ${r.factura ? r.factura.factura_number : 'issued'}${r.voided ? ' (voided: cancel race)' : ''}`);
      } else {
        console.error(`[factura] ${orderId} not issued: ${r.reason || r.skipped}`);
        if (r.reason === 'range_exhausted' || r.reason === 'expired' || r.reason === 'config_missing') {
          await db.ref(`dispatcher_alerts/factura_${orderId}`).set({
            kind: `factura_${r.reason}`, order_id: orderId, at: Date.now()
          }).catch(() => {});
        }
      }
    } catch (e) {
      console.error(`[factura] allocate ${orderId} threw:`, e.message);
    }
  }
);

// ============================================================
// allocateDisplayNumberOnSale — per-restaurant daily human-friendly order number (#47) for staff verbal
// reference (order-display-number-design.md · Core). SEPARATE from allocateFacturaOnSale (same live/Sale
// predicate, INDEPENDENT state) so a cosmetic label can never entangle the money/factura path.
//
// Fires on the live/Sale transition (status → 'new'; an online order must be payment-confirmed) — the one
// moment every creation path converges on (cash create, all online materialize routes, scheduled release) —
// and NEVER on a hidden pending_payment order (failed payments burn no number; scheduled orders get numbered
// on release day). INHERENTLY FAIL-OPEN: the trigger runs AFTER the order exists, so a counter failure NEVER
// blocks an order — display_number just stays absent and every surface falls back to order_id. It is a LABEL,
// never a key. Idempotent: one transaction keyed by orderId (decideDisplayNumber); any re-fire (incl. our own
// stamp write, which re-enters this whole-node trigger) short-circuits on the already-set number.
// ============================================================
exports.allocateDisplayNumberOnSale = onValueWritten(
  { ref: '/orders/{orderId}', region: 'us-central1' },
  async (event) => {
    const after = event.data.after.val();
    if (!after) return;                                  // order gone
    if (Number.isFinite(after.display_number)) return;   // already stamped → nothing to do (also skips our re-fire)
    const before = event.data.before.val();

    // ALLOCATE only on the TRANSITION into live/Sale (F1) — NOT on every write to an already-'new' order (else a
    // pre-ship live order burns a number on its next unrelated write, mis-numbering the day). Otherwise HEAL-only:
    // re-stamp an existing reservation whose stamp write earlier failed / crashed (F3). A non-transition write
    // never mints a number — allocateAllowed = isTransition.
    const isTransition = displayNumberEligible(after) && (!before || before.status !== 'new');
    // A pre-live order that isn't transitioning can't hold a reservation (numbers are minted only on the
    // transition into 'new') → skip the transaction (avoids no-op churn on pending_payment/scheduled writes).
    const preLive = after.status === 'pending_payment' || after.status === 'scheduled' || after.status === 'releasing';
    if (!isTransition && preLive) return;

    const orderId = event.params.orderId;
    const restaurantId = after.restaurant_id || 'x_pizza';   // legacy-normalize (mirror the factura default)
    // Day anchored to the order's LIVE timestamp (F2), NOT trigger-run time — deterministic, and it makes the heal
    // cross-midnight-safe (same day-node → same reservation → same number). cash: created_at; online:
    // materialized_at; scheduled: released_at. Date.now() only as a last-resort fallback.
    const liveTs = Number(after.released_at) || Number(after.materialized_at) || Number(after.created_at) || Date.now();
    const day = hnDateISO(liveTs);                           // YYYY-MM-DD, America/Tegucigalpa (factura day boundary)
    const db = getDatabase();
    const counterPath = `counters/order_display_seq/${restaurantId}/${day}`;

    let allocated = null;
    if (isTransition) {
      // ALLOCATE atomically. Null-run-safe: the update fn COMMITS (returns .next), so on contention RTDB re-runs
      // with the true server value — a concurrent handler's reservation then wins idempotently (one number, no gap).
      const crypto = require('crypto');
      const randInt = (lo, hi) => crypto.randomInt(lo, hi + 1);   // uniform [lo,hi]; fresh per txn re-run
      try {
        await db.ref(counterPath).transaction((cur) => {
          const d = decideDisplayNumber(cur, orderId, randInt);
          allocated = d.number;
          return d.next === undefined ? undefined : d.next;   // undefined ⇒ abort (already reserved → idempotent)
        });
      } catch (e) {
        console.warn(`allocateDisplayNumberOnSale: counter txn failed for ${orderId} — fail-open (no number)`, e.message);
        return;   // FAIL-OPEN: a counter failure never blocks the order
      }
    } else {
      // HEAL (F3): re-stamp an existing reservation whose earlier stamp write failed / crashed. A plain READ —
      // NOT a transaction: a txn that aborts on its initial null-cache run doesn't re-fetch, so it would miss the
      // reservation. No minting here (not a transition) ⇒ no atomicity needed. Cross-midnight-safe via the
      // live-timestamp day (F2): same live-day node → same reservation → same number.
      try {
        allocated = (await db.ref(`${counterPath}/by_order/${orderId}`).once('value')).val();
      } catch (e) {
        console.warn(`allocateDisplayNumberOnSale: heal read failed for ${orderId} — fail-open`, e.message);
        return;   // FAIL-OPEN
      }
    }
    if (!Number.isFinite(allocated)) return;   // no reservation (heal no-op), or nothing to allocate → no-op

    // Stamp in TWO places: /orders/{id} (auth-readable staff surfaces) AND order_tracking/{token} (the public
    // customer tracker reads the token-gated node, not auth-only /orders). One atomic multi-path update.
    const updates = { [`orders/${orderId}/display_number`]: allocated };
    if (after.tracking_token) updates[`order_tracking/${after.tracking_token}/display_number`] = allocated;
    try { await db.ref().update(updates); }
    catch (e) { console.warn(`allocateDisplayNumberOnSale: stamp failed for ${orderId} (#${allocated})`, e.message); }
  }
);

// ============================================================
// voidFacturaOnCancel — void an issued factura when its order is cancelled (ADR-0003)
// ============================================================
//
// Fires on the order's transition into 'cancelled' from ANY path (dispatcher cancelPaidOrder,
// manual reconciliation, client-side cash cancel). If a number was issued → void it (the SAR
// number is retained, never recycled). If none was issued yet → mark factura_status:'cancelled'
// (no factura owed — a pre-issuance cancellation isn't a Sale; confirmed with fiscal counsel).
// P3 — mirror an order's status into the customer's history entry. onValueWritten on the status LEAF so
// it fires on every status transition. UPDATE-ONLY-IF-EXISTS (decideStatusMirror): reads the order's
// customer_uid; guest → no-op; else reads user_orders/{uid}/{orderId} and updates its status ONLY if the
// entry already EXISTS (never creates one → a pending_payment/unpaid checkout is never indexed). Writes a
// DIFFERENT subtree than it listens on (no loop); fully fail-open (a mirror failure never affects the
// order's own status write).
exports.mirrorStatusToHistory = onValueWritten(
  { ref: '/orders/{orderId}/status', region: 'us-central1' },
  async (event) => {
    try {
      const status = event.data.after.val();
      if (status == null) return;                          // status cleared / order gone
      const orderId = event.params.orderId;
      const db = getDatabase();
      const uid = (await db.ref(`orders/${orderId}/customer_uid`).get()).val();
      if (!uid) return;                                    // guest → no-op
      const entrySnap = await db.ref(`user_orders/${uid}/${orderId}`).get();
      const decision = decideStatusMirror(orderId, uid, entrySnap.exists(), status);
      if (!decision) return;                               // no entry (pending/unpaid) → NEVER create
      await db.ref(decision.path).set(decision.value);     // update the existing entry's status leaf only
    } catch (e) {
      console.warn('mirrorStatusToHistory: fail-open —', e && e.message);   // never affect the order-status write
    }
  }
);

// Rewards Phase A — credit earn when an order reaches its real TERMINAL state (delivery completes at
// 'delivered', pickup at 'completed'). 'ready' is pre-collection → must NOT earn. creditEarnForOrder is
// guest-NOOP + at-most-once (deterministic earn_${orderId} ledger key inside a single user_rewards
// transaction → crash-safe, no double-credit on re-fire) + fail-open. Additive; no money-path.
exports.earnRewardsOnCompletion = onValueWritten(
  { ref: '/orders/{orderId}/status', region: 'us-central1' },
  async (event) => {
    try {
      const after = event.data.after.val();
      if (!shouldEarnOnStatus(after)) return;
      const orderId = event.params.orderId;
      const db = getDatabase();
      const order = (await db.ref(`orders/${orderId}`).get()).val();
      await creditEarnForOrder(db, { orderId, order, now: Date.now() });
      // Phase B1: CASH primary redemption consume at delivered/completed (online already consumed at confirm →
      // idempotent no-op). Realizes the debit; the consume-recovery sweep is the backstop. Fail-open.
      await settleRedemptionAtConfirm(db, { orderId, order, disposition: 'consume', now: Date.now() });
    } catch (e) {
      console.warn('earnRewardsOnCompletion: fail-open —', e && e.message);   // never affect the order-status write
    }
  }
);

exports.voidFacturaOnCancel = onValueWritten(
  { ref: '/orders/{orderId}', region: 'us-central1' },
  async (event) => {
    const before = event.data.before.val();
    const after = event.data.after.val();
    if (!facturaVoidEligible(before, after)) return;
    const orderId = event.params.orderId;
    const db = getDatabase();
    const restaurantId = after.restaurant_id || FACTURA_RESTAURANT_ID;
    // External-POS restaurants have no platform factura to void (and must not be marked
    // factura_status:'cancelled' on an external_pos order). See allocateFacturaOnSale. x_pizza → no-op.
    if (!usesPlatformFactura(restaurantId)) return;
    try {
      const r = await voidFactura(db, { restaurantId, orderId, reason: after.cancel_reason || 'cancelado', now: Date.now() });
      console.log(`[factura] void ${orderId} → ${r.voided ? 'voided' : (r.no_factura ? 'no factura owed' : 'noop')}`);
    } catch (e) {
      console.error(`[factura] void ${orderId} threw:`, e.message);
    }
  }
);

// UNASSIGN — "Quitar repartidor" for PRE-PICKUP orders (PLAN-unassign-prepickup r1.2, APPROVED). Parity with the live timeout
// release: pre-checks, then the SAME releaseToSinAsignar the timeout path calls, the cancel core's atomic driver release (U1-b)
// and a create-only audit. Logic in unassign-core.js; this is the HTTP adapter (cors, POST only, dispatcher auth with uid).
exports.unassignOrder = onRequest(
  { region: 'us-central1', cors: true, timeoutSeconds: 60, memory: '256MiB', maxInstances: 5 },
  async (req, res) => {
    if (req.method !== 'POST') { res.set('Allow', 'POST'); return res.status(405).json({ error: 'Method Not Allowed' }); }
    const auth = await authorizeDispatcherActionWithUid(req);
    if (!auth.ok) return res.status(auth.code).json({ error: 'Unauthorized', detail: auth.msg });
    const body = req.body || {};
    try {
      const r = await require('./unassign-core').runUnassign(
        { db: getDatabase(), release: releaseToSinAsignar, now: () => Date.now(), log: (m) => console.warn(m) },
        { orderId: body.orderId, expectedFromDriver: body.expectedFromDriver, opId: body.opId, actor: auth.actor, uid: auth.uid, byKind: auth.byKind });
      return res.status(r.status).json(r.body);
    } catch (e) {
      console.error('unassignOrder failed', e && e.message);
      return res.status(500).json({ error: 'internal' });
    }
  }
);

// ============================================================
// cancelPaidOrder — Stage 6: dispatcher cancel + void/refund of a paid online order
// ============================================================
//
// DISPATCHER-ONLY — RECON_SECRET (server) or a verified dispatcher Firebase ID token
// (the dashboard Pedidos view), NEVER the public order secret. Voids/refunds the payment
// and cancels the order + tasks.
// Race-guarded against confirmOnlinePayment: it sets `cancelling` on the attempt and
// `status:'cancelled'` on the order — a capture mid-flight converges by VOIDING (I8, see
// pixelpay-confirm.js step 5b), never materializing. Online-only; cash orders use the
// dispatch app's client cancelOrder (the RTDB rules block client cancel of paid online).
exports.cancelPaidOrder = onRequest(
  { region: 'us-central1', cors: true, timeoutSeconds: 60, memory: '256MiB', maxInstances: 5, secrets: [require('./payments/sdk/secrets').SDK_PP_CONFIG] },   // D4 row 16: cancelOrderCore routes an SDK order to its void
  async (req, res) => {
    if (req.method !== 'POST') { res.set('Allow', 'POST'); return res.status(405).json({ error: 'Method Not Allowed' }); }
    const auth = await authorizeDispatcherAction(req);
    if (!auth.ok) return res.status(auth.code).json({ error: 'Unauthorized', detail: auth.msg });
    const actor = auth.actor;

    const body = req.body || {};
    const orderId = String(body.order_id || '');
    const reason = sanitizeText(body.reason || 'cancelado por despacho', 200);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(orderId)) return badRequest(res, 'order_id invalid');

    const db = getDatabase();
    const crypto = require('crypto');
    // Universal money-aware dispatcher cancel — the state machine lives in cancel-order-core.js (deps injected,
    // emulator-driven). This wrapper is a thin adapter: auth (above) → core → HTTP. Handles ALL payment methods
    // (the old payment_method!=='online' guard is removed); allowed-state gate / idempotency / heal / void /
    // finalize all live inside the core. Name kept (misnomer) so the endpoint stays 31→31 zero-prune.
    const result = await cancelOrderCore(cancelDeps(db), {
      orderId, actor, reason, now: Date.now(), claimId: crypto.randomUUID(),
    });
    return res.status(result.status).json(result.body);
  }
);

// ============================================================
// refundReconciler — Stage 6: retry aged refund_pending (scheduled, hourly)
// ============================================================
//
// A void that failed (network, or the unverified production void signature) leaves the
// attempt `refund_pending`. Retry it; alert on aged ones so a dispatcher can act. The
// daily reconcilePayments also surfaces aged refund_pending as a backstop.
exports.refundReconciler = onSchedule(
  { schedule: 'every 60 minutes', region: 'us-central1', timeoutSeconds: 300, memory: '256MiB' },
  async () => {
    const db = getDatabase();
    const now = Date.now();
    const attempts = (await db.ref('payment_attempts').once('value')).val() || {};
    const deps = confirmDeps(db);
    let retried = 0, stillPending = 0;
    for (const attemptId of Object.keys(attempts)) {
      const a = attempts[attemptId];
      // Re-drive a failed void (refund_pending) OR a STALE reversing (crash after the reversal CAS, before the
      // terminal write) — skip FRESH reversing (in-flight void; re-driving would double-void). Same 2-min
      // threshold as the CAS. Selector is the shared pure predicate so it can't drift from the CAS's freshness rule.
      if (!isReconcilerRetryable(a, now, 2 * 60 * 1000)) continue; if (require('./payments/sdk/flow').isSdkOrder((await db.ref(`orders/${a.order_id}`).once('value')).val())) continue;
      const pixelpayOrderId = `${a.order_id}-${attemptId}`;
      /* h0:begin reconciler-no-uuid */
      // PLAN-H0 §4 — never call voidOrRefund without a uuid (its no-uuid branch reports 'refunded' without reversing anything):
      // park the attempt for staff; the H0 sweep alerts it as reversal_uncertain.
      if (!a.payment_uuid) { await H0.parkReconcilerNoUuid(db, attemptId, now); continue; }
      /* h0:end reconciler-no-uuid */
      try { await noteRefundRetry(db, { attemptId, orderId: a.order_id, now }); } catch (e) { console.warn(`refundReconciler: review marker failed for ${attemptId} — void deferred`, e && e.message); continue; } const r = await voidOrRefund(deps, { orderId: a.order_id, attemptId, pixelpayOrderId, paymentUuid: a.payment_uuid, reason: 'xpizza_refund_retry', now });   // the durable to-do BEFORE the void
      retried++;
      if (!r.voided) {
        stillPending++;
        const age = now - (Number(a.refunded_at || a.cancel_claimed_at || a.captured_at) || now);
        if (age > 24 * 3600 * 1000) await paymentAlert(db, 'aged_refund_pending', { orderId: a.order_id, attemptId });
      }
    }
    let escalated = 0; try { escalated = await escalateConfirmedRefunds({ db }, { now }); } catch (e) { console.warn('refundReconciler: escalation pass failed (retried next run)', e && e.message); } console.log(`refundReconciler: retried=${retried} stillPending=${stillPending} escalated=${escalated}`);   // confirmed refunds → staff release the points (never automatic)

    // REVISE-5: stale-refunding recovery — an order stuck at 'refunding_paid_after_close' (a crash between the
    // guard's voidOrRefund and its order-update; money already safe via the attempt's own CAS/idempotency).
    // Re-read the attempt's TERMINAL state and finalize the hanging ORDER/customer outcome (>5 min stale).
    const orders = (await db.ref('orders').once('value')).val() || {};
    let recovered = 0, notifyRecovered = 0;
    for (const orderId of Object.keys(orders)) {
      const o = orders[orderId]; if (require('./payments/sdk/flow').isSdkOrder(o)) continue;
      // 🔴 NOTIFICATION RECOVERY (add-only): a paid-after-close refund that already FINALIZED (refunded +
      // 'refunded_paid_after_close') but never CONFIRMED its customer message — a crash after the terminal write
      // before the send, or a send that returned null. sendPaidAfterCloseRefund is idempotent on
      // paid_after_close_refund_sent_at → this re-drives to AT-LEAST-ONCE (never a silently-refunded customer),
      // and no-ops once sent. Gated on refunded_at age so it can't race an in-flight finalize's own send.
      if (needsRefundNotifyRecovery(o, now, 2 * 60 * 1000)) {
        try { await sendPaidAfterCloseRefund(db, { orderId, order: o }); notifyRecovered++; } catch (_) {}
        continue;   // terminal order — no further (refund) recovery action applies
      }
      // Hanging paid-after-close ORDER outcomes: the crash-stuck 'refunding_paid_after_close' AND the
      // in-flight 'refund_pending' + 'refund_pending_paid_after_close' (reconciler drove the attempt to
      // terminal, but nothing finalized the ORDER → refunded-but-silent). recoverRefundingDecision handles both.
      const isPac = !!o && (o.payment_status === 'refunding_paid_after_close'
        || (o.payment_status === 'refund_pending' && o.blocked_reason === 'refund_pending_paid_after_close'));
      if (!isPac) continue;
      const a = o.active_attempt_id ? (await db.ref(`payment_attempts/${o.active_attempt_id}`).once('value')).val() : null;
      const dec = recoverRefundingDecision(o, a, now, 5 * 60 * 1000);
      if (dec.action === 'none') continue;
      recovered++;
      if (dec.action === 'finalize_refunded') {
        await db.ref(`orders/${orderId}`).update({ payment_status: 'refunded', status: 'cancelled', blocked_reason: 'refunded_paid_after_close', refunded_at: now });
        try { await reverseRedemptionForOrder(db, { orderId, order: o, disposition: 'refund', now }); } catch (_) {}
        try { await db.ref('paid_after_close_audit').push({ order_id: orderId, actor: 'system:paid_after_close_recovery', at: now, outcome: 'refunded' }); } catch (_) {}
        try { await sendPaidAfterCloseRefund(db, { orderId, order: o }); } catch (_) {}
      } else if (dec.action === 'refund_pending') {
        await db.ref(`orders/${orderId}`).update({ payment_status: 'refund_pending', blocked_reason: 'refund_pending_paid_after_close' });
      } else if (dec.action === 'manual_reconciliation') {
        await db.ref(`orders/${orderId}`).update({ payment_status: 'manual_reconciliation', blocked_reason: 'refund_failed_paid_after_close' });
      }
    }
    if (recovered || notifyRecovered) console.log(`refundReconciler: stale-refunding recovered=${recovered} notifyRecovered=${notifyRecovered}`);
  }
);

// ============================================================
// blockPublicSignup — reject self-registration (allowlist staff only)
// ============================================================
//
// Firebase's email/password provider allows public self-registration: anyone
// with the (public) web API key can call accounts:signUp and create an account.
// Under the `auth != null` RTDB read rules, that account could then read all
// customer PII + driver locations. This blocking function closes the door —
// only the known staff emails below may have an account created; every other
// signup is rejected with permission-denied.
//
// PREREQUISITES (one-time):
//   1. Enable Identity Platform on the project (Firebase Console -> Authentication;
//      free tier). Blocking functions require it — without it, deploy will error.
//   2. Deploy via `npm run deploy`. A v2 beforeUserCreated handler auto-registers
//      itself as the Auth beforeCreate trigger on deploy (no manual wiring).
//
// Existing accounts are NOT affected (this runs only on NEW account creation),
// and sign-in of current staff is unaffected. To add a staff member: add their
// lowercased email to STAFF_EMAILS, redeploy, THEN create the account. The list
// is an in-memory Set (no DB/network I/O) so the check can't fail at runtime and
// can't be tampered with via the database.

const STAFF_EMAILS = new Set([
  'xavierlacayo@gmail.com',
  'xlacayo@me.com',
  'sherpasderl@gmail.com',
  'staffsherpa@gmail.com',
  'hermeztalavera@gmail.com',
  'garayg067@gmail.com',
  'elmeredsantos04@gmail.com',
  'norisf56@gmail.com',
  'johanisaac2011@gmail.com'
]);

exports.blockPublicSignup = beforeUserCreated({ region: 'us-central1' }, (event) => {
  const email = ((event.data && event.data.email) || '').trim().toLowerCase();
  if (!email || !STAFF_EMAILS.has(email)) {
    const why = email ? 'not a staff email' : 'no email';   // rule 20: never the address itself
    console.warn(`blockPublicSignup: rejected account creation (${why})`);
    throw new HttpsError('permission-denied', 'Account creation is restricted to X Pizza staff.');
  }
  console.log(`blockPublicSignup: allowed staff account creation`);
  // returning nothing → creation proceeds
});

// ============================================================
// healthz — Liveness + dependency check for uptime monitoring
// ============================================================
//
// Pinged every 5 minutes by an external uptime monitor (UptimeRobot etc).
// Returns 200 + JSON when the function is alive AND can reach Firebase.
// Returns 503 when Firebase is unreachable. Anything other than 200 means
// "platform is degraded" — alert.
//
// Public endpoint, no auth. Firebase connection check is cheap (a single
// read of the special /.info/connected path that Firebase maintains for
// exactly this purpose).
//
// Worth noting what this does NOT check: WhatsApp/UltraMsg, individual
// function correctness, slow-but-not-failing responses. The Sentry-style
// error alerts catch the function-error case; this just catches the
// "everything is on fire" case.
exports.healthz = onRequest(
  {
    region: 'us-central1',
    cors: true,            // safe for browsers to hit (e.g., status page)
    timeoutSeconds: 10,    // fail fast — slow check is a fail
    memory: '256MiB'       // 128MiB OOMs at boot — firebase-admin needs more
  },
  async (req, res) => {
    const startedAt = Date.now();
    try {
      const db = getDatabase();
      // .info/connected is a Firebase-maintained boolean. Reading it
      // exercises the database connection without depending on any
      // application data shape.
      const snap = await db.ref('.info/connected').once('value');
      const dbReachable = snap.val() === true;
      const elapsedMs = Date.now() - startedAt;

      if (!dbReachable) {
        return res.status(503).json({
          ok: false,
          checks: { firebase: 'unreachable' },
          elapsed_ms: elapsedMs
        });
      }

      return res.status(200).json({
        ok: true,
        checks: { firebase: 'ok' },
        elapsed_ms: elapsedMs,
        timestamp: new Date().toISOString()
      });
    } catch (e) {
      console.error('healthz: check failed', e.message);
      return res.status(503).json({
        ok: false,
        error: e.message,
        elapsed_ms: Date.now() - startedAt
      });
    }
  }
);

// ============================================================
// notifyDriverOnAssignment — Web Push trigger
// ============================================================
//
// Fires whenever a task record is written. Filters down to the meaningful
// case: a PICKUP task that just got assigned_driver_id set (transitioning
// from null/empty → some driver UID). One push per order.
//
// We trigger on pickup tasks specifically (not delivery) to avoid sending
// two pushes per order — assignOrderToDriver writes both at once.
//
// If the driver has no push_subscription on file, this is a silent no-op
// (notifications were never enabled for them — that's fine, they'll see the
// in-app card when they look at their phone).
//
// If the push send fails with 404/410, we proactively clear the dead
// subscription so we don't keep retrying it.

// ------------------------------------------------------------
// Dual-transport driver push (FCM native + web-push fallback)
// ------------------------------------------------------------
//
// Pure decision logic (transport order, reachability, error classification,
// message shape) lives in ./driver-push and is unit-tested. These two thin
// wrappers do the db + admin.messaging() side effects.

// Recompute and persist the materialized /drivers/{uid}/push_reachable flag,
// which dispatch reads (raw FCM tokens are server-only and not world-readable).
async function refreshPushReachable(db, uid) {
  const [driverSnap, tokSnap] = await Promise.all([
    db.ref(`drivers/${uid}`).once('value'),
    db.ref(`driver_push_tokens/${uid}`).once('value')
  ]);
  const driver = driverSnap.val() || {};
  const tok = tokSnap.val();
  const fcmToken = validateTokenOwner(uid, tok) ? tok.token : null;
  const reachable = computePushReachable({ push_subscription: driver.push_subscription, fcm_token: fcmToken });
  await db.ref(`drivers/${uid}/push_reachable`).set(reachable);
  return reachable;
}

// Send one notification to a driver. Tries FCM first (if a valid owned token
// exists), falls back to web-push on ANY FCM failure; clears a transport only
// on a TERMINAL error (dead FCM token / web 404|410) and then refreshes
// push_reachable. NOT gated on VAPID — FCM works even with VAPID unset.
async function sendDriverPush(db, uid, payload) {
  const [driverSnap, tokSnap] = await Promise.all([
    db.ref(`drivers/${uid}`).once('value'),
    db.ref(`driver_push_tokens/${uid}`).once('value')
  ]);
  const driver = driverSnap.val();
  if (!driver) return { sent: false, reason: 'no_driver' };

  const tokRec = tokSnap.val();
  const fcmToken = validateTokenOwner(uid, tokRec) ? tokRec.token : null;
  const transports = selectTransports({ push_subscription: driver.push_subscription, fcm_token: fcmToken });
  if (transports.length === 0) {
    console.log(`sendDriverPush: ${uid} has no push transport, skipping (${payload.tag})`);
    return { sent: false, reason: 'unreachable' };
  }

  for (const transport of transports) {
    try {
      if (transport === 'fcm') {
        await getMessaging().send(buildFcmMessage(fcmToken, payload));
      } else {
        await webpush.sendNotification(
          driver.push_subscription,
          JSON.stringify({ title: payload.title, body: payload.body, tag: payload.tag, data: payload.data || {} }),
          { urgency: 'high', TTL: PUSH_TTL_SECONDS }
        );
      }
      console.log(`sendDriverPush: ${transport} ok ${uid} (${payload.tag})`);
      return { sent: true, transport };
    } catch (err) {
      if (transport === 'fcm') {
        const terminal = isTerminalFcmError(err);
        console.error(`sendDriverPush: fcm failed ${uid} code=${err.code} terminal=${terminal} (${payload.tag})`);
        if (terminal) {
          await db.ref(`driver_push_tokens/${uid}`).remove();
          await refreshPushReachable(db, uid);
        }
        // fall through to web-push on ANY fcm failure
      } else {
        const terminal = isTerminalWebPushError(err);
        console.error(`sendDriverPush: web failed ${uid} status=${err.statusCode} terminal=${terminal} (${payload.tag})`);
        if (terminal) {
          await db.ref(`drivers/${uid}/push_subscription`).remove();
          await db.ref(`drivers/${uid}/push_subscription_updated_at`).remove();
          await refreshPushReachable(db, uid);
        }
      }
    }
  }
  return { sent: false, reason: 'all_failed' };
}

// ============================================================
// STAFF WEB-PUSH LANE (Phase 2b) — additive, parallel to the driver lane above.
// The driver path (sendDriverPush / notifyDriverOnAssignment / FCM / driver_push_tokens /
// refreshPushReachable) is byte-for-byte untouched. This lane pushes DISPATCH STAFF on new
// orders (coalesced), reusing web-push + isTerminalWebPushError (404/410 → dead sub) from the
// driver lane. NOT money-path: a nudge; a failed/missed push never blocks or alters an order.
// ============================================================

// Coalesce window (ms) staff-new-order pushes fold into one grouped ping. config/push/coalesce_window_ms, default 120000 (2 min).
async function pushWindowMs(db) {
  try {
    const v = (await db.ref('config/push/coalesce_window_ms').once('value')).val();
    return (typeof v === 'number' && v > 0) ? v : 120000;
  } catch (e) {
    console.warn('pushWindowMs: config read failed — default 120000', e.message);
    return 120000;
  }
}

// Send a web-push to ONE staff subscription. Mirrors sendDriverPush's web-push half +
// terminal-error cleanup: a 404/410 (dead subscription) removes staff_push/<uid>.
async function sendStaffPush(db, uid, payload) {
  const sub = (await db.ref(`staff_push/${uid}/subscription`).once('value')).val();
  // pushWithCleanup NEVER rejects (codex 2b REVISE): a terminal 404/410 removes the dead sub, and a
  // cleanup-remove() rejection is swallowed — so this can't throw up into the triggers (flushStaffPushQueue
  // clears its buffer before sending, so a throw would drop the grouped ping).
  const res = await pushWithCleanup(
    {
      send: (s) => webpush.sendNotification(
        s,
        JSON.stringify({ title: payload.title, body: payload.body, tag: payload.tag, data: payload.data || {} }),
        { urgency: 'high', TTL: PUSH_TTL_SECONDS }
      ),
      // Compare-and-delete: only drop the node if it STILL holds the subscription we just sent to. A concurrent
      // client refresh may have rotated to a fresh endpoint between our read and this cleanup — never delete that
      // replacement. Transaction is atomic across instances; a rejection is swallowed by pushWithCleanup.
      removeSub: () => db.ref(`staff_push/${uid}`).transaction(staffPushCleanupUpdater(sub && sub.endpoint)),
      isTerminal: isTerminalWebPushError,
    },
    sub, payload);
  if (!res.sent && res.reason === 'failed') {
    console.error(`sendStaffPush: failed status=${res.statusCode} (${String(payload.tag).split(':')[0]})`);   // S2 / Codex #414: no uid, no order id
  }
  return { sent: res.sent, reason: res.reason };
}

// Fan a payload out to every subscribed staff member. allSettled (not all): one recipient's failure
// can't reject the whole fan-out (belt-and-suspenders — sendStaffPush already never rejects).
async function fanoutStaffPush(db, payload) {
  const all = (await db.ref('staff_push').once('value')).val() || {};
  const settled = await Promise.allSettled((await require('./staff-push').staffRecipients(db, all)).map((uid) => sendStaffPush(db, uid, payload)));   // S2: CURRENT dispatchers only; confirmed non-dispatchers pruned
  const sent = settled.filter((r) => r.status === 'fulfilled' && r.value && r.value.sent).length;
  console.log(`fanoutStaffPush: ${sent}/${settled.length} sent (${String(payload.tag).split(':')[0]})`);   // S2 / Codex #414: the tag's category only (no order id)
  return { sent, total: settled.length };
}

// sendTestStaffPush — dispatcher self-test: send ONE push to the CALLER's own staff_push subscription so a
// dispatcher can confirm the phone actually DISPLAYS it (a 2xx only means Apple accepted it). Dispatcher ID
// token ONLY (never the RECON_SECRET path, never a target from the request); per-uid limit of 1 per 30 s,
// failing closed. The pure auth/limit/result logic lives in test-push-core.js; this wires the real RTDB
// transaction + sendStaffPush into it.
exports.sendTestStaffPush = onRequest(
  { region: 'us-central1', cors: true, timeoutSeconds: 30, memory: '256MiB', maxInstances: 3 },
  async (req, res) => {
    if (req.method !== 'POST') { res.set('Allow', 'POST'); return res.status(405).json({ error: 'Method Not Allowed' }); }
    const auth = await authorizeDispatcherActionWithUid(req);
    const db = getDatabase();
    const out = await runTestStaffPush({
      auth,
      rateLimit: async (uid) => {
        const now = Date.now();
        const txn = await db.ref(`staff_push_test/${uid}/last_test_at`).transaction(testPushRateUpdater(now, TEST_PUSH_MIN_INTERVAL_MS));
        if (txn.committed) return { allowed: true, retryAfterSec: 0 };
        const last = txn.snapshot.val();
        const retryAfterSec = (typeof last === 'number')
          ? Math.max(1, Math.ceil((last + TEST_PUSH_MIN_INTERVAL_MS - now) / 1000))
          : Math.ceil(TEST_PUSH_MIN_INTERVAL_MS / 1000);
        return { allowed: false, retryAfterSec };
      },
      send: (uid, payload) => sendStaffPush(db, uid, payload),
    });
    if (out.retryAfterSec) res.set('Retry-After', String(out.retryAfterSec));
    return res.status(out.httpStatus).json(out.body);
  }
);

// notifyStaffOnNewOrder — ping dispatch staff when an order first becomes a LIVE PAID order.
// Transition guard mirrors allocateDisplayNumberOnSale: reuses displayNumberEligible (status:'new'
// AND, for online, payment confirmed) on BOTH edges so it fires exactly once, on the false→true
// flip — and correctly skips unpaid-online writes. First order in a quiet window pings immediately;
// bursts within config/push/coalesce_window_ms accumulate atomically into staff_push_state.pending
// for the grouped follow-up (sent by flushStaffPushQueue). staff_push_state is admin-only (functions
// bypass rules); no client rule exists for it.
exports.notifyStaffOnNewOrder = onValueWritten(
  { ref: '/orders/{orderId}', region: 'us-central1' },
  async (event) => {
    const after = event.data.after.val();
    if (!after) return;                                            // order gone
    const before = event.data.before.val();
    const becameLive = displayNumberEligible(after) && !displayNumberEligible(before);
    if (!becameLive) return;                                       // fire once, on the transition into live/paid

    const db = getDatabase();
    const orderId = event.params.orderId;
    const brand = require('./staff-push').pushRidOf(after);   // B3: the order's OWN restaurant (no founder fallback)
    const now = Date.now();
    const WINDOW = await pushWindowMs(db);

    // Atomic: decide immediate-vs-buffer AND accumulate the pending buffer in one transaction, so a
    // burst of concurrent new orders can't lose an update. `decision` is captured from the COMMITTED
    // run (RTDB re-runs the fn until commit; the final run's values are the committed ones — same idiom
    // as allocateDisplayNumberOnSale). Reset each run so only the committed run's value survives.
    let decision = null;
    const tx = await db.ref('staff_push_state').transaction((s) => {
      decision = null;
      s = s || { last_sent_at: 0, pending: { ids: [] } };
      if (!s.pending) s.pending = { ids: [] };   // B3: FLAT { <rid>: n, ids } — any restaurant, today's shape
      decision = coalesceDecision({ lastSentAt: s.last_sent_at || 0, now, windowMs: WINDOW });
      if (decision === 'immediate') {
        s.last_sent_at = now;                                      // open a fresh window
      } else {
        s.pending = require('./staff-push').addPending(s.pending, brand, orderId);   // B3: fold into the grouped follow-up (a legacy buffer reads the same)
      }
      return s;
    });
    if (!tx.committed) return;                                     // aborted (never happens here) → no send

    if (decision === 'immediate') {
      try { await fanoutStaffPush(db, { ...formatNewOrder(after, (await require('./staff-push').staffLabels(db, [brand]))[brand]), tag: 'neworder', data: { orderId } }); }   // B3: the label from identity
      catch (e) { console.error('notifyStaffOnNewOrder: fanout failed', (e && (e.code || e.name)) || 'error'); }   // S2 / Codex #415: no order id, no message (a read error can carry a path)
    }
    // buffered → flushStaffPushQueue sends the single grouped ping once the window elapses
  }
);

// flushStaffPushQueue — scheduled ~1 min. Once a coalesce window has elapsed with a non-empty pending
// buffer, send ONE grouped ping and clear the buffer. The read+clear is a single transaction (the spec's
// atomic-clear invariant) so an order buffered concurrently is either included or survives to the next
// flush — never double-sent, never dropped. `toSend` is captured from the committed run (reset each run).
exports.flushStaffPushQueue = onSchedule(
  { schedule: 'every 1 minutes', region: 'us-central1', timeoutSeconds: 120, memory: '256MiB' },
  async () => {
    const db = getDatabase();
    const now = Date.now();
    const WINDOW = await pushWindowMs(db);
    let toSend = null;
    const tx = await db.ref('staff_push_state').transaction((s) => {
      toSend = null;
      if (!s || !s.pending) return s;                             // nothing buffered
      const total = Object.values(require('./staff-push').pendingCounts(s.pending)).reduce((a, b) => a + b, 0);   // B3: every restaurant
      if (total === 0) return s;                                  // nothing to send
      if (now - (s.last_sent_at || 0) < WINDOW) return s;         // still inside the window — wait
      toSend = s.pending;
      s.last_sent_at = now;
      s.pending = { ids: [] };   // B3
      return s;
    });
    if (tx.committed && toSend) {
      // The buffer is already cleared (atomic txn above); the fan-out never rejects, but wrap anyway so
      // a surprise throw can't crash the scheduled invocation.
      try { await fanoutStaffPush(db, { ...formatGrouped(toSend, await require('./staff-push').staffLabels(db, Object.keys(require('./staff-push').pendingCounts(toSend)))), tag: 'neworder', data: {} }); }   // B3: labels from identity
      catch (e) { console.error('flushStaffPushQueue: fanout failed', (e && (e.code || e.name)) || 'error'); }   // S2 / Codex #415: no message (a read error can carry a path)
    }
  }
);

// sweepStuckOrders (Phase 2c) — scheduled ~2 min. Alert dispatch staff ONCE when an order is stuck:
// a ready delivery with no driver past config/push/unassigned_ms, or any live order aging past
// aging_ms. Dedupe via an admin-only marker staff_push_alerted/<orderId> (NOT a field on the order —
// that would mutate the order and re-fire every /orders trigger). Cleared when the order recovers.
// isStuck/stuckDedupe are pure + unit-tested; the assignment is read from the `_delivery` task, the
// same task dispatch's board-model.assignedDriverId keys off. NOT money-path (a nudge).
exports.sweepStuckOrders = onSchedule(
  // RTDB egress Stage 1: 2min → 5min. This sweep only fires a staff nudge on a stuck order (no money/heal path);
  // 5-min detection latency on a stuck-order alert is fine, and it cuts this scan's /orders+/tasks reads 60%.
  // (sweepPendingOrders stays 1-min — its heal/offer pass is strand-recovery-critical and wants the frequency.)
  { schedule: 'every 5 minutes', region: 'us-central1', timeoutSeconds: 120, memory: '256MiB' },
  async () => {
    const db = getDatabase();
    const now = Date.now();
    const [ordersSnap, tasksSnap, cfgSnap, alertedSnap] = await Promise.all([
      db.ref('orders').once('value'),
      db.ref('tasks').once('value'),
      db.ref('config/push').once('value'),
      db.ref('staff_push_alerted').once('value'),
    ]);
    const orders = ordersSnap.val() || {};
    const tasks = tasksSnap.val() || {};
    const cfg = cfgSnap.val() || {};
    const alerted = alertedSnap.val() || {};
    const thresholds = {
      unassignedMs: (typeof cfg.unassigned_ms === 'number' && cfg.unassigned_ms > 0) ? cfg.unassigned_ms : 600000,   // 10 min
      agingMs: (typeof cfg.aging_ms === 'number' && cfg.aging_ms > 0) ? cfg.aging_ms : 1500000,                       // 25 min
    };

    for (const [orderId, order] of Object.entries(orders)) {
      const deliveryTask = tasks[`${orderId}_delivery`] || null;
      const result = isStuck(order, deliveryTask, now, thresholds);
      const action = stuckDedupe(alerted[orderId] === true, result.stuck);
      if (action === 'alert') {
        // Mark BEFORE the send so a fan-out failure can't cause a re-alert next sweep (send is a nudge;
        // the marker is the dedupe source of truth). fanoutStaffPush never rejects; wrap anyway.
        await db.ref(`staff_push_alerted/${orderId}`).set(true);
        try {
          await fanoutStaffPush(db, { ...formatStuck(order, result), tag: `stuck:${orderId}`, data: { orderId } });
        } catch (e) { console.error('sweepStuckOrders: fanout failed', (e && (e.code || e.name)) || 'error'); }   // S2 / Codex #415: no order id, no message
      } else if (action === 'clear') {
        await db.ref(`staff_push_alerted/${orderId}`).remove();   // recovered/terminal → drop the marker
      }
    } await merchantHooks.safeRejectRepair(db, orders, now);   // h1 A-R1 — never throws; after the existing loop, same snapshot
  }
);

exports.notifyDriverOnAssignment = onValueWritten(
  {
    ref: '/tasks/{taskId}',
    region: 'us-central1'
  },
  async (event) => {
    const before = event.data.before.val();
    const after = event.data.after.val();

    // Task was deleted — nothing to do
    if (!after) return;

    // Only fire on pickup tasks (one push per order)
    if (after.type !== 'pickup') return;

    // Detect new assignment: assigned_driver_id changed null → driver UID
    const oldDriverId = before?.assigned_driver_id || null;
    const newDriverId = after.assigned_driver_id || null;
    if (!newDriverId) return;
    if (oldDriverId === newDriverId) return; // no change

    const db = getDatabase();

    // S1a §14.2 — never push an assignment to a DEACTIVATED driver (a backstop; §2 blocks the assignment itself when closed).
    if ((await db.ref(`driver_accounts/${newDriverId}/deactivated`).once('value')).val() === true) {
      console.warn(`notifyDriverOnAssignment: target ${newDriverId} is deactivated — no push`);
      return;
    }

    // Look up the order for the notification body
    const orderSnap = await db.ref(`orders/${after.order_id}`).once('value');
    const order = orderSnap.val();

    // S3f (gate finding A): if the order is cancelled but this pickup just got assigned, a race revived it
    // — e.g. the sweeper's finalize landing in cancelOrder's read→update gap. This trigger fires on exactly
    // that pickup null→driver transition, so it's the enforcement point: UNDO the revived assignment (back
    // to cancelled) and never push a driver for a cancelled order. Closes the cancel-revival residual.
    if (order && order.status === 'cancelled') {
      const undo = {};
      for (const tt of ['pickup', 'delivery']) {
        undo[`tasks/${after.order_id}_${tt}/assigned_driver_id`] = null;
        undo[`tasks/${after.order_id}_${tt}/status`] = 'cancelled';
        undo[`tasks/${after.order_id}_${tt}/assignment_deadline`] = null;
      }
      undo[`tasks/${after.order_id}_delivery/half_claim_since`] = null;
      await db.ref().update(undo);
      console.warn(`notifyDriverOnAssignment: ${after.order_id} is cancelled — undid revived assignment, no push`);
      return;
    }

    const title = '¡Nuevo pedido!';
    const body = order
      ? `${order.customer_name || 'Cliente'} · L${order.total ?? '—'}`
      : `Pedido #${after.order_id}`;

    // Dual-transport (FCM native first, web-push fallback). No-op if the driver
    // has no push transport — they'll see the in-app card when they look.
    await sendDriverPush(db, newDriverId, {
      title,
      body,
      tag: `order-${after.order_id}`,
      data: { order_id: after.order_id }
    });
  }
);

// ============================================================
// onOrderCancelled — sync cancellation to the KDS Google Sheet
// ============================================================
//
// When a dispatcher cancels an order, /orders/{id}/status flips to
// "cancelled". The kitchen display reads from a Google Sheet (legacy
// pipeline) and has no idea the order was killed unless we tell it.
//
// This function watches /orders/{id}/status. When it transitions
// to "cancelled", it finds the matching row in the KDS sheet by
// order_id (column B, "Orden") and updates its Estado column
// (column I) from "Nuevo" to "Cancelado".
//
// The KDS frontend detects "Cancelado" and renders a struck-through
// red card + plays an alert sound the first time each cancellation
// appears.
//
// Auth: function uses Application Default Credentials (the Cloud
// Function's service account). That SA email must be granted Editor
// access to the spreadsheet — share the sheet with the SA email
// shown in Firebase Console → Project Settings → Service accounts.
//
// Idempotency: if the row's Estado is already "Cancelado", we skip
// the write. Cheap protection against duplicate triggers.

exports.onOrderCancelled = onValueWritten(
  {
    ref: '/orders/{orderId}/status',
    region: 'us-central1'
  },
  async (event) => {
    const before = event.data.before.val();
    const after = event.data.after.val();

    // Only fire on transitions INTO cancelled
    if (after !== 'cancelled') return;
    if (before === 'cancelled') return;

    const orderId = event.params.orderId;

    // [F2-r4] DURABLE task/driver cleanup runs FIRST — NEVER behind the KDS_SHEET_ID early-return or the
    // Sheets try/catch. The inline cancelOrderCore update is the fast path; this trigger guarantees eventual
    // consistency (idempotent: already-cancelled task = no-op; driver released only if still on this order).
    try {
      const db = getDatabase();
      const order = (await db.ref(`orders/${orderId}`).once('value')).val();
      if (order) await cleanupTasksAndDriver({ db }, orderId, order, Date.now());
    } catch (e) {
      console.error(`onOrderCancelled: task/driver cleanup failed for ${orderId}`, e && e.message);
    }

    // KDS sheet sync — best-effort telemetry, AFTER the money/ops-critical cleanup above.
    if (!KDS_SHEET_ID) {
      console.warn('onOrderCancelled: KDS_SHEET_ID not configured, skipping KDS sync');
      return;
    }
    console.log(`onOrderCancelled: order ${orderId} → cancelled, syncing to KDS sheet`);

    try {
      const auth = new google.auth.GoogleAuth({
        scopes: ['https://www.googleapis.com/auth/spreadsheets']
      });
      const sheets = google.sheets({ version: 'v4', auth });

      // Read all rows in columns A:I to find the matching order_id
      // (Column B = Orden / order_id; Column I = Estado)
      const range = `${KDS_SHEET_NAME}!A2:I1000`;
      const readRes = await sheets.spreadsheets.values.get({
        spreadsheetId: KDS_SHEET_ID,
        range
      });
      const rows = readRes.data.values || [];

      // Walk rows newest-last; orderId is in column B (index 1)
      // We update ALL matching rows (defensive — should only be one)
      const updates = [];
      rows.forEach((row, idx) => {
        const rowOrderId = row[1];
        const rowEstado = row[8];
        if (rowOrderId === orderId && rowEstado !== 'Cancelado') {
          // Sheet rows are 1-indexed and we started at row 2, so
          // sheet row number = idx + 2
          const sheetRowNum = idx + 2;
          updates.push({
            range: `${KDS_SHEET_NAME}!I${sheetRowNum}`,
            values: [['Cancelado']]
          });
        }
      });

      if (updates.length === 0) {
        console.log(`onOrderCancelled: order ${orderId} not found in KDS sheet (or already Cancelado)`);
        return;
      }

      await sheets.spreadsheets.values.batchUpdate({
        spreadsheetId: KDS_SHEET_ID,
        requestBody: {
          valueInputOption: 'RAW',
          data: updates
        }
      });

      console.log(`onOrderCancelled: updated ${updates.length} row(s) for order ${orderId}`);
    } catch (err) {
      console.error(`onOrderCancelled: failed for order ${orderId}`, err.message);
      // Don't throw — we don't want to retry on auth/permissions errors
      // forever. Log and let the dispatcher's UI feedback handle the user.
    }
  }
);

// ============================================================
// notifyDriverOnCancellation — Web Push to the assigned driver when an order is cancelled
// ============================================================
//
// When an order is cancelled, the previously-assigned driver may have already
// received a "new order" push (or be working it). Without an active alert
// they'd open the app to a missing card with no explanation. This function
// sends a follow-up push so the driver is informed immediately.
//
// Uses the SAME push `tag` as the original assignment notification
// (`order-${orderId}`). On Android this REPLACES the original banner —
// effectively a clean retraction. On iOS, banners stack (the platform
// doesn't dedupe by tag), but both lead to the same correct in-app state
// via the existing cancellation guards in acceptTask/pickupComplete/
// completeTask, so a stale tap is safe.
//
// No-op cases (silent skips):
//   - Cancellation happened before assignment (assigned_driver_id is null)
//   - Driver has no push_subscription on file
//   - Dead subscription (404/410): clears the stale subscription record
//
// Trigger model: watches /orders/{orderId}/status (single fire per order),
// then reads the pickup task to find the assigned driver. Mirrors
// onOrderCancelled's trigger pattern. We don't trigger on /tasks/{id}/status
// because that would fire twice per order (pickup + delivery both flip).

exports.notifyDriverOnCancellation = onValueWritten(
  {
    ref: '/orders/{orderId}/status',
    region: 'us-central1'
  },
  async (event) => {
    const before = event.data.before.val();
    const after = event.data.after.val();

    // Only fire on transitions INTO cancelled
    if (after !== 'cancelled') return;
    if (before === 'cancelled') return;

    const orderId = event.params.orderId;
    const db = getDatabase();

    // Find the assigned driver via the pickup task. cancelOrder() flips the
    // task status to 'cancelled' but does NOT clear assigned_driver_id, so
    // it survives intact for us to read.
    const pickupTaskId = `${orderId}_pickup`;
    const pickupSnap = await db.ref(`tasks/${pickupTaskId}`).once('value');
    const pickup = pickupSnap.val();
    const driverId = pickup?.assigned_driver_id || null;

    if (!driverId) {
      console.log(`notifyDriverOnCancellation: order ${orderId} cancelled before assignment, no push needed`);
      return;
    }

    // Look up the cancel reason (optional — included in body if present, truncated)
    let reason = null;
    try {
      const reasonSnap = await db.ref(`orders/${orderId}/cancel_reason`).once('value');
      reason = reasonSnap.val();
    } catch (e) {
      // Non-fatal — proceed without reason
    }

    const title = '❌ Pedido cancelado';
    let body = `Pedido #${orderId}`;
    if (reason && typeof reason === 'string' && reason.trim().length > 0) {
      // Truncate at 50 chars to fit lock-screen banner without breaking layout
      const trimmed = reason.length > 50 ? reason.slice(0, 47) + '...' : reason;
      body = `${body}: ${trimmed}`;
    }

    // Same dual-transport path as assignment; tag matches so the cancel banner
    // replaces the new-order banner on the device.
    await sendDriverPush(db, driverId, {
      title,
      body,
      tag: `order-${orderId}`,
      data: { order_id: orderId, cancelled: true }
    });
  }
);

// ============================================================
// Driver push-token registration (native FCM) + reachability upkeep
// ============================================================

// registerDriverPushToken — the native app calls this (authenticated) to
// register its FCM token. The token lives on the SERVER-ONLY
// /driver_push_tokens path (never world-readable /drivers); we materialize
// /drivers/{uid}/push_reachable so dispatch sees reachability without seeing
// tokens. Idempotent — safe to call on every refresh / app start.
exports.registerDriverPushToken = onCall({ region: 'us-central1' }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Sign in required');
  await assertDriverCallerActive(uid, request.auth?.token, { db: getDatabase(), auth: getAuth(), HttpsError });   // S1a §6
  const token = String(request.data?.token || '').trim();
  if (!token) throw new HttpsError('invalid-argument', 'token required');

  const db = getDatabase();
  await db.ref(`driver_push_tokens/${uid}`).set({
    token,
    owner_uid: uid,
    platform: request.data?.platform || 'android',
    app_build: request.data?.app_build || null,
    last_seen: ServerValue.TIMESTAMP
  });
  const reachable = await refreshPushReachable(db, uid);
  console.log(`registerDriverPushToken: ${uid} registered (reachable=${reachable})`);
  return { ok: true, push_reachable: reachable };
});

// unregisterDriverPushToken — called on logout / notifications-off to drop the
// FCM token and recompute reachability.
exports.unregisterDriverPushToken = onCall({ region: 'us-central1' }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Sign in required');
  await assertDriverCallerActive(uid, request.auth?.token, { db: getDatabase(), auth: getAuth(), HttpsError });   // S1a §6
  const db = getDatabase();
  await db.ref(`driver_push_tokens/${uid}`).remove();
  const reachable = await refreshPushReachable(db, uid);
  return { ok: true, push_reachable: reachable };
});

// onDriverSubscriptionChange — keeps push_reachable in sync for the PWA
// web-push path, which still writes /drivers/{uid}/push_subscription directly
// from the client. (FCM updates push_reachable via the callables above.)
exports.onDriverSubscriptionChange = onValueWritten(
  { ref: '/drivers/{uid}/push_subscription', region: 'us-central1' },
  async (event) => {
    await refreshPushReachable(getDatabase(), event.params.uid);
  }
);

// ============================================================
// Native location ingest — server-mediated shift + ingestDriverLocation
// ============================================================
//
// The native app's background-location uploader (Step 2c) POSTs to
// ingestDriverLocation with a per-shift opaque bearer token. Pure decision
// logic (geofence, batch ordering, token validation) lives in ./driver-ingest
// and is unit-tested; these wrappers do the db side effects. See ADR 0003.

const INGEST_TOKEN_TTL_MS = 16 * 60 * 60 * 1000;  // 16h — covers a long shift (Candidate B: no refresh)
const INGEST_MAX_AGE_MS = 5 * 60 * 1000;          // drop points older than 5 min
const INGEST_MAX_FUTURE_SKEW_MS = 2 * 60 * 1000;  // drop absurd-future points (clock skew)
const INGEST_GEOFENCE_RADIUS_M = 50;              // matches the client RESTAURANT.geofence_radius_m
const INGEST_RATE_MAX = 120;                      // per driver per window
const INGEST_RATE_WINDOW_MS = 60 * 1000;
const ingestRate = new Map();                     // uid -> { count, windowStart } (per-instance soft guard)

// startDriverShift — server-mediated clock-in. Atomically sets active/status/
// shift id/location_source and, for native clients, mints a hashed per-shift
// ingest token (returns the RAW token once, stores only its hash). PWA clients
// pass platform!=='native' and just get the clock-in (no token).
exports.startDriverShift = onCall({ region: 'us-central1' }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Sign in required');
  await assertDriverCallerActive(uid, request.auth?.token, { db: getDatabase(), auth: getAuth(), HttpsError }); await require('./driver-consent').assertContactConsent(getDatabase(), uid, HttpsError);   // S1a §6; V-7: the contact-consent gate (flagged)
  const crypto = require('crypto');
  const db = getDatabase();
  const svcDb = await pickHandle(db);   // S1a §3 — the shift-open write is rules-bound (new-shift transition gate)
  const isNativeClient = request.data?.platform === 'native';
  const deviceId = request.data?.device_id || null;
  const now = Date.now();
  const shiftId = crypto.randomUUID();
  // brand-agnostic server r3 §A: the clock-in clears current_restaurant_id below — record a non-null prior as the return base
  const priorRid = (await db.ref(`drivers/${uid}/current_restaurant_id`).once('value')).val();

  const updates = {
    [`drivers/${uid}/active`]: true,
    [`drivers/${uid}/status`]: 'available',
    [`drivers/${uid}/shift_started_at`]: ServerValue.TIMESTAMP,
    [`drivers/${uid}/last_ping`]: ServerValue.TIMESTAMP,
    [`drivers/${uid}/current_task_id`]: null,
    // S1 #4: explicitly clear the hub snapshot on clock-in. The syncDriverHub trigger fires only on
    // current_task_id CHANGES, so an already-null→null write here would not fire it — clear directly
    // (mirrors endDriverShift) so a stale hub from an abnormal prior shift end can't survive.
    [`drivers/${uid}/current_hub_lat`]: null,
    [`drivers/${uid}/current_hub_lng`]: null,
    [`drivers/${uid}/current_restaurant_id`]: null,
    [`drivers/${uid}/current_hub_task_id`]: null,
    [`drivers/${uid}/current_shift_id`]: shiftId,
    [`drivers/${uid}/break_since`]: null,   // Pausa: a new shift never starts paused (svc-assigner clear-only grant)
    [`drivers/${uid}/location_source`]: isNativeClient ? 'native' : 'pwa'
  };

  let ingestToken = null;
  if (isNativeClient) {
    const priorHash = (await db.ref(`drivers/${uid}/ingest_token_hash`).once('value')).val();
    if (priorHash) updates[`driver_tokens/${priorHash}`] = null;  // revoke prior token
    ingestToken = crypto.randomBytes(32).toString('hex');
    const hash = hashToken(ingestToken);
    updates[`driver_tokens/${hash}`] = {
      uid, shift_id: shiftId, device_id: deviceId,
      issued_at: now, expires_at: now + INGEST_TOKEN_TTL_MS, revoked_at: null
    };
    updates[`drivers/${uid}/ingest_token_hash`] = hash;
  }

  const shiftOpen = withReturnCopy(updates, priorRid, `drivers/${uid}/`);   // r3 §A
  await svcWriteOrFallback(db, svcDb, (h) => h.ref().update(shiftOpen), { site: 'startDriverShift', target: uid });   // S1a §3 — rules-bound shift-open (new-shift transition requires the target eligible)
  console.log(`startDriverShift: ${uid} on shift ${shiftId} (source=${isNativeClient ? 'native' : 'pwa'})`);
  return { ok: true, shift_id: shiftId, location_source: isNativeClient ? 'native' : 'pwa', ingest_token: ingestToken };
});

// endDriverShift — server-mediated clock-out. Revokes (deletes) the ingest
// token, clears shift id + hub snapshot, and clocks the driver off.
exports.endDriverShift = onCall({ region: 'us-central1' }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Sign in required');
  await assertDriverCallerActive(uid, request.auth?.token, { db: getDatabase(), auth: getAuth(), HttpsError });   // S1a §6
  const db = getDatabase();
  // brand-agnostic server r3 §A: current_restaurant_id read together with the token hash — the clock-out clears it below
  const [hash, priorRid] = (await Promise.all([db.ref(`drivers/${uid}/ingest_token_hash`).once('value'), db.ref(`drivers/${uid}/current_restaurant_id`).once('value')])).map((sn) => sn.val());
  const updates = {
    [`drivers/${uid}/active`]: false,
    [`drivers/${uid}/status`]: 'off_shift',
    [`drivers/${uid}/shift_ended_at`]: ServerValue.TIMESTAMP,
    [`drivers/${uid}/break_since`]: null,   // Pausa: clocking off ends the pause
    [`drivers/${uid}/current_shift_id`]: null,
    [`drivers/${uid}/current_task_id`]: null,
    [`drivers/${uid}/current_hub_lat`]: null,
    [`drivers/${uid}/current_hub_lng`]: null,
    [`drivers/${uid}/current_restaurant_id`]: null,
    [`drivers/${uid}/current_hub_task_id`]: null,
    [`drivers/${uid}/ingest_token_hash`]: null
  };
  if (hash) updates[`driver_tokens/${hash}`] = null;
  await db.ref().update(withReturnCopy(updates, priorRid, `drivers/${uid}/`));   // r3 §A
  console.log(`endDriverShift: ${uid} off shift`);
  return { ok: true };
});

/* s1b:begin callables */
// ============================================================================
// S1b — driver-account administration (behind config/driver_admin_enabled).
// Six callables: thin onCall wrappers that call the authorization gate INLINE
// then delegate to lib/driver-admin-ops.js. The record is the source of truth;
// Auth is a derived projection reconciled by syncDriverAuthSweep below.
//   • submitDriverProfile — the ONE driver-gated callable (shared driver guard).
//   • invite/approve/suspend/deactivate/reactivate — dispatcher-gated.
// ============================================================================
exports.inviteDriver = onCall({ region: 'us-central1' }, async (request) => {
  const uid = request.auth?.uid; const db = getDatabase(); const auth = getAuth();
  await adminOps.assertAdminEnabled(db, HttpsError);
  await adminOps.assertDispatcherCaller(uid, request.auth?.token, { db, auth, HttpsError });   // S1b §2.0 dispatcher gate
  return adminOps.inviteDriver(
    { name: request.data?.name, phone: request.data?.phone, email: request.data?.email, uid: request.data?.uid, actorUid: uid },
    { db, auth, HttpsError, now: Date.now() });
});

exports.submitDriverProfile = onCall({ region: 'us-central1' }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Sign in required');
  if (request.auth?.token?.customer === true) throw new HttpsError('permission-denied', 'Solo repartidores.');
  const db = getDatabase(); const auth = getAuth();
  await adminOps.assertAdminEnabled(db, HttpsError);
  await assertDriverCallerActive(uid, request.auth?.token, { db, auth, HttpsError });   // S1b §2.2 shared driver guard
  return adminOps.submitDriverProfile(
    { uid, name: request.data?.name, phone: request.data?.phone, vehicle: request.data?.vehicle, plate: request.data?.plate },
    { db, auth, HttpsError, now: Date.now() });
});

exports.approveDriver = onCall({ region: 'us-central1' }, async (request) => {
  const uid = request.auth?.uid; const db = getDatabase(); const auth = getAuth();
  await adminOps.assertAdminEnabled(db, HttpsError);
  await adminOps.assertDispatcherCaller(uid, request.auth?.token, { db, auth, HttpsError });   // S1b §2.0 dispatcher gate
  return adminOps.approveDriver({ uid: request.data?.uid, actorUid: uid, firstName: request.data?.first_name }, { db, auth, HttpsError, now: Date.now() });   // first_name OPTIONAL (PLAN-3a-capp-member-reads (5))
});

exports.setDriverSuspended = onCall({ region: 'us-central1' }, async (request) => {
  const uid = request.auth?.uid; const db = getDatabase(); const auth = getAuth();
  await adminOps.assertAdminEnabled(db, HttpsError);
  await adminOps.assertDispatcherCaller(uid, request.auth?.token, { db, auth, HttpsError });   // S1b §2.0 dispatcher gate
  return adminOps.setDriverSuspended({ uid: request.data?.uid, actorUid: uid }, { db, auth, HttpsError, now: Date.now() });
});

exports.setDriverDeactivated = onCall({ region: 'us-central1' }, async (request) => {
  const uid = request.auth?.uid; const db = getDatabase(); const auth = getAuth();
  await adminOps.assertAdminEnabled(db, HttpsError);
  await adminOps.assertDispatcherCaller(uid, request.auth?.token, { db, auth, HttpsError });   // S1b §2.0 dispatcher gate
  return adminOps.setDriverDeactivated(
    { uid: request.data?.uid, actorUid: uid, cashAttested: request.data?.cash_attested === true },
    { db, auth, HttpsError, now: Date.now() });
});

exports.reactivate = onCall({ region: 'us-central1' }, async (request) => {
  const uid = request.auth?.uid; const db = getDatabase(); const auth = getAuth();
  await adminOps.assertAdminEnabled(db, HttpsError);
  await adminOps.assertDispatcherCaller(uid, request.auth?.token, { db, auth, HttpsError });   // S1b §2.0 dispatcher gate
  return adminOps.reactivate({ uid: request.data?.uid, actorUid: uid }, { db, auth, HttpsError, now: Date.now() });
});

// PLAN-3a-capp-member-reads (5): set / replace a driver's customer-facing FIRST NAME (driver_accounts/<uid>/first_name — what the
// customer's rating sheet shows as «Tu repartidor, {Nombre}»). Dispatcher-gated like every S1b op.
exports.setDriverFirstName = onCall({ region: 'us-central1' }, async (request) => {
  const uid = request.auth?.uid; const db = getDatabase(); const auth = getAuth();
  await adminOps.assertAdminEnabled(db, HttpsError);
  await adminOps.assertDispatcherCaller(uid, request.auth?.token, { db, auth, HttpsError });   // S1b §2.0 dispatcher gate
  return adminOps.setDriverFirstName({ uid: request.data?.uid, actorUid: uid, firstName: request.data?.first_name }, { db, auth, HttpsError, now: Date.now() });
});

// Auth-sync sweep — ALL accounts (small count), every 15 min, runs regardless of the kill switch so a crashed
// transition's Auth drift always converges (N3). Reconciles disabled⟺deactivated and the revoke_after cutoff.
exports.syncDriverAuthSweep = onSchedule(
  { schedule: 'every 15 minutes', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 120, memory: '256MiB' },
  async () => {
    const out = await adminOps.sweepAuthSync({ db: getDatabase(), auth: getAuth(), now: Date.now() });
    console.log(`syncDriverAuthSweep: total=${out.total} synced=${out.synced} errors=${out.errors}`);
  }
);
/* s1b:end callables */
// ingestDriverLocation — native uploader POSTs { locations: [{ ts, lat, lng,
// accuracy?, heading?, speed? }] } with Authorization: Bearer <opaque token>.
// Token -> uid (hash lookup), freshness + shift-binding checks, batch ordering
// (offline-replay safe), server geofence (native only, fail-closed on non-
// x_pizza), persist the final point + any status transition.
exports.ingestDriverLocation = onRequest({ region: 'us-central1' }, async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });

  // The token rides in a CUSTOM header, not Authorization: Bearer — Cloud
  // Functions gen2 reserves Authorization for Google IAM auth and rejects an
  // opaque bearer at the infra layer before it reaches us. Transistorsoft's
  // uploader sends custom headers, so this works for the native path too.
  const raw = (req.get('x-driver-token') || '').trim();
  if (!raw) return res.status(401).json({ error: 'missing token' });

  const db = getDatabase();
  const tokenRec = (await db.ref(`driver_tokens/${hashToken(raw)}`).once('value')).val();
  if (!tokenRec) return res.status(401).json({ error: 'invalid token' });
  const uid = tokenRec.uid;

  // S1a §8 (codex r1 P1-1) — a DEACTIVATED driver's opaque token is immediately dead (Auth revoke does not invalidate it);
  // a SUSPENDED driver (enabled:false, not deactivated) keeps ingesting to finish held work.
  if ((await db.ref(`driver_accounts/${uid}/deactivated`).once('value')).val() === true) {
    return res.status(403).json({ error: 'deactivated' });
  }

  // Per-uid rate limit (per-instance soft guard; harden with a shared store before scale).
  const nowMs = Date.now();
  const rl = ingestRate.get(uid);
  if (!rl || nowMs - rl.windowStart > INGEST_RATE_WINDOW_MS) {
    ingestRate.set(uid, { count: 1, windowStart: nowMs });
  } else if (rl.count >= INGEST_RATE_MAX) {
    console.warn(`ingestDriverLocation: rate limit hit for ${uid}`);
    return res.status(429).json({ error: 'rate_limited' });
  } else {
    rl.count++;
  }

  const driver = (await db.ref(`drivers/${uid}`).once('value')).val();
  if (!driver) return res.status(401).json({ error: 'no driver' });

  const v = validateIngestToken(tokenRec, { now: nowMs, currentShiftId: driver.current_shift_id });
  if (!v.ok) {
    console.warn(`ingestDriverLocation: token rejected for ${uid} (${v.reason})`);
    return res.status(401).json({ error: v.reason });
  }
  // Freshness: must be actively on shift (defense-in-depth beyond token revoke).
  if (driver.active !== true || driver.status === 'off_shift') {
    return res.status(403).json({ error: 'off_shift' });
  }

  // Normalize each point's ts to epoch ms (Transistorsoft sends ISO; curl sends
  // numbers). selectIngestPoints then drops any with a non-finite ts.
  const rawPoints = Array.isArray(req.body && req.body.locations) ? req.body.locations : [];
  const points = rawPoints.map((p) => (p && typeof p === 'object') ? { ...p, ts: coerceTs(p.ts) } : p);
  const accepted = selectIngestPoints(points, {
    lastLocationTs: driver.last_location_ts || 0,
    now: nowMs,
    maxAgeMs: INGEST_MAX_AGE_MS,
    maxFutureSkewMs: INGEST_MAX_FUTURE_SKEW_MS
  });
  if (accepted.length === 0) {
    // Liveness receipt (Driver Tracking · BRIEF E · Surface 1). Every point was dropped by the freshness
    // filters — a verbatim heartbeat re-post, or a rare dup/stale POST — but the AUTHENTICATED, on-shift
    // device just contacted us, so advance ONLY last_ping (server clock). Deliberately NOT last_location_ts/
    // lat/lng/status: this writes the last_ping="device alive" vs last_location_ts="fix age" split the system
    // always implied but never wrote, so position age stays honest. The full auth chain (token → hash→uid →
    // rate-limit → validateIngestToken → active/off_shift) sits ABOVE this branch, so the receipt is
    // forge-proof and can't be spammed past the existing per-uid rate limit.
    await db.ref(`drivers/${uid}/last_ping`).set(ServerValue.TIMESTAMP);
    return res.status(200).json({ ok: true, accepted: 0, dropped: points.length, liveness: true });
  }

  // Server geofence — native drivers only, fail-closed on an unresolvable/mismatched hub.
  let status = driver.status;
  const hasTask = !!driver.current_task_id;
  // brand-agnostic X1 (r3 §D): the hub comes from the restaurant's OWN identity (per-instance peek cache), AWAITED before the
  // transition is computed. Restaurant: current_restaurant_id's snapshot (S1 E4: the coords must match that identity hub; the
  // S1 version stamp — current_hub_task_id null or === current_task_id — gates it exactly as before), or an idle driver's
  // return_restaurant_id (the restaurant they last served); otherwise none — a null rid never maps to any brand.
  const ingestRid = ingestHubRid(driver);
  await trackerHold('ingest:hub', { uid, rid: ingestRid });   // test seam (inert in production)
  const ingestHub = ingestHubFor(driver, ingestRid == null ? {} : { [ingestRid]: await hubForPeek(db, ingestRid) });
  const hubOk = !!ingestHub;
  const hubLat = hubOk ? ingestHub.hubLat : null;
  const hubLng = hubOk ? ingestHub.hubLng : null;
  let arrived = false;
  if (driver.location_source === 'native' && hubOk) {
    for (const p of accepted) {
      const t = geofenceTransition({ status, hasTask, hubLat, hubLng, lat: p.lat, lng: p.lng, radiusM: INGEST_GEOFENCE_RADIUS_M });
      if (t) { status = t.status; if (t.arrivedAtRestaurant) arrived = true; }
    }
  } else if (!hubOk) {
    console.warn(`ingestDriverLocation: hub not resolvable for ${uid} (restaurant_id=${driver.current_restaurant_id}, hub rid=${ingestRid}) — geofence skipped`);
  }

  const final = accepted[accepted.length - 1];
  const updates = {
    [`drivers/${uid}/lat`]: final.lat,
    [`drivers/${uid}/lng`]: final.lng,
    [`drivers/${uid}/accuracy`]: typeof final.accuracy === 'number' ? final.accuracy : null,
    [`drivers/${uid}/heading`]: typeof final.heading === 'number' ? final.heading : null,
    [`drivers/${uid}/speed`]: typeof final.speed === 'number' ? final.speed : null,
    [`drivers/${uid}/last_location_ts`]: final.ts,
    [`drivers/${uid}/last_ping`]: ServerValue.TIMESTAMP
  };
  await db.ref().update(updates);
  // brand-agnostic X1 (r3 §D): the geofence TRANSITION commits through a transaction that aborts unless the state the decision
  // used still holds (task / shift / status / restaurant) — a hub lookup that waited cannot apply a stale transition. An abort
  // drops only the transition; the location above went through as today.
  if (status !== driver.status || arrived) {
    const same = (a, b) => (a ?? null) === (b ?? null);
    await db.ref(`drivers/${uid}`).transaction((cur) => {
      if (cur === null) return null;   // the first local pass may see no cache — retried with the server value
      if (!same(cur.current_task_id, driver.current_task_id) || !same(cur.current_shift_id, driver.current_shift_id)
        || !same(cur.status, driver.status) || !same(cur.current_restaurant_id, driver.current_restaurant_id)) return undefined;   // moved on → abort
      if (status !== driver.status) cur.status = status;
      if (arrived) cur.arrived_at_restaurant_at = ServerValue.TIMESTAMP;
      return cur;
    }, undefined, false);
  }

  // Live-tracker mirror (Phase A): push the ACTIVE drop's driver location to that order's public tracking
  // node — throttled + best-effort (must NEVER fail the ingest). Gated to the order whose _delivery leg is
  // the driver's current task AND status === 'out_for_delivery'. A stacked driver's WAITING order is never
  // mirrored (no is_active_drop → the tracker shows the locked "finishing another delivery" copy, then
  // auto-upgrades to the map when this driver becomes its active drop).
  const tf = await trackerFixesEnabled(db);   // TRACKER FIXES H4: ONE flag decision for this request
  if (tf) {
    // ON: live location ONLY, fenced at commit by mode / owner / the AUTHENTICATED shift / epoch / status / watermark (P§2)
    try {
      await trackerHold('ingest:auth', { uid, shift_id: tokenRec.shift_id });   // test seam (inert in production)
      const oid = activeDropOrderId(driver.current_task_id);
      const nowMs = Date.now();
      if (oid && Number.isFinite(final.lat) && Number.isFinite(final.lng) && Number.isFinite(final.ts) && sampleInWindow(final.ts, nowMs)) {
        const ord = (await db.ref(`orders/${oid}`).once('value')).val() || {};
        const token = ord.tracking_token;
        if (token) {
          const node = (await db.ref(`order_tracking/${token}`).once('value')).val();
          const mx = node && node.mx;
          await trackerHold('ingest:epoch', { uid, orderId: oid, epoch: mx && mx.epoch });
          if (mx && shouldMirror(node.driver_location || null, { lat: final.lat, lng: final.lng }, nowMs, { throttleMs: 12000, minMoveMeters: 40 })) {
            await trackerHold('ingest:commit', { uid, orderId: oid, epoch: mx.epoch });
            await db.ref(`order_tracking/${token}`).transaction(makeIngestUpdater({
              uidTag: tagOf(process.env.MAKE_SECRET, uid), shiftId: tokenRec.shift_id, epoch: mx.epoch,
              sample: { lat: final.lat, lng: final.lng, measured_at: final.ts },
              dest: { lat: ord.lat, lng: ord.lng },
            }));
          }
        }
      }
    } catch (e) { console.warn('ingestDriverLocation: tracker mirror (fenced) failed', e && e.message); }
  } else try {
    const oid = activeDropOrderId(driver.current_task_id);
    if (oid && Number.isFinite(final.lat) && Number.isFinite(final.lng)) {
      const [token, ordStatus, destLat, destLng] = await Promise.all([
        db.ref(`orders/${oid}/tracking_token`).once('value').then((s) => s.val()),
        db.ref(`orders/${oid}/status`).once('value').then((s) => s.val()),
        db.ref(`orders/${oid}/lat`).once('value').then((s) => s.val()),   // customer delivery coords (== delivery task destination)
        db.ref(`orders/${oid}/lng`).once('value').then((s) => s.val()),
      ]);
      if (token && ordStatus === 'out_for_delivery') {
        const prev = (await db.ref(`order_tracking/${token}/driver_location`).once('value')).val();
        if (shouldMirror(prev, { lat: final.lat, lng: final.lng }, Date.now(), { throttleMs: 12000, minMoveMeters: 40 })) {
          const patch = {
            driver_location: { lat: final.lat, lng: final.lng, at: Date.now() },
            is_active_drop: true,
          };
          // Customer pin — the delivery destination, TRANSIENT: written ONLY inside the active
          // out_for_delivery window (gated + cleared exactly like driver_location), so the always-on public
          // node stays just address_short. Omitted if the order has no resolvable coords → tracker falls
          // back to a driver-centered map (no pin, no crash).
          if (Number.isFinite(destLat) && Number.isFinite(destLng)) { patch.dest_lat = destLat; patch.dest_lng = destLng; }
          await db.ref(`order_tracking/${token}`).update(patch);
        }
      }
    }
  } catch (e) { console.warn('ingestDriverLocation: tracker mirror failed', e && e.message); }

  return res.status(200).json({ ok: true, accepted: accepted.length, dropped: points.length - accepted.length, status });
});

exports.driverDiagIngest = require('./driver-diag').driverDiagIngest; exports.closeDriverPayWeeks = require('./driver-ledger/functions').closeDriverPayWeeks; exports.getDriverPayWeek = require('./driver-ledger/functions').getDriverPayWeek; exports.markDriverWeekPaid = require('./driver-ledger/functions').markDriverWeekPaid;   // S8 driver payable ledger (driver-ledger/; tools/driver-ledger-inverse.js)
exports.rebuildLedgerNightly = require('./ledger/functions').rebuildLedgerNightly;   // LEDGER S5: the shadow ledger's nightly rebuild (ledger/rebuild.js)
exports.recordCashHandoff = require('./payouts/functions').recordCashHandoff; exports.myPendingCardConfirms = require('./payouts/functions').myPendingCardConfirms; exports.correctCardConfirm = require('./payouts/functions').correctCardConfirm; exports.deriveEvidence = require('./payouts/functions').deriveEvidence;   // PAYOUTS S3: the evidence layer (payouts/functions.js)

exports.payoutSealRun = require('./payouts/seal-function').payoutSealRun;   // PAYOUTS S5: the weekly seal (payouts/seal-function.js)
exports.payoutFiscalIssue = require('./payouts/fiscal-function').payoutFiscalIssue;   // PAYOUTS S8b: the fiscal issue worker (payouts/fiscal-function.js; inert until S8c)
exports.payoutHeldReminder = require('./payouts/held-reminder-function').payoutHeldReminder;   // PAYOUTS S7 §2.7: the daily held/confirming batch reminder (payouts/held-reminder-function.js)
// clearTrackerMirrorOnDone (Phase A) — when an order leaves 'out_for_delivery' (delivered/cancelled/etc.),
// null its public tracking node's live-driver fields so no stale location lingers (privacy + hygiene). The
// ingest mirror only WRITES while out_for_delivery; this is the paired CLEAR. Idempotent, best-effort.
exports.clearTrackerMirrorOnDone = onValueWritten(
  // retry: true — the cleanup nulls PRECISE customer coords off a PUBLIC node; a swallowed one-shot failure
  // would leave them there forever (privacy leak). Let a write failure propagate so the platform retries;
  // the null update is idempotent so retries are safe.
  { ref: '/orders/{orderId}/status', region: 'us-central1', retry: true },
  async (event) => {
    const before = event.data.before.val();
    const after = event.data.after.val();
    const db = getDatabase();
    if (await trackerFixesEnabled(db)) {   // TRACKER FIXES H3: ON → recompute from CURRENT truth (+ the fan-out); throws → retry
      if (before !== 'out_for_delivery' || after === 'out_for_delivery') return;
      const r = await recomputeOrderTracker(db, event.params.orderId);
      const ord = (await db.ref(`orders/${event.params.orderId}`).once('value')).val() || {};
      for (const uid of new Set([r && r.owner, ord.delivered_by_driver_uid].filter(Boolean))) await driverFanout(db, uid);
      return;
    }
    if (before !== 'out_for_delivery' || after === 'out_for_delivery') return;   // only the leaving edge
    const orderId = event.params.orderId;
    const token = (await db.ref(`orders/${orderId}/tracking_token`).once('value')).val();
    if (!token) return;   // permanent (no token) — nothing to clear; return so it does NOT retry forever
    // No try/catch: a transient read/write error throws → platform retries (idempotent null update).
    await db.ref(`order_tracking/${token}`).update({
      driver_location: null, is_active_drop: null, dest_lat: null, dest_lng: null,
    });
  }
);
const PAGOS = require('./payouts/pagos-functions'); exports.pagosAccess = PAGOS.pagosAccess; exports.getPagos = PAGOS.getPagos; exports.getStatement = PAGOS.getStatement; exports.getStatementOrders = PAGOS.getStatementOrders; exports.getPagosOrder = PAGOS.getPagosOrder; exports.getFiscalDoc = PAGOS.getFiscalDoc;   // PAYOUTS S11 + S8b: the portal Pagos reads (payouts/pagos-functions.js)
// PAYOUTS S10 (PLAN-payouts-s10-FINAL): the disputes endpoints + the 10-min worker (payouts/dispute-functions.js; deploy AFTER the rules)
const DISPUTES = require('./payouts/dispute-functions').makeDisputeHandlers({ checkRateLimit }); const DISPUTE_OPTS = require('./payouts/dispute-functions').OPTS;
exports.openDispute = onRequest(DISPUTE_OPTS, DISPUTES.openDispute);
exports.disputePhotoStart = onRequest(DISPUTE_OPTS, DISPUTES.disputePhotoStart);
exports.getDisputeMine = onRequest(DISPUTE_OPTS, DISPUTES.getDisputeMine);
exports.decideDispute = onRequest(DISPUTE_OPTS, DISPUTES.decideDispute);
exports.getDisputes = onRequest(DISPUTE_OPTS, DISPUTES.getDisputes);
exports.getDisputeEvidence = onRequest(DISPUTE_OPTS, DISPUTES.getDisputeEvidence);
exports.payoutDisputeWorker = require('./payouts/dispute-functions').payoutDisputeWorker;   // PAYOUTS S10: the disputes worker (repair, SLA, poster, photo sweep)

// deleteTasksOnOrderTerminal (RTDB egress Stage 1 — /tasks retention). When an order first enters a DELIVERED or
// COMPLETED status, delete its two operational task rows in real time. /tasks had no retention → 438 bloated keys
// that every 1–2min scan re-read for zero live value (~950 MB/day idle egress). A terminal order's tasks are dead
// weight (only live dispatch/driver/sweep read /tasks, all skip a terminal order), so deleting them shrinks every
// scan with ZERO change to the heal/offer logic.
// ⚠️ 'cancelled' is DELIBERATELY EXCLUDED (REALTIME_TERMINAL_STATUSES = {delivered,completed} only). Gate-check-3
// finding: notifyDriverOnCancellation fires on this SAME /status→cancelled edge and reads tasks/{id}_pickup for
// the assigned driver to notify them of the cancellation — a real-time delete would RACE it (~50% → driver not
// notified, no retry there). Cancelled tasks are reclaimed by the periodic retentionSweepTasks instead, which
// runs long after that notify. delivered/completed edges have NO task reader (verified) → race-free here.
// Runs alongside clearTrackerMirrorOnDone on the same /status leaf (Firebase allows multiple triggers).
// ── TRACKER FIXES H1b + H5 (PLAN-tracker-fixes §1.1): the order-side and driver-side recompute triggers. All retry:true; each
// reads the flag ONCE and returns when OFF. Event payloads only pick WHOM to recompute; decisions are current truth (recompute).
exports.trackerOnOrderStatus = onValueWritten(
  { ref: '/orders/{orderId}/status', region: 'us-central1', retry: true },
  async (event) => {
    const db = getDatabase();
    if (!(await trackerFixesEnabled(db))) return;
    const r = await recomputeOrderTracker(db, event.params.orderId);
    if (r && r.owner) await driverFanout(db, r.owner);
  }
);
async function trackerOnTask(event) {
  const db = getDatabase();
  if (!(await trackerFixesEnabled(db))) return;
  const taskId = event.params.taskId;
  const m = /^(.+)_(pickup|delivery)$/.exec(taskId);
  if (!m) return;
  const orderId = m[1];
  await recomputeOrderTracker(db, orderId);
  const owners = new Set();
  const b = event.data.before.val(), a = event.data.after.val();
  for (const v of [b, a]) if (typeof v === 'string' && v) owners.add(v);
  const t = (await db.ref(`tasks/${orderId}_delivery/assigned_driver_id`).once('value')).val();
  if (t) owners.add(t);
  for (const uid of owners) await driverFanout(db, uid);
}
exports.trackerOnTaskOwner = onValueWritten({ ref: '/tasks/{taskId}/assigned_driver_id', region: 'us-central1', retry: true }, trackerOnTask);
// stacked-seq r5 T7: the out-of-sequence detector — a whole-node task trigger that returns after ONE in-memory check unless the
// write is a DELIVERY task's completion; then delivery-time evidence only, and ONE create-only alert (sequencing/detector.js)
exports.detectOutOfSequence = onValueWritten({ ref: '/tasks/{taskId}', region: 'us-central1', retry: true }, async (event) => {
  const before = event.data.before.val(); const after = event.data.after.val();
  if (!require('./sequencing/detector').isDeliveryCompletion(event.params.taskId, before, after)) return;
  await require('./sequencing/detector').detectOutOfSequence({ db: getDatabase(), taskId: event.params.taskId, before, after });
});
exports.trackerOnTaskStatus = onValueWritten({ ref: '/tasks/{taskId}/status', region: 'us-central1', retry: true }, async (event) => {
  const db = getDatabase();
  if (!(await trackerFixesEnabled(db))) return;
  const m = /^(.+)_(pickup|delivery)$/.exec(event.params.taskId);
  if (!m) return;
  await recomputeOrderTracker(db, m[1]);
  const owner = (await db.ref(`tasks/${event.params.taskId}/assigned_driver_id`).once('value')).val();
  if (owner) await driverFanout(db, owner);
});
async function trackerOnDriver(event) {
  const db = getDatabase();
  if (!(await trackerFixesEnabled(db))) return;
  await driverFanout(db, event.params.uid);
}
exports.trackerOnDriverPointer = onValueWritten({ ref: '/drivers/{uid}/current_task_id', region: 'us-central1', retry: true }, trackerOnDriver);
exports.trackerOnDriverActive = onValueWritten({ ref: '/drivers/{uid}/active', region: 'us-central1', retry: true }, trackerOnDriver);
exports.trackerOnDriverShiftId = onValueWritten({ ref: '/drivers/{uid}/current_shift_id', region: 'us-central1', retry: true }, trackerOnDriver);

exports.deleteTasksOnOrderTerminal = onValueWritten(
  // retry: true + idempotent null-update → a transient failure retries safely (never strands a bloated node).
  { ref: '/orders/{orderId}/status', region: 'us-central1', retry: true },
  async (event) => {
    const before = event.data.before.val();
    const after = event.data.after.val();
    // ENTERING-terminal edge ONLY — fire once when an order first goes delivered/completed. A terminal→terminal
    // or live→live write is a no-op. A LIVE order (new/preparing/ready/out_for_delivery/pending_payment/scheduled/
    // releasing) — and a CANCELLED order — never matches `after` → their tasks are untouched here.
    if (!entersTerminalEdge(before, after, REALTIME_TERMINAL_STATUSES)) return;
    const orderId = event.params.orderId;
    const db = getDatabase();
    // Capture a durable driver→order attribution (CAS, first-writer-wins) and delete both task legs. These are two
    // SEPARATE writes (the attribution CAS can't live in a multi-path update); the delete is unconditional and
    // load-bearing — the whole attribution step is wrapped so ANY failure skips attribution but STILL deletes.
    // This trigger is the only deleter on the delivered/completed edge, but the attribution is the task's driver AT
    // HANDLER-READ TIME, not an atomic snapshot of the terminal instant (see driver-attribution.js header — a
    // dispatch reassignment racing this async handler can mis-attribute; rare, non-money). Idempotent + retry-safe.
    await captureDeliveryAttributionAndDelete(db, orderId);
  }
);

// retentionSweepTasks (RTDB egress Stage 1 — periodic drain + backstop). Reclaims tasks the real-time trigger
// doesn't: CANCELLED orders (excluded above to avoid the notifyDriverOnCancellation race) + ORPHANS (task whose
// order no longer exists) + a one-time drain of the accumulated 438. Runs infrequently (6h → 4 scans/day, a
// rounding error vs the 720+/day that caused the bloat). ⚠️ DRY-RUN by DEFAULT: gated on config/retention/
// tasks_mode — 'execute' deletes, anything else (incl. absent) logs the count + a sample and deletes NOTHING.
// Owner: deploy → read the dry-run log (or "Run now" in Cloud Scheduler for an immediate one) → review the count
// → set config/retention/tasks_mode='execute'. Uses HEAL_TERMINAL_STATUSES (ALL terminal incl. cancelled).
exports.retentionSweepTasks = onSchedule(
  { schedule: 'every 6 hours', region: 'us-central1', timeoutSeconds: 300, memory: '256MiB' },
  async () => {
    // Thin wrapper: the execute body (delete + per-candidate attribution backstop, both fresh-re-read + isolated)
    // lives in retention-sweep.js so it is executably testable. HEAL_TERMINAL_STATUSES (ALL terminal incl.
    // cancelled) is injected for the DELETE; the attribution backstop itself is delivered/completed-only.
    const db = getDatabase();
    const r = await runRetentionSweep(db, { healTerminalStatuses: HEAL_TERMINAL_STATUSES });
    if (r.mode === 'dry_run') {
      console.log(`retentionSweepTasks: DRY-RUN — would delete ${r.candidates.length}/${r.total} tasks. sample=${JSON.stringify(r.candidates.slice(0, 10))}. Set config/retention/tasks_mode='execute' to delete.`);
    } else {
      console.log(`retentionSweepTasks: execute — deleted ${r.confirmed}, skipped ${r.skipped} (raced-live) of ${r.candidates.length} candidates (${r.total} tasks)`);
    }
  }
);

// ============================================================
// syncDriverHub — server-writes the driver's per-restaurant hub snapshot (S1 E3)
// ============================================================
//
// current_hub_lat/lng + current_restaurant_id are dispatcher-only/server-managed (database.rules.json),
// so the driver app can't write them. This trigger derives them from the driver's current_task_id
// whenever it changes:
//   pickup task   → set the pickup-approach hub (destination_lat/lng + restaurant_id)
//   delivery task → keep the linked-pickup hub (no-op, or BACKFILL a lagged/absent one)
//   null/unknown  → clear (→ returning to the X. Pizza base via the geofence fallback)
// The geofence (ingestDriverLocation + the client checkGeofenceTransition) reads this snapshot, so a
// la_musa order geofences/navigates to La Musa while X. Pizza stays on its hub.
//
// Idempotent recheck (watch-point #1): a slow/out-of-order event can fire after current_task_id has
// already advanced. We re-read the LIVE value (the driver record, as late as possible before writing)
// and act only if it still equals the event's after-value (syncDriverHubUpdate). The residual sub-ms
// window between that read and the write is deliberately tolerated rather than locked behind a
// transaction on the driver node — that node takes high-frequency GPS writes, so a transaction would
// contend badly. A residual stale write is benign: x_pizza-harmless (hub == x_pizza either way), the
// next current_task_id change re-resolves it, and the geofence fail-closes on a mismatched hub (plus
// the 90s-ping staleness backstop). The trigger writes only current_hub_* (never current_task_id), so
// it cannot recurse.
exports.syncDriverHub = onValueWritten(
  { ref: '/drivers/{uid}/current_task_id', region: 'us-central1' },
  async (event) => {
    const uid = event.params.uid;
    const afterTaskId = event.data.after.val();   // new current_task_id (null on clear)
    const db = getDatabase();

    // Minimal task map: the after-task + (for a delivery) its linked pickup — never read all of /tasks.
    const tasks = {};
    if (afterTaskId != null) {
      const t = (await db.ref(`tasks/${afterTaskId}`).once('value')).val();
      if (t) {
        tasks[afterTaskId] = t;
        if (t.type === 'delivery' && t.linked_task_id) {
          const pk = (await db.ref(`tasks/${t.linked_task_id}`).once('value')).val();
          if (pk) tasks[t.linked_task_id] = pk;
        }
      }
    }

    // Recheck read AS LATE AS POSSIBLE: the live driver gives both the fresh current_task_id and the
    // existing hub snapshot in one read.
    const driver = (await db.ref(`drivers/${uid}`).once('value')).val() || {};
    const freshTaskId = driver.current_task_id ?? null;
    const existingHub = {
      current_restaurant_id: driver.current_restaurant_id ?? null,
      current_hub_lat: driver.current_hub_lat ?? null,
      current_hub_lng: driver.current_hub_lng ?? null,
    };

    const update = syncDriverHubUpdate(afterTaskId, freshTaskId, tasks, existingHub);
    if (!update) return;   // diverged (out-of-order) or no-op → nothing to write
    await db.ref(`drivers/${uid}`).update(update);
  }
);

// ============================================================
// sendOrderStatusNotifications — Customer WhatsApp on status changes
// ============================================================
//
// Watches /orders/{orderId}/status and sends a WhatsApp to the customer for
// each meaningful status transition. Three messages handled here:
//   - out_for_delivery → "driver is on the way"
//   - delivered        → "enjoy your pizza, reply if any issue"
//   - cancelled        → "your order was cancelled"
//
// The fourth message ("order received") is sent directly by createOrder
// because it needs the tracking_token immediately at order creation.
//
// Idempotency:
//   - Each transition only sends once (we check before vs after).
//   - If WhatsApp send fails, we don't retry — the customer just doesn't
//     get the message. Better than risking duplicates.
//
// Fail-safe:
//   - Wrapped in try/catch; any failure is logged but never throws.
//   - Reads /config/whatsapp_enabled kill switch first.

exports.sendOrderStatusNotifications = onValueWritten(
  {
    ref: '/orders/{orderId}/status',
    region: 'us-central1'
  },
  async (event) => {
    const before = event.data.before.val();
    const after = event.data.after.val();
    const orderId = event.params.orderId;

    // No-op cases
    if (!after) return;                    // status cleared
    if (before === after) return;          // no actual change

    const db = getDatabase();
    const tf = await trackerFixesEnabled(db);   // TRACKER FIXES H1: ONE flag decision for this invocation (H1 + H2)

    // Always mirror the new status into the tracking record (regardless of
    // whatsapp_enabled flag — the tracking site needs the live status, and
    // this includes status transitions the kitchen makes like 'preparing'/'ready'
    // that don't trigger any WhatsApp send but still update the customer's
    // tracking page in real time).
    let order = null;
    let trackingToken = null;
    try {
      const orderSnap = await db.ref(`orders/${orderId}`).once('value');
      order = orderSnap.val();
      if (order) {
        trackingToken = order.tracking_token;
      }
    } catch (e) {
      console.warn(`sendOrderStatusNotifications: couldn't read order ${orderId}`, e.message);
    }

    // C2: route notifications to the ORDER's restaurant. Source is the loaded `order` (NOT `after`,
    // which is the status string — this trigger watches /orders/{orderId}/status). Legacy-normalized.
    const restaurantId = order?.restaurant_id || 'x_pizza';

    // TRACKER FIXES × S5 (restack onto e8e77e24): with the flag ON the status mirror below is skipped (the recompute publishes the
    // tracker), but S5's ready-stage stamp is NOT recompute truth (orders carry no ready_at) — so it is written here: the SAME leaf,
    // the SAME trigger-time value, the SAME "a recall overwrites: the latest ready" semantics as the OFF mirror.
    if (tf && trackingToken && after === 'ready') {
      try {
        await db.ref(`order_tracking/${trackingToken}/ready_at`).set(ServerValue.TIMESTAMP);
      } catch (e) {
        console.warn(`sendOrderStatusNotifications: tracking ready_at stamp failed`, e.message);
      }
    }
    if (!tf && trackingToken) {   // TRACKER FIXES H1: ON → the tracker is published by trackerOnOrderStatus (retry:true) instead
      const trackingUpdates = { [`order_tracking/${trackingToken}/status`]: after };
      if (after === 'out_for_delivery') {
        trackingUpdates[`order_tracking/${trackingToken}/picked_up_at`] = ServerValue.TIMESTAMP;
      /* s5:begin ready-at */
      } else if (after === 'ready') {
        trackingUpdates[`order_tracking/${trackingToken}/ready_at`] = ServerValue.TIMESTAMP;   // S5 §4.6: the forms' ready-stage window (a recall overwrites: the latest ready)
      /* s5:end ready-at */
      } else if (after === 'delivered') {
        trackingUpdates[`order_tracking/${trackingToken}/delivered_at`] = ServerValue.TIMESTAMP;
      } else if (after === 'cancelled') {
        trackingUpdates[`order_tracking/${trackingToken}/cancelled_at`] = ServerValue.TIMESTAMP;
      }
      try {
        await db.ref().update(trackingUpdates);
      } catch (e) {
        console.warn(`sendOrderStatusNotifications: tracking mirror update failed`, e.message);
      }
      // STACKED-WAITING tracker signal (finishes the tracker's is_active_drop===false branch): when an order
      // flips to out_for_delivery while the driver is actively delivering a DIFFERENT order, mark THIS one
      // is_active_drop:false so the tracker shows the gentle "one quick stop first" copy and suppresses the
      // naive 12-min countdown (which would otherwise tick to ~1 min while the driver is at the other
      // customer's door). The false→true upgrade happens automatically via the ingest mirror once this order
      // becomes the driver's active drop (it only ever writes is_active_drop:true for activeDropOrderId).
      // ⚠️ FAIL-SAFE: write false ONLY when a DIFFERENT order is CONFIRMED to be the driver's active
      // out_for_delivery drop RIGHT NOW. A single/non-stacked order — or ANY uncertainty (no driver, no/stale
      // current_task_id pointing at a now-delivered order, a pickup leg) — NEVER gets false; it falls to
      // today's neutral branch (never worse than now, never a wrong "1 parada antes" on a normal delivery).
      if (after === 'out_for_delivery') {
        try {
          const deliveryTaskId = order.delivery_task_id || `${orderId}_delivery`;
          const driverId = ((await db.ref(`tasks/${deliveryTaskId}`).once('value')).val() || {}).assigned_driver_id;
          if (driverId) {
            const curTask = (await db.ref(`drivers/${driverId}/current_task_id`).once('value')).val();
            const activeOrderId = activeDropOrderId(typeof curTask === 'string' ? curTask : null);
            // Only read the OTHER order's status when the driver's active drop is a different, parseable order
            // (avoids a wasted read on the common single-order case); the pure decision confirms the rest.
            const activeStatus = (activeOrderId && activeOrderId !== orderId)
              ? (await db.ref(`orders/${activeOrderId}/status`).once('value')).val()
              : null;
            if (shouldMarkStackedWaiting(orderId, curTask, activeStatus)) {
              // ATOMIC conditional (not set): between our read above and this write, order #1 may finish and
              // the ingest mirror may promote THIS order to is_active_drop:true. The transaction aborts on a
              // current true → it can never downgrade a customer already on the live map; otherwise it writes
              // false. (Txn failure stays inside the try/catch below → no write → fail-safe, unchanged.)
              await db.ref(`order_tracking/${trackingToken}/is_active_drop`).transaction(stackedWaitingTxn);
            }
          }
        } catch (e) {
          console.warn(`stackedWaitingSignal: ${orderId} skipped (fail-safe — no is_active_drop:false written)`, e.message);
        }
      }
    }

    // Order-received confirmation for ONLINE (prepaid) orders — cash/pickup already got it inline from
    // createOrder; online (chargeOnlineOrder→confirm→materialize) never notified until now. Fires on the
    // live-transition to 'new' (both unscheduled materialize AND scheduled release converge here); held
    // states (scheduled hold / manual_review) never reach 'new' → correctly no message. Additive +
    // fail-open; money-path untouched.
    if (after === 'new') {
      if (!order) { console.warn(`orderReceived: order ${orderId} not loaded on 'new', skipping`); return; }   // the trigger allows order=null — guard before any order.*
      if (!shouldSendOrderReceived(order, after)) return;   // not online / no phone → skip (cash & pickup already sent → no double-send)
      if (!(await whatsapp.isEnabledForRestaurant(db, restaurantId))) return;

      // Mark-before-send (mirror notifyPickupReady): atomic claim so a duplicate 'new' write / trigger
      // redelivery can't double-send. The marker is a SIBLING of /status → it does NOT re-trigger this watcher.
      let claim;
      try { claim = await db.ref(`orders/${orderId}/order_received_notified_at`).transaction((cur) => (cur ? undefined : ServerValue.TIMESTAMP)); }
      catch (e) { console.warn(`orderReceived: claim failed ${orderId}`, e.message); return; }
      if (!claim.committed) return;   // already sent

      const body = (order.order_type === 'pickup')
        ? whatsapp.tplPickupReceived({ customerName: order.customer_name, orderId, itemsText: order.items_text, total: order.total, pickupTime: order.pickup_time || 'standard', trackingToken, restaurantId })
        : whatsapp.tplOrderReceived({ customerName: order.customer_name, orderId, itemsText: order.items_text, total: order.total, ...DW.waEnvio(order), trackingToken, restaurantId });

      // sendMessage RETURNS null on failure (bad phone / no config / provider error) — it does NOT throw.
      // Marker already committed (at-most-once, no auto-retry — same tradeoff as notifyPickupReady). Record
      // a failed send so it's visible/recoverable, never silently marked sent.
      let res = null;
      try { res = await whatsapp.sendMessage(order.customer_phone, body, restaurantId); }
      catch (e) { console.error(`orderReceived: send threw ${orderId}`, e.message); }
      if (res == null) {
        try { await db.ref(`orders/${orderId}/order_received_send_unresolved_at`).set(ServerValue.TIMESTAMP); } catch (_) {}
        console.warn(`orderReceived: send unresolved (null) ${orderId} — marked for visibility, not retried`);
      }
      return;   // 'new' handled — do NOT fall through to the delivery/cancel logic below
    }

    // WhatsApp send only fires for these specific transitions. preparing/ready
    // and other intermediate states update the tracking page but don't
    // notify the customer (would be too noisy).
    if (!['out_for_delivery', 'delivered', 'cancelled'].includes(after)) return;

    if (!(await whatsapp.isEnabledForRestaurant(db, restaurantId))) {
      console.log(`sendOrderStatusNotifications: ${orderId} → ${after}, but whatsapp disabled for ${restaurantId}, skipping send`);
      return;
    }

    try {
      // (order is already loaded above)
      if (!order) {
        console.warn(`sendOrderStatusNotifications: order ${orderId} not found`);
        return;
      }
      if (!order.customer_phone) {
        console.warn(`sendOrderStatusNotifications: order ${orderId} has no customer_phone`);
        return;
      }
      if (!trackingToken) {
        console.warn(`sendOrderStatusNotifications: order ${orderId} has no tracking_token (legacy order?)`);
        // Continue anyway — only delivered/cancelled don't need the token.
      }

      let body = null;

      if (after === 'out_for_delivery') {
        // Look up the driver's friendly name for the message via the shared resolveDriverName cascade
        // (hardcoded map → drivers/<id>/display_name → drivers/<id>/name capitalized → null). Read the delivery
        // task first to get assigned_driver_id, then resolve. Behavior-identical to the old inline cascade;
        // the SAME helper now also stamps delivered_by_name at the terminal edge (driver-attribution.js).
        let driverName = null;
        try {
          const deliveryTaskId = order.delivery_task_id || `${orderId}_delivery`;
          const deliverySnap = await db.ref(`tasks/${deliveryTaskId}`).once('value');
          const delivery = deliverySnap.val();
          const driverId = delivery && delivery.assigned_driver_id;
          driverName = await resolveDriverName(db, driverId);
        } catch (e) {
          console.warn(`sendOrderStatusNotifications: couldn't read driver name`, e.message);
        }
        // Mirror driver_name into the tracking record (for the public site)
        if (!tf && driverName && trackingToken) {   // TRACKER FIXES H2: ON → the recompute is the single name writer (O3)
          try {
            await db.ref(`order_tracking/${trackingToken}/driver_name`).set(driverName);
          } catch (e) {
            console.warn(`sendOrderStatusNotifications: driver_name mirror failed`, e.message);
          }
        }
        body = whatsapp.tplOutForDelivery({
          driverName,
          etaMinutes: null,  // ETA computed by tracking site, not in message
          trackingToken,
          restaurantId
        });

      } else if (after === 'delivered') {
        body = whatsapp.tplDelivered({
          customerName: order.customer_name,
          restaurantId
        });

      } else if (after === 'cancelled') {
        // Suppress the generic "tu pedido fue cancelado" for (a) a never-placed abandoned cart, and (b) a
        // paid-after-close auto-refund (which gets a DEDICATED refund message from the finalize path instead of a
        // bare "cancelado" — suppressing here avoids the double) — see cancel-notify.js. Every real cancellation
        // still notifies.
        if (!suppressCancelledNotification(order)) {
          body = whatsapp.tplCancelled({
            /* wacancel:begin */
            displayNumber: order.display_number,   // the kitchen's #47, never the long order id (absent → no number)
            /* wacancel:end */
            restaurantId
          });
        }
      }

      if (!body) return;

      console.log(`sendOrderStatusNotifications: ${orderId} → ${after}, sending WhatsApp`);
      await whatsapp.sendMessage(order.customer_phone, body, restaurantId);

    } catch (e) {
      console.error(`sendOrderStatusNotifications: failed for ${orderId} → ${after}`, e.message);
      // Swallow — never throw out of the trigger
    }
  }
);

// ============================================================
// logOrderLifecycle — Ready-Time Phase 0 lifecycle-event instrumentation (READY_TIME_PHASE0.md).
//
// OBSERVER-ONLY + ADDITIVE. On each REAL orders/{id}/status change it does two fully-decoupled writes
// to two NEW top-level trees — order_events (immutable audit spine) + order_timelines (first-entry
// label source). It writes NOTHING under /orders, so it fires NO existing order trigger (autoAssign,
// onOrderCancelled, sendOrderStatusNotifications, materialize, factura). It must not change any
// X. Pizza / La Musa behavior; the emulator gate proves that. The two ephemeral, unrecoverable context
// values (kitchen_load_ahead, drivers_online) are captured live — the whole point of banking early.
exports.logOrderLifecycle = onValueWritten(
  {
    ref: '/orders/{orderId}/status',
    region: 'us-central1'
  },
  async (event) => {
    const before = event.data.before.val();
    const after = event.data.after.val();
    // No-op guard (compare .val(), NOT the snapshots): status cleared, or a re-write with no change.
    if (after == null) return;
    if (before === after) return;

    const orderId = event.params.orderId;
    const db = getDatabase();

    try {
      // restaurant_id from the order (legacy pre-Phase-0 orders lack it → normalize to x_pizza).
      const ridSnap = await db.ref(`orders/${orderId}/restaurant_id`).once('value');
      const restaurantId = ridSnap.val() || 'x_pizza';

      // Ephemeral context (unrecoverable after the fact). Two INDEXED status reads for the kitchen
      // queue (restaurant-filtered + self-excluded in memory — RTDB can't IN-query; orders already has
      // .indexOn:["status"]) + ONE full /drivers read for the coarse supply proxy (small collection,
      // filtered in memory → no drivers index needed). All READS — never writes anything.
      const [newSnap, prepSnap, drvSnap] = await Promise.all([
        db.ref('orders').orderByChild('status').equalTo('new').once('value'),
        db.ref('orders').orderByChild('status').equalTo('preparing').once('value'),
        db.ref('drivers').once('value'),
      ]);
      const kitchenLoadAhead = countKitchenLoadAhead(newSnap.val(), prepSnap.val(), restaurantId, orderId);
      const { drivers_available, drivers_on_shift } = countDriverSupply(drvSnap.val());

      // 1. Immutable event — one per REAL transition (records bounces too, for audit).
      await db.ref(`order_events/${orderId}`).push(buildLifecycleEvent({
        from: before, to: after, restaurantId, kitchenLoadAhead,
        driversAvailable: drivers_available, driversOnShift: drivers_on_shift, now: ServerValue.TIMESTAMP,
      }));

      // 2. First-entry timeline — the clean label source. Transactional, set ONLY if absent (first
      //    entry wins), so a ready→preparing→ready bounce / dispatcher override / stale-tab re-write
      //    can't corrupt the label. Separate top-level tree → no /orders trigger fanout.
      await db.ref(`order_timelines/${orderId}/${timelineStampKey(after)}`).transaction(
        (cur) => (cur === null ? ServerValue.TIMESTAMP : undefined)
      );
    } catch (e) {
      // Swallow — instrumentation must NEVER affect the live order path.
      console.error(`logOrderLifecycle: failed for ${orderId} (${before} → ${after})`, e.message);
    }
  }
);

// ============================================================
// notifyPickupReady — KDS Phase 2c: pickup-ready customer WhatsApp (KDS_2C_PLAN.md).
//
// Watches /orders/{orderId}/status. On a transition INTO 'ready' for a PICKUP order, sends the customer
// ONE "listo para recoger" WhatsApp via the ORDER's restaurant UltraMsg instance, AT MOST ONCE EVER.
// SEPARATE from sendOrderStatusNotifications (which stays byte-for-byte unchanged) so the live, money-
// adjacent delivery/cancel sender is untouched — the only cost is one extra order read per ready transition.
//
// State lives in a SEPARATE top-level tree /pickup_ready_notifications/{orderId}, NEVER under /orders:
// four triggers watch the whole order node (materializeOnConfirm, allocateFacturaOnSale, voidFacturaOnCancel,
// autoAssignOnOrderCreate), so a mark under the order would re-fire all four. No trigger watches
// /pickup_ready_notifications, and this trigger watches /orders/{id}/status, so it cannot self-trigger.
// Mirrors the logOrderLifecycle isolation pattern.
//
// At-most-once: a transaction() claim on claimed_at is the SOLE redelivery/concurrency authority (a
// redelivered new→ready event still carries before='new'; only the claim stops a second send).
// Mark-before-send: send_started_at is awaited BEFORE sendMessage, so a claimed_at-only node (no
// send_started_at) is provably unsent. Honest states: sent_at ONLY on a confirmed (non-null) provider
// return; otherwise send_unresolved_at (a null return may mean the customer already received it → never
// auto-safe to resend). Never throws (no retry storm); no auto-reclaim.
const SUPPORTED_WHATSAPP_RESTAURANTS = new Set(['x_pizza', 'la_musa']);

exports.notifyPickupReady = onValueWritten(
  {
    ref: '/orders/{orderId}/status',
    region: 'us-central1'
  },
  async (event) => {
    const before = event.data.before.val();
    const after = event.data.after.val();
    // Explicit early return FIRST — a no-op status rewrite does nothing before any diagnostic/claim/send
    // work. (This is NOT the redelivery guard; the claim transaction below is.)
    if (after !== 'ready' || before === after) return;

    const orderId = event.params.orderId;
    const db = getDatabase();
    const notifRef = db.ref(`pickup_ready_notifications/${orderId}`);

    // stamp(): guarded diagnostic write. ABORTS if the node already carries claimed_at/sent_at, so a
    // redelivered invocation can never stamp a diagnostic (skipped_at / read_error_at) onto an already-
    // claimed/sent node (sent_at/claimed_at ALWAYS beat any diagnostic). Never claims, never sends.
    const stamp = async (fields) => {
      try {
        await notifRef.transaction((cur) => {
          if (cur && (cur.claimed_at || cur.sent_at)) return;   // abort — already claimed/sent
          return Object.assign(cur || {}, fields);
        });
      } catch (e) {
        console.warn(`notifyPickupReady: diagnostic stamp failed for ${orderId}`, e.message);
      }
    };
    const skip = (reason) => stamp({ skipped_at: ServerValue.TIMESTAMP, skipped_reason: reason });

    // Load the order once, then classify eligibility (ALL required; the restaurant check FAILS CLOSED).
    let order = null;
    try {
      order = (await db.ref(`orders/${orderId}`).once('value')).val();
    } catch (e) {
      // Transient read error ⇒ NOT a durable ineligibility, so do NOT claim/send. But leave a durable
      // read_error_at trace (RTDB at-least-once does NOT guarantee a business re-attempt after a clean
      // resolve) so ops can see + manually recover a missed ping. Guarded ⇒ never clobbers a real
      // claim/sent. Do NOT rethrow — the stamp IS the recovery signal, and the trigger must never throw
      // (no retry config; a throw would just mark the invocation failed with no benefit).
      console.warn(`notifyPickupReady: couldn't read order ${orderId}, stamping read_error_at`, e.message);
      await stamp({ read_error_at: ServerValue.TIMESTAMP, read_error_reason: String((e && e.message) || 'read_failed').slice(0, 200) });
      return;
    }

    if (!order) return skip('order_missing');
    if (order.order_type !== 'pickup') return skip('not_pickup');
    if (!order.restaurant_id) return skip('no_restaurant_id');
    if (!SUPPORTED_WHATSAPP_RESTAURANTS.has(order.restaurant_id)) return skip('unsupported_restaurant');
    if (!order.customer_phone) return skip('no_phone');
    if (!(await whatsapp.isEnabledForRestaurant(db, order.restaurant_id))) return skip('whatsapp_disabled');

    // ---- Claim → start → send → record (mark-before-send) ----
    // a. Claim: transaction on claimed_at — present ⇒ abort (already claimed); absent ⇒ win. The SOLE
    //    redelivery/concurrency authority.
    let claim;
    try {
      claim = await notifRef.child('claimed_at').transaction((cur) => (cur ? undefined : ServerValue.TIMESTAMP));
    } catch (e) {
      console.warn(`notifyPickupReady: claim transaction failed for ${orderId}`, e.message);
      return;   // couldn't claim — do nothing (no send)
    }
    if (!claim.committed) return;   // lost the claim (already claimed) — no second send

    // b. Durable start: stamp send_started_at and AWAIT it. If it FAILS, abort WITHOUT sendMessage — this
    //    guarantees claimed_at-only (no send_started_at) ⇒ sendMessage was never called ⇒ genuinely unsent.
    try {
      await notifRef.child('send_started_at').set(ServerValue.TIMESTAMP);
    } catch (e) {
      console.error(`notifyPickupReady: send_started_at write failed for ${orderId} — NOT sending`, e.message);
      return;
    }

    // c. Build the message (the template OMITS the tracking link when the token is absent).
    const body = whatsapp.tplPickupReady({
      customerName: order.customer_name,
      trackingToken: order.tracking_token,
      restaurantId: order.restaurant_id
    });

    // d. Send — handle BOTH a null return and a throw as "unconfirmed".
    let result = null;
    try {
      result = await whatsapp.sendMessage(order.customer_phone, body, order.restaurant_id);
    } catch (e) {
      console.error(`notifyPickupReady: sendMessage threw for ${orderId}`, e.message);
      result = null;
    }

    // e. Honest record: sent_at ONLY on a confirmed (non-null) return; otherwise send_unresolved_at. NEVER
    //    set sent_at on a null/thrown result. f. Never throw out of the trigger; no auto-reclaim of claimed_at.
    try {
      if (result != null) {
        await notifRef.child('sent_at').set(ServerValue.TIMESTAMP);
        console.log(`notifyPickupReady: ${orderId} → pickup-ready WhatsApp sent`);
      } else {
        await notifRef.child('send_unresolved_at').set(ServerValue.TIMESTAMP);
        console.warn(`notifyPickupReady: ${orderId} → send UNRESOLVED (no confirmed provider success)`);
      }
    } catch (e) {
      console.error(`notifyPickupReady: outcome write failed for ${orderId}`, e.message);
    }
  }
);

// ============================================================
// notifyPreparing — Fix A: proactive "estamos preparando · listo en ~X min" customer WhatsApp.
//
// Watches /orders/{orderId}/status. On a transition INTO 'preparing' (kitchen taps "Empezar"), sends the
// customer ONE readiness WhatsApp via the ORDER's restaurant UltraMsg instance, AT MOST ONCE EVER, for BOTH
// order types (the template varies the copy). Closes the silent prep window that drives status-check
// WhatsApps. SEPARATE from sendOrderStatusNotifications (byte-for-byte unchanged) so the money-adjacent
// delivery/cancel/received sender is untouched.
//
// State in a SEPARATE top-level tree /preparing_notifications/{orderId}, NEVER under /orders: SIX triggers
// watch the whole order node (materializeOnConfirm, allocateFacturaOnSale, allocateDisplayNumberOnSale,
// voidFacturaOnCancel, notifyStaffOnNewOrder, autoAssignOnOrderCreate), so a mark under the order would
// re-fire all six. Nothing watches /preparing_notifications, and this trigger watches /orders/{id}/status,
// so it cannot self-trigger.
//
// At-most-once: transaction() claim on claimed_at is the SOLE redelivery/concurrency authority.
// Mark-before-send: send_started_at is awaited BEFORE sendMessage (claimed_at-only ⇒ provably unsent).
// STALE-STATUS GUARD: a delayed/redelivered 'preparing' event can land on an order whose CURRENT status has
// moved on (ready/out_for_delivery/delivered/completed[close_fulfilled]/cancelled) — we re-check the loaded
// order's live status and skip if it is no longer 'preparing' (never "estamos preparando" on an advanced
// order; residual read→send race accepted, same class as notifyPickupReady). Honest states: sent_at ONLY on
// whatsapp.isSendConfirmed(result) (accepts UltraMsg sent:true OR a real id, rejects error/bare-{} — NOT
// result!=null); otherwise send_unresolved_at. Never throws (whole handler contained); no auto-reclaim.
exports.notifyPreparing = onValueWritten(
  {
    ref: '/orders/{orderId}/status',
    region: 'us-central1'
  },
  async (event) => {
    try {
      const before = event.data.before.val();
      const after = event.data.after.val();
      if (after !== 'preparing' || before === after) return;   // early return FIRST (no-op rewrite → nothing)

      const orderId = event.params.orderId;
      const db = getDatabase();
      const notifRef = db.ref(`preparing_notifications/${orderId}`);   // interpolated (never the literal {orderId})

      // Guarded diagnostic write — aborts if the node already carries claimed_at/sent_at (a redelivery can
      // never stamp a diagnostic onto an already-claimed/sent node).
      const stamp = async (fields) => {
        try {
          await notifRef.transaction((cur) => {
            if (cur && (cur.claimed_at || cur.sent_at)) return;   // abort — already claimed/sent
            return Object.assign(cur || {}, fields);
          });
        } catch (e) {
          console.warn(`notifyPreparing: diagnostic stamp failed for ${orderId}`, e.message);
        }
      };
      const skip = (reason) => stamp({ skipped_at: ServerValue.TIMESTAMP, skipped_reason: reason });

      // Load the order once; a transient read error is NOT a durable ineligibility → do not claim/send, leave
      // a recoverable read_error_at trace, and never rethrow.
      let order = null;
      try {
        order = (await db.ref(`orders/${orderId}`).once('value')).val();
      } catch (e) {
        console.warn(`notifyPreparing: couldn't read order ${orderId}, stamping read_error_at`, e.message);
        await stamp({ read_error_at: ServerValue.TIMESTAMP, read_error_reason: String((e && e.message) || 'read_failed').slice(0, 200) });
        return;
      }

      // Eligibility (restaurant identification FAILS CLOSED). NOT gated on order_type — both types get it.
      if (!order) return skip('order_missing');
      if (!order.restaurant_id) return skip('no_restaurant_id');
      if (!SUPPORTED_WHATSAPP_RESTAURANTS.has(order.restaurant_id)) return skip('unsupported_restaurant');
      if (!order.customer_phone) return skip('no_phone');
      // STALE-STATUS GUARD: the event's `after` is not proof of the live value — a delayed/redelivered
      // 'preparing' event must not send on an order that has already advanced. Check the CURRENT status.
      if (order.status !== 'preparing') return skip('stale_status');
      if (!(await whatsapp.isEnabledForRestaurant(db, order.restaurant_id))) return skip('whatsapp_disabled');

      // ---- Claim → start → ETA → send → record (mark-before-send) ----
      let claim;
      try {
        claim = await notifRef.child('claimed_at').transaction((cur) => (cur ? undefined : ServerValue.TIMESTAMP));
      } catch (e) {
        console.warn(`notifyPreparing: claim transaction failed for ${orderId}`, e.message);
        return;   // couldn't claim — no send
      }
      if (!claim.committed) return;   // lost the claim (already claimed) — no second send; no auto-reclaim

      try {
        await notifRef.child('send_started_at').set(ServerValue.TIMESTAMP);
      } catch (e) {
        console.error(`notifyPreparing: send_started_at write failed for ${orderId} — NOT sending`, e.message);
        return;
      }

      // ETA: config-driven per-merchant value; the DB read is CAUGHT here (a pure resolver can't catch a
      // rejected read) → resolvePrepEtaMin maps a missing/invalid value to the single neutral fallback.
      let etaValue;
      try {
        etaValue = (await db.ref(`restaurants/${order.restaurant_id}/prep_eta_min`).once('value')).val();
      } catch (e) {
        console.warn(`notifyPreparing: prep_eta_min read failed for ${order.restaurant_id}, using fallback`, e.message);
        etaValue = undefined;
      }
      const etaMinutes = whatsapp.resolvePrepEtaMin(etaValue);

      const body = whatsapp.tplPreparing({
        customerName: order.customer_name,
        etaMinutes,
        orderType: order.order_type,
        trackingToken: order.tracking_token,
        restaurantId: order.restaurant_id
      });

      // Send — a null return AND a throw are both "unconfirmed".
      let result = null;
      try {
        result = await whatsapp.sendMessage(order.customer_phone, body, order.restaurant_id);
      } catch (e) {
        console.error(`notifyPreparing: sendMessage threw for ${orderId}`, e.message);
        result = null;
      }

      // Honest record: sent_at ONLY when isSendConfirmed (never on {} / null / thrown / error-body).
      try {
        if (whatsapp.isSendConfirmed(result)) {
          await notifRef.child('sent_at').set(ServerValue.TIMESTAMP);
          console.log(`notifyPreparing: ${orderId} → preparing WhatsApp sent`);
        } else {
          await notifRef.child('send_unresolved_at').set(ServerValue.TIMESTAMP);
          console.warn(`notifyPreparing: ${orderId} → send UNRESOLVED (no confirmed provider success)`);
        }
      } catch (e) {
        console.error(`notifyPreparing: outcome write failed for ${orderId}`, e.message);
      }
    } catch (e) {
      // Belt-and-suspenders: any unexpected throw in the CALLBACK (template build, ETA/enablement calls,
      // outcome write, etc.) is CONTAINED — the trigger has no retry config, so a rethrow would only mark the
      // invocation failed with no benefit. Marker-only writes. (Module init — require('./whatsapp'),
      // initializeApp — runs at LOAD, outside this catch; it is unchanged and adds only const + fn decls.)
      console.error('notifyPreparing: unexpected error (contained, no rethrow)', e && e.message);
    }
  }
);

// ============================================================
// Ready-Time Phase 1 · Step 3 — shadow ready-time predictor + prediction-logging (PURE SHADOW).
// Two onValueCreated triggers, thin adapters over the deps-injected core (ready-time-predict-core.js).
// They write ONLY order_predictions / prediction_logs / ready_time_model — NEVER /orders, /order_tracking,
// /tasks, /drivers, /dispatcher_alerts, any push/notification, or config/ready_time. Shadow-only: no
// user-facing or dispatch behavior changes. Errors are swallowed so the shadow can never affect live paths.
// ============================================================

// Trigger A — Prediction: fires on each order_events/{orderId}/{eventId} create; acts only when to==='new'
// (the creation instant; avoids the /orders/status race with logOrderLifecycle). Anchors new_at on the
// event's own `at`. Transactional create-if-absent → idempotent against event bounces.
exports.predictReadyTimeOnNew = onValueCreated(
  { ref: '/order_events/{orderId}/{eventId}', region: 'us-central1' },
  async (event) => {
    const row = event.data.val();
    if (!row || row.to !== 'new') return;                       // cheap pre-filter; the core confirms this
    try {                                                       // eventId IS the pickNewEvent winner before writing
      await runPrediction({ db: getDatabase(), now: Date.now() }, { orderId: event.params.orderId, eventId: event.params.eventId });
    } catch (e) {
      console.error(`predictReadyTimeOnNew: failed for ${event.params.orderId}`, e.message);
    }
  }
);

// Trigger B — Actual label + model update: fires on order_timelines/{orderId}/ready_at create (the
// first-entry ready). Write-once prediction_logs per active version (always the actual; NO backfill) +
// updates the model rings for eligible + timeline-sane x_pizza rows only.
exports.logReadyTimeActual = onValueCreated(
  { ref: '/order_timelines/{orderId}/ready_at', region: 'us-central1' },
  async (event) => {
    const readyAt = event.data.val();
    try {
      await runLabelAndUpdate({ db: getDatabase(), now: Date.now() }, { orderId: event.params.orderId, readyAt });
    } catch (e) {
      console.error(`logReadyTimeActual: failed for ${event.params.orderId}`, e.message);
    }
  }
);

// ============================================================
// readyTimeGraduationMonitor — Phase 1b-i. Hourly graduation sweep. READS prediction_logs ⟕ order_predictions
// + ready_time_config; WRITES ONLY ready_time_graduation/{v}/{restaurant}/{source}/{bucket_key} +
// _meta/active_config_hash. PURE-SHADOW-ADJACENT: never touches /orders or the predictor's write paths (the
// shadow boundary is inviolable). Preview-until-signed: unsigned graduation_thresholds ⇒ verdicts mode:'preview'
// ⇒ nothing graduates. Mirrors driverFreshnessMonitor's fail-safe shape (any read failure ⇒ skip, no writes).
// ============================================================

// isGraduationConfigSigned (plan-gate #2): signed = a REAL version + approval stamp (mirrors ready-time-quality.js
// isCaptureAcceptable), NOT a flippable boolean. The preview seed omits both, so it reads unsigned.
function isGraduationConfigSigned(cfg){
  const g = cfg && cfg.graduation_thresholds;
  return !!(g && g.version && g.approved_at != null);
}
// Deterministic PRNG — seeded from the window so reruns are reproducible without Math.random (matches the core's test RNG).
function mulberry32(a){ return function(){ a|=0; a=a+0x6D2B79F5|0; let t=Math.imul(a^a>>>15,1|a); t=t+Math.imul(t^t>>>7,61|t)^t; return((t^t>>>14)>>>0)/4294967296; }; }
// buildGraduationRows lives in ready-time-graduation.js (pure + unit-tested; codex-on-diff #1: iterates only the
// active versions + re-verifies each log.new_at is in [from,to], since the deep-path query returns the whole node).

exports.readyTimeGraduationMonitor = onSchedule(
  { schedule: 'every 60 minutes', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 300, memory: '512MiB' },
  async () => {
    const db = getDatabase();
    const now = Date.now();
    let cfg;
    try { cfg = (await db.ref('ready_time_config').once('value')).val() || {}; }
    catch (e) { console.error('readyTimeGraduationMonitor: config read failed, skipping', e.message); return; }
    const gt = cfg.graduation_thresholds;
    if (!gt || !Number.isFinite(gt.window_ms)) { console.warn('graduation: no thresholds config, skipping'); return; }
    const settleLag = Number.isFinite(cfg.settle_lag_ms) ? cfg.settle_lag_ms : 0;
    const from = now - gt.window_ms, to = now - settleLag;

    // Read the window. Join BASE = prediction_logs (superset). ★ EXECUTOR CORRECTION vs the plan's Task-4
    // snippet: prediction_logs is TWO-LEVEL — prediction_logs/{orderId}/{v}/…new_at — so a flat
    // orderByChild('new_at') can't window it (new_at is one level deeper). Query per ACTIVE_MODEL_VERSION by the
    // DEEP path `${v}/new_at` (matching .indexOn in database.rules.json) and merge. The order_predictions read is
    // then BOUND (plan-gate #3) to the windowed orderIds — never db.ref('order_predictions').once() on the whole tree.
    let logsVal = {}, preds = {};
    try {
      const perVersion = await Promise.all(ACTIVE_MODEL_VERSIONS.map((v) =>
        db.ref('prediction_logs').orderByChild(`${v}/new_at`).startAt(from).endAt(to).once('value').then((s) => s.val() || {})
      ));
      for (const chunk of perVersion){
        for (const orderId in chunk){ logsVal[orderId] = { ...(logsVal[orderId] || {}), ...chunk[orderId] }; }
      }
      const orderIds = Object.keys(logsVal);
      const snaps = await Promise.all(orderIds.map((id) => db.ref(`order_predictions/${id}`).once('value')));
      orderIds.forEach((id, i) => { const v = snaps[i].val(); if (v) preds[id] = v; });
    } catch (e) { console.error('graduation: read failed, skipping', e.message); return; }

    const rows = buildGraduationRows(logsVal, preds, { from, to, activeVersions: ACTIVE_MODEL_VERSIONS });
    const rng = mulberry32((from ^ to) >>> 0);   // deterministic per window
    const out = computeGraduation(rows, { ...cfg, config_hash: hashConfig(cfg), signed: isGraduationConfigSigned(cfg) }, { rng, now });

    const updates = {};
    for (const path in out.verdicts) updates[path] = out.verdicts[path];
    updates['ready_time_graduation/_meta/active_config_hash'] = out.activeConfigHash;   // fix 7' pointer
    try { await db.ref().update(updates); console.log(`graduation: ${Object.keys(out.verdicts).length} verdicts (${out.mode})`); }
    catch (e) { console.error('graduation: write failed', e.message); }
  }
);

// ============================================================
// onIncomingWhatsApp — UltraMsg webhook for inbound customer messages
// ============================================================
//
// Receives webhook POSTs from UltraMsg whenever someone messages the X. Pizza
// WhatsApp number. Classifies the message intent and sends an auto-reply.
//
// UltraMsg webhook payload:
//   {
//     event_type: "message_received",
//     instanceId: "170156",
//     data: {
//       from: "[email protected]",  ← sender, "@c.us" suffix
//       body: "hola quiero ordenar",
//       fromMe: false,            ← if true, this is OUR own outgoing — skip
//       type: "chat",             ← only handle text chats; skip media for now
//       time: 1644957719
//     }
//   }
//
// Auth: We don't authenticate this endpoint. UltraMsg doesn't sign webhook
// requests. The webhook URL itself is the secret — keep it out of git history
// and don't share it. Worst case: someone POSTs garbage and we send a polite
// auto-reply to whatever they put in `from` (rate-limited by UltraMsg's
// receive-side limits).
//
// Idempotency: UltraMsg may retry on non-2xx responses. We always return 200
// even on internal errors so we don't get retry storms — log instead.
//
// Side effects:
//   - Sends WhatsApp auto-reply via UltraMsg
//   - Logs unhandled messages to /incoming_messages for dispatcher visibility

const inbound = require('./whatsapp_inbound');

exports.onIncomingWhatsApp = onRequest(
  {
    region: 'us-central1',
    cors: false,
    timeoutSeconds: 30,
    memory: '256MiB'
  },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.set('Allow', 'POST');
      return res.status(405).send('Method Not Allowed');
    }

    // Shared-secret check.
    //
    // The endpoint URL is effectively public (it's in deploy logs, etc), so
    // we can't rely on URL secrecy. We require a shared secret that's also
    // configured on the UltraMsg side.
    //
    // UltraMsg's webhook UI doesn't support custom headers, so the secret
    // travels as a query-string parameter: ?secret=<...>. Same security
    // properties as a header in HTTPS — the entire URL (including query
    // string) is encrypted in transit.
    //
    // If WHATSAPP_WEBHOOK_SECRET is not set in the env, we refuse all requests
    // (fail-closed). This forces operator awareness — the Cloud Function won't
    // silently accept all traffic.
    //
    // Constant-time comparison prevents timing attacks where an attacker
    // could probe for partial matches by measuring response time.
    const expectedSecret = process.env.WHATSAPP_WEBHOOK_SECRET;
    if (!expectedSecret) {
      console.error('onIncomingWhatsApp: WHATSAPP_WEBHOOK_SECRET env var not set, refusing all requests');
      return res.status(500).send('Server not configured');
    }
    // Accept the secret in any of these locations, in priority order:
    //   1. ?secret=... query param (UltraMsg-friendly path)
    //   2. X-Webhook-Secret header (manual testing)
    //   3. Authorization: Bearer ... (manual testing)
    const presentedSecret =
      (req.query && req.query.secret) ||
      req.get('x-webhook-secret') ||
      req.get('authorization')?.replace(/^Bearer\s+/i, '').trim() ||
      '';
    if (!constantTimeEqual(String(presentedSecret), expectedSecret)) {
      console.warn('onIncomingWhatsApp: rejected request with bad/missing secret');
      return res.status(401).send('Unauthorized');
    }

    // Which restaurant's number was texted? From the ?restaurant= webhook param; absent/unknown → x_pizza,
    // so X. Pizza's existing webhook URL stays byte-identical (the secret check above already gated this;
    // the param only ROUTES it). Resolved EARLY so even non-chat / unhandled records carry routing context.
    // Warn on an unrecognized non-empty param — surfaces a mis-wired la_musa webhook instead of silently
    // serving x_pizza replies.
    const restaurantId = inbound.resolveInboundRestaurant(req.query && req.query.restaurant);
    if (inbound.isUnrecognizedRestaurantParam(req.query && req.query.restaurant)) {
      console.warn(`onIncomingWhatsApp: unrecognized ?restaurant=${JSON.stringify(req.query && req.query.restaurant)} → x_pizza fail-safe (mis-wired webhook?)`);
    }

    const event = req.body || {};
    const data = await require('./inbound-redact').redactEventData(getDatabase(), event.data || {});   // #436 P2-8 (r4.2 §2.6): an active PIN never reaches a sink

    // Auto-mute SET: a HUMAN staff reply from the WhatsApp app arrives as message_create with
    // self:false (the bot's own API sends are self:true → skipped). Mark the CUSTOMER (data.to) muted
    // so the inbound auto-reply below stays silent for a window and doesn't talk over the human.
    // Writes ONLY whatsapp_mute; best-effort (a mute is a nicety, never fail the webhook); always 200.
    // Then prune marks older than a few windows so the node stays bounded.
    if (event.event_type === 'message_create') {
      if (inbound.isHumanOutbound(data)) {
        try {
          const k = inbound.muteKeyFor(String(data.to || '').replace(/@c\.us$/, ''));
          if (k) {
            const mdb = getDatabase();
            await mdb.ref(`whatsapp_mute/${restaurantId}/${k}`).set({ at: Date.now() });
            try {
              const windowMs = inbound.resolveMuteWindowMs((await mdb.ref('config/whatsapp_mute_window_ms').once('value')).val());
              const cutoff = Date.now() - 6 * windowMs;
              const all = (await mdb.ref(`whatsapp_mute/${restaurantId}`).once('value')).val() || {};
              const dead = {};
              for (const [key, rec] of Object.entries(all)) {
                if (!rec || !Number.isFinite(rec.at) || rec.at < cutoff) dead[key] = null;
              }
              if (Object.keys(dead).length) await mdb.ref(`whatsapp_mute/${restaurantId}`).update(dead);
            } catch (_) { /* prune is best-effort */ }
          }
        } catch (_) { /* best-effort — muting must never fail the webhook */ }
      }
      return res.status(200).send('handled: message_create');
    }

    // Filter out non-customer events
    if (event.event_type !== 'message_received') {
      return res.status(200).send('ignored: event_type');
    }
    if (data.fromMe === true) {
      return res.status(200).send('ignored: fromMe');
    }
    if (data.type && data.type !== 'chat') {
      // Skip media (images, audio, etc.) — we'd need different handling.
      // Still log it so dispatcher can see something arrived.
      console.log(`onIncomingWhatsApp: ignored non-chat type=${data.type}`);
      try {
        const db = getDatabase();
        await db.ref('incoming_messages').push({
          from: data.from || 'unknown',
          restaurant_id: restaurantId,   // routing context for human follow-up (per-restaurant)
          type: data.type,
          body: data.body || null,
          time: data.time || Math.floor(Date.now() / 1000),
          handled: false,
          reason: 'non-chat type'
        });
      } catch (e) { /* best-effort */ }
      return res.status(200).send('ignored: non-chat');
    }

    // Strip "@c.us" suffix from sender. UltraMsg uses [phone]@c.us format.
    const fromPhoneRaw = String(data.from || '').replace(/@c\.us$/, '');
    const body = String(data.body || '');

    if (!fromPhoneRaw) {
      console.warn('onIncomingWhatsApp: missing `from` field, skipping');
      return res.status(200).send('ignored: no from');
    }

    const cfg = inbound.configFor(restaurantId);

    // Per-restaurant enablement — for x_pizza this is EXACTLY isEnabled(db) (byte-identical); a
    // non-x_pizza restaurant additionally requires its identity.whatsapp_enabled (fail-closed).
    if (!(await whatsapp.isEnabledForRestaurant(getDatabase(), restaurantId))) {
      console.log(`onIncomingWhatsApp: whatsapp disabled for ${restaurantId}, no auto-reply`);
      return res.status(200).send('ignored: disabled');
    }

    // Auto-mute CHECK: if a human staff member replied to THIS customer within the window, stay silent
    // (log to incoming_messages for dispatcher visibility) instead of auto-replying over them.
    // FAIL-OPEN: any mute/config read error → fall through and classify+reply exactly as today.
    try {
      const mdb = getDatabase();
      const windowMs = inbound.resolveMuteWindowMs((await mdb.ref('config/whatsapp_mute_window_ms').once('value')).val());
      const muteRec = await require('./phone/match').readMute(mdb, restaurantId, fromPhoneRaw);   // INTL S-match (codex r1 #4): the identity leaf + the legacy last-8 leaf, latest wins — no mute lost at deploy
      if (inbound.shouldSuppressAutoReply(muteRec, Date.now(), windowMs)) {
        await mdb.ref('incoming_messages').push({
          from: data.from, restaurant_id: restaurantId, body,
          time: data.time || Math.floor(Date.now() / 1000),
          handled: false, reason: 'muted: human handling'
        });
        console.log(`onIncomingWhatsApp: muted (human handling) rid=${restaurantId}`);
        return res.status(200).send('muted');
      }
    } catch (_) { /* FAIL-OPEN → reply as today */ }

    // Hours for the closed-message. x_pizza uses its hardcoded HOURS (byte-identical). Non-x_pizza reads
    // identity.hours LIVE (single source — no drift vs the order-form/gate). On a read miss, degrade to a
    // generic closed reply (still gives the order-form link).
    let hoursMap;
    if (restaurantId !== 'x_pizza') {
      try {
        const hsnap = await getDatabase().ref(`restaurants/${restaurantId}/identity/hours`).once('value');
        hoursMap = inbound.hoursFromIdentity(hsnap.val());
      } catch (e) {
        console.warn(`onIncomingWhatsApp: hours read failed for ${restaurantId}`, e.message);
        hoursMap = inbound.hoursFromIdentity(null);
      }
    }
    let replyBody = null;

    try {
      // Inside the try: a malformed live identity.hours can only degrade to a reply, never throw → 500 →
      // UltraMsg retry. (hoursFromIdentity already null-guards bad HH:MM; this is defense-in-depth.)
      const intent = inbound.classify(body);
      const hours = inbound.getHoursStatus(new Date(), hoursMap);   // hoursMap undefined → x_pizza HOURS default
      console.log(`onIncomingWhatsApp: rid=${restaurantId} intent=${intent} body_len=${body.length}`);

      if (intent === 'STATUS_CHECK') {
        // Look up active orders for this phone number. We match by suffix
        // because order.customer_phone may be stored with or without the "+"
        // and country code, while UltraMsg gives us the raw digits.
        const db = getDatabase();
        const ordersSnap = await db.ref('orders').once('value');
        const orders = ordersSnap.val() || {};
        const activeOrders = Object.values(orders).filter(o => {
          if (!o || !o.customer_phone) return false;
          // Scope to the restaurant whose number was texted (legacy-normalized). A customer texting the
          // wrong restaurant's number falls through to tplStatusCheckNotFound (no cross-restaurant leak).
          if ((o.restaurant_id || 'x_pizza') !== restaurantId) return false;
          const orderPhoneDigits = String(o.customer_phone).replace(/[^\d]/g, '');
          // Match the FULL number (handles +504, 504, or just 8-digit local) — INTL S-match: phone/match.js samePhone
          if (!require('./phone/match').samePhone(o.customer_phone, fromPhoneRaw)) {   // null / invalid never matches
            // (was a two-way last-8 suffix match, which let +502 9795-0000 see +504 9795-0000's order)
            return false;
          }
          // Active = not delivered, not cancelled
          return o.status !== 'delivered' && o.status !== 'cancelled' && o.status !== 'completed';
        });

        if (activeOrders.length > 0) {
          // Most recent active order
          activeOrders.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
          const order = activeOrders[0];
          if (order.tracking_token) {
            replyBody = inbound.tplStatusCheckFound(cfg, {
              trackingToken: order.tracking_token,
              customerName: (order.customer_name || '').split(' ')[0]
            });
          } else {
            // No tracking token (legacy order) — fall back to generic reply
            replyBody = inbound.tplStatusCheckNotFound(cfg);
          }
        } else {
          replyBody = inbound.tplStatusCheckNotFound(cfg);
        }

      } else if (intent === 'GENERAL_INQUIRY') {
        replyBody = inbound.tplGeneralInquiry(cfg, hours);

      } else if (intent === 'SHORT_ACK') {
        replyBody = inbound.tplShortAck(cfg);

      } else {
        // UNHANDLED — log to /incoming_messages for dispatcher review
        replyBody = inbound.tplUnhandled(cfg, hours);
        try {
          const db = getDatabase();
          await db.ref('incoming_messages').push({
            from: fromPhoneRaw,
            restaurant_id: restaurantId,   // routing context for human follow-up (per-restaurant)
            body: body,
            time: data.time || Math.floor(Date.now() / 1000),
            handled: false,
            intent: 'UNHANDLED',
            received_at: ServerValue.TIMESTAMP
          });
        } catch (e) {
          console.warn('onIncomingWhatsApp: failed to log unhandled msg', e.message);
        }
      }

      if (replyBody) {
        await whatsapp.sendMessage(fromPhoneRaw, replyBody, restaurantId);   // reply via the texted restaurant's instance
      }

    } catch (e) {
      console.error(`onIncomingWhatsApp: failed (rid=${restaurantId})`, e.message);
      // Always 200 — UltraMsg retries on non-2xx
    }

    return res.status(200).send('ok');
  }
);

// ============================================================
// Auto-assignment configuration
// ============================================================
//
// Tunables for auto-assign behavior. Defaults match the design discussion:
//
// - GRACE_PERIOD_MS: how long to wait before auto-assign fires, giving the
//   dispatcher a chance to manually intervene first. Set to 30s.
//
// - STALE_PING_MS: drivers whose last_ping is older than this are considered
//   off the radar and skipped, even if their status says "available". Matches
//   the SDK's STALE_PING_THRESHOLD_S (90 sec) — keep them in sync.
//
// - The hub an order is ranked FROM comes from the order's stamped snapshot, else its restaurant's
//   identity (assign-hub.js resolveAssignHub — brand-agnostic X1; no per-brand constant).
//
// - STACKING_RULES (max 2 orders/driver; a 2nd order may be stacked only while
//   the driver is still in the PRE-DEPARTURE window for their 1st order — i.e.
//   before they leave the restaurant with the food):
//     * 0 active orders:                                          eligible (cap 2)
//     * 1 active order AND status in STACKABLE_STATUSES
//       (available | assigned ["en recogida"] | at_restaurant):   stack 2nd (cap 2)
//     * 1 active order AND status en_route_delivery/returning/…:   full (cap 1)
//     * 2+ active orders:                                          full
//   orderCount counts DISTINCT active order_ids, NOT task pairs — once a driver
//   picks up, the pickup task is 'completed' and only the delivery task remains
//   active, so a task-halving count would wrongly read a mid-delivery driver as 0.

const GRACE_PERIOD_MS = 30 * 1000;
const STALE_PING_MS = 90 * 1000;

// Acceptance timeout: how long a driver has to swipe-to-accept after assignment
// before the system reassigns to someone else. Same value used by driver UI
// for the visible countdown. Keep them in sync.
const ACCEPT_TIMEOUT_MS = 60 * 1000;

// Cooldown after a driver times out: they're filtered from auto-assign
// for this duration. Manual dispatcher assignment still works.
const TIMEOUT_COOLDOWN_MS = 3 * 60 * 1000;

// Max attempts to auto-reassign after timeouts. After this many strikes,
// dispatcher takes over. attempts=1 means initial assignment, attempts=2
// is the second-chance reassignment. Both timing out triggers the alert.
const MAX_ATTEMPTS_BEFORE_TAKEOVER = 2;

// Driver statuses in which a 2nd order may be STACKED onto a driver who already
// has 1 active order — the pre-departure window (heading to / waiting at the
// restaurant). Once en_route_delivery the driver has left with the food and is
// full. Kept identical to the dispatch console's manual-assign guard.
const STACKABLE_STATUSES = new Set(['available', 'assigned', 'at_restaurant']);

// Unassigned delivery order still needs a driver in these states. Excludes
// out_for_delivery (already has a driver) + delivered/cancelled (terminal).
// Replaces the over-broad `status !== 'new'` skip that dropped kitchen-accepted
// ('preparing') orders during the grace. Vocab confirmed: new·preparing·ready·
// out_for_delivery·delivered·cancelled.
const AUTO_ASSIGNABLE_STATUSES = new Set(['new', 'preparing', 'ready']);

// Haversine distance in km between two lat/lng coords
function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371; // Earth radius in km
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2
          + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180)
          * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// Compare two strings in constant time to prevent timing attacks against
// secret comparisons. Uses Node's crypto.timingSafeEqual after equalizing
// lengths. If lengths differ, returns false but still scans `b` to keep
// timing predictable.
function constantTimeEqual(a, b) {
  const crypto = require('crypto');
  const aBuf = Buffer.from(String(a), 'utf8');
  const bBuf = Buffer.from(String(b), 'utf8');
  if (aBuf.length !== bBuf.length) {
    // Still do a comparison against ourselves so timing is consistent
    crypto.timingSafeEqual(bBuf, bBuf);
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}

/**
 * Status priority for picking. Lower number = preferred.
 * Used as a sort key BETWEEN orderCount and distanceKm:
 *   - at_restaurant: definitely at base, ready to grab pickup
 *   - available: idle, no current task (typically also at base, but
 *     could be remote if shift was started off-site before geofence trip)
 *   - returning: heading back, will arrive soon — should win over
 *     anyone still en route to a customer
 *   - assigned: has task, hasn't accepted yet (rare in pick context;
 *     mostly relevant when stacking onto same driver)
 *   - en_route_delivery: out delivering — last resort for stacking
 *   - on_break: NEVER offered (Pausa — skipped in pickEligibleDriver, refused in reassertAssignable)
 *   - unknown: deprioritize via the ?? 99 fallback
 */
const STATUS_PRIORITY = {
  at_restaurant: 0,
  available: 1,
  returning: 2,
  assigned: 3,
  en_route_delivery: 4
};

/**
 * Pick the best eligible driver based on:
 *   - On shift (last_ping within STALE_PING_MS, has lat/lng)
 *   - Not currently in timeout cooldown
 *   - Not in `excludeDriverIds` (used to skip the just-timed-out driver)
 *   - Has capacity per stacking rules
 *
 * Sort: fewest orders first, then status priority (at_restaurant beats
 * returning beats en_route_delivery), then distance to restaurant ascending.
 * Returns { driverId, name, distanceKm, orderCount, statusPriority } or null
 * if none eligible.
 *
 * Shared by autoAssignOnOrderCreate and monitorAssignmentTimeout to avoid
 * drift between initial-assign and reassign behavior.
 */
async function pickEligibleDriver(db, excludeDriverIds, hubLat, hubLng, opts) {
  // brand-agnostic X1: the hub is REQUIRED (no x_pizza default) — a caller without one has nothing to rank from
  if (!Number.isFinite(hubLat) || !Number.isFinite(hubLng)) { console.error('pickEligibleDriver: no hub — refusing to rank'); return null; }
  excludeDriverIds = excludeDriverIds || [];
  const [driversSnap, tasksSnap] = await Promise.all([
    db.ref('drivers').once('value'),
    db.ref('tasks').once('value')
  ]);
  const drivers = driversSnap.val() || {};
  const tasks = tasksSnap.val() || {};
  const now = Date.now();
  const excluded = new Set(excludeDriverIds);

  // Count DISTINCT active orders per driver. An order is a pickup task + a
  // delivery task, but the pickup task flips to 'completed' the moment the driver
  // picks up — so counting tasks (and halving) under-counts a mid-delivery driver
  // as 0 orders and would let en_route drivers slip past the stacking gate.
  // Counting distinct active order_ids is correct.
  const activeOrdersByDriver = {};
  const acceptedOrdersByDriver = {};
  for (const taskId of Object.keys(tasks)) {
    const t = tasks[taskId];
    if (!t || !t.assigned_driver_id) continue;
    if (t.status === 'completed' || t.status === 'cancelled') continue;
    if (!activeOrdersByDriver[t.assigned_driver_id]) activeOrdersByDriver[t.assigned_driver_id] = new Set();
    if (t.order_id) activeOrdersByDriver[t.assigned_driver_id].add(t.order_id);
    // A stack auto-accepts the NEXT order only once the driver has already
    // ACCEPTED one (matches buildAssignmentUpdates' documented isStacked intent).
    // Tracked separately from orderCount, which stays the basis for the cap.
    if (t.status === 'accepted' || t.status === 'in_progress') {
      if (!acceptedOrdersByDriver[t.assigned_driver_id]) acceptedOrdersByDriver[t.assigned_driver_id] = new Set();
      if (t.order_id) acceptedOrdersByDriver[t.assigned_driver_id].add(t.order_id);
    }
  }

  const eligible = [];
  for (const driverId of Object.keys(drivers)) {
    if (excluded.has(driverId)) continue;
    const d = drivers[driverId];
    if (!d) continue;

    // Eligibility: driver must be ON DUTY and REACHABLE via push.
    //
    // We don't filter on last_ping freshness anymore. Drivers in real
    // operation have their phone idle in pocket/on table — the PWA stops
    // pinging when the screen is off, but the push notification still wakes
    // them up. Filtering on stale GPS ping was excluding genuinely-on-duty
    // drivers. The acceptance-timeout system (60s + cascade) catches the
    // edge case where a driver's phone is actually dead.
    //
    // Required:
    //   - status not 'off_shift' (driver explicitly clocked in)
    //   - reachable: we can deliver the order via FCM native OR web-push.
    //     Authoritative on the materialized push_reachable flag (covers native
    //     FCM-only drivers). Falls back to a REAL web subscription when the flag
    //     isn't set yet, so a driver stays assignable even if the backfill
    //     hasn't run — no deploy-ordering footgun.
    //   - cooldown not active (last assignment didn't time out)
    //
    // Lat/lng absence is OK — used only for distance sort. If GPS is missing
    // we fall back to the restaurant location for sort distance, treating
    // the driver as if they're at the restaurant. They probably are if their
    // phone hasn't pinged.
    if (d.status === 'off_shift') continue;
    if (d.status === 'on_break') continue;   // Pausa: a paused driver is never offered an order
    // computePushReachable on the driver record only sees web push_subscription
    // (FCM tokens are server-only), which is exactly the legacy fallback we want.
    const reachable = (typeof d.push_reachable === 'boolean') ? d.push_reachable : computePushReachable(d);
    if (!reachable) continue;
    if (d.timeout_until && d.timeout_until > now) continue;

    const orderCount = activeOrdersByDriver[driverId] ? activeOrdersByDriver[driverId].size : 0;

    // Stacking eligibility (see STACKING_RULES above):
    //   - 0 orders: eligible (takes the 1st)
    //   - 1 order AND status in STACKABLE_STATUSES (available | assigned |
    //     at_restaurant): stack the 2nd — driver is still in the pre-departure
    //     window (heading to / waiting at the restaurant), so the 2nd pizza
    //     rides along.
    //   - 1 order, any other status (en_route_delivery, returning, on_break):
    //     full — the driver already left with the food.
    //   - 2+ orders: full.
    let cap;
    if (orderCount === 0) {
      cap = 2;
    } else if (orderCount === 1 && STACKABLE_STATUSES.has(d.status)) {
      cap = 2;
    } else {
      cap = orderCount;  // at cap → filtered out below
    }
    if (orderCount >= cap) continue;

    // If GPS data missing/stale, treat driver as if at the restaurant
    // (distance = 0). Better than excluding them outright when their phone
    // just hasn't pinged in a while.
    let distanceKm;
    if (typeof d.lat === 'number' && typeof d.lng === 'number') {
      distanceKm = haversineKm(d.lat, d.lng, hubLat, hubLng);
    } else {
      distanceKm = 0;
    }
    const statusPriority = STATUS_PRIORITY[d.status] ?? 99;
    const hasAcceptedOrder = (acceptedOrdersByDriver[driverId]?.size || 0) > 0;
    // S2 note: the same-hub force-accept gate is NOT computed here — it is resolved fail-closed (against
    // the new order's own pickup hub) in reassertAssignable right before the write (TOCTOU-safe). This
    // loop only ranks eligibility; hubLat/hubLng here are for the distance sort (resolveAssignHub).
    eligible.push({ driverId, orderCount, hasAcceptedOrder, statusPriority, distanceKm, name: d.name || driverId });
  }

  // stacked-seq r5 T5(i): ONLY with {stackFilter} (autoAssign / sweep, flag ON) — a 1-order driver stays a candidate iff the pair is
  // cross-hub (D7: today's rule) or same-hub AND the cheap gate passes. Without the option (flag OFF, timeout) nothing changes.
  if (opts && opts.stackFilter) eligible.splice(0, eligible.length, ...(await SEQ.filterEligible(db, tasks, eligible, activeOrdersByDriver, opts.stackFilter.newOid)));
  if (!(await BG.keepEligible(db, eligible, drivers, opts && opts.gateRun))) return null;   // min-version gate (ONE floor read per call, bounded): absent ⇒ eligible.length === 0 as before; set ⇒ below-floor / unreported dropped; bad / stalled ⇒ none + one alert
  eligible.sort((a, b) => {
    if (a.orderCount !== b.orderCount) return a.orderCount - b.orderCount;
    if (a.statusPriority !== b.statusPriority) return a.statusPriority - b.statusPriority;
    return a.distanceKm - b.distanceKm;
  });
  return eligible[0];
}

/**
 * Build the atomic update for assigning an order's pickup+delivery tasks
 * to a driver. Sets assignment_deadline (used by timeout monitor + driver UI
 * countdown) and bumps assignment_attempts.
 *
 * @param isStacked  true when this driver already has an accepted/in-progress
 *                   order. Stacked orders skip the swipe-to-accept flow:
 *                   tasks start in 'accepted' status (not 'assigned'), so the
 *                   timeout monitor treats them as already-handled and the
 *                   driver UI renders them as queue cards (no countdown chip).
 *                   The driver implicitly accepted them by accepting the
 *                   active order; we don't want to demand a separate swipe
 *                   while they're delivering / driving.
 */
function buildAssignmentUpdates(orderId, driverId, attempts, isAutoAssigned, isStacked = false) {
  const now = Date.now();
  const deadline = now + ACCEPT_TIMEOUT_MS;
  const status = isStacked ? 'accepted' : 'assigned';
  const updates = {};
  for (const taskType of ['pickup', 'delivery']) {
    const taskId = `${orderId}_${taskType}`;
    updates[`tasks/${taskId}/assigned_driver_id`] = driverId;
    updates[`tasks/${taskId}/status`] = status;
    updates[`tasks/${taskId}/assigned_at`] = ServerValue.TIMESTAMP;
    if (isStacked) {
      // Skip deadline/attempts since acceptance is implicit and timeout
      // monitor doesn't fire (it only acts when status is 'assigned').
      updates[`tasks/${taskId}/accepted_at`] = ServerValue.TIMESTAMP;
    } else {
      updates[`tasks/${taskId}/assignment_deadline`] = deadline;
      updates[`tasks/${taskId}/assignment_attempts`] = attempts;
    }
    if (isAutoAssigned) {
      updates[`tasks/${taskId}/auto_assigned`] = true;
    }
  }
  // S3f (gate finding B): every finalize clears the delivery's self-heal marker, so a marker set by the
  // sweeper while observing this claim can never survive a successful finalize and later mislead the heal
  // pass into nulling a FUTURE live claim. (Shared by autoAssign / timeout-reassign / sweeper finalizes.)
  updates[`tasks/${orderId}_delivery/half_claim_since`] = null;
  return updates;
}

// Re-derive whether a driver is still assignable, re-reading current state.
// Closes the TOCTOU race between pickEligibleDriver's snapshot and the
// assignment write (driver may have gone en_route via the pickup swipe, clocked
// off, or been stacked by a concurrent trigger). Mirrors the eligibility + cap
// logic in pickEligibleDriver. Pilot-tier guard; a per-driver capacity lease is
// the harden-before-scale form (see SHERPA_DRIVER_PLAN.md).
// brand-agnostic X1 (r3 §E): an order with no hub (no stamped snapshot, no restaurant identity hub) is NEVER auto-assigned —
// ONE keyed dispatcher alert per order, written set-if-absent (the sweep / monitor re-passes raise no duplicate). The order
// stays in SIN ASIGNAR for the dispatcher.
async function alertHubUnresolved(db, orderId, order, site) {
  try {
    await db.ref(`dispatcher_alerts/hub_unresolved_${orderId}`).transaction((cur) => (cur == null
      ? { type: 'hub_unresolved', order_id: orderId, restaurant_id: (order && order.restaurant_id) || null, created_at: Date.now() }
      : undefined), undefined, false);
  } catch (e) { console.error(`${site}: hub_unresolved alert failed for ${orderId}`, e && e.message); }
}

async function reassertAssignable(db, driverId, newOrderId = null) {
  // brand-agnostic X1 (r3 §D): the identity I/O happens BEFORE the final state reads — a PRELOAD of tasks (stale is fine) names
  // the restaurants the same-hub decision needs, their hubs are read fresh, THEN the final reads below, then a synchronous
  // decision. Nothing is awaited between the final read and the returned decision; a restaurant that appears only in the final
  // read is missing from `hubs` → no force-accept (fail closed).
  const preTasks = (await db.ref('tasks').once('value')).val() || {};
  const hubRids = sameHubRids(preTasks, driverId, newOrderId);
  await trackerHold('assign:hub', { driverId, newOrderId });   // test seam (inert in production)
  const hubs = Object.fromEntries(await Promise.all(hubRids.map(async (rid) => [rid, await hubForFresh(db, rid)])));
  const [dSnap, tSnap] = await Promise.all([
    db.ref(`drivers/${driverId}`).once('value'),
    db.ref('tasks').once('value')
  ]);
  const d = dSnap.val();
  if (!d) return { ok: false, reason: 'no_driver' };
  if (d.status === 'off_shift') return { ok: false, reason: 'off_shift' };
  if (d.status === 'on_break') return { ok: false, reason: 'on_break' };   // Pausa: refused right before the write
  const reachable = (typeof d.push_reachable === 'boolean')
    ? d.push_reachable : !!(d.push_subscription && d.push_subscription.endpoint);
  if (!reachable) return { ok: false, reason: 'unreachable' };
  if (d.timeout_until && d.timeout_until > Date.now()) return { ok: false, reason: 'cooldown' };

  const tasks = tSnap.val() || {};
  // S3a: exclude the order being placed (newOrderId) from the cap count — the sweeper CAS-claims the
  // delivery task BEFORE this recheck, so counting it would wrongly reject a valid stackable driver.
  // No-op for the S2 auto-assign caller (the order isn't claimed there yet).
  const orderCount = activeOrderCount(tasks, driverId, newOrderId);
  let cap;
  if (orderCount === 0) cap = 1;
  else if (orderCount === 1 && STACKABLE_STATUSES.has(d.status)) cap = 2;
  else cap = orderCount;
  if (orderCount >= cap) return { ok: false, reason: `at_cap(${orderCount})` };
  // S2 (TOCTOU-safe): recompute same-hub from THIS fresh read so the force-accept gate uses the state
  // as of right-before-write, not the stale pick-time value.
  const hasAcceptedSameHubOrder = driverHasSameHubAccepted(tasks, driverId, newOrderId, hubs);
  return { ok: true, orderCount, hasAcceptedSameHubOrder };
}

// S3d: roll a delivery claim back after a finalize-write failure, and make a DOUBLE fault loud. If the
// finalize update() threw AND the rollback transaction also throws, the order is left delivery-claimed +
// pickup-unassigned = hidden from SIN ASIGNAR (getPendingOrders keys off delivery) with no armed timer —
// a silent strand. We retry the rollback once, then push a dispatcher_alert so a human recovers it rather
// than the order vanishing. Shared by all three server writers' catch blocks.
async function rollbackOrAlert(db, claim, orderId, ctx) {
  try {
    await claim.rollback();
    return;
  } catch (e1) {
    console.error(`${ctx}: rollback failed for ${orderId}, retrying once`, e1);
  }
  try {
    await claim.rollback();
  } catch (e2) {
    console.error(`${ctx}: rollback failed twice for ${orderId} — order may be stranded`, e2);
    try {
      await db.ref('dispatcher_alerts').push({
        type: 'assignment_strand',
        order_id: orderId,
        context: ctx,
        created_at: ServerValue.TIMESTAMP
      });
    } catch (e3) {
      console.error(`${ctx}: strand alert also failed for ${orderId}`, e3);
    }
  }
}

// S3e (gate finding 3): unassign an order back to SIN ASIGNAR (null BOTH tasks), CAS-GUARDED so it can't
// clobber a concurrent reassign. The timeout-monitor's escalation branches run after awaits
// (pickEligibleDriver / order reads) during which a reassign could move the order A→B; a plain null-write
// would then clobber B's fresh assignment. We CAS the delivery to null only if it's STILL on `driverId`
// (claimDelivery to null with expectCurrent=driverId); if that aborts, another writer owns the order now —
// leave it untouched. Returns true iff we actually unassigned. On a post-CAS write failure, restores the
// timed-out driver (consistent, no strand). Extends the universal-CAS discipline to the UNASSIGN paths.
async function expectedIneligibleOrMain(e, db, svcDb, target, ctx) {   // S1a §3 (codex r3 P1-1 + r4 P1 + r6 P2-1)
  if (svcDb === db) return false;   // flag-off: exactly main's error path (no read, no divergence)
  let ineligible;
  try { ineligible = await isExpectedEligibilityDenial(e, db, target); }
  catch (ce) { console.error(`${ctx}: eligibility classification unavailable (read=account, ${(ce && ce.message) || ce}, mode=${(e && e.svcMode) || 'unread'}); original denial ${(e && (e.code || e.message)) || e} — falling back to main's rollback`); return false; }
  if (e && e.svcReadTimeout) console.error(`${ctx}: classify_timeout carried — a denial-path ${e.svcReadTimeout.read} read timed out (mode=${e.svcReadTimeout.mode}); original denial ${(e && (e.code || e.message)) || e} — ${ineligible ? 'release (positively ineligible)' : 'main rollback'}`);
  return ineligible;
}
async function releaseAndAlert(db, orderId, driverId) {   // S1a §3 (codex r3 P1-2)
  if (!(await releaseToSinAsignar(db, orderId, driverId))) return false;   // not ours to release (already null / re-owned) — no alert
  const o = (await db.ref(`orders/${orderId}`).once('value')).val() || {};
  await db.ref('dispatcher_alerts').push({ type: 'no_drivers_available', order_id: orderId, customer_name: o.recipient_name || 'Cliente', total: o.total || null, created_at: ServerValue.TIMESTAMP });
  return true;
}
async function releaseToSinAsignar(db, orderId, driverId) {
  // Clear the self-heal marker FIRST (invariant: clear the marker before every null-transition of
  // assigned_driver_id — a null delivery must never carry a stale marker a re-claim could inherit).
  // Defensive — a consistent timed-out order normally carries no marker.
  await db.ref(`tasks/${orderId}_delivery/half_claim_since`).set(null);
  // CAS the delivery FROM the timed-out driver → null, and only proceed if we ACTUALLY transitioned it (not
  // if it was already null, and not if another driver now owns it). Uses the dedicated release primitive —
  // NOT claimDelivery(target=null), whose null-target ownership test false-positives on an already-null
  // delivery and whose rollback would RESURRECT the timed-out driver onto an already-released order.
  const { released } = await releaseDeliveryFromDriver(db, orderId, driverId);
  if (!released) return false;   // wasn't ours to release (already null, or re-owned) — leave it
  const updates = {};
  for (const taskType of ['pickup', 'delivery']) {
    const tid = `${orderId}_${taskType}`;
    updates[`tasks/${tid}/assigned_driver_id`] = null;
    updates[`tasks/${tid}/status`] = 'pending';
    updates[`tasks/${tid}/assignment_deadline`] = null;
  }
  updates[`tasks/${orderId}_delivery/half_claim_since`] = null;
  try {
    await db.ref().update(updates);
    return true;
  } catch (e) {
    // The delivery is ALREADY released (null). Do NOT restore the driver — a failed release must never
    // resurrect. The pickup is left on the old driver = a reverse-mismatch that the sweeper heal reconciles
    // to SIN ASIGNAR within a cycle. Report not-fully-released so the caller skips the premature alert.
    console.error(`releaseToSinAsignar: pickup-unassign failed for ${orderId} (delivery released; heal will reconcile the pickup)`, e);
    return false;
  }
}

// ============================================================
// autoAssignOnOrderCreate — auto-assign delivery orders to closest driver
// ============================================================
//
// Fires when /orders/{orderId} is written. Waits 30 seconds (grace period
// for manual dispatcher intervention), then re-checks. If still unassigned
// AND auto-assign is globally enabled, picks the best eligible driver and
// assigns both pickup + delivery tasks atomically.
//
// If no eligible drivers exist, writes a /dispatcher_alerts/{id} record so
// the dispatcher's UI shows a banner + plays an alert sound.

exports.autoAssignOnOrderCreate = onValueWritten(
  {
    ref: '/orders/{orderId}',
    region: 'us-central1',
    timeoutSeconds: 90,  // 30s sleep + ample headroom for the assignment query
    secrets: [ROUTES_API_KEY]   // stacked-seq r5 T3
  },
  async (event) => {
    const seqInvocationDeadline = Date.now() + 90 * 1000;   // stacked-seq r5 T5: the 90 s invocation budget INCLUDES the grace sleep
    const before = event.data.before.val();
    const after = event.data.after.val();

    // Fire when the order BECOMES live (status → 'new'): cash orders at create
    // (before == null), and online orders when a verified payment materializes them
    // (before.status was 'pending_payment'). Ignore the pending_payment write itself
    // and all later updates. Unifies the cash + online dispatch entry point (§D).
    if (!after) return;
    const becameNew = after.status === 'new' && (before === null || before.status !== 'new');
    if (!becameNew) return;

    const orderId = event.params.orderId;

    // Skip non-delivery orders
    if (after.order_type && after.order_type !== 'delivery') {
      console.log(`autoAssign: skipping ${orderId} (order_type=${after.order_type})`);
      return;
    }

    console.log(`autoAssign: scheduling for order ${orderId}, waiting ${GRACE_PERIOD_MS}ms`);

    const db = getDatabase();
    const svcDb = await pickHandle(db);   // S1a §3 — ownership-creating writes are rules-bound
    await sleep(GRACE_PERIOD_MS);

    // Check global toggle
    const enabledSnap = await db.ref('config/auto_assign_enabled').once('value');
    if (enabledSnap.val() === false) {
      console.log(`autoAssign: skipping ${orderId} (globally disabled)`);
      return;
    }

    // Re-fetch the pickup task — manual assignment during grace?
    const pickupSnap = await db.ref(`tasks/${orderId}_pickup`).once('value');
    const pickup = pickupSnap.val();
    if (!pickup) {
      console.log(`autoAssign: pickup task not found for ${orderId}, skipping`);
      return;
    }
    if (pickup.assigned_driver_id) {
      console.log(`autoAssign: ${orderId} already assigned to ${pickup.assigned_driver_id} during grace`);
      return;
    }
    // Re-check the order itself — was it cancelled or otherwise progressed
    // during the 30s grace window? Without this, a dispatcher who cancels
    // a freshly-placed order in the first 30s would have it auto-assigned
    // anyway (cancelOrder updates status but doesn't touch
    // assigned_driver_id, so the check above passes). The task-status
    // check covers the same scenario from the task side.
    const orderSnap = await db.ref(`orders/${orderId}`).once('value');
    const orderNow = orderSnap.val();
    if (!orderNow) {
      console.log(`autoAssign: order ${orderId} disappeared during grace, skipping`);
      return;
    }
    if (!AUTO_ASSIGNABLE_STATUSES.has(orderNow.status)) {
      console.log(`autoAssign: ${orderId} status is '${orderNow.status}' (not auto-assignable), skipping`);
      return;
    }
    if (merchantHooks.heldByReject(orderNow)) { console.log(`autoAssign: ${orderId} held (handheld reject / cancel claim), skipping`); return; } if (pickup.status === 'cancelled') {   // h1 A-R1
      console.log(`autoAssign: ${orderId} pickup task is cancelled, skipping`);
      return;
    }

    // C1 + brand-agnostic X1: assign against the order's restaurant hub (stamped snapshot, else its identity). No hub → never
    // auto-assigned (one keyed alert; it stays in SIN ASIGNAR); a failed identity read → skipped now, the sweep retries.
    const assignHub = await resolveAssignHub(db, orderNow);
    if (assignHub.unresolved) {
      console.warn(`autoAssign: ${orderId} has no resolvable hub (${assignHub.unresolved}) — not auto-assigned`);
      if (assignHub.unresolved === 'no_hub') await alertHubUnresolved(db, orderId, orderNow, 'autoAssign');
      return;
    }
    const { hubLat, hubLng } = assignHub;
    const seqOn = await SEQ.readSeqFlag(db);   // stacked-seq r5 T5: read ONCE per invocation; OFF → every line below is today's
    const chosen = await pickEligibleDriver(db, [], hubLat, hubLng, seqOn ? { stackFilter: { newOid: orderId } } : undefined);
    if (!chosen) {
      console.warn(`autoAssign: no eligible drivers for ${orderId}, alerting dispatcher`);
      await db.ref('dispatcher_alerts').push({
        type: 'no_drivers_available',
        order_id: orderId,
        customer_name: after.recipient_name || 'Cliente',
        total: after.total || null,
        created_at: ServerValue.TIMESTAMP
      });
      return;
    }

    console.log(`autoAssign: assigning ${orderId} → ${chosen.driverId} (${chosen.distanceKm.toFixed(2)}km, ${chosen.orderCount} active)`);

    // Close the TOCTOU race: re-read the chosen driver right before the write.
    // If they're no longer assignable (clocked off / went en_route / stacked by
    // a concurrent trigger), abort and alert rather than over-stack them.
    const recheck = await reassertAssignable(db, chosen.driverId, orderId);
    if (!recheck.ok) {
      console.warn(`autoAssign: ${orderId} — ${chosen.driverId} no longer assignable (${recheck.reason}); alerting`);
      await db.ref('dispatcher_alerts').push({
        type: 'no_drivers_available',
        order_id: orderId,
        customer_name: after.recipient_name || 'Cliente',
        total: after.total || null,
        created_at: ServerValue.TIMESTAMP
      });
      return;
    }

    // STACK (force-accept the new order, no swipe) ONLY when the driver has already ACCEPTED an order
    // at the SAME hub as this one — computed from the FRESH recheck read (TOCTOU-safe), so a driver who
    // accepted a cross-hub order between pick and recheck is not force-accepted. A cross-hub 2nd order
    // stays 'assigned' (swipe-to-accept). orderCount stays the basis for the 2-order cap (unchanged).
    const isStacked = recheck.hasAcceptedSameHubOrder;
    if (isStacked) {
      console.log(`autoAssign: ${orderId} is SAME-HUB STACKED on ${chosen.driverId} (already has ${chosen.orderCount} active)`);
    }

    // stacked-seq r5 T5(ii): a same-hub pair is planned BEFORE the claim (no claim is held across Routes). Cross-hub / not one
    // other order → today's path (D7). Any same-hub refusal, a deadline or no time left → SINGLE: the existing no-taker alert,
    // no claim. The deadline is checked again right before the claim.
    let seq = null;
    if (seqOn && recheck.orderCount === 1) {
      const p = await SEQ.planForWriter({ db, uid: chosen.driverId, newOid: orderId, invocationDeadline: seqInvocationDeadline, key: routesKey() });
      if (p.mode === 'stack') seq = p;
      if (p.mode === 'single' || (seq && Date.now() >= seq.deadlineAt)) {
        console.warn(`autoAssign: ${orderId} not stacked on ${chosen.driverId} (${p.reason || 'deadline'}) — single, alerting`);
        await db.ref('dispatcher_alerts').push({ type: 'no_drivers_available', order_id: orderId, customer_name: after.recipient_name || 'Cliente', total: after.total || null, created_at: ServerValue.TIMESTAMP });
        return;
      }
    }

    // S3d: CAS-claim the delivery task before the finalize write, so a manual assign / sweep landing in
    // the window between reassert and this write can't be overwritten (and vice-versa). NULL-claim: a
    // brand-new order's delivery is null → the claim commits uncontended and the finalize update() below
    // rewrites the same value — identical end state to the pre-S3d plain write (no-op on the happy path).
    // Only a genuine race (another writer already claimed) makes it back off instead of double-assigning.
    let claim;
    try { claim = await svcWriteOrFallback(db, svcDb, (h) => claimDelivery(h, orderId, chosen.driverId), { site: 'autoAssign.claim', target: chosen.driverId }); }   // S1a §3
    catch (e) { if (await expectedIneligibleOrMain(e, db, svcDb, chosen.driverId, 'autoAssign')) { console.warn(`autoAssign: ${orderId} — ${chosen.driverId} not eligible at claim (${e && (e.code || e.message)}); leaving unassigned`); return; } throw e; }
    if (!claim.claimed) {
      console.warn(`autoAssign: ${orderId} — delivery already claimed by ${claim.current} during finalize; backing off`);
      return;
    }

    // stacked-seq r5 T5(iii) (r1 P1 ×2): a SEQUENCED placement runs its post-claim checks — the hold check, then the stack re-check
    // — under ONE 3 s deadline started HERE, right after the claim; held / changed / confirm false / a throw / the deadline each roll
    // back through rollbackOrAlert (retry + assignment_strand alert); confirm false also raises the existing no-taker alert.
    if (seq) {
      const v = await SEQ.sequencedPostClaim({ budget: SEQ.claimBudget(seq), hold: () => merchantHooks.holdAfterClaim(db, orderId, (o) => !AUTO_ASSIGNABLE_STATUSES.has(o.status)), rollback: () => rollbackOrAlert(db, claim, orderId, 'autoAssign'), db, uid: chosen.driverId, newOid: orderId, decision: seq.decision, reassert: reassertAssignable, isAssignable: (o) => AUTO_ASSIGNABLE_STATUSES.has(o.status), isHeld: (o) => merchantHooks.heldByReject(o) });
      if (v === 'refused') await db.ref('dispatcher_alerts').push({ type: 'no_drivers_available', order_id: orderId, customer_name: after.recipient_name || 'Cliente', total: after.total || null, created_at: ServerValue.TIMESTAMP });
      if (v !== 'ok') { console.log(`autoAssign: ${orderId} stack post-claim check → ${v}, rolled back`); return; }
    }

    // attempts=1 = initial assignment. monitorAssignmentTimeout uses this
    // for its 2-strikes rule (only relevant for non-stacked).
    if (!seq && await merchantHooks.holdAfterClaim(db, orderId, (o) => !AUTO_ASSIGNABLE_STATUSES.has(o.status))) { console.log(`autoAssign: ${orderId} held or gone after the claim, rolling back`); await claim.rollback(); return; } const updates = buildAssignmentUpdates(orderId, chosen.driverId, 1, true, isStacked);   // h1 A-R1
    if (seq) Object.assign(updates, stackCopies(seq.decision, chosen.driverId));   // stacked-seq r5: the copies ride in the ONE finalize update()
    try {
      await svcWriteOrFallback(db, svcDb, (h) => h.ref().update(updates), { site: 'autoAssign.finalize', target: chosen.driverId });   // S1a §3
      console.log(`autoAssign: success for ${orderId} → ${chosen.driverId}`);
    } catch (e) {
      console.error(`autoAssign: write failed for ${orderId}`, e);
      await rollbackOrAlert(db, claim, orderId, 'autoAssign');  // return delivery to SIN ASIGNAR (alert on double-fault)
    }
  }
);

// ============================================================
// monitorAssignmentTimeout — 60s acceptance timer + reassignment
// ============================================================
//
// Fires whenever a pickup task's assigned_driver_id changes (manual or auto).
// Sleeps for ACCEPT_TIMEOUT_MS, then checks if the driver accepted. If still
// in 'assigned' state, treats as a no-response timeout:
//   1. Marks the driver with a 3-min cooldown (timeout_until field)
//   2. If task already had MAX_ATTEMPTS_BEFORE_TAKEOVER strikes:
//      → unassign + alert dispatcher (human takeover needed)
//   3. Otherwise, picks a new driver (excluding the timed-out one) and
//      reassigns. attempts counter increments. Another timeout monitor
//      fires for that new assignment automatically.
//
// Designed to be safe on duplicate fires: if the task is already accepted/
// completed/cancelled when the timer wakes, it's a no-op.

exports.monitorAssignmentTimeout = onValueWritten(
  {
    // Only watches the assigned_driver_id of pickup tasks. Delivery tasks
    // get their assignment as part of the same atomic update, so we don't
    // need a separate timer for them — the driver acts on pickup first.
    ref: '/tasks/{taskId}/assigned_driver_id',
    region: 'us-central1',
    timeoutSeconds: 90
  },
  async (event) => {
    const taskId = event.params.taskId;
    if (!taskId.endsWith('_pickup')) return;  // only pickup tasks

    const before = event.data.before.val();
    const after = event.data.after.val();

    // Only act when assignment is SET (or CHANGED to a new driver).
    // Clearing (after == null) means dispatcher unassigned — no timer needed.
    if (!after) return;

    // If unchanged, ignore (defensive against duplicate writes)
    if (before === after) return;

    const driverId = after;
    const orderId = taskId.replace(/_pickup$/, '');

    // For stacked orders, the task is created with status 'accepted' directly
    // (not 'assigned'), so the timeout monitor isn't needed. Quick check up
    // front saves a 60-second sleep for nothing.
    const db0 = getDatabase();
    const initialTaskSnap = await db0.ref(`tasks/${taskId}`).once('value');
    const initialTask = initialTaskSnap.val();
    if (initialTask && initialTask.status === 'accepted') {
      console.log(`timeout-monitor: ${taskId} is stacked/already-accepted, skipping`);
      return;
    }

    console.log(`timeout-monitor: starting ${ACCEPT_TIMEOUT_MS}ms timer for ${taskId} → ${driverId}`);

    const db = getDatabase();
    await sleep(ACCEPT_TIMEOUT_MS);

    // Re-fetch the task — has anything changed during the wait?
    const taskSnap = await db.ref(`tasks/${taskId}`).once('value');
    const task = taskSnap.val();
    if (!task) {
      console.log(`timeout-monitor: task ${taskId} disappeared, no-op`);
      return;
    }

    // If still assigned to the same driver AND status is still 'assigned',
    // they didn't accept in time. Otherwise (driver changed, status changed),
    // either accepted, manually reassigned, or cancelled — no-op.
    if (task.assigned_driver_id !== driverId) {
      console.log(`timeout-monitor: ${taskId} reassigned during wait (was ${driverId}, now ${task.assigned_driver_id}), no-op`);
      return;
    }
    // Check the parent ORDER status too. cancelOrder() sets task.status to
    // 'cancelled' so the next check usually catches it, but if the task
    // status is somehow stale (race, partial write), the order check is a
    // hard backstop — never reassign a cancelled order to a new driver.
    const orderForTimeoutSnap = await db.ref(`orders/${orderId}`).once('value');
    const orderForTimeout = orderForTimeoutSnap.val();
    if (!orderForTimeout) {
      console.log(`timeout-monitor: order ${orderId} disappeared, no-op`);
      return;
    }
    if (orderForTimeout.status === 'cancelled') {
      console.log(`timeout-monitor: order ${orderId} is cancelled, no-op`);
      return;
    }
    if (task.status !== 'assigned') {
      console.log(`timeout-monitor: ${taskId} no longer 'assigned' (now ${task.status}), no-op`);
      return;
    }

    console.warn(`timeout-monitor: ${driverId} did not accept ${taskId} within ${ACCEPT_TIMEOUT_MS}ms, reassigning`);

    // Apply the cooldown to this driver. 3-minute global penalty box.
    const cooldownUntil = Date.now() + TIMEOUT_COOLDOWN_MS;
    await db.ref(`drivers/${driverId}/timeout_until`).set(cooldownUntil);

    // brand-agnostic X1 (r3 §E): a hub-less order reaches this monitor only through a MANUAL dispatcher assignment (it is never
    // auto-assigned). The guard sits BEFORE BOTH branches: no reassign, no takeover release, no attempt write — the dispatcher's
    // assignment is left untouched and the keyed hub_unresolved alert is set-if-absent. An order WITH a hub follows both
    // branches exactly as before (the hub is resolved once, here).
    const timeoutHub = await resolveAssignHub(db, orderForTimeout);
    if (timeoutHub.unresolved) {
      console.warn(`timeout-monitor: ${orderId} has no resolvable hub (${timeoutHub.unresolved}) — assignment left to the dispatcher`);
      await alertHubUnresolved(db, orderId, orderForTimeout, 'timeout-monitor');
      return;
    }

    // Decide: try one more driver, or escalate to dispatcher?
    const attempts = task.assignment_attempts || 1;

    if (attempts >= MAX_ATTEMPTS_BEFORE_TAKEOVER || merchantHooks.heldByReject(orderForTimeout)) {   // h1 A-R1: a held order → takeover, never a reassign
      // Two strikes — human takeover. Unassign and alert.
      console.warn(`timeout-monitor: ${taskId} has ${attempts} attempts, escalating to dispatcher`);
      const orderSnap = await db.ref(`orders/${orderId}`).once('value');
      const order = orderSnap.val() || {};
      // CAS-guarded unassign (finding 3): only null if the delivery is still on the timed-out driver — a
      // reassign during the awaits above must not be clobbered. Alert only if we actually unassigned.
      if (await releaseToSinAsignar(db, orderId, driverId)) {
        await db.ref('dispatcher_alerts').push({
          type: 'no_response_takeover',
          order_id: orderId,
          customer_name: order.recipient_name || 'Cliente',
          total: order.total || null,
          attempts,
          created_at: ServerValue.TIMESTAMP
        });
      } else {
        console.log(`timeout-monitor: ${orderId} moved off ${driverId} before takeover-unassign; leaving it`);
      }
      return;
    }

    // First-strike timeout → try one more driver, excluding the timed-out one
    const { hubLat, hubLng } = timeoutHub;   // C1: reassign against the order's restaurant hub (resolved above)
    const nextDriver = await pickEligibleDriver(db, [driverId], hubLat, hubLng);
    if (!nextDriver) {
      console.warn(`timeout-monitor: no eligible drivers after ${driverId} timeout on ${orderId}, escalating`);
      const orderSnap = await db.ref(`orders/${orderId}`).once('value');
      const order = orderSnap.val() || {};
      // CAS-guarded unassign (finding 3), same as the 2-strike branch.
      if (await releaseToSinAsignar(db, orderId, driverId)) {
        await db.ref('dispatcher_alerts').push({
          type: 'no_drivers_available',
          order_id: orderId,
          customer_name: order.recipient_name || 'Cliente',
          total: order.total || null,
          created_at: ServerValue.TIMESTAMP
        });
      } else {
        console.log(`timeout-monitor: ${orderId} moved off ${driverId} before no-eligible-unassign; leaving it`);
      }
      return;
    }

    console.log(`timeout-monitor: reassigning ${orderId} from ${driverId} → ${nextDriver.driverId} (attempt ${attempts + 1})`);

    // S3d: CAS-claim the delivery task, REPLACING the timed-out driver — expectCurrent = driverId, NOT
    // null. The delivery is already assigned to the timed-out driver here (pickup+delivery were assigned
    // together), so a null-claim would abort every reassign. The claim only commits if the field is STILL
    // the timed-out driver; if a concurrent writer moved it during our 60s wait, we back off (the field
    // already reflects that writer's decision). Uncontended (field still == driverId), it's a no-op: the
    // finalize update() rewrites the same delivery/assigned_driver_id = nextDriver.
    const svcDb = await pickHandle(db);   // S1a §3 (codex r2 P1-2) — re-select the handle AFTER the 60s wait
    let claim;
    try { claim = await svcWriteOrFallback(db, svcDb, (h) => claimDelivery(h, orderId, nextDriver.driverId, { expectCurrent: driverId }), { site: 'timeout.claim', target: nextDriver.driverId }); }   // S1a §3
    catch (e) { if (await expectedIneligibleOrMain(e, db, svcDb, nextDriver.driverId, 'timeout-monitor')) { console.warn(`timeout-monitor: ${orderId} — ${nextDriver.driverId} not eligible at reassign claim; releasing to SIN ASIGNAR`); await releaseAndAlert(db, orderId, driverId); return; } throw e; }
    if (!claim.claimed) {
      console.log(`timeout-monitor: ${orderId} delivery no longer on ${driverId} (now ${claim.current}); backing off reassign`);
      return;
    }
    const hold = await merchantHooks.holdAfterClaim(db, orderId, (o) => o.status === 'cancelled'); if (hold === 'gone') { await claim.rollback(); return; } if (hold === 'held') { if (await merchantHooks.releaseHeld(db, orderId, nextDriver.driverId)) await db.ref('dispatcher_alerts').push({ type: 'no_response_takeover', order_id: orderId, customer_name: orderForTimeout.recipient_name || 'Cliente', total: orderForTimeout.total || null, attempts, created_at: ServerValue.TIMESTAMP }); return; } const reassignUpdates = buildAssignmentUpdates(orderId, nextDriver.driverId, attempts + 1, true);   // h1 A-R1
    try {
      await svcWriteOrFallback(db, svcDb, (h) => h.ref().update(reassignUpdates), { site: 'timeout.finalize', target: nextDriver.driverId });   // S1a §3
      // The new assigned_driver_id write will trigger another monitorAssignmentTimeout
      // for the new driver. The notifyDriverOnAssignment trigger will push to them.
    } catch (e) {
      if (await expectedIneligibleOrMain(e, db, svcDb, nextDriver.driverId, 'timeout-monitor')) {   // S1a §3 (codex r3 P1-2 + r4 P1) — POSITIVELY ineligible between claim and finalize: release, never restore the expired owner
        console.warn(`timeout-monitor: ${orderId} — ${nextDriver.driverId} became ineligible between claim and finalize; releasing to SIN ASIGNAR`);
        await releaseAndAlert(db, orderId, nextDriver.driverId); return;
      }
      console.error(`timeout-monitor: reassignment write failed for ${orderId}`, e);
      await rollbackOrAlert(db, claim, orderId, 'timeout-reassign');  // restore timed-out driver (alert on double-fault; also the fall-back when eligibility can't be established — codex r4 P1)
    }
  }
);

// ============================================================
// sweepPendingOrders — S3: re-offer stuck pending orders to newly-eligible drivers
// ============================================================
//
// A pending order that ran out of drivers (autoAssign / timeout no-eligible) sits in SIN ASIGNAR
// (dispatcher-visible) — today, manual-only. This scheduled sweep re-offers such orders to any
// newly-eligible driver via the NORMAL placement path (a normal 'assigned' swipe that re-arms
// monitorAssignmentTimeout), so a freed-up driver picks them up without a human. Dispatcher-parked
// orders are exempt (the explicit "behaves like today" opt-out). It is NEVER removed from SIN ASIGNAR
// (always human-grabbable) → no black hole by construction.
//
// PURELY ADDITIVE: the entire timeout/assign path is unchanged. The one new behaviour (auto-retry of
// pending orders) is the conscious change (pinned via sweepDecision in sweep-pending.test.js).
//
// retry_count (on the delivery task) counts actual OFFERS that then bounced (drivers declining), NOT
// no-driver cycles — so a no-taker order keeps waiting for a driver to free, and the throttle only
// gives up on an order drivers repeatedly decline (dispatcher then looks / parks it).
const SWEEP_INTERVAL_MS = 60 * 1000;
const SWEEP_RETRY_MAX = 2;
// Finding 4: a half-claim must persist THIS long (≥ a full sweep cycle) before the sweeper heals it, so a
// live in-flight claim (claim→finalize is milliseconds) is never mistaken for a strand.
const HALF_CLAIM_STALE_MS = 2 * SWEEP_INTERVAL_MS;

exports.sweepPendingOrders = onSchedule(
  { schedule: 'every 1 minutes', region: 'us-central1', timeoutSeconds: 120, memory: '256MiB', secrets: [ROUTES_API_KEY] },   // stacked-seq r5 T3
  async () => {
    const db = getDatabase();
    const svcDb = await pickHandle(db);   // S1a §3 — ownership-creating writes are rules-bound
    const now = Date.now();
    const seqStart = now; let seqPlans = 0; let seqOn = null; const gateRun = BG.runScope();   // min-version: ONE gate scope per sweep run (a stall fails the rest of THIS run closed, once) · stacked-seq r5 T5: ≤ 2 plans per tick, only while < 60 s of 120 elapsed
    // Read config + all data up front. The HEAL pass runs EVERY tick regardless of the flags (H1) — the
    // delivery CAS-claim is on the LIVE autoAssign/timeout paths, so a strand there must self-heal even
    // while the pending-re-offer behaviour is OFF. Only the OFFER pass is gated.
    const [sweepEnabledSnap, autoEnabledSnap, tasksSnap, ordersFeed] = await Promise.all([
      db.ref('config/sweep_pending_enabled').once('value'),
      db.ref('config/auto_assign_enabled').once('value'),
      db.ref('tasks').once('value'),
      require('./sweep-acquire').readFeedOrders(db, 'p1a', { terminalStatuses: HEAL_TERMINAL_STATUSES })   // gcp-cost S2b (Codex #827 P1-2): bounded P1a status feed acquired IN PARALLEL with config/tasks (asm18 parallel acquisition restored so OFF/fallback stays within the 60s sequencing budget); rule-27 fallback to the full /orders read on OFF / unreadable flag / acquire timeout inside readFeedOrders; flag default OFF ⇒ asm18 byte-equivalent
    ]);
    const orders = ordersFeed;   // gcp-cost S2b: the bounded feed from the parallel batch above (COMPLEMENT of HEAL_TERMINAL_STATUSES, complete for the heal + offer passes)
    const tasks = tasksSnap.val() || {};
    let offered = 0, waiting = 0, healed = 0;

    // ---- HEAL PASS (ALWAYS on, H1) — self-heal stranded/inconsistent assignments ----
    // A process death between a delivery CAS-claim and its finalize leaves pickup and delivery on DIFFERENT
    // drivers — a "half-claim" (delivery claimed, pickup null: autoAssign/sweeper/manual) or a "split"
    // (delivery→new, pickup still old: timeout-reassign/reassignOrder). Both are hidden from SIN ASIGNAR and
    // never self-recover; the split even leaves two drivers each holding half an order. This is the safety
    // net for the universal CAS on the LIVE paths, so it runs regardless of the offer flag.
    // assignmentStrandState two-passes via a half_claim_since marker so a live in-flight window (ms) is
    // never healed (staleMs=120s > every writer's 90s claim→finalize bound).
    for (const orderId of Object.keys(orders)) {
      // #4: never TOUCH a terminal (done) order — skip BEFORE strand-eval so a delivered/cancelled
      // order with a historical mismatch gets zero sweeper writes (no mark/wait/heal marker churn).
      // The fresh-status re-read at the heal step below stays, for a cancel/delivery that lands AFTER
      // this batch snapshot but before the (much later) heal write.
      if (HEAL_TERMINAL_STATUSES.has(orders[orderId]?.status)) continue;
      const delTask = tasks[`${orderId}_delivery`];
      const pickTask = tasks[`${orderId}_pickup`];
      const st = assignmentStrandState(pickTask, delTask, now, { staleMs: HALF_CLAIM_STALE_MS });
      if (st === 'none') {
        if (delTask && typeof delTask.half_claim_since === 'number') {
          await db.ref(`tasks/${orderId}_delivery/half_claim_since`).set(null);  // clear a stale marker on a since-consistent order
        }
        continue;
      }
      if (st === 'mark') { await db.ref(`tasks/${orderId}_delivery/half_claim_since`).set(now); continue; }
      if (st === 'wait') continue;
      // st === 'heal'. Two server-gate guards on this destructive write:
      //   #2 terminal — re-read the order status FRESH (a cancel/delivery may have landed after the batch
      //      snapshot); never heal a TERMINAL order (cancelled/delivered/completed) — its tasks are
      //      legitimately final (fix #4) — just clear any stale marker.
      const freshStatus = (await db.ref(`orders/${orderId}/status`).once('value')).val();
      if (HEAL_TERMINAL_STATUSES.has(freshStatus)) {
        if (delTask && typeof delTask.half_claim_since === 'number') {
          await db.ref(`tasks/${orderId}_delivery/half_claim_since`).set(null);
        }
        continue;
      }
      //   #1 overlapping healers — CAS each task's assigned_driver_id on the STRANDED snapshot value, so a
      //      re-claim since the snapshot (changed assigned_driver_id) aborts the txn and is never clobbered.
      //      Restores the CAS-guard the S3i atomic-update dropped. Clears the marker FIRST (clear-first).
      // KNOWN RESIDUAL (accepted, arbiter-logged — see DRIVER_PICKUP_HUB_S3d.md): if the order transitions
      // to terminal (delivered/cancelled) in the sub-second window BETWEEN the fresh-status read above and
      // this task-CAS, the heal still nulls its task assigned_driver_id. Cosmetic only — the order is
      // already done, so its task drivers no longer drive any live behavior; and the CAS is per-task-leaf,
      // so there's no clean way to atomically condition it on the order-status node. Rare² (terminal
      // transition × already-stranded mismatch); prod dry-run (Gate 3.6) found zero live instances.
      const strandedDel = delTask.assigned_driver_id == null ? null : delTask.assigned_driver_id;
      const strandedPick = pickTask && pickTask.assigned_driver_id != null ? pickTask.assigned_driver_id : null;
      const { healed: didHeal } = await healStrandedOrder(db, orderId, strandedDel, strandedPick);
      if (didHeal) {
        healed++;
        console.warn(`sweepPending: self-healed strand ${orderId} (delivery ${strandedDel}, pickup ${strandedPick})`);
        // RELEASE RACE (owner edge-case rule): a CONFIRMED (≥ HALF_CLAIM_STALE_MS persisted) and committed heal → ONE create-only
        // dispatcher alert carrying order_id (Torre click-through). Bounded (3 s) and best-effort: never blocks the sweep.
        await alertAssignmentConflict(db, { orderId, deliveryDriverId: strandedDel, pickupDriverId: strandedPick, now });
      }
    }

    // S1a §5 (codex r1 P1-5) — monitoring backstop (read-only, ALWAYS runs; BEFORE the offer-switch gate so it is
    // never skipped when the offer pass is off). Detects a DEACTIVATED driver that still owns a nonterminal task OR
    // holds an open shift, and reconciles ONE actionable dispatcher alert per such driver against the CURRENT state
    // (fresh reads; cleared when the violation resolves; content refreshed when the affected work changes). Keyed
    // strictly on deactivated===true; NO mutation of task/order/shift. Inert until S1b deactivates anyone.
    try {
      const [monTasksSnap, monDriversSnap, monAlertsSnap] = await Promise.all([
        db.ref('tasks').once('value'), db.ref('drivers').once('value'), db.ref('dispatcher_alerts').once('value')
      ]);
      const monTasks = monTasksSnap.val() || {}; const monDrivers = monDriversSnap.val() || {};
      const monOwnerOrders = {};
      for (const [monTid, monT] of Object.entries(monTasks)) {
        if (monT && monT.assigned_driver_id && monT.status !== 'completed' && monT.status !== 'cancelled') {
          (monOwnerOrders[monT.assigned_driver_id] = monOwnerOrders[monT.assigned_driver_id] || new Set()).add(monT.order_id || monTid);
        }
      }
      const monCandidates = new Set(Object.keys(monOwnerOrders));
      for (const [monUid, monD] of Object.entries(monDrivers)) {
        if (monD && (monD.active === true || (monD.current_shift_id !== undefined && monD.current_shift_id !== null))) monCandidates.add(monUid);
      }
      const monViolations = {};
      for (const monUid of monCandidates) {
        if ((await db.ref(`driver_accounts/${monUid}/deactivated`).once('value')).val() !== true) continue;
        const monD = monDrivers[monUid] || {};
        monViolations[monUid] = { order_ids: monOwnerOrders[monUid] ? [...monOwnerOrders[monUid]] : [], open_shift: monD.active === true || (monD.current_shift_id !== undefined && monD.current_shift_id !== null), shift_id: monD.current_shift_id || null, driver_name: monD.name || null };
      }
      const monExisting = monAlertsSnap.val() || {}; const monUpdates = {};
      for (const [monAid, monA] of Object.entries(monExisting)) {
        if (monA && monA.type === 'driver_deactivated' && monA.driver_uid && !monViolations[monA.driver_uid]) monUpdates[`dispatcher_alerts/${monAid}`] = null;
      }
      for (const [monUid, monV] of Object.entries(monViolations)) {
        const monCanon = (a) => (a ? JSON.stringify([a.driver_name || null, [...(a.order_ids || [])].sort(), !!a.open_shift, a.shift_id || null]) : null);
        const monPrior = monExisting[`driver_deactivated_${monUid}`];
        const monNext = { type: 'driver_deactivated', driver_uid: monUid, driver_name: monV.driver_name, order_ids: monV.order_ids, open_shift: monV.open_shift, shift_id: monV.shift_id };
        if (monPrior && monCanon(monPrior) === monCanon(monNext)) continue;   // codex r2 P2 — unchanged violation: no write, preserve timestamps
        monUpdates[`dispatcher_alerts/driver_deactivated_${monUid}`] = Object.assign(monNext, { created_at: (monPrior && monPrior.created_at) || now, updated_at: now });
        console.warn(`sweepPending: driver_deactivated violation uid=${monUid} orders=${monV.order_ids.join(',')} open_shift=${monV.open_shift}`);
      }
      if (Object.keys(monUpdates).length) await db.ref().update(monUpdates);
    } catch (e) { console.error('sweepPending: deactivated monitor failed', e && e.message); }
    // ---- OFFER PASS (gated, S3a kill-switch) ----
    // Stays OFF until config/sweep_pending_enabled === true (flip only after every writer's CAS is live, so a
    // dispatcher grab landing mid-sweep can't be overwritten). Also honor the global auto-assign pause.
    if (sweepEnabledSnap.val() !== true) { if (healed) console.log(`sweepPending: healed ${healed} (offer pass off)`); return; }
    if (autoEnabledSnap.val() === false) { console.log(`sweepPending: offer pass skipped (auto-assign paused)${healed ? `, healed ${healed}` : ''}`); return; }
    const opts = { graceMs: GRACE_PERIOD_MS, sweepIntervalMs: SWEEP_INTERVAL_MS, retryMax: SWEEP_RETRY_MAX };

    for (const orderId of Object.keys(orders)) {
      const order = orders[orderId];
      if (!sweepDecision(order, tasks, now, opts).sweep || merchantHooks.heldByReject(order)) continue;   // h1 A-R1

      // Best currently-eligible driver — normal ranking (fewest orders → priority → nearest), no dibs.
      // brand-agnostic X1 (r3 §E): no hub → skip (no claim, no retry state; the keyed alert is set-if-absent, so no re-alert);
      // a failed identity read → skip this pass (retried next sweep, not alerted)
      const sweepHub = await resolveAssignHub(db, order);
      if (sweepHub.unresolved) { if (sweepHub.unresolved === 'no_hub') await alertHubUnresolved(db, orderId, order, 'sweepPending'); continue; }
      const { hubLat, hubLng } = sweepHub;
      if (seqOn === null) seqOn = await SEQ.readSeqFlag(db);   // stacked-seq r5 T5: read ONCE per invocation, only when an order is swept
      const chosen = await pickEligibleDriver(db, [], hubLat, hubLng, { ...(seqOn ? { stackFilter: { newOid: orderId } } : {}), gateRun });
      if (!chosen) { waiting++; continue; }   // no taker this cycle — leave pending, keep waiting (no throttle bump)
      // stacked-seq r5 T5(ii): plan a same-hub pair BEFORE the claim; cross-hub → today (D7); a same-hub refusal / deadline / no
      // plan budget left → single (waiting++, no claim)
      let seq = null;
      if (seqOn && chosen.orderCount === 1) {
        const mayPlan = seqPlans < 2 && Date.now() - seqStart < 60 * 1000;
        const p = await SEQ.planForWriter({ db, uid: chosen.driverId, newOid: orderId, invocationDeadline: seqStart + 120 * 1000, key: routesKey(), mayPlan });
        if (mayPlan && p.reason !== 'cross_hub' && p.reason !== 'not_one') seqPlans++;
        if (p.mode === 'stack') seq = p;
        if (p.mode === 'single' || (seq && Date.now() >= seq.deadlineAt)) { waiting++; continue; }
      }

      // S3d: CAS-claim the DELIVERY task's assigned_driver_id (null → chosen) via the shared helper. This
      // is the field getPendingOrders reads, so the claim atomically leaves SIN ASIGNAR + blocks a
      // concurrent sweep/grab, and it's invisible to monitorAssignmentTimeout (watches PICKUP) and
      // notifyDriverOnAssignment (fires on pickup only). NULL-claim: a pending order's delivery is null.
      let claim;
      try { claim = await svcWriteOrFallback(db, svcDb, (h) => claimDelivery(h, orderId, chosen.driverId), { site: 'sweeper.claim', target: chosen.driverId }); }   // S1a §3
      catch (e) { if (await expectedIneligibleOrMain(e, db, svcDb, chosen.driverId, 'sweepPending')) { console.warn(`sweepPending: ${orderId} — ${chosen.driverId} not eligible at claim (${e && (e.code || e.message)}); skipping`); continue; } throw e; }
      if (!claim.claimed) continue;   // lost the race — skip

      // S3a exception-safety: EVERYTHING after the claim is inside try/catch so any throw (recheck read,
      // finalize write, etc.) rolls the claim back — the order can never be stranded delivery-claimed +
      // hidden from SIN ASIGNAR. claim.rollback() only nulls the field if it's still OURS (no clobber).
      try {
        // TOCTOU recheck (excludes THIS order from the cap) + fresh finalize revalidation: re-read the
        // order + delivery task immediately before the write. sweepDecision ran against the batch snapshot,
        // so a dispatcher park, a cancel, a status change, or a driver-state change landing mid-sweep must
        // abort the placement. (delNow is also the FRESH source for retry_count below.)
        const pcb = SEQ.claimBudget(seq);   // stacked-seq r5 (r1 P1): sequenced → ONE 3 s deadline from the claim over every read below; else the identity
        const recheck = await pcb(reassertAssignable(db, chosen.driverId, orderId));
        const [parkedSnap, orderNowSnap, delNowSnap, pickupNowSnap] = await pcb(Promise.all([
          db.ref(`orders/${orderId}/dispatch_parked`).once('value'),
          db.ref(`orders/${orderId}`).once('value'),
          db.ref(`tasks/${orderId}_delivery`).once('value'),
          db.ref(`tasks/${orderId}_pickup`).once('value')
        ]));
        const parkedNow = parkedSnap.val();
        const orderNow = orderNowSnap.val();
        const delNow = delNowSnap.val();
        const pickupNow = pickupNowSnap.val();
        const stillOurs = !!delNow && delNow.assigned_driver_id === chosen.driverId && delNow.status !== 'cancelled';
        const stillSweepable = !!orderNow && AUTO_ASSIGNABLE_STATUSES.has(orderNow.status) && !merchantHooks.heldByReject(orderNow);   // h1 A-R1
        // Finding 2 (cancel-revival): also require a FRESH pickup that is still unassigned and not cancelled.
        // cancelOrder() flips both task statuses to 'cancelled' but does NOT touch delivery/assigned_driver_id,
        // so our claim survives a cancel — without this guard the unconditional finalize would REVIVE both
        // tasks to 'assigned' + fire a spurious driver push for an order that stays cancelled. This closes the
        // window down to the irreducible read→update gap (a few ms), documented as an accepted residual.
        const pickupClean = !!pickupNow && !pickupNow.assigned_driver_id && pickupNow.status !== 'cancelled';
        if (!recheck.ok || parkedNow || !stillOurs || !stillSweepable || !pickupClean) {
          await claim.rollback();   // back to SIN ASIGNAR, no throttle bump
          continue;
        }
        // stacked-seq r5 T5(iii): a sequenced placement re-checks under the SAME deadline (a throw / expiry → the catch below →
        // rollbackOrAlert); changed or confirm false → roll back, skip
        if (seq) {
          const pc = await SEQ.postClaimSeq({ db, uid: chosen.driverId, newOid: orderId, decision: seq.decision, reassert: reassertAssignable, sweep: true, isAssignable: (o) => AUTO_ASSIGNABLE_STATUSES.has(o.status), isHeld: (o) => merchantHooks.heldByReject(o), end: pcb.end });
          if (pc.changed || !pc.ok) { await claim.rollback(); continue; }
        }

        // Finalize as a NORMAL new offer: attempts=1 → fresh 60s deadline + slide-to-accept, re-arms the
        // timer. Same-hub force-accept (S3a): mirror autoAssign — if the chosen driver already ACCEPTED a
        // SAME-HUB order, force-accept (no swipe); a cross-hub 2nd order stays 'assigned'.
        // Atomic retry_count: read FRESH from delNow (taken under our exclusive claim — no other writer can
        // touch this delivery while we hold it), NOT the stale batch snapshot, so the bump can't double- or
        // under-count. retry_count is written SEPARATELY (buildAssignmentUpdates never touches it).
        const retryCount = (delNow.retry_count) || 0;
        const updates = buildAssignmentUpdates(orderId, chosen.driverId, 1, true, recheck.hasAcceptedSameHubOrder);
        if (seq) Object.assign(updates, stackCopies(seq.decision, chosen.driverId));   // stacked-seq r5: the copies ride in the ONE finalize
        updates[`tasks/${orderId}_delivery/retry_count`] = retryCount + 1;
        updates[`tasks/${orderId}_delivery/last_swept`] = now;
        await svcWriteOrFallback(db, svcDb, (h) => h.ref().update(updates), { site: 'sweeper.finalize', target: chosen.driverId });   // S1a §3
        offered++;
        console.log(`sweepPending: re-offered ${orderId} → ${chosen.driverId} (offer ${retryCount + 1})`);
      } catch (e) {
        console.error(`sweepPending: failed after claim for ${orderId}`, e);
        await rollbackOrAlert(db, claim, orderId, 'sweepPending');
      }
    }
    if (offered || waiting || healed) console.log(`sweepPending: offered ${offered}, waiting ${waiting}, healed ${healed}`);
  }
);

// ============================================================
// Scheduled Orders — release sweep + dispatcher override (SCHEDULED_ORDERS_PLAN §C/§D)
// ============================================================

// Deps for the release core: alert via the shipped dispatcher-alert surface; a fresh public token per release.
function scheduledReleaseDeps(db) {
  return { db, alert: (kind, detail) => paymentAlert(db, kind, detail), genToken: () => generateTrackingToken(),
    orderControl: (rid) => OC.orderControlFor(db, rid) };   // D4-c4 §3a: the pause hold
}

// sweepScheduledReleases — every 2 min: atomically release DUE scheduled orders (scheduled→releasing→new,
// single-claim; closed-at-release → HOLD + alert) + recover stale releasing claims. Overdue/SLA alerting is
// reconcilePayments' job (daily) to avoid a 2-min re-alert loop. Runs unless explicitly disabled — a held
// order that never releases is captured money with no service, so the sweep must run for the feature to be safe.
exports.sweepScheduledReleases = onSchedule(
  { schedule: 'every 2 minutes', region: 'us-central1', timeoutSeconds: 120, memory: '256MiB' },
  async () => {
    const crypto = require('crypto');
    const db = getDatabase();
    const now = Date.now();
    const enabledSnap = await db.ref('config/scheduled_releases_enabled').once('value');
    if (enabledSnap.val() === false) { console.log('sweepScheduledReleases: disabled'); return; }

    const deps = scheduledReleaseDeps(db);
    let released = 0, blocked = 0, recovered = 0;

    // Due scheduled orders — indexed status query + in-memory release_at filter (R1-#9).
    const schedSnap = await db.ref('orders').orderByChild('status').equalTo('scheduled').once('value');
    for (const [orderId, order] of Object.entries(schedSnap.val() || {})) {
      if (SCHED.releaseDecision(order, now).action !== 'claim') continue;
      try {
        const r = await releaseScheduledCore(deps, { orderId, now, claimId: crypto.randomUUID() });
        if (r.released) released++; else if (r.blocked) blocked++;
      } catch (e) { console.error(`sweepScheduledReleases: release ${orderId} failed`, e.message); }
    }

    // Recover stale releasing claims (an owner that died mid-materialize).
    const relSnap = await db.ref('orders').orderByChild('status').equalTo('releasing').once('value');
    for (const [orderId, order] of Object.entries(relSnap.val() || {})) {
      if (SCHED.releaseDecision(order, now).action !== 'recover_stale') continue;
      try {
        const r = await recoverStaleReleasing(deps, { orderId, now, claimId: crypto.randomUUID() });
        if (r.recovered) recovered++;
      } catch (e) { console.error(`sweepScheduledReleases: recover ${orderId} failed`, e.message); }
    }
    if (released || blocked || recovered) console.log(`sweepScheduledReleases: released ${released}, blocked ${blocked}, recovered ${recovered}`);
  }
);

// releaseScheduledOrder — dispatcher-only, audited MANUAL release (R2-#2). Clears scheduled_blocked and
// forces the release gate to now, then runs the IDENTICAL single-claim materialization (never a raw
// status→new write). If the slot is still closed/invalid it re-blocks (dispatcher then refunds via
// cancelPaidOrder). Used to clear a scheduled_blocked hold once the kitchen can fulfill it.
exports.releaseScheduledOrder = onRequest(
  { region: 'us-central1', cors: true, timeoutSeconds: 60, memory: '256MiB', maxInstances: 5 },
  async (req, res) => {
    if (req.method !== 'POST') { res.set('Allow', 'POST'); return res.status(405).json({ error: 'Method Not Allowed' }); }
    const crypto = require('crypto');
    const auth = await authorizeDispatcherAction(req);
    if (!auth.ok) return res.status(auth.code || 403).json({ error: 'forbidden', detail: auth.msg });
    const orderId = String((req.body || {}).order_id || '').trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(orderId)) return badRequest(res, 'valid order_id required');

    const db = getDatabase();
    const now = Date.now();
    const order = (await db.ref(`orders/${orderId}`).once('value')).val();
    if (!order) return res.status(404).json({ error: 'not_found' });
    if (order.status === 'releasing') return res.status(409).json({ error: 'release_in_progress', detail: 'order is materializing; the sweep recovers it if stalled' });
    if (order.status !== 'scheduled') return res.status(409).json({ error: 'not_releasable', detail: `order is ${order.status}, not scheduled` });
    // D4-c4 §3a: the pause check runs BEFORE the override clears anything — a refused manual release changes nothing
    {
      const ctl = await OC.orderControlFor(db, order.restaurant_id || 'x_pizza');
      if (ctl) {
        console.warn(`releaseScheduledOrder: ${orderId} — ${OCS.REFUSALS[ctl].status} (order control: ${ctl})`);
        return OC.respond(res, ctl);
      }
    }

    // Dispatcher override: clear the block + force the release gate to now, then the SAME claim path runs
    // (which STILL re-validates open hours — a manual release can't dump onto a closed kitchen either).
    const patch = { release_at: Math.min(Number(order.release_at) || now, now) };
    if (order.scheduled_blocked) { patch.scheduled_blocked = null; patch.blocked_reason = null; }
    await db.ref(`orders/${orderId}`).update(patch);

    let result;
    try {
      result = await releaseScheduledCore(scheduledReleaseDeps(db), { orderId, now, claimId: crypto.randomUUID() });
    } catch (e) {
      console.error(`releaseScheduledOrder: ${orderId} failed`, e.message);
      return res.status(500).json({ error: 'release_failed', detail: e.message });
    }
    await db.ref('scheduled_release_audit').push({ order_id: orderId, actor: auth.actor || 'dispatcher', at: ServerValue.TIMESTAMP, result });
    return res.status(result.released ? 200 : 409).json({ ok: !!result.released, order_id: orderId, ...result });
  }
);

// ─────────────────────────────────────────────────────────────────────────────
// User Profiles P0 — WhatsApp-OTP account auth (requestOtp / verifyOtp / deleteAccount)
// These endpoints are their OWN auth (no ORDER_SECRET). CORS = EXACT allowlist (H6). otp-lib is
// required LAZILY so a missing/weak OTP_SALT fails ONLY these endpoints closed (500, H7) — it does
// NOT couple the rest of the functions module (createOrder, payments) to the OTP secret.
// ─────────────────────────────────────────────────────────────────────────────
// P-SELFUPDATE (advisor ruling, origins option A): DERIVED from the bundled site manifest (platform/sites.json → the
// `orders` deployments' exact origins, in manifest order). Still a static array handed to the v2 `cors` option.
// platform-sync.guard.test.js pins it BYTE-IDENTICAL to the pre-manifest literal list for today's merchants.
const { ACCOUNT_ORIGINS } = require('./platform-manifest').PLATFORM;

// Portal 2b-2a — the merchant portal is a DIFFERENT origin from the two customer order sites, so it
// needs its own CORS list. Deliberately NOT added to ACCOUNT_ORIGINS: that constant guards the OTP and
// account endpoints, and widening it would hand the portal's origin access to surfaces it has no
// business calling. Two lists, each as narrow as its own purpose.
//
// localhost is allowed for development. It is not a meaningful weakening: CORS decides which ORIGIN may
// read a response, not who is authorized — every portal endpoint still requires a verified ID token
// whose uid sits in restaurants/{rid}/owners, so a page served from any origin still gets 403 without
// one. What it does allow is a developer running the portal locally against production data, which is
// exactly how this slice is verified.
//
// ⚠️ THE PRODUCTION PORTAL DOMAIN IS NOT HERE YET — it does not exist until the owner creates the
// Netlify site (Task 7). Until it is added, a deployed portal gets a CORS failure on every call, which
// the client reports as "Unavailable" (try again) rather than anything actionable. Adding it is a
// required deploy step, not a nice-to-have.
const { PORTAL_ORIGINS } = require('./portal/origins');   // PORTAL SPEED P1: the literal moved verbatim to portal/origins.js

// ── Portal 1B Task 2 — getPublicMenu: the live catalog, served to the customer forms ───────────
//
// 🔴 THE rid IS IN THE PATH, NOT THE QUERY. Cache isolation between brands is the whole safety
// property here, and `Vary: rid` cannot provide it: Vary keys on REQUEST HEADERS, so a query
// parameter is invisible to it and a shared cache would happily hand one brand's menu to the other
// under a single key. A path segment is part of the URL, which every cache in the chain — browser,
// CDN, any proxy — already keys on without being asked. The query string is never read for the rid;
// a request for /menu/x_pizza?rid=la_musa serves x_pizza.
//
// ITS OWN ORIGIN LIST. This is a PUBLIC, unauthenticated read — the only such endpoint here. Every
// other surface in this file requires a verified token, and ACCOUNT_ORIGINS/PORTAL_ORIGINS guard the
// OTP, account and portal endpoints. Reusing either would hand this endpoint's audience to those
// surfaces for no reason beyond saving a constant.
// P-SELFUPDATE: DERIVED like ACCOUNT_ORIGINS — [the localhost development pattern, ...the order sites' origins].
const { PUBLIC_MENU_ORIGINS } = require('./platform-manifest').PLATFORM;

const { buildPublicMenu, defaultIsActive, publicMenuErrorResponse } = require('./catalog/public-menu');

// The last two path segments must be `menu/<rid>`. Written to accept both the deployed shape
// (/menu/<rid> via a Hosting rewrite) and the direct function URL (/getPublicMenu/menu/<rid>) without
// guessing: whatever precedes `menu` is ignored, and anything AFTER the rid makes the path invalid
// rather than being silently trimmed.
function ridFromPath(path) {
  const segs = String(path || '').split('/').filter(Boolean);
  if (segs.length < 2 || segs[segs.length - 2] !== 'menu') return null;
  try {
    return decodeURIComponent(segs[segs.length - 1]);
  } catch (_) {
    return null;                                  // a malformed %-escape is not a restaurant
  }
}

// An If-None-Match may carry a list, and any of them may be weak. `*` matches anything the server
// holds. Getting this wrong in the lenient direction serves a 304 for a menu the client does not
// have, which is a blank screen; in the strict direction it just costs a re-download.
function matchesEtag(header, etag) {
  if (!header) return false;
  const candidates = String(header).split(',').map((s) => s.trim()).filter(Boolean);
  if (candidates.includes('*')) return true;
  const bare = (v) => v.replace(/^W\//, '');
  return candidates.some((c) => bare(c) === bare(etag));
}

// 🔴 THE ONLY ETag ON ANY RESPONSE IS THE ONE THIS ENDPOINT CHOSE.
//
// res.json() attaches an ETag of its own — a hash of the payload — when the response does not
// already carry one. It does NOT overwrite ours, so the 200 was never at risk; the hazard is the
// responses where we deliberately set none. Every ERROR came back carrying a payload-hash validator,
// which is a cache-validity claim about a failure: paired with no-store it is inert, but a cache that
// honoured the validator and not the directive could revalidate an outage into a 304.
//
// res.end() emits no validator of its own, so the header is ours or absent — never Express's.
// (Scoped to this endpoint on purpose. Retrofitting it into the neighbouring live handlers would
// change their error serialization, which is a separate change and belongs in its own gate.)
const sendJson = (res, status, payload) => {
  res.set('Content-Type', 'application/json; charset=utf-8');
  return res.status(status).end(JSON.stringify(payload));
};

exports.getRestaurantDirectory = onRequest({ region: 'us-central1', cors: PUBLIC_MENU_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10, minInstances: 0 }, require('./directory/directory-endpoint').makeDirectoryEndpoint({ getDatabase, restaurantRegistry }));   // PLAN-directory-endpoint-r0 (advisor GO 11-13): the capp's public directory — active restaurants only, ETag'd when complete, no-store when partial; minInstances 0 (the capp paints from its stored body)
exports.getPublicMenu = onRequest(
  { region: 'us-central1', cors: PUBLIC_MENU_ORIGINS, timeoutSeconds: 20, memory: '512MiB', maxInstances: 20, minInstances: 1 },   // PLAN 2: one warm instance — the live menu must not wait on a cold start
  async (req, res) => {
    // Two headers on EVERY response, including the failures: a cache that varies by origin must be
    // told so even when the answer is an error, and a browser cannot read the validator it is
    // supposed to send back unless the header is exposed to it.
    res.set('Vary', 'Origin');
    res.set('Access-Control-Expose-Headers', 'ETag');

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.set('Cache-Control', 'no-store');
      return sendJson(res, 405, { error: 'method_not_allowed' });
    }

    const rid = ridFromPath(req.path);
    try {
      const menu = await buildPublicMenu(getFirestore(), rid, {
        known: () => restaurantRegistry().known(),
        isActive: defaultIsActive(getDatabase()),
      });

      // The validator FIRST: a 304 must carry the same cache headers as the 200 it stands in for, or
      // the client revalidates on every request and the cache is decorative.
      res.set('ETag', menu.etag);
      res.set('Cache-Control', 'public, max-age=30, s-maxage=120');
      if (matchesEtag(req.get('If-None-Match'), menu.etag)) return res.status(304).end();

      // `rid` is echoed so a client can prove the menu it got is the menu it asked for — the one
      // assertion that catches a cache or routing mix-up from the outside.
      //
      // `seq` is deliberately ABSENT. It moves on every publish, including ones that change nothing a
      // customer sees, and it is not in the etag — so a response carrying it would let a cache serve
      // a stale seq behind a still-valid validator. The representation is exactly what the etag covers.
      return sendJson(res, 200, {
        rid: menu.rid,
        representation_version: menu.representation_version,
        menu: menu.body, server_now: Date.now(),   // D-9 (BUILD-capp-C8-r4 §2): transport time for the capp's «Cierra en N min» — on the ENVELOPE only, outside menu.etag (over menu.body), so never on a 304
      });
    } catch (e) {
      // 🔴 ERRORS ARE NEVER CACHED. A bad rid is permanent and a catalog outage is transient, but
      // caching either is wrong in its own way: a cached 400 outlives a fixed link, and a cached 503
      // keeps a restaurant dark for the length of the TTL after it has recovered.
      res.set('Cache-Control', 'no-store');
      res.removeHeader('ETag');
      const out = publicMenuErrorResponse(e);
      if (out.log) console.error(out.log, JSON.stringify({ rid, detail: String((e && e.message) || e).slice(0, 200) }));
      return sendJson(res, out.status, out.payload);
    }
  },
);

/* signup:begin endpoints */
// Customer signup phase 1 (PLAN-signup-email-social r3, BC1–BC3): Google as a LOGIN METHOD on the phone account, the email +
// per-brand consent, deletion tombstones. Handlers + hooks: signup-endpoints.js; every decision: signup-core.js.
const SE = require('./signup-endpoints');
const SIGNUP_H = SE.makeSignup({ getDatabase, getAuth, checkRateLimit, resolveRid: (raw) => resolveRestaurantId(raw, restaurantRegistry().known()) });
const SIGNUP_OPTS = { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 };
exports.googleStart = onRequest(SIGNUP_OPTS, SIGNUP_H.googleStart);
exports.googleSignIn = onRequest(SIGNUP_OPTS, SIGNUP_H.googleSignIn);
exports.completeProfile = onRequest(SIGNUP_OPTS, SIGNUP_H.completeProfile);
exports.setPromos = onRequest(SIGNUP_OPTS, SIGNUP_H.setPromos);
exports.getSignupConfig = onRequest(SIGNUP_OPTS, SIGNUP_H.getSignupConfig);
/* signup:end endpoints */

exports.requestOtp = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 },
  async (req, res) => {
    let OTP;
    try { OTP = require('./otp-lib'); }
    catch (e) { console.error('requestOtp: OTP_SALT misconfigured — failing closed', e.message); return res.status(500).json({ ok: false }); }
    try {
      if (req.method !== 'POST') return res.status(405).json({ ok: false });
      /* checkout:begin s3a-request */
      if ((req.body || {}).context !== undefined) return SIGNUP_PLATFORM.requestOtp(req, res, OTP);   // S3a: the app's scope (the forms never send `context`)
      /* checkout:end s3a-request */
      const { phone, restaurant_id } = req.body || {};
      const { restaurantId } = resolveRestaurantId(restaurant_id, restaurantRegistry().known());
      const pHash = OTP.phoneHash(phone);
      if (!pHash) return res.status(200).json({ ok: true, cooldown: 30 }); if (!(await require('./phone/login-gate').otpLoginAllowed({ db: getDatabase(), phone, restaurantId, strict: () => require('./phone/flag').phoneWireStrictNow(getDatabase()) }))) return res.status(200).json({ ok: true, cooldown: 30 });   // uniform — no enumeration (INTL S-core step 4: the per-sender login gate refuses uniformly)
      const now = Date.now();
      const db = getDatabase();
      // per-IP soft cap (secondary; req.ip is the Cloud Run-trusted peer, NOT spoofable XFF — H4)
      const ipHash = require('crypto').createHash('sha256').update(String(req.ip || '')).digest('hex');
      const ipTx = await db.ref('otp_ip/' + ipHash).transaction((v) => OTP.ipReserve(v, now));
      if (!ipTx.committed) return res.status(200).json({ ok: true, cooldown: 30 });   // rate-limited → uniform
      // per-phone atomic slot reservation (GLOBAL across brands, H4)
      let code = null;
      const tx = await db.ref('otp/' + pHash).transaction((v) => { const r = OTP.sendReserve(v, now); code = r.code; return r.next; });
      if (!tx.committed || !code) return res.status(200).json({ ok: true, cooldown: 30 });   // too soon / too many → uniform
      // Stash the brand this code was requested for (server-only otp node) so verifyOtp can credit the
      // welcome to the RIGHT brand — spoof-proof, no client-supplied brand at verify. verifyConsume spreads
      // `...v`, so this rid survives the consume transaction. Fail-open: on miss, verifyOtp defaults x_pizza.
      try { await db.ref('otp/' + pHash + '/rid').set(restaurantId); } catch (_) {}
      /* signup:begin request-otp */
      if (req.body.link_ticket != null) await SE.bindOtpTicket(db, { body: req.body, restaurantId, phoneHash: pHash, otpRecord: tx.snapshot.val(), now });   // only with a ticket
      /* signup:end request-otp */
      /* d12b:begin */
      await whatsapp.sendMessage(phone, whatsapp.tplOtp({ code }), restaurantId);   // D12b: the brand from this restaurant's config, never a literal
      /* d12b:end */
      return res.status(200).json({ ok: true, cooldown: 30 });
    } catch (e) {
      console.error('requestOtp', e);
      return res.status(200).json({ ok: true, cooldown: 30 });   // never leak — uniform
    }
  }
);

exports.verifyOtp = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 },
  async (req, res) => {
    let OTP;
    try { OTP = require('./otp-lib'); }
    catch (e) { console.error('verifyOtp: OTP_SALT misconfigured — failing closed', e.message); return res.status(500).json({ ok: false }); }
    try {
      if (req.method !== 'POST') return res.status(405).json({ ok: false });
      /* checkout:begin s3a-verify */
      if ((req.body || {}).context !== undefined) return SIGNUP_PLATFORM.verifyOtp(req, res, OTP);   // S3a: the app's scope (the forms never send `context`)
      /* checkout:end s3a-verify */
      const { phone, code } = req.body || {};
      const pHash = OTP.phoneHash(phone);
      if (!pHash || !/^\d{6}$/.test(String(code || ''))) return res.status(200).json({ ok: false });   // generic
      const now = Date.now();
      const db = getDatabase();
      const otpRef = db.ref('otp/' + pHash);
      // ATOMIC (H3): verify expiry/attempts/code AND consume (mark consumed) in ONE transaction, BEFORE any
      // mint. Parallel verifies can't exceed the 5-attempt cap or mint twice — `consumed` is CAS-guarded.
      let outcome = 'fail';
      const otpTx = await otpRef.transaction((v) => { const r = OTP.verifyConsume(v, now, String(code)); outcome = r.outcome; return r.next; });   // signup: the consumed record names the OTP challenge
      if (outcome !== 'ok') return res.status(200).json({ ok: false });   // wrong/expired/capped → generic, no mint

      // Resolve/create the stable server-issued uid. `u_`-prefixed → DISJOINT from Firebase staff/driver
      // UIDs by construction (staff sign in with email/password; their UIDs are never `u_...`), so a
      // customer:true token can never collide with a staff uid in the uid-match rules.
      const idxRef = db.ref('phone_index/' + pHash);
      /* lifecycle:begin login-claim */
      // security r2 (Codex r2 P2): claim the phone's uid CREATE-IF-ABSENT in ONE transaction before the read below — a concurrent first
      // login on the platform path converges on the winner's uid, and the `if (!uid)` set below never fires on a live entry
      const lcUid = await SE.claimPhoneUid(db, pHash, () => 'u_' + require('crypto').randomBytes(12).toString('hex'));
      /* lifecycle:end login-claim */
      let uid = (await idxRef.get()).val();
      if (!uid) { uid = 'u_' + require('crypto').randomBytes(12).toString('hex'); await idxRef.set(uid); }
      /* lifecycle:begin login-uid */
      // security r2 (Codex P1-a/P1-b): THE lifecycle gate — a profile a sweep claimed, or a tombstoned uid with no profile, is never
      // handed to this login: a FRESH uid, phone_index CAS-repointed; a live profile's last_login bumped (linearized with the sweep's
      // claim on user_profiles/{uid}). FAIL-CLOSED: a failure lands in the catch below (the generic retryable answer), no mint.
      uid = await SE.loginUid(db, { pHash, uid: lcUid, now: Date.now(), newUid: () => 'u_' + require('crypto').randomBytes(12).toString('hex') });
      /* lifecycle:end login-uid */
      const now2 = Date.now();
      const profRef = db.ref('user_profiles/' + uid);
      const prof = (await require('./lib/rtdb-gate').gatedGet(profRef)).val();
      // phone_hash is stored (server-only write) so deleteAccount/sweep can find /phone_index in O(1).
      if (!prof) await profRef.set({ phone: OTP.normalizePhone(phone), phone_hash: pHash, created_at: now2, last_login: now2 });
      else await profRef.child('last_login').set(now2);
      const rid = resolveRestaurantId((await otpRef.child('rid').get()).val(), restaurantRegistry().known()).restaurantId;   // brand the code was requested for
      await otpRef.remove();   // one-time use — the code cannot be replayed
      const token = await getAuth().createCustomToken(uid, { customer: true });   // mint ONLY after verified+consumed
      // Rewards Phase A — welcome bonus, once per phone_hash per brand (reward_welcome tombstone → un-farmable,
      // survives account deletion). Fail-open: NEVER block login/token issuance on a rewards error.
      try { await creditWelcome(db, { uid, phoneHash: pHash, restaurantId: rid, now: now2 }); }
      catch (e) { console.warn('verifyOtp: welcome credit fail-open —', e && e.message); }
      /* signup:begin verify-otp */
      await SE.refreshActivity(db, uid, now2);   // BC3: user_private/{uid}/last_active — aborts on a tombstone; bounded, fail-open
      if (req.body.link_ticket != null) {   // only with a ticket: redeem + link (the phone login succeeds whatever the link outcome)
        const link = await SE.redeemOtpTicket(db, { body: req.body, uid, phoneHash: pHash, rid, consumedOtp: otpTx.snapshot.val(), now: now2 });
        return res.status(200).json({ ok: true, token, is_new: !prof, name: (prof && prof.name) || null, link });
      }
      /* signup:end verify-otp */
      return res.status(200).json({ ok: true, token, is_new: !prof, name: (prof && prof.name) || null });
    } catch (e) {
      console.error('verifyOtp', e);
      return res.status(200).json({ ok: false });
    }
  }
);

// ============================================================
// quoteRedemption (Rewards B2) — READ-ONLY redemption preview for the checkout review (mockup screen 5)
// ============================================================
// The live order handlers compute the discount internally but never return it, so the UI needs a server-
// authoritative preview WITHOUT ever client-computing a discount. This runs the SAME redemption flow as intake
// (uid-first gate/allowlist → server-priced cart → compute/La-Musa-86/price) + a read-only available check —
// NO reserve, NO order, NO DB write. Guarantee (narrowed): the quoted discount === the discount submit applies
// GIVEN submit reaches redemption (submit-only cart/placeability gates are not run here — the UI routes their
// item_unavailable/closed to the existing cart error paths, never the redemption fallback).
// quoteOrder (1d Stage 2a) — a READ-ONLY server price for a NON-redemption cart, so the customer sees
// the number they will actually be charged BEFORE paying.
//
// Today the cash checkout displays a CLIENT-computed total (the sum of the bundle's prices). That is
// invisible while catalog == code == bundle, but once 2c makes the catalog authoritative, a portal edit
// can diverge from the still-deployed form bundle — and on a price INCREASE the customer would see the
// old, lower number and be charged the new, higher one. This endpoint closes that gap by pricing
// through resolvePricingTables + computeServerTotal: the SAME functions the order path uses, so the
// quote is what the order will charge by construction, not by coincidence.
//
// NOT AUTHORITATIVE. It writes nothing and reserves nothing; createOrder/chargeOnlineOrder still
// re-price at order time, and that remains the binding total. A spoofed or stale quote can only affect
// what is DISPLAYED. Correspondingly it fails SOFT: a bad cart returns ok:false with HTTP 200 so the
// client can silently fall back to its own total rather than blocking checkout.
const AUDIENCE_KEY_V1 = defineSecret('AUDIENCE_KEY_V1');   // offer-audience (PLAN r4.1 §2, owner 5013): the brand-scoped identity-code HMAC key — owner hidden-prompt secret
const audienceKey = () => { try { return AUDIENCE_KEY_V1.value() || ''; } catch (_) { return ''; } };   // unset ⇒ '' ⇒ no codes ⇒ kind none (fail closed)
exports.quoteOrder = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '512MiB', maxInstances: 10, secrets: [AUDIENCE_KEY_V1, QUOTE_TOKEN_KEY_V1] },
  async (req, res) => {
    try {
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'method_not_allowed' });
      // P-SELFUPDATE §5 — log line + floor: a below-floor quote is refused 426 before the limiter or any pricing.
      const clientHdr = CF.readClientHeaders(req);
      CF.logClientVersion('quoteOrder', clientHdr); { const rc = require('./catalog/client-retired').retiredClientRefusal(clientHdr); if (rc) return res.status(rc.status).json(rc.body); }   // S2b §6: the admission gate (ON only)
      const ordersFloor = (await clientFloorReader().floorFor('orders')).floor;
      if (CF.isBelowFloor(clientHdr, 'orders', ordersFloor)) return CF.updateRequired(res, 'orders', ordersFloor);
      const body = req.body || {};
      const { restaurantId, error: ridError } = resolveRestaurantId(body.restaurant_id, restaurantRegistry().known());
      if (ridError) return res.status(400).json({ ok: false, error: 'bad_request', detail: ridError }); const entryMode = require('./entry-mode').applyEntryMode(body, { rid: restaurantId, clientHdr }); if (entryMode.refuse) return res.status(400).json({ ok: false, error: entryMode.refuse });   // entry-mode r1: «app order» from VERIFIED facts (the manifest), resolved ONCE here (quoteOrder), before the tip check and the guest gates

      // Public + unauthenticated (a non-redemption cart's price is not user-specific), so it is
      // rate-limited like the other public endpoints.
      const db = getDatabase();
      const clientIp = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || 'unknown'; /* s4hours:begin */ if (body.schedule_only === true && await require('./schedule/schedule-only').handle({ res, body, db, restaurantId, clientIp, checkRateLimit })) return; /* s4hours:end */
      const dpP = DW.loadPricing(db, restaurantId); const { allowed, retryAfterSec } = await checkRateLimit(db, 'quote_ip', clientIp, RATE_LIMIT_BUCKETS.quote_ip);   // S3a: envío config read in parallel
      if (!allowed) {
        res.set('Retry-After', String(retryAfterSec));
        return res.status(429).json({ ok: false, error: 'rate_limited' });
      }

      // The SAME resolver the order path uses — this is what makes displayed == charged.
      const tables = await resolvePricingTables(restaurantId);
      // 2c: a quote is display-only, so it fails SOFT — the client keeps its own total and checkout is
      // never blocked by a pricing outage. (The ORDER still fail-closes; only the preview degrades.)
      if (!tables) return res.status(200).json({ ok: false, error: 'pricing_unavailable' }); { const rl = RL.resolveLines(restaurantId, body, tables); if (!rl.ok) return res.status(200).json({ ok: false, error: rl.code }); } { const pk = await require('./catalog/pickup-backstop').pickupRefusal({ restaurantId, versionId: menuOrderVersionOf(tables), keyMode: keyModeOfTables(tables), kind: 'quote', body, gates: gateReader() }); if (pk) { if (pk.status === 503) res.set('Retry-After', '2'); return res.status(pk.status).json(pk.body); } }   // S1b: fail-soft, as every quote refusal (S2-8, Codex r1 P2-4: the backstop's own 409 / retryable 503, as the contract states)
      // 1D add-product B: a bare launcher quotes as choice_required (render capability on only — no read otherwise)
      if (groupCapabilities().render) {
        const qr = GI.quoteRefusal(await GI.groupIssues({ caps: groupCapabilities(), gates: await gateReader().intakeGatesFor(restaurantId), items: body.items, restaurantId, keyMode: keyModeOfTables(tables) }));
        if (qr) return res.status(200).json({ ok: false, ...qr });
      }
      /* extras:begin quote */
      {   // per-product extras: refused BEFORE a quote (and its signed token) is issued — the order would refuse it anyway
        const xr = await extrasCheckFor(restaurantId, tables, body.items, body);
        EI.logShadow('quoteOrder', restaurantId, xr, EI.ordersClientGen(clientHdr));
        if (EI.refuses(xr)) return EI.sendRefusal(res, xr, { ok: false });   // 409 / 503 like the other intakes
      }
      /* extras:end quote */
      const { total, error } = computeServerTotal(body.items, restaurantId, tables);
      // fail-SOFT: an unknown item or a corrupt price is a 200 + ok:false, so the client keeps its own
      // total on screen instead of a broken checkout. The order path will reject it for real if it is
      // genuinely bad.
      if (error) return res.status(200).json({ ok: false, error: 'bad_cart' });

      const bd = orderBreakdownCents(total, restaurantId);   // the SAME breakdown the order charges
      /* 1C Task 3 — issue a SIGNED quote alongside the displayed price. The displayed fields are
         unchanged (byte-identical response for every existing client); the token and net_total_cents
         are additive. Issued through the shared issuer so this endpoint and the redemption quote
         cannot develop divergent issuance math — the thing 1C exists to prevent, one layer up. */
      const dq = await DW.quoteDeliveryFor(req, db, restaurantId, body, { getIdentity: getRestaurantIdentity, getAuth, attributionUid, pricingP: dpP }); if (dq.refuse) return res.status(dq.httpStatus || 200).json(dq.refuse); const OFW = require('./marketing/offer-wire'); const dqo = await OFW.withOffer({ db, rid: restaurantId, items: body.items, tables, baseTotalL: total, dq, reward: null, app: DW.isApp(body), nowMs: Date.now(), audience: { member: require('./marketing/audience-place').memberOf(req, db, { knownUid: dq.uid, getAuth, attributionUid }), key: audienceKey } }); const issued = issueQuote({ key: quoteKey(), items: body.items, reward: null, rid: restaurantId, tables, deliveryContext: dqo.ctx, offer: OFW.offerOf(dqo),
        customerId: dqo.aud ? dqo.aud_uid : dq.uid, nowMs: Date.now(), ...(dqo.aud ? { aud: dqo.aud } : {}) });   // offer-audience: an audience-exposed quote signs aud + its verified member
      return res.status(200).json({
        ok: true, total_cents: bd.total_cents, subtotal_cents: bd.subtotal_cents, tax_cents: bd.tax_cents,
        ...(issued.ok ? { net_total_cents: issued.net_total_cents } : {}),
        ...(issued.ok && issued.quote_token ? { quote_token: issued.quote_token } : {}), ...DW.quoteFields(dqo.ctx), ...(issued.ok && OFW.offerOf(dqo) ? { offer: require('./marketing/offer-price').quoteOfferOf(OFW.offerOf(dqo)) } : {}), ...(issued.ok && !OFW.offerOf(dqo) && dqo.offer_next ? { offer_next: dqo.offer_next } : {}),   // marketing: total_cents stays the GROSS food (the capp's subtotal compare, promo §10); the discount is its own block; net_total_cents is discounted (Q9: no offer id to the customer)
      });
    } catch (e) {
      console.error('quoteOrder', e && e.message);
      return res.status(200).json({ ok: false, error: 'error' });   // fail-soft: never block checkout
    }
  },
);

exports.quoteRedemption = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10, secrets: [QUOTE_TOKEN_KEY_V1] },
  async (req, res) => {
    try {
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'method_not_allowed' });
      // P-SELFUPDATE §5 — log line + floor: a below-floor quote is refused 426 before any read or pricing.
      const clientHdr = CF.readClientHeaders(req);
      CF.logClientVersion('quoteRedemption', clientHdr); { const rc = require('./catalog/client-retired').retiredClientRefusal(clientHdr); if (rc) return res.status(rc.status).json(rc.body); }   // S2b §6: the admission gate (ON only)
      const ordersFloor = (await clientFloorReader().floorFor('orders')).floor;
      if (CF.isBelowFloor(clientHdr, 'orders', ordersFloor)) return CF.updateRequired(res, 'orders', ordersFloor);
      const body = req.body || {};
      const { restaurantId, error: ridError } = resolveRestaurantId(body.restaurant_id, restaurantRegistry().known());
      if (ridError) return res.status(400).json({ ok: false, error: 'bad_request', detail: ridError }); const entryMode = require('./entry-mode').applyEntryMode(body, { rid: restaurantId, clientHdr }); if (entryMode.refuse) return res.status(400).json({ ok: false, error: entryMode.refuse });   // entry-mode r1: «app order» from VERIFIED facts (the manifest), resolved ONCE here (quoteRedemption), before the tip check and the guest gates
      const db = getDatabase(); const dpP = DW.loadPricing(db, restaurantId);   // S3a: envío config read in parallel with the auth reads
      // Verified non-guest uid — SAME as intake (customer:true + tombstone check); a client-supplied uid is never used.
      let customerUid = null;
      const idTok = req.get('x-firebase-id-token');
      if (idTok) {
        try {
          const dec = await getAuth().verifyIdToken(idTok);
          if (dec && dec.customer === true && dec.uid) {
            const tomb = await require('./member-auth').readTomb(db, dec.uid);   // 5f 12-21: GATED (cappMemberUid's gated listener on this path runs in this function — SDK #10653); 12-22: an unknown read throws TOMB_UNKNOWN
            customerUid = await require('./member-auth').cappMemberUid(db, entryMode.mode, attributionUid(dec, tomb.exists()));   // S-3: app orders only (the RESOLVED mode)
          }
        } catch (e) { if (require('./member-auth').isTombUnknown(e)) return require('./member-auth').answerTombUnknown(res, 'quoteRedemption', { ok: false }); customerUid = null; }   // malformed/expired/foreign → guest; 5f 12-22: an UNKNOWN tombstone read is never a guest (Codex #1045 P2)
      }
      // 1b-1b: quoteRedemption is NEW to the resolver — the quote must price on the same source as the
      // order it previews, or a customer sees one number and is charged from another.
      const dq = await DW.quoteDeliveryFor(req, db, restaurantId, body, { getIdentity: getRestaurantIdentity, knownUid: customerUid, pricingP: dpP }); if (dq.refuse) return res.status(dq.httpStatus || 200).json(dq.refuse);  const quoteTables = await resolvePricingTables(restaurantId);
      // 2c: fail SOFT, and this one MUST be guarded rather than left to throw — quoteRedemptionCore
      // calls requireTables, which throws on a null and would surface as a 500 instead of a clean
      // ok:false the client can degrade from.
      if (!quoteTables) return res.status(200).json({ ok: false, error: 'pricing_unavailable' }); { const rl = RL.resolveLines(restaurantId, body, quoteTables); if (!rl.ok) { const rf = RL.resolutionRefusal(rl); return res.status(rf.status).json({ ok: false, ...rf.body }); } } { const pk = await require('./catalog/pickup-backstop').pickupRefusal({ restaurantId, versionId: menuOrderVersionOf(quoteTables), keyMode: keyModeOfTables(quoteTables), kind: 'quote', body, gates: gateReader() }); if (pk) return res.status(pk.status).json(pk.body); }   // S1b: its own envelope ({ ok:false, … }) (S2-8: an explicit delivery quote with a pickup-only item)
      // 2a: the quote must preview on the SAME allowlist the order enforces, or a customer is shown a
      // redemption the order then refuses (or vice versa).
      const quoteEligible = await gateReader().redeemEligibleFor(restaurantId);
      // 1D add-product B: a bare launcher (line or reward) quotes as choice_required (render capability on only)
      if (groupCapabilities().render) {
        const qr = GI.quoteRefusal(await GI.groupIssues({ caps: groupCapabilities(), gates: await gateReader().intakeGatesFor(restaurantId), items: body.items, restaurantId, keyMode: keyModeOfTables(quoteTables), rewardKeys: GI.rewardKeysOf(body.redeem), rewardNamespace: GI.rewardNamespaceIn(restaurantId, quoteTables) }));
        if (qr) return res.status(409).json({ ok: false, ...qr });
      }
      /* extras:begin quote-redemption */
      {   // per-product extras: the paid lines' extras (reward items are reward lines, never judged by a product's list)
        const xr = await extrasCheckFor(restaurantId, quoteTables, body.items, body);
        EI.logShadow('quoteRedemption', restaurantId, xr, EI.ordersClientGen(clientHdr));
        if (EI.refuses(xr)) return EI.sendRefusal(res, xr, { ok: false });
      }
      /* extras:end quote-redemption */
      const q = await quoteRedemptionCore(db, { redeem: body.redeem, items: body.items, restaurantId, customerUid, tables: quoteTables, eligible: quoteEligible, deliveryContext: dq.ctx, quoteKey: quoteKey() });
      if (!q.ok) return res.status(q.status).json({ ok: false, ...q.body });   // same typed errors as intake (+ bad_cart)
      return res.status(200).json(q);   // { ok:true, discount_cents, total_cents, subtotal_cents, tax_cents, free_item:{name} }
    } catch (e) {
      console.error('quoteRedemption', e && e.message);
      return res.status(500).json({ ok: false, error: 'error' });
    }
  }
);

// deleteAccount (H10) — server-side account deletion. The client CANNOT null its profile directly (the
// user_profiles .write rule requires newData.exists()); deletion goes through here, authenticated by the
// caller's own Firebase ID token. Clears the caller's profile + order history + phone_index atomically.
const ACCOUNT = require('./account-lib');

exports.deleteAccount = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 },
  require('./account-delete').makeDeleteAccountHandler({ getAuth, getDatabase }),   // S-3 (PLAN-capp-C1 r3 §4.4 / §4.8): POST refuses mid-order; GET = status
);

// Inactivity-aging sweep (H9) — a scheduled server-side prune of accounts dormant > ~6 months, so a
// recycled phone number resolves to a FRESH account rather than inheriting the prior holder's (a risk
// REDUCER, not a proof of ownership). Reads all profiles (P0 scale is small) and applies one atomic delete.
exports.pruneInactiveAccounts = onSchedule(
  { schedule: 'every 24 hours', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 120, memory: '256MiB' },
  async () => {
    const db = getDatabase(); await require('./delivery-pin-config-audit').projectPending(db);   // the PIN setting's audit records a failed projection left pending (never throws)
    const snap = await db.ref('user_profiles').get();
    /* signup:begin prune-residual */
    if (!snap.exists()) {   // codex build r1 P2-10: the residual cleanup runs even when no profiles remain
      const resid = await SE.pruneResidual(db);
      console.log(`pruneInactiveAccounts: no profiles (residual: ${resid.deadLinks} dead link(s), ${resid.expired} expired row(s))`);
      return;
    }
    /* signup:end prune-residual */
    const cutoff = Date.now() - ACCOUNT.INACTIVE_MS;
    /* signup:begin prune */
    // each account: its BC2 tombstone first — it aborts when a login refreshed last_active since the read above — then removal
    // S-3 (r3 §4.6): every requested account completes once nothing blocks; an inactive account with an order in progress is skipped
    const sw = await require('./account-delete').sweepAccounts(db, snap.val(), cutoff, Date.now());
    const count = sw.removed;
    if (sw.requestedDone || sw.skipped) console.log(`pruneInactiveAccounts: ${sw.requestedDone} requested deletion(s) completed, ${sw.skipped} skipped (order in progress)`);
    const resid = await SE.pruneResidual(db);   // links that raced a deletion (inert at login) + expired challenges / tickets
    if (resid.deadLinks || resid.expired) console.log(`pruneInactiveAccounts: residual ${resid.deadLinks} dead link(s), ${resid.expired} expired row(s)`);
    /* signup:end prune */
    console.log(`pruneInactiveAccounts: removed ${count} inactive profile(s) (cutoff ${new Date(cutoff).toISOString()})`);
  }
);

// ── Test-only exports (NOT Cloud Function triggers — the Firebase deployer only deploys CloudFunction
// instances, so these plain values are ignored at deploy). Let the RTDB emulator suites exercise the
// per-token claimPrefill throttle (checkRateLimit + the claim_token bucket) directly.
module.exports.checkRateLimit = checkRateLimit;
module.exports.RATE_LIMIT_BUCKETS = RATE_LIMIT_BUCKETS; exports.rateOrder = require('./ratings/rate-order').rateOrder;   // S5 ratings writer (ratings/; tools/s5r-inverse.js)
// paid-after-close refund-notify composition test drives the REAL sender directly (finalize-path call) alongside
// app.refundReconciler.run() (the sweep) against the RTDB emulator + a mocked provider.
module.exports.sendPaidAfterCloseRefund = sendPaidAfterCloseRefund;   /* membership:begin team — PLAN-portal-membership (codex build r1 P1-1): the team endpoints, DARK behind platform_config/membership_writes_enabled */ const MEMBERSHIP_TEAM = require('./access/team-http'); exports.memberInvite = MEMBERSHIP_TEAM.memberInvite; exports.memberAcceptInvite = MEMBERSHIP_TEAM.memberAcceptInvite; exports.memberCancelInvite = MEMBERSHIP_TEAM.memberCancelInvite; exports.memberReissueInvite = MEMBERSHIP_TEAM.memberReissueInvite; exports.memberRevoke = MEMBERSHIP_TEAM.memberRevoke; exports.memberSetMenuPermission = MEMBERSHIP_TEAM.memberSetMenuPermission; exports.memberList = MEMBERSHIP_TEAM.memberList; exports.memberUpdate = MEMBERSHIP_TEAM.memberUpdate; exports.catalogRequestPublish = MEMBERSHIP_TEAM.catalogRequestPublish; exports.memberPasswordSet = MEMBERSHIP_TEAM.memberPasswordSet; exports.memberInvitePreview = MEMBERSHIP_TEAM.memberInvitePreview;   /* membership:end team */

// PORTAL SPEED P1: the Portal 2b-1 block (editCatalog, publishEdited) moved verbatim to portal/functions.js.
const portalFunctions = require('./portal/functions');
exports.editCatalog = portalFunctions.editCatalog;
exports.publishEdited = portalFunctions.publishEdited;
exports.resetDraftToLive = require('./portal/reset-draft').resetDraftToLive; exports.getMyBranches = require('./portal/ops-functions').getMyBranches; exports.updateBranch = require('./portal/ops-functions').updateBranch; exports.setBranchPause = require('./portal/ops-functions').setBranchPause; exports.getBranchAvailability = require('./portal/ops-functions').getBranchAvailability; exports.setBranchAvailability = require('./portal/ops-functions').setBranchAvailability; exports.getBranchDevices = require('./portal/ops-functions').getBranchDevices; exports.revokeBranchDevice = require('./portal/ops-functions').revokeBranchDevice; exports.createBranchDraft = require('./portal/ops-functions').createBranchDraft; exports.updateBranchProfile = require('./portal/ops-functions').updateBranchProfile; exports.setBranchActive = require('./portal/ops-functions').setBranchActive; exports.deleteBranchDraft = require('./portal/ops-functions').deleteBranchDraft; exports.photoUploadStart = require('./photos/functions').photoUploadStart; exports.photoProcess = require('./photos/functions').photoProcess; exports.photoSweep = require('./photos/functions').photoSweep; exports.getDeliveryPricing = require('./delivery/pricing-admin-functions').getDeliveryPricing; exports.setDeliveryPricing = require('./delivery/pricing-admin-functions').setDeliveryPricing; exports.getMerchantLevel = require('./merit/functions').getMerchantLevel; exports.getMeritConfig = require('./merit/functions').getMeritConfig; exports.setMeritConfig = require('./merit/functions').setMeritConfig; exports.meritNightly = require('./merit/functions').meritNightly; exports.payoutAnuncioPost = require('./ledger/anuncio-function').payoutAnuncioPost;   // PLAN-merit-server-r0: «Tu nivel» (+ the Sherpa-admin config, the nightly) · PORTAL-UI 1a + slice 2: + the branch-ops endpoints (portal/ops-functions.js, full load) · 1D add-product A §0.1: "Volver al menú publicado" (full load; not an isolated portal fn)

// PORTAL SPEED P1: the Portal 2b-2a block (getMyRestaurants, getEditableCatalog) moved verbatim to portal/functions.js.
exports.getMyRestaurants = portalFunctions.getMyRestaurants;
exports.getEditableCatalog = portalFunctions.getEditableCatalog;

// ─────────────────────────────────────────────────────────────────────────────
// P-SELFUPDATE §4 — the VERSION HEARTBEAT. Public (every deployment's pages call it, so `cors: true`; the request is
// untrusted telemetry under a strict schema). Never an authority: nothing reads these records to gate anything.
// Bounded: few instances, a dedicated per-IP limiter (client_version_limits — never the order buckets), and a report
// is DROPPED when that limiter cannot answer. Core + tests: client-version.js / client-version.emulator.test.js.
// ─────────────────────────────────────────────────────────────────────────────
exports.reportClientVersion = onRequest(
  { region: 'us-central1', cors: true, timeoutSeconds: 10, memory: '256MiB', maxInstances: 5, concurrency: 40 },
  async (req, res) => {
    const { handleReport } = require('./client-version');
    try {
      return await handleReport(req, res, { db: getDatabase(), ServerValue, platform: require('./platform-manifest').PLATFORM, registry: restaurantRegistry() });
    } catch (e) {
      console.error('reportClientVersion', e && e.message);
      return res.status(503).json({ error: 'telemetry_unavailable', dropped: true });
    }
  },
);

// The heartbeat sweep: stale instance records (24 h silent) and expired limiter windows are CONDITIONALLY deleted in
// bounded, indexed batches; hourly counters past the 30-day retention are removed by key.
exports.sweepClientVersions = onSchedule(
  { schedule: 'every 60 minutes', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 300, memory: '256MiB' },
  async () => {
    const { sweepClientVersions } = require('./client-version');
    const out = await sweepClientVersions({ db: getDatabase(), platform: require('./platform-manifest').PLATFORM });
    if (out.instances || out.limits || out.stats) console.log(`sweepClientVersions: ${JSON.stringify(out)}`);
  },
);

// ── Merchant STATS S1 — sales history for the portal (PLAN-stats rev 4) ────────────────────────────
// EXPORT WIRING ONLY. Every decision lives in stats/ (tested); stats-guard.test.js proves those modules
// never write /orders, never import a payment/materialize module and register no trigger, and that
// THIS block is the only index.js surface they touch. Read-only over RTDB /orders.
// 🔴 timeoutSeconds (540) MUST stay below stats-store.js LEASE_MS (600 s), so a run that is still
// alive can never have its lease reclaimed underneath it.
// 🔴 STATS_HMAC_SECRET (≥ 32 chars) must be in the functions .env; without it both functions FAIL
// CLOSED (the job aborts, the API answers 503) — customers are never hashed with no key.
const { runStatsRollup } = require('./stats/stats-job');
const { statsKeyer } = require('./stats/keyer');   // PORTAL SPEED P1: the lazy keyer + live cache moved verbatim to stats/keyer.js (ONE instance, shared with getSalesStats)

exports.rollupDailyStats = onSchedule(
  { schedule: '10 3 * * *', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 540, memory: '1GiB', maxInstances: 1 },
  async () => {
    const report = await runStatsRollup({
      rtdb: getDatabase(),
      fsdb: getFirestore(),
      listRestaurants: makeFirestoreRegistryReader(getFirestore()),
      keyer: statsKeyer(),   // throws stats_secret_unavailable → the run fails loudly, writes nothing
    }, { nowMs: Date.now(), mode: 'nightly', commit: true });
    console.log('stats_rollup_done', JSON.stringify({ read: report.read, restaurants: Object.keys(report.restaurants).length }));
  },
);

// PORTAL SPEED P1: getSalesStats moved verbatim to portal/functions.js.
exports.getSalesStats = portalFunctions.getSalesStats;

/* s5:begin prep-stats */
// S5 §5 — the daily measured-prep summary behind the order forms' arrival window (prep-stats.js): one bounded, paged
// order_timelines query + two leaf reads per candidate → ONE multipath update of restaurants/{rid}/public/prep_stats.
const { runPrepStats } = require('./prep-stats');
exports.prepStatsDaily = onSchedule(
  { schedule: 'every day 04:00', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 300, memory: '256MiB' },
  async () => { await runPrepStats({ db: getDatabase(), nowMs: Date.now(), log: console }); },
);
/* s5:end prep-stats */

/* h1:begin */
// H1a (PLAN-H1a r2) — the SUNMI merchant handheld: device-scoped, atomic, idempotent order actions; busy / pause / agotado;
// device pairing + revocation; reject → the existing cancel core (A-R1). DARK until A1 sets the gates (merchant/merchant-gate.js).
require('./merchant/merchant-core-binding').bindCancelCore((args) => cancelOrderCore(cancelDeps(getDatabase()), args));
require('./merchant/merchant-core-binding').bindRejectSecrets([require('./payments/sdk/secrets').SDK_PP_CONFIG]);   // D4 row 16: the reject reaches the SDK void through that core
const merchantFunctions = require('./merchant/merchant-wiring');
const merchantHooks = require('./merchant/merchant-hooks');
exports.merchantAccept = merchantFunctions.merchantAccept;
exports.merchantMoreTime = merchantFunctions.merchantMoreTime;
exports.merchantReady = merchantFunctions.merchantReady;
exports.merchantHanded = merchantFunctions.merchantHanded;
exports.merchantReject = merchantFunctions.merchantReject;
exports.merchantOrderState = merchantFunctions.merchantOrderState;
exports.merchantSetBusy = merchantFunctions.merchantSetBusy;
exports.merchantSetPause = merchantFunctions.merchantSetPause;
exports.merchantSetAvailability = merchantFunctions.merchantSetAvailability;
exports.merchantPairDevice = merchantFunctions.merchantPairDevice;
exports.merchantRevokeDevice = merchantFunctions.merchantRevokeDevice;
exports.merchantHeartbeat = merchantFunctions.merchantHeartbeat;
exports.merchantMyLocations = merchantFunctions.merchantMyLocations;
/* h1:end */

/* h1c:begin */
// H1c-server (PLAN-H1c, APPROVED) — the handheld push: device push registration (epoch-fenced), the reconcile read, and two narrow
// order triggers that send data messages to a handheld location's devices. DARK until A1 sets the H1a gates.
const merchantPushFunctions = require('./merchant/merchant-push-wiring');
exports.merchantRegisterPush = merchantPushFunctions.merchantRegisterPush;
exports.merchantUnregisterPush = merchantPushFunctions.merchantUnregisterPush;
exports.merchantPendingOrders = merchantPushFunctions.merchantPendingOrders;
exports.merchantPushOnStatus = merchantPushFunctions.merchantPushOnStatus;
exports.merchantPushOnAnswered = merchantPushFunctions.merchantPushOnAnswered;
/* h1c:end */

/* drvf:begin */
// DRIVER F (PLAN-driver-server-F-problema r2, Codex r3 APPROVE) — «Problema con este pedido»: a driver's create-only report at
// driver_problems/{oid}/{pid} → ONE keyed dispatcher alert (driver-problem-alert.js). retry:true, and the core's write errors are
// NOT caught here, so a transient failure re-runs the trigger. No order / task state is touched.
const { alertOnDriverProblem: driverProblemAlertCore } = require('./driver-problem-alert');
exports.alertOnDriverProblem = onValueCreated(
  { ref: '/driver_problems/{oid}/{pid}', region: 'us-central1', retry: true },
  async (event) => {
    await driverProblemAlertCore(getDatabase(), { oid: event.params.oid, pid: event.params.pid, rec: event.data.val(), now: Date.now() }, { resolveDriverName });
  }
);
/* drvf:end */

/* drvc:begin */
// DRIVER C (PLAN-driver-server-C-llegue r3, Codex r4 APPROVE) — «Llegué · avisar a {Nombre}»: the driver's create of
// tasks/{oid}_delivery/arrived → at most ONE customer notice (arrived-notify.js): claim in arrived_notices/{oid}, a full recheck,
// the tracker mirror bound to the TAPPING driver, the approved WhatsApp, a winner-only final outcome. retry:false — never a resend.
// Its 6 keys come from Secret Manager (owner ruling 2026-10-26), bound to THIS function only. A bound secret is injected into the
// container's env at start ("you'll be able to access it like any other environment variable"), so the process.env reads here
// and whatsapp.js's load-time reads are unchanged. Deploy carries no dotenv (tools/deploy-dotenv-guard.js): no plain/secret overlap.
const { notifyArrived } = require('./arrived-notify');
const { defineSecret: drvcSecret } = require('firebase-functions/params');
const ARRIVED_SECRETS = ['MAKE_SECRET', 'ULTRAMSG_INSTANCE_ID', 'ULTRAMSG_TOKEN', 'ULTRAMSG_INSTANCE_ID_LA_MUSA', 'ULTRAMSG_TOKEN_LA_MUSA', 'TRACKING_BASE_LA_MUSA'].map((k) => drvcSecret(k));
exports.notifyArrivedOnTap = onValueCreated(
  { ref: '/tasks/{taskId}/arrived', region: 'us-central1', retry: false, secrets: ARRIVED_SECRETS },
  async (event) => {
    await notifyArrived(getDatabase(), { taskId: event.params.taskId, arrived: event.data.val(), now: Date.now() }, {
      wa: { sendMessage: whatsapp.sendMessage, isSendConfirmed: whatsapp.isSendConfirmed, instanceFor: whatsapp.instanceFor,
        isEnabledForRestaurant: whatsapp.isEnabledForRestaurant, tplArrived: whatsapp.tplArrived, isRoutingValid: require('./restaurant-config').isRoutingValid },
      resolveDriverName, tagOf, secret: process.env.MAKE_SECRET,
    });
  }
);
/* drvc:end */

/* wahealth:begin */
// WhatsApp gateway health (OWNER-approved 2026-10-22) — every 30 min, ONE severity=ERROR line per UNLINKED UltraMsg instance
// (the owner's error alert emails it). Logic in whatsapp/instance-health.js; the restaurant ids come from the registry (data).
exports.whatsappInstanceHealth = require('./whatsapp/instance-health').makeHealthFunction({ registry: restaurantRegistry, getDb: getDatabase });
/* wahealth:end */

/* formsignal:begin */
// ── PLAN 3 — formSignal: the server-visible COUNT of order-form cart blocks (docs/superpowers/plans/2026-10-26-form-signal-counter.md)
// Public: every order site beacons it (navigator.sendBeacon, text/plain — a CORS-simple POST). Untrusted observations
// under a strict schema, never authority. A dedicated fail-CLOSED limiter (form_signal_limits), one atomic update under
// form_signals/{HN day}/{rid}/{event}. Core + tests: form-signal.js / form-signal.test.js / form-signal.emulator.test.js.
// The audience is the order sites' exact origins, derived from the manifest (the ACCOUNT_ORIGINS list — no localhost).
const FORM_SIGNAL_ORIGINS = require('./platform-manifest').PLATFORM.ACCOUNT_ORIGINS;
exports.formSignal = onRequest(
  { region: 'us-central1', cors: FORM_SIGNAL_ORIGINS, timeoutSeconds: 10, memory: '256MiB', maxInstances: 5, concurrency: 40 },
  async (req, res) => {
    try {
      return await require('./form-signal').handleSignal(req, res, { db: getDatabase(), ServerValue, registry: restaurantRegistry() });
    } catch (e) {
      console.error('formSignal', e && e.message);
      return res.status(204).end();
    }
  },
);
// The sweep: day keys past the 90-day retention, and expired limiter windows, in bounded batches.
exports.sweepFormSignals = onSchedule(
  { schedule: '20 3 * * *', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 300, memory: '256MiB' },
  async () => {
    const out = await require('./form-signal').sweepFormSignals({ db: getDatabase() });
    if (out.days || out.limits) console.log(`sweepFormSignals: ${JSON.stringify(out)}`);
  },
);
/* formsignal:end */

/* formbake:begin */
// PLAN 4 (bake from published) r3 §4 / §5 — a publish rebuilds its brand's form (best-effort, on the mirror write) and a
// reconciler proves the DEPLOYED form carries the PUBLISHED menu. All logic is catalog/form-rebake.js; this block only wires
// it. No platform retry, bounded instances and deadlines, off the publish and money paths. Dormant until FORM_BUILD_HOOKS is set.
const FORM_REBAKE = require('./catalog/form-rebake');
const formRebakeDeps = () => ({
  db: getDatabase(),
  env: process.env,
  now: () => Date.now(),
  alarm: (kind, detail) => paymentAlert(getDatabase(), kind, detail),
  registry: restaurantRegistry(),
  sites: require('./platform-manifest').PLATFORM.sites,
  // the published menu WITHOUT the identity overlay: what a bake writes, so nothing needs stripping and the comparator ignores no key
  // the overlay-free published menu + the ACTIVATION GENERATION it was read at (the budget's fence — it advances on rollbacks too)
  readPublished: (rid) => FORM_REBAKE.readFencedPublished(rid, {
    getPointer: (r) => require('./catalog/catalog-firestore').getActivePointer(getFirestore(), r),
    readMenu: (r) => buildPublicMenu(getFirestore(), r, { known: () => restaurantRegistry().known(), isActive: defaultIsActive(getDatabase()), overlayIdentity: false }),
  }),
  http: {
    post: (url) => fetch(url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(FORM_REBAKE.HOOK_DEADLINE_MS) }).then((r) => ({ status: r.status })),
    getText: (url, opts) => fetch(url, { headers: (opts && opts.headers) || {}, redirect: 'follow', signal: AbortSignal.timeout(15000) })
      .then((r) => { if (!r.ok) throw new Error(`answered ${r.status}`); return r.text(); }),
  },
});
exports.rebakeFormOnMirror = onValueWritten(
  { ref: '/catalog_snapshot/{rid}', region: 'us-central1', timeoutSeconds: 30, memory: '256MiB', maxInstances: 2, retry: false },
  async (event) => {
    try { await FORM_REBAKE.onMirrorWrite(event.params.rid, formRebakeDeps()); } catch (e) {
      console.error('form_rebake_trigger_failed', JSON.stringify({ rid: event.params.rid }));
    }
  },
);
exports.reconcileFormBundles = onSchedule(
  { schedule: 'every 10 minutes', region: 'us-central1', timeoutSeconds: 120, memory: '256MiB', maxInstances: 1, retryCount: 0 },
  async () => {
    try { await FORM_REBAKE.reconcile(formRebakeDeps()); } catch (e) { console.error('form_rebake_reconcile_failed', (e && e.code) || 'error'); }
  },
);
/* formbake:end */
/* checkout:begin endpoints */
// PLAN-guest-checkout-server r4 (FINAL) §1 — S1: the checkout-purpose WhatsApp code for the customer app's guest checkout.
// NEW endpoints only; requestOtp / verifyOtp are untouched (the forms' wire and the signup inverse are unaffected). The
// handlers live in checkout-otp.js; this block is folded back by tools/checkout-inverse.js (checkout-wiring.guard.test.js).
const CHECKOUT_OTP = require('./checkout-otp').makeCheckoutOtp({
  getDatabase,
  registry: restaurantRegistry,   // checkout-otp warms it and checks a KNOWN rid (never defaulted, never resolveRestaurantId's default)
});
exports.requestCheckoutCode = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10, secrets: [OTP_SALT_SECRET] },
  CHECKOUT_OTP.requestCheckoutCode,
);
exports.verifyCheckoutCode = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10, secrets: [OTP_SALT_SECRET] },
  CHECKOUT_OTP.verifyCheckoutCode,
);
exports.pruneCheckoutState = onSchedule(
  { schedule: 'every 60 minutes', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 120, memory: '256MiB' },
  async () => {
    const out = await require('./checkout-otp').pruneCheckoutState(getDatabase(), Date.now());
    if (out.tickets || out.codes || out.budgets) console.log(`pruneCheckoutState: ${JSON.stringify(out)}`);
  },
);
// S3 (PLAN §3, CONTRACT-capp-signup-platform-wire.md): the customer app's signup family, context:'platform'. requestOtp /
// verifyOtp hand a body carrying `context` to these handlers (the s3a-request / s3a-verify hunks); two NEW endpoints.
const SIGNUP_PLATFORM = require('./signup-platform').makeSignupPlatform({
  getDatabase, getAuth, checkRateLimit,
  sendPlatformOtp: require('./checkout-otp').sendPlatformOtp, senderConfigured: require('./checkout-otp').platformSenderConfigured, isSendConfirmed: (d) => whatsapp.isSendConfirmed(d),
  grantSecret: () => { try { return SIGNUP_GRANT_SECRET.value() || ''; } catch (_) { return ''; } },
});
exports.redeemSignupGrant = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10, secrets: [OTP_SALT_SECRET, SIGNUP_GRANT_SECRET] },
  SIGNUP_PLATFORM.redeemSignupGrant,
);
exports.getMyProfile = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 },
  SIGNUP_PLATFORM.getMyProfile,
);
// NOTE-getMyOrders: the capp «Pedidos» history read — member-only (x-firebase-id-token), ONE bounded user_orders query, a whitelist projection
exports.getMyOrders = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 },
  require('./my-orders').makeMyOrders({ getDatabase, getAuth, checkRateLimit, resolveContext: async (rid) => contextOfTables(await resolvePricingTables(rid)) }).getMyOrders,
);
// S-A1 (NOTE-S-A-ratings-v2-build): the rating FULFILMENT stamp — ratings_v2/{id}.fulfilled_at set-if-absent at delivered / completed
// (members AND guests); a SEPARATE trigger (no hunk inside mirrorStatusToHistory, so no new index.js inverse); retried on failure.
exports.stampRatingFulfilment = onValueWritten(
  { ref: '/orders/{orderId}/status', region: 'us-central1', retry: true, timeoutSeconds: 60 },
  async (event) => {
    // Codex S-A1 r1 P2: a failure PROPAGATES (retry on) — the stamp is set-once and idempotent, so a retried event is safe
    // r3 §4 (reviews v2): the stamp's clock is the EVENT's time (identical across retries), never this instance's wall clock
    try { await require('./ratings/rating-fulfilment').stampRatingFulfilment(getDatabase(), { orderId: event.params.orderId, status: event.data.after.val(), eventTime: Date.parse(event.time) }); }
    catch (e) { console.error('stampRatingFulfilment', e && e.message); throw e; }
  },
);
// offer-audience (PLAN-5f-offer-audience r4.1 §4 / §5): the FULFILMENT writer — the payout decision (create-if-absent), the brand markers,
// then the order's codes deleted; a cancel deletes the codes. Its OWN trigger, retried (a failure THROWS — every step is idempotent).
// The marker month is the EVENT's time (identical across retries); the retention cutoff is the wall clock. Logs a code only (no PII).
exports.markAudienceOnStatus = onValueWritten(
  { ref: '/orders/{orderId}/status', region: 'us-central1', retry: true, timeoutSeconds: 60, secrets: [AUDIENCE_KEY_V1] },
  async (event) => {
    try { await require('./marketing/audience-writer').onOrderStatus(getDatabase(), { orderId: event.params.orderId, status: event.data.after.val(), eventTime: Date.parse(event.time), nowMs: Date.now(), key: audienceKey() }); }
    catch (e) { console.error('markAudienceOnStatus', e && e.code ? String(e.code).slice(0, 40) : 'error'); throw e; }
  },
);
// offer-audience (PLAN r4.1 §5, rule 39): the two BOUNDED, RESUMABLE cleanups (≤ 500 entries per run each; a backlog continues next run).
// Markers past the 24-month retention (a refreshed customer survives); audience_ids past 30 days whatever the order's status (an
// audience-'new' order is decided 'sherpa'/'ids_expired' first). Counts-only logs.
exports.sweepAudienceMarkers = onSchedule(
  { schedule: 'every day 03:40', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 300, memory: '256MiB' },
  async () => { await require('./marketing/audience-sweep').expireMarkers(getDatabase(), { nowMs: Date.now() }); },
);
exports.sweepAudienceIds = onSchedule(
  { schedule: 'every day 03:50', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 300, memory: '256MiB' },
  async () => { await require('./marketing/audience-sweep').expireIds(getDatabase(), { nowMs: Date.now() }); },
);
// S-A1 r4 (Codex r3 P2): the durable rating-redaction journal has its OWN small schedule — the daily account sweep's budget can never
// starve it (pruneResidual also runs it first, isolated)
exports.drainRatingRedactions = onSchedule(
  { schedule: 'every 30 minutes', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 120, memory: '256MiB' },
  async () => {
    const out = await SE.drainRatingRedactions(getDatabase(), Date.now());
    if (out.pending || out.failed) console.log(`drainRatingRedactions: ${JSON.stringify(out)}`);
  },
);
// S-A(d) (NOTE-S-Ad-merchant-comments-build): the P-1 merchant view — anonymous rating COMMENTS for ONE rid the caller is a member of
// (resolveAccess + can 'stats.read'), bounded reads of the server-only rating_index through rating-v2.readCountable; the opaque cursor
// is sealed with an OTP_SALT-derived key (HKDF, its own label)
exports.getMerchantRatingComments = onRequest(
  { region: 'us-central1', cors: PORTAL_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10, secrets: [OTP_SALT_SECRET] },
  require('./ratings/merchant-comments').makeMerchantRatingComments({ getDatabase, getAuth, checkRateLimit }).getMerchantRatingComments,
);
// reviews v2 S3 (PLAN-3a-merchant-reviews-v2 r1/r2/r3/r4.2/r5): getMerchantReviews — the portal's NAMED reviews list (disclosed ratings
// only, every rid re-authorized, a k-way merge over rating_index under one read budget); dish names through the ONE resolver; the
// sealed cursor and the avatar tone keyed from OTP_SALT under their own HKDF labels
exports.getMerchantReviews = onRequest(
  { region: 'us-central1', cors: PORTAL_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10, secrets: [OTP_SALT_SECRET] },
  require('./ratings/merchant-reviews').makeMerchantReviews({ getDatabase, getAuth, checkRateLimit, resolveContext: async (rid) => contextOfTables(await resolvePricingTables(rid)) }).getMerchantReviews,
);
// reviews v2 (PLAN-3a-merchant-reviews-v2 r3 §3): setMyName — the later edit of the STRUCTURED name (given_name + family_name), written
// only in the fenced user_private transaction (signup-core.setMyName); the signup family's handler + options, kept OUT of the signup
// blocks (signup-inverse pins them byte-for-byte)
exports.setMyName = onRequest(SIGNUP_OPTS, SIGNUP_H.setMyName);
// S-A (d) customer read: getMyRating — the C-2 sheet's read of the caller's OWN rating, the writer's predicate (customerUidOf + the
// order's customer_uid), the payload only through rating-v2.readCountable
exports.getMyRating = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 },
  require('./ratings/my-rating').makeMyRating({ getDatabase, getAuth, checkRateLimit }).getMyRating,
);
// PLAN-3a-capp-member-reads (1): the member's favorites + recent restaurants (getMyFavorites) and the heart (setFavorite) — member-only
// through member-auth, the token in the x-firebase-id-token header; server-only writes as ONE parent transaction (the deletion fence,
// the exact cap, cold-cache safe); ONE bounded favorites query + ONE bounded history query (≤ 10 rows)
const MY_FAVORITES = require('./my-favorites').makeMyFavorites({ getDatabase, getAuth, checkRateLimit });
exports.getMyFavorites = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 },
  MY_FAVORITES.getMyFavorites,
);
exports.setFavorite = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 },
  MY_FAVORITES.setFavorite,
);
// PLAN-3a-capp-member-reads (2): the member's last tip with the token in the x-firebase-id-token HEADER — replaces the capp's RTDB REST
// `?auth=<ID token>` read (rule 20); member-only through member-auth; ONE leaf read; the capp's lastTip() swaps to it in the same release
exports.getMyLastTip = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 },
  require('./my-last-tip').makeMyLastTip({ getDatabase, getAuth, checkRateLimit }).getMyLastTip,
);
// PLAN-3a-addr S-ADDR-2: the «en uso» address selection, persisted as default_address — member-only through member-auth, the token in
// the x-firebase-id-token header; body exactly { id }; ONE parent transaction on user_profiles/{uid} (the sweep fence, never resurrects a purge)
exports.useMyAddress = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 },
  require('./my-address').makeMyAddress({ getDatabase, getAuth, checkRateLimit }).useMyAddress,
);
// V-10 (PLAN-capp-v6-gaps-r4): the capp removes ONE saved address — useMyAddress's CAS + parent transaction; deleting the selection
// clears it and bumps the rev in the same write
exports.deleteMyAddress = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 },
  require('./my-address').makeDeleteMyAddress({ getDatabase, getAuth, checkRateLimit }).deleteMyAddress,
);
// V-10 (PLAN-capp-v6-gaps-r4; owner-approved mockup C9wiJNfW): the capp edits ONE saved address — {label, details} and the pin unit
// {detected, lat, lng}; the same CAS + parent transaction; an edit of the selection bumps the rev
exports.editMyAddress = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 },
  require('./my-address').makeEditMyAddress({ getDatabase, getAuth, checkRateLimit }).editMyAddress,
);
// S-B (NOTE-S-B-aggregates-build): the INCREMENTAL public_stats producer — closes each complete HN day from rating_index (the
// fulfilled-order log) into a server-only bucket, sums 30 / 90 days, publishes counts only; repeat-customer keys are HMAC'd under an
// OTP_SALT-derived key (HKDF) and expire with their 90-day bucket. A per-rid failure is LOUD and never blocks the other restaurants.
exports.publishRatingAggregates = onSchedule(
  { schedule: '30 4 * * *', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 300, memory: '256MiB', maxInstances: 1, secrets: [OTP_SALT_SECRET] },
  async () => {
    const AP = require('./ratings/aggregate-producer');
    const out = await AP.runAggregates({ db: getDatabase(), nowMs: Date.now(), salt: process.env.OTP_SALT,
      listRids: async () => { const r = await restaurantRegistry().readNow(); if (!r || r.ok !== true) throw new Error('aggregate: registry unavailable'); return r.ids; },
      priceOfFor: async (rid) => { const t = await resolvePricingTables(rid); return AP.priceOfFromTables(t, t ? contextOfTables(t) : null); } });
    if (out.failed.length) console.error('publishRatingAggregates FAILED', JSON.stringify(out.failed));
    console.log('publishRatingAggregates', JSON.stringify({ ok: out.ok.length, failed: out.failed.length }));
  },
);
// S-F (NOTE-S-F-support-tickets-build): the customer's «Ayuda» ticket for an order it OWNS (member: the ONE customer predicate; guest: the
// order's tracking_token, constant-time); no identity in the ticket; ≤ 5 per order; server-only (Central's surface is X-1)
exports.createSupportTicket = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 },
  require('./support/support-tickets').makeSupportTickets({ getDatabase, getAuth, checkRateLimit }).createSupportTicket,
);
// S-A1: rateOrder's dish votes resolve through the ONE resolver (the expression getMyOrders and the live displayLabel path use)
require('./ratings/rate-order').configure({ resolveContext: async (rid) => contextOfTables(await resolvePricingTables(rid)) });
// PLAN-3a-marketing-server steps 1–2: the portal «Marketing» offer endpoints (marketing/functions.js; dark until platform_config/marketing.offers_enabled)
exports.getMarketing = require('./marketing/functions').getMarketing; exports.marketingOfferSave = require('./marketing/functions').marketingOfferSave; exports.marketingOfferSetState = require('./marketing/functions').marketingOfferSetState; exports.marketingOfferRepeat = require('./marketing/functions').marketingOfferRepeat;
exports.getAnuncioWeeks = require('./marketing/functions').getAnuncioWeeks; exports.anuncioBook = require('./marketing/functions').anuncioBook; exports.anuncioCancel = require('./marketing/functions').anuncioCancel;   // PLAN-3a-marketing-server step 3: the «Anuncio» (dark until anuncio_enabled)
// PLAN-3a-capp-push-tokens r0 §2 (advisor GO 11-16): the capp's push endpoints — the device registration + the person's push prefs
// (customer-push.js, built + approved at 4d9d1905c; the capp's api calls these names). Member-only (x-firebase-id-token, member-auth),
// ?context=platform, rate-limited per uid; server-only nodes customer_push_tokens / customer_push_prefs (rules: server-only)
const CUSTOMER_PUSH = require('./customer-push').makeCustomerPush({ getDatabase, getAuth, checkRateLimit });
exports.registerCustomerPushToken = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 },
  CUSTOMER_PUSH.registerCustomerPushToken,
);
exports.unregisterCustomerPushToken = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 },
  CUSTOMER_PUSH.unregisterCustomerPushToken,
);
exports.setCustomerPushPrefs = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 },
  CUSTOMER_PUSH.setCustomerPushPrefs,
);
exports.getCustomerPushPrefs = onRequest(
  { region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 },
  CUSTOMER_PUSH.getCustomerPushPrefs,
);
/* checkout:end endpoints */

// V-6 delivery PIN on high-value capp orders (PLAN-capp-v6-gaps-r4 V-6): the driver's verify / state reads, Central's audited override
// (delivery-pin-endpoints.js over delivery-pin.js's cores), and the terminal purge of the PIN value (decision + audit kept)
const PIN_EP = require('./delivery-pin-endpoints').makePinEndpoints({ getAuth, getDatabase, authorizeDispatcher: authorizeDispatcherActionWithUid });
exports.verifyDeliveryPin = onRequest({ region: 'us-central1', cors: true, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 }, PIN_EP.verifyDeliveryPin);
exports.deliveryPinState = onRequest({ region: 'us-central1', cors: true, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 }, PIN_EP.deliveryPinState);
exports.overrideDeliveryPin = onRequest({ region: 'us-central1', cors: true, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 }, PIN_EP.overrideDeliveryPin);
exports.projectDeliveryPin = onValueWritten({ ref: '/delivery_pins/{orderId}', region: 'us-central1', retry: true }, async (event) => { await require('./delivery-pin').projectPin(getDatabase(), event.params.orderId); });   // r4.2 §2.5 the audit / alert / active-index projector
exports.pinOnOrderStatus = onValueWritten({ ref: '/orders/{orderId}/status', region: 'us-central1', retry: true }, async (event) => {
  const status = event.data.after.val();
  try { await require('./delivery-pin').pinOnOrderStatus(getDatabase(), event.params.orderId, status, Date.now()); if (require('./sweep-pending').HEAL_TERMINAL_STATUSES.has(status)) await require('./order-private').revokeGuestKeys(getDatabase(), event.params.orderId); } catch (e) { console.error('pinOnOrderStatus: purge failed', e && e.code ? e.code : 'error'); throw e; }
});
// the PIN setting in the portal's Sherpa-admin area (the Envío gate admit(), CAS on version; the portal field is portal-ui's)
const PIN_ADMIN = require('./delivery-pin-admin').makePinAdmin({ verifyIdToken: (t) => getAuth().verifyIdToken(t), getDatabase, readRegistry: () => restaurantRegistry().readNow() });
exports.getDeliveryPinConfig = onRequest({ region: 'us-central1', cors: require('./portal/origins').PORTAL_ORIGINS, timeoutSeconds: 30, memory: '256MiB', maxInstances: 2 }, PIN_ADMIN.getDeliveryPinConfig);
exports.setDeliveryPinConfig = onRequest({ region: 'us-central1', cors: require('./portal/origins').PORTAL_ORIGINS, timeoutSeconds: 30, memory: '256MiB', maxInstances: 2 }, PIN_ADMIN.setDeliveryPinConfig);
// §P the owner-checked private read (PLAN-capp-v6-gaps-r4 §P): the PIN + the consenting driver's phone, to the order's owner only
const ORDER_PRIVATE = require('./order-private').makeOrderPrivate({ verifyIdToken: (t) => getAuth().verifyIdToken(t), getDatabase });
exports.getOrderPrivate = onRequest({ region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 }, ORDER_PRIVATE.getOrderPrivate); exports.adminListBrands = require('./admin/functions').adminListBrands; exports.adminGetBrand = require('./admin/functions').adminGetBrand; exports.getSherpaSettings = require('./admin/functions').getSherpaSettings; exports.adminInitConfig = require('./admin/functions').adminInitConfig; exports.adminSetConfigSection = require('./admin/functions').adminSetConfigSection; exports.adminPublishConfig = require('./admin/functions').adminPublishConfig; exports.adminMaterialize = require('./admin/functions').adminMaterialize; exports.adminSetLocation = require('./admin/functions').adminSetLocation; exports.adminPreviewMessages = require('./admin/functions').adminPreviewMessages; exports.sweepAdminAudit = require('./admin/functions').sweepAdminAudit; exports.adminRename = require('./admin/functions').adminRename;   // G6 S1 (PLAN-5f-G6-B13-admin-cores): the «Restaurantes» Sherpa-admin reads + the merchant's read-only Sherpa settings; S2: the first admin writes, the preview read, the audit sweep
exports.adminCreateBrand = require('./admin/functions').adminCreateBrand; exports.adminResendOwnerInvite = require('./admin/functions').adminResendOwnerInvite; exports.adminMarkOwnerInviteSent = require('./admin/functions').adminMarkOwnerInviteSent; exports.adminGetReadiness = require('./admin/functions').adminGetReadiness; exports.adminActivateBrand = require('./admin/functions').adminActivateBrand; exports.adminDeactivateBrand = require('./admin/functions').adminDeactivateBrand; exports.adminDeleteDraftBrand = require('./admin/functions').adminDeleteDraftBrand; exports.adminGetPushPolicy = require('./admin/functions').adminGetPushPolicy; exports.adminSetPushPolicy = require('./admin/functions').adminSetPushPolicy;   // G6 S4 (PLAN-5f-G6-B13-admin-cores): a new brand + its owner invite · G6 S5a: readiness + the brand's activation · S5b: the delete of a never-opened brand
