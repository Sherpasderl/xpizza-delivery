// B12b — the FIRST publication's receipt (mockup frame 3, OWNER-APPROVED 12-14; 5f PLAN-5f-B12b-server-r3 §2.2 «Response»,
// [B12B PROVISIONAL] until 5f's FINAL): publishEdited answers today's { versionId, from, diff } plus from:null, first_publication:true and
// active:<bool>. ONLY when active === false the sentence is «Tu menú está publicado. Tus clientes lo van a ver cuando Sherpa active tu
// restaurante en la app.»; active true, absent, or any other publication: today's receipt, unchanged.
// Run: node --test b12b-receipt.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { receiptFor, renderReceipt } from './review.js';

const req = createRequire(new URL('../xpizza-functions/package.json', import.meta.url));
const { JSDOM } = req('jsdom');
const NOT_YET = 'Tu menú está publicado. Tus clientes lo van a ver cuando Sherpa active tu restaurante en la app.';
const diff = { changed: [], added: [{ surface: 'item', key: 'i_1' }, { surface: 'item', key: 'i_2' }], removed: [], renamed: [] };
function drawn(res) {
  const w = new JSDOM('<!doctype html><div id="r"></div>').window;
  const prev = globalThis.document; globalThis.document = w.document;
  try {
    const r = w.document.getElementById('r');
    renderReceipt(r, receiptFor(res, { diff }));
    return { h: r.querySelector('h3').textContent, p: [...r.querySelectorAll('p')].map((x) => x.textContent) };
  } finally { globalThis.document = prev; }
}

test('[B12B PROVISIONAL] first publication, restaurant NOT yet active (active === false): «Publicado» + the not-yet-active sentence, alone', () => {
  const out = drawn({ versionId: 'v1', from: null, first_publication: true, active: false, diff });
  assert.equal(out.h, 'Publicado');
  assert.deepEqual(out.p, [NOT_YET], '🔴 frame 3\'s line replaces the «ya muestra» sentence (customers do not see it yet)');
});

test('[B12B] active true, or not a first publication: today\'s receipt, never the not-yet-active line', () => {
  for (const res of [{ versionId: 'v1', from: null, first_publication: true, active: true, diff },
    { versionId: 'v2', from: 'v1', active: false, diff }]) {
    const out = drawn(res);
    assert.ok(!out.p.includes(NOT_YET), `never for ${JSON.stringify({ f: res.first_publication, a: res.active })}`);
    assert.ok(out.p.some((t) => t.startsWith('Tu menú en vivo ya muestra')), 'today\'s sentence');
  }
});

// advisor 12-14 (YES): 5f OMITS `active` when it could not be read — unknown. A first publication then claims nothing about customers:
// only «Tu menú está publicado.», the first sentence of frame 3's approved line.
test('[B12B PROVISIONAL] first publication, `active` absent (unknown): only «Tu menú está publicado.»', () => {
  const out = drawn({ versionId: 'v1', from: null, first_publication: true, diff });
  assert.equal(out.h, 'Publicado');
  assert.deepEqual(out.p, ['Tu menú está publicado.'], '🔴 unknown: no claim that customers see it now');
});
