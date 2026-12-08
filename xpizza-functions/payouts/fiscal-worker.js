'use strict';
// PAYOUTS S8b (PLAN-payouts-s8b r5 §5; Codex #612–#615 APPROVED; #621 fold) — THE fiscal issue worker. Its OWN scheduled function (payouts/fiscal-
// function.js), its OWN lease: the Monday seal never runs it, so a backlog or a failure here can never consume the seal budget or block a seal.
//   FENCING (Codex #621-3, advisor ruling): the lease carries a monotonic incarnation `inc`, bumped by the takeover transaction. EVERY queue /
//     progress write is a transaction on its own node that stamps `inc` and ABORTS when the node already carries a STRICTLY higher inc (a same-inc
//     rewrite is an idempotent no-op). An issued document leaves a TOMBSTONE { done, inc, tried_at: -1 } instead of a removal, so a stale owner
//     (a timed-out request Cloud Run kept running) can neither move progress back nor resurrect an issued entry. Only this worker reads the
//     queue; tried_at −1 is outside issuance's startAt(0), and the reads (pagos-core / getFiscalDoc) never read the queue at all.
//   PHASE A — PUBLICATION (r5 §5.1): from COMMITTED, VERIFIED bundles only (ledger/bundle-verify.js). Payees are discovered round-robin from a
//     durable cursor `fiscal_rr` (orderByKey pages of live_from — bounded, fair, no index; Codex #621-2, deviation from r5's least-recently-
//     published order). Per payee the durable progress `fiscal_pub/{payee} = { week, rank?, after?, at, inc }` is a position in THE publication
//     order — (week, kind rank: factura 0 / nc 1, doc_key) — and ONE comparator (cmpPos) both sorts a week's documents and resumes after the
//     position (Codex #621-1: a factura whose key sorts after an NC's can never skip the NC). Every week walked — empty ones included — and
//     every entry created costs one unit of the pass budget; the deadline is checked per week; the progress is checkpointed after every page.
//     Entries are CREATE-ONCE (an existing entry or tombstone is a no-op) and progress only moves FORWARD, so a kill between them re-runs the
//     same no-op creates: exactly once without a multi-path update.
//   PHASE B — ISSUANCE (r5 §5.2–§5.4): the queue paged by `tried_at` (rules .indexOn — least-recently-tried first). Each entry is STAMPED tried
//     BEFORE it is verified or issued, and each document is handled in its own try (Codex #621-4): a failing document drops behind and the
//     healthy ones progress; no alert of the worker's own (advisor ruling #8). Before ANY issuer call, every document is re-verified: 1 chain-
//     selected build (else stale_build), 2 the root digest recomputed (else root_digest), 3 the manifest version + the doc in it, 4 its doc_key /
//     input_digest / membership re-derived, 6 no hold, 7 an NC's ORIGINAL factura: its chain-selected verified bundle, that factura's
//     input_digest = the NC's frozen original_input_digest, and its binding verified IN FULL by THE read side's own fiscal/binding-verify
//     originalBound (the binding AND its CAI version; Codex #621-5) — else original_unverified (original_not_bound waits).
//     RENDERER_V null (fiscal/render/version.js, until S8c) ⇒ hold renderer_not_ready: NO issuer call, NO number, NO alert. With a version,
//     the issuer (fiscal/sherpa-issuer.issue) is the ONLY writer of a number and its refusal alert is the ONLY alert (the worker raises none).
// Codes only in logs / holds, never values.
const crypto = require('crypto');
const BV = require('../ledger/bundle-verify');
const DL = require('../driver-ledger/ledger-core');
const ISS = require('../fiscal/sherpa-issuer');
const FV = require('../fiscal/binding-verify');
const { RENDERER_V } = require('../fiscal/render/version');

const ROOT = 'ledger/payout';
const QUEUE = `${ROOT}/fiscal_queue`;
const PUB = `${ROOT}/fiscal_pub`;
const RR = `${ROOT}/fiscal_rr`;
const LEASE = `${ROOT}/fiscal_lease`;
const LEASE_MS = 6 * 60000;     // ≥ payoutFiscalIssue's timeoutSeconds (300 s)
const BUDGET_MS = 240000;       // inside the 300 s timeout
const PUB_BUDGET_MS = 60000;    // phase A's share
const PUB_PAGE = 50;            // phase A units per pass: one per week walked + one per entry created, across all payees
const PAGE = 25;                // documents issued (or held) per pass
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const int = (x) => Number.isSafeInteger(x);
const val = async (db, p) => (await db.ref(p).once('value')).val();

// the takeover: ONE transaction that bumps the incarnation ⇒ inc | null (leased elsewhere)
async function takeLease(db, invocationId, now) {
  let inc = null;
  await db.ref(LEASE).transaction((cur) => {
    const prev = isObj(cur) && int(cur.inc) ? cur.inc : 0;
    if (isObj(cur) && int(cur.until) && cur.until > now && cur.invocation_id !== invocationId) { inc = null; return undefined; }
    inc = prev + 1; return { invocation_id: invocationId, inc, until: now + LEASE_MS };
  });
  return inc;
}

// THE fence: a transaction on ONE node ⇒ 'written' | 'noop' | 'stale'. fn(cur) ⇒ the next value (inc stamped here) or undefined (no-op).
// A no-op returns the CURRENT value (an identity write), never undefined: the Admin SDK's first call sees the cached value — null when
// uncached — and an undefined there would abort before the server's value is ever compared. Only a strictly higher inc aborts, and an inc
// only grows, so a cached higher inc is a real one.
async function fencedWrite(db, path, inc, fn) {
  let res = 'noop';
  await db.ref(path).transaction((cur) => {
    if (isObj(cur) && int(cur.inc) && cur.inc > inc) { res = 'stale'; return undefined; }
    const next = fn(cur);
    if (next === undefined) { res = 'noop'; return cur; }
    res = 'written'; return { ...next, inc };
  });
  return res;
}

// THE publication order: (week, kind rank, doc_key). One comparator sorts a week's documents AND resumes after a saved position.
const docRank = (d) => (d.doc_type === 'factura' ? 0 : 1);
const posOf = (week, d) => ({ week, rank: docRank(d), key: d.doc_key });
function cmpPos(a, b) {
  if (a.week !== b.week) return a.week < b.week ? -1 : 1;
  const ra = int(a.rank) ? a.rank : -1; const rb = int(b.rank) ? b.rank : -1;   // a week START (no rank) precedes every document of it
  if (ra !== rb) return ra - rb;
  const ka = typeof a.key === 'string' ? a.key : ''; const kb = typeof b.key === 'string' ? b.key : '';
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}
const pubOrder = (week, docs) => [...(docs.factura ? [docs.factura] : []), ...docs.ncs].sort((a, b) => cmpPos(posOf(week, a), posOf(week, b)));
const progPos = (p) => ({ week: p.week, ...(int(p.rank) ? { rank: p.rank } : {}), ...(typeof p.after === 'string' ? { key: p.after } : {}) });

// the checkpoint: forward-only, fenced
const checkpointPub = (db, payee, pos, inc, now) => fencedWrite(db, `${PUB}/${payee}`, inc, (cur) => {
  if (isObj(cur) && typeof cur.week === 'string' && cmpPos(progPos(cur), pos) >= 0) return undefined;   // never backwards, never a rewrite
  return { week: pos.week, ...(int(pos.rank) ? { rank: pos.rank, after: pos.key } : {}), at: now };
});

// PHASE A for ONE payee ⇒ { made, stale }. budget = { left } shared by the pass; deadline = the clock value phase A must stop at.
async function publishPayee(db, { payee, liveFrom, budget, deadline, inc, clock }) {
  const prog = await val(db, `${PUB}/${payee}`);
  let pos = isObj(prog) && typeof prog.week === 'string' ? progPos(prog) : { week: DL.weekOf(liveFrom) };
  let made = 0;
  while (budget.left > 0 && clock() <= deadline) {
    budget.left -= 1;   // every week walked costs one unit, an empty one included
    const week = pos.week;
    const entry = await val(db, `${ROOT}/payees/${payee}/chain/${week}`);
    if (!isObj(entry)) break;   // not committed yet: the progress waits here
    const v = await BV.readVerified(db, payee, week, entry);
    if (!v.ok) throw Object.assign(new Error('fiscal: a committed bundle failed verification'), { code: v.code });
    const docs = BV.documentsOf(v.bundle);
    if (docs === 'bad') throw Object.assign(new Error('fiscal: unknown manifest version'), { code: 'manifest' });
    const list = docs ? pubOrder(week, docs).filter((d) => cmpPos(posOf(week, d), pos) > 0) : [];
    const take = list.slice(0, budget.left);
    for (const d of take) {
      const r = await fencedWrite(db, `${QUEUE}/${d.doc_key}`, inc, (cur) => (cur === null ? { payee, week, build_id: entry.build_id, doc_type: d.doc_type, enq_at: clock(), tried_at: 0 } : undefined));
      if (r === 'stale') return { made, stale: true };
      if (r === 'written') made += 1;
    }
    budget.left -= take.length;
    if (take.length === list.length) pos = { week: DL.nextWeek(week) };   // the week is done: the next one's START
    else if (take.length) pos = posOf(week, take[take.length - 1]);      // the page ends inside this week (nothing fit ⇒ the position stays)
    if ((await checkpointPub(db, payee, pos, inc, clock())) === 'stale') return { made, stale: true };   // the page's checkpoint
    if (take.length < list.length) break;
  }
  return { made, stale: false };
}

// the round-robin discovery: up to `n` live payees after the cursor, wrapping once ⇒ [[payee, live_from]]
async function discoverPayees(db, n) {
  const rr = await val(db, `${RR}/after`);
  const page = async (q) => Object.entries(isObj(q) ? q : {}).filter(([, v]) => int(v));
  const after = typeof rr === 'string' ? rr : null;
  let got = after === null ? [] : (await page((await db.ref(`${ROOT}/live_from`).orderByKey().startAt(after).limitToFirst(n + 1).once('value')).val())).filter(([p]) => p !== after).slice(0, n);
  if (got.length < n) {
    const head = await page((await db.ref(`${ROOT}/live_from`).orderByKey().limitToFirst(n).once('value')).val());
    for (const e of head) if (got.length < n && !got.some(([p]) => p === e[0])) got.push(e);
  }
  return got;
}

async function publish(db, { clock, t0, pubPage, inc }) {
  const budget = { left: pubPage }; const deadline = t0 + PUB_BUDGET_MS;
  const results = []; let made = 0;
  for (const [payee, liveFrom] of await discoverPayees(db, pubPage)) {
    if (budget.left <= 0 || clock() > deadline) break;
    let r;
    try { r = await publishPayee(db, { payee, liveFrom, budget, deadline, inc, clock }); made += r.made; results.push({ payee, published: r.made }); }
    catch (e) { results.push({ payee, published: 0, error: (e && e.code) || 'publish_failed' }); }   // that payee resumes on its next turn
    if ((r && r.stale) || (await fencedWrite(db, RR, inc, () => ({ after: payee }))) === 'stale') return { made, results, stale: true };
  }
  return { made, results, stale: false };
}

// PHASE B: steps 1–7 for ONE queued document ⇒ { doc } | { hold, step }. bundles: a per-pass cache of verified bundles by build_id.
async function verifyQueued(db, rd, key, q, bundles) {
  const bundleOf = async (payee, week) => {
    const entry = await val(db, `${ROOT}/payees/${payee}/chain/${week}`);
    if (!isObj(entry)) return { hold: 'stale_build', step: 1 };
    if (!bundles.has(entry.build_id)) bundles.set(entry.build_id, BV.readVerified(db, payee, week, entry));
    const v = await bundles.get(entry.build_id);
    return v.ok ? { entry, bundle: v.bundle } : { hold: 'root_digest', step: 2 };
  };
  if (!isObj(q) || typeof q.payee !== 'string' || typeof q.week !== 'string') return { hold: 'queue_entry', step: 1 };
  // 1. chain-selected: the queue's build must BE the chain's build of (payee, week)
  const entry = await val(db, `${ROOT}/payees/${q.payee}/chain/${q.week}`);
  if (!isObj(entry) || entry.build_id !== q.build_id) return { hold: 'stale_build', step: 1 };
  // 2. the root digest recomputed
  const own = await bundleOf(q.payee, q.week);
  if (own.hold) return own;
  // 3. the manifest version + the document in it
  const docs = BV.documentsOf(own.bundle);
  if (!isObj(docs)) return { hold: 'manifest', step: 3 };
  const doc = [docs.factura, ...docs.ncs].find((d) => isObj(d) && d.doc_key === key);
  if (!doc) return { hold: 'not_in_manifest', step: 3 };
  // 4. its key, digest and membership re-derived
  const why = BV.docProblem(doc, q.payee, q.week);
  if (why) return { hold: why, step: 4 };
  // 6. no hold frozen on it
  if (doc.hold !== undefined) return { hold: doc.hold, step: 6 };
  // 7. an NC's ORIGINAL factura: chain-selected + verified, the frozen digest, and its binding verified IN FULL (THE read side's check)
  if (doc.doc_type === 'nc') {
    const o = await bundleOf(q.payee, doc.original_week);
    if (o.hold) return { hold: 'original_unverified', step: 7 };
    const od = BV.documentsOf(o.bundle);
    const fac = isObj(od) ? od.factura : null;
    if (!isObj(fac) || fac.doc_key !== doc.original || fac.input_digest !== doc.original_input_digest || BV.docProblem(fac, q.payee, doc.original_week)) return { hold: 'original_unverified', step: 7 };
    if ((await rd.binding(doc.original)) === null) return { hold: 'original_not_bound', step: 7 };   // waits: facturas run first
    if (!(await FV.originalBound(rd, doc))) return { hold: 'original_unverified', step: 7 };
  }
  return { doc };
}

async function issuePage(db, { clock, rendererV, page, inc }) {
  // every live tried_at is an integer ≥ 0 (0 = never tried) and a tombstone's is −1, so startAt(0) keeps exactly the live entries
  const rows = (await db.ref(QUEUE).orderByChild('tried_at').startAt(0).limitToFirst(page).once('value')).val();
  // within the page: facturas before NCs (an NC needs its original bound), then by WEEK so numbers follow the weeks chronologically, then key
  const wk = (x) => (isObj(x) && typeof x.week === 'string' ? x.week : '');
  const entries = Object.entries(isObj(rows) ? rows : {}).sort(([ka, a], [kb, b]) => {
    const ta = isObj(a) && a.doc_type === 'factura' ? 0 : 1; const tb = isObj(b) && b.doc_type === 'factura' ? 0 : 1;
    return (ta - tb) || (wk(a) < wk(b) ? -1 : wk(a) > wk(b) ? 1 : 0) || (ka < kb ? -1 : 1);
  });
  const bundles = new Map(); const rd = FV.reader(db); const results = [];
  const live = (cur) => isObj(cur) && cur.done !== true;
  for (const [key, q] of entries) {
    // the attempt is RECORDED first: a document that fails below has already dropped behind the healthy ones
    const st = await fencedWrite(db, `${QUEUE}/${key}`, inc, (cur) => (live(cur) ? { ...cur, tried_at: clock() } : undefined));
    if (st === 'stale') return { results, stale: true };
    if (st !== 'written') continue;
    let out;
    try {
      out = await verifyQueued(db, rd, key, q, bundles);
      if (out.doc) {
        if (rendererV === null) out = { hold: 'renderer_not_ready', step: 'renderer' };   // until S8c: no issuer call, no number, no alert
        else {
          const d = out.doc;
          const r = await ISS.issue(db, { doc_key: d.doc_key, doc_type: d.doc_type, input_digest: d.input_digest, renderer_v: rendererV, ...(d.doc_type === 'nc' ? { original_doc_key: d.original } : {}) }, { clock });
          out = (r.outcome === 'issued' || r.outcome === 'retransmit') ? { done: r.outcome } : { hold: r.outcome === 'conflict' ? 'conflict' : r.reason || 'refused', step: 'issuer' };
        }
      }
    } catch (e) { out = { hold: 'error', step: 'exception' }; }   // this document only; the page goes on
    if (out.done) {
      const t = await fencedWrite(db, `${QUEUE}/${key}`, inc, (cur) => (live(cur) ? { done: true, tried_at: -1 } : undefined));   // the TOMBSTONE
      if (t === 'stale') return { results, stale: true };
      results.push({ key, outcome: out.done }); continue;
    }
    const h = await fencedWrite(db, `${QUEUE}/${key}`, inc, (cur) => (live(cur) ? { ...cur, hold: out.hold, step: out.step } : undefined));
    if (h === 'stale') return { results, stale: true };
    results.push({ key, outcome: 'held', hold: out.hold, step: out.step });
  }
  return { results, stale: false };
}

// THE job ⇒ { outcome, published, issued }. deps: { db, clock, rendererV?, pubPage?, page?, invocationId? }
async function runFiscalJob({ db, clock, rendererV = RENDERER_V, pubPage = PUB_PAGE, page = PAGE, invocationId = crypto.randomBytes(8).toString('hex') }) {
  const t0 = clock();
  const inc = await takeLease(db, invocationId, t0);
  if (inc === null) return { outcome: 'leased_elsewhere', published: [], issued: [] };
  const pub = await publish(db, { clock, t0, pubPage, inc });
  if (pub.stale) return { outcome: 'stale', published: pub.results, issued: [] };
  const iss = clock() - t0 > BUDGET_MS ? { results: [], stale: false } : await issuePage(db, { clock, rendererV, page, inc });
  return { outcome: iss.stale ? 'stale' : 'done', published: pub.results, issued: iss.results };
}

module.exports = { QUEUE, PUB, RR, LEASE, LEASE_MS, PUB_PAGE, PUB_BUDGET_MS, PAGE, takeLease, fencedWrite, cmpPos, pubOrder, publishPayee, discoverPayees, publish, verifyQueued, issuePage, runFiscalJob };
