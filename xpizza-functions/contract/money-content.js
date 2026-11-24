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
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadModules, astHash } = require('./money-closure.js');

const DRV = path.join(__dirname, '..', '..', 'xpizza-driver');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ── Money DOM / CSS pin (advisor 2026-11-24). The cuadre money-receipt shell CSS + the container the receipt
// mounts into are NOT JS functions (so the AST surfaces above can't cover them), but they ARE money display: a
// change to the receipt layout/legibility or a renamed/removed container breaks how the driver reads the cash
// figures. Pinned OFFSET-INDEPENDENTLY by locating each slice via its SLICE3 marker pair and hashing the
// NORMALIZED content BETWEEN the markers (the marker comment text itself is excluded, so a marker-description
// edit does not trip; a CSS/DOM change does). FAIL-CLOSED: a missing / duplicated / mis-ordered marker pair is a
// problem — if the markers are ever stripped the guard trips for re-review, never a silent skip. Marker-located,
// not marker-restored: this does NOT belong to the region-restoration machinery the retirement removes.
const DOM_CSS_SLICES = [
  { name: 'CUADRE-CSS', kind: 'css' },   // the cuadre receipt shell CSS (full-screen hdr/body/foot + .receipt/.rc-*)
  { name: 'CUADRE-DOM', kind: 'dom' },   // the #cuadre-screen host the receipt shell is built into
];
const MONEY_CONTAINER_IDS = ['cuadre-screen'];   // the money container(s) the cuadre receipt mounts into

function extractMarkedSlice(lines, name) {
  const startRe = new RegExp('SLICE3:' + name + ':START\\b');
  const endRe = new RegExp('SLICE3:' + name + ':END\\b');
  const starts = []; const ends = [];
  lines.forEach((l, i) => { if (startRe.test(l)) starts.push(i); if (endRe.test(l)) ends.push(i); });
  if (starts.length !== 1 || ends.length !== 1 || ends[0] <= starts[0]) return null;   // fail-closed
  // content strictly BETWEEN the markers; right-trim each line, drop blank lines (non-semantic formatting).
  return lines.slice(starts[0] + 1, ends[0]).map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim() !== '').join('\n');
}

function moneyDomCss() {
  const html = fs.readFileSync(path.join(DRV, 'index.html'), 'utf8');
  const lines = html.split('\n');
  const hashes = {};
  const problems = [];
  for (const s of DOM_CSS_SLICES) {
    const content = extractMarkedSlice(lines, s.name);
    if (content == null) { problems.push(`money DOM/CSS slice ${s.name}: markers missing/duplicated/mis-ordered (cannot locate the money ${s.kind})`); continue; }
    hashes[s.name] = sha256(content);
  }
  for (const id of MONEY_CONTAINER_IDS) {
    if (!new RegExp('id="' + id + '"').test(html)) problems.push(`money container id="${id}" missing from index.html (renamed/removed → the cuadre receipt has no mount)`);
  }
  return { hashes, containerIds: MONEY_CONTAINER_IDS.slice(), problems };
}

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
  return { surfaces: A_SURFACES.slice().sort(), hashes, missing, dup, cashImports: cashHelpersImportSet(mods), domCss: moneyDomCss() };
}

module.exports = { buildContentLock, moneyDomCss, A_SURFACES, DOM_CSS_SLICES, MONEY_CONTAINER_IDS };

if (require.main === module) {   // `node contract/money-content.js` → a human summary (not the guard)
  const c = buildContentLock();
  console.log(JSON.stringify({
    surfaces: c.surfaces.length, missing: c.missing, dup: c.dup, cashImports: c.cashImports,
    domCss: { slices: Object.keys(c.domCss.hashes), containerIds: c.domCss.containerIds, problems: c.domCss.problems },
  }, null, 2));
}
