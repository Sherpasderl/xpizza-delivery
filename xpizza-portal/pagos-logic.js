// «Pagos» (U1 = PAY-MK-5 + the undrawn-states sheet 1kd8ZMRh) — the pure decisions. Contract: PINNED to 3a's REAL reads at S10 FINAL
// (payouts/pagos-core.js @61f0e8c7b: S11 + S7 payment + S8b documents / sale freeze + S8b-L lines + S10 charge; advisor 12-08 re-pin).
// Rulings (advisor 11-28 / 12-03 / 12-08):
//   · money «L 44,880.60», negatives «−L 860.00» (true minus), the amount one non-breaking unit (16b);
//   · NULL = not frozen yet ⇒ the slot draws NOTHING (no placeholder, no «—», no «pendiente»); the S7/S8b/S10 slots are wired to their
//     fields and stay empty until the shapes are pinned (advisor 12-03: dark until every MK-5 frame renders from real data);
//   · an order is identified by order_ref; order_no is display-only and may be null;
//   · the bank is always the server's masked object; the portal formats it in ONE place (bankLine).
import { clock12 } from './portal-time.js';
import { weekStart } from './anuncio-logic.js';   // «7 dic»: the builder's {fecha}, one source

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const NB = ' ';
const HN_OFFSET_MS = 6 * 3600 * 1000;   // Honduras, UTC−6 all year (the server's weekOf / weekBounds)
const DAY_MS = 86400000;

// ── money ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export function lempiras2(cents) {
  if (!Number.isSafeInteger(cents)) return '';
  const a = Math.abs(cents);
  const whole = String(Math.floor(a / 100)).replace(/(\d)(?=(\d{3})+$)/g, '$1,');
  return `${cents < 0 ? '−' : ''}L${NB}${whole}.${String(a % 100).padStart(2, '0')}`;
}
export const signed2 = (cents) => (Number.isSafeInteger(cents) && cents > 0 ? `+${lempiras2(cents)}` : lempiras2(cents));

// ── the bank, masked by the server (S2 masked(rec).bank) ───────────────────────────────────────────────────────────────────
export function bankLine(bank) {
  if (!isObj(bank) || typeof bank.bank_name !== 'string' || !bank.bank_name || typeof bank.account_last4 !== 'string' || !/^\d{4}$/.test(bank.account_last4)) return null;
  return `${bank.bank_name}${NB}·${NB}****${bank.account_last4}`;
}

// ── dates (Honduras calendar) ──────────────────────────────────────────────────────────────────────────────────────────────
const MON3 = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const DOW3 = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const hn = (ms) => new Date(ms - HN_OFFSET_MS);
// [from, to) — the server's week bounds (to is EXCLUSIVE: the next Monday 00:00 HN) ⇒ «23 – 29 nov» / «26 oct – 1 nov» / «28 dic – 3 ene»
export function weekRange(from, to) {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to <= from) return '';
  const a = hn(from); const b = hn(to - 1);
  const left = a.getUTCMonth() === b.getUTCMonth() ? `${a.getUTCDate()}` : `${a.getUTCDate()}${NB}${MON3[a.getUTCMonth()]}`;
  return `${left}${NB}–${NB}${b.getUTCDate()}${NB}${MON3[b.getUTCMonth()]}`;
}
export function dayDate(ms) {   // «lun 30 nov», one unit
  if (!Number.isSafeInteger(ms)) return '';
  const t = hn(ms);
  return `${DOW3[t.getUTCDay()]}${NB}${t.getUTCDate()}${NB}${MON3[t.getUTCMonth()]}`;
}
export const at12 = (ms) => (Number.isSafeInteger(ms) ? clock12(ms) : '');
export const sameHnDay = (a, b) => Math.floor((a - HN_OFFSET_MS) / DAY_MS) === Math.floor((b - HN_OFFSET_MS) / DAY_MS);
// a Honduras calendar DAY 'YYYY-MM-DD' (the server's pay_on, a `days[].day`): the HN day of an instant, and the day drawn «vie 18 dic»
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const hnDay = (ms) => (Number.isFinite(ms) ? hn(ms).toISOString().slice(0, 10) : null);
export const dayOf = (day) => (typeof day === 'string' && DAY_RE.test(day) ? dayDate(Date.parse(`${day}T12:00:00Z`) + HN_OFFSET_MS) : '');

// ── the access read (frames 5–6): pagosAccess ⇒ the page state ─────────────────────────────────────────────────────────────
// { status, body } | { transport: true } | { malformed: true } (api.js rawCall) ⇒
//   { kind:'ok', payees } | { kind:'denied', razon_social|null } | { kind:'error' }   (a 503 / transport / anything unexpected is
//   «No pudimos cargar», never a lower answer: never «No tenés acceso» from an outage)
const PAYEE_RE = /^p_[a-z0-9_-]{2,40}$/;
export function accessState(r) {
  if (!isObj(r) || r.transport || r.malformed) return { kind: 'error' };
  if (r.status === 200 && isObj(r.body) && Array.isArray(r.body.payees)) {
    const payees = r.body.payees.filter((p) => isObj(p) && typeof p.payee_id === 'string' && PAYEE_RE.test(p.payee_id) && (p.role === 'owner' || p.role === 'manager'))
      .map((p) => ({ payee_id: p.payee_id, razon_social: typeof p.razon_social === 'string' ? p.razon_social : null, brand_name: typeof p.brand_name === 'string' ? p.brand_name : null, role: p.role,
        brand_ids: Array.isArray(p.brand_ids) ? p.brand_ids.filter((b) => typeof b === 'string') : [] }));   // absent ⇒ [] ⇒ matches no brand
    if (payees.length !== r.body.payees.length || !payees.length) return { kind: 'error' };
    return { kind: 'ok', payees };
  }
  if (r.status === 403 && isObj(r.body) && r.body.error === 'no_access') return { kind: 'denied', razon_social: typeof r.body.razon_social === 'string' ? r.body.razon_social : null };
  return { kind: 'error' };
}
// Codex #753 P2-2 (OWNER 12-08: «Pagos will be shown for 1 company. A branch cannot be represented by another company.»): the payee is the
// ONE whose brand_ids hold the shell's brand. 0 ⇒ none (the no-access screen); 2 or more ⇒ many — FAIL-CLOSED, the same screen, never a pick.
export function payeeFor(access, brandId) {
  if (!isObj(access) || access.kind !== 'ok' || typeof brandId !== 'string' || !brandId) return { kind: 'none' };
  const hits = access.payees.filter((p) => p.brand_ids.includes(brandId));
  if (hits.length === 1) return { kind: 'one', payee: hits[0] };
  return { kind: hits.length ? 'many' : 'none' };
}
// any other read: 200 ⇒ data; 404 ⇒ gone (a week not committed / an order not stated there); 403 ⇒ access lost (re-check access);
// everything else ⇒ error (retry; the cache, if any, stays painted with the stale note — sheet frame 7b)
export function readState(r) {
  if (!isObj(r) || r.transport || r.malformed) return { kind: 'error' };
  if (r.status === 200 && isObj(r.body)) return { kind: 'ok', body: r.body };
  if (r.status === 404) return { kind: 'gone' };
  if (r.status === 403) return { kind: 'denied' };
  return { kind: 'error' };
}

// ── the list (frame 1) ─────────────────────────────────────────────────────────────────────────────────────────────────────
// a week row: range + total (+ orders). The status chip / «Se paga el …» come from the row's own `payment` (S7): null ⇒ nothing.
export function weekRow(w, now) {
  if (!isObj(w) || typeof w.week_id !== 'string') return null;
  const range = weekRange(w.range_from, w.range_to);
  if (!range) return null;
  // O-2 (S7 FINAL getPagos' synthetic held row) a held week: no money, the lavender chip, opens frame 5 WITHOUT calling getStatement
  if (w.held === true) return { week_id: w.week_id, range, amount: 'Por confirmar', neg: true, orders: null, held: true, chip: { tone: 'lav', text: 'Semana en revisión', note: 'Te avisamos cuando se resuelva' } };
  const total = w.total_cents;   // a STATEMENT total, not an order fact: read into a local so the census's
  // projection rule (§3a) does not link a generic `amount` / `value` / `cents` across the portal scope to order money (the read stays a site)
  if (!Number.isSafeInteger(total)) return null;
  return { week_id: w.week_id, range, amount: lempiras2(total), neg: total < 0, held: false,
    orders: Number.isSafeInteger(w.orders) ? w.orders : null, chip: paymentChip(w.payment, now) };
}
// ── S7 `payment` on a getPagos week row: { state, obligation_cents, pay_on: HN day 'YYYY-MM-DD', paid_at: ms|null } (O-1, O-3) ─────
const STATES = new Set(['open', 'reserved', 'paid']);
export function paymentOf(p) {
  if (!isObj(p) || !STATES.has(p.state) || !Number.isSafeInteger(p.obligation_cents)) return null;
  const ms = (v) => (Number.isSafeInteger(v) ? v : null);
  return { state: p.state, obligation_cents: p.obligation_cents, pay_on: typeof p.pay_on === 'string' && DAY_RE.test(p.pay_on) ? p.pay_on : null, paid_at: ms(p.paid_at) };
}
// O-1 (advisor 12-08): pay_on is a Honduras DAY ⇒ shown while today (HN) ≤ pay_on, the pay day itself included; after it, while unpaid,
// «Pendiente de pago» with NO date
const payOnShown = (p, now) => { const today = hnDay(now); return p.pay_on !== null && today !== null && today <= p.pay_on ? p.pay_on : null; };
export function paymentChip(payment, now) {
  const p = paymentOf(payment);
  if (!p) return null;
  if (p.obligation_cents > 0 && p.state === 'paid') return p.paid_at === null ? null : { tone: 'mint', text: `Pagado el ${dayDate(p.paid_at)}`, note: '' };
  if (p.obligation_cents > 0) { const d = payOnShown(p, now); return { tone: 'sky', text: 'Pendiente de pago', note: d === null ? '' : `Se paga el ${dayOf(d)}` }; }
  if (p.obligation_cents < 0 && p.state !== 'paid') return { tone: 'neu', text: 'Saldo a favor de Sherpa', note: 'Se descuenta de la próxima semana' };
  return null;   // O-3: a zero week has no chip
}
// «Cronograma de pago» (owner crop v4 frame 4, APPROVED 12-03): two steps from the WEEK ROW's `payment` only (getStatement's own
// `payment` is the Conciliación block and carries no state / dates), no new field.
//   1 «Ventas de la semana» + the week range (done: the statement is published);
//   2 paid ⇒ «Pagado el {paid_at}» (done) · open/reserved before pay_on ⇒ «Se paga el {pay_on}» · past pay_on (or none) and unpaid ⇒
//     «Pendiente de pago», no date (O-1).
// Only a POSITIVE obligation is a payout: null / malformed / zero (O-3) / negative (a balance owed to Sherpa) ⇒ no card; a paid week
// without paid_at ⇒ no card (never a guessed date). The amount is obligation_cents. The masked bank (S11 header.bank, the payee's CURRENT
// account) rides only the unpaid step: where the money WILL go. A paid step never names an account: `sent[]` does not say which one.
export function paymentTimeline(payment, rangeText, bank, now) {
  const p = paymentOf(payment);
  if (!p || p.obligation_cents <= 0 || typeof rangeText !== 'string' || !rangeText) return null;
  const amount = lempiras2(p.obligation_cents);
  const bl = bankLine(bank);
  let step2;
  if (p.state === 'paid') {
    if (p.paid_at === null) return null;
    step2 = { done: true, title: `Pagado el ${dayDate(p.paid_at)}`, sub: amount };
  } else {
    const d = payOnShown(p, now);
    step2 = { done: false, title: d === null ? 'Pendiente de pago' : `Se paga el ${dayOf(d)}`, sub: bl ? `${amount} a ${bl}` : amount };
  }
  return [{ done: true, title: 'Ventas de la semana', sub: rangeText }, step2];
}
// the header figures: «Próximo pago» + «Se envía» from the newest open/reserved positive week (S7); «Cuenta» from the masked bank (S11)
export function headerFigures(body, now) {
  const out = [];
  const h = isObj(body) && isObj(body.header) ? body.header : {};
  const weeks = isObj(body) && Array.isArray(body.weeks) ? body.weeks : [];
  const next = weeks.find((w) => isObj(w) && !w.held && (() => { const p = paymentOf(w.payment); return p && p.obligation_cents > 0 && p.state !== 'paid'; })());
  const nextTotal = next ? next.total_cents : null;   // a statement total, not an order fact (see weekRow)
  if (next && Number.isSafeInteger(nextTotal)) {
    out.push({ key: 'proximo', label: 'Próximo pago', value: lempiras2(nextTotal), sub: `Semana ${weekRange(next.range_from, next.range_to)}` });
    const d = payOnShown(paymentOf(next.payment), now);
    if (d !== null) out.push({ key: 'envia', label: 'Se envía', value: dayOf(d), sub: 'Por transferencia bancaria' });
  }
  const bl = bankLine(h.bank);
  if (bl) out.push({ key: 'cuenta', label: 'Cuenta', value: bl, sub: typeof h.razon_social === 'string' ? h.razon_social : '' });
  return out;
}
// «Conciliación» (S7, live at read time; O-4: no opening week ⇒ the copy omits it): getStatement's `payment` =
// { opening_cents, opening_week_id, movements_cents, sent: [{ amount_cents, paid_at }], closing_cents }; the send day comes from the
// WEEK ROW's payment (its pay_on), never guessed
export function reconciliation(conc, weekPayment, rangeOfWeek, now) {
  if (!isObj(conc)) return null;
  const { opening_cents: o, movements_cents: m, closing_cents: c } = conc;
  if (![o, m, c].every(Number.isSafeInteger) || !Array.isArray(conc.sent)) return null;
  const payment = conc;
  const sent = payment.sent.filter((x) => isObj(x) && Number.isSafeInteger(x.amount_cents) && Number.isSafeInteger(x.paid_at));
  if (sent.length !== payment.sent.length) return null;
  const sentSum = sent.reduce((a, x) => a + x.amount_cents, 0);
  if (o + m - sentSum !== c) return null;   // the bridge never draws a figure that does not foot
  const wk = typeof payment.opening_week_id === 'string' && typeof rangeOfWeek === 'function' ? rangeOfWeek(payment.opening_week_id) : '';
  const openSub = o === 0 ? '' : o < 0 ? (wk ? `Saldo a favor de Sherpa de la semana ${wk}` : 'Saldo a favor de Sherpa') : (wk ? `Pendiente de la semana ${wk}` : 'Pendiente de semanas anteriores');
  const p = paymentOf(weekPayment); const d = p && p.state !== 'paid' ? payOnShown(p, now) : null;
  const sentSub = sent.length ? sent.map((x) => `Enviado el ${dayDate(x.paid_at)}`).join(' · ') : (d !== null ? `Se envía el ${dayOf(d)}` : '');
  return { lines: [
    { key: 'opening', label: 'Saldo anterior', sub: openSub, value: lempiras2(o), neg: o < 0 },
    { key: 'movements', label: 'Movimientos de la semana', sub: '', value: signed2(m), neg: m < 0, pos: m > 0 },
    { key: 'sent', label: 'Pagos enviados', sub: sentSub, value: lempiras2(-sentSum), neg: sentSum > 0 },
  ], total: { label: 'Saldo final', sub: o !== 0 ? 'Es lo que se transfiere' : '', value: lempiras2(c) } };
}
export const LIST_LEDE = 'Un estado de cuenta por semana, de lunes a domingo. Se publica el lunes y el pago se envía el viernes por transferencia.';

// ── the statement (frame 2) ────────────────────────────────────────────────────────────────────────────────────────────────
const plural = (n, one, many) => `${n}${NB}${n === 1 ? one : many}`;
// Resumen: the server's signed restaurant-payable components, shown as they are; a zero optional line is not drawn.
// Codex #764: a statement is drawn ONLY in the refund-split shape (3a 1cb32bbd9) — refunds_cents, other_adjustments_cents and
// adjustments_cents safe integers. An older shape (deploy ordering, a rollback) would draw false labels and lines that don't sum, so it
// (and, since 3a 3039876c4, the non-refund row count) takes the existing load-error path (its copy + Reintentar): no legacy view, no client arithmetic.
const SPLIT = ['refunds_cents', 'other_adjustments_cents', 'adjustments_cents', 'other_adjustments_count'];   // + field 8 (3a 3039876c4)
export function statementState(r) {
  const st = readState(r);
  if (st.kind !== 'ok') return st;
  const s = st.body.summary;
  return isObj(s) && SPLIT.every((k) => Number.isSafeInteger(s[k])) ? st : { kind: 'error' };
}
export function summaryLines(s) {
  const total = isObj(s) ? s.total_cents : null;   // a statement total, not an order fact (see weekRow)
  if (!isObj(s) || !Number.isSafeInteger(total)) return null;
  const L = [];
  // OWNER 12-08 refund split (3a 1cb32bbd9): food / orders / commission / ISV are the week's SALES only; each refund shows ONCE, as
  // «Reembolsos a clientes» (refunds_cents); «Ajustes» is every other row (other_adjustments_cents). No sale ⇒ no «0 pedidos en …» line.
  const sub = s.orders ? `${plural(s.orders, 'pedido', 'pedidos')} en ${plural(s.branches || 0, 'sucursal', 'sucursales')}` : '';
  L.push({ key: 'food', label: 'Ventas de comida', sub, cents: s.food_cents || 0 });
  L.push({ key: 'commission', label: 'Comisión Sherpa 10 %', sub: 'Sobre la comida pagada', cents: s.commission_cents || 0 });
  // the factura number (S8b) is the ISV line's sub-line in MK-5: null ⇒ no sub-line
  L.push({ key: 'isv', label: 'ISV 15 % sobre comisión', sub: typeof s.factura_no === 'string' && s.factura_no ? `Factura Sherpa ${s.factura_no}` : '', cents: s.isv_cents || 0 });
  if (s.card_fee_cents) L.push({ key: 'card_fee', label: 'Comisión por tarjeta', sub: 'Porción de comida', cents: s.card_fee_cents });
  if (s.offer_credit_cents) L.push({ key: 'offer', label: 'Ofertas cubiertas por Sherpa', sub: '', cents: s.offer_credit_cents });
  if (s.refunds_cents) L.push({ key: 'refunds', label: 'Reembolsos a clientes', sub: '', cents: s.refunds_cents });
  // «Ajustes» = every non-refund row; its count is the server's own (field 8, 3a 3039876c4: other_adjustments_count = the non-refund rows,
  // refund rows + other = adjustments_count, guarded) — the approved «N movimientos, detalle más abajo» always
  if (s.other_adjustments_cents) L.push({ key: 'adjustments', label: 'Ajustes', sub: `${plural(s.other_adjustments_count, 'movimiento', 'movimientos')}, detalle más abajo`, cents: s.other_adjustments_cents });
  return { lines: L.map((l) => ({ ...l, value: l.key === 'food' ? lempiras2(l.cents) : signed2(l.cents), neg: l.cents < 0, pos: l.key !== 'food' && l.cents > 0 })),
    total: { label: 'Total a pagar', value: lempiras2(total), cents: total } };
}
export function branchRows(branches) {
  if (!Array.isArray(branches)) return [];
  return branches.filter((b) => isObj(b) && typeof b.rid === 'string').map((b) => ({ rid: b.rid, name: typeof b.name === 'string' && b.name ? b.name : 'Sucursal',
    sub: plural(Number.isSafeInteger(b.orders) ? b.orders : 0, 'pedido', 'pedidos'), amount: lempiras2(Number.isSafeInteger(b.food_cents) ? b.food_cents : 0),
    orders: Number.isSafeInteger(b.orders) ? b.orders : 0 }));   // sales only (refund split): 0 ⇒ no «Ver pedidos» (its list would be empty)
}
export const orderLabel = (no) => (Number.isSafeInteger(no) ? `Pedido${NB}#${no}` : '');
// adjustments: the kind's approved MK-5 label; vanished / other / an unknown kind ⇒ a generic line, never blank (plan r0 §7 (4))
const KIND_COPY = { refund_charge: 'Reembolso al cliente', commission_reversal: 'Reversa de comisión e ISV', dispute_credit: 'Crédito por disputa ganada' };
// the Anuncio rows (OWNER-APPROVED 12-12; 3a pagos-core anuncioOf: kind 'anuncio' | 'anuncio_refund' + anuncio { week, gross_cents, zero? }):
// worded only when kind × zero × the sign of amount_cents agree; anything else ⇒ the generic line (never blank, never a guess)
const ANUNCIO_ZERO_SUB = { switch_off: 'Sherpa apagó los anuncios esa semana.', owner: 'Sherpa no cobró esta semana.' };
function anuncioWords(a) {
  const x = a.anuncio; if (!isObj(x)) return null;
  const d = weekStart(x.week); if (!d) return null;
  const wk = `Anuncio · semana del ${d}`;
  if (a.kind === 'anuncio_refund') return x.zero === undefined && a.amount_cents > 0 ? { label: `Devolución de anuncio · semana del ${d}`, sub: '' } : null;   // 5
  if (a.kind !== 'anuncio') return null;
  if (x.zero === undefined) return a.amount_cents < 0 ? { label: wk, sub: '' } : null;                                                                         // 1
  if (a.amount_cents !== 0) return null;
  if (x.zero === 'comp') return { label: 'Semana gratis · Favorito Sherpa', sub: wk };                                                                          // 2
  return ANUNCIO_ZERO_SUB[x.zero] ? { label: `${wk} · sin cobro`, sub: ANUNCIO_ZERO_SUB[x.zero] } : null;                                                     // 3 / 4
}
export function adjustmentRow(a, now) {
  if (!isObj(a) || !Number.isSafeInteger(a.amount_cents)) return null;
  const an = anuncioWords(a);
  if (an) return { kind: a.kind, order_ref: null, label: an.label, value: signed2(a.amount_cents), neg: a.amount_cents < 0, pos: a.amount_cents > 0, sub: an.sub };
  const k = KIND_COPY[a.kind] || 'Ajuste';
  const ord = orderLabel(a.order_no);
  return { kind: a.kind, order_ref: typeof a.order_ref === 'string' ? a.order_ref : null, label: ord ? `${k} · ${ord}` : k,
    value: signed2(a.amount_cents), neg: a.amount_cents < 0, pos: a.amount_cents > 0, sub: '' };
}
// a charged row's dispute window, chip and action are disputa-logic's (statementRow / orderRow, U2): ONE source
// carried: the approved MK-5 reason copy; any other public code ⇒ the generic line (never blank, never the code)
const REASON_COPY = { cash_evidence_missing: 'Efectivo aún no entregado a Sherpa', card_door_evidence_missing: 'Tarjeta al entregar sin confirmar' };
export const REASON_GENERIC = 'En revisión';
export const reasonText = (code) => REASON_COPY[code] || REASON_GENERIC;
export function carriedBlock(c, toRange) {
  if (!isObj(c) || !Number.isSafeInteger(c.count) || c.count < 1) return null;
  const title = c.count === 1 ? '1 pedido pasa a la próxima semana' : `${c.count} pedidos pasan a la próxima semana`;
  const food = Number.isSafeInteger(c.food_cents) ? `${lempiras2(c.food_cents)} en comida. ` : '';   // null (until S8b) ⇒ no amount
  const help = `${food}Entran en el estado de cuenta${toRange ? ` del ${toRange}` : ' de la próxima semana'} cuando el cobro quede confirmado.`;
  const rows = (Array.isArray(c.orders) ? c.orders : []).filter((o) => isObj(o) && typeof o.order_ref === 'string')
    .map((o) => ({ order_ref: o.order_ref, label: orderLabel(o.order_no) || 'Pedido', reason: reasonText(o.reason) }));
  return { title, help, rows, more: typeof c.next_cursor === 'string' };
}
// the week's `payment` is the WEEK ROW's (getPagos), the frame's only source of state and dates
export function statementLede(st, weekPayment, bank, now) {
  const parts = [];
  if (Number.isSafeInteger(st && st.published_at)) parts.push(`Publicado el ${dayDate(st.published_at)}.`);
  const p = paymentOf(weekPayment); const d = p && p.obligation_cents > 0 && p.state !== 'paid' ? payOnShown(p, now) : null;
  const bl = bankLine(bank);
  if (d !== null && bl) parts.push(`El pago sale el ${dayOf(d)} a ${bl}.`);
  return parts.join(' ');
}
// the statement's status chip (MK-5 frame 2 header): the week row's chip, big
export const statementChip = (weekPayment, now) => paymentChip(weekPayment, now);

// ── documents (S8b: every doc pending until S8c issues it; issued ⇒ number + issued_at; an NC names its `original`) ────────────
const DOC_RE = /^\d{3}-\d{3}-\d{2}-\d{8}$/;
export function docRow(d) {
  if (!isObj(d) || typeof d.doc_ref !== 'string' || (d.doc_type !== 'factura' && d.doc_type !== 'nc') || !Number.isSafeInteger(d.total_cents)) return null;
  const issued = d.status === 'issued' && typeof d.number === 'string' && DOC_RE.test(d.number);
  const kind = d.doc_type === 'factura' ? 'Factura Sherpa' : 'Nota de crédito';
  const what = d.doc_type === 'factura' ? `Comisión + ISV · ${lempiras2(d.total_cents)}` : `${lempiras2(d.total_cents)}`;
  // O-7 «Corrige la factura {número}» (owner crop v4): an NC names the ORIGINAL factura from the summary's original_number (3a 4d45e7207:
  // decided by the original's state; null while it is pending or unverified ⇒ no prefix)
  const on = d.doc_type === 'nc' && typeof d.original_number === 'string' && DOC_RE.test(d.original_number) ? d.original_number : null;
  let sub = on ? `Corrige la factura ${on} · ${what}` : what;
  if (issued && Number.isSafeInteger(d.issued_at)) sub += ` · emitida el ${dayDate(d.issued_at)}`;
  // O-6 (owner crop): pending ⇒ no number, no «Ver» / PDF
  return { doc_ref: d.doc_ref, doc_type: d.doc_type, title: issued ? `${kind} ${d.number}` : kind, sub, pending: !issued, viewable: issued };
}
// r1: `ncs` is the FIRST page (≤ 50); `ncs_next_cursor` ⇒ «Ver más» (getStatement part 'ncs'); extra pages append through docRow
export function documentRows(docs) {
  if (!isObj(docs)) return null;
  const all = [docs.factura, ...(Array.isArray(docs.ncs) ? docs.ncs : [])].filter((x) => x !== null && x !== undefined);
  const rows = all.map((d) => docRow(d));
  if (rows.some((r) => r === null)) return null;
  // O-6 (owner, crop v4 APPROVED 12-03): «Pendientes» first, then «Emitidos»; a group is drawn only when it has a row
  const groups = [['Pendientes', rows.filter((r) => r.pending)], ['Emitidos', rows.filter((r) => !r.pending)]].filter(([, g]) => g.length).map(([label, g]) => ({ label, rows: g }));
  return { rows, groups, next_cursor: typeof docs.ncs_next_cursor === 'string' ? docs.ncs_next_cursor : null };
}
// frame 4 — getFiscalDoc [S8b; owner crop Sezq8Zm8: per-branch lines (O-9), no «Son:» (O-10)]. Pending (every doc until
// S8c) ⇒ no number, no CAI / range / fecha límite / issuer: the period, the recipient, the lines and the totals only. Never the bank.
export function fiscalDocView(b) {
  if (!isObj(b) || (b.doc_type !== 'factura' && b.doc_type !== 'nc') || !isObj(b.totals) || !Array.isArray(b.lines) || !isObj(b.recipient) || !isObj(b.period)) return null;
  const t = b.totals;
  if (![t.commission_cents, t.isv_cents, t.total_cents].every(Number.isSafeInteger)) return null;
  const issued = b.status === 'issued' && typeof b.number === 'string' && DOC_RE.test(b.number);
  const str = (v) => (typeof v === 'string' && v ? v : null);
  const range = weekRange(b.period.from, b.period.to);
  const lines = b.lines.map((l) => (isObj(l) && Number.isSafeInteger(l.commission_cents) && Number.isSafeInteger(l.orders)
    ? { label: `Comisión por servicio de plataforma · ${str(l.name) || 'Sucursal'}`, sub: `Semana ${range} · ${plural(l.orders, 'pedido', 'pedidos')}`, value: lempiras2(l.commission_cents) } : null));
  if (lines.some((l) => l === null)) return null;
  const r = b.recipient;
  return {
    kind: b.doc_type === 'factura' ? 'Factura' : 'Nota de crédito', title: b.doc_type === 'factura' ? 'Factura Sherpa' : 'Nota de crédito Sherpa',
    pending: !issued, number: issued ? b.number : null, issued: issued && Number.isSafeInteger(b.issued_at) ? `Emitida el ${dayDate(b.issued_at)}` : null,
    fiscal: issued ? { cai: str(b.cai), range: isObj(b.range) && str(b.range.from) && str(b.range.to) ? `${b.range.from} a ${b.range.to}` : null, fecha_limite: str(b.fecha_limite) } : null,
    issuer: issued && isObj(b.issuer) ? { razon_social: str(b.issuer.razon_social), rtn: str(b.issuer.rtn), address: str(b.issuer.address) } : null,
    recipient: { razon_social: str(r.razon_social), rtn: str(r.rtn), address: str(r.address) },
    lines, subtotal: lempiras2(t.commission_cents), isv: lempiras2(t.isv_cents), total: lempiras2(t.total_cents),
    corrects: isObj(b.original) && str(b.original.number) ? `Corrige la factura ${b.original.number}` : null,
    payment: `Compensación en el estado de cuenta de la semana ${range}.`,
  };
}

// ── branch orders (frame 3) ────────────────────────────────────────────────────────────────────────────────────────────────
// MK-5 frame 3 chips (S8b §5): the source's payment_method codes
const METHOD = { online: { tone: 'sky', text: 'Tarjeta en la app' }, cash: { tone: 'mint', text: 'Efectivo' }, card_delivery: { tone: 'lav', text: 'Tarjeta al entregar' } };
export function orderRow(o) {
  if (!isObj(o) || typeof o.order_ref !== 'string' || !Number.isSafeInteger(o.food_cents)) return null;
  // O-12 (owner 12-03): no time of day on screen; `at` still orders the rows (O-11) and places them under their day
  return { order_ref: o.order_ref, no: Number.isSafeInteger(o.order_no) ? `#${o.order_no}` : '', amount: lempiras2(o.food_cents),
    at: Number.isSafeInteger(o.at) ? o.at : null, method: METHOD[o.method] || null };   // method null ⇒ no chip
}
// O-11 (r1): rows by `at` newest first, then order_ref; rows without `at` last
export const sortOrders = (rows) => rows.filter(Boolean).slice().sort((a, b) => (a.at === null) - (b.at === null) || (b.at || 0) - (a.at || 0) || (a.order_ref < b.order_ref ? -1 : a.order_ref > b.order_ref ? 1 : 0));
// day dividers (S8b §5; O-11 newest first): `days` is the WHOLE branch-week; rows group under the HN day of their `at`
export function dayGroups(days, rows) {
  if (!Array.isArray(days)) return null;
  const okDay = (d) => isObj(d) && typeof d.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.day) && Number.isSafeInteger(d.orders) && Number.isSafeInteger(d.food_cents);
  if (!days.every(okDay)) return null;
  const keyOf = (ms) => hn(ms).toISOString().slice(0, 10);
  const groups = days.map((d) => {
    const ms = Date.parse(`${d.day}T12:00:00Z`) + HN_OFFSET_MS;
    return { day: d.day, label: dayDate(ms), sub: `${plural(d.orders, 'pedido', 'pedidos')} · ${lempiras2(d.food_cents)}`,
      rows: rows.filter((r) => r && r.at !== null && keyOf(r.at) === d.day).sort((a, b) => b.at - a.at || (a.order_ref < b.order_ref ? -1 : 1)) };
  }).filter((g) => g.rows.length);
  // #753 P2-3: a row no day places (no frozen time: the seal's sale `at: null`) is never dropped — it follows the dated groups, in the
  // given order, under «Sin fecha» (no count line: `days` counts dated orders only), so «Mostrando N de M» stays true
  const placed = new Set(groups.flatMap((g) => g.rows));
  const rest = rows.filter((r) => r && !placed.has(r));
  if (rest.length) groups.push({ day: null, label: 'Sin fecha', sub: null, rows: rest });
  return groups;
}
export function ordersLede(rangeText, page) {
  const n = isObj(page) && Number.isSafeInteger(page.total_orders) ? page.total_orders : null;
  const f = isObj(page) && Number.isSafeInteger(page.total_food_cents) ? page.total_food_cents : null;
  const bits = [`Semana ${rangeText}`];
  if (n !== null) bits.push(plural(n, 'pedido', 'pedidos'));
  if (f !== null) bits.push(`${lempiras2(f)} en comida`);
  return `${bits.join(' · ')}. Los pedidos que pasan a la próxima semana no aparecen acá.`;
}
export const shownOf = (shown, total) => `Mostrando ${shown} de ${total}`;

// ── the session cache (plan r0 §2 perf; sheet 7b): keyed uid + payee, wiped on deny / sign-out ───────────────────────────────
export const cacheKey = (uid, payee) => (typeof uid === 'string' && uid && typeof payee === 'string' && PAYEE_RE.test(payee) ? `pagos:${uid}:${payee}` : null);
// the 12-hour time already ends «a. m.» / «p. m.»: it closes the sentence (16b: never «a. m..»)
export const staleText = (ms) => `No pudimos actualizar. Mostramos lo último que vimos, de las ${at12(ms)}`;
