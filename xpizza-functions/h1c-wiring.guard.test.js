'use strict';
// H1c-server (PLAN-H1c) — the slice's index.js footprint is ONE delimited block at the END of index.js, nothing else.
// Run: node h1c-wiring.guard.test.js
//   1. unapplyH1cIndex(index.js) === H1a's approved index.js byte-for-byte (the parent of the commit that introduced the block, found
//      with git log -S, or HEAD's index.js while the block is still uncommitted); H1a's own inverse then still reaches its base.
//   2. Sensitivity: a missing delimiter, a second block and a byte outside are each caught.
//   3. The block holds only comments, ONE require of merchant-push-wiring, and re-exports of exactly its names.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { unapplyH1cIndex, BEGIN, END } = require('./tools/h1c-inverse');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const real = require('./tools/signup-inverse').unapplySignupIndex(require('./tools/unassign-inverse').unapplyUnassignIndex(require('./tools/tracker-fixes-inverse').unapplyTrackerFixesIndex(require('./tools/release-race-inverse').unapplyReleaseRaceIndex(require('./tools/brand-server-inverse').unapplyBrandServerIndex(require('./tools/dlite-push-inverse').unapplyDlitePushIndex(require('./tools/membership-inverse').unapplyMembershipIndex(require('./tools/portalui-inverse').unapplyPortalUiIndex(require('./tools/menu-warm-inverse').unapplyMenuWarmIndex(require('./tools/o1b-inverse').unapplyO1bIndex(require('./tools/stackseq-inverse').unapplyStackseqIndex(require('./tools/drvf-inverse').unapplyDrvfIndex(require('./tools/drvc-inverse').unapplyDrvcIndex(require('./tools/wahealth-inverse').unapplyWaHealthIndex(require('./tools/formsignal-inverse').unapplyFormSignalIndex(require('./tools/driver-ledger-inverse').unapplyDriverLedgerIndex(require('./tools/s3a-inverse').unapplyS3aIndex(require('./tools/s3b-inverse').unapplyS3bIndex(require('./tools/s3c-inverse').unapplyS3cIndex(require('./tools/s5r-inverse').unapplyS5rIndex(require('./tools/s2tip-inverse').unapplyS2tipIndex(require('./tools/s2app-inverse').unapplyS2appIndex(require('./tools/area-inverse').unapplyAreaIndex(require('./tools/formbake-inverse').unapplyFormbakeIndex(require('./tools/s4hours-inverse').unapplyS4HoursIndex(require('./tools/pausa-inverse').unapplyPausaIndex(require('./tools/mem512-inverse').unapplyMem512Index(require('./tools/checkout-inverse').unapplyCheckoutIndex(require('./tools/lifecycle-inverse').unapplyLifecycleIndex(require('./tools/intl-inverse').unapplyIntlIndex(require('./tools/photos-inverse').unapplyPhotosIndex(require('./tools/hostedrace-module-inverse').unapplyHostedRaceModule('index.js', require('./tools/p5a-inverse').unapplyP5aIndex(require('./tools/sd-inverse').unapplySdIndex(require('./tools/sb-inverse').unapplySbIndex(require('./tools/tippref-inverse').unapplyTipprefIndex(require('./tools/bdisc-module-inverse').unapplyBdiscModule('index.js', require('./tools/psweep-module-inverse').unapplyPsweepModule('index.js', require('./tools/mrr-module-inverse').unapplyMrrModule('index.js', require('./tools/cpark-module-inverse').unapplyCparkModule('index.js', require('./tools/ratt-module-inverse').unapplyRattModule('index.js', require('./tools/sdkpay-module-inverse').unapplySdkPayModule('index.js', require('./tools/keymode-module-inverse').unapplyKeyModeModule('index.js', require('./tools/frozenkeys-module-inverse').unapplyFrozenKeysModule('index.js', require('./tools/resolvelines-module-inverse').unapplyResolveLinesModule('index.js', require('./tools/reservedkeys-module-inverse').unapplyReservedKeysModule('index.js', require('./tools/s1d-module-inverse').unapplyS1dModule('index.js', require('./tools/s2-module-inverse').unapplyS2Module('index.js', require('./tools/dpao-module-inverse').unapplyDpaoModule('index.js', require('./tools/confirmretire-module-inverse').unapplyConfirmRetireModule('index.js', require('./tools/zones-module-inverse').unapplyZonesModule('index.js', require('./tools/envlim-module-inverse').unapplyEnvlimModule('index.js', require('./tools/statscmp-module-inverse').unapplyStatsCmpModule('index.js', require('./tools/p2aiso-module-inverse').unapplyP2aIsoModule('index.js', require('./tools/dirwire-module-inverse').unapplyDirwireModule('index.js', require('./tools/salesmulti-module-inverse').unapplySalesMultiModule('index.js', require('./tools/d4-intake-inverse').unapplyD4Module('index.js', require('./tools/mktprice-module-inverse').unapplyMktPriceModule('index.js', require('./tools/audience-module-inverse').unapplyAudienceModule('index.js', require('./tools/ledgers1-module-inverse').unapplyLedgerS1Module('index.js', require('./tools/s1srv-module-inverse').unapplyS1srvModule('index.js', require('./tools/memberreads-module-inverse').unapplyMemberReadsModule('index.js', require('./tools/d3live-module-inverse').unapplyD3liveModule('index.js', require('./tools/s2bext-module-inverse').unapplyS2bextModule('index.js', require('./tools/privacy-module-inverse').unapplyPrivacyModule('index.js', fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8'))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))));   // the signup slice (newer) is reversed FIRST
const git = (args) => execFileSync('git', args, { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 27 });
const introducing = git(['log', '--format=%H', '-S', BEGIN, '--', 'index.js']).trim().split('\n').filter(Boolean).pop();
const base = introducing ? git(['show', `${introducing}^:xpizza-functions/index.js`]) : git(['show', 'HEAD:xpizza-functions/index.js']);

assert.strictEqual(unapplyH1cIndex(real), base, '🔴 index.js minus the h1c block is not H1a\'s index.js — something outside the block changed');
assert.notStrictEqual(unapplyH1cIndex(real), real, 'non-vacuity: the block is present');
assert.ok(real.trimEnd().endsWith(END), 'the h1c block is the LAST thing in index.js');
ok(`unapplyH1cIndex(index.js) === H1a's index.js byte-for-byte (base ${introducing ? `${introducing.slice(0, 8)}^` : 'HEAD'}); the block is last`);

const block = real.slice(real.indexOf(BEGIN), real.indexOf(END) + END.length);
assert.throws(() => unapplyH1cIndex(real.replace(BEGIN, '/* h1c:begn */')), /not found exactly once/);
assert.throws(() => unapplyH1cIndex(real.replace(END, '/* h1c:ed */')), /not found exactly once/);
assert.throws(() => unapplyH1cIndex(real + `\n${block}\n`), /exactly once/);
const outside = real.replace('exports.getSalesStats = portalFunctions.getSalesStats;', 'exports.getSalesStats = portalFunctions.getSalesStats; ');
assert.notStrictEqual(unapplyH1cIndex(outside), base, 'a byte OUTSIDE the block survives the inverse and fails the base pin');
ok('sensitivity: missing begin, missing end, a second block and a byte outside are each caught');

const lines = block.split('\n').slice(1, -1).filter((l) => !l.startsWith('//'));
assert.strictEqual(lines[0], "const merchantPushFunctions = require('./merchant/merchant-push-wiring');");
const names = Object.keys(require('./merchant/merchant-push-wiring')).sort();
const exported = lines.slice(1).map((l) => { const m = l.match(/^exports\.(\w+) = merchantPushFunctions\.(\w+);$/); assert.ok(m && m[1] === m[2], `a plain re-export: ${l}`); return m[1]; }).sort();
assert.deepStrictEqual(exported, names);
assert.deepStrictEqual(names, ['merchantPendingOrders', 'merchantPushOnAnswered', 'merchantPushOnStatus', 'merchantRegisterPush', 'merchantUnregisterPush']);
ok(`the block only re-exports merchant-push-wiring by name: ${names.join(', ')}`);
console.log(`h1c-wiring.guard: OK (${n})`);
