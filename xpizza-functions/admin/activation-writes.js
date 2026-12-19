'use strict';
// G6 S5a (PLAN-5f-G6-B13-admin-cores r0 D-6 D-7, r1 §4 §5 §8 §9, r2 §3, r3 §1; PLAN-5f-B13-S5-build-order §8) — the Sherpa-admin
// READINESS preview and the brand's ACTIVATION / DEACTIVATION, over the SAME writers the owner CLI runs (branches/branch-store.js)
// and the ONE evaluator (branches/readiness.js): the preview and the commit cannot disagree about what «ready» means.
//
//   adminGetReadiness({ brand_id, open, expected_generation })       read-only: what an activation opening exactly `open` would find
//     → 200 { generation, ready, branches: [{ rid, items: [{ key, ok, fix_hint? }] }], closes: [rid],
//             closing: [{ rid, key: 'closing', ok, fix_hint? }] }
//       branches = the branches that would be OPEN (items in readiness KEYS order); closes = the branches the commit would CLOSE
//       (open today, not in `open`), each with its `closing` item (unmet: it holds an order that is not terminal)
//     → 404 not_found | 409 stale | open_required { rid? } | not_staged { rids } | brand_already_on | legacy_cutover_is_o3
//   adminActivateBrand({ brand_id, open, expected_generation })      off → on, opening EXACTLY `open`
//     → 200 { ok, brand_id, generation, opened, closed, outcome }
//     → 409 not_ready { branches?, closing?, closed? } — the evaluator re-run by the writer under the brand lock
//       409 stale | open_required { rid? } | not_staged { rids } | brand_already_on | legacy_cutover_is_o3 | brand_busy { interrupted } |
//           stale_branch { rid, closed? } | stale_brand { closed? } | identity_invalid | brand_invalid
//       (`closed` = branches this attempt had already closed when it stopped: the brand is still OFF and they stay closed)
//     → 503 pricing_meta_not_live, retryable (the pricing gate, as every activation)
//   adminDeactivateBrand({ brand_id, expected_generation })          on → off; its branches keep their own state
//     → 200 { ok, brand_id, generation, outcome } | 409 stale | not_on | stale_brand | brand_invalid | brand_busy { interrupted }
//   both writes: 404 not_found (answered BEFORE any attempt is recorded) · 503 audit_voided, retryable · 503 unavailable
//   outcome = 'committed' | 'committed_publication_deferred' (the brand's public projection is republished after the commit;
//   deferred = the change stands and the existing stale-projection alert + resync complete it).
//
// ROUTING before G1: the address router's check does not exist yet, so the deployed endpoints pass NO routing reader and a brand
// that was never on answers `routing_not_ready` (no half gate). `ctx.routingReader` is the seam G1 fills.
// AUDIT: the proof is written by the writer's own transaction on the op's FIRST durable write — the first branch the activation
// closes (its identity), else the brand record; the brand record for a deactivation. `prepare` reads which one (read-only) so the
// attempt's row names it; a plan under the lock that would write elsewhere first is refused `stale`, nothing written.
// Ids, field names and numbers only ever enter the audit.
const S = require('../branches/branch-store');
const AUDIT = require('./audit');
const { activationReaders } = require('../branches/activation-readers');
const { publishAfterCommit } = require('../portal/projection-publish');
const { RID_RE } = require('../platform-config/source');
const { isBrandId } = require('../brands/brand-model');
const { exactBody, reply } = require('./endpoint');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const CODE_RE = /^[a-z][a-z0-9_]{0,59}$/;
const MAX_OPEN = 100;
const val = async (db, path) => (await db.ref(path).once('value')).val();
const refuse = (status, code, extra = {}) => ({ status, body: { error: code, ...extra }, audit: { committed: false, code } });
const VOIDED = () => ({ status: 503, body: { error: 'audit_voided', retryable: true }, audit: { committed: false, code: 'audit_voided' } });
const outcomeOf = (published) => (published === 'deferred' ? 'committed_publication_deferred' : 'committed');
const readersOf = (ctx, brandId) => ({ ...activationReaders(ctx.db, brandId, ctx.fs), ...(typeof ctx.routingReader === 'function' ? { routing: ctx.routingReader } : {}) });
// what a refusal may carry, by name (never the writer's whole answer)
const EXTRA = ['branches', 'closing', 'closed', 'rid', 'rids'];
const extraOf = (r) => Object.fromEntries(EXTRA.filter((k) => r[k] !== undefined).map((k) => [k, r[k]]));

const brandOk = (b) => typeof b === 'string' && isBrandId(b) && RID_RE.test(b);
const genOk = (g) => Number.isSafeInteger(g) && g >= 0;
const openOk = (o) => Array.isArray(o) && o.length <= MAX_OPEN && o.every((r) => typeof r === 'string' && RID_RE.test(r));
function parseOpen(body) {
  if (!exactBody(body, ['brand_id', 'open', 'expected_generation'])) return { ok: false };
  if (!brandOk(body.brand_id)) return { ok: false, field: 'brand_id' };
  if (!openOk(body.open)) return { ok: false, field: 'open' };
  if (!genOk(body.expected_generation)) return { ok: false, field: 'expected_generation' };
  return { ok: true, args: { brandId: body.brand_id, open: body.open, expectedGen: body.expected_generation } };
}
function parseDeactivate(body) {
  if (!exactBody(body, ['brand_id', 'expected_generation'])) return { ok: false };
  if (!brandOk(body.brand_id)) return { ok: false, field: 'brand_id' };
  if (!genOk(body.expected_generation)) return { ok: false, field: 'expected_generation' };
  return { ok: true, args: { brandId: body.brand_id, expectedGen: body.expected_generation } };
}

// ── adminGetReadiness ───────────────────────────────────────────────────────────────────────────────────────────────────────
async function readinessCore(ctx, { brandId, open, expectedGen }) {
  const r = await S.readinessPreview(ctx.db, { brandId, open, now: ctx.now(), readers: readersOf(ctx, brandId) });
  if (!r.ok) return r.error === 'brand_not_found' ? reply(404, { error: 'not_found' }) : reply(409, { error: r.error, ...extraOf(r.extra || {}) });
  if (r.generation !== expectedGen) return reply(409, { error: 'stale' });
  return reply(200, { generation: r.generation, ready: r.ready, branches: r.branches, closes: r.closes, closing: r.closing });
}

// the attempt committed exactly when its proof is on its first target (read AFTER the writer returned: this attempt is over)
async function proofAt(ctx, path) {
  const stored = await val(ctx.db, `${path}/audit_keys/${ctx.audit.key}`);   // one leaf
  return isObj(stored) ? { committed: true, priorRev: stored.prior_rev, newRev: stored.new_rev } : null;
}
function refusalOf(r, audit) {
  if (r.error === 'lease_lost') { const e = new Error('lease_lost'); e.code = 'lease_lost'; throw e; }   // another worker holds the op: an outage here; the sweep settles this attempt from the proof
  if (r.error === 'audit_voided') return VOIDED();
  if (r.error === 'brand_not_found') return refuse(404, 'not_found');
  const code = typeof r.error === 'string' && CODE_RE.test(r.error) ? r.error : 'refused';
  const out = code === 'pricing_meta_not_live' ? refuse(503, code, { retryable: true })
    : refuse(409, code, code === 'brand_busy' ? { interrupted: r.interrupted === true } : extraOf(r));
  return audit ? { ...out, audit } : out;   // stopped after its first write: committed (what it closed stays closed)
}

// ── adminActivateBrand ──────────────────────────────────────────────────────────────────────────────────────────────────────
async function activateCore(ctx, { brandId, open, expectedGen, targetPath }) {
  const r = await S.activateBrand(ctx.db, { brandId, open, expectedGen, now: ctx.now(), readers: readersOf(ctx, brandId), proof: AUDIT.proofFor(ctx.audit.key, ctx.audit.month), proofTarget: targetPath });
  const audit = await proofAt(ctx, targetPath);
  if (r.ok !== true) return refusalOf(r, audit);
  const published = await publishAfterCommit({ db: ctx.db, now: ctx.now }, brandId);
  return { status: 200, body: { ok: true, brand_id: brandId, generation: expectedGen + 1, opened: r.opened, closed: r.closed || [], outcome: outcomeOf(published) }, audit: audit || { committed: false, code: 'replayed' } };
}

// ── adminDeactivateBrand ────────────────────────────────────────────────────────────────────────────────────────────────────
async function deactivateCore(ctx, { brandId, expectedGen }) {
  const r = await S.deactivateBrand(ctx.db, { brandId, expectedGen, now: ctx.now(), proof: AUDIT.proofFor(ctx.audit.key, ctx.audit.month) });
  const audit = await proofAt(ctx, `brands/${brandId}`);
  if (r.ok !== true) return refusalOf(r, audit);
  const published = await publishAfterCommit({ db: ctx.db, now: ctx.now }, brandId);
  return { status: 200, body: { ok: true, brand_id: brandId, generation: expectedGen + 1, outcome: outcomeOf(published) }, audit: audit || { committed: false, code: 'replayed' } };
}

const present = async (ctx, { brandId }) => typeof (await val(ctx.db, `brands/${brandId}/name`)) === 'string';
const ENDPOINTS = {
  adminGetReadiness: { name: 'adminGetReadiness', kind: 'read', parse: parseOpen, core: readinessCore },
  adminActivateBrand: { name: 'adminActivateBrand', kind: 'write', parse: parseOpen, core: activateCore,
    prepare: async (ctx, a) => ({ ...a, targetPath: await S.activationTarget(ctx.db, a.brandId, a.open) }),
    audit: { store: 'rtdb', target: async (ctx, { brandId }) => ({ brand_id: brandId }), targetPath: ({ targetPath }) => targetPath, present,
      summary: ({ open, expectedGen }) => ({ fields: ['activation'], open: open.length, expected_version: expectedGen }) } },
  adminDeactivateBrand: { name: 'adminDeactivateBrand', kind: 'write', parse: parseDeactivate, core: deactivateCore,
    audit: { store: 'rtdb', target: async (ctx, { brandId }) => ({ brand_id: brandId }), targetPath: ({ brandId }) => `brands/${brandId}`, present,
      summary: ({ expectedGen }) => ({ fields: ['activation'], expected_version: expectedGen }) } },
};

module.exports = { ENDPOINTS };
