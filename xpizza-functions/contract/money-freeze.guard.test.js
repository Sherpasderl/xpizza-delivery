/* money-freeze.guard.test.js — the DRIVER MONEY FREEZE guard, REBUILT per Codex #676 (sound by construction).
 * Run: `node contract/money-freeze.guard.test.js`.
 *
 * Codex #676 proved the previous SELECTIVE locks (A surface list + B binding closure) unsound: any hand-picked
 * surface set or binding graph leaves an edge (a missed dep/caller/gate, a top-level statement the binding walk
 * ignores, an import alias / basename collision / re-export the resolver mis-maps). The sound replacement:
 *   • money-files.js — WHOLE-CONTENT raw-byte hash of the driver money JS modules (cash-helpers.js + its importers
 *     single-order-view/stacked-view/driver-complete/xpizza-delivery) + importer completeness (fail closed on a new
 *     unreviewed importer or a dynamic import of a money module).
 *   • money-purity.js — the SOUND file inventory (incl .mjs, on-disk existence, unknown-extension fail-closed) + the
 *     pure-view purity check + the byte-vendored pay-rate.js sha (money, a UMD <script>, not an ES import).
 *   • money-index.js — raw-byte hash of each money marker-region's CONTENTS in index.html (added per Codex #678: the
 *     slice freeze strips INSERT regions and splices baseline into REPLACE regions, so it does NOT protect region
 *     contents). Covers the money-named regions (both kinds) + the generic LOGIC-3 / SLICE2:IMPORT money. index.html
 *     code OUTSIDE all regions stays byte-frozen by the KEPT slice2/slice3 freeze, which runs beside this in the chain.
 *
 * RED on: any byte change to a money module OR inside a money index-region; a new unreviewed / dynamic importer; a
 * deleted/renamed/added/absent production file; an unclassified driver extension; an impurity or rewired pure-view
 * import; a changed pay mirror; a missing/duplicated money-region marker; or any guard-integrity failure (empty set,
 * a no-op importer scan, an early exit).
 * Pins load from money-freeze.pins.json as DATA, sha-verified by the inline PINS_SHA BEFORE use.
 */
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { buildMoneyFilesLock } = require('./money-files.js');
const { buildMoneyIndexLock } = require('./money-index.js');
const { buildPurityReport, PINNED_PRODUCTION, VENDORED_SHA } = require('./money-purity.js');

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// The pins snapshot (the 5 raw-byte module shas), loaded as DATA and sha-verified FIRST — a tampered or
// code-bearing pins file fails the sha before JSON.parse (same posture as the slice freezes' loadContract).
const PINS_SHA = '470751039770a898ae70b2b8492f891446425e808ed090a12c16731d5778dd78';
function loadPins() {
  const bytes = fs.readFileSync(path.join(__dirname, 'money-freeze.pins.json'));
  assert.equal(sha256(bytes), PINS_SHA, 'money-freeze.pins.json byte-changed — the money freeze is pinned; re-pin + re-gate at HIGH effort');
  const data = JSON.parse(bytes);
  assert.ok(data && data.modules && typeof data.modules === 'object', 'money-freeze.pins.json missing the modules map');
  assert.ok(data.indexRegions && typeof data.indexRegions === 'object', 'money-freeze.pins.json missing the indexRegions map');
  return data;
}
const PINS = loadPins();

let passed = 0;
const EXPECTED_CHECKS = 10;
// Belt-and-braces (mirror the slice freezes): force RED on ANY early exit / skipped check.
process.on('exit', () => {
  if (passed !== EXPECTED_CHECKS) {
    console.error(`money-freeze.guard INCOMPLETE: ${passed}/${EXPECTED_CHECKS} checks ran — early exit / skipped check`);
    process.exitCode = 1;
  }
});
// Each check MUST be synchronous and return undefined, so a deferred body cannot be counted before it asserts.
const t = (name, fn) => {
  const r = fn();
  assert.strictEqual(r, undefined, `check "${name}" must be synchronous and return nothing (got a ${typeof r})`);
  passed += 1;
};
const sortedKeys = (o) => Object.keys(o).sort();

// Recompute once; the checks compare against the pins.
const F = buildMoneyFilesLock();
const I = buildMoneyIndexLock();
const C = buildPurityReport();

// ---------- pins integrity ----------
t('pins file is byte-frozen (sha matches the inline pin)', () => {
  assert.equal(sha256(fs.readFileSync(path.join(__dirname, 'money-freeze.pins.json'))), PINS_SHA,
    'money-freeze.pins.json sha drifted — re-pin only via a reviewed re-gate');
});

// ---------- the money-file content lock (raw-byte; replaces the old A surfaces + B closure) ----------
t('money files are clean (no missing module, no unreviewed/dynamic money importer)', () => {
  assert.deepEqual(F.problems, [], `money-files problems:\n  ${F.problems.join('\n  ')}`);
});
t('money module set is non-empty and the pin covers exactly it (guard-integrity)', () => {
  assert.ok(F.modules.length > 0, 'money module set is empty — scope broke');
  assert.deepEqual(F.modules.slice().sort(), sortedKeys(PINS.modules),
    'the pinned module set and MONEY_MODULES disagree — a module added/removed; re-gate');
  assert.deepEqual(sortedKeys(F.hashes), F.modules.slice().sort(),
    'a money module hash is missing — module absent on disk?');
});
t('each money module raw-byte hash equals the pin (ANY byte edit → RED)', () => {
  const moved = F.modules.filter((m) => F.hashes[m] !== PINS.modules[m]);
  assert.deepEqual(moved, [], `money module content changed (raw bytes): ${moved.join(', ')}`);
});

// ---------- the index.html money-region content lock (raw-byte; covers region CONTENTS the slice freeze discards) ----------
t('index money regions are clean (every marker present exactly once, in order)', () => {
  assert.deepEqual(I.problems, [], `money-index problems:\n  ${I.problems.join('\n  ')}`);
});
t('index money-region set is non-empty and the pin covers exactly it (guard-integrity)', () => {
  assert.ok(I.regions.length > 0, 'money index-region set is empty — scope broke');
  assert.deepEqual(I.regions.slice().sort(), sortedKeys(PINS.indexRegions),
    'the pinned index-region set and MONEY_INDEX_REGIONS disagree — a region added/removed; re-gate');
  assert.deepEqual(sortedKeys(I.hashes), I.regions.slice().sort(),
    'an index-region hash is missing — a marker problem should have been reported');
});
t('each index money-region raw-byte hash equals the pin (ANY byte edit inside a money region → RED)', () => {
  const moved = I.regions.filter((r) => I.hashes[r] !== PINS.indexRegions[r]);
  assert.deepEqual(moved, [], `index money-region content changed (raw bytes): ${moved.join(', ')}`);
});

// ---------- C: sound inventory + purity + vendored pay mirror ----------
t('C purity + inventory + vendored are clean (impurity / file add-delete-rename-absent / unknown ext / changed pay mirror → RED)', () => {
  assert.deepEqual(C.problems, [], `C problems:\n  ${C.problems.join('\n  ')}`);
});
t('C inventory + vendored discovery is non-empty (guard-integrity)', () => {
  assert.ok(PINNED_PRODUCTION.length > 0, 'PINNED_PRODUCTION is empty — inventory pin missing');
  assert.ok(Object.keys(VENDORED_SHA).length > 0, 'VENDORED_SHA is empty — vendored pin missing');
  assert.ok(C.inventory.count > 0, 'live production inventory is empty — discovery broke');
});

// ---------- guard-integrity: the importer scan actually parsed the tree and resolved real money edges ----------
// With acorn + transitive taint, the HEALTHY state is zero NON-money importers (index.html is covered by the region
// hash + slice freeze, not scanned here; capture-earnings.mjs is not a real importer — its money import lines are
// string content it writes into a generated screenshot HTML). So liveness can't assert importers>0. Instead prove the
// parser ran over the real tree and resolved genuine money import edges (single-order-view/stacked-view → cash-helpers
// …) — if git returned nothing or every parse silently failed, both drop to 0 and this REDs.
t('importer scan is live (parsed the driver tree and resolved real money edges — guard-integrity vs a no-op subset)', () => {
  assert.ok(F.parsed >= 10, `importer scan parsed only ${F.parsed} driver files — git/scan broke (subset check would be vacuous)`);
  assert.ok(F.moneyEdgeCount > 0, 'no money import edges resolved by acorn — the parse/taint is a silent no-op');
});

console.log(`✓ money-freeze.guard: ${passed} checks passed (modules ${F.modules.length} raw-byte · index-regions ${I.regions.length} · parsed ${F.parsed}, money-edges ${F.moneyEdgeCount}, importers ${F.importers.length} · C inv ${C.inventory.count}/${PINNED_PRODUCTION.length} + vendored ${Object.keys(VENDORED_SHA).length})`);
