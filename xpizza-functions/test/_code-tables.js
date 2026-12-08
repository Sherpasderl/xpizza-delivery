'use strict';
// B5 — TEST FIXTURE: the two code-seeded restaurants' in-code price tables WITH their pricing pair, as tables.
// Pricing takes no restaurant default and no in-code path any more (menu-pricing.js): a test that prices a cart hands in tables
// that state their pair, exactly as production tables do. The pair here is the code seed's own (catalog/form-menu-source.js
// CODE_SEED_PAIR) unless the test states another.
//   codeTables('x_pizza')                                   → { restaurantId, menu, extras } + the seed's pair
//   codeTables('la_musa', { key_mode: 'id', extras_model: 'count_once' })
//   tablesWith({ restaurantId, menu, extras }, pair)        → any hand-built tables, with an explicit pair
//   seedPair(tables) / seedTables(rid, tables?) / seeded    → for tests written before B5 (see below)
const MP = require('../menu-pricing');
const { codeSeedPairOf } = require('../catalog/form-menu-source');

const tablesWith = (tables, pair) => MP.withPair({ restaurantId: tables.restaurantId, menu: tables.menu, extras: tables.extras || {} }, pair);
const codeTables = (rid, pair = codeSeedPairOf(rid)) => tablesWith({ restaurantId: rid, menu: MP.MENU_BY_RESTAURANT[rid], extras: MP.EXTRAS_BY_RESTAURANT[rid] || {} }, pair);
// the weekend policy a version would publish, for tests of the verdict: keys = the weekend-only pricing keys
const withWeekend = (rid, keys, pair = codeSeedPairOf(rid)) => tablesWith({ restaurantId: rid, menu: MP.MENU_BY_RESTAURANT[rid], extras: MP.EXTRAS_BY_RESTAURANT[rid] || {} }, { ...pair, weekend_policy: { authored: true, keys: [...keys] } });

// hand-built tables of a code-seeded restaurant that state no pair yet get the seed's pair, IN PLACE (the object the test holds)
const seedPair = (tables) => { if (tables && typeof tables === 'object') { let has = true; try { MP.pairOfTables(tables); } catch (_) { has = false; } let pair = null; if (!has) { try { pair = codeSeedPairOf(tables.restaurantId); } catch (_) { pair = null; } } if (pair) MP.withPair(tables, pair); /* not a seeded restaurant ⇒ left bare: production judges it */ } return tables; };
const seedTables = (rid, tables) => (tables == null ? codeTables(rid) : seedPair(tables));
// the two pricing functions for a test written before B5: «no tables» means the code seed's tables, bare tables get the seed's pair
const seeded = {
  computeServerTotal: (items, rid = 'x_pizza', tables = null) => MP.computeServerTotal(items, rid, seedTables(rid, tables)),
  summaryLines: (items, rid = 'x_pizza', redemption = null, tables = null) => MP.summaryLines(items, rid, redemption, seedTables(rid, tables)),
};
// a source / built catalog WITHOUT the two fields B5 added (extras_model, structure.weekend_policy) — for byte-goldens captured
// before B5, whose claim is about everything else. The two fields are asserted where they are stripped, never silently dropped.
const preB5 = (v, assert = require('assert')) => {
  const c = JSON.parse(JSON.stringify(v));
  assert.ok(c.extras_model === 'qty' || c.extras_model === 'count_once', 'preB5: the value states its extras model');
  assert.deepStrictEqual(c.structure && c.structure.weekend_policy && c.structure.weekend_policy.authored, true, 'preB5: the value states its weekend policy');
  delete c.extras_model; delete c.structure.weekend_policy; return c;
};
// the same strip for the REFERENCE side of such a comparison (a value that may or may not carry them)
const dropB5 = (v) => { const c = JSON.parse(JSON.stringify(v)); delete c.extras_model; if (c.structure) delete c.structure.weekend_policy; return c; };
// the code seed's pair as the two fields a publish input / a source carries: { key_mode, extras_model }
const pairOf = (rid) => ({ ...codeSeedPairOf(rid) });
module.exports = { codeTables, tablesWith, withWeekend, seedPair, seedTables, seeded, preB5, dropB5, pairOf };
