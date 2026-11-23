'use strict';
// MERIT E (PLAN-merit-server-r0 §5; portal-ui transport + unit pins 11-13) — getMerchantLevel: POST JSON { rid }, Bearer ID token (the
// rid in the body, never a URL — rule 20). Authorization is the stats read's own (authorizeCatalogEdit + stats.read: owner, retired owner,
// the branch's manager) and happens BEFORE any read. Body (HN dates; the same shape for every restaurant; no PII):
//   { month, today, days_left, config_version,
//     level: { current: 'base'|'ascenso'|'cumbre'|null, computed_from_month: 'YYYY-MM'|null, first_compute_date: 'YYYY-MM-DD'|null },
//     next: { level, met, of: 4, keep? }, objectives: [{ id, value, secondary?, target, status }],
//     levels: { ascenso: { targets, benefits }, cumbre: { targets, benefits }, min_ratings, cumbre_needs_ratings } }
//   current = the newest CLOSED month's level (merit_levels); the objectives are THIS month's facts (merit_mtd) toward the level above it
//   (or toward keeping Cumbre); no facts yet ⇒ every objective 'no_data'.
// Errors: 405 · the authorizer's 400 bad_restaurant_id / 401 / 403 not_authorized / 503 · 403 not_owner (no stats.read) · 503
// unavailable (config invalid / a read failed).
const { can } = require('../access/membership');
const { readConfig } = require('./config');
const { progress } = require('./levels');
const { hnDateISO } = require('../lib/hn-date');
const { nextMonthStart } = require('./nightly');

const reply = (status, body) => ({ status, body });
const daysInMonth = (iso) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).getUTCDate();

async function getMerchantLevelCore({ rtdb, authorize, now = () => Date.now() }, req) {
  if (!req || req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const rid = body.rid;
  const auth = await authorize(rid, req);   // 🔴 FIRST: nothing is read before this answers
  if (!auth || !auth.ok) return reply((auth && auth.status) || 403, { error: (auth && auth.error) || 'not_authorized' });
  if (!can(auth, 'stats.read')) return reply(403, { error: 'not_owner' });
  try {
    const nowMs = now(); const today = hnDateISO(nowMs);
    const [cfg, mtdSnap, lastSnap] = await Promise.all([
      readConfig(rtdb),
      rtdb.ref(`merit_mtd/${rid}`).once('value'),
      rtdb.ref(`merit_levels/${rid}`).orderByKey().limitToLast(1).once('value'),
    ]);
    if (!cfg) return reply(503, { error: 'unavailable', reason: 'config_unavailable', retryable: true });
    const last = lastSnap.val() && typeof lastSnap.val() === 'object' ? Object.entries(lastSnap.val())[0] : null;
    const current = last && ['base', 'ascenso', 'cumbre'].includes(last[1] && last[1].level) ? last[1].level : null;
    const mtd = mtdSnap.val();
    const facts = mtd && mtd.month === today.slice(0, 7) && mtd.facts && typeof mtd.facts === 'object' ? mtd.facts : {};
    const p = progress({ orders: facts.orders ?? null, rating: facts.rating ?? null, accept: facts.accept ?? null, paused_s: facts.paused_s ?? null }, cfg, current);
    return reply(200, {
      month: today.slice(0, 7), today, days_left: daysInMonth(today) - Number(today.slice(8)), config_version: cfg.version,
      level: { current, computed_from_month: current ? last[0] : null, first_compute_date: current ? null : nextMonthStart(today) },
      next: p.next, objectives: p.objectives,
      levels: { ascenso: { targets: cfg.targets.ascenso, benefits: cfg.benefits.ascenso }, cumbre: { targets: cfg.targets.cumbre, benefits: cfg.benefits.cumbre }, min_ratings: cfg.min_ratings, cumbre_needs_ratings: cfg.cumbre_needs_ratings },   // BOTH levels' published targets + benefit ids («Cómo funcionan los niveles»; advisor 11-13), read-only
    });
  } catch (e) {
    console.warn('merit_read_unavailable', JSON.stringify({ rid, error: String((e && e.message) || e).slice(0, 160) }));
    return reply(503, { error: 'unavailable', retryable: true });
  }
}

module.exports = { getMerchantLevelCore };
