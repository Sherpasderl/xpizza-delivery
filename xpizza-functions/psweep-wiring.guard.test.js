'use strict';
// PENDING SWEEP R2 (PLAN-5f-pending-sweep r0) — the psweep layer's own pin: index.js (the sweep's one same-line edit) minus the psweep
// hunk === BASE:index.js byte-for-byte; the layer is non-vacuous, detects a tampered or duplicated hunk, passes other files through; and
// every reader that peels D4 also peels psweep in the peel chain enclosing it (outermost on 31f05c8a4; the d4-wiring INNER rule keeps D4 on the raw read).
// Run: node psweep-wiring.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { BASE, HUNKS, FILES, unapplyPsweepModule } = require('./tools/psweep-module-inverse');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const git = (args) => execFileSync('git', args, { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 27 });
assert.deepStrictEqual([...FILES].sort(), ['hosted-charge-flow.js', 'index.js', 'pixelpay-hosted-charge.js'], 'PSWEEP: the owned files (R2 + B2 + B3 + r3 create evidence)');
for (const F of FILES) {
  const raw = require('./tools/p2aiso-module-inverse').unapplyP2aIsoModule(F, fs.readFileSync(path.join(__dirname, F), 'utf8'));   // the layer's own pin: its BASE already holds D4 (as before)
  const disk = require('./tools/bdisc-module-inverse').unapplyBdiscModule(F, require('./tools/entrymode-module-inverse').unapplyEntryMode(F, require('./tools/pinrollout-module-inverse').unapplyPinRollout(F, require('./tools/payouts-module-inverse').unapplyPayouts(F, require('./tools/g6s1-module-inverse').unapplyG6S1(F, require('./tools/s1-module-inverse').unapplyS1Admission(F, require('./tools/d9-inverse').unapplyD9(F, require('./tools/merit-index-inverse').unapplyMeritIndex(F, require('./tools/gcp-cost-p1a-inverse').unapplyGcpCostP1a(F, require('./tools/minver-inverse').unapplyMinVersion(F, require('./tools/duid-inverse').unapplyDuidGate(F, raw)))))))))));   // minus the bulk «Descartar» (5f, newer; disjoint hunks)
  const base = git(['show', `${BASE}:xpizza-functions/${F}`]);
  assert.notStrictEqual(disk, base, `PSWEEP: non-vacuity — ${F} carries the psweep hunks`);
  assert.strictEqual(unapplyPsweepModule(F, disk), base, `PSWEEP: 🔴 ${F} minus the psweep hunks is not ${BASE}:${F}`);
  for (const h of HUNKS.filter((x) => x.file === F)) {
    const k = Math.floor(h.now.length / 2);
    assert.throws(() => unapplyPsweepModule(F, disk.replace(h.now, h.now.slice(0, k) + '\u0000' + h.now.slice(k + 1))), /occurs 0 times/, `PSWEEP: ${F}: a byte inside a hunk`);
    assert.throws(() => unapplyPsweepModule(F, disk + h.now), /occurs 2 times/, `PSWEEP: ${F}: a duplicated hunk`);
  }
}
assert.strictEqual(unapplyPsweepModule('tb-unowned.js', 'x\n'), 'x\n', 'PSWEEP: an unowned file passes through');
ok(`${FILES.length} files minus the ${HUNKS.length} psweep hunks === ${BASE} byte-for-byte; tamper / duplicate detected; other files pass through`);
{
  const files = git(['grep', '-l', 'unapplyD4Module(', '--', ':(top)*.js', ':(top)*.mjs']).split('\n').filter(Boolean)
    .filter((f) => !/(^|\/)tools\/d4-intake-inverse\.js$|(^|\/)d4-wiring\.guard\.test\.js$|(^|\/)psweep-wiring\.guard\.test\.js$/.test(f));   // paths relative to this directory
  const bare = [];
  for (const f of files) {
    const s = fs.readFileSync(path.join(__dirname, f), 'utf8');
    const re = /require\('[./]*tools\/d4-intake-inverse'\)\.unapplyD4Module\(/g; let m;
    // the contiguous chain of layer peels enclosing the D4 call must include psweep (the statscmp rule; on 31f05c8a4 psweep sits OUTERMOST,
    // since salesmulti-wiring pins salesmulti adjacent to D4)
    while ((m = re.exec(s))) { let pre = s.slice(Math.max(0, m.index - 12000), m.index);   /* asm15: main's chains outgrew the old 2000-char look-back (s2tip-wiring: psweep IS outermost, 2.6 k back) */ const chain = []; let w;
      while ((w = /require\('[./]*tools\/[a-z0-9-]+'\)\.(unapply\w+Module)\([^,()]+, $/.exec(pre))) { chain.push(w[1]); pre = pre.slice(0, w.index); }
      if (!chain.includes('unapplyPsweepModule')) bare.push(`${f}@${m.index}`); }
  }
  assert.ok(files.length > 50, `PSWEEP: non-vacuity (${files.length} readers)`);
  assert.deepStrictEqual(bare, [], `PSWEEP: 🔴 a D4 peel without the psweep peel around it: ${bare.join(', ')}`);
  ok(`every D4 peel in ${files.length} readers is enclosed by the psweep peel`);
}
console.log(`psweep-wiring.guard: OK (${n})`);
