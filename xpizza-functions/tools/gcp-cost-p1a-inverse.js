'use strict';
// gcp-cost S2b P1a (PLAN-gcp-cost-fixes-simplify §S2b) — the test-only INVERSE of the sweepPendingOrders bounded-read
// cutover's same-line swaps to index.js. It REUSES the swaps registered in tools/post-asm11-layers.js (INNER layer
// 'gcp-cost-p1a'), so there is ONE source of truth for the hunks (6c) and post-asm11-layers.guard.test.js already pins
// them byte-exactly against BASE. Peeling every hunk returns index.js to the state the OTHER pins expect (the layer
// removed), byte-for-byte.
//
// Its ONLY consumers are the own pins of the per-site wiring guards that peel the NEWEST layer first on the RAW read and
// bypass the post-asm11 hook (bdisc / psweep / p2aiso / entry-mode wiring, delivery-pin-decision.guard,
// tools/g6s1-inverse.guard, payments/sdk/s1-admission.test.js S1-PEEL). Every OTHER pin already sees index.js without
// this layer through tools/post-asm11-layers (ledgers1-module-inverse peels the hook first). The swaps are disjoint from
// those older slices, so peeling this one first on the raw read is order-independent.
const L = require('./post-asm11-layers');
const LAYER = 'gcp-cost-p1a';
const HUNKS = Object.freeze(L.INNER.filter((h) => h.layer === LAYER).map((h) => Object.freeze({ file: h.file, now: h.now, was: h.was })));
const FILES = Object.freeze([...new Set(HUNKS.map((h) => h.file))]);
// unapply: replace each INNER swap's `now` with its `was` (newest layer peeled off). Each hunk must occur EXACTLY once on
// the given source (a 0 / 2 count is tamper / duplicate, refused). A file this layer does not own passes through.
function unapplyGcpCostP1a(file, src) {
  if (!FILES.includes(file)) return src;
  let out = src;
  for (const h of HUNKS) {
    if (h.file !== file) continue;
    const n = out.split(h.now).length - 1;
    if (n !== 1) throw new Error(`gcp-cost-p1a-inverse: ${file}: a hunk occurs ${n} times (expected exactly 1)`);
    out = out.replace(h.now, () => h.was);
  }
  return out;
}
module.exports = { LAYER, HUNKS, FILES, unapplyGcpCostP1a };
