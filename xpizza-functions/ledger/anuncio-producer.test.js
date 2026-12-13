'use strict';
// PLAN-anuncio-ledger r5 §3.2 / §3.3 / §3.4 (build step 3) — the producer over the Anuncio LEDGER world (test/_anuncio-ledger-world.js:
// bookings, slots, claims and the switch log by their REAL writers, carried into the SHARED payouts world: the payee map by its REAL
// appender, live_from, week W committed by the REAL seal). Run: node ledger/anuncio-producer.test.js
//   PR-CHARGE      a paid booking, ON all week ⇒ decision charge + publication posted (weekStart payee, weekEnd) + item at stage post;
//                  the cursor moves one week
//   PR-UNRELATED   an unmapped rid while another payee is live ⇒ never published: attribution_pending, ONE alert across runs
//   PR-NEWMAP      a payee that goes live later (no live_from yet) ⇒ pending; live ⇒ published ONCE, never re-proposed (comp: zero_comp)
//   PR-FUTURE      a week not yet closed is untouched (no decision, no item, the cursor stays)
//   PR-POST-CRASH  a crash at either write boundary (publication → op, op → item delete) ⇒ the next run posts once / closes it
//   PR-RACE        the owner's waive commits between the producer's read and its decision transaction ⇒ the owner's decision stands
//   PR-CRASH       a crash before the cursor move ⇒ the next run replays: the first decision kept, ONE publication, the cursor moves
//   PR-CANCELLED a slot still naming a CANCELLED booking (cleanup died) ⇒ none, no work item ever (the booking may be pruned meanwhile)
//   PR-STALE       a stale worker (its lease taken over mid-run) never moves the cursor
//   PR-SOURCE      a malformed slot ⇒ a week-keyed source hold (first observation kept) + ONE alert; the cursor moves
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const AM = require('../marketing/anuncio-model');
const DL = require('../driver-ledger/ledger-core');
const PW = require('../test/_payouts-world');
const AP = require('./anuncio-publication');
const PR = require('./anuncio-producer');
const OPS = require('./ops');
const { idOf } = require('./projector');
const { rtdb } = require('../test/_rtdb-serialize');
const { ledgerWorld, bookedWorld, book, RID } = require('../test/_anuncio-ledger-world');
const { at } = require('../test/_anuncio-world');
const { COMP } = require('../test/_anuncio-free-world');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const { H, PAYEE } = PW;
const T0 = at('2026-12-02', 12); const W1 = 'W2026-12-07'; const W2 = DL.nextWeek(W1);
const { start: S1, end: E1 } = AM.weekBounds(W1);
const ID = (c) => `b_${c.repeat(12)}`;
const RUN = E1 + 6 * H;   // after W1 closed (and after the world's seal of W1)
const run = (db, t = RUN, inv = 'inv-1') => PR.runAnuncioProducer({ db, now: () => t, invocationId: inv });
const alerts = (db) => Object.keys(db.getAt('dispatcher_alerts') || {}).filter((k) => k.startsWith('anuncio_'));

const paid = (o = {}) => bookedWorld({ week: W1, id: ID('p'), bookAt: T0, ...o });   // the go-live step's cursor at W1

(async () => {
  await cell('PR-CHARGE: decision charge + publication posted + the charge op (from the committed records) + the item closed; the cursor moves one week', async () => {
    const { db } = await paid();
    const r = await run(db);
    assert.deepStrictEqual(r.weeks, [{ week: W1, result: 'posted' }], `🔴 PR-CHARGE: ${JSON.stringify(r)}`);
    const d = db.getAt(`${AP.DECISIONS}/${ID('p')}`);
    assert.ok(d, '🔴 PR-CHARGE: the decision is stored');   // kills_with: pr-decision-uncommitted
    assert.deepStrictEqual([d.kind, d.gross_cents, d.net_cents, d.isv_cents, d.rid, d.week], ['charge', 45000, 39130, 5870, RID, W1], `PR-CHARGE: decision ${JSON.stringify(d)}`);
    assert.deepStrictEqual(db.getAt(`${AP.PUB}/${ID('p')}`), { state: 'posted', payee_id: PAYEE, recognized_at: E1 }, '🔴 PR-CHARGE: the publication');
    const op = db.getAt(`${OPS.NODE}/${idOf('anuncio_charge', ID('p'))}`);
    const { recorded_at: _r, ...body } = op || {};
    assert.deepStrictEqual(body, { family: 'anuncio_charge', payee_id: PAYEE, rid: RID, recognized_at: E1, source_ref: ID('p'),
      detail: { kind: 'charge', week: W1, booking_id: ID('p'), gross_cents: 45000, net_cents: 39130, isv_cents: 5870 },
      lines: [{ account: 'restaurant_payable', dr: 45000 }, { account: 'anuncio_revenue', cr: 39130 }, { account: 'isv_payable', cr: 5870 }] }, `🔴 PR-POST: the charge op ${JSON.stringify(op)}`);   // kills_with: pr-no-post
    assert.deepStrictEqual(rtdb(op), op, 'the stored op is an SDK fixed point');
    assert.deepStrictEqual([db.getAt(`${AP.WORK}/${ID('p')}`) ?? null, db.getAt(PR.CURSOR).week], [null, W2], `🔴 PR-CHARGE: item closed / cursor`);   // kills_with: pr-cursor-stays
    const again = await run(db, RUN + H, 'inv-2');
    assert.deepStrictEqual([again.weeks, again.work], [[], {}], 'a rerun: W2 not closed; nothing open');
  });
  await cell('PR-UNRELATED: an unmapped rid while another payee is live ⇒ never published; ONE alert across runs', async () => {
    const { db } = await paid({ map: null });
    const r = await run(db);
    assert.deepStrictEqual(r.weeks, [{ week: W1, result: 'pending' }], `🔴 PR-UNRELATED: ${JSON.stringify(r)}`);   // kills_with: pr-publish-anyway
    await run(db, RUN + 24 * H, 'inv-2'); await run(db, RUN + 48 * H, 'inv-3');
    assert.strictEqual(db.getAt(`${AP.PUB}/${ID('p')}`) ?? null, null, 'PR-UNRELATED: never published to the live payee');
    assert.deepStrictEqual([db.getAt(`${AP.WORK}/${ID('p')}`).reason, alerts(db)], ['attribution_pending', [`anuncio_hold_${ID('p')}`]], '🔴 PR-UNRELATED: one hold, ONE alert');   // kills_with: pr-alert-each-run
  });
  await cell('PR-NEWMAP: a payee not yet live ⇒ pending; once live ⇒ published ONCE (a comp: zero_comp)', async () => {
    const w = await ledgerWorld({ map: 'p_otro' });
    const r0 = await book(w.adb, { week: W1, free: true, booking_id: ID('c') }, T0);
    assert.deepStrictEqual([r0.status, r0.body.booking.comp], [200, COMP()], `premise: the free booking ${JSON.stringify(r0.body)}`);
    w.carry(); w.db.setAt(PR.CURSOR, { week: W1 });
    const r1 = await run(w.db);
    assert.deepStrictEqual([r1.weeks, w.db.getAt(`${AP.DECISIONS}/${ID('c')}`).kind], [[{ week: W1, result: 'pending' }], 'zero_comp'], `🔴 PR-NEWMAP: no live_from ⇒ pending ${JSON.stringify(r1)}`);
    w.db.setAt(`${AP.ROOT}/live_from/p_otro`, DL.weekBounds(W1).start);   // p_otro goes live (as the world sets PAYEE's)
    const r2 = await run(w.db, RUN + 24 * H, 'inv-2');
    assert.deepStrictEqual([r2.work.posted, w.db.getAt(`${AP.PUB}/${ID('c')}`)], [1, { state: 'posted', payee_id: 'p_otro', recognized_at: E1 }], `🔴 PR-NEWMAP: live ⇒ posted ${JSON.stringify(r2)}`);
    await run(w.db, RUN + 48 * H, 'inv-3');
    assert.deepStrictEqual(w.db.getAt(`${AP.PUB}/${ID('c')}`), { state: 'posted', payee_id: 'p_otro', recognized_at: E1 }, 'published once');
  });
  await cell('PR-FUTURE: a week not yet closed is untouched', async () => {
    const { db } = await paid();
    const r = await run(db, E1 - H);
    assert.deepStrictEqual([r.weeks, db.getAt(`${AP.DECISIONS}/${ID('p')}`) ?? null, db.getAt(`${AP.WORK}/${ID('p')}`) ?? null, db.getAt(PR.CURSOR).week], [[], null, null, W1], `🔴 PR-FUTURE: ${JSON.stringify(r)}`);   // kills_with: pr-open-week
  });
  await cell("PR-RACE: the owner's waive lands between the producer's read and its decision write ⇒ the owner's decision stands", async () => {
    const D = require('./anuncio-decision');
    let planted = false;
    const w = await paid({ atTx: async (p, db) => {
      if (planted || p !== `${AP.DECISIONS}/${ID('p')}`) return;
      planted = true;   // the owner's REAL waive writer, committed first
      const d = D.decideWaivedOwner({ id: ID('p'), booking: { rid: RID, week: W1 }, ownerDecisionId: 'tkt-race', now: RUN - H });
      await db.ref(`${AP.DECISIONS}/${ID('p')}`).transaction((cur) => (cur === null ? d : undefined));
    } });
    await run(w.db);
    const d = w.db.getAt(`${AP.DECISIONS}/${ID('p')}`);
    assert.ok(planted, 'premise: the race ran');
    assert.deepStrictEqual([d.kind, d.owner_decision_id], ['waived_owner', 'tkt-race'], `🔴 PR-RACE: the first decision stands ${JSON.stringify(d)}`);
  });
  await cell('PR-CRASH: a crash before the cursor move ⇒ the replay keeps the first decision, ONE publication; the cursor moves', async () => {
    let kill = true;
    const w = await paid({ onTx: (p) => kill && p === PR.CURSOR });
    await assert.rejects(run(w.db), /killed/, 'premise: the cursor write dies');
    const d1 = w.db.getAt(`${AP.DECISIONS}/${ID('p')}`);
    kill = false;
    const r = await run(w.db, RUN + H, 'inv-2');
    assert.deepStrictEqual([r.weeks, w.db.getAt(`${AP.DECISIONS}/${ID('p')}`), w.db.getAt(PR.CURSOR).week], [[{ week: W1, result: 'posted' }], d1, W2], `PR-CRASH: ${JSON.stringify(r)}`);
  });
  await cell('PR-POST-CRASH: a crash after the publication, before the op ⇒ the next run posts it ONCE; after the op, before the item delete ⇒ the next run sees the op and closes it', async () => {
    let killOp = false;   // armed after the world's own setup (its seal writes ops)
    const w = await paid({ onTx: (p) => killOp && p.startsWith(`${OPS.NODE}/`) });
    killOp = true;
    const r1 = await run(w.db).catch((e) => ({ threw: e.code }));
    assert.ok(w.db.getAt(`${AP.PUB}/${ID('p')}`) && w.db.getAt(`${AP.WORK}/${ID('p')}`), `premise: published, item open ${JSON.stringify(r1)}`);
    killOp = false;
    const r2 = await run(w.db, RUN + H, 'inv-2');
    const opId = idOf('anuncio_charge', ID('p'));
    const postedIn = (x) => x.weeks.filter((y) => y.result === 'posted').length + (x.work.posted || 0);
    assert.deepStrictEqual([postedIn(r2), !!w.db.getAt(`${OPS.NODE}/${opId}`), w.db.getAt(`${AP.WORK}/${ID('p')}`) ?? null], [1, true, null], `PR-POST-CRASH: posted once on the next run ${JSON.stringify(r2)}`);
    let killDrop = false; let v = null;
    v = await paid({ onTx: (p) => killDrop && p === `${AP.WORK}/${ID('p')}` && !!v.db.getAt(`${OPS.NODE}/${opId}`) });
    killDrop = true;
    await run(v.db).catch(() => null);
    assert.ok(v.db.getAt(`${OPS.NODE}/${opId}`) && v.db.getAt(`${AP.WORK}/${ID('p')}`), 'premise: the op exists, the item is still open');
    killDrop = false;
    const r3 = await run(v.db, RUN + H, 'inv-2');
    assert.deepStrictEqual([postedIn(r3), v.db.getAt(`${AP.WORK}/${ID('p')}`) ?? null], [1, null], `🔴 PR-POST-CRASH: closed on the next run ${JSON.stringify(r3)}`);   // kills_with: pr-exists-not-closed
  });
  await cell('PR-CANCELLED: a closed week whose slot still names a CANCELLED booking (the cancel\'s cleanup died) ⇒ none, and NO work item is ever written', async () => {
    const A = require('../marketing/anuncio-core');
    const { req, depsAt, OWNER } = require('../test/_anuncio-world');
    const workTx = [];
    const w = await paid({ atTx: async (p) => { if (p === `${AP.WORK}/${ID('p')}`) workTx.push(p); } });
    const slotPath = `anuncio_slots/${W1}`;
    const dying = new Proxy(w.adb, { get(t, prop) {   // the cancel's slot cleanup dies after its record transaction
      if (prop !== 'ref') { const v = t[prop]; return typeof v === 'function' ? v.bind(t) : v; }
      return (p) => { const r = t.ref(p); return p === slotPath ? { ...r, transaction: async () => { throw Object.assign(new Error('killed'), { code: 'killed' }); } } : r; };
    } });
    await A.anuncioCancelCore(depsAt(dying, T0 + H), req(`t-${OWNER}`, { rid: RID, booking_id: ID('p') })).catch(() => null);
    assert.deepStrictEqual([w.adb.get(`anuncio_bookings/${RID}/${ID('p')}`).state, (w.adb.get(slotPath) || {}).booking_id], ['cancelled', ID('p')], 'premise: cancelled, the slot still names it');
    w.carry();
    const r = await run(w.db);
    assert.deepStrictEqual([r.weeks, workTx.length, alerts(w.db)], [[{ week: W1, result: 'none' }], 0, []], `🔴 PR-CANCELLED: no item for a cancelled booking ${JSON.stringify(r)}`);   // kills_with: pr-cancelled-item
  });
  await cell('PR-STALE: a worker whose lease is taken over mid-run never moves the cursor', async () => {
    let fired = false; let B = null;
    const w = await paid({ atTx: async (p, db) => { if (p === PR.CURSOR && !fired) { fired = true; B = await run(db, RUN + PR.LEASE_MS + 1, 'inv-B'); } } });
    const A = await run(w.db, RUN, 'inv-A');
    assert.deepStrictEqual([B.weeks, A.stopped, w.db.getAt(PR.CURSOR).week], [[{ week: W1, result: 'posted' }], 'stale', W2], `🔴 PR-STALE: ${JSON.stringify({ A, B })}`);   // kills_with: pr-cursor-unfenced
  });
  await cell('PR-SOURCE: a malformed slot ⇒ a week-keyed source hold + ONE alert; the cursor moves', async () => {
    const { db } = await paid();
    db.setAt(`anuncio_slots/${W1}`, { rid: RID });   // a slot with no booking id (the anomaly §3.4 names)
    const r = await run(db);
    assert.deepStrictEqual([r.weeks, db.getAt(PR.CURSOR).week], [[{ week: W1, result: 'source_hold' }], W2], `🔴 PR-SOURCE: ${JSON.stringify(r)}`);   // kills_with: pr-no-source-hold
    const h = db.getAt(`${PR.SRC}/${W1}`);
    assert.deepStrictEqual([h.reason, h.observed, alerts(db)], ['slot_malformed', JSON.stringify({ rid: RID }), [`anuncio_source_hold_${W1}`]], `the evidence ${JSON.stringify(h)}`);
  });
  await cell('PR-SCHED-PIN: payoutAnuncioPost from source — 05:00 HN daily, one instance, concurrency 1, no retry, the lease outlives the timeout; index.js exports it', async () => {
    const src = fs.readFileSync(path.join(__dirname, 'anuncio-function.js'), 'utf8');
    const m = src.match(/exports\.payoutAnuncioPost = onSchedule\(\s*(\{[^}]*\})/);
    assert.ok(m, '🔴 PR-SCHED-PIN: the options are not found');
    const o = Function(`return (${m[1]});`)();
    assert.deepStrictEqual([o.schedule, o.timeZone, o.maxInstances, o.concurrency, o.retryCount], ['0 5 * * *', 'America/Tegucigalpa', 1, 1, 0], `🔴 PR-SCHED-PIN: the options ${m[1]}`);   // kills_with: pr-sched-retry
    assert.ok(o.timeoutSeconds * 1000 < PR.LEASE_MS, `🔴 PR-SCHED-PIN: the lease (${PR.LEASE_MS} ms) outlives the timeout (${o.timeoutSeconds} s)`);   // kills_with: pr-sched-timeout
    assert.strictEqual(/exports\.payoutAnuncioPost = require\('\.\/ledger\/anuncio-function'\)\.payoutAnuncioPost;/.test(fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8')), true, '🔴 PR-SCHED-PIN: index.js exports it');
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`anuncio-producer: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
