'use strict';
// B12 (PLAN-5f-B12-deformed-builder r0 D-4, r1 §1 / §8) — THE LIVE BUILD TAKES EVERYTHING IT NEEDS AS INPUT.
// catalog/catalog-build.js knows no restaurant: no order form to read, no price table, no extras table, no list of which
// optional fields a restaurant carries. Each is handed in or the build refuses — for a restaurant that ships a form exactly
// as for one that does not. Inputs come from the real seeding tool and the real source → build-inputs step.
// Run: node catalog/catalog-build.test.js
const assert = require('node:assert');
const CB = require('./catalog-build');
const { buildSourceFromCode, seededRestaurantIds } = require('../tools/seed-source-store');
const { sourceToBuildInputs } = require('./source-store');
const V = require('./renderer-vocabulary');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const clone = (v) => JSON.parse(JSON.stringify(v));
const inputsOf = (rid) => { const i = sourceToBuildInputs(clone(buildSourceFromCode(rid))); return { formData: i.formData, priceTable: i.priceTable, extrasTable: i.extras, keyMode: i.keyMode, carry: V.carryOf(rid) }; };
const IDS = seededRestaurantIds();
assert.ok(IDS.length >= 2, 'premise — the form-seeded restaurants');

for (const rid of IDS) {
  const full = inputsOf(rid);
  assert.doesNotThrow(() => CB.buildCatalog(rid, full), `premise — ${rid} builds from its complete inputs`);
  const without = (f) => { const o = { ...full }; delete o[f]; return o; };
  assert.throws(() => CB.buildCatalog(rid, without('formData')), new RegExp(`^Error: formdata_required: ${rid}$`), `🔴 ${rid}: no structured input ⇒ refused (the live build reads no form)`);
  assert.throws(() => CB.buildCatalog(rid, without('priceTable')), new RegExp(`^Error: no_price_table: ${rid}$`), `🔴 ${rid}: no price table handed in ⇒ refused (no table is known here)`);
  for (const bad of [undefined, null, [], 'x']) assert.throws(() => CB.buildCatalog(rid, { ...full, extrasTable: bad }), new RegExp(`^Error: no_extras_table: ${rid}$`), `🔴 ${rid}: no extras table handed in (${JSON.stringify(bad)}) ⇒ refused`);
  for (const bad of [undefined, null, [true, true, true], {}, { has_photo: true, pickup_only_cats: true }, { has_photo: true, pickup_only_cats: true, weekend_only_cats: true, more: false }, { has_photo: 1, pickup_only_cats: true, weekend_only_cats: true }]) {
    assert.throws(() => CB.buildCatalog(rid, { ...full, carry: bad }), /^Error: carry_required: /, `🔴 ${rid}: a carry set that is ${JSON.stringify(bad)} ⇒ refused (never inferred)`);
  }
}
ok(`the live build refuses a missing form input, price table, extras table or carry set — for ${IDS.join(' and ')} alike`);

{   // the carry set decides which optional fields exist — the same inputs under another set state exactly that set, whatever the id
  const rid = IDS[0]; const full = inputsOf(rid);
  const all = CB.buildCatalog('any_catalog_id', { ...full, carry: { has_photo: true, pickup_only_cats: true, weekend_only_cats: true } });
  const none = CB.buildCatalog('any_catalog_id', { ...full, carry: { has_photo: false, pickup_only_cats: false, weekend_only_cats: false } });
  assert.ok(all.items.length > 0 && all.items.every((i) => typeof i.has_photo === 'boolean'), '🔴 has_photo carried ⇒ EVERY item states it, true or an explicit false');
  assert.ok(none.items.every((i) => !('has_photo' in i)), '🔴 has_photo not carried ⇒ no item states it');
  assert.deepStrictEqual(['pickup_only_cats' in all.structure, 'weekend_only_cats' in all.structure, 'pickup_only_cats' in none.structure, 'weekend_only_cats' in none.structure], [true, true, false, false], '🔴 the two list fields exist exactly when carried');
  for (const id of ['x_pizza', 'la_musa', 'zz']) {
    const a = CB.buildCatalog(id, { ...full, carry: V.FORMLESS_CARRY });
    assert.deepStrictEqual([a.items.map((i) => i.has_photo), Object.keys(a.structure).sort()], [all.items.map((i) => i.has_photo), Object.keys(all.structure).sort()], `🔴 the catalog id (${id}) changes nothing: the carry set alone decides`);
  }
  ok('the carry set alone decides the optional fields: all three, none, and the same under any catalog id');
}
console.log(`\ncatalog-build: OK (${n})`);
