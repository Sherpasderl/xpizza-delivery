'use strict';
// ---------------------------------------------------------------------------
// B12 (PLAN-5f-B12-deformed-builder r1 §3, r4 §1) — THE FOUNDERS' BASELINE CAPTURE.
//
//   node test/_b12-baseline-capture.js <functions dir> <out dir>
//
// Runs the two form-seeded restaurants through the REAL writers and handlers of the functions tree at <functions dir> and
// writes every output as its exact serialized text, one file per (restaurant, switch state). Run ONCE against a detached
// worktree of the B12 base commit, its output is committed as the immutable baseline (tools/b12-baseline-golden/); run again
// against the B12 tree, its output must be the same bytes (tools/b12-baseline.guard.test.js).
//
// It only calls entry points that exist on both sides of the change, and it never reads this file's own tree: every
// module comes from <functions dir>. Time and randomness are FIXED (a stepping clock, a seeded byte stream), so two runs
// of one tree produce identical bytes (the guard runs the capture twice and compares). Each switch state runs in its OWN
// process, with the switches stubbed before any module of the tree is loaded.
//
// Serialization: JSON.stringify of each value as returned or stored — property order, absent-vs-false and number
// formatting all count. Nothing is sorted, renamed or blanked.
// ---------------------------------------------------------------------------
const path = require('path');
const fs = require('fs');
const nodeCrypto = require('crypto');

const SWITCHES = [
  // B12b: every state STATES the sections switch (the shipped constant is ON since B12b; the baseline's first two and last states
  // were captured with it off, and stay comparable only while they say so)
  ['base', { sections: false }],
  ['choice-edit', { choiceEdit: true, sections: false }],
  ['sections', { sections: true }],
  ['choice-edit+sections', { choiceEdit: true, sections: true }],
  // Codex #860: the frozen-extra case the plan requires. An extra is RENAMED through the real save (its pricing key kept, recorded by
  // the server in frozen_extra_keys), published, then the menu is edited and published again. Recording a rename is switched
  // (catalog/extra-identity.js mintExtras, with the «Extras» page), so this state turns both on; its third field says so.
  ['extras-rename', { extrasCatalog: true, sections: false }, { mintExtras: true, renameExtra: true }],
];
// the added product goes into the MIDDLE declared category of the restaurant's own source (a data rule; no restaurant is named)
const midCat = (s) => { const c = s.structure.categories; return c[Math.floor(c.length / 2)].id; };

// ── fixed time + fixed randomness, installed BEFORE the tree is loaded ──────────────────────────────────────────────
function installDeterminism() {
  const RealDate = Date;
  let t = RealDate.UTC(2026, 9, 20, 15, 0, 0);            // a Tuesday afternoon, far from any day boundary
  const tick = () => { t += 1000; return t; };
  class FixedDate extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(tick()); }
    static now() { return tick(); }
  }
  global.Date = FixedDate;
  let n = 0;
  const stream = (len) => {
    const out = Buffer.alloc(len); let off = 0;
    while (off < len) { const b = nodeCrypto.createHash('sha256').update(`b12-baseline:${n += 1}`).digest(); off += b.copy(out, off, 0, Math.min(b.length, len - off)); }
    return out;
  };
  nodeCrypto.randomBytes = (len, cb) => { const b = stream(len); if (typeof cb === 'function') { cb(null, b); return undefined; } return b; };
  nodeCrypto.randomFillSync = (buf, offset = 0, size = buf.length - offset) => { stream(size).copy(buf, offset); return buf; };
  nodeCrypto.randomUUID = () => { const h = stream(16).toString('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
  nodeCrypto.randomInt = (a, b) => { const [lo, hi] = b === undefined ? [0, a] : [a, b]; return lo + (stream(6).readUIntBE(0, 6) % (hi - lo)); };
  if (nodeCrypto.webcrypto) nodeCrypto.webcrypto.getRandomValues = (arr) => { stream(arr.byteLength).copy(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength)); return arr; };
  Math.random = () => stream(6).readUIntBE(0, 6) / 2 ** 48;
  process.env.EDIT_TOKEN_SECRET = 'b'.repeat(32);
  process.env.TZ = 'UTC';
}

const clone = (v) => JSON.parse(JSON.stringify(v));
const quiet = async (f) => { const keep = [console.log, console.warn, console.error]; console.log = console.warn = console.error = () => {}; try { return await f(); } finally { [console.log, console.warn, console.error] = keep; } };
// an outcome, whatever it is: a refusal or a throw is captured as faithfully as a success
const attempt = async (f) => { try { return await f(); } catch (e) { return { threw: String((e && e.message) || e), code: (e && e.code) || null }; } };

// the platform switches, stubbed the way the tree's own cells stub them (one value for every restaurant) — BEFORE anything else loads
function installSwitches(freq, sw, more = {}) {
  const psPath = freq.resolve('./catalog/platform-structure');
  const real = freq('./catalog/platform-structure');
  freq.cache[psPath].exports = { ...real, structureCapabilities: () => ({ ...real.structureCapabilities(), ...sw }) };
  if (more.mintExtras) {
    const xiPath = freq.resolve('./catalog/extra-identity');
    const realXi = freq('./catalog/extra-identity');
    freq.cache[xiPath].exports = { ...realXi, extraIdentityCapabilities: () => ({ ...realXi.extraIdentityCapabilities(), mintExtras: true }) };
  }
}

async function captureOne(freq, rid, more = {}) {
  const { buildSourceFromCode } = freq('./tools/seed-source-store');
  const { buildCatalogV2 } = freq('./catalog/form-menu-source');
  const G = freq('./catalog/generate-form-bundle');
  const { makeDb } = freq('./catalog/firestore-fake');
  const { createFakeDb } = freq('./merchant/_fake-db');
  const { Timestamp } = freq('firebase-admin/firestore');
  const { sourceRefOf, canonicalize } = freq('./catalog/source-store');
  const { buildSourceCandidate } = freq('./catalog/candidate-validate');
  const { publishVersion } = freq('./catalog/catalog-publish');
  const { readPublishBaseline, buildPublishCandidate } = freq('./tools/publish-version');
  const { bootstrapIdentityStamps } = freq('./catalog/identity-bootstrap');
  const CF = freq('./catalog/catalog-firestore');
  const { authorizeCatalogEdit } = freq('./catalog/catalog-edit-auth');
  const { editCatalogCore } = freq('./catalog/edit-catalog-handler');
  const { publishEditedCore } = freq('./catalog/publish-edited-handler');
  const { getEditableCatalogCore } = freq('./catalog/portal-reads');
  const PR = freq('./catalog/publish-request');
  const PM = freq('./catalog/public-menu');
  const { getRestaurantMenu } = freq('./catalog/catalog-menu');
  const { createCatalogReader } = freq('./catalog/catalog');
  const { createPricingResolver } = freq('./catalog/pricing-tables');
  const { computeServerTotal } = freq('./menu-pricing');
  const { addProductIo } = freq('./catalog/add-product-io');

  // The store double validates writes through a real SDK instance it creates on first use, and creating one draws ONE value from the
  // random stream. WHEN that first use happens is an internal of the double (its first update on the base tree; its first set once
  // set/create are validated too, Codex #860), so the capture forces it HERE, before any flow, on whichever tree it runs: the stream
  // every flow sees is then the same on both sides. (A missing document refuses the update: nothing is stored.)
  await makeDb().collection('b12-warm').doc('up').update({ a: 1 }).catch(() => {});
  const out = {};
  const put = (name, v) => { if (Object.prototype.hasOwnProperty.call(out, name)) throw new Error(`capture: duplicate output ${name}`); out[name] = JSON.stringify(v === undefined ? { undefined: true } : v); };

  // 1. the code build and the old order forms' bundle (the form reader's own path)
  const text = buildCatalogV2(rid);
  put('code-build', text);
  const snap = G.catalogSnapshot(rid);
  put('form-bundle.code', G.serialize(G.generateFormBundle(rid, snap)));
  put('kds-manifest.code', G.generateKdsManifest(rid, snap));
  const seed = canonicalize(buildSourceFromCode(rid));
  put('seed-source', seed);
  put('seed-candidate', buildSourceCandidate(rid, clone(seed)).built);

  // 2. one store: the seed stored, its first version through the real publisher, the real identity bootstrap
  const U = 'uOwnerB12';
  const fsdb = makeDb();
  const rtdb = createFakeDb({ brands: { [rid]: { name: rid, active: true, locations: { [rid]: 'member' }, activation: { state: 'legacy', since: 1 } } },
    restaurants: { [rid]: { identity: { name: rid } } }, brand_members: { [rid]: { owners: { [U]: { granted_at: 1 } } } } });
  await fsdb.collection('restaurants').doc(rid).set({ pricing_key_mode: seed.key_mode });
  await sourceRefOf(fsdb, rid).set(clone(seed));
  await quiet(async () => { const b = await readPublishBaseline(fsdb, rid, { fromStore: true }); const { input, expected } = buildPublishCandidate(rid, b, { source_sha: 'b12-baseline' }); await publishVersion(fsdb, rid, input, { expected }); });
  put('identity-bootstrap', await quiet(() => attempt(() => bootstrapIdentityStamps(fsdb, rid))));

  const readActiveBuilt = async () => PR.readActiveBuiltFrom(fsdb, rid);
  const authorize = (r, q) => authorizeCatalogEdit({ db: rtdb, verifyIdToken: async () => ({ uid: U, email: `${U}@b12.example` }) }, q, r);
  const rq = (m) => ({ method: m, query: { restaurantId: rid }, get: (h) => (String(h).toLowerCase() === 'authorization' ? 'Bearer t' : undefined) });
  const toPrecondition = (v) => { if (typeof v !== 'string') return v; const [a, b] = v.split('.'); return /^\d+$/.test(a || '') && /^\d+$/.test(b || '') ? new Timestamp(Number(a), Number(b)) : v; };
  const io = addProductIo({ fs: fsdb, rtdb });
  const get = () => quiet(() => attempt(() => getEditableCatalogCore({ db: rtdb, fsdb, readActiveVersionId: CF.getActiveVersionId, readActiveBuilt, authorize, now: () => 6000 }, rq('GET'))));
  const save = (source, baseSourceUpdateTime, extra = {}) => quiet(() => attempt(() => editCatalogCore({ db: fsdb, authorize, readActiveBuilt, toPrecondition, addProduct: io }, { restaurantId: rid, source, baseSourceUpdateTime, ...extra }, rq('POST'))));
  const publish = (saved) => quiet(() => attempt(() => publishEditedCore({ db: fsdb, authorize, readActiveBuilt, readDraft: () => PR.readDraftFrom(fsdb, rid), publishVersion, addProduct: io },
    { restaurantId: rid, token: saved && saved.body && saved.body.token, fiscalAck: true, acknowledgedChanges: ((saved && saved.body && saved.body.diff && saved.body.diff.largeChangeSet) || []).map((l) => ({ key: l.key, surface: l.surface })) }, rq('POST'))));

  const BASKET = (source) => {   // a fixed basket over the catalog being served: its first two dishes, the second twice
    const its = source.items.slice(0, 2).map((it, i) => ({ name: it.key, id: it.display && it.display.id, key: it.key, qty: i + 1, extras: [] }));
    return its;
  };
  // 3. what is served and priced, at one moment
  const served = async (label) => {
    put(`${label}.served-menu`, await quiet(() => attempt(() => PM.buildPublicMenu(fsdb, rid, { known: new Set([rid]), isActive: async () => true, overlayIdentity: false }))));
    put(`${label}.served-menu.identity`, await quiet(() => attempt(() => PM.buildPublicMenu(fsdb, rid, { known: new Set([rid]), isActive: async () => true, sites: {}, offers: { read: async () => null }, dishStats: { read: async () => null } }))));
    const menu = await quiet(() => attempt(() => getRestaurantMenu(fsdb, rid)));
    put(`${label}.version-menu`, menu);
    put(`${label}.form-bundle`, menu && !menu.threw ? await attempt(async () => G.serialize(G.generateFormBundle(rid, menu))) : menu);
    const tables = await quiet(() => attempt(() => createPricingResolver({ reader: createCatalogReader({ getRestaurantDocs: (r) => CF.getRestaurantDocs(fsdb, r) }), alarm: () => {} }).getPricingTables(rid)));
    put(`${label}.pricing-tables`, tables);
    const src = (await sourceRefOf(fsdb, rid).get()).data();
    put(`${label}.priced-order`, tables && !tables.threw ? await attempt(async () => computeServerTotal(BASKET(src), rid, tables)) : tables);
    put(`${label}.store`, [...fsdb._raw].map(([k, v]) => [k, v.data]));
    put(`${label}.rtdb`, await attempt(async () => (await rtdb.ref('/').once()).val()));
  };
  await served('0-seed');

  // 4. the editing sequence, each step saved and published through the real cores
  const step = async (label, mutate) => {
    const g = await get();
    put(`${label}.read`, g);
    if (!g || g.status !== 200) return;
    const next = clone(g.body.source); const extra = mutate(next, g.body) || {};
    const s = await save(next, g.body.sourceUpdateTime, extra);
    put(`${label}.save`, s);
    put(`${label}.publish`, await publish(s));
    await served(label);
  };
  await step('1-price', (s) => { s.items[0].price += 1; if (s.items[0].display && Object.prototype.hasOwnProperty.call(s.items[0].display, 'price')) s.items[0].display.price = s.items[0].price; });
  await step('2-add', (s) => { const ref = 'tmp:b12b12b1-0001'; s.items.push({ ref, price: 555, display: { cat: midCat(s), name: 'Producto Base', price: 555, desc: 'nuevo' } }); s.structure.item_order.push(ref); });
  await step('3-move', (s) => {   // the LAST dish (the one just added, when the add went through) to another category the catalog declares
    const it = s.items[s.items.length - 1]; const cats = (s.structure.categories || []).map((c) => c.id).filter((c) => c !== it.display.cat);
    it.display.cat = cats[0];
  });
  // a removal that is NOT declared (refused), then the same removal DECLARED the way the portal declares it (its identity id
  // claimed against the base the editor loaded)
  await step('4-remove-undeclared', (s) => { const it = s.items.pop(); s.structure.item_order = s.structure.item_order.filter((k) => k !== it.key); });
  await step('5-remove', (s, body) => {
    const it = s.items.pop(); s.structure.item_order = s.structure.item_order.filter((k) => k !== it.key);
    s.deleted_ids = { ids: [it.display && it.display.identity_id] };
    return { deleted_ids_loaded_base: body.deletionBase };
  });
  if (more.renameExtra) {
    // the FIRST extra of the restaurant's own source (a data rule), renamed by the portal's own transition; then a later price edit,
    // so the kept key is rebuilt and republished once more
    const XT = freq('./catalog/exposure-transitions');
    const replace = (s, next) => { for (const k of Object.keys(s)) delete s[k]; Object.assign(s, next); };
    await step('6-extra-rename', (s) => { const x = s.extras[0]; replace(s, XT.apply(s, { op: 'extra.rename', key: x.key, name: `${x.display.name} Renombrado` }).source); });
    await step('7-price-after-rename', (s) => { s.items[0].price += 1; if (s.items[0].display && Object.prototype.hasOwnProperty.call(s.items[0].display, 'price')) s.items[0].display.price = s.items[0].price; });
  }
  put('9-final.read', await get());
  return out;
}

// one switch state, both restaurants, in THIS process (run as a child: see main)
async function captureSwitch(dir, name) {
  const sw = SWITCHES.find(([n]) => n === name);
  if (!sw) throw new Error(`capture: unknown switch state ${name}`);
  const { createRequire } = require('module');
  const freq = createRequire(path.join(dir, 'package.json'));
  installSwitches(freq, sw[1], sw[2] || {});
  const { seededRestaurantIds } = freq('./tools/seed-source-store');
  const files = {};
  for (const rid of seededRestaurantIds().slice().sort()) {
    const out = await captureOne(freq, rid, sw[2] || {});
    files[`${rid}.${name}.json`] = `${Object.keys(out).map((k) => `${JSON.stringify(k)}\n${out[k]}`).join('\n')}\n`;
  }
  return files;
}

function captureAll(dir) {
  const { execFileSync } = require('child_process');
  const files = {};
  for (const [name] of SWITCHES) {
    const outJson = execFileSync(process.execPath, [__filename, '--one', dir, name], { maxBuffer: 1 << 30, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
    Object.assign(files, JSON.parse(outJson));
  }
  return files;
}

if (require.main === module && process.argv[2] === '--one') {
  installDeterminism();
  const write = process.stdout.write.bind(process.stdout);
  captureSwitch(path.resolve(process.argv[3]), process.argv[4]).then((files) => { write(JSON.stringify(files)); })
    .catch((e) => { console.error('b12-baseline-capture FAILED:', (e && e.stack) || e); process.exit(1); });
} else if (require.main === module) {
  const dir = path.resolve(process.argv[2] || ''); const outDir = path.resolve(process.argv[3] || '');
  if (!process.argv[2] || !process.argv[3] || !fs.existsSync(path.join(dir, 'package.json'))) { console.error('usage: node test/_b12-baseline-capture.js <functions dir> <out dir>'); process.exit(2); }
  const files = captureAll(dir);
  fs.mkdirSync(outDir, { recursive: true });
  const sums = [];
  for (const name of Object.keys(files).sort()) {
    fs.writeFileSync(path.join(outDir, name), files[name], 'utf8');
    sums.push(`${nodeCrypto.createHash('sha256').update(files[name]).digest('hex')}  ${name}`);
  }
  fs.writeFileSync(path.join(outDir, 'SHA256SUMS'), `${sums.join('\n')}\n`, 'utf8');
  console.log(`b12-baseline-capture: ${sums.length} files → ${outDir}`);
}

module.exports = { captureAll, captureSwitch, installDeterminism, SWITCHES };
