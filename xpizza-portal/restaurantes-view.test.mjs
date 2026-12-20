// «Restaurantes» (G6-a; mockup QQRBFoS9 v5) — the PAGE over the shipped index.html with the REAL app.js, ventas.js, shell.js and
// restaurantes.js. [… REAL] cells run on 5f's real endpoints (S1–S4 and, since 00072dea1, S5a activation). ⚠ [PROVISIONAL]
// cells run on restaurantes-contract-fake.mjs. «Eliminar borrador» runs on 5f's real S5b endpoint (2093a2fa0) since 12-18. The invite mailer is a stub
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
import { realWorld, activationWorld } from './restaurantes-s1-world.mjs';
import * as S1 from './restaurantes-s1-world.mjs';   // Codex #862-1: the shim's ordered query (_sdkOrdered)
import { hoursSummary, dateText } from './restaurantes-logic.js';   // dateText: the view's own date formatter (Codex #851-4)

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
async function page({ srv = server(), e1 = E1, live = true, uid = 'uAdmin', storage = null } = {}) {   // storage: the tab's sessionStorage carried over (a reload)
  if (lastPage) { try { lastPage.d.dispatchEvent(new lastPage.w.CustomEvent('portal:auth', { detail: { uid: null } })); } catch (_) { /* gone */ } lastPage = null; }
  globalThis.__mail = []; globalThis.__mailFail = false;
  const dom = new JSDOM(HTML, { url: 'https://portal.sherpa.test/', pretendToBeVisual: true });
  const w = dom.window; w.scrollTo = () => {};
  if (storage) for (const [k, v] of Object.entries(storage)) w.sessionStorage.setItem(k, v);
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

// ── activation on S5a's REAL endpoints (5f 00072dea1), every fact from its real writer (restaurantes-s1-world activationWorld) ──────
async function openBrand(P, name) { [...P.host().querySelectorAll('.rs-q')].find((q) => q.textContent.includes(name)).click(); await settle(80); }
const backIn = async (P, name) => { P.host().querySelector('.rs-back').click(); await settle(40); await openBrand(P, name); };
const tickOf = (P, name) => P.host().querySelector(`.rs-cb[aria-label="${name}"]`);
const bodies = (P, fn) => P.n(fn).map((c) => c.body);

test('[S5a REAL] frames 9 → 12: the seven real items; «Activar» stays off while one fails; not_ready (no generation) draws the list it carries and marks the item that turned; then it activates', async () => {
  const w = await activationWorld(); const c = await w.a.create('Pizzería Del Valle'); await w.a.materialize(c.rid, c.draftToken);
  const P = await page({ srv: server(null, { real: w }) }); await P.signIn(); await P.open(); await openBrand(P, 'Pizzería Del Valle');
  const bad = () => [...P.host().querySelectorAll('.rs-ci:not(.rs-ok) .rs-l')].map((e) => e.firstChild.textContent);
  assert.deepEqual(bad(), ['Menú publicado y certificado', 'Integridad del menú', 'Configuración de plataforma al día', 'Equipo: dueño o gerente', 'Handheld emparejado']);
  assert.ok(P.text().includes('Faltan 5 puntos en Centro. Cuando estén, volvé acá'));
  assert.equal(P.btn('Activar restaurante').disabled, true);
  assert.equal(tickOf(P, 'Centro').getAttribute('aria-pressed'), 'true', 'the first branch is always included');
  await w.a.acceptOwner(c.inviteId); await w.a.publishMenu(c.brandId, c.rid); await w.a.certify(c.brandId); await w.a.config(c.rid); const dev = await w.a.handheld(c.rid); await w.a.observe(c.brandId);
  await backIn(P, 'Pizzería Del Valle');
  assert.deepEqual(bad(), []); assert.equal(P.btn('Activar restaurante').disabled, false, 'every item passes');
  P.btn('Activar restaurante').click(); await settle(5);
  assert.ok(P.text().includes('Vas a activar Pizzería Del Valle:'));
  await w.a.revokeHandheld(c.rid, dev);   // between the review and the write
  const reads = [P.n('adminGetBrand').length, P.n('adminGetReadiness').length];
  P.btn('Activar').click(); await settle(80);
  assert.ok(P.text().includes('No se activó: algo cambió desde que revisaste'));
  assert.deepEqual([bad(), P.host().querySelectorAll('.rs-ci.rs-chg').length], [['Handheld emparejado'], 1], 'the turned item, marked');
  assert.deepEqual([P.n('adminGetBrand').length, P.n('adminGetReadiness').length], reads, 'the refusal\'s own list is drawn: nothing is read again');
  assert.equal(P.btn('Activar restaurante').disabled, true);
  assert.equal(w.state(c.brandId), 'off', 'nothing written');
  await w.a.handheld(c.rid); await backIn(P, 'Pizzería Del Valle');
  P.btn('Activar restaurante').click(); await settle(5); P.btn('Activar').click(); await settle(80);
  assert.deepEqual([w.state(c.brandId), w.active(c.rid)], ['on', true]);
  assert.ok(P.text().includes('Activo: recibe pedidos en Centro.') && /Activado por Sherpa/.test(P.text()), P.text().slice(0, 400));
  for (const b of bodies(P, 'adminActivateBrand')) assert.deepEqual(Object.keys(b).sort(), ['brand_id', 'expected_generation', 'open']);
});

test('[S5a REAL] «Desactivar» sends the brand and its generation, nothing else; the brand goes off and its branches keep their state', async () => {
  const w = await activationWorld(); const c = await w.a.readyBrand('Pizzería Del Valle'); await w.on(c.brandId, [c.rid]);
  const P = await page({ srv: server(null, { real: w }) }); await P.signIn(); await P.open(); await openBrand(P, 'Pizzería Del Valle');
  const centro = () => { const r = [...P.host().querySelectorAll('.rs-row')].find((x) => x.querySelector('b').textContent === 'Centro'); return [r.querySelector('s').textContent, r.querySelector('.rs-chip').textContent]; };
  assert.deepEqual(centro(), ['Abierta · recibe pedidos', 'Activo'], 'on: the open branch says so');
  const gen = w.a.gen(c.brandId);
  P.btn('Desactivar').click(); await settle(5); P.btn('Desactivar').click(); await settle(80);
  assert.deepEqual(bodies(P, 'adminDeactivateBrand'), [{ brand_id: c.brandId, expected_generation: gen }]);
  assert.deepEqual([w.state(c.brandId), w.active(c.rid)], ['off', true]);
  assert.ok(P.text().includes('Desactivado: no recibe pedidos en ninguna sucursal.') && /Desactivado por Sherpa/.test(P.text()), P.text().slice(0, 400));
  assert.deepEqual(centro(), ['No recibe pedidos', 'Desactivado'], 'an open branch of a brand that is off never reads «recibe pedidos»');
});

const NORTE = 'Norte tiene pedidos activos o programados. Resolvelos desde Central antes de activar.';
const reasons = (P) => [...P.host().querySelectorAll('.rs-ck s')].map((e) => e.textContent);
test('[S5a REAL] G6-e E2: an unfinished order on the branch that would close is the ONLY blocker — its reason shows in the preview and in not_ready, and «Activar» is off', async () => {
  const w = await activationWorld(); const { b, A, B } = await w.twoOff('Pizzería Del Valle'); await w.order('o1', B, 'scheduled');
  const P = await page({ srv: server(null, { real: w }) }); await P.signIn(); await P.open(); await openBrand(P, 'Pizzería Del Valle');
  const help = () => P.host().querySelector('.rs-afoot .rs-help').textContent;
  assert.deepEqual([P.n('adminGetReadiness').length, help(), P.btn('Activar restaurante').disabled], [0, '', true], 'nothing chosen: nothing is being checked, and the card does not say it is');
  tickOf(P, 'Centro').click(); await settle(60);
  assert.deepEqual(reasons(P), [NORTE], 'the preview names the branch and why');
  assert.equal(help(), 'Falta 1 punto en Norte. Cuando esté, volvé acá: la lista se revisa de nuevo.');
  assert.equal(P.btn('Activar restaurante').disabled, true, 'never offered as ready');
  assert.ok(P.text().includes('Norte queda cerrada.') && !P.text().includes('Todo listo en Centro'), P.text());
  await w.order('o1', B, 'delivered'); await backIn(P, 'Pizzería Del Valle'); tickOf(P, 'Centro').click(); await settle(60);
  assert.deepEqual(reasons(P), [], 'a closing branch with nothing pending adds no row'); assert.equal(P.btn('Activar restaurante').disabled, false);
  P.btn('Activar restaurante').click(); await settle(5);
  await w.order('o2', B, 'pending');   // between the review and the write
  P.btn('Activar').click(); await settle(80);
  assert.ok(P.text().includes('No se activó: algo cambió desde que revisaste'));
  assert.deepEqual([reasons(P), P.host().querySelectorAll('.rs-ci.rs-chg').length, P.btn('Activar restaurante').disabled], [[NORTE], 1, true]);
  assert.deepEqual([w.state(b), w.active(A), w.active(B)], ['off', true, true], 'nothing written');
});

test('[S5a REAL] not_ready that carries ONLY the closing branch (an order landed after the server\'s plan): the page reads the brand and the list again, once each, and shows the reason', async () => {
  const w = await activationWorld(); const { b, B } = await w.twoOff('Pizzería Del Valle');
  const P = await page({ srv: server(null, { real: w }) }); await P.signIn(); await P.open(); await openBrand(P, 'Pizzería Del Valle');
  tickOf(P, 'Centro').click(); await settle(60); P.btn('Activar restaurante').click(); await settle(5);
  const reads = [P.n('adminGetBrand').length, P.n('adminGetReadiness').length];
  const restore = w.orderAfterPlan(b, B); P.btn('Activar').click(); await settle(100);
  assert.equal(restore(), true, 'premise: the order landed after the plan');
  assert.deepEqual([P.n('adminGetBrand').length, P.n('adminGetReadiness').length], reads.map((n) => n + 1), 'one re-read of each');
  assert.ok(P.text().includes('No se activó: algo cambió desde que revisaste'));
  assert.deepEqual([reasons(P), P.host().querySelectorAll('.rs-ci.rs-chg').length, P.btn('Activar restaurante').disabled], [[NORTE], 1, true]);
  assert.equal(w.state(b), 'off');
});

test('[S5a REAL] another admin activated it meanwhile: the preview\'s brand_already_on re-reads the page, which shows it active', async () => {
  const w = await activationWorld(); const { b, A } = await w.twoOff('Pizzería Del Valle');
  const P = await page({ srv: server(null, { real: w }) }); await P.signIn(); await P.open(); await openBrand(P, 'Pizzería Del Valle');
  await w.on(b, [A]); tickOf(P, 'Centro').click(); await settle(80);
  assert.ok(P.text().includes('Activo: recibe pedidos en Centro.'), P.text().slice(0, 400));
});

test('[S5a REAL] as deployed today (no address router yet): a complete brand still shows «Ruteo de pedidos por dirección» as the one thing missing', async () => {
  const w = await activationWorld({ routing: false }); await w.a.readyBrand('Pizzería Del Valle');
  const P = await page({ srv: server(null, { real: w }) }); await P.signIn(); await P.open(); await openBrand(P, 'Pizzería Del Valle');
  assert.deepEqual([reasons(P), P.btn('Activar restaurante').disabled], [['El ruteo por dirección todavía no está listo.'], true]);
});

test('[S5a REAL] last_change: the detail\'s line comes from what the admin endpoints recorded — none before any, then «Creado» (an invite-sent mark moves nothing), «Renombrado», and «Cambiado»', async () => {
  const w = realWorld(); await w.brand('cli', 'Hecha por CLI', 'Centro'); const srv = server(null, { real: w });
  const lineOf = async (brandId) => {
    const real = (await w.call('adminGetBrand', { brand_id: brandId })).body; const P = await page({ srv }); await P.signIn(); await P.open();
    [...P.host().querySelectorAll('.rs-q')].find((q) => q.textContent.includes(real.brand.name)).click(); await settle(60);
    return [real.last_change ? real.last_change.kind : null, [...P.host().querySelectorAll('.rs-aud')].map((e) => e.textContent.replace(/\u00A0/g, ' '))];
  };
  const when = `por Sherpa · ${dateText(w.now()).replace(/\u00A0/g, ' ')}`;
  assert.deepEqual(await lineOf('cli'), [null, []], 'no admin change on record ⇒ no line');
  const c = await w.call('adminCreateBrand', { op_id: 'op_lc_create', name: 'Pizzería Nueva', first_branch: w.firstBranch('Centro'), owner: { name: 'Ana Reyes', email: OWNER_EMAIL } });
  assert.equal(c.status, 200, JSON.stringify(c.body)); const id = c.body.brand_id;
  assert.deepEqual(await lineOf(id), ['adminCreateBrand', [`Creado ${when}`]]);
  const m = await w.call('adminMarkOwnerInviteSent', { brand_id: id, invite_rev: c.body.invite.invite_rev, ok: true }); assert.equal(m.status, 200);
  assert.deepEqual(await lineOf(id), ['adminCreateBrand', [`Creado ${when}`]], 'a sent mark is not a change');
  const gen = (await w.call('adminGetBrand', { brand_id: id })).body.brand.generation;
  const r = await w.call('adminRename', { op_id: 'op_lc_rename', kind: 'brand', id, name: 'Pizzería Nueva SPS', expected: gen }); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(await lineOf(id), ['adminRename', [`Renombrado ${when}`]]);
  const loc = await w.call('adminMaterialize', { rid: c.body.rid, draft_token: (await w.call('adminGetBrand', { brand_id: id })).body.branches[0].draft_token, location: w.LOC }); assert.equal(loc.status, 200, JSON.stringify(loc.body));
  assert.deepEqual(await lineOf(id), ['adminMaterialize', [`Cambiado ${when}`]], 'a change without its own verb');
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
test('16b (advisor 12-04 ruling 3): at 390 px the owner name never wraps beside its chip — a name too long for both keeps its line and the chip drops below (frame 1 of «Corregir correo», 12-17)', async () => {
  const css = readFileSync(join(DIR, 'styles.css'), 'utf8');
  const blocks = []; const re = /@media\(max-width:920px\)\{/g; let m;
  while ((m = re.exec(css))) { let dd = 1, j = re.lastIndex; for (; j < css.length && dd; j++) { if (css[j] === '{') dd++; else if (css[j] === '}') dd--; } blocks.push(css.slice(m.index, j)); }
  const ph = blocks.join('\n');
  assert.match(ph, /\.rs \.rs-row\.rs-own \.rs-t\{flex:1 1 auto\}/, 'phone: the owner line is as wide as its text, so the chip sits beside it only when both fit');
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

test('#635-6: a config refusal keeps its code — brand_closing shows its own copy, an unknown code the family «No se pudo guardar», never «Alguien más guardó antes»', async () => {
  for (const [code, title] of [['brand_closing', 'Este restaurante se está eliminando.'], ['something_new', 'No se pudo guardar.']]) {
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
test('[S4 + S5a REAL] #635-8: the rendered contrast sweep — every G6 text on the ground it sits on passes AA, light and dark (the audit line in the mint banner was 4.42)', async () => {
  const P = await page(); await P.signIn(); await P.open();
  const st = P.d.createElement('style'); st.textContent = readFileSync(join(DIR, 'styles.css'), 'utf8'); P.d.head.append(st);
  const bad = [];
  bad.push(...contrastSweep(P, 'list', 'light'), ...contrastSweep(P, 'list', 'dark'));
  // the create and the detail's last_change are the REAL cores' (5f S4 + S5a)
  const w = realWorld(); await w.seed(); const srv = server(null, { real: w });
  const C = await page({ srv }); await C.signIn(); await C.open(); await settle(30);
  const cs = C.d.createElement('style'); cs.textContent = readFileSync(join(DIR, 'styles.css'), 'utf8'); C.d.head.append(cs);
  await fillCreate(C); C.btns('Crear restaurante').at(-1).click();
  const aud = () => [...C.host().querySelectorAll('.rs-aud')].find((e) => e.textContent.includes('Creado por Sherpa') && e.parentElement.textContent.includes('Restaurante creado'));
  for (let i = 0; i < 500 && !aud(); i++) await settle(1);   // waits on the banner itself, bounded
  assert.ok(aud(), `premise: the mint creation banner with its audit line: ${C.text().slice(0, 200)}`);
  bad.push(...contrastSweep(C, 'created', 'light'), ...contrastSweep(C, 'created', 'dark'));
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

test('[PROVISIONAL] brand_closing: the family copy, no re-read loop; «Volver a la lista» leaves the rename and the detail', async () => {
  const srv = server(seedThree);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await openRenameOf(P);
  pickBtns(P)[1].click(); await settle(5);
  typeName(P, 'Centro Plaza'); await settle(2);
  barBtn(P, 'Revisar cambio').click(); await settle(5);
  srv.f.seed.closing('pdv');
  const reads = P.n('adminGetBrand').length;
  saveName(P); await settle(60);
  assert.equal(P.n('adminRename').length, 1, 'a refusal is never resent');
  assert.equal(P.n('adminGetBrand').length, reads, 'nothing to re-read: the brand is going away');
  assert.ok(P.text().includes('Este restaurante se está eliminando.'));
  [...P.host().querySelectorAll('.rn .rn-errbox button')].find((b) => b.textContent.trim() === 'Volver a la lista').click(); await settle(60);
  assert.equal(P.host().querySelector('.rn'), null);
  assert.equal(P.host().querySelectorAll('.rs-q').length > 0, true, 'back on the list');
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

// ── S4 RE-PIN (advisor 12-15): create, the invite-sent report and the resend, on 5f's REAL cores (cc6926cbe) ─────────────────────
async function s4(setup) {
  const w = realWorld(); await w.seed(); if (setup) await setup(w);
  const srv = server(null, { real: w }); const P = await page({ srv });
  await P.signIn(); await P.open(); await settle(30);
  return { w, srv, P };
}
const sendCreate = async (P) => { P.btns('Crear restaurante').at(-1).click(); await settle(140); };
const ops = (P) => P.n('adminCreateBrand').map((c) => c.body.op_id);
const brandsIn = (w) => Object.keys(w.db.get('brands') || {}).sort();
const HELD = ['No se pudo completar.', 'Tus datos siguen acá. Volvé a intentar en un momento; no se va a crear dos veces.'];
test('[S4 REAL] frames 3–7: the four steps, ONE write the real core accepts; the link goes out with its invite id and is reported; no email on the page', async () => {
  const { w, P } = await s4();
  await fillCreate(P); assert.equal(P.btns('Editar').length, 3);
  assert.ok(P.text().includes('Vas a crear Pizzería Nueva'));
  assert.ok(P.text().includes(`20${NB}min`) && P.text().includes('Centro'), 'the review reads the body it will send');
  assert.equal(P.n('adminCreateBrand').length, 0, '«Continuar» writes nothing');
  await sendCreate(P);
  assert.ok(P.text().includes('Restaurante creado'), `the create landed: ${P.text().slice(0, 300)}`);
  const body = P.n('adminCreateBrand')[0].body;
  assert.deepEqual([P.n('adminCreateBrand').length, Object.keys(body).sort(), Object.keys(body.first_branch).sort()], [1, ['first_branch', 'name', 'op_id', 'owner'], ['hours', 'location_name', 'phone', 'prep_default_min']]);
  assert.deepEqual([brandsIn(w), w.db.get('brands/pizzeria_nueva/activation/state')], [['pizzeria_nueva'], 'off'], 'born OFF');
  assert.deepEqual(globalThis.__mail, [{ email: OWNER_EMAIL, inviteId: w.db.get('brand_members/pizzeria_nueva/owner_invite/current') }]);
  assert.deepEqual(P.n('adminMarkOwnerInviteSent').map((c) => c.body), [{ brand_id: 'pizzeria_nueva', invite_rev: 1, ok: true }]);
  assert.equal(w.db.get('brand_members/pizzeria_nueva/owner_invite/sent/ok'), true, 'the server recorded the send');
  assert.equal(P.host().querySelector('h1 .rs-chip').textContent, 'Borrador');
  assert.ok(P.text().includes('Invitación enviada') && P.text().includes('Enviada el '), 'the owner row reads the real invite state');
  assert.equal(P.host().textContent.includes(OWNER_EMAIL), false, 'the page shows email_masked only');
  for (let i = 0; i < P.w.sessionStorage.length; i++) assert.equal(P.w.sessionStorage.getItem(P.w.sessionStorage.key(i)).includes(OWNER_EMAIL), false, 'never in the session cache');
});
test('[S4 REAL] frame 6 crop D: a lost answer re-sends the SAME op_id; the real replay answers the same brand; «Listo: … ya estaba creado»', async () => {
  const { w, srv, P } = await s4(); srv.fault.adminCreateBrand = ['afterDrop'];
  await fillCreate(P); await sendCreate(P);
  assert.deepEqual([ops(P).length, new Set(ops(P)).size], [2, 1], 'the retry reuses the op_id');
  assert.deepEqual(brandsIn(w), ['pizzeria_nueva'], 'never a second restaurant');
  assert.ok(P.text().includes('Listo: Pizzería Nueva ya estaba creado'));
  assert.equal(globalThis.__mail.length, 1, 'one invitation');
});
test('[S4 REAL] frame 6 crop D, offline: the review is locked while the outcome is unknown; «Reintentar» re-sends the SAME request', async () => {
  const { w, srv, P } = await s4(); srv.fault.adminCreateBrand = ['afterDrop', 'drop', 'drop'];
  await fillCreate(P); await sendCreate(P);
  assert.ok(P.text().includes('Seguimos sin conexión'));
  assert.equal(P.btns('Editar').length, 0, 'an edited request can never go out under a live op_id');
  P.btn('Reintentar').click(); await settle(140);
  assert.deepEqual([ops(P).length, new Set(P.n('adminCreateBrand').map((c) => JSON.stringify(c.body))).size], [4, 1], 'the same request, byte for byte');
  assert.deepEqual(brandsIn(w), ['pizzeria_nueva']);
  assert.ok(P.text().includes('Listo: Pizzería Nueva ya estaba creado'));
});
test('[S4 REAL] the server is down mid-create (the catalog step): the same op resumes — once by itself; after three, the held box (never «sin conexión»)', async () => {
  const one = await s4((w) => w.failCatalog(1));
  await fillCreate(one.P); await sendCreate(one.P);
  assert.deepEqual([ops(one.P).length, new Set(ops(one.P)).size, brandsIn(one.w)], [2, 1, ['pizzeria_nueva']]);
  assert.ok(one.P.text().includes('Restaurante creado') && !one.P.text().includes('ya estaba creado'), 'nothing was lost: an ordinary create');
  const { w, P } = await s4((x) => x.failCatalog(3));
  await fillCreate(P); await sendCreate(P);
  for (const t of HELD) assert.ok(P.text().includes(t), t);
  assert.equal(P.text().includes('sin conexión'), false);
  assert.equal(P.btns('Editar').length, 0);
  P.btn('Reintentar').click(); await settle(140);
  assert.deepEqual([ops(P).length, new Set(ops(P)).size, brandsIn(w)], [4, 1, ['pizzeria_nueva']]);
  assert.ok(P.text().includes('Restaurante creado'));
});
test('[S4 REAL] audit_voided: the SAME request again; three in a row end in the held box, never a raw code', async () => {
  const VOID = { status: 503, body: { error: 'audit_voided', retryable: true } };   // owner-writes.js VOIDED()
  const one = await s4(); one.srv.fault.adminCreateBrand = [VOID];
  await fillCreate(one.P); await sendCreate(one.P);
  assert.deepEqual([ops(one.P).length, new Set(ops(one.P)).size, brandsIn(one.w)], [2, 1, ['pizzeria_nueva']]);
  const { w, srv, P } = await s4(); srv.fault.adminCreateBrand = [VOID, VOID, VOID];
  await fillCreate(P); await sendCreate(P);
  for (const t of HELD) assert.ok(P.text().includes(t), t);
  assert.equal(/audit_voided|sin conexión/.test(P.text()), false);
  P.btn('Reintentar').click(); await settle(140);
  assert.deepEqual([new Set(ops(P)).size, brandsIn(w)], [1, ['pizzeria_nueva']]);
});
test('[S4 REAL] frame 6 crop A: name_taken goes back to «Marca» with the drawn sentence; nothing is created, no invite', async () => {
  const { w, P } = await s4((x) => x.brand('cm', 'Casa Mía'));
  await fillCreate(P, { name: 'Casa Mía' }); await sendCreate(P);
  assert.ok(P.text().includes('Ya existe un restaurante con ese nombre en la plataforma. Elegí otro.'));
  assert.ok(P.host().querySelector('#rs-name'), 'back on step 1');
  assert.deepEqual([brandsIn(w), globalThis.__mail.length], [['cm'], 0]);
});
test('[S4 REAL] the op_id is SPENT after name_taken from the brand step: the new name goes out under a NEW op_id and creates (never op_conflict)', async () => {
  const { w, P } = await s4((x) => x.raceName('pizzeria_nueva', 'Pizzería Nueva'));
  await fillCreate(P); await sendCreate(P);
  assert.ok(P.text().includes('Ya existe un restaurante con ese nombre'));
  assert.equal(w.db.get(`admin_ops/${ops(P)[0]}/kind`), 'create_brand', 'premise: the server kept the receipt');
  P.setVal('#rs-name', 'Pizzería Luna'); for (let i = 0; i < 3; i++) { P.btn('Continuar').click(); await settle(5); }
  await sendCreate(P);
  assert.equal(new Set(ops(P)).size, 2, 'a new op_id');
  assert.deepEqual(brandsIn(w), ['pizzeria_luna', 'rival']);
  assert.ok(P.text().includes('Restaurante creado'));
});
test('[S4 REAL] allocation_lost: retried by itself under a NEW op_id; the next id is allocated and the admin sees an ordinary create', async () => {
  const { w, P } = await s4((x) => x.raceId('pizzeria_nueva'));
  await fillCreate(P); await sendCreate(P);
  assert.deepEqual([ops(P).length, new Set(ops(P)).size], [2, 2], 'one refused op, one new op');
  assert.deepEqual(brandsIn(w), ['pizzeria_nueva_2']);
  assert.ok(P.text().includes('Restaurante creado') && !P.text().includes('ya estaba creado'));
});
test('[S4 REAL] op_conflict: its own words and one way out — the list; the next builder has a new op_id', async () => {
  const { w, P } = await s4();
  await fillCreate(P);
  const op = P.state().create.draft.opId;
  const other = await w.call('adminCreateBrand', { op_id: op, name: 'Otra Marca', first_branch: { location_name: 'Centro', phone: '+50499990000', hours: Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((k) => [k, { open: false }]).map(([k, v], i) => [k, i ? v : { open: true, start: '11:00', end: '22:00' }])), prep_default_min: 20 }, owner: { name: 'Ana', email: 'otra@ejemplo.test' } });
  assert.equal(other.status, 200, JSON.stringify(other.body));
  await sendCreate(P);
  assert.ok(P.text().includes('Esta solicitud ya se había enviado con otros datos.') && P.text().includes('Puede que el restaurante ya se haya creado. Buscalo en la lista antes de crear otro.'));
  assert.deepEqual([P.text().includes('op_conflict'), P.btns('Reintentar').length, P.btns('Crear restaurante').length], [false, 0, 0], 'no loop on the same conflict');
  P.btn('Volver a la lista').click(); await settle(60);
  assert.ok(P.text().includes('Otra Marca'), 'the list shows what exists');
  P.btn('Crear restaurante').click(); await settle(5);
  assert.notEqual(P.state().create.draft.opId, op);
});
test('[S4 REAL] the roster switch off (writes_disabled): the held box, nothing written, never a raw code', async () => {
  const { w, P } = await s4((x) => x.switchOff());
  await fillCreate(P); await sendCreate(P);
  for (const t of HELD) assert.ok(P.text().includes(t), t);
  assert.equal(P.text().includes('writes_disabled'), false);
  assert.deepEqual(brandsIn(w), []);
});
test('[S4 REAL] frame 6 crop C: the link could not be sent ⇒ the brand exists, the real status reads «No se pudo enviar», and the resend fixes it', async () => {
  const { w, P } = await s4();
  await fillCreate(P); globalThis.__mailFail = true; await sendCreate(P);
  assert.ok(P.text().includes('Restaurante creado, pero la invitación no salió'));
  assert.deepEqual(P.n('adminMarkOwnerInviteSent').map((c) => c.body.ok), [false]);
  assert.equal(P.host().querySelector('.rs-chip.rs-rose').textContent, 'No se pudo enviar');
  const first = w.db.get('brand_members/pizzeria_nueva/owner_invite/current');
  globalThis.__mailFail = false; P.btns('Reenviar invitación').at(-1).click(); await settle(140);
  assert.deepEqual(P.n('adminResendOwnerInvite').map((c) => c.body), [{ brand_id: 'pizzeria_nueva', invite_rev: 2 }], 'at the revision the detail read');
  assert.equal(globalThis.__mail.at(-1).email, OWNER_EMAIL);
  assert.notEqual(globalThis.__mail.at(-1).inviteId, first, 'a new link');
  assert.ok(P.text().includes('Invitación reenviada a d•••@ejemplo.test'));
  assert.equal(P.host().textContent.includes(OWNER_EMAIL) || JSON.stringify(P.state()).includes(OWNER_EMAIL), false, 'the email is used once, never kept');
});
test('[S4 REAL] a create in flight holds the page; coming back resumes with the SAME op_id — never a stuck «Creando»', async () => {
  const { w, srv, P } = await s4(); const G = gate(); srv.fault.adminCreateBrand = [() => G.wait()];
  await fillCreate(P); P.btns('Crear restaurante').at(-1).click(); await settle(10);
  assert.deepEqual([P.reg().canLeave(), P.reg().pending()], [false, true]);
  assert.deepEqual([P.btns('Editar').length, P.btn('Volver').disabled], [0, true], 'the request in flight is frozen');
  await leaveView(P); G.open(); await settle(60);
  await P.open(); await settle(160);
  assert.deepEqual([new Set(ops(P)).size, brandsIn(w)], [1, ['pizzeria_nueva']]);
  assert.equal(P.state().page, 'detail', 'landed on the restaurant');
  assert.deepEqual([P.reg().canLeave(), P.reg().pending()], [true, false]);
});
// Codex #917 P2: the create has no definitive answer in FOUR phases (sending / unknown / held / offline). In every one of them its
// request and op_id survive every way out — otherwise the brand can exist with no owner invite and nothing left to finish it with
const unloads = (P) => { const e = new P.w.Event('beforeunload', { cancelable: true }); P.w.dispatchEvent(e); return e.defaultPrevented; };
const BOX = { sending: 'Vas a crear Pizzería Nueva', unknown: 'No sabemos si se creó. Revisando…', held: 'No se pudo completar.', offline: 'Seguimos sin conexión' };
const UNRESOLVED = [
  ['sending', (G) => ({ fault: [() => G.wait()] })],
  ['unknown', (G) => ({ fault: ['drop', () => G.wait()] })],
  ['held', () => ({ setup: (w) => w.failCatalog(3) })],
  ['offline', () => ({ fault: ['afterDrop', 'drop', 'drop'] })],
];
for (const [phase, how] of UNRESOLVED) test(`[S4 REAL] #917 P2 ${phase}: an unresolved create keeps its request and op_id through every exit — «Restaurantes», another page and back, a brand switch, a reload`, async () => {
  const G = gate(); const { setup, fault } = how(G);
  const { w, srv, P } = await s4(setup); if (fault) srv.fault.adminCreateBrand = fault;
  await fillCreate(P); await sendCreate(P);
  assert.equal(P.state().create.phase, phase, 'premise: the phase');
  const op = ops(P)[0]; const sent = ops(P).length; const waits = phase === 'held' || phase === 'offline';
  if (waits) assert.deepEqual(brandsIn(w), ['pizzeria_nueva'], 'premise: the server has the brand');
  if (phase === 'held') assert.equal(w.db.get('brand_members/pizzeria_nueva/owner_invite'), null, 'premise: without its owner invite');
  const seen = []; P.w.Element.prototype.scrollIntoView = function () { seen.push(this); };   // jsdom has no layout: the box the page asks to show
  const back = P.host().querySelector('.rs-back');
  assert.equal(back.disabled, false, '«Restaurantes» looks and works as drawn: no dimmed state');
  back.click(); await settle(20);
  assert.deepEqual([P.state().page, P.state().create && P.state().create.draft.opId], ['create', op], '«Restaurantes» never drops it');
  assert.deepEqual([seen.length, seen[0] === P.host().querySelector('.rs-cards').lastElementChild, !!seen[0] && seen[0].textContent.includes(BOX[phase])], [1, true, true], '«Restaurantes» takes the admin to the unfinished create');
  assert.equal(ops(P).length, sent, 'and sends nothing');
  assert.deepEqual([P.reg().canLeave(), P.reg().pending(), P.mods.shell.canLeave()], [false, true, false], 'the reload guard holds');
  assert.equal(P.mods.shell.select({ brand_id: 'otra', scope: 'all' }), false, 'a brand switch is refused');
  assert.equal(unloads(P), true, 'closing or reloading the tab (the browser\'s back included) asks first');
  if (waits) {
    await leaveView(P);
    assert.deepEqual([P.reg().pending(), P.mods.shell.canLeave(), unloads(P)], [true, false, true], 'still held from another page');
    await P.open(); await settle(60);
    assert.deepEqual([P.state().create && P.state().create.phase, P.state().create && P.state().create.draft.opId, ops(P).length], [phase, op, sent], 'back on the same box; nothing is sent by itself');
    P.btn('Reintentar').click();
  } else G.open();
  await settle(160);
  assert.deepEqual([new Set(P.n('adminCreateBrand').map((c) => JSON.stringify(c.body))).size, ops(P)[0], brandsIn(w)], [1, op, ['pizzeria_nueva']], 'one request, one restaurant');
  assert.equal(globalThis.__mail.length, 1); assert.equal(globalThis.__mail[0].inviteId, w.db.get('brand_members/pizzeria_nueva/owner_invite/current'), 'the owner has the invite');
  assert.deepEqual([P.state().page, P.reg().canLeave(), P.reg().pending(), P.mods.shell.canLeave(), unloads(P)], ['detail', true, false, true, false], 'a definitive answer releases everything');
});
// Codex #918 P2: boot.js's REAL sequence — portal:auth null (sign-out), then portal:auth uid + portal:signed-in. The shell hides the nav on
// the first and waits for a reload on the second; the kept work blocks that reload, so it must be on screen again to be finished
const signOut = async (P) => { P.d.dispatchEvent(new P.w.CustomEvent('portal:auth', { detail: { uid: null } })); await settle(10);
  assert.deepEqual([P.reg().mounted, P.reg().nav.classList.contains('hidden'), P.reg().mn.classList.contains('hidden')], [false, true, true], 'premise: the sign-out took the view and both entries'); };
const onScreen = (P) => [P.reg().mounted, P.host().classList.contains('hidden'), P.reg().nav.classList.contains('hidden'), P.reg().mn.classList.contains('hidden'), P.d.getElementById('navadmlabel').classList.contains('hidden'),
  P.d.getElementById('mnav').classList.contains('show'), ['navventas', 'mnventas'].map((id) => P.d.getElementById(id).classList.contains('hidden')).join()];   // the phone's bar; «Ventas» needs the owner proof of a fresh page
const BACK = [true, false, false, false, false, true, 'true,true'];
for (const [phase, how, from] of [['held', UNRESOLVED[2][1], 'the create'], ['held', UNRESOLVED[2][1], 'another page'], ['offline', UNRESOLVED[3][1], 'the create']]) test(`[S4 REAL] #918 P2 ${phase}, signed out from ${from}: the same admin signs in again ⇒ the unfinished create is on screen, same op_id, nothing sent — and «Reintentar» finishes it`, async () => {
  const { setup, fault } = how(gate()); const { w, srv, P } = await s4(setup); if (fault) srv.fault.adminCreateBrand = fault;
  await fillCreate(P); await sendCreate(P);
  assert.equal(P.state().create.phase, phase, 'premise: the phase'); const op = ops(P)[0]; const sent = ops(P).length;
  if (from === 'another page') await leaveView(P);
  await signOut(P); await P.signIn();
  assert.deepEqual(onScreen(P), BACK, 'the view and its nav are back, on a phone too');
  assert.ok(P.text().includes(BOX[phase]) && P.btn('Reintentar'), 'on the unfinished create');
  assert.deepEqual([P.state().create.draft.opId, ops(P).length, P.mods.shell.canLeave()], [op, sent, false], 'same op_id, nothing sent, the reload still waits');
  P.btn('Reintentar').click(); await settle(160);
  assert.deepEqual([new Set(ops(P)).size, brandsIn(w), globalThis.__mail.length], [1, ['pizzeria_nueva'], 1], 'one request, one restaurant, one invite');
  assert.equal(P.mods.shell.canLeave(), true, 'finished: the waiting reload is free');
});
test('#918 P2: a rename in flight at the sign-out is recovered by the same admin\'s sign-in — nothing is sent twice, the reload is freed', async () => {
  const srv = server(seedThree); const G = gate(); const P = await page({ srv });
  await P.signIn(); await P.open(); await openRenameOf(P); await renameToReview(P, 'Pizzería Del Valle SPS');
  srv.fault.adminRename = [() => G.wait()]; saveName(P); await settle(5);
  assert.equal(P.reg().pending(), true, 'premise: in flight'); const sent = P.n('adminRename').length;
  await signOut(P); G.open(); await settle(30); await P.signIn(); await settle(60);
  assert.deepEqual(onScreen(P), BACK, 'the view and its nav are back, on a phone too');
  assert.deepEqual([P.state().rename && P.state().rename.phase !== 'sending', P.n('adminRename').length, P.reg().pending()], [true, sent, false], 'the read settled it');
});
test('#918 P2: a settings save in flight at the sign-out is recovered by the same admin\'s sign-in — nothing is sent twice, the reload is freed', async () => {
  const srv = server(seedCfg); const G = gate(); const P = await page({ srv });
  await P.signIn(); await P.open(); await openConfigOf(P);
  [...P.host().querySelectorAll('.rs .rs-crow')][1].click(); await settle(5);
  byText(P, '.rs .step button', '+').click(); await settle(2); P.host().querySelector('#cfg-next').click(); await settle(5);
  srv.fault.adminSetConfigSection = [() => G.wait()]; byText(P, '.rs .btn', 'Guardar').click(); await settle(5);
  assert.equal(P.reg().pending(), true, 'premise: in flight'); const sent = P.n('adminSetConfigSection').length; assert.equal(sent, 1, 'premise: sent once');
  await signOut(P); G.open(); await settle(30); await P.signIn(); await settle(60);
  assert.deepEqual(onScreen(P), BACK, 'the view and its nav are back, on a phone too');
  assert.deepEqual([P.state().config && P.state().config.phase !== 'sending', P.n('adminSetConfigSection').length, P.reg().pending()], [true, sent, false], 'the read settled it');
  assert.ok(P.text().includes('19 min de base'), 'what landed is shown');
});
test('#918 P2: with nothing unfinished a later sign-in opens nothing by itself (the shell\'s own reload, as before)', async () => {
  const P = await page({ srv: server(seedThree) }); await P.signIn(); await P.open();
  await signOut(P); await P.signIn();
  assert.deepEqual([P.reg().mounted, P.reg().nav.classList.contains('hidden')], [false, true]);
});
test('[S4 REAL] #917 P2: an unresolved create belongs to its admin — the same one finds it after signing in again; another account never sees it and is never held by it', async () => {
  const { P } = await s4((w) => w.failCatalog(3));
  await fillCreate(P); await sendCreate(P);
  assert.equal(P.state().create.phase, 'held', 'premise'); const op = ops(P)[0];
  const auth = async (uid) => { P.d.dispatchEvent(new P.w.CustomEvent('portal:auth', { detail: { uid } })); await settle(10); };
  await auth(null); await auth('uAdmin');
  assert.deepEqual([P.state().create && P.state().create.draft.opId, P.reg().pending()], [op, true], 'the same admin');
  await auth(null); await auth('uOther'); P.d.dispatchEvent(new P.w.CustomEvent('portal:signed-in')); await settle(40);
  assert.equal(P.reg().mounted, false, 'nothing of the previous admin opens');
  assert.equal(P.state().create, null); assert.equal(JSON.stringify(P.state()).includes(OWNER_EMAIL), false, 'no personal data crosses accounts');
  assert.deepEqual([P.reg().pending(), P.mods.shell.canLeave(), unloads(P)], [false, true, false], 'the next account\'s reload is free');
});
test('[S4 REAL] a replay after the owner already accepted (no invite in the answer) never says the invitation failed', async () => {
  const { w, srv, P } = await s4(); srv.fault.adminCreateBrand = ['afterDrop', async () => { await w.accept(w.db.get('brand_members/pizzeria_nueva/owner_invite/current'), 'ownerN1', OWNER_EMAIL); }];
  await fillCreate(P); await sendCreate(P);
  assert.equal(w.db.get('brand_members/pizzeria_nueva/owners') !== null, true, 'premise: accepted');
  assert.ok(P.text().includes('Listo: Pizzería Nueva ya estaba creado') && !P.text().includes('la invitación no salió'));
  assert.equal(globalThis.__mail.length, 0);
});

// ── «Corregir correo» (owner-approved mockup 12-17) on S5a's REAL adminResendOwnerInvite { brand_id, invite_rev, email } ─────────────
const NEW_EMAIL = 'ana.reyes@nuevo.test', NEW_MASK = 'a•••@nuevo.test', PN = 'Pizzería Nueva';
const OK_BOX = 'Correo corregido, pero la invitación no salió', LOST = 'No pudimos confirmar el cambio';
async function invited({ sent = true } = {}) {   // a brand created by the real core, its invite reported as sent (or not); the detail open
  const { w, srv, P } = await s4(async (x) => {
    const c = await x.call('adminCreateBrand', { op_id: 'op_cc_create', name: PN, first_branch: x.firstBranch('Centro'), owner: { name: 'Ana Reyes', email: OWNER_EMAIL } }); assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.equal((await x.call('adminMarkOwnerInviteSent', { brand_id: 'pizzeria_nueva', invite_rev: 1, ok: sent })).status, 200);
  });
  await openBrand(P, PN); return { w, srv, P, inv: () => w.db.get('brand_members/pizzeria_nueva/owner_invite') };
}
const typeMail = async (P, v) => { P.setVal('#rs-cemail', v); await settle(2); };
const toCorrect = async (P) => { P.btn('Corregir correo').click(); await settle(10); };
const submitMail = async (P, v = NEW_EMAIL) => { if (v !== null) await typeMail(P, v); P.btn('Enviar invitación').click(); await settle(140); };
const resends = (P) => P.n('adminResendOwnerInvite').map((c) => c.body);
const pageKeeps = (P, mail) => [P.host().innerHTML, JSON.stringify(P.state()), JSON.stringify({ ...P.w.sessionStorage }), P.w.location.href].some((x) => x.toLowerCase().includes(mail));

test('[S5a REAL] «Corregir correo» frame 1 → 2: beside «Reenviar invitación» until the owner accepts; it opens its own screen and asks nothing of the server', async () => {
  for (const sent of [true, false]) {
    const { w, P, inv } = await invited({ sent });
    assert.deepEqual([...P.host().querySelectorAll('.rs-ownacts button')].map((b) => b.textContent), ['Reenviar invitación', 'Corregir correo'], `sent ${sent}`);
    const before = P.calls.length; await toCorrect(P);
    assert.equal(P.calls.length, before, 'opening reads and writes nothing');
    assert.deepEqual([P.host().querySelector('h1').firstChild.textContent, P.host().querySelector('.rs-back').textContent, P.host().querySelector('.rs-lede').textContent], ['Corregir correo', PN, 'Cambiá el correo del dueño y le enviamos la invitación de nuevo.']);
    assert.ok(P.text().includes('Ana Reyes') && P.text().includes('Invitación actual: d•••@ejemplo.test') && P.text().includes('Le enviamos una invitación nueva a este correo. La anterior deja de funcionar.'));
    assert.deepEqual([P.host().querySelector('#rs-cemail').value, P.btn('Enviar invitación').disabled], ['', true], 'the address on record is masked: the field starts empty');
    P.btn('Volver').click(); await settle(60); assert.equal(P.state().page, 'detail');
    await w.accept(inv().current, 'ownerN1', OWNER_EMAIL); await backIn(P, PN);
    assert.deepEqual([P.btn('Corregir correo'), P.btn('Reenviar invitación')], [undefined, undefined], 'accepted: neither');
  }
});

test('[S5a REAL] «Corregir correo» frame 2 → 3: one request, the new link to the new address, the old link dead; back on the detail with the masked address; the typed address is kept nowhere', async () => {
  const { w, P, inv } = await invited(); const old = inv().current; await toCorrect(P);
  await typeMail(P, '  Ana.Reyes@Nuevo.test '); const go = P.btn('Enviar invitación'); assert.equal(go.disabled, false);
  go.click(); go.click(); await settle(140);
  assert.deepEqual(resends(P), [{ brand_id: 'pizzeria_nueva', invite_rev: 2, email: 'Ana.Reyes@Nuevo.test' }], 'once, no confirm step, at the revision read');
  assert.deepEqual(globalThis.__mail, [{ email: NEW_EMAIL, inviteId: inv().current }]); assert.notEqual(inv().current, old);
  assert.deepEqual(P.n('adminMarkOwnerInviteSent').map((c) => c.body), [{ brand_id: 'pizzeria_nueva', invite_rev: 3, ok: true }]);
  assert.equal((await w.accept(old, 'ownerN1', OWNER_EMAIL)).ok, false, 'the old link and address');
  assert.equal(P.state().page, 'detail');
  const toast = P.host().querySelector('.rs-top + .rs-toast'); assert.equal(toast && toast.textContent, `Invitación enviada a ${NEW_MASK}`);
  assert.equal(P.host().querySelector('.rs-own s').textContent, NEW_MASK); assert.ok(P.text().includes('Enviada el ') && P.text().includes('Cambiado por Sherpa'));
  assert.equal(pageKeeps(P, NEW_EMAIL), false);
});

test('[S5a REAL] «Corregir correo»: an invalid address says so at the field and cannot be sent; one only the server refuses lands at the same field', async () => {
  const { P, inv } = await invited(); await toCorrect(P);
  const err = () => { const e = P.host().querySelector('.rs-ferr'); return e && e.textContent; };
  await typeMail(P, 'ana.reyes@ejemplo'); assert.deepEqual([err(), P.btn('Enviar invitación').disabled], [null, true], 'not while typing');
  const input = P.host().querySelector('#rs-cemail'); input.dispatchEvent(new P.w.Event('change'));
  assert.deepEqual([err(), P.host().querySelectorAll('.rs-inp.rs-bad').length, P.host().querySelector('#rs-cemail') === input], ['Revisá el correo.', 1, true], 'the field is never rebuilt under the cursor');
  await typeMail(P, NEW_EMAIL); assert.deepEqual([err(), P.btn('Enviar invitación').disabled, P.host().querySelectorAll('.rs-inp.rs-bad').length], [null, false, 0]);
  await submitMail(P, 'ana@nuevo.x');
  assert.deepEqual([err(), P.host().querySelector('#rs-cemail').value, inv().seq, globalThis.__mail.length], ['Revisá el correo.', 'ana@nuevo.x', 2, 0], 'the server\'s own check (400 email)');
  await submitMail(P); assert.equal(inv().seq, 4);
});

test('[S5a REAL] «Corregir correo»: saved but the mail did not go out ⇒ its own box with both actions; the resend goes to the NEW address', async () => {
  const { P, inv } = await invited(); await toCorrect(P); globalThis.__mailFail = true; await submitMail(P);
  const box = () => P.host().querySelector('.rs-cards > .rs-result');
  assert.deepEqual([box().querySelector('b').textContent, box().querySelector('s').textContent, [...box().querySelectorAll('button')].map((b) => b.textContent)], [OK_BOX, 'Ya guardamos el correo nuevo. Volvé a enviar la invitación.', ['Reenviar invitación', 'Corregir correo']]);
  assert.deepEqual([P.host().querySelector('.rs-own .rs-chip').textContent, P.host().querySelector('.rs-top + .rs-toast')], ['No se pudo enviar', null]);
  globalThis.__mailFail = false; box().querySelector('button').click(); await settle(140);
  assert.deepEqual([globalThis.__mail.at(-1).email, globalThis.__mail.at(-1).inviteId, box()], [NEW_EMAIL, inv().current, null]);
});

test('[S5a REAL] «Corregir correo» from the create\'s «la invitación no salió» box (crop C) opens the same screen', async () => {
  const { P } = await s4(); await fillCreate(P); globalThis.__mailFail = true; await sendCreate(P);
  const box = P.host().querySelector('.rs-cards > .rs-result'); assert.deepEqual([...box.querySelectorAll('button')].map((b) => b.textContent), ['Reenviar invitación', 'Corregir correo']);
  box.querySelectorAll('button')[1].click(); await settle(10); assert.equal(P.state().page, 'correct');
  globalThis.__mailFail = false; await submitMail(P); assert.ok(P.text().includes(`Invitación enviada a ${NEW_MASK}`) && !P.text().includes('la invitación no salió'));
});

test('[S5a REAL] «Corregir correo»: the owner accepted meanwhile ⇒ nothing sent, back on the detail with «ya fue aceptada»', async () => {
  const { w, P, inv } = await invited(); await toCorrect(P); await w.accept(inv().current, 'ownerN1', OWNER_EMAIL); await submitMail(P);
  assert.equal(P.state().page, 'detail'); assert.ok(P.text().includes('La invitación ya fue aceptada.') && P.text().includes('Aceptada'));
  assert.deepEqual([globalThis.__mail.length, P.btn('Corregir correo')], [0, undefined]);
});

test('[S5a REAL] «Corregir correo»: someone else resent meanwhile ⇒ «Algo cambió», the typed address stays, and the next send uses the revision now read', async () => {
  const { w, P } = await invited(); await toCorrect(P); assert.equal((await w.call('adminResendOwnerInvite', { brand_id: 'pizzeria_nueva', invite_rev: 2 })).status, 200);
  await submitMail(P);
  assert.ok(P.text().includes('Algo cambió mientras revisabas.')); assert.deepEqual([P.state().page, P.host().querySelector('#rs-cemail').value, globalThis.__mail.length], ['correct', NEW_EMAIL, 0]);
  await submitMail(P, null); assert.deepEqual(resends(P).map((b) => b.invite_rev), [2, 3]); assert.ok(P.text().includes(`Invitación enviada a ${NEW_MASK}`));
});

test('[S5a REAL] «Corregir correo»: no answer and nothing written ⇒ «No pudimos confirmar», the address stays; the retry READS first, then sends', async () => {
  const { srv, P, inv } = await invited(); await toCorrect(P); srv.fault.adminResendOwnerInvite = ['drop']; await submitMail(P);
  assert.ok(P.text().includes(LOST) && P.text().includes('Revisá tu internet y volvé a intentar. El correo que escribiste sigue acá.'));
  assert.deepEqual([P.host().querySelector('#rs-cemail').value, inv().seq, P.reg().canLeave()], [NEW_EMAIL, 2, true]);
  const at = P.calls.length; await submitMail(P, null);
  assert.deepEqual(P.calls.slice(at, at + 2).map((c) => c.fn), ['adminGetBrand', 'adminResendOwnerInvite']); assert.ok(P.text().includes(`Invitación enviada a ${NEW_MASK}`));
});

const MOVED = 'Algo cambió mientras revisabas.';
const held = (P) => [P.state().page, (P.host().querySelector('#rs-cemail') || {}).value, P.text().includes(MOVED), P.text().includes(OK_BOX), P.text().includes('Invitación enviada')];
const other = async (w, rev, email) => assert.equal((await w.call('adminResendOwnerInvite', { brand_id: 'pizzeria_nueva', invite_rev: rev, email })).status, 200);
test('[S5a REAL] «Corregir correo»: the answer was lost but the change LANDED ⇒ never claimed: «Algo cambió», the address kept, the current one shown, nothing sent by itself — also when the read failed too', async () => {
  for (const readFails of [false, true]) {
    const { srv, P, inv } = await invited(); await toCorrect(P); srv.fault.adminResendOwnerInvite = ['afterDrop']; if (readFails) srv.fault.adminGetBrand = ['drop'];
    await submitMail(P);
    if (readFails) { assert.ok(P.text().includes(LOST)); await submitMail(P, null); }
    assert.deepEqual(held(P), ['correct', NEW_EMAIL, true, false, false]); assert.ok(P.text().includes(`Invitación actual: ${NEW_MASK}`));
    assert.deepEqual([resends(P).length, inv().seq, globalThis.__mail.length], [1, 3, 0]);
    await submitMail(P, null); assert.deepEqual([resends(P).at(-1).invite_rev, globalThis.__mail, P.state().page], [3, [{ email: NEW_EMAIL, inviteId: inv().current }], 'detail'], 'the admin decides: sent again, one mail');
  }
});

test('[S5a REAL] #923 P2-1: ours was lost and ANOTHER admin corrected it to an address with the SAME mask ⇒ «Algo cambió», the typed address stays, never «Correo corregido»', async () => {
  const { w, srv, P } = await invited(); await toCorrect(P); srv.fault.adminResendOwnerInvite = ['drop']; await submitMail(P);
  await other(w, 2, 'alberto@nuevo.test'); await submitMail(P, null);
  assert.deepEqual(held(P), ['correct', NEW_EMAIL, true, false, false], 'a mask proves nothing');
  assert.ok(P.text().includes(`Invitación actual: ${NEW_MASK}`), 'premise: the two addresses share their mask'); assert.deepEqual([resends(P).length, globalThis.__mail.length], [1, 0]);
});

test('[S5a REAL] #923 P2-2: ours commits, ANOTHER correction commits, our answer arrives late ⇒ the superseded link is not mailed, nothing is marked, no delivery is claimed', async () => {
  const { w, srv, P, inv } = await invited(); await toCorrect(P); const real = w.call;
  w.call = async (fn, b, t) => { const r = await real(fn, b, t); if (fn === 'adminResendOwnerInvite' && b.email === NEW_EMAIL) { w.call = real; await other(w, 3, 'otra@ejemplo.test'); } return r; };
  await submitMail(P);
  assert.deepEqual([globalThis.__mail.length, P.n('adminMarkOwnerInviteSent').length, inv().seq, inv().sent || null], [0, 0, 4, null], 'a superseded link is never mailed');
  assert.deepEqual(held(P), ['correct', NEW_EMAIL, true, false, false]); assert.ok(P.text().includes('Invitación actual: o•••@ejemplo.test'));
  void srv;
});

test('[S5a REAL] #923 P2-2: superseded while the mail leaves ⇒ the stale mark says so: «Algo cambió», never «Invitación enviada» — correction and plain resend', async () => {
  for (const plain of [false, true]) {
    const { w, srv, P } = await invited(); srv.fault.adminMarkOwnerInviteSent = [() => other(w, 3, 'otra@ejemplo.test')];
    if (plain) { P.btn('Reenviar invitación').click(); await settle(140); } else { await toCorrect(P); await submitMail(P); }
    assert.equal(globalThis.__mail.length, 1, 'premise: the mail had left');
    assert.ok(P.text().includes(MOVED) && !P.text().includes('Invitación reenviada') && !P.text().includes('Invitación enviada a'), `plain ${plain}`); assert.ok(P.text().includes('o•••@ejemplo.test'));
    if (plain) { P.btn('Reenviar invitación').click(); await settle(140); assert.ok(P.text().includes('Invitación reenviada a o•••@ejemplo.test') && !P.text().includes(MOVED), 'the next one is clean'); }
  }
});

test('[S5a REAL] #923 P2-2: corrected by another admin right AFTER ours was mailed and reported ⇒ the message names the address mailed, the card the current one', async () => {
  const { w, srv, P } = await invited(); await toCorrect(P); srv.fault.adminGetBrand = ['pass', () => other(w, 4, 'otra@ejemplo.test')]; await submitMail(P);
  assert.deepEqual([P.host().querySelector('.rs-top + .rs-toast').textContent, P.host().querySelector('.rs-own s').textContent], [`Invitación enviada a ${NEW_MASK}`, 'o•••@ejemplo.test'], 'the recipient named is the one mailed');
});

test('[S5a REAL] #923 P2-2: the invite cannot be read before mailing ⇒ not mailed, «no salió», reported as failed', async () => {
  const { srv, P, inv } = await invited(); await toCorrect(P); srv.fault.adminGetBrand = ['drop']; await submitMail(P);
  assert.ok(P.text().includes(OK_BOX)); assert.deepEqual([globalThis.__mail.length, inv().sent.ok, P.n('adminMarkOwnerInviteSent').map((c) => c.body)], [0, false, [{ brand_id: 'pizzeria_nueva', invite_rev: 3, ok: false }]]);
});

test('[S5a REAL] #924 P2: the create is left while the invite is read before mailing ⇒ the return mails once and the old page never mails', async () => {
  const { w, P } = await s4(); const G = gate(); const real = w.call;
  w.call = async (fn, b, t) => { const r = await real(fn, b, t); if (fn === 'adminGetBrand') { w.call = real; await G.wait(); } return r; };   // the ANSWER is late: it was read at revision 1
  await fillCreate(P); await sendCreate(P); assert.equal(globalThis.__mail.length, 0, 'premise: held at the read');
  await leaveView(P); await P.open(); await settle(160); assert.equal(globalThis.__mail.length, 1, 'premise: the return finished the create');
  G.open(); await settle(60); assert.equal(globalThis.__mail.length, 1, 'an obsolete page never mails');
  assert.deepEqual(P.n('adminMarkOwnerInviteSent').map((c) => c.body.ok), [true]);
});

test('[S5a REAL] #924 P2: signed out, or left, while the invite is read before mailing ⇒ nothing is mailed nor marked — correction and plain resend', async () => {
  for (const [what, leave] of [['correction', signOut], ['resend', signOut], ['resend', leaveView]]) {
    const { srv, P, inv } = await invited(); const G = gate();
    if (what === 'correction') { await toCorrect(P); await typeMail(P, NEW_EMAIL); }
    srv.fault.adminGetBrand = [() => G.wait()]; P.btn(what === 'correction' ? 'Enviar invitación' : 'Reenviar invitación').click(); await settle(60);
    assert.deepEqual([inv().seq, globalThis.__mail.length], [3, 0], 'premise: written, held at the read');
    await leave(P); G.open(); await settle(60);
    assert.deepEqual([globalThis.__mail.length, P.n('adminMarkOwnerInviteSent').length], [0, 0], `an obsolete ${what} never mails`);
  }
});

test('[S5a REAL] #923 P2-2 class: a create whose answer was lost, then ANOTHER admin corrected the owner ⇒ the replay never mails their link to the old address', async () => {
  const { w, srv, P } = await s4(); srv.fault.adminCreateBrand = ['afterDrop', () => other(w, 1, 'otra@ejemplo.test')];
  await fillCreate(P); await sendCreate(P);
  assert.deepEqual([P.state().page, globalThis.__mail.length, P.n('adminMarkOwnerInviteSent').length], ['detail', 0, 0], 'the link belongs to the other address');
  assert.ok(P.text().includes(MOVED) && !P.text().includes('salió con la creación') && P.text().includes('o•••@ejemplo.test'));
});

test('[S5a REAL] «Corregir correo»: in flight it holds the page, frozen; left anyway, the return READS what happened and sends nothing again; another account finds nothing', async () => {
  const { srv, P, inv } = await invited(); await toCorrect(P); const G = gate(); srv.fault.adminResendOwnerInvite = [() => G.wait()];
  await typeMail(P, NEW_EMAIL); P.btn('Enviar invitación').click(); await settle(10);
  assert.deepEqual([P.reg().canLeave(), P.reg().pending(), P.btn('Enviar invitación').disabled, P.btn('Volver').disabled, P.host().querySelector('#rs-cemail').disabled], [false, true, true, true, true]);
  P.host().querySelector('.rs-back').click(); await settle(10); assert.equal(P.state().page, 'correct');
  await leaveView(P); G.open(); await settle(60); await P.open(); await settle(100);
  assert.deepEqual([resends(P).length, inv().seq, globalThis.__mail.length, P.reg().pending(), ...held(P)], [1, 3, 0, false, 'correct', NEW_EMAIL, true, false, false]);
  P.d.dispatchEvent(new P.w.CustomEvent('portal:auth', { detail: { uid: 'uOther' } })); await settle(10);
  assert.equal(pageKeeps(P, NEW_EMAIL), false);
});

test('[S5a REAL] «Corregir correo»: a refusal with no copy of its own shows the family copy and keeps the address; a 403 closes the area', async () => {
  const { w, srv, P } = await invited(); await toCorrect(P); await w.switchOff(); await submitMail(P);
  assert.ok(P.text().includes('No se pudo completar.') && !P.text().includes('writes_disabled')); assert.equal(P.host().querySelector('#rs-cemail').value, NEW_EMAIL);
  srv.token = 'TK-merchant'; await submitMail(P, null); assert.ok(P.text().includes('No tenés acceso a esta sección.')); assert.equal(pageKeeps(P, NEW_EMAIL), false);
});

test('[S5a REAL] «Activar» with the platform\'s pricing gate off (503 pricing_meta_not_live): «No se pudo completar», nothing activated — never a silent re-read', async () => {
  const w = await activationWorld(); const c = await w.a.readyBrand('Pizzería Del Valle');
  const P = await page({ srv: server(null, { real: w }) }); await P.signIn(); await P.open(); await openBrand(P, 'Pizzería Del Valle');
  await w.pricingOff(); P.btn('Activar restaurante').click(); await settle(5); P.btn('Activar').click(); await settle(100);
  assert.ok(P.text().includes('No se pudo completar.') && P.text().includes('Volvé a revisar y probá de nuevo.'), P.text().slice(-400)); assert.equal(P.text().includes('pricing_meta'), false);
  assert.deepEqual([w.state(c.brandId), P.n('adminActivateBrand').length], ['off', 1]);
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

test('[S4 REAL] 16b (SBS 12-16): the review keeps each schedule run whole and the confirm label on one line; a focused field has ONE ring; text never sits on a divider', async () => {
  const { P } = await s4(); const st = P.d.createElement('style'); st.textContent = readFileSync(join(DIR, 'styles.css'), 'utf8'); P.d.head.append(st);
  const css = (e) => P.w.getComputedStyle(e);
  P.btn('Crear restaurante').click(); await settle(5);
  assert.equal(css(P.host().querySelector('#rs-name')).boxShadow, 'none', 'the field box draws the ring; the input inside draws none');
  P.btn('Cancelar').click(); await settle(5);
  await fillCreate(P);
  const runs = [...P.host().querySelectorAll('.rs-drow .rs-run')];
  assert.ok(runs.length >= 1 && runs.every((r) => css(r).display === 'inline-block'), 'each run moves to the next line whole');
  const hours = P.n('adminCreateBrand').length === 0 && P.state().create.draft.branch.hours;
  assert.equal(runs[0].parentElement.textContent, hoursSummary(hours), 'the text is the summary, unchanged');
  assert.equal(css(P.btns('Crear restaurante').at(-1)).whiteSpace, 'nowrap');
  await sendCreate(P);
  const note = P.host().querySelector('.rs-ownacts + .rs-fnote');
  assert.ok(note && note.nextElementSibling, 'premise: the invite note above the team row');
  assert.equal(css(note).paddingBottom, '12px');
});

// ── «Eliminar borrador» on 5f's REAL S5b endpoint (adminDeleteDraftBrand, 2093a2fa0): frame 13 + crop H, and what the delete answers ──
const dels = (P) => P.n('adminDeleteDraftBrand').map((c) => c.body);
const sameDelete = (P) => new Set(dels(P).map((x) => JSON.stringify(x))).size;
const confirmDelete = async (P) => { P.btn('Eliminar borrador').click(); await settle(5); };
const sendDelete = async (P) => { await confirmDelete(P); P.btn('Eliminar').click(); await settle(160); };
const DEL_HELD = ['No se pudo completar.', 'Volvé a intentar en un momento.'];
const DEL_OFFLINE = ['Seguimos sin conexión', 'Volvé a intentar cuando tengás internet: usamos la misma solicitud.'];
const onList = (P) => [P.state().page, [...P.host().querySelectorAll('.rs-q')].some((q) => q.textContent.includes(PN))];   // the page, and whether the restaurant is a row
test('[S5b REAL] frame 13: the confirm names what goes; ONE exact request; the real delete; back on the list with the toast and the audit line', async () => {
  const { w, P } = await invited();
  const gen = await w.gen('pizzeria_nueva');
  await confirmDelete(P);
  assert.ok(P.text().includes('Vas a eliminar Pizzería Nueva: se borran su sucursal en borrador (Centro) y la invitación pendiente a Ana Reyes. No se puede deshacer.'), P.text().slice(-400));
  assert.equal(dels(P).length, 0, 'the confirm writes nothing');
  P.btn('Eliminar').click(); await settle(160);
  assert.deepEqual([dels(P).length, Object.keys(dels(P)[0]).sort(), dels(P)[0].brand_id, dels(P)[0].expected_generation], [1, ['brand_id', 'expected_generation', 'op_id'], 'pizzeria_nueva', gen]);
  assert.deepEqual([w.db.get('brands/pizzeria_nueva'), w.db.get('brand_members/pizzeria_nueva/_closed')], [null, true], 'the real delete ran: no brand, the roster is its tombstone');
  assert.deepEqual(onList(P), ['list', false], 'back on the list, the restaurant gone');
  assert.ok(P.text().includes('Borrador eliminado') && P.text().includes('Pizzería Nueva (borrador) eliminado por Sherpa'), P.text().slice(-300));
  assert.equal((await w.call('adminGetBrand', { brand_id: 'pizzeria_nueva' })).status, 404);
});
test('[S5b REAL] a lost answer: the SAME request again, the real replay answers the same 200 and re-runs nothing', async () => {
  const { w, srv, P } = await invited(); srv.fault.adminDeleteDraftBrand = ['afterDrop'];
  await sendDelete(P);
  assert.deepEqual([dels(P).length, sameDelete(P)], [2, 1], 'the retry is the same request, byte for byte');
  assert.deepEqual(onList(P), ['list', false]);
  assert.ok(P.text().includes('Borrador eliminado'));
  assert.equal(w.db.get('brands/pizzeria_nueva'), null);
});
test('[S5b REAL] the delete dies mid-way (503 unavailable): pending with «Reintentar»; the SAME request waits out the dead attempt and then finishes it', async () => {
  const { w, P } = await invited(); w.dieInDelete('pizzeria_nueva', 1);
  await sendDelete(P);
  assert.equal(typeof w.db.get('brands/pizzeria_nueva/closing/op_id'), 'string', 'premise: the restaurant is half deleted');
  for (const t of DEL_HELD) assert.ok(P.text().includes(t), `${t}: ${P.text().slice(-300)}`);
  assert.deepEqual([P.state().page, P.btn('Eliminar borrador'), P.btn('Eliminar'), P.text().includes('sin conexión')], ['detail', undefined, undefined, false], 'no second delete can start beside the pending one');
  assert.deepEqual([dels(P).length, sameDelete(P)], [2, 1], 'the 503, then the same request once more (the dead attempt still holds the restaurant)');
  P.btn('Reintentar').click(); await settle(160);
  for (const t of DEL_HELD) assert.ok(P.text().includes(t), 'too early: still pending, said the same way');
  w.pastLease();
  P.btn('Reintentar').click(); await settle(160);
  assert.deepEqual([dels(P).length, sameDelete(P), w.db.get('brands/pizzeria_nueva')], [4, 1, null], 'the same request finishes it');
  assert.ok(P.text().includes('Borrador eliminado'));
});
test('[S5b REAL] a pending delete survives leaving the page: back on the restaurant, the SAME request is offered again (a new one could never finish it)', async () => {
  const { w, P } = await invited(); w.dieInDelete('pizzeria_nueva', 1);
  await sendDelete(P);
  P.host().querySelector('.rs-back').click(); await settle(60);
  assert.deepEqual(onList(P), ['list', true], 'premise: it is still listed');
  await openBrand(P, PN);
  for (const t of DEL_HELD) assert.ok(P.text().includes(t), `${t}: ${P.text().slice(-300)}`);
  assert.equal(P.btn('Eliminar borrador'), undefined);
  w.pastLease();
  P.btn('Reintentar').click(); await settle(160);
  assert.deepEqual([sameDelete(P), w.db.get('brands/pizzeria_nueva')], [1, null]);
  assert.ok(P.text().includes('Borrador eliminado'));
  assert.deepEqual(tabDels(P), {}, 'settled: nothing of the request is kept in the tab');
});
test('[S5b REAL] no connection at all: «Seguimos sin conexión», the same request on «Reintentar»', async () => {
  const { w, srv, P } = await invited(); srv.fault.adminDeleteDraftBrand = ['drop', 'drop', 'drop'];
  await sendDelete(P);
  for (const t of DEL_OFFLINE) assert.ok(P.text().includes(t), `${t}: ${P.text().slice(-300)}`);
  assert.equal(typeof w.db.get('brands/pizzeria_nueva/name'), 'string', 'nothing reached the server');
  P.btn('Reintentar').click(); await settle(160);
  assert.deepEqual([dels(P).length, sameDelete(P), w.db.get('brands/pizzeria_nueva')], [4, 1, null]);
});
test('[S5b REAL] brand_busy (another admin\'s delete holds the restaurant): pending, never a refusal; the same request after it ends finds the restaurant gone', async () => {
  const { w, P } = await invited();
  const rival = await w.holdDelete('pizzeria_nueva'); await settle(20);
  await sendDelete(P);
  for (const t of DEL_HELD) assert.ok(P.text().includes(t), `${t}: ${P.text().slice(-300)}`);
  assert.equal(dels(P).length, 1, 'a busy restaurant is not hammered');
  rival.open(); assert.equal((await rival.done).status, 200, 'the other delete finishes');
  P.btn('Reintentar').click(); await settle(160);
  assert.deepEqual([sameDelete(P), onList(P)], [1, ['list', false]], 'the same request; the restaurant no longer exists: back on the list');
});
test('[S5b REAL] crop H `stale`: the restaurant changed since it was read ⇒ nothing deleted, «Volver a revisar» re-reads; a second try is a NEW request', async () => {
  const { w, P } = await invited();
  const r = await w.call('adminRename', { op_id: 'op_other_rename', kind: 'brand', id: 'pizzeria_nueva', name: 'Pizzería Otra', expected: await w.gen('pizzeria_nueva') });
  assert.equal(r.status, 200, `premise — another admin renamed it: ${JSON.stringify(r.body)}`);
  await sendDelete(P);
  assert.ok(P.text().includes('Algo cambió mientras revisabas.'), P.text().slice(-300));
  assert.equal(typeof w.db.get('brands/pizzeria_nueva/name'), 'string', 'nothing deleted');
  P.btn('Volver a revisar').click(); await settle(80);
  assert.ok(P.text().includes('Pizzería Otra'));
  await sendDelete(P);
  assert.deepEqual([dels(P).length, new Set(dels(P).map((x) => x.op_id)).size, w.db.get('brands/pizzeria_nueva')], [2, 2, null]);
});
test('[S5b REAL] writes_disabled (and any refusal with no drawing of its own): the family box where the confirm was, never a silent return', async () => {
  const { w, P } = await invited(); await w.switchOff();
  await sendDelete(P);
  assert.equal(dels(P).length, 1);
  assert.ok(P.text().includes('No se pudo completar.') && P.text().includes('Volvé a revisar y probá de nuevo.'), P.text().slice(-300));
  assert.equal(typeof w.db.get('brands/pizzeria_nueva/name'), 'string');
  assert.ok(P.btn('Volver a revisar'), 'the way on is a fresh read');
  P.host().querySelector('.rs-back').click(); await settle(60); await openBrand(P, PN);
  assert.deepEqual([!!P.btn('Eliminar borrador'), P.btn('Reintentar'), P.text().includes(DEL_HELD[1])], [true, undefined, false], 'a refused request is over: coming back offers a fresh delete, never the old one again');
});
test('[S5b REAL] brand_closing: while a delete of the restaurant is half-way, «Reenviar invitación» says so and offers the list (no silent re-read)', async () => {
  const { w, P } = await invited();
  w.dieInDelete('pizzeria_nueva', 1);
  const dead = await w.call('adminDeleteDraftBrand', { brand_id: 'pizzeria_nueva', op_id: 'op_other_delete', expected_generation: await w.gen('pizzeria_nueva') });
  assert.deepEqual([dead.status, dead.body.error], [503, 'unavailable'], 'premise: another admin\'s delete died half-way');
  P.btn('Reenviar invitación').click(); await settle(120);
  assert.deepEqual(P.n('adminResendOwnerInvite').length, 1);
  assert.ok(P.text().includes('Este restaurante se está eliminando.'), P.text().slice(-400));
  assert.equal(globalThis.__mail.length, 0, 'no link is mailed for a restaurant that is going');
});
test('[S5b REAL] (Codex #980-1) a rename while a delete of the restaurant is half-way: the REAL server refuses brand_closing; the refusal shows at once (no adminGetBrand re-read) and «Volver a la lista» leaves', async () => {
  const { w, P } = await invited();
  [...P.host().querySelectorAll('.rs-entry')].find((b) => b.textContent.includes('Nombre')).click(); await settle(10);
  pickBtns(P)[0].click(); await settle(5);
  typeName(P, 'Pizzería Nueva SPS'); await settle(2);
  barBtn(P, 'Revisar cambio').click(); await settle(5);
  w.dieInDelete('pizzeria_nueva', 1);
  const dead = await w.call('adminDeleteDraftBrand', { brand_id: 'pizzeria_nueva', op_id: 'op_other_delete', expected_generation: await w.gen('pizzeria_nueva') });
  assert.deepEqual([dead.status, dead.body.error], [503, 'unavailable'], 'premise: another admin\'s delete died half-way');
  const reads = P.n('adminGetBrand').length;
  saveName(P); await settle(80);
  assert.equal(P.n('adminRename').length, 1, 'ONE write, never resent');
  assert.equal(P.n('adminGetBrand').length, reads, 'nothing re-read: the brand is going away');
  assert.equal(P.state().rename.refusal, 'brand_closing');
  assert.equal(P.host().querySelector('.rn .modal'), null, 'the saving dialog is gone');
  assert.ok(P.text().includes('Este restaurante se está eliminando.'), P.text().slice(-400));
  assert.equal((await w.db.ref('brands/pizzeria_nueva/name').once('value')).val(), PN, 'nothing stored');
  [...P.host().querySelectorAll('.rn .rn-errbox button')].find((b) => b.textContent.trim() === 'Volver a la lista').click(); await settle(60);
  assert.equal(P.host().querySelector('.rn'), null);
  assert.ok(P.host().querySelectorAll('.rs-q').length > 0, 'back on the list');
});
test('[S5b REAL] id_retired: a create left half-way whose restaurant was then deleted never loops — that request is spent; the next «Crear» is a NEW one and creates it', async () => {
  const { w, P } = await s4((x) => x.failCatalog(3));
  await fillCreate(P); await sendCreate(P);
  for (const t of HELD) assert.ok(P.text().includes(t), t);
  const d = await w.call('adminDeleteDraftBrand', { brand_id: 'pizzeria_nueva', op_id: 'op_other_delete', expected_generation: await w.gen('pizzeria_nueva') });
  assert.equal(d.status, 200, `premise — another admin deleted the half-created restaurant: ${JSON.stringify(d.body)}`);
  P.btn('Reintentar').click(); await settle(140);
  assert.equal(P.text().includes(HELD[1]), false, `not held again: ${P.text().slice(-300)}`);
  assert.ok(P.text().includes('No se pudo completar.') && P.btns('Crear restaurante').length > 0, 'the family refusal, the review open again');
  await sendCreate(P);
  assert.ok(P.text().includes('Restaurante creado'), P.text().slice(-300));
  assert.equal(new Set(ops(P)).size, 2, 'a new request');
  assert.equal(brandsIn(w).length, 1);
  assert.notEqual(brandsIn(w)[0], 'pizzeria_nueva', 'a new id: the old one is retired');
});
test('16c: the delete\'s pending box spans the page foot like the refusal boxes beside it — never a narrow box at desktop (SBS 12-18, 1280)', () => {
  const css = readFileSync(join(DIR, 'styles.css'), 'utf8').replace(/\/\*[^]*?\*\//g, '');
  const sel = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => /(^|;)width:100%(;|$)/.test(m[2].replace(/\s/g, ''))).flatMap((m) => m[1].split(',').map((x) => x.trim()));
  for (const want of ['.rs .rs-pfoot .rs-refuse', '.rs .rs-pfoot .rs-result']) assert.ok(sel.includes(want), `${want} is width:100%`);
});

// ── Codex #937: the kept delete request has ONE owner (S.dels) and is always settled by its answer — navigation never strands it ──
const keptOps = (P) => { const st = JSON.stringify(P.state(), (k, v) => (k === 'host' || k === 'root' ? undefined : v)); return [...new Set(dels(P).map((x) => x.op_id))].filter((op) => st.includes(op)); };   // the delete op_ids the page still holds
const leaveBySidebar = async (P) => { P.d.getElementById('navprod').click(); await settle(60); assert.equal(P.reg().mounted, false, 'premise: the page was left through the sidebar'); };
test('[S5b REAL] #937-1: once «Eliminar» is sent, «Volver» cannot drop it and no second request can replace it; every try is the SAME op_id', async () => {
  const { w, srv, P } = await invited(); const g = gate(); w.dieInDelete('pizzeria_nueva', 1);
  srv.fault.adminDeleteDraftBrand = [() => g.wait()];
  await confirmDelete(P); P.btn('Eliminar').click(); await settle(10);
  const back = P.btn('Volver'); if (back && !back.disabled) { back.click(); await settle(5); }
  assert.equal(P.btn('Eliminar borrador'), undefined, 'no new delete can be started while one is out');
  g.open(); await settle(160);
  for (const t of DEL_HELD) assert.ok(P.text().includes(t), `${t}: ${P.text().slice(-300)}`);
  w.pastLease(); P.btn('Reintentar').click(); await settle(160);
  assert.deepEqual([new Set(dels(P).map((x) => x.op_id)).size, w.db.get('brands/pizzeria_nueva')], [1, null], 'one op_id from the first send to the finish');
});
test('[S5b REAL] #937-2: a final refusal that arrives after the admin left is still settled — coming back never re-sends the refused request', async () => {
  const { w, srv, P } = await invited(); await w.switchOff(); const g = gate();
  srv.fault.adminDeleteDraftBrand = [() => g.wait()];
  await confirmDelete(P); P.btn('Eliminar').click(); await settle(10);
  P.host().querySelector('.rs-back').click(); await settle(60);
  g.open(); await settle(160);   // the real writes_disabled lands while the list is on screen
  assert.deepEqual(keptOps(P), [], 'the refused request is not kept');
  await w.db.ref('platform_config/membership_writes_enabled').set(true);
  await openBrand(P, PN);
  assert.deepEqual([P.btn('Reintentar'), !!P.btn('Eliminar borrador'), typeof w.db.get('brands/pizzeria_nueva/name')], [undefined, true, 'string'], 'a fresh delete, behind its own confirm');
  assert.equal(dels(P).length, 1, 'nothing was sent again by itself');
});
test('[S5b REAL] #937-3: left through the sidebar while the delete is out, it dies half-way meanwhile; back on the restaurant it is retryable, never stuck sending', async () => {
  const { w, srv, P } = await invited(); const g = gate(); w.dieInDelete('pizzeria_nueva', 3);
  srv.fault.adminDeleteDraftBrand = [() => g.wait()];
  await confirmDelete(P); P.btn('Eliminar').click(); await settle(10);
  await leaveBySidebar(P);
  g.open(); await settle(200);
  await P.open(); await settle(80);
  for (const t of DEL_HELD) assert.ok(P.text().includes(t), `${t}: ${P.text().slice(-300)}`);
  const again = P.btn('Reintentar'); assert.ok(again && !again.disabled, '«Reintentar» is offered and enabled');
  w.heal('pizzeria_nueva'); w.pastLease(); again.click(); await settle(160);
  assert.deepEqual([new Set(dels(P).map((x) => x.op_id)).size, w.db.get('brands/pizzeria_nueva')], [1, null]);
});
test('[S5b REAL] #937-4: signing out forgets the kept delete request; signing in again offers a fresh delete, never the old op_id', async () => {
  const { w, P } = await invited(); w.dieInDelete('pizzeria_nueva', 3);
  await sendDelete(P);
  assert.ok(keptOps(P).length > 0, 'premise: a request is kept');
  P.d.dispatchEvent(new P.w.CustomEvent('portal:auth', { detail: { uid: null } })); await settle(20);
  assert.deepEqual(keptOps(P), [], 'nothing of the request survives the sign-out');
});

// ── Codex #939 (advisor design): the kept request lives in this tab's sessionStorage (ids, version, name), S.dels its cache ──
const tabStore = (P) => Object.fromEntries(Array.from({ length: P.w.sessionStorage.length }, (_, i) => P.w.sessionStorage.key(i)).map((k) => [k, P.w.sessionStorage.getItem(k)]));
const tabDels = (P) => Object.fromEntries(Object.entries(tabStore(P)).filter(([k]) => k.startsWith('sherpa.portal.restaurantes.del.')).map(([k, v]) => [k, JSON.parse(v)]));
async function reloadTab(P, srv, uid = 'uAdmin') { const saved = tabStore(P); const Q = await page({ srv, uid, storage: saved }); await Q.signIn(); await Q.open(); await settle(30); return Q; }
test('[S5b REAL] #939-a: a reload while the delete is out loses nothing — the new page offers the SAME request, which finishes the delete', async () => {
  const { w, srv, P } = await invited(); const g = gate(); w.dieInDelete('pizzeria_nueva', 1);
  srv.fault.adminDeleteDraftBrand = [() => g.wait()];
  await confirmDelete(P); P.btn('Eliminar').click(); await settle(10);
  const first = dels(P)[0]; assert.ok(first && first.op_id, 'premise: the delete is out');
  assert.deepEqual(Object.values(tabDels(P)), [{ brand_id: 'pizzeria_nueva', op_id: first.op_id, expected_generation: first.expected_generation, name: PN }], 'kept in the tab before it is sent: ids, version and name only');
  const Q = await reloadTab(P, srv);
  g.open(); await settle(200);   // the old page's request reaches the server and stops half-way; that page is gone
  await openBrand(Q, PN);
  for (const t of DEL_HELD) assert.ok(Q.text().includes(t), `${t}: ${Q.text().slice(-300)}`);
  assert.equal(Q.btn('Eliminar borrador'), undefined, 'no fresh delete beside the kept one');
  w.pastLease(); Q.btn('Reintentar').click(); await settle(200);
  assert.deepEqual([...new Set(dels(Q).map((x) => JSON.stringify(x)))], [JSON.stringify(first)], 'the SAME request, byte for byte');
  assert.equal(w.db.get('brands/pizzeria_nueva'), null, 'the delete finished');
  assert.deepEqual(tabDels(Q), {}, 'settled: nothing kept in the tab');
});
test('[S5b REAL] #939-b: another admin deleted it meanwhile — the read\'s not_found forgets the kept request; nothing holds the page', async () => {
  const { w, P } = await invited();
  const rival = await w.holdDelete('pizzeria_nueva'); await settle(20);
  await sendDelete(P);
  for (const t of DEL_HELD) assert.ok(P.text().includes(t), `premise: held — ${P.text().slice(-200)}`);
  assert.equal(Object.keys(tabDels(P)).length, 1, 'premise: kept in the tab');
  rival.open(); assert.equal((await rival.done).status, 200, 'the other admin\'s delete finishes');
  await leaveBySidebar(P); await P.open(); await settle(120);   // back: the read answers not_found
  assert.deepEqual([P.state().page, P.btn('Reintentar'), tabDels(P), P.reg().pending(), P.mods.shell.canLeave()], ['list', undefined, {}, false, true]);
});
test('[S5b REAL] #939-c: signing out removes every kept delete from the tab', async () => {
  const { w, P } = await invited(); w.dieInDelete('pizzeria_nueva', 3);
  await sendDelete(P);
  assert.equal(Object.keys(tabDels(P)).length, 1, 'premise: kept in the tab');
  assert.equal(JSON.stringify(tabDels(P)).includes(OWNER_EMAIL), false, 'no email in the tab');
  P.d.dispatchEvent(new P.w.CustomEvent('portal:auth', { detail: { uid: null } })); await settle(20);
  assert.deepEqual([tabDels(P), keptOps(P)], [{}, []], 'nothing of it survives the sign-out');
});
test('[S5b REAL] #939-d: another admin in the same tab never sees the first admin\'s kept request', async () => {
  const { w, srv, P } = await invited(); w.dieInDelete('pizzeria_nueva', 3);
  await sendDelete(P);
  const op = dels(P)[0].op_id; assert.equal(Object.keys(tabDels(P)).length, 1, 'premise: kept in the tab');
  const Q = await reloadTab(P, srv, 'uAdmin2');
  await openBrand(Q, PN);
  assert.deepEqual([Q.btn('Reintentar'), !!Q.btn('Eliminar borrador'), JSON.stringify(tabStore(Q)).includes(op), JSON.stringify(Q.state()).includes(op)], [undefined, true, false, false], 'a fresh page for the other admin; the first admin\'s request is gone from the tab');
});
test('[S5b REAL] #940-1: a sign-out before the page was ever mounted still removes every kept delete from the tab', async () => {
  const { w, srv, P } = await invited(); w.dieInDelete('pizzeria_nueva', 3);
  await sendDelete(P); assert.equal(Object.keys(tabDels(P)).length, 1, 'premise: kept in the tab');
  const saved = tabStore(P); const Q = await page({ srv, storage: saved });   // a reload; nobody signed in, the view never mounted
  assert.equal(Object.keys(tabDels(Q)).length, 1, 'premise: carried into the new page');
  Q.d.dispatchEvent(new Q.w.CustomEvent('portal:auth', { detail: { uid: null } })); await settle(20);
  assert.deepEqual(tabDels(Q), {}, 'the sign-out removes it although the view was never mounted');
});
test('[S5b REAL] #940-2: the tab cannot keep the request (QuotaExceededError) ⇒ nothing is sent; the family box; «Reintentar» once it can', async () => {
  const { w, P } = await invited(); const proto = P.w.Storage.prototype; const orig = proto.setItem;
  proto.setItem = function (k, v) { if (String(k).startsWith('sherpa.portal.restaurantes.del.')) throw new P.w.DOMException('full', 'QuotaExceededError'); return orig.call(this, k, v); };
  try {
    await sendDelete(P);
    assert.equal(dels(P).length, 0, 'nothing is sent while the request cannot be kept');
    for (const t of DEL_HELD) assert.ok(P.text().includes(t), `${t}: ${P.text().slice(-300)}`);
    assert.deepEqual([tabDels(P), keptOps(P), P.reg().pending()], [{}, [], false], 'nothing kept anywhere');
    assert.equal(typeof w.db.get('brands/pizzeria_nueva/name'), 'string', 'the restaurant is untouched');
  } finally { proto.setItem = orig; }
  P.btn('Reintentar').click(); await settle(200);
  assert.deepEqual([dels(P).length >= 1, w.db.get('brands/pizzeria_nueva'), tabDels(P)], [true, null, {}], 'once the tab can keep it, the delete goes through');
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
