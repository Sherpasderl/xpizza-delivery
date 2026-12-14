// B12b — extras on a NEW category (5f PLAN-5f-B12b-server-r3 §2.1/§2.5: «a new section is complete in ONE publication»): X3's «A toda una
// categoría» select, judged by 5f's REAL writer (the portal's byte copy exposure-transitions.js, loaded as the page loads it). A category
// DECLARED in this draft (promoted with its first product) is selectable like any live one; a STAGED one (no product yet) stays disabled.
// Run: node --test b12b-extras.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { runInThisContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { createDraft, draftSource, addCategory, moveItem } from './editor.js';
import { createGroupView, createGroupForm } from './extras-logic.js';

runInThisContext(readFileSync(new URL('./section-transitions.js', import.meta.url), 'utf8'));
runInThisContext(readFileSync(new URL('./extras-eligibility.js', import.meta.url), 'utf8'));
runInThisContext(readFileSync(new URL('./exposure-transitions.js', import.meta.url), 'utf8'));
const freq = createRequire(new URL('../xpizza-functions/package.json', import.meta.url));
const { buildSourceFromCode } = freq('./tools/seed-source-store');
const { canonicalize } = freq('./catalog/source-store');
const ON = { sections: true };

test('[B12B] X3 — a DECLARED new category takes extras like a live one; a STAGED one is disabled with the caller\'s reason', () => {
  const d = createDraft(JSON.parse(JSON.stringify(canonicalize(buildSourceFromCode('la_musa')))));
  addCategory(d, 'Postres', {}, ON); addCategory(d, 'Helados', {}, ON);
  const [pid, hid] = draftSource(d).structure.staged_categories.map((c) => c.id);
  moveItem(d, 'dimsum_01', { cat: hid }, ON);   // Helados promoted with its first product
  assert.ok(draftSource(d).structure.categories.some((c) => c.id === hid), 'premise: Helados is declared');
  const v = createGroupView(d, { ...createGroupForm(), mode: 'cat' }, { sections: true, newLabel: (n) => `NEW:${n}` });
  const row = (id) => v.categories.find((c) => c.cat === id);
  assert.deepEqual([row(hid).label, row(hid).disabled], ['Helados · 1 producto', false], '🔴 declared: selectable, its product count');
  assert.deepEqual([row(pid).label, row(pid).disabled], ['NEW:Postres', true], 'staged: disabled with the reason');
  const live = v.categories.find((c) => c.cat !== hid && c.cat !== pid && !c.disabled);
  assert.ok(live, 'premise: the real writer is loaded (a live category is selectable)');
});
