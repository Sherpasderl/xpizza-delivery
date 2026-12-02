'use strict';
// DRIVER F — index.js wiring guard (index.js is not require-safe, so the trigger's wiring is pinned by source text): the
// trigger listens on the report path, retries, calls the core, and does NOT catch the core's errors (retry:true must see them).
// Run: node drvf-wiring.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const src = require('./tools/p5a-inverse').unapplyP5aIndex(require('./tools/intl-inverse').unapplyIntlIndex(require('./tools/drvc-inverse').unapplyDrvcIndex(require('./tools/wahealth-inverse').unapplyWaHealthIndex(require('./tools/formsignal-inverse').unapplyFormSignalIndex(require('./tools/s4hours-inverse').unapplyS4HoursIndex(require('./tools/driver-ledger-inverse').unapplyDriverLedgerIndex(require('./tools/s3a-inverse').unapplyS3aIndex(require('./tools/s3b-inverse').unapplyS3bIndex(require('./tools/s3c-inverse').unapplyS3cIndex(require('./tools/s5r-inverse').unapplyS5rIndex(require('./tools/s2tip-inverse').unapplyS2tipIndex(require('./tools/s2app-inverse').unapplyS2appIndex(require('./tools/area-inverse').unapplyAreaIndex(require('./tools/formbake-inverse').unapplyFormbakeIndex(require('./tools/pausa-inverse').unapplyPausaIndex(require('./tools/mem512-inverse').unapplyMem512Index(require('./tools/checkout-inverse').unapplyCheckoutIndex(require('./tools/lifecycle-inverse').unapplyLifecycleIndex(require('./tools/photos-inverse').unapplyPhotosIndex(require('./tools/hostedrace-module-inverse').unapplyHostedRaceModule('index.js', require('./tools/sd-inverse').unapplySdIndex(require('./tools/sb-inverse').unapplySbIndex(require('./tools/tippref-inverse').unapplyTipprefIndex(require('./tools/bdisc-module-inverse').unapplyBdiscModule('index.js', require('./tools/psweep-module-inverse').unapplyPsweepModule('index.js', require('./tools/mrr-module-inverse').unapplyMrrModule('index.js', require('./tools/cpark-module-inverse').unapplyCparkModule('index.js', require('./tools/ratt-module-inverse').unapplyRattModule('index.js', require('./tools/sdkpay-module-inverse').unapplySdkPayModule('index.js', require('./tools/keymode-module-inverse').unapplyKeyModeModule('index.js', require('./tools/frozenkeys-module-inverse').unapplyFrozenKeysModule('index.js', require('./tools/resolvelines-module-inverse').unapplyResolveLinesModule('index.js', require('./tools/reservedkeys-module-inverse').unapplyReservedKeysModule('index.js', require('./tools/s1d-module-inverse').unapplyS1dModule('index.js', require('./tools/s2-module-inverse').unapplyS2Module('index.js', require('./tools/dpao-module-inverse').unapplyDpaoModule('index.js', require('./tools/confirmretire-module-inverse').unapplyConfirmRetireModule('index.js', require('./tools/zones-module-inverse').unapplyZonesModule('index.js', require('./tools/envlim-module-inverse').unapplyEnvlimModule('index.js', require('./tools/statscmp-module-inverse').unapplyStatsCmpModule('index.js', require('./tools/p2aiso-module-inverse').unapplyP2aIsoModule('index.js', require('./tools/dirwire-module-inverse').unapplyDirwireModule('index.js', require('./tools/salesmulti-module-inverse').unapplySalesMultiModule('index.js', require('./tools/d4-intake-inverse').unapplyD4Module('index.js', require('./tools/mktprice-module-inverse').unapplyMktPriceModule('index.js', require('./tools/audience-module-inverse').unapplyAudienceModule('index.js', require('./tools/ledgers1-module-inverse').unapplyLedgerS1Module('index.js', require('./tools/s1srv-module-inverse').unapplyS1srvModule('index.js', require('./tools/memberreads-module-inverse').unapplyMemberReadsModule('index.js', require('./tools/d3live-module-inverse').unapplyD3liveModule('index.js', require('./tools/s2bext-module-inverse').unapplyS2bextModule('index.js', require('./tools/privacy-module-inverse').unapplyPrivacyModule('index.js', fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8')))))))))))))))))))))))))))))))))))   /* DRYRUN R-WIRE (2e): photos A1/A2 (newest) innermost */ ))))))))))))) /* DRYRUN R-WIRE (2e): 10 cross-side layers innermost */))))));   // the newer slices reversed first: formsignal innermost → wahealth → DRIVER C (R-WIRE train re-point)
const a = src.indexOf('/* drvf:begin */'); const b = src.indexOf('/* drvf:end */');
assert.ok(a > 0 && b > a, 'DRVF-WIRE-BLOCK the drvf block exists exactly once');
assert.strictEqual(src.indexOf('/* drvf:begin */', a + 1), -1, 'DRVF-WIRE-ONCE');
const block = src.slice(a, b);
assert.match(block, /exports\.alertOnDriverProblem = onValueCreated\(/, 'DRVF-WIRE-EXPORT');
assert.match(block, /ref: '\/driver_problems\/\{oid\}\/\{pid\}'/, 'DRVF-WIRE-PATH');
assert.match(block, /retry: true/, 'DRVF-WIRE-RETRY retry:true');
assert.match(block, /await driverProblemAlertCore\(getDatabase\(\), \{ oid: event\.params\.oid, pid: event\.params\.pid, rec: event\.data\.val\(\), now: Date\.now\(\) \}, \{ resolveDriverName \}\)/, 'DRVF-WIRE-CALL the core is awaited with the event params and the shared name cascade');
assert.doesNotMatch(block, /\bcatch\b|\btry\b/, 'DRVF-WIRE-NOCATCH the wrapper must not swallow the core\'s errors');
assert.doesNotMatch(src.slice(0, a) + src.slice(b), /driver_problems/, 'DRVF-WIRE-SOLE no index.js code outside the drvf block touches driver_problems');
console.log('  ✓ drvf wiring: path, retry:true, awaited core, no catch, sole reference');

// the slice's index.js footprint is ONLY that block: the inverse returns the base (the parent of the commit that introduced the
// block, or HEAD while it is uncommitted) byte-for-byte, and it is the LAST thing in index.js
const { execFileSync } = require('child_process');
const { unapplyDrvfIndex, BEGIN, END } = require('./tools/drvf-inverse');
const git = (args) => execFileSync('git', args, { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 27 });
const BASE = 'a354e3db';   // R-WIRE train re-point: M8a^1, the train state just before F merged (git log -S must not be used on the train branch)
const base = git(['show', `${BASE}:xpizza-functions/index.js`]);
assert.strictEqual(unapplyDrvfIndex(src), base, 'DRVF-INV-BASE index.js minus the drvf block is not the base index.js — something outside the block changed');
assert.notStrictEqual(unapplyDrvfIndex(src), src, 'DRVF-INV-NONVACUOUS');
assert.ok(src.trimEnd().endsWith(END), 'DRVF-INV-LAST the drvf block is the LAST thing in index.js');
const blk = src.slice(src.indexOf(BEGIN), src.indexOf(END) + END.length);
assert.throws(() => unapplyDrvfIndex(src.replace(BEGIN, '/* drvf:begn */')), /not found exactly once/, 'DRVF-INV-BEGIN');
assert.throws(() => unapplyDrvfIndex(src.replace(END, '/* drvf:ed */')), /not found exactly once/, 'DRVF-INV-END');
assert.throws(() => unapplyDrvfIndex(src + `\n${blk}\n`), /exactly once/, 'DRVF-INV-DUP');
const outside = src.replace('exports.getSalesStats = portalFunctions.getSalesStats;', 'exports.getSalesStats = portalFunctions.getSalesStats; ');
assert.notStrictEqual(outside, src, 'premise: the outside probe edits something');
assert.notStrictEqual(unapplyDrvfIndex(outside), base, 'DRVF-INV-OUTSIDE a byte OUTSIDE the block survives the inverse and fails the base pin');
console.log(`  ✓ drvf inverse: index.js minus the block === base (${BASE}) byte-for-byte; the block is last; missing / duplicate / outside each caught`);
