'use strict';
// G7a A0 (PLAN-5f-G7a-catalog-foundation r1 §5 + r2 §5) — THE ID CLAIM: one atomic exclusion shared by BRAND ids and LOCATION rids.
//
// A brand's catalog lives under its brand id and a branch's operations under its rid, in the SAME key spaces (Firestore
// restaurants/{id}, RTDB restaurants/{id}, …). Two absence checks — «no brand has this id», «no branch has this id» — can both pass
// before either write is visible, and two tenants would then share one id. So both kinds of id are claimed in ONE node space:
//
//   id_claims/{id} = { kind: 'brand' | 'location', brand_id, op_id, inc }   (server-only; written ONLY by a create-once transaction)
//   id_claims_meta/seeded = { at, claims }                                  (the owner's seed has reconciled every id already in use)
//
// The transaction on id_claims/{id} is the exclusion: exactly one claimant wins, whichever kind it is. A claim is owned by the exact
// triple (kind, brand_id, op_id): a resumed or replayed op re-claims its own id as a no-op; anything else is `id_taken`.
// `inc` is the claim's ALLOCATION INCARNATION (Codex #620 P1-1) — the same stamp every record an op owns carries (branch-store.js:
// the random call id of the lease holder that allocated it; a takeover re-stamps it; the seed writes 'seed'). A claim is RELEASED
// only as the exact value its releaser observed or stamped, incarnation included — so a stale delete, or a stale creator's
// rollback, never removes the claim of a later allocation of the same id by the same (brand, op).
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

// claim `id` for exactly this owner, stamped with the caller's incarnation `inc`.
//   → { ok: true, fresh } | { ok: false, error: 'claims_not_seeded' | 'id_taken' | 'lease_lost' }
// `seeded: true` = the caller has ALREADY read the marker in this operation (a create reads it once, before its first write);
// anyone else gets the guard here. `restamp: true` = a TAKEOVER of an interrupted op: a claim the op already owns takes the new
// holder's incarnation, like every other record the op owns — FENCED on `prev` (Codex #633 P2): the incarnation this holder read
// on the claim BEFORE its last lease renewal. The re-stamp commits only over exactly that incarnation; a claim that has moved on
// since (a later holder took the op over and re-stamped it while this one stalled) is left alone ⇒ `lease_lost`, nothing written.
// So a superseded holder can never put its stale incarnation back over the one a delete is about to release — nor, when the delete
// has ALREADY released it, allocate the claim again (the `cur === null` branch is fenced on the same observation).
// NULL-FIRST SAFE (the Admin SDK runs the update on a cached null first): a refusal answers null over null, never `undefined`.
async function claimId(db, id, owner, { inc, seeded: known = false, restamp = false, prev = null } = {}) {
  if (!isStr(id) || !okOwner(owner) || !isStr(inc)) throw new Error('id-claims: a well-formed id, owner and incarnation are required');
  if (known !== true && !(await seeded(db))) return { ok: false, error: 'claims_not_seeded' };
  let verdict = null;
  const r = await db.ref(claimPath(id)).transaction((cur) => {
    if (cur === null) {
      // a takeover that READ a claim here before its last renewal and finds none now was superseded: a later holder finished the op
      // and a delete released the claim since (Codex #642). It allocates nothing — null over null — and ends lease_lost.
      if (restamp && prev !== null) { verdict = 'gone'; return null; }
      verdict = 'fresh'; return { kind: owner.kind, brand_id: owner.brand_id, op_id: owner.op_id, inc };
    }
    verdict = owns(cur, owner) ? 'owned' : 'taken';
    if (verdict === 'owned' && cur.inc !== inc) {
      // another incarnation's claim of the same op. Only a TAKEOVER may take it, and only over exactly the incarnation it read;
      // anyone else NEVER adopts it (owner 2026-12-05, Codex #658): a claim is owned by the incarnation that wrote it.
      if (restamp && cur.inc === prev) return { ...cur, inc };
      verdict = restamp ? 'superseded' : 'foreign';
    }
    return undefined;   // an existing claim is otherwise never rewritten here (this incarnation's: a no-op; anything else: refused)
  });
  const held = r.snapshot.val();
  if (held === null && restamp && prev !== null) return { ok: false, error: 'lease_lost' };   // the claim this holder took over from is gone (decided on the committed value)
  if (!owns(held, owner)) return { ok: false, error: 'id_taken' };   // decided on the COMMITTED value, never on the callback's last guess
  if (held.inc !== inc) return { ok: false, error: restamp ? 'lease_lost' : 'id_taken' };   // the committed claim is another incarnation's: a superseded takeover / a new call that may not adopt it
  return { ok: true, fresh: verdict === 'fresh' && r.committed === true };
}

// does this exact owner hold the claim? (a replay / resume may treat an existing id as its own only on this)
async function ownsClaim(db, id, owner) {
  if (!isStr(id) || !okOwner(owner)) return false;
  return owns((await db.ref(claimPath(id)).once('value')).val(), owner);
}

// release EXACTLY the claim `held` = { kind, brand_id, op_id, inc } — the value its releaser observed under the brand lock, or
// stamped itself. Decided at commit: a claim of another incarnation (the id was released and allocated again since) is left alone.
// → true when that claim was removed
const sameClaim = (cur, held) => owns(cur, held) && cur.inc === held.inc;
async function releaseClaim(db, id, held) {
  if (!isStr(id) || !okOwner(held) || !isStr(held.inc)) return false;
  let removed = false;
  const r = await db.ref(claimPath(id)).transaction((cur) => { removed = cur !== null && sameClaim(cur, held); return cur === null || removed ? null : undefined; });
  return removed && r.committed === true;
}

// RETIRE a BRAND id (B13 S4, Codex #903 P1 — advisor ruling 12-15: «ids are never reused», at the root): when a never-opened brand
// is removed with its last draft, its id is NOT freed. Records keyed by a brand id outlive the brand (its catalog, its roster
// node, its owner invite), so a later brand on the same id would inherit them. The claim `held` — the exact value the delete
// observed under the brand lock, as releaseClaim — is rewritten as
//     id_claims/{id} = { kind: 'brand', brand_id, retired: true, at }
// which carries NO op_id: `owns` is false for every op (the one that held it included), so claimId answers `id_taken` to
// everybody, forever, and releaseClaim never matches it. Nothing un-retires an id. A resumed delete finds it retired: a no-op.
// A deleted brand's NAME is free again and gets the next candidate id.
// LOCATION rids (B13 S5b, Q-1): the rids of a brand that is DELETED (branch-store.js delete_brand) are retired the same way, keeping
// their kind — records keyed by a rid outlive it too (a revoked device's row, a config document). A draft deleted inside a LIVING
// brand keeps its existing rule (released: delete_draft).
// → true when the claim is retired (by this call or an earlier one)
const isRetired = (cur) => isObj(cur) && cur.retired === true;
async function retireClaim(db, id, held, at) {
  if (!isStr(id) || !okOwner(held) || !isStr(held.inc) || !Number.isFinite(at)) return false;
  let done = false;
  const r = await db.ref(claimPath(id)).transaction((cur) => {
    done = false;
    if (cur === null) return null;                                  // null-first safe; a claim that is truly gone is not re-made
    if (isRetired(cur)) { done = true; return undefined; }
    if (!sameClaim(cur, held)) return undefined;                    // another incarnation's claim: left alone, as a release
    done = true;
    return { kind: cur.kind, brand_id: cur.brand_id, retired: true, at };
  });
  return done && isRetired(r.snapshot.val());
}

// the incarnation now on a claim (null: none) — what a takeover reads BEFORE its lease renewal and passes back as `prev`
async function incOf(db, id) { const c = (await db.ref(claimPath(id)).once('value')).val(); return isObj(c) && isStr(c.inc) ? c.inc : null; }

module.exports = { KINDS, claimPath, SEEDED_PATH, seeded, claimId, ownsClaim, releaseClaim, retireClaim, isRetired, owns, sameClaim, incOf };
