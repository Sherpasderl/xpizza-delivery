'use strict';
// PAYOUTS S11 C2 (PLAN-payouts-s11 r1 §2 + r2 + r3; Codex #585/#586/#587 APPROVED) — the five portal Pagos READS, each `(deps, req) ⇒
// { status, body }` in the portal core pattern (portal/ops-core.js): GET, ID token in the Authorization header, authorize BEFORE any money
// read. Thin HTTPS wrappers: payouts/pagos-functions.js.
//
// WHO (r2 §A + r3 §1; Ruling A, DECISIONS 2026-11-28: ONE payouts.read, the WHOLE-payee statement, bank masked):
//   rids(P, ≤W) = every rid the payee-map log EVER mapped to P with from ≤ W.end — an order keeps its FIRST payee for later applications
//   (seal-core frozen order_payee), so this set covers every branch that can have money (or a carried order) in P's W bundle.
//   admit(actor, P, W) ⇔ rids(P, ≤W) ≠ ∅ AND for EVERY brand among them the actor holds payouts.read (payouts/pagos-access.js) at some rid
//   of that brand in the set. Cross-brand ⇒ REFUSE (never a brand-filtered statement: its total would not be the obligation). Recomputed
//   on EVERY read (a revoke takes effect on the next call). History is per week: a retired owner keeps exactly the weeks their branch
//   belonged to P.
// MONEY (r2 §B + r3 §2): ONLY a VERIFIED bundle — the chain-selected bundle, read whole, its root digest RECOMPUTED over the stored form
//   (seal-core.rootDigestOf) = bundle.digest = chain.digest, else 503 bundle_mismatch; every rid it attributes ∈ rids(P, ≤W), else 503
//   bundle_rid_unknown. Never served otherwise.
// NOT FROZEN YET ⇒ null, never a placeholder (r2 §D, r3 §3): payment (S7), times (owner question O-12), items (S8b-L).
// S10 (PLAN-payouts-s10-FINAL §2.7): a DISPUTABLE refund charge row carries `charge`; every other row keeps charge: null.
// S8b (PLAN-payouts-s8b r5 §3, §6): documents + factura_no from the verified manifest through ONE fail-closed binding verifier
//   (fiscal/binding-verify.js) — every document is `pending` until S8c numbers it; getFiscalDoc; days / at / method from each stated
//   order's frozen `sale` (null on a pre-S8b bundle). The verified-bundle path is ledger/bundle-verify.js, shared with the fiscal worker.
// Responses carry codes and numbers only; no customer PII is ever read (order leaves read: display_number only; a branch: identity/name).
const MAP = require('../ledger/payee-map');
const REC = require('../ledger/payee-record');
const SC = require('../ledger/seal-core');
const DL = require('../driver-ledger/ledger-core');
const F1 = require('../brands/brand-model');
const { payoutsReadAt } = require('./pagos-access');
const BV = require('../ledger/bundle-verify');
const FV = require('../fiscal/binding-verify');
const PC = require('./pay-core');
const PCAL = require('./pay-calendar');
const DM = require('./dispute-model');   // PAYOUTS S10: the charge field (PLAN-payouts-s10-FINAL §2.7 + Appendix B 4)
const RB = require('../ledger/rebuild');   // U2 field 4: the seal's OWN frozen-snapshot precedence (frozenSnapshotOf → snapshotOf)
const { foodParts } = require('../food-total');
const ST = require('../support/support-tickets');   // U2 field 1: the ticket reason codes (REASONS)

const ROOT = 'ledger/payout';
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_WEEKS = 6;
const MAX_ROWS = 50;
const ORDER_ADJ_MAX = 20;   // S10 (PLAN-payouts-s10-FINAL §2.7): getPagosOrder's adjustment rows
const BASE_FAMILIES = new Set(['collection', 'cash_collection', 'card_door_receipt', 'commission', 'bac_settlement', 'envio_promo']);   // the statement's own lines
const KIND = { reversal: 'refund_charge', commission_reversal: 'commission_reversal', dispute_credit: 'dispute_credit', vanished: 'vanished',
  anuncio_charge: 'anuncio', anuncio_refund: 'anuncio_refund' };   // else 'other'
// PLAN-anuncio-ledger r5 §4: an Anuncio row's ONE extra field { week, gross_cents, zero? } (the fixed row shape is otherwise unchanged)
const ANUNCIO_ZERO = { zero_comp: 'comp', waived_switch_off: 'switch_off', waived_owner: 'owner' };
const anuncioOf = (a) => (isObj(a.anuncio) ? { anuncio: { week: a.anuncio.week, gross_cents: Math.abs(SC.rpOf(isObj(a.delta) ? a.delta : {})), ...(ANUNCIO_ZERO[a.anuncio.kind] ? { zero: ANUNCIO_ZERO[a.anuncio.kind] } : {}) } } : {});
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const reply = (status, body) => ({ status, body });
const err = (status, error) => Object.assign(new Error(error), { reply: reply(status, { error }) });
const val = async (db, p) => (await db.ref(p).once('value')).val();
// U2 (MK-6): ONE read per path per request (the statement rows / the order adjustments share a delivered_at or a ticket)
const leafOf = (db) => { const m = new Map(); return (p) => { if (!m.has(p)) m.set(p, val(db, p)); return m.get(p); }; };
const intOrNull = (x) => (Number.isSafeInteger(x) ? x : null);
// U2 field 1 (advisor 12-08): the customer's reason = the order's FIRST committed ticket. Ticket ids are `${Date.now().toString(36)}_…`
// (support-tickets makeSupportTickets): 8 base-36 time chars until 2059, so the SMALLEST id is the oldest; an equal time prefix tiebreaks by
// the whole id. 2 leaf reads (the ≤ 5-id committed map, that ticket's reason). A committed ticket whose code is unknown or missing ⇒ 'other'
// (the group's NEUTRAL sentence); null ONLY when the order has no committed ticket. Never the ticket text.
async function customerReasonOf(leaf, orderId) {
  const c = await leaf(`support_ticket_counts/${orderId}/committed`);
  const ids = Object.keys(isObj(c) ? c : {}).sort();
  if (!ids.length) return null;
  const r = await leaf(`support_tickets/${ids[0]}/reason`);
  return ST.REASONS.has(r) ? r : 'other';
}
const deliveredAtOf = async (leaf, orderId) => intOrNull(await leaf(`order_timelines/${orderId}/delivered_at`));   // U2 fields 2 + 5: ONE leaf
// U2 field 4 (advisor 12-08): the order's FROZEN total = the seal's own snapshot (RB.frozenSnapshotOf ⇒ snapshotOf), never orders/{id}
async function frozenTotalOf(db, leaf, orderId) {
  const snap = await RB.frozenSnapshotOf(db, leaf, orderId);
  const t = snap ? foodParts(snap).total : null;
  return intOrNull(t);
}
const rp = (c) => SC.rpOf(isObj(c) ? c : {});

async function verifiedContext({ verifyIdToken }, req) {
  const header = (req && typeof req.get === 'function' && req.get('authorization')) || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) throw err(401, 'missing_bearer_token');
  let d; try { d = await verifyIdToken(token); } catch (_) { throw err(401, 'invalid_credentials'); }
  if (!d || typeof d.uid !== 'string' || !d.uid) throw err(401, 'invalid_credentials');
  if (d.customer === true || d.handheld === true) throw err(403, 'not_authorized');
  return { uid: d.uid, token: d };
}
const q = (req) => (req && isObj(req.query) ? req.query : {});
const payeeOf = (x) => { if (typeof x !== 'string' || !MAP.PAYEE_RE.test(x)) throw err(400, 'bad_query'); return x; };
const weekOf = (x) => {
  if (typeof x !== 'string') throw err(400, 'bad_query');
  let ok = false; try { ok = DL.weekOf(DL.weekBounds(x).start) === x; } catch (_) { ok = false; }
  if (!ok) throw err(400, 'bad_query');
  return x;
};
const intOf = (x, dflt, max) => { if (x === undefined) return dflt; const n = Number(x); if (!/^\d{1,3}$/.test(String(x)) || n < 1 || n > max) throw err(400, 'bad_query'); return n; };
const refOf = (x) => { if (typeof x !== 'string' || !ID_RE.test(x)) throw err(400, 'bad_query'); return x; };

// ── admission (Codex #599: BOUNDED, indexed reads) ──────────────────────────────────────────────────────────────────────────────
// ONE payee's map entries, through the log's INDEXED child (database.rules.json ledger_settings/payees/log .indexOn ["payee","rid"]) —
// never the whole global log; entries recorded before `now` only
async function logBy(db, child, value, now) {
  const v = (await db.ref(MAP.NODE).orderByChild(child).equalTo(value).once('value')).val();
  return MAP.entriesOf(v).filter((e) => e.recorded_at < now);
}
// rids(P, < t): every rid an entry ever mapped to P with from < t. t is EXCLUSIVE (Codex #599 P1): a week's bound is W.end, the NEXT
// week's first instant, so a branch whose entry starts exactly at W.end is not in W. `inForce` is the ONE comparison of the cutoff
// (the rid sets AND the epoch in force at t both use it).
const inForce = (from, t) => from < t;
const ridsBefore = (entries, t) => new Set(entries.filter((e) => inForce(e.from, t)).map((e) => e.rid));
// the per-request admission context. A payee's rid set only changes at its entries' `from` instants, so admission is decided ONCE per
// EPOCH (from_i, from_i+1] — bounded by P's own entries, never by weeks — and payoutsReadAt once per rid (a failed read ⇒ 503)
function admission(db, ctx, now) {
  const at = new Map(); const epochs = new Map();
  const holds = async (rid) => {
    if (!at.has(rid)) at.set(rid, payoutsReadAt({ db }, ctx, rid));
    const r = await at.get(rid);
    if (!r.ok) throw r.code === 'unavailable' ? err(503, 'unavailable') : err(403, 'not_authorized');
    return r;
  };
  // ⇒ { ok, role, brandIds, rids } for one rid set: payouts.read on EVERY brand among them (cross-brand ⇒ refuse)
  const decide = async (ridSet) => {
    const rids = [...ridSet].sort();
    if (!rids.length) return { ok: false };
    const byBrand = new Map(); let owner = false;
    for (const rid of rids) {
      const r = await holds(rid);
      const b = r.brandId === F1.UNKNOWN ? `?${rid}` : r.brandId;   // an unresolvable branch is its own brand: never held
      if (!byBrand.has(b)) byBrand.set(b, false);
      if (r.holds) { byBrand.set(b, true); if (r.role === 'owner') owner = true; }
    }
    if ([...byBrand.values()].some((h) => !h)) return { ok: false };
    return { ok: true, role: owner ? 'owner' : 'manager', brandIds: [...byBrand.keys()].sort(), rids: new Set(rids) };
  };
  // P's epochs, oldest first: [{ from, ok, role, brandIds, rids }]; epoch i covers every t with from_i < t ≤ from_i+1
  const epochsOf = (payee) => {
    if (!epochs.has(payee)) epochs.set(payee, (async () => {
      const es = await logBy(db, 'payee', payee, now);
      const out = [];
      for (const f of [...new Set(es.map((e) => e.from))].sort((a, b) => a - b)) out.push({ from: f, ...(await decide(ridsBefore(es, f + 1))) });
      return out;
    })());
    return epochs.get(payee);
  };
  // admit(P, t): the epoch in force just before t (t exclusive)
  const admit = async (payee, t) => { let e = null; for (const x of await epochsOf(payee)) if (inForce(x.from, t)) e = x; return e || { ok: false }; };
  return { admit, epochsOf };
}

// ── the verified bundle ───────────────────────────────────────────────────────────────────────────────────────────────────────────
// the committed chain range: ledger/chain-range.js (moved verbatim; one source)
const CR = require('../ledger/chain-range');
const { rangeOf } = CR;
const entryOf = (db, payee, week) => CR.entryOf(db, payee, week);   // kept as pagos-core's own binding: dispute-core calls PC.entryOf (the rtdb-gate fingerprint follows it)
// the admitted week intervals of P inside [first, head], newest first: epoch i ⇒ weeks [weekOf(from_i), prevWeek(weekOf(from_i+1))]
async function admittedSpans(A, payee, range) {
  const eps = await A.epochsOf(payee); const out = [];
  for (let i = 0; i < eps.length; i++) {
    if (!eps[i].ok) continue;
    const lo = DL.weekOf(eps[i].from); const hi = i + 1 < eps.length ? DL.prevWeek(DL.weekOf(eps[i + 1].from)) : range.head;
    const a = lo > range.first ? lo : range.first; const b = hi < range.head ? hi : range.head;
    if (a <= b) out.push({ lo: a, hi: b, adm: eps[i] });
  }
  return out.reverse();
}
// the shared verified path (ledger/bundle-verify.js, S8b r5 §5.2) + S11's attribution check
async function verifiedBundle(db, payee, week, entry, rids) {
  const v = await BV.readVerified(db, payee, week, entry);
  if (!v.ok) throw v.code === 'not_found' ? err(404, 'not_found') : err(503, 'bundle_mismatch');
  if (BV.attributedRids(v.bundle).some((r) => !rids.has(r))) throw err(503, 'bundle_rid_unknown');
  if (BV.documentsOf(v.bundle) === 'bad') throw err(503, 'bundle_mismatch');   // an unknown manifest version: fail closed
  return v.bundle;
}
// ── S7 (PLAN-payouts-s7-FINAL §2.11): the pay state, read as ONE consistent version ────────────────────────────────────────────
// 1. state (ver v1) · 2. the archives it references for the asked weeks · 3. state.ver again: equal ⇒ answer; moved ⇒ redo ONCE; moved
// again ⇒ 503 busy_retry. Only S7's accounting transactions move ver, so an answer never mixes two versions. Inside the window the SAME bounded
// consistency proof the commands run (pay-core checkOf, §2.8) must hold, else 503 — never a paid / sent the records do not prove (Codex #679 P2).
async function paySnapshot(db, payee, readWith) {
  for (let i = 0; i < 2; i++) {
    const s = await val(db, `${PC.P(payee)}/state`);
    const v1 = isObj(s) && Number.isSafeInteger(s.ver) ? s.ver : 0;
    if (!(await PC.checkOf(db, payee, s)).ok) throw err(503, 'unavailable');
    const out = await readWith(isObj(s) ? s : {});
    const v2 = await val(db, `${PC.P(payee)}/state/ver`);
    if ((Number.isSafeInteger(v2) ? v2 : 0) === v1) return out;
  }
  throw err(503, 'busy_retry');
}
// week W's OWN payment under state s: paid (W ≤ paid_through: its mark, or the last batch whose marks may still be pending), reserved
// (in the active batch, whatever its state: confirming and held show as reserved), else open. A mark is trusted ONLY under paid_through.
async function paymentOf(db, payee, s, week, obligation) {
  const pt = typeof s.paid_through === 'string' ? s.paid_through : null;
  let state = 'open'; let paidAt = null;
  if (pt && week <= pt) {
    const m = await val(db, `${PC.P(payee)}/weeks/${week}`);
    const lp = isObj(s.last_paid) ? s.last_paid : null;
    if (isObj(m) && Number.isSafeInteger(m.paid_at)) paidAt = m.paid_at;
    else if (lp && typeof lp.first_week === 'string' && lp.first_week <= week && week <= lp.last_week && Number.isSafeInteger(lp.paid_at)) paidAt = lp.paid_at;
    else throw err(503, 'unavailable');   // paid, but neither its mark nor the last batch names it: never guessed
    state = 'paid';
  } else {
    const a = PC.activeOf(s);
    if (a && isObj(a.weeks) && Object.prototype.hasOwnProperty.call(a.weeks, week)) state = 'reserved';
  }
  return { state, obligation_cents: obligation, pay_on: PCAL.payOn(week), paid_at: paidAt };
}

// S8b: a stated order's frozen sale (r5 §3) ⇒ { day, at, method } | null
const saleIn = (b, id) => { const o = isObj(b.orders) && isObj(b.orders[id]) ? b.orders[id] : null; return o && isObj(o.sale) ? o.sale : null; };
const atOf = (s) => (s && Number.isSafeInteger(s.at) ? s.at : null);
// a document's summary (r5 §6.2): its fiscal view through the ONE binding verifier
// original_number (portal U1 «Corrige la factura {número}», advisor 12-08): the ORIGINAL factura's formatted number through the ONE shared
// check (FV.originalBound), decided by the original's state only — an NC still pending shows it too; null ⇔ the original is pending or
// unverified, and always null on a factura. The per-request reader caches every binding / version, so nothing is read twice.
const summaryOf = async (rd, doc) => {
  const [v, original_number] = await Promise.all([FV.viewOf(rd, doc), FV.originalNumberOf(rd, doc)]);
  return { doc_ref: doc.doc_key, doc_type: doc.doc_type, status: v.status, number: v.number, total_cents: isObj(doc.totals) ? doc.totals.total_cents : null,
    issued_at: v.issued_at, original: doc.doc_type === 'nc' && typeof doc.original === 'string' ? doc.original : null, original_number };
};
// stated orders of a bundle: order id ⇒ { rid, sale_food, sold, apps: [application] }. REFUND SPLIT (owner 12-08): an order's food is its
// SALE food — the base applications only; a refund / reversal is never netted into it (it is the order's Ajustes row). sold ⇔ the order
// has a base application this week (a refund-only order is not a sale of this week)
const foodOfDelta = (a) => (isObj(a.delta) && Number.isSafeInteger(a.delta.food) ? a.delta.food : 0);
function statedOrders(b) {
  const out = new Map();
  for (const [jid, a] of Object.entries(isObj(b.applications) ? b.applications : {})) {
    if (!isObj(a) || typeof a.order_id !== 'string') continue;
    const o = out.get(a.order_id) || { rid: a.rid, sale_food: 0, sold: false, apps: [] };
    if (BASE_FAMILIES.has(a.family)) { o.sale_food += foodOfDelta(a); o.sold = true; }
    o.apps.push({ ...a, jid }); out.set(a.order_id, o);
  }
  return out;
}
// REFUND SPLIT (owner 12-08: each movement shown ONCE, every label true) — the «Resumen» sale lines from the BASE applications only; every
// other application is ONE «Ajustes» row: refunds = the refund_charge rows, other = every other row. Served only when (a) the Resumen lines
// sum to the obligation and (b) refunds + other = the sum of the rows; else 503 bundle_mismatch (never a wrong number). Pure: no read.
const SALE_COMPS = ['food', 'commission', 'isv', 'fee', 'offer_credit'];
function splitOf(b, adj) {
  const base = Object.fromEntries(SALE_COMPS.map((k) => [k, 0])); const byRid = new Map();
  for (const a of Object.values(isObj(b.applications) ? b.applications : {})) {
    if (!isObj(a) || !BASE_FAMILIES.has(a.family)) continue;
    const d = isObj(a.delta) ? a.delta : {};
    for (const k of SALE_COMPS) if (Number.isSafeInteger(d[k])) base[k] += d[k];
    const r = byRid.get(a.rid) || { food: 0, orders: new Set() };
    r.food += foodOfDelta(a); if (typeof a.order_id === 'string') r.orders.add(a.order_id); byRid.set(a.rid, r);
  }
  let refunds = 0; let other = 0; let refundRows = 0; let otherRows = 0;
  for (const a of adj) { const v = rp(a.delta); if (KIND[a.family] === 'refund_charge') { refunds += v; refundRows += 1; } else { other += v; otherRows += 1; } }
  const adjustments = adj.reduce((sum, a) => sum + rp(a.delta), 0);
  // U2 field 8 (advisor 12-08): the row counts obey the same split — refund rows + other rows = every adjustment row («N movimientos» exact)
  const ok = SALE_COMPS.reduce((sum, k) => sum + base[k], 0) + refunds + other === b.obligation_cents && refunds + other === adjustments && refundRows + otherRows === adj.length;
  return { ok, base, refunds, other, adjustments, otherRows, byRid };
}
const adjustmentsOf = (apps) => apps.filter((a) => !BASE_FAMILIES.has(a.family))
  .sort((x, y) => (`${x.order_id || ''}|${x.family}` < `${y.order_id || ''}|${y.family}` ? -1 : 1));
const orderNo = async (db, id) => { const n = await val(db, `orders/${id}/display_number`); return Number.isFinite(n) ? n : null; };
// the ONE branch-name leaf read (S10 G1 reuses it: one read site, never a second `identity` line)
const branchNameOf = async (db, rid) => { const n = await val(db, `restaurants/${rid}/identity/name`); return typeof n === 'string' ? n : null; };
// the ONE brand-name leaf read (pagosAccess + S10 Q15 reuse it)
const brandNameOf = async (db, brandId) => { const n = await val(db, `brands/${brandId}/name`); return typeof n === 'string' ? n : null; };

// S10 (PLAN-payouts-s10-FINAL §2.7 + Appendix B 4): a refund row's `charge` — only when the row is a DISPUTABLE charge by the SAME money
// predicate the open uses (dispute-model chargeOf); its dispute read BY ID (≤ 1 read); while disputable with no dispute yet, review_bound by
// the SAME §2.1 predicate the open uses (≤ 2 leaf reads; only the boolean is returned — never the stamp, a uid or the status). The admin
// note, the evidence and the driver are never read into this answer.
// U2 fields 6 + 7 (MK-6 pending lines): the dispute's opened_at and decide_by (null while in review: the move removes it) — leaves of the record
// already read, no added read. U2 field 1: customer_reason only when `reason` (getPagosOrder; never on the statement rows).
async function chargeField(db, payee, b, rids, entry, a, now, { leaf = null, reason = false } = {}) {
  if (!DM.chargeOf(b, a.jid, rids)) return null;
  const until = DM.disputableUntil(entry);
  const d = await val(db, `${DM.ROOT}/${DM.disputeIdOf(payee, a.jid)}`);
  const dispute = isObj(d) ? { state: d.state, eligibility_review: d.eligibility === 'review', opened_at: intOrNull(d.opened_at), decide_by: intOrNull(d.decide_by),
    ...(Number.isSafeInteger(d.decided_at) ? { decided_at: d.decided_at } : {}), ...(isObj(d.decision) && typeof d.decision.code === 'string' ? { code: d.decision.code } : {}) } : null;
  const out = { charge_id: a.jid, disputable_until: until, dispute };
  if (!dispute && until !== null && now <= until) out.review_bound = DM.eligibilityOf(await DM.readDeliveryEvidence(db, a.order_id)) === 'review';
  if (reason) out.customer_reason = await customerReasonOf(leaf, a.order_id);
  return out;
}

// one guarded entry point: method, token, then the core; every thrown `reply` is the answer; anything else is 503 (codes only)
const core = (fn) => async (deps, req) => {
  try {
    if (!req || req.method !== 'GET') return reply(405, { error: 'method_not_allowed' });
    const ctx = await verifiedContext(deps, req);
    return await fn(deps, ctx, q(req), (deps.now || Date.now)());
  } catch (e) {
    if (e && e.reply) return e.reply;
    if (deps.log && deps.log.error) deps.log.error('pagos_read_failed', (e && e.code) || 'error');
    return reply(503, { error: 'unavailable' });
  }
};

// ── 1. pagosAccess() ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
// the candidate payees: every payee ever mapped to a rid the caller is discovered at (member_of — discovery only, never authorizes),
// read per rid through the log's indexed `rid` child; a payee is listed iff admitted NOW or in some committed week
async function candidates(db, uid, now) {
  const idx = await val(db, `member_of/${uid}`);
  const rids = new Set(Object.keys(isObj(idx) && isObj(idx.locations) ? idx.locations : {}));
  for (const b of Object.keys(isObj(idx) && isObj(idx.brands) ? idx.brands : {})) {
    const rec = await val(db, `brands/${b}/locations`);
    for (const [rid, st] of Object.entries(isObj(rec) ? rec : {})) if (st === 'member' || st === 'retired') rids.add(rid);
  }
  const payees = new Set();
  for (const es of await Promise.all([...rids].sort().map((rid) => logBy(db, 'rid', rid, now)))) for (const e of es) if (e.payee) payees.add(e.payee);
  return [...payees].sort();
}
const razonOf = async (db, payee) => { const r = REC.currentRev(await val(db, `${REC.NODE}/${payee}/revs`)); return r ? r.razon_social : null; };
// admitted NOW, else in some committed week (no per-week reads: the admitted epochs ∩ [first, head])
async function listable(A, db, payee, now) {
  const a = await A.admit(payee, now);
  if (a.ok) return a;
  const range = await rangeOf(db, payee);
  const spans = range ? await admittedSpans(A, payee, range) : [];
  return spans.length ? spans[0].adm : { ok: false };
}
const pagosAccessCore = core(async ({ db }, ctx, _q, now) => {
  const A = admission(db, ctx, now);
  const cands = await candidates(db, ctx.uid, now);
  const payees = [];
  for (const p of cands) {
    const a = await listable(A, db, p, now);
    if (!a.ok) continue;
    const name = await brandNameOf(db, a.brandIds[0]);   // the same read, in the same order as before
    payees.push({ payee_id: p, razon_social: await razonOf(db, p), brand_name: name, role: a.role, brand_ids: [...a.brandIds] });   // Codex #753 P2-2: the admission's OWN brand set (no read)
  }
  if (!payees.length) return reply(403, { error: 'no_access', razon_social: cands.length ? await razonOf(db, cands[0]) : null });
  return reply(200, { payees });
});

// ── 2. getPagos({ payee_id, before_week?, limit ≤ 6 }) ────────────────────────────────────────────────────────────────────────────
// walks the ADMITTED spans newest first: ≤ limit chain entries + bundles read, whatever the history
const getPagosCore = core(async ({ db }, ctx, query, now) => {
  const payee = payeeOf(query.payee_id);
  const before = query.before_week === undefined ? null : weekOf(query.before_week);
  const limit = intOf(query.limit, MAX_WEEKS, MAX_WEEKS);
  const A = admission(db, ctx, now);
  if (!(await listable(A, db, payee, now)).ok) throw err(403, 'no_access');
  const range = await rangeOf(db, payee);
  const weeks = [];
  let more = false;
  for (const span of range ? await admittedSpans(A, payee, range) : []) {
    const top = before && DL.prevWeek(before) < span.hi ? DL.prevWeek(before) : span.hi;   // before_week: strictly older weeks only
    for (let w = top; w >= span.lo; w = DL.prevWeek(w)) {
      if (weeks.length === limit) { more = true; break; }
      const entry = await entryOf(db, payee, w);
      if (!entry) throw err(503, 'unavailable');   // inside [first, head] the chain is contiguous: a gap is never guessed past
      const b = await verifiedBundle(db, payee, w, entry, span.adm.rids);
      const st = isObj(b.statement) ? b.statement : {};
      const { start, end } = DL.weekBounds(w);
      weeks.push({ week_id: w, range_from: start, range_to: end, held: false, total_cents: b.obligation_cents, payment: null,
        orders: Object.values(isObj(st.branches) ? st.branches : {}).reduce((s, x) => s + ((x && x.orders) || 0), 0),
        carried_count: Object.keys(isObj(b.carried) ? b.carried : {}).length });
    }
    if (more) break;
  }
  const pays = await paySnapshot(db, payee, (s) => Promise.all(weeks.map((x) => paymentOf(db, payee, s, x.week_id, x.total_cents))));
  weeks.forEach((x, i) => { x.payment = pays[i]; });
  // the HELD row (O-2; advisor 12-05): the week right after the chain head, overdue and not committed, admitted like any week (its own
  // W.end), first page only. Every money field is null — never 0: nothing about that week is known yet.
  if (before === null) {
    const lf = await val(db, `${ROOT}/live_from/${payee}`);
    const next = range ? DL.nextWeek(range.head) : (Number.isSafeInteger(lf) ? DL.weekOf(lf) : null);
    if (next && SC.overdue(next, now) && !(await entryOf(db, payee, next)) && (await A.admit(payee, DL.weekBounds(next).end)).ok) {
      const { start, end } = DL.weekBounds(next);
      weeks.unshift({ week_id: next, range_from: start, range_to: end, held: true, total_cents: null, orders: null, carried_count: null, payment: null });
    }
  }
  const rec = REC.currentRev(await val(db, `${REC.NODE}/${payee}/revs`));
  const m = REC.masked(rec);
  return reply(200, { header: { razon_social: m ? m.razon_social : null, bank: m ? m.bank : null }, weeks,
    next_before_week: more ? weeks[weeks.length - 1].week_id : null, payment: null });
});

// the admitted, verified bundle of (P, W) ⇒ { b, entry } — 403 before any ledger/payout read, 404 when W is not committed
async function weekBundle(db, ctx, payee, week, now) {
  const a = await admission(db, ctx, now).admit(payee, DL.weekBounds(week).end);
  if (!a.ok) throw err(403, 'no_access');
  const entry = await entryOf(db, payee, week);
  if (!entry) throw err(404, 'not_found');
  return { b: await verifiedBundle(db, payee, week, entry, a.rids), entry, rids: a.rids, role: a.role };
}

// a page of an IMMUTABLE list (the verified bundle never changes) by offset cursor (Codex #599 P3)
const offsetOf = (x, len) => { if (x === undefined) return 0; if (typeof x !== 'string' || !/^\d{1,6}$/.test(x) || Number(x) > len) throw err(400, 'bad_query'); return Number(x); };
const pageOf = (list, off, limit) => { const rows = list.slice(off, off + limit); return { rows, next_cursor: off + rows.length < list.length ? String(off + rows.length) : null }; };
const PARTS = new Set(['adjustments', 'carried', 'ncs']);

// the «Conciliación» card of W (§2.11): opening = Σ the obligations of the UNPAID weeks < W (the chain between paid_through and W,
// limitToFirst(13); > 12 ⇒ 503), each through its own verified bundle under W's admitted rids; movements = W's obligation; sent = W's own
// obligation when W is paid; closing = opening + movements − sent, so closing(W) = opening(next week).
async function conciliacion(db, payee, week, obligation, rids) {
  return paySnapshot(db, payee, async (s) => {
    const pt = typeof s.paid_through === 'string' ? s.paid_through : null;
    const before = DL.prevWeek(week);
    const rows = pt && pt >= before ? [] : await PC.chainAfter(db, payee, pt, before);
    if (rows.length > PC.MAX_UNPAID) throw err(503, 'unavailable');
    let opening = 0; const contributing = [];
    for (const { week: w, entry } of rows) {
      const ob = await verifiedBundle(db, payee, w, entry, rids);
      opening += ob.obligation_cents; contributing.push(w);
    }
    const pay = await paymentOf(db, payee, s, week, obligation);
    const sent = pay.state === 'paid' ? [{ amount_cents: obligation, paid_at: pay.paid_at }] : [];
    return { opening_cents: opening, opening_week_id: contributing.length === 1 ? contributing[0] : null, movements_cents: obligation, sent,
      closing_cents: opening + obligation - sent.reduce((t, x) => t + x.amount_cents, 0) };
  });
}

// ── 3. getStatement({ payee_id, week_id, part?, cursor?, limit ≤ 50 }) ───────────────────────────────────────────────────────────
// without `part`: the summary (whole) + the FIRST page of adjustments and carried orders; with `part`: one more page of that list
const getStatementCore = core(async ({ db }, ctx, query, now) => {
  const payee = payeeOf(query.payee_id); const week = weekOf(query.week_id);
  const part = query.part === undefined ? null : query.part;
  if (part !== null && !PARTS.has(part)) throw err(400, 'bad_query');
  const limit = part === null ? MAX_ROWS : intOf(query.limit, MAX_ROWS, MAX_ROWS);
  if (part === null && (query.cursor !== undefined || query.limit !== undefined)) throw err(400, 'bad_query');
  const { b, entry, rids } = await weekBundle(db, ctx, payee, week, now);
  const st = isObj(b.statement) ? b.statement : {}; const t = isObj(st.totals) ? st.totals : {};
  if (rp(t) !== b.obligation_cents) throw err(503, 'bundle_mismatch');
  const adj = adjustmentsOf(Object.entries(isObj(b.applications) ? b.applications : {}).filter(([, a]) => isObj(a)).map(([jid, a]) => ({ ...a, jid })));
  const carriedIn = isObj(b.carried) ? b.carried : {}; const carriedIds = Object.keys(carriedIn).sort();
  const leaf = leafOf(db);
  // U2 field 5: delivered_at on EVERY row (a fixed shape), read ONLY for a row that carries a charge — a plain row costs no read
  const adjRows = (page) => Promise.all(page.map(async (a) => { const charge = await chargeField(db, payee, b, rids, entry, a, now);
    return { kind: KIND[a.family] || 'other', order_ref: a.order_id || null, order_no: a.order_id ? await orderNo(db, a.order_id) : null, rid: a.rid || null,
      amount_cents: rp(a.delta), at: null, charge, delivered_at: charge ? await deliveredAtOf(leaf, a.order_id) : null, ...anuncioOf(a) }; }));
  const carriedRows = (page) => Promise.all(page.map(async (id) => ({ order_ref: id, order_no: await orderNo(db, id), reason: carriedIn[id].reason })));
  const docs = BV.documentsOf(b);   // null ⇔ a pre-S8b bundle
  const rd = FV.reader(db);
  const ncRows = (page) => Promise.all(page.map((d) => summaryOf(rd, d)));
  if (part !== null) {
    const list = part === 'adjustments' ? adj : part === 'carried' ? carriedIds : (docs ? docs.ncs : []);
    const pg = pageOf(list, offsetOf(query.cursor, list.length), limit);
    const rows = part === 'adjustments' ? await adjRows(pg.rows) : part === 'carried' ? await carriedRows(pg.rows) : await ncRows(pg.rows);
    return reply(200, { part, rows, next_cursor: pg.next_cursor });
  }
  const sp = splitOf(b, adj);
  if (!sp.ok) throw err(503, 'bundle_mismatch');   // the split never serves numbers that do not add up
  const branchesIn = isObj(st.branches) ? st.branches : {};
  const branches = await Promise.all(Object.keys(branchesIn).sort().map(async (rid) => {
    const name = await branchNameOf(db, rid);
    const c = isObj(branchesIn[rid].comp) ? branchesIn[rid].comp : {}; const sr = sp.byRid.get(rid);
    return { rid, name, orders: sr ? sr.orders.size : 0, food_cents: sr ? sr.food : 0, total_cents: rp(c) };   // the branch total still nets everything
  }));
  const ap = pageOf(adj, 0, limit); const cp = pageOf(carriedIds, 0, limit);
  const np = pageOf(docs ? docs.ncs : [], 0, limit);
  const [adjustments, carriedOrders, factura, ncs] = await Promise.all([adjRows(ap.rows), carriedRows(cp.rows), docs && docs.factura ? summaryOf(rd, docs.factura) : null, ncRows(np.rows)]);
  const documents = docs ? { factura, ncs, ncs_next_cursor: np.next_cursor } : null;
  const carried = { count: carriedIds.length, food_cents: null, to_week_id: DL.nextWeek(week), orders: carriedOrders, next_cursor: cp.next_cursor };
  const summary = { food_cents: sp.base.food, orders: branches.reduce((s, x) => s + x.orders, 0), branches: branches.length, commission_cents: sp.base.commission,
    isv_cents: sp.base.isv, card_fee_cents: sp.base.fee, offer_credit_cents: sp.base.offer_credit, refunds_cents: sp.refunds, other_adjustments_cents: sp.other,
    adjustments_cents: sp.adjustments, adjustments_count: adj.length, other_adjustments_count: sp.otherRows, total_cents: b.obligation_cents, factura_no: factura && factura.status === 'issued' ? factura.number : null };
  const payment = await conciliacion(db, payee, week, b.obligation_cents, rids);
  const { start, end } = DL.weekBounds(week);
  return reply(200, { week_id: week, range_from: start, range_to: end, published_at: Number.isSafeInteger(entry.committed_at) ? entry.committed_at : null,
    summary, branches, adjustments, adjustments_next_cursor: ap.next_cursor, carried, documents, payment });
});

// ── 4. getStatementOrders({ payee_id, week_id, rid, cursor?, limit ≤ 50 }) ────────────────────────────────────────────────────────
const getStatementOrdersCore = core(async ({ db }, ctx, query, now) => {
  const payee = payeeOf(query.payee_id); const week = weekOf(query.week_id); const rid = refOf(query.rid);
  const limit = intOf(query.limit, MAX_ROWS, MAX_ROWS);
  const { b } = await weekBundle(db, ctx, payee, week, now);
  const st = isObj(b.statement) ? b.statement : {};
  if (!isObj(st.branches) || !isObj(st.branches[rid])) throw err(404, 'not_found');
  // S8b (r5 §3, brief O-11): newest first by the frozen sale time, then order_ref; rows without a time last. The bundle is immutable, so
  // the cursor is an offset into this order (as getStatement's parts)
  const all = [...statedOrders(b).entries()].filter(([, o]) => o.rid === rid && o.sold).map(([id, o]) => ({ id, o, s: saleIn(b, id) }))
    .sort((x, y) => { const a = atOf(x.s); const c = atOf(y.s); if (a !== c) return a === null ? 1 : c === null ? -1 : c - a; return x.id < y.id ? -1 : 1; });
  const pg = pageOf(all, offsetOf(query.cursor, all.length), limit);
  const rows = await Promise.all(pg.rows.map(async ({ id, o, s }) => ({ order_ref: id, order_no: await orderNo(db, id), at: atOf(s), method: s && typeof s.method === 'string' ? s.method : null, food_cents: o.sale_food })));
  // the day groups: the WHOLE branch-week (never the page), newest day first; null when no stated order has a frozen day
  const byDay = new Map();
  for (const { o, s } of all) if (s && typeof s.day === 'string') { const d = byDay.get(s.day) || { day: s.day, orders: 0, food_cents: 0 }; d.orders += 1; d.food_cents += o.sale_food; byDay.set(s.day, d); }
  const days = byDay.size ? [...byDay.values()].sort((x, y) => (x.day < y.day ? 1 : -1)) : null;
  return reply(200, { total_orders: all.length, total_food_cents: all.reduce((sum, x) => sum + x.o.sale_food, 0), days, rows, next_cursor: pg.next_cursor });
});

// S8b-L: the order's priced item lines as the VERIFIED bundle froze them (the snapshot's catalog-labelled lines, comped reward lines
// at 0), else null (no lines frozen: a v1 snapshot, a label gap, an unbound cart — the honest state the screen already handles)
const itemsIn = (b, ref) => { const h = b && b.orders && b.orders[ref]; const l = h && Array.isArray(h.lines) ? h.lines : null;
  return l ? l.map((x) => ({ qty: x.qty, description: typeof x.description === 'string' ? x.description : null, line_gross_cents: x.line_gross_cents, comped: x.comped === true })) : null; };
// ── 5. getPagosOrder({ payee_id, week_id, order_ref }) ────────────────────────────────────────────────────────────────────────────
const getPagosOrderCore = core(async ({ db }, ctx, query, now) => {
  const payee = payeeOf(query.payee_id); const week = weekOf(query.week_id); const ref = refOf(query.order_ref);
  const { b, entry, rids } = await weekBundle(db, ctx, payee, week, now);
  const o = statedOrders(b).get(ref);
  if (!o) throw err(404, 'not_found');   // not stated in THIS verified week (carried, another week, another payee, unknown)
  const s = saleIn(b, ref); const leaf = leafOf(db);
  // S10 (§2.7): ≤ ORDER_ADJ_MAX adjustment rows + `more` (never unbounded); each disputable refund row carries its charge field (+ U2 field 1)
  const adjustments = await Promise.all(adjustmentsOf(o.apps).slice(0, ORDER_ADJ_MAX).map(async (a) => ({ kind: KIND[a.family] || 'other', amount_cents: rp(a.delta), week_id: week,
    charge: await chargeField(db, payee, b, rids, entry, a, now, { leaf, reason: true }) })));
  // U2 fields 2 + 4 (MK-6 «El pedido» card): ONLY when a row carries a charge — else null and no read
  const charged = adjustments.some((x) => x.charge !== null);
  return reply(200, { order_ref: ref, order_no: await orderNo(db, ref), items: itemsIn(b, ref), food_cents: o.sale_food, method: s && typeof s.method === 'string' ? s.method : null, times: null,
    delivered_at: charged ? await deliveredAtOf(leaf, ref) : null, total_cents: charged ? await frozenTotalOf(db, leaf, ref) : null,
    adjustments, more: adjustmentsOf(o.apps).length > ORDER_ADJ_MAX });
});

// ── 6. getFiscalDoc({ payee_id, week_id, doc_ref }) — S8b (r5 §6.2) ────────────────────────────────────────────────────────────────
// the SAME admission + verified bundle FIRST (no fiscal node is read before admission passes); 404 unless doc_ref is in THAT week's verified
// manifest; the fiscal fields through the ONE binding verifier (pending ⇒ all null). The recipient never carries the bank, the billing
// email or its revision key.
const DOC_REF_RE = /^[0-9a-f]{64}$/;
const getFiscalDocCore = core(async ({ db }, ctx, query, now) => {
  const payee = payeeOf(query.payee_id); const week = weekOf(query.week_id);
  if (typeof query.doc_ref !== 'string' || !DOC_REF_RE.test(query.doc_ref)) throw err(400, 'bad_query');
  const { b } = await weekBundle(db, ctx, payee, week, now);
  const docs = BV.documentsOf(b);
  const doc = docs ? [docs.factura, ...docs.ncs].find((d) => isObj(d) && d.doc_key === query.doc_ref) : null;
  if (!doc) throw err(404, 'not_found');
  const rd = FV.reader(db);
  const [v, original_number] = await Promise.all([FV.viewOf(rd, doc), FV.originalNumberOf(rd, doc)]);   // Codex #750: the original by ITS state only, as the list
  const r = isObj(doc.recipient) ? doc.recipient : null;
  const lines = await Promise.all((Array.isArray(doc.lines) ? doc.lines : []).map(async (l) => {
    const name = await branchNameOf(db, l.rid);
    return { rid: l.rid, name, commission_cents: l.commission_cents, isv_cents: l.isv_cents, orders: l.orders };
  }));
  const { start, end } = DL.weekBounds(week);
  return reply(200, { doc_ref: doc.doc_key, doc_type: doc.doc_type, status: v.status, number: v.number, issued_at: v.issued_at, cai: v.cai, range: v.range,
    fecha_limite: v.fecha_limite, issuer: v.issuer, recipient: r ? { razon_social: r.razon_social, rtn: r.rtn, address: r.address } : null,
    period: { week_id: week, from: start, to: end }, lines, ...(Array.isArray(doc.anuncio) ? { anuncio: doc.anuncio.map((x) => ({ rid: x.rid, booking_id: x.booking_id, week: x.week, net_cents: x.net_cents, isv_cents: x.isv_cents })) } : {}), totals: isObj(doc.totals) ? doc.totals : null,
    original: doc.doc_type === 'nc' ? { doc_ref: doc.original, number: original_number } : null, pdf: null });
});

// S10 (PLAN-payouts-s10-FINAL §2.3 step 1, §2.8): the disputes core reuses S11's complete verified-week path (never a copy)
module.exports = { customerReasonOf, leafOf, splitOf, pagosAccessCore, getPagosCore, getStatementCore, getStatementOrdersCore, getPagosOrderCore, getFiscalDocCore, BASE_FAMILIES,
  verifiedContext, err, reply, payeeOf, weekOf, weekBundle, entryOf, ORDER_ADJ_MAX, orderNo, branchNameOf, brandNameOf, verifiedBundle };
