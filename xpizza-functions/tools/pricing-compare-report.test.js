'use strict';
// B5 — the evidence report (tools/pricing-compare-report.js). Its input is what the REAL recorder (pricing-shadow.js) logs —
// every event below is emitted by begin() around a real resolveLines on a real published menu and a real app cart, then
// wrapped as the log export wraps it. The gate's arithmetic is pinned at each threshold.   Run: node tools/pricing-compare-report.test.js
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const { makeDb } = require('../catalog/firestore-fake');
const { publishVersion } = require('../catalog/catalog-publish');
const { buildSourceCandidate } = require('../catalog/candidate-validate');
const { buildSourceFromCode } = require('./seed-source-store');
const { buildPublicMenu } = require('../catalog/public-menu');
const { createCatalogReader } = require('../catalog/catalog');
const { createPricingResolver } = require('../catalog/pricing-tables');
const CF = require('../catalog/catalog-firestore');
const RL = require('../catalog/resolve-lines');
const SH = require('../pricing-shadow');
const R = require('./pricing-compare-report');
const { adaptMenu } = require(path.join(ROOT, 'customer-app/capp-menu.js'));
const { createCart } = require(path.join(ROOT, 'customer-app/capp-cart.js'));
const { serialize } = require(path.join(ROOT, 'customer-app/capp-serialize.js'));
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('pricing-compare-report: FAILED — exited without completing'); process.exitCode = 1; } });
const quiet = async (f) => { const l = console.log, w = console.warn; console.log = () => {}; console.warn = () => {}; try { return await f(); } finally { console.log = l; console.warn = w; } };

async function world(rid, migrated) {
  const fs = makeDb(); const src = buildSourceFromCode(rid);
  if (migrated) { src.extras_model = rid === 'la_musa' ? 'qty' : 'count_once'; src.structure.weekend_policy = { authored: true }; }
  const { inputs, built } = buildSourceCandidate(rid, src);
  await fs.collection('restaurants').doc(rid).set({ name: rid, pricing_key_mode: src.key_mode, active: true });
  await quiet(() => publishVersion(fs, rid, { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: 'r', key_mode: built.key_mode, ...(built.extras_model ? { extras_model: built.extras_model } : {}) }, { expected: { activeVersionId: null } }));
  const m = await quiet(() => buildPublicMenu(fs, rid, { known: new Set([rid]), isActive: async () => true }));
  const menu = adaptMenu({ rid: m.rid, representation_version: m.representation_version, menu: m.body });
  const tables = await quiet(() => createPricingResolver({ reader: createCatalogReader({ getRestaurantDocs: (r) => CF.getRestaurantDocs(fs, r) }), alarm: () => {} }).getPricingTables(rid));
  const plainDish = menu.dishes.find((d) => !d.launcher && !menu.weekendOnlyCats.has(String(d.cat)) && !menu.pickupOnlyCats.has(String(d.cat)));
  const conf = menu.dishes.find((d) => !d.launcher && menu.extrasFor(d.key).length >= 1 && !menu.weekendOnlyCats.has(String(d.cat)) && !menu.pickupOnlyCats.has(String(d.cat)));
  const cart = (withExtras) => { const c = createCart(menu); if (withExtras) c.add(conf.key, [menu.extrasFor(conf.key)[0].key], 1); else c.inc(plainDish.key); return serialize(c, menu); };
  return { rid, tables, cart };
}
// one REAL recorder event, as the log export carries it
function eventOf(W, { orderId, extras = false, placement = true, recipe = false, endpoint = 'createOrder', status = 200, answer = { ok: true }, at = '2026-12-12T15:00:00Z', tables = W.tables }) {
  const ser = W.cart(extras); const body = { restaurant_id: W.rid, order_id: orderId, items: ser.items, items_text: ser.items_text };
  const lines = []; const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json() { return this; } };
  const rec = SH.begin(res, { endpoint, restaurantId: W.rid, body, tables, log: (name, json) => lines.push(`${name} ${json}`) });
  RL.resolveLines(W.rid, body, tables);
  if (recipe) rec.set({ recipeStored: true }); if (placement) rec.mark('placement');
  res.status(status).json(answer);
  assert.strictEqual(lines.length, 1, 'premise: the recorder logged one line');
  return { timestamp: at, textPayload: lines[0], resource: { type: 'cloud_run_revision' } };
}

(async () => {
  const X = await world('x_pizza', true); const L = await world('la_musa', true); const XPRE = await world('x_pizza', false);
  const sum = (entries, o = {}) => R.summarize(entries, { rids: ['x_pizza'], ...o });
  // 200 distinct placements: 20 with extras of which 10 stored a recipe
  const base = [];
  // …spanning EXACTLY three days: one at T0, one at T0 + 3 d, the rest in between
  const T0 = Date.parse('2026-12-10T15:00:00Z'); const DAY = 86400000; const iso = (ms) => new Date(ms).toISOString();
  const atOf = (i) => iso(i === 100 ? T0 : i === 150 ? T0 + 3 * DAY : T0 + DAY);
  for (let i = 0; i < 200; i += 1) base.push(await quiet(async () => eventOf(X, { orderId: `o_${i}`, extras: i < 20, recipe: i < 10 || i >= 100, at: atOf(i) })));
  {
    const s = sum(base);
    assert.deepStrictEqual([s.rids.x_pizza.placements, s.rids.x_pizza.with_extras, s.rids.x_pizza.with_recipe_extras, s.rids.x_pizza.pass, s.pass], [200, 20, 10, true, true], `🔴 REPORT-GATE-MET: exactly the minimums pass (${JSON.stringify(s.rids.x_pizza)})`);
    { const s199 = sum(base.slice(0, 199)).rids.x_pizza;   // drop one WITHOUT extras: only the placement count falls short
      assert.deepStrictEqual([s199.placements, s199.with_extras, s199.with_recipe_extras, s199.pass], [199, 20, 10, false], '🔴 REPORT-MIN-PLACEMENTS: 199 distinct placements do not pass'); }
    assert.strictEqual(sum(base.slice(0, 19).concat(base.slice(20), [await quiet(async () => eventOf(X, { orderId: 'o_x1' }))])).pass, false, '🔴 REPORT-MIN-EXTRAS: 19 with extras do not pass');
    assert.strictEqual(sum(base.slice(0, 9).concat(base.slice(10), [await quiet(async () => eventOf(X, { orderId: 'o_x2', extras: true }))])).pass, false, '🔴 REPORT-MIN-RECIPE: 9 with a recipe and extras do not pass (a recipe on an order WITHOUT extras does not count)');
    // Codex #738 P2-8 — the observation WINDOW: the counted placements must span ≥ 3 days, first to last
    assert.strictEqual(s.rids.x_pizza.span_ms, 3 * DAY, 'premise: the base spans exactly three days');
    { const burst = sum(base.map((e) => ({ ...e, timestamp: iso(T0) }))).rids.x_pizza;
      assert.deepStrictEqual([burst.placements, burst.with_extras, burst.with_recipe_extras, burst.span_ms, burst.pass], [200, 20, 10, 0, false], '🔴 REPORT-SPAN: every minimum met at ONE timestamp is not the gate');
      const short = sum(base.map((e, i) => (i === 150 ? { ...e, timestamp: iso(T0 + 3 * DAY - 1) } : e))).rids.x_pizza;
      assert.deepStrictEqual([short.placements, short.pass], [200, false], '🔴 REPORT-SPAN: one millisecond short of three days does not pass');
      // only the COUNTED placements make the window: a quote or a refusal far away never widens it (a replay is its own class — REPORT-DISTINCT)
      const far = iso(T0 - 9 * DAY);
      const widened = sum(base.map((e) => ({ ...e, timestamp: iso(T0) })).concat([await quiet(async () => eventOf(X, { orderId: 'o_wq', endpoint: 'quoteOrder', placement: false, at: far })), await quiet(async () => eventOf(X, { orderId: 'o_wr', placement: false, status: 400, answer: { ok: false }, at: far }))])).rids.x_pizza;
      assert.deepStrictEqual([widened.span_ms, widened.pass], [0, false], '🔴 REPORT-SPAN-COUNTED-ONLY: events that are not counted placements never widen the window');
      const noTs = sum(base.map(({ timestamp: _t, ...e }) => e)).rids.x_pizza;
      assert.deepStrictEqual([noTs.placements, noTs.span_ms, noTs.pass], [200, 0, false], '🔴 REPORT-SPAN: placements with no timestamp prove no window');
      assert.ok(/window those placements span \(days\) +3\.0 \/ 3/.test(R.describe('x_pizza', s.rids.x_pizza)) && /span \(days\) +0\.0 \/ 3/.test(R.describe('x_pizza', burst)), '🔴 REPORT-SPAN: the window is printed'); }
    ok('the gate passes at exactly 200 distinct placements / 20 with extras / 10 with a recipe and extras over exactly three days, and fails one short of each — a burst, a window 1 ms short, uncounted events far away and missing timestamps all fail');
  }
  {
    // the same order twice is one; a replay, a quote and a refusal never count
    const dup = base.slice(1).concat([base[5], base[6], await quiet(async () => eventOf(X, { orderId: 'o_0', placement: false })), await quiet(async () => eventOf(X, { orderId: 'o_q', endpoint: 'quoteOrder', placement: false })), await quiet(async () => eventOf(X, { orderId: 'o_r', placement: false, status: 400, answer: { ok: false } }))]);
    const s = sum(dup);
    assert.deepStrictEqual([s.rids.x_pizza.placements, s.pass], [199, false], '🔴 REPORT-DISTINCT: a repeated order id counts once; a replay of a missing order, a quote and a refusal add nothing');
    // one mismatch in ANY class fails it
    for (const [label, e] of [['a placement', await quiet(async () => eventOf(XPRE, { orderId: 'o_m1' }))], ['a quote', await quiet(async () => eventOf(XPRE, { orderId: 'o_m2', endpoint: 'quoteOrder', placement: false }))], ['a refusal', await quiet(async () => eventOf(XPRE, { orderId: 'o_m3', placement: false, status: 400, answer: { ok: false } }))], ['a replay', await quiet(async () => eventOf(XPRE, { orderId: 'o_m4', placement: false }))]]) {
      const r = sum(base.concat([e]));
      assert.deepStrictEqual([r.pass, Object.values(r.rids.x_pizza.mismatch).reduce((a, b) => a + b, 0)], [false, 1], `🔴 REPORT-ZERO-MISMATCH: one mismatch on ${label} fails the gate`);
    }
    // failed / skipped are counted and shown, never pass / fail by themselves
    const bad = Object.create(X.tables, { restaurantId: { value: 'x_pizza', enumerable: true }, extras: { value: X.tables.extras, enumerable: true }, menu: { get() { throw new Error('boom'); }, enumerable: true } });
    const failedEvt = (() => { const lines = []; const res = { statusCode: 200, status() { return this; }, json() { return this; } }; const ser = X.cart(false); const body = { restaurant_id: 'x_pizza', order_id: 'o_f', items: ser.items, items_text: ser.items_text };
      SH.begin(res, { endpoint: 'quoteOrder', restaurantId: 'x_pizza', body, tables: bad, log: (nm, j) => lines.push(`${nm} ${j}`) }); SH.captureAt(body); res.json({ ok: true }); return { timestamp: '2026-12-11T15:00:00Z', textPayload: lines[0] }; })();
    const r = sum(base.concat([failedEvt]));
    assert.deepStrictEqual([r.pass, r.rids.x_pizza.failed.quote, r.rids.x_pizza.to_explain], [true, 1, 1], '🔴 REPORT-FAILED-SHOWN: a failed comparison is counted for a person to explain; it neither passes nor fails the gate');
    ok('distinct order ids; replays, quotes and refusals never count; one mismatch in any class fails; failed / skipped are surfaced');
  }
  {
    // per restaurant: every named one must pass; another restaurant's events never help
    const s = R.summarize(base.concat([await quiet(async () => eventOf(L, { orderId: 'l_1', extras: true, recipe: true }))]), { rids: ['x_pizza', 'la_musa'] });
    assert.deepStrictEqual([s.rids.x_pizza.pass, s.rids.la_musa.pass, s.rids.la_musa.placements, s.pass], [true, false, 1, false], '🔴 REPORT-PER-RESTAURANT: the gate is per restaurant and every named one must meet it');
    assert.strictEqual(R.summarize(base, { rids: [] }).pass, false, '🔴 REPORT-NO-RID: no restaurant named is never a pass');
    // --since: entries before the window (or with no timestamp) are outside it
    const early = base.map((e, i) => (i < 50 ? { ...e, timestamp: '2026-12-01T00:00:00Z' } : e));
    const w = sum(early, { sinceMs: Date.parse('2026-12-10T00:00:00Z') });
    assert.deepStrictEqual([w.rids.x_pizza.placements, w.before_since, w.pass], [150, 50, false], '🔴 REPORT-SINCE: only the window counts');
    assert.strictEqual(sum(base.map(({ timestamp: _t, ...e }) => e), { sinceMs: 1 }).rids.x_pizza.placements, 0, '🔴 REPORT-SINCE: an entry with no timestamp is never inside a window');
    // input forms + junk
    const asLines = base.map((e) => JSON.stringify(e)).join('\n'); const asArray = JSON.stringify(base);
    assert.strictEqual(sum(R.parseExport(asLines)).rids.x_pizza.placements, 200); assert.strictEqual(sum(R.parseExport(asArray)).rids.x_pizza.placements, 200);
    const junk = sum(base.concat(['not a log line', { textPayload: 'pricing_mode_compare {broken' }, { textPayload: 'pricing_mode_compare {"rid":"x_pizza","class":"nope","outcome":"equal"}' }, { textPayload: 'other_event {"rid":"x_pizza"}' }, null]));
    assert.deepStrictEqual([junk.rids.x_pizza.placements, junk.unparsed], [200, 5], '🔴 REPORT-JUNK: malformed entries are counted as unparsed, never as evidence');
    const text = R.describe('x_pizza', sum(base).rids.x_pizza);
    assert.ok(/MEETS the gate/.test(text) && /200 \/ 200/.test(text) && !/o_1\b/.test(text), '🔴 REPORT-COUNTS-ONLY: the output is counts; no order id is printed');
    ok('per-restaurant gate, the --since window, both export forms, junk ignored, counts-only output');
  }
  FINISHED = true;
  console.log(`\npricing-compare-report: OK (${n})`);
})().catch((e) => { console.error('pricing-compare-report FAILED:', e && (e.stack || e.message)); process.exit(1); });
