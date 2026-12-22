'use strict';
// G6 S1 (PLAN-5f-G6-B13-admin-cores) — tools/g6s1-module-inverse.js, the test-only inverse of the slice's same-line edits to the two
// files older per-site layers pin (index.js: the admin reads + getSherpaSettings exported; delivery/pricing-admin-core.js: the
// Sherpa-admin gate moved to access/platform-admin.js). Applying every hunk returns each file to the layer's BASE byte-for-byte; a
// byte changed inside a hunk is refused; a file the layer does not own passes through. Run: node tools/g6s1-inverse.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const INV = require('./g6s1-module-inverse');
const ROOT = path.join(__dirname, '..');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 27 });
const raw = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

assert.deepStrictEqual([...INV.FILES], ['index.js', 'delivery/pricing-admin-core.js'], 'G6S1-INVERSE: the two pinned files this slice edits');
assert.ok(INV.HUNKS.length >= 2 && INV.FILES.every((f) => INV.HUNKS.some((h) => h.file === f)), 'G6S1-INVERSE: non-vacuity — each file owns a hunk');
for (const f of INV.FILES) {
  const base = git(['show', `${INV.BASE}:xpizza-functions/${f}`]);
  assert.notStrictEqual(raw(f), base, `G6S1-INVERSE: non-vacuity — ${f} carries the slice's edits`);
  // asm18: the NEWER layers on index.js peel first (S-1 newest, then 3a's asm18 payouts insertions), then g6-s1's own hunks
  const newer = (x) => require('./asm18-payouts-index-inverse').unapplyAsm18Payouts(f, require('./s1-module-inverse').unapplyS1Admission(f, require('./d9-inverse').unapplyD9(f, require('./merit-index-inverse').unapplyMeritIndex(f, require('./gcp-cost-p1a-inverse').unapplyGcpCostP1a(f, require('./minver-inverse').unapplyMinVersion(f, require('./duid-inverse').unapplyDuidGate(f, x)))))));
  assert.strictEqual(INV.unapplyG6S1(f, newer(raw(f))), base, `🔴 G6S1-INVERSE: ${f} minus the g6-s1 hunks is not ${INV.BASE}:${f}`);
}
ok(`index.js and the pricing core minus the ${INV.HUNKS.length} g6-s1 hunks === ${INV.BASE} byte-for-byte`);

for (const h of INV.HUNKS) {
  const k = h.now.search(/[A-Za-z]/);
  assert.throws(() => INV.unapplyG6S1(h.file, raw(h.file).replace(h.now, h.now.slice(0, k) + '#' + h.now.slice(k + 1))), /occurs 0 times/, '🔴 G6S1-INVERSE: a byte inside a hunk is refused');
  assert.throws(() => INV.unapplyG6S1(h.file, raw(h.file) + h.now), /occurs 2 times/, '🔴 G6S1-INVERSE: a duplicated hunk is refused');
}
assert.strictEqual(INV.unapplyG6S1('some/other-file.js', 'x'), 'x', 'G6S1-INVERSE: a file the layer does not own passes through');
{ // asm18: the newer-layer peel is exact too — each 3a asm18 block once on disk; a byte inside or a duplicate is refused
  const P = require('./asm18-payouts-index-inverse'); const idx = raw('index.js');
  assert.ok(P.BLOCKS.length === 2 && P.BLOCKS.every((b) => idx.split(b).length === 2), '🔴 G6S1-INVERSE: each asm18 payouts block occurs exactly once in index.js');
  for (const b of P.BLOCKS) { const k = Math.floor(b.length / 2);
    assert.throws(() => P.unapplyAsm18Payouts('index.js', idx.replace(b, b.slice(0, k) + '#' + b.slice(k + 1))), /occurs 0 times/, '🔴 G6S1-INVERSE: a byte inside an asm18 payouts block is refused');
    assert.throws(() => P.unapplyAsm18Payouts('index.js', idx + b), /occurs 2 times/, '🔴 G6S1-INVERSE: a duplicated asm18 payouts block is refused'); }
  assert.strictEqual(P.unapplyAsm18Payouts('some/other-file.js', 'x'), 'x', 'G6S1-INVERSE: the asm18 peel passes other files through');
}
ok('a tampered or duplicated hunk is refused; an unowned file passes through');

console.log(`g6s1-inverse.guard: OK (${n})`);
