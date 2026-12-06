// «Disputas» (U3, Sherpa-admin; PAY-MK-7 v4 8mjfawbu v…0438, owner-approved 12-05) — the pure decisions that do not depend on the
// S10 response shapes: money, the countdown, dates, the six fixed sentences, the reason labels, the chips and the timeline.
// The wire parsing (getDisputes / getDisputeEvidence / decideDispute) joins this module when 3a's shapes brief lands.
import { dayText, dateText, weekText } from './restaurantes-logic.js';
import { clock12 } from './portal-time.js';

const isMs = (v) => Number.isSafeInteger(v) && v > 0;
const own = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);

export { money, orderNo } from './portal-format.js';

// ── the countdown to a server deadline (frames 1, 4): floor, never rounded up; «soon» strictly under 6 h ───────────────────
const SOON_MS = 6 * 3600e3;
export function countdown(deadline, now) {
  if (!isMs(deadline) || !Number.isFinite(now)) return null;
  const left = deadline - now;
  if (left <= 0) return null;
  const mins = Math.max(1, Math.floor(left / 60e3));
  const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
  const text = d > 0 ? (h > 0 ? `${d} d ${h} h` : `${d} d`) : h > 0 ? (m > 0 ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
  return { text, soon: left < SOON_MS };
}

// ── dates, Honduras time (UTC−6), THE portal clock (clock12; advisor 12-05: the 11-13 rule outranks MK-7's 24 h sample figures)
export const time = (ms) => (isMs(ms) ? clock12(ms) : null);
export const day = (ms) => (isMs(ms) ? dayText(ms) : null);
export const dayTime = (ms) => (isMs(ms) ? dateText(ms) : null);
export const week = (from, toExcl) => weekText(from, toExcl);

// ── the six fixed sentences: ONE table for the admin page and the restaurant's page (MK-6 crop = MK-7 v4) ───────────────────
const SENTENCE = Object.freeze({
  evidence_supports_restaurant: 'La evidencia del pedido respalda tu disputa.',
  customer_unresponsive: 'El cliente no respondió a la consulta de Sherpa.',
  other_won: 'Sherpa revisó el caso y lo resolvió a tu favor.',
  missing_item_confirmed: 'Se confirmó que faltó un producto en el pedido.',
  quality_issue_confirmed: 'Se confirmó un problema de calidad en el pedido.',
  other_lost: 'Sherpa revisó el caso y el cargo se mantiene.',
});
export const CODES = Object.freeze({
  won: Object.freeze(['evidence_supports_restaurant', 'customer_unresponsive', 'other_won']),
  lost: Object.freeze(['missing_item_confirmed', 'quality_issue_confirmed', 'other_lost']),
});
export const sentence = (code) => (own(SENTENCE, code) ? SENTENCE[code] : null);

// ── reason labels: an unknown code reads «Otro», never the raw code ─────────────────────────────────────────────────────────
const TICKET = Object.freeze({ missing: 'Faltó algo', wrong: 'Producto equivocado', late: 'Llegó tarde', other: 'Otro' });
const MERCHANT = Object.freeze({ delivered_complete: 'El pedido se entregó completo', received_as_ordered: 'El cliente recibió lo que pidió', other: 'Otro' });
export const ticketReason = (c) => (own(TICKET, c) ? TICKET[c] : 'Otro');
export const merchantReason = (c) => (own(MERCHANT, c) ? MERCHANT[c] : 'Otro');

// ── chips (no amber): lavender pending, sky review, mint won / expired, rose lost ─────────────────────────────────────────────
export function chipOf(d) {
  if (!d || typeof d !== 'object') return null;
  if (d.state === 'pending') return d.review === true ? ['sky', 'En revisión'] : ['lav', 'Pendiente'];
  if (d.state === 'won') return d.expired === true ? ['mint', 'Vencida'] : ['mint', 'Ganada'];
  if (d.state === 'lost') return ['rose', 'No aprobada'];
  return null;
}

// ── the timeline: the six flow steps always (absent ⇒ time null, drawn hollow «Sin registro»); «Cancelado» only when present ──
const STEPS = Object.freeze([['new_at', 'Recibido'], ['preparing_at', 'En preparación'], ['ready_at', 'Listo'], ['out_for_delivery_at', 'En camino'],
  ['delivered_at', 'Entregado'], ['completed_at', 'Completado']]);
export function timelineSteps(tl) {
  const src = tl && typeof tl === 'object' ? tl : {};
  const out = STEPS.map(([k, label]) => ({ label, time: time(src[k]) }));
  if (isMs(src.cancelled_at)) out.push({ label: 'Cancelado', time: time(src.cancelled_at) });
  return out;
}
