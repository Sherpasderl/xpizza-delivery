// B12b — the review rows of a category's availability (mockup MOCKUP-portal-category-authoring.html frame 6, OWNER-APPROVED 12-14).
// The diff is the REAL one: the portal's editor op, saved through 5f's save core in THIS tree (real-backend.mjs; 5f 83f7abc55, the B12b
// server 1/4 CHECKPOINT ⇒ [B12B PROVISIONAL] until 5f's FINAL) with the sections switch on. One «Estructura» row per
// diff.sections.availability entry: the category, «Categoría», «Cambio», the approved item-edit sentence (on / off), and the reach
// «en N productos» (item_keys) on its own quiet line; the item_keys dishes' own gate lines are not shown again.
// Run: node --test b12b-review.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInThisContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { makeBackend, installSwitches } from './real-backend.mjs';

process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'x'.repeat(32);
const freq = createRequire(new URL('../xpizza-functions/package.json', import.meta.url));
installSwitches(freq, () => ({ sections: true }));
for (const f of ['extras-eligibility.js', 'exposure-transitions.js', 'choice-transitions.js', 'section-transitions.js']) runInThisContext(readFileSync(new URL(`./${f}`, import.meta.url), 'utf8'));
const E = await import('./editor.js');
const { editCatalog } = await import('./api.js');
const { reviewModel, renderReview, reviewCtxFromSource } = await import('./review.js');
const { JSDOM } = freq('jsdom');
const SERVER = freq('./catalog/review-lines.js');
const clone = (v) => JSON.parse(JSON.stringify(v));
const ON = { sections: true };
const RID = 'la_musa';

function ctxOpts(adopted, loaded) {
  const cats = [...(adopted.structure.categories || []), ...(adopted.structure.staged_categories || []), ...(loaded.structure.categories || []), ...(loaded.structure.staged_categories || [])];
  return { productRemoval: false,
    categoryName: (id) => { const c = cats.find((x) => x && String(x.id) === String(id)); return c && c.name ? c.name : String(id); },
    removedRowFor: (k) => loaded.items.find((x) => x.key === k) || null };
}
async function saved(d, B) {
  globalThis.fetch = B.fetch;
  return editCatalog({ rid: RID, source: E.draftSource(d), baseSourceUpdateTime: B.read.sourceUpdateTime, token: async () => 't', loadedBase: B.read.deletionBase });
}
function drawnRows(m) {
  const w = new JSDOM('<!doctype html><div id="r"></div>').window;
  const prev = globalThis.document; globalThis.document = w.document;
  try {
    const r = w.document.getElementById('r');
    renderReview(r, m);
    return [...r.querySelectorAll('.prow.mk-srow')].map((row) => ({ name: row.querySelector('.pname').textContent, sub: row.querySelector('.psub').textContent,
      chip: row.querySelector('.bchip').textContent, value: row.querySelector('.now') ? row.querySelector('.now').textContent : null,
      reach: row.querySelector('.mk-reach') ? row.querySelector('.mk-reach').textContent : null }));
  } finally { globalThis.document = prev; }
}
// the category with the most dishes that is in neither list (so ON is a real membership change for every dish in it)
function busiest(src) {
  const listed = new Set([...(src.structure.pickup_only_cats || []), ...(src.structure.weekend_only_cats || [])].map(String));
  const n = (id) => src.items.filter((i) => i.display && String(i.display.cat) === id && i.display.variantOf == null).length;
  return src.structure.categories.map((c) => String(c.id)).filter((id) => !listed.has(id)).sort((a, b) => n(b) - n(a))[0];
}

for (const [field, onText, offText] of [['pickup_only', 'Queda solo para recoger', 'Vuelve a entregarse a domicilio'], ['weekend_only', 'Pasa a venderse solo los fines de semana', 'Pasa a venderse todos los días']]) {
  test(`[B12B PROVISIONAL] ${field} ON on a live category: ONE «Estructura» row «${onText}» + «en N productos»; the dishes' own lines are not repeated`, async () => {
    const B = await makeBackend(freq, RID);
    const d = E.createDraft(clone(B.read.source));
    const cat = busiest(E.draftSource(d));
    assert.equal(E.setCategoryAvailability(d, cat, { [field]: true }, ON).ok, true);
    const res = await saved(d, B);
    const av = (res.diff.sections && res.diff.sections.availability) || [];
    assert.deepEqual(av.map((x) => [x.cat, x.field, x.old, x.new]), [[cat, field, false, true]], 'premise: the server sent its availability row');
    const keys = av[0].item_keys;
    assert.ok(keys.length >= 2, 'premise: the category holds several dishes');
    const m = reviewModel(res.diff, reviewCtxFromSource(res.source, ctxOpts(res.source, B.read.source)));
    const rows = drawnRows(m).filter((r) => r.value === onText);
    assert.deepEqual(rows, [{ name: ctxOpts(res.source, B.read.source).categoryName(cat), sub: 'Categoría', chip: 'Cambio', value: onText, reach: `en ${keys.length} productos` }], '🔴 the category row, as drawn in frame 6');
    const gateLines = (res.diff.changed || []).filter((c) => c.surface === 'item' && c.field === field && keys.includes(c.key));
    assert.ok(gateLines.length > 0, 'premise: the server ALSO sent each dish\'s own gate line');
    const shown = JSON.stringify(m.products || []) + JSON.stringify(m.rows || []);
    assert.equal(shown.includes(onText), false, `🔴 «${onText}» is never shown again on a dish the row already counts`);
    assert.equal(SERVER.hasPending ? SERVER.hasPending(res.diff, reviewCtxFromSource(res.source, ctxOpts(res.source, B.read.source))) : true, true, 'the server copy counts it as pending');
  });

  test(`[B12B PROVISIONAL] ${field} OFF on a live category that has it (x_pizza's real list): «${offText}» + «en N productos»`, async () => {
    const B = await makeBackend(freq, 'x_pizza');
    const src = clone(B.read.source);
    const list = field === 'pickup_only' ? 'pickup_only_cats' : 'weekend_only_cats';
    const cat = String((src.structure[list] || [])[0]);
    assert.ok(src.structure.categories.some((c) => String(c.id) === cat), `premise: x_pizza's ${list} names a live category`);
    const d = E.createDraft(src);
    assert.equal(E.setCategoryAvailability(d, cat, { [field]: false }, ON).ok, true);
    globalThis.fetch = B.fetch;
    const res = await editCatalog({ rid: 'x_pizza', source: E.draftSource(d), baseSourceUpdateTime: B.read.sourceUpdateTime, token: async () => 't', loadedBase: B.read.deletionBase });
    const av = (res.diff.sections && res.diff.sections.availability) || [];
    assert.deepEqual(av.map((x) => [x.cat, x.field, x.old, x.new]), [[cat, field, true, false]], 'premise: the server sent the OFF row');
    const m = reviewModel(res.diff, reviewCtxFromSource(res.source, ctxOpts(res.source, B.read.source)));
    const rows = drawnRows(m).filter((r) => r.value === offText);
    assert.deepEqual(rows, [{ name: ctxOpts(res.source, B.read.source).categoryName(cat), sub: 'Categoría', chip: 'Cambio', value: offText, reach: `en ${av[0].item_keys.length} ${av[0].item_keys.length === 1 ? 'producto' : 'productos'}` }], '🔴 the OFF row');
  });
}

test('[B12B PROVISIONAL] a STAGED (still empty) category\'s intent flips: one row with the sentence and no reach (it has no products yet)', async () => {
  const B = await makeBackend(freq, RID);
  const d = E.createDraft(clone(B.read.source));
  assert.equal(E.addCategory(d, 'Postres', {}, ON).ok, true);
  const id = E.draftSource(d).structure.staged_categories[0].id;
  assert.equal(E.setCategoryAvailability(d, id, { pickup_only: true }, ON).ok, true);
  const res = await saved(d, B);
  const st = (res.diff.sections && res.diff.sections.staged) || [];
  assert.ok(st.some((x) => x.change === 'add' && x.pickup_only === true), 'premise: the server states the staged intent on its add line');
  const m = reviewModel(res.diff, reviewCtxFromSource(res.source, ctxOpts(res.source, B.read.source)));
  const rows = drawnRows(m).filter((r) => r.name === 'Postres');
  assert.ok(rows.some((r) => r.value === 'Queda solo para recoger' && r.reach === null), '🔴 the intent is shown, with no «en N productos»');
});
