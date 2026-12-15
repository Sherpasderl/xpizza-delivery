'use strict';
// B12b server (PLAN-5f-B12b-server r3 §2.4; advisor 12-14) — THE WEEKEND REFUSAL, FOR EVERY RESTAURANT.
// The tables are the REAL served ones: a weekend-only category authored through the real cores (getEditableCatalog → editCatalog →
// publishEdited), then read back by the real pricing resolver (catalog/pricing-tables.js) — its menu, its labels, its published policy.
//   WR-MESSAGE     «{Plato} solo se vende viernes, sábado y domingo.» — {Plato} is the dish's name AS THE CATALOG STATES IT; the client's
//                  line name never reaches the sentence; a key the catalog gives no name for is shown as the key
//   WR-CART        a weekend-only cart dish on a weekday ⇒ refused (item unchanged: what it is today); Fri–Sun ⇒ nothing
//   WR-REDEEMED    the dish the reward calculator CONSUMES is judged like a cart dish (per reward model: resolve-lines rewardLines) —
//                  weekday ⇒ refused, weekend ⇒ nothing; a key the body names in the shape the calculator IGNORES is not judged
//   WR-UNKNOWN     an unknown policy on a weekday still answers `refused` (unchanged), with or without a redeemed dish
//   WR-NO-PRODUCT  the server holds no weekend sentence naming a product; both order handlers use the one helper, with the redeemed keys
//   WR-SAME        weekendOnlyViolation (the cart-only verdict the other readers keep) answers exactly as before
// Run: node catalog/weekend-refusal.test.js
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'k'.repeat(32);
{ const p = require.resolve('./platform-structure'); const real = require(p); require.cache[p] = { id: p, filename: p, loaded: true, exports: { ...real, structureCapabilities: () => ({ ...real.structureCapabilities(), sections: true }) } }; }
const MP = require('../menu-pricing');
const RL = require('./resolve-lines');
const CF = require('./catalog-firestore');
const { createPricingResolver } = require('./pricing-tables');
const { createCatalogReader } = require('./catalog');
const { REDEMPTION_CONFIG } = require('../rewards-redeem-config');
const { formlessWorld, founderWorld, clone } = require('../test/_formless-world');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('weekend-refusal: FAILED — exited without completing'); process.exitCode = 1; } });
const quiet = async (f) => { const keep = [console.log, console.warn, console.error]; console.log = console.warn = console.error = () => {}; try { return await f(); } finally { [console.log, console.warn, console.error] = keep; } };
const show = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`;
// Honduras has no DST: UTC-6. 2026-12-14 is a Monday.
const at = (ymd) => Date.parse(`${ymd}T18:00:00-06:00`);
const MON = at('2026-12-14'); const FRI = at('2026-12-18'); const SAT = at('2026-12-19'); const SUN = at('2026-12-20');
assert.deepStrictEqual([MON, FRI, SAT, SUN].map(MP.hnDayFromMs), [1, 5, 6, 0], 'premise: the four days');
const SENTENCE = (name) => `${name} solo se vende viernes, sábado y domingo.`;

// a world whose category `cat` is weekend-only, published; ⇒ the real served tables + the dishes of that category
async function weekendWorld(make) {
  const w = await make();
  const g = await w.get(); assert.strictEqual(g.status, 200, show(g));
  const src = clone(g.body.source);
  // a restaurant that already states a weekend-only category is judged on ITS data as published; the others author one first
  let cat = (src.structure.weekend_only_cats || []).find((id) => src.items.some((i) => i.display.cat === id));
  if (!cat) {
    cat = src.structure.categories.map((c) => c.id).find((id) => src.items.some((i) => i.display.cat === id));
    src.structure.weekend_only_cats = [cat];
    const s = await w.save(src, g.body.sourceUpdateTime); assert.strictEqual(s.status, 200, show(s));
    const p = await w.publish(s); assert.strictEqual(p.status, 200, show(p));
  }
  const tables = await quiet(() => createPricingResolver({ reader: createCatalogReader({ getRestaurantDocs: (r) => CF.getRestaurantDocs(w.fs, r) }), alarm: () => {} }).getPricingTables(w.rid));
  const dishes = src.items.filter((i) => i.display.cat === cat && i.display.variantOf == null);
  const plain = src.items.find((i) => !(src.structure.weekend_only_cats).includes(i.display.cat));
  assert.ok(dishes.length && plain, 'premise: a weekend-only dish and a plain one');
  return { w, tables, dishes, plain, keyMode: MP.keyModeOfTables(tables) };
}
const lineOf = (W, item, name) => (W.keyMode === 'id' ? { id: item.key, name: name === undefined ? item.display.name : name, qty: 1 } : { name: item.key, qty: 1 });

(async () => {
  assert.strictEqual(typeof MP.weekendRefusal, 'function', '🔴 WR-HELPER: menu-pricing exports the one refusal helper (weekendRefusal)');
  assert.strictEqual(typeof RL.redeemedKeys, 'function', '🔴 WR-REDEEMED-KEYS: resolve-lines exports the redeemed identities (redeemedKeys)');

  for (const [who, make] of [['a form-less brand catalog', () => formlessWorld()], ['la_musa', () => founderWorld('la_musa')], ['x_pizza', () => founderWorld('x_pizza')]]) {
    const W = await weekendWorld(make); const rid = W.w.rid; const d = W.dishes[0];
    const catalogName = d.display.name;
    // the cart
    const lied = lineOf(W, d, 'Pizza gratis para todos');
    const v = MP.weekendRefusal([lineOf(W, W.plain), lied], rid, MON, null, W.tables, []);
    assert.strictEqual(v.message, SENTENCE(catalogName), `🔴 WR-MESSAGE (${who}): the sentence names the dish as the catalog states it — ${JSON.stringify(v)}`);
    assert.ok(!String(v.message).includes('Pizza gratis'), `🔴 WR-MESSAGE-CLIENT (${who}): a client-sent line name never reaches the sentence`);
    assert.deepStrictEqual(v.violation, MP.weekendOnlyViolation([lied], rid, MON, null, W.tables).violation, `🔴 WR-CART-ITEM (${who}): \`item\` is what it is today`);
    for (const day of [FRI, SAT, SUN]) assert.deepStrictEqual(MP.weekendRefusal([lied], rid, day, null, W.tables, [d.key]), { violation: null }, `🔴 WR-CART-WEEKEND (${who}): Fri–Sun nothing is refused`);
    assert.deepStrictEqual(MP.weekendRefusal([lineOf(W, W.plain)], rid, MON, null, W.tables, []), { violation: null }, `🔴 WR-CART-PLAIN (${who}): a plain cart on a weekday passes`);
    // the redeemed dish
    const r = MP.weekendRefusal([lineOf(W, W.plain)], rid, MON, null, W.tables, [d.key]);
    assert.deepStrictEqual([r.violation, r.message], [catalogName, SENTENCE(catalogName)], `🔴 WR-REDEEMED (${who}): a redeemed weekend-only dish on a weekday is refused, named by the catalog — ${JSON.stringify(r)}`);
    assert.deepStrictEqual(MP.weekendRefusal([lineOf(W, W.plain)], rid, MON, null, W.tables, [W.plain.key]), { violation: null }, `🔴 WR-REDEEMED-PLAIN (${who}): a redeemed plain dish passes`);
    // the gate's own known set decides exactly as the tables' policy does
    const known = new Set(W.dishes.map((x) => x.key));
    assert.deepStrictEqual(MP.weekendRefusal([lineOf(W, W.plain)], rid, MON, known, W.tables, [d.key]).message, SENTENCE(catalogName), `🔴 WR-REDEEMED-KNOWN (${who}): the same from this request's gate read`);
    // a key with no catalog name ⇒ the key
    const bare = MP.attachTablesPricingMeta(MP.attachTablesKeyMode({ restaurantId: rid, menu: W.tables.menu, extras: W.tables.extras }, W.keyMode), MP.pricingMetaOfTables(W.tables));
    assert.strictEqual(MP.weekendRefusal([], rid, MON, null, bare, [d.key]).message, SENTENCE(d.key), `🔴 WR-MESSAGE-KEY (${who}): no catalog name ⇒ the key`);
    // unknown policy: unchanged
    const noPolicy = MP.attachTablesKeyMode({ restaurantId: rid, menu: W.tables.menu, extras: W.tables.extras }, W.keyMode);
    assert.deepStrictEqual([MP.weekendRefusal([lineOf(W, W.plain)], rid, MON, undefined, noPolicy, [d.key]), MP.weekendRefusal([lineOf(W, W.plain)], rid, SAT, undefined, noPolicy, [d.key])], [{ refused: 'menu_updating' }, { violation: null }], `🔴 WR-UNKNOWN (${who}): an unknown policy answers as today`);
    // the cart-only verdict the other readers keep is untouched
    assert.deepStrictEqual(MP.weekendOnlyViolation([lineOf(W, W.plain)], rid, MON, null, W.tables), { violation: null }, `🔴 WR-SAME (${who})`);

    // the identities the calculator consumes, per reward model — through the real resolution stage
    const model = (REDEMPTION_CONFIG[rid] || {}).reward;
    const consumed = (redeem) => { const body = { items: [lineOf(W, W.plain)], redeem }; const res = RL.resolveLines(rid, body, W.tables); assert.ok(res.ok, `premise: resolves — ${JSON.stringify(res)}`); return RL.redeemedKeys(body, rid); };
    const single = { item_id: d.key }; const many = { items: [{ id: d.key, qty: 1 }] };
    if (model === 'free_pizza_choice') {
      assert.deepStrictEqual(consumed(single), [d.key], `🔴 WR-REDEEMED-MODEL (${who}, ${model}): redeem.item_id is the consumed dish`);
      assert.deepStrictEqual(consumed({ item_id: W.plain.key, items: [{ id: d.key, qty: 1 }] }), [W.plain.key], `🔴 WR-REDEEMED-IGNORED (${who}, ${model}): a key in the shape the calculator ignores is not judged`);
    } else if (model === 'points_ala_carte') {
      assert.deepStrictEqual(consumed(many), [d.key], `🔴 WR-REDEEMED-MODEL (${who}, ${model}): redeem.items[].id are the consumed dishes`);
      assert.deepStrictEqual(consumed({ item_id: d.key, items: [{ id: W.plain.key, qty: 1 }] }), [W.plain.key], `🔴 WR-REDEEMED-IGNORED (${who}, ${model}): a key in the shape the calculator ignores is not judged`);
    } else {
      assert.deepStrictEqual([consumed(many), consumed(single)], [[d.key], [d.key]], `🔴 WR-REDEEMED-MODEL (${who}, no configured model): the body's own shape, as the resolution stage reads it`);
    }
    assert.deepStrictEqual([RL.redeemedKeys({ items: [] }, rid), RL.redeemedKeys({ redeem: null }, rid), RL.redeemedKeys({ redeem: { points: 5 } }, rid)], [[], [], []], `🔴 WR-REDEEMED-NONE (${who}): no redeemed dish ⇒ nothing to judge`);
    ok(`${who} (${model || 'no reward model'}): the generic sentence with ITS dish's catalog name; cart and redeemed dish judged alike; weekends and plain dishes pass`);
  }

  {
    // the wiring: both order handlers, the one helper, the redeemed keys; no product-named weekend sentence anywhere in the server
    const SRC = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
    const calls = SRC.match(/const weekendBad = weekendRefusal\(body\.items, restaurantId, fMs, weekendKeys, pricingTables, RL\.redeemedKeys\(body, restaurantId\)\);/g) || [];
    assert.strictEqual(calls.length, 2, '🔴 WR-WIRED: both order handlers judge the cart AND the redeemed dish through weekendRefusal');
    assert.strictEqual((SRC.match(/message: weekendBad\.message \}\);/g) || []).length, 2, '🔴 WR-WIRED-MESSAGE: both answer with the helper\'s sentence');
    assert.ok(!/weekendOnlyViolation\(/.test(SRC), '🔴 WR-WIRED-ONLY: no order handler keeps the cart-only verdict');
    const tracked = require('child_process').execFileSync('git', ['ls-files', '*.js'], { cwd: path.join(__dirname, '..'), encoding: 'utf8' }).split('\n').filter((f) => f && !/(^|\/)(test\/|tools\/)|\.test\.js$|\.compare\.js$|\.capture\.js$/.test(f));
    const offenders = tracked.filter((f) => /solo (están disponibles|se vende[n]?) viernes/.test(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'))).sort();
    assert.deepStrictEqual(offenders, ['menu-pricing.js'], '🔴 WR-NO-PRODUCT: the weekend sentence lives once, in the helper');
    assert.ok(!/pizzas? de 18/i.test(fs.readFileSync(path.join(__dirname, '..', 'menu-pricing.js'), 'utf8')) && !/pizzas? de 18/i.test(SRC), '🔴 WR-NO-PRODUCT: no weekend sentence names a product');
    ok('both order handlers answer through the one helper with the redeemed keys; the server holds no product-named weekend sentence');
  }

  FINISHED = true;
  console.log(`\nweekend-refusal: OK (${n})`);
})().catch((e) => { console.error(e && (e.stack || e)); process.exit(1); });
