'use strict';
// B12b server (availability, the weekend refusal, the first publication) — tools/b12b-module-inverse.js, the test-only inverse of the slice's
// edits to the existing files older layers pin. Pins:
//   · per owned file: the file on disk minus the B12b hunks IS the base, byte-for-byte (so a changed or tampered B12b line goes red HERE);
//   · peelB12b is safe to call again (already peeled ⇒ unchanged), and refuses a half-peeled or duplicated file;
//   · THE ONE HOOK: peelB12 (tools/b12-module-inverse.js, itself reached from peelB5 → peelG7a — the call every older pin tool already
//     starts with) starts with peelB12b, before its own ownership check; and nothing else requires this layer.
// Run: node tools/b12b-inverse.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const B = require('./b12b-module-inverse');
const FN = path.join(__dirname, '..');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const disk = (f) => fs.readFileSync(path.join(FN, f), 'utf8');
const base = (f) => cp.execFileSync('git', ['show', `${B.BASE}:xpizza-functions/${f}`], { cwd: FN, encoding: 'utf8', maxBuffer: 1 << 28 });

assert.ok(B.FILES.length >= 10 && B.HUNKS.length >= 20, `non-vacuity: the layer owns files and hunks (${B.FILES.length} / ${B.HUNKS.length})`);
assert.deepStrictEqual([...new Set(B.HUNKS.map((h) => h.file))].sort(), [...B.FILES].sort(), '🔴 B12B-INV-FILES: FILES is exactly the files the hunks own');
for (const f of B.FILES) {
  const d = disk(f); const b = base(f);
  assert.notStrictEqual(d, b, `non-vacuity: ${f} carries B12b edits`);
  const peeled = B.peelB12b(f, d);
  assert.strictEqual(peeled, b, `🔴 B12B-INV-BASE: ${f} minus the B12b hunks is not ${B.BASE}:${f} (regenerate: D4c-grill/b12b-build/gen-b12b-inverse.js)`);
  assert.strictEqual(B.peelB12b(f, peeled), peeled, `🔴 B12B-INV-AGAIN: ${f}: a second call on a peeled read changes nothing`);
  const mine = B.HUNKS.filter((h) => h.file === f);
  for (const h of mine) {
    assert.strictEqual(d.split(h.now).length - 1, h.times, `🔴 B12B-INV-COUNT: ${f}: a hunk occurs exactly ${h.times}× on disk`);
    assert.throws(() => B.peelB12b(f, d + h.now), /occurs \d+ times/, `🔴 B12B-INV-DUPLICATE: ${f}: a duplicated hunk is refused`);
    const k = Math.floor(h.now.length / 2); const tampered = d.replace(h.now, h.now.slice(0, k) + '\u0001' + h.now.slice(k + 1));
    if (mine.length > 1 || h.times > 1) assert.throws(() => B.peelB12b(f, tampered), /occurs \d+ times/, `🔴 B12B-INV-TAMPER: ${f}: a byte inside one hunk (the others intact) is refused`);
    else assert.notStrictEqual(B.peelB12b(f, tampered), b, `🔴 B12B-INV-TAMPER: ${f}: a byte inside its one hunk never reads as the base`);
  }
}
assert.strictEqual(B.peelB12b('tb-unowned.js', 'x\n'), 'x\n', 'an unowned file passes through');
ok(`${B.FILES.length} files, ${B.HUNKS.length} hunks: each file minus the B12b hunks is ${B.BASE} byte-for-byte; a second call is a no-op; a duplicate or a half-peeled file is refused`);


// THE ONE HOOK
{
  const host = fs.readFileSync(path.join(__dirname, 'b12-module-inverse.js'), 'utf8');
  const first = /^function peelB12\(file, src\) \{\n([^\n]*)\n([^\n]*)\n/m.exec(host);
  assert.ok(first && /^\s*src = require\('\.\/b12b-module-inverse'\)\.peelB12b\(file, src\);/.test(first[1]) && /FILES\.includes\(file\)/.test(first[2]),
    '🔴 B12B-INV-HOOK: peelB12 starts with peelB12b, before its ownership check');
  // every owned file, read through the hook every older pin tool starts with (peelB5 → peelG7a → peelB12 → peelB12b), is the base of the
  // OLDEST layer that owns it — so no older tool needs to know this layer exists
  const B5 = require('./b5-module-inverse'); const B12 = require('./b12-module-inverse');
  const g7aHost = fs.readFileSync(path.join(__dirname, 'g7a-module-inverse.js'), 'utf8');
  const g7aFiles = JSON.parse(/^const FILES = Object\.freeze\((\[.*\])\);$/m.exec(g7aHost)[1]);
  const g7aBase = /^const BASE = '([0-9a-f]+)';$/m.exec(g7aHost)[1];
  const show = (rev, f) => cp.execFileSync('git', ['show', `${rev}:xpizza-functions/${f}`], { cwd: FN, encoding: 'utf8', maxBuffer: 1 << 28 });
  const seen = { b12b: 0, b12: 0, g7a: 0, b5: 0 };
  for (const f of B.FILES) {
    const owner = B5.FILES.includes(f) ? 'b5' : g7aFiles.includes(f) ? 'g7a' : B12.FILES.includes(f) ? 'b12' : 'b12b'; seen[owner] += 1;
    const want = owner === 'b5' ? show(B5.BASE, f) : owner === 'g7a' ? show(g7aBase, f) : owner === 'b12' ? show(B12.BASE, f) : base(f);
    assert.strictEqual(B5.peelB5(f, disk(f)), want, `🔴 B12B-INV-HOOK: ${f} read through peelB5 is the base of its oldest layer (${owner})`);
  }
  assert.ok(seen.b12b >= 1 && seen.b12 + seen.g7a + seen.b5 >= 1, `premise: files owned by this layer alone (${seen.b12b}) and shared with an older layer (${seen.b12} + ${seen.g7a} + ${seen.b5})`);
  const users = cp.execFileSync('git', ['grep', '-l', '-E', 'require\\([^)]*b12b-module-inverse', '--', '.'], { cwd: FN, encoding: 'utf8' }).split('\n').filter(Boolean).filter((f) => !/\.json$/.test(f)).sort();
  // the two layer guards read it too: this one, and B12's, which needs each file «as B12 left it» (the raw read minus THIS layer) to prove its own hunks
  assert.deepStrictEqual(users, ['tools/b12-inverse.guard.test.js', 'tools/b12-module-inverse.js', 'tools/b12b-inverse.guard.test.js'], '🔴 B12B-INV-HOOK: one hook: the layer is REQUIRED by peelB12 only (plus the two layer guards, which pin it)');
  ok(`the one hook: peelB12 peels this layer first (${seen.b12b} files of its own, ${seen.b12} shared with B12, ${seen.g7a} with G7a, ${seen.b5} with B5); no other caller`);
}
console.log(`\nb12b-inverse.guard: OK (${n})`);
