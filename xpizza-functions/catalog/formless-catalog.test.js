'use strict';
// B12 (PLAN-5f-B12-deformed-builder r0 §4, r1 §2 / §6, r4 §2–§3) — A RESTAURANT WITH NO SHIPPED ORDER FORM can author,
// validate, build, publish and SERVE products, by the same code and the same rules as the two that have one.
//
// The catalog is created by the real createBrandCatalog (G7a A1) and belongs to an on/off brand, so every request goes
// through the REAL front door of a branch (authorizeCatalogEdit over grants the real roster writer wrote) and lands at the
// BRAND's catalog id. Its starting source is the ONE authored input here (two named categories with one starter dish each,
// stating the platform's pricing pair and weekend policy exactly as createBrandCatalog wrote them): no real writer takes
// an empty catalog to its first product before B12b / B13, and their plans own that cell. From there everything runs
// through the real cores: the live builder, the publisher, getEditableCatalog, editCatalog, publishEdited, the served menu.
// Run: node catalog/formless-catalog.test.js
const assert = require('node:assert');
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'k'.repeat(32);
const { makeDb } = require('./firestore-fake');
const { createFakeDb } = require('../merchant/_fake-db');
const { Timestamp } = require('firebase-admin/firestore');
const F1 = require('../brands/brand-model');
const R = require('../access/roster');
const BC = require('./brand-catalog');
const V = require('./renderer-vocabulary');
const { sourceRefOf, validateSource, canonicalize, rendererContract, SCHEMA_VERSION } = require('./source-store');
const { buildSourceCandidate } = require('./candidate-validate');
const { publishVersion } = require('./catalog-publish');
const { authorizeCatalogEdit } = require('./catalog-edit-auth');
const { editCatalogCore } = require('./edit-catalog-handler');
const { publishEditedCore } = require('./publish-edited-handler');
const { getEditableCatalogCore } = require('./portal-reads');
const PR = require('./publish-request');
const CF = require('./catalog-firestore');
const PM = require('./public-menu');
const { getRestaurantMenu } = require('./catalog-menu');
const { addProductIo } = require('./add-product-io');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('formless-catalog: FAILED — exited without completing'); process.exitCode = 1; } });
const clone = (o) => JSON.parse(JSON.stringify(o));
const quiet = async (f) => { const keep = [console.log, console.warn, console.error]; console.log = console.warn = console.error = () => {}; try { return await f(); } finally { [console.log, console.warn, console.error] = keep; } };
const show = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`;

const BRAND = 'marca'; const LOC = 'mc_centro'; const OWNER = 'ownerM1';
// the one authored input: what the brand's catalog holds when its menu work starts
const starterOf = (boot) => ({
  restaurant_id: BRAND, schema_version: SCHEMA_VERSION, key_mode: boot.key_mode, extras_model: boot.extras_model,
  items: [
    { key: 'plato_inicial', price: 250, display: { id: 'plato_inicial', name: 'Plato Inicial', cat: 'entradas', price: 250, desc: 'El primero' } },
    { key: 'plato_fuerte', price: 400, display: { id: 'plato_fuerte', name: 'Plato Fuerte', cat: 'platos', price: 400, desc: 'El segundo' } },
  ],
  extras: [],
  structure: { categories: [{ id: 'entradas', name: 'Entradas' }, { id: 'platos', name: 'Platos' }], item_order: ['plato_inicial', 'plato_fuerte'], weekend_policy: boot.structure.weekend_policy },
});

async function world(mutateStarter = null) {
  const fs = makeDb();
  const brandRec = { name: 'Marca', active: true, locations: { [LOC]: 'member' }, activation: { state: 'on', since: 1 } };
  assert.deepStrictEqual(F1.validateBrand(BRAND, brandRec).errors || [], [], 'premise — a valid on/off brand record');
  const rtdb = createFakeDb({ brands: { [BRAND]: brandRec }, restaurants: { [LOC]: { identity: { brand_id: BRAND, name: 'Marca Centro', active: true, prep_default_min: 20, version: 1 } } }, platform_config: { membership_writes_enabled: true } });
  let T = 1000;
  const own = await R.mutateRoster({ db: rtdb, now: () => ++T }, BRAND, { kind: 'cli', operator: 'b12' }, { type: 'bootstrap_owner', uid: OWNER, profile: { name: 'Dueña', email: `${OWNER}@b12.example` } });
  assert.ok(own && own.ok, `setup — the owner: ${JSON.stringify(own)}`);
  assert.deepStrictEqual(await BC.createBrandCatalog(fs, BRAND), { ok: true, outcome: 'created' }, 'premise — the catalog is created by the ONE creation step');
  const boot = (await sourceRefOf(fs, BRAND).get()).data();
  assert.deepStrictEqual([boot.key_mode, boot.extras_model, boot.structure.weekend_policy], ['id', 'qty', { authored: true }], 'premise — the created catalog states the platform pair and the authored weekend policy');
  const starter = starterOf(boot); if (mutateStarter) mutateStarter(starter);
  const seed = canonicalize(starter);
  validateSource(seed, BRAND);
  const { inputs, built } = buildSourceCandidate(BRAND, clone(seed));
  await quiet(() => publishVersion(fs, BRAND, { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: 'b12', key_mode: built.key_mode, extras_model: built.extras_model }, { expected: { activeVersionId: null } }));
  await sourceRefOf(fs, BRAND).set(seed);
  const authorize = (r, q) => authorizeCatalogEdit({ db: rtdb, verifyIdToken: async () => ({ uid: OWNER, email: `${OWNER}@b12.example` }) }, q, r);
  const rq = (m) => ({ method: m, query: { restaurantId: LOC }, get: (h) => (String(h).toLowerCase() === 'authorization' ? 'Bearer t' : undefined) });
  const readActiveBuilt = async (r) => PR.readActiveBuiltFrom(fs, r);
  const toPrecondition = (v) => { if (typeof v !== 'string') return v; const [a, b] = v.split('.'); return /^\d+$/.test(a || '') && /^\d+$/.test(b || '') ? new Timestamp(Number(a), Number(b)) : v; };
  const io = addProductIo({ fs, rtdb });
  const get = () => quiet(() => getEditableCatalogCore({ db: rtdb, fsdb: fs, readActiveVersionId: CF.getActiveVersionId, readActiveBuilt, authorize, now: () => 6000 }, rq('GET')));
  const save = (source, t) => quiet(() => editCatalogCore({ db: fs, authorize, readActiveBuilt, toPrecondition, addProduct: io }, { restaurantId: LOC, source, baseSourceUpdateTime: t }, rq('POST')));
  const publish = (s) => quiet(() => publishEditedCore({ db: fs, authorize, readActiveBuilt, readDraft: (r) => PR.readDraftFrom(fs, r), publishVersion, addProduct: io },
    { restaurantId: LOC, token: s.body.token, fiscalAck: true, acknowledgedChanges: ((s.body.diff && s.body.diff.largeChangeSet) || []).map((l) => ({ key: l.key, surface: l.surface })) }, rq('POST')));
  const served = () => quiet(() => PM.buildPublicMenu(fs, BRAND, { known: new Set([BRAND]), isActive: async () => true, overlayIdentity: false }));
  const stored = async () => (await sourceRefOf(fs, BRAND).get()).data();
  return { fs, rtdb, get, save, publish, served, stored, built };
}
let REF = 0;
const withNew = (source, cat, extra = {}) => { const s = clone(source); const ref = `tmp:b12b12b1-${String(REF += 1).padStart(4, '0')}`; s.items.push({ ref, price: 300, display: { cat, name: `Plato Nuevo ${REF}`, price: 300, desc: 'nuevo', ...extra } }); s.structure.item_order.push(ref); return s; };
const pairOf = (source) => [source.key_mode, source.extras_model, source.structure.weekend_policy];
const PAIR = ['id', 'qty', { authored: true }];

(async () => {
  {   // ── the contract of a form-less catalog is derived from ITS OWN declared categories + the shared vocabulary ────────
    const w = await world();
    const src = await w.stored();
    const c = rendererContract(BRAND, src);
    assert.deepStrictEqual([c.categoriesNamed, c.renderedCategories, [...c.badges], [...c.choiceBadges]], [true, ['entradas', 'platos'], [...V.SHARED_BADGES], [...V.SHARED_CHOICE_BADGES]],
      '🔴 named categories; the declared categories in order; the shared card badges; the shared choice marker');
    assert.throws(() => rendererContract(BRAND), /has no shipped renderer, so its contract is derived from the catalog being judged/, '🔴 with no source to judge, the form-less contract is refused — never guessed empty');
    assert.throws(() => rendererContract(BRAND, { structure: {} }), /derived from the catalog being judged/, 'a source with no categories list is refused too');
    // never the dishes' own `cat` values: a category is rendered because the STRUCTURE declares it
    const lying = clone(src); lying.items[0].display.cat = 'fantasma';
    assert.deepStrictEqual(rendererContract(BRAND, lying).renderedCategories, ['entradas', 'platos'], '🔴 the rendered categories come from the declared structure, not from what the dishes say');
    const g = await w.get();
    assert.strictEqual(g.status, 200, show(g));
    assert.deepStrictEqual([g.body.renderedCategories, g.body.choiceBadges], [['entradas', 'platos'], ['recommended']], '🔴 getEditableCatalog lists the declared categories and the choice marker');
    assert.ok(!('card_badges' in g.body) && !('choice_recommended' in g.body), '🔴 no new response field (r2 §2)');
    ok('the form-less contract: named + declared categories, the shared badges, «recommended» on a choice; the editor read states them');
  }

  {   // ── a product in a DECLARED category: saved, published, served — the pricing pair asserted at that step ──────────────
    const w = await world();
    const g = await w.get();
    const s = await w.save(withNew(g.body.source, 'platos'), g.body.sourceUpdateTime);
    assert.strictEqual(s.status, 200, `🔴 a new product in a declared category is accepted: ${show(s)}`);
    const added = s.body.source.items.at(-1);
    assert.ok(!('ref' in added) && typeof added.key === 'string' && added.key && added.key !== added.display.name, `🔴 the product is keyed by an id, never by its name (${added.key})`);
    assert.deepStrictEqual(pairOf(s.body.source), PAIR, '🔴 PAIR at the first-product step: the source still states id + qty and the authored weekend policy');
    assert.deepStrictEqual(pairOf(await w.stored()), PAIR, '🔴 and so does the STORED draft');
    const p = await w.publish(s);
    assert.strictEqual(p.status, 200, `🔴 it publishes: ${show(p)}`);
    assert.deepStrictEqual(p.body.diff.added.map((a) => a.key), [added.key]);
    const menu = await quiet(() => getRestaurantMenu(w.fs, BRAND));
    assert.deepStrictEqual([menu.keyMode, menu.extrasModel], ['id', 'qty'], '🔴 the published version carries the pair');
    assert.ok(menu.items.some((i) => i.key === added.key && i.price === 300), 'the version holds the product at its price');
    const body = (await w.served()).body;
    assert.ok(body.dishes.some((d) => d.name === added.display.name && d.cat === 'platos'), '🔴 the product is SERVED');
    assert.deepStrictEqual(body.categories, [{ id: 'entradas', name: 'Entradas' }, { id: 'platos', name: 'Platos' }]);
    ok('a product added to a declared category is saved, published and served; the pair (id + qty + authored policy) holds at that step');
  }

  {   // ── an UNDECLARED category is refused, and nothing is stored ────────────────────────────────────────────────────────
    const w = await world();
    const g = await w.get(); const before = await w.stored();
    const s = await w.save(withNew(g.body.source, 'postres'), g.body.sourceUpdateTime);
    assert.strictEqual(s.status, 400, `🔴 an undeclared category is refused: ${show(s)}`);
    assert.match(`${s.body.error} ${s.body.detail || ''}`, /category_not_renderable|references unknown category postres/, 'refused on the category');
    assert.deepStrictEqual(await w.stored(), before, '🔴 nothing was stored');
    ok(`a product in a category the catalog does not declare is refused (${s.body.error}); nothing is stored`);
  }

  {   // ── a MOVE between declared categories ──────────────────────────────────────────────────────────────────────────────
    const w = await world();
    const g = await w.get();
    const s1 = await w.save(withNew(g.body.source, 'platos'), g.body.sourceUpdateTime);
    assert.strictEqual(s1.status, 200, show(s1));
    assert.strictEqual((await w.publish(s1)).status, 200);
    const g2 = await w.get();
    const moved = clone(g2.body.source); const it = moved.items.at(-1); it.display.cat = 'entradas';
    const s2 = await w.save(moved, g2.body.sourceUpdateTime);
    assert.strictEqual(s2.status, 200, `🔴 a move between declared categories is accepted: ${show(s2)}`);
    const p2 = await w.publish(s2);
    assert.strictEqual(p2.status, 200, show(p2));
    assert.ok(p2.body.diff.changed.some((c) => c.key === it.key && c.field === 'cat' && c.old === 'platos' && c.new === 'entradas'), '🔴 the review states the move');
    assert.ok((await w.served()).body.dishes.some((d) => d.name === it.display.name && d.cat === 'entradas'), 'and the moved product is served in its new category');
    ok('a product moves between two declared categories: saved, published, served');
  }

  {   // ── badges: the shared card badges, and nothing else ────────────────────────────────────────────────────────────────
    const w = await world();
    const g = await w.get();
    for (const badge of V.SHARED_BADGES) {
      const src = clone(g.body.source); src.items[0].display.tags = [badge];
      assert.doesNotThrow(() => validateSource(canonicalize(src), BRAND), `🔴 the shared card badge ${badge} is accepted on a dish`);
    }
    for (const badge of ['most_ordered', 'price_pending', 'recommended', 'made_up']) {
      const src = clone(g.body.source); src.items[0].display.tags = [badge];
      assert.throws(() => validateSource(canonicalize(src), BRAND), new RegExp(`tag ${badge} is not a badge the renderer can select, so it would render nothing`), `🔴 ${badge} is refused on a dish, with today's message`);
    }
    {   // a badge DEFINITION outside the shared set is refused, with today's message
      const src = clone(g.body.source); src.structure.badges = { made_up: { label: 'X', cls: 'x' } };
      assert.throws(() => validateSource(canonicalize(src), BRAND), /badge made_up is not one the renderer can select/, '🔴 a definition outside the shared set is refused');
    }
    // through the real save: a new product carrying a shared badge is accepted, one carrying another is refused and not stored
    const good = await w.save(withNew(g.body.source, 'platos', { tags: [V.SHARED_BADGES[0]] }), g.body.sourceUpdateTime);
    assert.strictEqual(good.status, 200, `🔴 a new product with a shared badge saves: ${show(good)}`);
    const g2 = await w.get(); const before = await w.stored();
    const bad = await w.save(withNew(g2.body.source, 'platos', { tags: ['most_ordered'] }), g2.body.sourceUpdateTime);
    assert.strictEqual(bad.status, 400, `🔴 a new product with a badge outside the shared set is refused: ${show(bad)}`);
    assert.deepStrictEqual(await w.stored(), before, 'nothing was stored');
    ok(`card badges: ${V.SHARED_BADGES.join(', ')} accepted; most_ordered / price_pending / recommended / an unknown one refused on a dish`);
  }

  {   // ── a category without a name is refused (the customer app prints names) ────────────────────────────────────────────
    const w = await world();
    const g = await w.get(); const before = await w.stored();
    const src = clone(g.body.source); delete src.structure.categories[1].name;
    assert.throws(() => validateSource(canonicalize(src), BRAND), /name/, '🔴 a nameless category is refused by the validator');
    const s = await w.save(src, g.body.sourceUpdateTime);
    assert.ok(s.status >= 400 && s.status < 500, `🔴 and by the save: ${show(s)}`);
    assert.deepStrictEqual(await w.stored(), before, 'nothing was stored');
    ok('a category without a name is refused; nothing is stored');
  }

  {   // ── the carry set: photo flags are stated per item and SERVED (r1 §2), for every form-less catalog alike ─────────────
    const w = await world((starter) => { starter.items[0].has_photo = true; });
    assert.deepStrictEqual(w.built.items.map((i) => [i.key, i.has_photo]), [['plato_inicial', true], ['plato_fuerte', false]], '🔴 the build states has_photo per item — true and an explicit false');
    const menu = await quiet(() => getRestaurantMenu(w.fs, BRAND));
    assert.deepStrictEqual(menu.items.map((i) => i.has_photo), [true, false], 'the published version holds the flags');
    const r = await w.served();
    assert.deepStrictEqual(r.body.has_photo, ['plato_inicial'], '🔴 served, in the projection\'s representation (the keys whose flag is true) — not public_menu_unavailable');
    const keys = Object.keys(r.body);
    assert.ok(keys.indexOf('has_photo') > keys.indexOf('categories'), 'placed after the categories');
    // two flags true ⇒ SORTED
    const w2 = await world((starter) => { starter.items[0].has_photo = true; starter.items[1].has_photo = true; });
    assert.deepStrictEqual((await w2.served()).body.has_photo, ['plato_fuerte', 'plato_inicial'], '🔴 the array is sorted');
    assert.strictEqual(V.carryOf(BRAND), V.FORMLESS_CARRY, 'premise — the brand catalog reads the shared carry set');
    ok('photo flags: stated per item by the build (true and explicit false), published, and served as the sorted array of flagged keys');
  }

  FINISHED = true;
  console.log(`\nformless-catalog: OK (${n})`);
})().catch((e) => { console.error('formless-catalog FAILED:', (e && e.stack) || e); process.exitCode = 1; });
