'use strict';
// PLAN-3a-capp-push-tokens r0 + the advisor's rulings (2026-11-14) — THE customer promo-push policy: how many Sherpa campaign pushes a
// person may get and when never. OWNER-EDITABLE (platform_config/push), validated here — the ONE module the capp's GET
// (getCustomerPushPrefs.limits), the sender (5f, imports it and owns its evolution) and the Sherpa-admin editor (a later portal item,
// through writePushPolicy) all use.
//   platform_config/push = { v (version ≥ 1), promo_daily_max, promo_weekly_max, quiet_from, quiet_to, by, at }
//   DEFAULTS: 1 per day, 3 per week, quiet 21:00 → 09:00 HN — times are HN MINUTES 0..1439 (the hours tripwire: no HH:MM parsing).
//   BOUNDS (APPROVED 11-14): daily 0..3; weekly 0..10 and ≥ daily (room to RAISE frequency); the quiet window is MANDATORY — from ≠ to,
//   its wrap-aware length (to − from + 1440) % 1440 within 360..840 minutes (6..14 h): the owner may send more often, never at night.
//   Never configured (absent) ⇒ the DEFAULTS; a CONFIGURED node that is malformed / out of bounds, or a read error ⇒ null = NO send
//   (fail closed, Codex push r1 — never more pushes than the owner set); the setter refuses what the bounds refuse.
//   The Sherpa-admin save (admin/push-writes.js, PLAN-5f-push-limits-server r1) stamps its audit proof beside the fields
//   (`audit_keys`, admin/audit-proof.js). «Never configured» (the DEFAULTS, version 0) is the node ABSENT, or holding exactly a
//   map of the audit sweep's void marks and nothing else (first saves the sweep closed before they wrote). Every other shape —
//   a committed proof without the fields, bookkeeping that is not such a map, a value the sweep kept beside its void — is
//   damaged (Codex #935 P2-2): bookkeeping never changes what the reader decides. When the sweep prunes the last mark a day
//   later, the node is absent: the defaults, as decided for an absent node (DECISIONS 4943).
const PATH = 'platform_config/push';
const DEFAULTS = Object.freeze({ promo_daily_max: 1, promo_weekly_max: 3, quiet_from: 1260, quiet_to: 540 });
const FIELDS = Object.freeze(Object.keys(DEFAULTS));
const BOUNDS = Object.freeze({ promo_daily_max: [0, 3], promo_weekly_max: [0, 10], minute: [0, 1439], quiet_len: [360, 840] });
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v, [lo, hi]) => Number.isSafeInteger(v) && v >= lo && v <= hi;
const quietLen = (from, to) => (to - from + 1440) % 1440;
const unset = (node) => node === null || node === undefined || (isObj(node) && Object.keys(node).length === 1 && isObj(node.audit_keys) && Object.keys(node.audit_keys).length > 0 && Object.values(node.audit_keys).every((x) => x === 'void'));   // never configured
const wholeV = (node) => (isObj(node) && Number.isSafeInteger(node.v) && node.v >= 1 ? node.v : null);   // a positive safe integer
// EVERY committed version (a save, a repair, the CLI's): max(the commit's server time in ms, the previous whole version + 1) —
// versions are then ~1.8e12 and strictly increasing, saves in one millisecond stay ordered. Only a version already at the largest
// safe integer (tampered: nothing here can reach it from a clock) has no successor: it then takes the commit time, which no read
// of this node can hold, since every version it had since that clock was larger (Codex #935 P2-3, #936 P2-2).
const nextVersion = (prior, now) => (Number.isSafeInteger(prior + 1) ? Math.max(now, prior + 1) : now);

// a policy (exactly the four fields) → { ok: true, value } | { ok: false, field, reason }
function validatePushPolicy(p) {
  if (!isObj(p) || Object.keys(p).length !== FIELDS.length || !FIELDS.every((k) => Object.prototype.hasOwnProperty.call(p, k))) return { ok: false, field: 'policy', reason: 'bad_shape' };
  if (!isInt(p.promo_daily_max, BOUNDS.promo_daily_max)) return { ok: false, field: 'promo_daily_max', reason: 'out_of_bounds' };
  if (!isInt(p.promo_weekly_max, BOUNDS.promo_weekly_max)) return { ok: false, field: 'promo_weekly_max', reason: 'out_of_bounds' };
  if (p.promo_weekly_max < p.promo_daily_max) return { ok: false, field: 'promo_weekly_max', reason: 'below_daily' };
  if (!isInt(p.quiet_from, BOUNDS.minute)) return { ok: false, field: 'quiet_from', reason: 'out_of_bounds' };
  if (!isInt(p.quiet_to, BOUNDS.minute)) return { ok: false, field: 'quiet_to', reason: 'out_of_bounds' };
  if (!isInt(quietLen(p.quiet_from, p.quiet_to), BOUNDS.quiet_len)) return { ok: false, field: 'quiet_to', reason: 'quiet_window' };
  return { ok: true, value: { promo_daily_max: p.promo_daily_max, promo_weekly_max: p.promo_weekly_max, quiet_from: p.quiet_from, quiet_to: p.quiet_to } };
}

// the stored node → the policy in force: absent ⇒ the DEFAULTS; a whole, in-bounds, versioned policy ⇒ it; anything else ⇒ null (no send)
function normalizePushPolicy(node) {
  if (unset(node)) return { ...DEFAULTS };
  if (wholeV(node) === null) return null;
  const r = validatePushPolicy(Object.fromEntries(FIELDS.map((k) => [k, node[k]])));
  return r.ok ? r.value : null;
}

// the policy in force, or null (a read error / a bad configured node) — the sender then sends NO promo push; a reader answers 503
async function readPushPolicy(db) {
  try { return normalizePushPolicy((await db.ref(PATH).once('value')).val()); } catch (_) { return null; }
}

// what the Sherpa-admin page shows of the stored node — ONE reading of it (the admin read, and the save's answers):
//   never configured → { state: 'default', version: 0, policy: DEFAULTS, updated_at: null }
//   whole            → { state: 'saved', version, policy, updated_at }
//   anything else    → { state: 'damaged' }                      no figure: the policy in force is «no send»
function viewPushPolicy(node) {
  if (unset(node)) return { state: 'default', version: 0, policy: { ...DEFAULTS }, updated_at: null };
  const policy = normalizePushPolicy(node);
  return policy ? { state: 'saved', version: node.v, policy, updated_at: Number.isSafeInteger(node.at) ? node.at : null } : { state: 'damaged' };
}

// THE setter (the Sherpa-admin editor; an owner CLI): validated, ONE version-CAS transaction (expected 0 = create).
// → { ok: true, version } | { ok: false, field, reason } (nothing written) | { ok: false, reason: 'conflict' | 'current_malformed' }
// The Sherpa-admin save adds two inputs (with neither, the setter is exactly the CLI's):
//   proof          the attempt's audit participant (admin/audit-proof.js proofFor): its proof is stamped in THIS transaction; an
//                  attempt the audit sweep already closed writes nothing → { ok: false, reason: 'audit_voided' }
//   replaceDamaged a boolean, and then the WHOLE stored node is judged, not only its version:
//                  false → a damaged node is never overwritten by a version number ('current_malformed')
//                  true  → the REPAIR: only a damaged node is replaced (a whole or never-configured one ⇒ 'conflict'; `expected`
//                          is not read). Its new version, like every version, is nextVersion (below) — at least the commit's
//                          server time, so no tab opened before the damage can pass the version check afterwards.
// Every refusal of a save with these inputs also carries `current`: the node its last run saw (the page re-renders from it).
async function writePushPolicy(db, { expected, policy, actor, now, proof, replaceDamaged }) {
  const r = validatePushPolicy(policy);
  if (!r.ok) return r;
  const repair = replaceDamaged === true; const judged = typeof replaceDamaged === 'boolean';
  if ((!repair && (!Number.isSafeInteger(expected) || expected < 0)) || typeof actor !== 'string' || !actor || !Number.isSafeInteger(now) || now < 1) return { ok: false, field: 'request', reason: 'bad_request' };
  let why = null; let seen = null; let version = null; let prior = null;
  const tx = await db.ref(PATH).transaction((cur) => {
    why = null; seen = cur;
    if (proof && proof.state(cur) === 'void') { why = 'audit_voided'; return undefined; }
    const damaged = !unset(cur) && (judged ? normalizePushPolicy(cur) === null : wholeV(cur) === null);
    if (repair) {
      if (!damaged) { why = 'conflict'; return cur === null ? null : undefined; }   // null-first: a cold null never aborts
      prior = wholeV(cur); version = nextVersion(prior === null ? 0 : prior, now);
    } else {
      if (damaged) { why = 'current_malformed'; return undefined; }
      prior = unset(cur) ? 0 : cur.v;
      if (prior !== expected) { why = 'conflict'; return cur === null ? null : undefined; }   // null-first: a cold null never aborts
      version = nextVersion(prior, now);
    }
    const next = { v: version, ...r.value, by: actor, at: now, ...(isObj(cur) && isObj(cur.audit_keys) ? { audit_keys: cur.audit_keys } : {}) };
    return proof ? proof.stamp(next, cur, { prior_rev: prior, new_rev: version }) : next;
  });
  const extra = judged || proof ? { current: seen } : {};
  if (why) return { ok: false, reason: why, ...extra };
  if (!(tx && tx.committed)) return { ok: false, reason: 'conflict', ...extra };
  return judged || proof ? { ok: true, version, prior, node: tx.snapshot.val() } : { ok: true, version };
}

module.exports = { PATH, DEFAULTS, BOUNDS, validatePushPolicy, normalizePushPolicy, viewPushPolicy, readPushPolicy, writePushPolicy };
