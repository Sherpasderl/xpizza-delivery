'use strict';
// B5 (PLAN r0 §1.1, r5 §1, r7 addendum A2) — the REAL publisher and the REAL rollback carry the pricing pair and the weekend
// policy, for every restaurant the same way:
//   · the version RECORD, the snapshot and the mirror get extras_model + weekend_policy = { authored: true, keys: [...] }
//   · the published STRUCTURE document keeps the source statement { authored: true } (it is inside the content hash, so
//     draft and live compare equal after the publication)
//   · the keys are DERIVED at publish (the weekend gate's own derivation), never taken from the caller
//   · a source without them publishes exactly today's record / snapshot / mirror
//   · a rollback re-emits what the TARGET's record says — never what the version it replaces said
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
      // a version published BEFORE the pair existed: the tool adds nothing
      const d0 = makeDb(); const mir0 = mirrorSpy();
      await publishVersion(d0, rid, inputOf(rid, seeded, 'b5bf'), { mirror: mir0, expected: { activeVersionId: null } });
      const s0 = clone(await snapshotDoc(d0, rid)); await backfillOne(d0, mir0, rid); const s1 = await snapshotDoc(d0, rid);
      assert.deepStrictEqual(['extras_model' in s1, 'weekend_policy' in s1, 'extrasModel' in mir0.calls[1], 'weekendPolicy' in mir0.calls[1], s1.menu, s1.key_mode], [false, false, false, false, s0.menu, s0.key_mode], `🔴 BACKFILL-LEGACY ${rid}: a pre-migration version is re-emitted exactly as before — no new field`);
      assert.deepStrictEqual(await backfillOne(makeDb(), mir0, rid), { rid, noPointer: true });
      ok(`${rid}: the snapshot backfill re-run keeps the model and the policy on the snapshot and the mirror; a legacy version gains nothing`);
    }

    // ── the caller cannot supply the policy: it is derived ──
    {
      const d2 = makeDb();
      const v = (await publishVersion(d2, rid, { ...inputOf(rid, pop, 'b5p2'), weekend_policy: { authored: true, keys: ['__forged__'] } }, { expected: { activeVersionId: null } })).versionId;
      assert.deepStrictEqual((await recordOf(d2, rid, v)).weekend_policy, { authored: true, keys: wantKeys }, `🔴 PUB-POLICY-DERIVED ${rid}: a policy handed in by the caller is ignored`);
      const v0 = (await publishVersion(makeDb(), rid, { ...inputOf(rid, seeded, 'b5p3'), weekend_policy: { authored: true, keys: [] } }, { expected: { activeVersionId: null } }).then((r) => r, (e) => e));
      assert.ok(!(v0 instanceof Error), 'a legacy source still publishes');
      const d3 = makeDb(); const vv = (await publishVersion(d3, rid, { ...inputOf(rid, seeded, 'b5p3'), weekend_policy: { authored: true, keys: [] } }, { expected: { activeVersionId: null } })).versionId;
      assert.strictEqual('weekend_policy' in (await recordOf(d3, rid, vv)), false, `🔴 PUB-POLICY-DERIVED ${rid}: no source statement ⇒ no policy, whatever the caller hands in («authored» comes only from the source)`);
      ok(`${rid}: the wrapper is derived from the source being published; a caller-supplied one is ignored`);
    }

    // ── a legacy source: exactly today's record / snapshot / mirror ──
    const dbL = makeDb(); const mirrorL = mirrorSpy();
    const vL = (await publishVersion(dbL, rid, inputOf(rid, seeded, 'b5p1'), { mirror: mirrorL, expected: { activeVersionId: null } })).versionId;
    const recL = await recordOf(dbL, rid, vL); const snapL = await snapshotDoc(dbL, rid);
    for (const f of ['extras_model', 'weekend_policy']) {
      assert.strictEqual(f in recL, false, `🔴 PUB-LEGACY ${rid}: no ${f} on the record`);
      assert.strictEqual(f in snapL, false, `🔴 PUB-LEGACY ${rid}: no ${f} on the snapshot`);
    }
    assert.deepStrictEqual(['extrasModel', 'weekendPolicy'].filter((f) => f in mirrorL.calls[0]), [], `🔴 PUB-LEGACY ${rid}: the mirror payload is today's`);
    assert.strictEqual('meta' in (await getRestaurantDocs(dbL, rid)), false);
    // …and the populated publication differs from it ONLY by the new fields: same prices, same counts; a different content hash
    // because the statement is part of the structure (so the founders' no-menu-change publication is a real, publishable change)
    assert.deepStrictEqual([rec.menu_hash, rec.extras_hash, rec.item_count, rec.extra_count, rec.key_mode], [recL.menu_hash, recL.extras_hash, recL.item_count, recL.extra_count, recL.key_mode], `🔴 PUB-NOTHING-ELSE ${rid}: prices, counts and key mode are identical`);
    assert.notStrictEqual(rec.content_hash, recL.content_hash, `🔴 PUB-STATEMENT-IN-HASH ${rid}: the statement is inside the content hash`);
    assert.deepStrictEqual(Object.keys(rec).filter((k) => !(k in recL)).sort(), ['extras_model', 'weekend_policy'], `🔴 PUB-NOTHING-ELSE ${rid}: the record gains exactly the two fields`);
    assert.deepStrictEqual([snap.menu, snap.extras, snap.key_mode], [snapL.menu, snapL.extras, snapL.key_mode]);
    ok(`${rid}: a source without them publishes today's record, snapshot and mirror; populated differs only by the two fields and the content hash`);

    // ── rollback re-emits what the TARGET says ──
    {
      const d = makeDb(); const m = mirrorSpy();
      const a = (await publishVersion(d, rid, inputOf(rid, seeded, 'b5r1'), { mirror: m, expected: { activeVersionId: null } })).versionId;   // legacy
      const b = (await publishVersion(d, rid, inputOf(rid, pop, 'b5r2'), { mirror: m, expected: { activeVersionId: a } })).versionId;         // populated
      await rollbackVersion(d, rid, a, { mirror: m, expected: { activeVersionId: b } });
      const sA = await snapshotDoc(d, rid);
      assert.deepStrictEqual(['extras_model', 'weekend_policy'].filter((f) => f in sA), [], `🔴 RB-TARGET-LEGACY ${rid}: rolled back to a legacy version, the snapshot carries neither (never the replaced version's)`);
      assert.deepStrictEqual(['extrasModel', 'weekendPolicy'].filter((f) => f in m.calls[2]), [], `🔴 RB-TARGET-LEGACY ${rid}: nor does the mirror`);
      await rollbackVersion(d, rid, b, { mirror: m, expected: { activeVersionId: a } });
      const sB = await snapshotDoc(d, rid);
      assert.deepStrictEqual([sB.version, sB.extras_model, sB.weekend_policy], [b, MODEL[rid], { authored: true, keys: wantKeys }], `🔴 RB-TARGET-POPULATED ${rid}: rolled to a populated version, the snapshot re-emits its model and policy`);
      assert.deepStrictEqual([m.calls[3].extrasModel, m.calls[3].weekendPolicy], [MODEL[rid], { authored: true, keys: wantKeys }], `🔴 RB-TARGET-POPULATED ${rid}: and the mirror`);
      ok(`${rid}: a rollback re-emits the target version's model and policy on the snapshot and the mirror`);
    }

    // ── refusals: nothing is written, the pointer does not move ──
    {
      const d = makeDb(); const pointer = async () => (await rref(d, rid).collection('meta').doc('active_version').get()).exists;
      for (const [label, mutate, re] of [
        ['an extras model outside the domain', (i) => { i.extras_model = 'each'; }, /pricing_pair_invalid|extras_model/],
        ['the model without a key mode', (i) => { delete i.key_mode; }, /extras_model_without_key_mode|extras_model/],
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
