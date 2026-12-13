'use strict';
// PLAN-anuncio-ledger r5 §2, §4, §5 — the Anuncio's money, PURE (no I/O). Three immutable records drive every op:
//   the DECISION   ledger/payout/anuncio_decisions/{booking_id}  (what is owed; payee-free; create-once, closed weeks only)
//   the PUBLICATION ledger/payout/anuncio_publication/{booking_id} (which payee's statement carries it, or `closed`; §3.1)
//   the REFUND     ledger/payout/anuncio_refunds/{booking_id}     (the owner's create-once approval; §5)
// and every op is a pure function of the COMMITTED records (never of a producer's candidate), so any replay is `exists`.
// Owner rules (12-07): the full booking price per week; whole-week refunds only, one per charge; automatic only for a PROVEN switch-off
// (a waiver at decision); otherwise a person decides. There is no owner `charge`.
const AM = require('../marketing/anuncio-model');
const SL = require('../marketing/switch-log');

const V = 1;
const KINDS = Object.freeze(['charge', 'zero_comp', 'waived_switch_off', 'waived_owner']);
const ZERO_KINDS = Object.freeze(['zero_comp', 'waived_switch_off', 'waived_owner']);
const HOLD_REASONS = Object.freeze(['switch_unprovable', 'comp_invalid', 'source_missing']);
const COMP_KIND = 'merit_free_week';
const PRICE_MIN = 100; const PRICE_MAX = 10_000_000;   // the config's anuncio_price_cents bounds (marketing/config.js settableOf)
const { CHARGE_FAMILY } = require('./anuncio-paths'); const REFUND_FAMILY = 'anuncio_refund';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.length > 0;

// the ISV split of an ISV-INCLUSIVE gross: net = halfUp(gross × 100 / 115), isv = gross − net (45,000 = 39,130 + 5,870)
const halfUp = (a, b) => Math.floor((2 * a + b) / (2 * b));
function split(gross) {
  if (!Number.isSafeInteger(gross) || gross < PRICE_MIN || gross > PRICE_MAX) return null;
  const net = halfUp(gross * 100, 115);
  return { gross_cents: gross, net_cents: net, isv_cents: gross - net };
}

// a WELL-FORMED booking record (the recorder's shape) for this booking id and week, or null
function bookingOf(id, b) {
  if (!AM.BOOKING_ID_RE.test(String(id)) || !isObj(b)) return null;
  if (!Number.isSafeInteger(b.v) || !isStr(b.rid) || !AM.WEEK_RE.test(String(b.week)) || !Number.isSafeInteger(b.price_cents) || b.price_cents < 0) return null;
  if (!['reserved', 'cancelled', 'void'].includes(b.state) || !Number.isSafeInteger(b.booked_at)) return null;
  return b;
}

/* THE auto rule (§2), for a booking of a CLOSED week (weekEnd ≤ now; the caller's precondition, re-checked):
   → { none: true }                     cancelled (no money) — or a void record (a released attempt: never a booking)
   → { hold: reason }                   a decision hold (the work item's reason)
   → { decision }                       the create-once record
   inputs: id, booking (the record), claim (anuncio_free_claims/{rid}/{quarter of W}, or null), log (platform_config/marketing/switch_log),
   now. A comp is VALID only as the recorder writes it: price 0 + comp { merit_free_week, quarter of W } + that quarter's claim naming
   this booking. Any other price-0 or comp-carrying booking is comp_invalid (a person looks), never a charge and never a silent zero. */
function decideAuto({ id, booking, claim, log, now }) {
  const b = bookingOf(id, booking);
  if (!b) return { hold: 'source_missing' };
  const { start, end } = AM.weekBounds(b.week);
  if (!(Number.isSafeInteger(now) && end <= now)) throw Object.assign(new Error('anuncio-decision: the week is not closed'), { code: 'week_open' });
  if (b.state === 'cancelled' || b.state === 'void') return { none: true };
  const base = { v: V, booking_id: id, rid: b.rid, week: b.week, basis: 'auto', decided_at: now };
  if (b.price_cents === 0 || b.comp !== undefined) {
    const q = AM.quarterOf(b.week);
    const ok = b.price_cents === 0 && isObj(b.comp) && b.comp.kind === COMP_KIND && b.comp.quarter === q && isObj(claim) && claim.booking_id === id && claim.week === b.week;
    if (!ok) return { hold: 'comp_invalid' };
    return { decision: { ...base, kind: 'zero_comp', gross_cents: 0, net_cents: 0, isv_cents: 0, comp: { kind: COMP_KIND, quarter: q } } };
  }
  const verdict = SL.weekVerdict(log, start, end);
  if (verdict === 'off') return { decision: { ...base, kind: 'waived_switch_off', gross_cents: 0, net_cents: 0, isv_cents: 0 } };
  if (verdict !== 'on') return { hold: 'switch_unprovable' };
  const s = split(b.price_cents);
  if (!s) return { hold: 'source_missing' };
  return { decision: { ...base, kind: 'charge', ...s } };
}

// the owner's waive of a DECISION-stage hold (§5): zero, basis owner. The hold's existence (and so the closed week) is the caller's check.
function decideWaivedOwner({ id, booking, ownerDecisionId, now }) {
  if (!AM.BOOKING_ID_RE.test(String(id)) || !isStr(ownerDecisionId) || !Number.isSafeInteger(now)) return null;
  const rid = isObj(booking) && isStr(booking.rid) ? booking.rid : null; const week = isObj(booking) && AM.WEEK_RE.test(String(booking.week)) ? booking.week : null;
  if (!rid || !week) return null;
  return { v: V, booking_id: id, rid, week, kind: 'waived_owner', gross_cents: 0, net_cents: 0, isv_cents: 0, basis: 'owner', owner_decision_id: ownerDecisionId, decided_at: now };
}

// a STORED decision, judged (a malformed one is never posted from)
function decisionOk(d) {
  if (!isObj(d) || d.v !== V || !AM.BOOKING_ID_RE.test(String(d.booking_id)) || !isStr(d.rid) || !AM.WEEK_RE.test(String(d.week))) return false;
  if (!KINDS.includes(d.kind) || !['auto', 'owner'].includes(d.basis) || !Number.isSafeInteger(d.decided_at)) return false;
  if (d.kind === 'charge') { const s = split(d.gross_cents); return !!s && s.net_cents === d.net_cents && s.isv_cents === d.isv_cents && d.comp === undefined; }
  if (d.gross_cents !== 0 || d.net_cents !== 0 || d.isv_cents !== 0) return false;
  if (d.kind === 'zero_comp') return isObj(d.comp) && d.comp.kind === COMP_KIND && d.comp.quarter === AM.quarterOf(d.week);
  if (d.kind === 'waived_owner') return d.basis === 'owner' && isStr(d.owner_decision_id) && d.comp === undefined;
  return d.comp === undefined;
}
const postedOk = (p) => isObj(p) && p.state === 'posted' && isStr(p.payee_id) && Number.isSafeInteger(p.recognized_at);

/* the charge / zero op from the COMMITTED decision + publication (§3.1, §4) → { family, key, body } | null (closed / not posted / bad).
   charge ⇒ Dr restaurant_payable = gross; Cr anuncio_revenue = net; Cr isv_payable = isv. A zero kind ⇒ zero_balance, no lines. */
function opFromDecision(d, p) {
  if (!decisionOk(d) || !postedOk(p)) return null;
  const detail = { kind: d.kind, week: d.week, booking_id: d.booking_id, gross_cents: d.gross_cents, net_cents: d.net_cents, isv_cents: d.isv_cents, ...(d.comp ? { comp: { kind: d.comp.kind, quarter: d.comp.quarter } } : {}) };
  const body = { payee_id: p.payee_id, rid: d.rid, recognized_at: p.recognized_at, source_ref: d.booking_id, detail };
  if (d.kind === 'charge') body.lines = [{ account: 'restaurant_payable', dr: d.gross_cents }, { account: 'anuncio_revenue', cr: d.net_cents }, { account: 'isv_payable', cr: d.isv_cents }];
  else body.zero_balance = true;
  return { family: CHARGE_FAMILY, key: d.booking_id, body };
}

/* the refund op (§5): a pure function of (decision, publication, refund record); only a CHARGE that was POSTED. `chargeOpId` = the
   charge op's canonical id (links.original). Lines = the exact mirror of the charge; recognized_at = the refund's approved_at. */
// a refund approval { booking_id, owner_decision_id, reason, approved_at } for this booking, judged (the record, and the repair item's copy)
const refundRecordOk = (r, id) => isObj(r) && r.booking_id === id && isStr(r.owner_decision_id) && isStr(r.reason) && Number.isSafeInteger(r.approved_at);
function refundOpOf(d, p, r, chargeOpId) {
  if (!decisionOk(d) || d.kind !== 'charge' || !postedOk(p)) return null;
  if (!refundRecordOk(r, d.booking_id) || !isStr(chargeOpId)) return null;
  return { family: REFUND_FAMILY, key: d.booking_id, body: { payee_id: p.payee_id, rid: d.rid, recognized_at: r.approved_at, source_ref: d.booking_id, links: { original: chargeOpId },
    detail: { kind: 'refund', week: d.week, booking_id: d.booking_id, gross_cents: d.gross_cents, net_cents: d.net_cents, isv_cents: d.isv_cents },
    lines: [{ account: 'anuncio_revenue', dr: d.net_cents }, { account: 'isv_payable', dr: d.isv_cents }, { account: 'restaurant_payable', cr: d.gross_cents }] } };
}

module.exports = { V, KINDS, ZERO_KINDS, HOLD_REASONS, COMP_KIND, CHARGE_FAMILY, REFUND_FAMILY, PRICE_MIN, PRICE_MAX, split, bookingOf, decideAuto, decideWaivedOwner, decisionOk, opFromDecision, refundRecordOk, refundOpOf };
