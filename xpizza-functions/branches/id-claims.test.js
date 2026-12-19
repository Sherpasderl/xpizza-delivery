'use strict';
// G7a A0 (PLAN-5f-G7a-catalog-foundation r1 §5 + r2 §5) — the id claim: ONE atomic exclusion shared by brand ids and location rids.
// Every world is built by the REAL writers (createBrandWithDraft / createDraft / deleteBranchDraft, the owner's seed plan + apply,
// the PRE-A0 writer straight from git) over the faithful in-memory RTDB (strict). Interleavings use the fake's one-shot transaction
// hook, crashes its failAfter seam. A line marked FAULT writes a state no writer produces, to prove the fail-safe direction.
// Run: node branches/id-claims.test.js
const assert = require('assert');
const { fakeRtdb } = require('../test/_fake-rtdb-sdk');
const S = require('./branch-store');
const CLAIMS = require('./id-claims');
const SEED = require('../tools/id-claims-seed-core');
const { ridCandidates } = require('./rid-alloc');
const BS = require('../brands/brand-store');
const { seedIdClaims, keysOf, fsPagerOf, NO_FIRESTORE } = require('../test/_seed-id-claims');
const path = require('path');
const Module = require('module');
const { execFileSync } = require('child_process');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label.split(':')[0]); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label.split(':')[0]}: ${e.message}`); } }

// a cell that waits on a pause which never comes would let the process drain and exit 0 with cells unrun: an unfinished run is RED
let finished = false;
process.on('exit', (code) => { if (!finished && code === 0) { console.log(`FAIL: the run ended before its last cell (${n} passed, ${fails.length} failed: ${fails.join(' | ')})`); process.exitCode = 1; } });
let T = 1_800_000_000_000;
const DAY = { open: true, start: '11:00', end: '22:00' };
const H7 = { sun: DAY, mon: { open: false }, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY };
const input = (brandId, name = 'Centro') => ({ brand_id: brandId, location_name: name, phone: '+50499990000', hours: H7, prep_default_min: 20 });
const newBrand = (db, brandId, opId, name = 'Centro', more = {}) => S.createBrandWithDraft(db, { brandId, brandName: `Marca ${brandId}`, input: input(brandId, name), opId, callerUid: 'tbadmin', now: ++T, clock: () => T, ...more });
const newDraft = (db, brandId, opId, name, more = {}) => S.createDraft(db, { input: input(brandId, name), opId, callerUid: 'tbadmin', now: ++T, clock: () => T, ...more });
const drop = (db, brandId, rid, more = {}) => S.deleteBranchDraft(db, { rid, brandId, now: ++T, clock: () => T, ...more });
// B13 S5b: a brand goes ONLY through the brand delete (a draft delete answers brand_last_draft for a brand's only location)
const dropBrand = (db, brandId, more = {}) => require('../test/_delete-brand').dropBrand(db, brandId, { now: ++T, clock: () => T, ...more });
const GONE = (brandId) => ({ ok: true, brand_id: brandId });
// a world the owner's seed has reconciled (the REAL plan + apply over whatever the world holds)
async function seededWorld(init = {}) {
  const db = fakeRtdb(init, { strict: true });
  const plan = SEED.planSeed({ brands: db.get('brands'), restaurants: db.get('restaurants'), reservations: db.get('rid_reservations'), opMaps: db.get('branch_op_ids'), fsIds: [], claims: db.get('id_claims') });
  const r = await SEED.applySeed(db, plan, { now: () => ++T });
  assert.ok(r.seeded, `setup — seed: ${JSON.stringify(r)}`);
  return db;
}
const claim = (db, id) => db.get(`id_claims/${id}`);
// a claim WITHOUT its incarnation: who owns the id (the incarnation — which call allocated it — has its own cells)
const bare = (c) => (c ? { kind: c.kind, brand_id: c.brand_id, op_id: c.op_id } : c);
const owner = (db, id) => bare(claim(db, id));
// the retired claim of a deleted never-opened brand, asserted in shape: { kind: 'brand', brand_id, retired: true, at } — no op_id, no inc
const retiredOf = (db, id, kind = 'brand', brand = id) => { const c = claim(db, id); assert.deepStrictEqual([c && c.kind, c && c.brand_id, c && c.retired, c && typeof c.at, c && Object.keys(c).sort()], [kind, brand, true, 'number', ['at', 'brand_id', 'kind', 'retired']], `the claim of ${id} is retired: ${JSON.stringify(c)}`); return c; };
// every claim a deleted brand leaves: its own id and each of its rids, all retired (B13 S5b)
const retiredAll = (db, brandId, rids) => Object.fromEntries([[brandId, retiredOf(db, brandId)], ...rids.map((r) => [r, retiredOf(db, r, 'location', brandId)])]);
// the whole world but the brand locks (a refused op's lock record is its own business)
const world = (db) => { const w = JSON.parse(JSON.stringify(db.get('') || {})); delete w.brand_ops; return JSON.stringify(w); };
// THE PRE-A0 WRITER, as deployed (main e6ba1065e): its source straight from git, compiled next to today's modules. It reserves a
// rid with NO claim — the writer the rollout must never let run beside the seed.
const PRE_A0 = 'e6ba1065e';
function preA0Store() {
  const src = execFileSync('git', ['show', `${PRE_A0}:xpizza-functions/branches/branch-store.js`], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 26 });
  assert.ok(!src.includes('id-claims'), 'setup — the pre-A0 writer knows no claim');
  const m = new Module(path.join(__dirname, 'branch-store.pre-a0.js'), module);
  m.filename = path.join(__dirname, 'branch-store.pre-a0.js'); m.paths = Module._nodeModulePaths(__dirname);
  m._compile(src, m.filename);
  return m.exports;
}
const FOUNDER = { name: 'Fundadora', location_name: 'Casa', phone: '+50499990009', hours: H7, prep_default_min: 20, hub_lat: 15.5, hub_lng: -88.0, address_line: 'Calle 9',
  zone: { type: 'circle', radius_km: 5 }, delivery_radius_km: 5, whatsapp_instance: '', whatsapp_enabled: false, active: true, active_changed_at: 1, version: 4 };

(async () => {
  await cell('IC-NOT-SEEDED: before the owner\'s seed no id can be claimed — a new brand and a new branch are refused claims_not_seeded and nothing of theirs is written', async (L) => {
    const db = fakeRtdb({}, { strict: true });
    assert.deepStrictEqual(await newBrand(db, 'tb_alfa', 'op1'), { ok: false, error: 'claims_not_seeded' }, `🔴 ${L}: new brand`);
    for (const p of ['brands', 'id_claims', 'rid_reservations', 'branch_op_ids', 'restaurants', 'brand_branch_names']) assert.strictEqual(db.get(p), null, `🔴 ${L}: ${p} untouched`);
    assert.deepStrictEqual(await CLAIMS.claimId(db, 'tb_alfa', { kind: 'brand', brand_id: 'tb_alfa', op_id: 'op1' }, { inc: 'c1' }), { ok: false, error: 'claims_not_seeded' }, `🔴 ${L}: the claim itself`);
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
    const a = await newBrand(db, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c1' }); assert.ok(a.ok, `🔴 ${L}: ${JSON.stringify(a)}`);
    assert.deepStrictEqual(claim(db, 'tb_alfa'), { kind: 'brand', brand_id: 'tb_alfa', op_id: 'op1', inc: 'create_c1' }, `🔴 ${L}: the brand claim, stamped with the call that allocated it`);
    assert.deepStrictEqual(claim(db, a.rid), { kind: 'location', brand_id: 'tb_alfa', op_id: 'op1', inc: 'create_c1' }, `🔴 ${L}: the rid claim`);
    assert.deepStrictEqual([db.get(`rid_reservations/${a.rid}`).inc, db.get(`restaurants/${a.rid}/draft`).inc], ['create_c1', 'create_c1'], `🔴 ${L}: the same stamp as every record of that allocation`);
    const b = await newDraft(db, 'tb_alfa', 'op2', 'Norte', { callId: 'create_c2' }); assert.ok(b.ok, `🔴 ${L}: ${JSON.stringify(b)}`);
    assert.deepStrictEqual(claim(db, b.rid), { kind: 'location', brand_id: 'tb_alfa', op_id: 'op2', inc: 'create_c2' }, `🔴 ${L}: the second rid claim`);
    assert.deepStrictEqual(Object.keys(db.get('id_claims')).sort(), ['tb_alfa', a.rid, b.rid].sort(), `🔴 ${L}: exactly the three ids`);
  });
  await cell('IC-BRAND-VS-RID: a brand cannot take an id a branch of another brand holds — id_taken, nothing of the second brand written', async (L) => {
    const db = await seededWorld();
    const a = await newBrand(db, 'tb_alfa', 'op1');
    const before = JSON.stringify(db.get(''));
    assert.deepStrictEqual(await newBrand(db, a.rid, 'opX'), { ok: false, error: 'id_taken' }, `🔴 ${L}`);
    assert.strictEqual(db.get(`brands/${a.rid}`), null, `🔴 ${L}: no brand record`);
    assert.strictEqual(db.get(`branch_op_ids/${a.rid}`), null, `🔴 ${L}: no mapping`);
    assert.deepStrictEqual(owner(db, a.rid), { kind: 'location', brand_id: 'tb_alfa', op_id: 'op1' }, `🔴 ${L}: the holder's claim intact`);
    assert.strictEqual(JSON.stringify({ ...db.get(''), brand_ops: undefined }), JSON.stringify({ ...JSON.parse(before), brand_ops: undefined }), `🔴 ${L}: nothing but the refused op's own lock record changed`);
  });
  await cell('IC-RID-VS-BRAND: a branch cannot take an id a brand holds — the allocator moves to the next candidate, claimed for this op', async (L) => {
    const db = await seededWorld();
    const seq = ridCandidates('tb_beta', 'Centro', 3);
    assert.ok((await newBrand(db, seq[0], 'opB', 'Uno')).ok, `🔴 ${L}: setup — a brand whose id is another brand's first rid candidate`);
    const b = await newBrand(db, 'tb_beta', 'op1', 'Centro');
    assert.deepStrictEqual([b.ok, b.rid], [true, seq[1]], `🔴 ${L}: ${JSON.stringify(b)}`);
    assert.deepStrictEqual([claim(db, seq[0]).kind, claim(db, seq[0]).brand_id], ['brand', seq[0]], `🔴 ${L}: the brand keeps its id`);
    assert.deepStrictEqual(owner(db, seq[1]), { kind: 'location', brand_id: 'tb_beta', op_id: 'op1' }, `🔴 ${L}`);
  });
  await cell('IC-RACE: two tenants reaching for ONE id in the same instant — exactly one holds it, in both directions', async (L) => {
    // a brand creation is overtaken, inside its claim transaction, by another brand's branch claiming the same id
    let db = await seededWorld();
    const rival = { kind: 'location', brand_id: 'tb_otra', op_id: 'opR' };
    db.hooks['id_claims/tb_alfa'] = async () => { delete db.hooks['id_claims/tb_alfa']; assert.ok((await CLAIMS.claimId(db, 'tb_alfa', rival, { inc: 'r1' })).ok, 'setup — the rival lands first'); };
    assert.deepStrictEqual(await newBrand(db, 'tb_alfa', 'op1'), { ok: false, error: 'id_taken' }, `🔴 ${L}: the brand loses`);
    assert.deepStrictEqual([owner(db, 'tb_alfa'), db.get('brands/tb_alfa')], [rival, null], `🔴 ${L}: one holder, no brand record`);
    // a branch's rid is overtaken by a brand claiming that id
    db = await seededWorld();
    const seq = ridCandidates('tb_beta', 'Centro', 3);
    const brandRival = { kind: 'brand', brand_id: seq[0], op_id: 'opR' };
    db.hooks[`id_claims/${seq[0]}`] = async () => { delete db.hooks[`id_claims/${seq[0]}`]; assert.ok((await CLAIMS.claimId(db, seq[0], brandRival, { inc: 'r1' })).ok, 'setup — the rival brand lands first'); };
    const b = await newBrand(db, 'tb_beta', 'op1', 'Centro');
    assert.deepStrictEqual([b.ok, b.rid], [true, seq[1]], `🔴 ${L}: the branch takes the next candidate: ${JSON.stringify(b)}`);
    assert.deepStrictEqual([owner(db, seq[0]), db.get(`rid_reservations/${seq[0]}`)], [brandRival, null], `🔴 ${L}: the rival holds the id; no reservation was left on it`);
    // FAULT (cannot happen once the seed has run with the write switch OFF — IC-OLD-WRITER): a reservation of ANOTHER writer sits on
    // the candidate this op has just claimed. The id IS occupied, so the claim is KEPT — no brand can ever be given it — and the
    // op walks on to the next candidate.
    db = await seededWorld();
    const sq = ridCandidates('tb_gama', 'Centro', 3);
    db.hooks[`rid_reservations/${sq[0]}`] = async () => { await db.ref(`rid_reservations/${sq[0]}`).set({ op_id: 'opOld', brand_id: 'tb_otra', inc: 'c0' }); };
    const g = await newBrand(db, 'tb_gama', 'op1', 'Centro');
    assert.deepStrictEqual([g.ok, g.rid], [true, sq[1]], `🔴 ${L}: the op takes the next candidate: ${JSON.stringify(g)}`);
    assert.deepStrictEqual(owner(db, sq[0]), { kind: 'location', brand_id: 'tb_gama', op_id: 'op1' }, `🔴 ${L}: the occupied id stays claimed`);
    assert.deepStrictEqual(await newBrand(db, sq[0], 'opB', 'Uno'), { ok: false, error: 'id_taken' }, `🔴 ${L}: …so no brand is given an id a reservation occupies`);
  });
  await cell('IC-REPLAY: the same op replayed returns the same brand and rid with the claims unchanged; a replay whose rid is claimed by someone else is refused id_taken', async (L) => {
    const db = await seededWorld();
    const a = await newBrand(db, 'tb_alfa', 'op1');
    const claims = JSON.stringify(db.get('id_claims'));
    assert.deepStrictEqual(await newBrand(db, 'tb_alfa', 'op1'), { ok: true, rid: a.rid }, `🔴 ${L}: replay`);
    assert.strictEqual(JSON.stringify(db.get('id_claims')), claims, `🔴 ${L}: claims unchanged by the replay`);
    // the rid's claim passes to another tenant (released by its owner, claimed by a rival): the old op must not be treated as its owner
    assert.ok(await CLAIMS.releaseClaim(db, a.rid, claim(db, a.rid)), 'setup — release');
    assert.ok((await CLAIMS.claimId(db, a.rid, { kind: 'location', brand_id: 'tb_otra', op_id: 'opZ' }, { inc: 'r1' })).ok, 'setup — rival claim');
    assert.deepStrictEqual(await newBrand(db, 'tb_alfa', 'op1'), { ok: false, error: 'id_taken' }, `🔴 ${L}: a replay on op id alone is not ownership`);
    // right op id, another brand ⇒ not the owner either
    assert.strictEqual(await CLAIMS.ownsClaim(db, 'tb_alfa', { kind: 'brand', brand_id: 'tb_otra', op_id: 'op1' }), false, `🔴 ${L}: op id + another brand`);
    assert.strictEqual(await CLAIMS.ownsClaim(db, 'tb_alfa', { kind: 'location', brand_id: 'tb_alfa', op_id: 'op1' }), false, `🔴 ${L}: op id + another kind`);
    // the same on a branch that is already MATERIALIZED (the replay's other exit)
    const dm = await seededWorld({ platform_config: { service_bounds: { min_lat: 13, max_lat: 17, min_lng: -90, max_lng: -83 } } });
    const m = await newBrand(dm, 'tb_mat', 'op1');
    assert.ok(m.ok && (await S.materializeBranch(dm, { rid: m.rid, token: await require('../test/_draft-token').draftTokenOf(dm, m.rid), location: { hub: { lat: 15.51, lng: -88.03 }, address_line: 'Blvd 1' }, now: ++T, clock: () => T })).ok, 'setup — materialized');
    assert.deepStrictEqual(await newBrand(dm, 'tb_mat', 'op1'), { ok: true, rid: m.rid }, `🔴 ${L}: a materialized branch replays`);
    assert.ok(await CLAIMS.releaseClaim(dm, m.rid, claim(dm, m.rid)), 'setup — release');
    assert.ok((await CLAIMS.claimId(dm, m.rid, { kind: 'location', brand_id: 'tb_otra', op_id: 'opZ' }, { inc: 'r1' })).ok, 'setup — rival claim');
    assert.deepStrictEqual(await newBrand(dm, 'tb_mat', 'op1'), { ok: false, error: 'id_taken' }, `🔴 ${L}: a materialized replay without its claim is refused`);
  });
  await cell('IC-DELETE: deleting a draft releases its rid\'s claim with its reservation; deleting a never-opened brand\'s only draft RETIRES the brand\'s id (B13 S4, Codex #903: never reused) — the rid can be claimed again, the brand id never', async (L) => {
    const db = await seededWorld();
    const a = await newBrand(db, 'tb_alfa', 'op1');
    const b = await newDraft(db, 'tb_alfa', 'op2', 'Norte');
    assert.deepStrictEqual(await S.deleteBranchDraft(db, { rid: b.rid, brandId: 'tb_alfa', now: ++T, clock: () => T }), { ok: true }, `🔴 ${L}: delete the second draft`);
    assert.deepStrictEqual([claim(db, b.rid), db.get(`rid_reservations/${b.rid}`)], [null, null], `🔴 ${L}: its claim went with its reservation`);
    assert.ok(claim(db, 'tb_alfa') && claim(db, a.rid), `🔴 ${L}: the brand's and the first branch's claims stay`);
    assert.deepStrictEqual(await S.deleteBranchDraft(db, { rid: a.rid, brandId: 'tb_alfa', now: ++T, clock: () => T }), { ok: false, error: 'brand_last_draft' }, `🔴 ${L}: the brand's only draft is never deleted by the draft delete (B13 S5b)`);
    assert.deepStrictEqual(await dropBrand(db, 'tb_alfa'), GONE('tb_alfa'), `🔴 ${L}: the brand delete`);
    const RET = retiredOf(db, 'tb_alfa');
    assert.deepStrictEqual([db.get('brands/tb_alfa'), db.get('id_claims')], [null, retiredAll(db, 'tb_alfa', [a.rid])], `🔴 ${L}: brand removed; its id and its rid are RETIRED (no op owns them)`);
    for (const op of ['op9', 'op1']) assert.deepStrictEqual([await newBrand(db, 'tb_alfa', op), db.get('id_claims/tb_alfa'), db.get('brands')], [{ ok: false, error: 'id_retired' }, RET, null], `🔴 ${L}: the brand id is never claimable again — not by a new op, not by its old one (${op})`);
    assert.deepStrictEqual([await CLAIMS.releaseClaim(db, 'tb_alfa', { kind: 'brand', brand_id: 'tb_alfa', op_id: 'op1', inc: 'x' }), db.get('id_claims/tb_alfa')], [false, RET], `🔴 ${L}: nothing releases a retired claim`);
    const other = await newBrand(db, 'tb_beta', 'op9'); assert.ok(other.ok, `🔴 ${L}: another brand id is created as before: ${JSON.stringify(other)}`);
    assert.deepStrictEqual(await CLAIMS.claimId(db, b.rid, { kind: 'location', brand_id: 'tb_beta', op_id: 'opR' }, { inc: 'r1' }), { ok: true, fresh: true }, `🔴 ${L}: the RID released by a draft delete inside a living brand is claimable again (its existing rule)`);
    assert.deepStrictEqual(await CLAIMS.claimId(db, a.rid, { kind: 'location', brand_id: 'tb_beta', op_id: 'opR' }, { inc: 'r1' }), { ok: false, error: 'id_taken' }, `🔴 ${L}: the rid of a DELETED brand is retired: never claimable again (B13 S5b)`);
  });
  await cell('IC-OWNERSHIP: a claim is released only as the exact value held — owner AND incarnation; an existing claim is never rewritten by another claimant, and re-stamped only by a takeover', async (L) => {
    const db = await seededWorld();
    const own = { kind: 'brand', brand_id: 'tb_alfa', op_id: 'op1' };
    assert.deepStrictEqual(await CLAIMS.claimId(db, 'tb_alfa', own, { inc: 'c1' }), { ok: true, fresh: true }, `🔴 ${L}: first`);
    assert.deepStrictEqual(await CLAIMS.claimId(db, 'tb_alfa', own, { inc: 'c1' }), { ok: true, fresh: false }, `🔴 ${L}: the SAME incarnation again — a no-op`);
    assert.deepStrictEqual([await CLAIMS.claimId(db, 'tb_alfa', own, { inc: 'c2' }), claim(db, 'tb_alfa')], [{ ok: false, error: 'id_taken' }, { ...own, inc: 'c1' }], `🔴 ${L}: another incarnation of the same op never adopts it (owner 2026-12-05) — id_taken, the claim untouched`);
    for (const prev of [undefined, null, 'c2', 'c3']) {   // (Codex #633 P2) a takeover that did not take over from the incarnation on the claim writes nothing
      assert.deepStrictEqual([await CLAIMS.claimId(db, 'tb_alfa', own, { inc: 'c3', restamp: true, prev }), claim(db, 'tb_alfa').inc], [{ ok: false, error: 'lease_lost' }, 'c1'], `🔴 ${L}: a takeover fenced on another incarnation (${prev})`);
    }
    assert.strictEqual(await CLAIMS.incOf(db, 'tb_alfa'), 'c1', `🔴 ${L}: the incarnation a takeover reads`);
    assert.deepStrictEqual(await CLAIMS.claimId(db, 'tb_alfa', own, { inc: 'c3', restamp: true, prev: 'c1' }), { ok: true, fresh: false }, `🔴 ${L}: a takeover`);
    assert.deepStrictEqual(claim(db, 'tb_alfa'), { ...own, inc: 'c3' }, `🔴 ${L}: …takes the new holder's incarnation`);
    for (const other of [{ ...own, op_id: 'op2' }, { ...own, brand_id: 'tb_b' }, { ...own, kind: 'location' }]) {
      assert.deepStrictEqual(await CLAIMS.claimId(db, 'tb_alfa', other, { inc: 'c3', restamp: true }), { ok: false, error: 'id_taken' }, `🔴 ${L}: ${JSON.stringify(other)}`);
      assert.strictEqual(await CLAIMS.releaseClaim(db, 'tb_alfa', { ...other, inc: 'c3' }), false, `🔴 ${L}: a foreign release removes nothing…`);
      assert.deepStrictEqual(claim(db, 'tb_alfa'), { ...own, inc: 'c3' }, `🔴 ${L}: …and the claim is as it was`);
    }
    assert.strictEqual(await CLAIMS.releaseClaim(db, 'tb_alfa', { ...own, inc: 'c1' }), false, `🔴 ${L}: the right owner, an EARLIER incarnation: not released`);
    assert.deepStrictEqual(claim(db, 'tb_alfa'), { ...own, inc: 'c3' }, `🔴 ${L}: still held`);
    assert.strictEqual(await CLAIMS.releaseClaim(db, 'tb_alfa', { ...own, inc: 'c3' }), true, `🔴 ${L}: the exact value: released`);
    assert.deepStrictEqual([claim(db, 'tb_alfa'), await CLAIMS.releaseClaim(db, 'tb_alfa', { ...own, inc: 'c3' })], [null, false], `🔴 ${L}: gone; releasing nothing reports nothing`);
    await assert.rejects(() => CLAIMS.claimId(db, 'tb_alfa', { kind: 'x', brand_id: 'a', op_id: 'b' }, { inc: 'c1' }), /well-formed/, `🔴 ${L}: a malformed owner is a bug, not a refusal`);
    await assert.rejects(() => CLAIMS.claimId(db, 'tb_alfa', own), /well-formed/, `🔴 ${L}: a claim with no incarnation is a bug`);
  });
  await cell('IC-STALE-DELETE: a delete that paused, lost its lease, was finished by a resume and saw its draft created AGAIN under the same op id — removes nothing of the new allocation (Codex #620 P1-1); and a stale delete of a brand\'s LAST draft leaves the retired brand id exactly as the resume left it (B13 S4)', async (L) => {
    // (a) a branch rid inside a live brand: deleted, then allocated again by the same op — the case that can still occur
    const db = await seededWorld();
    await newBrand(db, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c0' });
    const b = await newDraft(db, 'tb_alfa', 'op2', 'Norte', { callId: 'create_c1' });
    let again = null; let resumed = null;
    // the stale delete is stopped INSIDE its release of the rid's claim (its own renewal already passed)
    db.hooks[`id_claims/${b.rid}`] = async () => {
      T += S.LEASE_MS + 1;
      resumed = await drop(db, 'tb_alfa', b.rid, { callId: 'delete_d2' });                          // another call resumes the delete and finishes it
      again = await newDraft(db, 'tb_alfa', 'op2', 'Norte', { callId: 'create_c9' });               // …and the draft is created again, same op id, same rid
    };
    const stale = await drop(db, 'tb_alfa', b.rid, { callId: 'delete_d1' });
    assert.deepStrictEqual([resumed, again], [{ ok: true }, { ok: true, rid: b.rid }], `🔴 ${L}: setup — resumed delete, then the same draft and rid again`);
    assert.deepStrictEqual(stale, { ok: false, error: 'lease_lost' }, `🔴 ${L}: the stale delete ends lease_lost`);
    assert.deepStrictEqual(claim(db, b.rid), { kind: 'location', brand_id: 'tb_alfa', op_id: 'op2', inc: 'create_c9' }, `🔴 ${L}: the new allocation still holds the rid`);
    assert.ok(db.get(`restaurants/${b.rid}/draft`) && db.get('brands/tb_alfa') && db.get(`rid_reservations/${b.rid}`), `🔴 ${L}: …and its records`);
    assert.deepStrictEqual(await newBrand(db, b.rid, 'opX', 'Uno'), { ok: false, error: 'id_taken' }, `🔴 ${L}: the rid cannot become another tenant's brand`);
    // (b) the brand's last draft: the resume retires the brand id; the stale delete, woken inside its own write on that claim,
    // changes nothing, and the id cannot be created again (so there is no «new allocation» of a brand id to protect any more)
    const db2 = await seededWorld();
    const a = await newBrand(db2, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c1' });
    let resumed2 = null; let again2 = null; let ret = null;
    db2.hooks[`id_claims/${a.rid}`] = async () => {
      T += S.LEASE_MS + 1;
      resumed2 = await dropBrand(db2, 'tb_alfa', { callId: 'delete_d2' });
      ret = retiredOf(db2, 'tb_alfa');
      again2 = await newBrand(db2, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c9' });
    };
    const stale2 = await dropBrand(db2, 'tb_alfa', { callId: 'delete_d1' });
    assert.deepStrictEqual([resumed2, again2, stale2], [GONE('tb_alfa'), { ok: false, error: 'id_retired' }, { ok: false, error: 'lease_lost' }], `🔴 ${L}: the resume finishes, the same brand id is refused, the stale delete ends lease_lost`);
    assert.deepStrictEqual([db2.get('id_claims/tb_alfa'), db2.get('id_claims'), db2.get('brands'), db2.get('rid_reservations')], [ret, retiredAll(db2, 'tb_alfa', [a.rid]), null, null], `🔴 ${L}: only the retired claims are left, exactly as the resume wrote them`);
  });
  await cell('IC-TAKEOVER: a create that crashed and was taken over holds its claims under the NEW holder — every record of the allocation carries one stamp, and a delete then leaves nothing but the retired brand id', async (L) => {
    for (const [why, at] of [['at its rid reservation', (b) => [`rid_reservations/${ridCandidates(b, 'Centro', 1)[0]}`, true]], ['after the mapping took its rid', (b) => [`branch_op_ids/${b}/op1`, 3]]]) {
      const db = await seededWorld();
      const [p, k] = at('tb_alfa'); db.failAfter[p] = k;
      await assert.rejects(newBrand(db, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c1' }), `setup — the crash ${why}`);
      assert.strictEqual(claim(db, 'tb_alfa').inc, 'create_c1', `setup — the crashed call's brand claim (${why})`);
      T += S.LEASE_MS + 1;
      const r = await newBrand(db, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c2' });
      assert.ok(r.ok, `🔴 ${L}: the takeover completes (${why}): ${JSON.stringify(r)}`);
      assert.deepStrictEqual([claim(db, 'tb_alfa').inc, claim(db, r.rid).inc, db.get(`rid_reservations/${r.rid}`).inc, db.get(`restaurants/${r.rid}/draft`).inc, db.get('branch_op_ids/tb_alfa/op1').inc],
        ['create_c2', 'create_c2', 'create_c2', 'create_c2', 'create_c2'], `🔴 ${L}: one incarnation on the claims and on every record (${why})`);
      assert.deepStrictEqual(await dropBrand(db, 'tb_alfa'), GONE('tb_alfa'), `🔴 ${L}: delete (${why})`);
      assert.deepStrictEqual([db.get('id_claims'), db.get('rid_reservations'), db.get('branch_op_ids'), db.get('brands')], [retiredAll(db, 'tb_alfa', [r.rid]), null, { tb_alfa: { op1: { retired: true } } }, null], `🔴 ${L}: nothing left but the retired ids and the retired op-id mapping (${why})`);
    }
  });
  await cell('IC-OLD-WRITER: ids the PRE-A0 writer allocated (a reservation with no claim) are claimed by the seed for their own op — an A0 create is then refused that id, as a brand and as a branch (Codex #620 P1-2)', async (L) => {
    const OLD = preA0Store();
    const db = fakeRtdb({}, { strict: true });
    const sq = ridCandidates('tb_gama', 'Centro', 3);
    // the deployed writer, before the A0 deploy: a brand whose id is the first rid candidate of a brand to come, and its own first branch
    const o = await OLD.createBrandWithDraft(db, { brandId: sq[0], brandName: 'Vieja', input: input(sq[0], 'Uno'), opId: 'opOld', callerUid: 'tbadmin', now: ++T, clock: () => T });
    assert.ok(o.ok && db.get(`rid_reservations/${o.rid}`) && db.get('id_claims') === null, `setup — the old writer reserved ${o.rid} and claimed nothing: ${JSON.stringify(o)}`);
    assert.deepStrictEqual(await newBrand(db, 'tb_gama', 'op1'), { ok: false, error: 'claims_not_seeded' }, `🔴 ${L}: A0 allocates nothing before the seed`);
    await seedIdClaims(db);
    assert.deepStrictEqual([owner(db, sq[0]), owner(db, o.rid)], [{ kind: 'brand', brand_id: sq[0], op_id: 'opOld' }, { kind: 'location', brand_id: sq[0], op_id: 'opOld' }], `🔴 ${L}: the seed claims the old writer's brand and rid for their op`);
    const before = world(db);
    assert.deepStrictEqual(await newBrand(db, o.rid, 'opX', 'Dos'), { ok: false, error: 'id_taken' }, `🔴 ${L}: a brand cannot take the old writer's rid`);
    assert.strictEqual(world(db), before, `🔴 ${L}: …and leaves nothing behind`);
    const g = await newBrand(db, 'tb_gama', 'op1');
    assert.deepStrictEqual([g.ok, g.rid], [true, sq[1]], `🔴 ${L}: a branch walks past the old writer's brand id: ${JSON.stringify(g)}`);
    assert.deepStrictEqual(await OLD.createBrandWithDraft(db, { brandId: sq[0], brandName: 'Vieja', input: input(sq[0], 'Uno'), opId: 'opOld', callerUid: 'tbadmin', now: ++T, clock: () => T }), { ok: true, rid: o.rid }, 'setup — (the old op itself still replays)');
    assert.deepStrictEqual(await S.createBrandWithDraft(db, { brandId: sq[0], brandName: 'Vieja', input: input(sq[0], 'Uno'), opId: 'opOld', callerUid: 'tbadmin', now: ++T, clock: () => T }), { ok: true, rid: o.rid }, `🔴 ${L}: the pre-A0 op replays under A0 as the owner of both ids`);
  });
  await cell('IC-OLD-WRITER-DRAIN: a PRE-A0 create already admitted when the switch goes OFF (paused before its reservation) makes the seed refuse, dry run and --apply; once it has finished and the switch has been OFF for the drain, the seed applies and that id is claimed for its op (Codex #633 P1)', async (L) => {
    const OLD = preA0Store();
    const db = fakeRtdb({}, { strict: true });
    const run = (apply) => SEED.runSeed({ db, fsPage: fsPagerOf(NO_FIRESTORE), keys: keysOf(db) }, { apply, now: () => T });
    const oldDraft = (name, opId) => OLD.createDraft(db, { input: input('tb_vieja', name), opId, callerUid: 'tbadmin', now: ++T, clock: () => T });
    assert.ok((await OLD.createBrandWithDraft(db, { brandId: 'tb_vieja', brandName: 'Vieja', input: input('tb_vieja', 'Casa'), opId: 'opA', callerUid: 'tbadmin', now: ++T, clock: () => T })).ok, 'setup — the old brand');
    const cand = ridCandidates('tb_vieja', 'Norte', 1)[0];
    let go; const gate = new Promise((res) => { go = res; });
    let reached; const paused = new Promise((res) => { reached = res; });
    db.hooks[`rid_reservations/${cand}`] = async () => { reached(); await gate; };
    const old = oldDraft('Norte', 'opOld');   // the deployed writer, admitted while the switch was still ON…
    await paused;                             // …and stopped right before it reserves its rid
    await db.ref(SEED.WRITES_SWITCH).set(false);
    assert.deepStrictEqual([db.get(`rid_reservations/${cand}`), db.get('brand_ops/tb_vieja/lease/call_id') != null], [null, true], 'setup — nothing reserved yet; the old writer holds its brand lease');
    const before = JSON.stringify(db.get(''));
    const [dry, app] = [await run(false), await run(true)];
    assert.deepStrictEqual([dry.refused, dry.active, dry.plan, app.refused, app.active, app.result], ['writer_active', 1, null, 'writer_active', 1, null], `🔴 ${L}: the dry run and --apply both refuse while the old writer holds a lease — no discovery is made`);
    assert.strictEqual(JSON.stringify(db.get('')), before, `🔴 ${L}: …and write nothing (no claim, no marker, no OFF time)`);
    go();
    assert.deepStrictEqual([await old, db.get('brand_ops')], [{ ok: true, rid: cand }, null], 'setup — the old writer finishes: its rid reserved, its lease released');
    // a second old writer CRASHES holding its lease: the seed waits for the lease to run out, not for a release that will never come
    assert.ok((await OLD.createBrandWithDraft(db, { brandId: 'tb_rota', brandName: 'Rota', input: input('tb_rota', 'Casa'), opId: 'opB', callerUid: 'tbadmin', now: ++T, clock: () => T })).ok, 'setup — another old brand');
    db.failAfter[`rid_reservations/${ridCandidates('tb_rota', 'Sur', 1)[0]}`] = true;
    await assert.rejects(OLD.createDraft(db, { input: input('tb_rota', 'Sur'), opId: 'opCrash', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'setup — the crash');
    assert.strictEqual((await run(true)).refused, 'writer_active', `🔴 ${L}: a crashed writer's unexpired lease still blocks the seed`);
    T += S.LEASE_MS;
    const arm = await run(true);
    assert.deepStrictEqual([arm.refused, arm.wait_ms, db.get('id_claims')], ['drain_wait', SEED.DRAIN_MS, null], `🔴 ${L}: the lease has run out — the first --apply now starts the drain and claims nothing`);
    T += SEED.DRAIN_MS;
    const done = await run(true);
    assert.ok(done.result && done.result.seeded, `🔴 ${L}: after the drain the seed applies: ${JSON.stringify([done.refused, done.result, done.plan && done.plan.conflicts])}`);
    assert.deepStrictEqual(owner(db, cand), { kind: 'location', brand_id: 'tb_vieja', op_id: 'opOld' }, `🔴 ${L}: the id the overlapping old writer took is claimed for its own op`);
    assert.deepStrictEqual(await newBrand(db, cand, 'opX', 'Dos'), { ok: false, error: 'id_taken' }, `🔴 ${L}: an A0 brand can never be created at that id`);
    assert.deepStrictEqual(await S.createDraft(db, { input: input('tb_vieja', 'Norte'), opId: 'opOld', callerUid: 'tbadmin', now: ++T, clock: () => T }), { ok: true, rid: cand }, `🔴 ${L}: the old op replays under A0 as the owner of its rid`);
  });
  await cell('IC-TAKEOVER-SUPERSEDED: a takeover paused inside its claim transaction, superseded by a later takeover, never puts its own incarnation back — it ends lease_lost with nothing written, and the delete that follows retires exactly that claim (Codex #633 P2; B13 S4)', async (L) => {
    const db = await seededWorld();
    db.failAfter[`rid_reservations/${ridCandidates('tb_alfa', 'Centro', 1)[0]}`] = true;
    await assert.rejects(newBrand(db, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c1' }), 'setup — c1 crashes');
    T += S.LEASE_MS + 1;
    let go; const gate = new Promise((res) => { go = res; });
    let reached; const paused = new Promise((res) => { reached = res; });
    db.hooks['id_claims/tb_alfa'] = async () => { reached(); await gate; };
    const c2 = newBrand(db, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c2' });   // takes over c1, then stalls inside its brand-claim transaction
    await paused;
    T += S.LEASE_MS + 1;
    const c3 = await newBrand(db, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c3' });
    assert.deepStrictEqual([c3.ok, claim(db, 'tb_alfa').inc, claim(db, c3.rid).inc], [true, 'create_c3', 'create_c3'], `setup — c3 takes the op over and completes: ${JSON.stringify(c3)}`);
    let stale; let seen = null;
    db.hooks['id_claims/tb_alfa'] = async () => { go(); stale = await c2; seen = claim(db, 'tb_alfa'); };   // the delete is about to retire the brand claim: c2 wakes up first
    const del = await dropBrand(db, 'tb_alfa');
    assert.deepStrictEqual(stale, { ok: false, error: 'lease_lost' }, `🔴 ${L}: the superseded takeover ends lease_lost`);
    assert.deepStrictEqual(seen, { kind: 'brand', brand_id: 'tb_alfa', op_id: 'op1', inc: 'create_c3' }, `🔴 ${L}: …having written nothing: the claim still carries c3's incarnation`);
    assert.deepStrictEqual([del, db.get('id_claims'), db.get('brands'), db.get('rid_reservations'), db.get('brand_ops')], [GONE('tb_alfa'), retiredAll(db, 'tb_alfa', [c3.rid]), null, null, null], `🔴 ${L}: the delete retires the claims it observed (c3's) — nothing else is left, nothing is stranded`);
    assert.deepStrictEqual([await newBrand(db, 'tb_alfa', 'op2', 'Centro'), (await newBrand(db, 'tb_beta', 'op2', 'Centro')).ok], [{ ok: false, error: 'id_retired' }, true], `🔴 ${L}: the retired id is refused to a new op; another id is created as before`);
  });
  await cell('IC-TAKEOVER-SUPERSEDED-AFTER-DELETE: the same superseded takeover resumed AFTER the later holder finished and the delete completed finds the RETIRED claim where it had read c1\'s — it allocates nothing and is refused; the fence on a claim that is truly gone still answers lease_lost (Codex #642 P2; B13 S4)', async (L) => {
    const db = await seededWorld();
    db.failAfter[`rid_reservations/${ridCandidates('tb_alfa', 'Centro', 1)[0]}`] = true;
    await assert.rejects(newBrand(db, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c1' }), 'setup — c1 crashes');
    T += S.LEASE_MS + 1;
    let go; const gate = new Promise((res) => { go = res; });
    let reached; const paused = new Promise((res) => { reached = res; });
    db.hooks['id_claims/tb_alfa'] = async () => { reached(); await gate; };
    const c2 = newBrand(db, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c2' });   // takes over c1 (it READ c1's claim), then stalls inside its brand-claim transaction
    await paused;
    T += S.LEASE_MS + 1;
    const c3 = await newBrand(db, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c3' });
    assert.strictEqual(c3.ok, true, `setup — c3 completes: ${JSON.stringify(c3)}`);
    assert.deepStrictEqual(await dropBrand(db, 'tb_alfa'), GONE('tb_alfa'), 'setup — the delete completed');
    const RET = retiredAll(db, 'tb_alfa', [c3.rid]);
    assert.deepStrictEqual(db.get('id_claims'), RET, 'setup — only the retired ids are left');
    go();
    const late = await c2;
    assert.ok(late.ok === false && ['lease_lost', 'id_taken'].includes(late.error), `🔴 ${L}: the superseded takeover is refused (${JSON.stringify(late)})`);
    assert.deepStrictEqual([db.get('id_claims'), db.get('brands'), db.get('rid_reservations'), db.get('brand_ops')], [RET, null, null, null], `🔴 ${L}: …and recreated nothing: the retired claims are exactly as the delete left them`);
    // the fence itself: a re-stamp that read incarnation X and finds NO claim says lease_lost (not id_taken) and writes nothing;
    // a holder that read none (prev null) still allocates
    const own = { kind: 'brand', brand_id: 'tb_zeta', op_id: 'opz' };
    assert.deepStrictEqual([await CLAIMS.claimId(db, 'tb_zeta', own, { inc: 'z2', seeded: true, restamp: true, prev: 'z1' }), db.get('id_claims/tb_zeta')], [{ ok: false, error: 'lease_lost' }, null], `🔴 ${L}: the writer's own answer`);
    assert.deepStrictEqual([await CLAIMS.claimId(db, 'tb_zeta', own, { inc: 'z2', seeded: true, restamp: true, prev: null }), db.get('id_claims/tb_zeta').inc], [{ ok: true, fresh: true }, 'z2'], `🔴 ${L}: nothing observed ⇒ a fresh claim`);
    assert.deepStrictEqual(await newBrand(db, 'tb_alfa', 'op2', 'Centro'), { ok: false, error: 'id_retired' }, `🔴 ${L}: the retired id is never created again`);
  });
  await cell('IC-STRAND-LISTED: a holder that never read a claim and allocates after it lost its lease (a later holder was refused and its rollback released the id) leaves a STRAND; after a DELETE it cannot — the id is retired (B13 S4) — fail closed: no call adopts it, not even the same op id; the owner\'s listing names it and writes nothing — there is no automated removal (owner 2026-12-06, Codex #658 / #680)', async (L) => {
    for (const first of [true, false]) {
      const who = first ? 'first holder' : 'takeover';
      const db = await seededWorld();
      // another brand already carries the NAME this create asks for: the later holder below is refused in the brand's own
      // transaction and rolls its claim back (branch-store undoCreate) — the one way a brand id is still released
      assert.ok((await S.createBrandWithDraft(db, { brandId: 'tb_rival', brandName: 'Marca tb_alfa', input: input('tb_rival', 'Centro'), opId: 'opR', callerUid: 'tbadmin', now: ++T, clock: () => T })).ok, 'setup — the rival brand of that name');
      if (!first) {
        db.failAfter['brand_ops/tb_alfa'] = true;   // c1 dies right after taking the lock: no claim was ever written
        await assert.rejects(newBrand(db, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c1' }), 'setup — c1 crashes before claiming');
        T += S.LEASE_MS + 1;
      }
      let go; const gate = new Promise((res) => { go = res; });
      let reached; const paused = new Promise((res) => { reached = res; });
      db.hooks['id_claims/tb_alfa'] = async () => { reached(); await gate; };
      const stalled = newBrand(db, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c2' });   // pauses inside its brand-claim transaction, having read NO claim
      await paused;
      T += S.LEASE_MS + 1;
      const c3 = await newBrand(db, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c3' });
      assert.deepStrictEqual([c3, claim(db, 'tb_alfa')], [{ ok: false, error: 'brand_name_taken' }, null], `setup — c3 takes the op over, is refused the name and rolls its claim back: ${JSON.stringify(c3)}`);
      go();
      const strand = { kind: 'brand', brand_id: 'tb_alfa', op_id: 'op1', inc: 'create_c2' };
      assert.deepStrictEqual([await stalled, claim(db, 'tb_alfa'), Object.keys(db.get('brands')), db.get('rid_reservations/tb_alfa_centro'), db.get('brand_ops')], [{ ok: false, error: 'lease_lost' }, strand, ['tb_rival'], null, null], `🔴 ${L} ${who}: the stale holder ends lease_lost; what it leaves is ONE claim nothing owns — no brand, no reservation, no lock`);
      // fail closed: nobody adopts another incarnation's claim
      const world0 = JSON.stringify([db.get('id_claims'), db.get('brands'), db.get('restaurants'), db.get('rid_reservations'), db.get('branch_op_ids')]);
      for (const [op, call] of [['op2', 'create_c4'], ['op1', 'create_c5']]) {
        assert.deepStrictEqual([await newBrand(db, 'tb_alfa', op, 'Centro', { callId: call }), JSON.stringify([db.get('id_claims'), db.get('brands'), db.get('restaurants'), db.get('rid_reservations'), db.get('branch_op_ids')]), db.get('brand_ops')],
          [{ ok: false, error: 'id_taken' }, world0, null], `🔴 ${L} ${who}: ${op} — id_taken, nothing created, the claim untouched (the same op id included: a claim belongs to the incarnation that wrote it)`);
      }
      // the owner's LISTING (list only, owner 2026-12-06): it names the strand and writes nothing — ever
      const io = { db, fsPage: async () => ({ ids: [], next: null }), keys: keysOf(db) };
      const whole = () => JSON.stringify([db.get('id_claims'), db.get('id_claims_meta'), db.get('brands'), db.get('restaurants'), db.get('rid_reservations'), db.get('branch_op_ids'), db.get('brand_ops')]);
      await db.ref('brand_ops/tb_otra').set({ lease: { call_id: 'x', until: T + 1000 } });
      assert.deepStrictEqual(await SEED.listStrands(io, { now: () => T }), { strands: [], kept_fs: [], in_progress: [], changed: [], writes_on: false, refused: 'writer_active', active: 1 }, `🔴 ${L} ${who}: a live brand lease ⇒ refused, nothing read`);
      await db.ref('brand_ops/tb_otra').remove();
      const w0 = whole();
      assert.deepStrictEqual([await SEED.listStrands(io, { now: () => T }), whole()], [{ strands: [{ id: 'tb_alfa', ...strand }], kept_fs: [], in_progress: [], changed: [], malformed: 0, writes_on: false }, w0], `🔴 ${L} ${who}: the listing names the strand (ids only) and writes NOTHING`);
    }
    // after a DELETE the same stale holder leaves NO strand (B13 S4): the id is retired, so its late claim is refused and writes nothing
    {
      const db = await seededWorld();
      let go; const gate = new Promise((res) => { go = res; });
      let reached; const paused = new Promise((res) => { reached = res; });
      db.hooks['id_claims/tb_alfa'] = async () => { reached(); await gate; };
      const stalled = newBrand(db, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c2' });   // read NO claim, pauses inside its brand-claim transaction
      await paused;
      T += S.LEASE_MS + 1;
      const c3 = await newBrand(db, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c3' });
      assert.strictEqual(c3.ok, true, `setup — c3 takes the op over and completes: ${JSON.stringify(c3)}`);
      assert.deepStrictEqual(await dropBrand(db, 'tb_alfa'), GONE('tb_alfa'), 'setup — the delete completed');
      const RET = retiredAll(db, 'tb_alfa', [c3.rid]);
      go();
      const late = await stalled;
      assert.ok(late.ok === false && ['lease_lost', 'id_taken'].includes(late.error), `🔴 ${L}: the stale holder is refused (${JSON.stringify(late)})`);
      assert.deepStrictEqual([db.get('id_claims'), db.get('brands'), db.get('rid_reservations'), db.get('brand_ops')], [RET, null, null, null], `🔴 ${L}: after a delete there is no strand: only the retired claims, untouched`);
      assert.deepStrictEqual((await SEED.listStrands({ db, fsPage: async () => ({ ids: [], next: null }), keys: keysOf(db) }, { now: () => T })).strands, [], `🔴 ${L}: a retired id is never listed as a strand`);
    }
    // what is never listed as a strand: a claim a live brand / draft / reservation owns, one whose id has a Firestore subtree
    const db = await seededWorld();
    const a = await newBrand(db, 'tb_viva', 'op1', 'Centro'); assert.ok(a.ok, 'setup');
    await db.ref('id_claims/tb_datos').set({ kind: 'location', brand_id: 'tb_x', op_id: 'op9', inc: 'i1' });
    await db.ref('id_claims/tb_suelta').set({ kind: 'location', brand_id: 'tb_x', op_id: 'op9', inc: 'i1' });
    const w1 = JSON.stringify([db.get('id_claims'), db.get('id_claims_meta')]);
    const r = await SEED.listStrands({ db, fsPage: async () => ({ ids: ['tb_datos'], next: null }), keys: keysOf(db) }, { now: () => T });
    assert.deepStrictEqual([r.strands.map((c) => c.id), r.kept_fs, r.in_progress, JSON.stringify([db.get('id_claims'), db.get('id_claims_meta')])], [['tb_suelta'], ['tb_datos'], [], w1],
      `🔴 ${L}: only the claim nothing owns is a strand — never the live brand's, its draft's rid, or one with Firestore data under its id; nothing written`);
    assert.strictEqual(typeof SEED.runRepair, 'undefined', `🔴 ${L}: there is no automated removal`);
  });
  await cell('IC-STRAND-NOT-RESUMABLE: a create that crashed HALF-WAY (its brand claim written, its brand record not yet) is still on record and resumable — the listing never calls its claims strands, with its lease expired too; the resume then completes it', async (L) => {
    const db = await seededWorld();
    db.failAfter['branch_op_ids/tb_alfa/op1'] = 3;
    await assert.rejects(newBrand(db, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c1' }), 'setup — the crash after the mapping took its rid');
    assert.deepStrictEqual([claim(db, 'tb_alfa').inc, db.get('brands'), db.get('brand_ops/tb_alfa/kind')], ['create_c1', null, 'create_draft'], 'setup — a brand claim with no brand record, the op on record');
    T += S.LEASE_MS + 1;
    const io = { db, fsPage: async () => ({ ids: [], next: null }), keys: keysOf(db) };
    const r = await SEED.listStrands(io, { now: () => T });
    assert.deepStrictEqual([r.strands, r.in_progress, r.refused], [[], ['tb_alfa'], undefined], `🔴 ${L}: the half-built create's claim is IN PROGRESS, not a strand`);
    // the op record gone but its mapping left (the same op can still be re-run): still not a strand
    const op = db.get('brand_ops/tb_alfa'); await db.ref('brand_ops/tb_alfa').remove();
    const r2 = await SEED.listStrands(io, { now: () => T });
    assert.deepStrictEqual([r2.strands, r2.in_progress], [[], ['tb_alfa']], `🔴 ${L}: the op's mapping alone keeps it off the strand list`);
    await db.ref('brand_ops/tb_alfa').set(op);
    // the mirror — the mapping gone and the op record left (where a refusal's undo stops if it crashes after releasing the mapping): the
    // operation record alone keeps it off the strand list
    const map = db.get('branch_op_ids/tb_alfa'); await db.ref('branch_op_ids/tb_alfa').remove();
    const r3 = await SEED.listStrands(io, { now: () => T });
    assert.deepStrictEqual([r3.strands, r3.in_progress], [[], ['tb_alfa']], `🔴 ${L}: the operation record alone keeps it off the strand list`);
    await db.ref('branch_op_ids/tb_alfa').set(map);
    const done = await newBrand(db, 'tb_alfa', 'op1', 'Centro', { callId: 'create_c2' });
    assert.ok(done.ok, `🔴 ${L}: the resume completes: ${JSON.stringify(done)}`);
    assert.deepStrictEqual((await SEED.listStrands(io, { now: () => T })).in_progress, [], `🔴 ${L}: completed — owned, nothing loose`);
  });
  await cell('IC-STRAND-SECOND-READ: a create that COMPLETES while the listing is reading (its brand not there when brands were read, its claim there when claims were read) is never called a strand — every candidate is classified on a second read of its own claim and evidence (Codex #684)', async (L) => {
    const db = await seededWorld();
    const base = keysOf(db); let made = null;
    const keys = async (root) => { if (root === 'id_claims' && !made) made = await newBrand(db, 'tb_nueva', 'opN', 'Centro'); return base(root); };   // brands, mappings and reservations are already read
    const r = await SEED.listStrands({ db, fsPage: async () => ({ ids: [], next: null }), keys }, { now: () => T });
    assert.ok(made && made.ok, 'setup — the create completed between the reads');
    assert.deepStrictEqual([r.strands, r.in_progress, r.changed], [[], ['tb_nueva'], []], `🔴 ${L}: the brand that appeared meanwhile is not a strand`);
    // a claim that is released between the first read and the second is reported as changed, never as a strand
    const db2 = await seededWorld();
    await db2.ref('id_claims/tb_suelta').set({ kind: 'location', brand_id: 'tb_x', op_id: 'op9', inc: 'i1' });
    const keys2 = keysOf(db2); const ref2 = db2.ref.bind(db2); let did = false;
    db2.ref = (pth) => { if (pth === 'brand_ops/tb_x' && !did) { did = true; ref2('id_claims/tb_suelta/inc').set('i2'); } return ref2(pth); };   // the candidate's second read has begun: after the discovery
    const r2 = await SEED.listStrands({ db: db2, fsPage: async () => ({ ids: [], next: null }), keys: keys2 }, { now: () => T });
    assert.deepStrictEqual([r2.strands, r2.in_progress, r2.changed], [[], [], ['tb_suelta']], `🔴 ${L}: a claim that changed since it was read is «changed»`);
  });
  await cell('IC-HELD-BY-ANOTHER: a candidate whose reservation ANOTHER writer holds with no claim (the pre-A0 writer, run after the seed — the rollout forbids it) is never taken or claimed: not by another op of the same brand, not by the same op id of another brand', async (L) => {
    const OLD = preA0Store();
    // (1) same brand, another op: two names with one rid stem
    const db = await seededWorld();
    assert.ok((await newBrand(db, 'tb_gama', 'op1', 'Casa')).ok, 'setup — the brand');
    const sq = ridCandidates('tb_gama', 'Plaza Comercial Norte', 3);
    assert.strictEqual(ridCandidates('tb_gama', 'Plaza Comercial Sur', 3)[0], sq[0], 'setup — both names share the stem');
    const o = await OLD.createDraft(db, { input: input('tb_gama', 'Plaza Comercial Norte'), opId: 'opOld', callerUid: 'tbadmin', now: ++T, clock: () => T });
    assert.deepStrictEqual([o, claim(db, sq[0])], [{ ok: true, rid: sq[0] }, null], 'setup — the old writer reserved the stem and claimed nothing');
    const n = await newDraft(db, 'tb_gama', 'op2', 'Plaza Comercial Sur');
    assert.deepStrictEqual([n, claim(db, sq[0]), db.get(`rid_reservations/${sq[0]}`).op_id, owner(db, sq[1])], [{ ok: true, rid: sq[1] }, null, 'opOld', { kind: 'location', brand_id: 'tb_gama', op_id: 'op2' }],
      `🔴 ${L}: another op of the brand walks past the held candidate, claiming only its own`);
    // (2) another brand, the SAME op id: two brand ids with one rid base
    const [A, B] = ['abcdefghijklmnopqrst_a', 'abcdefghijklmnopqrst_b'];
    const sb = ridCandidates(B, 'Centro', 3);
    assert.strictEqual(ridCandidates(A, 'Centro', 3)[0], sb[0], 'setup — both brands share the rid base');
    const d2 = await seededWorld();
    for (const [b, nm] of [[A, 'Casa A'], [B, 'Casa B']]) assert.ok((await newBrand(d2, b, `mk_${b}`, nm)).ok, `setup — brand ${b}`);
    const oa = await OLD.createDraft(d2, { input: input(A, 'Centro'), opId: 'same_op', callerUid: 'tbadmin', now: ++T, clock: () => T });
    assert.deepStrictEqual([oa, claim(d2, sb[0])], [{ ok: true, rid: sb[0] }, null], 'setup — the old writer reserved the shared candidate for A');
    const nb = await newDraft(d2, B, 'same_op', 'Centro');
    assert.deepStrictEqual([nb, claim(d2, sb[0]), d2.get(`rid_reservations/${sb[0]}`).brand_id, owner(d2, sb[1])], [{ ok: true, rid: sb[1] }, null, A, { kind: 'location', brand_id: B, op_id: 'same_op' }],
      `🔴 ${L}: the same op id of ANOTHER brand walks past it too`);
  });
  await cell('IC-SEED-OWNED-BRAND: a never-opened brand the SEED claimed (two drafts: its creating op is not recoverable) has its id RETIRED when its last draft is deleted — the seed\'s claim included (Codex #620 P2-3; B13 S4)', async (L) => {
    const src = await seededWorld();
    const a = await newBrand(src, 'tb_alfa', 'op1'); const b = await newDraft(src, 'tb_alfa', 'op2', 'Norte');
    assert.ok(a.ok && b.ok, 'setup — a brand with two drafts');
    const w = JSON.parse(JSON.stringify(src.get(''))); delete w.id_claims; delete w.id_claims_meta;
    const db = fakeRtdb(w, { strict: true }); await seedIdClaims(db);
    assert.deepStrictEqual(claim(db, 'tb_alfa'), { kind: 'brand', brand_id: 'tb_alfa', op_id: 'seed', inc: 'seed' }, 'setup — the brand is claimed under the seed op');
    assert.deepStrictEqual(await drop(db, 'tb_alfa', b.rid), { ok: true }, `🔴 ${L}: the second draft`);
    assert.deepStrictEqual([claim(db, b.rid), bare(claim(db, 'tb_alfa'))], [null, { kind: 'brand', brand_id: 'tb_alfa', op_id: 'seed' }], `🔴 ${L}: its rid is free; the brand keeps its id while it exists`);
    assert.deepStrictEqual(await dropBrand(db, 'tb_alfa'), GONE('tb_alfa'), `🔴 ${L}: the brand delete (its last draft goes with it)`);
    assert.deepStrictEqual([db.get('brands/tb_alfa'), db.get('id_claims')], [null, retiredAll(db, 'tb_alfa', [a.rid])], `🔴 ${L}: the brand is gone; the seed's claims on its id and on its rid became retired claims, every other claim is gone`);
    assert.deepStrictEqual([await newBrand(db, 'tb_alfa', 'op9'), (await newBrand(db, 'tb_beta', 'op9')).ok], [{ ok: false, error: 'id_retired' }, true], `🔴 ${L}: the id is never used again; another id is created as before`);
  });
  await cell('IC-DELETE-FOLLOWS: the rid\'s claim goes with the DRAFT that was deleted — also when its reservation is already missing; it stays only while another writer\'s reservation occupies the rid (Codex #620 P2-4)', async (L) => {
    const db = await seededWorld();
    await newBrand(db, 'tb_alfa', 'op1');
    const b = await newDraft(db, 'tb_alfa', 'op2', 'Norte'); const c = await newDraft(db, 'tb_alfa', 'op3', 'Sur');
    await db.ref(`rid_reservations/${b.rid}`).remove();   // FAULT: the reservation is gone, the draft and the claim are not
    assert.deepStrictEqual(await drop(db, 'tb_alfa', b.rid), { ok: true }, `🔴 ${L}: delete without a reservation`);
    assert.deepStrictEqual([db.get(`restaurants/${b.rid}`), claim(db, b.rid)], [{ draft_seq: 1 }, null], `🔴 ${L}: no claim is left on a rid nothing holds (the node keeps only its delete count)`);
    await db.ref(`rid_reservations/${c.rid}`).set({ op_id: 'opOld', brand_id: 'tb_otra', inc: 'c0' });   // FAULT: another writer's reservation on the rid
    assert.deepStrictEqual(await drop(db, 'tb_alfa', c.rid), { ok: true }, `🔴 ${L}: delete under a foreign reservation`);
    assert.deepStrictEqual([db.get(`restaurants/${c.rid}`), owner(db, c.rid)], [{ draft_seq: 1 }, { kind: 'location', brand_id: 'tb_alfa', op_id: 'op3' }], `🔴 ${L}: the rid is still occupied, so it stays claimed`);
  });
  await cell('IC-REFUSAL-NAME: a branch refused name_taken leaves NOTHING — no mapping, no claim — and its op id can be used again (Codex #620 P2-5)', async (L) => {
    const db = await seededWorld();
    await newBrand(db, 'tb_alfa', 'op1', 'Centro');
    const before = world(db);
    assert.deepStrictEqual(await newDraft(db, 'tb_alfa', 'opN', 'centro'), { ok: false, error: 'name_taken' }, `🔴 ${L}`);
    assert.strictEqual(world(db), before, `🔴 ${L}: the world is exactly as before`);
    assert.ok((await newDraft(db, 'tb_alfa', 'opN', 'Norte')).ok, `🔴 ${L}: the same op id, another name`);
  });
  await cell('IC-REFUSAL-EXHAUSTED: a NEW brand refused rid_exhausted leaves NOTHING — its brand claim, its mapping and its name are released (Codex #620 P2-5)', async (L) => {
    const db = await seededWorld();
    const seq = ridCandidates('tb_full', 'Centro');
    for (let i = 0; i < seq.length; i += 1) assert.ok((await newBrand(db, seq[i], `op${i}`, 'Uno')).ok, `setup — a brand on candidate ${i}`);   // every candidate is another tenant's brand id
    const before = world(db);
    assert.deepStrictEqual(await newBrand(db, 'tb_full', 'op1', 'Centro'), { ok: false, error: 'rid_exhausted' }, `🔴 ${L}`);
    assert.deepStrictEqual([claim(db, 'tb_full'), db.get('branch_op_ids/tb_full'), db.get('brand_branch_names/tb_full'), db.get('brands/tb_full')], [null, null, null, null], `🔴 ${L}: no claim, mapping, name or brand`);
    assert.strictEqual(world(db), before, `🔴 ${L}: the world is exactly as before`);
    assert.ok((await newBrand(db, 'tb_full', 'op1', 'Norte')).ok, `🔴 ${L}: the brand id and the op id can be used again`);
  });
  await cell('IC-REFUSAL-BRAND-EXISTS: a brand record that appears under the id mid-create — the rid side is rolled back whole (reservation, claim, name, mapping); the brand id, now occupied, stays claimed', async (L) => {
    const db = await seededWorld();
    const cand = ridCandidates('tb_delta', 'Centro', 1)[0];
    db.hooks.brands = async () => {   // FAULT (before the ONE transaction on `brands` that creates the record): the legacy brand seed (a real writer that takes no claim) lands inside the create
      await db.ref('restaurants/tb_delta/identity').set(FOUNDER);
      const p = BS.planSeedLegacy({ rid: 'tb_delta', identity: FOUNDER, existing: null, nowMs: ++T }); assert.ok(p.ok && (await BS.applySeedLegacy(db, p)).ok, 'setup — the legacy brand');
    };
    assert.deepStrictEqual(await newBrand(db, 'tb_delta', 'op1', 'Centro', { callId: 'create_c1' }), { ok: false, error: 'brand_exists' }, `🔴 ${L}`);
    assert.deepStrictEqual([db.get(`rid_reservations/${cand}`), claim(db, cand), db.get('branch_op_ids/tb_delta/op1'), db.get(`restaurants/${cand}`)], [null, null, null, null], `🔴 ${L}: nothing of the rid side is left`);
    assert.deepStrictEqual(owner(db, 'tb_delta'), { kind: 'brand', brand_id: 'tb_delta', op_id: 'op1' }, `🔴 ${L}: the brand id IS in use — its claim is not released`);
  });
  await cell('IC-CONTRADICTION-KEEPS: a refusal that found ANOTHER writer\'s record where this op\'s ownership says none can be removes nothing — the occupied id stays protected', async (L) => {
    const db = await seededWorld();
    const a = await newBrand(db, 'tb_alfa', 'op1');
    assert.ok(await CLAIMS.releaseClaim(db, a.rid, claim(db, a.rid)), 'setup — release');
    assert.ok((await CLAIMS.claimId(db, a.rid, { kind: 'location', brand_id: 'tb_otra', op_id: 'opZ' }, { inc: 'r1' })).ok, 'setup — a rival holds the rid');
    const before = world(db);
    assert.deepStrictEqual(await newBrand(db, 'tb_alfa', 'op1'), { ok: false, error: 'id_taken' }, `🔴 ${L}`);
    assert.strictEqual(world(db), before, `🔴 ${L}: no claim, reservation, mapping, name or draft was touched`);
  });
  await cell('IC-MARKER-ONCE: one create reads the seeded marker ONCE, however many ids it claims; a claim made outside a create still checks it (Codex #620 P3-7)', async (L) => {
    const db = await seededWorld();
    let reads = 0; const ref0 = db.ref;
    db.ref = (p) => { if (p === CLAIMS.SEEDED_PATH) reads += 1; return ref0(p); };
    const a = await newBrand(db, 'tb_alfa', 'op1');
    assert.deepStrictEqual([a.ok, Object.keys(db.get('id_claims')).length, reads], [true, 2, 1], `🔴 ${L}: two claims, one marker read`);
    assert.ok((await CLAIMS.claimId(db, 'tb_suelta', { kind: 'brand', brand_id: 'tb_suelta', op_id: 'opS' }, { inc: 'c1' })).ok, `🔴 ${L}: a standalone claim`);
    assert.strictEqual(reads, 2, `🔴 ${L}: …reads the marker itself`);
  });

  await cell('IC-BRAND-INVALID-UNDONE: a new brand whose record the validator refuses (the record already carries founding_rid, S2) is undone completely — no claim, reservation, name, mapping, brand or draft is left, and the same ids are free for the next create (A0 composed onto S2)', async (L) => {
    // the refusal cannot be reached with real inputs (every generated rid is a valid id), so the validator here is the REAL one made STRICTER
    const bm = require.resolve('../brands/brand-model'); const bs = require.resolve('./branch-store');
    const real = require(bm); const keptBs = require.cache[bs]; const seen = [];
    require.cache[bm].exports = { ...real, validateBrand: (id, rec, prev) => { seen.push(rec); return rec && rec.name === 'Marca tb_rota' ? { ok: false, errors: ['refused by the test'] } : real.validateBrand(id, rec, prev); } };
    delete require.cache[bs];
    let r; const db = await seededWorld();
    try {
      r = await require(bs).createBrandWithDraft(db, { brandId: 'tb_rota', brandName: 'Marca tb_rota', input: input('tb_rota', 'Centro'), opId: 'opR', callerUid: 'tbadmin', now: ++T, clock: () => T });
    } finally { require.cache[bm].exports = real; require.cache[bs] = keptBs; }
    assert.deepStrictEqual([r.ok, r.error], [false, 'brand_invalid'], `setup — refused: ${JSON.stringify(r)}`);
    assert.strictEqual(seen.length && seen[seen.length - 1].founding_rid, 'tb_rota_centro', 'setup — the refused record carried founding_rid');
    const left = {}; for (const pth of ['id_claims/tb_rota', 'id_claims/tb_rota_centro', 'rid_reservations/tb_rota_centro', 'brand_branch_names/tb_rota', 'branch_op_ids/tb_rota', 'brands/tb_rota', 'restaurants/tb_rota_centro']) { const v = (await db.ref(pth).once('value')).val(); if (v != null) left[pth] = v; }
    assert.deepStrictEqual(left, {}, `🔴 ${L}: everything the create took is released`);
    const again = await newBrand(db, 'tb_rota', 'opR2', 'Centro');
    assert.deepStrictEqual([again.ok, again.rid], [true, 'tb_rota_centro'], `🔴 ${L}: the ids are free again: ${JSON.stringify(again)}`);
    assert.strictEqual((await db.ref('brands/tb_rota/founding_rid').once('value')).val(), 'tb_rota_centro', `🔴 ${L}: and the new brand records its founding branch`);
  });

  finished = true;
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`id-claims: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
