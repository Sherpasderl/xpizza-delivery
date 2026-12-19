'use strict';
// B12 (PLAN-5f-B12 r0 D-4, r1 §5, r4 §4) — THE LIVE CATALOG PATH NEVER LOADS THE ORDER-FORM READER.
// Not a list of imports: the FLOWS are run, in a child process where loading catalog/form-menu-source.js (or reading an
// order form's file) THROWS — so a lazy or indirect require on the live path is caught, not only a top-level one.
// The seed sources are produced first, in THIS process, by the form reader (seeding is a form-era tool); the child gets
// them as data and runs: first publish (build + validate + publish), the portal read, save (pre-flight included),
// draft assessment, the publish request's reads, publish (structure gate, structure budget, choice activation), the served menu.
// Run: node catalog/form-free-closure.guard.test.js
const assert = require('node:assert');
const path = require('path');
const { execFileSync } = require('child_process');

const FORM_MODULE = path.join(__dirname, 'form-menu-source.js');

if (process.argv[2] === '--child') {
  // ── the trap, installed before ANY module of the tree is loaded ─────────────────────────────────────────────────────
  const Module = require('module');
  const realLoad = Module._load;
  const loaded = [];
  Module._load = function trapped(request, parent, ...rest) {
    let resolved = null;
    try { resolved = Module._resolveFilename(request, parent); } catch (_) { resolved = null; }
    if (resolved === FORM_MODULE) { const e = new Error(`FORM_READER_LOADED by ${parent && parent.filename}`); e.code = 'FORM_READER_LOADED'; throw e; }
    if (resolved && resolved.startsWith(path.join(__dirname, '..')) && !resolved.includes('node_modules')) loaded.push(path.relative(path.join(__dirname, '..'), resolved));
    return realLoad.call(this, request, parent, ...rest);
  };
  const nodeFs = require('fs');
  const realRead = nodeFs.readFileSync;
  nodeFs.readFileSync = function guarded(p, ...rest) {
    if (typeof p === 'string' && /(xpizza-orders|la-musa-orders)[\\/]index\.html$/.test(p)) { const e = new Error(`ORDER_FORM_READ ${p}`); e.code = 'ORDER_FORM_READ'; throw e; }
    return realRead.call(this, p, ...rest);
  };
  process.env.EDIT_TOKEN_SECRET = 'c'.repeat(32);
  const seeds = JSON.parse(realRead.call(nodeFs, 0, 'utf8'));
  const mode = process.argv[3];   // 'flows' | 'sensitivity'
  const quiet = async (f) => { const keep = [console.log, console.warn, console.error]; console.log = console.warn = console.error = () => {}; try { return await f(); } finally { [console.log, console.warn, console.error] = keep; } };
  const clone = (v) => JSON.parse(JSON.stringify(v));

  (async () => {
    if (mode === 'sensitivity') {   // the trap itself: a live module that DID load the form reader is caught
      let caught = null;
      try { require('./generate-form-bundle').catalogSnapshot(Object.keys(seeds)[0]); } catch (e) { caught = e && e.code; }
      process.stdout.write(JSON.stringify({ caught }));
      return;
    }
    const { makeDb } = require('./firestore-fake');
    const { createFakeDb } = require('../merchant/_fake-db');
    const { Timestamp } = require('firebase-admin/firestore');
    const { sourceRefOf, canonicalize } = require('./source-store');
    const { buildSourceCandidate } = require('./candidate-validate');
    const { publishVersion } = require('./catalog-publish');
    const CF = require('./catalog-firestore');
    const { authorizeCatalogEdit } = require('./catalog-edit-auth');
    const { editCatalogCore } = require('./edit-catalog-handler');
    const { publishEditedCore } = require('./publish-edited-handler');
    const { getEditableCatalogCore } = require('./portal-reads');
    const PR = require('./publish-request');
    const PM = require('./public-menu');
    const { addProductIo } = require('./add-product-io');
    const report = {};
    for (const rid of Object.keys(seeds)) {
      const flows = [];
      const U = `owner_${rid}`;
      const fsdb = makeDb();
      const rtdb = createFakeDb({ brands: { [rid]: { name: rid, active: true, locations: { [rid]: 'member' }, activation: { state: 'legacy', since: 1 } } },
        restaurants: { [rid]: { identity: { name: rid } } }, brand_members: { [rid]: { owners: { [U]: { granted_at: 1 } } } } });
      const seed = canonicalize(clone(seeds[rid]));
      // first publication: the live build + validation + the publisher
      const { inputs, built } = buildSourceCandidate(rid, clone(seed));
      await fsdb.collection('restaurants').doc(rid).set({ pricing_key_mode: seed.key_mode });
      await sourceRefOf(fsdb, rid).set(clone(seed));
      await quiet(() => publishVersion(fsdb, rid, { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: 'closure', key_mode: built.key_mode, extras_model: built.extras_model }, { expected: { activeVersionId: null } }));
      flows.push('first-publish');
      const readActiveBuilt = async () => PR.readActiveBuiltFrom(fsdb, rid);
      const authorize = (r, q) => authorizeCatalogEdit({ db: rtdb, verifyIdToken: async () => ({ uid: U, email: `${U}@closure.example` }) }, q, r);
      const rq = (m) => ({ method: m, query: { restaurantId: rid }, get: (h) => (String(h).toLowerCase() === 'authorization' ? 'Bearer t' : undefined) });
      const toPrecondition = (v) => { if (typeof v !== 'string') return v; const [a, b] = v.split('.'); return /^\d+$/.test(a || '') && /^\d+$/.test(b || '') ? new Timestamp(Number(a), Number(b)) : v; };
      const io = addProductIo({ fs: fsdb, rtdb });
      const read = () => quiet(() => getEditableCatalogCore({ db: rtdb, fsdb, readActiveVersionId: CF.getActiveVersionId, readActiveBuilt, authorize, now: () => 6000 }, rq('GET')));
      // the portal read (it assesses the stored draft: draft-assess)
      const g = await read();
      assert.strictEqual(g.status, 200, `${rid} portal read: ${JSON.stringify(g.body).slice(0, 200)}`);
      flows.push('portal-read', 'draft-assess');
      // save (pre-flight + structure gate + validation)
      const next = clone(g.body.source); next.items[0].price += 1; if (next.items[0].display && Object.prototype.hasOwnProperty.call(next.items[0].display, 'price')) next.items[0].display.price = next.items[0].price;
      const s = await quiet(() => editCatalogCore({ db: fsdb, authorize, readActiveBuilt, toPrecondition, addProduct: io }, { restaurantId: rid, source: next, baseSourceUpdateTime: g.body.sourceUpdateTime }, rq('POST')));
      assert.strictEqual(s.status, 200, `${rid} save: ${JSON.stringify(s.body).slice(0, 200)}`);
      flows.push('save', 'pre-flight');
      // the publish request (a manager's path; here the read side that rebuilds the draft and the live version)
      const draftBuilt = await quiet(() => PR.readDraftFrom(fsdb, rid));
      assert.ok(draftBuilt, `${rid}: the draft rebuilds`);
      flows.push('publish-request-read');
      // publish
      const p = await quiet(() => publishEditedCore({ db: fsdb, authorize, readActiveBuilt, readDraft: () => PR.readDraftFrom(fsdb, rid), publishVersion, addProduct: io },
        { restaurantId: rid, token: s.body.token, fiscalAck: true, acknowledgedChanges: ((s.body.diff && s.body.diff.largeChangeSet) || []).map((l) => ({ key: l.key, surface: l.surface })) }, rq('POST')));
      assert.strictEqual(p.status, 200, `${rid} publish: ${JSON.stringify(p.body).slice(0, 200)}`);
      flows.push('publish');
      const served = await quiet(() => PM.buildPublicMenu(fsdb, rid, { known: new Set([rid]), isActive: async () => true, overlayIdentity: false }));
      assert.ok(served && served.body, `${rid}: the menu is served`);
      flows.push('served-menu');
      const g2 = await read();
      assert.strictEqual(g2.status, 200);
      flows.push('portal-read-after-publish');
      report[rid] = flows;
    }
    process.stdout.write(JSON.stringify({ report, formReaderLoaded: loaded.includes(path.join('catalog', 'form-menu-source.js')), loaded: [...new Set(loaded)] }));
  })().catch((e) => { process.stdout.write(JSON.stringify({ failed: String((e && e.stack) || e).slice(0, 1500), code: (e && e.code) || null })); process.exitCode = 1; });
} else {
  let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
  const { buildSourceFromCode, seededRestaurantIds } = require('../tools/seed-source-store');
  const seeds = Object.fromEntries(seededRestaurantIds().map((rid) => [rid, JSON.parse(JSON.stringify(buildSourceFromCode(rid)))]));
  assert.ok(Object.keys(seeds).length >= 2, 'premise — both form-seeded restaurants');
  const child = (mode) => {
    let out;
    try { out = execFileSync(process.execPath, [__filename, '--child', mode], { input: JSON.stringify(seeds), encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['pipe', 'pipe', 'inherit'] }); }
    catch (e) { out = e.stdout || ''; }
    return JSON.parse(out || '{"failed":"no output"}');
  };
  {
    const s = child('sensitivity');
    assert.strictEqual(s.caught, 'FORM_READER_LOADED', `🔴 the trap catches a lazy require of the form reader (got ${JSON.stringify(s)})`);
    ok('the trap is live: a module that lazily requires the form reader is caught');
  }
  {
    const r = child('flows');
    assert.ok(!r.failed, `🔴 a live flow loaded the order-form reader or read a form: ${r.code || ''} ${r.failed || ''}`);
    assert.strictEqual(r.formReaderLoaded, false, '🔴 catalog/form-menu-source.js was never loaded by the live flows');
    const want = ['first-publish', 'portal-read', 'draft-assess', 'save', 'pre-flight', 'publish-request-read', 'publish', 'served-menu', 'portal-read-after-publish'];
    for (const rid of Object.keys(seeds)) assert.deepStrictEqual(r.report[rid], want, `🔴 ${rid}: every flow ran to its end`);
    // the flows really went through the modules r1 §5 names (each was loaded BY a flow, under the trap)
    for (const m of ['catalog-build.js', 'candidate-validate.js', 'source-store.js', 'catalog-publish.js', 'edit-catalog-handler.js', 'edit-preflight.js', 'publish-edited-handler.js', 'publish-request.js', 'draft-assess.js',
      'structure-gate.js', 'structure-budget.js', 'choice-activation.js', 'portal-reads.js', 'public-menu.js', 'generate-form-bundle.js', 'catalog-menu.js', 'frozen-keys.js', 'review-diff.js', 'renderer-vocabulary.js']) {
      assert.ok(r.loaded.includes(path.join('catalog', m)), `premise — the flows loaded catalog/${m}`);
    }
    ok(`first publish, portal read, save, publish, served menu and their helpers ran for ${Object.keys(seeds).join(', ')} with the form reader trapped (${r.loaded.length} modules loaded)`);
  }
  console.log(`\nform-free-closure.guard: OK (${n})`);
}
