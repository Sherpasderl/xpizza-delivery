'use strict';
// V-6 delivery PIN on HIGH-VALUE orders (PLAN-capp-v6-gaps-r4 V-6; data model PLAN-delivery-pin-r1 §1). Server-only node
// delivery_pins/{orderId} = { pin, owner_uid?, issued_at, attempts, seq }; the setting platform_config/delivery_pin =
// { min_food_cents, max_attempts, enforce_all, enforce_rids: { [rid]: true } }.
//   readPinConfig   the setting; absent ⇒ the built-in default (the owner's policy); unreadable / malformed ⇒ the default + ONE code-only
//                   alert line (never «PIN on everything», never «no PIN»)
//   decide          capp DELIVERY orders only: the ledger's ONE food formula over the order's own snapshot ≥ min_food_cents
//   pinEnforced     THE selector the rules clause reads too (enforce_all OR enforce_rids[rid]); the parity cell pins them together
//   issuePinIfAbsent  create-if-absent: concurrent callers converge on the first record; nothing ever replaces a PIN
const crypto = require('crypto');
const { foodParts } = require('./food-total');

const DEFAULT_MIN_FOOD_CENTS = 150000;
const DEFAULT_MAX_ATTEMPTS = 5;
const CAPP_DEPLOYMENT = 'orders-app';   // = checkout-guest-lib CAPP_DEPLOYMENT (delivery-pin.test pins the equality)
const okCents = (x) => Number.isSafeInteger(x) && x >= 0;

async function readPinConfig(db) {
  let raw;
  try { raw = (await db.ref('platform_config/delivery_pin').once('value')).val(); } catch (_) { return fallback('unreadable'); }
  if (raw == null) return { cfg: { min_food_cents: DEFAULT_MIN_FOOD_CENTS, max_attempts: DEFAULT_MAX_ATTEMPTS }, fallback: false };
  if (typeof raw !== 'object' || (raw.min_food_cents !== undefined && !okCents(raw.min_food_cents))) return fallback('malformed');
  return { cfg: { ...raw, min_food_cents: raw.min_food_cents === undefined ? DEFAULT_MIN_FOOD_CENTS : raw.min_food_cents, max_attempts: Number.isSafeInteger(raw.max_attempts) && raw.max_attempts > 0 ? raw.max_attempts : DEFAULT_MAX_ATTEMPTS }, fallback: false };
}
function fallback(code) {
  try { console.warn('delivery_pin_config_fallback', code); } catch (_) { /* logging never blocks placement */ }
  return { cfg: { min_food_cents: DEFAULT_MIN_FOOD_CENTS, max_attempts: DEFAULT_MAX_ATTEMPTS }, fallback: true };
}

// THE decision, from the order's FROZEN ledger snapshot (ledger/alloc-snapshot.js: built in the placement's own write; it carries the
// client deployment + the order type): used at placement AND by the recovery re-run, so both always agree
const decide = (snapshot, cfg) => !!snapshot && typeof snapshot === 'object' && !!snapshot.evidence && snapshot.evidence.client_deployment === CAPP_DEPLOYMENT
  && snapshot.order_type === 'delivery' && foodParts(snapshot).food >= cfg.min_food_cents;

const pinEnforced = (cfg, rid) => !!cfg && (cfg.enforce_all === true || (!!cfg.enforce_rids && typeof rid === 'string' && cfg.enforce_rids[rid] === true));

const newPin = ({ owner_uid = null, now }) => ({ pin: String(crypto.randomInt(0, 10000)).padStart(4, '0'), issued_at: now, attempts: 0, seq: 0, ...(owner_uid ? { owner_uid } : {}) });
// r4.2 §1.4 (#436 P1-2): TERMINAL-SAFE issuance — refuse a terminal or ever-cancelled order; create-if-absent (never overwrites); then
// a POST-CHECK: an order that went terminal meanwhile gets its PIN purged (final) at once, and nothing is returned to show
const deadOrder = (o) => !o || FINAL_STATUSES.has(o.status) || o.cancelled_at != null;
async function issuePinIfAbsent(db, orderId, { owner_uid = null, now, checkOrder = true }) {
  if (checkOrder && deadOrder((await require('./lib/rtdb-gate').afterGets(db.ref(`orders/${orderId}`), (r) => r.once('value'))).val())) return null;
  const rec = newPin({ owner_uid, now });
  const r = await db.ref(`delivery_pins/${orderId}`).transaction((cur) => (cur == null ? rec : undefined));
  const got = r.snapshot.val();
  if (got && typeof got.pin === 'string' && !got.final) await db.ref(`delivery_pins_active/${orderId}`).set(got.pin);   // r4.2 §1.4: indexed BEFORE any caller returns it
  if (checkOrder) {
    const after = (await require('./lib/rtdb-gate').afterGets(db.ref(`orders/${orderId}`), (r) => r.once('value'))).val();
    if (deadOrder(after)) { await pinOnOrderStatus(db, orderId, after && FINAL_STATUSES.has(after.status) ? after.status : 'cancelled', now); return null; }
  }
  return r.snapshot.val();
}
// #436 P2-5: the decision is made ONCE and persisted — positive OR negative — with the policy that made it:
// delivery_pin_decisions/{oid} = { required, min_food_cents, policy_v, at } (create-if-absent). Absence = «not decided yet» (a lost
// issue), never «not required». delivery_pins/{oid} exists only when the decision is required (the rules read its existence).
async function decideOnce(db, orderId, snap, cfg, now) {
  const rec = { required: decide(snap, cfg), min_food_cents: cfg.min_food_cents, policy_v: Number.isSafeInteger(cfg.version) ? cfg.version : 0, at: now };
  const r = await db.ref(`delivery_pin_decisions/${orderId}`).transaction((cur) => (cur == null ? rec : undefined));
  return r.snapshot.val();
}
// #436 P1-1: each payment path's REAL frozen snapshot — ledger_alloc (cash) ⇒ the SDK record's ⇒ the active / single attempt's — by the
// ledger's own precedence (ledger/rebuild.js snapshotOf; never a guess)
async function frozenSnapshot(db, orderId) {
  const order = (await require('./lib/rtdb-gate').afterGets(db.ref(`orders/${orderId}`), (r) => r.once('value'))).val();
  const [alloc, sdk, attempts] = await Promise.all([
    db.ref(`ledger_alloc/${orderId}`).once('value').then((x) => x.val()),
    order && order.payment_flow === 'sdk_auth_v1' ? db.ref(`payment_sdk/${orderId}`).once('value').then((x) => x.val()) : null,
    db.ref('payment_attempts').orderByChild('order_id').equalTo(orderId).limitToFirst(20).once('value').then((x) => x.val() || {}),
  ]);
  return { order, snap: require('./ledger/rebuild').snapshotOf(alloc, sdk, order, attempts) };
}

// the PIN record the placement write carries (createOrder's own multi-path update) when the decision says so — else nothing
// createOrder: the decision (positive or negative) + the PIN ride the order's OWN multi-path update (a brand-new live order)
function placementPinUpdates(orderId, snapshot, cfg, { owner_uid = null, now }) {
  const required = decide(snapshot, cfg);
  const rec = required ? newPin({ owner_uid, now }) : null;
  const decision = { required, min_food_cents: cfg.min_food_cents, policy_v: Number.isSafeInteger(cfg.version) ? cfg.version : 0, at: now };
  return rec ? { [`delivery_pin_decisions/${orderId}`]: decision, [`delivery_pins/${orderId}`]: rec, [`delivery_pins_active/${orderId}`]: rec.pin } : { [`delivery_pin_decisions/${orderId}`]: decision };
}
// placement helpers: the setting is read ONLY for a capp delivery snapshot (every other order: zero added reads)
const cappDelivery = (snap) => !!snap && !!snap.evidence && snap.evidence.client_deployment === CAPP_DEPLOYMENT && snap.order_type === 'delivery';
async function pinUpdatesFor(db, orderId, snap, { owner_uid = null, now }) {
  if (!cappDelivery(snap)) return {};
  return placementPinUpdates(orderId, snap, (await readPinConfig(db)).cfg, { owner_uid, now });
}
// hosted / SDK (advisor 11-27, option 2): right after a successful acquire, from the SAME snapshot inputs; never fails the payment (a lost
// issue is recovered at read / verify by ensurePin)
async function pinAfterAcquire(db, orderId, record, mode, now) {
  try {
    const snap = require('./ledger/alloc-snapshot').snapshotOf(record, mode);
    if (!cappDelivery(snap)) return;
    const d = await decideOnce(db, orderId, snap, (await readPinConfig(db)).cfg, now);
    if (d && d.required) await issuePinIfAbsent(db, orderId, { owner_uid: record && typeof record.customer_uid === 'string' ? record.customer_uid : null, now });
  } catch (e) { try { console.error('delivery_pin_issue_failed', e && e.code ? e.code : 'error'); } catch (_) { /* never blocks */ } }
}
// RECOVERY (advisor 11-27): a lost issue (the hosted / SDK create-if-absent after the acquire) is re-run at read / verify time from the
// frozen snapshot — never a re-decision of an existing record. An ABSENT snapshot ⇒ not_required + a code-only alert (a delivery is
// never blocked on our own missing data).
async function ensurePin(db, orderId, now) {
  const cur = (await db.ref(`delivery_pins/${orderId}`).once('value')).val();
  if (cur) return cur;
  const stored = (await db.ref(`delivery_pin_decisions/${orderId}`).once('value')).val();
  if (stored && stored.required !== true) return null;   // decided ONCE: not required (never re-decided after a threshold change)
  const { order: ord, snap: fz } = await frozenSnapshot(db, orderId);
  if (stored && stored.required === true) return issuePinIfAbsent(db, orderId, { owner_uid: ord && typeof ord.customer_uid === 'string' ? ord.customer_uid : null, now });   // a lost issue of a decided PIN
  if (!fz) { try { console.warn('delivery_pin_snapshot_absent'); } catch (_) { /* never blocks */ } return null; }
  const d = await decideOnce(db, orderId, fz, (await readPinConfig(db)).cfg, now);
  if (!d || d.required !== true) return null;
  return issuePinIfAbsent(db, orderId, { owner_uid: ord && typeof ord.customer_uid === 'string' ? ord.customer_uid : null, now });
}

// ── the driver / Central cores (PLAN-delivery-pin-r1 §2.2–2.5; r4 state from the STORED decision + the selector). The caller is already
// authenticated (the endpoint checks the driver / dispatcher); these check the TASK ownership, the order, and decide in ONE transaction
// with its own event (an in-record outbox: never a decision without its event).
const FINAL = require('./sweep-pending').HEAL_TERMINAL_STATUSES;
const FINAL_STATUSES = FINAL;
const PIN_RE = /^\d{4}$/;
const REASONS = new Set(['no_contesta', 'sin_codigo', 'codigo_no_funciona', 'otro']);
const clampAttempts = (x) => (Number.isSafeInteger(x) && x >= 3 && x <= 10 ? x : DEFAULT_MAX_ATTEMPTS);
const res = (status, body) => ({ status, body });
const sameStr = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
// the order is live and the caller (or, for Central, SOMEONE) is the current delivery task owner
async function taskCtx(db, orderId) {
  const [task, order, c] = await Promise.all([db.ref(`tasks/${orderId}_delivery`).once('value').then((x) => x.val()), db.ref(`orders/${orderId}`).once('value').then((x) => x.val()), readPinConfig(db)]);
  if (!order || FINAL.has(order.status)) return { refuse: res(409, { ok: false, reason: 'order_final' }) };
  const live = !!task && typeof task.assigned_driver_id === 'string' && (task.status === 'accepted' || task.status === 'in_progress');
  return { task: live ? task : null, rid: order.restaurant_id, cfg: c.cfg };
}
// r4.2 §2.2: UID-only clearance (the rules read cleared.for_driver + cleared.at; a task's assigned_at is driver-writable, never trusted)
const cleared = (cur, uid) => !!cur.cleared && cur.cleared.for_driver === uid && typeof cur.cleared.at === 'number';
const withEvent = (cur, ev) => { const seq = (Number.isSafeInteger(cur.seq) ? cur.seq : 0) + 1; return { seq, events: { ...(cur.events || {}), [seq]: ev } }; };

async function verifyCore(db, { uid, orderId, pin, now }) {
  if (typeof pin !== 'string' || !PIN_RE.test(pin)) return res(400, { ok: false, reason: 'bad_pin' });
  const ctx = await taskCtx(db, orderId); if (ctx.refuse) return ctx.refuse;
  if (!ctx.task || ctx.task.assigned_driver_id !== uid) return res(403, { ok: false, reason: 'not_task_owner' });
  await ensurePin(db, orderId, now);
  const max = clampAttempts(ctx.cfg.max_attempts); let out = res(409, { ok: false, reason: 'not_required' });
  await db.ref(`delivery_pins/${orderId}`).transaction((cur) => {
    if (cur === null) { out = res(409, { ok: false, reason: 'not_required' }); return null; }
    if (!cur || typeof cur !== 'object' || typeof cur.pin !== 'string') { out = res(409, { ok: false, reason: 'not_required' }); return undefined; }
    if (cleared(cur, uid)) { out = res(200, { ok: true, state: 'cleared' }); return undefined; }
    if (cur.locked_at != null) { out = res(423, { ok: false, reason: 'locked' }); return undefined; }
    if (sameStr(cur.pin, pin)) {
      out = res(200, { ok: true, state: 'cleared' });
      return { ...cur, cleared: { via: 'pin', for_driver: uid, by: uid, at: now }, ...withEvent(cur, { kind: 'verified', by: uid, at: now }) };
    }
    const attempts = (Number.isSafeInteger(cur.attempts) ? cur.attempts : 0) + 1; const locked = attempts >= max;
    out = locked ? res(423, { ok: false, reason: 'locked' }) : res(422, { ok: false, reason: 'pin_mismatch', attempts_left: max - attempts });
    return { ...cur, attempts, ...(locked ? { locked_at: now } : {}), ...withEvent(cur, { kind: locked ? 'locked' : 'miss', by: uid, at: now, attempts }) };
  });
  return out;
}

async function stateCore(db, { uid, orderId, now = Date.now() }) {
  const ctx = await taskCtx(db, orderId); if (ctx.refuse) return ctx.refuse;
  if (!ctx.task || ctx.task.assigned_driver_id !== uid) return res(403, { ok: false, reason: 'not_task_owner' });
  const cur = await ensurePin(db, orderId, now);
  if (!cur || typeof cur !== 'object') return res(200, { ok: true, state: 'not_required' });
  if (!pinEnforced(ctx.cfg, ctx.rid)) return res(200, { ok: true, state: 'bypassed' });
  if (cleared(cur, uid)) return res(200, { ok: true, state: 'cleared', ...(cur.cleared.via === 'override' ? { override: { at: cur.cleared.at, reason: cur.cleared.reason } } : {}) });
  if (cur.locked_at != null) return res(200, { ok: true, state: 'locked' });
  return res(200, { ok: true, state: 'open', attempts_left: clampAttempts(ctx.cfg.max_attempts) - (Number.isSafeInteger(cur.attempts) ? cur.attempts : 0) });
}

async function overrideCore(db, { by, orderId, reason, note = '', now }) {
  const nt = typeof note === 'string' ? note.trim() : '';
  if (!REASONS.has(reason) || nt.length > 140 || (reason === 'otro' && !nt)) return res(400, { ok: false, reason: 'bad_request' });
  const ctx = await taskCtx(db, orderId); if (ctx.refuse) return ctx.refuse;
  if (!ctx.task) return res(409, { ok: false, reason: 'no_assigned_driver' });
  await ensurePin(db, orderId, now);
  let out = res(409, { ok: false, reason: 'not_required' });
  await db.ref(`delivery_pins/${orderId}`).transaction((cur) => {
    if (cur === null) return null;
    if (!cur || typeof cur !== 'object') return undefined;
    out = res(200, { ok: true, state: 'cleared' });
    return { ...cur, cleared: { via: 'override', for_driver: ctx.task.assigned_driver_id, by, at: now, reason, ...(nt ? { note: nt } : {}) }, ...withEvent(cur, { kind: 'override', by, at: now, reason, ...(nt ? { note: nt } : {}), for_driver: ctx.task.assigned_driver_id }) };
  });
  return out;
}

// r4.2 §2.5 the PROJECTOR (an onValueWritten trigger on delivery_pins/{oid}; idempotent, desired-state): every event → its immutable audit
// row delivery_pin_audit/{oid}/{seq} (create-if-absent); the pin_locked alert exists exactly while the record is locked, not cleared, not
// final; the active index holds the PIN exactly while it is live (the inbound redaction reads it)
async function projectPin(db, orderId) {
  const cur = (await db.ref(`delivery_pins/${orderId}`).once('value')).val();
  const evs = cur && cur.events && typeof cur.events === 'object' ? cur.events : {};
  for (const [seq, ev] of Object.entries(evs)) await db.ref(`delivery_pin_audit/${orderId}/${seq}`).transaction((x) => (x == null ? ev : undefined));
  const live = !!cur && typeof cur.pin === 'string' && !cur.final && !cur.retired;
  const locked = live && cur.locked_at != null && !cur.cleared;
  await Promise.all([
    locked ? db.ref(`dispatcher_alerts/pin_locked_${orderId}`).set({ type: 'pin_locked', order_id: orderId, at: cur.locked_at }) : db.ref(`dispatcher_alerts/pin_locked_${orderId}`).remove(),
    live ? db.ref(`delivery_pins_active/${orderId}`).set(cur.pin) : db.ref(`delivery_pins_active/${orderId}`).remove(),
  ]);
}
// terminal: the PIN VALUE is purged; the decision (final), the clearance and the audit events stay (r4 §P.3 server purge)
async function pinOnOrderStatus(db, orderId, status, now) {
  if (!FINAL.has(status)) return;
  await db.ref(`delivery_pins/${orderId}`).transaction((cur) => {
    if (cur === null) return null;
    if (!cur || typeof cur !== 'object' || (cur.final && cur.pin === undefined)) return undefined;
    const { pin: _gone, ...rest } = cur; return { ...rest, final: status, final_at: now };
  });
  await db.ref(`delivery_pins_active/${orderId}`).remove();
}

module.exports = { projectPin, decideOnce, frozenSnapshot, pinUpdatesFor, pinAfterAcquire, placementPinUpdates, ensurePin, verifyCore, stateCore, overrideCore, pinOnOrderStatus, DEFAULT_MIN_FOOD_CENTS, DEFAULT_MAX_ATTEMPTS, CAPP_DEPLOYMENT, readPinConfig, decide, pinEnforced, issuePinIfAbsent };
