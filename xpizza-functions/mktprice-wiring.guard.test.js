'use strict';
// MARKETING PRICE PATH (PLAN-5f-marketing-price r0) — the mktprice layer's own pin: every owned file (the net, both recorded-total sites,
// the gate, the quote, the envío funder) minus the marketing hunks === BASE:<file> byte-for-byte; the layer is non-vacuous, detects a tampered or
// duplicated hunk, passes other files through; and every reader that peels D4 also peels mktprice, just outside it (the d4-wiring
// INNER rule keeps D4 on the raw read). Run: node mktprice-wiring.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { BASE, HUNKS, FILES, unapplyMktPriceModule } = require('./tools/mktprice-module-inverse');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const git = (args) => execFileSync('git', args, { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 27 });
assert.deepStrictEqual([...FILES].sort(), ['compute-server-net.js', 'delivery/delivery-pricing.js', 'delivery/delivery-wire.js', 'index.js', 'quote-issue.js', 'token-gate.js'], 'MKTPRICE: the owned files');
for (const F of FILES) {
  // offer audience (5f): the NEWER audience layer edits a mktprice line (quote-issue.js), so it is peeled first; directory wiring (5f, merged after it) before it, the 3a capp push wiring (after aaeb8f277, asm11 15) before both, and ledger S1 (5f, asm11 17: generated against the pre-17 train tip, its hosted-call hunk inside older hunks) first of all, on the raw read
  const raw = require('./tools/p2aiso-module-inverse').unapplyP2aIsoModule(F, require('./tools/privacy-module-inverse').unapplyPrivacyModule(F, fs.readFileSync(path.join(__dirname, F), 'utf8')));   // fix/privacy-gaps-5f: the newest layer peels first, on the raw read
  const disk = require('./tools/audience-module-inverse').unapplyAudienceModule(F, require('./tools/dirwire-module-inverse').unapplyDirwireModule(F, require('./tools/memberreads-module-inverse').unapplyAfter(F, require('./tools/ledgers1-module-inverse').unapplyLedgerS1Module(F, require('./tools/cpark-module-inverse').unapplyCparkModule(F, require('./tools/ratt-module-inverse').unapplyRattModule(F, require('./tools/psweep-module-inverse').unapplyPsweepModule(F, require('./tools/bdisc-module-inverse').unapplyBdiscModule(F, /* #10 + bulk «Descartar» (5f, asm15): newer per-site layers, disjoint; peeled right after the raw read */ raw))))), BASE)));
  const base = git(['show', `${BASE}:xpizza-functions/${F}`]);
  assert.notStrictEqual(disk, base, `MKTPRICE: non-vacuity — ${F} carries the marketing hunks`);
  assert.strictEqual(unapplyMktPriceModule(F, disk), base, `MKTPRICE: 🔴 ${F} minus the marketing hunks is not ${BASE}:${F}`);
  for (const h of HUNKS.filter((x) => x.file === F)) {
    const k = Math.floor(h.now.length / 2);
    assert.throws(() => unapplyMktPriceModule(F, disk.replace(h.now, h.now.slice(0, k) + '\u0000' + h.now.slice(k + 1))), /occurs 0 times/, `MKTPRICE: ${F}: a byte inside a hunk`);
    assert.throws(() => unapplyMktPriceModule(F, disk + h.now), /occurs 2 times/, `MKTPRICE: ${F}: a duplicated hunk`);
  }
}
assert.strictEqual(unapplyMktPriceModule('tb-unowned.js', 'x\n'), 'x\n', 'MKTPRICE: an unowned file passes through');
ok(`${FILES.length} files minus the ${HUNKS.length} marketing hunks === ${BASE} byte-for-byte; tamper / duplicate detected; other files pass through`);
{
  const files = git(['grep', '-l', 'unapplyD4Module(', '--', ':(top)*.js', ':(top)*.mjs']).split('\n').filter(Boolean)
    .filter((f) => !/(^|\/)tools\/d4-intake-inverse\.js$|(^|\/)d4-wiring\.guard\.test\.js$|(^|\/)mktprice-wiring\.guard\.test\.js$/.test(f));   // paths relative to this directory
  const bare = [];
  for (const f of files) {
    const s = fs.readFileSync(path.join(__dirname, f), 'utf8');
    const re = /require\('[./]*tools\/d4-intake-inverse'\)\.unapplyD4Module\(/g; let m;
    // the NEWEST layer is peeled FIRST, on the raw read (its runGate hunk overlaps a D4 hunk): D4's argument is the mktprice peel
    while ((m = re.exec(s))) if (!/^[^,]+, require\('[./]*(?:tools\/)?mktprice-module-inverse'\)\.unapplyMktPriceModule\(/.test(s.slice(m.index + m[0].length, m.index + m[0].length + 200))) bare.push(`${f}@${m.index}`);
  }
  assert.ok(files.length > 50, `MKTPRICE: non-vacuity (${files.length} readers)`);
  assert.deepStrictEqual(bare, [], `MKTPRICE: 🔴 a D4 peel whose argument is not the mktprice peel: ${bare.join(', ')}`);
  ok(`every D4 peel in ${files.length} readers peels the mktprice layer first (inside it, on the raw read)`);
}
console.log(`mktprice-wiring.guard: OK (${n})`);
