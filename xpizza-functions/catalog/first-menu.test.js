'use strict';
// B12b server (PLAN-5f-B12b-server r3 §2.2) — THE EDITOR ON A NEVER-PUBLISHED CATALOG, AND ITS FIRST PUBLICATION.
// A brand catalog exactly as createBrandCatalog leaves it (the bootstrap source, no active pointer), driven through the REAL cores:
// getEditableCatalog → editCatalog → publishEdited → the served menu. «Authoring state» = the catalog has NO active pointer (read from
// the store); the draft is judged against an EMPTY ACTIVE, so every existing rule sees it as additions.
//   FM-READ          the read is a normal editable read: the source as stored, first_publication, can_publish false, publish_blocked
//   FM-READ-LIVE     a published catalog's read carries none of the three fields
//   FM-SAVE-STAGED   the first category is a staged entry — saved
//   FM-MARKER        `state` arrives and is stored exactly as createBrandCatalog wrote it; a body without it, or with another value, is refused
//   FM-TOKEN         the save's token verifies against the stored document (read back)
//   FM-PAIR          the pair and the weekend statement are server-owned in the authoring state too
//   FM-BUDGET-OFF    a complete first menu (more products and sections than one LIVE publication may add) is ONE save; the absolute caps stay
//   FM-PUBLISH-EMPTY zero products ⇒ 409 publish_blocked / no_products, nothing written
//   FM-PUBLISH       the first publication: from null, first_publication, active; the pointer set; the served menu is the draft
//   FM-FENCE         a first publication landing between an authoring save's read and its commit ⇒ that save writes nothing (stale_edit)
//   FM-CONTENTION    a held publication lease ⇒ 409 publish_in_progress, retryable, Retry-After 2, nothing written — first menu or live
//   FM-READINESS     «menú publicado» is READ from the publication (the one verdict): false before, true after; equal to today's answer for the founders
//   FM-READINESS-FOUNDERS  the form-seeded restaurants, real shape: the old reader (menus/{brand}) == the new reader == true
//   FM-AFTER         after it the catalog is an ordinary one: the per-publication budgets apply, the read drops the three fields, the marker stays
// The sections switch is stated here until this slice's last commit turns it on in platform-structure.js.
// Run: node catalog/first-menu.test.js
const assert = require('node:assert');
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'k'.repeat(32);
{ const p = require.resolve('./platform-structure'); const real = require(p); require.cache[p] = { id: p, filename: p, loaded: true, exports: { ...real, structureCapabilities: () => ({ ...real.structureCapabilities(), sections: true }) } }; }
const ST = require('./section-transitions');
const AP = require('./add-product');
const CF = require('./catalog-firestore');
const { sourceRefOf } = require('./source-store');
const { verifyEditToken, sha256 } = require('./catalog-edit');
const { emptyWorld, formlessWorld, founderWorld, clone } = require('../test/_formless-world');
const { acquireLease, releaseLease } = require('./catalog-publish');
const RR = require('../branches/readiness-readers');
const S = require('../branches/branch-store');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('first-menu: FAILED — exited without completing'); process.exitCode = 1; } });
const show = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 360)}`;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
let REF = 0;
const ref = () => `tmp:b12bf1f1-${String(REF += 1).padStart(4, '0')}`;
async function saveEdit(w, mutate) { const g = await w.get(); assert.strictEqual(g.status, 200, `the read: ${show(g)}`); const src = clone(g.body.source); const out = mutate(src) || src; return { g, s: await w.save(out, g.body.sourceUpdateTime), sent: out }; }
// the portal's own edits (the documented contract): stage sections; promote each with its first products
const stage = (ids) => (s) => { s.structure.staged_categories = ids.map((id) => ({ id, name: id[0].toUpperCase() + id.slice(1), after: null })); };
const promoteAll = (perCat) => (s) => {
  const staged = s.structure.staged_categories || [];
  const order = ST.promotedOrder(s.structure.categories.map((c) => c.id), staged.map((e) => ({ id: e.id, after: e.after })));
  const byId = new Map([...s.structure.categories.map((c) => [c.id, c]), ...staged.map((e) => [e.id, { id: e.id, name: e.name }])]);
  s.structure.categories = order.map((id) => byId.get(id)); delete s.structure.staged_categories;
  for (const e of staged) for (let i = 0; i < perCat; i++) { const r = ref(); s.items.push({ ref: r, price: 100 + i, display: { cat: e.id, name: `Plato ${e.id} ${i + 1}`, price: 100 + i, desc: 'nuevo' } }); s.structure.item_order.push(r); }
};

const factsOf = (w) => S.readinessFacts(w.rtdb, w.loc, w.rid, {}, [], RR.portalReaders(w.rtdb, w.rid, w.fs));
async function contention(w, saved, what) {
  const before = await CF.getActiveVersionId(w.fs, w.rid);
  const lease = await acquireLease(w.fs, w.rid);
  const busy = await w.publish(saved);
  assert.deepStrictEqual([busy.status, busy.body, busy.headers], [409, { error: 'publish_in_progress', retryable: true }, { 'Retry-After': '2' }], `🔴 FM-CONTENTION (${what}): ${show(busy)}`);
  assert.strictEqual(await CF.getActiveVersionId(w.fs, w.rid), before, `🔴 FM-CONTENTION (${what}): the pointer did not move`);
  await releaseLease(w.fs, w.rid, lease);
}

(async () => {
  // FM-READINESS-FOUNDERS (advisor 2026-12-14; rule 27): on the two form-seeded restaurants' REAL shape — the shipped source, published by
  // the real publication, then edited and published through the portal's path (which writes the kitchen list as production does) — the
  // OLD reader (branch-store's default: the kitchen-list node menus/{brand}) and the NEW reader (the publication and its pair) give the
  // SAME answer, true. So nothing that is live today reads differently.
  for (const rid of require('../tools/seed-source-store').seededRestaurantIds().slice().sort()) {
    const w = await founderWorld(rid);
    assert.strictEqual(await RR.menuPublished(w.fs, w.rtdb, w.rid), true, `🔴 FM-READINESS-FOUNDERS ${rid}: the seeded publication reads published through the new reader`);
    const e = await saveEdit(w, (s) => { const it = s.items.find((i) => typeof i.key === 'string' && typeof i.price === 'number'); it.price += 5; it.display.price = it.price; });
    assert.strictEqual(e.s.status, 200, `setup ${rid}: a price edit saved — ${show(e.s)}`);
    const p = await w.publish(e.s);
    assert.strictEqual(p.status, 200, `setup ${rid}: published through the portal's path — ${show(p)}`);
    assert.ok((await w.rtdb.ref(`menus/${w.rid}`).once('value')).val() != null, `premise ${rid}: the publication wrote the kitchen list (the old reader's node), by production's own writer`);
    const oldFact = (await S.readinessFacts(w.rtdb, w.loc, w.rid, {}, [], {})).menuPublished;
    const newFact = (await factsOf(w)).menuPublished;
    assert.deepStrictEqual([oldFact, newFact], [true, true], `🔴 FM-READINESS-FOUNDERS ${rid}: the old reader and the new reader both say published`);
  }
  ok('«menú publicado» on the form-seeded restaurants: the old reader (kitchen list) and the new reader (the publication) agree — true');
  {
    const w = await emptyWorld();
    const stored0 = await w.stored();
    assert.strictEqual(await CF.getActiveVersionId(w.fs, w.rid), null, 'premise: no active pointer');
    const g = await w.get();
    assert.strictEqual(g.status, 200, `🔴 FM-READ: a never-published catalog is editable — ${show(g)}`);
    assert.deepStrictEqual(g.body.source, stored0, '🔴 FM-READ-SOURCE: the read always carries the source, exactly as stored (the marker included)');
    assert.deepStrictEqual([g.body.first_publication, g.body.can_publish, g.body.publish_blocked, g.body.activeVersionId], [true, false, 'no_products', null], `🔴 FM-READ-FLAGS: ${show(g)}`);
    ok('the read of a never-published catalog: the source as stored, first_publication, can_publish false (no_products)');

    // the first category is a staged entry
    const s1 = await saveEdit(w, stage(['entradas']));
    assert.strictEqual(s1.s.status, 200, `🔴 FM-SAVE-STAGED: the first section is staged — ${show(s1.s)}`);
    const doc1 = await sourceRefOf(w.fs, w.rid).get(); const stored1 = doc1.data();
    assert.strictEqual(stored1.state, stored0.state, '🔴 FM-MARKER: the marker is stored exactly as it was written (a string, never null)');
    assert.ok(typeof stored1.state === 'string' && stored1.state, 'premise: the marker is a string');
    const g1 = await w.get();
    const v1 = verifyEditToken(s1.s.body.token, { rid: w.rid, baseActiveVersionId: null, sourceUpdateTime: g1.body.sourceUpdateTime, sourceHash: sha256(stored1), diff: s1.s.body.diff });
    assert.ok(v1.ok, `🔴 FM-TOKEN: the save's token verifies against the stored document read back — ${JSON.stringify(v1)}`);
    assert.deepStrictEqual([g1.body.can_publish, g1.body.publish_blocked], [false, 'no_products'], '🔴 FM-READ-FLAGS: a staged-only draft still has no product');
    // the marker is not the portal's to change
    for (const [label, mut] of [['removed', (s) => { delete s.state; }], ['changed', (s) => { s.state = 'live'; }], ['nulled', (s) => { s.state = null; }]]) {
      const bad = await saveEdit(w, mut);
      assert.ok(bad.s.status >= 400 && bad.s.status < 500, `🔴 FM-MARKER-OWNED: a body with the marker ${label} is refused, never repaired — ${show(bad.s)}`);
    }
    // the pair and the statement are server-owned here too
    for (const [label, mut] of [['key_mode', (s) => { s.key_mode = 'name'; }], ['extras_model', (s) => { s.extras_model = 'count_once'; }], ['weekend_policy', (s) => { s.structure.weekend_policy = { authored: false }; }]]) {
      const bad = await saveEdit(w, mut);
      assert.ok(bad.s.status >= 400 && bad.s.status < 500, `🔴 FM-PAIR: ${label} cannot be changed while authoring — ${show(bad.s)}`);
    }
    assert.deepStrictEqual((await w.stored()), stored1, '🔴 FM-REFUSED-WRITES-NOTHING: the refused saves wrote nothing');
    ok('the first section is staged; the marker and the pair travel unchanged and are refused when altered; the token verifies against the stored document');

    // zero products cannot be published
    const p0 = await w.publish(s1.s);
    assert.deepStrictEqual([p0.status, p0.body.error, p0.body.reason], [409, 'publish_blocked', 'no_products'], `🔴 FM-PUBLISH-EMPTY: ${show(p0)}`);
    assert.strictEqual(await CF.getActiveVersionId(w.fs, w.rid), null, '🔴 FM-PUBLISH-EMPTY: nothing was published');
    ok('a draft with no product cannot be published: 409 publish_blocked / no_products, the pointer untouched');

    // a complete first menu in ONE save: more products and sections than one LIVE publication may add
    const CATS = ['entradas', 'platos', 'postres', 'bebidas', 'combos'];
    const PER = Math.ceil((AP.MAX_ADDITIONS + 5) / CATS.length);
    assert.ok(Number.isInteger(AP.MAX_ADDITIONS) && CATS.length * PER > AP.MAX_ADDITIONS, 'premise: more products than the per-publication addition budget');
    const s2 = await saveEdit(w, stage(CATS));
    assert.strictEqual(s2.s.status, 200, `staging five sections: ${show(s2.s)}`);
    const s3 = await saveEdit(w, promoteAll(PER));
    assert.strictEqual(s3.s.status, 200, `🔴 FM-BUDGET-OFF: a complete first menu (${CATS.length} sections, ${CATS.length * PER} products) is one save — ${show(s3.s)}`);
    const g3 = await w.get();
    assert.deepStrictEqual([g3.body.first_publication, g3.body.can_publish, has(g3.body, 'publish_blocked')], [true, true, false], `🔴 FM-READ-FLAGS: with a product it can be published — ${show(g3).slice(0, 200)}`);
    assert.strictEqual((await w.stored()).state, stored0.state, '🔴 FM-MARKER: still stored unchanged after the allocator rewrote the document');
    // the absolute caps stay
    const tooMany = await saveEdit(w, (s) => { for (let i = 0; i < 31; i++) { const id = `extra_${i}`; s.structure.categories.push({ id, name: `Extra ${i}` }); const r = ref(); s.items.push({ ref: r, price: 50, display: { cat: id, name: `Plato extra ${i}`, price: 50, desc: 'x' } }); s.structure.item_order.push(r); } });
    assert.ok(tooMany.s.status >= 400 && tooMany.s.status < 500, `🔴 FM-CAPS-STAY: the absolute section cap still refuses — ${show(tooMany.s)}`);
    ok(`a complete first menu is ONE save (${CATS.length * PER} products > the per-publication budget of ${AP.MAX_ADDITIONS}); the absolute caps still refuse`);

    // the first publication
    const s4 = await saveEdit(w, () => {});
    assert.strictEqual(s4.s.status, 200, show(s4.s));
    assert.strictEqual(await RR.menuPublished(w.fs, w.rtdb, w.rid), false, '🔴 FM-READINESS-BEFORE: nothing is published yet');
    assert.strictEqual((await factsOf(w)).menuPublished, false, '🔴 FM-READINESS-BEFORE: the readiness fact is false before the first publication');
    await contention(w, s4.s, 'a first menu');
    const p = await w.publish(s4.s);
    assert.strictEqual(p.status, 200, `🔴 FM-PUBLISH: the first publication — ${show(p)}`);
    assert.deepStrictEqual([p.body.from, p.body.first_publication, typeof p.body.active], [null, true, 'boolean'], `🔴 FM-PUBLISH-BODY: ${show(p)}`);
    const active = await CF.getActiveVersionId(w.fs, w.rid);
    assert.ok(active != null && String(active) === String(p.body.versionId), '🔴 FM-PUBLISH-POINTER: the pointer names the published version');
    const menu = (await w.served()).body;
    assert.deepStrictEqual([menu.categories.map((c) => c.id), menu.dishes.length], [CATS, CATS.length * PER], '🔴 FM-PUBLISH-SERVED: the served menu is the draft');
    ok('the first publication: from null, the pointer set, the served menu is the whole first menu');
    assert.strictEqual((await factsOf(w)).menuPublished, true, '🔴 FM-READINESS-AFTER: the readiness fact is read from the publication — true once the menu is published with its pair');
    ok('«menú publicado»: false before the first publication, true after it, read from the publication');

    // after it: an ordinary catalog
    const g5 = await w.get();
    assert.deepStrictEqual([has(g5.body, 'first_publication'), has(g5.body, 'publish_blocked'), has(g5.body, 'can_publish')], [false, false, false], '🔴 FM-AFTER-READ: a published catalog\'s read carries none of the three fields');
    assert.strictEqual(g5.body.source.state, stored0.state, '🔴 FM-AFTER-MARKER: the marker stays where it was written, inert');
    const over = await saveEdit(w, (s) => { for (let i = 0; i < AP.MAX_ADDITIONS + 1; i++) { const r = ref(); s.items.push({ ref: r, price: 60, display: { cat: 'platos', name: `Otro plato ${i}`, price: 60, desc: 'x' } }); s.structure.item_order.push(r); } });
    assert.ok(over.s.status >= 400 && over.s.status < 500, `🔴 FM-AFTER-BUDGET: with an active version the per-publication addition budget applies — ${show(over.s)}`);
    // the allocator's OWN budget, at its own boundary (the comparison states the same limit after it): the very document that save sent
    const alloc = (firstMenu) => { try { AP.allocateAdditions({ incoming: clone(over.sent), stored: clone(g5.body.source), activeItems: g5.body.source.items.map((it) => ({ key: it.key, display: it.display })),
      keyMode: g5.body.source.key_mode || 'name', hwm: null, registryHasKey: () => false, firstMenu }); return null; } catch (e) { return e.code || String(e.message); } };
    assert.deepStrictEqual([alloc(false), alloc(true) === 'too_many_additions'], ['too_many_additions', false], '🔴 FM-AFTER-BUDGET-ALLOC: the allocator refuses more additions than one publication may carry, unless the catalog has no active version');
    const one = await saveEdit(w, (s) => { const r = ref(); s.items.push({ ref: r, price: 60, display: { cat: 'platos', name: 'Uno más', price: 60, desc: 'x' } }); s.structure.item_order.push(r); });
    assert.strictEqual(one.s.status, 200, `an ordinary addition after the first publication: ${show(one.s)}`);
    const v2 = verifyEditToken(one.s.body.token, { rid: w.rid, baseActiveVersionId: active, sourceUpdateTime: (await w.get()).body.sourceUpdateTime, sourceHash: sha256(await w.stored()), diff: one.s.body.diff });
    assert.ok(v2.ok, `🔴 FM-TOKEN-AFTER: a save after the first publication verifies against the stored document — ${JSON.stringify(v2)}`);
    const p2 = await w.publish(one.s);
    assert.deepStrictEqual([p2.status, has(p2.body, 'first_publication')], [200, false], `🔴 FM-AFTER-PUBLISH: the second publication is an ordinary one — ${show(p2)}`);
    ok('after the first publication it is an ordinary catalog: budgets apply, the read and the publish answer as for any restaurant, the marker stays inert');
  }

  {
    // the fence: this save was judged against the EMPTY active (it removes the only product, which a live comparison would not let
    // through as-is); the first publication lands after its reads and before its commit
    const w = await emptyWorld();
    assert.strictEqual((await saveEdit(w, stage(['entradas']))).s.status, 200, 'setup: staged');
    const withProduct = await saveEdit(w, promoteAll(1));
    assert.strictEqual(withProduct.s.status, 200, `setup: one product — ${show(withProduct.s)}`);
    const g = await w.get(); const body = clone(g.body.source);
    body.items = []; body.structure.item_order = []; body.structure.categories = [];
    const stored = await w.stored();
    const realTx = w.fs.runTransaction; let landed = null;
    w.fs.runTransaction = async (fn) => { w.fs.runTransaction = realTx; landed = await w.publish(withProduct.s); return realTx(fn); };
    const late = await w.save(body, g.body.sourceUpdateTime);
    w.fs.runTransaction = realTx;
    assert.ok(landed && landed.status === 200, `premise: the first publication landed inside the save — ${landed && show(landed)}`);
    assert.deepStrictEqual([late.status, late.body.error], [409, 'stale_edit'], `🔴 FM-FENCE: a pointer at commit ⇒ nothing is written — ${show(late)}`);
    assert.deepStrictEqual(await w.stored(), stored, '🔴 FM-FENCE: the draft is exactly what was published');
    assert.strictEqual((await w.served()).body.dishes.length, 1, '🔴 FM-FENCE: the published product is still served');
    const again = await saveEdit(w, (s2) => { s2.items = []; s2.structure.item_order = []; s2.structure.categories = []; });
    assert.ok(again.s.status >= 400 && again.s.status < 500, `🔴 FM-FENCE-LIVE: after the reload the same edit is judged against the live version and refused — ${show(again.s)}`);
    ok('a first publication landing inside an authoring save: the save writes nothing, and its edit is then judged against the live menu');
  }

  {
    const w = await formlessWorld();
    const one = await saveEdit(w, (s) => { s.items[0].price += 1; s.items[0].display.price += 1; });
    assert.strictEqual(one.s.status, 200, show(one.s));
    await contention(w, one.s, 'a live menu');
    ok('a held publication lease answers 409 publish_in_progress (retryable, Retry-After 2) and writes nothing — a first menu and a live one alike');
  }
  for (const rid of ['x_pizza', 'la_musa']) {
    // the founders: today's answer is the realtime menu node; the verdict read from their publication must give the same
    const w = await founderWorld(rid);
    await w.rtdb.ref(`menus/${rid}`).set({ published: true });
    const today = (await S.readinessFacts(w.rtdb, rid, rid, {}, [], RR.portalReaders(w.rtdb, rid))).menuPublished;
    const wired = (await factsOf(w)).menuPublished;
    assert.deepStrictEqual([today, wired], [true, true], `🔴 FM-READINESS-EQUIV ${rid}: the wired reader answers what today's default answers`);
  }
  ok('the founders\' «menú publicado» is unchanged by the wired reader');

  {
    // ONE readiness answer on every path: the command-line brand activation reads the same verdict as the portal
    const { runBranchesAdmin } = require('../branches/branches-admin-core');
    const w = await emptyWorld();
    await w.rtdb.ref(`restaurants/${w.loc}/identity/active`).set(false);
    // G6 S5a: a brand activation exists only from OFF — the brand as its deactivation leaves it. The CLI now prints the evaluator's
    // hint for the same fact (catalog_not_published); the portal's single-branch answer keeps menu_not_published.
    await w.rtdb.ref(`brands/${w.rid}`).update({ activation: { state: 'off', since: 1 }, ever_activated: true });
    const cli = async () => { const lines = []; await runBranchesAdmin({ rtdb: w.rtdb, fs: w.fs, op: 'activate-brand', id: w.rid, opts: { open: [w.loc] }, apply: false, nowMs: 5000, log: (l) => lines.push(String(l)) }); return lines.join('\n'); };
    const before = await cli();
    assert.ok(/catalog_not_published/.test(before) && (await factsOf(w)).menuPublished === false, `🔴 FM-READINESS-CLI: before the first publication both paths say the menu is not published — ${before.slice(0, 240)}`);
    assert.strictEqual((await saveEdit(w, stage(['entradas']))).s.status, 200, 'setup: staged');
    const saved = await saveEdit(w, promoteAll(1));
    assert.strictEqual((await w.publish(saved.s)).status, 200, 'setup: published');
    await w.rtdb.ref(`menus/${w.rid}`).remove();   // the kitchen list is best-effort and may lag: the answer must not depend on it
    const after = await cli();
    assert.ok(!/catalog_not_published/.test(after) && /catalog_not_certified/.test(after) && (await factsOf(w)).menuPublished === true, `🔴 FM-READINESS-CLI: after it both paths say published, without the kitchen list node — ${after.slice(0, 240)}`);
    ok('the command-line activation and the portal give the same «menú publicado» answer');
  }

  {
    const w = await formlessWorld();
    const g = await w.get();
    assert.deepStrictEqual([has(g.body, 'first_publication'), has(g.body, 'publish_blocked'), has(g.body, 'can_publish')], [false, false, false], '🔴 FM-READ-LIVE: a published catalog\'s read is unchanged');
    ok('a published catalog\'s read carries none of the authoring fields');
  }

  FINISHED = true;
  console.log(`\nfirst-menu: OK (${n})`);
})().catch((e) => { console.error(e && (e.stack || e)); process.exit(1); });
