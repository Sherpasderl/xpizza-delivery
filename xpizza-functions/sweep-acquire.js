'use strict';
// SC2 bounded-read ACQUISITION (PLAN-gcp-cost-fixes-simplify §S2b P1a feed + §2e counters). This is the bounded-read
// layer: it produces the status-feed order view that REPLACES the whole /orders snapshot when P1a runs in `bounded`
// mode, falling back to ONE authoritative full read (G3) if a range query fails.
//
// It is PURE given a read-only db facade (sweep-ro-facade.roDb): it only reads (once/get + value-ordered queries),
// so it performs zero writes BY CONSTRUCTION. It imports only the pure sweep-feed range module — no firebase-admin
// anywhere in its graph (the static import-graph guard enforces this). HEAL_TERMINAL_STATUSES is PASSED IN as a
// parameter, never imported here, so a mutant on that shared constant cannot move both the producer and a test's
// expectation at once.
const { feedRanges, applyRange, readFeedMode } = require('./sweep-feed');
const { roDb } = require('./sweep-ro-facade');

// [#807-6] rtdbKeyOrder is DEFINED here (relocated from the removed sweep-shadow.js apparatus) so the bounded-read core
// is self-contained and depends on no deleted module. It is RTDB key visiting order, a FAITHFUL replication of the
// Firebase SDK's name comparator (@firebase/database nameCompare + tryParseInt). This is the order a full /orders read
// enumerates, so the bounded view is presented in the SAME order (#807-4). Pinned to the SDK ground truth by
// sweep-acquire.test.js (SDK-KEY-ORDER, algorithmic) and the emulator suite (real forEach, end-to-end).
//
// [#827 P1-1] The SDK's integer-key regex is /^-?(0*)\d{1,10}$/ — it ADMITS leading zeros, so '02' (=2) and '010' (=10)
// are BOTH integer keys and enumerate numerically (02 before 010), NOT lexicographically. The prior implementation's
// `String(parseInt(k)) === k` test excluded every leading-zero key from the integer class, so the bounded view visited
// such orders in a different order than the full read — a wrong-driver-gets-the-offer divergence (Codex #827 P1-1).
const INT_MIN = -2147483648;
const INT_MAX = 2147483647;
const INTEGER_KEY = /^-?(0*)\d{1,10}$/;   // EXACTLY the SDK's INTEGER_REGEXP_ (leading zeros allowed; ≤ 10 digits after)
// tryParseIntKey: the integer VALUE of a key when it is a 32-bit-integer key (SDK semantics), else null.
function tryParseIntKey(k) {
  if (!INTEGER_KEY.test(k)) return null;
  const n = Number(k);
  return (n >= INT_MIN && n <= INT_MAX) ? n : null;   // out-of-range (e.g. '9999999999') ⇒ a string key, as in the SDK
}
// nameCompare: the SDK's child-name order — integer keys first (numeric ascending; equal values broken shorter-first,
// so '2' < '02' < '002'), then non-integer keys lexicographically. The SDK's MIN_NAME/MAX_NAME sentinels are internal
// query markers, never present as real data keys, so they are intentionally omitted here.
function nameCompare(a, b) {
  if (a === b) return 0;
  const ai = tryParseIntKey(a);
  const bi = tryParseIntKey(b);
  if (ai !== null) {
    if (bi !== null) return (ai - bi === 0) ? (a.length - b.length) : (ai - bi);
    return -1;   // an integer key sorts before any string key
  }
  if (bi !== null) return 1;
  return a < b ? -1 : 1;   // both string keys: lexicographic
}
function rtdbKeyOrder(keys) {
  return keys.slice().sort(nameCompare);   // total order ⇒ enumeration is input-order-independent
}

const STATUS_INDEX = 'status';

// The §2e byte proxy for one read: Buffer.byteLength(JSON.stringify(snap.val())). A null/undefined read is 'null'.
function bytesOf(value) {
  return Buffer.byteLength(JSON.stringify(value === undefined ? null : value));
}

// [#807-4] Rebuild the view so its key ENUMERATION equals the baseline rtdbKeyOrder — the order a full /orders read
// visits. The live bodies for-in the returned map, so range-insertion order would change budget-limited processing and
// driver assignment (a sorted-id hash cannot detect a reorder). orderedIds covers exactly the PRESENT ids in `view`.
function orderedView(orderedIds, view) {
  const out = Object.create(null);
  for (const id of orderedIds) out[id] = view[id];
  return out;
}

// Acquire the P1a feed view for one tick (bounded mode). The caller has already decided the mode is not `full`; this
// is the status-range acquisition WITH the G3 fallback-to-full baked in. (P1a-only: the sweep's feed is the complement
// of the terminal set and needs no foreign-oid hydration — every order it touches is non-terminal.)
//
//   roedDb                  a read-only db facade (sweep-ro-facade.roDb(db)); only reads can reach RTDB.
//   opts.terminalStatuses   HEAL_TERMINAL_STATUSES (Set or array) — passed in, never imported.
//   opts.suppressFullFallback  when true, a range rejection THROWS (carrying feedRangeFailed) instead of issuing the G3
//                              full read. The cutover (readFeedOrders) sets this so IT is the single owner of the
//                              fallback full read — a late rejection on a timed-out, abandoned acquisition can then
//                              never start a SECOND full read ([#861 class 1]). Default false: the standalone G3 (used
//                              by the equivalence tool + emulator parity) is unchanged.
// The read path is the literal 'orders' (the sweep never reads another tree), so the ref-scan resolves it precisely.
//
// Returns { ordersView, order, degraded, counters[, feedRangeFailed] }:
//   ordersView  { id: value }  every order in the status feed, ENUMERATED in baseline rtdbKeyOrder — the drop-in for
//                              the full /orders snapshot (a gone order is omitted, exactly as the full map omits it).
//   order       [id]           the acquired ids in baseline rtdbKeyOrder (the full read's visiting order; #807-4).
//   degraded    boolean        true when a range rejected and the tick fell back to a FULL read (G3).
//   counters    the §2e read tally { ranges, fallback_full }, each { reads, bytes } — the egress-savings measure.
async function acquireFeed(roedDb, opts) {
  const o = opts || {};
  const terminalStatuses = o.terminalStatuses;
  if (!(terminalStatuses instanceof Set) && !Array.isArray(terminalStatuses)) {
    throw new Error('acquireFeed: terminalStatuses (HEAL_TERMINAL_STATUSES) is required');
  }

  const counters = {
    ranges: { reads: 0, bytes: 0 },
    fallback_full: { reads: 0, bytes: 0 },
  };
  const ordersView = Object.create(null);
  // the ids in acquisition order; the view is re-emitted in baseline rtdbKeyOrder below (#807-4).
  const order = [];
  const present = (id, value) => { if (!Object.prototype.hasOwnProperty.call(ordersView, id)) order.push(id); ordersView[id] = value; };

  const ranges = feedRanges(terminalStatuses);

  // --- Range reads: all-or-nothing (Promise.all over Q0…Qn). Any rejection ⇒ G3 full read. ---
  let snaps;
  try {
    const queries = ranges.map((r) => applyRange(roedDb.ref('orders').orderByChild(STATUS_INDEX), r).once('value'));
    snaps = await Promise.all(queries);
  } catch (e) {
    const feedRangeFailed = (e && e.message) || String(e);
    if (o.suppressFullFallback) {
      // [#861 class 1] The cutover owns the single fallback full read. Propagate the failure instead of issuing our own
      // G3 read, so a rejection that arrives AFTER readFeedOrders has already timed out this acquisition and started its
      // own full read can never start a SECOND one. readFeedOrders maps this to one full read + a fixed 'acquire_error'.
      const err = new Error(feedRangeFailed);
      err.feedRangeFailed = feedRangeFailed;
      throw err;
    }
    // G3: a partial failure means ONE authoritative FULL read for this tick — complete, no rescan. Partial ranges discarded.
    const fullSnap = await roedDb.ref('orders').once('value');
    const full = fullSnap.val() || {};
    counters.fallback_full.reads = 1;
    counters.fallback_full.bytes = bytesOf(fullSnap.val());
    for (const id of Object.keys(full)) present(id, full[id]);
    // [#807-4] present the ids in RTDB key order — the order the full path visits them. A mutant that skips this sort
    // yields range/status order and fails the baseline-order check.
    const orderedG3 = rtdbKeyOrder(order);
    return { ordersView: orderedView(orderedG3, ordersView), order: orderedG3, degraded: true, counters, feedRangeFailed };
  }

  // Union the status ranges into the view.
  for (const snap of snaps) {
    counters.ranges.reads += 1;
    counters.ranges.bytes += bytesOf(snap.val());
    const page = snap.val() || {};
    for (const id of Object.keys(page)) present(id, page[id]);
  }

  // [#807-4] present the acquired ids in RTDB key order — the full read's visiting order. The live body for-ins the
  // map, so range-insertion order would change budget-limited processing + driver assignment (a sorted-id hash can't catch it).
  const orderedIds = rtdbKeyOrder(order);
  return { ordersView: orderedView(orderedIds, ordersView), order: orderedIds, degraded: false, counters };
}

// ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
// S2b CUTOVER (PLAN-gcp-cost-fixes-simplify r1 §S2b; SIMPLIFIED per OWNER rule-36 after Codex #861). readFeedOrders is
// the live sweep body's drop-in for the full `/orders` snapshot: a simple ON/OFF switch behind the feed-mode flag with
// a rule-27 fallback to a full read on ANYTHING other than a clean, complete bounded read. Flipping the flag back to
// OFF restores full reads on the very next tick.
//
// DESIGN (deliberately minimal — no cache, no off-flip race, no module-global promise; those three accreted the #861
// defects): each tick FIRST awaits the flag read under a hard FLAG_READ_DEADLINE_MS cap, THEN branches:
//   • the flag is exactly 'bounded'                         ⇒ the bounded acquisition (capped at FEED_ACQUIRE_DEADLINE_MS)
//   • anything else (off / absent / junk / timeout / error) ⇒ today's full /orders read, unchanged (the released path)
// readFeedOrders is the SINGLE owner of the fallback full read (acquireFeed is called with suppressFullFallback), so a
// bounded failure OR the acquisition timeout starts EXACTLY ONE full read and no abandoned continuation can duplicate it.
//
// TIMING vs the 60s dispatch sequencing budget (rule 27):
//   • OFF / fallback path:  FLAG_READ_DEADLINE_MS (0.5s) + a full read (~45s observed on released main) ≈ 45.5s < 60s.
//   • bounded, ranges hang: 0.5s (flag) + FEED_ACQUIRE_DEADLINE_MS (8s) + a full read (~45s) ≈ 53.5s < 60s.
// So the worst-case ADDED latency over the released full read is just the 0.5s flag cap — comfortably within budget.
const FLAG_READ_DEADLINE_MS = 500;    // hard cap on the per-tick mode-flag read (worst-case 0.5s added latency)
const FEED_ACQUIRE_DEADLINE_MS = 8000;  // hard cap on the bounded range acquisition when the flag says 'bounded'

const TIMEOUT = Symbol('sweep_feed_timeout');
// Resolve to the promise's value (or { __err } on rejection), or to TIMEOUT if `ms` elapses first. The timer is the
// deadline itself (load-bearing — NOT unref'd, or the loop could exit before it fires); it is cleared the instant the
// promise settles, so a fast path never waits on it and no ref'd timer lingers across ticks ([#861 class 3]).
function capped(promise, ms) {
  let t;
  const timer = new Promise((resolve) => { t = setTimeout(() => resolve(TIMEOUT), ms); });
  const wrapped = Promise.resolve(promise).then(
    (v) => { clearTimeout(t); return v; },
    (e) => { clearTimeout(t); return { __err: e }; },
  );
  return Promise.race([wrapped, timer]);
}

// [#746-12] a fallback always logs a FIXED reason code — never a raw error message (which can carry a path/value).
function logFallback(duty, reason) {
  console.warn('sweep_feed_fallback_full', JSON.stringify({ duty, reason }));
}

// readFeedOrders(db, duty, opts) → the plain `{ id: order }` map the live body iterates.
//   db      the real (writable) admin db — wrapped here in the SC2 read-only facade so every read is read-only.
//   duty    a label for the fallback logs (the live P1a body passes 'p1a'). Only P1a is bounded; PLAN r2 keeps P1b full.
//   opts.terminalStatuses   HEAL_TERMINAL_STATUSES — passed in by the live body, never imported.
//   opts.flagDeadlineMs     cap on the mode-flag read (default FLAG_READ_DEADLINE_MS).
//   opts.deadlineMs         cap on the bounded range acquisition (default FEED_ACQUIRE_DEADLINE_MS).
async function readFeedOrders(db, duty, opts = {}) {
  const o = opts;
  const flagDeadlineMs = o.flagDeadlineMs == null ? FLAG_READ_DEADLINE_MS : o.flagDeadlineMs;
  const deadlineMs = o.deadlineMs == null ? FEED_ACQUIRE_DEADLINE_MS : o.deadlineMs;
  const ro = roDb(db);
  const fullRead = async () => { const s = await ro.ref('orders').once('value'); return s.val() || {}; };

  // Await the mode flag under a hard cap. readFeedMode never rejects (it maps its own read error to 'full'); capped
  // turns a HANG into TIMEOUT. Anything that is not a clean 'bounded' ⇒ the released full read.
  const mode = await capped(readFeedMode(ro), flagDeadlineMs);
  if (mode !== 'bounded') {
    if (mode === TIMEOUT) logFallback(duty, 'flag_timeout');   // off / absent / junk resolve to 'full' and need no log
    return await fullRead();
  }

  // 'bounded' ⇒ the savings path. readFeedOrders OWNS the single fallback full read: acquireFeed is told to suppress its
  // own G3, so a range rejection (even one that arrives after this acquisition has timed out) surfaces as __err / is
  // discarded rather than issuing a second full read ([#861 class 1]). The acquisition is hard-capped so hung ranges
  // can't blow the budget.
  const acq = await capped(acquireFeed(ro, { terminalStatuses: o.terminalStatuses, suppressFullFallback: true }), deadlineMs);
  if (acq === TIMEOUT) { logFallback(duty, 'acquire_timeout'); return await fullRead(); }
  if (acq && acq.__err) { logFallback(duty, 'acquire_error'); return await fullRead(); }
  return acq.ordersView;   // the clean bounded feed (savings realized)
}

module.exports = { acquireFeed, readFeedOrders, rtdbKeyOrder };
