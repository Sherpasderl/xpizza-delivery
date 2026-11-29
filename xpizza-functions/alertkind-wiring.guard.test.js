'use strict';
// fix/payment-alert-log-kind (5f, rule 20, advisor 11-19) — the alertkind layer's own pin: lib/payment-alert.js minus its kind-only log
// edit === BASE:lib/payment-alert.js byte-for-byte; the layer is non-vacuous, detects a tampered or duplicated hunk, passes other files
// through; and the portal-split fold (tools/portal-split.js — the ONE reader of the moved paymentAlert every fold consumer goes through)
// peels it on its read. Run: node alertkind-wiring.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { BASE, HUNKS, FILES, unapplyAlertKindModule } = require('./tools/alertkind-module-inverse');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const git = (args) => execFileSync('git', args, { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 27 });

assert.deepStrictEqual([...FILES].sort(), ['catalog/catalog-publish.js', 'lib/payment-alert.js'], 'ALERTKIND: the owned files (the paymentAlert log line + catalog-publish writeMirror\'s failure log, Codex #195)');
for (const F of FILES) {
  const disk = fs.readFileSync(path.join(__dirname, F), 'utf8');
  const base = git(['show', `${BASE}:xpizza-functions/${F}`]);
  assert.notStrictEqual(disk, base, `ALERTKIND: non-vacuity — ${F} carries the alertkind hunks`);
  assert.strictEqual(unapplyAlertKindModule(F, disk), base, `ALERTKIND: 🔴 ${F} minus the alertkind hunks is not ${BASE}:${F}`);
  for (const h of HUNKS.filter((x) => x.file === F)) {
    const k = Math.floor(h.now.length / 2);
    assert.throws(() => unapplyAlertKindModule(F, disk.replace(h.now, h.now.slice(0, k) + '\u0000' + h.now.slice(k + 1))), /occurs 0 times/, `ALERTKIND: ${F}: a byte inside a hunk`);
    assert.throws(() => unapplyAlertKindModule(F, disk + h.now), /occurs 2 times/, `ALERTKIND: ${F}: a duplicated hunk`);
  }
}
assert.strictEqual(unapplyAlertKindModule('tb-unowned.js', 'x\n'), 'x\n', 'ALERTKIND: an unowned file passes through');
ok(`${FILES.length} file minus the ${HUNKS.length} alertkind hunks === ${BASE} byte-for-byte; tamper / duplicate detected; other files pass through`);
{
  const s = fs.readFileSync(path.join(__dirname, 'tools/portal-split.js'), 'utf8');
  const m = s.match(/^const read = \(root, f\) => (.*)$/m);
  assert.ok(m && /const raw = fs\.readFileSync\(path\.join\(root, f\), 'utf8'\); return require\('\.\/alertkind-module-inverse'\)\.unapplyAlertKindModule\(f, raw\);/.test(m[1]), '🔴 ALERTKIND: the portal-split fold no longer peels the alertkind layer on its read');
  ok('the portal-split fold peels alertkind on its ONE read');
}
{
  // catalog/catalog-publish.js is pinned by older layers whose readers peel through the s3choice chain: each such chain also peels alertkind
  // (outermost — its hunk overlaps no other layer's; the rbrefs rule)
  const files = git(['grep', '-l', 'unapplyS3choiceModule(', '--', ':(top)*.js', ':(top)*.mjs']).split('\n').filter(Boolean)
    .filter((f) => !/(^|\/)tools\/s3choice-module-inverse\.js$|(^|\/)s3choice-wiring\.guard\.test\.js$|(^|\/)alertkind-wiring\.guard\.test\.js$/.test(f));
  const bare = [];
  for (const f of files) {
    const s = fs.readFileSync(path.join(__dirname, f), 'utf8');
    const re = /require\('[./]*tools\/s3choice-module-inverse'\)\.unapplyS3choiceModule\(/g; let m;
    while ((m = re.exec(s))) { let pre = s.slice(Math.max(0, m.index - 12000), m.index);   /* asm15: as psweep / bdisc-wiring (main's chains are longer) */ const chain = []; let w;
      while ((w = /require\('[./]*tools\/[a-z0-9-]+'\)\.(unapply\w+Module)\([^,()]+, $/.exec(pre))) { chain.push(w[1]); pre = pre.slice(0, w.index); }
      if (!chain.includes('unapplyAlertKindModule')) bare.push(`${f}@${m.index}`); }
  }
  assert.ok(files.length > 40, `ALERTKIND: non-vacuity (${files.length} readers)`);
  assert.deepStrictEqual(bare, [], `ALERTKIND: 🔴 an s3choice peel without the alertkind peel around it: ${bare.join(', ')}`);
  ok(`every s3choice peel in ${files.length} readers is enclosed by the alertkind peel`);
}
console.log(`alertkind-wiring.guard: OK (${n})`);
