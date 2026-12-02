'use strict';
// ORCHESTRATION O1b (PLAN-orch-o1b r3 T9) — index.js's O1b footprint is EXACTLY the stated hunks (the four lifecycle names in the
// ops early branch's PORTAL_OPS_TARGETS and their re-exports on the portal-ops export line):
//   (i)  unapplyO1bIndex(index.js) === acf32fc8:index.js byte-for-byte; inside / outside / duplicated / missing each detected;
//   (ii) unapplyO1bFold(require('./tools/mem512-inverse').unapplyMem512Index(foldPortalSplit())) === foldPortalSplit(acf32fc8:index.js) (the fold consumes the early branch);
//   (iii) the ops group exports exactly the 11 names (index.js's same-object re-export: portal/ops-split.test.js cell 5).
// Run: node o1b-wiring.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { unapplyO1bIndex, unapplyO1bFold, INDEX_HUNKS } = require('./tools/o1b-inverse');
const BASE = 'ffdbc1e1';   // R-WIRE train re-point: M6^1, the train state just before O1b merged (the slice's own base was acf32fc8)
const { foldPortalSplit } = require('./tools/portal-split');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const real = require('./tools/p5a-inverse').unapplyP5aIndex(require('./tools/intl-inverse').unapplyIntlIndex(require('./tools/stackseq-inverse').unapplyStackseqIndex(require('./tools/drvf-inverse').unapplyDrvfIndex(require('./tools/drvc-inverse').unapplyDrvcIndex(require('./tools/wahealth-inverse').unapplyWaHealthIndex(require('./tools/formsignal-inverse').unapplyFormSignalIndex(require('./tools/s4hours-inverse').unapplyS4HoursIndex(require('./tools/driver-ledger-inverse').unapplyDriverLedgerIndex(require('./tools/s3a-inverse').unapplyS3aIndex(require('./tools/s3b-inverse').unapplyS3bIndex(require('./tools/s3c-inverse').unapplyS3cIndex(require('./tools/s5r-inverse').unapplyS5rIndex(require('./tools/s2tip-inverse').unapplyS2tipIndex(require('./tools/s2app-inverse').unapplyS2appIndex(require('./tools/area-inverse').unapplyAreaIndex(require('./tools/formbake-inverse').unapplyFormbakeIndex(require('./tools/pausa-inverse').unapplyPausaIndex(require('./tools/mem512-inverse').unapplyMem512Index(require('./tools/checkout-inverse').unapplyCheckoutIndex(require('./tools/lifecycle-inverse').unapplyLifecycleIndex(require('./tools/photos-inverse').unapplyPhotosIndex(require('./tools/hostedrace-module-inverse').unapplyHostedRaceModule('index.js', require('./tools/sd-inverse').unapplySdIndex(require('./tools/sb-inverse').unapplySbIndex(require('./tools/tippref-inverse').unapplyTipprefIndex(require('./tools/bdisc-module-inverse').unapplyBdiscModule('index.js', require('./tools/psweep-module-inverse').unapplyPsweepModule('index.js', require('./tools/mrr-module-inverse').unapplyMrrModule('index.js', require('./tools/cpark-module-inverse').unapplyCparkModule('index.js', require('./tools/ratt-module-inverse').unapplyRattModule('index.js', require('./tools/sdkpay-module-inverse').unapplySdkPayModule('index.js', require('./tools/keymode-module-inverse').unapplyKeyModeModule('index.js', require('./tools/frozenkeys-module-inverse').unapplyFrozenKeysModule('index.js', require('./tools/resolvelines-module-inverse').unapplyResolveLinesModule('index.js', require('./tools/reservedkeys-module-inverse').unapplyReservedKeysModule('index.js', require('./tools/s1d-module-inverse').unapplyS1dModule('index.js', require('./tools/s2-module-inverse').unapplyS2Module('index.js', require('./tools/dpao-module-inverse').unapplyDpaoModule('index.js', require('./tools/confirmretire-module-inverse').unapplyConfirmRetireModule('index.js', require('./tools/zones-module-inverse').unapplyZonesModule('index.js', require('./tools/envlim-module-inverse').unapplyEnvlimModule('index.js', require('./tools/statscmp-module-inverse').unapplyStatsCmpModule('index.js', require('./tools/p2aiso-module-inverse').unapplyP2aIsoModule('index.js', require('./tools/dirwire-module-inverse').unapplyDirwireModule('index.js', require('./tools/salesmulti-module-inverse').unapplySalesMultiModule('index.js', require('./tools/d4-intake-inverse').unapplyD4Module('index.js', require('./tools/mktprice-module-inverse').unapplyMktPriceModule('index.js', require('./tools/audience-module-inverse').unapplyAudienceModule('index.js', require('./tools/ledgers1-module-inverse').unapplyLedgerS1Module('index.js', require('./tools/s1srv-module-inverse').unapplyS1srvModule('index.js', require('./tools/memberreads-module-inverse').unapplyMemberReadsModule('index.js', require('./tools/d3live-module-inverse').unapplyD3liveModule('index.js', require('./tools/s2bext-module-inverse').unapplyS2bextModule('index.js', require('./tools/privacy-module-inverse').unapplyPrivacyModule('index.js', fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8')))))))))))))))))))))))))))))))))))   /* DRYRUN R-WIRE (2e): photos A1/A2 (newest) innermost */ ))))))))))))) /* DRYRUN R-WIRE (2e): 10 cross-side layers innermost */))))))));   // R-WIRE train re-point: the newer train slices reversed first (formsignal innermost → wahealth → drvc → drvf → stackseq)
const base = execFileSync('git', ['show', `${BASE}:xpizza-functions/index.js`], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 27 });

assert.notStrictEqual(real, base, 'non-vacuity: the slice is present');
assert.strictEqual(INDEX_HUNKS.length, 2, 'exactly two hunks');
assert.strictEqual(unapplyO1bIndex(real), base, `🔴 index.js minus the O1b hunks is not ${BASE}:index.js`);
for (const [now] of INDEX_HUNKS) {
  const k = Math.floor(now.length / 2);
  const inside = real.replace(now, now.slice(0, k) + (now[k] === '#' ? '%' : '#') + now.slice(k + 1));
  assert.throws(() => unapplyO1bIndex(inside), /occurs 0×/, 'a byte changed INSIDE a hunk');
  assert.throws(() => unapplyO1bIndex(real + now), /occurs 2×/, 'a duplicated hunk');
  assert.throws(() => unapplyO1bIndex(real.replace(now, '')), /occurs 0×/, 'a missing hunk');
}
assert.notStrictEqual(unapplyO1bIndex(real.replace('exports.quoteOrder = onRequest(', 'exports.quoteOrder  = onRequest(')), base, 'a byte OUTSIDE every hunk survives');
ok(`PROOF: unapplyO1bIndex(index.js) === ${BASE}:index.js byte-for-byte (2 hunks, each once); inside / outside / duplicated / missing each detected`);

assert.strictEqual(unapplyO1bFold(foldPortalSplit(undefined, real)), foldPortalSplit(undefined, base), `🔴 the portal fold minus the O1b export hunk is not the ${BASE} fold`);
assert.throws(() => unapplyO1bFold(foldPortalSplit(undefined, real) + INDEX_HUNKS.find(([now]) => now.includes('PORTAL_OPS_TARGETS'))[0]), /early-branch hunk survived/, 'the top hunk must never survive the fold');
ok('FOLD: unapplyO1bFold(foldPortalSplit()) equals the base fold; the early-branch hunk never survives the fold');

const ops = require('./portal/ops-functions');
const NEW = ['createBranchDraft', 'updateBranchProfile', 'setBranchActive', 'deleteBranchDraft'];
assert.strictEqual(Object.keys(ops).length, 11);
for (const k of NEW) assert.strictEqual(typeof ops[k], 'function', `ops-functions exports ${k}`);
ok('the ops group exports the 11 names (index.js\'s full-load re-export of them as the SAME objects is portal/ops-split.test.js cell 5)');

console.log(`\no1b-wiring: OK (${n})`);
