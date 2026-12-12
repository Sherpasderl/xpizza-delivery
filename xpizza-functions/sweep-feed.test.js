'use strict';
// Pure tests for the P1a feed module (PLAN-gcp-cost-fixes r8 §P1a). Run: node sweep-feed.test.js
const assert = require('assert');
const F = require('./sweep-feed');
let n = 0; const ok = (m) => { n++; console.log(`  ✓ ${n} ${m}`); };
const TERM = ['cancelled', 'delivered', 'completed'];   // the live set in INSERTION order (NOT sorted)

// FEED-RANGES — boundaries derived from the LEXICOGRAPHICALLY SORTED terminal set
{
  assert.deepStrictEqual(F.feedRanges(TERM), [
    { id: 'Q0', endBefore: 'cancelled' },
    { id: 'Q1', startAfter: 'cancelled', endBefore: 'completed' },
    { id: 'Q2', startAfter: 'completed', endBefore: 'delivered' },
    { id: 'Q3', startAfter: 'delivered' },
  ], 'feedRanges brackets the complement of sort(T): Q0 endBefore t1 … Qn startAfter tn');
  ok('FEED-RANGES: Q0 endBefore t1 … Qn startAfter tn, from sort(T)');
}
// FEED-RANGES-SORT-INVARIANT — insertion order must not change the ranges (a mutant reading insertion order dies)
{
  assert.deepStrictEqual(F.feedRanges(['delivered', 'completed', 'cancelled']),
                         F.feedRanges(['cancelled', 'completed', 'delivered']),
                         'a different insertion order yields identical sorted ranges');
  ok('FEED-RANGES-SORT-INVARIANT: unsorted input ⇒ identical ranges');
}
// FEED-CONTAINS — the feed is the complement of the terminal set
{
  for (const s of ['new', 'preparing', 'ready', 'out_for_delivery', 'zz_unknown'])
    assert.strictEqual(F.feedContains(s, TERM), true, `nonterminal string ${s} is in the feed`);
  for (const s of [undefined, null, true, false, 0, 42, {}, []])
    assert.strictEqual(F.feedContains(s, TERM), true, `non-string ${JSON.stringify(s)} (incl missing) is in the feed`);
  for (const s of ['cancelled', 'completed', 'delivered'])
    assert.strictEqual(F.feedContains(s, TERM), false, `terminal ${s} is excluded`);
  ok('FEED-CONTAINS: terminal strings excluded; every non-string (incl missing) + nonterminal string included');
}
// [#807-7] rangeForStatus was deleted with the recheck seam it served; the object/array-status vs Q0 distinction is
// covered by the writer-produced emulator fixture (S3), not an in-memory helper.

(async () => {
  // READ-FEED-MODE — G1: only full/shadow/bounded honored; missing, junk or a read error ⇒ full. Scope p1a.
  const mk = (v, throws) => ({ ref: () => ({ once: async () => { if (throws) throw new Error('x'); return { val: () => v }; } }) });
  for (const v of ['full', 'shadow', 'bounded']) assert.strictEqual(await F.readFeedMode(mk(v), 'p1a'), v, `mode ${v} honored`);
  for (const v of [undefined, null, 'garbage', 1, true]) assert.strictEqual(await F.readFeedMode(mk(v), 'p1a'), 'full', `unknown ${JSON.stringify(v)} ⇒ full`);
  assert.strictEqual(await F.readFeedMode(mk(null, true), 'p1a'), 'full', 'a read error ⇒ full');
  ok('READ-FEED-MODE: G1 — only full/shadow/bounded honored; missing, junk or a read error ⇒ full');

  // READ-FEED-MODE-SCOPE [#743 P2-7] — the flag is chosen BY SCOPE: p1a ⇒ config/sweep_feed_mode, p1b ⇒
  // config/stuck_feed_mode; a P1b flipped to shadow is now read (the old single-flag read ignored it). Unknown scope throws.
  {
    const reads = [];
    const byPath = { 'config/sweep_feed_mode': 'full', 'config/stuck_feed_mode': 'shadow' };
    const db = { ref: (p) => ({ once: async () => { reads.push(p); return { val: () => byPath[p] }; } }) };
    assert.strictEqual(await F.readFeedMode(db, 'p1a'), 'full', 'p1a reads sweep_feed_mode');
    assert.strictEqual(await F.readFeedMode(db, 'p1b'), 'shadow', 'p1b reads stuck_feed_mode (flipped independently)');
    assert.deepStrictEqual(reads, ['config/sweep_feed_mode', 'config/stuck_feed_mode'], 'each scope read ONLY its own flag path');
    await assert.rejects(() => F.readFeedMode(db, 'nope'), /requires scope/, 'an unknown scope fails loudly');
    ok('READ-FEED-MODE-SCOPE [P2-7]: p1a⇒sweep_feed_mode, p1b⇒stuck_feed_mode, one read each, unknown scope throws');
  }

  // APPLY-RANGE — value-only startAfter/endBefore on an already status-ordered query (never startAt/endAt → excludes ties)
  const calls = [];
  const q = { startAfter: (v) => { calls.push(['startAfter', v]); return q; }, endBefore: (v) => { calls.push(['endBefore', v]); return q; } };
  F.applyRange(q, { id: 'Q1', startAfter: 'cancelled', endBefore: 'completed' });
  assert.deepStrictEqual(calls, [['startAfter', 'cancelled'], ['endBefore', 'completed']], 'applyRange uses startAfter + endBefore, value-only');
  ok('APPLY-RANGE: startAfter/endBefore only (never startAt/endAt — excludes ties)');

  console.log(`\nsweep-feed: ${n} cells passed.`);
})();
