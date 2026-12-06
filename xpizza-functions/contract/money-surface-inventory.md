# Money-surface coverage inventory (driver freeze retirement)

Built from source at `b1b4cb0b7`. This is the old→new map Codex #295 P1 requires: every money WRITER / GATE / INPUT / CONSUMER / DEPENDENCY, and which replacement lock protects it. The computed closure graph (B) seeds from the ROOT symbols marked ⬤; the content lock (A) pins the DISPLAY/DOM/CSS surfaces marked ▢; the dependency graph (B) must transitively REACH the ⟲ dependencies — they are NOT listed as roots but must appear in the computed membership or the guard fails.

Modules in scope (all under `xpizza-driver/`): `index.html` (inline module script), `cash-helpers.js`, `single-order-view.js`, `xpizza-delivery.js` (SDK), `driver-complete.js`.

## Roots — money WRITERS / GATES / INPUTS / COMPUTATION (⬤ seed the closure graph)
| Symbol | Module:line | Role | Lock |
|---|---|---|---|
| ⬤ `computeShiftCash` | cash-helpers.js:240 | THE cash computation (cashOwed, totals, counts) | B closure |
| ⬤ `shiftDeliveries` | cash-helpers.js:214 | the delivered-set input to cash | B closure |
| ⬤ `collectionFor` | cash-helpers.js:135 | cash-vs-online classification (drives cash + pay rows) | B closure |
| ⬤ `isCashPayment` | cash-helpers.js:40 | cash predicate (Codex's example: changing it changes collectionFor + shift cash without editing either) | B closure |
| ⬤ `computeVuelto` | cash-helpers.js:11 | change owed to the customer | B closure |
| ⬤ `cuadreRecordPayload` | cash-helpers.js:282 | the cuadre record payload (what is persisted) | B closure |
| ⬤ `shiftIdentityError` | cash-helpers.js:267 | identity-error gate text | B closure |
| ⬤ `shiftIdentity` | index.html:5152 | WHOSE cash is counted + WHEN close is safe (`current_shift_id` + start) | B closure |
| ⬤ `identityMatches` | index.html:5494 | stale-session gate before a confirm records | B closure |
| ⬤ `finalizeEndShift` | index.html:5311 | the clock-out money-return (success only on a clean server close) | B closure |
| ⬤ `onCuadreConfirm` | index.html:5518 | the cuadre SUBMIT (double-submit + generation guard → recordCuadre) | B closure |
| ⬤ `recordCuadre` | xpizza-delivery.js:~368 | the SDK write to `/driver_cash/{uid}/{shift_id}/cuadre` | B closure |
| ⬤ delivered-attribution stamp `orders/{id}/delivered_by_driver_uid` | driver-complete.js:69 | money-grade, write-once, delivered-transition attribution computeShiftCash reads | B closure (the enclosing complete fn is the root) |

## Consumers — money DISPLAY (▢ content lock A; also closure deps where they call math)
| Symbol | Module:line | Role | Lock |
|---|---|---|---|
| ▢ `renderCuadreReceipt` | index.html:5275 | the cuadre receipt + the «EFECTIVO A ENTREGAR L n» binding + attaches the confirm slide | A content + B (reaches computeShiftCash) |
| ▢ `paymentRowHtml` | cash-helpers.js:167 | the active-card pay row | A content + B (reaches collectionFor) |
| ▢ `queuePayHtml` | cash-helpers.js:187 | the queue pay chip | A content + B |
| ▢ `svPay` | single-order-view.js:144 | the single-order payment block (uses injected computeVuelto) | A content + B |
| ▢ `renderGanancias` | index.html:3793 | earnings screen | A content |
| ▢ `drv2InjectInterludeEarn` / `drv2InjectResumenEarn` | index.html:3890 / 3903 | per-delivery pay injection | A content |
| ▢ money DOM/CSS + script/import wiring | index.html SLICE3:CUADRE-CSS/DOM, MONEY-RATE/-SUB, PAYRATE-SCRIPT; the `import {…} from './cash-helpers.js'` binding | containers, visibility, the import that makes the math reachable | A content (incl. the import binding + CSS) |
| ▢ money COPY constants | cash-helpers.js:47/52/56/59 (COLLECT_WARN_TEXT, BLOCKED_CLOSE_TEXT, DUAL_ROLE, REASSIGNED) | the money-adjacent strings (also the «despacho»→«Central» slice touches these) | A content (pin the literals) |

## Dependencies the closure graph MUST reach (⟲ — not roots, but membership-required)
| Symbol | Module:line | Why | Lock |
|---|---|---|---|
| ⟲ `hnDayStartMs` + `HN_OFFSET_MS` | index.html:3765 | HN day boundary → which deliveries count in a day | B (reached from computeShiftCash callers) |
| ⟲ `vueltoSuggestions` | cash-helpers.js:23 | vuelto display math | B (reached from svPay/vuelto) |
| ⟲ `driverIdentityCutoverMs` + cutover state | index.html (cutover readiness) | the cutover boundary feeding computeShiftCash's `cutoverMs` | B (reached) |
| ⟲ `completeErrorText`, `resolveCompleteErrorMessage`, `isPermissionDenied` | cash-helpers.js:68/105/78 | completion error gating | B (reached from the complete path) |
| ⟲ the `histField` / delivered-by union read | xpizza-delivery.js:677/681/705 | the SDK read computeShiftCash/idle attribution relies on | B (reached from recordCuadre/feed) |

**Rule (Codex):** the computed closure must REACH every ⟲ from the ⬤ roots by following referenced constants/callbacks/aliases/imports across modules; an unresolved reference fails closed. A newly discovered money helper or call site (not in the pinned membership) fails the guard. Pure navigation/layout regions are released ONLY where the graph proves no money dependency. The old slice2/slice3 freezes STAY until A+B are proven (the proof gate).

---

> ⚠️ **SUPERSEDED by the Codex #676 rebuild (2026-12-06).** The selective A (surface list) + B (binding closure)
> design described in this "AS-BUILT" section was proven unsound by Codex #676 (a hand-picked surface list / binding
> graph always leaves an edge). It is replaced by **whole-content raw-byte hashing**: `contract/money-files.js` pins
> the raw bytes of the driver money JS modules (cash-helpers.js + its importers single-order-view / stacked-view /
> driver-complete / xpizza-delivery) + importer completeness (fail closed on a new/dynamic importer); `money-purity.js`
> keeps the SOUND file inventory (incl .mjs, on-disk, unknown-extension) + purity + the vendored pay-rate.js sha;
> **index.html** money (inline `<script>`, full `<style>`, cuadre DOM) stays covered by the KEPT slice2/slice3 region
> freeze. The ⬤/▢/⟲ coverage below remains the authoritative map of WHAT must be covered; only the HOW changed (whole
> files + the kept region freeze, not per-surface AST). See `DESIGN-NOTE-2f-money-guard-r0.md`.

## AS-BUILT reconciliation (implementation at `71166b82e`; the tables above are the pre-build design intent)

The implementation split the locks differently from the intent's "Lock" column, for a sound reason, and widened A per the advisor ruling 2026-11-24. The guard (`contract/money-freeze.guard.test.js`) pins all of it in `money-freeze.pins.json` (sha-verified).

**B = `contract/money-closure.js` (18 members).** Seeds EVERY `cash-helpers.js` export (not only the 7 ⬤ anchors) and transitively closes INSIDE the pure module; asserts `cash-helpers.js` imports nothing (purity). This keeps B tight and offset-independent and catches the dependency-only case (isCashPayment→collectionFor→shift cash). The index.html MONEY GATES the intent listed under "B closure" (`shiftIdentity`, `identityMatches`, `finalizeEndShift`, `onCuadreConfirm`) are NOT in B — seeding index.html fns into B transitively drags in all UI (≈369 members, defeating the retirement). They are pinned INDIVIDUALLY in A instead (same AST-hash protection, non-transitive). The resolver follows RE-EXPORT chains (`followExport`), fail-closed on a genuinely-missing export.

**A = `contract/money-content.js` (31 surfaces + the 9-name cash-helpers import wiring).** Each pinned by normalized AST, non-transitively. Covers:
- the cuadre display/submit/gates + day boundary: `renderCuadreReceipt`, `finalizeEndShift`, `onCuadreConfirm`, `shiftIdentity`, `identityMatches`, `cuadreConfirmFootHtml`, `cuadreEarnCardHtml`, `renderGanancias`, `drv2InjectInterludeEarn`, `drv2InjectResumenEarn`, `hnDayStartMs`, `HN_OFFSET_MS`;
- the pay-rate LISTENER + earnings readers (advisor 2026-11-24, AST-derived, comment-immune): `subscribeDriverRate`, `drv2DayEarned`, `drv2EarnRateFor`, `drv2PracticaPayHint`;
- single-order money: `svPay`, `singleOrderCardHtml`;
- **stacked-view.js money RENDER surfaces** (advisor 2026-11-24, DERIVED from source — every top-level fn referencing a B member `collectionFor`/`paymentRowHtml`/`queuePayHtml` OR rendering an amount): `payPhrase`, `vueltoLine`, `activeCardHtml`, `reviewPayRowHtml`, `queueHtml`, `queueDetailHtml`, `incomingBannerHtml`, `interludeHtml`, `deliverySummaryHtml`, `cierreRechazadoHtml`, `cancelBannerHtml`;
- the SDK writer `recordCuadre` and the attribution writer `buildCompleteTaskUpdates`;
- **wiring:** the 9-name set index.html imports from cash-helpers (`cashImports`) — a rewire/drop/add is a money change even with no body edit.

`cash-helpers.js` money COPY constants (COLLECT_WARN/BLOCKED_CLOSE/…) ride B (they are cash-helpers exports → in the closure membership + hashed).

**C = `contract/money-purity.js`.** (1) purity of the two pure view modules (import allowlist + impurity ban, ported verbatim from slice2-freeze:633); (2) production-source file inventory (22 files pinned as data — delete/rename/add → re-review); (3) the byte-vendored pay mirror `pay-rate.js` pinned by whole-file sha (its reader/writer fns `rateCentsInEffect`/`shiftEarningsCents`/`validEntry`/`writableEntry` are nested in a UMD IIFE, unreachable by A's `module#name`; the sha-pin covers them — a different risk from the drift test, so rule 6c holds).

**NOT yet closed (owed at the proof gate):** money DOM/CSS pin (cuadre containers/ids + SLICE3:CUADRE-CSS — A pins functions + the import wiring, not the DOM/CSS yet); the fail-closed missing-export integrity mutant; the full RED/GREEN matrix alongside the old freezes; Codex HIGH. The old slice2/slice3 freezes REMAIN until all pass.
