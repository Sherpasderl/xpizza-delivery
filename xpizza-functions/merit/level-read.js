'use strict';
// MERIT E (PLAN-merit-server-r0 §5; rebased PLAN-5f-merit-rebase r3/r4/r5; portal-ui transport 11-13) — getMerchantLevel: POST JSON { rid },
// Bearer ID token (the rid in the body, never a URL — rule 20). Authorization is the stats read's own (authorizeCatalogEdit + stats.read)
// and happens BEFORE any read. Body (HN dates; the same shape for every restaurant; no PII):
//   { month, today, days_left,
//     level: { current: 'base'|'ascenso'|'cumbre'|null, computed_from_month: 'YYYY-MM'|null, first_compute_date: 'YYYY-MM-DD'|null },
//     + PROGRESS: { config_version, next: { level, met, of: 4, keep? }, objectives: [...], levels: { ascenso, cumbre, min_ratings,
//                   cumbre_needs_ratings } }   — or, when progress is unavailable, { progress: null, degraded: ['progress'] } }
// THE PUBLISHED LEVEL (r4 §C + r5 fixes 5, 6) depends on NOTHING else: merit/current/by_rid/{rid} (the nightly's one doc) + the branch's
// onboarded_at. current = doc.level iff it is an ALLOWED level ('base' | 'ascenso' | 'cumbre' — an RTDB-pruned tombstone has none), the
// rid is ELIGIBLE for doc.month (onboarded_at ≤ doc.month-01) and doc.month is within 2 months of today; else null («no level»). Either
// read failing ⇒ 503 (the level cannot be known). PROGRESS (config + this month's MTD facts toward the level above) is ISOLATED: any
// failure there ⇒ 200 with the level, progress: null, no levels block, degraded: ['progress'].
// first_compute_date (owner copy 11-23: «Tu primer nivel llega el {fecha}, con tu primer mes completo en Sherpa»): the 1st after the first
// FULL calendar month from onboarded_at, held through that whole month; after it, the current month's 1st; null while unstamped.
const { can } = require('../access/membership');
const { readConfig } = require('./config');
const { progress } = require('./levels');
const { hnDateISO } = require('../lib/hn-date');
const { nextMonthStart, prevMonthStart } = require('./months');   // NOT ./nightly: a level read never pulls the nightly's closure
const { codeOf } = require('./log-code');

const LEVELS = ['base', 'ascenso', 'cumbre'];
const reply = (status, body) => ({ status, body });
const daysInMonth = (iso) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).getUTCDate();
const MONTH_RE = /^\d{4}-\d{2}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/* onboardedWholeMonth(onboardedAt, month): the branch was on the platform for the WHOLE month */
const onboardedWholeMonth = (onb, month) => typeof onb === 'string' && DAY_RE.test(onb) && typeof month === 'string' && MONTH_RE.test(month) && onb <= `${month}-01`;
/* the 1st after the first FULL calendar month from onboarded_at */
const firstFullMonthAfter = (onb) => (onb.slice(8) === '01' ? nextMonthStart(onb) : nextMonthStart(nextMonthStart(onb)));

/* publishedLevel(doc, onb, today) → { current, computed_from_month, first_compute_date } — pure */
function publishedLevel(doc, onb, today) {
  const twoBack = prevMonthStart(prevMonthStart(today)).slice(0, 7);
  const d = doc && typeof doc === 'object' ? doc : {};
  const ok = LEVELS.includes(d.level) && onboardedWholeMonth(onb, d.month) && d.month >= twoBack && d.month < today.slice(0, 7);
  if (ok) return { current: d.level, computed_from_month: d.month, first_compute_date: null };
  if (typeof onb !== 'string' || !DAY_RE.test(onb)) return { current: null, computed_from_month: null, first_compute_date: null };
  const first = firstFullMonthAfter(onb);
  // Codex #280: the promised day holds through its whole month (the first level can land any night of that month, the nightly retries
  // until inputs are complete) — never slipping to the next 1st ON the promised day; once that month has passed, the current month's 1st
  const thisFirst = `${today.slice(0, 7)}-01`;
  return { current: null, computed_from_month: null, first_compute_date: first >= thisFirst ? first : thisFirst };
}

// THE published-level read (the doc + the go-live day; throws on a failed read) → { level, doc }
async function readPublished(rtdb, rid, today) {
  const [docSnap, onbSnap] = await Promise.all([
    rtdb.ref(`merit/current/by_rid/${rid}`).once('value'),
    rtdb.ref(`restaurants/${rid}/identity/onboarded_at`).once('value'),
  ]);
  const doc = docSnap.val();
  return { level: publishedLevel(doc, onbSnap.val(), today), doc };
}

// PLAN-merit-rewards-r4 §2.4 — the free Anuncio week's entitlement, LIVE (never the merit rewards display node): the published level
// by its ONE rule, and the config's free_anuncio_week for that level. THROWS when any read fails or the config is invalid (the caller
// answers 503, nothing written). → { entitled: true, level, level_month } | { entitled: false }
async function freeWeekEntitlement(rtdb, rid, nowMs) {
  const [pub, cfg] = await Promise.all([readPublished(rtdb, rid, hnDateISO(nowMs)), readConfig(rtdb)]);
  if (!cfg) throw Object.assign(new Error('config_unavailable'), { code: 'config_unavailable' });
  const lv = pub.level.current;
  if (!(lv === 'ascenso' || lv === 'cumbre') || !cfg.benefits[lv] || cfg.benefits[lv].free_anuncio_week !== true) return { entitled: false };
  return { entitled: true, level: lv, level_month: pub.doc.month };
}

async function getMerchantLevelCore({ rtdb, authorize, now = () => Date.now(), log = console }, req) {
  if (!req || req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const rid = body.rid;
  const auth = await authorize(rid, req);   // 🔴 FIRST: nothing is read before this answers
  if (!auth || !auth.ok) return reply((auth && auth.status) || 403, { error: (auth && auth.error) || 'not_authorized' });
  if (!can(auth, 'stats.read')) return reply(403, { error: 'not_owner' });
  const nowMs = now(); const today = hnDateISO(nowMs);
  let level;
  try {   // 1. the published level — nothing else may hide it
    level = (await readPublished(rtdb, rid, today)).level;
  } catch (e) {
    log.warn('merit_read_unavailable', JSON.stringify({ rid, code: codeOf(e) }));
    return reply(503, { error: 'unavailable', retryable: true });
  }
  const head = { month: today.slice(0, 7), today, days_left: daysInMonth(today) - Number(today.slice(8)), level };
  try {   // 2. progress — ISOLATED: a failure here degrades, never hides the level
    const [cfg, mtdSnap] = await Promise.all([readConfig(rtdb), rtdb.ref(`merit_mtd/${rid}`).once('value')]);
    if (!cfg) throw Object.assign(new Error('config_unavailable'), { code: 'config_unavailable' });
    const mtd = mtdSnap.val();
    if (!(mtd && mtd.month === today.slice(0, 7))) throw Object.assign(new Error('stale'), { code: 'stale' });
    // this month's MTD with NO facts yet (on the 1st there are no days to count) is legitimate: RTDB prunes the emptied facts object
    const f = mtd.facts && typeof mtd.facts === 'object' && !Array.isArray(mtd.facts) ? mtd.facts : {};
    const p = progress({ orders: f.orders ?? null, rating: f.rating ?? null, accept: f.accept ?? null, paused_s: f.paused_s ?? null }, cfg, level.current);
    return reply(200, { ...head, config_version: cfg.version, next: p.next, objectives: p.objectives,
      levels: { ascenso: { targets: cfg.targets.ascenso, benefits: cfg.benefits.ascenso }, cumbre: { targets: cfg.targets.cumbre, benefits: cfg.benefits.cumbre }, min_ratings: cfg.min_ratings, cumbre_needs_ratings: cfg.cumbre_needs_ratings } });
  } catch (e) {
    log.warn('merit_read_degraded', JSON.stringify({ rid, code: codeOf(e) }));
    return reply(200, { ...head, progress: null, degraded: ['progress'] });
  }
}

module.exports = { getMerchantLevelCore, publishedLevel, onboardedWholeMonth, freeWeekEntitlement };
