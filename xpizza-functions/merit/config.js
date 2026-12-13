'use strict';
// MERIT (PLAN-merit-server-r0 B; targets OWNER-APPROVED 11-13, PLAN-merit-program-r0 §7) — platform_config/merit, versioned. ONE validator;
// the nightly job and the read both use it, so nothing is hard-coded twice. Invalid or absent ⇒ null: the job writes nothing and the read
// answers config_unavailable — never a guessed level. Units: seconds (portal-ui pins 11-13). Sherpa-only (platform_config is server-only).
//   { version: int ≥ 1, levels: ['base','ascenso','cumbre'], min_ratings: int ≥ 1, cumbre_needs_ratings: bool,
//     targets: { ascenso: { orders_min, rating_min, accept: { p90_s }, paused_max_s },
//                cumbre:  { orders_min, rating_min, accept: { median_s, p90_s }, paused_max_s } },
//     benefits: { ascenso: { <BENEFITS id>: bool … }, cumbre: { … } } }   (exactly the BENEFITS ids, each a boolean)
const LEVELS = Object.freeze(['base', 'ascenso', 'cumbre']);
// the benefit ids (advisor 11-13): stable ids only — the copy is the portal's; values are the owner's plan, Sherpa-admin-editable
const BENEFITS = Object.freeze(['badge', 'app_section', 'ranking_signal', 'priority_support', 'free_anuncio_week']);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const posInt = (v) => Number.isInteger(v) && v >= 1;
const MAX_VERSION = 1e9;   // r1 P3: a version stays SAFELY incrementable (Number.isInteger accepts values where v + 1 === v)
const versionOk = (v) => Number.isSafeInteger(v) && v >= 1 && v <= MAX_VERSION;
const natInt = (v) => Number.isInteger(v) && v >= 0;
const stars = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= 5;

function targetProblem(t, needsMedian) {
  if (!isObj(t)) return 'not an object';
  if (!posInt(t.orders_min)) return 'orders_min';
  if (!stars(t.rating_min)) return 'rating_min';
  if (!isObj(t.accept) || !posInt(t.accept.p90_s)) return 'accept.p90_s';
  if (needsMedian ? !posInt(t.accept.median_s) : t.accept.median_s !== undefined) return 'accept.median_s';
  if (Object.keys(t.accept).some((k) => k !== 'p90_s' && k !== 'median_s')) return 'accept: unknown field';
  if (!natInt(t.paused_max_s)) return 'paused_max_s';
  if (Object.keys(t).some((k) => !['orders_min', 'rating_min', 'accept', 'paused_max_s'].includes(k))) return 'unknown field';
  return null;
}

/* validate(raw) → { ok: true, cfg } | { ok: false, problem } */
function validate(raw) {
  if (!isObj(raw)) return { ok: false, problem: 'absent' };
  if (!versionOk(raw.version)) return { ok: false, problem: 'version' };
  if (JSON.stringify(raw.levels) !== JSON.stringify(LEVELS)) return { ok: false, problem: 'levels' };
  if (!posInt(raw.min_ratings)) return { ok: false, problem: 'min_ratings' };
  if (typeof raw.cumbre_needs_ratings !== 'boolean') return { ok: false, problem: 'cumbre_needs_ratings' };
  if (!isObj(raw.targets) || Object.keys(raw.targets).sort().join() !== 'ascenso,cumbre') return { ok: false, problem: 'targets' };
  for (const [lv, med] of [['ascenso', false], ['cumbre', true]]) { const p = targetProblem(raw.targets[lv], med); if (p) return { ok: false, problem: `targets.${lv}: ${p}` }; }
  const a = raw.targets.ascenso; const c = raw.targets.cumbre;
  if (c.rating_min < a.rating_min || c.accept.p90_s > a.accept.p90_s || c.paused_max_s > a.paused_max_s || c.orders_min < a.orders_min) return { ok: false, problem: 'cumbre is laxer than ascenso' };
  if (!isObj(raw.benefits) || Object.keys(raw.benefits).sort().join() !== 'ascenso,cumbre') return { ok: false, problem: 'benefits' };
  for (const lv of ['ascenso', 'cumbre']) {
    const b = raw.benefits[lv];
    if (!isObj(b) || Object.keys(b).sort().join() !== [...BENEFITS].sort().join() || Object.values(b).some((x) => typeof x !== 'boolean')) return { ok: false, problem: `benefits.${lv}` };
  }
  const known = ['version', 'levels', 'min_ratings', 'cumbre_needs_ratings', 'targets', 'benefits'];
  if (Object.keys(raw).some((k) => !known.includes(k))) return { ok: false, problem: 'unknown field' };
  return { ok: true, cfg: JSON.parse(JSON.stringify(raw)) };
}

// r1 P2-4: the stored node also carries the admin audit `history` (written by config-admin in the SAME transaction) — the config is
// the node minus it. → { config, history } ; a non-object node ⇒ { config: node, history: undefined }
const splitStored = (node) => {
  if (!isObj(node)) return { config: node, history: undefined };
  const { history, ...config } = node; return { config, history };
};
async function readConfig(rtdb) {
  const v = (await rtdb.ref('platform_config/merit').once('value')).val();
  const r = validate(splitStored(v).config);
  return r.ok ? r.cfg : null;
}

module.exports = { validate, readConfig, splitStored, versionOk, MAX_VERSION, LEVELS, BENEFITS };
