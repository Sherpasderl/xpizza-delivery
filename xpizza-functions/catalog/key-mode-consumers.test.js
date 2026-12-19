'use strict';
// S0 — every serving / money consumer keys by the TABLES' mode (ruling R3), and the fiscal fence refuses a non-name
// effective mode on a platform-factura restaurant (relay invariant 6). Run: node catalog/key-mode-consumers.test.js
// Each consumer is driven with the same line under the id mode, the name mode, and no mode: the id mode must pick the
// slug, the name mode the name, and NO mode is refused (B5: there is no restaurant default) — so dropping the mode at any one
// consumer is visible here, loudly.
const assert = require('assert');
const MP = require('../menu-pricing');
const { checkItemAvailability } = require('../availability-gate');
const { absentFromMenu } = require('./menu-gates');
const { groupIssues } = require('./group-intake');
const { dishQtyOf } = require('../ratings/dish-qty');
const { normalizeCartForFingerprint } = require('../quote-token');
const { lineItemKey, lineExtraKeys } = require('./extras-intake');
const { normalizeReorderItems } = require('../reorder-normalize');
const { applyRedemptionToPricing } = require('../rewards-redeem-pricing');
const { fiscalKeyModeOk } = require('../factura/eligibility');

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };
const RID = 'tb_merch_3';   // any restaurant id: only the passed mode decides the field
const SLUG = 'tb_slug', NAME = 'TB Name', XSLUG = 'tb_x', XNAME = 'TB Extra';
const line = () => ({ id: SLUG, name: NAME, qty: 1, extras: [{ id: XSLUG, name: XNAME, qty: 1 }] });
const bare = () => ({ restaurantId: RID, menu: { [SLUG]: 100, [NAME]: 200 }, extras: { [XSLUG]: 10, [XNAME]: 20 } });
const tablesFor = (mode) => (mode == null ? bare() : MP.withPair(bare(), { key_mode: mode, extras_model: 'count_once' }));   // B5: tables state their pair

(async () => {
  // availability: the 86 gate reads the node under the key the order is priced by
  {
    const db = (node) => ({ ref: () => ({ once: async () => ({ val: () => node }) }) });
    const { availKey } = require('../avail-key');
    const off = (k) => ({ [availKey(k)]: { available: false } });
    const blockedBy = async (node, mode) => (await checkItemAvailability(db(node), [line()], RID, mode)).blocked.length;
    assert.strictEqual(await blockedBy(off(SLUG), 'id'), 1, 'id mode reads the slug');
    assert.strictEqual(await blockedBy(off(SLUG), 'name'), 0);
    assert.strictEqual(await blockedBy(off(NAME), 'name'), 1, 'name mode reads the name');
    await assert.rejects(() => blockedBy(off(NAME), undefined), /key_mode_missing/, '🔴 B5: no mode is never a restaurant default — a loud throw');
    ok('availability gate keys by the passed mode');
  }
  // the menu-updating gate
  {
    const known = new Set([SLUG]);
    assert.deepStrictEqual(absentFromMenu([line()], RID, known, 'id'), [], 'CN-ABSENT id mode knows the slug');
    assert.deepStrictEqual(absentFromMenu([line()], RID, known, 'name'), [NAME]);
    assert.throws(() => absentFromMenu([line()], RID, known), /key_mode_missing/, '🔴 B5: no mode is never a restaurant default');
    ok('menu-updating gate keys by the passed mode');
  }
  // required-choice groups: a bare launcher is detected under the priced key
  {
    const gates = (k) => ({ groups: { launchers: new Set([k]), parentOf: new Map() }, known: new Set([SLUG, NAME]), knownExtras: new Set() });
    const issues = (k, mode) => groupIssues({ caps: { render: true }, gates: gates(k), items: [line()], restaurantId: RID, keyMode: mode });
    assert.ok(await issues(SLUG, 'id'), 'id mode sees the slug launcher');
    assert.strictEqual(await issues(SLUG, 'name'), null);
    await assert.rejects(() => issues(NAME, undefined), /key_mode_missing/, '🔴 B5: no mode ⇒ refused');
    ok('group intake keys by the passed mode');
  }
  // dish quantities for ratings
  {
    const ctx = (k) => ({ usableAsIdentity: true, objects: [{ kind: 'dish', legacyKey: k, canonicalId: 'cid_1' }] });
    assert.deepStrictEqual(dishQtyOf([line()], RID, ctx(SLUG), 'id'), { cid_1: 1 }, 'CN-DISHQTY id mode maps the slug');
    assert.strictEqual(dishQtyOf([line()], RID, ctx(SLUG), 'name'), null);
    assert.throws(() => dishQtyOf([line()], RID, ctx(NAME)), /key_mode_missing/, '🔴 B5: no mode ⇒ refused');
    ok('rating dish quantities key by the passed mode');
  }
  // the quote fingerprint: issue and verify both pass the tables' mode, so they agree; the mode changes what is bound
  {
    const fp = (mode) => JSON.stringify(normalizeCartForFingerprint([line()], RID, mode));
    assert.notStrictEqual(fp('id'), fp('name'), 'the fingerprint binds the priced key');
    assert.strictEqual(fp(undefined), 'null', '🔴 B5: no mode ⇒ unfingerprintable (null), never a default');
    assert.ok(fp('id').includes(SLUG) && !fp('id').includes(NAME));
    ok('quote fingerprint keys by the passed mode');
  }
  // per-product extras: item and extra keys come from the tables' own mode
  {
    assert.strictEqual(lineItemKey(line(), tablesFor('id'), RID), SLUG, 'CN-EXTRAS-ITEM');
    assert.strictEqual(lineItemKey(line(), tablesFor('name'), RID), NAME);
    assert.throws(() => lineItemKey(line(), tablesFor(null), RID), /key_mode_missing/, '🔴 B5: tables without a mode ⇒ refused');
    assert.deepStrictEqual(lineExtraKeys(line(), tablesFor('id'), RID), [XSLUG], 'CN-EXTRAS-EXTRA');
    assert.deepStrictEqual(lineExtraKeys(line(), tablesFor('name'), RID), [XNAME]);
    ok('extras eligibility keys items and extras by the tables\' mode');
  }
  // the reorder recipe's item allowlist (its extras model is the tables' own — B5)
  {
    assert.strictEqual(normalizeReorderItems([line()], RID, tablesFor('id')).length, 1);
    assert.throws(() => normalizeReorderItems([line()], RID, tablesFor(null)), /pricing_pair_missing/, '🔴 B5: tables without a pair ⇒ refused');
    assert.notStrictEqual(JSON.stringify(normalizeReorderItems([{ id: SLUG, name: 'TB Nope', qty: 1 }], RID, tablesFor('id'))), '[]', 'id mode allowlists by the slug');
    assert.strictEqual(JSON.stringify(normalizeReorderItems([{ id: SLUG, name: 'TB Nope', qty: 1 }], RID, tablesFor('name'))), '[]', 'name mode does not');
    // Codex S0 r1 #2: the recipe's EXTRAS are keyed by the same mode (cardinality is the tables' extras model, B5)
    assert.ok(JSON.stringify(normalizeReorderItems([line()], RID, tablesFor('id'))).includes(XSLUG), 'CN-REORDER-EXTRA id mode keeps the extra by its slug');
    assert.ok(JSON.stringify(normalizeReorderItems([line()], RID, tablesFor('name'))).includes(XNAME), 'name mode keeps it by its name');
    ok('reorder allowlist keys items AND extras by the tables\' mode');
  }
  // the fiscal fence — EFFECTIVE mode, at the request head and in the redeemed factura pricer
  {
    { const e = console.error; console.error = () => {}; try { assert.strictEqual(fiscalKeyModeOk('x_pizza', undefined), false, '🔴 B5: no mode ⇒ the fiscal fence refuses (no default)'); } finally { console.error = e; } }
    assert.strictEqual(fiscalKeyModeOk('x_pizza', 'name'), true);
    assert.strictEqual(fiscalKeyModeOk('x_pizza', 'id'), false);
    assert.strictEqual(fiscalKeyModeOk('la_musa', 'id'), true, 'not a platform-factura restaurant');
    assert.strictEqual(fiscalKeyModeOk('x_pizza', 'ID'), false, 'a malformed mode is refused too');
    const xt = (mode) => (mode == null ? { restaurantId: 'x_pizza', menu: { Pepperoni: 300 }, extras: {} } : MP.withPair({ restaurantId: 'x_pizza', menu: { Pepperoni: 300 }, extras: {} }, { key_mode: mode, extras_model: 'count_once' }));
    const red = { ok: true, model: 'add_free', freeItems: [{ item_id: 'Pepperoni', qty: 1 }] };
    const r = (mode) => applyRedemptionToPricing({ restaurantId: 'x_pizza', items: [{ name: 'Pepperoni', qty: 1, extras: [] }], redemption: red, totalLempiras: 300, tables: xt(mode) });
    assert.strictEqual(r('id').error, 'fiscal_key_mode_unsupported', 'the redeemed factura pricer refuses an id mode');
    assert.strictEqual(r(null).ok, false, '🔴 B5: tables without a pair ⇒ refused, never valued');
    assert.notStrictEqual(r('name').error, 'fiscal_key_mode_unsupported');
    ok('fiscal fence: effective mode at the request head and in the redeemed pricer');
  }
  console.log(`\nkey-mode-consumers: OK (${n})`);
})().catch((e) => { console.error('key-mode-consumers FAILED:', e); process.exit(1); });
