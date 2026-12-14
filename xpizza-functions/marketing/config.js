'use strict';
// PLAN-3a-marketing-server r0 §2.6 / §5 (advisor APPROVED 2026-11-14) — platform_config/marketing: the three server-stated switches
// and the Sherpa-set Anuncio price + thresholds. ONE reader, FAIL-CLOSED: a missing, malformed or unreadable node means every
// switch OFF (never a guessed «on»). Sherpa-set data (owner 4673): merchants read it through the portal read, never write it.
//   { policy_version ≥ 1, offers_enabled, anuncio_enabled, collections_enabled, audience_enabled?, anuncio_price_cents, thresholds: {
//     rating_min, min_ratings }, history[≤ 10], updated_at, updated_by }
// audience_enabled (PLAN-5f-offer-audience r2 §5, advisor 11-16): OPTIONAL — absent = false; a present non-boolean is a malformed node
// (every switch OFF). Offers for new / returning customers (and the `nuevos` type) are authored, projected and priced only while
// audienceEnabled(cfg) — offers_enabled AND audience_enabled.
// The ONE writer is writeMarketingConfig (version CAS, the pricing-admin pattern), run by the owner's CLI
// (tools/marketing-config-admin.js) — a Sherpa-admin portal editor waits for its mockup (r1 §5.7).

const PATH = 'platform_config/marketing';
const EXIT_MARKER = 'platform_config/pending_sweep_exit';   // written by the owner after the pending-sweep exit deploy (the go-live gate)
const HISTORY_MAX = 10;
const SL = require('./switch-log');   // the Anuncio switch log (PLAN-anuncio-ledger r5 §1): a child committed by THIS transaction
const LOG_ALERT_ID = 'marketing_switch_log_budget';
const REQUIRED = Object.freeze(['offers_enabled', 'anuncio_enabled', 'collections_enabled']);
const SWITCHES = Object.freeze([...REQUIRED, 'audience_enabled']);   // every switch a read STATES
const OFF = Object.freeze({ policy_version: 0, offers_enabled: false, anuncio_enabled: false, collections_enabled: false, audience_enabled: false, anuncio_price_cents: null, thresholds: null });

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
const exactKeys = (o, req, opt = []) => isObj(o) && req.every((k) => k in o) && Object.keys(o).every((k) => req.includes(k) || opt.includes(k));

// the settable fields (the CLI's --set JSON, and each history entry's `new`)
function settableOf(c) {
  if (!exactKeys(c, [...REQUIRED, 'anuncio_price_cents', 'thresholds'], ['audience_enabled'])) return null;
  if (!REQUIRED.every((k) => typeof c[k] === 'boolean')) return null;
  if (c.audience_enabled !== undefined && typeof c.audience_enabled !== 'boolean') return null;   // optional: absent = false, never coerced
  if (!isInt(c.anuncio_price_cents, 100, 10_000_000)) return null;
  const t = c.thresholds;
  if (!exactKeys(t, ['rating_min', 'min_ratings'], ['paused_max_h_30d']) || typeof t.rating_min !== 'number' || !(t.rating_min >= 1 && t.rating_min <= 5) || !isInt(t.min_ratings, 1, 1000)) return null;
  if ('paused_max_h_30d' in t && !(typeof t.paused_max_h_30d === 'number' && t.paused_max_h_30d >= 0 && t.paused_max_h_30d <= 720)) return null;
  // paused_max_h_30d (advisor 11-14, «not paused-heavy»): paused-while-open hours over the last 30 HN days; default 4 (the merit bar)
  return { offers_enabled: c.offers_enabled, anuncio_enabled: c.anuncio_enabled, collections_enabled: c.collections_enabled, audience_enabled: c.audience_enabled === true,
    anuncio_price_cents: c.anuncio_price_cents, thresholds: { rating_min: t.rating_min, min_ratings: t.min_ratings, paused_max_h_30d: 'paused_max_h_30d' in t ? t.paused_max_h_30d : 4 } };
}

// a STORED node → the effective config; anything off-shape → OFF (a malformed node never enables a switch)
function parseConfig(v) {
  if (!isObj(v) || !isInt(v.policy_version, 1, 1e15)) return { ...OFF };
  const pick = {};
  for (const k of [...REQUIRED, 'anuncio_price_cents', 'thresholds']) pick[k] = v[k];
  if ('audience_enabled' in v) pick.audience_enabled = v.audience_enabled;   // present (whatever its value) ⇒ judged; absent ⇒ false
  const s = settableOf(pick);
  return s ? { policy_version: v.policy_version, ...s } : { ...OFF };
}

// THE Anuncio price a reply states (portal-ui Codex #844): the effective config's price while the Anuncio is on, else null (off, a
// malformed node, a failed read — OFF carries null). ONE accessor for getMarketing and the weeks reply.
const anuncioPriceOf = (cfg) => (isObj(cfg) && cfg.anuncio_enabled === true && isInt(cfg.anuncio_price_cents, 100, 10_000_000) ? cfg.anuncio_price_cents : null);

// → the effective config; `unavailable: true` when the read itself failed (callers: a read states OFF, a write answers 503)
async function readMarketingConfig(db) {
  let v;
  try { v = (await db.ref(PATH).once('value')).val(); } catch (_) { return { ...OFF, unavailable: true }; }
  return parseConfig(v);
}

// The owner's write: ONE transaction with the caller's `expected` version (0 = create). → { ok, policy_version } |
// { ok:false, code: 'superseded'|'current_malformed'|'bad_config'|'unavailable', current? }. dryRun reads and validates only.
async function writeMarketingConfig(db, { expected, config, actor, now, dryRun = false }) {
  const next = settableOf(config);
  if (!next) return { ok: false, code: 'bad_config' };
  if (!isInt(expected, 0, 1e15 - 2) || typeof actor !== 'string' || !actor) return { ok: false, code: 'bad_config' };
  /* GO-LIVE GATE (PLAN-5f-pending-sweep r1 §4, advisor 11-14): offers may be switched ON only once the owner has recorded that the
     pending-sweep exit is deployed (platform_config/pending_sweep_exit = { at, by }) — the price path's offer_changed refusals retire
     hosted attempts down the path that used to orphan pending orders. Switching off is never gated; an unreadable marker fails closed. */
  if (next.offers_enabled === true) {
    let m;
    try { m = (await db.ref(EXIT_MARKER).once('value')).val(); } catch (_) { return { ok: false, code: 'unavailable' }; }
    if (!isObj(m) || !Number.isSafeInteger(m.at) || m.at <= 0 || typeof m.by !== 'string' || !m.by) return { ok: false, code: 'pending_sweep_exit_required' };
  }
  if (dryRun) {
    let cur;
    try { cur = (await db.ref(PATH).once('value')).val(); } catch (_) { return { ok: false, code: 'unavailable' }; }
    const pv = isObj(cur) ? cur.policy_version : 0;
    if ((cur === null ? 0 : pv) !== expected) return { ok: false, code: 'superseded', current: cur === null ? 0 : pv };
    return { ok: true, dry_run: true, policy_version: expected + 1, next };
  }
  let last = null;
  let tx;
  try {
    tx = await db.ref(PATH).transaction((cur) => {
      const d = { why: null, current: null };
      last = d;
      if (cur === null) {   // the speculative null-first pass: a non-zero expectation re-runs against the server's node
        if (expected !== 0) { d.why = 'stale_null'; return null; }
        d.why = 'write';
        return nodeOf(0, [], next.anuncio_enabled ? SL.appended(undefined, true, 1) : undefined);
      }
      if (!isObj(cur) || !isInt(cur.policy_version, 1, 1e15)) { d.why = 'current_malformed'; return undefined; }
      if (cur.policy_version !== expected) { d.why = 'superseded'; d.current = cur.policy_version; return undefined; }
      /* r5 §1: a write that CHANGES anuncio_enabled appends { at: ServerValue.TIMESTAMP, on, policy_version } in THIS commit (the server
         stamps the committing attempt); any other write carries the log as is. Full (1,000) or malformed ⇒ the switch change is refused. */
      let log = cur.switch_log;
      if (next.anuncio_enabled !== (cur.anuncio_enabled === true)) {
        log = SL.appended(cur.switch_log, next.anuncio_enabled, cur.policy_version + 1);
        if (log === 'full') { d.why = 'switch_log_full'; return undefined; }
        if (log === 'malformed') { d.why = 'switch_log_malformed'; return undefined; }
      }
      d.why = 'write';
      return nodeOf(cur.policy_version, Array.isArray(cur.history) ? cur.history.filter(isObj) : [], log);
    });
  } catch (_) {
    return { ok: false, code: 'unavailable' };
  }
  function nodeOf(prev, kept, log) {
    const entry = { actor, prev_version: prev, new_version: prev + 1, new: next, at: now };
    return { policy_version: prev + 1, ...next, history: [entry, ...kept].slice(0, HISTORY_MAX), updated_at: now, updated_by: actor, ...(log !== undefined && log !== null ? { switch_log: log } : {}) };
  }
  const why = last && last.why;
  if (why === 'superseded') return { ok: false, code: 'superseded', current: last.current };
  if (why === 'current_malformed') return { ok: false, code: 'current_malformed' };
  if (why === 'switch_log_full' || why === 'switch_log_malformed') return { ok: false, code: why };
  const s = tx && tx.snapshot ? tx.snapshot.val() : null;
  if (why === 'stale_null') return s === null ? { ok: false, code: 'superseded', current: 0 } : { ok: false, code: 'unavailable' };
  if (why !== 'write' || !tx.committed || !isObj(s) || s.policy_version !== expected + 1) return { ok: false, code: 'unavailable' };
  // r5 §1 budget: ONE create-once Central alert once the log reaches LOG_ALERT_AT (archiving is a separate owner plan); never fails the write
  const head = isObj(s.switch_log) ? s.switch_log.head : 0;
  if (Number.isSafeInteger(head) && head >= SL.LOG_ALERT_AT) {
    try { await db.ref(`dispatcher_alerts/${LOG_ALERT_ID}`).transaction((c) => (c === null ? { type: LOG_ALERT_ID, head, max: SL.LOG_MAX, created_at: now } : undefined)); } catch (_) { /* best effort: the next switch write retries */ }
  }
  return { ok: true, policy_version: expected + 1 };
}

// what every portal read STATES (rule: always stated, each === true)
const switchesOf = (cfg) => Object.fromEntries(SWITCHES.map((k) => [k, cfg[k] === true]));
// the audience program (plan r2 §5): ON ⇔ offers_enabled ∧ audience_enabled — the ONE test 3a's offers server and 5f's pricing use
const audienceEnabled = (cfg) => !!cfg && cfg.offers_enabled === true && cfg.audience_enabled === true;

module.exports = { PATH, EXIT_MARKER, HISTORY_MAX, SWITCHES, OFF, settableOf, parseConfig, readMarketingConfig, writeMarketingConfig, switchesOf, audienceEnabled, anuncioPriceOf };
