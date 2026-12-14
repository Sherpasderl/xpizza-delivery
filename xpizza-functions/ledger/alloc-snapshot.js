'use strict';
// LEDGER S1 (PLAN-5f-ledger-shadow-s1-r3 §1, APPROVED 11-16) — the FROZEN allocation snapshot. The shadow ledger never reads money
// from orders/{id} (dispatchers can write it: database.rules.json orders/$order_id .write); it reads this private, create-once copy,
// which RIDES a write that already happens (no new await, read or round trip):
//   cash ASAP / held   → ledger_alloc/{orderId}, a path in the order's own multi-path update (index.js) — so the stored snapshot and the
//                         stored order always come from the same request (concurrent creates = the known, demoted cash create-once item)
//   hosted card        → `ledger` inside the exclusive payment_attempts/{aid} claim (pixelpay-hosted-charge.js)
//   SDK card           → `ledger` inside the payment_sdk/{orderId} record create (payments/sdk/coordinator.js)
// PURE and NON-THROWING: every value is normalized (required money → a safe integer or 0; optional → a safe integer or null; strings
// bounded and key-safe or null), the result is validated, and any throw yields the fixed valid FALLBACK (⇒ the ledger quarantines it),
// so an order write can never fail because of the snapshot. MODE is the server's own pricing decision — never called a channel:
//   'sdk' (placeSdkOrder forces the app marker server-side: trusted) | 'app' (entry_mode:'app' priced) | 'direct' (forms pricing).
// The client headers are kept only as EVIDENCE; a contradiction between them and the mode marks `mismatch` (only a hand-made request
// produces one) and the ledger quarantines the order.
const FALLBACK = Object.freeze({ v: 1, mode: 'unknown' });
// THE snapshot versions a reader may trust (S8b-L, advisor 12-04, rule 4): v1 (no lines) and v2 (+ the optional typed `lines`). EVERY
// reader of alloc.v asks THIS predicate — the projector, S3's evidence, S4's matcher — and no file compares alloc.v to a literal
// (guard: ledger/alloc-version.guard.test.js), so the next version is a one-line change here.
const ALLOC_VERSIONS = Object.freeze([1, 2]);
const allocVersionKnown = (v) => ALLOC_VERSIONS.includes(v);
const ALLOC_V = 2;   // what snapshotOf writes
const KEY_SAFE = /^[A-Za-z0-9._:-]{1,64}$/;
const APP_DEPLOYMENT = 'orders-app';

const keySafe = (x) => (typeof x === 'string' && KEY_SAFE.test(x) ? x : null);
const text = (x, max) => (typeof x === 'string' && x.length <= max ? x : null);
const req = (x) => (Number.isSafeInteger(x) ? x : 0);
const opt = (x) => (Number.isSafeInteger(x) ? x : null);
// created_at (Codex #110): the cash + hosted writers pass ServerValue.TIMESTAMP ({'.sv':'timestamp'}, index.js:1094/:1981). The snapshot
// carries that SAME sentinel (the same atomic write resolves it); the hosted claim swaps it for the committed order time
// (withCommittedCreatedAt). A positive safe integer is kept; anything else throws ⇒ the quarantined FALLBACK (never a silent 0).
const isServerTimestamp = (x) => !!x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length === 1 && x['.sv'] === 'timestamp';
function createdAtOf(x) {
  if (Number.isSafeInteger(x) && x > 0) return x;
  if (isServerTimestamp(x)) return { '.sv': 'timestamp' };
  throw new Error('ledger snapshot: created_at is neither a time nor the server-timestamp sentinel');
}

function modeOf({ sdk = false, body, clientHdr } = {}) {
  const h = clientHdr && typeof clientHdr === 'object' ? clientHdr : {};
  const evidence = { client_app: keySafe(h.app), client_deployment: keySafe(h.deployment) };
  if (sdk) return { mode: 'sdk', mismatch: false, evidence };
  const mode = require('../delivery/delivery-wire').isApp(body) ? 'app' : 'direct';
  const dep = evidence.client_deployment;
  const mismatch = mode === 'app' ? (dep !== null && dep !== APP_DEPLOYMENT) : dep === APP_DEPLOYMENT;
  return { mode, mismatch, evidence };
}

// the frozen offer — marketing/offer-price.js frozenOf's keys (+ the audience keys when present) MINUS the funder field, nothing else.
// chore/drop-funded-by-5f: WHO funds a discount is answered ONLY by offerFunder (the reconcile record decides an audience-'new' grant), so the
// ledger snapshot never records the order's frozen funder (marketing/offer-funder.guard keeps this file out of the funder's set)
function offerOf(o) {
  if (!o || typeof o !== 'object') return null;
  const out = { offer_id: keySafe(o.offer_id), rev: req(o.rev), type: keySafe(o.type), name: text(o.name, 80),
    discount_cents: req(o.discount_cents), waived_envio_cents: req(o.waived_envio_cents) };
  if (o.audience !== undefined) out.audience = keySafe(o.audience);
  if (o.audience_kind !== undefined) out.audience_kind = keySafe(o.audience_kind);
  return out;
}

// PAYOUTS S8b-L (PLAN r5 §2 R2): the ONE array the snapshot may hold — `lines`, typed and bounded; arrays stay refused everywhere else.
// Each line { qty: int 1..50, description: string ≤ 120 | null, line_gross_cents: safe int ≥ 0, item_key: string 1..120, comped?: true }.
// (item_key is the catalog key that priced the line: a name-keyed menu keys by the item name, so it is a bounded string, not KEY_SAFE.)
const MAX_ALLOC_LINES = 100;
const LINE_KEYS = new Set(['qty', 'description', 'line_gross_cents', 'item_key', 'comped']);
function validateLines(lines) {
  if (!Array.isArray(lines) || !lines.length || lines.length > MAX_ALLOC_LINES) throw new Error('ledger snapshot: lines shape');
  for (const l of lines) {
    if (!l || typeof l !== 'object' || Array.isArray(l) || Object.keys(l).some((k) => !LINE_KEYS.has(k))) throw new Error('ledger snapshot: line keys');
    if (!Number.isInteger(l.qty) || l.qty < 1 || l.qty > 50) throw new Error('ledger snapshot: line qty');
    if (!(l.description === null || (typeof l.description === 'string' && l.description.length <= 120))) throw new Error('ledger snapshot: line description');
    if (!Number.isSafeInteger(l.line_gross_cents) || l.line_gross_cents < 0) throw new Error('ledger snapshot: line gross');
    if (typeof l.item_key !== 'string' || !l.item_key || l.item_key.length > 120) throw new Error('ledger snapshot: line key');
    if (l.comped !== undefined && l.comped !== true) throw new Error('ledger snapshot: line comped');
  }
}

function validate(v, at = 'snapshot') {
  if (at === 'snapshot.created_at' && isServerTimestamp(v)) return;   // the one place the server-timestamp sentinel is allowed
  if (at === 'snapshot.lines') return validateLines(v);                // S8b-L: the one scoped array
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return;
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new Error(`ledger snapshot: ${at} is not finite`); return; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`ledger snapshot: ${at} is ${Array.isArray(v) ? 'an array' : typeof v}`);
  for (const [k, x] of Object.entries(v)) {
    if (!/^[A-Za-z0-9_]+$/.test(k)) throw new Error(`ledger snapshot: bad key ${at}.${k}`);
    validate(x, `${at}.${k}`);
  }
}

// record = the order record this request is writing (or the pending order record a card checkout charges); m = modeOf(...)
// lines (S8b-L, PLAN r5 §2 R3): built by the CALLER in its own try (ledger/alloc-lines.js linesFor) and attached here ONLY after the
// snapshot passed its own validation — a lines problem never makes the snapshot FALLBACK and never changes any other field
function snapshotOf(record, m, lines = null) {
  try {
    if (!record || typeof record !== 'object' || !m || typeof m !== 'object') return FALLBACK;
    const snap = {
      v: ALLOC_V, mode: m.mode === 'sdk' || m.mode === 'app' || m.mode === 'direct' ? m.mode : 'unknown', mismatch: m.mismatch === true,
      evidence: { client_app: keySafe(m.evidence && m.evidence.client_app), client_deployment: keySafe(m.evidence && m.evidence.client_deployment) },
      rid: keySafe(record.restaurant_id), created_at: createdAtOf(record.created_at), payment_method: keySafe(record.payment_method),
      order_type: keySafe(record.order_type), total_cents: req(record.total_cents),
      food: { subtotal_cents: req(record.subtotal_cents), tax_cents: req(record.tax_cents), desc_rebaja_cents: opt(record.desc_rebaja_cents) },
      envio: { delivery_cents: opt(record.delivery_cents), promo_discount_cents: opt(record.promo_discount_cents), delivery_discount_funder: keySafe(record.delivery_discount_funder) },
      tip_cents: opt(record.tip_cents),
      offer: offerOf(record.offer),
      reward_discount_cents: record.redemption && typeof record.redemption === 'object' ? opt(record.redemption.discount_cents) : null,
    };
    validate(snap);
    if (lines !== null && lines !== undefined) { try { validateLines(lines); snap.lines = lines; } catch (_) { /* lines absent; the snapshot stands */ } }
    return snap;
  } catch (_) {
    return FALLBACK;
  }
}

const allocPath = (orderId) => `ledger_alloc/${orderId}`;

// the hosted claim (a transaction — no server-value sentinel there): the committed order record's created_at, already in hand
function withCommittedCreatedAt(snap, committedAt) {
  if (!snap || typeof snap !== 'object' || !isServerTimestamp(snap.created_at)) return snap;
  return Number.isSafeInteger(committedAt) && committedAt > 0 ? { ...snap, created_at: committedAt } : FALLBACK;
}

module.exports = { ALLOC_V, ALLOC_VERSIONS, allocVersionKnown, MAX_ALLOC_LINES, validateLines, modeOf, snapshotOf, validate, allocPath, withCommittedCreatedAt, FALLBACK };
