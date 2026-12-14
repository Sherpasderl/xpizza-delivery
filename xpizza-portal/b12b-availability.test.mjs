// B12b — a category's availability («Solo para recoger» / «Solo fines de semana»), the editor half.
// Mockup MOCKUP-portal-category-authoring.html (OWNER-APPROVED 12-14), frames 4b/5/6; contract = 5f's PLAN-5f-B12b-server-r3 §2.1.
// A LIVE category: its id enters / leaves structure.pickup_only_cats / weekend_only_cats (a list is ABSENT or NON-EMPTY, never []).
// A STAGED category: `pickup_only: true` / `weekend_only: true` on its staged entry (each key present only when true); never in the lists.
// The promoting save carries the flag into the list; un-promotion carries it back. weekend_policy is never touched.
// Real seeds (both brands), the real server validateSource and the real review rows (5f's availabilityRows at 83f7abc55).
// The promotion check (staged_promotion_mismatch) is not built server-side yet: those cells are [B12B PROVISIONAL] against §2.1.
// Run: node --test b12b-availability.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { runInThisContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { createDraft, draftSource, addCategory, renameCategory, dropStagedCategory, addProduct, removeAddition, setAddition,
  setCategoryAvailability, categoryAvailability } from './editor.js';

const freq = createRequire(new URL('../xpizza-functions/package.json', import.meta.url));
runInThisContext(readFileSync(new URL('./section-transitions.js', import.meta.url), 'utf8'));
const { buildSourceFromCode } = freq('./tools/seed-source-store');
const { canonicalize, validateSource } = freq('./catalog/source-store');
const { availabilityRows } = freq('./catalog/review-diff');
const clone = (v) => JSON.parse(JSON.stringify(v));
const seed = (rid) => canonicalize(buildSourceFromCode(rid));
const ON = { sections: true };
const S = (d) => draftSource(d).structure;
const stagedOf = (d) => S(d).staged_categories || [];
const firstCat = (src) => String(src.structure.categories[0].id);
const BRANDS = ['la_musa', 'x_pizza'];

for (const rid of BRANDS) {
  test(`[B12B] ${rid} · a LIVE category: ON adds its id (the list APPEARS when absent), OFF removes it (the last removal DELETES the key, never [])`, () => {
    const src = clone(seed(rid));
    const d = createDraft(src);
    const cat = src.structure.categories.map((c) => String(c.id)).find((id) => !(src.structure.pickup_only_cats || []).includes(id));
    const had = src.structure.pickup_only_cats;
    const r = setCategoryAvailability(d, cat, { pickup_only: true }, ON);
    assert.equal(r.ok, true);
    assert.deepEqual(S(d).pickup_only_cats, [...(had || []), cat], '🔴 appended once, the stored order kept');
    assert.deepEqual(S(d).weekend_policy, src.structure.weekend_policy, 'weekend_policy is never touched');
    assert.equal(stagedOf(d).length, 0, 'nothing staged');
    validateSource(clone(draftSource(d)), rid);   // the real server validator accepts the draft
    const rows = availabilityRows(seed(rid), draftSource(d));
    assert.deepEqual(rows.map((x) => [x.cat, x.field, x.old, x.new]), [[cat, 'pickup_only', false, true]], 'the real review sees exactly this change');
    assert.equal(setCategoryAvailability(d, cat, { pickup_only: false }, ON).ok, true);
    if (had === undefined) assert.equal('pickup_only_cats' in S(d), false, '🔴 the last removal deletes the key (one representation)');
    else assert.deepEqual(S(d).pickup_only_cats, had);
    assert.deepEqual(availabilityRows(seed(rid), draftSource(d)), [], 'back to live: no row');
  });
}

test('[B12B] categoryAvailability reads both states from the draft: a live id in a list, a staged flag', () => {
  const d = createDraft(clone(seed('la_musa')));
  const cat = firstCat(draftSource(d));
  setCategoryAvailability(d, cat, { weekend_only: true }, ON);
  assert.deepEqual(categoryAvailability(d, cat), { pickup_only: false, weekend_only: true });
  addCategory(d, 'Postres', {}, ON);
  const id = stagedOf(d)[0].id;
  setCategoryAvailability(d, id, { pickup_only: true }, ON);
  assert.deepEqual(categoryAvailability(d, id), { pickup_only: true, weekend_only: false });
});

test('[B12B] a STAGED category: the flag lives on its staged entry, only when true; never in the lists; the server validator accepts it', () => {
  const d = createDraft(clone(seed('la_musa')));
  addCategory(d, 'Postres', {}, ON);
  const id = stagedOf(d)[0].id;
  const lists = JSON.stringify([S(d).pickup_only_cats, S(d).weekend_only_cats]);
  assert.equal(setCategoryAvailability(d, id, { pickup_only: true, weekend_only: true }, ON).ok, true);
  assert.equal(JSON.stringify([S(d).pickup_only_cats, S(d).weekend_only_cats]), lists, '🔴 a staged id never enters the lists');
  assert.deepEqual(stagedOf(d)[0], { id, name: 'Postres', after: stagedOf(d)[0].after, pickup_only: true, weekend_only: true });
  validateSource(clone(draftSource(d)), 'la_musa');
  setCategoryAvailability(d, id, { pickup_only: false }, ON);
  assert.equal('pickup_only' in stagedOf(d)[0], false, '🔴 OFF deletes the key (present only when true)');
  assert.equal(stagedOf(d)[0].weekend_only, true, 'the other flag is kept');
  validateSource(clone(draftSource(d)), 'la_musa');
  assert.equal(renameCategory(d, id, 'Dulces', ON).ok, true);
  assert.equal(stagedOf(d)[0].weekend_only, true, 'a rename keeps the flag');
  assert.equal(dropStagedCategory(d, id, ON).ok, true);
  assert.equal('staged_categories' in S(d), false, 'dropped with its entry');
});

test('[B12B PROVISIONAL] promotion: the first product in a flagged staged category writes its id into each flagged list; un-promotion carries it back', () => {
  const d = createDraft(clone(seed('la_musa')));
  addCategory(d, 'Postres', {}, ON);
  const id = stagedOf(d)[0].id;
  setCategoryAvailability(d, id, { weekend_only: true }, ON);
  const pickupBefore = S(d).pickup_only_cats;
  addProduct(d, { ref: 'tmp:aaaaaaaa', cat: id }, ON);
  assert.ok(S(d).categories.some((c) => String(c.id) === id), 'premise: promoted');
  assert.ok((S(d).weekend_only_cats || []).includes(id), '🔴 the flag became list membership');
  assert.deepEqual(S(d).pickup_only_cats, pickupBefore, 'an unflagged list is untouched (no [] appears)');
  assert.deepEqual(categoryAvailability(d, id), { pickup_only: false, weekend_only: true });
  removeAddition(d, 'tmp:aaaaaaaa', new Set(), ON);
  assert.equal(stagedOf(d)[0].weekend_only, true, '🔴 un-promoted: the flag is back on the staged entry');
  assert.ok(!(S(d).weekend_only_cats || []).includes(id), 'and the id left the list');
  if (seed('la_musa').structure.weekend_only_cats === undefined) assert.equal('weekend_only_cats' in S(d), false, 'the list it created is gone again');
  addProduct(d, { ref: 'tmp:bbbbbbbb', cat: id }, ON);
  setAddition(d, 'tmp:bbbbbbbb', 'cat', firstCat(seed('la_musa')), ON);
  assert.equal(stagedOf(d)[0].weekend_only, true, 'moved out: staged again, flag kept');
});

test('[B12B] refusals: sections OFF ⇒ sections_off and nothing changes; an unknown category ⇒ category_unknown', () => {
  const d = createDraft(clone(seed('la_musa')));
  const before = JSON.stringify(draftSource(d));
  assert.deepEqual(setCategoryAvailability(d, firstCat(draftSource(d)), { pickup_only: true }, {}), { ok: false, code: 'sections_off' });
  assert.equal(setCategoryAvailability(d, 'no_such', { pickup_only: true }, ON).code, 'category_unknown');
  assert.equal(JSON.stringify(draftSource(d)), before);
});
