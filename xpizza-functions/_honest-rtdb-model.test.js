'use strict';
// Proves the test RTDB model is not laxer than production on the five points codex extra-pay r2 named.
const assert = require('assert');
const { makeHonestDb } = require('./_honest-rtdb-model');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
(async () => {
  const db = makeHonestDb({});
  await assert.rejects(db.ref('a').set({ ok: { 'bad.key': 1 } }), /invalid RTDB key/, 'HRM-NESTED-KEYS: a reserved character in a NESTED key is refused');
  await assert.rejects(db.ref('a').update({ 'x/y': { 'b#': 1 } }), /invalid RTDB key/, 'HRM-NESTED-KEYS: also through update');
  await assert.rejects(db.ref('a').update({ x: { y: undefined } }), /undefined value/, 'HRM-NESTED-KEYS: an undefined value is refused, as the Admin SDK does');
  const dbt = makeHonestDb({}, { now: () => 777 });
  await dbt.ref('al').push({ created_at: { '.sv': 'timestamp' } });
  assert.deepStrictEqual(Object.values(dbt.getAt('al')), [{ created_at: 777 }], 'HRM-NESTED-KEYS: a server timestamp is accepted and resolved, as RTDB does');
  await assert.rejects(dbt.ref('b').set({ x: { '.sv': 'timestamp', y: 1 } }), /invalid RTDB key/, 'HRM-NESTED-KEYS: a dotted key beside other keys is still refused');
  ok('nested keys are validated on set and update');

  await db.ref('o').set({ a: 1, b: null, c: { d: null } });
  assert.deepStrictEqual(db.getAt('o'), { a: 1 }, 'HRM-NULL-PRUNE: null children and emptied objects are not stored');
  await db.ref('o/a').set(null);
  assert.strictEqual(db.getAt('o'), null, 'HRM-NULL-PRUNE: a node emptied of its last child disappears');
  ok('null children pruned; emptied parents disappear');

  await db.ref('s').set({ v: 1 });
  const snap = await db.ref('s').once('value');
  await db.ref('s').set({ v: 2 });
  assert.deepStrictEqual(snap.val(), { v: 1 }, 'HRM-IMMUTABLE-SNAPSHOT: a snapshot never shows a later write');
  const got = snap.val(); got.v = 99;
  assert.deepStrictEqual(snap.val(), { v: 1 }, 'HRM-IMMUTABLE-SNAPSHOT: mutating a returned value does not change the snapshot');
  ok('snapshots are immutable');

  let calls = 0;
  const ab = await db.ref('t').transaction((cur) => { calls += 1; if (cur === null) return; return 1; });
  assert.strictEqual(ab.committed, false, 'HRM-NULL-FIRST: undefined on the uncached null call aborts');
  assert.strictEqual(calls, 1, 'HRM-NULL-FIRST: and is not retried');
  await db.ref('t2').set(5);
  const re = await db.ref('t2').transaction((cur) => (cur === null ? 0 : cur + 1));
  assert.ok(re.committed && db.getAt('t2') === 6, 'HRM-NULL-FIRST: a value from the null call is re-run against the server value');
  ok('null-first: abort honoured; a server mismatch re-runs with the server value');

  const db2 = makeHonestDb({ c: 0 }, { beforeTx: async () => {} });
  let runs = 0;
  const tx = db2.ref('c').transaction((cur) => { runs += 1; if (runs === 2) Promise.resolve().then(() => db2.setAt('c', 10)); return (cur || 0) + 1; });
  const res = await tx;
  assert.ok(res.committed && db2.getAt('c') === 11, `HRM-CONFLICT-RETRY: a write landing mid-transaction re-runs the function on the new value (got ${db2.getAt('c')}, runs ${runs})`);
  ok('a concurrent write during a transaction is a conflict that re-runs it');
  const db3 = makeHonestDb({});
  await db3.ref('a/b').set(1);
  assert.deepStrictEqual(db3.root, { a: { b: 1 } }, 'HRM-ROOT-LIVE: db.root reflects writes made AFTER the model was created (a whole-database comparison is never vacuous)');
  const r1 = db3.root; r1.a.b = 9;
  assert.deepStrictEqual(db3.root, { a: { b: 1 } }, 'HRM-ROOT-LIVE: and is a copy');
  ok('db.root is live and a copy');
  const db4 = makeHonestDb({ q: { b: 1, '10': 2, a: 3, '9': 4, '2147483648': 5, '-1': 6 } });
  const pg = (await db4.ref('q').orderByKey().limitToFirst(4).once('value')).val();
  const sel = async (n) => Object.keys((await db4.ref('q').orderByKey().limitToFirst(n).once('value')).val()).sort();
  assert.deepStrictEqual(await sel(3), ['-1', '10', '9'], `HRM-KEY-ORDER: 32-bit integer keys are selected first, numerically (got ${JSON.stringify(await sel(3))})`);
  assert.deepStrictEqual(await sel(5), ['-1', '10', '2147483648', '9', 'a'], `HRM-KEY-ORDER: then the rest by string — a key past 32 bits is a string (got ${JSON.stringify(await sel(5))})`);
  assert.deepStrictEqual(pg, { '-1': 6, 9: 4, 10: 2, 2147483648: 5 }, 'HRM-KEY-ORDER: a bounded page carries only the first n children');
  assert.strictEqual((await db4.ref('none').orderByKey().limitToFirst(3).once('value')).val(), null, 'HRM-KEY-ORDER: an absent node is null');
  assert.throws(() => db4.ref('q').orderByKey().limitToFirst(0), /invalid limit/, 'HRM-KEY-ORDER: a non-positive limit throws (never everything)');
  ok('key-ordered bounded page');
  for (const bad of ['a.b/c', 'a/b#', 'x/$y', 'q[1]', 'q]', 'a/b\u0000c', 'a/\u001f', 'a/\u007f']) assert.throws(() => db4.ref(bad), /invalid RTDB path/, `HRM-REF-PATH: ref("${bad}") throws, as the Admin SDK does`);
  assert.doesNotThrow(() => db4.ref(''), 'HRM-REF-PATH: the root is a valid ref');
  await assert.rejects(db4.ref('k').set({ 'x\u0001y': 1 }), /invalid RTDB key/, 'HRM-REF-PATH: a control character in a written key is refused, as the Admin SDK does');
  ok('an invalid path throws at ref()');
  // HRM-VALUE-ORDER: orderByValue().endAt(v).limitToFirst(n) — RTDB's value order (null < false < true < numbers < strings <
  // objects; ties by key), endAt inclusive, a bounded page; a non-positive limit throws.
  const db5 = makeHonestDb({ d: { a: 30, b: 10, c: 20, d: 10, e: 'x', f: { z: 1 }, g: true } });
  const vsel = async (end, n) => Object.keys((await db5.ref('d').orderByValue().endAt(end).limitToFirst(n).once('value')).val() || {}).sort();
  assert.deepStrictEqual(await vsel(20, 10), ['b', 'c', 'd', 'g'], `HRM-VALUE-ORDER: endAt 20 keeps true and the numbers <= 20 (got ${JSON.stringify(await vsel(20, 10))})`);
  assert.deepStrictEqual(await vsel(20, 2), ['b', 'g'], `HRM-VALUE-ORDER: the first 2 in value order are true, then 10@b (tie b<d by key) (got ${JSON.stringify(await vsel(20, 2))})`);
  assert.deepStrictEqual(await vsel(5, 10), ['g'], 'HRM-VALUE-ORDER: only true sorts below 5');
  assert.strictEqual((await db5.ref('none').orderByValue().endAt(1).limitToFirst(3).once('value')).val(), null, 'HRM-VALUE-ORDER: an absent node is null');
  assert.throws(() => db5.ref('d').orderByValue().endAt(1).limitToFirst(0), /invalid limit/, 'HRM-VALUE-ORDER: a non-positive limit throws');
  ok('value-ordered bounded page');
  // HRM-EMPTY-ARRAY: RTDB stores an array as children; an EMPTY array (or one of only nulls) has none, so the key is absent
  const db6 = makeHonestDb({});
  await db6.ref('x').set({ a: [], b: [null], c: [1, 2], keep: 1 });
  assert.deepStrictEqual(db6.getAt('x'), { c: [1, 2], keep: 1 }, `HRM-EMPTY-ARRAY: an empty array is absent, as in RTDB (got ${JSON.stringify(db6.getAt('x'))})`);
  ok('an empty array is pruned');
  // Codex #111 P3: the model must not be laxer than the Admin SDK's update validation
  {   // HRM-NONFINITE: NaN / ±Infinity are refused on every write (the SDK refuses a non-finite number)
    const d = makeHonestDb({});
    await assert.rejects(d.ref('x').set(NaN), /non-finite/, 'HRM-NONFINITE: set NaN');
    await assert.rejects(d.ref('x').set({ a: { b: -Infinity } }), /non-finite/, 'HRM-NONFINITE: a nested -Infinity');
    await assert.rejects(d.ref('x').push({ v: Infinity }), /non-finite/, 'HRM-NONFINITE: push');
    await assert.rejects(d.ref('x').transaction(() => ({ v: NaN })), /non-finite/, 'HRM-NONFINITE: a transaction result');
    assert.strictEqual(d.getAt('x'), null, 'HRM-NONFINITE: nothing written');
  }
  ok('NaN / Infinity are refused on set, push, update and transaction');
  {   // HRM-ATOMIC: the WHOLE patch is validated before anything is written
    const d = makeHonestDb({ k: 0 });
    for (const [patch, re] of [[{ ok: 1, 'bad.key': 2 }, /invalid RTDB key/], [{ ok: 1, und: undefined }, /undefined value/], [{ ok: 1, n: NaN }, /non-finite/], [{ ok: 1, deep: { x: { y: Infinity } } }, /non-finite/]]) {
      await assert.rejects(d.ref('').update(patch), re, `HRM-ATOMIC: ${Object.keys(patch).join(',')} refused`);
      assert.deepStrictEqual(d.getAt(''), { k: 0 }, `HRM-ATOMIC: the valid key of a refused patch was NOT written (${Object.keys(patch).join(',')})`);
    }
  }
  ok('a refused update writes NOTHING — the valid keys beside a bad one are not applied');
  {   // HRM-OVERLAP: an update whose paths are ancestor / descendant of each other is refused (the SDK: «… is an ancestor of …»), WHOLE
    const d = makeHonestDb({ a: { keep: 1 } });
    for (const patch of [{ a: { x: 1 }, 'a/b': 2 }, { 'a/b': 1, 'a/b/c': 2 }, { 'a/b/c': 1, a: null }]) {
      await assert.rejects(d.ref('').update(patch), /ancestor/, `HRM-OVERLAP: ${JSON.stringify(patch)} is refused`);
      assert.deepStrictEqual(d.getAt(''), { a: { keep: 1 } }, `HRM-OVERLAP: nothing of ${JSON.stringify(patch)} was written`);
    }
    await assert.rejects(d.ref('a').update({ b: 1, 'b/c': 2 }), /ancestor/, 'HRM-OVERLAP: also under a child ref');
    await d.ref('').update({ 'a/b': 1, 'a/c': 2, 'a/bc': 3 });   // siblings, and a key that only SHARES a prefix ('b' vs 'bc'), are fine
    assert.deepStrictEqual(d.getAt('a'), { keep: 1, b: 1, c: 2, bc: 3 });
  }
  ok('an update with overlapping (ancestor / descendant) paths is refused whole; siblings and prefix-sharing keys are fine');
  {   // HRM-UPDATE-TYPE (Codex #112): the SDK refuses a non-object update (null, an array, a scalar)
    const d = makeHonestDb({ k: 1 });
    for (const bad of [null, undefined, [1], 5, 'x', true]) await assert.rejects(d.ref('').update(bad), /update: /, `HRM-UPDATE-TYPE: ${JSON.stringify(bad)} refused`);
    assert.deepStrictEqual(d.getAt(''), { k: 1 }, 'HRM-UPDATE-TYPE: nothing written');
    await d.ref('').update({});   // an empty object is a no-op, as in the SDK
  }
  ok('a non-object update (null / array / scalar) is refused');
  {   // HRM-SENTINEL-ATOMIC (Codex #112): every server-value sentinel is resolved BEFORE anything is written
    const d = makeHonestDb({ k: 1 });
    await assert.rejects(d.ref('').update({ ok: 1, bad: { '.sv': 'bogus' } }), /not modelled/, 'HRM-SENTINEL-ATOMIC: an unknown sentinel refused');
    assert.deepStrictEqual(d.getAt(''), { k: 1 }, 'HRM-SENTINEL-ATOMIC: the valid key beside it was NOT written');
  }
  ok('a refused sentinel writes nothing (sentinels resolve before the commit)');
  {   // HRM-INCREMENT (Codex #112; production: client-version.js, form-signal.js): ServerValue.increment against the previous value
    const { ServerValue } = require('firebase-admin/database');
    const d = makeHonestDb({ c: { n: 10, s: 'x' } });
    await d.ref('').update({ 'c/n': ServerValue.increment(5), 'c/new': ServerValue.increment(1), 'c/s': ServerValue.increment(2) });
    assert.deepStrictEqual(d.getAt('c'), { n: 15, new: 1, s: 2 }, 'HRM-INCREMENT: numeric prev + n; absent ⇒ n; a non-number ⇒ n');
    await d.ref('c/new').set(ServerValue.increment(1));
    await d.ref('c').update({ deep: { x: ServerValue.increment(3) } });
    assert.deepStrictEqual([d.getAt('c/new'), d.getAt('c/deep/x')], [2, 3], 'HRM-INCREMENT: set and a nested sentinel too');
  }
  ok('ServerValue.increment resolves against the previous value (absent / numeric / non-numeric)');
  // LEDGER S5: the nightly rebuild's queries — orderByChild(c).startAt(x) / .equalTo(x) and orderByKey().startAt(a).endAt(b) — in
  // RTDB's VALUE order (absent < false < true < numbers < strings < objects): a startAt(number) ALSO returns string / object values,
  // as production does, so a reader must re-check the type. Every query is logged (db.queries) for the index cross-check.
  const db7 = makeHonestDb({ o: { a: { t: 5 }, b: { t: 10 }, c: { t: 'x' }, d: {}, e: { t: { n: 1 } }, f: { t: 10, r: true }, g: { r: false } } });
  assert.deepStrictEqual(Object.keys((await db7.ref('o').orderByChild('t').startAt(10).once('value')).val()), ['b', 'f', 'c', 'e'], '🔴 HRM-CHILD-START: numbers ≥ 10, then strings, then objects (value order, ties by key)');
  assert.deepStrictEqual(Object.keys((await db7.ref('o').orderByChild('r').equalTo(true).once('value')).val()), ['f'], '🔴 HRM-CHILD-EQ: equalTo(true) is exact');
  assert.strictEqual((await db7.ref('o').orderByChild('t').equalTo(11).once('value')).val(), null, '🔴 HRM-CHILD-EQ: no match ⇒ null');
  const db8 = makeHonestDb({ r: { 'A-1': 1, 'A-2': 2, 'AB-1': 3, 'B-1': 4 } });
  assert.deepStrictEqual(Object.keys((await db8.ref('r').orderByKey().startAt('A-').endAt('A-\uf8ff').once('value')).val()), ['A-1', 'A-2'], '🔴 HRM-KEY-RANGE: a key prefix range, inclusive');
  assert.deepStrictEqual(db7.queries.map((q) => [q.path, q.child]), [['o', 't'], ['o', 'r'], ['o', 't']], '🔴 HRM-QUERY-LOG: every child query is logged');
  ok('orderByChild startAt / equalTo in RTDB value order; orderByKey startAt/endAt; child queries logged');
  // Codex #116 #4: the query bounds DIFFERENTIALLY against the installed Admin SDK (it validates a bound synchronously, before any network)
  {
    const sdkApp = require('firebase-admin').initializeApp({ projectId: 'demo-hrm', databaseURL: 'http://127.0.0.1:1?ns=demo-hrm' }, 'hrm-bounds');
    const sdk = sdkApp.database();
    const db9 = makeHonestDb({ o: { a: { t: 1 }, b: { u: 1 }, c: { t: 'x' } } });
    const BOUNDS = [['NaN', NaN], ['Infinity', Infinity], ['-Infinity', -Infinity], ['null', null], ['undefined', undefined], ['1', 1], ['"x"', 'x'], ['true', true], ['{}', { a: 1 }], ['[]', [1]]];
    const throws = (f) => { try { f(); return false; } catch (_) { return true; } };
    for (const m of ['startAt', 'equalTo']) for (const [label, v] of BOUNDS) {
      assert.strictEqual(throws(() => db9.ref('o').orderByChild('t')[m](v)), throws(() => sdk.ref('o').orderByChild('t')[m](v)), `🔴 HRM-BOUNDS: orderByChild().${m}(${label}) — the model must accept / refuse as the Admin SDK does`);
    }
    for (const [label, v] of BOUNDS) assert.strictEqual(throws(() => db9.ref('o').orderByKey().startAt(v)), throws(() => sdk.ref('o').orderByKey().startAt(v)), `🔴 HRM-BOUNDS: orderByKey().startAt(${label})`);
    assert.deepStrictEqual(Object.keys((await db9.ref('o').orderByChild('t').startAt(null).once('value')).val()), ['b', 'a', 'c'], '🔴 HRM-BOUNDS: startAt(null) keeps every child (absent first)');
    assert.deepStrictEqual(Object.keys((await db9.ref('o').orderByChild('t').equalTo(null).once('value')).val()), ['b'], '🔴 HRM-BOUNDS: equalTo(null) = the children without the value');
    await sdkApp.delete();
  }
  ok('query bounds accepted / refused exactly as the Admin SDK (differential); null bounds behave as RTDB');
  // LEDGER S6 r3 (Codex #118 r2 #2): the bounded reads — limitToFirst after equalTo / startAt and after a key range, in the query's order
  {
    const db10 = makeHonestDb({ p: { a: { o: 'X' }, b: { o: 'X' }, c: { o: 'Y' }, d: { o: 'X' } }, r: { 'A-1': 1, 'A-2': 2, 'A-3': 3 } });
    assert.deepStrictEqual(Object.keys((await db10.ref('p').orderByChild('o').equalTo('X').limitToFirst(2).once('value')).val()), ['a', 'b'], '🔴 HRM-LIMIT: equalTo(…).limitToFirst(2)');
    assert.deepStrictEqual(Object.keys((await db10.ref('r').orderByKey().startAt('A-').endAt('A-\uf8ff').limitToFirst(2).once('value')).val()), ['A-1', 'A-2'], '🔴 HRM-LIMIT: a key range .limitToFirst(2)');
    assert.throws(() => db10.ref('p').orderByChild('o').equalTo('X').limitToFirst(0), /limitToFirst/, '🔴 HRM-LIMIT: a non-positive limit throws');
  }
  ok('limitToFirst after a child equalTo / startAt and after a key range (bounded reads)');
  // HRM-ARRAY (Codex #512 P2-1, rule 29): what the model HANDS BACK is the Admin SDK's view of the stored value — a map whose keys are dense
  // non-negative integers comes back as an ARRAY (holes kept), on every read surface and as a transaction's current value. The rule itself
  // is test/_rtdb-serialize.js (ONE source, proven against the real SDK in test/rtdb-serialize-parity.emulator.test.js).
  {
    const { rtdb } = require('./test/_rtdb-serialize');
    const dba = makeHonestDb({});
    await dba.ref('n/pending').set({ 1: { rev: 1 } });
    const one = (await dba.ref('n/pending').once('value')).val();
    assert.deepStrictEqual([Array.isArray(one), one.length, 0 in one, one[1]], [true, 2, false, { rev: 1 }], '🔴 HRM-ARRAY: pending/{1} is read back as an array with a hole at 0');
    assert.ok(Array.isArray((await dba.ref('n').get()).val().pending), '🔴 HRM-ARRAY: also inside a parent read, and through get()');
    await dba.ref('n/pending/2').set({ rev: 2 });
    assert.deepStrictEqual((await dba.ref('n/pending').once('value')).val(), rtdb({ 1: { rev: 1 }, 2: { rev: 2 } }), '🔴 HRM-ARRAY: a child write under an array-shaped node is kept; the read is the SDK view');
    await dba.ref('far').set({ 100: 'a' }); await dba.ref('lead').set({ '01': 'a', '02': 'b' }); await dba.ref('mix').set({ 0: 'a', x: 'b' });
    assert.deepStrictEqual([(await dba.ref('far').once('value')).val(), (await dba.ref('lead').once('value')).val(), (await dba.ref('mix').once('value')).val()], [{ 100: 'a' }, { '01': 'a', '02': 'b' }, { 0: 'a', x: 'b' }], '🔴 HRM-ARRAY: a far key, leading-zero keys and mixed keys stay objects');
    let seen;
    const t = await dba.ref('n/pending').transaction((cur) => { seen = cur; return cur === null ? null : { ...cur, 3: { rev: 3 } }; });
    assert.deepStrictEqual([Array.isArray(seen), t.committed, Array.isArray(t.snapshot.val()), Object.keys(t.snapshot.val())], [true, true, true, ['1', '2', '3']], '🔴 HRM-ARRAY: a transaction sees the array as its current value, and its committed snapshot is the SDK view');
    const q = (await dba.ref('n').orderByKey().limitToFirst(5).once('value')).val();
    assert.ok(Array.isArray(q.pending), '🔴 HRM-ARRAY: a query snapshot is the SDK view too');
    const snapA = await dba.ref('n/pending').once('value'); const got = snapA.val(); got[1].rev = 99;
    assert.strictEqual(snapA.val()[1].rev, 1, '🔴 HRM-ARRAY: the snapshot stays immutable');
    assert.deepStrictEqual(dba.getAt('n/pending'), { 1: { rev: 1 }, 2: { rev: 2 }, 3: { rev: 3 } }, 'getAt is the test\'s own look at what is STORED (keys as written), not an SDK read');
  }
  ok('dense integer-keyed maps are handed back as arrays, as the Admin SDK does (once / get / query / transaction)');
  // HRM-ARRAY-WRITEBACK (Codex #525 P2): a transaction that RETURNS the array it was handed (as is, with a named child, or with its last
  // entry deleted) leaves the node in keyed storage — later child writes, parent reads and removals behave as on a keyed map.
  {
    const dbw = makeHonestDb({ n: { 1: 'a' } });
    let handed;
    const t1 = await dbw.ref('n').transaction((cur) => { handed = cur; return cur; });
    assert.deepStrictEqual([Array.isArray(handed), t1.committed, dbw.getAt('n')], [true, true, { 1: 'a' }], '🔴 HRM-ARRAY-WRITEBACK: returning the handed array stores the same keyed map (no hole stored as null)');
    await dbw.ref('n/x').set('b');
    assert.deepStrictEqual([(await dbw.ref('n').once('value')).val(), (await dbw.ref('n/x').once('value')).val()], [{ 1: 'a', x: 'b' }, 'b'], '🔴 HRM-ARRAY-WRITEBACK: a named child set after the transaction shows in the parent read');
    const dbr = makeHonestDb({ n: { 1: 'a' }, keep: 1 });
    await dbr.ref('n').transaction((cur) => cur);
    await dbr.ref('n/1').remove();
    const gone = await dbr.ref('n').once('value');
    assert.deepStrictEqual([gone.val(), gone.exists(), dbr.root], [null, false, { keep: 1 }], '🔴 HRM-ARRAY-WRITEBACK: removing the only entry after the transaction leaves the node absent');
    const dbn = makeHonestDb({ n: { 0: 'a', 1: 'b' } });
    const t2 = await dbn.ref('n').transaction((cur) => { if (cur === null) return null; cur.x = 'c'; return cur; });
    assert.deepStrictEqual([t2.committed, dbn.getAt('n'), t2.snapshot.val(), (await dbn.ref('n').once('value')).val()], [true, { 0: 'a', 1: 'b', x: 'c' }, { 0: 'a', 1: 'b', x: 'c' }, { 0: 'a', 1: 'b', x: 'c' }], '🔴 HRM-ARRAY-WRITEBACK: a named child added to the handed array is kept');
    const dbd = makeHonestDb({ n: { 0: 'a', 1: 'b' }, keep: 1 });
    await dbd.ref('n').transaction((cur) => { if (cur === null) return null; delete cur[1]; return cur; });
    assert.deepStrictEqual(dbd.getAt('n'), { 0: 'a' }, '🔴 HRM-ARRAY-WRITEBACK: a deleted entry is not stored');
    const t3 = await dbd.ref('n').transaction((cur) => { if (cur === null) return null; delete cur[0]; return cur; });
    assert.deepStrictEqual([t3.committed, t3.snapshot.val(), t3.snapshot.exists(), dbd.root], [true, null, false, { keep: 1 }], '🔴 HRM-ARRAY-WRITEBACK: deleting the final entry removes the node');
    const dbk = makeHonestDb({ o: { list: { 0: { q: 1 }, 1: { q: 2 } }, s: 'x' } });
    await dbk.ref('o').transaction((cur) => (cur === null ? null : { ...cur, s: 'y' }));
    await dbk.ref('o/list/tag').set(true);
    assert.deepStrictEqual((await dbk.ref('o').once('value')).val(), { list: { 0: { q: 1 }, 1: { q: 2 }, tag: true }, s: 'y' }, '🔴 HRM-ARRAY-WRITEBACK: a NESTED keyed map handed back as an array is restored too');
    const dbu = makeHonestDb({ n: { 0: 'a', 1: 'b' } });
    await assert.rejects(dbu.ref('n').transaction((cur) => { if (cur === null) return null; cur[1] = undefined; return cur; }), /undefined value/, '🔴 HRM-ARRAY-WRITEBACK: an explicit undefined entry is still refused');
    assert.deepStrictEqual(dbu.getAt('n'), { 0: 'a', 1: 'b' });
    const dbs = makeHonestDb({});
    await dbs.ref('arr').set(['a', 'b']);
    await dbs.ref('arr').transaction((cur) => cur);
    assert.deepStrictEqual(dbs.getAt('arr'), ['a', 'b'], 'a node the test stored as an array keeps that stored shape (unchanged behaviour)');
  }
  ok('a transaction that writes back the array it was handed keeps keyed storage (named children kept, deleted entries pruned)');
  // HRM-ARRAY-WRITEBACK-VALIDATE / -NESTED (Codex #527): the callback's ORIGINAL result is validated before it is reshaped (a null
  // under a reserved key and an explicit undefined are refused, as on a plain set), and a keyed map BELOW a stored array is restored too.
  {
    const dbv = makeHonestDb({ n: { 0: 'a', 1: 'b' } });
    await assert.rejects(dbv.ref('n').transaction((cur) => (cur === null ? null : { 'bad.key': null, good: 1 })), /invalid RTDB key "bad\.key"/, '🔴 HRM-ARRAY-WRITEBACK-VALIDATE: a null under a reserved key is refused (not silently dropped)');
    const own = (k, value) => Object.defineProperty({ good: 1 }, k, { value, enumerable: true, writable: true, configurable: true });
    await assert.rejects(dbv.ref('n').transaction((cur) => (cur === null ? null : own('__proto__', undefined))), /undefined value/, '🔴 HRM-ARRAY-WRITEBACK-VALIDATE: an explicit own __proto__: undefined is refused');
    await assert.rejects(dbv.ref('n').transaction((cur) => { if (cur === null) return null; cur['bad#key'] = null; return cur; }), /invalid RTDB key "bad#key"/, '🔴 HRM-ARRAY-WRITEBACK-VALIDATE: the same on the handed array');
    assert.deepStrictEqual(dbv.getAt('n'), { 0: 'a', 1: 'b' }, '🔴 HRM-ARRAY-WRITEBACK-VALIDATE: every refused write-back changed nothing');
    // Codex #529: a server-value sentinel is never reshaped — a malformed one is refused exactly as on a plain set
    const dbsv = makeHonestDb({ n: 10 });
    await assert.rejects(dbsv.ref('n').transaction((cur) => (cur === null ? null : { '.sv': { increment: 1, 'bad.key': null } })), /not modelled/, '🔴 HRM-ARRAY-WRITEBACK-SENTINEL: a sentinel with an extra (null) child is refused, not reshaped into a valid increment');
    assert.strictEqual(dbsv.getAt('n'), 10, '🔴 HRM-ARRAY-WRITEBACK-SENTINEL: nothing written');
    const tsv = await dbsv.ref('n').transaction((cur) => (cur === null ? null : { '.sv': { increment: 1 } }));
    assert.deepStrictEqual([tsv.committed, dbsv.getAt('n')], [true, 11], 'a well-formed increment sentinel still resolves in a transaction');
    const dbx = makeHonestDb({ n: [{ list: { 1: 'a' } }] });
    assert.ok(Array.isArray(dbx.getAt('n')), 'premise: n is stored as an array');
    await dbx.ref('n').transaction((cur) => cur);
    await dbx.ref('n/0/list/x').set('b');
    assert.deepStrictEqual([(await dbx.ref('n').once('value')).val(), Array.isArray(dbx.getAt('n')), dbx.getAt('n/0/list')], [[{ list: { 1: 'a', x: 'b' } }], true, { 1: 'a', x: 'b' }], '🔴 HRM-ARRAY-WRITEBACK-NESTED: a keyed map below a stored array is restored; the outer array keeps its stored shape');
  }
  ok('a transaction write-back is validated before it is reshaped; keyed maps below a stored array are restored');
  {   // HRM-TWO-CLOCKS (payouts one-clock fix, advisor 12-08): as the Admin SDK, a transaction SENDS the unresolved node (the server stamps its
      // own clock on arrival) but RETURNS the node resolved LOCALLY (Date.now + .info/serverTimeOffset, before the trip) — @firebase/database
      // repoSendTransactionQueue sends currentOutputSnapshotRaw, the result is currentOutputSnapshotResolved. localNow() is that local estimate.
    const d2 = makeHonestDb({}, { now: () => 2000, localNow: () => 1950 });
    const r = await d2.ref('o/1').transaction((cur) => (cur === null ? { created_at: { '.sv': 'timestamp' }, k: 1 } : cur));
    assert.deepStrictEqual([d2.getAt('o/1/created_at'), r.snapshot.val().created_at, r.snapshot.val().k], [2000, 1950, 1], '🔴 HRM-TWO-CLOCKS: stored = the server clock, returned = the local estimate');
    const plain = await d2.ref('o/2').transaction((cur) => (cur === null ? { created_at: 5, k: 2 } : cur));
    assert.deepStrictEqual([d2.getAt('o/2/created_at'), plain.snapshot.val().created_at], [5, 5], 'HRM-TWO-CLOCKS: a CONCRETE time is the same value on both sides');
    const d3 = makeHonestDb({}, { now: () => 2000 });
    const same = await d3.ref('o/1').transaction((cur) => (cur === null ? { created_at: { '.sv': 'timestamp' } } : cur));
    assert.deepStrictEqual([d3.getAt('o/1/created_at'), same.snapshot.val().created_at], [2000, 2000], 'HRM-TWO-CLOCKS: no localNow ⇒ one clock, exactly as before');
  }
  ok('a transaction returns its node resolved on the LOCAL clock (localNow) while the server stores its own; a concrete value is one clock');
  console.log(`\nhonest-rtdb-model: OK (${n})`);
})().catch((e) => { console.error('TEST FAILED:', e && e.message); process.exit(1); });
