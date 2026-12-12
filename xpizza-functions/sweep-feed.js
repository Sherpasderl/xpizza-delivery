'use strict';
// P1a — the active-order FEED (PLAN-gcp-cost-fixes r8 §P1a). Value-only range queries on the `status` index that return
// the COMPLEMENT of the terminal set, replacing the whole /orders read in `shadow` / `bounded`. This module is PURE: the
// range SPECS and the membership predicate live here; the real SDK queries are driven by the runner via applyRange.
//
// The feed-mode flags ∈ {full, shadow, bounded}, under G1: a missing, unreadable or unknown value ⇒ full.
// [#743 P2-7] the two sweeps own SEPARATE flags: P1a (sweepPendingOrders, heal/offer) reads config/sweep_feed_mode;
// P1b (sweepStuckOrders, stuck/reject) reads config/stuck_feed_mode. readFeedMode selects BY SCOPE — the old single-flag
// read drove both sweeps off sweep_feed_mode, so flipping P1b to shadow/bounded silently never took effect.
const FEED_MODE_PATH = 'config/sweep_feed_mode';   // P1a (kept for back-compat / the flag-policy guard)
const FEED_MODE_PATHS = Object.freeze({ p1a: 'config/sweep_feed_mode', p1b: 'config/stuck_feed_mode' });
const FEED_MODES = new Set(['full', 'shadow', 'bounded']);

// The boundaries are derived from the LEXICOGRAPHICALLY SORTED terminal set T = sort(HEAL_TERMINAL_STATUSES) = [t1 … tn]
// (never the insertion order):
//   Q0 = status < t1                         (endBefore t1)
//   Qi = t(i) < status < t(i+1)              (startAfter t(i), endBefore t(i+1))   for i = 1 … n-1
//   Qn = status > tn                         (startAfter tn)
// A value-only startAfter/endBefore excludes every key tied at that value, so no key tie-break is needed.
function feedRanges(terminalStatuses) {
  const T = Array.from(terminalStatuses).slice().sort();
  if (T.length === 0) return [{ id: 'Q0' }];   // no terminal statuses ⇒ one unbounded range (the whole tree is "active")
  const ranges = [{ id: 'Q0', endBefore: T[0] }];
  for (let i = 1; i < T.length; i++) ranges.push({ id: `Q${i}`, startAfter: T[i - 1], endBefore: T[i] });
  ranges.push({ id: `Q${T.length}`, startAfter: T[T.length - 1] });
  return ranges;
}

// Does `status` land in the feed (the complement of the terminal set)? RTDB value order is
// null < boolean < number < string < object(by key). Only a string EXACTLY equal to a terminal value is excluded
// (value-only bounds drop ties); every non-string (missing / null / boolean / number / object → Q0 or Qn) and every
// nonterminal string is IN. Mirrors "heal for every status ∉ {cancelled, completed, delivered}, including a missing status".
function feedContains(status, terminalStatuses) {
  if (typeof status !== 'string') return true;
  return !(terminalStatuses instanceof Set ? terminalStatuses : new Set(terminalStatuses)).has(status);
}

// [#807-7] rangeForStatus (the SINGLE in-memory range for a status) was added for the recheck seam [#743 P1-2]; with
// sweep-recheck removed it has no consumer and is deleted. Its type handling was also wrong (it sent object/array
// statuses to Q0, but RTDB orders objects AFTER strings ⇒ the final range). The actual acquisition (feedRanges' Qn
// open range + the live RTDB query) places object-status orders correctly; that is proven by the writer-produced
// emulator fixture (S3), not an in-memory helper.

// Apply a value-only range spec to a Firebase query that is ALREADY ordered by child 'status'. startAfter/endBefore only.
function applyRange(q, range) {
  let out = q;
  if ('startAfter' in range) out = out.startAfter(range.startAfter);
  if ('endBefore' in range) out = out.endBefore(range.endBefore);
  return out;
}

// G1: known value honored; anything else (missing, junk, a read error) ⇒ full. [#743 P2-7] `scope` selects the flag
// (p1a ⇒ sweep_feed_mode, p1b ⇒ stuck_feed_mode); an unknown scope fails loudly (a wiring bug, never a silent 'full').
// [#743 P2-13] the error branch logs a FIXED reason + the scope only — never the raw exception message (rule 20).
async function readFeedMode(db, scope) {
  const path = FEED_MODE_PATHS[scope];
  if (!path) throw new Error(`sweep-feed: readFeedMode requires scope 'p1a'|'p1b' (got ${JSON.stringify(scope)})`);
  try {
    const v = (await db.ref(path).once('value')).val();
    return FEED_MODES.has(v) ? v : 'full';
  } catch (e) {
    console.warn('sweep_feed_mode_read_failed', JSON.stringify({ scope, reason: 'read_error' }));
    return 'full';
  }
}

module.exports = { FEED_MODE_PATH, FEED_MODE_PATHS, FEED_MODES, feedRanges, feedContains, applyRange, readFeedMode };
