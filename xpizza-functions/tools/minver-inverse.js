'use strict';
// PLAN-driver-min-version-gate r2 B — the test-only inverse of the min-version gate's same-line swaps to index.js. The swaps are
// stated once, in tools/post-asm11-layers INNER («min-version»): every fold guard reading through the hook peels them there. The few
// guards that peel their newer layers BY NAME at the raw read peel this one first (innermost, newest), through unapplyMinVersion —
// the same swaps, never a second copy of their text.
const L = require('./post-asm11-layers');
const SWAPS = L.INNER.filter((h) => h.layer === 'min-version');
function unapplyMinVersion(file, src) {
  let out = src;
  for (const h of SWAPS) {
    if (h.file !== file) continue;
    const n = out.split(h.now).length - 1;
    if (n !== 1) throw new Error(`minver-inverse: ${file}: «${h.label}» occurs ${n} times (expected exactly 1)`);
    out = out.replace(h.now, () => h.was);
  }
  return out;
}
module.exports = { SWAPS, unapplyMinVersion };
