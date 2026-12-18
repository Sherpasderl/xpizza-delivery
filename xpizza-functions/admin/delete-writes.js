'use strict';
// B13 S5b (PLAN-5f-G6-B13-admin-cores r1 §3, r2 §1 §2 §6, r3 §2; PLAN-5f-B13-S5b-delta; advisor 2026-12-17) — the Sherpa-admin DELETE of
// a restaurant that NEVER OPENED, over the ONE writer the owner CLI also runs (branches/branch-store.js deleteBrand → delete_brand).
//
//   adminDeleteDraftBrand({ brand_id, op_id, expected_generation })
//     → 200 { ok, brand_id, outcome: 'committed' }   the brand is gone everywhere, its ids are retired, its name is free
//       404 not_found            (no such brand — also what every read of a deleted brand answers)
//       409 ever_activated       (it opened once: never deletable)
//           not_a_draft          (a published menu, a member or open branch, or any order)
//           stale                (the generation the screen read has moved)
//           brand_busy { interrupted } | op_conflict (the same op_id with another request) | writes_disabled
//       503 audit_voided, retryable · 503 unavailable (an interrupted delete: the SAME op_id resumes it)
//     A retry with the same op_id after a lost reply answers the same 200. A refusal is never stored: the same op_id may be sent
//     again and is decided again under the lock (its expected_generation is part of the request, so a stale one stays stale).
//
// AUDIT. The brand record is removed by this very op, so the proof cannot live there: it lives on the op's receipt
// admin_ops/{op_id} (the op's FIRST durable write — fence_absent — never deleted), and it is written by the store's transaction
// that writes the RESULT there, for the attempt that finished the delete (advisor 2026-12-17). So «committed» is recorded only for
// a delete that really ran to its end: the finishing attempt (by its reply, or by the sweep if it died before its audit row
// closed). Every other attempt of the op is recorded refused — brand_busy, replayed, or not_committed by the sweep for one that
// died mid-way — and a receipt whose op never ran, or stopped half-way, carries no proof and no result: pending, resumable.
// A delete finished by the owner's CLI resume has a result and no proof (the CLI is not audited); the first request of the op
// that finds it adopts it (above). If nobody ever sends one, the audit holds no committed row for it — as for a CLI delete.
// Ids and numbers only ever enter an outbox row, a proof, a record or a log line.
const crypto = require('crypto');
const S = require('../branches/branch-store');
const AUDIT = require('./audit');
const { effectsOf } = require('../branches/brand-delete-effects');
const { writesEnabled } = require('../access/writes-flag');
const { RID_RE } = require('../platform-config/source');
const { isBrandId } = require('../brands/brand-model');
const { exactBody } = require('./endpoint');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const OP_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const KIND = 'delete_brand';
const val = async (db, path) => (await db.ref(path).once('value')).val();
const refuse = (status, code, extra = {}) => ({ status, body: { error: code, ...extra }, audit: { committed: false, code } });
const VOIDED = () => ({ status: 503, body: { error: 'audit_voided', retryable: true }, audit: { committed: false, code: 'audit_voided' } });
const receiptPath = (opId) => `admin_ops/${opId}`;
const hasBody = (cur) => isObj(cur) && typeof cur.kind === 'string';
const hashOf = (a) => crypto.createHash('sha256').update(JSON.stringify([a.brandId, a.expectedGen])).digest('hex');
// the refusals the store decides under the lock (it released the op having removed nothing), and their HTTP status. Anything
// else the store answers leaves the op in flight: an outage here, the same op_id resumes it.
const REFUSALS = { brand_not_found: 404, stale: 409, ever_activated: 409, not_a_draft: 409, brand_changed: 409, brand_invalid: 409, membership_conflict: 409 };
const publicCode = (code) => (code === 'brand_not_found' ? 'not_found' : code === 'brand_changed' ? 'stale' : code);

function parseDelete(body) {
  if (!exactBody(body, ['brand_id', 'op_id', 'expected_generation'])) return { ok: false };
  if (!(typeof body.brand_id === 'string' && isBrandId(body.brand_id) && RID_RE.test(body.brand_id))) return { ok: false, field: 'brand_id' };
  if (typeof body.op_id !== 'string' || !OP_ID_RE.test(body.op_id)) return { ok: false, field: 'op_id' };
  if (!(Number.isSafeInteger(body.expected_generation) && body.expected_generation >= 0)) return { ok: false, field: 'expected_generation' };
  return { ok: true, args: { brandId: body.brand_id, opId: body.op_id, expectedGen: body.expected_generation } };
}

async function deleteCore(ctx, a) {
  const { db } = ctx; const { brandId, opId, expectedGen } = a; const key = ctx.audit.key;
  const proof = AUDIT.proofFor(key, ctx.audit.month);
  if (!(await writesEnabled(db))) return refuse(409, 'writes_disabled');   // the roster's tombstone is a roster write: the same switch
  const hash = hashOf(a);
  const mine = (cur) => hasBody(cur) && cur.kind === KIND && cur.payload_hash === hash && cur.brand_id === brandId;

  // ── the receipt: the op's FIRST durable write (create-once, payload-bound, never deleted). It holds the request and, once the
  // delete has finished, its result and proof — NEVER a refusal (owner 2026-12-17, Codex #926): a refusal is this request's answer
  // and audit line, and the same op_id is simply decided again under the lock.
  // A result that stands with NO proof (the delete was finished by the owner's CLI resume, which has no audit key) is adopted
  // here, in this same transaction, by the first request that finds it: that request is the delete's one committed record.
  // WHO OWNS THE COMPLETION is the receipt's `proof_key`, written with the result (the finisher) or with the adoption, and never
  // removed — not the proof itself, which the audit sweep prunes a day after its record is written (Codex #930).
  const proofless = (cur) => isObj(cur.result) && typeof cur.proof_key !== 'string';
  let seen = null;
  await db.ref(receiptPath(opId)).transaction((cur) => {
    if (proof.state(cur) === 'void') { seen = 'audit_voided'; return cur === null ? null : undefined; }   // FIRST: a voided attempt writes nothing
    if (hasBody(cur)) {
      seen = mine(cur) ? 'replay' : 'op_conflict';
      return seen === 'replay' && proofless(cur) ? proof.stamp({ ...cur, proof_key: key }, cur, { prior_rev: expectedGen, new_rev: null }) : undefined;
    }
    seen = 'created';
    return { ...(isObj(cur) ? cur : {}), kind: KIND, brand_id: brandId, payload_hash: hash, at: ctx.now() };
  });
  if (seen === 'audit_voided') return VOIDED();
  if (seen === 'op_conflict') return refuse(409, 'op_conflict');
  if (seen !== 'created' && seen !== 'replay') { const e = new Error('receipt'); e.code = 'unavailable'; throw e; }
  // this attempt committed exactly when ITS proof stands on the receipt (it wrote, or adopted, the result); any other is `replayed`
  const verdict = (node, code = 'replayed') => (AUDIT.proved(node, key) ? { committed: true, priorRev: expectedGen, newRev: null } : { committed: false, code });
  const done = (node) => ({ status: 200, body: { ok: true, brand_id: brandId, outcome: 'committed' }, audit: verdict(node) });
  const fx = effectsOf({ db, fs: ctx.fs, adminAuth: ctx.adminAuth });
  const rec = await val(db, receiptPath(opId));
  if (isObj(rec) && isObj(rec.result)) {                                                   // finished before: nothing is re-run
    // …except the op's own LOCK, when the attempt that wrote the result died before releasing it: the same store call takes the op
    // over with nothing left to do but release (every step is done). A holder still inside its lease releases it itself
    // (brand_busy here is not a failure).
    const lock = await val(db, `brand_ops/${brandId}`);
    if (isObj(lock) && lock.kind === KIND && isObj(lock.inputs) && lock.inputs.op_id === opId) {
      const rel = await S.deleteBrand(db, { brandId, expectedGen, opId, now: ctx.now(), fx, resultProof: proof });
      if (rel.ok !== true && rel.error !== 'brand_busy') { const e = new Error('delete_brand'); e.code = 'unavailable'; throw e; }
    }
    return done(rec);
  }

  const r = await S.deleteBrand(db, { brandId, expectedGen, opId, now: ctx.now(), fx, resultProof: proof });
  if (r.ok === true) return done(await val(db, receiptPath(opId)));
  if (r.error === 'audit_voided') return VOIDED();   // the delete is done but this attempt was voided: the same op_id finishes it with its own proof
  if (r.error === 'brand_busy') return refuse(409, 'brand_busy', { interrupted: r.interrupted === true });   // another op, or another request of this one, holds the brand
  // a refusal the store decided under the lock (it released the op having removed nothing): the answer, and nothing stored
  if (Object.prototype.hasOwnProperty.call(REFUSALS, r.error)) return refuse(REFUSALS[r.error], publicCode(r.error));
  const e = new Error('delete_brand'); e.code = r.error === 'lease_lost' ? 'lease_lost' : 'unavailable'; throw e;   // in flight: the same op_id resumes it
}

// the brand exists, or this op already has its receipt (a retry after the brand record went)
async function present(ctx, { brandId, opId }) {
  if (typeof (await val(ctx.db, `brands/${brandId}/name`)) === 'string') return true;
  const rec = await val(ctx.db, receiptPath(opId));
  return hasBody(rec) && rec.kind === KIND && rec.brand_id === brandId;
}

const ENDPOINTS = {
  adminDeleteDraftBrand: { name: 'adminDeleteDraftBrand', kind: 'write', parse: parseDelete, core: deleteCore,
    audit: { store: 'rtdb', fenceAbsent: true, closingOk: true, present, target: async (ctx, { brandId }) => ({ brand_id: brandId }), targetPath: ({ opId }) => receiptPath(opId),
      summary: ({ expectedGen }) => ({ fields: ['brand'], expected_version: expectedGen }) } },
};

module.exports = { ENDPOINTS, hashOf };
