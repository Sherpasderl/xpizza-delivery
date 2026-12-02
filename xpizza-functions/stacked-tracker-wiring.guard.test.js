'use strict';
// STACKED-TRACKER — the index.js inverse-fold guard for this slice. Run: node stacked-tracker-wiring.guard.test.js
//   (i)  unapplyStackedTracker(index.js) === ebc8564:index.js BYTE-FOR-BYTE (needs git history — any worktree of
//        this repo has it), with sensitivity: a byte changed inside a hunk, a byte changed outside every hunk,
//        and a duplicated hunk are each detected.
//   (ii) the inverse is NOT a no-op: the live index.js genuinely differs from ebc8564 (the slice is present), so
//        dropping this inverse from a composed chain would surface as a RED fold — never a silent pass.
// The downstream integration fold (this inverse applied FIRST — the slice landed on top of PB-2 @ ebc8564 — then
// add-product B's inverse, then A's, then D4-c4/D4-c5 → e1aeb3f / bb37684) is proven by order-control-wiring,
// addproduct-wiring, addproduct-b-wiring, portal/portal-split and catalog/identity-record-guards.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { unapplyStackedTracker, INDEX_HUNKS } = require('./tools/stacked-tracker-inverse');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const read = (f) => require('./tools/alertkind-module-inverse').unapplyAlertKindModule(f, require('./tools/bdisc-module-inverse').unapplyBdiscModule(f, require('./tools/psweep-module-inverse').unapplyPsweepModule(f, require('./tools/mrr-module-inverse').unapplyMrrModule(f, require('./tools/cpark-module-inverse').unapplyCparkModule(f, require('./tools/ratt-module-inverse').unapplyRattModule(f, require('./tools/rbrefs-module-inverse').unapplyRbrefsModule(f, require('./tools/sdkpay-module-inverse').unapplySdkPayModule(f, require('./tools/keymode-module-inverse').unapplyKeyModeModule(f, require('./tools/frozenkeys-module-inverse').unapplyFrozenKeysModule(f, require('./tools/resolvelines-module-inverse').unapplyResolveLinesModule(f, require('./tools/reservedkeys-module-inverse').unapplyReservedKeysModule(f, require('./tools/s1d-module-inverse').unapplyS1dModule(f, require('./tools/s2-module-inverse').unapplyS2Module(f, require('./tools/dpao-module-inverse').unapplyDpaoModule(f, require('./tools/confirmretire-module-inverse').unapplyConfirmRetireModule(f, require('./tools/zones-module-inverse').unapplyZonesModule(f, require('./tools/envlim-module-inverse').unapplyEnvlimModule(f, require('./tools/s1srv-module-inverse').unapplyS1srvModule(f, require('./tools/memberreads-module-inverse').unapplyMemberReadsModule(f, require('./tools/grpid-module-inverse').unapplyGrpidModule(f, require('./tools/s3choice-module-inverse').unapplyS3choiceModule(f, require('./tools/extrasflip-module-inverse').unapplyExtrasflipModule(f, require('./tools/rewardgroups-module-inverse').unapplyRewardGroupsModule(f, require('./tools/s2bext-module-inverse').unapplyS2bextModule(f, require('./tools/s4sect-module-inverse').unapplyS4sectModule(f, require('./tools/d3live-module-inverse').unapplyD3liveModule(f, require('./tools/statscmp-module-inverse').unapplyStatsCmpModule(f, require('./tools/p2aiso-module-inverse').unapplyP2aIsoModule(f, require('./tools/dirwire-module-inverse').unapplyDirwireModule(f, require('./tools/salesmulti-module-inverse').unapplySalesMultiModule(f, require('./tools/d4-intake-inverse').unapplyD4Module(f, require('./tools/mktprice-module-inverse').unapplyMktPriceModule(f, require('./tools/audience-module-inverse').unapplyAudienceModule(f, require('./tools/ledgers1-module-inverse').unapplyLedgerS1Module(f, require('./tools/privacy-module-inverse').unapplyPrivacyModule(f, fs.readFileSync(path.join(__dirname, f), 'utf8')))))))))))))))))))))))))))))))))))));
// D4-c2b landed on top of this slice (main 2cb5a1c): its one delimited block (tools/d4c2b-inverse.js) is reversed FIRST.
// D12b landed on top of D4-c2b: its ONE delimited, byte-pinned index.js block (tools/d12b-inverse.js unapplyD12bIndex) is reversed
// after the WhatsApp-cancel block (tools/wacancel-inverse.js unapplyWaCancelIndex), which is reversed after the per-product extras blocks
// (tools/extras-inverse.js unapplyExtrasIndex — the newest, reversed FIRST).
const idx = require('./tools/d4c2b-inverse').unapplyD4c2b(require('./tools/d12b-inverse').unapplyD12bIndex(require('./tools/wacancel-inverse').unapplyWaCancelIndex(require('./tools/extras-inverse').unapplyExtrasIndex(require('./tools/serial3-inverse').unapplySerial3Index(require('./tools/h0-inverse').unapplyH0Index(require('./tools/s1a-inverse').unapplyS1aIndex(require('./tools/a1-inverse').unapplyA1Index(require('./tools/s1b-inverse').unapplyS1bIndex(require('./tools/s5-inverse').unapplyS5Index(require('./tools/h1-inverse').unapplyH1Index(require('./tools/h1c-inverse').unapplyH1cIndex(require('./tools/signup-inverse').unapplySignupIndex(require('./tools/unassign-inverse').unapplyUnassignIndex(require('./tools/tracker-fixes-inverse').unapplyTrackerFixesIndex(require('./tools/release-race-inverse').unapplyReleaseRaceIndex(require('./tools/brand-server-inverse').unapplyBrandServerIndex(require('./tools/dlite-push-inverse').unapplyDlitePushIndex(require('./tools/membership-inverse').unapplyMembershipIndex(require('./tools/portalui-inverse').unapplyPortalUiIndex(require('./tools/menu-warm-inverse').unapplyMenuWarmIndex(require('./tools/o1b-inverse').unapplyO1bIndex(require('./tools/stackseq-inverse').unapplyStackseqIndex(require('./tools/drvf-inverse').unapplyDrvfIndex(require('./tools/drvc-inverse').unapplyDrvcIndex(require('./tools/wahealth-inverse').unapplyWaHealthIndex(require('./tools/formsignal-inverse').unapplyFormSignalIndex(require('./tools/driver-ledger-inverse').unapplyDriverLedgerIndex(require('./tools/s3a-inverse').unapplyS3aIndex(require('./tools/s3b-inverse').unapplyS3bIndex(require('./tools/s3c-inverse').unapplyS3cIndex(require('./tools/s5r-inverse').unapplyS5rIndex(require('./tools/s2tip-inverse').unapplyS2tipIndex(require('./tools/s2app-inverse').unapplyS2appIndex(require('./tools/area-inverse').unapplyAreaIndex(require('./tools/formbake-inverse').unapplyFormbakeIndex(require('./tools/s4hours-inverse').unapplyS4HoursIndex(require('./tools/pausa-inverse').unapplyPausaIndex(require('./tools/mem512-inverse').unapplyMem512Index(require('./tools/checkout-inverse').unapplyCheckoutIndex(require('./tools/lifecycle-inverse').unapplyLifecycleIndex(require('./tools/intl-inverse').unapplyIntlIndex(require('./tools/photos-inverse').unapplyPhotosIndex(require('./tools/hostedrace-module-inverse').unapplyHostedRaceModule('index.js', require('./tools/p5a-inverse').unapplyP5aIndex(require('./tools/sd-inverse').unapplySdIndex(require('./tools/sb-inverse').unapplySbIndex(require('./tools/tippref-inverse').unapplyTipprefIndex(read('index.js')))))))))))))))))))))))))))))))))))))))))))))))));
const BASE = execFileSync('git', ['show', 'ebc8564:xpizza-functions/index.js'], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 27 });

// ── (i) proof: the fold reconstructs the baseline ──
assert.strictEqual(unapplyStackedTracker(idx), BASE,
  '🔴 index.js minus the stacked-tracker hunks is not ebc8564:index.js — something beyond the stated seams changed');
assert.strictEqual(INDEX_HUNKS.length, 2, 'exactly two index.js hunks (the require + the OFD stacked-waiting block)');
{
  // a byte changed INSIDE a hunk is detected (break the require-line hunk)
  const inHunk = idx.replace('shouldMarkStackedWaiting, stackedWaitingTxn', 'shouldMarkStackedWaiting, stackedWaitingTxN');
  assert.notStrictEqual(inHunk, idx, 'the inside-hunk mutation actually changed the source');
  let detected; try { detected = unapplyStackedTracker(inHunk) !== BASE; } catch (_) { detected = true; }
  assert.ok(detected, 'a byte changed INSIDE a hunk is detected');
  // a byte changed OUTSIDE every hunk is detected (whitespace on the trigger declaration)
  const outside = idx.replace('exports.sendOrderStatusNotifications = onValueWritten(', 'exports.sendOrderStatusNotifications = onValueWritten( ');
  assert.notStrictEqual(outside, idx, 'the outside-hunk mutation actually changed the source');
  assert.notStrictEqual(unapplyStackedTracker(outside), BASE, 'a byte changed OUTSIDE every hunk is detected');
  // a duplicated hunk is refused
  assert.throws(() => unapplyStackedTracker(idx + INDEX_HUNKS[0][0]), /occurs 2×/, 'a duplicated hunk is refused');
}
ok(`PROOF (i): unapplyStackedTracker(index.js) === ebc8564:index.js byte-for-byte (${INDEX_HUNKS.length} hunks); inside / outside / duplicated changes each detected`);

// ── (ii) non-vacuity: the inverse does real work ──
assert.notStrictEqual(idx, BASE,
  '🔴 the live index.js already equals ebc8564 — the stacked-tracker slice is MISSING; the inverse would be a no-op');
// and the two hunks are genuinely present in the live source (each exactly once)
for (const [cand] of INDEX_HUNKS) {
  assert.strictEqual(idx.split(cand).length - 1, 1, `each hunk candidate is present exactly once: ${JSON.stringify(cand.slice(0, 60))}`);
}
ok('PROOF (ii): the live index.js differs from ebc8564 and both hunks are present — the inverse is not a no-op');

console.log(`stacked-tracker-wiring.guard: OK (${n} cases)`);
