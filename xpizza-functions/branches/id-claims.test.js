'use strict';
// G7a A0 (PLAN-5f-G7a-catalog-foundation r1 §5 + r2 §5) — the id claim: ONE atomic exclusion shared by brand ids and location rids.
// Every world is built by the REAL writers (createBrandWithDraft / createDraft / deleteBranchDraft, the owner's seed plan + apply)
// over the faithful in-memory RTDB (strict). Interleavings use the fake's one-shot transaction hook.
// Run: node branches/id-claims.test.js
const assert = require('assert');
const { fakeRtdb } = require('../test/_fake-rtdb-sdk');
const S = require('./branch-store');
const CLAIMS = require('./id-claims');
const SEED = require('../tools/id-claims-seed-core');
const { ridCandidates } = require('./rid-alloc');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label.split(':')[0]); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label.split(':')[0]}: ${e.message}`); } }

let T = 1_800_000_000_000;
const DAY = { open: true, start: '11:00', end: '22:00' };
const H7 = { sun: DAY, mon: { open: false }, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY };
const input = (brandId, name = 'Centro') => ({ brand_id: brandId, location_name: name, phone: '+50499990000', hours: H7, prep_default_min: 20 });
const newBrand = (db, brandId, opId, name = 'Centro') => S.createBrandWithDraft(db, { brandId, brandName: `Marca ${brandId}`, input: input(brandId, name), opId, callerUid: 'tbadmin', now: ++T, clock: () => T });
const newDraft = (db, brandId, opId, name) => S.createDraft(db, { input: input(brandId, name), opId, callerUid: 'tbadmin', now: ++T, clock: () => T });
// a world the owner's seed has reconciled (the REAL plan + apply over whatever the world holds)
async function seededWorld(init = {}) {
  const db = fakeRtdb(init, { strict: true });
  const plan = SEED.planSeed({ brands: db.get('brands'), restaurants: db.get('restaurants'), reservations: db.get('rid_reservations'), opMaps: db.get('branch_op_ids'), fsIds: [], claims: db.get('id_claims') });
  const r = await SEED.applySeed(db, plan, { now: () => ++T });
  assert.ok(r.seeded, `setup — seed: ${JSON.stringify(r)}`);
  return db;
}
const claim = (db, id) => db.get(`id_claims/${id}`);

(async () => {
  await cell('IC-NOT-SEEDED: before the owner\'s seed no id can be claimed — a new brand and a new branch are refused claims_not_seeded and nothing of theirs is written', async (L) => {
    const db = fakeRtdb({}, { strict: true });
    assert.deepStrictEqual(await newBrand(db, 'tb_alfa', 'op1'), { ok: false, error: 'claims_not_seeded' }, `🔴 ${L}: new brand`);
    for (const p of ['brands', 'id_claims', 'rid_reservations', 'branch_op_ids', 'restaurants', 'brand_branch_names']) assert.strictEqual(db.get(p), null, `🔴 ${L}: ${p} untouched`);
    assert.deepStrictEqual(await CLAIMS.claimId(db, 'tb_alfa', { kind: 'brand', brand_id: 'tb_alfa', op_id: 'op1' }), { ok: false, error: 'claims_not_seeded' }, `🔴 ${L}: the claim itself`);
    await db.ref('id_claims_meta/seeded').set({ at: 'x' });
    assert.strictEqual((await newBrand(db, 'tb_alfa', 'op1')).error, 'claims_not_seeded', `🔴 ${L}: a malformed marker is not a seed`);
    // a new BRANCH of a brand that already exists: the world production has between the A0 deploy and the owner's seed — brands and
    // branches written by the real writers, no claim and no marker yet. The refusal comes before the op-id mapping and the name.
    const live = await seededWorld();
    assert.ok((await newBrand(live, 'tb_alfa', 'op1')).ok, `🔴 ${L}: the existing brand`);
    const state = JSON.parse(JSON.stringify(live.get('')));
    delete state.id_claims; delete state.id_claims_meta;
    const pre = fakeRtdb(state, { strict: true });
    const before = JSON.stringify(pre.get(''));
    assert.deepStrictEqual(await newDraft(pre, 'tb_alfa', 'op2', 'Norte'), { ok: false, error: 'claims_not_seeded' }, `🔴 ${L}: new branch`);
    assert.strictEqual(JSON.stringify(pre.get('')), before, `🔴 ${L}: the refused branch left nothing behind (no mapping, no name, no lock)`);
  });
  await cell('IC-CLAIMS: a new brand claims its id and its first branch\'s rid, each owned by exactly (kind, brand, op); a second branch claims its rid', async (L) => {
    const db = await seededWorld();
    const a = await newBrand(db, 'tb_alfa', 'op1'); assert.ok(a.ok, `🔴 ${L}: ${JSON.stringify(a)}`);
    assert.deepStrictEqual(claim(db, 'tb_alfa'), { kind: 'brand', brand_id: 'tb_alfa', op_id: 'op1' }, `🔴 ${L}: the brand claim`);
    assert.deepStrictEqual(claim(db, a.rid), { kind: 'location', brand_id: 'tb_alfa', op_id: 'op1' }, `🔴 ${L}: the rid claim`);
    const b = await newDraft(db, 'tb_alfa', 'op2', 'Norte'); assert.ok(b.ok, `🔴 ${L}: ${JSON.stringify(b)}`);
    assert.deepStrictEqual(claim(db, b.rid), { kind: 'location', brand_id: 'tb_alfa', op_id: 'op2' }, `🔴 ${L}: the second rid claim`);
    assert.deepStrictEqual(Object.keys(db.get('id_claims')).sort(), ['tb_alfa', a.rid, b.rid].sort(), `🔴 ${L}: exactly the three ids`);
  });
  await cell('IC-BRAND-VS-RID: a brand cannot take an id a branch of another brand holds — id_taken, nothing of the second brand written', async (L) => {
    const db = await seededWorld();
    const a = await newBrand(db, 'tb_alfa', 'op1');
    const before = JSON.stringify(db.get(''));
    assert.deepStrictEqual(await newBrand(db, a.rid, 'opX'), { ok: false, error: 'id_taken' }, `🔴 ${L}`);
    assert.strictEqual(db.get(`brands/${a.rid}`), null, `🔴 ${L}: no brand record`);
    assert.strictEqual(db.get(`branch_op_ids/${a.rid}`), null, `🔴 ${L}: no mapping`);
    assert.deepStrictEqual(claim(db, a.rid), { kind: 'location', brand_id: 'tb_alfa', op_id: 'op1' }, `🔴 ${L}: the holder's claim intact`);
    assert.strictEqual(JSON.stringify({ ...db.get(''), brand_ops: undefined }), JSON.stringify({ ...JSON.parse(before), brand_ops: undefined }), `🔴 ${L}: nothing but the refused op's own lock record changed`);
  });
  await cell('IC-RID-VS-BRAND: a branch cannot take an id a brand holds — the allocator moves to the next candidate, claimed for this op', async (L) => {
    const db = await seededWorld();
    const seq = ridCandidates('tb_beta', 'Centro', 3);
    assert.ok((await newBrand(db, seq[0], 'opB', 'Uno')).ok, `🔴 ${L}: setup — a brand whose id is another brand's first rid candidate`);
    const b = await newBrand(db, 'tb_beta', 'op1', 'Centro');
    assert.deepStrictEqual([b.ok, b.rid], [true, seq[1]], `🔴 ${L}: ${JSON.stringify(b)}`);
    assert.deepStrictEqual([claim(db, seq[0]).kind, claim(db, seq[0]).brand_id], ['brand', seq[0]], `🔴 ${L}: the brand keeps its id`);
    assert.deepStrictEqual(claim(db, seq[1]), { kind: 'location', brand_id: 'tb_beta', op_id: 'op1' }, `🔴 ${L}`);
  });
  await cell('IC-RACE: two tenants reaching for ONE id in the same instant — exactly one holds it, in both directions', async (L) => {
    // a brand creation is overtaken, inside its claim transaction, by another brand's branch claiming the same id
    let db = await seededWorld();
    const rival = { kind: 'location', brand_id: 'tb_otra', op_id: 'opR' };
    db.hooks['id_claims/tb_alfa'] = async () => { delete db.hooks['id_claims/tb_alfa']; assert.ok((await CLAIMS.claimId(db, 'tb_alfa', rival)).ok, 'setup — the rival lands first'); };
    assert.deepStrictEqual(await newBrand(db, 'tb_alfa', 'op1'), { ok: false, error: 'id_taken' }, `🔴 ${L}: the brand loses`);
    assert.deepStrictEqual([claim(db, 'tb_alfa'), db.get('brands/tb_alfa')], [rival, null], `🔴 ${L}: one holder, no brand record`);
    // a branch's rid is overtaken by a brand claiming that id
    db = await seededWorld();
    const seq = ridCandidates('tb_beta', 'Centro', 3);
    const brandRival = { kind: 'brand', brand_id: seq[0], op_id: 'opR' };
    db.hooks[`id_claims/${seq[0]}`] = async () => { delete db.hooks[`id_claims/${seq[0]}`]; assert.ok((await CLAIMS.claimId(db, seq[0], brandRival)).ok, 'setup — the rival brand lands first'); };
    const b = await newBrand(db, 'tb_beta', 'op1', 'Centro');
    assert.deepStrictEqual([b.ok, b.rid], [true, seq[1]], `🔴 ${L}: the branch takes the next candidate: ${JSON.stringify(b)}`);
    assert.deepStrictEqual([claim(db, seq[0]), db.get(`rid_reservations/${seq[0]}`)], [brandRival, null], `🔴 ${L}: the rival holds the id; no reservation was left on it`);
    // a reservation lands on the candidate WITHOUT a claim, inside this op's own reservation write (an instance still running the
    // pre-A0 code during the rollout): the op walks on, and the claim it had just taken for that candidate is not left behind
    db = await seededWorld();
    const sq = ridCandidates('tb_gama', 'Centro', 3);
    db.hooks[`rid_reservations/${sq[0]}`] = async () => { await db.ref(`rid_reservations/${sq[0]}`).set({ op_id: 'opOld', brand_id: 'tb_otra', inc: 'c0' }); };
    const g = await newBrand(db, 'tb_gama', 'op1', 'Centro');
    assert.deepStrictEqual([g.ok, g.rid], [true, sq[1]], `🔴 ${L}: the op takes the next candidate: ${JSON.stringify(g)}`);
    assert.strictEqual(claim(db, sq[0]), null, `🔴 ${L}: the claim taken for the lost candidate was released`);
  });
  await cell('IC-REPLAY: the same op replayed returns the same brand and rid with the claims unchanged; a replay whose rid is claimed by someone else is refused id_taken', async (L) => {
    const db = await seededWorld();
    const a = await newBrand(db, 'tb_alfa', 'op1');
    const claims = JSON.stringify(db.get('id_claims'));
    assert.deepStrictEqual(await newBrand(db, 'tb_alfa', 'op1'), { ok: true, rid: a.rid }, `🔴 ${L}: replay`);
    assert.strictEqual(JSON.stringify(db.get('id_claims')), claims, `🔴 ${L}: claims unchanged by the replay`);
    // the rid's claim passes to another tenant (released by its owner, claimed by a rival): the old op must not be treated as its owner
    const own = { kind: 'location', brand_id: 'tb_alfa', op_id: 'op1' };
    assert.ok(await CLAIMS.releaseClaim(db, a.rid, own), 'setup — release');
    assert.ok((await CLAIMS.claimId(db, a.rid, { kind: 'location', brand_id: 'tb_otra', op_id: 'opZ' })).ok, 'setup — rival claim');
    assert.deepStrictEqual(await newBrand(db, 'tb_alfa', 'op1'), { ok: false, error: 'id_taken' }, `🔴 ${L}: a replay on op id alone is not ownership`);
    // right op id, another brand ⇒ not the owner either
    assert.strictEqual(await CLAIMS.ownsClaim(db, 'tb_alfa', { kind: 'brand', brand_id: 'tb_otra', op_id: 'op1' }), false, `🔴 ${L}: op id + another brand`);
    assert.strictEqual(await CLAIMS.ownsClaim(db, 'tb_alfa', { kind: 'location', brand_id: 'tb_alfa', op_id: 'op1' }), false, `🔴 ${L}: op id + another kind`);
    // the same on a branch that is already MATERIALIZED (the replay's other exit)
    const dm = await seededWorld({ platform_config: { service_bounds: { min_lat: 13, max_lat: 17, min_lng: -90, max_lng: -83 } } });
    const m = await newBrand(dm, 'tb_mat', 'op1');
    assert.ok(m.ok && (await S.materializeBranch(dm, { rid: m.rid, location: { hub: { lat: 15.51, lng: -88.03 }, address_line: 'Blvd 1' }, now: ++T, clock: () => T })).ok, 'setup — materialized');
    assert.deepStrictEqual(await newBrand(dm, 'tb_mat', 'op1'), { ok: true, rid: m.rid }, `🔴 ${L}: a materialized branch replays`);
    const ownM = { kind: 'location', brand_id: 'tb_mat', op_id: 'op1' };
    assert.ok(await CLAIMS.releaseClaim(dm, m.rid, ownM), 'setup — release');
    assert.ok((await CLAIMS.claimId(dm, m.rid, { kind: 'location', brand_id: 'tb_otra', op_id: 'opZ' })).ok, 'setup — rival claim');
    assert.deepStrictEqual(await newBrand(dm, 'tb_mat', 'op1'), { ok: false, error: 'id_taken' }, `🔴 ${L}: a materialized replay without its claim is refused`);
  });
  await cell('IC-DELETE: deleting a draft releases its rid\'s claim with its reservation; deleting a never-opened brand\'s only draft releases the brand\'s too — and both ids can be claimed again', async (L) => {
    const db = await seededWorld();
    const a = await newBrand(db, 'tb_alfa', 'op1');
    const b = await newDraft(db, 'tb_alfa', 'op2', 'Norte');
    assert.deepStrictEqual(await S.deleteBranchDraft(db, { rid: b.rid, brandId: 'tb_alfa', now: ++T, clock: () => T }), { ok: true }, `🔴 ${L}: delete the second draft`);
    assert.deepStrictEqual([claim(db, b.rid), db.get(`rid_reservations/${b.rid}`)], [null, null], `🔴 ${L}: its claim went with its reservation`);
    assert.ok(claim(db, 'tb_alfa') && claim(db, a.rid), `🔴 ${L}: the brand's and the first branch's claims stay`);
    assert.deepStrictEqual(await S.deleteBranchDraft(db, { rid: a.rid, brandId: 'tb_alfa', now: ++T, clock: () => T }), { ok: true }, `🔴 ${L}: delete the only draft (the brand goes too)`);
    assert.deepStrictEqual([db.get('brands/tb_alfa'), db.get('id_claims')], [null, null], `🔴 ${L}: brand removed, no claim left`);
    const again = await newBrand(db, 'tb_alfa', 'op9'); assert.ok(again.ok, `🔴 ${L}: the id is claimable again: ${JSON.stringify(again)}`);
    assert.deepStrictEqual(claim(db, 'tb_alfa'), { kind: 'brand', brand_id: 'tb_alfa', op_id: 'op9' }, `🔴 ${L}`);
  });
  await cell('IC-OWNERSHIP: a claim is released only by its exact owner; an existing claim is never rewritten by another claimant', async (L) => {
    const db = await seededWorld();
    const own = { kind: 'brand', brand_id: 'tb_alfa', op_id: 'op1' };
    assert.deepStrictEqual(await CLAIMS.claimId(db, 'tb_alfa', own), { ok: true, fresh: true }, `🔴 ${L}: first`);
    assert.deepStrictEqual(await CLAIMS.claimId(db, 'tb_alfa', own), { ok: true, fresh: false }, `🔴 ${L}: the owner again`);
    for (const other of [{ ...own, op_id: 'op2' }, { ...own, brand_id: 'tb_b' }, { ...own, kind: 'location' }]) {
      assert.deepStrictEqual(await CLAIMS.claimId(db, 'tb_alfa', other), { ok: false, error: 'id_taken' }, `🔴 ${L}: ${JSON.stringify(other)}`);
      assert.strictEqual(await CLAIMS.releaseClaim(db, 'tb_alfa', other), true, `🔴 ${L}: a foreign release reports «not mine»…`);
      assert.deepStrictEqual(claim(db, 'tb_alfa'), own, `🔴 ${L}: …and removes nothing`);
    }
    await assert.rejects(() => CLAIMS.claimId(db, 'tb_alfa', { kind: 'x', brand_id: 'a', op_id: 'b' }), /well-formed/, `🔴 ${L}: a malformed owner is a bug, not a refusal`);
  });

  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`id-claims: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
