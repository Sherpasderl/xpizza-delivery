'use strict';
// Phase 1b-1b — the redemption cluster prices from the guarded catalog tables, WHOLESALE.
// Run: node rewards-catalog-cutover.test.js
//
// Every assertion here answers one of two questions: (a) does the catalog-fed path produce BYTE-IDENTICAL
// output to the code-fed path (the money/fiscal invariant), and (b) are the tables ACTUALLY CONSULTED at
// each cut site (non-vacuity — a comparison of catalog-vs-code passes trivially if `tables` is ignored).
const assert = require('assert');
const { MENU_BY_RESTAURANT, EXTRAS_BY_RESTAURANT } = require('./menu-pricing');
const { computeRedemption, laMusaPriceCents } = require('./rewards-redeem');
const { isLaMusaEligible, isRedeemEligible, eligibleKeys } = require('./rewards-redeem-config');
const { applyRedemptionToPricing } = require('./rewards-redeem-pricing');
const { requireTables } = require('./catalog/pricing-tables');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

const { seedPair, codeTables } = require('./test/_code-tables');   // B5: tables state their pair; «code-fed» = the code seed's tables
const T = (rid, over = {}) => seedPair({
  restaurantId: rid,
  menu: { ...MENU_BY_RESTAURANT[rid], ...(over.menu || {}) },
  extras: { ...EXTRAS_BY_RESTAURANT[rid], ...(over.extras || {}) },
});
const XP = T('x_pizza'), LM = T('la_musa');
const XKEY = Object.keys(MENU_BY_RESTAURANT.x_pizza).find((k) => isRedeemEligible('x_pizza', k, codeTables('x_pizza')));
const LKEY = Object.keys(MENU_BY_RESTAURANT.la_musa).find((k) => isLaMusaEligible(k, codeTables('la_musa')));
const paidX = [{ name: 'Ham', qty: 1 }];
const redeemX = { type: 'free_pizza_choice', item_id: XKEY };
const redeemL = { type: 'points_ala_carte', items: [{ id: LKEY, qty: 2 }] };

// ── 1. PARITY: catalog-fed == code-fed, byte-identical, every cut site ──────────────────────────
{
  const a = computeRedemption({ redeem: redeemX, items: paidX, restaurantId: 'x_pizza', tables: XP });
  const b = computeRedemption({ redeem: redeemX, items: paidX, restaurantId: 'x_pizza', tables: codeTables('x_pizza') });
  assert.deepStrictEqual(a, b); ok('parity: computeRedemption x_pizza — catalog-fed == code-fed');
}
{
  const items = [{ id: LKEY, qty: 1 }];
  const a = computeRedemption({ redeem: redeemL, items, restaurantId: 'la_musa', tables: LM });
  const b = computeRedemption({ redeem: redeemL, items, restaurantId: 'la_musa', tables: codeTables('la_musa') });
  assert.deepStrictEqual(a, b); ok('parity: computeRedemption la_musa (multiset, cost_pts) — catalog-fed == code-fed');
}
assert.strictEqual(laMusaPriceCents(LKEY, LM), laMusaPriceCents(LKEY, codeTables('la_musa'))); ok('parity: laMusaPriceCents');
assert.strictEqual(isLaMusaEligible(LKEY, LM), isLaMusaEligible(LKEY, codeTables('la_musa'))); ok('parity: isLaMusaEligible membership');
assert.deepStrictEqual(eligibleKeys('la_musa', LM), eligibleKeys('la_musa', codeTables('la_musa'))); ok('parity: eligibleKeys');

// ── 2. FISCAL PARITY (owner-approved cut): the REDEEMED X. Pizza factura value is byte-identical ──
{
  const redemption = computeRedemption({ redeem: redeemX, items: paidX, restaurantId: 'x_pizza', tables: XP });
  const total = MENU_BY_RESTAURANT.x_pizza.Ham;
  const cat = applyRedemptionToPricing({ items: paidX, restaurantId: 'x_pizza', redemption, totalLempiras: total, tables: XP });
  const code = applyRedemptionToPricing({ items: paidX, restaurantId: 'x_pizza', redemption, totalLempiras: total, tables: codeTables('x_pizza') });
  assert.strictEqual(cat.ok, true, 'the redeemed pricing must succeed');
  assert.deepStrictEqual(cat, code, 'the WHOLE redeemed pricing result is byte-identical');
  assert.deepStrictEqual(cat.factura_items, code.factura_items, 'factura_items byte-identical (SAR document lines)');
  assert.strictEqual(cat.desc_rebaja_cents, code.desc_rebaja_cents, 'desc_rebaja_cents byte-identical (the fiscal rebaja)');
  assert.ok(cat.factura_items.some((l) => l.redeemed === true), 'the comped line is present and marked redeemed');
  ok(`FISCAL parity: redeemed factura_items (${cat.factura_items.length} lines) + desc_rebaja_cents=${cat.desc_rebaja_cents} byte-identical catalog-vs-code`);
}

// ── 3. NON-VACUITY: each cut site must ACTUALLY consult the tables (a sentinel only the tables carry) ──
{
  const t = T('x_pizza', { menu: { [XKEY]: 4242 } });
  const r = computeRedemption({ redeem: redeemX, items: paidX, restaurantId: 'x_pizza', tables: t });
  assert.strictEqual(r.freeItems[0].price_cents, 424200, 'computeXPizza must price from the TABLES');
  assert.notStrictEqual(r.freeItems[0].price_cents, MENU_BY_RESTAURANT.x_pizza[XKEY] * 100);
  ok('non-vacuity #2 computeXPizza: the sentinel table price drives price_cents');
}
{
  const t = T('la_musa', { menu: { [LKEY]: 777 } });
  assert.strictEqual(laMusaPriceCents(LKEY, t), 77700, 'laMusaPriceCents must read the TABLES');
  const r = computeRedemption({ redeem: redeemL, items: [{ id: LKEY, qty: 1 }], restaurantId: 'la_musa', tables: t });
  assert.strictEqual(r.freeItems[0].price_cents, 77700, 'and it flows into the multiset price');
  assert.notStrictEqual(r.cost, computeRedemption({ redeem: redeemL, items: [{ id: LKEY, qty: 1 }], restaurantId: 'la_musa' }).cost, 'points cost follows the table price');
  ok('non-vacuity #1 laMusaPriceCents: the sentinel table price drives price_cents AND cost_pts');
}
{
  const t = T('x_pizza', { menu: { [XKEY]: 4242 } });
  const redemption = computeRedemption({ redeem: redeemX, items: paidX, restaurantId: 'x_pizza', tables: t });
  const r = applyRedemptionToPricing({ items: paidX, restaurantId: 'x_pizza', redemption, totalLempiras: MENU_BY_RESTAURANT.x_pizza.Ham, tables: t });
  const comped = r.factura_items.find((l) => l.redeemed);
  assert.strictEqual(comped.line_gross_cents, 424200, 'the FACTURA comped line must price from the TABLES');
  ok('non-vacuity #3 applyRedemptionToPricing: the sentinel table price drives the factura comped line');
}
{
  const t = T('la_musa'); delete t.menu[LKEY]; t.menu.sentinel_only_dish = 500;
  assert.strictEqual(isLaMusaEligible(LKEY, t), false, 'a dish absent from the TABLES is NOT eligible');
  assert.strictEqual(isLaMusaEligible('sentinel_only_dish', t), true, 'a dish present only in the TABLES IS eligible');
  ok('non-vacuity #4 isLaMusaEligible: membership follows the TABLES, not the code table');
}
{
  const t = T('la_musa', { menu: { sentinel_only_dish: 500 } });
  assert.ok(eligibleKeys('la_musa', t).includes('sentinel_only_dish'), 'eligibleKeys must enumerate the TABLES');
  assert.ok(!eligibleKeys('la_musa', codeTables('la_musa')).includes('sentinel_only_dish'));
  ok('non-vacuity #5 eligibleKeys: enumerates the TABLES');
}

// ── 4. PIN B: cross-brand / untagged tables fail closed at every helper ──────────────────────────
for (const [label, fn] of [
  ['computeRedemption x_pizza + la_musa tables', () => computeRedemption({ redeem: redeemX, items: paidX, restaurantId: 'x_pizza', tables: LM })],
  ['laMusaPriceCents + x_pizza tables', () => laMusaPriceCents(LKEY, XP)],
  ['isLaMusaEligible + x_pizza tables', () => isLaMusaEligible(LKEY, XP)],
  ['eligibleKeys + x_pizza tables', () => eligibleKeys('la_musa', XP)],
  ['applyRedemptionToPricing + la_musa tables', () => applyRedemptionToPricing({ items: paidX, restaurantId: 'x_pizza', redemption: { ok: true, model: 'add_free', freeItems: [{ item_id: XKEY, qty: 1 }] }, totalLempiras: 282, tables: LM })],
  ['untagged tables', () => laMusaPriceCents(LKEY, { menu: {}, extras: {} })],
]) {
  // computeRedemption catches internally and reports bad_request; the rest throw. Either way it FAILS CLOSED
  // — what must never happen is pricing one brand against the other's table.
  let threw = false, res;
  try { res = fn(); } catch (_) { threw = true; }
  assert.ok(threw || (res && res.ok === false), `PIN B must fail closed: ${label}`);
}
ok('PIN B: cross-brand and untagged tables fail closed at every redemption helper (6 shapes)');

// ── 5. HARD CONTRACT (GRILL-FIX #2): production seams THROW without tables ───────────────────────
for (const [seam, rid] of [['prepareRedemption', 'x_pizza'], ['resolveRedemptionForOrder', 'la_musa'], ['quoteRedemptionCore', 'x_pizza'], ['computeIncomingFingerprint', 'la_musa']]) {
  assert.throws(() => requireTables(seam, rid, null), /pricing_tables_required/, `${seam} must throw without tables`);
  assert.throws(() => requireTables(seam, rid, undefined), /pricing_tables_required/);
  assert.throws(() => requireTables(seam, rid, { restaurantId: 'other', menu: {}, extras: {} }), /pricing_tables_restaurant_mismatch/);
  assert.doesNotThrow(() => requireTables(seam, rid, { restaurantId: rid, menu: {}, extras: {} }));
}
ok('HARD CONTRACT: all 4 production seams throw on absent/mistagged tables (never a silent code fallback)');

// ── 6. NO IN-CODE PATH (B5 commit B): the pricing calculators THROW without tables — there is no default to fall to ──
{
  { const w = console.warn; console.warn = () => {}; try {
    assert.deepStrictEqual(computeRedemption({ redeem: redeemX, items: paidX, restaurantId: 'x_pizza' }), { ok: false, reason: 'bad_request' }, '🔴 computeRedemption without tables must refuse, never price');
    assert.deepStrictEqual(computeRedemption({ redeem: redeemX, items: paidX, restaurantId: 'x_pizza', tables: { restaurantId: 'x_pizza', menu: { ...MENU_BY_RESTAURANT.x_pizza }, extras: {} } }), { ok: false, reason: 'bad_request' }, '🔴 tables without a pair must refuse, never price');
  } finally { console.warn = w; } }
  assert.throws(() => laMusaPriceCents(LKEY), /pricing_tables_required/, '🔴 laMusaPriceCents without tables must throw');
  { const w = console.warn, e = console.error; console.warn = () => {}; console.error = () => {}; try {
    assert.strictEqual(applyRedemptionToPricing({ items: paidX, restaurantId: 'x_pizza', redemption: computeRedemption({ redeem: redeemX, items: paidX, restaurantId: 'x_pizza', tables: XP }), totalLempiras: MENU_BY_RESTAURANT.x_pizza.Ham }).ok, false, '🔴 applyRedemptionToPricing without tables must refuse, never value');
  } finally { console.warn = w; console.error = e; } }
  assert.throws(() => laMusaPriceCents(LKEY, { restaurantId: 'la_musa', menu: { ...MENU_BY_RESTAURANT.la_musa }, extras: {} }), /pricing_pair_missing/, '🔴 tables without a pair must throw');
  ok('no in-code path: the redemption calculators refuse or throw without tables, and on tables that state no pair');
}
// An unsettled await inside this IIFE would drain the event loop and exit 0 mid-file — a hang reading as
// a pass. The guard turns "exited before the end" into a failure.
let finished = false;
process.on('exit', (c) => { if (c === 0 && !finished) { console.error('FATAL: rewards-catalog-cutover exited early'); process.exitCode = 1; } });
(async () => {
  // ── 7. STORE == COMPARE (GRILL-FIX #1): the classifier fingerprint and the reserve MUST price a
  //    redemption from the SAME tables. If they diverge, store_fp != compare_fp → a false 409 → DOUBLE
  //    ORDERS. Two guards: the fingerprint is demonstrably SENSITIVE to the table source (so sharing is
  //    load-bearing, not decorative), and index.js structurally feeds all three seams one object.
  {
    const { computeIncomingFingerprint } = require('./createorder-classify');
    const { orderBreakdownCents } = require('./order-money');
    const orderFingerprint = (id, cents, text, extra) => `${id}|${cents}|${text}|${extra || ''}`;
    const ctx = { orderId: 'PZX-SC', restaurantId: 'la_musa', total: 500, itemsText: 'raw', items: [],
                  redeem: { r: 1 }, customerUid: 'u1', scheduledForRaw: null, orderType: 'delivery' };
    // A prepareRedemption stub that actually PRICES from the tables it is handed (as the real one does).
    const deps = (tables) => ({ orderBreakdownCents, orderFingerprint, schedFingerprintExtra: () => '', db: {}, tables,
      prepareRedemption: async (_db, { tables: t }) => ({ ok: true, priced: { total_cents: t.menu[LKEY] * 100 }, itemsText: 'x', redemptionFp: `rf${t.menu[LKEY]}` }) });
    const same = T('la_musa');
    const fpA = await computeIncomingFingerprint(ctx, deps(same));
    const fpB = await computeIncomingFingerprint(ctx, deps(T('la_musa')));
    assert.strictEqual(fpA, fpB, 'same tables → same fingerprint (store == compare)');
    const diverged = T('la_musa', { menu: { [LKEY]: MENU_BY_RESTAURANT.la_musa[LKEY] + 1 } });
    const fpDiv = await computeIncomingFingerprint(ctx, deps(diverged));
    assert.notStrictEqual(fpA, fpDiv, 'a DIVERGED table source changes the fingerprint — this is the false-409/double-order risk');
    ok('store==compare: the redemption fingerprint is sensitive to the table source (so classifier and reserve must share it)');
  }
  {
    // Structural: index.js must hand the SAME resolved `pricingTables` to the classifier, the cash reserve
    // and the online prepare. A future edit that resolves tables twice would reintroduce the drift.
    const SRC = require('fs').readFileSync(require('path').join(__dirname, 'index.js'), 'utf8');
    // `[,}]` rather than a literal `}`: 2a Task 6 added an `eligible` sibling to these same option
    // objects. The property being pinned is unchanged — the classifier gets the ONE resolved
    // pricingTables — and the sibling gets its own identical pin below.
    const classifierDeps = /schedFingerprintExtra: SCHED\.fingerprintExtra, db, tables: pricingTables[,}]/.test(SRC);
    assert.ok(classifierDeps, 'the classifier deps must receive tables: pricingTables (GRILL-FIX #1)');
    assert.ok(/resolveRedemptionForOrder\(db, \{[\s\S]{0,400}?tables: pricingTables/.test(SRC), 'the cash reserve must receive tables: pricingTables');
    assert.ok(/prepareRedemption\(db, \{ redeem: body\.redeem[\s\S]{0,300}?tables: pricingTables/.test(SRC), 'the online prepare must receive tables: pricingTables');
    // The property being protected is "nothing re-resolves the tables inside a handler", not the raw
    // count — 2a Task 7 added two legitimate NON-redemption consumers (the reorder-recipe allowlist at
    // both attribution sites). Enumerate the known consumers instead, so a NEW unexplained one still
    // trips this, and pin the real invariant separately below.
    /* 1C Task 4 added a SIXTH legitimate consumer: the confirmed-net gate, which recomputes the server
       net at the charge and must price it from the same resolved tables the order does — pricing the
       gate's recompute from anything else would be the split-brain this census exists to prevent, so
       the right response to it was to enumerate it, not to relax the count. */
    /* Both charge endpoints gate now (1C T4 cash, T5 card), and each recompute must price from the one
       resolved table set its handler already resolved — pricing a gate's recompute from anything else
       is precisely the split-brain this census exists to prevent. Enumerated, not relaxed. */
    assert.strictEqual((SRC.match(/applyConfirmedNetGate\(\{[\s\S]{0,700}?tables: pricingTables/g) || []).length, 2,
      'BOTH confirmed-net gates (cash + card) must receive tables: pricingTables (1C T4/T5)');
    /* 1D D4-b added an EIGHTH legitimate consumer: createOrder's CANONICAL incoming fingerprint (computed only when
       the stored order is tagged canonical). It must price exactly as the legacy recompute does — from the same
       resolved tables — so it is enumerated and pinned to its own call, not absorbed by relaxing the count. */
    assert.strictEqual((SRC.match(/computeCanonicalIncomingFingerprint\([\s\S]{0,700}?tables: pricingTables/g) || []).length, 1,
      'the canonical createOrder recompute (1D D4-b) prices from the SAME resolved pricingTables');
    /* PLAN-A A-1 added a NINTH: createOrder's 'a8' incoming fingerprint (computed only when the stored order is marked 'a8').
       It prices exactly as the legacy recompute does, from the same resolved tables — enumerated and pinned to its own call. */
    assert.strictEqual((SRC.match(/const a8Incoming = [\s\S]{0,500}?computeIncomingFingerprint\([\s\S]{0,700}?tables: pricingTables/g) || []).length, 1,
      "the 'a8' createOrder recompute (PLAN-A A-1) prices from the SAME resolved pricingTables");
    /* PLAN-5f-marketing-price added a TENTH and ELEVENTH: each order handler's restaurant offer (cash + card) is priced by
       OFW.withOffer from the handler's ONE resolved table set — the same tables the net and both gates read. Enumerated and pinned. */
    assert.strictEqual((SRC.match(/OFW\.withOffer\(\{[^;]{0,300}?tables: pricingTables/g) || []).length, 2,
      'BOTH order handlers price the restaurant offer from the SAME resolved pricingTables (marketing price)');
    /* PAYOUTS S8b-L added the TWELFTH to FIFTEENTH: each order writer's frozen snapshot lines (cash held + ASAP, SDK, hosted) are priced by
       ledger/alloc-lines linesFor from the handler's ONE resolved table set — the same tables the order itself was priced from. Enumerated and pinned. */
    assert.strictEqual((SRC.match(/require\('\.\/ledger\/alloc-lines'\)\.linesFor\(\{ record: [^;]{0,120}?, body, restaurantId, tables: pricingTables \}\)/g) || []).length, 4,
      'the 4 order writers price the snapshot lines from the SAME resolved pricingTables (payouts S8b-L)');
    /* B5 commit B: the shadow and its two hand-overs are gone. Each order handler now hands the weekend verdict the handler's ONE resolved
       table set (the policy of the tables that priced the request, when this request's gate read knows nothing). Enumerated and pinned. */
    assert.strictEqual((SRC.match(/const weekendBad = weekendRefusal\(body\.items, restaurantId, fMs, weekendKeys, pricingTables, RL\.redeemedKeys\(body, restaurantId\)\);/g) || []).length, 2,   // B12b: + the redeemed dish
      'BOTH order handlers hand the weekend verdict the SAME resolved pricingTables (B5 commit B)');
    assert.ok(!/pricing-shadow/.test(SRC), 'the pricing shadow is retired (B5 commit B)');
    assert.strictEqual((SRC.match(/tables: pricingTables/g) || []).length, 15,
      "the 3 redemption seams + the 2 reorder-attribution sites + the 2 confirmed-net gates + the 1 canonical + the 1 'a8' createOrder recompute + the 2 offer pricings + the 4 snapshot-lines writers share the ONE resolved pricingTables");
    assert.strictEqual((SRC.match(/attachCustomerAttribution\([^;]*?tables: pricingTables[^;]*?\);/g) || []).length, 2,
      'and 2 of the 5 are the attribution sites (reorder recipe), not extra redemption seams');
    // THE invariant: each order handler resolves the tables exactly once. Two resolves in one handler
    // is the divergence this whole guard exists to prevent, whatever the consumer count happens to be.
    assert.strictEqual((SRC.match(/await resolvePricingTables\(restaurantId\)/g) || []).length, 4,
      'exactly 4 resolves in the file: the 2 order handlers + the 2 quote endpoints — never twice in one handler');
    ok('store==compare (structural): classifier + cash reserve + online prepare all receive the SAME pricingTables');

    // 2a Task 6 — ELIGIBILITY is now a second shared input to the same three seams, and it carries the
    // same hazard: if the classifier sees a different allowlist than the reserve, prep.ok flips, the
    // fingerprint changes, and a legit retry false-409s into a DOUBLE ORDER. So it must be resolved
    // ONCE per request and shared, exactly like the tables.
    assert.ok(/db, tables: pricingTables, eligible: redeemEligible \}/.test(SRC), 'the classifier deps must receive the SAME resolved eligible');
    assert.ok(/resolveRedemptionForOrder\(db, \{[\s\S]{0,500}?eligible: redeemEligible/.test(SRC), 'the cash reserve must receive eligible: redeemEligible');
    assert.ok(/prepareRedemption\(db, \{ redeem: body\.redeem[\s\S]{0,400}?eligible: redeemEligible/.test(SRC), 'the online prepare must receive eligible: redeemEligible');
    /* 1D D4-b: a FOURTH consumer — the canonical createOrder recompute must see the SAME allowlist as the legacy one
       (a different allowlist flips prep.ok and the fingerprint, the exact hazard above). Enumerated and pinned. */
    assert.ok(/computeCanonicalIncomingFingerprint\([\s\S]{0,700}?eligible: redeemEligible/.test(SRC), 'the canonical createOrder recompute (1D D4-b) receives the SAME redeemEligible');
    /* PLAN-A A-1: a FIFTH consumer — the 'a8' createOrder recompute (only for a record marked 'a8') must see the SAME
       allowlist as the legacy one. Enumerated and pinned. */
    assert.ok(/const a8Incoming = [\s\S]{0,500}?computeIncomingFingerprint\([\s\S]{0,700}?eligible: redeemEligible/.test(SRC), "the 'a8' createOrder recompute (PLAN-A A-1) receives the SAME redeemEligible");
    assert.strictEqual((SRC.match(/eligible: redeemEligible/g) || []).length, 5, "exactly 3 seams + the canonical + the 'a8' createOrder recomputes share the ONE resolved redeemEligible");
    // and it must be resolved exactly twice in the file: once per order handler. A third resolve inside
    // a handler would be a second read that could disagree with the first.
    assert.strictEqual((SRC.match(/const redeemEligible = await gateReader\(\)\.redeemEligibleFor\(restaurantId\);/g) || []).length, 2,
      'redeemEligible is resolved exactly once in each of the two order handlers');
    // PLACEMENT, in code with comments stripped: resolver → fail-closed guard → eligibility, in that
    // exact order and with nothing between. The guard must stay FIRST after the resolver (that is what
    // makes the null-pricing reject airtight, and fail-closed-reject.test.js pins it independently), and
    // the eligibility must land immediately after it — resolved before any seam can consume it, and not
    // resolved at all for an order that is already being rejected.
    const CODE = SRC.split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n');
    // filter comment lines too: the resolver's own trailing comment survives the line-stripper above
    const stmts = (from) => CODE.slice(from).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//'));
    let handlers = 0;
    for (const m of CODE.matchAll(/const pricingTables = await resolvePricingTables\(restaurantId\);/g)) {
      const next = stmts(m.index + m[0].length);
      assert.strictEqual(next[0], 'if (!pricingTables) return pricingUnavailable(res);', 'the fail-closed guard must remain the FIRST statement after the resolver');
      assert.strictEqual(next[1], 'const redeemEligible = await gateReader().redeemEligibleFor(restaurantId);', 'and the eligibility resolve must be the next one — before any seam consumes it');
      handlers++;
    }
    assert.strictEqual(handlers, 2, 'non-vacuity: both order handlers must have been inspected');
    ok('store==compare (structural): the same 3 seams also share the ONE resolved redemption allowlist');
  }

  // ── 8. QUOTE ↔ ORDER: the quote must price on the same source as the order it previews ───────────
  {
    const SRC = require('fs').readFileSync(require('path').join(__dirname, 'rewards-redeem-intake.js'), 'utf8');
    assert.strictEqual((SRC.match(/computeServerTotal\(items, restaurantId, tables\)/g) || []).length, 2,
      'BOTH computeServerTotal calls in the intake module (prepareRedemption + quoteRedemptionCore) must pass tables');
    assert.ok(/quoteRedemptionCore[\s\S]{0,400}?prepareRedemption\(db, \{[^)]*\btables\b[^)]*\}\)/.test(SRC),
      'quoteRedemptionCore must forward tables into prepareRedemption');
    assert.ok(/quoteRedemptionCore[\s\S]{0,400}?prepareRedemption\(db, \{[^)]*\beligible\b[^)]*\}\)/.test(SRC),
      'and must forward the eligibility too — a quote previewing a different allowlist than the order enforces');
    const IDX = require('fs').readFileSync(require('path').join(__dirname, 'index.js'), 'utf8');
    // 2c inserted the fail-closed guard between the resolver and the core call, widening this window.
    // The property is unchanged: quoteRedemption resolves the guarded tables and passes THOSE along.
    // 1D add-product B inserted the group check (render capability only) before the core call, widening it again (800 → 1600).
    // S0 key mode: that group check now passes the tables' mode (1600 → 1700). S1b: the resolution stage rides the guard's line (1700 → 2000).
    // S2: the pickup-only backstop rides the stage's line (2000 → 2300). B5 commit A: the pricing shadow's begin, after the guard (2300 → 2600). Same property.
    assert.ok(/const quoteTables = await resolvePricingTables\(restaurantId\)[\s\S]{0,2600}?quoteRedemptionCore\(db, \{[^)]*tables: quoteTables/.test(IDX),
      'quoteRedemption must resolve the guarded tables and pass them to quoteRedemptionCore');
    ok('quote↔order parity: both quote computeServerTotal calls and the quote seam price from the guarded tables');
  }

    // ── 9. THE NULL-DROP (advisor + codex REVISE): the fail-safe must never hand a seam `null`. ─────
  //    The order-total path reads null as "use code" and proceeds; the redemption hard contract THROWS
  //    on null — so the SAME catastrophic failure that the order total shrugs off would DROP a redemption
  //    order. The fix is on the fail-safe side (return a code-tagged object), never by weakening the
  //    contract: a genuine missed thread must still throw.
  {
    const { computeIncomingFingerprint } = require('./createorder-classify');
    const { orderBreakdownCents } = require('./order-money');
    const orderFingerprint = (id, cents, text, extra) => `${id}|${cents}|${text}|${extra || ''}`;
    // Exactly what the fixed resolvePricingTables returns on a catastrophic resolver failure.
    const codeTagged = { restaurantId: 'la_musa', menu: MENU_BY_RESTAURANT.la_musa, extras: EXTRAS_BY_RESTAURANT.la_musa };

    assert.doesNotThrow(() => requireTables('prepareRedemption', 'la_musa', codeTagged),
      'a code-tagged catastrophic fallback must SATISFY the contract (order proceeds on code)');
    ok('null-drop: the code-tagged fail-safe passes the hard contract (redemption prices on code, order proceeds)');

    const ctx = { orderId: 'PZX-ND', restaurantId: 'la_musa', total: 500, itemsText: 'raw', items: [],
                  redeem: { r: 1 }, customerUid: 'u1', scheduledForRaw: null, orderType: 'delivery' };
    const deps = (tables) => ({ orderBreakdownCents, orderFingerprint, schedFingerprintExtra: () => '', db: {}, tables,
      prepareRedemption: async () => ({ ok: true, priced: { total_cents: 30000 }, itemsText: 'x', redemptionFp: 'rf' }) });
    const fp = await computeIncomingFingerprint(ctx, deps(codeTagged));
    assert.ok(fp && typeof fp === 'string', 'the CASH redemption classifier must NOT throw under the catastrophic fallback');
    ok('null-drop: a cash redemption fingerprint computes under the catastrophic fallback (no drop)');

    // The classifier's requireTables runs BEFORE its local try, so a null here escapes the handler entirely
    // — this is the exact propagation that made the drop possible. The contract must still catch it.
    await assert.rejects(() => computeIncomingFingerprint(ctx, deps(null)), /pricing_tables_required/,
      'null at a seam STILL throws — the contract is not weakened');
    await assert.rejects(() => computeIncomingFingerprint(ctx, deps(undefined)), /pricing_tables_required/,
      'a genuine MISSED THREAD (undefined) still throws loudly');
    ok('null-drop: the contract stays strict — a missed thread at the classifier still throws (not weakened)');
  }
  {
    // 2c INVERTS this. In 1b-1b, returning null here was a latent order-DROP: the redemption seams call
    // requireTables BEFORE their own try, so a null escaped the handler as a 500 rather than a typed
    // response — and the fix was to hand back the code tables so the order could proceed.
    //
    // Post-flip the code tables are no longer the source of truth, so proceeding on them would charge
    // from a retired source. null is now the CORRECT value — but only because Stage 2c also added a
    // fail-closed guard as the first statement after every resolver call, which turns that null into a
    // clean typed 503 before it can reach any seam. The two halves are one change; fail-closed-reject
    // .test.js is what proves the second half, and this assertion is meaningless without it.
    const SRC = require('fs').readFileSync(require('path').join(__dirname, 'index.js'), 'utf8');
    const fn = SRC.slice(SRC.indexOf('async function resolvePricingTables'), SRC.indexOf('function pricingUnavailable'));
    assert.ok(/return null;/.test(fn), '2c: a genuine resolver failure returns null (no code net)');
    assert.ok(!/MENU_BY_RESTAURANT\[restaurantId\]/.test(fn), '2c: and NEVER the retired in-code tables');
    // the guard that makes that null safe must exist at every call site
    assert.strictEqual((SRC.match(/if \(!pricingTables\) return pricingUnavailable\(res\);/g) || []).length, 2,
      'both intake handlers must guard the null as their first post-resolver statement');
    assert.strictEqual((SRC.match(/error: 'pricing_unavailable'/g) || []).length, 3,
      'and both quote endpoints must fail soft on it (2 quotes + the typed 503 reject)');
    assert.ok(!/codeFor:/.test(SRC),
      '2c: codeFor is retired from the resolver construction — the catalog is the only pricing source');
    ok('2c (structural): resolvePricingTables returns null with NO code net, and every call site guards it — the two halves that make fail-closed safe');
  }

  finished = true;
    console.log(`rewards-catalog-cutover: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
