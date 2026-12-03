'use strict';
// G7a A0 (PLAN-5f-G7a-catalog-foundation r1 §5 + r2 §5) — THE ID CLAIM: one atomic exclusion shared by BRAND ids and LOCATION rids.
//
// A brand's catalog lives under its brand id and a branch's operations under its rid, in the SAME key spaces (Firestore
// restaurants/{id}, RTDB restaurants/{id}, …). Two absence checks — «no brand has this id», «no branch has this id» — can both pass
// before either write is visible, and two tenants would then share one id. So both kinds of id are claimed in ONE node space:
//
//   id_claims/{id} = { kind: 'brand' | 'location', brand_id, op_id }        (server-only; written ONLY by a create-once transaction)
//   id_claims_meta/seeded = { at, claims }                                  (the owner's seed has reconciled every id already in use)
//
// The transaction on id_claims/{id} is the exclusion: exactly one claimant wins, whichever kind it is. A claim is owned by the exact
// triple (kind, brand_id, op_id): a resumed or replayed op re-claims its own id as a no-op; anything else is `id_taken`.
// Until the seed has run, NOTHING can be claimed (`claims_not_seeded`): no new id is allocated against an unreconciled namespace.
// The marker lives outside id_claims because `_seeded` is itself a well-formed id.
const KINDS = Object.freeze(['brand', 'location']);
const claimPath = (id) => `id_claims/${id}`;
const SEEDED_PATH = 'id_claims_meta/seeded';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.length > 0;

const okOwner = (o) => isObj(o) && KINDS.includes(o.kind) && isStr(o.brand_id) && isStr(o.op_id);
const owns = (cur, o) => isObj(cur) && cur.kind === o.kind && cur.brand_id === o.brand_id && cur.op_id === o.op_id;

async function seeded(db) {
  const s = (await db.ref(SEEDED_PATH).once('value')).val();
  return isObj(s) && Number.isFinite(s.at);
}

// claim `id` for exactly this owner. → { ok: true, fresh } | { ok: false, error: 'claims_not_seeded' | 'id_taken' }
// NULL-FIRST SAFE (the Admin SDK runs the update on a cached null first): a refusal answers null over null, never `undefined`.
async function claimId(db, id, owner) {
  if (!isStr(id) || !okOwner(owner)) throw new Error('id-claims: a well-formed id and owner are required');
  if (!(await seeded(db))) return { ok: false, error: 'claims_not_seeded' };
  let verdict = null;
  const r = await db.ref(claimPath(id)).transaction((cur) => {
    if (cur === null) { verdict = 'fresh'; return { kind: owner.kind, brand_id: owner.brand_id, op_id: owner.op_id }; }
    verdict = owns(cur, owner) ? 'owned' : 'taken';
    return undefined;   // an existing claim is never rewritten here (owned: a no-op; taken: refused)
  });
  const held = r.snapshot.val();
  if (!owns(held, owner)) return { ok: false, error: 'id_taken' };   // decided on the COMMITTED value, never on the callback's last guess
  return { ok: true, fresh: verdict === 'fresh' && r.committed === true };
}

// does this exact owner hold the claim? (a replay / resume may treat an existing id as its own only on this)
async function ownsClaim(db, id, owner) {
  if (!isStr(id) || !okOwner(owner)) return false;
  return owns((await db.ref(claimPath(id)).once('value')).val(), owner);
}

// release a claim this exact owner holds (the id is freed together with the reservation it guards). → true when removed or absent
async function releaseClaim(db, id, owner) {
  if (!isStr(id) || !okOwner(owner)) return false;
  await db.ref(claimPath(id)).transaction((cur) => (cur !== null && owns(cur, owner) ? null : (cur === null ? null : undefined)));
  return !owns((await db.ref(claimPath(id)).once('value')).val(), owner);
}

module.exports = { KINDS, claimPath, SEEDED_PATH, seeded, claimId, ownsClaim, releaseClaim, owns };
