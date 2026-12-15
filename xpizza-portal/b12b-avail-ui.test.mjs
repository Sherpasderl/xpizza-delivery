// B12b — a category's «Disponibilidad» ON THE PAGE (mockup MOCKUP-portal-category-authoring.html frames 4a / 4b / 5, OWNER-APPROVED 12-14;
// 5f PLAN-5f-B12b-server-r3 §2.1): the REAL app.js in jsdom (drawer-harness.mjs).
// 4a — «Más acciones» on the category header opens a two-item menu: «Cambiar nombre» (the approved rename, moved here) and «Disponibilidad».
// 4b — the sheet: two switches for the whole category, one line saying what they cover, «Cancelar» / «Guardar».
// 5  — after saving: a quiet pastel tag per active setting, on the category in the rail and on its header.
// The sections switch OFF (an old server) keeps today's header exactly («Cambiar nombre» beside the title, no menu).
// Run: node --test --test-force-exit b12b-avail-ui.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editable, settle, page } from './drawer-harness.mjs';

const { nProd } = await import('./render.js');
const ON = () => editable({ sections: true });
const rail = (p) => p.d.getElementById('rail');
const detail = (p) => p.d.getElementById('detail');
const items = (p) => [...rail(p).querySelectorAll('.railitem')];
const railItem = (p, name) => items(p).find((x) => x.querySelector('b').firstChild.textContent === name);
const pick = async (p, name) => { railItem(p, name).click(); await settle(5); };
const more = (p) => detail(p).querySelector('.dhead button.mk-hmore');
const menu = (p) => p.d.querySelector('.mk-pop[role="menu"]');
const menuItem = (p, t) => [...menu(p).querySelectorAll('.mk-popi')].find((b) => b.textContent === t);
const sheet = (p) => p.d.querySelector('#xavail.show .modal');
const sBtn = (p, t) => [...sheet(p).querySelectorAll('.mf button')].find((b) => b.textContent === t);
const sw = (p, label) => sheet(p).querySelector(`button.tog[aria-label="${label}"]`);
const tagsIn = (n) => (n ? [...n.querySelectorAll('.mk-ctags .tag.mk-ctag')].map((t) => t.textContent) : []);
const products = (p, id) => (p.src().items || []).filter((r) => r && r.display && r.display.variantOf == null && String(r.display.cat) === id).length;
const catId = (p, name) => p.src().structure.categories.find((c) => (c.name || c.id) === name || c.id === name.toLowerCase()).id;

test('[B12B] 4a — the category header\'s «Más acciones» opens «Cambiar nombre» · «Disponibilidad»; «Cambiar nombre» starts the approved rename', async () => {
  const p = await page({ read: ON });
  await p.signIn(); await pick(p, 'Bebidas');
  const b = more(p);
  assert.ok(b, '🔴 «Más acciones» on the header');
  assert.equal(b.getAttribute('aria-label'), 'Más acciones: Bebidas');
  assert.equal(b.getAttribute('aria-haspopup'), 'menu');
  assert.equal(detail(p).querySelector('.dhead .secren'), null, 'the rename moved into the menu');
  b.click(); await settle(5);
  assert.deepEqual([...menu(p).querySelectorAll('.mk-popi')].map((x) => x.textContent), ['Cambiar nombre', 'Disponibilidad'], '🔴 the two items, in order');
  assert.equal(b.getAttribute('aria-expanded'), 'true');
  menuItem(p, 'Cambiar nombre').click(); await settle(5);
  assert.equal(menu(p), null, 'the menu closed');
  assert.ok(detail(p).querySelector('.dhead input'), '🔴 the approved rename field, as «Cambiar nombre» opened it before');
});

test('[B12B] 4a — a pending price change: «Cambiar nombre» is unavailable in the menu (the approved rule, unchanged)', async () => {
  const p = await page({ read: ON });
  await p.signIn(); await pick(p, 'Bebidas');
  const price = detail(p).querySelector('.irow .price input');
  p.type(price, String(Number(price.value || 0) + 5)); await settle(5);
  more(p).click(); await settle(5);
  assert.equal(menuItem(p, 'Cambiar nombre').disabled, true, '🔴 a rename cannot join a price change');
  assert.equal(menuItem(p, 'Disponibilidad').disabled, false, 'availability is a section change of its own');
});

// ── Codex #901 (12-15) — «Disponibilidad» says why it must wait, before the server would refuse ──────────────────────────────────────
const note = (p) => { const n = menu(p).querySelector('.mk-popnote'); return n ? n.textContent : null; };
test('[B12B] Codex #901 P3 — a rename pending in this draft: «Disponibilidad» is unavailable and the menu says the name is published first', async () => {
  const p = await page({ read: ON });
  await p.signIn(); await pick(p, 'Bebidas');
  more(p).click(); await settle(5); menuItem(p, 'Cambiar nombre').click(); await settle(5);
  const input = detail(p).querySelector('.dhead input');
  p.type(input, 'Tragos y jugos'); await settle(2);
  [...detail(p).querySelectorAll('.dhead button')].find((b) => b.textContent.trim() === 'Guardar').click(); await settle(10);
  assert.equal(p.d.getElementById('rbtxt').textContent, '1 cambio sin publicar · nombre de sección', 'premise: the rename is pending');
  more(p).click(); await settle(5);
  assert.equal(menuItem(p, 'Disponibilidad').disabled, true, '🔴 unavailable while the rename is pending');
  assert.equal(note(p), 'Primero publicá el cambio de nombre. Después vas a poder cambiar la disponibilidad.', '🔴 the reason, in the menu');
  menuItem(p, 'Disponibilidad').click(); await settle(5);
  assert.equal(sheet(p), null, 'the sheet does not open (never the false «Recargá la página»)');
});
test('[B12B] Codex #901 P2 — a SAVED empty category that takes its first product in this draft: «Disponibilidad» waits for that publication', async () => {
  const p = await page({ read: () => { const r = ON(); const cats = r.source.structure.categories; r.source.structure.staged_categories = [{ id: 'postres', name: 'Postres', after: cats[cats.length - 1].id }]; return r; } });
  await p.signIn(); await pick(p, 'Postres');
  [...detail(p).querySelectorAll('.dhead .dright button')].find((b) => b.textContent.trim() === 'Agregar producto').click(); await settle(10);
  assert.ok(p.src().structure.categories.some((c) => c.id === 'postres'), 'premise: its first product promoted it');
  more(p).click(); await settle(5);
  assert.equal(menuItem(p, 'Disponibilidad').disabled, true, '🔴 unavailable: the server writes the stored setting at this promotion');
  assert.equal(note(p), 'Esta categoría se publica con su primer producto. Después vas a poder cambiar su disponibilidad.', '🔴 the reason, in the menu');
});

test('[B12B] 4b — «Disponibilidad»: the title, the count, two switches with their hints, the reach line, «Cancelar» · «Guardar»', async () => {
  const p = await page({ read: ON });
  await p.signIn(); await pick(p, 'Bebidas');
  const n = products(p, catId(p, 'Bebidas'));
  more(p).click(); await settle(5); menuItem(p, 'Disponibilidad').click(); await settle(5);
  assert.ok(sheet(p), '🔴 the sheet');
  assert.equal(sheet(p).querySelector('.mt').textContent, 'Disponibilidad de Bebidas');
  assert.equal(sheet(p).querySelector('.ms').textContent, `Categoría · ${nProd(n)}`);
  assert.deepEqual([...sheet(p).querySelectorAll('.availbox .albl')].map((x) => [x.querySelector('b').textContent, x.querySelector('span').textContent]),
    [['Solo para recoger', 'No se ofrece a domicilio.'], ['Solo fines de semana', 'Se vende viernes, sábado y domingo.']]);
  for (const l of ['Solo para recoger', 'Solo fines de semana']) {
    assert.equal(sw(p, l).getAttribute('role'), 'switch'); assert.equal(sw(p, l).getAttribute('aria-checked'), 'false', `${l}: off today`);
  }
  assert.equal(sheet(p).querySelector('.mk-avreach').textContent, n === 1 ? 'Aplica a 1 producto de Bebidas, y a los que agregues después.' : `Aplica a los ${n} productos de Bebidas, y a los que agregues después.`);
  assert.deepEqual([...sheet(p).querySelectorAll('.mf button')].map((x) => x.textContent), ['Cancelar', 'Guardar']);
  assert.equal(p.d.activeElement, sw(p, 'Solo para recoger'), 'focus on the first switch');
});

test('[B12B] 4b → 5 — both on + «Guardar»: the id joins both lists; the sheet closes; a tag per setting in the rail AND on the header; both off removes the lists (never [])', async () => {
  const p = await page({ read: ON });
  await p.signIn(); await pick(p, 'Bebidas');
  const id = catId(p, 'Bebidas');
  more(p).click(); await settle(5); menuItem(p, 'Disponibilidad').click(); await settle(5);
  sw(p, 'Solo para recoger').click(); sw(p, 'Solo fines de semana').click(); await settle(2);
  assert.equal(sw(p, 'Solo para recoger').getAttribute('aria-checked'), 'true');
  assert.equal((p.src().structure.pickup_only_cats || []).includes(id), false, 'a switch alone writes nothing');
  sBtn(p, 'Guardar').click(); await settle(10);
  assert.equal(sheet(p), null, 'the sheet closed');
  assert.ok((p.src().structure.pickup_only_cats || []).includes(id), '🔴 pickup_only_cats');
  assert.ok((p.src().structure.weekend_only_cats || []).includes(id), '🔴 weekend_only_cats');
  assert.deepEqual(tagsIn(railItem(p, 'Bebidas')), ['Solo para recoger', 'Fin de semana'], '🔴 frame 5: the rail');
  assert.deepEqual(tagsIn(detail(p).querySelector('.dhead')), ['Solo para recoger', 'Fin de semana'], '🔴 frame 5: the header');
  // frame 5's bar: the saved settings are ONE unpublished change of ONE category, with «Descartar» (an uncounted change could be reloaded away)
  assert.equal(p.d.getElementById('rbtxt').textContent, '1 cambio sin publicar · 1 categoría', '🔴 frame 5: the bar counts the category');
  assert.equal(p.d.getElementById('discard').classList.contains('hidden'), false, '🔴 frame 5: «Descartar» is offered');
  more(p).click(); await settle(5); menuItem(p, 'Disponibilidad').click(); await settle(5);
  assert.equal(sw(p, 'Solo fines de semana').getAttribute('aria-checked'), 'true', 'the sheet reads the draft');
  sw(p, 'Solo para recoger').click(); sw(p, 'Solo fines de semana').click(); sBtn(p, 'Guardar').click(); await settle(10);
  const st = p.src().structure;
  assert.ok(!(st.pickup_only_cats || []).includes(id) && !(st.weekend_only_cats || []).includes(id), 'both off');
  for (const k of ['pickup_only_cats', 'weekend_only_cats']) assert.ok(!Array.isArray(st[k]) || st[k].length > 0, `${k}: absent or non-empty, never []`);
  assert.deepEqual(tagsIn(railItem(p, 'Bebidas')), [], 'no tag');
  assert.equal(p.d.getElementById('rbtxt').textContent, 'Revisá si hay algo sin publicar', 'back to what was loaded: nothing counted');
});

test('[B12B] 4b — «Cancelar» (and Esc) write nothing; focus returns to «Más acciones»', async () => {
  const p = await page({ read: ON });
  await p.signIn(); await pick(p, 'Bebidas');
  const before = JSON.stringify(p.src().structure);
  more(p).click(); await settle(5); menuItem(p, 'Disponibilidad').click(); await settle(5);
  sw(p, 'Solo para recoger').click(); sBtn(p, 'Cancelar').click(); await settle(5);
  assert.equal(sheet(p), null);
  assert.equal(JSON.stringify(p.src().structure), before, '🔴 nothing written');
  assert.equal(p.d.activeElement, more(p), 'focus back on «Más acciones»');
});

test('[B12B] the sections switch OFF (an old server): today\'s header — «Cambiar nombre» beside the title, no «Más acciones», no tags', async () => {
  const p = await page({ read: () => editable({ sections: false }) });
  await p.signIn(); await pick(p, 'Bebidas');
  assert.equal(more(p), null);
  assert.ok(detail(p).querySelector('.dhead .secren'), 'today\'s rename button');
  assert.equal(rail(p).querySelector('.mk-ctags'), null);
});
