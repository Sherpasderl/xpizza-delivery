'use strict';
// PAYOUTS S7 (PLAN-payouts-s7-FINAL, Codex #652 APPROVED) — the OWNER's manual payout, ONE payee at a time. The library behind
// tools/payout-batch.js and tools/payout-confirm.js, plus the per-week payment view the Pagos reads use.
//   · ONE mutable node per payee, `ledger/payout/pay/{payee}/state` (§2.1). Every accounting mutation (reserve, claim, paid, cancel,
//     resolve) is ONE transaction on it that checks, INSIDE the transaction, the owner's lease (holder + incarnation) and its own
//     predicates (§2.9), and bumps `ver` (the ACCOUNTING version; lease ops preserve it, §2.2).
//   · Immutable records are written FIRST under fresh random ids (batches/{id}, claims/{batch}/{claim}); only the one `state`
//     references is ever trusted (an orphan is never read). Derived marks (weeks/{W}) and events are written AFTER, idempotently.
//   · A dry run is READ-ONLY (no lease, no alert) and prints a plan hash; `--apply --plan <hash>` recomputes under the lease and refuses
//     `plan_changed` on any difference (§2.3).
//   · The fiscal gate fails CLOSED (§2.4); a known negative week is never paid around (§2.5); confirming / held never cancel themselves;
//     the only not-sent exit is the tombstone-first resolve (§2.7).
//   · The deposit reference is read from stdin or a no-echo prompt, normalised and HASHED; the raw value is never stored, logged or
//     echoed (§2.10). Output is whitelisted: payee, weeks, amounts, batch id, state, codes, bank_name, last4.
// The seal, its commit and the bundles are never written here (Option B, advisor 12-05: the hand-back shows the 11 seal files unchanged).
const crypto = require('crypto');
const SC = require('../ledger/seal-core');
const BV = require('../ledger/bundle-verify');
const FV = require('../fiscal/binding-verify');
const OPS = require('../ledger/ops');
const MAP = require('../ledger/payee-map');
const REC = require('../ledger/payee-record');
const { idOf } = require('../ledger/projector');
const DL = require('../driver-ledger/ledger-core');
const { hnDate } = require('./pay-calendar');

const ROOT = 'ledger/payout/pay';
const CHAIN = (payee) => `${BV.ROOT}/payees/${payee}/chain`;
const P = (payee) => `${ROOT}/${payee}`;
const LEASE_MS = 10 * 60000;
const MAX_UNPAID = 12;                                   // a 13th unpaid committed week ⇒ hold(backlog)
const REF_RE = /^[A-Z0-9]{4,40}$/;
const ID_RE = /^[0-9a-f]{32}$/;
const ACTIVE_STATES = new Set(['reserved', 'confirming', 'held']);
const TOMBSTONE = 'disbursement_not_sent';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const int = (x) => Number.isSafeInteger(x);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const val = async (db, p) => (await db.ref(p).once('value')).val();
const sum = (o) => Object.values(isObj(o) ? o : {}).reduce((s, x) => s + x, 0);
const verOf = (s) => (isObj(s) && int(s.ver) ? s.ver : 0);
const refusal = (code) => Object.assign(new Error(`refused: ${code}`), { refusal: code });

// ── pure helpers ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// the deposit reference (§2.10, r2 §2.9): NFKC; strip spaces, '-', '.', '/'; uppercase; ^[A-Z0-9]{4,40}$ ⇒ the normalised form | null
function normRef(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.normalize('NFKC').replace(/[\s\-./]/g, '').toUpperCase();
  return REF_RE.test(s) ? s : null;
}
const refHashOf = (norm) => sha(`sherpa-disbursement-ref:v1:${norm}`);

// the current payee revision's bank ⇒ the binding { rev, digest, last4, bank_name } | null (bank_missing). The digest covers the BANK
// fields alone, so a billing-only revision changes nothing (§2.5 step 4).
function bankBinding(revs) {
  const rec = REC.currentRev(revs);
  if (!rec || !isObj(rec.bank)) return null;
  const bank = Object.fromEntries(REC.BANK_FIELDS.map((k) => [k, rec.bank[k]]));
  return { rev: rec.key, digest: sha(SC.canon(bank)), last4: bank.account_number.slice(-4), bank_name: bank.bank_name };
}

// §2.4 step 1 — S7's structural guard on the RAW manifest, BEFORE the pinned documentsOf ⇒ null | code
function manifestProblem(b) {
  if (!isObj(b) || b.manifest === undefined) return 'doc_manifest_absent';
  const m = b.manifest;
  if (!isObj(m) || !SC.manifestVersionOk(m.v) || m.complete !== true) return 'doc_manifest_invalid';
  if (Object.keys(m).some((k) => !['v', 'complete', 'factura', 'ncs'].includes(k))) return 'doc_manifest_invalid';
  if ('factura' in m && !isObj(m.factura)) return 'doc_manifest_invalid';
  if ('ncs' in m && !(isObj(m.ncs) && Object.values(m.ncs).every(isObj))) return 'doc_manifest_invalid';
  return null;
}
// §2.4 — the whole fiscal gate for ONE verified week ⇒ null (eligible) | code
async function weekGate(rd, b, payee, week) {
  const mp = manifestProblem(b);
  if (mp) return mp;
  const d = BV.documentsOf(b);
  if (d === null) return 'doc_manifest_absent';
  if (d === 'bad') return 'doc_manifest_invalid';
  for (const doc of [...(d.factura ? [d.factura] : []), ...d.ncs]) {
    const p = BV.docProblem(doc, payee, week);
    if (p) return `doc_invalid:${p}`;
    if (doc.hold !== undefined) return doc.hold === 'recipient_missing' ? 'doc_hold_recipient_missing' : 'doc_pending';
    if ((await FV.viewOf(rd, doc)).status !== 'issued') return 'doc_pending';
  }
  return null;
}

// §2.3 — the canonical plan payload ⇒ its hash
const planHashOf = (payload) => sha(SC.canon(payload));

// the frozen disbursement instruction (§2.6 step 3) — validated against the OPS schema before any claim
function instructionOf({ payee, rid, amount, recognizedAt, batchId }) {
  return { payee_id: payee, rid, recognized_at: recognizedAt,
    lines: [{ account: 'restaurant_payable', dr: amount }, { account: 'bank', cr: amount }], source_ref: batchId, links: { batch_id: batchId } };
}
// the disbursement rid (advisor 12-05; r2 §2.4): the LOWEST rid mapped to the payee at `at`, via payee-map ⇒ rid | null
function ridOf(log, payee, at) {
  const rids = [...new Set(MAP.entriesOf(log).map((e) => e.rid))].filter((rid) => { const p = MAP.payeeAt(log, rid, at); return p && p.payee === payee; });
  return rids.sort()[0] || null;
}
// Codex #679 P1 (rule 17): a claim's frozen instruction must BE the frozen batch's disbursement — the batch amount on both lines, the two
// accounts, the payee, the batch id, its own claim time (after the batch's last week) and a rid mapped to the payee at that time — else it
// is never posted and the batch is held. `log` = the payee-map node. ⇒ null | 'instruction_mismatch'
function instructionProblem(c, a, payee, log) {
  const o = isObj(c) && isObj(c.op) ? c.op : null;
  if (!o || typeof o.rid !== 'string' || !int(o.recognized_at) || o.recognized_at !== c.at) return 'instruction_mismatch';
  const last = Object.keys(isObj(a.weeks) ? a.weeks : {}).sort().pop();
  if (!last || !(o.recognized_at >= DL.weekBounds(last).end)) return 'instruction_mismatch';
  const mapped = MAP.payeeAt(log, o.rid, o.recognized_at);
  if (!mapped || mapped.payee !== payee) return 'instruction_mismatch';
  const want = instructionOf({ payee, rid: o.rid, amount: a.amount_cents, recognizedAt: o.recognized_at, batchId: a.batch_id });
  return SC.canon(o) === SC.canon(want) && !OPS.invalidReason({ ...o, family: 'disbursement' }) ? null : 'instruction_mismatch';
}
// §2.7: the ONE owner alert id of a confirming / held (uncertain) batch, per HN day — the immediate alert and the daily reminder share it
const unresolvedAlertId = (payee, batchId, at) => `payout_batch_unresolved_${payee}_${batchId}_${hnDate(at)}`;
const tombstoneOf = ({ batchId, refHash, payee, at, actor }) => ({ tombstone: TOMBSTONE, batch_id: batchId, ref_hash: refHash, payee_key: sha(payee), tombstoned_at: at, actor });
const isOwnTombstone = (op, active, payee) => isObj(op) && op.tombstone === TOMBSTONE && isObj(active) && isObj(active.claim)
  && op.batch_id === active.batch_id && op.ref_hash === active.claim.ref_hash && op.payee_key === sha(payee);
const sameOp = (stored, instr) => { if (!isObj(stored)) return false; const { recorded_at: _r, ...s } = stored; return SC.canon(s) === SC.canon({ ...instr, family: 'disbursement' }); };

// ── the state transactions (pure updaters; `out.outcome` carries the result) ─────────────────────────────────────────────────
// The SDK's FIRST pass may see its empty local cache (null). A REFUSAL on null returns null unchanged, so the transaction reruns on the
// server value (a node that is truly absent stays absent and the outcome stays the refusal) — never a local abort on a guess.
const held = (cur, me) => isObj(cur) && isObj(cur.lease) && cur.lease.holder === me.holder && cur.lease.inc === me.inc;

function acquireTx(holder, clock, out) {
  return (cur) => {
    const now = clock();   // the acceptance instant, evaluated in THIS attempt
    if (isObj(cur) && isObj(cur.lease) && int(cur.lease.expires_at) && cur.lease.expires_at > now) { out.outcome = 'payout_busy'; return undefined; }
    const base = isObj(cur) ? cur : { ver: 0, totals: { paid_obligations_cents: 0, disbursed_cents: 0 } };
    const inc = (int(base.inc) ? base.inc : 0) + 1;
    out.outcome = 'acquired'; out.inc = inc;
    return { ...base, inc, lease: { holder, inc, expires_at: now + LEASE_MS } };   // `ver` preserved (§2.2)
  };
}
function refreshTx(me, clock, out) {
  return (cur) => {
    if (cur === null) { out.outcome = 'lease_lost'; return null; }
    if (!held(cur, me)) { out.outcome = 'lease_lost'; return undefined; }
    out.outcome = 'ok'; return { ...cur, lease: { ...cur.lease, expires_at: clock() + LEASE_MS } };
  };
}
function releaseTx(me, out) {
  return (cur) => {
    if (cur === null) { out.outcome = 'lease_lost'; return null; }
    if (!held(cur, me)) { out.outcome = 'lease_lost'; return undefined; }
    const { lease: _l, ...rest } = cur; out.outcome = 'ok'; return rest;
  };
}
// an ACCOUNTING transaction: the lease fence, then `check` (⇒ a refusal code | null), then `apply`; `ver` + 1
function accountingTx(me, check, apply, out) {
  return (cur) => {
    if (cur === null) { out.outcome = 'lease_lost'; return null; }
    if (!held(cur, me)) { out.outcome = 'lease_lost'; return undefined; }
    const why = check(cur);
    if (why) { out.outcome = why; return undefined; }
    const ver = verOf(cur) + 1;
    out.outcome = 'ok'; out.ver = ver;
    return { ...apply(cur, ver), ver };
  };
}
const activeOf = (s) => (isObj(s) && isObj(s.active) ? s.active : null);
const reserveTx = (me, { expectPaidThrough, active }, out) => accountingTx(me,
  (cur) => (activeOf(cur) ? 'batch_active' : (cur.paid_through || null) !== expectPaidThrough ? 'paid_through_moved' : null),
  (cur) => ({ ...cur, active }), out);
const claimTx = (me, { batchId, claim }, out) => accountingTx(me,
  (cur) => { const a = activeOf(cur); return !a || a.batch_id !== batchId ? 'batch_moved' : a.state !== 'reserved' ? 'state_moved' : null; },
  (cur) => ({ ...cur, active: { ...cur.active, state: 'confirming', claim } }), out);
const paidTx = (me, { batchId, claimId, lastWeek, amount, lastPaid, ev }, out) => accountingTx(me,
  (cur) => {
    const a = activeOf(cur);
    if (!a || a.batch_id !== batchId) return 'batch_moved';
    if (a.state !== 'confirming' && a.state !== 'held') return 'state_moved';
    if (!isObj(a.claim) || a.claim.claim_id !== claimId) return 'claim_moved';
    const t = isObj(cur.totals) ? cur.totals : {};
    if (!int((t.paid_obligations_cents || 0) + amount) || !int((t.disbursed_cents || 0) + amount)) return 'unsafe_integer';
    return null;
  },
  (cur, ver) => { const t = isObj(cur.totals) ? cur.totals : {};
    return { ...cur, active: null, paid_through: lastWeek,
      totals: { paid_obligations_cents: (t.paid_obligations_cents || 0) + amount, disbursed_cents: (t.disbursed_cents || 0) + amount },
      last_paid: lastPaid, last_terminal: { batch_id: batchId, outcome: 'paid', ver, ...(isObj(ev) ? { event: ev } : {}) } }; }, out);
const cancelTx = (me, { batchId, ev }, out) => accountingTx(me,
  (cur) => { const a = activeOf(cur); return !a || a.batch_id !== batchId ? 'batch_moved' : a.state !== 'reserved' || a.claim ? 'state_moved' : null; },
  (cur, ver) => ({ ...cur, active: null, last_terminal: { batch_id: batchId, outcome: 'cancelled', ver, ...(isObj(ev) ? { event: ev } : {}) } }), out);
const resolveTx = (me, { batchId, opId, ev }, out) => accountingTx(me,
  (cur) => { const a = activeOf(cur);
    if (!a || a.batch_id !== batchId) return 'batch_moved';
    if (a.state !== 'confirming' && a.state !== 'held') return 'state_moved';
    return !isObj(a.claim) || a.claim.op_id !== opId ? 'claim_moved' : null; },
  (cur, ver) => ({ ...cur, active: null, last_terminal: { batch_id: batchId, outcome: 'not_sent', ver, op_id: opId, ...(isObj(ev) ? { event: ev } : {}) } }), out);
// a hold is not an accounting mutation (§2.2 lists the five): the lease + batch fence, `ver` unchanged
function holdTx(me, { batchId, code, at }, out) {
  return (cur) => {
    if (cur === null) { out.outcome = 'lease_lost'; return null; }
    if (!held(cur, me)) { out.outcome = 'lease_lost'; return undefined; }
    const a = activeOf(cur);
    if (!a || a.batch_id !== batchId || (a.state !== 'confirming' && a.state !== 'held')) { out.outcome = 'state_moved'; return undefined; }
    out.outcome = 'ok'; return { ...cur, active: { ...a, state: 'held', hold: { code, at } } };
  };
}

// ── the lease, as one object per command run ─────────────────────────────────────────────────────────────────────────────────
function lease(db, payee, clock, holder) {
  const me = { holder, inc: null };
  const S = `${P(payee)}/state`;
  return {
    me,
    async run(make, args) { const out = {}; await db.ref(S).transaction(make(me, args, out)); return out; },
    async refresh() { const out = {}; await db.ref(S).transaction(refreshTx(me, clock, out)); if (out.outcome !== 'ok') throw refusal('lease_lost'); },
    async release() { const out = {}; await db.ref(S).transaction(releaseTx(me, out)); return out; },
  };
}
async function acquire(db, payee, clock, holder) {
  const L = lease(db, payee, clock, holder);
  const out = {}; await db.ref(`${P(payee)}/state`).transaction(acquireTx(holder, clock, out));
  if (out.outcome !== 'acquired') throw refusal(out.outcome || 'payout_busy');
  L.me.inc = out.inc;
  return L;
}

// ── reads ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// the committed weeks after paid_through, oldest first, at most MAX_UNPAID + 1 rows (the chain is keyed by contiguous week ids, so
// startAt(nextWeek(paid_through)) is exactly startAfter(paid_through))
async function chainAfter(db, payee, paidThrough, upTo = null) {
  // every week key is W…: 'W' starts before the first and 'W\uf8ff' ends after the last, so ONE well-formed range query (a resolvable
  // receiver for the rtdb-gate scan) covers «no paid_through» and «no upper bound»
  const start = paidThrough ? DL.nextWeek(paidThrough) : 'W';
  const v = (await db.ref(CHAIN(payee)).orderByKey().startAt(start).endAt(upTo || 'W\uf8ff').limitToFirst(MAX_UNPAID + 1).once('value')).val();
  return Object.keys(isObj(v) ? v : {}).sort().map((week) => ({ week, entry: v[week] }));
}
// ONE committed week through its verified bundle ⇒ { ok, b, obligation } | { ok: false, code }
async function verifiedWeek(db, payee, week, entry) {
  const r = await BV.readVerified(db, payee, week, entry);
  if (!r.ok) return { ok: false, code: 'bundle_unverified' };
  const b = r.bundle; const st = isObj(b.statement) ? b.statement : {};
  if (!int(b.obligation_cents) || SC.rpOf(isObj(st.totals) ? st.totals : {}) !== b.obligation_cents) return { ok: false, code: 'bundle_unverified' };
  return { ok: true, b, obligation: b.obligation_cents };
}

// §2.8 — the BOUNDED consistency proof ⇒ { ok: true } | { ok: false, code }. Reads: state (given) + active (batch, claim, op) + last_paid
// (batch, claim, op) + the last terminal's op when not_sent; never history-wide.
async function checkOf(db, payee, state) {
  if (!isObj(state)) return { ok: true };
  const t = isObj(state.totals) ? state.totals : {};
  if ((t.paid_obligations_cents || 0) !== (t.disbursed_cents || 0)) return { ok: false, code: 'totals' };
  const a = activeOf(state);
  if (a) {
    if (!ACTIVE_STATES.has(a.state)) return { ok: false, code: 'active_state' };
    const rec = await val(db, `${P(payee)}/batches/${a.batch_id}`);
    if (!isObj(rec) || SC.canon(rec.weeks) !== SC.canon(a.weeks) || rec.amount_cents !== a.amount_cents || sum(a.weeks) !== a.amount_cents) return { ok: false, code: 'active_batch' };
    if (state.paid_through && Object.keys(a.weeks).some((w) => w <= state.paid_through)) return { ok: false, code: 'active_weeks' };
    if (isObj(a.claim)) {
      const c = await val(db, `${P(payee)}/claims/${a.batch_id}/${a.claim.claim_id}`);
      if (!isObj(c) || c.ref_hash !== a.claim.ref_hash || c.op_id !== a.claim.op_id) return { ok: false, code: 'active_claim' };
      const op = await val(db, `${OPS.NODE}/${a.claim.op_id}`);
      const foreignOk = a.state === 'held' && isObj(a.hold) && a.hold.code === 'deposit_ref_conflict';
      if (op !== null && !sameOp(op, c.op) && !isOwnTombstone(op, a, payee) && !foreignOk) return { ok: false, code: 'active_op' };
    } else if (a.state !== 'reserved') return { ok: false, code: 'active_claim' };
  }
  const lp = isObj(state.last_paid) ? state.last_paid : null;
  if (lp) {
    const [rec, c, op] = await Promise.all([val(db, `${P(payee)}/batches/${lp.batch_id}`), val(db, `${P(payee)}/claims/${lp.batch_id}/${lp.claim_id}`), val(db, `${OPS.NODE}/${lp.op_id}`)]);
    if (!isObj(rec) || !isObj(c) || c.op_id !== lp.op_id) return { ok: false, code: 'paid_batch' };
    const line = isObj(c.op) && Array.isArray(c.op.lines) && isObj(c.op.lines[0]) ? c.op.lines[0].dr : null;
    if (sum(rec.weeks) !== rec.amount_cents || line !== rec.amount_cents) return { ok: false, code: 'amount_mismatch' };
    if (op === null) return { ok: false, code: 'paid_op_missing' };
    if (!sameOp(op, c.op)) return { ok: false, code: 'op_mismatch' };
    const marks = await Promise.all(Object.keys(rec.weeks).map((w) => val(db, `${P(payee)}/weeks/${w}`)));
    if (marks.some((m) => m !== null && (!isObj(m) || m.batch_id !== lp.batch_id))) return { ok: false, code: 'duplicate_week' };
  }
  const lt = isObj(state.last_terminal) ? state.last_terminal : null;
  if (lt && lt.outcome === 'not_sent') {
    const op = await val(db, `${OPS.NODE}/${lt.op_id}`);
    if (!isObj(op) || op.tombstone !== TOMBSTONE || op.batch_id !== lt.batch_id || op.payee_key !== sha(payee)) return { ok: false, code: 'not_sent_tombstone' };
  }
  return { ok: true };
}

// the derived records of the LAST transition (idempotent; apply only): last_paid's week marks + the last terminal's event — EXACTLY the body
// its transaction persisted (kind, actor, affirmation; Codex #679 P2), never one rebuilt from the recovering command
async function completeDerived(db, payee, state, actor) {
  if (!isObj(state)) return;
  const lp = isObj(state.last_paid) ? state.last_paid : null;
  if (lp) {
    const rec = await val(db, `${P(payee)}/batches/${lp.batch_id}`);
    for (const w of Object.keys(isObj(rec) && isObj(rec.weeks) ? rec.weeks : {}).sort()) {
      await db.ref(`${P(payee)}/weeks/${w}`).transaction((cur) => (cur === null ? { batch_id: lp.batch_id, paid_at: lp.paid_at } : undefined));
    }
  }
  const lt = isObj(state.last_terminal) ? state.last_terminal : null;
  if (lt) await event(db, payee, lt.ver, isObj(lt.event) ? { ...lt.event, batch_id: lt.batch_id } : { kind: lt.outcome, batch_id: lt.batch_id, actor });
}
const eventKey = (ver, suffix = '') => `e${String(ver).padStart(7, '0')}${suffix}`;
async function event(db, payee, ver, body, suffix = '') {
  await db.ref(`${P(payee)}/events/${eventKey(ver, suffix)}`).transaction((cur) => (cur === null ? { ...body, at: { '.sv': 'timestamp' } } : undefined));
}
async function alert(db, id, payee, code) {
  await db.ref(`dispatcher_alerts/${id}`).transaction((cur) => (cur === null ? { type: 'payout', payee, code, created_at: { '.sv': 'timestamp' } } : undefined));
}

// ── §2.5 the batch plan (read-only) ─────────────────────────────────────────────────────────────────────────────────────────
// ⇒ { outcome: 'batch', weeks: { W: cents }, amount, cutoff_week, bank } | { outcome: 'nothing_to_pay' | 'blocked', code, week? }
async function planBatch(db, payee, state) {
  const paidThrough = isObj(state) && state.paid_through ? state.paid_through : null;
  const rows = await chainAfter(db, payee, paidThrough);
  if (rows.length > MAX_UNPAID) return { outcome: 'blocked', code: 'backlog' };
  if (!rows.length) return { outcome: 'nothing_to_pay', code: 'no_open_weeks' };
  const cutoff = rows[rows.length - 1].week;
  const rd = FV.reader(db);
  const weeks = [];
  for (const { week, entry } of rows) {
    const v = await verifiedWeek(db, payee, week, entry);
    if (!v.ok) return { outcome: 'blocked', code: v.code, week };
    weeks.push({ week, obligation: v.obligation, gate: await weekGate(rd, v.b, payee, week) });
  }
  const firstBlocked = weeks.findIndex((w) => w.gate !== null);
  const E = firstBlocked < 0 ? weeks : weeks.slice(0, firstBlocked);
  const after = firstBlocked < 0 ? [] : weeks.slice(firstBlocked);
  const negative = after.find((w) => w.obligation < 0);
  if (negative) return { outcome: 'blocked', code: 'negative_left_out', week: negative.week, cutoff_week: cutoff };
  const amount = E.reduce((s, w) => s + w.obligation, 0);
  const blocking = firstBlocked < 0 ? null : { week: weeks[firstBlocked].week, code: weeks[firstBlocked].gate };
  if (!int(amount)) return { outcome: 'blocked', code: 'unsafe_integer' };
  if (amount <= 0) return { outcome: 'nothing_to_pay', code: E.length ? 'nonpositive' : blocking.code, blocking, cutoff_week: cutoff };
  const bank = bankBinding(await val(db, `${REC.NODE}/${payee}/revs`));
  if (!bank) return { outcome: 'blocked', code: 'bank_missing' };
  return { outcome: 'batch', weeks: Object.fromEntries(E.map((w) => [w.week, w.obligation])), amount, cutoff_week: cutoff, bank, blocking };
}

module.exports = {
  ROOT, CHAIN, LEASE_MS, MAX_UNPAID, TOMBSTONE, ID_RE, ACTIVE_STATES,
  normRef, refHashOf, bankBinding, manifestProblem, weekGate, planHashOf, instructionOf, instructionProblem, unresolvedAlertId, ridOf, tombstoneOf, isOwnTombstone, sameOp,
  acquireTx, refreshTx, releaseTx, reserveTx, claimTx, paidTx, cancelTx, resolveTx, holdTx,
  lease, acquire, chainAfter, verifiedWeek, checkOf, completeDerived, event, eventKey, alert, planBatch, activeOf, P,
};
