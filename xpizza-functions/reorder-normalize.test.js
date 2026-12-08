'use strict';

// Unit test for normalizeReorderItems (P3 reorder recipe). Proves: menu-allowlisted keys only
// (x_pizza by NAME, la_musa by ID — mirroring computeServerTotal); unknown item/extra DROPPED; qty
// preserved + bounds-checked; recognized options kept per-restaurant; array capped; guest/empty → [].
// Run: node reorder-normalize.test.js
const assert = require('assert');
const RN = require('./reorder-normalize');
const MP = require('./menu-pricing');
const { codeTables, tablesWith } = require('./test/_code-tables');
// B5: the recipe is written from TABLES THAT STATE THEIR PAIR (no restaurant default, no in-code path); these cells use the two
// code-seeded restaurants' in-code tables with their seed pair.
const normalizeReorderItems = (items, rid, tables = codeTables(rid)) => RN.normalizeReorderItems(items, rid, tables);

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

// ── x_pizza: name-keyed items + name-based extras ──
assert.deepStrictEqual(
  normalizeReorderItems([{ name: 'Margherita', qty: 2, extras: [{ name: 'Mozzarella' }, { name: 'Hongos' }] }], 'x_pizza'),
  [{ key: 'Margherita', qty: 2, options: [{ name: 'Mozzarella', count: 1 }, { name: 'Hongos', count: 1 }] }]);
ok('x_pizza item + recognized extras → {name,count}');

assert.deepStrictEqual(
  normalizeReorderItems([{ name: 'Pepperoni', qty: 3 }], 'x_pizza'),
  [{ key: 'Pepperoni', qty: 3 }]);
ok('x_pizza item no extras');

assert.deepStrictEqual(
  normalizeReorderItems([{ id: 'zzz', name: 'Pepperoni', qty: 1 }], 'x_pizza'),
  [{ key: 'Pepperoni', qty: 1 }]);
ok('x_pizza keys by NAME (posted id ignored)');

assert.deepStrictEqual(
  normalizeReorderItems([{ name: 'FakePizza', qty: 1 }, { name: 'Margherita', qty: 1 }], 'x_pizza'),
  [{ key: 'Margherita', qty: 1 }]);
ok('x_pizza unknown item DROPPED');

assert.deepStrictEqual(
  normalizeReorderItems([{ name: 'Margherita', qty: 1, extras: [{ name: 'FakeExtra' }, { name: 'Mozzarella' }] }], 'x_pizza'),
  [{ key: 'Margherita', qty: 1, options: [{ name: 'Mozzarella', count: 1 }] }]);
ok('x_pizza unknown extra DROPPED, recognized kept ({name,count})');

// x_pizza multiplicity — an extra on N pizza instances is priced ×N by computeServerTotal (no server
// dedup), so the recipe must COUNT it (Option 3 fix — old dedup-once lost this).
assert.deepStrictEqual(
  normalizeReorderItems([{ name: 'Margherita', qty: 2, extras: [{ name: 'Mozzarella' }, { name: 'Mozzarella' }] }], 'x_pizza'),
  [{ key: 'Margherita', qty: 2, options: [{ name: 'Mozzarella', count: 2 }] }]);
ok('x_pizza extra on N instances → count N (multiplicity preserved)');
assert.deepStrictEqual(
  normalizeReorderItems([{ name: 'Margherita', qty: 1, extras: [{ name: 'Mozzarella' }, { name: 'Mozzarella' }] }], 'x_pizza'),
  [{ key: 'Margherita', qty: 1, options: [{ name: 'Mozzarella', count: 1 }] }]);
ok('x_pizza extra count capped to item qty (cannot exceed pizza instances)');

// ── la_musa: id-keyed items + id-keyed qty-aware extras (variants are distinct ids) ──
assert.deepStrictEqual(
  normalizeReorderItems([{ id: 'noodle_01_pollo', qty: 1, extras: [{ id: 'protein_chicken', qty: 2 }] }], 'la_musa'),
  [{ key: 'noodle_01_pollo', qty: 1, options: [{ id: 'protein_chicken', qty: 2 }] }]);
ok('la_musa variant id + qty-aware extra');

assert.deepStrictEqual(
  normalizeReorderItems([{ name: 'ignored', id: 'dimsum_01', qty: 4 }], 'la_musa'),
  [{ key: 'dimsum_01', qty: 4 }]);
ok('la_musa keys by ID (posted name ignored)');

assert.deepStrictEqual(
  normalizeReorderItems([{ id: 'not_a_real_id', qty: 1 }, { id: 'rice_01', qty: 2 }], 'la_musa'),
  [{ key: 'rice_01', qty: 2 }]);
ok('la_musa unknown id DROPPED');

assert.deepStrictEqual(
  normalizeReorderItems([{ id: 'noodle_02', qty: 1, extras: [{ id: 'fake_extra', qty: 1 }, { id: 'protein_chicken', qty: 1 }, { id: 'protein_chicken', qty: 1 }] }], 'la_musa'),
  [{ key: 'noodle_02', qty: 1, options: [{ id: 'protein_chicken', qty: 1 }] }]);
ok('la_musa unknown extra dropped + duplicate id folded');

// ── qty bounds ──
assert.deepStrictEqual(normalizeReorderItems([{ name: 'Margherita', qty: 0 }], 'x_pizza'), []);
ok('qty < 1 → dropped');
assert.deepStrictEqual(normalizeReorderItems([{ name: 'Margherita', qty: 99 }], 'x_pizza'), []);
ok('qty > 50 → dropped');
assert.deepStrictEqual(normalizeReorderItems([{ name: 'Margherita', qty: 1.5 }], 'x_pizza'), []);
ok('non-integer qty → dropped');
assert.deepStrictEqual(
  normalizeReorderItems([{ id: 'rice_01', qty: 1, extras: [{ id: 'rice_white', qty: 0 }] }], 'la_musa'),
  [{ key: 'rice_01', qty: 1 }]);
ok('la_musa extra bad qty → extra dropped, item kept');

// ── guest / empty / malformed → [] ──
assert.deepStrictEqual(normalizeReorderItems([], 'x_pizza'), []); ok('empty array → []');
assert.deepStrictEqual(normalizeReorderItems(null, 'x_pizza'), []); ok('null → []');
assert.deepStrictEqual(normalizeReorderItems('nope', 'la_musa'), []); ok('non-array → []');
assert.throws(() => RN.normalizeReorderItems([{ name: 'Margherita', qty: 1 }], 'unknown_rest'), /pricing_tables_required/); ok('no tables ⇒ a loud throw (the in-code path is retired)');
assert.throws(() => RN.normalizeReorderItems([{ name: 'Margherita', qty: 1 }], 'x_pizza', { restaurantId: 'x_pizza', menu: MP.MENU_BY_RESTAURANT.x_pizza, extras: {} }), /pricing_pair_missing/); ok('tables without a pair ⇒ a loud throw');
// ── B5 (PLAN r4 §2): the option's FIELD follows the KEY MODE, its NUMBER the extras model — for any restaurant id ──
{
  const t = (pair) => tablesWith({ restaurantId: 'r3', menu: { d1: 100, 'Dish One': 100 }, extras: { e1: 10, e2: 5, 'Extra One': 10, 'Extra Two': 5 } }, pair);
  const perInstance = [{ id: 'd1', name: 'Dish One', qty: 2, extras: [{ id: 'e1', name: 'Extra One' }, { id: 'e1', name: 'Extra One' }, { id: 'e1', name: 'Extra One' }, { id: 'e2', name: 'Extra Two' }] }];
  assert.deepStrictEqual(RN.normalizeReorderItems(perInstance, 'r3', t({ key_mode: 'name', extras_model: 'count_once' })),
    [{ key: 'Dish One', qty: 2, options: [{ name: 'Extra One', count: 2 }, { name: 'Extra Two', count: 1 }] }], '🔴 B5-RO name + count_once ⇒ { name, count }, the count capped at the line quantity');
  assert.deepStrictEqual(RN.normalizeReorderItems(perInstance, 'r3', t({ key_mode: 'id', extras_model: 'count_once' })),
    [{ key: 'd1', qty: 2, options: [{ id: 'e1', qty: 2 }, { id: 'e2', qty: 1 }] }], '🔴 B5-RO id+count_once: the id form { id, qty } — an id is never stored in the field called name');
  for (const o of RN.normalizeReorderItems(perInstance, 'r3', t({ key_mode: 'id', extras_model: 'count_once' }))[0].options) assert.deepStrictEqual(Object.keys(o).sort(), ['id', 'qty'], '🔴 B5-RO id+count_once: exactly { id, qty } — no name beside the id');
  const perExtra = [{ id: 'd1', name: 'Dish One', qty: 2, extras: [{ id: 'e1', name: 'Extra One', qty: 3 }, { id: 'e2', name: 'Extra Two', qty: 1 }] }];
  assert.deepStrictEqual(RN.normalizeReorderItems(perExtra, 'r3', t({ key_mode: 'id', extras_model: 'qty' })),
    [{ key: 'd1', qty: 2, options: [{ id: 'e1', qty: 3 }, { id: 'e2', qty: 1 }] }], '🔴 B5-RO id + qty ⇒ { id, qty }, the extra\'s own quantity');
  // the snapshot's k is that option's key, whichever field holds it; priced from the same tables
  const snap = RN.normalizeReorderItemsWithPrices(perInstance, 'r3', t({ key_mode: 'id', extras_model: 'count_once' }));
  assert.deepStrictEqual(snap.snapshot, { v: 2, lines: [{ unit_cents: 10000, line_cents: (200 + 30 + 5) * 100, extras: [{ k: 'e1', c: 1000 }, { k: 'e2', c: 500 }] }] }, '🔴 B5-RO snapshot: k is the id key under id + count_once');
  // a founder's id with another pair follows the PAIR
  assert.deepStrictEqual(RN.normalizeReorderItems([{ id: 'rice_03', qty: 2, extras: [{ id: 'protein_chicken' }, { id: 'protein_chicken' }] }], 'la_musa', codeTables('la_musa', { key_mode: 'id', extras_model: 'count_once' })),
    [{ key: 'rice_03', qty: 2, options: [{ id: 'protein_chicken', qty: 2 }] }], '🔴 B5-NO-BRAND-RULE: the restaurant id decides nothing');
  ok('B5: the recipe form follows the key mode and the number follows the extras model (3 pairs, any restaurant id)');
}

// ── cap to MAX_LINES (100) ──
const big = Array.from({ length: 150 }, () => ({ name: 'Margherita', qty: 1 }));
assert.strictEqual(normalizeReorderItems(big, 'x_pizza').length, 100); ok('array capped at 100 lines');

console.log(`\nreorder-normalize: ${n} assertions passed`);
