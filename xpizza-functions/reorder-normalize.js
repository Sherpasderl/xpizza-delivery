'use strict';

// P3 reorder recipe — shared pure normalizer. Mirrors computeServerTotal's per-restaurant matching
// (menu-pricing.js itemPricingKey: x_pizza keys by item.name, la_musa by item.id). Produces a
// MENU-ALLOWLISTED recipe: every item key + option key is validated against the CURRENT menu; anything
// the menu doesn't recognize is DROPPED, never stored. NO raw client names/prices are persisted (they
// would be an XSS/trust vector) — only menu-recognized keys + qty. Display uses the sanitized
// items_text; reorder re-resolves today's name/price from the menu by key. Guest/empty/malformed → [].
const { itemPricingKey, extraPricingKey, resolvePriceTables, shadowPairOf, extrasModelInForce, effectiveKeyMode } = require('./menu-pricing');
const { isValidPrice } = require('./price-valid');   // the ONE price-validity rule (the pricer's own)

const MAX_LINES = 100;   // bounded to a real order's line count (defensive cap)
// a recipe option's KEY, whichever of its two forms holds it — the ONE reader, shared by the recipe writer and the price snapshot
const optionKey = (o) => (o.name !== undefined ? o.name : o.id);

// 2a Task 7 — the allowlist is the CATALOG's menu, not the in-code one. A recipe is a stored artifact
// with a long life, so an allowlist frozen at deploy time outlives the edit that invalidated it: a dish
// the merchant adds is silently dropped from every recipe (the customer reorders and the line is just
// gone), and a dish they retire keeps being minted into new ones.
//
// `tables` are the guarded, restaurant-TAGGED catalog tables, threaded in exactly like every other
// pricing seam; resolvePriceTables asserts the tag (PIN B). Omitted ⇒ the in-code tables, which is
// today's exact behaviour — a reorder recipe is never worth failing an order over, and the allowlist
// still fails CLOSED either way: an unrecognized key is dropped, never persisted.
function normalizeReorderItems(bodyItems, restaurantId, tables = null) {
  const { menu, extraPrices, keyMode } = resolvePriceTables(restaurantId, tables);   // PIN B asserts the tag
  if (!menu || !Array.isArray(bodyItems)) return [];
  const sp = shadowPairOf(tables); const byId = extrasModelInForce(restaurantId, tables) === 'qty';   // la_musa extras are id-keyed/qty-aware; x_pizza name-keyed/count-once (B5 commit A: the shadow's pair, else today's literal)
  const out = [];
  for (const it of bodyItems) {
    if (out.length >= MAX_LINES) break;
    const key = itemPricingKey(it, restaurantId, keyMode);
    if (!key || !Object.prototype.hasOwnProperty.call(menu, key)) continue;   // unknown item → drop
    const qty = Number(it && it.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 50) continue;              // invalid qty → drop
    const line = { key, qty };
    const extras = Array.isArray(it && it.extras) ? it.extras : [];
    let opts = [];
    if (byId) {
      // la_musa — id-keyed, qty-aware, standalone; dedup by id (already faithful)
      const seen = new Set();
      for (const ex of extras) {
        const eid = extraPricingKey(ex, restaurantId, keyMode);
        if (!eid || !Object.prototype.hasOwnProperty.call(extraPrices || {}, eid) || seen.has(eid)) continue;
        const eqty = Number(ex && ex.qty);
        if (!Number.isInteger(eqty) || eqty < 1 || eqty > 50) continue;
        seen.add(eid);
        opts.push({ id: eid, qty: eqty });
      }
    } else {
      // x_pizza — the form emits ONE extras-array entry per instance-extra and computeServerTotal prices
      // extraPrices[name] once PER ENTRY (no server dedup) → a name on N pizza instances is priced ×N. So
      // COUNT occurrences per recognized name (Option 3 fix — the old dedup-once lost this multiplicity).
      // count is bounded to the item qty: an extra can't be on more instances than there are pizzas.
      const counts = {};
      for (const ex of extras) {
        const ename = extraPricingKey(ex, restaurantId, keyMode);
        if (!ename || !Object.prototype.hasOwnProperty.call(extraPrices || {}, ename)) continue;
        counts[ename] = (counts[ename] || 0) + 1;
      }
      opts = Object.keys(counts).map((name) => ({ name, count: Math.min(counts[name], qty) }));
    }
    /* B5 (PLAN r4 §2) — the option's FIELD follows the KEY MODE, because the one reader of a stored recipe (the customer app)
       matches { name, count } by NAME and { id, qty } by ID; the NUMBER above follows the extras model; the VALUE is the pricing
       key. The two live pairs already write their own form (name + count_once ⇒ { name, count }; id + qty ⇒ { id, qty }); only
       id + count_once changes — an id is never stored in the field called `name`. Commit A: under the shadow's pair only. */
    if (sp) opts = opts.map((o) => { const k = optionKey(o); const num = o.qty !== undefined ? o.qty : o.count; return effectiveKeyMode(restaurantId, sp.key_mode) === 'id' ? { id: k, qty: num } : { name: k, count: num }; });
    if (opts.length) line.options = opts;
    out.push(line);
  }
  return out;
}

/* 1D D4-b §D — the CANONICAL counterpart, DORMANT (no caller in D4-b): the same allowlisted lines, re-derived with
   ONLY their keys substituted by ck(kind, cid) through the request's usable D4-a context (§B.5). Returns
   { ok, lines } or { ok:false } — a recipe is never worth failing an order over, so a D4-c caller would drop to
   no recipe, never to a legacy recipe mislabelled canonical. */
function normalizeReorderItemsCanonical(bodyItems, restaurantId, tables, context) {
  return require('./catalog/canonical-binding').canonicalRecipeLines(normalizeReorderItems(bodyItems, restaurantId, tables), context);
}

module.exports = { normalizeReorderItems, normalizeReorderItemsCanonical };

/* S-D (PLAN §S-D) — the reorder PRICE SNAPSHOT: an additive sibling of the recipe (recipe_format is NOT bumped), captured from the
   COMMITTED prices when the recipe is first written and copied verbatim afterwards (materialize / claim never re-price).
     { v:2, lines:[{ unit_cents, line_cents, extras? }] }  — aligned 1:1 with the recipe lines normalizeReorderItems keeps
   unit_cents = the dish's menu price; line_cents = the line EXACTLY as charged. ONE pricer, untouched: line_cents is the existing
   computeServerTotal on a ONE-LINE cart — its loop carries no state across lines (per-line validation, per-line extras dedup, a plain
   running sum), so Σ line_cents === the cart's charged subtotal (proven over a generated corpus for both brands). x_pizza extras
   count once per entry, la_musa extras by their own qty — whatever computeServerTotal charges. The pairing is single-pass: each body
   line is normalized on its own (normalizeReorderItems carries no cross-line state either, only the MAX_LINES cap, applied here) and
   priced on its own, so a dropped line drops from BOTH. Any line the pricer refuses ⇒ NO snapshot at all (never a partial one — the
   client's generic disclosure covers it; a charged cart always prices). Client price fields on the body are never read.
   PLAN-3a-capp-member-reads (4) R2.7 — v:2: each line also carries `extras: [{ k, c }]` — k = the recipe option key VERBATIM (the extra's
   name or id, whichever the brand's tables key by, as DATA: a VALUE, never an RTDB key, so a catalog-valid name like «Salsa BBQ.» or «Queso/Cheddar» always
   persists), c = that extra's PER-UNIT price in cents from the SAME committed tables (never × count / qty: the reader applies the brand's
   multiplicity), in the recipe's option order. OMITTED when the line has no options (RTDB drops an empty array: absence = no extras).
   An invalid extra price (the pricer's own isValidPrice) ⇒ that line is unpriced ⇒ NO snapshot. The snapshot is informational: no
   pricer reads it, and every charged total is unchanged. */
function normalizeReorderItemsWithPrices(bodyItems, restaurantId, tables = null) {
  const { menu, extraPrices } = resolvePriceTables(restaurantId, tables);   // PIN B asserts the tag
  if (!menu || !Array.isArray(bodyItems)) return { items: [], snapshot: null };
  const items = [];
  const lines = [];
  let priced = true;
  let truncated = false;
  for (const it of bodyItems) {
    const one = normalizeReorderItems([it], restaurantId, tables);
    if (one.length !== 1) continue;
    if (items.length >= MAX_LINES) { truncated = true; break; }   // the recipe is capped; the CHARGE is not (Codex S-D r1)
    items.push(one[0]);
    const unit = menu[one[0].key];
    const r = require('./menu-pricing').computeServerTotal([it], restaurantId, tables);
    if (r.error || !Number.isInteger(r.total) || !Number.isInteger(unit)) { priced = false; continue; }
    const opts = Array.isArray(one[0].options) ? one[0].options : [];
    const extras = opts.map((o) => { const k = optionKey(o); const p = (extraPrices || {})[k]; return isValidPrice(p) ? { k, c: p * 100 } : null; });
    if (extras.some((e) => e === null)) { priced = false; continue; }
    lines.push({ unit_cents: unit * 100, line_cents: r.total * 100, ...(extras.length ? { extras } : {}) });
  }
  // a TRUNCATED recipe ⇒ NO snapshot (Σ line_cents would no longer equal the charge; the client's generic disclosure covers it)
  return { items, snapshot: priced && !truncated && items.length > 0 ? { v: 2, lines } : null };
}
// the snapshot alone (the online pending writer's insert-only hunk: reorder_items itself is written by the unchanged base line)
function reorderPriceSnapshot(bodyItems, restaurantId, tables = null) {
  return normalizeReorderItemsWithPrices(bodyItems, restaurantId, tables).snapshot;
}
module.exports.normalizeReorderItemsWithPrices = normalizeReorderItemsWithPrices;
module.exports.reorderPriceSnapshot = reorderPriceSnapshot;
