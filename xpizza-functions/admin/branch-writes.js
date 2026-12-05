'use strict';
// G6 S2 (PLAN-5f-G6-B13-admin-cores r0 §1 D-5, r1 §8, r3 §1) — the Sherpa-admin writes of ONE branch's location, over the SAME
// writers the owner CLI runs (branches/branch-store.js): no second code path.
//
//   adminMaterialize({ rid, draft_token, location })       a draft + the location Sherpa sets → a staged branch
//       → 200 { ok, rid, state, outcome } | 400 bad_location { errors } | 409 stale_branch | draft_changed | not_a_draft |
//         brand_busy { interrupted } | identity_conflict | allocation_lost | brand_not_found | membership_conflict | brand_invalid
//   adminSetLocation({ rid, expected_version, location })  move the pin / address (OFF ≥ 10 min, no live order) or change the radius
//       → 200 { ok, rid, version, outcome } | 400 bad_location { errors } | 404 not_found |
//         409 stale_branch | branch_active | branch_recently_active | branch_has_live_orders | out_of_bounds  (+ errors: every code)
//   location = { hub: { lat, lng }, address_line, address_reference, zone_radius_km } — materialize needs hub + address_line; a
//   set-location sends only what changes. The planners (branches/branch-ops.js) validate every value.
//   both: 503 audit_voided, retryable (the audit sweep closed this attempt) · 503 unavailable
//
// outcome = 'committed' | 'committed_publication_deferred': the brand's public projection is republished after the commit
// (portal/projection-publish.js, as the portal's own writes do); deferred = the change stands and the existing stale-projection
// alert + resync complete it.
// AUDIT: the proof is written by the writer's own transaction on its first target — restaurants/{rid} for a materialize (beside
// the draft / identity), the identity for a set-location. An attempt is `committed` exactly when its proof is there: an op that
// stopped after its first write is committed and resumable, never reported as refused.
const S = require('../branches/branch-store');
const AUDIT = require('./audit');
const { publishAfterCommit } = require('../portal/projection-publish');
const { RID_RE } = require('../platform-config/source');
const { exactBody } = require('./endpoint');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const LOCATION_KEYS = ['hub', 'address_line', 'address_reference', 'zone_radius_km'];
const INPUT_CODES = new Set(['bad_hub', 'bad_address', 'bad_zone', 'noop', 'bad_draft', 'bad_brand', 'bad_name', 'bad_phone', 'bad_hours', 'bad_prep', 'bad_brand_name']);
const CODE_RE = /^[a-z][a-z0-9_]{0,59}$/;
const codes = (list) => (Array.isArray(list) ? list.filter((c) => typeof c === 'string' && CODE_RE.test(c)) : []);
const val = async (db, path) => (await db.ref(path).once('value')).val();

const locationOk = (l) => isObj(l) && Object.keys(l).length > 0 && Object.keys(l).every((k) => LOCATION_KEYS.includes(k));
const refuse = (status, code, extra = {}) => ({ status, body: { error: code, ...extra }, audit: { committed: false, code } });
const VOIDED = () => ({ status: 503, body: { error: 'audit_voided', retryable: true }, audit: { committed: false, code: 'audit_voided' } });

// a planner's refusal list → the reply: only input mistakes ⇒ 400 bad_location; otherwise the first state code (409) + all of them
function refusalOf(list) {
  const all = codes(list);
  const state = all.filter((c) => !INPUT_CODES.has(c));
  return state.length ? refuse(409, state[0], { errors: all }) : refuse(400, 'bad_location', { errors: all });
}
const outcomeOf = (published) => (published === 'deferred' ? 'committed_publication_deferred' : 'committed');

// ── adminMaterialize ────────────────────────────────────────────────────────────────────────────────────────────────────────
function parseMaterialize(body) {
  if (!exactBody(body, ['rid', 'draft_token', 'location'])) return { ok: false };
  if (typeof body.rid !== 'string' || !RID_RE.test(body.rid)) return { ok: false, field: 'rid' };
  if (typeof body.draft_token !== 'string' || !/^d\.[A-Za-z0-9_.-]{1,200}$/.test(body.draft_token)) return { ok: false, field: 'draft_token' };
  if (!locationOk(body.location)) return { ok: false, field: 'location' };
  return { ok: true, args: { rid: body.rid, token: body.draft_token, location: body.location } };
}
async function materializeCore(ctx, { rid, token, location }) {
  const key = ctx.audit.key;
  const r = await S.materializeBranch(ctx.db, { rid, location, token, now: ctx.now(), proof: AUDIT.proofFor(key, ctx.audit.month) });
  // the attempt committed exactly when its proof is on the first target (read AFTER the writer returned: this attempt is over)
  const stored = await val(ctx.db, `restaurants/${rid}/audit_keys/${key}`);   // one leaf, never the restaurant's whole node
  const proof = isObj(stored) ? stored : null;
  const audit = proof ? { committed: true, priorRev: proof.prior_rev, newRev: proof.new_rev } : null;
  if (r.ok !== true) {
    if (r.error === 'audit_voided') return VOIDED();
    if (r.error === 'lease_lost') { const e = new Error('lease_lost'); e.code = 'lease_lost'; throw e; }   // another worker holds the op: an outage here, the sweep settles this attempt from the proof
    const code = typeof r.error === 'string' && CODE_RE.test(r.error) ? r.error : 'refused';
    const out = code === 'bad_location' ? refusalOf(r.errors) : refuse(409, code, code === 'brand_busy' ? { interrupted: r.interrupted === true } : {});
    return audit ? { ...out, audit } : out;   // stopped after its first write: committed, resumable
  }
  const brandId = await S.brandOfRid(ctx.db, rid);
  const published = brandId ? await publishAfterCommit({ db: ctx.db, now: ctx.now }, brandId, rid) : 'deferred';
  return { status: 200, body: { ok: true, rid, state: r.state, outcome: outcomeOf(published) }, audit: audit || { committed: false, code: 'already_done' } };
}

// ── adminSetLocation ────────────────────────────────────────────────────────────────────────────────────────────────────────
function parseSetLocation(body) {
  if (!exactBody(body, ['rid', 'expected_version', 'location'])) return { ok: false };
  if (typeof body.rid !== 'string' || !RID_RE.test(body.rid)) return { ok: false, field: 'rid' };
  if (!Number.isSafeInteger(body.expected_version) || body.expected_version < 1) return { ok: false, field: 'expected_version' };
  if (!locationOk(body.location)) return { ok: false, field: 'location' };
  return { ok: true, args: { rid: body.rid, expectedVersion: body.expected_version, location: body.location } };
}
async function setLocationCore(ctx, { rid, expectedVersion, location }) {
  const r = await S.setBranchLocation(ctx.db, { rid, input: location, expectedVersion, now: ctx.now(), proof: AUDIT.proofFor(ctx.audit.key, ctx.audit.month) });
  if (r.ok !== true) {
    if (r.error === 'audit_voided') return VOIDED();
    if (r.error === 'not_a_branch') return refuse(404, 'not_found');
    if (r.error === 'stale_branch') return refuse(409, 'stale_branch');
    return refusalOf(r.errors);
  }
  const brandId = await S.brandOfRid(ctx.db, rid);
  const published = brandId ? await publishAfterCommit({ db: ctx.db, now: ctx.now }, brandId, rid) : 'deferred';
  return { status: 200, body: { ok: true, rid, version: r.version, outcome: outcomeOf(published) }, audit: { committed: true, priorRev: expectedVersion, newRev: r.version } };
}

// ── the audit specs: ids, field NAMES and version numbers only ──────────────────────────────────────────────────────────────
async function target(ctx, { rid }) { const b = await S.brandOfRid(ctx.db, rid); return b && RID_RE.test(b) ? { rid, brand_id: b } : { rid }; }
const fields = (location) => LOCATION_KEYS.filter((k) => Object.prototype.hasOwnProperty.call(location, k));

const ENDPOINTS = {
  adminMaterialize: { name: 'adminMaterialize', kind: 'write', parse: parseMaterialize, core: materializeCore,
    audit: { store: 'rtdb', target, targetPath: ({ rid }) => `restaurants/${rid}`, summary: ({ location }) => ({ fields: fields(location) }) } },
  adminSetLocation: { name: 'adminSetLocation', kind: 'write', parse: parseSetLocation, core: setLocationCore,
    audit: { store: 'rtdb', target, targetPath: ({ rid }) => `restaurants/${rid}/identity`, present: async (ctx, { rid }) => Number.isSafeInteger(await val(ctx.db, `restaurants/${rid}/identity/version`)), summary: ({ location, expectedVersion }) => ({ fields: fields(location), expected_version: expectedVersion }) } },
};

module.exports = { ENDPOINTS };
