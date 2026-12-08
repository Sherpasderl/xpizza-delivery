// «Pagos» (U1) — the PAGE over the shipped index.html with the REAL app.js, ventas.js, shell.js and pagos.js, against 3a's REAL reads
// PINNED at S10 FINAL 61f0e8c7b (pagos-s10-world.mjs: 3a's own shared worlds from a snapshot) through a transport that can fail. Every
// answer is the REAL core's; no field is patched in. The page's clock is the world's. The view is DARK: the cells load a copy with
// PAGOS_LIVE = true; the DARK cell loads the file as is.
// Run: node --test xpizza-portal/pagos-view.test.mjs
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { DIR, installFetch, okJson, settle } from './ventas-harness.mjs';
import * as WD from './pagos-s10-world.mjs';
import * as PL from './pagos-logic.js';

const { JSDOM } = createRequire(join(DIR, '..', 'xpizza-functions', 'package.json'))('jsdom');
const HTML = readFileSync(join(DIR, 'index.html'), 'utf8');
const NB = ' ';
const CAPS = ['menu.read', 'menu.edit', 'stats.read', 'location.read', 'location.pause', 'location.hours', 'team.invite', 'team.revoke'];
const branch = (rid, name, role = 'owner') => ({ rid, brand_id: 'x_pizza', role, state: 'member', caps: CAPS, name, identity_version: 2, editable: { prep_default_min: 20 },
  readonly: { active: true, radius_km: 4, hours: null, phone: '+50400000000' }, control: { state: 'open', paused_until: null, pause_reason: null, pause_since: null }, devices: 0, last_order_today: null });
const E1 = (role = 'owner') => ({ brands: [{ brand_id: 'x_pizza', name: 'X. Pizza' }], branches: [branch('x_pizza', 'X. Pizza', role)], membership_writes_enabled: true });

const { callIn, PAYEE, W, ACCOUNT } = WD;
const DL = WD.DL();
const memo = (f) => { let v = null; return () => (v || (v = f())); };
const W0 = memo(() => WD.base());
const errOf = (status, body) => ({ ok: false, status, json: async () => body, text: async () => JSON.stringify(body), headers: { get: () => null } });

// the server: (fn, query) ⇒ the REAL core's answer for the signed-in uid; `fault[fn]` = 'fail' (transport) | 'hold' | a { status, body }
function server(w) {
  const srv = { w, uid: null, fault: {}, release: null };
  srv.handle = async (fn, query) => {
    if (!['pagosAccess', 'getPagos', 'getStatement', 'getStatementOrders', 'getFiscalDoc'].includes(fn)) return null;
    const f = srv.fault[fn]; delete srv.fault[fn];
    if (f === 'fail') throw new TypeError('Failed to fetch');
    if (f === 'hold') await new Promise((r) => { srv.release = r; });
    if (f && typeof f === 'object') return errOf(f.status, f.body);
    const out = await callIn(srv.w, fn, query, srv.uid);
    if (out.status !== 200) return errOf(out.status, out.body);
    return okJson(out.body);
  };
  return srv;
}

async function loadAll({ live = true } = {}) {
  const tag = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const auth = join(DIR, `__pg-auth-stub.${tag}.mjs`);
  writeFileSync(auth, 'export const token = async () => "TK-test";\nexport const login = async () => {};\nexport const logout = async () => {};\nexport const watchAuth = () => {};\nexport const authErrorMessage = () => "";\n');
  const tmp = (n) => join(DIR, `__pg-under-test.${n}.${tag}.mjs`);
  const url = (n) => `./__pg-under-test.${n}.${tag}.mjs`;
  const files = [auth], mods = {};
  try {
    for (const name of ['app', 'ventas', 'shell', 'pagos']) {
      let src = readFileSync(join(DIR, `${name}.js`), 'utf8')
        .replace(/from '\.\/auth\.js'/g, `from './__pg-auth-stub.${tag}.mjs'`)
        .replace(/from '\.\/app\.js'/g, `from '${url('app')}'`)
        .replace(/from '\.\/shell\.js'/g, `from '${url('shell')}'`);
      if (name === 'pagos' && live) {
        assert.ok(readFileSync(join(DIR, 'pagos-flag.js'), 'utf8').includes('export const PAGOS_LIVE = false;'), 'premise: the shipped flag is dark');
        const flag = join(DIR, `__pg-flag-live.${tag}.mjs`); writeFileSync(flag, 'export const PAGOS_LIVE = true;\n'); files.push(flag);
        assert.ok(src.includes("from './pagos-flag.js'"), 'premise: the view reads the one flag');
        src = src.replace("from './pagos-flag.js'", `from './__pg-flag-live.${tag}.mjs'`);
      }
      writeFileSync(tmp(name), src); files.push(tmp(name));
      mods[name] = await import(pathToFileURL(tmp(name)).href);
    }
    return mods;
  } finally { for (const f of files) { try { unlinkSync(f); } catch (_) { /* best effort */ } } }
}
let lastPage = null;
async function page({ srv, uid = 'ownerX1', role = 'owner', live = true, cache = null } = {}) {
  if (lastPage) { try { lastPage.d.dispatchEvent(new lastPage.w.CustomEvent('portal:auth', { detail: { uid: null } })); } catch (_) { /* gone */ } lastPage = null; }
  Date.now = () => srv.w.c.t;   // the page's clock is the world's (pay days, windows); restored after each test
  const dom = new JSDOM(HTML, { url: 'https://portal.sherpa.test/', pretendToBeVisual: true });
  const w = dom.window; w.scrollTo = () => {};
  for (const k of ['window', 'document', 'CustomEvent', 'Event', 'HTMLElement', 'Node', 'MutationObserver', 'sessionStorage', 'localStorage']) {
    Object.defineProperty(globalThis, k, { value: k === 'window' ? w : w[k], configurable: true, writable: true });
  }
  if (cache) w.sessionStorage.setItem(`pagos:${uid}:${PAYEE}`, JSON.stringify(cache));
  globalThis.__branchesDirect = true;
  const calls = installFetch(async (fn, query) => {
    if (fn === 'getMyBranches') return okJson(E1(role));
    if (fn === 'getBranchAvailability') return okJson({ branches: [] });
    const r = await srv.handle(fn, query);
    return r || errOf(404, { error: 'not_found' });
  });
  const mods = await loadAll({ live });
  const d = w.document;
  const reg = () => mods.shell._registered.find((r) => r.id === 'pagos');
  const host = () => reg().main;
  const text = () => host().textContent.replace(/[ \t\n\r\f]+/g, ' ');   // ASCII whitespace only: the no-break space survives (16b)
  const btn = (label, root = host()) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/[ \t\n\r\f]+/g, ' ').trim() === label);
  const n = (fn) => calls.filter((c) => c.fn === fn);
  const signIn = async () => { srv.uid = uid; d.dispatchEvent(new w.CustomEvent('portal:auth', { detail: { uid } })); d.dispatchEvent(new w.CustomEvent('portal:signed-in')); await settle(40); };
  const open = async () => { reg().nav.click(); await settle(60); };
  lastPage = { w, d, mods, srv, calls, reg, host, text, btn, n, signIn, open };
  return lastPage;
}

const realNow = Date.now;
afterEach(() => { Date.now = realNow; });

// ── DARK ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('DARK: the shipped pagos.js never offers «Pagos» (PAGOS_LIVE false) — an owner signed in sees no nav item and nothing is fetched', async () => {
  const P = await page({ srv: server(await W0()), live: false });
  await P.signIn();
  assert.equal(P.mods.pagos.PAGOS_LIVE, false);
  assert.ok(P.reg().nav.classList.contains('hidden'), 'the nav item stays hidden');
  assert.ok(P.reg().mn.classList.contains('hidden'));
  assert.equal(P.n('pagosAccess').length, 0, 'nothing is read while dark');
});

// 16b (slot A 12-08): every icon the Pagos page draws is SIZED by a styles.css rule — an <svg> no `… svg{…width…height…}` selector
// matches renders at the browser default (the phone stale bar's cloud was drawn ~150 px). Rules are read from the shipped sheet,
// @media blocks included; a selector counts only when jsdom's own matches() says it applies to that element.
const CSS = readFileSync(join(DIR, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const SVG_SIZERS = [...CSS.matchAll(/([^{}@;]+)\{([^{}]*)\}/g)].filter(([, , b]) => /(^|;)\s*width\s*:/.test(b) && /(^|;)\s*height\s*:/.test(b))
  .flatMap(([, sel]) => sel.split(',').map((x) => x.trim())).filter((x) => /(^|[\s>+~])svg$/.test(x));
const unsizedSvgs = (P) => [...P.host().querySelectorAll('svg')].filter((v) => !SVG_SIZERS.some((sel) => { try { return v.matches(sel); } catch (_) { return false; } }))
  .map((v) => (v.parentElement && v.parentElement.className) || '?');
const h3s = (root) => [...root.querySelectorAll('.pgcard h3')].map((h) => h.firstChild.textContent);
const openFirstWeek = async (P) => { P.host().querySelector('.wk').click(); await settle(80); };
const rangeOf = (id) => { const b = DL.weekBounds(id); return PL.weekRange(b.start, b.end); };

// ── [S10 REAL] ──────────────────────────────────────────────────────────────────────────────────────────────────────────
test('[S10 REAL] frame 5 → 1: a layout-stable skeleton with NO figure until access answers; then the list — «Próximo pago», «Se envía», the masked bank once; the sky chip «Se paga el vie 18 dic»', async () => {
  const srv = server(await W0()); srv.fault.pagosAccess = 'hold';
  const P = await page({ srv });
  await P.signIn(); await P.open();
  assert.ok(P.host().querySelector('[aria-busy="true"]'), 'the skeleton');
  assert.ok(!/L \d/.test(P.text()), 'no figure before access answers');
  assert.equal(P.n('getPagos').length, 0, 'no money read before access');
  srv.release(); await settle(80);
  const t = P.text();
  assert.ok(t.includes('Un estado de cuenta por semana, de lunes a domingo.'));
  assert.deepEqual([...P.host().querySelectorAll('.fig')].map((f) => f.dataset.k), ['proximo', 'envia', 'cuenta']);
  assert.equal(P.host().querySelector('.fig[data-k="envia"] .fn').textContent, `vie${NB}18${NB}dic`);
  assert.equal(t.split(`BAC${NB}·${NB}****6789`).length - 1, 1, 'the masked bank, one place');
  assert.ok(!t.includes(ACCOUNT), 'the full account never reaches the page');
  const rows = [...P.host().querySelectorAll('.wk')];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].querySelector('.chip').textContent, 'Pendiente de pago');
  assert.equal(rows[0].querySelector('.wn').textContent, `Se paga el vie${NB}18${NB}dic`);
  assert.match(rows[0].querySelector('.wa').textContent, /^L\u00a0[\d,]+\.\d\d$/, 'the verified total, one unit (a no-break space)');
  assert.ok(!t.includes('Últimas 1'), '16b: one week is never counted as «Últimas 1»');
  assert.equal((P.host().querySelector('.sect h2') || {}).textContent, 'Semanas', 'the list keeps its «Semanas» heading');
  assert.deepEqual(unsizedSvgs(P), [], '16b: every icon on the list is sized');
});

test('[S10 REAL] the HELD row (O-2): «Por confirmar» + «Semana en revisión»; it opens frame 5 WITHOUT reading a statement', async () => {
  const P = await page({ srv: server(await WD.held()) });
  await P.signIn(); await P.open();
  const rows = [...P.host().querySelectorAll('.wk')];
  assert.deepEqual(rows.map((r) => r.querySelector('.chip').textContent), ['Semana en revisión', 'Pendiente de pago']);
  assert.equal(rows[0].querySelector('.wa').textContent, 'Por confirmar');
  assert.deepEqual([...P.host().querySelectorAll('.sect > *')].map((e) => e.textContent), ['Semanas', 'Últimas 2'], 'two weeks: the heading and its count');
  rows[0].click(); await settle(40);
  assert.ok(P.text().includes('Estamos confirmando los cobros de la semana'));
  assert.equal(P.n('getStatement').length, 0, 'O-2: a held week never reads a statement');
});

test('[S10 REAL] frame 6: a manager WITHOUT payouts.read gets «No tenés acceso a Pagos» naming the razón social; no money read; the cache is wiped', async () => {
  const srv = server(await W0());
  const P = await page({ srv, uid: 'mgrNo01', role: 'manager', cache: { at: Date.now(), body: { header: { bank: null }, weeks: [] } } });
  await P.signIn(); await P.open();
  const t = P.text();
  assert.ok(t.includes('No tenés acceso a Pagos'));
  assert.ok(t.includes('Solo el dueño de Pizzas del Valle S. de R.L. y quienes autorice pueden ver los pagos.'));
  assert.equal(P.n('getPagos').length, 0);
  assert.equal(P.w.sessionStorage.getItem(`pagos:mgrNo01:${PAYEE}`), null, 'a deny wipes the session cache');
});

test('[S10 REAL] sheet 7a: an authorization-read OUTAGE (the real 503) is «No pudimos cargar», never «sin acceso»; «Reintentar» recovers', async () => {
  const down = await WD.base({ readFail: (p) => p.startsWith('brand_members/x_pizza/owners') });
  const srv = server(down);
  const P = await page({ srv });
  await P.signIn(); await P.open();
  assert.ok(P.text().includes('No pudimos cargar tus pagos'));
  assert.ok(!P.text().includes('No tenés acceso'));
  srv.w = await W0();
  P.btn('Reintentar').click(); await settle(80);
  assert.equal(P.host().querySelectorAll('.wk').length, 1, 'the retry reads again and paints the list');
});

test('[S10 REAL] sheet 7b: a cached list (after access says yes) stays painted when the revalidation fails, with the stale note; never an empty list', async () => {
  const w0 = await W0();
  const real = await callIn(w0, 'getPagos', { payee_id: PAYEE }, 'ownerX1');
  const srv = server(w0); srv.fault.getPagos = 'fail';
  const P = await page({ srv, cache: { at: Date.UTC(2026, 11, 2, 15, 34), body: real.body } });
  await P.signIn(); await P.open();
  assert.equal(P.host().querySelectorAll('.wk').length, 1, 'the cached rows');
  assert.ok(P.text().includes(`No pudimos actualizar. Mostramos lo último que vimos, de las 9:34${NB}a.${NB}m.`));
  assert.ok(!P.text().includes('m..'), '16b: the time\'s own period ends the sentence (never «a. m..»)');
  assert.ok(P.host().querySelector('.pinned svg'), 'premise: the phone-width stale bar carries its icon');
  assert.deepEqual(unsizedSvgs(P), [], '16b: every icon on the page is sized (the pinned stale bar included)');
});

test('[S10 REAL] frame 2 (open week): Resumen adds up; the timeline heads the right column with the pay day and the masked bank; Conciliación foots; the PENDING factura «En emisión» with no «Ver»; the lede names the send day', async () => {
  const P = await page({ srv: server(await W0()) });
  await P.signIn(); await P.open();
  await openFirstWeek(P);
  assert.ok(P.host().querySelector('h1').textContent.startsWith('Semana '));
  const [left, right] = [...P.host().querySelectorAll('.cols > .col')];
  assert.deepEqual(h3s(left), ['Resumen', 'Por sucursal', '1 pedido pasa a la próxima semana']);
  assert.deepEqual(h3s(right), ['Cronograma de pago', 'Conciliación', 'Documentos']);
  const steps = [...right.querySelectorAll('.tl li')].map((li) => [li.className, li.querySelector('.tt').textContent, li.querySelector('.ts').textContent]);
  assert.deepEqual(steps.map((s) => s.slice(0, 2)), [['done', 'Ventas de la semana'], ['wait', `Se paga el vie${NB}18${NB}dic`]]);
  assert.ok(steps[1][2].endsWith(`a BAC${NB}·${NB}****6789`), 'the unpaid step: where the money will go');
  const t = P.text();
  assert.ok(t.includes('Saldo final') && t.includes(`Se envía el vie${NB}18${NB}dic`));
  const doc = P.host().querySelector('.doc');
  assert.equal(doc.querySelector('.dk').firstChild.textContent, 'Factura Sherpa', 'O-6: no number while pending');
  assert.equal(doc.querySelector('.dk > .chip').textContent, 'En emisión');
  assert.equal(doc.querySelector('.da'), null, 'no «Ver» while pending');
  assert.deepEqual([...P.host().querySelectorAll('.dgrp')].map((g) => g.textContent), ['Pendientes']);
  assert.ok(t.includes(`El pago sale el vie${NB}18${NB}dic a BAC${NB}·${NB}****6789.`), 'the lede: the send day and the masked bank');
  assert.ok(t.includes('En revisión') && !t.includes('evidence_held'), 'the carried order: the generic reason, never the code');
  assert.ok(!t.includes('Descargar PDF') && !t.includes('Disputar cargo'));
});

test('[S10 REAL] frame 2 (PAID week): the timeline says «Pagado el …» with a check and NO account; Conciliación shows the transfer «Enviado el …» and closes at L 0.00', async () => {
  const w = await WD.paid();
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open();
  assert.ok(P.host().querySelector('.wk .chip').textContent.startsWith('Pagado el '), 'the mint chip');
  await openFirstWeek(P);
  const s2 = P.host().querySelectorAll('.tl li')[1];
  assert.equal(s2.className, 'done'); assert.match(s2.querySelector('.tt').textContent, /^Pagado el /);
  assert.ok(s2.querySelector('.pgdot svg'), 'the check');
  assert.ok(!s2.textContent.includes('****'), 'a paid step never names an account');
  const t = P.text();
  assert.ok(t.includes('Enviado el ') && t.includes(`L${NB}0.00`));
  assert.ok(!t.includes('El pago sale el '), 'paid ⇒ no send sentence in the lede');
});

test('[S10 REAL] frame 2 (a refund CHARGE, S10): «Podés disputar este cargo hasta el …» under the refund; NO «Disputar cargo» control until U2 exists (never a control that does nothing)', async () => {
  const w = await WD.charge();
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open();
  const target = [...P.host().querySelectorAll('.wk')].find((r) => r.querySelector('.wr').textContent === rangeOf(w.W1));
  assert.ok(target, 'premise: the refund week (W1) is listed');
  target.click(); await settle(80);
  assert.equal(P.host().querySelector('h1').textContent, `Semana ${rangeOf(w.W1)}`);
  assert.ok(h3s(P.host()).includes('Ajustes'));
  const t = P.text();
  assert.ok(t.includes('Reembolso al cliente') && t.includes('Podés disputar este cargo hasta el '));
  assert.equal(P.btn('Disputar cargo'), undefined);
});

test('[S10 REAL] frame 3: «Ver pedidos» — day dividers from `days`, newest first (O-11), the «Efectivo» chips, no time of day (O-12), «Mostrando 2 de 2»; back returns to the week', async () => {
  const P = await page({ srv: server(await W0()) });
  await P.signIn(); await P.open();
  await openFirstWeek(P);
  P.btn('Ver pedidos').click(); await settle(80);
  assert.equal(P.host().querySelector('h1').textContent, 'Pedidos · X. Pizza');
  assert.equal(P.host().querySelectorAll('.day').length, 2);
  const rows = [...P.host().querySelectorAll('.od')];
  assert.equal(rows.length, 2);
  for (const r of rows) { assert.match(r.querySelector('.on').textContent, /^#\d+$/); assert.equal(r.querySelector('.chip').textContent, 'Efectivo'); assert.equal(r.querySelector('.ot'), null, 'O-12'); }
  assert.ok(!/\d{1,2}:\d\d/.test(rows.map((r) => r.textContent).join(' ')), 'O-12: no clock anywhere in the rows');
  assert.ok(P.text().includes('Mostrando 2 de 2'));
  P.host().querySelector('.back').click(); await settle(20);
  assert.ok(P.host().querySelector('h1').textContent.startsWith('Semana '));
});

test('[S10 REAL] frame 4: an ISSUED factura opens the factura view — number, CAI, per-branch lines (O-9), totals as sent, no «Son:» (O-10), no PDF; the recipient, never the bank', async () => {
  const w = await WD.chain();
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open();
  const rows = [...P.host().querySelectorAll('.wk')];
  rows[rows.length - 1].click(); await settle(80);   // the oldest week (W): its factura is issued
  const f = (await callIn(w, 'getStatement', { payee_id: PAYEE, week_id: W }, 'ownerX1')).body.documents.factura;
  assert.equal(P.host().querySelector('.doc .dk').firstChild.textContent, `Factura Sherpa ${f.number}`);
  P.btn('Ver').click(); await settle(80);
  const t = P.text();
  assert.ok(t.includes(f.number) && t.includes('A1B2C3-D4E5F6'), 'the number and the CAI');
  assert.ok(t.includes('Comisión por servicio de plataforma · X. Pizza'));
  assert.ok(t.includes(`L${NB}69.00`), 'the total as sent (6,000 + 900 cents)');
  assert.ok(!t.includes('Son:') && !t.includes('Descargar PDF'));
  assert.ok(!t.includes(ACCOUNT) && !t.includes('****'), 'the factura never carries the bank');
  assert.ok(t.includes('Ya está descontada del pago: no tenés que pagarla aparte.'));
});

test('[S10 REAL] frame 2: a DISPUTED charge shows its state chip — «En revisión» lavender while open, «Ganada» mint / «No aprobada» neutral once a Sherpa admin decides; never the dispute window again', async () => {
  for (const [outcome, code, want] of [[null, null, ['lav', 'En revisión']], ['won', 'evidence_supports_restaurant', ['mint', 'Ganada']], ['lost', 'other_lost', ['neu', 'No aprobada']]]) {
    const w = await WD.charge();
    const id = await w.open();
    if (outcome) await w.decide(id, outcome, code);
    const P = await page({ srv: server(w) });
    await P.signIn(); await P.open();
    [...P.host().querySelectorAll('.wk')].find((r) => r.querySelector('.wr').textContent === rangeOf(w.W1)).click(); await settle(80);
    const c = P.host().querySelector('.acts .chip');
    assert.deepEqual([c.className.split(/\s+/).find((k) => ['lav', 'mint', 'neu'].includes(k)), c.textContent], want, `the ${outcome || 'open'} dispute's chip`);
    assert.ok(!P.text().includes('Podés disputar este cargo'), 'a disputed charge never offers the window again');
  }
});
