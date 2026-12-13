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
const RP_COMPS = ['food', 'commission', 'isv', 'fee', 'offer_credit', 'dispute_credit', 'other', 'anuncio'];   // anuncio: PLAN-anuncio-ledger r5 §4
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
// r9: applied directly (no order); every other payee-scope family is not a statement input. PLAN-anuncio-ledger r5 §4: the Anuncio charge
// (a charge, or a zero kind LISTED ONCE) and its refund are payee-level too, stated by inclusion
const ANUNCIO_FAMILIES = new Set(['anuncio_charge', 'anuncio_refund']);
const PAYEE_LEVEL = new Set(['opening', 'adjustment', ...ANUNCIO_FAMILIES]);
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
  else if (ANUNCIO_FAMILIES.has(j.family)) {   // −gross for a charge, +gross for a refund; |anuncio| = net + ISV from the lines (nothing added on top)
    if (-rp !== net(j.lines, 'anuncio_revenue') + net(j.lines, 'isv_payable')) throw new Error(`seal: ${j.family} does not split into net + ISV`);
    c.anuncio = rp;
  }
  else c.other = rp;   // manual refund, chargeback, adjustment, opening, …
  c.delivery = net(j.lines, 'delivery_revenue'); c.tip = net(j.lines, 'tip_liability');
  return clean(c);
}
const clean = (c) => Object.fromEntries(COMPS.filter((k) => c[k]).map((k) => [k, c[k]]));
const minus = (a, b) => clean(Object.fromEntries(COMPS.map((k) => [k, (a[k] || 0) - ((b && b[k]) || 0)])));
const plus = (a, b) => clean(Object.fromEntries(COMPS.map((k) => [k, (a[k] || 0) + ((b && b[k]) || 0)])));
const rpOf = (c) => RP_COMPS.reduce((s, k) => s + (c[k] || 0), 0);
const empty = (c) => !Object.keys(c).length;

// an Anuncio op's statement line { kind, week, booking_id } + its checkpoint extras: fiscal_key + the SIGNED fiscal { net, isv } (+ charge,
// − refund) only when it carries money (r5 §6: the factura / NC key); the zero kinds are listed once (listOnce), the charge family only
function anuncioMeta(op) {
  const d = isObj(op.detail) ? op.detail : {};
  const line = { kind: d.kind, week: d.week, booking_id: d.booking_id };
  const sign = op.family === 'anuncio_refund' ? -1 : 1;
  const ckpt = int(d.gross_cents) && d.gross_cents > 0 ? { fiscal_key: `anuncio:${d.booking_id}`, fiscal: { net: sign * d.net_cents, isv: sign * d.isv_cents } } : null;
  return { line, extra: { listOnce: op.family === 'anuncio_charge', ckpt } };
}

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
  if (!p && rid && int(alloc.created_at)) { const m = MAP.payeeAt(log, rid, alloc.created_at, { before: cut }); p = m ? m.payee : null; }   // the FROZEN time (S8b)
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
  // extra (PLAN-anuncio-ledger r5 §4, Anuncio ops only): listOnce ⇒ an EMPTY delta is still applied once (the zero kinds: an application with
  // no delta + its checkpoint, so it is listed in exactly one statement); ckpt ⇒ extra checkpoint fields (fiscal_key + the signed fiscal)
  const apply = (jid, j, comp, meta, extra = null) => {
    const prev = ckpt[jid];
    if (prev && prev.payee_id !== payee) return false;   // a journal frozen to another payee: never restated (checkpoint_conflict)
    const d = minus(comp, prev && prev.comp);
    if (empty(d) && !(extra && extra.listOnce && !prev)) return true;
    applications[jid] = { ...meta, family: j.family, ...(empty(d) ? {} : { delta: d }) };
    ckptAfter[jid] = { payee_id: payee, src: meta.src, ...(meta.order_id ? { order_id: meta.order_id } : {}), ...(empty(comp) ? {} : { comp }), ...(extra && extra.ckpt ? extra.ckpt : {}), through_week: week };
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
    const an = ANUNCIO_FAMILIES.has(op.family) ? anuncioMeta(op) : null;
    if (!apply(id, op, compsOf(op), { rid: op.rid, src: 'o', ...(an ? { anuncio: an.line, ...(an.extra.ckpt || {}) } : {}) }, an && an.extra)) alerts.push({ type: 'payout_checkpoint_conflict', op_id: id });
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
// S8b (r5 §1, §3, §4): the body also carries the fiscal `manifest` (+ its persisted discriminator v/complete), the per-order fiscal records
// `fis_after` and each order's `sale` — all under the root digest. `s8b: false` is the ONE test seam (r5 §4: old-bundle cells through the
// REAL seal); production never passes it, and its body is exactly the S11 C2 key set.
function buildBundle({ payee, week, attemptRef, inputs, plan, prior, fiscal = null, s8b = true }) {
  if (s8b && !(isObj(fiscal) && isObj(fiscal.manifest))) throw new Error('seal: buildBundle needs the fiscal manifest');
  const statement = { payee, week, branches: plan.branches, totals: plan.totals, review: plan.review, obligation_cents: plan.obligation_cents };
  const body = { attempt_ref: attemptRef, input_digest: digestOf(inputs), prior: prior || null, statement: { ...statement, digest: digestOf(stored(statement)) },
    applications: plan.applications, ckpt_after: plan.ckpt_after, order_payee: plan.order_payee, carried: plan.carried, orders: s8b ? withSale(plan.orders, inputs) : plan.orders,
    // the alert intents travel WITH the committed bundle, so a crash after the commit re-delivers them (Codex #520 #4); the pre-live
    // journals excluded by the cutover boundary are recorded for the audit (never stated)
    alerts: s8b ? [...(plan.alerts || []), ...fiscal.alerts] : plan.alerts, pre_live: plan.pre_live, obligation_cents: plan.obligation_cents,
    ...(s8b ? { manifest: fiscal.manifest, fis_after: fiscal.fis_after } : {}) };
  return { ...body, digest: digestOf(stored(body)) };
}
// ── PAYOUTS S8b (PLAN-payouts-s8b r5, Codex #612–#615 APPROVED) ─────────────────────────────────────────────────────────────────
// THE PER-ORDER FREEZE (r5 §3): `sale` from the seal's OWN resolved snapshot (x.alloc = rebuild.readSources ⇒ snapshotOf: cash ledger_alloc,
// SDK payment_sdk/{oid}/ledger, hosted the active-or-single attempt's ledger) — never an orders/{id} field. null when the snapshot is absent
// or ambiguous (snapshotOf ⇒ null), or carries neither a resolved time nor a known method.
const SALE_METHODS = new Set(['cash', 'online', 'card_delivery']);
const hnDay = (t) => new Date(t - DL.HN_OFFSET_MS).toISOString().slice(0, 10);
function saleOf(alloc) {
  if (!isObj(alloc)) return null;
  const at = int(alloc.created_at) && alloc.created_at > 0 ? alloc.created_at : null;
  const method = SALE_METHODS.has(alloc.payment_method) ? alloc.payment_method : null;
  if (at === null && method === null) return null;
  return { day: at === null ? null : hnDay(at), at, method };
}
// THE FISCAL MANIFEST (r5 §1–§2). Components are RESTAURANT-side (compsOf: a charge is commission −1000 / isv −150); the ONE conversion to
// Sherpa's side is fc = −commission, fi = −isv, per component: a positive part is a CHARGE (invoiced on W's factura), a negative part a
// REDUCTION (allocated to the order's invoiced facturas, newest week first, never below 0 — one NC per original). The amounts are the
// projector's already-rounded per-order deltas (D3 = A): nothing is re-taxed. Fiscal state is per ORDER (commission and commission_reversal
// are different journals of the SAME order — projector.js), in its own cache `fis/{payee}/{order}` (never inside the journal checkpoint).
const FISCAL = ['commission', 'isv'];
const MANIFEST_V = 1;
// PLAN-anuncio-ledger r5 §6: a manifest whose documents carry an `anuncio` section is v2; every other manifest stays v1 BYTE-IDENTICAL
// (so no existing bundle, digest or reader changes). Readers accept both (manifestVersionOk); the persisted v is the discriminator.
const MANIFEST_V2 = 2;
const manifestVersionOk = (v) => v === MANIFEST_V || v === MANIFEST_V2;
const ANUNCIO_KEY_RE = /^anuncio:b_[a-z0-9]+$/;   // the fiscal key of an Anuncio booking (fis/{payee}/{key}); an order id never matches
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const docKeyOf = (type, payee, week, original) => sha(`${type}|${payee}|${week}${original ? `|${original}` : ''}`);
const docDigestOf = (doc) => { const { input_digest: _i, ...rest } = isObj(doc) ? doc : {}; return digestOf(stored(rest)); };
// Sherpa-side commission / ISV currently stated for an order: −Σ comp over its checkpointed journals (a journal without the component adds 0)
// The fiscal-KEY form (r2 §4.2, an Anuncio key): Σ the signed checkpoint `fiscal` { net, isv } over the checkpoints with that key — the
// record's `commission` slot carries the Anuncio NET (the same fis shape and invariants as an order)
const statedOf = (ckpt, oid) => {
  const s = { commission: 0, isv: 0 };
  if (ANUNCIO_KEY_RE.test(oid)) {
    for (const c of Object.values(isObj(ckpt) ? ckpt : {})) if (isObj(c) && c.fiscal_key === oid && isObj(c.fiscal)) { s.commission += c.fiscal.net || 0; s.isv += c.fiscal.isv || 0; }
    return s;
  }
  for (const c of Object.values(isObj(ckpt) ? ckpt : {})) if (isObj(c) && c.order_id === oid && isObj(c.comp)) for (const k of FISCAL) s[k] -= c.comp[k] || 0;
  return s;
};
const zero = () => ({ commission: 0, isv: 0 });
const pair = (v) => ({ commission: isObj(v) && int(v.commission) ? v.commission : 0, isv: isObj(v) && int(v.isv) ? v.isv : 0 });
// the replay invariants (r5 §2.5) of ONE order's fiscal record against its stated commission ⇒ null | the first violation code
function fisViolation(rec, stated) {
  let inv = zero(); let used = zero();
  for (const e of Object.values(rec.inv)) {
    for (const k of FISCAL) {
      const amt = e[k]; const rem = e[`rem_${k}`];
      if (!int(amt) || !int(rem) || rem < 0 || rem > amt) return 'rem_bounds';
      inv[k] += amt; used[k] += amt - rem;
    }
  }
  for (const k of FISCAL) {
    if (used[k] !== rec.credited[k]) return 'credited';
    if (stated[k] !== rec.base[k] + inv[k] - rec.credited[k] - rec.uncovered[k]) return 'stated';
  }
  return null;
}
// in = { plan (planStatement's), ckpt (the seal's input checkpoint), fisPrev: { order_id: record }, recipient: { rev, razon_social, rtn,
// address } | null, payee, week } ⇒ { manifest, fis_after, alerts }. Throws `fis_invariant` (the attempt is abandoned, never committed).
function planManifest({ plan, ckpt = {}, fisPrev = {}, recipient = null, payee, week }) {
  const { start, end } = DL.weekBounds(week);
  const period = { week, from: start, to: end };
  const byOrder = new Map();
  for (const a of Object.values(plan.applications || {})) {
    // an order's application (today), or an Anuncio application keyed by its fiscal key (its frozen signed net / ISV: + charge, − refund)
    const anu = isObj(a) && typeof a.order_id !== 'string' && ANUNCIO_KEY_RE.test(String(a.fiscal_key)) && isObj(a.fiscal) && isObj(a.anuncio);
    if (!isObj(a) || (typeof a.order_id !== 'string' && !anu)) continue;
    const key = anu ? a.fiscal_key : a.order_id;
    const d = isObj(a.delta) ? a.delta : {}; const f = anu ? { commission: a.fiscal.net || 0, isv: a.fiscal.isv || 0 } : { commission: -(d.commission || 0), isv: -(d.isv || 0) };
    if (!f.commission && !f.isv) continue;
    const m = byOrder.get(key) || { rid: a.rid, chg: zero(), red: zero(), ...(anu ? { anuncio: { booking_id: a.anuncio.booking_id, week: a.anuncio.week } } : {}) };
    for (const k of FISCAL) { if (f[k] > 0) m.chg[k] += f[k]; else if (f[k] < 0) m.red[k] -= f[k]; }
    byOrder.set(key, m);
  }
  const facturaKey = docKeyOf('factura', payee, week);
  const facLines = {}; const ncParts = {}; const fisAfter = {}; const alerts = [];
  // an Anuncio key's amounts go to the document's `anuncio` section (one entry per booking), never to the order lines
  const facAnuncio = [];
  const add = (lines, anuncio, m, oid, c, i) => (m.anuncio ? anuncio.push({ rid: m.rid, booking_id: m.anuncio.booking_id, week: m.anuncio.week, net_cents: c, isv_cents: i }) : addLine(lines, m.rid, oid, c, i));
  const addLine = (lines, rid, oid, c, i) => { const l = lines[rid] || (lines[rid] = { commission_cents: 0, isv_cents: 0, orders: new Set() }); l.commission_cents += c; l.isv_cents += i; l.orders.add(oid); };
  for (const oid of [...byOrder.keys()].sort()) {
    const m = byOrder.get(oid); const prev = isObj(fisPrev[oid]) ? fisPrev[oid] : null;
    const rec = { inv: {}, base: prev ? pair(prev.base) : statedOf(ckpt, oid), credited: prev ? pair(prev.credited) : zero(), uncovered: prev ? pair(prev.uncovered) : zero() };
    for (const [w, e] of Object.entries(prev && isObj(prev.inv) ? prev.inv : {})) rec.inv[w] = { ...e };
    // 1. charges first: W's factura
    if (m.chg.commission || m.chg.isv) {
      const e = rec.inv[week] || { doc_key: facturaKey, commission: 0, isv: 0, rem_commission: 0, rem_isv: 0 };
      for (const k of FISCAL) { e[k] += m.chg[k]; e[`rem_${k}`] += m.chg[k]; }
      rec.inv[week] = e; add(facLines, facAnuncio, m, oid, m.chg.commission, m.chg.isv);
    }
    // 2. reductions, newest original week first (week ids sort chronologically), never below 0
    const left = { ...m.red };
    for (const w of Object.keys(rec.inv).sort().reverse()) {
      if (!left.commission && !left.isv) break;
      const e = rec.inv[w]; const take = { commission: Math.min(e.rem_commission, left.commission), isv: Math.min(e.rem_isv, left.isv) };
      if (!take.commission && !take.isv) continue;
      for (const k of FISCAL) { e[`rem_${k}`] -= take[k]; left[k] -= take[k]; rec.credited[k] += take[k]; }
      const part = ncParts[e.doc_key] || (ncParts[e.doc_key] = { original_week: w, lines: {}, anuncio: [] });
      add(part.lines, part.anuncio, m, oid, take.commission, take.isv);
    }
    // 3. beyond capacity: never credited, never negative — recorded + ONE accountant alert per order (r5 §2.4)
    if (left.commission || left.isv) { for (const k of FISCAL) rec.uncovered[k] += left[k]; alerts.push({ type: 'payout_nc_uncovered', order_id: oid }); }
    fisAfter[oid] = rec;
  }
  const docLines = (lines) => Object.keys(lines).sort().map((rid) => ({ rid, commission_cents: lines[rid].commission_cents, isv_cents: lines[rid].isv_cents, orders: lines[rid].orders.size }));
  // totals: the order lines' commission / ISV keep their meaning; an Anuncio section adds its own net / ISV, and total_cents is all of it
  const totalsOf = (ls, an) => {
    const c = ls.reduce((s, l) => s + l.commission_cents, 0); const i = ls.reduce((s, l) => s + l.isv_cents, 0);
    if (!an.length) return { commission_cents: c, isv_cents: i, total_cents: c + i };
    const n = an.reduce((s, x) => s + x.net_cents, 0); const ai = an.reduce((s, x) => s + x.isv_cents, 0);
    return { commission_cents: c, isv_cents: i, anuncio_net_cents: n, anuncio_isv_cents: ai, total_cents: c + i + n + ai };
  };
  const docOf = (type, lines, orig, anuncio = []) => {
    const ls = docLines(lines); const an = [...anuncio].sort((x, y) => (x.booking_id < y.booking_id ? -1 : 1));
    const doc = { doc_type: type, doc_key: docKeyOf(type, payee, week, orig && orig.doc_key), payee_id: payee, period,
      ...(recipient ? { recipient } : { hold: 'recipient_missing' }), lines: ls, ...(an.length ? { anuncio: an } : {}), totals: totalsOf(ls, an),
      original: orig ? orig.doc_key : null, original_week: orig ? orig.week : null, original_input_digest: orig ? orig.digest : null };
    return { ...doc, input_digest: docDigestOf(doc) };
  };
  const factura = Object.keys(facLines).length || facAnuncio.length ? docOf('factura', facLines, null, facAnuncio) : null;
  // the factura's digest is known now: every order invoiced this week records it (the NC original check, r5 §5.2 step 7)
  for (const rec of Object.values(fisAfter)) if (rec.inv[week] && factura) rec.inv[week].digest = factura.input_digest;
  const ncs = {};
  for (const key of Object.keys(ncParts).sort()) {
    const p = ncParts[key];
    const digest = p.original_week === week ? (factura && factura.input_digest) : Object.values(fisAfter).map((r) => r.inv[p.original_week]).find((e) => e && e.doc_key === key && typeof e.digest === 'string')?.digest;
    if (typeof digest !== 'string') throw Object.assign(new Error('seal: NC original without a factura digest'), { code: 'fis_invariant' });
    ncs[key] = docOf('nc', p.lines, { doc_key: key, week: p.original_week, digest }, p.anuncio);
  }
  // the replay invariants, every touched order, against the checkpoint AFTER this week
  const after = { ...(isObj(ckpt) ? ckpt : {}), ...(plan.ckpt_after || {}) };
  for (const [oid, rec] of Object.entries(fisAfter)) {
    const why = fisViolation(rec, statedOf(after, oid));
    if (why) throw Object.assign(new Error(`seal: fiscal invariant (${why})`), { code: 'fis_invariant', order_id: oid });
  }
  const v = [factura, ...Object.values(ncs)].some((d) => d && d.anuncio) ? MANIFEST_V2 : MANIFEST_V;
  return { manifest: { v, complete: true, factura, ncs }, fis_after: fisAfter, alerts };
}
// the bundle's frozen history + the sale freeze: each stated order's `sale` from its own input snapshot (inputs.orders[].alloc)
function withSale(orders, inputs) {
  const alloc = new Map(((inputs && inputs.orders) || []).map((o) => [o.id, o.alloc]));
  // S8b-L: the snapshot's priced item lines are frozen beside the sale (from the SAME resolved snapshot), when it has them
  const allocLinesOf = (a) => (isObj(a) && Array.isArray(a.lines) && a.lines.length ? a.lines : null);
  return Object.fromEntries(Object.entries(orders || {}).map(([oid, h]) => { const l = allocLinesOf(alloc.get(oid)); return [oid, { ...h, sale: saleOf(alloc.get(oid)), ...(l ? { lines: l } : {}) }]; }));
}

// the root digest recomputed from a PERSISTED bundle (S11's reads verify it against the chain before serving any money)
const rootDigestOf = (persisted) => { const { digest: _d, ...body } = isObj(persisted) ? persisted : {}; return digestOf(stored(body)); };
const inputsOf = (inp) => ({ payee: inp.payee, week: inp.week, cut: inp.cut,
  orders: (inp.orders || []).map((x) => ({ id: x.orderId, proj: normProjection(x.proj), alloc: x.alloc || null, ops: (x.ops || []).map((o) => o.id).sort(), open: !!x.open, frozen: x.frozenPayee || null }))
    .sort((a, b) => (a.id < b.id ? -1 : 1)),
  payee_ops: Object.keys(inp.payeeOps || {}).sort(), ckpt: inp.ckpt || {}, prev_carried: inp.prevCarried || {}, live_from: inp.liveFrom,
  // S8b: the fiscal inputs (the in-scope orders' prior fiscal records + the frozen recipient) — absent on the s8b:false seam
  ...(inp.fisPrev !== undefined ? { fis: inp.fisPrev, recipient: inp.recipient || null } : {}) });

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
  runQualifies, sameRun, liveGate, expectedWeek, overdue, eligibilityOf, planStatement, norm, canon, digestOf, normProjection, buildBundle, rootDigestOf, inputsOf, lastOf, priorOf, claimTx, commitTx, replayChain,
  MANIFEST_V, MANIFEST_V2, manifestVersionOk, ANUNCIO_KEY_RE, ANUNCIO_FAMILIES, saleOf, docKeyOf, docDigestOf, statedOf, planManifest };
