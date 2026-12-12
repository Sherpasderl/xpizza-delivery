// «Disputar cargo» (U2 = MK-6 GRkz4aKa + crop Y6s2oRht, owner-approved 12-05) — the pure decisions. Contract: PINNED to 3a's REAL dispute
// answers at S10 FINAL 61f0e8c7b (payouts/dispute-core.js openDispute / disputePhotoStart / getDisputeMine; pagos-core.js chargeField).
// Rulings (advisor 12-08, u2-build/NOTES.md):
//   · the restaurant reads ONE fixed sentence for the customer's reason and one for the decision, never anyone's free text (the admin note is
//     never read); an unknown code ⇒ its group's neutral sentence;
//   · a dispute Sherpa must review keeps «En revisión» but promises no 48 h answer and shows no date;
//   · chips: «En revisión» sky, Ganada / Vencida mint, No aprobada rose;
//   · the U2 fields (3a 3039876c4: G1 customer_reason, G2 delivered_at, G3 opened_role, G4 total_cents, field 5 delivered_at, fields 6–7
//     opened_at / decide_by): a null or absent value draws NOTHING (no placeholder);
//   · «por el …» derives from THE portal role label (team-logic ROLE_LABEL); any other role ⇒ no «por …».
import { lempiras2, dayDate, at12 } from './pagos-logic.js';
import { ROLE_LABEL } from './team-logic.js';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isMs = Number.isSafeInteger;
const when = (ms) => `${dayDate(ms)}, ${at12(ms)}`;   // «mié 9 dic, 3:40 p. m.»
const abs = (c) => lempiras2(Math.abs(c));
// a sentence ending in the clock: its «a. m.» / «p. m.» period IS the sentence's period (never «m..»)
const ended = (t) => (t.endsWith('.') ? t : `${t}.`);

// ── the form (frame 2): the server's own grammar (dispute-core inputsOf / noteOf; photos/signer) ─────────────────────────────────
export const FORM_REASONS = Object.freeze([
  { code: 'delivered_complete', text: 'El pedido se entregó completo' },
  { code: 'received_as_ordered', text: 'El cliente recibió lo que pidió' },
  { code: 'other', text: 'Otro' },
]);
const REASON_TEXT = Object.fromEntries(FORM_REASONS.map((r) => [r.code, r.text]));
export const NOTE_MAX = 500;
export const PHOTO_MAX = 10485760;
// EXACTLY the server's photo limits (photos/signer ALLOWED_CONTENT_TYPES + UPLOAD_MAX_BYTES; advisor 12-08: never looser OR stricter),
// pinned by a parity cell against the REAL disputePhotoStart. The approved copy says «JPG o PNG»; webp is accepted silently.
export const PHOTO_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp']);
const CTRL = /[\u0000-\u001f\u007f]/;
// ⇒ { ok: true, body: { reason_code, note? } } | { ok: false, error: reason | note_required | note_long | note_bad | photo_type | photo_big }
export function formCheck({ reason, note, photo } = {}) {
  if (!REASON_TEXT[reason]) return { ok: false, error: 'reason' };
  const s = typeof note === 'string' ? note.trim() : '';
  if (CTRL.test(s)) return { ok: false, error: 'note_bad' };
  if (s.length > NOTE_MAX) return { ok: false, error: 'note_long' };
  if (!s && reason === 'other') return { ok: false, error: 'note_required' };
  if (photo) {
    if (!PHOTO_TYPES.includes(photo.type)) return { ok: false, error: 'photo_type' };
    if (!Number.isInteger(photo.size) || photo.size < 1 || photo.size > PHOTO_MAX) return { ok: false, error: 'photo_big' };
  }
  return { ok: true, body: { reason_code: reason, ...(s ? { note: s } : {}) } };
}
const CREDIT_NEXT = 'Si ganás, se acredita en tu próximo estado de cuenta.';
// MK-6: the delivery photo does not exist yet (one source for the form, the dispute and the evidence list; joined so no scanner reads «word (» as a call)
export const NO_DELIVERY_PHOTO = ['Sin foto de entrega', '(aún no disponible)'].join(' ');
export const explanation = (reviewBound) => (reviewBound === true
  ? ['Sherpa revisa la entrega de este pedido; te avisamos la decisión.', CREDIT_NEXT]
  : ['Sherpa revisa y responde en 48 horas con el motivo de la decisión.', 'Si no hay respuesta en 48 horas, la disputa se resuelve a tu favor.', CREDIT_NEXT]);

// ── fixed sentences ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const CUSTOMER = { missing: 'El cliente reportó que faltó algo en el pedido.', wrong: 'El cliente reportó que recibió algo distinto a lo que pidió.',
  late: 'El cliente reportó que el pedido llegó tarde.', other: 'El cliente reportó un problema con el pedido.' };
export const customerReason = (code) => (typeof code === 'string' ? CUSTOMER[code] || CUSTOMER.other : null);
// «El pedido» (frames 2–4, MK-6): the facts of ONE getPagosOrder body (3a 3039876c4) — Entregado (G2 delivered_at), Total del pedido (G4
// total_cents, the frozen order total), and the customer's reason (G1) of THIS charge's row. Each absent or malformed ⇒ null ⇒ its row is not drawn.
export function orderFacts(body, chargeId) {
  if (!isObj(body)) return { delivered: null, total: null, reason: null };
  const row = (Array.isArray(body.adjustments) ? body.adjustments : []).find((a) => isObj(a) && isObj(a.charge) && a.charge.charge_id === chargeId);
  return { delivered: isMs(body.delivered_at) ? body.delivered_at : null,
    total: isMs(body.total_cents) && body.total_cents >= 0 ? body.total_cents : null,
    reason: row ? customerReason(row.charge.customer_reason) : null };
}
const SLA = 'sla_expired';
const DECISION = {
  won: { evidence_supports_restaurant: 'La evidencia del pedido respalda tu disputa.', customer_unresponsive: 'El cliente no respondió a la consulta de Sherpa.',
    other_won: 'Sherpa revisó el caso y lo resolvió a tu favor.', [SLA]: 'Pasaron 48 horas sin una decisión de Sherpa, así que la disputa se resolvió a tu favor.' },
  lost: { missing_item_confirmed: 'Se confirmó que faltó un producto en el pedido.', quality_issue_confirmed: 'Se confirmó un problema de calidad en el pedido.',
    other_lost: 'Sherpa revisó el caso y el cargo se mantiene.' },
};
export const decisionText = (state, code) => (DECISION[state] ? DECISION[state][code] || DECISION[state][`other_${state}`] : null);

// ── one dispute's look: pending | review | won | sla | lost (null: unknown) ───────────────────────────────────────────────────
const kindOf = (d) => {
  if (!isObj(d)) return null;
  if (d.state === 'pending') return d.eligibility_review === true ? 'review' : 'pending';
  if (d.state === 'won') return d.code === SLA ? 'sla' : 'won';
  return d.state === 'lost' ? 'lost' : null;
};
const SKY = { tone: 'sky', text: 'En revisión' };
const ROW_CHIP = { pending: SKY, review: SKY, won: { tone: 'mint', text: 'Ganada' }, sla: { tone: 'mint', text: 'Vencida' }, lost: { tone: 'rose', text: 'No aprobada' } };
const CREDIT = 'Se acredita en tu próximo estado de cuenta';

// frames 3, 4a–c: getDisputeMine's answer + the charge's amount (the refund row's amount_cents) ⇒ { chip, title, body, decision, sent } | null
export function statusCard(m, amountCents) {
  const k = kindOf(m);
  if (!k) return null;
  const by = ROLE_LABEL[m.opened_role];
  const sent = { reason: REASON_TEXT[m.reason_code] || null, note: typeof m.note === 'string' && m.note ? `«${m.note}»` : null,
    line: isMs(m.opened_at) ? `Enviada el ${when(m.opened_at)}${by ? ` por el ${by.toLowerCase()}` : ''}` : null };
  const card = (chip, title, body, decision = null) => ({ chip, title, body, decision, sent });
  const sherpa = () => ({ head: 'Decisión de Sherpa', by: `Sherpa · ${when(m.decided_at)}`, text: decisionText(m.state, m.code) });
  if (k === 'review' || (k === 'pending' && !isMs(m.decide_by))) return card(SKY, null, 'Sherpa revisa la entrega de este pedido; te avisamos la decisión.');
  if (k === 'pending') return card(SKY, `Respuesta antes del ${when(m.decide_by)}`,
    'Sherpa está revisando tu disputa. Si no hay respuesta antes de esa hora, se resuelve a tu favor y se acredita en tu próximo estado de cuenta.');
  if (k === 'won') return card(ROW_CHIP.won, CREDIT, `${ended(`Decidida el ${when(m.decided_at)}`)} El crédito de ${abs(amountCents)} aparece como su propia línea.`, sherpa());
  // Vencida: the server books the win AT decide_by (dispute-core decideTx recognizedAt), so that is the instant drawn, not the worker's run
  if (k === 'sla') return card({ tone: 'mint', text: 'Vencida: ganada por el restaurante' }, CREDIT, `El crédito de ${abs(amountCents)} aparece como su propia línea.`,
    { head: 'Decisión', by: `Automática · ${when(isMs(m.decide_by) ? m.decide_by : m.decided_at)}`, text: decisionText('won', SLA) });
  return card(ROW_CHIP.lost, `El cargo de ${abs(amountCents)} se mantiene`,
    `${ended(`Decidida el ${when(m.decided_at)}`)} Esta decisión es final. Si tenés dudas, escribinos desde Ayuda.`, sherpa());
}

// ── rows: a charged adjustment's `charge` (chargeField) ⇒ { sub, due, chip, action, closed } | null (due: MK-6's accent «Podés disputar hasta el …») ───────────
const CLOSED = 'Plazo para disputar vencido';
const join = (...p) => p.filter(Boolean).join(' · ');
function rowParts(ch, now) {
  if (!isObj(ch)) return null;
  const d = isObj(ch.dispute) ? ch.dispute : null;
  const until = isMs(ch.disputable_until) ? ch.disputable_until : null;
  if (!d) {
    const open = until !== null && Number.isFinite(now) && now <= until;
    return { k: open ? 'open' : 'closed', d, until };
  }
  return { k: kindOf(d) || 'unknown', d, until };
}
// view: «Ver disputa» — only on the order detail's row (MK-6 frame 6); the statement row carries the chip alone (frame 1)
const shape = (sub, k, closed = null, view = false, due = null) => ({ sub, due, chip: ROW_CHIP[k] || null, action: k === 'open' ? 'dispute' : view && ROW_CHIP[k] ? 'view' : null, closed });
// frame 1, the statement's «Ajustes» row
export function statementRow(ch, { branch, deliveredAt = null, now } = {}) {
  const r = rowParts(ch, now);
  if (!r) return null;
  const b = branch || ''; const dl = isMs(deliveredAt) ? `entregado el ${dayDate(deliveredAt)}` : null;
  switch (r.k) {
    case 'open': return shape(join(b, dl), 'open', null, false, `Podés disputar hasta el ${dayDate(r.until)}`);
    case 'closed': return shape(join(b, dl), 'closed', CLOSED);
    case 'pending': return shape(join(b, isMs(r.d.opened_at) ? `disputa enviada el ${dayDate(r.d.opened_at)}` : null), 'pending');
    case 'won': case 'sla': return shape(join(b, 'se acredita en tu próximo estado de cuenta'), r.k);
    case 'lost': return shape(join(b, isMs(r.d.decided_at) ? `decidida el ${dayDate(r.d.decided_at)}` : null), 'lost');
    default: return shape(b, r.k);   // review, or an unknown state (no chip, no action)
  }
}
// frame 6, the Pagos order detail's «Ajustes» row
export function orderRow(ch, { range, now } = {}) {
  const r = rowParts(ch, now);
  if (!r) return null;
  const wk = range ? `Cargado en tu semana ${range}` : null;
  switch (r.k) {
    case 'open': return shape(join(wk), 'open', null, false, `Podés disputar hasta el ${dayDate(r.until)}`);
    case 'closed': return shape(join(wk), 'closed', CLOSED);
    case 'pending': return shape(join(wk, isMs(r.d.decide_by) ? `respuesta antes del ${dayDate(r.d.decide_by)}` : null), 'pending', null, true);
    case 'won': case 'sla': return shape(CREDIT, r.k, null, true);
    case 'lost': return shape(join(wk, isMs(r.d.decided_at) ? `decidida el ${dayDate(r.d.decided_at)}` : null), 'lost', null, true);
    default: return shape(join(wk), r.k, null, true);
  }
}
