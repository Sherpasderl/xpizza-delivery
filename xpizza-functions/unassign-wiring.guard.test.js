'use strict';
// UNASSIGN (PLAN-unassign-prepickup r1.2) — the index.js inverse-fold guard for this slice. Run: node unassign-wiring.guard.test.js
//   (i)  unapplyUnassignIndex(index.js) === e8e77e24:index.js BYTE-FOR-BYTE (needs git history), with sensitivity: a byte changed
//        inside a hunk, a byte changed outside every hunk, and a duplicated hunk are each detected.
//   (ii) non-vacuity: the live index.js differs from e8e77e24 and both hunks are present.
// This slice is the newest, so its inverse is applied INNERMOST (first) in every downstream index.js fold consumer.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { unapplyUnassignIndex, INDEX_HUNKS } = require('./tools/unassign-inverse');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const idx = require('./tools/tracker-fixes-inverse').unapplyTrackerFixesIndex(require('./tools/release-race-inverse').unapplyReleaseRaceIndex(require('./tools/brand-server-inverse').unapplyBrandServerIndex(require('./tools/dlite-push-inverse').unapplyDlitePushIndex(require('./tools/membership-inverse').unapplyMembershipIndex(require('./tools/portalui-inverse').unapplyPortalUiIndex(require('./tools/menu-warm-inverse').unapplyMenuWarmIndex(require('./tools/o1b-inverse').unapplyO1bIndex(require('./tools/stackseq-inverse').unapplyStackseqIndex(require('./tools/drvf-inverse').unapplyDrvfIndex(require('./tools/drvc-inverse').unapplyDrvcIndex(require('./tools/wahealth-inverse').unapplyWaHealthIndex(require('./tools/formsignal-inverse').unapplyFormSignalIndex(require('./tools/driver-ledger-inverse').unapplyDriverLedgerIndex(require('./tools/s3a-inverse').unapplyS3aIndex(require('./tools/s3b-inverse').unapplyS3bIndex(require('./tools/s3c-inverse').unapplyS3cIndex(require('./tools/s5r-inverse').unapplyS5rIndex(require('./tools/s2tip-inverse').unapplyS2tipIndex(require('./tools/s2app-inverse').unapplyS2appIndex(require('./tools/area-inverse').unapplyAreaIndex(require('./tools/formbake-inverse').unapplyFormbakeIndex(require('./tools/s4hours-inverse').unapplyS4HoursIndex(require('./tools/pausa-inverse').unapplyPausaIndex(require('./tools/mem512-inverse').unapplyMem512Index(require('./tools/checkout-inverse').unapplyCheckoutIndex(require('./tools/lifecycle-inverse').unapplyLifecycleIndex(require('./tools/intl-inverse').unapplyIntlIndex(require('./tools/photos-inverse').unapplyPhotosIndex(require('./tools/hostedrace-module-inverse').unapplyHostedRaceModule('index.js', require('./tools/p5a-inverse').unapplyP5aIndex(require('./tools/sd-inverse').unapplySdIndex(require('./tools/sb-inverse').unapplySbIndex(require('./tools/tippref-inverse').unapplyTipprefIndex(require('./tools/bdisc-module-inverse').unapplyBdiscModule('index.js', require('./tools/psweep-module-inverse').unapplyPsweepModule('index.js', require('./tools/mrr-module-inverse').unapplyMrrModule('index.js', require('./tools/cpark-module-inverse').unapplyCparkModule('index.js', require('./tools/ratt-module-inverse').unapplyRattModule('index.js', require('./tools/sdkpay-module-inverse').unapplySdkPayModule('index.js', require('./tools/keymode-module-inverse').unapplyKeyModeModule('index.js', require('./tools/frozenkeys-module-inverse').unapplyFrozenKeysModule('index.js', require('./tools/resolvelines-module-inverse').unapplyResolveLinesModule('index.js', require('./tools/reservedkeys-module-inverse').unapplyReservedKeysModule('index.js', require('./tools/s1d-module-inverse').unapplyS1dModule('index.js', require('./tools/s2-module-inverse').unapplyS2Module('index.js', require('./tools/dpao-module-inverse').unapplyDpaoModule('index.js', require('./tools/confirmretire-module-inverse').unapplyConfirmRetireModule('index.js', require('./tools/zones-module-inverse').unapplyZonesModule('index.js', require('./tools/envlim-module-inverse').unapplyEnvlimModule('index.js', require('./tools/statscmp-module-inverse').unapplyStatsCmpModule('index.js', require('./tools/dirwire-module-inverse').unapplyDirwireModule('index.js', require('./tools/salesmulti-module-inverse').unapplySalesMultiModule('index.js', require('./tools/d4-intake-inverse').unapplyD4Module('index.js', require('./tools/mktprice-module-inverse').unapplyMktPriceModule('index.js', require('./tools/audience-module-inverse').unapplyAudienceModule('index.js', require('./tools/ledgers1-module-inverse').unapplyLedgerS1Module('index.js', require('./tools/s1srv-module-inverse').unapplyS1srvModule('index.js', require('./tools/memberreads-module-inverse').unapplyMemberReadsModule('index.js', require('./tools/d3live-module-inverse').unapplyD3liveModule('index.js', require('./tools/s2bext-module-inverse').unapplyS2bextModule('index.js', require('./tools/privacy-module-inverse').unapplyPrivacyModule('index.js', fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8')))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))));   // TRACKER FIXES landed on top of UNASSIGN (train 09fb9705): its inverse is reversed first
const BASE = execFileSync('git', ['show', 'e8e77e24:xpizza-functions/index.js'], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 27 });

assert.strictEqual(unapplyUnassignIndex(idx), BASE, '🔴 index.js minus the unassign hunks is not e8e77e24:index.js — something beyond the stated seams changed');
assert.strictEqual(INDEX_HUNKS.length, 2, 'exactly two index.js hunks (the auth sibling + wrapper, the unassignOrder adapter)');
{
  const inHunk = idx.replace("byKind: 'recon_secret' }", "byKind: 'recon_secreT' }");
  assert.notStrictEqual(inHunk, idx, 'the inside-hunk mutation actually changed the source');
  let detected; try { detected = unapplyUnassignIndex(inHunk) !== BASE; } catch (_) { detected = true; }
  assert.ok(detected, 'a byte changed INSIDE a hunk is detected');
  const outside = idx.replace('exports.cancelPaidOrder = onRequest(', 'exports.cancelPaidOrder = onRequest( ');
  assert.notStrictEqual(outside, idx, 'the outside-hunk mutation actually changed the source');
  assert.notStrictEqual(unapplyUnassignIndex(outside), BASE, 'a byte changed OUTSIDE every hunk is detected');
  assert.throws(() => unapplyUnassignIndex(idx + INDEX_HUNKS[1][0]), /occurs 2×/, 'a duplicated hunk is refused');
}
ok(`PROOF (i): unapplyUnassignIndex(index.js) === e8e77e24:index.js byte-for-byte (${INDEX_HUNKS.length} hunks); inside / outside / duplicated changes each detected`);

assert.notStrictEqual(idx, BASE, '🔴 the live index.js already equals e8e77e24 — the unassign slice is MISSING; the inverse would be a no-op');
for (const [cand] of INDEX_HUNKS) assert.strictEqual(idx.split(cand).length - 1, 1, `each hunk candidate is present exactly once: ${JSON.stringify(cand.slice(0, 60))}`);
assert.ok(INDEX_HUNKS.some(([c]) => c.includes('exports.unassignOrder = onRequest(')) && INDEX_HUNKS.some(([c]) => c.includes('async function authorizeDispatcherActionWithUid(req)')), 'the hunks are the endpoint and the auth sibling');
ok('PROOF (ii): the live index.js differs from e8e77e24 and both hunks (endpoint + auth sibling) are present — the inverse is not a no-op');

console.log(`unassign-wiring.guard: OK (${n} cases)`);
