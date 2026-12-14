// B12b — the publication's new answers (5f PLAN-5f-B12b-server-r3 §2.2; [B12B PROVISIONAL] until 5f's FINAL):
// 409 publish_in_progress (retryable, Retry-After 2: two publications collided, nothing written) → the existing «Reintentar» state,
// with today's approved generic words (no new copy); it ships with or before the server change.
// Run: node --test b12b-publish.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outcomeFor, PUBLISH_ACTIONS } from './review.js';
import { readResponse } from './api.js';

const GENERIC_TITLE = 'No se pudo publicar';
const GENERIC_DETAIL = 'Algo falló y no pudimos completar el cambio. Tu borrador está guardado. Probá de nuevo; si sigue fallando, recargá la página.';

test('[B12B PROVISIONAL] 409 publish_in_progress (the server\'s body as api.js parses it) ⇒ the «Reintentar» panel, a KNOWN code (not the generic fallback)', async () => {
  const res = { ok: false, status: 409, headers: { get: (h) => (String(h).toLowerCase() === 'retry-after' ? '2' : null) }, json: async () => ({ error: 'publish_in_progress', retryable: true }) };
  const err = await readResponse(res).then(() => null, (e) => e);
  assert.equal(err.code, 'publish_in_progress', 'premise: api.js reads the code from the body');
  const o = outcomeFor(err, 'publish');
  assert.equal(o.generic, false, '🔴 a known answer: the server said nothing was written');
  assert.equal(o.action.id, PUBLISH_ACTIONS.RETRY);
  assert.equal(o.action.label, 'Reintentar');
  assert.equal(o.title, GENERIC_TITLE);
  assert.equal(o.detail, GENERIC_DETAIL, 'today\'s approved words, no new copy');
});

// 5f commit 3 (7a7385d6a): 409 { error: 'publish_blocked', reason: 'no_products' } — a first menu with no product. Retrying cannot help, so
// it is a KNOWN panel that sends the merchant back to editing; words = frame 2's approved sentence (advisor 12-14 YES).
test('[B12B PROVISIONAL] 409 publish_blocked (no_products) ⇒ «Agregá al menos un producto para publicar.», back to editing — never «Reintentar»', async () => {
  const res = { ok: false, status: 409, headers: { get: () => null }, json: async () => ({ error: 'publish_blocked', reason: 'no_products' }) };
  const err = await readResponse(res).then(() => null, (e) => e);
  assert.equal(err.code, 'publish_blocked', 'premise: api.js reads the code from the body');
  const o = outcomeFor(err, 'publish');
  assert.equal(o.generic, false, '🔴 a known answer, not the generic fallback');
  assert.equal(o.title, GENERIC_TITLE);
  assert.equal(o.detail, 'Agregá al menos un producto para publicar.');
  assert.equal(o.action.id, PUBLISH_ACTIONS.BACK, '🔴 back to editing: a retry would be refused again');
  assert.equal(o.action.label, 'Volver a editar');
});
