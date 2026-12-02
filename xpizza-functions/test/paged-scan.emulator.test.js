'use strict';
// PAYOUTS (r9 §3, #371-1 / #367-2) — ledger/paged-scan.js against the REAL Admin SDK and the RTDB emulator: the first-page query (no key)
// and the later-page queries (startAt(ts, key) … limitToFirst(page + 1)) are built by the pinned SDK without throwing; 450 rows sharing one
// timestamp are each returned exactly once across page boundaries inside the tie group; the window bounds hold; and the SDK itself
// throws on an empty cursor key (why the first page carries none).
//   npm run test:paged-scan
require('./_emulator-required')('database');
const assert = require('assert');
const admin = require('firebase-admin');
const { pagedScan } = require('../ledger/paged-scan');
const { makeHonestDb } = require('../_honest-rtdb-model');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const T = 1_800_000_000_000;
(async () => {
  const project = process.env.GCLOUD_PROJECT || 'demo-xpizza';
  admin.initializeApp({ projectId: project, databaseURL: `http://${process.env.FIREBASE_DATABASE_EMULATOR_HOST}?ns=${project}` });
  const db = admin.database();
  const rows = {};
  for (let i = 0; i < 450; i++) rows[`O${String(i).padStart(4, '0')}`] = { delivered_at: T };
  rows.Oearly = { delivered_at: T - 1 }; rows.Olate = { delivered_at: T + 10 }; rows.Ostr = { delivered_at: 'x' };
  await db.ref('scan/orders').set(rows);
  assert.throws(() => db.ref('scan/orders').orderByChild('delivered_at').startAt(T, ''), /./, 'premise: the SDK refuses an EMPTY cursor key (#371-1)');
  ok('the pinned SDK throws on an empty cursor key — so the first page carries none');
  const seen = []; for await (const [k] of pagedScan(db, 'scan/orders', 'delivered_at', T, T + 10)) seen.push(k);
  assert.strictEqual(seen.length, 450, '🔴 PAGED-SDK: every tie row'); assert.strictEqual(new Set(seen).size, 450, '🔴 PAGED-SDK: none twice');
  assert.deepStrictEqual(seen, [...seen].sort(), '(ts, key) order');
  assert.ok(!seen.includes('Oearly') && !seen.includes('Olate') && !seen.includes('Ostr'), 'the window bounds');
  ok('450 rows sharing one timestamp: each exactly once across 3 pages, in (ts, key) order, the window bounds held');
  const small = []; for await (const [k] of pagedScan(db, 'scan/orders', 'delivered_at', T, T + 10, { page: 7 })) small.push(k);
  assert.deepStrictEqual(small, seen, '🔴 PAGED-SDK: a page size of 7 (boundaries inside the tie) gives the same rows');
  ok('a page size of 7 — many boundaries inside the tie group — returns the identical sequence');
  // Codex #488 #9 — DIFFERENTIAL: the honest model refuses EXACTLY what the pinned SDK refuses (a stub never laxer, rule 29)
  const model = makeHonestDb({ scan: { orders: rows } });
  const q = (d) => d.ref('scan/orders').orderByChild('delivered_at');
  const throwsOf = (fn) => { try { fn(); return false; } catch { return true; } };
  const CASES = [
    ['startAt(T, "bad.key")', (d) => q(d).startAt(T, 'bad.key')], ['startAt(T, "a/b")', (d) => q(d).startAt(T, 'a/b')], ['startAt(T, "")', (d) => q(d).startAt(T, '')],
    ['endBefore twice', (d) => q(d).startAt(T).endBefore(T + 10).endBefore(T + 20)], ['endBefore(T, "bad#key")', (d) => q(d).startAt(T).endBefore(T + 10, 'bad#key')],
    ['endBefore(T, 5)', (d) => q(d).startAt(T).endBefore(T + 10, 5)], ['startAt(T, "O0001") (valid)', (d) => q(d).startAt(T, 'O0001')], ['endBefore(T, "O0001") (valid)', (d) => q(d).startAt(T).endBefore(T + 10, 'O0001')],
  ];
  for (const [label, fn] of CASES) assert.strictEqual(throwsOf(() => fn(model)), throwsOf(() => fn(db)), `🔴 MODEL-SDK: the model and the SDK disagree on ${label}`);
  assert.ok(throwsOf(() => CASES[0][1](db)) && throwsOf(() => CASES[3][1](db)), 'premise: the SDK refuses a bad key and a second endBefore');
  ok(`the honest model refuses exactly what the pinned SDK refuses (${CASES.length} cases: bad / empty cursor keys, a second endBefore, a bad endBefore key)`);
  // Codex #488 #8 — a FRACTIONAL value at a page boundary (1, 1.5, 2; page 2) never ends the scan: every integer row is yielded
  await db.ref('scan/frac').set({ a: { t: 1 }, b: { t: 1.5 }, c: { t: 2 }, d: { t: 3 } });
  const frac = []; for await (const [k] of pagedScan(db, 'scan/frac', 't', 0, 10, { page: 2 })) frac.push(k);
  assert.deepStrictEqual(frac, ['a', 'c', 'd'], '🔴 PAGED-FRAC: the scan continues past a fractional boundary value');
  ok('a fractional value at a page boundary (1, 1.5, 2 | 3; page 2): the integer rows after it are all yielded, the fractional row never');
  console.log(`\npaged-scan: OK (${n})`);
  process.exit(0);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\npaged-scan: FAILED\n`); process.exit(1); });
