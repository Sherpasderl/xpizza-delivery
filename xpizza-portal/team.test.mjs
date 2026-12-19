// PLAN-portal-team-invites T-b — «Equipo de trabajo» under a REAL DOM: jsdom over the shipped index.html with the REAL app.js,
// ventas.js, shell.js and team.js (auth.js and invite-mail.js stubbed — the two modules that import the Firebase CDN; fetch
// stubbed per function). Every state, the invite / mail-failure / reissue / edit / remove paths, draft retention across a nav
// switch, and the privacy rules (a stale response or a stale invite never renders or mails after the account changes).
// Run: node --test xpizza-portal/team.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { DIR, installFetch, okJson, errJson } from './ventas-harness.mjs';
import * as TL from './team-logic.js';

const { JSDOM } = createRequire(join(DIR, '..', 'xpizza-functions', 'package.json'))('jsdom');
const HTML = readFileSync(join(DIR, 'index.html'), 'utf8');
const OWNER_CAPS = ['catalog.read_editor', 'catalog.edit', 'catalog.publish', 'catalog.fiscal_ack', 'stats.read', 'availability.set', 'location.prep',
  'location.pause', 'location.hours', 'team.invite', 'team.revoke'];
const branch = (rid, name, caps = OWNER_CAPS, state = 'member') => ({ rid, brand_id: 'marca_t', role: 'owner', state, caps, name,
  identity_version: 2, editable: { prep_default_min: 20 }, readonly: { active: true, radius_km: 4, hours: null, phone: '+50400000000' },
  control: { state: 'open', paused_until: null, pause_reason: null, pause_since: null }, devices: 0, last_order_today: null });
const E1 = (over = {}) => ({ brands: [{ brand_id: 'marca_t', name: 'Pizzería Del Valle' }], branches: [branch('r_cen', 'Centro'), branch('r_tre', 'Col. Trejo')],
  membership_writes_enabled: true, ...over });
const INV = (n) => `inviteT${String(n).padStart(4, '0')}AAAAAAAAAAAAAAAA`;
// now: one injected clock — the pure test passes the SAME instant to the fixture and to rowsFrom (a DOM page renders later, so its interval only grows)
const LIST = (over = {}, now = Date.now()) => ({ ok: true, owner: { uid: 'uOwnerT1', name: 'Marcela Pineda', email: 'duena@m.hn' },
  managers: [{ uid: 'mgrT0001', name: 'Jorge Ayala', email: 'jorge@m.hn', rids: ['r_cen'], can_edit_menu: false }],
  pending: [{ inviteId: INV(1), name: 'Ana Reyes', email: 'ana@m.hn', rids: ['r_tre'], can_edit_menu: true, created_at: now - 2 * 3600e3, expires_at: now + 5 * 864e5 }],
  uses_platform_factura: false, ...over });
const MENU = () => okJson({ source: { restaurant_id: 'r_cen', schema_version: 1, items: [], extras: [], structure: { schema_version: 2, item_order: [], categories: [] } }, sourceUpdateTime: 'T', activeVersionId: 'v', usesPlatformFactura: false });
const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));

// the harness's loader handles app / ventas / shell; team.js also imports shell.js and invite-mail.js, so this suite loads the
// four modules itself with the same rewrite technique (same module instances: shell.js is imported once, by its temp URL)
async function loadAll({ live = false } = {}) {
  const tag = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const auth = join(DIR, `__team-auth-stub.${tag}.mjs`);
  const mail = join(DIR, `__team-mail-stub.${tag}.mjs`);
  writeFileSync(auth, 'export const token = async () => "TK-team";\nexport const login = async () => {};\nexport const logout = async () => {};\nexport const authErrorMessage = () => "";\n');
  writeFileSync(mail, 'export const sendInviteLink = async (email, id) => { const h = globalThis.__mail; h.calls.push([email, id]); if (h.hold) await h.hold; if (h.fail) throw new Error("mail"); };\n');
  const tmp = (n) => join(DIR, `__team-under-test.${n}.${tag}.mjs`);
  const url = (n) => `./__team-under-test.${n}.${tag}.mjs`;
  const files = [auth, mail];
  const mods = {};
  // U1: the shared Pagos flag — the shipped file (dark) unless a cell asks for the live row
  const flag = join(DIR, `__team-flag.${tag}.mjs`); writeFileSync(flag, `export const PAGOS_LIVE = ${live};\n`); files.push(flag);
  try {
    for (const name of ['app', 'ventas', 'shell', 'team']) {
      const src = readFileSync(join(DIR, `${name}.js`), 'utf8')
        .replace(/from '\.\/auth\.js'/g, `from './__team-auth-stub.${tag}.mjs'`)
        .replace(/from '\.\/invite-mail\.js'/g, `from './__team-mail-stub.${tag}.mjs'`)
        .replace(/from '\.\/pagos-flag\.js'/g, live ? `from './__team-flag.${tag}.mjs'` : "from './pagos-flag.js'")
        .replace(/from '\.\/app\.js'/g, `from '${url('app')}'`)
        .replace(/from '\.\/shell\.js'/g, `from '${url('shell')}'`);
      writeFileSync(tmp(name), src); files.push(tmp(name));
      mods[name] = await import(pathToFileURL(tmp(name)).href);
    }
    return mods;
  } finally { for (const f of files) { try { unlinkSync(f); } catch (_) { /* best effort */ } } }
}

async function page({ e1 = E1(), list = LIST(), on = {}, live = false } = {}) {
  const dom = new JSDOM(HTML, { url: 'https://portal.test/', pretendToBeVisual: true });
  const w = dom.window;
  // the browser's MODAL <dialog> (jsdom has no showModal): the spec's own rules the view relies on, no laxer — showModal refuses a
  // detached dialog or one already open non-modally (InvalidStateError), is a no-op on an open modal one, opens it and puts it in the
  // TOP LAYER and runs the dialog focusing steps; show() opens it non-modally (never the top layer); close() leaves the top layer,
  // restores focus as real Chrome does (Codex #290: probed, see close below) and fires `close`; escape() is the
  // browser's Escape: the TOPMOST modal gets a cancelable `cancel` and is closed unless the page prevented it
  const top = [];
  const opened = new Map(), closed = new Map();   // per dialog: how many times it was really opened / closed (a repaint must do neither)
  const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  const prevFocus = new Map();
  const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const DP = w.HTMLDialogElement.prototype;
  DP.showModal = function () {
    if (!this.isConnected) throw new w.DOMException('not connected', 'InvalidStateError');
    if (this.open) { if (top.includes(this)) return; throw new w.DOMException('open, not modal', 'InvalidStateError'); }
    prevFocus.set(this, w.document.activeElement);   // the spec's «previously focused element»
    this.setAttribute('open', ''); top.push(this); bump(opened, this);
    // the dialog focusing steps: the autofocus delegate, else the first focusable descendant (Chrome probe: showModal focuses the 1st button)
    const f = this.querySelector('[autofocus]') || this.querySelector(FOCUSABLE);
    if (f) f.focus();
  };
  DP.show = function () { if (!this.open) { this.setAttribute('open', ''); bump(opened, this); } };
  DP.close = function () {
    if (!this.open) return;
    this.removeAttribute('open'); const i = top.indexOf(this); if (i >= 0) top.splice(i, 1); bump(closed, this);
    // native focus restoration, as REAL Chrome does it (review-portal/slot-1114/dialog-focus-probe.mjs, 11-23): back to the element focused at
    // showModal when that is still connected and focus is inside the dialog or nowhere (its focused child already removed); never otherwise
    const prev = prevFocus.get(this); prevFocus.delete(this);
    const a = w.document.activeElement;
    if (prev && prev !== w.document.body && prev.isConnected && (!a || a === w.document.body || this.contains(a))) prev.focus();
    this.dispatchEvent(new w.Event('close'));
  };
  const escape = () => { const t = top[top.length - 1]; if (!t) return; if (t.dispatchEvent(new w.Event('cancel', { cancelable: true }))) t.close(); };
  w.scrollTo = () => {};
  for (const k of ['window', 'document', 'CustomEvent', 'Event', 'HTMLElement', 'Node', 'MutationObserver', 'sessionStorage', 'localStorage', 'history']) {   // history: the app's pushState / back reach the window's own (Codex #290)
    Object.defineProperty(globalThis, k, { value: k === 'window' ? w : w[k], configurable: true, writable: true });
  }
  globalThis.__branchesDirect = true;
  globalThis.__mail = { calls: [], fail: false, hold: null };
  const st = { list, e1 };
  const calls = installFetch((fn) => {
    const last = calls[calls.length - 1];
    if (on[fn]) return on[fn](last && last.body, st);
    if (fn === 'getMyBranches') return okJson(st.e1);
    if (fn === 'getEditableCatalog') return MENU();
    if (fn === 'getBranchAvailability') return okJson({ branches: [] });
    if (fn === 'memberList') return okJson(st.list);
    return errJson(404, { error: 'not_found' });
  });
  const mods = await loadAll({ live });
  const d = w.document;
  const reg = () => mods.shell._registered.find((r) => r.id === 'equipo');
  const host = () => reg().main;
  const text = () => host().textContent.replace(/\s+/g, ' ');
  const btn = (label, root = host()) => [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
  const modal = () => host().querySelector('dialog[open] .modal');   // the shipped modal, inside its native modal <dialog>
  const n = (fn) => calls.filter((c) => c.fn === fn);
  const signIn = async (uid = 'uOwnerT1') => {
    d.dispatchEvent(new w.CustomEvent('portal:auth', { detail: { uid } }));
    d.dispatchEvent(new w.CustomEvent('portal:signed-in'));
    await settle(40);
  };
  const open = async () => { reg().nav.click(); await settle(); };
  const type = (id, v) => { const i = d.getElementById(id); i.value = v; i.dispatchEvent(new w.Event('input')); };
  return { dom, w, d, mods, st, calls, reg, host, text, btn, modal, n, signIn, open, type, topLayer: () => [...top], escape,
    toggles: (dl) => [opened.get(dl) || 0, closed.get(dl) || 0] };
}

// ── pure logic ───────────────────────────────────────────────────────────────────────────────────────────────────────────
test('team-logic: rows, labels, relative time, validation, modal copy — verbatim prototype v3.1', () => {
  const brs = [{ rid: 'r_cen', name: 'Centro' }, { rid: 'r_tre', name: 'Col. Trejo' }];
  const now = 1_790_000_000_000;   // fixed: no wall-clock read between the fixture and the assertion
  const rows = TL.rowsFrom(LIST({}, now), brs, now);
  assert.deepEqual(rows.map((r) => [r.kind, r.name, r.role, r.branches, r.editLabel, r.state]), [
    ['owner', 'Marcela Pineda', 'Dueño', 'Todas', 'Edita y publica', 'Activo'],
    ['manager', 'Jorge Ayala', 'Gerente de sucursal', 'Centro', 'Solo agotados', 'Activo'],
    ['pending', 'Ana Reyes', 'Gerente de sucursal', 'Col. Trejo', 'Edita · el dueño publica', 'Invitación pendiente']]);   // G7a A1 (owner 12-13): a manager never publishes
  assert.equal(rows[2].sub, 'Invitación enviada a ana@m.hn · hace 2 h · sin usar');
  assert.equal(TL.rowsFrom(LIST({ uses_platform_factura: true }, now), brs, now)[2].editLabel, 'Edita · el dueño publica', 'G7a A1: the same label at every brand (no factura fork)');
  assert.equal(TL.teamCount(rows), '3 personas', 'a proper plural (D2, slot-1114 sweep)');
  assert.equal(TL.teamCount(rows.slice(0, 1)), '1 persona', 'and the singular');
  for (const [ms, t] of [[0, 'ahora'], [59e3, 'ahora'], [12 * 60e3, 'hace 12 min'], [3 * 3600e3, 'hace 3 h'], [864e5, 'hace 1 día'], [4 * 864e5, 'hace 4 días']]) assert.equal(TL.relTime(now - ms, now), t);
  for (const e of ['a@b.co', 'nombre.apellido@correo.com.hn']) assert.ok(TL.emailOk(e), e);
  for (const e of ['', 'a@b', 'a b@c.com', 'a@@b.com', 'a@b.c']) assert.ok(!TL.emailOk(e), e);
  const v = TL.inviteView(TL.newDraft(), brs);
  assert.deepEqual([v.title, v.cta, v.foot, v.disabled], ['Invitar gerente', 'Enviar invitación', 'Elegí al menos una sucursal', true]);
  assert.equal(TL.inviteView({ ...TL.newDraft(), name: 'Ana', email: 'ana@m', rids: ['r_cen'] }, brs).disabled, true, 'an invalid email: refused locally (logic)');
  const full = { ...TL.newDraft(), name: 'Ana', email: 'ana@m.hn', rids: ['r_cen'], canEdit: true };
  const v2 = TL.inviteView(full, brs);
  assert.deepEqual([v2.disabled, v2.foot, v2.brText, v2.permText], [false, '1 sucursal(es)', 'Centro', ' y permiso para editar el menú']);
  assert.equal(v2.canEditNote, TL.CAN_EDIT_NOTE, 'G7a A1: one note at every brand');
  const ed = TL.inviteView(TL.editDraft(rows[1]), brs);
  assert.deepEqual([ed.title, ed.cta, ed.sub], ['Editar a Jorge Ayala', 'Guardar', 'Cambiá sus sucursales o su permiso de menú.']);
  assert.deepEqual(TL.removeView(rows[1], brs), { title: '¿Quitar el acceso a Jorge Ayala?', email: 'jorge@m.hn', cta: 'Quitar acceso', done: 'Acceso quitado',
    body: 'Deja de entrar al portal y al handheld de Centro en el momento. Los equipos que vinculó siguen funcionando.' });
  assert.equal(TL.removeView(rows[2], brs).title, '¿Cancelar la invitación de Ana Reyes?');
  assert.ok(TL.isStale('not_a_manager') && TL.isStale('not_reissuable:consumed') && !TL.isStale('unavailable') && !TL.isStale(undefined));
});

// ── visibility (Q1) ──────────────────────────────────────────────────────────────────────────────────────────────────
test('the Equipo nav is HIDDEN while membership_writes_enabled is off or without team.revoke; a direct goto falls back to Productos', async () => {
  const off = await page({ e1: E1({ membership_writes_enabled: false }) });
  await off.signIn();
  assert.ok(off.reg().nav.classList.contains('hidden') && off.reg().mn.classList.contains('hidden'), 'flag off → absent');
  off.mods.shell.goto('equipo'); await settle();
  assert.ok(off.host().classList.contains('hidden') && off.n('memberList').length === 0, 'a direct goto falls back; nothing is fetched');
  const mgr = await page({ e1: E1({ branches: [branch('r_cen', 'Centro', ['catalog.read_editor', 'availability.set'])] }) });
  await mgr.signIn('uMgrT0001');
  assert.ok(mgr.reg().nav.classList.contains('hidden'), 'a manager (no team.revoke) never sees it');
  const ok = await page();
  await ok.signIn();
  assert.ok(!ok.reg().nav.classList.contains('hidden'), 'owner + flag on → shown');
  assert.equal(ok.reg().nav.textContent.trim(), 'Equipo de trabajo');
});

// ── states ───────────────────────────────────────────────────────────────────────────────────────────────────────────
test('normal: the table — owner «Sos vos», a manager (Editar / Quitar acceso), a pending invite (Reenviar / Cancelar invitación); text only', async () => {
  const p = await page({ list: LIST({ managers: [{ uid: 'mgrT0001', name: '<img src=x onerror=alert(1)>', email: 'jorge@m.hn', rids: ['r_cen'], can_edit_menu: false }] }) });
  await p.signIn(); await p.open();
  const t = p.text();
  for (const s of ['Equipo de trabajo', TL.TEAM_LEDE, 'Personas', '3 personas', 'Marcela Pineda', 'Sos vos', 'Gerente de sucursal', 'Centro', 'Solo agotados',
    'Invitación enviada a ana@m.hn · hace 2 h · sin usar', 'Invitación pendiente', TL.TEAM_QUIET]) assert.ok(t.includes(s), s);
  for (const b of ['Invitar gerente', 'Editar', 'Quitar acceso', 'Reenviar', 'Cancelar invitación']) assert.ok(p.btn(b), b);
  assert.equal(p.host().querySelectorAll('img').length, 0, 'a name is text, never markup');
  assert.equal(p.n('memberList')[0].body.brandId, 'marca_t');
  assert.equal(p.n('memberList')[0].auth, 'Bearer TK-team', 'the bearer in a header');
});

test('vacío / cargando / error: «Solo estás vos»; a skeleton while loading; the offline errbox + Reintentar recovers', async () => {
  const e = await page({ list: LIST({ managers: [], pending: [] }) });
  await e.signIn(); await e.open();
  assert.ok(e.text().includes('Solo estás vos') && e.text().includes(TL.EMPTY[1]) && e.btn('Invitar gerente', e.host().querySelector('.empty')));
  let release;
  const slow = await page({ on: { memberList: () => new Promise((r) => { release = r; }) } });
  await slow.signIn(); slow.reg().nav.click(); await settle();
  assert.ok(slow.host().querySelector('.skel'), 'loading → skeleton');
  release(okJson(LIST())); await settle();
  assert.ok(!slow.host().querySelector('.skel') && slow.text().includes('Jorge Ayala'));
  let fail = true;
  const er = await page({ on: { memberList: (_b, st) => (fail ? errJson(503, { error: 'unavailable' }) : okJson(st.list)) } });
  await er.signIn(); await er.open();
  assert.ok(er.text().includes('Sin conexión con Sherpa') && !er.text().includes('Jorge Ayala'));
  fail = false; er.btn('Reintentar').click(); await settle();
  assert.ok(er.text().includes('Jorge Ayala'), 'Reintentar recovers');
});

// ── invite ───────────────────────────────────────────────────────────────────────────────────────────────────────────
test('invite: memberInvite → the Firebase link to aceptar → «Invitación enviada»; the CTA waits for a name, a valid email and a branch', async () => {
  const p = await page({ list: LIST({ uses_platform_factura: true }), on: { memberInvite: (b) => okJson({ ok: true, inviteId: INV(7), email: b.email, name: b.name, expires_at: 1 }) } });
  await p.signIn(); await p.open();
  p.btn('Invitar gerente').click(); await settle();
  const m = p.modal();
  assert.equal(m.querySelector('.mt').textContent, 'Invitar gerente');
  const cta = p.btn('Enviar invitación', m);
  assert.ok(cta.disabled);
  p.type('in-name', 'Dania Reyes'); p.type('in-mail', 'dania@correo.hn');
  assert.ok(cta.disabled, 'no branch yet');
  p.btn('Col. Trejo', m).click();
  assert.equal(m.querySelector('.left').textContent, '1 sucursal(es)');
  p.type('in-mail', 'dania@correo');
  assert.ok(cta.disabled && !m.querySelector('.ferr').classList.contains('hidden'), 'an invalid email: refused locally, «Escribí un correo válido.»');
  p.type('in-mail', 'dania@correo.hn');
  m.querySelector('.togrow .tog').click();
  assert.ok(m.textContent.includes(TL.CAN_EDIT_NOTE), 'G7a A1 (owner 12-13): the one permiso note, whatever the server factura flag');
  assert.ok(!cta.disabled);
  cta.click(); await settle();
  assert.deepEqual(p.n('memberInvite').map((c) => c.body), [{ brandId: 'marca_t', name: 'Dania Reyes', email: 'dania@correo.hn', rids: ['r_tre'], can_edit_menu: true }]);
  assert.deepEqual(globalThis.__mail.calls, [['dania@correo.hn', INV(7)]], 'the link is sent for THAT invite');
  const sent = p.modal();
  assert.equal(sent.querySelector('.mt').textContent, 'Invitación enviada');
  assert.ok(sent.textContent.includes('Le enviamos un correo a dania@correo.hn') && sent.textContent.includes('entra con Col. Trejo y permiso para editar el menú'));
  assert.ok(p.n('memberList').length >= 2, 'the list re-fetches after the write (no optimistic row)');
  p.btn('Listo', sent).click();
  assert.equal(p.modal(), null);
});

test('invite: the mail send fails → the invite stays pending, the prototype errbox («No pudimos enviar la invitación») + «Entendido»', async () => {
  const p = await page({ on: { memberInvite: (b) => okJson({ ok: true, inviteId: INV(8), email: b.email, name: b.name }) } });
  await p.signIn(); await p.open();
  globalThis.__mail.fail = true;
  p.btn('Invitar gerente').click(); await settle();
  p.type('in-name', 'Luis'); p.type('in-mail', 'luis@m.hn'); p.btn('Centro', p.modal()).click();
  p.btn('Enviar invitación', p.modal()).click(); await settle();
  assert.equal(p.modal(), null, 'the modal closes');
  assert.ok(p.text().includes(TL.INVITE_ERROR[0]) && p.text().includes(TL.INVITE_ERROR[1]));
  p.btn('Entendido').click(); await settle();
  assert.ok(!p.text().includes(TL.INVITE_ERROR[0]));
});

test('invite: a server failure keeps the modal and the draft (the offline panel inside it), never a toast', async () => {
  const p = await page({ on: { memberInvite: () => errJson(503, { error: 'unavailable' }) } });
  await p.signIn(); await p.open();
  p.btn('Invitar gerente').click(); await settle();
  p.type('in-name', 'Luis'); p.type('in-mail', 'luis@m.hn'); p.btn('Centro', p.modal()).click();
  p.btn('Enviar invitación', p.modal()).click(); await settle();
  assert.ok(p.modal() && p.modal().textContent.includes('Sin conexión con Sherpa'));
  assert.equal(p.d.getElementById('in-name').value, 'Luis');
  assert.equal(globalThis.__mail.calls.length, 0, 'no invite → no mail');
});

// ── row actions ──────────────────────────────────────────────────────────────────────────────────────────────────────
test('Reenviar: memberReissueInvite → a NEW id is mailed → «Nuevo enlace enviado a … · el anterior ya no sirve»', async () => {
  const p = await page({ on: { memberReissueInvite: () => okJson({ ok: true, inviteId: INV(9), email: 'ana@m.hn', name: 'Ana Reyes' }) } });
  await p.signIn(); await p.open();
  p.btn('Reenviar').click(); await settle();
  assert.deepEqual(p.n('memberReissueInvite').map((c) => c.body), [{ inviteId: INV(1) }]);
  assert.deepEqual(globalThis.__mail.calls, [['ana@m.hn', INV(9)]], 'the NEW id, never the superseded one');
  assert.equal(p.d.getElementById('opstoast').textContent, 'Nuevo enlace enviado a ana@m.hn · el anterior ya no sirve');
});

test('Editar: ONE memberUpdate call (branches + permiso) → «Cambios guardados»; never a revoke / set-permission pair', async () => {
  const p = await page({ on: { memberUpdate: () => okJson({ ok: true }) } });
  await p.signIn(); await p.open();
  p.btn('Editar').click(); await settle();
  const m = p.modal();
  assert.equal(m.querySelector('.mt').textContent, 'Editar a Jorge Ayala');
  assert.equal(p.d.getElementById('in-name'), null, 'name / email are not editable');
  p.btn('Col. Trejo', m).click();
  m.querySelector('.togrow .tog').click();
  p.btn('Guardar', m).click(); await settle();
  assert.deepEqual(p.n('memberUpdate').map((c) => c.body), [{ brandId: 'marca_t', uid: 'mgrT0001', rids: ['r_cen', 'r_tre'], can_edit_menu: true }], 'ONE memberUpdate with the full branch set + permiso');
  assert.equal(p.n('memberRevoke').length + p.n('memberSetMenuPermission').length, 0);
  assert.equal(p.d.getElementById('opstoast').textContent, 'Cambios guardados');
  assert.equal(p.modal(), null);
});

test('Quitar acceso → memberRevoke (every branch); Cancelar invitación → memberCancelInvite; a stale target reloads quietly', async () => {
  const p = await page({ on: { memberRevoke: () => okJson({ ok: true }), memberCancelInvite: () => okJson({ ok: true }) } });
  await p.signIn(); await p.open();
  p.btn('Quitar acceso').click(); await settle();
  assert.equal(p.modal().querySelector('.mt').textContent, '¿Quitar el acceso a Jorge Ayala?');
  p.btn('Quitar acceso', p.modal()).click(); await settle();
  assert.deepEqual(p.n('memberRevoke').map((c) => c.body), [{ brandId: 'marca_t', uid: 'mgrT0001' }]);
  assert.equal(p.d.getElementById('opstoast').textContent, 'Acceso quitado');
  p.btn('Cancelar invitación').click(); await settle();
  p.btn('Cancelar invitación', p.modal()).click(); await settle();
  assert.deepEqual(p.n('memberCancelInvite').map((c) => c.body), [{ inviteId: INV(1) }]);
  assert.equal(p.d.getElementById('opstoast').textContent, 'Invitación cancelada');
  const s = await page({ on: { memberRevoke: () => errJson(409, { error: 'not_a_manager' }) } });
  await s.signIn(); await s.open();
  const before = s.n('memberList').length;
  s.btn('Quitar acceso').click(); await settle();
  s.btn('Quitar acceso', s.modal()).click(); await settle();
  assert.equal(s.modal(), null, 'stale → the modal closes');
  assert.ok(s.n('memberList').length > before && !s.text().includes('Sin conexión'), 'the list reloads; no error panel');
});

// ── draft retention ──────────────────────────────────────────────────────────────────────────────────────────────────
test('draft retention: type in the invite form → Ventas → back to Equipo → the draft (name, email, branches, permiso) is restored', async () => {
  const p = await page();
  await p.signIn(); await p.open();
  p.btn('Invitar gerente').click(); await settle();
  p.type('in-name', 'Dania Reyes'); p.type('in-mail', 'dania@correo.hn'); p.btn('Col. Trejo', p.modal()).click();
  p.modal().querySelector('.togrow .tog').click();
  p.d.getElementById('navventas').click(); await settle();
  assert.equal(p.modal(), null, 'left: the modal is gone from the DOM');
  p.reg().nav.click(); await settle();
  const m = p.modal();
  assert.ok(m, 'back: the modal is open again');
  assert.deepEqual([p.d.getElementById('in-name').value, p.d.getElementById('in-mail').value], ['Dania Reyes', 'dania@correo.hn']);
  assert.ok(p.btn('Col. Trejo', m).classList.contains('sel') && m.querySelector('.togrow .tog').getAttribute('aria-pressed') === 'true');
  // a remove confirmation is never retained
  p.btn('Cancelar', m).click();
  p.btn('Quitar acceso').click(); await settle();
  p.d.getElementById('navventas').click(); await settle(); p.reg().nav.click(); await settle();
  assert.equal(p.modal(), null);
});

test('draft retention ends at a sign-out / account change, and a submit in flight at unmount drops the draft', async () => {
  const p = await page();
  await p.signIn(); await p.open();
  p.btn('Invitar gerente').click(); await settle();
  p.type('in-name', 'Dania Reyes');
  p.d.getElementById('navventas').click(); await settle();
  p.d.dispatchEvent(new p.w.CustomEvent('portal:auth', { detail: { uid: 'uOtherT02' } })); await settle();
  assert.equal(p.mods.team._teamState.kept, null, 'an account change clears the retained draft');
  let release;
  const q = await page({ on: { memberInvite: () => new Promise((r) => { release = r; }) } });
  await q.signIn(); await q.open();
  q.btn('Invitar gerente').click(); await settle();
  q.type('in-name', 'Luis'); q.type('in-mail', 'luis@m.hn'); q.btn('Centro', q.modal()).click();
  q.btn('Enviar invitación', q.modal()).click(); await settle();
  q.d.getElementById('navventas').click(); await settle();
  release(okJson({ ok: true, inviteId: INV(5), email: 'luis@m.hn', name: 'Luis' })); await settle();
  assert.equal(globalThis.__mail.calls.length, 0, '🔴 the invite answered after the view was left: never mailed from a dead generation');
  q.reg().nav.click(); await settle();
  assert.equal(q.modal(), null, 'its draft was not retained (the write may have landed — the list shows it)');
});

// ── privacy / lifecycle (Codex P1-5) ─────────────────────────────────────────────────────────────────────────────────
test('privacy: a delayed memberList after a sign-out renders nothing; a sign-out removes names / emails at once; a stale invite never mails', async () => {
  let release;
  const p = await page({ on: { memberList: () => new Promise((r) => { release = r; }) } });
  await p.signIn(); p.reg().nav.click(); await settle();
  p.d.dispatchEvent(new p.w.CustomEvent('portal:auth', { detail: { uid: null } })); await settle();
  release(okJson(LIST())); await settle();
  assert.ok(!p.text().includes('Jorge Ayala') && !p.text().includes('jorge@m.hn'), 'the late list is dropped');
  assert.equal(p.mods.team._teamState.list, null, 'the late list is dropped from memory too (no names held for a later mount)');
  const q = await page();
  await q.signIn(); await q.open();
  assert.ok(q.text().includes('jorge@m.hn'));
  // an ACCOUNT CHANGE (another uid, before the shell's reload): the shell keeps the view mounted, so team.js's own wipe is what clears it
  q.d.dispatchEvent(new q.w.CustomEvent('portal:auth', { detail: { uid: 'uOtherT05' } }));
  assert.ok(!q.reg().main.classList.contains('hidden'), 'non-vacuity: the view is still mounted');
  assert.ok(!q.text().includes('jorge@m.hn') && !q.text().includes('Marcela Pineda'), 'removed immediately on the generation bump');
  let rel2;
  const r = await page({ on: { memberInvite: () => new Promise((res) => { rel2 = res; }) } });
  await r.signIn(); await r.open();
  r.btn('Invitar gerente').click(); await settle();
  r.type('in-name', 'Luis'); r.type('in-mail', 'luis@m.hn'); r.btn('Centro', r.modal()).click();
  r.btn('Enviar invitación', r.modal()).click(); await settle();
  r.d.dispatchEvent(new r.w.CustomEvent('portal:auth', { detail: { uid: 'uOtherT03' } }));
  rel2(okJson({ ok: true, inviteId: INV(6), email: 'luis@m.hn', name: 'Luis' })); await settle();
  assert.equal(globalThis.__mail.calls.length, 0, '🔴 an invite that answers after the account changed is never mailed');
  assert.equal(r.modal(), null);
  let rel3;
  const re = await page({ on: { memberReissueInvite: () => new Promise((res) => { rel3 = res; }) } });
  await re.signIn(); await re.open();
  re.btn('Reenviar').click(); await settle();
  re.d.dispatchEvent(new re.w.CustomEvent('portal:auth', { detail: { uid: 'uOtherT04' } }));
  rel3(okJson({ ok: true, inviteId: INV(4), email: 'ana@m.hn', name: 'Ana Reyes' })); await settle();
  assert.equal(globalThis.__mail.calls.length, 0, '🔴 a reissue that answers after the account changed is never mailed');
});

// ── Codex build r1 ───────────────────────────────────────────────────────────────────────────────────────────────────────
test('P1: a team toast naming an email leaves the shared toast — text AND DOM — on an account change, and on leaving the view', async () => {
  const p = await page({ on: { memberReissueInvite: () => okJson({ ok: true, inviteId: INV(9), email: 'ana@m.hn', name: 'Ana Reyes' }) } });
  await p.signIn(); await p.open();
  p.btn('Reenviar').click(); await settle();
  const t = p.d.getElementById('opstoast');
  assert.ok(t.textContent.includes('ana@m.hn'), 'premise: the reissue toast names the email');
  p.d.dispatchEvent(new p.w.CustomEvent('portal:auth', { detail: { uid: 'uOtherT06' } }));
  assert.ok(!t.textContent.includes('ana@m.hn'), 'gone from the visible toast');
  assert.ok(!p.d.documentElement.outerHTML.includes('ana@m.hn'), '🔴 and from the DOM');
  const q = await page({ on: { memberReissueInvite: () => okJson({ ok: true, inviteId: INV(9), email: 'ana@m.hn', name: 'Ana Reyes' }) } });
  await q.signIn(); await q.open();
  q.btn('Reenviar').click(); await settle();
  assert.ok(q.d.getElementById('opstoast').textContent.includes('ana@m.hn'), 'premise');
  q.d.getElementById('navventas').click(); await settle();
  assert.ok(!q.d.documentElement.outerHTML.includes('ana@m.hn'), 'unmount clears it too');
});

test('P2: «Invitar gerente» stays disabled until the team data is here; after load the modal has the branches and the factura copy', async () => {
  let release;
  const p = await page({ on: { memberList: () => new Promise((r) => { release = r; }) } });
  await p.signIn(); p.reg().nav.click(); await settle();
  const b = p.btn('Invitar gerente');
  assert.ok(b, 'premise: the action is drawn while loading');
  b.click(); await settle();
  assert.equal(p.modal(), null, 'a click while loading opens nothing');
  assert.ok(b.disabled, 'disabled while loading');
  release(okJson(LIST({ uses_platform_factura: true }))); await settle();
  assert.ok(!p.btn('Invitar gerente').disabled, 'enabled once loaded');
  p.btn('Invitar gerente').click(); await settle();
  const m = p.modal();
  assert.ok(p.btn('Centro', m) && p.btn('Col. Trejo', m), 'the member branches are offered');
  assert.ok(m.textContent.includes('Edita productos y precios de toda la marca y te los envía para que los publiques. Apagado: solo marca agotados.'), 'G7a A1: the one permiso note, whatever the loaded factura flag');
});

test('P2: submit → Cancelar → open + fill a new invite → the first response arrives → the new draft is unchanged; the lock frees only then', async () => {
  let release;
  const p = await page({ on: { memberInvite: () => new Promise((r) => { release = r; }) } });
  await p.signIn(); await p.open();
  p.btn('Invitar gerente').click(); await settle();
  p.type('in-name', 'Luis'); p.type('in-mail', 'luis@m.hn'); p.btn('Centro', p.modal()).click();
  p.btn('Enviar invitación', p.modal()).click(); await settle();
  p.btn('Cancelar', p.modal()).click();
  assert.equal(p.modal(), null);
  p.btn('Invitar gerente').click(); await settle();
  p.type('in-name', 'Dania Reyes'); p.type('in-mail', 'dania@correo.hn'); p.btn('Col. Trejo', p.modal()).click();
  assert.ok(p.btn('Enviar invitación', p.modal()).disabled, '🔴 the first write still holds the lock after its modal closed');
  release(okJson({ ok: true, inviteId: INV(5), email: 'luis@m.hn', name: 'Luis' })); await settle();
  assert.deepEqual(globalThis.__mail.calls, [['luis@m.hn', INV(5)]], 'the first invite exists, so its link is still mailed');
  const m = p.modal();
  assert.ok(m && m.querySelector('.mt').textContent === 'Invitar gerente', '🔴 the new draft is still the open form, never replaced by «Invitación enviada»');
  assert.deepEqual([p.d.getElementById('in-name').value, p.d.getElementById('in-mail').value], ['Dania Reyes', 'dania@correo.hn']);
  assert.ok(p.btn('Col. Trejo', m).classList.contains('sel'));
  assert.ok(!p.btn('Enviar invitación', m).disabled, 'the lock freed when the first write settled');
});

test('P2: Editar shows an EXISTING retired-branch assignment as a removable chip; moving Centro (retired) → Trejo sends only Trejo', async () => {
  const p = await page({ e1: E1({ branches: [branch('r_cen', 'Centro', OWNER_CAPS, 'retired'), branch('r_tre', 'Col. Trejo')] }), on: { memberUpdate: () => okJson({ ok: true }) } });
  await p.signIn(); await p.open();
  p.btn('Editar').click(); await settle();
  const m = p.modal();
  const chip = [...m.querySelectorAll('button')].find((x) => x.textContent.startsWith('Centro'));
  assert.ok(chip && chip.textContent.includes(TL.RETIRED_SUB) && chip.classList.contains('sel'), 'the retired assignment is shown, selected');
  p.btn('Col. Trejo', m).click();
  chip.click();
  assert.ok(![...m.querySelectorAll('button')].some((x) => x.textContent.startsWith('Centro')), 'removed — and never offered back as a new grant');
  p.btn('Guardar', m).click(); await settle();
  assert.deepEqual(p.n('memberUpdate').map((c) => c.body.rids), [['r_tre']], '🔴 only Trejo');
  const q = await page({ e1: E1({ branches: [branch('r_cen', 'Centro', OWNER_CAPS, 'retired'), branch('r_tre', 'Col. Trejo')] }) });
  await q.signIn(); await q.open();
  q.btn('Invitar gerente').click(); await settle();
  assert.ok(!q.btn('Centro', q.modal()) && q.btn('Col. Trejo', q.modal()), 'a new invite offers member branches only');
});

// ── D1 (owner-approved 11-14, MOCKUP-portal-equipo-phone): below 920 px one row per person + the person sheet ──────────────
test('D1 logic: the phone row line and the person sheet view — shipped copy only, plus the two new strings', () => {
  const now = Date.UTC(2026, 10, 14, 12);
  const brs = [{ rid: 'r_cen', name: 'Centro' }, { rid: 'r_tre', name: 'Col. Trejo' }];
  const list = LIST({ managers: [{ uid: 'mgrT0001', name: 'Jorge Ayala', email: 'jorge@m.hn', rids: ['r_cen'], can_edit_menu: false },
    { uid: 'mgrT0002', name: 'María Fernanda Villanueva Castellanos', email: 'mf@m.hn', rids: ['r_cen', 'r_tre'], can_edit_menu: true }] }, now);
  const rows = TL.rowsFrom(list, brs, now);
  assert.deepEqual(rows.map((r) => TL.phoneRow(r)), [
    { initial: 'M', name: 'Marcela Pineda', line: 'Dueño · Sos vos', pending: false },
    { initial: 'J', name: 'Jorge Ayala', line: 'Gerente de sucursal', pending: false },
    { initial: 'M', name: 'María Fernanda Villanueva Castellanos', line: 'Gerente de sucursal', pending: false },
    { initial: 'A', name: 'Ana Reyes', line: 'Invitación pendiente · hace 2 h', pending: true }], 'one line per row: «Activo» is the default, never printed');
  const [own, jorge, maria, ana] = rows.map((r) => TL.personView(r, brs));
  assert.deepEqual(own, { initial: 'M', name: 'Marcela Pineda', sub: ['duena@m.hn'], status: { text: 'Activo', tone: 'mint' }, role: 'Dueño',
    roleNote: 'Hay un solo dueño por marca: sos vos.', branches: ['Todas'], edit: 'Edita y publica', editNote: '' }, 'the owner: read-only facts');
  assert.deepEqual([jorge.sub, jorge.roleNote, jorge.branches, jorge.edit, jorge.editNote], [['jorge@m.hn'], TL.ROLE_SUB, ['Centro'], 'Solo agotados',
    'Edita productos y precios de toda la marca y te los envía para que los publiques. Apagado: solo marca agotados.']);   // G7a A1 (owner 12-13)
  assert.deepEqual(maria.branches, ['Centro', 'Col. Trejo'], 'one branch per line');
  assert.deepEqual([ana.sub, ana.status], [['Invitación enviada a ana@m.hn', 'hace 2 h', 'sin usar'], { text: 'Invitación pendiente', tone: 'sand' }],
    'the pending sub split at its separators; a sand dot');
  assert.equal(TL.personView(rows[1], brs).editNote, TL.inviteView(TL.newDraft(), brs).canEditNote, 'the person view and the modal share the one note');
  assert.deepEqual([TL.QUIET_HEAD, TL.CLOSE], ['Qué puede hacer un gerente', 'Cerrar'], 'the two new strings, verbatim');
});

const tphone = (p) => p.host().querySelector('.tp-phone');
const prow = (p, name) => [...tphone(p).querySelectorAll('button.tp-row')].find((b) => b.querySelector('.tp-n').textContent === name);
const sheet = (p) => p.host().querySelector('.tp-sheet');
const dlg = (p) => p.host().querySelector('dialog[open] .modal');   // the shipped modal (its own native <dialog>), above the sheet
test('D1 phone list: one row per person (name + one line), the pending sand dot, the disclosure; the desktop table unchanged beside it', async () => {
  const p = await page();
  await p.signIn(); await p.open();
  const ph = tphone(p);
  assert.ok(ph, 'the phone list is rendered (shown below 920 px by CSS)');
  assert.deepEqual([...ph.querySelectorAll('button.tp-row')].map((b) => [b.querySelector('.tp-n').textContent, b.querySelector('.tp-r').textContent]),
    [['Marcela Pineda', 'Dueño · Sos vos'], ['Jorge Ayala', 'Gerente de sucursal'], ['Ana Reyes', 'Invitación pendiente · hace 2 h']]);
  assert.deepEqual([...ph.querySelectorAll('.tp-dot')].map((d) => d.closest('button.tp-row').querySelector('.tp-n').textContent), ['Ana Reyes'], 'the sand dot only on the pending row');
  assert.equal(ph.querySelectorAll('button:not(.tp-row), table, .pill').length, 0, 'no inline buttons, no table, no pills on the phone list');
  assert.deepEqual([ph.querySelector('.tp-sect h2').textContent, ph.querySelector('.tp-cnt').textContent], ['Personas', '3 personas']);
  const q = ph.querySelector('details.tp-quiet');
  assert.deepEqual([q.querySelector('summary').textContent, q.querySelector('p').textContent, q.open], [TL.QUIET_HEAD, TL.TEAM_QUIET, false], 'the shipped note behind the disclosure, closed');
  const desk = p.host().querySelector('.tp-desk');
  assert.ok(desk.querySelector('table') && desk.querySelector('.quiet'), 'the desktop table + quiet note, as shipped');
});

test('D1 person sheet: a manager — facts, Editar / Quitar acceso (the shipped modals), × «Cerrar» and Escape close it, focus returns to the row', async () => {
  const p = await page({ on: { memberRevoke: () => okJson({ ok: true }) } });
  await p.signIn(); await p.open();
  const row = prow(p, 'Jorge Ayala');
  row.click(); await settle();
  const s = sheet(p);
  const D = s && s.closest('dialog');
  assert.ok(D && D.open && p.topLayer().includes(D), '🔴 a MODAL dialog: the native <dialog>, opened with showModal (in the top layer)');
  assert.equal(p.d.getElementById(D.getAttribute('aria-labelledby')).textContent, 'Jorge Ayala', 'labelled by the person\'s name');
  assert.deepEqual([...s.querySelectorAll('.tp-sub > span')].map((x) => [x.textContent, x.className]), [['jorge@m.hn', ''], ['Activo', 'tp-st']]);
  assert.equal(s.querySelector('.tp-st .tp-sdot').className, 'tp-sdot tp-mint', 'the mint status dot');
  assert.deepEqual([...s.querySelectorAll('.tp-sec .tp-dl')].map((x) => x.textContent), ['Rol', 'Sucursales', 'Menú y precios']);
  assert.deepEqual([...s.querySelectorAll('.tp-brl li')].map((x) => x.textContent), ['Centro']);
  assert.ok(s.textContent.includes(TL.ROLE_SUB) && s.textContent.includes('Solo agotados'));
  assert.deepEqual([...s.querySelectorAll('.tp-acts button')].map((b) => [b.textContent, b.className]), [['Editar', 'btn'], ['Quitar acceso', 'btn danger']]);
  assert.equal(p.d.activeElement, s.querySelector('.tp-x'), 'focus moves into the sheet');
  assert.equal(s.querySelector('.tp-x').getAttribute('aria-label'), 'Cerrar');
  p.btn('Editar', s).click(); await settle();
  assert.equal(dlg(p).querySelector('.mt').textContent, 'Editar a Jorge Ayala', 'Editar opens the shipped edit modal');
  p.btn('Cancelar', dlg(p)).click(); await settle();
  assert.ok(sheet(p), 'closing the modal keeps the sheet');
  s.querySelector('.tp-x').click(); await settle();
  assert.equal(sheet(p), null, '× closes it');
  assert.equal(p.d.activeElement, prow(p, 'Jorge Ayala'), 'focus returns to the row');
  prow(p, 'Jorge Ayala').click(); await settle();
  p.escape(); await settle();
  assert.equal(sheet(p), null, 'Escape (the dialog\'s cancel) closes it — through OUR close');
  assert.equal(p.d.activeElement, prow(p, 'Jorge Ayala'), 'focus back on the row');
  prow(p, 'Jorge Ayala').click(); await settle();
  p.w.dispatchEvent(new p.w.PopStateEvent('popstate', { state: null })); await settle();
  assert.equal(sheet(p), null, 'the Android back (popstate) closes it');
  prow(p, 'Jorge Ayala').click(); await settle();
  p.btn('Quitar acceso', sheet(p)).click(); await settle();
  const m = dlg(p);
  assert.equal(m.querySelector('.mt').textContent, '¿Quitar el acceso a Jorge Ayala?', 'the shipped confirmation');
  assert.ok(m.classList.contains('tp-cf') && m.closest('.scrim').classList.contains('tp-cfscrim'), 'tagged for the phone bottom sheet');
  p.btn('Quitar acceso', m).click(); await settle(60);
  assert.deepEqual(p.n('memberRevoke').map((c) => c.body), [{ brandId: 'marca_t', uid: 'mgrT0001' }], 'the write happens only on the red button');
  assert.equal(p.d.getElementById('opstoast').textContent, 'Acceso quitado');
});

test('D1 person sheet: the owner is read-only («Sos vos»); a pending invite splits its sub, Reenviar / Cancelar invitación; a gone person closes the sheet', async () => {
  let gone = false;
  const p = await page({ on: { memberCancelInvite: (b, st) => { gone = true; st.list = { ...st.list, pending: [] }; return okJson({ ok: true }); } } });
  await p.signIn(); await p.open();
  prow(p, 'Marcela Pineda').click(); await settle();
  let s = sheet(p);
  assert.deepEqual([[...s.querySelectorAll('.tp-acts button')].length, s.querySelector('.tp-acts').textContent], [0, 'Sos vos'], 'no actions on the owner');
  assert.ok(s.textContent.includes('Hay un solo dueño por marca: sos vos.') && s.querySelector('.tp-brl li').textContent === 'Todas');
  s.querySelector('.tp-x').click(); await settle();
  prow(p, 'Ana Reyes').click(); await settle();
  s = sheet(p);
  assert.deepEqual([...s.querySelectorAll('.tp-sub > span')].map((x) => x.textContent), ['Invitación enviada a ana@m.hn', 'hace 2 h', 'sin usar', 'Invitación pendiente']);
  assert.equal(s.querySelector('.tp-st .tp-sdot').className, 'tp-sdot tp-sand', 'the sand status dot');
  assert.deepEqual([...s.querySelectorAll('.tp-acts button')].map((b) => [b.textContent, b.className]), [['Reenviar', 'btn'], ['Cancelar invitación', 'btn danger']]);
  p.btn('Cancelar invitación', s).click(); await settle();
  const m = dlg(p);
  assert.equal(m.querySelector('.mt').textContent, '¿Cancelar la invitación de Ana Reyes?');
  p.btn('Cancelar invitación', m).click(); await settle(60);
  assert.ok(gone, 'memberCancelInvite sent');
  assert.equal(sheet(p), null, 'the invite is gone after the reload: the sheet closes');
});

test('D1 capabilities gate the sheet\'s buttons exactly as the table\'s; a sign-out removes the sheet at once', async () => {
  const caps = OWNER_CAPS.filter((c) => c !== 'team.invite');
  const p = await page({ e1: E1({ branches: [branch('r_cen', 'Centro', caps), branch('r_tre', 'Col. Trejo', caps)] }) });
  await p.signIn(); await p.open();
  prow(p, 'Jorge Ayala').click(); await settle();
  assert.deepEqual([...sheet(p).querySelectorAll('.tp-acts button')].map((b) => b.textContent), ['Quitar acceso'], 'no team.invite: no Editar');
  sheet(p).querySelector('.tp-x').click(); await settle();
  prow(p, 'Ana Reyes').click(); await settle();
  assert.deepEqual([...sheet(p).querySelectorAll('.tp-acts button')].map((b) => b.textContent), ['Cancelar invitación'], 'no team.invite: no Reenviar');
  p.d.dispatchEvent(new p.w.CustomEvent('portal:auth', { detail: { uid: 'someoneElse' } })); await settle();
  assert.equal(sheet(p), null, 'a sign-out / account change removes the sheet and its name / email');
});

test('D1 styles: below 920 px the phone list replaces the table; one-line rows, the long name balanced; the confirmation docks as a bottom sheet', () => {
  const css = readFileSync(join(DIR, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (src, sel) => { const m = src.match(new RegExp(`(?:^|[}\\s])${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`)); return m ? m[1] : null; };
  const media = (css.match(/@media\(max-width:920px\)\{\s*\/?\*?[^@]*?\.teamv \.tp-desk\{display:none\}[\s\S]*?\n  \}/) || [''])[0];
  assert.match(rule(css, '.teamv .tp-phone') || '', /display:none/, 'desktop: no phone list');
  assert.match(rule(media, '.teamv .tp-phone') || '', /display:block/, '≤ 920 px: the phone list');
  assert.match(rule(media, '.teamv .tp-desk') || '', /display:none/, '≤ 920 px: no table');
  assert.match(rule(css, '.teamv .tp-row .tp-n') || '', /text-wrap:balance/, 'a long name wraps balanced, never clipped');
  assert.match(rule(css, '.teamv .tp-row .tp-r') || '', /white-space:nowrap/, 'the role line stays one line');
  assert.match(rule(media, '.teamv .scrim.tp-cfscrim') || '', /align-items:flex-end/, 'the confirmation docks at the bottom on the phone');
  assert.match(rule(media, '.teamv .modal.tp-cf .mf .btn') || '', /flex:1/, 'its two buttons side by side');
});

// ── Codex #281 → OWNER 11-23 (the simpler option): the sheet and its stacked modals are NATIVE modal <dialog>s — the browser traps focus,
// makes the background inert and stacks them (proven in Chrome by the slot's keyboard check); these cells pin what the VIEW must do ──
test('#281 native dialogs: the sheet opens with showModal (top layer); a stacked edit modal is its own modal dialog ABOVE it; Escape closes only the top one, through our close', async () => {
  const p = await page();
  await p.signIn(); await p.open();
  prow(p, 'Jorge Ayala').click(); await settle();
  const S1 = sheet(p).closest('dialog');
  assert.deepEqual(p.topLayer(), [S1], '🔴 the sheet is a modal dialog (showModal, never show)');
  assert.equal(p.d.activeElement, sheet(p).querySelector('.tp-x'), 'focus on × at open');
  assert.deepEqual(p.w.history.state, { sherpaTeamPerson: true }, '🔴 opening the sheet pushed its history entry (the phone back closes it)');
  const ed = p.btn('Editar', sheet(p));
  ed.focus(); ed.click(); await settle();   // a keyboard user: Editar has focus when it opens the modal
  const M1 = dlg(p).closest('dialog');
  assert.deepEqual(p.topLayer(), [S1, M1], '🔴 the edit modal is its own modal dialog, stacked above the sheet');
  p.escape();
  assert.equal(p.d.activeElement, ed, '🔴 right after the FIRST Escape, focus is back on «Editar» in the sheet (never the page)');
  assert.equal(dlg(p), null, 'Escape closed the modal…');
  assert.ok(sheet(p) && S1.open && p.topLayer().length === 1, '…and only the modal: the sheet stays');
  assert.deepEqual(p.w.history.state, { sherpaTeamPerson: true }, 'closing the modal leaves the sheet\'s history entry');
  await settle();
  p.escape(); await settle();
  assert.equal(sheet(p), null, 'a second Escape closes the sheet');
  assert.deepEqual(p.topLayer(), [], '🔴 nothing left in the top layer');
  assert.equal(p.d.activeElement, prow(p, 'Jorge Ayala'), 'focus back on the row that opened it');
  assert.equal(p.w.history.state, null, '🔴 closing the sheet rolled its history entry back');
});
test('#281 P2-2: «Reenviar» — the focus identity is taken BEFORE the button is disabled; after the refresh focus is on «Reenviar», never the page', async () => {
  const p = await page({ on: { memberReissueInvite: () => okJson({ ok: true, inviteId: INV(9), email: 'ana@m.hn', name: 'Ana Reyes' }) } });
  await p.signIn(); await p.open();
  prow(p, 'Ana Reyes').click(); await settle();
  const re = p.btn('Reenviar', sheet(p));
  re.focus();
  // a real browser drops focus off a control once it is disabled (its focus fixup), well before a network refresh answers — modelled
  // at its worst, synchronously at the disable, so the focus identity MUST be taken before the button is disabled
  const own = Object.getOwnPropertyDescriptor(p.w.HTMLButtonElement.prototype, 'disabled');
  Object.defineProperty(re, 'disabled', { configurable: true, get() { return own.get.call(this); },
    set(v) { if (v && p.d.activeElement === this) this.blur(); own.set.call(this, v); } });   // (jsdom's blur() is a no-op once disabled)
  const S1 = sheet(p).closest('dialog');
  assert.deepEqual(p.toggles(S1), [1, 0], 'premise: the sheet\'s dialog opened once');
  const lists = p.n('memberList').length;
  re.click(); await settle(60);
  assert.ok(sheet(p), 'premise: the sheet is still open after the refresh');
  assert.ok(p.n('memberList').length > lists, 'premise: the team list reloaded under the sheet (paintSheet repainted it)');
  assert.deepEqual(p.toggles(S1), [1, 0], '🔴 the repaint swapped the content: zero close / reopen of the dialog (no flash, no focus reset)');
  assert.notEqual(p.d.activeElement, p.d.body, '🔴 focus is not dropped to the body');
  assert.ok(sheet(p).contains(p.d.activeElement) && p.d.activeElement.textContent === 'Reenviar', '🔴 the focused action keeps focus across the repaint');
});

// ── U1 «Puede ver Pagos» (Ruling A 11-28; owner crop Sezq8Zm8 frame 3) — DARK with Pagos (pagos-flag.js) ────────────────────
test('U1 Pagos permission — DARK (the shipped flag): «Editar» shows ONE permission row and the body never carries can_read_payouts', async () => {
  assert.ok(readFileSync(join(DIR, 'pagos-flag.js'), 'utf8').includes('export const PAGOS_LIVE = false;'), 'premise: the shipped flag is dark');
  const p = await page({ list: LIST({ managers: [{ uid: 'mgrT0001', name: 'Jorge Ayala', email: 'jorge@m.hn', rids: ['r_cen'], can_edit_menu: false, can_read_payouts: true }] }), on: { memberUpdate: () => okJson({ ok: true }) } });
  await p.signIn(); await p.open();
  p.btn('Editar').click(); await settle();
  const m = p.modal();
  assert.equal(m.querySelectorAll('.togrow').length, 1, 'only the menu permission while dark');
  assert.ok(!m.textContent.includes('Puede ver Pagos'));
  p.btn('Guardar', m).click(); await settle();
  assert.deepEqual(Object.keys(p.n('memberUpdate')[0].body).sort(), ['brandId', 'can_edit_menu', 'rids', 'uid'], 'dark ⇒ the key never rides (the server keeps it as it is)');
});

test('U1 Pagos permission — LIVE: «Puede ver Pagos» under the menu row, «Permisos» + the plural sub; it starts from the list; Guardar sends can_read_payouts', async () => {
  const p = await page({ live: true, list: LIST({ managers: [{ uid: 'mgrT0001', name: 'Jorge Ayala', email: 'jorge@m.hn', rids: ['r_cen'], can_edit_menu: false, can_read_payouts: true }] }), on: { memberUpdate: () => okJson({ ok: true }) } });
  await p.signIn(); await p.open();
  p.btn('Editar').click(); await settle();
  const m = p.modal();
  const rows = [...m.querySelectorAll('.togrow')];
  assert.deepEqual(rows.map((r) => r.querySelector('b').textContent), ['Puede editar el menú y los precios', 'Puede ver Pagos']);
  assert.equal(rows[1].querySelector('span').textContent, TL.PAYOUTS_COPY.note);
  assert.equal(m.querySelector('.ms').textContent, 'Cambiá sus sucursales o sus permisos.');
  assert.ok([...m.querySelectorAll('.lab')].some((l) => l.textContent === 'Permisos'));
  const t = rows[1].querySelector('.tog');
  assert.equal(t.getAttribute('aria-pressed'), 'true', 'the granted key from teamList starts ON');
  t.click(); assert.equal(t.getAttribute('aria-pressed'), 'false');
  p.btn('Guardar', m).click(); await settle();
  assert.deepEqual(p.n('memberUpdate').map((c) => c.body), [{ brandId: 'marca_t', uid: 'mgrT0001', rids: ['r_cen'], can_edit_menu: false, can_read_payouts: false }]);
});

test('U1 Pagos permission — LIVE: an INVITE never shows the row (only an accepted manager carries the key: roster update_manager)', async () => {
  const p = await page({ live: true });
  await p.signIn(); await p.open();
  p.btn('Invitar gerente').click(); await settle();
  assert.equal(p.modal().querySelectorAll('.togrow').length, 1);
  assert.ok(!p.modal().textContent.includes('Puede ver Pagos'));
});

test('[S10 REAL] U1 Pagos permission: the REAL teamList over a world whose key was written by the REAL roster writer (byte-identical at asm17 and S10 FINAL) ⇒ the row starts ON for that manager only', async () => {
  const { base } = await import('./pagos-s10-world.mjs');
  const w = await base();
  const T = createRequire(join(DIR, '..', 'xpizza-functions', 'package.json'))('./access/team-core.js');
  const r = await T.teamList({ db: w.db, now: () => w.c.t }, { uid: 'ownerX1', token: {} }, { brandId: 'x_pizza' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const rows = TL.rowsFrom(r, []).filter((x) => x.kind === 'manager');
  assert.deepEqual(rows.map((x) => [x.uid, x.canPayouts]).sort(), [['mgrNo01', false], ['mgrPay1', true]]);
  assert.deepEqual(TL.editDraft(rows.find((x) => x.uid === 'mgrPay1')).canPayouts, true);
  assert.deepEqual(TL.updateFields(TL.editDraft(rows.find((x) => x.uid === 'mgrPay1')), false), { rids: ['x_pizza'], canEditMenu: false }, 'dark ⇒ no key');
  assert.deepEqual(TL.updateFields(TL.editDraft(rows.find((x) => x.uid === 'mgrPay1')), true).canReadPayouts, true);
});

// G7a A1 copy (OWNER-APPROVED 2026-12-13, advisor relay): a manager with the menu permission never publishes; the quiet note says so
test('G7a copy — TEAM_QUIET: the menu permission edits AND sends to the owner to publish (exact approved sentence)', () => {
  assert.equal(TL.TEAM_QUIET, 'El gerente puede: aceptar pedidos en el handheld, marcar agotados, poner Ocupado o Pausa, ver ventas de su sucursal, vincular y desvincular equipos. Si le activás «Puede editar el menú y los precios», también edita productos y precios de toda la marca y los envía al dueño para publicar. Nunca puede: invitar gente, editar la marca ni ver otras sucursales.');
});

// G7a A1 copy (OWNER-APPROVED 2026-12-13, advisor relay): a manager never publishes at ANY brand — the uses_platform_factura fork is gone
const NOTE_ALL = 'Edita productos y precios de toda la marca y te los envía para que los publiques. Apagado: solo marca agotados.';
test('G7a copy — one rule at every brand: the manager row «Edita · el dueño publica», the owner row unchanged; the permission note is one line', () => {
  const brs = [{ rid: 'r_cen', name: 'Centro' }, { rid: 'r_tre', name: 'Col. Trejo' }];
  const now = 1_790_000_000_000;
  for (const over of [{}, { uses_platform_factura: true }, { uses_platform_factura: false }]) {
    const rows = TL.rowsFrom(LIST(over, now), brs, now);
    assert.deepEqual(rows.map((r) => r.editLabel), ['Edita y publica', 'Solo agotados', 'Edita · el dueño publica'], JSON.stringify(over));
    assert.equal(TL.personView(rows[1], brs).editNote, NOTE_ALL, `the manager's note ${JSON.stringify(over)}`);
    assert.equal(TL.personView(rows[0], brs).editNote, '', 'the owner: no note');
  }
  const full = { ...TL.newDraft(), name: 'Ana', email: 'ana@m.hn', rids: ['r_cen'], canEdit: true };
  assert.equal(TL.inviteView(full, brs).canEditNote, NOTE_ALL);
  assert.equal(TL.inviteView(full, brs, { payouts: true }).canEditNote, NOTE_ALL, 'the options bag is the third argument');
});
