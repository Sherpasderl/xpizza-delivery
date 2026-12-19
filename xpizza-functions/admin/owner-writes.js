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
//           brand meanwhile) | writes_disabled | brand_busy { interrupted } | …
//           After name_taken / allocation_lost from the brand step the op id is SPENT (its receipt stays): `retryable: true`
//           means «retry as a NEW op_id» — the same op_id keeps answering the refusal, another request under it is op_conflict.
//       503 audit_voided, retryable · 503 unavailable
//     The brand id is ALLOCATED from the name (branches/rid-alloc.js brandIdCandidates: the slug, then _2 … _999) by the wrapper's
//     read-only prepare step — the first candidate no brand or branch holds; a retry of the same op keeps the id its receipt names.
//     `invite.invite_id` appears in THIS response only (the admin's portal builds the sign-in link and sends the email itself, as
//     the team screen does); it is never stored outside the invite node and the roster pointer. null once the owner has accepted.
//   adminResendOwnerInvite({ brand_id, invite_rev, email? })
//     → 200 { ok, brand_id, invite: { invite_id, invite_rev }, owner: { name, email } }   (the email in this response only)
//       404 not_found · 409 stale | already_accepted | invite_in_progress · 400 { field: 'email' } (an address creation would refuse)
//     `email` (optional, «Corregir correo»): the new invite goes to THIS address — same validation as creation, same revision
//     check; the old link and the old address stop granting in the same roster write. Absent ⇒ exactly a plain resend.
//   adminMarkOwnerInviteSent({ brand_id, invite_rev, ok })
//     → 200 { ok, brand_id, invite_rev } · 404 not_found · 409 stale | already_accepted
//   outcome = 'committed' — a create publishes nothing (a draft-only brand has no public projection; adminMaterialize publishes).
//
// AUDIT. Create: the proof is written by the transaction that creates the receipt — the op's FIRST durable write, on
// admin_ops/{op_id} (it may not exist yet: fence_absent). The receipt is NEVER deleted: from there the op only moves forward, or
// keeps answering its refusal. At most ONE proof on a receipt is live (`proof_key`): an attempt that is definitively refused
// replaces its own proof by its void (body kept), and the attempt that writes the result stamps its own when none is live — both
// transactions on the receipt, so exactly one wins. A proof the SWEEP settled (it marks it `settled`, in its own transaction on
// the receipt: mark_settled) is never voided or replaced, and an attempt the sweep voided writes nothing (Codex #908). Resend / sent-mark: the proof is stamped by the roster transaction itself,
// with the invite revision before and after.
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
const { OWNER_EMAIL_FIELD } = require('./change-kinds');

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
// the DEFINITIVE refusals of the brand step (branch-store's «definitive refusal»: nothing of this attempt is left), and their admin
// codes. After one the op id is SPENT: the receipt stays, and `retryable: true` means «send it again as a NEW op».
const DEFINITIVE = { id_retired: 'id_retired', brand_name_taken: 'name_taken', id_taken: 'allocation_lost', brand_exists: 'allocation_lost', claims_not_seeded: 'claims_not_seeded', rid_exhausted: 'rid_exhausted', brand_invalid: 'brand_invalid' };

// what the reply needs, read at reply time: the draft's token (null once materialized) and the CURRENT owner invite (null once accepted)
async function replyParts(db, brandId, rid) {
  const [draft, roster] = [await val(db, `restaurants/${rid}/draft`), await val(db, `brand_members/${brandId}`)];
  const oi = isObj(roster) && isObj(roster.owner_invite) ? roster.owner_invite : null;
  const owned = isObj(roster) && isObj(roster.owners) && Object.keys(roster.owners).length > 0;
  return { draft_token: isObj(draft) ? P.draftToken(draft) : null,
    invite: !owned && oi && R.INVITE_ID_RE.test(String(oi.current)) && Number.isSafeInteger(oi.seq) ? { invite_id: oi.current, invite_rev: oi.seq } : null };
}

// THE FORWARD STEP (Codex #906, advisor 12-15). The brand step answers `brand_exists` for a create whose brand has GROWN since
// (a second location, an opened brand): its own replay only recognises the brand it left — one staged draft. That op is not
// refused: when THIS op holds the brand's id claim, its op-id mapping names a rid, and that rid is this brand's branch (still this
// op's draft, or materialized), the brand step is DONE — the create finishes forward from there. → the rid, or null
async function ownBrandRid(db, brandId, opId) {
  if (!(await CLAIMS.ownsClaim(db, brandId, { kind: 'brand', brand_id: brandId, op_id: opId }))) return null;
  const rid = await val(db, `branch_op_ids/${brandId}/${opId}/rid`);
  if (typeof rid !== 'string' || !RID_RE.test(rid)) return null;
  const [identity, draft] = [await val(db, `restaurants/${rid}/identity`), await val(db, `restaurants/${rid}/draft`)];
  if (isObj(identity)) return identity.brand_id === brandId ? rid : null;
  return isObj(draft) && draft.op_id === opId && draft.brand_id === brandId ? rid : null;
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

  // ── the receipt: the op's FIRST durable write, carrying this attempt's proof (create-once, payload-bound). It is NEVER deleted
  // (Codex #906, advisor 12-15): from here the op only moves forward, or keeps answering its refusal. `proof_key` names the ONE
  // attempt whose proof on this receipt is live — at most one, ever (see the two transactions below).
  let seen = null;
  await db.ref(receiptPath(opId)).transaction((cur) => {
    if (proof.state(cur) === 'void') { seen = 'audit_voided'; return cur === null ? null : undefined; }   // FIRST, in every receipt transaction: a voided attempt writes nothing
    if (hasBody(cur)) { seen = cur.kind === KIND && cur.payload_hash === hash && cur.brand_id === brandId ? 'replay' : 'op_conflict'; return undefined; }
    seen = 'created';
    return proof.stamp({ ...(isObj(cur) ? cur : {}), kind: KIND, brand_id: brandId, payload_hash: hash, at: ctx.now(), proof_key: key }, cur, { prior_rev: null, new_rev: 1 });
  });
  if (seen === 'audit_voided') return VOIDED();
  if (seen === 'op_conflict') return refuse(409, 'op_conflict');
  if (seen !== 'created' && seen !== 'replay') { const e = new Error('receipt'); e.code = 'unavailable'; throw e; }
  const fresh = seen === 'created';
  const mine = (cur) => hasBody(cur) && cur.kind === KIND && cur.payload_hash === hash && cur.brand_id === brandId;
  // this attempt committed exactly when ITS proof is live on the receipt; an attempt that resumed another's op is recorded `replayed`
  const verdict = (node) => (AUDIT.proved(node, key) ? { committed: true, priorRev: null, newRev: 1 } : { committed: false, code: 'replayed' });
  // Nothing is published here: a brand whose only branch is a draft has no public projection (brands/brand-store.js planPublish
  // refuses it, and the owner CLI publishes after a materialize, never after a create). adminMaterialize publishes the first one.
  const done = async (rid, node) => ({ status: 200, body: { ok: true, brand_id: brandId, rid, ...(await replyParts(db, brandId, rid)), outcome: 'committed' }, audit: verdict(node) });
  const rec = fresh ? null : await val(db, receiptPath(opId));
  // B13 S5b: this op's brand was DELETED since (branch-store.js delete_brand marks its create receipt) — its ids are retired, nothing is
  // recreated and nothing of it is answered again
  if (rec && rec.superseded_by_delete === true) return refuse(409, 'id_retired');
  if (rec && isObj(rec.result) && typeof rec.result.rid === 'string') return done(rec.result.rid, rec);   // finished before: nothing is re-run

  // ── the brand, born OFF with its first draft branch (resumes by its own op-id mapping)
  const r = await S.createBrandWithDraft(db, { brandId, brandName: a.name, input: a.first, opId, callerUid: ctx.uid, now: ctx.now() });
  let rid = r.ok === true ? r.rid : null;
  if (r.ok !== true) {
    if (r.error === 'lease_lost') { const e = new Error('lease_lost'); e.code = 'lease_lost'; throw e; }   // another worker holds the op: an outage here; a retry resumes
    const code = typeof r.error === 'string' && CODE_RE.test(r.error) ? r.error : 'refused';
    if (code === 'brand_exists') rid = await ownBrandRid(db, brandId, opId);   // the forward step: this op's brand, grown since
    if (rid === null && DEFINITIVE[code]) {
      // A definitive refusal: the receipt STAYS (the op id is spent — the screen starts a new op), and this attempt's proof on it
      // is replaced by its void, so the attempt is audited refused wherever it is settled. ONE transaction on the receipt, only
      // while the op has no result: an attempt of this op that completes meanwhile writes its result in a transaction on this same
      // node, so exactly one of the two wins — a result first ⇒ the proof stays (the create IS committed); the void first ⇒ the
      // completing attempt finds no live proof and stamps its own. And never a proof the SWEEP has settled (Codex #908 P2-1): the
      // sweep marks the proof it read as committed, in its own transaction on this node — a settled proof stays, the attempt is
      // recorded committed (the sweep's record stands), and a later attempt of the op that completes does so under that proof.
      const v = await db.ref(receiptPath(opId)).transaction((cur) => {
        const live = mine(cur) && cur.result === undefined && cur.proof_key === key ? AUDIT.proved(cur, key) : null;
        if (!live || live.settled === true) return cur === null ? null : undefined;
        const next = { ...cur, audit_keys: { ...cur.audit_keys, [key]: 'void' } }; delete next.proof_key;
        return next;
      });
      const after = v.snapshot.val();
      return { ...refuse(409, DEFINITIVE[code], code === 'id_taken' || code === 'brand_exists' ? { retryable: true } : {}), audit: AUDIT.proved(after, key) ? verdict(after) : { committed: false, code: DEFINITIVE[code] } };
    }
    if (rid === null) return { ...refuse(409, code, code === 'brand_busy' ? { interrupted: r.interrupted === true } : {}), audit: fresh ? verdict(await val(db, receiptPath(opId))) : { committed: false, code } };   // stopped after its first write: committed, resumable
  }
  // ── the empty catalog, under the id this op claimed (already there ⇒ this op's own earlier run: the claim is exclusive)
  await createBrandCatalog(fs, brandId);
  // ── the owner invite: THE current one at revision 1 (already registered ⇒ this op's own earlier run, or a later resend)
  const roster = await val(db, `brand_members/${brandId}`);
  if (!(isObj(roster) && (isObj(roster.owner_invite) || isObj(roster.owners)))) {
    const inv = await I.createOwnerInvite({ db, now: ctx.now, randomToken: ctx.randomToken || defaultToken }, { brandId, email: a.owner.email, name: a.owner.name, expectedSeq: 0 });
    if (inv.ok !== true && inv.code !== 'stale' && inv.code !== 'roster_not_empty') { const e = new Error('owner_invite'); e.code = typeof inv.code === 'string' && CODE_RE.test(inv.code) ? inv.code : 'unavailable'; throw e; }   // an outage: a retry resumes here
  }
  // ── the result: from here a retry answers without re-running a step. A result is only ever written under a LIVE proof: the
  // creator's (still on the receipt), or — when that one was voided by its own refusal — this attempt's, stamped here. An attempt
  // the sweep voided cannot stamp: it writes nothing and answers audit_voided (the retry is a new attempt).
  let voidedHere = false;
  const w = await db.ref(receiptPath(opId)).transaction((cur) => {
    voidedHere = false;
    if (!mine(cur)) return cur === null ? null : undefined;
    if (proof.state(cur) === 'void') { voidedHere = true; return undefined; }   // FIRST (Codex #908 P2-2): voided by the sweep ⇒ nothing written, audit_voided
    if (cur.result !== undefined) return undefined;
    if (typeof cur.proof_key === 'string') return { ...cur, result: { rid } };
    return proof.stamp({ ...cur, result: { rid }, proof_key: key }, cur, { prior_rev: null, new_rev: 1 });
  });
  if (voidedHere) return VOIDED();
  return done(rid, w.snapshot.val());
}

// ── adminResendOwnerInvite / adminMarkOwnerInviteSent ─────────────────────────────────────────────────────────────────────────
const brandArg = (body) => typeof body.brand_id === 'string' && isBrandId(body.brand_id) && RID_RE.test(body.brand_id);
const revArg = (body) => Number.isSafeInteger(body.invite_rev) && body.invite_rev >= 1;
function parseResend(body) {
  if (!exactBody(body, ['brand_id', 'invite_rev'], ['email'])) return { ok: false };
  if (!brandArg(body)) return { ok: false, field: 'brand_id' };
  if (!revArg(body)) return { ok: false, field: 'invite_rev' };
  if (!Object.prototype.hasOwnProperty.call(body, 'email')) return { ok: true, args: { brandId: body.brand_id, rev: body.invite_rev } };
  if (typeof body.email !== 'string' || I.ownerInputErrors({ name: 'x', email: body.email }).includes('bad_email')) return { ok: false, field: 'email' };   // creation's own check
  return { ok: true, args: { brandId: body.brand_id, rev: body.invite_rev, email: body.email } };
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

async function resendCore(ctx, { brandId, rev, email }) {
  if (!(await writesEnabled(ctx.db))) return refuse(409, 'writes_disabled');
  const r = await I.resendOwnerInvite({ db: ctx.db, now: ctx.now, randomToken: ctx.randomToken || defaultToken, proof: AUDIT.proofFor(ctx.audit.key, ctx.audit.month) }, { brandId, expectedSeq: rev, ...(email !== undefined ? { email } : {}) });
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
  summary: ({ rev, email }) => ({ fields: email !== undefined ? [OWNER_EMAIL_FIELD, 'owner_invite'] : ['owner_invite'], expected_version: rev }) };   // the field NAME only, never the address
const ENDPOINTS = {
  adminCreateBrand: { name: 'adminCreateBrand', kind: 'write', parse: parseCreate, prepare: prepareCreate, core: createCore,
    audit: { store: 'rtdb', fenceAbsent: true, markSettled: true, target: async (ctx, { brandId }) => ({ brand_id: brandId }), targetPath: ({ opId }) => receiptPath(opId),
      summary: () => ({ fields: ['first_branch', 'name', 'owner'] }) } },
  adminResendOwnerInvite: { name: 'adminResendOwnerInvite', kind: 'write', parse: parseResend, core: resendCore, audit: inviteAudit },
  adminMarkOwnerInviteSent: { name: 'adminMarkOwnerInviteSent', kind: 'write', parse: parseSent, core: sentCore, audit: inviteAudit },
};

module.exports = { ENDPOINTS, hashOf };
