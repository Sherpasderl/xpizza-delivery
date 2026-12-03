'use strict';
// PAYOUTS S11 C2 (PLAN-payouts-s11 r3 §2; Codex #586-2) — the RTDB STORED form of a value: what DataSnapshot.val() hands back after a
// write. A digest over a stored record must be computed over THIS form, or the persisted record can never be re-hashed to it
// (null and empty containers are dropped by RTDB). Production copy of test/_rtdb-serialize.js `rtdb()` (the pinned SDK's rules, proven
// against the real SDK + emulator in test/rtdb-serialize-parity.emulator.test.js); the two are kept identical by
// ledger/rtdb-stored.guard.test.js (byte-drift of the function body + a corpus parity check). Idempotent: stored(stored(v)) = stored(v).
//   · null, and any object / array left empty once its children are normalized, is ABSENT;
//   · `{ '.value': v, '.priority': p }` is the leaf v; a `.priority` child is dropped;
//   · an object whose keys are ALL non-negative integers comes back as an ARRAY when its greatest key < 2 × its key count, with the
//     missing indices as HOLES ({1:a, 2:b} → [ , a, b]); otherwise it stays an object ({100: a}); an input array is an object keyed
//     0..n-1 under the same rule.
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
// the stored form; an absent value is null (what .val() returns for nothing stored)
const stored = (v) => { const s = rtdb(v); return s === undefined ? null : s; };
module.exports = { stored, rtdb };
