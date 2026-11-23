'use strict';
// MERIT (PLAN-merit-server-r0 B, C, the level rules; §7 targets OWNER-APPROVED 11-13) — the config validator, paused-while-open over the
// REAL order_control event shape (tools/order-control-core.js txnCallback) and the REAL opening-hours predicate, and the level evaluation
// at every §7 boundary. Run: node merit/merit-core.test.js
const assert = require('assert');
const CFG = require('./config');
const P = require('./paused');
const LV = require('./levels');
const OCC = require('../tools/order-control-core');
let n = 0; const fails = [];
function cell(label, fn) { try { fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const clone = (o) => JSON.parse(JSON.stringify(o));

// §7, in the config's units (seconds)
const APPROVED = { version: 1, levels: ['base', 'ascenso', 'cumbre'], min_ratings: 10, cumbre_needs_ratings: true,
  targets: { ascenso: { orders_min: 30, rating_min: 4.2, accept: { p90_s: 600 }, paused_max_s: 4 * 3600 },
             cumbre: { orders_min: 30, rating_min: 4.5, accept: { median_s: 120, p90_s: 300 }, paused_max_s: 2 * 3600 } },
  benefits: { ascenso: { badge: false, app_section: false, ranking_signal: true, priority_support: false, free_anuncio_week: false }, cumbre: { badge: true, app_section: true, ranking_signal: true, priority_support: true, free_anuncio_week: true } } };

// HN time (UTC-6, fixed): a local wall-clock instant
const hn = (y, mo, d, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h + 6, mi);
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const HOURS = Object.fromEntries(DAYS.map((k) => [k, k === 'mon' ? { open: false } : { open: true, start: '11:00', end: '21:00' }]));
// the REAL event writer: txnCallback over an order_control node, one transition at a time (pause / resume / timed pause)
function log(steps) {
  let node = null; let v = 0;
  for (const [at, to] of steps) { node = OCC.txnCallback({ expectedVersion: v, to, opId: `op${v + 1}`, actor: 'Ana', principal: 'owner', reason: 'r', timestamp: at })(node); v += 1; }
  return node.events;
}

cell('MC-CONFIG: the §7 config validates; every malformed or laxer-than-Ascenso Cumbre is refused; absent ⇒ null', (L) => {
  assert.deepStrictEqual(CFG.validate(APPROVED), { ok: true, cfg: APPROVED }, L);
  const bad = [
    (c) => { c.version = 0; }, (c) => { c.levels = ['ascenso', 'base', 'cumbre']; }, (c) => { c.min_ratings = 0; }, (c) => { delete c.cumbre_needs_ratings; },
    (c) => { c.targets.ascenso.accept.median_s = 300; }, (c) => { delete c.targets.cumbre.accept.median_s; }, (c) => { c.targets.cumbre.rating_min = 4.0; },
    (c) => { c.targets.cumbre.paused_max_s = 5 * 3600; }, (c) => { c.targets.ascenso.rating_min = 6; }, (c) => { c.extra = 1; }, (c) => { c.targets.ascenso.x = 1; },
    (c) => { delete c.benefits; }, (c) => { c.benefits.ascenso.badge = 'yes'; }, (c) => { delete c.benefits.cumbre.badge; }, (c) => { c.benefits.cumbre.copy = true; },
  ];
  for (const [i, f] of bad.entries()) { const c = clone(APPROVED); f(c); assert.strictEqual(CFG.validate(c).ok, false, `${L}: case ${i}`); }
  assert.strictEqual(CFG.validate(null).ok, false, L);
});
cell('MC-PAUSED: open minutes inside pauses, from the REAL event log — across closing, a closed day, a timed pause, a resume, an open-ended pause', (L) => {
  const from = hn(2026, 11, 1); const to = hn(2026, 12, 1);   // November 2026 (Nov 2 and 9 are Mondays: closed)
  // a pause 20:30 → resumed next day 11:30: open minutes = 20:30–21:00 + 11:00–11:30 = 60 min
  assert.strictEqual(P.pausedOpenSeconds({ events: log([[hn(2026, 11, 4, 20, 30), { paused: true }], [hn(2026, 11, 5, 11, 30), { paused: false }]]), hours: HOURS, from, to }), 3600, `${L}: across closing`);
  // a pause all of Monday Nov 9 (closed) ⇒ 0
  assert.strictEqual(P.pausedOpenSeconds({ events: log([[hn(2026, 11, 9, 0), { paused: true }], [hn(2026, 11, 10, 0), { paused: false }]]), hours: HOURS, from, to }), 0, `${L}: closed day`);
  // a TIMED pause 12:00 for 90 min (no resume event): until ends it ⇒ 90 min
  assert.strictEqual(P.pausedOpenSeconds({ events: log([[hn(2026, 11, 4, 12), { paused: true, until: hn(2026, 11, 4, 13, 30) }]]), hours: HOURS, from, to }), 90 * 60, `${L}: timed pause`);
  // an open-ended pause from Sun Nov 29 20:00 runs to the window end: 20:00–21:00 that day, then Mon Nov 30 is closed ⇒ 60 min
  assert.strictEqual(P.pausedOpenSeconds({ events: log([[hn(2026, 11, 29, 20), { paused: true }]]), hours: HOURS, from, to }), 3600, `${L}: open-ended`);
  // a pause before the window is clipped: Oct 31 20:00 → Nov 1 12:00 counts Nov 1 11:00–12:00 only
  assert.strictEqual(P.pausedOpenSeconds({ events: log([[hn(2026, 10, 31, 20), { paused: true }], [hn(2026, 11, 1, 12), { paused: false }]]), hours: HOURS, from, to }), 3600, `${L}: clipped`);
});
cell('MC-LEVELS: every §7 boundary — 30 orders, p90 600 s / 300 s, median 120 s, 4.2 / 4.5, 9 vs 10 ratings, 4 h / 2 h, a missing source', (L) => {
  const samples = (med, p90) => { const s = Array(10).fill(med); s[8] = p90; s[9] = p90 + 1000; return { samples: s }; };   // nearest-rank: median = s[4], p90 = s[8]
  const base = { orders: 30, rating: { sum: 46, count: 10 }, accept: samples(120, 300), paused_s: 7200 };
  assert.strictEqual(LV.evaluate(base, APPROVED).level, 'cumbre', `${L}: every Cumbre bound exactly met`);
  assert.strictEqual(LV.evaluate({ ...base, orders: 29 }, APPROVED).level, 'base', `${L}: 29 orders`);
  assert.strictEqual(LV.evaluate({ ...base, accept: samples(121, 300) }, APPROVED).level, 'ascenso', `${L}: median 121 s`);
  assert.strictEqual(LV.evaluate({ ...base, accept: samples(120, 301) }, APPROVED).level, 'ascenso', `${L}: p90 301 s`);
  assert.strictEqual(LV.evaluate({ ...base, accept: samples(120, 600) }, APPROVED).level, 'ascenso', `${L}: p90 600 s (Ascenso exactly)`);
  assert.strictEqual(LV.evaluate({ ...base, accept: samples(120, 601) }, APPROVED).level, 'base', `${L}: p90 601 s`);
  // the rating compared is the 1-decimal average the public badge shows (public_stats rating_avg), so the badge and the level agree
  assert.strictEqual(LV.evaluate({ ...base, rating: { sum: 44.9, count: 10 } }, APPROVED).level, 'cumbre', `${L}: 4.49 shows as 4.5`);
  assert.strictEqual(LV.evaluate({ ...base, rating: { sum: 44, count: 10 } }, APPROVED).level, 'ascenso', `${L}: 4.4`);
  assert.strictEqual(LV.evaluate({ ...base, rating: { sum: 41.9, count: 10 } }, APPROVED).level, 'ascenso', `${L}: 4.19 shows as 4.2`);
  assert.strictEqual(LV.evaluate({ ...base, rating: { sum: 41, count: 10 } }, APPROVED).level, 'base', `${L}: 4.1 with 10 ratings blocks Ascenso`);
  assert.strictEqual(LV.evaluate({ ...base, rating: { sum: 45, count: 9 } }, APPROVED).level, 'ascenso', `${L}: 9 ratings — Ascenso, never Cumbre`);
  assert.strictEqual(LV.evaluate({ ...base, rating: null }, APPROVED).level, 'ascenso', `${L}: no rating source — Ascenso only`);
  assert.strictEqual(LV.evaluate({ ...base, paused_s: 7201 }, APPROVED).level, 'ascenso', `${L}: 2 h + 1 s`);
  assert.strictEqual(LV.evaluate({ ...base, paused_s: 14401 }, APPROVED).level, 'base', `${L}: 4 h + 1 s`);
  assert.strictEqual(LV.evaluate({ ...base, accept: null }, APPROVED).level, 'base', `${L}: no accept facts ⇒ never met`);
});
cell('MC-SHAPE: the portal-pinned objective shape — ids in order, units, the accept target object, statuses, next (keep at Cumbre)', (L) => {
  const s = (med, p90) => { const a = Array(10).fill(med); a[8] = p90; a[9] = p90; return { samples: a }; };
  const c = LV.evaluate({ orders: 31, rating: { sum: 47, count: 10 }, accept: s(60, 200), paused_s: 0 }, APPROVED);
  assert.deepStrictEqual(c.objectives.map((o) => o.id), ['orders', 'rating', 'accept', 'paused'], L);
  assert.deepStrictEqual(c.objectives[2], { id: 'accept', value: 200, secondary: 60, target: { p90_s: 300, median_s: 120 }, status: 'met' }, `${L}: accept`);
  assert.deepStrictEqual(c.objectives[1], { id: 'rating', value: 4.7, secondary: 10, target: 4.5, status: 'met' }, `${L}: rating`);
  assert.deepStrictEqual(c.next, { level: 'cumbre', met: 4, of: 4, keep: true }, `${L}: keep at Cumbre`);
  const b = LV.evaluate({ orders: 3, rating: { sum: 9, count: 2 }, accept: null, paused_s: null }, APPROVED);
  assert.deepStrictEqual(b.objectives.map((o) => [o.id, o.status, o.target]), [['orders', 'pending', 30], ['rating', 'insufficient', 4.2], ['accept', 'no_data', { p90_s: 600 }], ['paused', 'no_data', 14400]], `${L}: base vs Ascenso's targets`);
  assert.deepStrictEqual(b.next, { level: 'ascenso', met: 0, of: 4 }, L);
});

// r5 fix 4: a pause that STARTED before the window is carried in — the nightly hands pausedOpenSeconds the WHOLE event log (never
// pre-filtered to P); «zero» means no paused ∩ open overlap within P, not «no events inside P»
cell('MR-PAUSE-CARRYIN: a pause from Oct 31 evening resumed Nov 1 at noon counts Nov 1 11:00–12:00 (the log is never filtered to P)', (L) => {
  const events = log([[hn(2026, 10, 31, 20), { paused: true }], [hn(2026, 11, 1, 12), { paused: false }]]);
  const from = hn(2026, 11, 1); const to = hn(2026, 12, 1);
  assert.strictEqual(P.pausedOpenSeconds({ events, hours: HOURS, from, to }), 3600, `🔴 MR-PAUSE-CARRYIN: ${L}`);
  const insideP = Object.fromEntries(Object.entries(events).filter(([, e]) => e.at >= from && e.at < to));
  assert.strictEqual(P.pausedOpenSeconds({ events: insideP, hours: HOURS, from, to }), 0, `🔴 MR-PAUSE-CARRYIN: premise — a log filtered to P loses the carry-in`);
});
// r4 §C2 / advisor 11-23: a missing (no_data) or insufficient rating never pulls a level down by itself — it never blocks Ascenso; it
// withholds Cumbre only while cumbre_needs_ratings (the owner's rule)
cell('MR-RATING-NODATA: orders + accept + paused met with rating no_data ⇒ Ascenso (never Base); Cumbre only when ratings are not required', (L) => {
  const facts = { orders: 40, rating: null, accept: { samples: Array(20).fill(60) }, paused_s: 0 };
  assert.strictEqual(LV.evaluate(facts, APPROVED).level, 'ascenso', `🔴 MR-RATING-NODATA: ${L}`);
  assert.strictEqual(LV.evaluate({ ...facts, rating: { sum: 20, count: 5 } }, APPROVED).level, 'ascenso', `🔴 MR-RATING-NODATA: insufficient ratings`);
  assert.strictEqual(LV.evaluate(facts, { ...APPROVED, cumbre_needs_ratings: false }).level, 'cumbre', `🔴 MR-RATING-NODATA: ratings not required ⇒ Cumbre`);
});

if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
console.log(`merit-core: OK (${n})`);
