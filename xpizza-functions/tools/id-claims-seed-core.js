'use strict';
// G7a A0 (PLAN-5f-G7a-catalog-foundation r2 §5) — the OWNER's one-time id-claim seed, the pure plan + the apply step.
// branches/id-claims.js refuses every new claim until this has run: it writes a claim for EVERY id already in use, so no new brand
// or branch can ever be given an id something else occupies.
//
//   planSeed({ brands, restaurants, reservations, opMaps, fsIds, claims })
//     → { claims: { [id]: { kind, brand_id, op_id } }, already, conflicts: [{ id, why }], uncovered: [id] }
//   · every brands/{b}                                  → { kind: 'brand', brand_id: b }   (its op when exactly one op-id mapping can be it; else 'seed')
//   · every rid a brand lists, every rid_reservations entry, every restaurants/{rid} holding a draft or an identity
//                                                       → { kind: 'location', brand_id }   (its op from the reservation / the draft /
//                                                          the op-id mapping that names it; else 'seed')
//   · a brand whose own id is also its location (a legacy brand: brand id == rid) is ONE tenant: one claim, kind 'brand'
//   · an id two DIFFERENT brands want, or an existing claim that differs from the plan → a CONFLICT: reported, nothing written for it
//   · a Firestore restaurants/{id} (catalog / config / statistics subtree, parent present or not) no planned claim covers
//                                                       → UNCOVERED: reported; the seed does not guess its tenant
//   runSeed({ db, fs }, { apply, now }) → { plan, result }   read → plan → apply; the ONE path the CLI and the test worlds use
//   applySeed(db, plan, { now }) → { written, kept, conflicts }   create-once per id; id_claims_meta/seeded is written ONLY when the plan
//     has no conflict and nothing uncovered and every claim landed.
// Names and counts only leave this module's callers (the CLI prints counts; ids are restaurant ids, never personal data).
const { claimPath, SEEDED_PATH, owns } = require('../branches/id-claims');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.length > 0;
const SEED_OP = 'seed';

function planSeed({ brands, restaurants, reservations, opMaps, fsIds, claims }) {
  const B = isObj(brands) ? brands : {}; const R = isObj(restaurants) ? restaurants : {}; const RES = isObj(reservations) ? reservations : {};
  const M = isObj(opMaps) ? opMaps : {}; const C = isObj(claims) ? claims : {};
  const want = new Map();   // id → [owner…]
  const add = (id, owner) => { if (isStr(id)) want.set(id, [...(want.get(id) || []), owner]); };
  // the op that allocated a rid, when a record still says so
  const opOf = (brandId, rid) => {
    const r = RES[rid]; if (isObj(r) && r.brand_id === brandId && isStr(r.op_id)) return r.op_id;
    const d = isObj(R[rid]) ? R[rid].draft : null; if (isObj(d) && d.brand_id === brandId && isStr(d.op_id)) return d.op_id;
    for (const [opId, mp] of Object.entries(isObj(M[brandId]) ? M[brandId] : {})) if (isObj(mp) && mp.rid === rid) return opId;
    return SEED_OP;
  };
  // the op that created a brand: known only when the brand has exactly ONE op-id mapping that allocated a rid (its first draft's);
  // otherwise 'seed' — a replay of an unidentifiable old create op is then refused (the safe direction), never guessed
  const brandOpOf = (b) => { const ops = Object.entries(isObj(M[b]) ? M[b] : {}).filter(([, mp]) => isObj(mp) && isStr(mp.rid)); return ops.length === 1 && isObj(B[b].activation) && B[b].activation.state !== 'legacy' ? ops[0][0] : SEED_OP; };
  for (const b of Object.keys(B)) {
    add(b, { kind: 'brand', brand_id: b, op_id: isObj(B[b]) ? brandOpOf(b) : SEED_OP });
    for (const rid of Object.keys(isObj(B[b]) && isObj(B[b].locations) ? B[b].locations : {})) add(rid, { kind: 'location', brand_id: b, op_id: opOf(b, rid) });
  }
  for (const [rid, r] of Object.entries(RES)) if (isObj(r) && isStr(r.brand_id)) add(rid, { kind: 'location', brand_id: r.brand_id, op_id: opOf(r.brand_id, rid) });
  for (const [rid, node] of Object.entries(R)) {
    if (!isObj(node)) continue;
    if (isObj(node.draft) && isStr(node.draft.brand_id)) add(rid, { kind: 'location', brand_id: node.draft.brand_id, op_id: opOf(node.draft.brand_id, rid) });
    if (isObj(node.identity)) { const b = isStr(node.identity.brand_id) ? node.identity.brand_id : rid; add(rid, { kind: 'location', brand_id: b, op_id: opOf(b, rid) }); }
  }
  const out = { claims: {}, already: 0, conflicts: [], uncovered: [] };
  for (const [id, owners] of want) {
    const tenants = [...new Set(owners.map((o) => o.brand_id))];
    if (tenants.length > 1) { out.conflicts.push({ id, why: 'two_brands' }); continue; }
    // one tenant: a brand claim wins over its own location claim (a legacy brand IS its location); among location claims a real op wins over 'seed'
    const owner = owners.find((o) => o.kind === 'brand') || owners.find((o) => o.op_id !== SEED_OP) || owners[0];
    if (owners.some((o) => o.kind === 'location' && o.op_id !== SEED_OP && o.op_id !== owner.op_id && owner.kind === 'location')) { out.conflicts.push({ id, why: 'two_ops' }); continue; }
    const cur = C[id];
    if (cur != null) { if (owns(cur, owner)) { out.already += 1; continue; } out.conflicts.push({ id, why: 'claim_differs' }); continue; }
    out.claims[id] = { kind: owner.kind, brand_id: owner.brand_id, op_id: owner.op_id };
  }
  const covered = new Set([...want.keys()]);
  for (const id of Array.isArray(fsIds) ? fsIds : []) if (isStr(id) && !covered.has(id)) out.uncovered.push(id);
  for (const id of Object.keys(C)) if (!covered.has(id)) out.conflicts.push({ id, why: 'claim_without_owner' });
  out.conflicts.sort((a, z) => (a.id < z.id ? -1 : 1)); out.uncovered.sort();
  return out;
}

async function applySeed(db, plan, { now = Date.now } = {}) {
  const res = { written: 0, kept: 0, conflicts: 0, seeded: false };
  for (const [id, owner] of Object.entries(plan.claims)) {
    const r = await db.ref(claimPath(id)).transaction((cur) => (cur === null ? owner : undefined));   // create-once
    const val = r.snapshot.val();
    if (!owns(val, owner)) { res.conflicts += 1; continue; }
    if (r.committed) res.written += 1; else res.kept += 1;
  }
  if (!plan.conflicts.length && !plan.uncovered.length && res.conflicts === 0) {
    await db.ref(SEEDED_PATH).transaction((cur) => (cur === null ? { at: now(), claims: plan.already + res.written + res.kept } : undefined));
    res.seeded = true;
  }
  return res;
}

// what the seed reads, in one place (the CLI and every test world go through it): RTDB brands, restaurants, rid_reservations,
// branch_op_ids, id_claims; the Firestore restaurants ids (parents present or not).
async function readInputs({ db, fs }) {
  const val = async (p) => (await db.ref(p).once('value')).val();
  const [brands, restaurants, reservations, opMaps, claims] = [await val('brands'), await val('restaurants'), await val('rid_reservations'), await val('branch_op_ids'), await val('id_claims')];
  const fsIds = (await fs.collection('restaurants').listDocuments()).map((r) => r.id);
  return { brands, restaurants, reservations, opMaps, fsIds, claims };
}

// the whole run: read → plan → (only with apply, and only when the plan is clean) write. → { plan, result: null | applySeed's }
async function runSeed({ db, fs }, { apply = false, now = Date.now } = {}) {
  const plan = planSeed(await readInputs({ db, fs }));
  if (!apply || plan.conflicts.length || plan.uncovered.length) return { plan, result: null };
  return { plan, result: await applySeed(db, plan, { now }) };
}

// counts only — what the CLI prints
const summary = (plan) => ({ to_claim: Object.keys(plan.claims).length, brands: Object.values(plan.claims).filter((o) => o.kind === 'brand').length,
  locations: Object.values(plan.claims).filter((o) => o.kind === 'location').length, already_claimed: plan.already, conflicts: plan.conflicts.length, uncovered: plan.uncovered.length });

const parseArgs = (argv) => {
  let apply = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--project') { i++; continue; }
    if (a.startsWith('--project=')) continue;
    if (a === '--apply') { apply = true; continue; }
    return { ok: false, error: 'unknown argument (only --project <id> and --apply are accepted)' };
  }
  return { ok: true, apply };
};

module.exports = { planSeed, applySeed, readInputs, runSeed, summary, parseArgs, SEED_OP };
