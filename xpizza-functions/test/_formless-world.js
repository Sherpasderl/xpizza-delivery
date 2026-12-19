'use strict';
// B12 test worlds (shared by catalog/formless-catalog.test.js and catalog/formless-choice.test.js) — a restaurant's catalog behind
// the REAL cores over the in-memory Firestore / RTDB fakes: getEditableCatalog, editCatalog, publishEdited, the served menu.
//   formlessWorld()   an on/off brand whose catalog the real createBrandCatalog (G7a A1) created; its starting source is the ONE
//                     authored input (two named categories, one starter dish each, the platform pair exactly as created).
//   founderWorld(rid) a restaurant that ships an order form: its source seeded by the form-era seeding tool, as production was.
// Both publish their first version through the live builder + publisher and return the same handle.
const assert = require('node:assert');
const { makeDb } = require('../catalog/firestore-fake');
const { createFakeDb } = require('../merchant/_fake-db');
const { Timestamp } = require('firebase-admin/firestore');
const F1 = require('../brands/brand-model');
const R = require('../access/roster');
const BC = require('../catalog/brand-catalog');
const { sourceRefOf, validateSource, canonicalize, SCHEMA_VERSION } = require('../catalog/source-store');
const { buildSourceCandidate } = require('../catalog/candidate-validate');
const { publishVersion } = require('../catalog/catalog-publish');
const { authorizeCatalogEdit } = require('../catalog/catalog-edit-auth');
const { editCatalogCore } = require('../catalog/edit-catalog-handler');
const { publishEditedCore } = require('../catalog/publish-edited-handler');
const { getEditableCatalogCore } = require('../catalog/portal-reads');
const PR = require('../catalog/publish-request');
const CF = require('../catalog/catalog-firestore');
const PM = require('../catalog/public-menu');
const { addProductIo } = require('../catalog/add-product-io');

const clone = (o) => JSON.parse(JSON.stringify(o));
const MIRROR = (rtdb) => require('../catalog/mirror-rtdb').makeRtdbMirror(rtdb);   // B12b: the worlds publish as the endpoint does — the realtime mirror included
const quiet = async (f) => { const keep = [console.log, console.warn, console.error]; console.log = console.warn = console.error = () => {}; try { return await f(); } finally { [console.log, console.warn, console.error] = keep; } };

// the same handle for every restaurant: requests address `loc` (a branch), the catalog lives at `catalogId`
function handleOf({ fs, rtdb, loc, catalogId, uid }) {
  const authorize = (r, q) => authorizeCatalogEdit({ db: rtdb, verifyIdToken: async () => ({ uid, email: `${uid}@b12.example` }) }, q, r);
  const rq = (m) => ({ method: m, query: { restaurantId: loc }, get: (h) => (String(h).toLowerCase() === 'authorization' ? 'Bearer t' : undefined) });
  const readActiveBuilt = async (r) => PR.readActiveBuiltFrom(fs, r);
  const toPrecondition = (v) => { if (typeof v !== 'string') return v; const [a, b] = v.split('.'); return /^\d+$/.test(a || '') && /^\d+$/.test(b || '') ? new Timestamp(Number(a), Number(b)) : v; };
  const io = addProductIo({ fs, rtdb });
  const get = () => quiet(() => getEditableCatalogCore({ db: rtdb, fsdb: fs, readActiveVersionId: CF.getActiveVersionId, readActiveBuilt, authorize, now: () => 6000 }, rq('GET')));
  const save = (source, t, deps = {}, more = {}) => quiet(() => editCatalogCore({ db: fs, authorize, readActiveBuilt, toPrecondition, addProduct: io, ...deps }, { restaurantId: loc, source, baseSourceUpdateTime: t, ...more }, rq('POST')));   // more: the request's other fields (the removal's loaded base); deps: the endpoint's other dependencies, when a cell needs one (photos)
  // `deps` (B13 S5b): a cell may wrap the REAL version publisher to act between the publication's checks and its flip transaction
  const publish = (s, deps = {}) => quiet(() => publishEditedCore({ db: fs, authorize, readActiveBuilt, readDraft: (r) => PR.readDraftFrom(fs, r), publishVersion: deps.wrapPublishVersion ? deps.wrapPublishVersion(publishVersion) : publishVersion, mirror: MIRROR(rtdb), addProduct: io },
    { restaurantId: loc, token: s.body.token, fiscalAck: true, acknowledgedChanges: ((s.body.diff && s.body.diff.largeChangeSet) || []).map((l) => ({ key: l.key, surface: l.surface })) }, rq('POST')));
  const served = () => quiet(() => PM.buildPublicMenu(fs, catalogId, { known: new Set([catalogId]), isActive: async () => true, overlayIdentity: false }));
  const stored = async () => (await sourceRefOf(fs, catalogId).get()).data();
  return { get, save, publish, served, stored };
}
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

async function formlessWorld(mutateStarter = null) {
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
  await quiet(() => publishVersion(fs, BRAND, { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: 'b12', key_mode: built.key_mode, extras_model: built.extras_model }, { mirror: MIRROR(rtdb), expected: { activeVersionId: null } }));
  await sourceRefOf(fs, BRAND).set(seed);
  const h = handleOf({ fs, rtdb, loc: LOC, catalogId: BRAND, uid: OWNER });
  return { fs, rtdb, ...h, built, rid: BRAND, loc: LOC };
}

// B12b: a brand catalog exactly as createBrandCatalog leaves it — the bootstrap source, NO publication, no seeded starter. The owner's
// first menu is authored from here through the same handle.
async function emptyWorld() {
  const fs = makeDb();
  const brandRec = { name: 'Marca', active: true, locations: { [LOC]: 'member' }, activation: { state: 'on', since: 1 } };
  assert.deepStrictEqual(F1.validateBrand(BRAND, brandRec).errors || [], [], 'premise — a valid on/off brand record');
  const rtdb = createFakeDb({ brands: { [BRAND]: brandRec }, restaurants: { [LOC]: { identity: { brand_id: BRAND, name: 'Marca Centro', phone: '+50400000000', active: true, hub_lat: 14.1, hub_lng: -87.2, delivery_radius_km: 8, prep_default_min: 20, version: 1 } } }, platform_config: { membership_writes_enabled: true } });
  let T = 1000;
  const own = await R.mutateRoster({ db: rtdb, now: () => ++T }, BRAND, { kind: 'cli', operator: 'b12b' }, { type: 'bootstrap_owner', uid: OWNER, profile: { name: 'Dueña', email: `${OWNER}@b12.example` } });
  assert.ok(own && own.ok, `setup — the owner: ${JSON.stringify(own)}`);
  assert.deepStrictEqual(await BC.createBrandCatalog(fs, BRAND), { ok: true, outcome: 'created' }, 'premise — the catalog is created by the ONE creation step');
  return { fs, rtdb, ...handleOf({ fs, rtdb, loc: LOC, catalogId: BRAND, uid: OWNER }), rid: BRAND, loc: LOC };
}

async function founderWorld(rid) {
  const { buildSourceFromCode } = require('../tools/seed-source-store');
  const uid = `owner${rid.replace(/[^A-Za-z0-9]/g, '')}`;
  const fs = makeDb();
  const rtdb = createFakeDb({ brands: { [rid]: { name: rid, active: true, locations: { [rid]: 'member' }, activation: { state: 'legacy', since: 1 } } },
    restaurants: { [rid]: { identity: { name: rid } } }, platform_config: { membership_writes_enabled: true } });
  let T = 1000;
  const own = await R.mutateRoster({ db: rtdb, now: () => ++T }, rid, { kind: 'cli', operator: 'b12' }, { type: 'bootstrap_owner', uid, profile: { name: 'Dueña', email: `${uid}@b12.example` } });
  assert.ok(own && own.ok, `setup — the owner of ${rid}: ${JSON.stringify(own)}`);
  const seed = canonicalize(clone(buildSourceFromCode(rid)));
  validateSource(seed, rid);
  const { inputs, built } = buildSourceCandidate(rid, clone(seed));
  await fs.collection('restaurants').doc(rid).set({ pricing_key_mode: seed.key_mode });
  await sourceRefOf(fs, rid).set(clone(seed));
  await quiet(() => publishVersion(fs, rid, { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: 'b12', key_mode: built.key_mode, extras_model: built.extras_model }, { mirror: MIRROR(rtdb), expected: { activeVersionId: null } }));
  return { fs, rtdb, ...handleOf({ fs, rtdb, loc: rid, catalogId: rid, uid }), built, rid, loc: rid };
}

// B12b — A BRAND'S FIRST MENU, PUBLISHED BY THE REAL WRITERS, on any pair of stores (the fakes above or the emulators): the ONE creation
// step (createBrandCatalog; a catalog that already exists is left as it is), then the editor's own path as `uid` at the branch `loc` —
// read → stage one section → promote it with one product → save → publish. For suites that need «a published menu» as a fact of the
// world (branch readiness): a kitchen-list node written by hand is a shape no real writer produces.
async function publishFirstMenu({ fs, rtdb, loc, catalogId, uid }) {
  process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'k'.repeat(32);   // a test secret, as the unit suites state it (the save signs its review token)
  const made = await BC.createBrandCatalog(fs, catalogId);
  assert.ok(made && made.ok === true, `first menu — the catalog of ${catalogId}: ${JSON.stringify(made)}`);
  const h = handleOf({ fs, rtdb, loc, catalogId, uid });
  const step = async (mutate) => { const g = await h.get(); assert.strictEqual(g.status, 200, `first menu — the read: ${g.status} ${JSON.stringify(g.body).slice(0, 200)}`); const src = clone(g.body.source); mutate(src); const s = await h.save(src, g.body.sourceUpdateTime); assert.strictEqual(s.status, 200, `first menu — the save: ${s.status} ${JSON.stringify(s.body).slice(0, 200)}`); return s; };
  await step((s) => { s.structure.staged_categories = [{ id: 'platos', name: 'Platos', after: null }]; });
  const saved = await step((s) => { const e = s.structure.staged_categories[0]; s.structure.categories = [...s.structure.categories, { id: e.id, name: e.name }]; delete s.structure.staged_categories;
    const r = 'tmp:b12bfeed-0001'; s.items.push({ ref: r, price: 120, display: { cat: e.id, name: 'Plato de la casa', price: 120, desc: 'nuevo' } }); s.structure.item_order.push(r); });
  const p = await h.publish(saved);
  assert.deepStrictEqual([p.status, p.body && p.body.first_publication], [200, true], `first menu — the publication: ${p.status} ${JSON.stringify(p.body).slice(0, 200)}`);
  return p.body;
}

module.exports = { handleOf, formlessWorld, founderWorld, emptyWorld, publishFirstMenu, BRAND, LOC, OWNER, clone, quiet };
