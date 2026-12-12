'use strict';
// MERIT D/E (PLAN-merit-server-r0 §4–5; portal-ui unit pins 11-13) — the PURE evaluation: a month's facts + the config → the level, the
// four objectives (display order) and the next step. Shared by the nightly close (merit_levels) and the read (getMerchantLevel), so the
// level the portal shows and the one recorded are the same computation.
//   facts: { orders: int|null, rating: { sum, count }|null, accept: { samples: [seconds] }|null, paused_s: int|null }  (null = no source yet)
//   objective statuses: 'met' | 'pending' | 'insufficient' (ratings below min_ratings) | 'no_data' (the source has no facts)
// Rules (§7, owner-approved): one order floor; Ascenso needs orders + accept + paused (a rating under min_ratings — or none yet — does not
// block it); Cumbre needs all four with the rating counted (cumbre_needs_ratings). «9 de 10 en N» = the nearest-rank p90 ≤ N.
const nearestRank = (sorted, p) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
const round1 = (x) => Math.round(x * 10) / 10;

function measure(facts, cfg) {
  const f = facts || {};
  const samples = f.accept && Array.isArray(f.accept.samples) ? f.accept.samples.filter((s) => Number.isInteger(s) && s >= 0).sort((a, b) => a - b) : null;
  const count = f.rating && Number.isInteger(f.rating.count) && f.rating.count >= 0 ? f.rating.count : null;
  return {
    orders: Number.isInteger(f.orders) && f.orders >= 0 ? f.orders : null,
    rating: count === null ? null : { count, avg: count >= cfg.min_ratings && Number.isFinite(f.rating.sum) ? round1(f.rating.sum / count) : null },
    accept: samples && samples.length ? { p90_s: nearestRank(samples, 0.9), median_s: nearestRank(samples, 0.5), n: samples.length } : null,
    paused_s: Number.isInteger(f.paused_s) && f.paused_s >= 0 ? f.paused_s : null,
  };
}

/* objectivesAgainst(m, t, cfg) → the four objectives judged against ONE level's targets */
function objectivesAgainst(m, t, cfg) {
  const st = (known, ok) => (!known ? 'no_data' : ok ? 'met' : 'pending');
  const rating = (() => {
    if (!m.rating) return { id: 'rating', value: null, secondary: null, target: t.rating_min, status: 'no_data' };
    if (m.rating.count < cfg.min_ratings) return { id: 'rating', value: null, secondary: m.rating.count, target: t.rating_min, status: 'insufficient' };
    return { id: 'rating', value: m.rating.avg, secondary: m.rating.count, target: t.rating_min, status: m.rating.avg >= t.rating_min ? 'met' : 'pending' };
  })();
  const acceptTarget = { p90_s: t.accept.p90_s, ...(t.accept.median_s !== undefined ? { median_s: t.accept.median_s } : {}) };
  return [
    { id: 'orders', value: m.orders, target: t.orders_min, status: st(m.orders !== null, m.orders >= t.orders_min) },
    rating,
    { id: 'accept', value: m.accept ? m.accept.p90_s : null, secondary: m.accept ? m.accept.median_s : null, target: acceptTarget,
      status: st(!!m.accept, !!m.accept && m.accept.p90_s <= t.accept.p90_s && (t.accept.median_s === undefined || m.accept.median_s <= t.accept.median_s)) },
    { id: 'paused', value: m.paused_s, target: t.paused_max_s, status: st(m.paused_s !== null, m.paused_s <= t.paused_max_s) },
  ];
}

const reaches = (objs, needsRating) => objs.every((o) => o.status === 'met' || (!needsRating && o.id === 'rating' && (o.status === 'insufficient' || o.status === 'no_data')));

/* evaluate(facts, cfg) → { level, objectives (vs the NEXT level, or Cumbre's at Cumbre), next: { level, met, of, keep? } } */
function evaluate(facts, cfg) {
  const m = measure(facts, cfg);
  const asc = objectivesAgainst(m, cfg.targets.ascenso, cfg);
  const cum = objectivesAgainst(m, cfg.targets.cumbre, cfg);
  const level = reaches(asc, false) && reaches(cum, cfg.cumbre_needs_ratings) ? 'cumbre' : reaches(asc, false) ? 'ascenso' : 'base';
  const objectives = level === 'base' ? asc : cum;
  const met = objectives.filter((o) => o.status === 'met').length;
  const next = level === 'cumbre' ? { level: 'cumbre', met, of: 4, keep: true } : { level: level === 'base' ? 'ascenso' : 'cumbre', met, of: 4 };
  return { level, objectives, next };
}

/* progress(facts, cfg, current) → this month's objectives toward the level ABOVE the branch's current (recorded) level — or toward
   KEEPING Cumbre — for the read (getMerchantLevel): { objectives, next: { level, met, of, keep? } }. current: null | 'base' |
   'ascenso' | 'cumbre' (null = no level yet ⇒ toward Ascenso). */
function progress(facts, cfg, current) {
  const toward = current === 'ascenso' || current === 'cumbre' ? 'cumbre' : 'ascenso';
  const objectives = objectivesAgainst(measure(facts, cfg), cfg.targets[toward], cfg);
  const met = objectives.filter((o) => o.status === 'met').length;
  return { objectives, next: { level: toward, met, of: 4, ...(current === 'cumbre' ? { keep: true } : {}) } };
}

module.exports = { evaluate, progress, measure, nearestRank };
