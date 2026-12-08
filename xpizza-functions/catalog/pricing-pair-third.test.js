'use strict';
// B5 (PLAN-5f-B5-pricing-keying r4 §2, §3, §8) — A THIRD RESTAURANT, neither founder, in each valid pair. Its menu is a founder's real
// seed re-homed under another id (minus the founder-only badge fields the validator ties to a shipped form), published by the real
// publisher and read back by the real public menu, pricing resolver and gate reader; its carts come from the real app serializer and
// — for a quantity-2 extra — the real quantity-capable order page booted against ITS menu.
//   name + count_once   the data-driven result equals what today's code computes, whole;
//   id + count_once     prices equal; the ONE difference is the stored recipe's option field: today's code writes the id inside
//                       the field called `name` (the app's reader matches `name` by NAME, so the option would be lost) — the
//                       pair writes { id, qty }, the form the reader matches by ID;
//   id + qty            also prices a quantity-2 extra twice, which today's code (it knows no third restaurant) does once: the
//                       comparison says so, and the preflight's «equals today» refuses it — commit A never serves it silently.
// Run: node catalog/pricing-pair-third.test.js
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const { makeDb } = require('./firestore-fake');
const { publishVersion } = require('./catalog-publish');
const { buildSourceCandidate } = require('./candidate-validate');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { buildPublicMenu } = require('./public-menu');
const { createCatalogReader } = require('./catalog');
const { createPricingResolver } = require('./pricing-tables');
const CF = require('./catalog-firestore');
const SH = require('../pricing-shadow');
const MP = require('../menu-pricing');
const { adaptMenu } = require(path.join(ROOT, 'customer-app/capp-menu.js'));
const { createCart } = require(path.join(ROOT, 'customer-app/capp-cart.js'));
const { serialize } = require(path.join(ROOT, 'customer-app/capp-serialize.js'));
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('pricing-pair-third: FAILED — exited without completing'); process.exitCode = 1; } });
const quiet = async (f) => { const l = console.log, w = console.warn, e = console.error; console.log = () => {}; console.warn = () => {}; console.error = () => {}; try { return await f(); } finally { console.log = l; console.warn = w; console.error = e; } };
const clone = (o) => JSON.parse(JSON.stringify(o));
const RID = 'tb_third';
const WEEKDAY = Date.UTC(2026, 11, 9, 20);

async function third(from, model) {
  const fs = makeDb(); const src = clone(buildSourceFromCode(from));
  src.restaurant_id = RID; src.extras_model = model; src.structure.weekend_policy = { authored: true };
  delete src.structure.badges; delete src.structure.badge_priority; for (const it of src.items) { delete it.tags; if (it.display) { delete it.display.badge; delete it.display.badges; delete it.display.tags; } }
  const { inputs, built } = buildSourceCandidate(RID, src);
  await fs.collection('restaurants').doc(RID).set({ name: 'Third', pricing_key_mode: src.key_mode, pricing_extras_model: model, active: true });
  await quiet(() => publishVersion(fs, RID, { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: 'third', key_mode: built.key_mode, extras_model: built.extras_model }, { expected: { activeVersionId: null } }));
  const m = await quiet(() => buildPublicMenu(fs, RID, { known: new Set([RID]), isActive: async () => true }));
  const env = { rid: m.rid, representation_version: m.representation_version, menu: m.body }; const menu = adaptMenu(env);
  const tables = await quiet(() => createPricingResolver({ reader: createCatalogReader({ getRestaurantDocs: (r) => CF.getRestaurantDocs(fs, r) }), alarm: () => {} }).getPricingTables(RID));
  const dish = menu.dishes.find((x) => !x.launcher && menu.extrasFor(x.key).length >= 1 && !menu.weekendOnlyCats.has(String(x.cat)) && !menu.pickupOnlyCats.has(String(x.cat)));
  assert.ok(dish, 'premise: a dish with an extra');
  const cart = createCart(menu); cart.add(dish.key, [menu.extrasFor(dish.key)[0].key], 2); const ser = serialize(cart, menu);
  const body = { restaurant_id: RID, order_id: 'third_1', items: clone(ser.items), items_text: ser.items_text };
  return { env, menu, tables, dish, body, pair: { key_mode: src.key_mode, extras_model: model } };
}
const input = (W, body) => ({ restaurantId: RID, tables: W.tables, captured: SH.captureBody(body), fulfillmentMs: WEEKDAY, gates: null });
const sides = (W, body) => quiet(async () => { const nt = SH.newTablesOf(W.tables); return { nt, o: SH.pricedResultOf('old', input(W, body), W.tables, null), nn: SH.pricedResultOf('new', input(W, body), nt.tables, nt.pair) }; });
const PARTS = ['resolution', 'lines', 'total', 'summary', 'weekend', 'recipe', 'recipe_prices', 'alloc', 'cart'];
const differing = (o, nn) => PARTS.filter((p) => SH.firstDiff(o[p], nn[p]));

(async () => {
  // ── name + count_once ──
  {
    const W = await third('x_pizza', 'count_once');
    assert.deepStrictEqual([MP.keyModeOfTables(W.tables), MP.pricingMetaOfTables(W.tables).extras_model], ['name', 'count_once'], 'premise: the third\'s tables carry ITS pair, from its version');
    const { nt, o, nn } = await sides(W, W.body);
    assert.deepStrictEqual(nt.pair, W.pair, '🔴 THIRD-PAIR name + count_once: the pair resolves from the version');
    assert.deepStrictEqual(differing(o, nn), [], '🔴 THIRD-NAME-COUNT: the data-driven result equals today\'s, whole');
    assert.deepStrictEqual(await quiet(async () => SH.compareRequest(input(W, W.body))), { outcome: 'equal' }, '🔴 THIRD-NAME-COUNT: the comparison is equal');
    assert.ok(nn.recipe[0].options.every((op) => typeof op.name === 'string' && Number.isInteger(op.count) && op.id === undefined), `🔴 THIRD-RECIPE-NAME: a name-keyed recipe option is { name, count } (${JSON.stringify(nn.recipe[0])})`);
    ok('name + count_once: equal whole; the stored recipe is { name, count }');
  }
  // ── id + count_once ──
  let ID;
  {
    const W = ID = await third('la_musa', 'count_once');
    const { nt, o, nn } = await sides(W, W.body);
    assert.deepStrictEqual(nt.pair, { key_mode: 'id', extras_model: 'count_once' }, '🔴 THIRD-PAIR id + count_once');
    assert.deepStrictEqual(differing(o, nn), ['recipe'], '🔴 THIRD-ID-COUNT: prices, lines, total, summary, ledger lines and the fingerprint cart are equal — only the stored recipe\'s form differs');
    const ex = W.menu.extrasFor(W.dish.key)[0];
    assert.ok(o.recipe[0].options.every((op) => typeof op.name === 'string' && op.id === undefined) && o.recipe[0].options[0].name === String(ex.id), `premise (the defect): today's code writes the extra's ID inside the field called name (${JSON.stringify(o.recipe[0].options)})`);
    assert.deepStrictEqual(nn.recipe[0].options, [{ id: String(ex.id), qty: 1 }], `🔴 THIRD-RECIPE-ID: under an id key mode the option is { id, qty } — the form the app's reader matches by ID (${JSON.stringify(nn.recipe[0].options)})`);
    assert.ok(nn.recipe.every((l) => l.options.every((op) => op.name === undefined && Number.isInteger(op.qty))), '🔴 THIRD-RECIPE-ID: never an id in a field called name');
    assert.deepStrictEqual(nn.recipe_prices, o.recipe_prices, '🔴 THIRD-RECIPE-PRICES: the price snapshot is keyed the same either way');
    const r = await quiet(async () => SH.compareRequest(input(W, W.body)));
    assert.deepStrictEqual([r.outcome, /^recipe\[0\]\.options\[0\]\./.test(r.path)], ['mismatch', true], `🔴 THIRD-ID-COUNT: the comparison names the recipe option (${JSON.stringify(r)})`);
    ok('id + count_once: every price output equal; the recipe option is { id, qty } instead of an id in `name`');
  }
  // ── id + qty, with a quantity-2 extra from the real quantity-capable page booted against the THIRD's menu ──
  {
    const W = await third('la_musa', 'qty');
    const cap = await import(path.join(ROOT, 'xpizza-functions/contract/capp/capture.mjs')); const fh = await import(path.join(ROOT, 'form-harness.mjs'));
    let formBody;
    { const { w } = await quiet(() => cap.boot('la-musa-orders', W.env));
      try { const ex = W.menu.extrasFor(W.dish.key)[0];
        w.chg(W.dish.id, 1); await fh.settle(); w.openDetailModal(W.dish.id); await fh.settle(); w.chgDetailExtra(String(ex.id), W.dish.id, 2); await fh.settle(); w.closeDetailModal(); await fh.settle();
        assert.strictEqual(w.buildOrder(), true, 'premise: the page built an order against the third restaurant\'s menu');
        formBody = clone(w.eval('currentOrder'));
      } finally { fh.closeAll(); } }
    assert.ok(formBody.items.some((it) => (it.extras || []).some((e) => e.qty === 2)), 'premise: the page\'s own order carries an extra at quantity 2');
    const body = { ...formBody, restaurant_id: RID, order_id: 'third_q2' };
    const { nt, o, nn } = await sides(W, body);
    assert.deepStrictEqual(nt.pair, { key_mode: 'id', extras_model: 'qty' }, '🔴 THIRD-PAIR id + qty');
    const xl = nn.lines.find((l) => l.extras.length); const xo = o.lines.find((l) => l.extras.length);
    assert.deepStrictEqual([xl.extras[0].n, xo.extras[0].n], [2, 1], '🔴 THIRD-ID-QTY: the data prices the extra at its quantity; today\'s code, which knows no third restaurant, once');
    assert.strictEqual(nn.total - o.total, xl.extras[0].price * xl.qty, `🔴 THIRD-ID-QTY: the totals differ by exactly one more of that extra per dish (${o.total} → ${nn.total})`);
    const r = await quiet(async () => SH.compareRequest(input(W, body)));
    assert.strictEqual(r.outcome, 'mismatch', `🔴 THIRD-ID-QTY: commit A's comparison reports it (${JSON.stringify(r)})`);
    // …and the release gate refuses it: the pair is not what prices this restaurant today
    const PF = require('../tools/pricing-pair-preflight');
    const row = PF.assess(RID, { profile: { active: true, pricing_key_mode: 'id', pricing_extras_model: 'qty' }, source: null, record: { key_mode: 'id', extras_model: 'qty', weekend_policy: { authored: true, keys: [] } }, snapshot: null, mirror: null, activeVersionId: 'v1' },
      { key_mode: MP.effectiveKeyMode(RID, 'id'), extras_model: MP.extrasModelInForce(RID, null) });
    assert.deepStrictEqual([row.resolves, row.equals_today, row.gate_flip], ['version', false, false], '🔴 THIRD-ID-QTY-GATE: the preflight\'s «equals today» refuses a pair today\'s code does not price');
    // the same quantity-2 order under id + count_once: charged once, recipe { id, qty }
    const c = await sides(ID, { ...formBody, restaurant_id: RID, order_id: 'third_q2c' });
    assert.deepStrictEqual(differing(c.o, c.nn), ['recipe'], '🔴 THIRD-ID-COUNT-QTY2: a quantity-2 body under count_once is charged once by both — only the recipe\'s form differs');
    assert.ok(c.nn.recipe.every((l) => l.options.every((op) => typeof op.id === 'string' && op.name === undefined)), '🔴 THIRD-RECIPE-ID: { id, qty } for the form\'s body too');
    ok('id + qty: a real quantity-2 order is priced at its quantity by the data, once by today\'s code — reported by the comparison and refused by the release gate');
  }
  FINISHED = true;
  console.log(`\npricing-pair-third: OK (${n})`);
})().catch((e) => { console.error('pricing-pair-third FAILED:', e && (e.stack || e.message)); process.exit(1); });
