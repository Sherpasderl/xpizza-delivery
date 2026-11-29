'use strict';
// PLAN-3a-capp-member-reads (5) — the rider's first name: the ONE normalizer (driver-first-name.js), its reader, and the
// driver_accounts/<uid>/first_name rule (server-written only: driver_accounts .write false; a length-bounded string). Run: node driver-first-name.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FN = require('./driver-first-name');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
(async () => {
  for (const [inp, want] of [['Ana', 'Ana'], ['  María  José ', 'María José'], ['Ñandú', 'Ñandú'], ["O'Neil", "O'Neil"], ['D’Angelo', 'D’Angelo'], ['Jean-Luc', 'Jean-Luc'], ['Zoë', 'Zoë'], ['a'.repeat(24), 'a'.repeat(24)]]) assert.strictEqual(FN.normFirstName(inp), want, inp);
  for (const bad of ['', '   ', 'Ana2', '7', 'a'.repeat(25), 'Ana\nBeto', 'Ana\tBeto', '-Ana', "'Ana", 'Ana!', 'Ana.', 'J.', 'Ana <b>', null, 42, {}, ['Ana']]) assert.strictEqual(FN.normFirstName(bad), null, JSON.stringify(bad));
  ok('normFirstName: trims / collapses spaces; letters incl. accents, an apostrophe, a hyphen; 1..24; a letter first — never a digit, punctuation, tab, newline or a non-string');

  const db = (v, { fail = false } = {}) => ({ ref: (p) => ({ once: async () => { if (fail) throw new Error('down'); assert.strictEqual(p, 'driver_accounts/u1/first_name'); return { val: () => v }; } }) });
  assert.strictEqual(await FN.readFirstName(db('  Ana  '), 'u1'), 'Ana', 'the stored value, normalized');
  assert.strictEqual(await FN.readFirstName(db('Ana Pérez López García Rivera'), 'u1'), null, 'a stored value over 24 characters is never served');
  assert.strictEqual(await FN.readFirstName(db('Ana2'), 'u1'), null);
  assert.strictEqual(await FN.readFirstName(db(null), 'u1'), null);
  assert.strictEqual(await FN.readFirstName(db('Ana', { fail: true }), 'u1'), null, 'a read failure ⇒ null');
  assert.strictEqual(await FN.readFirstName(db('Ana'), ''), null);
  ok('readFirstName: driver_accounts/<uid>/first_name normalized; malformed / absent / a failure ⇒ null — a reader never trusts the stored bytes');

  const rules = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'xpizza-reference', 'database.rules.json'), 'utf8')).rules;
  const da = rules.driver_accounts.$uid;
  assert.strictEqual(da['.write'], false, '🔴 driver_accounts/$uid is server-written only (no driver or dispatcher client write)');
  assert.deepStrictEqual(da.first_name, { '.validate': 'newData.isString() && newData.val().length >= 1 && newData.val().length <= 24' }, '🔴 first_name: a 1..24 string');
  assert.ok(!rules.drivers.$driver_id.first_name, 'never under drivers/ (driver-writable)');
  ok('rules: driver_accounts/$uid/first_name = a 1..24 string under a .write:false node; nothing under drivers/');
  console.log(`\ndriver-first-name: OK (${n})`);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\ndriver-first-name: FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });
