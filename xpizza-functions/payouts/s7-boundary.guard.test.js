'use strict';
// PAYOUTS S7 (PLAN-payouts-s7-FINAL §3.1, §3.4; advisor ruling 12-05) — S7's static boundary guards.
// Run: node --test payouts/s7-boundary.guard.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const FN = path.resolve(__dirname, '..');
const isTest = (rel) => /(^|\/)test\//.test(rel) || /\.test\.js$/.test(rel) || /(^|\/)_[^/]*\.js$/.test(rel);
function jsFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) jsFiles(p, out); else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

// TEST DEBT (advisor ruling 12-05, Option A). ledger/bac_imports has no writer on this base, so the S7 negative-week cells commit their card
// weeks through ONE seed (test/_payouts-world.js bacSeed). The moment S4's REAL import writer exists, those cells must switch to it.
test('BAC-SEED-DEBT: no non-test writer of ledger/bac_imports exists yet (when one lands, switch the seeded cells to it)', () => {
  const writers = jsFiles(FN).map((p) => path.relative(FN, p)).filter((rel) => !isTest(rel) && rel !== 'payouts/s7-boundary.guard.test.js')
    .filter((rel) => /bac_imports/.test(fs.readFileSync(path.join(FN, rel), 'utf8')))
    .filter((rel) => /bac_imports[^\n]*\)\s*\.\s*(set|update|transaction|push)\(|['"`]ledger\/bac_imports\/[^'"`]*['"`]\s*\]?\s*:/.test(fs.readFileSync(path.join(FN, rel), 'utf8')));
  assert.deepStrictEqual(writers, [], `🔴 BAC-SEED-DEBT: a real writer of ledger/bac_imports now exists (${writers.join(', ')}). Switch these S7 cells from PW.bacSeed to it: `
    + 'NEG-AFTER-GAP-HOLDS, NEW-NEGATIVE-AFTER-PREP, EXACT-ZERO / NONPOSITIVE, NEGATIVE-CARRY (mutants s7-11, s7-12, s7-39, s7-40), plus BAC-SEED-ONLY-UNLOCK.');
});

// §3.1 SOURCE-HASH (s7-25) RETIRED by advisor ruling 12-05 (rule 6c): S7 depends on seal BEHAVIOUR, which its cells hold by running the
// real seal; a standing byte pin over shared seal files would repeat the Codex gate and go red at every legitimate seal edit.

// ── ONLY-WRITER (§2.8): S7 is the ONE writer of `disbursement` ops, so the bounded check can find every op by id
test('ONLY-WRITER: no source outside tools/payout-pay-core.js creates a disbursement op', () => {
  const writers = jsFiles(FN).map((p) => path.relative(FN, p)).filter((rel) => !isTest(rel))
    .filter((rel) => /createOp\(\s*[^,]+,\s*['"`]disbursement['"`]/.test(fs.readFileSync(path.join(FN, rel), 'utf8')));
  assert.deepStrictEqual(writers, ['tools/payout-pay-core.js'], `🔴 ONLY-WRITER: disbursement writers = ${writers.join(', ')}`);
});
