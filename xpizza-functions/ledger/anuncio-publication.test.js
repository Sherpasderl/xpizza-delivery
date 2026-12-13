'use strict';
// PLAN-anuncio-ledger r5 §3.1 / §3.3 (build step 2b) — the publication winner + the earliest-unsealed rule + the work index, over the
// SHARED payouts world (test/_payouts-world.js: the payee map by its REAL appender, live_from, week W committed by the REAL seal; the
// next week sealed by the same seal). Decisions by their real (pure) builder. Run: node ledger/anuncio-publication.test.js
//   AP-POSTED       a mapped, live rid of an unsealed week ⇒ posted { payee, recognized_at = weekEnd }
//   AP-UNMAPPED     an unmapped rid ⇒ attribution_pending; a rid mapped to a payee with no live_from ⇒ pending (never another payee)
//   AP-EARLIEST     a rid newly mapped INSIDE the earliest unsealed week ⇒ pending for a later week (the older unsealed statement does
//                   not list it); once that week is sealed by the real seal ⇒ posted — never into an older statement
//   AP-START-PAYEE  a mid-week retirement ⇒ the weekStart payee; a week before live_from ⇒ pending
//   AP-WINNER       create-once: the producer / waiver race ⇒ exactly ONE winner, the loser reads it; a later candidate never replaces it
//   AP-WORK         the work index: since kept, a hold set then cleared, dropped
const assert = require('assert');
const PW = require('../test/_payouts-world');
const MAPCORE = require('../tools/payout-payee-core');
const DL = require('../driver-ledger/ledger-core');
const D = require('./anuncio-decision');
const AP = require('./anuncio-publication');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const { PAYEE, W, END, H, DAY } = PW;
const W2 = DL.nextWeek(W); const W3 = DL.nextWeek(W2);
const dec = (id, rid, week) => D.decideWaivedOwner({ id, booking: { rid, week }, ownerDecisionId: 'od_1', now: DL.weekBounds(week).end + H });
const ID = (c) => `b_${c.repeat(12)}`;

(async () => {
  await cell('AP-POSTED: a mapped, live rid of an unsealed week ⇒ posted at weekEnd', async () => {
    const { c, db } = await PW.world();
    const r = await AP.proposalFor(db, dec(ID('a'), 'x_pizza', W2), DL.weekBounds(W2).end + H);
    assert.deepStrictEqual(r, { candidate: { state: 'posted', payee_id: PAYEE, recognized_at: DL.weekBounds(W2).end } }, `🔴 AP-POSTED: ${JSON.stringify(r)}`);   // kills_with: ap-recognized-start
    void c;
  });
  await cell('AP-UNMAPPED: an unmapped rid ⇒ pending; a payee with no live_from ⇒ pending', async () => {
    const { c, db } = await PW.world({ pre: async (d, cc) => { await MAPCORE.appendMap(d, { rid: 'x_sur', payee: 'p_otro', from: cc.t + 2 * H }, PW.OWNER, () => cc.t); } });
    const now = DL.weekBounds(W2).end + H;
    assert.deepStrictEqual(await AP.proposalFor(db, dec(ID('b'), 'zz_none', W2), now), { pending: 'attribution_pending' }, 'AP-UNMAPPED: an unmapped rid');
    assert.deepStrictEqual(await AP.proposalFor(db, dec(ID('c'), 'x_sur', W2), now), { pending: 'attribution_pending' }, 'AP-UNMAPPED: no live_from ⇒ pending');
    void c;
  });
  await cell('AP-EARLIEST: newly mapped inside the earliest unsealed week ⇒ pending until that week is sealed, then posted', async () => {
    const { c, db } = await PW.world();
    const F = DL.weekBounds(W2).start + 2 * DAY;   // inside W2 (W is sealed; W2 is the earliest unsealed)
    c.t = F - 2 * H; await MAPCORE.appendMap(db, { rid: 'x_nuevo', payee: PAYEE, from: F }, PW.OWNER, () => c.t);
    const d3 = dec(ID('d'), 'x_nuevo', W3);
    assert.deepStrictEqual(await AP.proposalFor(db, d3, DL.weekBounds(W3).end + H), { pending: 'attribution_pending' }, '🔴 AP-EARLIEST: W2\'s unsealed statement does not list the rid');   // kills_with: ap-no-earliest
    await PW.nightly(db, c, DL.weekBounds(W2).end);
    const s = await PW.seal(db, c, W2, DL.weekBounds(W2).end + 5 * H);
    assert.strictEqual(s.outcome, 'committed', `premise: W2 sealed by the real seal ${JSON.stringify(s)}`);
    assert.deepStrictEqual(await AP.proposalFor(db, d3, DL.weekBounds(W3).end + H), { candidate: { state: 'posted', payee_id: PAYEE, recognized_at: DL.weekBounds(W3).end } }, 'once W2 is sealed ⇒ posted');
  });
  await cell('AP-WINNER: the producer / waiver race ⇒ exactly one winner; create-once', async () => {
    const { db } = await PW.world();
    const posted = { state: 'posted', payee_id: PAYEE, recognized_at: END }; const closed = { state: 'closed', owner_decision_id: 'od_9', reason: 'owner_waive', at: END + H };
    const [a, b] = await Promise.all([AP.propose(db, ID('e'), posted), AP.propose(db, ID('e'), closed)]);
    assert.deepStrictEqual([a.winner, b.winner, [a.mine, b.mine].filter(Boolean).length], [a.winner, a.winner, 1], `🔴 AP-WINNER: ${JSON.stringify([a, b])}`);   // kills_with: ap-overwrite
    const later = await AP.propose(db, ID('e'), { ...posted, recognized_at: END + 1 });
    assert.deepStrictEqual([later.winner, later.mine], [a.winner, false], '🔴 AP-WINNER: a later candidate never replaces the winner');
  });
  await cell('AP-WORK: since kept; a hold set then cleared; a stale incarnation never rewrites or deletes; dropped', async () => {
    const { db } = await PW.world();
    const at = () => db.getAt(`${AP.WORK}/${ID('f')}`);
    await AP.putWork(db, ID('f'), { stage: 'decide', week: W2, rid: 'x_pizza', now: 100, inc: 1 }); const w1 = at();
    await AP.putWork(db, ID('f'), { stage: 'publish', reason: 'attribution_pending', week: W2, rid: 'x_pizza', now: 200, inc: 2 }); const w2 = at();
    await AP.putWork(db, ID('f'), { stage: 'post', week: W2, rid: 'x_pizza', now: 300, inc: 3 }); const w3 = at();
    assert.deepStrictEqual([w1.since, w2.since, w2.reason, w3.since, 'reason' in w3, w3.stage, w3.inc], [100, 100, 'attribution_pending', 100, false, 'post', 3], `🔴 AP-WORK: ${JSON.stringify([w1, w2, w3])}`);
    assert.deepStrictEqual([await AP.putWork(db, ID('f'), { stage: 'decide', week: W2, rid: 'x_pizza', now: 400, inc: 2 }), await AP.dropWork(db, ID('f'), 2, 'charge'), (at() || {}).stage], ['stale', 'stale', 'post'], '🔴 AP-WORK-FENCE: a stale incarnation never rewrites or deletes');   // kills_with: ap-drop-unfenced
    assert.strictEqual(await AP.dropWork(db, ID('f'), 3, 'charge'), 'deleted');
    assert.strictEqual(db.getAt(`${AP.WORK}/${ID('f')}`) ?? null, null, 'dropped');
    await assert.rejects(AP.putWork(db, ID('f'), { stage: 'x', week: W2, rid: 'x_pizza', now: 1, inc: 1 }), (e) => e.code === 'bad_work');
  });
  await cell('AP-START-PAYEE: a rid RETIRED inside W is still posted to its payee at weekStart; a week ending before live_from stays pending', async () => {
    const { c, db } = await PW.world({ pre: async (d, cc) => { await MAPCORE.appendMap(d, { rid: 'x_mov', payee: PAYEE, from: cc.t + 2 * H }, PW.OWNER, () => cc.t); } });
    const F = DL.weekBounds(W2).start + 3 * DAY; c.t = F - 2 * H;
    await MAPCORE.appendMap(db, { rid: 'x_mov', payee: null, from: F }, PW.OWNER, () => c.t);   // retired mid-week (a branch never changes payee: one company for life)
    const r = await AP.proposalFor(db, dec(ID('g'), 'x_mov', W2), DL.weekBounds(W2).end + H);
    assert.deepStrictEqual(r, { candidate: { state: 'posted', payee_id: PAYEE, recognized_at: DL.weekBounds(W2).end } }, `🔴 AP-START-PAYEE: ${JSON.stringify(r)}`);   // kills_with: ap-payee-at-end
    const pre = DL.prevWeek(W);   // live_from = W's start: the week before it was never live
    assert.deepStrictEqual(await AP.proposalFor(db, dec(ID('h'), 'x_pizza', pre), DL.weekBounds(W2).end + H), { pending: 'attribution_pending' }, '🔴 AP-START-PAYEE: before live_from ⇒ pending');   // kills_with: ap-no-live-gate
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`anuncio-publication: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
