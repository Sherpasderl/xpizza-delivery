/* money-freeze.guard.test.js — the DRIVER MONEY FREEZE guard (offset-independent replacement for the money
 * coverage of the slice2/slice3 index.html region freezes). Run: `node contract/money-freeze.guard.test.js`.
 *
 * Pins and re-verifies the three computed money locks (PLAN-2f-retire-driver-freezes-r1, Codex #300):
 *   B  CLOSURE  (money-closure.js)  — the pure cash-helpers money-math closure: membership + per-member AST hash.
 *   A  CONTENT  (money-content.js)  — the money consumer/writer/gate/render surfaces across index.html,
 *                                      single-order-view.js, stacked-view.js, the SDK and driver-complete.js,
 *                                      each pinned by normalized AST, + the cash-helpers import wiring.
 *   C  PURITY+INVENTORY (money-purity.js) — the two pure view modules' import allowlist + impurity ban, the
 *                                      production-source file inventory, and the byte-vendored pay mirror sha.
 *
 * It goes RED on: a money-body edit (a pinned AST hash moves), a dependency-only edit (B membership/hash moves),
 * an added/removed money member (membership drift), a changed import wiring (A.cashImports), an impurity or a
 * dropped/added import in a pure view module, a deleted/renamed/added production file, a changed vendored pay
 * mirror, or any guard-integrity failure (empty discovery, a disabled comparison, an early exit). The pins live
 * in money-freeze.pins.json, loaded as DATA and sha-verified BEFORE parse so a tampered pin file cannot pass.
 */
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { buildMoneyClosure } = require('./money-closure.js');
const { buildContentLock } = require('./money-content.js');
const { buildPurityReport, PINNED_PRODUCTION, VENDORED_SHA } = require('./money-purity.js');

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// The pins snapshot, loaded as DATA (never required as code) and sha-verified FIRST — a tampered or code-bearing
// pins file fails the sha before JSON.parse (same posture as slice2-freeze's loadContract).
const PINS_SHA = '643ee12b6c8f3d34a52a7cd63364a8d46eec0ed004da1b0efdbbb344e069a75f';
function loadPins() {
  const bytes = fs.readFileSync(path.join(__dirname, 'money-freeze.pins.json'));
  assert.equal(sha256(bytes), PINS_SHA, 'money-freeze.pins.json byte-changed — the money freeze is pinned; re-pin + re-gate at HIGH effort');
  const data = JSON.parse(bytes);
  assert.ok(data && data.B && data.A, 'money-freeze.pins.json missing B/A sections');
  return data;
}
const PINS = loadPins();

let passed = 0;
const EXPECTED_CHECKS = 12;
// Belt-and-braces (mirror slice2): force RED on ANY early exit / skipped check.
process.on('exit', () => {
  if (passed !== EXPECTED_CHECKS) {
    console.error(`money-freeze.guard INCOMPLETE: ${passed}/${EXPECTED_CHECKS} checks ran — early exit / skipped check`);
    process.exitCode = 1;
  }
});
// Each check MUST be synchronous and return undefined, so a deferred (promise/generator) body cannot be counted
// before its assertions run.
const t = (name, fn) => {
  const r = fn();
  assert.strictEqual(r, undefined, `check "${name}" must be synchronous and return nothing (got a ${typeof r})`);
  passed += 1;
};
const sortedKeys = (o) => Object.keys(o).sort();

// Recompute once; the checks compare against the pins.
const B = buildMoneyClosure();
const A = buildContentLock();
const C = buildPurityReport();

// ---------- pins integrity ----------
t('pins file is byte-frozen (sha matches the inline pin)', () => {
  assert.equal(sha256(fs.readFileSync(path.join(__dirname, 'money-freeze.pins.json'))), PINS_SHA,
    'money-freeze.pins.json sha drifted — re-pin only via a reviewed re-gate');
});

// ---------- B: the money-math closure ----------
t('B closure is clean (no unresolved roots, no resolution/purity problems)', () => {
  assert.deepEqual(B.unresolvedRoots, [], `B unresolved roots: ${B.unresolvedRoots.join(', ')}`);
  assert.deepEqual(B.problems, [], `B problems (import/purity): ${B.problems.join('; ')}`);
});
t('B discovery is non-empty (guard-integrity: an empty closure must not pass)', () => {
  assert.ok(B.membership.length > 0, 'B closure membership is empty — discovery broke');
  assert.ok(Object.keys(B.hashes).length === B.membership.length, 'B hash set does not cover membership');
});
t('B membership equals the pin (added/removed money member → RED)', () => {
  assert.deepEqual(B.membership, PINS.B.membership,
    'B money-closure membership drifted — a new/removed cash-helpers export or internal helper; re-gate (Codex: newly discovered money helper)');
});
t('B per-member AST hashes equal the pin (money-body / dependency-only edit → RED)', () => {
  assert.deepEqual(sortedKeys(B.hashes), sortedKeys(PINS.B.hashes), 'B hash id set drifted from the pin');
  const moved = B.membership.filter((id) => B.hashes[id] !== PINS.B.hashes[id]);
  assert.deepEqual(moved, [], `B member AST changed (money-math or a dependency edited): ${moved.join(', ')}`);
});

// ---------- A: the money content surfaces + wiring ----------
t('A surfaces are present + unique (no missing/dup pinned surface)', () => {
  assert.deepEqual(A.missing, [], `A surfaces missing from source (renamed/removed?): ${A.missing.join(', ')}`);
  assert.equal(A.dup, false, 'A_SURFACES contains a duplicate id');
  assert.ok(A.surfaces.length > 0, 'A surfaces empty — discovery broke');
});
t('A surface set equals the pin (added/removed money surface → RED)', () => {
  assert.deepEqual(A.surfaces, PINS.A.surfaces, 'A money-surface set drifted from the pin — re-gate');
});
t('A per-surface AST hashes equal the pin (money display/submit/gate/render body edit → RED)', () => {
  assert.deepEqual(sortedKeys(A.hashes), sortedKeys(PINS.A.hashes), 'A hash id set drifted from the pin');
  const moved = A.surfaces.filter((id) => A.hashes[id] !== PINS.A.hashes[id]);
  assert.deepEqual(moved, [], `A money surface AST changed: ${moved.join(', ')}`);
});
t('A cash-helpers import wiring equals the pin (a rewired/dropped/added money import → RED)', () => {
  assert.deepEqual(A.cashImports, PINS.A.cashImports,
    `index.html cash-helpers import set changed (money wiring): pinned [${PINS.A.cashImports.join(', ')}] got [${A.cashImports.join(', ')}]`);
});
t('A money DOM/CSS pin equals the pin (cuadre receipt CSS / container edit → RED; a stripped marker → RED)', () => {
  assert.deepEqual(A.domCss.problems, [], `money DOM/CSS problems:\n  ${A.domCss.problems.join('\n  ')}`);
  assert.deepEqual(A.domCss.containerIds, PINS.A.domCss.containerIds, 'money container id set drifted from the pin');
  assert.deepEqual(sortedKeys(A.domCss.hashes), sortedKeys(PINS.A.domCss.hashes), 'money DOM/CSS slice set drifted from the pin');
  const moved = sortedKeys(A.domCss.hashes).filter((k) => A.domCss.hashes[k] !== PINS.A.domCss.hashes[k]);
  assert.deepEqual(moved, [], `money DOM/CSS content changed: ${moved.join(', ')}`);
});

// ---------- C: purity + inventory + vendored ----------
t('C purity + inventory + vendored are clean (impurity / rewired pure import / file add-delete-rename / changed pay mirror → RED)', () => {
  assert.deepEqual(C.problems, [], `C problems:\n  ${C.problems.join('\n  ')}`);
});
t('C discovery is non-empty (guard-integrity: pinned inventory/vendored sets are present)', () => {
  assert.ok(PINNED_PRODUCTION.length > 0, 'PINNED_PRODUCTION is empty — inventory pin missing');
  assert.ok(Object.keys(VENDORED_SHA).length > 0, 'VENDORED_SHA is empty — vendored pin missing');
  assert.ok(C.inventory.count > 0, 'live production inventory is empty — discovery broke');
});

console.log(`✓ money-freeze.guard: ${passed} checks passed (B ${B.membership.length} · A ${A.surfaces.length} + domCss ${Object.keys(A.domCss.hashes).length} · C inv ${C.inventory.count}/${PINNED_PRODUCTION.length} + vendored ${Object.keys(VENDORED_SHA).length})`);
