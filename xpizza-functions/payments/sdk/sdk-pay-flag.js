'use strict';
// §9 «tarjeta temporalmente no disponible» (PLAN-sdk-d4-r5). platform_config/sdk_pay = { available, reason, since, retry_after_s,
// restaurants: { <rid>: true } } — written only by Admin (platform_config denies clients). It gates NEW attempts only; status,
// recovery and cancellation are never blocked by it. Absent / malformed ⇒ unavailable (fail-closed); no allowlist ⇒ no restaurant.
const DEFAULT_RETRY_S = 300;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const read = async (db) => { const v = (await db.ref('platform_config/sdk_pay').once('value')).val(); return isObj(v) ? v : null; };
const retryOf = (v) => (v && Number.isInteger(v.retry_after_s) && v.retry_after_s > 0 ? v.retry_after_s : DEFAULT_RETRY_S);
const { RID_RE } = require('../../platform-manifest');   // the platform's ONE restaurant-id grammar (the manifest's)
// THE rule (one place): new attempts for this restaurant — the flag on AND its allowlist entry exactly true
const allowedIn = (v, restaurantId) => !!v && v.available === true && isObj(v.restaurants) && typeof restaurantId === 'string' && v.restaurants[restaurantId] === true;
// PLAN-capp-S1-admission r4 §2.1 — WHO may start a new attempt, read from the SAME snapshot. platform_config/sdk_pay may also carry
//   admit_mode: 'open' | 'restricted' (absent ⇒ open, today's behaviour) and admit_uids: [uid, …] (meaningful only when restricted).
// A restriction FAILS CLOSED: an absent list (an empty one vanishes on write), an object, a bad / duplicate uid, more than ADMIT_MAX,
// or any unknown admit_mode ⇒ nobody is admitted. Removing only the list never opens; opening is { admit_mode: 'open' }.
const ADMIT_MAX = 20;
const { isPathUid } = require('../../access/membership');
const NOBODY = Object.freeze({ kind: 'restricted', uids: new Set() });
function admitOf(v) {
  const mode = v ? v.admit_mode : undefined;
  if (mode === undefined || mode === null || mode === 'open') return { kind: 'open' };
  if (mode !== 'restricted') return NOBODY;
  const l = v.admit_uids;
  if (!Array.isArray(l) || l.length < 1 || l.length > ADMIT_MAX || !l.every(isPathUid) || new Set(l).size !== l.length) return NOBODY;
  return { kind: 'restricted', uids: new Set(l) };
}
// THE decision (one place; #664-6: the rid grammar is INSIDE): 'open' | 'operator_only_admitted' | 'operator_only_refused' | 'off'.
// identity: an ELIGIBLE uid (member-auth.cappEligibleUid) or null.
function admission(v, rid, identity) {
  if (!(typeof rid === 'string' && RID_RE.test(rid) && allowedIn(v, rid))) return 'off';
  const a = admitOf(v);
  if (a.kind === 'open') return 'open';
  return typeof identity === 'string' && a.uids.has(identity) ? 'operator_only_admitted' : 'operator_only_refused';
}
const ADMITS = new Set(['open', 'operator_only_admitted']);
const admits = (decision) => ADMITS.has(decision);   // the ONE «may start an attempt» reading of a decision
// ONE read: the decision and its retry hint from the same snapshot (intake's refusal no longer reads the flag twice)
async function admitDecision(db, rid, identity = null) {
  const v = await read(db);
  return { decision: admission(v, rid, identity), retry_after_s: retryOf(v) };
}
// the public GET sdkPayStatus body. Without a restaurant (rid === undefined): the GLOBAL flag, exactly as before — global flag
// information, never an identity admission (Q-S1-2). With one: THAT restaurant's decision for THIS caller ≡ the placement gate
// (both reach module.exports.admitDecision, the one shared decision); a malformed or unknown rid answers off.
const ADMISSION_OF = { open: 'open', off: 'off', operator_only_admitted: 'operator_only', operator_only_refused: 'operator_only' };
async function sdkPayStatusCore(db, rid, identity = null) {
  if (rid === undefined) { const v = await read(db); return { available: !!v && v.available === true, retry_after_s: retryOf(v) }; }
  const d = await module.exports.admitDecision(db, rid, identity);
  return { available: admits(d.decision), retry_after_s: d.retry_after_s, admission: ADMISSION_OF[d.decision] };
}
async function newAttemptsAllowed(db, restaurantId, identity = null) {
  return admits((await module.exports.admitDecision(db, restaurantId, identity)).decision);
}
// the readiness read's summary (never the list): off (flag off / absent) | open | operator_only
async function admissionSummary(db) {
  const v = await read(db);
  if (!v || v.available !== true) return 'off';
  return admitOf(v).kind === 'open' ? 'open' : 'operator_only';
}
module.exports = { sdkPayStatusCore, newAttemptsAllowed, admitDecision, admission, admits, admissionSummary, admitOf, ADMIT_MAX, DEFAULT_RETRY_S, retryOf };
