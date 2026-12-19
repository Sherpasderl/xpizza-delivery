'use strict';

// Rewards Redemption v2 — shared redemption INTAKE decision for cash createOrder AND online chargeOnlineOrder.
// Extracted (like cancelOrderCore) so the emulator drives the real money-path wiring without the Express stack.
// Enforces the LOCKED authorization precondition, the ≥1-OTHER-PAID-item anti-abuse guard, computes the reward
// SERVER-SIDE, availability-gates every free item, and RESERVES the hold — all before the order is written.
// ALL-OR-NOTHING: any failure returns { ok:false, status, body } and no reserve stands.
//
// v2 is ADD-FREE for both brands and MULTISET-aware for La Musa. On success prepareRedemption returns
// { ok:true, redemption, canonical, priced, itemsText, freeName, freeItems, redemptionFp }:
//   canonical    — stamp onto orders/{id}/redemption (single-item for X. Pizza, multiset for La Musa)
//   priced       — breakdown + factura lines + free_lines[] for the order write (total UNCHANGED)
//   itemsText    — items_text with every free line appended ( ' | ' delimited — KDS rail-count-safe )
//   freeItems    — [{ item_id, qty, price_cents, name, cost_pts? }] for the summary/quote render
//   redemptionFp — canonical-set hash, folded into the order fingerprint (design-gate refinement #2)
const { computeRedemption, redemptionFingerprint } = require('./rewards-redeem');
const { requireTables } = require('./catalog/pricing-tables');   // 1b-1b GRILL-FIX #2 — the hard contract
const { applyRedemptionToPricing } = require('./rewards-redeem-pricing');
const { issueQuote } = require('./quote-issue');   // 1C Task 3 — the ONE quote issuer, shared with quoteOrder
const { reserveRedemption } = require('./rewards-reserve');
const { REDEMPTION_CONFIG_VERSION, redemptionEnabled } = require('./rewards-redeem-config');
const { checkItemAvailability } = require('./availability-gate');
const { orderFingerprint } = require('./pixelpay-charge');
const { computeServerTotal, keyModeOfTables } = require('./menu-pricing');

// Mirrors index.js sanitizeText — the free-item display NAME is client text; price + eligibility are
// server-derived from the id, so the name is display-only.
function sanitizeName(v, maxLen = 80) {
  const s = (v == null ? '' : String(v)).replace(/[<>]/g, '').replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

// Compose the order-fingerprint `extra` — the scheduled extra AND (design-gate #2) the redemption-set hash, so a
// swapped redeemed set re-fingerprints the payment. Order-stable (redemptionFp derives from the sorted canonical).
function fingerprintExtra(schedExtra, redemptionFp) {
  return [schedExtra || '', redemptionFp ? `rf:${redemptionFp}` : ''].filter(Boolean).join('|');
}

// Build the display-name map from the client redeem request (names are display-only; server owns price/eligibility).
function nameMapFrom(redeem) {
  const m = {};
  if (redeem && Array.isArray(redeem.items)) for (const e of redeem.items) { if (e && e.id) m[e.id] = sanitizeName(e.name || e.id, 80); }
  if (redeem && redeem.item_id) m[redeem.item_id] = sanitizeName(redeem.name || redeem.item_id, 80);   // x_pizza single (name === menu key)
  return m;
}

async function prepareRedemption(db, { redeem, items, restaurantId, itemsText, totalLempiras, customerUid, tables, eligible = null }) {
  requireTables('prepareRedemption', restaurantId, tables);   // GRILL-FIX #2: hard contract — no silent code fallback
  if (!customerUid) return { ok: false, status: 401, body: { error: 'login_required', detail: 'redemption requires a verified account' } };
  if (!(await redemptionEnabled(db, customerUid))) return { ok: false, status: 409, body: { error: 'rewards_disabled' } };

  // Anti-abuse (design-gate #3 / §1c) — BEFORE compute/reserve: a reward applies ONLY if the PAID cart has ≥1
  // item of real value (the free item can never be the whole order). Computed from the server-priced submitted
  // cart only — never client totals, never the reward's free lines. An empty paid cart → needs_paid_item.
  if (!Array.isArray(items) || items.length === 0) return { ok: false, status: 409, body: { error: 'needs_paid_item' } };
  const paid = computeServerTotal(items, restaurantId, tables);
  if (paid.error) return { ok: false, status: 400, body: { error: 'bad_cart' } };                        // malformed / tampered cart
  if (!(Number(paid.total) > 0)) return { ok: false, status: 409, body: { error: 'needs_paid_item' } };

  const redemption = computeRedemption({ redeem, items, restaurantId, tables, eligible });                                 // server-computed reward (never trusts client price/cost/id)
  if (!redemption.ok) return { ok: false, status: 409, body: { error: 'redemption_invalid', reason: redemption.reason } };

  // Enrich every free item with a sanitized display name (for items_text / summary / quote).
  const nameMap = nameMapFrom(redeem);
  const freeItems = redemption.freeItems.map((fi) => ({
    item_id: fi.item_id, qty: fi.qty, price_cents: fi.price_cents,
    name: require('./catalog/paid-text').freeLineLabel(tables, fi.item_id) != null ? sanitizeName(require('./catalog/paid-text').freeLineLabel(tables, fi.item_id), 80) : (require('./catalog/mint-opaque').OPAQUE_SYNTAX.test(fi.item_id) && typeof (require('./menu-pricing').labelsOfTables(tables) || {})[fi.item_id] === 'string') ? sanitizeName(require('./menu-pricing').labelsOfTables(tables)[fi.item_id], 80) : (nameMap[fi.item_id] || sanitizeName(fi.item_id, 80)),   // S2b: an affected extra's server label; MINT: a minted key names its version label (the factura's rule); others as before
    ...(fi.cost_pts != null ? { cost_pts: fi.cost_pts } : {}),
  }));

  // 86-gate EVERY free item (x_pizza key = name, la_musa key = id → pass both; itemPricingKey picks per brand).
  const gateItems = freeItems.map((fi) => ({ id: fi.item_id, name: fi.item_id, qty: fi.qty }));
  const freeGate = await checkItemAvailability(db, gateItems, restaurantId, keyModeOfTables(tables));
  if (freeGate.blocked && freeGate.blocked.length > 0) return { ok: false, status: 409, body: { error: 'reward_unavailable', blocked: freeGate.blocked } };

  // Append every free line to items_text ( ' | ' delimiter — rail-count-safe; renders inline on WhatsApp + its
  // own KDS card ). The free items are DISPLAY/kitchen lines only; they NEVER enter order.items (the earn base),
  // so an add-free item earns zero (design-gate refinement #7).
  const appends = freeItems.map((fi) => ` | ${fi.qty}x ${fi.name} (Recompensa)`).join('');
  const outText = `${itemsText}${appends}`;
  const freeName = (freeItems[0] && freeItems[0].name) || null;

  const priced = applyRedemptionToPricing({ items, restaurantId, redemption, totalLempiras, tables });            // fail-closed reconciling lines (total unchanged)
  if (!priced.ok) return { ok: false, status: 409, body: { error: 'redemption_pricing_failed' } };

  return { ok: true, redemption, canonical: redemption.canonical, priced, itemsText: outText, freeName, freeItems,
    redemptionFp: redemptionFingerprint(redemption.canonical) };
}

// Combined intake for the CASH path (createOrder): prepare + reserve (bound to the order fingerprint + set hash).
/* PLAN-A A8a step 1: `paidTextFull` (the untruncated sanitized paid text) builds the 'a8' candidate — the same reward
   append over it — so the reservation's OWN text-version marker selects the binding (rewards-reserve); `writeMode` is the
   request's (A-1: always legacy). The result carries `textVersion` and the SELECTED composed text, so the caller writes
   the order with the binding the reservation holds. Absent `paidTextFull` → today's call exactly. */
async function resolveRedemptionForOrder(db, { redeem, items, restaurantId, orderId, customerUid, itemsText, totalLempiras, schedExtra, now, tables, eligible = null, context = null, paidTextFull = null, writeMode = 'legacy' }) {
  requireTables('resolveRedemptionForOrder', restaurantId, tables);   // GRILL-FIX #2
  const prep = await prepareRedemption(db, { redeem, items, restaurantId, itemsText, totalLempiras, customerUid, tables, eligible });
  if (!prep.ok) return prep;
  const fp = orderFingerprint(orderId, prep.priced.total_cents, prep.itemsText, fingerprintExtra(schedExtra, prep.redemptionFp));   // bind hold to THIS order + redeemed set
  const a8Text = typeof paidTextFull === 'string' ? `${paidTextFull}${prep.itemsText.slice(String(itemsText == null ? '' : itemsText).length)}` : null;
  const a8Fp = a8Text != null ? orderFingerprint(orderId, prep.priced.total_cents, a8Text, fingerprintExtra(schedExtra, prep.redemptionFp)) : null;
  const rr = await reserveRedemption(db, { uid: customerUid, rid: restaurantId, orderId, cost: prep.redemption.cost,
    canonical: prep.canonical, orderFingerprint: fp, configVersion: REDEMPTION_CONFIG_VERSION, now,   // atomic Σ-cost debit, idempotent
    ...(a8Fp != null ? { a8OrderFingerprint: a8Fp, writeMode } : {}),
    /* 1D D4-b §A.6: consulted only for a canonical-tagged reservation record. This path is reached only for a NEW
       order (an existing order_id returns at createOrder's idempotency check), so the order binding selected for
       this request is the legacy `fp` — a canonical record therefore conflicts, exactly as §A.6 specifies. */
    canonicalBinding: () => require('./catalog/canonical-binding').canonicalReservationBindingFp({
      redemption: prep.redemption, context, selectedOrderBinding: fp, configVersion: REDEMPTION_CONFIG_VERSION }) });
  if (!rr.ok) return { ok: false, status: 409, body: { error: 'redemption_reserve_failed', reason: rr.reason } };

  /* `redemption` and `redemptionFp` are surfaced for 1C's charge gate: the token was issued over the
     resolved redemption the QUOTE path produced (prep.redemption), so the gate must bind the identical
     object here or the fingerprints cannot match. Both already exist on prep — this returns the fact
     rather than letting the charge side reconstruct a second copy of it. */
  const a8Selected = rr.selected_text_version === 'a8';
  return { ok: true, canonical: prep.canonical, priced: prep.priced, itemsText: a8Selected ? a8Text : prep.itemsText,
    ...(a8Selected ? { textVersion: 'a8' } : {}),
    redemption: prep.redemption, redemptionFp: prep.redemptionFp,
    ownsHold: (rr.action === 'created' || rr.action === 're_reserved'), freeName: prep.freeName, freeItems: prep.freeItems };
}

// quoteRedemptionCore (read-only preview for the checkout review) — SAME flow as intake (uid-first gate → priced
// cart → compute / 86 / price / paid-item guard) + a READ-ONLY available projection (balance − reserved ≥ Σcost).
// NO reserve, NO write, NO side effects. Returns the v2 shape: free_items[] + total_cost + remaining + savings.
async function quoteRedemptionCore(db, { redeem, items, restaurantId, customerUid, tables, eligible = null, deliveryContext = null, quoteKey = undefined }) {
  requireTables('quoteRedemptionCore', restaurantId, tables);   // GRILL-FIX #2
  if (!customerUid) return { ok: false, status: 401, body: { error: 'login_required' } };
  const { total, error: totalError } = computeServerTotal(items, restaurantId, tables);   // quote↔order parity: same source
  if (totalError) return { ok: false, status: 400, body: { error: 'bad_cart' } };
  const prep = await prepareRedemption(db, { redeem, items, restaurantId, itemsText: '', totalLempiras: total, customerUid, tables, eligible });
  if (!prep.ok) return prep;
  const node = (await db.ref(`user_rewards/${customerUid}/${restaurantId}`).get()).val() || {};
  const available = (Number(node.balance) || 0) - (Number(node.reserved) || 0);
  const cost = prep.redemption.cost;
  if (available < cost) return { ok: false, status: 409, body: { error: 'redemption_reserve_failed', reason: 'insufficient' } };
  const p = prep.priced;
  const savings_cents = prep.freeItems.reduce((s, fi) => s + (Number(fi.price_cents) || 0) * (Number(fi.qty) || 1), 0);
  /* 1C Task 3 — the SIGNED quote for a reward-active cart, issued through the SAME issuer the
     non-redemption quote uses, so the net signed here is byte-identical to the one Tasks 4/5 will
     recompute at the charge.
     🔴 THE REWARD'S PROVENANCE COMES FROM THE RESOLVED REDEMPTION, NOT FROM THE NET. Task 1 measured
     that a la_musa reward is net-invariant — add_free adds a free line rather than discounting, and
     la_musa has no ISV split — so the amount cannot distinguish a reward-active cart from its plain
     twin. prep.redemption is the object the CHARGE path resolves too, and prep.redemptionFp is its
     stable reference; both go into the token so issuer and verifier bind the identical reward. */
  const issued = issueQuote({ items, reward: prep.redemption, redemptionRef: prep.redemptionFp,
    rid: restaurantId, tables, customerId: customerUid, deliveryContext, nowMs: Date.now(), key: quoteKey });   // S3a: envío (null = not activated); key: the caller's quoteKey() (index.js) — no usable key ⇒ no token

  return { ok: true, discount_cents: p.discount_cents, total_cents: p.total_cents, subtotal_cents: p.subtotal_cents, tax_cents: p.tax_cents,
    free_items: prep.freeItems.map((fi) => ({ item_id: fi.item_id, qty: fi.qty, name: fi.name, price_cents: fi.price_cents })),
    free_item: { name: prep.freeName || null },   // back-compat singular (first item)
    total_cost: cost, remaining: available - cost, savings_cents,
    ...(issued.ok ? { net_total_cents: issued.net_total_cents } : {}),
    ...(issued.ok && issued.quote_token ? { quote_token: issued.quote_token } : {}),
    ...require('./delivery/delivery-wire').quoteFields(deliveryContext) };   // S3a envío block (absent when not activated); S2 §3.6: + the public { from_cents, max_km }, ONE builder with quoteOrder
}

module.exports = { prepareRedemption, resolveRedemptionForOrder, quoteRedemptionCore, fingerprintExtra };
