'use strict';
// POST recoverOrderAccess (PLAN-sdk-d4-r4 S5, r3 #9, r4) — a guest who lost the checkout ticket finds their order again.
//   { order_id }        ⇒ a WhatsApp code to the ORDER's stored verified phone (never one the caller supplies); the same answer
//                         whether the order exists, is a member's or a guest's (no existence oracle)
//   { order_id, code }  ⇒ { order_ticket }: 30 minutes, status / cancel of THAT order only (order_access_tickets/{sha256});
//                         never a checkout ticket, so never a placement
// The request is UNIFORM (Codex build r5): the caller-keyed otp_ip budget + ONE create-once sdk_recovery_queue entry, nothing else.
// The background processor reads the target, spends the recovery's OWN recovery_phone_budget (never checkout's otp_budget), and
// sends through the existing sendPlatformOtp with the REAL isSendConfirmed. A 5-minute single-use code, 5 attempts. The sender
// (one secret, SDK_OTP_SENDER) is checked BEFORE any reservation.
// The template is owner-approved copy (OWNER 11-11). Configuration never comes from the plain environment.
const crypto = require('crypto');
const G = require('../../checkout-guest-lib');
const { sendPlatformOtp, platformSenderConfigured } = require('../../checkout-otp');
const RECOVERY_OTP_TEMPLATE = 'El código para ver tu pedido en Sherpa es {code}. Vence en 5 minutos.';
const RECOVERY_PAD = 'recovery_verify_pad';   // one always-present server-only node: the no-challenge verify's transaction target
const ORDER_TICKET_TTL_MS = 30 * 60 * 1000;
const CODE_RE = /^\d{6}$/;
const OK = Object.freeze({ ok: true });
// Codex S5 r5: every UNAUTHENTICATED answer is target-independent — the request answers the same 200 for an absent, a member's,
// a claimed or a guest order (a budget hit / an unconfirmed send is recorded internally, never surfaced); the verify answers ONE
// generic failure for wrong / expired / locked / absent / member. Only a CALLER-keyed limit (the IP budget) may answer 429.
const CODE_INVALID = Object.freeze({ status: 400, body: Object.freeze({ error: 'code_invalid' }) });
const suppressed = (reason) => { try { console.warn(`sdk_recovery_suppressed ${JSON.stringify({ reason })}`); } catch (_) { /* never decides */ } };
const ticketKey = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

function senderEnv(cfg) {
  const ok = !!cfg && typeof cfg.instance_id === 'string' && cfg.instance_id && typeof cfg.token === 'string' && cfg.token;
  return ok ? { ULTRAMSG_INSTANCE_ID_PLATFORM: cfg.instance_id, ULTRAMSG_TOKEN_PLATFORM: cfg.token, RECOVERY_OTP_TEMPLATE } : null;
}
// a GUEST target only: an order with customer_uid (a member's, or a guest order a member has CLAIMED) is never guest-recoverable
// PLAN-capp-v6-gaps-r4 §P.2 (#432-1): EVERY capp guest order carrying guest_verified (hosted ones carry it from the pending write, kept by
// materialize) — unclaimed and non-terminal; the SDK order ticket stays an sdk_auth_v1 thing (its endpoints are SDK-only)
const guestTarget = (order) => (order && !order.customer_uid && !require('../../sweep-pending').HEAL_TERMINAL_STATUSES.has(order.status) && order.guest_verified && typeof order.guest_verified.phone === 'string'
  && typeof order.guest_verified.phone_hash === 'string' ? { digits: order.guest_verified.phone, h: order.guest_verified.phone_hash, sdk: order.payment_flow === 'sdk_auth_v1', placedAt: order.created_at } : null);

async function recoverOrderAccessCore(deps, { ip, body } = {}) {
  const b = body || {};
  const orderId = b.order_id;
  if (typeof orderId !== 'string' || !G.ORDER_ID_RE.test(orderId)) return { status: 400, body: { error: 'bad_request' } };
  const OTP = deps.OTP || require('../../otp-lib');
  const wa = deps.whatsapp || require('../../whatsapp');
  const db = deps.db;
  const t = deps.clock();
  if (b.code === undefined) {
    // ── request a code: UNIFORM by design (Codex build r5) — the sender check, the CALLER-keyed IP budget, ONE create-once queue
    // write, then 200. No read of the target, no budget, no send here: the background processor does that work.
    const env = senderEnv(deps.senderConfig ? deps.senderConfig() : null);
    if (!env || !platformSenderConfigured(env, 'RECOVERY_OTP_TEMPLATE')) return { status: 503, body: { error: 'recovery_unavailable' } };   // target-independent
    const ipHash = crypto.createHash('sha256').update(String(ip || '')).digest('hex');
    const ipTx = await db.ref('otp_ip/' + ipHash).transaction((v) => OTP.ipReserve(v, t));
    if (!ipTx.committed) return { status: 429, body: { error: 'rate_limited', retry_in_s: 60 } };
    const id = crypto.randomBytes(16).toString('hex');
    try {
      await db.ref(`sdk_recovery_queue/${id}`).transaction((cur) => (cur == null ? { order_id: orderId, at: t } : undefined));   // create-once
    } catch (_) { return { status: 503, body: { error: 'recovery_unavailable' } }; }   // the ONE write's failure: target-independent
    return { status: 200, body: { ...OK } };
  }
  // ── verify the code ⇒ an order ticket ──
  if (typeof b.code !== 'string' || !CODE_RE.test(b.code)) return { status: CODE_INVALID.status, body: { ...CODE_INVALID.body } };
  // Codex S5b r1 (advisor ruling): UNIFORM work for every target — one order read, one challenge read, then ONE transaction that
  // takes the same passes and ONE commit whatever the state: on the challenge when one exists, else on the always-present
  // RECOVERY_PAD (rewritten unchanged). No branch aborts, so no state has a cheaper or a dearer path.
  const target = guestTarget((await db.ref(`orders/${orderId}`).once('value')).val());
  const seen = (await db.ref(`order_recovery_otp/${orderId}`).once('value')).val();
  let outcome = null;
  if (seen == null) {
    await db.ref(RECOVERY_PAD).transaction((v) => { outcome = 'code_invalid'; return v == null ? 1 : v; });
  } else {
    await db.ref(`order_recovery_otp/${orderId}`).transaction((v) => {
      outcome = null;
      if (v === null) { outcome = 'code_expired'; return null; }   // the speculative first pass: null stays null
      if (typeof v !== 'object' || !target || v.phone_hash !== target.h) { outcome = 'code_wrong'; return v; }   // unchanged
      if (!(t < v.expires_at)) { outcome = 'code_expired'; return null; }
      if ((v.attempts || 0) >= OTP.LIMITS.MAX_ATTEMPTS) { outcome = 'too_many_attempts'; return v; }   // unchanged
      if (!OTP.constEq(v.code_hash, OTP.hashCode(b.code))) {
        const attempts = (v.attempts || 0) + 1;
        outcome = attempts >= OTP.LIMITS.MAX_ATTEMPTS ? 'too_many_attempts' : 'code_wrong';
        return { ...v, attempts };
      }
      outcome = 'ok';
      return null;   // consumed on success (single use)
    });
  }
  if (outcome !== 'ok' || !target) return { status: CODE_INVALID.status, body: { ...CODE_INVALID.body } };   // one generic failure (no retry hint)
  // §P.2: a verified code re-mints the order's guest key (every previous key revoked; exp stays placement + 24 h, never extended)
  const OP = require('../../order-private');
  await OP.revokeGuestKeys(db, orderId);
  const orderKey = typeof target.placedAt === 'number' && t < target.placedAt + OP.GUEST_KEY_TTL_MS ? await OP.mintGuestKey(db, { orderId, phoneHash: target.h, placedAt: target.placedAt }) : null;
  if (!target.sdk) return { status: 200, body: orderKey ? { order_key: orderKey } : {}, noStore: true };   // #436 P2-7: a credential-bearing answer
  const ticket = 'ot_' + crypto.randomBytes(16).toString('hex');
  await db.ref(`order_access_tickets/${ticketKey(ticket)}`).set({ order_id: orderId, phone_hash: target.h, exp: t + ORDER_TICKET_TTL_MS });
  return { status: 200, body: { order_ticket: ticket, ...(orderKey ? { order_key: orderKey } : {}) }, noStore: true };
}
// ── the BACKGROUND processor (an RTDB create trigger on sdk_recovery_queue/{id}; the SDK sweeper as the fallback) ──
// It CLAIMS the entry (a delete-if-present transaction: exactly one processor), checks the target — absent / a member's / CLAIMED
// (customer_uid) / non-SDK ⇒ dropped silently — and for a guest spends the recovery's OWN budget (recovery_phone_budget, never
// checkout's otp_budget), writes the code and sends it. Every failure is recorded internally, never thrown, never surfaced.
async function processRecoveryEntry(deps, id) {
  const OTP = deps.OTP || require('../../otp-lib');
  const wa = deps.whatsapp || require('../../whatsapp');
  const db = deps.db;
  try {
    let entry = null;
    await db.ref(`sdk_recovery_queue/${id}`).transaction((cur) => { entry = null; if (cur == null) return null; entry = cur; return null; });
    if (!entry || typeof entry.order_id !== 'string' || !G.ORDER_ID_RE.test(entry.order_id)) return { outcome: 'none' };   // at-most-once (accepted: the customer can ask again)
    const t = deps.clock();
    const env = senderEnv(deps.senderConfig ? deps.senderConfig() : null);
    if (!env || !platformSenderConfigured(env, 'RECOVERY_OTP_TEMPLATE')) { suppressed('sender_unconfigured'); return { outcome: 'suppressed' }; }
    const target = guestTarget((await db.ref(`orders/${entry.order_id}`).once('value')).val());
    if (!target) return { outcome: 'dropped' };
    let verdict = null;
    const bTx = await db.ref('recovery_phone_budget/' + target.h).transaction((cur) => { verdict = G.budgetReserve(cur, t, []); return verdict.next; });
    if (!bTx.committed || !verdict || !verdict.ok) { suppressed('phone_budget'); return { outcome: 'suppressed' }; }
    const code = OTP.genCode();
    await db.ref(`order_recovery_otp/${entry.order_id}`).set({ code_hash: OTP.hashCode(code), expires_at: t + OTP.LIMITS.CODE_TTL, attempts: 0, phone_hash: target.h });
    const sent = await sendPlatformOtp(target.digits, code, { env, fetchImpl: deps.fetchImpl, isSendConfirmed: wa.isSendConfirmed, templateKey: 'RECOVERY_OTP_TEMPLATE' });
    if (!sent.ok) { suppressed('send_unconfirmed'); return { outcome: 'suppressed' }; }
    return { outcome: 'sent' };
  } catch (_) { suppressed('processor_error'); return { outcome: 'suppressed' }; }
}
async function processRecoveryQueue(deps) {
  const q = (await deps.db.ref('sdk_recovery_queue').once('value')).val() || {};
  for (const id of Object.keys(q)) await processRecoveryEntry(deps, id);
}
module.exports = { RECOVERY_PAD, processRecoveryEntry, processRecoveryQueue, recoverOrderAccessCore, RECOVERY_OTP_TEMPLATE, ORDER_TICKET_TTL_MS, ticketKey };
