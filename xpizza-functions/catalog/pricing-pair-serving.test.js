'use strict';
// B5 (PLAN r0 §1.2, r1 §1, r4 §4, r7 addendum A2) — the extras model, the weekend policy and the profile's pair ride every
// SERVING route beside the key mode, as ONE hidden bundle (`meta`), with no change to what any caller sees:
//   A. readVersionDocs surfaces the version RECORD's extras_model + weekend_policy; readFlatDocs the profile's
//      pricing_extras_model; a versioned read also carries the profile's pair (for a legacy version); malformed ⇒ refused.
//   B. createCatalogReader carries the bundle on cold / warm / flat reads, and adds NO field when there is none.
//   C. The resolver hands callers the same { restaurantId, menu, extras } — the bundle is a NON-enumerable symbol — on the
//      live route and on every ladder rung (last-good, mirror, cold mirror).
//   D. A mirror whose model or policy is malformed is an unusable mirror (never a guess, never open).
//   E. The mirror writer persists them only when present; the policy keeps its wrapper.
// Run: node catalog/pricing-pair-serving.test.js
const assert = require('assert');
const { readVersionDocs, readFlatDocs, getRestaurantDocs } = require('./catalog-firestore');
const { createCatalogReader } = require('./catalog');
const { createPricingResolver } = require('./pricing-tables');
const { createSnapshotFallback } = require('./snapshot-fallback');
const { makeRtdbMirror } = require('./mirror-rtdb');
const { integrityDescriptor } = require('./catalog-integrity');
const MP = require('../menu-pricing');
let n = 0; const ok = (m) => console.log(`  ✓ ${++n} ${m}`);

// the Firestore stand-in of catalog/key-mode-serving.test.js, verbatim: exactly as strict as the reads use it
function fakeDb(tree) {
  const at = (p) => tree[p];
  const docRef = (p) => ({ get: async () => ({ exists: at(p) !== undefined, data: () => at(p) }), collection: (c) => colRef(`${p}/${c}`) });
  const colRef = (p) => ({
    doc: (id) => docRef(`${p}/${id}`),
    get: async () => {
      const docs = Object.keys(tree).filter((k) => k.startsWith(`${p}/`) && !k.slice(p.length + 1).includes('/')).map((k) => ({ id: k.slice(p.length + 1), data: () => tree[k] }));
      return { empty: docs.length === 0, docs };
    },
  });
  return { collection: (c) => colRef(c) };
}
const ITEMS = { tb_slug: 120, tb_other: 80 }; const EXTRAS = { tb_x: 15 };
function versionTree(rid, vid, recordExtra, profile = { name: 'TB' }) {
  const desc = integrityDescriptor(ITEMS, EXTRAS);
  const t = { [`restaurants/${rid}`]: profile,
    [`restaurants/${rid}/versions/${vid}`]: { item_count: desc.item_count, extra_count: desc.extra_count, menu_hash: desc.menu_hash, extras_hash: desc.extras_hash, seq: 4, ...recordExtra } };
  for (const [k, p] of Object.entries(ITEMS)) t[`restaurants/${rid}/versions/${vid}/menu_items/${k}`] = { key: k, price: p };
  for (const [k, p] of Object.entries(EXTRAS)) t[`restaurants/${rid}/versions/${vid}/extras/${k}`] = { key: k, price: p };
  return t;
}
function flatTree(rid, profile) {
  const t = { [`restaurants/${rid}`]: profile };
  for (const [k, p] of Object.entries(ITEMS)) t[`restaurants/${rid}/menu_items/${k}`] = { key: k, price: p };
  for (const [k, p] of Object.entries(EXTRAS)) t[`restaurants/${rid}/extras/${k}`] = { key: k, price: p };
  return t;
}
const POLICY = { authored: true, keys: ['tb_slug'] };

(async () => {
  // ── A ──
  {
    const r = await readVersionDocs(fakeDb(versionTree('tb_r', 'v1', { key_mode: 'id', extras_model: 'qty', weekend_policy: POLICY })), 'tb_r', 'v1');
    assert.deepStrictEqual(r.meta, { extras_model: 'qty', weekend_policy: POLICY }, '🔴 SERVE-RECORD: the version record\'s model and policy surface');
    assert.strictEqual(r.keyMode, 'id');
    const none = await readVersionDocs(fakeDb(versionTree('tb_r', 'v1', { key_mode: 'id' })), 'tb_r', 'v1');
    assert.strictEqual('meta' in none, false, '🔴 SERVE-RECORD-LEGACY: a record with neither adds no field');
    const empty = await readVersionDocs(fakeDb(versionTree('tb_r', 'v1', { key_mode: 'id', extras_model: 'count_once', weekend_policy: { authored: true, keys: [] } })), 'tb_r', 'v1');
    assert.deepStrictEqual(empty.meta, { extras_model: 'count_once', weekend_policy: { authored: true, keys: [] } }, 'an authored EMPTY policy surfaces as such');
    for (const bad of ['each', '', 7, { m: 'qty' }]) await assert.rejects(readVersionDocs(fakeDb(versionTree('tb_r', 'v1', { key_mode: 'id', extras_model: bad })), 'tb_r', 'v1'), /extras_model_invalid/, `🔴 SERVE-RECORD-MALFORMED: extras_model ${JSON.stringify(bad)} never serves`);
    for (const bad of [{ authored: false }, { keys: ['a'] }, { authored: true, keys: 'a' }, 'x', []]) await assert.rejects(readVersionDocs(fakeDb(versionTree('tb_r', 'v1', { weekend_policy: bad })), 'tb_r', 'v1'), /weekend_policy_invalid/, `🔴 SERVE-RECORD-MALFORMED: weekend_policy ${JSON.stringify(bad)} never serves`);
    const flat = await readFlatDocs(fakeDb(flatTree('tb_r', { pricing_key_mode: 'id', pricing_extras_model: 'qty' })), 'tb_r');
    assert.deepStrictEqual(flat.meta, { profile: { pricing_key_mode: 'id', pricing_extras_model: 'qty' } }, '🔴 SERVE-FLAT: the profile\'s pair surfaces on the flat route');
    assert.strictEqual('meta' in (await readFlatDocs(fakeDb(flatTree('tb_r', { pricing_key_mode: 'id' })), 'tb_r')), false, 'a profile without the model adds no field');
    await assert.rejects(readFlatDocs(fakeDb(flatTree('tb_r', { pricing_key_mode: 'id', pricing_extras_model: 'each' })), 'tb_r'), /extras_model_invalid/);
    { const flatRoute = await getRestaurantDocs(fakeDb(flatTree('tb_r', { pricing_key_mode: 'id', pricing_extras_model: 'qty' })), 'tb_r');
      assert.deepStrictEqual([flatRoute.versionId, flatRoute.meta], [null, { profile: { pricing_key_mode: 'id', pricing_extras_model: 'qty' } }], '🔴 SERVE-FLAT-ROUTE: the route keeps the flat layout\'s profile pair'); }
    // the versioned ROUTE: the profile's pair rides with a legacy version (one document, read beside the version)
    const legacy = await getRestaurantDocs(fakeDb({ ...versionTree('tb_r', 'v1', {}, { name: 'TB', pricing_key_mode: 'name', pricing_extras_model: 'count_once' }), 'restaurants/tb_r/meta/active_version': { version: 'v1', generation: 1 } }), 'tb_r');
    assert.deepStrictEqual(legacy.meta, { profile: { pricing_key_mode: 'name', pricing_extras_model: 'count_once' } }, '🔴 SERVE-LEGACY-PROFILE: a legacy version carries the profile\'s pair');
    const both = await getRestaurantDocs(fakeDb({ ...versionTree('tb_r', 'v1', { key_mode: 'id', extras_model: 'qty', weekend_policy: POLICY }, { name: 'TB', pricing_key_mode: 'id', pricing_extras_model: 'qty' }), 'restaurants/tb_r/meta/active_version': { version: 'v1', generation: 1 } }), 'tb_r');
    assert.deepStrictEqual(both.meta, { extras_model: 'qty', weekend_policy: POLICY, profile: { pricing_key_mode: 'id', pricing_extras_model: 'qty' } });
    const bare = await getRestaurantDocs(fakeDb({ ...versionTree('tb_r', 'v1', { key_mode: 'id' }), 'restaurants/tb_r/meta/active_version': { version: 'v1', generation: 1 } }), 'tb_r');
    assert.strictEqual('meta' in bare, false, '🔴 SERVE-ROUTE-LEGACY: nothing anywhere ⇒ today\'s shape');
    // commit A: the profile read beside a version may FAIL without touching pricing (the prices do not depend on it)
    {
      const db = fakeDb({ ...versionTree('tb_r', 'v1', { key_mode: 'id' }, { name: 'TB', pricing_key_mode: 'id', pricing_extras_model: 'qty' }), 'restaurants/tb_r/meta/active_version': { version: 'v1', generation: 1 } });
      const col = db.collection; let failed = 0;
      db.collection = (c) => { const r = col(c); const doc = r.doc; r.doc = (id) => { const d = doc(id); return c === 'restaurants' ? { collection: d.collection, get: async () => { failed += 1; throw new Error('UNAVAILABLE'); } } : d; }; return r; };
      const out = await getRestaurantDocs(db, 'tb_r').catch((e) => ({ threw: String(e && e.message) }));
      assert.strictEqual(failed, 1, 'premise: the profile document read failed once');
      assert.deepStrictEqual([out.threw, out.versionId, out.keyMode, out.itemDocs && out.itemDocs.length, 'meta' in out], [undefined, 'v1', 'id', 2, false], '🔴 SERVE-PROFILE-NEVER-BREAKS: a failed profile read leaves the version read exactly as it was');
      const malformed = await getRestaurantDocs(fakeDb({ ...versionTree('tb_r', 'v1', { key_mode: 'id' }, { name: 'TB', pricing_extras_model: 'each' }), 'restaurants/tb_r/meta/active_version': { version: 'v1', generation: 1 } }), 'tb_r');
      assert.strictEqual('meta' in malformed, false, '🔴 SERVE-PROFILE-NEVER-BREAKS: a malformed profile model beside a version is «no profile pair», never a failed read');
    }
    ok('A: the record\'s model + policy, the flat profile\'s pair, and the profile\'s pair beside a version all surface; absent adds nothing; malformed is refused');
  }

  // ── B ──
  {
    const META = { extras_model: 'qty', weekend_policy: POLICY };
    const docsWith = (meta) => async () => ({ versionId: 'v1', seq: 4, itemDocs: [{ key: 'tb_slug', price: 120 }], extraDocs: [], keyMode: 'id', ...(meta ? { meta } : {}) });
    const r1 = createCatalogReader({ getRestaurantDocs: docsWith(META), getActiveVersionId: async () => 'v1', now: () => 1 });
    assert.deepStrictEqual((await r1.getTables('tb_r')).meta, META, '🔴 SERVE-READER cold');
    assert.deepStrictEqual((await r1.getTables('tb_r')).meta, META, '🔴 SERVE-READER warm version-cache hit');
    const r3 = createCatalogReader({ getRestaurantDocs: docsWith(null), now: () => 1 });
    assert.deepStrictEqual(await r3.getTables('tb_r'), { menu: { tb_slug: 120 }, extras: {}, versionId: 'v1', seq: 4, keyMode: 'id' }, '🔴 SERVE-READER-LEGACY: no bundle ⇒ the exact shape of today');
    ok('B: the reader cache carries the bundle on cold and warm reads; absent adds no field');
  }

  // ── C + D ──
  {
    const legacyShape = { restaurantId: 'tb_r', menu: { tb_slug: 120 }, extras: {} };
    const META = { extras_model: 'qty', weekend_policy: POLICY, profile: { pricing_key_mode: 'id', pricing_extras_model: 'qty' } };
    const mk = (cat, ladder) => createPricingResolver({ reader: { getTables: async () => { if (cat instanceof Error) throw cat; return cat; } }, ladder });
    const ladder = createSnapshotFallback({ mirrorReader: async () => null });
    const t = await mk({ menu: { tb_slug: 120 }, extras: {}, versionId: 'v1', seq: 4, keyMode: 'id', meta: META }, ladder).getPricingTables('tb_r');
    assert.deepStrictEqual(MP.pricingMetaOfTables(t), META, '🔴 SERVE-LIVE: the live route carries the bundle');
    assert.deepStrictEqual(Object.keys(t), ['restaurantId', 'menu', 'extras'], '🔴 SERVE-HIDDEN: no enumerable field is added');
    assert.strictEqual(JSON.stringify(t), JSON.stringify(legacyShape), '🔴 SERVE-HIDDEN: serialises byte-identically');
    assert.deepStrictEqual(t, legacyShape);
    assert.strictEqual(Object.getOwnPropertyDescriptor(t, MP.TABLES_PRICING_META).enumerable, false);
    assert.ok(Object.isFrozen(MP.pricingMetaOfTables(t)), 'the bundle is frozen — a consumer cannot alter what priced the request');
    assert.deepStrictEqual(ladder.state.lastGood.get('tb_r').meta, META, '🔴 SERVE-LAST-GOOD: recordGood keeps the bundle');
    const lg = await createPricingResolver({ reader: { getTables: async () => { throw new Error('boom'); } }, ladder }).getPricingTables('tb_r');
    assert.deepStrictEqual(MP.pricingMetaOfTables(lg), META, '🔴 SERVE-LAST-GOOD: the last-good rung serves it');
    {
      const bare = await mk({ menu: { tb_slug: 120 }, extras: {}, versionId: 'v1', seq: 4 }, null).getPricingTables('tb_r');
      assert.strictEqual(Object.getOwnPropertySymbols(bare).includes(MP.TABLES_PRICING_META), false, '🔴 SERVE-LEGACY: no bundle ⇒ no symbol at all');
      assert.strictEqual(MP.pricingMetaOfTables(bare), undefined);
    }
    const down = (mirror, warm) => { const l = createSnapshotFallback({ mirrorReader: async () => mirror }); if (warm) l.recordActive('tb_r', 'v1', 4); return createPricingResolver({ reader: { getTables: async () => { throw new Error('boom'); } }, ladder: l }).getPricingTables('tb_r'); };
    const M = { version: 'v1', seq: 4, rid: 'tb_r', menu: { tb_slug: 120 }, extras: {}, key_mode: 'id' };
    for (const warm of [false, true]) {
      assert.deepStrictEqual(MP.pricingMetaOfTables(await down({ ...M, extras_model: 'qty', weekend_policy: POLICY }, warm)), { extras_model: 'qty', weekend_policy: POLICY }, `🔴 SERVE-MIRROR (${warm ? 'warm' : 'cold'}): the mirror's model and policy are served`);
      // the database DROPS an empty list: the wrapper alone is the authored-empty policy
      assert.deepStrictEqual(MP.pricingMetaOfTables(await down({ ...M, extras_model: 'count_once', weekend_policy: { authored: true } }, warm)), { extras_model: 'count_once', weekend_policy: { authored: true } }, `🔴 SERVE-MIRROR-EMPTY (${warm ? 'warm' : 'cold'})`);
      assert.strictEqual(MP.pricingMetaOfTables(await down(M, warm)), undefined, 'a mirror with neither ⇒ no bundle (today\'s mirror)');
      for (const bad of ['each', 3]) await assert.rejects(down({ ...M, extras_model: bad }, warm), /snapshot_fallback_unavailable/, '🔴 SERVE-MIRROR-MALFORMED: a malformed model is an unusable mirror');
      for (const bad of [{ authored: false }, { keys: ['a'] }, 'x', { authored: true, keys: [''] }]) await assert.rejects(down({ ...M, weekend_policy: bad }, warm), /snapshot_fallback_unavailable/, '🔴 SERVE-MIRROR-MALFORMED: a malformed policy is an unusable mirror, never «no restriction»');
    }
    ok('C+D: callers get the legacy object byte-for-byte; the bundle rides as a hidden frozen symbol on live, last-good, mirror and cold mirror; a malformed mirror value is an unusable mirror');
  }

  // ── E ──
  {
    const writes = []; const w = makeRtdbMirror({ ref: (p) => ({ set: async (v) => { writes.push([p, v]); } }) });
    const base = { version: 'v1', seq: 4, rid: 'tb_r', menu: { tb_slug: 120 }, extras: {} };
    await w('tb_r', { ...base, keyMode: 'id', extrasModel: 'qty', weekendPolicy: { authored: true, keys: [] } });
    await w('tb_r', base);
    assert.strictEqual(writes[0][1].extras_model, 'qty', '🔴 MIRROR-WRITE: the model is persisted');
    assert.deepStrictEqual(writes[0][1].weekend_policy, { authored: true, keys: [] }, '🔴 MIRROR-WRITE: the policy keeps its wrapper (so «authored, none» survives the database dropping the empty list)');
    assert.deepStrictEqual(Object.keys(writes[1][1]), ['version', 'seq', 'rid', 'menu', 'extras', 'at'], '🔴 MIRROR-WRITE-LEGACY: absent ⇒ the mirror payload is today\'s');
    ok('E: the mirror writer persists the model and the wrapped policy only when present');
  }
  console.log(`\npricing-pair-serving: OK (${n})`);
})().catch((e) => { console.error('pricing-pair-serving FAILED:', e); process.exit(1); });
