'use strict';
// D-9 (BUILD-capp-C8-r4 §2: server_now on the getPublicMenu envelope) — the test-only inverse of the slice's ONE same-line edit to
// index.js. The swap itself is stated once, in tools/post-asm11-layers INNER («d9-server-now»): every fold guard that reads through
// the hook peels it there. The few guards that peel their newer layers BY NAME at the raw read (S-1 innermost) peel this one first,
// through unapplyD9 — the same swap, never a second copy of its text.
const L = require('./post-asm11-layers');
const SWAPS = L.INNER.filter((h) => h.layer === 'd9-server-now');
function unapplyD9(file, src) {
  let out = src;
  for (const h of SWAPS) {
    if (h.file !== file) continue;
    const n = out.split(h.now).length - 1;
    if (n !== 1) throw new Error(`d9-inverse: ${file}: «${h.label}» occurs ${n} times (expected exactly 1)`);
    out = out.replace(h.now, () => h.was);
  }
  return out;
}
module.exports = { SWAPS, unapplyD9 };
