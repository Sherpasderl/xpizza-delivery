'use strict';
// G6 S4 / B13 (PLAN-5f-G6-B13-admin-cores r0 §1 D-2 D-3 D-4 D-8, r1 §1 §7, r3 §1; advisor 2026-12-02 + 2026-12-15) — the Sherpa-admin
// creation of a NEW restaurant brand and its owner invite, over the shared writers: no second code path.
//
//   adminCreateBrand({ op_id, name, first_branch: { location_name, phone, hours, prep_default_min }, owner: { name, email } })
//     ONE resumable op keyed by the CLIENT's op_id. Steps, each idempotent on its own key, so a retry resumes and returns the SAME
//     brand, draft, catalog and invite:
//       receipt   admin_ops/{op_id} = { kind: 'create_brand', brand_id, payload_hash, at } — create-once, payload-bound
//       brand     branches/branch-store.js createBrandWithDraft: the id claim (id_claims), the brand record born OFF (the name is
//                 checked against the actual brands INSIDE the one transaction on `brands`), the first draft branch
//       catalog   catalog/brand-catalog.js createBrandCatalog: the empty `bootstrap` catalog under the brand id this op claimed
//       invite    access/invites.js createOwnerInvite: the owner invite, THE current one for the brand, at revision 1
//       result    admin_ops/{op_id}.result = { rid } — a retry after that answers from it and re-runs nothing
//     → 200 { ok, brand_id, rid, draft_token, invite: { invite_id, invite_rev } | null, outcome }
//       400 bad_name | bad_phone | bad_hours | bad_prep | bad_email  (+ errors: every code)
//       409 name_taken | op_conflict (the same op_id with another request) | allocation_lost { retryable } (the id went to another
//           brand meanwhile: nothing is left, a retry allocates the next) | writes_disabled | brand_busy { interrupted } | …
//       503 audit_voided, retryable · 503 unavailable
//     The brand id is ALLOCATED from the name (branches/rid-alloc.js brandIdCandidates: the slug, then _2 … _999) by the wrapper's
//     read-only prepare step — the first candidate no brand or branch holds; a retry of the same op keeps the id its receipt names.
//     `invite.invite_id` appears in THIS response only (the admin's portal builds the sign-in link and sends the email itself, as
//     the team screen does); it is never stored outside the invite node and the roster pointer. null once the owner has accepted.
//   adminResendOwnerInvite({ brand_id, invite_rev })
//     → 200 { ok, brand_id, invite: { invite_id, invite_rev }, owner: { name, email } }   (the email in this response only)
//       404 not_found · 409 stale | already_accepted | invite_in_progress
//   adminMarkOwnerInviteSent({ brand_id, invite_rev, ok })
//     → 200 { ok, brand_id, invite_rev } · 404 not_found · 409 stale | already_accepted
//   outcome = 'committed' — a create publishes nothing (a draft-only brand has no public projection; adminMaterialize publishes).
//
// AUDIT. Create: the proof is written by the transaction that creates the receipt — the op's FIRST durable write, on
// admin_ops/{op_id} (it may not exist yet: fence_absent). From there the op is only ever resumed forward. The one exception is a
// refusal that leaves nothing behind (the name or the id was taken between the checks and the brand's own transaction): the
// receipt is withdrawn and this attempt's proof replaced by its void in ONE transaction, so the attempt is refused wherever it is
// settled. Resend / sent-mark: the proof is stamped by the roster transaction itself, with the invite revision before and after.
// No name, email, phone or invite id enters an outbox row, a proof, a record or a log line.
const crypto = require('crypto');
const S = require('../branches/branch-store');
const P = require('../branches/branch-ops');
const I = require('../access/invites');
const R = require('../access/roster');
const AUDIT = require('./audit');
const CLAIMS = require('../branches/id-claims');
const { brandIdCandidates } = require('../branches/rid-alloc');
const { createBrandCatalog } = require('../catalog/brand-catalog');
const { writesEnabled } = require('../access/writes-flag');
const { RID_RE } = require('../platform-config/source');
const { isBrandId } = require('../brands/brand-model');
const { exactBody } = require('./endpoint');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const OP_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const CODE_RE = /^[a-z][a-z0-9_]{0,59}$/;
const KIND = 'create_brand';
const BRANCH_KEYS = ['location_name', 'phone', 'hours', 'prep_default_min'];
const val = async (db, path) => (await db.ref(path).once('value')).val();
const refuse = (status, code, extra = {}) => ({ status, body: { error: code, ...extra }, audit: { committed: false, code } });
const VOIDED = () => ({ status: 503, body: { error: 'audit_voided', retryable: true }, audit: { committed: false, code: 'audit_voided' } });
const defaultToken = () => crypto.randomBytes(16).toString('base64url');   // 128-bit invite id, as the team's (access/team-http.js)
const receiptPath = (opId) => `admin_ops/${opId}`;
// a receipt BODY (audit bookkeeping alone — a void the sweep left for an attempt that never wrote — is no receipt)
const hasBody = (cur) => isObj(cur) && typeof cur.kind === 'string';
const hashOf = (a) => crypto.createHash('sha256').update(JSON.stringify([a.name, BRANCH_KEYS.map((k) => a.first[k]), I.normName(a.owner.name), I.normEmail(a.owner.email)])).digest('hex');

// ── adminCreateBrand ────────────────────────────────────────────────────────────────────────────────────────────────────────
function parseCreate(body) {
  if (!exactBody(body, ['op_id', 'name', 'first_branch', 'owner'])) return { ok: false };
  if (typeof body.op_id !== 'string' || !OP_ID_RE.test(body.op_id)) return { ok: false, field: 'op_id' };
  if (typeof body.name !== 'string') return { ok: false, field: 'name' };
  if (!isObj(body.first_branch) || !exactBody(body.first_branch, BRANCH_KEYS)) return { ok: false, field: 'first_branch' };
  if (!isObj(body.owner) || !exactBody(body.owner, ['name', 'email']) || typeof body.owner.name !== 'string' || typeof body.owner.email !== 'string') return { ok: false, field: 'owner' };
  return { ok: true, args: { opId: body.op_id, name: body.name, first: body.first_branch, owner: { name: body.owner.name, email: body.owner.email } } };
}

// the brand id this attempt is about: the one its receipt already names (a retry), else the first candidate nobody holds. Read-only
// and advisory — the id claim inside createBrandWithDraft is the exclusion; losing it there is `allocation_lost`.
async function prepareCreate(ctx, args) {
  const rec = await val(ctx.db, receiptPath(args.opId));
  if (hasBody(rec) && typeof rec.brand_id === 'string' && isBrandId(rec.brand_id) && RID_RE.test(rec.brand_id)) return { ...args, brandId: rec.brand_id };
  for (const id of brandIdCandidates(args.name)) {
    if (!isBrandId(id) || !RID_RE.test(id)) continue;
    const [claim, brand, node] = [await val(ctx.db, CLAIMS.claimPath(id)), await val(ctx.db, `brands/${id}/name`), await val(ctx.db, `restaurants/${id}/identity/version`)];
    if (claim == null && brand == null && node == null) return { ...args, brandId: id };
  }
  const e = new Error('brand_id_exhausted'); e.code = 'brand_id_exhausted'; throw e;
}

const inputErrors = (a) => [...(S.validBrandName(a.name) ? [] : ['bad_name']), ...P.draftErrors({ ...a.first, brand_id: a.brandId }).map((c) => (c === 'bad_name' ? 'bad_branch_name' : c)), ...I.ownerInputErrors(a.owner)];
// the refusals of the brand step that leave NOTHING of this op behind (branch-store's «definitive refusal»), and their admin codes
const NO_RESIDUE = { brand_name_taken: 'name_taken', id_taken: 'allocation_lost', brand_exists: 'allocation_lost', claims_not_seeded: 'claims_not_seeded', rid_exhausted: 'rid_exhausted', brand_invalid: 'brand_invalid' };

// what the reply needs, read at reply time: the draft's token (null once materialized) and the CURRENT owner invite (null once accepted)
async function replyParts(db, brandId, rid) {
  const [draft, roster] = [await val(db, `restaurants/${rid}/draft`), await val(db, `brand_members/${brandId}`)];
  const oi = isObj(roster) && isObj(roster.owner_invite) ? roster.owner_invite : null;
  const owned = isObj(roster) && isObj(roster.owners) && Object.keys(roster.owners).length > 0;
  return { draft_token: isObj(draft) ? P.draftToken(draft) : null,
    invite: !owned && oi && R.INVITE_ID_RE.test(String(oi.current)) && Number.isSafeInteger(oi.seq) ? { invite_id: oi.current, invite_rev: oi.seq } : null };
}

async function createCore(ctx, a) {
  const { db, fs } = ctx; const { opId, brandId } = a; const key = ctx.audit.key;
  const proof = AUDIT.proofFor(key, ctx.audit.month);
  const errs = inputErrors(a);
  if (errs.length) return refuse(400, errs[0], { errors: errs });
  if (!(await writesEnabled(db))) return refuse(409, 'writes_disabled');   // the owner invite is a roster write: the same switch
  const hash = hashOf(a);
  const prior = await val(db, receiptPath(opId));
  const replay = hasBody(prior);   // whether it is THIS request's op is decided once, by the receipt transaction below
  // a NEW op: the name against the actual brands, before anything is written (the brand's own transaction decides again)
  if (!replay) { const all = await val(db, 'brands'); if (S.brandNameTaken(isObj(all) ? all : {}, brandId, a.name)) return refuse(409, 'name_taken'); }

  // ── the receipt: the op's FIRST durable write, carrying this attempt's proof (create-once, payload-bound)
  let seen = null;
  await db.ref(receiptPath(opId)).transaction((cur) => {
    if (hasBody(cur)) { seen = cur.kind === KIND && cur.payload_hash === hash && cur.brand_id === brandId ? 'replay' : 'op_conflict'; return undefined; }
    if (proof.state(cur) === 'void') { seen = 'audit_voided'; return cur === null ? null : undefined; }
    seen = 'created';
    return proof.stamp({ ...(isObj(cur) ? cur : {}), kind: KIND, brand_id: brandId, payload_hash: hash, at: ctx.now() }, cur, { prior_rev: null, new_rev: 1 });
  });
  if (seen === 'audit_voided') return VOIDED();
  if (seen === 'op_conflict') return refuse(409, 'op_conflict');
  if (seen !== 'created' && seen !== 'replay') { const e = new Error('receipt'); e.code = 'unavailable'; throw e; }
  const fresh = seen === 'created';
  // this attempt committed exactly when ITS proof is on the receipt; an attempt that resumed another's op is recorded `replayed`
  const verdict = () => (fresh ? { committed: true, priorRev: null, newRev: 1 } : { committed: false, code: 'replayed' });
  // Nothing is published here: a brand whose only branch is a draft has no public projection (brands/brand-store.js planPublish
  // refuses it, and the owner CLI publishes after a materialize, never after a create). adminMaterialize publishes the first one.
  const done = async (rid) => ({ status: 200, body: { ok: true, brand_id: brandId, rid, ...(await replyParts(db, brandId, rid)), outcome: 'committed' }, audit: verdict() });
  const rec = fresh ? null : await val(db, receiptPath(opId));
  if (rec && isObj(rec.result) && typeof rec.result.rid === 'string') return done(rec.result.rid);   // finished before: nothing is re-run

  // ── the brand, born OFF with its first draft branch (resumes by its own op-id mapping)
  const r = await S.createBrandWithDraft(db, { brandId, brandName: a.name, input: a.first, opId, callerUid: ctx.uid, now: ctx.now() });
  if (r.ok !== true) {
    if (r.error === 'lease_lost') { const e = new Error('lease_lost'); e.code = 'lease_lost'; throw e; }   // another worker holds the op: an outage here; a retry resumes
    const code = typeof r.error === 'string' && CODE_RE.test(r.error) ? r.error : 'refused';
    if (NO_RESIDUE[code]) {
      // nothing of this op exists: withdraw the receipt and turn every attempt's proof on it into its void, in ONE transaction.
      // NOT only for the attempt that wrote the receipt (Codex #903 P2): a withdrawal that was interrupted leaves the receipt
      // naming an id this op does not own, and the retry — which did not write it — must finish the withdrawal, or every retry
      // would be refused on that id forever. The brand step's answer is the fact either way: nothing of this op is there.
      let withdrawn = false;
      await db.ref(receiptPath(opId)).transaction((cur) => {
        withdrawn = false;
        if (!(hasBody(cur) && cur.kind === KIND && cur.payload_hash === hash && cur.brand_id === brandId && cur.result === undefined)) return cur === null ? null : undefined;
        withdrawn = true;
        const keys = isObj(cur.audit_keys) ? cur.audit_keys : {};
        return { audit_keys: { ...Object.fromEntries(Object.keys(keys).map((k) => [k, 'void'])), ...(fresh ? { [key]: 'void' } : {}) } };
      });
      if (withdrawn) return { ...refuse(409, NO_RESIDUE[code], code === 'id_taken' || code === 'brand_exists' ? { retryable: true } : {}), ...(fresh ? {} : { audit: { committed: false, code: NO_RESIDUE[code] } }) };
    }
    return { ...refuse(409, code, code === 'brand_busy' ? { interrupted: r.interrupted === true } : {}), audit: fresh ? verdict() : { committed: false, code } };   // stopped after its first write: committed, resumable
  }
  const rid = r.rid;
  // ── the empty catalog, under the id this op claimed (already there ⇒ this op's own earlier run: the claim is exclusive)
  await createBrandCatalog(fs, brandId);
  // ── the owner invite: THE current one at revision 1 (already registered ⇒ this op's own earlier run, or a later resend)
  const roster = await val(db, `brand_members/${brandId}`);
  if (!(isObj(roster) && (isObj(roster.owner_invite) || isObj(roster.owners)))) {
    const inv = await I.createOwnerInvite({ db, now: ctx.now, randomToken: ctx.randomToken || defaultToken }, { brandId, email: a.owner.email, name: a.owner.name, expectedSeq: 0 });
    if (inv.ok !== true && inv.code !== 'stale' && inv.code !== 'roster_not_empty') { const e = new Error('owner_invite'); e.code = typeof inv.code === 'string' && CODE_RE.test(inv.code) ? inv.code : 'unavailable'; throw e; }   // an outage: a retry resumes here
  }
  // ── the result: from here a retry answers without re-running a step
  await db.ref(receiptPath(opId)).transaction((cur) => (hasBody(cur) && cur.kind === KIND && cur.payload_hash === hash && cur.result === undefined ? { ...cur, result: { rid } } : (cur === null ? null : undefined)));
  return done(rid);
}

// ── adminResendOwnerInvite / adminMarkOwnerInviteSent ─────────────────────────────────────────────────────────────────────────
const brandArg = (body) => typeof body.brand_id === 'string' && isBrandId(body.brand_id) && RID_RE.test(body.brand_id);
const revArg = (body) => Number.isSafeInteger(body.invite_rev) && body.invite_rev >= 1;
function parseResend(body) {
  if (!exactBody(body, ['brand_id', 'invite_rev'])) return { ok: false };
  if (!brandArg(body)) return { ok: false, field: 'brand_id' };
  if (!revArg(body)) return { ok: false, field: 'invite_rev' };
  return { ok: true, args: { brandId: body.brand_id, rev: body.invite_rev } };
}
function parseSent(body) {
  if (!exactBody(body, ['brand_id', 'invite_rev', 'ok'])) return { ok: false };
  if (!brandArg(body)) return { ok: false, field: 'brand_id' };
  if (!revArg(body)) return { ok: false, field: 'invite_rev' };
  if (typeof body.ok !== 'boolean') return { ok: false, field: 'ok' };
  return { ok: true, args: { brandId: body.brand_id, rev: body.invite_rev, sent: body.ok } };
}
const inviteRefusal = (code) => (code === 'audit_voided' ? VOIDED()
  : code === 'not_found' || code === 'bad_brand' || code === 'brand_invalid' ? refuse(404, 'not_found')
    : code === 'roster_not_empty' || code === 'already_accepted' ? refuse(409, 'already_accepted')
      : code === 'superseded' || code === 'stale' ? refuse(409, 'stale')
        : typeof code === 'string' && code.startsWith('not_reissuable') ? refuse(409, 'invite_in_progress')
          : null);
const outage = (code) => { const e = new Error('owner_invite'); e.code = typeof code === 'string' && CODE_RE.test(code) ? code : 'unavailable'; return e; };

async function resendCore(ctx, { brandId, rev }) {
  if (!(await writesEnabled(ctx.db))) return refuse(409, 'writes_disabled');
  const r = await I.resendOwnerInvite({ db: ctx.db, now: ctx.now, randomToken: ctx.randomToken || defaultToken, proof: AUDIT.proofFor(ctx.audit.key, ctx.audit.month) }, { brandId, expectedSeq: rev });
  if (r.ok !== true) { const out = inviteRefusal(r.code); if (out) return out; throw outage(r.code); }
  return { status: 200, body: { ok: true, brand_id: brandId, invite: { invite_id: r.inviteId, invite_rev: r.invite_rev }, owner: { name: r.name, email: r.email } }, audit: { committed: true, priorRev: rev, newRev: r.invite_rev } };
}
async function sentCore(ctx, { brandId, rev, sent }) {
  if (!(await writesEnabled(ctx.db))) return refuse(409, 'writes_disabled');
  const current = await val(ctx.db, `brand_members/${brandId}/owner_invite/current`);
  if (!R.INVITE_ID_RE.test(String(current))) return refuse(404, 'not_found');
  const r = await R.mutateRoster({ db: ctx.db, now: ctx.now, proof: AUDIT.proofFor(ctx.audit.key, ctx.audit.month) }, brandId, I.PLATFORM, { type: 'mark_owner_invite_sent', inviteId: current, sent, expectedSeq: rev });
  if (r.ok !== true) { const out = inviteRefusal(r.code); if (out) return out; throw outage(r.code); }
  return { status: 200, body: { ok: true, brand_id: brandId, invite_rev: rev + 1 }, audit: { committed: true, priorRev: rev, newRev: rev + 1 } };
}

// ── the audit specs: ids, field NAMES and revision numbers only ───────────────────────────────────────────────────────────────
const invitePresent = async (ctx, { brandId }) => isObj(await val(ctx.db, `brand_members/${brandId}/owner_invite`));
const inviteAudit = { store: 'rtdb', target: async (ctx, { brandId }) => ({ brand_id: brandId }), targetPath: ({ brandId }) => `brand_members/${brandId}`, present: invitePresent,
  summary: ({ rev }) => ({ fields: ['owner_invite'], expected_version: rev }) };
const ENDPOINTS = {
  adminCreateBrand: { name: 'adminCreateBrand', kind: 'write', parse: parseCreate, prepare: prepareCreate, core: createCore,
    audit: { store: 'rtdb', fenceAbsent: true, target: async (ctx, { brandId }) => ({ brand_id: brandId }), targetPath: ({ opId }) => receiptPath(opId),
      summary: () => ({ fields: ['first_branch', 'name', 'owner'] }) } },
  adminResendOwnerInvite: { name: 'adminResendOwnerInvite', kind: 'write', parse: parseResend, core: resendCore, audit: inviteAudit },
  adminMarkOwnerInviteSent: { name: 'adminMarkOwnerInviteSent', kind: 'write', parse: parseSent, core: sentCore, audit: inviteAudit },
};

module.exports = { ENDPOINTS, hashOf };
