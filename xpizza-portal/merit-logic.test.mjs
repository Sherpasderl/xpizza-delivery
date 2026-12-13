// «Tu nivel» v2 — the PURE half against the OWNER-APPROVED MOCKUP-merit-v2.html (12-07, version 1796664459-990d). Each cell is one
// approved frame: its server body (NOTE-merit-getMerchantLevel-shape.md) → the exact Spanish the frame draws.
// Run: node --test xpizza-portal/merit-logic.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as ML from './merit-logic.js';

// NBSP pinned: every expected string writes '~' where the screen must not break (the mockup's NB, 16b)
const T = (x) => (x === null || x === undefined ? x : JSON.parse(JSON.stringify(x).replace(/\u00a0/g, '~')));
const M = { ...ML, model: (b) => T(ML.model(b)), levelsModel: (b) => T(ML.levelsModel(b)) };

const LEVELS = () => ({
  ascenso: { targets: { orders_min: 30, rating_min: 4.2, accept: { p90_s: 600 }, paused_max_s: 14400 },
    benefits: { badge: false, app_section: false, ranking_signal: true, priority_support: false, free_anuncio_week: false } },
  cumbre: { targets: { orders_min: 30, rating_min: 4.5, accept: { p90_s: 300, median_s: 120 }, paused_max_s: 7200 },
    benefits: { badge: true, app_section: true, ranking_signal: true, priority_support: true, free_anuncio_week: true } },
  min_ratings: 10, cumbre_needs_ratings: true,
});
const TO_CUMBRE = (st = {}) => [
  { id: 'orders', value: 41, target: 30, status: st.orders || 'met' },
  { id: 'rating', value: 4.6, secondary: 12, target: 4.5, status: st.rating || 'met' },
  { id: 'accept', value: 360, secondary: 84, target: { p90_s: 300, median_s: 120 }, status: st.accept || 'pending' },
  { id: 'paused', value: 3600, target: 7200, status: st.paused || 'met' }];
const HEAD = (level, x = {}) => ({ month: '2026-12', today: '2026-12-07', days_left: 24, level, ...x });
const F1 = () => HEAD({ current: 'ascenso', computed_from_month: '2026-11', first_compute_date: null },
  { config_version: 3, next: { level: 'cumbre', met: 3, of: 4 }, objectives: TO_CUMBRE(), levels: LEVELS() });
const rowText = (r) => [r.label, r.sub, r.value.main, r.value.sub || null, r.meta.main, r.meta.sub || null, r.state];

test('F1 «Recomendado»: the head, the right figure, the objectives title, and the one-pending step with its closing sentence', () => {
  const m = M.model(F1());
  assert.equal(m.monthLine, 'Diciembre 2026 · hoy es lunes 7');
  assert.deepEqual([m.hero.name, m.hero.sub, m.hero.label, m.hero.figure, m.hero.line],
    ['Recomendado', 'Tu nivel de noviembre', 'Para llegar a Favorito Sherpa el 1~de~enero', '3 de 4', 'objetivos cumplidos · hasta el 31 dic, quedan 24~días']);
  assert.deepEqual([m.objTitle, m.objMeta, m.headMeta], ['Objetivos de diciembre', 'Meta: Favorito Sherpa · hasta el 31 dic', 'Meta Favorito Sherpa']);
  assert.deepEqual(m.rows.map(rowText), [
    ['Pedidos en el mes', 'Pedidos completados por Sherpa', '41', 'pedidos', '30 o más', null, 'Cumplido'],
    ['Calificación', 'Cuenta desde 10 calificaciones', '4.6', '12 calificaciones', '4.5 o más', null, 'Cumplido'],
    ['Aceptación de pedidos', 'Desde que entra hasta que lo aceptás', '9 de 10 en 6 min', 'mediana 1.4 min', '9 de 10 en~5~min', 'mediana 2~min o~menos', 'Pendiente'],
    ['Horas en pausa', 'Con la sucursal en horario de apertura', '1 h', 'en pausa', '2~h o~menos', null, 'Cumplido']]);
  assert.deepEqual(m.rows.map((r) => r.dot), ['mint', 'mint', 'pend', 'mint']);
  assert.deepEqual(m.step, { kind: 'objective', id: 'accept', lead: 'Aceptá cada pedido en menos de ', strong: '5~minutos', tail: '. Hoy 9 de 10 entran en 6. Es lo único que te separa de Favorito Sherpa el 1~de~enero.' });
  assert.equal(m.levelsLink, true);
});

test('F2 «Favorito Sherpa»: next.keep ⇒ «Para seguir en…» and the keep step', () => {
  const b = F1(); b.level.current = 'cumbre'; b.next = { level: 'cumbre', met: 4, of: 4, keep: true }; b.objectives = TO_CUMBRE({ accept: 'met' });
  const m = M.model(b);
  assert.deepEqual([m.hero.name, m.hero.label, m.hero.figure], ['Favorito Sherpa', 'Para seguir en Favorito Sherpa el 1~de~enero', '4 de 4']);
  assert.deepEqual(m.step, { kind: 'keep', text: 'Seguí así: con esto seguís en Favorito Sherpa el 1~de~enero.' });
});

test('F3 «Estándar»: toward Recomendado; two pending ⇒ the accept step WITHOUT the closing sentence; no median target ⇒ no median meta', () => {
  const b = HEAD({ current: 'base', computed_from_month: '2026-11', first_compute_date: null }, { config_version: 3, next: { level: 'ascenso', met: 2, of: 4 }, levels: LEVELS(),
    objectives: [{ id: 'orders', value: 22, target: 30, status: 'pending' }, { id: 'rating', value: 4.4, secondary: 14, target: 4.2, status: 'met' },
      { id: 'accept', value: 840, secondary: 150, target: { p90_s: 600 }, status: 'pending' }, { id: 'paused', value: 1800, target: 14400, status: 'met' }] });
  const m = M.model(b);
  assert.deepEqual([m.hero.name, m.hero.label, m.hero.figure, m.headMeta], ['Estándar', 'Para llegar a Recomendado el 1~de~enero', '2 de 4', 'Meta Recomendado']);
  assert.deepEqual(m.rows.map(rowText)[2], ['Aceptación de pedidos', 'Desde que entra hasta que lo aceptás', '9 de 10 en 14 min', 'mediana 2.5 min', '9 de 10 en~10~min', null, 'Pendiente']);
  assert.deepEqual(m.rows.map(rowText)[3].slice(2, 5), ['0.5 h', 'en pausa', '4~h o~menos']);
  assert.equal(m.step.tail, '. Hoy 9 de 10 entran en 14.');
  assert.equal(m.step.strong, '10~minutos');
});

test('F4: the last good level is two months old ⇒ labelled with its month + «el de {mes anterior} todavía no~está~listo»', () => {
  const b = F1(); b.month = '2027-01'; b.today = '2027-01-07'; b.objectives = TO_CUMBRE({ orders: 'pending' }); b.next = { level: 'cumbre', met: 2, of: 4 };
  const m = M.model(b);
  assert.equal(m.monthLine, 'Enero 2027 · hoy es jueves 7');
  assert.deepEqual([m.hero.sub, m.hero.label, m.hero.line], ['Tu nivel de noviembre · el de diciembre todavía no~está~listo', 'Para llegar a Favorito Sherpa el 1~de~febrero', 'objetivos cumplidos · hasta el 31 ene, quedan 24~días']);
  assert.equal(m.objTitle, 'Objetivos de enero');
});

test('F5 new restaurant: the owner\'s line, «Primer cálculo», real statuses (insufficient rating), the new step with {inicio} derived on the client', () => {
  const b = HEAD({ current: null, computed_from_month: null, first_compute_date: '2027-02-01' }, { config_version: 3, next: { level: 'ascenso', met: 2, of: 4 }, levels: LEVELS(),
    objectives: [{ id: 'orders', value: 6, target: 30, status: 'pending' }, { id: 'rating', value: null, secondary: 6, target: 4.2, status: 'insufficient' },
      { id: 'accept', value: 420, secondary: 90, target: { p90_s: 600 }, status: 'met' }, { id: 'paused', value: 0, target: 14400, status: 'met' }] });
  const m = M.model(b);
  assert.deepEqual([m.hero.kind, m.hero.name, m.hero.sub, m.hero.label, m.hero.figure, m.hero.line],
    ['new', 'Todavía sin nivel', 'Tu primer nivel llega el 1~de~febrero, con tu primer mes completo en~Sherpa.', 'Primer cálculo', '1 feb', 'con los pedidos de enero']);
  assert.deepEqual(m.rows.map(rowText)[1], ['Calificación', 'Cuenta desde 10 calificaciones', 'Faltan 4 calificaciones', 'tenés 6 de 10', '4.2 o más', null, null]);
  assert.deepEqual(m.rows.map((r) => r.dot), ['pend', null, 'mint', 'mint'], 'v2: a new restaurant\'s rows show their real statuses');
  assert.deepEqual(m.step, { kind: 'new', text: 'Empezá a recibir pedidos por Sherpa. Tus pedidos cuentan desde el 1~de~enero; el 1~de~febrero verás tu primer nivel aquí.' });
});

test('F6 no level, no date: the neutral line; the right label promises no date; no step card', () => {
  const b = F1(); b.level = { current: null, computed_from_month: null, first_compute_date: null }; b.next = { level: 'ascenso', met: 3, of: 4 };
  const m = M.model(b);
  assert.deepEqual([m.hero.kind, m.hero.name, m.hero.sub, m.hero.label, m.hero.figure],
    ['none', 'Sin nivel por ahora', 'No hay un nivel vigente para esta sucursal. Los niveles se calculan cada~1~del~mes, con el mes anterior completo.', 'Para llegar a Recomendado', '3 de 4']);
  assert.equal(m.step, null);
});

test('F7 progress degraded: the level stays; no figure, rows, step or levels link; the calm note', () => {
  const b = HEAD({ current: 'ascenso', computed_from_month: '2026-11', first_compute_date: null }, { progress: null, degraded: ['progress'] });
  const m = M.model(b);
  assert.deepEqual([m.hero.name, m.hero.sub, m.hero.label, m.hero.figure], ['Recomendado', 'Tu nivel de noviembre', '', '']);
  assert.deepEqual([m.rows, m.step, m.levelsLink, m.degraded], [null, null, false, true]);
  assert.deepEqual([m.objTitle, M.mCopy('degTitle'), M.mCopy('degBody')], ['Objetivos de diciembre', 'No pudimos cargar tus objetivos de este mes.', 'Tu nivel sigue igual. Probá de nuevo en un momento.']);
});

test('F7 for a NEW restaurant (progress degraded): the owner\'s line stays, but no right figure — not even «Primer cálculo» (build notes: progress null ⇒ no right figure)', () => {
  const m = M.model(HEAD({ current: null, computed_from_month: null, first_compute_date: '2027-02-01' }, { progress: null, degraded: ['progress'] }));
  assert.deepEqual([m.hero.kind, m.hero.name, m.hero.label, m.hero.figure, m.hero.line, m.step, m.rows], ['new', 'Todavía sin nivel', '', '', '', null, null]);
});

test('F8 every status: no_data «Aún sin datos este mes» with no dot; pending grey; met mint', () => {
  const b = F1(); b.objectives = TO_CUMBRE({ orders: 'no_data' }); b.objectives[0].value = null;
  const r = M.model(b).rows[0];
  assert.deepEqual([r.value.main, r.value.sub || null, r.dot, r.state], ['Aún sin datos este mes', null, null, null]);
});

test('the step for paused / orders / rating (OWNER 12-12, the 3 strings as proposed): the target in bold; «Es lo único…» only when the other three are met', () => {
  const step = (first, x = {}) => { const b = F1(); b.objectives = TO_CUMBRE({ accept: 'met', [first]: 'pending', ...x }); return M.model(b).step; };
  const b2 = F1(); b2.objectives = TO_CUMBRE({ accept: 'met', paused: 'pending' }); b2.objectives[3].value = 9000;
  assert.deepEqual(M.model(b2).step, { kind: 'objective', id: 'paused', lead: 'Mantené la sucursal en pausa ', strong: '2~h', tail: ' o menos en el mes. Llevás 2.5 h. Es lo único que te separa de Favorito Sherpa el 1~de~enero.' });
  assert.deepEqual(step('orders'), { kind: 'objective', id: 'orders', lead: 'Llegá a ', strong: '30', tail: ' pedidos completados este mes. Llevás 41. Es lo único que te separa de Favorito Sherpa el 1~de~enero.' });
  assert.deepEqual(step('rating'), { kind: 'objective', id: 'rating', lead: 'Subí tu calificación a ', strong: '4.5', tail: ' o más. Hoy tenés 4.6. Es lo único que te separa de Favorito Sherpa el 1~de~enero.' });
  assert.equal(step('orders', { rating: 'pending' }).tail, ' pedidos completados este mes. Llevás 41.', 'two pending ⇒ no closing sentence');
  assert.equal(step('orders', { rating: 'insufficient' }).tail, ' pedidos completados este mes. Llevás 41.', 'an insufficient rating also blocks ⇒ never «Es lo único»');
  assert.equal(step('paused', { orders: 'pending' }).id, 'paused', 'the order: accept → paused → orders → rating');
});

test('a body that is not the §2.4 shape ⇒ null (the page shows its error state)', () => {
  assert.equal(M.model(null), null);
  assert.equal(M.model({ ...F1(), month: 'x' }), null);
  const b = F1(); b.objectives = b.objectives.slice(0, 3); assert.equal(M.model(b), null);
  const c = F1(); c.level.current = 'oro'; assert.equal(M.model(c), null);
});

test('F10 / F10b the levels page: the marks, the benefits matrix from the server\'s booleans (Q1: Recomendado = ranking only), the targets, the fine print', () => {
  const L = M.levelsModel(F1());
  assert.deepEqual(L.marks.map((x) => [x.name, x.line]), [['Estándar', 'Todos los restaurantes empiezan aquí.'], ['Recomendado', 'Buen servicio, mes a mes.'], ['Favorito Sherpa', 'Los estándares de calidad de Sherpa.']]);
  assert.deepEqual([L.current, L.nowChip, L.nowMob], ['ascenso', 'Tu nivel de noviembre', 'Tu nivel de noviembre:']);
  assert.deepEqual(L.benefits.map((x) => [x.label, x.sub || null, x.cells]), [
    ['Distintivo «Favorito Sherpa» en tu tarjeta de la app', null, [false, false, true]],
    ['Sección «Favorito Sherpa» en la portada de la app', null, [false, false, true]],
    ['Señal de calidad en el ranking', 'La misma regla para todos; nunca se paga', [false, true, true]],
    ['Soporte prioritario de Central', null, [false, false, true]],
    ['Una semana de Anuncio gratis por trimestre', 'L~450, ISV incluido', [false, false, true]]]);
  assert.deepEqual(L.objectives.map((o) => [o.label, o.cells.map((c) => [c.main, c.sub || null])]), [
    ['Pedidos en el mes', [['Sin mínimo', null], ['30 o más', null], ['30 o más', null]]],
    ['Calificación', [['—', null], ['4.2 o más', null], ['4.5 o más', null]]],
    ['Aceptación de pedidos', [['—', null], ['9 de 10 en~10~min', null], ['9 de 10 en~5~min', 'mediana 2~min o~menos']]],
    ['Horas en pausa', [['—', null], ['4~h o~menos', null], ['2~h o~menos', null]]]]);
  assert.equal(L.objectives[3].sub, 'Con la sucursal abierta', 'the levels page says «abierta» (approved F10b)');
  assert.deepEqual([L.fineBen, L.fineObj], ['Tu nivel se revisa cada noche; si se corrige un dato del mes, tu nivel se actualiza.',
    'Con menos de 10 calificaciones podés llegar a Recomendado, pero no a Favorito Sherpa. Todo se calcula el~1~de cada mes, hora de~Honduras.']);
  const n = F1(); n.level.current = null; assert.deepEqual([M.levelsModel(n).current, M.levelsModel(n).nowMob], [null, null], 'no chip when current is null');
  assert.equal(M.levelsModel({ ...F1(), levels: undefined }), null);
});

// Codex #820 P2-3: «Seguí así» promises the level only when the needed objectives are actually MET (the server's own next.met === next.of
// and nothing pending); an empty month (no_data) or an insufficient rating never promises it ⇒ no step card
test('Codex #820-3 keep: no_data or insufficient never promises «Seguí así»; all met does', () => {
  const keep = (objs, met) => { const b = F1(); b.level.current = 'cumbre'; b.next = { level: 'cumbre', met, of: 4, keep: true }; b.objectives = objs; return M.model(b).step; };
  const ND = TO_CUMBRE().map((o) => ({ ...o, status: 'no_data', value: null, secondary: null }));
  assert.equal(keep(ND, 0), null, '🔴 an empty month never promises the level');
  assert.equal(keep(TO_CUMBRE({ accept: 'met', rating: 'insufficient' }).map((o) => (o.id === 'rating' ? { ...o, value: null, secondary: 6 } : o)), 3), null, '🔴 an insufficient rating never promises Favorito Sherpa');
  assert.deepEqual(keep(TO_CUMBRE({ accept: 'met' }), 4), { kind: 'keep', text: 'Seguí así: con esto seguís en Favorito Sherpa el 1~de~enero.' }, 'all met: the keep line');
});
// Codex #820 P2-4: the approved accept line names the p90 target; when only the MEDIAN misses (p90 already within its target) the
// step card says the OWNER-APPROVED median line (12-12): «Aceptá la mitad de tus pedidos en menos de 2 minutos. Hoy la mitad entra en 3.»
test('Codex #820-4 accept: a median-only miss draws the approved median line; a p90 miss draws the approved p90 line', () => {
  const b = F1(); b.objectives = TO_CUMBRE().map((o) => (o.id === 'accept' ? { ...o, value: 240, secondary: 180 } : o));   // p90 4 min ≤ 5; median 3 > 2
  assert.deepEqual(M.model(b).step, { kind: 'objective', id: 'accept', lead: 'Aceptá la mitad de tus pedidos en menos de ', strong: '2~minutos',
    tail: '. Hoy la mitad entra en 3. Es lo único que te separa de Favorito Sherpa el 1~de~enero.' }, '🔴 the median line, never «Aceptá cada pedido en menos de 5 minutos»');
  const nm = F1(); nm.objectives = TO_CUMBRE().map((o) => (o.id === 'accept' ? { ...o, value: 240, secondary: null } : o));
  assert.equal(M.model(nm).step, null, 'p90 within target and no median served: no line (never a guess)');
  assert.equal(M.model(F1()).step.id, 'accept', 'a p90 miss (6 min > 5): the approved line');
});
