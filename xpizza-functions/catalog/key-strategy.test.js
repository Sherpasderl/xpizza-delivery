'use strict';
// S0 — key mode as per-restaurant DATA (PLAN-portal-item-edit r6 S0; RELAY-key-strategy-config).
// Run: node catalog/key-strategy.test.js
//   B5 commit B: there is NO restaurant default any more. The key mode is stated by the caller (the version's own), for every restaurant.
//   1. Every item-key accessor is driven by the stated mode alone, for every restaurant id — a config-only third restaurant keys
//      by id with no code change; with NO mode it refuses loudly (key_mode_missing), never a guess.
//   2. A present-but-malformed mode is refused.
//   3. The server stamp still wins over the raw field, under either mode.
//   4. The fiscal fence judges the stated mode: name passes on a platform-factura restaurant; id — and no mode — refuse.
const assert = require('assert');
const MP = require('../menu-pricing');
const FMS = require('./form-menu-source');
const { rawLegacyKey } = require('./identity-grace');
const { assertFiscalKeyMode } = require('../factura/eligibility');

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };
const RIDS = ['x_pizza', 'la_musa', 'tb_merch_3', '', undefined, null];
const probe = () => ({ id: 'tb_slug', name: 'TB Name' });

assert.strictEqual(MP.defaultKeyMode, undefined, '🔴 KS-NO-DEFAULT: the restaurant default is deleted');
for (const m of [undefined, null]) assert.throws(() => MP.effectiveKeyMode(m), /key_mode_missing/, 'KS-NO-DEFAULT effectiveKeyMode');
assert.deepStrictEqual([MP.effectiveKeyMode('id'), MP.effectiveKeyMode('name')], ['id', 'name']);
ok('there is no default key mode: a stated mode is returned, an absent one is refused');

const ACCESSORS = [
  ['itemPricingKey', (o, rid, m) => MP.itemPricingKey(o, rid, m)],
  ['extraPricingKey', (o, rid, m) => MP.extraPricingKey(o, rid, m)],
  ['pricingKeyOf', (o, rid, m) => FMS.pricingKeyOf(rid, o, m)],
  ['extrasKeyOf', (o, rid, m) => FMS.extrasKeyOf(rid, o, m)],
  ['rawLegacyKey', (o, rid, m) => rawLegacyKey(rid, o, m)],
];
for (const [name, f] of ACCESSORS) {
  for (const rid of RIDS) {
    assert.throws(() => f(probe(), rid), /key_mode_missing/, `🔴 ${name}(${rid}) with the mode absent is refused — never a restaurant default`);
    assert.throws(() => f(probe(), rid, undefined), /key_mode_missing/, `${name}(${rid}, undefined)`);
    assert.throws(() => f(probe(), rid, null), /key_mode_missing/, `${name}(${rid}, null)`);
    assert.strictEqual(f(probe(), rid, 'id'), 'tb_slug', `${name}(${rid}, 'id')`);
    assert.strictEqual(f(probe(), rid, 'name'), 'TB Name', `${name}(${rid}, 'name')`);
  }
  for (const bad of ['ID', 'Name', '', 0, 1, true, {}, ['id'], 'slug']) {
    assert.throws(() => f(probe(), 'x_pizza', bad), /key_mode_invalid/, `${name}: a malformed mode ${JSON.stringify(bad)} is refused`);
  }
  ok(`${name}: the stated mode alone decides on every rid; an absent mode is refused; a malformed mode is refused`);
}
assert.deepStrictEqual([MP.availIdentityField('id'), MP.availIdentityField('name')], ['id', 'name']);
assert.throws(() => MP.availIdentityField(undefined), /key_mode_missing/);
assert.throws(() => MP.availIdentityField('ID'), /key_mode_invalid/);
ok('availIdentityField: the stated mode is the field; absent and malformed refused');

// null-safety exactly as before: extras accessors and the raw copy tolerate a missing node; pricingKeyOf never did.
for (const m of ['id', 'name']) {
  assert.strictEqual(MP.extraPricingKey(null, 'la_musa', m), null);
  assert.strictEqual(FMS.extrasKeyOf('x_pizza', undefined, m), undefined);
  assert.strictEqual(rawLegacyKey('la_musa', null, m), null);
  assert.throws(() => FMS.pricingKeyOf('x_pizza', null, m), TypeError);
}
ok('null handling of each accessor is unchanged under every mode');

{
  const stamped = { id: 'tb_slug', name: 'TB Name', [MP.PRICING_KEY_STAMP]: 'tb_stamped' };
  for (const m of ['id', 'name']) assert.strictEqual(MP.itemPricingKey(stamped, 'x_pizza', m), 'tb_stamped');
  for (const m of ['id', 'name']) assert.strictEqual(rawLegacyKey('x_pizza', stamped, m), probe()[m], 'the raw copy never sees the stamp');
  ok('the server stamp still wins in itemPricingKey under every mode; the raw copy stays stamp-blind');
}

{
  // R4 — the raw copy is pinned to the money accessor under BOTH modes, and the grace walk keys by the mode
  const { occurrences } = require('./identity-grace');
  for (const rid of ['x_pizza', 'la_musa', 'tb_merch_3']) for (const m of ['id', 'name']) {
    assert.strictEqual(rawLegacyKey(rid, probe(), m), MP.itemPricingKey(probe(), rid, m), `pin ${rid}/${m}`);
  }
  const items = [{ id: 'tb_slug', name: 'TB Name', dish_id: 'd1', extras: [{ id: 'tb_x', name: 'TB X', extra_id: 'e1' }] }];
  assert.deepStrictEqual(occurrences('tb_merch_3', items, 'id').map((o) => o.raw), ['tb_slug', 'tb_x'], 'KS-GRACE the walk keys by the mode');
  assert.throws(() => occurrences('tb_merch_3', items), /key_mode_missing/, '🔴 no mode ⇒ refused');
  ok('rawLegacyKey is pinned to itemPricingKey under both modes; the grace walk keys by the mode');
}

assert.throws(() => assertFiscalKeyMode('x_pizza', undefined), /key_mode_missing/, '🔴 KS-FENCE no mode on a platform-factura restaurant is refused (no default)');
assert.doesNotThrow(() => assertFiscalKeyMode('x_pizza', 'name'));
assert.throws(() => assertFiscalKeyMode('x_pizza', 'id'), /fiscal_key_mode_unsupported/, 'KS-FENCE an id mode on a platform-factura restaurant is refused');
assert.throws(() => assertFiscalKeyMode('x_pizza', 'ID'), /key_mode_invalid/);
for (const m of ['id', 'name']) assert.doesNotThrow(() => assertFiscalKeyMode('la_musa', m), 'not a platform-factura restaurant');
assert.throws(() => assertFiscalKeyMode('la_musa', undefined), /key_mode_missing/, '🔴 no mode is refused for every restaurant, platform factura or not');
assert.doesNotThrow(() => assertFiscalKeyMode('tb_merch_3', 'id'));
ok('fiscal fence: the stated mode — name passes on x_pizza; id and no mode refuse on a platform-factura restaurant; others untouched');

console.log(`\nkey-strategy: OK (${n})`);
