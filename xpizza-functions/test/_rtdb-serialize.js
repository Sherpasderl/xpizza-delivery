'use strict';
// What the Admin SDK's DataSnapshot.val() hands back for a STORED value (Codex #452 #1/#2/#6, #456): the pinned SDK's own rules
// (@firebase/database 1.0.8, nodeFromJSON → val()), PROVEN against the real SDK + emulator case by case in
// test/rtdb-serialize-parity.emulator.test.js (rule 29: a model is never laxer than what it models):
//   · null, and any object / array left empty once its children are normalized, is ABSENT;
//   · `{ '.value': v, '.priority': p }` is the leaf v; a `.priority` child is dropped;
//   · an object whose keys are ALL non-negative integers comes back as an ARRAY when its greatest key < 2 × its key count, with the
//     missing indices as HOLES ({1:a, 2:b} → [ , a, b]); otherwise it stays an object ({100: a}); an input array is an object keyed
//     0..n-1 under the same rule.
// A value written by a real writer must be a FIXED POINT of this (rtdb(v) deep-equals v), or a later read sees something else.
const INT_KEY = /^(0|[1-9]\d{0,9})$/;
function rtdb(v) {
  if (v === null || v === undefined) return undefined;
  if (typeof v !== 'object') return v;
  if (!Array.isArray(v) && Object.prototype.hasOwnProperty.call(v, '.value')) return rtdb(v['.value']);
  const e = Object.entries(v).filter(([k]) => k !== '.priority').map(([k, x]) => [k, rtdb(x)]).filter(([, x]) => x !== undefined);
  if (!e.length) return undefined;
  if (e.every(([k]) => INT_KEY.test(k))) {
    const max = e.reduce((m, [k]) => Math.max(m, Number(k)), 0);
    if (max < 2 * e.length) { const a = []; for (const [k, x] of e) a[Number(k)] = x; return a; }
  }
  return Object.fromEntries(e);
}
module.exports = { rtdb };
