'use strict';
// S1b — index.js wiring guard (PLAN-S1b §8). PROOF: tools/s1b-inverse.js removes the 2 S1b index.js blocks, so
// unapplyS1bIndex(index.js) === the S1a index.js layer (applyS1aIndex(c83f2f9:index.js)) byte-for-byte. An edit
// inside a block, a missing delimiter, a third block and a byte outside the blocks are each detected. The six admin
// callables + the Auth-sync sweep + the ops require are actually wired.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { unapplyS1bIndex, BLOCKS } = require('./tools/s1b-inverse');
const { applyS1aIndex } = require('./tools/s1a-inverse');
const { unapplyA1Index } = require('./tools/a1-inverse'); // S1b now restacks on A-1; A-1 sits between S1b and S1a

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const read = (f) => require('./tools/alertkind-module-inverse').unapplyAlertKindModule(f, require('./tools/bdisc-module-inverse').unapplyBdiscModule(f, require('./tools/psweep-module-inverse').unapplyPsweepModule(f, require('./tools/mrr-module-inverse').unapplyMrrModule(f, require('./tools/cpark-module-inverse').unapplyCparkModule(f, require('./tools/ratt-module-inverse').unapplyRattModule(f, require('./tools/rbrefs-module-inverse').unapplyRbrefsModule(f, require('./tools/sdkpay-module-inverse').unapplySdkPayModule(f, require('./tools/keymode-module-inverse').unapplyKeyModeModule(f, require('./tools/frozenkeys-module-inverse').unapplyFrozenKeysModule(f, require('./tools/resolvelines-module-inverse').unapplyResolveLinesModule(f, require('./tools/reservedkeys-module-inverse').unapplyReservedKeysModule(f, require('./tools/s1d-module-inverse').unapplyS1dModule(f, require('./tools/s2-module-inverse').unapplyS2Module(f, require('./tools/dpao-module-inverse').unapplyDpaoModule(f, require('./tools/confirmretire-module-inverse').unapplyConfirmRetireModule(f, require('./tools/zones-module-inverse').unapplyZonesModule(f, require('./tools/envlim-module-inverse').unapplyEnvlimModule(f, require('./tools/s1srv-module-inverse').unapplyS1srvModule(f, require('./tools/memberreads-module-inverse').unapplyMemberReadsModule(f, require('./tools/grpid-module-inverse').unapplyGrpidModule(f, require('./tools/s3choice-module-inverse').unapplyS3choiceModule(f, require('./tools/extrasflip-module-inverse').unapplyExtrasflipModule(f, require('./tools/rewardgroups-module-inverse').unapplyRewardGroupsModule(f, require('./tools/s2bext-module-inverse').unapplyS2bextModule(f, require('./tools/s4sect-module-inverse').unapplyS4sectModule(f, require('./tools/d3live-module-inverse').unapplyD3liveModule(f, require('./tools/statscmp-module-inverse').unapplyStatsCmpModule(f, require('./tools/p2aiso-module-inverse').unapplyP2aIsoModule(f, require('./tools/dirwire-module-inverse').unapplyDirwireModule(f, require('./tools/salesmulti-module-inverse').unapplySalesMultiModule(f, require('./tools/d4-intake-inverse').unapplyD4Module(f, require('./tools/mktprice-module-inverse').unapplyMktPriceModule(f, require('./tools/audience-module-inverse').unapplyAudienceModule(f, require('./tools/ledgers1-module-inverse').unapplyLedgerS1Module(f, require('./tools/privacy-module-inverse').unapplyPrivacyModule(f, fs.readFileSync(path.join(__dirname, f), 'utf8')))))))))))))))))))))))))))))))))))));
const S2 = 'c83f2f9';
const s2Idx = execFileSync('git', ['show', `${S2}:xpizza-functions/index.js`], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 28 });
const s1aIdx = applyS1aIndex(s2Idx); // the S1a index.js layer S1b sits on (deterministic across rebases)
const real = require('./tools/s5-inverse').unapplyS5Index(require('./tools/h1-inverse').unapplyH1Index(require('./tools/h1c-inverse').unapplyH1cIndex(require('./tools/signup-inverse').unapplySignupIndex(require('./tools/unassign-inverse').unapplyUnassignIndex(require('./tools/tracker-fixes-inverse').unapplyTrackerFixesIndex(require('./tools/release-race-inverse').unapplyReleaseRaceIndex(require('./tools/brand-server-inverse').unapplyBrandServerIndex(require('./tools/dlite-push-inverse').unapplyDlitePushIndex(require('./tools/membership-inverse').unapplyMembershipIndex(require('./tools/portalui-inverse').unapplyPortalUiIndex(require('./tools/menu-warm-inverse').unapplyMenuWarmIndex(require('./tools/o1b-inverse').unapplyO1bIndex(require('./tools/stackseq-inverse').unapplyStackseqIndex(require('./tools/drvf-inverse').unapplyDrvfIndex(require('./tools/drvc-inverse').unapplyDrvcIndex(require('./tools/wahealth-inverse').unapplyWaHealthIndex(require('./tools/formsignal-inverse').unapplyFormSignalIndex(require('./tools/driver-ledger-inverse').unapplyDriverLedgerIndex(require('./tools/s3a-inverse').unapplyS3aIndex(require('./tools/s3b-inverse').unapplyS3bIndex(require('./tools/s3c-inverse').unapplyS3cIndex(require('./tools/s5r-inverse').unapplyS5rIndex(require('./tools/s2tip-inverse').unapplyS2tipIndex(require('./tools/s2app-inverse').unapplyS2appIndex(require('./tools/area-inverse').unapplyAreaIndex(require('./tools/formbake-inverse').unapplyFormbakeIndex(require('./tools/s4hours-inverse').unapplyS4HoursIndex(require('./tools/pausa-inverse').unapplyPausaIndex(require('./tools/mem512-inverse').unapplyMem512Index(require('./tools/checkout-inverse').unapplyCheckoutIndex(require('./tools/lifecycle-inverse').unapplyLifecycleIndex(require('./tools/intl-inverse').unapplyIntlIndex(require('./tools/photos-inverse').unapplyPhotosIndex(require('./tools/hostedrace-module-inverse').unapplyHostedRaceModule('index.js', require('./tools/p5a-inverse').unapplyP5aIndex(require('./tools/sd-inverse').unapplySdIndex(require('./tools/sb-inverse').unapplySbIndex(require('./tools/tippref-inverse').unapplyTipprefIndex(read('index.js'))))))))))))))))))))))))))))))))))))))));   // H1c, H1a, then PLAN-S5 are reversed FIRST

// 1. the inverses reproduce the S1a layer byte-for-byte. S1b restacks on A-1, so S1b is INNERMOST: strip the
//    S1b blocks first, then A-1's, to reach the S1a index.js layer (both inverses proven byte-exact).
assert.strictEqual(unapplyA1Index(unapplyS1bIndex(real)), s1aIdx, '🔴 index.js minus the S1b and A-1 blocks is not the S1a index.js');
assert.notStrictEqual(unapplyS1bIndex(real), real, 'non-vacuity: the S1b blocks are present and removed');
ok(`unapplyA1Index(unapplyS1bIndex(index.js)) === S1a:index.js byte-for-byte (${BLOCKS.length} S1b blocks, A-1 innermost-but-one)`);

// 2. sensitivity — an edit inside a block, a missing delimiter, a third block, a byte outside every block
assert.throws(() => unapplyS1bIndex(real.replace("require('./lib/driver-admin-ops')", "require('./lib/driver-admin-OPS')")), /differs from its pinned bytes/, 'an edit INSIDE a block is caught by the SHA pin');
assert.throws(() => unapplyS1bIndex(real.replace('/* s1b:end require */\n', '')), /expected exactly 2/, 'a missing delimiter is caught');
assert.throws(() => unapplyS1bIndex(real.replace('exports.inviteDriver', '/* s1b:begin x */\n/* s1b:end x */\nexports.inviteDriver')), /expected exactly 2/, 'a third block is caught');
{ const outside = '// s1b-wiring outside-byte probe\n' + real; assert.notStrictEqual(unapplyA1Index(unapplyS1bIndex(outside)), s1aIdx, 'a byte OUTSIDE the blocks survives and fails the pin'); }
ok('edit-inside, missing-delimiter, third-block and outside-byte are each detected');

// 3. wired — the six admin callables + the sweep + the require are present
for (const name of ['inviteDriver', 'submitDriverProfile', 'approveDriver', 'setDriverSuspended', 'setDriverDeactivated', 'reactivate'])
  assert.ok(new RegExp(`exports\\.${name} = onCall\\(`).test(real), `🔴 ${name} onCall missing`);
assert.ok(/exports\.syncDriverAuthSweep = onSchedule\(/.test(real), '🔴 syncDriverAuthSweep onSchedule missing');
assert.ok(/const adminOps = require\('\.\/lib\/driver-admin-ops'\)/.test(real), '🔴 driver-admin-ops require missing');
ok('wired: 6 admin callables + the Auth-sync sweep + the ops require are present');

console.log(`\ns1b-wiring.guard: OK (${n})`);
