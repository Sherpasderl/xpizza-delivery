'use strict';
// B5 — TEST FIXTURE: put a code seed's menu LIVE as production does — its real source (tools/seed-source-store.js) through the
// REAL candidate builder and the REAL publisher, on the Firestore the test hands in. Pricing serves a restaurant only from a
// published version that states its pricing pair and weekend policy; the old flat seed (catalog/seed-catalog-core.js) states
// neither, so a flat-seeded restaurant is refused. Nothing here supplies a field: a source that stops stating its pair fails the
// publication, as production's would.
//   await publishSeed(fs, 'x_pizza')                                      the seed as it is
//   await publishSeed(fs, 'x_pizza', { prices: { Margherita: 55555 } })   the same source with those dish prices edited, as a NEW version
const { publishVersion } = require('../catalog/catalog-publish');
const { buildSourceCandidate } = require('../catalog/candidate-validate');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { getActiveVersionId } = require('../catalog/catalog-firestore');

async function publishSeed(fs, rid, { prices = null, source_sha = 'test-publish-seed', mirror = null } = {}) {
  const src = JSON.parse(JSON.stringify(buildSourceFromCode(rid)));
  if (prices) {
    const left = new Set(Object.keys(prices));
    for (const it of src.items) if (left.has(it.key)) { it.price = prices[it.key]; if (it.display && Object.prototype.hasOwnProperty.call(it.display, 'price')) it.display.price = prices[it.key]; left.delete(it.key); }
    if (left.size) throw new Error(`publishSeed: ${rid} has no dish keyed ${[...left].join(', ')}`);
  }
  const { inputs, built } = buildSourceCandidate(rid, src);
  await fs.collection('restaurants').doc(rid).set({ name: rid, active: true }, { merge: true });
  return publishVersion(fs, rid, { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha, key_mode: built.key_mode, extras_model: built.extras_model },
    { expected: { activeVersionId: await getActiveVersionId(fs, rid) }, ...(mirror ? { mirror } : {}) });
}
module.exports = { publishSeed };
