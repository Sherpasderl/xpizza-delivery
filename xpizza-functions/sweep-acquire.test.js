'use strict';
// Pure tests for the SC2 bounded-read ACQUISITION mechanism (PLAN-gcp-cost-fixes-simplify §S2b P1a feed + §2e
// counters). Run: node sweep-acquire.test.js
//
// What is proved HERE (pure, with a fake db through the read-only facade): acquireFeed's COMPOSITION — union across
// the Q0…Qn status ranges, the baseline rtdbKeyOrder enumeration of the view, the G3 all-or-nothing fallback-to-full,
// and the §2e read counters. feedRanges' spec generation and applyRange's value-only bounds are proved in
// sweep-feed.test.js; RTDB's cross-TYPE value ordering (null/bool/number vs string vs object) is the emulator suite's
// job (heavy slot). The fake here filters only string + missing statuses, where the order is unambiguous, and every
// expected id set is written LITERALLY (never computed from the terminal set), so a mutant on the shared constant
// cannot move both sides. (P1a-only: no foreign-oid hydration — the feed is complete for the sweep.)
const assert = require('assert');
const { roDb } = require('./sweep-ro-facade');
const { acquireFeed, rtdbKeyOrder } = require('./sweep-acquire');

let n = 0;
const ok = (m) => { n++; console.log(`  ✓ ${n} ${m}`); };

// SDK-KEY-ORDER [#827 P1-1] — rtdbKeyOrder is a FAITHFUL replication of the Firebase SDK's name comparator
// (@firebase/database nameCompare + tryParseInt; INTEGER_REGEXP_ = /^-?(0*)\d{1,10}$/, LEADING ZEROS ALLOWED):
// a key that parses to a 32-bit integer sorts FIRST, numerically ascending, ties broken shorter-key-first
// ('2' < '02' < '002'); every other key follows, lexicographically. The prior implementation excluded
// leading-zero keys from the integer class (so '02','010' were sorted as strings → '010' before '02'), which
// is NOT how the installed SDK enumerates them — a bounded view would then visit orders in a different order
// than the full read (wrong driver gets the offer). Expected order below is the SDK ground truth; the real
// installed SDK is pinned end-to-end by the emulator suite (writes these keys, reads forEach). Written LITERALLY.
{
  const keys = ['010', '02', '002', '2', '5', '-3', 'a', 'z', '9999999999', '-Mk0'];
  // int keys (regex + in 32-bit range): -3; then value 2 ties by length 2 < 02 < 002; then 5; then 010 (=10).
  // '9999999999' (> INT_MAX) and '-Mk0' (push-id-like) are NOT integer keys ⇒ string class, lexicographic.
  assert.deepStrictEqual(
    rtdbKeyOrder(keys),
    ['-3', '2', '02', '002', '5', '010', '-Mk0', '9999999999', 'a', 'z'],
    'rtdbKeyOrder matches the SDK: int keys (leading-zeros included) numeric+length-tiebreak first, then strings lexicographically',
  );
  // determinism: the same multiset in any input order yields the same enumeration.
  assert.deepStrictEqual(rtdbKeyOrder([...keys].reverse()), rtdbKeyOrder(keys), 'order-independent (sort is total)');
  // the exact leading-zero pair Codex flagged: the SDK enumerates 02 (=2) before 010 (=10), NOT lexicographically.
  assert.deepStrictEqual(rtdbKeyOrder(['010', '02']), ['02', '010'], 'the SDK enumerates 02,010 (numeric), not 010,02 (lexicographic)');
  ok('SDK-KEY-ORDER [#827 P1-1]: rtdbKeyOrder replicates the Firebase name comparator (leading-zero int keys, length tie-break, ints-before-strings)');
}

// A terminal set with a gap, so Q0 / Q1 / Q2 are all non-empty and distinct.
//   sorted(T) = ['cancelled', 'completed', 'delivered']
//   Q0 = status < 'cancelled'                         → 'assigned', 'accepted', missing
//   Q1 = 'cancelled' < status < 'completed'           → 'cooking'
//   Q2 = 'completed' < status < 'delivered'           → 'dispatched'
//   Q3 = status > 'delivered'                          → 'ready', 'stuck'
const TERMINAL = new Set(['cancelled', 'completed', 'delivered']);

// ---- fake db: a value-only range filter over a flat orders map, reached through the read-only facade. ----
// hooks.rejectRangeAt: reject the Nth (0-based) ordered range `once` of this run (drives G3).
// hooks.calls: every call is recorded so the test can assert the query shape and that skipped reads never fire.
function statusKey(order) {
  const s = order && typeof order === 'object' ? order.status : undefined;
  // Missing / non-string sort before every string (RTDB value order) → only ever in Q0. A sentinel below any char.
  return typeof s === 'string' ? s : '\u0000';
}
function inRange(order, spec) {
  const k = statusKey(order);
  if ('startAfter' in spec && !(k > spec.startAfter)) return false;   // value-only: strict, excludes ties
  if ('endBefore' in spec && !(k < spec.endBefore)) return false;
  return true;
}
function makeFakeDb(orders, hooks) {
  hooks = hooks || {};
  const calls = hooks.calls || (hooks.calls = []);
  const state = { rangeOnce: 0 };
  function node(path, pending) {
    pending = pending || {};
    return {
      orderByChild(k) { calls.push(['orderByChild', k, path]); return node(path, Object.assign({}, pending, { ordered: k })); },
      startAfter(v) { calls.push(['startAfter', v]); return node(path, Object.assign({}, pending, { startAfter: v })); },
      startAt(v) { calls.push(['startAt', v]); return node(path, Object.assign({}, pending, { startAt: v })); },
      endBefore(v) { calls.push(['endBefore', v]); return node(path, Object.assign({}, pending, { endBefore: v })); },
      async once(evt) {
        if (pending.ordered) {
          const idx = state.rangeOnce++;
          calls.push(['range-once', idx, { startAfter: pending.startAfter, endBefore: pending.endBefore }]);
          if (hooks.rejectRangeAt === idx) throw new Error(`fake range ${idx} rejected`);
          const spec = {};
          if ('startAfter' in pending) spec.startAfter = pending.startAfter;
          if ('endBefore' in pending) spec.endBefore = pending.endBefore;
          const out = {};
          for (const id of Object.keys(orders)) if (inRange(orders[id], spec)) out[id] = orders[id];
          return { val: () => out };
        }
        if (path === 'orders') { // the G3 full read
          calls.push(['full-once', path]);
          return { val: () => {
            const out = {};
            for (const id of Object.keys(orders)) out[id] = orders[id];
            return out;
          } };
        }
        throw new Error(`unexpected read of ${path}`);   // P1a issues ONLY range reads (+ the G3 full read)
      },
    };
  }
  return { ref: (path) => node(path) };
}
const db = (orders, hooks) => roDb(makeFakeDb(orders, hooks));

(async () => {
  // ACQ-RANGES-UNION — every range's children union into ordersView; terminal orders (in NO range) are excluded.
  {
    const orders = {
      a1: { status: 'assigned' },     // Q0
      c9: { status: 'cooking' },       // Q1
      d4: { status: 'dispatched' },    // Q2
      r7: { status: 'ready' },         // Q3
      x0: { status: 'cancelled' },     // terminal — in NO range
      m2: {},                          // missing status → Q0
    };
    const r = await acquireFeed(db(orders), { terminalStatuses: TERMINAL });
    assert.strictEqual(r.degraded, false);
    assert.deepStrictEqual(Object.keys(r.ordersView).sort(), ['a1', 'c9', 'd4', 'm2', 'r7'], 'active orders unioned; terminal x0 excluded');
    assert.deepStrictEqual(r.ordersView.c9, { status: 'cooking' }, 'whole value retained');
    assert.ok(!('x0' in r.ordersView), 'a terminal order is not acquired by the ranges');
    assert.strictEqual(r.counters.ranges.reads, 4, 'Q0..Q3 = 4 range reads');
    ok('ACQ-RANGES-UNION: Q0..Qn children union into the view; terminal excluded; whole values retained');
  }

  // ACQ-VIEW-BASELINE-ORDER [#807-4] — the returned ordersView must ENUMERATE in baseline (rtdbKeyOrder) order — the
  // order the full /orders read visits — not range-insertion order. The live body for-ins the map, so a reordered view
  // changes budget-limited processing + driver assignment; a sorted-id hash cannot catch it. z9 ('assigned') is acquired
  // FIRST (Q0) and a1 ('ready') LAST (Q3), so range-insertion order is [z9,a1]; baseline rtdbKeyOrder is [a1,z9].
  {
    const orders = { z9: { status: 'assigned' }, a1: { status: 'ready' } };
    const r = await acquireFeed(db(orders), { terminalStatuses: TERMINAL });
    assert.deepStrictEqual(r.order, ['a1', 'z9'], 'the acquisition order array is baseline rtdbKeyOrder');
    assert.deepStrictEqual(Object.keys(r.ordersView), ['a1', 'z9'], 'ordersView enumerates in baseline order, not range-insertion [z9,a1]');
    ok('ACQ-VIEW-BASELINE-ORDER [#807-4]: ordersView enumerates in baseline rtdbKeyOrder, matching the full read');
  }

  // ACQ-RANGES-QUERY-SHAPE — each range is orderByChild('status') then its own startAfter/endBefore, value-only.
  {
    const calls = [];
    const orders = { a1: { status: 'assigned' } };
    await acquireFeed(db(orders, { calls }), { terminalStatuses: TERMINAL });
    const ob = calls.filter((c) => c[0] === 'orderByChild');
    assert.strictEqual(ob.length, 4, 'one orderByChild per range');
    assert.ok(ob.every((c) => c[1] === 'status'), 'ordered by child "status"');
    const specs = calls.filter((c) => c[0] === 'range-once').map((c) => c[2]);
    // feedRanges over sorted(TERMINAL): Q0 endBefore cancelled; Q1 (cancelled,completed); Q2 (completed,delivered); Q3 startAfter delivered
    assert.deepStrictEqual(specs, [
      { startAfter: undefined, endBefore: 'cancelled' },
      { startAfter: 'cancelled', endBefore: 'completed' },
      { startAfter: 'completed', endBefore: 'delivered' },
      { startAfter: 'delivered', endBefore: undefined },
    ], 'exactly the sorted Q0..Qn value-only bounds reached the query');
    ok('ACQ-RANGES-QUERY-SHAPE: orderByChild(status) + the sorted value-only Q0..Qn bounds');
  }

  // ACQ-G3-FALLBACK — a rejected range ⇒ one full read, every id in the view (terminal included), degraded,
  // counters on fallback_full only, enumerated in baseline order.
  {
    const calls = [];
    const orders = {
      a1: { status: 'assigned' }, c9: { status: 'cooking' }, x0: { status: 'cancelled' },
    };
    const r = await acquireFeed(db(orders, { calls, rejectRangeAt: 1 }), { terminalStatuses: TERMINAL });
    assert.strictEqual(r.degraded, true, 'a range rejection degrades to full');
    assert.ok(r.feedRangeFailed, 'the failure reason is carried (for feed_range_failed)');
    assert.deepStrictEqual(Object.keys(r.ordersView).sort(), ['a1', 'c9', 'x0'], 'the FULL map is acquired, terminal included');
    assert.deepStrictEqual(r.order, ['a1', 'c9', 'x0'], 'the degraded view is still enumerated in baseline rtdbKeyOrder');
    assert.strictEqual(r.counters.fallback_full.reads, 1, 'exactly one full read');
    assert.strictEqual(r.counters.ranges.reads, 0, 'the partial ranges are not counted as a completed read');
    assert.strictEqual(calls.filter((c) => c[0] === 'full-once').length, 1, 'one full read issued');
    ok('ACQ-G3-FALLBACK: a rejected range ⇒ a single authoritative full read, degraded, no partial leak');
  }

  // ACQ-COUNTERS — the §2e tally reflects the ACTUAL reads: ranges reads/bytes are the sums of the snapshots read;
  // no hydration category exists (P1a does no point-reads), and fallback_full is 0 on the clean path.
  {
    const orders = { a1: { status: 'assigned' }, term: { status: 'completed' } };
    const r = await acquireFeed(db(orders), { terminalStatuses: TERMINAL });
    assert.strictEqual(r.counters.ranges.reads, 4);
    assert.strictEqual(r.counters.fallback_full.reads, 0);
    assert.ok(!('hydration_point' in r.counters), 'no hydration category on the P1a-only acquire');
    // bytes are a positive proxy, equal to Buffer.byteLength(JSON.stringify(val)) summed per category. term is terminal
    // (completed) so it lands in NO range; a1 is in Q0; Q1..Q3 are empty.
    const b = (v) => Buffer.byteLength(JSON.stringify(v));
    assert.strictEqual(r.counters.ranges.bytes, b({ a1: orders.a1 }) + b({}) + b({}) + b({}), 'range bytes = the four range snapshots');
    ok('ACQ-COUNTERS: §2e tally counts exactly the range reads performed, bytes summed per category');
  }

  console.log(`\nsweep-acquire: ${n} cells passed.`);
})().catch((e) => { console.error(e); process.exit(1); });
