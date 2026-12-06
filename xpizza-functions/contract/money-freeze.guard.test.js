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
 *   • index.html money (its inline <script>, full <style>, cuadre DOM) is covered by the KEPT slice2/slice3 marker-
 *     region freeze — whole-file byte restoration, the sound original Codex confirmed catches the CSS/history cases.
 *     This guard asserts NOTHING about index.html content; the region freeze runs beside it in the chain.
 *
 * RED on: any byte change to a money module; a new unreviewed / dynamic importer of one; a deleted/renamed/added/
 * absent production file; an unclassified driver extension; an impurity or rewired pure-view import; a changed pay
 * mirror; or any guard-integrity failure (empty module set, missing module, a no-op importer scan, an early exit).
 * Pins load from money-freeze.pins.json as DATA, sha-verified by the inline PINS_SHA BEFORE use.
 */
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { buildMoneyFilesLock } = require('./money-files.js');
const { buildPurityReport, PINNED_PRODUCTION, VENDORED_SHA } = require('./money-purity.js');

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// The pins snapshot (the 5 raw-byte module shas), loaded as DATA and sha-verified FIRST — a tampered or
// code-bearing pins file fails the sha before JSON.parse (same posture as the slice freezes' loadContract).
const PINS_SHA = 'c3909407c637b830c5b893a4f06fcfd6fb5cb287e50a5f9dd88d6cccdefb7b4b';
function loadPins() {
  const bytes = fs.readFileSync(path.join(__dirname, 'money-freeze.pins.json'));
  assert.equal(sha256(bytes), PINS_SHA, 'money-freeze.pins.json byte-changed — the money freeze is pinned; re-pin + re-gate at HIGH effort');
  const data = JSON.parse(bytes);
  assert.ok(data && data.modules && typeof data.modules === 'object', 'money-freeze.pins.json missing the modules map');
  return data;
}
const PINS = loadPins();

let passed = 0;
const EXPECTED_CHECKS = 7;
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

// ---------- C: sound inventory + purity + vendored pay mirror ----------
t('C purity + inventory + vendored are clean (impurity / file add-delete-rename-absent / unknown ext / changed pay mirror → RED)', () => {
  assert.deepEqual(C.problems, [], `C problems:\n  ${C.problems.join('\n  ')}`);
});
t('C inventory + vendored discovery is non-empty (guard-integrity)', () => {
  assert.ok(PINNED_PRODUCTION.length > 0, 'PINNED_PRODUCTION is empty — inventory pin missing');
  assert.ok(Object.keys(VENDORED_SHA).length > 0, 'VENDORED_SHA is empty — vendored pin missing');
  assert.ok(C.inventory.count > 0, 'live production inventory is empty — discovery broke');
});

// ---------- guard-integrity: the importer scan is live, not a silent no-op ----------
t('importer scan is live (it sees the known money importers — guard-integrity against a no-op subset check)', () => {
  assert.ok(F.importers.length > 0, 'importer scan returned nothing — the scan is a no-op (would pass the subset check vacuously)');
  assert.ok(F.importers.includes('index.html'), 'the index.html money import was not seen — the scan broke');
});

console.log(`✓ money-freeze.guard: ${passed} checks passed (modules ${F.modules.length} raw-byte · importers ${F.importers.length} · C inv ${C.inventory.count}/${PINNED_PRODUCTION.length} + vendored ${Object.keys(VENDORED_SHA).length})`);
