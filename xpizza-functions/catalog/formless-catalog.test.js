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
const V = require('./renderer-vocabulary');
const { validateSource, canonicalize, rendererContract } = require('./source-store');
const { getRestaurantMenu } = require('./catalog-menu');
const { formlessWorld: world, BRAND, clone, quiet } = require('../test/_formless-world');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('formless-catalog: FAILED — exited without completing'); process.exitCode = 1; } });
const show = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`;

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

  {   // ── B12 (Codex #860): the two optional category lists — ABSENT stays absent, a stated list (even an empty one) is published as stated ──
    // A form-less catalog CARRIES both lists (renderer-vocabulary FORMLESS_CARRY), but a source may state neither: the starter does not.
    // The build must then leave the key OUT (absence is meaningful: menu-gates reads «not authored» from it) — never write `undefined`,
    // which Firestore refuses. The store double validates through the installed SDK, so this is the real publisher's write shape.
    const PRq = require('./publish-request');
    const hasUndefined = (v) => v === undefined || (v !== null && typeof v === 'object' && (Array.isArray(v) ? v : Object.values(v)).some(hasUndefined));
    const w = await world();
    const g = await w.get();
    assert.ok(!('pickup_only_cats' in g.body.source.structure) && !('weekend_only_cats' in g.body.source.structure), 'premise — the starter source states neither list');
    for (const f of ['pickup_only_cats', 'weekend_only_cats']) assert.ok(!(f in w.built.structure), `🔴 LISTS-ABSENT-BUILD: the build leaves ${f} out when the source does not state it (never a key holding undefined)`);
    assert.ok(!hasUndefined(w.built), '🔴 LISTS-NO-UNDEFINED: nothing in the built candidate is undefined');
    const live = (await PRq.readActiveBuiltFrom(w.fs, w.rid)).built;
    for (const f of ['pickup_only_cats', 'weekend_only_cats']) assert.ok(!(f in live.structure), `🔴 LISTS-ABSENT-PUBLISHED: the published version has no ${f}`);
    { const sv = await w.served(); assert.ok(sv && sv.body && Array.isArray(sv.body.dishes) && sv.body.dishes.length >= 1, '🔴 LISTS-ABSENT-SERVED: and the menu is served'); }
    // stated lists: one with a category, one EMPTY — both published exactly as stated ([] is a statement, not an absence)
    const w2 = await world((starter) => { starter.structure.pickup_only_cats = [starter.structure.categories[0].id]; starter.structure.weekend_only_cats = []; });
    const live2 = (await PRq.readActiveBuiltFrom(w2.fs, w2.rid)).built;
    assert.deepStrictEqual([live2.structure.pickup_only_cats, live2.structure.weekend_only_cats], [[(await w2.get()).body.source.structure.categories[0].id], []], '🔴 LISTS-STATED-PUBLISHED: a stated list and a stated EMPTY list are published as stated');
    ok('the optional category lists: absent stays absent through build, publish and serve (no undefined reaches the store); a stated list, even empty, is published as stated');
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
    // NO flag anywhere in the source: the field is still carried — every item states an explicit false and the served array is empty
    const w0 = await world();
    assert.deepStrictEqual([w0.built.items.map((i) => i.has_photo), (await w0.served()).body.has_photo], [[false, false], []], '🔴 a source with no photo flag: explicit false per item, served [] — the carry set is declared, never inferred from what the source happens to hold');
    ok('photo flags: stated per item by the build (true and explicit false), published, and served as the sorted array of flagged keys');
  }

  {   // ── ONE contract at the three moments (r1 §6): at save, before publish, before the pointer flips ───────────────────
    const { sourceRefOf } = require('./source-store');
    const { buildSourceCandidate } = require('./candidate-validate');
    const { publishVersion } = require('./catalog-publish');
    const CF = require('./catalog-firestore');
    const breaks = [
      ['a badge outside the shared set', (src) => { src.items[0].display.tags = ['most_ordered']; }, /tag most_ordered is not a badge the renderer can select/],
      ['a category without a name', (src) => { delete src.structure.categories[1].name; }, /cat platos — name is required/],
      ['a dish in an undeclared category', (src) => { src.items[0].display.cat = 'postres'; }, /unknown category postres|category_not_renderable/],
    ];
    for (const [label, breakIt, why] of breaks) {
      const w = await world();
      const g = await w.get(); const live = await CF.getActiveVersionId(w.fs, BRAND);
      // (1) at save
      const bad = clone(g.body.source); breakIt(bad);
      const s = await w.save(bad, g.body.sourceUpdateTime);
      assert.ok(s.status >= 400 && s.status < 500, `🔴 ${label}: refused at SAVE: ${show(s)}`);
      // (2) before publish: a valid save, then the STORED draft is replaced by the broken one (as only a fault could) — the publish refuses
      const good = await w.save(withNew(g.body.source, 'platos'), g.body.sourceUpdateTime);
      assert.strictEqual(good.status, 200, show(good));
      const stored = await w.stored(); breakIt(stored);
      await sourceRefOf(w.fs, BRAND).set(stored);
      const p = await w.publish(good);
      assert.ok(p.status >= 400, `🔴 ${label}: refused BEFORE PUBLISH: ${show(p)}`);
      assert.strictEqual(await CF.getActiveVersionId(w.fs, BRAND), live, `🔴 ${label}: the live version did not move`);
      // (3) before the pointer flips: the publisher itself judges the candidate it is handed, by the same contract
      const w2 = await world();
      const live2 = await CF.getActiveVersionId(w2.fs, BRAND);
      const { inputs, built } = buildSourceCandidate(BRAND, clone(await w2.stored()));
      const cand = { items: clone(built.items), structure: clone(built.structure) }; breakIt(cand);
      await assert.rejects(quiet(() => publishVersion(w2.fs, BRAND, { items: cand.items, structure: cand.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: 'b12', key_mode: built.key_mode, extras_model: built.extras_model }, { expected: { activeVersionId: live2 } })),
        (e) => /publish_refused_invalid/.test(String(e && e.message)) && why.test(String(e && e.message)), `🔴 ${label}: refused BEFORE THE POINTER FLIPS, for the same reason`);
      assert.strictEqual(await CF.getActiveVersionId(w2.fs, BRAND), live2, `🔴 ${label}: the pointer did not move`);
    }
    ok('one contract at the three moments: a bad badge, a nameless category and an undeclared category are each refused at save, before publish and before the pointer flips');
  }

  FINISHED = true;
  console.log(`\nformless-catalog: OK (${n})`);
})().catch((e) => { console.error('formless-catalog FAILED:', (e && e.stack) || e); process.exitCode = 1; });
