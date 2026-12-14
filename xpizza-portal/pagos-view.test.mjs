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
// the shell's selection: brand x_pizza (X. Pizza) or tb (TB Centro) — P2-2 binds Pagos to the payee of THAT brand
const E1 = (role = 'owner', brand = 'x_pizza') => (brand === 'both'
  ? { brands: [...E1(role).brands, ...E1(role, 'tb').brands], branches: [...E1(role).branches, ...E1(role, 'tb').branches], membership_writes_enabled: true }
  : brand === 'tb'
  ? { brands: [{ brand_id: 'tb', name: 'TB' }], branches: [{ ...branch('tb_centro', 'TB Centro', role), brand_id: 'tb' }], membership_writes_enabled: true }
  : { brands: [{ brand_id: 'x_pizza', name: 'X. Pizza' }], branches: [branch('x_pizza', 'X. Pizza', role)], membership_writes_enabled: true });

const { callIn, PAYEE, W, ACCOUNT } = WD;
const DL = WD.DL();
const memo = (f) => { let v = null; return () => (v || (v = f())); };
const W0 = memo(() => WD.base());
const errOf = (status, body) => ({ ok: false, status, json: async () => body, text: async () => JSON.stringify(body), headers: { get: () => null } });

// the server: (fn, query) ⇒ the REAL core's answer for the signed-in uid; `fault[fn]` = 'fail' (transport) | 'hold' | a { status, body }
function server(w) {
  const srv = { w, uid: null, fault: {}, release: null, limit: {}, shape: {}, put: 'ok', puts: [] };   // put: the signed PUT's outcome (U2)
  srv.handle = async (fn, query) => {
    if (srv.limit[fn]) query = { ...query, limit: String(srv.limit[fn]) };
    if (!['pagosAccess', 'getPagos', 'getStatement', 'getStatementOrders', 'getFiscalDoc', 'getPagosOrder', 'getDisputeMine', 'openDispute', 'disputePhotoStart'].includes(fn)) return null;
    const f = srv.fault[fn]; delete srv.fault[fn];
    if (f === 'fail') throw new TypeError('Failed to fetch');
    if (f === 'hold') await new Promise((r) => { srv.release = r; });
    if (f && typeof f === 'object') return errOf(f.status, f.body);
    let out = await callIn(srv.w, fn, query, srv.uid);
    if (srv.shape[fn]) out = await srv.shape[fn](query, out);
    if (out.status !== 200) return errOf(out.status, out.body);
    return okJson(out.body);
  };
  return srv;
}

async function loadAll({ live = true } = {}) {
  const tag = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const auth = join(DIR, `__pg-auth-stub.${tag}.mjs`);
  writeFileSync(auth, 'export const token = async () => { if (globalThis.__pgTokenHold) await globalThis.__pgTokenHold; if (globalThis.__pgTokenFail) throw new Error(\"auth/network-request-failed\"); return \"TK-test\"; };\nexport const login = async () => {};\nexport const logout = async () => {};\nexport const watchAuth = () => {};\nexport const authErrorMessage = () => "";\n');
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
// discover (Codex #758): the shell boots on a CACHED E1 with `brand` selected, while the fresh discovery waits on the returned release
async function page({ srv, uid = 'ownerX1', role = 'owner', live = true, cache = null, brand = 'x_pizza', discover = null } = {}) {
  if (lastPage) { try { lastPage.d.dispatchEvent(new lastPage.w.CustomEvent('portal:auth', { detail: { uid: null } })); } catch (_) { /* gone */ } lastPage = null; }
  Date.now = () => srv.w.c.t;   // the page's clock is the world's (pay days, windows); restored after each test
  const dom = new JSDOM(HTML, { url: 'https://portal.sherpa.test/', pretendToBeVisual: true });
  const w = dom.window; w.scrollTo = () => {};
  for (const k of ['window', 'document', 'CustomEvent', 'Event', 'HTMLElement', 'Node', 'MutationObserver', 'sessionStorage', 'localStorage']) {
    Object.defineProperty(globalThis, k, { value: k === 'window' ? w : w[k], configurable: true, writable: true });
  }
  if (cache) w.sessionStorage.setItem(`pagos:${uid}:${PAYEE}`, JSON.stringify(cache));
  if (discover) {
    w.sessionStorage.setItem(`sherpa.portal.branches.${uid}`, JSON.stringify(E1(role, discover.cached)));
    w.sessionStorage.setItem(`sherpa.portal.sel.${uid}`, JSON.stringify({ brand_id: brand, scope: null }));
    discover.fresh = new Promise((r) => { discover.release = (b) => r(okJson(E1(role, b))); });
  }
  globalThis.__branchesDirect = true;
  // U2: the signed PUT (api.js putSigned, XMLHttpRequest for progress) — recorded; srv.put 'fail' ⇒ a network error
  globalThis.XMLHttpRequest = class { constructor() { this.upload = {}; this.status = 0; this.h = {}; }
    open(m, u) { this.m = m; this.u = u; } setRequestHeader(k, v) { this.h[k] = v; } abort() { if (this.onabort) this.onabort(); }
    // #761-3: the bytes LAND in the world's bucket (WD.STORE.landPut: GCS's signed-header + create-only rules), so the REAL bind reads them
    send(body) {
      srv.puts.push({ method: this.m, url: this.u, headers: this.h, size: body && body.size, name: body && body.name, type: body && body.type });
      const fr = new w.FileReader();
      fr.onload = () => { if (srv.put === 'fail') return this.onerror(); this.status = WD.STORE.landPut(this.u, Buffer.from(fr.result), this.h); this.onload(); };
      fr.readAsArrayBuffer(body);
    } };
  const calls = installFetch(async (fn, query) => {
    if (fn === 'getMyBranches') return discover ? discover.fresh : okJson(E1(role, brand));
    if (fn === 'getBranchAvailability') return okJson({ branches: [] });
    const last = calls[calls.length - 1];   // U2: a POST's JSON body is what the REAL core reads (installFetch records it)
    const r = await srv.handle(fn, last && last.fn === fn && last.body ? last.body : query);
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
afterEach(() => { Date.now = realNow; globalThis.__pgTokenFail = false; globalThis.__pgTokenHold = null; });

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

test('[S10 REAL] frame 2 (a refund CHARGE, S10) = MK-6 frame 1: «{branch} · Podés disputar hasta el …» (the accent segment) + «Disputar cargo»', async () => {
  const w = await WD.charge();
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open();
  const target = [...P.host().querySelectorAll('.wk')].find((r) => r.querySelector('.wr').textContent === rangeOf(w.W1));
  assert.ok(target, 'premise: the refund week (W1) is listed');
  target.click(); await settle(80);
  assert.equal(P.host().querySelector('h1').textContent, `Semana ${rangeOf(w.W1)}`);
  assert.ok(h3s(P.host()).includes('Ajustes'));
  const t = P.text();
  const until = (await w.call('getStatement', { payee_id: WD.PAYEE, week_id: w.W1 }, 'ownerX1')).body.adjustments.find((a) => a.charge).charge.disputable_until;
  assert.ok(t.includes('Reembolso al cliente') && !t.includes('Podés disputar este cargo'), 'Q-C: MK-6\'s line replaces the interim one');
  const refund = [...P.host().querySelectorAll('.ln')].find((r) => r.querySelector('.lk').firstChild.textContent.startsWith('Reembolso al cliente'));
  assert.equal(refund.querySelector('.ls .due').textContent, `Podés disputar hasta el ${PL.dayDate(until)}`, 'the accent deadline');
  assert.ok(refund.querySelector('.ls').textContent.startsWith('X. Pizza · '), 'the branch first');
  assert.ok(P.btn('Disputar cargo'), 'the action');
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

test('[S10 REAL] frame 2: a DISPUTED charge shows its state chip — «En revisión» sky while open, «Ganada» mint / «No aprobada» rose once a Sherpa admin decides (MK-6 crop chips); never the dispute window again', async () => {
  for (const [outcome, code, want] of [[null, null, ['sky', 'En revisión']], ['won', 'evidence_supports_restaurant', ['mint', 'Ganada']], ['lost', 'other_lost', ['rose', 'No aprobada']]]) {
    const w = await WD.charge();
    const id = await w.open();
    if (outcome) await w.decide(id, outcome, code);
    const P = await page({ srv: server(w) });
    await P.signIn(); await P.open();
    [...P.host().querySelectorAll('.wk')].find((r) => r.querySelector('.wr').textContent === rangeOf(w.W1)).click(); await settle(80);
    const c = P.host().querySelector('.acts .chip');
    assert.deepEqual([c.className.split(/\s+/).find((k) => ['sky', 'mint', 'rose', 'lav', 'neu'].includes(k)), c.textContent], want, `the ${outcome || 'open'} dispute's chip`);
    assert.ok(!P.text().includes('Podés disputar'), 'a disputed charge never offers the window again');
    assert.deepEqual([P.btn('Disputar cargo'), P.btn('Ver disputa')], [undefined, undefined], 'MK-6 frame 1: the chip alone on the statement');
  }
});


// ── Codex #753 round 1 (REVISE) ──────────────────────────────────────────────────────────────────────────────────────────
const money = (P) => /L\s?\d/.test(P.text());
test('[S10 REAL] #753 P1: an authorized list, then a remount whose access read FAILS ⇒ «No pudimos cargar», never the list kept in memory — not even for one paint', async () => {
  const srv = server(await W0());
  const P = await page({ srv });
  await P.signIn(); await P.open();
  assert.equal(P.host().querySelectorAll('.wk').length, 1, 'premise: the authorized list');
  srv.w = await WD.base({ readFail: (p) => p.startsWith('brand_members/x_pizza/owners') });   // the authorization read is DOWN (the real 503)
  P.mods.shell.goto('inicio'); await settle(20);
  P.reg().nav.click();
  assert.equal(money(P), false, 'the FIRST paint of the new mount shows no figure (its access has not answered)');
  await settle(60);
  assert.ok(P.text().includes('No pudimos cargar tus pagos'), 'the access error, never the list kept in memory');
  assert.equal(P.host().querySelectorAll('.wk').length, 0);
  assert.equal(money(P), false, 'no figure on the page');
});

test('[S10 REAL] #753 P1: a DENIAL mid-session wipes ALL in-memory money (list, week, statement, pages), not just sessionStorage; a later failed access read shows no figure', async () => {
  const srv = server(await W0());
  const P = await page({ srv, uid: 'mgrPay1', role: 'manager' });
  await P.signIn(); await P.open();
  assert.equal(P.host().querySelectorAll('.wk').length, 1, 'premise: the manager WITH payouts.read sees the list');
  srv.uid = 'mgrNo01';   // the grant is gone: the REAL core answers as it does for a manager without payouts.read (403 no_access)
  await openFirstWeek(P);
  assert.ok(P.text().includes('No tenés acceso a Pagos'));
  const st = P.mods.pagos._pagosState;
  assert.deepEqual([st.list, st.listAt, st.week, st.stmt, st.older.length, st.adjMore.length, st.orders, st.docView, st.payee], [null, null, null, null, 0, 0, null, null, null], 'every in-memory figure is gone');
  srv.uid = 'mgrPay1'; srv.w = await WD.base({ readFail: (p) => p.startsWith('brand_members/x_pizza/') });
  P.mods.shell.goto('inicio'); await settle(20); await P.open();
  assert.ok(P.text().includes('No pudimos cargar tus pagos'));
  assert.equal(money(P), false);
});

test('[S10 REAL] #753 P2-5: a token refresh that FAILS offline (through the REAL rawCall) is «No pudimos cargar» + «Reintentar», never an endless skeleton; on a week too; each retry recovers', async () => {
  const P = await page({ srv: server(await W0()) });
  await P.signIn();
  globalThis.__pgTokenFail = true;
  await P.open();
  assert.ok(P.text().includes('No pudimos cargar tus pagos'), 'a rejected call is the load error, never a skeleton');
  assert.equal(P.host().querySelector('[aria-busy="true"]'), null, 'no skeleton left');
  globalThis.__pgTokenFail = false;
  P.btn('Reintentar').click(); await settle(80);
  assert.equal(P.host().querySelectorAll('.wk').length, 1, 'the retry reads again');
  globalThis.__pgTokenFail = true;
  await openFirstWeek(P);
  assert.ok(P.text().includes('No pudimos cargar esta semana'));
  assert.equal(P.host().querySelector('[aria-busy="true"]'), null);
  globalThis.__pgTokenFail = false;
  P.btn('Reintentar').click(); await settle(80);
  assert.ok(h3s(P.host()).includes('Resumen'));
});

test('[S10 REAL] #753 P2-3: a mixed week — one order WITH a frozen time, one WITHOUT (the real seal freezes `at: null` when the snapshot has no time) — shows BOTH rows; «Mostrando 2 de 2» is true', async () => {
  const srv = server(await W0());
  // the ONE field this cell sets: C2's frozen sale has no time (seal-core saleOf ⇒ { day: null, at: null }), so the core's own rule leaves C2
  // out of `days` and sends its row with `at: null` — the shape pagos-core getStatementOrders builds for it
  srv.shape.getStatementOrders = async (q, out) => {
    if (out.status !== 200) return out;
    const c2 = out.body.rows.find((r) => r.order_ref === 'C2'); assert.ok(c2 && c2.at !== null, 'premise: C2 is dated in the world');
    const day = PL.hnDay(c2.at);
    const days = out.body.days.map((d) => (d.day === day ? { ...d, orders: d.orders - 1, food_cents: d.food_cents - c2.food_cents } : d)).filter((d) => d.orders > 0);
    const rows = [...out.body.rows.filter((r) => r !== c2), { ...c2, at: null }];
    return { status: 200, body: { ...out.body, days, rows } };
  };
  const P = await page({ srv });
  await P.signIn(); await P.open(); await openFirstWeek(P);
  P.btn('Ver pedidos').click(); await settle(80);
  const rows = [...P.host().querySelectorAll('.od')];
  assert.equal(rows.length, 2, 'the undated order is drawn');
  assert.ok(P.text().includes('Mostrando 2 de 2'));
  const kids = [...P.host().querySelectorAll('.day, .od')].map((x) => (x.classList.contains('day') ? `day:${x.firstChild.textContent}` : 'row'));
  assert.deepEqual(kids.slice(-2), ['day:Sin fecha', 'row'], 'the undated row comes AFTER the dated groups, under its own «Sin fecha» divider');
});

test('[S10 REAL] #753 P2-4: «Ver más pedidos» clicked twice before the page answers ⇒ ONE request, the page appended ONCE («Mostrando 2 de 2», never 3 of 2)', async () => {
  const srv = server(await W0()); srv.limit.getStatementOrders = 1;   // the REAL core at a page of 1 (its own `limit`)
  const P = await page({ srv });
  await P.signIn(); await P.open(); await openFirstWeek(P);
  P.btn('Ver pedidos').click(); await settle(80);
  assert.ok(P.text().includes('Mostrando 1 de 2'), 'premise: a second page exists');
  srv.fault.getStatementOrders = 'hold';
  P.btn('Ver más pedidos').click(); await settle(10); P.btn('Ver más pedidos').click(); await settle(10);
  srv.release(); await settle(80);
  assert.equal(P.n('getStatementOrders').filter((c) => c.query && c.query.cursor).length, 1, 'one request for the cursor');
  assert.equal(P.host().querySelectorAll('.od').length, 2);
  assert.ok(P.text().includes('Mostrando 2 de 2'));
  P.host().querySelector('.back').click(); await settle(20); P.btn('Ver pedidos').click(); await settle(80);
  P.btn('Ver más pedidos').click(); await settle(80);
  assert.equal(P.host().querySelectorAll('.od').length, 2, 'the branch reopened: its second page loads again');
});

test('[S10 REAL] #753 P2-4: «Ver semanas anteriores» clicked twice ⇒ the older page once', async () => {
  const srv = server(await WD.multiweek()); srv.limit.getPagos = 1;
  const P = await page({ srv });
  await P.signIn(); await P.open();
  assert.equal(P.host().querySelectorAll('.wk').length, 1, 'premise: one week per page');
  srv.fault.getPagos = 'hold';
  P.btn('Ver semanas anteriores').click(); await settle(10); P.btn('Ver semanas anteriores').click(); await settle(10);
  srv.release(); await settle(80);
  assert.equal(P.n('getPagos').filter((c) => c.query && c.query.before_week).length, 1);
  assert.equal(P.host().querySelectorAll('.wk').length, 2);
  P.mods.shell.goto('inicio'); await settle(20); await P.open();
  assert.equal(P.host().querySelectorAll('.wk').length, 1, 'premise: the fresh list');
  P.btn('Ver semanas anteriores').click(); await settle(80);
  assert.equal(P.host().querySelectorAll('.wk').length, 2, 'a fresh list: the older page loads again');
});

test('[S10 REAL] #753 P2-4: «Ver más ajustes» clicked twice ⇒ the part page once (the first page at a page size of 1, assembled from the core\'s OWN part page)', async () => {
  const w = await WD.charge();
  const srv = server(w);
  srv.shape.getStatement = async (q, out) => {
    if (q.part || out.status !== 200) return out;
    const pg = await callIn(srv.w, 'getStatement', { ...q, part: 'adjustments', limit: '1' }, srv.uid);
    assert.equal(pg.status, 200); assert.equal(typeof pg.body.next_cursor, 'string', 'premise: a second adjustment page');
    return { status: 200, body: { ...out.body, adjustments: pg.body.rows, adjustments_next_cursor: pg.body.next_cursor } };
  };
  const P = await page({ srv });
  await P.signIn(); await P.open();
  [...P.host().querySelectorAll('.wk')].find((r) => r.querySelector('.wr').textContent === rangeOf(w.W1)).click(); await settle(80);
  const adjRows = () => [...P.host().querySelectorAll('.pgcard')].find((c) => c.querySelector('h3').firstChild.textContent === 'Ajustes').querySelectorAll('.ln').length;
  assert.equal(adjRows(), 1, 'premise: one row on the first page');
  srv.fault.getStatement = 'hold';
  P.btn('Ver más ajustes').click(); await settle(10); P.btn('Ver más ajustes').click(); await settle(10);
  srv.release(); await settle(80);
  assert.equal(P.n('getStatement').filter((c) => c.query && c.query.part === 'adjustments').length, 1);
  assert.equal(adjRows(), 2);
});

test('[S10 REAL] #753 P2-4: a page still in flight when its week is REOPENED is dropped (the fresh statement owns its pages); «Ver más ajustes» then loads it once', async () => {
  const w = await WD.charge();
  const srv = server(w);
  srv.shape.getStatement = async (q, out) => {
    if (q.part || out.status !== 200) return out;
    const pg = await callIn(srv.w, 'getStatement', { ...q, part: 'adjustments', limit: '1' }, srv.uid);
    return { status: 200, body: { ...out.body, adjustments: pg.body.rows, adjustments_next_cursor: pg.body.next_cursor } };
  };
  const P = await page({ srv });
  await P.signIn(); await P.open();
  const openW1 = async () => { [...P.host().querySelectorAll('.wk')].find((r) => r.querySelector('.wr').textContent === rangeOf(w.W1)).click(); await settle(80); };
  const adjRows = () => [...P.host().querySelectorAll('.pgcard')].find((c) => c.querySelector('h3').firstChild.textContent === 'Ajustes').querySelectorAll('.ln').length;
  await openW1();
  srv.fault.getStatement = 'hold';
  P.btn('Ver más ajustes').click(); await settle(10);
  P.host().querySelector('.back').click(); await settle(20); await openW1();
  assert.equal(adjRows(), 1, 'premise: the reopened week shows its first page');
  srv.release(); await settle(80);
  assert.equal(adjRows(), 1, 'the late page of the old view is dropped');
  P.btn('Ver más ajustes').click(); await settle(80);
  assert.equal(adjRows(), 2);
});

// ── Codex #754 (round 2) ─────────────────────────────────────────────────────────────────────────────────────────────────
test('[S10 REAL] #754 P2-1: the list refresh still in flight when access is DENIED answers late with a success ⇒ dropped: zero money, no throw', async () => {
  const w0 = await W0();
  const real = await callIn(w0, 'getPagos', { payee_id: PAYEE }, 'mgrPay1');
  const srv = server(w0);
  const P = await page({ srv, uid: 'mgrPay1', role: 'manager', cache: { at: Date.now(), body: real.body } });
  const errs = []; const onErr = (e) => errs.push(e); process.on('unhandledRejection', onErr);
  try {
    await P.signIn();
    srv.fault.getPagos = 'hold';
    await P.open();
    assert.equal(P.host().querySelectorAll('.wk').length, 1, 'premise: the cached list is painted while its refresh is pending');
    srv.uid = 'mgrNo01';   // the grant is gone: the REAL core answers 403 no_access
    await openFirstWeek(P);
    assert.ok(P.text().includes('No tenés acceso a Pagos'), 'premise: the denial');
    srv.uid = 'mgrPay1';   // the held refresh now completes with a 200
    srv.release(); await settle(80);
    const st = P.mods.pagos._pagosState;
    assert.deepEqual([st.list, st.listAt], [null, null], 'the late success of a request from before the denial is dropped');
    assert.ok(P.text().includes('No tenés acceso a Pagos'));
    assert.equal(money(P), false);
    assert.deepEqual(errs, [], 'no throw');
  } finally { process.off('unhandledRejection', onErr); }
});

test('[S10 REAL] #754 P2-2: a page request ABANDONED by leaving Pagos never keeps its lock: back, a failed list refresh, then the same «Ver semanas anteriores» asks again', async () => {
  const srv = server(await WD.multiweek()); srv.limit.getPagos = 1;
  const P = await page({ srv });
  await P.signIn(); await P.open();
  assert.equal(P.host().querySelectorAll('.wk').length, 1, 'premise: one week per page');
  srv.fault.getPagos = 'hold';
  P.btn('Ver semanas anteriores').click(); await settle(10);
  P.mods.shell.goto('inicio'); await settle(20);   // abandoned
  srv.release(); await settle(40);
  srv.fault.getPagos = 'fail';                     // back: access says yes, the list refresh fails (7b: the list stays, stale)
  await P.open();
  assert.equal(P.host().querySelectorAll('.wk').length, 1, 'premise: the kept list, nothing appended by the abandoned request');
  P.btn('Ver semanas anteriores').click(); await settle(80);
  assert.equal(P.n('getPagos').filter((c) => c.query && c.query.before_week).length, 2, 'the same cursor is requested again');
  assert.equal(P.host().querySelectorAll('.wk').length, 2, 'the older page is drawn');
});

test('[S10 REAL] #754 P2-2: a list reload in the SAME generation (the stale «Reintentar») frees the older-page lock: the same «Ver semanas anteriores» loads again', async () => {
  const srv = server(await WD.multiweek()); srv.limit.getPagos = 1;
  const P = await page({ srv });
  await P.signIn(); await P.open();                 // fills the cache
  P.mods.shell.goto('inicio'); await settle(20);
  srv.fault.getPagos = 'fail';
  await P.open();
  assert.ok(P.text().includes('Reintentar'), 'premise: the cached list is stale with «Reintentar»');
  delete srv.fault.getPagos;
  P.btn('Ver semanas anteriores').click(); await settle(80);
  assert.equal(P.host().querySelectorAll('.wk').length, 2, 'premise: the older page is drawn');
  P.btn('Reintentar').click(); await settle(80);
  assert.equal(P.host().querySelectorAll('.wk').length, 1, 'premise: the reloaded list starts again at one page');
  P.btn('Ver semanas anteriores').click(); await settle(80);
  assert.equal(P.host().querySelectorAll('.wk').length, 2, 'after a same-generation reload the older page loads again');
});

// ── Codex #753 P2-2 (OWNER 12-08: one company per brand; 0 ⇒ no access, 1 ⇒ bind, 2+ ⇒ fail-closed) ─────────────────────────────
const payeesAsked = (P) => [...new Set([...P.n('getPagos'), ...P.n('getStatement')].map((c) => c.query.payee_id))];
test('[REAL cf9c820b6] P2-2: the brand\'s ONE payee is bound — «Pagos de {razón social}» under the title; every read is that payee\'s', async () => {
  const P = await page({ srv: server(await W0()) });
  await P.signIn(); await P.open();
  assert.equal(P.host().querySelector('.pyline').textContent, 'Pagos de Pizzas del Valle S. de R.L.', 'the «Pagos de …» line');
  assert.equal(P.host().querySelector('.pyline b').textContent, 'Pizzas del Valle S. de R.L.');
  assert.deepEqual(payeesAsked(P), [PAYEE]);
});

test('[REAL cf9c820b6] P2-2: two payees, one per brand — the SECOND listed is bound for its brand (never payees[0]); the other brand binds the other', async () => {
  const w = await WD.twoPayees();
  const X = await page({ srv: server(w) });
  await X.signIn(); await X.open();
  assert.deepEqual(payeesAsked(X), [PAYEE], 'x_pizza ⇒ p_xpizza, listed second');
  assert.equal(X.host().querySelector('.pyline b').textContent, 'Pizzas del Valle S. de R.L.');
  const T = await page({ srv: server(w), brand: 'tb' });
  await T.signIn(); await T.open();
  assert.deepEqual(payeesAsked(T), ['p_other'], 'tb ⇒ p_other');
  assert.equal(T.host().querySelector('.pyline'), null, 'no razón social ⇒ no line (null draws nothing)');
});

test('[REAL cf9c820b6] P2-2: NO payee holds the brand ⇒ «No tenés acceso a Pagos», zero money, no read — even with a cached list for another payee', async () => {
  const w0 = await W0();
  const real = await callIn(w0, 'getPagos', { payee_id: PAYEE }, 'ownerX1');
  const P = await page({ srv: server(w0), brand: 'tb', cache: { at: Date.now(), body: real.body } });
  await P.signIn(); await P.open();
  assert.ok(P.text().includes('No tenés acceso a Pagos'));
  assert.equal(money(P), false);
  assert.deepEqual(payeesAsked(P), []);
});

test('[REAL cf9c820b6] P2-2: TWO payees hold the brand ⇒ FAIL-CLOSED: the no-access screen, zero money, no read, never the first match', async () => {
  const w = await WD.moved();
  for (const [uid, role] of [['ownerX1', 'owner'], ['mgrPay1', 'manager']]) {
    const real = await callIn(w, 'getPagos', { payee_id: PAYEE }, uid);
    const P = await page({ srv: server(w), uid, role, cache: { at: Date.now(), body: real.body } });
    await P.signIn(); await P.open();
    assert.ok(P.text().includes('No tenés acceso a Pagos'), `${uid}: fail-closed`);
    assert.equal(money(P), false, `${uid}: zero money (the cached list is never painted)`);
    assert.deepEqual(payeesAsked(P), [], `${uid}: no Pagos read`);
  }
});

// ── Codex #758: the shell can apply another brand IN PLACE (deferred discovery under unsaved work: no reload, no remount) ─────────
const holdReload = (P) => P.mods.shell._shellState.dirty.add('c758');   // unsaved work: the shell's reload is deferred
const letReload = (P) => { const S = P.mods.shell._shellState; S.dirty.delete('c758'); if (S.waitTimer) { globalThis.clearInterval(S.waitTimer); S.waitTimer = null; } };
const A_FIG = (P) => P.host().querySelector('.fig[data-k="proximo"] .fn');
test('[REAL cf9c820b6] #758: the SAME mounted page — the shell drops brand A in place for B ⇒ zero A money at once, then B\'s payee is bound and read', async () => {
  const w = await WD.twoPayees();
  const srv = server(w);
  const disc = { cached: 'both' };
  const P = await page({ srv, discover: disc });
  await P.signIn(); await P.open();
  assert.equal(P.host().querySelector('.pyline b').textContent, 'Pizzas del Valle S. de R.L.', 'premise: A (x_pizza) is bound');
  assert.ok(money(P) && A_FIG(P), 'premise: A\'s money is drawn');
  holdReload(P);
  srv.fault.pagosAccess = 'hold';
  disc.release('tb'); await settle(60);
  try {
    assert.equal(P.mods.shell._shellState.sel.brand_id, 'tb', 'premise: the shell applied B in place');
    assert.ok(P.reg().mounted, 'premise: Pagos was never remounted');
    assert.equal(money(P), false, 'zero A money under B\'s shell');
    assert.equal(P.host().querySelector('.pyline'), null, 'A\'s company line is gone');
    srv.release(); await settle(80);
    assert.equal(P.n('getPagos').at(-1).query.payee_id, 'p_other', 'B\'s payee is read');
    assert.ok(!P.text().includes('Pizzas del Valle'), 'nothing of A');
  } finally { letReload(P); }
});

test('[REAL cf9c820b6] #758: leave Pagos on A, the shell moves to B in place, come back ⇒ B\'s list fails ⇒ «No pudimos cargar», never A\'s money', async () => {
  const w = await WD.twoPayees();
  const srv = server(w);
  const disc = { cached: 'both' };
  const P = await page({ srv, discover: disc });
  await P.signIn(); await P.open();
  assert.ok(money(P), 'premise: A\'s money is drawn');
  P.mods.shell.goto('menu'); await settle(20);
  assert.equal(P.reg().mounted, false, 'premise: Pagos left');
  holdReload(P);
  disc.release('tb'); await settle(60);
  try {
    assert.equal(P.mods.shell._shellState.sel.brand_id, 'tb', 'premise: the shell applied B in place');
    srv.fault.getPagos = 'fail';
    await P.open();
    assert.equal(P.n('getPagos').at(-1).query.payee_id, 'p_other', 'premise: B\'s list was asked');
    assert.equal(money(P), false, 'B\'s failed list never paints A\'s');
    assert.ok(!P.text().includes('Pizzas del Valle'), 'nothing of A');
    assert.ok(P.text().includes('Reintentar'), 'B\'s own error state');
  } finally { letReload(P); }
});

test('[REAL cf9c820b6] #758: A\'s list still in flight when B binds ⇒ its late answer is dropped — never drawn, never cached under B\'s payee', async () => {
  const w = await WD.twoPayees();
  const srv = server(w);
  const disc = { cached: 'both' };
  const P = await page({ srv, discover: disc });
  srv.fault.getPagos = 'hold';
  await P.signIn(); await P.open();
  const lateA = srv.release;
  assert.equal(P.n('getPagos').at(-1).query.payee_id, PAYEE, 'premise: A\'s list is in flight');
  holdReload(P);
  disc.release('tb'); await settle(80);
  try {
    assert.equal(P.n('getPagos').at(-1).query.payee_id, 'p_other', 'premise: B is bound and read');
    lateA(); await settle(60);
    assert.ok(!P.text().includes('Pizzas del Valle'), 'the late A answer is dropped');
    assert.ok(!(P.w.sessionStorage.getItem('pagos:ownerX1:p_other') || '').includes('Pizzas del Valle'), 'never cached under B\'s payee');
  } finally { letReload(P); }
});

// ── the refund split (OWNER 12-08; 3a 1cb32bbd9) ────────────────────────────────────────────────────────────────────────────────
const cardNamed = (P, t) => [...P.host().querySelectorAll('.pgcard')].find((c) => c.querySelector('h3') && c.querySelector('h3').firstChild.textContent === t);
const lnRows = (c) => [...c.querySelectorAll('.ln')].map((r) => [r.querySelector('.lk').firstChild.textContent, r.querySelector('.lv').textContent]);
const cents = (v) => { const m = /^([−+-])?L ([\d,]+)\.(\d\d)$/.exec(v); assert.ok(m, `money text ${v}`); return (m[1] === '−' || m[1] === '-' ? -1 : 1) * (Number(m[2].replace(/,/g, '')) * 100 + Number(m[3])); };
test('[REAL 1cb32bbd9] frame 2, a REFUND-ONLY week: Resumen shows the refund ONCE as «Reembolsos a clientes», no sale; the branch row has no «Ver pedidos»; the «Ajustes» header is the sum of its rows', async () => {
  const w = await WD.charge();
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open(); await openFirstWeek(P);
  const rs = lnRows(cardNamed(P, 'Resumen'));
  assert.deepEqual(rs.map((r) => r[0]), ['Ventas de comida', `Comisión Sherpa 10${NB}%`, `ISV 15${NB}% sobre comisión`, 'Reembolsos a clientes', 'Ajustes', 'Total a pagar']);
  assert.deepEqual([rs[0][1], rs[3][1], rs[4][1], rs[5][1]], [`L${NB}0.00`, `−L${NB}300.00`, `+L${NB}34.50`, `−L${NB}265.50`]);
  assert.equal(rs.slice(0, -1).reduce((a, r) => a + cents(r[1]), 0), cents(rs.at(-1)[1]), 'the Resumen lines add up to the total');
  const br = cardNamed(P, 'Por sucursal');
  assert.ok(br.textContent.includes(`0${NB}pedidos`), 'true: no sales at that branch');
  assert.equal(P.btn('Ver pedidos', br), undefined, 'no link to an empty list');
  const aj = cardNamed(P, 'Ajustes');
  const vals = [...aj.querySelectorAll('.lv')].map((v) => cents(v.textContent));
  assert.equal(vals.filter((v) => v === -30000).length, 1, 'the refund once, under Ajustes');
  assert.equal(cents(aj.querySelector('h3 .pghint').textContent), vals.reduce((a, v) => a + v, 0), 'the header = the sum of its rows');
});

test('[REAL 1cb32bbd9] frame 2/3, a MIXED week: «Ventas de comida» is the sale; «Ver pedidos» lists the sold order only — the refund-only order is absent', async () => {
  const w = await WD.charge({ mixed: true });
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open(); await openFirstWeek(P);
  const rs = lnRows(cardNamed(P, 'Resumen'));
  assert.deepEqual(rs[0], ['Ventas de comida', `L${NB}300.00`]);
  assert.equal(rs.slice(0, -1).reduce((a, r) => a + cents(r[1]), 0), cents(rs.at(-1)[1]));
  P.btn('Ver pedidos').click(); await settle(80);
  const rows = [...P.host().querySelectorAll('.od')];
  assert.equal(rows.length, 1, 'one sold order');
  const h1No = (await w.call('getPagosOrder', { payee_id: WD.PAYEE, week_id: w.W1, order_ref: 'H1' }, 'ownerX1')).body.order_no;
  assert.ok(Number.isSafeInteger(h1No), 'premise: H1 has a number');
  assert.ok(!rows.some((r) => r.textContent.includes(`#${h1No}`)), 'the refund-only order is not in the orders list');
});

test('[REAL 1cb32bbd9] Codex #764: an OLDER statement shape (no refund split fields; deploy order / rollback) ⇒ «No pudimos cargar esta semana» + Reintentar, ZERO money painted; the current shape then paints', async () => {
  const w = await WD.charge();
  const srv = server(w);
  srv.shape.getStatement = async (q, out) => {
    if (q.part || out.status !== 200) return out;
    const { refunds_cents: _r, other_adjustments_cents: _o, ...old } = out.body.summary;
    return { status: 200, body: { ...out.body, summary: old } };
  };
  const P = await page({ srv });
  await P.signIn(); await P.open(); await openFirstWeek(P);
  assert.ok(P.text().includes('No pudimos cargar esta semana'), 'the existing load-error copy');
  assert.ok(P.btn('Reintentar'), 'Reintentar');
  assert.equal(money(P), false, 'zero money painted from an unverifiable shape');
  delete srv.shape.getStatement;
  P.btn('Reintentar').click(); await settle(80);
  assert.ok(cardNamed(P, 'Resumen'), 'the current shape paints the statement');
});

// ══ U2 «Disputar cargo» (MK-6 GRkz4aKa + crop Y6s2oRht) — frames 1, 2, 3, 4a–c, 6 over the REAL S10 dispute cores ══════════════
const weekOf1 = async (P, w) => { [...P.host().querySelectorAll('.wk')].find((r) => r.querySelector('.wr').textContent === rangeOf(w.W1)).click(); await settle(80); };
const L300 = `L${NB}300.00`;
const when = (ms) => `${PL.dayDate(ms)}, ${PL.at12(ms)}`;
const noOf = async (w) => (await w.call('getStatement', { payee_id: WD.PAYEE, week_id: w.W1 }, 'ownerX1')).body.adjustments.find((a) => a.charge).order_no;   // the world's own number
const mineOf = async (w) => (await w.call('getDisputeMine', { payee_id: WD.PAYEE, week_id: w.W1, charge_id: w.chargeId }, 'ownerX1')).body;
// OWNER 12-08 (option A): a refund-only order is in no week's orders list (refund split), so frame 6 in the refund week is reached from
// the statement's «Ajustes» refund row — «Ver pedido»
const refundRow = (P) => [...cardNamed(P, 'Ajustes').querySelectorAll('.ln')].find((r) => r.querySelector('.lk').firstChild.textContent.startsWith('Reembolso al cliente'));
async function toOrder(P, w) {   // frame 1 → frame 6: the refund row's «Ver pedido»
  await weekOf1(P, w); P.btn('Ver pedido', refundRow(P)).click(); await settle(80);
}
async function toForm(P, w) { await weekOf1(P, w); P.btn('Disputar cargo').click(); await settle(60); }
const radio = (P, text) => [...P.host().querySelectorAll('label.choice')].find((l) => l.textContent === text).querySelector('input');
const pick = async (P, text) => { const r = radio(P, text); r.checked = true; r.dispatchEvent(new P.w.Event('change', { bubbles: true })); await settle(10); };
const typeNote = async (P, v) => { const t = P.host().querySelector('textarea'); t.value = v; t.dispatchEvent(new P.w.Event('input', { bubbles: true })); await settle(10); };
const choose = async (P, file) => { const i = P.host().querySelector('input[type=file]'); Object.defineProperty(i, 'files', { value: [file], configurable: true }); i.dispatchEvent(new P.w.Event('change', { bubbles: true })); await settle(10); };
const fileOf = (P, type, size) => new P.w.File([new Uint8Array(size)], 'f', { type });
// #761: a REAL image — its magic bytes (photos/sniff.js) then padding — so the REAL bind accepts it
const MAGIC = { 'image/png': [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], 'image/jpeg': [0xFF, 0xD8, 0xFF] };
const imgOf = (P, type, size, name) => { const b = new Uint8Array(size); b.set(MAGIC[type]); return new P.w.File([b], name, { type }); };
const send = () => lastPage.btn('Enviar disputa');

test('[S10 REAL] U2 frame 6 (the REFUND week): the refund row\'s «Ver pedido» opens the Pagos order detail (getPagosOrder) — «Pedido #N», NO «Total de comida» (the refund is not food: advisor 12-08), the refund row with MK-6\'s line + «Disputar cargo», «Detalle» = Pago only (Entregado waits for G2)', async () => {
  const w = await WD.charge();
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open(); await toOrder(P, w);
  assert.deepEqual(P.n('getPagosOrder').map((c) => [c.query.week_id, c.query.order_ref]), [[w.W1, 'H1']]);
  assert.equal(P.host().querySelector('h1').textContent, `Pedido${NB}#${await noOf(w)}`);
  const t = P.text();
  const body = (await w.call('getPagosOrder', { payee_id: WD.PAYEE, week_id: w.W1, order_ref: 'H1' }, 'ownerX1')).body;
  assert.equal(body.food_cents, 0, 'premise (refund split, 3a 1cb32bbd9): in the refund week the REAL food_cents is the sale food = 0; the refund is in «Ajustes»');
  assert.ok(!t.includes('Total de comida'), 'no sale this week ⇒ no food line');
  assert.ok(!t.includes('Total del pedido'), 'never food under «Total del pedido» (G4)');
  const row = [...P.host().querySelectorAll('.ln')].find((r) => r.textContent.startsWith('Reembolso al cliente'));
  assert.ok(row.querySelector('.ls').textContent.startsWith(`Cargado en tu semana ${rangeOf(w.W1)} · Podés disputar hasta el `));
  assert.ok(P.btn('Disputar cargo', row));
  assert.ok(t.includes('Tarjeta en la app'), 'Detalle: Pago');
  assert.ok(!t.includes('Entregado'), 'G2: this world has no delivered timeline ⇒ delivered_at null ⇒ no «Entregado»');
  assert.ok(!t.includes('Recibido') && !t.includes('Listo en cocina'), 'Q-A: Detalle shows ONLY Pago + Entregado');
});

test('[S10 REAL] U2 frame 2: the form — reasons (none chosen), «Enviar disputa» disabled until one is; the standard explanation; the order card (no free text from anyone)', async () => {
  const w = await WD.charge();
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open(); await toForm(P, w);
  assert.equal(P.host().querySelector('h1').textContent, 'Disputar cargo');
  const no = await noOf(w);
  assert.equal(P.host().querySelector('.lede').textContent, `Reembolso al cliente · Pedido${NB}#${no} · −${L300}`);
  assert.deepEqual([...P.host().querySelectorAll('label.choice')].map((l) => l.textContent), ['El pedido se entregó completo', 'El cliente recibió lo que pidió', 'Otro']);
  assert.equal([...P.host().querySelectorAll('label.choice input')].some((i) => i.checked), false, 'none pre-selected');
  assert.equal(send().disabled, true);
  await pick(P, 'El pedido se entregó completo');
  assert.equal(send().disabled, false);
  const t = P.text();
  for (const l of ['Sherpa revisa y responde en 48 horas con el motivo de la decisión.', 'Si no hay respuesta en 48 horas, la disputa se resuelve a tu favor.', 'Si ganás, se acredita en tu próximo estado de cuenta.']) assert.ok(t.includes(l), l);
  assert.ok(t.includes('JPG o PNG') && t.includes('Agregar una foto'));
  const card = [...P.host().querySelectorAll('.pgcard')].find((c) => c.querySelector('h3') && c.querySelector('h3').textContent === 'El pedido');
  assert.ok(card.textContent.includes(`#${no}`) && card.textContent.includes('X. Pizza') && card.textContent.includes(L300), 'Pedido, Sucursal, Reembolsado');
  assert.ok(card.textContent.includes('Sin foto de entrega (aún no disponible)'));
  const total = (await w.call('getPagosOrder', { payee_id: WD.PAYEE, week_id: w.W1, order_ref: 'H1' }, 'ownerX1')).body.total_cents;
  assert.ok(card.textContent.includes('Total del pedido') && card.textContent.includes(`L${NB}${(total / 100).toFixed(2)}`), 'G4 served: the frozen order total');
  assert.ok(!card.textContent.includes('Entregado') && !card.textContent.includes('Motivo del cliente'), 'G2/G1: no timeline, no ticket in this world ⇒ not drawn');
  assert.deepEqual(P.n('getPagosOrder').map((c) => [c.query.week_id, c.query.order_ref]), [[w.W1, 'H1']], 'the card reads getPagosOrder ONCE');
});

test('[S10 REAL] U2 frame 2 review-bound (no delivery stamp): the two-line explanation, no 48-hour promise', async () => {
  const w = await WD.charge({ stamp: false });
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open(); await toForm(P, w);
  const t = P.text();
  assert.ok(t.includes('Sherpa revisa la entrega de este pedido; te avisamos la decisión.'));
  assert.ok(!t.includes('48 horas'));
});

test('[S10 REAL] U2 «Otro»: the note is required — «Nota» loses «opcional», «Enviar disputa» waits for text', async () => {
  const w = await WD.charge();
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open(); await toForm(P, w);
  await pick(P, 'Otro');
  assert.equal(send().disabled, true);
  assert.ok(!P.host().querySelector('.lbl.note').textContent.includes('opcional'));
  await typeNote(P, '  ');
  assert.equal(send().disabled, true, 'blank is not a note');
  await typeNote(P, 'Salió completo.');
  assert.equal(send().disabled, false);
  assert.equal(P.host().querySelector('textarea').maxLength, 500);
});

test('[S10 REAL] U2 submit: the REAL open with exactly the form\'s body ⇒ frame 3 «En revisión» + «Respuesta antes del {decide_by}» + what you sent; back to the week: the row is chip-only now', async () => {
  const w = await WD.charge();
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open(); await toForm(P, w);
  await pick(P, 'Otro'); await typeNote(P, ' Salió completo. ');
  const b = send(); b.click(); b.click(); await settle(120);   // the SAME node twice: a second queued click reaches the handler, not the redrawn button
  assert.equal(P.n('openDispute').length, 1, 'one open for a double click');
  assert.deepEqual(P.n('openDispute')[0].body, { payee_id: WD.PAYEE, week_id: w.W1, charge_id: w.chargeId, reason_code: 'other', note: 'Salió completo.' });
  const m = await mineOf(w);
  assert.equal(P.host().querySelector('h1').textContent, `Disputa · Pedido${NB}#${await noOf(w)}`);
  assert.equal(P.host().querySelector('.lede').textContent, `Reembolso al cliente · −${L300} · Semana ${rangeOf(w.W1)}`);
  const t = P.text();
  assert.ok(t.includes('En revisión') && t.includes(`Respuesta antes del ${when(m.decide_by)}`));
  assert.ok(t.includes('Lo que enviaste') && t.includes('«Salió completo.»') && t.includes(`Enviada el ${when(m.opened_at)}`));
  assert.ok(t.includes(`Enviada el ${when(m.opened_at)} por el dueño`), 'G3 served: the owner sent it');
  P.host().querySelector('.back').click(); await settle(80);
  assert.equal(P.host().querySelector('h1').textContent, `Semana ${rangeOf(w.W1)}`);
  assert.equal(P.host().querySelector('.acts .chip').textContent, 'En revisión');
  assert.equal(P.btn('Disputar cargo'), undefined);
});

test('[S10 REAL] U2 photo: start (the REAL disputePhotoStart) ⇒ the signed PUT to its disputes/ URL with its headers ⇒ the open names the upload', async () => {
  const w = await WD.charge();
  const srv = server(w);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await toForm(P, w);
  await pick(P, 'El pedido se entregó completo');
  await choose(P, imgOf(P, 'image/png', 1200, 'pedido.png'));
  send().click(); await settle(200);
  const st = P.n('disputePhotoStart');
  assert.equal(st.length, 1);
  assert.deepEqual([st[0].body.contentType, st[0].body.bytes], ['image/png', 1200]);
  assert.match(st[0].body.op_id, /^[A-Za-z0-9_-]{8,64}$/);
  assert.equal(srv.puts.length, 1);
  assert.match(srv.puts[0].url, new RegExp(`^https://storage\\.googleapis\\.com/${WD.BUCKET.replace(/\./g, '\\.')}/disputes/`));
  assert.equal(srv.puts[0].headers['x-goog-if-generation-match'], '0', 'every signed header is sent');
  assert.equal(srv.puts[0].size, 1200);
  const op = P.n('openDispute');
  assert.equal(op.length, 1); assert.equal(typeof op[0].body.photo_upload_id, 'string');
  // #761-3: the REAL bind read the stored bytes ⇒ getDisputeMine answers mine.photo ⇒ «Lo que enviaste» shows its thumbnail (MK-6)
  const mine = P.n('getDisputeMine'); assert.ok(mine.length >= 1, 'premise: the detail was read');
  const sent = [...P.host().querySelectorAll('.pgcard')].find((c) => c.querySelector('h3') && c.querySelector('h3').textContent === 'Lo que enviaste');
  assert.ok(sent, 'premise: «Lo que enviaste»');
  const img = sent.querySelector('img.dthumb');
  assert.ok(img, 'the sent photo is drawn in «Lo que enviaste»');
  assert.match(img.getAttribute('src'), new RegExp(`^https://storage\\.googleapis\\.com/${WD.BUCKET.replace(/\./g, '\\.')}/disputes/[^?]+\\?X-Goog-Signature=get$`), 'the REAL signed thumb');
  assert.equal(img.getAttribute('alt'), 'Foto adjunta');
});

test('[S10 REAL] U2 photo picked: a type or size the server refuses is refused on pick, with MK-6 words (never looser, never stricter)', async () => {
  const w = await WD.charge();
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open(); await toForm(P, w);
  await pick(P, 'El pedido se entregó completo');
  await choose(P, fileOf(P, 'image/gif', 10));
  assert.ok(P.text().includes('La foto tiene que ser JPG o PNG.'));
  assert.equal(send().disabled, true);
  assert.ok(P.btn('Quitar'), '#761-5: a refused pick offers «Quitar»');
  P.btn('Quitar').click(); await settle(10);   // #761-5: the rejected pick is cleared with the existing «Quitar»
  await choose(P, fileOf(P, 'image/webp', 10));
  assert.ok(!P.text().includes('La foto tiene que ser'), 'webp: accepted silently, as the server does');
  assert.equal(send().disabled, false);
  P.btn('Quitar').click(); await settle(10);
  assert.equal(P.host().querySelector('.phname'), null, 'removed');
});

test('[S10 REAL] U2 the photo PUT fails: «No pudimos subir la foto» — nothing is opened without the chosen photo; retry sends again', async () => {
  const w = await WD.charge();
  const srv = server(w); srv.put = 'fail';
  const P = await page({ srv });
  await P.signIn(); await P.open(); await toForm(P, w);
  await pick(P, 'El pedido se entregó completo');
  await choose(P, fileOf(P, 'image/jpeg', 50));
  send().click(); await settle(150);
  assert.ok(P.text().includes('No pudimos subir la foto') && P.text().includes('Intentá de nuevo o enviá la disputa sin foto.'));
  assert.equal(P.n('openDispute').length, 0);
  srv.put = 'ok';
  send().click(); await settle(150);
  assert.equal(P.n('openDispute').length, 1);
  assert.equal(P.n('disputePhotoStart').length, 2, 'a new upload per attempt');
});

test('[S10 REAL] U2 the open fails in transport: «No pudimos enviar tu disputa», the form keeps what was typed', async () => {
  const w = await WD.charge();
  const srv = server(w);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await toForm(P, w);
  await pick(P, 'Otro'); await typeNote(P, 'Salió completo.');
  srv.fault.openDispute = 'fail';
  send().click(); await settle(100);
  assert.ok(P.text().includes('No pudimos enviar tu disputa') && P.text().includes('Revisá tu conexión e intentá de nuevo.'));
  assert.equal(P.host().querySelector('textarea').value, 'Salió completo.');
  assert.equal(radio(P, 'Otro').checked, true);
});

test('[S10 REAL] U2 the window closes while the form is open: the REAL 409 ⇒ «El plazo para disputar este cargo venció.»', async () => {
  const w = await WD.charge();
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open(); await toForm(P, w);
  await pick(P, 'El pedido se entregó completo');
  const until = (await w.call('getStatement', { payee_id: WD.PAYEE, week_id: w.W1 }, 'ownerX1')).body.adjustments.find((a) => a.charge).charge.disputable_until;
  w.c.t = until + 1;
  send().click(); await settle(100);
  assert.ok(P.text().includes('El plazo para disputar este cargo venció.'));
});

test('[S10 REAL] U2 disputed meanwhile (another tab): the REAL 409 already_disputed ⇒ that dispute\'s detail, no message', async () => {
  const w = await WD.charge();
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open(); await toForm(P, w);
  await w.open();
  await pick(P, 'Otro'); await typeNote(P, 'x');
  send().click(); await settle(120);
  assert.equal(P.host().querySelector('h1').textContent, `Disputa · Pedido${NB}#${await noOf(w)}`);
  assert.ok(P.text().includes('El pedido se entregó completo'), 'the dispute that exists (the other tab\'s reason)');
});

test('[S10 REAL] U2 rate limited (429): «Hiciste muchos intentos seguidos. Probá de nuevo en unos minutos.»', async () => {
  const w = await WD.charge();
  const srv = server(w);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await toForm(P, w);
  await pick(P, 'El pedido se entregó completo');
  srv.fault.openDispute = { status: 429, body: { error: 'rate_limited' } };
  send().click(); await settle(100);
  assert.ok(P.text().includes('Hiciste muchos intentos seguidos. Probá de nuevo en unos minutos.'));
});

test('[S10 REAL] U2 frames 4a–c from frame 6\'s «Ver disputa»: Ganada / No aprobada / Vencida — the chip, the card, the decision\'s fixed sentence, the evidence list (never the admin note)', async () => {
  for (const [kind, chipText, title, sentence] of [
    ['won', 'Ganada', 'Se acredita en tu próximo estado de cuenta', 'La evidencia del pedido respalda tu disputa.'],
    ['lost', 'No aprobada', `El cargo de ${L300} se mantiene`, 'Se confirmó que faltó un producto en el pedido.'],
    ['sla', 'Vencida: ganada por el restaurante', 'Se acredita en tu próximo estado de cuenta', 'Pasaron 48 horas sin una decisión de Sherpa, así que la disputa se resolvió a tu favor.']]) {
    const w = await WD.charge(); const id = await w.open();
    if (kind === 'won') await w.decide(id, 'won', 'evidence_supports_restaurant');
    if (kind === 'lost') await w.decide(id, 'lost', 'missing_item_confirmed');
    if (kind === 'sla') await w.worker((await mineOf(w)).decide_by + 6 * 60000);
    const P = await page({ srv: server(w) });
    await P.signIn(); await P.open(); await toOrder(P, w);
    P.btn('Ver disputa').click(); await settle(100);
    const t = P.text();
    assert.equal(P.host().querySelector('.top .chip').textContent, chipText, kind);
    assert.ok(t.includes(title) && t.includes(sentence), `${kind}: card + sentence`);
    assert.equal(t.includes('Evidencia revisada'), kind !== 'sla', `${kind}: the evidence list only for a Sherpa decision`);
    if (kind === 'sla') assert.ok(t.includes(`Automática · ${when((await mineOf(w)).decide_by)}`));
    else assert.ok(t.includes(`Sherpa · ${when((await mineOf(w)).decided_at)}`));
  }
});

test('[S10 REAL] U2 the dispute detail fails to load: «No pudimos cargar la disputa» + Reintentar recovers', async () => {
  const w = await WD.charge(); await w.open();
  const srv = server(w);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await toOrder(P, w);
  srv.fault.getDisputeMine = 'fail';
  P.btn('Ver disputa').click(); await settle(80);
  assert.ok(P.text().includes('No pudimos cargar la disputa') && P.text().includes('Revisá tu conexión e intentá de nuevo.'));
  P.btn('Reintentar').click(); await settle(80);
  assert.ok(P.text().includes('Lo que enviaste'));
});

test('[S10 REAL] U2 the order detail fails to load: «No pudimos cargar el pedido» + Reintentar recovers', async () => {
  const w = await WD.charge();
  const srv = server(w);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await weekOf1(P, w);
  srv.fault.getPagosOrder = 'fail';
  P.btn('Ver pedido', refundRow(P)).click(); await settle(80);
  assert.ok(P.text().includes('No pudimos cargar el pedido'));
  P.btn('Reintentar').click(); await settle(80);
  assert.ok(h3s(P.host()).includes('Ajustes') && P.btn('Disputar cargo'), 'the refund week\'s order, loaded');
});

test('[S10 REAL] U2 access lost while sending: the REAL 403 ⇒ the access check ⇒ «No tenés acceso a Pagos», zero money', async () => {
  const w = await WD.charge();
  const srv = server(w);
  const P = await page({ srv, uid: 'mgrPay1', role: 'manager' });
  await P.signIn(); await P.open(); await toForm(P, w);
  await pick(P, 'El pedido se entregó completo');
  srv.uid = 'mgrNo01';
  send().click(); await settle(150);
  assert.ok(P.text().includes('No tenés acceso a Pagos'));
  assert.equal(money(P), false);
});

test('[S10 REAL] U2 frame 6 (the SALE week): «Total de comida» = the order\'s own food_cents (> 0); no «Ajustes» card when the order has none', async () => {
  const w = await WD.charge();
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open();
  const sale = [...P.host().querySelectorAll('.wk')].find((r) => r.querySelector('.wr').textContent !== rangeOf(w.W1));
  assert.ok(sale, 'premise: the sale week is listed');
  sale.click(); await settle(80);
  P.btn('Ver pedidos').click(); await settle(80);
  P.host().querySelector('.od').click(); await settle(80);
  const food = [...P.host().querySelectorAll('.ln')].find((r) => r.querySelector('.lk').firstChild.textContent === 'Total de comida');
  assert.ok(food, '«Total de comida»');
  assert.equal(food.querySelector('.lv').textContent, L300);
  assert.ok(!h3s(P.host()).includes('Ajustes'), 'no adjustments ⇒ no card');
});

// ── Codex #761 ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const sendBusy = async (P) => { send().click(); await settle(40); };
test('[S10 REAL] #761-1: the chosen photo is FROZEN for the attempt — «Quitar» is off while sending, the PUT carries the file that was chosen', async () => {
  const w = await WD.charge();
  const srv = server(w);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await toForm(P, w);
  await pick(P, 'El pedido se entregó completo');
  await choose(P, imgOf(P, 'image/jpeg', 900, 'a.jpg'));
  srv.fault.disputePhotoStart = 'hold';
  await sendBusy(P);
  assert.equal(P.btn('Quitar').disabled, true, '«Quitar» is off while the attempt runs');
  P.btn('Quitar').click(); await settle(10);
  const inp = P.host().querySelector('input[type=file]');
  if (inp) await choose(P, imgOf(P, 'image/png', 700, 'b.png'));   // what Codex did: swap the JPEG for a PNG mid-attempt
  assert.equal(P.host().querySelector('.phname').textContent, 'a.jpg', 'the chosen photo stays while sending');
  srv.release(); await settle(250);
  assert.deepEqual(srv.puts.map((p) => [p.name, p.type, p.size]), [['a.jpg', 'image/jpeg', 900]], 'the PUT sends the file the upload was reserved for');
  const img = P.host().querySelector('img.dthumb');
  assert.ok(img, 'and the REAL bind accepted it (no photo_missing)');
});

test('[S10 REAL] #761-1: no photo chosen, sending — the picker is off too (nothing can be attached to an attempt already on its way)', async () => {
  const w = await WD.charge();
  const srv = server(w);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await toForm(P, w);
  await pick(P, 'El pedido se entregó completo');
  srv.fault.openDispute = 'hold';
  await sendBusy(P);
  assert.equal(P.host().querySelector('input[type=file]').disabled, true, 'the picker is off while sending');
  srv.release(); await settle(120);
});

test('[S10 REAL] #761-2: «Cancelar» while the photo is on its way ABANDONS the attempt — no PUT, no dispute, the week stays', async () => {
  const w = await WD.charge();
  const srv = server(w);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await toForm(P, w);
  await pick(P, 'El pedido se entregó completo');
  await choose(P, imgOf(P, 'image/png', 400, 'p.png'));
  srv.fault.disputePhotoStart = 'hold';
  await sendBusy(P);
  P.btn('Cancelar').click(); await settle(80);
  assert.equal(P.host().querySelector('h1').textContent, `Semana ${rangeOf(w.W1)}`, 'premise: back on the week');
  srv.release(); await settle(250);
  assert.equal(srv.puts.length, 0, 'nothing uploaded for an abandoned form');
  assert.equal(P.n('openDispute').length, 0, 'no dispute opened behind the merchant\'s back');
  assert.equal(P.host().querySelector('h1').textContent, `Semana ${rangeOf(w.W1)}`, 'never navigated into a detail');
});

test('[S10 REAL] #761-2: leaving Pagos while the token is pending — the POST is never sent (assertLive right before dispatch)', async () => {
  const w = await WD.charge();
  const srv = server(w);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await toForm(P, w);
  await pick(P, 'El pedido se entregó completo');
  let rel; globalThis.__pgTokenHold = new Promise((r) => { rel = r; });
  send().click(); await settle(20);
  P.mods.shell.goto('menu'); await settle(20);
  assert.equal(P.reg().mounted, false, 'premise: Pagos left');
  globalThis.__pgTokenHold = null; rel(); await settle(120);
  assert.equal(P.n('openDispute').length, 0, 'no dispute is sent once the merchant left');
});

test('[S10 REAL] #761-2: leaving Pagos while the token is pending, WITH a photo — not even the photo start is sent', async () => {
  const w = await WD.charge();
  const srv = server(w);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await toForm(P, w);
  await pick(P, 'El pedido se entregó completo');
  await choose(P, imgOf(P, 'image/png', 300, 'p.png'));
  let rel; globalThis.__pgTokenHold = new Promise((r) => { rel = r; });
  send().click(); await settle(20);
  P.mods.shell.goto('menu'); await settle(20);
  globalThis.__pgTokenHold = null; rel(); await settle(150);
  assert.equal(P.n('disputePhotoStart').length, 0, 'no upload is reserved once the merchant left');
  assert.equal(srv.puts.length + P.n('openDispute').length, 0);
});

test('[S10 REAL] #761-4: the photo start is rate limited (the REAL shared bucket, 429) — approved copy 4, nothing uploaded or opened', async () => {
  const w = await WD.charge();
  const srv = server(w);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await toForm(P, w);
  await pick(P, 'El pedido se entregó completo');
  await choose(P, imgOf(P, 'image/png', 300, 'p.png'));
  w.rateLimited = true;
  send().click(); await settle(150);
  assert.equal(P.n('disputePhotoStart').length, 1, 'premise: the REAL core answered');
  assert.ok(P.text().includes('Hiciste muchos intentos seguidos. Probá de nuevo en unos minutos.'), 'copy 4');
  assert.ok(!P.text().includes('No pudimos subir la foto'), 'never the upload-failure advice');
  assert.equal(srv.puts.length, 0); assert.equal(P.n('openDispute').length, 0);
});

test('[S10 REAL] #761-5: a photo refused on pick (too big) — «Quitar» clears it, the note is KEPT, and the dispute can go without a photo', async () => {
  const w = await WD.charge();
  const srv = server(w);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await toForm(P, w);
  await pick(P, 'Otro');
  const ta = P.host().querySelector('textarea'); ta.value = 'Salió completo y revisado.'; ta.dispatchEvent(new P.w.Event('input', { bubbles: true })); await settle(10);
  await choose(P, fileOf(P, 'image/jpeg', 10485761));
  assert.ok(P.text().includes('La foto puede pesar hasta 10 MB.'));
  assert.equal(send().disabled, true);
  assert.ok(P.btn('Quitar'), 'a clear action for the refused photo');
  P.btn('Quitar').click(); await settle(10);
  assert.ok(!P.text().includes('La foto puede pesar hasta 10 MB.'), 'the refusal is cleared');
  assert.equal(P.host().querySelector('textarea').value, 'Salió completo y revisado.', 'the note is kept');
  assert.equal(send().disabled, false, 'it can be sent without a photo');
});

test('[REAL 1cb32bbd9] OWNER 12-08 option A: «Ver pedido» ONLY on a refund row that carries an order_ref; it opens frame 6 in the REFUND week; back returns to the week', async () => {
  const w = await WD.charge();
  const srv = server(w);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await weekOf1(P, w);
  const so = await w.call('getStatementOrders', { payee_id: WD.PAYEE, week_id: w.W1, rid: 'x_pizza' }, 'ownerX1');
  assert.equal(so.body.rows.length, 0, 'premise: the refund-only order is in no orders list of its refund week');
  const rows = [...cardNamed(P, 'Ajustes').querySelectorAll('.ln')];
  const named = (p) => rows.filter((r) => r.querySelector('.lk').firstChild.textContent.startsWith(p));
  assert.equal(named('Reembolso al cliente').length, 1, 'premise: one refund row');
  assert.equal(named('Reversa de comisión').length, 1, 'premise: one reversal row');
  assert.ok(P.btn('Ver pedido', named('Reembolso al cliente')[0]), 'the refund row carries «Ver pedido»');
  assert.equal(P.btn('Ver pedido', named('Reversa de comisión')[0]), undefined, 'only refund rows: never on the commission reversal');
  const stmtCalls = P.n('getStatement').length;
  P.btn('Ver pedido', named('Reembolso al cliente')[0]).click(); await settle(80);
  assert.deepEqual(P.n('getPagosOrder').map((c) => [c.query.week_id, c.query.order_ref]), [[w.W1, 'H1']], 'frame 6 reads the REFUND week');
  assert.equal(P.host().querySelector('h1').textContent, `Pedido${NB}#${await noOf(w)}`);
  assert.ok(P.btn('Disputar cargo'), 'the dispute action lives on frame 6');
  const bk = P.host().querySelector('.back');
  assert.equal(bk.textContent.trim(), `Semana ${rangeOf(w.W1)}`, 'back names the week it came from, never a branch list');
  bk.click(); await settle(80);
  assert.ok(cardNamed(P, 'Resumen'), 'back is the week');
  assert.equal(P.n('getStatement').length, stmtCalls, 'back re-reads nothing');
  // a refund row with no order_ref has no way in
  srv.shape.getStatement = async (q, out) => {
    if (q.part || out.status !== 200) return out;
    return { status: 200, body: { ...out.body, adjustments: out.body.adjustments.map((a) => (a.kind === 'refund_charge' ? { ...a, order_ref: null } : a)) } };
  };
  const P2 = await page({ srv });
  await P2.signIn(); await P2.open(); await weekOf1(P2, w);
  const r2 = [...cardNamed(P2, 'Ajustes').querySelectorAll('.ln')].find((r) => r.querySelector('.lk').firstChild.textContent.startsWith('Reembolso al cliente'));
  assert.ok(r2, 'premise: the refund row is drawn');
  assert.equal(P2.btn('Ver pedido', r2), undefined, 'no order_ref ⇒ no «Ver pedido»');
});

test('[REAL 1cb32bbd9] Codex #768: «Ver pedido» → «Disputar cargo» → sent → back → back to the week RE-READS it (the row reads «En revisión», no «Disputar cargo»); plain back with no submit re-reads nothing', async () => {
  const w = await WD.charge();
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open(); await toOrder(P, w);
  const reads = P.n('getStatement').length;
  P.host().querySelector('.back').click(); await settle(80);
  assert.equal(P.n('getStatement').length, reads, 'plain back: zero re-reads');
  P.btn('Ver pedido', refundRow(P)).click(); await settle(80);
  const reads2 = P.n('getStatement').length;
  P.btn('Disputar cargo').click(); await settle(60);
  await pick(P, 'El pedido se entregó completo'); P.btn('Enviar disputa').click(); await settle(200);
  assert.ok(P.text().includes('En revisión'), 'premise: the dispute was opened (its detail)');
  P.host().querySelector('.back').click(); await settle(120);   // → frame 6 (re-read: the existing backTo)
  P.host().querySelector('.back').click(); await settle(120);   // → the week
  assert.equal(P.n('getStatement').length, reads2 + 1, 'a sent dispute makes the week re-read, once');
  const row = refundRow(P);
  assert.ok(row.textContent.includes('En revisión'), 'the week shows the dispute');
  assert.equal(P.btn('Disputar cargo', row), undefined, 'never an obsolete «Disputar cargo»');
  P.btn('Ver pedido', row).click(); await settle(80); P.host().querySelector('.back').click(); await settle(80);
  assert.equal(P.n('getStatement').length, reads2 + 1, 'clean again: plain back re-reads nothing');
});

test('[REAL 1cb32bbd9] Codex #769: week → «Disputar cargo» → back without sending ⇒ the cached week, ZERO re-reads (a sent one re-reads: #768)', async () => {
  const w = await WD.charge();
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open(); await weekOf1(P, w);
  const reads = P.n('getStatement').length;
  P.btn('Disputar cargo', refundRow(P)).click(); await settle(60);
  assert.ok(P.btn('Enviar disputa'), 'premise: the form, opened from the week');
  P.host().querySelector('.back').click(); await settle(80);
  assert.ok(cardNamed(P, 'Resumen'), 'back is the week');
  assert.equal(P.n('getStatement').length, reads, 'plain cancel from the week: zero re-reads');
  assert.ok(P.btn('Disputar cargo', refundRow(P)), 'the row is unchanged (nothing was sent)');
});

// ── U2 fields (3a 3039876c4), by the REAL writers (the delivered timeline stamp; the REAL support-ticket writer) ─────────────────
const pedidoCard = (P) => [...P.host().querySelectorAll('.pgcard')].find((c) => c.querySelector('h3') && c.querySelector('h3').textContent === 'El pedido');
test('[REAL 3039876c4] «El pedido» (frame 2 from the week): Pedido, Sucursal, Entregado, Total del pedido, Reembolsado (MK-6 order) + «Motivo del cliente, según lo registró Sherpa» with the fixed sentence; getPagosOrder read ONCE', async () => {
  const w = await WD.charge({ delivered: true, ticket: 'wrong' });
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open(); await toForm(P, w);
  const body = (await w.call('getPagosOrder', { payee_id: WD.PAYEE, week_id: w.W1, order_ref: 'H1' }, 'ownerX1')).body;
  const c = pedidoCard(P);
  assert.deepEqual(lnRows(c), [['Pedido', `#${await noOf(w)}`], ['Sucursal', 'X. Pizza'], ['Entregado', when(body.delivered_at)],
    ['Total del pedido', `L${NB}${(body.total_cents / 100).toFixed(2)}`], ['Reembolsado al cliente', L300]]);
  assert.equal(c.querySelector('.dcust .dcap').textContent, 'Motivo del cliente, según lo registró Sherpa');
  assert.equal(c.querySelector('.dcust .dquote').firstChild.textContent, 'El cliente reportó que recibió algo distinto a lo que pidió.', 'the fixed sentence, never the ticket text');
  assert.ok(c.querySelector('.dcust .dquote .dnophoto'), 'the no-photo line sits with the reason (MK-6)');
  assert.deepEqual(P.n('getPagosOrder').map((q) => [q.query.week_id, q.query.order_ref]), [[w.W1, 'H1']], 'ONE read');
});

test('[REAL 3039876c4] «El pedido» from frame 6 reuses frame 6\'s getPagosOrder (no second read); frame 6 «Detalle» shows «Entregado» (G2)', async () => {
  const w = await WD.charge({ delivered: true, ticket: 'late' });
  const P = await page({ srv: server(w) });
  await P.signIn(); await P.open(); await toOrder(P, w);
  const at = w.db.getAt('orders/H1/delivered_at');
  const det = cardNamed(P, 'Detalle');
  assert.deepEqual(lnRows(det), [['Pago', 'Tarjeta en la app'], ['Entregado', when(at)]], 'Q-A: Detalle = Pago + Entregado');
  P.btn('Disputar cargo').click(); await settle(60);
  const c = pedidoCard(P);
  assert.ok(c.textContent.includes('El cliente reportó que el pedido llegó tarde.'));
  assert.equal(P.n('getPagosOrder').length, 1, 'the card reuses frame 6\'s read');
});

test('[REAL 3039876c4] «El pedido» when getPagosOrder fails: the form still works; the served-only rows are simply not drawn (never a placeholder)', async () => {
  const w = await WD.charge({ delivered: true, ticket: 'wrong' });
  const srv = server(w);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await weekOf1(P, w);
  srv.fault.getPagosOrder = 'fail';
  P.btn('Disputar cargo', refundRow(P)).click(); await settle(80);
  const c = pedidoCard(P);
  assert.deepEqual(lnRows(c).map((r) => r[0]), ['Pedido', 'Sucursal', 'Reembolsado al cliente']);
  assert.ok(!c.querySelector('.dcust') && c.querySelector('.dnophoto'), 'no reason block; the no-photo line stays');
  await pick(P, 'El pedido se entregó completo');
  assert.equal(P.btn('Enviar disputa').disabled, false, 'the form is not blocked by the facts');
});

test('[REAL 3039876c4] Codex #771 P1: access lost after the week loaded ⇒ the «El pedido» read is the REAL 403 ⇒ the access check ⇒ «No tenés acceso a Pagos», zero money', async () => {
  const w = await WD.charge({ delivered: true, ticket: 'wrong' });
  const srv = server(w);
  const P = await page({ srv, uid: 'mgrPay1', role: 'manager' });
  await P.signIn(); await P.open(); await weekOf1(P, w);
  srv.uid = 'mgrNo01';   // the grant is gone: the REAL core answers 403 no_access
  P.btn('Disputar cargo', refundRow(P)).click(); await settle(150);
  assert.deepEqual(P.n('getPagosOrder').map((c) => c.query.order_ref), ['H1'], 'premise: the card read ran');
  assert.ok(P.text().includes('No tenés acceso a Pagos'), 'the denial path');
  assert.equal(money(P), false, 'zero money once the read is denied');
});

test('[REAL 3039876c4] Codex #771 P2: the facts arriving while the merchant types update ONLY the «El pedido» card — the note keeps its node, focus, value and selection', async () => {
  const w = await WD.charge({ delivered: true, ticket: 'wrong' });
  const srv = server(w);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await weekOf1(P, w);
  srv.fault.getPagosOrder = 'hold';
  P.btn('Disputar cargo', refundRow(P)).click(); await settle(60);
  assert.ok(!pedidoCard(P).textContent.includes('Entregado'), 'premise: the facts are not in yet');
  const ta = P.host().querySelector('textarea'); const form = P.host().querySelector('.dform');
  ta.focus(); ta.value = 'Hola mundo'; ta.dispatchEvent(new P.w.Event('input', { bubbles: true })); ta.setSelectionRange(2, 6);
  srv.release(); await settle(120);
  assert.ok(pedidoCard(P).textContent.includes('Entregado') && pedidoCard(P).textContent.includes('Motivo del cliente'), 'the card now shows the facts');
  assert.equal(P.host().querySelector('textarea'), ta, 'the SAME note node (the form was not repainted)');
  assert.equal(P.host().querySelector('.dform'), form, 'the SAME form node');
  assert.equal(P.w.document.activeElement, ta, 'focus kept');
  assert.deepEqual([ta.value, ta.selectionStart, ta.selectionEnd], ['Hola mundo', 2, 6], 'value and selection kept');
});

// ── «Pagos» Anuncio rows (OWNER-APPROVED 12-12) — DRAWN from 3a's REAL statement (anuncio-statement-world.mjs, its own pin) ─────────
test('[REAL anuncio] the free-week row is drawn in «Ajustes»: label «Semana gratis · Favorito Sherpa», its small line «Anuncio · semana del 7 dic», «L 0.00» SHOWN', async () => {
  const AW = await import('./anuncio-statement-world.mjs');
  const { w, week } = await AW.anuncioStatement('comp');
  const srv = { w, uid: null, fault: {}, limit: {}, shape: {}, puts: [], handle: async (fn, query) => {
    const out = await AW.callIn(w, fn, query, srv.uid); if (!out) return null;
    return out.status === 200 ? okJson(out.body) : errOf(out.status, out.body);
  } };
  const P = await page({ srv });
  await P.signIn(); await P.open();
  const row = [...P.host().querySelectorAll('.wk')].find((r) => r.querySelector('.wr').textContent === rangeOf(week));
  assert.ok(row, 'premise: the statement week is listed');
  row.click(); await settle(80);
  const card = [...P.host().querySelectorAll('.pgcard')].find((c) => c.querySelector('h3').firstChild.textContent === 'Ajustes');
  assert.ok(card, '🔴 the «Ajustes» card is drawn for a week whose only adjustment is the L 0.00 free week');
  const ln = [...card.querySelectorAll('.ln')].find((l) => l.textContent.includes('Semana gratis'));
  assert.ok(ln, '🔴 the free-week line is drawn');
  const t = (sel) => { const e = ln.querySelector(sel); return e ? e.textContent : null; };
  assert.deepEqual([ln.querySelector('.lk').firstChild.textContent, t('.ls'), t('.lv')], ['Semana gratis · Favorito Sherpa', `Anuncio · semana del 7${NB}dic`, `L${NB}0.00`], '🔴 label, small line, amount EXACT');
  assert.deepEqual(unsizedSvgs(P), [], 'every icon sized (16b)');
});
