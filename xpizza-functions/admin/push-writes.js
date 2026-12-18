'use strict';
// 5f push limits (PLAN-5f-push-limits-server r1; owner-approved mockup 4DrgH6X6 «Notificaciones», Sherpa only — DECISIONS 4935 /
// 4942 / 4943 / 8334) — the Sherpa-admin read and save of the offer-notification limits. Both are built by the ONE admin wrapper
// (admin/endpoint.js: method → gate → body → intent → core → record); the limits, their bounds and their one setter are
// marketing/push-policy.js. Merchants never see them; the customer app receives them through getCustomerPushPrefs, unchanged.
//
//   adminGetPushPolicy  {}                                     ONE read of platform_config/push
//       → 200 { ok, state: 'default', version: 0, policy, bounds, updated_at: null }      never saved: the defaults
//       → 200 { ok, state: 'saved', version, policy, bounds, updated_at }
//       → 200 { ok, state: 'damaged', bounds }                 stored but unreadable as a policy: NO figure (no offer is sent)
//   adminSetPushPolicy  { expected_version, policy: { promo_daily_max, promo_weekly_max, quiet_from, quiet_to } }
//       expected_version = the version the page read (0 = never saved), or the literal "damaged" = the REPAIR of a damaged setting
//       → 200 { ok, state: 'saved', version, policy, bounds, updated_at }                 from the transaction's committed node
//       → 400 policy_invalid { field, reason }                 the validator's own answer; nothing written
//       → 409 stale { current: <the read's view> }             someone saved first (or: a repair met a setting that is not damaged)
//       → 409 damaged                                          a version number met a damaged setting: never overwritten blindly
//       → 503 audit_voided, retryable                          the audit sweep closed this attempt; nothing written
// A save that is repeated meets `stale` (the version moved): it can never apply twice, so there is no receipt to keep.
// No answer and no stored field carries a uid or a name: the setting's author is the role; the actor is in the audit record.
const PP = require('../marketing/push-policy');
const AUDIT = require('./audit');
const { exactBody } = require('./endpoint');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const BY = 'sherpa-admin';
const bounds = () => Object.fromEntries(Object.entries(PP.BOUNDS).map(([k, v]) => [k, [...v]]));
const view = (node) => ({ ok: true, ...PP.viewPushPolicy(node), bounds: bounds() });
const refuse = (status, code, extra = {}) => ({ status, body: { error: code, ...extra }, audit: { committed: false, code } });

const parseGet = (body) => (exactBody(body, []) ? { ok: true, args: {} } : { ok: false });
async function getCore(ctx) {
  return { status: 200, body: view((await ctx.db.ref(PP.PATH).once('value')).val()) };
}

function parseSet(body) {
  if (!exactBody(body, ['expected_version', 'policy'])) return { ok: false };
  const e = body.expected_version;
  if (!(e === 'damaged' || (Number.isSafeInteger(e) && e >= 0))) return { ok: false, field: 'expected_version' };
  if (!isObj(body.policy)) return { ok: false, field: 'policy' };
  return { ok: true, args: { repair: e === 'damaged', expected: e === 'damaged' ? null : e, policy: body.policy } };
}
async function setCore(ctx, { repair, expected, policy }) {
  const r = await PP.writePushPolicy(ctx.db, { expected, policy, actor: BY, now: ctx.now(), proof: AUDIT.proofFor(ctx.audit.key, ctx.audit.month), replaceDamaged: repair });
  if (r.ok === true) return { status: 200, body: view(r.node), audit: { committed: true, priorRev: r.prior, newRev: r.version } };
  if (r.reason === 'audit_voided') return { status: 503, body: { error: 'audit_voided', retryable: true }, audit: { committed: false, code: 'audit_voided' } };
  if (r.reason === 'conflict') return refuse(409, 'stale', { current: view(r.current) });
  if (r.reason === 'current_malformed') return refuse(409, 'damaged');
  if (typeof r.field === 'string' && r.field !== 'request') return refuse(400, 'policy_invalid', { field: r.field, reason: r.reason });
  throw new Error('push_policy_write');   // an answer the setter does not have: an outage, settled by the sweep from the proof
}

const ENDPOINTS = {
  adminGetPushPolicy: { name: 'adminGetPushPolicy', kind: 'read', parse: parseGet, core: getCore },
  // the audit: the PLATFORM is the target (no brand, no branch); the node may not exist before the first save (fenceAbsent — a
  // bookkeeping-only node reads as «never configured», marketing/push-policy.js); the summary holds booleans and numbers only
  adminSetPushPolicy: { name: 'adminSetPushPolicy', kind: 'write', parse: parseSet, core: setCore,
    audit: { store: 'rtdb', fenceAbsent: true, target: async () => ({ platform: true }), targetPath: () => PP.PATH,
      summary: ({ repair, expected }) => ({ repair, ...(repair ? {} : { expected_version: expected }) }) } },
};

module.exports = { ENDPOINTS };
