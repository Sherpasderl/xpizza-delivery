'use strict';
// PAYOUTS S8b-L (PLAN-payouts-s8b-L-proof r5 §1–§5; Codex #619 APPROVED) — the priced item LINES of the frozen allocation snapshot (v2).
// linesFor() is called by each order writer in the SAME expression that builds the snapshot, and hands snapshotOf its lines:
//   · the lines come from pricedLinesOf below: each paid line priced by menu-pricing's UNCHANGED computeServerTotal over that one item
//     (advisor 12-04: zero live-pricing diff), its description the catalog label, each redeemed item a comped line at 0;
//   · L3, BOUND: Σ paid line_gross_cents − (the snapshot's OWN offer discount) must equal foodParts(snapshot).food — the money the
//     snapshot already freezes — else no lines (a request's cart is never trusted beyond what the frozen money proves);
//   · §5 BOUNDS (both enforced, both ⇒ no lines): at most MAX_ALLOC_LINES = 100 lines (paid + comped together; enforced by the snapshot
//     validator, validateLines), and the JSON UTF-8 size of the lines at most MAX_LINES_BYTES = 32,768 bytes (inclusive);
//   · R3: it NEVER throws and NEVER refuses an order — any failure is `null` (the snapshot then simply has no lines, never FALLBACK) and
//     ONE count-only diagnostic line { rid, n, why } (no PII, no values).
// It is synchronous (no I/O, no await): the writer's own awaits are unchanged.
const MP = require('../menu-pricing');
const PT = require('../catalog/paid-text');
const LA = require('./alloc-snapshot');
const { foodParts } = require('../food-total');

const { MAX_ALLOC_LINES } = LA;
const MAX_LINES_BYTES = 32768;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// PAYOUTS S8b-L (PLAN r5 §1 L1 / L2 / L4; advisor 12-04): the ORDER's priced lines for the frozen allocation snapshot — every paid line
// priced by THE unchanged computeServerTotal over that ONE item (it is purely per item + a sum: PRICE-SUM pins Σ lines = the cart total), its description the CATALOG label of the key that priced it (labelsOfTables), and each redeemed
// reward item its own comped line at 0 under its catalog label (never a client name). A label gap on ANY line, paid or comped ⇒ no
// lines for the whole order (L2). Read by SHAPE, never by brand: a redemption canonical names its free items as free_item_key (one item)
// or items[].free_item_key (a multiset). ⇒ { lines, why: null } | { lines: null, why: code } — never throws on a well-typed call.
function pricedLinesOf(items, restaurantId, tables = null, redemption = null) {
  const { menu, keyMode } = MP.resolvePriceTables(restaurantId, tables);
  if (!menu || !Array.isArray(items) || items.length === 0) return { lines: null, why: 'no_cart' };
  const labels = MP.labelsOfTables(tables) || {};
  const okLabel = (l) => (typeof l === 'string' && l.trim() && l.length <= 120 ? l : null);
  const labelOf = (key) => okLabel(Object.prototype.hasOwnProperty.call(labels, key) ? labels[key] : null);
  // a redeemed item's label: THE intake's own server chain (rewards-redeem-intake) — an affected (renamed / minted) extra through
  // freeLineLabel (its `x:` namespace), otherwise the catalog label of its key; never the client's name (L4). Codex #638 P2-1.
  const rewardLabelOf = (key) => { const x = PT.freeLineLabel(tables, key); return x != null ? okLabel(x) : labelOf(key); };
  const lines = [];
  for (const it of items) {
    const line = MP.computeServerTotal([it], restaurantId, tables);
    if (line.error || !Number.isFinite(line.total)) return { lines: null, why: 'unpriced' };
    const key = MP.itemPricingKey(it, restaurantId, keyMode);
    const description = labelOf(key);
    if (description === null) return { lines: null, why: 'label_gap' };
    lines.push({ qty: Number(it.qty), description, line_gross_cents: Math.round(line.total * 100), item_key: String(key) });
  }
  if (redemption && typeof redemption === 'object' && redemption.model === 'add_free') {
    const free = Array.isArray(redemption.items) ? redemption.items : (redemption.free_item_key != null ? [{ free_item_key: redemption.free_item_key, qty: 1 }] : []);
    for (const f of free) {
      const key = f && typeof f.free_item_key === 'string' && f.free_item_key ? f.free_item_key : null; const qty = Number(f && f.qty);
      if (key === null || !Number.isInteger(qty) || qty < 1 || qty > 50) return { lines: null, why: 'reward_line' };
      const description = rewardLabelOf(key);
      if (description === null) return { lines: null, why: 'label_gap' };
      lines.push({ qty, description, line_gross_cents: 0, item_key: key, comped: true });
    }
  }
  return { lines, why: null };
}

function linesDiag(rid, n, why) {
  try { console.log('alloc_lines_null', JSON.stringify({ rid: typeof rid === 'string' ? rid.slice(0, 64) : null, n: Number.isInteger(n) ? n : null, why })); } catch (_) { /* never */ }
}

// { record (the order record the writer is writing), body (the request: its cart is body.items, read HERE so the writers add no new
//   cart read site), restaurantId, tables (the request's pricing tables),
//   pricer? (TEST seam: defaults to pricedLinesOf) } ⇒ lines | null
function linesFor({ record, body = null, items: given = undefined, restaurantId, tables = null, pricer = module.exports.pricedLinesOf } = {}) {   // read at CALL time: a test may swap the export
  let n = null;
  try {
    const items = given !== undefined ? given : (body && typeof body === 'object' ? body.items : null);
    if (!isObj(record)) { linesDiag(restaurantId, n, 'no_record'); return null; }
    const redemption = isObj(record.redemption) ? record.redemption : null;
    require('../pricing-shadow').noteLedgerRedemption(items, redemption);   // B5 commit A: the pricing shadow compares the allocation WITH this redemption (a hidden note on the cart array; never throws)
    const priced = pricer(items, restaurantId, tables, redemption);
    const lines = priced && Array.isArray(priced.lines) ? priced.lines : null;
    n = lines ? lines.length : (Array.isArray(items) ? items.length : null);
    if (!lines) { linesDiag(restaurantId, n, (priced && priced.why) || 'unpriced'); return null; }
    // the shape AND the count cap (MAX_ALLOC_LINES, paid + comped together) are the snapshot validator's — ONE check, in ONE place (6c)
    try { LA.validateLines(lines); } catch (_) { linesDiag(restaurantId, n, lines.length > MAX_ALLOC_LINES ? 'too_many' : 'invalid'); return null; }
    if (Buffer.byteLength(JSON.stringify(lines), 'utf8') > MAX_LINES_BYTES) { linesDiag(restaurantId, n, 'too_big'); return null; }
    // L3: bound to the money the snapshot itself freezes (built from the SAME record, without lines)
    const snap = LA.snapshotOf(record, { mode: 'app' });
    if (!isObj(snap) || snap.mode === 'unknown') { linesDiag(restaurantId, n, 'no_snapshot'); return null; }
    const paid = lines.filter((l) => l.comped !== true).reduce((s, l) => s + l.line_gross_cents, 0);
    const offer = isObj(snap.offer) && Number.isSafeInteger(snap.offer.discount_cents) ? snap.offer.discount_cents : 0;
    if (paid - offer !== foodParts(snap).food) { linesDiag(restaurantId, n, 'unbound'); return null; }
    return lines;
  } catch (_) {
    linesDiag(restaurantId, n, 'error');
    return null;
  }
}

module.exports = { MAX_ALLOC_LINES, MAX_LINES_BYTES, linesFor, pricedLinesOf };
