'use strict';
// The quote key (PLAN-quote-token-secret r3) — tools/quotekey-module-inverse.js, the test-only inverse of the slice's edits to the existing files older layers
// pin. Pins:
//   · per owned file: the file on disk minus the quote-key hunks IS the base, byte-for-byte (so a changed or tampered quote-key line goes red HERE);
//   · peelQuoteKey is safe to call again (already peeled ⇒ unchanged), and refuses a half-peeled or duplicated file;
//   · THE ONE HOOK: peelB5 (tools/b5-module-inverse.js — the call every older pin tool already starts with) starts with peelQuoteKey,
//     before its own ownership check; and nothing else requires this layer.
// Run: node tools/quotekey-inverse.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const B = require('./quotekey-module-inverse');
const FN = path.join(__dirname, '..');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const disk = (f) => fs.readFileSync(path.join(FN, f), 'utf8');
const base = (f) => cp.execFileSync('git', ['show', `${B.BASE}:xpizza-functions/${f}`], { cwd: FN, encoding: 'utf8', maxBuffer: 1 << 28 });

assert.ok(B.FILES.length >= 6 && B.HUNKS.length >= 12, `non-vacuity: the layer owns files and hunks (${B.FILES.length} / ${B.HUNKS.length})`);
assert.deepStrictEqual([...new Set(B.HUNKS.map((h) => h.file))].sort(), [...B.FILES].sort(), '🔴 QK-INV-FILES: FILES is exactly the files the hunks own');
for (const f of B.FILES) {
  const d = disk(f); const b = base(f);
  assert.notStrictEqual(d, b, `non-vacuity: ${f} carries quote-key edits`);
  const peeled = B.peelQuoteKey(f, d);
  assert.strictEqual(peeled, b, `🔴 QK-INV-BASE: ${f} minus the quote-key hunks is not ${B.BASE}:${f} (regenerate: D4c-grill/quote-token/gen-qk-inverse.js)`);
  assert.strictEqual(B.peelQuoteKey(f, peeled), peeled, `🔴 QK-INV-AGAIN: ${f}: a second call on a peeled read changes nothing`);
  const mine = B.HUNKS.filter((h) => h.file === f);
  for (const h of mine) {
    assert.strictEqual(d.split(h.now).length - 1, h.times, `🔴 QK-INV-COUNT: ${f}: a hunk occurs exactly ${h.times}× on disk`);
    assert.throws(() => B.peelQuoteKey(f, d + h.now), /occurs \d+ times/, `🔴 QK-INV-DUPLICATE: ${f}: a duplicated hunk is refused`);
    const k = Math.floor(h.now.length / 2); const tampered = d.replace(h.now, h.now.slice(0, k) + '\u0001' + h.now.slice(k + 1));
    if (mine.length > 1 || h.times > 1) assert.throws(() => B.peelQuoteKey(f, tampered), /occurs \d+ times/, `🔴 QK-INV-TAMPER: ${f}: a byte inside one hunk (the others intact) is refused`);
    else assert.notStrictEqual(B.peelQuoteKey(f, tampered), b, `🔴 QK-INV-TAMPER: ${f}: a byte inside its one hunk never reads as the base`);
  }
}
assert.strictEqual(B.peelQuoteKey('tb-unowned.js', 'x\n'), 'x\n', 'an unowned file passes through');
ok(`${B.FILES.length} files, ${B.HUNKS.length} hunks: each file minus the quote-key hunks is ${B.BASE} byte-for-byte; a second call is a no-op; a duplicate or a half-peeled file is refused`);


// THE ONE HOOK
{
  const hostPath = path.join(__dirname, 'b5-module-inverse.js');
  const host = fs.readFileSync(hostPath, 'utf8');
  const first = /^function peelB5\(file, src\) \{\n([^\n]*)\n([^\n]*)\n/m.exec(host);
  assert.ok(first && /^\s*src = require\('\.\/quotekey-module-inverse'\)\.peelQuoteKey\(file, src\);/.test(first[1]) && /FILES\.includes\(file\)/.test(first[2]),
    '🔴 QK-INV-HOOK: peelB5 starts with peelQuoteKey, before its ownership check');
  // every owned file, read through the hook every older pin tool starts with (peelB5 → peelQuoteKey), is the base of the OLDEST of
  // the two layers that owns it — so no older tool needs to know this layer exists
  const B5 = require('./b5-module-inverse');
  const show = (rev, f) => cp.execFileSync('git', ['show', `${rev}:xpizza-functions/${f}`], { cwd: FN, encoding: 'utf8', maxBuffer: 1 << 28 });
  const seen = { own: 0, b5: 0 };
  for (const f of B.FILES) {
    const owner = B5.FILES.includes(f) ? 'b5' : 'own'; seen[owner] += 1;
    assert.strictEqual(B5.peelB5(f, disk(f)), owner === 'b5' ? show(B5.BASE, f) : base(f), `🔴 QK-INV-HOOK: ${f} read through peelB5 is the base of its oldest layer (${owner})`);
  }
  assert.ok(seen.own >= 1 && seen.b5 >= 1, `premise: files owned by this layer alone (${seen.own}) and shared with B5 (${seen.b5})`);
  const users = cp.execFileSync('git', ['grep', '-l', '-E', 'require\\([^)]*quotekey-module-inverse', '--', '.'], { cwd: FN, encoding: 'utf8' }).split('\n').filter(Boolean).filter((f) => !/\.json$/.test(f)).sort();
  assert.deepStrictEqual(users, ['tools/b5-module-inverse.js', 'tools/quotekey-inverse.guard.test.js'], '🔴 QK-INV-HOOK: one hook: the layer is REQUIRED by peelB5 only (plus this guard, which pins it)');
  ok(`the one hook: peelB5 peels this layer first (${seen.own} files of its own, ${seen.b5} shared with B5); no other caller`);
}
console.log(`\nquotekey-inverse.guard: OK (${n})`);
