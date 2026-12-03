'use strict';
// PAYOUTS S5 — the weekly SEAL's PURE core (PLAN-payouts-golive r2 §2.4, r3 §2.2/§2.4/§2.5, r4 R4, r7 §2–§3, r8 §2, r9 §2; BUILD-ORDER S5).
// No I/O: payoutSealRun (the I/O shell, written next) reads the in-scope set by the (ts, key) paged scans (ledger/paged-scan.js) and
// hands this module plain values; this module decides what the statement of (payee, W) contains, and nothing else.
//   · COMPONENTS (r2 §2.4): every journal (an S5 projection journal OR an OPS op) maps to signed integer components from the
//     restaurant's side — food, commission, isv, fee, offer_credit, dispute_credit, other (their sum IS the journal's restaurant_payable
//     movement, asserted) + the informational delivery, tip. An all-zero journal (a cash handoff, an extra receipt) has no components.
//   · DELTA = the journal's current components − its checkpoint's. A checkpointed PROJECTION journal that a present, FINAL projection
//     no longer carries yields the full reversal + an alert (r2); an OPS op is immutable and never vanishes.
//   · ELIGIBILITY is per ORDER (r3 §2.2, 6d: every method on at launch); an ineligible order is CARRIED with ONE reason (r7 §2) and none
//     of its journals or linked ops is stated; carried > 2 consecutive statements ⇒ a Central alert.
//   · The PAYEE is frozen PER ORDER (r3 R4): the cache `order_payee` (cutover baseline r4, or a previous first application) else the map
//     at the order's created_at, with only the map entries recorded before the seal (r3 §2.5). Another payee's order is skipped, never
//     stated here (r8 branch 3).
//   · WHICH WEEK: an order-linked journal is stated when recognized before W.end (r3 §2.5); a later-recognized one is deferred AND the
//     order carried (`deferred`), so the next seal re-reads it even when no branch would rediscover it. A dispute credit (r3 R8) and a
//     payee-level op (opening / adjustment, r9) are stated by INCLUSION: in the first seal whose input contains them.
//   · The bundle stores each included order's exact projection + attribution (r7: the bundle IS the frozen history); `norm` is the ONE
//     canonical form of the input digest (integers only).
//   · The payee node's CLAIM and COMMIT are pure transaction updates (r3 §2.4): the I/O shell passes them to `.transaction()` unchanged.
const crypto = require('crypto');
const DL = require('../driver-ledger/ledger-core');   // THE HN week (Mon 00:00 … Sun 23:59:59.999, "W2026-10-19")
const MAP = require('./payee-map');
const { stored } = require('./rtdb-stored');   // S11 C2 (r3 §2): the bundle digests are over the RTDB STORED form

const OVERLAP_MS = 10 * 60000;          // r8 §2: the seal window starts 10 min before the previous seal (deltas make it harmless)
const CARRY_ALERT_AFTER = 2;            // r7 §2: carried longer than 2 statements ⇒ alert
const LEASE_MS = 9 * 60000;             // ≥ payoutSealRun's timeoutSeconds (540 s): a lease outlives its invocation
const RP_COMPS = ['food', 'commission', 'isv', 'fee', 'offer_credit', 'dispute_credit', 'other'];
const INFO_COMPS = ['delivery', 'tip'];
const COMPS = [...RP_COMPS, ...INFO_COMPS];
const CARRY = Object.freeze({   // the ONE reason an order is carried (its «Semana en revisión» line)
  projection_absent: 'projection_absent', not_final: 'not_final', attribution_conflict: 'attribution_conflict', no_payee: 'no_payee',
  evidence_held: 'evidence_held', cash_evidence_missing: 'cash_evidence_missing', card_door_evidence_missing: 'card_door_evidence_missing',
  bac_unmatched: 'bac_unmatched', ops_order_unresolved: 'ops_order_unresolved', checkpoint_conflict: 'checkpoint_conflict', deferred: 'deferred',
});
const SALE_FAMILIES = new Set(['collection', 'reversal', 'cash_collection', 'card_door_receipt']);   // their restaurant_payable = the food
const COMMISSION_FAMILIES = new Set(['commission', 'commission_reversal']);
const INCLUSION_FAMILIES = new Set(['dispute_credit']);           // r3 R8: stated by inclusion, whatever recognized_at
const PAYEE_LEVEL = new Set(['opening', 'adjustment']);           // r9: applied directly (no order); every other payee-scope family is not a statement input
const FULFILLED = new Set(['delivered', 'completed']);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const int = (x) => Number.isSafeInteger(x);

// ── components ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const net = (lines, account) => lines.reduce((s, l) => s + (l.account === account ? (l.cr || 0) - (l.dr || 0) : 0), 0);
// a journal / op { family, lines } ⇒ { comp } with zero components omitted ({} = no money); a malformed journal throws (a producer bug)
function compsOf(j) {
  if (!isObj(j) || typeof j.family !== 'string') throw new Error('seal: bad journal');
  if (j.zero_balance === true) return {};   // the ZERO opening (ops.js): no lines
  if (!Array.isArray(j.lines) || !j.lines.every((l) => isObj(l) && (int(l.dr) || int(l.cr)))) throw new Error(`seal: bad lines (${j.family})`);
  const rp = net(j.lines, 'restaurant_payable'); const c = {};
  if (COMMISSION_FAMILIES.has(j.family)) {
    c.commission = -net(j.lines, 'commission_revenue'); c.isv = -net(j.lines, 'isv_payable');
    if (c.commission + c.isv !== rp) throw new Error(`seal: ${j.family} does not split into commission + ISV`);
  } else if (j.lines.some((l) => l.account === 'offer_expense_sherpa')) c.offer_credit = rp;
  else if (SALE_FAMILIES.has(j.family)) c.food = rp;
  else if (j.family === 'bac_settlement') c.fee = rp;   // S4: Dr restaurant_payable = the restaurant's food share of the fee (rule 18)
  else if (j.family === 'dispute_credit') c.dispute_credit = rp;
  else c.other = rp;   // manual refund, chargeback, adjustment, opening, …
  c.delivery = net(j.lines, 'delivery_revenue'); c.tip = net(j.lines, 'tip_liability');
  return clean(c);
}
const clean = (c) => Object.fromEntries(COMPS.filter((k) => c[k]).map((k) => [k, c[k]]));
const minus = (a, b) => clean(Object.fromEntries(COMPS.map((k) => [k, (a[k] || 0) - ((b && b[k]) || 0)])));
const plus = (a, b) => clean(Object.fromEntries(COMPS.map((k) => [k, (a[k] || 0) + ((b && b[k]) || 0)])));
const rpOf = (c) => RP_COMPS.reduce((s, k) => s + (c[k] || 0), 0);
const empty = (c) => !Object.keys(c).length;

// ── windows and readiness ───────────────────────────────────────────────────────────────────────────────────────────────────────
// r8 §2: [prev.sealed_at − 10 min, sealed_at); at cutover (no committed predecessor) from live_from
function sealWindow({ prevSealedAt, liveFrom, sealedAt }) {
  const from = int(prevSealedAt) ? prevSealedAt - OVERLAP_MS : liveFrom;
  if (!int(from) || !int(sealedAt) || !(from < sealedAt)) return null;
  return { from, to: sealedAt };
}
// the CUTOVER gate (r2 §5.2), FAIL CLOSED: a payee is sealed only once S6's cutover wrote its live_from — an integer HN week boundary —
// and only for a week that ends after it. Absent / malformed ⇒ refused with a code, never an assumed date. (S6 owns the writer.)
function liveGate(liveFrom, week) {
  if (!int(liveFrom)) return 'not_live';
  if (DL.weekBounds(DL.weekOf(liveFrom)).start !== liveFrom) return 'live_from_invalid';
  if (!(DL.weekBounds(week).end > liveFrom)) return 'before_live';
  return null;
}
// r2 §2.5 / r7 §3.1: a week still uncommitted at the LAST seal slot of its Monday (23:30 HN, before the 23:59 deadline) — or any later
// time — is OVERDUE ⇒ the job escalates it once
const OVERDUE_AFTER_MS = 23 * 3600000 + 30 * 60000;
const overdue = (week, now) => now >= DL.weekBounds(week).end + OVERDUE_AFTER_MS;
// the HN days of W ("YYYY-MM-DD")
const daysOf = (week) => { const { start } = DL.weekBounds(week); return Array.from({ length: 7 }, (_, i) => new Date(start + i * 86400000 - DL.HN_OFFSET_MS).toISOString().slice(0, 10)); };
// r3 §2.5 / r7 §3.1: the BAC imports RECORDED before the cut cover every HN day of W
function bacReady(imports, week, cut) {
  const covered = new Set();
  for (const r of Object.values(isObj(imports) ? imports : {})) {
    if (!isObj(r) || !int(r.recorded_at) || !(r.recorded_at < cut) || !isObj(r.days_covered)) continue;
    for (const [d, v] of Object.entries(r.days_covered)) if (v === true) covered.add(d);
  }
  return daysOf(week).every((d) => covered.has(d));
}
// r7 §3.1/§3.5: the S5 run record that qualifies (finished, started at or after W.end, none in progress) — and the SAME one again
function runQualifies(run, week) {
  return isObj(run) && int(run.started_at) && int(run.finished_at) && run.started_at >= DL.weekBounds(week).end && run.finished_at >= run.started_at;
}
const sameRun = (a, b) => canon(a === undefined ? null : a) === canon(b === undefined ? null : b);

// ── eligibility (r3 §2.2 table; r7 §2) ──────────────────────────────────────────────────────────────────────────────────────────
// x = { orderId, order, proj (ledger/orders/{id}), alloc (S5's snapshot), ops: [op] (linked, recorded before the cut), open (S3's
//       ledger/evidence_open/{id} or null), frozenPayee (order_payee or null) }; ctx = { payee, log, cut }
// ⇒ { outcome: 'eligible' | 'carried' | 'excluded' | 'other_payee', reason?, payee?, rid? }
function eligibilityOf(x, { payee, log, cut }) {
  const { order, proj, alloc, ops = [], open, frozenPayee } = x;
  if (isObj(alloc) && alloc.mode === 'direct') return { outcome: 'excluded', reason: 'legacy_direct' };   // the restaurant's own form: never a statement
  const rid = isObj(alloc) && typeof alloc.rid === 'string' ? alloc.rid : null;
  // the payee FIRST: another payee's order is never carried here
  let p = typeof frozenPayee === 'string' ? frozenPayee : null;
  if (!p && rid && isObj(order) && int(order.created_at)) { const m = MAP.payeeAt(log, rid, order.created_at, { before: cut }); p = m ? m.payee : null; }
  if (p && p !== payee) return { outcome: 'other_payee', payee: p };
  const carried = (reason, detail, anomaly = false) => ({ outcome: 'carried', reason, ...(detail ? { detail } : {}), ...(anomaly ? { anomaly: true } : {}), payee: p, rid });
  if (!isObj(order) || !isObj(proj)) return carried(CARRY.projection_absent);
  if (!rid || rid !== order.restaurant_id) return carried(CARRY.attribution_conflict);
  if (!p) return carried(CARRY.no_payee);
  // APP pickup is CARD ONLY (owner 11-16, enforced server-side by entry-mode): an app pickup CASH order is an ANOMALY ⇒ held + alerted at
  // once, never a quiet carry (advisor 11-29). Forms pickup cash is the restaurant's (mode direct: excluded above).
  if (proj.status === 'quarantined' && Array.isArray(proj.reasons) && proj.reasons.includes('app_pickup_cash')) return carried(CARRY.evidence_held, 'app_pickup_cash', true);
  if (proj.status !== 'final') return carried(CARRY.not_final);
  // S3's own open item (cash_not_handed, method / routing changed, card unconfirmed, …) — its reason is the detail a person reads
  if (open) return carried(CARRY.evidence_held, isObj(open) && typeof open.reason === 'string' ? open.reason : null);
  if (FULFILLED.has(order.status)) {
    const has = (f) => ops.some((o) => o.family === f);
    if (alloc.payment_method === 'cash' && !(has('cash_collection') && has('cash_handoff'))) return carried(CARRY.cash_evidence_missing);
    if (alloc.payment_method === 'card_delivery') {
      if (!has('card_door_receipt')) return carried(CARRY.card_door_evidence_missing);
      if (!has('bac_settlement')) return carried(CARRY.bac_unmatched);
    }
  }
  return { outcome: 'eligible', payee: p, rid };
}

// ── the statement plan ──────────────────────────────────────────────────────────────────────────────────────────────────────────
// in = { payee, week, cut (the attempt's sealed_at), log (the payee map), orders: [x] (every in-scope order, deduplicated by the shell),
//        payeeOps: { op_id: op } (payee-level, recorded before the cut — at cutover incl. the canonical opening, r9),
//        ckpt: { journal_id: { payee_id, src: 'p' (projection) | 'o' (OPS op), order_id?, comp?, through_week } } (every checkpointed journal of the in-scope orders + payee ops),
//        prevCarried: { order_id: { reason, count } } (the predecessor bundle's) }
// ⇒ { applications, ckpt_after, order_payee, carried, excluded, alerts, orders (the frozen history), branches, totals, obligation_cents }
function planStatement(inp) {
  const { payee, week, cut, log, orders = [], payeeOps = {}, ckpt = {}, prevCarried = {}, liveFrom } = inp;
  // the cutover boundary (r2 §5.2) is REQUIRED: a plan without it could state pre-live money (Codex #520 #3)
  if (!int(liveFrom)) throw Object.assign(new Error('seal: planStatement needs live_from'), { code: 'no_live_from' });
  const { end } = DL.weekBounds(week);
  const applications = {}; const ckptAfter = {}; const orderPayee = {}; const carried = {}; const excluded = {}; const alerts = []; const history = {}; const preLive = [];
  const carry = (oid, reason, detail, anomaly) => {
    const count = ((isObj(prevCarried[oid]) && int(prevCarried[oid].count)) ? prevCarried[oid].count : 0) + 1;
    carried[oid] = { reason, ...(detail ? { detail } : {}), count };
    if (anomaly) alerts.push({ type: 'payout_anomaly', order_id: oid, reason: detail });   // at once (create-once by order in the shell)
    else if (count > CARRY_ALERT_AFTER) alerts.push({ type: 'payout_carried', order_id: oid, reason, count });
  };
  const apply = (jid, j, comp, meta) => {
    const prev = ckpt[jid];
    if (prev && prev.payee_id !== payee) return false;   // a journal frozen to another payee: never restated (checkpoint_conflict)
    const d = minus(comp, prev && prev.comp);
    if (empty(d)) return true;
    applications[jid] = { ...meta, family: j.family, delta: d };
    ckptAfter[jid] = { payee_id: payee, src: meta.src, ...(meta.order_id ? { order_id: meta.order_id } : {}), ...(empty(comp) ? {} : { comp }), through_week: week };
    return true;
  };
  const seen = new Set();
  for (const x of [...orders].sort((a, b) => (a.orderId < b.orderId ? -1 : a.orderId > b.orderId ? 1 : 0))) {
    if (seen.has(x.orderId)) continue; seen.add(x.orderId);
    const e = eligibilityOf(x, { payee, log, cut });
    if (e.outcome === 'other_payee') continue;
    if (e.outcome === 'excluded') { excluded[x.orderId] = e.reason; continue; }
    if (e.outcome === 'carried') { carry(x.orderId, e.reason, e.detail, e.anomaly); continue; }
    const oid = x.orderId; const meta = { order_id: oid, rid: e.rid };
    const current = new Map();   // journal id ⇒ journal, the projection's + the linked ops (op id = the op's canonical id)
    for (const [jid, j] of Object.entries(isObj(x.proj.journals) ? x.proj.journals : {})) current.set(jid, { j, at: j.date, src: 'p' });
    for (const op of x.ops || []) current.set(op.id, { j: op, at: op.recognized_at, src: 'o' });
    let deferred = false; let applied = false; let conflict = false;
    for (const [jid, { j, at, src }] of [...current.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
      // r2 §5.2: an order-linked journal is eligible iff recognized ≥ live_from, OR it has a baseline checkpoint (then only its delta)
      if (!ckpt[jid] && int(at) && at < liveFrom) { preLive.push(jid); continue; }
      if (!INCLUSION_FAMILIES.has(j.family) && !(int(at) && at < end)) { deferred = true; continue; }
      const ok = apply(jid, j, compsOf(j), { ...meta, src });
      if (!ok) conflict = true; else if (applications[jid]) applied = true;
    }
    // a stated PROJECTION journal the final projection no longer carries ⇒ its full reversal + an alert (r2 §2.4)
    for (const [jid, c] of Object.entries(ckpt)) {
      if (!isObj(c) || c.order_id !== oid || current.has(jid) || !c.comp || c.payee_id !== payee) continue;
      if (c.src !== 'p') continue;   // only a PROJECTION journal can vanish: an OPS op is immutable, a missing one is a read gap (or recorded after the cut), never a reversal
      applications[jid] = { ...meta, family: 'vanished', delta: minus({}, c.comp) };
      ckptAfter[jid] = { payee_id: payee, src: 'p', order_id: oid, through_week: week };
      alerts.push({ type: 'payout_journal_vanished', order_id: oid, journal_id: jid }); applied = true;
    }
    if (conflict) { alerts.push({ type: 'payout_checkpoint_conflict', order_id: oid }); carry(oid, CARRY.checkpoint_conflict); }
    else if (deferred) carry(oid, CARRY.deferred);
    if (applied && !x.frozenPayee) orderPayee[oid] = payee;   // r3 R4: frozen at the order's FIRST statement application
    history[oid] = { projection: { status: x.proj.status, rate_bp: x.proj.rate_bp, inputs_hash: x.proj.inputs_hash, computed_at: x.proj.computed_at, journals: x.proj.journals || {} },
      attribution: { rid: e.rid, mode: x.alloc.mode, alloc_v: x.alloc.v } };
  }
  for (const [id, op] of Object.entries(payeeOps).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!isObj(op) || !PAYEE_LEVEL.has(op.family) || op.payee_id !== payee || !(int(op.recorded_at) && op.recorded_at < cut)) continue;
    if (!ckpt[id] && !(int(op.recognized_at) && op.recognized_at >= liveFrom)) { preLive.push(id); continue; }   // a payee-level op: recognized ≥ live_from alone
    if (!apply(id, op, compsOf(op), { rid: op.rid, src: 'o' })) alerts.push({ type: 'payout_checkpoint_conflict', op_id: id });
  }
  // the statement: branch line groups (r2 §1.2) + totals; the obligation = the restaurant_payable movement of this statement
  const branches = {}; let totals = {};
  for (const a of Object.values(applications)) {
    const b = branches[a.rid] || (branches[a.rid] = { comp: {}, orders: 0 });
    b.comp = plus(b.comp, a.delta); totals = plus(totals, a.delta);
  }
  for (const oid of Object.keys(history)) if (Object.values(applications).some((a) => a.order_id === oid)) branches[history[oid].attribution.rid].orders += 1;
  const review = {}; for (const { reason } of Object.values(carried)) review[reason] = (review[reason] || 0) + 1;
  return { applications, ckpt_after: ckptAfter, order_payee: orderPayee, carried, excluded, alerts, orders: history, branches, totals, review, pre_live: preLive.sort(), obligation_cents: rpOf(totals) };
}

// ── canonical form + digests (r6 norm, r7 §2) ───────────────────────────────────────────────────────────────────────────────────
function norm(v, at = '') {
  if (Array.isArray(v)) return v.map((x, i) => norm(x, `${at}[${i}]`));
  if (isObj(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm(v[k], `${at}.${k}`)]));
  if (typeof v === 'number' && !int(v)) throw new Error(`seal: non-integer number at ${at || '.'}`);
  return v === undefined ? null : v;
}
const canon = (v) => JSON.stringify(norm(v));
const digestOf = (v) => crypto.createHash('sha256').update(canon(v)).digest('hex');
// a projection read for the digest: absent reasons → [], journals → {} (r6)
const normProjection = (p) => (isObj(p) ? { ...p, reasons: Array.isArray(p.reasons) ? p.reasons : [], journals: isObj(p.journals) ? p.journals : {} } : null);

// the immutable bundle (r3 §2.4) — `prior` names the committed head it extends (null ⇔ the chain is empty). PAYOUTS S11 C2 (PLAN-payouts-s11
// r3 §2, Codex #586-2): the statement and root digests hash the RTDB STORED form (nulls + empty containers dropped, as RTDB stores them),
// so a reader can recompute the root digest from the PERSISTED bundle: digestOf(stored(persisted minus digest)) = digest. input_digest is
// unchanged (the inputs are never stored).
function buildBundle({ payee, week, attemptRef, inputs, plan, prior }) {
  const statement = { payee, week, branches: plan.branches, totals: plan.totals, review: plan.review, obligation_cents: plan.obligation_cents };
  const body = { attempt_ref: attemptRef, input_digest: digestOf(inputs), prior: prior || null, statement: { ...statement, digest: digestOf(stored(statement)) },
    applications: plan.applications, ckpt_after: plan.ckpt_after, order_payee: plan.order_payee, carried: plan.carried, orders: plan.orders,
    // the alert intents travel WITH the committed bundle, so a crash after the commit re-delivers them (Codex #520 #4); the pre-live
    // journals excluded by the cutover boundary are recorded for the audit (never stated)
    alerts: plan.alerts, pre_live: plan.pre_live, obligation_cents: plan.obligation_cents };
  return { ...body, digest: digestOf(stored(body)) };
}
// the root digest recomputed from a PERSISTED bundle (S11's reads verify it against the chain before serving any money)
const rootDigestOf = (persisted) => { const { digest: _d, ...body } = isObj(persisted) ? persisted : {}; return digestOf(stored(body)); };
const inputsOf = (inp) => ({ payee: inp.payee, week: inp.week, cut: inp.cut,
  orders: (inp.orders || []).map((x) => ({ id: x.orderId, proj: normProjection(x.proj), alloc: x.alloc || null, ops: (x.ops || []).map((o) => o.id).sort(), open: !!x.open, frozen: x.frozenPayee || null }))
    .sort((a, b) => (a.id < b.id ? -1 : 1)),
  payee_ops: Object.keys(inp.payeeOps || {}).sort(), ckpt: inp.ckpt || {}, prev_carried: inp.prevCarried || {}, live_from: inp.liveFrom });

// ── the payee node: claim + commit (r3 §2.4), as pure transaction updates ────────────────────────────────────────────────────
// node = { claim?: { attempt_id, week, until }, ckpt_rev?, chain?: { W: { build_id, digest, prior, committed_at } } }
const lastOf = (chain) => { const ks = Object.keys(isObj(chain) ? chain : {}).sort(); return ks.length ? { week: ks[ks.length - 1], ...chain[ks[ks.length - 1]] } : null; };
const priorOf = (node) => { const l = lastOf(isObj(node) ? node.chain : null); return l ? { week: l.week, build_id: l.build_id, digest: l.digest, ckpt_rev: (node.ckpt_rev || 0) } : null; };
// the ONLY week the chain may take next (Codex #520 #5): the week after its last entry; the FIRST entry is `firstWeek` (live_from's week —
// S6's cutover entry, when it lands, is that first entry). Enforced ONCE, by the claim transaction (never only by the scheduler's loop):
// the commit then needs that live claim AND the exact predecessor, so the chain cannot move to another week in between.
const expectedWeek = (node, firstWeek) => { const l = lastOf(isObj(node) ? node.chain : null); return l ? DL.nextWeek(l.week) : firstWeek; };
// ⇒ (cur) => next | undefined (abort); the outcome lands in `out.outcome`
function claimTx({ attemptId, week, now, firstWeek }, out) {
  return (cur) => {
    const node = isObj(cur) ? cur : {};
    if (isObj(node.chain) && node.chain[week]) { out.outcome = 'committed'; return undefined; }
    if (week !== expectedWeek(node, firstWeek)) { out.outcome = 'not_next'; return cur === null ? null : undefined; }
    if (isObj(node.claim) && int(node.claim.until) && node.claim.until > now && node.claim.attempt_id !== attemptId) { out.outcome = 'claimed'; return undefined; }
    out.outcome = 'claimed_by_me'; return { ...node, claim: { attempt_id: attemptId, week, until: now + LEASE_MS } };
  };
}
function commitTx({ attemptId, week, buildId, bundle, now, committedAt = { '.sv': 'timestamp' } }, out) {
  return (cur) => {
    // the SDK's FIRST pass may see its empty local cache (null): return it unchanged so the transaction reruns on the server value — a
    // commit always needs a live claim, so a node that is truly absent stays absent (outcome lease_lost)
    if (cur === null) { out.outcome = 'lease_lost'; return null; }
    const node = isObj(cur) ? cur : {};
    if (!isObj(node.claim) || node.claim.attempt_id !== attemptId || node.claim.week !== week || !(node.claim.until > now)) { out.outcome = 'lease_lost'; return undefined; }
    if (isObj(node.chain) && node.chain[week]) { out.outcome = 'week_committed'; return undefined; }
    if (canon(priorOf(node)) !== canon(bundle.prior || null)) { out.outcome = 'prior_moved'; return undefined; }
    const { claim: _c, ...rest } = node; const p = bundle.prior;
    out.outcome = 'committed';
    return { ...rest, ckpt_rev: (node.ckpt_rev || 0) + 1, chain: { ...(isObj(node.chain) ? node.chain : {}),
      [week]: { build_id: buildId, digest: bundle.digest, ...(p ? { prior: { week: p.week, build_id: p.build_id, digest: p.digest } } : {}), committed_at: committedAt } } };
  };
}

// ── the caches, rebuilt from the chain (r2 §2.4, r4 R4): every committed bundle in week order ──────────────────────────────────
function replayChain(bundles) {
  const ckpt = {}; const orderPayee = {};
  for (const b of bundles) {
    for (const [jid, c] of Object.entries(b.ckpt_after || {})) ckpt[jid] = c;
    for (const [oid, p] of Object.entries(b.order_payee || {})) if (!orderPayee[oid]) orderPayee[oid] = p;
  }
  return { ckpt, order_payee: orderPayee };
}

module.exports = { OVERLAP_MS, CARRY_ALERT_AFTER, LEASE_MS, RP_COMPS, INFO_COMPS, CARRY, compsOf, minus, plus, rpOf, sealWindow, daysOf, bacReady,
  runQualifies, sameRun, liveGate, expectedWeek, overdue, eligibilityOf, planStatement, norm, canon, digestOf, normProjection, buildBundle, rootDigestOf, inputsOf, lastOf, priorOf, claimTx, commitTx, replayChain };
