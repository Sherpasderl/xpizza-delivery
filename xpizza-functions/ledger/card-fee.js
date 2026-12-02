'use strict';
// THE card fee split (standing rule 18; advisor 11-28: ONE source) — the restaurant bears only the FOOD share of the processor fee,
// floor(fee × food / total); Sherpa absorbs the rest (envío + tip + the rounding remainder). PURE, integers only. Every booking of a
// processor fee — the BAC settlement of an online card order and the BAC match of a card-at-door receipt (PAYOUTS S4) — goes through
// feeSplit; nothing else computes a fee share.
const int = (x) => Number.isSafeInteger(x);
// ⇒ { restaurant, sherpa } | null (malformed: a fee < 0, a total ≤ 0, food outside [0, total])
function feeSplit(feeCents, foodCents, totalCents) {
  if (!int(feeCents) || feeCents < 0 || !int(totalCents) || totalCents <= 0 || !int(foodCents) || foodCents < 0 || foodCents > totalCents) return null;
  // BigInt so fee × food can never lose precision, whatever the amounts
  const restaurant = Number((BigInt(feeCents) * BigInt(foodCents)) / BigInt(totalCents));
  return { restaurant, sherpa: feeCents - restaurant };
}
module.exports = { feeSplit };
