'use strict';
// delivery-pin-config.js — the delivery PIN SETTING: ONE validator for its writers and its readers, and the rollout stage rule
// (PLAN-5f-pin-config-validator-rollout r0 §2 + r1 + r2). PURE: no I/O, no clock.
//
// The node: platform_config/delivery_pin = { min_food_cents, max_attempts, enforce_all, enforce_rids: { [rid]: true },
//   rollout: { stage, canary_rids: { [rid]: true } }, version, updated_by, updated_at, pending_audit: { [rev]: payload } }.
//
// TRUST BOUNDARY (advisor ruling 11-28, r1 §1): the invariant «the stored selector always fits the stored stage» is guaranteed for the
// two AUTHORIZED writers only — setDeliveryPinConfig (delivery-pin-admin.js) and the owner's rollout CLI
// (tools/set-delivery-pin-rollout.js). The security rules read the SELECTORS (enforce_all / enforce_rids), never the stage, so a direct
// Admin SDK / console write to this node takes effect at once. Only the owner holds that access (rule 21): it is a trusted operational
// boundary, stated here and in the runbook; there is no repair trigger and no rules change.
//
// No restaurant id or name appears here (rule 1): restaurants are DATA keys, checked against the registry the caller passes in.
const DEFAULT_MIN_FOOD_CENTS = 150000;
const DEFAULT_MAX_ATTEMPTS = 5;
const MIN_FOOD_FLOOR = 10000;
const MIN_FOOD_CEIL = 2000000;
const MIN_FOOD_STEP = 100;
const ATTEMPTS_FLOOR = 3;
const ATTEMPTS_CEIL = 10;
const MAX_RIDS = 200;
const RID_RE = /^[a-z0-9_]{1,64}$/;
const STAGES = ['dark', 'canary_ok', 'all_ok'];
const SET_KEYS = ['min_food_cents', 'max_attempts', 'enforce_all', 'enforce_rids'];

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const okThreshold = (x) => Number.isSafeInteger(x) && x >= MIN_FOOD_FLOOR && x <= MIN_FOOD_CEIL && x % MIN_FOOD_STEP === 0;
const okAttempts = (x) => Number.isSafeInteger(x) && x >= ATTEMPTS_FLOOR && x <= ATTEMPTS_CEIL;
// a well-formed rid map: { [rid]: true } only (the registry check is the WRITERS' — unknownRids — never the readers')
const okRidMap = (m) => isObj(m) && Object.keys(m).length <= MAX_RIDS && Object.entries(m).every(([k, v]) => RID_RE.test(k) && v === true);

// The request's settings (everything but the CAS field). Unknown keys — `rollout` and `pending_audit` included: both are server-held —
// ⇒ bad_request. An empty enforce_rids is stored as ABSENT (changes.enforce_rids === null).
//   → { ok: true, changes } | { error: 'bad_threshold' | 'bad_attempts' | 'bad_selector' | 'bad_request' }
function parseSettings(input) {
  if (!isObj(input) || Object.keys(input).some((k) => !SET_KEYS.includes(k))) return { error: 'bad_request' };
  const changes = {};
  if (input.min_food_cents !== undefined) { if (!okThreshold(input.min_food_cents)) return { error: 'bad_threshold' }; changes.min_food_cents = input.min_food_cents; }
  if (input.max_attempts !== undefined) { if (!okAttempts(input.max_attempts)) return { error: 'bad_attempts' }; changes.max_attempts = input.max_attempts; }
  if (input.enforce_all !== undefined) { if (typeof input.enforce_all !== 'boolean') return { error: 'bad_selector' }; changes.enforce_all = input.enforce_all; }
  if (input.enforce_rids !== undefined) {
    if (!okRidMap(input.enforce_rids)) return { error: 'bad_selector' };
    changes.enforce_rids = Object.keys(input.enforce_rids).length ? { ...input.enforce_rids } : null;
  }
  return { ok: true, changes };
}

// The whole POST body: { expected_rev, ...settings } → { ok, expected, changes } | { error }
function parseRequest(body) {
  if (!isObj(body)) return { error: 'bad_request' };
  const { expected_rev: expected, ...rest } = body;
  if (!Number.isSafeInteger(expected) || expected < 0) return { error: 'bad_request' };
  const p = parseSettings(rest);
  return p.error ? p : { ok: true, expected, changes: p.changes };
}

// What the READERS use, field by field (r1 §2):
//   · a NUMBER outside the domain ⇒ its default + a warning code ('threshold' / 'attempts'); absent ⇒ the default, no warning;
//   · the SELECTORS are passed through untouched, so pinEnforced reads them exactly as the rules do (enforce_all === true;
//     enforce_rids[rid] === true) whatever the numbers hold — a bad number never changes who is enforced;
//   · version / updated_by / updated_at / rollout pass through; pending_audit (server-internal) is never part of the answer;
//   · a node that is not an object ⇒ the defaults, nothing enforced (the rules agree: no child reads true).
// → { cfg, warn: [codes] }
function effective(raw) {
  if (raw == null) return { cfg: { min_food_cents: DEFAULT_MIN_FOOD_CENTS, max_attempts: DEFAULT_MAX_ATTEMPTS }, warn: [] };
  if (!isObj(raw)) return { cfg: { min_food_cents: DEFAULT_MIN_FOOD_CENTS, max_attempts: DEFAULT_MAX_ATTEMPTS }, warn: ['malformed'] };
  const warn = [];
  const { pending_audit: _internal, ...rest } = raw;
  const cfg = { ...rest };
  if (raw.min_food_cents === undefined) cfg.min_food_cents = DEFAULT_MIN_FOOD_CENTS;
  else if (!okThreshold(raw.min_food_cents)) { cfg.min_food_cents = DEFAULT_MIN_FOOD_CENTS; warn.push('threshold'); }
  if (raw.max_attempts === undefined) cfg.max_attempts = DEFAULT_MAX_ATTEMPTS;
  else if (!okAttempts(raw.max_attempts)) { cfg.max_attempts = DEFAULT_MAX_ATTEMPTS; warn.push('attempts'); }
  return { cfg, warn };
}

// The selector a node holds, as the rules read it: enforce_all only when strictly true; the rids whose value is strictly true.
function selectorOf(node) {
  const n = isObj(node) ? node : {};
  const m = n.enforce_rids && typeof n.enforce_rids === 'object' ? n.enforce_rids : {};
  return { enforce_all: n.enforce_all === true, rids: Object.keys(m).filter((k) => m[k] === true).sort() };
}
// A selector the WRITERS may leave in the node: strict shapes only (a stored "true" string or a rid → false is refused, never kept).
const selectorWellFormed = (node) => {
  const n = isObj(node) ? node : {};
  return (n.enforce_all === undefined || typeof n.enforce_all === 'boolean') && (n.enforce_rids === undefined || okRidMap(n.enforce_rids));
};

// The rollout a node holds. Absent or malformed in ANY way ⇒ dark, no canary.
function rolloutOf(node) {
  const r = isObj(node) ? node.rollout : null;
  if (!isObj(r) || !STAGES.includes(r.stage)) return { stage: 'dark', canary_rids: {} };
  if (r.canary_rids !== undefined && !okRidMap(r.canary_rids)) return { stage: 'dark', canary_rids: {} };
  return { stage: r.stage, canary_rids: { ...(r.canary_rids || {}) } };
}

// «does this selector fit this stage?» — selector = selectorOf(node); canary = rolloutOf(node).canary_rids
function stageAllows(stage, selector, canary) {
  const s = selector || { enforce_all: false, rids: [] };
  if (stage === 'all_ok') return true;
  if (stage === 'canary_ok') return s.enforce_all !== true && s.rids.every((rid) => isObj(canary) && canary[rid] === true);
  return s.enforce_all !== true && s.rids.length === 0;   // dark — and anything that is not a known stage
}

// The rids of a list that the registry (a Set / array of ids) does not hold.
function unknownRids(rids, known) {
  const k = known instanceof Set ? known : new Set(Array.isArray(known) ? known : []);
  return (rids || []).filter((rid) => !k.has(rid));
}

// The node AFTER a settings write (the merged node the gate judges; a partial update cannot slip past a now-illegal stored selector).
function mergeSettings(cur, changes) {
  const next = { ...(isObj(cur) ? cur : {}) };
  for (const k of SET_KEYS) { if (!(k in changes)) continue; if (changes[k] === null) delete next[k]; else next[k] = changes[k]; }
  return next;
}

// The admin wire view of ONE node snapshot: config (effective numbers, strict selectors), rollout, rev, attribution. updated_by_name is
// always null (Q-1: platform_admins holds only `true`; no name is stored — the screen prints «Sherpa»).
function view(node) {
  const { cfg } = effective(node);
  const sel = selectorOf(node);
  return {
    config: { min_food_cents: cfg.min_food_cents, max_attempts: cfg.max_attempts, enforce_all: sel.enforce_all, enforce_rids: Object.fromEntries(sel.rids.map((r) => [r, true])) },
    rollout: rolloutOf(node),
    rev: isObj(node) && Number.isSafeInteger(node.version) && node.version >= 0 ? node.version : 0,
    updated_at: isObj(node) && Number.isSafeInteger(node.updated_at) ? node.updated_at : null,
    updated_by_name: null,
  };
}
const revOf = (node) => view(node).rev;

// The audit summary of a change: the NAMES of the fields that changed and selector / canary COUNTS — never a value, a rid or a body.
function summaryOf(prior, next) {
  const a = isObj(prior) ? prior : {}; const b = isObj(next) ? next : {};
  const fields = [...SET_KEYS, 'rollout'].filter((k) => JSON.stringify(a[k] === undefined ? null : a[k]) !== JSON.stringify(b[k] === undefined ? null : b[k]));
  const sel = selectorOf(b); const ro = rolloutOf(b);
  return { fields, enforce_rids_count: sel.rids.length, canary_count: Object.keys(ro.canary_rids).length };
}

module.exports = {
  DEFAULT_MIN_FOOD_CENTS, DEFAULT_MAX_ATTEMPTS, MIN_FOOD_FLOOR, MIN_FOOD_CEIL, MIN_FOOD_STEP, ATTEMPTS_FLOOR, ATTEMPTS_CEIL, MAX_RIDS, STAGES, SET_KEYS,
  okThreshold, okAttempts, okRidMap, parseSettings, parseRequest, effective, selectorOf, selectorWellFormed, rolloutOf, stageAllows, unknownRids,
  mergeSettings, view, revOf, summaryOf,
};
