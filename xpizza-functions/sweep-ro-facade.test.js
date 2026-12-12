'use strict';
// Pure tests for the SC2 read-only facade (PLAN-gcp-cost-fixes r8 §2). Run: node sweep-ro-facade.test.js
const assert = require('assert');
const { roDb, QUERY_CHAIN } = require('./sweep-ro-facade');
let n = 0; const ok = (m) => { n++; console.log(`  ✓ ${n} ${m}`); };

// A fake Firebase ref/query that records every call and whose mutators, if ever reached, would flip `wrote`.
function fakeRef(path, log, state) {
  const self = {
    _path: path,
    orderByChild: (k) => { log.push(['orderByChild', k]); return fakeRef(path, log, state); },
    orderByKey: () => { log.push(['orderByKey']); return fakeRef(path, log, state); },
    orderByValue: () => { log.push(['orderByValue']); return fakeRef(path, log, state); },
    startAt: (v, k) => { log.push(['startAt', v, k]); return fakeRef(path, log, state); },
    startAfter: (v, k) => { log.push(['startAfter', v, k]); return fakeRef(path, log, state); },
    endAt: (v, k) => { log.push(['endAt', v, k]); return fakeRef(path, log, state); },
    endBefore: (v, k) => { log.push(['endBefore', v, k]); return fakeRef(path, log, state); },
    equalTo: (v) => { log.push(['equalTo', v]); return fakeRef(path, log, state); },
    limitToFirst: (nn) => { log.push(['limitToFirst', nn]); return fakeRef(path, log, state); },
    limitToLast: (nn) => { log.push(['limitToLast', nn]); return fakeRef(path, log, state); },
    // A real DataSnapshot carries a WRITABLE .ref and child snapshots (forEach), each a fresh escape to a writer.
    // The fake mirrors that so the facade's detach is tested against the actual hole.
    // The real SDK once(eventType, successCallback) / get() invokes a supplied success callback with the LIVE snapshot
    // (writable .ref, forEach to child snapshots). The fake mirrors that so the facade's handling of the callback form
    // is tested against the actual hole: if a callback reaches here, it receives the escape-carrying snapshot.
    once: async (evt, cb) => { log.push(['once', evt, path]); const snap = { val: () => ({ _at: path }), ref: fakeRef(path, log, state), forEach: () => { state.wrote = true; } }; if (typeof cb === 'function') cb(snap); return snap; },
    get: async (cb) => { log.push(['get', path]); const snap = { val: () => ({ _at: path }), ref: fakeRef(path, log, state), forEach: () => { state.wrote = true; } }; if (typeof cb === 'function') cb(snap); return snap; },
    // mutators + escapes — must be UNREACHABLE through the facade
    set: () => { state.wrote = true; },
    update: () => { state.wrote = true; },
    remove: () => { state.wrote = true; },
    push: () => { state.wrote = true; return self; },
    transaction: () => { state.wrote = true; },
    runTransaction: () => { state.wrote = true; },
    setPriority: () => { state.wrote = true; },
    onDisconnect: () => { state.wrote = true; return self; },
    child: (c) => fakeRef(path + '/' + c, log, state),
    get parent() { return fakeRef('<parent>', log, state); },
    get root() { return fakeRef('<root>', log, state); },
    key: path,
  };
  return self;
}
function fakeDb(log, state) { return { ref: (p) => fakeRef(p, log, state) }; }

(async () => {
  // RO-READ — once/get and the whole value-ordered query chain pass through and return the data
  {
    const log = [], state = { wrote: false };
    const db = roDb(fakeDb(log, state));
    const q = db.ref('orders').orderByChild('status').startAfter('cancelled').endBefore('completed');
    const snap = await q.once('value');
    assert.deepStrictEqual(snap.val(), { _at: 'orders' }, 'the read returns the underlying value');
    const pt = await db.ref('orders/o1').get();
    assert.deepStrictEqual(pt.val(), { _at: 'orders/o1' }, 'a point get returns the underlying value');
    assert.deepStrictEqual(log, [
      ['orderByChild', 'status'], ['startAfter', 'cancelled', undefined], ['endBefore', 'completed', undefined],
      ['once', 'value', 'orders'], ['get', 'orders/o1'],
    ], 'exactly the read + chain calls reached the real ref, in order');
    assert.strictEqual(state.wrote, false, 'no mutator ran');
    ok('RO-READ: once/get + the full query chain delegate through; data flows back; no write');
  }

  // RO-CHAIN-COMPLETE — every documented query-builder method is reachable (and only chains)
  {
    const log = [], state = { wrote: false };
    const db = roDb(fakeDb(log, state));
    let q = db.ref('orders');
    for (const m of QUERY_CHAIN) { q = typeof q[m] === 'function' ? q[m]('x') : q; }
    await q.once('value');
    assert.strictEqual(state.wrote, false, 'the whole chain is write-free');
    ok('RO-CHAIN-COMPLETE: orderBy*/startAt/startAfter/endAt/endBefore/equalTo/limit* all chain, none write');
  }

  // RO-WRITERS-THROW — every mutator and escape throws, so no writable handle is reachable
  {
    const log = [], state = { wrote: false };
    const db = roDb(fakeDb(log, state));
    const node = db.ref('orders/o1');
    for (const m of ['set', 'update', 'remove', 'push', 'transaction', 'runTransaction', 'setPriority', 'onDisconnect']) {
      assert.throws(() => node[m], /read-only facade forbids/, `${m} must throw on access`);
    }
    for (const esc of ['child', 'parent', 'root', 'ref', 'key']) {
      assert.throws(() => node[esc], /read-only facade forbids/, `${esc} escape must throw`);
    }
    assert.throws(() => { node.set = 1; }, /read-only facade forbids/, 'assignment throws');
    // a node reached THROUGH a query chain stays read-only too (the chain must re-wrap, never hand out the raw query)
    const chained = db.ref('orders').orderByChild('status').startAfter('cancelled');
    for (const m of ['set', 'update', 'transaction', 'child']) {
      assert.throws(() => chained[m], /read-only facade forbids/, `chained ${m} must throw`);
    }
    assert.strictEqual(state.wrote, false, 'nothing wrote');
    ok('RO-WRITERS-THROW: mutators + child/parent/root/ref escapes + assignment all throw, direct AND via a chain');
  }

  // RO-SNAP-DETACHED [#743 P2-10] — once/get resolve to a DETACHED snapshot: val() only, NO .ref (a writable handle on a
  // real DataSnapshot) and NO forEach (child snapshots carry their own .ref). 6c: the escape surface is removed, not wrapped.
  {
    const log = [], state = { wrote: false };
    const db = roDb(fakeDb(log, state));
    const snap = await db.ref('orders').once('value');
    assert.deepStrictEqual(snap.val(), { _at: 'orders' }, 'the detached value still reads');
    assert.strictEqual(snap.ref, undefined, 'no .ref to escape through');
    assert.strictEqual(snap.forEach, undefined, 'no forEach to reach child snapshots (each with its own .ref)');
    assert.deepStrictEqual(Object.keys(snap), ['val'], 'the detached snapshot exposes ONLY val()');
    const pt = await db.ref('orders/o1').get();
    assert.strictEqual(pt.ref, undefined, 'a point get is detached too');
    assert.strictEqual(state.wrote, false, 'no writer was reachable through a snapshot');
    ok('RO-SNAP-DETACHED [P2-10]: once/get return val()-only; .ref and forEach removed, no writer reachable via a snapshot');
  }

  // RO-NO-CALLBACK [#746-4] — once/get must REJECT a success-callback argument. detachSnap only wraps the PROMISE
  // result; a success callback is invoked by the SDK with the ORIGINAL live snapshot (writable .ref, forEach), bypassing
  // the detach. 6c: reject the callback form (the candidate uses only the promise form once('value') / get()).
  {
    const log = [], state = { wrote: false };
    const db = roDb(fakeDb(log, state));
    let leaked = null;
    assert.throws(() => db.ref('orders').once('value', (snap) => { leaked = snap; }),
      /read-only facade forbids/, 'once with a success callback is refused');
    assert.throws(() => db.ref('orders/o1').get(() => {}), /read-only facade forbids/, 'get with a callback is refused');
    assert.strictEqual(leaked, null, 'the success callback was never invoked with a live snapshot');
    assert.strictEqual(state.wrote, false, 'no writer reached through a callback snapshot');
    ok('RO-NO-CALLBACK [#746-4]: once/get reject a success callback (the SDK would hand it the live, writable snapshot)');
  }

  // RO-REF-PATH — a non-string / empty / missing path is refused (no root navigation)
  {
    const db = roDb(fakeDb([], { wrote: false }));
    for (const bad of [undefined, '', null, 42, {}]) assert.throws(() => db.ref(bad), /explicit string path/, `ref(${JSON.stringify(bad)}) refused`);
    ok('RO-REF-PATH: ref() demands an explicit string path (no root/child escape)');
  }

  console.log(`\nsweep-ro-facade: ${n} cells passed.`);
})();
