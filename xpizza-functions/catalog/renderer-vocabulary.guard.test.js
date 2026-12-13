'use strict';
// B12 (PLAN-5f-B12 r0 D-2) — the shared badge vocabulary is a SYNCED COPY of the customer app's own list (rule 4).
// The server accepts, for a restaurant with no shipped order form, exactly the card badges the customer app draws
// (customer-app/capp-ui.js BADGE_PRIORITY). A badge the app draws and the server refuses is a merchant who cannot use it;
// a badge the server accepts and the app does not draw is a tag that renders nothing. Either way: red.
// Run: node catalog/renderer-vocabulary.guard.test.js
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const V = require('./renderer-vocabulary');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

// the app's list, read from its source: ONE `const BADGE_PRIORITY = [ … ];` of plain quoted keys
function appBadges(src) {
  const m = src.match(/const BADGE_PRIORITY = \[([^\]]*)\];/g);
  assert.ok(m && m.length === 1, '🔴 the customer app declares BADGE_PRIORITY exactly once, as one array literal');
  const inner = m[0].slice(m[0].indexOf('[') + 1, m[0].lastIndexOf(']'));
  const keys = inner.split(',').map((s) => s.trim()).filter(Boolean);
  for (const k of keys) assert.match(k, /^'[a-z_]+'$/, `🔴 a BADGE_PRIORITY entry that is not a plain quoted key: ${k}`);
  return keys.map((k) => k.slice(1, -1));
}
const APP = fs.readFileSync(path.join(__dirname, '..', '..', 'customer-app', 'capp-ui.js'), 'utf8');

{
  const app = appBadges(APP);
  assert.ok(app.length >= 1, 'premise — the app draws at least one badge');
  assert.deepStrictEqual([...V.SHARED_BADGES], app, '🔴 SHARED_BADGES is the customer app\'s BADGE_PRIORITY, key for key, in order');
  ok(`the shared card badges are the customer app's own list (${app.join(', ')})`);
}
{
  // the comparison itself is sensitive: a key added to the app's list and not to the server's is caught
  const drifted = APP.replace(/const BADGE_PRIORITY = \[/, "const BADGE_PRIORITY = ['brand_new_badge', ");
  assert.notStrictEqual(drifted, APP, 'premise — the drift was planted');
  assert.notDeepStrictEqual([...V.SHARED_BADGES], appBadges(drifted), 'a key added to the app\'s list alone differs');
  assert.throws(() => assert.deepStrictEqual([...V.SHARED_BADGES], appBadges(drifted)), 'and the guard\'s own comparison refuses it');
  ok('a badge added to the customer app alone is caught');
}
{
  assert.ok(Object.isFrozen(V.SHARED_BADGES) && Object.isFrozen(V.SHARED_CHOICE_BADGES) && Object.isFrozen(V.FORMLESS_CARRY), '🔴 the vocabulary is constant');
  assert.deepStrictEqual([...V.SHARED_CHOICE_BADGES], ['recommended'], '🔴 the choice marker is «recommended», as for every restaurant');
  assert.deepStrictEqual({ ...V.FORMLESS_CARRY }, { has_photo: true, pickup_only_cats: true, weekend_only_cats: true }, '🔴 a form-less catalog carries all three optional fields');
  // every restaurant that ships a form states the same choice marker, so «Recomendada» is one rule (r2 §1)
  const table = require('./renderer-contract.generated');
  for (const [id, e] of Object.entries(table)) assert.deepStrictEqual(e.choiceBadges, [...V.SHARED_CHOICE_BADGES], `🔴 ${id}: the form-era contract and the shared vocabulary state the same choice marker`);
  ok('the choice marker and the carry set are constants, and the choice marker equals every form-era contract\'s');
}
{
  // carryOf / genericOf: a form's entry for a restaurant that ships one; the shared answer for any other id
  const table = require('./renderer-contract.generated');
  const ids = Object.keys(table);
  assert.ok(ids.length >= 1, 'premise — the generated table has entries');
  for (const id of ids) {
    assert.strictEqual(V.hasFormEntry(id), true);
    assert.deepStrictEqual(V.carryOf(id), table[id].carry, `🔴 ${id}: its carry set is its table entry's`);
    assert.deepStrictEqual(V.genericOf(id), { categoriesGeneric: table[id].categoriesGeneric, choicesGeneric: table[id].choicesGeneric });
  }
  const other = 'no_form_catalog';
  assert.ok(!ids.includes(other));
  assert.strictEqual(V.hasFormEntry(other), false);
  assert.strictEqual(V.carryOf(other), V.FORMLESS_CARRY, '🔴 a catalog with no form entry carries the shared set');
  assert.deepStrictEqual(V.genericOf(other), { categoriesGeneric: true, choicesGeneric: true }, '🔴 the customer app draws whatever a form-less catalog declares');
  for (const bad of [undefined, null, '', 7, {}]) assert.throws(() => V.carryOf(bad), /a catalog id is required/, `a missing id is refused (${String(bad)})`);
  // inherited names are not entries
  for (const proto of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) assert.strictEqual(V.hasFormEntry(proto), false, `🔴 ${proto} is not a table entry`);
  ok('carryOf / genericOf: the table entry for a form-seeded restaurant, the shared answer for any other id; inherited names are not entries');
}
{
  // a present but broken carry entry is REFUSED, never read as «form-less» (own module instance over a doctored table)
  const tablePath = require.resolve('./renderer-contract.generated');
  const vocabPath = require.resolve('./renderer-vocabulary');
  const realTable = require.cache[tablePath];
  const id = Object.keys(realTable.exports)[0];
  for (const [label, carry] of [['absent', undefined], ['null', null], ['an array', [true, false, false]], ['a missing field', { has_photo: true, pickup_only_cats: false }],
    ['an extra field', { has_photo: true, pickup_only_cats: false, weekend_only_cats: false, more: true }], ['a non-boolean', { has_photo: 1, pickup_only_cats: false, weekend_only_cats: false }]]) {
    const doctored = JSON.parse(JSON.stringify(realTable.exports));
    if (carry === undefined) delete doctored[id].carry; else doctored[id].carry = carry;
    require.cache[tablePath] = { ...realTable, exports: doctored };
    delete require.cache[vocabPath];
    try { assert.throws(() => require('./renderer-vocabulary').carryOf(id), /source_malformed: the renderer contract for .* carries no valid carry set/, `🔴 a carry entry that is ${label} is refused`); }
    finally { require.cache[tablePath] = realTable; delete require.cache[vocabPath]; }
  }
  ok('a present but malformed carry entry is refused (never silently «form-less»)');
}
console.log(`\nrenderer-vocabulary.guard: OK (${n})`);
