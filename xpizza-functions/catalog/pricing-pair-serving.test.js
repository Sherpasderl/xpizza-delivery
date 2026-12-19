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
    // COMMIT A SERVES EXACTLY AS BEFORE (rule 27; Codex #738 P1-1). A value the record should not hold is carried AS STORED and
    // changes nothing about the read: same docs, same key mode, no refusal — only the shadow's resolution calls it invalid.
    for (const patch of [...['each', '', 7, { m: 'qty' }].map((bad) => ({ extras_model: bad })), ...[{ authored: false }, { keys: ['a'] }, { authored: true, keys: 'a' }, 'x', []].map((bad) => ({ weekend_policy: bad }))]) {
      const got = await readVersionDocs(fakeDb(versionTree('tb_r', 'v1', { key_mode: 'id', ...patch })), 'tb_r', 'v1').catch((e) => ({ threw: String(e && e.message) }));
      const { meta, ...rest } = got;
      assert.deepStrictEqual(rest, none, `🔴 SERVE-RECORD-AS-STORED: ${JSON.stringify(patch)} never changes or refuses the read (${got.threw || ''})`);
      assert.deepStrictEqual(meta, patch, '🔴 SERVE-RECORD-AS-STORED: carried as stored, uninterpreted');
    }
    assert.deepStrictEqual(require('./pricing-meta').resolvePricingMeta({ record: { key_mode: 'id', extras_model: 'each' } }), { missing: true, why: 'version_invalid' }, 'the resolution — the shadow\'s — is where a bad value is named');
    // NO PROFILE ANYWHERE: a populated profile adds nothing on the flat route or beside a version, and a malformed one is not even looked at
    for (const profile of [{ pricing_key_mode: 'id', pricing_extras_model: 'qty' }, { pricing_key_mode: 'id', pricing_extras_model: 'each' }]) {
      assert.strictEqual('meta' in (await readFlatDocs(fakeDb(flatTree('tb_r', profile)), 'tb_r')), false, '🔴 SERVE-NO-PROFILE flat: the profile\'s model is not carried');
      const flatRoute = await getRestaurantDocs(fakeDb(flatTree('tb_r', profile)), 'tb_r');
      assert.deepStrictEqual([flatRoute.versionId, 'meta' in flatRoute], [null, false], '🔴 SERVE-NO-PROFILE flat route');
      const legacy = await getRestaurantDocs(fakeDb({ ...versionTree('tb_r', 'v1', { key_mode: 'id' }, { name: 'TB', ...profile }), 'restaurants/tb_r/meta/active_version': { version: 'v1', generation: 1 } }), 'tb_r');
      assert.strictEqual('meta' in legacy, false, '🔴 SERVE-NO-PROFILE: a legacy version carries nothing from the profile');
    }
    const both = await getRestaurantDocs(fakeDb({ ...versionTree('tb_r', 'v1', { key_mode: 'id', extras_model: 'qty', weekend_policy: POLICY }, { name: 'TB', pricing_key_mode: 'id', pricing_extras_model: 'count_once' }), 'restaurants/tb_r/meta/active_version': { version: 'v1', generation: 1 } }), 'tb_r');
    assert.deepStrictEqual(both.meta, { extras_model: 'qty', weekend_policy: POLICY }, '🔴 SERVE-RECORD-ONLY: the bundle is the record\'s own');
    // THE ADVISOR'S CELL — a profile document that STALLS forever, and one that FAILS: the versioned read and the prices the real
    // resolver serves are identical to a healthy database's, promptly (the pricing deadline is 1,500 ms), and the profile
    // document is never asked for at all.
    {
      const tree = () => ({ ...versionTree('tb_r', 'v1', { key_mode: 'id', extras_model: 'qty', weekend_policy: POLICY }, { name: 'TB', pricing_key_mode: 'id', pricing_extras_model: 'qty' }), 'restaurants/tb_r/meta/active_version': { version: 'v1', generation: 1 } });
      const withProfile = (behaviour) => { const db = fakeDb(tree()); const col = db.collection; const seen = { reads: 0 };
        db.collection = (c) => { const r = col(c); const doc = r.doc; r.doc = (id) => { const d = doc(id); return c === 'restaurants' ? { collection: d.collection, get: () => { seen.reads += 1; return behaviour(); } } : d; }; return r; };
        return { db, seen }; };
      const priced = async (db) => { const t0 = Date.now(); const tables = await createPricingResolver({ reader: createCatalogReader({ getRestaurantDocs: (r) => getRestaurantDocs(db, r) }), alarm: () => {} }).getPricingTables('tb_r');
        return { ms: Date.now() - t0, menu: tables && tables.menu, extras: tables && tables.extras, keyMode: MP.keyModeOfTables(tables), meta: MP.pricingMetaOfTables(tables) }; };
      const healthy = await priced(fakeDb(tree()));
      assert.deepStrictEqual([healthy.menu, healthy.keyMode], [ITEMS, 'id'], 'premise: the healthy database prices');
      for (const [label, behaviour] of [['stalled', () => new Promise(() => {})], ['failing', () => Promise.reject(new Error('UNAVAILABLE'))]]) {
        const { db, seen } = withProfile(behaviour);
        const docs = await Promise.race([getRestaurantDocs(db, 'tb_r'), new Promise((r) => setTimeout(() => r({ timedOut: true }), 400))]);
        assert.deepStrictEqual([docs.timedOut, docs.versionId, docs.itemDocs && docs.itemDocs.length], [undefined, 'v1', 2], `🔴 SERVE-PROFILE-INDEPENDENT ${label}: the versioned read does not wait on the profile`);
        const got = await Promise.race([priced(db), new Promise((r) => setTimeout(() => r({ timedOut: true }), 1000))]);
        assert.strictEqual(got.timedOut, undefined, `🔴 SERVE-PROFILE-INDEPENDENT ${label}: prices are served well inside the 1,500 ms deadline`);
        const { ms: _a, ...g } = got; const { ms: _b, ...h } = healthy;
        assert.deepStrictEqual(g, h, `🔴 SERVE-PROFILE-INDEPENDENT ${label}: availability and prices identical to a healthy database`);
        assert.strictEqual(seen.reads, 0, `🔴 SERVE-PROFILE-INDEPENDENT ${label}: served pricing never reads the profile document`);
      }
    }
    ok('A: the record\'s own model + policy surface as stored; absent adds nothing; a bad value refuses nothing; the profile is never read — stalled or failing, prices are identical and prompt');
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
      // commit B: a version with no pair is never served — fail closed (catalog/pricing-tables.js), on the live read…
      await assert.rejects(mk({ menu: { tb_slug: 120 }, extras: {}, versionId: 'v1', seq: 4 }, null).getPricingTables('tb_r'), /pricing_unavailable: tb_r — pricing_mode_missing/, '🔴 SERVE-NO-PAIR: no bundle ⇒ refused');
      await assert.rejects(mk({ menu: { tb_slug: 120 }, extras: {}, versionId: 'v1', seq: 4, keyMode: 'id' }, null).getPricingTables('tb_r'), /pricing_mode_missing/, '🔴 SERVE-NO-PAIR: a key mode alone ⇒ refused');
      await assert.rejects(mk({ menu: { tb_slug: 120 }, extras: {}, versionId: 'v1', seq: 4, keyMode: 'name', meta: { extras_model: 'qty' } }, null).getPricingTables('tb_r'), /pricing_mode_missing/, '🔴 SERVE-NO-PAIR: an invalid pair (name + qty) ⇒ refused');
    }
    const down = (mirror, warm) => { const l = createSnapshotFallback({ mirrorReader: async () => mirror }); if (warm) l.recordActive('tb_r', 'v1', 4); return createPricingResolver({ reader: { getTables: async () => { throw new Error('boom'); } }, ladder: l }).getPricingTables('tb_r'); };
    const M = { version: 'v1', seq: 4, rid: 'tb_r', menu: { tb_slug: 120 }, extras: {}, key_mode: 'id' };
    const servedOr = (p, L) => p.catch((e) => assert.fail(`${L} — refused: ${String(e && e.message).slice(0, 120)}`));
    for (const warm of [false, true]) {
      assert.deepStrictEqual(MP.pricingMetaOfTables(await servedOr(down({ ...M, extras_model: 'qty', weekend_policy: POLICY }, warm), `🔴 SERVE-MIRROR (${warm ? 'warm' : 'cold'}): a mirror with its pair and policy is served`)), { extras_model: 'qty', weekend_policy: POLICY }, `🔴 SERVE-MIRROR (${warm ? 'warm' : 'cold'}): the mirror's model and policy are served`);
      // the database DROPS an empty list: the wrapper alone is the authored-empty policy
      assert.deepStrictEqual(MP.pricingMetaOfTables(await servedOr(down({ ...M, extras_model: 'count_once', weekend_policy: { authored: true } }, warm), `🔴 SERVE-MIRROR-EMPTY (${warm ? 'warm' : 'cold'}): served`)), { extras_model: 'count_once', weekend_policy: { authored: true } }, `🔴 SERVE-MIRROR-EMPTY (${warm ? 'warm' : 'cold'})`);
      // …and on the mirror: one with no model, or a model outside the domain, is refused — never priced by a guess
      await assert.rejects(down(M, warm), /pricing_mode_missing/, `🔴 SERVE-MIRROR-NO-PAIR (${warm ? 'warm' : 'cold'}): a mirror with neither is refused`);
      for (const patch of [{ extras_model: 'each' }, { extras_model: 3 }]) await assert.rejects(down({ ...M, ...patch }, warm), /pricing_mode_missing/, `🔴 SERVE-MIRROR-BAD-MODEL (${warm ? 'warm' : 'cold'}): ${JSON.stringify(patch)} is refused`);
      // a bad weekend policy beside a valid pair: the mirror stays usable with the same prices; the policy reads as UNKNOWN
      // (catalog/weekend-policy.js), so the weekend verdict refuses a weekday order rather than open the gate
      const plain = await down({ ...M, extras_model: 'qty' }, warm);
      for (const patch of [{ weekend_policy: { authored: false } }, { weekend_policy: { keys: ['a'] } }, { weekend_policy: 'x' }, { weekend_policy: { authored: true, keys: [''] } }]) {
        const got = await down({ ...M, extras_model: 'qty', ...patch }, warm).catch((e) => ({ threw: String(e && e.message) }));
        assert.strictEqual(got.threw, undefined, `🔴 SERVE-MIRROR-BAD-POLICY (${warm ? 'warm' : 'cold'}): ${JSON.stringify(patch)} — the mirror stays usable (a bad policy is UNKNOWN, never «no mirror»)`);
        assert.deepStrictEqual([got.threw, got.menu, got.extras, MP.pairOfTables(got)], [undefined, plain.menu, plain.extras, MP.pairOfTables(plain)], `🔴 SERVE-MIRROR-BAD-POLICY (${warm ? 'warm' : 'cold'}): ${JSON.stringify(patch)} changes no price and no pair`);
        assert.strictEqual(require('./weekend-policy').readPublished((MP.pricingMetaOfTables(got) || {}).weekend_policy), null, '…and the policy reads as UNKNOWN, never «no restriction»');
        assert.deepStrictEqual(MP.weekendOnlyViolation([{ id: 'tb_slug', qty: 1 }], 'tb_r', Date.UTC(2026, 8, 7, 18), null, got), { refused: 'menu_updating' }, '…so a weekday order is refused');
      }
    }
    ok('C+D: callers get the legacy object byte-for-byte; the bundle rides as a hidden frozen symbol on live, last-good, mirror and cold mirror; no pair or a bad model ⇒ refused; a bad policy changes no price and reads as unknown');
  }

  // ── D2 (Codex #744 P1): an INVALID key mode on the ACTIVE version is a TERMINAL refusal — never a reader failure ──
  // The REAL reader (the version read that refuses a malformed key mode) under the PRODUCTION ladder, with a perfectly valid
  // mirror and a remembered last-good beside it: nothing may be served from either. A validation error says the restaurant's
  // live version is wrong; an outage says we could not read it. Only the second may fall back.
  {
    const dbOf = (record) => fakeDb({ ...versionTree('tb_r', 'v1', record), 'restaurants/tb_r/meta/active_version': { version: 'v1', generation: 1 } });
    const MIRROR = { version: 'v1', seq: 4, rid: 'tb_r', menu: { tb_slug: 120 }, extras: {}, key_mode: 'id', extras_model: 'qty', weekend_policy: POLICY };
    const resolverOf = (db, { warm = false, lastGood = false } = {}) => {
      const alarms = []; const ladder = createSnapshotFallback({ mirrorReader: async () => MIRROR });
      if (warm) ladder.recordActive('tb_r', 'v1', 4);
      if (lastGood) ladder.recordGood('tb_r', { versionId: 'v1', seq: 4, menu: { tb_slug: 120 }, extras: {}, keyMode: 'id', meta: { extras_model: 'qty', weekend_policy: POLICY } });
      return { alarms, run: () => createPricingResolver({ reader: createCatalogReader({ getRestaurantDocs: (r) => getRestaurantDocs(db, r) }), alarm: (kind) => { alarms.push(kind); }, ladder }).getPricingTables('tb_r') };
    };
    // the control: the same ladder DOES serve its mirror when the read genuinely fails (so the refusal below is not a dead ladder)
    const outage = resolverOf({ collection: () => { throw new Error('firestore down'); } });
    assert.deepStrictEqual(MP.pairOfTables(await outage.run()), { key_mode: 'id', extras_model: 'qty' }, '🔴 SERVE-ACTIVE-INVALID control: a real read failure is served from the mirror');
    assert.deepStrictEqual(outage.alarms, ['catalog_read_failed']);
    for (const bad of ['slug', 7, '', true]) for (const shape of [{}, { warm: true }, { warm: true, lastGood: true }]) {
      const L = `${JSON.stringify(bad)} ${JSON.stringify(shape)}`;
      const r = resolverOf(dbOf({ key_mode: bad, extras_model: 'qty', weekend_policy: POLICY }), shape);
      const got = await r.run().then((t) => ({ served: MP.pairOfTables(t) }), (e) => ({ refused: String(e && e.message) }));
      assert.strictEqual(got.served, undefined, `🔴 SERVE-ACTIVE-INVALID ${L}: an invalid key mode on the active version is never priced from the mirror or last-good`);
      assert.match(got.refused, /^pricing_unavailable: tb_r — pricing_mode_missing \(key_mode_invalid\)/, `🔴 SERVE-ACTIVE-INVALID-CODE ${L}: the refusal is the pair's own (terminal)`);
      assert.deepStrictEqual(r.alarms, ['pricing_mode_missing'], `🔴 SERVE-ACTIVE-INVALID-ALARM ${L}: one alert, the pair's — not «the catalog could not be read»`);
    }
    ok('D2: an invalid key mode on the ACTIVE version is refused (pricing_mode_missing) on a cold, a warm and a last-good instance — the ladder is never asked');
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
