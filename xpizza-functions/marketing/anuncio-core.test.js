'use strict';
// PLAN-3a-marketing-server r0 §4 (step 3, FULLY DARK) — the «Anuncio» over the REAL writers:
//   membership by the REAL roster writer; the switches + price by the REAL config writer; public_stats (the eligibility input) by the REAL
//   ratings pipeline — intake (buildCreateOrderUpdates + attachCustomerAttribution), the fulfilment stamp (rating_index),
//   rateOrderCore, and the REAL producer (aggregateRestaurant), which also runs the hidden-day recorder; slots and bookings by the cores
//   under test. The RTDB double is the producer's own (ratings/_rtdb-fake: ordered queries, a read log, production transactions).
//   The world (roster, config, the ratings pipeline + producer, the RTDB double) is test/_anuncio-world.js, shared with the sponsored read.
// Run: node marketing/anuncio-core.test.js
const assert = require('assert');
const path = require('path');
const FN = path.join(__dirname, '..');
// AP-ONE-SOURCE: merit/paused.js (the ONE pause source) is wrapped BEFORE anuncio-core loads — a recording spy that DELEGATES to the
// real export, so every cell runs the real computation and §7 can assert anuncio-core reached it (never a loop of its own)
const PAUSED_CALLS = [];
{
  const pp = require.resolve('../merit/paused'); const real = require(pp);
  require.cache[pp] = { id: pp, filename: pp, loaded: true, exports: { ...real, pausedOpenSeconds: (a) => { PAUSED_CALLS.push({ from: a.from, to: a.to }); return real.pausedOpenSeconds(a); } } };
}
const AM = require('./anuncio-model');
const A = require('./anuncio-core');
const P = require('../ratings/aggregate-producer');
const { hnDateISO } = require(path.join(FN, 'lib', 'hn-date'));

let n = 0; let FINISHED = false;
const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
process.on('exit', (c) => { if (c === 0 && !FINISHED) { process.stderr.write('  ✗ anuncio-core: exited without completing (a hang)\n'); process.exitCode = 1; } });
const clone = (v) => (v == null ? null : JSON.parse(JSON.stringify(v)));

const { HOUR, at, OWNER, MGR, OTHER, verifyIdToken, world, rated, produce, req, depsAt, eligible } = require('../test/_anuncio-world');
const BOOK_AT = at('2027-03-03', 12);                           // Wed 3 Mar, noon HN — week W2027-03-08 is next
const RUN_AT = at('2027-03-10', 4.5);                           // a 04:30 run: the watermark is 1 Mar, so it closes 2–8 Mar (the 7-day catch-up cap)
const W = 'W2027-03-08';

const weeks = (db, tok, rid, t = BOOK_AT) => A.getAnuncioWeeksCore(depsAt(db, t), req(tok, undefined, 'GET', { rid }));
const book = (db, tok, body, t = BOOK_AT) => A.anuncioBookCore(depsAt(db, t), req(tok, body));
const cancel = (db, tok, body, t = BOOK_AT) => A.anuncioCancelCore(depsAt(db, t), req(tok, body));

(async () => {
  try {
    // ── 1. OFF: book / weeks refused, nothing written ──
    {
      const db = await world({ on: false });
      await eligible(db, 'tb_centro');
      const before = clone(db.get(''));
      assert.deepStrictEqual([(await weeks(db, `t-${OWNER}`, 'tb_centro')).body.error, (await book(db, `t-${OWNER}`, { rid: 'tb_centro', week: W })).body.error], ['anuncio_disabled', 'anuncio_disabled'], 'OFF: weeks + book refused');
      assert.deepStrictEqual(db.get(''), before, 'OFF: nothing written');
      ok('OFF: getAnuncioWeeks and anuncioBook refuse anuncio_disabled; nothing written');
    }

    // ── 2. weeks + eligibility ──
    {
      const db = await world();
      const r0 = await weeks(db, `t-${OWNER}`, 'tb_centro');
      assert.deepStrictEqual(r0.body.eligibility, { eligible: false, rating: null, rating_count: 0, reasons: ['not_enough_ratings'], thresholds: { rating_min: 4.5, min_ratings: 10, paused_max_h_30d: 4 } }, '🔴 AP-ELIG-THRESHOLDS: no public rating ⇒ not_enough_ratings, with the Sherpa thresholds the portal copy names (paused_max_h_30d defaults to 4)');   // kills_with: ap-elig-no-thresholds
      assert.deepStrictEqual((await book(db, `t-${OWNER}`, { rid: 'tb_centro', week: W })).body, { error: 'not_eligible', reasons: ['not_enough_ratings'] }, 'booking refused while ineligible');
      await rated(db, 'tb_sur', '2027-03-01', [5, 5, 5, 5, 5, 4, 4, 4, 4, 4]);   // avg 4.5 exactly, 10 ratings
      await produce(db, 'tb_sur', at('2027-03-02', 4.5));
      assert.deepStrictEqual((await weeks(db, `t-${OWNER}`, 'tb_sur')).body.eligibility, { eligible: true, rating: 4.5, rating_count: 10, reasons: [], thresholds: { rating_min: 4.5, min_ratings: 10, paused_max_h_30d: 4 } }, 'exactly 4.5 with exactly 10 ratings ⇒ eligible (the public numbers)');
      await rated(db, 'tb_centro', '2027-03-01', [5, 5, 5, 5, 5, 4, 4, 4, 4, 3]);   // avg 4.4
      await produce(db, 'tb_centro', at('2027-03-02', 4.5));
      assert.deepStrictEqual((await weeks(db, `t-${OWNER}`, 'tb_centro')).body.eligibility.reasons, ['rating_below'], '4.4 ⇒ rating_below');
      ok('eligibility from the REAL public_stats: < 10 ratings ⇒ not_enough_ratings; 4.4 ⇒ rating_below; 4.5 × 10 ⇒ eligible');
      const r = await weeks(db, `t-${OWNER}`, 'tb_sur');
      assert.deepStrictEqual(r.body.weeks.map((x) => x.week), ['W2027-03-08', 'W2027-03-15', 'W2027-03-22', 'W2027-03-29', 'W2027-04-05', 'W2027-04-12', 'W2027-04-19', 'W2027-04-26'], 'the next 8 weeks, never the current one');
      const w0 = r.body.weeks[0];
      assert.deepStrictEqual([hnDateISO(w0.cancel_until), w0.cancel_until - P.dayRange('2027-03-07')[0], w0.starts_at - w0.cancel_until, r.body.price_cents], ['2027-03-07', 24 * HOUR - 1, 1, 45000], 'cancel until Sunday 7 Mar 23:59:59.999 HN; the price from config');
      ok('weeks: the next 8 HN Monday weeks; the cancel deadline is the Sunday 23:59:59.999 HN before; the Sherpa-set price');
    }

    // ── 3. booking: the slot, the record (no charge field), one per week, the race, repair; manager / foreign brand refused ──
    {
      const db = await world();
      await eligible(db, 'tb_centro'); await eligible(db, 'zt_uno');
      assert.strictEqual((await book(db, `t-${MGR}`, { rid: 'tb_centro', week: W })).status, 403, 'a manager can NOT book (marketing.edit = owner)');
      assert.strictEqual((await weeks(db, `t-${MGR}`, 'tb_centro')).status, 200, '…but reads the weeks');
      assert.strictEqual((await book(db, `t-${OTHER}`, { rid: 'tb_centro', week: W })).status, 403, 'another brand\'s owner ⇒ 403');
      assert.deepStrictEqual((await book(db, `t-${OWNER}`, { rid: 'tb_centro', week: W, price_cents: 1 })).body, { error: 'bad_request', field: 'body' }, 'a price from the client is refused (Sherpa-set)');
      assert.deepStrictEqual((await book(db, `t-${OWNER}`, { rid: 'tb_centro', week: 'W2027-03-01' })).body.reason, 'not_bookable', 'the current week ⇒ not bookable');
      assert.deepStrictEqual((await book(db, `t-${OWNER}`, { rid: 'tb_centro', week: 'W2027-05-03' })).body.reason, 'not_bookable', 'a 9th week ahead ⇒ not bookable');
      // the race: two restaurants, one week, at once
      const [ra, rb] = await Promise.all([book(db, `t-${OWNER}`, { rid: 'tb_centro', week: W }), book(db, `t-${OTHER}`, { rid: 'zt_uno', week: W })]);
      assert.deepStrictEqual([ra.status, rb.status].sort(), [200, 409], `exactly one of two simultaneous bookings of one week wins (${JSON.stringify([ra.body, rb.body])})`);
      const [win, lose, winRid] = ra.status === 200 ? [ra, rb, 'tb_centro'] : [rb, ra, 'zt_uno'];
      assert.strictEqual(lose.body.error, 'week_taken');
      assert.deepStrictEqual(db.get(`anuncio_slots/${W}`), { rid: winRid, booking_id: win.body.booking.id }, 'the slot names the winner');
      const rec = db.get(`anuncio_bookings/${winRid}/${win.body.booking.id}`);
      assert.deepStrictEqual(Object.keys(rec).sort(), ['booked_at', 'booked_by', 'cancel_deadline', 'price_cents', 'rid', 'state', 'v', 'week'], 'the record: no charge / payment field');
      assert.deepStrictEqual([rec.price_cents, rec.state, rec.cancel_deadline], [45000, 'reserved', AM.cancelDeadline(W)]);
      ok('booking: owner only; no client price; only the next 8 weeks; two at once ⇒ exactly one wins (week_taken); the record carries no charge field');
      const loserTok = winRid === 'tb_centro' ? `t-${OTHER}` : `t-${OWNER}`;
      const loserRid = winRid === 'tb_centro' ? 'zt_uno' : 'tb_centro';
      const wk = await weeks(db, loserTok, loserRid);
      assert.deepStrictEqual(wk.body.weeks[0], { week: W, starts_at: AM.weekBounds(W).start, cancel_until: AM.cancelDeadline(W), state: 'taken', quarter: '2027-Q1', free: 'unknown' }, 'the other restaurant sees «taken», never who (r4 §3: + quarter / free — no merit config in this world ⇒ unknown)');
      assert.strictEqual((await weeks(db, winRid === 'tb_centro' ? `t-${OWNER}` : `t-${OTHER}`, winRid)).body.weeks[0].state, 'mine');
      const again = await book(db, winRid === 'tb_centro' ? `t-${OWNER}` : `t-${OTHER}`, { rid: winRid, week: W });
      assert.deepStrictEqual(again.body, { error: 'already_booked', booking_id: win.body.booking.id }, 'the same restaurant again ⇒ already_booked');
      db.set(`anuncio_bookings/${winRid}/${win.body.booking.id}`, null);   // a crash after the slot, before the record
      const fix = await book(db, winRid === 'tb_centro' ? `t-${OWNER}` : `t-${OTHER}`, { rid: winRid, week: W });
      assert.deepStrictEqual([fix.status, fix.body.booking.id], [200, win.body.booking.id], 'a slot with no record is repaired under the slot\'s booking id');
      ok('weeks show taken / mine (never another\'s id); a re-book ⇒ already_booked; a slot without its record is repaired idempotently');
    }

    // ── 3b. the booking cap (owner 11-14, PLAN-3a-anuncio-cap r0): ≤ 2 booked weeks in any rolling 4-week window per branch; cancelled
    //        bookings never count; decided inside ONE transaction on the branch's bookings (a race can't exceed it) ──
    {
      // the slot is ONE per week platform-wide, so each scenario runs on its own database
      const WK = AM.bookableWeeks(BOOK_AT);                     // W0 = W2027-03-08 … W7
      const okBook = async (db, tok, rid, week) => { const r = await book(db, tok, { rid, week }); assert.strictEqual(r.status, 200, `premise: ${rid} books ${week} (${JSON.stringify(r.body)})`); return r.body.booking; };
      const sur = await world(); await eligible(sur, 'tb_sur');
      await okBook(sur, `t-${OWNER}`, 'tb_sur', WK[0]); await okBook(sur, `t-${OWNER}`, 'tb_sur', WK[2]);
      assert.strictEqual((await book(sur, `t-${OWNER}`, { rid: 'tb_sur', week: WK[3] })).body.error, 'cap_reached', 'W, W+2 booked ⇒ W+3 refused');
      const db = await world(); await eligible(db, 'tb_centro');
      await okBook(db, `t-${OWNER}`, 'tb_centro', WK[0]);
      const b1 = await okBook(db, `t-${OWNER}`, 'tb_centro', WK[1]);   // consecutive weeks are allowed
      assert.strictEqual((await book(db, `t-${OWNER}`, { rid: 'tb_centro', week: WK[4] })).status, 200, 'W, W+1 booked ⇒ W+4 OK');
      ok('the window is exactly 4 weeks: W, W+2 ⇒ W+3 refused; W, W+1 (consecutive OK) ⇒ W+4 allowed');
      const r2 = await book(db, `t-${OWNER}`, { rid: 'tb_centro', week: WK[2] });
      assert.deepStrictEqual([r2.status, r2.body], [409, { error: 'cap_reached', next_week: WK[5] }], 'a 3rd week inside the window ⇒ cap_reached + the next week within the cap');
      assert.strictEqual(db.get(`anuncio_slots/${WK[2]}`) ?? null, null, 'a refusal leaves no slot');
      assert.deepStrictEqual(Object.values(db.get('anuncio_bookings/tb_centro')).map((b) => b.week).sort(), [WK[0], WK[1], WK[4]], 'a refusal leaves no record');
      ok('a 3rd week inside the window ⇒ 409 cap_reached with next_week; nothing written');
      const wk = await weeks(db, `t-${OWNER}`, 'tb_centro');
      assert.deepStrictEqual(wk.body.weeks.map((x) => x.state), ['mine', 'mine', 'capped', 'capped', 'mine', 'free', 'free', 'free'], 'getAnuncioWeeks marks the weeks the cap refuses «capped»');
      ok('weeks: a free week the cap would refuse reads «capped»');
      assert.strictEqual((await cancel(db, `t-${OWNER}`, { rid: 'tb_centro', booking_id: b1.id })).status, 200, 'premise: W+1 cancelled by the REAL cancel');
      assert.strictEqual((await book(db, `t-${OWNER}`, { rid: 'tb_centro', week: WK[2] })).status, 200, 'a cancelled booking frees its count: W+2 now books');
      ok('a cancelled booking never counts');
      const zt = await world(); await eligible(zt, 'zt_uno');
      await okBook(zt, `t-${OTHER}`, 'zt_uno', WK[0]);
      const [ra, rb] = await Promise.all([book(zt, `t-${OTHER}`, { rid: 'zt_uno', week: WK[1] }), book(zt, `t-${OTHER}`, { rid: 'zt_uno', week: WK[2] })]);
      assert.deepStrictEqual([ra.status, rb.status].sort(), [200, 409], `the race: two books at once can't exceed the cap (${JSON.stringify([ra.body, rb.body])})`);
      const lost = ra.status === 409 ? [ra, WK[1]] : [rb, WK[2]];
      assert.strictEqual(lost[0].body.error, 'cap_reached');
      assert.strictEqual(Object.values(zt.get('anuncio_bookings/zt_uno')).filter((b) => b.state !== 'cancelled').length, 2, 'the node holds 2 live bookings');
      assert.strictEqual(zt.get(`anuncio_slots/${lost[1]}`) ?? null, null, 'the refused book released the slot it wrote');
      ok('the race: two simultaneous books ⇒ exactly one wins; the loser\'s slot is released');
    }

    // ── 3c. Codex capp-offers r1 P1-1: a cleanup never deletes a slot whose booking a CONCURRENT request repaired ──
    {
      const db = await world();
      await eligible(db, 'tb_centro'); await eligible(db, 'zt_uno');
      let calls = 0; let bRes = null;
      const orig = db.ref;
      db.ref = (p) => { const r = orig(p);
        if (p === 'anuncio_bookings/tb_centro') { const tx = r.transaction; r.transaction = async (fn) => {
          if (++calls === 1) { bRes = await book(db, `t-${OWNER}`, { rid: 'tb_centro', week: W }); throw new Error('A: the record write failed'); }   // B repairs A's slot first
          return tx(fn); }; }
        return r; };
      const aRes = await book(db, `t-${OWNER}`, { rid: 'tb_centro', week: W });
      db.ref = orig;
      assert.strictEqual(bRes.status, 200, `premise: the concurrent request B repaired A's slot and booked (${JSON.stringify(bRes.body)})`);
      assert.deepStrictEqual([aRes.status, aRes.body.error], [503, 'unavailable'], 'A: its record write failed ⇒ 503 retryable');
      assert.deepStrictEqual(db.get(`anuncio_slots/${W}`), { rid: 'tb_centro', booking_id: bRes.body.booking.id }, 'A\'s cleanup kept the slot B\'s booking holds');
      assert.strictEqual((await book(db, `t-${OTHER}`, { rid: 'zt_uno', week: W })).body.error, 'week_taken', 'another restaurant can NOT take the booked week');
      ok('a cleanup never deletes a slot whose booking a concurrent request repaired (the week stays held)');
    }

    // ── 3d. Codex capp-offers r1 P1-2: a FAILED cap-refusal cleanup is never swallowed, and the orphan slot is reconciled by a retry
    //        AND by the weeks read ──
    for (const via of ['a retry', 'the weeks read']) {
      const db = await world();
      await eligible(db, 'zt_uno');
      const WK = AM.bookableWeeks(BOOK_AT);
      assert.strictEqual((await book(db, `t-${OTHER}`, { rid: 'zt_uno', week: WK[0] })).status, 200, 'premise: W0 held');
      let failed = false;
      const orig = db.ref;
      db.ref = (p) => { const r = orig(p);
        if (/^anuncio_slots\//.test(p)) { const tx = r.transaction; r.transaction = async (fn) => {
          const cur = db.get(p);   // ONE release fails BEFORE it applies (an outage): a transaction that would clear an existing slot
          if (!failed && cur != null && fn(JSON.parse(JSON.stringify(cur))) === null) { failed = true; throw new Error('the slot release failed'); }
          return tx(fn); }; }
        return r; };
      const [ra, rb] = await Promise.all([book(db, `t-${OTHER}`, { rid: 'zt_uno', week: WK[1] }), book(db, `t-${OTHER}`, { rid: 'zt_uno', week: WK[2] })]);
      db.ref = orig;
      assert.ok(failed, 'premise: one release failed');
      const [won, lost, lostWeek] = ra.status === 200 ? [ra, rb, WK[2]] : [rb, ra, WK[1]];
      assert.strictEqual(won.status, 200, 'premise: one of the race wins');
      assert.deepStrictEqual([lost.status, lost.body.error, lost.body.retryable], [503, 'unavailable', true], 'a refusal whose cleanup FAILED ⇒ 503 retryable — never a swallowed 409 promising a repair');
      ok(`(${via}) a failed cap-refusal cleanup ⇒ 503 retryable, not a swallowed cap_reached`);
      if (via === 'a retry') {
        const again = await book(db, `t-${OTHER}`, { rid: 'zt_uno', week: lostWeek });
        assert.strictEqual(again.body.error, 'cap_reached', 'the healthy retry is refused by the cap…');
      } else {
        const wk = await weeks(db, `t-${OTHER}`, 'zt_uno');
        assert.notStrictEqual(wk.body.weeks.find((x) => x.week === lostWeek).state, 'mine', 'the weeks read never shows the orphan as «mine»');
      }
      assert.strictEqual(db.get(`anuncio_slots/${lostWeek}`) ?? null, null, `…and ${via} reconciled the orphan slot (no record ⇒ released)`);
      ok(`(${via}) the orphan slot of a failed cleanup is reconciled — the week is free for others`);
    }

    // ── 4. cancel: before / at / after the deadline; frees only its own slot ──
    {
      const db = await world();
      await eligible(db, 'tb_centro'); await eligible(db, 'zt_uno');
      const b = (await book(db, `t-${OWNER}`, { rid: 'tb_centro', week: W })).body.booking;
      const dl = AM.cancelDeadline(W);
      const late = await cancel(db, `t-${OWNER}`, { rid: 'tb_centro', booking_id: b.id }, dl + 1);
      assert.deepStrictEqual([late.status, late.body.error], [409, 'past_deadline'], 'one ms after Sunday 23:59:59.999 ⇒ past_deadline');
      assert.strictEqual((await cancel(db, `t-${MGR}`, { rid: 'tb_centro', booking_id: b.id }, dl)).status, 403, 'a manager can NOT cancel');
      const c = await cancel(db, `t-${OWNER}`, { rid: 'tb_centro', booking_id: b.id }, dl);
      assert.deepStrictEqual([c.status, c.body.state], [200, 'cancelled'], 'AT the deadline ⇒ cancelled');
      assert.strictEqual(db.get(`anuncio_slots/${W}`) ?? null, null, 'its slot is freed');
      ok('cancel: at the deadline yes, one ms after no; owner only; frees the slot');
      const { getMarketingCore } = require('./offers-core');
      const gm = await getMarketingCore({ db, verifyIdToken, now: () => dl }, req(`t-${MGR}`, undefined, 'GET', { rid: 'tb_centro' }));
      assert.deepStrictEqual([gm.status, gm.body.offers, gm.body.bookings], [200, [], [{ id: b.id, week: W, status: 'cancelled', price_cents: 45000, cancel_deadline: dl, hidden_days: [] }]], 'getMarketing (manager read): offers off ⇒ none read; the booking listed, cancelled, with no charge field');
      ok('getMarketing lists the branch\'s bookings when the Anuncio is on (offers off ⇒ not read)');
      const z = await book(db, `t-${OTHER}`, { rid: 'zt_uno', week: W }, dl - 1000);
      assert.strictEqual(z.status, 200, 'the freed week is booked by another restaurant');
      const re = await cancel(db, `t-${OWNER}`, { rid: 'tb_centro', booking_id: b.id }, dl - 500);
      assert.deepStrictEqual([re.status, re.body.error], [409, 'already_cancelled'], 'a repeated cancel ⇒ already_cancelled');
      assert.deepStrictEqual(db.get(`anuncio_slots/${W}`), { rid: 'zt_uno', booking_id: z.body.booking.id }, 'the other restaurant\'s slot is untouched');
      ok('a repeated cancel never frees the slot another restaurant now holds');
      // the slot step itself: a RESERVED booking whose week's slot names a DIFFERENT booking (another restaurant's, e.g. after an
      // operator repair) — cancelling it cancels the record and leaves that slot exactly as it is
      const b2 = (await book(db, `t-${OWNER}`, { rid: 'tb_centro', week: 'W2027-03-15' })).body.booking;
      db.set('anuncio_slots/W2027-03-15', { rid: 'zt_uno', booking_id: z.body.booking.id });
      const c2 = await cancel(db, `t-${OWNER}`, { rid: 'tb_centro', booking_id: b2.id });
      assert.strictEqual(c2.status, 200, 'premise: the reserved booking cancels');
      assert.deepStrictEqual(db.get('anuncio_slots/W2027-03-15'), { rid: 'zt_uno', booking_id: z.body.booking.id }, 'a slot naming ANOTHER booking is never freed by this cancel');
      ok('cancel frees a slot only while it still names this booking');
    }

    // ── 4b. AP-PRICE-ONE (portal-ui Codex #844, advisor 12-13): getMarketing's anuncio_price_cents and the weeks reply's price_cents are
    //    ONE value — the config as its REAL writer stored it (a non-round price), through one accessor; null when off or malformed ──
    {
      const CFG = require('./config'); const { getMarketingCore } = require('./offers-core');
      const db = await world(); await eligible(db, 'tb_centro');
      const setCfg = async (expected, anuncio_enabled, cents) => { const r = await CFG.writeMarketingConfig(db, { expected, config: { offers_enabled: false, anuncio_enabled, collections_enabled: false, anuncio_price_cents: cents, thresholds: { rating_min: 4.5, min_ratings: 10 } }, actor: 'cli:op', now: 10 + expected }); assert.ok(r.ok, `premise: the real config writer ${JSON.stringify(r)}`); };
      const gm = () => getMarketingCore(depsAt(db, BOOK_AT), req(`t-${MGR}`, undefined, 'GET', { rid: 'tb_centro' }));
      const both = async () => { const [g, w] = [await gm(), await weeks(db, `t-${OWNER}`, 'tb_centro')]; return [g.status, w.status, g.body.anuncio_price_cents, w.body.price_cents]; };
      await setCfg(1, true, 45123);
      assert.deepStrictEqual(await both(), [200, 200, 45123, 45123], '🔴 AP-PRICE-ONE: getMarketing and the weeks reply answer the stored price, unrounded');   // kills_with: ap-price-gm-const, ap-price-weeks-raw
      await setCfg(2, true, 45124);
      assert.deepStrictEqual(await both(), [200, 200, 45124, 45124], '🔴 AP-PRICE-ONE: a config change moves both replies together');
      ok('AP-PRICE-ONE: getMarketing.anuncio_price_cents === the weeks reply\'s price_cents, from the real config writer (45123, then 45124)');
      await setCfg(3, false, 45124);
      const off = await gm();
      assert.deepStrictEqual([off.status, 'anuncio_price_cents' in off.body, off.body.anuncio_price_cents], [200, true, null], '🔴 AP-PRICE-OFF: Anuncio off ⇒ the field is present and null');   // kills_with: ap-price-off-leak
      db.set(CFG.PATH, { broken: true });
      const bad = await gm();
      assert.deepStrictEqual([bad.status, bad.body.anuncio_price_cents], [200, null], '🔴 AP-PRICE-OFF: a malformed config ⇒ null');
      ok('AP-PRICE-OFF: Anuncio off or a malformed config ⇒ anuncio_price_cents present and null (the portal omits the line)');
    }

    // ── 5. the hidden-day recorder inside the REAL producer run ──
    {
      const db = await world();
      await eligible(db, 'tb_centro');
      const b = (await book(db, `t-${OWNER}`, { rid: 'tb_centro', week: W })).body.booking;
      const mark = db.reads.length;
      const out = await produce(db, 'tb_centro', RUN_AT);   // closes 2–8 Mar; 8 Mar is the booked week's first day
      assert.deepStrictEqual(out.closed, ['2027-03-02', '2027-03-03', '2027-03-04', '2027-03-05', '2027-03-06', '2027-03-07', '2027-03-08'], 'premise: the run closed seven days (the catch-up cap)');
      assert.deepStrictEqual(db.get(`anuncio_bookings/tb_centro/${b.id}/days`), { '2027-03-08': { state: 'shown' } }, 'the booked week\'s closed day is recorded shown (rating at the run ≥ 4.5); the six days of the week before are not');
      assert.strictEqual(db.reads.slice(mark).filter((r) => /^anuncio_slots\//.test(r.path)).length, 7, 'cost: exactly one slot read per closed day');
      ok('the producer records each closed day of the booked week (shown), with one slot read per closed day');
      // the rating falls under 4.5 before the next run, which closes 9 and 10 Mar ⇒ both hidden (rating): a day is judged by the rating
      // its closing run publishes — a later drop counts against Sherpa, never the restaurant (Q7)
      await rated(db, 'tb_centro', '2027-03-10', Array(8).fill(1));
      await produce(db, 'tb_centro', at('2027-03-11', 4.5));
      assert.deepStrictEqual(db.get(`anuncio_bookings/tb_centro/${b.id}/days/2027-03-10`), { state: 'hidden', reason: 'rating' }, 'a day closed under the minimum ⇒ hidden (rating)');
      assert.deepStrictEqual(AM.hiddenDays(db.get(`anuncio_bookings/tb_centro/${b.id}`)), ['2027-03-09', '2027-03-10'], 'the pro-rata input: the hidden days');
      ok('a day closed with the public rating under 4.5 is recorded hidden (rating) — the ledger\'s pro-rata input');
      const other = await world();
      await eligible(other, 'zt_uno');
      const zb = (await book(other, `t-${OTHER}`, { rid: 'zt_uno', week: W })).body.booking;
      await eligible(other, 'tb_centro');
      await produce(other, 'tb_centro', RUN_AT);
      assert.strictEqual(other.get(`anuncio_bookings/zt_uno/${zb.id}/days`) ?? null, null, 'another restaurant\'s run never writes this booking');
      assert.strictEqual(other.get('anuncio_bookings/tb_centro') ?? null, null, 'and writes nothing for itself without a booking');
      ok('a restaurant without the week\'s slot records nothing, for anyone');
    }

    // ── 6. the visibility rule (the capp's sponsored read): eligible by rating AND the ONE operational reading open NOW
    //       (portal/ops-core controlOf: inactive > paused > closed by hours > open; unknown on a malformed identity / control) ──
    {
      const th = { rating_min: 4.5, min_ratings: 10 };
      const good = { rating_avg: 4.7, rating_count: 20 };
      const DAYH = { open: true, start: '11:00', end: '22:00' };
      const identity = { brand_id: 'tb', name: 'Centro', phone: '+50431234567', hours: { sun: DAYH, mon: DAYH, tue: DAYH, wed: DAYH, thu: DAYH, fri: DAYH, sat: DAYH }, hub_lat: 15.5, hub_lng: -88, delivery_radius_km: 5, active: true, version: 1 };
      const noon = at('2027-03-08', 12), night = at('2027-03-08', 23);
      const vis = (o) => AM.anuncioVisible({ stats: good, identity, control: null, thresholds: th, nowMs: noon, ...o });
      assert.deepStrictEqual(vis({}), { visible: true }, 'rated, open by its hours, not paused ⇒ visible');
      assert.deepStrictEqual(vis({ nowMs: night }), { visible: false, reason: 'closed' }, 'outside its hours ⇒ closed ⇒ not visible');
      assert.deepStrictEqual(vis({ identity: { ...identity, active: false } }), { visible: false, reason: 'inactive' }, 'an inactive branch ⇒ not visible');
      assert.deepStrictEqual(vis({ control: { paused: true } }), { visible: false, reason: 'paused' }, 'paused now ⇒ not visible');
      assert.deepStrictEqual(vis({ control: { paused: true, until: noon - 1 } }), { visible: true }, 'a timed pause past its until is OPEN (order-control-state)');
      assert.deepStrictEqual(vis({ control: { paused: 'yes' } }), { visible: false, reason: 'unknown' }, 'a malformed control ⇒ unknown ⇒ not visible');
      assert.deepStrictEqual(vis({ identity: null }), { visible: false, reason: 'unknown' }, 'no identity ⇒ unknown ⇒ not visible');
      assert.deepStrictEqual(vis({ stats: { rating_avg: 4.4, rating_count: 20 } }), { visible: false, reason: 'rating' });
      ok('visibility: eligible by rating AND open now by the ONE operational reading (hours, inactive, pause; unknown hides)');
    }

    // ── 7. «not paused-heavy» (PLAN-3a-anuncio-paused r0, advisor APPROVED 11-23; DECISIONS 11-14 ruling (A)): paused-while-open hours
    //       over 30 HN days ≤ paused_max_h_30d (default 4), from merit/paused.js over the merit nightly's inputs (loadSchedule FRESH +
    //       valid, the WHOLE order_control events log). Pauses by the REAL portal writer (ops-core setBranchPauseCore → writePause →
    //       txnCallback) at injected times; hours from the world's identity (open 11:00–22:00 HN daily) through the REAL loadSchedule. ──
    {
      const C = require('../portal/ops-core');
      let opn = 0;
      const pauseOp = async (db, rid, t, body) => {
        const r = await C.setBranchPauseCore({ db, verifyIdToken, now: () => t, timestamp: () => t, newOpId: () => `oc_p${++opn}` }, req(`t-${OWNER}`, { rid, ...body }));
        assert.strictEqual(r.status, 200, `premise: the REAL pause writer (${JSON.stringify(r.body)})`);
      };
      const pause = (db, rid, from, to) => pauseOp(db, rid, from, { op: 'pause', reason: 'Cocina llena', dur_min: null }).then(() => (to == null ? null : pauseOp(db, rid, to, { op: 'resume' })));
      const MIN = 60e3;
      const reads = (db, mark, re) => db.reads.slice(mark).filter((r) => re.test(r.path)).length;
      const failing = (db, test) => { const real = db.ref; db.ref = (p) => { const r = real(p); if (!test(String(p))) return r; const boom = async () => { throw new Error('down'); }; return { ...r, once: boom, get: boom }; }; return () => { db.ref = real; }; };

      // AP-ELIG-EDGE: exactly 4 h paused while open ⇒ eligible; + 1 min ⇒ paused_heavy, the booking refused 409 (window [1 Feb, 3 Mar))
      {
        const db = await world(); await eligible(db, 'tb_centro');
        PAUSED_CALLS.length = 0;
        await pause(db, 'tb_centro', at('2027-02-10', 12), at('2027-02-10', 16));                                 // 240 min, open
        assert.deepStrictEqual((await weeks(db, `t-${OWNER}`, 'tb_centro')).body.eligibility, { eligible: true, rating: 5, rating_count: 11, reasons: [], thresholds: { rating_min: 4.5, min_ratings: 10, paused_max_h_30d: 4 } }, '🔴 AP-ELIG-EDGE: exactly 4 h ⇒ eligible (≤)');
        await pause(db, 'tb_centro', at('2027-02-11', 12), at('2027-02-11', 12) + MIN);                           // + 1 min
        assert.deepStrictEqual((await weeks(db, `t-${OWNER}`, 'tb_centro')).body.eligibility, { eligible: false, rating: 5, rating_count: 11, reasons: ['paused_heavy'], thresholds: { rating_min: 4.5, min_ratings: 10, paused_max_h_30d: 4 } }, '🔴 AP-ELIG-EDGE: 4 h 1 min ⇒ paused_heavy');
        const bk = await book(db, `t-${OWNER}`, { rid: 'tb_centro', week: W });
        assert.deepStrictEqual([bk.status, bk.body], [409, { error: 'not_eligible', reasons: ['paused_heavy'] }], '🔴 AP-ELIG-EDGE: the booking is refused not_eligible');
        assert.strictEqual(db.get(`anuncio_slots/${W}`) ?? null, null, 'nothing booked');
        assert.ok(PAUSED_CALLS.length > 0, '🔴 AP-ONE-SOURCE: eligibility reached merit/paused (no computation of its own)');
        assert.ok(PAUSED_CALLS.every((c) => c.from === at('2027-02-01', 0) && c.to === at('2027-03-03', 0)), `🔴 AP-ELIG-WINDOW: eligibility judges [today − 30, today) HN (${JSON.stringify(PAUSED_CALLS)})`);
      }
      ok('AP-ELIG-EDGE: exactly 4 h paused while open ⇒ eligible; 4 h 1 min ⇒ paused_heavy and the booking refused 409 not_eligible (nothing booked)');

      // AP-OPEN-ONLY / AP-WINDOW / AP-TIMED: closed-hours pauses count 0; a pause before the window counts 0, a carry-in only its in-window
      // part; today (incomplete) counts 0; a timed pause ends at its until
      {
        const db = await world(); await eligible(db, 'tb_centro');
        await pause(db, 'tb_centro', at('2027-01-30', 12), at('2027-01-30', 18));                                 // before the window: 0
        await pause(db, 'tb_centro', at('2027-01-31', 12), at('2027-02-01', 14.5));                               // carry-in: 11:00–14:30 on 1 Feb = 3 h 30
        await pause(db, 'tb_centro', at('2027-02-12', 22.5), at('2027-02-13', 10.5));                             // closed hours only: 0
        await pause(db, 'tb_centro', at('2027-03-03', 11), null);                                                 // TODAY, still paused at noon: 0
        assert.deepStrictEqual((await weeks(db, `t-${OWNER}`, 'tb_centro')).body.eligibility.reasons, [], '🔴 AP-WINDOW: only the carry-in\'s in-window 3 h 30 counts (not 31 Jan, not 30 Jan, not today, not closed hours)');
        const db2 = await world(); await eligible(db2, 'tb_centro');
        await pause(db2, 'tb_centro', at('2027-02-12', 21), at('2027-02-13', 15));                                // open 21–22 + 11–15 = 5 h
        assert.deepStrictEqual((await weeks(db2, `t-${OWNER}`, 'tb_centro')).body.eligibility.reasons, ['paused_heavy'], '🔴 AP-OPEN-ONLY: only the open minutes count (5 h across the night)');
        const db3 = await world(); await eligible(db3, 'tb_centro');
        await pause(db3, 'tb_centro', at('2027-02-14', 12), at('2027-02-14', 15.5));                              // 3 h 30
        await pauseOp(db3, 'tb_centro', at('2027-02-15', 12), { op: 'pause', reason: 'Otro', dur_min: 30 });     // timed, never resumed: 30 min
        assert.deepStrictEqual((await weeks(db3, `t-${OWNER}`, 'tb_centro')).body.eligibility.reasons, [], '🔴 AP-TIMED: a timed pause ends at its until (3 h 30 + 30 min = 4 h)');
      }
      ok('AP-WINDOW / AP-OPEN-ONLY / AP-TIMED: the 30 complete HN days only (a carry-in counts its in-window part; today never), open minutes only, a timed pause ends at its until');

      // AP-BOTH-REASONS: a low rating AND heavy pauses ⇒ both reasons
      {
        const db = await world();
        await rated(db, 'tb_sur', '2027-03-01', Array(10).fill(4));
        await produce(db, 'tb_sur', at('2027-03-02', 4.5));
        await pause(db, 'tb_sur', at('2027-02-20', 11), at('2027-02-20', 16));
        assert.deepStrictEqual((await weeks(db, `t-${OWNER}`, 'tb_sur')).body.eligibility.reasons, ['rating_below', 'paused_heavy'], '🔴 AP-BOTH-REASONS');
      }
      ok('AP-BOTH-REASONS: a rating under the minimum and heavy pauses ⇒ [rating_below, paused_heavy]');

      // AP-UNKNOWN: a failed events read, or a CACHED (not fresh) schedule ⇒ 503 on weeks and book; nothing booked
      {
        const db = await world(); await eligible(db, 'tb_centro');
        const restore = failing(db, (p) => p === 'order_control/tb_centro/events');
        const w1 = await weeks(db, `t-${OWNER}`, 'tb_centro'); const b1 = await book(db, `t-${OWNER}`, { rid: 'tb_centro', week: W });
        restore();
        assert.deepStrictEqual([w1.status, w1.body.error, b1.status, b1.body.error], [503, 'unavailable', 503, 'unavailable'], '🔴 AP-UNKNOWN: a failed events read ⇒ 503 on both');
        assert.ok((await weeks(db, `t-${OWNER}`, 'tb_centro')).status === 200, 'premise: a fresh read warms the identity cache');
        const id0 = db.get('restaurants/tb_centro/identity'); db.set('restaurants/tb_centro/identity', { ...id0, name: '' });   // malformed fresh ⇒ the cache serves
        const w2 = await weeks(db, `t-${OWNER}`, 'tb_centro'); const b2 = await book(db, `t-${OWNER}`, { rid: 'tb_centro', week: W });
        db.set('restaurants/tb_centro/identity', id0);
        assert.deepStrictEqual([w2.status, b2.status], [503, 503], '🔴 AP-UNKNOWN: a cached (not fresh) schedule ⇒ 503 on both — never a verdict on stale hours');
        assert.strictEqual(db.get(`anuncio_slots/${W}`) ?? null, null, 'nothing booked');
      }
      ok('AP-UNKNOWN: a failed events read or a cached-only schedule ⇒ 503 unavailable on getAnuncioWeeks and anuncioBook; nothing booked');

      // AP-DAY-PAUSED / AP-DAY-READS: the recorder judges day D over [D − 29, D + 1): a 5 h pause on 7 Feb hides 8 Mar (paused) and has
      // aged out for 9 Mar (shown); the inputs are read ONCE per call and only for a booked rid
      {
        const db = await world(); await eligible(db, 'tb_centro');
        const b = (await book(db, `t-${OWNER}`, { rid: 'tb_centro', week: W })).body.booking;
        await pause(db, 'tb_centro', at('2027-02-07', 12), at('2027-02-07', 17));
        PAUSED_CALLS.length = 0;
        await produce(db, 'tb_centro', RUN_AT);                                                                    // closes 2–8 Mar
        assert.deepStrictEqual(db.get(`anuncio_bookings/tb_centro/${b.id}/days`), { '2027-03-08': { state: 'hidden', reason: 'paused' } }, '🔴 AP-DAY-PAUSED: 8 Mar\'s 30 days [7 Feb, 9 Mar) hold 5 h ⇒ hidden (paused)');
        assert.deepStrictEqual(PAUSED_CALLS, [{ from: at('2027-02-07', 0), to: at('2027-03-09', 0) }], '🔴 AP-DAY-WINDOW: the recorder called merit/paused over [D − 29, D + 1)');
        const mark = db.reads.length;
        await produce(db, 'tb_centro', at('2027-03-11', 4.5));                                                    // closes 9 + 10 Mar
        assert.deepStrictEqual([db.get(`anuncio_bookings/tb_centro/${b.id}/days/2027-03-09`), db.get(`anuncio_bookings/tb_centro/${b.id}/days/2027-03-10`)], [{ state: 'shown' }, { state: 'shown' }], '🔴 AP-DAY-PAUSED: 9 Mar\'s window starts 8 Feb ⇒ the pause aged out ⇒ shown');
        assert.strictEqual(reads(db, mark, /^order_control\/tb_centro\/events$/), 1, '🔴 AP-DAY-READS: two booked closed days ⇒ exactly ONE events read');
        assert.deepStrictEqual(AM.hiddenDays(db.get(`anuncio_bookings/tb_centro/${b.id}`)), ['2027-03-08'], 'the pro-rata input: 8 Mar not charged');
        const other = await world(); await eligible(other, 'tb_centro');
        const m2 = other.reads.length;
        await produce(other, 'tb_centro', RUN_AT);
        assert.deepStrictEqual([reads(other, m2, /^order_control\//), reads(other, m2, /^restaurants\/tb_centro\/identity$/)], [0, 0], '🔴 AP-DAY-READS: no booked day ⇒ zero pause / schedule reads');
      }
      ok('AP-DAY-PAUSED / AP-DAY-READS: day D is judged over [D − 29, D + 1) — hidden (paused) then aged out (shown); ONE events read per call, none without a booked day');

      // AP-DAY-PRECEDENCE: rating ⇒ rating (no pause read); pause data unknown ⇒ unknown; config unknown ⇒ unknown (no pause read)
      {
        const db = await world(); await eligible(db, 'tb_centro');
        const b = (await book(db, `t-${OWNER}`, { rid: 'tb_centro', week: W })).body.booking;
        await pause(db, 'tb_centro', at('2027-03-07', 11), at('2027-03-07', 17));
        await rated(db, 'tb_centro', '2027-03-07', Array(12).fill(1));
        let mark = db.reads.length;
        await produce(db, 'tb_centro', RUN_AT);
        assert.deepStrictEqual(db.get(`anuncio_bookings/tb_centro/${b.id}/days/2027-03-08`), { state: 'hidden', reason: 'rating' }, '🔴 AP-DAY-PRECEDENCE: rating AND paused ⇒ rating');
        assert.strictEqual(reads(db, mark, /^order_control\//), 0, 'AP-DAY-PRECEDENCE: a rating-hidden day reads no pauses');
        const dbU = await world(); await eligible(dbU, 'tb_centro');
        const bU = (await book(dbU, `t-${OWNER}`, { rid: 'tb_centro', week: W })).body.booking;
        const restore = failing(dbU, (p) => p === 'order_control/tb_centro/events');
        await produce(dbU, 'tb_centro', RUN_AT); restore();
        assert.deepStrictEqual(dbU.get(`anuncio_bookings/tb_centro/${bU.id}/days/2027-03-08`), { state: 'hidden', reason: 'unknown' }, '🔴 AP-DAY-PRECEDENCE: pause data unknown ⇒ hidden (unknown), never shown');
        const dbC = await world(); await eligible(dbC, 'tb_centro');
        const bC = (await book(dbC, `t-${OWNER}`, { rid: 'tb_centro', week: W })).body.booking;
        dbC.set('platform_config/marketing/thresholds', 'garbage');
        mark = dbC.reads.length;
        await produce(dbC, 'tb_centro', RUN_AT);
        assert.deepStrictEqual(dbC.get(`anuncio_bookings/tb_centro/${bC.id}/days/2027-03-08`), { state: 'hidden', reason: 'unknown' }, 'config unknown ⇒ unknown');
        assert.strictEqual(reads(dbC, mark, /^order_control\//), 0, 'config unknown ⇒ no pause reads');
      }
      ok('AP-DAY-PRECEDENCE: rating ⇒ rating (no pause read); pause data unknown ⇒ unknown; config unknown ⇒ unknown (no pause read)');

      // AP-ONE-SOURCE (static): anuncio-core imports pausedOpenSeconds from merit/paused and has no opening-hours loop of its own
      {
        const src = require('fs').readFileSync(path.join(__dirname, 'anuncio-core.js'), 'utf8');
        assert.ok(/require\('\.\.\/merit\/paused'\)/.test(src) && !/isOpenAt|scheduled-orders/.test(src), '🔴 AP-ONE-SOURCE: merit/paused is the ONE pause source (no isOpenAt / own loop in anuncio-core)');
      }
      ok('AP-ONE-SOURCE: merit/paused.js is the ONE pause computation (spied at every call; no loop of anuncio-core\'s own)');
    }

    FINISHED = true;
    console.log(`anuncio-core: ${n}/${n} ok`);
  } catch (e) {
    console.error(`  ✗ ${e.message}`);
    process.exitCode = 1;
  }
})();
