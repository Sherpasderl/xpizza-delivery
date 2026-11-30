'use strict';
// The read-only preflight of the live delivery-PIN setting (PLAN-5f-pin-config-validator-rollout r1 §5): classes and counts only, and
// «incompatible» exactly when a stored value would be read differently (or refused) by the new validator.
// Run: node tools/delivery-pin-preflight.test.js
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const P = require('./delivery-pin-preflight-core');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

assert.deepStrictEqual([P.classify(null).node, P.classify(null).incompatible, P.classify('x').incompatible, P.classify(undefined).threshold], ['absent', [], ['node'], 'absent']);
ok('an absent node is compatible (the defaults); a node that is not an object is incompatible');

const T = (v) => P.classify({ min_food_cents: v });
assert.deepStrictEqual([undefined, 150000, 10000, 2000000, 9900, 1, 0, 2000100, 99999999, 10050, 'lots', 1.5].map((v) => (v === undefined ? P.classify({}) : T(v)).threshold),
  ['absent', 'in_domain', 'in_domain', 'in_domain', 'below_min', 'below_min', 'below_min', 'above_max', 'above_max', 'malformed', 'malformed', 'malformed'], '🔴 PF-THRESHOLD-CLASS: every boundary');
assert.deepStrictEqual([undefined, 3, 10, 2, 11, 'x'].map((v) => P.classify(v === undefined ? {} : { max_attempts: v }).attempts), ['absent', 'in_domain', 'in_domain', 'below_min', 'above_max', 'malformed'], '🔴 PF-ATTEMPTS-CLASS: every boundary');
assert.deepStrictEqual([T(150000), T(90000), T(1), T(99999999), T(10050), T('lots')].map((c) => [c.threshold_decision_changes, c.incompatible]),
  [[false, []], [false, []], [true, ['threshold']], [true, ['threshold']], [true, ['threshold']], [false, ['threshold']]], '🔴 PF-THRESHOLD-HALT: an out-of-domain threshold is incompatible; «changes» is honest');
ok('threshold / attempts classes at every boundary; «changes» says when the old and the new reader would decide on a different threshold');

const sel = P.classify({ enforce_all: true, enforce_rids: { r_a: true, r_b: true }, rollout: { stage: 'canary_ok', canary_rids: { r_a: true } }, pending_audit: { 3: {}, 4: {} } });
assert.deepStrictEqual([sel.enforce_all, sel.enforce_rids, sel.enforce_rids_count, sel.rollout, sel.stage, sel.canary_count, sel.pending_audit_count, sel.selector_fits_stage, sel.incompatible],
  ['true', 'well_formed', 2, 'valid', 'canary_ok', 1, 2, false, ['selector_outside_stage']], '🔴 PF-SELECTOR-STAGE: a selector outside its stage is incompatible');
assert.deepStrictEqual(P.classify({ enforce_all: 'true', enforce_rids: { r_a: 1 }, rollout: { stage: 'LIVE' } }).incompatible, ['enforce_all', 'enforce_rids', 'rollout'], '🔴 PF-SHAPES: malformed selector / rollout shapes');
assert.deepStrictEqual(P.classify({ enforce_rids: { r_a: true } }).incompatible, ['selector_outside_stage'], 'enforcement stored with no rollout node (dark) is incompatible: the owner sets the stage first');
assert.deepStrictEqual(P.classify({ enforce_all: true, rollout: { stage: 'all_ok' } }).incompatible, [], '🔴 PF-ALL-OK: enforce_all at all_ok is compatible');
assert.deepStrictEqual([[null, {}, {}], [null, {}], { 1: {} }, [], 'x'].map((p) => P.classify({ pending_audit: p }).pending_audit_count), [2, 1, 1, 0, 0], '🔴 PF-PENDING-ARRAY: the waiting payloads are counted in the array form the database returns (empty slots are not payloads)');
ok('selector and rollout shapes; a selector outside its stage is incompatible');

// names and counts only: no stored value, restaurant id or uid in any printed line
const secret = { min_food_cents: 77700, max_attempts: 9, enforce_rids: { r_secret_rid: true }, rollout: { stage: 'canary_ok', canary_rids: { r_secret_rid: true } }, updated_by: 'uid_secret', version: 31337 };
const printed = P.lines(P.classify(secret)).join('\n');
assert.ok(!/77700|r_secret_rid|uid_secret|31337/.test(printed) && /threshold: in_domain · attempts: in_domain/.test(printed) && /compatible$/.test(printed), `🔴 the report leaks a value:\n${printed}`);
assert.ok(/INCOMPATIBLE: threshold — HALT the deploy/.test(P.lines(T(1)).join('\n')));
ok('the report prints classes and counts only; an incompatible node says HALT');

const src = fs.readFileSync(path.join(__dirname, 'delivery-pin-preflight.js'), 'utf8');
assert.ok(!/\.set\(|\.update\(|\.transaction\(|\.remove\(|\.push\(/.test(src), '🔴 the preflight writes');
assert.strictEqual(src.split(".once('value')").length - 1, 1, '🔴 exactly ONE read');
assert.ok(src.indexOf('requireProject({ requireFlag: true })') < src.indexOf("require('firebase-admin')") && /process\.exit\(c\.incompatible\.length \? 1 : 0\)/.test(src), '🔴 the project guard first; exit 1 on an incompatible node');
ok('the CLI: explicit --project, one read, no write, exit 1 when incompatible');
console.log(`delivery-pin-preflight: OK (${n})`);
