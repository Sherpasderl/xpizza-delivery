'use strict';
// PLAN-anuncio-ledger r5 §5 (build step 6) — the core of the owner's Anuncio CLI (tools/payout-anuncio.js is only its project guard + real
// dependencies). Every write is CREATE-ONCE through the SAME records the producer uses (never an edit), carries the owner's
// --decision <id> and --reason <code>, and acts only on an EXISTING closed-week hold. Output is value-free (ids, codes, counts).
//   waive <booking_id>    an open work item WITH a hold reason names the booking (its week is closed by construction):
//                           decide-stage hold  ⇒ the decision `waived_owner` (zero), create-once — the producer then publishes and posts it
//                           publish-stage hold ⇒ the publication `closed`, through the SAME create-once winner transaction (§3.1);
//                                                a `posted` winner refuses (publication_posted) and nothing changes
//                           post-stage hold (op_conflict) ⇒ refused: a different op sits at the canonical id, a person investigates
//   refund <booking_id>   only for a decision `charge` whose publication is `posted` AND whose charge op EXISTS equal to the committed records
//                         (ops.js does not verify links.original, so the CLI does), with no open item. Order: the repair item WITH the
//                         approval (ONE create-only transaction: the approval is committed there; an existing repair item's approval is the
//                         first and stands) → the refund record = that approval (create-once; an earlier record wins) → the op (a pure
//                         function of decision + publication + record) → the item deleted. A crash anywhere after the first transaction is
//                         finished by the producer (advanceRefund records the item's approval and posts it); a repair item never expires.
//   bind-week <week> --booking <id> --rid <rid>   (§3.4) only on an UNRESOLVED source hold of that week, for a booking record that EXISTS,
//                         names this week and is `reserved`: records the resolution on the hold; the producer then decides, publishes and
//                         posts that booking normally (auto rules, closed week)
//   close-week <week>     no money: records the resolution. A resolved hold is never re-resolved.
// Apart from that repair item, the CLI never writes the work index (the producer's, fenced by its incarnation): the next producer run settles the item from the
// committed records. Time is the SERVER's (tools/payout-payee-core.js serverClock).
const D = require('../ledger/anuncio-decision');
const AP = require('../ledger/anuncio-publication');
const PR = require('../ledger/anuncio-producer');
const AM = require('../marketing/anuncio-model');
const OPS = require('../ledger/ops');
const { idOf } = require('../ledger/projector');
const { statedProjectsOk, serverClock } = require('./payout-payee-core');
const { payoutOwner } = require('./payout-owner-gate');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const val = async (db, p) => (await db.ref(p).once('value')).val();
const DECISION_RE = /^[A-Za-z0-9_-]{3,64}$/;   // the owner's decision reference (a ticket / note id): never free text
const REASON_RE = /^[a-z][a-z0-9_]{2,39}$/;    // a reason CODE
const refused = (codes) => Object.assign(new Error(`refused: ${codes.join(',')}`), { code: 'refused', codes });
const COMMANDS = Object.freeze(['waive', 'refund', 'bind-week', 'close-week']);
const WEEK_COMMANDS = new Set(['bind-week', 'close-week']);

// argv (without node + script) → { cmd, booking, decision, reason, apply } | { error: code }
function parseArgs(argv) {
  const [cmd, target, ...rest] = argv;
  if (!COMMANDS.includes(cmd)) return { error: 'bad_command' };
  const weekCmd = WEEK_COMMANDS.has(cmd);
  if (weekCmd ? !AM.WEEK_RE.test(String(target)) : !AM.BOOKING_ID_RE.test(String(target))) return { error: weekCmd ? 'bad_week' : 'bad_booking' };
  const known = new Set(['--project', '--decision', '--reason', '--apply', ...(cmd === 'bind-week' ? ['--booking', '--rid'] : [])]);
  const v = {}; let apply = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]; const eq = a.indexOf('='); const name = eq > 0 ? a.slice(0, eq) : a;
    if (!known.has(name)) return { error: 'unknown_argument' };
    if (name === '--apply') { if (eq > 0) return { error: 'apply_takes_no_value' }; apply = true; continue; }
    const x = eq > 0 ? a.slice(eq + 1) : rest[++i];
    if (x === undefined) return { error: 'missing_value' };
    v[name] = x;
  }
  const str = (x) => (typeof x === 'string' ? x : '');   // absent ⇒ '' (never String(undefined), which fits both patterns)
  if (!DECISION_RE.test(str(v['--decision']))) return { error: 'needs_decision' };
  if (!REASON_RE.test(str(v['--reason']))) return { error: 'needs_reason' };
  if (cmd === 'bind-week') {
    if (!AM.BOOKING_ID_RE.test(str(v['--booking']))) return { error: 'needs_booking' };
    if (!/^[a-z0-9_]{2,64}$/.test(str(v['--rid']))) return { error: 'needs_rid' };
    return { cmd, week: target, booking: v['--booking'], rid: v['--rid'], decision: v['--decision'], reason: v['--reason'], apply };
  }
  if (weekCmd) return { cmd, week: target, decision: v['--decision'], reason: v['--reason'], apply };
  return { cmd, booking: target, decision: v['--decision'], reason: v['--reason'], apply };
}

/* the waive PLAN (read-only) → { stage, action: 'decide_waived_owner' | 'close_publication' } | throws refused(codes) */
async function planWaive(db, id) {
  const item = await val(db, `${AP.WORK}/${id}`);
  if (!isObj(item) || !AP.REASONS.includes(item.reason) || !AM.WEEK_RE.test(String(item.week)) || typeof item.rid !== 'string') throw refused(['no_hold']);
  if (item.stage === 'decide') {
    if ((await val(db, `${AP.DECISIONS}/${id}`)) !== null) throw refused(['decision_exists']);   // a stored decision is never overwritten
    return { item, stage: 'decide', action: 'decide_waived_owner' };
  }
  if (item.stage === 'publish') {
    const pub = await val(db, `${AP.PUB}/${id}`);
    if (AP.postedOk(pub)) throw refused(['publication_posted']);
    return { item, stage: 'publish', action: 'close_publication' };
  }
  throw refused(['hold_not_waivable']);   // post stage (op_conflict): a person investigates the op at the canonical id
}

/* the waive WRITE → { stage, outcome: 'written' | 'earlier', winner } | throws refused(codes). The FIRST committed record wins: a later
   call (a lost ack, a different decision id, a different clock) reads the winner and reports it, never a second record. */
async function waive(db, id, { decision, reason, now }) {
  const p = await planWaive(db, id);
  if (p.stage === 'decide') {
    const d = D.decideWaivedOwner({ id, booking: { rid: p.item.rid, week: p.item.week }, ownerDecisionId: decision, now });
    if (!d) throw refused(['bad_waive']);
    let mine = false;
    const tx = await db.ref(`${AP.DECISIONS}/${id}`).transaction((cur) => { if (cur === null) { mine = true; return d; } mine = false; return undefined; });
    const winner = tx && tx.snapshot ? tx.snapshot.val() : null;
    if (!isObj(winner)) throw refused(['not_committed']);
    return { stage: 'decide', outcome: mine && tx.committed ? 'written' : 'earlier', winner: { kind: winner.kind, owner_decision_id: winner.owner_decision_id || null } };
  }
  const r = await AP.propose(db, id, { state: 'closed', owner_decision_id: decision, reason, at: now });
  if (AP.postedOk(r.winner)) throw refused(['publication_posted']);
  return { stage: 'publish', outcome: r.mine ? 'written' : 'earlier', winner: { state: r.winner.state, owner_decision_id: r.winner.owner_decision_id } };
}

/* the refund PLAN (read-only) → { decision, pub, chargeOpId, record } | throws refused(codes) */
async function planRefund(db, id) {
  const [decision, pub] = await Promise.all([val(db, `${AP.DECISIONS}/${id}`), val(db, `${AP.PUB}/${id}`)]);
  if (!D.decisionOk(decision) || decision.kind !== 'charge') throw refused(['not_a_charge']);
  if (!AP.postedOk(pub)) throw refused(['not_posted']);
  const charge = D.opFromDecision(decision, pub); const chargeOpId = idOf(charge.family, charge.key);
  const stored = await val(db, `${OPS.NODE}/${chargeOpId}`);
  if (stored === null) throw refused(['charge_op_missing']);
  if (!OPS.opMatches(stored, charge.family, charge.body)) throw refused(['charge_op_mismatch']);
  const item = await val(db, `${AP.WORK}/${id}`);
  if (item !== null && !(isObj(item) && item.stage === 'refund')) throw refused(['work_open']);   // the producer settles the charge first
  return { decision, pub, chargeOpId, record: await val(db, `${AP.REFUNDS}/${id}`) };
}

/* the refund WRITE → { outcome: 'written' | 'earlier', op: 'created' | 'exists' } | throws refused(codes) */
async function refund(db, id, { decision, reason, now }) {
  const p = await planRefund(db, id);
  // 1. the repair net CARRYING the approval, create-only: ONE transaction commits the approval (an existing refund item's approval is the
  //    first and stands; anything else refused at plan)
  const mine = { booking_id: id, owner_decision_id: decision, reason, approved_at: now };
  let open = 'ok';
  const itx = await db.ref(`${AP.WORK}/${id}`).transaction((cur) => {
    if (cur === null) { open = 'ok'; return { stage: 'refund', week: p.decision.week, rid: p.decision.rid, since: now, approval: mine }; }
    open = isObj(cur) && cur.stage === 'refund' ? 'ok' : 'work_open'; return cur;
  });
  if (open !== 'ok') throw refused([open]);
  const item = itx && itx.snapshot ? itx.snapshot.val() : null;
  if (!isObj(item) || !D.refundRecordOk(item.approval, id)) throw refused(['bad_refund_item']);   // never written so: a person looks
  // 2. the record = the committed approval, create-once: an earlier record wins (a lost ack, another decision id, another clock)
  const tx = await db.ref(`${AP.REFUNDS}/${id}`).transaction((cur) => (cur === null ? item.approval : undefined));
  const rec = tx && tx.snapshot ? tx.snapshot.val() : null;
  // 3. the op from the committed records
  const op = D.refundOpOf(p.decision, p.pub, rec, p.chargeOpId);
  if (!op) throw refused(['bad_refund_record']);
  const { outcome } = await OPS.createOp(db, op.family, op.key, op.body);
  if (outcome === 'conflict') throw refused(['refund_op_conflict']);
  // 4. the money is terminal: the repair item goes (only a refund item)
  await db.ref(`${AP.WORK}/${id}`).transaction((cur) => (isObj(cur) && cur.stage === 'refund' ? null : cur));
  const same = isObj(rec) && rec.owner_decision_id === mine.owner_decision_id && rec.reason === mine.reason && rec.approved_at === mine.approved_at;
  return { outcome: same ? 'written' : 'earlier', op: outcome };   // 'written' ⇔ THIS call's approval is the committed record
}

/* a source-hold resolution (§3.4) → { outcome: 'written' } | throws refused(codes). bind ⇒ { kind: 'bind', booking_id, rid, … }; close ⇒
   { kind: 'close', … }. The hold node keeps the producer's fields (its inc untouched); a resolved hold is never re-resolved. */
async function resolveWeek(db, week, resolution, check) {
  const hold = await val(db, `${PR.SRC}/${week}`);
  if (!isObj(hold)) throw refused(['no_source_hold']);
  if (check) await check();   // 'resolved' is decided ONCE, inside the transaction
  let res = 'resolved';
  await db.ref(`${PR.SRC}/${week}`).transaction((cur) => {
    if (!isObj(cur)) { res = cur === null ? 'no_source_hold' : 'resolved'; return cur; }
    if (cur.resolution !== undefined) { res = 'resolved'; return cur; }
    res = 'written'; return { ...cur, resolution };
  });
  if (res !== 'written') throw refused([res]);
  return { outcome: 'written' };
}
async function bindWeek(db, week, { booking, rid, decision, reason, now }) {
  return resolveWeek(db, week, { kind: 'bind', booking_id: booking, rid, owner_decision_id: decision, reason, at: now }, async () => {
    const b = D.bookingOf(booking, await val(db, `anuncio_bookings/${rid}/${booking}`));
    if (!b || b.rid !== rid || b.week !== week || b.state !== 'reserved') throw refused(['booking_not_bindable']);
  });
}
const closeWeek = (db, week, { decision, reason, now }) => resolveWeek(db, week, { kind: 'close', owner_decision_id: decision, reason, at: now }, null);

// the CLI body, dependencies injected: arguments (pure) → the VERIFIED owner → only then a client. ⇒ the exit code
async function runCli({ argv, resolvePrincipalInfo, getDb, serverNow = null, out = console.log, err = console.error, owners = undefined }) {
  const req = parseArgs(argv);
  if (req.error) { err(`payout-anuncio: REFUSED — ${req.error}`); return 2; }
  const gate = payoutOwner(await resolvePrincipalInfo(), owners);
  if (gate.refusal) { err(`payout-anuncio: REFUSED — ${gate.refusal}`); return 2; }
  const db = getDb();
  try {
    if (WEEK_COMMANDS.has(req.cmd)) {
      const hold = await val(db, `${PR.SRC}/${req.week}`);
      out(`payout-anuncio ${req.cmd} ${req.apply ? 'APPLY' : 'DRY RUN'} — ${isObj(hold) ? (hold.resolution !== undefined ? 'already resolved' : 'an unresolved source hold') : 'no source hold'}`);
      if (!isObj(hold) || hold.resolution !== undefined) { err(`payout-anuncio: REFUSED — ${isObj(hold) ? 'resolved' : 'no_source_hold'}`); return 1; }
      if (!req.apply) { out('(dry run — nothing written; add --apply)'); return 0; }
      const now = (serverNow || await serverClock(db))();
      if (req.cmd === 'bind-week') await bindWeek(db, req.week, { booking: req.booking, rid: req.rid, decision: req.decision, reason: req.reason, now });
      else await closeWeek(db, req.week, { decision: req.decision, reason: req.reason, now });
      out('payout-anuncio: resolution recorded; the next producer run acts on it');
      return 0;
    }
    if (req.cmd === 'refund') {
      const p = await planRefund(db, req.booking);
      out(`payout-anuncio refund ${req.apply ? 'APPLY' : 'DRY RUN'} — a posted charge with its op${p.record ? ' (an earlier refund record stands: its op is re-posted)' : ''}`);
      if (!req.apply) { out('(dry run — nothing written; add --apply)'); return 0; }
      const w = await refund(db, req.booking, { decision: req.decision, reason: req.reason, now: (serverNow || await serverClock(db))() });
      out(`payout-anuncio: refund ${w.outcome === 'written' ? 'recorded' : 'an earlier record stands'}; op ${w.op}`);
      return 0;
    }
    const p = await planWaive(db, req.booking);
    out(`payout-anuncio waive ${req.apply ? 'APPLY' : 'DRY RUN'} — ${p.stage}-stage hold (${p.item.reason}) ⇒ ${p.action}`);
    if (!req.apply) { out('(dry run — nothing written; add --apply)'); return 0; }
    const now = (serverNow || await serverClock(db))();
    const w = await waive(db, req.booking, { decision: req.decision, reason: req.reason, now });
    out(`payout-anuncio: ${w.outcome === 'written' ? 'recorded' : 'an earlier record stands'} (${w.stage}: ${w.winner.kind || w.winner.state}); the next producer run settles the item`);
    return 0;
  } catch (e) {
    if (e && e.code === 'refused') err(`payout-anuncio: REFUSED — ${e.codes.join(',')}`); else err('payout-anuncio: FAILED');
    return 1;
  }
}

module.exports = { COMMANDS, parseArgs, planWaive, waive, planRefund, refund, bindWeek, closeWeek, runCli, statedProjectsOk };
