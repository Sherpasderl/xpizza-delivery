'use strict';
// B5 pricing pair as data — tools/b5-module-inverse.js, the test-only inverse of the slice's edits to the existing files older layers
// pin (advisor 12-07, option A: ONE place). Pins:
//   · per owned file: the file on disk minus the B5 hunks IS the base, byte-for-byte (so a changed or tampered B5 line goes red HERE);
//   · peelB5 is safe to call again (already peeled ⇒ unchanged), and refuses a half-peeled or duplicated file;
//   · COVERAGE, derived from the pin registry itself (never a list): every pin tool that owns a hunk in a B5 file calls the hook as
//     the FIRST statement of each of its unapply functions — a missed call, or a future tool that forgets it, goes red.
// Run: node tools/b5-inverse.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const B = require('./b5-module-inverse');
const FN = path.join(__dirname, '..');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const disk = (f) => fs.readFileSync(path.join(FN, f), 'utf8');
// asm20 (2e, advisor-approved): the layers that landed AFTER B5 in the assembly are peeled first (innermost), by name, as the other
// by-name peel guards do: 3a merit's one index.js swap, the Anuncio side's test/p2a-closures.js entries, and (step 4, innermost: it
// lands after B5) the gcp-cost P1a index.js swaps (tools/gcp-cost-p1a-inverse.js) and (step 5, innermost: it lands last) the driver
// min-version gate's index.js swaps (tools/minver-inverse.js), both reusing post-asm11-layers INNER. Other files pass through.
const newer = (f, src) => require('./anuncio-closures-inverse').unapplyAnuncioClosures(f, require('./merit-index-inverse').unapplyMeritIndex(f, require('./gcp-cost-p1a-inverse').unapplyGcpCostP1a(f, require('./minver-inverse').unapplyMinVersion(f, require('./asm21-module-inverse').peelAsm21(f, require('./duid-inverse').unapplyDuidGate(f, src))))));
const base = (f) => cp.execFileSync('git', ['show', `${B.BASE}:xpizza-functions/${f}`], { cwd: FN, encoding: 'utf8', maxBuffer: 1 << 28 });

assert.ok(B.FILES.length >= 20 && B.HUNKS.length >= 50, `non-vacuity: the layer owns files and hunks (${B.FILES.length} / ${B.HUNKS.length})`);
assert.deepStrictEqual([...new Set(B.HUNKS.map((h) => h.file))].sort(), [...B.FILES].sort(), '🔴 B5-INV-FILES: FILES is exactly the files the hunks own');
for (const f of B.FILES) {
  const d = newer(f, disk(f)); const b = base(f);
  assert.notStrictEqual(d, b, `non-vacuity: ${f} carries B5 edits`);
  const peeled = B.peelB5(f, d);
  assert.strictEqual(peeled, b, `🔴 B5-INV-BASE: ${f} minus the B5 hunks is not ${B.BASE}:${f} (regenerate: D4c-grill/b5-build/gen-b5-inverse.js)`);
  assert.strictEqual(B.peelB5(f, peeled), peeled, `🔴 B5-INV-AGAIN: ${f}: a second call on a peeled read changes nothing`);
  const mine = B.HUNKS.filter((h) => h.file === f);
  for (const h of mine) {
    assert.strictEqual(d.split(h.now).length - 1, h.times, `🔴 B5-INV-COUNT: ${f}: a hunk occurs exactly ${h.times}× on disk`);
    assert.throws(() => B.peelB5(f, d + h.now), /occurs \d+ times/, `🔴 B5-INV-DUPLICATE: ${f}: a duplicated hunk is refused`);
    const k = Math.floor(h.now.length / 2); const tampered = d.replace(h.now, h.now.slice(0, k) + '\u0001' + h.now.slice(k + 1));
    if (mine.length > 1 || h.times > 1) assert.throws(() => B.peelB5(f, tampered), /occurs \d+ times/, `🔴 B5-INV-TAMPER: ${f}: a byte inside one hunk (the others intact) is refused`);
    else assert.notStrictEqual(B.peelB5(f, tampered), b, `🔴 B5-INV-TAMPER: ${f}: a byte inside its one hunk never reads as the base`);
  }
}
assert.strictEqual(B.peelB5('tb-unowned.js', 'x\n'), 'x\n', 'an unowned file passes through');
// B5 18c review-pricing (asm20.1): tools/b5r-module-inverse.js, peeled by peelB5 FIRST — each file it owns minus its hunks IS its base
{
  const R = require('./b5r-module-inverse');
  const rbase = (f) => cp.execFileSync('git', ['show', `${R.BASE}:xpizza-functions/${f}`], { cwd: FN, encoding: 'utf8', maxBuffer: 1 << 28 });
  assert.ok(R.FILES.length >= 5 && R.HUNKS.length >= 10, `non-vacuity: the 18c layer owns files and hunks (${R.FILES.length} / ${R.HUNKS.length})`);
  for (const f of R.FILES) {
    const d = require('./asm21-module-inverse').peelAsm21(f, disk(f)); const b = rbase(f); const p = R.peelB5Review(f, d);   // asm21 merge: the NEWER asm21 layer is peeled first (as peelB5 does), so this judges only the 18c hunks
    assert.notStrictEqual(d, b, `non-vacuity: ${f} carries 18c edits`);
    assert.strictEqual(p, b, `🔴 B5R-INV-BASE: ${f} minus the 18c hunks is not ${R.BASE}:${f} (regenerate: D4c-grill/b5-build/gen-b5r-inverse.js)`);
    assert.strictEqual(R.peelB5Review(f, p), p, `🔴 B5R-INV-AGAIN: ${f}: a second call on a peeled read changes nothing`);
    for (const h of R.HUNKS.filter((x) => x.file === f)) {
      assert.throws(() => R.peelB5Review(f, d + h.now), /occurs \d+ times/, `🔴 B5R-INV-DUPLICATE: ${f}: a duplicated hunk is refused`);
      const k = Math.floor(h.now.length / 2); const t = d.replace(h.now, h.now.slice(0, k) + '\u0001' + h.now.slice(k + 1));
      let bad; try { bad = R.peelB5Review(f, t) !== b; } catch (_) { bad = true; }
      assert.ok(bad, `🔴 B5R-INV-TAMPER: ${f}: a byte inside a hunk never reads as the base`);
    }
  }
  const pf = R.HUNKS.filter((h) => h.file === 'portal/functions.js');
  assert.ok(pf.length >= 1, 'premise: the 18c layer owns a portal/functions.js hunk (it rides the index.js fold)');
  const fold = require('./portal-split').foldPortalSplit();
  for (const h of pf) { assert.strictEqual(disk('portal/functions.js').split(h.now).length - 1, 1, 'premise: the portal hunk is on disk once'); assert.strictEqual(fold.split(h.now).length - 1, 0, '🔴 B5R-INV-FOLD: the index.js fold reads portal/functions.js through the hook, so it carries none of the 18c text'); }
  assert.strictEqual(B.peelB5('catalog/publish-request.js', disk('catalog/publish-request.js')), rbase('catalog/publish-request.js'), '🔴 B5R-INV-HOOK: peelB5 peels the 18c layer first, even for a file B5 does not own');
  ok(`18c layer: ${R.FILES.length} files, ${R.HUNKS.length} hunks, each file minus them is ${R.BASE.slice(0, 9)} byte-for-byte; peelB5 peels it first; the index.js fold carries none of its text`);
}
ok(`${B.FILES.length} files, ${B.HUNKS.length} hunks: each file minus the B5 hunks is ${B.BASE} byte-for-byte; a second call is a no-op; a duplicate or a half-peeled file is refused`);

// COVERAGE — from the registry: every tools/*inverse*.js / *layers*.js that owns a hunk in a B5 file
{
  // the hook's own inner peels (B5 18c, G7a when it lands: peelB5's LEADING statements hand the read to them, newest first) are part of the
  // hook, never pin tools — parsed from peelB5 itself (every leading `src = require('./X').fn(file, src);`), never listed
  const PB = /^function peelB5\(file, src\) \{\n((?:\s*src = require\('\.\/[\w-]+'\)\.\w+\(file, src\);[^\n]*\n)+)/m.exec(fs.readFileSync(path.join(__dirname, 'b5-module-inverse.js'), 'utf8'));
  const INNER_HOOK = new Set(PB ? [...PB[1].matchAll(/require\('\.\/([\w-]+)'\)/g)].map((x) => `${x[1]}.js`) : []);
  assert.ok(INNER_HOOK.has('b5r-module-inverse.js'), `premise: the hook's inner peels are parsed from peelB5 itself (${[...INNER_HOOK].join(', ')})`);
  const T = __dirname; const tools = fs.readdirSync(T).filter((f) => /(inverse|layers)\.js$/.test(f) && f !== 'b5-module-inverse.js' && !INNER_HOOK.has(f));
  assert.ok(tools.length >= 120, `premise: the registry is read (${tools.length} tools)`);
  const CALL = /^\s*src = require\('\.\/b5-module-inverse'\)\.peelB5\((file|'index\.js'), src\);/;
  // asm20 step 4 (2e, advisor-approved): the ONLY exemption is a tool `newer` (above) itself requires — parsed from its source, never
  // listed — and each exempted owner must prove it landed after B5's base: its layer is in post-asm11 ORDER and every hunk it peels is
  // ABSENT from ${B.BASE} (and present once on disk). Any other tool that owns a B5 file still has to call peelB5 first.
  const NEWER_SRC = /^const newer = [^\n]*$/m.exec(fs.readFileSync(__filename, 'utf8'))[0];
  const NEWER = new Set([...NEWER_SRC.matchAll(/require\('\.\/([\w-]+)'\)/g)].map((x) => `${x[1]}.js`));
  assert.ok(NEWER.size >= 3, `premise: the newer layers are parsed from the guard's own \`newer\` (${[...NEWER].join(', ')})`);
  const checkTool = (t, s, m, owners, missing, exempt) => {
    const owned = new Set([...(Array.isArray(m.FILES) ? m.FILES : []), ...[...s.matchAll(/"file": "([^"]+)"/g)].map((x) => x[1])]);
    if (!B.FILES.some((f) => owned.has(f))) return;
    if (NEWER.has(t)) { exempt.push(t); return; }   // a layer that landed AFTER B5: peeled before it by `newer`, never B5-first
    owners.push(t);
    // every exported unapply* / strip* of the tool (a *Fold reads a derived fold, never the raw file; post-asm11's two inner helpers are
    // reached only through stripPostAsm11) starts with the hook — directly, right after the post-asm11 hook (which starts with it), or by
    // delegating at once to a local function that does
    const firstStatements = (name) => { const mm = new RegExp(`^function ${name}\\([^)]*\\) \\{\\n((?:[^\\n]*\\n){1,8})`, 'm').exec(s); return mm ? mm[1].split('\n').filter((l) => l.trim() && !/^\s*\/\//.test(l)).slice(0, 2) : null; };
    const hookedFn = (name) => { const st = firstStatements(name); return !!st && (CALL.test(st[0]) || (/stripPostAsm11\(file, src\);/.test(st[0]) && CALL.test(st[1] || ''))); };
    const names = Object.keys(m).filter((k) => typeof m[k] === 'function' && /^(unapply|strip)/.test(k) && !/Fold$/.test(k) && !(t === 'post-asm11-layers.js' && k !== 'stripPostAsm11'));
    for (const k of names) {
      if (firstStatements(k)) { if (!hookedFn(k)) missing.push(`${t}:${k}`); continue; }
      const arrow = new RegExp(`^const ${k} = \\([^)]*\\) => ([^\\n]*)$`, 'm').exec(s);
      const viaLocal = arrow ? [...arrow[1].matchAll(/\b(\w+)\((?:file|'index\.js'), src\)/g)].map((x) => x[1]) : [];   // the read is handed, unchanged, to a local function that starts with the hook
      if (!arrow || !(/peelB5\('index\.js', src\)|peelB5\(file, src\)/.test(arrow[1]) || viaLocal.some(hookedFn))) missing.push(`${t}:${k}`);
    }
    if (!names.length) missing.push(`${t}: no exported unapply`);
  };
  const owners = []; const missing = []; const exempt = [];
  for (const t of tools) checkTool(t, fs.readFileSync(path.join(T, t), 'utf8'), require(path.join(T, t)), owners, missing, exempt);
  const PL = require('./post-asm11-layers');
  for (const t of exempt) {
    const m = require(path.join(T, t));
    // asm21 (5f): the ASSEMBLY RE-BASE layer is the one exemption outside post-asm11 ORDER: it names itself (REBASE) and its BASE is a
    // descendant of B5's base (it re-bases the merged bytes onto main, above this layer); its own guard pins it byte-for-byte
    const rebase = m.REBASE === true && cp.spawnSync('git', ['merge-base', '--is-ancestor', B.BASE, m.BASE], { cwd: FN }).status === 0;
    assert.ok(rebase || (typeof m.LAYER === 'string' && PL.ORDER.includes(m.LAYER)), `🔴 B5-INV-NEWER: exempted ${t} names a layer declared in post-asm11 ORDER (or is the assembly re-base above B5's base)`);
    assert.ok(Array.isArray(m.HUNKS) && m.HUNKS.length >= 1, `🔴 B5-INV-NEWER: exempted ${t} exposes its hunks`);
    // the re-base layer is newer than MAIN (its BASE), and reverts main's A-carry lines B5 commit B deleted: its text may also occur at
    // B5's own base (asm19); it is pinned absent at its own BASE, and asm21-inverse.guard pins peelB5 on asm19 as a no-op
    const absentAt = rebase ? (f) => cp.execFileSync('git', ['show', `${m.BASE}:xpizza-functions/${f}`], { cwd: FN, encoding: 'utf8', maxBuffer: 1 << 28 }) : base;
    for (const h of m.HUNKS) {
      assert.strictEqual(absentAt(h.file).split(h.now).length - 1, 0, `🔴 B5-INV-NEWER: ${t}: a hunk is already in ${rebase ? m.BASE : B.BASE}:${h.file} (not a layer newer than ${rebase ? 'its base' : "B5's base"})`);
      assert.strictEqual(disk(h.file).split(h.now).length - 1, h.times || 1, `🔴 B5-INV-NEWER: ${t}: a hunk occurs on disk exactly its count`);
    }
  }
  // negative cell: a tool exporting FILES with a B5 file and NOT required by `newer` still has to call peelB5 first
  {
    const fakeSrc = "'use strict';\nfunction unapplyFake(file, src) {\n  return src;\n}\n";
    const fake = { FILES: [B.FILES[0]], unapplyFake: (f, x) => x };
    const o = [], miss = [], ex = [];
    checkTool('fake-later-inverse.js', fakeSrc, fake, o, miss, ex);
    assert.deepStrictEqual([o, miss, ex], [['fake-later-inverse.js'], ['fake-later-inverse.js:unapplyFake'], []], '🔴 B5-INV-NEWER-NEG: an owner outside `newer` without the hook is reported');
    const hooked = "'use strict';\nfunction unapplyFake(file, src) {\n  src = require('./b5-module-inverse').peelB5(file, src);\n  return src;\n}\n";
    const o2 = [], miss2 = [], ex2 = [];
    checkTool('fake-later-inverse.js', hooked, fake, o2, miss2, ex2);
    assert.deepStrictEqual([o2, miss2, ex2], [['fake-later-inverse.js'], [], []], 'premise NEG: the same tool WITH the hook passes');
  }
  ok(`newer-layer exemption: ${exempt.length ? exempt.join(', ') : 'none'} (parsed from \`newer\`; layer in ORDER with hunks absent at ${B.BASE.slice(0, 9)}, or the assembly re-base with hunks absent at its own base); an owner outside \`newer\` without the hook is still reported`);
  assert.ok(owners.length >= 50, `premise: the owners are derived (${owners.length})`);
  assert.deepStrictEqual(missing, [], '🔴 B5-INV-COVERAGE: a pin tool that owns a hunk in a B5 file does not call peelB5 first');
  ok(`coverage: all ${owners.length} pin tools that own a hunk in a B5 file call the hook first (derived from the registry)`);
}
console.log(`\nb5-inverse guard: OK (${n})`);
