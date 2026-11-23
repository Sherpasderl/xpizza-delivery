'use strict';
// MERIT D (PLAN-merit-server-r0 §4) — ONE nightly job. Per registered branch, bounded by days (never by history):
//   • the month-to-date facts → merit_mtd/{rid} (replaced whole: idempotent);
//   • on the 1st (HN), the CLOSE of the previous month → merit_levels/{rid}/{YYYY-MM} by a CREATE-IF-ABSENT transaction (a re-run is a
//     no-op, a published level is never rewritten); a branch with no fulfilled order in that month gets no doc.
// Facts (each null when its source has nothing — «no_data», never a guess):
//   orders   Σ stats_daily fulfilled.orders over the days (Firestore restaurants/{rid}/stats_daily, the nightly rollup) — every fulfilled
//            Sherpa-platform order (delivery + pickup; stats_daily carries no channel split, ruling ledgered)
//   rating   stats_agg/{rid}/merit_ratings { sum, count } — 3a's server-only, unthresholded tally (PLAN §1 A)
//   accept   stats_buckets/{rid}/{day}/merit/accept_s — 3a's day-close accept samples (PLAN §1 A), seconds
//   paused_s merit/paused.js over order_control/{rid}/events × the branch hours (schedule/load-schedule)
// Config invalid or absent ⇒ nothing is written (the read answers unavailable).
const { readConfig } = require('./config');
const { evaluate } = require('./levels');
const { pausedOpenSeconds } = require('./paused');
const S = require('../stats/stats-store');
const { loadSchedule } = require('../schedule/load-schedule');
const { hnDateISO } = require('../lib/hn-date');

const HN_OFFSET_MS = 6 * 3600 * 1000;
const dayStart = (iso) => Date.parse(`${iso}T00:00:00Z`) + HN_OFFSET_MS;   // HN midnight (UTC-6, fixed)
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const datesBetween = (from, toExcl) => { const out = []; for (let d = from; d < toExcl; d = addDays(d, 1)) out.push(d); return out; };
const monthStart = (iso) => `${iso.slice(0, 7)}-01`;
const nextMonthStart = (iso) => { const [y, m] = iso.slice(0, 7).split('-').map(Number); return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`; };
const prevMonthStart = (iso) => { const [y, m] = iso.slice(0, 7).split('-').map(Number); return m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, '0')}-01`; };

/* the facts of [from, toExcl) (HN dates) for one branch */
async function factsFor({ rtdb, fs }, rid, from, toExcl) {
  const dates = datesBetween(from, toExcl);
  if (!dates.length) return { orders: null, rating: null, accept: null, paused_s: null };
  const [dailies, ratingSnap, buckets, eventsSnap, sched] = await Promise.all([
    S.readDailies(fs, rid, dates),
    rtdb.ref(`stats_agg/${rid}/merit_ratings`).once('value'),
    Promise.all(dates.map((d) => rtdb.ref(`stats_buckets/${rid}/${d}/merit/accept_s`).once('value'))),
    rtdb.ref(`order_control/${rid}/events`).once('value'),
    loadSchedule(rtdb, rid).catch(() => null),
  ]);
  const orders = dailies.size ? [...dailies.values()].reduce((n, d) => n + ((d && d.fulfilled && Number.isInteger(d.fulfilled.orders)) ? d.fulfilled.orders : 0), 0) : null;
  const r = ratingSnap.val();
  const rating = r && Number.isInteger(r.count) && Number.isFinite(r.sum) ? { sum: r.sum, count: r.count } : null;
  const samples = buckets.flatMap((b) => (Array.isArray(b.val()) ? b.val() : []));
  const anyBucket = buckets.some((b) => Array.isArray(b.val()));
  const paused_s = sched && sched.valid ? pausedOpenSeconds({ events: eventsSnap.val(), hours: sched.hours, from: dayStart(from), to: dayStart(toExcl) }) : null;
  return { orders, rating, accept: anyBucket ? { samples } : null, paused_s };
}

/* runMeritNightly({ rtdb, fs, nowMs, listRestaurants, log }) → { config_version, mtd: n, closed: [rid…], skipped? } */
async function runMeritNightly({ rtdb, fs, nowMs, listRestaurants, log = console }) {
  const cfg = await readConfig(rtdb);
  if (!cfg) { log.warn('merit_config_unavailable', JSON.stringify({})); return { skipped: 'config_unavailable' }; }
  const today = hnDateISO(nowMs);
  const rids = await listRestaurants();
  const closed = []; let mtd = 0;
  for (const rid of rids) {
    try {
      const facts = await factsFor({ rtdb, fs }, rid, monthStart(today), today);   // through yesterday
      await rtdb.ref(`merit_mtd/${rid}`).set({ month: today.slice(0, 7), through: addDays(today, -1), facts: JSON.parse(JSON.stringify(facts)), config_version: cfg.version, computed_at: nowMs });
      mtd += 1;
      if (today.slice(8) === '01') {
        const pm = prevMonthStart(today);
        const pf = await factsFor({ rtdb, fs }, rid, pm, nextMonthStart(pm));
        if (pf.orders) {
          const ev = evaluate(pf, cfg);
          const doc = { level: ev.level, objectives: ev.objectives.map((o) => ({ id: o.id, value: o.value, met: o.status === 'met' })), config_version: cfg.version, computed_at: nowMs };
          const tx = await rtdb.ref(`merit_levels/${rid}/${pm.slice(0, 7)}`).transaction((cur) => (cur === null ? doc : undefined));   // create-if-absent
          if (tx.committed) closed.push(rid);
        }
      }
    } catch (e) {
      log.warn('merit_branch_failed', JSON.stringify({ rid, error: String((e && e.message) || e).slice(0, 160) }));
    }
  }
  return { config_version: cfg.version, mtd, closed };
}

module.exports = { runMeritNightly, factsFor, datesBetween, nextMonthStart, prevMonthStart, monthStart, dayStart };
