'use strict';
// B12b server (PLAN-5f-B12b-server r3 §2.5; advisor 12-14, rule 6d) — EXTRAS IN ONE PUBLICATION: on a brand-new section, and the very first
// extras group of a catalog that has none. Drafts are produced by the REAL Extras-page writer (catalog/exposure-transitions.js — the bytes
// the portal runs) and judged by the REAL cores (getEditableCatalog → editCatalog → publishEdited → the served menu).
//   NX-FIRST-GROUP    a catalog with NO extras fields: group.create (attached to a category) ⇒ saved, published, served with the option priced
//   NX-FIELD-SET      the writer introduces no authored structure field outside the narrow set the save lets APPEAR
//   NX-DISAPPEAR      the unpublished first group removed again ⇒ back to the absent shape, saved
//   NX-ACTIVE-HAS     once the ACTIVE version has those fields, one of them appearing / disappearing is refused as before
//   NX-NEW-SECTION    a section promoted in this save takes an existing group in the SAME save ⇒ one publication
//   NX-UNDECLARED     an undeclared group in a new section's list is still refused
// The sections switch is stated here until this slice's last commit turns it on in platform-structure.js.
// Run: node catalog/new-section-extras.test.js
const assert = require('node:assert');
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'k'.repeat(32);
{ const p = require.resolve('./platform-structure'); const real = require(p); require.cache[p] = { id: p, filename: p, loaded: true, exports: { ...real, structureCapabilities: () => ({ ...real.structureCapabilities(), sections: true }) } }; }
const XT = require('./exposure-transitions');
const ST = require('./section-transitions');
const AP = require('./add-product');
const { formlessWorld, founderWorld, clone } = require('../test/_formless-world');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('new-section-extras: FAILED — exited without completing'); process.exitCode = 1; } });
const show = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 320)}`;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
let REF = 0;
const ref = () => `tmp:b12bb12b-${String(REF += 1).padStart(4, '0')}`;
const via = (src, ...ops) => { let s = clone(src); for (const op of ops) s = XT.apply(s, op).source; return s; };
async function saveEdit(w, mutate) { const g = await w.get(); assert.strictEqual(g.status, 200, show(g)); const next = mutate(clone(g.body.source)); return { g, s: await w.save(next, g.body.sourceUpdateTime), next }; }
const FIRST_GROUP = (cat) => ({ op: 'group.create', group: 'Salsas', extras: [{ ref: ref(), name: 'Chimichurri', price: 25 }, { ref: ref(), name: 'Picante', price: 15 }], attach: { mode: 'cat', cat } });

(async () => {
  {
    const w = await formlessWorld();
    const src0 = (await w.get()).body.source;
    assert.ok(!has(src0.structure, 'extra_categories') && !has(src0.structure, 'exposure') && src0.extras.length === 0, 'premise: a catalog with no extras fields at all');
    const drafted = via(src0, FIRST_GROUP('platos'));
    const introduced = Object.keys(drafted.structure).filter((k) => !has(src0.structure, k)).sort();
    assert.ok(introduced.length > 0, 'premise: the writer introduced structure fields');
    assert.ok(Array.isArray(AP.FIRST_EXTRAS_FIELDS), '🔴 NX-FIELD-SET: the save names the fields a first extras group may introduce');
    assert.deepStrictEqual(introduced.filter((k) => !AP.FIRST_EXTRAS_FIELDS.includes(k)), [], `🔴 NX-FIELD-SET: the real writer introduces only fields the save lets appear (${introduced.join(', ')})`);
    ok(`the real writer's first group introduces ${introduced.join(' + ')} — inside the narrow set the save lets appear`);

    const e = await saveEdit(w, (s) => via(s, FIRST_GROUP('platos')));
    assert.strictEqual(e.s.status, 200, `🔴 NX-FIRST-GROUP: the first extras group of a catalog is saved — ${show(e.s)}`);
    // and back: the unpublished group removed ⇒ the absent shape
    const back = await saveEdit(w, (s) => { const out = clone(s); out.extras = []; for (const k of introduced) delete out.structure[k]; for (const k of Object.keys(out.structure)) if (!has(src0.structure, k)) delete out.structure[k]; return out; });
    assert.strictEqual(back.s.status, 200, `🔴 NX-DISAPPEAR: the unpublished first group removed ⇒ back to the absent shape — ${show(back.s)}`);
    const again = await saveEdit(w, (s) => via(s, FIRST_GROUP('platos')));
    assert.strictEqual(again.s.status, 200, show(again.s));
    const p = await w.publish(again.s);
    assert.strictEqual(p.status, 200, `🔴 NX-FIRST-GROUP-PUBLISH: ${show(p)}`);
    const menu = (await w.served()).body;
    const names = JSON.stringify(menu);
    assert.ok(names.includes('Chimichurri') && names.includes('Picante'), '🔴 NX-FIRST-GROUP-SERVED: the served menu carries the new options');
    ok('a catalog with no extras: its first group (the real writer, attached to a category) is saved, removable while unpublished, published and served — ONE publication');

    // now the ACTIVE version has the fields: one of them disappearing is refused as before
    const drop = await saveEdit(w, (s) => { const out = clone(s); delete out.structure.exposure; return out; });
    assert.strictEqual(drop.s.status, 400, `🔴 NX-ACTIVE-HAS-CORE: a live extras field cannot be dropped — ${show(drop.s)}`);
    // the door itself: a field may appear / disappear ONLY when the caller says the active version lacks it, and only a listed field
    const base = { categories: [], item_order: [] }; const withX = { ...base, exposure: {} };
    const code = (fn) => { try { fn(); return 'ok'; } catch (e2) { return e2.code; } };
    for (const [a, b] of [[withX, base], [base, withX]]) {
      assert.strictEqual(code(() => AP.assertSameAuthoredFields(a, b, { activeLacks: ['exposure'] })), 'ok', 'premise: the active version lacks it ⇒ may appear / disappear');
      assert.strictEqual(code(() => AP.assertSameAuthoredFields(a, b, { activeLacks: [] })), 'structure_changed', '🔴 NX-ACTIVE-HAS: the active version has the field ⇒ refused as before');
      assert.strictEqual(code(() => AP.assertSameAuthoredFields(a, b, {})), 'structure_changed', '🔴 NX-ACTIVE-HAS-DEFAULT: with nothing said, refused');
    }
    const withPolicy = { ...base, weekend_policy: { authored: true } };
    assert.strictEqual(code(() => AP.assertSameAuthoredFields(withPolicy, base, { activeLacks: ['weekend_policy', 'redeem_eligible_cats'] })), 'structure_changed', '🔴 NX-FIELD-SET-CLOSED: a field outside the narrow set never rides this door, whatever the caller says');
    ok('once the active version has extras, an extras field appearing or disappearing is refused as before');
  }

  for (const [who, make, group] of [['la_musa', () => founderWorld('la_musa'), null], ['a form-less brand catalog', async () => { const w = await formlessWorld(); const e = await saveEdit(w, (s) => via(s, FIRST_GROUP('platos'))); assert.strictEqual(e.s.status, 200, show(e.s)); assert.strictEqual((await w.publish(e.s)).status, 200); return w; }, 'Salsas']]) {
    const w = await make();
    const src0 = (await w.get()).body.source; const anchor = src0.structure.categories[0].id;
    const G = group || src0.structure.extra_categories[0];
    const s1 = await saveEdit(w, (s) => { s.structure.staged_categories = [{ id: 'temporada', name: 'Temporada', after: anchor }]; return s; });
    assert.strictEqual(s1.s.status, 200, `premise (${who}): staged — ${show(s1.s)}`);
    const promoteWith = (groupName) => (s) => {
      delete s.structure.staged_categories;
      const order = ST.promotedOrder(s.structure.categories.map((c) => c.id), [{ id: 'temporada', after: anchor }]);
      const byId = new Map([...s.structure.categories.map((c) => [c.id, c]), ['temporada', { id: 'temporada', name: 'Temporada' }]]);
      s.structure.categories = order.map((id) => byId.get(id));
      const r = ref(); s.items.push({ ref: r, price: 300, display: { cat: 'temporada', name: 'Plato De Temporada', price: 300, desc: 'nuevo' } }); s.structure.item_order.push(r);
      s.structure.exposure = s.structure.exposure || {}; s.structure.exposure.category_allow = { ...(s.structure.exposure.category_allow || {}), temporada: [groupName] };
      return s;
    };
    const ghost = await saveEdit(w, promoteWith('Grupo Fantasma'));
    assert.ok(ghost.s.status === 400, `🔴 NX-UNDECLARED (${who}): an undeclared group on a new section is refused — ${show(ghost.s)}`);
    const full = await saveEdit(w, promoteWith(G));
    assert.strictEqual(full.s.status, 200, `🔴 NX-NEW-SECTION (${who}): a section promoted in this save takes «${G}» in the same save — ${show(full.s)}`);
    const p = await w.publish(full.s);
    assert.strictEqual(p.status, 200, `🔴 NX-NEW-SECTION-PUBLISH (${who}): ${show(p)}`);
    const stored = await w.stored();
    assert.deepStrictEqual(stored.structure.exposure.category_allow.temporada, [G], `🔴 NX-NEW-SECTION-STORED (${who})`);
    const { built } = await require('./publish-request').readActiveBuiltFrom(w.fs, w.rid);
    assert.deepStrictEqual((built.structure.extras_by_category || {}).temporada, [G], `🔴 NX-NEW-SECTION-SERVED (${who}): the published version offers the group on the new section`);
    ok(`${who}: a new section and its extras go live in ONE publication; an undeclared group is still refused`);
  }

  FINISHED = true;
  console.log(`\nnew-section-extras: OK (${n})`);
})().catch((e) => { console.error(e && (e.stack || e)); process.exit(1); });
