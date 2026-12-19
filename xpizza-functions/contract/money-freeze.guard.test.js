/* money-freeze.guard.test.js — the DRIVER MONEY FREEZE guard, REBUILT per Codex #676 (sound by construction).
 * Run: `node contract/money-freeze.guard.test.js`.
 *
 * Codex #676 proved the previous SELECTIVE locks (A surface list + B binding closure) unsound: any hand-picked
 * surface set or binding graph leaves an edge (a missed dep/caller/gate, a top-level statement the binding walk
 * ignores, an import alias / basename collision / re-export the resolver mis-maps). The sound replacement:
 *   • money-files.js — WHOLE-CONTENT raw-byte hash of the driver money JS modules (cash-helpers.js + its importers
 *     single-order-view/stacked-view/driver-complete/xpizza-delivery, and driver-feed.js — the runtime money PRODUCER
 *     whose ordersMap/readiness feed computeShiftCash, Codex #704) + importer completeness (fail closed on a new
 *     unreviewed importer or a dynamic import of a money module).
 *   • money-purity.js — the SOUND file inventory (incl .mjs, on-disk existence, unknown-extension fail-closed) + the
 *     pure-view purity check + the byte-vendored pay-rate.js sha (money, a UMD <script>, not an ES import).
 *   • money-html.js — WHOLE-FILE html lock (owner decision 2026-12-06, taken literally after SELECTION missed edges
 *     four rounds — region hashing #676/#678/#683, then element-structure parsing #689): raw-byte sha256 of the ENTIRE
 *     bytes of every tracked xpizza-driver/*.html (the native-www-shipped set, git-derived). No parse, no AST, no
 *     normalization — nothing to classify and so nothing to bypass; ANY byte change (whitespace included) trips. The
 *     slice2/slice3 freezes still run beside this.
 *
 * RED on: any byte change to a money module OR to any tracked driver *.html (whole file); a new unreviewed / dynamic
 * importer; a deleted/renamed/added/absent production file; an unclassified driver extension; an impurity or rewired
 * pure-view import; a changed pay mirror; a driver html added/removed; or any guard-integrity failure (empty set, a
 * no-op importer scan, a no-op html hash, an early exit).
 * Pins load from money-freeze.pins.json as DATA, sha-verified by the inline PINS_SHA BEFORE use.
 */
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { buildMoneyFilesLock } = require('./money-files.js');
const { buildMoneyHtmlLock } = require('./money-html.js');
const { buildPurityReport, PINNED_PRODUCTION, VENDORED_SHA } = require('./money-purity.js');

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// The pins snapshot (the raw-byte money-module shas), loaded as DATA and sha-verified FIRST — a tampered or
// code-bearing pins file fails the sha before JSON.parse (same posture as the slice freezes' loadContract).
const PINS_SHA = '8f3e0cec9887bc5d983e5e86f107e0edc529550ad3b30dbf41c45c1468b0dc61';   // asm21 (2e): re-pinned at the merge of the 2f slide (285b4b312) onto asm20's driver page; re-gated by Codex at HIGH
function loadPins() {
  const bytes = fs.readFileSync(path.join(__dirname, 'money-freeze.pins.json'));
  assert.equal(sha256(bytes), PINS_SHA, 'money-freeze.pins.json byte-changed — the money freeze is pinned; re-pin + re-gate at HIGH effort');
  const data = JSON.parse(bytes);
  assert.ok(data && data.modules && typeof data.modules === 'object', 'money-freeze.pins.json missing the modules map');
  assert.ok(data.htmlFiles && typeof data.htmlFiles === 'object', 'money-freeze.pins.json missing the htmlFiles map');
  return data;
}
const PINS = loadPins();

let passed = 0;
const EXPECTED_CHECKS = 9;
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
const H = buildMoneyHtmlLock();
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

// ---------- the WHOLE-FILE html money lock (raw-byte sha of every driver *.html; owner decision, Codex #689 final) ----------
t('html discovery is live and clean (≥1 driver *.html found, each hashed, none missing — guard-integrity vs a broken glob)', () => {
  assert.deepEqual(H.problems, [], `money-html problems:\n  ${H.problems.join('\n  ')}`);
  assert.ok(H.count > 0, 'no driver *.html discovered — the git/glob broke (a no-op pass)');
  for (const f of Object.keys(H.files)) assert.ok(typeof H.files[f] === 'string' && H.files[f].length === 64, `html sha for ${f} is not 64-hex — the whole-file hash is a no-op`);
});
t('every driver *.html whole-file sha equals the pin, and the discovered set matches (ANY byte edit → RED)', () => {
  assert.deepEqual(sortedKeys(H.files), sortedKeys(PINS.htmlFiles),
    'the set of tracked driver *.html changed (added/removed) — re-pin via a reviewed re-gate');
  const moved = Object.keys(H.files).filter((f) => H.files[f] !== PINS.htmlFiles[f]);
  assert.deepEqual(moved, [], `driver html content changed (raw whole-file bytes): ${moved.join(', ')} — re-pin via re-gate`);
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

console.log(`✓ money-freeze.guard: ${passed} checks passed (modules ${F.modules.length} raw-byte · driver html ${H.count} whole-file · parsed ${F.parsed}, money-edges ${F.moneyEdgeCount}, importers ${F.importers.length} · C inv ${C.inventory.count}/${PINNED_PRODUCTION.length} + vendored ${Object.keys(VENDORED_SHA).length})`);
