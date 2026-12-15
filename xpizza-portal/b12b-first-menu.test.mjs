// B12b — A FIRST MENU, END TO END: the portal's REAL editor writers (editor.js) against 5f's REAL cores (getEditableCatalog → editCatalog →
// publishEdited → the served menu) on a catalog exactly as createBrandCatalog leaves it (xpizza-functions/test/_formless-world emptyWorld:
// the bootstrap source, no publication). PLAN-portal-B12b-category-authoring-r0 §4; contract = PLAN-5f-B12b-server-r3 §2.
// Empty read → the first category (staged, «Solo fines de semana») → blocked publication → the first product (promotes it; the flag becomes
// list membership, or the server answers staged_promotion_mismatch) → the first publication → an ordinary catalog. The restaurant's pair
// (key_mode / extras_model) and the bootstrap marker are asserted on the stored document at every step.
// The read's three first-menu fields are also the ones the page cells fake (b12b-empty-ui FIRST()): this file is their parity.
// Run: node --test --test-force-exit b12b-first-menu.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { runInThisContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { createDraft, draftSource, addCategory, addProduct, setAddition, setCategoryAvailability, categoryAvailability, firstMenuBlock,
  PUBLISH_BLOCKED_COPY } from './editor.js';

process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'k'.repeat(32);   // a test secret, as the server's own suites state it
const freq = createRequire(new URL('../xpizza-functions/package.json', import.meta.url));
runInThisContext(readFileSync(new URL('./section-transitions.js', import.meta.url), 'utf8'));
const { emptyWorld } = freq('./test/_formless-world');
const { structureCapabilities } = freq('./catalog/platform-structure');

const clone = (v) => JSON.parse(JSON.stringify(v));
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const show = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`;
const ON = { sections: true };
const REF = 'tmp:b12bf1f1-0001';

test('[B12B] a first menu, end to end on the real server: empty → first category → blocked → first product → first publication → ordinary', async () => {
  assert.equal(structureCapabilities().sections, true, 'premise: the sections switch is ON on the server (5f B12b 4/4), not stated by this test');
  const w = await emptyWorld();
  const boot = await w.stored();
  const pair = [boot.key_mode, boot.extras_model];
  const carried = async (step) => {
    const s = await w.stored();
    assert.deepEqual([s.key_mode, s.extras_model], pair, `🔴 the pair is carried — ${step}`);
    assert.equal(s.state, boot.state, `🔴 the bootstrap marker is carried — ${step}`);
  };
  const read = async () => { const g = await w.get(); assert.equal(g.status, 200, `the read: ${show(g)}`); return g.body; };

  // 1. the empty read: the three fields the page reads (frames 1–2), from the real core
  const r0 = await read();
  assert.deepEqual([r0.first_publication, r0.can_publish, r0.publish_blocked], [true, false, 'no_products'], '🔴 the never-published read');
  assert.deepEqual([r0.source.items, r0.source.structure.categories], [[], []], 'premise: no product, no category');
  assert.ok(has(r0.source, 'state'), 'the marker arrives in the read');
  assert.deepEqual(firstMenuBlock(r0, r0.source), { blocked: true, title: PUBLISH_BLOCKED_COPY.no_products }, '🔴 the page blocks «Revisar y publicar» with the server\'s reason');

  // 2. the first category, staged, with «Solo fines de semana» on its entry — saved as the whole source
  const d1 = createDraft(clone(r0.source));
  assert.equal(addCategory(d1, 'Bebidas', {}, ON).ok, true, 'the editor stages the first category');
  const id = String(draftSource(d1).structure.staged_categories[0].id);
  assert.equal(setCategoryAvailability(d1, id, { weekend_only: true }, ON).ok, true);
  const s1 = await w.save(clone(draftSource(d1)), r0.sourceUpdateTime);
  assert.equal(s1.status, 200, `🔴 the staged category saves: ${show(s1)}`);
  await carried('staged save');
  const st1 = (await w.stored()).structure;
  assert.deepEqual([st1.categories, st1.staged_categories.map((c) => [String(c.id), c.weekend_only]), has(st1, 'weekend_only_cats')], [[], [[id, true]], false],
    'stored: staged only, the flag on its entry, no list yet');

  // 3. a publication with no product: blocked by the server, nothing published
  const p0 = await w.publish(s1);
  assert.deepEqual([p0.status, p0.body && p0.body.error, p0.body && p0.body.reason], [409, 'publish_blocked', 'no_products'], `🔴 blocked: ${show(p0)}`);
  const r1 = await read();
  assert.deepEqual([r1.first_publication, r1.can_publish, r1.publish_blocked], [true, false, 'no_products'], 'still a first menu after the staged save');
  assert.equal(firstMenuBlock(r1, r1.source).blocked, true);

  // 4. the first product promotes the category; the editor writes the flag into the list; the server checks the promotion
  const d2 = createDraft(clone(r1.source));
  assert.deepEqual(categoryAvailability(d2, id), { pickup_only: false, weekend_only: true }, 'the reloaded draft reads the staged flag');
  addProduct(d2, { ref: REF, cat: id }, ON);
  setAddition(d2, REF, 'name', 'Limonada', ON);
  setAddition(d2, REF, 'desc', 'Con hierbabuena', ON);
  setAddition(d2, REF, 'price', '45', ON);
  const src2 = draftSource(d2);
  assert.deepEqual([src2.structure.categories.map((c) => String(c.id)), has(src2.structure, 'staged_categories'), src2.structure.weekend_only_cats],
    [[id], false, [id]], '🔴 promoted in the draft: declared, the staged entry gone, the flag now list membership');
  assert.equal(firstMenuBlock(r1, src2).blocked, false, 'a product in the draft lifts the page\'s block');
  // the server's own check of that promotion (§2.1): the same save WITHOUT the list is refused, nothing written
  const lost = clone(src2); delete lost.structure.weekend_only_cats;
  const bad = await w.save(lost, r1.sourceUpdateTime);
  assert.deepEqual([bad.status === 200, bad.body && bad.body.error], [false, 'staged_promotion_mismatch'], `🔴 a promotion that drops the flag is refused: ${show(bad)}`);
  assert.deepEqual((await w.stored()).structure.categories, [], 'the refused save wrote nothing');
  const s2 = await w.save(clone(src2), r1.sourceUpdateTime);
  assert.equal(s2.status, 200, `🔴 the promoting save: ${show(s2)}`);
  await carried('promoting save');

  // 5. the first publication
  const p1 = await w.publish(s2);
  assert.equal(p1.status, 200, `🔴 the first publication: ${show(p1)}`);
  assert.deepEqual([p1.body.from, p1.body.first_publication, typeof p1.body.active], [null, true, 'boolean'], '🔴 the receipt\'s fields: from null, first_publication, active a boolean');
  await carried('first publication');
  const menu = await w.served();
  assert.ok(JSON.stringify(menu).includes('Limonada'), '🔴 the served menu is the draft');

  // 6. afterwards: an ordinary catalog — the read drops the three fields, the page never blocks, the category keeps its setting
  const r2 = await read();
  assert.deepEqual([has(r2, 'first_publication'), has(r2, 'can_publish'), has(r2, 'publish_blocked')], [false, false, false], '🔴 an ordinary read after the first publication');
  assert.deepEqual(firstMenuBlock(r2, r2.source), { blocked: false, title: '' });
  assert.deepEqual(categoryAvailability(createDraft(clone(r2.source)), id), { pickup_only: false, weekend_only: true }, 'the published category is «Solo fines de semana»');
});
