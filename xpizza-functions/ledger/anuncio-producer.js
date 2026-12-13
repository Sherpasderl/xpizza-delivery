'use strict';
// PLAN-anuncio-ledger r5 §3.2 / §3.3 / §3.4 (build step 3) — the Anuncio producer core (payoutAnuncioPost, daily 05:00 HN). I/O only around
// the pure rules (ledger/anuncio-decision.js) and the publication (ledger/anuncio-publication.js):
//   1. the LEASE (its own node) with a monotonic incarnation `inc`; every progress write is fenced by it (ledger/lease-fence.js), never a
//      financial body;
//   2. the CURSOR ledger/payout/anuncio_cursor = { week, inc } (created by the go-live step; absent ⇒ no week is decided): CLOSED weeks only
//      (weekEnd ≤ now), ≤ MAX_WEEKS per run, moved forward only after a TERMINAL result — no slot / a decision / a decision hold / a source
//      hold. A failed read stops the run where it is (the cursor stays);
//   3. the WORK walk: every open item is advanced — decided (re-evaluating a decision hold), published (the map + earliest-unsealed rule, or
//      attribution_pending), posted (the op from the COMMITTED decision + publication, build step 4a) and closed once its op exists, or
//      dropped once the publication is `closed`.
// An item with a `reason` is a HOLD and raises ONE Central alert (create-once). Source anomalies are week-keyed holds (§3.4). No PII.
const AM = require('../marketing/anuncio-model');
const DL = require('../driver-ledger/ledger-core');
const D = require('./anuncio-decision');
const AP = require('./anuncio-publication');
const LF = require('./lease-fence');
const OPS = require('./ops');
const { idOf } = require('./projector');

const ROOT = AP.ROOT;
const LEASE = `${ROOT}/anuncio_lease`;
const CURSOR = `${ROOT}/anuncio_cursor`;
const { SRC } = require('./anuncio-paths');
const SWITCH_LOG = 'platform_config/marketing/switch_log';
const LEASE_MS = 6 * 60000;     // ≥ the job's timeout
const MAX_WEEKS = 8;            // closed weeks decided per run
const WORK_PAGE = 200;          // open items walked per run (the index holds open items only)
const OBSERVED_MAX = 2048;      // a source hold's evidence, canonical JSON, truncated
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const val = async (db, p) => (await db.ref(p).once('value')).val();
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v === undefined ? null : v));

const holdAlert = (db, id, a) => db.ref(`dispatcher_alerts/${id}`).transaction((cur) => (cur === null ? a : undefined));

// the committed decision for a booking (create-once; the FIRST writer wins) → the stored decision
async function commitDecision(db, decision) {
  const tx = await db.ref(`${AP.DECISIONS}/${decision.booking_id}`).transaction((cur) => (cur === null ? decision : undefined));
  return tx && tx.snapshot ? tx.snapshot.val() : null;
}

/* advance ONE work item as far as the committed records allow → 'held' | 'pending' | 'post' | 'closed' | 'none' | 'stale'
   (a read failure throws: the caller stops). The record of truth is always the COMMITTED decision / publication, never a candidate. */
async function advance(db, id, { rid, week }, { inc, now, log }) {
  const put = async (stage, reason = null) => {
    const r = await AP.putWork(db, id, { stage, reason, week, rid, now, inc });
    if (r !== 'stale' && reason) await holdAlert(db, `anuncio_hold_${id}`, { type: 'anuncio_hold', booking_id: id, week, reason, created_at: now });
    return r;
  };
  let decision = await val(db, `${AP.DECISIONS}/${id}`);
  if (decision === null) {
    const booking = await val(db, `anuncio_bookings/${rid}/${id}`);
    const claim = await val(db, `anuncio_free_claims/${rid}/${AM.quarterOf(week)}`);
    const out = D.decideAuto({ id, booking, claim, log, now });
    if (out.none) return (await AP.dropWork(db, id, inc)) === 'stale' ? 'stale' : 'none';
    if (out.hold) return (await put('decide', out.hold)) === 'stale' ? 'stale' : 'held';
    decision = await commitDecision(db, out.decision);
  }
  if (!D.decisionOk(decision) || decision.rid !== rid || decision.week !== week) return (await put('decide', 'source_missing')) === 'stale' ? 'stale' : 'held';   // never overwritten: a person looks
  let pub = await val(db, `${AP.PUB}/${id}`);
  if (pub === null) {
    const p = await AP.proposalFor(db, decision, now);
    if (p.pending) return (await put('publish', p.pending)) === 'stale' ? 'stale' : 'pending';
    pub = (await AP.propose(db, id, p.candidate)).winner;
  }
  if (AP.closedOk(pub)) return (await AP.dropWork(db, id, inc)) === 'stale' ? 'stale' : 'closed';
  if (!AP.postedOk(pub)) throw Object.assign(new Error('anuncio-producer: malformed publication'), { code: 'malformed_publication' });
  // POST (§3.3 / §4): the op from the COMMITTED decision + publication; created or exists ⇒ the money is terminal ⇒ the item closes.
  // A different op at the canonical id (conflict) is never overwritten: a hold, a person looks.
  const op = D.opFromDecision(decision, pub);
  if (!op) throw Object.assign(new Error('anuncio-producer: no op from the committed records'), { code: 'malformed_publication' });
  const { outcome } = await OPS.createOp(db, op.family, op.key, op.body);
  if (outcome === 'conflict') return (await put('post', 'op_conflict')) === 'stale' ? 'stale' : 'held';
  return (await AP.dropWork(db, id, inc)) === 'stale' ? 'stale' : 'posted';
}

/* a REFUND item (r5 §5: the owner CLI's repair net) → 'posted' | 'held' | 'stale'. The item CARRIES the owner's approval (the CLI's ONE
   transaction, Codex #821): with no record yet, that approval is recorded (create-once; an earlier record wins) — never an expiry, so no
   retry can strand an approval. The op is a pure function of the committed decision + publication + refund record: a replay is `exists`. */
async function advanceRefund(db, id, item, { inc, now }) {
  const hold = async (reason) => {   // its OWN alert id: a charge hold's (create-once) alert never swallows it
    const r = await AP.holdRefundWork(db, id, reason, inc);
    if (r === 'written') await holdAlert(db, `anuncio_refund_hold_${id}`, { type: 'anuncio_hold', stage: 'refund', booking_id: id, week: item.week, reason, created_at: now });
    return r === 'stale' ? 'stale' : 'held';
  };
  let rec = await val(db, `${AP.REFUNDS}/${id}`);
  if (rec === null) {
    if (!D.refundRecordOk(item.approval, id)) return hold('source_missing');   // never written by the CLI: a person looks
    const tx = await db.ref(`${AP.REFUNDS}/${id}`).transaction((cur) => (cur === null ? item.approval : undefined));
    rec = tx && tx.snapshot ? tx.snapshot.val() : null;
  }
  const [decision, pub] = await Promise.all([val(db, `${AP.DECISIONS}/${id}`), val(db, `${AP.PUB}/${id}`)]);
  const op = D.refundOpOf(decision, pub, rec, idOf(D.CHARGE_FAMILY, id));
  if (!op) return hold('source_missing');
  const { outcome } = await OPS.createOp(db, op.family, op.key, op.body);
  if (outcome === 'conflict') return hold('op_conflict');
  return (await AP.dropRefundWork(db, id, inc)) === 'stale' ? 'stale' : 'posted';
}

// a source anomaly for a closed week (§3.4): week-keyed, the FIRST observation kept → 'written' | 'noop' | 'stale'
async function sourceHold(db, week, reason, slot, { inc, now }) {
  const observed = canon(slot).slice(0, OBSERVED_MAX);
  const r = await LF.fencedWrite(db, `${SRC}/${week}`, inc, (cur) => (isObj(cur) ? undefined : { reason, observed, since: now }));
  if (r !== 'stale') await holdAlert(db, `anuncio_source_hold_${week}`, { type: 'anuncio_source_hold', week, reason, created_at: now });
  return r;
}

// ONE closed week → a terminal result ('none' | 'source_hold' | advance's) or 'stale'; a read failure throws
async function decideWeek(db, week, ctx) {
  const slot = await val(db, `anuncio_slots/${week}`);
  if (slot === null) return 'none';
  if (!isObj(slot) || !AM.BOOKING_ID_RE.test(String(slot.booking_id)) || typeof slot.rid !== 'string' || !slot.rid) {
    return (await sourceHold(db, week, 'slot_malformed', slot, ctx)) === 'stale' ? 'stale' : 'source_hold';
  }
  const id = slot.booking_id;
  // a DECIDED booking advances from its committed records only — never a re-read of the booking, which the prune may have removed once
  // its money is terminal (a replayed week, Codex #821 class 3); advance checks the decision names this rid + week
  if ((await val(db, `${AP.DECISIONS}/${id}`)) !== null) return advance(db, id, { rid: slot.rid, week }, ctx);
  const booking = await val(db, `anuncio_bookings/${slot.rid}/${id}`);
  const b = D.bookingOf(id, booking);
  if (!b || b.rid !== slot.rid || b.week !== week) return (await sourceHold(db, week, 'booking_malformed', slot, ctx)) === 'stale' ? 'stale' : 'source_hold';
  // a cancelled booking (its cleanup unfinished) has no money: settled HERE, from this one read — never a work item, so the booking prune
  // (marketing/anuncio-retention.js) can never race a re-read of it (Codex #821 class 3)
  if (b.state === 'cancelled' || b.state === 'void') return 'none';
  // the item BEFORE the decision (§3.3): a crash between the two leaves an item the work walk re-decides
  if ((await val(db, `${AP.DECISIONS}/${id}`)) === null && (await val(db, `${AP.WORK}/${id}`)) === null) {
    if ((await AP.putWork(db, id, { stage: 'decide', week, rid: slot.rid, now: ctx.now, inc: ctx.inc })) === 'stale') return 'stale';
  }
  return advance(db, id, { rid: slot.rid, week }, ctx);
}

/* the owner's BIND of a source hold (§3.4, tools/payout-anuncio-core.js bindWeek) → 'applied' | 'skip' | 'stale': the bound booking gets a
   work item (as decideWeek would), then the hold is marked applied — the work walk decides, publishes and posts it from there */
async function applyBind(db, week, hold, ctx) {
  const b = hold.resolution;
  if (!isObj(b) || b.kind !== 'bind' || hold.applied === true || !AM.BOOKING_ID_RE.test(String(b.booking_id)) || typeof b.rid !== 'string') return 'skip';
  if ((await val(db, `${AP.DECISIONS}/${b.booking_id}`)) === null && (await val(db, `${AP.WORK}/${b.booking_id}`)) === null) {
    if ((await AP.putWork(db, b.booking_id, { stage: 'decide', week, rid: b.rid, now: ctx.now, inc: ctx.inc })) === 'stale') return 'stale';
  }
  const r = await LF.fencedWrite(db, `${SRC}/${week}`, ctx.inc, (cur) => (isObj(cur) && isObj(cur.resolution) && cur.applied !== true ? { ...cur, applied: true } : undefined));
  return r === 'stale' ? 'stale' : 'applied';
}

/* ONE run → { outcome: 'leased_elsewhere' } | { outcome: 'ran', live, weeks: [{ week, result }], work: { result: n }, stopped? } */
async function runAnuncioProducer({ db, now, invocationId }) {
  const t = now();
  const inc = await LF.takeLeaseAt(db, LEASE, LEASE_MS, invocationId, t);
  if (inc === null) return { outcome: 'leased_elsewhere' };
  const log = await val(db, SWITCH_LOG);
  const ctx = { inc, now: t, log };
  const weeks = []; let stopped = null;
  const cur = await val(db, CURSOR);
  const live = isObj(cur) && AM.WEEK_RE.test(String(cur.week));
  if (live) {
    let w = cur.week;
    while (weeks.length < MAX_WEEKS && DL.weekBounds(w).end <= t) {
      let result;
      try { result = await decideWeek(db, w, ctx); } catch (e) { stopped = (e && e.code) || 'error'; break; }
      weeks.push({ week: w, result });
      if (result === 'stale') { stopped = 'stale'; break; }
      const next = DL.nextWeek(w);
      const moved = await LF.fencedWrite(db, CURSOR, inc, (c) => (isObj(c) && c.week === w ? { week: next } : undefined));
      if (moved !== 'written') { stopped = moved === 'stale' ? 'stale' : 'cursor_moved'; break; }
      w = next;
    }
  }
  const work = {};
  if (stopped !== 'stale') {   // the owner's binds first (§3.4): a bound booking joins the work walk below in the SAME run
    const holds = (await db.ref(SRC).orderByKey().limitToFirst(WORK_PAGE).once('value')).val() || {};
    for (const [week, hold] of Object.entries(holds)) {
      if (!AM.WEEK_RE.test(week) || !isObj(hold)) continue;
      let r; try { r = await applyBind(db, week, hold, ctx); } catch (e) { r = 'error'; }
      if (r !== 'skip') work[`bind_${r}`] = (work[`bind_${r}`] || 0) + 1;
      if (r === 'stale') { stopped = 'stale'; break; }
    }
  }
  // the two work nodes, each walked by ITS flow (charge items, then the refund repair items — never one flow's writer on the other's node)
  for (const node of [AP.WORK, AP.REFUND_WORK]) {
    if (stopped === 'stale' || work.stale) break;
    const items = (await db.ref(node).orderByKey().limitToFirst(WORK_PAGE).once('value')).val() || {};
    for (const [id, item] of Object.entries(items)) {
      if (!isObj(item) || !AM.WEEK_RE.test(String(item.week)) || typeof item.rid !== 'string') { work.malformed = (work.malformed || 0) + 1; continue; }
      let r;
      try { r = node === AP.REFUND_WORK ? await advanceRefund(db, id, item, ctx) : await advance(db, id, item, ctx); } catch (e) { r = 'error'; }
      work[r] = (work[r] || 0) + 1;
      if (r === 'stale') break;
    }
  }
  return { outcome: 'ran', live, weeks, work, ...(stopped ? { stopped } : {}) };
}

module.exports = { LEASE, CURSOR, SRC, SWITCH_LOG, LEASE_MS, MAX_WEEKS, WORK_PAGE, OBSERVED_MAX, advance, advanceRefund, applyBind, decideWeek, sourceHold, runAnuncioProducer };
