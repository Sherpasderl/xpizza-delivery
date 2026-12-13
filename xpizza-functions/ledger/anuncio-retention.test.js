'use strict';
// PLAN-anuncio-ledger r5 §3.5 (build step 7) — the booking prune removes only KNOWN-TERMINAL, well-formed records. Bookings / cancellations by
// the REAL recorder, the ledger by the REAL producer, the prune by the REAL record transaction (a later booking). The ledger nodes are
// copied into the bookings double AS STORED (the two doubles differ; test/_anuncio-ledger-world.js copies the other way). Run:
// node ledger/anuncio-retention.test.js
//   RT-POSTED     a decided + posted booking (op existing) is pruned 26 weeks after its week
//   RT-HOLD       a booking with an open hold (no publication) survives the boundary; once its op EXISTS (the item still open) it is pruned
//                 and the next run closes the item from the committed records
//   RT-RACE       a backlog producer commits work + publication and dies before the op, at every point of the prune's reads ⇒ kept
//   RT-CLOSED     a closed publication (the owner's waive) ⇒ pruned, the item still open; the next run closes it
//   RT-UNDECIDED  an old backlog (never decided) survives; once decided + posted it is pruned
//   RT-STATELESS  a record missing `state` survives 26 weeks (#728's probe)
//   RT-CANCEL12   twelve cancellations (cleanup done), then a new booking after 26 weeks ⇒ allowed
const assert = require('assert');
const AM = require('../marketing/anuncio-model');
const A = require('../marketing/anuncio-core');
const PW = require('../test/_payouts-world');
const AP = require('./anuncio-publication');
const PR = require('./anuncio-producer');
const OPS = require('./ops');
const C = require('../tools/payout-anuncio-core');
const { idOf } = require('./projector');
const { bookedWorld, ledgerWorld, book, RID, setSwitch } = require('../test/_anuncio-ledger-world');
const { at, req, depsAt, OWNER } = require('../test/_anuncio-world');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const { H } = PW; const DAY = 24 * H;
const T0 = at('2026-12-02', 12); const W1 = 'W2026-12-07';
const { end: E1 } = AM.weekBounds(W1);
const ID = (c) => `b_${c.repeat(12)}`;
const RUN = E1 + 6 * H;
const LATER = E1 + AM.BOOKING_RETAIN_MS + 2 * DAY;   // past the 26-week boundary
const run = (db, t, inv) => PR.runAnuncioProducer({ db, now: () => t, invocationId: inv });
const clone = (v) => (v == null ? null : JSON.parse(JSON.stringify(v)));
const back = (w) => { for (const p of [AP.DECISIONS, AP.PUB, AP.WORK, AP.REFUNDS, PR.SRC, OPS.NODE]) w.adb.set(p, clone(w.db.getAt(p))); };
const stored = (w, id) => w.adb.get(`anuncio_bookings/${RID}/${id}`) ?? null;   // the double answers undefined for a missing path
// a later booking by the real recorder: its record transaction is where the prune rides
async function bookLater(w, c, t = LATER, i = 0) { return bookLaterOn(w.adb, c, t, i); }
async function bookLaterOn(adb, c, t = LATER, i = 0) { return book(adb, { week: AM.bookableWeeks(t)[i], booking_id: ID(c) }, t); }
// the bookings double with a hook BEFORE each read of a ledger node (the prune's evidence reads), for the interleaving cells
const racyDb = (adb, beforeLedgerRead) => new Proxy(adb, { get(t, prop) {
  if (prop !== 'ref') { const v = t[prop]; return typeof v === 'function' ? v.bind(t) : v; }
  return (p) => {
    const r = t.ref(p);
    if (!String(p).startsWith('ledger/')) return r;
    return { ...r, once: async (...a) => { await beforeLedgerRead(p); return r.once(...a); } };
  };
} });
const alertsOf = (db) => Object.keys(db.getAt('dispatcher_alerts') || {}).filter((k) => k.startsWith('anuncio_'));

(async () => {
  await cell('RT-PATHS: the retention reader\'s op node + family copies equal the writers\' (ops.js NODE, anuncio-decision CHARGE_FAMILY)', async () => {
    const K = require('./anuncio-paths'); const D = require('./anuncio-decision');
    assert.deepStrictEqual([K.OPS, K.CHARGE_FAMILY, require('./op-id').idOf], [OPS.NODE, D.CHARGE_FAMILY, idOf], '🔴 RT-PATHS: one source');
  });
  await cell('RT-POSTED: a decided + posted booking (its op existing) is pruned after 26 weeks', async () => {
    const w = await bookedWorld({ week: W1, id: ID('p'), bookAt: T0 });
    await run(w.db, RUN, 'inv-1'); back(w);
    assert.ok(stored(w, ID('p')), 'premise: stored');
    const r = await bookLater(w, 'n');
    assert.strictEqual(r.status, 200, `premise: the later booking ${JSON.stringify(r.body)}`);
    assert.strictEqual(stored(w, ID('p')), null, '🔴 RT-POSTED: pruned');   // kills_with: rt-never-prune
  });
  await cell('RT-HOLD: a booking with an open hold survives the boundary', async () => {
    const w = await bookedWorld({ week: W1, id: ID('p'), bookAt: T0, map: 'p_otro' });
    await run(w.db, RUN, 'inv-1'); back(w);
    assert.strictEqual(w.adb.get(`${AP.WORK}/${ID('p')}`).reason, 'attribution_pending', 'premise: the hold');
    assert.strictEqual((await bookLater(w, 'n')).status, 200);
    assert.ok(stored(w, ID('p')), 'a hold survives');
    // the op EXISTS but its item is still open (the producer died after the op, before the item delete): the op is immutable, so the
    // money is terminal; the next run closes the item from the committed records, never reading the booking
    const opPath = `${OPS.NODE}/${idOf('anuncio_charge', ID('p'))}`;
    let killV = true;
    const v = await bookedWorld({ week: W1, id: ID('p'), bookAt: T0, atTx: (p, db) => { if (killV && p === `${AP.WORK}/${ID('p')}` && db.getAt(opPath)) throw Object.assign(new Error('killed'), { code: 'killed' }); } });
    await run(v.db, RUN, 'inv-1'); back(v);
    assert.ok(v.adb.get(opPath) && v.adb.get(`${AP.WORK}/${ID('p')}`), 'premise: the op + an open item');
    assert.strictEqual((await bookLater(v, 'n')).status, 200);
    assert.strictEqual(stored(v, ID('p')), null, 'RT-OP: the op exists ⇒ pruned');
    v.db.setAt(`anuncio_bookings/${RID}/${ID('p')}`, null);   // the prune, carried
    killV = false;
    const r = await run(v.db, LATER + DAY, 'inv-2');
    const posted = r.weeks.filter((x) => x.result === 'posted').length + (r.work.posted || 0);
    assert.deepStrictEqual([posted, v.db.getAt(`${AP.WORK}/${ID('p')}`) ?? null, alertsOf(v.db)], [1, null, []], `🔴 RT-OP: the item closes from the committed records, no hold ${JSON.stringify(r)}`);   // kills_with: pr-replay-rereads
  });
  await cell('RT-UNDECIDED: an old backlog survives; once decided + posted it is pruned', async () => {
    const w = await bookedWorld({ week: W1, id: ID('p'), bookAt: T0 });
    w.db.setAt(PR.CURSOR, null);   // the go-live step never covered W1: no decision
    back(w);
    assert.strictEqual((await bookLater(w, 'n')).status, 200);
    assert.ok(stored(w, ID('p')), '🔴 RT-UNDECIDED: an undecided booking survives');   // kills_with: rt-no-pub-check
    w.db.setAt(PR.CURSOR, { week: W1 }); w.carry();   // the backlog recovered: the producer decides it later
    await run(w.db, LATER + DAY, 'inv-2'); back(w);
    const m = await bookLater(w, 'm', LATER + 2 * DAY, 1);   // another week (the first one is n's)
    assert.strictEqual(m.status, 200, `premise: the second later booking ${JSON.stringify(m.body)}`);
    assert.strictEqual(stored(w, ID('p')), null, 'decided + posted ⇒ pruned');
  });
  await cell('RT-RACE: a backlog producer commits work + publication, then dies before the op, at EVERY point of the prune\'s reads ⇒ never pruned', async () => {
    let raced = 0;
    for (let k = 0; k < 10; k++) {   // the request's pre-check AND the record transaction each read the evidence
      let killOp = false;
      const w = await bookedWorld({ week: W1, id: ID('p'), bookAt: T0, onTx: (p) => killOp && p.startsWith(`${OPS.NODE}/`) });
      back(w);
      let i = 0; let injected = false;
      const inject = async () => { injected = true; killOp = true; await run(w.db, LATER - DAY, 'inv-late').catch(() => null); killOp = false; back(w); };
      const racy = racyDb(w.adb, async () => { if (i++ === k) await inject(); });
      assert.strictEqual((await bookLaterOn(racy, 'n')).status, 200, `premise: the later booking (k=${k})`);
      if (!injected) continue;   // the prune made fewer reads than k
      assert.ok(w.adb.get(`${AP.PUB}/${ID('p')}`) && w.adb.get(`${AP.WORK}/${ID('p')}`) && !w.adb.get(`${OPS.NODE}/${idOf('anuncio_charge', ID('p'))}`), `premise: published, item open, no op (k=${k})`);
      assert.ok(stored(w, ID('p')), `🔴 RT-RACE: an unfinished booking is never pruned (k=${k})`);   // kills_with: rt-no-op-check
      raced += 1;
    }
    assert.ok(raced >= 2, `premise: the race ran at several points (${raced})`);
  });
  await cell('RT-CLOSED: the owner closed the publication (no money, ever) ⇒ pruned, even before the producer drops the item; the next run closes it cleanly', async () => {
    const w = await bookedWorld({ week: W1, id: ID('p'), bookAt: T0, map: 'p_otro' });
    await run(w.db, RUN, 'inv-1');
    await C.waive(w.db, ID('p'), { decision: 'tkt-001', reason: 'owner_waive', now: RUN + H });
    back(w);
    assert.deepStrictEqual([w.adb.get(`${AP.PUB}/${ID('p')}`).state, !!w.adb.get(`${AP.WORK}/${ID('p')}`)], ['closed', true], 'premise: closed, the item still open');
    assert.strictEqual((await bookLater(w, 'n')).status, 200);
    assert.strictEqual(stored(w, ID('p')), null, '🔴 RT-CLOSED: a closed publication is terminal');   // kills_with: rt-closed-kept
    w.db.setAt(`anuncio_bookings/${RID}/${ID('p')}`, null);   // the prune, carried
    const r = await run(w.db, LATER + DAY, 'inv-2');
    assert.deepStrictEqual([r.work, w.db.getAt(`${AP.WORK}/${ID('p')}`) ?? null], [{ closed: 1 }, null], `the item closes from the committed records ${JSON.stringify(r)}`);
  });
  await cell('RT-STATELESS: a record missing `state` survives 26 weeks', async () => {
    const w = await bookedWorld({ week: W1, id: ID('p'), bookAt: T0 });
    await run(w.db, RUN, 'inv-1'); back(w);
    w.adb.set(`anuncio_bookings/${RID}/${ID('p')}/state`, null);   // #728's probe: a malformed record
    assert.strictEqual((await bookLater(w, 'n')).status, 200);
    assert.ok(stored(w, ID('p')), '🔴 RT-STATELESS: a malformed record is never pruned');   // kills_with: rt-any-shape
  });
  await cell('RT-CANCEL12: twelve cancellations (cleanup done), then a new booking after 26 weeks ⇒ allowed', async () => {
    const w = await ledgerWorld();
    await setSwitch(w.adb, true, T0 - DAY);
    const cancel = (id, t) => A.anuncioCancelCore(depsAt(w.adb, t), req(`t-${OWNER}`, { rid: RID, booking_id: id }));
    let k = 0;
    for (const t of [T0, T0 + 7 * DAY]) {
      for (const week of AM.bookableWeeks(t).slice(0, 6)) {
        const id = `b_${'abcdefghijklmnopqrstuvwxyz'[k]}${'q'.repeat(11)}`; k += 1;
        const b = await book(w.adb, { week, booking_id: id }, t);
        assert.strictEqual(b.status, 200, `premise: booking ${k} ${JSON.stringify(b.body)}`);
        const c = await cancel(id, t + H);
        assert.strictEqual(c.status, 200, `premise: cancel ${k} ${JSON.stringify(c.body)}`);
      }
    }
    const t1 = T0 + 14 * DAY;
    const full = await book(w.adb, { week: AM.bookableWeeks(t1)[0], booking_id: ID('x') }, t1);
    assert.deepStrictEqual([k, full.status, full.body.error], [12, 409, 'too_many_bookings'], `premise: twelve records fill the branch ${JSON.stringify(full.body)}`);
    const last = AM.weekBounds(AM.bookableWeeks(T0 + 7 * DAY)[5]).end;
    const r = await bookLater(w, 'y', last + AM.BOOKING_RETAIN_MS + 2 * DAY);
    assert.strictEqual(r.status, 200, `🔴 RT-CANCEL12: allowed after 26 weeks ${JSON.stringify(r.body)}`);   // kills_with: rt-cancel-kept
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`anuncio-retention: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
