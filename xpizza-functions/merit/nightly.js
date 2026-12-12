'use strict';
// MERIT D (PLAN-merit-server-r0 §4; rebased PLAN-5f-merit-rebase r3/r4/r5) — ONE nightly job, the ONLY writer of merit/current and
// merit/run_lease (MR-ONE-WRITER). Per registered branch, P = the prior calendar month (HN):
//   • the month-to-date facts → merit_mtd/{rid} (display only; replaced whole);
//   • the PUBLISHED level → merit/current/{rid} = { month, level?, objectives?, config_version, rev, as_of } — recomputed every night
//     from P's facts and WRITTEN ONLY WHEN the normalized body differs (a no-level result is the same doc WITHOUT `level`).
// SERIALIZED (r5 fix 1): onSchedule maxInstances 1 + concurrency 1 + retryCount 0, plus ONE execution gate — a run lease taken in a
// transaction (TTL 600 s > the 300 s timeout) and released by its own run_id — covering a manual «Run now» and a revision handover.
// MISSING DATA ⇒ DON'T TOUCH (r4 §B, r5 fixes 2–4): if any input of P is unavailable or incomplete the rid is SKIPPED and its doc left as
// is; only a SUCCESSFUL tally's zero / insufficient follows the approved rules.
//   stats    every day of P has a stats_daily doc (the rollup fills empty days) and stats_meta.pending_repair names no day of P;
//            Σ fulfilled.orders = 0 ⇒ no level (rule 5)
//   accept   every day of P is PROVEN produced: stats_buckets/{rid}/{d}/merit with an integer accept_invalid (part A writes it with
//            every closed day's bucket; 0 survives pruning). A proven day without accept_s = no samples that day
//   ratings  stats_agg/{rid}/merit_ratings_month/{P} present and COMPLETE: as_of ≥ the HN start of P+1 (3a's line); {count:0} is genuine
//   hours    loadSchedule answered FRESH and valid (a cached fallback = unavailable); pauses come from the WHOLE event log, so a pause
//            that began before P is carried in (paused.js clips it to P)
//   eligible onboarded_at ≤ P-01 (else a successful computation with no level)
const { readConfig, versionOk } = require('./config');
const { evaluate } = require('./levels');
const { pausedOpenSeconds } = require('./paused');
const S = require('../stats/stats-store');
const { loadSchedule } = require('../schedule/load-schedule');
const { hnDateISO } = require('../lib/hn-date');
const { codeOf } = require('./log-code');
const { rewardsOf, sameRewards } = require('./rewards');

const HN_OFFSET_MS = 6 * 3600 * 1000;
const LEASE_PATH = 'merit/run_lease';
const LEASE_TTL_MS = 600000;   // > the function's 300 s timeout (MR-SCHED-PIN asserts it)
const dayStart = (iso) => Date.parse(`${iso}T00:00:00Z`) + HN_OFFSET_MS;   // HN midnight (UTC-6, fixed)
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const datesBetween = (from, toExcl) => { const out = []; for (let d = from; d < toExcl; d = addDays(d, 1)) out.push(d); return out; };
const monthStart = (iso) => `${iso.slice(0, 7)}-01`;
const nextMonthStart = (iso) => { const [y, m] = iso.slice(0, 7).split('-').map(Number); return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`; };
const prevMonthStart = (iso) => { const [y, m] = iso.slice(0, 7).split('-').map(Number); return m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, '0')}-01`; };
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const unavailable = (input) => Object.assign(new Error('unavailable'), { code: 'unavailable', input });

/* norm(x) — the persisted shape: RTDB prunes null / undefined (and an emptied object), so compare what would be STORED (#272 P2-f) */
function norm(x) {
  if (Array.isArray(x)) return x.map(norm);
  if (isObj(x)) { const o = {}; for (const k of Object.keys(x).sort()) { const v = norm(x[k]); if (v !== null && v !== undefined && !(isObj(v) && !Object.keys(v).length)) o[k] = v; } return o; }
  return x === undefined ? null : x;
}
const same = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));

/* inputs(deps, rid, from, toExcl, { strict }) → facts. strict (P): any unavailable / incomplete input THROWS unavailable(input);
   not strict (MTD, display only): an unavailable input is null («no_data») */
async function inputs({ rtdb, fs, getIdentity }, rid, from, toExcl, { strict, month = null }) {
  const dates = datesBetween(from, toExcl);
  if (!dates.length) return { orders: null, rating: null, accept: null, paused_s: null };
  const soft = async (name, f) => { try { return await f(); } catch (e) { if (strict) throw (e && e.input ? e : unavailable(name)); return null; } };
  const orders = await soft('stats', async () => {
    const [dailies, meta] = await Promise.all([S.readDailies(fs, rid, dates), strict ? S.readMeta(fs, rid) : null]);
    if (strict) {
      if (dates.some((d) => !dailies.has(d))) throw unavailable('stats');
      const pend = meta && Array.isArray(meta.pending_repair) ? meta.pending_repair : [];
      if (pend.some((d) => d >= from && d < toExcl)) throw unavailable('stats');
    }
    return dailies.size ? [...dailies.values()].reduce((n, d) => n + ((d && d.fulfilled && Number.isInteger(d.fulfilled.orders)) ? d.fulfilled.orders : 0), 0) : null;
  });
  const accept = await soft('accept', async () => {
    const days = await Promise.all(dates.map((d) => rtdb.ref(`stats_buckets/${rid}/${d}/merit`).once('value')));
    const vals = days.map((s) => s.val());
    if (strict && vals.some((v) => !(isObj(v) && Number.isInteger(v.accept_invalid)))) throw unavailable('accept');
    const samples = vals.flatMap((v) => (isObj(v) && Array.isArray(v.accept_s) ? v.accept_s : []));
    const proven = vals.some((v) => isObj(v) && Number.isInteger(v.accept_invalid));
    return proven ? { samples } : null;
  });
  const rating = await soft('ratings', async () => {
    const m = month || from.slice(0, 7);
    const r = (await rtdb.ref(`stats_agg/${rid}/merit_ratings_month/${m}`).once('value')).val();
    const complete = isObj(r) && Number.isInteger(r.count) && r.count >= 0 && Number.isFinite(r.sum) && Number.isFinite(r.as_of) && r.as_of >= dayStart(nextMonthStart(from));
    if (strict && !complete) throw unavailable('ratings');
    return isObj(r) && Number.isInteger(r.count) && Number.isFinite(r.sum) ? { sum: r.sum, count: r.count } : null;
  });
  const paused_s = await soft('hours', async () => {
    const [sched, eventsSnap] = await Promise.all([loadSchedule(rtdb, rid, getIdentity ? { getIdentity } : {}), rtdb.ref(`order_control/${rid}/events`).once('value')]);
    if (!(sched && sched.valid && sched.source === 'fresh')) { if (strict) throw unavailable('hours'); return null; }
    return pausedOpenSeconds({ events: eventsSnap.val(), hours: sched.hours, from: dayStart(from), to: dayStart(toExcl) });   // the WHOLE log: carry-in
  });
  return { orders, rating, accept, paused_s };
}

/* the run lease — ONE execution gate (r5 fix 1). → run_id | null (busy). S1 shape: the observed value is returned, never undefined */
async function takeLease(rtdb, nowMs) {
  const runId = require('crypto').randomBytes(8).toString('hex');
  let took = false;
  const tx = await rtdb.ref(LEASE_PATH).transaction((cur) => {
    if (isObj(cur) && Number.isFinite(cur.expires_at) && cur.expires_at > nowMs) { took = false; return cur; }
    took = true; return { run_id: runId, started_at: nowMs, expires_at: nowMs + LEASE_TTL_MS };
  }, undefined, false);
  return took && tx && tx.committed ? runId : null;
}
async function releaseLease(rtdb, runId) {
  await rtdb.ref(LEASE_PATH).transaction((cur) => (isObj(cur) && cur.run_id === runId ? null : cur), undefined, false);
}

/* runMeritNightly({ rtdb, fs, nowMs, listRestaurants, getIdentity?, log }) → { config_version, mtd, published, skipped, busy? } */
async function runMeritNightly({ rtdb, fs, nowMs, listRestaurants, getIdentity, log = console }) {
  const runId = await takeLease(rtdb, nowMs);
  if (!runId) { log.warn('merit_run_busy', JSON.stringify({ code: 'busy' })); return { busy: true }; }
  try {
    const cfg = await readConfig(rtdb);
    if (!cfg) { log.warn('merit_config_unavailable', JSON.stringify({ code: 'config_unavailable' })); return { skipped: 'config_unavailable' }; }
    const today = hnDateISO(nowMs);
    const P = prevMonthStart(today); const Pm = P.slice(0, 7);
    const rids = await listRestaurants();
    let mtd = 0; const published = []; const skipped = [];
    for (const rid of rids) {
      try {
        const live = await inputs({ rtdb, fs, getIdentity }, rid, monthStart(today), today, { strict: false });   // through yesterday
        await rtdb.ref(`merit_mtd/${rid}`).set({ month: today.slice(0, 7), through: addDays(today, -1), facts: JSON.parse(JSON.stringify(live)), config_version: cfg.version, computed_at: nowMs });
        mtd += 1;
      } catch (e) { log.warn('merit_mtd_failed', JSON.stringify({ rid, code: codeOf(e) })); }
      let body = null; const seen = {};   // body null ⇒ the doc is KEPT (skipped); its rewards are still recomputed below (expiry)
      try {
        const onb = (await rtdb.ref(`restaurants/${rid}/identity/onboarded_at`).once('value')).val();
        seen.onb = onb;
        const eligibleP = typeof onb === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(onb) && onb <= P;
        if (!eligibleP) body = { month: Pm, config_version: cfg.version };   // a successful computation with no level
        else {
          const f = await inputs({ rtdb, fs, getIdentity }, rid, P, nextMonthStart(P), { strict: true, month: Pm });   // throws unavailable ⇒ SKIP
          if (!f.orders) body = { month: Pm, config_version: cfg.version };   // rule 5: zero fulfilled orders ⇒ no level
          else {
            const ev = evaluate(f, cfg);
            body = { month: Pm, level: ev.level, objectives: ev.objectives.map((o) => ({ id: o.id, value: o.value, met: o.status === 'met' })), config_version: cfg.version };
          }
        }
      } catch (e) {
        skipped.push(rid);
        log.warn('merit_input_unavailable', JSON.stringify({ rid, code: codeOf(e), input: e && e.input ? e.input : null }));
      }
      // PLAN-merit-rewards-r4 §1: the doc and its DISPLAY projection merit_rewards/{rid} change in ONE multi-path update (never one
      // without the other). The run lease makes this the one serialized writer, so a read-then-update is linear. Every rid is
      // recomputed every night from the doc it keeps (a skipped rid too: its level expires at the window ⇒ the node is removed),
      // with the run's ONE config snapshot. Unchanged ⇒ no write.
      if (!('onb' in seen)) continue;   // the go-live date is unreadable: nothing is recomputed, the doc and its rewards are KEPT
      try {
        const [curS, rewS] = await Promise.all([rtdb.ref(`merit/current/${rid}`).once('value'), rtdb.ref(`merit_rewards/${rid}`).once('value')]);
        const cur = curS.val(); const rewCur = rewS.val(); const { onb } = seen;
        const u = {}; let doc = isObj(cur) ? cur : null;
        if (body) {
          const { rev, as_of, ...stored } = doc || {};   // eslint-disable-line no-unused-vars
          if (!(doc && same(stored, body))) { doc = { ...body, rev: (doc && versionOk(doc.rev) ? doc.rev : 0) + 1, as_of: nowMs }; u[`merit/current/${rid}`] = doc; }
        }
        const rew = doc ? rewardsOf({ doc, onb, today, cfg, nowMs }) : null;
        if (!sameRewards(rewCur, rew)) u[`merit_rewards/${rid}`] = rew;
        if (Object.keys(u).length) await rtdb.ref().update(u);
        if (u[`merit/current/${rid}`]) published.push(rid);
      } catch (e) {
        if (!skipped.includes(rid)) skipped.push(rid);
        log.warn('merit_publish_failed', JSON.stringify({ rid, code: codeOf(e) }));
      }
    }
    return { config_version: cfg.version, mtd, published, skipped };
  } finally {
    await releaseLease(rtdb, runId);
  }
}

module.exports = { runMeritNightly, inputs, takeLease, releaseLease, norm, same, datesBetween, nextMonthStart, prevMonthStart, monthStart, dayStart, LEASE_PATH, LEASE_TTL_MS };
