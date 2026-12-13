'use strict';
// G7a A1 (PLAN-5f-G7a-catalog-foundation r0 D-3 / §4 (a), r1 §6) — ONE catalog per brand, opened from ANY of its branches.
// A synthetic non-legacy brand with two member branches and a staged one: its catalog is created by the real createBrandCatalog,
// its first version by the real publisher (the shared synthetic version), its draft by the real reset; every request below goes
// through the REAL front door (authorizeCatalogEdit over grants the real roster writer wrote) and the REAL cores, on one
// in-memory Firestore. Run: node catalog/brand-catalog-rekey.test.js
//   · the draft, the live version, the edit token, the publish request and the pending flag live at the BRAND id;
//   · item_availability, the display name and the authorization stay the LOCATION's;
//   · a FOUNDER (legacy) is on the same path as before: its own id in both positions, byte-identical results.
const assert = require('node:assert');
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'k'.repeat(32);
const { makeDb } = require('./firestore-fake');
const { createFakeDb } = require('../merchant/_fake-db');
const F1 = require('../brands/brand-model');
const R = require('../access/roster');
const BC = require('./brand-catalog');
const { publishVersion, previewVersion } = require('./catalog-publish');
const { mkVersion } = require('./synthetic-version');
const { resetDraftToLiveCore } = require('./reset-draft');
const { editCatalogCore } = require('./edit-catalog-handler');
const { publishEditedCore } = require('./publish-edited-handler');
const { getEditableCatalogCore } = require('./portal-reads');
const { authorizeCatalogEdit } = require('./catalog-edit-auth');
const PR = require('./publish-request');
const CF = require('./catalog-firestore');
const { sourceRefOf, canonicalize } = require('./source-store');
const { addProductIo } = require('./add-product-io');
const { buildSourceFromCode, seededRestaurantIds } = require('../tools/seed-source-store');
const { buildSourceCandidate } = require('./candidate-validate');
const OPS = require('../portal/ops-core');
const { availKey } = require('../avail-key');
const PROD_DECODE = (() => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../portal/functions.js'), 'utf8');
  const m = src.match(/function decodeUpdateTimeForEdit\(v\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'premise: portal/functions.js still defines decodeUpdateTimeForEdit');
  return new Function('FirestoreTimestamp', `${m[0]}; return decodeUpdateTimeForEdit;`)(require('firebase-admin/firestore').Timestamp);
})();

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('brand-catalog-rekey: FAILED — exited without completing'); process.exitCode = 1; } });
const clone = (o) => JSON.parse(JSON.stringify(o));
const quiet = async (f) => { const l = console.log, w = console.warn, e = console.error; console.log = () => {}; console.warn = () => {}; console.error = () => {}; try { return await f(); } finally { console.log = l; console.warn = w; console.error = e; } };
const show = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 260)}`;
const brand = (id, rec) => { assert.deepStrictEqual(F1.validateBrand(id, rec).errors || [], [], `premise — ${id} is a valid brand record`); return rec; };
const legacy = (rid) => brand(rid, { name: rid, active: true, locations: { [rid]: 'member' }, activation: { state: 'legacy', since: 1 } });
const CLI = { kind: 'cli', operator: 'rk-operator' };
const must = (r, what) => { assert.ok(r && r.ok === true, `setup — ${what}: ${JSON.stringify(r)}`); return r; };
const httpReq = (extra = {}) => ({ method: 'GET', get: (h) => (String(h).toLowerCase() === 'authorization' ? 'Bearer t' : undefined), ...extra });
const adminOf = (fake) => ({ ref: (p) => { const r = fake.ref(p); return { ...r, get: () => r.once() }; } });
const silent = { warn() {}, log() {}, error() {} };
const founderUid = (rid) => `ownerF${seededRestaurantIds().indexOf(rid)}`;
// every Firestore document OUTSIDE the version subtrees, by the restaurant id it sits under
const idsHolding = (fs) => [...new Set([...fs._raw.keys()].map((k) => k.split('/')[1]))].sort();
const docsUnder = (fs, id) => [...fs._raw.keys()].filter((k) => k.split('/')[1] === id);

async function world() {
  const F = seededRestaurantIds();
  const rtdb = createFakeDb({
    brands: { marca: brand('marca', { name: 'Marca', active: true, locations: { mc_centro: 'member', mc_sur: 'member', mc_norte: 'staged' }, activation: { state: 'on', since: 1 } }),
      otra: brand('otra', { name: 'Otra', active: true, locations: { ot_uno: 'member' }, activation: { state: 'on', since: 1 } }),
      ...Object.fromEntries(F.map((rid) => [rid, legacy(rid)])) },
    restaurants: { mc_centro: { identity: { brand_id: 'marca', name: 'Marca Centro', active: true, prep_default_min: 20, version: 1 } }, mc_sur: { identity: { brand_id: 'marca', name: 'Marca Sur', active: true, prep_default_min: 20, version: 1 } },
      mc_norte: { identity: { brand_id: 'marca', name: 'Marca Norte' } }, ot_uno: { identity: { brand_id: 'otra', name: 'Otra Uno' } },
      ...Object.fromEntries(F.map((rid) => [rid, { identity: { name: `Casa ${rid}` } }])) },
    platform_config: { membership_writes_enabled: true },
  });
  let T = 1000; const rdeps = { db: rtdb, now: () => ++T };
  for (const [b, uid] of [['marca', 'ownerM1'], ['otra', 'ownerO1'], ...F.map((rid) => [rid, founderUid(rid)])]) must(await R.mutateRoster(rdeps, b, CLI, { type: 'bootstrap_owner', uid, profile: { name: `Dueña ${b}`, email: `${uid}@rk.example` } }), `owner ${uid}`);
  must(await R.mutateRoster(rdeps, 'marca', { kind: 'owner', uid: 'ownerM1' }, { type: 'grant_manager', uid: 'mgrMmenu', rids: ['mc_centro'], can_edit_menu: true }), 'manager');
  const fs = makeDb();
  // the brand catalog: created by the ONE creation step, its first version through the real publisher, its draft by the real reset
  assert.deepStrictEqual(await BC.createBrandCatalog(fs, 'marca'), { ok: true, outcome: 'created' });
  await quiet(() => publishVersion(fs, 'marca', mkVersion({ 'Plato Uno': 250, 'Plato Dos': 310 }, { Queso: 40 }), { expected: { activeVersionId: null } }));
  // the founders, as production holds them: the real seed source, published through the real builder + publisher
  for (const rid of F) {
    const seed = canonicalize(buildSourceFromCode(rid)); const { inputs, built } = buildSourceCandidate(rid, seed);
    await fs.collection('restaurants').doc(rid).set({ pricing_key_mode: seed.key_mode });
    await quiet(() => publishVersion(fs, rid, { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: 'rk', key_mode: built.key_mode, extras_model: built.extras_model }, { expected: { activeVersionId: null } }));
    await sourceRefOf(fs, rid).set(seed);
  }
  const door = (uid) => (rid, req) => authorizeCatalogEdit({ db: rtdb, verifyIdToken: async () => ({ uid, email: `${uid}@rk.example` }) }, req || httpReq(), rid);
  const io = () => addProductIo({ fs, rtdb });
  const api = (authorize) => ({
    get: (rid) => quiet(() => getEditableCatalogCore({ db: adminOf(rtdb), fsdb: fs, authorize, readActiveVersionId: (d, r) => CF.getActiveVersionId(d, r), readActiveBuilt: (r) => PR.readActiveBuiltFrom(fs, r) }, httpReq({ query: { restaurantId: rid } }))),
    reset: (rid, expectedRevision) => quiet(() => resetDraftToLiveCore({ db: fs, authorize, readActiveVersionId: (d, r) => CF.getActiveVersionId(d, r), previewVersion: (d, r, v) => previewVersion(d, r, v), toPrecondition: PROD_DECODE }, { restaurantId: rid, expectedRevision }, httpReq())),
    save: (rid, source, baseSourceUpdateTime, extra = {}) => quiet(() => editCatalogCore({ db: fs, authorize, readActiveBuilt: (r) => PR.readActiveBuiltFrom(fs, r), toPrecondition: PROD_DECODE, addProduct: io() }, { restaurantId: rid, source, baseSourceUpdateTime, ...extra }, httpReq())),
    publish: (rid, token, extra = {}) => quiet(() => publishEditedCore({ db: fs, authorize, readActiveBuilt: (r) => PR.readActiveBuiltFrom(fs, r), readDraft: (r) => PR.readDraftFrom(fs, r), publishVersion, addProduct: io() }, { restaurantId: rid, token, acknowledgedChanges: [], ...extra }, httpReq())),
  });
  const request = (uid, rid, token) => quiet(() => PR.requestPublishCore({ fs, db: rtdb, readActiveBuilt: (r) => PR.readActiveBuiltFrom(fs, r), readDraft: (r) => PR.readDraftFrom(fs, r) }, { uid, token: {} }, { restaurantId: rid, token }));
  const ops = (uid) => ({ db: adminOf(rtdb), fs, verifyIdToken: async () => ({ uid }), log: silent, now: () => Date.UTC(2026, 9, 20, 15), timestamp: () => 777, env: {} });
  return { rtdb, fs, door, api, request, ops, F };
}
const reprice = (source, key, price) => { const s = clone(source); const it = s.items.find((x) => x.key === key); assert.ok(it, `premise — the draft has ${key}`); it.price = price; if (it.display && Object.prototype.hasOwnProperty.call(it.display, 'price')) it.display.price = price; return s; };

(async () => {
  {   // ── the brand catalog, through its branches ─────────────────────────────────────────────────────────────────────────
    const w = await world();
    const owner = w.api(w.door('ownerM1')); const mgr = w.api(w.door('mgrMmenu'));
    assert.deepStrictEqual(idsHolding(w.fs), ['marca', ...w.F].sort(), 'premise — Firestore holds the brand catalog and the founders; no branch id');
    // the bootstrap source is not editable yet (B12): the editor says so, WITH the revision the reset needs — read at the brand id
    const g0 = await owner.get('mc_centro');
    assert.deepStrictEqual([g0.status, g0.body.error, typeof g0.body.sourceUpdateTime], [503, 'source_unavailable', 'string'], show(g0));
    // (a) a reset through branch B resets the ONE draft
    const r0 = await owner.reset('mc_sur', g0.body.sourceUpdateTime);
    assert.strictEqual(r0.status, 200, `the reset through mc_sur: ${show(r0)}`);
    const [gA, gB, gN] = [await owner.get('mc_centro'), await owner.get('mc_sur'), await owner.get('mc_norte')];
    assert.deepStrictEqual([gA.status, gB.status, gN.status], [200, 200, 200], `${show(gA)} | ${show(gB)} | ${show(gN)}`);
    assert.deepStrictEqual([gB.body.source, gB.body.sourceUpdateTime, gN.body.source, gN.body.sourceUpdateTime], [gA.body.source, gA.body.sourceUpdateTime, gA.body.source, gA.body.sourceUpdateTime], '🔴 the SAME draft and revision from a member branch, the other member branch and the staged branch');
    assert.deepStrictEqual([gA.body.source.restaurant_id, gA.body.restaurantName, gB.body.restaurantName], ['marca', 'Marca Centro', 'Marca Sur'], 'the source is the BRAND catalog\'s; the display name is the LOCATION\'s');
    ok('one draft: reset through one branch, read identically through every branch of the brand (staged included); the name stays the location\'s');

    // (b) a draft saved through A is the draft read through B; the token issued via A verifies via B
    const s1 = await owner.save('mc_centro', reprice(gA.body.source, 'Plato Uno', 275), gA.body.sourceUpdateTime);
    assert.strictEqual(s1.status, 200, `the save through mc_centro: ${show(s1)}`);
    const gB1 = await owner.get('mc_sur');
    assert.deepStrictEqual([gB1.body.source.items.find((i) => i.key === 'Plato Uno').price, gB1.body.sourceUpdateTime !== gA.body.sourceUpdateTime], [275, true], '🔴 the price saved through mc_centro is in the draft read through mc_sur');
    const stale = await owner.save('mc_sur', reprice(gA.body.source, 'Plato Dos', 999), gA.body.sourceUpdateTime);
    assert.deepStrictEqual([stale.status, stale.body.error], [409, 'stale_edit'], `a save through B on the revision A already replaced is STALE — one draft, one revision: ${show(stale)}`);
    const before = await CF.getActiveVersionId(w.fs, 'marca');
    const p1 = await owner.publish('mc_sur', s1.body.token);
    assert.strictEqual(p1.status, 200, `🔴 the token issued through mc_centro publishes through mc_sur: ${show(p1)}`);
    const after = await CF.getActiveVersionId(w.fs, 'marca');
    assert.ok(after && after !== before, 'the BRAND catalog\'s active version moved');
    assert.deepStrictEqual(idsHolding(w.fs), ['marca', ...w.F].sort(), '🔴 nothing was written under a branch id: no draft, no version, no pointer, no summary');
    // the kitchen's menu list (menus/{id}) is synced at the CATALOG id — the brand's — never under the branch the owner published from
    const menus = w.rtdb.get('menus') || {};
    assert.deepStrictEqual([Object.keys(menus).filter((k) => k !== '_meta').sort(), Object.keys((menus._meta) || {}).sort(), Array.isArray(menus.marca) || (menus.marca && typeof menus.marca === 'object')], [['marca'], ['marca'], true], `🔴 the kitchen list and its meta are written at the brand id only: ${JSON.stringify(menus).slice(0, 200)}`);
    ok('one revision and one token identity: saved through A, stale through B, published through B — all at the brand id');

    // (c) the manager edits and SENDS (through a branch he does not manage); the owner sees the request through any branch
    const gM = await mgr.get('mc_sur');
    assert.deepStrictEqual([gM.status, gM.body.publish_via_request, 'publish_request' in gM.body], [200, true, false], show(gM));
    assert.strictEqual(gM.body.publish_request_sent, false, '🔴 publish_request_sent: nothing is with the owner yet');
    const s2 = await mgr.save('mc_sur', reprice(gM.body.source, 'Plato Dos', 320), gM.body.sourceUpdateTime);
    assert.strictEqual(s2.status, 200, show(s2));
    const pm = await mgr.publish('mc_centro', s2.body.token);
    assert.deepStrictEqual([pm.status, pm.body.error], [403, 'not_authorized'], 'the manager never publishes');
    const rq = await w.request('mgrMmenu', 'mc_sur', s2.body.token);
    assert.strictEqual(rq.status, 200, `«Enviar al dueño» through mc_sur: ${show(rq)}`);
    assert.deepStrictEqual([(await PR.requestRefOf(w.fs, 'marca').get()).exists, (await PR.requestRefOf(w.fs, 'mc_sur').get()).exists, (await PR.requestRefOf(w.fs, 'mc_centro').get()).exists], [true, false, false], '🔴 the request slot is the BRAND catalog\'s');
    const [oA, oN] = [await owner.get('mc_centro'), await owner.get('mc_norte')];
    assert.deepStrictEqual([oA.body.publish_request && oA.body.publish_request.state, oN.body.publish_request && oN.body.publish_request.state, oA.body.publish_via_request], ['fresh', 'fresh', false], `the owner reads the pending request through any branch: ${JSON.stringify(oA.body.publish_request)}`);
    // publish_request_sent (Codex #824 fold, portal-ui): the SENDER's side of the same derived state — a boolean for whoever sends
    // instead of publishing, true exactly while the request is fresh for THIS draft; never a field of the owner's reply
    const sentOf = async (rid) => { const r = await mgr.get(rid); assert.strictEqual(r.status, 200, show(r)); return r.body.publish_request_sent; };
    assert.deepStrictEqual([await sentOf('mc_sur'), await sentOf('mc_centro')], [true, true], '🔴 after «Enviar al dueño»: true, through any branch (a reload shows «está con el dueño»)');
    assert.deepStrictEqual(['publish_request_sent' in oA.body, 'publish_request_sent' in oN.body], [false, false], '🔴 the owner (who publishes) never receives the field');
    const gM2 = await mgr.get('mc_sur');
    const s3 = await mgr.save('mc_sur', reprice(gM2.body.source, 'Plato Dos', 330), gM2.body.sourceUpdateTime);
    assert.strictEqual(s3.status, 200, show(s3));
    assert.deepStrictEqual([await sentOf('mc_sur'), (await owner.get('mc_centro')).body.publish_request.state], [false, 'draft_changed'], '🔴 the draft changed since it was sent: false (the owner reads draft_changed)');
    assert.strictEqual((await w.request('mgrMmenu', 'mc_centro', s3.body.token)).status, 200, 'sent again');
    assert.strictEqual(await sentOf('mc_centro'), true, '🔴 sent again: true');
    const p2 = await owner.publish('mc_norte', s3.body.token);
    assert.strictEqual(p2.status, 200, `the owner publishes the manager's draft, from the staged branch: ${show(p2)}`);
    assert.strictEqual(await sentOf('mc_sur'), false, '🔴 published: nothing is with the owner any more');
    ok('the manager edits and sends through a sibling branch; the owner reads the request and publishes through any branch');

    // (d) the pending flag: one answer per CATALOG, on every branch row that may open the editor
    const pendingOf = async (uid) => { const r = await OPS.getMyBranchesCore(w.ops(uid), httpReq()); assert.strictEqual(r.status, 200, show(r)); return Object.fromEntries(r.body.branches.map((b) => [b.rid, b.has_pending])); };
    assert.deepStrictEqual(await pendingOf('ownerM1'), { mc_centro: false, mc_sur: false, mc_norte: false }, 'nothing pending after the publish');
    const g3 = await owner.get('mc_centro');
    assert.strictEqual((await owner.save('mc_centro', reprice(g3.body.source, 'Plato Uno', 290), g3.body.sourceUpdateTime)).status, 200);
    assert.deepStrictEqual(await pendingOf('ownerM1'), { mc_centro: true, mc_sur: true, mc_norte: true }, '🔴 a draft saved through ONE branch is pending on EVERY branch of the brand');
    ok('has_pending is the brand catalog\'s: saved through one branch, pending on all');

    // (e) availability: validated against the BRAND catalog, stored per LOCATION
    const post = (body) => httpReq({ method: 'POST', body });
    const set = await OPS.setBranchAvailabilityCore(w.ops('ownerM1'), post({ rids: ['mc_centro'], key: 'Plato Dos', available: false }));
    assert.strictEqual(set.status, 200, `the key exists in the brand catalog's active version: ${show(set)}`);
    const ghost = await OPS.setBranchAvailabilityCore(w.ops('ownerM1'), post({ rids: ['mc_centro'], key: 'No Existe', available: false }));
    assert.deepStrictEqual([ghost.status, ghost.body.error], [400, 'unknown_item']);
    assert.deepStrictEqual([w.rtdb.get(`restaurants/mc_centro/item_availability/${availKey('Plato Dos')}`).available, w.rtdb.get('restaurants/mc_sur/item_availability'), w.rtdb.get('restaurants/marca/item_availability')], [false, null, null], '🔴 item_availability is written at the LOCATION — not at the sibling, not at the brand id');
    const menu = await OPS.getBranchAvailabilityCore(w.ops('ownerM1'), httpReq({ query: { brandId: 'marca' } }));
    assert.strictEqual(menu.status, 200, show(menu));
    const rows = Object.fromEntries(menu.body.branches.map((b) => [b.rid, [b.published, b.items.map((i) => i.key).sort(), b.unavailable]]));
    assert.deepStrictEqual(rows, { mc_centro: [true, ['Plato Dos', 'Plato Uno'], ['Plato Dos']], mc_sur: [true, ['Plato Dos', 'Plato Uno'], []], mc_norte: [true, ['Plato Dos', 'Plato Uno'], []] }, 'every branch (the staged one too) reads the ONE published menu; sold-out is each branch\'s own');
    ok('availability: the brand catalog decides which keys exist; each location keeps its own sold-out list');

    // (f) the catalog id is never the client's to choose
    const sneak = await owner.save('mc_centro', reprice((await owner.get('mc_centro')).body.source, 'Plato Uno', 291), (await owner.get('mc_centro')).body.sourceUpdateTime, { catalogId: 'otra', catalog: { id: 'otra', legacy: false } });
    assert.strictEqual(sneak.status, 200, show(sneak));
    assert.deepStrictEqual(docsUnder(w.fs, 'otra'), [], 'a catalog id in the request body is ignored: nothing lands at another brand');
    for (const call of [() => owner.get('marca'), () => owner.save('marca', gA.body.source, gA.body.sourceUpdateTime), () => owner.publish('marca', s1.body.token), () => owner.reset('marca', 'x')]) {
      const r = await call(); assert.deepStrictEqual([r.status, r.body.error === 'not_authorized' || r.body.error === 'not_owner'], [403, true], `🔴 the brand id is not a location: addressing it directly is refused (${show(r)})`);
    }
    const foreign = w.api(w.door('ownerO1'));
    for (const rid of ['mc_centro', 'mc_sur', 'mc_norte']) assert.strictEqual((await foreign.get(rid)).status, 403, `another brand's owner is refused at ${rid}`);
    ok('no request chooses its catalog: a supplied id is ignored, the brand id is not addressable, another brand is refused');
  }

  {   // ── the FOUNDERS: the same path as before ───────────────────────────────────────────────────────────────────────────
    // the SAME scenario twice on identical worlds: through the real front door (which now hands a binding), and through a
    // binding-less owner result (the shape every handler received before this slice). Identical answers, identical stores.
    const scenario = async (viaDoor) => {
      const w = await world(); const out = {};
      for (const rid of w.F) {
        const uid = founderUid(rid);
        const authorize = viaDoor ? w.door(uid) : async () => ({ ok: true, uid, role: 'owner', actor: `${uid}@rk.example`, caps: (await w.door(uid)(rid)).caps });
        const a = w.api(authorize);
        const g = await a.get(rid);
        assert.strictEqual(g.status, 200, `${rid}: ${show(g)}`);
        const key = g.body.source.items[0].key;
        const s = await a.save(rid, reprice(g.body.source, key, g.body.source.items[0].price + 1), g.body.sourceUpdateTime);
        assert.strictEqual(s.status, 200, `${rid}: ${show(s)}`);
        const p = await a.publish(rid, s.body.token, { fiscalAck: true, acknowledgedChanges: ((s.body.diff && s.body.diff.largeChangeSet) || []).map((l) => ({ key: l.key, surface: l.surface })) });
        assert.strictEqual(p.status, 200, `${rid}: ${show(p)}`);
        const g2 = await a.get(rid);
        const r = await a.reset(rid, g2.body.sourceUpdateTime);
        const { token: _t, ...saved } = s.body;   // eslint-disable-line no-unused-vars
        out[rid] = { get: g.body, saved, publish: p.body, get2: g2.body, reset: [r.status, r.body] };
      }
      return { out, store: [...w.fs._raw].map(([k, v]) => [k, v.data]), ids: idsHolding(w.fs), F: w.F };
    };
    // Two runs never share their RANDOM tokens (a version id's hash covers freshly minted identity ids). Each token is renamed
    // by its order of first appearance — walked over the answers, then over the documents whose PATH holds no token (sorted) —
    // and only then are the stores sorted and compared: equal up to those names means equal in every stored field.
    const TOKEN = /v-\d{13}-[0-9a-f]{12}|(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])|\b[0-9A-HJKMNP-TV-Z]{10}\b/g;   // a version id · a digest (base64url SHA-256) · a minted identity id
    const canon = (run) => {
      const names = new Map(); const name = (t) => { if (!names.has(t)) names.set(t, `«${names.size}»`); return names.get(t); };
      // wall-clock stamps (ISO strings, epoch milliseconds) are blanked: the two runs happen at different moments
      const sub = (v) => JSON.stringify(v).replace(TOKEN, name).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '«t»').replace(/\b1[789]\d{11}\b/g, '«ms»');
      const out = sub(run.out);
      const stable = run.store.filter(([k]) => !k.match(TOKEN)).sort(([a], [b]) => (a < b ? -1 : 1)).map(sub);
      const rest = run.store.filter(([k]) => k.match(TOKEN)).map(sub).sort();
      return { out: JSON.parse(out), store: [...stable, ...rest], tokens: names.size };
    };
    const [doorRun, plainRun] = [await scenario(true), await scenario(false)];
    const [door, plain] = [canon(doorRun), canon(plainRun)];
    assert.ok(doorRun.F.length >= 2 && door.tokens > 4 && doorRun.store.length > 20, 'premise — both founders; the runs minted tokens and wrote documents');
    for (const rid of doorRun.F) assert.deepStrictEqual(door.out[rid], plain.out[rid], `🔴 ${rid}: read → save → publish → read → reset answers are identical with and without the binding`);
    assert.deepStrictEqual([doorRun.ids, door.tokens, door.store.length], [plainRun.ids, plain.tokens, plain.store.length]);
    for (let i = 0; i < door.store.length; i++) assert.strictEqual(door.store[i], plain.store[i], `🔴 stored document ${i} differs: a founder's catalog id is its own id, in every position`);
    ok(`the founders (${doorRun.F.join(', ')}; ${door.store.length} documents): the full read / save / publish / reset sequence is byte-identical to the binding-less path — answers and every stored document`);
  }

  {   // ── outage: an authorization read that fails is a 503 for every handler, with NO catalog read ──────────────────────────
    const w = await world();
    const boom = () => { throw new Error('a catalog read past a failed authorization'); };
    const dead = { collection: boom, doc: boom, runTransaction: boom, getAll: boom };
    for (const [rid, uid, path] of [[w.F[0], founderUid(w.F[0]), `brand_members/${w.F[0]}/owners/`], [w.F[1], founderUid(w.F[1]), 'dispatchers/'], ['mc_centro', 'ownerM1', 'brand_members/marca/managers'], ['mc_sur', 'ownerM1', 'brands/marca']]) {
      w.rtdb.failReads.add(path);
      const authorize = w.door(uid);
      const res = await quiet(async () => [
        await getEditableCatalogCore({ db: adminOf(w.rtdb), fsdb: dead, authorize, readActiveVersionId: boom, readActiveBuilt: boom }, httpReq({ query: { restaurantId: rid } })),
        await editCatalogCore({ db: dead, authorize, readActiveBuilt: boom }, { restaurantId: rid, source: {}, baseSourceUpdateTime: 'x' }, httpReq()),
        await publishEditedCore({ db: dead, authorize, readActiveBuilt: boom, readDraft: boom, publishVersion: boom }, { restaurantId: rid, token: 't' }, httpReq()),
        await resetDraftToLiveCore({ db: dead, authorize, readActiveVersionId: boom, previewVersion: boom }, { restaurantId: rid, expectedRevision: 'x' }, httpReq()),
        await PR.requestPublishCore({ fs: dead, db: w.rtdb, readActiveBuilt: boom, readDraft: boom }, { uid, token: {} }, { restaurantId: rid, token: 't' }),
      ]);
      assert.deepStrictEqual(res.map((r) => r.status), [503, 503, 503, 503, 503], `🔴 ${rid} with ${path} unreadable: every handler answers 503 (${res.map(show).join(' | ').slice(0, 300)})`);
      w.rtdb.failReads.delete(path);
    }
    ok('an unreadable membership path (a founder\'s and the brand\'s) is a 503 from every catalog handler, before any catalog read');
  }
  FINISHED = true;
  console.log(`\nbrand-catalog-rekey: OK (${n})`);
})().catch((e) => { console.error('brand-catalog-rekey FAILED:', e); process.exit(1); });
