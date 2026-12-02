'use strict';
// MIRROR KEY ENCODING (hotfix 2026-10-26) — the fix's footprint in the PINNED catalog modules is EXACTLY the generated hunks:
// unapplyMirrorKeysModule(f) === 6fcd7ff2:f byte-for-byte for mirror-rtdb.js and snapshot-fallback.js; a byte changed inside a
// hunk, a duplicated hunk, and a byte outside every hunk are each detected. Run: node mirrorkeys-wiring.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { unapplyMirrorKeysModule, HUNKS, FILES } = require('./tools/mirrorkeys-module-inverse');
const BASE = '0bc8170f';   // R-WIRE train re-point: M4^1, the train state just before mirror-keys merged (the slice's own base was 6fcd7ff2; both modules byte-equal there)

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
assert.deepStrictEqual([...FILES].sort(), ['catalog/mirror-rtdb.js', 'catalog/snapshot-fallback.js']);
for (const f of FILES) {
  const src = require('./tools/bdisc-module-inverse').unapplyBdiscModule(f, require('./tools/psweep-module-inverse').unapplyPsweepModule(f, require('./tools/alertkind-module-inverse').unapplyAlertKindModule(f, require('./tools/mrr-module-inverse').unapplyMrrModule(f, require('./tools/cpark-module-inverse').unapplyCparkModule(f, require('./tools/ratt-module-inverse').unapplyRattModule(f, require('./tools/rbrefs-module-inverse').unapplyRbrefsModule(f, require('./tools/keymode-module-inverse').unapplyKeyModeModule(f, require('./tools/frozenkeys-module-inverse').unapplyFrozenKeysModule(f, require('./tools/resolvelines-module-inverse').unapplyResolveLinesModule(f, require('./tools/reservedkeys-module-inverse').unapplyReservedKeysModule(f, require('./tools/s1d-module-inverse').unapplyS1dModule(f, require('./tools/s2-module-inverse').unapplyS2Module(f, require('./tools/grpid-module-inverse').unapplyGrpidModule(f, require('./tools/s3choice-module-inverse').unapplyS3choiceModule(f, require('./tools/extrasflip-module-inverse').unapplyExtrasflipModule(f, require('./tools/rewardgroups-module-inverse').unapplyRewardGroupsModule(f, require('./tools/s2bext-module-inverse').unapplyS2bextModule(f, require('./tools/s4sect-module-inverse').unapplyS4sectModule(f, require('./tools/statscmp-module-inverse').unapplyStatsCmpModule(f, require('./tools/p2aiso-module-inverse').unapplyP2aIsoModule(f, require('./tools/dirwire-module-inverse').unapplyDirwireModule(f, require('./tools/salesmulti-module-inverse').unapplySalesMultiModule(f, require('./tools/d4-intake-inverse').unapplyD4Module(f, require('./tools/mktprice-module-inverse').unapplyMktPriceModule(f, require('./tools/audience-module-inverse').unapplyAudienceModule(f, require('./tools/ledgers1-module-inverse').unapplyLedgerS1Module(f, require('./tools/privacy-module-inverse').unapplyPrivacyModule(f, fs.readFileSync(path.join(__dirname, f), 'utf8')))))))))))))))))))))))))))));   // S0 key mode (newest) reversed first
  const base = execFileSync('git', ['show', `${BASE}:xpizza-functions/${f}`], { cwd: __dirname, encoding: 'utf8' });
  assert.notStrictEqual(src, base, `non-vacuity: ${f} carries the fix`);
  assert.strictEqual(unapplyMirrorKeysModule(f, src), base, `🔴 ${f} minus the mirror-keys hunks is not ${BASE}:${f}`);
  for (const h of HUNKS.filter((x) => x.file === f)) {
    const k = Math.floor(h.now.length / 2);
    assert.throws(() => unapplyMirrorKeysModule(f, src.replace(h.now, h.now.slice(0, k) + '#' + h.now.slice(k + 1))), /occurs 0 times/, `${f}: a byte INSIDE a hunk`);
    assert.throws(() => unapplyMirrorKeysModule(f, src + h.now), /occurs 2 times/, `${f}: a duplicated hunk`);
  }
  assert.notStrictEqual(unapplyMirrorKeysModule(f, '\n' + src), base, `${f}: a byte OUTSIDE every hunk`);
}
assert.strictEqual(unapplyMirrorKeysModule('catalog/other.js', 'x'), 'x', 'other files pass through');
ok(`mirror-rtdb.js + snapshot-fallback.js = ${BASE} + exactly the ${HUNKS.length} mirror-keys hunks; inside / duplicated / outside each detected`);
console.log(`\nmirrorkeys-wiring: OK (${n})`);
