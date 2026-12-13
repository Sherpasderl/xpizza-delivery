'use strict';
// RED-first tests for readFeedOrders — the S2b CUTOVER entry (PLAN-gcp-cost-fixes-simplify r1 §S2b). Run:
//   node sweep-readfeed.test.js
//
// readFeedOrders(db, duty, { terminalStatuses, deadlineMs, now }) is the drop-in for the
// live sweep body's `const orders = (await db.ref('orders').once('value')).val() || {}`. It is a cutover behind the
// feed-mode flag, decided from a PER-INSTANCE last-known-good cache so the OFF/fallback full read NEVER waits on the
// flag (#849 P1 — a slow/hanging flag must not push /orders past the 60s dispatch budget):
//   • cached mode is NOT a fresh 'bounded' (cold instance, or a cached non-bounded)  ⇒ FULL read starts at once [#849]
//   • a fresh cached 'bounded' ⇒ the bounded acquisition (savings); the flag refresh runs but is never awaited
//   • the bounded acquisition times out or errors                                   ⇒ FULL read            [#807-1]
//   • a range rejects ⇒ acquireFeed already did its ONE authoritative G3 full read   ⇒ that complete view    [#746-8]
// The flag is read every tick to REFRESH the cache (a flip takes effect within ~one short TTL); it never blocks the
// read. Every fallback logs a FIXED reason code — never a raw error message (rule 20)                        [#746-12]
const assert = require('assert');
const { readFeedOrders, __resetModeCache, __primeModeCache } = require('./sweep-acquire');
const NOW = 5_000_000;   // a fixed clock for the LKG-cache cells (primed `at` == NOW ⇒ fresh)

let n = 0;
const ok = (m) => { n++; console.log(`  ✓ ${n} ${m}`); };
const TERMINAL = new Set(['cancelled', 'completed', 'delivered']);   // sorted(T) ⇒ Q0..Q3; same comment as sweep-acquire.test

// ---- fake db (RAW — readFeedOrders wraps it in roDb itself): flag + ranges + window + point + G3 full, with hooks ----
//   hooks.flag            { 'config/<scope>_feed_mode': value }   — the feed-mode flag per scope
//   hooks.hangFlag        the flag `once` never settles           — drives the flag-read deadline
//   hooks.hangRange       every range `once` never settles        — drives the acquisition deadline
//   hooks.rejectRange     every range `once` rejects              — drives acquireFeed's own G3 full read (degraded)
//   hooks.rejectFullTimes reject the first N full `once` reads    — drives acquireFeed's G3 full read to throw (acquire_error)
//   hooks.calls           every call recorded, to assert the read shape
const HANG = new Promise(() => {});
function statusKey(o) { const s = o && typeof o === 'object' ? o.status : undefined; return typeof s === 'string' ? s : '\u0000'; }
function inRange(o, spec) { const k = statusKey(o); if ('startAfter' in spec && !(k > spec.startAfter)) return false; if ('endBefore' in spec && !(k < spec.endBefore)) return false; return true; }
function makeFakeDb(orders, hooks) {
  hooks = hooks || {};
  const calls = hooks.calls || (hooks.calls = []);
  function node(path, pending) {
    pending = pending || {};
    return {
      orderByChild(k) { return node(path, Object.assign({}, pending, { ordered: k })); },
      startAfter(v) { return node(path, Object.assign({}, pending, { startAfter: v })); },
      startAt(v) { return node(path, Object.assign({}, pending, { startAt: v })); },
      endBefore(v) { return node(path, Object.assign({}, pending, { endBefore: v })); },
      once() {
        if (path.indexOf('config/') === 0) {
          calls.push(['flag-once', path]);
          if (hooks.hangFlag) return HANG;
          return Promise.resolve({ val: () => (hooks.flag && hooks.flag[path] !== undefined ? hooks.flag[path] : null) });
        }
        if (pending.ordered) {
          calls.push(['range-once']);
          if (hooks.hangRange) return HANG;
          if (hooks.rejectRange) return Promise.reject(new Error('fake range rejected'));
          const spec = {}; if ('startAfter' in pending) spec.startAfter = pending.startAfter; if ('endBefore' in pending) spec.endBefore = pending.endBefore;
          const out = {}; for (const id of Object.keys(orders)) if (inRange(orders[id], spec)) out[id] = orders[id];
          return Promise.resolve({ val: () => out });
        }
        if (path === 'orders') {
          const idx = (hooks._fullN = (hooks._fullN || 0) + 1);
          calls.push(['full-once']);
          if (hooks.hangFull) return HANG;
          if (hooks.rejectFullTimes && idx <= hooks.rejectFullTimes) return Promise.reject(new Error('fake full read failed'));
          const out = {}; for (const id of Object.keys(orders)) out[id] = orders[id];
          return Promise.resolve({ val: () => out });
        }
        throw new Error(`unexpected read of ${path}`);   // P1a issues only flag + range reads (+ the G3/fallback full read)
      },
    };
  }
  return { ref: (p) => node(p) };
}
const count = (calls, tag) => calls.filter((c) => c[0] === tag).length;

// capture console.warn / console.error so a fallback's log line can be asserted FIXED (no raw message)
function withCapturedLogs(fn) {
  const lines = []; const ow = console.warn; const oe = console.error;
  console.warn = (...a) => lines.push(a.join(' ')); console.error = (...a) => lines.push(a.join(' '));
  return Promise.resolve().then(fn).finally(() => { console.warn = ow; console.error = oe; }).then(() => lines);
}

const ORDERS = {
  a: { status: 'ready' },        // Q3 (feed)
  b: { status: 'cooking' },      // Q1 (feed)
  c: { status: 'delivered' },    // terminal — excluded from the feed
  n: { status: 'delivered' },    // terminal — excluded from the feed
};

(async () => {
  // RF-OFF-FULL [#849 P1] — a cold instance (cache unknown) ⇒ the FULL /orders map starts at once, no range reads,
  // whatever the flag says. (The cached-non-bounded steady state behaves identically — the decision is the cache.)
  {
    __resetModeCache();
    const hooks = {}; const db = makeFakeDb(ORDERS, hooks);
    const orders = await readFeedOrders(db, 'p1a', { terminalStatuses: TERMINAL, now: NOW });
    assert.deepStrictEqual(orders, ORDERS, 'cold/OFF ⇒ full map (every order)');
    assert.strictEqual(count(hooks.calls, 'full-once'), 1, 'cold ⇒ read the full tree once');
    assert.strictEqual(count(hooks.calls, 'range-once'), 0, 'cold ⇒ issued NO range reads');
    ok('RF-OFF-FULL [#849 P1]: a cold instance ⇒ one full read, zero ranges (full read never waits on the flag)');
  }

  // RF-BOUNDED-VIEW — a fresh cached 'bounded' ⇒ the bounded feed view (non-terminal only), NO full read.
  {
    __primeModeCache('bounded', NOW);
    const hooks = { flag: { 'config/sweep_feed_mode': 'bounded' } }; const db = makeFakeDb(ORDERS, hooks);
    const orders = await readFeedOrders(db, 'p1a', { terminalStatuses: TERMINAL, now: NOW });
    assert.deepStrictEqual(Object.keys(orders).sort(), ['a', 'b'], 'bounded ⇒ only the non-terminal feed (a,b)');
    assert.strictEqual(count(hooks.calls, 'full-once'), 0, 'bounded issued NO full read');
    assert.ok(count(hooks.calls, 'range-once') >= 1, 'bounded issued range reads');
    ok('RF-BOUNDED-VIEW: a fresh cached bounded mode ⇒ feed-only view, no full read');
  }

  // RF-ACQUIRE-DEADLINE [#807-1] — cached bounded, the ranges hang ⇒ the acquisition deadline fires ⇒ FULL fallback.
  {
    __primeModeCache('bounded', NOW);
    const hooks = { flag: { 'config/sweep_feed_mode': 'bounded' }, hangRange: true }; const db = makeFakeDb(ORDERS, hooks);
    const orders = await readFeedOrders(db, 'p1a', { terminalStatuses: TERMINAL, deadlineMs: 10, now: NOW });
    assert.deepStrictEqual(orders, ORDERS, 'a never-settling acquisition ⇒ the full map');
    assert.strictEqual(count(hooks.calls, 'full-once'), 1, 'the acquisition deadline fell back to a full read');
    ok('RF-ACQUIRE-DEADLINE: a hanging bounded read ⇒ deadline ⇒ full-read fallback');
  }

  // RF-FLAG-DEADLINE [#849 P1] — a cold instance with a HANGING flag ⇒ the full read starts at once (never waits on
  // the flag deadline). The cache stays cold (a timed-out flag read never refreshes it), so no bounded read is tried.
  {
    __resetModeCache();
    const hooks = { hangFlag: true }; const db = makeFakeDb(ORDERS, hooks);
    const orders = await readFeedOrders(db, 'p1a', { terminalStatuses: TERMINAL, deadlineMs: 10, now: NOW });
    assert.deepStrictEqual(orders, ORDERS, 'a hanging flag ⇒ cold ⇒ full map, no delay');
    assert.strictEqual(count(hooks.calls, 'full-once'), 1, 'the full read ran immediately');
    assert.strictEqual(count(hooks.calls, 'range-once'), 0, 'no bounded read was attempted');
    ok('RF-FLAG-DEADLINE [#849 P1]: a hanging flag ⇒ cold ⇒ full read at once, no ranges');
  }

  // RF-DEGRADED-COMPLETE [#746-8] — cached bounded, a range REJECTS ⇒ acquireFeed does its ONE authoritative G3 full read
  // and returns a COMPLETE view ⇒ readFeedOrders returns it with NO second full read (never a quadratic rescan).
  {
    __primeModeCache('bounded', NOW);
    const hooks = { flag: { 'config/sweep_feed_mode': 'bounded' }, rejectRange: true }; const db = makeFakeDb(ORDERS, hooks);
    const orders = await readFeedOrders(db, 'p1a', { terminalStatuses: TERMINAL, now: NOW });
    // acquireFeed's view is a null-prototype map (deliberate, no prototype pollution) — compare structurally.
    assert.deepStrictEqual(Object.assign({}, orders), ORDERS, 'a rejected range ⇒ acquireFeed G3 full map (complete)');
    assert.strictEqual(count(hooks.calls, 'full-once'), 1, 'exactly ONE full read (acquireFeed G3), no second');
    ok('RF-DEGRADED-COMPLETE: a rejected range ⇒ one G3 full read, no rescan');
  }

  // RF-FALLBACK-REASON-FIXED [#746-12] — a fallback logs a FIXED code + category, never the raw error text. Here, on a
  // cached-bounded instance, the ranges reject (⇒ G3) AND acquireFeed's first G3 full read rejects ⇒ acquireFeed throws
  // ⇒ readFeedOrders logs 'acquire_error' (fixed) and falls back to its own full read (the 2nd full read, which succeeds).
  {
    __primeModeCache('bounded', NOW);
    const hooks = { flag: { 'config/sweep_feed_mode': 'bounded' }, rejectRange: true, rejectFullTimes: 1 };
    const db = makeFakeDb(ORDERS, hooks);
    const lines = await withCapturedLogs(() => readFeedOrders(db, 'p1a', { terminalStatuses: TERMINAL, now: NOW }));
    const line = lines.join('\n');
    assert.ok(/sweep_feed_fallback_full/.test(line), 'a fixed fallback code was logged');
    assert.ok(/acquire_error/.test(line), 'the fixed reason category is present');
    assert.ok(!/fake full read failed/.test(line), 'the raw error message is NOT logged (rule 20)');
    ok('RF-FALLBACK-REASON-FIXED: fallback logs a fixed code + category, never the raw message');
  }

  console.log(`\nsweep-readfeed: ${n} cells passed.`);
})().catch((e) => { console.error(e); process.exit(1); });
