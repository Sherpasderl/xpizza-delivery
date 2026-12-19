'use strict';
// G7a A1 (catalog binding + the one catalog rule) — tools/g7a-module-inverse.js, the test-only inverse of the slice's edits to the existing files older layers
// pin. Pins:
//   · per owned file: the file on disk minus the G7a hunks IS the base, byte-for-byte (so a changed or tampered G7a line goes red HERE);
//   · peelG7a is safe to call again (already peeled ⇒ unchanged), and refuses a half-peeled or duplicated file;
//   · THE ONE HOOK: peelG7a — the call every older pin tool already starts with (tools/b5-inverse.guard.test.js derives that coverage
//     from the registry) — starts with peelG7a, before its own ownership check; and nothing else requires this layer.
// Run: node tools/g7a-inverse.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const B = require('./g7a-module-inverse');
const FN = path.join(__dirname, '..');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const disk = (f) => fs.readFileSync(path.join(FN, f), 'utf8');
const base = (f) => cp.execFileSync('git', ['show', `${B.BASE}:xpizza-functions/${f}`], { cwd: FN, encoding: 'utf8', maxBuffer: 1 << 28 });

assert.ok(B.FILES.length >= 10 && B.HUNKS.length >= 40, `non-vacuity: the layer owns files and hunks (${B.FILES.length} / ${B.HUNKS.length})`);
assert.deepStrictEqual([...new Set(B.HUNKS.map((h) => h.file))].sort(), [...B.FILES].sort(), '🔴 G7A-INV-FILES: FILES is exactly the files the hunks own');
for (const f of B.FILES) {
  const d = require('./b12-module-inverse').peelB12(f, disk(f)); const b = base(f);   // the file as THIS layer left it: the newer layer (B12) is peeled off the raw read first
  assert.notStrictEqual(d, b, `non-vacuity: ${f} carries G7a edits`);
  const peeled = B.peelG7a(f, d);
  assert.strictEqual(peeled, b, `🔴 G7A-INV-BASE: ${f} minus the G7a hunks is not ${B.BASE}:${f} (regenerate: D4c-grill/g7a-build/gen-g7a-inverse.js)`);
  assert.strictEqual(B.peelG7a(f, peeled), peeled, `🔴 G7A-INV-AGAIN: ${f}: a second call on a peeled read changes nothing`);
  const mine = B.HUNKS.filter((h) => h.file === f);
  for (const h of mine) {
    assert.strictEqual(d.split(h.now).length - 1, h.times, `🔴 G7A-INV-COUNT: ${f}: a hunk occurs exactly ${h.times}× on disk`);
    assert.throws(() => B.peelG7a(f, d + h.now), /occurs \d+ times/, `🔴 G7A-INV-DUPLICATE: ${f}: a duplicated hunk is refused`);
    const k = Math.floor(h.now.length / 2); const tampered = d.replace(h.now, h.now.slice(0, k) + '\u0001' + h.now.slice(k + 1));
    if (mine.length > 1 || h.times > 1) assert.throws(() => B.peelG7a(f, tampered), /occurs \d+ times/, `🔴 G7A-INV-TAMPER: ${f}: a byte inside one hunk (the others intact) is refused`);
    else assert.notStrictEqual(B.peelG7a(f, tampered), b, `🔴 G7A-INV-TAMPER: ${f}: a byte inside its one hunk never reads as the base`);
  }
}
assert.strictEqual(B.peelG7a('tb-unowned.js', 'x\n'), 'x\n', 'an unowned file passes through');
ok(`${B.FILES.length} files, ${B.HUNKS.length} hunks: each file minus the G7a hunks is ${B.BASE} byte-for-byte; a second call is a no-op; a duplicate or a half-peeled file is refused`);


// THE ONE HOOK
{
  const b5 = fs.readFileSync(path.join(__dirname, 'b5-module-inverse.js'), 'utf8');
  const first = /^function peelB5\(file, src\) \{\n([^\n]*)\n([^\n]*)\n/m.exec(b5);
  assert.ok(first && /^\s*src = require\('\.\/g7a-module-inverse'\)\.peelG7a\(file, src\);/.test(first[1]) && /FILES\.includes\(file\)/.test(first[2]),
    '🔴 G7A-INV-HOOK: peelB5 starts with peelG7a, before its ownership check');
  const B5 = require('./b5-module-inverse');
  const onlyMine = B.FILES.filter((f) => !B5.FILES.includes(f)); const both = B.FILES.filter((f) => B5.FILES.includes(f));
  assert.ok(onlyMine.length >= 1 && both.length >= 1, `premise: files owned by this layer alone (${onlyMine.length}) and with B5 (${both.length})`);
  for (const f of onlyMine) assert.strictEqual(B5.peelB5(f, disk(f)), base(f), `🔴 G7A-INV-HOOK: ${f} (not a B5 file) read through peelB5 is the base`);
  for (const f of both) assert.strictEqual(B5.peelB5(f, disk(f)), cp.execFileSync('git', ['show', `${B5.BASE}:xpizza-functions/${f}`], { cwd: FN, encoding: 'utf8', maxBuffer: 1 << 28 }), `🔴 G7A-INV-HOOK: ${f} read through peelB5 is B5's base`);
  const users = cp.execFileSync('git', ['grep', '-l', '-E', 'require\\([^)]*g7a-module-inverse', '--', '.'], { cwd: FN, encoding: 'utf8' }).split('\n').filter(Boolean).filter((f) => !/\.json$/.test(f)).sort();
  assert.deepStrictEqual(users, ['tools/b5-module-inverse.js', 'tools/g7a-inverse.guard.test.js'], '🔴 G7A-INV-HOOK: one hook: the layer is REQUIRED by peelB5 (and this guard) only');
  ok(`the one hook: peelB5 peels this layer first (${onlyMine.length} files of its own, ${both.length} shared with B5); no other caller`);
}
console.log(`\ng7a-inverse.guard: OK (${n})`);
