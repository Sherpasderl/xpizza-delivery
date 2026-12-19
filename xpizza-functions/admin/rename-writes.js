'use strict';
// G6 S3 (PLAN-5f-G6-B13-admin-cores r0 §1 D-9, r1 §8, r3 §1) — the Sherpa-admin RENAME: a lifecycle op under the brand lock, over
// the shared writer (branches/branch-store.js renameBranch); never a field edit.
//
//   adminRename({ kind, id, name, expected, op_id })       op_id = the CLIENT's id for this request
//     kind 'branch': id = the rid · expected = the identity version the screen read · name ≤ 60
//       → 200 { ok, kind, id, version, outcome }                    409 … | stale_branch
//     kind 'brand':  id = the brand id · expected = the brand's generation the screen read · name ≤ 80
//       → 200 { ok, kind, id, generation, outcome }                 409 … | stale | brand_invalid |
//         membership_conflict (a listed branch identity does not resolve to this brand: refused before any write)
//     both: 404 not_found (no materialized branch / no brand at that id — answered BEFORE any attempt is recorded)
//           409 name_taken | noop | op_conflict (the same op_id with another request, kind or target) | brand_busy { interrupted } |
//               (name_taken: an ACTUAL branch of the brand / another brand carries the name — nothing else records a name)
//           503 audit_voided, retryable · 503 unavailable
//   A retry with the SAME op_id and request after a lost reply answers 200 with the same version / generation (the retained
//   receipt, admin_ops/{op_id}) — never stale.
//   A brand rename also rewrites `name` on every branch identity of the brand (each version + 1, stamped brand_name_gen = the brand
//   generation the name came from — the fence that keeps an older rename's late worker out): a screen holding an older
//   identity version refetches.
//   outcome = 'committed' | 'committed_publication_deferred' (the brand's public projection is republished after the commit; deferred
//   = the rename stands and the existing stale-projection alert + resync complete it).
//
// AUDIT: the proof is written by the writer's own transaction on the op's audit target (a branch: its identity; a brand: the
// brand record). An attempt is `committed` exactly
// when its proof is there; a replay that changed nothing is recorded refused:replayed. Names never enter the audit: ids, the field
// name and version numbers only.
// Past orders keep the name they were placed under: no order document is read or written here.
const S = require('../branches/branch-store');
const P = require('../branches/branch-ops');
const AUDIT = require('./audit');
const { publishAfterCommit } = require('../portal/projection-publish');
const { RID_RE } = require('../platform-config/source');
const { isBrandId } = require('../brands/brand-model');
const { exactBody } = require('./endpoint');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const OP_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const CODE_RE = /^[a-z][a-z0-9_]{0,59}$/;
const DRAFT_TOKEN_RE = /^d\.[A-Za-z0-9_.-]{1,200}$/;   // as adminMaterialize's draft_token
const val = async (db, path) => (await db.ref(path).once('value')).val();
const refuse = (status, code, extra = {}) => ({ status, body: { error: code, ...extra }, audit: { committed: false, code } });
const VOIDED = () => ({ status: 503, body: { error: 'audit_voided', retryable: true }, audit: { committed: false, code: 'audit_voided' } });
const outcomeOf = (published) => (published === 'deferred' ? 'committed_publication_deferred' : 'committed');

function parseRename(body) {
  if (!exactBody(body, ['kind', 'id', 'name', 'expected', 'op_id'])) return { ok: false };
  if (body.kind !== 'branch' && body.kind !== 'brand') return { ok: false, field: 'kind' };
  const brand = body.kind === 'brand';
  if (typeof body.id !== 'string' || !(brand ? isBrandId(body.id) && RID_RE.test(body.id) : RID_RE.test(body.id))) return { ok: false, field: 'id' };
  if (!(brand ? S.validBrandName(body.name) : P.isBranchName(body.name))) return { ok: false, field: 'name' };
  const token = !brand && typeof body.expected === 'string';   // G6-b: a DRAFT branch is named by its draft token (adminGetBrand's draft_token)
  if (token ? !DRAFT_TOKEN_RE.test(body.expected) : (!Number.isSafeInteger(body.expected) || body.expected < (brand ? 0 : 1))) return { ok: false, field: 'expected' };
  if (typeof body.op_id !== 'string' || !OP_ID_RE.test(body.op_id)) return { ok: false, field: 'op_id' };
  return { ok: true, args: { kind: body.kind, id: body.id, name: body.name, expected: body.expected, opId: body.op_id } };
}

// where each kind's proof lives, and what the writer is
const KINDS = {
  branch: { path: (id) => `restaurants/${id}/identity`, exists: async (db, id) => Number.isSafeInteger(await val(db, `restaurants/${id}/identity/version`)) || isObj(await val(db, `restaurants/${id}/draft`)),   // a materialized branch or a draft (G6-b)
    run: (ctx, a, proof) => S.renameBranch(ctx.db, { rid: a.id, name: a.name, expectedVersion: a.expected, opId: a.opId, now: ctx.now(), proof }),
    brandOf: (db, id) => S.brandOfRid(db, id), rev: (r) => ({ version: r.version }), field: 'location_name' },
  // G6-b — a DRAFT branch: the proof sits beside the draft (restaurants/{rid}/audit_keys — the target adminMaterialize uses)
  draft: { path: (id) => `restaurants/${id}`, exists: async (db, id) => KINDS.branch.exists(db, id),
    run: (ctx, a, proof) => S.renameDraft(ctx.db, { rid: a.id, name: a.name, token: a.expected, opId: a.opId, now: ctx.now(), proof }),
    brandOf: (db, id) => S.brandOfRid(db, id), rev: (r) => ({ draft_token: r.draft_token }), field: 'location_name' },
  brand: { path: (id) => `brands/${id}`, exists: async (db, id) => typeof (await val(db, `brands/${id}/name`)) === 'string',
    run: (ctx, a, proof) => S.renameBrand(ctx.db, { brandId: a.id, name: a.name, expectedGen: a.expected, opId: a.opId, now: ctx.now(), proof }),
    brandOf: async (db, id) => id, rev: (r) => ({ generation: r.generation }), field: 'name' },
};

const kindOf = ({ kind, expected }) => (kind === 'branch' && typeof expected === 'string' ? KINDS.draft : KINDS[kind]);
// Codex #823 P2 — this exact request already completed (its receipt holds the outcome): it is answered from the receipt, so it
// is «present» whatever happened to its target since (a draft deleted after its rename).
const completed = (db, a) => (kindOf(a) === KINDS.draft ? S.completedRename(db, 'rename_draft', { rid: a.id, name: a.name, token: a.expected, opId: a.opId })
  : a.kind === 'brand' ? S.completedRename(db, 'rename_brand', { brandId: a.id, name: a.name, expectedGen: a.expected, opId: a.opId })
    : S.completedRename(db, 'rename_branch', { rid: a.id, name: a.name, expectedVersion: a.expected, opId: a.opId }));

async function renameCore(ctx, args) {
  const { kind, id } = args; const K = kindOf(args);
  const key = ctx.audit.key;
  const r = await K.run(ctx, args, AUDIT.proofFor(key, ctx.audit.month));
  // the attempt committed exactly when its proof is on the target (read AFTER the writer returned: this attempt is over)
  const stored = await val(ctx.db, `${K.path(id)}/audit_keys/${key}`);   // one leaf
  const audit = isObj(stored) ? { committed: true, priorRev: stored.prior_rev, newRev: stored.new_rev } : null;
  if (r.ok !== true) {
    if (r.error === 'lease_lost') { const e = new Error('lease_lost'); e.code = 'lease_lost'; throw e; }   // another worker holds the op: an outage here; the sweep settles this attempt from the proof
    if (r.error === 'audit_voided') return VOIDED();
    if (r.error === 'not_a_branch' && isObj(await val(ctx.db, `restaurants/${id}/draft`))) return refuse(409, 'stale_branch');   // G6-b: an identity version on a rid that is a DRAFT — the screen is stale
    if (r.error === 'not_a_branch' || r.error === 'not_a_draft' || r.error === 'brand_not_found') return refuse(404, 'not_found');
    const code = typeof r.error === 'string' && CODE_RE.test(r.error) ? r.error : 'refused';
    const out = refuse(409, code, code === 'brand_busy' ? { interrupted: r.interrupted === true } : {});
    return audit ? { ...out, audit } : out;   // stopped after its first write: committed, resumable
  }
  const brandId = await K.brandOf(ctx.db, id);
  const published = K === KINDS.draft ? 'published' : (brandId ? await publishAfterCommit({ db: ctx.db, now: ctx.now }, brandId, kind === 'branch' ? id : undefined) : 'deferred');   // a draft is not in the projection: nothing to publish
  return { status: 200, body: { ok: true, kind, id, ...K.rev(r), outcome: outcomeOf(published) }, audit: audit || { committed: false, code: 'replayed' } };
}

async function target(ctx, { kind, id }) {
  if (kind === 'brand') return { brand_id: id };
  const b = await S.brandOfRid(ctx.db, id); return b && RID_RE.test(b) ? { rid: id, brand_id: b } : { rid: id };
}

const ENDPOINTS = {
  adminRename: { name: 'adminRename', kind: 'write', parse: parseRename, core: renameCore,
    audit: { store: 'rtdb', target, targetPath: (a) => kindOf(a).path(a.id),
      present: async (ctx, a) => (await completed(ctx.db, a)) !== null || kindOf(a).exists(ctx.db, a.id),
      summary: (a) => ({ fields: [kindOf(a).field], ...(typeof a.expected === 'string' ? {} : { expected_version: a.expected }) }) } },
};

module.exports = { ENDPOINTS };
