'use strict';

// Unit + golden test for the restaurant-keyed server pricing (menu-pricing.js).
// Proves: (a) X. Pizza behavior is byte-identical to the original inline computeServerTotal
// (name-keyed, same error strings, same qty bounds, extras fold once);
// (b) the #1 contract — x_pizza keys by NAME ONLY (a posted id is ignored, no reroute), la_musa
// keys by id; (c) cross-restaurant isolation; (d) the La Musa 40-item menu prices exactly.
// Run: node menu-pricing.test.js
const assert = require('assert');
const MP = require('./menu-pricing');
const { MENU_BY_RESTAURANT } = MP;
const { codeTables, tablesWith, withWeekend } = require('./test/_code-tables');
// B5: pricing takes TABLES THAT STATE THEIR PAIR — no restaurant default, no in-code path. These cells price the two code-seeded
// restaurants' in-code tables with their seed pair (x_pizza: name + count_once; la_musa: id + qty), handed in as tables.
const computeServerTotal = (items, rid = 'x_pizza', tables = codeTables(rid)) => MP.computeServerTotal(items, rid, tables);

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

// ── X. Pizza: byte-identical behavior (name-keyed, default restaurantId) ──
assert.deepStrictEqual(computeServerTotal([{ name: 'Margherita', qty: 1 }]), { total: 299, error: null }); ok('x_pizza single item by name');
assert.deepStrictEqual(computeServerTotal([{ name: 'Margherita', qty: 2 }, { name: 'Carnivora', qty: 1 }]), { total: 299 * 2 + 340, error: null }); ok('x_pizza multi-item');
assert.deepStrictEqual(computeServerTotal([{ name: 'Margherita', qty: 1, extras: [{ name: 'Mozzarella' }, { name: 'Hongos' }] }]), { total: 299 + 50 + 61, error: null }); ok('x_pizza extras add once each');
assert.deepStrictEqual(computeServerTotal([{ name: 'Pepperoni', qty: 3 }]), computeServerTotal([{ name: 'Pepperoni', qty: 3 }], 'x_pizza')); ok('default restaurantId === x_pizza');

// rejections — exact error strings preserved from the original
assert.deepStrictEqual(computeServerTotal([]), { total: NaN, error: 'items must be a non-empty array' }); ok('empty items rejected');
assert.deepStrictEqual(computeServerTotal([{ name: 'Nope', qty: 1 }]), { total: NaN, error: 'unknown menu item: Nope' }); ok('x_pizza unknown item rejected');
assert.deepStrictEqual(computeServerTotal([{ name: 'Margherita', qty: 0 }]), { total: NaN, error: 'invalid quantity for Margherita' }); ok('x_pizza qty < 1 rejected');
assert.deepStrictEqual(computeServerTotal([{ name: 'Margherita', qty: 51 }]), { total: NaN, error: 'invalid quantity for Margherita' }); ok('x_pizza qty > 50 rejected');
assert.deepStrictEqual(computeServerTotal([{ name: 'Margherita', qty: 1, extras: [{ name: 'Nope' }] }]), { total: NaN, error: 'unknown extra: Nope' }); ok('x_pizza unknown extra rejected');

// ── #1 contract: x_pizza keys by NAME ONLY — a posted id is ignored (no reroute) ──
assert.deepStrictEqual(computeServerTotal([{ name: 'Margherita', id: 'dimsum_01', qty: 1 }]), { total: 299, error: null }); ok('x_pizza ignores a posted id (matches name)');
assert.equal(computeServerTotal([{ id: 'dimsum_01', qty: 1 }]).error, 'unknown menu item: undefined'); ok('x_pizza with no name → unknown (id never consulted)');

// ── La Musa: id-keyed ──
assert.deepStrictEqual(computeServerTotal([{ id: 'dimsum_01', qty: 1 }], 'la_musa'), { total: 249, error: null }); ok('la_musa single item by id');
assert.deepStrictEqual(computeServerTotal([{ id: 'beer_07', qty: 2 }, { id: 'soft_01', qty: 1 }], 'la_musa'), { total: 81 * 2 + 40, error: null }); ok('la_musa multi-item by id');
assert.equal(computeServerTotal([{ name: 'Sichuan Spicy Wonton', qty: 1 }], 'la_musa').error, 'unknown menu item: undefined'); ok('la_musa by name → unknown (id required)');
assert.equal(computeServerTotal([{ id: 'dimsum_01', qty: 1, extras: [{ name: 'Mozzarella' }] }], 'la_musa').error, 'unknown extra: undefined'); ok('la_musa extra by name only (no id) → unknown (id required)');

// ── cross-restaurant isolation ──
assert.ok(computeServerTotal([{ name: 'Margherita', qty: 1 }], 'la_musa').error.startsWith('unknown menu item')); ok('x_pizza item not priceable under la_musa');
assert.ok(computeServerTotal([{ id: 'dimsum_01', qty: 1 }], 'x_pizza').error.startsWith('unknown menu item')); ok('la_musa id not priceable under x_pizza');

// ── unknown restaurant → fail closed ──
assert.throws(() => MP.computeServerTotal([{ name: 'Margherita', qty: 1 }], 'taco_bell'), /pricing_tables_required/); ok('no tables ⇒ a loud throw (the in-code path is retired)');
assert.throws(() => MP.computeServerTotal([{ name: 'Margherita', qty: 1 }], 'taco_bell', codeTables('x_pizza')), /pricing_tables_restaurant_mismatch/); ok('another restaurant\'s tables ⇒ refused (PIN B)');
// ── B5: the pair is DATA on the tables — never a restaurant default ──
{
  const bare = () => ({ restaurantId: 'x_pizza', menu: MENU_BY_RESTAURANT.x_pizza, extras: MP.EXTRAS_BY_RESTAURANT.x_pizza });
  assert.throws(() => MP.computeServerTotal([{ name: 'Margherita', qty: 1 }], 'x_pizza', bare()), /pricing_pair_missing/, '🔴 B5-PAIR-REQUIRED: tables without a pair must never price');
  assert.throws(() => MP.computeServerTotal([{ name: 'Margherita', qty: 1 }], 'x_pizza', MP.attachTablesKeyMode(bare(), 'name')), /pricing_pair_missing/, '🔴 B5-PAIR-REQUIRED: the key mode alone is not a pair');
  assert.throws(() => MP.summaryLines([{ name: 'Margherita', qty: 1 }], 'x_pizza', null, bare()), /pricing_pair_missing/, '🔴 B5-PAIR-REQUIRED summary');
  assert.throws(() => MP.withPair(bare(), { key_mode: 'name', extras_model: 'qty' }), /pricing_pair_invalid/, '🔴 B5-PAIR-VALID: qty requires id');
  assert.throws(() => MP.effectiveKeyMode(undefined), /key_mode_missing/); assert.throws(() => MP.effectiveKeyMode('slug'), /key_mode_invalid/);
  assert.throws(() => MP.itemPricingKey({ name: 'Margherita', id: 'x' }, 'x_pizza'), /key_mode_missing/, '🔴 B5-NO-DEFAULT: a key is never read without a stated mode');
  ok('B5: no tables / no pair / no mode ⇒ a loud throw, never a default');
  // the SAME restaurant id and the SAME prices, priced under each valid pair — the id decides nothing
  const t = (pair) => tablesWith({ restaurantId: 'r3', menu: { d1: 100, 'Dish One': 100 }, extras: { e1: 10, 'Extra One': 10 } }, pair);
  const line = [{ id: 'd1', name: 'Dish One', qty: 2, extras: [{ id: 'e1', name: 'Extra One', qty: 3 }] }];
  assert.deepStrictEqual(MP.computeServerTotal(line, 'r3', t({ key_mode: 'id', extras_model: 'qty' })), { total: 230, error: null }, '🔴 B5-PAIR id + qty: the stated quantity is charged');
  assert.deepStrictEqual(MP.computeServerTotal(line, 'r3', t({ key_mode: 'id', extras_model: 'count_once' })), { total: 210, error: null }, '🔴 B5-PAIR id + count_once: each entry once');
  assert.deepStrictEqual(MP.computeServerTotal(line, 'r3', t({ key_mode: 'name', extras_model: 'count_once' })), { total: 210, error: null }, '🔴 B5-PAIR name + count_once');
  const dup = [{ id: 'd1', name: 'Dish One', qty: 1, extras: [{ id: 'e1', name: 'Extra One', qty: 1 }, { id: 'e1', name: 'Extra One', qty: 1 }] }];
  assert.strictEqual(MP.computeServerTotal(dup, 'r3', t({ key_mode: 'id', extras_model: 'qty' })).error, 'duplicate extra e1', '🔴 B5-PAIR qty refuses a duplicate');
  assert.deepStrictEqual(MP.computeServerTotal(dup, 'r3', t({ key_mode: 'id', extras_model: 'count_once' })), { total: 120, error: null }, '🔴 B5-PAIR count_once counts each entry');
  // a founder's id with the OTHER founder's pair follows the pair, not the id
  assert.deepStrictEqual(MP.computeServerTotal([{ id: 'rice_03', qty: 1, extras: [{ id: 'protein_chicken', qty: 2 }] }], 'la_musa', codeTables('la_musa', { key_mode: 'id', extras_model: 'count_once' })), { total: 448 + 65, error: null }, '🔴 B5-NO-BRAND-RULE: the restaurant id decides nothing');
  ok('B5: the three valid pairs price by the pair the tables state — for any restaurant id');
}

// ── table integrity ──
assert.equal(Object.keys(MENU_BY_RESTAURANT.x_pizza).length, 24); ok('x_pizza table has 24 items (NY split: Jamon o Pepperoni → Jamon + Pepperoni)');
// NY split integrity: the combined item is gone; the two split items price at the shared 641.
assert.equal(MENU_BY_RESTAURANT.x_pizza['Jamon o Pepperoni NY'], undefined); ok('old combined "Jamon o Pepperoni NY" removed');
assert.equal(MENU_BY_RESTAURANT.x_pizza['Jamon NY'], 641); ok('Jamon NY → 641');
assert.equal(MENU_BY_RESTAURANT.x_pizza['Pepperoni NY'], 641); ok('Pepperoni NY → 641');

// ── La Musa menu pricing: every id prices exactly + full-cart sum ──
// (Form-vs-table PARITY — exact id-set equality both directions — lives in menu-parity.test.js,
// which parses the in-tree form. Here we exercise computeServerTotal against the expected prices.)
const LA_MUSA_MENU_EXPECTED = {
  dimsum_01: 249, dimsum_02: 248, dimsum_03: 286, dimsum_04: 288, dimsum_05: 260,
  starter_01: 262, starter_02: 252, starter_03: 265, starter_04: 378, starter_05: 413, starter_06: 409,
  special_01: 588, special_02: 478, special_04: 624, special_05: 384,
  crudo_01: 452, crudo_02: 346, crudo_03: 337,
  noodle_01: 414, noodle_01_sin: 307, noodle_01_pollo: 342, noodle_01_camaron: 414, noodle_02: 492, noodle_03: 340,
  rice_01: 270, rice_02: 456, rice_03: 448, rice_04: 392, rice_05: 292,
  soup_01: 255, soup_02: 288, soup_03: 192,
  beer_01: 102, beer_02: 102, beer_03: 102, beer_04: 98, beer_05: 102, beer_06: 102, beer_07: 81, beer_08: 81,
  soft_01: 40, soft_02: 40, soft_03: 40, soft_04: 40,
};
assert.equal(Object.keys(MENU_BY_RESTAURANT.la_musa).length, 44); ok('la_musa has exactly 44 items');
for (const [id, price] of Object.entries(LA_MUSA_MENU_EXPECTED)) {
  assert.deepStrictEqual(computeServerTotal([{ id, qty: 1 }], 'la_musa'), { total: price, error: null });
}
ok('all 44 la_musa ids price exactly');
const fullCart = Object.keys(LA_MUSA_MENU_EXPECTED).map((id) => ({ id, qty: 1 }));
const expectedSum = Object.values(LA_MUSA_MENU_EXPECTED).reduce((a, b) => a + b, 0);
assert.deepStrictEqual(computeServerTotal(fullCart, 'la_musa'), { total: expectedSum, error: null }); ok(`la_musa full-menu cart sums to L${expectedSum}`);

// ── La Musa EXTRAS (B1): id-keyed, qty-aware, standalone + anti-tamper ──
// Headline: a REAL form combo (protein_chicken is exposed only on rice_03 — EXTRAS_BY_ITEM:1726).
assert.deepStrictEqual(
  computeServerTotal([{ id: 'rice_03', qty: 1, extras: [{ id: 'protein_chicken', qty: 2 }, { id: 'sauce_aioli', qty: 1 }] }], 'la_musa'),
  { total: 448 + 65 * 2 + 30, error: null }); ok('la_musa extras: rice_03 + protein_chicken×2 + sauce_aioli = 608');
// Standalone: extras are NOT multiplied by the dish qty (matches buildOrder's extrasTotal).
assert.deepStrictEqual(
  computeServerTotal([{ id: 'rice_03', qty: 3, extras: [{ id: 'protein_chicken', qty: 1 }] }], 'la_musa'),
  { total: 448 * 3 + 65, error: null }); ok('la_musa extras: standalone — extra not × dish qty');
// Applicability DEFERRED (#8): a known-but-UI-invalid extra (protein on a soda) is still priced.
assert.deepStrictEqual(
  computeServerTotal([{ id: 'soft_01', qty: 1, extras: [{ id: 'protein_chicken', qty: 1 }] }], 'la_musa'),
  { total: 40 + 65, error: null }); ok('la_musa extras: applicability-invalid-but-known id still priced (documents the #8 deferral)');
// Anti-tamper: client ex.price ignored (server table only).
assert.deepStrictEqual(
  computeServerTotal([{ id: 'dimsum_01', qty: 1, extras: [{ id: 'sauce_aioli', qty: 1, price: 9999 }] }], 'la_musa'),
  { total: 249 + 30, error: null }); ok('la_musa extras: client price ignored (priced from server table)');
// Anti-tamper rejections.
assert.equal(computeServerTotal([{ id: 'dimsum_01', qty: 1, extras: [{ id: 'nope', qty: 1 }] }], 'la_musa').error, 'unknown extra: nope'); ok('la_musa extras: unknown id rejected');
assert.equal(computeServerTotal([{ id: 'dimsum_01', qty: 1, extras: [{ id: 'sauce_aioli', qty: 0 }] }], 'la_musa').error, 'invalid quantity for extra sauce_aioli'); ok('la_musa extras: qty < 1 rejected');
assert.equal(computeServerTotal([{ id: 'dimsum_01', qty: 1, extras: [{ id: 'sauce_aioli', qty: 51 }] }], 'la_musa').error, 'invalid quantity for extra sauce_aioli'); ok('la_musa extras: qty > 50 rejected (inflation vector closed)');
assert.equal(computeServerTotal([{ id: 'dimsum_01', qty: 1, extras: 'oops' }], 'la_musa').error, 'invalid extras for dimsum_01'); ok('la_musa extras: non-array rejected (#4)');
assert.equal(computeServerTotal([{ id: 'dimsum_01', qty: 1, extras: [{ id: 'sauce_aioli', qty: 1 }, { id: 'sauce_aioli', qty: 1 }] }], 'la_musa').error, 'duplicate extra sauce_aioli'); ok('la_musa extras: duplicate id rejected (#5)');

// ── x_pizza extras byte-identical: name-keyed, COUNT-ONCE (qty ignored), NO dedup ──
assert.deepStrictEqual(
  computeServerTotal([{ name: 'Margherita', qty: 1, extras: [{ name: 'Mozzarella', qty: 5 }] }]),
  { total: 299 + 50, error: null }); ok('x_pizza extras: qty ignored / count once — la_musa qty-awareness does not leak');
assert.deepStrictEqual(
  computeServerTotal([{ name: 'Margherita', qty: 1, extras: [{ name: 'Mozzarella' }, { name: 'Mozzarella' }] }]),
  { total: 299 + 50 + 50, error: null }); ok('x_pizza extras: duplicates counted (no dedup) — #5 guard is la_musa-only');

// ── La Musa Pad Thai protein variants (distinct ids, base 307 / +35 / +107) ──
assert.deepStrictEqual(computeServerTotal([{ id: 'noodle_01', qty: 1 }], 'la_musa'), { total: 414, error: null }); ok('la_musa launcher noodle_01 priced at safe max 414 (cannot underpay any protein)');
assert.deepStrictEqual(computeServerTotal([{ id: 'noodle_01_sin', qty: 1 }], 'la_musa'), { total: 307, error: null }); ok('la_musa Pad Thai Sin Proteína = 307');
assert.deepStrictEqual(computeServerTotal([{ id: 'noodle_01_pollo', qty: 1 }], 'la_musa'), { total: 342, error: null }); ok('la_musa Pad Thai Pollo = 342');
assert.deepStrictEqual(computeServerTotal([{ id: 'noodle_01_camaron', qty: 1 }], 'la_musa'), { total: 414, error: null }); ok('la_musa Pad Thai Camarones = 414');
assert.deepStrictEqual(computeServerTotal([{ id: 'noodle_01_pollo', qty: 1 }, { id: 'noodle_01_camaron', qty: 1 }], 'la_musa'), { total: 342 + 414, error: null }); ok('la_musa mixed protein lines sum');
assert.deepStrictEqual(computeServerTotal([{ id: 'noodle_01_camaron', qty: 2 }], 'la_musa'), { total: 828, error: null }); ok('la_musa same protein qty 2 = 828');
assert.equal(computeServerTotal([{ id: 'noodle_01_bogus', qty: 1 }], 'la_musa').error !== null, true); ok('la_musa unknown variant id rejected');

// ── the weekend verdict (B5): the policy is DATA — this request's gate read, else the tables that priced it; never a code list ──
const { hnDayFromMs, weekendOnlyViolation } = MP;
const FRI = Date.UTC(2026, 7, 15, 0, 0);   // 2026-08-14 18:00 HN = Friday
const SAT = Date.UTC(2026, 7, 16, 0, 0);
const SUN = Date.UTC(2026, 7, 17, 0, 0);
const MON = Date.UTC(2026, 7, 18, 0, 0);   // 2026-08-17 18:00 HN = Monday
assert.equal(hnDayFromMs(FRI), 5); ok('hnDayFromMs: Fri → 5');
assert.equal(hnDayFromMs(MON), 1); ok('hnDayFromMs: Mon → 1');
// the weekend-only keys, derived by the publisher's own function from the real seed source (never typed here)
const { buildSourceFromCode } = require('./tools/seed-source-store');
const { weekendOnlyKeysFrom } = require('./catalog/menu-gates');
const { sourceToBuildInputs } = require('./catalog/source-store');
const { buildCatalogV2 } = require('./catalog/form-menu-source');
const NY = (() => { const src = buildSourceFromCode('x_pizza'); const i = sourceToBuildInputs(src); return weekendOnlyKeysFrom('x_pizza', buildCatalogV2('x_pizza', { formData: i.formData, priceTable: i.priceTable, keyMode: i.keyMode })); })();
assert.ok(NY instanceof Set && NY.size >= 1 && [...NY].every((k) => Object.prototype.hasOwnProperty.call(MENU_BY_RESTAURANT.x_pizza, k)), 'premise: the seed source has weekend-only dishes');
const nyName = [...NY].sort()[0]; const ny = [{ name: nyName, qty: 1 }];
const plainName = Object.keys(MENU_BY_RESTAURANT.x_pizza).find((k) => !NY.has(k)); const plain = [{ name: plainName, qty: 1 }];
const X = () => codeTables('x_pizza');                       // tables that state NO weekend policy
const XW = () => withWeekend('x_pizza', NY);                 // tables whose version published the policy
// (1) the healthy gate read knows the set
assert.deepStrictEqual(weekendOnlyViolation(ny, 'x_pizza', MON, NY, X()), { violation: nyName }); ok('known set: weekend-only dish on a weekday → blocked (the offending name)');
for (const d of [FRI, SAT, SUN]) assert.deepStrictEqual(weekendOnlyViolation(ny, 'x_pizza', d, NY, X()), { violation: null });
ok('known set: Fri / Sat / Sun → allowed');
assert.deepStrictEqual(weekendOnlyViolation(plain, 'x_pizza', MON, NY, X()), { violation: null }); ok('known set: a plain dish on a weekday → allowed');
assert.deepStrictEqual(weekendOnlyViolation([...plain, ...ny], 'x_pizza', MON, NY, X()), { violation: nyName }); ok('known set: mixed cart → the offending dish');
for (const k of NY) assert.deepStrictEqual(weekendOnlyViolation([{ name: k, qty: 1 }], 'x_pizza', MON, NY, X()), { violation: k });
ok(`known set: all ${NY.size} weekend-only dishes blocked on a weekday`);
assert.deepStrictEqual(weekendOnlyViolation(ny, 'x_pizza', MON, new Set(), X()), { violation: null }); ok('known EMPTY set (authored, none): nothing is restricted');
// (2) the gate read knows nothing ⇒ the policy of the tables that priced the request
assert.deepStrictEqual(weekendOnlyViolation(ny, 'x_pizza', MON, null, XW()), { violation: nyName }, '🔴 B5-WEEKEND-FROM-TABLES: an outage must still block a weekend-only dish on a weekday'); ok('gate unknown: the tables\' policy blocks the dish on a weekday');
assert.deepStrictEqual(weekendOnlyViolation(plain, 'x_pizza', MON, null, XW()), { violation: null }); ok('gate unknown: a plain dish passes on the tables\' policy');
assert.deepStrictEqual(weekendOnlyViolation(ny, 'x_pizza', MON, null, withWeekend('x_pizza', [])), { violation: null }); ok('gate unknown: tables with an authored EMPTY policy restrict nothing');
// (3) unknown from both ⇒ FAIL CLOSED on a weekday, open on a weekend day
assert.deepStrictEqual(weekendOnlyViolation(plain, 'x_pizza', MON, null, X()), { refused: 'menu_updating' }, '🔴 B5-WEEKEND-UNKNOWN-CLOSED: no policy anywhere on a weekday must refuse, never open'); ok('unknown everywhere on a weekday → refused (menu_updating), even a plain dish');
for (const d of [FRI, SAT, SUN]) assert.deepStrictEqual(weekendOnlyViolation(ny, 'x_pizza', d, null, X()), { violation: null });
ok('unknown everywhere on Fri / Sat / Sun → nothing is restricted, the order proceeds');
for (const bad of [Promise.resolve(NY), [...NY], { has: () => true }, 'ny', 0, undefined]) assert.deepStrictEqual(weekendOnlyViolation(ny, 'x_pizza', MON, bad, X()), { refused: 'menu_updating' }, '🔴 B5-WEEKEND-MALFORMED: a malformed set is «unknown», never open');
ok('a malformed injected set (a Promise, an array, a look-alike) is unknown → refused on a weekday');
for (const badPolicy of [{ keys: [...NY] }, { authored: false, keys: [] }, { authored: true, keys: 'ny' }, { authored: true, keys: [1] }, { authored: true, keys: [], more: 1 }])
  assert.deepStrictEqual(weekendOnlyViolation(ny, 'x_pizza', MON, null, tablesWith({ restaurantId: 'x_pizza', menu: MENU_BY_RESTAURANT.x_pizza, extras: {} }, { key_mode: 'name', extras_model: 'count_once', weekend_policy: badPolicy })), { refused: 'menu_updating' }, '🔴 B5-WEEKEND-MALFORMED wrapper');
ok('a malformed published wrapper is unknown → refused on a weekday');
// (4) no restaurant rule: the SAME policy blocks any restaurant, keyed by ITS tables' mode
{
  const t3 = tablesWith({ restaurantId: 'r3', menu: { wk1: 100, d1: 50 }, extras: {} }, { key_mode: 'id', extras_model: 'qty', weekend_policy: { authored: true, keys: ['wk1'] } });
  assert.deepStrictEqual(weekendOnlyViolation([{ id: 'wk1', name: 'Fin de semana', qty: 1 }], 'r3', MON, null, t3), { violation: 'Fin de semana' }, '🔴 B5-WEEKEND-THIRD: a third restaurant\'s weekend dish is blocked from data alone');
  assert.deepStrictEqual(weekendOnlyViolation([{ id: 'd1', name: 'wk1', qty: 1 }], 'r3', MON, null, t3), { violation: null }, 'keyed by the tables\' mode (id), never by the name');
  assert.deepStrictEqual(weekendOnlyViolation(ny, 'la_musa', MON, null, codeTables('la_musa')), { refused: 'menu_updating' }, '🔴 B5-NO-BRAND-RULE: no restaurant is «exempt» by its id — unknown is unknown');
  ok('a third restaurant with weekend dishes is blocked with no code change; no restaurant is exempt by id');
}
assert.deepStrictEqual(weekendOnlyViolation([], 'x_pizza', MON, NY, X()), { violation: null }); ok('empty cart → no violation');
assert.deepStrictEqual(weekendOnlyViolation(null, 'x_pizza', MON, NY, X()), { violation: null }); ok('non-array items → no violation (defensive)');

console.log(`menu-pricing: OK (${n} cases)`);
