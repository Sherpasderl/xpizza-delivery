'use strict';
// B5 (PLAN r0 §1.1, r1 §7, r5 §1 / §3) — extras_model and the weekend-policy STATEMENT are SOURCE fields: validated,
// carried by the real build into the candidate a publish validates, and known to the source accounting — for every
// restaurant the same way, with NOTHING else of the build changing. weekend_only_cats is never touched.
// The sources are the real seed's (tools/seed-source-store.js). COMMIT B: the seed emits the FULL shape (pair + statement) — the
// only shape a version is published in; the shape a source had BEFORE the migration (key_mode, no extras_model, no statement) is
// that seed without the two fields, and it must still validate (the populate tool reads it).   Run: node catalog/pricing-pair-source.test.js
const assert = require('assert');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { validateSource, sourceToBuildInputs, KNOWN_STRUCTURE_FIELDS } = require('./source-store');
const { buildSourceCandidate, candidateSource, assertBuiltValid } = require('./candidate-validate');
const { accountLeaves } = require('./source-accounting');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const clone = (o) => JSON.parse(JSON.stringify(o));
const MODEL = { x_pizza: 'count_once', la_musa: 'qty' };   // the founders' pairs as DATA (r0 §1.1): name + count_once, id + qty
const populated = (src, rid) => { const s = clone(src); s.extras_model = MODEL[rid]; s.structure.weekend_policy = { authored: true }; return s; };
const reason = (s, rid) => { try { validateSource(s, rid); return 'valid'; } catch (e) { return String(e.message); } };

assert.ok(KNOWN_STRUCTURE_FIELDS.includes('weekend_policy'), '🔴 SRC-KNOWN-FIELD: weekend_policy is a known structure field (else the migration strips it)');
ok('weekend_policy is a known structure field');

for (const rid of ['x_pizza', 'la_musa']) {
  const full = buildSourceFromCode(rid);
  assert.deepStrictEqual([full.extras_model, full.structure.weekend_policy], [MODEL[rid], { authored: true }], `🔴 SRC-SEED-FULL ${rid}: the seed states its pair and its weekend policy`);
  const seeded = clone(full); delete seeded.extras_model; delete seeded.structure.weekend_policy;   // the pre-migration shape
  const pop = populated(seeded, rid);
  assert.deepStrictEqual(pop, full, `premise ${rid}: populating the pre-migration shape gives exactly the seed`);

  // ── validation: the three transitional shapes; the pair's domain; the statement's exact form ──
  assert.strictEqual(reason(seeded, rid), 'valid', `🔴 SRC-LEGACY ${rid}: the key_mode-only source the founders hold today still validates`);
  assert.strictEqual(reason(pop, rid), 'valid', `🔴 SRC-PAIR ${rid}: the populated source validates`);
  { const s = clone(pop); delete s.key_mode; assert.match(reason(s, rid), /source_malformed: .*key_mode is required/, `🔴 SRC-MODEL-ALONE ${rid}: no key mode ⇒ refused (there is no restaurant default)`); }
  { const s = clone(seeded); delete s.key_mode; assert.match(reason(s, rid), /source_malformed: .*key_mode is required/, `🔴 SRC-NO-MODE ${rid}: a source that states nothing is refused`); }
  assert.match(reason({ ...clone(pop), extras_model: null }, rid), /source_malformed: .*extras_model/, `🔴 SRC-MODEL-NULL ${rid}: a stored null is refused, never read as absence`);
  for (const bad of ['each', '', 1, ['qty']]) assert.match(reason({ ...clone(pop), extras_model: bad }, rid), /source_malformed: .*pricing_pair_invalid/, `🔴 SRC-MODEL-DOMAIN ${rid}: extras_model ${JSON.stringify(bad)} is refused`);
  if (pop.key_mode === 'name') assert.match(reason({ ...clone(pop), extras_model: 'qty' }, rid), /source_malformed: .*pricing_pair_invalid/, `🔴 SRC-COUPLING ${rid}: qty with name is refused`);
  if (pop.key_mode === 'id') assert.strictEqual(reason({ ...clone(pop), extras_model: 'count_once' }, rid), 'valid', `🔴 SRC-DECORRELATED ${rid}: id + count_once is a valid pair`);
  for (const bad of [{ authored: false }, { authored: true, keys: [] }, {}, true, null, []]) {
    const s = clone(pop); s.structure.weekend_policy = bad;
    assert.match(reason(s, rid), /source_malformed: .*weekend_policy/, `🔴 SRC-STATEMENT-SHAPE ${rid}: ${JSON.stringify(bad)} is not the statement`);
  }
  ok(`${rid}: legacy and populated sources validate; the model alone, an invalid pair and any statement but { authored: true } are refused`);

  // ── BUILD: the two fields ride through; NOTHING else of the build changes; weekend_only_cats is untouched ──
  const a = buildSourceCandidate(rid, pop); const b = buildSourceCandidate(rid, seeded);
  assert.strictEqual(a.inputs.extrasModel, MODEL[rid], `🔴 SRC-INPUTS ${rid}: the build inputs carry the model`);
  assert.strictEqual('extrasModel' in b.inputs, false, `🔴 SRC-INPUTS-LEGACY ${rid}: no model ⇒ the build inputs are today's shape`);
  assert.deepStrictEqual(JSON.stringify(sourceToBuildInputs(seeded)), JSON.stringify(b.inputs));
  assert.strictEqual(a.built.extras_model, MODEL[rid], `🔴 SRC-BUILT ${rid}: the built candidate carries the model`);
  assert.strictEqual('extras_model' in b.built, false, `🔴 SRC-BUILT-LEGACY ${rid}: no model ⇒ today's shape`);
  assert.deepStrictEqual(a.built.structure.weekend_policy, { authored: true }, `🔴 SRC-STATEMENT-CARRIED ${rid}: the build carries the statement — for EVERY restaurant, outside the brand branches`);
  assert.strictEqual('weekend_policy' in b.built.structure, false, `🔴 SRC-STATEMENT-LEGACY ${rid}: no statement ⇒ today's structure`);
  const strip = (built) => { const { extras_model: _m, ...rest } = clone(built); delete rest.structure.weekend_policy; return rest; };   // eslint-disable-line no-unused-vars
  assert.deepStrictEqual(JSON.stringify(strip(a.built)), JSON.stringify(b.built), `🔴 SRC-NOTHING-ELSE ${rid}: items / extras / every other structure field, and their ORDER, are byte-identical`);
  assert.deepStrictEqual(a.built.structure.weekend_only_cats, b.built.structure.weekend_only_cats, `🔴 SRC-CATS-UNTOUCHED ${rid}`);
  assert.strictEqual('weekend_only_cats' in a.built.structure, 'weekend_only_cats' in b.built.structure, `🔴 SRC-CATS-UNTOUCHED ${rid}: an absent list stays ABSENT (never an authored [])`);
  // the candidate a publish validates
  assert.strictEqual(candidateSource(rid, { items: a.built.items, extras: pop.extras, structure: a.built.structure, key_mode: a.built.key_mode, extras_model: a.built.extras_model }).extras_model, MODEL[rid], `🔴 SRC-CANDIDATE ${rid}`);
  assert.strictEqual('extras_model' in candidateSource(rid, { items: b.built.items, extras: seeded.extras, structure: b.built.structure, key_mode: b.built.key_mode }), false);
  assert.doesNotThrow(() => assertBuiltValid(rid, { ...a.built, extras: pop.extras }, 'test'), `🔴 SRC-BUILT-VALID ${rid}: the built populated candidate passes the publish validation`);
  ok(`${rid}: the model and the statement ride through the real build into the publish candidate; the rest of the build is byte-identical; weekend_only_cats untouched`);

  // ── the source accounting knows extras_model (r4 §6: at the base a pre-population draft was refused structure_unexplained) ──
  assert.doesNotThrow(() => accountLeaves({ next: seeded, stored: pop }), `🔴 ACCOUNT-MODEL ${rid}: a draft loaded before population, saved after it, is not «unexplained»`);
  assert.doesNotThrow(() => accountLeaves({ next: pop, stored: seeded }));
  assert.throws(() => accountLeaves({ next: { ...clone(pop), extras_modle: 'qty' }, stored: pop }), (e) => e.code === 'structure_unexplained' || /structure_unexplained|not one the menu editor/.test(String(e.message)), `control ${rid}: an unknown top-level field is still unexplained`);
  ok(`${rid}: the source accounting accepts extras_model appearing or absent; an unknown field is still refused`);
}

// La Musa in particular (r5 §1): populated, its weekend_only_cats stays absent end to end
{
  const pop = populated(buildSourceFromCode('la_musa'), 'la_musa');
  assert.strictEqual(pop.structure.weekend_only_cats, undefined, 'premise: La Musa authors no weekend list');
  const { built } = buildSourceCandidate('la_musa', pop);
  assert.strictEqual('weekend_only_cats' in built.structure, false, '🔴 SRC-LAMUSA-NO-LIST: the build never invents a weekend list for a restaurant that has none');
  ok('La Musa: statement present, weekend_only_cats absent in the source and in the build');
}
console.log(`\npricing-pair-source: OK (${n})`);
