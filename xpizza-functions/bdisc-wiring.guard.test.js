'use strict';
// bulk «Descartar» (PLAN-5f-bulk-descartar r0, 5f) — the bdisc layer's own pin: index.js minus the bdisc
// hunk === BASE:index.js byte-for-byte; the layer is non-vacuous, detects a tampered or duplicated hunk, passes other files through; and
// every reader that peels D4 also peels bdisc in the peel chain enclosing it (outermost on 31f05c8a4; the d4-wiring INNER rule keeps D4 on the raw read).
// Run: node bdisc-wiring.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { BASE, HUNKS, FILES, unapplyBdiscModule } = require('./tools/bdisc-module-inverse');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const git = (args) => execFileSync('git', args, { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 27 });
assert.deepStrictEqual([...FILES].sort(), ['index.js'], 'BDISC: the owned files');
for (const F of FILES) {
  const raw = require('./tools/p2aiso-module-inverse').unapplyP2aIsoModule(F, fs.readFileSync(path.join(__dirname, F), 'utf8'));
  const disk = require('./tools/psweep-module-inverse').unapplyPsweepModule(F, require('./tools/entrymode-module-inverse').unapplyEntryMode(F, require('./tools/pinrollout-module-inverse').unapplyPinRollout(F, require('./tools/payouts-module-inverse').unapplyPayouts(F, require('./tools/g6s1-module-inverse').unapplyG6S1(F, require('./tools/s1-module-inverse').unapplyS1Admission(F, require('./tools/d9-inverse').unapplyD9(F, require('./tools/merit-index-inverse').unapplyMeritIndex(F, require('./tools/gcp-cost-p1a-inverse').unapplyGcpCostP1a(F, require('./tools/minver-inverse').unapplyMinVersion(F, require('./tools/duid-inverse').unapplyDuidGate(F, raw)))))))))));   // asm15: psweep shares index.js and both layers sit on the assembly tip (BASE), so the pin peels psweep first (disjoint hunks)
  const base = git(['show', `${BASE}:xpizza-functions/${F}`]);
  assert.notStrictEqual(disk, base, `BDISC: non-vacuity — ${F} carries the bdisc hunks`);
  assert.strictEqual(unapplyBdiscModule(F, disk), base, `BDISC: 🔴 ${F} minus the bdisc hunks is not ${BASE}:${F}`);
  for (const h of HUNKS.filter((x) => x.file === F)) {
    const k = Math.floor(h.now.length / 2);
    assert.throws(() => unapplyBdiscModule(F, disk.replace(h.now, h.now.slice(0, k) + '\u0000' + h.now.slice(k + 1))), /occurs 0 times/, `BDISC: ${F}: a byte inside a hunk`);
    assert.throws(() => unapplyBdiscModule(F, disk + h.now), /occurs 2 times/, `BDISC: ${F}: a duplicated hunk`);
  }
}
assert.strictEqual(unapplyBdiscModule('tb-unowned.js', 'x\n'), 'x\n', 'BDISC: an unowned file passes through');
ok(`${FILES.length} files minus the ${HUNKS.length} bdisc hunks === ${BASE} byte-for-byte; tamper / duplicate detected; other files pass through`);
{
  const files = git(['grep', '-l', 'unapplyD4Module(', '--', ':(top)*.js', ':(top)*.mjs']).split('\n').filter(Boolean)
    .filter((f) => !/(^|\/)tools\/d4-intake-inverse\.js$|(^|\/)d4-wiring\.guard\.test\.js$|(^|\/)bdisc-wiring\.guard\.test\.js$/.test(f));   // paths relative to this directory
  const bare = [];
  for (const f of files) {
    const s = fs.readFileSync(path.join(__dirname, f), 'utf8');
    const re = /require\('[./]*tools\/d4-intake-inverse'\)\.unapplyD4Module\(/g; let m;
    // the contiguous chain of layer peels enclosing the D4 call must include bdisc (the statscmp rule; on 31f05c8a4 bdisc sits OUTERMOST,
    // since salesmulti-wiring pins salesmulti adjacent to D4)
    while ((m = re.exec(s))) { let pre = s.slice(Math.max(0, m.index - 12000), m.index);   /* asm15: as psweep-wiring (main's chains are longer) */ const chain = []; let w;
      while ((w = /require\('[./]*tools\/[a-z0-9-]+'\)\.(unapply\w+Module)\([^,()]+, $/.exec(pre))) { chain.push(w[1]); pre = pre.slice(0, w.index); }
      if (!chain.includes('unapplyBdiscModule')) bare.push(`${f}@${m.index}`); }
  }
  assert.ok(files.length > 50, `BDISC: non-vacuity (${files.length} readers)`);
  assert.deepStrictEqual(bare, [], `BDISC: 🔴 a D4 peel without the bdisc peel around it: ${bare.join(', ')}`);
  ok(`every D4 peel in ${files.length} readers is enclosed by the bdisc peel`);
}
console.log(`bdisc-wiring.guard: OK (${n})`);
