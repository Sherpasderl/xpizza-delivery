'use strict';
// deleted_uids r3 on asm21.1 — pins tools/duid-manifest-peel.js (generated: D4c-grill/deluids-build/gen-duid-manifest-inverse.js 141d83334).
const assert = require('assert'); const fs = require('fs'); const path = require('path'); const cp = require('child_process');
const M = require('./duid-manifest-peel'); const FN = path.join(__dirname, '..'); const F = M.FILES[0];
const disk = fs.readFileSync(path.join(FN, F), 'utf8'); const base = cp.execFileSync('git', ['show', `${M.BASE}:xpizza-functions/${F}`], { cwd: FN, encoding: 'utf8', maxBuffer: 1 << 28 });
assert.notStrictEqual(disk, base, 'non-vacuity: r3 edits the manifest');
assert.strictEqual(M.NOW, disk, `🔴 DUID-MAN-NOW: the layer is stale vs the manifest on disk (regenerate: gen-duid-manifest-inverse.js ${M.BASE})`);
assert.strictEqual(M.peelDuidManifest(F, disk), base, `🔴 DUID-MAN-BASE: the peeled manifest is not ${M.BASE}'s`);
assert.strictEqual(M.peelDuidManifest(F, base), base, 'DUID-MAN-AGAIN: a peeled read passes through');
assert.throws(() => M.peelDuidManifest(F, `${disk} `), /neither/, 'DUID-MAN-TAMPER: any other text throws');
assert.strictEqual(M.peelDuidManifest('index.js', 'x'), 'x', 'other files pass through');
console.log('duid-manifest-peel.guard: OK (5)');
