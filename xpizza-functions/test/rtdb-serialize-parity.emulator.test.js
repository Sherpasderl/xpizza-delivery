'use strict';
// PAYOUTS S1/S2 (Codex #456) — the DIFFERENTIAL proof that test/_rtdb-serialize.js `rtdb()` is the Admin SDK's own view of a stored value
// (rule 29: a model is never laxer than what it models). Each case is WRITTEN through the pinned Admin SDK to the RTDB emulator and read
// back with DataSnapshot.val(); the model must equal it exactly, holes included. The cases cover the SDK's edges (integer keys → array
// only when max < 2 × count, holes kept; {100: a} stays an object; .value / .priority; nulls and empties dropped) and every stored shape
// the payouts slices write (an OPS op incl. the zero opening, a payee-map entry incl. a retirement, a payee revision).
//   npm run test:rtdb-serialize-parity
require('./_emulator-required')('database');
const assert = require('assert');
const admin = require('firebase-admin');
const { rtdb } = require('./_rtdb-serialize');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const CASES = [
  ['dense from 0', { 0: 'a', 1: 'b', 2: 'c' }], ['dense from 1 (index 0 a hole)', { 1: 'a', 2: 'b' }], ['sparse but < 2×count', { 0: 'a', 2: 'b', 3: 'c' }],
  ['sparse ≥ 2×count stays an object', { 100: 'a' }], ['two far keys', { 1: 'a', 9: 'b' }], ['an input array', ['a', 'b']], ['an array with a null', ['a', null, 'c']],
  ['nulls dropped', { a: 1, b: null }], ['nested empties dropped', { a: { b: {} }, c: 1 }], ['an all-empty node', { a: { b: null } }],
  ['.value leaf', { x: { '.value': 5 } }], ['.value with .priority', { x: { '.value': 'v', '.priority': 3 } }], ['a .priority child dropped', { x: { y: 1, '.priority': 2 } }],
  ['leading-zero keys stay strings', { '01': 'a', '02': 'b' }], ['booleans and numbers', { t: true, f: false, z: 0, neg: -1, frac: 1.5 }],
  // the payouts slices' stored shapes
  ['an OPS op', { family: 'tip_absorb', payee_id: 'p_xpizza', rid: 'x_pizza', order_id: 'O1', recognized_at: 1764590400000, lines: [{ account: 'tip_loss', dr: 900 }, { account: 'tip_liability', cr: 900 }], links: { original: 'j1' }, source_ref: 'ledger/orders/O1#j1', recorded_at: 1764590400007 }],
  ['the zero opening', { family: 'opening', payee_id: 'p_xpizza', rid: 'x_pizza', recognized_at: 1764590400000, zero_balance: true, source_ref: 'cutover/p_xpizza', recorded_at: 1764590400007 }],
  ['a payee-map log', { e000001: { rid: 'x_pizza', payee: 'p_xpizza', from: 1764676800000, recorded_at: 1764590400000, actor: 'owner@example.com' }, e000002: { rid: 'x_pizza', retired: true, from: 1767196800000, recorded_at: 1764590400000, actor: 'owner@example.com' } }],
  ['payee revisions', { r000001: { razon_social: 'Pizzas del Norte S. de R.L.', rtn: '08011999123456', address: 'Col. Palmira', billing_email: 'f@example.com', bank: { bank_name: 'Banco Ejemplo', account_type: 'ahorro', account_number: '200012345678', holder: 'Pizzas del Norte' }, recorded_at: 1764590400000, actor: 'owner@example.com' } }],
  ['what an integer-keyed log WOULD become (the bug)', { 1: { rid: 'x_pizza' }, 2: { rid: 'la_musa' } }],
];

(async () => {
  admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'demo-xpizza', databaseURL: `http://${process.env.FIREBASE_DATABASE_EMULATOR_HOST}?ns=${process.env.GCLOUD_PROJECT || 'demo-xpizza'}` });
  const db = admin.database();
  for (const [i, [label, value]] of CASES.entries()) {
    const ref = db.ref(`parity/c${i}`);
    await ref.set(value);
    const got = (await ref.once('value')).val();
    const want = rtdb(value);
    assert.deepStrictEqual(want === undefined ? null : want, got, `🔴 PARITY «${label}»: model ${JSON.stringify(want)} ≠ SDK ${JSON.stringify(got)}`);
    if (Array.isArray(got)) assert.deepStrictEqual(Object.keys(want), Object.keys(got), `🔴 PARITY «${label}»: the same holes`);
    ok(`«${label}»: the model equals the SDK's val()`);
  }
  // the payouts shapes are FIXED POINTS: what was written is what is read
  for (const [label, value] of CASES.slice(15, 19)) assert.deepStrictEqual(rtdb(value), value, `🔴 PARITY «${label}»: a fixed point`);
  ok('every payouts stored shape is a fixed point of the SDK serialization');
  console.log(`\nrtdb-serialize-parity: OK (${n})`);
  process.exit(0);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\nrtdb-serialize-parity: FAILED\n`); process.exit(1); });
