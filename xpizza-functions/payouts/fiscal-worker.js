'use strict';
// PAYOUTS S8b (PLAN-payouts-s8b r5 §5; Codex #612–#615 APPROVED) — THE fiscal issue worker. Its OWN scheduled function (payouts/fiscal-
// function.js), its OWN lease: the Monday seal never runs it, so a backlog or a failure here can never consume the seal budget or block a seal.
//   PHASE A — PUBLICATION (r5 §5.1, Codex #613-2 / #614-1): from COMMITTED, VERIFIED bundles only (ledger/bundle-verify.js), each live payee
//     least-recently-published first, from its durable progress `ledger/payout/fiscal_pub/{payee} = { week, after, at }` (independent of the
//     seal's ckpt_mark). ONE page = ≤ PUB_PAGE queue entries (the factura first, then the NCs by doc_key after `after`) AND the new progress,
//     in ONE atomic multi-path update: all or nothing, so a doc is never in the queue while the progress still points before it (exactly once).
//     Each payee in its own try: a failed write leaves THAT payee's progress unchanged (it resumes next pass) and the pass moves on.
//   PHASE B — ISSUANCE (r5 §5.2–§5.4): the queue paged by `tried_at` (rules .indexOn — least-recently-tried first; every outcome stamps it, so
//     held documents rotate). Before ANY issuer call, every document is re-verified: 1 chain-selected build (else stale_build), 2 the root
//     digest recomputed (else root_digest), 3 the manifest version + the doc in it, 4 its doc_key / input_digest / membership re-derived,
//     6 no hold, 7 an NC's ORIGINAL factura: its chain-selected verified bundle, that factura's input_digest = the NC's frozen
//     original_input_digest, and its binding matching (fiscal/binding-verify.matches) — else original_unverified (original_not_bound waits).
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
const LEASE = `${ROOT}/fiscal_lease`;
const LEASE_MS = 6 * 60000;     // ≥ payoutFiscalIssue's timeoutSeconds (300 s)
const BUDGET_MS = 240000;       // inside the 300 s timeout
const PUB_BUDGET_MS = 60000;    // phase A's share
const PUB_PAGE = 50;            // queue creates per pass, across all payees
const PAGE = 25;                // documents issued (or held) per pass
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const int = (x) => Number.isSafeInteger(x);
const val = async (db, p) => (await db.ref(p).once('value')).val();

async function takeLease(db, invocationId, now) {
  let mine = false;
  await db.ref(LEASE).transaction((cur) => {
    if (cur === null) { mine = true; return { invocation_id: invocationId, until: now + LEASE_MS }; }
    if (isObj(cur) && int(cur.until) && cur.until > now && cur.invocation_id !== invocationId) { mine = false; return undefined; }
    mine = true; return { invocation_id: invocationId, until: now + LEASE_MS };
  });
  return mine;
}

// the documents of ONE verified bundle in publication order: the factura first, then the NCs by doc_key
const pubOrder = (docs) => [...(docs.factura ? [docs.factura] : []), ...[...docs.ncs].sort((a, b) => (a.doc_key < b.doc_key ? -1 : 1))];

// PHASE A for ONE payee: ⇒ the number of queue entries created (one atomic update per page)
async function publishPayee(db, payee, liveFrom, quota, now) {
  const prog = await val(db, `${PUB}/${payee}`);
  let week = isObj(prog) && typeof prog.week === 'string' ? prog.week : DL.weekOf(liveFrom);
  let after = isObj(prog) && typeof prog.after === 'string' ? prog.after : null;
  const u = {}; let made = 0;
  for (;;) {
    const entry = await val(db, `${ROOT}/payees/${payee}/chain/${week}`);
    if (!isObj(entry)) break;   // not committed yet: the progress waits here
    const v = await BV.readVerified(db, payee, week, entry);
    if (!v.ok) throw Object.assign(new Error('fiscal: a committed bundle failed verification'), { code: v.code });
    const docs = BV.documentsOf(v.bundle);
    if (docs === 'bad') throw Object.assign(new Error('fiscal: unknown manifest version'), { code: 'manifest' });
    const list = docs ? pubOrder(docs).filter((d) => after === null || d.doc_key > after) : [];
    const take = list.slice(0, quota - made);
    for (const d of take) u[`${QUEUE}/${d.doc_key}`] = { payee, week, build_id: entry.build_id, doc_type: d.doc_type, enq_at: now, tried_at: 0 };
    made += take.length;
    if (take.length < list.length) { after = take[take.length - 1].doc_key; break; }   // the page ends inside this week
    week = DL.nextWeek(week); after = null;
    if (made >= quota) break;
  }
  u[`${PUB}/${payee}`] = { week, ...(after ? { after } : {}), at: now };
  await db.ref().update(u);   // the page's entries AND the progress: ONE atomic multi-path update (exactly once)
  return made;
}

async function publish(db, { clock, t0, pubPage }) {
  const live = await val(db, `${ROOT}/live_from`);
  const payees = Object.keys(isObj(live) ? live : {}).filter((p) => int(live[p]));
  const at = await Promise.all(payees.map(async (p) => { const g = await val(db, `${PUB}/${p}/at`); return [p, int(g) ? g : 0]; }));
  const order = at.sort((a, b) => (a[1] - b[1]) || (a[0] < b[0] ? -1 : 1)).map(([p]) => p);   // least-recently-published first
  const results = []; let made = 0;
  for (const payee of order) {
    if (made >= pubPage || clock() - t0 > PUB_BUDGET_MS) break;
    try { const n = await publishPayee(db, payee, live[payee], pubPage - made, clock()); made += n; results.push({ payee, published: n }); }
    catch (e) { results.push({ payee, published: 0, error: (e && e.code) || 'publish_failed' }); }   // that payee resumes next pass
  }
  return { made, results };
}

// PHASE B: steps 1–7 for ONE queued document ⇒ { doc } | { hold, step }. bundles: a per-pass cache of verified bundles by build_id.
async function verifyQueued(db, key, q, bundles) {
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
  // 7. an NC's ORIGINAL factura: chain-selected + verified, the frozen digest, and its binding matching
  if (doc.doc_type === 'nc') {
    const o = await bundleOf(q.payee, doc.original_week);
    if (o.hold) return { hold: 'original_unverified', step: 7 };
    const od = BV.documentsOf(o.bundle);
    const fac = isObj(od) ? od.factura : null;
    if (!isObj(fac) || fac.doc_key !== doc.original || fac.input_digest !== doc.original_input_digest || BV.docProblem(fac, q.payee, doc.original_week)) return { hold: 'original_unverified', step: 7 };
    const ob = await val(db, `${ISS.NODE}/bound/${doc.original}`);
    if (ob === null) return { hold: 'original_not_bound', step: 7 };   // waits: facturas run first
    if (!FV.matches(fac, ob)) return { hold: 'original_unverified', step: 7 };
  }
  return { doc };
}

async function issuePage(db, { clock, rendererV, page }) {
  // every tried_at is an integer ≥ 0 (0 = never tried), so startAt(0) keeps them all: the least-recently-tried first, bounded by the page
  const rows = (await db.ref(QUEUE).orderByChild('tried_at').startAt(0).limitToFirst(page).once('value')).val();
  // within the page: facturas before NCs (an NC needs its original bound), then by WEEK so numbers follow the weeks chronologically, then key
  const wk = (x) => (isObj(x) && typeof x.week === 'string' ? x.week : '');
  const entries = Object.entries(isObj(rows) ? rows : {}).sort(([ka, a], [kb, b]) => {
    const ta = isObj(a) && a.doc_type === 'factura' ? 0 : 1; const tb = isObj(b) && b.doc_type === 'factura' ? 0 : 1;
    return (ta - tb) || (wk(a) < wk(b) ? -1 : wk(a) > wk(b) ? 1 : 0) || (ka < kb ? -1 : 1);
  });
  const bundles = new Map(); const results = [];
  for (const [key, q] of entries) {
    let out = await verifyQueued(db, key, q, bundles);
    if (out.doc) {
      if (rendererV === null) out = { hold: 'renderer_not_ready', step: 'renderer' };   // until S8c: no issuer call, no number, no alert
      else {
        const d = out.doc;
        const r = await ISS.issue(db, { doc_key: d.doc_key, doc_type: d.doc_type, input_digest: d.input_digest, renderer_v: rendererV, ...(d.doc_type === 'nc' ? { original_doc_key: d.original } : {}) }, { clock });
        if (r.outcome === 'issued' || r.outcome === 'retransmit') { await db.ref(`${QUEUE}/${key}`).remove(); results.push({ key, outcome: r.outcome }); continue; }
        out = { hold: r.outcome === 'conflict' ? 'conflict' : r.reason || 'refused', step: 'issuer' };
      }
    }
    await db.ref(`${QUEUE}/${key}`).update({ tried_at: clock(), hold: out.hold, step: out.step });
    results.push({ key, outcome: 'held', hold: out.hold, step: out.step });
  }
  return results;
}

// THE job ⇒ { outcome, published, issued }. deps: { db, clock, rendererV?, pubPage?, page?, invocationId? }
async function runFiscalJob({ db, clock, rendererV = RENDERER_V, pubPage = PUB_PAGE, page = PAGE, invocationId = crypto.randomBytes(8).toString('hex') }) {
  const t0 = clock();
  if (!(await takeLease(db, invocationId, t0))) return { outcome: 'leased_elsewhere', published: [], issued: [] };
  const pub = await publish(db, { clock, t0, pubPage });
  const issued = clock() - t0 > BUDGET_MS ? [] : await issuePage(db, { clock, rendererV, page });
  return { outcome: 'done', published: pub.results, issued };
}

module.exports = { QUEUE, PUB, LEASE, LEASE_MS, PUB_PAGE, PAGE, takeLease, publishPayee, publish, verifyQueued, issuePage, runFiscalJob };
