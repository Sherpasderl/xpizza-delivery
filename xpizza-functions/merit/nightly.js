'use strict';
// MERIT D (PLAN-merit-server-r0 §4; rebased PLAN-5f-merit-rebase r3/r4/r5) — ONE nightly job, the ONLY writer of merit/current and
// merit/run_lease (MR-ONE-WRITER). Per registered branch, P = the prior calendar month (HN):
//   • the month-to-date facts → merit_mtd/{rid} (display only; replaced whole);
//   • the PUBLISHED level → merit/current/by_rid/{rid} = { month, level?, objectives?, config_version, rev, as_of } — recomputed every night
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
const { monthStart, nextMonthStart, prevMonthStart } = require('./months');   // pure; re-exported below (merit/months.js)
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

/* PUBLICATION (PLAN-merit-rewards-r4 §1; Codex #811 #4) — the docs and their DISPLAY projection, FENCED against lease turnover.
   A run that stalls past its lease (Cloud Run keeps an instance's work alive past the request timeout, CPU-throttled) may resume after a
   newer run took the expired lease and published. RTDB transactions are single-location and an Admin multi-path update cannot be
   conditional, so the fence lives INSIDE each published root, BESIDE its rid map: root = { fence, by_rid: { [rid]: … } } — `fence` = the
   nowMs of the last run that published it (never a key of the rid map: no sentinel is ever compared with a rid), and each root is
   committed by ONE transaction that refuses when its `fence` is newer than this run's nowMs. The lease is takeable only once expired, so
   a newer run's nowMs is ≥ LEASE_TTL_MS later than any run it could overlap: nowMs IS a monotonic run generation (no counter, no lease
   change). Every evaluated rid is in the plan (a skipped rid with body null keeps its doc; its rewards are still recomputed: expiry);
   a rid whose go-live date was unreadable is absent (doc and rewards KEPT). Unchanged children are not rewritten; `fence` moves every
   night (one small write per root — the record that this run evaluated them, so an older run can never «re-publish» over it).
   merit/current FIRST, then merit_rewards derived from the docs as COMMITTED (never a candidate) → { published, failed, fenced? } */
const DOCS = 'merit/current'; const REWARDS = 'merit_rewards';
const fencedBy = (c, nowMs) => Number.isSafeInteger(c.fence) && c.fence > nowMs;
const ridsOf = (c) => (isObj(c.by_rid) ? c.by_rid : {});   // the rid map (an empty map is absent in RTDB)
async function publish(rtdb, plans, { today, cfg, nowMs }, log) {
  if (!plans.length) return { published: [], failed: [] };
  const all = plans.map((p) => p.rid);
  let published = []; let why = null; let tx;
  try {
    tx = await rtdb.ref(DOCS).transaction((cur) => {
      published = []; why = null;
      const c = isObj(cur) ? cur : {};
      if (fencedBy(c, nowMs)) { why = 'fenced'; return undefined; }
      const was = ridsOf(c); const by = { ...was };
      for (const { rid, body } of plans) {
        if (!body) continue;   // skipped: the doc is KEPT
        const doc = isObj(was[rid]) ? was[rid] : null;
        const { rev, as_of, ...stored } = doc || {};   // eslint-disable-line no-unused-vars
        if (doc && same(stored, body)) continue;
        by[rid] = { ...body, rev: (doc && versionOk(doc.rev) ? doc.rev : 0) + 1, as_of: nowMs }; published.push(rid);
      }
      why = 'write';
      return { fence: nowMs, by_rid: by };
    }, undefined, false);
  } catch (e) { log.warn('merit_publish_failed', JSON.stringify({ code: codeOf(e) })); return { published: [], failed: all }; }
  if (why === 'fenced') { log.warn('merit_publish_fenced', JSON.stringify({ code: 'fenced' })); return { published: [], failed: [], fenced: true }; }
  if (why !== 'write' || !tx || !tx.committed) { log.warn('merit_publish_failed', JSON.stringify({ code: 'not_committed' })); return { published: [], failed: all }; }
  const docs = isObj(tx.snapshot.val()) ? ridsOf(tx.snapshot.val()) : {};
  let why2 = null; let tx2;
  try {
    tx2 = await rtdb.ref(REWARDS).transaction((cur) => {
      why2 = null;
      const c = isObj(cur) ? cur : {};
      if (fencedBy(c, nowMs)) { why2 = 'fenced'; return undefined; }
      const was = ridsOf(c); const by = { ...was };
      for (const { rid, onb } of plans) {
        const doc = isObj(docs[rid]) ? docs[rid] : null;
        const rew = doc ? rewardsOf({ doc, onb, today, cfg, nowMs }) : null;
        if (sameRewards(was[rid], rew)) continue;
        if (rew) by[rid] = rew; else delete by[rid];
      }
      why2 = 'write';
      return { fence: nowMs, by_rid: by };
    }, undefined, false);
  } catch (e) { log.warn('merit_rewards_publish_failed', JSON.stringify({ code: codeOf(e) })); return { published, failed: [] }; }
  if (why2 === 'fenced') { log.warn('merit_publish_fenced', JSON.stringify({ code: 'fenced_rewards' })); return { published, failed: [], fenced: true }; }
  if (why2 !== 'write' || !tx2 || !tx2.committed) log.warn('merit_rewards_publish_failed', JSON.stringify({ code: 'not_committed' }));
  return { published, failed: [] };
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
    let mtd = 0; const skipped = []; const plans = [];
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
      // the go-live date is unreadable: nothing is recomputed, the doc and its rewards are KEPT (absent from the publication)
      if ('onb' in seen) plans.push({ rid, body, onb: seen.onb });
    }
    const pub = await publish(rtdb, plans, { today, cfg, nowMs }, log);
    for (const rid of pub.failed) if (!skipped.includes(rid)) skipped.push(rid);
    return { config_version: cfg.version, mtd, published: pub.published, skipped, ...(pub.fenced ? { fenced: true } : {}) };
  } finally {
    await releaseLease(rtdb, runId);
  }
}

module.exports = { runMeritNightly, inputs, takeLease, releaseLease, norm, same, datesBetween, nextMonthStart, prevMonthStart, monthStart, dayStart, LEASE_PATH, LEASE_TTL_MS };
