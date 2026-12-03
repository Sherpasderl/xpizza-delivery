'use strict';
// PAYOUTS S11 C2 (PLAN-payouts-s11 r3 §2) — ledger/rtdb-stored.js is a synced PRODUCTION copy of test/_rtdb-serialize.js `rtdb()` (rule 4:
// a synced copy is guarded): (1) the function body is byte-identical, (2) the two agree on a corpus covering every rule, (3) stored() is
// idempotent. Run: node ledger/rtdb-stored.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const PROD = require('./rtdb-stored');
const TEST = require('../test/_rtdb-serialize');

const body = (file) => { const s = fs.readFileSync(path.join(__dirname, file), 'utf8'); const a = s.indexOf('const INT_KEY'); const b = s.indexOf('\n}\n', s.indexOf('function rtdb(')) + 3; assert.ok(a >= 0 && b > a, `${file}: rtdb() found`); return s.slice(a, b); };
assert.strictEqual(body('rtdb-stored.js'), body('../test/_rtdb-serialize.js'), '🔴 RTDB-STORED-DRIFT: ledger/rtdb-stored.js rtdb() differs from test/_rtdb-serialize.js');

const corpus = [null, undefined, 0, 1, '', 'x', true, false, {}, [], [null], { a: null }, { a: {} }, { a: [] }, { a: { b: null, c: 1 } },
  { '.value': 5, '.priority': 1 }, { a: 1, '.priority': 2 }, { 0: 'a', 1: 'b' }, { 1: 'a', 2: 'b' }, { 100: 'a' }, { 0: 'a', 5: 'b' }, ['a', null, 'c'],
  { k: [{ x: null }, { y: 2 }] }, { prior: null, alerts: [], pre_live: [], statement: { branches: {}, totals: { food: 100 } }, orders: { o1: { projection: { journals: {} } } } }];
for (const v of corpus) {
  assert.deepStrictEqual(PROD.rtdb(v), TEST.rtdb(v), `🔴 RTDB-STORED-PARITY ${JSON.stringify(v)}`);
  const s = PROD.stored(v);
  assert.deepStrictEqual(PROD.stored(s), s, `🔴 RTDB-STORED-IDEMPOTENT ${JSON.stringify(v)}`);
}
assert.strictEqual(PROD.stored({ a: null }), null, 'an all-empty value is stored as nothing (null)');
console.log(`rtdb-stored guard: body identical, ${corpus.length} parity + idempotence cases OK`);
