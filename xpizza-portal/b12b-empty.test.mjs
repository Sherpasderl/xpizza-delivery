// B12b — the empty menu (mockup MOCKUP-portal-category-authoring.html frames 1–2, OWNER-APPROVED 12-14; 5f r3 §2.2 [B12B PROVISIONAL]):
// a never-published catalog's editable read is { categories: [], first_publication: true, can_publish: false, publish_blocked: 'no_products' }.
// Frame 1: no category yet ⇒ «Tu menú está vacío» + one button that opens the SAME inline new-category box as the rail.
// Frame 2: «Revisar y publicar» stays disabled while the draft has no product, its reason from the server's publish_blocked code.
// Run: node --test b12b-empty.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { renderDetail } from './render.js';
import { firstMenuBlock, PUBLISH_BLOCKED_COPY } from './editor.js';

const req = createRequire(new URL('../xpizza-functions/package.json', import.meta.url));
const { JSDOM } = req('jsdom');
function withDom(fn) {
  const w = new JSDOM('<!doctype html><div id="d"></div>').window;
  const prev = globalThis.document; globalThis.document = w.document;
  try { return fn(w.document.getElementById('d'), w); } finally { globalThis.document = prev; }
}

test('[B12B] frame 1 — no category yet, first menu: «Tu menú está vacío», the sentence, and ONE primary button that calls the caller\'s create', () => {
  let opened = 0;
  withDom((d) => {
    renderDetail(d, undefined, [], { editable: true, firstMenu: { onCreate: () => { opened += 1; } } });
    const e = d.querySelector('.empty.mk-empty.mk-first');
    assert.ok(e, '🔴 the first-menu empty state');
    assert.equal(e.querySelector('b').textContent, 'Tu menú está vacío');
    assert.equal(e.querySelector('span').textContent, 'Empezá creando una categoría, por ejemplo Bebidas o Platos fuertes. Después le agregás productos.');
    const b = [...e.querySelectorAll('button')];
    assert.equal(b.length, 1);
    assert.equal(b[0].textContent, 'Crear la primera categoría');
    assert.ok(b[0].classList.contains('accent'));
    b[0].click();
  });
  assert.equal(opened, 1, 'the button opens the rail\'s new-category box (the caller\'s onOpen)');
});

test('[B12B] frame 1 — not a first menu (or read-only): today\'s «Este local todavía no tiene menú», unchanged', () => {
  for (const opts of [{ editable: true }, { editable: false, firstMenu: { onCreate() {} } }]) {
    withDom((d) => {
      renderDetail(d, undefined, [], opts);
      assert.equal(d.querySelector('.mk-first'), null);
      assert.equal(d.querySelector('.empty b').textContent, 'Este local todavía no tiene menú');
    });
  }
});

test('[B12B] frame 2 — the publish block: a first publication with NO product in the draft is blocked with the server\'s reason; one product lifts it', () => {
  const read = { first_publication: true, can_publish: false, publish_blocked: 'no_products' };
  const empty = { items: [], extras: [], structure: { categories: [], staged_categories: [{ id: 'bebidas', name: 'Bebidas', after: null }] } };
  assert.deepEqual(firstMenuBlock(read, empty), { blocked: true, title: 'Agregá al menos un producto para publicar' }, '🔴 frame 2\'s title');
  const one = { ...empty, items: [{ ref: 'tmp:aaaaaaaa', display: { name: 'Limonada', cat: 'bebidas' }, price: 45 }] };
  assert.deepEqual(firstMenuBlock(read, one), { blocked: false, title: '' }, 'a product in the draft lifts it (the server re-judges at publish)');
  assert.deepEqual(firstMenuBlock({ first_publication: false }, empty), { blocked: false, title: '' }, 'a published menu: never blocked here');
  assert.deepEqual(firstMenuBlock({}, empty), { blocked: false, title: '' }, 'an old server (no field): today\'s behaviour');
  assert.equal(PUBLISH_BLOCKED_COPY.no_products, 'Agregá al menos un producto para publicar');
  const unknown = firstMenuBlock({ first_publication: true, can_publish: false, publish_blocked: 'something_new' }, empty);
  assert.equal(unknown.blocked, true, 'an unknown code still blocks (fail closed)');
  assert.equal(unknown.title, '', 'and never invents a reason');
});
