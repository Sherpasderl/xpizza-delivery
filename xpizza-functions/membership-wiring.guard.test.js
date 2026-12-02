'use strict';
// PLAN-portal-membership (codex build r1 P1-1) — the membership slice's index.js wiring:
//   1. PROOF: tools/membership-inverse.js turns index.js back into e8e77e24:index.js BYTE-FOR-BYTE (the one same-line hunk,
//      exactly once); a byte inside / outside / a duplicated / a missing hunk is each detected.
//   2. NON-VACUITY: the live index.js differs from the base, and the block exports every team endpoint by name from
//      access/team-http.js (whose names are exactly the core's ROUTES).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { HUNKS, unapplyMembershipIndex } = require('./tools/membership-inverse');
// train/next-after-2920b705: membership is stacked on origin/main 2920b705 (e8e77e24 + tracker-fixes + release-race + brand-agnostic
// server + dlite-push, none of which touch this hunk) — the SAME hunk restores 2920b705:index.js byte-for-byte; the guard pins that base.
const BASE = '2920b705';
const { ROUTES } = require('./access/team-http-core');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const real = require('./tools/portalui-inverse').unapplyPortalUiIndex(require('./tools/menu-warm-inverse').unapplyMenuWarmIndex(require('./tools/o1b-inverse').unapplyO1bIndex(require('./tools/stackseq-inverse').unapplyStackseqIndex(require('./tools/drvf-inverse').unapplyDrvfIndex(require('./tools/drvc-inverse').unapplyDrvcIndex(require('./tools/wahealth-inverse').unapplyWaHealthIndex(require('./tools/formsignal-inverse').unapplyFormSignalIndex(require('./tools/driver-ledger-inverse').unapplyDriverLedgerIndex(require('./tools/s3a-inverse').unapplyS3aIndex(require('./tools/s3b-inverse').unapplyS3bIndex(require('./tools/s3c-inverse').unapplyS3cIndex(require('./tools/s5r-inverse').unapplyS5rIndex(require('./tools/s2tip-inverse').unapplyS2tipIndex(require('./tools/s2app-inverse').unapplyS2appIndex(require('./tools/area-inverse').unapplyAreaIndex(require('./tools/formbake-inverse').unapplyFormbakeIndex(require('./tools/s4hours-inverse').unapplyS4HoursIndex(require('./tools/pausa-inverse').unapplyPausaIndex(require('./tools/mem512-inverse').unapplyMem512Index(require('./tools/checkout-inverse').unapplyCheckoutIndex(require('./tools/lifecycle-inverse').unapplyLifecycleIndex(require('./tools/intl-inverse').unapplyIntlIndex(require('./tools/photos-inverse').unapplyPhotosIndex(require('./tools/hostedrace-module-inverse').unapplyHostedRaceModule('index.js', require('./tools/p5a-inverse').unapplyP5aIndex(require('./tools/sd-inverse').unapplySdIndex(require('./tools/sb-inverse').unapplySbIndex(require('./tools/tippref-inverse').unapplyTipprefIndex(require('./tools/bdisc-module-inverse').unapplyBdiscModule('index.js', require('./tools/psweep-module-inverse').unapplyPsweepModule('index.js', require('./tools/mrr-module-inverse').unapplyMrrModule('index.js', require('./tools/cpark-module-inverse').unapplyCparkModule('index.js', require('./tools/ratt-module-inverse').unapplyRattModule('index.js', require('./tools/sdkpay-module-inverse').unapplySdkPayModule('index.js', require('./tools/keymode-module-inverse').unapplyKeyModeModule('index.js', require('./tools/frozenkeys-module-inverse').unapplyFrozenKeysModule('index.js', require('./tools/resolvelines-module-inverse').unapplyResolveLinesModule('index.js', require('./tools/reservedkeys-module-inverse').unapplyReservedKeysModule('index.js', require('./tools/s1d-module-inverse').unapplyS1dModule('index.js', require('./tools/s2-module-inverse').unapplyS2Module('index.js', require('./tools/dpao-module-inverse').unapplyDpaoModule('index.js', require('./tools/confirmretire-module-inverse').unapplyConfirmRetireModule('index.js', require('./tools/zones-module-inverse').unapplyZonesModule('index.js', require('./tools/envlim-module-inverse').unapplyEnvlimModule('index.js', require('./tools/statscmp-module-inverse').unapplyStatsCmpModule('index.js', require('./tools/p2aiso-module-inverse').unapplyP2aIsoModule('index.js', require('./tools/dirwire-module-inverse').unapplyDirwireModule('index.js', require('./tools/salesmulti-module-inverse').unapplySalesMultiModule('index.js', require('./tools/d4-intake-inverse').unapplyD4Module('index.js', require('./tools/mktprice-module-inverse').unapplyMktPriceModule('index.js', require('./tools/audience-module-inverse').unapplyAudienceModule('index.js', require('./tools/ledgers1-module-inverse').unapplyLedgerS1Module('index.js', require('./tools/s1srv-module-inverse').unapplyS1srvModule('index.js', require('./tools/memberreads-module-inverse').unapplyMemberReadsModule('index.js', require('./tools/d3live-module-inverse').unapplyD3liveModule('index.js', require('./tools/s2bext-module-inverse').unapplyS2bextModule('index.js', require('./tools/privacy-module-inverse').unapplyPrivacyModule('index.js', fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8')))))))))))))))))))))))))))))))))))))))))))))))))))))))))));   // PORTAL-UI 1a landed on top: stripped first
const baseIdx = execFileSync('git', ['show', `${BASE}:xpizza-functions/index.js`], { cwd: path.join(__dirname, '..'), encoding: 'utf8', maxBuffer: 1 << 26 });

assert.strictEqual(HUNKS.length, 1);
assert.strictEqual(unapplyMembershipIndex(real), baseIdx, `🔴 index.js minus the membership hunk is not ${BASE}:index.js`);
const h = HUNKS[0];
assert.throws(() => unapplyMembershipIndex(real.replace(h.now, h.now.replace('MEMBERSHIP_TEAM.memberRevoke', 'MEMBERSHIP_TEAM.memberRevok'))), /occurs 0 times/, 'a byte INSIDE the hunk');
assert.throws(() => unapplyMembershipIndex(real + h.now), /occurs 2 times/, 'a duplicated hunk');
assert.throws(() => unapplyMembershipIndex(real.replace(h.now, '')), /occurs 0 times/, 'a missing hunk');
const outside = real.replace('exports.getEditableCatalog = portalFunctions.getEditableCatalog;', 'exports.getEditableCatalog  = portalFunctions.getEditableCatalog;');
assert.notStrictEqual(unapplyMembershipIndex(outside), baseIdx, 'a byte OUTSIDE the hunk survives and fails the base pin');
assert.strictEqual(real.split('\n').length, baseIdx.split('\n').length, 'a SAME-LINE hunk: no index.js line moves (no R3 region bind shifts)');
ok(`PROOF: unapplyMembershipIndex(index.js) === ${BASE}:index.js byte-for-byte; inside / outside / duplicated / missing detected; line count unchanged`);

assert.notStrictEqual(real, baseIdx, 'the live index.js carries the membership block');
const names = Object.keys(ROUTES).sort();
assert.strictEqual(names.length, 11);   // + memberUpdate, catalogRequestPublish (PLAN-portal-team-invites T-a)
for (const nm of names) assert.ok(h.now.includes(`exports.${nm} = MEMBERSHIP_TEAM.${nm};`), `index.js exports ${nm}`);
assert.ok(h.now.includes("const MEMBERSHIP_TEAM = require('./access/team-http');"));
assert.deepStrictEqual(Object.keys(require('./access/team-http')).sort(), names, 'team-http.js builds exactly the core ROUTES');
ok(`NON-VACUITY: the block exports all ${names.length} team endpoints (${names.join(', ')}) from access/team-http.js`);

console.log(`membership-wiring.guard: OK (${n})`);
