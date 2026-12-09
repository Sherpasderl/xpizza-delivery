'use strict';
// ORCHESTRATION O1b T1b (PLAN-orch-o1b r3) — the DRAFT binding. A draft lives only at restaurants/{rid}/draft (no identity, no
// roster entry), so it is real only when its node names the brand AND that brand's op-id mapping for the draft's op points back to
// this rid (branch_op_ids/{b}/{draft.op_id}.rid === rid — the O1a writer sets the mapping's rid before it writes the draft). E1's
// draft listing, E7 on a draft and E10 all go through this one predicate; the writers re-check it under the brand lock.
// Drafts are OWNER-only (brand.locations); no location capability ever applies to a draft.
const { isBrandId } = require('../brands/brand-model');
const { keyedMap } = require('./rid-alloc');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const val = async (db, p) => (await db.ref(p).once('value')).val();

// the pure predicate over already-read nodes
function boundDraft(brandId, rid, draft, identity, mapping) {
  return isObj(draft) && identity == null && draft.brand_id === brandId && typeof draft.op_id === 'string'
    && isObj(mapping) && mapping.rid === rid;
}

// `maps` = the brand's op-id mappings when the caller has ALREADY read them: the binding is then checked against that one
// snapshot, with no further mapping read (Codex #622: the detail read is ONE mappings read per brand, whatever its drafts).
async function draftBinding(db, brandId, rid, maps) {
  if (!isBrandId(brandId) || !isBrandId(rid)) return { ok: false };
  // READ ORDER. Without a snapshot: draft, identity, then the mapping — the mapping is the last thing a delete removes, so it is
  // the freshest witness. WITH a snapshot the mapping was read earlier, so the DRAFT is read last instead (identity before it):
  // deleteBranchDraft removes the draft BEFORE the mapping, and materialize removes it as the identity lands, so a draft still
  // there at the last read was bound for the whole span since the snapshot — a draft deleted meanwhile is never listed (Codex #626).
  const snap = maps !== undefined;
  const early = snap ? await val(db, `restaurants/${rid}/identity`) : undefined;
  const draft = await val(db, `restaurants/${rid}/draft`);
  const identity = snap ? early : await val(db, `restaurants/${rid}/identity`);
  if (!isObj(draft) || typeof draft.op_id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(draft.op_id)) return { ok: false };
  const mapping = maps === undefined ? await val(db, `branch_op_ids/${brandId}/${draft.op_id}`)
    : (Object.prototype.hasOwnProperty.call(keyedMap(maps), draft.op_id) ? keyedMap(maps)[draft.op_id] : null);
  return boundDraft(brandId, rid, draft, identity, mapping) ? { ok: true, draft, mapping } : { ok: false };
}

// every bound draft of a brand, discovered from its op-id mappings (a mapping without a rid, or one whose draft is gone /
// materialized / foreign, is skipped). Sorted by rid. A read failure throws.
// `maps` = the brand's mappings when the caller has already read them (a bounded read); `skip(rid)` = a rid the caller already
// knows is not a draft (the brand record lists it member / retired) — skipped with NO read.
async function draftsOfBrand(db, brandId, { onSkip = () => {}, maps: given, skip = () => false } = {}) {
  const maps = keyedMap(given !== undefined ? given : await val(db, `branch_op_ids/${brandId}`));   // (an array when the op ids are numbers)
  const out = [];
  const seen = new Set();
  // the mapping ENTRIES (Codex build r1 #7): a draft is listed only from the mapping whose KEY is its own op_id — a stale alias
  // mapping pointing at a valid draft is skipped and reported, never a second row
  for (const [opId, mp] of Object.entries(isObj(maps) ? maps : {})) {
    if (!isObj(mp) || typeof mp.rid !== 'string' || !isBrandId(mp.rid)) continue;
    if (skip(mp.rid)) continue;
    const b = await draftBinding(db, brandId, mp.rid, given);   // only a caller-supplied snapshot replaces the per-draft mapping read; every other caller is unchanged
    if (!b.ok) continue;
    if (b.draft.op_id !== opId) { onSkip({ kind: 'alias_mapping', op_id: opId, rid: mp.rid }); continue; }
    if (seen.has(mp.rid)) continue;
    seen.add(mp.rid);
    out.push({ rid: mp.rid, draft: b.draft });
  }
  return out.sort((a, z) => (a.rid < z.rid ? -1 : a.rid > z.rid ? 1 : 0));
}

module.exports = { boundDraft, draftBinding, draftsOfBrand };
