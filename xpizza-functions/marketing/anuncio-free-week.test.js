'use strict';
// PLAN-merit-rewards-r4 §2.4 / §2.5 — the FREE Anuncio week (money: a L 0.00 booking), over the REAL writers:
//   the Anuncio world (test/_anuncio-world.js: the real roster, marketing config, ratings pipeline + producer); the merit inputs of the
//   LIVE entitlement — merit/current/by_rid/{rid} as the REAL merit nightly wrote it over the real-producer world (test/_merit-seed.js), the
//   go-live day, and platform_config/merit through its REAL Sherpa-admin writer; claims, slots and records by the cores under test.
//   A crash is a request whose process DIES at a chosen transaction: that one throws and every later write of the request throws too
//   (nothing it would have run after — a rollback included — happens).
// Run: node marketing/anuncio-free-week.test.js
const assert = require('assert');
const AM = require('./anuncio-model');
const A = require('./anuncio-core');
const { getMarketingCore } = require('./offers-core');
const SEED = require('../test/_merit-seed');
const { at, OWNER, OTHER, verifyIdToken, req } = require('../test/_anuncio-world');
const { freeWorld, COMP } = require('../test/_anuncio-free-world');   // the shared free-week world (real writers)

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const clone = (v) => (v == null ? null : JSON.parse(JSON.stringify(v)));
const MIN = 60 * 1000;
const T0 = at('2026-12-02', 12);                  // Wed 2 Dec 2026, noon HN: sellable W2026-12-07 … W2027-01-25 (Q4 → Q1)
const W1 = 'W2026-12-07'; const W2 = 'W2026-12-14'; const WQ1 = 'W2027-01-04';
const RID = 'tb_sur'; const TOK = `t-${OWNER}`;
const ID = (c) => `b_${c.repeat(12)}`;            // a client-made id (r4 §2.5 construction: any 12 B32 chars)
const deps = (db, t = T0) => ({ db, verifyIdToken, now: () => t });
const book = (db, body, t = T0, tok = TOK) => A.anuncioBookCore(deps(db, t), req(tok, { rid: RID, ...body }));
const weeks = (db, t = T0) => A.getAnuncioWeeksCore(deps(db, t), req(TOK, undefined, 'GET', { rid: RID }));
const cancel = (db, booking_id, t = T0) => A.anuncioCancelCore(deps(db, t), req(TOK, { rid: RID, booking_id }));
const claim = (db, q = '2026-Q4') => db.get(`anuncio_free_claims/${RID}/${q}`) ?? null;
const slot = (db, w = W1) => db.get(`anuncio_slots/${w}`) ?? null;
const rec = (db, id) => db.get(`anuncio_bookings/${RID}/${id}`) ?? null;
const weekRow = (r, w) => r.body.weeks.find((x) => x.week === w);

// a request whose process dies at the first transaction on a path matching `at`: that one and every later write throw
function crashAt(db, re) {
  let dead = false;
  const deadRef = (r) => ({ ...r, once: async () => { throw new Error('dead'); }, get: async () => { throw new Error('dead'); }, set: async () => { throw new Error('dead'); }, update: async () => { throw new Error('dead'); }, transaction: async () => { throw new Error('dead'); } });
  return { get: db.get, set: db.set, ref: (p = '') => { const r = db.ref(p); if (dead) return deadRef(r); return { ...r, transaction: async (...x) => { if (re.test(p)) { dead = true; throw new Error('crash'); } return r.transaction(...x); } }; } };
}

(async () => {
  await cell('FV: the id construction — the r4 §2.5 format vectors; a 13-char or uppercase id is refused 400, nothing written', async (L) => {
    assert.deepStrictEqual([AM.bookingIdOf([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), AM.bookingIdOf(Array(12).fill(0xff)), AM.bookingIdOf([0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x3f, 0x40, 0x7f, 0x80, 0xe0])],
      ['b_abcdefghijkl', 'b_777777777777', 'b_234567a7a7aa'], '🔴 FV: vectors');
    assert.match(A.newBookingId(), AM.BOOKING_ID_RE, 'FV: the server id is the same construction');
    const db = await freeWorld(); const before = clone(db.get(''));
    for (const bad of ['b_abcdefghijklm', 'b_ABCDEFGHIJKL']) assert.deepStrictEqual((await book(db, { week: W1, free: true, booking_id: bad })).body, { error: 'bad_request', field: 'booking_id' }, `🔴 FV: ${bad}`);
    assert.deepStrictEqual(db.get(''), before, 'FV: nothing written');
  });
  await cell('FW-BOOK: an entitled free request ⇒ claim → slot { free } → record (price 0, comp); the answer carries free: true; the quarter is used', async (L) => {
    const db = await freeWorld();
    const r = await book(db, { week: W1, free: true, booking_id: ID('a') });
    assert.strictEqual(r.status, 200, `🔴 FW-BOOK: ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual([r.body.free, r.body.booking.id, r.body.booking.price_cents, r.body.booking.comp], [true, ID('a'), 0, COMP()], `🔴 FW-BOOK: ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual([claim(db).booking_id, claim(db).week, slot(db).free, slot(db).booking_id, rec(db, ID('a')).price_cents], [ID('a'), W1, true, ID('a'), 0], '🔴 FW-BOOK: the three records carry ONE id');
    const wk = await weeks(db);
    assert.deepStrictEqual([weekRow(wk, W1).state, weekRow(wk, W2).free, weekRow(wk, WQ1).free, weekRow(wk, WQ1).quarter], ['mine', 'used', 'available', '2027-Q1'], `🔴 FW-BOOK: weeks ${JSON.stringify(wk.body.weeks.map((x) => [x.week, x.quarter, x.free]))}`);   // kills_with: fw-weeks-used
  });
  await cell('FW-ENT: not entitled ⇒ 409 free_week_not_entitled; the entitlement unreadable (no config) ⇒ 503; NOTHING written; weeks shows not_entitled / unknown', async (L) => {
    const cfg = { ...SEED.APPROVED, benefits: { ...SEED.APPROVED.benefits, cumbre: { ...SEED.APPROVED.benefits.cumbre, free_anuncio_week: false } } };
    const db = await freeWorld({ config: cfg }); const before = clone(db.get(''));
    assert.deepStrictEqual((await book(db, { week: W1, free: true, booking_id: ID('b') })).body, { error: 'free_week_not_entitled', free: true }, '🔴 FW-ENT: not entitled');   // kills_with: fw-ent-skip
    assert.deepStrictEqual(db.get(''), before, '🔴 FW-ENT: nothing written');
    assert.strictEqual(weekRow(await weeks(db), W1).free, 'not_entitled', 'FW-ENT: weeks');
    const db2 = await freeWorld({ config: null }); const b2 = clone(db2.get(''));
    const r2 = await book(db2, { week: W1, free: true, booking_id: ID('b') });
    assert.deepStrictEqual([r2.status, db2.get('')], [503, b2], '🔴 FW-ENT: an unreadable entitlement ⇒ 503, nothing written');
    assert.strictEqual(weekRow(await weeks(db2), W1).free, 'unknown', 'FW-ENT: weeks unknown (the paid booking still works)');
    assert.strictEqual((await book(db2, { week: W1 })).status, 200, 'FW-ENT: … and a paid booking still works');
  });
  await cell('FW-USED: a DIFFERENT attempt in a used quarter ⇒ 409 free_week_used { quarter }; the next quarter is free; a forged / incomplete free is 400', async (L) => {
    const db = await freeWorld();
    assert.strictEqual((await book(db, { week: W1, free: true, booking_id: ID('c') })).status, 200, 'premise');
    assert.deepStrictEqual((await book(db, { week: 'W2026-12-28', free: true, booking_id: ID('d') })).body, { error: 'free_week_used', quarter: '2026-Q4', free: true }, '🔴 FW-USED');   // kills_with: fw-used-ignored
    assert.strictEqual((await book(db, { week: WQ1, free: true, booking_id: ID('e') })).body.booking.comp.quarter, '2027-Q1', 'FW-USED: the window crosses into Q1');
    assert.deepStrictEqual((await book(db, { week: W2, free: true })).body, { error: 'bad_request', field: 'booking_id' }, 'FW-USED: free without booking_id');
    assert.deepStrictEqual((await book(db, { week: W2, free: 'yes', booking_id: ID('f') })).body, { error: 'bad_request', field: 'free' }, 'FW-USED: a forged free');
    assert.deepStrictEqual((await book(db, { week: W2, price_cents: 0 })).body, { error: 'bad_request', field: 'body' }, 'FW-USED: never a price from the client');
  });
  await cell('FW-LOST-ACK: commit, the response lost, the same id retried ⇒ 200 with the same booking (a replay; nothing written)', async (L) => {
    const db = await freeWorld();
    const r1 = await book(db, { week: W1, free: true, booking_id: ID('g') }); const snap = clone(db.get(''));
    const r2 = await book(db, { week: W1, free: true, booking_id: ID('g') }, T0 + MIN);
    assert.deepStrictEqual([r2.status, r2.body], [200, r1.body], '🔴 FW-LOST-ACK: the same body');   // kills_with: fw-no-replay
    assert.deepStrictEqual(db.get(''), snap, 'FW-LOST-ACK: nothing written');
  });
  await cell('FW-CANCEL-REPLACE: cancelled before recovery ⇒ attempt_cancelled; the quarter given back; a new id books it; the stale retry never touches the new claim', async (L) => {
    const db = await freeWorld();
    await book(db, { week: W1, free: true, booking_id: ID('h') });
    assert.strictEqual((await cancel(db, ID('h'))).status, 200, 'premise: cancelled');
    assert.deepStrictEqual([claim(db), slot(db)], [null, null], '🔴 FW-CANCEL: the claim given back (Q4) and the slot freed');
    assert.deepStrictEqual((await book(db, { week: W1, free: true, booking_id: ID('h') })).body, { error: 'attempt_cancelled', booking_id: ID('h'), free: true }, '🔴 FW-CANCEL: attempt_cancelled');
    assert.strictEqual((await book(db, { week: W2, free: true, booking_id: ID('i') })).status, 200, 'FW-REPLACE: a new id books the quarter');
    const c = clone(claim(db));
    assert.deepStrictEqual((await book(db, { week: W1, free: true, booking_id: ID('h') })).body.error, 'attempt_cancelled', 'FW-REPLACE: the stale retry');
    assert.deepStrictEqual(claim(db), c, '🔴 FW-REPLACE: the replacement claim untouched');
  });
  await cell('FW-CLAIM-CRASH: a crash after the claim, then the SAME id ⇒ RESUMED to a free booking (never free_week_used, never released)', async (L) => {
    const db = await freeWorld();
    assert.strictEqual((await book(crashAt(db, /^anuncio_slots\//), { week: W1, free: true, booking_id: ID('j') })).status, 503, 'premise: the request died');
    assert.deepStrictEqual([claim(db) && claim(db).booking_id, slot(db), rec(db, ID('j'))], [ID('j'), null, null], 'premise: claim only');
    const r = await book(db, { week: W1, free: true, booking_id: ID('j') }, T0 + 10 * MIN);
    assert.deepStrictEqual([r.status, r.body.free, r.body.booking && r.body.booking.comp], [200, true, COMP()], `🔴 FW-CLAIM-CRASH: ${JSON.stringify(r.body)}`);   // kills_with: fw-resume-fresh
    assert.strictEqual(r.body.booking.booked_at, T0, 'FW-CLAIM-CRASH: the record from the CLAIM (the first durable write)');
  });
  await cell('FW-SLOT-CRASH: free claim + slot, crash before the record ⇒ resumed; a PAID slot-only crash ⇒ resumed paid (its id), no free key', async (L) => {
    const db = await freeWorld();
    await book(crashAt(db, /^anuncio_bookings\//), { week: W1, free: true, booking_id: ID('k') });
    assert.deepStrictEqual([slot(db) && slot(db).free, rec(db, ID('k'))], [true, null], 'premise: claim + slot, no record');
    assert.deepStrictEqual((await book(db, { week: W1, free: true, booking_id: ID('k') })).body.booking.comp, COMP(), '🔴 FW-SLOT-CRASH: free resumed');
    await book(crashAt(db, /^anuncio_bookings\//), { week: W2, booking_id: ID('l') });
    assert.deepStrictEqual([slot(db, W2) && slot(db, W2).booking_id, rec(db, ID('l'))], [ID('l'), null], 'premise: paid slot only');
    const r = await book(db, { week: W2, booking_id: ID('l') });
    assert.deepStrictEqual([r.status, r.body.booking.id, r.body.booking.price_cents, 'free' in r.body], [200, ID('l'), 45000, false], '🔴 FW-SLOT-CRASH: paid resumed');
  });
  await cell('FW-WEEK-CHANGED: a paid slot-only crash in W1, then the same id for W2 ⇒ 400 bad_request(booking_id), NOTHING written', async (L) => {
    const db = await freeWorld();
    await book(crashAt(db, /^anuncio_bookings\//), { week: W1, booking_id: ID('m') });
    const before = clone(db.get(''));
    assert.deepStrictEqual((await book(db, { week: W2, booking_id: ID('m') })).body, { error: 'bad_request', field: 'booking_id' }, '🔴 FW-WEEK-CHANGED');   // kills_with: fw-week-unchecked
    assert.deepStrictEqual(db.get(''), before, '🔴 FW-WEEK-CHANGED: nothing written');
  });
  await cell('FW-DISCOVERY-AGE: a claim-only orphan is NEVER released under 2 minutes (pending); past it, discovery releases it and the same id answers attempt_released', async (L) => {
    const db = await freeWorld();
    await book(crashAt(db, /^anuncio_slots\//), { week: W1, free: true, booking_id: ID('n') });
    const w1 = await weeks(db, T0 + MIN);
    assert.deepStrictEqual([claim(db) && claim(db).booking_id, weekRow(w1, W1).free], [ID('n'), 'pending'], '🔴 FW-DISCOVERY-AGE: young ⇒ kept, pending');   // kills_with: fw-age-gate
    const w2 = await weeks(db, T0 + 3 * MIN);
    assert.deepStrictEqual([claim(db), weekRow(w2, W1).free, rec(db, ID('n')).void], [null, 'available', true], '🔴 FW-DISCOVERY-AGE: aged ⇒ void → claim released');
    assert.deepStrictEqual((await book(db, { week: W1, free: true, booking_id: ID('n') }, T0 + 4 * MIN)).body, { error: 'attempt_released', booking_id: ID('n'), free: true }, 'FW-DISCOVERY-AGE: the stale retry');
  });
  await cell('FW-RESUME-REFUSED: a claim-only resume whose week is now TAKEN ⇒ week_taken; the claim stays (a resume never releases) until discovery\'s age gate', async (L) => {
    const db = await freeWorld();
    await book(crashAt(db, /^anuncio_slots\//), { week: W1, free: true, booking_id: ID('o') });
    assert.strictEqual((await A.anuncioBookCore(deps(db), req(`t-${OTHER}`, { rid: 'zt_uno', week: W1 }))).status, 200, 'premise: another restaurant took W1');
    assert.deepStrictEqual((await book(db, { week: W1, free: true, booking_id: ID('o') }, T0 + 30 * 1000)).body, { error: 'week_taken', free: true }, '🔴 FW-RESUME-REFUSED');
    assert.strictEqual(claim(db) && claim(db).booking_id, ID('o'), '🔴 FW-RESUME-REFUSED: the claim stays');   // kills_with: fw-resume-releases
    await weeks(db, T0 + 3 * MIN);
    assert.strictEqual(claim(db), null, 'FW-RESUME-REFUSED: released by discovery past 2 minutes');
  });
  await cell('FW-MIXED: a free orphan + a PAID request ⇒ the free booking completed, 409 intent_mismatch {free:true}; a paid orphan + a FREE request ⇒ paid completed, intent_mismatch {free:false}, the free claim rolled back', async (L) => {
    const db = await freeWorld();
    await book(crashAt(db, /^anuncio_bookings\//), { week: W1, free: true, booking_id: ID('p') });
    assert.deepStrictEqual((await book(db, { week: W1 })).body, { error: 'intent_mismatch', booking_id: ID('p'), free: true }, '🔴 FW-MIXED 1');
    assert.deepStrictEqual(rec(db, ID('p')).comp, COMP(), 'FW-MIXED 1: the STORED intent completed');
    const db2 = await freeWorld();
    await book(crashAt(db2, /^anuncio_bookings\//), { week: W1, booking_id: ID('q') });
    assert.deepStrictEqual((await book(db2, { week: W1, free: true, booking_id: ID('r') })).body, { error: 'intent_mismatch', booking_id: ID('q'), free: false }, '🔴 FW-MIXED 2');
    assert.deepStrictEqual([rec(db2, ID('q')).price_cents, claim(db2)], [45000, null], 'FW-MIXED 2: paid completed, the free claim rolled back');
  });
  await cell('FW-ROLLBACK: a fresh free attempt refused after its claim (the week taken) ⇒ void → slot → claim released in the SAME request', async (L) => {
    const db = await freeWorld();
    assert.strictEqual((await A.anuncioBookCore(deps(db), req(`t-${OTHER}`, { rid: 'zt_uno', week: W1 }))).status, 200, 'premise: W1 taken');
    assert.deepStrictEqual((await book(db, { week: W1, free: true, booking_id: ID('s') })).body, { error: 'week_taken', free: true }, 'FW-ROLLBACK: the refusal');
    assert.deepStrictEqual([claim(db), rec(db, ID('s')) && rec(db, ID('s')).void], [null, true], '🔴 FW-ROLLBACK: the claim released, the id voided');   // kills_with: fw-no-rollback
  });
  await cell('FW-CANCEL-RETRY: a cancel whose cleanup fails ⇒ 503; the retry answers today\'s already_cancelled AFTER cleaning the slot and the claim', async (L) => {
    const db = await freeWorld();
    await book(db, { week: W1, free: true, booking_id: ID('t') });
    const r = await A.anuncioCancelCore(deps(crashAt(db, /^anuncio_slots\//)), req(TOK, { rid: RID, booking_id: ID('t') }));
    assert.deepStrictEqual([r.status, rec(db, ID('t')).state, slot(db) && slot(db).booking_id], [503, 'cancelled', ID('t')], 'premise: cancelled, the cleanup failed');
    assert.deepStrictEqual((await cancel(db, ID('t'))).body, { error: 'already_cancelled' }, 'FW-CANCEL-RETRY: today\'s answer');
    assert.deepStrictEqual([slot(db), claim(db)], [null, null], '🔴 FW-CANCEL-RETRY: cleaned on the retry');   // kills_with: fw-cancel-strand
  });
  await cell('FW-PAID-BYTES (rule 27): a paid duplicate without booking_id ⇒ the raw 409 {error, booking_id}; a paid replay with a booking_id ⇒ today\'s success body (no free key)', async (L) => {
    const db = await freeWorld();
    const r1 = await book(db, { week: W1 });
    assert.strictEqual(JSON.stringify((await book(db, { week: W1 })).body), JSON.stringify({ error: 'already_booked', booking_id: r1.body.booking.id }), '🔴 FW-PAID-BYTES: raw duplicate');
    const r2 = await book(db, { week: W2, booking_id: ID('u') });
    const r3 = await book(db, { week: W2, booking_id: ID('u') });
    assert.deepStrictEqual([Object.keys(r2.body).sort(), r3.body], [['booking', 'ok'], r2.body], '🔴 FW-PAID-BYTES: paid replay = today\'s body');
  });
  await cell('FW-READBACK: getMarketing lists comp { kind, quarter } on the free booking only (price 0 is valid)', async (L) => {
    const db = await freeWorld();
    await book(db, { week: W1, free: true, booking_id: ID('v') }); await book(db, { week: W2 });
    const gm = await getMarketingCore({ db, verifyIdToken, now: () => T0 }, req(TOK, undefined, 'GET', { rid: RID }));
    const by = Object.fromEntries(gm.body.bookings.map((b) => [b.week, b]));
    assert.deepStrictEqual([by[W1].comp, by[W1].price_cents, 'comp' in by[W2]], [{ kind: 'merit_free_week', quarter: '2026-Q4' }, 0, false], `🔴 FW-READBACK: ${JSON.stringify(gm.body.bookings)}`);
  });
  await cell('FW-REPLAY-INTENT (portal-ui 12-12): a reserved booking replayed with the OTHER intent ⇒ 409 intent_mismatch with the STORED intent, nothing written', async (L) => {
    const db = await freeWorld();
    assert.strictEqual((await book(db, { week: W1, free: true, booking_id: ID('r') })).status, 200, 'premise: the free booking');
    const snap = clone(db.get(''));
    const p = await book(db, { week: W1, booking_id: ID('r') });
    assert.deepStrictEqual([p.status, p.body], [409, { error: 'intent_mismatch', booking_id: ID('r'), free: true }], `🔴 FW-REPLAY-INTENT: paid retry of a free booking ${JSON.stringify(p.body)}`);   // kills_with: fw-replay-no-intent
    assert.strictEqual((await book(db, { week: W2, booking_id: ID('s') })).status, 200, 'premise: a paid booking with an id');
    const snap2 = clone(db.get(''));
    const f = await book(db, { week: W2, free: true, booking_id: ID('s') });
    assert.deepStrictEqual([f.status, f.body], [409, { error: 'intent_mismatch', booking_id: ID('s'), free: false }], `🔴 FW-REPLAY-INTENT: free retry of a paid booking ${JSON.stringify(f.body)}`);
    const pr = await book(db, { week: W2, booking_id: ID('s') }); const fr = await book(db, { week: W1, free: true, booking_id: ID('r') });
    assert.deepStrictEqual([pr.status, 'free' in pr.body, fr.status, fr.body.free], [200, false, 200, true], 'the SAME intent still replays (paid: no free key; free: free true)');
    void snap; assert.deepStrictEqual(db.get('anuncio_slots'), snap2.anuncio_slots, 'FW-REPLAY-INTENT: nothing written'); assert.deepStrictEqual(db.get(`anuncio_bookings/${RID}`), snap2.anuncio_bookings[RID]);
  });
  await cell('FW-CANCEL-RID (Codex #811 #3): an already_cancelled retry never clears ANOTHER restaurant\'s slot under the same client id', async (L) => {
    const db = await freeWorld();
    assert.strictEqual((await book(db, { week: W1, booking_id: ID('x') })).status, 200, 'premise: tb_sur books W1 under X');
    assert.strictEqual((await cancel(db, ID('x'))).status, 200, 'premise: tb_sur cancels');
    const z = await A.anuncioBookCore(deps(db), req(`t-${OTHER}`, { rid: 'zt_uno', week: W1, booking_id: ID('x') }));
    assert.strictEqual(z.status, 200, `premise: zt_uno books the freed W1 under the SAME id ${JSON.stringify(z.body)}`);
    const retry = await cancel(db, ID('x'));
    assert.deepStrictEqual(retry.body, { error: 'already_cancelled' }, 'the retry answers today\'s 409');
    assert.deepStrictEqual(slot(db), { ...slot(db), rid: 'zt_uno', booking_id: ID('x') }, `🔴 FW-CANCEL-RID: zt_uno's slot survives ${JSON.stringify(slot(db))}`);   // kills_with: fw-cancel-any-rid
  });
  await cell('FW-REPAIR-CAPPED (Codex #811 #1): a claim+slot orphan whose repair the cap refuses is RELEASED past the age gate (never pending forever)', async (L) => {
    const db = await freeWorld(); const W3 = 'W2026-12-21';
    await book(crashAt(db, /^anuncio_bookings\//), { week: W1, free: true, booking_id: ID('w') });
    assert.ok(claim(db) && slot(db) && rec(db, ID('w')) === null, 'premise: claim + slot, no record');
    for (const [w, c] of [[W2, 'y'], [W3, 'z']]) assert.strictEqual((await book(db, { week: w, booking_id: ID(c) })).status, 200, `premise: paid ${w}`);
    const r = await weeks(db, T0 + 3 * MIN);
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual([claim(db), slot(db), weekRow(r, W1).free], [null, null, 'available'], `🔴 FW-REPAIR-CAPPED: ${JSON.stringify([claim(db), slot(db), weekRow(r, W1)])}`);   // kills_with: fw-discover-null-cap
    assert.deepStrictEqual(rec(db, ID('w')) && [rec(db, ID('w')).void, rec(db, ID('w')).free], [true, true], 'the release leaves a void record (the attempt is answered attempt_released)');
  });
  await cell('FW-ROLLOVER (Codex #811 #2): a claim+slot orphan whose week left the sellable window is RELEASED (slot, claim; the quarter back)', async (L) => {
    const db = await freeWorld();
    await book(crashAt(db, /^anuncio_bookings\//), { week: W1, free: true, booking_id: ID('v') });
    assert.ok(claim(db) && slot(db) && rec(db, ID('v')) === null, 'premise: claim + slot, no record');
    const MON = at('2026-12-07', 1);
    assert.ok(!AM.bookableWeeks(MON).includes(W1), 'premise: after the Monday rollover W1 is outside the scan');
    const r = await weeks(db, MON);
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual([claim(db), slot(db), weekRow(r, W2).free], [null, null, 'available'], `🔴 FW-ROLLOVER: ${JSON.stringify([claim(db), slot(db), weekRow(r, W2)])}`);   // kills_with: fw-rollover-skip
    assert.deepStrictEqual([rec(db, ID('v')).void, rec(db, ID('v')).free], [true, true], 'a void free record answers its stale retry');
  });
  await cell('FW-ROLLOVER-INWINDOW: a book of ANOTHER week (its discovery scans only that week) never releases an in-window repairable orphan', async (L) => {
    const db = await freeWorld();
    await book(crashAt(db, /^anuncio_bookings\//), { week: W2, free: true, booking_id: ID('u') });
    assert.ok(claim(db) && slot(db, W2), 'premise: claim + slot of W2, no record');
    assert.strictEqual((await book(db, { week: WQ1, booking_id: ID('i') }, T0 + 3 * MIN)).status, 200, 'premise: a paid book of another week, past the age gate');
    assert.ok(claim(db) && slot(db, W2), '🔴 FW-ROLLOVER-INWINDOW: the in-window orphan is kept for repair');   // kills_with: fw-rollover-scanned
    const r = await weeks(db, T0 + 4 * MIN);
    assert.deepStrictEqual([rec(db, ID('u')) && rec(db, ID('u')).state, weekRow(r, W2).free], ['reserved', 'used'], 'getAnuncioWeeks repairs it as free');
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`anuncio-free-week: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
