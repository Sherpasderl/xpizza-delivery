'use strict';
// PLAN-3a-marketing-server r0 §4 (advisor APPROVED 2026-11-14; step 3, FULLY DARK) — the «Anuncio» (paid weekly home placement,
// «Patrocinado» in the app), pure. ONE slot per week platform-wide (Q8); L 450 ISV incl., Sherpa-set (platform_config/marketing);
// no charge field anywhere — money moves only through the restaurant ledger (DECISIONS 4747), which does not exist yet.
//   weeks: driver-ledger/ledger-core's HN Monday week ("W2026-11-16" = Mon 00:00 … Sun 23:59:59.999 HN), the SAME week the payout
//   ledger closes. A week is bookable only before it starts; the free cancel deadline is the Sunday 23:59:59.999 HN before it.
//   eligibility (advisor ruling 11-14, owner pending): the PUBLIC rating — rating_avg ≥ rating_min with rating_count ≥ min_ratings —
//   and «not paused-heavy»: paused-while-open hours over the last 30 HN days ≤ paused_max_h_30d. The pause term comes from 5f's merit C
//   (merit/paused.js, one source) and lives in anuncio-core (eligibilityOf + the hidden-day recorder, which read its inputs); no
//   «pedidos con problemas» metric.
//   visibility (one rule, the capp's sponsored read): eligible by rating, and OPEN now by ops-core controlOf (the portal's
//   Abierto / Cerrado / Pausado) — a branch paused NOW is already hidden; the 30-day pause term stays out of the serve path
//   (PLAN-3a-anuncio-paused r0 Q1). The hidden-day recorder judges the rating and the 30-day pause terms (a night closed by hours is not «hidden»).
const { weekOf, weekBounds, nextWeek } = require('../driver-ledger/ledger-core');
const { controlOf } = require('../portal/ops-core');   // THE operational reading (inactive > paused > closed by hours > open)

const WEEKS_AHEAD = 8;
const BOOKINGS_MAX = 12;                     // per rid (a quarter ahead + recent history)
const BOOKING_RETAIN_MS = 26 * 7 * 86400000; // ended / cancelled bookings pruned after 26 weeks
const BOOKING_ID_RE = /^b_[a-z2-7]{12}$/;
const WEEK_RE = /^W\d{4}-\d{2}-\d{2}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const cancelDeadline = (week) => weekBounds(week).start - 1;   // Sunday 23:59:59.999 HN before the week

// THE booking id construction (PLAN-merit-rewards-r4 §2.5): 'b_' + 12 chars, each B32[byte & 31] over 12 CSPRNG bytes — the server's
// newBookingId and the portal's client-made id are the SAME function of the bytes (format vectors: anuncio-core.test.js FV)
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
const bookingIdOf = (bytes) => `b_${Array.from(bytes, (b) => B32[b & 31]).join('')}`;
// the quarter of a booked week = that of the week's START (HN), r4 Q3 → 'YYYY-Qn'
const QUARTER_RE = /^\d{4}-Q[1-4]$/;
function quarterOf(week) {
  const d = new Date(weekBounds(week).start - 6 * 3600 * 1000);   // HN wall clock (UTC−6, fixed)
  return `${d.getUTCFullYear()}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
}

// the next WEEKS_AHEAD weeks that have not started (the current week never: it already began)
function bookableWeeks(nowMs) {
  const out = [];
  let w = nextWeek(weekOf(nowMs));
  while (out.length < WEEKS_AHEAD) { out.push(w); w = nextWeek(w); }
  return out;
}
const isBookable = (week, nowMs) => typeof week === 'string' && WEEK_RE.test(week) && bookableWeeks(nowMs).includes(week);

// THE booking cap (owner 11-14, PLAN-3a-anuncio-cap r0): a branch holds at most `weeks` booked weeks in ANY rolling `window`-week span
// (consecutive allowed within it). Every booking counts but a cancelled one, whatever its status (reserved / active / ended). The span
// AND the window starts both derive from the one `window` constant. Sherpa-set: a constant, not merchant data.
const ANUNCIO_CAP = Object.freeze({ weeks: 2, window: 4 });
const WEEK_MS = 7 * 86400000;
const weekIndex = (week) => Math.round(weekBounds(week).start / WEEK_MS);   // whole weeks (HN has no DST)
const heldWeeks = (bookings) => Object.values(isObj(bookings) ? bookings : {}).filter((b) => isObj(b) && b.state !== 'cancelled' && WEEK_RE.test(String(b.week))).map((b) => b.week);
// may this branch book `week` given its bookings? → null | 'cap_reached'
function capProblem(bookings, week) {
  const i = weekIndex(week); const w = ANUNCIO_CAP.window;
  const held = heldWeeks(bookings).filter((x) => x !== week).map(weekIndex);
  for (let s = i - (w - 1); s <= i; s++) if (held.filter((x) => x >= s && x <= s + w - 1).length + 1 > ANUNCIO_CAP.weeks) return 'cap_reached';
  return null;
}
// the first bookable week this branch does not hold and the cap allows (slot occupancy not read) → week | null
function nextCapWeek(bookings, nowMs) {
  const held = new Set(heldWeeks(bookings));
  return bookableWeeks(nowMs).find((w) => !held.has(w) && !capProblem(bookings, w)) || null;
}

// the rating term, from public_stats/{rid} (rating fields exist only at ≥ 10 ratings — the PUBLIC threshold) → { ok, rating, count, reasons }
function ratingEligibility(stats, thresholds) {
  const t = isObj(thresholds) ? thresholds : null;
  const rating = isObj(stats) && typeof stats.rating_avg === 'number' ? stats.rating_avg : null;
  const count = isObj(stats) && Number.isSafeInteger(stats.rating_count) ? stats.rating_count : 0;
  const reasons = [];
  if (!t) reasons.push('config_unavailable');
  else if (rating === null || count < t.min_ratings) reasons.push('not_enough_ratings');
  else if (rating < t.rating_min) reasons.push('rating_below');
  return { ok: reasons.length === 0, rating, count, reasons };
}

// THE visibility rule: eligible by rating AND open NOW — controlOf(identity, order_control current, now): inactive > paused > closed
// (scheduled-orders.isOpenAt on the branch's own schedule) > open; 'unknown' on a malformed identity or control. → { visible } | { visible:false, reason }
function anuncioVisible({ stats, identity, control, thresholds, nowMs }) {
  if (!ratingEligibility(stats, thresholds).ok) return { visible: false, reason: 'rating' };
  const st = controlOf(identity, control, nowMs).state;
  return st === 'open' ? { visible: true } : { visible: false, reason: st };
}

// a booking's state as shown: reserved before its week, active during, ended after (derived — no job); cancelled is stored
function bookingStatus(b, nowMs) {
  if (!isObj(b) || !WEEK_RE.test(String(b.week))) return 'unknown';
  if (b.state === 'cancelled') return 'cancelled';
  const { start, end } = weekBounds(b.week);
  return nowMs < start ? 'reserved' : nowMs < end ? 'active' : 'ended';
}

// the days of a booking's week that were not shown (the pro-rata input the ledger will read): { day: 'hidden' } entries
const hiddenDays = (b) => Object.entries(isObj(b) && isObj(b.days) ? b.days : {}).filter(([d, v]) => DAY_RE.test(d) && isObj(v) && v.state === 'hidden').map(([d]) => d).sort();

module.exports = { WEEKS_AHEAD, BOOKINGS_MAX, BOOKING_RETAIN_MS, BOOKING_ID_RE, WEEK_RE, QUARTER_RE, ANUNCIO_CAP, cancelDeadline, bookingIdOf, quarterOf, bookableWeeks, isBookable, capProblem, nextCapWeek,
  ratingEligibility, anuncioVisible, bookingStatus, hiddenDays, weekOf, weekBounds };
