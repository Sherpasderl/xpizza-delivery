'use strict';
// The shared in-memory RTDB (merchant/_fake-db.js) — its OWN suite (PLAN-3a-merchant-reviews-v2 r6.2 §2). The transaction must behave
// like RTDB's compare-and-set: a value that changed between the updater's run and the put forces a RE-RUN of the updater on the new
// value. The additive one-shot hook afterUpdater(path, proposed) runs AFTER the updater and BEFORE the compare, so a test can commit a
// competing write exactly in that gap (onTxn runs BEFORE the updater, so it can never prove a re-run).
// Run: node merchant/_fake-db.test.js
const assert = require('assert');
const { createFakeDb } = require('./_fake-db');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { process.stderr.write('🔴 _fake-db: FAILED — exited without completing (a hang)\n'); process.exitCode = 1; } });

(async () => {
  // ── 1. afterUpdater: a write committed between the updater's run and the put ⇒ the updater RE-RUNS on the winner's value ──
  {
    const fake = createFakeDb({ cfg: { v: 1 } });
    const seen = [];
    fake.hooks.afterUpdater = async (p, proposed) => {
      assert.strictEqual(p, 'cfg', 'the hook names the transaction path');
      assert.deepStrictEqual(proposed, { v: 2 }, 'the hook sees the first run\'s proposal');
      await fake.ref('cfg').set({ v: 10 });
    };
    const r = await fake.ref('cfg').transaction((cur) => { seen.push(cur); return { v: cur.v + 1 }; });
    assert.deepStrictEqual(seen, [{ v: 1 }, { v: 10 }], 'afterUpdater self-test: the updater ran TWICE and its second input is the injected value');
    assert.strictEqual(r.committed, true);
    assert.deepStrictEqual(fake.get('cfg'), { v: 11 }, 'afterUpdater self-test: the retry committed on the winner\'s value');
    assert.strictEqual(fake.hooks.afterUpdater, null, 'the hook is one-shot');
  }
  ok('afterUpdater: a competing write between the updater and the put ⇒ the updater re-runs on the winner\'s value (RTDB compare-and-set)');

  // ── 2. without the hook: byte-identical behaviour (one run, the proposal committed); onTxn unchanged ──
  {
    const fake = createFakeDb({ cfg: { v: 1 } });
    const seen = [];
    await fake.ref('cfg').transaction((cur) => { seen.push(cur); return { v: cur.v + 1 }; });
    assert.deepStrictEqual([seen, fake.get('cfg')], [[{ v: 1 }], { v: 2 }], 'no hook ⇒ one run, committed');
    const g = createFakeDb({ cfg: { v: 1 } });
    const seen2 = [];
    g.hooks.onTxn = async () => { await g.ref('cfg').set({ v: 5 }); };
    await g.ref('cfg').transaction((cur) => { seen2.push(cur); return { v: cur.v + 1 }; });
    assert.deepStrictEqual([seen2, g.get('cfg')], [[{ v: 5 }], { v: 6 }], 'onTxn still runs BEFORE the updater (one run on the injected value)');
  }
  ok('without afterUpdater the transaction is unchanged; onTxn keeps its before-the-updater timing');

  // ── 3. orderByKey parity with the REAL Admin SDK query builder (PLAN-5f-merit-rebase r1 P2-1 / r5): one builder that refuses at
  //     CONSTRUCTION what the SDK refuses (probed: construction only, a demo app, no network), refuses integer-like child keys and
  //     boundaries BEFORE any filter/limit (the SDK orders them numerically; this fake does not model that), and keeps every legal mode ──
  {
    const admin = require('firebase-admin');
    const app = admin.apps.find((a) => a && a.name === 'fdb-parity') || admin.initializeApp({ projectId: 'demo-fdb', databaseURL: 'https://demo-fdb.firebaseio.com' }, 'fdb-parity');
    const sdk = app.database().ref('x');
    const fk = createFakeDb({ x: { a: 1, b: 2, c: 3, d: 4 } }).ref('x');
    const BAD = {
      'limitToFirst(0)': (r) => r.orderByKey().limitToFirst(0), 'limitToFirst(1.5)': (r) => r.orderByKey().limitToFirst(1.5),
      'limitToFirst(-1)': (r) => r.orderByKey().limitToFirst(-1), 'limitToFirst("2")': (r) => r.orderByKey().limitToFirst('2'),
      'limitToLast(0)': (r) => r.orderByKey().limitToLast(0), 'two limits': (r) => r.orderByKey().limitToFirst(1).limitToFirst(2),
      'mixed limits': (r) => r.orderByKey().limitToFirst(1).limitToLast(2), 'two starts': (r) => r.orderByKey().startAt('a').startAfter('b'),
      'two ends': (r) => r.orderByKey().endAt('a').endBefore('b'), 'number bound': (r) => r.orderByKey().startAt(5),
      'two orderBy': (r) => r.orderByKey().orderByKey(),
      'key startAt(a, b)': (r) => r.orderByKey().startAt('a', 'b'), 'key endBefore(a, b)': (r) => r.orderByKey().endBefore('a', 'b'),
      'child limitToLast(0)': (r) => r.orderByChild('ts').limitToLast(0), 'child limitToLast(1.5)': (r) => r.orderByChild('ts').limitToLast(1.5),
      'child limitToLast("2")': (r) => r.orderByChild('ts').limitToLast('2'),   // Codex #280: every builder's arguments and limits
    };
    for (const [k, f] of Object.entries(BAD)) {
      assert.throws(() => f(sdk), `🔴 FDB-PARITY: the REAL SDK accepts ${k} (the probe is stale)`);
      assert.throws(() => f(fk), `🔴 FDB-PARITY: the fake accepts ${k}, the SDK refuses it`);
    }
    const keys = async (q) => Object.keys((await q.once('value')).val() || {});
    assert.deepStrictEqual([
      await keys(fk.orderByKey().endBefore('c').limitToFirst(1)), await keys(fk.orderByKey().startAfter('a').limitToFirst(2)),
      await keys(fk.orderByKey().limitToFirst(2)), await keys(fk.orderByKey().limitToLast(1)), await keys(fk.orderByKey().limitToLast(3)),
      await keys(fk.orderByKey().startAt('b').endAt('c')), await keys(fk.orderByKey().startAt('b').limitToLast(1)),
    ], [['a'], ['b', 'c'], ['a', 'b'], ['d'], ['b', 'c', 'd'], ['b', 'c'], ['d']], '🔴 FDB-OK: every legal mode keeps its SDK result');
    assert.strictEqual((await createFakeDb({ x: {} }).ref('x').orderByKey().limitToLast(1).once('value')).val(), null, '🔴 FDB-OK: an empty range is null, as the SDK');
    const ik = createFakeDb({ x: { a: 1, 12: 2, b: 3 } }).ref('x');
    await assert.rejects(ik.orderByKey().limitToLast(1).once('value'), /integer-like/, '🔴 FDB-INT: an integer-like CHILD key is refused before the limit');
    await assert.rejects(ik.orderByKey().startAfter('zz').once('value'), /integer-like/, '🔴 FDB-INT: … and before a filter that would exclude it');
    assert.throws(() => fk.orderByKey().startAt('12'), /integer-like/, '🔴 FDB-INT: an integer-like BOUNDARY is refused at construction');
    assert.throws(() => fk.orderByChild('ts').equalTo(1, 'k'), /not modelled/, '🔴 FDB-PARITY: equalTo(value, key) is refused (the fake ignores the key: never silently laxer)');
    await app.delete();   // the probe app holds the event loop open otherwise (construction only: it never connected)
  }
  ok('orderByKey: refuses at construction what the real SDK refuses; integer-like keys / bounds refused before filtering; legal modes unchanged');

  FINISHED = true;
  console.log(`_fake-db: OK (${n})`);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\n`); process.stderr.write(`_fake-db: FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });
