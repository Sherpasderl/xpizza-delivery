// «Disputas» (U3, Sherpa-admin; PAY-MK-7 v4 8mjfawbu v…0438, owner-approved 12-05) — the pure decisions that do not depend on the
// S10 response shapes: money, the countdown, dates, the six fixed sentences, the reason labels and the chips.
// Run: node --test xpizza-portal/disputas-logic.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as D from './disputas-logic.js';

const NB = ' ';
const H = 3600e3, M = 60e3;
const NOW = Date.UTC(2026, 11, 2, 17, 22);   // mié 2 dic 2026, 11:22 (Honduras) — the drawing's «now»

test('money: «L 420.00», «L 1 235.50», «L 2 980.00» — a non-breaking unit, thousands by a non-breaking space (MK-7 v4 L())', () => {
  assert.equal(D.money(42000), `L${NB}420.00`);
  assert.equal(D.money(123550), `L${NB}1${NB}235.50`);
  assert.equal(D.money(298000), `L${NB}2${NB}980.00`);
  assert.equal(D.money(0), `L${NB}0.00`);
  assert.equal(D.money(-5), null, 'never a negative or a fraction of a cent');
  assert.equal(D.money(1.5), null);
});

test('the countdown (frames 1, 4): «3 h 10 min», «9 h 45 min», «1 d 6 h», «1 d 21 h»; under 6 h is «soon»; past the deadline ⇒ null', () => {
  assert.deepEqual(D.countdown(NOW + 3 * H + 10 * M, NOW), { text: '3 h 10 min', soon: true });
  assert.deepEqual(D.countdown(NOW + 9 * H + 45 * M, NOW), { text: '9 h 45 min', soon: false });
  assert.deepEqual(D.countdown(NOW + 30 * H, NOW), { text: '1 d 6 h', soon: false });
  assert.deepEqual(D.countdown(NOW + 45 * H + 59 * M, NOW), { text: '1 d 21 h', soon: false }, 'whole hours below a day, never rounded up');
  assert.deepEqual(D.countdown(NOW + 3 * H + 10 * M + 40e3, NOW), { text: '3 h 10 min', soon: true }, 'seconds are floored, never rounded up');
  assert.deepEqual(D.countdown(NOW + 48 * H, NOW), { text: '2 d', soon: false }, 'no «0 h»');
  assert.deepEqual(D.countdown(NOW + 6 * H, NOW), { text: '6 h', soon: false }, 'exactly 6 h is not «soon» (drawn: under 6 h)');
  assert.deepEqual(D.countdown(NOW + 6 * H - 1, NOW).soon, true);
  assert.deepEqual(D.countdown(NOW + 42 * M, NOW), { text: '42 min', soon: true });
  assert.deepEqual(D.countdown(NOW + 30e3, NOW), { text: '1 min', soon: true }, 'under a minute still reads 1 min, never 0');
  assert.equal(D.countdown(NOW, NOW), null);
  assert.equal(D.countdown(NOW - 1, NOW), null);
  assert.equal(D.countdown(null, NOW), null);
});

test('dates in Honduras time, the portal clock (clock12, advisor 12-05): «mié 2 dic», «mié 2 dic, 2:32 p. m.», «7:50 p. m.»', () => {
  const t = Date.UTC(2026, 11, 2, 20, 32);   // mié 2 dic, 14:32 Honduras
  assert.equal(D.day(t), `mié${NB}2${NB}dic`);
  assert.equal(D.dayTime(t), `mié${NB}2${NB}dic, 2:32${NB}p.${NB}m.`);
  assert.equal(D.time(Date.UTC(2026, 10, 27, 1, 50)), `7:50${NB}p.${NB}m.`, 'the day before in UTC, 19:50 in Honduras');
  assert.equal(D.time(Date.UTC(2026, 10, 27, 15, 5)), `9:05${NB}a.${NB}m.`);
  assert.equal(D.day(null), null); assert.equal(D.dayTime(-1), null); assert.equal(D.time(undefined), null);
});

test('the six fixed sentences — one table for both surfaces (MK-6 crop = MK-7 v4, owner 12-05)', () => {
  assert.deepEqual(D.CODES.won, ['evidence_supports_restaurant', 'customer_unresponsive', 'other_won']);
  assert.deepEqual(D.CODES.lost, ['missing_item_confirmed', 'quality_issue_confirmed', 'other_lost']);
  assert.deepEqual([...D.CODES.won, ...D.CODES.lost].map(D.sentence), [
    'La evidencia del pedido respalda tu disputa.', 'El cliente no respondió a la consulta de Sherpa.', 'Sherpa revisó el caso y lo resolvió a tu favor.',
    'Se confirmó que faltó un producto en el pedido.', 'Se confirmó un problema de calidad en el pedido.', 'Sherpa revisó el caso y el cargo se mantiene.']);
  assert.equal(D.sentence('sla_expired'), null, 'no sentence is invented for a code outside the table');
  assert.equal(D.sentence('toString'), null);
  assert.ok(Object.isFrozen(D.CODES) && Object.isFrozen(D.CODES.won));
});

test('reason labels: the ticket codes (admin) and the restaurant\'s reasons (MK-6 frame 2); an unknown code reads «Otro»', () => {
  assert.deepEqual(['missing', 'wrong', 'late', 'other'].map(D.ticketReason), ['Faltó algo', 'Producto equivocado', 'Llegó tarde', 'Otro']);
  assert.deepEqual(['delivered_complete', 'received_as_ordered', 'other'].map(D.merchantReason), ['El pedido se entregó completo', 'El cliente recibió lo que pidió', 'Otro']);
  assert.equal(D.ticketReason('constructor'), 'Otro'); assert.equal(D.merchantReason(null), 'Otro');
});

test('chips: lavender «Pendiente», sky «En revisión», mint «Ganada» / «Vencida», rose «No aprobada» (G6 ruling 12-05; no amber)', () => {
  assert.deepEqual(D.chipOf({ state: 'pending', review: false }), ['lav', 'Pendiente']);
  assert.deepEqual(D.chipOf({ state: 'pending', review: true }), ['sky', 'En revisión']);
  assert.deepEqual(D.chipOf({ state: 'won', expired: false }), ['mint', 'Ganada']);
  assert.deepEqual(D.chipOf({ state: 'won', expired: true }), ['mint', 'Vencida']);
  assert.deepEqual(D.chipOf({ state: 'lost' }), ['rose', 'No aprobada']);
  assert.equal(D.chipOf({ state: 'other' }), null);
});

test('the timeline: six flow steps always (hollow «Sin registro» when absent); «Cancelado» only when present', () => {
  const t = (h, m) => Date.UTC(2026, 10, 27, h + 6, m);
  const six = D.timelineSteps({ new_at: t(19, 21), preparing_at: t(19, 24), ready_at: t(19, 48), out_for_delivery_at: t(19, 52), delivered_at: null, completed_at: null, cancelled_at: null });
  assert.deepEqual(six.map((s) => [s.label, s.time]), [['Recibido', `7:21${NB}p.${NB}m.`], ['En preparación', `7:24${NB}p.${NB}m.`], ['Listo', `7:48${NB}p.${NB}m.`], ['En camino', `7:52${NB}p.${NB}m.`], ['Entregado', null], ['Completado', null]]);
  const seven = D.timelineSteps({ new_at: t(19, 21), cancelled_at: t(19, 30) });
  assert.equal(seven.length, 7); assert.deepEqual(seven[6], { label: 'Cancelado', time: `7:30${NB}p.${NB}m.` });
  assert.equal(D.timelineSteps(null).length, 6, 'no timeline ⇒ six hollow steps');
});

test('[U3 week] «Semana» from the payouts [from, to): the last day is to − 1 ms, Honduras time', () => {
  const NB = '\u00a0', HN = 6 * 3600e3;
  const mon = (y, m, d) => Date.UTC(y, m, d) + HN;   // 00:00 Honduras
  assert.equal(D.week(mon(2026, 10, 23), mon(2026, 10, 30)), `23–29${NB}nov`, 'the drawing: Mon 23 – Sun 29 nov');
  assert.equal(D.week(mon(2026, 10, 30), mon(2026, 11, 7)), `30${NB}nov – 6${NB}dic`, 'across two months');
  assert.equal(D.week(mon(2026, 10, 30), mon(2026, 10, 30)), null, 'an empty span is not a week');
  assert.equal(D.week(null, mon(2026, 10, 30)), null);
});
