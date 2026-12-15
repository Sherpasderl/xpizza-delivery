// «Tu nivel» v2 — its own Nav B entry through the REAL app.js / ventas.js / shell.js / calificaciones-view.js / merit.js over
// ventas-harness's DOM, EXACT to the OWNER-APPROVED MOCKUP-merit-v2.html (12-07). The REAL cell runs 5f's merit code (seed → nightly →
// getMerchantLevelCore behind the real authorizer) at a pinned ref and the page draws exactly that answer.
// Run: node --test xpizza-portal/merit.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { DIR, installDom, loadModules, okJson, errJson, settle, findAll, hasClass } from './ventas-harness.mjs';
import { s4Snapshot } from './real-backend.mjs';
import * as ML from './merit-logic.js';

const NB = ' ';
const CAPS = ['catalog.read_editor', 'catalog.edit', 'catalog.publish', 'catalog.fiscal_ack', 'stats.read', 'availability.set', 'location.prep', 'location.pause', 'location.hours'];
const branch = (rid, name, caps = CAPS) => ({ rid, brand_id: 'marca_v', role: 'owner', state: 'member', caps, name,
  identity_version: 2, editable: { prep_default_min: 20 }, readonly: { active: true, radius_km: 4, hours: null, phone: '+50400000000' },
  control: { state: 'open', paused_until: null, pause_reason: null, pause_since: null }, devices: 0, last_order_today: null });
const LEVELS = () => ({
  ascenso: { targets: { orders_min: 30, rating_min: 4.2, accept: { p90_s: 600 }, paused_max_s: 14400 },
    benefits: { badge: false, app_section: false, ranking_signal: true, priority_support: false, free_anuncio_week: false } },
  cumbre: { targets: { orders_min: 30, rating_min: 4.5, accept: { p90_s: 300, median_s: 120 }, paused_max_s: 7200 },
    benefits: { badge: true, app_section: true, ranking_signal: true, priority_support: true, free_anuncio_week: true } },
  min_ratings: 10, cumbre_needs_ratings: true });
const F1 = () => ({ month: '2026-12', today: '2026-12-07', days_left: 24, config_version: 3,
  level: { current: 'ascenso', computed_from_month: '2026-11', first_compute_date: null }, next: { level: 'cumbre', met: 3, of: 4 },
  objectives: [{ id: 'orders', value: 41, target: 30, status: 'met' }, { id: 'rating', value: 4.6, secondary: 12, target: 4.5, status: 'met' },
    { id: 'accept', value: 360, secondary: 84, target: { p90_s: 300, median_s: 120 }, status: 'pending' }, { id: 'paused', value: 3600, target: 7200, status: 'met' }],
  levels: LEVELS() });
const F7 = () => ({ month: '2026-12', today: '2026-12-07', days_left: 24, level: { current: 'ascenso', computed_from_month: '2026-11', first_compute_date: null }, progress: null, degraded: ['progress'] });
const MENU = () => okJson({ source: { restaurant_id: 'r_a', schema_version: 1, items: [], extras: [], structure: { schema_version: 2, item_order: [], categories: [] } }, sourceUpdateTime: 'T', activeVersionId: 'v', usesPlatformFactura: false });

function storage() {
  const m = new Map();
  globalThis.sessionStorage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k),
    key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
}
async function page(branches, level = () => okJson(F1()), { live = true } = {}) {
  storage();
  const byId = installDom();
  globalThis.window.location = { reload: () => {} };
  globalThis.window.scrollTo = () => {};
  globalThis.__branchesDirect = true;
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    const u = new URL(String(url));
    const fn = u.pathname.split('/').pop();
    const body = opts && typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
    calls.push({ fn, query: Object.fromEntries(u.searchParams), body, method: opts && opts.method });
    if (fn === 'getMerchantLevel') return level(body);
    if (fn === 'getMyBranches') return okJson({ brands: [{ brand_id: 'marca_v', name: 'Pizzería Del Valle' }], branches });
    if (fn === 'getMyRestaurants') return okJson({ restaurants: branches.map((b) => ({ rid: b.rid, name: b.name })) });
    if (fn === 'getEditableCatalog') return MENU();
    if (fn === 'getBranchAvailability') return okJson({ branches: [] });
    if (fn === 'getSalesStats') return okJson({ kpis: {}, series: [], top_products: [] });
    return errJson(404, { error: 'not_found' });
  };
  // merit-flag.js ships MERIT_LIVE = false (DARK until app go-live): the page's cells load merit.js against a LIVE flag file, the one
  // import swapped; the DARK cell (live: false) loads the shipped files as they are
  const flag = join(DIR, `__merit-flag-live.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.mjs`);
  let mods;
  try {
    if (live) writeFileSync(flag, 'export const MERIT_LIVE = true;\n');
    mods = await loadModules(['app', 'ventas', 'shell', 'calificaciones-view', 'merit'], live ? { merit: (src) => {
      assert.ok(readFileSync(join(DIR, 'merit-flag.js'), 'utf8').includes('export const MERIT_LIVE = false;'), 'premise: the shipped flag is dark');
      assert.equal(src.split("from './merit-flag.js'").length, 2, 'premise: the view reads the one flag, once');
      return src.split("from './merit-flag.js'").join(`from './${flag.split('/').pop()}'`);
    } } : {});
  } finally { if (live) { try { unlinkSync(flag); } catch (_) { /* best effort */ } } }
  document.dispatchEvent(new CustomEvent('portal:auth', { detail: { uid: 'uA' } }));
  document.dispatchEvent(new CustomEvent('portal:signed-in'));
  await settle(30);
  const reg = () => mods.shell._registered.find((r) => r.id === 'nivel');
  const open = async () => { mods.shell.goto('nivel'); await settle(20); };
  return { byId, calls, mods, reg, open, main: () => reg().main, levels: () => calls.filter((c) => c.fn === 'getMerchantLevel') };
}
// the EXACT drawn text (the harness's textOf space-joins and collapses whitespace, NBSP included; the NBSP is part of the approved fit)
const raw = (n) => (!n || typeof n !== 'object' ? '' : n.tag === '#text' ? n.textContent : (n.textContent || '') + (n.children || []).map(raw).join(''));
const cls = (root, c) => findAll(root, (n) => hasClass(n, c));
const one = (root, c) => cls(root, c)[0];
const txt = (root, c) => (one(root, c) ? raw(one(root, c)) : null);
// the mockup's «Reintentar» carries its I.retry icon FIRST (MOCKUP-merit-v2 F7 / F9: '<button class="btn">'+I.retry+'Reintentar')
const RETRY_D = 'M3 12a9 9 0 0 1 15.5-6.3L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.5 6.3L3 16M3 21v-5h5';
const retryIcon = (b) => { const s = b.children[0]; return !!s && s.tag === 'svg' && s.children.length === 1 && s.children[0].getAttribute('d') === RETRY_D; };

test('DARK: the shipped merit.js never offers «Tu nivel» (MERIT_LIVE false) — an owner who reads stats sees no nav entry, a link to it lands on the default view, nothing is read', async () => {
  const p = await page([branch('r_a', 'Centro')], undefined, { live: false });
  assert.equal(p.mods.merit.MERIT_LIVE, false, 'premise: the shipped flag');
  const r = p.reg();
  assert.ok(r, 'premise: the view is still registered (the gate is its visibility, the one place)');
  assert.ok(hasClass(r.nav, 'hidden'), '🔴 the nav entry stays hidden');
  await p.open();
  assert.ok(!r.mounted, '🔴 the route is not offered: goto(\'nivel\') never mounts the page');
  assert.equal(p.levels().length, 0, '🔴 nothing is read while dark');
});

test('Nav B: «Tu nivel» is its own Negocio entry right after «Calificaciones» (boot.js order), for an owner who reads stats', async () => {
  const p = await page([branch('r_a', 'Centro')]);
  const r = p.reg();
  assert.ok(r, '🔴 a registered view');
  assert.deepEqual([r.group, r.label], ['Negocio', 'Tu nivel']);
  const bootSrc = readFileSync(join(DIR, 'boot.js'), 'utf8');
  const at = (m) => bootSrc.indexOf(`import './${m}.js'`);
  assert.ok(at('calificaciones-view') > 0 && at('merit') > at('calificaciones-view'), '🔴 imported right after calificaciones-view.js');
  const neg = p.mods.shell._registered.filter((x) => x.group === 'Negocio').map((x) => x.id);
  assert.equal(neg[neg.indexOf('calificaciones') + 1], 'nivel', '🔴 the entry after «Calificaciones»');
  assert.equal(p.mods.merit.MERIT_LIVE, true, 'premise: this page is loaded LIVE');
  assert.ok(!hasClass(r.nav, 'hidden'), '🔴 LIVE: shown to the owner');
});

test('opening reads getMerchantLevel ONCE (POST, rid in the BODY, never the URL); a second visit is served from the session cache', async () => {
  const p = await page([branch('r_a', 'Centro')]);
  await p.open();
  const r = p.levels();
  assert.equal(r.length, 1, '🔴 one read');
  assert.deepEqual([r[0].body, r[0].query.rid, r[0].query.restaurantId, r[0].method], [{ rid: 'r_a' }, undefined, undefined, 'POST']);
  p.byId.get('navprod').click(); await settle(5);
  await p.open();
  assert.equal(p.levels().length, 1, '🔴 cached-first: no second read in the session');
  assert.equal(txt(p.main(), 'mr-name'), 'Recomendado', 'the cached page draws at once');
});

test('F1 drawn EXACT: title, branch pill + month line, hero, the objectives head and four rows, the step with its bold target, the two links', async () => {
  const p = await page([branch('r_a', 'Centro')]);
  await p.open();
  const v = p.main();
  assert.equal(findAll(v, (n) => n.tag === 'h1')[0].textContent, 'Tu nivel');
  assert.deepEqual([txt(v, 'mr-pill'), txt(v, 'mr-vrl')], ['Centro', 'Diciembre 2026 · hoy es lunes 7']);
  assert.deepEqual([txt(v, 'mr-name'), txt(v, 'mr-sub'), txt(v, 'mr-fl'), txt(v, 'mr-fn'), txt(v, 'mr-fs')],
    ['Recomendado', 'Tu nivel de noviembre', `Para llegar a Favorito Sherpa el 1${NB}de${NB}enero`, '3 de 4', `objetivos cumplidos · hasta el 31 dic, quedan 24${NB}días`]);
  assert.equal(raw(one(v, 'mr-sect')), 'Objetivos de diciembreMeta: Favorito Sherpa · hasta el 31 dic');
  assert.equal(raw(one(v, 'mr-objh')), 'ObjetivoEste mesMeta Favorito SherpaEstado');
  const rows = cls(v, 'mr-obj');
  assert.deepEqual(rows.map((r) => raw(one(r, 'mr-ol'))), ['Pedidos en el mesPedidos completados por Sherpa', 'CalificaciónCuenta desde 10 calificaciones',
    'Aceptación de pedidosDesde que entra hasta que lo aceptás', 'Horas en pausaCon la sucursal en horario de apertura']);
  assert.deepEqual(rows.map((r) => raw(one(r, 'mr-ov'))), ['41pedidos', '4.612 calificaciones', '9 de 10 en 6 minmediana 1.4 min', '1 hen pausa']);
  assert.deepEqual(rows.map((r) => raw(one(r, 'mr-om'))), ['Meta: 30 o más', 'Meta: 4.5 o más', 'Meta: 9 de 10 en\u00a05\u00a0minmediana 2\u00a0min o\u00a0menos', 'Meta: 2\u00a0h o\u00a0menos']);
  assert.deepEqual(rows.map((r) => [txt(r, 'mr-st'), one(r, 'mr-sdot') ? one(r, 'mr-sdot')._class : null]),
    [['Cumplido', 'mr-sdot mr-mint'], ['Cumplido', 'mr-sdot mr-mint'], ['Pendiente', 'mr-sdot mr-pend'], ['Cumplido', 'mr-sdot mr-mint']]);
  const st = one(v, 'mr-step');
  assert.equal(findAll(st, (n) => n.tag === 'b')[0].textContent, 'Tu siguiente paso');
  assert.equal(raw(findAll(st, (n) => n.tag === 'p')[0]), `Aceptá cada pedido en menos de 5${NB}minutos. Hoy 9 de 10 entran en 6. Es lo único que te separa de Favorito Sherpa el 1${NB}de${NB}enero.`);
  assert.equal(findAll(st, (n) => n.tag === 'strong')[0].textContent, `5${NB}minutos`, '🔴 the target in bold');
  assert.deepEqual(cls(v, 'mr-morerow').map((n) => raw(n)), ['Cómo funcionan los niveles', 'Cómo se calcula']);
});

test('per branch: the pill lists only the scope\'s branches that read stats; picking one reads it ONCE; never «Todas»', async () => {
  const seen = [];
  const p = await page([branch('r_a', 'Centro'), branch('r_b', 'Los Próceres'), branch('r_c', 'Sin stats', CAPS.filter((c) => c !== 'stats.read'))],
    (body) => { seen.push(body.rid); return okJson(F1()); });
  await p.open();
  const opts = cls(p.main(), 'mr-opt');
  assert.deepEqual(opts.map((o) => raw(o)), ['Centro', 'Los Próceres'], '🔴 stats.read branches only');
  assert.ok(!raw(p.main()).includes('Todas'));
  opts[1].click(); await settle(10);
  opts[1].click(); await settle(10);
  assert.deepEqual(seen, ['r_a', 'r_b'], '🔴 one read per branch');
  assert.equal(txt(p.main(), 'mr-pill'), 'Los Próceres');
});

test('F7 degraded: the level stays; the calm note replaces rows, step and the levels link; «Reintentar» reads again', async () => {
  let n = 0;
  const p = await page([branch('r_a', 'Centro')], () => { n += 1; return okJson(n === 1 ? F7() : F1()); });
  await p.open();
  const v = p.main();
  assert.equal(txt(v, 'mr-name'), 'Recomendado');
  assert.ok(hasClass(one(v, 'mr-hero'), 'mr-solo'), 'no right figure');
  assert.equal(raw(one(v, 'mr-calm')), 'No pudimos cargar tus objetivos de este mes.Tu nivel sigue igual. Probá de nuevo en un momento.Reintentar');
  assert.deepEqual([cls(v, 'mr-obj').length, cls(v, 'mr-step').length], [0, 0]);
  assert.deepEqual(cls(v, 'mr-morerow').map((x) => raw(x)), ['Cómo se calcula'], '🔴 the levels link needs the levels block');
  assert.ok(retryIcon(findAll(one(v, 'mr-calm'), (x) => x.tag === 'button')[0]), '🔴 F7 «Reintentar» draws the mockup\'s retry icon first');
  findAll(one(v, 'mr-calm'), (x) => x.tag === 'button')[0].click(); await settle(20);
  assert.equal(p.levels().length, 2, 'a second read');
  assert.equal(cls(p.main(), 'mr-obj').length, 4, 'the full page now');
});

test('F9 the page could not load (503 or a body not in the documented shape): the error box, no links; «Reintentar» reads again', async () => {
  for (const bad of [() => errJson(503, { error: 'unavailable', retryable: true }), () => okJson({ month: 'x' })]) {
    let n = 0;
    const p = await page([branch('r_a', 'Centro')], () => { n += 1; return n === 1 ? bad() : okJson(F1()); });
    await p.open();
    const v = p.main();
    assert.equal(raw(one(v, 'mr-empty')), 'No pudimos cargar tu nivelProbá de nuevo en un momento.Reintentar');
    assert.deepEqual([cls(v, 'mr-morerow').length, cls(v, 'mr-hero').length, txt(v, 'mr-vrl')], [0, 0, null]);
    assert.ok(retryIcon(findAll(one(v, 'mr-empty'), (x) => x.tag === 'button')[0]), '🔴 F9 «Reintentar» draws the mockup\'s retry icon first');
    findAll(one(v, 'mr-empty'), (x) => x.tag === 'button')[0].click(); await settle(20);
    assert.equal(cls(p.main(), 'mr-obj').length, 4);
  }
});

test('F10 / F10b the levels page: crumb, marks, the server\'s matrix (Q1: Recomendado = ranking only), the toggle, the fine print; back', async () => {
  const p = await page([branch('r_a', 'Centro')]);
  await p.open();
  cls(p.main(), 'mr-morerow')[0].click(); await settle(5);
  const v = p.main();
  assert.equal(findAll(v, (n) => n.tag === 'h1')[0].textContent, 'Cómo funcionan los niveles');
  assert.deepEqual(cls(v, 'mr-lvcell').map((c) => raw(c)), ['EstándarTodos los restaurantes empiezan aquí.', 'RecomendadoBuen servicio, mes a mes.', 'Favorito SherpaLos estándares de calidad de Sherpa.']);
  assert.equal(raw(one(v, 'mr-nowchip')), 'Tu nivel de noviembre');
  assert.equal(raw(one(v, 'mr-nowmob')), 'Tu nivel de noviembre: Recomendado');
  assert.equal(findAll(one(v, 'mr-lvt'), (n) => hasClass(n, 'mr-ok')).length, 6, '🔴 5 at Favorito Sherpa + 1 (ranking) at Recomendado');
  assert.equal(raw(one(v, 'mr-fine')), 'Tu nivel se revisa cada noche; si se corrige un dato del mes, tu nivel se actualiza.');
  cls(v, 'mr-tog')[1].click(); await settle(5);
  const t = raw(one(p.main(), 'mr-lvt'));
  for (const w of ['Sin mínimo', '4.2 o más', '9 de 10 en\u00a010\u00a0min', 'mediana 2\u00a0min o\u00a0menos', 'Con la sucursal abierta']) assert.ok(t.includes(w), w);
  assert.equal(raw(one(p.main(), 'mr-fine')), `Con menos de 10 calificaciones podés llegar a Recomendado, pero no a Favorito Sherpa. Todo se calcula el${NB}1${NB}de cada mes, hora de${NB}Honduras.`);
  one(p.main(), 'mr-crumb').click(); await settle(5);
  assert.equal(cls(p.main(), 'mr-obj').length, 4, 'back on «Tu nivel»');
  assert.equal(p.levels().length, 1, 'no read for the levels page');
});

test('F11 «Cómo se calcula»: the panel with the four definitions and «Qué no cuenta todavía»; the ✕ and Escape close it', async () => {
  const p = await page([branch('r_a', 'Centro')]);
  await p.open();
  cls(p.main(), 'mr-morerow')[1].click(); await settle(5);
  const pn = one(p.main(), 'mr-panel');
  assert.equal(pn.attrs['aria-label'], 'Cómo se calcula');
  assert.deepEqual(findAll(pn, (n) => n.tag === 'h3').map((n) => n.textContent), ['Los 4 objetivos', 'Qué no cuenta todavía']);
  assert.equal(findAll(pn, (n) => n.tag === 'li').length, 8);
  one(pn, 'mr-px').click(); await settle(5);
  assert.equal(cls(p.main(), 'mr-panel').length, 0, 'the ✕ closes');
  cls(p.main(), 'mr-morerow')[1].click(); await settle(5);
  document.dispatchEvent({ type: 'keydown', key: 'Escape' }); await settle(5);
  assert.equal(cls(p.main(), 'mr-panel').length, 0, 'Escape closes');
});

// REAL: 5f's merit code (0c50b55e9 = 3a's M0 merit tree, unchanged; re-pin at M0 FINAL). A month of real orders through the REAL stats
// rollup, the config through its REAL Sherpa-admin writer (test/_merit-seed), the REAL nightly job, the REAL getMerchantLevelCore behind
// the REAL authorizer — and the page draws exactly what that read answered.
export const MERIT_REF = '0c50b55e9';
test('REAL · getMerchantLevel (seed → nightly → read) is drawable, the page draws exactly its model, and the levels table is the seed\'s config', async () => {
  const fq = s4Snapshot(MERIT_REF);
  const S = fq('./test/_merit-seed'); const RD = fq('./merit/level-read');
  const { authorizeCatalogEdit } = fq('./catalog/catalog-edit-auth'); const { createFakeDb } = fq('./merchant/_fake-db');
  const w = await S.world();
  await S.nightly(w, S.hn(2026, 12, 1, 0, 20));   // the 1st: November closes
  const MEMBERS = createFakeDb({ brand_members: { [S.RID]: { owners: { uA: { granted_at: 1, granted_by: 'x' } } } }, brands: { [S.RID]: { name: S.RID, active: true, locations: { [S.RID]: 'member' }, activation: { state: 'legacy', since: 1 } } } });
  const serve = async (body, auth) => {
    const req = { method: 'POST', body, get: (h) => (h.toLowerCase() === 'authorization' ? auth : undefined) };
    return RD.getMerchantLevelCore({ rtdb: w.rtdb, authorize: (rid) => authorizeCatalogEdit({ db: MEMBERS, verifyIdToken: async (t) => { if (t !== 'TK-test') throw new Error('bad'); return { uid: 'uA' }; } }, req, rid), now: () => S.hn(2026, 12, 15, 10) }, req);
  };
  const truth = await serve({ rid: S.RID }, 'Bearer TK-test');
  assert.equal(truth.status, 200, `premise: the real read answers ${JSON.stringify(truth.body).slice(0, 160)}`);
  const m = ML.model(truth.body);
  assert.ok(m && !m.degraded, `🔴 the real body is drawable (${JSON.stringify(truth.body).slice(0, 220)})`);
  const p = await page([branch(S.RID, 'Centro')], async (body) => { const out = await serve(body, 'Bearer TK-test'); return out.status === 200 ? okJson(out.body) : errJson(out.status, out.body); });
  await p.open();
  const v = p.main();
  assert.deepEqual([txt(v, 'mr-name'), txt(v, 'mr-sub'), txt(v, 'mr-fl'), txt(v, 'mr-fn')], [m.hero.name, m.hero.sub, m.hero.label, m.hero.figure], 'the hero');
  const rows = cls(v, 'mr-obj');
  assert.deepEqual(rows.map((r) => raw(one(r, 'mr-ov'))), m.rows.map((x) => [x.value.main, x.value.sub].filter(Boolean).join('')), '🔴 every value the real read gave');
  assert.deepEqual(rows.map((r) => (one(r, 'mr-sdot') ? one(r, 'mr-sdot')._class : null)), m.rows.map((x) => (x.dot ? `mr-sdot mr-${x.dot}` : null)), '🔴 the real statuses');
  const lv = ML.levelsModel(truth.body);
  assert.deepEqual(lv.benefits.map((r) => [r.id, r.cells]), [['badge', [false, false, true]], ['app_section', [false, false, true]], ['ranking_signal', [false, true, true]], ['priority_support', [false, false, true]], ['free_anuncio_week', [false, false, true]]],
    '🔴 the seed\'s config (Q1: Recomendado the ranking signal only) as the table');
  cls(v, 'mr-morerow')[0].click(); await settle(5);
  assert.equal(findAll(one(p.main(), 'mr-lvt'), (n) => hasClass(n, 'mr-ok')).length, 6);
});

// Codex #820 P1: a sign-in change clears what the view shows AT ONCE (never another account's figures) and invalidates every
// outstanding read — a read that lands after the change is neither drawn nor cached
test('Codex #820-1 auth change: the mounted figures are cleared at once; an outstanding read never lands', async () => {
  const held = [];
  const p = await page([branch('r_a', 'Centro')], () => { if (!held.length) return okJson(F1()); return new Promise((r) => held.push(r)); });
  await p.open();
  assert.ok(raw(p.main()).includes('Recomendado'), 'premise: account A\'s level is drawn');
  held.push(null);   // the next read is held
  document.dispatchEvent(new CustomEvent('portal:auth', { detail: { uid: 'uB' } }));
  assert.ok(!raw(p.main()).includes('Recomendado') && !raw(p.main()).includes('41'), '🔴 #820-1: account A\'s figures are gone at once');
  document.dispatchEvent(new CustomEvent('portal:branches', { detail: { branches: [branch('r_a', 'Centro')] } }));
  await settle(5);
  const release = held.find((x) => typeof x === 'function');
  assert.ok(release, 'premise: B\'s read is outstanding');
  document.dispatchEvent(new CustomEvent('portal:auth', { detail: { uid: 'uC' } }));   // and the account changes again before it lands
  release(okJson({ ...F1(), objectives: F1().objectives.map((o) => (o.id === 'orders' ? { ...o, value: 99 } : o)) }));
  await settle(20);
  assert.ok(!raw(p.main()).includes('99'), '🔴 #820-1: a read from before the change is never drawn');
  const before = p.levels().length;
  document.dispatchEvent(new CustomEvent('portal:branches', { detail: { branches: [branch('r_a', 'Centro')] } }));   // the shell, for account C
  await settle(20);
  assert.ok(!raw(p.main()).includes('99'), '🔴 #820-1: nor cached for the next account');
  assert.equal(p.levels().length, before + 1, 'account C reads its own answer');
});
// Codex #820 P2-2: leaving and coming back while the first read is in flight reuses it (ONE read); a read that is no longer the
// newest for its branch never writes the cache (the 42 → 41 repro)
test('Codex #820-2 coalesced: returning while the first read is pending makes no second read; the page draws that one answer', async () => {
  const held = [];
  const p = await page([branch('r_a', 'Centro')], () => new Promise((r) => held.push(r)));
  await p.open();
  p.mods.shell.goto('calificaciones'); await settle(5);
  await p.open();
  assert.equal(p.levels().length, 1, '🔴 #820-2: one read in flight, reused');
  held[0](okJson(F1())); await settle(20);
  assert.ok(raw(p.main()).includes('Recomendado'), 'the answer is drawn');
  p.mods.shell.goto('calificaciones'); await settle(5); await p.open();
  assert.equal(p.levels().length, 1, 'then served from the session cache');
});
// Codex #820 P2-5 (rule 7): the loading state already draws the fixed labels and reserves the month line, so nothing moves when data lands
test('Codex #820-5 loading: the month line is reserved and the four objective labels are drawn before the answer', async () => {
  const p = await page([branch('r_a', 'Centro')], () => new Promise(() => {}));
  await p.open();
  const v = p.main();
  assert.ok(one(v, 'mr-vrl'), '🔴 #820-5: the month line is reserved while loading');
  assert.ok(one(v, 'mr-cnt'), '🔴 #820-5: the objectives counter row is reserved while loading');
  assert.equal(cls(v, 'mr-obj').filter((r) => one(r, 'mr-st') && findAll(one(r, 'mr-ov'), (n) => n.tag === 'small' || n.tagName === 'SMALL').length === 1).length, 4, '🔴 #820-5: each row reserves its state and value lines');
  assert.deepEqual(cls(v, 'mr-obj').map((r) => one(r, 'mr-ol').textContent), ['Pedidos en el mes', 'Calificación', 'Aceptación de pedidos', 'Horas en pausa'], '🔴 #820-5: the fixed labels');
});
