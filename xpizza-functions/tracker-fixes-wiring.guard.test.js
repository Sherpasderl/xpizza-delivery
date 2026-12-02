'use strict';
// TRACKER FIXES T8 (BUILD r1.5 §4) — the index.js inverse-fold guard for this slice. Run: node tracker-fixes-wiring.guard.test.js
//   (i)  unapplyTrackerFixesIndex(index.js) === 09fb9705:index.js BYTE-FOR-BYTE; a byte changed inside a hunk, outside every hunk,
//        and a duplicated hunk are each detected;
//   (ii) non-vacuity: the live index.js differs from 09fb9705, every hunk is present exactly once, and the hunks carry the flag
//        decision, the recompute trigger exports and the ingest fence.
// Base = the train tip 09fb9705 (train/next-after-e8e77e24: main e8e77e24 + the unassign endpoint et al.) the slice restacked onto.
// This slice is the newest layer, so its inverse is applied INNERMOST in every index.js fold consumer.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { unapplyTrackerFixesIndex, INDEX_HUNKS } = require('./tools/tracker-fixes-inverse');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const idx = require('./tools/release-race-inverse').unapplyReleaseRaceIndex(require('./tools/brand-server-inverse').unapplyBrandServerIndex(require('./tools/dlite-push-inverse').unapplyDlitePushIndex(require('./tools/membership-inverse').unapplyMembershipIndex(require('./tools/portalui-inverse').unapplyPortalUiIndex(require('./tools/menu-warm-inverse').unapplyMenuWarmIndex(require('./tools/o1b-inverse').unapplyO1bIndex(require('./tools/stackseq-inverse').unapplyStackseqIndex(require('./tools/drvf-inverse').unapplyDrvfIndex(require('./tools/drvc-inverse').unapplyDrvcIndex(require('./tools/wahealth-inverse').unapplyWaHealthIndex(require('./tools/formsignal-inverse').unapplyFormSignalIndex(require('./tools/driver-ledger-inverse').unapplyDriverLedgerIndex(require('./tools/s3a-inverse').unapplyS3aIndex(require('./tools/s3b-inverse').unapplyS3bIndex(require('./tools/s3c-inverse').unapplyS3cIndex(require('./tools/s5r-inverse').unapplyS5rIndex(require('./tools/s2tip-inverse').unapplyS2tipIndex(require('./tools/s2app-inverse').unapplyS2appIndex(require('./tools/area-inverse').unapplyAreaIndex(require('./tools/formbake-inverse').unapplyFormbakeIndex(require('./tools/s4hours-inverse').unapplyS4HoursIndex(require('./tools/pausa-inverse').unapplyPausaIndex(require('./tools/mem512-inverse').unapplyMem512Index(require('./tools/checkout-inverse').unapplyCheckoutIndex(require('./tools/lifecycle-inverse').unapplyLifecycleIndex(require('./tools/intl-inverse').unapplyIntlIndex(require('./tools/photos-inverse').unapplyPhotosIndex(require('./tools/hostedrace-module-inverse').unapplyHostedRaceModule('index.js', require('./tools/p5a-inverse').unapplyP5aIndex(require('./tools/sd-inverse').unapplySdIndex(require('./tools/sb-inverse').unapplySbIndex(require('./tools/tippref-inverse').unapplyTipprefIndex(require('./tools/bdisc-module-inverse').unapplyBdiscModule('index.js', require('./tools/psweep-module-inverse').unapplyPsweepModule('index.js', require('./tools/mrr-module-inverse').unapplyMrrModule('index.js', require('./tools/cpark-module-inverse').unapplyCparkModule('index.js', require('./tools/ratt-module-inverse').unapplyRattModule('index.js', require('./tools/sdkpay-module-inverse').unapplySdkPayModule('index.js', require('./tools/keymode-module-inverse').unapplyKeyModeModule('index.js', require('./tools/frozenkeys-module-inverse').unapplyFrozenKeysModule('index.js', require('./tools/resolvelines-module-inverse').unapplyResolveLinesModule('index.js', require('./tools/reservedkeys-module-inverse').unapplyReservedKeysModule('index.js', require('./tools/s1d-module-inverse').unapplyS1dModule('index.js', require('./tools/s2-module-inverse').unapplyS2Module('index.js', require('./tools/dpao-module-inverse').unapplyDpaoModule('index.js', require('./tools/confirmretire-module-inverse').unapplyConfirmRetireModule('index.js', require('./tools/zones-module-inverse').unapplyZonesModule('index.js', require('./tools/envlim-module-inverse').unapplyEnvlimModule('index.js', require('./tools/statscmp-module-inverse').unapplyStatsCmpModule('index.js', require('./tools/p2aiso-module-inverse').unapplyP2aIsoModule('index.js', require('./tools/dirwire-module-inverse').unapplyDirwireModule('index.js', require('./tools/salesmulti-module-inverse').unapplySalesMultiModule('index.js', require('./tools/d4-intake-inverse').unapplyD4Module('index.js', require('./tools/mktprice-module-inverse').unapplyMktPriceModule('index.js', require('./tools/audience-module-inverse').unapplyAudienceModule('index.js', require('./tools/ledgers1-module-inverse').unapplyLedgerS1Module('index.js', require('./tools/s1srv-module-inverse').unapplyS1srvModule('index.js', require('./tools/memberreads-module-inverse').unapplyMemberReadsModule('index.js', require('./tools/d3live-module-inverse').unapplyD3liveModule('index.js', require('./tools/s2bext-module-inverse').unapplyS2bextModule('index.js', require('./tools/privacy-module-inverse').unapplyPrivacyModule('index.js', fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8')))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))));   // DISPATCH-LITE PUSH (newest), BRAND-AGNOSTIC SERVER, then RELEASE RACE reversed first
const BASE = execFileSync('git', ['show', '09fb9705:xpizza-functions/index.js'], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 27 });

assert.strictEqual(unapplyTrackerFixesIndex(idx), BASE, '🔴 index.js minus the tracker-fixes hunks is not 09fb9705:index.js');
{
  const inHunk = idx.replace('exports.trackerOnOrderStatus = onValueWritten(', 'exports.trackerOnOrderStatuS = onValueWritten(');
  assert.notStrictEqual(inHunk, idx);
  let detected; try { detected = unapplyTrackerFixesIndex(inHunk) !== BASE; } catch (_) { detected = true; }
  assert.ok(detected, 'a byte changed INSIDE a hunk is detected');
  const outside = idx.replace('exports.cancelPaidOrder = onRequest(', 'exports.cancelPaidOrder = onRequest( ');
  assert.notStrictEqual(outside, idx);
  assert.notStrictEqual(unapplyTrackerFixesIndex(outside), BASE, 'a byte changed OUTSIDE every hunk is detected');
  assert.throws(() => unapplyTrackerFixesIndex(idx + INDEX_HUNKS[0][0]), /occurs 2×/, 'a duplicated hunk is refused');
}
ok(`PROOF (i): unapplyTrackerFixesIndex(index.js) === 09fb9705:index.js byte-for-byte (${INDEX_HUNKS.length} hunks); inside / outside / duplicated changes detected`);

assert.notStrictEqual(idx, BASE, '🔴 the live index.js equals 09fb9705 — the tracker-fixes slice is MISSING');
for (const [now] of INDEX_HUNKS) assert.strictEqual(idx.split(now).length - 1, 1, `hunk present once: ${JSON.stringify(now.slice(0, 60))}`);
const all = INDEX_HUNKS.map(([now]) => now).join('\n');
for (const must of ['trackerFixesEnabled(db)', 'exports.trackerOnOrderStatus', 'exports.trackerOnDriverShiftId', 'makeIngestUpdater({', "trackerHold('ingest:commit'"]) assert.ok(all.includes(must), `the hunks carry ${must}`);
ok('PROOF (ii): the live index.js differs from 09fb9705; every hunk is present once and they carry the flag decision, the recompute exports, the ingest fence and its holds');
console.log(`tracker-fixes-wiring.guard: OK (${n} cases)`);
