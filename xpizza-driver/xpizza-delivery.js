/**
 * X Pizza Delivery — Shared SDK
 * version: 1.10.0
 *
 * Used by the driver PWA, dispatcher view, and kitchen display.
 * Wraps Firebase Realtime Database with the operations needed
 * to run an in-house last-mile delivery operation.
 *
 * Usage:
 *   import { initDelivery, signIn, startShift, ... } from './xpizza-delivery.js';
 *   initDelivery(firebaseConfig);
 *   await signIn(email, password);
 *   await startShift(uid);
 */

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.13.2/firebase-app.js';
import {
  getAuth,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
  onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/10.13.2/firebase-auth.js';
import {
  getDatabase,
  ref,
  onValue,
  set,
  update,
  get,
  remove,
  runTransaction,
  serverTimestamp,
  off,
  query,
  orderByChild,
  equalTo
} from 'https://www.gstatic.com/firebasejs/10.13.2/firebase-database.js';
import { getFunctions, httpsCallable } from 'https://www.gstatic.com/firebasejs/10.13.2/firebase-functions.js';
import { stackedTasksToAccept } from './stacking-helpers.js';
import { getIngestToken } from './native-location.js';   // add-only: per-shift token for the diag sink
import { shiftIdentityError, cuadreRecordPayload, isPermissionDenied } from './cash-helpers.js';   // pure cuadre id-guard + write payload (reset discipline) + the permission-cancel predicate (F2 revocation)
import { makeDriverFeed } from './driver-feed.js';   // F2 query-rules feed controller (pure; this module injects the live Firebase env)

const FUNCTIONS_REGION = 'us-central1';   // matches native-location.js — the callables live in us-central1

// ============================================================
// CONSTANTS
// ============================================================

export const RESTAURANT = {
  lat: 15.507489753573818,
  lng: -88.0398486953722,
  geofence_radius_m: 50,
  name: 'X Pizza',
  phone: '+50497952893'
};

// Delivery/task/driver enums + the completeTask writer live in a PURE module (no remote imports) so the
// money-grade writer can be unit- and emulator-tested directly. Imported here and re-exported for API stability.
import { DRIVER_STATUS, TASK_STATUS, TASK_TYPE, ORDER_STATUS, buildCompleteTaskUpdates, pickStackPointer, isDeliveredByMe, orderIdFromTaskId } from './driver-complete.js';
import { deliveryPinUrl } from './delivery-pin.js';   // V-6: pure delivery-PIN URL builder (the response classifiers live beside the host)
import { validPair } from './stack-validity.js';   // the ONE stack-coherence rule (byte-pinned to the server's validity.js)
export { DRIVER_STATUS, TASK_STATUS, TASK_TYPE, ORDER_STATUS };

// Payment axis (online orders) — orthogonal to order.status; never cross-tested.
export const PAYMENT_STATUS = {
  PENDING: 'pending',
  CONFIRMED: 'confirmed',
  FAILED: 'failed',
  REFUNDED: 'refunded',
  REFUND_PENDING: 'refund_pending'
};

// Charge-attempt axis (/payment_attempts/{id}).
export const PAYMENT_ATTEMPT_STATUS = {
  ACTIVE: 'active',
  APPROVED: 'approved',
  DECLINED: 'declined',
  ABANDONED: 'abandoned',
  CONVERTED: 'converted',
  VOIDED: 'voided',
  REFUNDED: 'refunded'
};

// Order statuses that are NOT operationally live (hidden from every /orders
// reader — KDS, dispatch, driver, dashboard — so an unpaid online order never
// appears as a real order). Live = anything not in this set.
export const NON_LIVE_ORDER_STATUSES = new Set([ORDER_STATUS.PENDING_PAYMENT, 'scheduled', 'releasing']);

export function filterLiveOrders(orders) {
  const out = {};
  for (const id of Object.keys(orders || {})) {
    const o = orders[id];
    if (o && NON_LIVE_ORDER_STATUSES.has(o.status)) continue;
    out[id] = o;
  }
  return out;
}

const STALE_PING_THRESHOLD_S = 90;

/**
 * Acceptance timeout: how long a driver has to swipe-to-accept after the
 * task is assigned before the system reassigns. Exported because the driver
 * UI needs the same value for its visible countdown. Must match the value
 * in the Cloud Function's monitorAssignmentTimeout (ACCEPT_TIMEOUT_MS).
 */
export const ACCEPT_TIMEOUT_MS = 60 * 1000;

// ============================================================
// MODULE STATE
// ============================================================

let app, auth, db;

export function initDelivery(firebaseConfig) {
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getDatabase(app);
  return { app, auth, db };
}

export function getDb() { return db; }
export function getAuthInstance() { return auth; }

// ============================================================================
// DRIVER DIAGNOSTICS — ADD-ONLY, logging-only. Catches the accept-reassign incident
// (a swipe-accept whose RTDB write never reached the server). Fully DARK unless
// config/driver_diag_enabled === true AND config/driver_diag_url is set. Every path is
// try/catch fire-and-forget and NEVER awaited by the accept flow. Client timestamps only.
// ============================================================================
let _diagEnabled = false;
let _diagUrl = null;
let _diagLastConn = null;
let _diagFlushing = false;
let _diagRetryTimer = null;
const _diagBuffer = [];

// Subscribe to the live flag + url + socket state. Call once after initDelivery (from index.html).
export function initDiag() {
  try {
    onValue(ref(db, 'config/driver_diag_enabled'), (s) => { _diagEnabled = s.val() === true; }, () => {});
    onValue(ref(db, 'config/driver_diag_url'),     (s) => { const v = s.val(); _diagUrl = (typeof v === 'string' && v) ? v : null; }, () => {});
    onValue(ref(db, '.info/connected'),            (s) => {
      const c = s.val() === true;
      _diagLastConn = c;
      emitDiag({ type: 'rtdb_conn', connected: c });
    }, () => {});
  } catch (e) { /* fire-and-forget */ }
}

// Current RTDB socket state (read by the accept_swipe emit). null until the first .info/connected fires.
export function getDiagConnState() { return _diagLastConn; }

// Buffer an event and immediately best-effort flush. No-op unless enabled+wired. NEVER throws.
export function emitDiag(evt) {
  try {
    if (!_diagEnabled || !_diagUrl) return;
    _diagBuffer.push({ ...evt, at: Date.now() });
    if (_diagBuffer.length > 50) _diagBuffer.splice(0, _diagBuffer.length - 50);   // bounded
    _diagFlush();
  } catch (e) { /* never propagate into the caller */ }
}

function _diagFlush() {
  try {
    if (_diagFlushing || !_diagEnabled || !_diagUrl || !_diagBuffer.length) return;
    const token = getIngestToken();
    if (!token) return;   // no shift token → nothing to auth with
    _diagFlushing = true;
    const batch = _diagBuffer.slice();
    fetch(_diagUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-driver-token': token },
      body: JSON.stringify({ events: batch }),
    }).then((r) => {
      _diagFlushing = false;
      if (r && r.ok) { _diagBuffer.splice(0, batch.length); if (_diagBuffer.length) _diagFlush(); }
      else _diagRetry();
    }).catch(() => { _diagFlushing = false; _diagRetry(); });
  } catch (e) { _diagFlushing = false; /* fire-and-forget */ }
}

function _diagRetry() {
  try {
    if (_diagRetryTimer) return;
    _diagRetryTimer = setTimeout(() => { _diagRetryTimer = null; _diagFlush(); }, 10000);
  } catch (e) { /* */ }
}

// ============================================================
// AUTH
// ============================================================

export async function signIn(email, password) {
  const cred = await signInWithEmailAndPassword(auth, email, password);
  return cred.user;
}

export async function signOutUser() {
  return signOut(auth);
}

// Send a password-reset email. Runs client-side: the app WebView origin (https://localhost)
// is an allowed referer for the web API key, same as in-app sign-in; server-side calls are blocked.
// Firebase only keeps the MOST RECENT reset code valid, so the UI must discourage re-requests
// (a second send silently invalidates the first email's link).
export async function resetPassword(email) {
  return sendPasswordResetEmail(auth, email);
}

export function onAuth(callback) {
  return onAuthStateChanged(auth, callback);
}

export async function isDispatcher(uid) {
  // Match the rules' .exists() check — be permissive about value type
  // (Firebase console may store as string "true" or boolean true depending on input)
  const snapshot = await get(ref(db, `dispatchers/${uid}`));
  if (!snapshot.exists()) return false;
  const v = snapshot.val();
  return v !== false && v !== null && v !== 0 && v !== '';
}

export async function isKitchen(uid) {
  // Same shape as isDispatcher — kitchen staff role membership lives at
  // /kitchen/{uid}, gated by Firebase rules. Used by the KDS to check
  // whether the signed-in user has permission to view + update orders.
  const snapshot = await get(ref(db, `kitchen/${uid}`));
  if (!snapshot.exists()) return false;
  const v = snapshot.val();
  return v !== false && v !== null && v !== 0 && v !== '';
}

// ============================================================
// DRIVER OPERATIONS
// ============================================================

/**
 * Subscribe to the owner-set money-grade cutover (config/driver_identity_cutover, ms). Driver-readable
 * (config .read = non-customer auth). The callback receives the numeric ms value, or null when the key is
 * absent (confirmed-absent ⇒ pre-cutover provisional mode). Used to classify legacy vs unresolved deliveries.
 */
export function subscribeToIdentityCutover(callback) {
  return onValue(ref(db, 'config/driver_identity_cutover'), (snap) => {
    const v = snap.val();
    callback(typeof v === 'number' ? v : null);
  });
}

/**
 * Telemetry: record the running app version on the driver's profile so the owner can verify ≥2.5.0 adoption
 * before setting the cutover. Written AFTER ensureDriverProfile (the owner grant needs the profile's name
 * first). Best-effort — a failure here must never block sign-in.
 */
export async function setDriverAppVersion(uid, version) {
  if (!uid || !version) return;
  try { await update(ref(db, `drivers/${uid}`), { app_version: version }); }
  catch (e) { console.warn('setDriverAppVersion failed (non-fatal)', e); }
}

/**
 * Is the acting account a dispatcher? Reads /dispatchers/{uid} (a driver may read it for itself under the rules).
 * Used only on a completeTask PERMISSION_DENIED to tell a dual-role account apart from an ordinary reassigned
 * driver (codex r2). FAIL-SAFE: any read error → false, so an ordinary driver never gets the account-switch nag.
 */
export async function isActingDispatcher(uid) {
  if (!uid) return false;
  try { return (await get(ref(db, `dispatchers/${uid}`))).exists(); }
  catch (e) { return false; }
}

export async function ensureDriverProfile(uid, name, phone) {
  // Create profile if missing; idempotent
  const driverRef = ref(db, `drivers/${uid}`);
  const snapshot = await get(driverRef);
  if (!snapshot.exists()) {
    await set(driverRef, {
      name,
      phone: phone || null,
      active: false,
      status: DRIVER_STATUS.OFF_SHIFT,
      lat: null,
      lng: null,
      last_ping: null,
      current_task_id: null,
      shift_started_at: null
    });
  }
}

// V-7 phone-sharing consent (OWNER 11-27). The driver's OWN node carries a boolean `contact_consent`; the §P
// owner-checked read serves the driver phone to the customer only when it is true, and startDriverShift refuses
// (contact_consent_required) once the platform flag is on. drivers/{uid} is already driver-writable; 5f adds a
// boolean-only rule on this field. The client reads it LIVE off the existing drivers/{uid} subscription
// (driverState.contact_consent) — no separate read — and writes it true on accept here.
export async function setContactConsent(uid) {
  // Merge-write (not set) so the rest of drivers/{uid} is untouched. Idempotent.
  await update(ref(db, `drivers/${uid}`), { contact_consent: true });
}

// V-6 delivery-PIN endpoints (5f, HTTP onRequest in us-central1; Bearer Firebase ID token; the server authorizes the
// caller as the delivery TASK owner). Thin TRANSPORTS: they return { status, body } (status 0 on a network/auth/other
// failure) and NEVER throw — the pure classifiers in delivery-pin.js decide what each response means. The driver
// never reads or writes delivery_pins (server-only); these only ask the state and submit a typed PIN.
const PIN_FETCH_TIMEOUT_MS = 8000;   // Codex #445 P2-5 / #446 P2: ONE deadline + controller for the WHOLE operation
// (token acquisition AND fetch). A hung endpoint or a late token can never hold a delivery or the slider; and a
// token that resolves AFTER the deadline never POSTs — so a timed-out verify cannot send a STALE PIN after the
// driver has already retried (which would consume an attempt or trigger lockout). On timeout → {status:0}: the pure
// classifiers read that as the fail-OPEN proceed for a state read and an unsuccessful-retryable result for a verify.
async function _pinFetch(name, method, payload) {
  const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  let expired = false;
  const timer = setTimeout(() => { expired = true; if (ctrl) { try { ctrl.abort(); } catch (_) {} } }, PIN_FETCH_TIMEOUT_MS);
  try {
    const user = auth && auth.currentUser;
    if (!user) return { status: 0, body: null };
    // Bound token acquisition by the SAME deadline — a hung getIdToken rejects when the controller aborts.
    const token = await Promise.race([
      user.getIdToken(),
      new Promise((_, reject) => { if (ctrl) ctrl.signal.addEventListener('abort', () => reject(new Error('pin_timeout')), { once: true }); }),
    ]);
    if (expired) return { status: 0, body: null };   // deadline passed during token acquisition → do NOT send (no stale POST)
    const base = deliveryPinUrl(name, app.options.projectId, FUNCTIONS_REGION);
    const url = method === 'GET' ? `${base}?order_id=${encodeURIComponent(payload.order_id)}` : base;
    const res = await fetch(url, {
      method,
      signal: ctrl ? ctrl.signal : undefined,   // the deadline aborts an in-flight fetch
      headers: { Authorization: `Bearer ${token}`, ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
      ...(method === 'POST' ? { body: JSON.stringify(payload) } : {}),
    });
    let body = null; try { body = await res.json(); } catch (_) { body = null; }
    return { status: res.status, body };
  } catch (_) { return { status: 0, body: null }; }
  finally { clearTimeout(timer); }
}
export function deliveryPinState(orderId) { return _pinFetch('deliveryPinState', 'GET', { order_id: orderId }); }
export function verifyDeliveryPin(orderId, pin) { return _pinFetch('verifyDeliveryPin', 'POST', { order_id: orderId, pin }); }

/**
 * Web/PWA clock-in. Routes through the SAME server callable the native path uses (startDriverShift, with
 * platform 'pwa') instead of a bare RTDB write, so a web shift gets a server-minted `current_shift_id` —
 * without it the clock-out cuadre had no shift to write under and silently no-op'd (part of the L0 loss).
 * The callable also sets location_source:'pwa' and clears the hub snapshot (parity with native); it mints
 * NO ingest token for web callers. Returns the fresh shift_id (also lands in RTDB → picked up by the
 * drivers subscription). Throws on a failed server clock-in so the caller reverts the optimistic on-shift.
 */
export async function startShift(driverId) {
  const call = httpsCallable(getFunctions(app, FUNCTIONS_REGION), 'startDriverShift');
  const res = await call({ platform: 'pwa' });
  return (res && res.data && res.data.shift_id) || null;
}

/**
 * Web/PWA clock-out. Routes through the EXISTING, unmodified endDriverShift callable (parity with native) so the
 * shift id, hub snapshot and ingest token are cleared server-side — the prior bare RTDB web write left
 * current_shift_id/hub set after a web shift ended. The callable returns { ok: true } (or throws); throwing
 * reverts the optimistic off-shift in finalizeEndShift. (The emergency escape close is a separate future slice.)
 */
export async function endShift(driverId) {
  const res = await httpsCallable(getFunctions(app, FUNCTIONS_REGION), 'endDriverShift')({});
  return (res && res.data) || {};
}

// ============================================================
// S1b COMPANION — read-once account state + the one driver callable (PLAN-S1b §10).
// The app READS /driver_accounts/{uid} (self) and config/driver_admin_enabled ONCE per cycle (boot/resume/
// reconnect/after-submit/pull-to-refresh) via get() — NO live subscription. It NEVER writes the account node.
// ============================================================

// Read the S1b enablement flag ONCE. Strict: only a literal boolean true enables the companion; anything else
// (absent/false/other-type) is false. A read error is the CALLER's to treat as disabled (today's path).
export async function readDriverAdminFlag() {
  const snap = await get(ref(db, 'config/driver_admin_enabled'));
  return snap.val() === true;
}

// Read the caller's OWN account node ONCE. Returns the raw value (object | null). The self-read stays permitted
// even for a deactivated caller (S1a rules), so this is how E2 initializes for a deactivated persisted session.
export async function readOwnAccount(uid) {
  const snap = await get(ref(db, `driver_accounts/${uid}`));
  return snap.exists() ? snap.val() : null;
}

// Fire cb() on each RTDB RECONNECT (a .info/connected false->true edge) so the companion can re-read ONCE.
// This observes connection META only — it does NOT watch account/flag state — so it stays within the read-once
// model (the app already observes .info/connected for diagnostics). Returns the unsubscribe handle.
export function onReconnect(cb) {
  let was = null;
  return onValue(ref(db, '.info/connected'), (s) => {
    const c = s.val() === true;
    if (was === false && c) { try { cb(); } catch (_) { /* never propagate */ } }
    was = c;
  }, () => {});
}

// The one driver-gated callable (PLAN-S1b §10.1): submit the profile (pending -> profile_submitted). uid is fixed
// server-side from the auth context. Returns the callable result data ({ ok: true } on success); throws HttpsError
// (unauthenticated / permission-denied / failed-precondition / invalid-argument) — the caller reconciles.
export async function submitDriverProfile(fields) {
  const res = await httpsCallable(getFunctions(app, FUNCTIONS_REGION), 'submitDriverProfile')(fields);
  return (res && res.data) || {};
}

/**
 * Record the clock-out cash cuadre (the driver↔office handoff artifact).
 * cash_owed = Σ order.total for cash deliveries this shift, derived by computeShiftCash from the DURABLE
 * order attribution (server-truth, no driver-entered figure). Path: /driver_cash/{uid}/{shift_id}/cuadre.
 *
 * REJECTS (throws) on a missing driver/shift id — the previous silent `return` made a web cuadre no-op yet
 * look finalized, the root of the all-L0 loss. The confirm handler surfaces the rejection and keeps the
 * driver on shift. Writes the full provisional metadata with EXPLICIT resets (cuadreRecordPayload) so a
 * clean cuadre positively clears any provisional fields left by an earlier attempt on the same shift.
 * Returns the acked write promise — callers MUST await it; only a server ack may finalize clock-out.
 */
export async function recordCuadre(driverId, shiftId, cuadre) {
  const idError = shiftIdentityError(driverId, shiftId);
  if (idError) throw new Error(idError);
  await update(ref(db, `driver_cash/${driverId}/${shiftId}/cuadre`), {
    ...cuadreRecordPayload(cuadre),
    closed_at: serverTimestamp()
  });
}

/**
 * Update driver location and run geofence transition logic.
 * Call this from `navigator.geolocation.watchPosition` callback.
 */
export async function updateDriverLocation(driverId, location) {
  const { lat, lng, accuracy, heading, speed } = location;
  await update(ref(db, `drivers/${driverId}`), {
    lat,
    lng,
    accuracy: accuracy ?? null,
    heading: heading ?? null,
    speed: speed ?? null,
    last_ping: serverTimestamp()
  });
  await checkGeofenceTransition(driverId, lat, lng);
}

/* ===== SLICE2:NAV-SDK:START — R7 nav-preference writer (the ONLY slice-2 addition to this module; the freeze
   guard strips this region before the byte-compare to baseline). ===== */
/**
 * Persist the driver's navigation-app preference (R7). A TARGETED leaf write to drivers/{uid}/nav_app:
 * the own-uid `.write` cascades from the drivers/$driver_id parent (same grant updateDriverLocation uses),
 * and a child `.validate` pins the value to the enum, so a leaf set never triggers the parent's
 * hasChildren(['name']) validate (validation does not cascade to ancestors). uid comes from the caller's
 * auth context; `pref` MUST be one of 'waze' | 'maps'. Returns the acked write promise. Never money/cash.
 */
export async function setNavPref(driverId, pref) {
  if (!driverId) throw new Error('setNavPref: missing driverId');
  if (pref !== 'waze' && pref !== 'maps') throw new Error('setNavPref: pref must be "waze" | "maps"');
  await set(ref(db, `drivers/${driverId}/nav_app`), pref);
}
/* ===== SLICE2:NAV-SDK:END ===== */
async function checkGeofenceTransition(driverId, lat, lng) {
  const snapshot = await get(ref(db, `drivers/${driverId}`));
  const driver = snapshot.val();
  if (!driver) return;

  // Per-restaurant hub (S1): resolve the geofence target from the driver's server-written snapshot,
  // FAIL-CLOSED on an unresolvable or stale-versioned hub — mirrors ingestDriverLocation so the client
  // never fights the syncDriverHub trigger. x_pizza is unchanged (its hub == RESTAURANT to full precision).
  const ALLOWED_HUBS = { x_pizza: { lat: RESTAURANT.lat, lng: RESTAURANT.lng }, la_musa: { lat: 15.50414, lng: -88.03848 } };
  const HUB_EPS = 1e-6;
  const hubLat = driver.current_hub_lat ?? RESTAURANT.lat;
  const hubLng = driver.current_hub_lng ?? RESTAURANT.lng;
  const rid = driver.current_restaurant_id;
  const hubMatch = (h) => h && typeof hubLat === 'number' && typeof hubLng === 'number'
    && Math.abs(hubLat - h.lat) < HUB_EPS && Math.abs(hubLng - h.lng) < HUB_EPS;
  const hubResolvable = rid == null
    ? ((driver.current_hub_lat == null && driver.current_hub_lng == null) || hubMatch(ALLOWED_HUBS.x_pizza))
    : hubMatch(ALLOWED_HUBS[rid]);
  const versionCurrent = driver.current_hub_task_id == null
    || driver.current_hub_task_id === driver.current_task_id;
  if (!hubResolvable || !versionCurrent) return;   // fail-closed: skip rather than geofence a wrong/stale hub

  const distance = haversineDistance(lat, lng, hubLat, hubLng);
  const inGeofence = distance < RESTAURANT.geofence_radius_m;

  // Returning -> arrived at restaurant
  if (inGeofence && driver.status === DRIVER_STATUS.RETURNING) {
    await update(ref(db, `drivers/${driverId}`), {
      status: DRIVER_STATUS.AT_RESTAURANT,
      arrived_at_restaurant_at: serverTimestamp()
    });
    return;
  }

  // Assigned with task -> arrived at restaurant for pickup
  // (Driver still needs to manually tap "Picked Up" to advance to en_route_delivery,
  //  but dispatcher gets visual confirmation the driver has arrived for pickup.)
  if (inGeofence &&
      driver.status === DRIVER_STATUS.ASSIGNED &&
      driver.current_task_id) {
    await update(ref(db, `drivers/${driverId}`), {
      status: DRIVER_STATUS.AT_RESTAURANT,
      arrived_at_restaurant_at: serverTimestamp()
    });
    return;
  }

  // At restaurant with task -> en route (driver left geofence with active task,
  // implies they picked up and are heading to customer)
  if (!inGeofence &&
      driver.status === DRIVER_STATUS.AT_RESTAURANT &&
      driver.current_task_id) {
    await update(ref(db, `drivers/${driverId}`), {
      status: DRIVER_STATUS.EN_ROUTE_DELIVERY
    });
    return;
  }

  // At restaurant with no task -> available
  if (inGeofence && driver.status === DRIVER_STATUS.AT_RESTAURANT && !driver.current_task_id) {
    await update(ref(db, `drivers/${driverId}`), {
      status: DRIVER_STATUS.AVAILABLE
    });
  }
}

export async function setDriverStatus(driverId, status) {
  await update(ref(db, `drivers/${driverId}`), { status });
}

/**
 * Set the lifecycle status on an order. Used by:
 *   - Kitchen display: 'preparing' / 'ready' / (rarely) 'new'
 *   - Dispatcher: any value when manually overriding
 *   - SDK internals: 'out_for_delivery' / 'delivered' / 'cancelled'
 *
 * Firebase rules gate which roles can write which transitions. Kitchen
 * staff are allowed to write status, dispatchers are allowed any write,
 * drivers can write status only via their assigned tasks.
 */
export async function setOrderStatus(orderId, status) {
  await update(ref(db, `orders/${orderId}`), { status });
}

/**
 * Save a Web Push subscription against a driver record. Called from the driver
 * app after successfully subscribing via the service worker. The Cloud Function
 * `notifyDriverOnAssignment` reads this when a task gets assigned to send a push.
 *
 * Pass the `subscription.toJSON()` result, NOT the raw PushSubscription object
 * (which has methods that don't serialize cleanly to JSON).
 */
export async function savePushSubscription(driverId, subscriptionJSON) {
  await update(ref(db, `drivers/${driverId}`), {
    push_subscription: subscriptionJSON,
    push_subscription_updated_at: serverTimestamp()
  });
}

/**
 * Clear a driver's push subscription. Called when the driver explicitly
 * disables notifications, OR when the server discovers the subscription is
 * dead (410 Gone).
 */
export async function clearPushSubscription(driverId) {
  await update(ref(db, `drivers/${driverId}`), {
    push_subscription: null,
    push_subscription_updated_at: serverTimestamp()
  });
}

/**
 * Manual override: driver tells the system they've arrived at the restaurant.
 * Used as a fallback when GPS jitter or location issues prevent geofence detection.
 * Mirrors the geofence-driven transition: returning -> at_restaurant -> available (if no task).
 *
 * IMPORTANT: This only updates STATE (status, arrival timestamp). It does NOT touch
 * lat/lng or last_ping — those are managed by the real GPS stream. Lying about
 * location would create false dispatcher views; if the driver claims to be at the
 * restaurant but GPS shows otherwise, that's useful information for the dispatcher
 * (signals GPS issue or driver inaccuracy), not something we should hide.
 */
export async function arriveAtRestaurant(driverId) {
  const snapshot = await get(ref(db, `drivers/${driverId}`));
  const driver = snapshot.val();
  if (!driver) return;

  const updates = {
    arrived_at_restaurant_at: serverTimestamp()
  };

  if (driver.status === DRIVER_STATUS.RETURNING ||
      driver.status === DRIVER_STATUS.ASSIGNED) {
    updates.status = driver.current_task_id ? DRIVER_STATUS.AT_RESTAURANT : DRIVER_STATUS.AVAILABLE;
  }

  await update(ref(db, `drivers/${driverId}`), updates);
}

export async function acceptTask(driverId, taskId) {
  // Defensive check: refuse to accept a task that's been cancelled (or
  // moved past 'assigned' to anything else like another driver accepting
  // it via reassignment). The driver UI's task list filter usually hides
  // cancelled cards before the driver can tap, but there's a race window
  // (mid-swipe at moment of cancellation, offline-then-reconnect with
  // stale UI, etc.) where a tap could re-resurrect a cancelled task.
  const snap = await get(ref(db, `tasks/${taskId}`));
  const task = snap.val();
  if (!task) throw new Error('Este pedido ya no existe');
  if (task.status === TASK_STATUS.CANCELLED) {
    throw new Error('Este pedido fue cancelado');
  }
  if (task.status !== TASK_STATUS.ASSIGNED) {
    // Already accepted, completed, or in some other state — no-op
    throw new Error('Este pedido ya no está disponible');
  }

  const updates = {};
  updates[`tasks/${taskId}/status`] = TASK_STATUS.ACCEPTED;
  updates[`tasks/${taskId}/accepted_at`] = serverTimestamp();
  updates[`drivers/${driverId}/current_task_id`] = taskId;
  updates[`drivers/${driverId}/status`] = DRIVER_STATUS.ASSIGNED;

  // Stacking: accepting the FIRST order auto-accepts the rest of the driver's
  // assigned stack — the driver takes them all together (the 2nd order auto-
  // accepts ON this accept, never before it). Scoped to OTHER orders' still-
  // 'assigned' tasks only, so it's a NO-OP for a lone order AND for today's
  // auto-assign (where the stacked 2nd is already 'accepted'). The current
  // order's delivery is untouched here — it's accepted at pickup as before.
  const allTasksSnap = await get(ownTasksQuery(driverId));   // §4: own-assignment query (the scan own-filters → zero-diff)
  const allTasks = allTasksSnap.val() || {};
  // F2 §5: resolve each candidate order's stacking hub from its ORDER node (hub_lat/hub_lng) — split-leg-robust —
  // instead of the sibling pickup task. Point-get every candidate order (the current order + every OTHER order
  // the driver has an assigned task for) BEFORE the pure scan so hubs are present; an unreadable/absent order →
  // null hub → fail-closed (not cascaded). This is independent of the cuadre readiness gate.
  const candidateOids = new Set([task.order_id]);
  for (const t of Object.values(allTasks)) {
    if (t && t.assigned_driver_id === driverId && t.order_id != null) candidateOids.add(String(t.order_id));
  }
  const allOrders = {};
  await Promise.all([...candidateOids].map(async (oid) => {
    try { allOrders[oid] = (await get(ref(db, `orders/${oid}`))).val(); } catch (_) { allOrders[oid] = null; }
  }));
  for (const tid of stackedTasksToAccept(allTasks, allOrders, driverId, task.order_id)) {
    updates[`tasks/${tid}/status`] = TASK_STATUS.ACCEPTED;
    updates[`tasks/${tid}/accepted_at`] = serverTimestamp();
  }
  await update(ref(db), updates);
}

// Accept a SECOND (cross-hub, swipe-needed) order WITHOUT it becoming the driver's current task. Unlike
// acceptTask, it writes NEITHER drivers/{uid}/current_task_id NOR driver status — so the IN-PROGRESS order
// stays the current task and syncDriverHub keeps ITS hub (accepting a 2nd cross-hub order must never
// re-stamp the driver's hub off the in-progress delivery — the launch-blocker this fixes). CAS-guarded and
// atomic on status + ownership (accept-vs-60s-timeout race safe). Touches exactly one task node → cannot
// auto-accept any other stacked order.
export async function acceptSecondOrder(driverId, pickupTaskId) {
  const tx = await runTransaction(ref(db, `tasks/${pickupTaskId}`), (t) => {
    if (t === null) return null;                     // null-first-safe: RTDB may call with a speculative null when the node
                                                     //   isn't cached; returning null (not undefined) → the server rejects
                                                     //   the hash-of-null on a REAL node → RTDB re-runs with the actual
                                                     //   value; a genuinely-absent task commits a no-op delete → {ok:false}.
    if (t.status !== TASK_STATUS.ASSIGNED) return;   // cancelled / already accepted / reassigned → abort
    if (t.assigned_driver_id !== driverId) return;   // reassigned to another driver → abort (accept-vs-timeout race)
    t.status = TASK_STATUS.ACCEPTED;
    t.accepted_at = Date.now();                      // client ts — serverTimestamp() sentinel is NOT valid inside a
                                                     //   transaction; accepted_at is non-load-bearing (cuadre uses completed_at).
    return t;
  });
  const v = tx.snapshot.val();
  return (tx.committed && v && v.status === TASK_STATUS.ACCEPTED && v.assigned_driver_id === driverId)
    ? { ok: true } : { ok: false, reason: 'unavailable' };
}

export async function markTaskInProgress(driverId, taskId) {
  const updates = {};
  updates[`tasks/${taskId}/status`] = TASK_STATUS.IN_PROGRESS;
  updates[`drivers/${driverId}/status`] = DRIVER_STATUS.EN_ROUTE_DELIVERY;
  await update(ref(db), updates);
}

/**
 * Complete a task. For DELIVERY tasks: marks order delivered, transitions driver state (see
 * buildCompleteTaskUpdates). With stacking support: if the driver has another delivery task in 'accepted'
 * state queued behind this one, they keep delivering; only when ALL deliveries are done do they return.
 */
export async function completeTask(driverId, taskId) {
  const taskSnap = await get(ref(db, `tasks/${taskId}`));
  const task = taskSnap.val();
  // V-6 lost-acknowledgement (#432-2, Codex #445 P1-1): check DURABLE attribution BEFORE building/submitting the
  // batch. A delivered/completed order already attributed to THIS driver means the completion landed — a retry
  // returns with ZERO writes (never re-publishing optimistic timestamps, never re-running the write-once-same-value
  // batch that the harness showed can succeed). The oid comes from the task, or from the `{oid}_delivery` task id
  // once the server deleted both legs on the delivered edge (the task-gone retry).
  const oid = (task && task.order_id) || orderIdFromTaskId(taskId);
  if (oid && isDeliveredByMe((await get(ref(db, `orders/${oid}`))).val(), driverId)) return;
  if (!task) throw new Error('Esta tarea ya no existe');
  if (task.status === TASK_STATUS.CANCELLED) throw new Error('Este pedido fue cancelado');
  // Only a delivery needs the stacking scan over /tasks.
  let allTasks = {};
  if (task.type === TASK_TYPE.DELIVERY) {
    allTasks = (await get(ownTasksQuery(driverId))).val() || {};   // §4: own-assignment query (delivery scan own-filters → zero-diff)
  }
  const updates = buildCompleteTaskUpdates({ driverId, taskId, task, allTasks, now: serverTimestamp() });
  try {
    await update(ref(db), updates);
  } catch (e) {
    // V-6 lost-ack RACE guard (Codex #445 P1-1 "retain the post-denial check"): a completion that landed in the
    // window between the pre-build read above and this write makes the write-once delivered_by_driver_uid rule DENY
    // the batch. If the order is now delivered by THIS driver, the retry is the idempotent success it is → NO write.
    // Otherwise rethrow (a genuine denial / revocation / dual-role, which the caller already disambiguates).
    if (isPermissionDenied(e) && isDeliveredByMe((await get(ref(db, `orders/${task.order_id}`))).val(), driverId)) return;
    throw e;
  }
}

// ============================================================
// DISPATCHER OPERATIONS
// ============================================================

export function subscribeToDrivers(callback) {
  const driversRef = ref(db, 'drivers');
  return onValue(driversRef, (snap) => callback(snap.val() || {}));
}

export function subscribeToTasks(callback) {
  const tasksRef = ref(db, 'tasks');
  return onValue(tasksRef, (snap) => callback(snap.val() || {}));
}

export function subscribeToOrders(callback) {
  const ordersRef = ref(db, 'orders');
  // Filter out non-live (e.g. unpaid pending_payment) orders centrally so no
  // reader ever shows an unpaid online order as a real order.
  return onValue(ordersRef, (snap) => callback(filterLiveOrders(snap.val() || {})));
}

// ============================================================
// F2 QUERY-RULES FEED — live wiring for the pure driver-feed controller
// ============================================================
// Builds the injected env from this module's Firebase handles and returns a STARTED feed. The UI supplies
// `emit` ({ onOrders, onTasks, onReadiness, onDriver }) and OWNS the returned disposer (§7). Reads:
//   tasks       — own-assignment query (index assigned_driver_id EXISTS)
//   orders/{oid}— per-order point listener; a PERMISSION_DENIED cancel = revocation (order left my scope)
//   orders      — the delivered-by UNION: two queries (delivered_by_driver_uid, delivered_by_uid)
//   drivers/{uid}— own record point listener (§8)
// Grants are BROAD today (zero-diff); narrowed to these exact shapes after fleet adoption (§11).
export const ownTasksQuery = (uid) => query(ref(db, 'tasks'), orderByChild('assigned_driver_id'), equalTo(uid));
const histField = (which) => (which === 'primary' ? 'delivered_by_driver_uid' : 'delivered_by_uid');
const ordersByDeliveredQuery = (which, uid) => query(ref(db, 'orders'), orderByChild(histField(which)), equalTo(uid));

export function createLiveDriverFeed(uid, emit) {
  const env = {
    emit,
    filterLiveOrders,
    subscribeOwnTasks(cb, onError) {
      return onValue(ownTasksQuery(uid), (s) => cb(s.val() || {}), (err) => { if (onError) onError(err); });
    },
    subscribeOrder(oid, cb, onRevoked, onError) {
      // PERMISSION_DENIED = revocation (order left my scope); any other error = a transient point failure → fail
      // closed via onError (the controller holds readiness + recovers on reconnect re-attach).
      return onValue(ref(db, `orders/${oid}`), (s) => cb(s.val()),
        (err) => { if (isPermissionDenied(err)) onRevoked(); else if (onError) onError(err); });
    },
    subscribeHistory(which, cb, onError) {
      return onValue(ordersByDeliveredQuery(which, uid), (s) => cb(s.val() || {}), (err) => onError(err));
    },
    // BC1 server-fresh reconcile: read the ORDER POINT path (no active listener after the handoff detaches it →
    // a real network read, NOT the empty history-query cache), then check attribution directly.
    reconcileOrderOnce(oid) {
      return get(ref(db, `orders/${oid}`)).then((s) => {
        const value = s.val();
        const keep = !!(value && (value.delivered_by_driver_uid === uid || value.delivered_by_uid === uid));
        return { value, keep };
      }).catch((err) => {
        // Under the narrowed rules, an order with NO task leg AND not attributed to me is DENIED → that denial IS
        // authoritative "not mine" → keep:false (remove it). Only a TRANSIENT error rejects → the controller then
        // fails closed + retries the handoff (never undercounts on a transient).
        if (isPermissionDenied(err)) return { value: null, keep: false };
        throw err;
      });
    },
    subscribeOwnDriver(cb, onError) {
      return onValue(ref(db, `drivers/${uid}`), (s) => cb(s.val()), (err) => { if (onError) onError(err); });
    },
    onReconnect,
  };
  const feed = makeDriverFeed(env);
  feed.start();
  return feed;
}

/**
 * Dispatcher alerts: things the dispatcher needs to be notified about
 * (e.g., auto-assign couldn't find a driver). Each alert is a record
 * under /dispatcher_alerts/{alertId} that the dispatcher renders as a
 * banner + sound. Dispatcher calls dismissDispatcherAlert(alertId) to
 * clear it.
 */
export function subscribeToDispatcherAlerts(callback) {
  const alertsRef = ref(db, 'dispatcher_alerts');
  return onValue(alertsRef, (snap) => callback(snap.val() || {}));
}

export async function dismissDispatcherAlert(alertId) {
  await remove(ref(db, `dispatcher_alerts/${alertId}`));
}

/**
 * Customer WhatsApp messages received but not auto-handled by the classifier.
 * Logged by the onIncomingWhatsApp Cloud Function under /incoming_messages.
 * The dispatcher subscribes here to surface unhandled customer messages
 * (e.g., free-form questions, complaints) and can mark them handled once
 * they've replied (typically via WhatsApp Web).
 *
 * Each record looks like:
 *   {
 *     from: '50494738243',          // phone, no @c.us suffix
 *     body: 'do you have calzones?',// raw message body
 *     time: 1777914372,             // unix epoch seconds (from UltraMsg)
 *     received_at: 1777914372263,   // ms epoch (server timestamp)
 *     handled: false,               // flipped to true when dispatcher acknowledges
 *     intent: 'UNHANDLED' | 'non-chat',
 *     handled_at: ...,              // ms epoch, set when marked handled
 *     handled_by: 'uid'             // dispatcher UID who handled it
 *   }
 */
export function subscribeToIncomingMessages(callback) {
  const msgsRef = ref(db, 'incoming_messages');
  return onValue(msgsRef, (snap) => callback(snap.val() || {}));
}

export async function markMessageHandled(msgId, dispatcherUid) {
  await update(ref(db, `incoming_messages/${msgId}`), {
    handled: true,
    handled_at: Date.now(),
    handled_by: dispatcherUid || 'unknown'
  });
}

export async function markMessageUnhandled(msgId) {
  await update(ref(db, `incoming_messages/${msgId}`), {
    handled: false,
    handled_at: null,
    handled_by: null
  });
}

/**
 * Auto-assignment global toggle. When false, the autoAssignOnOrderCreate
 * Cloud Function still fires but bails immediately, leaving orders in
 * SIN ASIGNAR for manual handling. Defaults to TRUE if unset.
 */
export async function getAutoAssignEnabled() {
  const snap = await get(ref(db, 'config/auto_assign_enabled'));
  const val = snap.val();
  return val !== false;  // default ON
}

export async function setAutoAssignEnabled(enabled) {
  await set(ref(db, 'config/auto_assign_enabled'), !!enabled);
}

export function subscribeToAutoAssignEnabled(callback) {
  return onValue(ref(db, 'config/auto_assign_enabled'), (snap) => {
    const val = snap.val();
    callback(val !== false);  // default ON
  });
}

// ⚠️ DEV / TEST-HARNESS ONLY — NOT part of the production dispatch flow. Assigns a SINGLE task directly,
// bypassing the delivery-CAS mutual-exclusion discipline (claimDelivery / assignOrderToDriver / reassignOrder).
// The only caller is xpizza-reference/test-harness.html; production order assignment goes through
// assignOrderToDriver + reassignOrder. Same disposition as the dead createOrderWithTasks — do NOT wire this
// into any live app without giving it the same CAS-claim guard the other writers have.
export async function assignTask(taskId, driverId) {
  const updates = {};
  updates[`tasks/${taskId}/assigned_driver_id`] = driverId;
  updates[`tasks/${taskId}/status`] = TASK_STATUS.ASSIGNED;
  updates[`tasks/${taskId}/assigned_at`] = serverTimestamp();
  updates[`tasks/${taskId}/assignment_deadline`] = Date.now() + ACCEPT_TIMEOUT_MS;
  updates[`tasks/${taskId}/assignment_attempts`] = 1;
  await update(ref(db), updates);
}

/**
 * Assign both pickup + delivery tasks of an order to a driver in one atomic write.
 *
 * If the driver already has an active accepted/in-progress order, this is a STACK:
 * the new task is marked 'accepted' immediately (skipping the swipe-to-accept
 * step), since the driver implicitly accepted by accepting the prior order.
 * Otherwise it's a normal assignment with the 60s acceptance window.
 *
 * Manual assignments via dispatcher follow the same rules as auto-assignments.
 *
 * @param allTasks Optional snapshot of all tasks. If provided, used to detect
 *                 stacking. If omitted, this function does a fresh read to check.
 */
// null-first-safe compare-and-set for a leaf (mirrors the server xpizza-functions/claim-delivery.js
// casAssign). RTDB — including the browser modular SDK — calls the transaction fn with a SPECULATIVE null
// FIRST when the leaf isn't locally cached; returning `undefined` there aborts the transaction before the
// server round-trip, so `cur === nonNull ? x : undefined` silently no-ops. Never abort on a null cur (return
// null → RTDB rejects + retries with the real value), abort ONLY on a real non-null mismatch. The dispatch's
// persistent onValue('/tasks') currently keeps these leaves cached (so null-first rarely fires), but relying
// on that is a latent coupling — this makes reassign/rollback correct regardless.
function casAssign(expected, target) {
  return (cur) => {
    if (cur === expected) return target;
    if (cur === null) return null;   // speculative-or-genuine null → no-op / retry, NOT an abort
    return undefined;                // real, non-null mismatch → abort
  };
}

export async function assignOrderToDriver(orderId, driverId, allTasks = null) {
  // S2 same-hub stacking: force-accept (direct 'accepted', no swipe/timeout) ONLY when the driver
  // already has an accepted/in-progress order at the SAME restaurant hub as this new order. A cross-hub
  // manual assign stays 'assigned' (swipe-to-accept) — never force-accepted. Hub resolver mirrors
  // driver-ingest/stacking-helpers (X_PIZZA_HUB == seed to full precision; 1e-6 epsilon): legacy no-hub
  // x_pizza → X. Pizza fallback (unchanged); known non-x_pizza with a bad hub → null (fail-closed).
  if (!allTasks) {
    const tasksSnap = await get(ref(db, 'tasks'));
    allTasks = tasksSnap.val() || {};
  }
  const HUB_EPS = 1e-6;
  const ALLOWED_HUBS = { x_pizza: { lat: 15.507489753573818, lng: -88.0398486953722 }, la_musa: { lat: 15.50414, lng: -88.03848 } };
  const coordsMatch = (h, lat, lng) => typeof lat === 'number' && typeof lng === 'number' && Math.abs(lat - h.lat) < HUB_EPS && Math.abs(lng - h.lng) < HUB_EPS;
  const resolvePickupHub = (pk) => {
    if (!pk) return null;
    const rid = pk.restaurant_id, lat = pk.destination_lat, lng = pk.destination_lng;
    const numeric = typeof lat === 'number' && typeof lng === 'number';
    if (rid == null || rid === 'x_pizza') return numeric ? (coordsMatch(ALLOWED_HUBS.x_pizza, lat, lng) ? { lat, lng } : null) : { lat: ALLOWED_HUBS.x_pizza.lat, lng: ALLOWED_HUBS.x_pizza.lng };
    const canon = ALLOWED_HUBS[rid];
    return (canon && numeric && coordsMatch(canon, lat, lng)) ? { lat, lng } : null;
  };
  const newHub = resolvePickupHub(allTasks[`${orderId}_pickup`]);
  let isStacked = false;
  for (const t of Object.values(allTasks)) {
    if (!t || t.assigned_driver_id !== driverId) continue;
    if (t.status !== TASK_STATUS.ACCEPTED && t.status !== TASK_STATUS.IN_PROGRESS) continue;
    const h = resolvePickupHub(allTasks[`${t.order_id}_pickup`]);
    if (newHub && h && Math.abs(newHub.lat - h.lat) < HUB_EPS && Math.abs(newHub.lng - h.lng) < HUB_EPS) { isStacked = true; break; }
  }

  const pickupTaskId = `${orderId}_pickup`;
  const deliveryTaskId = `${orderId}_delivery`;

  // S3b race guard: atomically CAS-claim the DELIVERY task's assigned_driver_id — the same field the
  // S3 sweeper and SIN ASIGNAR use — so a manual assign cannot race the sweeper or another dispatcher.
  // Fail GRACEFULLY (no throw) if the order was already taken; the dispatch UI (S3c) surfaces "ya asignada".
  const claim = await runTransaction(ref(db, `tasks/${deliveryTaskId}/assigned_driver_id`), (cur) => (cur == null ? driverId : undefined));
  if (!claim.committed || claim.snapshot.val() !== driverId) {
    return { ok: false, reason: 'already_assigned' };
  }
  const claimTime = Date.now();
  // S3e (gate finding 1): guard the ENTIRE post-CAS section — the pickup read, the pickup-taken rollback,
  // the build, and the final write. A throw ANYWHERE here (e.g. the get() rejects) would otherwise strand
  // the delivery claim (hidden from SIN ASIGNAR, no armed timer). On any failure we best-effort roll the
  // claim back; if the rollback ITSELF throws we still return {ok:false} rather than silently stranding
  // (the server sweeper's self-heal is the last-resort net for a truly stuck claim).
  const rollbackClaim = async () => {
    // Clear the self-heal marker BEFORE nulling our claim (non-atomic; order is load-bearing, same as the
    // server heal): a null delivery must never carry a stale marker for a future re-claim to inherit. If we
    // die between, the claim stays (non-null → not re-claimable, its null-claims abort) and the sweeper
    // re-marks/re-heals it next cycle.
    await update(ref(db), { [`tasks/${deliveryTaskId}/half_claim_since`]: null });
    return runTransaction(ref(db, `tasks/${deliveryTaskId}/assigned_driver_id`), casAssign(driverId, null));
  };
  try {
    // Defensive both-unassigned guard: if the pickup is already held by another driver, roll back + bail.
    const pk = (await get(ref(db, `tasks/${pickupTaskId}/assigned_driver_id`))).val();
    if (pk != null && pk !== driverId) {
      await rollbackClaim();
      return { ok: false, reason: 'pickup_taken' };
    }

    const updates = {};
    if (isStacked) {
      // Stacked: mark accepted directly, no countdown / timeout
      for (const tid of [pickupTaskId, deliveryTaskId]) {
        updates[`tasks/${tid}/assigned_driver_id`] = driverId;
        updates[`tasks/${tid}/status`] = TASK_STATUS.ACCEPTED;
        updates[`tasks/${tid}/assigned_at`] = serverTimestamp();
        updates[`tasks/${tid}/accepted_at`] = serverTimestamp();
      }
    } else {
      // Normal: assigned status, deadline, attempts counter
      const deadline = Date.now() + ACCEPT_TIMEOUT_MS;
      for (const tid of [pickupTaskId, deliveryTaskId]) {
        updates[`tasks/${tid}/assigned_driver_id`] = driverId;
        updates[`tasks/${tid}/status`] = TASK_STATUS.ASSIGNED;
        updates[`tasks/${tid}/assigned_at`] = serverTimestamp();
        updates[`tasks/${tid}/assignment_deadline`] = deadline;
        updates[`tasks/${tid}/assignment_attempts`] = 1;
      }
    }
    // S3f (gate finding B): clear the self-heal marker on finalize (mirrors the server buildAssignmentUpdates).
    updates[`tasks/${deliveryTaskId}/half_claim_since`] = null;
    // Stalled-tab guard (S3g): if this client froze/stalled past the server's self-heal window (the sweeper's
    // HALF_CLAIM_STALE_MS = 120s) since claiming, the heal may have rolled our claim back and the order been
    // reassigned. A resumed frozen tab runs this check BEFORE its write, so it aborts instead of clobbering the
    // new assignment. 90s < 120s leaves margin; rollbackClaim is CAS-guarded (only nulls if still ours).
    if (Date.now() - claimTime >= 90 * 1000) {
      await rollbackClaim();
      return { ok: false, reason: 'claim_stale' };
    }
    await update(ref(db), updates);
    return { ok: true, stacked: isStacked };
  } catch (e) {
    // Any throw after the claim (pickup read, rollback, or the write) — best-effort un-strand, surface fail.
    try { await rollbackClaim(); } catch (_) { /* sweeper self-heal is the last resort */ }
    return { ok: false, reason: 'write_failed' };
  }
}

/**
 * Reassign an order to a different driver. Cleans up the old driver's
 * current_task_id if it pointed to this order, and resets task statuses
 * so the new driver has to accept fresh. Resets the timeout deadline + attempts
 * counter — manual reassign by dispatcher is treated as a fresh attempt.
 */
export async function reassignOrder(orderId, newDriverId, expectedFromDriver) {
  const pickupTaskId = `${orderId}_pickup`;
  const deliveryTaskId = `${orderId}_delivery`;
  const pickupSnap = await get(ref(db, `tasks/${pickupTaskId}`));
  const pickup = pickupSnap.val();
  if (!pickup) throw new Error(`Order ${orderId} not found`);

  // S3n: CAS the delivery field against the driver the PICKER CAPTURED AT OPEN-TIME (expectedFromDriver),
  // NOT a fresh click-time read. This closes the stale-picker-view window: if the order moved (sweeper /
  // timeout monitor / another dispatcher) between the picker opening and this click, cur !== expectedFrom-
  // Driver → the claim aborts → {ok:false} instead of clobbering the driver it moved to. (The CAS alone
  // only covered the read→transaction window; the picker-open→click window needed the captured value.) The
  // fresh-pickup fallback preserves the old behavior for any caller that doesn't capture. oldDriverId — the
  // driver we CAS-confirmed we moved away FROM — is also whose current_task_id/status we clean up below.
  const oldDriverId = expectedFromDriver !== undefined ? (expectedFromDriver ?? null) : (pickup.assigned_driver_id ?? null);
  const claim = await runTransaction(ref(db, `tasks/${deliveryTaskId}/assigned_driver_id`), casAssign(oldDriverId, newDriverId));
  if (!claim.committed || claim.snapshot.val() !== newDriverId) {
    return { ok: false, reason: 'already_assigned' };
  }
  const claimTime = Date.now();
  const rollbackClaim = async () => {
    // Clear the self-heal marker BEFORE restoring the old driver (invariant: clear before every
    // null-transition — for the degenerate oldDriver=null reassign this restore IS a null-transition; ruling
    // 2). CAS so we only touch our own claim.
    await update(ref(db), { [`tasks/${deliveryTaskId}/half_claim_since`]: null });
    return runTransaction(ref(db, `tasks/${deliveryTaskId}/assigned_driver_id`), casAssign(newDriverId, oldDriverId));
  };

  // S3f (gate finding C): guard the ENTIRE post-CAS section — the build (serverTimestamp) AND the I/O
  // (old-driver read + write). A throw anywhere here would otherwise strand the delivery claim.
  try {
    const deadline = Date.now() + ACCEPT_TIMEOUT_MS;

    const updates = {};
    // Reset both tasks to assigned, clear acceptance timestamps
    updates[`tasks/${pickupTaskId}/assigned_driver_id`] = newDriverId;
    updates[`tasks/${pickupTaskId}/status`] = TASK_STATUS.ASSIGNED;
    updates[`tasks/${pickupTaskId}/assigned_at`] = serverTimestamp();
    updates[`tasks/${pickupTaskId}/accepted_at`] = null;
    updates[`tasks/${pickupTaskId}/assignment_deadline`] = deadline;
    updates[`tasks/${pickupTaskId}/assignment_attempts`] = 1;
    updates[`tasks/${deliveryTaskId}/assigned_driver_id`] = newDriverId;
    updates[`tasks/${deliveryTaskId}/status`] = TASK_STATUS.ASSIGNED;
    updates[`tasks/${deliveryTaskId}/assigned_at`] = serverTimestamp();
    updates[`tasks/${deliveryTaskId}/accepted_at`] = null;
    updates[`tasks/${deliveryTaskId}/assignment_deadline`] = deadline;
    updates[`tasks/${deliveryTaskId}/assignment_attempts`] = 1;
    // S3f (gate finding B): clear the self-heal marker on finalize (mirrors the server buildAssignmentUpdates).
    updates[`tasks/${deliveryTaskId}/half_claim_since`] = null;

    // If old driver was working this order, clear their current_task_id
    if (oldDriverId && oldDriverId !== newDriverId) {
      const oldDriverSnap = await get(ref(db, `drivers/${oldDriverId}`));
      const oldDriver = oldDriverSnap.val();
      if (oldDriver) {
        const wasWorkingThis = oldDriver.current_task_id === pickupTaskId ||
                               oldDriver.current_task_id === deliveryTaskId;
        if (wasWorkingThis) {
          updates[`drivers/${oldDriverId}/current_task_id`] = null;
          // Demote status if they were assigned/at_restaurant for this order
          if (oldDriver.status === DRIVER_STATUS.ASSIGNED ||
              oldDriver.status === DRIVER_STATUS.AT_RESTAURANT ||
              oldDriver.status === DRIVER_STATUS.EN_ROUTE_DELIVERY) {
            updates[`drivers/${oldDriverId}/status`] = DRIVER_STATUS.AVAILABLE;
          }
        }
      }
    }

    // Stalled-tab guard (S3g): abort if this client stalled past the server self-heal window (120s) since
    // claiming, so a resumed frozen tab can't clobber a heal-then-reassign. CAS rollback only if still ours.
    if (Date.now() - claimTime >= 90 * 1000) {
      try { await rollbackClaim(); } catch (_) {}
      return { ok: false, reason: 'claim_stale' };
    }
    await update(ref(db), updates);
    return { ok: true };
  } catch (e) {
    // Best-effort roll the delivery claim back to the old holder; if that throws too, still surface fail.
    try { await rollbackClaim(); } catch (_) { /* sweeper self-heal */ }
    return { ok: false, reason: 'write_failed' };
  }
}

/**
 * Cancel an order. Marks order + both tasks as cancelled. Clears the
 * assigned driver's current_task_id if they were working this order.
 */
// [RETIRED] cancelOrder — dead export, NO driver UI ever called it (owner policy 2026-07-04: drivers do not
// cancel orders). Removed with the dashboard/dispatch client cancels so no surface writes an order
// cancellation to RTDB without refunding; dispatcher cancellation is the money-safe server endpoint.

/**
 * Driver taps "Recogí pedido" (picked up the bag at the restaurant).
 * Atomically: completes the pickup task, accepts the delivery task,
 * sets driver's current_task to the delivery task, marks order out_for_delivery.
 */
/**
 * Complete a pickup task. The driver swiped "I have the pizza" at the
 * restaurant. This:
 *   - Marks the pickup task COMPLETED
 *   - Promotes the linked delivery task to ACCEPTED (driver heads to customer)
 *   - Updates the order to OUT_FOR_DELIVERY, sets picked_up_at
 *   - Sets driver's current_task_id to the delivery
 *
 * If the driver has STACKED orders (additional accepted orders for them),
 * those pickups are ALSO completed in the same atomic write — driver
 * physically picked up all pizzas in one trip to the kitchen, so all stacked
 * pickups should transition together. The system tracks delivery-by-delivery
 * separately; the driver's getDriverOrders sort handles "what to deliver next."
 */
export async function pickupComplete(driverId, pickupTaskId) {
  const pickupSnap = await get(ref(db, `tasks/${pickupTaskId}`));
  const pickupTask = pickupSnap.val();
  if (!pickupTask) throw new Error(`Pickup task ${pickupTaskId} not found`);
  if (pickupTask.type !== TASK_TYPE.PICKUP) {
    throw new Error(`Task ${pickupTaskId} is not a pickup task`);
  }
  // Refuse if cancelled — driver should never mark a cancelled order as
  // picked up. Without this guard, swiping "Recogí pedido" on a cancelled
  // order would set the order to OUT_FOR_DELIVERY, undoing the cancellation.
  if (pickupTask.status === TASK_STATUS.CANCELLED) {
    throw new Error('Este pedido fue cancelado');
  }

  // Look for stacked pickups: other pending pickup tasks assigned to this
  // same driver. They get auto-completed in the same atomic write.
  const allTasksSnap = await get(ownTasksQuery(driverId));   // §4: own-assignment query (the scan own-filters → zero-diff)
  const allTasks = allTasksSnap.val() || {};
  const stackedPickupIds = [];
  for (const [tid, t] of Object.entries(allTasks)) {
    if (tid === pickupTaskId) continue;
    if (!t || t.assigned_driver_id !== driverId) continue;
    if (t.type !== TASK_TYPE.PICKUP) continue;
    // Only auto-complete pickups that are accepted but not yet completed
    if (t.status === TASK_STATUS.ACCEPTED || t.status === TASK_STATUS.IN_PROGRESS) {
      stackedPickupIds.push(tid);
    }
  }

  const deliveryTaskId = pickupTask.linked_task_id;
  const updates = {};

  // Complete the active pickup
  updates[`tasks/${pickupTaskId}/status`] = TASK_STATUS.COMPLETED;
  updates[`tasks/${pickupTaskId}/completed_at`] = serverTimestamp();
  updates[`tasks/${deliveryTaskId}/status`] = TASK_STATUS.ACCEPTED;
  updates[`tasks/${deliveryTaskId}/accepted_at`] = serverTimestamp();
  // current_task_id is set AFTER the stacked co-complete loop below (pickStackPointer): it names the lowest-stop_seq
  // delivery of the members taken in hand (the server's stop 1), else the swiped delivery (legacy).
  // The pickup swipe is what moves the driver to en_route — closes the order-
  // stacking window at the moment they leave with the pizza, independent of the
  // (background-fragile) geofence. See ADR 0004. The geofence exit transition
  // remains a redundant backstop for PWA/foreground.
  updates[`drivers/${driverId}/status`] = DRIVER_STATUS.EN_ROUTE_DELIVERY;

  if (pickupTask.order_id) {
    updates[`orders/${pickupTask.order_id}/status`] = ORDER_STATUS.OUT_FOR_DELIVERY;
    updates[`orders/${pickupTask.order_id}/picked_up_at`] = serverTimestamp();
  }

  // Auto-complete stacked pickups + promote their delivery tasks
  const coCompletedDeliveryIds = [];
  for (const stackedPickupId of stackedPickupIds) {
    const stackedPickup = allTasks[stackedPickupId];
    const stackedDeliveryId = stackedPickup.linked_task_id;
    updates[`tasks/${stackedPickupId}/status`] = TASK_STATUS.COMPLETED;
    updates[`tasks/${stackedPickupId}/completed_at`] = serverTimestamp();
    if (stackedDeliveryId) {
      updates[`tasks/${stackedDeliveryId}/status`] = TASK_STATUS.ACCEPTED;
      coCompletedDeliveryIds.push(stackedDeliveryId);
      // Don't overwrite accepted_at if already set (it was set when stacked)
    }
    if (stackedPickup.order_id) {
      updates[`orders/${stackedPickup.order_id}/status`] = ORDER_STATUS.OUT_FOR_DELIVERY;
      updates[`orders/${stackedPickup.order_id}/picked_up_at`] = serverTimestamp();
    }
  }

  // The active stop = the lowest-stop_seq delivery among ALL the driver's still-actionable deliveries after this
  // batch (the server's stop 1) when they form a coherent stack — NOT just the ones picked up in this swipe. A
  // delivery picked up EARLIER (staggered pickups, or a repeat-swipe of stop 2) must be counted, else the pointer
  // could flip to the wrong stop (Codex r1 P1). Otherwise the swiped delivery (legacy). pickStackPointer gates on
  // the server validPair provenance rule, so stale/foreign stack metadata falls back to legacy.
  const inHandIds = new Set([deliveryTaskId, ...coCompletedDeliveryIds]);   // the swiped + co-completed become accepted here
  for (const [tid, t] of Object.entries(allTasks)) {
    if (t && t.assigned_driver_id === driverId && t.type === TASK_TYPE.DELIVERY
        && (t.status === TASK_STATUS.ACCEPTED || t.status === TASK_STATUS.IN_PROGRESS)) inHandIds.add(tid);
  }
  const inHand = [...inHandIds].map((id) => ({ id, task: allTasks[id] }));
  updates[`drivers/${driverId}/current_task_id`] = pickStackPointer(inHand, deliveryTaskId);

  await update(ref(db), updates);
}

/**
 * Group a driver's tasks by order_id and compute the current phase for each.
 * Returns an array of { orderId, phase, pickupTask, deliveryTask, order } sorted
 * by which the driver should work on next.
 *
 * Phases:
 *   'awaiting_acceptance' — both tasks assigned, none accepted yet
 *   'pickup'              — pickup accepted/in_progress, delivery still waiting
 *   'delivery'            — pickup completed, delivery accepted/in_progress
 *   'completed'           — delivery completed (filtered out by default)
 */
export function getDriverOrders(driverId, allTasks, allOrders, includeCompleted = false) {
  const grouped = {};
  Object.entries(allTasks).forEach(([taskId, t]) => {
    if (t.assigned_driver_id !== driverId) return;
    if (!grouped[t.order_id]) grouped[t.order_id] = {};
    if (t.type === TASK_TYPE.PICKUP) grouped[t.order_id].pickup = { ...t, id: taskId };
    if (t.type === TASK_TYPE.DELIVERY) grouped[t.order_id].delivery = { ...t, id: taskId };
  });

  const result = [];
  for (const [orderId, pair] of Object.entries(grouped)) {
    const { pickup, delivery } = pair;
    if (!pickup || !delivery) continue; // skip malformed pairs

    // Skip cancelled orders — driver should never see them
    if (pickup.status === TASK_STATUS.CANCELLED || delivery.status === TASK_STATUS.CANCELLED) continue;

    let phase;
    if (delivery.status === TASK_STATUS.COMPLETED) phase = 'completed';
    else if (pickup.status === TASK_STATUS.COMPLETED) phase = 'delivery';
    else if (pickup.status === TASK_STATUS.ACCEPTED || pickup.status === TASK_STATUS.IN_PROGRESS) phase = 'pickup';
    else phase = 'awaiting_acceptance';

    if (phase === 'completed' && !includeCompleted) continue;

    result.push({
      orderId,
      phase,
      pickupTask: pickup,
      deliveryTask: delivery,
      order: allOrders[orderId] || null
    });
  }

  // Sort: in-progress orders first, then by the server's stop_seq (a coherent sequenced stack), else by created_at.
  const phaseRank = { delivery: 0, pickup: 1, awaiting_acceptance: 2, completed: 3 };
  // Sequence ONLY a coherent 2-stop DELIVERY stack: the whole delivery-phase set is EXACTLY one valid pair (server
  // validPair provenance — same stack_id/driver, ranks 1+2, no reassignment after the stack write). This is a
  // SET-LEVEL decision computed once, so the comparator is consistent/transitive (never a pairwise mix with a 3rd
  // order). Non-delivery phases, a non-coherent delivery set (3+ orders, partial/mismatched/stale metadata) → legacy
  // created_at. The server (sequencing/plan-stack) is the only writer of stop_seq/stack_id on tasks/{oid}_delivery;
  // flag-OFF writes none. (This whole block is mirrored verbatim into tracking/driver-orders.js by platform-core,
  // which imports validPair from the same byte-pinned rule.)
  const deliveryPhase = result.filter((o) => o.phase === 'delivery');
  const seqMode = deliveryPhase.length === 2 && validPair(deliveryPhase[0].deliveryTask, deliveryPhase[1].deliveryTask);
  result.sort((a, b) => {
    const r = phaseRank[a.phase] - phaseRank[b.phase];
    if (r !== 0) return r;
    if (seqMode && a.phase === 'delivery' && b.phase === 'delivery') return a.deliveryTask.stop_seq - b.deliveryTask.stop_seq;
    return (a.deliveryTask.created_at || 0) - (b.deliveryTask.created_at || 0);
  });

  return result;
}

/**
 * Atomically create an order with linked pickup + delivery tasks.
 * Mirrors the Onfleet two-task model.
 */
export async function createOrderWithTasks(order) {
  const orderId = order.order_id;
  const pickupTaskId = `${orderId}_pickup`;
  const deliveryTaskId = `${orderId}_delivery`;

  const updates = {};

  updates[`orders/${orderId}`] = {
    ...order,
    status: ORDER_STATUS.NEW,
    pickup_task_id: pickupTaskId,
    delivery_task_id: deliveryTaskId,
    created_at: serverTimestamp()
  };

  updates[`tasks/${pickupTaskId}`] = {
    order_id: orderId,
    restaurant_id: 'x_pizza',   // S1: dead/inert writer (x_pizza-hardcoded) — stamp for consistency (Codex-flagged surface)
    type: TASK_TYPE.PICKUP,
    status: TASK_STATUS.PENDING,
    assigned_driver_id: null,
    linked_task_id: deliveryTaskId,
    depends_on_task_id: null,
    destination_lat: RESTAURANT.lat,
    destination_lng: RESTAURANT.lng,
    destination_address: RESTAURANT.name,
    recipient_name: RESTAURANT.name,
    recipient_phone: RESTAURANT.phone,
    notes: order.items_text || '',
    created_at: serverTimestamp()
  };

  updates[`tasks/${deliveryTaskId}`] = {
    order_id: orderId,
    type: TASK_TYPE.DELIVERY,
    status: TASK_STATUS.PENDING,
    assigned_driver_id: null,
    linked_task_id: pickupTaskId,
    depends_on_task_id: pickupTaskId,
    destination_lat: order.lat,
    destination_lng: order.lng,
    destination_address: order.address_detected || '',
    address_details: order.address_details || '',
    recipient_name: order.customer_name,
    recipient_phone: order.customer_phone,
    payment_method: order.payment_method,
    total: order.total,
    notes: order.items_text || '',
    created_at: serverTimestamp()
  };

  await update(ref(db), updates);
  return { orderId, pickupTaskId, deliveryTaskId };
}

// ============================================================
// UTILITIES
// ============================================================

/**
 * Distance between two lat/lng points in meters.
 */
export function haversineDistance(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => deg * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
            Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function isStalePing(lastPingTimestamp, thresholdSeconds = STALE_PING_THRESHOLD_S) {
  if (!lastPingTimestamp) return true;
  return (Date.now() - lastPingTimestamp) / 1000 > thresholdSeconds;
}

export function formatStaleness(lastPingTimestamp) {
  if (!lastPingTimestamp) return 'never';
  const ageSec = Math.floor((Date.now() - lastPingTimestamp) / 1000);
  if (ageSec < 5) return 'live';
  if (ageSec < 60) return `${ageSec}s ago`;
  const ageMin = Math.floor(ageSec / 60);
  if (ageMin < 60) return `${ageMin}m ago`;
  return `${Math.floor(ageMin / 60)}h ago`;
}

export function formatStatus(status) {
  return {
    off_shift: 'Off shift',
    available: 'Available',
    assigned: 'Assigned',
    at_restaurant: 'At restaurant',
    en_route_delivery: 'En route',
    returning: 'Returning',
    on_break: 'On break'
  }[status] || status;
}
