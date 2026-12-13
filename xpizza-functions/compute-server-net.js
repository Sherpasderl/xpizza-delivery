'use strict';
// ---------------------------------------------------------------------------
// Portal 1C Task 1 — computeServerNet: THE SINGLE NET COMPUTATION.
//
// The quote-issuer, createOrder and chargeOnlineOrder will all call this (Tasks 3/4/5), so that the
// number a customer CONFIRMS and the number they are CHARGED come from one place rather than from
// three compositions that agree until one of them is edited. 1B proved the server never takes a price
// from the client; 1C is about the server agreeing with itself.
//
// 🔴 THIS CHANGES NO CHARGED VALUE. It consolidates; it does not re-price. Everything below either
// calls the existing money code or arranges its output — there is no new arithmetic on the money path,
// and compute-server-net.test.js holds it to that against real carts on both brands.
//
// THE THREE THINGS THAT WERE VERIFIED AGAINST THE SOURCE RATHER THAN ASSUMED, because each would have
// been a plausible-looking wrong answer:
//
//   1. THE UNIT. computeServerTotal returns LEMPIRA (`total += price * qty` over table prices,
//      menu-pricing.js). orderBreakdownCents is what multiplies by 100. A net that returned lempira
//      while calling itself `_cents` would be 100x wrong in a way that does not look absurd in a log,
//      because L680 and 68000 centavos are both ordinary numbers.
//
//   2. FISCAL IS NOT AN ADDEND. ISV 15% is tax-INCLUSIVE (order-money.js): the menu price IS what the
//      customer pays, and the tax is broken OUT of the total. The task described the net as
//      "base − reward + delivery + fiscal"; adding fiscal_cents would double-charge the tax on every
//      x_pizza order. It is reported as a COMPONENT OF the net, never added to it.
//
//   3. add_free DOES NOT DISCOUNT. Today's only redemption model adds a free line and carries a fiscal
//      rebaja; `discount_cents: 0` in rewards-redeem-pricing.js, and the customer-facing quote shows
//      savings separately. So a reward-active net today EQUALS the paid-cart net, and
//      reward_discount_cents is 0. That 0 is DERIVED from the reward path's own total rather than
//      assumed, so if a discounting model is ever added the discount flows through here with no edit.
//
// ONE REWARD COMPUTATION. The discount is not re-derived: applyRedemptionToPricing is called and its
// total_cents is used. `reward` is the RESOLVED redemption (what that function consumes — `{ok, model,
// freeItems}`), not the raw client payload; turning a client payload into a resolved redemption is a
// separate server-side step that already exists upstream, and duplicating it here would be the second
// source of truth this task exists to prevent.
// ---------------------------------------------------------------------------
const { computeServerTotal } = require('./menu-pricing');
const { orderBreakdownCents } = require('./order-money');
const { applyRedemptionToPricing } = require('./rewards-redeem-pricing');
const { isServerDeliveryCtx, netDeliveryCents, tipCentsOf } = require('./delivery/delivery-pricing'); const OP = require('./marketing/offer-price');   // S3a envío; S2 tip · MARKETING (PLAN-5f-marketing-price): the restaurant offer — a server ctx, never a request field

/* The delivery slot, computed HERE from server-side context. The client never supplies a fee: S3a's
   `deliveryContext` is the SERVER's envío (delivery/delivery-pricing.js quoteDelivery, from Sherpa config + hub +
   pin), recognised by identity (isServerDeliveryCtx — a JSON object from a request can never be one), and a caller
   that passes anything else, amount or not, is ignored, which is the point. The slot is the NET envío the customer
   pays: max(0, delivery − free-delivery promo). No context (a restaurant not activated for envío) → 0, as before S3. */
function deliveryCentsFor(deliveryContext /* , rid */) {
  if (!deliveryContext) return 0;
  return isServerDeliveryCtx(deliveryContext) ? netDeliveryCents(deliveryContext) : 0;
}

/* S2 (PLAN-capp-S2-r4 §3.1): the tip rides the SAME server ctx (delivery-pricing withTip — a request body can never mint one)
   and joins the net EXACTLY ONCE, after the envío. No tip → 0 → the net and the components are byte-identical. */
function tipCentsFor(deliveryContext) {
  return isServerDeliveryCtx(deliveryContext) ? tipCentsOf(deliveryContext) : 0;
}

function computeServerNet({ items, reward = null, deliveryContext = null, rid, tables = null, offer = null }) {
  require('./pricing-shadow').noteNetArgs(items, { reward, deliveryContext, offer });   // B5 commit A: the pricing shadow recomputes THIS net with these inputs (a hidden note on the cart array; never throws)
  // BASE — the same recompute createOrder does, from the same tables. An unpriceable cart stops here
  // and returns an error with NO total: pricing an unknown item as free would make a tampered name the
  // cheapest possible attack, which is the 1B charge-boundary lesson.
  const base = computeServerTotal(items, rid, tables);
  if (base.error) return { error: base.error };
  /* (There was a Number.isFinite check on base.total here. It is gone because the safe-integer sweep
     below strictly subsumes it: an Infinity total converts to Infinity centavos and is rejected there,
     with a more specific error. Keeping it would have meant carrying a mutant nothing can distinguish —
     and a documented-equivalent that is actually redundant is a trap this project has already been
     caught by once. One guard, in the place that catches every route to a bad number.) */

  const baseBreakdown = orderBreakdownCents(base.total, rid);
  const base_cents = baseBreakdown.total_cents;

  // REWARD — routed, never re-derived. A redemption the reward path refuses is an ERROR rather than a
  // silent full-price charge: a customer who believes a reward is attached and is billed as though it
  // is not has been surprised in the direction that costs them money.
  let netAfterReward = base_cents;
  let fiscal_cents = baseBreakdown.tax_cents;
  if (reward) {
    const priced = applyRedemptionToPricing({ items, restaurantId: rid, redemption: reward, totalLempiras: base.total, tables });
    if (!priced || priced.ok !== true) return { error: (priced && priced.error) || 'reward_unpriceable' };
    netAfterReward = priced.total_cents;
    fiscal_cents = priced.tax_cents;
  } else if (OP.discountOf(offer) > 0) { const ob = OP.foodBreakdown(base.total, rid, offer); netAfterReward = ob.total_cents; fiscal_cents = ob.tax_cents; }   // MARKETING: the ONE food breakdown with the offer (the recorded-total sites call the same function); a reward ⇒ no offer
  const offer_discount_cents = reward ? 0 : OP.discountOf(offer); const reward_discount_cents = base_cents - netAfterReward - offer_discount_cents;

  const delivery_cents = deliveryCentsFor(deliveryContext, rid);
  const tip_cents = tipCentsFor(deliveryContext);
  const net_total_cents = netAfterReward + delivery_cents + tip_cents;

  /* The provenance breakdown for the quote token. Deliberately NOT split into items vs extras:
     computeServerTotal returns one total and does not separate them, so a split would have to be
     recomputed here — a second arithmetic path over the same money, which is exactly what this
     function exists to remove. base_cents is the honest granularity. */
  /* 🔴 NOTHING LEAVES HERE THAT IS NOT A SAFE INTEGER NUMBER OF CENTAVOS.
     A corrupt catalog — not a live price, but a portal fat-finger or a bad publish — can put an absurd
     price in the table, and the failure is quiet: computeServerTotal reports {total: 1e308, error:
     null} because 1e308 is a perfectly finite number, so the base-total guard above never fires. The
     damage happens one line later, at the CENTS conversion: 1e308 * 100 overflows to Infinity, and the
     tax split (total - total/1.15) then evaluates to NaN. A net of Infinity or NaN must never reach a
     quote token or a charge comparison — Infinity compares equal to nothing and NaN compares equal to
     NOTHING INCLUDING ITSELF, so a downstream "does the charge match the quote?" check would silently
     answer no, or a token would carry a value no arithmetic can verify.
     SAFE INTEGER rather than merely finite, deliberately: 1e306 lempira converts to 1e308 centavos,
     which IS finite and would pass a Number.isFinite guard while being unusable — past 2^53 a value
     cannot round-trip, and money that cannot round-trip is not money. Every component is checked, not
     just the net, because the components go into the token's provenance breakdown and a NaN there is
     a fact nobody can later verify. */
  const out = { net_total_cents, base_cents, reward_discount_cents, delivery_cents, fiscal_cents, tip_cents, offer_discount_cents };
  for (const k of Object.keys(out)) {
    if (!Number.isSafeInteger(out[k])) return { error: `non_finite_${k}` };
  }

  return {
    net_total_cents,
    components: { base_cents, reward_discount_cents, delivery_cents, fiscal_cents, ...(tip_cents > 0 ? { tip_cents } : {}), ...(offer_discount_cents > 0 ? { offer_discount_cents } : {}) },   // S2: tip_cents only when > 0 · marketing: offer_discount_cents only when > 0 (OFF byte-identical)
  };
}

module.exports = { computeServerNet };
