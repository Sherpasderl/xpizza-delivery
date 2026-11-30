// PORTAL-UI 1b commit (b) (PLAN-portal-ui-slice1b-sucursales r4 §3.2, §3.4, §3.5) + G6-f (owner 11-30: create / open / close are
// Sherpa-admin only) — through the REAL shell.js / branches-view.js / api.js over the ventas harness: the S2 list, s3-legacy, the
// lifecycle-only shell, frame 1's calm line and frame 2's «Para dejarla lista». Capabilities from the REAL capsFor (member
// and STAGED). Synthetic brands only. Run: node --test xpizza-portal/branches-1b-life.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { installDom, installFetch, loadModules, okJson, errJson, settle, textOf, findAll } from './ventas-harness.mjs';

const require = createRequire(import.meta.url);
const { capsFor } = require('../xpizza-functions/access/membership.js');

const WEEK = Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((k) => [k, { open: true, start: '11:00', end: '22:00' }]));
const OWNER = capsFor({ owner: true }, 'member');
const OWNER_STAGED = capsFor({ owner: true }, 'staged');
const MANAGER = capsFor({ manager: true }, 'member');
const CTRL = (state) => ({ state, paused_until: null, pause_reason: null, pause_since: null });
function row(rid, extra = {}) {
  const prof = { location_name: extra.name || rid.toUpperCase(), phone: '+50497952893', hours: WEEK, prep_default_min: 20, ...(extra.profile || {}) };
  const { profile, ...rest } = extra;
  return { rid, brand_id: 'marca_s', role: 'owner', state: 'member', caps: OWNER, name: prof.location_name,
    identity_version: 7, editable: { prep_default_min: prof.prep_default_min }, readonly: { active: true, radius_km: 4, hours: prof.hours, phone: prof.phone },
    control: CTRL('open'), devices: 1, last_order_today: 641, lifecycle: 'active', profile: prof,
    location: { address_line: `Dirección ${rid}`, address_reference: null, hub: { lat: 1, lng: 2 }, zone_radius_km: 4 }, version: 7, ...rest };
}
const staged = (rid, readiness, extra = {}) => row(rid, { state: 'staged', caps: OWNER_STAGED, lifecycle: 'staged', control: CTRL('inactive'), devices: 0, last_order_today: null, readonly: { active: false, radius_km: 4, hours: WEEK, phone: '+50497952893' }, ...(readiness ? { readiness } : {}), ...extra });
const inactive = (rid, readiness, extra = {}) => row(rid, { lifecycle: 'inactive', control: CTRL('inactive'), readonly: { active: false, radius_km: 4, hours: WEEK, phone: '+50497952893' }, ...(readiness ? { readiness } : {}), ...extra });
const draftOf = (rid, name, brand = 'marca_s') => ({ rid, brand_id: brand, lifecycle: 'draft', profile: { location_name: name, phone: '+50433905521', hours: WEEK, prep_default_min: 25 }, location: null, pending_location: true, version: `d.op${rid}.1.1` });
const BRAND = (drafts = [], extra = {}) => ({ brand_id: 'marca_s', name: 'Marca S', caps: ['brand.locations'], activation: 'on', drafts, ...extra });
const E1 = (branches, brands = [BRAND()], w = true) => ({ brands, branches, membership_writes_enabled: w });

function installStorage(seed = {}) {
  const m = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.stringify(v)]));
  globalThis.sessionStorage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k),
    key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
  return m;
}
function page(e1s, extra) {
  const byId = installDom();
  const reloads = { n: 0 };
  globalThis.window.location = { reload: () => { reloads.n += 1; } };
  globalThis.window.scrollTo = () => {};
  if (typeof globalThis.window.addEventListener !== 'function') globalThis.window.addEventListener = () => {};   // team.js (WITH_TEAM) registers a popstate listener at load; no history here
  globalThis.__branchesDirect = true;
  let n = 0;
  const calls = installFetch((fn) => {
    const x = extra && extra(fn, calls);
    if (x) return x;
    if (fn === 'getMyBranches') { const r = e1s[Math.min(n, e1s.length - 1)]; n += 1; return okJson(r); }
    if (fn === 'getEditableCatalog') return okJson({ source: { restaurant_id: 'r_a', schema_version: 1, items: [], extras: [], structure: { schema_version: 2, item_order: [], categories: [] } }, sourceUpdateTime: 'T', activeVersionId: 'v', usesPlatformFactura: false });
    if (fn === 'getBranchAvailability') return okJson({ branches: [] });
    return errJson(404, { error: 'not_found' });
  });
  return { byId, calls, reloads, count: (fn) => calls.filter((c) => c.fn === fn).length, view: () => byId.get('viewsuc'), modal: () => byId.get('sucmodal') };
}
const WITH_TEAM = ['app', 'ventas', 'shell', 'team'];   // as boot.js: «Equipo de trabajo» registers on the shell (G6-f's team link)
// team.js's invite-mail.js imports the Firebase CDN (as team.test.mjs, stubbed); nothing here sends an invite — a call throws
const NO_MAIL = { team: (src) => src.replace(/from '\.\/invite-mail\.js'/g, `from 'data:text/javascript,export const sendInviteLink = async () => { throw new Error("no invite in this test"); };'`) };
async function boot(P, uid = 'uOwnerLife', which) {
  const mods = await loadModules(which, which ? NO_MAIL : {});
  document.dispatchEvent(new CustomEvent('portal:auth', { detail: { uid } }));
  document.dispatchEvent(new CustomEvent('portal:signed-in'));
  await settle(20);
  return mods;
}
async function openSuc(P, rid, uid, which) { const mods = await boot(P, uid, which); mods.shell.goto('suc', rid ? { rid } : {}); await settle(5); return mods; }
const all = (root) => findAll(root, () => true);
const byIdIn = (root, id) => all(root).find((n) => n.id === id);
const byAria = (root, a) => all(root).find((n) => n.attrs && n.attrs['aria-label'] === a);
const NEVER = ['Ocupad', 'Pausada recibe', 'Definir después', 'hace un momento', 'Próximo', 'lo prepara', 'se cruza', '[pendiente]', 'provisional', 'ruta', 'pickup', 'avisa al despacho', 'ahora mismo', 'Teléfono de la sucursal'];
const noNever = (t, where) => { for (const s of NEVER) assert.ok(!t.includes(s), `${where}: never-ship «${s}»`); };

test('S2 (W on, owner): the three states in list order, B1 legend, B2 numbering, B3 sub; the nav count is every card shown (G6-f: no drafts)', async () => {
  installStorage();
  const P = page([E1([staged('r_s', null, { name: 'Andes' }), inactive('r_i', null, { name: 'Bulevar' }), row('r_z', { name: 'Zeta' }), row('r_a', { name: 'Alfa' })], [BRAND([draftOf('r_d', 'Jardines')])])]);
  await openSuc(P);
  const t = textOf(P.view());
  for (const s of ['Abierta', 'Desactivada', 'En preparación', 'Dirección r_i · desactivada', 'Último pedido de hoy', '#641', 'El menú y los precios son los mismos para toda la marca.']) assert.ok(t.includes(s), `missing «${s}»`);
  noNever(t, 'S2');
  const labels = all(P.view()).filter((n) => n.tag === 'button' && n.attrs['aria-label'] && n.attrs['aria-label'].includes(' · ')).map((n) => n.attrs['aria-label'].split(' · ')[0]);
  assert.deepEqual(labels, ['Alfa', 'Zeta', 'Bulevar', 'Andes'], 'live → Desactivada → En preparación; a draft is never a card');
  assert.equal(textOf(P.byId.get('navsuccount')), '4', 'MUT:g6f-count-no-drafts (every card the list shows)');
});

test('W OFF: the list is 1a\'s — no drafts, no «Agregar sucursal», no lifecycle pills', async () => {
  installStorage();
  const P = page([E1([row('r_a'), row('r_b')], [BRAND([draftOf('r_d', 'Jardines')])], false)]);
  await openSuc(P);
  const t = textOf(P.view());
  assert.ok(!t.includes('Agregar sucursal') && !t.includes('Jardines') && !t.includes('Borrador'));
  assert.ok(t.includes('Radio'), 'non-vacuity: 1a\'s card meta');
});

test('G2 s3-legacy: an active legacy row has no Desactivar / Activar, the editors stay; no E8 is ever built', async () => {
  installStorage();
  const P = page([E1([row('r_a', { legacy: true, name: 'Centro' })], [BRAND([], { activation: 'legacy' })])]);
  await openSuc(P, 'r_a');
  const t = textOf(P.view());
  assert.ok(!t.includes('Desactivar sucursal') && !t.includes('Activar sucursal') && !t.includes('Para dejarla lista'));
  assert.ok(byIdIn(P.view(), 'f1b-tel') && byIdIn(P.view(), 'h1b-mon-start'), 'WhatsApp + hours editors stay');
  assert.equal(P.count('setBranchActive'), 0);
});

test('§3.4 lifecycle-only shell: zero branches → nav «Sucursales» only + the s2-empty line + the calm line; a draft is never listed or counted; W off → «no administra»', async () => {
  for (const [drafts, w] of [[[], true], [[draftOf('r_d', 'Jardines')], true], [[draftOf('r_d', 'Jardines')], false]]) {
    installStorage();
    const P = page([E1([], [BRAND(drafts)], w)]);
    await boot(P);
    await settle(5);
    if (!w) { assert.ok(textOf(P.byId.get('detail')).includes('Tu cuenta no administra ningún local todavía')); continue; }
    for (const id of ['navprod', 'mnprod', 'navequipos', 'navventas', 'navopslabel', 'navmenulabel', 'scopewrap'])   // «Pausar pedidos» has no nav entry any more (F5)
      assert.ok(P.byId.get(id).classList.contains('hidden'), `${id} hidden`);
    assert.ok(!P.byId.get('navsuc').classList.contains('hidden') && !P.byId.get('viewsuc').classList.contains('hidden'), 'Sucursales shown');
    assert.equal(P.count('getEditableCatalog'), 0, 'no editor on a lifecycle-only brand');
    const t = textOf(P.view());
    assert.ok(!t.includes('Agregar') && !t.includes('Jardines'), 'no add control; a draft is never listed (G6-f)');
    assert.ok(t.includes('Todavía no hay sucursales en Marca S.') && t.includes('¿Abrís otra sucursal? Escribinos y la dejamos lista.'));
    assert.equal(textOf(P.byId.get('shopsub')), '0 sucursales', 'a draft is never counted');
  }
});

test('§3.4 case 3 mixed: owner of A (operational) + B (draft-only) + manager of C — the switcher lists all three; B is lifecycle-only and its draft is never shown', async () => {
  installStorage({ 'sherpa.portal.sel.uMix3': { brand_id: 'marca_b', scope: null } });
  const P = page([E1([row('r_a', { brand_id: 'marca_a' }), row('r_c', { brand_id: 'marca_c', role: 'manager', caps: MANAGER })],
    [{ brand_id: 'marca_a', name: 'Marca A', caps: ['brand.locations'], drafts: [] }, { brand_id: 'marca_b', name: 'Marca B', caps: ['brand.locations'], drafts: [draftOf('r_d', 'Jardines', 'marca_b')] },
      { brand_id: 'marca_c', name: 'Marca C', caps: [] }])]);
  const mods = await boot(P, 'uMix3');
  assert.equal(mods.shell._shellState.sel.brand_id, 'marca_b');
  assert.equal(mods.shell._shellState.sel.lifecycleOnly, true);
  assert.deepEqual(P.byId.get('switchmenu').children.map((c) => textOf(c)), ['Marca A 1 sucursal', 'Marca B 0 sucursales', 'Marca C 1 sucursal']);
  assert.ok(!textOf(P.view()).includes('Jardines'));
});

test('§3.4 case 6: W turns off while a lifecycle-only brand is selected → the next E1 falls back exactly as 1a («no administra»)', async () => {
  installStorage({ 'sherpa.portal.sel.uOwnerLife': { brand_id: 'marca_s', scope: null } });
  const P = page([E1([], [BRAND([draftOf('r_d', 'Jardines')])], false)]);
  await boot(P);
  assert.ok(textOf(P.byId.get('detail')).includes('Tu cuenta no administra ningún local todavía'));
  assert.ok(P.byId.get('navsuc').classList.contains('hidden'));
});

test('W off: the nav count is 1a\'s (operational rows only; drafts never counted)', async () => {
  installStorage();
  const P = page([E1([row('r_a'), row('r_b')], [BRAND([draftOf('r_d', 'Jardines')])], false)]);
  await boot(P);
  assert.equal(textOf(P.byId.get('navsuccount')), '2');
});

// ══ codex 1b r2 ══════════════════════════════════════════════════════════════════════════════════════════════════════════════
test('r2 #1: the prep capability revoked under an unsaved prep edit (reload deferred) → Guardar off → ZERO E7', async () => {
  installStorage({ 'sherpa.portal.branches.uOwnerLife': E1([row('r_a', { name: 'Centro' })]) });
  let release;
  const fresh = new Promise((r) => { release = r; });
  const P = page([E1([row('r_a', { name: 'Centro' })])], (fn) => (fn === 'getMyBranches' ? fresh : undefined));
  const mods = await boot(P);
  mods.shell.goto('suc', { rid: 'r_a' }); await settle(5);
  byAria(P.view(), 'Más 5 minutos').click();
  release(okJson(E1([row('r_a', { name: 'Centro', caps: OWNER.filter((c) => c !== 'location.prep') })])));
  await settle(20);
  assert.equal(P.reloads.n, 0, 'premise: the reload is deferred by the unsaved edit');
  assert.equal(P.byId.get('sucsave').disabled, true, 'Guardar is off for a revoked group');
  assert.equal(byAria(P.view(), 'Más 5 minutos').disabled, true, 'the prep editor is disabled');
  P.byId.get('sucsave').click();
  await settle(10);
  assert.equal(P.count('updateBranchProfile'), 0);
});

// ══ G6-f (owner 11-30, MOCKUP-g6f v3 3j4UQ8F5): creating, opening and closing a branch are Sherpa-admin only ══════════════
const MANAGER_STAGED = capsFor({ manager: true }, 'staged');
const LIFE_WRITES = ['createBranchDraft', 'setBranchActive', 'deleteBranchDraft'];
const ckRows = (root) => all(root).filter((n) => String(n._class || '').split(' ').includes('ci1b')).map((n) => textOf(n).trim());

test('🔴 G6-f frame 1: no add controls; one calm line with Sherpa\'s WhatsApp as selectable TEXT (never a link); a draft is never listed; staged reads «En preparación»', async () => {
  installStorage();
  const P = page([E1([row('r_a', { name: 'Centro' }), inactive('r_b', null, { name: 'Bulevar' }), staged('r_c', null, { name: 'Andes' })],
    [BRAND([draftOf('r_d', 'Jardines')])])]);   // an E1 that still carries a draft (a platform admin who owns the brand)
  await openSuc(P);
  const t = textOf(P.view());
  assert.ok(!byIdIn(P.view(), 'suc1b-add') && !byIdIn(P.view(), 'suc1b-addcard'), 'MUT:g6f-no-add (no «Agregar sucursal» / «Agregar otra sucursal»)');
  assert.ok(!t.includes('Agregar'), 'no add copy anywhere');
  assert.ok(t.includes('¿Abrís otra sucursal? Escribinos y la dejamos lista.'), 'MUT:g6f-calm-line');
  const wa = all(P.view()).find((n) => textOf(n) === '+504 9795 2893');
  assert.ok(wa, 'the number is its own text node');
  for (let n = wa; n; n = n.parent) assert.notEqual(n.tag, 'a', 'never a link (no new request flow)');
  assert.ok(!t.includes('Jardines') && !t.includes('Borrador'), 'MUT:g6f-no-drafts (a draft is hidden from the restaurant)');
  const card = all(P.view()).find((n) => n.tag === 'button' && n.attrs['aria-label'] === 'Andes · En preparación');
  assert.ok(card, 'MUT:g6f-staged-label (staged = «En preparación», owner 11-30)');
  assert.ok(!t.includes('Por activar') && !t.includes('Lista para activar') && !t.includes('Le falta'), 'no activation wording on the cards');
  assert.ok(t.includes('Estados: Desactivada no recibe pedidos; para activarla, escribinos · En preparación Sherpa la está preparando: dejá listos el horario, la preparación, la tablet y el equipo.'), 'MUT:g6f-legend (advisor-approved copy 11-30)');
  noNever(t, 'G6-f frame 1');
});

test('🔴 G6-f: no branch page offers Activar / Desactivar / Eliminar — active, inactive, legacy — and no lifecycle write is ever built', async () => {
  for (const [r, note] of [[row('r_a', { name: 'Centro' }), null], [inactive('r_a', { unmet: [] }, { name: 'Bulevar' }), 'Para activarla, escribinos.'], [row('r_a', { name: 'Vieja', legacy: true }), null]]) {
    installStorage();
    const P = page([E1([r])]);
    await openSuc(P, 'r_a');
    const t = textOf(P.view());
    for (const s of ['Activar sucursal', 'Desactivar sucursal', 'Eliminar borrador', 'Antes de activar']) assert.ok(!t.includes(s), `MUT:g6f-no-lifecycle «${s}» (${r.lifecycle})`);
    assert.ok(!all(P.view()).some((n) => n.tag === 'button' && /^(Activar|Desactivar) /.test(textOf(n).trim())), `no Activar / Desactivar button (${r.lifecycle})`);
    if (note) assert.ok(t.includes(note), `the inactive note «${note}»`);
    for (const fn of LIFE_WRITES) assert.equal(P.count(fn), 0, fn);
  }
});

test('🔴 G6-f frame 2: a STAGED branch shows its owner AND its manager «Para dejarla lista» — the 4 restaurant rows with their fix links — and «Cuando todo esté listo, Sherpa la abre.», never «Activar»', async () => {
  for (const [role, caps] of [['owner', OWNER_STAGED], ['manager', MANAGER_STAGED]]) {
    installStorage();
    const P = page([E1([staged('r_a', { unmet: ['identity_invalid', 'no_handheld_online', 'no_owner_or_manager'], identity_gaps: ['hours'] }, { name: 'Lomas', role, caps })])]);
    await openSuc(P, 'r_a', undefined, WITH_TEAM);
    const t = textOf(P.view());
    assert.ok(t.includes('Para dejarla lista'), `MUT:g6f-staged-list (${role})`);
    const rows = ckRows(P.view());
    assert.equal(rows.length, 4, `${role}: the 4 restaurant rows`);
    for (const [i, s] of [[0, 'Horario por día'], [0, 'Horario'], [1, 'Tiempo de preparación'], [2, 'Falta una tablet conectada'], [3, 'Falta un dueño o gerente en la sucursal']])
      assert.ok(rows[i].includes(s), `${role}: row ${i} «${s}»`);
    for (const s of ['emparejada', 'Nadie ha aceptado', 'gerente de la sucursal']) assert.ok(!t.includes(s), `MUT:g6f-551-copy ${role}: «${s}» overstates the server fact (codex #551-2)`);
    assert.ok(!rows[1].includes('Preparación'), `${role}: a met row has no fix link`);
    assert.ok(t.includes('Cuando todo esté listo, Sherpa la abre.'), `MUT:g6f-sherpa-opens (${role})`);
    assert.ok(t.includes('En preparación') && t.includes('Dirección r_a · todavía no recibe pedidos'), `${role}: the chip + lede`);
    for (const s of ['Activar', 'Antes de activar', 'Ubicación definida por Sherpa', 'Zona de entrega · pendiente', 'Menú de la marca']) assert.ok(!t.includes(s), `${role}: never «${s}» (Sherpa-only rows are not listed)`);
    const fixes = all(P.view()).filter((n) => n.tag === 'button' && /^(Horario|Preparación|Equipos|Equipo de trabajo)$/.test(textOf(n).trim())).map((n) => textOf(n).trim());
    // the team link goes to «Equipo de trabajo» only where that view is offered (the owner's team.revoke); a manager gets none (codex #551-3)
    assert.deepEqual(fixes, role === 'owner' ? ['Horario', 'Equipos', 'Equipo de trabajo'] : ['Horario', 'Equipos'], `MUT:g6f-551-team-link ${role}: a fix link on every unmet row it can fix`);
    for (const fn of LIFE_WRITES) assert.equal(P.count(fn), 0, fn);
  }
});

test('🔴 G6-f frame 2: «Equipos ›» on the tablet row goes to that branch\'s Equipos; a fully met list shows every row ✓ and still no «Activar»', async () => {
  installStorage();
  const P = page([E1([staged('r_a', { unmet: ['no_handheld_online'] }, { name: 'Lomas' })])]);
  await openSuc(P, 'r_a');
  const fix = all(P.view()).find((n) => n.tag === 'button' && textOf(n).trim() === 'Equipos' && n.parent && textOf(n.parent).includes('tablet'));
  assert.ok(fix, 'the tablet row\'s fix link');
  fix.click(); await settle(5);
  assert.ok(P.byId.get('viewsuc').classList.contains('hidden') && !P.byId.get('viewequipos').classList.contains('hidden'), 'MUT:g6f-fix-equipos (the shell is on Equipos)');
  installStorage();
  const Q = page([E1([staged('r_a', { unmet: [] }, { name: 'Lomas' })])]);
  await openSuc(Q, 'r_a');
  const u = textOf(Q.view());
  assert.ok(u.includes('Para dejarla lista') && u.includes('Cuando todo esté listo, Sherpa la abre.') && !u.includes('Activar'));
});

test('🔴 G6-f frame 2: no readiness never invents a row; Sherpa\'s codes and gaps are never the restaurant\'s rows', async () => {
  for (const readiness of [null, { unmet: 'no_handheld_online' }]) {   // absent / malformed
    installStorage();
    const P = page([E1([staged('r_a', readiness, { name: 'Lomas' })])]);
    await openSuc(P, 'r_a');
    const t = textOf(P.view());
    assert.ok(t.includes('Para dejarla lista') && t.includes('Cuando todo esté listo, Sherpa la abre.'), JSON.stringify(readiness));
    assert.deepEqual(ckRows(P.view()), [], `MUT:g6f-unknown-no-rows ${JSON.stringify(readiness)}`);
    assert.ok(!t.includes('Activar'));
  }
  installStorage();
  const P = page([E1([staged('r_a', { unmet: ['identity_invalid', 'menu_not_published', 'brand_not_on'], identity_gaps: ['location', 'zone'] }, { name: 'Lomas' })])]);
  await openSuc(P, 'r_a');
  const t = textOf(P.view());
  const rows = ckRows(P.view());
  assert.deepEqual(rows, ['Horario por día', 'Tiempo de preparación', 'Tablet conectada', 'Dueño o gerente asignado'], 'MUT:g6f-551-met-copy (Sherpa\'s codes / gaps are not rows; all 4 met → the met wording, no subs, no fix links)');
  assert.ok(!t.includes('Menú de la marca') && !t.includes('Ubicación definida'));
});

// ══ codex #551 (REVISE): the repros, RED-first ═════════════════════════════════════════════════════════════════════════════════
test('🔴 #551-1: a DRAFT rid is never resolved — goto(suc, {rid: draft}) is the same «not found» as any unknown rid (the list), never the draft editor', async () => {
  for (const rid of ['r_d', 'r_nope']) {
    installStorage();
    const P = page([E1([row('r_a', { name: 'Centro' })], [BRAND([draftOf('r_d', 'Jardines')])])]);   // a cached / admin-owner payload that still carries a draft
    await openSuc(P, rid);
    const t = textOf(P.view());
    assert.ok(!t.includes('Jardines') && !t.includes('vas a poder activarla') && !t.includes('Sherpa está configurando la ubicación'), `MUT:g6f-551-draft-rid (${rid})`);
    assert.ok(t.includes('¿Abrís otra sucursal? Escribinos y la dejamos lista.') && t.includes('Centro'), `${rid}: the list`);
    assert.equal(P.count('updateBranchProfile'), 0);
  }
});

test('🔴 #551-3: the team row\'s link opens «Equipo de trabajo» (the team view), never the handheld page', async () => {
  installStorage();
  const P = page([E1([staged('r_a', { unmet: ['no_owner_or_manager'] }, { name: 'Lomas' })])]);
  const mods = await openSuc(P, 'r_a', undefined, WITH_TEAM);
  const fix = all(P.view()).find((n) => n.tag === 'button' && textOf(n).trim() === 'Equipo de trabajo');
  assert.ok(fix, 'the team row\'s fix link');
  fix.click(); await settle(10);
  assert.ok(P.byId.get('viewequipos').classList.contains('hidden'), 'MUT:g6f-551-team-route (never the handheld page)');
  assert.ok(P.byId.get('viewsuc').classList.contains('hidden'), 'left Sucursales');
  assert.equal(mods.shell._shellState.view, 'equipo', 'on «Equipo de trabajo»');
  assert.equal(P.count('getBranchDevices'), 0, 'no device request');
});

test('🔴 #551-4: the tablet link opens the REQUESTED authorized branch even when the global scope is another branch — one device request for it, no stuck skeleton', async () => {
  installStorage({ 'sherpa.portal.sel.uOwnerLife': { brand_id: 'marca_s', scope: 'r_a' } });
  const P = page([E1([row('r_a', { name: 'Centro' }), staged('r_b', { unmet: ['no_handheld_online'] }, { name: 'Lomas' })])],
    (fn) => (fn === 'getBranchDevices' ? okJson({ fetched_at: Date.now(), pairing_enabled: true, branches: [{ rid: 'r_b', prep_ok: true, order_surface: 'handheld', devices: [] }] }) : undefined));
  const mods = await boot(P);
  assert.equal(mods.shell._shellState.sel.scope, 'r_a', 'premise: the global scope is Centro');
  mods.shell.goto('suc', { rid: 'r_b' }); await settle(5);
  const fix = all(P.view()).find((n) => n.tag === 'button' && textOf(n).trim() === 'Equipos' && n.parent && textOf(n.parent).includes('tablet'));
  assert.ok(fix, 'the tablet row\'s fix link');
  fix.click(); await settle(20);
  const reqs = P.calls.filter((c) => c.fn === 'getBranchDevices');
  assert.equal(reqs.length, 1, 'MUT:g6f-551-scope (one device request)');
  assert.equal(reqs[0].query.restaurantId, 'r_b', 'for the requested branch');
  const eq = textOf(P.byId.get('viewequipos'));
  assert.ok(eq.includes('Ningún equipo vinculado en Lomas'), `the requested branch\'s empty state, never a stuck skeleton (${eq.slice(0, 120)})`);
});
