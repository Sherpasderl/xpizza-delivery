'use strict';
// PIN E — the guarded resolver against a REAL Firestore reader (emulator), not a fake.
// Run: PATH="/opt/homebrew/opt/openjdk/bin:$PATH" npm run test:pricing-cutover
//
// This is the ONLY pre-prod guard against the wrong-handle wiring: if the reader were built over the
// RTDB handle instead of Firestore, `db.collection` would throw on every call, the resolver's fail-safe
// would swallow it, and we would ship a "cutover" that never reads the catalog — while every
// fake-reader unit test stayed green. On parity the catalog and code values are EQUAL, so value
// comparison cannot tell them apart; we assert object IDENTITY (the returned table must NOT be the
// in-code singleton) plus a silent alarm sink. Those two together prove the read really happened.
require('./_emulator-required')('firestore');   // refuse if the emulator host vars are unset (would hit real infrastructure, or a foreign emulator)

const assert = require('assert');
const admin = require('firebase-admin');
const { MENU_BY_RESTAURANT, EXTRAS_BY_RESTAURANT, computeServerTotal } = require('../menu-pricing');
const { publishSeed } = require('./_publish-seed');   // B5: a restaurant is priced only from a PUBLISHED version that states its pricing pair — the flat seed states none
const { codeTables } = require('./_code-tables');     // the code tables with the code seed's own pair: the «code» side of every comparison
const { getRestaurantDocs } = require('../catalog/catalog-firestore');
const { createCatalogReader } = require('../catalog/catalog');
const { createPricingResolver } = require('../catalog/pricing-tables');

admin.initializeApp({ projectId: 'demo-xpizza' });   // FIRESTORE_EMULATOR_HOST set by emulators:exec
const firestore = admin.firestore();
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

// the two code-seeded restaurants LIVE, through the real source → candidate builder → publisher; `over` edits x_pizza dish prices as a NEW version
const seedLive = async (over = null) => { await publishSeed(firestore, 'x_pizza', over ? { prices: over } : {}); await publishSeed(firestore, 'la_musa'); };
// The REAL wiring, exactly as index.js builds it — real reader over real Firestore, fresh each time
// so the 5-min cache never masks a re-seed within this test.
const build = () => {
  const alarms = [];
  const resolver = createPricingResolver({
    reader: createCatalogReader({ getRestaurantDocs: (rid) => getRestaurantDocs(firestore, rid) }),
    // 2c: no codeFor — the catalog is authoritative; a read failure falls to the ladder.
    ladder: { recordActive() {}, recordGood() {}, snapshotFor: async (rid) => { throw new Error(`snapshot_fallback_unavailable: ${rid}`); } },
    alarm: (kind, detail) => { alarms.push([kind, detail]); },
  });
  return { resolver, alarms };
};

(async () => {
  await seedLive();

  // (1) PIN E — parity holds → the CATALOG is the source. Identity, not just value, proves the read.
  for (const rid of ['x_pizza', 'la_musa']) {
    const { resolver, alarms } = build();
    const t = await resolver.getPricingTables(rid);
    assert.deepStrictEqual(t.menu, MENU_BY_RESTAURANT[rid], `${rid} catalog menu == code menu (values)`);
    assert.deepStrictEqual(t.extras, EXTRAS_BY_RESTAURANT[rid], `${rid} catalog extras == code extras (values)`);
    assert.notStrictEqual(t.menu, MENU_BY_RESTAURANT[rid], `${rid}: returned menu must be the FIRESTORE-read object, not the in-code singleton`);
    assert.notStrictEqual(t.extras, EXTRAS_BY_RESTAURANT[rid], `${rid}: returned extras must be the FIRESTORE-read object`);
    assert.strictEqual(t.restaurantId, rid, 'restaurant-TAGGED');
    assert.deepStrictEqual(alarms, [], `${rid}: NO alarm — a misconfigured reader would have fired catalog_read_failed here`);
    ok(`PIN E ${rid}: real Firestore reader → CATALOG tables (identity-proven), values byte-identical, zero alarms`);
  }

  // (2) End-to-end money proof through the REAL read: an order priced from the catalog == from code.
  for (const [rid, items] of [['x_pizza', [{ name: Object.keys(MENU_BY_RESTAURANT.x_pizza)[0], qty: 3 }]],
                              ['la_musa', [{ id: Object.keys(MENU_BY_RESTAURANT.la_musa)[0], qty: 2, extras: [{ id: 'rice_white', qty: 1 }] }]]]) {
    const { resolver } = build();
    const t = await resolver.getPricingTables(rid);
    assert.deepStrictEqual(computeServerTotal(items, rid, t), computeServerTotal(items, rid, codeTables(rid)), `${rid} order total: catalog-read == code`);
    ok(`money proof ${rid}: a real order priced off the FIRESTORE-read catalog equals the code total`);
  }

  // (3) 2c THE FLIP — a diverged catalog price is now SERVED, all the way through to the charge.
  //     Deliberately the INVERSE of the pre-flip assertion: refusing a divergence would suppress the
  //     very portal edit this program exists to enable.
  const firstKey = Object.keys(MENU_BY_RESTAURANT.x_pizza)[0];
  await seedLive({ [firstKey]: 99999 });
  {
    const { resolver, alarms } = build();
    const t = await resolver.getPricingTables('x_pizza');
    assert.strictEqual(t.menu[firstKey], 99999, 'the CATALOG price serves — the edit takes effect');
    assert.notStrictEqual(t.menu[firstKey], MENU_BY_RESTAURANT.x_pizza[firstKey], 'and it is NOT the retired code price');
    assert.deepStrictEqual(alarms, [], 'NO parity alarm — divergence is now expected, not an incident');
    const priced = computeServerTotal([{ name: firstKey, qty: 1 }], 'x_pizza', t);
    assert.strictEqual(priced.total, 99999, 'and the customer is CHARGED the catalog price — end to end');
    ok('2c FLIP: a diverged catalog price is served AND charged (pre-flip this fell back to code + alarmed)');
  }

  // (4) Catalog outage / unseeded restaurant → CODE tables + catalog_read_failed (fail-safe).
  {
    const { resolver, alarms } = build();
    // 2c: an unreadable catalog falls to the LADDER. With a cold ladder that is fail-closed — the
    // resolver throws and the caller returns a typed 503 rather than pricing from a retired table.
    // Pre-flip this served the in-code tables; there is deliberately no code net any more.
    await assert.rejects(() => resolver.getPricingTables('never_seeded'), /snapshot_fallback_unavailable/,
      'an unreadable catalog + a cold ladder → FAIL CLOSED (the order is rejected, never mispriced)');
    assert.strictEqual(alarms[0][0], 'catalog_read_failed');
    assert.ok(/restaurant_not_found/.test(alarms[0][1].error), 'the reader throw still reaches the alarm detail');
    ok('2c: an unreadable catalog + cold ladder → fail-closed (no code net; the caller rejects)');
  }

  // (5) 1b-1b PIN E — the REDEMPTION cluster on the real Firestore-read catalog. Same discriminator:
  //     on parity the values match either way, so we prove the tables were consulted with a sentinel and
  //     prove the fiscal output is byte-identical to the code-fed path.
  await seedLive();
  {
    const { computeRedemption } = require('../rewards-redeem');
    const { applyRedemptionToPricing } = require('../rewards-redeem-pricing');
    const { resolver } = build();
    const t = await resolver.getPricingTables('x_pizza');
    const paid = [{ name: 'Ham', qty: 1 }];
    const XKEY = 'Margherita';
    const redeem = { type: 'free_pizza_choice', item_id: XKEY };
    const rCat = computeRedemption({ redeem, items: paid, restaurantId: 'x_pizza', tables: t });
    const rCode = computeRedemption({ redeem, items: paid, restaurantId: 'x_pizza', tables: codeTables('x_pizza') });
    assert.deepStrictEqual(rCat, rCode, 'redemption computed off the FIRESTORE-read catalog == code');
    assert.notStrictEqual(t.menu, MENU_BY_RESTAURANT.x_pizza, 'and the tables really came from Firestore');
    const total = MENU_BY_RESTAURANT.x_pizza.Ham;
    const pCat = applyRedemptionToPricing({ items: paid, restaurantId: 'x_pizza', redemption: rCat, totalLempiras: total, tables: t });
    const pCode = applyRedemptionToPricing({ items: paid, restaurantId: 'x_pizza', redemption: rCode, totalLempiras: total, tables: codeTables('x_pizza') });
    // S1d (PLAN r6 §2.5): factura lines read off a VERSIONED catalog also STORE the key and the pricing version (additive). The value
    // is compared with those two provenance fields projected away; the fields themselves are asserted, never ignored.
    const S1D = (v) => JSON.parse(JSON.stringify(v, (k, x) => (k === 'item_key' || k === 'menu_version_id' ? undefined : x)));
    assert.deepStrictEqual(S1D(pCat), S1D(pCode), 'redeemed FACTURA value (factura_items + desc_rebaja) byte-identical off the real catalog');
    assert.ok(pCat.factura_items.every((l) => typeof l.item_key === 'string' && l.item_key && Object.prototype.hasOwnProperty.call(l, 'menu_version_id')), 'S1d: every catalog-priced factura line stores its item_key and menu_version_id');
    ok(`PIN E 1b-1b: redemption + redeemed factura off the REAL catalog == code (rebaja ${pCat.desc_rebaja_cents})`);
  }
  // (6) 1b-1b falsifiable — a diverged catalog price → the resolver serves CODE, so redemption prices on
  //     CODE too. The whole cluster moves together; there is no split-brain even under divergence.
  {
    const XKEY = 'Margherita';
    await seedLive({ [XKEY]: 88888 });
    const { computeRedemption } = require('../rewards-redeem');
    const { resolver, alarms } = build();
    const t = await resolver.getPricingTables('x_pizza');
    const r = computeRedemption({ redeem: { type: 'free_pizza_choice', item_id: XKEY }, items: [{ name: 'Ham', qty: 1 }], restaurantId: 'x_pizza', tables: t });
    assert.strictEqual(r.freeItems[0].price_cents, 88888 * 100, 'the redemption values on the CATALOG price');
    assert.deepStrictEqual(alarms, [], 'no parity alarm post-flip');
    ok('2c FLIP: a diverged catalog → the redemption values on the CATALOG price (still no split-brain: one source)');
  }

  // (7) 1b-2 PIN E — the NON-redeem X. Pizza FACTURA off the real Firestore-read catalog. The factura is
  //     a Void-only SAR document, so this is the strictest byte-identity claim in the migration.
  await seedLive();
  {
    const { pricedLineItems } = require('../factura/pricing');
    const { resolvePriceTables } = require('../menu-pricing');
    const { resolver, alarms } = build();
    const t = await resolver.getPricingTables('x_pizza');
    assert.notStrictEqual(t.menu, MENU_BY_RESTAURANT.x_pizza, 'the tables really came from Firestore');
    const cart = [{ name: 'Margherita', qty: 2, extras: [{ name: 'Mozzarella' }] }, { name: 'Ham', qty: 1 }];
    const { menu, extraPrices } = resolvePriceTables('x_pizza', t);
    const cat = pricedLineItems(cart, menu, extraPrices);
    const code = pricedLineItems(cart, MENU_BY_RESTAURANT.x_pizza, EXTRAS_BY_RESTAURANT.x_pizza);
    assert.strictEqual(cat.error, null);
    assert.deepStrictEqual(cat, code, 'non-redeem factura lines byte-identical off the REAL catalog');
    assert.deepStrictEqual(alarms, [], 'no alarm on parity');
    ok(`PIN E 1b-2: non-redeem X. Pizza factura off the REAL catalog == code (${cat.items.length} lines, ${cat.items[0].line_gross_cents} cents on line 1)`);
  }
  // (8) 1b-2 falsifiable — a diverged catalog price → the resolver serves CODE, so the SAR document
  //     carries the CODE value. A factura can never assert a diverged price.
  {
    const { pricedLineItems } = require('../factura/pricing');
    const { resolvePriceTables } = require('../menu-pricing');
    await seedLive({ Margherita: 55555 });
    const { resolver, alarms } = build();
    const t = await resolver.getPricingTables('x_pizza');
    const { menu, extraPrices } = resolvePriceTables('x_pizza', t);
    const r = pricedLineItems([{ name: 'Margherita', qty: 1 }], menu, extraPrices);
    assert.strictEqual(r.items[0].line_gross_cents, 55555 * 100, 'the SAR document carries the CATALOG value — the fiscal doc follows the authoritative source');
    assert.deepStrictEqual(alarms, [], 'no parity alarm post-flip');
    ok('2c FLIP: a diverged catalog → the factura asserts the CATALOG value (fiscal follows the authoritative source)');
  }

  await seedLive();   // restore
  console.log(`pricing-cutover(emulator): OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error('PIN E FAILED:', e && e.message); process.exit(1); });
