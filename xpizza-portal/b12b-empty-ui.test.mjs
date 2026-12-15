// B12b — the empty menu ON THE PAGE (mockup frames 1–2, OWNER-APPROVED 12-14): the REAL app.js in jsdom over index.html
// (drawer-harness.mjs), the editable read in 5f's never-published shape (PLAN-5f-B12b-server-r3 §2.2) — [B12B PROVISIONAL] until 5f's
// FINAL, then the read comes from the real core. Also the source's top-level `state` marker: sent back exactly as read (§2.2 «Portal»).
// Run: node --test --test-force-exit b12b-empty-ui.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editable, settle, page, SRC } from './drawer-harness.mjs';

const clone = (v) => JSON.parse(JSON.stringify(v));
// a createBrandCatalog source (brand-catalog.js:35): the restaurant's pair, no items, no categories, the bootstrap marker
function bootstrapSource() {
  const s = clone(SRC);
  s.items = []; s.extras = [];
  s.structure = { categories: [], item_order: [], weekend_policy: { authored: true } };
  s.state = 'bootstrap';
  return s;
}
const FIRST = () => editable({ sections: true, source: bootstrapSource(), activeVersionId: null, first_publication: true, can_publish: false, publish_blocked: 'no_products' });
const rail = (p) => p.d.getElementById('rail');
const detail = (p) => p.d.getElementById('detail');
const box = (p) => rail(p).querySelector('.mk-newcat');
const rev = (p) => p.d.getElementById('review');

test('[B12B PROVISIONAL] frame 1 — a first menu: «Tu menú está vacío»; its button opens the rail\'s new-category box', async () => {
  const p = await page({ read: FIRST });
  await p.signIn();
  const e = detail(p).querySelector('.mk-first');
  assert.ok(e, '🔴 the first-menu empty state on the page');
  assert.equal(e.querySelector('b').textContent, 'Tu menú está vacío');
  assert.equal(box(p), null, 'premise: the box is closed');
  e.querySelector('button').click(); await settle(5);
  assert.ok(box(p), '🔴 the SAME inline box the rail opens');
  assert.equal(p.d.activeElement, box(p).querySelector('input'), 'focus in the name field');
});

test('[B12B PROVISIONAL] frame 2 — the first category, still empty: S4-C on screen; «Revisar y publicar» disabled with the server\'s reason', async () => {
  const p = await page({ read: FIRST });
  await p.signIn();
  assert.equal(rev(p).disabled, true, '🔴 an empty first menu: blocked');
  detail(p).querySelector('.mk-first button').click(); await settle(5);
  p.type(box(p).querySelector('input'), 'Bebidas'); await settle(2);
  [...box(p).querySelectorAll('.mk-btns button')].find((b) => b.textContent === 'Crear').click(); await settle(10);
  assert.equal(detail(p).querySelector('.mk-first'), null, 'the first-menu state is gone');
  assert.ok(detail(p).querySelector('.mk-empty'), 'the new category\'s own empty page (S4-C)');
  assert.equal(rev(p).disabled, true, '🔴 still no product: blocked');
  assert.equal(rev(p).title, 'Agregá al menos un producto para publicar', '🔴 frame 2\'s reason, from publish_blocked');
});

// SBS 12-15: the SAME state after a reload (the staged category came back saved, nothing is selected yet): the page opens on it — never the
// «Este local todavía no tiene menú» line, which belongs to a restaurant with no catalog
test('[B12B] frame 2 after a reload — a saved staged category and no other: the page opens ON it (S4-C), not on the «no tiene menú» line', async () => {
  const src = bootstrapSource(); src.structure.staged_categories = [{ id: 'bebidas', name: 'Bebidas', after: null }];
  const p = await page({ read: () => editable({ sections: true, source: src, activeVersionId: null, first_publication: true, can_publish: false, publish_blocked: 'no_products' }) });
  await p.signIn();
  assert.equal(detail(p).querySelector('.mk-first'), null, 'not the first-menu state: a category exists');
  assert.equal((detail(p).querySelector('.dhead .dtitle') || {}).textContent, 'Bebidas', '🔴 the staged category is on screen');
  assert.doesNotMatch(detail(p).textContent, /todavía no tiene menú/, '🔴 never the no-catalog line');
  assert.equal(rev(p).disabled, true, 'still blocked: no product');
});

test('[B12B] a published menu (no first_publication): no first-menu state and no block — today\'s page', async () => {
  const p = await page({ read: () => editable({ sections: true }) });
  await p.signIn();
  assert.equal(detail(p).querySelector('.mk-first'), null);
  assert.notEqual(rev(p).title, 'Agregá al menos un producto para publicar');
});

test('[B12B] the bootstrap marker round-trips: the REAL save body carries source.state exactly as the read gave it (string and null)', async () => {
  const { createDraft, draftSource, addCategory } = await import('./editor.js');
  const { editCatalog } = await import('./api.js');
  for (const marker of ['bootstrap', null]) {
    const src = bootstrapSource(); src.state = marker;
    const d = createDraft(clone(src));
    addCategory(d, 'Bebidas', {}, { sections: true });
    let body = null;
    globalThis.fetch = async (_u, o) => { body = JSON.parse(o.body); return { ok: true, status: 200, json: async () => ({ ok: true }) }; };
    await editCatalog({ rid: 'la_musa', source: JSON.parse(JSON.stringify(draftSource(d))), baseSourceUpdateTime: '1700000000.000000001', token: async () => 't' });
    assert.ok(body && body.source, 'premise: the save body');
    assert.ok(Object.prototype.hasOwnProperty.call(body.source, 'state'), `🔴 the marker travels (${marker})`);
    assert.equal(body.source.state, marker, 'byte-equal, never repaired');
  }
});
