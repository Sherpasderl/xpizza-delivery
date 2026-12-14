'use strict';
// PAYOUTS S1 (PLAN-payouts-golive r2 §2.1(b) + r3 R5 + r4 R5 + r8/r9 §2; BUILD-ORDER S1) — the OPS store `ledger/ops/{canonical_id}`:
// the payouts ledger's append-only record of every movement that is NOT an order projection (BAC settlement + fee split, manual bank
// refunds, chargebacks, reclasses, dispute credits, disbursements, opening balances, owner adjustments; the evidence ops of S3).
//   · CREATE-ONCE: the id is canonical — idOf(family, key), the projector's ONE sha256(family \0 key) — so a producer that runs twice
//     writes once; a second create with the SAME content is 'exists' (idempotent), with DIFFERENT content 'conflict' (nothing written,
//     never an overwrite: a person looks). One transaction per op; nothing is ever edited or deleted.
//   · TWO TIMES per op (r3 §2.5): `recognized_at` (the producer's — which statement week the money belongs to) and `recorded_at` =
//     SERVER_TIMESTAMP (when the ledger learned it: the seal's cut, «recorded_at < sealed_at»). Scanned by `recorded_at` (the rules'
//     .indexOn, r8 §2) in (timestamp, key) pages by the seal run (S5), never here.
//   · Every op is a balanced journal (integer cents, Σdr = Σcr > 0) over the ledger's named accounts — except the ZERO OPENING (r9: a payee's
//     canonical opening op exists even at 0): `zero_balance: true` with no lines, the opening family only. No reader ever substitutes a
//     counterpart account (r2 F6). Optional objects are non-empty or absent (RTDB stores no {}).
//   · Order-linked ops carry `order_id` (+ `links.original` when they answer another record); payee-level ops (opening, adjustment)
//     carry none. `payee_id` is the order's payee frozen at its first application (r3 R4) — the producer passes it.
// S1's own producers: the TIP ABSORB (r3 R5 / r4 R5) and the REFUND RECLASS (r2 F6). The other families' producers are later slices.
// Server-only: the rules deny every client (`ledger/ops` .read/.write false); the Admin SDK writes. No PII (ids and cents only).
const { idOf } = require('./projector');
const { RID_RE } = require('../platform-manifest');

const NODE = 'ledger/ops';
// family → its scope: 'order' (carries order_id) | 'payee' (none). Adding a family is a reviewed change (each has ONE producer).
const FAMILIES = Object.freeze({
  bac_settlement: 'payee', bac_fee: 'payee', manual_refund: 'order', chargeback: 'order', refund_reclass: 'order', tip_absorb: 'order',
  dispute_credit: 'order', disbursement: 'payee', opening: 'payee', adjustment: 'payee',
  cash_collection: 'order', cash_handoff: 'order', card_door_receipt: 'order',
  // PLAN-anuncio-ledger r5 §4: the Anuncio charge (one per booking: a charge, or a zero kind listed once) and its whole-week refund
  anuncio_charge: 'payee', anuncio_refund: 'payee',
});
// the projector's accounts + the ones only OPS posts (tip_loss: Sherpa absorbs a refunded, already-entitled tip; bank: the cash side)
const ACCOUNTS = new Set(['processor_receivable', 'restaurant_payable', 'delivery_revenue', 'tip_liability', 'commission_revenue', 'isv_payable',
  'customer_refund_suspense', 'delivery_promo_expense', 'tip_loss', 'bank',
  // PAYOUTS S3 (advisor 11-28 A): Sherpa-app cash — the driver holds it after delivery, then Central receives it
  'cash_with_driver', 'cash_at_sherpa',
  // PAYOUTS S10 (PLAN-payouts-s10-FINAL §2.9): a won dispute's credit is Sherpa's expense — Dr dispute_expense_sherpa / Cr restaurant_payable
  'dispute_expense_sherpa',
  // PLAN-anuncio-ledger r5 §4: the Anuncio's net revenue (Dr restaurant_payable = gross / Cr anuncio_revenue = net / Cr isv_payable = isv)
  'anuncio_revenue']);
const KEY_SAFE = /^[A-Za-z0-9_-]{1,128}$/;
const BODY_KEYS = new Set(['family', 'payee_id', 'rid', 'order_id', 'recognized_at', 'lines', 'zero_balance', 'links', 'source_ref', 'detail']);
// PLAN-anuncio-ledger r5 §4: `detail` — the two Anuncio families ONLY, storage-stable (integers and strings, no arrays, comp only when present)
const DETAIL_FAMILIES = Object.freeze({ anuncio_charge: ['charge', 'zero_comp', 'waived_switch_off', 'waived_owner'], anuncio_refund: ['refund'] });
const ZERO_KINDS = Object.freeze(['zero_comp', 'waived_switch_off', 'waived_owner']);
const nonNeg = (x) => Number.isSafeInteger(x) && x >= 0;
function detailOk(family, d) {
  if (!isObj(d)) return false;
  const keys = Object.keys(d); const want = ['kind', 'week', 'booking_id', 'gross_cents', 'net_cents', 'isv_cents'];
  if (!want.every((k) => keys.includes(k)) || keys.some((k) => !want.includes(k) && k !== 'comp')) return false;
  if (!DETAIL_FAMILIES[family].includes(d.kind) || typeof d.week !== 'string' || !KEY_SAFE.test(d.booking_id)) return false;
  if (![d.gross_cents, d.net_cents, d.isv_cents].every(nonNeg) || d.net_cents + d.isv_cents !== d.gross_cents) return false;
  if (d.comp !== undefined && !(isObj(d.comp) && Object.keys(d.comp).length === 2 && typeof d.comp.kind === 'string' && typeof d.comp.quarter === 'string')) return false;
  return ZERO_KINDS.includes(d.kind) ? d.gross_cents === 0 : d.gross_cents > 0;
}
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const posInt = (x) => Number.isSafeInteger(x) && x > 0;

// a line is { account, dr } or { account, cr } — exactly one side, a positive safe integer
function lineOk(l) {
  if (!isObj(l) || !ACCOUNTS.has(l.account)) return false;
  const ks = Object.keys(l).filter((k) => k !== 'account');
  return ks.length === 1 && (ks[0] === 'dr' || ks[0] === 'cr') && posInt(l[ks[0]]);
}
// the op body (everything but recorded_at) ⇒ null when valid, else the first reason (a code)
function invalidReason(b) {
  if (!isObj(b)) return 'not_an_object';
  if (Object.keys(b).some((k) => !BODY_KEYS.has(k))) return 'unknown_field';
  const scope = FAMILIES[b.family]; if (!scope) return 'unknown_family';
  if (typeof b.payee_id !== 'string' || !KEY_SAFE.test(b.payee_id)) return 'bad_payee';
  if (typeof b.rid !== 'string' || !RID_RE.test(b.rid)) return 'bad_rid';
  if (scope === 'order' ? !(typeof b.order_id === 'string' && KEY_SAFE.test(b.order_id)) : b.order_id !== undefined) return 'bad_order_link';
  if (!posInt(b.recognized_at)) return 'bad_recognized_at';
  if (DETAIL_FAMILIES[b.family] ? !detailOk(b.family, b.detail) : b.detail !== undefined) return 'bad_detail';
  // the zero Anuncio kinds (r5 §4): an anuncio_charge whose detail.kind is a zero kind is listed once, with no money
  const anuncioZero = b.family === 'anuncio_charge' && ZERO_KINDS.includes(b.detail.kind);
  // the ZERO OPENING (r2 §5.2 / r9: every payee gets its canonical opening op, even at 0): `zero_balance: true` and NO lines — RTDB stores
  // no empty array and no zero line, so this is the one storage-stable form; ONLY the opening family may use it (Codex #452 #5)
  if (b.zero_balance !== undefined) {
    if (!(b.family === 'opening' || anuncioZero) || b.zero_balance !== true || b.lines !== undefined) return 'bad_zero_balance';
  } else if (anuncioZero) {
    return 'bad_zero_balance';   // a zero kind carries no lines
  } else {
    if (!Array.isArray(b.lines) || !b.lines.length || !b.lines.every(lineOk)) return 'bad_lines';
    const dr = b.lines.reduce((s, l) => s + (l.dr || 0), 0); const cr = b.lines.reduce((s, l) => s + (l.cr || 0), 0);
    if (dr !== cr) return 'unbalanced';
  }
  // an optional object is non-empty or absent: RTDB drops {} and a retry would then read as a conflict (Codex #452 #6)
  if (b.links !== undefined && !(isObj(b.links) && Object.keys(b.links).length && Object.values(b.links).every((v) => typeof v === 'string' && KEY_SAFE.test(v)))) return 'bad_links';
  if (b.family === 'anuncio_refund' && !(isObj(b.links) && typeof b.links.original === 'string')) return 'bad_links';   // r5 §5: the charge op it answers
  if (typeof b.source_ref !== 'string' || !b.source_ref || b.source_ref.length > 200) return 'bad_source_ref';
  return null;
}
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : isObj(v)
  ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v === undefined ? null : v));
const sameBody = (stored, body) => { const { recorded_at: _r, ...s } = isObj(stored) ? stored : {}; return canon(s) === canon(body); };

// ONE op, create-once ⇒ { id, outcome: 'created' | 'exists' | 'conflict' }. The key is the producer's SOURCE identity (a journal id,
// a BAC row id, …): never a time, never a counter. A malformed body throws (a producer bug: nothing is written).
async function createOp(db, family, key, body) {
  if (typeof key !== 'string' || !key || key.length > 256) throw Object.assign(new Error('ops: bad key'), { code: 'bad_key' });
  const why = invalidReason({ ...body, family });
  if (why) throw Object.assign(new Error(`ops: invalid ${family} op (${why})`), { code: why });
  const id = idOf(family, key); const full = { ...body, family };
  let outcome = null;
  await db.ref(`${NODE}/${id}`).transaction((cur) => {
    if (cur === null) { outcome = 'created'; return { ...full, recorded_at: { '.sv': 'timestamp' } }; }
    outcome = sameBody(cur, full) ? 'exists' : 'conflict';
    return undefined;   // never an overwrite
  });
  return { id, outcome };
}

// ── TIP ABSORB (r3 R5 + r4 R5) ── a customer reversal (or a refund op) that DEBITS tip_liability on a DRIVER-ENTITLED order (S8 credits
// the driver at delivery: the order carries delivered_by_driver_uid, paid or unpaid) would take back a tip the driver keeps (owner 5b:
// Sherpa absorbs). The absorb = the ACTUAL tip_liability debit of that journal — a suspense-only reversal (no tip debit) absorbs 0, so no
// op. Dr tip_loss / Cr tip_liability; key = the reversal journal's id ⇒ hash(tip_absorb, reversal_journal_id).
function tipAbsorbOf({ journal, order, payeeId, rid, orderId, recognizedAt }) {
  if (!isObj(journal) || typeof journal.id !== 'string' || !Array.isArray(journal.lines)) return null;
  if (!isObj(order) || typeof order.delivered_by_driver_uid !== 'string' || !order.delivered_by_driver_uid) return null;   // not driver-entitled
  const tip = journal.lines.filter((l) => l && l.account === 'tip_liability' && posInt(l.dr)).reduce((s, l) => s + l.dr, 0);
  if (!tip) return null;   // suspense-only / no tip: absorbs 0
  return { family: 'tip_absorb', key: journal.id, body: { payee_id: payeeId, rid, order_id: orderId, recognized_at: recognizedAt,
    lines: [{ account: 'tip_loss', dr: tip }, { account: 'tip_liability', cr: tip }], links: { original: journal.id }, source_ref: `ledger/orders/${orderId}#${journal.id}` } };
}

// ── REFUND RECLASS (r2 F6) ── the reversal is recognized against processor_receivable, always. When the BAC import shows a refund taken as
// a SEPARATE bank debit (not netted inside a settlement), the reclass moves it: Dr processor_receivable / Cr bank, at the import's own
// recognition time; key = the BAC row id ⇒ hash(refund_reclass, bac_row_id). A refund netted inside a settlement needs none.
function refundReclassOf({ bacRowId, amountCents, payeeId, rid, orderId, recognizedAt }) {
  if (typeof bacRowId !== 'string' || !KEY_SAFE.test(bacRowId) || !posInt(amountCents)) return null;
  return { family: 'refund_reclass', key: bacRowId, body: { payee_id: payeeId, rid, order_id: orderId, recognized_at: recognizedAt,
    lines: [{ account: 'processor_receivable', dr: amountCents }, { account: 'bank', cr: amountCents }], links: { bac_row: bacRowId }, source_ref: `bac/${bacRowId}` } };
}

// a STORED op equals (family, body) exactly as createOp would judge a replay ('exists') — the ONE comparison (anuncio-ledger r5 §5: the
// refund CLI proves the charge op it answers before approving)
const opMatches = (stored, family, body) => isObj(stored) && sameBody(stored, { ...body, family });

module.exports = { NODE, FAMILIES, ACCOUNTS, invalidReason, createOp, opMatches, tipAbsorbOf, refundReclassOf };
