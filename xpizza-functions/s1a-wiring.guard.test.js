'use strict';
// S1a — index.js wiring guard (PLAN-S1 §15).
//   PROOF: tools/s1a-inverse.js reverses ALL the S1a index.js edits (the svc-assigner handle + the 7 ownership/shift
//   writer conversions + the 4 driver-callable hard-stops + the two requires) back to c83f2f9:index.js BYTE-FOR-BYTE,
//   each hunk exactly once — the inverse every other index.js fold guard applies FIRST (newest-first). A byte inside a
//   hunk, a duplicated hunk, a missing anchor and a byte outside every hunk are each detected.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { HUNKS, applyS1aIndex, unapplyS1aIndex } = require('./tools/s1a-inverse');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const read = (f) => require('./tools/alertkind-module-inverse').unapplyAlertKindModule(f, require('./tools/bdisc-module-inverse').unapplyBdiscModule(f, require('./tools/psweep-module-inverse').unapplyPsweepModule(f, require('./tools/mrr-module-inverse').unapplyMrrModule(f, require('./tools/cpark-module-inverse').unapplyCparkModule(f, require('./tools/ratt-module-inverse').unapplyRattModule(f, require('./tools/rbrefs-module-inverse').unapplyRbrefsModule(f, require('./tools/sdkpay-module-inverse').unapplySdkPayModule(f, require('./tools/keymode-module-inverse').unapplyKeyModeModule(f, require('./tools/frozenkeys-module-inverse').unapplyFrozenKeysModule(f, require('./tools/resolvelines-module-inverse').unapplyResolveLinesModule(f, require('./tools/reservedkeys-module-inverse').unapplyReservedKeysModule(f, require('./tools/s1d-module-inverse').unapplyS1dModule(f, require('./tools/s2-module-inverse').unapplyS2Module(f, require('./tools/dpao-module-inverse').unapplyDpaoModule(f, require('./tools/confirmretire-module-inverse').unapplyConfirmRetireModule(f, require('./tools/zones-module-inverse').unapplyZonesModule(f, require('./tools/envlim-module-inverse').unapplyEnvlimModule(f, require('./tools/s1srv-module-inverse').unapplyS1srvModule(f, require('./tools/memberreads-module-inverse').unapplyMemberReadsModule(f, require('./tools/grpid-module-inverse').unapplyGrpidModule(f, require('./tools/s3choice-module-inverse').unapplyS3choiceModule(f, require('./tools/extrasflip-module-inverse').unapplyExtrasflipModule(f, require('./tools/rewardgroups-module-inverse').unapplyRewardGroupsModule(f, require('./tools/s2bext-module-inverse').unapplyS2bextModule(f, require('./tools/s4sect-module-inverse').unapplyS4sectModule(f, require('./tools/d3live-module-inverse').unapplyD3liveModule(f, require('./tools/statscmp-module-inverse').unapplyStatsCmpModule(f, require('./tools/p2aiso-module-inverse').unapplyP2aIsoModule(f, require('./tools/dirwire-module-inverse').unapplyDirwireModule(f, require('./tools/salesmulti-module-inverse').unapplySalesMultiModule(f, require('./tools/d4-intake-inverse').unapplyD4Module(f, require('./tools/mktprice-module-inverse').unapplyMktPriceModule(f, require('./tools/audience-module-inverse').unapplyAudienceModule(f, require('./tools/ledgers1-module-inverse').unapplyLedgerS1Module(f, require('./tools/privacy-module-inverse').unapplyPrivacyModule(f, fs.readFileSync(path.join(__dirname, f), 'utf8')))))))))))))))))))))))))))))))))))));
const BASE = 'c83f2f9';   // the rebase base (S2, atop G2+H0+serial3); S1a's edits are the only index.js delta on top of it
const baseIdx = execFileSync('git', ['show', `${BASE}:xpizza-functions/index.js`], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 28 });
const real = require('./tools/a1-inverse').unapplyA1Index(require('./tools/s1b-inverse').unapplyS1bIndex(require('./tools/s5-inverse').unapplyS5Index(require('./tools/h1-inverse').unapplyH1Index(require('./tools/h1c-inverse').unapplyH1cIndex(require('./tools/signup-inverse').unapplySignupIndex(require('./tools/unassign-inverse').unapplyUnassignIndex(require('./tools/tracker-fixes-inverse').unapplyTrackerFixesIndex(require('./tools/release-race-inverse').unapplyReleaseRaceIndex(require('./tools/brand-server-inverse').unapplyBrandServerIndex(require('./tools/dlite-push-inverse').unapplyDlitePushIndex(require('./tools/membership-inverse').unapplyMembershipIndex(require('./tools/portalui-inverse').unapplyPortalUiIndex(require('./tools/menu-warm-inverse').unapplyMenuWarmIndex(require('./tools/o1b-inverse').unapplyO1bIndex(require('./tools/stackseq-inverse').unapplyStackseqIndex(require('./tools/drvf-inverse').unapplyDrvfIndex(require('./tools/drvc-inverse').unapplyDrvcIndex(require('./tools/wahealth-inverse').unapplyWaHealthIndex(require('./tools/formsignal-inverse').unapplyFormSignalIndex(require('./tools/driver-ledger-inverse').unapplyDriverLedgerIndex(require('./tools/s3a-inverse').unapplyS3aIndex(require('./tools/s3b-inverse').unapplyS3bIndex(require('./tools/s3c-inverse').unapplyS3cIndex(require('./tools/s5r-inverse').unapplyS5rIndex(require('./tools/s2tip-inverse').unapplyS2tipIndex(require('./tools/s2app-inverse').unapplyS2appIndex(require('./tools/area-inverse').unapplyAreaIndex(require('./tools/formbake-inverse').unapplyFormbakeIndex(require('./tools/s4hours-inverse').unapplyS4HoursIndex(require('./tools/pausa-inverse').unapplyPausaIndex(require('./tools/mem512-inverse').unapplyMem512Index(require('./tools/checkout-inverse').unapplyCheckoutIndex(require('./tools/lifecycle-inverse').unapplyLifecycleIndex(require('./tools/intl-inverse').unapplyIntlIndex(require('./tools/photos-inverse').unapplyPhotosIndex(require('./tools/hostedrace-module-inverse').unapplyHostedRaceModule('index.js', require('./tools/p5a-inverse').unapplyP5aIndex(require('./tools/sd-inverse').unapplySdIndex(require('./tools/sb-inverse').unapplySbIndex(require('./tools/tippref-inverse').unapplyTipprefIndex(read('index.js'))))))))))))))))))))))))))))))))))))))))));   // H1a (newest) is reversed FIRST, then PLAN-S5, then S1b, then PLAN-A A-1

// ── 1. the inverse reproduces the base byte-for-byte ──
assert.strictEqual(unapplyS1aIndex(real), baseIdx, `🔴 index.js minus the S1a edits is not ${BASE}:index.js`);
assert.notStrictEqual(unapplyS1aIndex(real), real, 'non-vacuity: the S1a edits are present and reversed');
ok(`unapplyS1aIndex(index.js) === ${BASE}:index.js byte-for-byte (${HUNKS.length} hunks, each reversed exactly once)`);

// ── 2. forward/inverse are exact mutual inverses on the base ──
assert.strictEqual(applyS1aIndex(baseIdx), real, `🔴 applyS1aIndex(${BASE}:index.js) does not reproduce the committed index.js`);
assert.strictEqual(unapplyS1aIndex(applyS1aIndex(baseIdx)), baseIdx, 'round-trip is identity on the base');
ok('applyS1aIndex and unapplyS1aIndex are exact mutual inverses');

// ── 3. sensitivity — a byte INSIDE a hunk, a DUPLICATED hunk, a MISSING anchor, a byte OUTSIDE every hunk ──
{
  const h = HUNKS.find((x) => x.now.includes('await pickHandle(db)'));   // a representative modification hunk
  assert.throws(() => unapplyS1aIndex(real.replace(h.now, h.now.replace('await pickHandle(db)', 'await pickHandle(DB)'))), /occurs 0×/, 'a byte INSIDE a hunk is detected (anchor no longer matches)');
  assert.throws(() => unapplyS1aIndex(real + h.now), /occurs 2×/, 'a DUPLICATED hunk is detected');
}
{
  const g = HUNKS.find((x) => x.now.includes('assertDriverCallerActive(uid'));
  assert.throws(() => unapplyS1aIndex(real.replace(g.now, '')), /occurs 0×/, 'a MISSING anchor (hunk removed) is detected');
}
{
  const outside = '// s1a-wiring outside-byte probe\n' + real;   // a byte that belongs to no hunk
  assert.notStrictEqual(outside, real, 'premise');
  assert.notStrictEqual(unapplyS1aIndex(outside), baseIdx, 'a byte OUTSIDE every hunk survives the inverse and fails the base pin');
}
ok('a byte inside a hunk, a duplicated hunk, a missing anchor, and a byte outside every hunk are each detected');

// ── 4. the edits are actually wired (not just reversible) ──
assert.ok(/require\('\.\/lib\/svc-handle'\)/.test(real) && /require\('\.\/lib\/driver-callable-guard'\)/.test(real), 'both S1a modules are required');
assert.ok(!/svcAssignerDb\(\)/.test(real), 'index.js no longer calls svcAssignerDb directly — the handle comes from the flag-gated pickHandle');
assert.strictEqual((real.match(/const svcDb = await pickHandle\(db\);/g) || []).length, 4, 'all 4 handlers select the handle via the flag-gated pickHandle');
assert.strictEqual((real.match(/svcWriteOrFallback\(db, svcDb, \(h\) =>/g) || []).length, 7, 'all 7 ownership/shift writes (3 claims + 4 finalize/shift-open) go through svcWriteOrFallback');
assert.strictEqual((real.match(/claimDelivery\(h,/g) || []).length, 3, 'all 3 CAS claims take the selected handle');
assert.strictEqual((real.match(/await assertDriverCallerActive\(uid, request\.auth\?\.token,/g) || []).length, 4, 'all 4 driver callables call the hard-stop guard');
ok('wired: flag-gated pickHandle on 4 handlers; svcWriteOrFallback on all 7 ownership/shift writes; the hard-stop on all 4 driver callables');

console.log(`\ns1a-wiring.guard: OK (${n})`);
