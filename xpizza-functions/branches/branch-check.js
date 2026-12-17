'use strict';
// ORCHESTRATION O1a — Codex r3 #1(d): the READ-ONLY lifecycle consistency check behind `branches-admin check <brand>` (the safety net
// for the one stated residual window of the lifecycle lock — see orch-o1a ledger). It writes nothing. Findings, each with its rid:
//   listed_without_branch   the brand lists a staged rid with neither a draft nor an identity
//   listed_without_identity the brand lists a member / retired rid with no identity
//   draft_without_brand     a draft of this brand whose brand record is gone
//   draft_without_reservation / draft_without_mapping   a draft its (brand, op) allocation does not back
//   draft_and_identity      a rid holding both (materialize writes one and removes the other atomically)
//   identity_not_listed     an identity of this brand its brand does not list
//   brand_name_mismatch     a listed identity of this brand that carries another brand name than the brand record (a brand rename
//                           writes the record, then every identity — outside one in flight they are equal)
//   orphan_reservation / orphan_mapping   allocation records of this brand whose rid has no draft and no identity (a mapping with no rid
//                           at all — an incomplete or stray create — is an orphan_mapping too, keyed by op id)
// The brand's lifecycle lock is reported alongside: while one is held, findings may be its unfinished work (resume it first).
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const { keyedMap } = require('./rid-alloc');
const val = async (db, p) => (await db.ref(p).once('value')).val();

async function checkBrand(db, brandId, { now = Date.now() } = {}) {
  const [brand, lock, restaurants, reservations, maps] = await Promise.all([val(db, `brands/${brandId}`), val(db, `brand_ops/${brandId}`), val(db, 'restaurants'),
    val(db, 'rid_reservations'), val(db, `branch_op_ids/${brandId}`)]);
  const R = isObj(restaurants) ? restaurants : {}; const RES = isObj(reservations) ? reservations : {};
  const MAPS = keyedMap(maps);   // (an array when the op ids are numbers)
  const locs = isObj(brand) && isObj(brand.locations) ? brand.locations : {};
  const node = (rid) => (isObj(R[rid]) ? R[rid] : {});
  const findings = [];
  for (const [rid, st] of Object.entries(locs)) {
    const { draft, identity } = node(rid);
    if (st === 'staged') { if (draft == null && identity == null) findings.push({ code: 'listed_without_branch', rid }); } else if (identity == null) findings.push({ code: 'listed_without_identity', rid });
    if (isObj(identity) && typeof identity.name === 'string' && identity.name !== brand.name) findings.push({ code: 'brand_name_mismatch', rid });
  }
  for (const [rid, r] of Object.entries(R)) {
    if (!isObj(r)) continue;
    if (isObj(r.draft) && r.draft.brand_id === brandId) {
      if (!isObj(brand)) findings.push({ code: 'draft_without_brand', rid });
      const rv = RES[rid];
      if (!(isObj(rv) && rv.brand_id === brandId && rv.op_id === r.draft.op_id)) findings.push({ code: 'draft_without_reservation', rid });
      const mp = MAPS[r.draft.op_id];
      if (!(isObj(mp) && mp.rid === rid)) findings.push({ code: 'draft_without_mapping', rid });
      if (r.identity != null) findings.push({ code: 'draft_and_identity', rid });
    }
    if (isObj(r.identity) && r.identity.brand_id === brandId && !(rid in locs)) findings.push({ code: 'identity_not_listed', rid });
  }
  for (const [rid, rv] of Object.entries(RES)) {
    if (isObj(rv) && rv.brand_id === brandId && node(rid).draft == null && node(rid).identity == null) findings.push({ code: 'orphan_reservation', rid });
  }
  for (const [opId, mp] of Object.entries(MAPS)) {   // EVERY mapping must resolve to a live draft / identity — an incomplete one (no rid) too (Codex r4 #2)
    // B13 S5b: { retired: true } and nothing else is what a brand DELETE leaves of each of its op ids (so the creating op can never
    // be replayed into a new brand) — the one mapping that resolves to nothing by design
    if (isObj(mp) && mp.retired === true && Object.keys(mp).length === 1 && !isObj(brand)) continue;
    const rid = isObj(mp) && typeof mp.rid === 'string' ? mp.rid : null;
    if (rid === null || (node(rid).draft == null && node(rid).identity == null)) findings.push({ code: 'orphan_mapping', op_id: opId, rid });
  }
  const held = isObj(lock) ? { kind: lock.kind || null, step: lock.step || null, rid: (isObj(lock.inputs) && lock.inputs.rid) || null,
    interrupted: !(isObj(lock.lease) && Number.isFinite(lock.lease.until) && lock.lease.until > now) } : null;
  return { brand: brandId, findings, lock: held };
}

module.exports = { checkBrand };
