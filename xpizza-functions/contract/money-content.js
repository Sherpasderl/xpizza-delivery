/* money-content.js — the content lock (A) for the driver freeze retirement.
 *
 * Pins, by NORMALIZED AST (offset-independent, NON-transitive), the money CONSUMER / WRITER / GATE surfaces and
 * the math-input helpers that live OUTSIDE the pure cash-helpers module (which the closure lock B covers). These
 * are the index.html / single-order-view / SDK / driver-complete money functions Codex #295 named: whose cash is
 * counted, when a close is safe, the submit/double-submit/server-ack, the pay display, the day/cutover boundary,
 * and the attribution writer. Pinning each INDIVIDUALLY (not transitively) keeps the lock tight — a non-money UI
 * edit elsewhere in index.html does not trip it — while a change to any money surface (including it adding a call)
 * does. The cross-module wiring is also pinned: the set of names index.html imports from cash-helpers.js.
 *
 * Reuses money-closure.js's parse/loadModules/astHash so A and B read from ONE parse of source.
 */
'use strict';
const { loadModules, astHash } = require('./money-closure.js');

// money-surface-inventory.md ▢ (+ the ⟲ math helpers that live outside cash-helpers). "module#name".
const A_SURFACES = [
  // index.html inline module — cuadre DISPLAY / SUBMIT / GATES
  'index.html#renderCuadreReceipt', 'index.html#finalizeEndShift', 'index.html#onCuadreConfirm',
  'index.html#shiftIdentity', 'index.html#identityMatches', 'index.html#cuadreConfirmFootHtml',
  'index.html#cuadreEarnCardHtml',
  // index.html — earnings display + the day boundary feeding the cash window
  'index.html#renderGanancias', 'index.html#drv2InjectInterludeEarn', 'index.html#drv2InjectResumenEarn',
  'index.html#hnDayStartMs', 'index.html#HN_OFFSET_MS',
  // index.html — the platform pay-rate LISTENER + the earnings readers that compute driver pay from the rate
  // (advisor 2026-11-24: driver pay is money). DERIVED from source (derive-rate-money.js, AST-precise): every
  // top-level inline-module fn that references the rate DATA (driverRateEntries / window.PayRate / PayRate.<x>);
  // a bare call to the subscribe/unsubscribe managers does NOT qualify (boot glue). renderGanancias +
  // drv2InjectResumenEarn are already pinned above.
  'index.html#subscribeDriverRate', 'index.html#drv2DayEarned', 'index.html#drv2EarnRateFor', 'index.html#drv2PracticaPayHint',
  // single-order-view.js — pay display + the single-order (accept/pickup) card
  'single-order-view.js#svPay', 'single-order-view.js#singleOrderCardHtml',
  // stacked-view.js — the stacked/queue money RENDER surfaces. DERIVED from source (derive-stacked-money.js): every
  // top-level fn that references a B member (collectionFor/paymentRowHtml/queuePayHtml) OR renders an amount
  // (advisor 2026-11-24, "don't hand-pick"). Pins the bodies the old slice2 byte-freeze used to cover.
  'stacked-view.js#payPhrase', 'stacked-view.js#vueltoLine', 'stacked-view.js#activeCardHtml',
  'stacked-view.js#reviewPayRowHtml', 'stacked-view.js#queueHtml', 'stacked-view.js#queueDetailHtml',
  'stacked-view.js#incomingBannerHtml', 'stacked-view.js#interludeHtml', 'stacked-view.js#deliverySummaryHtml',
  'stacked-view.js#cierreRechazadoHtml', 'stacked-view.js#cancelBannerHtml',
  // SDK — the cuadre record writer
  'xpizza-delivery.js#recordCuadre',
  // driver-complete.js — the money-grade delivered-by attribution writer computeShiftCash reads
  'driver-complete.js#buildCompleteTaskUpdates',
];

// The cash-helpers IMPORT wiring in index.html: a rewiring (dropped/aliased/added import of a cash-helpers name)
// is a money change even without a body change. Pin the imported-name set.
function cashHelpersImportSet(mods) {
  const names = [];
  for (const [, info] of mods['index.html'].imports) if (info.fromModule === 'cash-helpers.js') names.push(info.importedName);
  return [...new Set(names)].sort();
}

function buildContentLock() {
  const { mods, byId } = loadModules();
  const missing = A_SURFACES.filter((id) => !byId.has(id));
  const dup = A_SURFACES.length !== new Set(A_SURFACES).size;
  const hashes = {};
  for (const id of A_SURFACES) if (byId.has(id)) hashes[id] = astHash(byId.get(id).node);
  return { surfaces: A_SURFACES.slice().sort(), hashes, missing, dup, cashImports: cashHelpersImportSet(mods) };
}

module.exports = { buildContentLock, A_SURFACES };

if (require.main === module) {   // `node contract/money-content.js` → a human summary (not the guard)
  const c = buildContentLock();
  console.log(JSON.stringify({ surfaces: c.surfaces.length, missing: c.missing, dup: c.dup, cashImports: c.cashImports }, null, 2));
}
