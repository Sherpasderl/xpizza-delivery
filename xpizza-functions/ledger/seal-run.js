'use strict';
// PAYOUTS S5 — the weekly SEAL's I/O shell (PLAN-payouts-golive r3 §2.4, r7 §3–§4, r8 §2–§3, r9 §2–§3). ONE attempt per (payee, W), start to
// finish, never resumed (r7 §3); every decision is ledger/seal-core.js (pure). Writes ONLY ledger/payout/* and create-once Central alerts.
//   1. PRECONDITIONS (read-only): the job lease is ours; today's S5 run record finished and started ≥ W.end; no S5 run in progress;
//      BAC imports recorded before now cover W when the payee had card collections (r7 §3.1). Else ⇒ exit (the next slot retries).
//   2. the ATTEMPT record, create-only: ledger/payout/attempts/{payee}/{W}/{attempt_id} = { sealed_at: SERVER_TIMESTAMP, s5 } — sealed_at
//      is the cut of every append-only input; the CLAIM on the payee node pins the attempt (seal-core.claimTx).
//   3. DISCOVERY (r8 §2), paged by (ts, key) (ledger/paged-scan.js), the five branches: (1) orders created in W, (2) projections changed in
//      the seal window, (3) ops recorded in the window — order-linked ⇒ their order, payee-level ⇒ applied directly, (4) the predecessor
//      bundle's carried list, (5) the cutover baseline (S6, not here). Per order: the projector's sources (rebuild.readSources), its
//      projection, S3's open item, and its linked ops by their DETERMINISTIC ids (the evidence / settlement / reclass keys) + every op id
//      branch 3 or the carried entry names — so a carried order's window ops are re-read next week, never lost.
//   4. BUILD (seal-core.planStatement + buildBundle) in memory.
//   5. STABILITY: re-read ledger/run/{today} and /{tomorrow}; a change since step 1 ⇒ ABANDON (write nothing more).
//   6. WRITE the bundle create-only, then the head transaction (seal-core.commitTx); then the caches (ckpt / order_payee) from the
//      committed bundle, with the watermark LAST. Interrupted anywhere ⇒ the attempt is abandoned; the next slot starts a new one.
const crypto = require('crypto');
const SC = require('./seal-core');
const OPS = require('./ops');
const EV = require('./evidence');
const RB = require('./rebuild');
const MAP = require('./payee-map');
const REC = require('./payee-record');
const DL = require('../driver-ledger/ledger-core');
const { idOf } = require('./projector');
const { pagedScan } = require('./paged-scan');

const ROOT = 'ledger/payout';
const LEASE = `${ROOT}/job_lease`;
const TS = { '.sv': 'timestamp' };
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const int = (x) => Number.isSafeInteger(x);
const val = async (db, p) => (await db.ref(p).once('value')).val();
const hnDate = (t) => new Date(t - DL.HN_OFFSET_MS).toISOString().slice(0, 10);

// the job lease (r7 §4): a second overlapping invocation finds a live lease and exits without reading
async function takeLease(db, invocationId, now) {
  let mine = false;
  await db.ref(LEASE).transaction((cur) => {
    if (cur === null) { mine = true; return { invocation_id: invocationId, until: now + SC.LEASE_MS }; }   // null-first-pass safe: reruns
    if (isObj(cur) && int(cur.until) && cur.until > now && cur.invocation_id !== invocationId) { mine = false; return undefined; }
    mine = true; return { invocation_id: invocationId, until: now + SC.LEASE_MS };
  });
  return mine;
}

// the payee's rids: every map entry that ever names it (a superset; eligibility resolves each order's payee at its created_at)
const ridsOf = (log, payee) => new Set(MAP.entriesOf(log).filter((e) => e.payee === payee).map((e) => e.rid));

// an order's linked ops by their DETERMINISTIC ids + the extra ids discovery found ⇒ [op with id], recorded before the cut
// ⚠ S4 keys its settlement / refund-reclass ops by the BANK ROW and records the order's ONE funding row in its create-once claim
// (S4 ledger/bac.js CLAIMS, Codex #514). S5 is drafted on S3; when it is rebased onto S4's commit this becomes require('./bac').CLAIMS.
const BAC_CLAIMS = 'ledger/bac_claims';
async function linkedOps(db, orderId, { extraIds = [], handoffId = null, journals = {} } = {}) {
  const ids = new Set(extraIds);
  for (const f of ['cash_collection', 'card_door_receipt']) ids.add(idOf(f, orderId));
  // the BAC ops: the order's claim names its ONE funding row; the op is keyed by that row
  for (const f of ['bac_settlement', 'refund_reclass']) { const row = await val(db, `${BAC_CLAIMS}/${f}/${orderId}`); if (typeof row === 'string') ids.add(idOf(f, row)); }
  if (handoffId) ids.add(idOf('cash_handoff', `${handoffId}+${orderId}`));
  for (const j of Object.values(isObj(journals) ? journals : {})) if (isObj(j) && j.family === 'reversal') ids.add(idOf('tip_absorb', j.id));
  const out = [];
  await Promise.all([...ids].map(async (id) => { const o = await val(db, `${OPS.NODE}/${id}`); if (isObj(o) && o.order_id === orderId) out.push({ id, ...o }); }));
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}

// ONE order's seal input (seal-core.eligibilityOf / planStatement shape)
// The order + its frozen allocation come from the PROJECTOR's own sources (rebuild.readSources ⇒ snapshotOf: ledger_alloc, the SDK
// record, or the hosted payment attempt) — the narrow evidence reader has no hosted-attempt snapshot (Codex #520 #1, as S4's #513 #1)
async function orderInput(db, orderId, { cut, extraIds, frozenPayee }) {
  const { order, alloc } = await RB.readSources(db, orderId);
  const [proj, open, due] = await Promise.all([val(db, `ledger/orders/${orderId}`), val(db, `${EV.OPEN}/${orderId}`), val(db, `${EV.DUE}/${orderId}`)]);
  const handoffId = isObj(due) ? await val(db, `${EV.CASH_NODE}/${due.driver_uid}/${due.partition}/orders/${orderId}`) : null;
  const ops = (await linkedOps(db, orderId, { extraIds, handoffId: typeof handoffId === 'string' ? handoffId : null, journals: isObj(proj) ? proj.journals : {} }))
    .filter((o) => int(o.recorded_at) && o.recorded_at < cut);
  return { orderId, order, proj, alloc, ops, open, frozenPayee: typeof frozenPayee === 'string' ? frozenPayee : null };
}

// DISCOVERY (r8 §2), every branch paged by (ts, key) ⇒ { want: orderId ⇒ Set(extra op ids), payeeOps: id ⇒ op } — (1) orders created
// in W (filtered by attribution later), (2) projections changed in the seal window, (3) ops recorded in the window (order-linked ⇒
// their order, this payee's payee-level ⇒ applied directly), (4) the predecessor's carried list with the op ids it was found with
async function discover(db, { payee, week, win, prevCarried = {} }) {
  const { start, end } = DL.weekBounds(week);
  const want = new Map();
  const add = (oid, opId) => { if (!want.has(oid)) want.set(oid, new Set()); if (opId) want.get(oid).add(opId); };
  for await (const [oid] of pagedScan(db, 'orders', 'created_at', start, end)) add(oid);                     // (1)
  for await (const [oid] of pagedScan(db, 'ledger/orders', 'computed_at', win.from, win.to)) add(oid);      // (2)
  const payeeOps = {};
  for await (const [id, o] of pagedScan(db, OPS.NODE, 'recorded_at', win.from, win.to)) {                   // (3)
    if (!isObj(o)) continue;
    if (typeof o.order_id === 'string') add(o.order_id, id); else if (o.payee_id === payee) payeeOps[id] = o;
  }
  for (const [oid, c] of Object.entries(prevCarried)) { add(oid); for (const id of [].concat((isObj(c) && c.op_ids) || [])) add(oid, id); }   // (4)
  return { want, payeeOps };
}

// ONE attempt for (payee, W) ⇒ { outcome, … }. deps: { db, clock, newId }
// s8b: the ONE test seam (PLAN-payouts-s8b r5 §4) — false seals the S11 C2 body exactly (old-bundle cells); production never passes it
async function sealAttempt({ db, clock, newId = () => crypto.randomBytes(8).toString('hex'), s8b = true }, { payee, week }) {
  const now = clock();
  const today = hnDate(now); const tomorrow = hnDate(now + 86400000);
  // the cutover gate BEFORE any write: no live_from (S6) ⇒ refused, never an assumed start
  const live = await val(db, `${ROOT}/live_from/${payee}`);
  const notLive = SC.liveGate(live, week);
  if (notLive) return { outcome: 'refused', reason: notLive };
  const firstWeek = DL.weekOf(live);
  // the caches (and the committed alerts) catch up from the authoritative chain FIRST — also when W itself is already committed — so a
  // crash after a commit never blocks a later week (Codex #520 #2 / #4)
  await catchUp(db, payee);
  const node0 = await val(db, `${ROOT}/payees/${payee}`);
  if (isObj(node0) && isObj(node0.chain) && node0.chain[week]) return { outcome: 'committed_already' };
  const head = SC.lastOf(isObj(node0) ? node0.chain : null);
  const runs0 = { today: await val(db, `ledger/run/${today}`), tomorrow: await val(db, `ledger/run/${tomorrow}`) };
  if (!SC.runQualifies(runs0.today, week) || runs0.tomorrow !== null) return { outcome: 'not_ready', reason: 's5_run' };
  // BAC readiness: card collections recognized in W ⇒ imports recorded before now must cover W (r7 §3.1) — checked from the plan below
  const attemptId = newId(); const claimOut = {};
  await db.ref(`${ROOT}/payees/${payee}`).transaction(SC.claimTx({ attemptId, week, now, firstWeek }, claimOut));
  if (claimOut.outcome === 'not_next') return { outcome: 'refused', reason: 'not_next' };   // only the chain's next week (Codex #520 #5)
  if (claimOut.outcome !== 'claimed_by_me') return { outcome: 'not_claimed', reason: claimOut.outcome };
  await db.ref(`${ROOT}/attempts/${payee}/${week}/${attemptId}`).transaction((cur) => (cur === null ? { sealed_at: TS, s5: { date: today, started_at: runs0.today.started_at, finished_at: runs0.today.finished_at } } : undefined));
  const cut = await val(db, `${ROOT}/attempts/${payee}/${week}/${attemptId}/sealed_at`);
  if (!int(cut)) return { outcome: 'abandoned', reason: 'no_attempt' };
  // the predecessor (the committed head's bundle): its sealed_at opens the window, its carried list is branch 4
  const prevBundle = head ? await val(db, `${ROOT}/bundle/${payee}/${head.week}/${head.build_id}`) : null;
  const prevCut = isObj(prevBundle) && isObj(prevBundle.attempt_ref) && int(prevBundle.attempt_ref.sealed_at) ? prevBundle.attempt_ref.sealed_at : null;
  const win = SC.sealWindow({ prevSealedAt: prevCut, liveFrom: live, sealedAt: cut });
  if (!win) return { outcome: 'abandoned', reason: 'no_window' };
  const log = await val(db, MAP.NODE); const rids = ridsOf(log, payee);
  const prevCarried = isObj(prevBundle) && isObj(prevBundle.carried) ? prevBundle.carried : {};
  const { want, payeeOps } = await discover(db, { payee, week, win, prevCarried });
  // ── per-order inputs, attribution-filtered (another payee's / another restaurant's order is skipped by seal-core) ──
  const orders = [];
  for (const [oid, extra] of [...want.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const frozen = await val(db, `${ROOT}/order_payee/${oid}`);
    const x = await orderInput(db, oid, { cut, extraIds: [...extra], frozenPayee: frozen });
    // not this payee's restaurant (nor frozen to it). An order with NO allocation anywhere is kept when its live restaurant is one of the
    // payee's — seal-core then CARRIES it (never states it, never drops it silently)
    const mine = frozen || (isObj(x.alloc) ? rids.has(x.alloc.rid) : isObj(x.order) && rids.has(x.order.restaurant_id));
    if (!mine) continue;
    orders.push(x);
  }
  const ckpt = {};
  await Promise.all(orders.map(async (x) => { const c = await val(db, `${ROOT}/ckpt/${payee}/by_order/${x.orderId}`); if (isObj(c)) Object.assign(ckpt, c); }));
  for (const id of Object.keys(payeeOps)) { const c = await val(db, `${ROOT}/ckpt/${payee}/payee_ops/${id}`); if (isObj(c)) ckpt[id] = c; }
  // PER-KEY discovery (anuncio-ledger r2 §4.2): an Anuncio refund also loads its charge's checkpoint (links.original), however old — by key,
  // never by the discovery window — so the fiscal key's stated amount and its record are whole
  const anuncioKeys = new Set();
  for (const o of Object.values(payeeOps)) {
    if (!isObj(o) || !SC.ANUNCIO_FAMILIES.has(o.family) || !isObj(o.detail) || typeof o.detail.booking_id !== 'string') continue;
    anuncioKeys.add(`anuncio:${o.detail.booking_id}`);
    const orig = o.family === 'anuncio_refund' && isObj(o.links) ? o.links.original : null;
    if (typeof orig === 'string' && !ckpt[orig]) { const c = await val(db, `${ROOT}/ckpt/${payee}/payee_ops/${orig}`); if (isObj(c)) ckpt[orig] = c; }
  }
  const inp = { payee, week, cut, log, orders, payeeOps, ckpt, prevCarried, liveFrom: live };
  // S8b (r5 §1.3, §2.2): the in-scope orders' fiscal records (the SAME order set as the checkpoint) + the recipient frozen at the cut
  if (s8b) {
    const fisPrev = {};
    await Promise.all(orders.map(async (x) => { const f = await val(db, `${ROOT}/fis/${payee}/${x.orderId}`); if (isObj(f)) fisPrev[x.orderId] = f; }));
    await Promise.all([...anuncioKeys].map(async (k) => { const f = await val(db, `${ROOT}/fis/${payee}/${k}`); if (isObj(f)) fisPrev[k] = f; }));   // the key's fiscal record
    inp.fisPrev = fisPrev; inp.recipient = REC.recipientAt(await val(db, `${REC.NODE}/${payee}/revs`), cut);
  }
  const plan = SC.planStatement(inp);
  // the fiscal manifest; a replay-invariant violation ABANDONS the attempt (never committed, never thrown through the job — r5 §2.5)
  let fiscal = null;
  if (s8b) {
    try { fiscal = SC.planManifest({ plan, ckpt, fisPrev: inp.fisPrev, recipient: inp.recipient, payee, week }); }
    catch (e) { if (e && e.code === 'fis_invariant') return { outcome: 'abandoned', reason: 'fis_invariant', attempt_id: attemptId }; throw e; }
  }
  // an ANOMALY is alerted at once, whatever this attempt's outcome (a readiness exit below must not suppress it) — create-once by order
  await deliverAlerts(db, payee, week, plan.alerts.filter((a) => a.type === 'payout_anomaly'), now);
  // BAC readiness for card collections stated in W
  const card = orders.some((x) => isObj(x.alloc) && (x.alloc.payment_method === 'online' || x.alloc.payment_method === 'card_delivery') && Object.values(plan.applications).some((a) => a.order_id === x.orderId));
  if (card && !SC.bacReady(await val(db, 'ledger/bac_imports'), week, cut)) return { outcome: 'not_ready', reason: 'bac_coverage', attempt_id: attemptId };
  // carried entries keep the window op ids they were found with (re-read next week)
  for (const [oid, c] of Object.entries(plan.carried)) { const ids = [...(want.get(oid) || [])].sort(); if (ids.length) c.op_ids = ids; }
  const bundle = SC.buildBundle({ payee, week, attemptRef: { attempt_id: attemptId, sealed_at: cut }, inputs: SC.inputsOf(inp), plan, prior: SC.priorOf(isObj(node0) ? node0 : {}), fiscal, s8b });
  // ── stability (r7 §3.5) ──
  const runs1 = { today: await val(db, `ledger/run/${today}`), tomorrow: await val(db, `ledger/run/${tomorrow}`) };
  if (!SC.sameRun(runs0.today, runs1.today) || !SC.sameRun(runs0.tomorrow, runs1.tomorrow)) return { outcome: 'abandoned', reason: 's5_moved', attempt_id: attemptId };
  // ── write: bundle create-only, then the head ──
  const buildId = attemptId;
  let wrote = false;
  // the flag is set on EVERY pass (the SDK may rerun the update on the server value after a null first pass)
  await db.ref(`${ROOT}/bundle/${payee}/${week}/${buildId}`).transaction((cur) => { wrote = cur === null; return cur === null ? bundle : undefined; });
  if (!wrote) return { outcome: 'abandoned', reason: 'bundle_exists', attempt_id: attemptId };
  const commitOut = {};
  await db.ref(`${ROOT}/payees/${payee}`).transaction(SC.commitTx({ attemptId, week, buildId, bundle, now: clock() }, commitOut));
  if (commitOut.outcome !== 'committed') return { outcome: 'abandoned', reason: commitOut.outcome, attempt_id: attemptId };
  await catchUp(db, payee);   // the caches + the committed alerts from the chain, the watermark last (the same path a later run repairs by)
  return { outcome: 'committed', attempt_id: attemptId, obligation_cents: bundle.obligation_cents };
}

// create-once Central alerts (codes + ids only). An anomaly is keyed by ORDER (alerted once, whatever the week); the others by week.
// keyed by ORDER (alerted once, whatever the week): an anomaly; S8b's uncovered fiscal reduction (r5 §2.4, one per order)
const ORDER_KEYED = new Set(['payout_anomaly', 'payout_nc_uncovered']);
async function deliverAlerts(db, payee, week, alerts, at) {
  for (const a of alerts || []) {
    const id = (ORDER_KEYED.has(a.type) ? `payout_${a.type}_${payee}_${a.order_id}` : `payout_${a.type}_${payee}_${week}_${a.order_id || a.op_id || 'x'}`).replace(/[^A-Za-z0-9_-]/g, '_');
    await db.ref(`dispatcher_alerts/${id}`).transaction((cur) => (cur === null ? { ...a, payee_id: payee, week, created_at: at } : undefined));
  }
}

// the caches from ONE committed bundle (r2 §2.4 / r4 R4): ckpt by order + payee-level ops, order_payee first-wins, then its alerts, then
// the watermark LAST. Every write is idempotent, so a re-run after a crash at any boundary converges.
async function applyCaches(db, payee, week, bundle) {
  const u = {};
  for (const [jid, c] of Object.entries(bundle.ckpt_after || {})) {
    if (c.order_id) u[`${ROOT}/ckpt/${payee}/by_order/${c.order_id}/${jid}`] = c; else u[`${ROOT}/ckpt/${payee}/payee_ops/${jid}`] = c;
  }
  // S8b (r5 §2.2): each touched order's WHOLE fiscal record, in the same update as the checkpoint, before the watermark
  for (const [oid, f] of Object.entries(isObj(bundle.fis_after) ? bundle.fis_after : {})) u[`${ROOT}/fis/${payee}/${oid}`] = f;
  if (Object.keys(u).length) await db.ref().update(u);
  for (const [oid, p] of Object.entries(bundle.order_payee || {})) await db.ref(`${ROOT}/order_payee/${oid}`).transaction((cur) => (cur === null ? p : undefined));
  await deliverAlerts(db, payee, week, bundle.alerts, isObj(bundle.attempt_ref) ? bundle.attempt_ref.sealed_at : null);
  await db.ref(`${ROOT}/ckpt_mark/${payee}`).set(week);
}

// CATCH-UP (Codex #520 #2): every committed chain entry after the watermark, in week order, from its OWN bundle (verified against the
// chain's digest) ⇒ the number of weeks applied. A bundle that is missing or does not match its chain entry throws (never guessed past).
async function catchUp(db, payee) {
  const node = await val(db, `${ROOT}/payees/${payee}`);
  const chain = isObj(node) && isObj(node.chain) ? node.chain : {};
  const mark = await val(db, `${ROOT}/ckpt_mark/${payee}`);
  let n = 0;
  for (const week of Object.keys(chain).sort()) {
    if (typeof mark === 'string' && week <= mark) continue;
    const e = chain[week];
    const bundle = await val(db, `${ROOT}/bundle/${payee}/${week}/${e.build_id}`);
    if (!isObj(bundle) || bundle.digest !== e.digest) throw Object.assign(new Error('seal: committed bundle missing or mismatched'), { code: 'bundle_mismatch' });
    await applyCaches(db, payee, week, bundle); n += 1;
  }
  return n;
}

// the JOB (r7 §4): the lease first (a live foreign lease ⇒ exit without reading); then the LIVE payees (S6's live_from, one entry per
// payee — a payee not cut over is never touched) sequentially, each from its oldest uncommitted COMPLETE week; the first week that does
// not commit ends that payee's turn (the next slot is the retry). Bounded by the lease: no attempt starts after BUDGET_MS.
const BUDGET_MS = 400000;
// r2 §2.5 / r7 §3.1: a payee-week still uncommitted at its Monday's LAST slot (23:30 HN) or later ⇒ ONE durable, create-once escalation
// (codes only) — the deadline is checked on every slot, so a week that stays stuck keeps its one escalation
async function escalate(db, payee, week, r, now) {
  if (r.outcome === 'committed' || r.outcome === 'committed_already' || !SC.overdue(week, now)) return false;
  const id = `payout_seal_overdue_${payee}_${week}`.replace(/[^A-Za-z0-9_-]/g, '_');
  await db.ref(`dispatcher_alerts/${id}`).transaction((cur) => (cur === null ? { type: 'payout_seal_overdue', payee_id: payee, week, outcome: r.outcome, ...(r.reason ? { reason: r.reason } : {}), created_at: now } : undefined));
  return true;
}
async function runSealJob({ db, clock, newId, invocationId = crypto.randomBytes(8).toString('hex') }) {
  const t0 = clock();
  if (!(await takeLease(db, invocationId, t0))) return { outcome: 'leased_elsewhere', results: [] };
  const live = await val(db, `${ROOT}/live_from`);
  const last = DL.prevWeek(DL.weekOf(t0));   // the newest week that has ended
  const results = []; let budget = false;
  // the week a payee's chain takes next (its first: live_from's week) — read only
  const nextOf = async (payee) => SC.expectedWeek(await val(db, `${ROOT}/payees/${payee}`), DL.weekOf(live[payee]));
  for (const payee of Object.keys(isObj(live) ? live : {}).sort()) {
    const notLive = SC.liveGate(live[payee], last);
    if (notLive) { results.push({ payee, outcome: 'refused', reason: notLive }); continue; }
    // the budget is spent: NO new attempt — every remaining payee whose next week is overdue is escalated (Codex #522 #2)
    if (budget) { const w = await nextOf(payee); if (w <= last) await escalate(db, payee, w, { outcome: 'budget' }, clock()); continue; }
    // the caches + committed alerts catch up from the chain under the lease FIRST, for EVERY live payee — also when its latest week is
    // already committed and nothing is left to seal (Codex #522 #1)
    try { await catchUp(db, payee); } catch (e) { results.push({ payee, outcome: 'refused', reason: (e && e.code) || 'catch_up_failed' }); continue; }
    for (let week = await nextOf(payee); week <= last; week = DL.nextWeek(week)) {
      if (clock() - t0 > BUDGET_MS) { budget = true; await escalate(db, payee, week, { outcome: 'budget' }, clock()); break; }
      const r = await sealAttempt({ db, clock, ...(newId ? { newId } : {}) }, { payee, week });
      results.push({ payee, week, outcome: r.outcome, ...(r.reason ? { reason: r.reason } : {}) });
      if (r.outcome !== 'committed') { await escalate(db, payee, week, r, clock()); break; }
    }
  }
  return { outcome: budget ? 'budget' : 'done', results };
}

module.exports = { ROOT, LEASE, BUDGET_MS, takeLease, ridsOf, linkedOps, orderInput, discover, sealAttempt, deliverAlerts, applyCaches, catchUp, escalate, runSealJob };
