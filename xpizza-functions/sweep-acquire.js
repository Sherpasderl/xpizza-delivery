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
// S2b CUTOVER (PLAN-gcp-cost-fixes-simplify r1 §S2b). readFeedOrders is the live sweep body's drop-in for the full
// `/orders` snapshot: a simple ON/OFF switch behind the feed-mode flag, with a rule-27 fallback to a full read on
// ANYTHING other than a clean, complete bounded read. Flipping the flag back to OFF restores full reads instantly.
// [#856 P1] HARD liveness cap on the flag read AND the bounded range acquisition. Deliberately well under the dispatch
// sequencing budget: the worst case on the bounded path is this cap + ONE full /orders read if the ranges hang —
// FEED_ACQUIRE_DEADLINE_MS (8s) + a full read (~45s observed on released main) ≈ 53s < the 60s budget (rule 27). A
// never-settling range therefore can never, by itself, blow the budget; an OFF flip aborts even sooner (see below).
const FEED_ACQUIRE_DEADLINE_MS = 8000;

const TIMEOUT = Symbol('sweep_feed_timeout');
const OFF_FLIP = Symbol('sweep_feed_off_flip');   // [#856 P1] the concurrent flag read returned a non-bounded mode
const PENDING_FOREVER = new Promise(() => {});     // a race loser that never settles (no timer ⇒ no event-loop hold)
// Resolve to the promise's value (or { __err } on rejection), or to TIMEOUT if `ms` elapses first. The timer is the
// deadline itself (load-bearing — NOT unref'd, or the loop could exit before it fires); it is cleared the instant the
// promise settles so a fast path never waits on it.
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
//   duty    a label for the fallback logs (the live P1a body passes 'p1a'). Only P1a is bounded; see
//           PLAN r2 — P1b stays on the full read.
//   opts.terminalStatuses     HEAL_TERMINAL_STATUSES — passed in by the live body, never imported.
//   opts.deadlineMs           per-step liveness cap (default FEED_ACQUIRE_DEADLINE_MS).
// OFF / missing / junk / unreadable flag, or a timed-out or errored acquisition ⇒ a full read. A rejected range is
// handled INSIDE acquireFeed (one authoritative G3 full read ⇒ degraded, complete).
// [#849 P1] Per-instance last-known-good feed mode. The OFF/fallback full read must NEVER wait on the mode flag — a
// slow or hanging flag would push the /orders read past the 60s dispatch sequencing budget (rule 27) and skip eligible
// same-hub assignments. So the decision to SKIP the full read is made from this cache (synchronous, no await), NOT from
// a fresh flag read: only a cached 'bounded' that is still fresh skips it. A cold instance (unknown) or a cached
// non-bounded mode starts the full read IMMEDIATELY — the released behaviour. The flag is still read every tick to
// refresh the cache (so a flip takes effect within ~one TTL), but its result is never awaited before the full read.
// [#856 P2] TTL comfortably ABOVE the one-minute sweep cadence, so ordinary scheduling / prelude jitter (an interval a
// touch over 60s) never expires a healthy 'bounded' between ticks. Kill-switch latency is NOT bounded by this TTL: a
// flag flip to a non-bounded mode aborts the SAME tick (the OFF-flip race below), so a flip to OFF takes effect at once,
// not after a TTL. The cache is stamped at refresh COMPLETION (not invocation start), so the full window counts from
// when the mode was last confirmed.
const MODE_CACHE_TTL_MS = 300000;   // 5 min — 5× the 1-min cadence
let _modeCache = { mode: null, at: 0 };
function cachedMode(now) { return (now - _modeCache.at) <= MODE_CACHE_TTL_MS ? _modeCache.mode : null; }
function rememberMode(mode, now) { _modeCache = { mode, at: now }; }
function __resetModeCache() { _modeCache = { mode: null, at: 0 }; }               // test hook: simulate a cold instance
function __primeModeCache(mode, at) { _modeCache = { mode, at }; }                // test hook: a warm/stale cache

async function readFeedOrders(db, duty, opts = {}) {
  const o = opts;
  const deadlineMs = o.deadlineMs == null ? FEED_ACQUIRE_DEADLINE_MS : o.deadlineMs;
  // a timestamp (ms); injectable for the LKG-TTL tests. Written as `opts.now` (an allowed DATA member of the now-clock
  // guard) so the `now` binding passes write-provenance's COMMON-'now' soundness check — see contract/now-clock.guard.test.js.
  const now = opts.now == null ? Date.now() : opts.now;
  const ro = roDb(db);
  const fullRead = async () => { const s = await ro.ref('orders').once('value'); return s.val() || {}; };

  // Refresh the LKG cache every tick, but NEVER block the full read on it. readFeedMode never rejects (it maps its own
  // read error to 'full'); capped turns a HANG into TIMEOUT. A real read refreshes the cache, stamped at refresh
  // COMPLETION ([#856 P2]: the inline `opts.now == null ? Date.now() : opts.now` re-reads the clock here, so the full
  // TTL counts from when the mode was last CONFIRMED, not from this tick's start); a timeout leaves the cache alone.
  const flagP = capped(readFeedMode(ro), deadlineMs).then((m) => {
    if (m === TIMEOUT) logFallback(duty, 'flag_timeout'); else rememberMode(m, opts.now == null ? Date.now() : opts.now);
    return m;
  });
  flagP.catch(() => {});   // the refresh is fire-and-forget (capped never rejects; belt-and-suspenders)

  if (cachedMode(now) !== 'bounded') {
    // unknown (cold instance) OR a cached non-bounded mode ⇒ RELEASED behaviour: the full /orders read starts NOW,
    // concurrent with the flag read, and is returned WITHOUT awaiting the flag — a slow/hanging flag cannot delay it.
    return await fullRead();
  }

  // a fresh cached 'bounded' ⇒ take the bounded acquisition (the savings path), bounded on THREE sides so this tick can
  // never exceed the 60s sequencing budget (rule 27): (a) the acquisition completes cleanly; (b) [#856 P1] the CONCURRENT
  // flag read returns a NON-bounded mode (an OFF flip) ⇒ the full read starts at once, THIS tick (not the next) — a kill
  // switch takes effect immediately, it never waits out a TTL; (c) a hard FEED_ACQUIRE_DEADLINE_MS cap on hung ranges.
  // A flag TIMEOUT is NOT an abort (the acquisition's own cap covers liveness) — the LKG cache already decided 'bounded'.
  const offFlip = flagP.then((m) => (m !== TIMEOUT && m !== 'bounded') ? OFF_FLIP : PENDING_FOREVER);
  const acq = await Promise.race([
    capped(acquireFeed(ro, { terminalStatuses: o.terminalStatuses }), deadlineMs),
    offFlip,
  ]);
  if (acq === OFF_FLIP) { logFallback(duty, 'flag_off_flip'); return await fullRead(); }
  if (acq === TIMEOUT) { logFallback(duty, 'acquire_timeout'); return await fullRead(); }
  if (acq && acq.__err) { logFallback(duty, 'acquire_error'); return await fullRead(); }

  // acq.degraded means acquireFeed already fell back to its ONE authoritative full read (G3): ordersView is COMPLETE,
  // no second read, no rescan ([#746-8]). Otherwise ordersView is the bounded feed (savings realized).
  return acq.ordersView;
}

module.exports = { acquireFeed, readFeedOrders, rtdbKeyOrder, __resetModeCache, __primeModeCache };
