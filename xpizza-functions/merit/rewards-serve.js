'use strict';
// MERIT REWARDS — the directory's read of merit_rewards (PLAN-merit-rewards-r4 §4). DISPLAY only: badge / section / ranking, never money.
// ONE root read, memoized like the sponsored read (catalog/serve-memo: ok 60 s, fail 30 s, stale max 5 min, timeout 1.5 s, coalesced).
//   meritRewardsOf(deps) → { ok: true, rows: { [rid]: { badge, section, rank } } } | { ok: false }   (never rejects)
// A usable memo (fresh, or a last good within stale max) is served at once and refreshed in the background. With none (a cold
// instance, or past stale max) the caller awaits the ONE in-flight bounded read — unless a failure is cached and fresh (FAIL_TTL_MS):
// then it answers { ok: false } at once. A cold instance's first body already carries merit,
// and only a read that FAILS with no last good answers { ok: false } (the directory then serves no merit keys, plain order, partial).
// A malformed node is absent for its rid, logged by code once per read (no value logged).
const { REWARD_LEVELS } = require('./rewards');

const OK_TTL_MS = 60 * 1000;
const FAIL_TTL_MS = 30 * 1000;
const STALE_MAX_MS = 5 * 60 * 1000;
const MERIT_TIMEOUT_MS = 1500;
const KEY = 'root';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const BOOLS = ['badge', 'app_section', 'ranking_signal'];

// the read behind the memo → the normalized rows. It reads ONLY the rid map merit_rewards/by_rid (the nightly's fence sits beside it,
// merit/nightly.js publish: never a key here); an absent map is a SUCCESS with no rows; a non-object map is a failed read
async function readRoot(deps) {
  const db = deps.rtdb || require('firebase-admin/database').getDatabase();
  const log = deps.log || console;
  const raw = (await db.ref('merit_rewards/by_rid').once('value')).val();
  if (raw == null) return {};
  if (!isObj(raw)) throw new Error('merit_rewards_malformed_root');
  const rows = {};
  for (const [rid, node] of Object.entries(raw)) {
    if (!isObj(node) || !REWARD_LEVELS.includes(node.level) || BOOLS.some((k) => typeof node[k] !== 'boolean')) {
      log.warn('merit_rewards_malformed', JSON.stringify({ rid, code: 'malformed' }));
      continue;
    }
    rows[rid] = { badge: node.badge, section: node.app_section, rank: node.ranking_signal };
  }
  return rows;
}
const SM = require('../catalog/serve-memo').createServeMemo({ okTtlMs: OK_TTL_MS, failTtlMs: FAIL_TTL_MS, staleMaxMs: STALE_MAX_MS,
  timeoutMs: MERIT_TIMEOUT_MS, timeoutError: 'merit_rewards_timeout', absentLog: 'directory_merit_absent', defaultRead: (_k, deps) => readRoot(deps) });

async function meritRewardsOf(deps = {}) {
  try {
    let m = SM.memoFor(KEY, deps);
    if (!m) {
      // no usable memo: await ONE bounded read only when cold (or past the failure TTL). A FRESH cached failure answers at once — an
      // outage never costs every request another timeout (FAIL_TTL_MS honoured; Codex #811 #5)
      const memo = (deps.memo || SM.state.MEMO).get(KEY); const now = deps.now ? deps.now() : Date.now();
      if (memo && !memo.ok && now - memo.at < FAIL_TTL_MS) return { ok: false };
      await SM.startRead(KEY, deps); m = SM.memoFor(KEY, deps);
    }
    return m && isObj(m.raw) ? { ok: true, rows: m.raw } : { ok: false };
  } catch (_) { return { ok: false }; }
}

module.exports = { meritRewardsOf, OK_TTL_MS, FAIL_TTL_MS, STALE_MAX_MS, MERIT_TIMEOUT_MS, _readRoot: readRoot, _state: SM.state };
