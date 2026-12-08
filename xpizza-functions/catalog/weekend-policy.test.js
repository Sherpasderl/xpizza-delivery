'use strict';
// B5 (PLAN r5 §1, r6 §2, r7 §2) — the weekend policy's two forms and the ONE module that converts them:
//   SOURCE     structure.weekend_policy = { authored: true }            — a statement only; the list stays in weekend_only_cats
//   PUBLISHED  weekend_policy = { authored: true, keys: [...] }          — version, snapshot and mirror
// «Authored» comes only from the source statement; an ABSENT weekend_only_cats means «none» (La Musa).
// Run: node catalog/weekend-policy.test.js
const assert = require('assert');
const WP = require('./weekend-policy');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const never = () => { throw new Error('the keys must not be derived here'); };

// ── toPublished ──
assert.strictEqual(WP.toPublished({ categories: [] }, never), undefined, '🔴 POLICY-NO-STATEMENT: no statement in the source ⇒ no wrapper is published');
assert.deepStrictEqual(WP.toPublished({ weekend_policy: { authored: true } }, never), { authored: true, keys: [] }, '🔴 POLICY-ABSENT-IS-NONE: a stated policy with NO weekend_only_cats publishes an authored EMPTY list (the keys are not even derived)');
assert.deepStrictEqual(WP.toPublished({ weekend_policy: { authored: true }, weekend_only_cats: [] }, () => new Set()), { authored: true, keys: [] });
assert.deepStrictEqual(WP.toPublished({ weekend_policy: { authored: true }, weekend_only_cats: ['c1'] }, () => new Set(['b', 'a', 'b'])), { authored: true, keys: ['a', 'b'] }, '🔴 POLICY-KEYS: the keys are the derived set, deduplicated and ordered');
assert.deepStrictEqual(WP.toPublished({ weekend_policy: { authored: true }, weekend_only_cats: ['c1'] }, () => ['z', 'y']), { authored: true, keys: ['y', 'z'] }, 'an array of keys works as a set does');
ok('toPublished: no statement ⇒ nothing; stated + absent list ⇒ authored, empty; stated + list ⇒ the derived keys');

for (const [bad, label] of [[{ authored: false }, 'authored:false'], [{ authored: true, keys: ['a'] }, 'keys in the source'], [{}, 'empty'], [true, 'a boolean'], [{ authored: 'true' }, 'a string'], [[], 'an array'], [null, 'null']]) {
  assert.throws(() => WP.toPublished({ weekend_policy: bad, weekend_only_cats: ['c'] }, () => new Set(['a'])), /weekend_policy_invalid/, `🔴 POLICY-SOURCE-SHAPE: ${label} is not the source statement`);
}
assert.throws(() => WP.toPublished({ weekend_policy: { authored: true }, weekend_only_cats: 'c1' }, never), /weekend_only_cats_invalid/, '🔴 POLICY-CATS: a list that is not a list is refused, never read as «none»');
assert.throws(() => WP.toPublished({ weekend_policy: { authored: true }, weekend_only_cats: ['c'] }, () => new Set(['a', ''])), /weekend_policy_keys_invalid/);
assert.throws(() => WP.toPublished({ weekend_policy: { authored: true }, weekend_only_cats: ['c'] }, () => null), /weekend_policy_keys_invalid/);
ok('toPublished refuses any source statement other than exactly { authored: true }, a malformed list, and malformed keys');

// ── toSource (reset-to-published): the statement, never the keys ──
assert.deepStrictEqual(WP.toSource({ authored: true, keys: ['a', 'b'] }), { authored: true }, '🔴 POLICY-TO-SOURCE: the published keys never reach the source');
assert.deepStrictEqual(WP.toSource({ authored: true, keys: [] }), { authored: true });
assert.deepStrictEqual(WP.toSource({ authored: true }), { authored: true }, 'the database drops an empty list: the wrapper alone is still the policy');
assert.strictEqual(WP.toSource(undefined), undefined, 'a version published before the migration has none');
assert.strictEqual(WP.toSource(null), undefined);
for (const bad of [{ authored: false, keys: [] }, { keys: ['a'] }, { authored: true, keys: 'a' }, { authored: true, keys: [1] }, 'x', []]) assert.throws(() => WP.toSource(bad), /weekend_policy_invalid/, '🔴 POLICY-TO-SOURCE: a malformed published policy is refused');
ok('toSource: { authored, keys } ⇒ { authored: true }; absent ⇒ absent; malformed refused');

// round trip: publish → reset → publish gives the same wrapper
const st = { weekend_policy: { authored: true }, weekend_only_cats: ['c1'] }; const keys = () => new Set(['k2', 'k1']);
const pub1 = WP.toPublished(st, keys);
assert.deepStrictEqual(WP.toPublished({ ...st, weekend_policy: WP.toSource(pub1) }, keys), pub1, '🔴 POLICY-ROUND-TRIP');
ok('publish → toSource → publish is the same wrapper');

// ── readPublished: what a reader may conclude. Unknown is NEVER an empty set. ──
const rp = WP.readPublished;
assert.strictEqual(rp(undefined), null, '🔴 POLICY-UNKNOWN: no wrapper ⇒ unknown (null), never «no restriction»');
assert.strictEqual(rp(null), null);
for (const bad of [{ authored: false }, { keys: ['a'] }, { authored: true, keys: 'a' }, { authored: true, keys: [''] }, { authored: true, keys: [null] }, [], 'x', 1]) assert.strictEqual(rp(bad), null, '🔴 POLICY-UNKNOWN: a malformed wrapper is unknown, never open');
{ const r = rp({ authored: true }); assert.ok(r && r.known === true && r.keys instanceof Set && r.keys.size === 0, '🔴 POLICY-EMPTY-KNOWN: the wrapper without keys (as the database stores an empty list) is a KNOWN empty policy'); }
{ const r = rp({ authored: true, keys: [] }); assert.ok(r && r.known === true && r.keys.size === 0); }
{ const r = rp({ authored: true, keys: ['a', 'b'] }); assert.deepStrictEqual([r.known, [...r.keys]], [true, ['a', 'b']]); }
ok('readPublished: known { keys:Set } for a well-formed wrapper (empty included); null — unknown — for anything else');

// ── the statement is server-owned on the draft write paths (as key_mode is) ──
const SO = WP.serverOwnedStatement;
const S = { authored: true };
assert.deepStrictEqual(SO({ categories: [] }, { weekend_policy: S }), { ok: true, weekend_policy: S }, '🔴 STATEMENT-OWNED: a draft loaded before the migration keeps the stored statement');
assert.deepStrictEqual(SO({ weekend_policy: { authored: true } }, { weekend_policy: S }), { ok: true, weekend_policy: S });
assert.deepStrictEqual(SO({}, {}), { ok: true, weekend_policy: undefined });
assert.deepStrictEqual(SO(undefined, undefined), { ok: true, weekend_policy: undefined });
for (const [draft, stored, label] of [
  [{ weekend_policy: { authored: false } }, { weekend_policy: S }, 'authored:false'],
  [{ weekend_policy: { authored: true, keys: ['a'] } }, { weekend_policy: S }, 'keys added to the statement'],
  [{ weekend_policy: { authored: true } }, {}, 'a statement added where none is stored'],
  [{ weekend_policy: null }, { weekend_policy: S }, 'an explicit null (a removal)'],
  [{ weekend_policy: {} }, { weekend_policy: S }, 'an empty object'],
]) assert.deepStrictEqual(SO(draft, stored), { ok: false, error: 'weekend_policy_server_owned' }, `🔴 STATEMENT-OWNED: ${label} is refused`);
assert.deepStrictEqual(WP.withServerStatement({ a: 1, weekend_policy: { x: 1 } }, undefined), { a: 1 });
assert.deepStrictEqual(WP.withServerStatement({ a: 1 }, S), { a: 1, weekend_policy: { authored: true } });
ok('the statement on a draft: absent or echoed keeps the stored one; a change, an addition or a removal is refused');

assert.ok(!/la_musa|x_pizza|restaurantId|\brid\b/.test(require('fs').readFileSync(require.resolve('./weekend-policy'), 'utf8')), '🔴 POLICY-NO-RID: the module names no restaurant');
ok('the module takes no restaurant id and names none');
console.log(`\nweekend-policy: OK (${n})`);
