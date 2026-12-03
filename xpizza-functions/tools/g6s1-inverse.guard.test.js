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
  assert.strictEqual(INV.unapplyG6S1(f, raw(f)), base, `🔴 G6S1-INVERSE: ${f} minus the g6-s1 hunks is not ${INV.BASE}:${f}`);
}
ok(`index.js and the pricing core minus the ${INV.HUNKS.length} g6-s1 hunks === ${INV.BASE} byte-for-byte`);

for (const h of INV.HUNKS) {
  const k = h.now.search(/[A-Za-z]/);
  assert.throws(() => INV.unapplyG6S1(h.file, raw(h.file).replace(h.now, h.now.slice(0, k) + '#' + h.now.slice(k + 1))), /occurs 0 times/, '🔴 G6S1-INVERSE: a byte inside a hunk is refused');
  assert.throws(() => INV.unapplyG6S1(h.file, raw(h.file) + h.now), /occurs 2 times/, '🔴 G6S1-INVERSE: a duplicated hunk is refused');
}
assert.strictEqual(INV.unapplyG6S1('some/other-file.js', 'x'), 'x', 'G6S1-INVERSE: a file the layer does not own passes through');
ok('a tampered or duplicated hunk is refused; an unowned file passes through');

console.log(`g6s1-inverse.guard: OK (${n})`);
