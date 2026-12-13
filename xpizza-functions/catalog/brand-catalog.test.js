'use strict';
// G7a A1 + B5-ONBOARD (PLAN-5f-B5-ONBOARD r1 §2, r2 §1, r3 §1–§3) — createBrandCatalog: the ONE step that creates a new
// restaurant's catalog. One create-once transaction writes the parent marker, a valid EMPTY bootstrap source and the platform's
// pricing pair (id + qty + the authored weekend policy). Run: node catalog/brand-catalog.test.js
// Through the real function into the in-memory Firestore; the founders' documents come from the real seed builder. What this
// double cannot prove (isolation, rollback, two callers at once) is proven on the emulator: test/brand-catalog.emulator.test.js.
const assert = require('node:assert');
const fsNode = require('node:fs');
const path = require('node:path');
const { makeDb } = require('./firestore-fake');
const BC = require('./brand-catalog');
const PM = require('./pricing-meta');
const WP = require('./weekend-policy');
const { sourceRefOf, validateSource, SCHEMA_VERSION } = require('./source-store');
const { buildSourceFromCode, seededRestaurantIds } = require('../tools/seed-source-store');

let n = 0; const ok = (m) => { n += 1; console.log(`  ✓ ${n} ${m}`); };
const parentOf = (fs, id) => fs.collection('restaurants').doc(id);
const dump = (fs) => JSON.stringify([...fs._raw].sort(([a], [b]) => (a < b ? -1 : 1)).map(([p, v]) => [p, v.data, String(v.updateTime && v.updateTime.toMillis ? `${v.updateTime.seconds}.${v.updateTime.nanoseconds}` : v.updateTime)]));
const rejects = async (p, re, label) => { let e = null; try { await p; } catch (x) { e = x; } assert.ok(e && re.test(String(e.message)), `${label}: ${e && e.message}`); };

(async () => {
  {   // (1) the atomic creation: parent + bootstrap source + the pair, all valid
    const fs = makeDb();
    assert.deepStrictEqual(await BC.createBrandCatalog(fs, 'marca'), { ok: true, outcome: 'created' });
    const [p, s] = [await parentOf(fs, 'marca').get(), await sourceRefOf(fs, 'marca').get()];
    assert.deepStrictEqual(p.data(), { catalog: { kind: 'brand', brand_id: 'marca' }, pricing_key_mode: 'id' }, 'the parent: the brand-catalog marker + the key mode the item writer reads');
    assert.deepStrictEqual(s.data(), { restaurant_id: 'marca', schema_version: SCHEMA_VERSION, state: 'bootstrap', key_mode: 'id', extras_model: 'qty', items: [], extras: [],
      structure: { categories: [], item_order: [], weekend_policy: { authored: true } } }, '🔴 the source: empty, in the bootstrap state, stating EXACTLY id + qty + the authored weekend policy');
    assert.deepStrictEqual([PM.validPair(s.data().key_mode, s.data().extras_model), PM.sourceShape(s.data(), { strict: true }), WP.isStatement(s.data().structure.weekend_policy), s.data().key_mode === p.data().pricing_key_mode],
      [true, { ok: true, shape: 'pair' }, true, true], 'the pair is valid under the pair\'s own validator, strict; the policy is the statement; parent and source agree');
    assert.doesNotThrow(() => BC.validateBootstrapSource(s.data(), 'marca'));
    assert.deepStrictEqual([...fs._raw.keys()].sort(), ['restaurants/marca', 'restaurants/marca/meta/source'], 'exactly two documents; no active pointer, no version');
    ok('creation writes the parent marker, the valid empty bootstrap source and the pair id + qty + authored policy — and nothing else');
  }
  {   // the bootstrap validator: exactly the created state; the published-menu validator stays strict
    const good = BC.bootstrapSource('marca');
    assert.throws(() => validateSource(good, 'marca'), /source_malformed/, 'the STRICT published-menu validator still refuses an empty menu (unchanged)');
    const bad = (label, mut, id = 'marca') => { const x = JSON.parse(JSON.stringify(good)); mut(x); assert.throws(() => BC.validateBootstrapSource(x, id), /bootstrap_malformed/, `🔴 ${label}`); };
    bad('another catalog\'s source', () => {}, 'otra');
    bad('not the bootstrap state', (x) => { delete x.state; });
    bad('a published state', (x) => { x.state = 'published'; });
    bad('count_once in place of qty', (x) => { x.extras_model = 'count_once'; });
    bad('name keys', (x) => { x.key_mode = 'name'; x.extras_model = 'count_once'; });
    bad('no extras model', (x) => { delete x.extras_model; });
    bad('no key mode', (x) => { delete x.key_mode; });
    bad('no weekend policy', (x) => { delete x.structure.weekend_policy; });
    bad('a weekend policy that is not the statement', (x) => { x.structure.weekend_policy = { authored: true, mode: 'x' }; });
    bad('another schema version', (x) => { x.schema_version = SCHEMA_VERSION + 1; });
    bad('an item', (x) => { x.items = [{ key: 'a', price: 1, display: { id: 'a' } }]; });
    bad('an extra', (x) => { x.extras = [{ key: 'e', price: 1 }]; });
    bad('a category', (x) => { x.structure.categories = [{ id: 'c' }]; });
    bad('an item order entry', (x) => { x.structure.item_order = ['a']; });
    bad('an unknown top-level field', (x) => { x.surprise = 1; });
    bad('an unknown structure field', (x) => { x.structure.badges = {}; });
    for (const v of [null, undefined, [], 'x', 7]) assert.throws(() => BC.validateBootstrapSource(v, 'marca'), /bootstrap_malformed/);
    ok('the bootstrap validator accepts exactly the created source (16 departures refused); the published-menu validator is unchanged and strict');
  }
  {   // (2) a second call writes nothing; a FOUNDER's profile and source are byte-identical after a call on their id
    const fs = makeDb();
    for (const rid of seededRestaurantIds()) {
      await parentOf(fs, rid).set({ pricing_key_mode: buildSourceFromCode(rid).key_mode, name: `founder ${rid}` });
      await sourceRefOf(fs, rid).set(buildSourceFromCode(rid));
    }
    assert.ok(seededRestaurantIds().length >= 2, 'premise — both founders are seeded');
    const before = dump(fs);
    for (const rid of seededRestaurantIds()) assert.deepStrictEqual(await BC.createBrandCatalog(fs, rid), { ok: true, outcome: 'already_created' });
    assert.strictEqual(dump(fs), before, '🔴 the founders\' documents — contents AND update times — are untouched; no marker was added');
    assert.deepStrictEqual(await BC.createBrandCatalog(fs, 'marca'), { ok: true, outcome: 'created' });
    const once = dump(fs);
    assert.deepStrictEqual([await BC.createBrandCatalog(fs, 'marca'), await BC.createBrandCatalog(fs, 'marca')], [{ ok: true, outcome: 'already_created' }, { ok: true, outcome: 'already_created' }]);
    assert.strictEqual(dump(fs), once, 'a second and a third call write nothing');
    ok('create-once: a second call writes nothing; a call on a founder\'s id leaves its profile and source byte-identical');
  }
  {   // (5) one-sided collisions: nothing written, no partial second document
    for (const [label, seed] of [
      ['parent only', async (fs) => parentOf(fs, 'marca').set({ pricing_key_mode: 'name' })],
      ['source only', async (fs) => sourceRefOf(fs, 'marca').set({ restaurant_id: 'marca', anything: true })],
    ]) {
      const fs = makeDb(); await seed(fs); const before = dump(fs);
      assert.deepStrictEqual(await BC.createBrandCatalog(fs, 'marca'), { ok: true, outcome: 'already_created' }, label);
      assert.strictEqual(dump(fs), before, `🔴 ${label}: nothing written — the missing half is NOT created beside a document this call did not write`);
    }
    ok('a parent-only and a source-only collision each answer already_created and write nothing');
  }
  {   // (6) a retry after create + a later edit
    const fs = makeDb();
    await BC.createBrandCatalog(fs, 'marca');
    await sourceRefOf(fs, 'marca').set({ ...BC.bootstrapSource('marca'), structure: { categories: [{ id: 'entradas', name: 'Entradas' }], item_order: [], weekend_policy: { authored: true } } });
    await parentOf(fs, 'marca').set({ catalog: { kind: 'brand', brand_id: 'marca' }, pricing_key_mode: 'id', name: 'Marca' });
    const before = dump(fs);
    assert.deepStrictEqual(await BC.createBrandCatalog(fs, 'marca'), { ok: true, outcome: 'already_created' });
    assert.strictEqual(dump(fs), before, 'contents and update times of both documents unchanged');
    ok('a retry after the catalog was edited changes nothing');
  }
  {   // (3) no pair parameter, no restaurant literal; one committed standard
    assert.deepStrictEqual([PM.PLATFORM_PAIR, Object.isFrozen(PM.PLATFORM_PAIR), PM.validPair(PM.PLATFORM_PAIR.key_mode, PM.PLATFORM_PAIR.extras_model)], [{ key_mode: 'id', extras_model: 'qty' }, true, true]);
    assert.strictEqual(BC.createBrandCatalog.length, 2, 'createBrandCatalog(fs, brandId): no third parameter');
    const fs = makeDb();
    for (const extra of [{ key_mode: 'name', extras_model: 'count_once' }, { pair: { key_mode: 'name' } }, 'name', undefined]) await rejects(BC.createBrandCatalog(fs, 'marca', extra), /brand-catalog: takes exactly \(fs, brandId\)/, `🔴 a third argument (${JSON.stringify(extra)}) is refused`);
    assert.strictEqual(fs._raw.size, 0, 'and nothing was written');
    for (const id of ['', null, undefined, 7, 'Marca', 'a b', '../x', '12345', 'x'.repeat(80)]) await rejects(BC.createBrandCatalog(fs, id), /brand-catalog: bad brand id/, `a malformed id (${JSON.stringify(id)}) is refused before any read`);
    assert.strictEqual(fs._raw.size, 0);
    const src = fsNode.readFileSync(path.join(__dirname, 'brand-catalog.js'), 'utf8').split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '').replace(/\s\/\/.*$/, '')).join('\n');
    for (const rid of seededRestaurantIds()) assert.ok(!src.includes(rid), `the module names no restaurant (${rid})`);
    assert.ok(!/['"](id|name|qty|count_once)['"]/.test(src), '🔴 the module states no pair value of its own: the pair is the ONE constant in pricing-meta.js');
    assert.ok(/PLATFORM_PAIR/.test(src) && !/process\.env/.test(src));
    ok('the pair is one committed constant (id + qty); the function takes no pair argument and names no restaurant');
  }
  console.log(`\nbrand-catalog: OK (${n})`);
})().catch((e) => { console.error('brand-catalog FAILED:', e); process.exit(1); });
