'use strict';
// B5 (PLAN r0 §1.1, r5 §1, r7 addendum A2) — the REAL publisher and the REAL rollback carry the pricing pair and the weekend
// policy, for every restaurant the same way:
//   · the version RECORD, the snapshot and the mirror get extras_model + weekend_policy = { authored: true, keys: [...] }
//   · the published STRUCTURE document keeps the source statement { authored: true } (it is inside the content hash, so
//     draft and live compare equal after the publication)
//   · the keys are DERIVED at publish (the weekend gate's own derivation), never taken from the caller
//   · STRICT (commit B): a source without the pair or the statement is NOT publishable — refused before anything is written
//   · a rollback re-emits what the TARGET's record says — never what the version it replaces said; a target published
//     before the pricing migration (no pair / no policy on its record) is refused, nothing changed
// Real sources (tools/seed-source-store.js), real build, real writers into the Firestore fake.
// Run: node catalog/pricing-pair-publish.test.js
const assert = require('assert');
const { makeDb } = require('./firestore-fake');
const { publishVersion, rollbackVersion } = require('./catalog-publish');
const { buildSourceCandidate } = require('./candidate-validate');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { getRestaurantDocs } = require('./catalog-firestore');
const { readVersionMenu } = require('./catalog-menu');
const { weekendRule, untypedUnion } = require('./policy-primitive');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('pricing-pair-publish: FAILED — exited without completing'); process.exitCode = 1; } });
const clone = (o) => JSON.parse(JSON.stringify(o));
const MODEL = { x_pizza: 'count_once', la_musa: 'qty' };
const populated = (src, rid) => { const s = clone(src); s.extras_model = MODEL[rid]; s.structure.weekend_policy = { authored: true }; return s; };
// a source as it was BEFORE the pricing migration: no extras model, no weekend statement
const legacyOf = (src) => { const s = clone(src); delete s.extras_model; delete s.structure.weekend_policy; return s; };
// a version as it was PUBLISHED before the migration: its record carries neither field. Nothing publishes one any more, so the
// record of a real publication is rewritten without them (the exact shape those live records have).
const ageRecord = async (db, rid, vid) => { const ref = db.collection('restaurants').doc(rid).collection('versions').doc(vid); const r = (await ref.get()).data(); const { extras_model: _m, weekend_policy: _w, ...old } = r; await ref.set(old); };
// the publisher input exactly as the portal's owner-publish builds it from the built draft (catalog/publish-edited-handler.js)
const inputOf = (rid, src, sha) => {
  const { inputs, built } = buildSourceCandidate(rid, src);
  return { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: sha,
    ...(built.key_mode == null ? {} : { key_mode: built.key_mode }), ...(built.extras_model == null ? {} : { extras_model: built.extras_model }) };
};
const rref = (db, rid) => db.collection('restaurants').doc(rid);
const recordOf = async (db, rid, vid) => (await rref(db, rid).collection('versions').doc(vid).get()).data();
const snapshotDoc = async (db, rid) => (await rref(db, rid).collection('meta').doc('active_snapshot').get()).data();
const mirrorSpy = () => { const calls = []; const fn = async (rid, payload) => { calls.push(clone(payload)); }; fn.calls = calls; return fn; };

(async () => {
  for (const rid of ['x_pizza', 'la_musa']) {
    const seeded = buildSourceFromCode(rid); const pop = populated(seeded, rid);
    const wantKeys = [...untypedUnion(weekendRule(buildSourceCandidate(rid, pop).built))].sort();
    if (rid === 'x_pizza') assert.ok(wantKeys.length > 0, 'premise: X. Pizza authors a weekend list with dishes in it');
    if (rid === 'la_musa') assert.deepStrictEqual([seeded.structure.weekend_only_cats, wantKeys], [undefined, []], 'premise: La Musa authors no weekend list');

    // ── a populated source ──
    const db = makeDb(); const mirror = mirrorSpy();
    const v1 = (await publishVersion(db, rid, inputOf(rid, pop, 'b5p1'), { mirror, expected: { activeVersionId: null } })).versionId;
    const rec = await recordOf(db, rid, v1);
    assert.strictEqual(rec.extras_model, MODEL[rid], `🔴 PUB-RECORD-MODEL ${rid}: the version record carries the extras model`);
    assert.deepStrictEqual(rec.weekend_policy, { authored: true, keys: wantKeys }, `🔴 PUB-RECORD-POLICY ${rid}: the record carries the wrapper, its keys DERIVED at publish`);
    const served = await readVersionMenu(db, rid, v1);
    assert.deepStrictEqual(served.structure.weekend_policy, { authored: true }, `🔴 PUB-STRUCTURE-KEEPS-STATEMENT ${rid}: the published structure keeps the source statement (never the wrapper)`);
    assert.strictEqual(served.extrasModel, MODEL[rid], `🔴 PUB-MENU-READER ${rid}: the menu reader surfaces the record's model (the pre-flip check validates the PAIR that was persisted)`);
    const snap = await snapshotDoc(db, rid);
    assert.deepStrictEqual([snap.extras_model, snap.weekend_policy], [MODEL[rid], { authored: true, keys: wantKeys }], `🔴 PUB-SNAPSHOT ${rid}`);
    assert.strictEqual(mirror.calls.length, 1);
    assert.deepStrictEqual([mirror.calls[0].extrasModel, mirror.calls[0].weekendPolicy], [MODEL[rid], { authored: true, keys: wantKeys }], `🔴 PUB-MIRROR ${rid}: the mirror payload carries both (the policy in its wrapper)`);
    const docs = await getRestaurantDocs(db, rid);
    assert.deepStrictEqual(docs.meta, { extras_model: MODEL[rid], weekend_policy: { authored: true, keys: wantKeys } }, `🔴 PUB-SERVED ${rid}: the pricing read of that version serves them`);
    ok(`${rid}: a populated source publishes the model + the wrapped policy on the record, the snapshot and the mirror; the structure keeps the statement`);

    // ── the snapshot BACKFILL tool re-run after the migration (tools/backfill-snapshot.js — its own function, not a copy) ──
    {
      const { backfillOne } = require('../tools/backfill-snapshot');
      const pick = (o) => ({ version: o.version, seq: o.seq, rid: o.rid, menu: o.menu, extras: o.extras, key_mode: o.key_mode, extras_model: o.extras_model, weekend_policy: o.weekend_policy });
      const before = pick(clone(snap)); const m0 = clone(mirror.calls[0]);
      const r = await backfillOne(db, mirror, rid);
      assert.deepStrictEqual([r.versionId, r.mirrored, mirror.calls.length], [v1, true, 2], 'premise: the tool re-emitted the active version');
      assert.deepStrictEqual(pick(await snapshotDoc(db, rid)), before, `🔴 BACKFILL-KEEPS-PRICING ${rid}: the re-written snapshot still carries the version's model and policy`);
      assert.deepStrictEqual([mirror.calls[1].extrasModel, mirror.calls[1].weekendPolicy, mirror.calls[1].keyMode, mirror.calls[1].version], [m0.extrasModel, m0.weekendPolicy, m0.keyMode, v1], `🔴 BACKFILL-KEEPS-PRICING ${rid}: and so does the re-written mirror`);
      // a version published BEFORE the pair existed (still live until its restaurant republishes): the tool adds nothing
      const d0 = makeDb(); const mir0 = mirrorSpy();
      const vOld = (await publishVersion(d0, rid, inputOf(rid, pop, 'b5bf'), { mirror: mir0, expected: { activeVersionId: null } })).versionId;
      await ageRecord(d0, rid, vOld);
      const s0 = clone(await snapshotDoc(d0, rid)); await backfillOne(d0, mir0, rid); const s1 = await snapshotDoc(d0, rid);
      assert.deepStrictEqual(['extras_model' in s1, 'weekend_policy' in s1, 'extrasModel' in mir0.calls[1], 'weekendPolicy' in mir0.calls[1], s1.menu, s1.key_mode], [false, false, false, false, s0.menu, s0.key_mode], `🔴 BACKFILL-LEGACY ${rid}: a pre-migration version is re-emitted with what ITS record says — no field invented`);
      assert.deepStrictEqual(await backfillOne(makeDb(), mir0, rid), { rid, noPointer: true });
      ok(`${rid}: the snapshot backfill re-run keeps the model and the policy on the snapshot and the mirror; a pre-migration version gains nothing`);
    }

    // ── the caller cannot supply the policy: it is derived ──
    {
      const d2 = makeDb();
      const v = (await publishVersion(d2, rid, { ...inputOf(rid, pop, 'b5p2'), weekend_policy: { authored: true, keys: ['__forged__'] } }, { expected: { activeVersionId: null } })).versionId;
      assert.deepStrictEqual((await recordOf(d2, rid, v)).weekend_policy, { authored: true, keys: wantKeys }, `🔴 PUB-POLICY-DERIVED ${rid}: a policy handed in by the caller is ignored`);
      const d3 = makeDb();
      await assert.rejects(() => publishVersion(d3, rid, { ...inputOf(rid, legacyOf(seeded), 'b5p3'), extras_model: MODEL[rid], weekend_policy: { authored: true, keys: [] } }, { expected: { activeVersionId: null } }), /weekend_policy_required/,
        `🔴 PUB-POLICY-DERIVED ${rid}: no source statement ⇒ no policy, whatever the caller hands in («authored» comes only from the source) — and so no publication`);
      assert.strictEqual((await rref(d3, rid).collection('meta').doc('active_version').get()).exists, false);
      ok(`${rid}: the wrapper is derived from the source being published; a caller-supplied one is ignored`);
    }

    // ── STRICT: a source from before the migration is not publishable; nothing is written ──
    {
      assert.deepStrictEqual([seeded.extras_model, seeded.structure.weekend_policy], [MODEL[rid], { authored: true }], `premise ${rid}: the code seed states its pair and its policy`);
      const noModel = clone(pop); delete noModel.extras_model;
      const noStatement = clone(pop); delete noStatement.structure.weekend_policy;
      for (const [label, input, re] of [
        ['a source with neither (pre-migration)', inputOf(rid, legacyOf(seeded), 'b5L1'), /extras_model|pricing_pair|weekend_policy_required/],
        ['no extras model', inputOf(rid, noModel, 'b5L2'), /extras_model|pricing_pair/],
        ['no weekend statement', inputOf(rid, noStatement, 'b5L3'), /weekend_policy_required/],
        ['no key mode', (() => { const i2 = inputOf(rid, pop, 'b5L4'); delete i2.key_mode; return i2; })(), /key_mode is required/],
      ]) {
        const dL = makeDb(); const mL = mirrorSpy();
        await assert.rejects(() => publishVersion(dL, rid, input, { mirror: mL, expected: { activeVersionId: null } }), re, `🔴 PUB-STRICT ${rid}: ${label} is refused`);
        assert.strictEqual((await rref(dL, rid).collection('meta').doc('active_version').get()).exists, false, `🔴 PUB-STRICT ${rid}: ${label} — nothing activated`);
        assert.strictEqual((await rref(dL, rid).collection('meta').doc('active_snapshot').get()).exists, false, `🔴 PUB-STRICT ${rid}: ${label} — no snapshot`);
        assert.strictEqual(mL.calls.length, 0, `🔴 PUB-STRICT ${rid}: ${label} — no mirror write`);
        assert.strictEqual((await rref(dL, rid).collection('versions').get()).docs.length, 0, `🔴 PUB-STRICT ${rid}: ${label} — no version written at all`);
      }
      ok(`${rid}: a source without the model, the statement or the key mode is refused before any write (no version, pointer, snapshot or mirror)`);
    }

    // ── rollback re-emits what the TARGET says ──
    {
      const d = makeDb(); const m = mirrorSpy();
      const edited = clone(pop); edited.items[0].price += 1; edited.items[0].display = { ...edited.items[0].display, price: edited.items[0].price };
      const a = (await publishVersion(d, rid, inputOf(rid, pop, 'b5r1'), { mirror: m, expected: { activeVersionId: null } })).versionId;
      const b = (await publishVersion(d, rid, inputOf(rid, edited, 'b5r2'), { mirror: m, expected: { activeVersionId: a } })).versionId;
      await rollbackVersion(d, rid, a, { mirror: m, expected: { activeVersionId: b } }).catch((e) => assert.fail(`🔴 RB-TARGET-POPULATED ${rid}: a target that carries its pair and policy is restored — refused: ${String(e && e.message).slice(0, 120)}`));
      const sA = await snapshotDoc(d, rid);
      assert.deepStrictEqual([sA.version, sA.extras_model, sA.weekend_policy], [a, MODEL[rid], { authored: true, keys: wantKeys }], `🔴 RB-TARGET-POPULATED ${rid}: rolled back, the snapshot re-emits the TARGET's model and policy`);
      assert.deepStrictEqual([m.calls[2].version, m.calls[2].extrasModel, m.calls[2].weekendPolicy], [a, MODEL[rid], { authored: true, keys: wantKeys }], `🔴 RB-TARGET-POPULATED ${rid}: and the mirror`);
      // a target published before the migration: refused, nothing changed (pointer, snapshot, mirror)
      await rollbackVersion(d, rid, b, { mirror: m, expected: { activeVersionId: a } });
      const ptr = async () => (await rref(d, rid).collection('meta').doc('active_version').get()).data();
      const before = clone([await ptr(), await snapshotDoc(d, rid), m.calls.length]);
      // the target's record as published, then each way it can predate the migration — the pair and the policy are EACH required
      const aRef = rref(d, rid).collection('versions').doc(a); const aRec = (await aRef.get()).data();
      // the FIRST shape is the fully pre-migration record — no key mode, no model, no policy (Codex #744 P3): it answers the
      // migration refusal, not the source validator's
      for (const [what, old] of [['NO key mode, model or policy (fully pre-migration)', (({ key_mode: _k, extras_model: _m, weekend_policy: _w, ...r }) => r)(aRec)], ['neither the model nor the policy', (({ extras_model: _m, weekend_policy: _w, ...r }) => r)(aRec)], ['no extras model (the policy present)', (({ extras_model: _m, ...r }) => r)(aRec)],
        ['no weekend policy (the pair present)', (({ weekend_policy: _w, ...r }) => r)(aRec)], ['a malformed weekend policy', { ...aRec, weekend_policy: { keys: [] } }]]) {
        await aRef.set(old);
        await assert.rejects(() => rollbackVersion(d, rid, a, { mirror: m, expected: { activeVersionId: b } }), /rollback_target_pre_migration/, `🔴 RB-TARGET-PRE-MIGRATION ${rid}: a target whose record has ${what} is never restored`);
        assert.deepStrictEqual(clone([await ptr(), await snapshotDoc(d, rid), m.calls.length]), before, `🔴 RB-TARGET-PRE-MIGRATION ${rid}: ${what} — nothing changed: pointer, snapshot and mirror as they were`);
      }
      await ageRecord(d, rid, a);
      ok(`${rid}: a rollback re-emits the target version's model and policy on the snapshot and the mirror; a pre-migration target is refused with nothing changed`);
    }

    // ── refusals: nothing is written, the pointer does not move ──
    {
      const d = makeDb(); const pointer = async () => (await rref(d, rid).collection('meta').doc('active_version').get()).exists;
      for (const [label, mutate, re] of [
        ['an extras model outside the domain', (i) => { i.extras_model = 'each'; }, /pricing_pair_invalid|extras_model/],
        ['the model without a key mode', (i) => { delete i.key_mode; }, /key_mode is required/],
        ['a statement that is not the statement', (i) => { i.structure = { ...i.structure, weekend_policy: { authored: true, keys: [] } }; }, /weekend_policy/],
        ...(pop.key_mode === 'name' ? [['qty with name', (i) => { i.extras_model = 'qty'; }, /pricing_pair_invalid/]] : []),
      ]) {
        const input = inputOf(rid, pop, 'b5x'); mutate(input);
        await assert.rejects(() => publishVersion(d, rid, input, { expected: { activeVersionId: null } }), re, `🔴 PUB-REFUSED ${rid}: ${label}`);
        assert.strictEqual(await pointer(), false, `🔴 PUB-REFUSED ${rid}: ${label} — nothing activated`);
      }
      ok(`${rid}: an invalid pair, the model alone and a malformed statement are refused before anything is activated`);
    }
  }
  FINISHED = true;
  console.log(`\npricing-pair-publish: OK (${n})`);
})().catch((e) => { console.error('pricing-pair-publish FAILED:', e); process.exit(1); });
