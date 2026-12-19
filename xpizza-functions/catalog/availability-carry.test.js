'use strict';
// B12b server (PLAN-5f-B12b-server r3 §2.1 «Build and served projection», Codex #867 P1-1) — A STATED AVAILABILITY LIST IS CARRIED FOR
// EVERY RESTAURANT. The build copied `pickup_only_cats` / `weekend_only_cats` only where the renderer contract's carry flag says so, so
// on a catalog whose flags are false an authored list was saved and then dropped: a restriction the publication never enforced.
//   AC-CARRY   a source that STATES a list builds a version that carries it, whatever the carry flags (both lists, a real source)
//   AC-ABSENT  a source that states none builds a version with no such key (absence is meaningful: menu-gates reads «not authored»)
//   AC-GATES   the carried lists reach the gates the serving path reads (the pickup gate's keys, the published weekend keys)
//   AC-MENU    the rebuilt menu (the served projection's input) states them
//   AC-LIVE    rule 27: the two shipped sources build to the SAME bytes as the released build (f7494f222) — nothing live moves
// Run: node catalog/availability-carry.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { buildSourceCandidate } = require('./candidate-validate');
const { carryOf } = require('./renderer-vocabulary');
const CB = require('./catalog-build');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const clone = (o) => JSON.parse(JSON.stringify(o));
const RELEASED = 'f7494f2223a72af3ba6e4b2ca1a909f4b2c0ee9a';   // B12 FINAL: the build this slice changes
const LISTS = ['pickup_only_cats', 'weekend_only_cats'];

// a shipped restaurant whose carry flags are FALSE for both lists (premise, asserted — never named as a rule)
const FLAGLESS = ['x_pizza', 'la_musa'].find((rid) => LISTS.every((f) => carryOf(rid)[f] === false));
assert.ok(FLAGLESS, 'premise: one shipped catalog carries neither list by its renderer contract');
const SRC = buildSourceFromCode(FLAGLESS);
const CAT = SRC.structure.categories[0].id;
const dishesOf = (built, cat) => built.items.filter((i) => i.display && i.display.cat === cat).map((i) => i.key).sort();

{
  const src = clone(SRC); for (const f of LISTS) src.structure[f] = [CAT];
  const { built } = buildSourceCandidate(FLAGLESS, src);
  for (const f of LISTS) assert.deepStrictEqual(built.structure[f], [CAT], `🔴 AC-CARRY: a stated ${f} survives the build on a catalog whose carry flag is false`);
  ok(`a stated list is carried into the version with the carry flags false (${FLAGLESS}, category ${CAT})`);

  const keys = dishesOf(built, CAT);
  assert.ok(keys.length > 0, 'premise: the category has dishes');
  const PP = require('./policy-primitive');
  const untyped = (rule) => [...PP.untypedUnion(rule)].sort();
  assert.deepStrictEqual(untyped(PP.weekendRule(built)), keys, '🔴 AC-GATES-WEEKEND: the weekend rule holds the category\'s dishes');
  assert.deepStrictEqual(untyped(PP.pickupRule(built)), keys, '🔴 AC-GATES-PICKUP: the pickup rule holds the category\'s dishes');
  ok('the carried lists reach the weekend and pickup rules: exactly the category\'s dishes');

  const menu = CB.rebuildFormMenu(FLAGLESS, built.items, built.structure, built.extras, carryOf(FLAGLESS));
  for (const f of LISTS) assert.deepStrictEqual(menu[f], [CAT], `🔴 AC-MENU: the rebuilt menu states ${f}`);
  ok('the rebuilt menu (the served projection\'s input) states both lists');
}
{
  const { built } = buildSourceCandidate(FLAGLESS, clone(SRC));
  for (const f of LISTS) assert.strictEqual(Object.prototype.hasOwnProperty.call(built.structure, f), false, `🔴 AC-ABSENT: no stated ${f} ⇒ no key in the version`);
  const menu = CB.rebuildFormMenu(FLAGLESS, built.items, built.structure, built.extras, carryOf(FLAGLESS));
  for (const f of LISTS) assert.strictEqual(Object.prototype.hasOwnProperty.call(menu, f), false, `🔴 AC-ABSENT-MENU: no stated ${f} ⇒ no key in the menu`);
  ok('a source that states neither list builds a version and a menu without the keys');
}
{
  // rule 27: both shipped sources through the RELEASED build (the file at RELEASED, loaded beside this one so its requires resolve) and
  // through this tree's — the same bytes
  const tmp = path.join(__dirname, `.released-catalog-build.${process.pid}.js`);
  fs.writeFileSync(tmp, execFileSync('git', ['show', `${RELEASED}:xpizza-functions/catalog/catalog-build.js`], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 26 }));
  try {
    const OLD = require(tmp);
    const { sourceToBuildInputs } = require('./source-store');
    for (const rid of ['x_pizza', 'la_musa']) {
      const src = buildSourceFromCode(rid); const inp = sourceToBuildInputs(src);
      const args = { carry: carryOf(rid), formData: inp.formData, priceTable: inp.priceTable, extrasTable: inp.extras, keyMode: inp.keyMode, extrasModel: inp.extrasModel };
      const a = OLD.buildCatalog(rid, clone(args)); const b = CB.buildCatalog(rid, clone(args));
      assert.strictEqual(JSON.stringify(b), JSON.stringify(a), `🔴 AC-LIVE-BUILD: ${rid} builds to the released bytes`);
      const ma = OLD.rebuildFormMenu(rid, a.items, a.structure, a.extras, carryOf(rid)); const mb = CB.rebuildFormMenu(rid, b.items, b.structure, b.extras, carryOf(rid));
      assert.strictEqual(JSON.stringify(mb), JSON.stringify(ma), `🔴 AC-LIVE-MENU: ${rid}'s rebuilt menu is the released bytes`);
    }
  } finally { fs.unlinkSync(tmp); }
  ok(`the two shipped sources build and rebuild to the same bytes as the released build (${RELEASED.slice(0, 9)})`);
}
console.log(`\navailability-carry: OK (${n})`);
