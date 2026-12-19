'use strict';
// B5 — the read-only preflight (tools/pricing-pair-preflight.js), on data the REAL writers produced: the real publisher (with the
// real mirror writer), the real populate tool, the real rollback. Both founders walk the migration; each gate says pass / fail at
// the right step, and the tool writes nothing and prints no menu content.   Run: node tools/pricing-pair-preflight.test.js
// COMMIT B: nothing publishes a version without the pair any more, so the PRE-MIGRATION world of step 0 is a real publication whose
// record, snapshot and mirror are rewritten without the two fields (`age` — exactly the shape those live documents have), and a
// source from before the migration is the seed without them. The gate has no «equals today» (there is no code rule to compare
// with): PF-NO-CODE-LITERAL proves the tool reads none.
const assert = require('assert');
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'l'.repeat(32);
const { makeDb } = require('../catalog/firestore-fake');
const { createFakeDb } = require('../merchant/_fake-db');
const { publishVersion, rollbackVersion } = require('../catalog/catalog-publish');
const { makeRtdbMirror } = require('../catalog/mirror-rtdb');
const { buildSourceCandidate } = require('../catalog/candidate-validate');
const { buildSourceFromCode } = require('./seed-source-store');
const { sourceRefOf, canonicalize } = require('../catalog/source-store');
const CF = require('../catalog/catalog-firestore');
const POP = require('./populate-pricing-pair');
const PF = require('./pricing-pair-preflight');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('pricing-pair-preflight: FAILED — exited without completing'); process.exitCode = 1; } });
const quiet = async (f) => { const l = console.log, w = console.warn; console.log = () => {}; console.warn = () => {}; try { return await f(); } finally { console.log = l; console.warn = w; } };
const MODE = { x_pizza: 'name', la_musa: 'id' }; const MODEL = { x_pizza: 'count_once', la_musa: 'qty' };
const inputOf = (rid, src, sha) => { const { inputs, built } = buildSourceCandidate(rid, src);
  return { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: sha, key_mode: built.key_mode, extras_model: built.extras_model, ...(built.extras_model ? { extras_model: built.extras_model } : {}) }; };

(async () => {
  const fs = makeDb(); const rtdb = createFakeDb({}); const mirror = makeRtdbMirror(rtdb);
  const RIDS = ['x_pizza', 'la_musa'];
  const gate = async (g) => PF.run({ fs, rtdb, gate: g });
  const rowOf = (r, rid) => r.rows.find((x) => x.rid === rid);
  const v = {};
  // the pre-migration shape of a published version: its record, snapshot and mirror carry neither field
  const strip = ({ extras_model: _m, weekend_policy: _w, ...rest }) => rest;
  const age = async (rid, vid) => { const r = fs.collection('restaurants').doc(rid);
    for (const ref of [r.collection('versions').doc(vid), r.collection('meta').doc('active_snapshot')]) await ref.set(strip((await ref.get()).data()));
    const m = rtdb.ref(`catalog_snapshot/${rid}`); await m.set(strip((await m.once('value')).val())); };
  for (const rid of RIDS) {
    await fs.collection('restaurants').doc(rid).set({ name: rid, pricing_key_mode: MODE[rid], active: true });
    const seed = canonicalize(buildSourceFromCode(rid));
    v[rid] = [(await quiet(() => publishVersion(fs, rid, inputOf(rid, seed, 'pf0'), { mirror, expected: { activeVersionId: null } }))).versionId];
    await age(rid, v[rid][0]);
    const old = JSON.parse(JSON.stringify(seed)); delete old.extras_model; delete old.structure.weekend_policy;   // a source from before the migration
    await sourceRefOf(fs, rid).set(canonicalize(old));
  }
  await fs.collection('restaurants').doc('retired_r').set({ name: 'old', active: false });   // an inactive profile never blocks a gate
  // every document the tool reads, with its update time, and the whole mirror tree: any write would move one of them
  const dump = async () => { const out = [];
    for (const rid of RIDS) { const r = fs.collection('restaurants').doc(rid);
      for (const ref of [r, sourceRefOf(fs, rid), r.collection('meta').doc('active_snapshot'), r.collection('meta').doc('active_version'), r.collection('versions').doc(v[rid][v[rid].length - 1])]) { const sn = await ref.get(); out.push([ref.path, sn.exists, String(sn.updateTime && (sn.updateTime.toMillis ? `${sn.updateTime.seconds}.${sn.updateTime.nanoseconds}` : sn.updateTime)), JSON.stringify(sn.data())]); } }
    return JSON.stringify([out, rtdb.get('catalog_snapshot'), (await fs.collection('restaurants').get()).docs.length]); };

  // ── step 0: today (legacy versions, no model anywhere) ──
  {
    const before = await dump();
    assert.ok(before.length > 2000 && /updateTime|\d+\.\d+/.test(before), 'premise: the state snapshot is real');
    const p = await gate('populate'); const f = await gate('flip');
    assert.deepStrictEqual([p.pass, p.failing, p.active], [true, [], 2], `🔴 PF-POPULATE-READY: both founders are ready for the populate tool (${JSON.stringify(p.failing)})`);
    assert.deepStrictEqual([f.pass, f.failing.sort()], [false, ['la_musa', 'x_pizza']], '🔴 PF-FLIP-REFUSES-NO-PAIR: an active restaurant whose current version lacks the pair ⇒ the flip gate does not pass, and names it');
    for (const rid of RIDS) { const r = rowOf(f, rid); assert.deepStrictEqual([r.resolves, r.version.pair, r.snapshot.pair, r.mirror.pair, r.version.policy], ['missing:no_pair', false, false, false, false], `🔴 PF-ROW-LEGACY ${rid}`); }
    assert.strictEqual(await dump(), before, '🔴 PF-READ-ONLY: the preflight writes nothing');
    ok('today: the populate gate passes, the flip gate does not; every row says «missing:no_pair»; nothing is written');
  }
  // ── step 1: populated, not yet published ──
  for (const rid of RIDS) assert.strictEqual((await POP.run({ fs, rid, extrasModel: MODEL[rid], apply: true })).ok, true);
  {
    const f = await gate('flip');
    assert.strictEqual(f.pass, false, '🔴 PF-FLIP-NEEDS-PUBLISH: a populated source is not enough — the version, snapshot and mirror must carry the pair themselves');
    for (const rid of RIDS) { const r = rowOf(f, rid); assert.deepStrictEqual([r.resolves, 'equals_today' in r, 'pair' in r.profile, r.source.pair, r.source.statement, r.version.pair], ['missing:no_pair', false, false, true, true, false], `🔴 PF-ROW-POPULATED ${rid}: the pair is read from the version only (${JSON.stringify(r)})`); }
    // a profile that DOES state a model (an older populate) still supplies nothing
    { const ref = fs.collection('restaurants').doc('x_pizza'); const was = (await ref.get()).data(); await ref.set({ ...was, pricing_extras_model: MODEL.x_pizza });
      assert.strictEqual(rowOf(await gate('flip'), 'x_pizza').resolves, 'missing:no_pair', '🔴 PF-NO-PROFILE: a model on the profile is never a pair'); await ref.set(was); }
    ok('populated: the source states the pair, the version does not — «missing:no_pair», whatever a profile holds; the flip gate waits for the publication');
  }
  // ── step 2: one founder publishes ──
  const publish = async (rid, sha) => { const src = (await sourceRefOf(fs, rid).get()).data(); const prev = await CF.getActiveVersionId(fs, rid);
    const r = await quiet(() => publishVersion(fs, rid, inputOf(rid, src, sha), { mirror, expected: { activeVersionId: prev } })); v[rid].push(r.versionId); };
  await publish('x_pizza', 'pf1');
  {
    const f = await gate('flip');
    assert.deepStrictEqual([f.pass, f.failing], [false, ['la_musa']], '🔴 PF-FLIP-EVERY-ACTIVE: the gate needs EVERY active restaurant');
    const r = rowOf(f, 'x_pizza');
    assert.deepStrictEqual([r.gate_flip, r.resolves, r.version.pair && r.snapshot.pair && r.mirror.pair, r.version.policy && r.snapshot.policy && r.mirror.policy], [true, 'version', true, true], `🔴 PF-ROW-MIGRATED x_pizza: ${JSON.stringify(r)}`);
    assert.ok(r.version.policy_keys > 0 && r.mirror.policy_keys === r.version.policy_keys, '🔴 PF-POLICY-COUNT: the row counts the policy\'s keys (a count, never the keys)');
  }
  await publish('la_musa', 'pf1');
  {
    const f = await gate('flip');
    assert.deepStrictEqual([f.pass, f.failing], [true, []], `🔴 PF-FLIP-PASSES: both founders migrated ⇒ the datastore gate for commit B passes (${JSON.stringify(f.failing)})`);
    assert.deepStrictEqual([rowOf(f, 'la_musa').mirror.policy, rowOf(f, 'la_musa').mirror.policy_keys], [true, 0], '🔴 PF-EMPTY-POLICY-MIRROR: an authored EMPTY policy is still a policy on the mirror (the wrapper survives the dropped empty list)');
    ok('after both publications: version, snapshot and mirror each carry the pair and the policy, agreeing — the flip gate passes');
  }
  // ── what must fail the flip gate ──
  {
    // a rollback to the pre-migration version is REFUSED by the real rollback (nothing changes), so it cannot un-pass the gate…
    await assert.rejects(() => quiet(() => rollbackVersion(fs, 'la_musa', v.la_musa[0], { mirror, expected: { activeVersionId: v.la_musa[1] } })), /rollback_target_pre_migration/, '🔴 PF-ROLLBACK-REFUSED: a pre-migration version is never restored');
    let f = await gate('flip');
    assert.deepStrictEqual([f.pass, f.failing], [true, []], '🔴 PF-ROLLBACK-REFUSED: the gate still passes — the refused rollback changed nothing');
    // …and ONE active restaurant whose current version lost the pair fails it, by name (the other still migrated)
    { const keep = {}; const r = fs.collection('restaurants').doc('la_musa'); const refs = [r.collection('versions').doc(v.la_musa[1]), r.collection('meta').doc('active_snapshot')];
      for (const ref of refs) keep[ref.path] = (await ref.get()).data(); const mref = rtdb.ref('catalog_snapshot/la_musa'); const mwas = (await mref.once('value')).val();
      await age('la_musa', v.la_musa[1]); f = await gate('flip');
      assert.deepStrictEqual([f.pass, f.failing, rowOf(f, 'la_musa').resolves], [false, ['la_musa'], 'missing:no_pair'], '🔴 PF-FLIP-REFUSES-NO-PAIR: one active restaurant on a pair-less version fails the gate');
      for (const ref of refs) await ref.set(keep[ref.path]); await mref.set(mwas); assert.strictEqual((await gate('flip')).pass, true); }
    // a stale mirror (another version's), a mirror without the policy, a mirror that lost the model
    const ref = rtdb.ref('catalog_snapshot/x_pizza'); const good = (await ref.once('value')).val();
    for (const [label, bad] of [['a mirror of another version', { ...good, version: 'v-other' }], ['a mirror without the policy', (({ weekend_policy: _w, ...rest }) => rest)(good)], ['a mirror without the model', (({ extras_model: _m, ...rest }) => rest)(good)], ['a mirror whose model disagrees', { ...good, key_mode: 'id', extras_model: 'qty' }], ['no mirror', null],
      // Codex #738 P2-4: the SAME NUMBER of policy keys, but not the same keys — a count would call these equal
      ['a mirror whose policy has as many keys, one of them different', { ...good, weekend_policy: { ...good.weekend_policy, keys: [...good.weekend_policy.keys.slice(1), 'tb_not_a_weekend_key'] } }]]) {
      if (bad && bad.weekend_policy && good.weekend_policy && bad.weekend_policy !== good.weekend_policy) assert.strictEqual(bad.weekend_policy.keys.length, good.weekend_policy.keys.length, 'premise: the same count');
      await ref.set(bad); f = await gate('flip');
      assert.deepStrictEqual([f.pass, f.failing], [false, ['x_pizza']], `🔴 PF-MIRROR ${label} fails the gate`);
    }
    await ref.set(good); assert.strictEqual((await gate('flip')).pass, true);
    assert.strictEqual((await PF.run({ fs: makeDb(), rtdb, gate: 'flip' })).pass, false, '🔴 PF-NO-ACTIVE: no active restaurant is never a pass');
    assert.strictEqual((await PF.run({ fs, rtdb, gate: 'nope' })).refused, 'bad_arguments');
    ok('a pre-migration rollback is refused and changes nothing; a current version without the pair, and a stale / policy-less / model-less / disagreeing / missing mirror, each fail the flip gate');
  }
  // ── PF-NO-CODE-LITERAL + PC-ONE-VERDICT: the gate is a function of the documents alone ──
  {
    const fsx = require('fs'); const path = require('path');
    const code = (rel) => fsx.readFileSync(path.join(__dirname, '..', rel), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s\/\/ .*$/gm, '');
    const TOOL = code('tools/pricing-pair-preflight.js'); const CARRIERS = code('catalog/pricing-carriers.js');
    for (const [name, src] of [['the tool', TOOL], ['the verdict module', CARRIERS]]) {
      for (const lit of RIDS) assert.ok(!new RegExp(`['"\`]${lit}['"\`]`).test(src), `🔴 PF-NO-CODE-LITERAL: ${name} names no restaurant (${lit})`);
      assert.ok(!/todayOf|equals_today|codeSeedPairOf|CODE_SEED_PAIR|MENU_BY_RESTAURANT|EXTRAS_BY_RESTAURANT|defaultKeyMode|extrasModelInForce|require\('\.\.\/menu-pricing'\)/.test(src), `🔴 PF-NO-CODE-LITERAL: ${name} reads no code pricing rule and takes no «today»`);
    }
    // the verdict module's WHOLE load graph, in a fresh process: itself and the two pure modules it judges with — nothing restaurant-keyed
    const graph = JSON.parse(require('child_process').execFileSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(__dirname, '..', 'catalog', 'pricing-carriers.js'))}); process.stdout.write(JSON.stringify(Object.keys(require.cache).map((p) => require('path').relative(${JSON.stringify(path.join(__dirname, '..'))}, p)).sort()))`], { encoding: 'utf8' }));
    assert.deepStrictEqual(graph, ['catalog/pricing-carriers.js', 'catalog/pricing-meta.js', 'catalog/weekend-policy.js'], '🔴 PF-NO-CODE-LITERAL: the verdict loads only itself, the pair validator and the policy reader');
    // a «today» handed to run is not an input: the verdict is identical
    const base = await gate('flip');
    assert.deepStrictEqual(await PF.run({ fs, rtdb, gate: 'flip', todayOf: () => ({ key_mode: 'name', extras_model: 'count_once' }) }), base, '🔴 PF-NO-CODE-LITERAL: run takes no todayOf — one handed in changes nothing');
    // the SAME real documents judged under another restaurant's id — one whose code seed states a DIFFERENT pair, and one no code knows — give the same verdict
    const docsOf = async (rid) => { const r = fs.collection('restaurants').doc(rid); const vid = v[rid][v[rid].length - 1];
      return { profile: (await r.get()).data(), source: (await sourceRefOf(fs, rid).get()).data(), record: (await r.collection('versions').doc(vid).get()).data(), snapshot: (await r.collection('meta').doc('active_snapshot').get()).data(), mirror: (await rtdb.ref(`catalog_snapshot/${rid}`).once('value')).val(), activeVersionId: vid }; };
    const lm = await docsOf('la_musa'); const own = PF.assess('la_musa', lm);
    assert.strictEqual(own.gate_flip, true, 'premise: the migrated restaurant passes under its own id');
    for (const other of ['x_pizza', 'tienda_c']) { const { rid: _r, ...a } = PF.assess(other, lm); const { rid: _o, ...b } = own; assert.deepStrictEqual(a, b, `🔴 PF-NO-CODE-LITERAL: the verdict of the same documents does not depend on the restaurant id (${other})`); }
    // PC-ONE-VERDICT: the tool imports the ONE verdict and holds no carrier logic of its own
    assert.ok(/const \{ carrierOf, publishedWithPair \} = require\('\.\.\/catalog\/pricing-carriers'\)/.test(TOOL), '🔴 PC-ONE-VERDICT: the preflight imports the shared verdict');
    assert.strictEqual(PF.carrierOf, require('../catalog/pricing-carriers').carrierOf, '🔴 PC-ONE-VERDICT: the very same function');
    assert.ok(/row\.gate_flip = v\.ok;/.test(TOOL) && (TOOL.match(/publishedWithPair\(/g) || []).length === 1, '🔴 PC-ONE-VERDICT: the flip gate IS the shared verdict\'s answer');
    assert.ok(!/readPublished|validPair\([^)]*extras_model\)[^;]*weekend|policy_digest|snapshot\.version ===|mirror\.version ===/.test(TOOL.replace(/source: \{[^\n]*\n/, '')), '🔴 PC-ONE-VERDICT: no carrier logic (policy reading, digest, version match) is defined in the tool');
    const verdict = require('../catalog/pricing-carriers').publishedWithPair(lm);
    assert.deepStrictEqual([own.gate_flip, own.version, own.snapshot, own.mirror, own.resolves], [verdict.ok, verdict.version, verdict.snapshot, verdict.mirror, verdict.resolves], '🔴 PC-ONE-VERDICT: the row is the verdict\'s own fields');
    ok('the gate reads no code rule: no restaurant literal, no «today», a three-module pure load graph, the same verdict under any restaurant id; the tool uses the ONE shared verdict');
  }
  // ── the printed rows carry no menu content ──
  {
    const f = await gate('flip'); const text = f.rows.map(PF.describe).join('\n');
    const src = (await sourceRefOf(fs, 'x_pizza').get()).data();
    for (const leak of [src.items[0].key, src.items[0].display.name, src.extras[0].key]) assert.ok(!text.includes(leak), '🔴 PF-NAMES-ONLY: no menu key or name is printed');
    const wk = [...require('../catalog/weekend-policy').readPublished(rowOf(f, 'x_pizza').version && (await fs.collection('restaurants').doc('x_pizza').collection('versions').doc(v.x_pizza[v.x_pizza.length - 1]).get()).data().weekend_policy).keys];
    assert.ok(wk.length > 0, 'premise: the policy has keys'); for (const k of wk) assert.ok(!text.includes(k), '🔴 PF-NAMES-ONLY: no weekend key is printed');
    assert.ok(!/[0-9a-f]{32}/.test(text), '🔴 PF-NAMES-ONLY: the key-set digest is compared, never printed');
    assert.ok(/x_pizza {2}active yes {2}resolves version$/m.test(text) && !/today/.test(text) && /mirror {4}pair yes policy yes \(\d+ keys\)/.test(text), `🔴 PF-OUTPUT: ${text.split('\n')[0]}`);
    ok('the output is ids, field names, yes / no and counts only');
  }
  // ── B12b: --gate readiness — the two counts the release needs at 0 ──
  {
    const W = require('../test/_formless-world');
    const w = await W.emptyWorld();
    const g = () => PF.run({ fs: w.fs, rtdb: w.rtdb, gate: 'readiness' });
    const r0 = await g();
    assert.deepStrictEqual([r0.pass, r0.menu_without_publication, r0.version_without_pair], [true, [], []], '🔴 PF-READY-CLEAN: a catalog with no kitchen list and no version counts in neither');
    await w.rtdb.ref(`menus/${w.rid}`).set({ v: 1 });   // the anomaly itself: a kitchen-list node no publication stands behind (no real writer produces it)
    const r1 = await g();
    assert.deepStrictEqual([r1.pass, r1.menu_without_publication, r1.version_without_pair], [false, [w.rid], []], '🔴 PF-READY-MENU: a kitchen list with no active version is counted and stops the gate');
    await w.rtdb.ref(`menus/${w.rid}`).remove();
    await W.publishFirstMenu({ fs: w.fs, rtdb: w.rtdb, loc: w.loc, catalogId: w.rid, uid: W.OWNER });
    const r2 = await g();
    assert.ok((await w.rtdb.ref(`menus/${w.rid}`).once('value')).val() != null, 'premise: the real publication wrote the kitchen list');
    assert.deepStrictEqual([r2.pass, r2.menu_without_publication, r2.version_without_pair], [true, [], []], '🔴 PF-READY-PUBLISHED: a real publication (version, snapshot, mirror, kitchen list) passes');
    await w.rtdb.ref(`catalog_snapshot/${w.rid}`).remove();
    const r3 = await g();
    assert.deepStrictEqual([r3.pass, r3.menu_without_publication, r3.version_without_pair], [false, [], [w.rid]], '🔴 PF-READY-PAIR: an active version whose mirror is gone is counted and stops the gate');
    ok('--gate readiness: «menu but no publication» and «active version without a full pair» are each counted; both 0 passes');
  }
  FINISHED = true;
  console.log(`\npricing-pair-preflight: OK (${n})`);
})().catch((e) => { console.error('pricing-pair-preflight FAILED:', e && (e.stack || e.message)); process.exit(1); });
