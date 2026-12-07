'use strict';
// G6 S3 (PLAN-5f-G6-B13-admin-cores r0 §1 D-9, r1 §8, r3 §1) — the Sherpa-admin RENAME: a lifecycle op under the brand lock, over
// the shared writer (branches/branch-store.js renameBranch); never a field edit.
//
//   adminRename({ kind, id, name, expected, op_id })       op_id = the CLIENT's id for this request
//     kind 'branch': id = the rid · expected = the identity version the screen read · name ≤ 60
//       → 200 { ok, kind, id, version, outcome }                    409 … | stale_branch
//     kind 'brand':  id = the brand id · expected = the brand's generation the screen read · name ≤ 80
//       → 200 { ok, kind, id, generation, outcome }                 409 … | stale | names_not_seeded (the owner's one-time
//         NAME seed has not run: until then a «free» name proves nothing — a BRANCH rename answers it too) | brand_invalid |
//         membership_conflict (a listed branch identity does not resolve to this brand: refused before any write)
//     both: 404 not_found (no materialized branch / no brand at that id — answered BEFORE any attempt is recorded)
//           409 name_taken | noop | op_conflict (the same op_id with another request, kind or target) | brand_busy { interrupted } |
//               names_not_seeded | reservation_lost (an interrupted rename whose own name reservation is gone: it is ended, nothing
//               renamed — send the rename again)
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
  if (!Number.isSafeInteger(body.expected) || body.expected < (brand ? 0 : 1)) return { ok: false, field: 'expected' };
  if (typeof body.op_id !== 'string' || !OP_ID_RE.test(body.op_id)) return { ok: false, field: 'op_id' };
  return { ok: true, args: { kind: body.kind, id: body.id, name: body.name, expected: body.expected, opId: body.op_id } };
}

// where each kind's proof lives, and what the writer is
const KINDS = {
  branch: { path: (id) => `restaurants/${id}/identity`, exists: async (db, id) => Number.isSafeInteger(await val(db, `restaurants/${id}/identity/version`)),
    run: (ctx, a, proof) => S.renameBranch(ctx.db, { rid: a.id, name: a.name, expectedVersion: a.expected, opId: a.opId, now: ctx.now(), proof }),
    brandOf: (db, id) => S.brandOfRid(db, id), rev: (r) => ({ version: r.version }), field: 'location_name' },
  brand: { path: (id) => `brands/${id}`, exists: async (db, id) => typeof (await val(db, `brands/${id}/name`)) === 'string',
    run: (ctx, a, proof) => S.renameBrand(ctx.db, { brandId: a.id, name: a.name, expectedGen: a.expected, opId: a.opId, now: ctx.now(), proof }),
    brandOf: async (db, id) => id, rev: (r) => ({ generation: r.generation }), field: 'name' },
};

async function renameCore(ctx, args) {
  const { kind, id } = args; const K = KINDS[kind];
  const key = ctx.audit.key;
  const r = await K.run(ctx, args, AUDIT.proofFor(key, ctx.audit.month));
  // the attempt committed exactly when its proof is on the target (read AFTER the writer returned: this attempt is over)
  const stored = await val(ctx.db, `${K.path(id)}/audit_keys/${key}`);   // one leaf
  const audit = isObj(stored) ? { committed: true, priorRev: stored.prior_rev, newRev: stored.new_rev } : null;
  if (r.ok !== true) {
    if (r.error === 'lease_lost') { const e = new Error('lease_lost'); e.code = 'lease_lost'; throw e; }   // another worker holds the op: an outage here; the sweep settles this attempt from the proof
    if (r.error === 'audit_voided') return VOIDED();
    if (r.error === 'not_a_branch' || r.error === 'brand_not_found') return refuse(404, 'not_found');
    const code = typeof r.error === 'string' && CODE_RE.test(r.error) ? r.error : 'refused';
    const out = refuse(409, code, code === 'brand_busy' ? { interrupted: r.interrupted === true } : {});
    return audit ? { ...out, audit } : out;   // stopped after its first write: committed, resumable
  }
  const brandId = await K.brandOf(ctx.db, id);
  const published = brandId ? await publishAfterCommit({ db: ctx.db, now: ctx.now }, brandId, kind === 'branch' ? id : undefined) : 'deferred';
  return { status: 200, body: { ok: true, kind, id, ...K.rev(r), outcome: outcomeOf(published) }, audit: audit || { committed: false, code: 'replayed' } };
}

async function target(ctx, { kind, id }) {
  if (kind === 'brand') return { brand_id: id };
  const b = await S.brandOfRid(ctx.db, id); return b && RID_RE.test(b) ? { rid: id, brand_id: b } : { rid: id };
}

const ENDPOINTS = {
  adminRename: { name: 'adminRename', kind: 'write', parse: parseRename, core: renameCore,
    audit: { store: 'rtdb', target, targetPath: ({ kind, id }) => KINDS[kind].path(id),
      present: (ctx, { kind, id }) => KINDS[kind].exists(ctx.db, id),
      summary: ({ kind, expected }) => ({ fields: [KINDS[kind].field], expected_version: expected }) } },
};

module.exports = { ENDPOINTS };
