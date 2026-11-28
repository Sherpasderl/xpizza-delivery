'use strict';
// TRACKER FIXES r2.10.1 (C) — driverNameFrom(uid, record, firstName) === resolveDriverName(db, uid) over EVERY record shape (codex r2.10 C
// list) × every first-name state (PLAN-3a-capp-member-reads (5): the map retired for driver_accounts/<uid>/first_name). resolveDriverName
// runs for real against an in-memory db whose drivers/{uid} is the record and driver_accounts/{uid}/first_name the first name (children of
// a scalar / missing record read as null, as in RTDB). Run: node tracking/driver-name.test.js
const assert = require('assert');
const { resolveDriverName } = require('../driver-attribution');
const { driverNameFrom } = require('./driver-name');

const dbOf = (uid, record, firstName) => ({ ref: (p) => ({ once: async () => {
  const [root, u, k] = p.split('/');
  if (root === 'driver_accounts') return { val: () => (u === uid && k === 'first_name' && firstName !== undefined ? firstName : null) };
  const v = u !== uid ? null : (k === undefined ? record : (record && typeof record === 'object' ? record[k] : null));
  return { val: () => (v === undefined ? null : v) };
} }) });
const U = 'u_plain_driver_000000000';
const cases = [
  ['missing (undefined)', U, undefined], ['missing (null)', U, null],
  ['scalar string', U, 'ana'], ['scalar number', U, 7], ['scalar true', U, true],
  ['empty object', U, {}],
  ['display_name wins', U, { display_name: 'Ana María', name: 'zzz' }],
  ['empty display_name → name', U, { display_name: '', name: 'beto' }],
  ['whitespace display_name returned as-is (no trim)', U, { display_name: '   ', name: 'beto' }],
  ['whitespace name capitalised as-is', U, { name: '  carlos' }],
  ['numeric display_name → string name fallback', U, { display_name: 42, name: 'dora' }],
  ['object display_name → name', U, { display_name: { x: 1 }, name: 'eva' }],
  ['numeric name, no display', U, { name: 5 }],
  ['empty name', U, { name: '' }],
  ['capitalization: all caps', U, { name: 'FERNANDO' }],
  ['capitalization: mixed', U, { name: 'gUiLlErMo' }],
  ['capitalization: one char', U, { name: 'h' }],
  ['unicode first char', U, { name: 'ñandu' }],
  ['no uid', null, { name: 'x' }], ['empty uid', '', { name: 'x' }],
];
(async () => {
  const FIRST = [undefined, null, 'Ana', '  María  José ', 'Ana2', '', 42, 'a'.repeat(25)];   // absent / valid / padded / invalid shapes
  let k = 0;
  for (const [label, uid, record] of cases) for (const fn of FIRST) {
    const want = await resolveDriverName(dbOf(uid, record, fn), uid);
    assert.strictEqual(driverNameFrom(uid, record, fn), want, `${label} × first_name ${JSON.stringify(fn)}: ${JSON.stringify(record)} → ${JSON.stringify(want)}`);
    k += 1;
  }
  // the first name wins over every record field when valid (the step-1 precedence), and is the normalized value
  assert.strictEqual(driverNameFrom('u1', { display_name: 'Other', name: 'other' }, '  María  José '), 'María José', '🔴 a valid first_name is step 1, normalized');
  assert.strictEqual(await resolveDriverName(dbOf('u1', { display_name: 'Other' }, '  María  José '), 'u1'), 'María José', '🔴 the same in resolveDriverName');
  console.log(`  ✓ 1 driverNameFrom == resolveDriverName over ${k} (record shape × first_name state) cases (missing / scalar / empty / whitespace (no trim) / non-string with fallback / first_name valid · padded · invalid / capitalization)`);
  console.log('driver-name: OK (1)');
})().catch((e) => { console.error('driver-name: FAIL\n', e); process.exit(1); });
