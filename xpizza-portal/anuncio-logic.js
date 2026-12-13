// Portal «Marketing» — the «Anuncio» (paid weekly placement; «Patrocinado» in the app), the NON-DRAWING half, DARK (advisor 11-14).
// Pure: the weeks read, the server's eligibility rendered (never decided here), the booking list, every write's outcome. No DOM, no
// copy: every state is a KEY the screens will word behind the SHIP GATE (MOCKUP-portal-marketing v5 screens 4 / 4b / 6).
//
// NO MONEY IS COMPUTED HERE. The price is the server's `price_cents` as-is (Sherpa-set, platform_config/marketing; copied onto each
// booking AT booking). Hidden days are shown as a COUNT only («Días sin mostrar: N»): the pro-rata amount belongs to the restaurant
// ledger (PLAN-sherpa-ledger-and-payouts.md:16, r4.6 amendment 5), which serves no line yet — advisor ruling 11-14. There is no
// payment or charge call: a booking only reserves the week; the ledger posts it later.
// THE CAP (owner 11-14: ≤ 2 booked weeks in any rolling 4-week window per branch) is the SERVER's alone: a week it would refuse reads
// `capped`, a book over it is 409 cap_reached with the server's `next_week` hint (or null). Nothing here counts weeks.
//
// THE SERVER (3a feat/marketing-offers-3a @ dad98ad42 — anuncio-logic.test.mjs runs the REAL cores at that ref):
//   anuncio-core.js:5-7    getAnuncioWeeks GET ?rid= · anuncioBook POST { rid, week } · anuncioCancel POST { rid, booking_id }
//   anuncio-core.js:10,63  ONE slot per week, platform-wide: a week reads free | mine | taken | capped (taken wins over capped)
//   anuncio-core.js:85-89,121,135 a book over the cap ⇒ 409 { error: 'cap_reached', next_week } — the first bookable week the cap allows (other
//                          restaurants' slots NOT checked: booking it can still be week_taken), or null
//   anuncio-core.js:35     every call 409 anuncio_disabled while the switch is off (a cancel is allowed: it only releases)
//   anuncio-core.js:61-63  { price_cents, eligibility: { eligible, rating, rating_count, reasons }, weeks: [{ week, starts_at, cancel_until, state }] }
//   anuncio-core.js:72     the book body is rid + week ONLY — a price never comes from the client
//   anuncio-core.js:105-138 a 503 after the slot transaction releases this call's slot; if the release fails too, the slot stays
//                          written without its booking record (re-booking repairs it)
//   anuncio-model.js:34-43 eligibility reasons today: not_enough_ratings | rating_below | config_unavailable (the «not paused-heavy»
//                          term arrives with merit-5f as a NEW code — an unknown code renders «No disponible», never eligible)
//   offers-core.js:237     getMarketing's bookings: { id, week, status, price_cents, cancel_deadline, hidden_days }

// THE CAP's copy — OWNER-APPROVED 11-14 verbatim (PLAN-portal-marketing-r1 §8); the drawing half shows it, nothing here decides it.
// {fecha} is the server's next_week, worded by the screen (the week's start). Every other Anuncio string stays a ⟦key⟧ (SHIP GATE).
export const CAP_COPY = Object.freeze({
  capRule: 'Para que todos los restaurantes tengan su turno, podés tener hasta 2 semanas en cualquier período de 4.',
  capped: 'Fuera de tu límite',
  capReached: 'Ya tenés 2 semanas en este período de 4.',
  capNext: (fecha) => `Podés reservar desde la semana del ${fecha}, si sigue libre.`,
  capNone: 'Vas a poder reservar más adelante, cuando se abran nuevas semanas o si cancelás una de las tuyas.',
});

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
const WEEK_RE = /^W\d{4}-\d{2}-\d{2}$/;
const BOOKING_ID_RE = /^b_[a-z2-7]{12}$/;
const QUARTER_RE = /^\d{4}-Q[1-4]$/;

// ── the FREE week's attempt identity (PLAN-merit-rewards-r4 §2.5) ─────────────────────────────────────────────────────────────
// The portal makes the booking id ONCE per user action and re-sends it verbatim on every retry: the server replays a lost ack with the
// same booking and never books twice. A SYNCED COPY of the server's AM.bookingIdOf (marketing/anuncio-model.js cannot load in a
// browser), pinned byte-for-byte by anuncio-freeweek.test.mjs's parity cell (rule 4).
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
export const bookingIdOf = (bytes) => `b_${Array.from(bytes, (b) => B32[b & 31]).join('')}`;
export const newBookingId = () => bookingIdOf(globalThis.crypto.getRandomValues(new Uint8Array(12)));
export const freeAttempt = (week) => ({ week, free: true, booking_id: newBookingId() });

// ── eligibility: the SERVER's verdict, rendered ───────────────────────────────────────────────────────────────────────────────
// → { state: 'eligible' | 'not_eligible' | 'unavailable', reasons, rating, rating_count, thresholds }. Eligible ONLY when the server says
// eligible === true with no reason at all. A reason this portal doesn't know — or a Sherpa-side config gap — is the neutral
// 'unavailable' («No disponible»), never 'eligible' and never a guessed reason.
export const KNOWN_REASONS = Object.freeze(['not_enough_ratings', 'rating_below', 'paused_heavy']);   // 3a f4423aad5 (M2 FINAL)
// Sherpa's thresholds the Requisitos copy names (owner-approved delta copy 11/12/14/16) — the server's, verbatim, from the SAME config it
// judged with; anything malformed ⇒ null (the copy that needs a number is then not drawn — never a default, never a guess)
const thresholdsOf = (t) => (isObj(t) && typeof t.rating_min === 'number' && t.rating_min > 0 && t.rating_min <= 5 && isInt(t.min_ratings, 0, 1e6)
  && typeof t.paused_max_h_30d === 'number' && Number.isFinite(t.paused_max_h_30d) && t.paused_max_h_30d > 0 && t.paused_max_h_30d <= 720
  ? { rating_min: t.rating_min, min_ratings: t.min_ratings, paused_max_h_30d: t.paused_max_h_30d } : null);
export function eligibilityView(e) {
  const nums = { rating: isObj(e) && typeof e.rating === 'number' ? e.rating : null, rating_count: isObj(e) && isInt(e.rating_count, 0, 1e9) ? e.rating_count : null, thresholds: isObj(e) ? thresholdsOf(e.thresholds) : null };
  if (!isObj(e) || !Array.isArray(e.reasons) || typeof e.eligible !== 'boolean') return { state: 'unavailable', reasons: [], ...nums };
  if (e.reasons.some((r) => !KNOWN_REASONS.includes(r))) return { state: 'unavailable', reasons: [], ...nums };
  if (e.eligible === true) return e.reasons.length === 0 ? { state: 'eligible', reasons: [], ...nums } : { state: 'unavailable', reasons: [], ...nums };
  return e.reasons.length ? { state: 'not_eligible', reasons: [...e.reasons], ...nums } : { state: 'unavailable', reasons: [], ...nums };
}

// ── the weeks read ────────────────────────────────────────────────────────────────────────────────────────────────────────────
// res (api.js rawCall) → { kind: 'off' } | { kind: 'denied' } | { kind: 'unknown' } | { kind: 'unreadable' } |
// { kind: 'ok', price_cents, eligibility, weeks: [{ week, starts_at, cancel_until, state, bookable }] }.
// A week is bookable ONLY when it is free AND the server's eligibility says eligible; `mine` (already this branch's), `taken` and
// `capped` (the server's cap) never are — one slot per week. The state is the server's verbatim; an unknown one is 'unknown'.
// The FREE week (r4 §3): `quarter` (shape-checked, else null) and `free` — available | used | not_entitled | unknown | pending, any
// other value 'unknown', no field (an older server) null. offerFree ONLY on a bookable week whose free is 'available' (the server's
// free path checks the same eligibility); unknown / pending ⇒ freeRetry (a retry state — NEVER a paid fallback; the paid booking stays
// the merchant's explicit choice).
const FREE_STATES = Object.freeze(['available', 'used', 'not_entitled', 'unknown', 'pending']);
export function weeksModel(res) {
  if (!res || res.transport || res.malformed) return { kind: 'unknown' };
  const b = isObj(res.body) ? res.body : {};
  if (res.status === 409 && b.error === 'anuncio_disabled') return { kind: 'off' };
  if (res.status === 401 || res.status === 403) return { kind: 'denied' };
  if (res.status !== 200) return { kind: 'unknown' };
  if (b.ok !== true || !isInt(b.price_cents, 100, 10_000_000) || !Array.isArray(b.weeks)) return { kind: 'unreadable' };
  const eligibility = eligibilityView(b.eligibility);
  const weeks = b.weeks.filter((w) => isObj(w) && WEEK_RE.test(String(w.week))).map((w) => {
    const state = ['free', 'mine', 'taken', 'capped'].includes(w.state) ? w.state : 'unknown';
    const bookable = state === 'free' && eligibility.state === 'eligible';
    const free = w.free === undefined ? null : FREE_STATES.includes(w.free) ? w.free : 'unknown';
    return { week: w.week, starts_at: w.starts_at, cancel_until: w.cancel_until, state, bookable,
      quarter: typeof w.quarter === 'string' && QUARTER_RE.test(w.quarter) ? w.quarter : null,
      free, offerFree: bookable && free === 'available', freeRetry: free === 'unknown' || free === 'pending' };
  });
  return { kind: 'ok', price_cents: b.price_cents, eligibility, weeks };
}

// ── the bookings (getMarketing's `bookings`) ──────────────────────────────────────────────────────────────────────────────────
// → [{ id, week, status, price_cents, cancel_deadline, cancellable, free, comp_quarter }] — the price as the server stored it. OWNER 12-07
// (DECISIONS «Rule 36 ESCALATION Anuncio ledger»): a booked week is the FULL price, refunds are whole-week only — the server's per-day
// hidden_days never reach the view (supersedes the 11-14 count-only ruling). No refund, no net, no amount derived here. A FREE week (r4 §3): price 0 is a price ONLY with
// the server's allowlisted comp { kind: 'merit_free_week', quarter } (shown as free, never null); a 0 without it stays unreadable.
const freeComp = (c) => isObj(c) && c.kind === 'merit_free_week' && typeof c.quarter === 'string' && QUARTER_RE.test(c.quarter);
const priceOf = (x) => (freeComp(x.comp)
  ? { price_cents: x.price_cents === 0 ? 0 : null, free: x.price_cents === 0, comp_quarter: x.price_cents === 0 ? x.comp.quarter : null }
  : { price_cents: isInt(x.price_cents, 100, 10_000_000) ? x.price_cents : null, free: false, comp_quarter: null });
export function bookingsView(body, nowMs) {
  if (!isObj(body) || body.ok !== true || !isObj(body.switches) || !Array.isArray(body.bookings)) return null;
  return body.bookings.filter((x) => isObj(x) && BOOKING_ID_RE.test(String(x.id)) && WEEK_RE.test(String(x.week))).map((x) => ({
    id: x.id, week: x.week, status: x.status, ...priceOf(x),
    cancel_deadline: x.cancel_deadline,
    cancellable: x.status === 'reserved' && isInt(x.cancel_deadline, 0, 8.64e15) && nowMs <= x.cancel_deadline,
  }));
}

// ── writes ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// saved | refused { code, … } | unknown (503 / 500 / transport / malformed 200 — may have landed; a fresh read decides). Never a
// success the server did not state.
const CODES = Object.freeze({
  anuncio_disabled: 'off', week_taken: 'week_taken', already_booked: 'already_booked', not_eligible: 'not_eligible',
  too_many_bookings: 'too_many_bookings', cap_reached: 'cap_reached', branch_not_live: 'branch_not_live', slot_malformed: 'unreadable', current_malformed: 'unreadable',
  past_deadline: 'past_deadline', already_cancelled: 'already_cancelled', not_found: 'gone', bad_rid: 'invalid', bad_request: 'invalid',
  not_authorized: 'denied', missing_bearer_token: 'signed_out', invalid_credentials: 'signed_out',
  // the FREE week (r4 §2.5)
  free_week_not_entitled: 'free_not_entitled', free_week_used: 'free_used', attempt_cancelled: 'attempt_ended', attempt_released: 'attempt_ended', intent_mismatch: 'intent_mismatch',
});
export function refusalOf(status, b) {
  const out = { code: CODES[b.error] || 'other', server: b.error, status };
  if (b.error === 'bad_request' && b.reason === 'not_bookable') out.code = 'not_bookable';
  for (const k of ['field', 'reason', 'booking_id']) if (b[k] !== undefined) out[k] = b[k];
  if (b.error === 'free_week_used') out.quarter = typeof b.quarter === 'string' && QUARTER_RE.test(b.quarter) ? b.quarter : null;
  if (b.error === 'intent_mismatch' && typeof b.free === 'boolean') out.free = b.free;
  if (b.error === 'cap_reached') out.next_week = typeof b.next_week === 'string' && WEEK_RE.test(b.next_week) ? b.next_week : null;   // the server's hint, shape-checked
  if (b.error === 'not_eligible') out.eligibility = eligibilityView({ eligible: false, reasons: b.reasons, rating: null, rating_count: null }).state;
  return out;
}
const refusal = (res) => (res.status >= 400 && res.status < 500 && isObj(res.body) && typeof res.body.error === 'string' ? { outcome: 'refused', ...refusalOf(res.status, res.body) } : null);

// attempt { week } (paid) | { week, free: true, booking_id } (free). A FREE success is positive proof only: OUR id, the stored intent
// (`free: true` on the answer), the week reserved, L 0 with its comp. A paid success never carries a free intent or a comp.
export function classifyBook(attempt, res) {
  if (!res || res.transport || res.malformed) return { outcome: 'unknown' };
  if (res.status === 200) {
    const k = isObj(res.body) ? res.body.booking : null;
    const base = isObj(res.body) && res.body.ok === true && isObj(k) && BOOKING_ID_RE.test(String(k.id)) && k.week === attempt.week && k.state === 'reserved';
    const intent = attempt.free === true
      ? res.body.free === true && k.id === attempt.booking_id && k.price_cents === 0 && freeComp(k.comp)
      : res.body.free !== true && k.comp === undefined;
    return base && intent ? { outcome: 'saved', booking: k } : { outcome: 'unknown' };
  }
  return refusal(res) || { outcome: 'unknown' };
}
// attempt { bookingId }
export function classifyCancel(attempt, res) {
  if (!res || res.transport || res.malformed) return { outcome: 'unknown' };
  if (res.status === 200) return isObj(res.body) && res.body.ok === true && res.body.booking_id === attempt.bookingId && res.body.state === 'cancelled' ? { outcome: 'saved' } : { outcome: 'unknown' };
  return refusal(res) || { outcome: 'unknown' };
}

// After an UNKNOWN booking: ONLY positive proof settles (Codex #93 F5) — a booking for that week in the list ⇒ saved. Everything else
// stays UNKNOWN: a `free` / `capped` / `taken` week is a read, not our operation's answer (the write may still be in flight, or
// committed after the read — reads are not op-correlated), and `mine` with no LISTED booking means the two reads (not atomic) disagree.
// The weeks read stays part of the recovery: 3a's getAnuncioWeeksCore releases this branch's orphan slots (60272a791).
// A FREE attempt matches by booking id AND intent (comp present ⇔ free asked, r4 §2.5); a paid one never settles on a free booking.
export function classifyBookRecovery(attempt, weeksRes, marketingBody, nowMs) {
  const list = bookingsView(marketingBody, nowMs);
  const mine = attempt.free === true
    ? (x) => x.id === attempt.booking_id && x.week === attempt.week && x.free === true
    : (x) => x.week === attempt.week && x.free === false;
  if (list && list.some((x) => mine(x) && x.status !== 'cancelled')) return { outcome: 'saved' };
  return { outcome: 'unknown' };
}
// After an UNKNOWN cancel: the booking LISTED as cancelled ⇒ saved; missing from the list or still reserved ⇒ UNKNOWN (Codex #93 F5)
export function classifyCancelRecovery(attempt, marketingBody, nowMs) {
  const list = bookingsView(marketingBody, nowMs);
  const k = list ? list.find((x) => x.id === attempt.bookingId) : null;
  return { outcome: k && k.status === 'cancelled' ? 'saved' : 'unknown' };
}

// ONE write, settled — an UNKNOWN re-reads ONCE (calls injected: api.js anuncioBookRaw / anuncioCancelRaw, getAnuncioWeeksRaw,
// getMarketingRaw). A failed re-read stays unknown.
const ok200 = (r) => r && !r.transport && r.status === 200;
export async function settleBook(attempt, send, rereadWeeks, rereadMarketing, nowMs) {
  const first = classifyBook(attempt, await send());
  if (first.outcome !== 'unknown') return first;
  let w, g;
  try { [w, g] = await Promise.all([rereadWeeks(), rereadMarketing()]); } catch (_) { return { outcome: 'unknown' }; }
  if (!ok200(g)) return { outcome: 'unknown' };
  return classifyBookRecovery(attempt, w, g.body, nowMs);
}
// The FREE book: an UNKNOWN answer (503 / lost ack / transport) is re-sent ONCE with the SAME id (the server replays it: r4 §2.5);
// still unknown ⇒ the readback by id AND intent. A refusal is final (never re-sent); a failed readback stays unknown.
export async function settleFreeBook(attempt, send, rereadWeeks, rereadMarketing, nowMs) {
  for (let i = 0; i < 2; i += 1) {
    const r = classifyBook(attempt, await send());
    if (r.outcome !== 'unknown') return r;
  }
  let w, g;
  try { [w, g] = await Promise.all([rereadWeeks(), rereadMarketing()]); } catch (_) { return { outcome: 'unknown' }; }
  if (!ok200(g)) return { outcome: 'unknown' };
  return classifyBookRecovery(attempt, w, g.body, nowMs);
}
export async function settleCancel(attempt, send, rereadMarketing, nowMs) {
  const first = classifyCancel(attempt, await send());
  if (first.outcome !== 'unknown') return first;
  let g;
  try { g = await rereadMarketing(); } catch (_) { return { outcome: 'unknown' }; }
  if (!ok200(g)) return { outcome: 'unknown' };
  return classifyCancelRecovery(attempt, g.body, nowMs);
}

// ── the words the screens draw (MOCKUP-portal-marketing v5 frames 4 / 4b / 6 + the free-week mockup, owner-approved 12-12) ──────
// Pure wording of server values; NBSP exactly where the mockups keep a phrase together (16b). A value that isn't well formed ⇒ null
// (the screen draws nothing rather than a guess).
const NB = ' ';
const MON3 = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const WD3 = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const HN_MS = 6 * 3600000;
// the week id's Monday (UTC midnight of that date) and its Sunday — null unless the id names a real Monday
function weekDays(week) {
  if (typeof week !== 'string' || !WEEK_RE.test(week)) return null;
  const [y, m, d] = week.slice(1).split('-').map(Number);
  const mon = new Date(Date.UTC(y, m - 1, d));
  if (mon.getUTCFullYear() !== y || mon.getUTCMonth() !== m - 1 || mon.getUTCDate() !== d || mon.getUTCDay() !== 1) return null;
  return { mon, sun: new Date(mon.getTime() + 6 * 86400000) };
}
// «Lun 21 – Dom 27 dic» · «Lun 28 dic – Dom 3 ene» (the builder's week rows, the confirm sheet's «Semana»)
export function weekRange(week) {
  const w = weekDays(week); if (!w) return null;
  const same = w.mon.getUTCMonth() === w.sun.getUTCMonth();
  const left = same ? `Lun${NB}${w.mon.getUTCDate()}` : `Lun${NB}${w.mon.getUTCDate()}${NB}${MON3[w.mon.getUTCMonth()]}`;
  return `${left} – Dom${NB}${w.sun.getUTCDate()}${NB}${MON3[w.sun.getUTCMonth()]}`;
}
// the week's Monday with its month: «18 ene» (the approved cap string's {fecha}: «Podés reservar desde la semana del {fecha}, si sigue libre.»)
export function weekStart(week) {
  const w = weekDays(week); if (!w) return null;
  return `${w.mon.getUTCDate()}${NB}${MON3[w.mon.getUTCMonth()]}`;
}
// «del 21 al 27 dic» · «del 28 dic al 3 ene» (the confirm title «Reservar la semana …», the toast «Semana … reservada»)
export function weekSpan(week) {
  const w = weekDays(week); if (!w) return null;
  const same = w.mon.getUTCMonth() === w.sun.getUTCMonth();
  const left = same ? `${w.mon.getUTCDate()}` : `${w.mon.getUTCDate()}${NB}${MON3[w.mon.getUTCMonth()]}`;
  return `del ${left} al ${w.sun.getUTCDate()}${NB}${MON3[w.sun.getUTCMonth()]}`;
}
// the list's «Semana» cell (v5 home table): «21–27 dic» · «28 dic–3 ene»
export function weekShort(week) {
  const w = weekDays(week); if (!w) return null;
  const same = w.mon.getUTCMonth() === w.sun.getUTCMonth();
  return `${w.mon.getUTCDate()}${same ? '' : `${NB}${MON3[w.mon.getUTCMonth()]}`}–${w.sun.getUTCDate()}${NB}${MON3[w.sun.getUTCMonth()]}`;
}
// the cancel deadline's day only, Honduras time (v5 row menu «… sin costo hasta el dom 15 nov»)
export function deadlineDate(ms) {
  if (!isInt(ms, 0, 8.64e15)) return null;
  const d = new Date(ms - HN_MS);
  return `${WD3[d.getUTCDay()]}${NB}${d.getUTCDate()}${NB}${MON3[d.getUTCMonth()]}`;
}
// the server's cancel_until (ms) in Honduras time: «dom 20 dic a las 23:59»
export function deadlineWord(ms) {
  if (!isInt(ms, 0, 8.64e15)) return null;
  const d = new Date(ms - HN_MS);
  const hm = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  return `${WD3[d.getUTCDay()]}${NB}${d.getUTCDate()}${NB}${MON3[d.getUTCMonth()]} a las${NB}${hm}`;
}
// the free week's quarter worded by its months, never «este trimestre» (the 8-week window can span two quarters): «octubre a diciembre»
const QMONTHS = [['enero', 'marzo'], ['abril', 'junio'], ['julio', 'septiembre'], ['octubre', 'diciembre']];
export function quarterMonths(q) {
  if (typeof q !== 'string' || !QUARTER_RE.test(q)) return null;
  const [a, z] = QMONTHS[Number(q.slice(-1)) - 1];
  return `${a}${NB}a${NB}${z}`;
}
