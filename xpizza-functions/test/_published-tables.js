'use strict';
// B5 — TEST FIXTURE: pricing tables AS PRODUCTION SERVES THEM, for a test that is not about pricing but calls a writer that needs
// tables (the order's attribution / reorder recipe, a quote, the 86 gate). Nothing is hand-built: a code seed's source goes through
// the REAL candidate builder and the REAL publisher (in-memory Firestore), and the tables come back through the REAL catalog reader
// and pricing resolver — so they carry the version's own pricing pair and weekend policy, exactly as an order endpoint holds them.
//   const tables = await publishedTables('x_pizza');            a code-seeded restaurant, its own seed
//   const tables = await publishedTables('r1');                 any other id: the x_pizza seed re-homed under it
//   const tables = await publishedTables('r2', { from: 'la_musa' });
// One publication per (rid, from) per process.
const { makeDb } = require('../catalog/firestore-fake');
const { publishVersion } = require('../catalog/catalog-publish');
const { buildSourceCandidate } = require('../catalog/candidate-validate');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { createCatalogReader } = require('../catalog/catalog');
const { createPricingResolver } = require('../catalog/pricing-tables');
const CF = require('../catalog/catalog-firestore');
const { codeSeedPairOf } = require('../catalog/form-menu-source');
const assert = require('assert');

const quiet = async (f) => { const keep = [console.log, console.warn, console.error]; console.log = console.warn = console.error = () => {}; try { return await f(); } finally { [console.log, console.warn, console.error] = keep; } };
const cache = new Map();
function publishedTables(rid, { from = null } = {}) {
  let seedOf = from;
  if (!seedOf) { try { codeSeedPairOf(rid); seedOf = rid; } catch (_) { seedOf = 'x_pizza'; } }
  const k = `${rid}|${seedOf}`;
  if (!cache.has(k)) cache.set(k, quiet(async () => {
    const fs = makeDb(); const src = JSON.parse(JSON.stringify(buildSourceFromCode(seedOf)));
    // NO REPAIR (rule 29; Codex #744 P2-2): the real source states its pair and its weekend policy itself. A source that stops
    // doing so fails HERE, as production's publication would — this helper never supplies either.
    assert.ok(['id', 'name'].includes(src.key_mode) && ['qty', 'count_once'].includes(src.extras_model), `🔴 PUBLISHED-TABLES-SOURCE-PAIR ${seedOf}: the real source carries key_mode + extras_model`);
    assert.ok(src.structure && src.structure.weekend_policy && src.structure.weekend_policy.authored === true, `🔴 PUBLISHED-TABLES-SOURCE-POLICY ${seedOf}: the real source states its weekend policy`);
    if (rid !== seedOf) {   // re-homed: minus the badge fields the validator ties to a shipped form (as catalog/pricing-pair-third.test.js)
      src.restaurant_id = rid; src.structure = require('./_formless-names').withCategoryNames(src.structure); delete src.structure.badges; delete src.structure.badge_priority;
      for (const it of src.items) { delete it.tags; if (it.display) { delete it.display.badge; delete it.display.badges; delete it.display.tags; } }
    }
    const { inputs, built } = buildSourceCandidate(rid, src);
    await fs.collection('restaurants').doc(rid).set({ name: rid, active: true });
    await publishVersion(fs, rid, { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: 'test-published-tables', key_mode: built.key_mode, extras_model: built.extras_model }, { expected: { activeVersionId: null } });
    return createPricingResolver({ reader: createCatalogReader({ getRestaurantDocs: (r) => CF.getRestaurantDocs(fs, r) }), alarm: () => {} }).getPricingTables(rid);
  }));
  return cache.get(k);
}
module.exports = { publishedTables };
