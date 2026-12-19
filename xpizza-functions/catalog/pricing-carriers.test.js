'use strict';
// B5 commit B (PLAN-5f-B5-pricing-keying r7 addendum A7) — THE ONE VERDICT «this menu is published WITH its pricing pair»
// (catalog/pricing-carriers.js publishedWithPair), on the three documents the REAL publisher and the REAL mirror writer
// produced. Each damaged case below is that real publication with exactly one field of one carrier changed — the shape a
// carrier has when it was written before the migration, by another version, or only partly.
// The activation-readiness fold (G7a A4) calls this same function: «mirror without the pair ⇒ not published» and
// «all three ⇒ published» are asserted here on the verdict.   Run: node catalog/pricing-carriers.test.js
const assert = require('assert');
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'c'.repeat(32);
const fsx = require('fs'); const path = require('path');
const { makeDb } = require('./firestore-fake');
const { createFakeDb } = require('../merchant/_fake-db');
const { publishVersion } = require('./catalog-publish');
const { makeRtdbMirror } = require('./mirror-rtdb');
const { buildSourceCandidate } = require('./candidate-validate');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { canonicalize } = require('./source-store');
const { activePointerRef } = require('./catalog-firestore');
const PC = require('./pricing-carriers');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('pricing-carriers: FAILED — exited without completing'); process.exitCode = 1; } });
const quiet = async (f) => { const l = console.log, w = console.warn; console.log = () => {}; console.warn = () => {}; try { return await f(); } finally { console.log = l; console.warn = w; } };
const clone = (v) => JSON.parse(JSON.stringify(v));
const inputOf = (rid, src, sha) => { const { inputs, built } = buildSourceCandidate(rid, src);
  return { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: sha, key_mode: built.key_mode, extras_model: built.extras_model }; };

(async () => {
  const fs = makeDb(); const rtdb = createFakeDb({}); const mirror = makeRtdbMirror(rtdb);
  // the three carriers of one real publication, read the way the preflight reads them
  const published = async (rid) => {
    const seed = canonicalize(buildSourceFromCode(rid));
    const { versionId } = await quiet(() => publishVersion(fs, rid, inputOf(rid, seed, `pc-${rid}`), { mirror, expected: { activeVersionId: null } }));
    const r = fs.collection('restaurants').doc(rid);
    const activeVersionId = ((await activePointerRef(fs, rid).get()).data() || {}).version;
    assert.strictEqual(activeVersionId, versionId, 'premise: the pointer names the version just published');
    return { record: (await r.collection('versions').doc(versionId).get()).data(), snapshot: (await r.collection('meta').doc('active_snapshot').get()).data(),
      mirror: (await rtdb.ref(`catalog_snapshot/${rid}`).once('value')).val(), activeVersionId };
  };
  const W = { withList: await published('x_pizza'), none: await published('la_musa') };
  const CARRIERS = ['record', 'snapshot', 'mirror'];
  const damage = (world, carrier, f) => { const w = clone(world); f(w[carrier]); return w; };

  // ── 1. a real publication is published with its pair ──
  for (const [name, w] of Object.entries(W)) {
    const v = PC.publishedWithPair(w);
    assert.deepStrictEqual([v.ok, v.agree, v.sameVersion, v.resolves], [true, true, true, 'version'], `🔴 PC-PUBLISHED ${name}: the real publisher's three documents are «published with the pair» (${JSON.stringify(v).slice(0, 200)})`);
    for (const c of [v.version, v.snapshot, v.mirror]) assert.deepStrictEqual([c.present, c.pair, c.policy], [true, true, true], `🔴 PC-PUBLISHED ${name}: every carrier holds a valid pair and a well-formed policy`);
  }
  assert.ok(W.withList.record.weekend_policy.keys.length >= 2, 'premise: one world has a weekend list');
  assert.deepStrictEqual([W.none.mirror.weekend_policy.authored, (W.none.mirror.weekend_policy.keys || []).length, (W.none.record.weekend_policy.keys || []).length], [true, 0, 0], 'premise: the other is «authored, none»');
  assert.notDeepStrictEqual([W.withList.record.key_mode, W.withList.record.extras_model], [W.none.record.key_mode, W.none.record.extras_model], 'premise: the two worlds carry different pairs');
  ok('a real publication (a pair with a weekend list; a pair with «authored, none»): published with its pair, three carriers agreeing');

  // ── 2. EVERY carrier is judged — the pair, the policy, each alone ──
  for (const [name, w] of Object.entries(W)) for (const carrier of CARRIERS) {
    const cases = {
      'no extras model': (d) => { delete d.extras_model; },
      'no key mode': (d) => { delete d.key_mode; },
      'an invalid pair (name + qty)': (d) => { d.key_mode = 'name'; d.extras_model = 'qty'; },
      'no weekend policy': (d) => { delete d.weekend_policy; },
      'a malformed weekend policy': (d) => { d.weekend_policy = { authored: true, keys: 'all' }; },
      'a policy that is not authored': (d) => { d.weekend_policy = { keys: [] }; },
    };
    for (const [what, f] of Object.entries(cases)) {
      const v = PC.publishedWithPair(damage(w, carrier, f));
      assert.strictEqual(v.ok, false, `🔴 PC-EVERY-CARRIER ${name}: the ${carrier} with ${what} ⇒ NOT published with the pair`);
      assert.strictEqual(v.agree, false, `🔴 PC-EVERY-CARRIER ${name}: the ${carrier} with ${what} ⇒ the carriers do not agree`);
    }
    const gone = PC.publishedWithPair({ ...clone(w), [carrier]: null });
    assert.strictEqual(gone.ok, false, `🔴 PC-EVERY-CARRIER ${name}: no ${carrier} at all ⇒ not published`);
  }
  // …and the same damage on ALL THREE at once (carriers that agree with each other are still not a publication with the pair)
  for (const [name, w] of Object.entries(W)) for (const [what, f] of Object.entries({
    'no weekend policy': (d) => { delete d.weekend_policy; }, 'the same malformed policy': (d) => { d.weekend_policy = { authored: true, keys: 'all' }; },
    'no extras model': (d) => { delete d.extras_model; }, 'the same invalid pair': (d) => { d.key_mode = 'name'; d.extras_model = 'qty'; } })) {
    const all = clone(w); for (const c of CARRIERS) f(all[c]);
    assert.strictEqual(PC.publishedWithPair(all).ok, false, `🔴 PC-ALL-CARRIERS ${name}: all three carriers with ${what} ⇒ NOT published with the pair (agreeing with each other is not enough)`);
  }
  ok('each of the three carriers alone — without a model, a mode, a policy, with an invalid pair or a malformed policy, or absent — ⇒ not published');

  // ── 3. the carriers must AGREE: the same pair, the same policy KEYS ──
  for (const carrier of CARRIERS) {
    const w = W.none; assert.deepStrictEqual([w.record.key_mode, w.record.extras_model], ['id', 'qty'], 'premise: id + qty');
    const otherPair = PC.publishedWithPair(damage(w, carrier, (d) => { d.extras_model = 'count_once'; }));
    assert.deepStrictEqual([otherPair.ok, otherPair[carrier === 'record' ? 'version' : carrier].pair], [false, true], `🔴 PC-AGREE-PAIR: the ${carrier} carrying another VALID pair ⇒ not published`);
    const L = W.withList; const keys = L.record.weekend_policy.keys;
    const sameCount = PC.publishedWithPair(damage(L, carrier, (d) => { d.weekend_policy = { authored: true, keys: [...keys.slice(1), 'tb_other_dish'].sort() }; }));
    assert.deepStrictEqual([sameCount.ok, sameCount[carrier === 'record' ? 'version' : carrier].policy_keys], [false, keys.length], `🔴 PC-AGREE-KEYS: the ${carrier} holding as many keys but not the same ones ⇒ not published`);
    const fewer = PC.publishedWithPair(damage(L, carrier, (d) => { d.weekend_policy = { authored: true }; }));
    assert.strictEqual(fewer.ok, false, `🔴 PC-AGREE-KEYS: the ${carrier} saying «none» where the others hold a list ⇒ not published`);
  }
  { const L = clone(W.withList); L.mirror.weekend_policy = { authored: true, keys: [...L.record.weekend_policy.keys].reverse() };
    assert.strictEqual(PC.publishedWithPair(L).ok, true, 'the same keys in another order are the same policy'); }
  ok('a carrier with another valid pair, or with as many policy keys but not the same ones ⇒ not published; key order does not matter');

  // ── 4. the snapshot and the mirror must describe the ACTIVE version ──
  {
    const w = W.withList;
    for (const carrier of ['snapshot', 'mirror']) {
      const v = PC.publishedWithPair(damage(w, carrier, (d) => { d.version = 'v-another'; }));
      assert.deepStrictEqual([v.ok, v.agree, v.sameVersion], [false, true, false], `🔴 PC-ACTIVE-VERSION: a ${carrier} of another version (same pair, same policy) ⇒ not published`);
    }
    for (const id of [null, undefined, 'v-another']) assert.strictEqual(PC.publishedWithPair({ ...clone(w), activeVersionId: id }).ok, false, `🔴 PC-ACTIVE-VERSION: active version ${id} ⇒ not published`);
  }
  ok('a snapshot or a mirror of another version, or no active version ⇒ not published');

  // ── 5. only the documents decide: no profile, no restaurant, no code rule ──
  {
    const w = damage(W.none, 'record', (d) => { delete d.key_mode; delete d.extras_model; d.pricing_key_mode = 'id'; d.pricing_extras_model = 'qty'; });
    const v = PC.publishedWithPair(w);
    assert.deepStrictEqual([v.ok, v.resolves], [false, 'missing:no_pair'], '🔴 PC-NO-PROFILE: profile-style fields are never a pair');
    assert.strictEqual(PC.publishedWithPair.length, 1, 'the verdict takes the documents, nothing else');
    assert.deepStrictEqual(PC.publishedWithPair({ ...clone(W.none), profile: { pricing_key_mode: 'name' }, restaurantId: 'x_pizza' }), PC.publishedWithPair(W.none), '🔴 PC-NO-PROFILE: an extra profile or restaurant id changes nothing');
    const code = fsx.readFileSync(path.join(__dirname, 'pricing-carriers.js'), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n').replace(/\s\/\/ .*$/gm, '');
    assert.deepStrictEqual([...code.matchAll(/require\('([^']+)'\)/g)].map((m) => m[1]).sort(), ['./pricing-meta', './weekend-policy', 'crypto'], '🔴 PC-PURE: the verdict loads the pair resolver, the policy reader and a hash — nothing else');
    assert.ok(!/restaurantId|\brid\b|profile|MENU_BY_RESTAURANT|CODE_SEED_PAIR/.test(code), '🔴 PC-PURE: handed no restaurant, reads no profile and no code table');
    for (const bad of [{}, { record: 7, snapshot: 'x', mirror: [], activeVersionId: 'v' }]) assert.strictEqual(PC.publishedWithPair(bad).ok, false, 'malformed input ⇒ not published, never a throw');
  }
  ok('only the three documents decide: profile-style fields are no pair; no restaurant, no profile, no code table; malformed input ⇒ not published');

  FINISHED = true;
  console.log(`pricing-carriers: OK (${n})`);
})().catch((e) => { console.error('pricing-carriers FAILED:', e); process.exit(1); });
