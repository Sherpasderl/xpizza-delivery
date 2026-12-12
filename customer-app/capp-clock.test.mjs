// C-8 Part A (BUILD-capp-C8-r4 §3A + the advisor's 12-11 addendum) — the ONE server clock behind «Cierra en N min».
// Units on the pure module: the sample rule (a fresh directory 200's server_now only; a 304, Age > 0, RTT < 20 ms or > 10 s never),
// the offset (server_now − the round trip's midpoint, both wall clock), its persistence ({ v:1, offset_ms, sampled_at }, 24 h), the
// device-clock change inside one document (base = wall − monotonic moved > 2 s ⇒ dropped in memory AND storage), a genuinely new
// document reading the persisted offset at its first call, and soonMinutes (31 / 30 / 20 / 1 / 0, the founder's 10:00 p.m. at 8:40).
// The shell / boot wiring is exercised in capp-s7a2 / capp-boot / capp-ui through the REAL directory fixture (gen-directory.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = dirname(fileURLToPath(import.meta.url));
const K = require('./capp-clock.js');
// the REAL server_now the directory handler laid on the fixture's complete 200 (gen-directory.mjs at the D-9 tip)
const FX = JSON.parse(readFileSync(join(HERE, 'fixtures/s7a2/directory.json'), 'utf8'));
const BODY = FX.scenarios.complete.body, S = BODY.server_now;
const MIN = 60000, H = 60 * MIN;

function memStorage(init = {}) { const m = new Map(Object.entries(init)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; }
// one document: wall clock `w.t`, monotonic `w.p` (performance.now since this document's origin); time passing moves both
function world(t, storage = memStorage()) { const w = { t, p: 0 }; const clock = K.createServerClock({ storage, now: () => w.t, perf: () => w.p }); return { w, clock, storage, pass: (ms) => { w.t += ms; w.p += ms; } }; }
const ok = (over = {}) => ({ status: 200, body: BODY, ...over });

test('C8A-1 premise: the fixture body is the real handler\'s, server_now an integer ms and the LAST key; the 304 / 503 carry none', () => {
  assert.ok(Number.isSafeInteger(S) && S > 0, 'server_now: integer ms');
  assert.equal(Object.keys(BODY).at(-1), 'server_now', 'the last top-level key (D-9)');
  assert.ok(!FX.scenarios.not_modified.body, 'a 304 has no body');
  assert.ok(!('server_now' in (FX.scenarios.unavailable_503.body || {})), 'a 503 has no clock');
});

test('C8A-2 the offset: server_now − the midpoint of a fresh 200\'s round trip; a device 10 min fast does not move the server time', () => {
  const W = world(S + 10 * MIN - 60);   // the device runs 10 min fast
  assert.equal(W.clock.serverNow(), null, 'no sample yet ⇒ no server time');
  assert.equal(W.clock.sample(ok(), W.w.t, W.w.t + 120), true, '🔴 a fresh 200 is taken');
  assert.equal(W.clock.serverNow(), W.w.t - 10 * MIN, '🔴 offset = server_now − (sent + recv) / 2');
  W.pass(25 * MIN);
  assert.equal(W.clock.serverNow(), W.w.t - 10 * MIN, 'time passing keeps the offset');
});

test('C8A-3 never sampled: a 304, a non-200, no/odd server_now, Age > 0, RTT < 20 ms, RTT > 10 s; the bounds 20 ms and 10 s are taken', () => {
  const cases = [
    ['304', { status: 304, body: undefined }, 100], ['503', { status: 503, body: FX.scenarios.unavailable_503.body }, 100],
    ['no server_now', { body: { ...BODY, server_now: undefined } }, 100], ['string', { body: { ...BODY, server_now: String(S) } }, 100],
    ['fraction', { body: { ...BODY, server_now: S + 0.5 } }, 100], ['zero', { body: { ...BODY, server_now: 0 } }, 100],
    ['Age 3', { age: 3 }, 100], ['RTT 19 ms', {}, 19], ['RTT 10 001 ms', {}, 10001],
  ];
  for (const [name, over, rtt] of cases) {
    const W = world(S);
    assert.equal(W.clock.sample(ok(over), W.w.t, W.w.t + rtt), false, `🔴 ${name}: not taken`);
    assert.equal(W.clock.serverNow(), null, `${name}: still no server time`);
    assert.equal(W.storage.m.size, 0, `${name}: nothing persisted`);
  }
  for (const rtt of [20, 10000]) { const W = world(S); assert.equal(W.clock.sample(ok({ age: 0 }), W.w.t, W.w.t + rtt), true, `🔴 RTT ${rtt} ms (Age 0) is taken`); }
});

test('C8A-4 persisted { v:1, offset_ms, sampled_at }; a NEW document (performance back at 0) reads it at its first call; > 24 h ⇒ dropped', () => {
  const st = memStorage(), A = world(S - 60, st);
  A.clock.sample(ok(), A.w.t, A.w.t + 120);
  const rec = JSON.parse(st.getItem(K.KEY));
  assert.deepEqual(Object.keys(rec).sort(), ['offset_ms', 'sampled_at', 'v'], 'the persisted shape (no monotonic value)');
  assert.equal(rec.v, 1);
  const B = world(A.w.t + 3 * H, st);   // a reload 3 h later: a fresh time origin (p = 0), the wall clock continuing
  assert.equal(B.clock.serverNow(), B.w.t, '🔴 the new document shows the server time at its first call');
  const C = world(A.w.t + 120 + 24 * H + 1, st);
  assert.equal(C.clock.serverNow(), null, '🔴 older than 24 h ⇒ not used');
  assert.equal(st.getItem(K.KEY), null, 'and dropped from storage');
  const D = world(A.w.t - 10 * MIN, memStorage({ [K.KEY]: st.m.get(K.KEY) || JSON.stringify(rec) }));
  assert.equal(D.clock.serverNow(), null, 'sampled «in the future» (the wall clock moved back while closed) ⇒ not used');
  for (const bad of ['{', JSON.stringify({ v: 2, offset_ms: 0, sampled_at: S }), JSON.stringify({ v: 1, offset_ms: 'x', sampled_at: S })]) {
    const E = world(S, memStorage({ [K.KEY]: bad }));
    assert.equal(E.clock.serverNow(), null, `unreadable record ${bad} ⇒ none`);
  }
});

test('C8A-5 a device-clock change inside the document (wall moved, monotonic not, > 2 s) drops the offset in memory AND storage', () => {
  const W = world(S - 60);
  W.clock.sample(ok(), W.w.t, W.w.t + 120);
  W.w.t += 2000; assert.ok(W.clock.serverNow() !== null, 'a 2 s drift is not a change');
  W.w.t += 1; assert.equal(W.clock.serverNow(), null, '🔴 > 2 s ⇒ the offset is dropped');
  assert.equal(W.storage.getItem(K.KEY), null, '🔴 and dropped in storage');
  assert.equal(W.clock.sample(ok(), W.w.t, W.w.t + 120), true, 'a fresh sample restores it');
  assert.ok(W.clock.serverNow() !== null);
});

test('C8A-6 soonMinutes: 31 ⇒ none, 30 / 20 / 1 ⇒ N (rounded up), 0 ⇒ none (closed); a closed day, before opening, unreadable hours ⇒ none', () => {
  const hours = [null, [12, 0, 21, 45], [12, 0, 21, 45], [12, 0, 21, 45], [12, 0, 21, 45], [12, 0, 22, 0], null];   // Sun..Sat
  const tue = (h, m, s = 0) => new Date(2026, 9, 20, h, m, s).getTime();   // Tuesday 2026-10-20 (device-local, as capp-ui reads hours)
  assert.equal(K.soonMinutes(hours, tue(21, 14)), null, '🔴 31 min ⇒ the clock time stays');
  assert.equal(K.soonMinutes(hours, tue(21, 14, 59)), null, '30 min 1 s rounds UP to 31 ⇒ still the clock time');
  assert.equal(K.soonMinutes(hours, tue(21, 15)), 30, '🔴 30 min ⇒ «Cierra en 30 min»');
  assert.equal(K.soonMinutes(hours, tue(21, 25)), 20);
  assert.equal(K.soonMinutes(hours, tue(21, 44, 30)), 1, '🔴 under a minute ⇒ «Cierra en 1 min» (never 0)');
  assert.equal(K.soonMinutes(hours, tue(21, 45)), null, '🔴 at 0 ⇒ none (the closed state)');
  assert.equal(K.soonMinutes(hours, tue(11, 50)), null, 'before opening ⇒ none');
  assert.equal(K.soonMinutes(hours, new Date(2026, 9, 18, 21, 30).getTime()), null, 'a closed day (Sunday) ⇒ none');
  assert.equal(K.soonMinutes(hours, new Date(2026, 9, 23, 20, 40).getTime()), null, 'the founder closing at 10:00 p.m. keeps its clock time at 8:40');
  assert.equal(K.soonMinutes(null, tue(21, 25)), null, 'no hours ⇒ none');
  assert.equal(K.soonMinutes(hours, null), null, 'no server time ⇒ none');
});
