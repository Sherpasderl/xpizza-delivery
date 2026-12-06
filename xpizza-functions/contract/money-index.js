/* money-index.js — the MONEY-REGION content lock for xpizza-driver/index.html (money-freeze, added per Codex #678).
 *
 * WHY: index.html's money lives in SLICE marker regions whose CONTENTS the slice2/slice3 freeze does NOT protect — an
 * INSERT region is stripped before the baseline compare, and a REPLACE region is spliced with baseline, so an on-disk
 * edit inside either kind passes the slice freeze (Codex #678 P1: "add L100 in openVuelto", "hide the cash amount in
 * CUADRE-CSS"). Code OUTSIDE all regions stays byte-frozen by the slice freeze; this module covers the money INSIDE
 * regions with the SAME whole-content principle as money-files.js: a raw-byte sha of each money region's contents.
 *
 * SCOPE (advisor ruling 2026-12-06, additive — retire NOTHING on index.html this round):
 *   • the money-NAMED regions, BOTH kinds (INSERT and REPLACE): CUADRE-*, MONEY-*, GANANCIAS-*, PAYRATE-SCRIPT,
 *     V6V7-IMPORT-CASH, V6-MONEY-PINGATE, V6-PIN-DENIAL;
 *   • plus two GENERIC regions that carry money and are not money-named: SLICE3:LOGIC-3 (the earnings/day-boundary
 *     math — drv2DayReady, gananciasWeekStartMs, renderGanancias, drv2Inject*, hnDayStartMs, HN_OFFSET_MS, the
 *     computeShiftCash cutover caller) and SLICE2:IMPORT (the cash-helpers import block + cashOwed/cutover context).
 *   Hashed wholesale: a re-pin is owed on ANY edit inside these regions (the accepted churn cost).
 *
 * This is strictly stronger than today's main (which has the same region-content gap). The real end state is to
 * EXTRACT the LOGIC-3 money functions into a pure module (its own later slice, rule-27 equivalence proof); after that
 * these region hashes narrow to the DOM/CSS money regions and the index.html retirement can happen.
 *
 * FAIL CLOSED: a region's START or END marker missing, duplicated, or out of order → a problem (never a silent skip).
 * Pure byte slicing of index.html on disk; no DOM/HTML parse (the markers are plain text).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const INDEX = path.join(__dirname, '..', '..', 'xpizza-driver', 'index.html');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// Each entry is a full SLICE marker token. The region's content is the bytes between `<token>:START` and `<token>:END`.
const MONEY_INDEX_REGIONS = [
  // generic regions that carry money (not money-named) — the earnings/day math + the cash-helpers import block:
  'SLICE3:LOGIC-3',
  'SLICE2:IMPORT',
  // cuadre (cash reconciliation):
  'SLICE3:CUADRE-CSS', 'SLICE3:CUADRE-DOM', 'SLICE3:CUADRE-RENDER', 'SLICE3:CUADRE-SUBMIT',
  // end-of-shift money steps:
  'SLICE3:MONEY-VUELTO', 'SLICE3:MONEY-TERMINAR', 'SLICE3:MONEY-CERRADO', 'SLICE3:MONEY-FINALIZE-RET',
  'SLICE3:MONEY-RATE', 'SLICE3:MONEY-RATE-SUB',
  // pay-rate script + the cash-helpers import region:
  'SLICE3:PAYRATE-SCRIPT', 'SLICE3:V6V7-IMPORT-CASH',
  // earnings (ganancias) presentation + refresh:
  'SLICE3:GANANCIAS-CSS', 'SLICE3:GANANCIAS-DOM', 'SLICE3:GANANCIAS-SHOW', 'SLICE3:GANANCIAS-REFRESH', 'SLICE3:GANANCIAS-STAY',
  // the delivery-PIN gate that authorizes completion/earnings:
  'SLICE3:V6-MONEY-PINGATE', 'SLICE3:V6-PIN-DENIAL',
];

// Raw-byte sha of one region's inner contents, or a fail-closed problem if its markers are missing/duplicated/ordered.
function regionHash(src, token) {
  const S = `${token}:START`; const E = `${token}:END`;
  const s0 = src.indexOf(S);
  if (s0 === -1) return { problem: `${token}: START marker not found in index.html` };
  if (src.indexOf(S, s0 + 1) !== -1) return { problem: `${token}: START marker appears more than once` };
  const e0 = src.indexOf(E);
  if (e0 === -1) return { problem: `${token}: END marker not found in index.html` };
  if (src.indexOf(E, e0 + 1) !== -1) return { problem: `${token}: END marker appears more than once` };
  if (e0 < s0) return { problem: `${token}: END marker precedes START marker` };
  return { hash: sha256(src.slice(s0 + S.length, e0)) };   // inner bytes between the two marker tokens
}

function buildMoneyIndexLock() {
  const src = fs.readFileSync(INDEX, 'utf8');
  const hashes = {};
  const problems = [];
  for (const token of MONEY_INDEX_REGIONS) {
    const r = regionHash(src, token);
    if (r.problem) problems.push(r.problem);
    else hashes[token] = r.hash;
  }
  return { regions: MONEY_INDEX_REGIONS, hashes, problems };
}

module.exports = { buildMoneyIndexLock, regionHash, MONEY_INDEX_REGIONS };

if (require.main === module) {   // `node contract/money-index.js` → a human summary (not the guard)
  const r = buildMoneyIndexLock();
  console.log(JSON.stringify({
    regions: r.regions.length, problems: r.problems,
    hashes: Object.fromEntries(Object.entries(r.hashes).map(([k, v]) => [k, v.slice(0, 12)])),
  }, null, 2));
}
