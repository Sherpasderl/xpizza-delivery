'use strict';
// B5 (PLAN-5f-B5-pricing-keying r0 §1.2, r1 §2, r5 §3) — THE ONE resolution of a restaurant's pricing pair
// (key_mode + extras_model): the version when it states both, else the profile, else MISSING. Never a default,
// never a restaurant id.  Run: node catalog/pricing-meta.test.js
const assert = require('assert');
const PM = require('./pricing-meta');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

// ── the pair's domain: qty requires id; count_once goes with either ──
assert.deepStrictEqual(['id|qty', 'id|count_once', 'name|count_once', 'name|qty'].map((p) => PM.validPair(...p.split('|'))), [true, true, true, false], '🔴 PAIR-DOMAIN: qty is valid only with id');
for (const [m, x] of [['slug', 'qty'], ['id', 'each'], [undefined, 'qty'], ['id', undefined], [null, null], ['ID', 'qty'], [1, 'qty']]) assert.strictEqual(PM.validPair(m, x), false, `🔴 PAIR-DOMAIN: ${String(m)} + ${String(x)} is not a pair`);
ok('the pair: id+qty, id+count_once, name+count_once; name+qty and anything out of domain refused');

// ── resolution ──
const prof = (m, x) => ({ ...(m === undefined ? {} : { pricing_key_mode: m }), ...(x === undefined ? {} : { pricing_extras_model: x }) });
const rec = (m, x) => ({ ...(m === undefined ? {} : { key_mode: m }), ...(x === undefined ? {} : { extras_model: x }) });
const R = (record, profile) => PM.resolvePricingMeta({ record, profile });

assert.deepStrictEqual(R(rec('id', 'qty'), prof('name', 'count_once')), { key_mode: 'id', extras_model: 'qty', source: 'version' }, '🔴 META-VERSION-WINS: a version that states the pair never reads the profile');
assert.deepStrictEqual(R(rec('id', 'count_once'), null), { key_mode: 'id', extras_model: 'count_once', source: 'version' }, '🔴 META-VERSION-WINS: no profile needed');
assert.deepStrictEqual(R(rec('name', 'count_once'), prof()), { key_mode: 'name', extras_model: 'count_once', source: 'version' });
ok('a version stating both fields resolves by itself (a profile handed in is ignored, even when it disagrees)');

const miss = (record, profile, why, label) => assert.deepStrictEqual(R(record, profile), { missing: true, why }, `🔴 META-MISSING ${label}`);
// NO PROFILE FALLBACK (advisor 12-07 on Codex #738 P1-1): a populated, valid profile never supplies a pair
miss(rec(), prof('name', 'count_once'), 'no_pair', '🔴 META-NO-PROFILE: a field-less version has no pair, whatever the profile states');
miss(null, prof('id', 'qty'), 'no_pair', '🔴 META-NO-PROFILE: no version record at all (flat layout)');
miss(rec('id'), prof('id', 'qty'), 'no_pair', '🔴 META-NO-PROFILE: a key_mode-only version (S0) has no pair');
miss(rec(), prof(), 'no_pair', 'neither states it');
miss(null, undefined, 'no_pair', 'nothing at all');
miss(rec('slug', 'qty'), prof('id', 'qty'), 'version_invalid', 'a version with an out-of-domain mode');
miss(rec('name', 'qty'), prof('id', 'qty'), 'version_invalid', 'a version pair out of domain');
miss(rec(undefined, 'qty'), prof('id', 'qty'), 'version_invalid', 'a version with the model alone');
miss(rec('slug'), prof('id', 'qty'), 'version_invalid', 'a version with a bad mode alone');
assert.ok(!/profile\b(?!\s*fallback)/.test(require('fs').readFileSync(require.resolve('./pricing-meta'), 'utf8').replace(/\/\/[^\n]*/g, '')), '🔴 META-NO-PROFILE: the module\'s code reads no profile');
ok('MISSING, with its reason, whenever the version does not state a valid pair — never a default, never the profile');

// the result is never derived from a restaurant: the API takes none
assert.strictEqual(PM.resolvePricingMeta.length, 1, '🔴 META-NO-RID: the resolution takes ONE argument ({ record })');
assert.ok(!/la_musa|x_pizza|restaurantId|\brid\b/.test(require('fs').readFileSync(require.resolve('./pricing-meta'), 'utf8')), '🔴 META-NO-RID: the module names no restaurant');
ok('the module takes no restaurant id and names none');

// ── the SOURCE's shapes during commit A (transitional): none · key_mode alone (what the seed builds) · the pair ──
assert.deepStrictEqual(PM.sourceShape({}), { ok: true, shape: 'none' });
assert.deepStrictEqual(PM.sourceShape({ key_mode: 'name' }), { ok: true, shape: 'key_mode_only' }, '🔴 SHAPE-LEGACY: the seeded shape (key_mode, no extras_model) is valid');
assert.deepStrictEqual(PM.sourceShape({ key_mode: 'id', extras_model: 'qty' }), { ok: true, shape: 'pair' });
assert.deepStrictEqual(PM.sourceShape({ key_mode: 'id', extras_model: 'count_once' }), { ok: true, shape: 'pair' });
assert.deepStrictEqual(PM.sourceShape({ extras_model: 'qty' }), { ok: false, error: 'extras_model_without_key_mode' }, '🔴 SHAPE-MODEL-ALONE: the model without a mode is refused');
assert.deepStrictEqual(PM.sourceShape({ key_mode: 'name', extras_model: 'qty' }), { ok: false, error: 'pricing_pair_invalid' }, '🔴 SHAPE-COUPLING: qty with name is refused');
assert.deepStrictEqual(PM.sourceShape({ key_mode: 'slug' }), { ok: false, error: 'key_mode_invalid' });
assert.deepStrictEqual(PM.sourceShape({ key_mode: 'id', extras_model: 'each' }), { ok: false, error: 'pricing_pair_invalid' });
assert.deepStrictEqual(PM.sourceShape({ key_mode: null, extras_model: null }), { ok: true, shape: 'none' }, 'null is absence, as for key_mode today');
ok('the three transitional source shapes are accepted; the model alone, a bad mode and an invalid pair are refused');

// strict (commit B, NEW publications): only the pair
assert.deepStrictEqual(PM.sourceShape({ key_mode: 'id', extras_model: 'qty' }, { strict: true }), { ok: true, shape: 'pair' });
for (const s of [{}, { key_mode: 'name' }]) assert.deepStrictEqual(PM.sourceShape(s, { strict: true }), { ok: false, error: 'pricing_pair_required' }, '🔴 SHAPE-STRICT: a new publication must state the pair');
ok('strict: only the pair');

// ── extras_model is server-owned on the draft write paths, exactly like key_mode (catalog/key-mode.js) ──
const SO = PM.serverOwnedExtrasModel;
assert.deepStrictEqual(SO({}, { extras_model: 'qty' }), { ok: true, extras_model: 'qty' }, '🔴 MODEL-OWNED: a draft that never saw the field keeps the stored value');
assert.deepStrictEqual(SO({ extras_model: null }, { extras_model: 'qty' }), { ok: true, extras_model: 'qty' });
assert.deepStrictEqual(SO({ extras_model: 'qty' }, { extras_model: 'qty' }), { ok: true, extras_model: 'qty' });
assert.deepStrictEqual(SO({ extras_model: 'count_once' }, { extras_model: 'qty' }), { ok: false, error: 'extras_model_server_owned' }, '🔴 MODEL-OWNED: a draft cannot change it');
assert.deepStrictEqual(SO({ extras_model: 'qty' }, {}), { ok: false, error: 'extras_model_server_owned' }, '🔴 MODEL-OWNED: a draft cannot add it where none is stored');
assert.deepStrictEqual(SO({}, {}), { ok: true, extras_model: undefined });
assert.deepStrictEqual(PM.withServerExtrasModel({ a: 1, extras_model: 'x' }, undefined), { a: 1 });
assert.deepStrictEqual(PM.withServerExtrasModel({ a: 1 }, 'qty'), { a: 1, extras_model: 'qty' });
ok('extras_model on a draft: echoed or absent keeps the stored value; a change or an addition is refused');

console.log(`\npricing-meta: OK (${n})`);
