'use strict';
// PLAN-public-menu-display r2 — THE MODULE INVERSE, PROVEN: tools/pmdisplay-module-inverse.js turns each module it touches
// back into acf32fc8 BYTE-FOR-BYTE, so the older guards that pin those modules (identity-integrity-guards by sha, extras-wiring
// against 537bbbc) can reverse this slice first and keep pinning everything else. An edit inside a hunk, a duplicated hunk
// and a byte outside every hunk are each caught.
// Run: node pmdisplay-wiring.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { unapplyPmdisplayModule, FILES, HUNKS } = require('./tools/pmdisplay-module-inverse');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const BASE = '68a64ff9';   // R-WIRE train re-point: M5^1, the train state just before pmdisplay merged (the slice's own base was acf32fc8; its modules byte-equal there)
// PLAN 4 (bake from published) landed later: its exact module inverse (proven by formbake-module-wiring.guard) is reversed FIRST
const { unapplyFormbakeModule } = require('./tools/formbake-module-inverse');
const read = (f) => unapplyFormbakeModule(f, require('./tools/bdisc-module-inverse').unapplyBdiscModule(f, require('./tools/psweep-module-inverse').unapplyPsweepModule(f, require('./tools/alertkind-module-inverse').unapplyAlertKindModule(f, require('./tools/mrr-module-inverse').unapplyMrrModule(f, require('./tools/cpark-module-inverse').unapplyCparkModule(f, require('./tools/ratt-module-inverse').unapplyRattModule(f, require('./tools/rbrefs-module-inverse').unapplyRbrefsModule(f, require('./tools/photos-module-inverse').unapplyPhotosModule(f, require('./tools/keymode-module-inverse').unapplyKeyModeModule(f, require('./tools/frozenkeys-module-inverse').unapplyFrozenKeysModule(f, require('./tools/resolvelines-module-inverse').unapplyResolveLinesModule(f, require('./tools/reservedkeys-module-inverse').unapplyReservedKeysModule(f, require('./tools/s1d-module-inverse').unapplyS1dModule(f, require('./tools/s2-module-inverse').unapplyS2Module(f, require('./tools/s2core-module-inverse').unapplyS2coreModule(f, require('./tools/grpid-module-inverse').unapplyGrpidModule(f, require('./tools/s3choice-module-inverse').unapplyS3choiceModule(f, require('./tools/extrasflip-module-inverse').unapplyExtrasflipModule(f, require('./tools/rewardgroups-module-inverse').unapplyRewardGroupsModule(f, require('./tools/s2bext-module-inverse').unapplyS2bextModule(f, require('./tools/s4sect-module-inverse').unapplyS4sectModule(f, require('./tools/statscmp-module-inverse').unapplyStatsCmpModule(f, require('./tools/p2aiso-module-inverse').unapplyP2aIsoModule(f, require('./tools/dirwire-module-inverse').unapplyDirwireModule(f, require('./tools/salesmulti-module-inverse').unapplySalesMultiModule(f, require('./tools/d4-intake-inverse').unapplyD4Module(f, require('./tools/mktprice-module-inverse').unapplyMktPriceModule(f, require('./tools/audience-module-inverse').unapplyAudienceModule(f, require('./tools/ledgers1-module-inverse').unapplyLedgerS1Module(f, require('./tools/privacy-module-inverse').unapplyPrivacyModule(f, fs.readFileSync(path.join(__dirname, f), 'utf8'))))))))))))))))))))))))))))))));   // DISH PHOTOS A2 (newest) reversed FIRST
const baseOf = (f) => execFileSync('git', ['show', `${BASE}:xpizza-functions/${f}`], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 27 });

assert.deepStrictEqual([...FILES].sort(), ['catalog/source-store.js']);
for (const f of FILES) {
  const src = read(f);
  assert.notStrictEqual(unapplyPmdisplayModule(f, src), src, `non-vacuity: ${f} carries the hunks`);
  assert.strictEqual(unapplyPmdisplayModule(f, src), baseOf(f), `🔴 ${f} minus the public-menu-display hunks is not ${BASE}:${f}`);
}
{
  const f = 'catalog/source-store.js'; const src = read(f);
  const h = HUNKS.find((x) => x.file === f);
  assert.throws(() => unapplyPmdisplayModule(f, src.replace(h.now, h.now.replace('all-or-nothing (', 'all-or-nothinG ('))), /occurs 0 times/, 'a byte INSIDE a hunk');
  assert.throws(() => unapplyPmdisplayModule(f, src + h.now), /occurs 2 times/, 'a duplicated hunk');
  assert.notStrictEqual(unapplyPmdisplayModule(f, src.replace("'use strict';", "'use strict'; ")), baseOf(f), 'a byte OUTSIDE every hunk is detected');
}
ok(`modules: unapplyPmdisplayModule → ${BASE} byte-for-byte for ${FILES.join(', ')} (${HUNKS.length} hunk${HUNKS.length === 1 ? '' : 's'}); inside / duplicate / outside each caught`);
console.log(`\npmdisplay-wiring: OK (${n})`);
