// «Entrega con PIN» (G6 r1 §2.8 + r2 §1; mockup G6-d YPfhFBPx) — the PAGE over the shipped index.html with the REAL app.js, ventas.js,
// shell.js and pin.js, against 5f's REAL validator + rollout writer (delivery-pin-admin.js makePinAdmin at feat/pin-config-rollout-5f,
// the Envío admit() gate) over the functions suites' faithful RTDB, plus a transport layer that can fail before / after the commit.
// Run: node --test xpizza-portal/pin-view.test.mjs
//
// The stage is the node's own rollout record (the owner's CLI writes it): absent ⇒ the writer serves «dark»; a seeded canary_ok node
// drives frame 3. The registry is the writer's own readRegistry dependency (a retained rid it no longer holds ⇒ frame 8's «Ya no existe»).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { DIR, installFetch, okJson, settle } from './ventas-harness.mjs';

const require = createRequire(import.meta.url);
const { JSDOM } = createRequire(join(DIR, '..', 'xpizza-functions', 'package.json'))('jsdom');
const { fakeRtdb } = require('../xpizza-functions/test/_fake-rtdb-sdk.js');
const { makePinAdmin } = require('../xpizza-functions/delivery-pin-admin.js');
const HTML = readFileSync(join(DIR, 'index.html'), 'utf8');
const PORTAL_ORIGIN = 'https://portal.sherpa.test';
const NB = ' ';

const E1 = { brands: [{ brand_id: 'marca_e', name: 'Pizzería Del Valle' }], branches: [], membership_writes_enabled: false, platform_admin: true };

// ── the server: 5f's REAL handlers + a transport layer ─────────────────────────────────────────────────────────────────────
const NOW = Date.UTC(2026, 11, 1, 22, 5);   // mar 1 dic 2026, 4:05 p. m. Honduras
function server({ node = null, admins = { uAdmin: true }, registry = ['r_cen', 'r_tre', 'r_alt'] } = {}) {
  const db = fakeRtdb({ platform_admins: admins, ...(node ? { platform_config: { delivery_pin: node } } : {}) }, { strict: true });
  const srv = { db, uid: null, posts: [], commits: 0, fault: { post: null, get: null }, release: null };
  const h = makePinAdmin({ verifyIdToken: async (t) => { if (t !== 'TK-test' || !srv.uid) throw new Error('bad'); return { uid: srv.uid }; }, getDatabase: () => db, now: () => NOW,
    readRegistry: async () => (registry ? { ok: true, ids: registry } : { ok: false }) });
  const run = async (fn, method, body) => {
    const out = {};
    const res = { set() {}, status(s) { out.status = s; return { json: (b) => { out.body = b; return out; } }; } };
    await h[fn]({ method, body, get: (k) => (String(k).toLowerCase() === 'authorization' ? 'Bearer TK-test' : undefined) }, res);
    return out;
  };
  const answer = (o) => (o.status === 200 ? okJson(o.body) : { ok: false, status: o.status, json: async () => o.body, text: async () => JSON.stringify(o.body), headers: { get: () => null } });
  srv.node = async () => (await db.ref('platform_config/delivery_pin').once('value')).val();
  srv.version = async () => { const n = await srv.node(); return n && Number.isSafeInteger(n.version) ? n.version : 0; };
  srv.write = (body) => run('setDeliveryPinConfig', 'POST', body);   // another admin's write, through the same real writer
  srv.handle = async (fn, body) => {
    if (fn === 'getDeliveryPinConfig') {
      const f = srv.fault.get; srv.fault.get = null;
      if (f === 'fail') throw new TypeError('Failed to fetch');
      if (f === '503') return answer({ status: 503, body: { error: 'unavailable' } });
      if (f === 'hold') await new Promise((r) => { srv.release = r; });   // a slow revalidation: answered when the cell releases it
      if (f === 'holdOld') { const early = await run('getDeliveryPinConfig', 'GET'); await new Promise((r) => { srv.release = r; }); return answer(early); }   // read NOW, delivered late
      return answer(await run('getDeliveryPinConfig', 'GET'));
    }
    if (fn === 'setDeliveryPinConfig') {
      srv.posts.push(body);
      const f = srv.fault.post; srv.fault.post = null;
      if (f === 'drop') throw new TypeError('Failed to fetch');
      const before = await srv.version();
      // 'beyondStage': the REAL writer answers an old tab's body (enforce_all at canary_ok) — the screen never builds one (toBody caps it)
      const out = await run('setDeliveryPinConfig', 'POST', f === 'beyondStage' ? { expected_rev: body.expected_rev, enforce_all: true } : body);
      if ((await srv.version()) !== before) srv.commits++;
      if (f === 'afterDrop') throw new TypeError('Failed to fetch');
      if (f === 'bareStale') { assert.equal(out.status, 409, 'premise: the REAL writer refused it as stale'); return answer({ status: 409, body: { ok: false, error: out.body.error } }); }   // the node stripped in transit
      return answer(out);
    }
    return null;
  };
  return srv;
}

// ── the page ────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function loadAll() {
  const tag = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const auth = join(DIR, `__pin-auth-stub.${tag}.mjs`);
  writeFileSync(auth, 'export const token = async () => "TK-test";\nexport const login = async () => {};\nexport const logout = async () => {};\nexport const watchAuth = () => {};\nexport const authErrorMessage = () => "";\n');
  const tmp = (n) => join(DIR, `__pin-under-test.${n}.${tag}.mjs`);
  const url = (n) => `./__pin-under-test.${n}.${tag}.mjs`;
  const files = [auth], mods = {};
  try {
    for (const name of ['app', 'ventas', 'shell', 'pin']) {
      const src = readFileSync(join(DIR, `${name}.js`), 'utf8')
        .replace(/from '\.\/auth\.js'/g, `from './__pin-auth-stub.${tag}.mjs'`)
        .replace(/from '\.\/app\.js'/g, `from '${url('app')}'`)
        .replace(/from '\.\/shell\.js'/g, `from '${url('shell')}'`);
      writeFileSync(tmp(name), src); files.push(tmp(name));
      mods[name] = await import(pathToFileURL(tmp(name)).href);
    }
    return mods;
  } finally { for (const f of files) { try { unlinkSync(f); } catch (_) { /* best effort */ } } }
}
let lastPage = null;
async function page({ srv = server(), e1 = E1, cache = null, uid = 'uAdmin' } = {}) {
  if (lastPage) { try { lastPage.d.dispatchEvent(new lastPage.w.CustomEvent('portal:auth', { detail: { uid: null } })); } catch (_) { /* gone */ } lastPage = null; }
  const dom = new JSDOM(HTML, { url: `${PORTAL_ORIGIN}/`, pretendToBeVisual: true });
  const w = dom.window;
  w.scrollTo = () => {};
  for (const k of ['window', 'document', 'CustomEvent', 'Event', 'HTMLElement', 'Node', 'MutationObserver', 'sessionStorage', 'localStorage']) {
    Object.defineProperty(globalThis, k, { value: k === 'window' ? w : w[k], configurable: true, writable: true });
  }
  if (cache) w.sessionStorage.setItem(`sherpa.portal.pin.${uid}`, JSON.stringify(cache));
  globalThis.__branchesDirect = true;
  const calls = installFetch(async (fn) => {
    const last = calls[calls.length - 1];
    if (fn === 'getMyBranches') return okJson(e1);
    if (fn === 'getBranchAvailability') return okJson({ branches: [] });
    const r = await srv.handle(fn, last && last.body);
    if (r) return r;
    return { ok: false, status: 404, json: async () => ({ error: 'not_found' }), text: async () => '', headers: { get: () => null } };
  });
  const mods = await loadAll();
  const d = w.document;
  const reg = () => mods.shell._registered.find((r) => r.id === 'pin');
  const host = () => reg().main;
  // collapse ASCII whitespace ONLY: \s would also turn the no-break space into a plain one and void every «one unit» (16b) check
  const text = () => host().textContent.replace(/[ \t\n\r\f]+/g, ' ');
  const btn = (label, root = host()) => [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
  const field = (aria) => host().querySelector(`input[aria-label="${aria}"]`);
  const type = (aria, v) => { const n = field(aria); n.value = v; n.dispatchEvent(new w.Event('input')); };
  const n = (fn) => calls.filter((c) => c.fn === fn);
  const signIn = async () => { srv.uid = uid; d.dispatchEvent(new w.CustomEvent('portal:auth', { detail: { uid } })); d.dispatchEvent(new w.CustomEvent('portal:signed-in')); await settle(40); };
  const open = async () => { reg().nav.click(); await settle(30); };
  lastPage = { w, d, mods, srv, calls, reg, host, text, btn, field, type, n, signIn, open };
  return lastPage;
}

// ── cells ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
// «Tus cambios sin guardar» (G6-d 7b/7c/7d, owner 11-30): each row as [label, before, theirs]
const unsavedList = (P) => [...P.host().querySelectorAll('.punsaved .edrow')].map((r) => { const v = r.querySelector('.v'), w = v && v.querySelector('.dwas'); return [r.querySelector('.k').textContent, w ? w.textContent : null, v ? v.lastChild.textContent : null]; });
const modalSave = (P) => [...P.host().querySelectorAll('.modal button')].find((b) => b.textContent.trim() === 'Guardar');
const CACHED = { status: 200, body: { ok: true, config: { min_food_cents: 150000, max_attempts: 5, enforce_all: false, enforce_rids: {} }, rollout: { stage: 'dark', canary_rids: {} }, rev: 0, updated_at: null, updated_by_name: null } };
test('🔴 frame 1: the overview from the REAL read — L 1,500 · 5, «Desactivado», and the dark lock note; no Inicio-style figures before', async () => {
  const P = await page();
  await P.signIn(); await P.open();
  const t = P.text();
  assert.ok(t.includes(`L${NB}1,500`), 'the threshold, the owner money format, one unit');
  assert.ok(t.includes('Desactivado'));
  assert.ok(t.includes('La verificación con PIN se habilita cuando la app del repartidor y Central estén listas.'), 'dark ⇒ the lock note');
  assert.equal(P.n('getDeliveryPinConfig').length, 1);
});

test('🔴 a non-admin never sees the nav item; the server answers 403 ⇒ «No tenés acceso», no figure', async () => {
  const P = await page({ e1: { ...E1, platform_admin: false } });
  await P.signIn();
  assert.equal(P.reg().nav.classList.contains('hidden') || P.reg().nav.hidden || P.reg().nav.style.display === 'none', true, 'the display hint hides it');
  const Q = await page({ srv: server({ admins: {} }) });
  await Q.signIn(); await Q.open();
  assert.ok(Q.text().includes('No tenés acceso a esta sección.'));
  assert.equal(Q.text().includes('L'+NB+'1,500'), false, 'no figure on a refusal');
});

test('🔴 frames 2 → 5 → 6: edit the threshold, confirm the diff, save through the REAL writer — the body carries NO enforce_* while dark', async () => {
  const P = await page();
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(10);
  assert.ok(P.text().includes('Todavía no se puede cambiar'), 'dark: the enforcement card is read-only');
  P.type('Umbral de comida', '2000'); await settle(5);
  assert.equal(P.btn('Guardar').disabled, false);
  assert.ok(P.host().querySelector('.rbar.show'), '🔴 the save bar is SHOWN while editing (.rbar is parked off-screen until .show — the real-browser SBS caught it)');
  P.btn('Guardar').click(); await settle(10);
  const t = P.text();
  assert.ok(t.includes('Confirmar entrega con PIN'));
  assert.ok(P.host().querySelector('.envio.pin .scrim .modal'), '🔴 the confirm lives INSIDE the .envio page (its inner rules are scoped .envio — the SBS caught an unstyled dialog)');
  assert.ok(t.includes('Cambia') && t.includes(`L${NB}2,000`), 'the diff row');
  const modalSave = [...P.host().querySelectorAll('.modal button')].find((b) => b.textContent.trim() === 'Guardar');
  modalSave.click(); await settle(40);
  assert.deepEqual(P.srv.posts, [{ expected_rev: 0, min_food_cents: 200000 }], 'only what changed; no enforcement key while dark');
  assert.equal((await P.srv.node()).min_food_cents, 200000);
  assert.ok(P.text().includes('Guardado'));
  assert.ok(P.text().includes(`Desde ahora, los pedidos nuevos con comida desde L${NB}2,000 reciben PIN, pero ningún repartidor tiene que escribirlo. Los pedidos ya creados no cambian.`));
  await settle(30);   // the silent revalidate after the save
  const aud = P.host().querySelector('.pupdated');
  assert.ok(aud, 'G6-d: the audit line under the cards');
  assert.equal(aud.textContent, 'Cambiado por Sherpa · mar\u00a01\u00a0dic, 4:05\u00a0p.\u00a0m.', 'no admin name; the date one unit');
});

test('🔴 frame 8: an invalid threshold / attempts shows its own sentence and «Guardar» stays disabled — nothing is sent', async () => {
  const P = await page();
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(10);
  P.type('Umbral de comida', '1500.5'); await settle(5);
  assert.ok(P.text().includes(`Usá lempiras enteros, de L${NB}100 a L${NB}20,000.`));
  assert.ok(P.host().querySelector('.pinp-bad') && P.host().querySelector('.pferr svg'), 'G6-d frame 8: the refused field is soft rose, its line carries the alert icon');
  P.type('Intentos', '12'); await settle(5);
  assert.ok(P.text().includes('Elegí entre 3 y 10 intentos.'));
  assert.ok(P.text().includes('Revisá los campos marcados'));
  assert.equal(P.btn('Guardar').disabled, true);
  assert.equal(P.srv.posts.length, 0);
});

test('🔴 frame 7: someone saved first — the REAL 409 stale with its own node, «Alguien de Sherpa guardó antes que vos», the CURRENT values shown', async () => {
  const P = await page();
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(10);
  P.type('Umbral de comida', '2500'); await settle(5);
  await P.srv.write({ expected_rev: 0, min_food_cents: 300000 });   // another admin, through the same writer
  P.btn('Guardar').click(); await settle(10);
  [...P.host().querySelectorAll('.modal button')].find((b) => b.textContent.trim() === 'Guardar').click(); await settle(60);
  assert.ok(P.text().includes('Alguien de Sherpa guardó antes que vos'), 'G6-d frame 7 title, never a name');
  assert.ok(P.text().includes('Tus cambios no se guardaron. Esta es la versión actual, guardada hace un momento: revisala y, si hace falta, editá sobre ella.'), 'MUT:revisala (the vos imperative, advisor Q-a 11-30)');
  assert.ok(P.text().includes(`L${NB}3,000`), 'the current version is shown');
  const box = P.host().querySelector('.eerr');
  assert.ok(box.querySelector('svg path').getAttribute('d').startsWith('M10.29'), 'G6-d frame 7: the ALERT triangle');
  assert.equal(box.querySelector('button').textContent.trim(), 'Entendido');
  assert.equal(P.srv.commits, 0, 'the stale save wrote nothing');
  assert.deepEqual(unsavedList(P), [['Umbral de comida', `L${NB}1,500`, `L${NB}2,500`]], 'MUT:lost-listed (7b: before → theirs, nothing silently lost)');
  assert.equal(P.reg().canLeave(), false, 'MUT:lost-guard (the list holds the leave guard)');
  P.btn('Editar').click(); await settle(10);
  assert.equal(P.field('Umbral de comida').value, '3000', 'MUT:clean-edit («Editar» starts from the CURRENT version — never a merge)');
  assert.equal(unsavedList(P).length, 1, '7d (option A): the list stays in view while re-typing');
  P.btn('Descartar').click(); await settle(10);
  assert.deepEqual(unsavedList(P), [], '«Descartar» ends the list');
  assert.equal(P.reg().canLeave(), true);
  assert.equal(P.srv.posts.length, 1, 'nothing was ever sent on the admin\'s behalf');
});

test('🔴 #528-2: a lost answer AFTER the commit is never «Guardado» (no claim id proves it) — «No pudimos confirmar si se guardó», the current version, what was typed listed', async () => {
  const P = await page();
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(10);
  P.type('Intentos', '7'); await settle(5);
  P.btn('Guardar').click(); await settle(10);
  P.srv.fault.post = 'afterDrop';
  modalSave(P).click(); await settle(60);
  assert.equal(P.srv.posts.length, 1, 'one POST, no blind resend');
  assert.equal(P.srv.commits, 1, 'premise: it did land');
  assert.equal(P.text().includes('Guardado'), false, 'MUT:recovery-proof');
  assert.ok(P.text().includes('No pudimos confirmar si se guardó'), 'the owner-approved UNPROVEN title');
  assert.ok(P.text().includes('Esta es la versión actual: revisala y, si hace falta, editá sobre ella.'));
  assert.equal(P.host().querySelector('.eerr button').textContent.trim(), 'Entendido');
  assert.ok([...P.host().querySelectorAll('.pfig b')].some((b) => b.textContent === '7'), 'the current version (from the fresh GET)');
  assert.equal(P.field('Intentos'), null, 'the current version, read-only');
  assert.deepEqual(unsavedList(P), [['Intentos', '5', '7']], '7c: the list shows even when the current version matches — nothing proves it is ours');
  assert.equal(P.reg().canLeave(), false, 'MUT:lost-guard');
  P.btn('Entendido').click(); await settle(5);
  assert.deepEqual(unsavedList(P), [], '«Entendido» closes the box AND the list');
  assert.equal(P.reg().canLeave(), true);
});

test('🔴 #528-2: ANOTHER admin landing the same values at rev + 1 while our POST was lost is never «Guardado» — matching values are no proof', async () => {
  const P = await page();
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(10);
  P.type('Intentos', '7'); await settle(5);
  P.btn('Guardar').click(); await settle(10);
  await P.srv.write({ expected_rev: 0, max_attempts: 7 });   // someone else, the same value
  P.srv.fault.post = 'drop';                                   // ours never reached the writer
  modalSave(P).click(); await settle(60);
  assert.equal(P.srv.commits, 0, 'premise: ours wrote nothing');
  assert.equal(P.text().includes('Guardado'), false, 'MUT:recovery-proof');
  assert.ok(P.text().includes('No pudimos confirmar si se guardó'));
});

test('🔴 #528-2: the rev did NOT move ⇒ nothing landed — the draft stays open to confirm again, no banner', async () => {
  const P = await page();
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(10);
  P.type('Intentos', '7'); await settle(5);
  P.btn('Guardar').click(); await settle(10);
  P.srv.fault.post = 'drop';
  modalSave(P).click(); await settle(60);
  assert.equal(P.field('Intentos').value, '7', 'still editing the same draft');
  assert.equal(P.host().querySelector('.eerr'), null, 'no banner');
  assert.equal(P.text().includes('Guardado'), false);
});

test('🔴 frame 8 (bad_selector): the REAL 400 names a rid the registry no longer holds — its row reads «Ya no existe» with its ×, the draft is kept, nothing written', async () => {
  const srv = server({ node: { enforce_rids: { r_cen: true, r_gone: true }, rollout: { stage: 'canary_ok', canary_rids: { r_cen: true, r_gone: true } }, version: 1 } });
  const P = await page({ srv });
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(30);
  P.type('Intentos', '7'); await settle(5);
  P.btn('Guardar').click(); await settle(10);
  [...P.host().querySelectorAll('.modal button')].find((b) => b.textContent.trim() === 'Guardar').click(); await settle(60);
  assert.ok(P.text().includes('Una sucursal de la lista ya no existe en Sherpa. Quitala y volvé a guardar.'));
  const gone = [...P.host().querySelectorAll('.pbrow.pgone')];
  assert.equal(gone.length, 1, 'exactly the one rid the writer named');
  assert.ok(gone[0].textContent.includes('Ya no existe') && gone[0].querySelector('button'), 'muted, tagged, and it keeps its ×');
  const box = P.host().querySelector('.eerr');
  assert.equal(box.querySelector('button'), null, 'G6-d frame 8 crop: no button on this refusal (removing the row IS the fix)');
  assert.ok(box.querySelector('svg path').getAttribute('d').startsWith('M10.29'), 'G6-d: a refusal carries the ALERT triangle (the SBS caught the info circle)');
  assert.equal(P.srv.commits, 0, 'nothing written');
  assert.ok(P.field('Intentos'), 'the draft is kept (still editing)');
});

test('🔴 frame 3 (canary_ok from the node\'s rollout record): «Solo en algunas sucursales» can be chosen; «En todas las sucursales» stays locked', async () => {
  const P = await page({ srv: server({ node: { rollout: { stage: 'canary_ok', canary_rids: { r_cen: true } }, version: 2 } }) });
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(30);
  const t = P.text();
  assert.equal(t.includes('Todavía no se puede cambiar'), false, 'not the dark lock');
  assert.ok(t.includes('Solo en algunas sucursales') && t.includes('Disponible cuando termine la prueba.'), 'the canary frame');
});

test('🔴 frame 9: the read fails ⇒ no figure at all, «Reintentar» re-reads', async () => {
  const srv = server();
  srv.fault.get = 'fail';
  const P = await page({ srv });
  await P.signIn(); await P.open();
  assert.ok(P.text().includes('No pudimos cargar la configuración'));
  assert.equal(P.text().includes(`L${NB}1,500`), false, 'never the defaults as if they were the setting');
  P.btn('Reintentar').click(); await settle(30);
  assert.ok(P.text().includes(`L${NB}1,500`));
});

test('🔴 the session cache: painted first, revalidated silently, and gone at sign-out', async () => {
  const P = await page({ cache: { status: 200, body: { ok: true, config: { min_food_cents: 180000, max_attempts: 5, enforce_all: false, enforce_rids: {} }, rollout: { stage: 'dark', canary_rids: {} }, rev: 0, updated_at: null, updated_by_name: null } } });
  await P.signIn(); await P.open();
  assert.ok(P.text().includes(`L${NB}1,500`), 'the revalidation replaced the cached figure');
  assert.ok(P.w.sessionStorage.getItem('sherpa.portal.pin.uAdmin'));
  P.d.dispatchEvent(new P.w.CustomEvent('portal:auth', { detail: { uid: null } })); await settle(20);
  assert.equal(P.w.sessionStorage.getItem('sherpa.portal.pin.uAdmin'), null, 'the admin cache never outlives its session');
});

// ── Codex #526 (round 1 REVISE): the draft is ONE frozen object, changed only by the user ─────────────────────────────────────

test('🔴 #526-1: a background refresh that finds a NEWER version while the draft is dirty shows the stale state — never a silent rebase', async () => {
  const srv = server({ node: { max_attempts: 7, version: 1 } });   // another admin already moved attempts to 7 (rev 1)
  srv.fault.get = 'hold';
  const P = await page({ srv, cache: CACHED });
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(10);   // editing the CACHED rev 0
  P.type('Umbral de comida', '2000'); await settle(5);
  srv.release(); await settle(40);
  assert.ok(P.text().includes('Alguien de Sherpa guardó antes que vos'), 'MUT:bg-stale');
  assert.equal(P.field('Umbral de comida'), null, 'the stale state shows the CURRENT version, not the old draft');
  assert.ok([...P.host().querySelectorAll('.pfig b')].some((b) => b.textContent === '7'), 'their 7 is shown');
  assert.equal(P.srv.posts.length, 0, 'nothing sent: the old base never reaches the writer');
  assert.deepEqual(unsavedList(P), [['Umbral de comida', `L${NB}1,500`, `L${NB}2,000`]], 'MUT:lost-listed');
  assert.equal(P.reg().canLeave(), false, 'MUT:lost-guard');
  P.btn('Editar').click(); await settle(10);
  assert.equal(P.field('Umbral de comida').value, '1500', 'MUT:clean-edit');
  assert.equal(P.field('Intentos').value, '7', 'their 7, from the current version');
  // a CLEAN draft is left exactly as the user had it (never touched by a refresh)
  const q = server({ node: { max_attempts: 7, version: 1 } }); q.fault.get = 'hold';
  const Q = await page({ srv: q, cache: CACHED });
  await Q.signIn(); await Q.open();
  Q.btn('Editar').click(); await settle(10);
  q.release(); await settle(40);
  assert.ok(Q.field('Intentos'), 'still editing');
  assert.equal(Q.field('Intentos').value, '5', 'the draft is the user\'s: a refresh never rewrites it');
});

test('🔴 #526-2: a definitive 409 stale is shown with ITS snapshot even when every later read fails — no second GET, never «Guardado»', async () => {
  const P = await page();
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(10);
  P.type('Umbral de comida', '2500'); await settle(5);
  await P.srv.write({ expected_rev: 0, min_food_cents: 250000 });   // another admin saves the SAME value first
  P.btn('Guardar').click(); await settle(10);
  const gets = P.n('getDeliveryPinConfig').length;
  P.srv.fault.get = 'fail';
  modalSave(P).click(); await settle(60);
  assert.ok(P.text().includes('Alguien de Sherpa guardó antes que vos'), 'MUT:409-snapshot');
  assert.equal(P.text().includes('Guardado'), false, 'a refusal is never a success');
  assert.ok(P.text().includes(`L${NB}2,500`), 'the current version, from the refusal itself');
  assert.equal(P.n('getDeliveryPinConfig').length, gets, 'no recovery read for a definitive answer');
});

test('🔴 #526-3: «Recargar» after rollout_locked keeps the draft (and the leave guard)', async () => {
  const srv = server({ node: { rollout: { stage: 'canary_ok', canary_rids: { r_cen: true } }, version: 2 } });
  const P = await page({ srv });
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(30);
  P.type('Umbral de comida', '2000'); await settle(5);
  P.btn('Guardar').click(); await settle(10);
  srv.fault.post = 'beyondStage';
  modalSave(P).click(); await settle(60);
  assert.ok(P.text().includes('Esa opción todavía no está habilitada para la prueba.'), 'premise: the real 409 rollout_locked');
  assert.equal(P.reg().canLeave(), false, 'the draft is still unsaved');
  assert.ok(P.btn('Recargar').querySelector('svg'), 'G6-d frame 3 crop: «Recargar» carries its reload icon');
  P.btn('Recargar').click(); await settle(40);
  assert.equal(P.field('Umbral de comida') && P.field('Umbral de comida').value, '2000', 'MUT:reload-keeps');
  assert.equal(P.reg().canLeave(), false);
});

test('🔴 #528-1: «Recargar» that finds a NEWER version lists what was typed — never deleted, never merged', async () => {
  const srv = server({ node: { rollout: { stage: 'canary_ok', canary_rids: { r_cen: true } }, version: 2 } });
  const P = await page({ srv });
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(30);
  P.type('Umbral de comida', '2000'); await settle(5);
  P.btn('Guardar').click(); await settle(10);
  srv.fault.post = 'beyondStage';
  modalSave(P).click(); await settle(60);
  assert.ok(P.text().includes('Esa opción todavía no está habilitada para la prueba.'), 'premise: the real 409 rollout_locked');
  await srv.write({ expected_rev: 2, max_attempts: 8 });   // another admin moves the node meanwhile
  P.btn('Recargar').click(); await settle(40);
  assert.ok(P.text().includes('Alguien de Sherpa guardó antes que vos'), 'the newer version is the stale state');
  assert.deepEqual(unsavedList(P), [['Umbral de comida', `L${NB}1,500`, `L${NB}2,000`]], 'MUT:lost-listed');
  assert.equal(P.reg().canLeave(), false, 'MUT:lost-guard');
});

test('🔴 #532-4: a 409 stale WITHOUT its node ENDS the attempt at once — nothing pending, «Volver» free — even when the re-read fails', async () => {
  const P = await page();
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(10);
  P.type('Umbral de comida', '2500'); await settle(5);
  await P.srv.write({ expected_rev: 0, min_food_cents: 300000 });
  P.btn('Guardar').click(); await settle(10);
  P.srv.fault.post = 'bareStale'; P.srv.fault.get = 'fail';
  modalSave(P).click(); await settle(60);
  assert.equal(P.mods.pin._pinState.attempt, null, 'MUT:bare-stale-ends');
  assert.equal(P.host().querySelector('.modal'), null, 'the confirm is closed');
  assert.ok(P.text().includes('Alguien de Sherpa guardó antes que vos'));
  assert.deepEqual(unsavedList(P), [['Umbral de comida', `L${NB}1,500`, `L${NB}2,500`]]);
  assert.equal(P.srv.posts.length, 1);
  P.srv.fault.get = null;
});

test('🔴 #535-1: leaving to Productos and coming back keeps the list — only «Entendido», «Descartar» or a save clear it', async () => {
  const P = await page();
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(10);
  P.type('Intentos', '7'); await settle(5);
  P.btn('Guardar').click(); await settle(10);
  P.srv.fault.post = 'afterDrop';
  modalSave(P).click(); await settle(60);
  assert.deepEqual(unsavedList(P), [['Intentos', '5', '7']], 'premise: UNPROVEN lists it');
  P.btn('Editar').click(); await settle(10);
  P.d.getElementById('navprod').click(); await settle(30);
  assert.deepEqual((P.mods.pin._pinState.lost || []).map((r) => [r.k, r.was, r.now]), [['Intentos', '5', '7']], 'MUT:lost-survives-nav (unmounted, the list stays in module state)');
  assert.equal(P.mods.shell.canLeave(), false, 'MUT:lost-reload-guard (#539: PIN unmounted, the shell\'s reload guard still holds for the list)');
  await P.open();
  assert.deepEqual(unsavedList(P), [['Intentos', '5', '7']], 'back: the list is drawn again');
  assert.equal(P.reg().canLeave(), false, 'its guard is still active');
  assert.ok(P.field('Intentos'), 'back on 7d: the form + the list, so «Descartar» can close it (never a list with no way out)');
  P.btn('Descartar').click(); await settle(5);
  P.d.getElementById('navprod').click(); await settle(30);
  assert.equal(P.mods.shell.canLeave(), true, 'control: with the list closed, nothing holds the reload');
});

test('🔴 #535-2: a LATER stale merges into the list by field — the earlier row stays, a re-typed field shows its newest value', async () => {
  const P = await page();
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(10);
  P.type('Umbral de comida', '2500'); await settle(5);
  await P.srv.write({ expected_rev: 0, max_attempts: 6 });     // someone else, rev 1
  P.btn('Guardar').click(); await settle(10);
  P.srv.fault.post = 'bareStale'; P.srv.fault.get = 'hold';    // the refusal has no node; the background read is slow
  modalSave(P).click(); await settle(60);
  assert.deepEqual(unsavedList(P), [['Umbral de comida', `L${NB}1,500`, `L${NB}2,500`]], 'premise');
  P.btn('Editar').click(); await settle(10);                    // still on rev 0 (the read has not landed)
  P.type('Intentos', '7'); await settle(5);
  P.srv.release(); await settle(40);                             // rev 1 lands under the dirty draft: a second stale
  assert.deepEqual(unsavedList(P), [['Umbral de comida', `L${NB}1,500`, `L${NB}2,500`], ['Intentos', '5', '7']], 'MUT:lost-merge');
});

test('🔴 #542: admin access revoked (403) while the list survives — nothing can ever be saved, so the draft + list end there and the reload guard is released', async () => {
  const unproven = async (P) => {
    await P.signIn(); await P.open();
    P.btn('Editar').click(); await settle(10);
    P.type('Intentos', '7'); await settle(5);
    P.btn('Guardar').click(); await settle(10);
    P.srv.fault.post = 'afterDrop';
    modalSave(P).click(); await settle(60);
    assert.deepEqual(unsavedList(P), [['Intentos', '5', '7']], 'premise: the list is up');
  };
  // the read path: leave, the admin is removed, come back → the real 403
  const P = await page();
  await unproven(P);
  P.d.getElementById('navprod').click(); await settle(30);
  await P.srv.db.ref('platform_admins/uAdmin').remove();
  await P.open(); await settle(30);
  assert.ok(P.text().includes('No tenés acceso a esta sección.'), 'premise: the REAL 403');
  assert.equal(P.reg().pending(), false, 'MUT:forbid-releases');
  assert.equal(P.mods.shell.canLeave(), true, 'the reload is free');
  // the write path: still on 7d, the admin is removed, «Guardar» → the real 403
  const Q = await page();
  await unproven(Q);
  Q.btn('Editar').click(); await settle(10);
  Q.type('Intentos', '8'); await settle(5);
  await Q.srv.db.ref('platform_admins/uAdmin').remove();
  Q.btn('Guardar').click(); await settle(10); modalSave(Q).click(); await settle(60);
  assert.ok(Q.text().includes('No tenés acceso a esta sección.'));
  assert.equal(Q.reg().pending(), false, 'MUT:forbid-post');
  assert.equal(Q.reg().canLeave(), true);
});

test('🔴 #546: a delayed 403 read over an UNRESOLVED save is terminal — the attempt ends, late callbacks are ignored, the page remounts clean', async () => {
  const srv = server(); srv.fault.get = 'hold';                 // the cached opening's revalidation is slow
  const P = await page({ srv, cache: CACHED });
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(10);
  P.type('Intentos', '7'); await settle(5);
  P.btn('Guardar').click(); await settle(10);
  const held = srv.release;                                     // the first GET is still held
  srv.fault.post = 'drop'; srv.fault.get = 'fail';              // the save loses its answer; its recovery read fails too
  modalSave(P).click(); await settle(60);
  assert.ok(P.mods.pin._pinState.attempt, 'premise: the outcome is unknown, the attempt is kept');
  await srv.db.ref('platform_admins/uAdmin').remove();
  held(); await settle(40);                                     // the slow read lands now: the REAL 403
  assert.ok(P.text().includes('No tenés acceso a esta sección.'), 'premise: forbidden');
  assert.equal(P.mods.pin._pinState.attempt, null, 'MUT:forbid-terminal');
  assert.equal(P.reg().pending(), false);
  assert.equal(P.mods.shell.canLeave(), true, 'the reload is free');
  P.d.getElementById('navprod').click(); await settle(30);
  srv.fault.get = 'hold';                                       // the remount's read is slow: whatever the session cache still holds would show now
  await P.open(); await settle(10);                             // mount() with no draft and no attempt
  assert.equal(P.host().querySelector('.pfig'), null, 'MUT:forbid-remount (the 403 deleted the session cache: never the cached figures of a revoked admin)');
  srv.release(); await settle(40);
  assert.ok(P.text().includes('No tenés acceso a esta sección.'), 'the remount reads the 403 again, never a throw');
  assert.equal(P.host().querySelector('.pfig'), null);
});

test('🔴 #532-2: «Guardado» speaks the COMMITTED snapshot the server returned, and a save ends the list', async () => {
  const P = await page();
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(10);
  P.type('Umbral de comida', '2500'); await settle(5);
  await P.srv.write({ expected_rev: 0, max_attempts: 7 });
  P.btn('Guardar').click(); await settle(10); modalSave(P).click(); await settle(60);
  assert.equal(unsavedList(P).length, 1, 'premise: stale, the list shows');
  P.btn('Editar').click(); await settle(10);
  P.type('Umbral de comida', '2500'); await settle(5);
  P.btn('Guardar').click(); await settle(10); modalSave(P).click(); await settle(60);
  assert.ok(P.text().includes(`Desde ahora, los pedidos nuevos con comida desde L${NB}2,500`), 'from the committed node');
  assert.deepEqual(unsavedList(P), [], 'a successful save ends the list');
  assert.equal(P.reg().canLeave(), true);
  assert.equal((await P.srv.node()).max_attempts, 7, 'their 7 was never reverted');
});

test('🔴 #526-4: «Guardado» adopts the COMMITTED snapshot from the POST — the new values show even when the next read fails', async () => {
  const P = await page();
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(10);
  P.type('Intentos', '7'); await settle(5);
  P.btn('Guardar').click(); await settle(10);
  P.srv.fault.get = 'fail';
  modalSave(P).click(); await settle(60);
  assert.ok(P.text().includes('Guardado'));
  assert.ok([...P.host().querySelectorAll('.pfig b')].some((b) => b.textContent === '7'), 'MUT:adopt-post');
  assert.ok(P.host().querySelector('.pupdated'), 'the audit line comes with the committed snapshot');
});

test('🔴 #526-5: «Solo en algunas sucursales» with none chosen ⇒ an inline hint and «Guardar» off', async () => {
  const P = await page({ srv: server({ node: { rollout: { stage: 'canary_ok', canary_rids: { r_cen: true } }, version: 2 } }) });
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(30);
  [...P.host().querySelectorAll('button.popt')].find((b) => b.textContent.startsWith('Solo en algunas sucursales')).click(); await settle(10);
  assert.ok(P.text().includes('Elegí al menos una sucursal.'));
  assert.equal(P.btn('Guardar').disabled, true);
});

test('🔴 #526-6: invalid text is an unsaved change — the leave guard holds', async () => {
  const P = await page();
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(10);
  P.type('Umbral de comida', '1500.5'); await settle(5);
  assert.equal(P.reg().canLeave(), false, 'MUT:raw-dirty');
});

test('🔴 #526-7: a removed-branch row keeps readable text (no opacity on it; the strike-through + «Ya no existe» say it)', () => {
  const css = readFileSync(join(DIR, 'styles.css'), 'utf8');
  const rules = [...css.matchAll(/([^{}]*\.pgone[^{}]*)\{([^}]*)\}/g)];
  assert.ok(rules.length, 'premise: the .pgone rules exist');
  for (const [, sel, body] of rules) assert.equal(/opacity/.test(body), false, `no opacity: ${sel.trim()}`);
});

test('🔴 #526-8: ONE money formatter — no portal-money.js; the PIN screen speaks the existing lempiras', () => {
  assert.equal(existsSync(join(DIR, 'portal-money.js')), false);
  for (const f of ['pin.js', 'pin-logic.js']) assert.equal(/portal-money/.test(readFileSync(join(DIR, f), 'utf8')), false, f);
});

test('🔴 G6-d phone (SBS 11-30): a refusal\'s button drops FULL WIDTH under its text at 390 px (never a squeezed text column)', () => {
  const css = readFileSync(join(DIR, 'styles.css'), 'utf8');
  const m = css.match(/@media\(max-width:600px\)\{([^@]*?\.envio\.pin \.eerr[^@]*?)\}\s*\n/);
  assert.ok(m, 'the PIN phone rule for the refusal box exists');
  assert.ok(/\.envio\.pin \.eerr\{[^}]*flex-wrap:wrap/.test(m[1]), 'the box wraps');
  assert.ok(/\.envio\.pin \.eerr \.btn\{[^}]*flex-basis:calc\(100% - 34px\)/.test(m[1]), 'the button takes the text column\'s full width');
  assert.ok(/\.envio\.pin \.eerr>div\{[^}]*flex:1 1 0/.test(m[1]), 'the text stays BESIDE its icon (the SBS caught the icon alone on its own line)');
});

test('🔴 #528-3: a read that started BEFORE a save committed never overwrites it — never an older rev than the one shown', async () => {
  const srv = server();
  srv.fault.get = 'holdOld';   // the page's revalidation reads rev 0 now and arrives after the save
  const P = await page({ srv, cache: CACHED });
  await P.signIn(); await P.open();
  P.btn('Editar').click(); await settle(10);
  P.type('Intentos', '7'); await settle(5);
  P.btn('Guardar').click(); await settle(10);
  modalSave(P).click(); await settle(40);
  assert.ok(P.text().includes('Guardado'), 'premise: the save committed (rev 1)');
  srv.release(); await settle(40);
  assert.ok([...P.host().querySelectorAll('.pfig b')].some((b) => b.textContent === '7'), 'MUT:monotonic');
  assert.equal(JSON.parse(P.w.sessionStorage.getItem('sherpa.portal.pin.uAdmin')).body.rev, 1, 'the cache keeps the committed rev');
});
