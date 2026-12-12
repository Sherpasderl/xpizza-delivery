// Portal «Anuncio» — the FREE week (PLAN-merit-rewards-r4 §2.5 / §3, portal-ui acceptance criteria), the non-drawing half: anuncio-logic.js
// + api.js anuncioBookRaw, against 3a's REAL cores at the pinned M1 ref, over 3a's own free-week world (anuncio-free-week.test.js): the
// real roster / marketing config / ratings pipeline, merit/current as the REAL merit nightly wrote it, platform_config/merit through its
// REAL Sherpa-admin writer. Every server reply is the real core's.
// FW_REF is 3a's Anuncio-delta tip 692f1eb08 (eligibility thresholds + paused_heavy; descends from M1 FINAL 5cb409b8f, Codex #812).
// Run: node --test xpizza-portal/anuncio-freeweek.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as AL from './anuncio-logic.js';
import { getAnuncioWeeksRaw, anuncioBookRaw, getMarketingRaw } from './api.js';
import { s4Snapshot } from './real-backend.mjs';

export const FW_REF = '692f1eb08';
const rq = s4Snapshot(FW_REF);
const AM = rq('./marketing/anuncio-model');
const A = rq('./marketing/anuncio-core');
const { getMarketingCore } = rq('./marketing/offers-core');
const SEED = rq('./test/_merit-seed');
const { at, OWNER, verifyIdToken, world, rated, produce } = rq('./test/_anuncio-world');
const { setMeritConfigCore } = rq('./merit/config-admin');

// ── the booking id: the portal's copy is the server's (rule 4: a synced copy, pinned here) ───────────────────────────────────────
test('bookingIdOf: the portal copy gives the SAME id as the server\'s AM.bookingIdOf (the 3 r4 §2.5 vectors + 400 random), every id the server\'s BOOKING_ID_RE', () => {
  const vectors = [[[...Array(12).keys()], 'b_abcdefghijkl'], [Array(12).fill(0xff), 'b_777777777777'],
    [[0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x3f, 0x40, 0x7f, 0x80, 0xe0], 'b_234567a7a7aa']];
  for (const [bytes, want] of vectors) {
    const u = Uint8Array.from(bytes);
    assert.equal(AM.bookingIdOf(u), want, 'premise: the server vector');
    assert.equal(AL.bookingIdOf(u), want, '🔴 the portal copy');
  }
  for (let i = 0; i < 400; i += 1) {
    const u = crypto.getRandomValues(new Uint8Array(12));
    const id = AL.bookingIdOf(u);
    assert.equal(id, AM.bookingIdOf(u));
    assert.match(id, AM.BOOKING_ID_RE);
  }
  const ids = new Set(Array.from({ length: 50 }, () => AL.newBookingId()));
  assert.equal(ids.size, 50, 'newBookingId draws 12 fresh random bytes each time');
  for (const id of ids) assert.match(id, AM.BOOKING_ID_RE);
});

// ── the real world ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const T0 = at('2026-12-02', 12);                  // Wed 2 Dec 2026, noon HN: sellable W2026-12-07 … (Q4 → Q1)
const W1 = 'W2026-12-07'; const W2 = 'W2026-12-14';
const RID = 'tb_sur';
let MERIT = null;
async function meritDoc() {
  if (!MERIT) { const w = await SEED.world(); await SEED.nightly(w, SEED.hn(2026, 12, 2, 5, 30)); MERIT = JSON.parse(JSON.stringify(w.rtdb.get(`merit/current/${SEED.RID}`))); }
  return MERIT;
}
// 3a's freeWorld (anuncio-free-week.test.js), the same real writers: an eligible tb_sur with the real nightly's Cumbre doc + the config
async function freeWorld({ doc = true } = {}) {
  const db = await world();
  await rated(db, RID, '2026-11-20', Array(11).fill(5)); await produce(db, RID, at('2026-11-21', 4.5));
  await rated(db, 'zt_uno', '2026-11-20', Array(11).fill(5)); await produce(db, 'zt_uno', at('2026-11-21', 4.5));
  db.set(`restaurants/${RID}/identity/onboarded_at`, '2026-10-01');
  if (doc) { const d = await meritDoc(); assert.equal(d.level, 'cumbre', 'premise: the nightly published Cumbre'); db.set(`merit/current/${RID}`, d); }
  db.set('platform_admins/uAdmin', true);
  const cfg = SEED.APPROVED;
  const r = await setMeritConfigCore({ db, verifyIdToken: async () => ({ uid: 'uAdmin' }) },
    { method: 'POST', body: { expected_version: cfg.version - 1, config: cfg }, get: (h) => (h.toLowerCase() === 'authorization' ? 'Bearer a' : undefined) });
  assert.equal(r.status, 200, `premise: merit config ${JSON.stringify(r.body)}`);
  return db;
}
const CORES = { getAnuncioWeeks: A.getAnuncioWeeksCore, anuncioBook: A.anuncioBookCore, getMarketing: getMarketingCore };
// the portal's request, unchanged, into the real core; `drop` loses the NEXT answer of a function after the core ran (a lost ack)
function wire(db) {
  const calls = []; const drop = new Set();
  globalThis.fetch = async (url, opts) => {
    const u = new URL(String(url)); const fn = u.pathname.split('/').pop();
    const body = opts && typeof opts.body === 'string' ? JSON.parse(opts.body) : undefined;
    const auth = opts.headers && opts.headers.Authorization;
    calls.push({ fn, body });
    const out = await CORES[fn]({ db, verifyIdToken, now: () => T0 }, { method: opts.method, query: Object.fromEntries(u.searchParams), body, get: (h) => (h === 'authorization' ? auth : undefined) });
    if (drop.has(fn)) { drop.delete(fn); throw new TypeError('Failed to fetch'); }
    const text = JSON.stringify(out.body);
    return { status: out.status, ok: out.status >= 200 && out.status < 300, json: async () => JSON.parse(text) };
  };
  const token = async () => `t-${OWNER}`;
  return {
    calls, drop,
    weeks: () => getAnuncioWeeksRaw({ rid: RID, token }),
    book: (attempt) => anuncioBookRaw({ rid: RID, week: attempt.week, free: attempt.free, bookingId: attempt.booking_id, token }),
    marketing: () => getMarketingRaw({ rid: RID, token }),
  };
}
const settleFree = (api, attempt) => AL.settleFreeBook(attempt, () => api.book(attempt), () => api.weeks(), () => api.marketing(), T0);

test('[REAL M1] the weeks read: each week carries its quarter and the server\'s free state; the free week is offered ONLY on a bookable week whose free is available', async () => {
  const api = wire(await freeWorld());
  const m = AL.weeksModel(await api.weeks());
  assert.equal(m.kind, 'ok');
  const w1 = m.weeks.find((w) => w.week === W1);
  assert.deepEqual([w1.quarter, w1.free, w1.bookable, w1.offerFree, w1.freeRetry], ['2026-Q4', 'available', true, true, false]);
  assert.ok(m.weeks.some((w) => w.quarter === '2027-Q1'), 'premise: the sellable window crosses into Q1');
});

test('[REAL M1] a free booking: ONE id per action, the body { rid, week, free: true, booking_id }; saved with that id, L 0 + comp; the paid body stays { rid, week }', async () => {
  const db = await freeWorld();
  const api = wire(db);
  const attempt = AL.freeAttempt(W1);
  assert.match(attempt.booking_id, AM.BOOKING_ID_RE);
  const out = await settleFree(api, attempt);
  assert.equal(out.outcome, 'saved', JSON.stringify(out));
  assert.equal(out.booking.id, attempt.booking_id, '🔴 the server stored OUR id');
  assert.deepEqual(api.calls.filter((c) => c.fn === 'anuncioBook').map((c) => c.body), [{ rid: RID, week: W1, free: true, booking_id: attempt.booking_id }]);
  const list = AL.bookingsView((await api.marketing()).body, T0);
  const k = list.find((x) => x.id === attempt.booking_id);
  assert.deepEqual([k.price_cents, k.free, k.comp_quarter], [0, true, '2026-Q4'], '🔴 L 0 shown as free (never null), its quarter');
  const paid = []; globalThis.fetch = async (u, o) => { paid.push(JSON.parse(o.body)); return { status: 503, ok: false, json: async () => ({ error: 'x' }) }; };
  await anuncioBookRaw({ rid: RID, week: W2, token: async () => 't' });
  assert.deepEqual(paid, [{ rid: RID, week: W2 }], '🔴 rule 27: the paid body is today\'s bytes');
});

test('[REAL M1] a LOST ack: the answer never arrives ⇒ the SAME id is re-sent and the server replays the same booking (ONE record, ONE claim)', async () => {
  const db = await freeWorld();
  const api = wire(db);
  const attempt = AL.freeAttempt(W1);
  api.drop.add('anuncioBook');
  const out = await settleFree(api, attempt);
  assert.equal(out.outcome, 'saved', JSON.stringify(out));
  const sent = api.calls.filter((c) => c.fn === 'anuncioBook').map((c) => c.body.booking_id);
  assert.deepEqual(sent, [attempt.booking_id, attempt.booking_id], '🔴 re-sent verbatim, never a new id');
  assert.equal(Object.keys(db.get(`anuncio_bookings/${RID}`) || {}).length, 1, 'one record');
});

test('[REAL M1] the readback matches by id AND intent: after a free week, the week shows used; a paid recovery never takes the free booking as its own', async () => {
  const db = await freeWorld();
  const api = wire(db);
  const a = AL.freeAttempt(W1);
  assert.equal((await settleFree(api, a)).outcome, 'saved');
  const g = (await api.marketing()).body;
  assert.equal(AL.classifyBookRecovery({ week: W1, free: true, booking_id: a.booking_id }, null, g, T0).outcome, 'saved', 'id + intent ⇒ saved');
  assert.equal(AL.classifyBookRecovery({ week: W1 }, null, g, T0).outcome, 'unknown', '🔴 a PAID attempt never settles on a free booking');
  assert.equal(AL.classifyBookRecovery({ week: W1, free: true, booking_id: AL.newBookingId() }, null, g, T0).outcome, 'unknown', 'another id ⇒ not ours');
  const w2 = AL.weeksModel(await api.weeks()).weeks.find((w) => w.week === W2);
  assert.deepEqual([w2.free, w2.offerFree], ['used', false]);
});

test('[REAL M1] refusals: free_week_used {quarter}, free_week_not_entitled, intent_mismatch {booking_id, free}, a changed week on a retry ⇒ invalid booking_id', async () => {
  const db = await freeWorld();
  const api = wire(db);
  const first = AL.freeAttempt(W1);
  assert.equal((await settleFree(api, first)).outcome, 'saved');
  const used = await settleFree(api, AL.freeAttempt(W2));
  assert.deepEqual([used.outcome, used.code, used.quarter], ['refused', 'free_used', '2026-Q4']);
  // the same id + week WITHOUT free (its stored intent is free) ⇒ 409 intent_mismatch { booking_id, free: true }, nothing written
  // (3a's fix at M1 FINAL); the portal reads it as a refusal carrying the id and the STORED intent
  const before = JSON.stringify(db.get(`anuncio_bookings/${RID}`));
  const raw = await A.anuncioBookCore({ db, verifyIdToken, now: () => T0 }, { method: 'POST', body: { rid: RID, week: W1, booking_id: first.booking_id }, get: (h) => (h === 'authorization' ? `Bearer t-${OWNER}` : undefined) });
  const mism = AL.classifyBook({ week: W1 }, { status: raw.status, body: raw.body });
  assert.deepEqual([mism.outcome, mism.code, mism.booking_id, mism.free], ['refused', 'intent_mismatch', first.booking_id, true]);
  assert.equal(JSON.stringify(db.get(`anuncio_bookings/${RID}`)), before, 'nothing written');
  // a retry of that id with a CHANGED week ⇒ 400 bad_request field booking_id
  const moved = await AL.settleFreeBook({ ...first, week: W2 }, () => api.book({ ...first, week: W2 }), null, null, T0);
  assert.deepEqual([moved.outcome, moved.code, moved.field], ['refused', 'invalid', 'booking_id']);
  const api2 = wire(await freeWorld({ doc: false }));
  const ne = AL.weeksModel(await api2.weeks()).weeks.find((w) => w.week === W1);
  assert.deepEqual([ne.free, ne.offerFree], ['not_entitled', false]);
  const r = await settleFree(api2, AL.freeAttempt(W1));
  assert.deepEqual([r.outcome, r.code], ['refused', 'free_not_entitled']);
});

// ── the shapes the real world cannot produce on demand (a fresh read decides; never a guess) ─────────────────────────────────
const W = (x) => ({ week: W1, starts_at: 1, cancel_until: 2, state: 'free', ...x });
const weeksRes = (ws) => ({ status: 200, body: { ok: true, price_cents: 45000, eligibility: { eligible: true, reasons: [], rating: 4.8, rating_count: 20 }, weeks: ws } });
test('weeks: unknown / pending ⇒ the retry state, never an offer and never a paid fallback; an unexpected value ⇒ unknown; no field (an older server) ⇒ no free UI', () => {
  const m = AL.weeksModel(weeksRes([W({ free: 'unknown', quarter: '2026-Q4' }), W({ week: 'W2026-12-14', free: 'pending', quarter: '2026-Q4' }),
    W({ week: 'W2026-12-21', free: 'gift', quarter: '2026-Q4' }), W({ week: 'W2026-12-28' }), W({ week: 'W2027-01-04', free: 'available', quarter: 'Q1' })]));
  assert.deepEqual(m.weeks.map((w) => [w.free, w.offerFree, w.freeRetry, w.bookable]),
    [['unknown', false, true, true], ['pending', false, true, true], ['unknown', false, true, true], [null, false, false, true], ['available', true, false, true]]);
  assert.equal(m.weeks[4].quarter, null, 'a malformed quarter is never shown');
  const notBookable = AL.weeksModel(weeksRes([W({ state: 'taken', free: 'available', quarter: '2026-Q4' })])).weeks[0];
  assert.equal(notBookable.offerFree, false, 'the free week needs a bookable week');
});
test('bookings: L 0 is a price ONLY with a merit_free_week comp; a 0 without comp (or a malformed comp) stays unreadable (null), never «free»', () => {
  const g = (b) => ({ ok: true, switches: {}, bookings: [{ id: 'b_abcdefghijkl', week: W1, status: 'reserved', cancel_deadline: 9, hidden_days: [], ...b }] });
  const v = (b) => AL.bookingsView(g(b), 0)[0];
  assert.deepEqual([v({ price_cents: 0, comp: { kind: 'merit_free_week', quarter: '2026-Q4' } }).price_cents, v({ price_cents: 0, comp: { kind: 'merit_free_week', quarter: '2026-Q4' } }).free], [0, true]);
  assert.deepEqual([v({ price_cents: 0 }).price_cents, v({ price_cents: 0 }).free], [null, false]);
  assert.deepEqual([v({ price_cents: 0, comp: { kind: 'other', quarter: '2026-Q4' } }).price_cents, v({ price_cents: 45000, comp: { kind: 'merit_free_week', quarter: '2026-Q4' } }).free], [null, false]);
  assert.deepEqual([v({ price_cents: 45000 }).price_cents, v({ price_cents: 45000 }).free], [45000, false], 'a paid booking unchanged');
});
test('free settle: a 503 is re-sent ONCE with the same id; still unknown ⇒ the readback by id AND intent; a failed readback stays unknown', async () => {
  const a = AL.freeAttempt(W1); const sent = [];
  const r503 = { status: 503, body: { error: 'unavailable' } };
  const out = await AL.settleFreeBook(a, async () => { sent.push(a.booking_id); return r503; }, async () => ({ status: 200, body: {} }), async () => ({ status: 500, body: {} }), 0);
  assert.deepEqual([out.outcome, sent.length, new Set(sent).size], ['unknown', 2, 1]);
  const g = { ok: true, switches: {}, bookings: [{ id: a.booking_id, week: W1, status: 'reserved', cancel_deadline: 9, hidden_days: [], price_cents: 0, comp: { kind: 'merit_free_week', quarter: '2026-Q4' } }] };
  const out2 = await AL.settleFreeBook(a, async () => r503, async () => ({ status: 200, body: {} }), async () => ({ status: 200, body: g }), 0);
  assert.equal(out2.outcome, 'saved');
  const refusedNoResend = []; await AL.settleFreeBook(a, async () => { refusedNoResend.push(1); return { status: 409, body: { error: 'free_week_used', quarter: '2026-Q4', free: true } }; }, null, null, 0);
  assert.equal(refusedNoResend.length, 1, 'a refusal is final: never re-sent');
});
test('refusal codes: attempt_cancelled / attempt_released ⇒ attempt_ended (with its id); intent_mismatch keeps booking_id + free; free_week_used keeps a shape-checked quarter', () => {
  const r = (b, s = 409) => AL.refusalOf(s, b);
  assert.deepEqual([r({ error: 'attempt_cancelled', booking_id: 'b_abcdefghijkl' }).code, r({ error: 'attempt_cancelled', booking_id: 'b_abcdefghijkl' }).booking_id], ['attempt_ended', 'b_abcdefghijkl']);
  assert.equal(r({ error: 'attempt_released', booking_id: 'b_abcdefghijkl' }).code, 'attempt_ended');
  assert.deepEqual([r({ error: 'intent_mismatch', booking_id: 'b_abcdefghijkl', free: true }).code, r({ error: 'intent_mismatch', booking_id: 'b_abcdefghijkl', free: true }).free], ['intent_mismatch', true]);
  assert.deepEqual([r({ error: 'free_week_used', quarter: '2026-Q4' }).quarter, r({ error: 'free_week_used', quarter: 'x' }).quarter], ['2026-Q4', null]);
  assert.equal(r({ error: 'free_week_not_entitled' }).code, 'free_not_entitled');
  assert.deepEqual([r({ error: 'bad_request', field: 'booking_id' }, 400).code, r({ error: 'bad_request', field: 'booking_id' }, 400).field], ['invalid', 'booking_id']);
});
test('a FREE success is positive proof only: OUR id, the stored intent free: true, L 0 with its comp — anything less stays unknown', () => {
  const a = AL.freeAttempt(W1);
  const ok = (k, x = {}) => ({ status: 200, body: { ok: true, free: true, booking: { id: a.booking_id, week: W1, state: 'reserved', price_cents: 0, comp: { kind: 'merit_free_week', quarter: '2026-Q4' }, ...k }, ...x } });
  assert.equal(AL.classifyBook(a, ok({})).outcome, 'saved');
  assert.equal(AL.classifyBook(a, ok({ id: AL.newBookingId() })).outcome, 'unknown', '🔴 another id is not our booking');
  assert.equal(AL.classifyBook(a, ok({}, { free: undefined })).outcome, 'unknown', 'no stored free intent');
  assert.equal(AL.classifyBook(a, ok({ comp: undefined })).outcome, 'unknown', 'no comp');
  assert.equal(AL.classifyBook(a, ok({ price_cents: 45000 })).outcome, 'unknown', 'a priced booking');
});
test('a PAID success never carries the free intent: an answer with free: true or a comp stays unknown (a fresh read decides)', () => {
  const k = { id: 'b_abcdefghijkl', week: W1, state: 'reserved', price_cents: 45000 };
  const ok = (b, x = {}) => ({ status: 200, body: { ok: true, booking: { ...k, ...b }, ...x } });
  assert.equal(AL.classifyBook({ week: W1 }, ok({})).outcome, 'saved', 'today\'s paid answer');
  assert.equal(AL.classifyBook({ week: W1 }, ok({}, { free: true })).outcome, 'unknown', '🔴 a free-intent answer');
  assert.equal(AL.classifyBook({ week: W1 }, ok({ price_cents: 0, comp: { kind: 'merit_free_week', quarter: '2026-Q4' } })).outcome, 'unknown', '🔴 a comp booking');
});

// ── the words the screens draw (MOCKUP-portal-marketing v5 + the free-week mockup, owner-approved; NBSP where the mockups put it) ─
const N = ' ';
test('words: the week as a range and as a span (same month / across months / across the year), the cancel deadline, the quarter by its months', () => {
  assert.equal(AL.weekRange('W2026-12-21'), `Lun${N}21 – Dom${N}27${N}dic`);
  assert.equal(AL.weekRange('W2026-12-28'), `Lun${N}28${N}dic – Dom${N}3${N}ene`);
  assert.equal(AL.weekRange('W2026-11-30'), `Lun${N}30${N}nov – Dom${N}6${N}dic`);
  assert.equal(AL.weekSpan('W2026-12-21'), `del 21 al 27${N}dic`);
  assert.equal(AL.weekSpan('W2026-12-28'), `del 28${N}dic al 3${N}ene`);
  assert.equal(AL.weekStart('W2027-01-18'), `18${N}ene`, 'the cap message\'s {fecha}: the Monday with its month (delta D5b «desde la semana del 18 ene»)');
  assert.equal(AL.weekStart('W2026-12-28'), `28${N}dic`);
  assert.equal(AL.weekStart('W2026-12-22'), null);
  assert.equal(AL.weekShort('W2026-12-21'), `21–27${N}dic`, 'the list\'s «Semana» cell (v5 «16–22 nov»)');
  assert.equal(AL.weekShort('W2026-12-28'), `28${N}dic–3${N}ene`);
  assert.equal(AL.weekShort('x'), null);
  assert.equal(AL.deadlineDate(Date.UTC(2026, 11, 21, 5, 59, 59, 999)), `dom${N}20${N}dic`, 'the menu line «Cancelar reserva · sin costo hasta el dom 15 nov» (v5)');
  assert.equal(AL.deadlineDate(-1), null);
  assert.equal(AL.weekRange('bad'), null);
  assert.equal(AL.weekSpan('W2026-02-30'), null, 'not a real Monday');
  assert.equal(AL.weekRange('W2026-12-22'), null, 'a Tuesday is not a week id');
  const sun = Date.UTC(2026, 11, 21, 5, 59, 59, 999);   // Sun 20 Dec 23:59:59.999 HN
  assert.equal(AL.deadlineWord(sun), `dom${N}20${N}dic a las${N}23:59`);
  assert.equal(AL.deadlineWord('x'), null);
  assert.deepEqual(['2026-Q1', '2026-Q2', '2026-Q3', '2026-Q4', 'x'].map((q) => AL.quarterMonths(q)), [`enero${N}a${N}marzo`, `abril${N}a${N}junio`, `julio${N}a${N}septiembre`, `octubre${N}a${N}diciembre`, null]);
});

// ── the delta's Requisitos copy names Sherpa's thresholds: they come ONLY from the server (owner-approved delta, flag 1; 3a 692f1eb08) ──
test('[REAL 692f1eb08] eligibility carries the server\'s thresholds verbatim (the SAME config the server judged with); paused_heavy is a known reason; a malformed / absent thresholds is null — never a default', async () => {
  const api = wire(await freeWorld());
  const res = await api.weeks();
  const served = res.body.eligibility.thresholds;
  assert.ok(served && typeof served.rating_min === 'number' && Number.isSafeInteger(served.min_ratings) && typeof served.paused_max_h_30d === 'number', `premise: the real core serves thresholds ${JSON.stringify(served)}`);
  const m = AL.weeksModel(res);
  assert.deepEqual(m.eligibility.thresholds, served, '🔴 the portal shows the server\'s numbers, nothing else');
  const v = (e) => AL.eligibilityView(e);
  const t = { rating_min: 4.5, min_ratings: 10, paused_max_h_30d: 4 };
  assert.deepEqual(v({ eligible: false, rating: 4.8, rating_count: 40, reasons: ['paused_heavy'], thresholds: t }), { state: 'not_eligible', reasons: ['paused_heavy'], rating: 4.8, rating_count: 40, thresholds: t }, '🔴 paused_heavy is the server\'s reason, rendered');
  assert.equal(v({ eligible: false, rating: 4.3, rating_count: 40, reasons: ['rating_below', 'paused_heavy'], thresholds: t }).state, 'not_eligible', 'two reasons at once (delta D3b card 5)');
  for (const bad of [null, undefined, {}, { ...t, rating_min: '4.5' }, { ...t, rating_min: 0 }, { ...t, rating_min: 5.5 }, { ...t, min_ratings: 2.5 }, { ...t, min_ratings: -1 }, { ...t, paused_max_h_30d: 0 }, { ...t, paused_max_h_30d: NaN }]) {
    assert.equal(v({ eligible: true, rating: 4.8, rating_count: 40, reasons: [], thresholds: bad }).thresholds, null, `malformed thresholds ${JSON.stringify(bad)} ⇒ null`);
  }
  assert.equal(v({ eligible: false, rating: 4.8, rating_count: 40, reasons: ['some_new_reason'], thresholds: t }).state, 'unavailable', 'a reason this portal does not know is still «No disponible»');
});
