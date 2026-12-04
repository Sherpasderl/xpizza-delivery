'use strict';
// G7a A0 (PLAN-5f-G7a-catalog-foundation r2 §5) — the owner's id-claim seed: the plan over a world the REAL writers built, and the apply.
// The strongest cell: the seed reproduces, for a world created by the real writers, EXACTLY the claims those writers hold — so a
// replay of an op that ran before the seed is still recognised as the owner afterwards.
// Run: node tools/id-claims-seed-core.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { fakeRtdb } = require('../test/_fake-rtdb-sdk');
const S = require('../branches/branch-store');
const { ridCandidates } = require('../branches/rid-alloc');
const BS = require('../brands/brand-store');
const C = require('./id-claims-seed-core');
const { keysOf } = require('../test/_seed-id-claims');

process.on('unhandledRejection', (e) => { const m = /(SEED-[A-Z0-9-]+)/.exec(String((e && e.message) || '')); if (m) console.error(`✗ ${m[1]}`); console.error(e); process.exit(1); });
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let T = 1_800_000_000_000;
const DAY = { open: true, start: '11:00', end: '22:00' };
const H7 = { sun: DAY, mon: { open: false }, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY };
const input = (b, name) => ({ brand_id: b, location_name: name, phone: '+50499990000', hours: H7, prep_default_min: 20 });
const FOUNDER = { name: 'Fundadora', location_name: 'Casa', phone: '+50499990009', hours: H7, prep_default_min: 20, hub_lat: 15.5, hub_lng: -88.0, address_line: 'Calle 9',
  zone: { type: 'circle', radius_km: 5 }, delivery_radius_km: 5, whatsapp_instance: '', whatsapp_enabled: false, active: true, active_changed_at: 1, version: 4 };
// who owns each id, without the incarnation (the seed stamps its own: 'seed')
const bare = (m) => Object.fromEntries(Object.entries(m || {}).map(([id, c]) => [id, { kind: c.kind, brand_id: c.brand_id, op_id: c.op_id }]));
const seedInc = (m) => Object.fromEntries(Object.entries(bare(m)).map(([id, c]) => [id, { ...c, inc: 'seed' }]));
const planOf = (db, fsIds = []) => C.planSeed({ brands: db.get('brands'), restaurants: db.get('restaurants'), reservations: db.get('rid_reservations'), opMaps: db.get('branch_op_ids'), fsIds, claims: db.get('id_claims') });

(async () => {
  // a world as it stands BEFORE the claims exist: two founders (the real legacy seed) + a new brand with a materialized branch and a
  // second draft (the real lifecycle writers, run on a seeded copy), then the claims and the marker stripped away
  const db = fakeRtdb({ platform_config: { service_bounds: { min_lat: 13, max_lat: 17, min_lng: -90, max_lng: -83 } } }, { strict: true });
  for (const rid of ['tb_fund1', 'tb_fund2']) {
    await db.ref(`restaurants/${rid}/identity`).set(FOUNDER);
    const p = BS.planSeedLegacy({ rid, identity: FOUNDER, existing: null, nowMs: ++T }); assert.ok(p.ok && (await BS.applySeedLegacy(db, p)).ok, 'setup founder');
  }
  assert.ok((await C.applySeed(db, planOf(db), { now: () => ++T })).seeded, 'setup seed');
  const a = await S.createBrandWithDraft(db, { brandId: 'tb_alfa', brandName: 'Alfa', input: input('tb_alfa', 'Centro'), opId: 'op1', callerUid: 'tbadmin', now: ++T, clock: () => T });
  assert.ok(a.ok && (await S.materializeBranch(db, { rid: a.rid, location: { hub: { lat: 15.51, lng: -88.03 }, address_line: 'Blvd 1' }, now: ++T, clock: () => T })).ok, 'setup alfa');
  // a second brand with TWO ops (two draft-only reserved rids): which op created the brand can no longer be told from the records
  const b1 = await S.createBrandWithDraft(db, { brandId: 'tb_beta', brandName: 'Beta', input: input('tb_beta', 'Centro'), opId: 'op1', callerUid: 'tbadmin', now: ++T, clock: () => T }); assert.ok(b1.ok, 'setup beta');
  const b = await S.createDraft(db, { input: input('tb_beta', 'Norte'), opId: 'op2', callerUid: 'tbadmin', now: ++T, clock: () => T }); assert.ok(b.ok, 'setup draft');
  // …and an op that CRASHED right after its rid reservation landed (the real writer, cut by the fake's crash seam): the rid is held
  // by a reservation alone — no draft yet, the brand does not list it, the mapping has only a candidate
  const crashRid = ridCandidates('tb_beta', 'Oeste', 1)[0];
  db.failAfter[`rid_reservations/${crashRid}`] = true;
  await assert.rejects(S.createDraft(db, { input: input('tb_beta', 'Oeste'), opId: 'op9', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'setup — the crash');
  assert.deepStrictEqual([db.get(`rid_reservations/${crashRid}`).op_id, db.get(`restaurants/${crashRid}`)], ['op9', null], 'setup — a reservation with no draft');
  const writersClaims = db.get('id_claims');
  const preSeed = () => { const w = JSON.parse(JSON.stringify(db.get(''))); delete w.id_claims; delete w.id_claims_meta; return fakeRtdb(w, { strict: true }); };
  await db.ref('id_claims').set(null); await db.ref('id_claims_meta').set(null);
  const FS = ['tb_fund1', 'tb_fund2', 'tb_alfa', 'tb_beta'];
  // the one difference the seed is allowed: a brand with several ops is claimed under the seed op (its creating op is not recoverable)
  const expected = seedInc({ ...writersClaims, tb_beta: { kind: 'brand', brand_id: 'tb_beta', op_id: 'seed' } });

  // ── 1. the plan ──
  {
    const plan = planOf(db, FS);
    assert.deepStrictEqual([plan.conflicts, plan.uncovered, plan.already], [[], [], 0], 'SEED-PLAN: clean');
    assert.deepStrictEqual(plan.claims, expected, 'SEED-SAME-AS-WRITERS: the seed claims what the real writers hold — every rid for its own op, a single-op brand for its creating op');
    assert.deepStrictEqual([writersClaims.tb_beta.op_id, plan.claims.tb_beta.op_id], ['op1', 'seed'], 'SEED-PLAN: a brand whose creating op cannot be told apart is claimed under the seed op (its old create op then replays as refused — never guessed)');
    const pc = bare(plan.claims);
    assert.deepStrictEqual([...new Set(Object.values(plan.claims).map((c) => c.inc))], ['seed'], 'SEED-PLAN: every seeded claim carries the seed\'s own incarnation');
    assert.deepStrictEqual([pc.tb_fund1, pc.tb_alfa, pc[a.rid], pc[b1.rid], pc[b.rid], pc[crashRid]],
      [{ kind: 'brand', brand_id: 'tb_fund1', op_id: 'seed' }, { kind: 'brand', brand_id: 'tb_alfa', op_id: 'op1' }, { kind: 'location', brand_id: 'tb_alfa', op_id: 'op1' }, { kind: 'location', brand_id: 'tb_beta', op_id: 'op1' }, { kind: 'location', brand_id: 'tb_beta', op_id: 'op2' }, { kind: 'location', brand_id: 'tb_beta', op_id: 'op9' }], 'SEED-PLAN: a founder is ONE claim (brand); a materialized rid, each draft-only rid and a rid held by a reservation alone are claimed for their op');
    assert.deepStrictEqual(C.summary(plan), { to_claim: 8, brands: 4, locations: 4, already_claimed: 0, conflicts: 0, uncovered: 0 }, 'SEED-PLAN: the counts the CLI prints (4 brands — two founders, each ONE claim — and 4 non-legacy rids)');
  }
  ok('the plan claims every occupied id — brands, a materialized branch, a draft-only reserved rid — exactly as the real writers hold them');

  // ── 2. what blocks it: two tenants on one id, an existing claim that differs, a Firestore subtree nobody accounts for ──
  {
    const two = fakeRtdb(JSON.parse(JSON.stringify(db.get(''))), { strict: true });
    await two.ref(`brands/tb_fund2/locations/${a.rid}`).set('member');
    assert.deepStrictEqual(planOf(two).conflicts, [{ id: a.rid, why: 'two_brands' }], 'SEED-CONFLICT: an id two brands list');
    assert.strictEqual(planOf(two).claims[a.rid], undefined, 'SEED-CONFLICT: nothing planned for it');
    const differs = fakeRtdb({ ...JSON.parse(JSON.stringify(db.get(''))), id_claims: { tb_alfa: { kind: 'location', brand_id: 'tb_otra', op_id: 'x' }, tb_ghost: { kind: 'brand', brand_id: 'tb_ghost', op_id: 'x' } } }, { strict: true });
    assert.deepStrictEqual(planOf(differs).conflicts, [{ id: 'tb_alfa', why: 'claim_differs' }, { id: 'tb_ghost', why: 'claim_without_owner' }], 'SEED-CONFLICT: a claim that differs / a claim nothing owns');
    assert.deepStrictEqual(planOf(db, [...FS, 'tb_huerfano']).uncovered, ['tb_huerfano'], 'SEED-UNCOVERED: a Firestore subtree (even under a missing parent) no brand or location accounts for');
    for (const [w, fsIds] of [[two, []], [differs, []], [db, ['tb_huerfano']]]) {
      const copy = fakeRtdb(JSON.parse(JSON.stringify(w.get(''))), { strict: true });
      const r = await C.applySeed(copy, planOf(copy, fsIds), { now: () => ++T });
      assert.deepStrictEqual([r.seeded, copy.get('id_claims_meta')], [false, null], 'SEED-NOT-CLEAN: the marker is never written while a conflict or an uncovered id stands');
    }
  }
  ok('a conflict (two brands, a differing or ownerless claim) or an uncovered Firestore id is reported and blocks the marker');

  // ── 3. apply: create-once, then the marker; idempotent ──
  const stalePlan = planOf(db, FS); const staleWorld = preSeed();   // for the stale-plan cell below: a plan taken BEFORE the seed
  {
    const r = await C.applySeed(db, planOf(db, FS), { now: () => 777 });
    assert.deepStrictEqual(r, { written: 8, kept: 0, conflicts: 0, seeded: true }, 'SEED-APPLY');
    assert.deepStrictEqual([db.get('id_claims'), db.get('id_claims_meta/seeded')], [expected, { at: 777, claims: 8 }], 'SEED-APPLY: the claims and the marker');
    const again = planOf(db, FS);
    assert.deepStrictEqual([C.summary(again).to_claim, again.already, await C.applySeed(db, again, { now: () => 999 })], [0, 8, { written: 0, kept: 0, conflicts: 0, seeded: true }], 'SEED-IDEMPOTENT');
    assert.strictEqual(db.get('id_claims_meta/seeded/at'), 777, 'SEED-IDEMPOTENT: the marker is create-once');
    // and the ops that ran before the seed are still their ids' owners — the crashed one first (its lease has run out: it resumes)
    T += S.LEASE_MS + 1;
    assert.deepStrictEqual(await S.createDraft(db, { input: input('tb_beta', 'Oeste'), opId: 'op9', callerUid: 'tbadmin', now: ++T, clock: () => T }), { ok: true, rid: crashRid }, 'SEED-REPLAY: an op that crashed at its reservation before the seed resumes as the owner of that rid');
    assert.deepStrictEqual(await S.createDraft(db, { input: input('tb_beta', 'Norte'), opId: 'op2', callerUid: 'tbadmin', now: ++T, clock: () => T }), { ok: true, rid: b.rid }, 'SEED-REPLAY: a pre-seed op replays as the owner');
    const c = await S.createDraft(db, { input: input('tb_beta', 'Sur'), opId: 'op3', callerUid: 'tbadmin', now: ++T, clock: () => T }); assert.ok(c.ok, `SEED-REPLAY: creation is open after the seed: ${JSON.stringify(c)}`);
  }
  ok('apply writes each claim create-once and then the marker; a second run changes nothing; pre-seed ops still own their ids');

  // ── 3b. a STALE plan never overwrites: the plan was taken before the seed; by the time it is applied another run has seeded, a
  // draft was deleted and its id became another tenant's brand (all through the real writers) ──
  {
    const w = staleWorld;
    assert.ok((await C.applySeed(w, planOf(w, FS), { now: () => 1 })).seeded, 'setup — the other run seeds');
    T += S.LEASE_MS + 1;   // the crashed op's lease on tb_beta has run out: it resumes and completes, freeing the brand
    assert.ok((await S.createDraft(w, { input: input('tb_beta', 'Oeste'), opId: 'op9', callerUid: 'tbadmin', now: ++T, clock: () => T })).ok, 'setup — the crashed op resumes');
    const del = await S.deleteBranchDraft(w, { rid: b.rid, brandId: 'tb_beta', now: ++T, clock: () => T }); assert.ok(del.ok, `setup — delete the draft: ${JSON.stringify(del)}`);
    const nb = await S.createBrandWithDraft(w, { brandId: b.rid, brandName: 'Otra', input: input(b.rid, 'Centro'), opId: 'opN', callerUid: 'tbadmin', now: ++T, clock: () => T }); assert.ok(nb.ok, `setup — the id becomes a brand: ${JSON.stringify(nb)}`);
    const holder = { kind: 'brand', brand_id: b.rid, op_id: 'opN' };
    const r = await C.applySeed(w, stalePlan, { now: () => 2 });
    assert.deepStrictEqual([bare({ x: w.get(`id_claims/${b.rid}`) }).x, r.conflicts, r.seeded], [holder, 1, false], 'SEED-STALE-PLAN: a claim that exists is never overwritten — the stale plan reports a conflict and the id stays with its holder');
  }
  ok('a stale plan applied after the world moved never overwrites a claim');

  // ── 4. the CLI: strict args, the project first, and what it reads / writes ──
  assert.deepStrictEqual([C.parseArgs([]), C.parseArgs(['--project', 'p', '--apply']), C.parseArgs(['--project=p'])], [{ ok: true, apply: false }, { ok: true, apply: true }, { ok: true, apply: false }], 'SEED-ARGS');
  for (const bad of [['--force'], ['+50499991234'], ['--apply', 'x']]) { const r = C.parseArgs(bad); assert.ok(r.ok === false && !JSON.stringify(r).includes('9999') && !JSON.stringify(r).includes('force'), 'SEED-ARGS-REFUSED: refused with a fixed text'); }
  const cli = fs.readFileSync(path.join(__dirname, 'id-claims-seed.js'), 'utf8');
  assert.ok(cli.indexOf('requireProject({ requireFlag: true })') > 0 && cli.indexOf('requireProject({ requireFlag: true })') < cli.indexOf('initializeApp'), 'SEED-PROJECT-FIRST');
  assert.deepStrictEqual(cli.match(/\.(set|update|remove|push|transaction)\(/g), null, 'SEED-CLI-NO-WRITE: the CLI itself writes nothing — only applySeed does, behind --apply');
  assert.ok((cli.match(/runSeed\(/g) || []).length === 1 && cli.includes('{ apply: parsed.apply }') && !/apply: true/.test(cli), 'SEED-DRY-RUN-DEFAULT: ONE run, applying only when --apply was parsed');
  assert.ok(cli.includes("refused === 'writes_enabled'") && cli.includes('keys: shallowKeys(app)'), 'SEED-CLI-SWITCH: the CLI reports the switch refusal and lists keys shallow');
  {
    // the ONE path the CLI and the test worlds share: read → plan → apply
    const FSOF = (ids) => ({ collection: (c) => { assert.strictEqual(c, 'restaurants'); return { listDocuments: async () => ids.map((id) => ({ id })) }; } });
    const fresh = () => { const w = fakeRtdb(JSON.parse(JSON.stringify(db.get(''))), { strict: true }); return w; };
    const held = JSON.parse(JSON.stringify(db.get('id_claims'))); const HN = Object.keys(held).length;   // what the seed + the real writers hold by now
    const dry = fresh(); await dry.ref('id_claims').remove(); await dry.ref('id_claims_meta').remove(); const before = JSON.stringify(dry.get(''));
    const d = await C.runSeed({ db: dry, fs: FSOF(FS), keys: keysOf(dry) });
    assert.deepStrictEqual([d.result, C.summary(d.plan).to_claim, JSON.stringify(dry.get(''))], [null, HN, before], 'SEED-RUN-DRY: the default run plans and writes nothing');
    const dirty = await C.runSeed({ db: dry, fs: FSOF([...FS, 'tb_huerfano']), keys: keysOf(dry) }, { apply: true });
    assert.deepStrictEqual([dirty.result, dirty.plan.uncovered, JSON.stringify(dry.get(''))], [null, ['tb_huerfano'], before], 'SEED-RUN-NOT-CLEAN: an applying run with an uncovered id writes NOTHING — not even the clean claims');
    // ── the write switch: no writer may run while the seed does (Codex #620 P1-2) ──
    await dry.ref(C.WRITES_SWITCH).set(true); const onBefore = JSON.stringify(dry.get(''));
    const onDry = await C.runSeed({ db: dry, fs: FSOF(FS), keys: keysOf(dry) });
    assert.deepStrictEqual([onDry.writes_on, onDry.result, C.summary(onDry.plan).to_claim], [true, null, HN], 'SEED-SWITCH-ON: a dry run still plans, and says the switch is ON');
    const onApply = await C.runSeed({ db: dry, fs: FSOF(FS), keys: keysOf(dry) }, { apply: true });
    assert.deepStrictEqual([onApply.refused, onApply.result, JSON.stringify(dry.get(''))], ['writes_enabled', null, onBefore], 'SEED-SWITCH-ON: --apply with the write switch ON is refused — not one claim, no marker');
    await dry.ref(C.WRITES_SWITCH).set(false);
    {
      // the switch is turned ON while the claims are being written: the discovery may be stale — the marker is NOT written
      const mid = fakeRtdb(JSON.parse(JSON.stringify(dry.get(''))), { strict: true });
      mid.hooks[`id_claims/${FS[0]}`] = async () => { await mid.ref(C.WRITES_SWITCH).set(true); };
      const m = await C.runSeed({ db: mid, fs: FSOF(FS), keys: keysOf(mid) }, { apply: true });
      assert.deepStrictEqual([m.refused, m.result.seeded, mid.get('id_claims_meta')], ['writes_enabled', false, null], 'SEED-SWITCH-MID: a writer enabled mid-run — no marker (creation stays closed; run again with the switch OFF)');
    }
    // ── bounded discovery, once, and still complete (Codex #620 P2-6) ──
    {
      const w = fakeRtdb(JSON.parse(JSON.stringify(dry.get(''))), { strict: true });
      const ROOTS = ['brands', 'branch_op_ids', 'rid_reservations', 'id_claims', 'restaurants'];
      const listed = []; const read = []; const ref0 = w.ref; const k0 = keysOf(w);
      const keys = async (p) => { const out = await k0(p); listed.push(p); return out; };
      let counting = true; w.ref = (p) => { if (counting) read.push(p); return ref0(p); };
      const r = await C.runSeed({ db: w, fs: FSOF(FS), keys }, { apply: true, now: () => 556 });
      counting = false;
      assert.ok(r.result && r.result.seeded, `SEED-BOUNDED: setup — the run seeds: ${JSON.stringify(r.result)}`);
      assert.deepStrictEqual(listed.slice().sort(), ROOTS.slice().sort(), 'SEED-ONCE: each root is listed exactly once per run (keys only)');
      assert.deepStrictEqual(read.filter((p) => ROOTS.includes(p)).length, ROOTS.length, 'SEED-BOUNDED: a root is touched only by its one key listing — never downloaded');
      assert.deepStrictEqual(read.filter((p) => p.startsWith('restaurants/') && !/^restaurants\/[^/]+\/(draft|identity)$/.test(p)), [], 'SEED-BOUNDED: of a restaurant, only its draft and its identity are read');
      assert.deepStrictEqual(read.filter((p) => !ROOTS.includes(p) && !/^(brands|branch_op_ids|rid_reservations|id_claims)\/[^/]+$/.test(p) && !/^restaurants\/[^/]+\/(draft|identity)$/.test(p) && p !== C.WRITES_SWITCH && p !== 'id_claims_meta/seeded'), [], 'SEED-BOUNDED: every other read is one small record by key');
      assert.deepStrictEqual(d.plan, planOf(dry, FS), 'SEED-COMPLETE: the bounded discovery plans exactly what reading the whole roots would');
      // more keys than the bound under any root (or in Firestore): the run stops before anything is planned or written
      for (const root of ROOTS) {
        const big = fakeRtdb(JSON.parse(JSON.stringify(dry.get(''))), { strict: true }); const bigBefore = JSON.stringify(big.get(''));
        const many = async (p) => (p === root ? Array.from({ length: C.MAX_KEYS + 1 }, (_, i) => `k${i}`) : keysOf(big)(p));
        await assert.rejects(C.runSeed({ db: big, fs: FSOF(FS), keys: many }, { apply: true }), (e) => e.code === 'seed_too_large', `SEED-TOO-LARGE: ${root}`);
        assert.strictEqual(JSON.stringify(big.get('')), bigBefore, `SEED-TOO-LARGE: nothing written (${root})`);
      }
      const bigFs = fakeRtdb(JSON.parse(JSON.stringify(dry.get(''))), { strict: true });
      await assert.rejects(C.runSeed({ db: bigFs, fs: FSOF(Array.from({ length: C.MAX_KEYS + 1 }, (_, i) => `k${i}`)), keys: keysOf(bigFs) }, { apply: true }), (e) => e.code === 'seed_too_large', 'SEED-TOO-LARGE: Firestore ids');
      assert.strictEqual(bigFs.get('id_claims'), null, 'SEED-TOO-LARGE: nothing written (Firestore)');
      await assert.rejects(C.runSeed({ db: bigFs, fs: FSOF(FS) }, { apply: true }), /shallow key lister/, 'SEED-BOUNDED: no key lister, no run (never a whole-root fallback)');
    }
    const done = await C.runSeed({ db: dry, fs: FSOF(FS), keys: keysOf(dry) }, { apply: true, now: () => 555 });
    assert.deepStrictEqual([done.result, dry.get('id_claims'), dry.get('id_claims_meta/seeded'), done.writes_on], [{ written: HN, kept: 0, conflicts: 0, seeded: true }, seedInc(held), { at: 555, claims: HN }, false], 'SEED-RUN-APPLY: re-seeding from nothing reproduces exactly the claims the seed and the real writers held');
  }
  ok('the CLI: only --project and --apply; the project guard before any client; a dry run by default');

  console.log(`id-claims-seed-core: OK (${n})`);
})();
