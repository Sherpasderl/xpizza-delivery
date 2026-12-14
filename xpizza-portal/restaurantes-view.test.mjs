// «Restaurantes» (G6-a; mockup QQRBFoS9 v5) — the PAGE over the shipped index.html with the REAL app.js, ventas.js, shell.js and
// restaurantes.js. ⚠ [PROVISIONAL]: the server is restaurantes-contract-fake.mjs (5f's admin cores are not built yet). Every cell here is
// RE-PINNED to 5f's REAL handlers (S1 / S4 / S5) before any slot, final 31b proof or Codex (advisor 12-02). The invite mailer is a stub
// (invite-mail.js calls Firebase); it records what the page asked it to send.
// Run: node --test xpizza-portal/restaurantes-view.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { DIR, installFetch, okJson, settle } from './ventas-harness.mjs';
import { makeContractFake } from './restaurantes-contract-fake.mjs';
import { realWorld } from './restaurantes-s1-world.mjs';
import * as S1 from './restaurantes-s1-world.mjs';   // Codex #862-1: the shim's ordered query (_sdkOrdered)
import { dateText } from './restaurantes-logic.js';   // the view's own date formatter (Codex #851-4: the full «Publicado · …» line)

const { JSDOM } = createRequire(join(DIR, '..', 'xpizza-functions', 'package.json'))('jsdom');
const HTML = readFileSync(join(DIR, 'index.html'), 'utf8');
const NB = ' ';
const E1 = { brands: [{ brand_id: 'marca_e', name: 'Pizzería Del Valle' }], branches: [], membership_writes_enabled: false, platform_admin: true };
const OWNER_EMAIL = 'duena@ejemplo.test';

// ── the server: the PROVISIONAL contract fake + a transport layer that can fail before / after the server acts ───────────────────
// `real` (advisor 12-03 re-pin): a realWorld() — the S1 reads it serves (adminListBrands, adminGetBrand) answer from 5f's REAL endpoint;
// everything S2+ stays on the provisional fake. A cell that mixes a fake WRITE with a real READ would read two worlds, so none does.
function server(setup, { real = null } = {}) {
  const f = makeContractFake();
  if (setup) setup(f.seed);
  const srv = { f, fault: {}, uid: null, real, token: 'TK-test' };
  const callAny = async (fn, params, body) => (real && real.FNS.includes(fn) ? real.call(fn, body || {}, srv.token) : f.call(fn, { params, body: body || {} }));
  srv.handle = async (fn, params, body) => {
    const fault = srv.fault[fn]; if (fault && fault.length) { const x = fault.shift();
      if (typeof x === 'function') await x();   // a held request: it reaches the server when the cell opens the gate
      else if (x && typeof x === 'object') return { ok: false, status: x.status, json: async () => x.body, text: async () => JSON.stringify(x.body), headers: { get: () => null } };   // a server answer, as sent
      if (x === 'drop') throw new TypeError('Failed to fetch'); if (x === 'void') return { ok: false, status: 503, json: async () => ({ error: 'audit_voided' }), text: async () => '', headers: { get: () => null } };
      if (x === 'afterDrop') { await callAny(fn, params, body); throw new TypeError('Failed to fetch'); } }
    const r = await callAny(fn, params, body);
    if (!r) return null;
    return r.status === 200 ? okJson(r.body) : { ok: false, status: r.status, json: async () => r.body, text: async () => JSON.stringify(r.body), headers: { get: () => null } };
  };
  return srv;
}

async function loadAll({ live = true } = {}) {
  const tag = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const auth = join(DIR, `__rs-auth-stub.${tag}.mjs`), mail = join(DIR, `__rs-mail-stub.${tag}.mjs`);
  writeFileSync(auth, 'export const token = async () => "TK-test";\nexport const login = async () => {};\nexport const logout = async () => {};\nexport const watchAuth = () => {};\nexport const authErrorMessage = () => "";\n');
  writeFileSync(mail, 'export const inviteUrl = () => "";\nexport async function sendInviteLink(email, inviteId) { (globalThis.__mail ||= []).push({ email, inviteId }); if (globalThis.__mailFail) throw new Error("send failed"); }\n');
  const tmp = (n) => join(DIR, `__rs-under-test.${n}.${tag}.mjs`), url = (n) => `./__rs-under-test.${n}.${tag}.mjs`;
  const files = [auth, mail], mods = {};
  try {
    for (const name of ['app', 'ventas', 'shell', 'restaurantes']) {
      let src = readFileSync(join(DIR, `${name}.js`), 'utf8')
        .replace(/from '\.\/auth\.js'/g, `from './__rs-auth-stub.${tag}.mjs'`)
        .replace(/from '\.\/invite-mail\.js'/g, `from './__rs-mail-stub.${tag}.mjs'`)
        .replace(/from '\.\/app\.js'/g, `from '${url('app')}'`)
        .replace(/from '\.\/shell\.js'/g, `from '${url('shell')}'`);
      if (name === 'restaurantes' && live) { assert.ok(src.includes('export const RESTAURANTES_LIVE = false;'), 'premise: shipped dark'); src = src.replace('export const RESTAURANTES_LIVE = false;', 'export const RESTAURANTES_LIVE = true;'); }
      writeFileSync(tmp(name), src); files.push(tmp(name));
      mods[name] = await import(pathToFileURL(tmp(name)).href);
    }
    return mods;
  } finally { for (const x of files) { try { unlinkSync(x); } catch (_) { /* best effort */ } } }
}
let lastPage = null;
async function page({ srv = server(), e1 = E1, live = true, uid = 'uAdmin' } = {}) {
  if (lastPage) { try { lastPage.d.dispatchEvent(new lastPage.w.CustomEvent('portal:auth', { detail: { uid: null } })); } catch (_) { /* gone */ } lastPage = null; }
  globalThis.__mail = []; globalThis.__mailFail = false;
  const dom = new JSDOM(HTML, { url: 'https://portal.sherpa.test/', pretendToBeVisual: true });
  const w = dom.window; w.scrollTo = () => {};
  for (const k of ['window', 'document', 'CustomEvent', 'Event', 'HTMLElement', 'Node', 'MutationObserver', 'sessionStorage', 'localStorage']) Object.defineProperty(globalThis, k, { value: k === 'window' ? w : w[k], configurable: true, writable: true });
  globalThis.__branchesDirect = true;
  const calls = installFetch(async (fn, params) => {
    if (fn === 'getMyBranches') return okJson(e1);
    if (fn === 'getBranchAvailability') return okJson({ branches: [] });
    const last = calls[calls.length - 1];
    const r = await srv.handle(fn, params, last && last.body);
    return r || { ok: false, status: 404, json: async () => ({ error: 'not_found' }), text: async () => '', headers: { get: () => null } };
  });
  const mods = await loadAll({ live });
  const d = w.document;
  const reg = () => mods.shell._registered.find((r) => r.id === 'restaurantes');
  const host = () => reg().main;
  const text = () => host().textContent.replace(/[ \t\n\r\f]+/g, ' ');
  const btns = (label) => [...host().querySelectorAll('button')].filter((b) => b.textContent.trim() === label);
  const btn = (label) => btns(label)[0];
  const n = (fn) => calls.filter((c) => c.fn === fn);
  const setVal = (sel, v, ev = 'input') => { const i = host().querySelector(sel); assert.ok(i, `input ${sel}`); i.value = v; i.dispatchEvent(new w.Event(ev)); };
  const signIn = async () => { srv.f.seed.as(uid); d.dispatchEvent(new w.CustomEvent('portal:auth', { detail: { uid } })); d.dispatchEvent(new w.CustomEvent('portal:signed-in')); await settle(40); };
  const open = async () => { reg().nav.click(); await settle(30); };
  const P = { w, d, mods, srv, calls, reg, host, text, btn, btns, n, setVal, signIn, open, state: () => mods.restaurantes._restaurantesState };
  lastPage = P; return P;
}
const seedThree = (s) => {
  s.brand({ id: 'pdv', name: 'Pizzería Del Valle', branches: [{ rid: 'pdv_c', name: 'Centro', lifecycle: 'staged' }, { rid: 'pdv_t', name: 'Col. Trejo', lifecycle: 'draft' }], owners: 2, managers: 1,
    ready_summary: { unmet: 2, rid: 'pdv_c', branch_name: 'Centro', top_hint: 'identity_hours' }, invite: { name: 'Ana Reyes', email: OWNER_EMAIL, status: 'sent', sent_at: Date.UTC(2026, 11, 1, 22, 5) } });
  s.brand({ id: 'cm', name: 'Casa Mía', activation: 'on', ever_activated: true, branches: [{ rid: 'cm_l', name: 'Lomas del Guijarro', lifecycle: 'active' }], owners: 1, ready_summary: { unmet: 0, rid: 'cm_l', branch_name: 'Lomas del Guijarro', top_hint: null } });
  s.brand({ id: 'bv', name: 'Brasas del Valle', branches: [{ rid: 'bv_c', name: 'Centro', lifecycle: 'draft' }], owners: 0 });
};
async function fillCreate(P, { name = 'Pizzería Nueva', email = OWNER_EMAIL } = {}) {
  P.btn('Crear restaurante').click(); await settle(5);
  P.setVal('#rs-name', name); P.btn('Continuar').click(); await settle(5);
  P.setVal('#rs-bname', 'Centro'); P.setVal('#rs-phone', '9500 0100');
  for (const [, day] of [['mon', 'Lun'], ['tue', 'Mar'], ['wed', 'Mié'], ['thu', 'Jue'], ['fri', 'Vie'], ['sat', 'Sáb'], ['sun', 'Dom']]) {
    P.setVal(`input[aria-label="${day} abre"]`, '11:00', 'change'); await settle(1);
    P.setVal(`input[aria-label="${day} cierra"]`, '21:00', 'change'); await settle(1);
  }
  P.btn('Continuar').click(); await settle(5);
  P.setVal('#rs-oname', 'Ana Reyes'); P.setVal('#rs-email', email); P.btn('Continuar').click(); await settle(5);
}

// ── cells ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('🔴 DARK: as shipped (RESTAURANTES_LIVE false) the nav entry never shows, even for a platform admin', async () => {
  const P = await page({ live: false });
  await P.signIn();
  assert.equal(P.reg().nav.classList.contains('hidden'), true);
  assert.equal(P.n('adminListBrands').length, 0, 'nothing is ever requested while dark');
});

test('[PROVISIONAL] frame 1: one line per brand — chip, branch count, the summary hint; the legend; ONE «Crear restaurante»', async () => {
  const P = await page({ srv: server(seedThree) });
  await P.signIn(); await P.open();
  const rows = [...P.host().querySelectorAll('.rs-q')].map((q) => [q.querySelector('.rs-who').textContent, q.querySelector('.rs-chip').textContent, q.querySelector('.rs-n').textContent, q.querySelector('.rs-hint').textContent]);
  assert.deepEqual(rows, [['Pizzería Del Valle', 'Por activar', `2${NB}sucursales`, 'Faltan 2 puntos en Centro'], ['Casa Mía', 'Activo', `1${NB}sucursal`, 'Recibe pedidos en Lomas del Guijarro'],
    ['Brasas del Valle', 'Borrador', `1${NB}sucursal`, 'El dueño aún no aceptó la invitación']]);
  assert.ok(P.text().includes('3 restaurantes'));
  assert.equal(P.btns('Crear restaurante').length, 1);
  assert.ok(P.host().querySelector('.rs-legend'));
  const lg = P.host().querySelector('.rs-legend');
  assert.deepEqual([...lg.querySelectorAll('b')].map((b) => b.textContent), ['Borrador', 'Por activar', 'Activo', 'Desactivado'], 'the four state names are bold, as frame 1 draws them (SBS 12-04)');
  assert.equal(lg.textContent, 'Estados: Borrador recién creado, Sherpa lo está configurando · Por activar tiene sucursal y dueño, falta completar la lista · Activo recibe pedidos · Desactivado dejó de recibir pedidos; se puede activar de nuevo.');
  assert.equal(P.n('adminListBrands').length, 1, 'ONE summary call; nothing per row');
});

test('[PROVISIONAL] a record 5f\'s validator refuses: a plain row — the brand id, no chip, «Registro con errores», not clickable (advisor 12-02)', async () => {
  const P = await page({ srv: server((s) => { seedThree(s); s.brand({ id: 'roto_1', name: 'x', invalid: true }); }) });
  await P.signIn(); await P.open();
  const bad = P.host().querySelector('.rs-q.invalid');
  assert.ok(bad, 'the row is listed');
  assert.equal(bad.tagName, 'DIV', 'not a button: nothing to open');
  assert.equal(bad.querySelector('.rs-who').textContent, 'roto_1');
  assert.equal(bad.querySelector('.rs-chip'), null);
  assert.equal(bad.querySelector('.rs-hint').textContent, 'Registro con errores');
  assert.ok(P.text().includes('4 restaurantes'));
});

test('[PROVISIONAL] frame 2: the empty state — the card\'s button is the screen\'s ONLY «Crear restaurante» (owner 11-29)', async () => {
  const P = await page();
  await P.signIn(); await P.open();
  assert.ok(P.text().includes('Todavía no hay restaurantes.'));
  assert.equal(P.btns('Crear restaurante').length, 1);
  assert.ok(P.host().querySelector('.rs-empty button'));
});

test('[PROVISIONAL] frames 3–7: the four steps, ONE write; the invite link is sent with the create\'s invite id and reported; the email never reaches the page', async () => {
  const P = await page();
  await P.signIn(); await P.open();
  await fillCreate(P);
  assert.ok(P.text().includes('Vas a crear Pizzería Nueva'));
  assert.equal(P.n('adminCreateBrand').length, 0, '«Continuar» writes nothing');
  P.btns('Crear restaurante').at(-1).click(); await settle(60);
  assert.equal(P.n('adminCreateBrand').length, 1);
  const body = P.n('adminCreateBrand')[0].body;
  assert.deepEqual(Object.keys(body).sort(), ['first_branch', 'name', 'op_id', 'owner']);
  assert.equal(body.first_branch.phone, '+50495000100');
  assert.deepEqual(globalThis.__mail, [{ email: OWNER_EMAIL, inviteId: 'inv_1' }]);
  assert.deepEqual(P.n('adminMarkOwnerInviteSent').map((c) => c.body), [{ brand_id: 'pizzeria_nueva', invite_rev: 1, ok: true }], 'the send is reported with the create\'s invite_rev');
  assert.ok(P.text().includes('Restaurante creado'));
  assert.ok(P.host().querySelector('h1 .rs-chip').textContent === 'Borrador');
  assert.equal(P.host().textContent.includes(OWNER_EMAIL), false, 'the page shows email_masked only');
  for (let i = 0; i < P.w.sessionStorage.length; i++) assert.equal(P.w.sessionStorage.getItem(P.w.sessionStorage.key(i)).includes(OWNER_EMAIL), false, 'never in the session cache');
});

test('[PROVISIONAL] frame 6 crop D: a lost create answer re-sends the SAME op_id; one brand exists; «Listo: … ya estaba creado»', async () => {
  const srv = server(); srv.fault.adminCreateBrand = ['afterDrop'];
  const P = await page({ srv });
  await P.signIn(); await P.open();
  await fillCreate(P);
  P.btns('Crear restaurante').at(-1).click(); await settle(80);
  const ops = P.n('adminCreateBrand').map((c) => c.body.op_id);
  assert.equal(ops.length, 2);
  assert.equal(new Set(ops).size, 1, 'the retry reuses the op_id');
  assert.equal(srv.f.state.brands.size, 1, 'never a second restaurant');
  assert.ok(P.text().includes('Listo: Pizzería Nueva ya estaba creado'));
});

test('[PROVISIONAL] frame 6 crop D, offline: «Seguimos sin conexión» → «Reintentar» re-sends the SAME op_id (never a second restaurant)', async () => {
  const srv = server(); srv.fault.adminCreateBrand = ['afterDrop', 'drop', 'drop'];
  const P = await page({ srv });
  await P.signIn(); await P.open();
  await fillCreate(P);
  P.btns('Crear restaurante').at(-1).click(); await settle(80);
  assert.ok(P.text().includes('Seguimos sin conexión'));
  P.btn('Reintentar').click(); await settle(80);
  const ops = P.n('adminCreateBrand').map((c) => c.body.op_id);
  assert.ok(ops.length >= 4);
  assert.equal(new Set(ops).size, 1, 'Reintentar reuses the builder\'s op_id');
  assert.equal(srv.f.state.brands.size, 1);
  assert.ok(P.text().includes('Listo: Pizzería Nueva ya estaba creado'));
});

test('[PROVISIONAL] audit_voided: the SAME request again, no new op_id', async () => {
  const srv = server(); srv.fault.adminCreateBrand = ['void'];
  const P = await page({ srv });
  await P.signIn(); await P.open();
  await fillCreate(P);
  P.btns('Crear restaurante').at(-1).click(); await settle(80);
  assert.equal(new Set(P.n('adminCreateBrand').map((c) => c.body.op_id)).size, 1);
  assert.equal(srv.f.state.brands.size, 1);
});

test('[PROVISIONAL] frame 6 crop A: name_taken sends the flow back to «Marca» with the drawn sentence; nothing is created', async () => {
  const P = await page({ srv: server(seedThree) });
  await P.signIn(); await P.open();
  await fillCreate(P, { name: 'Casa Mía' });
  P.btns('Crear restaurante').at(-1).click(); await settle(40);
  assert.ok(P.text().includes('Ya existe un restaurante con ese nombre en la plataforma. Elegí otro.'));
  assert.ok(P.host().querySelector('#rs-name'), 'back on step 1');
  assert.equal(P.srv.f.state.brands.size, 3);
  assert.equal(globalThis.__mail.length, 0, 'no invite for a refused create');
});

test('[PROVISIONAL] frame 6 crop C: the link could not be sent ⇒ the brand exists, the invite reads «failed», «Reenviar invitación» is offered', async () => {
  const P = await page();
  await P.signIn(); await P.open();
  await fillCreate(P);
  globalThis.__mailFail = true;
  P.btns('Crear restaurante').at(-1).click(); await settle(60);
  assert.ok(P.text().includes('Restaurante creado, pero la invitación no salió'));
  assert.deepEqual(P.n('adminMarkOwnerInviteSent').map((c) => c.body.ok), [false]);
  assert.ok(P.host().querySelector('.rs-chip.rs-rose'), 'the owner row: «No se pudo enviar»');
});

test('[PROVISIONAL] frames 9 → 12: per-branch checklist; «Activar» stays off while anything fails; not_ready marks the item that turned', async () => {
  const srv = server(seedThree);
  srv.f.seed.unmet('pdv', 'pdv_c', { identity: 'identity_hours', team: 'no_owner_or_manager' });
  const P = await page({ srv });
  await P.signIn(); await P.open();
  P.host().querySelector('.rs-q').click(); await settle(60);
  assert.ok(P.text().includes('Faltan 2 puntos'));
  assert.equal(P.btn('Activar restaurante').disabled, true);
  assert.ok(!P.text().includes('Primera sucursal'), 'no founding branch is inferred (codex #635-5)');
  assert.equal(P.host().querySelector('.rs .rs-tick .rs-cb').getAttribute('aria-pressed'), 'true', 'the ONE openable branch is pre-ticked');
  srv.f.seed.unmet('pdv', 'pdv_c', {});
  P.host().querySelector('.rs-back').click(); await settle(30); P.host().querySelector('.rs-q').click(); await settle(60);
  assert.equal(P.btn('Activar restaurante').disabled, false, 'every item passes');
  P.btn('Activar restaurante').click(); await settle(5);
  assert.ok(P.text().includes('Vas a activar Pizzería Del Valle:'));
  srv.f.seed.unmet('pdv', 'pdv_c', { handheld: 'no_handheld_online' });   // between the review and the write
  P.btn('Activar').click(); await settle(60);
  assert.ok(P.text().includes('No se activó: algo cambió desde que revisaste'));
  assert.ok(P.host().querySelector('.rs-ci.rs-bad.rs-chg'), 'the turned item is marked');
  assert.equal(P.btn('Activar restaurante').disabled, true);
  assert.equal(srv.f.seed.brandOf('pdv').activation, 'off', 'nothing written');
});

test('[PROVISIONAL] resend: the response\'s email is used ONCE for the link — never rendered, never stored; the toast shows the masked address', async () => {
  const P = await page({ srv: server(seedThree) });
  await P.signIn(); await P.open();
  P.host().querySelector('.rs-q').click(); await settle(60);
  P.btn('Reenviar invitación').click(); await settle(60);
  assert.deepEqual(P.n('adminResendOwnerInvite').map((c) => c.body), [{ brand_id: 'pdv', invite_rev: 1 }]);
  assert.deepEqual(globalThis.__mail.map((m) => m.email), [OWNER_EMAIL]);
  assert.ok(P.text().includes('Invitación reenviada a d•••@ejemplo.test'));
  assert.equal(P.host().textContent.includes(OWNER_EMAIL), false);
  assert.equal(JSON.stringify(P.state()).includes(OWNER_EMAIL), false, 'not kept in the view state either');
});

test('[PROVISIONAL] frame 13: «Eliminar borrador» only on a never-activated Borrador; one op_id across a lost answer; back to the list with the toast', async () => {
  const srv = server(seedThree); srv.fault.adminDeleteDraftBrand = ['afterDrop'];
  const P = await page({ srv });
  await P.signIn(); await P.open();
  [...P.host().querySelectorAll('.rs-q')][1].click(); await settle(60);
  assert.equal(P.btn('Eliminar borrador'), undefined, 'an active brand never shows it');
  P.host().querySelector('.rs-back').click(); await settle(30);
  [...P.host().querySelectorAll('.rs-q')][2].click(); await settle(60);
  P.btn('Eliminar borrador').click(); await settle(5);
  assert.ok(P.text().includes('Vas a eliminar Brasas del Valle:'));
  P.btn('Eliminar').click(); await settle(80);
  const ops = P.n('adminDeleteDraftBrand').map((c) => c.body.op_id);
  assert.equal(new Set(ops).size, 1);
  assert.ok(P.text().includes('Borrador eliminado'));
  assert.equal(srv.f.state.brands.has('bv'), false);
});

test('[PROVISIONAL] a 403 from the server ⇒ «No tenés acceso», no data, the cache cleared', async () => {
  const P = await page({ srv: server(seedThree) });
  await P.signIn(); P.srv.f.seed.as('uMerchant'); await P.open();
  assert.ok(P.text().includes('No tenés acceso a esta sección.'));
  assert.equal(P.host().querySelector('.rs-q'), null);
});

// ── «Nombre» (G6-b frames 3–3d; option A, advisor 12-02) ─────────────────────────────────────────────────────────────────────
async function openRenameOf(P, row = 0) {
  [...P.host().querySelectorAll('.rs-q')][row].click(); await settle(60);
  [...P.host().querySelectorAll('.rs-entry')].find((b) => b.textContent.includes('Nombre')).click(); await settle(10);
}
const pickBtns = (P) => [...P.host().querySelectorAll('.rn .rn-pick button')];
const typeName = (P, v) => { const i = P.host().querySelector('#rn-name'); i.value = v; i.dispatchEvent(new P.w.Event('input')); };
const barBtn = (P, label) => [...P.host().querySelectorAll('#rn-bar button')].find((b) => b.textContent.trim() === label);
const saveName = (P) => [...P.host().querySelectorAll('.rn .modal button')].find((b) => b.textContent.trim() === 'Guardar nombre').click();

test('[PROVISIONAL] «Nombre» opens the rename page: the target choice (Restaurante + each branch), the brand first; frame 3\'s two cards', async () => {
  const P = await page({ srv: server(seedThree) });
  await P.signIn(); await P.open(); await openRenameOf(P);
  assert.deepEqual(pickBtns(P).map((b) => [b.textContent, b.getAttribute('aria-pressed')]), [['Restaurante', 'true'], ['Centro', 'false'], ['Col. Trejo', 'false']]);
  assert.ok(P.text().includes('Nombre · Pizzería Del Valle'));
  assert.ok(P.text().includes('Sus 2 sucursales'), 'the brand variant lists its branches');
  assert.equal(P.host().querySelector('#rn-bar').classList.contains('show'), false, 'no change, no bar');
});

test('[PROVISIONAL] frames 3 → 3b → 3c: a branch rename — the diff, ONE write bound to its identity_version, «Nombre guardado»', async () => {
  const P = await page({ srv: server(seedThree) });
  await P.signIn(); await P.open(); await openRenameOf(P);
  pickBtns(P)[1].click(); await settle(5);
  typeName(P, 'Centro Histórico'); await settle(2);
  assert.ok(P.host().querySelector('#rn-bar').classList.contains('show'));
  barBtn(P, 'Revisar cambio').click(); await settle(5);
  const row = P.host().querySelector('.rn .modal .rn-drow');
  assert.equal(row.querySelector('.rn-was').textContent, 'Centro');
  assert.ok(row.textContent.includes('Centro Histórico'));
  saveName(P); await settle(60);
  const calls = P.n('adminRename');
  assert.equal(calls.length, 1);
  assert.deepEqual({ ...calls[0].body, op_id: 'x' }, { op_id: 'x', kind: 'branch', id: 'pdv_c', name: 'Centro Histórico', expected: 1 });
  assert.ok(P.text().includes('Nombre · Centro Histórico'));
  assert.ok(P.host().querySelector('.toast'), '«Nombre guardado»');
});

test('[PROVISIONAL] frame 3c: committed_publication_deferred ⇒ the lavender «Guardado · publicando…» status, never an error', async () => {
  const srv = server(seedThree); srv.f.seed.publishNow(false);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await openRenameOf(P);
  typeName(P, 'Pizzería Del Valle SPS'); await settle(2);
  barBtn(P, 'Revisar cambio').click(); await settle(5);
  saveName(P); await settle(60);
  assert.ok(P.host().querySelector('.rn .rn-status.rn-lav'), 'the lavender publicando status');
  assert.ok(P.text().includes('Guardado · publicando en las apps…'));
  assert.equal(P.host().querySelector('.rn .rn-errbox'), null);
});

test('[PROVISIONAL] frame 3d: name_taken is a field error naming the clash; «Revisar cambio» stays off until the name changes', async () => {
  const P = await page({ srv: server(seedThree) });
  await P.signIn(); await P.open(); await openRenameOf(P);
  pickBtns(P)[1].click(); await settle(5);
  typeName(P, 'Col. Trejo'); await settle(2);
  barBtn(P, 'Revisar cambio').click(); await settle(5);
  saveName(P); await settle(60);
  assert.ok(P.text().includes('Ya hay una sucursal de Pizzería Del Valle que se llama «Col. Trejo». Elegí otro nombre; dos sucursales de la misma marca no pueden llamarse igual.'), 'the clash is named in the field');
  assert.equal(barBtn(P, 'Revisar cambio').disabled, true);
  typeName(P, 'Centro Plaza'); await settle(2);
  assert.equal(barBtn(P, 'Revisar cambio').disabled, false);
});

test('[PROVISIONAL] frame 3d: stale — nothing written; the fresh name shown, the proposal named; the retry gets a NEW op_id only after the re-read', async () => {
  const srv = server(seedThree);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await openRenameOf(P);
  pickBtns(P)[1].click(); await settle(5);
  typeName(P, 'Centro Plaza'); await settle(2);
  barBtn(P, 'Revisar cambio').click(); await settle(5);
  srv.f.call('adminRename', { body: { op_id: 'other-admin-01', kind: 'branch', id: 'pdv_c', name: 'Centro Histórico', expected: 1 } });   // someone else, first (a valid op_id: the fake parses like 5f)
  saveName(P); await settle(60);
  assert.ok(P.text().includes('Alguien más cambió el nombre mientras revisabas.'));
  assert.ok(P.text().includes('Ahora se llama «Centro Histórico». Tu propuesta era «Centro Plaza».'));
  assert.equal(P.host().querySelector('#rn-name').value, 'Centro Histórico');
  const first = P.n('adminRename')[0].body.op_id;
  typeName(P, 'Centro Plaza'); await settle(2);
  barBtn(P, 'Revisar cambio').click(); await settle(5);
  saveName(P); await settle(60);
  assert.notEqual(P.n('adminRename')[1].body.op_id, first, 'a different payload after the re-read is a new op');
  assert.equal(P.n('adminRename')[1].body.expected, 2, 'bound to the fresh version');
});

test('[PROVISIONAL] a lost rename answer re-sends the SAME op_id; the replay answers the committed name, not stale', async () => {
  const srv = server(seedThree); srv.fault.adminRename = ['afterDrop'];
  const P = await page({ srv });
  await P.signIn(); await P.open(); await openRenameOf(P);
  pickBtns(P)[1].click(); await settle(5);
  typeName(P, 'Centro Histórico'); await settle(2);
  barBtn(P, 'Revisar cambio').click(); await settle(5);
  saveName(P); await settle(80);
  const ops = P.n('adminRename').map((c) => c.body.op_id);
  assert.equal(ops.length, 2);
  assert.equal(new Set(ops).size, 1, 'the rename retry reuses the op_id');
  assert.equal(P.host().querySelector('.rn .rn-errbox'), null, 'no stale box on a replayed commit');
  assert.ok(P.text().includes('Nombre · Centro Histórico'));
});

test('16c: the phone rules match the portal\'s own DOM — no mockup-only «.ph» ancestor (SBS 12-04: the hint showed twice at 390, ticks never wrapped, result buttons never filled); the hint shows at 1280', () => {
  const css = readFileSync(join(DIR, 'styles.css'), 'utf8').replace(/\/\*[^]*?\*\//g, '');
  // every G6 selector (it names .rs / .rn) — the mockup's phone-frame class .ph never exists in the portal
  const g6 = (css.match(/[^{}]*\.r[sn]\b[^{}]*\{/g) || []).flatMap((r) => r.replace(/\{$/, '').split(',')).map((x) => x.trim());
  assert.deepEqual(g6.filter((x) => /(^|\s)\.ph(\s|\.|$)/.test(x)), [], 'no G6 selector under the mockup\'s .ph');
  // the three phone-only behaviours live INSIDE the portal\'s 920 px block (outside it they would change the desktop too)
  const blocks = []; const re = /@media\(max-width:920px\)\{/g; let m;
  while ((m = re.exec(css))) { let d = 1, j = re.lastIndex; for (; j < css.length && d; j++) { if (css[j] === '{') d++; else if (css[j] === '}') d--; } blocks.push([m.index, j]); }
  const inPhone = (i) => blocks.some(([x, y]) => i > x && i < y);
  for (const [sel, decl] of [['.rs .rs-q .rs-hint', 'display:none'], ['.rs .rs-tick', 'flex-wrap:wrap'], ['.rs .rs-result .rs-acts .rs-btn', 'flex:1']]) {
    const hits = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter((r) => r[1].split(',').map((x) => x.trim()).includes(sel) && r[2].includes(decl));
    assert.ok(hits.length >= 1, `the phone rule ${sel}{${decl}} exists (the approved phone frame draws it)`);
    for (const h of hits) assert.ok(inPhone(h.index), `${sel}{${decl}} is phone-only — inside @media(max-width:920px), never on the 1280 desktop`);
  }
});

test('16b: a G6 field label is the drawn sentence-case ink label — the portal\'s global «.fld>label» caps (11 px, uppercase, tracked, muted) never leak in (SBS 12-04)', () => {
  const css = readFileSync(join(DIR, 'styles.css'), 'utf8');
  const rule = (css.match(/\.rs \.rs-fld label\{([^}]*)\}/) || [])[1] || '';
  for (const d of ['font-size:13.5px', 'font-weight:650', 'text-transform:none', 'letter-spacing:normal', 'color:var(--ink)']) assert.ok(rule.includes(d), `.rs .rs-fld label sets ${d}`);
  assert.match(css, /\.fld>label\{[^}]*text-transform:uppercase/, 'premise: the global label rule it must undo is still there');
});

test('16b: the «Cerrado» day check is a <button> drawn as the frame-4 plain check — no browser button chrome (border / grey fill / padding) (SBS 12-04)', () => {
  const css = readFileSync(join(DIR, 'styles.css'), 'utf8');
  const rule = (css.match(/\.rs \.rs-cb\{([^}]*)\}/) || [])[1] || '';
  for (const d of ['border:0', 'padding:0', 'background:var(--card)']) assert.ok(rule.includes(d), `.rs .rs-cb sets ${d}`);
});

test('16b: the frame-4 hours list is a plain column — the portal\'s global «.hours» (gap 9 px, centred, end-justified) never spaces it out (SBS 12-04)', () => {
  const css = readFileSync(join(DIR, 'styles.css'), 'utf8');
  const rule = (css.match(/\.rs \.rs-hours\{([^}]*)\}/) || [])[1] || '';
  for (const d of ['flex-direction:column', 'gap:0', 'align-items:stretch', 'justify-self:stretch']) assert.ok(rule.includes(d), `.rs .rs-hours sets ${d}`);
  assert.match(css, /\.hours\{[^}]*gap:9px/, 'premise: the global rule it must undo is still there');
});

test('16b: at 390 px a «Dónde aparece» line never breaks its name — the hint drops to its own line when both cannot fit (SBS 12-04: «App de Sherpa (cliente)» wrapped beside «lista de restaurantes y menú»)', () => {
  const css = readFileSync(join(DIR, 'styles.css'), 'utf8');
  const blocks = []; const re = /@media\(max-width:920px\)\{/g; let m;
  while ((m = re.exec(css))) { let d = 1, j = re.lastIndex; for (; j < css.length && d; j++) { if (css[j] === '{') d++; else if (css[j] === '}') d--; } blocks.push(css.slice(m.index, j)); }
  assert.ok(blocks.some((b) => /\.rn \.rn-where \.rn-w\{[^}]*flex-wrap:wrap/.test(b)), 'the phone rule lets the line wrap (inside the 920 px block only)');
  assert.doesNotMatch(css.replace(/@media\(max-width:920px\)\{[^]*?\n {2}\}/g, ''), /\.rn \.rn-where \.rn-w\{[^}]*flex-wrap:wrap/, 'never on the 1280 desktop');
});

test('[PROVISIONAL] G6-c frame 4: «Tiempo base» is the drawn stepper — the big display number with «min», two separate 44 px buttons (the portal\'s .step / .stepb / .val; SBS 12-04)', async () => {
  const P = await page({ srv: server(seedCfg) });
  await P.signIn(); await P.open(); await openConfigOf(P);
  [...P.host().querySelectorAll('.rs .rs-crow')][1].click(); await settle(5);
  const st = P.host().querySelector('.rs .step');
  assert.ok(st, 'the drawn .step row');
  assert.deepEqual([...st.querySelectorAll('button.stepb')].map((b) => b.textContent), ['−', '+']);
  const v = st.querySelector('.val');
  assert.equal(v.childNodes[0].textContent, '18'); assert.equal(v.querySelector('span').textContent, 'min');
  assert.equal(P.host().querySelector('.rs .rs-stepper'), null, 'the compact pill stays the create flow\'s (frame-4 of G6-a), not the config editor\'s');
  byText(P, '.rs .step button', '+').click(); await settle(2);
  assert.equal(P.host().querySelector('.rs .step .val').childNodes[0].textContent, '19');
});

// ── the leak guard (advisor 12-04 ruling 1): a G6 element carries a bare (unprefixed) class ONLY from the shared-shell allowlist, so no
// other page's CSS can ever restyle G6. The rs-/rn- twin carries every G6 style. Two halves: what the screens render, and the source.
const SHARED_OK = new Set(['btn', 'accent', 'ghost', 'danger', 'solid', 'sm', 'rbar', 'rb-dot', 'rb-sp', 'rb-t', 'show', 'toast', 'scrim', 'modal',
  'pill', 'open', 'closed', 'off', 'paused', 'step', 'stepb', 'val', 'skel']);
const foreignClasses = () => {
  const css = readFileSync(join(DIR, 'styles.css'), 'utf8').replace(/\/\*[^]*?\*\//g, ''); const out = new Set();
  for (const m of css.matchAll(/([^{}@;]+)\{/g)) for (const sel of m[1].split(',')) {
    const t = sel.trim(); if (!t || /(^|\s)\.(rs|rn)(?![\w-])/.test(t)) continue;   // a G6-scoped rule is not foreign
    for (const c of t.matchAll(/\.([A-Za-z_][\w-]*)/g)) if (!/^(rs|rn)-/.test(c[1])) out.add(c[1]);
  }
  return out;
};
test('leak guard: no G6 element carries a bare class that another page\'s CSS names, outside the shared-shell allowlist (rendered screens)', async () => {
  const FOREIGN = foreignClasses(); assert.ok(FOREIGN.has('card') && FOREIGN.has('hours') && FOREIGN.has('lede'), 'premise: the foreign rules exist');
  const seen = new Map();
  const grab = (P, where) => { for (const e of P.host().querySelectorAll('[class]')) if (!e.closest('.skel')) for (const c of e.classList) {   // the host <main> is the shell's; the loading skeleton is ops-dom's shared one
    if (/^(rs|rn)(-|$)/.test(c) || SHARED_OK.has(c) || !FOREIGN.has(c)) continue; if (!seen.has(c)) seen.set(c, `${where}: <${e.tagName.toLowerCase()} class="${e.className}">`); } };
  const watch = (P, where) => { const mo = new P.w.MutationObserver(() => grab(P, where())); mo.observe(P.host(), { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] }); return mo; };
  let at = 'list';
  const A = await page({ srv: server(seedCfg) }); await A.signIn(); await A.open(); const mo = watch(A, () => at); grab(A, at);
  at = 'detail'; [...A.host().querySelectorAll('.rs-q')][0].click(); await settle(60); grab(A, at);
  at = 'rename'; [...A.host().querySelectorAll('.rs-entry')].find((b) => b.textContent.includes('Nombre')).click(); await settle(10);
  typeName(A, 'Pizzería Del Valle SPS'); await settle(3); grab(A, at);
  at = 'rename confirm'; barBtn(A, 'Revisar cambio').click(); await settle(3); grab(A, at); mo.disconnect();
  const B = await page({ srv: server(seedCfg) }); await B.signIn(); await B.open(); const mo2 = watch(B, () => at);
  at = 'config'; await openConfigOf(B); grab(B, at);
  at = 'config editor'; [...B.host().querySelectorAll('.rs .crow, .rs .rs-crow')].slice(-1)[0].click(); await settle(5); grab(B, at); mo2.disconnect();
  const C = await page(); await C.signIn(); await C.open(); const mo3 = watch(C, () => at);
  at = 'create'; C.btn('Crear restaurante').click(); await settle(5); assert.ok(C.host().querySelector('.rs-step'), 'premise: the step indicator'); assert.equal(C.host().querySelector('.rs-step.step'), null, 'the create flow\'s step indicator is not the shared stepper: its own rs-step only');
  C.btn('Cancelar').click(); await settle(5); await fillCreate(C); grab(C, at); mo3.disconnect();
  assert.deepEqual([...seen.values()], [], 'bare classes another page styles');
});
test('leak guard (source): no class string in restaurantes.js pairs a bare token with its own rs-/rn- twin outside the allowlist, and pfx() never emits one', () => {
  const src = readFileSync(join(DIR, 'restaurantes.js'), 'utf8'); const bad = [];
  for (const m of src.matchAll(/'([^'\n]*)'|`([^`\n]*)`/g)) { const toks = (m[1] ?? m[2]).split(/\s+/);
    for (const t of toks) if (!SHARED_OK.has(t) && (toks.includes(`rs-${t}`) || toks.includes(`rn-${t}`))) bad.push(`${t} in «${(m[1] ?? m[2]).slice(0, 60)}»`); }
  assert.deepEqual(bad, []);
  const pfxSrc = (src.match(/const pfx = [^\n]*/) || [''])[0]; assert.ok(pfxSrc, 'premise: pfx exists');
  const pfx = new Function('SHARED_OK', `${pfxSrc.replace('const pfx =', 'return')}`)(SHARED_OK);
  assert.equal(pfx(['rs'], 'card on'), 'rs-card rs-on', 'pfx emits only the twin'); assert.equal(pfx(['rs', 'rn'], 'ghost'), 'ghost rs-ghost rn-ghost', 'an allowlisted token stays');
});

test('defect (advisor 12-04 ruling 2): the «Identificador» lock icon is sized 14 px in the mute colour, inline like every field icon (it was unsized ⇒ ~700 px)', () => {
  const css = readFileSync(join(DIR, 'styles.css'), 'utf8');
  const rule = (css.match(/\.rs \.rs-inp\.rs-ro svg\{([^}]*)\}/) || [])[1] || '';
  for (const d of ['width:14px', 'height:14px', 'stroke:var(--mute)', 'fill:none', 'flex:none']) assert.ok(rule.includes(d), `.rs .rs-inp.rs-ro svg sets ${d}`);
});
test('16b (advisor 12-04 ruling 3): at 390 px the owner name never wraps beside its chip — the name keeps its line, the chip and the action drop below', async () => {
  const css = readFileSync(join(DIR, 'styles.css'), 'utf8');
  const blocks = []; const re = /@media\(max-width:920px\)\{/g; let m;
  while ((m = re.exec(css))) { let dd = 1, j = re.lastIndex; for (; j < css.length && dd; j++) { if (css[j] === '{') dd++; else if (css[j] === '}') dd--; } blocks.push(css.slice(m.index, j)); }
  const ph = blocks.join('\n');
  assert.match(ph, /\.rs \.rs-row\.rs-own \.rs-t\{[^}]*flex-basis:100%/, 'phone: the owner line takes the full row');
  assert.match(ph, /\.rs \.rs-row\.rs-own \.rs-t b\{[^}]*white-space:nowrap/, 'phone: the name never breaks');
  const P = await page({ srv: server(seedThree) }); await P.signIn(); await P.open();
  [...P.host().querySelectorAll('.rs-q')][0].click(); await settle(60);
  const own = [...P.host().querySelectorAll('.rs .rs-row')].find((r) => r.querySelector('.rs-chip') && /@/.test(r.textContent));
  assert.ok(own, 'premise: the owner row with its invite chip'); assert.ok(own.classList.contains('rs-own'), 'the owner row is marked rs-own');
});

test('G6-c frames 2–4: the scope line reads «Pizzería Del Valle · Centro. <text>» — one space after the bold scope (SBS 12-04 caught «Centro.Las»)', async () => {
  const P = await page({ srv: server(seedCfg) }); await P.signIn(); await P.open(); await openConfigOf(P);
  [...P.host().querySelectorAll('.rs .rs-crow')][0].click(); await settle(5);
  assert.match(P.host().querySelector('.rs .rs-lede').textContent, /^Pizzería Del Valle · Centro\. \S/);
});

// ── Codex #635 fold (advisor 12-04 rulings 1–8) ─────────────────────────────────────────────────────────────────────────────
const holdTimers = () => {   // the 5 s publication poll: hold its ticks so a cell can run them one at a time
  const held = []; const real = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...a) => (ms === 5000 ? (held.push(fn), 0) : real(fn, ms, ...a));
  return { held, restore: () => { globalThis.setTimeout = real; } };
};
const FORBID = { status: 403, body: { error: 'forbidden' } };
async function renameToReview(P, name) { typeName(P, name); await settle(2); barBtn(P, 'Revisar cambio').click(); await settle(5); }
const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { wait: () => p, open }; };
const leaveView = async (P) => { P.d.getElementById('navprod').click(); await settle(10); assert.equal(P.reg().mounted, false, 'premise: the shell left the view'); };

test('#635-1: a 403 on the rename re-read ⇒ forbid(): the admin data, the controls and «Nombre guardado» are gone', async () => {
  const srv = server(seedThree);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await openRenameOf(P);
  await renameToReview(P, 'Pizzería Del Valle SPS');
  srv.fault.adminGetBrand = [FORBID];
  saveName(P); await settle(60);
  assert.equal(P.state().list.status, 'forbidden');
  assert.equal(P.state().rename, null, 'no rename state survives');
  assert.ok(P.text().includes('No tenés acceso a esta sección.'));
  assert.ok(!P.text().includes('Nombre guardado') && !P.text().includes('Pizzería Del Valle'), 'nothing of the brand stays on screen');
});
test('#635-1: a 403 on the publication poll ⇒ forbid() and the poll stops', async () => {
  const srv = server(seedThree); srv.f.seed.publishNow(false);
  const T = holdTimers();
  try {
    const P = await page({ srv });
    await P.signIn(); await P.open(); await openRenameOf(P);
    await renameToReview(P, 'Pizzería Del Valle SPS');
    saveName(P); await settle(60);
    assert.equal(T.held.length, 1, 'premise: the poll is scheduled');
    srv.fault.adminGetBrand = [FORBID];
    T.held.shift()(); await settle(40);
    assert.equal(P.state().list.status, 'forbidden');
    assert.ok(P.text().includes('No tenés acceso a esta sección.'));
    assert.equal(T.held.length, 0, 'no further poll is scheduled');
  } finally { T.restore(); }
});

test('#635-2: a rename in flight holds the page (canLeave false, pending true); leaving and coming back recovers — never a stuck «sending»', async () => {
  const srv = server(seedThree); const G = gate();
  const P = await page({ srv });
  await P.signIn(); await P.open(); await openRenameOf(P);
  await renameToReview(P, 'Pizzería Del Valle SPS');
  const op0 = P.state().rename.opId;
  srv.fault.adminRename = [() => G.wait()];
  saveName(P); await settle(5);
  assert.equal(P.reg().canLeave(), false, 'the view refuses to be left mid-write');
  assert.equal(P.reg().pending(), true);
  await leaveView(P);
  G.open(); await settle(30);   // the write lands while the page is away: its answer is dropped
  await P.open(); await settle(60);
  const r = P.state().rename;
  assert.ok(r && r.phase !== 'sending', 'the editor is not stuck');
  assert.equal(r.targets[r.at].name, 'Pizzería Del Valle SPS', 'the read says the rename landed');
  assert.notEqual(r.opId, op0, 'a confirmed commit rotates the key');
  assert.ok(P.text().includes('Nombre guardado'));
  assert.equal(P.reg().canLeave(), true); assert.equal(P.reg().pending(), false);
});
test('#635-2: a config save in flight holds the page; coming back re-reads — the landed section shows saved', async () => {
  const srv = server(seedCfg); const G = gate();
  const P = await page({ srv });
  await P.signIn(); await P.open(); await openConfigOf(P);
  [...P.host().querySelectorAll('.rs .rs-crow')][1].click(); await settle(5);
  byText(P, '.rs .step button', '+').click(); await settle(2);
  P.host().querySelector('#cfg-next').click(); await settle(5);
  srv.fault.adminSetConfigSection = [() => G.wait()];
  byText(P, '.rs .btn', 'Guardar').click(); await settle(5);
  assert.equal(P.reg().canLeave(), false); assert.equal(P.reg().pending(), true);
  await leaveView(P);
  G.open(); await settle(30);
  await P.open(); await settle(60);
  const c = P.state().config;
  assert.ok(c && c.phase !== 'sending', 'the editor is not stuck');
  assert.equal(c.mode, 'overview');
  assert.ok(P.text().includes('19 min de base'), 'the re-read shows what landed');
  assert.equal(P.reg().canLeave(), true);
});

test('#635-3: three lost answers after the commit, then a new edit ⇒ a NEW op_id, never op_conflict', async () => {
  const srv = server(seedThree);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await openRenameOf(P);
  await renameToReview(P, 'Pizzería Del Valle SPS');
  srv.fault.adminRename = ['afterDrop', 'drop', 'drop'];
  saveName(P); await settle(80);
  const first = P.n('adminRename')[0].body.op_id;
  assert.equal(P.state().rename.targets[P.state().rename.at].name, 'Pizzería Del Valle SPS', 'premise: the recovery read saw the commit');
  await renameToReview(P, 'Pizzería Del Valle Norte');
  saveName(P); await settle(60);
  const last = P.n('adminRename').slice(-1)[0];
  assert.notEqual(last.body.op_id, first);
  assert.equal(P.host().querySelector('.rn .rn-errbox'), null, 'no op_conflict box');
  assert.equal(P.state().rename.targets[P.state().rename.at].name, 'Pizzería Del Valle Norte');
});

test('#635-4: 51 brands from the REAL writer ⇒ both S1 pages are read in order, all 51 rows listed, the count reads 51', async () => {
  const w = realWorld();
  for (let i = 0; i < 51; i++) await w.brand(`b${String(i).padStart(3, '0')}`, `Marca ${i}`);
  const srv = server(null, { real: w }); const G = gate();
  srv.fault.adminListBrands = ['pass', () => G.wait()];   // page 2 held: the list as it stands between the two reads
  const P = await page({ srv });
  await P.signIn(); await P.open(); await settle(60);
  assert.deepEqual(P.n('adminListBrands').map((c) => c.body), [{}, { after: 'b049' }], 'the first page, then the cursor');
  assert.equal(P.host().querySelectorAll('.rs .rs-q').length, 50, 'page 1 is drawn at once');
  assert.equal(P.host().querySelector('.rs .rs-sect .rs-cnt').textContent, '', 'no partial count while a page is still coming');
  G.open(); await settle(80);
  const calls = P.n('adminListBrands');
  assert.equal(calls.length, 2, 'the first page, then the cursor');
  assert.deepEqual(calls[0].body, {});
  assert.deepEqual(calls[1].body, { after: 'b049' });
  assert.equal(P.host().querySelectorAll('.rs .rs-q').length, 51);
  assert.equal(P.host().querySelector('.rs .rs-sect .rs-cnt').textContent, '51 restaurantes');
});

test('#635-5 → S2 is_founding: the founding branch comes from the server, never from order — «Zeta» created first, «Alfa» sorts first: Zeta is locked «Primera sucursal · siempre incluida» and always opens; Alfa is a normal choice', async () => {
  const w = realWorld();
  const z = await w.brand('zf', 'Zeta Foods', 'Zeta'); await w.materialize(z);
  const a = await w.draft('zf', 'Alfa'); await w.materialize(a);
  const P = await page({ srv: server(null, { real: w }) });
  await P.signIn(); await P.open(); await settle(60);
  [...P.host().querySelectorAll('.rs-q')][0].click(); await settle(80);
  const row = (n) => [...P.host().querySelectorAll('.rs .rs-tick')].find((t) => t.textContent.includes(n));
  const zeta = row('Zeta'); const alfa = row('Alfa');
  assert.ok(zeta && alfa, 'premise: both listed');
  assert.ok(P.host().querySelectorAll('.rs .rs-tick')[0] === alfa, 'premise: S1 sorts by rid, so Alfa is drawn first');
  const zc = zeta.querySelector('.rs-cb');
  assert.ok(zc.classList.contains('rs-lock') && zc.classList.contains('rs-on'), 'Zeta: locked and ticked (frames 9/10/12)');
  assert.equal(zc.disabled, true); assert.equal(zc.getAttribute('aria-pressed'), 'true');
  assert.equal(zeta.querySelector('s').textContent, 'Primera sucursal · siempre incluida');
  zc.click(); await settle(20);
  assert.equal(zeta.isConnected ? zeta.querySelector('.rs-cb').getAttribute('aria-pressed') : row('Zeta').querySelector('.rs-cb').getAttribute('aria-pressed'), 'true', 'a click never unticks it');
  const ac = row('Alfa').querySelector('.rs-cb');
  assert.equal(ac.disabled, false, 'Alfa is a normal choice'); assert.equal(ac.getAttribute('aria-pressed'), 'false'); assert.ok(!ac.classList.contains('rs-lock'));
  assert.equal(P.host().querySelectorAll('.rs .rs-cb.rs-lock').length, 1, 'one founding branch');
  const last = P.n('adminGetReadiness').at(-1);
  assert.deepEqual(last ? last.body.open : null, [z], 'the readiness check carries the founding branch');
});

test('#635-6: a config refusal keeps its code — an unknown code shows the family «No se pudo guardar», never «Alguien más guardó antes»', async () => {
  for (const [code, title] of [['something_new', 'No se pudo guardar.']]) {
    const srv = server(seedCfg);
    const P = await page({ srv });
    await P.signIn(); await P.open(); await openConfigOf(P);
    [...P.host().querySelectorAll('.rs .rs-crow')][1].click(); await settle(5);
    byText(P, '.rs .step button', '+').click(); await settle(2);
    P.host().querySelector('#cfg-next').click(); await settle(5);
    srv.fault.adminSetConfigSection = [{ status: 409, body: { error: code } }];
    byText(P, '.rs .btn', 'Guardar').click(); await settle(60);
    assert.equal(P.state().config.refusal, code, `${code}: the code is kept`);
    assert.ok(P.text().includes(title), `${code}: «${title}»`);
    assert.ok(!P.text().includes('Alguien más guardó antes'), `${code}: never the stale copy`);
  }
});

test('#635-7: one person holding both roles (REAL roster writer) ⇒ «1 persona · 1 gerente» from team.people', async () => {
  const w = realWorld();
  const c = await w.brand('cm', 'Casa Mía', 'Centro'); await w.materialize(c);
  await w.owner('cm', 'bothAA'); await w.manager('cm', 'bothAA', 'bothAA', [c]);
  const P = await page({ srv: server(null, { real: w }) });
  await P.signIn(); await P.open(); await settle(60);
  [...P.host().querySelectorAll('.rs-q')][0].click(); await settle(80);
  assert.deepEqual(P.n('adminGetBrand').length >= 1, true);
  assert.ok(P.text().includes('1 persona · 1 gerente'), P.text().slice(P.text().indexOf('Equipo'), P.text().indexOf('Equipo') + 60));
});

// #635-8: the RENDERED contrast sweep — every text element of the G6 screens against the ground it actually sits on (the nearest
// ancestor that paints a background), both themes, through the real stylesheet. Catches nesting the static CSS pairs cannot see.
const TOKENS = (() => {
  const css = readFileSync(join(DIR, 'styles.css'), 'utf8');
  const block = (re) => { const m = css.match(re); const out = {}; if (m) for (const d of m[1].matchAll(/--([\w-]+):\s*([^;]+);/g)) out[d[1]] = d[2].trim(); return out; };
  const light = block(/:root, :root\[data-theme="light"\]\{([^}]*)\}/); const dark = { ...light, ...block(/:root\[data-theme="dark"\]\{([^}]*)\}/) };
  return { light, dark };
})();
const hex = (v) => { const m = /^#([0-9a-f]{6})$/i.exec(v || ''); return m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255) : null; };
const lum = (c) => { const [r, g, b] = c.map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
function resolve(v, T, depth = 0) {
  if (!v || depth > 6) return null;
  const m = /^var\(--([\w-]+)\)$/.exec(v.trim()); if (m) return resolve(T[m[1]], T, depth + 1);
  return hex(v.trim());
}
function contrastSweep(P, where, theme) {
  const T = TOKENS[theme]; const w = P.w; const bad = [];
  P.d.documentElement.setAttribute('data-theme', theme);
  for (const e of P.host().querySelectorAll('.rs *, .rn *')) {
    if (![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    if (e.closest('[disabled], .skel, [aria-hidden="true"]')) continue;
    const fgV = w.getComputedStyle(e).color; const fg = resolve(fgV, T); if (!fg) continue;   // a literal / inherited colour: the static sweep owns it
    let bg = null, bgV = null;
    for (let a = e; a && a !== P.d.documentElement; a = a.parentElement) { const cs = w.getComputedStyle(a); for (const v of [cs.backgroundColor, cs.getPropertyValue('background')]) { const c = resolve(v, T); if (c) { bg = c; bgV = v; break; } } if (bg) break; }   // jsdom keeps «background: var(--x)» in the shorthand
    if (!bg) { bg = resolve('var(--board)', T) || resolve('var(--card)', T); bgV = 'page'; }
    const fs = parseFloat(w.getComputedStyle(e).fontSize) || 14; const fw = parseInt(w.getComputedStyle(e).fontWeight, 10) || 400;
    const need = fs >= 24 || (fs >= 18.66 && fw >= 700) ? 3 : 4.5;
    const r = ratio(fg, bg); if (r < need) bad.push(`${where}/${theme}: <${e.tagName.toLowerCase()} class="${e.className}"> ${fgV} on ${bgV} = ${r.toFixed(3)}`);
  }
  return bad;
}
test('#635-8: the rendered contrast sweep — every G6 text on the ground it sits on passes AA, light and dark (the audit line in the mint banner was 4.42)', async () => {
  const P = await page(); await P.signIn(); await P.open();
  const st = P.d.createElement('style'); st.textContent = readFileSync(join(DIR, 'styles.css'), 'utf8'); P.d.head.append(st);
  const bad = [];
  bad.push(...contrastSweep(P, 'list', 'light'), ...contrastSweep(P, 'list', 'dark'));
  await fillCreate(P); P.btn('Crear restaurante').click(); await settle(60);
  assert.ok(P.text().includes('Restaurante creado'), 'premise: the mint creation banner');
  bad.push(...contrastSweep(P, 'created', 'light'), ...contrastSweep(P, 'created', 'dark'));
  assert.deepEqual(bad, []);
});

// ── Codex #637 fold (advisor 12-04 rulings 1–4) ─────────────────────────────────────────────────────────────────────────────
const cfgOf = async (srv, brandId, rid) => { const r = await srv.f.call('adminGetBrand', { body: { brand_id: brandId } }); return r.body.branches.find((b) => b.rid === rid).config; };

test('#637-1: a recovery whose save did NOT land never resubmits the old draft over a newer rev — Codex\'s ready_line repro shows «Alguien más guardó antes»', async () => {
  const srv = server(seedCfg); const G = gate();
  const P = await page({ srv });
  await P.signIn(); await P.open(); await openConfigOf(P);
  [...P.host().querySelectorAll('.rs .rs-crow')][0].click(); await settle(5);
  typeIn(P, 'cfg-items_emoji', '🍕🔥'); await settle(2);
  P.host().querySelector('#cfg-next').click(); await settle(5);
  srv.fault.adminSetConfigSection = [async () => {   // held; then ANOTHER writer changes the hidden ready_line, and ours is lost on the way
    await G.wait();
    const cur = await cfgOf(srv, 'pdv', 'pdv_c');
    const w = await srv.f.call('adminSetConfigSection', { body: { rid: 'pdv_c', section: 'whatsapp_copy', value: { ...WA, ready_line: 'Lista para retirar' }, expected_rev: cur.source_rev } });
    assert.equal(w.status, 200, 'premise: the other writer landed');
    throw new TypeError('Failed to fetch');
  }];
  byText(P, '.rs .btn', 'Guardar').click(); await settle(5);
  await leaveView(P);
  G.open(); await settle(30);
  const G2 = gate(); srv.fault.adminGetBrand = [() => G2.wait()];   // the recovery read is held: the page stays held until it is applied
  await P.open(); await settle(10);
  assert.equal(P.reg().canLeave(), false, 'config: still held while the recovery read is out');
  G2.open(); await settle(80);
  const c = P.state().config;
  assert.equal(c.refusal, 'stale', 'the rev moved: stale, never a resubmittable draft');
  assert.equal(c.draft, null, 'the old draft is gone: re-edit on the fresh version');
  assert.ok(P.text().includes('Alguien más guardó antes'));
  assert.equal(P.n('adminSetConfigSection').length, 1, 'nothing was resent');
  assert.equal((await cfgOf(srv, 'pdv', 'pdv_c')).whatsapp_copy.ready_line, 'Lista para retirar', 'the other writer\'s change stands');
});

test('#637-2: the page stays held until the recovery is APPLIED — leave twice during the rename recovery, return, edit ⇒ no op_conflict', async () => {
  const srv = server(seedThree); const G1 = gate(); const G2 = gate();
  const P = await page({ srv });
  await P.signIn(); await P.open(); await openRenameOf(P);
  await renameToReview(P, 'Pizzería Del Valle SPS');
  const op0 = P.state().rename.opId;
  srv.fault.adminRename = [() => G1.wait()];
  saveName(P); await settle(5);
  await leaveView(P);
  G1.open(); await settle(30);   // the rename lands while the page is away
  srv.fault.adminGetBrand = [() => G2.wait()];   // the recovery read is held
  await P.open(); await settle(10);
  assert.equal(P.reg().canLeave(), false, 'still held while the recovery read is out');
  assert.equal(P.reg().pending(), true);
  await leaveView(P);   // left again mid-recovery
  G2.open(); await settle(30);
  await P.open(); await settle(60);   // the recovery restarts
  const r = P.state().rename;
  assert.ok(r.phase !== 'sending', 'applied');
  assert.notEqual(r.opId, op0, 'the restarted recovery saw the commit and rotated the key');
  assert.equal(P.reg().canLeave(), true);
  await renameToReview(P, 'Pizzería Del Valle Norte');
  saveName(P); await settle(60);
  assert.equal(P.host().querySelector('.rn .rn-errbox'), null, 'no op_conflict');
  assert.equal(P.state().rename.targets[P.state().rename.at].name, 'Pizzería Del Valle Norte');
});

test('#637-3: a dropped continuation keeps its cursor — the box under the rows, the count blank, «Reintentar» resumes from the cursor ⇒ all 51', async () => {
  const w = realWorld();
  for (let i = 0; i < 51; i++) await w.brand(`b${String(i).padStart(3, '0')}`, `Marca ${i}`);
  const srv = server(null, { real: w });
  srv.fault.adminListBrands = ['pass', 'drop'];
  const P = await page({ srv });
  await P.signIn(); await P.open(); await settle(80);
  assert.equal(P.host().querySelectorAll('.rs .rs-q').length, 50);
  assert.ok(P.text().includes('No pudimos cargar todos los restaurantes'), 'the partial box');
  assert.ok(P.text().includes('Revisá tu internet y volvé a intentar.'));
  assert.equal(P.host().querySelector('.rs .rs-sect .rs-cnt').textContent, '', 'never a partial count');
  const box = P.host().querySelector('.rs .rs-refuse'); const rows = [...P.host().querySelectorAll('.rs .rs-q')];
  assert.ok(rows[rows.length - 1].compareDocumentPosition(box) & 4, 'the box sits below the rows');
  [...box.querySelectorAll('button')].find((b) => b.textContent.includes('Reintentar')).click(); await settle(80);
  assert.deepEqual(P.n('adminListBrands').map((c) => c.body), [{}, { after: 'b049' }, { after: 'b049' }], 'resumed from the kept cursor: one read, no restart');
  assert.equal(P.host().querySelectorAll('.rs .rs-q').length, 51);
  assert.equal(P.host().querySelector('.rs .rs-sect .rs-cnt').textContent, '51 restaurantes');
  assert.ok(!P.text().includes('No pudimos cargar'), 'the box is gone');
});
test('#641: an interrupted retry keeps its cursor — page 2 fails → retry → leave mid-request → return → fails again → error + retry → 51 rows', async () => {
  const w = realWorld();
  for (let i = 0; i < 51; i++) await w.brand(`b${String(i).padStart(3, '0')}`, `Marca ${i}`);
  const srv = server(null, { real: w }); const G = gate();
  srv.fault.adminListBrands = ['pass', 'drop'];
  const P = await page({ srv });
  await P.signIn(); await P.open(); await settle(80);
  assert.ok(P.text().includes('No pudimos cargar todos los restaurantes'), 'premise: page 2 failed');
  srv.fault.adminListBrands = [() => G.wait()];
  [...P.host().querySelectorAll('.rs .rs-refuse button')].find((b) => b.textContent.includes('Reintentar')).click(); await settle(10);
  await leaveView(P);
  G.open(); await settle(30);   // the interrupted retry's answer is dropped
  srv.fault.adminListBrands = ['drop'];   // and page 2 fails again on return
  await P.open(); await settle(80);
  assert.deepEqual(P.n('adminListBrands').slice(-1)[0].body, { after: 'b049' }, 'the return resumes from the kept cursor, never page 1');
  assert.ok(P.text().includes('No pudimos cargar todos los restaurantes'), 'the failure on return shows the box');
  assert.equal(P.host().querySelector('.rs .rs-sect .rs-cnt').textContent, '', 'still no partial count');
  [...P.host().querySelectorAll('.rs .rs-refuse button')].find((b) => b.textContent.includes('Reintentar')).click(); await settle(80);
  assert.equal(P.host().querySelectorAll('.rs .rs-q').length, 51);
  assert.equal(P.host().querySelector('.rs .rs-sect .rs-cnt').textContent, '51 restaurantes');
  assert.ok(!P.text().includes('No pudimos cargar'), 'the box is gone');
});
test('#641: a first load left between pages resumes from its cursor on return (never a silent re-read from page 1)', async () => {
  const w = realWorld();
  for (let i = 0; i < 51; i++) await w.brand(`b${String(i).padStart(3, '0')}`, `Marca ${i}`);
  const srv = server(null, { real: w }); const G = gate();
  srv.fault.adminListBrands = ['pass', () => G.wait()];
  const P = await page({ srv });
  await P.signIn(); await P.open(); await settle(60);
  assert.equal(P.host().querySelectorAll('.rs .rs-q').length, 50, 'premise: page 1 drawn, page 2 out');
  await leaveView(P);
  G.open(); await settle(30);
  srv.fault.adminListBrands = ['drop'];
  await P.open(); await settle(80);
  assert.deepEqual(P.n('adminListBrands').slice(-1)[0].body, { after: 'b049' }, 'resumed from the cursor');
  assert.ok(P.text().includes('No pudimos cargar todos los restaurantes'), 'its failure shows the box');
});
for (const [path, go] of [
  ['open a restaurant', async (P) => { [...P.host().querySelectorAll('.rs .rs-q')][0].click(); await settle(60); assert.equal(P.state().page, 'detail', 'premise: the detail is open'); }],
  ['«Crear restaurante»', async (P) => { P.btn('Crear restaurante').click(); await settle(10); assert.equal(P.state().page, 'create', 'premise: the create flow is open'); }],
]) {
  test(`#646: ${path} during a pending retry, then back to Restaurantes ⇒ resumes from the cursor ⇒ 51 rows`, async () => {
    const w = realWorld();
    for (let i = 0; i < 51; i++) await w.brand(`b${String(i).padStart(3, '0')}`, `Marca ${i}`);
    const srv = server(null, { real: w }); const G = gate();
    srv.fault.adminListBrands = ['pass', 'drop'];
    const P = await page({ srv });
    await P.signIn(); await P.open(); await settle(80);
    assert.ok(P.text().includes('No pudimos cargar todos los restaurantes'), 'premise: page 2 failed');
    srv.fault.adminListBrands = [() => G.wait()];
    [...P.host().querySelectorAll('.rs .rs-refuse button')].find((b) => b.textContent.includes('Reintentar')).click(); await settle(10);
    const before = P.n('adminListBrands').length;
    await go(P);
    P.host().querySelector('.rs-back').click(); await settle(80);
    assert.equal(P.state().page, 'list', 'premise: back on Restaurantes');
    assert.deepEqual(P.n('adminListBrands').slice(before).map((c) => c.body), [{ after: 'b049' }], 'the return resumed from the cursor: ONE new read');
    assert.equal(P.host().querySelectorAll('.rs .rs-q').length, 51);
    assert.equal(P.host().querySelector('.rs .rs-sect .rs-cnt').textContent, '51 restaurantes');
    G.open(); await settle(30);   // the obsolete retry's answer changes nothing
    assert.equal(P.host().querySelectorAll('.rs .rs-q').length, 51);
  });
}
test('#637-3: a failed FIRST load shows «No pudimos cargar los restaurantes» with the same body — no «escribinos» (the reader is Sherpa)', async () => {
  const srv = server(seedThree); srv.fault.adminListBrands = ['drop'];
  const P = await page({ srv });
  await P.signIn(); await P.open(); await settle(40);
  const box = P.host().querySelector('.rs .rs-refuse');
  assert.ok(box, 'the rose refuse box');
  assert.equal(box.querySelector('b').textContent, 'No pudimos cargar los restaurantes');
  assert.ok(!box.classList.contains('rs-beside') && !box.querySelector(':scope > svg circle'), 'crop frame B: the triangle form, not frame A\'s');
  assert.ok(box.querySelector(':scope > span > .rs-acts'), 'crop frame B: «Reintentar» sits BELOW the text, inside it');
  assert.ok(box.textContent.includes('Revisá tu internet y volvé a intentar.'));
  assert.ok(!/escribinos/i.test(P.text()));
});
test('#637-3: no G6 admin copy says «escribinos» (advisor 12-04: the reader IS Sherpa)', () => {
  for (const f of ['restaurantes.js', 'restaurantes-logic.js', 'restaurantes-config-logic.js']) assert.ok(!/escribinos/i.test(readFileSync(join(DIR, f), 'utf8')), f);
});

test('#637-3 SBS: the list error boxes breathe like the crop — a gap above (after the lede or the last row) and before the legend', async () => {
  const css = readFileSync(join(DIR, 'styles.css'), 'utf8');
  const px = (e, p) => parseFloat(e.ownerDocument.defaultView.getComputedStyle(e)[p]) || 0;
  { const srv = server(seedThree); srv.fault.adminListBrands = ['drop'];
    const P = await page({ srv }); await P.signIn(); await P.open(); await settle(40);
    const st = P.d.createElement('style'); st.textContent = css; P.d.head.append(st);
    const box = P.host().querySelector('.rs > .rs-refuse');
    assert.ok(box && box.previousElementSibling.classList.contains('rs-top'), 'premise: the box follows the header');
    assert.ok(px(box, 'marginTop') >= 12, `first load: a gap under the lede (${px(box, 'marginTop')}px)`); }
  { const w = realWorld();
    for (let i = 0; i < 51; i++) await w.brand(`b${String(i).padStart(3, '0')}`, `Marca ${i}`);
    const srv = server(null, { real: w }); srv.fault.adminListBrands = ['pass', 'drop'];
    const P = await page({ srv }); await P.signIn(); await P.open(); await settle(80);
    const st = P.d.createElement('style'); st.textContent = css; P.d.head.append(st);
    const box = P.host().querySelector('.rs > .rs-refuse');
    assert.ok(box && box.previousElementSibling.classList.contains('rs-q'), 'premise: the box follows the last row');
    assert.ok(px(box, 'marginTop') >= 12, `partial: a gap under the last row (${px(box, 'marginTop')}px)`);
    assert.ok(px(box.nextElementSibling, 'marginTop') >= 20, `partial: the legend keeps its distance (${px(box.nextElementSibling, 'marginTop')}px)`); }
});
test('#637-4: later pages are APPENDED — a focused page-1 row keeps focus when page 2 arrives', async () => {
  const w = realWorld();
  for (let i = 0; i < 51; i++) await w.brand(`b${String(i).padStart(3, '0')}`, `Marca ${i}`);
  const srv = server(null, { real: w }); const G = gate();
  srv.fault.adminListBrands = ['pass', () => G.wait()];
  const P = await page({ srv });
  await P.signIn(); await P.open(); await settle(60);
  const first = P.host().querySelector('.rs .rs-q'); first.focus();
  assert.equal(P.d.activeElement, first, 'premise: focused');
  G.open(); await settle(80);
  assert.equal(P.host().querySelectorAll('.rs .rs-q').length, 51, 'premise: page 2 is in');
  assert.ok(first.isConnected, 'the row was kept, not rebuilt');
  assert.equal(P.d.activeElement, first, 'focus is unchanged');
  assert.equal(P.host().querySelector('.rs .rs-sect .rs-cnt').textContent, '51 restaurantes');
});

test('16b: at 390 px the target choice is a list, never a crammed row (the stylesheet rule)', () => {
  const css = readFileSync(join(DIR, 'styles.css'), 'utf8');
  assert.match(css, /@media\(max-width:920px\)\{[^]*?\.rn \.rn-pick\{display:flex;flex-direction:column;width:100%\}/, 'the phone rule turns the choice into a column');
});

test('[PROVISIONAL] the brand variant counts to 80, a branch to 60 (5f S3); 61 is fine for a brand, too long for a branch', async () => {
  const P = await page({ srv: server(seedThree) });
  await P.signIn(); await P.open(); await openRenameOf(P);
  typeName(P, 'x'.repeat(61)); await settle(2);
  assert.equal(P.host().querySelector('.rn .rn-cnt').textContent, '61 / 80');
  assert.equal(barBtn(P, 'Revisar cambio').disabled, false);
  pickBtns(P)[1].click(); await settle(5);
  typeName(P, 'x'.repeat(61)); await settle(2);
  assert.equal(P.host().querySelector('.rn .rn-cnt').textContent, '61 / 60');
  assert.ok(P.text().includes('Usá hasta 60 caracteres.'));
  assert.equal(barBtn(P, 'Revisar cambio').disabled, true);
});

// ── «Configuración de plataforma» (G6-c frames 1, 3, 4 + G6-e E5) — PROVISIONAL on 5f's firm S1 read + S2 bodies/refusals ────────
const WA = { items_emoji: '🍕', ready_line: '¡Tu pizza está lista! 🍕', ack_emoji: '🍕' };
const RT = { cold_start_min: 18, has_items_schema: true };
const seedCfg = (s) => { seedThree(s); s.config('pdv_c', { whatsapp_copy: WA, ready_time: RT }); };
async function openConfigOf(P) {
  [...P.host().querySelectorAll('.rs-q')][0].click(); await settle(60);
  [...P.host().querySelectorAll('.rs-entry')].find((b) => b.textContent.includes('Configuración de plataforma')).click(); await settle(10);
}
const segBtns = (P) => [...P.host().querySelectorAll('.rs .rs-seg button')];
const byText = (P, sel, t) => [...P.host().querySelectorAll(sel)].find((b) => b.textContent.trim() === t);
const typeIn = (P, id, v) => { const i = P.host().querySelector(`#${id}`); i.value = v; i.dispatchEvent(new P.w.Event('input')); };

test('[PROVISIONAL] frame 1: a configured branch shows «Publicado · Versión N» and its two rows as data; an unconfigured one shows ONE «Sin configurar» row', async () => {
  const P = await page({ srv: server(seedCfg) });
  await P.signIn(); await P.open(); await openConfigOf(P);
  assert.deepEqual(segBtns(P).map((b) => b.textContent), ['Centro', 'Col. Trejo']);
  assert.deepEqual([statusOf(P).chip, statusOf(P).version], ['Publicado', `Versión${NB}1`]);
  assert.ok(P.text().includes('18 min de base · predicción por producto activada'));
  assert.equal(P.host().querySelectorAll('.rs .rs-crow').length, 2);
  segBtns(P)[1].click(); await settle(5);
  assert.equal(P.host().querySelectorAll('.rs .rs-crow.rs-unset').length, 1, 'no section rows before init: no defaults exist');
  assert.ok(byText(P, '.rs .rs-crow.rs-unset .btn', 'Configurar por primera vez'));
  assert.ok(P.host().querySelector('.rs .rs-lede').textContent.includes(': sus recompensas, los mensajes de WhatsApp que recibe el cliente y el tiempo base de «listo».'), 'the lede names them (G6-c mockup frame 1, word for word)');
  assert.equal(P.host().querySelector('.rs .rs-crow .rs-t b') && P.host().querySelector('.rs .rs-crow .rs-t b').textContent, 'Col. Trejo', 'no rewards row: B6 is undecided (rule 8)');
});

test('[PROVISIONAL] E5 gate (advisor 12-03): «Configurar por primera vez» is drawn but disabled with the quiet line until the ready_line answer; nothing is sent', async () => {
  const P = await page({ srv: server(seedCfg) });
  await P.signIn(); await P.open(); await openConfigOf(P);
  segBtns(P)[1].click(); await settle(5);
  const b = byText(P, '.rs .rs-crow.rs-unset .btn', 'Configurar por primera vez');
  assert.ok(b && b.disabled, 'no admin-authored ready_line can exist yet, and no default may be invented');
  assert.ok(P.text().includes('Disponible cuando se defina la frase de «en camino».'));
  b.click(); await settle(5);
  assert.equal(P.n('adminInitConfig').length, 0);
  assert.equal(P.host().querySelector('#cfg-next'), null, 'the builder never opens');
});

test('[PROVISIONAL] frame 3: a section save sends ONE whole section bound to the source_rev read; stale shows the box and keeps no draft', async () => {
  const srv = server(seedCfg);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await openConfigOf(P);
  [...P.host().querySelectorAll('.rs .rs-crow')][0].click(); await settle(5);
  assert.equal(P.host().querySelector('#cfg-next').disabled, true, 'no change, nothing to review');
  assert.equal(P.host().querySelector('#cfg-ready_line'), null, 'ready_line is on hold: never shown (advisor 12-03)');
  typeIn(P, 'cfg-items_emoji', '🍕🔥'); await settle(2);
  P.host().querySelector('#cfg-next').click(); await settle(5);
  assert.ok(P.host().querySelector('.rs .rs-dchip.rs-chg'), 'the changed phrase is marked');
  byText(P, '.rs .btn', 'Guardar').click(); await settle(60);
  assert.deepEqual(P.n('adminSetConfigSection')[0].body, { rid: 'pdv_c', section: 'whatsapp_copy', value: { ...WA, items_emoji: '🍕🔥' }, expected_rev: 1 });   // ready_line passes through unchanged
  assert.deepEqual([statusOf(P).chip, statusOf(P).version], ['Publicado', `Versión${NB}2`]);
  [...P.host().querySelectorAll('.rs .rs-crow')][1].click(); await settle(5);
  byText(P, '.rs .step button', '+').click(); await settle(2);
  P.host().querySelector('#cfg-next').click(); await settle(5);
  srv.f.call('adminSetConfigSection', { body: { rid: 'pdv_c', section: 'ready_time', value: { cold_start_min: 25, has_items_schema: true }, expected_rev: 2 } });
  byText(P, '.rs .btn', 'Guardar').click(); await settle(60);
  assert.equal(P.n('adminSetConfigSection').at(-1).body.expected_rev, 2);
  assert.ok(P.text().includes('Alguien más guardó antes'));
  assert.ok(P.text().includes('25 min de base'), 'the fresh version shows; the draft is not kept');
});

// ── G6 S2 wire (5f 13a55a2ed, advisor 12-05): «Publicar ahora», the status line, the founding branch — on 5f's REAL endpoints ──────
// the status line as drawn (G6-c frame 1): the chip, «Versión N», the sub-line, and «Publicar ahora» only on the drift line
function statusOf(P) {
  const s = P.host().querySelector('.rs .rs-cstatus'); if (!s) return null;
  const chipEl = s.querySelector('.rs-chip'); const v = s.querySelector('b'); const sub = s.querySelector('.rs-sub'); const pub = byText(P, '.rs .rs-cstatus .rs-act', 'Publicar ahora');
  return { chip: chipEl ? chipEl.textContent.trim() : null, version: v ? v.textContent : null, sub: sub ? sub.textContent : null, drift: s.classList.contains('rs-drift'), pub };
}
async function realConfig({ generate = true, before = null } = {}) {
  const w = realWorld();
  const c = await w.brand('pdv', 'Pizzería Del Valle', 'Centro'); await w.materialize(c);
  await w.configure(c, { whatsapp_copy: WA, ready_time: RT }, { generate });
  if (before) await before(w, c);
  const srv = server(null, { real: w });
  const P = await page({ srv });
  await P.signIn(); await P.open(); await settle(60); await openConfigOf(P); await settle(30);
  return { w, c, srv, P };
}
test('[S2 REAL] a source never projected: the drift line «Cambios sin publicar · Versión 1 · guardada …» (no «la app sigue usando»); «Publicar ahora» sends ONE write bound to the rev read ⇒ «Publicado»', async () => {
  const { c, srv, P } = await realConfig({ generate: false });
  const s = statusOf(P);
  assert.deepEqual([s.chip, s.version, s.drift], ['Cambios sin publicar', `Versión${NB}1`, true]);
  const G = gate(); srv.fault.adminPublishConfig = [() => G.wait()];
  assert.match(s.sub, /^· guardada el [^·]+$/, 'never projected ⇒ only the «guardada» phrase (advisor 12-05); the drift line names nobody (drawn literally)');
  assert.ok(s.pub && !s.pub.disabled, '«Publicar ahora» is live');
  s.pub.click(); await settle(2);
  assert.equal(P.reg().canLeave(), false, 'the page is held while the publish is out');
  assert.equal(statusOf(P).pub.disabled, true, 'no second publish while one is out');
  G.open(); await settle(60);
  assert.deepEqual(P.n('adminPublishConfig').map((x) => x.body), [{ rid: c, expected_rev: 1 }]);
  const t = statusOf(P);
  assert.deepEqual([t.chip, t.version, t.drift, t.pub], ['Publicado', `Versión${NB}1`, false, undefined]);
  assert.match(t.sub, /^· guardada por Sherpa el .+ · la app usa esta versión$/, 'no saved_by (the CLI writer) ⇒ «Sherpa»');
  assert.equal(P.reg().canLeave(), true);
});
test('[S2 REAL] published_rev (5f 13a55a2ed): another admin\'s unpublished save ⇒ «Versión 2 · guardada … · la app sigue usando la versión 1», no name on the drift line', async () => {
  const { P } = await realConfig({ before: (w, rid) => w.save(rid, 'ready_time', { cold_start_min: 25, has_items_schema: true }) });
  const s = statusOf(P);
  assert.deepEqual([s.chip, s.version, s.drift], ['Cambios sin publicar', `Versión${NB}2`, true]);
  assert.match(s.sub, new RegExp(`^· guardada el [^·]+ · la app sigue usando la versión${NB}1$`));
  assert.ok(!s.sub.includes('Ana'), 'the drift line names nobody (drawn literally)');
});
test('[S2 REAL] a page save stamps the admin: «Versión 2 · guardada por Daniel R. el … · la app usa esta versión» (saved_by from the token name)', async () => {
  const { P } = await realConfig();
  [...P.host().querySelectorAll('.rs .rs-crow')][0].click(); await settle(5);
  typeIn(P, 'cfg-items_emoji', '🍕🔥'); await settle(2);
  P.host().querySelector('#cfg-next').click(); await settle(5);
  byText(P, '.rs .btn', 'Guardar').click(); await settle(80);
  const s = statusOf(P);
  assert.deepEqual([s.chip, s.version], ['Publicado', `Versión${NB}2`]);
  assert.match(s.sub, /^· guardada por Daniel R\. el .+ · la app usa esta versión$/);
});
test('[S2 REAL] publish 409 stale (another admin saved after the read) ⇒ the approved stale box, the fresh «Versión 2», nothing projected, no resend', async () => {
  const { w, c, P } = await realConfig({ generate: false });
  await w.save(c, 'ready_time', { cold_start_min: 25, has_items_schema: true });   // Ana's save, after the page read rev 1
  statusOf(P).pub.click(); await settle(80);
  assert.equal(P.n('adminPublishConfig').length, 1, 'never resent over the newer version');
  assert.ok(P.text().includes('Alguien más guardó antes'));
  const s = statusOf(P);
  assert.deepEqual([s.chip, s.version], ['Cambios sin publicar', `Versión${NB}2`]);
  assert.ok(P.text().includes('25 min de base'));
});
test('[S2 REAL] publish 409 projection_conflict ⇒ crop W4W2U8Jd frame A under the drift line; «Volver a intentar» re-sends with the re-read rev', async () => {
  const { c, P } = await realConfig({ before: (w, rid) => w.tamperProjection(rid) });   // the projection carries v1 with other fields: written outside the generator
  assert.equal(statusOf(P).chip, 'Cambios sin publicar', 'premise: the checker reports the drift');
  statusOf(P).pub.click(); await settle(80);
  const box = P.host().querySelector('.rs .rs-refuse');
  assert.ok(box, 'the rose box');
  assert.equal(box.querySelector('b').textContent, `No se pudo publicar la versión${NB}1`);
  assert.ok(box.textContent.includes('Los cambios están guardados, pero la app no usa esta versión. Probá de nuevo.'), 'the approved body (owner 12-05)');
  assert.ok(P.host().querySelector('.rs .rs-cstatus').compareDocumentPosition(box) & 4, 'the box sits under the status line');
  assert.ok(box.querySelector(':scope > svg circle'), 'D2: the drawn alert-circle icon');
  assert.deepEqual([...box.children].map((k) => k.tagName.toLowerCase() + (k.className && typeof k.className === 'string' ? '.' + k.className : '')), ['svg', 'span', 'div.rs-acts'], 'D2: the action sits BESIDE the text (right at desktop, indented on a phone), not inside it');
  const dot = P.host().querySelector('.rs .rs-cstatus .rs-chip > i.rs-cdot');
  assert.ok(dot && dot === P.host().querySelector('.rs .rs-cstatus .rs-chip').firstChild, 'D1: the chip leads with its drawn dot');
  byText(P, '.rs .rs-refuse .btn', 'Volver a intentar').click(); await settle(80);
  assert.deepEqual(P.n('adminPublishConfig').map((x) => x.body), [{ rid: c, expected_rev: 1 }, { rid: c, expected_rev: 1 }]);
  assert.ok(P.host().querySelector('.rs .rs-refuse'), 'still refused: the box stays until a retry works');
});
test('[S2 REAL] publish audit_voided ⇒ the SAME request again; a lost answer ⇒ the read decides (published, never resent)', async () => {
  const a = await realConfig({ generate: false });
  a.srv.fault.adminPublishConfig = ['void'];
  statusOf(a.P).pub.click(); await settle(80);
  assert.deepEqual(a.P.n('adminPublishConfig').map((x) => x.body), [{ rid: a.c, expected_rev: 1 }, { rid: a.c, expected_rev: 1 }]);
  assert.equal(statusOf(a.P).chip, 'Publicado');
  const b = await realConfig({ generate: false });
  b.srv.fault.adminPublishConfig = ['afterDrop'];
  statusOf(b.P).pub.click(); await settle(80);
  assert.equal(b.P.n('adminPublishConfig').length, 1, 'the commit landed: nothing resent');
  assert.equal(statusOf(b.P).chip, 'Publicado');
  assert.equal(b.P.reg().canLeave(), true);
});
test('[S2 REAL] a publish answer lost while another admin saved ⇒ the read decides: the source moved ⇒ the stale box, never a resend', async () => {
  const { w, c, srv, P } = await realConfig({ generate: false });
  srv.fault.adminPublishConfig = [async () => { await w.save(c, 'ready_time', { cold_start_min: 25, has_items_schema: true }); throw new TypeError('Failed to fetch'); }];   // lost on the way; Ana saves meanwhile
  statusOf(P).pub.click(); await settle(80);
  assert.equal(P.n('adminPublishConfig').length, 1, 'never resent over the newer version');
  assert.ok(P.text().includes('Alguien más guardó antes'), 'the approved stale box');
  assert.deepEqual([statusOf(P).chip, statusOf(P).version], ['Cambios sin publicar', `Versión${NB}2`]);
  assert.equal(P.reg().canLeave(), true);
});
test('[S2 REAL] publish refusals keep their meaning: init_required ⇒ the first-time row; not_found ⇒ back to the brand', async () => {
  const a = await realConfig({ generate: false });
  a.srv.fault.adminPublishConfig = [{ status: 409, body: { error: 'init_required' } }];
  statusOf(a.P).pub.click(); await settle(80);
  assert.equal(a.P.host().querySelector('.rs .rs-refuse'), null, 'no box: the re-read shows the state');
  assert.equal(a.P.state().config.phase, null);
  const b = await realConfig({ generate: false });
  b.srv.fault.adminPublishConfig = [{ status: 404, body: { error: 'not_found' } }];
  statusOf(b.P).pub.click(); await settle(80);
  assert.equal(b.P.state().config, null, 'the config page is left');
  assert.ok(b.P.host().querySelector('.rs .rs-entry'), 'the brand detail is back');
});

test('16b: at 390 px the branch segment fills the width and a config row stacks title/value (the stylesheet rule)', () => {
  const css = readFileSync(join(DIR, 'styles.css'), 'utf8');
  assert.match(css, /\.rs \.rs-seg\{display:flex;width:100%\}/);
  assert.match(css, /\.rs \.rs-crow\{grid-template-columns:minmax\(0,1fr\) auto;grid-template-areas:"t go" "v v"/);
});

// ── S1 RE-PIN (advisor 12-03): the list / detail / config-overview reads from 5f's REAL cores (77d805fa4 + #610 fold 969e7b6ba), worlds by the REAL writers ──
async function worldThree() {
  const w = realWorld();
  const c = await w.brand('pdv', 'Pizzería Del Valle', 'Centro'); await w.materialize(c); await w.draft('pdv', 'Col. Trejo');
  await w.owner('pdv', 'ownerAA'); await w.manager('pdv', 'ownerAA', 'mgr001', [c]);
  await w.configure(c, { whatsapp_copy: WA, ready_time: RT });
  await w.brand('bv', 'Brasas del Valle', 'Centro');
  await w.invalid('zz_roto');
  return { w, c };
}
test('[S1 REAL] the list: chips derived by the server (pending / draft), the invalid record as a plain row, no readiness summary yet (S5)', async () => {
  const { w } = await worldThree();
  const P = await page({ srv: server(null, { real: w }) });
  await P.signIn(); await P.open(); await settle(60);
  const rows = [...P.host().querySelectorAll('.rs-q')];
  assert.deepEqual(rows.map((r) => r.querySelector('.rs-who').textContent), ['Brasas del Valle', 'Pizzería Del Valle', 'zz_roto'], 'key order from the real page query');
  assert.deepEqual(rows.slice(0, 2).map((r) => r.querySelector('.rs-chip').textContent), ['Borrador', 'Por activar']);
  assert.deepEqual(rows.map((r) => r.querySelector('.rs-n').textContent), [`1${NB}sucursal`, `2${NB}sucursales`, ''], 'branches.total: the draft Col. Trejo counts (approved mockup v5)');
  assert.equal(rows[2].tagName, 'DIV', 'the invalid record is never clickable');
  assert.equal(rows[2].querySelector('.rs-chip'), null);
  assert.deepEqual(P.n('adminListBrands').map((x) => x.body), [{}], 'the strict body: no keys on the first page');
});
test('[S1 REAL] the detail: the real branch rows and team counts render; a retired-free brand parses whole', async () => {
  const { w } = await worldThree();
  const P = await page({ srv: server(null, { real: w }) });
  await P.signIn(); await P.open(); await settle(60);
  [...P.host().querySelectorAll('.rs-q')][1].click(); await settle(80);
  assert.ok(P.text().includes('Pizzería Del Valle'));
  assert.ok(P.text().includes('Centro'));
  assert.equal(P.host().querySelector('.rs .rs-refuse'), null, 'the real shape parses: no «No pudimos cargar»');
  assert.deepEqual(P.n('adminGetBrand')[0].body, { brand_id: 'pdv' });
});
test('[S1 REAL] a non-admin (a merchant\'s token) gets the server\'s 403 ⇒ «No tenés acceso», nothing cached', async () => {
  const { w } = await worldThree();
  const srv = server(null, { real: w }); srv.token = 'TK-merchant';
  const P = await page({ srv });
  await P.signIn(); await P.open(); await settle(60);
  assert.ok(P.text().includes('No tenés acceso a esta sección.'));
});
test('[S1 REAL] the config overview reads the real per-branch config: generated ⇒ «Publicado · Versión 1»; no source ⇒ «Sin configurar»', async () => {
  const w = realWorld();
  const c = await w.brand('pdv', 'Pizzería Del Valle', 'Centro'); await w.materialize(c);
  await w.configure(c, { whatsapp_copy: WA, ready_time: RT });
  const P = await page({ srv: server(null, { real: w }) });
  await P.signIn(); await P.open(); await settle(60);
  [...P.host().querySelectorAll('.rs-q')][0].click(); await settle(80);
  [...P.host().querySelectorAll('.rs-entry')].find((b) => b.textContent.includes('Configuración de plataforma')).click(); await settle(10);
  assert.deepEqual([statusOf(P).chip, statusOf(P).version], ['Publicado', `Versión${NB}1`], 'drift in_sync from the real checker');
  assert.ok(P.text().includes('18 min de base · predicción por producto activada'));
  const w2 = realWorld(); await w2.brand('bv', 'Brasas del Valle', 'Centro');
  const P2 = await page({ srv: server(null, { real: w2 }) });
  await P2.signIn(); await P2.open(); await settle(60);
  [...P2.host().querySelectorAll('.rs-q')][0].click(); await settle(80);
  [...P2.host().querySelectorAll('.rs-entry')].find((b) => b.textContent.includes('Configuración de plataforma')).click(); await settle(10);
  assert.equal(P2.host().querySelectorAll('.rs .rs-crow.rs-unset').length, 1, 'drift unconfigured from the real checker');
});
test('[S1 REAL] a brand over the cap: the list shows «—» (total null, never a number); its detail is refused brand_too_large ⇒ the family copy, no retry', async () => {
  const w = realWorld();
  await w.brand('gr', 'Grande', 'Centro'); for (let i = 1; i <= w.CAP; i++) await w.draft('gr', `Rama ${i}`);   // CAP + 1 branch records
  await w.brand('pq', 'Pequeña', 'Centro');
  const P = await page({ srv: server(null, { real: w }) });
  await P.signIn(); await P.open(); await settle(60);
  const rows = [...P.host().querySelectorAll('.rs-q')];
  assert.deepEqual(rows.map((r) => [r.querySelector('.rs-who').textContent, r.querySelector('.rs-n').textContent]), [['Grande', '—'], ['Pequeña', `1${NB}sucursal`]]);
  rows[0].click(); await settle(80);
  assert.deepEqual(P.n('adminGetBrand').map((x) => x.body), [{ brand_id: 'gr' }]);
  assert.ok(P.text().includes('No se pudo completar.'), 'the generic family refusal (advisor: no new copy)');
  assert.equal([...P.host().querySelectorAll('.rs button')].some((b) => b.textContent.includes('Reintentar')), false, 'definitive: no retry');
});
test('[S2 PARITY] a refused config field: the fake answers exactly S2\'s real { error: platform_config_invalid, field } (never the provisional «code:field»)', async () => {
  const w = realWorld();
  const c = await w.brand('pdv', 'Pizzería Del Valle', 'Centro'); await w.materialize(c);
  await w.configure(c, { whatsapp_copy: WA, ready_time: RT });
  const bad = { rid: c, section: 'whatsapp_copy', value: { ...WA, items_emoji: '' }, expected_rev: 1 };
  const real = await w.call('adminSetConfigSection', bad);
  const f = makeContractFake(); f.seed.brand({ id: 'pdv', name: 'Pizzería Del Valle', branches: [{ rid: c, name: 'Centro', lifecycle: 'staged' }] }); f.seed.config(c, { whatsapp_copy: WA, ready_time: RT });
  const fake = f.call('adminSetConfigSection', { body: bad });
  assert.deepEqual([real.status, real.body.error, real.body.field], [400, 'platform_config_invalid', 'whatsapp_copy.items_emoji'], 'premise: the real refusal');
  assert.deepEqual([fake.status, fake.body.error, fake.body.field], [real.status, real.body.error, real.body.field]);
});

test('[G6-c f1 FOOTNOTE] the drawn footnote sits under the rows, word for word (missed at G6-a; advisor 12-06, rule 14)', async () => {
  const { P } = await realConfig();
  const FOOT = 'Cada cambio se guarda como una versión nueva y se publica a la app en el mismo paso. Si algo queda sin publicar, acá lo ves y lo publicás.';
  const f = P.host().querySelector('.rs .rs-cfoot .rs-cfn');
  assert.ok(f, 'the footnote is drawn');
  assert.equal(f.textContent, FOOT);
  const rows = [...P.host().querySelectorAll('.rs .rs-crow')];
  assert.ok(rows.length && rows[rows.length - 1].compareDocumentPosition(f) & 4, 'under the last row');
});

test('[#682-2 PARITY] a publish then a DEFERRED save: the fake keeps published_rev / published_at exactly as the real read does (values, not keys)', async () => {
  const w = realWorld();
  const c = await w.brand('pdv', 'Pizzería Del Valle', 'Centro'); await w.materialize(c);
  await w.configure(c, { whatsapp_copy: WA, ready_time: RT });
  const rowOf = (r) => r.body.branches.find((b) => b.rid === c).config;
  const realBefore = rowOf(await w.call('adminGetBrand', { brand_id: 'pdv' }));
  await w.save(c, 'ready_time', { cold_start_min: 25, has_items_schema: true });
  const real = rowOf(await w.call('adminGetBrand', { brand_id: 'pdv' }));
  const f = makeContractFake(); f.seed.brand({ id: 'pdv', name: 'Pizzería Del Valle', branches: [{ rid: c, name: 'Centro', lifecycle: 'staged' }] });
  assert.equal(f.call('adminInitConfig', { body: { rid: c, expected_rev: null, value: { whatsapp_copy: WA, ready_time: RT } } }).status, 200);
  const fakeRow = () => f.call('adminGetBrand', { body: { brand_id: 'pdv' } }).body.branches.find((b) => b.rid === c).config;
  const fakeBefore = fakeRow();
  f.seed.publishNow(false);
  assert.equal(f.call('adminSetConfigSection', { body: { rid: c, section: 'ready_time', value: { cold_start_min: 25, has_items_schema: true }, expected_rev: 1 } }).status, 200);
  const fake = fakeRow();
  const view = (x, before) => [x.source_rev, x.drift, x.published_rev, typeof x.published_at, x.published_at === before.published_at];
  assert.deepEqual(view(real, realBefore), [2, 'behind', 1, 'number', true], 'premise: the real read after a deferred save');
  assert.deepEqual(view(fake, fakeBefore), view(real, realBefore), 'the fake answers the same VALUES');
});

test('[S1 PARITY] the provisional fake answers the S1 reads in the REAL key shapes (never laxer); its extras are exactly the named later-slice keys', async () => {
  const { w, c } = await worldThree();
  const real = await w.call('adminGetBrand', { brand_id: 'pdv' }); const realList = await w.call('adminListBrands', {});
  const f = makeContractFake(); f.seed.brand({ id: 'pdv', name: 'Pizzería Del Valle', branches: [{ rid: 'pdv_c', name: 'Centro', lifecycle: 'staged' }, { rid: 'pdv_t', name: 'Col. Trejo', lifecycle: 'draft' }], owners: 1, managers: 1 });
  const fake = f.call('adminGetBrand', { body: { brand_id: 'pdv' } }); const fakeList = f.call('adminListBrands', { body: {} });
  const keys = (o) => Object.keys(o).sort();
  const LATER = new Set(['owner_invite', 'last_change', 'ready_summary', 'outcome']);   // S4 / S2 / S5, and the fake's ok() wrapper (Codex #851-3: projection is no longer allowed extra — the real detail states it, the real list omits it)
  const extra = (fk, rk) => fk.filter((k) => !rk.includes(k) && !LATER.has(k));
  const missing = (fk, rk) => rk.filter((k) => !fk.includes(k));
  assert.deepEqual(missing(keys(fake.body), keys(real.body)), [], 'detail top-level');
  assert.deepEqual(extra(keys(fake.body), keys(real.body)), []);
  assert.deepEqual(missing(keys(fake.body.brand), keys(real.body.brand)), [], 'brand');
  assert.deepEqual(missing(keys(fake.body.team), keys(real.body.team)), [], 'team (people)');
  const rRow = (lc) => real.body.branches.find((b) => b.lifecycle === lc); const fRow = (lc) => fake.body.branches.find((b) => b.lifecycle === lc);
  assert.ok(rRow('draft') && rRow('staged') && fRow('draft') && fRow('staged'), 'both worlds carry a draft and a staged row');
  assert.deepEqual(missing(keys(fRow('draft')), keys(rRow('draft'))), [], 'draft row');
  assert.deepEqual(missing(keys(fRow('staged')), keys(rRow('staged'))), [], 'staged row');
  assert.deepEqual([extra(keys(fRow('draft')), keys(rRow('draft'))), extra(keys(fRow('staged')), keys(rRow('staged')))], [[], []], 'no row key the real read lacks (#610: no live_orders)');
  assert.deepEqual([missing(keys(fRow('staged').config), keys(rRow('staged').config)), extra(keys(fRow('staged').config), keys(rRow('staged').config))], [[], []], 'config (S2: saved_at, saved_by, published_at, published_rev — 5f 13a55a2ed)');
  assert.deepEqual([typeof fRow('draft').is_founding, typeof fRow('staged').is_founding], ['boolean', 'boolean'], 'is_founding on every row (S2)');
  const rList = realList.body.brands.find((b) => b.brand_id === 'pdv'); const fList = fakeList.body.brands[0];
  assert.deepEqual([missing(keys(fList), keys(rList)), extra(keys(fList), keys(rList))], [[], []], 'list row');
  assert.deepEqual([keys(fList.branches), fList.branches.total, rList.branches.total], [keys(rList.branches), 2, 2], 'the list counts: the same keys, the same total for the same brand');
  assert.ok(c);
});

// ── G6-b «Nombre» on 5f's REAL S3 adminRename (925eb355f), in the S1 world (re-pins the [PROVISIONAL] rename cells) ───────────────
const nameOf = async (w, kind, id) => (kind === 'brand' ? (await w.db.ref(`brands/${id}/name`).once('value')).val() : (await w.db.ref(`restaurants/${id}/identity/location_name`).once('value')).val());
async function renameTo(P, pick, name) {
  pickBtns(P)[pick].click(); await settle(5);
  typeName(P, name); await settle(2);
  barBtn(P, 'Revisar cambio').click(); await settle(5);
  saveName(P); await settle(80);
}
test('[S3 REAL] a branch rename: ONE write bound to the identity version read; the REAL writer stores it; «Nombre guardado»', async () => {
  const { w, c } = await worldThree();
  const P = await page({ srv: server(null, { real: w }) });
  await P.signIn(); await P.open(); await settle(60); await openRenameOf(P, 1); await settle(60);
  await renameTo(P, 1, 'Centro Histórico');
  assert.deepEqual(P.n('adminRename').map((x) => ({ ...x.body, op_id: 'x' })), [{ op_id: 'x', kind: 'branch', id: c, name: 'Centro Histórico', expected: 1 }]);
  assert.equal(await nameOf(w, 'branch', c), 'Centro Histórico', 'the REAL writer stored it');
  assert.ok(P.text().includes('Nombre · Centro Histórico'));
  assert.ok(P.host().querySelector('.toast'), '«Nombre guardado»');
  assert.equal(P.host().querySelector('.rn .rn-errbox'), null);
});
test('[S3 REAL] a brand rename: bound to the brand generation read; the REAL writer stores it', async () => {
  const { w } = await worldThree();
  const P = await page({ srv: server(null, { real: w }) });
  await P.signIn(); await P.open(); await settle(60); await openRenameOf(P, 1); await settle(60);
  const gen = (await w.call('adminGetBrand', { brand_id: 'pdv' })).body.brand.generation;
  await renameTo(P, 0, 'Pizzería Del Valle SPS');
  assert.deepEqual(P.n('adminRename').map((x) => ({ ...x.body, op_id: 'x' })), [{ op_id: 'x', kind: 'brand', id: 'pdv', name: 'Pizzería Del Valle SPS', expected: gen }]);
  assert.equal(await nameOf(w, 'brand', 'pdv'), 'Pizzería Del Valle SPS');
  assert.equal(P.host().querySelector('.rn .rn-errbox'), null);
});
test('[S3 REAL] name_taken (another brand carries the name) ⇒ the field error naming the clash; nothing stored', async () => {
  const { w } = await worldThree();
  const P = await page({ srv: server(null, { real: w }) });
  await P.signIn(); await P.open(); await settle(60); await openRenameOf(P, 1); await settle(60);
  await renameTo(P, 0, 'Brasas del Valle');
  assert.ok(P.text().includes('Ya hay un restaurante en Sherpa que se llama «Brasas del Valle». Elegí otro nombre.'));
  assert.equal(await nameOf(w, 'brand', 'pdv'), 'Pizzería Del Valle');
});
test('[G6B PARITY] (Codex #851-1) «Céntro» beside «Centro»: the REAL server and the fake both refuse name_taken (the server\'s nameKey); nothing stored', async () => {
  const { w } = await worldThree();
  const rid = (await w.call('adminGetBrand', { brand_id: 'pdv' })).body.branches.find((b) => b.lifecycle === 'draft').rid;
  const R = await page({ srv: server(null, { real: w }) });
  await R.signIn(); await R.open(); await settle(60); await openRenameOf(R, 1); await settle(60);
  await renameDraftTo(R, 'Céntro');
  assert.equal(R.n('adminRename').length, 1, 'premise: sent to the REAL writer');
  assert.equal(await draftNameOf(w, rid), 'Col. Trejo', 'the REAL server refused: nothing stored');
  const fsrv = server((seed) => { seed.brand({ id: 'bv', name: 'Brasas del Valle', branches: [{ rid: 'bv_c', name: 'Centro', lifecycle: 'draft' }] });
    seed.brand({ id: 'pdv', name: 'Pizzería Del Valle', branches: [{ rid: 'pdv_c', name: 'Centro', lifecycle: 'staged' }, { rid: 'pdv_t', name: 'Col. Trejo', lifecycle: 'draft' }], owners: 1, managers: 1 }); });
  const F = await page({ srv: fsrv });
  await F.signIn(); await F.open(); await settle(60); await openRenameOf(F, 1); await settle(60);
  await renameDraftTo(F, 'Céntro');
  assert.equal(F.n('adminRename').length, 1, 'premise: sent to the fake');
  assert.equal(fsrv.f.seed.brandOf('pdv').branches.find((b) => b.rid === 'pdv_t').name, 'Col. Trejo', '🔴 the fake refuses exactly as the server does');
  const errOf = (P) => { const e = P.host().querySelector('.rn .fielderr, .rn [role="alert"], .rn .err'); return e ? e.textContent : null; };
  assert.equal(errOf(F), errOf(R), 'the same field error in both worlds');
});
test('[S3 REAL] stale: another admin renamed the branch first ⇒ nothing written; the fresh name; the retry is a NEW op bound to the fresh version', async () => {
  const { w, c } = await worldThree();
  const P = await page({ srv: server(null, { real: w }) });
  await P.signIn(); await P.open(); await settle(60); await openRenameOf(P, 1); await settle(60);
  pickBtns(P)[1].click(); await settle(5); typeName(P, 'Centro Plaza'); await settle(2); barBtn(P, 'Revisar cambio').click(); await settle(5);
  assert.equal((await w.call('adminRename', { kind: 'branch', id: c, name: 'Centro Histórico', expected: 1, op_id: 'other_admin_1' })).status, 200, 'premise: the other admin, first, by the REAL writer');
  saveName(P); await settle(80);
  assert.ok(P.text().includes('Ahora se llama «Centro Histórico». Tu propuesta era «Centro Plaza».'));
  assert.equal(await nameOf(w, 'branch', c), 'Centro Histórico', 'nothing of ours written');
  const first = P.n('adminRename')[0].body.op_id;
  typeName(P, 'Centro Plaza'); await settle(2); barBtn(P, 'Revisar cambio').click(); await settle(5); saveName(P); await settle(80);
  const second = P.n('adminRename')[1].body;
  assert.notEqual(second.op_id, first); assert.equal(second.expected, 2, 'bound to the fresh identity version');
  assert.equal(await nameOf(w, 'branch', c), 'Centro Plaza');
});
test('[S3 REAL] a lost answer re-sends the SAME op_id; the REAL replay answers the committed rename (never stale); stored once', async () => {
  const { w, c } = await worldThree();
  const srv = server(null, { real: w }); srv.fault.adminRename = ['afterDrop'];
  const P = await page({ srv });
  await P.signIn(); await P.open(); await settle(60); await openRenameOf(P, 1); await settle(60);
  await renameTo(P, 1, 'Centro Histórico');
  const ops = P.n('adminRename').map((x) => x.body.op_id);
  assert.ok(ops.length >= 2 && new Set(ops).size === 1, 'the SAME op_id re-sent');
  assert.equal(await nameOf(w, 'branch', c), 'Centro Histórico');
  assert.equal((await w.db.ref(`restaurants/${c}/identity/version`).once('value')).val(), 2, 'stored ONCE (the replay changed nothing)');
  assert.equal(P.host().querySelector('.rn .rn-errbox'), null);
  assert.ok(P.host().querySelector('.toast'), '«Nombre guardado»');
});

// ── G6-b draft rename + brand.projection on 5f's REAL G6-b (FINAL 9b3301034, #845), in the S1 world (re-pins the 4 [G6B PROVISIONAL] cells) ──
// A draft is named by its draft_token (d.{op}.{inc}.{v}); a 200 ROTATES it (no version, never deferred: a draft is not in the projection);
// projection.at is the stored projection's time WHATEVER `published` says — only published:true is «Publicado». A deferred publish is
// made the way 5f's REN-PROJECTION cell makes it: the brand's public projection write fails once (the fake RTDB's one-shot hook), and the
// REAL publishAfterCommit is the resync.
const PUB = createRequire(join(DIR, '..', 'xpizza-functions', 'package.json'))('./portal/projection-publish');
const renameDraftTo = async (P, to) => { pickBtns(P)[2].click(); await settle(5); typeName(P, to); await settle(2); barBtn(P, 'Revisar cambio').click(); await settle(5); saveName(P); await settle(80); };
const draftNameOf = async (w, rid) => (await w.db.ref(`restaurants/${rid}/draft/location_name`).once('value')).val();   // a draft's name (branch-store.js:180)
const dieOnce = (w, brandId) => { w.db.hooks[`public/brands/${brandId}`] = async () => { throw new Error('publish died'); }; };
test('[G6B REAL] a draft rename sends the token READ (d.…); the 200 rotates it; the next rename of that draft sends the ROTATED token and lands', async () => {
  const { w } = await worldThree();
  const P = await page({ srv: server(null, { real: w }) });
  await P.signIn(); await P.open(); await settle(60); await openRenameOf(P, 1); await settle(60);
  await renameDraftTo(P, 'Trejo Norte');
  const [a] = P.n('adminRename');
  assert.equal(a.body.kind, 'branch');
  assert.match(a.body.expected, /^d\.[A-Za-z0-9_.-]{1,200}$/, 'the draft token as the REAL server mints it');
  assert.equal(await draftNameOf(w, a.body.id), 'Trejo Norte', 'the REAL writer stored it');
  assert.ok(P.text().includes('Nombre · Trejo Norte'), 'saved');
  await renameDraftTo(P, 'Trejo Sur');
  const b = P.n('adminRename')[1];
  assert.notEqual(b.body.expected, a.body.expected, '🔴 the rotated token from the re-read, never the spent one');
  assert.equal(await draftNameOf(w, b.body.id), 'Trejo Sur', 'the second rename lands in the REAL store');
  assert.ok(P.text().includes('Nombre · Trejo Sur'), 'no stale box');
  assert.equal(P.host().querySelector('.rn .rn-errbox'), null);
});
test('[G6B REAL] a draft rename is never «publicando»: a draft is not in the projection — the armed publish failure is never even reached', async () => {
  const { w, c } = await worldThree();
  assert.equal(await PUB.publishAfterCommit({ db: w.db, now: () => 1_800_000_000_500 }, 'pdv', c), 'published', 'setup: the brand is projected');
  dieOnce(w, 'pdv');
  const P = await page({ srv: server(null, { real: w }) });
  await P.signIn(); await P.open(); await settle(60); await openRenameOf(P, 1); await settle(60);
  await renameDraftTo(P, 'Trejo Norte');
  assert.equal(P.n('adminRename').length, 1);
  assert.ok(w.db.hooks['public/brands/pdv'], 'the REAL draft rename never touched the projection (the one-shot failure is still armed)');
  assert.equal(P.host().querySelector('.rn .rn-status.rn-lav'), null, 'no lavender status for a draft');
  assert.ok(P.host().querySelector('.toast'), '«Nombre guardado»');
  delete w.db.hooks['public/brands/pdv'];
});
test('[G6B REAL] audit_voided on a draft rename re-sends the SAME op_id and token; the retry lands once in the REAL store', async () => {
  const { w } = await worldThree();
  const rid = (await w.call('adminGetBrand', { brand_id: 'pdv' })).body.branches.find((b) => b.lifecycle === 'draft').rid;
  // Codex #851-2: the REAL audit sweep closes the attempt mid-write (5f REN-DRAFT-RACES' seam), so the REAL writer answers its own
  // 503 audit_voided; the clock then moves past the sweep's window for the portal's automatic retry
  let swept = null;
  w.db.hooks[`restaurants/${rid}`] = async () => { delete w.db.hooks[`restaurants/${rid}`]; swept = await w.sweep(w.callNow + w.SWEEP_AFTER_MS); w.callNow += w.SWEEP_AFTER_MS + 1; };
  const P = await page({ srv: server(null, { real: w }) });
  await P.signIn(); await P.open(); await settle(60); await openRenameOf(P, 1); await settle(60);
  await renameDraftTo(P, 'Trejo Norte');
  const calls = P.n('adminRename');
  assert.deepEqual(swept, { finished: 1, pruned: 0 }, 'premise: the REAL sweep closed the first attempt (voided)');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body, calls[0].body, 'the same request again');
  assert.equal(await draftNameOf(w, calls[0].body.id), 'Trejo Norte');
  assert.ok(P.text().includes('Nombre · Trejo Norte'));
});
// Codex #862-1: the sweep's ordered query follows RTDB order (the SDK's own engine, offline). Rows MISSING `at` sort first and fill
// the batch, so the real sweep never reaches the one valid intent behind them: the attempt is NOT voided and the write lands once.
test('[G6B REAL] #862 · 50 outbox rows missing `at` ahead of the ONE valid intent: the REAL sweep finishes none of them; the rename lands on the first call', async () => {
  const { w } = await worldThree();
  const rid = (await w.call('adminGetBrand', { brand_id: 'pdv' })).body.branches.find((b) => b.lifecycle === 'draft').rid;
  let swept = null; let before = null;
  w.db.hooks[`restaurants/${rid}`] = async () => {
    delete w.db.hooks[`restaurants/${rid}`];
    const bad = {}; for (let i = 0; i < 50; i += 1) bad[`m${String(i).padStart(2, '0')}`] = { state: 'intent' };
    await w.db.ref('admin_audit_outbox').update(bad);
    before = (await w.db.ref('admin_audit_outbox').once('value')).val();
    swept = await w.sweep(w.callNow + w.SWEEP_AFTER_MS); w.callNow += w.SWEEP_AFTER_MS + 1;
  };
  const P = await page({ srv: server(null, { real: w }) });
  await P.signIn(); await P.open(); await settle(60); await openRenameOf(P, 1); await settle(60);
  await renameDraftTo(P, 'Trejo Norte');
  const valid = Object.entries(before || {}).filter(([, v]) => v && typeof v.at === 'number');
  assert.equal(valid.length, 1, 'premise: the REAL writer\'s one intent (with `at`) sits behind the 50 malformed rows');
  assert.deepEqual(swept, { finished: 0, pruned: 0 }, '🔴 RTDB order: the 50 rows missing `at` fill the batch, the valid intent is not reached');
  assert.equal(P.n('adminRename').length, 1, 'not voided ⇒ no retry');
  assert.equal(await draftNameOf(w, P.n('adminRename')[0].body.id), 'Trejo Norte', 'the write lands once in the REAL store');
  assert.ok(P.text().includes('Nombre · Trejo Norte'));
});
test('#862 · the shim\'s ordered query is RTDB\'s order: null/missing < false < true < numbers ≤ endAt (ties by key); strings and objects sort after numbers', async () => {
  const rows = { a: { at: 5 }, b: { x: 1 }, c: { at: true }, d: { at: false }, e: { at: 'str' }, f: { at: 3 }, g: { at: { k: 1 } }, h: { at: 99 }, i: { at: null, y: 1 }, j: { at: 3 } };
  assert.deepEqual(await S1._sdkOrdered(rows, 'at', 10, 100), ['b', 'i', 'd', 'c', 'f', 'j', 'a'], 'endAt(10): the missing/null, the booleans, then the numbers ≤ 10');
  assert.deepEqual(await S1._sdkOrdered(rows, 'at', 10, 3), ['b', 'i', 'd'], 'limitToFirst after the order');
  assert.deepEqual(await S1._sdkOrdered(rows, 'at', undefined, undefined), ['b', 'i', 'd', 'c', 'f', 'j', 'a', 'h', 'e', 'g'], 'no bound: strings, then objects, last');
  assert.deepEqual(await S1._sdkOrdered({}, 'at', 10, 50), [], 'an empty outbox answers empty');
});
test('[G6B REAL] a deferred brand rename stays «publicando» while the stored projection is BEHIND, even though it carries its old time; «Publicado» only once the REAL resync publishes', async () => {
  const { w, c } = await worldThree();
  assert.equal(await PUB.publishAfterCommit({ db: w.db, now: () => 1_800_000_000_500 }, 'pdv', c), 'published', 'setup: the brand is projected');
  const T = holdTimers();
  try {
    const P = await page({ srv: server(null, { real: w }) });
    await P.signIn(); await P.open(); await settle(60); await openRenameOf(P, 1); await settle(60);
    await renameToReview(P, 'Pizzería Del Valle SPS');
    dieOnce(w, 'pdv');
    saveName(P); await settle(80);
    assert.equal(w.db.hooks['public/brands/pdv'], undefined, 'premise: the REAL rename tried to publish and the publish died');
    const behind = (await w.call('adminGetBrand', { brand_id: 'pdv' })).body.brand.projection;
    assert.deepEqual(behind, { published: false, at: 1_800_000_000_500 }, 'premise: behind, with the stored time (5f #823 P3)');
    assert.equal(await nameOf(w, 'brand', 'pdv'), 'Pizzería Del Valle SPS', 'premise: the rename stands');
    assert.equal(T.held.length, 1, 'premise: the poll is scheduled');
    T.held.shift()(); await settle(60);
    assert.ok(P.host().querySelector('.rn .rn-status.rn-lav'), 'still publicando after a poll that read the behind projection');
    assert.ok(!P.text().includes('Publicado'), '🔴 never «Publicado» from a behind projection\'s old time');
    // Codex #862-2: the resync lands 7 minutes after the first publication, so the two times read differently on screen
    const RESYNC = 1_800_000_000_500 + 7 * 60_000;
    assert.notEqual(dateText(RESYNC), dateText(1_800_000_000_500), 'premise: the two publication times are told apart on screen');
    assert.equal(await PUB.publishAfterCommit({ db: w.db, now: () => RESYNC }, 'pdv'), 'published', 'the REAL resync');
    T.held.shift()(); await settle(60);
    assert.ok(P.text().includes(`Publicado · ${dateText(RESYNC)}`), '🔴 published: the mint status WITH the republish time (Codex #851-4, #862-2)');
    assert.ok(!P.text().includes(dateText(1_800_000_000_500)), '🔴 never the first publication\'s time');
  } finally { T.restore(); }
});
