'use strict';
// PORTAL SPEED P2a §2 — the p2aiso layer's own pin: index.js minus its hunk === BASE:index.js byte-for-byte; the layer is non-vacuous,
// detects a tampered or duplicated hunk, passes other files through; and every reader that peels D4 also peels p2aiso IMMEDIATELY outside
// dirwire(salesmulti(D4( — salesmulti-wiring pins salesmulti adjacent to D4 and dirwire-wiring pins dirwire adjacent to salesmulti, so
// that is the first free slot. The hunk is line 6, which o1b / photos / portalui carry, so it must come off before them.
// Run: node p2aiso-wiring.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { BASE, HUNKS, FILES, unapplyP2aIsoModule } = require('./tools/p2aiso-module-inverse');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const git = (args) => execFileSync('git', args, { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 28 });
assert.deepStrictEqual([...FILES].sort(), ['index.js'], 'P2AISO: the owned files');
for (const F of FILES) {
  const disk = fs.readFileSync(path.join(__dirname, F), 'utf8');
  const base = git(['show', `${BASE}:xpizza-functions/${F}`]);
  assert.notStrictEqual(disk, base, `P2AISO: non-vacuity — ${F} carries the p2aiso hunk`);
  assert.strictEqual(unapplyP2aIsoModule(F, require('./tools/pinrollout-module-inverse').unapplyPinRollout(F, require('./tools/payouts-module-inverse').unapplyPayouts(F, require('./tools/g6s1-module-inverse').unapplyG6S1(F, require('./tools/s1-module-inverse').unapplyS1Admission(F, require('./tools/d9-inverse').unapplyD9(F, require('./tools/merit-index-inverse').unapplyMeritIndex(F, require('./tools/gcp-cost-p1a-inverse').unapplyGcpCostP1a(F, require('./tools/minver-inverse').unapplyMinVersion(F, require('./tools/duid-inverse').unapplyDuidGate(F, disk)))))))))), base, `P2AISO: 🔴 ${F} minus the p2aiso hunk is not ${BASE}:${F}`);
  for (const h of HUNKS.filter((x) => x.file === F)) {
    const k = h.now.lastIndexOf('RESET_TARGETS');
    assert.throws(() => unapplyP2aIsoModule(F, disk.replace(h.now, h.now.slice(0, k) + '\u0000' + h.now.slice(k + 1))), /occurs 0 times/, `P2AISO: ${F}: a byte inside the hunk`);
    assert.throws(() => unapplyP2aIsoModule(F, disk + h.now), /occurs 2 times/, `P2AISO: ${F}: a duplicated hunk`);
  }
}
assert.strictEqual(unapplyP2aIsoModule('tb-unowned.js', 'x\n'), 'x\n', 'P2AISO: an unowned file passes through');
ok(`${FILES.length} file minus the ${HUNKS.length} p2aiso hunk === ${BASE.slice(0, 9)} byte-for-byte; tamper / duplicate detected; other files pass through`);
{
  const files = git(['grep', '-l', 'unapplyD4Module(', '--', ':(top)*.js', ':(top)*.mjs']).split('\n').filter(Boolean)
    .filter((f) => !/(^|\/)tools\/d4-intake-inverse\.js$|(^|\/)d4-wiring\.guard\.test\.js$|(^|\/)p2aiso-wiring\.guard\.test\.js$/.test(f));
  // a chain whose innermost source is foldPortalSplit( stays UNWRAPPED: the fold drops the whole early-entry header (line 6 included),
  // so the p2aiso hunk is legitimately absent there (exactly-once would throw). Those sites are pinned by count.
  const closeParen = (s, o) => { let d = 0; for (let i = o; i < s.length; i++) { const c = s[i]; if (c === "'" || c === '"' || c === '`') { const q = c; i++; while (i < s.length && s[i] !== q) { if (s[i] === '\\') i++; i++; } continue; } if (c === '(') d++; else if (c === ')') { d--; if (!d) return i; } } throw new Error(`unbalanced at ${o}`); };
  const bare = []; const folds = [];
  for (const f of files) {
    const s = fs.readFileSync(path.join(__dirname, f), 'utf8');
    const re = /require\('[./]*tools\/d4-intake-inverse'\)\.unapplyD4Module\(/g; let m;
    while ((m = re.exec(s))) {
      const o = m.index + m[0].length - 1;
      if (s.slice(o, closeParen(s, o)).includes('foldPortalSplit(')) {
        if (/unapplyP2aIsoModule\([^,()]+, require\('[./]*tools\/dirwire-module-inverse'\)\.unapplyDirwireModule\([^,()]+, require\('[./]*tools\/salesmulti-module-inverse'\)\.unapplySalesMultiModule\([^,()]+, $/.test(s.slice(Math.max(0, m.index - 600), m.index))) bare.push(`${f}@${m.index} (a FOLD chain must not peel p2aiso)`);
        folds.push(f); continue;
      }
      if (!/require\('[./]*tools\/p2aiso-module-inverse'\)\.unapplyP2aIsoModule\([^,()]+, require\('[./]*tools\/dirwire-module-inverse'\)\.unapplyDirwireModule\([^,()]+, require\('[./]*tools\/salesmulti-module-inverse'\)\.unapplySalesMultiModule\([^,()]+, $/.test(s.slice(Math.max(0, m.index - 600), m.index))) bare.push(`${f}@${m.index}`);
    }
  }
  assert.deepStrictEqual(folds.sort(), ['formbake-wiring.guard.test.js', 'photos-wiring.guard.test.js', 's4hours-wiring.guard.test.js'], 'P2AISO: the three foldPortalSplit chains (unwrapped by design)');
  assert.ok(files.length > 50, `P2AISO: non-vacuity (${files.length} readers)`);
  assert.deepStrictEqual(bare, [], `P2AISO: 🔴 a D4 peel whose dirwire(salesmulti( chain is not wrapped IMMEDIATELY by the p2aiso peel: ${bare.join(', ')}`);
  ok(`every D4 peel in ${files.length} readers: p2aiso(dirwire(salesmulti(D4( — except the ${folds.length} foldPortalSplit chains, which stay bare`);
}
console.log(`p2aiso-wiring.guard: OK (${n})`);
