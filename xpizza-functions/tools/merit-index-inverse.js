'use strict';
// MERIT (the merit group, M0: 5f merit FINAL 0c50b55e9 onto main 9bfd34702) — the test-only INVERSE of the merit layer's ONE index.js
// same-line swap (the four merit exports on the resetDraftToLive line). It REUSES the swap registered in tools/post-asm11-layers.js
// HUNKS (layer 'merit'; one source, no copy). Consumers: the guards that peel newer index.js layers BY NAME at the raw read
// (bdisc / psweep / p2aiso / entry-mode wiring, delivery-pin-decision, tools/g6s1-inverse.guard, payments/sdk/s1-admission S1-PEEL):
// merit landed on main AFTER every one of their bases, so it is peeled FIRST (innermost on the raw read). Other files pass through.
const PL = require('./post-asm11-layers');

const HUNKS = Object.freeze(PL.HUNKS.filter((h) => h.layer === 'merit' && h.file === 'index.js'));
if (HUNKS.length !== 1) throw new Error(`merit-index-inverse: expected ONE merit index.js swap, found ${HUNKS.length} in post-asm11-layers HUNKS`);
function unapplyMeritIndex(file, src) {
  if (file !== 'index.js') return src;
  let out = src;
  for (const h of HUNKS) {
    const n = out.split(h.now).length - 1;
    if (n !== 1) throw new Error(`merit-index-inverse: the merit hunk occurs ${n} times in index.js`);
    out = out.split(h.now).join(h.was);
  }
  return out;
}
module.exports = { HUNKS, unapplyMeritIndex };
