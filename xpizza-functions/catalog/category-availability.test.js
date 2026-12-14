'use strict';
// B12b server (PLAN-5f-B12b-server r3 §2.1) — A CATEGORY'S AVAILABILITY, through the REAL cores (getEditableCatalog → editCatalog →
// publishEdited → the served menu) over the in-memory stores, on three restaurants: a form-less brand catalog and the two that ship an
// order form. The portal has no op for this: it edits the two lists in the source it was given and saves the document.
//   AV-LIVE-ON / OFF   a LIVE category enters / leaves a list: saved, published, served; the list key appears with its first entry and
//                      disappears with its last (absent = none)
//   AV-EMPTIED         a list left [] is refused (one representation of «none»)
//   AV-UNKNOWN         a staged id, or an id that is no category, in a list ⇒ refused
//   AV-REDEEM          the reward-eligibility list is NOT opened by the same door
//   AV-POLICY          the weekend statement is untouched and the published weekend keys are the list × the category's dishes
//   AV-STAGED          a staged category carries its intent as flags on its entry (only when true); any other value / key refused
//   AV-PROMOTE         the promoting save writes the intent into the lists — exactly; a missing or an unasked entry ⇒ staged_promotion_mismatch
// The sections switch is ON here as it is in production from this slice's last commit (platform-structure.js); until that commit lands
// this file states it itself.
// Run: node catalog/category-availability.test.js
const assert = require('node:assert');
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'k'.repeat(32);
{ const p = require.resolve('./platform-structure'); const real = require(p); require.cache[p] = { id: p, filename: p, loaded: true, exports: { ...real, structureCapabilities: () => ({ ...real.structureCapabilities(), sections: true }) } }; }
const ST = require('./section-transitions');
const { formlessWorld, founderWorld, clone } = require('../test/_formless-world');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('category-availability: FAILED — exited without completing'); process.exitCode = 1; } });
const show = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`;
const LISTS = ['pickup_only_cats', 'weekend_only_cats'];
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const NAMED = (src) => src.structure.categories.every((c) => typeof c.name === 'string' && c.name);
let REF = 0;
const withNew = (source, cat) => { const s = clone(source); const ref = `tmp:b12bb12b-${String(REF += 1).padStart(4, '0')}`; s.items.push({ ref, price: 300, display: { cat, name: `Plato Disponible ${REF}`, price: 300, desc: 'nuevo' } }); s.structure.item_order.push(ref); return s; };
const WORLDS = [['a form-less brand catalog', () => formlessWorld()], ['la_musa', () => founderWorld('la_musa')], ['x_pizza', () => founderWorld('x_pizza')]];
// one edit, saved; returns the save's answer and the read it started from
async function saveEdit(w, mutate) { const g = await w.get(); assert.strictEqual(g.status, 200, show(g)); const src = clone(g.body.source); mutate(src); return { g, s: await w.save(src, g.body.sourceUpdateTime) }; }
// a live category that is in neither list, with at least one dish
const freeCat = (src) => src.structure.categories.map((c) => c.id).find((id) => LISTS.every((f) => !(src.structure[f] || []).includes(id)) && src.items.some((i) => i.display.cat === id));

(async () => {
  for (const [who, make] of WORLDS) {
    for (const f of LISTS) {
      const w = await make();
      const src0 = (await w.get()).body.source; const cat = freeCat(src0); const before = src0.structure[f];
      assert.ok(cat, `premise (${who}): a live category outside the lists`);
      // ON
      const on = await saveEdit(w, (s) => { s.structure[f] = [...(s.structure[f] || []), cat]; });
      assert.strictEqual(on.s.status, 200, `🔴 AV-LIVE-ON (${who}, ${f}): a live category enters the list — ${show(on.s)}`);
      const p1 = await w.publish(on.s);
      assert.strictEqual(p1.status, 200, `🔴 AV-LIVE-ON-PUBLISH (${who}, ${f}): ${show(p1)}`);
      const stored1 = await w.stored();
      assert.deepStrictEqual(stored1.structure[f], [...(before || []), cat], `🔴 AV-LIVE-ON-STORED (${who}, ${f})`);
      assert.deepStrictEqual(stored1.structure.weekend_policy, src0.structure.weekend_policy, `🔴 AV-POLICY (${who}): the weekend statement is untouched`);
      const menu1 = (await w.served()).body;
      assert.ok(Array.isArray(menu1[f]) && menu1[f].includes(cat), `🔴 AV-LIVE-ON-SERVED (${who}, ${f}): the served menu states it (${JSON.stringify(menu1[f])})`);
      // OFF: back to what it was; a list that empties loses its key
      const off = await saveEdit(w, (s) => { const l = s.structure[f].filter((id) => id !== cat); if (l.length) s.structure[f] = l; else delete s.structure[f]; });
      assert.strictEqual(off.s.status, 200, `🔴 AV-LIVE-OFF (${who}, ${f}): ${show(off.s)}`);
      assert.strictEqual((await w.publish(off.s)).status, 200, `🔴 AV-LIVE-OFF-PUBLISH (${who}, ${f})`);
      const stored2 = await w.stored();
      assert.deepStrictEqual([has(stored2.structure, f), stored2.structure[f]], [before !== undefined, before], `🔴 AV-LIVE-OFF-ABSENT (${who}, ${f}): the list is what it was — absent when it empties`);
      const menu2 = (await w.served()).body;
      assert.strictEqual(has(menu2, f), before !== undefined, `🔴 AV-LIVE-OFF-SERVED (${who}, ${f}): the served menu no longer states an emptied list`);
    }
    ok(`${who}: a live category enters and leaves each list — saved, published, served; the key appears with the first entry and goes with the last`);
  }

  for (const [who, make] of WORLDS) {
    const w = await make();
    const src0 = (await w.get()).body.source; const cat = freeCat(src0);
    for (const f of LISTS) {
      if (!has(src0.structure, f)) {
        const e = await saveEdit(w, (s) => { s.structure[f] = []; });
        assert.deepStrictEqual([e.s.status, e.s.body.error, e.s.body.field], [400, 'structure_changed', f], `🔴 AV-EMPTIED (${who}, ${f}): an empty list never appears — ${show(e.s)}`);
      } else {
        const e = await saveEdit(w, (s) => { s.structure[f] = []; });
        assert.deepStrictEqual([e.s.status, e.s.body.error, e.s.body.field], [400, 'structure_changed', f], `🔴 AV-EMPTIED (${who}, ${f}): a list is removed, never left empty — ${show(e.s)}`);
      }
      const u = await saveEdit(w, (s) => { s.structure[f] = [...(s.structure[f] || []), 'no_es_categoria']; });
      assert.ok(u.s.status === 400 && /invalid_source|structure_changed/.test(u.s.body.error), `🔴 AV-UNKNOWN (${who}, ${f}): an id that is no category — ${show(u.s)}`);
      const st = await saveEdit(w, (s) => { s.structure.staged_categories = [{ id: 'nuevas', name: 'Nuevas', after: null }]; s.structure[f] = [...(s.structure[f] || []), 'nuevas']; });
      assert.ok(st.s.status === 400 && /invalid_source|structure_changed/.test(st.s.body.error), `🔴 AV-UNKNOWN-STAGED (${who}, ${f}): a staged id is never a member — ${show(st.s)}`);
    }
    const r = await saveEdit(w, (s) => { s.structure.redeem_eligible_cats = [...(s.structure.redeem_eligible_cats || []), cat].filter((v, i, a) => a.indexOf(v) === i); if (JSON.stringify(s.structure.redeem_eligible_cats) === JSON.stringify(src0.structure.redeem_eligible_cats)) s.structure.redeem_eligible_cats = s.structure.redeem_eligible_cats.slice(1); });
    assert.ok(r.s.status !== 200, `🔴 AV-REDEEM (${who}): the reward-eligibility list is not opened by this door — ${show(r.s)}`);
    ok(`${who}: an emptied list, an unknown id and a staged id are refused in both lists; the reward-eligibility list stays closed`);
  }

  {   // the published weekend keys = the list × the category's dishes (the gate the order handlers read)
    const w = await formlessWorld();
    const e = await saveEdit(w, (s) => { s.structure.weekend_only_cats = ['platos']; });
    assert.strictEqual(e.s.status, 200, show(e.s));
    assert.strictEqual((await w.publish(e.s)).status, 200);
    const CF = require('./catalog-firestore'); const WP = require('./weekend-policy');
    const { built } = await require('./publish-request').readActiveBuiltFrom(w.fs, w.rid);
    const dishes = built.items.filter((i) => i.display.cat === 'platos').map((i) => i.key).sort();
    const pol = WP.toPublished(built.structure, () => require('./policy-primitive').untypedUnion(require('./policy-primitive').weekendRule(built)));
    assert.deepStrictEqual([pol.authored, [...pol.keys].sort()], [true, dishes], '🔴 AV-POLICY-KEYS: the published weekend keys are the category\'s dishes');
    void CF;
    ok('the weekend policy a publication derives holds exactly the weekend-only category\'s dishes; the statement stays { authored: true }');
  }

  for (const [who, make] of WORLDS) {
    const w = await make();
    const src00 = (await w.get()).body.source; const anchor = src00.structure.categories[0].id;
    // staged with its intent
    const s1 = await saveEdit(w, (s) => { s.structure.staged_categories = [{ id: 'temporada', name: 'Temporada', after: anchor, pickup_only: true, weekend_only: true }]; });
    if (!NAMED(src00)) {   // a restaurant whose live sections are not all named cannot add one yet (the existing rule, unchanged by this slice)
      assert.deepStrictEqual([s1.s.status, s1.s.body.error], [409, 'categories_unnamed'], `🔴 AV-STAGED-UNNAMED (${who}): ${show(s1.s)}`);
      ok(`${who}: its sections are not all named, so no section can be added yet — the existing refusal, with or without availability intent`);
      continue;
    }
    assert.strictEqual(s1.s.status, 200, `🔴 AV-STAGED (${who}): a staged category carries its availability intent — ${show(s1.s)}`);
    for (const [label, entry] of [['a false flag', { id: 'otra', name: 'Otra', after: anchor, pickup_only: false }], ['a non-boolean flag', { id: 'otra', name: 'Otra', after: anchor, weekend_only: 'si' }], ['an unknown key', { id: 'otra', name: 'Otra', after: anchor, redeem: true }]]) {
      const bad = await saveEdit(w, (s) => { s.structure.staged_categories = [...s.structure.staged_categories, entry]; });
      assert.deepStrictEqual([bad.s.status, bad.s.body.error], [400, 'invalid_source'], `🔴 AV-STAGED-SHAPE (${who}): ${label} on a staged entry is refused — ${show(bad.s)}`);
    }
    // promotion: the save that moves it into the categories with its first product
    const promote = (lists) => (s) => {
      const e = s.structure.staged_categories.find((x) => x.id === 'temporada');
      const rest = s.structure.staged_categories.filter((x) => x.id !== 'temporada');
      if (rest.length) s.structure.staged_categories = rest; else delete s.structure.staged_categories;
      const order = ST.promotedOrder(s.structure.categories.map((c) => c.id), [{ id: e.id, after: e.after }]);
      const byId = new Map([...s.structure.categories.map((c) => [c.id, c]), [e.id, { id: e.id, name: e.name }]]);
      s.structure.categories = order.map((id) => byId.get(id));
      Object.assign(s, withNew(s, 'temporada'));
      for (const f of LISTS) { if (lists.includes(f)) s.structure[f] = [...(s.structure[f] || []), 'temporada']; }
    };
    const none = await saveEdit(w, promote([]));
    assert.deepStrictEqual([none.s.status, none.s.body.error], [400, 'staged_promotion_mismatch'], `🔴 AV-PROMOTE-MISSING (${who}): promoting without writing the intent is refused — ${show(none.s)}`);
    const half = await saveEdit(w, promote(['pickup_only_cats']));
    assert.deepStrictEqual([half.s.status, half.s.body.error, half.s.body.field], [400, 'staged_promotion_mismatch', 'weekend_only_cats'], `🔴 AV-PROMOTE-HALF (${who}): one of the two missing is refused, naming it — ${show(half.s)}`);
    const full = await saveEdit(w, promote(LISTS));
    assert.strictEqual(full.s.status, 200, `🔴 AV-PROMOTE (${who}): the promoting save writes the intent into both lists — ${show(full.s)}`);
    const p = await w.publish(full.s);
    assert.strictEqual(p.status, 200, `🔴 AV-PROMOTE-PUBLISH (${who}): ${show(p)}`);
    const menu = (await w.served()).body;
    for (const f of LISTS) assert.ok(menu[f].includes('temporada'), `🔴 AV-PROMOTE-SERVED (${who}, ${f}): the new category is served with its availability`);
    ok(`${who}: a staged category carries its intent (true-only flags); promotion writes it into the lists exactly; published and served`);
  }

  for (const [who, make] of WORLDS) {
    // a staged category WITHOUT intent: promoting it INTO a list is refused (nobody asked for it)
    const w = await make();
    const src00 = (await w.get()).body.source; const anchor = src00.structure.categories[0].id;
    if (!NAMED(src00)) continue;   // (stated above)
    const s1 = await saveEdit(w, (s) => { s.structure.staged_categories = [{ id: 'temporada', name: 'Temporada', after: anchor }]; });
    assert.strictEqual(s1.s.status, 200, show(s1.s));
    const sneak = await saveEdit(w, (s) => {
      delete s.structure.staged_categories;
      const order = ST.promotedOrder(s.structure.categories.map((c) => c.id), [{ id: 'temporada', after: anchor }]);
      const byId = new Map([...s.structure.categories.map((c) => [c.id, c]), ['temporada', { id: 'temporada', name: 'Temporada' }]]);
      s.structure.categories = order.map((id) => byId.get(id));
      Object.assign(s, withNew(s, 'temporada'));
      s.structure.pickup_only_cats = [...(s.structure.pickup_only_cats || []), 'temporada'];
    });
    assert.deepStrictEqual([sneak.s.status, sneak.s.body.error, sneak.s.body.field], [400, 'staged_promotion_mismatch', 'pickup_only_cats'], `🔴 AV-PROMOTE-UNASKED (${who}): a flag nobody staged is not written at promotion — ${show(sneak.s)}`);
  }
  ok('a promoted category enters a list only when its staged entry asked for it (every restaurant whose sections are named)');

  for (const [who, make] of WORLDS) {
    // the review: one row per category whose membership changed, with the dishes it reaches — computed as the gates compute them
    const w = await make();
    const src0 = (await w.get()).body.source; const cat = freeCat(src0);
    const keys = src0.items.filter((i) => i.display.cat === cat).map((i) => i.key).sort();
    const on = await saveEdit(w, (s) => { s.structure.pickup_only_cats = [...(s.structure.pickup_only_cats || []), cat]; });
    assert.strictEqual(on.s.status, 200, show(on.s));
    const rows = on.s.body.diff && on.s.body.diff.sections && on.s.body.diff.sections.availability;
    assert.ok(Array.isArray(rows), `🔴 AV-REVIEW (${who}): the review carries sections.availability — ${String(JSON.stringify(on.s.body.diff && on.s.body.diff.sections)).slice(0, 200)}`);
    assert.deepStrictEqual(rows.map((r) => ({ ...r, item_keys: [...r.item_keys].sort() })), [{ cat, field: 'pickup_only', old: false, new: true, item_keys: keys }], `🔴 AV-REVIEW-ROW (${who}): one row, the category, its direction and exactly its dishes`);
    const itemRows = on.s.body.diff.changed.filter((c) => c.field === 'pickup_only').map((c) => c.key).sort();
    assert.deepStrictEqual(itemRows, keys, `🔴 AV-REVIEW-ITEMS (${who}): the per-dish rows are unchanged — the same dishes`);
    assert.strictEqual((await w.publish(on.s)).status, 200);
    const off = await saveEdit(w, (s) => { const l = s.structure.pickup_only_cats.filter((id) => id !== cat); if (l.length) s.structure.pickup_only_cats = l; else delete s.structure.pickup_only_cats; });
    assert.deepStrictEqual(off.s.body.diff.sections.availability.map((r) => ({ ...r, item_keys: [...r.item_keys].sort() })), [{ cat, field: 'pickup_only', old: true, new: false, item_keys: keys }], `🔴 AV-REVIEW-OFF (${who}): leaving the list is a row too`);
    // a dish MOVED into a flagged category is not a membership change: its own line, no category row
    const w2 = await make(); const g2 = (await w2.get()).body.source;
    const flagged = (g2.structure.pickup_only_cats || [])[0];
    if (flagged && NAMED(g2)) {
      const mover = g2.items.find((i) => i.display.cat !== flagged && !i.display.subcat && !(g2.structure.variant_items && JSON.stringify(g2.structure.variant_items).includes(`"${i.key}"`)));
      const mv = await saveEdit(w2, (s) => { s.items.find((i) => i.key === mover.key).display.cat = flagged; });
      if (mv.s.status === 200) assert.ok(!(mv.s.body.diff.sections && (mv.s.body.diff.sections.availability || []).length), `🔴 AV-REVIEW-MOVE (${who}): a moved dish is not a category row`);
    }
    ok(`${who}: the review states each category whose availability changed, its direction and exactly its dishes; the per-dish rows stay`);
  }
  {
    // the budget counts one section change per (category, list) membership change
    const SB = require('./structure-budget');
    const { buildSourceFromCode } = require('../tools/seed-source-store'); const { buildSourceCandidate } = require('./candidate-validate');
    const LM = buildSourceFromCode('la_musa'); const b = (src) => { const x = buildSourceCandidate('la_musa', src).built; return { items: x.items, extras: x.extras, structure: x.structure }; };
    const d = clone(LM); const [c1, c2] = LM.structure.categories.map((c) => c.id);
    d.structure.pickup_only_cats = [c1, c2]; d.structure.weekend_only_cats = [c1];
    assert.strictEqual(SB.sectionOpsOf(b(d), b(LM)), 3, '🔴 AV-BUDGET: three membership changes are three section changes');
    assert.strictEqual(SB.sectionOpsOf(b(LM), b(LM)), 0, 'premise: no change, no op');
    ok('the section budget counts one change per category entering or leaving a list');
  }
  {
    // AV-NAME-THEN-ADD (advisor 12-14): a restaurant whose form-era sections carry no name names them ONCE in the portal (the approved
    // S4-F «name all» flow — a live section's rename, data only) and from then on adds a section exactly like every other restaurant.
    // Rule 40: its frozen order form is untouched by the names — the served menu differs ONLY by `categories[].name`, a field the form
    // never reads (its tabs are literal markup; its menu validator reads a category's id alone) — both asserted from the form's source.
    const unnamedWorld = WORLDS.map(([who, make]) => [who, make]).find(([who]) => who === 'x_pizza');
    const w = await unnamedWorld[1]();
    const src0 = (await w.get()).body.source;
    assert.ok(!NAMED(src0), 'premise: this restaurant\'s live sections are not all named');
    const before = (await w.served()).body;
    const named = await saveEdit(w, (s) => { s.structure.categories = s.structure.categories.map((c, i) => (c.name ? c : { ...c, name: `Sección ${i + 1}` })); });
    assert.strictEqual(named.s.status, 200, `🔴 AV-NAME-ALL: naming every live section is one save — ${show(named.s)}`);
    const pn = await w.publish(named.s);
    assert.strictEqual(pn.status, 200, `🔴 AV-NAME-ALL-PUBLISH: ${show(pn)}`);
    const after = (await w.served()).body;
    const unname = (m) => ({ ...m, categories: m.categories.map((c) => { const { name, ...rest } = c; void name; return rest; }) });
    const volatile = (m) => { const o = { ...m }; for (const k of Object.keys(o)) if (JSON.stringify(before[k]) !== JSON.stringify(after[k]) && k !== 'categories') delete o[k]; return o; };
    const moved = Object.keys(after).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
    assert.deepStrictEqual(moved.filter((k) => !['categories', 'version', 'version_id', 'published_at', 'etag'].includes(k)), [], `🔴 AV-NAME-FORM-BYTES: naming sections moves nothing in the served menu but the categories (and the version stamp) — moved: ${moved.join(', ')}`);
    assert.deepStrictEqual(unname(after).categories, unname(before).categories, '🔴 AV-NAME-FORM-BYTES: the categories differ by their names alone');
    void volatile;
    const fs = require('fs'); const path = require('path');
    const form = path.join(__dirname, '..', '..', require('../../platform/sites.json').deployments.find((d) => d.app === 'orders' && d.context === w.rid).folder);
    const html = fs.readFileSync(path.join(form, 'index.html'), 'utf8'); const picker = fs.readFileSync(path.join(form, 'form-group-picker.js'), 'utf8');
    assert.ok(!/body\.categories|\.categories\b/.test(html.replace(/<script id="form-menu-bundle">[\s\S]*?<\/script>/, '')), '🔴 AV-NAME-FORM-READS: the form page never reads the served categories');
    assert.ok(!/\bc\.name\b|cats?\[[^\]]*\]\.name/.test(picker.split('\n').filter((l) => /categor|cats\b/.test(l)).join('\n')), '🔴 AV-NAME-FORM-READS: the form\'s menu validator reads a category\'s id, never its name');
    const anchor = (await w.get()).body.source.structure.categories[0].id;
    const st = await saveEdit(w, (s) => { s.structure.staged_categories = [{ id: 'temporada', name: 'Temporada', after: anchor, weekend_only: true }]; });
    assert.strictEqual(st.s.status, 200, `🔴 AV-NAME-THEN-ADD: once named, a section is added like everywhere else — ${show(st.s)}`);
    ok('a restaurant with nameless form-era sections names them once, then adds a section like any other; its frozen form reads no category name');
  }
  FINISHED = true;
  console.log(`\ncategory-availability: OK (${n})`);
})().catch((e) => { console.error(e && (e.stack || e)); process.exit(1); });
