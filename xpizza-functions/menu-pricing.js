'use strict';
const { isValidPrice } = require('./price-valid');   // 1d-1a EXTENSION: the ONE price-validity rule

// ---------------------------------------------------------------------------
// Server-side price tables — the SOURCE OF TRUTH for an order's total.
//
// The order TOTAL is recomputed here from these tables, NOT trusted from the
// client. A tampered client (the order-intake secret is, by necessity, public
// in the browser) could otherwise POST total:1 for any order. Each restaurant's
// table MUST be kept in sync with that restaurant's order form (same contract as
// the RESTAURANT coords).
//
// MATCH KEY IS PER-RESTAURANT — deliberately NOT a blanket `id || name`:
//   x_pizza → item.name  (exactly the original contract; any posted `id` is IGNORED,
//             so a forged id cannot reroute an X. Pizza payload — byte-identical)
//   la_musa → item.id    (stable slug; survives Soft Restaurant POS sync / name edits)
//
// Pure + dependency-free so the pricing is unit-testable. The live handlers in
// index.js pass the validated restaurant_id; nothing else is injected.
// ---------------------------------------------------------------------------

// X. Pizza — keyed by the exact item `name` the form sends. In sync with
// MENU in xpizza-orders/index.html. (Unchanged from the original index.js MENU_PRICES.)
const X_PIZZA_MENU = {
  'Sopressatta Chili Honey': 385, 'Carnivora': 340, 'Crispy Bacon': 337,
  'Sweet Corn & Calabrian Chili': 314, 'Mushroom': 323, 'Spinach': 307,
  'Pancetta Vodka Sauce': 328, 'Margherita': 299, 'Pepperoni': 307,
  'Anchovies': 418, 'Shrimp Scampi': 412, 'Pistaccio Mortadella': 409,
  'Prosciutto': 402, 'Potato & Dill Sausage': 299, 'Cacio e Pepe': 297,
  'Ham': 282, 'Nutella': 251,
  'Carnivora NY': 685, 'Margherita NY': 624, 'Cacio e Pepe NY': 641,
  'Mushroom NY': 702, 'Jamon NY': 641, 'Pepperoni NY': 641, 'Crispy Bacon NY': 662
};

// 18" NY pizzas are a WEEKEND special (Fri/Sat/Sun only). Keyed by the exact names X. Pizza sends (same
// match key as X_PIZZA_MENU above). Keep in sync with WEEKEND_ONLY_CATS=['ny'] in xpizza-orders/index.html.
// This is availability-only — it NEVER touches pricing (weekendOnlyViolation only READS item names).
const X_PIZZA_WEEKEND_ONLY = new Set([
  'Carnivora NY', 'Margherita NY', 'Cacio e Pepe NY', 'Mushroom NY', 'Jamon NY', 'Pepperoni NY', 'Crispy Bacon NY',
]);
const WEEKEND_DAYS = new Set([5, 6, 0]);   // Fri, Sat, Sun (getUTCDay: 0=Sun..6=Sat)

// Honduras day-of-week from an epoch-ms — UTC−6, no DST. Matches the form's schedIsOpenAt day math.
function hnDayFromMs(ms) { return new Date(ms - 6 * 3600000).getUTCDay(); }

// The first weekend-only item NOT allowed on the order's FULFILLMENT day (scheduled_for ?? now), else null.
// PURE + restaurant-scoped (only x_pizza has weekend-only items today) → no-op for any other restaurant.
// Portal 2a: `weekendOnlyKeys` is the catalog-derived set (weekend_only_cats × the dishes in them). It
// is passed in rather than read here so this stays pure. Omitting it falls back to the static set —
// FALLBACK ONLY, preserving today's behaviour when the catalog cannot be read; a pre-charge gate must
// never fail OPEN, so the fallback restricts exactly as before rather than allowing everything.
function weekendOnlyViolation(items, restaurantId, fulfillmentMs, weekendOnlyKeys = null) {
  if (!Array.isArray(items)) return null;
  // A malformed injected set (a forgotten `await` → a Promise, say) must not become a TypeError: this
  // runs pre-charge, inside the order handler, so a throw here is an order DROP. Unusable → ignore it
  // and enforce the static set, which is today's behaviour. Loud in logs, never silent, never open.
  let injected = weekendOnlyKeys;
  if (injected != null && typeof injected.has !== 'function') {
    console.error('weekend_gate_malformed_set', typeof injected);
    injected = null;
  }
  const keys = injected || (restaurantId === 'x_pizza' ? X_PIZZA_WEEKEND_ONLY : null);
  if (!keys || keys.size === 0) return null;                                     // no gate for this restaurant
  if (WEEKEND_DAYS.has(hnDayFromMs(fulfillmentMs))) return null;                 // Fri/Sat/Sun → everything allowed
  const hit = items.find((it) => it && keys.has(itemPricingKey(it, restaurantId)));   // S1b: the resolved key (the stamp), as pricing reads it
  return hit ? ((typeof hit.name === 'string' && hit.name) ? hit.name : itemPricingKey(hit, restaurantId)) : null;
}

// La Musa — keyed by stable `id` slug. In sync with the MENU const in the La Musa
// order form (la-musa-orders/index.html), 40 items. Whole-lempira, tax-INCLUSIVE
// prices; the platform stores NO ISV split for La Musa (Soft Restaurant POS issues
// the factura), so no tax rate is encoded here — this is purely the cart price source.
const LA_MUSA_MENU = {
  // dim_sum
  dimsum_01: 249, dimsum_02: 248, dimsum_03: 286, dimsum_04: 288, dimsum_05: 260,
  // starters
  starter_01: 262, starter_02: 252, starter_03: 265, starter_04: 378, starter_05: 413, starter_06: 409,
  // house_specials (no special_03 in the menu)
  special_01: 588, special_02: 478, special_04: 624, special_05: 384,
  // crudo
  crudo_01: 452, crudo_02: 346, crudo_03: 337,
  // noodles
  noodle_01: 414,            // Pad Thai launcher — safe-max fallback: UI never orders it; a forged bare id pays the TOP protein price, so it can never underpay. Kept for zero-downtime / stale-client compat.
  noodle_01_sin: 307,        // Pad Thai - Sin Proteína
  noodle_01_pollo: 342,      // Pad Thai - Pollo (+35)
  noodle_01_camaron: 414,    // Pad Thai - Camarones (+107)
  noodle_02: 492, noodle_03: 340,
  // rice
  rice_01: 270, rice_02: 456, rice_03: 448, rice_04: 392, rice_05: 292,
  // soups_salads
  soup_01: 255, soup_02: 288, soup_03: 192,
  // bebidas — cervezas (alcohol)
  beer_01: 102, beer_02: 102, beer_03: 102, beer_04: 98, beer_05: 102, beer_06: 102, beer_07: 81, beer_08: 81,
  // bebidas — sodas
  soft_01: 40, soft_02: 40, soft_03: 40, soft_04: 40
};

const MENU_BY_RESTAURANT = { x_pizza: X_PIZZA_MENU, la_musa: LA_MUSA_MENU };

// X. Pizza extras — keyed by NAME (0/1 toggle in the form, each counts once).
const EXTRA_PRICES = {
  'Salsa Roja': 39, 'Salsa Blanca': 39, 'Salsa Calabrian Chili': 49,
  'Mozzarella': 50, 'Whipped Ricotta': 65, 'Salchicha Italiana': 50,
  'Pepperoni': 50, 'Jamón': 39, 'Prosciutto': 94, 'Mortadella': 85,
  'Espinaca': 33, 'Maíz': 45, 'Hongos': 61, 'Basil Pesto': 33
};

// La Musa extras — keyed by stable `id` slug, in sync with the EXTRAS array in the La Musa order
// form (la-musa-orders/index.html), 14 add-ons. Standalone + qty-aware (summed by their own qty,
// independent of the parent dish qty — see buildOrder's extrasTotal). Whole-lempira prices.
const LA_MUSA_EXTRAS = {
  // Acompañamientos
  rice_white: 50, rice_chinese: 85, papas_fritas: 75,
  // Salsas
  sauce_chili_oil: 30, sauce_aioli: 30, sauce_chipotle: 30, sauce_dumpling: 30,
  sauce_wonton: 30, sauce_pad_thai: 30, sauce_spicy_mayo: 30, sauce_tuna_tartar: 30,
  // Proteínas
  protein_chicken: 65, protein_beef: 155, protein_shrimp: 135
};
const EXTRAS_BY_RESTAURANT = { x_pizza: EXTRA_PRICES, la_musa: LA_MUSA_EXTRAS };

// Per-restaurant item key resolver — the SINGLE source of truth for how an order line maps to its
// menu key: x_pizza → item.name, la_musa → item.id (stable slug). computeServerTotal (pricing) AND
// availability-gate.js (the KDS "86" intake gate) both resolve a line's key THROUGH this, so the
// availability key can never drift from the pricing key. Returns the RAW key (pre-availKey encoding);
// null/undefined for an unkeyed/absent line (pricing then rejects it; availability treats it as available).
/* ── 1D D4-grace — A SERVER-OWNED PRE-RESOLVED KEY, AND WHY IT CANNOT CHANGE A PRICE ─────────
   D4 puts the identity on the forward resolution path: before pricing, the server asks the registry
   which legacy key each line's id maps to. When that answer AGREES with the key this function would
   have produced anyway, the line is stamped with it; when it disagrees, nothing is stamped and the
   disagreement is logged. So the stamp, when present, is BY CONSTRUCTION the same string this
   function already returns — grace is a no-op on money, not a no-op that is tested for.

   🔴 A SYMBOL, NOT A FIELD, AND THAT IS THE SECURITY ARGUMENT. `item._pricingKey` would be forgeable:
   the line arrives as JSON from a browser, and a client that could name the key would choose which
   catalog row prices its cart. JSON.parse cannot produce a symbol-keyed property — there is no wire
   representation for one — so a stamp can only have been placed by this server, in this request,
   after the registry agreed. Stripping a string field on ingress would also work but relies on
   remembering to strip on every path including the error ones; this cannot be supplied at all.

   The raw accessor stays exactly as it was, and is what the agreement check compares against. */
const PRICING_KEY_STAMP = Symbol.for('xpizza.d4.pricingKeyStamp'); const TABLES_KEY_MODE = Symbol.for('xpizza.s0.tablesKeyMode'); const keyModeOfTables = (tables) => (tables && typeof tables === 'object' ? tables[TABLES_KEY_MODE] : undefined); const attachTablesKeyMode = (tables, keyMode) => { if (keyMode == null) return tables; if (keyMode !== 'id' && keyMode !== 'name') throw new Error(`key_mode_invalid: ${typeof keyMode === 'string' ? keyMode.slice(0, 20) : typeof keyMode}`); Object.defineProperty(tables, TABLES_KEY_MODE, { value: keyMode, enumerable: false, writable: false, configurable: false }); return tables; }; const TABLES_LABELS = Symbol.for('xpizza.s1d.tablesLabels'); const labelsOfTables = (tables) => (tables && typeof tables === 'object' && tables[TABLES_LABELS] ? tables[TABLES_LABELS] : null); const attachTablesLabels = (tables, labels) => { if (labels && typeof labels === 'object' && !Array.isArray(labels)) Object.defineProperty(tables, TABLES_LABELS, { value: Object.freeze({ ...labels }), enumerable: false, writable: false, configurable: false }); return tables; };   // S1d: dish labels beside the prices (null = this route has none)

// B5: the rest of the pricing metadata rides the tables the same hidden way (catalog/catalog-firestore.js builds the bundle):
// { extras_model?, weekend_policy?, profile? } — frozen, non-enumerable, so every caller still sees { restaurantId, menu, extras }.
const TABLES_PRICING_META = Symbol.for('sherpa.b5.tablesPricingMeta'); const pricingMetaOfTables = (tables) => (tables && typeof tables === 'object' ? tables[TABLES_PRICING_META] : undefined);
const deepFreeze = (v) => { if (v && typeof v === 'object' && !Object.isFrozen(v)) { for (const k of Object.keys(v)) deepFreeze(v[k]); Object.freeze(v); } return v; };
const attachTablesPricingMeta = (tables, meta) => { if (meta == null || typeof meta !== 'object' || Array.isArray(meta) || Object.keys(meta).length === 0) return tables; Object.defineProperty(tables, TABLES_PRICING_META, { value: deepFreeze(JSON.parse(JSON.stringify(meta))), enumerable: false, writable: false, configurable: false }); return tables; };

/* B5 COMMIT A — THE PAIR IN FORCE. A real request is still priced by today's rule (the literals below, untouched). The shadow
   (pricing-shadow.js) runs these SAME functions a second time on its own private tables, which carry the pair the data resolves to
   (catalog/pricing-meta.js); a function that finds that pair uses it INSTEAD of the literal. The symbol is attached nowhere else,
   so no served tables ever carry it in commit A. Commit B deletes the literal half of each `sp ? … : …` below. */
const TABLES_PAIR = Symbol.for('sherpa.b5.tablesPair'); const shadowPairOf = (tables) => (tables && typeof tables === 'object' ? tables[TABLES_PAIR] : undefined);
const PAIR_META = require('./catalog/pricing-meta');   // pure, requires nothing; loaded WITH this module so every function's load graph is the same at import and at request time
const attachShadowPair = (tables, pair) => { if (!PAIR_META.validPair(pair && pair.key_mode, pair && pair.extras_model)) throw new Error('pricing_pair_invalid'); Object.defineProperty(tables, TABLES_PAIR, { value: Object.freeze({ key_mode: pair.key_mode, extras_model: pair.extras_model }), enumerable: false, writable: false, configurable: false }); return tables; };
// the extras model in force — the ONE place the extras literal lives in commit A (it was three)
const extrasModelInForce = (restaurantId, tables) => { const sp = shadowPairOf(tables); return sp ? sp.extras_model : (restaurantId === 'la_musa' ? 'qty' : 'count_once'); };
/* The weekend decision as commit B takes it: the POLICY is a required argument ({ known: true, keys: Set } | null = unknown,
   catalog/weekend-policy.js) — no fallback keyed on a restaurant — and the key is read by the mode of the tables that price the
   request. Unknown ⇒ a weekday order is refused (retryable menu_updating); Fri–Sun nothing is restricted, so it proceeds.
   ⇒ { refused: 'menu_updating' } | { violation: <name | key> } | { violation: null }.  In commit A only the shadow calls this. */
function weekendDecision(items, restaurantId, fulfillmentMs, policy, tables) {
  if (!Array.isArray(items)) return { violation: null };
  const weekend = WEEKEND_DAYS.has(hnDayFromMs(fulfillmentMs));
  if (!policy || policy.known !== true || !policy.keys || typeof policy.keys.has !== 'function') return weekend ? { violation: null } : { refused: 'menu_updating' };
  if (policy.keys.size === 0 || weekend) return { violation: null };
  const keyMode = keyModeOfTables(tables);
  const hit = items.find((it) => it && policy.keys.has(itemPricingKey(it, restaurantId, keyMode)));
  return { violation: hit ? ((typeof hit.name === 'string' && hit.name) ? hit.name : itemPricingKey(hit, restaurantId, keyMode)) : null };
}

const defaultKeyMode = (rid) => (rid === 'la_musa' ? 'id' : 'name'); const effectiveKeyMode = (rid, keyMode) => { if (keyMode == null) return defaultKeyMode(rid); if (keyMode === 'id' || keyMode === 'name') return keyMode; throw new Error(`key_mode_invalid: ${typeof keyMode === 'string' ? keyMode.slice(0, 20) : typeof keyMode}`); }; const availIdentityField = (rid, keyMode) => effectiveKeyMode(rid, keyMode); function itemPricingKey(item, restaurantId, keyMode) {   // PLAN-avail-identity r1: the ONE availability-identity rule, also served in the public menu
  const raw = item && item[availIdentityField(restaurantId, keyMode)];
  if (item && typeof item === 'object') {
    const stamped = item[PRICING_KEY_STAMP];
    /* Preferred whenever it is a real string. Since S1d and S2 («item_key wins») it CAN differ from `raw`:
       a renamed dish's line names its new label, or a held item_key decides a line whose legacy field
       disagrees. The stamp is the resolved key, so price, gates and descriptions follow it, never `raw`. */
    if (typeof stamped === 'string' && stamped) return stamped;
  }
  return raw;
}

// The extra-side twin of itemPricingKey — the SINGLE source of truth for which key an order line's extra is priced by
// (x_pizza → extra.name, la_musa → extra.id; the line's other field is IGNORED). computeServerTotal and summaryLines read
// the extra's key THROUGH this, and so does the per-product extras eligibility check (catalog/extras-intake.js): an extra
// is judged by exactly the key it is charged by, so a forged id beside a real name can never be judged as one extra and
// charged as another.
function extraPricingKey(ex, restaurantId, keyMode) {
  return ex && typeof ex === 'object' && typeof ex[PRICING_KEY_STAMP] === 'string' && ex[PRICING_KEY_STAMP] ? ex[PRICING_KEY_STAMP] : (effectiveKeyMode(restaurantId, keyMode) === 'id' ? (ex && ex.id) : (ex && ex.name));   // S2b P2-5: the key resolveLines STAMPED decides first (never the wire extra_key)
}

// Phase 1b-1 — resolve WHICH price tables price this order. Omitting `tables` keeps today's exact
// behaviour (the in-code tables — the frozen fallback ONLY). Post-2a EVERY money caller passes the
// SAME guarded catalog tables: the order total, the redemption cluster (1b-1b), AND the fiscal
// pricedLineItems path (1b-2). No caller stays "on code" as an authority, so there is no split-brain.
// When the order-total path passes guarded catalog tables,
// those supply the PRICES while `restaurantId` still drives itemPricingKey (an unchanged contract).
//
// PIN B — the tables must be TAGGED for this exact restaurant and we FAIL CLOSED otherwise. x_pizza
// keys by NAME and la_musa by ID: pricing one brand's items against the other's table would silently
// resolve almost nothing (and could resolve a colliding key), so a mismatch throws rather than prices.
// This is a programmer error, never user input — it must be impossible to reach in production.
function resolvePriceTables(restaurantId, tables) {
  if (tables == null) {
    return { menu: MENU_BY_RESTAURANT[restaurantId], extraPrices: EXTRAS_BY_RESTAURANT[restaurantId] || {} };
  }
  if (tables.restaurantId !== restaurantId) {
    throw new Error(`pricing_tables_restaurant_mismatch: tables=${String(tables.restaurantId)} expected=${String(restaurantId)}`);
  }
  return { menu: tables.menu, extraPrices: tables.extras || {}, keyMode: keyModeOfTables(tables) };
}

// Recompute the order total from the server price tables for `restaurantId`.
// Returns { total, error }. Rejects unknown item/extra keys (= tampering) and absurd quantities.
// Extras model is per-restaurant: x_pizza is name-keyed and counts each once (0/1 toggle);
// la_musa is id-keyed and qty-aware/standalone with anti-tamper guards (non-array/unknown/qty/dup).
// restaurantId defaults to 'x_pizza' so existing x_pizza callers are byte-identical.
function computeServerTotal(items, restaurantId = 'x_pizza', tables = null) {
  const { menu, extraPrices, keyMode } = resolvePriceTables(restaurantId, tables);
  if (!menu) {
    return { total: NaN, error: `unknown restaurant: ${String(restaurantId).slice(0, 40)}` };
  }
  if (!Array.isArray(items) || items.length === 0) {
    return { total: NaN, error: 'items must be a non-empty array' };
  }
  const byId = extrasModelInForce(restaurantId, tables) === 'qty';   // B5 commit A: the shadow's pair, else today's literal
  let total = 0;
  for (const it of items) {
    const key = itemPricingKey(it, restaurantId, keyMode);
    const qty = Number(it && it.qty);
    if (!key || !Object.prototype.hasOwnProperty.call(menu, key)) {
      return { total: NaN, error: `unknown menu item: ${String(key).slice(0, 40)}` };
    }
    if (!Number.isInteger(qty) || qty < 1 || qty > 50) {
      return { total: NaN, error: `invalid quantity for ${key}` };
    }
    // Phase 1d Stage 1a — FAIL-CLOSED PRICE VALUE. A usable price is a POSITIVE INTEGER lempira
    // amount. Zero, negative, NaN, non-integer or undefined is a corrupt or tampered value, and the
    // only safe response is to reject the order rather than compute a total from it. Inert on today's
    // data (every live price is a positive integer); it exists so that when the catalog becomes
    // authoritative a portal fat-finger REJECTS instead of silently charging a wrong or zero total.
    // The predicate is byte-identical to the one in factura/pricing.js — see the LOCKSTEP note there.
    const price = menu[key];
    if (!isValidPrice(price)) {
      return { total: NaN, error: `invalid price for ${key}` };
    }
    total += price * qty;
    // la_musa: a non-array `extras` is malformed = tampered (the form always emits an array).
    // x_pizza stays on the silent-coerce path below — the SHARED line is untouched (byte-identical).
    if (byId && it.extras != null && !Array.isArray(it.extras)) {
      return { total: NaN, error: `invalid extras for ${key}` };
    }
    const extras = Array.isArray(it.extras) ? it.extras : [];
    const seenExtraIds = byId ? new Set() : null;
    for (const ex of extras) {
      if (byId) {  // la_musa — id-keyed, qty-aware, standalone (independent of dish qty)
        const eid = extraPricingKey(ex, restaurantId, keyMode);
        if (!eid || !Object.prototype.hasOwnProperty.call(extraPrices, eid)) {
          return { total: NaN, error: `unknown extra: ${String(eid).slice(0, 40)}` };
        }
        if (seenExtraIds.has(eid)) {
          return { total: NaN, error: `duplicate extra ${eid}` };
        }
        seenExtraIds.add(eid);
        const eqty = Number(ex && ex.qty);
        if (!Number.isInteger(eqty) || eqty < 1 || eqty > 50) {
          return { total: NaN, error: `invalid quantity for extra ${eid}` };
        }
        const eprice = extraPrices[eid];                                    // 1d-1a: same fail-closed value rule
        if (!isValidPrice(eprice)) {
          return { total: NaN, error: `invalid price for extra ${eid}` };
        }
        total += eprice * eqty;            // server table only — client ex.price ignored
      } else {  // x_pizza — original name-keyed / count-once logic, verbatim
        const ename = extraPricingKey(ex, restaurantId, keyMode);
        if (!ename || !Object.prototype.hasOwnProperty.call(extraPrices, ename)) {
          return { total: NaN, error: `unknown extra: ${String(ename).slice(0, 40)}` };
        }
        const eprice = extraPrices[ename];                                  // 1d-1a: same fail-closed value rule
        if (!isValidPrice(eprice)) {
          return { total: NaN, error: `invalid price for extra ${ename}` };
        }
        total += eprice;
      }
    }
  }
  return { total, error: null };
}

// Per-line order summary for the reward-card display (name · qty · line cents), stamped on order_tracking for
// the TRACKER (which has no cart). MIRRORS computeServerTotal's per-line arithmetic EXACTLY (same menu/extras
// maps, same key/qty/extras validation) so the displayed cents never drift from the charged total. Cents are
// server-authoritative; the la_musa NAME is the client display string (sanitized — la_musa's menu is id→price
// only, exactly as items_text sources names). Redemption (plan-gate (a)) FOOTS to the DISCOUNTED total: X.
// Pizza discount → a negative "· Recompensa" line (−discount_cents); La Musa add_free → the added item as a
// 0-cents GRATIS line. Any validation miss → null (the tracker fails open to items_text). Display-only.
// redemption: null | { model:'discount', discount_cents:<int>, name:<str> } | { model:'add_free', name:<str> }
function summaryLineName(v, fallback) {
  const s = String(v == null ? '' : v).replace(/[<>]/g, '').trim().slice(0, 80);
  return s || fallback;
}
function summaryLines(items, restaurantId = 'x_pizza', redemption = null, tables = null) {
  const { menu, extraPrices, keyMode } = resolvePriceTables(restaurantId, tables);
  if (!menu || !Array.isArray(items) || items.length === 0) return null;
  const byId = extrasModelInForce(restaurantId, tables) === 'qty';   // B5 commit A: the shadow's pair, else today's literal
  const lines = [];
  for (const it of items) {
    const key = itemPricingKey(it, restaurantId, keyMode);
    const qty = Number(it && it.qty);
    if (!key || !Object.prototype.hasOwnProperty.call(menu, key)) return null;
    if (!Number.isInteger(qty) || qty < 1 || qty > 50) return null;
    // 1d-1a EXTENSION: the same price rule as computeServerTotal, on this function's own fail-open
    // convention (null → the tracker falls back to items_text). Keeps "MIRRORS computeServerTotal"
    // literally true: the same validation set, so a cart that cannot be charged cannot be summarised
    // either — the displayed cents can never be derived from a price the charge rejected.
    if (!isValidPrice(menu[key])) return null;
    let lineL = menu[key] * qty;
    if (byId && it.extras != null && !Array.isArray(it.extras)) return null;
    const extras = Array.isArray(it.extras) ? it.extras : [];
    const seen = byId ? new Set() : null;
    for (const ex of extras) {
      if (byId) {
        const eid = extraPricingKey(ex, restaurantId, keyMode);
        if (!eid || !Object.prototype.hasOwnProperty.call(extraPrices, eid)) return null;
        if (seen.has(eid)) return null; seen.add(eid);
        const eqty = Number(ex && ex.qty);
        if (!Number.isInteger(eqty) || eqty < 1 || eqty > 50) return null;
        if (!isValidPrice(extraPrices[eid])) return null;                 // 1d-1a: same rule, null convention
        lineL += extraPrices[eid] * eqty;
      } else {
        const ename = extraPricingKey(ex, restaurantId, keyMode);
        if (!ename || !Object.prototype.hasOwnProperty.call(extraPrices, ename)) return null;
        if (!isValidPrice(extraPrices[ename])) return null;               // 1d-1a: same rule, null convention
        lineL += extraPrices[ename];
      }
    }
    const name = byId ? summaryLineName(it && it.name, key) : (((labelsOfTables(tables) || {})[key]) || key);   // S1d: a name-keyed line shows its key's current label
    lines.push({ name, qty, cents: lineL * 100, item_key: key });   // S1d: the key that priced the line (additive)
  }
  if (redemption && redemption.model === 'discount' && Number.isInteger(redemption.discount_cents) && redemption.discount_cents > 0) {
    lines.push({ name: summaryLineName(redemption.name, 'Recompensa') + ' · Recompensa', qty: 1, cents: -redemption.discount_cents });   // legacy (unused in v2)
  } else if (redemption && redemption.model === 'add_free') {
    // v2: one 0-cents line per redeemed item (multiset-aware). Accepts items:[{name,qty}] OR a single {name}.
    const freeArr = Array.isArray(redemption.items) ? redemption.items : (redemption.name != null ? [{ name: redemption.name, qty: 1 }] : []);
    for (const f of freeArr) {
      const q = Number(f && f.qty);
      if (!Number.isInteger(q) || q < 1 || q > 50) return null;
      const fk = f && typeof f.item_key === 'string' && f.item_key ? f.item_key : null; const fn = summaryLineName(f && f.name, 'Recompensa'); lines.push({ name: (byId || !fk) ? fn : (((labelsOfTables(tables) || {})[fk]) || fn), qty: q, cents: 0, ...(fk ? { item_key: fk } : {}) });   // added free item → GRATIS; S1d: its key (+ a name-keyed label)
    }
  }
  return lines;
}

module.exports = { PRICING_KEY_STAMP, availIdentityField, defaultKeyMode, effectiveKeyMode, TABLES_KEY_MODE, keyModeOfTables, attachTablesKeyMode, TABLES_PRICING_META, pricingMetaOfTables, attachTablesPricingMeta, TABLES_PAIR, shadowPairOf, attachShadowPair, extrasModelInForce, weekendDecision, TABLES_LABELS, labelsOfTables, attachTablesLabels,
  MENU_BY_RESTAURANT, EXTRA_PRICES, EXTRAS_BY_RESTAURANT, computeServerTotal, itemPricingKey, extraPricingKey, summaryLines,
  resolvePriceTables,   // 1b-1b: the shared PIN-B-asserting table resolver, reused across the redemption graph
  X_PIZZA_WEEKEND_ONLY, hnDayFromMs, weekendOnlyViolation,
};
