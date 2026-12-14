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
const SA = require('./sweep-acquire');
const { acquireFeed, rtdbKeyOrder, readFeedOrders } = SA;
const { HEAL_TERMINAL_STATUSES } = require('./sweep-pending');

let n = 0;
const ok = (m) => { n++; console.log(`  ✓ ${n} ${m}`); };

// An instrumented fake db for the readFeedOrders timing cells (#849 P1). Each `.once('value')` records when it STARTS
// (ms from t0) and whether it was a RANGE query (orderByChild present ⇒ the bounded acquisition) or the plain full read.
// A path can be delayed by N ms, or HANG forever (delay === Infinity). Reached through the SC2 read-only facade.
function timingDb(t0, spec) {
  const log = [];
  const mk = (path, ranged) => ({
    orderByChild() { return mk(path, true); },
    orderByKey() { return this; }, orderByValue() { return this; },
    startAt() { return this; }, startAfter() { return this; }, endAt() { return this; }, endBefore() { return this; },
    equalTo() { return this; }, limitToFirst() { return this; }, limitToLast() { return this; },
    once() {
      const s = spec[path] || {};
      log.push({ path, ranged: !!ranged, start: Date.now() - t0 });
      const snap = () => ({ val: () => (s.val === undefined ? null : s.val) });
      // a ranged read (the bounded acquisition) may be delayed independently of the plain full read of the same path
      // (so a test can HANG the ranges while the full /orders read stays fast — the off-flip abort path).
      const d = (ranged && 'rangedDelay' in s) ? s.rangedDelay : s.delay;
      if (d === Infinity) return new Promise(() => {});                // hang forever
      return d ? new Promise((res) => setTimeout(() => res(snap()), d)) : Promise.resolve(snap());
    },
  });
  return { db: { ref: (path) => mk(path, false) }, log };
}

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

  // ACQ-SUPPRESS-FALLBACK [#861 class 1] — with { suppressFullFallback: true } (how the cutover calls it), a range
  // rejection does NOT trigger acquireFeed's own G3 full read; it THROWS, carrying the failure reason. This makes
  // readFeedOrders the SINGLE owner of the fallback full read, so a late rejection on a timed-out (abandoned)
  // acquisition can never start a SECOND full read. (The DEFAULT behaviour — acquireFeed's own G3 — is unchanged and
  // is still proved by ACQ-G3-FALLBACK; the equivalence tool + emulator parity rely on that default.)
  {
    const calls = [];
    const orders = { a1: { status: 'assigned' }, x0: { status: 'cancelled' } };
    let threw = null;
    try {
      await acquireFeed(db(orders, { calls, rejectRangeAt: 1 }), { terminalStatuses: TERMINAL, suppressFullFallback: true });
    } catch (e) { threw = e; }
    assert.ok(threw, 'suppressFullFallback ⇒ a range rejection THROWS (no internal G3 read)');
    assert.ok(threw.feedRangeFailed, 'the failure reason is carried on the error (for the fixed fallback log)');
    assert.strictEqual(calls.filter((c) => c[0] === 'full-once').length, 0, 'acquireFeed issued NO full read — the cutover owns the single fallback');
    ok('ACQ-SUPPRESS-FALLBACK [#861 class 1]: suppressFullFallback propagates the range failure instead of a duplicate G3 read');
  }

  // ── readFeedOrders: the SIMPLIFIED S2b cutover (OWNER rule-36, after Codex #861). No LKG cache, no off-flip race, no
  // module-global permanent promise. Each tick awaits the flag (hard-capped at FLAG_READ_DEADLINE_MS); exactly 'bounded'
  // ⇒ the bounded acquisition (capped at FEED_ACQUIRE_DEADLINE_MS) with readFeedOrders as the SINGLE fallback owner;
  // anything else (off / absent / junk / timeout / error) ⇒ the released full read. ────────────────────────────────

  // READFEED-FLAG-TIMEOUT [owner cell 1] — a flag read that HANGS must fall back to a full read within ~the flag
  // deadline (not block the tick), and perform EXACTLY ONE full read (the bounded path is never entered).
  {
    const t0 = Date.now(); const FLAGCAP = 200;
    const { db, log } = timingDb(t0, { 'config/sweep_feed_mode': { delay: Infinity }, 'orders': { delay: 0, val: { a1: { status: 'new' } } } });
    const res = await readFeedOrders(db, 'p1a', { terminalStatuses: HEAL_TERMINAL_STATUSES, flagDeadlineMs: FLAGCAP });
    const fulls = log.filter((e) => e.path === 'orders' && !e.ranged);
    assert.strictEqual(log.filter((e) => e.ranged).length, 0, 'no bounded acquisition on a flag timeout');
    assert.strictEqual(fulls.length, 1, 'exactly ONE full read');
    assert.ok(fulls[0].start >= FLAGCAP - 80 && fulls[0].start < FLAGCAP + 200, `the full read starts at ~the flag deadline (${fulls[0].start}ms ~ ${FLAGCAP}ms), not blocked on the hang`);
    assert.deepStrictEqual(res, { a1: { status: 'new' } }, 'a flag timeout ⇒ the full /orders read');
    ok('READFEED-FLAG-TIMEOUT [owner 1]: a hanging flag ⇒ exactly one full read, starting within ~the flag deadline');
  }

  // READFEED-OFF-NO-STALENESS [owner cell 2] — with no cache, an OFF flag falls back to a full read on the VERY NEXT
  // tick. Tick 1 reads 'bounded' (bounded acquisition, no full read); tick 2 reads 'off' and immediately does a full
  // read — there is no stale 'bounded' carried over from the prior tick.
  {
    const s1 = timingDb(0, { 'config/sweep_feed_mode': { delay: 0, val: 'bounded' }, 'orders': { delay: 0, val: { a1: { status: 'new' } } } });
    await readFeedOrders(s1.db, 'p1a', { terminalStatuses: HEAL_TERMINAL_STATUSES });
    assert.ok(s1.log.some((e) => e.ranged), 'tick 1 (bounded) took the bounded acquisition');
    assert.strictEqual(s1.log.filter((e) => e.path === 'orders' && !e.ranged).length, 0, 'tick 1 did NO full read (savings path)');
    const s2 = timingDb(0, { 'config/sweep_feed_mode': { delay: 0, val: 'off' }, 'orders': { delay: 0, val: { a1: { status: 'new' } } } });
    const res = await readFeedOrders(s2.db, 'p1a', { terminalStatuses: HEAL_TERMINAL_STATUSES });
    assert.strictEqual(s2.log.filter((e) => e.ranged).length, 0, 'tick 2 (OFF) did NO bounded acquisition — no stale bounded carryover');
    assert.strictEqual(s2.log.filter((e) => e.path === 'orders' && !e.ranged).length, 1, 'tick 2 fell back to a full read on the very next tick');
    assert.deepStrictEqual(res, { a1: { status: 'new' } }, 'OFF ⇒ the full /orders read');
    ok('READFEED-OFF-NO-STALENESS [owner 2]: an OFF flag falls back on the very next tick, no stale bounded carryover');
  }

  // READFEED-BOUNDED-HANG-ONE-FULL [owner cell 3, #861 class 1] — a 'bounded' tick whose RANGES HANG must fall back to
  // EXACTLY ONE full read at ~the acquisition deadline. The abandoned acquisition's continuation must not later start a
  // SECOND full read (it is suppressed: see ACQ-SUPPRESS-FALLBACK). Scaled down from the 8s production cap for the test.
  {
    const t0 = Date.now(); const ACQCAP = 300;
    const { db, log } = timingDb(t0, { 'config/sweep_feed_mode': { delay: 0, val: 'bounded' }, 'orders': { delay: 0, rangedDelay: Infinity, val: { a1: { status: 'new' } } } });
    const res = await readFeedOrders(db, 'p1a', { terminalStatuses: HEAL_TERMINAL_STATUSES, deadlineMs: ACQCAP });
    const fulls = log.filter((e) => e.path === 'orders' && !e.ranged);
    assert.strictEqual(fulls.length, 1, 'EXACTLY one full read — no duplicate from the abandoned acquisition (#861 class 1)');
    assert.ok(fulls[0].start >= ACQCAP - 80 && fulls[0].start < ACQCAP + 250, `the full read starts at ~the acquisition deadline (${fulls[0].start}ms ~ ${ACQCAP}ms)`);
    assert.deepStrictEqual(res, { a1: { status: 'new' } }, 'hanging ranges ⇒ the single full-read fallback');
    ok('READFEED-BOUNDED-HANG-ONE-FULL [owner 3, #861 class 1]: bounded + hanging ranges ⇒ exactly one full read at ~the acquisition deadline');
  }

  // READFEED-NO-LINGERING-HANDLES [owner cell 4, #861 class 3] — many healthy bounded ticks must leave NO permanent
  // promises or timers. The simplified design has no module-global PENDING_FOREVER and `capped` clears its timer the
  // instant its promise settles, so after N completed ticks the ref'd-handle count must not have grown.
  {
    const timerCount = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
    const before = timerCount();
    const N = 60;
    for (let i = 0; i < N; i++) {
      const { db } = timingDb(0, { 'config/sweep_feed_mode': { delay: 0, val: 'bounded' }, 'orders': { delay: 0, val: { a1: { status: 'new' } } } });
      await readFeedOrders(db, 'p1a', { terminalStatuses: HEAL_TERMINAL_STATUSES });
    }
    const after = timerCount();
    assert.ok(after <= before, `no ref'd Timeout handles linger after ${N} healthy ticks (before ${before}, after ${after})`);
    ok(`READFEED-NO-LINGERING-HANDLES [owner 4, #861 class 3]: ${N} healthy bounded ticks leave no ref'd timers`);
  }

  console.log(`\nsweep-acquire: ${n} cells passed.`);
})().catch((e) => { console.error(e); process.exit(1); });
