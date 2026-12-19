// PLAN-portal-team-invites T-d — «Enviar al dueño para publicar» under a REAL DOM: jsdom over the shipped index.html with the
// REAL app.js, ventas.js, shell.js and pubreq.js (auth.js stubbed; fetch stubbed per function). The manager's send (D2), its
// failure on the designed panels, the owner's banner + badge (D1) for both request states, «Revisar y publicar» / «Ver cambios»
// opening TODAY's review, and the owner's path never touching catalogRequestPublish.
// Run: node --test xpizza-portal/pubreq.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { DIR, installFetch, okJson, errJson } from './ventas-harness.mjs';
import { removeAddition } from './editor.js';
import { makeBackend } from './real-backend.mjs';

const { JSDOM, VirtualConsole } = createRequire(join(DIR, '..', 'xpizza-functions', 'package.json'))('jsdom');
const HTML = readFileSync(join(DIR, 'index.html'), 'utf8');
const OWNER_CAPS = ['catalog.read_editor', 'catalog.edit', 'catalog.publish', 'catalog.fiscal_ack', 'stats.read', 'availability.set', 'location.prep', 'location.pause', 'location.hours'];
const MGR_CAPS = ['catalog.read_editor', 'catalog.edit', 'catalog.publish', 'availability.set'];
const branch = (caps, role) => ({ rid: 'r_fx', brand_id: 'marca_f', role, state: 'member', caps, name: 'Col. Trejo', identity_version: 2,
  editable: { prep_default_min: 20 }, readonly: { active: true, radius_km: 4, hours: null, phone: '+50400000000' },
  control: { state: 'open', paused_until: null, pause_reason: null, pause_since: null }, devices: 0, last_order_today: null });
const SOURCE = { restaurant_id: 'r_fx', schema_version: 1, items: [], extras: [], structure: { schema_version: 2, item_order: [], categories: [] } };
const MENU = (over = {}) => ({ source: SOURCE, sourceUpdateTime: 'T1', activeVersionId: 'v1', usesPlatformFactura: true, publish_via_request: false, ...over });
const DIFF = { added: [], removed: [], renamed: [], changed: [{ key: 'Pepperoni', surface: 'item', field: 'price', old: 245, new: 285 }], largeChangeSet: [] };   // review.test.mjs MODEST's shape
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));

async function loadAll() {
  const tag = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const auth = join(DIR, `__pubreq-auth-stub.${tag}.mjs`);
  writeFileSync(auth, 'export const token = async () => "TK-pr";\nexport const login = async () => {};\nexport const logout = async () => {};\nexport const authErrorMessage = () => "";\n');
  const tmp = (n) => join(DIR, `__pubreq-under-test.${n}.${tag}.mjs`);
  const url = (n) => `./__pubreq-under-test.${n}.${tag}.mjs`;
  const files = [auth];
  const mods = {};
  try {
    for (const name of ['app', 'ventas', 'shell', 'pubreq']) {
      const src = readFileSync(join(DIR, `${name}.js`), 'utf8')
        .replace(/from '\.\/auth\.js'/g, `from './__pubreq-auth-stub.${tag}.mjs'`)
        .replace(/from '\.\/app\.js'/g, `from '${url('app')}'`)
        .replace(/from '\.\/shell\.js'/g, `from '${url('shell')}'`);
      writeFileSync(tmp(name), src); files.push(tmp(name));
      mods[name] = await import(pathToFileURL(tmp(name)).href);
    }
    return mods;
  } finally { for (const f of files) { try { unlinkSync(f); } catch (_) { /* best effort */ } } }
}

async function page({ caps = OWNER_CAPS, role = 'owner', menu = MENU(), on = {}, branchOver = {}, uid = null } = {}) {
  // every exception thrown inside a DOM event handler is recorded (jsdom otherwise only logs it), so a flow that dies in a
  // handler can be asserted on instead of passing silently
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (e) => errors.push(e && e.message ? e.message : String(e)));
  const dom = new JSDOM(HTML, { url: 'https://portal.test/', pretendToBeVisual: true, virtualConsole });
  const w = dom.window;
  w.scrollTo = () => {};
  globalThis.CSS = { escape: (s) => String(s) };   // jsdom has no CSS.escape — the same stand-in ventas-harness.mjs installs
  for (const k of ['window', 'document', 'CustomEvent', 'Event', 'HTMLElement', 'Node', 'MutationObserver', 'sessionStorage', 'localStorage']) {
    Object.defineProperty(globalThis, k, { value: k === 'window' ? w : w[k], configurable: true, writable: true });
  }
  globalThis.__branchesDirect = true;
  const b0 = { ...branch(caps, role), ...branchOver };
  const e1 = { brands: [{ brand_id: b0.brand_id, name: 'Pizzería Del Valle' }], branches: [b0], membership_writes_enabled: true };
  const calls = installFetch((fn) => {
    const last = calls[calls.length - 1];
    if (on[fn]) return on[fn](last && last.body, last);   // + the whole recorded request (the real-world cells forward it)
    if (fn === 'getMyBranches') return okJson(e1);
    if (fn === 'getEditableCatalog') return okJson(menu);
    if (fn === 'getBranchAvailability') return okJson({ branches: [] });
    if (fn === 'editCatalog') return okJson({ diff: DIFF, token: 'ET-1', source: SOURCE, updateTime: 'T2' });
    if (fn === 'catalogRequestPublish') return okJson({ ok: true, counts: { changed: 1, added: 0, removed: 0, large: 0 } });
    return errJson(404, { error: 'not_found' });
  });
  const mods = await loadAll();
  const d = w.document;
  d.dispatchEvent(new w.CustomEvent('portal:auth', { detail: { uid: uid || (role === 'owner' ? 'uOwnerPR1' : 'uMgrPR01') } }));
  d.dispatchEvent(new w.CustomEvent('portal:signed-in'));
  await settle(60);
  const n = (fn) => calls.filter((c) => c.fn === fn);
  const badge = () => { const b = d.querySelector('#navprod [data-navbadge="1"]'); return b && !b.classList.contains('hidden') ? b.textContent : null; };
  return { w, d, mods, calls, n, badge, errors, banner: () => d.getElementById('pubreq') };
}

test('D2 manager (server publish_via_request): «Enviar al dueño para publicar» + the note; editCatalog → catalogRequestPublish with ITS token; toast; never publishEdited', async () => {
  const p = await page({ caps: MGR_CAPS, role: 'manager', menu: MENU({ publish_via_request: true }) });
  const rev = p.d.getElementById('review');
  assert.equal(rev.textContent, 'Enviar al dueño para publicar');
  assert.ok(p.d.getElementById('rbtxt').textContent.endsWith(' · el dueño confirma y publica'), 'G7a A1 (owner 12-13): no fiscal words');
  rev.click(); await settle();
  assert.equal(p.n('editCatalog').length, 1, 'the draft is saved exactly as today');
  assert.deepEqual(p.n('catalogRequestPublish').map((c) => c.body), [{ restaurantId: 'r_fx', token: 'ET-1' }], 'the request carries the token THAT save returned');
  assert.equal(p.n('publishEdited').length, 0, '🔴 a manager on a factura brand never publishes');
  assert.ok(!p.d.getElementById('scrim').classList.contains('show'), 'no review / attestation panel');
  assert.equal(p.d.getElementById('opstoast').textContent, 'Enviado al dueño para publicar');
  assert.ok(!rev.disabled, 'the lock is handed back after the send');
});

test('D2 a new product sent to the owner stays a saved, unpublished addition — still marked new and still removable (the review flow\'s bookkeeping)', async () => {
  const canon = { ...SOURCE, items: [{ key: 'Pizza Nueva', price: 420, display: { id: 2, cat: 'c', name: 'Pizza Nueva', price: 420 } }],
    structure: { schema_version: 2, item_order: ['Pizza Nueva'], categories: [{ id: 'c', name: 'Pizzas' }] } };
  const p = await page({ caps: MGR_CAPS, role: 'manager', menu: MENU({ publish_via_request: true }),
    on: { editCatalog: () => okJson({ token: 'ET-2', updateTime: 'T2', source: canon,
      diff: { added: [{ surface: 'item', key: 'Pizza Nueva', price: 420 }], removed: [], renamed: [], changed: [], largeChangeSet: [] } }) } });
  p.d.getElementById('review').click(); await settle();
  assert.equal(p.n('catalogRequestPublish').length, 1, 'premise: sent');
  const app = p.mods.app;
  assert.ok(app.state.additionKeys.has('Pizza Nueva'), '🔴 the sent product is still known as an unpublished addition');
  removeAddition(app.state.draft, 'Pizza Nueva', app.state.additionKeys);   // what the drawer\'s «Quitar» runs
  assert.ok(!app.state.draft.state.items.some((i) => i.key === 'Pizza Nueva'), '...so it can still be removed before the owner publishes');
});

test('D2 failure: a refused request lands on the designed panel (outcomeFor), no toast, the lock released', async () => {
  const p = await page({ caps: MGR_CAPS, role: 'manager', menu: MENU({ publish_via_request: true }),
    on: { catalogRequestPublish: () => errJson(409, { error: 'edit_superseded' }) } });
  p.d.getElementById('review').click(); await settle();
  assert.ok(p.d.getElementById('scrim').classList.contains('show') && p.d.getElementById('mbody').textContent.trim().length > 0, 'a designed panel');
  assert.notEqual(p.d.getElementById('opstoast').textContent, 'Enviado al dueño para publicar');
  assert.equal(p.n('publishEdited').length, 0);
});

test('D3 / owner: without publish_via_request the CTA is today\'s «Revisar y publicar», and it never calls catalogRequestPublish', async () => {
  const p = await page();
  const rev = p.d.getElementById('review');
  assert.equal(rev.textContent, 'Revisar y publicar', 'the owner keeps today\'s CTA');
  assert.ok(!p.d.getElementById('rbtxt').textContent.includes('el dueño confirma'), 'and today\'s bar text');
  rev.click(); await settle();
  assert.equal(p.n('catalogRequestPublish').length, 0);
  assert.equal(p.n('editCatalog').length, 1);
  assert.ok(p.d.getElementById('scrim').classList.contains('show'), 'today\'s review panel opens');
});

test('D1 owner, fresh: «{name} envió N cambios para publicar · hace …», badge «1»; «Revisar y publicar» and «Ver cambios» open today\'s review', async () => {
  const req = { state: 'fresh', by_name: 'Dania Reyes', at: Date.now() - 12 * 60e3, counts: { changed: 2, added: 1, removed: 0, large: 0 } };
  const p = await page({ menu: MENU({ publish_request: req }) });
  const b = p.banner();
  assert.ok(!b.classList.contains('hidden'));
  assert.equal(b.querySelector('.pbt').textContent, 'Dania Reyes envió 3 cambios para publicar · hace 12 min');
  assert.equal(p.badge(), '1', 'the Productos badge');
  const [ver, rev] = [...b.querySelectorAll('button')];
  assert.deepEqual([ver.textContent, rev.textContent], ['Ver cambios', 'Revisar y publicar']);
  rev.click(); await settle();
  assert.ok(p.d.getElementById('scrim').classList.contains('show') && p.n('editCatalog').length === 1, '«Revisar y publicar» → today\'s review');
  assert.equal(p.n('catalogRequestPublish').length, 0);
  const q = await page({ menu: MENU({ publish_request: req }) });
  q.banner().querySelector('button').click(); await settle();
  assert.ok(q.d.getElementById('scrim').classList.contains('show') && q.n('editCatalog').length === 1, '«Ver cambios» → the same review panel');
});

test('D1 owner, draft_changed: «El borrador cambió desde que {name} lo envió», no badge; none → no banner, no badge; a sign-out clears both', async () => {
  const p = await page({ menu: MENU({ publish_request: { state: 'draft_changed', by_name: 'Dania Reyes', at: Date.now(), counts: {} } }) });
  assert.equal(p.banner().querySelector('.pbt').textContent, 'El borrador cambió desde que Dania Reyes lo envió');
  assert.ok(p.banner().querySelector('.pbis'), 'the stale icon');
  assert.equal(p.badge(), null, 'a stale request is not a «1»');
  const none = await page();
  assert.ok(none.banner().classList.contains('hidden') && none.badge() === null);
  const s = await page({ menu: MENU({ publish_request: { state: 'fresh', by_name: 'Dania Reyes', at: Date.now(), counts: { changed: 1 } } }) });
  assert.equal(s.badge(), '1');
  s.d.dispatchEvent(new s.w.CustomEvent('portal:auth', { detail: { uid: null } })); await settle();
  assert.ok(s.banner().classList.contains('hidden') && s.banner().textContent === '' && s.badge() === null, 'gone on sign-out');
});

test('D1 owner: publishing through TODAY\'s review (fiscal ack → publishEdited) retires the badge and the banner on the post-publish reload', async () => {
  let loads = 0;
  const fresh = { state: 'fresh', by_name: 'Dania Reyes', at: Date.now(), counts: { changed: 1 } };
  const p = await page({ on: {
    getEditableCatalog: () => { loads += 1; return okJson(MENU(loads === 1 ? { publish_request: fresh } : {})); },
    publishEdited: () => okJson({ ok: true, versionId: 'v2', changedProducts: 1 }),
  } });
  assert.equal(p.badge(), '1');
  p.banner().querySelectorAll('button')[1].click(); await settle();
  for (const cb of p.d.getElementById('mbody').querySelectorAll('input[type="checkbox"]')) { cb.checked = true; cb.dispatchEvent(new p.w.Event('change', { bubbles: true })); cb.dispatchEvent(new p.w.Event('input', { bubbles: true })); }
  await settle();
  const pub = p.d.getElementById('pubbtn');
  assert.ok(!pub.disabled, 'non-vacuity: the fiscal acknowledgement enabled the publish');
  pub.click(); await settle(80);
  assert.equal(p.n('publishEdited').length, 1, 'the owner publishes through the unchanged path');
  assert.ok(loads >= 2, 'the post-publish reload ran');
  assert.equal(p.badge(), null, 'the badge is retired by the publish');
  assert.ok(p.banner().classList.contains('hidden'), 'and the banner');
});

// ── train-3 Codex follow-up: a refused save's FIELD state must never take the global `.err` message block's display:none ──
// The real flow (add a product → editCatalog refuses name_taken → «Corregir el nombre» reopens the drawer) under the REAL
// styles.css: the named field and its message stay rendered (the field state is `.invalid`, not the hidden `.err` block).
test('drawer: a refused save marks the named field INVALID and keeps it visible (never the global .err display:none)', async () => {
  const src = { restaurant_id: 'r_fx', schema_version: 1, items: [{ key: 'Pepperoni', price: 245, display: { id: 1, cat: 'c', name: 'Pepperoni', price: 245 } }], extras: [],
    structure: { schema_version: 2, item_order: ['Pepperoni'], categories: [{ id: 'c', name: 'Pizzas' }] } };
  const p = await page({ menu: MENU({ source: src, usesPlatformFactura: false, renderedCategories: ['c'] }), on: {
    editCatalog: (b) => errJson(409, { error: 'name_taken', ref: b.source.items.find((i) => i.ref).ref, field: 'name' }) } });
  const css = p.d.createElement('style'); css.textContent = readFileSync(join(DIR, 'styles.css'), 'utf8'); p.d.head.append(css);
  p.d.querySelector('.addrow').click(); await settle();
  const ins = [...p.d.getElementById('drawer').querySelectorAll('input')];
  const set = (label, v) => { const i = ins.find((x) => x.getAttribute('aria-label') === label); i.value = v; i.dispatchEvent(new p.w.Event('input')); };
  set('Nombre', 'Pepperoni'); set('Precio', '420');
  p.d.getElementById('review').click(); await settle();
  const fix = [...p.d.querySelectorAll('#mbody button, #revFoot button')].find((b) => b.textContent === 'Corregir el nombre');
  assert.ok(fix, 'premise: the designed name_taken panel');
  fix.click(); await settle();
  const f = [...p.d.querySelectorAll('#drawer .fld')].find((x) => x.querySelector('.ferr'));
  assert.ok(f && f.textContent.includes('Nombre'), 'premise: the Nombre field carries the message');
  assert.ok(f.classList.contains('invalid') && !f.classList.contains('err'), 'the field state is .invalid');
  assert.notEqual(p.w.getComputedStyle(f).display, 'none', '🔴 the invalid field (and its message) stays rendered');
  assert.deepEqual(p.errors, [], 'the whole flow ran without an uncaught handler error');
});


// G7a A1 copy (OWNER-APPROVED 2026-12-13, advisor relay): a manager who SENDS (publish_via_request) never publishes, so the two
// held-section notices tell him to send to the owner; the owner's two lines stay exactly as approved (MOCKUP-portal-photos-held-state).
const HELD_SRC = { restaurant_id: 'r_fx', schema_version: 1, extras: [],
  items: [{ key: 'k_uno', price: 100, display: { id: 'k_uno', cat: 'uno', name: 'Plato Uno', price: 100 } }],
  structure: { schema_version: 2, item_order: ['k_uno'], categories: [{ id: 'uno', name: 'Primera' }] } };
const OWNER_NOTE = {
  renames: 'Hay un cambio de nombre esperando publicarse. Publicalo o descartalo para seguir editando precios, fotos o agregando productos.',
  others: 'Hay cambios sin publicar. Un cambio de nombre se publica solo: publicá o descartá esos cambios primero.' };
const MGR_NOTE = {
  renames: 'Hay un cambio de nombre esperando publicarse. Envialo al dueño o descartalo para seguir editando precios, fotos o agregando productos.',
  others: 'Hay cambios sin publicar. Un cambio de nombre se publica solo: enviá esos cambios al dueño o descartalos primero.' };
const SAVED = { renames: { pendingRenames: [{ id: 'uno', from: 'Clásicas', to: 'Primera' }] }, others: { pendingOther: true } };
const heldNote = (d) => { const n = d.querySelector('#detail > .secnote span'); return n ? n.textContent : null; };
for (const kind of ['renames', 'others']) {
  test(`G7a copy — a SAVED ${kind === 'renames' ? 'section name' : 'non-name change'}: the manager who sends reads «enviá … al dueño»; the owner keeps the approved line`, async () => {
    const mgr = await page({ caps: MGR_CAPS, role: 'manager', menu: MENU({ source: HELD_SRC, publish_via_request: true, ...SAVED[kind] }) });
    assert.equal(mgr.d.getElementById('review').textContent, 'Enviar al dueño para publicar', 'premise: this manager sends');
    assert.equal(heldNote(mgr.d), MGR_NOTE[kind]);
    const own = await page({ menu: MENU({ source: HELD_SRC, ...SAVED[kind] }) });
    assert.equal(own.d.getElementById('review').textContent, 'Revisar y publicar', 'premise: the owner publishes');
    assert.equal(heldNote(own.d), OWNER_NOTE[kind]);
  });
}

test('G7a copy — the sending manager\'s bar note is «· el dueño confirma y publica», with no fiscal words, at every brand', async () => {
  for (const usesPlatformFactura of [true, false]) {
    const p = await page({ caps: MGR_CAPS, role: 'manager', menu: MENU({ publish_via_request: true, usesPlatformFactura }) });
    const t = p.d.getElementById('rbtxt').textContent;
    assert.ok(t.endsWith(' · el dueño confirma y publica'), `${usesPlatformFactura}: ${t}`);
    assert.ok(!t.includes('fiscal'), 'no fiscal words');
  }
});

// G7a A1 line 3 (OWNER-APPROVED 2026-12-13, «… o lo descarte»): the sending manager's rename is WITH the owner — the server's
// G7a line 3 — REAL WORLD (Codex #850-2, rule 29): the editable read, the save and «Enviar al dueño» run through 5f's real cores
// (real-backend.mjs, manager world: getEditableCatalogCore → publish_via_request / publish_request_sent, editCatalogCore, and the
// catalogRequestPublish route → requestPublishCore) over ONE store that persists across page loads; the shell's branch caps are the
// real resolveAccess answer. A failure is planted only in the store read (the real core then answers its own 503 / omission).
const MGR_SENT = 'Tu cambio de nombre está con el dueño. Cuando lo publique o lo descarte, podés seguir editando precios, fotos o agregando productos.';
const FREQ = createRequire(join(DIR, '..', 'xpizza-functions', 'package.json'));
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'x'.repeat(32);   // the test signing key, as structure-s3.test.mjs:15
const RW_RID = 'la_musa';
async function realWorld() {
  const B = await makeBackend(FREQ, RW_RID, { manager: true });
  const M = FREQ('./access/membership');
  const capsOf = async (who) => { const a = await M.resolveAccess({ db: B.rtdb }, { uid: B.uidOf(who), token: {} }, RW_RID); assert.ok(a && a.ok, `premise: ${who} resolves`); return M.CAP_NAMES.filter((c) => M.can(a, c)); };
  const fwd = async (_b, c) => {
    const r = await B.fetch(c.url, { method: c.body === undefined ? 'GET' : 'POST', headers: { Authorization: c.auth }, ...(c.body === undefined ? {} : { body: JSON.stringify(c.body) }) });
    const body = await r.json();
    return r.ok ? okJson(body) : errJson(r.status, body);
  };
  const open = async (who = 'manager') => {
    B.as(who);
    const caps = await capsOf(who);
    const p = await page({ caps, role: who, uid: B.uidOf(who), branchOver: { rid: RW_RID, brand_id: RW_RID },
      on: { getEditableCatalog: fwd, editCatalog: fwd, catalogRequestPublish: fwd } });
    await settle(60);
    return p;
  };
  return { B, open };
}
// the approved rename's entry: with sections ON (B12b frames 4a / 5, which the REAL read now states) it lives in the header's «Más acciones»
// menu; with sections off, the «Cambiar nombre» button beside the title. The page's own state picks the path (asm21: B12b × G7a)
const rename = async (p, v) => {
  if (p.mods.app.state.sections === true) {
    p.d.querySelector('#detail .dhead button.mk-hmore').click(); await settle(5);
    [...p.d.querySelectorAll('.mk-pop[role="menu"] .mk-popi')].find((b) => b.textContent === 'Cambiar nombre').click(); await settle();
  } else { p.d.querySelector('#detail .secren').click(); await settle(); }
  const input = p.d.querySelector('#detail .secin');
  input.value = v; input.dispatchEvent(new p.w.Event('input'));
  [...p.d.querySelectorAll('#detail button')].find((b) => b.textContent.trim() === 'Guardar').click(); await settle();
};
const send = async (p) => { p.d.getElementById('review').click(); await settle(120); };

test('G7a line 3 [REAL] — the read states the manager SENDS: «Enviar al dueño para publicar», publish_request_sent false before any send', async () => {
  const W = await realWorld();
  const p = await W.open();
  assert.equal(p.mods.app.state.publishViaRequest, true, 'premise: the real read says this caller sends');
  assert.equal(p.mods.app.state.requestSent, false, 'nothing sent yet (the real read states false)');
  assert.equal(p.d.getElementById('review').textContent, 'Enviar al dueño para publicar');
});

test('G7a line 3 [REAL] — a rename SENT in this session says «está con el dueño» at once, and again after a reload (the server\'s publish_request_sent)', async () => {
  const W = await realWorld();
  const p = await W.open();
  await rename(p, 'Primera de la casa');
  await send(p);
  assert.equal(p.n('catalogRequestPublish').length, 1, 'premise: sent');
  assert.equal(W.B.calls.filter((c) => c.fn === 'catalogRequestPublish').length, 1, 'premise: the real request core answered');
  assert.equal(heldNote(p.d), MGR_SENT);
  const q = await W.open();
  assert.equal(q.mods.app.state.requestSent, true, 'premise: the real read says the request for THIS draft is fresh');
  assert.equal(heldNote(q.d), MGR_SENT);
});

test('G7a line 3 [REAL] — saved but the request FAILED (the real core\'s 503): «Envialo al dueño», now and after a reload', async () => {
  const W = await realWorld();
  const p = await W.open();
  await rename(p, 'Primera de la casa');
  W.B.failNextRequest();
  await send(p);
  assert.equal(heldNote(p.d), MGR_NOTE.renames);
  const q = await W.open();
  assert.equal(q.mods.app.state.requestSent, false, 'premise: the real read says not sent');
  assert.equal(heldNote(q.d), MGR_NOTE.renames);
});

test('G7a line 3 [REAL] (Codex #850-1) — sent, renamed again, saved, request FAILED, local edit discarded: «Envialo al dueño», never line 3', async () => {
  const W = await realWorld();
  const p = await W.open();
  await rename(p, 'Primera de la casa');
  await send(p);
  assert.equal(heldNote(p.d), MGR_SENT, 'premise: the first rename is with the owner');
  await rename(p, 'Otra primera');
  W.B.failNextRequest();
  await send(p);
  assert.equal(W.B.calls.filter((c) => c.fn === 'catalogRequestPublish').length, 2, 'premise: the second request reached the real core (and failed there)');
  const scrim = p.d.getElementById('scrim'); scrim.classList.remove('show');
  p.d.getElementById('discard').click(); await settle();
  assert.equal(heldNote(p.d), MGR_NOTE.renames, '🔴 the saved second draft was never sent: not «está con el dueño»');
  const q = await W.open();
  assert.equal(q.mods.app.state.requestSent, false, 'the server agrees: no fresh request names the saved draft');
  assert.equal(heldNote(q.d), MGR_NOTE.renames);
});

test('G7a line 3 [REAL] — renaming again after the send (unsaved) changes the draft: back to «Envialo al dueño»', async () => {
  const W = await realWorld();
  const p = await W.open();
  await rename(p, 'Primera de la casa');
  await send(p);
  assert.equal(heldNote(p.d), MGR_SENT, 'premise: with the owner');
  await rename(p, 'Otra primera');
  assert.equal(heldNote(p.d), MGR_NOTE.renames);
});

test('G7a line 3 [REAL] — the sent-read fails on reload (the real core OMITS publish_request_sent = unknown): «Envialo al dueño», never claimed', async () => {
  const W = await realWorld();
  const p = await W.open();
  await rename(p, 'Primera de la casa');
  await send(p);
  W.B.failNextSentRead();
  const q = await W.open();
  assert.equal(q.mods.app.state.requestSent, false, 'unknown is never «sent»');
  assert.equal(heldNote(q.d), MGR_NOTE.renames);
});

test('G7a line 3 [REAL] — the OWNER, with the manager\'s fresh request on the same store, reads the owner\'s line (never line 3)', async () => {
  const W = await realWorld();
  const p = await W.open();
  await rename(p, 'Primera de la casa');
  await send(p);
  assert.equal(heldNote(p.d), MGR_SENT, 'premise: the manager\'s request is fresh');
  const o = await W.open('owner');
  assert.equal(o.mods.app.state.publishViaRequest, false, 'premise: the owner publishes');
  assert.equal(heldNote(o.d), OWNER_NOTE.renames);
});
