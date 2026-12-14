// «Disputas» (U3; PAY-MK-7 v4 8mjfawbu v…0438) — the PAGE over the shipped index.html with the REAL app.js, ventas.js, shell.js and
// disputas.js. The server is disputas-contract-fake.mjs (the drawing's sample data), PINNED to 3a's S10 FINAL 61f0e8c7b and held to the
// REAL handlers by disputas-s10-parity.test.mjs; the [S10 REAL] cells run the page against the real handlers themselves (disputas-s10-world.mjs).
// The clock is the drawing's own moment: mié 2 dic 2026, 11:22 a. m. Honduras (frame 1: «Vence en 3 h 10 min» = 2:32 p. m.).
// Run: node --test xpizza-portal/disputas-view.test.mjs
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { DIR, installFetch, okJson, settle } from './ventas-harness.mjs';
import { makeDisputesFake } from './disputas-contract-fake.mjs';
import { s10World, ADMIN } from './disputas-s10-world.mjs';
import { countdown, dayTime } from './disputas-logic.js';

const { JSDOM } = createRequire(join(DIR, '..', 'xpizza-functions', 'package.json'))('jsdom');
const HTML = readFileSync(join(DIR, 'index.html'), 'utf8');
const NB = ' ';
const T0 = Date.UTC(2026, 11, 2, 17, 22);   // mié 2 dic, 11:22 a. m. HN
const H = 3600e3, DAY = 24 * H;
const E1 = { brands: [{ brand_id: 'marca_e', name: 'Pizzería Del Valle' }], branches: [], membership_writes_enabled: false, platform_admin: true };
const realNow = Date.now;
afterEach(() => {   // sign the page out: the view's revoke stops its countdown timer, so the run exits
  if (lastPage) { try { lastPage.d.dispatchEvent(new lastPage.w.CustomEvent('portal:auth', { detail: { uid: null } })); } catch (_) { /* gone */ } }
  Date.now = realNow;
});

function server(setup, f = makeDisputesFake({ now: () => Date.now() })) {   // f: the fake, or a REAL S10 world (the same call / as surface)
  const srv = { f, fault: {}, ids: {} };
  if (setup) setup(f, srv.ids);
  srv.handle = async (fn, params, body) => {
    const fault = srv.fault[fn]; if (fault && fault.length) { const x = fault.shift();
      if (typeof x === 'function') await x();
      if (x === 'drop') throw new TypeError('Failed to fetch');
      if (x === 'afterDrop') { await f.call(fn, { method: body ? 'POST' : 'GET', params, body }); throw new TypeError('Failed to fetch'); }
      if (x && x.late) { const r0 = await f.call(fn, { method: body ? 'POST' : 'GET', params, body }); await x.late; return wrap(r0); } }
    return wrap(await f.call(fn, { method: body ? 'POST' : 'GET', params, body }));
  };
  const wrap = (r) => (r.status === 200 ? okJson(r.body) : { ok: false, status: r.status, json: async () => r.body, text: async () => JSON.stringify(r.body), headers: { get: () => null } });
  return srv;
}
async function loadAll({ live = true } = {}) {
  const tag = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const auth = join(DIR, `__ds-auth-stub.${tag}.mjs`);
  writeFileSync(auth, 'export const token = async () => "TK-test";\nexport const login = async () => {};\nexport const logout = async () => {};\nexport const watchAuth = () => {};\nexport const authErrorMessage = () => "";\n');
  const tmp = (n) => join(DIR, `__ds-under-test.${n}.${tag}.mjs`), url = (n) => `./__ds-under-test.${n}.${tag}.mjs`;
  const files = [auth], mods = {};
  try {
    for (const name of ['app', 'ventas', 'shell', 'disputas']) {
      let src = readFileSync(join(DIR, `${name}.js`), 'utf8')
        .replace(/from '\.\/auth\.js'/g, `from './__ds-auth-stub.${tag}.mjs'`)
        .replace(/from '\.\/app\.js'/g, `from '${url('app')}'`)
        .replace(/from '\.\/shell\.js'/g, `from '${url('shell')}'`);
      if (name === 'disputas' && live) { assert.ok(src.includes('export const DISPUTAS_LIVE = false;'), 'premise: shipped dark'); src = src.replace('export const DISPUTAS_LIVE = false;', 'export const DISPUTAS_LIVE = true;'); }
      writeFileSync(tmp(name), src); files.push(tmp(name));
      mods[name] = await import(pathToFileURL(tmp(name)).href);
    }
    return mods;
  } finally { for (const x of files) { try { unlinkSync(x); } catch (_) { /* best effort */ } } }
}
let lastPage = null;
async function page({ srv = server(), live = true, uid = 'uAdmin', now = T0 } = {}) {
  Date.now = () => now;
  if (lastPage) { try { lastPage.d.dispatchEvent(new lastPage.w.CustomEvent('portal:auth', { detail: { uid: null } })); } catch (_) { /* gone */ } lastPage = null; }
  const dom = new JSDOM(HTML, { url: 'https://portal.sherpa.test/', pretendToBeVisual: true });
  const w = dom.window; w.scrollTo = () => {};
  for (const k of ['window', 'document', 'CustomEvent', 'Event', 'HTMLElement', 'Node', 'MutationObserver', 'sessionStorage', 'localStorage']) Object.defineProperty(globalThis, k, { value: k === 'window' ? w : w[k], configurable: true, writable: true });
  globalThis.__branchesDirect = true;
  const calls = installFetch(async (fn, params) => {
    if (fn === 'getMyBranches') return okJson(E1);
    if (fn === 'getBranchAvailability') return okJson({ branches: [] });
    const last = calls[calls.length - 1];
    return srv.handle(fn, params, last && last.body);
  });
  const mods = await loadAll({ live });
  const d = w.document;
  const reg = () => mods.shell._registered.find((r) => r.id === 'disputas');
  const host = () => reg().main;
  const q = (s) => host().querySelector(s), qa = (s) => [...host().querySelectorAll(s)];
  const text = () => host().textContent.replace(/[ \t\n\r\f]+/g, ' ');
  const btn = (label) => qa('button').find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label);
  const n = (fn) => calls.filter((c) => c.fn === fn);
  const signIn = async () => { srv.f.as(uid); d.dispatchEvent(new w.CustomEvent('portal:auth', { detail: { uid } })); d.dispatchEvent(new w.CustomEvent('portal:signed-in')); await settle(40); };
  const open = async () => { reg().nav.click(); await settle(30); };
  const tab = async (label) => { btn(label).click(); await settle(30); };
  const row = async (i = 0) => { qa('.ds-q')[i].click(); await settle(30); };
  const P = { w, d, mods, srv, calls, reg, host, q, qa, text, btn, n, signIn, open, tab, row };
  lastPage = P; return P;
}
// a request held open until the cell lets it go
const hold = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open, fn: () => p }; };
// frames 4→5 to the confirm: outcome i (0 «Ganada», 1 «No aprobada»), sentence j
async function compose(P, i = 0, j = 0) { P.qa('.ds-choice .ds-opt')[i].click(); await settle(5); P.btn('Continuar').click(); await settle(5); P.qa('.ds-codes .ds-opt')[j].click(); await settle(5); }
// the drawing's row: each name held together (nbsp), «brand ·branch» — nbsp(d.r)+' <span>· '+nbsp(d.b)
const who = (r, b) => `${r.replace(/ /g, NB)} · ${b.replace(/ /g, NB)}`;
const t = (el) => (el ? el.textContent.replace(/[ \t\n\r\f]+/g, ' ').trim() : null);
const dot = (P) => { const s = P.reg().nav.querySelector('.ndot'); return s ? (s.classList.contains('urgent') ? 'urgent' : 'on') : null; };

// frame 1's four disputes (the drawing's sample, as data): deadlines 3 h 10 min, 9 h 45 min, 1 d 6 h, 1 d 21 h from T0
function seedPending(f, ids) {
  ids.k = f.seed({ order_no: 518, brand_name: 'X. Pizza', branch_name: 'Altara', amount_cents: 42000, opened_at: T0 + 3 * H + 10 * 60e3 - 48 * H,
    note: 'Las dos pizzas iban en la misma bolsa sellada. Las revisamos en cocina antes de entregarlas al repartidor.',
    photo: { url: 'https://storage.example.test/p/1.jpg', uploaded_at: Date.UTC(2026, 10, 27, 1, 50) },
    timeline: { new_at: Date.UTC(2026, 10, 27, 1, 21), preparing_at: Date.UTC(2026, 10, 27, 1, 24), ready_at: Date.UTC(2026, 10, 27, 1, 48), out_for_delivery_at: Date.UTC(2026, 10, 27, 1, 52), delivered_at: Date.UTC(2026, 10, 27, 2, 14), completed_at: Date.UTC(2026, 10, 27, 2, 14) },
    tickets: [{ reason: 'missing', text: 'Me llegó solo una pizza y pedí dos.', created_at: Date.UTC(2026, 10, 27, 2, 31) }, { reason: 'missing', text: 'Venía una pizza mediana y las bebidas. La otra no estaba en la bolsa.', created_at: Date.UTC(2026, 10, 27, 2, 36) }] });
  ids.j = f.seed({ order_no: 497, brand_name: 'Casa Mía', branch_name: 'Lomas del Guijarro', amount_cents: 123550, opened_at: T0 + 9 * H + 45 * 60e3 - 48 * H });
  ids.h = f.seed({ order_no: 463, brand_name: 'X. Pizza', branch_name: 'Los Próceres', amount_cents: 26800, opened_at: T0 + 30 * H - 48 * H });
  ids.g = f.seed({ order_no: 441, brand_name: 'Brasas del Valle', branch_name: 'Centro', amount_cents: 298000, opened_at: T0 + 45 * H - 48 * H });
}

// ── cells ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('🔴 DARK: as shipped (DISPUTAS_LIVE false) the menu entry never shows and nothing is requested', async () => {
  const P = await page({ srv: server(seedPending), live: false });
  await P.signIn();
  assert.equal(P.reg().nav.classList.contains('hidden'), true);
  assert.equal(P.n('getDisputes').length, 0);
});

test('[PROVISIONAL] frame 1: «Pendientes» — one line per dispute, soonest first; the rose countdown and the URGENT menu dot under 6 h', async () => {
  const P = await page({ srv: server(seedPending) });
  await P.signIn();
  assert.equal(dot(P), 'urgent', 'the dot is read when the entry first shows, before the page is opened');
  await P.open();
  const rows = P.qa('.ds-q').map((r) => [t(r.querySelector('.ds-id')), t(r.querySelector('.ds-who')), t(r.querySelector('.ds-left')), t(r.querySelector('.ds-amt')), t(r.querySelector('.ds-st'))]);
  assert.deepEqual(rows, [
    ['#518', who('X. Pizza', 'Altara'), '3 h 10 min', `L${NB}420.00`, 'Pendiente'],
    ['#497', who('Casa Mía', 'Lomas del Guijarro'), '9 h 45 min', `L${NB}1${NB}235.50`, 'Pendiente'],
    ['#463', who('X. Pizza', 'Los Próceres'), '1 d 6 h', `L${NB}268.00`, 'Pendiente'],
    ['#441', who('Brasas del Valle', 'Centro'), '1 d 21 h', `L${NB}2${NB}980.00`, 'Pendiente']]);
  assert.deepEqual(P.qa('.ds-q .ds-left').map((x) => x.classList.contains('ds-leftsoon')), [true, false, false, false], 'only the one under 6 h is rose');
  assert.deepEqual(P.qa('.ds-qh span').map((x) => x.textContent), ['Pedido', 'Restaurante · sucursal', 'Vence en', 'Cargo', 'Estado', '']);
  assert.ok(P.text().includes('Si una disputa llega a las 48 h sin decisión, el restaurante gana automáticamente.'.replace('48 h', `48${NB}h`)));
  assert.equal(t(P.q('.ds-sect h2')), 'Pendientes'); assert.equal(t(P.q('.ds-sect .ds-cnt')), 'Por vencimiento');
  assert.deepEqual(P.qa('.ds-seg button').map((b) => [b.textContent, b.getAttribute('aria-selected')]), [['Pendientes', 'true'], ['En revisión', 'false'], ['Resueltas', 'false']]);
});

test('[PROVISIONAL] frame 2: «En revisión» — no countdown, the day it moved, the sky chip; the QUIET dot when nothing is urgent', async () => {
  const srv = server((f) => {
    f.seed({ order_no: 509, brand_name: 'Casa Mía', branch_name: 'Lomas del Guijarro', amount_cents: 54000, eligibility: 'review', review_since: Date.UTC(2026, 10, 27, 16, 5), opened_at: Date.UTC(2026, 10, 27, 16, 5) });
    f.seed({ order_no: 514, brand_name: 'Brasas del Valle', branch_name: 'Centro', amount_cents: 31000, eligibility: 'review', review_since: Date.UTC(2026, 10, 30, 16), opened_at: Date.UTC(2026, 10, 30, 16) });
  });
  const P = await page({ srv });
  await P.signIn();
  assert.equal(dot(P), 'on');
  await P.open(); await P.tab('En revisión');
  assert.deepEqual(P.qa('.ds-q').map((r) => [t(r.querySelector('.ds-id')), t(r.querySelector('.ds-left')), t(r.querySelector('.ds-meta')), t(r.querySelector('.ds-st'))]),
    [['#509', `vie${NB}27${NB}nov`, `#509 · Desde vie${NB}27${NB}nov`, 'En revisión'], ['#514', `lun${NB}30${NB}nov`, `#514 · Desde lun${NB}30${NB}nov`, 'En revisión']]);
  assert.equal(P.q('.ds-st .ds-chip').className, 'ds-chip ds-sky');
  assert.deepEqual(P.qa('.ds-qh span').map((x) => x.textContent)[2], 'En revisión desde');
  assert.equal(t(P.q('.ds-foot .ds-n')), 'No tienen plazo ni resultado automático: las decide una persona de Sherpa.', 'Codex #696 P2-7: the footer claims no cause');
  assert.ok(!P.text().includes('les falta la constancia'), 'a review can be the G9 money move: no blanket «missing proof» claim');
});

test('[PROVISIONAL] frame 3: «Resueltas» — newest first; «Ganada» / «No aprobada» / «Vencida» chips; «Ver más resueltas» follows the cursor', async () => {
  const srv = server((f) => {
    const won = f.seed({ order_no: 412, brand_name: 'Casa Mía', branch_name: 'Lomas del Guijarro', amount_cents: 61500 });
    f.decideAs('uAdmin', won, 'won', 'customer_unresponsive');
    f.st.disputes.get(won).decision.at = Date.UTC(2026, 11, 1, 22, 5);
    const lost = f.seed({ order_no: 399, brand_name: 'X. Pizza', branch_name: 'Los Próceres', amount_cents: 19000 });
    f.decideAs('uAdmin', lost, 'lost', 'quality_issue_confirmed'); f.st.disputes.get(lost).decision.at = Date.UTC(2026, 11, 1, 0, 40);
    const exp = f.seed({ order_no: 377, brand_name: 'Brasas del Valle', branch_name: 'Centro', amount_cents: 26800, opened_at: Date.UTC(2026, 10, 27, 16, 15) });
    f.expire(exp, Date.UTC(2026, 10, 29, 16, 20));   // the worker's run, 5 min past the deadline (S10 stamps its own instant)
    for (let i = 0; i < 50; i++) { const x = f.seed({ order_no: 100 + i }); f.decideAs('uAdmin', x, 'won', 'other_won'); f.st.disputes.get(x).decision.at = Date.UTC(2026, 10, 20, 12) - i * 60e3; }
  });
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.tab('Resueltas');
  const first = P.qa('.ds-q').slice(0, 3).map((r) => [t(r.querySelector('.ds-id')), t(r.querySelector('.ds-left')), t(r.querySelector('.ds-st'))]);
  assert.deepEqual(first, [['#412', `Decidida mar${NB}1${NB}dic`, 'Ganada'], ['#399', `Decidida lun${NB}30${NB}nov`, 'No aprobada'], ['#377', `Venció dom${NB}29${NB}nov`, 'Vencida']]);
  assert.deepEqual(P.qa('.ds-q .ds-st .ds-chip').slice(0, 3).map((c) => c.className), ['ds-chip ds-mint', 'ds-chip ds-rose', 'ds-chip ds-mint']);
  assert.equal(P.qa('.ds-q').length, 50, 'the first page');
  assert.ok(P.text().includes('Se guardan acá 30 días; después quedan en el estado de cuenta del restaurante.'));
  P.btn('Ver más resueltas').click(); await settle(30);
  assert.equal(P.qa('.ds-q').length, 53, 'the next page is appended, nothing dropped');
  assert.equal(P.btn('Ver más resueltas'), undefined, 'the last page has no «Ver más»');
  // the server's cursor, as sent: S10 FINAL's `${decided_at}_${dispute_id}` of the first page's last (50th, newest-first) row
  const last = [...srv.f.st.disputes.values()].filter((x) => x.decision).sort((a, b) => b.decision.at - a.decision.at || (a.dispute_id < b.dispute_id ? 1 : -1))[49];
  const sent = P.n('getDisputes').filter((c) => c.query.view === 'resolved' && c.query.cursor).map((c) => c.query.cursor);
  assert.deepEqual(sent, [`${last.decision.at}_${last.dispute_id}`], 'the server\'s opaque cursor, as sent (once)');
});

test('[PROVISIONAL] frame 14: nothing pending — the honest empty line and NO menu dot', async () => {
  const P = await page({ srv: server() });
  await P.signIn();
  assert.equal(dot(P), null);
  await P.open();
  assert.equal(t(P.q('.ds-empty b')), 'No hay disputas pendientes.');
  assert.equal(t(P.q('.ds-empty')), `No hay disputas pendientes.Cuando un restaurante dispute un cargo, aparece acá con su plazo de 48${NB}h.`);
  assert.equal(P.q('.ds-qh'), null, 'no table header over nothing');
});

test('[PROVISIONAL] frame 4: the case — header, deadline, the charge, the restaurant\'s side («Subida el …»), the timeline, tickets, delivery', async () => {
  const srv = server(seedPending);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  assert.equal(t(P.q('h1 .ds-id')), 'Disputa #518');
  assert.equal(t(P.q('h1 .ds-chip')), 'Pendiente');
  assert.equal(t(P.q('.ds-top .ds-lede')), `X.${NB}Pizza${NB}·${NB}Altara · pedido${NB}del${NB}jue${NB}26${NB}nov`.replace(/ /g, ' '));
  assert.equal(t(P.q('.ds-due b')), 'Vence en 3 h 10 min');
  assert.ok(P.q('.ds-due b').classList.contains('ds-duesoon'));
  assert.equal(t(P.q('.ds-due span')), `mié${NB}2${NB}dic, 2:32${NB}p.${NB}m. · disputada el lun${NB}30${NB}nov`);
  const charge = P.qa('.ds-card')[0];
  assert.deepEqual([...charge.querySelectorAll('.ds-kv > *')].map(t), ['Reembolso al cliente', `L${NB}420.00`, 'Semana', `23–29${NB}nov`, 'Fecha del cargo', `jue${NB}26${NB}nov`]);
  const rest = P.qa('.ds-card')[1];
  assert.equal(t(rest.querySelector('h3')), `Lo que dice el restaurante lun${NB}30${NB}nov, 2:32${NB}p.${NB}m.`.replace(/ /g, ' ').replace('restaurante ', 'restaurante'));
  assert.deepEqual([...rest.querySelectorAll('.ds-quote')].map(t), ['MotivoEl pedido se entregó completo', 'NotaLas dos pizzas iban en la misma bolsa sellada. Las revisamos en cocina antes de entregarlas al repartidor.']);
  assert.equal(t(rest.querySelector('.ds-pt s')), `Subida el jue${NB}26${NB}nov, 7:50${NB}p.${NB}m.`, 'G4: the upload time, «Subida el …» (owner 12-05), clock12');
  const a = rest.querySelector('a.ds-act');
  assert.equal(a.getAttribute('href'), 'https://storage.example.test/p/1.jpg'); assert.equal(a.getAttribute('target'), '_blank'); assert.equal(a.getAttribute('rel'), 'noopener noreferrer');
  const tl = P.qa('.ds-tl .ds-s').map((s) => [t(s.querySelector('b')), t(s.querySelector('i'))]);
  assert.deepEqual(tl, [['Recibido', `7:21${NB}p.${NB}m.`], ['En preparación', `7:24${NB}p.${NB}m.`], ['Listo', `7:48${NB}p.${NB}m.`], ['En camino', `7:52${NB}p.${NB}m.`], ['Entregado', `8:14${NB}p.${NB}m.`], ['Completado', `8:14${NB}p.${NB}m.`]]);
  assert.equal(P.qa('.ds-tl .ds-ln').length, 5, 'the connector between steps, none after the last');
  assert.ok(!P.q('.ds-tl').classList.contains('ds-tl7'), 'six flow steps ⇒ the six-column timeline');
  assert.deepEqual(P.qa('.ds-tks .ds-quote .ds-lab').map(t), [`Faltó algo · 8:31${NB}p.${NB}m.`, `Faltó algo · 8:36${NB}p.${NB}m.`]);
  const del = P.qa('.ds-card').find((c) => t(c.querySelector('h3')).startsWith('Entrega'));
  assert.deepEqual([...del.querySelectorAll('.ds-kv > *')].map(t), ['Entregó', 'Carlos', 'Asignado antes', 'Nadie más']);
  assert.equal(t(del.querySelector('.ds-nophoto')), 'Sin foto de entrega (aún no disponible)');
  assert.ok(P.text().includes('Elegí un resultado. En el paso siguiente elegís el motivo.'));
  assert.equal(P.btn('Continuar').disabled, true, 'nothing picked yet');
});

test('[PROVISIONAL] frames 4→5: «Ganada» → the three won sentences + a private note → confirm in the page → the stored outcome', async () => {
  const srv = server(seedPending);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  P.qa('.ds-choice .ds-opt')[0].click(); await settle(5);
  assert.equal(P.btn('Continuar').disabled, false);
  P.btn('Continuar').click(); await settle(5);
  assert.equal(t(P.q('.ds-evi b')), 'Evidencia del caso', 'the evidence folds into one row (frame 5)');
  assert.equal(P.q('.ds-two'), null, 'folded: the cards are not drawn');
  assert.equal(t(P.qa('.ds-card h3').pop()), 'Decisión: GanadaCambiar');
  assert.deepEqual(P.qa('.ds-codes .ds-opt').map(t), ['La evidencia del pedido respalda tu disputa.', 'El cliente no respondió a la consulta de Sherpa.', 'Sherpa revisó el caso y lo resolvió a tu favor.']);
  const go = () => P.btn('Confirmar: Ganada');
  assert.equal(go().disabled, true, 'a sentence is required');
  P.qa('.ds-codes .ds-opt')[0].click(); await settle(5);
  assert.ok(P.qa('.ds-codes .ds-opt')[0].querySelector('.ds-rdin.ds-rdlav'), 'the picked radio is filled lavender');
  const ta = P.q('textarea.ds-ta'); ta.value = 'La foto muestra\nlas dos\tpizzas.'; ta.dispatchEvent(new P.w.Event('input')); await settle(2);
  assert.equal(ta.value, 'La foto muestra las dos pizzas.', 'Codex #747 P2: a line break / tab becomes a space as typed (S10 noteOf refuses control characters)');
  assert.equal(t(P.q('.ds-under i')), '31 / 500');
  assert.equal(t(P.q('.ds-confirm p')), `Vas a marcar la disputa como ganada. X.${NB}Pizza${NB}·${NB}Altara recupera L${NB}420.00. Se acredita en su próximo estado de cuenta. Queda registrado a tu nombre y no se puede deshacer.`);
  go().click(); await settle(40);
  const sent = P.n('decideDispute');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body, { dispute_id: srv.ids.k, outcome: 'won', code: 'evidence_supports_restaurant', note: 'La foto muestra las dos pizzas.' });
  assert.equal(t(P.q('h1 .ds-chip')), 'Ganada');
  assert.equal(t(P.q('.ds-result .ds-rb b')), 'Ganada: el restaurante recupera el cargo');
  assert.equal(t(P.q('.ds-result .ds-rb s')), `Decidida por Sherpa el mié${NB}2${NB}dic, 11:22${NB}a.${NB}m.`);   // G3: this admin's token has no name claim ⇒ by_name null ⇒ «Sherpa»
  assert.equal(t(P.q('.ds-credit')), `L${NB}420.00 · Se acredita en su próximo estado de cuenta`);
  assert.deepEqual([...P.q('.ds-quote').childNodes].map((x) => x.textContent), ['Lo que ve el restaurante', 'La evidencia del pedido respalda tu disputa.']);
  assert.equal(t(P.q('.ds-priv')), 'Nota interna · solo SherpaLa foto muestra las dos pizzas.');
  assert.equal(dot(P), 'on', 'after a decision the menu dot is re-read (the urgent one is gone)');
});

test('[PROVISIONAL] frame 6: «No aprobada» — the three lost sentences, rose; the confirmation says it is final; «Cambiar» goes back', async () => {
  const P = await page({ srv: server(seedPending) });
  await P.signIn(); await P.open(); await P.row(0);
  P.qa('.ds-choice .ds-opt')[1].click(); await settle(5); P.btn('Continuar').click(); await settle(5);
  assert.deepEqual(P.qa('.ds-codes .ds-opt').map(t), ['Se confirmó que faltó un producto en el pedido.', 'Se confirmó un problema de calidad en el pedido.', 'Sherpa revisó el caso y el cargo se mantiene.']);
  assert.ok(P.qa('.ds-codes .ds-opt').every((b) => b.classList.contains('ds-rej')));
  P.qa('.ds-codes .ds-opt')[2].click(); await settle(5);
  assert.ok(P.qa('.ds-codes .ds-opt')[2].querySelector('.ds-rdin.ds-rdrose'));
  assert.ok(P.q('.ds-confirm').classList.contains('ds-rej'));
  assert.equal(t(P.q('.ds-confirm p')), `Vas a marcar la disputa como no aprobada. El cargo de L${NB}420.00 a X.${NB}Pizza${NB}·${NB}Altara se mantiene. Es definitiva: el restaurante no puede volver a disputar este cargo.`);
  assert.ok(P.btn('Confirmar: No aprobada').classList.contains('rose'));
  P.btn('Cambiar').click(); await settle(5);
  assert.ok(P.btn('Continuar'), 'back on step 1'); assert.equal(P.n('decideDispute').length, 0);
});

test('[PROVISIONAL] frame 8: an admin who is also a driver reads everything, cannot decide; one notice says why', async () => {
  const srv = server(seedPending); srv.f.users.set('uDrv', { admin: true, driver: true, name: 'Luis P.' });
  const P = await page({ srv, uid: 'uDrv' });
  await P.signIn(); await P.open(); await P.row(0);
  assert.equal(t(P.q('.ds-notice b')), 'Podés ver la evidencia, pero no decidir');
  assert.ok(t(P.q('.ds-notice')).endsWith('Pedile a otra persona del equipo que la decida.'));
  assert.ok(P.qa('.ds-choice .ds-opt').every((b) => b.disabled)); assert.equal(P.btn('Continuar').disabled, true);
  assert.ok(P.q('.ds-two'), 'the evidence stays readable');
});

test('[PROVISIONAL] frame 9: refused at submit (403 not_independent) — nothing saved, the card says so, the controls lock', async () => {
  const srv = server(seedPending);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  P.qa('.ds-choice .ds-opt')[0].click(); await settle(5); P.btn('Continuar').click(); await settle(5);
  P.qa('.ds-codes .ds-opt')[0].click(); await settle(5);
  srv.f.users.get('uAdmin').driver = true;   // a driver record appears between the read and the submit
  P.btn('Confirmar: Ganada').click(); await settle(40);
  assert.equal(t(P.q('.ds-refuse b')), 'No se registró tu decisión');
  assert.ok(t(P.q('.ds-refuse')).includes('Sherpa no pudo confirmar que sos un revisor independiente'));
  assert.ok(P.qa('.ds-codes .ds-opt').every((b) => b.disabled)); assert.equal(P.q('textarea.ds-ta').disabled, true);
  assert.equal(P.btn('Cambiar'), undefined); assert.equal(P.q('.ds-confirm'), null);
  assert.equal(srv.f.st.disputes.get(srv.ids.k).state, 'pending', 'nothing saved');
});

test('[PROVISIONAL] frame 10 (Codex #696 P1-2): 409 expired, the award NOT stored yet — the deadline only, never «ganada por el restaurante»', async () => {
  const srv = server(seedPending);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  await compose(P, 1, 0);
  Date.now = () => T0 + 3 * H + 11 * 60e3;   // 2:33 p. m.: one minute past the deadline; the SLA worker has not run
  P.btn('Confirmar: No aprobada').click(); await settle(60);
  assert.equal(t(P.q('.ds-refuse')), `No se registró tu decisiónEl plazo de 48${NB}h terminó el mié${NB}2${NB}dic a las 2:32${NB}p.${NB}m.`);
  assert.ok(!P.text().includes('ganada por el restaurante'), 'nothing stored ⇒ no outcome announced');
  assert.equal(P.q('.ds-result'), null);
  assert.equal(srv.f.st.disputes.get(srv.ids.k).state, 'pending');
  P.btn('Ver la disputa').click(); await settle(40);
  assert.equal(t(P.q('h1 .ds-chip')), 'Pendiente', 'the stored state: still pending');
  assert.equal(t(P.q('.ds-due b')), `Venció a las 2:32${NB}p.${NB}m.`);
});

test('[PROVISIONAL] frame 10: 409 expired and the SLA award IS stored on the read-back — the drawn words, then «Ver la disputa» shows «Vencida»', async () => {
  const srv = server(seedPending);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  await compose(P, 1, 0);
  Date.now = () => T0 + 3 * H + 11 * 60e3;
  srv.fault.getDisputeEvidence = [() => srv.f.expire(srv.ids.k)];   // the worker awards it between the 409 and the read-back
  P.btn('Confirmar: No aprobada').click(); await settle(60);
  assert.equal(t(P.q('.ds-refuse')), `No se registró tu decisiónVencida: ganada por el restaurante. El plazo de 48${NB}h terminó el mié${NB}2${NB}dic a las 2:32${NB}p.${NB}m.`);
  P.btn('Ver la disputa').click(); await settle(40);
  assert.equal(t(P.q('h1 .ds-chip')), 'Vencida');
  assert.equal(t(P.q('.ds-result .ds-rb b')), 'Vencida: ganada por el restaurante');
});

test('[PROVISIONAL] the decide race (409 already_decided): the loser re-reads and shows the STORED outcome, never its own', async () => {
  const srv = server(seedPending); srv.f.users.set('uAna', { admin: true, driver: false, name: 'Ana M.' });
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  P.qa('.ds-choice .ds-opt')[0].click(); await settle(5); P.btn('Continuar').click(); await settle(5);
  P.qa('.ds-codes .ds-opt')[0].click(); await settle(5);
  srv.f.decideAs('uAna', srv.ids.k, 'lost', 'other_lost');
  P.btn('Confirmar: Ganada').click(); await settle(40);
  assert.equal(t(P.q('h1 .ds-chip')), 'No aprobada');
  assert.ok(t(P.q('.ds-result .ds-rb s')).startsWith(`Decidida por Ana${NB}M.`), 'the STORED decider (G3: the other admin\'s name), never its own');
});

test('[PROVISIONAL] rule 17: the decide answer is LOST after the server acted — read back, settled as committed, ONE decide sent', async () => {
  const srv = server(seedPending); srv.fault.decideDispute = ['afterDrop'];
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  P.qa('.ds-choice .ds-opt')[0].click(); await settle(5); P.btn('Continuar').click(); await settle(5);
  P.qa('.ds-codes .ds-opt')[1].click(); await settle(5);
  P.btn('Confirmar: Ganada').click(); await settle(60);
  assert.equal(P.n('decideDispute').length, 1);
  assert.equal(t(P.q('h1 .ds-chip')), 'Ganada');
  assert.equal(dot(P), 'on', 'the menu dot is re-read: the urgent one is decided, three others still wait');
  assert.equal(t(P.q('.ds-quote')), 'Lo que ve el restauranteEl cliente no respondió a la consulta de Sherpa.');
});

test('[PROVISIONAL] rule 17: the decide never reached the server — read back still pending ⇒ «No pudimos confirmar…», nothing assumed', async () => {
  const srv = server(seedPending); srv.fault.decideDispute = ['drop'];
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  P.qa('.ds-choice .ds-opt')[0].click(); await settle(5); P.btn('Continuar').click(); await settle(5);
  P.qa('.ds-codes .ds-opt')[0].click(); await settle(5);
  P.btn('Confirmar: Ganada').click(); await settle(60);
  assert.equal(t(P.q('.ds-refuse b')), 'No pudimos confirmar tu decisión');
  assert.equal(srv.f.st.disputes.get(srv.ids.k).state, 'pending');
  assert.equal(P.q('.ds-result'), null, 'no outcome is drawn');
});

test('[PROVISIONAL] G9: the charge\'s money does not verify — evidence readable, «Fecha del cargo: Sin registro», the preparing notice, no decide', async () => {
  const srv = server((f, ids) => { ids.u = f.seed({ order_no: 600, charge: { verified: false, amount_cents: 42000, week_id: '2026-W48', week_from: Date.UTC(2026, 10, 23, 6), week_to: Date.UTC(2026, 10, 30, 6) } }); });
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  assert.deepEqual([...P.qa('.ds-card')[0].querySelectorAll('.ds-kv > *')].map(t).slice(4), ['Fecha del cargo', 'Sin registro']);
  assert.ok(P.qa('.ds-card')[0].querySelectorAll('.ds-kv > *')[5].classList.contains('ds-none'));
  assert.equal(t(P.q('.ds-notice')), 'Esta disputa todavía se está preparando.Probá de nuevo en unos minutos.');
  assert.ok(P.qa('.ds-choice .ds-opt').every((b) => b.disabled));
});

test('[PROVISIONAL] frame 7: a dispute in review — «Sin plazo», the sky banner, the gaps drawn honestly («Sin registro»)', async () => {
  const srv = server((f, ids) => { ids.m = f.seed({ order_no: 509, brand_name: 'Casa Mía', branch_name: 'Lomas del Guijarro', amount_cents: 54000, eligibility: 'review', review_since: Date.UTC(2026, 10, 27, 16, 5), driver: null, previous: ['Repartidor'], reason_code: 'other',
    timeline: { new_at: Date.UTC(2026, 10, 21, 19, 2), preparing_at: Date.UTC(2026, 10, 21, 19, 5), ready_at: Date.UTC(2026, 10, 21, 19, 27), out_for_delivery_at: Date.UTC(2026, 10, 21, 19, 31) } }); });
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.tab('En revisión'); await P.row(0);
  assert.equal(t(P.q('.ds-due b')), 'Sin plazo');
  assert.equal(t(P.q('.ds-due span')), `en revisión desde el vie${NB}27${NB}nov, 10:05${NB}a.${NB}m.`);
  assert.ok(P.q('.ds-result').classList.contains('ds-rev'));
  assert.equal(t(P.q('.ds-result .ds-rb b')), 'Falta la constancia de entrega');
  assert.deepEqual(P.qa('.ds-tl .ds-s').slice(4).map((s) => [t(s.querySelector('b')), t(s.querySelector('i')), s.querySelector('.ds-dot').classList.contains('ds-dotnone')]), [['Entregado', 'Sin registro', true], ['Completado', 'Sin registro', true]]);
  const del = P.qa('.ds-card').find((c) => t(c.querySelector('h3')).startsWith('Entrega'));
  assert.deepEqual([...del.querySelectorAll('.ds-kv > *')].map(t), ['Entregó', 'Sin registro', 'Asignado antes', 'Repartidor'], 'G7: null = no stamp «Sin registro»; G6 names');
  assert.equal(t(P.qa('.ds-card')[1].querySelector('.ds-nophoto')), 'El restaurante no adjuntó foto');
  assert.ok(P.btn('Continuar'), 'a person decides it');
});

test('[S10 REAL] 🔴 Codex #710 P2: an INCOMPLETE and a HELD open are listed in «En revisión»; the case has no deadline («Sin plazo»), the preparing notice, no decision; completed ⇒ «Pendientes»', async () => {
  for (const held of [false, true]) {
    const w = await s10World();
    const id = await w.openIncomplete('H1', { held });
    w.c.t += 3 * 86400e3;   // Codex #747 P3: days later — the line names the day it ENTERED the queue, never today
    assert.notEqual(dayTime(w.row(id).review_since), dayTime(w.c.t), 'premise: the queue day and today differ');
    const P = await page({ srv: server(null, w), uid: ADMIN, now: w.c.t });
    await P.signIn(); await P.open();
    assert.equal(dot(P), 'on', `${held ? 'held' : 'incomplete'}: the menu dot (has_pending, nothing urgent)`);
    assert.equal(P.qa('.ds-q').length, 0, '«Pendientes» does not list it (no deadline yet)');
    await P.tab('En revisión');
    assert.equal(P.qa('.ds-q').length, 1, '🔴 listed in «En revisión»');
    await P.row(0);
    assert.equal(P.n('getDisputeEvidence').at(-1).query.dispute_id, id);
    assert.equal(t(P.q('.ds-due b')), 'Sin plazo', '🔴 no deadline exists yet: never an empty headline');
    assert.equal(t(P.q('.ds-due span')), `en revisión desde el ${dayTime(w.row(id).review_since)}`, 'the day it entered the queue');
    assert.equal(t(P.q('.ds-notice')), 'Esta disputa todavía se está preparando.Probá de nuevo en unos minutos.', 'the preparing notice');
    assert.ok(P.qa('.ds-choice .ds-opt').every((b) => b.disabled), 'no decision can be started');
    assert.equal(P.n('decideDispute').length, 0);
    assert.equal(await w.finish(id), 'completed', 'premise: the REAL completion');
    const Q = await page({ srv: server(null, w), uid: ADMIN, now: w.c.t });
    await Q.signIn(); await Q.open();
    assert.equal(Q.qa('.ds-q').length, 1, 'completed ⇒ «Pendientes», with its deadline');
    assert.equal(t(Q.q('.ds-q .ds-left')), countdown(w.row(id).decide_by, w.c.t).text, 'its countdown from the REAL decide_by (the completion restarts it)');
  }
});

test('[PROVISIONAL] Codex #696 P1-1: an auth change during a decide clears the case AT ONCE; the old answer lands for nobody', async () => {
  const srv = server(seedPending); const h = hold(); srv.fault.decideDispute = [h.fn];
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  await compose(P, 0, 0);
  P.btn('Confirmar: Ganada').click(); await settle(10);
  assert.equal(P.reg().pending(), true, 'the decide is out');
  P.d.dispatchEvent(new P.w.CustomEvent('portal:auth', { detail: { uid: 'uMerchant' } })); await settle(5);
  assert.equal(P.host().querySelector('.ds'), null, 'the case is gone the moment the account changes');
  assert.ok(!P.text().includes('Me llegó solo una pizza'), 'no customer ticket stays on screen');
  assert.equal(P.reg().pending(), false, 'the old decision holds nothing'); assert.equal(P.reg().canLeave(), true);
  h.open(); await settle(40);
  assert.equal(P.host().querySelector('.ds'), null, 'the old answer redraws nothing');
  assert.equal(P.n('getDisputeEvidence').length, 1, 'and reads nothing back for the new account');
});

test('[PROVISIONAL] Codex #696 P2-8: the menu dot — latest read wins; an older answer never repaints over it', async () => {
  const srv = server(seedPending); const h = hold(); srv.fault.getDisputes = [{ late: h.p }];
  const P = await page({ srv });
  await P.signIn();   // the first nav read is computed now (one under 6 h ⇒ urgent) and held
  srv.f.users.set('uAna', { admin: true, driver: false, name: 'Ana M.' }); srv.f.decideAs('uAna', srv.ids.k, 'won', 'other_won');
  await P.open();    // the queue load re-reads the dot: three left, none urgent
  assert.equal(dot(P), 'on');
  h.open(); await settle(20);
  assert.equal(dot(P), 'on', 'the older urgent answer is dropped');
});

test('[PROVISIONAL] Codex #696 P2-3: decided, but the read-back fails — locked, the error and «Reintentar»; never the stale controls', async () => {
  const srv = server(seedPending);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  await compose(P, 0, 0);
  srv.fault.getDisputeEvidence = ['drop'];
  P.btn('Confirmar: Ganada').click(); await settle(60);
  assert.equal(srv.f.st.disputes.get(srv.ids.k).state, 'won', 'premise: stored');
  assert.equal(t(P.q('.ds-refuse b')), 'No pudimos leer cómo quedó la disputa');
  assert.ok(P.qa('.ds-codes .ds-opt').every((b) => b.disabled)); assert.equal(P.q('textarea.ds-ta').disabled, true);
  assert.equal(P.btn('Continuar'), undefined); assert.equal(P.btn('Cambiar'), undefined);
  assert.equal(t(P.q('h1 .ds-chip')), 'Pendiente', 'the header keeps the last READ state, it announces nothing');
  P.btn('Reintentar').click(); await settle(40);
  assert.equal(t(P.q('h1 .ds-chip')), 'Ganada');
  assert.equal(P.n('decideDispute').length, 1);
});

test('[PROVISIONAL] Codex #696 P2-3: a failed case re-read never leaves the old evidence and controls on screen', async () => {
  const srv = server(seedPending); srv.fault.decideDispute = ['drop'];
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  await compose(P, 0, 0);
  P.btn('Confirmar: Ganada').click(); await settle(60);   // never reached the server ⇒ «No pudimos confirmar…» + «Ver la disputa»
  assert.equal(t(P.q('.ds-refuse b')), 'No pudimos confirmar tu decisión');
  srv.fault.getDisputeEvidence = ['drop'];
  P.btn('Ver la disputa').click(); await settle(40);
  assert.equal(t(P.q('.ds-refuse b')), 'No pudimos cargar la disputa');
  assert.equal(P.btn('Continuar'), undefined, 'no decision controls under a failed read');
  assert.equal(P.q('.ds-two'), null, 'no stale evidence');
  P.btn('Reintentar').click(); await settle(40);
  assert.ok(P.btn('Continuar'), 'a good read brings the case back');
});

test('[PROVISIONAL] Codex #696 P2-4: Back during a decide, then reopen — the same dispute is LOCKED with what was submitted; ONE decide', async () => {
  const srv = server(seedPending); const h = hold(); srv.fault.decideDispute = [h.fn];
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  await compose(P, 0, 1);
  P.btn('Confirmar: Ganada').click(); await settle(10);
  P.q('.ds-back').click(); await settle(30);
  await P.row(0);
  assert.equal(P.btn('Continuar'), undefined, 'no fresh step 1');
  assert.deepEqual(P.qa('.ds-codes .ds-opt').map((b) => [b.disabled, b.getAttribute('aria-pressed')]), [[true, 'false'], [true, 'true'], [true, 'false']], 'the submitted sentence, locked');
  assert.equal(P.btn('Confirmar: Ganada').disabled, true);
  h.open(); await settle(60);
  assert.equal(P.n('decideDispute').length, 1);
  assert.equal(t(P.q('h1 .ds-chip')), 'Ganada');
});

test('[PROVISIONAL] Codex #696 P2-5: leaving by the sidebar during a decide — pending() holds the reload; it settles; returning shows the stored outcome', async () => {
  const srv = server(seedPending); const h = hold(); srv.fault.decideDispute = [h.fn];
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  await compose(P, 0, 0);
  P.btn('Confirmar: Ganada').click(); await settle(10);
  P.mods.shell.goto('menu'); await settle(20);
  assert.equal(P.reg().mounted, false, 'premise: unmounted');
  assert.equal(P.reg().pending(), true, 'the unmounted view still holds the reload');
  h.open(); await settle(60);
  assert.equal(P.reg().pending(), false, 'settled from the read-back while away');
  await P.open();
  assert.equal(t(P.q('h1 .ds-chip')), 'Ganada');
  assert.equal(P.reg().canLeave(), true);
});

test('[PROVISIONAL] Codex #696 P2-6: a lost decide, the case reopened meanwhile, the read-back shows the money unverified — no crash; the SUBMITTED selection stays', async () => {
  const srv = server(seedPending); const h = hold();
  srv.fault.decideDispute = [async () => { await h.p; throw new TypeError('Failed to fetch'); }];   // held, then lost on the wire
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  await compose(P, 1, 2);
  P.btn('Confirmar: No aprobada').click(); await settle(10);
  P.q('.ds-back').click(); await settle(30); await P.row(0);   // a fresh case object: its own form has no selection
  srv.fault.getDisputeEvidence = [() => { srv.f.st.disputes.get(srv.ids.k).charge.verified = false; }];
  h.open(); await settle(60);
  assert.equal(t(P.q('.ds-refuse b')), 'No pudimos confirmar tu decisión');
  assert.equal(t(P.qa('.ds-card h3').pop()), 'Decisión: No aprobada');
  assert.deepEqual(P.qa('.ds-codes .ds-opt').map((b) => b.getAttribute('aria-pressed')), ['false', 'false', 'true'], 'the submitted sentence');
});

test('[PROVISIONAL] Codex #696 P2-7: a review whose evidence SHOWS the delivery (the G9 money move) — neutral copy, never «Falta la constancia»', async () => {
  const srv = server(seedPending); srv.f.slaToReview(srv.ids.k);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.tab('En revisión'); await P.row(0);
  assert.equal(t(P.q('.ds-result .ds-rb b')), 'En revisión');
  assert.ok(!P.text().includes('Falta la constancia de entrega'));
  const del = P.qa('.ds-card').find((c) => t(c.querySelector('h3')).startsWith('Entrega'));
  assert.equal(t(del.querySelectorAll('.ds-kv > *')[1]), 'Carlos', 'premise: delivered by Carlos');
});

test('[PROVISIONAL] Codex #696 P2-9 + P3: the 7-step timeline goes vertical on the phone; the «No aprobada» chip has its rose styling', () => {
  const css = readFileSync(join(DIR, 'styles.css'), 'utf8');
  const i = css.indexOf('.ds .ds-tl .ds-s{flex-direction:row'); const mq = css.lastIndexOf('@media', i);
  assert.ok(i > 0 && mq > 0 && css.slice(mq, i).includes('max-width:920px'), 'premise: the phone block');
  assert.ok(/\.ds \.ds-tl\.ds-tl7[^{]*\{grid-template-columns:1fr/.test(css.slice(mq, i + 200)), 'the seven-step selector is overridden at the breakpoint');
  assert.ok(css.includes('.ds .ds-chip.ds-rose{color:var(--rose-text)'), 'the rose chip selector matches what the view emits');
  assert.ok(!/\.ds-chip\.rose\b/.test(css));
});

test('[PROVISIONAL] Codex #697-1: 409 expired, but a PERSON decided first — that stored outcome draws; never «ganada por el restaurante»', async () => {
  const srv = server(seedPending); srv.f.users.set('uAna', { admin: true, driver: false, name: 'Ana M.' });
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  await compose(P, 0, 0);
  Date.now = () => T0 + 3 * H + 11 * 60e3;
  srv.fault.getDisputeEvidence = [() => srv.f.decideAs('uAna', srv.ids.k, 'lost', 'other_lost')];
  P.btn('Confirmar: Ganada').click(); await settle(60);
  assert.equal(t(P.q('h1 .ds-chip')), 'No aprobada');
  assert.ok(!P.text().includes('ganada por el restaurante'), 'no SLA words over a person\'s outcome');
  assert.ok(t(P.q('.ds-result .ds-rb s')).startsWith(`Decidida por Ana${NB}M.`), 'the STORED decider (G3: the other admin\'s name), never its own');
});

test('[PROVISIONAL] Codex #697-1: 409 expired and the dispute MOVED to review — nothing saved, review words, no deadline text (never «null»)', async () => {
  const srv = server(seedPending);
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  await compose(P, 1, 0);
  Date.now = () => T0 + 3 * H + 11 * 60e3;
  srv.fault.getDisputeEvidence = [() => srv.f.slaToReview(srv.ids.k)];
  P.btn('Confirmar: No aprobada').click(); await settle(60);
  assert.equal(t(P.q('.ds-refuse b')), 'No se registró tu decisión');
  assert.ok(t(P.q('.ds-refuse')).includes('pasó a revisión'));
  assert.ok(!P.text().includes('null'), 'no missing value printed');
  assert.ok(!P.text().includes('ganada por el restaurante') && !P.text().includes('terminó el'), 'no outcome, no deadline');
  assert.equal(t(P.q('.ds-due b')), 'Sin plazo');
});

test('[PROVISIONAL] Codex #697-2: an OLDER case read landing after the settlement never undoes it (one read sequence per dispute)', async () => {
  const srv = server(seedPending); const hp = hold(), he = hold(); srv.fault.decideDispute = [hp.fn];
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  await compose(P, 0, 0);
  P.btn('Confirmar: Ganada').click(); await settle(10);
  P.q('.ds-back').click(); await settle(30);
  srv.fault.getDisputeEvidence = [{ late: he.p }];   // the reopen's read: computed now (still pending), delivered last
  await P.row(0);
  hp.open(); await settle(60);                        // the POST lands; the settlement read (newer) draws «Ganada»
  assert.equal(t(P.q('h1 .ds-chip')), 'Ganada');
  he.open(); await settle(40);                        // the older read arrives
  assert.equal(t(P.q('h1 .ds-chip')), 'Ganada', 'the older read is dropped');
  assert.equal(P.btn('Continuar'), undefined, 'no decision controls come back');
});

test('[PROVISIONAL] Codex #697-3: a decision settling while the queue is shown RELOADS that queue (never a stranded skeleton)', async () => {
  const srv = server(seedPending); const hp = hold(); srv.fault.decideDispute = [hp.fn];
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  await compose(P, 0, 0);
  P.btn('Confirmar: Ganada').click(); await settle(10);
  P.q('.ds-back').click(); await settle(30);
  const before = P.n('getDisputes').filter((c) => c.query && c.query.view === 'pending').length;
  hp.open(); await settle(60);
  assert.ok(P.n('getDisputes').filter((c) => c.query && c.query.view === 'pending').length > before, 'the pending queue is read again');
  assert.deepEqual(P.qa('.ds-q .ds-id').map(t), ['#497', '#463', '#441'], 'three still wait; the decided one is gone');
});

test('[PROVISIONAL] Codex #700: account A\'s stale read-back, landing after a switch to B, never settles B\'s decision (read numbers never repeat)', async () => {
  const srv = server(seedPending); srv.f.users.set('uB', { admin: true, driver: false, name: 'Bea L.' });
  const hA = hold(), hB = hold();
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  await compose(P, 0, 0);
  srv.fault.decideDispute = ['drop']; srv.fault.getDisputeEvidence = [{ late: hA.p }];   // A: never reached; A's read-back computed now (pending), held
  P.btn('Confirmar: Ganada').click(); await settle(20);
  srv.f.as('uB'); P.d.dispatchEvent(new P.w.CustomEvent('portal:auth', { detail: { uid: 'uB' } })); await settle(5);   // the account changes
  P.mods.shell.goto('menu'); await settle(20); await P.open(); await P.row(0);
  await compose(P, 1, 0);
  srv.fault.decideDispute = ['afterDrop']; srv.fault.getDisputeEvidence = [{ late: hB.p }];   // B: stored, answer lost; B's read-back (stored «lost») held
  P.btn('Confirmar: No aprobada').click(); await settle(20);
  assert.equal(P.reg().pending(), true, 'premise: B\'s decision waits for its read-back');
  hA.open(); await settle(40);                                                              // A's stale read lands
  assert.equal(P.reg().pending(), true, 'A\'s read settles nothing of B\'s');
  assert.ok(!P.text().includes('No pudimos confirmar'), 'no verdict drawn from A\'s read');
  hB.open(); await settle(40);
  assert.equal(t(P.q('h1 .ds-chip')), 'No aprobada', 'B\'s own read-back draws the stored outcome');
  assert.equal(P.reg().pending(), false);
});

test('[PROVISIONAL] a cancelled order: «Cancelado» is a seventh step, so the timeline lays out seven columns (a fixed class, never a style write)', async () => {
  const srv = server((f, ids) => { ids.c = f.seed({ order_no: 520, brand_name: 'Casa Mía', branch_name: 'Altara', amount_cents: 30000,
    timeline: { new_at: Date.UTC(2026, 10, 26, 1, 21), preparing_at: Date.UTC(2026, 10, 26, 1, 24), cancelled_at: Date.UTC(2026, 10, 26, 1, 40) } }); });
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.row(0);
  const tl = P.q('.ds-tl');
  assert.ok(tl.classList.contains('ds-tl7'), 'seven steps ⇒ the seven-column timeline');
  assert.equal(tl.getAttribute('style'), null, 'no inline style on the timeline');
  assert.deepEqual(P.qa('.ds-tl .ds-s b').map(t), ['Recibido', 'En preparación', 'Listo', 'En camino', 'Entregado', 'Completado', 'Cancelado']);
  assert.equal(P.qa('.ds-tl .ds-ln').length, 6);
});

test('[PROVISIONAL] frames 12 + 13: «No aprobada» states it is final (no credit line); «Vencida» names no decider and shows the restaurant\'s side', async () => {
  const srv = server((f, ids) => {
    ids.e = f.seed({ order_no: 399, brand_name: 'X. Pizza', branch_name: 'Los Próceres', amount_cents: 19000 });
    f.users.set('uAna', { admin: true, driver: false, name: 'Ana M.' });
    f.decideAs('uAna', ids.e, 'lost', 'quality_issue_confirmed', 'El ticket llegó 12 min después de la entrega.');
    ids.d = f.seed({ order_no: 377, brand_name: 'Brasas del Valle', branch_name: 'Centro', amount_cents: 26800, photo_missing: true, reason_code: 'received_as_ordered' });
    f.expire(ids.d);
  });
  const P = await page({ srv });
  await P.signIn(); await P.open(); await P.tab('Resueltas');
  const byNo = (no) => P.qa('.ds-q').findIndex((r) => t(r.querySelector('.ds-id')) === no);
  await P.row(byNo('#399'));
  assert.ok(P.q('.ds-result').classList.contains('ds-rej'));
  assert.ok(t(P.q('.ds-result .ds-rb s')).endsWith('Es definitiva: este cargo no se puede volver a disputar.'));
  assert.equal(P.q('.ds-credit'), null);
  assert.equal(t(P.q('.ds-priv')), 'Nota interna · solo SherpaEl ticket llegó 12 min después de la entrega.');
  P.q('.ds-back').click(); await settle(30); await P.tab('Resueltas');
  await P.row(byNo('#377'));
  assert.equal(t(P.q('.ds-result .ds-rb b')), 'Vencida: ganada por el restaurante');
  assert.equal(t(P.q('.ds-result .ds-rb s')), `Nadie decidió dentro de las 48${NB}h, así que el restaurante gana automáticamente.`);
  assert.ok(!P.text().includes('Decidida por'), 'no decider');
  assert.equal(t(P.qa('.ds-card')[1].querySelector('.ds-nophoto')), 'La foto del restaurante no se pudo adjuntar');
});

test('[PROVISIONAL] the order number is the platform «#N»; a dispute without one shows no number (never the long order id)', async () => {
  const srv = server((f, ids) => { ids.x = f.seed({ order_no: null }); });
  const P = await page({ srv });
  await P.signIn(); await P.open();
  assert.equal(t(P.q('.ds-q .ds-id')), '');
  assert.ok(!P.text().includes('ord_'), 'the order id never leaks as a number');
  await P.row(0);
  assert.equal(t(P.q('h1 .ds-id')), 'Disputa');
});

test('[S10 REAL] G3 «Decidida por …»: a named admin decides in the page ⇒ the REAL decide stores the display name ⇒ «Decidida por Ana López»', async () => {
  const w = await s10World({ adminName: '  Ana López ' });
  const id = await w.open('H1');
  const P = await page({ srv: server(null, w), uid: ADMIN, now: w.c.t });
  await P.signIn(); await P.open(); await P.row(0);
  P.qa('.ds-choice .ds-opt')[0].click(); await settle(5);
  P.btn('Continuar').click(); await settle(5);
  P.qa('.ds-codes .ds-opt')[0].click(); await settle(5);
  P.btn('Confirmar: Ganada').click(); await settle(60);
  assert.equal(w.row(id).decision.by_name, 'Ana López', 'premise: the REAL decide stored the trimmed display name');
  assert.equal(t(P.q('.ds-result .ds-rb s')), `Decidida por Ana${NB}López el ${dayTime(w.row(id).decision.at)}`, '🔴 G3: the decider by name');
});
