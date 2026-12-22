'use strict';
// 5f deleted_uids gate (advisor 12-21) — the test-only inverse of the gate's two same-line swaps to index.js (createOrder's attribution
// read and quoteRedemption's read of deleted_uids/{uid} through lib/rtdb-gate gatedGet). The swaps are stated once, in
// tools/post-asm11-layers INNER («duid-gate»): every fold guard reading through the hook peels them there. The few guards that peel
// their newer layers BY NAME at the raw read peel this one first (innermost, newest), through unapplyDuidGate — the same swaps, never a
// second copy of their text.
const L = require('./post-asm11-layers');
const SWAPS = L.INNER.filter((h) => h.layer === 'duid-gate');
function unapplyDuidGate(file, src) {
  let out = src;
  for (const h of SWAPS) {
    if (h.file !== file) continue;
    const n = out.split(h.now).length - 1;
    if (n !== 1) throw new Error(`duid-inverse: ${file}: «${h.label}» occurs ${n} times (expected exactly 1)`);
    out = out.replace(h.now, () => h.was);
  }
  return out;
}
module.exports = { SWAPS, unapplyDuidGate };
