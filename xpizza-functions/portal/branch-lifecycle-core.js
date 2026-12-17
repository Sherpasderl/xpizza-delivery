'use strict';
// ORCHESTRATION O1b T4 / T5 / T7 (PLAN-orch-o1b r3 §2) — the branch-LIFECYCLE cores behind the portal endpoints of slice 1b. Every
// decision lives here, dependency-injected; the HTTP handlers (portal/ops-functions.js) are thin wrappers, as for E1–E5.
//
//   E6  createBranchDraftCore   POST { op_id, brand_id, location_name, phone, hours, prep_default_min }   a Sherpa admin
//   E7  updateBranchProfileCore POST { rid, expectedVersion, patch ⊆ { phone, hours, prep_default_min } }  per field group (an identity);
//                                     a DRAFT: a Sherpa admin; a location_name → 409 rename_cli_only (plan r3)
//   E8  setBranchActiveCore     POST { rid, expectedVersion, active }                                     a Sherpa admin (both directions)
//   E10 deleteBranchDraftCore   POST { rid, expectedVersion }                                             a Sherpa admin
//
// ORDER (every write endpoint): method → body shape (incl. the allowlist, rename_cli_only, Q10 phone) → the write gate
// writesEnabled (missing / false / read failure → 503 writes_disabled) → the verified token → authorization → the writer.
// A legacy branch (the member rid of a brand whose activation.state is 'legacy') is refused by E8 in BOTH directions before any
// mutation (409 legacy_branch) — legacy on / off stays the Sherpa CLI until O3.
// After a committed E7 / E8 on a MEMBER branch the brand projection is published best-effort (publishAfterCommit): the mutation's
// reply is already decided; refusal / exception / timeout upserts the ONE projection_stale alert and the reply says `deferred`.
const { resolveAccess, resolveLocation, can } = require('../access/membership');
const { isBrandId } = require('../brands/brand-model');
const { writesEnabled } = require('../access/writes-flag');
const { verifiedContext } = require('./ops-core');
const { admit } = require('../access/platform-admin');   // the ONE Sherpa-admin gate (platform_admins/{uid} === true)
const { isHnMobile } = require('./branch-phone');
const S = require('../branches/branch-store');
const P = require('../branches/branch-ops');
const { draftBinding } = require('../branches/drafts');
const { portalReaders } = require('../branches/readiness-readers');
const { publishAfterCommit, PUBLISH_TIMEOUT_MS } = require('./projection-publish');   // B7: shared with E2 (portal/ops-core.js)

const reply = (status, body) => ({ status, body });
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const val = async (db, p) => (await db.ref(p).once('value')).val();
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

const E6_KEYS = Object.freeze(['brand_id', 'hours', 'location_name', 'op_id', 'phone', 'prep_default_min']);
// E7: the field groups and the capability each needs (location_name never reaches this map — rename_cli_only first)
const GROUP_CAP = Object.freeze({ location_name: 'location.profile', phone: 'location.contact', hours: 'location.hours', prep_default_min: 'location.prep' });
const isToken = (v) => (Number.isSafeInteger(v) && v >= 0) || (typeof v === 'string' && v.length > 0 && v.length <= 200);

const STATUS = {
  forbidden_field: 403, not_authorized: 403,
  stale_branch: 409, name_taken: 409, op_conflict: 409, brand_busy: 409, not_a_draft: 409, not_a_branch: 409, legacy_branch: 409,
  rename_cli_only: 409, not_ready: 409, brand_lists_draft: 409, brand_has_drafts: 409, brand_last_draft: 409, identity_conflict: 409, rid_conflict: 409,   // brand_last_draft (B13 S5b): the brand's one draft goes only with its brand (adminDeleteDraftBrand)
  rid_exhausted: 409, brand_not_found: 409, interrupted: 409, lease_lost: 409, draft_changed: 409, draft_conflict: 409,
  unavailable: 503, writes_disabled: 503, pricing_meta_not_live: 503,   // B5: the platform's activation gate — retryable, never a readiness code
};
const statusOf = (code) => STATUS[code] || (/^bad_/.test(String(code)) ? 400 : 409);
const refuse = (code, extra = {}) => reply(statusOf(code), { error: code, ...extra });

// the gate + token, shared: → { ctx } or { fail }
async function gateAndToken(deps, req) {
  let on = false;
  try { on = (await writesEnabled(deps.db)) === true; } catch (_) { on = false; }
  if (!on) return { fail: refuse('writes_disabled') };
  const v = await verifiedContext({ verifyIdToken: deps.verifyIdToken }, req);
  return v.fail ? { fail: v.fail } : { ctx: v.ctx };
}
// B7 r3 (owner 2026-11-30): creating a branch, opening it and closing it are SHERPA-ADMIN ONLY — E6 / E8 / E10. The write gate
// first (unchanged), then the one admin gate: → { uid } or { fail }
async function gateAndAdmin(deps, req) {
  let on = false;
  try { on = (await writesEnabled(deps.db)) === true; } catch (_) { on = false; }
  if (!on) return { fail: refuse('writes_disabled') };
  return admit({ verifyIdToken: deps.verifyIdToken, db: deps.db }, req);
}
// a branch's legacy status: the member rid of a brand whose activation.state is 'legacy' (R-LEGACY)
function isLegacyBranch(brand, rid) {
  return isObj(brand) && isObj(brand.activation) && brand.activation.state === 'legacy' && isObj(brand.locations) && brand.locations[rid] === 'member';
}

// B7 r1 §2 — what a stale answer carries, ONLY for a caller already authorized for the rid: the current version and the profile
// fields THIS caller may edit (by its capabilities — never a role name).
const editableFor = (access, identity) => {
  const id = isObj(identity) ? identity : {};
  const shown = { phone: typeof id.phone === 'string' ? id.phone : null, hours: isObj(id.hours) ? id.hours : null, prep_default_min: Number.isInteger(id.prep_default_min) ? id.prep_default_min : null };
  return Object.fromEntries(Object.keys(shown).filter((k) => can(access, GROUP_CAP[k])).map((k) => [k, shown[k]]));
};
const staleIdentity = (access, identity) => refuse('stale_branch', isObj(identity) && Number.isSafeInteger(identity.version) ? { identity_version: identity.version, editable: editableFor(access, identity) } : {});

// ── E6 createBranchDraft ────────────────────────────────────────────────────────────────────────────────────────────────────
async function createBranchDraftCore(deps, req) {
  if (!req || req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  const body = isObj(req.body) ? req.body : {};
  if (Object.keys(body).sort().join(',') !== E6_KEYS.join(',')) {   // the WHOLE request: exactly the six keys (Codex r1 #9)
    return Object.keys(body).some((k) => !E6_KEYS.includes(k)) ? refuse('forbidden_field') : refuse('bad_request');
  }
  if (!isBrandId(body.brand_id)) return refuse('bad_brand');
  if (!isHnMobile(body.phone)) return refuse('bad_phone');
  const g = await gateAndAdmin(deps, req);
  if (g.fail) return g.fail;
  let r;
  try {
    r = await S.createDraft(deps.db, { input: { brand_id: body.brand_id, location_name: body.location_name, phone: body.phone, hours: body.hours, prep_default_min: body.prep_default_min },
      opId: body.op_id, callerUid: g.uid, now: (deps.now || Date.now)(), clock: deps.clock });
  } catch (e) { return refuse('unavailable', { retryable: true }); }
  if (!r || r.ok !== true) {   // createDraft's validation refusal is { error:'bad_draft', errors:[bad_name | bad_phone | bad_prep | bad_hours…] }
    const code = r && r.error === 'bad_draft' && Array.isArray(r.errors) && r.errors.length ? r.errors[0] : (r && r.error) || 'unavailable';
    return refuse(code, r && Array.isArray(r.errors) ? { errors: r.errors } : {});
  }
  const d = await val(deps.db, `restaurants/${r.rid}/draft`);
  if (isObj(d)) return reply(200, { rid: r.rid, state: 'draft', version: P.draftToken(d) });
  // a replay of a create whose allocation was MATERIALIZED since (T3a recognises it complete): its CURRENT lifecycle + identity token
  // (Codex build r1 #4) — never 'draft' with a token E7 / E10 cannot use
  const id = await val(deps.db, `restaurants/${r.rid}/identity`);
  const st = await val(deps.db, `brands/${body.brand_id}/locations/${r.rid}`);
  if (!isObj(id) || !Number.isSafeInteger(id.version)) return refuse('unavailable', { retryable: true });
  return reply(200, { rid: r.rid, state: st === 'staged' ? 'staged' : (id.active === true ? 'active' : 'inactive'), version: id.version });
}

// ── E7 updateBranchProfile ──────────────────────────────────────────────────────────────────────────────────────────────────
async function updateBranchProfileCore(deps, req) {
  if (!req || req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  const body = isObj(req.body) ? req.body : {};
  const { rid, expectedVersion, patch } = body;
  if (!isBrandId(rid)) return refuse('bad_rid');
  if (!isObj(patch) || !Object.keys(patch).length) return refuse('bad_patch');
  if (has(patch, 'location_name')) return refuse('rename_cli_only');   // plan r3: names change only through the Sherpa CLI
  if (Object.keys(patch).some((k) => !has(GROUP_CAP, k))) return refuse('forbidden_field');
  if (has(patch, 'phone') && !isHnMobile(patch.phone)) return refuse('bad_phone');
  if (!isToken(expectedVersion)) return refuse('bad_version');
  const isDraft = typeof expectedVersion === 'string';
  // B7 r3 §5b (owner 2026-11-30): a DRAFT is Sherpa's until it opens — the draft path is admin-only, and the gate refuses before any
  // read of the rid (a restaurant never learns a draft exists). An identity stays its owner's / manager's (phone / hours / prep).
  const g = isDraft ? await gateAndAdmin(deps, req) : await gateAndToken(deps, req);
  if (g.fail) return g.fail;
  const { db } = deps;
  let brandId = null; let member = false;
  if (isDraft) {
    const d = await val(db, `restaurants/${rid}/draft`);
    brandId = isObj(d) && isBrandId(d.brand_id) ? d.brand_id : null;
    // no draft: materialized meanwhile (an identity) → the bare stale (the admin's screen re-reads the branch); else not a draft
    if (!brandId) return refuse((await val(db, `restaurants/${rid}/identity`)) == null ? 'not_a_draft' : 'stale_branch');
  } else {         // an identity: EVERY field group authorized before any write (mixed patches)
    // an integer token against a rid with no identity — a draft or nothing at all — is the SAME answer for every caller
    if ((await val(db, `restaurants/${rid}/identity`)) == null) return refuse('not_a_branch');
    const a = await resolveAccess({ db }, g.ctx, rid);
    if (!a || a.ok !== true) return a && a.code === 'unavailable' ? refuse('unavailable', { retryable: true }) : refuse('not_authorized');
    if (!Object.values(GROUP_CAP).some((c) => can(a, c))) return refuse('not_authorized');   // no profile capability here at all
    if (Object.keys(patch).some((k) => !can(a, GROUP_CAP[k]))) return refuse('forbidden_field');   // a group this caller may not edit
    brandId = a.brandId; member = a.state === 'member';
    // the ONE identity profile writer (B7 r1 §1): the version and the no-op are decided inside its transaction
    let w;
    try { w = await S.writeIdentityProfile(db, { rid, patch, expectedVersion }); } catch (e) { return refuse('unavailable', { retryable: true }); }
    if (w.why === 'write') {
      const out = { version: w.current.version, lifecycle: 'identity' };
      if (member) out.projection = await publishAfterCommit(deps, brandId, rid);
      return reply(200, out);
    }
    if (w.why === 'noop') return reply(200, { noop: true });
    if (w.why === 'stale') return staleIdentity(a, w.current);
    if (w.why === 'missing' || w.why === 'malformed') return refuse('not_a_branch');
    return refuse(w.why === 'refused' && w.error ? w.error : 'unavailable', w.why === 'refused' ? {} : { retryable: true });
  }
  let r;
  try { r = await S.updateBranchProfile(db, { rid, patch, expected: expectedVersion, now: (deps.now || Date.now)(), clock: deps.clock }); } catch (e) { return refuse('unavailable', { retryable: true }); }
  if (r && r.ok === true) return reply(200, { version: r.version, lifecycle: r.lifecycle });
  if (r && r.error === 'noop') return reply(200, { noop: true });
  if (r && r.error === 'stale_branch') {   // the draft shape: the current OPAQUE token, never an identity version; a draft that is gone → the bare stale
    let d = null;
    try { d = await val(db, `restaurants/${rid}/draft`); } catch (e) { d = null; }
    return refuse('stale_branch', isObj(d) && d.brand_id === brandId ? { draft_token: P.draftToken(d), draft: { phone: typeof d.phone === 'string' ? d.phone : null, hours: isObj(d.hours) ? d.hours : null, prep_default_min: Number.isInteger(d.prep_default_min) ? d.prep_default_min : null } } : {});
  }
  return refuse((r && r.error) || 'unavailable');
}

// ── E8 setBranchActive ──────────────────────────────────────────────────────────────────────────────────────────────────────
async function setBranchActiveCore(deps, req) {
  if (!req || req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  const body = isObj(req.body) ? req.body : {};
  const { rid, expectedVersion, active } = body;
  if (!isBrandId(rid)) return refuse('bad_rid');
  if (typeof active !== 'boolean') return refuse('bad_active');
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) return refuse('bad_version');
  const g = await gateAndAdmin(deps, req);
  if (g.fail) return g.fail;
  const { db } = deps;
  // the brand by the VALIDATED resolver (Codex build r1 #5): F1 brandIdOf over the identity + the legacy singleton record, then the
  // roster — so an UNENRICHED legacy singleton (no identity.brand_id, resolved via brands/{rid}) is recognised too
  let loc;
  try { loc = await resolveLocation(db, rid); } catch (e) { return refuse('unavailable', { retryable: true }); }
  if (!loc || loc.state === 'unknown' || !isBrandId(loc.brandId)) return refuse('not_a_branch');
  const brandId = loc.brandId;
  if (isLegacyBranch(loc.rec, rid)) return refuse('legacy_branch');   // R-LEGACY: before ANY mutation, both directions
  let r;
  try {
    r = await S.setBranchActive(db, { rid, active, expectedVersion, now: (deps.now || Date.now)(), clock: deps.clock, readers: portalReaders(db, brandId, deps.fs) });
  } catch (e) { return refuse('unavailable', { retryable: true }); }
  if (r && r.ok === true) {
    const out = { ok: true, state: r.state };
    if ('consequences' in r) out.consequences = r.consequences;   // null = committed, but the counts could not be read
    out.projection = await publishAfterCommit(deps, brandId, rid);   // after either direction the branch is a MEMBER (activate moved staged → member)
    return reply(200, out);
  }
  if (r && r.error === 'noop') return reply(200, { noop: true });
  if (r && r.error === 'not_ready') return refuse('not_ready', { unmet: r.unmet, ...(r.identity_gaps ? { identity_gaps: r.identity_gaps } : {}) });
  if (r && r.error === 'pricing_meta_not_live') return refuse('pricing_meta_not_live', { retryable: true });
  return refuse((r && r.error) || 'unavailable');
}

// ── E10 deleteBranchDraft ───────────────────────────────────────────────────────────────────────────────────────────────────
async function deleteBranchDraftCore(deps, req) {
  if (!req || req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  const body = isObj(req.body) ? req.body : {};
  const { rid, expectedVersion } = body;
  if (!isBrandId(rid)) return refuse('bad_rid');
  if (typeof expectedVersion !== 'string' || !expectedVersion) return refuse('bad_version');
  const g = await gateAndAdmin(deps, req);
  if (g.fail) return g.fail;
  const { db } = deps;
  const d = await val(db, `restaurants/${rid}/draft`);
  const brandId = isObj(d) && isBrandId(d.brand_id) ? d.brand_id : null;
  if (!brandId) return refuse('not_a_draft');
  if (!(await draftBinding(db, brandId, rid)).ok) return refuse('not_a_draft');
  let r;
  try { r = await S.deleteBranchDraft(db, { rid, brandId, now: (deps.now || Date.now)(), clock: deps.clock, bind: true, token: expectedVersion }); } catch (e) { return refuse('unavailable', { retryable: true }); }
  return r && r.ok === true ? reply(200, { ok: true }) : refuse((r && r.error) || 'unavailable');
}

module.exports = { createBranchDraftCore, updateBranchProfileCore, setBranchActiveCore, deleteBranchDraftCore, publishAfterCommit, isLegacyBranch, E6_KEYS, GROUP_CAP, PUBLISH_TIMEOUT_MS };
