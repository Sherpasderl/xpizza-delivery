'use strict';
// RED-first tests for readFeedOrders — the S2b CUTOVER entry (PLAN-gcp-cost-fixes-simplify r1 §S2b), SIMPLIFIED per
// OWNER rule-36 after Codex #861. Run:
//   node sweep-readfeed.test.js
//
// readFeedOrders(db, duty, { terminalStatuses, flagDeadlineMs, deadlineMs }) is the drop-in for the live sweep body's
// `const orders = (await db.ref('orders').once('value')).val() || {}`. It is a cutover behind the feed-mode flag, with
// NO cache: each tick FIRST awaits the flag read under a hard cap, THEN branches —
//   • the flag is exactly 'bounded'                         ⇒ the bounded acquisition (savings; range reads)   [#807]
//   • anything else (off / absent / junk)                   ⇒ today's FULL /orders read                        [S2b]
//   • the flag read TIMES OUT (hangs)                       ⇒ FULL read within ~the flag deadline              [#861]
//   • bounded, but the acquisition times out or a range rejects ⇒ EXACTLY ONE FULL read, owned HERE            [#861]
// readFeedOrders is the SINGLE owner of the fallback full read (acquireFeed is called with suppressFullFallback), so no
// abandoned acquisition can issue a second full read. Flipping the flag to OFF restores full reads on the very next
// tick (no staleness). Every fallback logs a FIXED reason code — never a raw error message (rule 20).          [#746-12]
const assert = require('assert');
const { readFeedOrders } = require('./sweep-acquire');

let n = 0;
const ok = (m) => { n++; console.log(`  ✓ ${n} ${m}`); };
const TERMINAL = new Set(['cancelled', 'completed', 'delivered']);   // sorted(T) ⇒ Q0..Q3; same comment as sweep-acquire.test

// ---- fake db (RAW — readFeedOrders wraps it in roDb itself): flag + ranges + window + point + G3 full, with hooks ----
//   hooks.flag            { 'config/sweep_feed_mode': value }    — the feed-mode flag
//   hooks.hangFlag        the flag `once` never settles           — drives the flag-read deadline
//   hooks.hangRange       every range `once` never settles        — drives the acquisition deadline
//   hooks.rejectRange     every range `once` rejects              — drives readFeedOrders' single fallback full read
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
          calls.push(['full-once']);
          if (hooks.hangFull) return HANG;
          const out = {}; for (const id of Object.keys(orders)) out[id] = orders[id];
          return Promise.resolve({ val: () => out });
        }
        throw new Error(`unexpected read of ${path}`);   // P1a issues only flag + range reads (+ the fallback full read)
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
  // RF-OFF-FULL [S2b] — the flag is absent (⇒ readFeedMode 'full') ⇒ the FULL /orders map, no range reads. Exactly one
  // full read. (An explicit 'off'/'full'/junk value behaves identically — only 'bounded' takes the savings path.)
  {
    const hooks = {}; const db = makeFakeDb(ORDERS, hooks);
    const orders = await readFeedOrders(db, 'p1a', { terminalStatuses: TERMINAL });
    assert.deepStrictEqual(orders, ORDERS, 'OFF/absent ⇒ full map (every order)');
    assert.strictEqual(count(hooks.calls, 'full-once'), 1, 'OFF ⇒ read the full tree exactly once');
    assert.strictEqual(count(hooks.calls, 'range-once'), 0, 'OFF ⇒ issued NO range reads');
    ok('RF-OFF-FULL [S2b]: an OFF/absent flag ⇒ one full read, zero ranges');
  }

  // RF-BOUNDED-VIEW — the flag is exactly 'bounded' ⇒ the bounded feed view (non-terminal only), NO full read.
  {
    const hooks = { flag: { 'config/sweep_feed_mode': 'bounded' } }; const db = makeFakeDb(ORDERS, hooks);
    const orders = await readFeedOrders(db, 'p1a', { terminalStatuses: TERMINAL });
    assert.deepStrictEqual(Object.keys(orders).sort(), ['a', 'b'], 'bounded ⇒ only the non-terminal feed (a,b)');
    assert.strictEqual(count(hooks.calls, 'full-once'), 0, 'bounded issued NO full read');
    assert.ok(count(hooks.calls, 'range-once') >= 1, 'bounded issued range reads');
    ok('RF-BOUNDED-VIEW: the flag reads bounded ⇒ feed-only view, no full read');
  }

  // RF-ACQUIRE-DEADLINE [#807-1] — bounded, the ranges hang ⇒ the acquisition deadline fires ⇒ EXACTLY ONE full read.
  {
    const hooks = { flag: { 'config/sweep_feed_mode': 'bounded' }, hangRange: true }; const db = makeFakeDb(ORDERS, hooks);
    const orders = await readFeedOrders(db, 'p1a', { terminalStatuses: TERMINAL, deadlineMs: 10 });
    assert.deepStrictEqual(orders, ORDERS, 'a never-settling acquisition ⇒ the full map');
    assert.strictEqual(count(hooks.calls, 'full-once'), 1, 'the acquisition deadline fell back to exactly one full read');
    ok('RF-ACQUIRE-DEADLINE: a hanging bounded read ⇒ deadline ⇒ exactly one full-read fallback');
  }

  // RF-FLAG-TIMEOUT [#861] — a HANGING flag ⇒ the full read starts within ~the flag deadline (never blocks the tick),
  // and NO bounded read is attempted (the mode was never confirmed 'bounded').
  {
    const hooks = { hangFlag: true }; const db = makeFakeDb(ORDERS, hooks);
    const orders = await readFeedOrders(db, 'p1a', { terminalStatuses: TERMINAL, flagDeadlineMs: 10 });
    assert.deepStrictEqual(orders, ORDERS, 'a hanging flag ⇒ full map, no delay');
    assert.strictEqual(count(hooks.calls, 'full-once'), 1, 'exactly one full read ran after the flag deadline');
    assert.strictEqual(count(hooks.calls, 'range-once'), 0, 'no bounded read was attempted');
    ok('RF-FLAG-TIMEOUT [#861]: a hanging flag ⇒ one full read within ~the flag deadline, no ranges');
  }

  // RF-DEGRADED-COMPLETE [#746-8] — bounded, a range REJECTS ⇒ readFeedOrders (the single fallback owner) does EXACTLY
  // ONE full read and returns a COMPLETE view; acquireFeed issues NO G3 read of its own (suppressFullFallback).
  {
    const hooks = { flag: { 'config/sweep_feed_mode': 'bounded' }, rejectRange: true }; const db = makeFakeDb(ORDERS, hooks);
    const orders = await readFeedOrders(db, 'p1a', { terminalStatuses: TERMINAL });
    assert.deepStrictEqual(Object.assign({}, orders), ORDERS, 'a rejected range ⇒ the complete full map (terminal included)');
    assert.strictEqual(count(hooks.calls, 'full-once'), 1, 'EXACTLY one full read — no duplicate from the suppressed acquisition');
    ok('RF-DEGRADED-COMPLETE: a rejected range ⇒ exactly one full read owned by readFeedOrders, no rescan');
  }

  // RF-FALLBACK-REASON-FIXED [#746-12] — a fallback logs a FIXED code + category, never the raw error text. Here the
  // ranges reject on a bounded tick ⇒ readFeedOrders logs 'acquire_error' (fixed) and falls back to its one full read.
  {
    const hooks = { flag: { 'config/sweep_feed_mode': 'bounded' }, rejectRange: true };
    const db = makeFakeDb(ORDERS, hooks);
    const lines = await withCapturedLogs(() => readFeedOrders(db, 'p1a', { terminalStatuses: TERMINAL }));
    const line = lines.join('\n');
    assert.ok(/sweep_feed_fallback_full/.test(line), 'a fixed fallback code was logged');
    assert.ok(/acquire_error/.test(line), 'the fixed reason category is present');
    assert.ok(!/fake range rejected/.test(line), 'the raw error message is NOT logged (rule 20)');
    ok('RF-FALLBACK-REASON-FIXED: fallback logs a fixed code + category, never the raw message');
  }

  console.log(`\nsweep-readfeed: ${n} cells passed.`);
})().catch((e) => { console.error(e); process.exit(1); });
