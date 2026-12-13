'use strict';
// PLAN-anuncio-ledger r5 §3.1 / §3.3 — the Anuncio PUBLICATION (which payee's statement carries a decided booking) and the ONE work index.
//   ledger/payout/anuncio_publication/{booking_id}  CREATE-ONCE, ONE transaction: the single race point between the producer and the
//     owner's waive. The first committed value is THE winner; a loser reads it and acts on it:
//       { state: 'posted', payee_id, recognized_at }        proposed by the producer only when the map ALREADY proves the attribution
//       { state: 'closed', owner_decision_id, reason, at }  proposed by the owner's waive only — forbids any op, forever
//   ledger/payout/anuncio_work/{booking_id} = { stage: 'decide'|'publish'|'post', reason?, week, rid, since, inc }
//     created (idempotent) BEFORE a decision is written, deleted ONLY once the booking's money is terminal (its op exists, or `closed`).
//     An item with a `reason` is a HOLD (one Central alert). Decision reasons: switch_unprovable, comp_invalid, source_missing;
//     publication reason: attribution_pending; post reason: op_conflict (a different op at the canonical id — never overwritten).
// Ops come ONLY from committed winners (ledger/anuncio-decision.js opFromDecision(decision, publication)). No PII (ids, weeks, cents).
const MAP = require('./payee-map');
const SC = require('./seal-core');
const DL = require('../driver-ledger/ledger-core');
const { rangeOf } = require('./chain-range');
const D = require('./anuncio-decision');
const { fencedWrite } = require('./lease-fence');
const { ROOT, PUB, WORK, REFUND_WORK, DECISIONS, REFUNDS } = require('./anuncio-paths');   // the node names: ONE source

// The REFUND repair item (r5 §5; Codex #821 / #826) lives on its OWN node, ledger/payout/anuncio_refund_work/{booking_id} =
// { week, rid, since, approval, reason?, inc? }: the owner CLI creates it CARRYING the approval (ONE transaction, before the refund record);
// the producer records that approval and posts it, then deletes the item; it never expires. No charge-stage writer (a late or replayed
// worker included) can reach it: the class is removed by construction, never guarded.
const STAGES = Object.freeze(['decide', 'publish', 'post']);
const REASONS = Object.freeze([...D.HOLD_REASONS, 'attribution_pending', 'op_conflict']);   // op_conflict: a different op at the canonical id
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.length > 0;
const val = async (db, p) => (await db.ref(p).once('value')).val();
// a STORED publication, judged
const postedOk = (p) => isObj(p) && p.state === 'posted' && MAP.PAYEE_RE.test(String(p.payee_id)) && Number.isSafeInteger(p.recognized_at);
const closedOk = (p) => isObj(p) && p.state === 'closed' && isStr(p.owner_decision_id) && isStr(p.reason) && Number.isSafeInteger(p.at);
const publicationOk = (p) => postedOk(p) || closedOk(p);
const unavailable = () => Object.assign(new Error('anuncio-publication: unavailable'), { code: 'unavailable' });

// the map entries recorded BEFORE now, through the log's INDEXED children (rules .indexOn ["payee","rid"]) — never the whole log
async function logBy(db, child, value, now) {
  const v = (await db.ref(MAP.NODE).orderByChild(child).equalTo(value).once('value')).val();
  return MAP.entriesOf(v).filter((e) => e.recorded_at < now);
}
// rids(P, < t) — t EXCLUSIVE (a week's bound is W.end: an entry from exactly W.end is the next week's; payouts/pagos-core.js ridsBefore)
const ridsBefore = (entries, t) => new Set(entries.filter((e) => e.from < t).map((e) => e.rid));

/* the producer's candidate for a COMMITTED decision (§3.1) → { candidate: { state: 'posted', payee_id, recognized_at } } |
   { pending: 'attribution_pending' }; a failed read throws `unavailable` (nothing proposed). ALL must hold, the map as recorded before now:
     1. P = payeeAt(rid, weekStart(W)), and the rid is in P's set for W (ridsBefore(P's entries, weekEnd(W)));
     2. EVERY still-unsealed statement of P accepts the rid: with E = the start of P's EARLIEST unsealed week (the week after P's last
        committed seal, or live_from's week when none), the rid is in ridsBefore(P's entries, E) — an earlier unsealed statement may
        include a payee-level op whatever its recognition time (seal-core.js), so every statement that could receive it already lists it;
     3. liveGate(P.live_from, W) passes.
   Then recognized_at = weekEnd(W). Otherwise the item stays attribution_pending (re-evaluated every run). */
async function proposalFor(db, decision, now) {
  if (!D.decisionOk(decision)) throw Object.assign(new Error('anuncio-publication: malformed decision'), { code: 'bad_decision' });
  const { start, end } = DL.weekBounds(decision.week);
  let ridLog, liveFrom;
  try { ridLog = (await db.ref(MAP.NODE).orderByChild('rid').equalTo(decision.rid).once('value')).val(); } catch (_) { throw unavailable(); }
  const at = MAP.payeeAt(ridLog, decision.rid, start, { before: now });
  if (!at || !isStr(at.payee)) return { pending: 'attribution_pending' };
  const P = at.payee;
  let byPayee, range;
  try { [byPayee, liveFrom, range] = await Promise.all([logBy(db, 'payee', P, now), val(db, `${ROOT}/live_from/${P}`), rangeOf(db, P)]); } catch (_) { throw unavailable(); }
  if (!ridsBefore(byPayee, end).has(decision.rid)) return { pending: 'attribution_pending' };   // 1
  if (SC.liveGate(liveFrom, decision.week)) return { pending: 'attribution_pending' };             // 3 (also: no live_from ⇒ no E)
  const earliest = range ? DL.nextWeek(range.head) : DL.weekOf(liveFrom);
  if (!ridsBefore(byPayee, DL.weekBounds(earliest).start).has(decision.rid)) return { pending: 'attribution_pending' };   // 2
  return { candidate: { state: 'posted', payee_id: P, recognized_at: end } };
}

/* THE winner transaction: create-once. → { winner, mine } — winner = the COMMITTED publication (whoever proposed it), mine = this call's
   candidate won. A malformed stored value is never overwritten (throws: a person looks). */
async function propose(db, bookingId, candidate) {
  if (!(postedOk(candidate) || closedOk(candidate))) throw Object.assign(new Error('anuncio-publication: bad candidate'), { code: 'bad_candidate' });
  let mine = false;
  const tx = await db.ref(`${PUB}/${bookingId}`).transaction((cur) => {
    if (cur === null) { mine = true; return candidate; }
    mine = false; return undefined;
  });
  const winner = tx && tx.snapshot ? tx.snapshot.val() : null;
  if (!publicationOk(winner)) throw Object.assign(new Error('anuncio-publication: malformed publication'), { code: 'malformed_publication' });
  return { winner, mine: mine && !!(tx && tx.committed) };
}

// ── the work index ──────────────────────────────────────────────────────────────────────────────────────────────────────────
// create (idempotent) or MOVE an item, FENCED by the producer's incarnation (a stale worker never rewrites a newer one's item); `since` is
// kept from the first write; a reason set ⇒ a hold, cleared ⇒ none. → 'written' | 'stale'
async function putWork(db, bookingId, { stage, reason = null, week, rid, now, inc }) {
  if (!STAGES.includes(stage) || (reason !== null && !REASONS.includes(reason))) throw Object.assign(new Error('anuncio-publication: bad work item'), { code: 'bad_work' });
  return fencedWrite(db, `${WORK}/${bookingId}`, inc, (cur) => {
    const since = isObj(cur) && Number.isSafeInteger(cur.since) ? cur.since : now;
    return { stage, ...(reason ? { reason } : {}), week, rid, since };
  });
}
// delete an item at NODE (WORK, or REFUND_WORK) once its money is terminal — the same fence (a strictly higher incarnation's item is never
// deleted) → 'deleted' | 'stale'
async function dropAt(db, node, bookingId, inc) {
  let res = 'deleted';
  await db.ref(`${node}/${bookingId}`).transaction((cur) => {
    if (isObj(cur) && Number.isSafeInteger(cur.inc) && cur.inc > inc) { res = 'stale'; return undefined; }
    res = 'deleted'; return null;
  });
  return res;
}
const dropWork = (db, bookingId, inc) => dropAt(db, WORK, bookingId, inc);
const dropRefundWork = (db, bookingId, inc) => dropAt(db, REFUND_WORK, bookingId, inc);
// a HOLD on an existing refund item, fenced: its approval and fields kept, the reason set → 'written' | 'noop' (gone) | 'stale'
async function holdRefundWork(db, bookingId, reason, inc) {
  if (!REASONS.includes(reason)) throw Object.assign(new Error('anuncio-publication: bad work item'), { code: 'bad_work' });
  return fencedWrite(db, `${REFUND_WORK}/${bookingId}`, inc, (cur) => (isObj(cur) ? { ...cur, reason } : undefined));
}

module.exports = { ROOT, PUB, WORK, REFUND_WORK, DECISIONS, REFUNDS, STAGES, REASONS, ridsBefore, proposalFor, postedOk, closedOk, publicationOk, propose, putWork, dropWork, dropRefundWork, holdRefundWork };
