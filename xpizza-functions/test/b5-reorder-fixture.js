'use strict';
// B5 commit B — THE REORDER FIXTURE the customer app's «Volver a pedir r2 — B5-RO» cells read (customer-app/capp-s7a2.test.mjs).
//   node test/b5-reorder-fixture.js --out <file.json>
// One JSON, every value produced by the real code of THIS working tree — nothing typed by hand:
//   · a THIRD restaurant (neither founder: a founder's real seed source re-homed under another id) published by the real publisher
//     in each valid pair — name + count_once, id + count_once, id + qty;
//   · per pair, its served menu from the real public-menu builder, WITHOUT and WITH `extra_keys` (WITH = one extra renamed and
//     recorded by the real rename recorder, so the version carries an affected extra);
//   · per menu, the customer app's own cart → its own serializer → the real intake (resolveLines) → the real recipe writer
//     (reorder-normalize.js): the stored `reorder_items` and the v:2 price snapshot, for one dish ×2 with one extra on n = 1 and n = 2 units;
//   · row 24 (id + qty only): the quantity-capable order page's own order — dish ×2 with one extra at quantity 3;
//   · provenance: the git blob of the WORKING reorder-normalize.js and menu-pricing.js (the app's cell pins both).
// The minted dish / extra ids differ on every run; the app's cells read them from the file.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const FN = path.join(__dirname, '..'); const ROOT = path.join(FN, '..');
const { makeDb } = require('../catalog/firestore-fake');
const { publishVersion } = require('../catalog/catalog-publish');
const { buildSourceCandidate } = require('../catalog/candidate-validate');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { withCategoryNames } = require('./_formless-names');   // B12: the third restaurant has no shipped form, so it names every category
const { buildPublicMenu } = require('../catalog/public-menu');
const { createCatalogReader } = require('../catalog/catalog');
const { createPricingResolver } = require('../catalog/pricing-tables');
const CF = require('../catalog/catalog-firestore');
const FX = require('../catalog/frozen-extra-keys');
const RL = require('../catalog/resolve-lines');
const RN = require('../reorder-normalize');
const MP = require('../menu-pricing');
const { adaptMenu } = require(path.join(ROOT, 'customer-app/capp-menu.js'));
const { createCart } = require(path.join(ROOT, 'customer-app/capp-cart.js'));
const { serialize } = require(path.join(ROOT, 'customer-app/capp-serialize.js'));
const clone = (o) => JSON.parse(JSON.stringify(o));
const quiet = async (f) => { const l = console.log, w = console.warn, e = console.error; console.log = () => {}; console.warn = () => {}; console.error = () => {}; try { return await f(); } finally { console.log = l; console.warn = w; console.error = e; } };
const RID = 'tienda_c';   // a declared non-founder store of the app's own directory fixture (customer-app/fixtures/s7a2/directory.json)
const PAIRS = [['x_pizza', 'count_once'], ['la_musa', 'count_once'], ['la_musa', 'qty']];
const blob = (rel) => cp.execFileSync('git', ['hash-object', path.join(FN, rel)], { encoding: 'utf8' }).trim();

// the third restaurant, published: `renameExtraId` ⇒ that extra's display name changed and RECORDED by the real recorder
async function publish(from, model, renameExtraId) {
  const db = makeDb(); const src = withCategoryNames(clone(buildSourceFromCode(from)));
  src.restaurant_id = RID; src.extras_model = model;
  delete src.structure.badges; delete src.structure.badge_priority;   // founder-only badge fields the validator ties to a shipped form
  for (const it of src.items) { delete it.tags; if (it.display) { delete it.display.badge; delete it.display.badges; delete it.display.tags; } }
  if (renameExtraId != null) {
    const live = clone(src); const e = src.extras.find((x) => String(x.display.id) === String(renameExtraId)); assert.ok(e, 'premise: the extra to rename is in the source');
    e.display.name = `${e.display.name} Plus`;
    const r = FX.recordExtraRenames({ draft: src, live, stored: {} }); assert.ok(r.ok && r.frozen_extra_keys, 'premise: the rename was recorded');
    src.frozen_extra_keys = r.frozen_extra_keys;
  }
  const { inputs, built } = buildSourceCandidate(RID, src);
  await db.collection('restaurants').doc(RID).set({ name: 'Third', pricing_key_mode: src.key_mode, active: true });
  await publishVersion(db, RID, { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: 'b5-reorder-fixture', key_mode: built.key_mode, extras_model: built.extras_model, ...(built.frozen_extra_keys ? { frozen_extra_keys: built.frozen_extra_keys } : {}) }, { expected: { activeVersionId: null } });
  const m = await buildPublicMenu(db, RID, { known: new Set([RID]), isActive: async () => true });
  const envelope = { rid: m.rid, representation_version: m.representation_version, menu: m.body };
  const tables = await createPricingResolver({ reader: createCatalogReader({ getRestaurantDocs: (r) => CF.getRestaurantDocs(db, r) }), alarm: () => {} }).getPricingTables(RID);
  return { envelope, menu: adaptMenu(envelope), tables };
}
// the server side of one order body: the real intake, then the real recipe writer — as the order handler runs them
function written(items, tables) {
  const body = { restaurant_id: RID, items: clone(items) };
  const rl = RL.resolveLines(RID, body, tables); assert.ok(rl.ok, `premise: the intake accepts the app's own cart (${JSON.stringify(rl).slice(0, 200)})`);
  const w = RN.normalizeReorderItemsWithPrices(body.items, RID, tables);
  assert.ok(w.items.length && w.snapshot, 'premise: the writer stored a recipe and a price snapshot');
  return { reorder_items: w.items, price_snapshot: w.snapshot };
}
function pickDish(menu) {
  const dish = menu.dishes.find((x) => !x.launcher && menu.extrasFor(x.key).length >= 1 && !menu.weekendOnlyCats.has(String(x.cat)) && !menu.pickupOnlyCats.has(String(x.cat)));
  assert.ok(dish, 'premise: a dish with an extra'); return dish;
}
function casesOf(W, dishId, extraId) {
  const dish = W.menu.dishes.find((x) => String(x.id) === String(dishId)); const ex = W.menu.extrasFor(dish.key).find((e) => String(e.id) === String(extraId));
  assert.ok(dish && ex, 'premise: the dish and its extra are served');
  return [1, 2].map((n) => {
    const cart = createCart(W.menu); cart.add(dish.key, [ex.key], n); if (n < 2) cart.add(dish.key, [], 2 - n);
    const ser = serialize(cart, W.menu);
    return { n, line_qty: 2, dish: { id: dish.id, key: dish.key, name: dish.name }, extra: { id: ex.id, key: ex.key, name: ex.name, extra_key: ex.extra_key }, body_items: clone(ser.items), ...written(ser.items, W.tables) };
  });
}
// row 24: the quantity-capable order page's OWN order against this menu — the dish ×2, the extra at quantity 3
async function row24(W, dishId, extraId) {
  const cap = await import(path.join(FN, 'contract/capp/capture.mjs')); const fh = await import(path.join(ROOT, 'form-harness.mjs'));
  const { w } = await cap.boot('la-musa-orders', W.envelope); let order;
  try {
    w.chg(dishId, 1); await fh.settle(); w.chg(dishId, 1); await fh.settle();
    w.openDetailModal(dishId); await fh.settle(); w.chgDetailExtra(String(extraId), dishId, 3); await fh.settle(); w.closeDetailModal(); await fh.settle();
    assert.strictEqual(w.buildOrder(), true, 'premise: the page built an order against the third restaurant\'s menu');
    order = clone(w.eval('currentOrder'));
  } finally { fh.closeAll(); }
  const line = order.items.find((it) => (it.extras || []).some((e) => e.qty === 3));
  assert.ok(line && line.qty === 2, `premise: the page's order has the dish ×2 with the extra at quantity 3 (${JSON.stringify(order.items).slice(0, 300)})`);
  return { line_qty: 2, extra_qty: 3, body_items: clone(order.items), ...written(order.items, W.tables) };
}

async function generate() {
  const pairs = [];
  for (const [from, model] of PAIRS) {
    const plain = await quiet(() => publish(from, model, null));
    const dish = pickDish(plain.menu); const ex = plain.menu.extrasFor(dish.key)[0];
    const keyed = await quiet(() => publish(from, model, ex.id));
    assert.ok(!plain.envelope.menu.extra_keys && keyed.envelope.menu.extra_keys, 'premise: one served menu without extra_keys, one with');
    const meta = MP.pricingMetaOfTables(plain.tables); const key_mode = MP.keyModeOfTables(plain.tables);
    assert.deepStrictEqual([MP.keyModeOfTables(keyed.tables), MP.pricingMetaOfTables(keyed.tables).extras_model], [key_mode, meta.extras_model], 'premise: both menus state the same pair');
    const menus = {};
    for (const [label, W] of [['WITHOUT', plain], ['WITH', keyed]]) {
      menus[label] = { envelope: W.envelope, cases: casesOf(W, dish.id, ex.id) };
      if (model === 'qty') menus[label].row24 = await quiet(() => row24(W, dish.id, ex.id));
    }
    pairs.push({ pair: `${key_mode}+${meta.extras_model}`, key_mode, extras_model: meta.extras_model, seeded_from: from, menus });
  }
  return {
    schema: 1,
    generated_by: 'xpizza-functions/test/b5-reorder-fixture.js',
    source: { blobs: { 'xpizza-functions/reorder-normalize.js': blob('reorder-normalize.js'), 'xpizza-functions/menu-pricing.js': blob('menu-pricing.js') } },
    restaurant_id: RID,
    notes: [
      'The app sends one line per unit (quantity 1); «one dish ×2 with one extra on n units» is therefore two body lines, and the writer stores one recipe line per body line.',
      'Under count_once (both key modes) a number above the line quantity never leaves the writer; { id, qty: 3 } on a quantity-2 line is a real writer output only under id + qty (row24).',
      'No two pairs share a served envelope: each pair is its own publication (the minted ids differ); name + count_once is seeded from one founder\'s menu, the two id pairs from the other\'s.',
    ],
    pairs,
  };
}

if (require.main === module) {
  const i = process.argv.indexOf('--out'); const out = i > 0 ? process.argv[i + 1] : null;
  if (!out) { console.error('usage: node test/b5-reorder-fixture.js --out <file.json>'); process.exit(2); }
  generate().then((fx) => { const tmp = `${out}.tmp`; fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true }); fs.writeFileSync(tmp, `${JSON.stringify(fx, null, 1)}\n`); fs.renameSync(tmp, out); console.log(`b5-reorder-fixture: ${fx.pairs.length} pairs → ${out}`); })
    .catch((e) => { console.error('b5-reorder-fixture FAILED:', e && (e.stack || e.message)); process.exit(1); });
}
module.exports = { generate, PAIRS, RID };
