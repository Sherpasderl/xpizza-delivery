'use strict';
// PLAN-anuncio-ledger r5 §2, §4, §5 (build step 2) — the PURE decision / op functions over bookings the REAL recorder wrote
// (anuncioBookCore: paid in the Anuncio world, free in the shared free-week world), the switch log the REAL config writer wrote, and the
// claim the REAL free path wrote. Run: node ledger/anuncio-decision.test.js
//   AD-SPLIT     net = halfUp(gross × 100 / 115), isv = gross − net; 45,000 = 39,130 + 5,870; bounds 100 / 10,000,000
//   AD-CHARGE    a reserved paid booking, the log ON for all of W ⇒ charge (full price, the split)
//   AD-OFF       an off moment in W ⇒ waived_switch_off (zero)
//   AD-UNPROV    no log / the bootstrap week ⇒ hold switch_unprovable
//   AD-COMP      the recorder's free booking + its quarter's claim ⇒ zero_comp { merit_free_week, quarter }, whatever the switch
//   AD-COMP-BAD  price 0 without a claim naming it / a comp on a priced booking / another quarter ⇒ hold comp_invalid (never charge)
//   AD-NONE      cancelled ⇒ no decision; a malformed record ⇒ hold source_missing; an open week ⇒ throws (never decided)
//   AD-OP        the op from the committed records: charge lines balanced; zero kinds zero_balance; closed / unposted ⇒ no op
//   AD-REFUND    the refund op mirrors the charge; only a POSTED charge; a pure function (same inputs ⇒ same op)
const assert = require('assert');
const D = require('./anuncio-decision');
const AM = require('../marketing/anuncio-model');
const A = require('../marketing/anuncio-core');
const CFG = require('../marketing/config');
const { at, verifyIdToken, req } = require('../test/_anuncio-world');
const { OWNER } = require('../test/_anuncio-world');
const { RID, freeWorld } = require('../test/_anuncio-free-world');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const T0 = at('2026-12-02', 12); const W1 = 'W2026-12-07'; const W2 = 'W2026-12-14';
const TOK = `t-${OWNER}`; const ID = (c) => `b_${c.repeat(12)}`;
const book = (db, body, t = T0) => A.anuncioBookCore({ db, verifyIdToken, now: () => t }, req(TOK, { rid: RID, ...body }));
const cancel = (db, booking_id, t = T0) => A.anuncioCancelCore({ db, verifyIdToken, now: () => t }, req(TOK, { rid: RID, booking_id }));
const recOf = (db, id) => db.get(`anuncio_bookings/${RID}/${id}`);
const { start: S1, end: E1 } = AM.weekBounds(W1);
const AFTER = E1 + 3600e3;   // W1 closed
// the switch log as the REAL writer commits it: the stored `at` is the server's — the fake's ref stamps the given time for the sentinel
const resolveSv = (v, t) => (v && typeof v === 'object' ? (v['.sv'] === 'timestamp' && Object.keys(v).length === 1 ? t : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveSv(x, t)]))) : v);
async function setSwitch(db, on, serverT) {
  const cur = db.get(CFG.PATH); const expected = cur ? cur.policy_version : 0;
  const cfg = { offers_enabled: cur ? cur.offers_enabled === true : false, anuncio_enabled: on, collections_enabled: cur ? cur.collections_enabled === true : false, anuncio_price_cents: cur ? cur.anuncio_price_cents : 45000, thresholds: { rating_min: 4.5, min_ratings: 10 } };
  const wrap = { ref: (p) => { const r = db.ref(p); return { ...r, transaction: (fn) => r.transaction((c) => resolveSv(fn(c), serverT)) }; } };
  const w = await CFG.writeMarketingConfig(wrap, { expected, config: cfg, actor: 'cli:owner', now: serverT });
  assert.strictEqual(w.ok, true, `premise: the switch write ${JSON.stringify(w)}`);
}
const logOf = (db) => db.get(`${CFG.PATH}/switch_log`);
const decide = (db, id, now = AFTER) => { const b = recOf(db, id); return D.decideAuto({ id, booking: b, claim: db.get(`anuncio_free_claims/${RID}/${AM.quarterOf(b.week)}`) ?? null, log: logOf(db), now }); };
const POSTED = { state: 'posted', payee_id: 'py_tb', recognized_at: E1 };

(async () => {
  await cell('AD-SPLIT: the ISV split and its bounds', async () => {
    assert.deepStrictEqual(D.split(45000), { gross_cents: 45000, net_cents: 39130, isv_cents: 5870 }, 'AD-SPLIT: 45,000');
    assert.deepStrictEqual(D.split(115), { gross_cents: 115, net_cents: 100, isv_cents: 15 });
    assert.deepStrictEqual(D.split(100), { gross_cents: 100, net_cents: 87, isv_cents: 13 }, '🔴 AD-SPLIT: half-up (86.96 ⇒ 87)');   // kills_with: ad-split-floor
    for (const g of [99, 10_000_001, 0, 450.5, null]) assert.strictEqual(D.split(g), null, `bounds: ${g}`);
    for (let g = 100; g < 5000; g += 7) { const s = D.split(g); assert.strictEqual(s.net_cents + s.isv_cents, g); }
  });
  // the paid world: the Anuncio ON since before W1 (the real writer), a paid booking by the real recorder
  async function paidWorld() {
    const db = await freeWorld();
    await setSwitch(db, true, S1 - 86400e3);
    const r = await book(db, { week: W1, booking_id: ID('p') }); assert.strictEqual(r.status, 200, `premise: paid booking ${JSON.stringify(r.body)}`);
    return db;
  }
  await cell('AD-CHARGE: ON for all of W ⇒ charge at the full booking price', async () => {
    const db = await paidWorld(); const r = decide(db, ID('p'));
    assert.deepStrictEqual(r, { decision: { v: 1, booking_id: ID('p'), rid: RID, week: W1, basis: 'auto', decided_at: AFTER, kind: 'charge', gross_cents: 45000, net_cents: 39130, isv_cents: 5870 } }, `🔴 AD-CHARGE: ${JSON.stringify(r)}`);
    assert.ok(D.decisionOk(r.decision), 'the decision is well-formed');
  });
  await cell('AD-OFF: an off moment inside W ⇒ waived_switch_off; on again exactly at the end ⇒ still off', async () => {
    const db = await paidWorld(); await setSwitch(db, false, S1 + 3600e3); await setSwitch(db, true, S1 + 7200e3);
    const r = decide(db, ID('p'));
    assert.strictEqual(r.decision && r.decision.kind, 'waived_switch_off', `🔴 AD-OFF: ${JSON.stringify(r)}`);   // kills_with: ad-off-charges
    assert.deepStrictEqual([r.decision.gross_cents, r.decision.net_cents, r.decision.isv_cents], [0, 0, 0]);
  });
  await cell('AD-UNPROV: switched on INSIDE W (the bootstrap week) ⇒ hold switch_unprovable; a broken log too', async () => {
    const db = await freeWorld(); await setSwitch(db, true, S1 + 60e3);
    assert.strictEqual((await book(db, { week: W1, booking_id: ID('u') })).status, 200);
    assert.deepStrictEqual(decide(db, ID('u')), { hold: 'switch_unprovable' }, '🔴 AD-UNPROV: bootstrap week');   // kills_with: ad-unprov-charges
    db.set(`${CFG.PATH}/switch_log/head`, 5);
    assert.deepStrictEqual(decide(db, ID('u')), { hold: 'switch_unprovable' }, 'a gap ⇒ hold');
  });
  await cell('AD-COMP: the recorder\'s free booking + its claim ⇒ zero_comp, whatever the switch', async () => {
    const db = await freeWorld(); await setSwitch(db, true, S1 - 86400e3);
    assert.strictEqual((await book(db, { week: W1, free: true, booking_id: ID('f') })).status, 200);
    await setSwitch(db, false, S1 + 60e3);   // even an off week: a comp is zero_comp, never a waiver kind
    const r = decide(db, ID('f'));
    assert.deepStrictEqual(r.decision && [r.decision.kind, r.decision.gross_cents, r.decision.comp], ['zero_comp', 0, { kind: 'merit_free_week', quarter: '2026-Q4' }], `🔴 AD-COMP: ${JSON.stringify(r)}`);
    assert.ok(D.decisionOk(r.decision));
  });
  await cell('AD-COMP-BAD: an unbacked comp is a hold, never a charge and never a silent zero', async () => {
    const db = await freeWorld(); await setSwitch(db, true, S1 - 86400e3);
    assert.strictEqual((await book(db, { week: W1, free: true, booking_id: ID('g') })).status, 200);
    const b = recOf(db, ID('g')); const claim = db.get(`anuncio_free_claims/${RID}/2026-Q4`); const log = logOf(db);
    const h = (booking, c) => D.decideAuto({ id: ID('g'), booking, claim: c, log, now: AFTER });
    assert.deepStrictEqual(h(b, null), { hold: 'comp_invalid' }, '🔴 AD-COMP-BAD: no claim');   // kills_with: ad-comp-no-claim
    assert.deepStrictEqual(h(b, { ...claim, booking_id: ID('h') }), { hold: 'comp_invalid' }, 'a claim naming another booking');
    assert.deepStrictEqual(h({ ...b, price_cents: 45000 }, claim), { hold: 'comp_invalid' }, 'a comp on a priced booking');
    assert.deepStrictEqual(h({ ...b, comp: { ...b.comp, quarter: '2027-Q1' } }, claim), { hold: 'comp_invalid' }, 'another quarter');
    const { comp: _c, ...noComp } = b; assert.deepStrictEqual(h(noComp, claim), { hold: 'comp_invalid' }, 'price 0 with no comp');
  });
  await cell('AD-NONE: cancelled ⇒ no decision; malformed ⇒ source_missing; an open week ⇒ throws', async () => {
    const db = await paidWorld();
    assert.strictEqual((await book(db, { week: W2, booking_id: ID('c') })).status, 200); assert.strictEqual((await cancel(db, ID('c'))).status, 200);
    assert.deepStrictEqual(decide(db, ID('c'), AM.weekBounds(W2).end), { none: true }, '🔴 AD-NONE: cancelled');
    const { state: _s, ...stateless } = recOf(db, ID('p'));
    assert.deepStrictEqual(D.decideAuto({ id: ID('p'), booking: stateless, claim: null, log: logOf(db), now: AFTER }), { hold: 'source_missing' }, 'a stateless record ⇒ hold');
    assert.throws(() => decide(db, ID('p'), E1 - 1), (e) => e.code === 'week_open', '🔴 AD-NONE: an open week is never decided');   // kills_with: ad-open-week
  });
  await cell('AD-OP: ops from the committed records only', async () => {
    const db = await paidWorld(); const d = decide(db, ID('p')).decision; const op = D.opFromDecision(d, POSTED);
    assert.deepStrictEqual(op, { family: 'anuncio_charge', key: ID('p'), body: { payee_id: 'py_tb', rid: RID, recognized_at: E1, source_ref: ID('p'),
      detail: { kind: 'charge', week: W1, booking_id: ID('p'), gross_cents: 45000, net_cents: 39130, isv_cents: 5870 },
      lines: [{ account: 'restaurant_payable', dr: 45000 }, { account: 'anuncio_revenue', cr: 39130 }, { account: 'isv_payable', cr: 5870 }] } }, `🔴 AD-OP: ${JSON.stringify(op)}`);
    assert.strictEqual(D.opFromDecision(d, { state: 'closed', owner_decision_id: 'od1', reason: 'x', at: 1 }), null, 'AD-OP: closed ⇒ no op (a closed winner carries no payee)');
    assert.strictEqual(D.opFromDecision(d, null), null, 'unpublished ⇒ no op');
    assert.strictEqual(D.opFromDecision({ ...d, net_cents: 39131 }, POSTED), null, '🔴 AD-OP: a tampered split ⇒ no op');   // kills_with: ad-op-unchecked
    const z = D.decideWaivedOwner({ id: ID('p'), booking: recOf(db, ID('p')), ownerDecisionId: 'od1', now: AFTER });
    const zo = D.opFromDecision(z, POSTED);
    assert.deepStrictEqual([zo.body.zero_balance, 'lines' in zo.body, zo.body.detail.kind], [true, false, 'waived_owner']);
  });
  await cell('AD-REFUND: the mirror of a POSTED charge; pure', async () => {
    const db = await paidWorld(); const d = decide(db, ID('p')).decision; const r = { booking_id: ID('p'), owner_decision_id: 'od9', reason: 'service_issue', approved_at: E1 + 5 };
    const a = D.refundOpOf(d, POSTED, r, 'op_charge'); const b = D.refundOpOf(d, POSTED, { ...r }, 'op_charge');
    assert.deepStrictEqual(a.body.lines, [{ account: 'anuncio_revenue', dr: 39130 }, { account: 'isv_payable', dr: 5870 }, { account: 'restaurant_payable', cr: 45000 }], '🔴 AD-REFUND: mirror');
    assert.deepStrictEqual([a, a.body.links, a.body.recognized_at], [b, { original: 'op_charge' }, E1 + 5], 'pure: same inputs ⇒ same op');
    const z = D.decideWaivedOwner({ id: ID('p'), booking: recOf(db, ID('p')), ownerDecisionId: 'od1', now: AFTER });
    assert.strictEqual(D.refundOpOf(z, POSTED, r, 'op_charge'), null, '🔴 AD-REFUND: only a charge');   // kills_with: ad-refund-zero
    assert.strictEqual(D.refundOpOf(d, { state: 'closed', owner_decision_id: 'o', reason: 'x', at: 1 }, r, 'op_charge'), null, 'only posted');
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`anuncio-decision: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
