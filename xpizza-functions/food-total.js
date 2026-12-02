'use strict';
// THE food total (one definition): the food the customer paid = total − NET envío − tip, NET envío = delivery − min(promo, delivery).
// Used by the shadow ledger (ledger/projector.js re-exports foodParts) AND the delivery-PIN decision (PLAN-capp-v6-gaps-r4 V-6).
// `subtotal_cents` is NOT food (it is the ISV-net of the whole total, order-money.js). Pure.
const int = (x) => Number.isSafeInteger(x);
const pos = (x) => (int(x) && x > 0 ? x : 0);
// the ledger snapshot shape: { total_cents, tip_cents, envio: { delivery_cents, promo_discount_cents } }
function foodParts(alloc) {
  const total = pos(alloc.total_cents); const tip = pos(alloc.tip_cents); const env = alloc.envio || {};
  const gross = pos(env.delivery_cents); const promo = Math.min(pos(env.promo_discount_cents), gross); const netEnv = gross - promo;
  return { total, tip, env, gross, promo, netEnv, food: total - netEnv - tip };
}
module.exports = { foodParts };
