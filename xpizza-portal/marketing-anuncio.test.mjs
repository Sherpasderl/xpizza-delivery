// Portal «Marketing» › «Anuncio» — the DRAWING half (marketing-anuncio.js) under a real DOM (jsdom), every server reply from 3a's REAL
// cores at the pinned ref (anuncio-real-world.mjs). Drawn EXACT to v5 + the free-week mockup + the delta «Anuncio as the server works»
// (all owner-approved 12-12); the assertions read the approved strings verbatim. The module is reached ONLY when marketing.js
// SOURCE_GATE drops 'anuncios' — these cells mount its exports directly.
// Run: node --test xpizza-portal/marketing-anuncio.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { DIR } from './marketing-harness.mjs';
import { OWNER, OTHER, T0, W1, W2, RID, freeWorld, world, wire, rq } from './test/fixtures/anuncio-real-world.mjs';
import * as AL from './anuncio-logic.js';

const { JSDOM } = createRequire(join(DIR, '..', 'xpizza-functions', 'package.json'))('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://portal.test/', pretendToBeVisual: true });
for (const k of ['window', 'document', 'Node', 'HTMLElement', 'Event', 'KeyboardEvent', 'MouseEvent', 'CustomEvent']) globalThis[k] = dom.window[k];
const MA = await import('./marketing-anuncio.js');
const N = '\u00a0';
const norm = (s) => String(s).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
const text = (n) => norm(n ? n.textContent : '');
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(cond, what) { for (let i = 0; i < 400; i += 1) { if (cond()) return; await tick(); } assert.fail(`timed out waiting for ${what}`); }
const BRANCHES = [{ rid: 'tb_centro', name: 'Centro', address: 'Col. Palmira' }, { rid: RID, name: 'Los Próceres', address: 'Blvd. Los Próceres' }];
const tok = (uid) => async () => `t-${uid}`;
function open({ scopeRid = RID, branches = BRANCHES } = {}) {
  MA.closeAnuncio(); MA.closeCancel();
  const host = document.createElement('div'); document.body.replaceChildren(host);
  const toasts = []; let done = 0;
  MA.openAnuncio(host, { scopeRid, branches, brandName: 'TB', token: tok(OWNER), toast: (t) => toasts.push(norm(t)), now: () => T0, onDone: () => { done += 1; }, onChangeType: () => {}, onWrite: () => {} });
  return { host, toasts, done: () => done };
}
const rowOf = (host, id) => host.querySelector(`[data-row="${id}"]`);
const rowVal = (host, id) => text(rowOf(host, id).querySelector('.mk5b-val'));
const goBtn = (host) => host.querySelector('.mk5b-go');
const sheet = (host) => host.querySelector('.mk5r-modal');
const sheetRows = (host) => [...sheet(host).querySelectorAll('.mk5r-row')].map((r) => [text(r.querySelector('.mk5r-sl')), text(r.querySelector('.mk5r-sv'))]);
const click = (n) => n.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
const pick = (input) => { input.checked = true; input.dispatchEvent(new dom.window.Event('change', { bubbles: true })); };

test('[REAL] D1 · one branch, eligible, Favorito: locked «Sucursal», the server\'s weeks, the free week preselected (Q1), Requisitos from the SERVED thresholds; «Reservar gratis» books with ONE id and toasts the approved line', async () => {
  const db = await freeWorld();
  const api = wire(db);
  const served = (await api.weeks()).body.eligibility;
  const { host, toasts, done } = open();
  await until(() => rowOf(host, 'req') && !/…/.test(rowVal(host, 'req')), 'the weeks read');
  const br = rowOf(host, 'br');
  assert.ok(br.classList.contains('mk5b-rowlock'), 'D1: the branch row is locked');
  assert.equal(text(br.querySelector('.mk5a-lockval')), 'Los Próceres');
  assert.equal(text(br.querySelector('.mk5a-rhelp')), 'Se reserva para esta sucursal. Para anunciar otra, cambiá de sucursal arriba.');
  const rng = norm(AL.weekRange(W1));
  assert.equal(rowVal(host, 'week'), `${rng} · semana gratis`, 'Q1: the free week preselected on the first bookable week');
  assert.ok([...host.querySelectorAll('.mk5a-wk .mk5a-fr')].some((n) => text(n) === 'Podés usarla gratis'));
  const helps = [...rowOf(host, 'week').querySelectorAll('.mk5b-help')].map(text);
  assert.ok(helps.includes('El anuncio se muestra toda la semana, mientras la sucursal esté abierta. Hay un solo anuncio por semana. Si querés más de una semana, reservá cada una por separado.'));
  assert.ok(helps.includes('Para que todos los restaurantes tengan su turno, podés tener hasta 2 semanas en cualquier período de 4.'), 'capRule, verbatim');
  // Requisitos (copy 9 / 10 / 11 / 12): the server's numbers, never a hard-coded threshold
  click(rowOf(host, 'req').querySelector('.mk5b-rowh'));
  const req = rowOf(host, 'req');
  assert.equal(rowVal(host, 'req'), `Cumple · hoy ${served.rating} con ${served.rating_count} calificaciones`);
  const t = served.thresholds;
  assert.match(text(req.querySelector('.mk5a-co')), new RegExp(`^Esta sucursal cumple\\.Para anunciarse hace falta una calificación de ${String(t.rating_min).replace('.', '\\.')} o más, con suficientes calificaciones, y no haber pausado pedidos más de ${t.paused_max_h_30d} horas en los últimos 30 días\\.`));
  assert.equal(text(req.querySelector('.mk5b-help')), `Si la sucursal pausa pedidos o su calificación baja de ${t.rating_min} durante la semana, el anuncio se oculta mientras dure y la semana se cobra completa. La semana entera se devuelve si Sherpa apaga los anuncios esa semana.`, 'copy 12, owner Q2 (no «solo»)');
  assert.ok(!/solo si/.test(host.textContent));
  assert.equal(goBtn(host).disabled, false);
  click(goBtn(host));
  assert.equal(text(sheet(host).querySelector('.mk5r-mt')), `Reservar la semana ${norm(AL.weekSpan(W1))}`);
  assert.equal(text(sheet(host).querySelector('.mk5r-ms')), 'Revisá antes de confirmar. Esta semana no se cobra.');
  assert.deepEqual(sheetRows(host).map((r) => r[0]), ['Semana', 'Sucursal', 'Semana gratis', 'Si cancelás']);
  assert.deepEqual(sheetRows(host)[1], ['Sucursal', 'Los Próceres']);
  click(sheet(host).querySelector('.mk5r-ok'));
  await until(() => toasts.length, 'the booking');
  assert.deepEqual(toasts, [`Semana ${norm(AL.weekSpan(W1))} reservada. Usaste tu semana gratis.`]);
  assert.equal(done(), 1, 'the list re-reads');
  const list = AL.bookingsView((await api.marketing()).body, T0);
  assert.equal(list.filter((x) => x.week === W1 && x.free).length, 1, '🔴 the real server holds ONE free booking for that week');
});

test('[REAL] D5 · the paid week: «Pagar esta semana» ⇒ the sheet draws the whole-week row (Q2) and the body is { rid, week } only', async () => {
  const db = await freeWorld();
  const api = wire(db);
  const { host, toasts } = open();
  await until(() => host.querySelector('input[name="anpr"]'), 'the price block');
  const paid = [...host.querySelectorAll('input[name="anpr"]')][1];
  pick(paid);
  assert.equal(rowVal(host, 'week'), `${norm(AL.weekRange(W1))} · libre`);
  const fine = [...host.querySelectorAll('.mk5b-foot .mk5b-fine')].map(text);
  assert.equal(fine[0], 'Se descuenta de tu liquidación de esa semana. L 450.00, ISV incluido.');
  assert.match(fine[1], /^Podés cancelar sin costo hasta el (lun|mar|mié|jue|vie|sáb|dom) \d+ [a-z]{3} a las \d\d:\d\d\.$/);
  click(goBtn(host));
  assert.equal(text(sheet(host).querySelector('.mk5r-ms')), 'Revisá antes de confirmar. Esto es lo único que se cobra.');
  assert.equal(text(sheet(host).querySelector('.mk5a-big')), 'L 450.00ISV incluido · se descuenta de tu liquidación de esa semana');
  assert.deepEqual(sheetRows(host).slice(2), [['Cancelar sin costo', `Hasta el ${norm(AL.deadlineWord((await api.weeks()).body.weeks.find((w) => w.week === W1).cancel_until))}`], ['Si el anuncio se oculta', 'La semana se cobra completa']]);
  wire(db);   // the module's calls go to the real core
  const calls = []; const real = globalThis.fetch;
  globalThis.fetch = async (u, o) => { if (String(u).endsWith('/anuncioBook')) calls.push(JSON.parse(o.body)); return real(u, o); };
  click(sheet(host).querySelector('.mk5r-ok'));
  await until(() => toasts.length, 'the booking');
  assert.deepEqual(calls, [{ rid: RID, week: W1 }], '🔴 a paid booking never carries free / booking_id');
  assert.deepEqual(toasts, [`Semana ${norm(AL.weekSpan(W1))} reservada`]);
});

test('D2 · «Todas las sucursales»: nothing preselected, no read issued, «Semana» / «Requisitos» wait, the button is off with copy 6', async () => {
  const db = await freeWorld();
  wire(db);
  const seen = []; const real = globalThis.fetch;
  globalThis.fetch = async (u, o) => { seen.push(String(u)); return real(u, o); };
  const { host } = open({ scopeRid: null });
  await tick();
  assert.deepEqual(seen, [], 'no weeks read before a branch is chosen');
  assert.equal(rowVal(host, 'br'), 'Elegí una sucursal');
  assert.equal(rowVal(host, 'week'), 'Primero elegí una sucursal');
  assert.equal(rowVal(host, 'req'), 'Primero elegí una sucursal');
  assert.deepEqual([...host.querySelectorAll('.mk5b-foot .mk5b-fine')].map(text), ['Elegí una sucursal para continuar.']);
  assert.equal(goBtn(host).disabled, true);
  assert.ok([...rowOf(host, 'br').querySelectorAll('input')].every((i) => !i.checked), 'nothing preselected');
  assert.equal(text(rowOf(host, 'br').querySelector('.mk5b-help')), 'Cada anuncio es para una sola sucursal y se muestra a los clientes dentro de su zona de entrega.');
  assert.equal(host.querySelector('.mk5a-pvmeta'), null, 'the preview shows the name only before a branch');
});

test('[REAL] D3 · a branch that does not qualify: the server\'s reason in one line, the week waits, the button is off with copy 20', async () => {
  const db = await world();   // no ratings yet
  wire(db);
  const { host } = open();
  await until(() => !/…/.test(rowVal(host, 'req')), 'the weeks read');
  assert.equal(rowVal(host, 'req'), 'No cumple todavía · pocas calificaciones');
  assert.equal(rowVal(host, 'week'), 'Disponible al cumplir los requisitos');
  assert.deepEqual([...host.querySelectorAll('.mk5b-foot .mk5b-fine')].map(text), ['Para reservar, la sucursal tiene que cumplir los requisitos.']);
  assert.equal(goBtn(host).disabled, true);
  click(rowOf(host, 'req').querySelector('.mk5b-rowh'));
  assert.equal(text(rowOf(host, 'req').querySelector('.mk5a-co')), 'Todavía no podés anunciar esta sucursal.Esta sucursal tiene 0 calificaciones y hacen falta más para anunciarse.');
});

test('D3b · every Requisitos state renders the approved words; a missing thresholds draws NO number-bearing sentence (never a default)', () => {
  const t = { rating_min: 4.5, min_ratings: 10, paused_max_h_30d: 4 };
  const draw = (e) => {
    MA._anuncioState.wm = { kind: 'ok', price_cents: 45000, eligibility: AL.eligibilityView(e), weeks: [] };
    MA._anuncioState.rid = RID; MA._anuncioState.reading = false; MA._anuncioState.row = 'req'; MA._anuncioState.layer = document.createElement('div');
    MA._anuncioState.ctx = { branches: BRANCHES, scopeRid: RID, brandName: 'TB' };
    return MA._reqRowForTest();
  };
  const r1 = draw({ eligible: false, rating: 4.3, rating_count: 40, reasons: ['rating_below'], thresholds: t });
  assert.equal(text(r1.querySelector('.mk5b-val')), 'No cumple todavía · calificación de 4.3');
  assert.equal(text(r1.querySelector('.mk5a-co')), 'Todavía no podés anunciar esta sucursal.La calificación de esta sucursal es 4.3 y hace falta 4.5 o más.');
  const r2 = draw({ eligible: false, rating: 4.8, rating_count: 40, reasons: ['paused_heavy'], thresholds: t });
  assert.equal(text(r2.querySelector('.mk5b-val')), 'No cumple todavía · pausas de pedidos');
  assert.equal(text(r2.querySelector('.mk5a-co')), 'Todavía no podés anunciar esta sucursal.Esta sucursal pausó pedidos más de 4 horas en los últimos 30 días, estando abierta.');
  const r3 = draw({ eligible: false, rating: 4.3, rating_count: 40, reasons: ['rating_below', 'paused_heavy'], thresholds: t });
  assert.equal(text(r3.querySelector('.mk5b-val')), 'No cumple todavía · 2 requisitos');
  const r4 = draw({ eligible: false, rating: 4.3, rating_count: 40, reasons: ['rating_below'], thresholds: null });
  assert.equal(text(r4.querySelector('.mk5a-co')), 'Todavía no podés anunciar esta sucursal.', '🔴 no threshold served ⇒ no sentence that needs one');
  assert.equal(r4.querySelector('.mk5b-help'), null);
  const r5 = draw({ eligible: false, rating: null, rating_count: 0, reasons: ['config_unavailable'], thresholds: null });
  assert.equal(text(r5.querySelector('.mk5b-val')), 'No disponible');
  assert.equal(text(r5.querySelector('.mk5a-ct')), 'No pudimos revisar los requisitosProbá de nuevo en un momento. Mientras tanto no se puede reservar.');
});

test('[REAL] D8 · another restaurant took the week a moment ago: the sheet stays open with copy 26 + «Elegir otra semana», nothing booked', async () => {
  const db = await freeWorld();
  wire(db);
  const { host } = open();
  await until(() => host.querySelector('input[name="anpr"]'), 'the price block');
  pick([...host.querySelectorAll('input[name="anpr"]')][1]);   // paid
  click(goBtn(host));
  const other = wire(db, 'zt_uno', OTHER);
  const o = await other.book({ week: W1 });
  assert.equal(o.status, 200, `premise: the other restaurant booked ${JSON.stringify(o.body)}`);
  wire(db);
  click(sheet(host).querySelector('.mk5r-ok'));
  await until(() => sheet(host) && sheet(host).querySelector('.mk5a-rose'), 'the refusal');
  assert.equal(text(sheet(host).querySelector('.mk5a-rose')), 'Otro restaurante reservó esa semana hace un momento. No se reservó ni se cobró nada.');
  assert.equal(text(sheet(host).querySelector('.mk5r-ok')), 'Elegir otra semana');
  click(sheet(host).querySelector('.mk5r-ok'));
  await until(() => !sheet(host) && !/…/.test(rowVal(host, 'week')), 'back to the builder, re-read');
  assert.notEqual(MA._anuncioState.week, W1, 'the taken week is no longer the selection');
});

test('cap refusal (D5b): the approved strings, {fecha} = the Monday with its month', () => {
  assert.equal(norm(MA.refusalWords({ code: 'cap_reached', next_week: 'W2027-01-18' }).text), 'Ya tenés 2 semanas en este período de 4. Podés reservar desde la semana del 18 ene, si sigue libre.');
  assert.equal(norm(MA.refusalWords({ code: 'cap_reached', next_week: null }).text), 'Ya tenés 2 semanas en este período de 4. Vas a poder reservar más adelante, cuando se abran nuevas semanas o si cancelás una de las tuyas.');
  assert.equal(MA.refusalWords({ code: 'nope' }).text, 'No se pudo reservar. No se cobró nada. Probá de nuevo.');
});

test('[REAL] D6 / D6b · the list (no «Ventas»): the booked week as «Programada · {semana} · {sucursal}», the free tag, the menu\'s cancel line; cancelling through the sheet toasts the approved line', async () => {
  const db = await freeWorld();
  const api = wire(db);
  const b = await api.book({ week: W2 });
  assert.equal(b.status, 200, 'premise: a paid booking');
  const rows = MA.anuncioRows([{ rid: RID, body: (await api.marketing()).body }], BRANCHES, T0);
  assert.equal(rows.length, 1);
  let menu = null; let cancelled = null;
  const ctx = { rows, on: true, canEdit: true, openMenu: null, onMenu: (id) => { menu = id; }, onView: () => {}, onCancel: (x) => { cancelled = x; }, onBook: () => {} };
  const sec = MA.anuncioSection(ctx);
  assert.deepEqual([...sec.querySelectorAll('.mk5-lh span')].map(text), ['', 'Campaña', 'Estado', 'Semana', ''], 'A6: no «Ventas»');
  const row = sec.querySelector('.mk5-row');
  assert.equal(text(row.querySelector('.mk5-c2')), 'Programada');
  assert.equal(text(row.querySelector('.mk5-c3')), `${norm(AL.weekShort(W2))} · Los Próceres`);
  click(row.querySelector('.mk5-act'));
  const open2 = MA.anuncioSection({ ...ctx, openMenu: menu });
  const items = [...open2.querySelectorAll('[role="menuitem"]')].map(text);
  assert.deepEqual(items, ['Ver', `Cancelar reserva · sin costo hasta el ${norm(AL.deadlineDate(rows[0].cancel_deadline))}`]);
  click(open2.querySelectorAll('[role="menuitem"]')[1]);
  assert.equal(cancelled.id, rows[0].id);
  const host = document.createElement('div'); document.body.replaceChildren(host);
  const toasts = []; let done = 0;
  MA.openCancel(host, cancelled, { token: tok(OWNER), toast: (t) => toasts.push(norm(t)), now: () => T0, onDone: () => { done += 1; } });
  assert.equal(text(host.querySelector('.mk5r-mt')), `Cancelar la reserva ${norm(AL.weekSpan(W2))}`);
  assert.equal(text(host.querySelector('.mk5r-ms')), 'La semana queda libre para otros restaurantes y no se cobra nada.');
  click(host.querySelector('.mk5r-ok'));
  await until(() => toasts.length, 'the cancel');
  assert.deepEqual(toasts, ['Reserva cancelada. No se cobra nada.']);
  assert.equal(done, 1);
  const after = AL.bookingsView((await api.marketing()).body, T0).find((x) => x.id === rows[0].id);
  assert.equal(after.status, 'cancelled', '🔴 the real server cancelled it');
  assert.deepEqual(MA.anuncioRows([{ rid: RID, body: (await api.marketing()).body }], BRANCHES, T0), [], 'a cancelled booking is not listed');
});

test('D7 / D7b + advisor recs 1 / 4 · the detail: ended ⇒ past tense + the whole-week line + «Reservar otra semana»; reserved ⇒ present tense + the cancel action; free ⇒ L 0.00, no help line', () => {
  const base = { id: 'b_abcdefghijkl', rid: RID, branch: 'Centro', cancel_deadline: T0 + 86400000, comp_quarter: null };
  const draw = (x, on = true) => { const d = document.createElement('div'); d.append(...MA.anuncioDetail({ row: x, on, canEdit: true, onBack() {}, onBook() {}, onCancel() {} })); return d; };
  const ended = draw({ ...base, week: 'W2026-11-02', status: 'ended', price_cents: 45000, free: false, cancellable: false });
  assert.deepEqual([...ended.querySelectorAll('h3')].map(text), ['Qué se cobró', 'Cómo estaba armado']);
  assert.deepEqual([...ended.querySelectorAll('.mk5d-r')].map((r) => text(r)), ['Semana del 2 al 8 novL 450.00', 'ISVIncluido', 'Descontado deTu liquidación de esa semana', 'SemanaLun 2 – Dom 8 nov', 'SucursalCentro']);
  assert.equal(text(ended.querySelector('.mk5b-help')), 'La semana se cobra completa, aunque el anuncio se haya ocultado algún día.');
  assert.equal(text(ended.querySelector('.mk5d-btn')), 'Reservar otra semana');
  assert.equal(text(ended.querySelector('.mk5d-meta')), 'Terminada·Anuncio·Semana del 2 al 8 nov · Centro');
  assert.equal(draw({ ...base, week: 'W2026-11-02', status: 'ended', price_cents: 45000, free: false, cancellable: false }, false).querySelector('.mk5d-btn'), null, 'D6c: switched off ⇒ no «Reservar otra semana»');
  const res = draw({ ...base, week: W2, status: 'reserved', price_cents: 45000, free: false, cancellable: true });
  assert.deepEqual([...res.querySelectorAll('h3')].map(text), ['Qué se cobra', 'Cómo está armado'], 'rec 1: present tense for a future week');
  assert.match(text(res.querySelector('.mk5d-btn')), /^Cancelar reserva · sin costo hasta el /);
  const free = draw({ ...base, week: 'W2026-11-23', status: 'ended', price_cents: 0, free: true, comp_quarter: '2026-Q4', cancellable: false });
  assert.deepEqual([...free.querySelectorAll('.mk5d-r')].slice(0, 2).map((r) => text(r)), ['Semana gratis · Favorito SherpaL 0.00', 'Tu liquidaciónSin descuento por este anuncio']);
  assert.equal(free.querySelector('.mk5b-help'), null, 'the free-week detail has no help line');
  const act = MA.anuncioRows([{ rid: RID, body: { ok: true, switches: {}, bookings: [{ id: 'b_abcdefghijkm', week: 'W2026-11-30', status: 'active', price_cents: 45000 }] } }], BRANCHES, T0);
  assert.equal(text(MA.anuncioSection({ rows: act, on: true, canEdit: true, openMenu: act[0].id, onMenu() {}, onView() {}, onCancel() {}, onBook() {} }).querySelector('.mk5-c2')), 'Activa', 'rec 4');
});

test('D6c + rec 5 · the hero: on ⇒ «Anunciá tu restaurante»; off ⇒ copy 23 and no button; the sample card shows the brand name only (no rating, ETA or fee)', () => {
  const on = MA.anuncioHero({ on: true, brandName: 'TB', canEdit: true, priceCents: 45000, onBook() {} });
  assert.equal(text(on.querySelector('.mk5a-vhbtn')), 'Anunciá tu restaurante');
  assert.equal(text(on.querySelector('h2')), 'Arriba de todo en la portada, una semana entera.');
  assert.equal(text(on.querySelector('.mk5a-vhtxt p')), 'Tu restaurante es lo primero que ven los clientes al abrir la app, con tu foto, tu nombre y tu calificación. L 450.00 por semana, ISV incluido.');
  assert.equal(text(on.querySelector('.mk5a-vhinfo')), 'TB', 'rec 5');
  const off = MA.anuncioHero({ on: false, brandName: 'TB', canEdit: true, onBook() {} });
  assert.equal(off.querySelector('.mk5a-vhbtn'), null);
  assert.equal(text(off.querySelector('.mk5a-vhoff')), 'Por ahora no se pueden reservar anuncios. Cuando vuelvan, vas a poder reservar desde acá.');
});

// SBS slot B 12-13 (D6c): the Anuncio's on/off is the server's switches.anuncio_enabled, NEVER the offers switch — with offers ON and the
// Anuncio OFF the real view must draw the hero's off line (the wiring had passed the offers switch, so D6c could not appear)
test('[REAL] D6c wiring · anuncioOnFrom reads switches.anuncio_enabled from the real getMarketing replies; marketing.js passes it (never the offers switch) to the list, the hero and the detail', async () => {
  const CFG = rq('./test/_anuncio-world').CFG;
  const body = async (on) => {
    const db = await world({ on });
    db.set('platform_config/pending_sweep_exit', { at: 1, by: 'op' });   // the offers switch's go-live marker (marketing/config.js)
    const w = await CFG.writeMarketingConfig(db, { expected: 1, config: { offers_enabled: true, anuncio_enabled: on, collections_enabled: false, anuncio_price_cents: 45000, thresholds: { rating_min: 4.5, min_ratings: 10 } }, actor: 'cli:op', now: 2 });
    assert.equal(w.ok, true, `premise: the config writer ${JSON.stringify(w)}`);
    const r = await wire(db).marketing();
    assert.equal(r.status, 200, 'premise: getMarketing answers');
    assert.equal(r.body.switches.offers_enabled, true, 'premise: offers ON');
    return r.body;
  };
  const on = await body(true); const off = await body(false);
  assert.equal(MA.anuncioOnFrom([{ rid: RID, body: on }]), true);
  assert.equal(MA.anuncioOnFrom([{ rid: RID, body: off }]), false, '🔴 offers ON + Anuncio OFF ⇒ the Anuncio is off');
  assert.equal(MA.anuncioOnFrom([{ rid: RID, body: null }, { rid: 'tb_centro', body: on }]), true, 'a readable reply decides');
  assert.equal(MA.anuncioOnFrom([]), false, 'nothing read ⇒ never «on»');
  const src = (await import('node:fs')).readFileSync(join(DIR, 'marketing.js'), 'utf8');
  for (const ctx of ['adListCtx', 'adHeroCtx', 'adDetailCtx']) {
    const line = src.split('\n').find((l) => l.startsWith(`const ${ctx} = `));
    assert.ok(line && /\bon: adOn\(\)/.test(line) && !/on: !S\.off/.test(line), `${ctx} passes the Anuncio switch (adOn()), never the offers switch`);
  }
});

// SBS slot B 12-13 (D1): the locked «Sucursal» row is not a control — the builder rows' hover accent must not light its label
test('D1 · the locked branch row does not react to hover: its label is NOT .mk5b-rlbl (the hover-accent target) but .mk5a-locklbl, same type, no colour rule', () => {
  const css = createRequire(import.meta.url)('node:fs').readFileSync(join(DIR, 'styles.css'), 'utf8');
  MA._anuncioState.wm = null; MA._anuncioState.rid = RID; MA._anuncioState.ctx = { branches: BRANCHES, scopeRid: RID, brandName: 'TB' };
  const { host } = open();
  const lbl = rowOf(host, 'br').querySelector('.mk5b-rowh .mk5b-txt > :first-child');
  assert.equal(text(lbl), 'Sucursal');
  assert.ok(lbl.classList.contains('mk5a-locklbl') && !lbl.classList.contains('mk5b-rlbl'), 'the hover accent (.mk5b-rowh:hover .mk5b-rlbl) does not reach it');
  const rule = /\.mk5a-locklbl\{([^}]*)\}/.exec(css);
  assert.ok(rule && !/color/.test(rule[1]) && /font-weight:700;font-size:14\.5px;line-height:1\.3/.test(rule[1]), 'the row label\'s type, and no colour of its own');
});

// SBS slot B 12-13 (D6): the open «Acciones» menu must be VISIBLE — the shared v5 rule hides .mk5-menu unless it carries mk5-open
// (marketing.js's own menus add it); jsdom applies no CSS, so the class is the contract and the stylesheet rule is read here
test('D6 · the open Acciones menu carries mk5-open (the shared v5 rule shows .mk5-menu ONLY with it); a closed row draws no menu', () => {
  const css = createRequire(import.meta.url)('node:fs').readFileSync(join(DIR, 'styles.css'), 'utf8');
  assert.match(css, /\.mk5-menu\{[^}]*display:none/, 'premise: the shared menu is hidden by default');
  assert.match(css, /\.mk5-menu\.mk5-open\{display:block\}/, 'premise: mk5-open shows it');
  const rows = MA.anuncioRows([{ rid: RID, body: { ok: true, switches: {}, bookings: [{ id: 'b_abcdefghijkm', week: 'W2026-11-30', status: 'active', price_cents: 45000 }] } }], BRANCHES, T0);
  const ctx = { rows, on: true, canEdit: true, onMenu() {}, onView() {}, onCancel() {}, onBook() {} };
  const open = MA.anuncioSection({ ...ctx, openMenu: rows[0].id }).querySelector('[role="menu"]');
  assert.ok(open && open.classList.contains('mk5-menu') && open.classList.contains('mk5-open'), '🔴 the open menu is shown (mk5-open)');
  const its = [...open.querySelectorAll('[role="menuitem"]')];
  assert.ok(its.length && its.every((b) => b.classList.contains('mk5-opt')), 'each item is the shared menu option (mk5-opt), never a bare browser button');
  const act = MA.anuncioRows([{ rid: RID, body: { ok: true, switches: {}, bookings: [{ id: 'b_abcdefghijkn', week: W2, status: 'reserved', price_cents: 45000, cancel_deadline: T0 + 86400000 }] } }], BRANCHES, T0);
  const items2 = [...MA.anuncioSection({ ...ctx, rows: act, openMenu: act[0].id }).querySelectorAll('[role="menuitem"]')];
  assert.deepEqual(items2.map((b) => b.classList.contains('mk5-danger')), [false, true], 'the cancel line is the danger option, as drawn (red)');
  assert.equal(MA.anuncioSection({ ...ctx, openMenu: null }).querySelector('[role="menu"]'), null);
});

// SBS slot B 12-13 (D6 phone, delta mockup): line 1 = the name + the status at the right; line 2 = «{semana} · {sucursal}» with no leading «·»
// (the offers' phone rule puts status on line 2 behind a «·» — the Anuncio list overrides its cells); one list line per item (16c)
test('D6 phone · the Anuncio list places its cells as drawn: status on line 1 at the right, the week · branch on line 2 without a leading «·»', () => {
  const css = createRequire(import.meta.url)('node:fs').readFileSync(join(DIR, 'styles.css'), 'utf8');
  const phone = css.slice(css.indexOf('@media(max-width:920px){\n    .mk5a-list'));
  assert.match(phone, /\.mk5a-list \.mk5-c2\{grid-column:3;grid-row:1;justify-self:end[^}]*\}/, 'status: line 1, right');
  assert.match(phone, /\.mk5a-list \.mk5-c3\{grid-column:2\/-1;grid-row:2[^}]*\}/, 'week · branch: line 2 under the name');
  assert.match(phone, /\.mk5a-list \.mk5-c3::before\{content:none\}/, 'no leading «·»');
  assert.match(phone, /\.mk5a-list \.mk5-c1\{grid-column:2\}/, 'the name keeps column 2 (the status takes column 3)');
});
// SBS slot B 12-13 (D6): with NO offers (only Anuncio rows), the list draws neither the «Ofertas» heading nor the offers' Estado filter
test('D6 · marketing.js draws the offers heading and the filter bar ONLY when there are offers (the Anuncio-only list is as drawn)', () => {
  const src = createRequire(import.meta.url)('node:fs').readFileSync(join(DIR, 'marketing.js'), 'utf8');
  assert.match(src, /if \(S\.offers\.length\) \{ const sect = el\('div', 'mk5-sect'\); sect\.append\(el\('h2', null, 'Ofertas'\)\);/, 'the «Ofertas» section only with offers');
  assert.match(src, /if \(S\.offers\.length\) out\.push\(bar\);/, 'the filter bar (branch + Estado) only with offers: the Anuncio-only list draws none, as D6');
});

// SBS slot B 12-13 (D2 / D4 phone): a short builder (no branch chosen; a held week) left a gap under «Ver vista previa» — the body's one-column
// grid stretched its rows over the fixed-height body (align-content: normal). The phone body packs its rows at the top.
test('D2 phone · the builder body packs its rows at the top (no stretched gap under «Ver vista previa» when the form is short)', () => {
  const css = createRequire(import.meta.url)('node:fs').readFileSync(join(DIR, 'styles.css'), 'utf8');
  assert.match(css, /\n    \.mk5b-body\{grid-template-columns:1fr;gap:0;padding:8px 16px 28px;align-content:start\}/, 'the phone body: align-content:start');
});

// advisor ruling 12-13 (consistent with O2 Q6, DECISIONS.md:4951): no terms sentence on the Anuncio — never promise terms that don't exist.
// It returns, as a LINK, when Sherpa's marketing/advertising terms page exists (owner item before go-live); the code marks the spot.
test('Q6 · the Anuncio draws no terms sentence (builder foot, paid and free; review sheet); the return spot is marked in the source', () => {
  const src = createRequire(import.meta.url)('node:fs').readFileSync(join(DIR, 'marketing-anuncio.js'), 'utf8');
  assert.ok(!/condiciones de marketing|COPY\.terms|\bterms:/.test(src), 'no terms copy left in the Anuncio');
  assert.match(src, /TERMS-RETURN \(O2 Q6\)/, 'the marked spot for the line to come back as a link');
  MA._anuncioState.wm = null; MA._anuncioState.rid = RID; MA._anuncioState.ctx = { branches: BRANCHES, scopeRid: RID, brandName: 'TB' };
  const { host } = open();
  assert.ok(!/condiciones de marketing/.test(host.textContent), 'the builder');
});

// Codex #844-2: every Anuncio price is the SERVER's amount through the shared portal formatter (portal-format money), cents kept — never
// Math.round, never a literal L 450. The REAL config writer at 45123: the builder's price, the paid foot, the confirmation, the stored
// booking and the detail all agree.
test('[REAL] #844-2 · money at 45123: the builder price, the paid foot, the confirmation, the stored booking and the detail all say L 451.23', async () => {
  const db = await freeWorld();
  const CFG = rq('./test/_anuncio-world').CFG;
  const w = await CFG.writeMarketingConfig(db, { expected: 1, config: { offers_enabled: false, anuncio_enabled: true, collections_enabled: false, anuncio_price_cents: 45123, thresholds: { rating_min: 4.5, min_ratings: 10 } }, actor: 'cli:op', now: 2 });
  assert.equal(w.ok, true, `premise: the config writer ${JSON.stringify(w)}`);
  const api = wire(db);
  assert.equal((await api.weeks()).body.price_cents, 45123, 'premise: the server serves 45123');
  const { host, toasts } = open();
  await until(() => host.querySelector('input[name="anpr"]'), 'the price block');
  const paid = [...host.querySelectorAll('input[name="anpr"]')][1];
  assert.match(text(paid.closest('label') || paid.parentElement), /L 451\.23/, '🔴 the builder\'s price');
  pick(paid);
  const fine = [...host.querySelectorAll('.mk5b-foot .mk5b-fine')].map(text);
  assert.equal(fine[0], 'Se descuenta de tu liquidación de esa semana. L 451.23, ISV incluido.', '🔴 the paid foot (was a literal L 450)');
  click(goBtn(host));
  assert.match(text(sheet(host).querySelector('.mk5a-big')), /^L 451\.23ISV incluido/, '🔴 the confirmation (was Math.round ⇒ L 451)');
  wire(db);
  click(sheet(host).querySelector('.mk5r-ok'));
  await until(() => toasts.length, 'the booking');
  const body = (await wire(db).marketing()).body;
  assert.equal(body.bookings.length, 1);
  assert.equal(body.bookings[0].price_cents, 45123, 'the stored amount');
  const rows = MA.anuncioRows([{ rid: RID, body }], BRANCHES, T0);
  const d = document.createElement('div'); d.append(...MA.anuncioDetail({ row: rows[0], on: true, canEdit: true, onBack() {}, onBook() {}, onCancel() {} }));
  assert.match(text(d.querySelector('.mk5d-r')), /L 451\.23$/, '🔴 the detail');
  const src = createRequire(import.meta.url)('node:fs').readFileSync(join(DIR, 'marketing-anuncio.js'), 'utf8').replace(/\/\/[^\n]*/g, '');
  assert.ok(!/Math\.round/.test(src) && !/\b450\b/.test(src), 'no rounding and no literal price in the Anuncio');
});
// the hero has no weeks read: its price is getMarketing's anuncio_price_cents (advisor 12-13, Option A; 3a adds it from the same config read).
// [REAL] 3a merit FINAL a4e9191a8: getMarketing states anuncio_price_cents on every 200 — the weeks reply's price_cents accessor value,
// null when the Anuncio is off; the portal never guesses (null ⇒ the price sentence is left out)
test('[REAL] #844-2 · the hero\'s price: getMarketing\'s anuncio_price_cents through the shared formatter; off ⇒ null ⇒ no price sentence', async () => {
  const db = await freeWorld();
  const CFG = rq('./test/_anuncio-world').CFG;
  const cfg = (on, v) => ({ offers_enabled: false, anuncio_enabled: on, collections_enabled: false, anuncio_price_cents: v, thresholds: { rating_min: 4.5, min_ratings: 10 } });
  assert.equal((await CFG.writeMarketingConfig(db, { expected: 1, config: cfg(true, 45123), actor: 'cli:op', now: 2 })).ok, true, 'premise: the config writer');
  const api = wire(db);
  const body = (await api.marketing()).body;
  assert.equal(body.anuncio_price_cents, 45123, 'the REAL getMarketing serves the price');
  assert.equal((await api.weeks()).body.price_cents, body.anuncio_price_cents, 'the same accessor value as the weeks reply');
  assert.equal(MA.anuncioPriceFrom([{ rid: RID, body }]), 45123, 'the portal reads it as served');
  assert.equal((await CFG.writeMarketingConfig(db, { expected: 2, config: cfg(false, 45123), actor: 'cli:op', now: 3 })).ok, true, 'premise: the Anuncio switched off');
  const off = (await api.marketing()).body;
  assert.equal(off.anuncio_price_cents, null, 'off ⇒ the REAL reply states null');
  assert.equal(MA.anuncioPriceFrom([{ rid: RID, body: off }]), null, 'null ⇒ no price');
  const h = MA.anuncioHero({ on: true, brandName: 'TB', canEdit: true, priceCents: 45123, onBook() {} });
  assert.equal(text(h.querySelector('.mk5a-vhtxt p b')), 'L 451.23 por semana, ISV incluido.');
  const none = MA.anuncioHero({ on: true, brandName: 'TB', canEdit: true, priceCents: null, onBook() {} });
  assert.equal(none.querySelector('.mk5a-vhtxt p b'), null, 'absent ⇒ no price sentence');
  assert.equal(text(none.querySelector('.mk5a-vhtxt p')), 'Tu restaurante es lo primero que ven los clientes al abrir la app, con tu foto, tu nombre y tu calificación.');
  const src = createRequire(import.meta.url)('node:fs').readFileSync(join(DIR, 'marketing.js'), 'utf8');
  assert.match(src.split('\n').find((l) => l.startsWith('const adHeroCtx = ')) || '', /priceCents: anuncioPriceFrom\(/, 'marketing.js hands the hero the served price');
});
// Codex #857 (P3): the portal never guesses a price. Each case starts from the REAL getMarketing reply (a4e9191a8, served at 45123)
// and changes only anuncio_price_cents; the read goes through anuncioPriceFrom into the hero exactly as marketing.js's adHeroCtx does.
const PRICE_BASE = (() => { let b = null; return async () => {
  if (b) return b;
  const db = await freeWorld();
  const CFG = rq('./test/_anuncio-world').CFG;
  const w = await CFG.writeMarketingConfig(db, { expected: 1, config: { offers_enabled: false, anuncio_enabled: true, collections_enabled: false, anuncio_price_cents: 45123, thresholds: { rating_min: 4.5, min_ratings: 10 } }, actor: 'cli:op', now: 2 });
  assert.equal(w.ok, true, 'premise: the config writer');
  b = (await wire(db).marketing()).body;
  assert.equal(b.anuncio_price_cents, 45123, 'premise: the REAL reply serves the price');
  return b;
}; })();
const heroFrom = (body) => MA.anuncioHero({ on: true, brandName: 'TB', canEdit: true, priceCents: MA.anuncioPriceFrom([{ rid: RID, body }]), onBook() {} });
const HERO_PLAIN = 'Tu restaurante es lo primero que ven los clientes al abrir la app, con tu foto, tu nombre y tu calificación.';
const noPrice = (h, why) => {
  assert.equal(h.querySelector('.mk5a-vhtxt p b'), null, why);
  assert.equal(text(h.querySelector('.mk5a-vhtxt p')), HERO_PLAIN, why + ': only the plain line');
};
test('#857 · the hero\'s price ABSENT from the reply (field missing) ⇒ no price sentence, never a guessed amount', async () => {
  const base = await PRICE_BASE();
  assert.equal(text(heroFrom(base).querySelector('.mk5a-vhtxt p b')), 'L 451.23 por semana, ISV incluido.', 'premise: the served price is drawn');
  const { anuncio_price_cents: _drop, ...absent } = base;
  assert.ok(!('anuncio_price_cents' in absent), 'premise: the field is absent');
  assert.equal(MA.anuncioPriceFrom([{ rid: RID, body: absent }]), null, '🔴 absent ⇒ null (never guessed)');
  noPrice(heroFrom(absent), '🔴 absent ⇒ no price sentence');
});
test('#857 · a FRACTIONAL price (45123.5) ⇒ no price sentence', async () => {
  const base = await PRICE_BASE();
  const frac = { ...base, anuncio_price_cents: 45123.5 };
  assert.equal(MA.anuncioPriceFrom([{ rid: RID, body: frac }]), null, '🔴 a non-integer is never shown');
  noPrice(heroFrom(frac), '🔴 fractional ⇒ no price sentence');
});
test('#857 · an OUT-OF-BOUNDS price (below L 1.00, above L 100,000.00, zero, negative) ⇒ no price sentence', async () => {
  const base = await PRICE_BASE();
  for (const v of [99, 10000001, 0, -45123]) {
    const bad = { ...base, anuncio_price_cents: v };
    assert.equal(MA.anuncioPriceFrom([{ rid: RID, body: bad }]), null, `🔴 out of bounds (${v}) ⇒ null`);
    noPrice(heroFrom(bad), `🔴 out of bounds (${v}) ⇒ no price sentence`);
  }
  for (const v of [100, 10000000]) assert.equal(MA.anuncioPriceFrom([{ rid: RID, body: { ...base, anuncio_price_cents: v } }]), v, `the bound ${v} itself is shown`);
});
