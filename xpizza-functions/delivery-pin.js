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

const decide = (clientHdr, order, snapshot, cfg) => !!clientHdr && clientHdr.deployment === CAPP_DEPLOYMENT && !!order && order.order_type === 'delivery'
  && foodParts(snapshot || {}).food >= cfg.min_food_cents;

const pinEnforced = (cfg, rid) => !!cfg && (cfg.enforce_all === true || (!!cfg.enforce_rids && typeof rid === 'string' && cfg.enforce_rids[rid] === true));

async function issuePinIfAbsent(db, orderId, { owner_uid = null, now }) {
  const rec = { pin: String(crypto.randomInt(0, 10000)).padStart(4, '0'), issued_at: now, attempts: 0, seq: 0, ...(owner_uid ? { owner_uid } : {}) };
  const r = await db.ref(`delivery_pins/${orderId}`).transaction((cur) => (cur == null ? rec : undefined));
  return r.snapshot.val();
}

module.exports = { DEFAULT_MIN_FOOD_CENTS, DEFAULT_MAX_ATTEMPTS, CAPP_DEPLOYMENT, readPinConfig, decide, pinEnforced, issuePinIfAbsent };
