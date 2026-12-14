// «Pagos» Anuncio rows (OWNER-APPROVED 12-12, via the advisor): each statement row comes from 3a's REAL writers end to end
// (anuncio-statement-world.mjs at the pinned ref) and pagos-logic.adjustmentRow words it EXACTLY:
//   1 charge      «Anuncio · semana del {d}»                −L 450.00
//   2 comp        «Semana gratis · Favorito Sherpa»         L 0.00   «Anuncio · semana del {d}»
//   3 switch_off  «Anuncio · semana del {d} · sin cobro»    L 0.00   «Sherpa apagó los anuncios esa semana.»
//   4 owner       «Anuncio · semana del {d} · sin cobro»    L 0.00   «Sherpa no cobró esta semana.»
//   5 refund      «Devolución de anuncio · semana del {d}»  +L 450.00
// {d} = the booking week's Monday («7 dic», anuncio-logic.weekStart: one source with the builder). A row whose kind × zero × sign
// disagree draws the existing generic «Ajuste» line (never blank, never a guess). Run: node --test xpizza-portal/pagos-anuncio.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as P from './pagos-logic.js';
import { anuncioStatement, anuncioRow, W1, ST_REF } from './anuncio-statement-world.mjs';

const NB = ' ';
const D = `7${NB}dic`;   // W2026-12-07's Monday
const shown = (a) => a && { label: a.label, sub: a.sub, value: a.value, neg: a.neg, pos: a.pos };
const memo = {}; const world = (k) => (memo[k] || (memo[k] = anuncioStatement(k)));
const RID = 'tb_sur';
const wire = (amount, anuncio, kind = 'anuncio') => ({ kind, order_ref: null, order_no: null, rid: RID, amount_cents: amount, at: null, charge: null, delivered_at: null, anuncio });

test(`premise (3a ${ST_REF}): each world's statement carries exactly ONE Anuncio row in the documented shape`, async () => {
  const want = {
    charge: wire(-45000, { week: W1, gross_cents: 45000 }),
    comp: wire(0, { week: W1, gross_cents: 0, zero: 'comp' }),
    switch_off: wire(0, { week: W1, gross_cents: 0, zero: 'switch_off' }),
    owner: wire(0, { week: W1, gross_cents: 0, zero: 'owner' }),
    refund: wire(45000, { week: W1, gross_cents: 45000 }, 'anuncio_refund'),
  };
  for (const [k, row] of Object.entries(want)) {
    const { body } = await world(k);
    assert.equal(body.adjustments.filter((a) => a.kind === 'anuncio' || a.kind === 'anuncio_refund').length, 1, `${k}: one Anuncio row`);
    assert.deepEqual(anuncioRow(body), row, `premise ${k}: the REAL row`);
  }
});

test('1 charge: «Anuncio · semana del 7 dic» −L 450.00, no small line', async () => {
  assert.deepEqual(shown(P.adjustmentRow(anuncioRow((await world('charge')).body), 0)),
    { label: `Anuncio · semana del ${D}`, sub: '', value: P.signed2(-45000), neg: true, pos: false }, '🔴 row 1');
});
test('2 comp: «Semana gratis · Favorito Sherpa» L 0.00, small line «Anuncio · semana del 7 dic»', async () => {
  assert.deepEqual(shown(P.adjustmentRow(anuncioRow((await world('comp')).body), 0)),
    { label: 'Semana gratis · Favorito Sherpa', sub: `Anuncio · semana del ${D}`, value: P.signed2(0), neg: false, pos: false }, '🔴 row 2');
});
test('3 switch_off: «… · sin cobro» L 0.00, «Sherpa apagó los anuncios esa semana.»', async () => {
  assert.deepEqual(shown(P.adjustmentRow(anuncioRow((await world('switch_off')).body), 0)),
    { label: `Anuncio · semana del ${D} · sin cobro`, sub: 'Sherpa apagó los anuncios esa semana.', value: P.signed2(0), neg: false, pos: false }, '🔴 row 3');
});
test('4 owner: «… · sin cobro» L 0.00, «Sherpa no cobró esta semana.»', async () => {
  assert.deepEqual(shown(P.adjustmentRow(anuncioRow((await world('owner')).body), 0)),
    { label: `Anuncio · semana del ${D} · sin cobro`, sub: 'Sherpa no cobró esta semana.', value: P.signed2(0), neg: false, pos: false }, '🔴 row 4');
});
test('5 refund: «Devolución de anuncio · semana del 7 dic» +L 450.00, no small line', async () => {
  assert.deepEqual(shown(P.adjustmentRow(anuncioRow((await world('refund')).body), 0)),
    { label: `Devolución de anuncio · semana del ${D}`, sub: '', value: P.signed2(45000), neg: false, pos: true }, '🔴 row 5');
});
test('L 0.00 rows are SHOWN (owner 12-12): the zero amount draws «L 0.00», neither neg nor pos', () => {
  assert.equal(P.signed2(0), `L${NB}0.00`, 'the zero value');
});
test('a row whose kind × zero × sign disagree, or whose week is not a week, draws the generic «Ajuste» line with its true amount', async () => {
  const real = anuncioRow((await world('charge')).body);
  const zero = anuncioRow((await world('comp')).body);
  const refund = anuncioRow((await world('refund')).body);
  const cases = [
    ['charge with a positive amount', { ...real, amount_cents: 45000 }],
    ['charge with a zero amount and no zero kind', { ...real, amount_cents: 0 }],
    ['zero kind with money', { ...zero, amount_cents: -45000 }],
    ['an unknown zero kind', { ...zero, anuncio: { ...zero.anuncio, zero: 'later' } }],
    ['a week that is not a week', { ...real, anuncio: { ...real.anuncio, week: '2026-12-07' } }],
    ['no anuncio field', { ...real, anuncio: undefined }],
    ['refund with a negative amount', { ...refund, amount_cents: -45000 }],
    ['refund carrying a zero kind', { ...refund, anuncio: { ...refund.anuncio, zero: 'comp' } }],
  ];
  for (const [what, row] of cases) {
    const a = P.adjustmentRow(row, 0);
    assert.deepEqual([a.label, a.sub, a.value], ['Ajuste', '', P.signed2(row.amount_cents)], `🔴 ${what}`);
  }
});
test('every non-Anuncio row of the REAL statements words exactly as before (the approved MK-5 labels)', async () => {
  for (const k of ['charge', 'refund']) {
    for (const a of (await world(k)).body.adjustments.filter((x) => x.kind !== 'anuncio' && x.kind !== 'anuncio_refund')) {
      const r = P.adjustmentRow(a, 0);
      assert.equal(r.sub, '', `${k}/${a.kind}: no small line`);
      assert.ok(['Reembolso al cliente', 'Reversa de comisión e ISV', 'Crédito por disputa ganada', 'Ajuste'].some((l) => r.label === l || r.label.startsWith(`${l} · `)), `${k}/${a.kind}: ${r.label}`);
    }
  }
});
