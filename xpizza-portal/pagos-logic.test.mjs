// «Pagos» (U1) — the pure decisions (pagos-logic.js), fed by 3a's REAL reads PINNED at S10 FINAL 61f0e8c7b (S11 + S7 + S8b + S8b-L + S10)
// over worlds built by 3a's OWN shared test worlds (pagos-s10-world.mjs: a snapshot, imported, never copied). [S10 REAL] cells read real
// answers (no field is patched in); the few pure cells pin a formatter or a guard on an input no real world can produce (marked).
// Run: node --test xpizza-portal/pagos-logic.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as P from './pagos-logic.js';
import * as WD from './pagos-s10-world.mjs';

const NB = '\u00a0';
const { PAYEE, W, T0, H, DAY, ACCOUNT } = WD;
const DL = WD.DL();
const memo = (f) => { let v = null; return () => (v || (v = f())); };
const BASE = memo(() => WD.base());
const PAID = memo(() => WD.paid());
const CHAIN = memo(() => WD.chain());
const rangeOf = (id) => { const b = DL.weekBounds(id); return P.weekRange(b.start, b.end); };
const ok = async (w, fn, q, who = 'ownerX1') => { const r = await w.call(fn, { payee_id: PAYEE, ...q }, who); assert.equal(r.status, 200, `premise: ${fn} ${JSON.stringify(r.body)}`); return r.body; };
const weekOf = async (w, wk = W) => (await ok(w, 'getPagos', {})).weeks.find((x) => x.week_id === wk);
// an instant on a Honduras day 'YYYY-MM-DD': its first and last millisecond
const hnStart = (day) => Date.parse(`${day}T00:00:00Z`) + 6 * H;

test('the world: 3a\'s REAL reads at S10 FINAL — the snapshot pin', () => {
  assert.equal(WD.PIN, '1cb32bbd9');
});

test('money: «L 44,880.60», a true minus, always two decimals, one non-breaking unit; a non-integer draws nothing', () => {
  assert.equal(P.lempiras2(4488060), `L${NB}44,880.60`);
  assert.equal(P.lempiras2(-86000), `−L${NB}860.00`);
  assert.equal(P.lempiras2(5), `L${NB}0.05`);
  assert.equal(P.lempiras2(0), `L${NB}0.00`);
  assert.equal(P.lempiras2(123456789012), `L${NB}1,234,567,890.12`);
  assert.equal(P.signed2(31200), `+L${NB}312.00`);
  assert.equal(P.signed2(-48500), `−L${NB}485.00`);
  for (const v of [null, undefined, 1.5, NaN, '100']) assert.equal(P.lempiras2(v), '', String(v));
});

test('weeks read in Honduras time; the server\'s END is exclusive (the next Monday 00:00); a pay DAY is drawn as that HN day', () => {
  const { start, end } = DL.weekBounds('W2026-11-23');
  assert.equal(P.weekRange(start, end), `23${NB}–${NB}29${NB}nov`);
  const x = DL.weekBounds('W2026-10-26'); assert.equal(P.weekRange(x.start, x.end), `26${NB}oct${NB}–${NB}1${NB}nov`);
  const y = DL.weekBounds('W2026-12-28'); assert.equal(P.weekRange(y.start, y.end), `28${NB}dic${NB}–${NB}3${NB}ene`);
  assert.equal(P.dayDate(start), `lun${NB}23${NB}nov`);
  assert.equal(P.weekRange(end, start), '', 'an inverted range draws nothing');
  assert.equal(P.dayOf('2026-12-18'), `vie${NB}18${NB}dic`);
  assert.equal(P.dayOf('18/12/2026'), '', 'not a day ⇒ nothing');
  assert.equal(P.hnDay(hnStart('2026-12-18')), '2026-12-18'); assert.equal(P.hnDay(hnStart('2026-12-18') - 1), '2026-12-17', 'HN midnight is the boundary');
});

test('[S10 REAL] access: owner ⇒ ok; a manager WITHOUT payouts.read ⇒ denied with the razón social; a stranger ⇒ denied; an outage ⇒ error (never «sin acceso»)', async () => {
  const w = await BASE();
  assert.deepEqual(P.accessState(await w.call('pagosAccess', {}, 'ownerX1')),
    { kind: 'ok', payees: [{ payee_id: PAYEE, razon_social: 'Pizzas del Valle S. de R.L.', brand_name: 'X. Pizza', role: 'owner', brand_ids: ['x_pizza'] }] });
  assert.deepEqual(P.accessState(await w.call('pagosAccess', {}, 'mgrPay1')).payees.map((p) => p.role), ['manager']);
  assert.deepEqual(P.accessState(await w.call('pagosAccess', {}, 'mgrNo01')), { kind: 'denied', razon_social: 'Pizzas del Valle S. de R.L.' });
  assert.equal(P.accessState(await w.call('pagosAccess', {}, 'stranger')).kind, 'denied');
  const down = await WD.base({ readFail: (p) => p.startsWith('brand_members/x_pizza/owners') });   // PA-503's own outage
  const outage = await down.call('pagosAccess', {}, 'ownerX1');
  assert.equal(outage.status, 503, 'premise: the REAL core answers an authorization-read outage with 503');
  assert.deepEqual(P.accessState(outage), { kind: 'error' });
  assert.deepEqual(P.accessState({ transport: true }), { kind: 'error' });
  assert.deepEqual(P.accessState({ status: 200, body: { payees: [] } }), { kind: 'error' }, 'an empty 200 is not «no access»');
  assert.deepEqual(P.accessState({ status: 200, body: { payees: [{ payee_id: 'x', role: 'owner' }] } }), { kind: 'error' }, 'a malformed payee is never shown');
});

test('[S10 REAL] the list (S7): an open week ⇒ the sky chip «Pendiente de pago · Se paga el vie 18 dic», «Próximo pago» + «Se envía»; the masked bank in ONE place', async () => {
  const w = await BASE();
  const body = await ok(w, 'getPagos', {});
  const wk = body.weeks[0];
  assert.deepEqual(wk.payment, { state: 'open', obligation_cents: w.obligation, pay_on: '2026-12-18', paid_at: null }, 'premise: S7 FINAL\'s week payment (pay_on an HN day)');
  const row = P.weekRow(wk, w.c.t);
  assert.deepEqual(row, { week_id: W, range: rangeOf(W), amount: P.lempiras2(w.obligation), neg: false, held: false, orders: 2,
    chip: { tone: 'sky', text: 'Pendiente de pago', note: `Se paga el vie${NB}18${NB}dic` } });
  assert.deepEqual(P.headerFigures(body, w.c.t), [
    { key: 'proximo', label: 'Próximo pago', value: P.lempiras2(w.obligation), sub: `Semana ${rangeOf(W)}` },
    { key: 'envia', label: 'Se envía', value: `vie${NB}18${NB}dic`, sub: 'Por transferencia bancaria' },
    { key: 'cuenta', label: 'Cuenta', value: `BAC${NB}·${NB}****6789`, sub: 'Pizzas del Valle S. de R.L.' }]);
  assert.ok(!JSON.stringify([P.headerFigures(body, w.c.t), row]).includes(ACCOUNT), 'the full account never reaches the screen');
  assert.equal(P.bankLine({ bank_name: 'BAC', account_last4: '12345' }), null, 'only a 4-digit tail');
  assert.equal(P.bankLine(null), null);
});

test('[S10 REAL] O-1 boundary (advisor 12-08): the pay day itself still says «Se paga el …»; from the next HN day, unpaid ⇒ «Pendiente de pago» with NO date', async () => {
  const w = await BASE();
  const body = await ok(w, 'getPagos', {}); const p = body.weeks[0].payment;
  const last = hnStart(p.pay_on) + DAY - 1; const next = hnStart(p.pay_on) + DAY;
  assert.deepEqual(P.paymentChip(p, last), { tone: 'sky', text: 'Pendiente de pago', note: `Se paga el vie${NB}18${NB}dic` }, 'today = pay_on (its last minute)');
  assert.deepEqual(P.paymentChip(p, next), { tone: 'sky', text: 'Pendiente de pago', note: '' }, 'the day after: no date');
  assert.deepEqual(P.headerFigures(body, last).map((f) => f.key), ['proximo', 'envia', 'cuenta']);
  assert.deepEqual(P.headerFigures(body, next).map((f) => f.key), ['proximo', 'cuenta'], 'no «Se envía» once the day passed');
  assert.equal(P.paymentTimeline(p, rangeOf(W), null, last)[1].title, `Se paga el vie${NB}18${NB}dic`);
  assert.equal(P.paymentTimeline(p, rangeOf(W), null, next)[1].title, 'Pendiente de pago');
});

test('[S10 REAL] reserved reads as pending; paid ⇒ the mint «Pagado el …» from paid_at; no «Próximo pago» once nothing is open', async () => {
  const r = await WD.reserved();
  const rp = (await weekOf(r)).payment;
  assert.equal(rp.state, 'reserved', 'premise: reserved by the REAL owner CLI batch');
  assert.equal(P.paymentChip(rp, r.c.t).text, 'Pendiente de pago');
  const w = await PAID();
  const body = await ok(w, 'getPagos', {}); const p = body.weeks[0].payment;
  assert.deepEqual([p.state, Number.isSafeInteger(p.paid_at)], ['paid', true], 'premise: paid by the REAL confirm');
  assert.deepEqual(P.paymentChip(p, w.c.t), { tone: 'mint', text: `Pagado el ${P.dayDate(p.paid_at)}`, note: '' });
  assert.deepEqual(P.headerFigures(body, w.c.t).map((f) => f.key), ['cuenta']);
});

test('[S10 REAL] the HELD row (O-2): the week after the chain head, overdue and not committed ⇒ «Por confirmar», the lavender chip', async () => {
  const w = await WD.held();
  const weeks = (await ok(w, 'getPagos', {})).weeks;
  assert.deepEqual(weeks.map((x) => [x.week_id, x.held]), [[w.W1, true], [W, false]], 'premise: S7 FINAL\'s synthetic held row');
  const held = P.weekRow(weeks[0], w.c.t);
  assert.deepEqual([held.held, held.amount, held.chip.tone, held.chip.text], [true, 'Por confirmar', 'lav', 'Semana en revisión'], 'O-2: opens frame 5, no getStatement');
});

test('chips: guards no real world here produces — a negative obligation ⇒ «Saldo a favor de Sherpa»; zero ⇒ none (O-3); malformed ⇒ none (pure)', async () => {
  const p = (await weekOf(await BASE())).payment;   // a REAL payment, one field changed per case
  assert.deepEqual(P.paymentChip({ ...p, obligation_cents: -86000 }, 0), { tone: 'neu', text: 'Saldo a favor de Sherpa', note: 'Se descuenta de la próxima semana' });
  assert.equal(P.paymentChip({ ...p, obligation_cents: 0 }, 0), null, 'O-3');
  assert.equal(P.paymentChip(null, 0), null);
  for (const bad of [{ state: 'mystery' }, { obligation_cents: 1.5 }, { state: 'paid', paid_at: null }]) assert.equal(P.paymentChip({ ...p, ...bad }, 0), null, JSON.stringify(bad));
  assert.deepEqual(P.paymentChip({ ...p, pay_on: 1797000000000 }, 0).note, '', 'a pay_on that is not an HN day ⇒ no date, never guessed');
  const now = (await BASE()).c.t;   // before the real pay day, so only the day's SHAPE can refuse it
  for (const bad of ['2026-12-18T00:00:00Z', '18/12/2026', '2026-12-1']) assert.equal(P.paymentChip({ ...p, pay_on: bad }, now).note, '', `a pay_on that is not an HN day (${bad}) ⇒ no date, never guessed`);
});

test('[S10 REAL] Conciliación: getStatement\'s block foots (opening + movements − sent = closing); the send day from the WEEK ROW; O-4 names the one contributing week', async () => {
  const w = await BASE();
  const st = await ok(w, 'getStatement', { week_id: W });
  assert.deepEqual(Object.keys(st.payment).sort(), ['closing_cents', 'movements_cents', 'opening_cents', 'opening_week_id', 'sent'], 'premise: the block carries no state / dates');
  const wp = (await weekOf(w)).payment;
  const r = P.reconciliation(st.payment, wp, rangeOf, w.c.t);
  assert.deepEqual(r.lines.map((l) => [l.label, l.value, l.sub]), [
    ['Saldo anterior', `L${NB}0.00`, ''], ['Movimientos de la semana', P.signed2(w.obligation), ''], ['Pagos enviados', `L${NB}0.00`, `Se envía el vie${NB}18${NB}dic`]]);
  assert.deepEqual([r.total.label, r.total.value, r.total.sub], ['Saldo final', P.lempiras2(w.obligation), '']);
  assert.equal(P.reconciliation(st.payment, null, rangeOf, w.c.t).lines[2].sub, '', 'no week payment ⇒ no send day');
  const m = await WD.multiweek();
  const s1 = await ok(m, 'getStatement', { week_id: m.W1 });
  assert.equal(s1.payment.opening_week_id, W, 'premise: W is the one contributing week');
  const r1 = P.reconciliation(s1.payment, (await weekOf(m, m.W1)).payment, rangeOf, m.c.t);
  assert.deepEqual([r1.lines[0].sub, r1.total.sub], [`Pendiente de la semana ${rangeOf(W)}`, 'Es lo que se transfiere']);
  assert.equal(P.reconciliation({ ...s1.payment, opening_week_id: null }, null, rangeOf, m.c.t).lines[0].sub, 'Pendiente de semanas anteriores', 'O-4');
  assert.equal(P.reconciliation({ ...s1.payment, closing_cents: s1.payment.closing_cents + 1 }, null, rangeOf, m.c.t), null, 'a bridge that does not foot is never drawn');
  const pw = await PAID();
  const sp = await ok(pw, 'getStatement', { week_id: W });
  const rp = P.reconciliation(sp.payment, (await weekOf(pw)).payment, rangeOf, pw.c.t);
  assert.deepEqual([rp.lines[2].value, rp.lines[2].sub, rp.total.value], [P.lempiras2(-pw.obligation), `Enviado el ${P.dayDate(sp.payment.sent[0].paid_at)}`, `L${NB}0.00`]);
  assert.equal(P.reconciliation(null, null, rangeOf, 0), null);
});

test('[S10 REAL] the statement: Resumen from the SIGNED components (they add up); the ISV sub-line names the factura only once ISSUED; the branch; the carried order', async () => {
  const w = await BASE();
  const st = await ok(w, 'getStatement', { week_id: W });
  const m = P.summaryLines(st.summary);
  assert.deepEqual(m.lines.map((l) => l.key), ['food', 'commission', 'isv'], 'no card fee / offers / adjustments lines when they are 0');
  assert.ok(st.summary.commission_cents < 0 && m.lines[1].value.startsWith('−L'), 'commission is a deduction, a true minus');
  assert.equal(m.lines[2].sub, '', 'pending factura ⇒ factura_no null ⇒ no sub-line');
  assert.equal(m.lines.reduce((a, l) => a + l.cents, 0), st.summary.total_cents, 'the drawn lines add up to the total');
  assert.deepEqual(m.total, { label: 'Total a pagar', value: P.lempiras2(w.obligation), cents: w.obligation });
  assert.equal(m.lines[0].sub, `2${NB}pedidos en 1${NB}sucursal`);
  assert.deepEqual(P.branchRows(st.branches), [{ rid: 'x_pizza', name: 'X. Pizza', sub: `2${NB}pedidos`, amount: P.lempiras2(st.summary.food_cents), orders: 2 }]);
  const cb = P.carriedBlock(st.carried, rangeOf(st.carried.to_week_id));
  assert.equal(cb.title, '1 pedido pasa a la próxima semana');
  assert.ok(!cb.help.includes('L'), 'carried.food_cents null ⇒ no amount');
  assert.deepEqual(cb.rows.map((x) => [x.order_ref, x.reason]), [['C3', P.REASON_GENERIC]], 'an unapproved code ⇒ the generic line, never the code');
  const wp = (await weekOf(w)).payment;
  assert.equal(P.statementLede(st, wp, null, w.c.t), `Publicado el ${P.dayDate(st.published_at)}.`, 'no masked bank ⇒ no send sentence');
  assert.equal(P.statementLede(st, wp, { bank_name: 'BAC', account_last4: '6789' }, w.c.t), `Publicado el ${P.dayDate(st.published_at)}. El pago sale el vie${NB}18${NB}dic a BAC${NB}·${NB}****6789.`);
  assert.deepEqual(P.statementChip(wp, w.c.t), P.paymentChip(wp, w.c.t), 'the header chip is the week row\'s');
  const iw = await CHAIN();
  const si = await ok(iw, 'getStatement', { week_id: W });
  assert.equal(P.summaryLines(si.summary).lines[2].sub, `Factura Sherpa ${si.documents.factura.number}`, 'issued ⇒ «Factura Sherpa 000-…»');
});

test('[S10 REAL] documents: a PENDING factura (no number, «Pendientes», no Ver); an ISSUED factura with its number; an ISSUED NC «Corrige la factura {n}» — the factura it corrects is in an EARLIER week (O-7, 3a original_number 4d45e7207)', async () => {
  const pend = P.documentRows((await ok(await BASE(), 'getStatement', { week_id: W })).documents);
  assert.deepEqual(pend.rows.map((r) => [r.title, r.pending, r.viewable]), [['Factura Sherpa', true, false]], 'O-6: pending (until S8c issues it)');
  assert.deepEqual(pend.groups.map((g) => [g.label, g.rows.length]), [['Pendientes', 1]], 'O-6: only the non-empty group');
  const w = await CHAIN();
  const f = (await ok(w, 'getStatement', { week_id: W })).documents;
  const fr = P.documentRows(f);
  assert.deepEqual(fr.rows.map((r) => [r.title, r.sub, r.viewable]),
    [[`Factura Sherpa ${f.factura.number}`, `Comisión + ISV · ${P.lempiras2(f.factura.total_cents)} · emitida el ${P.dayDate(f.factura.issued_at)}`, true]]);
  assert.deepEqual(fr.groups.map((g) => g.label), ['Emitidos']);
  const n = (await ok(w, 'getStatement', { week_id: w.W1 })).documents;
  assert.deepEqual([n.factura, n.ncs.length, n.ncs[0].original], [null, 1, f.factura.doc_ref], 'premise: W1\'s NC corrects W\'s factura');
  // O-7 (owner crop v4; advisor 12-08 item 6 = A): the REAL summary names the ORIGINAL factura's number — an EARLIER week's, the same string
  assert.equal(n.ncs[0].original_number, f.factura.number, 'premise: the NC\'s original_number is W\'s factura number');
  const nr = P.documentRows(n);
  assert.deepEqual(nr.rows.map((r) => [r.title, r.sub]), [[`Nota de crédito ${n.ncs[0].number}`, `Corrige la factura ${f.factura.number} · ${P.lempiras2(n.ncs[0].total_cents)} · emitida el ${P.dayDate(n.ncs[0].issued_at)}`]]);
  assert.equal(f.factura.original_number, null, 'premise: a factura carries original_number null');
  assert.equal(P.documentRows({ ...n, ncs: [{ ...n.ncs[0], original_number: null }] }).rows[0].sub.startsWith('Corrige'), false, 'null (the original pending / unverified) ⇒ no prefix');
  assert.equal(P.documentRows({ ...n, ncs: [{ ...n.ncs[0], original_number: 'x' }] }).rows[0].sub.startsWith('Corrige'), false, 'a malformed number ⇒ no prefix (pure guard)');
  assert.equal(nr.next_cursor, null);
  // O-6 order (owner crop v4): «Pendientes» first, then «Emitidos» — REAL docs from two worlds (no single real week mixes them)
  const pf = (await ok(await BASE(), 'getStatement', { week_id: W })).documents.factura;
  assert.deepEqual(P.documentRows({ factura: pf, ncs: n.ncs, ncs_next_cursor: null }).groups.map((g) => [g.label, g.rows.map((r) => r.doc_type)]), [['Pendientes', ['factura']], ['Emitidos', ['nc']]], 'O-6 order');
  assert.equal(P.documentRows(null), null, 'null ⇒ no documents card');
  assert.equal(P.documentRows({ ...f, factura: { ...f.factura, doc_type: 'x' } }), null, 'a malformed doc draws no card');
});

test('[S10 REAL] the factura view (frame 4): pending ⇒ no number / CAI / issuer; issued ⇒ number, CAI, range, issuer; an NC names the factura it corrects; per-branch lines (O-9), no «Son:» (O-10); never the bank', async () => {
  const b = await BASE();
  const pd = (await ok(b, 'getStatement', { week_id: W })).documents.factura;
  const vp = P.fiscalDocView(await ok(b, 'getFiscalDoc', { week_id: W, doc_ref: pd.doc_ref }));
  assert.deepEqual([vp.pending, vp.number, vp.fiscal, vp.issuer, vp.issued], [true, null, null, null, null]);
  const w = await CHAIN();
  const f = (await ok(w, 'getStatement', { week_id: W })).documents.factura;
  const fb = await ok(w, 'getFiscalDoc', { week_id: W, doc_ref: f.doc_ref });
  const v = P.fiscalDocView(fb);
  assert.deepEqual([v.pending, v.number, v.fiscal.cai, v.fiscal.range, v.issued], [false, fb.number, fb.cai, `${fb.range.from} a ${fb.range.to}`, `Emitida el ${P.dayDate(fb.issued_at)}`]);
  assert.deepEqual(v.lines.map((l) => [l.label, l.value]), fb.lines.map((l) => [`Comisión por servicio de plataforma · ${l.name}`, P.lempiras2(l.commission_cents)]));
  assert.deepEqual([v.subtotal, v.isv, v.total], [P.lempiras2(fb.totals.commission_cents), P.lempiras2(fb.totals.isv_cents), P.lempiras2(fb.totals.total_cents)], 'totals as sent');
  assert.ok(!JSON.stringify(v).includes('Son:') && !JSON.stringify(v).includes(ACCOUNT));
  const nc = (await ok(w, 'getStatement', { week_id: w.W1 })).documents.ncs[0];
  const vn = P.fiscalDocView(await ok(w, 'getFiscalDoc', { week_id: w.W1, doc_ref: nc.doc_ref }));
  assert.deepEqual([vn.kind, vn.corrects], ['Nota de crédito', `Corrige la factura ${f.number}`], 'frame 4 names it from original.number');
  assert.equal(P.fiscalDocView({ ...fb, totals: { ...fb.totals, isv_cents: 1.5 } }), null, 'a malformed doc draws nothing');
});

test('[S10 REAL] adjustments: an owner adjustment (kind other) reads «Ajuste», signed; the Ajustes line joins Resumen; no charge ⇒ no action', async () => {
  const OPS = WD.OPS();
  const adj = (n) => ({ payee_id: PAYEE, rid: 'x_pizza', recognized_at: T0 + n * H, lines: [{ account: 'restaurant_payable', dr: 100 * n }, { account: 'bank', cr: 100 * n }], source_ref: 'owner adjustment' });
  const w = await WD.base({ setup: async (db) => { for (const n of [1, 2]) await OPS.createOp(db, 'adjustment', `A${n}`, adj(n)); } });
  const st = await ok(w, 'getStatement', { week_id: W });
  const rows = st.adjustments.map((a) => P.adjustmentRow(a, w.c.t));
  assert.deepEqual(rows.map((x) => [x.kind, x.label, x.disputable, x.sub]), [['other', 'Ajuste', false, ''], ['other', 'Ajuste', false, '']]);
  for (const [i, a] of st.adjustments.entries()) assert.equal(rows[i].value, P.signed2(a.amount_cents));
  const m = P.summaryLines(st.summary);
  assert.ok(m.lines.some((l) => l.key === 'adjustments' && l.sub === `2${NB}movimientos, detalle más abajo`));
  assert.equal(m.lines.reduce((a, l) => a + l.cents, 0), st.summary.total_cents);
});

test('[S10 REAL] charge (S10): a refund charge ⇒ «Podés disputar este cargo hasta el …» + the action until disputable_until (inclusive); its commission reversal has none; once disputed ⇒ «En revisión», no action', async () => {
  const w = await WD.charge();
  const st = await ok(w, 'getStatement', { week_id: w.W1 });
  const ref = st.adjustments.find((a) => a.kind === 'refund_charge'); const rev = st.adjustments.find((a) => a.kind === 'commission_reversal');
  assert.equal(ref.charge.charge_id, w.chargeId, 'premise: the REAL charge field');
  assert.equal(rev.charge, null, 'premise: only the refund is a charge');
  const until = ref.charge.disputable_until;
  const a = P.adjustmentRow(ref, w.c.t);
  assert.deepEqual([a.label, a.value, a.disputable, a.sub, a.dispute], [`Reembolso al cliente · Pedido${NB}#${ref.order_no}`, P.signed2(ref.amount_cents), true, `Podés disputar este cargo hasta el ${P.dayDate(until)}.`, null]);
  assert.equal(P.adjustmentRow(ref, until).disputable, true, 'the window closes AFTER disputable_until (the open\'s own `t > until`)');
  assert.deepEqual([P.adjustmentRow(ref, until + 1).disputable, P.adjustmentRow(ref, until + 1).sub], [false, ''], 'the window closed');
  assert.deepEqual([P.adjustmentRow(rev, w.c.t).disputable, P.adjustmentRow(rev, w.c.t).sub], [false, '']);
  await w.open();
  const d = (await ok(w, 'getStatement', { week_id: w.W1 })).adjustments.find((x) => x.kind === 'refund_charge');
  assert.equal(d.charge.dispute.state, 'pending', 'premise: the REAL open');
  const b = P.adjustmentRow(d, w.c.t);
  assert.deepEqual([b.disputable, b.sub, b.dispute], [false, '', { state: 'pending', text: 'En revisión' }]);
  assert.equal(P.adjustmentRow({ ...d, charge: { ...d.charge, dispute: { ...d.charge.dispute, state: 'odd' } } }, w.c.t).dispute, null, 'an unknown state draws nothing (pure guard)');
});

test('[S10 REAL] branch orders (S8b): the method chip, no time (O-12); day dividers from the WHOLE week, newest first (O-11); the lede from the totals', async () => {
  const w = await BASE();
  const r = await ok(w, 'getStatementOrders', { week_id: W, rid: 'x_pizza' });
  const rows = r.rows.map(P.orderRow);
  assert.equal(rows.length, 2);
  for (const x of rows) { assert.equal('time' in x, false, 'O-12'); assert.deepEqual(x.method, { tone: 'mint', text: 'Efectivo' }); assert.match(x.no, /^#\d+$/); }
  const g = P.dayGroups(r.days, rows);
  assert.deepEqual(g.map((x) => [x.day, x.rows.map((o) => o.order_ref)]), r.days.map((d) => [d.day, r.rows.filter((o) => P.hnDay(o.at) === d.day).map((o) => o.order_ref)]));
  assert.deepEqual(g.map((x) => x.day), ['2026-12-08', '2026-12-07'], 'newest day first');
  assert.equal(g[0].sub, `1${NB}pedido · ${P.lempiras2(r.days[0].food_cents)}`);
  assert.deepEqual(P.sortOrders(rows).map((o) => o.order_ref), ['C2', 'C1'], 'O-11: newest first');
  // the REAL core sends `at: null` when an order has no stamp (pagos-core atOf): such a row goes LAST, whatever its order_ref
  const unstamped = { ...rows.find((o) => o.order_ref === 'C2'), at: null };
  assert.deepEqual(P.sortOrders([unstamped, ...rows.filter((o) => o.order_ref !== 'C2')]).map((o) => [o.order_ref, o.at === null]), [['C1', false], ['C2', true]], 'O-11: a row without `at` goes last');
  assert.equal(P.ordersLede(rangeOf(W), r), `Semana ${rangeOf(W)} · 2${NB}pedidos · ${P.lempiras2(r.total_food_cents)} en comida. Los pedidos que pasan a la próxima semana no aparecen acá.`);
  assert.equal(P.orderRow({ ...r.rows[0], method: 'weird' }).method, null, 'an unknown method ⇒ no chip (pure guard)');
  assert.equal(P.dayGroups(null, rows), null, 'days null ⇒ no dividers');
  // #753 P2-3: a row the days do not place (no frozen time) is NEVER dropped — it follows the dated groups under «Sin fecha»
  const mixed = P.dayGroups(r.days.filter((d) => d.day !== P.hnDay(unstamped.at === null ? rows.find((o) => o.order_ref === 'C2').at : 0)), P.sortOrders([unstamped, ...rows.filter((o) => o.order_ref !== 'C2')]));
  assert.deepEqual(mixed.map((g) => [g.label === 'Sin fecha' ? 'Sin fecha' : g.day, g.rows.map((o) => o.order_ref)]), [['2026-12-07', ['C1']], ['Sin fecha', ['C2']]]);
  assert.equal(mixed[mixed.length - 1].sub, null, 'no count or amount line under «Sin fecha»');
  assert.equal(mixed.reduce((n, g) => n + g.rows.length, 0), rows.length, 'every row placed once');
});

test('[S10 REAL] other reads: 404 (a week not committed) ⇒ gone; 403 ⇒ denied; transport / 503 ⇒ error', async () => {
  const w = await BASE();
  const nf = await w.call('getStatement', { payee_id: PAYEE, week_id: DL.nextWeek(W) }, 'ownerX1');
  assert.equal(nf.status, 404, 'premise');
  assert.deepEqual(P.readState(nf), { kind: 'gone' });
  const no = await w.call('getStatement', { payee_id: PAYEE, week_id: W }, 'mgrNo01');
  assert.equal(no.status, 403, 'premise');
  assert.deepEqual(P.readState(no), { kind: 'denied' });
  assert.deepEqual(P.readState({ transport: true }), { kind: 'error' });
  assert.deepEqual(P.readState({ status: 503, body: { error: 'bundle_mismatch' } }), { kind: 'error' });
});

test('[S10 REAL] «Cronograma de pago» (crop v4 frame 4): from the WEEK ROW\'s payment — open ⇒ the pay day and where it goes; paid ⇒ «Pagado el …», never an account; no card for zero / negative / malformed', async () => {
  const BANK = { bank_name: 'BAC', account_type: 'ahorro', account_last4: '6789', holder: 'x' };
  const w = await BASE(); const p = (await weekOf(w)).payment; const R = rangeOf(W);
  assert.deepEqual(P.paymentTimeline(p, R, BANK, w.c.t), [{ done: true, title: 'Ventas de la semana', sub: R },
    { done: false, title: `Se paga el vie${NB}18${NB}dic`, sub: `${P.lempiras2(w.obligation)} a BAC${NB}·${NB}****6789` }]);
  assert.equal(P.paymentTimeline(p, R, null, w.c.t)[1].sub, P.lempiras2(w.obligation), 'no masked bank ⇒ the amount alone');
  const pw = await PAID(); const pp = (await weekOf(pw)).payment;
  assert.deepEqual(P.paymentTimeline(pp, R, BANK, pw.c.t)[1], { done: true, title: `Pagado el ${P.dayDate(pp.paid_at)}`, sub: P.lempiras2(pw.obligation) });
  for (const [o, why] of [[{ obligation_cents: 0 }, 'O-3 zero'], [{ obligation_cents: -500 }, 'owed to Sherpa'], [{ state: 'paid', paid_at: null }, 'paid without a date'], [{ state: 'x' }, 'unknown state']])
    assert.equal(P.paymentTimeline({ ...p, ...o }, R, BANK, w.c.t), null, `${why} (pure guard on a REAL payment)`);
  assert.equal(P.paymentTimeline(null, R, BANK, w.c.t), null);
  assert.equal(P.paymentTimeline(p, '', BANK, w.c.t), null, 'no range ⇒ no card');
});

test('cache key: uid + a valid payee only', () => {
  assert.equal(P.cacheKey('u1', PAYEE), `pagos:u1:${PAYEE}`);
  assert.equal(P.cacheKey('', PAYEE), null);
  assert.equal(P.cacheKey('u1', 'bad'), null);
});

test('16b (slot A 12-08): the stale note ends on ONE period — the 12-hour time already ends «a. m.» / «p. m.» (never «a. m..»)', () => {
  for (const [ms, tail] of [[Date.UTC(2026, 11, 2, 15, 34), '9:34 a. m.'], [Date.UTC(2026, 11, 2, 22, 5), '4:05 p. m.']]) {
    const s = P.staleText(ms);
    assert.ok(s.endsWith(`de las ${tail}`), `the sentence ends on the time: ${JSON.stringify(s)}`);
    assert.ok(!s.endsWith('..'), `one period: ${JSON.stringify(s)}`);
  }
});

// ── Codex #753 P2-2 (owner 12-08): Pagos binds to the ONE payee whose brand_ids hold the shell's brand ────────────────────────────
test('[REAL cf9c820b6] P2-2 bind: exactly one payee holds the brand ⇒ that payee, even when it is not the first listed', async () => {
  const w = await WD.twoPayees();
  const a = P.accessState(await w.call('pagosAccess', {}, 'ownerX1'));
  assert.deepEqual(a.payees.map((p) => [p.payee_id, p.brand_ids]), [['p_other', ['tb']], [PAYEE, ['x_pizza']]], 'premise: the matching payee is SECOND');
  assert.deepEqual(P.payeeFor(a, 'x_pizza'), { kind: 'one', payee: a.payees[1] }, 'the brand\'s own payee, never the first listed');
  assert.deepEqual(P.payeeFor(a, 'tb'), { kind: 'one', payee: a.payees[0] });
});

test('[REAL cf9c820b6] P2-2 none: no payee holds the brand ⇒ none (the no-access screen)', async () => {
  const a = P.accessState(await (await BASE()).call('pagosAccess', {}, 'ownerX1'));
  assert.deepEqual(P.payeeFor(a, 'tb'), { kind: 'none' });
});

test('[REAL cf9c820b6] P2-2 fail-closed: TWO payees hold the brand ⇒ many, never a pick (owner 12-08: a branch is one company)', async () => {
  const w = await WD.moved();
  for (const who of ['ownerX1', 'mgrPay1']) {
    const a = P.accessState(await w.call('pagosAccess', {}, who));
    assert.deepEqual(a.payees.map((p) => p.brand_ids), [['x_pizza'], ['x_pizza']], 'premise: two payees, one brand');
    assert.deepEqual(P.payeeFor(a, 'x_pizza'), { kind: 'many' }, `${who}: fail-closed, never the first match`);
  }
});

test('P2-2 guards (pure): no brand, a payee without a brand_ids array, or an access that is not ok ⇒ none', () => {
  const ok = { kind: 'ok', payees: [{ payee_id: 'p_ab', razon_social: null, brand_name: null, role: 'owner', brand_ids: ['x_pizza'] }] };
  assert.deepEqual(P.payeeFor(ok, null), { kind: 'none' });
  assert.deepEqual(P.payeeFor(ok, ''), { kind: 'none' });
  assert.deepEqual(P.payeeFor({ kind: 'denied', razon_social: null }, 'x_pizza'), { kind: 'none' });
  assert.deepEqual(P.accessState({ status: 200, body: { payees: [{ payee_id: 'p_ab', razon_social: null, brand_name: null, role: 'owner' }] } }).payees[0].brand_ids, [], 'a payee the server sent without brand_ids matches no brand');
  assert.deepEqual(P.accessState({ status: 200, body: { payees: [{ payee_id: 'p_ab', role: 'owner', brand_ids: ['x_pizza', 7] }] } }).payees[0].brand_ids, ['x_pizza'], 'only string ids');
});

// ── the refund split (OWNER 12-08: each money movement shows once, every label true; 3a 1cb32bbd9, Codex #763) ────────────────────────
const sumOf = (m) => m.lines.reduce((a, l) => a + l.cents, 0);
const lineOf = (m, key) => m.lines.find((l) => l.key === key);
test('[REAL 1cb32bbd9] refund split, a REFUND-ONLY week: no sale under «Ventas de comida»; the refund ONCE as «Reembolsos a clientes»; «Ajustes» holds only the reversal; the lines add up', async () => {
  const w = await WD.charge();
  const st = await ok(w, 'getStatement', { week_id: w.W1 });
  assert.deepEqual([st.summary.food_cents, st.summary.orders, st.summary.refunds_cents, st.summary.other_adjustments_cents], [0, 0, -30000, 3450], 'premise: 3a\'s split');
  const m = P.summaryLines(st.summary);
  assert.deepEqual(m.lines.map((l) => l.key), ['food', 'commission', 'isv', 'refunds', 'adjustments']);
  assert.deepEqual([lineOf(m, 'food').value, lineOf(m, 'food').sub], [`L${NB}0.00`, ''], 'no sales ⇒ L 0.00 and no «0 pedidos en 1 sucursal»');
  assert.deepEqual([lineOf(m, 'refunds').label, lineOf(m, 'refunds').value, lineOf(m, 'refunds').neg], ['Reembolsos a clientes', `−L${NB}300.00`, true]);
  assert.deepEqual([lineOf(m, 'adjustments').cents, lineOf(m, 'adjustments').value], [3450, `+L${NB}34.50`], '«Ajustes» = the non-refund rows only');
  assert.equal(lineOf(m, 'adjustments').sub, 'Detalle más abajo', 'never «2 movimientos» over ONE non-refund row');
  // PREMISE (advisor 12-08): the interim trim stands only while the server has NO non-refund count. 3a adds other_adjustments_count
  // (server invariant: = the non-refund rows) in the U2 fields commit ⇒ this goes RED ⇒ «N movimientos, detalle más abajo» returns, counted by it.
  assert.equal(st.summary.other_adjustments_count, undefined, 'premise: no other_adjustments_count served yet');
  assert.equal(sumOf(m), st.summary.total_cents, 'the drawn lines add up to the total');
  assert.equal(m.total.value, `−L${NB}265.50`);
});

test('[REAL 1cb32bbd9] refund split, a MIXED week: the sale under «Ventas de comida» with its commission; the refund once; the lines add up', async () => {
  const w = await WD.charge({ mixed: true });
  const st = await ok(w, 'getStatement', { week_id: w.W1 });
  assert.deepEqual([st.summary.food_cents, st.summary.orders, st.summary.refunds_cents], [30000, 1, -30000], 'premise: H2 sold in the refund week');
  const m = P.summaryLines(st.summary);
  assert.deepEqual([lineOf(m, 'food').value, lineOf(m, 'food').sub], [`L${NB}300.00`, `1${NB}pedido en 1${NB}sucursal`]);
  assert.deepEqual([lineOf(m, 'commission').cents, lineOf(m, 'isv').cents], [-3000, -450], 'commission and ISV on the sale only');
  assert.equal(lineOf(m, 'refunds').value, `−L${NB}300.00`);
  assert.equal(sumOf(m), st.summary.total_cents);
  assert.deepEqual(P.branchRows(st.branches).map((b) => [b.sub, b.amount, b.orders]), [[`1${NB}pedido`, `L${NB}300.00`, 1]], 'the branch row is its sales');
});

test('[REAL 1cb32bbd9] refund split: a week with NO refund keeps the approved lines (no «Reembolsos», «Ajustes» counts its rows); a refund-only branch row reads 0 pedidos, L 0.00', async () => {
  const w = await WD.charge();
  const sw = await ok(w, 'getStatement', { week_id: W });
  const m = P.summaryLines(sw.summary);
  assert.ok(!lineOf(m, 'refunds'), 'no refund ⇒ no line');
  const rw = await ok(w, 'getStatement', { week_id: w.W1 });
  assert.deepEqual(P.branchRows(rw.branches).map((b) => [b.sub, b.amount, b.orders]), [[`0${NB}pedidos`, `L${NB}0.00`, 0]], 'true: no sales at that branch that week');
  const only = P.summaryLines({ ...rw.summary, refunds_cents: 0, other_adjustments_cents: rw.summary.adjustments_cents });
  assert.equal(lineOf(only, 'adjustments').sub, `2${NB}movimientos, detalle más abajo`, 'with no refund every row is under «Ajustes», so its count is true');
});

test('[REAL 1cb32bbd9] Codex #764: the statement is accepted ONLY with the split fields (refunds_cents, other_adjustments_cents, adjustments_cents as safe integers) — an older shape is a load error, never false labels', async () => {
  const w = await WD.charge();
  const r = await w.call('getStatement', { payee_id: PAYEE, week_id: w.W1 }, 'ownerX1');
  assert.equal(P.statementState(r).kind, 'ok', 'the current shape is accepted');
  for (const k of ['refunds_cents', 'other_adjustments_cents', 'adjustments_cents']) {
    const { [k]: _, ...old } = r.body.summary;
    assert.equal(P.statementState({ status: 200, body: { ...r.body, summary: old } }).kind, 'error', `no ${k} ⇒ the load-error path`);
    assert.equal(P.statementState({ status: 200, body: { ...r.body, summary: { ...r.body.summary, [k]: 1.5 } } }).kind, 'error', `a non-integer ${k} ⇒ error`);
  }
  assert.equal(P.statementState({ status: 200, body: { ...r.body, summary: null } }).kind, 'error', 'no summary ⇒ error');
  assert.equal(P.statementState({ status: 403, body: { error: 'no_access' } }).kind, 'denied', 'every other answer reads as before');
});
