'use strict';
// B5 — the read-only preflight (tools/pricing-pair-preflight.js), on data the REAL writers produced: the real publisher (with the
// real mirror writer), the real populate tool, the real rollback. Both founders walk the migration; each gate says pass / fail at
// the right step, and the tool writes nothing and prints no menu content.   Run: node tools/pricing-pair-preflight.test.js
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
const MP = require('../menu-pricing');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('pricing-pair-preflight: FAILED — exited without completing'); process.exitCode = 1; } });
const quiet = async (f) => { const l = console.log, w = console.warn; console.log = () => {}; console.warn = () => {}; try { return await f(); } finally { console.log = l; console.warn = w; } };
const MODE = { x_pizza: 'name', la_musa: 'id' }; const MODEL = { x_pizza: 'count_once', la_musa: 'qty' };
const todayOf = (rid, profile) => ({ key_mode: MP.effectiveKeyMode(rid, profile.pricing_key_mode), extras_model: MP.extrasModelInForce(rid, null) });   // as the CLI computes it
const inputOf = (rid, src, sha) => { const { inputs, built } = buildSourceCandidate(rid, src);
  return { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: sha, key_mode: built.key_mode, ...(built.extras_model ? { extras_model: built.extras_model } : {}) }; };

(async () => {
  const fs = makeDb(); const rtdb = createFakeDb({}); const mirror = makeRtdbMirror(rtdb);
  const RIDS = ['x_pizza', 'la_musa'];
  const gate = async (g) => PF.run({ fs, rtdb, gate: g, todayOf });
  const rowOf = (r, rid) => r.rows.find((x) => x.rid === rid);
  const v = {};
  for (const rid of RIDS) {
    await fs.collection('restaurants').doc(rid).set({ name: rid, pricing_key_mode: MODE[rid], active: true });
    const seed = canonicalize(buildSourceFromCode(rid));
    v[rid] = [(await quiet(() => publishVersion(fs, rid, inputOf(rid, seed, 'pf0'), { mirror, expected: { activeVersionId: null } }))).versionId];
    await sourceRefOf(fs, rid).set(seed);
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
    assert.deepStrictEqual([f.pass, f.failing.sort()], [false, ['la_musa', 'x_pizza']], '🔴 PF-FLIP-BLOCKED: nothing carries the pair yet — the flip gate does not pass');
    for (const rid of RIDS) { const r = rowOf(f, rid); assert.deepStrictEqual([r.resolves, r.version.pair, r.snapshot.pair, r.mirror.pair, r.version.policy], ['missing:no_pair', false, false, false, false], `🔴 PF-ROW-LEGACY ${rid}`); }
    assert.strictEqual(await dump(), before, '🔴 PF-READ-ONLY: the preflight writes nothing');
    ok('today: the populate gate passes, the flip gate does not; every row says «missing:no_pair»; nothing is written');
  }
  // ── step 1: populated, not yet published ──
  for (const rid of RIDS) assert.strictEqual((await POP.run({ fs, rid, extrasModel: MODEL[rid], apply: true })).ok, true);
  {
    const f = await gate('flip');
    assert.strictEqual(f.pass, false, '🔴 PF-FLIP-NEEDS-PUBLISH: a populated source is not enough — the version, snapshot and mirror must carry the pair themselves');
    for (const rid of RIDS) { const r = rowOf(f, rid); assert.deepStrictEqual([r.resolves, r.equals_today, 'pair' in r.profile, r.source.pair, r.source.statement, r.version.pair], ['missing:no_pair', false, false, true, true, false], `🔴 PF-ROW-POPULATED ${rid}: the pair is read from the version only (${JSON.stringify(r)})`); }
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
    // a rollback to the pre-migration version: snapshot and mirror re-emit the legacy version's (nothing)
    await quiet(() => rollbackVersion(fs, 'la_musa', v.la_musa[0], { mirror, expected: { activeVersionId: v.la_musa[1] } }));
    let f = await gate('flip');
    assert.deepStrictEqual([f.pass, f.failing, rowOf(f, 'la_musa').resolves], [false, ['la_musa'], 'missing:no_pair'], '🔴 PF-ROLLBACK-SEEN: a rollback to a pre-migration version fails the gate');
    await quiet(() => rollbackVersion(fs, 'la_musa', v.la_musa[1], { mirror, expected: { activeVersionId: v.la_musa[0] } }));
    assert.strictEqual((await gate('flip')).pass, true);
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
    // a pair that is NOT what prices the restaurant today
    f = await PF.run({ fs, rtdb, gate: 'flip', todayOf: (rid, p) => (rid === 'la_musa' ? { key_mode: 'id', extras_model: 'count_once' } : todayOf(rid, p)) });
    assert.deepStrictEqual([f.pass, f.failing], [false, ['la_musa']], '🔴 PF-EQUALS-TODAY: a pair that differs from what prices the restaurant today halts the release');
    assert.strictEqual((await PF.run({ fs: makeDb(), rtdb, gate: 'flip', todayOf })).pass, false, '🔴 PF-NO-ACTIVE: no active restaurant is never a pass');
    assert.strictEqual((await PF.run({ fs, rtdb, gate: 'nope', todayOf })).refused, 'bad_arguments');
    ok('a rollback to a legacy version, a stale / policy-less / model-less / disagreeing / missing mirror, and a pair that is not today\'s each fail the flip gate');
  }
  // ── the printed rows carry no menu content ──
  {
    const f = await gate('flip'); const text = f.rows.map(PF.describe).join('\n');
    const src = (await sourceRefOf(fs, 'x_pizza').get()).data();
    for (const leak of [src.items[0].key, src.items[0].display.name, src.extras[0].key]) assert.ok(!text.includes(leak), '🔴 PF-NAMES-ONLY: no menu key or name is printed');
    const wk = [...require('../catalog/weekend-policy').readPublished(rowOf(f, 'x_pizza').version && (await fs.collection('restaurants').doc('x_pizza').collection('versions').doc(v.x_pizza[v.x_pizza.length - 1]).get()).data().weekend_policy).keys];
    assert.ok(wk.length > 0, 'premise: the policy has keys'); for (const k of wk) assert.ok(!text.includes(k), '🔴 PF-NAMES-ONLY: no weekend key is printed');
    assert.ok(!/[0-9a-f]{32}/.test(text), '🔴 PF-NAMES-ONLY: the key-set digest is compared, never printed');
    assert.ok(/x_pizza {2}active yes {2}resolves version {2}equals today yes/.test(text) && /mirror {4}pair yes policy yes \(\d+ keys\)/.test(text), `🔴 PF-OUTPUT: ${text.split('\n')[0]}`);
    ok('the output is ids, field names, yes / no and counts only');
  }
  FINISHED = true;
  console.log(`\npricing-pair-preflight: OK (${n})`);
})().catch((e) => { console.error('pricing-pair-preflight FAILED:', e && (e.stack || e.message)); process.exit(1); });
