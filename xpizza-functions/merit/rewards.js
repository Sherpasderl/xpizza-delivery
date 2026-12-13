'use strict';
// MERIT REWARDS (PLAN-merit-rewards-r4 §1) — merit_rewards/by_rid/{rid}: a DISPLAY-ONLY projection of the published level's benefits, for the
// directory (badge / section / ranking), Central (priority support) and the portal. NEVER read on a money path: the free Anuncio week
// derives its entitlement live (r4 §2.4). Stale display is acceptable; stale money is not.
//   { level: 'ascenso'|'cumbre', month, badge, app_section, ranking_signal, priority_support, free_anuncio_week,
//     source_rev, config_version, computed_at }
// source_rev = the published doc's rev it was derived from; config_version = the config snapshot the RUN read once at its start;
// computed_at = the run's clock. No level, or base ⇒ null (the node is removed). The ONE writer is the merit nightly.
const { BENEFITS } = require('./config');

const REWARD_LEVELS = Object.freeze(['ascenso', 'cumbre']);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/* rewardsOf({ doc, onb, today, cfg, nowMs }) → the node | null — the level by level-read's ONE rule (publishedLevel) */
function rewardsOf({ doc, onb, today, cfg, nowMs }) {
  const level = require('./level-read').publishedLevel(doc, onb, today).current;   // lazy: level-read requires nightly, which requires this
  if (!REWARD_LEVELS.includes(level)) return null;
  const b = cfg.benefits[level];
  return { level, month: doc.month, ...Object.fromEntries(BENEFITS.map((k) => [k, b[k] === true])), source_rev: doc.rev, config_version: cfg.version, computed_at: nowMs };
}

// unchanged ⇔ equal but for computed_at (an unchanged night writes nothing). CANONICAL keys: the database returns a node's children in
// its own order, never rewardsOf's insertion order (Codex #811 #6; merit/rewards-roundtrip.test.js through the real SDK)
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v === undefined ? null : v));
const sameRewards = (a, b) => {
  const strip = (x) => { if (!isObj(x)) return null; const { computed_at, ...rest } = x; return rest; };   // eslint-disable-line no-unused-vars
  return canon(strip(a)) === canon(strip(b));
};

module.exports = { rewardsOf, sameRewards, REWARD_LEVELS };
