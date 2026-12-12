'use strict';
// PLAN-anuncio-ledger r5 §3.5 (build step 7) — the booking prune removes only KNOWN-TERMINAL, well-formed records. Bookings / cancellations by
// the REAL recorder, the ledger by the REAL producer, the prune by the REAL record transaction (a later booking). The ledger nodes are
// copied into the bookings double AS STORED (the two doubles differ; test/_anuncio-ledger-world.js copies the other way). Run:
// node ledger/anuncio-retention.test.js
//   RT-POSTED     a decided + posted booking (op existing) is pruned 26 weeks after its week
//   RT-HOLD       a booking with an open hold survives the boundary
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
async function bookLater(w, c, t = LATER, i = 0) {
  const week = AM.bookableWeeks(t)[i];
  const r = await book(w.adb, { week, booking_id: ID(c) }, t);
  return r;
}

(async () => {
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
    // the op EXISTS but its item is still open (the producer died after the op, before the item delete): not yet terminal
    const opPath = `${OPS.NODE}/${require('./projector').idOf('anuncio_charge', ID('p'))}`;
    const v = await bookedWorld({ week: W1, id: ID('p'), bookAt: T0, atTx: (p, db) => { if (p === `${AP.WORK}/${ID('p')}` && db.getAt(opPath)) throw Object.assign(new Error('killed'), { code: 'killed' }); } });
    await run(v.db, RUN, 'inv-1'); back(v);
    assert.ok(v.adb.get(opPath) && v.adb.get(`${AP.WORK}/${ID('p')}`), 'premise: the op + an open item');
    assert.strictEqual((await bookLater(v, 'n')).status, 200);
    assert.ok(stored(v, ID('p')), '🔴 RT-HOLD: an open item keeps it, even with the op');   // kills_with: rt-ignore-work
  });
  await cell('RT-UNDECIDED: an old backlog survives; once decided + posted it is pruned', async () => {
    const w = await bookedWorld({ week: W1, id: ID('p'), bookAt: T0 });
    w.db.setAt(PR.CURSOR, null);   // the go-live step never covered W1: no decision
    back(w);
    assert.strictEqual((await bookLater(w, 'n')).status, 200);
    assert.ok(stored(w, ID('p')), '🔴 RT-UNDECIDED: an undecided booking survives');   // kills_with: rt-no-decision-check
    w.db.setAt(PR.CURSOR, { week: W1 }); w.carry();   // the backlog recovered: the producer decides it later
    await run(w.db, LATER + DAY, 'inv-2'); back(w);
    const m = await bookLater(w, 'm', LATER + 2 * DAY, 1);   // another week (the first one is n's)
    assert.strictEqual(m.status, 200, `premise: the second later booking ${JSON.stringify(m.body)}`);
    assert.strictEqual(stored(w, ID('p')), null, 'decided + posted ⇒ pruned');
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
