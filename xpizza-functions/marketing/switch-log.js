'use strict';
// PLAN-anuncio-ledger r5 §1 — the Anuncio switch log, pure. It lives INSIDE platform_config/marketing (written by writeMarketingConfig's
// ONE version-CAS transaction) and proves, for a week, whether the Anuncio was ON for all of it (charge), OFF at some moment (waive), or
// neither provably (hold):
//   switch_log = { head: n, e: { '000001': { at, on, policy_version }, … } }   — `at` = the SERVER's commit time (ServerValue.TIMESTAMP)
// Weeks are HALF-OPEN [weekStart, weekEnd): an entry exactly at weekStart decides the start state; one exactly at weekEnd is the next week's.
const LOG_MAX = 1000;          // a switch change is refused at this head (switch_log_full)
const LOG_ALERT_AT = 800;      // the writer raises ONE alert when head reaches it
const TIMESTAMP = Object.freeze({ '.sv': 'timestamp' });   // the Admin SDK's ServerValue.TIMESTAMP: resolved by the server at commit
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const seqKey = (n) => String(n).padStart(6, '0');

// the log's next value when a write changes the switch to `on` (absent log ⇒ the bootstrap entry, seq 1) → { head, e } | 'full' | 'malformed'
function appended(log, on, policyVersion) {
  if (log === undefined || log === null) return { head: 1, e: { [seqKey(1)]: { at: TIMESTAMP, on, policy_version: policyVersion } } };
  if (!isObj(log) || !Number.isSafeInteger(log.head) || log.head < 1 || !isObj(log.e)) return 'malformed';
  if (log.head >= LOG_MAX) return 'full';
  const n = log.head + 1;
  return { head: n, e: { ...log.e, [seqKey(n)]: { at: TIMESTAMP, on, policy_version: policyVersion } } };
}

// complete ⇔ head ≥ 1 and e holds EXACTLY seqs 1..head, each well-formed, with non-decreasing `at` → the entries in seq order | null
function entriesOf(log) {
  if (!isObj(log) || !Number.isSafeInteger(log.head) || log.head < 1 || log.head > LOG_MAX || !isObj(log.e)) return null;
  if (Object.keys(log.e).length !== log.head) return null;
  const out = [];
  for (let s = 1; s <= log.head; s++) {
    const x = log.e[seqKey(s)];
    if (!isObj(x) || !Number.isSafeInteger(x.at) || x.at <= 0 || typeof x.on !== 'boolean' || !Number.isSafeInteger(x.policy_version)) return null;
    if (out.length && x.at < out[out.length - 1].at) return null;   // a lower `at` than the previous seq: malformed (unprovable)
    out.push({ seq: s, at: x.at, on: x.on });
  }
  return out;
}

// THE week predicate → 'on' (ON for all of [weekStart, weekEnd)) | 'off' (OFF at some moment of it) | 'unprovable'
function weekVerdict(log, weekStart, weekEnd) {
  const all = entriesOf(log);
  if (!all) return 'unprovable';
  const byAt = new Map();
  for (const x of all) byAt.set(x.at, x);   // equal `at` collapse to the HIGHEST seq (seq order: the last one set wins)
  const col = [...byAt.values()].sort((a, b) => a.at - b.at);
  let start = null;
  for (const x of col) if (x.at <= weekStart) start = x.on;   // state(weekStart)
  if (start === null) return 'unprovable';
  const offInside = col.some((x) => x.at > weekStart && x.at < weekEnd && x.on === false);
  if (start === false || offInside) return 'off';
  return 'on';
}

module.exports = { LOG_MAX, LOG_ALERT_AT, TIMESTAMP, seqKey, appended, entriesOf, weekVerdict };
