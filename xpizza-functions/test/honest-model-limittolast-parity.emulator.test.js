'use strict';
// PAYOUTS S10 (advisor ruling 12-05, Q2) — PARITY: the honest model's orderByChild(...).limitToLast(m) against the REAL Admin SDK on the
// RTDB emulator. The SAME data is loaded into both; the SAME page queries run on both (startAt, endBefore with and without a key, limitToLast
// at its edges, boundary ties on equal values broken by key, absent / string / object children); the ordered keys (forEach order) and the
// values must be identical, and both must refuse the same misuse (a second limit, a non-positive limit). The model is never laxer (rule 29).
//   npm run test:honest-model-ltl
require('./_emulator-required')('database');
const assert = require('assert');
const admin = require('firebase-admin');
const { makeHonestDb } = require('../_honest-rtdb-model');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const T = 1_800_000_000_000;
(async () => {
  const project = process.env.GCLOUD_PROJECT || 'demo-xpizza';
  admin.initializeApp({ projectId: project, databaseURL: `http://${process.env.FIREBASE_DATABASE_EMULATOR_HOST}?ns=${project}` });
  const sdk = admin.database();
  // decided_at: a tie group of 7 at T (keys interleaved), singles around it, an absent child, a string, an object, a fractional value
  const rows = {};
  for (const k of ['k3', 'k1', 'k7', 'k5', 'k2', 'k6', 'k4']) rows[k] = { decided_at: T, x: k };
  Object.assign(rows, { a0: { decided_at: T - 2 }, a1: { decided_at: T - 1 }, b0: { decided_at: T + 1 }, b1: { decided_at: T + 1.5 }, b2: { decided_at: T + 2 },
    none: { x: 'no index' }, str: { decided_at: 'z' }, obj: { decided_at: { y: 1 } }, '10': { decided_at: T }, '9': { decided_at: T } });
  await sdk.ref('ltl/disputes').set(rows);
  const model = makeHonestDb({ ltl: { disputes: rows } });
  const keysOf = async (q) => { const s = await q.once('value'); const ks = []; s.forEach((c) => { ks.push(c.key); }); return { ks, v: s.val() }; };
  const Q = (d) => d.ref('ltl/disputes').orderByChild('decided_at');
  const CASES = [
    ['startAt(1).limitToLast(3)', (d) => Q(d).startAt(1).limitToLast(3)],
    ['startAt(1).limitToLast(1)', (d) => Q(d).startAt(1).limitToLast(1)],
    ['startAt(1).limitToLast(100) (more than all)', (d) => Q(d).startAt(1).limitToLast(100)],
    ['startAt(T - 1).endBefore(T + 2).limitToLast(4) (the tie group cut)', (d) => Q(d).startAt(T - 1).endBefore(T + 2).limitToLast(4)],
    ['startAt(T - 1).endBefore(T, "k4").limitToLast(3) (a key cursor inside the tie)', (d) => Q(d).startAt(T - 1).endBefore(T, 'k4').limitToLast(3)],
    ['startAt(T - 1).endBefore(T, "9").limitToLast(5) (integer-like keys order first)', (d) => Q(d).startAt(T - 1).endBefore(T, '9').limitToLast(5)],
    ['startAt(T - 1).endBefore(T, "10").limitToLast(5)', (d) => Q(d).startAt(T - 1).endBefore(T, '10').limitToLast(5)],
    ['startAt(T).endBefore(T + 1).limitToLast(9) (exactly the tie group)', (d) => Q(d).startAt(T).endBefore(T + 1).limitToLast(9)],
    ['startAt(T, "k5").limitToLast(2)', (d) => Q(d).startAt(T, 'k5').limitToLast(2)],
    ['startAt(T + 3).limitToLast(2) (numbers exhausted: strings / objects remain)', (d) => Q(d).startAt(T + 3).limitToLast(2)],
    ['startAt(T + 3).endBefore(T + 4).limitToLast(2) (empty)', (d) => Q(d).startAt(T + 3).endBefore(T + 4).limitToLast(2)],
    ['startAt(null).limitToLast(20) (absent ranks first)', (d) => Q(d).startAt(null).limitToLast(20)],
    ['startAt(1).limitToFirst(3) (unchanged)', (d) => Q(d).startAt(1).limitToFirst(3)],
  ];
  for (const [label, fn] of CASES) {
    const [m, s] = [await keysOf(fn(model)), await keysOf(fn(sdk))];
    assert.deepStrictEqual(m.ks, s.ks, `🔴 LTL-PARITY order: ${label} — model ${JSON.stringify(m.ks)} vs SDK ${JSON.stringify(s.ks)}`);
    assert.deepStrictEqual(m.v, s.v, `🔴 LTL-PARITY values: ${label}`);
  }
  ok(`${CASES.length} page queries: the model and the RTDB emulator return identical ordered keys and values`);
  // a paged walk newest-first (the resolved view's shape): page 3, cursor (value, key) via endBefore — identical sequences, every row once
  const walk = async (d) => { const seen = []; let cur = null;
    for (let i = 0; i < 20; i++) {
      let q = Q(d).startAt(T - 2); if (cur) q = q.endBefore(cur.v, cur.k);
      const { ks, v } = await keysOf(q.limitToLast(3)); if (!ks.length) break;
      const desc = [...ks].reverse(); seen.push(...desc); const lastK = desc[desc.length - 1];
      const val = v[lastK].decided_at; if (typeof val !== 'number') break; cur = { v: val, k: lastK };
    }
    return seen; };
  const [wm, ws] = [await walk(model), await walk(sdk)];
  assert.deepStrictEqual(wm, ws, '🔴 LTL-PARITY walk: the newest-first pages agree');
  assert.strictEqual(new Set(ws).size, ws.length, 'premise: every row once');
  ok(`a newest-first paged walk (page 3, (value, key) cursor through a tie group of 9): ${ws.length} rows, identical`);
  const throwsOf = (fn) => { try { fn(); return false; } catch { return true; } };
  const MISUSE = [
    ['limitToLast twice', (d) => Q(d).startAt(1).limitToLast(2).limitToLast(3)],
    ['limitToFirst after limitToLast', (d) => Q(d).startAt(1).limitToLast(2).limitToFirst(3)],
    ['limitToLast after limitToFirst', (d) => Q(d).startAt(1).limitToFirst(2).limitToLast(3)],
    ['limitToLast(0)', (d) => Q(d).startAt(1).limitToLast(0)],
    ['limitToLast(1.5)', (d) => Q(d).startAt(1).limitToLast(1.5)],
  ];
  for (const [label, fn] of MISUSE) assert.strictEqual(throwsOf(() => fn(model)), throwsOf(() => fn(sdk)), `🔴 LTL-PARITY misuse: the model and the SDK disagree on ${label}`);
  ok(`the model refuses exactly what the SDK refuses (${MISUSE.length} misuse cases)`);
  console.log(`\nhonest-model limitToLast parity: OK (${n})`);
  process.exit(0);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\nhonest-model limitToLast parity: FAILED\n`); process.exit(1); });
