'use strict';
// B5 (PLAN r5 §4, r6 §2, r7 addendum A2) — the founders' MIGRATION, end to end through the real writers, for both:
//   seed published (legacy) → the owner-run populate tool → [reset] → save → publish → [reset] → save → publish
// What it pins:
//   · the populate tool writes exactly three fields in one transaction, is idempotent, and --revert restores both documents
//   · a publication with NO menu change after the populate is a real publication (the statement is part of the structure),
//     and the manager's request for it is not «nothing to publish»; after it, draft = live again
//   · «Volver al menú publicado» BEFORE the migration publication keeps the stored model and statement (the live version
//     predates them and the merchant cannot re-add server-owned fields); AFTER it, the draft takes the live version's
//   · reset → save → publish works on both sides, and each new version carries the model + the wrapped policy
// Real handlers (editCatalogCore, publishEditedCore, resetDraftToLiveCore, requestPublishCore), real publisher, the Firestore fake.
// Run: node catalog/pricing-pair-lifecycle.test.js
const assert = require('assert');
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'l'.repeat(32);
const { makeDb } = require('./firestore-fake');
const { createFakeDb } = require('../merchant/_fake-db');
const { publishVersion, rollbackVersion, previewVersion } = require('./catalog-publish');
const { resetDraftToLiveCore } = require('./reset-draft');
const { buildSourceCandidate } = require('./candidate-validate');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { sourceRefOf, canonicalize, encodeUpdateTime } = require('./source-store');
const { editCatalogCore } = require('./edit-catalog-handler');
const { publishEditedCore } = require('./publish-edited-handler');
const PR = require('./publish-request');
const { addProductIo } = require('./add-product-io');
const CF = require('./catalog-firestore');
const POP = require('../tools/populate-pricing-pair');
const { usesPlatformFactura } = require('../factura/eligibility');   // where the manager's publish request applies (the server's own predicate)
// the production precondition decoder, lifted from portal/functions.js (as catalog/s2b-lifecycle-real.test.js does)
const PROD_DECODE = (() => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../portal/functions.js'), 'utf8');
  const m = src.match(/function decodeUpdateTimeForEdit\(v\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'premise: portal/functions.js still defines decodeUpdateTimeForEdit');
  return new Function('FirestoreTimestamp', `${m[0]}; return decodeUpdateTimeForEdit;`)(require('firebase-admin/firestore').Timestamp);
})();
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('pricing-pair-lifecycle: FAILED — exited without completing'); process.exitCode = 1; } });
const clone = (o) => JSON.parse(JSON.stringify(o));
const quiet = async (f) => { const l = console.log, w = console.warn; console.log = () => {}; console.warn = () => {}; try { return await f(); } finally { console.log = l; console.warn = w; } };
const show = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 240)}`;
const owner = async () => ({ ok: true, uid: 'ownerA', role: 'owner', actor: 'o@x.hn' });
const legacy = (rid) => ({ name: rid, active: true, locations: { [rid]: 'member' }, activation: { state: 'legacy', since: 1 } });
const MODE = { x_pizza: 'name', la_musa: 'id' }; const MODEL = { x_pizza: 'count_once', la_musa: 'qty' };   // the founders' pairs, as DATA handed to the tool
const inputOf = (rid, src, sha) => { const { inputs, built } = buildSourceCandidate(rid, src);
  return { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: sha, ...(built.key_mode == null ? {} : { key_mode: built.key_mode }), ...(built.extras_model == null ? {} : { extras_model: built.extras_model }) }; };

(async () => {
  for (const rid of ['x_pizza', 'la_musa']) {
    const fs = makeDb();
    const rtdb = createFakeDb({ brands: { [rid]: legacy(rid) }, restaurants: { [rid]: { identity: { name: 'L' } } },
      brand_members: { [rid]: { owners: { ownerA: { granted_at: 1 } }, managers: { [rid]: { mgrOn01: { granted_at: 1 } } }, manager_perms: { mgrOn01: { can_edit_menu: true } }, profiles: { mgrOn01: { name: 'Gerente', email: 'g@m.hn' } } } } });
    const seed = canonicalize(buildSourceFromCode(rid));
    const profileRef = fs.collection('restaurants').doc(rid);
    await profileRef.set({ name: rid, pricing_key_mode: MODE[rid], active: true, schema_version: 2 });
    const v0 = (await quiet(() => publishVersion(fs, rid, inputOf(rid, seed, 'm0'), { expected: { activeVersionId: null } })).catch((e) => assert.fail(`🔴 MIG-SEED ${rid}: the seed's build carries its pair and its weekend policy into the publication — refused: ${String(e && e.message).slice(0, 120)}`))).versionId;
    // COMMIT B: nothing publishes a version without the pair any more, so the PRE-MIGRATION world the founders start from is that
    // real publication with its record and snapshot rewritten without the two fields (exactly the shape those live documents
    // have), and a stored source from before the migration is the seed without them.
    const beforeMigration = async (fsX, vid) => { const pref = fsX.collection('restaurants').doc(rid);
      const strip = ({ extras_model: _m, weekend_policy: _w, ...rest }) => rest;
      const { contentHash } = require('./content-hash');
      const vref = pref.collection('versions').doc(vid); const st = vref.collection('meta').doc('menu_structure');
      const p = await previewVersion(fsX, rid, vid); const rec = (await vref.get()).data(); const stored = (await st.get()).data();
      const hashOf = (structure) => contentHash({ rid, schema_version: 2, items: p.items, extras: p.extras, structure });
      assert.strictEqual(hashOf(stored), rec.content_hash, 'premise: this is the publisher\'s own content hash (same function, same inputs)');
      assert.deepStrictEqual(stored.weekend_policy, { authored: true }, 'premise: the published structure carries the statement');
      const { weekend_policy: _p, ...oldStructure } = stored;   // a pre-migration structure states no policy, and its record's hash is of THAT structure
      await st.set(oldStructure);
      await vref.set({ ...strip(rec), content_hash: hashOf(oldStructure) });
      { const snapRef = pref.collection('meta').doc('active_snapshot'); const sn = await snapRef.get(); if (sn.exists) await snapRef.set(strip(sn.data())); }
      assert.deepStrictEqual((await previewVersion(fsX, rid, vid)).structure.weekend_policy, undefined, 'premise: the aged version reads back whole, with no statement');
      const old = clone(seed); assert.ok(old.extras_model && old.structure.weekend_policy, 'premise: the seed states its pair and policy'); delete old.extras_model; delete old.structure.weekend_policy;
      await sourceRefOf(fsX, rid).set(canonicalize(old));
    };
    await beforeMigration(fs, v0);
    const deps = { db: fs, authorize: owner, readActiveBuilt: (r) => PR.readActiveBuiltFrom(fs, r), toPrecondition: PROD_DECODE, addProduct: addProductIo({ fs, rtdb }) };
    const draft = async () => (await PR.readDraftFrom(fs, rid)).source;
    const save = async (draftOf = (d) => d) => { const { source, updateTime } = await PR.readDraftFrom(fs, rid);
      return quiet(() => editCatalogCore(deps, { restaurantId: rid, source: draftOf(clone(source)), baseSourceUpdateTime: updateTime }, {})); };
    const publish = async (s) => quiet(() => publishEditedCore({ db: fs, authorize: owner, readActiveBuilt: (r) => PR.readActiveBuiltFrom(fs, r), readDraft: (r) => PR.readDraftFrom(fs, r), publishVersion, addProduct: addProductIo({ fs, rtdb }) },
      { restaurantId: rid, token: s.body.token, acknowledgedChanges: ((s.body.diff && s.body.diff.largeChangeSet) || []).map((l) => ({ key: l.key, surface: l.surface })), ...(rid === 'x_pizza' ? { fiscalAck: true } : {}) }, {}));
    const request = async (s) => quiet(() => PR.requestPublishCore({ fs, db: rtdb, now: () => 5000, readActiveBuilt: (r) => PR.readActiveBuiltFrom(fs, r), readDraft: (r) => PR.readDraftFrom(fs, r) }, { uid: 'mgrOn01', token: {} }, { restaurantId: rid, token: s.body.token }));
    const reset = async () => { const snap = await sourceRefOf(fs, rid).get(); const active = await CF.getActiveVersionId(fs, rid);
      return quiet(() => resetDraftToLiveCore({ db: fs, authorize: owner, readActiveVersionId: async () => active, previewVersion, toPrecondition: PROD_DECODE }, { restaurantId: rid, expectedRevision: encodeUpdateTime(snap.updateTime) }, {})); };
    const record = async (vid) => (await profileRef.collection('versions').doc(vid).get()).data();
    const active = () => CF.getActiveVersionId(fs, rid);
    const reprice = (delta) => (d) => { const it = d.items[0]; it.price += delta; if (it.display && typeof it.display.price === 'number') it.display.price = it.price; return d; };
    const pair = (d) => [d.extras_model, d.structure.weekend_policy];

    // ── the populate tool ──
    const before = { profile: clone((await profileRef.get()).data()), source: clone(await draft()) };
    const dry = await POP.run({ fs, rid, extrasModel: MODEL[rid] });
    assert.deepStrictEqual([dry.ok, dry.dryRun, dry.changes], [true, true, ['source.extras_model', 'source.structure.weekend_policy']], `🔴 POP-DRY ${rid}`);
    assert.deepStrictEqual({ profile: (await profileRef.get()).data(), source: await draft() }, before, `🔴 POP-DRY ${rid}: a dry run writes nothing`);
    const applied = await POP.run({ fs, rid, extrasModel: MODEL[rid], apply: true });
    assert.deepStrictEqual([applied.ok, applied.applied, applied.changes.length], [true, true, 2], `🔴 POP-APPLY ${rid}: ${JSON.stringify(applied)}`);
    const afterPop = { profile: clone((await profileRef.get()).data()), source: clone(await draft()) };
    assert.deepStrictEqual(afterPop.profile, before.profile, `🔴 POP-PROFILE-UNTOUCHED ${rid}: the profile is read, never written — no reader takes a pair from it`);
    assert.deepStrictEqual(pair(afterPop.source), [MODEL[rid], { authored: true }], `🔴 POP-SOURCE ${rid}: the source gains the model and the statement`);
    { const s = clone(afterPop.source); delete s.extras_model; delete s.structure.weekend_policy;
      assert.deepStrictEqual(s, before.source, `🔴 POP-NOTHING-ELSE ${rid}: nothing else of the source changes (weekend_only_cats included)`); }
    assert.deepStrictEqual((await POP.run({ fs, rid, extrasModel: MODEL[rid], apply: true })).changes, [], `🔴 POP-IDEMPOTENT ${rid}: a second run is a no-op`);
    // refusals — nothing written
    for (const [label, args, code] of [
      ['a model outside the domain', { extrasModel: 'each' }, 'extras_model_invalid'],
      ['a different model than the one stored', { extrasModel: MODEL[rid] === 'qty' ? 'count_once' : 'qty' }, MODE[rid] === 'name' ? 'pricing_pair_invalid' : 'extras_model_already_set'],
      ['--revert with a model', { extrasModel: 'qty', revert: true }, 'bad_arguments'],
    ]) {
      const r = await POP.run({ fs, rid, apply: true, ...args });
      assert.deepStrictEqual([r.ok, r.refused], [false, code], `🔴 POP-REFUSED ${rid}: ${label}`);
      assert.deepStrictEqual({ profile: (await profileRef.get()).data(), source: await draft() }, afterPop, `🔴 POP-REFUSED ${rid}: ${label} — nothing written`);
    }
    { const other = makeDb(); await other.collection('restaurants').doc(rid).set({ name: rid }); await sourceRefOf(other, rid).set(seed);
      assert.strictEqual((await POP.run({ fs: other, rid, extrasModel: MODEL[rid], apply: true })).refused, 'profile_key_mode_missing', `🔴 POP-REFUSED ${rid}: a profile without a key mode`);
      await other.collection('restaurants').doc(rid).set({ name: rid, pricing_key_mode: MODE[rid] === 'id' ? 'name' : 'id' });
      assert.strictEqual((await POP.run({ fs: other, rid, extrasModel: 'count_once', apply: true })).refused, 'key_mode_disagrees', `🔴 POP-REFUSED ${rid}: a source keyed differently from the profile`);
      assert.strictEqual((await POP.run({ fs: makeDb(), rid, extrasModel: MODEL[rid], apply: true })).refused, 'profile_missing'); }
    // --revert restores both documents; then populate again for the rest of the run
    const rv = await POP.run({ fs, rid, revert: true, apply: true });
    assert.deepStrictEqual([rv.ok, rv.changes.length], [true, 2]);
    // Codex #738 P3-9: a refusal that comes from the validator carries its CODE, never its message (which can quote menu data)
    { const other = makeDb(); await other.collection('restaurants').doc(rid).set({ name: rid, pricing_key_mode: MODE[rid] }); const broken = clone(seed); const SECRET = 'Zz Leaky Dish Name 9431'; broken.items[0].display = { ...(broken.items[0].display || {}), name: SECRET }; broken.items[0].price = 'not-a-price'; await sourceRefOf(other, rid).set(broken);
      const r = await POP.run({ fs: other, rid, extrasModel: MODEL[rid], apply: true });
      assert.deepStrictEqual([r.ok, r.refused], [false, 'source_would_not_validate'], `🔴 POP-CODES-ONLY ${rid}: ${JSON.stringify(r)}`);
      assert.ok(/^validator code: [a-z0-9_]+$/.test(r.detail) && !JSON.stringify(r).includes(SECRET) && !JSON.stringify(r).includes(broken.items[0].key) && !JSON.stringify(r).includes('not-a-price'), `🔴 POP-CODES-ONLY ${rid}: the refusal is a code — no key, name or value (${r.detail})`);
      const rr = await POP.run({ fs: other, rid, revert: true, apply: true }); assert.ok(rr.ok || /^validator code: [a-z0-9_]+$/.test(rr.detail), `🔴 POP-CODES-ONLY ${rid} revert: ${JSON.stringify(rr)}`); assert.ok(!JSON.stringify(rr).includes(SECRET));
      assert.deepStrictEqual([POP.codeOf(new Error(`source_malformed: item "${SECRET}" price`)), POP.codeOf(new Error(`${SECRET} is wrong`)), POP.codeOf(Object.assign(new Error(SECRET), { code: 'unavailable' })), POP.codeOf(null)], ['source_malformed', 'unexpected_error', 'unavailable', 'unexpected_error'], '🔴 POP-CODES-ONLY: codeOf keeps a leading code or a short error code, and nothing else'); }
    assert.deepStrictEqual({ profile: (await profileRef.get()).data(), source: await draft() }, before, `🔴 POP-REVERT ${rid}: --revert restores the profile and the source exactly`);
    await POP.run({ fs, rid, extrasModel: MODEL[rid], apply: true });
    ok(`${rid}: the populate tool writes three fields in one transaction, is idempotent, refuses invalid input with nothing written, and --revert restores both documents`);

    // ── BEFORE the migration publication: reset keeps the stored model + statement; reset → save → publish works ──
    assert.strictEqual(await active(), v0);
    { const r0 = await record(v0); assert.deepStrictEqual(['extras_model', 'weekend_policy'].filter((f) => f in r0), [], 'premise: the live version predates the migration'); }
    const r1 = await reset();
    assert.strictEqual(r1.status, 200, `🔴 RESET-BEFORE ${rid}: ${show(r1)}`);
    assert.deepStrictEqual(pair(await draft()), [MODEL[rid], { authored: true }], `🔴 RESET-BEFORE-KEEPS ${rid}: a reset to a version that predates the migration keeps the stored model and statement`);
    assert.deepStrictEqual(pair(r1.body.source), [MODEL[rid], { authored: true }], `🔴 RESET-BEFORE-KEEPS ${rid}: and returns them (the editor's next save echoes what is stored)`);
    assert.strictEqual((await draft()).key_mode, MODE[rid]);
    // the manager's request for the no-menu-change migration publication is a real request
    const s1 = await save();
    assert.strictEqual(s1.status, 200, `🔴 MIG-SAVE ${rid}: ${show(s1)}`);
    const q1 = await request(s1);
    if (usesPlatformFactura(rid)) assert.deepStrictEqual([q1.status, q1.body.ok], [200, true], `🔴 MIG-REQUEST ${rid}: a populated draft with no menu change is NOT «nothing to publish» (${show(q1)})`);
    else assert.deepStrictEqual([q1.status, q1.body.error], [409, 'not_applicable'], `premise ${rid}: the manager's request does not apply here (today's rule, untouched)`);
    const p1 = await publish(s1);
    assert.strictEqual(p1.status, 200, `🔴 MIG-PUBLISH ${rid}: the no-menu-change migration publication goes through (${show(p1)})`);
    const v1 = await active(); assert.notStrictEqual(v1, v0);
    const rec1 = await record(v1); const rec0 = await record(v0);
    assert.strictEqual(rec1.extras_model, MODEL[rid], `🔴 MIG-RECORD ${rid}: the new version carries the model`);
    assert.ok(rec1.weekend_policy && rec1.weekend_policy.authored === true && Array.isArray(rec1.weekend_policy.keys), `🔴 MIG-RECORD ${rid}: and the wrapped policy`);
    if (rid === 'la_musa') assert.deepStrictEqual(rec1.weekend_policy.keys, [], '🔴 MIG-LAMUSA-NONE: La Musa publishes an authored EMPTY policy');
    const st1 = (await profileRef.collection('versions').doc(v1).collection('meta').doc('menu_structure').get()).data();
    assert.ok(st1 && Array.isArray(st1.item_order), `premise ${rid}: the published structure is read`);
    assert.deepStrictEqual(st1.weekend_only_cats, seed.structure.weekend_only_cats, `🔴 MIG-NO-LIST-ADDED ${rid}: the builder writes no weekend list of its own (the statement is the policy; the list stays what the source holds)`);
    if (rid === 'x_pizza') assert.ok(rec1.weekend_policy.keys.length > 0, '🔴 MIG-XPIZZA-KEYS: X. Pizza publishes its weekend-only keys');
    assert.deepStrictEqual([rec1.menu_hash, rec1.extras_hash, rec1.item_count, rec1.extra_count, rec1.key_mode], [rec0.menu_hash, rec0.extras_hash, rec0.item_count, rec0.extra_count, rec0.key_mode], `🔴 MIG-NO-PRICE-CHANGE ${rid}: prices, counts and the key mode are identical to the version it replaces`);
    ok(`${rid}: before the migration publication a reset keeps the stored model + statement; the no-menu-change publication is requestable and publishes; its version carries the pair and the policy`);

    // ── AFTER: draft = live; a further no-change request is «nothing to publish»; reset takes the live version's ──
    const s2 = await save();
    assert.strictEqual(s2.status, 200, show(s2));
    const q2 = await request(s2);
    if (usesPlatformFactura(rid)) assert.deepStrictEqual([q2.status, q2.body.error], [409, 'nothing_to_publish'], `🔴 MIG-EQUAL-AFTER ${rid}: after the migration publication the unchanged draft equals live (${show(q2)})`);
    { const live = await PR.readActiveBuiltFrom(fs, rid); const mine = buildSourceCandidate(rid, await draft()).built;
      assert.deepStrictEqual(JSON.parse(JSON.stringify(mine.structure)), JSON.parse(JSON.stringify(live.built.structure)), `🔴 MIG-STRUCTURE-EQUAL ${rid}: after the migration publication the draft's built structure IS the live one (statement included) — for every restaurant`);
      assert.deepStrictEqual(live.built.structure.weekend_policy, { authored: true }); }
    const s3 = await save(reprice(5));
    assert.strictEqual(s3.status, 200, show(s3));
    const r2 = await reset();
    assert.strictEqual(r2.status, 200, `🔴 RESET-AFTER ${rid}: ${show(r2)}`);
    const d2 = await draft();
    assert.deepStrictEqual(pair(d2), [MODEL[rid], { authored: true }], `🔴 RESET-AFTER ${rid}: the draft takes the live version's model and the statement (never the wrapper)`);
    assert.strictEqual(d2.items[0].price, seed.items[0].price, `🔴 RESET-AFTER ${rid}: and its prices`);
    // the live RECORD is the authority for the model: a source that lost its fields gets them back from the version on a reset
    { assert.strictEqual((await POP.run({ fs, rid, revert: true, apply: true })).ok, true); assert.deepStrictEqual(pair(await draft()), [undefined, undefined], 'premise: the stored source holds neither');
      const r3 = await reset(); assert.strictEqual(r3.status, 200, show(r3));
      assert.deepStrictEqual(pair(await draft()), [MODEL[rid], { authored: true }], `🔴 RESET-FROM-RECORD ${rid}: the model comes from the live version's record and the statement from its structure — not from what the source happened to hold`);
      assert.strictEqual((await POP.run({ fs, rid, extrasModel: MODEL[rid], apply: true })).ok, true); }   // populated again
    const s4 = await save(reprice(7));
    assert.strictEqual(s4.status, 200, show(s4));
    const p4 = await publish(s4);
    assert.strictEqual(p4.status, 200, `🔴 RESET-AFTER-PUBLISH ${rid}: reset → save → publish (${show(p4)})`);
    const v2 = await active(); const rec2 = await record(v2);
    assert.deepStrictEqual([rec2.extras_model, rec2.weekend_policy], [rec1.extras_model, rec1.weekend_policy], `🔴 RESET-AFTER-PUBLISH ${rid}: the next version carries them too`);
    assert.notStrictEqual(rec2.menu_hash, rec1.menu_hash, 'premise: the price edit was published');
    ok(`${rid}: after it, draft = live; reset takes the live version's model + statement; reset → save → publish carries them on`);

    // ── COMMIT B (r7 §1): a ROLLBACK to the pre-migration version is REFUSED and changes nothing; a rollback to a MIGRATED version
    //    works, and the reset after it takes that version's model, statement and prices ──
    await assert.rejects(() => quiet(() => rollbackVersion(fs, rid, v0, { expected: { activeVersionId: v2 } })), /rollback_target_pre_migration/, `🔴 ROLLBACK-PRE-MIGRATION ${rid}: a version published before the migration is never restored`);
    assert.strictEqual(await active(), v2, `🔴 ROLLBACK-PRE-MIGRATION ${rid}: the refusal leaves the live version in place`);
    await quiet(() => rollbackVersion(fs, rid, v1, { expected: { activeVersionId: v2 } }));
    assert.strictEqual(await active(), v1, `🔴 ROLLBACK-MIGRATED ${rid}: a migrated version is restored`);
    const r3 = await reset();
    assert.strictEqual(r3.status, 200, `🔴 RESET-ROLLED-BACK ${rid}: ${show(r3)}`);
    const d3 = await draft();
    assert.deepStrictEqual(pair(d3), [MODEL[rid], { authored: true }], `🔴 RESET-ROLLED-BACK ${rid}: the reset takes the restored version's model and the statement`);
    assert.strictEqual(d3.items[0].price, seed.items[0].price);
    const s5 = await save(reprice(3)); const p5 = await publish(s5);
    assert.deepStrictEqual([s5.status, p5.status], [200, 200], `🔴 RESET-ROLLED-BACK ${rid}: and the next publication carries the pair (${show(p5)})`);
    assert.strictEqual((await record(await active())).extras_model, MODEL[rid]);
    ok(`${rid}: rollback to the pre-migration version is refused, nothing moves; rollback to a migrated version → reset takes its pair + statement → the next publication carries them`);

    // ── the founders' real sequence (r1 §7 / r5 §1): an editor loads the draft BEFORE the population, saves it AFTER, and that
    //    save is the one published — a fresh store, so nothing above has touched the draft ──
    {
      const fs2 = makeDb(); const rtdb2 = createFakeDb({ brands: { [rid]: legacy(rid) }, restaurants: { [rid]: { identity: { name: 'L' } } }, brand_members: { [rid]: { owners: { ownerA: { granted_at: 1 } } } } });
      await fs2.collection('restaurants').doc(rid).set({ name: rid, pricing_key_mode: MODE[rid], active: true, schema_version: 2 });
      const w0 = (await quiet(() => publishVersion(fs2, rid, inputOf(rid, seed, 'm0'), { expected: { activeVersionId: null } }))).versionId;
      await beforeMigration(fs2, w0);
      const loaded = clone((await PR.readDraftFrom(fs2, rid)).source);   // what the editor holds
      assert.deepStrictEqual(['extras_model' in loaded, 'weekend_policy' in loaded.structure], [false, false], 'premise: the editor\'s draft predates the population');
      assert.strictEqual((await POP.run({ fs: fs2, rid, extrasModel: MODEL[rid], apply: true })).ok, true);
      const deps2 = { db: fs2, authorize: owner, readActiveBuilt: (r) => PR.readActiveBuiltFrom(fs2, r), toPrecondition: PROD_DECODE, addProduct: addProductIo({ fs: fs2, rtdb: rtdb2 }) };
      const sv = await quiet(async () => editCatalogCore(deps2, { restaurantId: rid, source: loaded, baseSourceUpdateTime: (await PR.readDraftFrom(fs2, rid)).updateTime }, {}));
      assert.strictEqual(sv.status, 200, `🔴 OLD-DRAFT-SAVE ${rid}: a draft loaded before the population saves after it (${show(sv)})`);
      assert.deepStrictEqual(pair((await PR.readDraftFrom(fs2, rid)).source), [MODEL[rid], { authored: true }], `🔴 OLD-DRAFT-SAVE ${rid}: the stored model and statement survive that save`);
      const pb = await quiet(() => publishEditedCore({ db: fs2, authorize: owner, readActiveBuilt: (r) => PR.readActiveBuiltFrom(fs2, r), readDraft: (r) => PR.readDraftFrom(fs2, r), publishVersion, addProduct: addProductIo({ fs: fs2, rtdb: rtdb2 }) },
        { restaurantId: rid, token: sv.body.token, acknowledgedChanges: ((sv.body.diff && sv.body.diff.largeChangeSet) || []).map((l) => ({ key: l.key, surface: l.surface })), ...(rid === 'x_pizza' ? { fiscalAck: true } : {}) }, {}));
      assert.strictEqual(pb.status, 200, `🔴 OLD-DRAFT-PUBLISH ${rid}: and it publishes (${show(pb)})`);
      const w1 = await CF.getActiveVersionId(fs2, rid); assert.notStrictEqual(w1, w0);
      const rec = (await fs2.collection('restaurants').doc(rid).collection('versions').doc(w1).get()).data();
      assert.deepStrictEqual([rec.key_mode, rec.extras_model, !!(rec.weekend_policy && rec.weekend_policy.authored === true && Array.isArray(rec.weekend_policy.keys))], [MODE[rid], MODEL[rid], true], `🔴 OLD-DRAFT-PUBLISH ${rid}: the version published from that save carries the pair and the wrapped policy`);
      ok(`${rid}: a draft loaded before the population, saved after it and published: the version carries the pair and the policy`);
    }
  }
  FINISHED = true;
  console.log(`\npricing-pair-lifecycle: OK (${n})`);
})().catch((e) => { console.error('pricing-pair-lifecycle FAILED:', e && (e.stack || e.message)); process.exit(1); });
