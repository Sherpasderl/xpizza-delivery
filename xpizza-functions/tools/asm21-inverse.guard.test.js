'use strict';
// asm21 (5f) — the ASSEMBLY RE-BASE layer, tools/asm21-module-inverse.js (generated: D4c-grill/asm21-build/gen-asm21-inverse.js 66e8dc99b).
// The 5f stack's own layers (B5 A+B, G7a A1, B12, B12b, the quote key) were based on its fork from main (9bfd34702) and could not peel the
// asm19 / asm20 bytes the merged files also carry; they are folded into this ONE layer, re-based onto main at asm20 (66e8dc99b, the
// assembly tip before H1 — 2e's asm17 g6-s1 precedent). Pins:
//   · per owned file: the file on disk minus the asm21 hunks IS 66e8dc99b's file, byte-for-byte (a changed or tampered line goes red HERE);
//   · peelAsm21 peels only the complete raw file: a second call, a duplicated or tampered file pass through whole — never into the
//     base (a tampered raw file goes red at the BASE cell here and at every pin downstream); peelB5 on B5's own base (asm19) is a no-op;
//   · it is reached FIRST: peelB5 (the hook every pin tool calls first) calls it as its first statement;
//   · COVERAGE, derived from the pin registry (never a list): every pin tool that owns a hunk in an asm21 file calls peelB5 as the FIRST
//     statement of each unapply function (b5-inverse.guard's own recognizer, reused) — or is one of the asm20 layers the B5 chain peels
//     AFTER this layer (parsed from b5-inverse.guard's `newer`).
// Run: node tools/asm21-inverse.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const A = require('./asm21-module-inverse');
const FN = path.join(__dirname, '..');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const disk = (f) => require('./asm211-module-inverse').peelAsm211(f, require('./duid-inverse').unapplyDuidGate(f, require('./duid-manifest-peel').peelDuidManifest(f, fs.readFileSync(path.join(FN, f), 'utf8'))));   // deleted_uids r3 on asm21.1: its manifest edits and its index.js swaps (duid-gate; disjoint files, so either order) are the newest layer, peeled first; base cda3c748a already holds D4, so D4 is not peeled here   // asm21.1 (5f): the NEWER layer is peeled first, as peelB5 does (the asm20.1 b5r precedent in b5-inverse.guard), so this judges only the asm21 hunks
const base = (f) => cp.execFileSync('git', ['show', `${A.BASE}:xpizza-functions/${f}`], { cwd: FN, encoding: 'utf8', maxBuffer: 1 << 28 });

assert.strictEqual(A.REBASE, true, 'the layer names itself the assembly re-base');
assert.ok(A.FILES.length >= 50 && A.HUNKS.length >= 200, `non-vacuity: the layer owns files and hunks (${A.FILES.length} / ${A.HUNKS.length})`);
assert.deepStrictEqual([...new Set(A.HUNKS.map((h) => h.file))].sort(), [...A.FILES].sort(), '🔴 ASM21-INV-FILES: FILES is exactly the files the hunks own');
for (const f of A.FILES) {
  const d = disk(f); const b = base(f);
  assert.notStrictEqual(d, b, `non-vacuity: ${f} carries asm21 edits`);
  const peeled = A.peelAsm21(f, d);
  assert.strictEqual(peeled, b, `🔴 ASM21-INV-BASE: ${f} minus the asm21 hunks is not ${A.BASE}:${f} (regenerate: D4c-grill/asm21-build/gen-asm21-inverse.js ${A.BASE})`);
  assert.strictEqual(A.peelAsm21(f, peeled), peeled, `🔴 ASM21-INV-AGAIN: ${f}: a second call on a peeled read changes nothing`);
  const mine = A.HUNKS.filter((h) => h.file === f);
  for (const h of mine) {
    // a duplicated or tampered raw file is never peeled into the base: it passes through whole (and this guard's BASE cell goes red)
    assert.strictEqual(A.peelAsm21(f, d + h.now), d + h.now, `🔴 ASM21-INV-DUPLICATE: ${f}: a duplicated hunk is never peeled`);
    const i = d.indexOf(h.now); const mid = i + Math.floor(h.now.length / 2);
    const tampered = d.slice(0, mid) + (d[mid] === '\u0001' ? '\u0002' : '\u0001') + d.slice(mid + 1);
    assert.notStrictEqual(A.peelAsm21(f, tampered), b, `🔴 ASM21-INV-TAMPER: ${f}: a byte inside one hunk never reads as the base`);
  }
}
assert.strictEqual(A.peelAsm21('tb-unowned.js', 'x\n'), 'x\n', 'an unowned file passes through');
// peelB5 is called again down a read chain, on text already peeled past main: on B5's own base (asm19) the hook chain is a no-op.
// (Where B5 commit B returned a file to asm19 — compute-server-net.js — asm19 IS the raw merged file: this layer re-bases it to main and
// B5's A carry peels it straight back, so the round trip is the identity; elsewhere the partial match passes through whole.)
{ const B = require('./b5-module-inverse');
  for (const f of A.FILES) { let o; try { o = cp.execFileSync('git', ['show', `${B.BASE}:xpizza-functions/${f}`], { cwd: FN, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (_) { continue; }
    assert.strictEqual(B.peelB5(f, o), o, `🔴 ASM21-INV-OLDER: ${f}: peelB5 on B5's base (${B.BASE.slice(0, 9)}) changes nothing`); } }
ok(`${A.FILES.length} files, ${A.HUNKS.length} hunks: each file minus the asm21 hunks is ${A.BASE} byte-for-byte; a second call is a no-op; peelB5 on B5's base is a no-op; a duplicated or tampered file is never peeled into the base`);

// REACHED FIRST: peelB5's first statement is peelAsm21, and a raw merged read through peelB5 equals the read peeled here first
{
  const s = fs.readFileSync(path.join(__dirname, 'b5-module-inverse.js'), 'utf8');
  const first = /^function peelB5\(file, src\) \{\n(?:\s*src = require\('\.\/asm211-module-inverse'\)\.peelAsm211\(file, src\);[^\n]*\n)?([^\n]*)\n/m.exec(s);   // asm21.1 (5f): only the NEWER asm21.1 layer may precede (tools/asm211-inverse.guard pins it first)
  assert.ok(first && /^\s*src = require\('\.\/asm21-module-inverse'\)\.peelAsm21\(file, src\);/.test(first[1]), '🔴 ASM21-INV-HOOK: peelB5 calls peelAsm21 as its first statement (after only the asm21.1 layer)');
  const B = require('./b5-module-inverse');
  for (const f of A.FILES) assert.strictEqual(B.peelB5(f, disk(f)), B.peelB5(f, A.peelAsm21(f, disk(f))), `🔴 ASM21-INV-HOOK: ${f}: peelB5 on the raw read is peelB5 on the re-based read`);
  ok('peelB5 peels this layer first: on every owned file, peelB5(raw) = peelB5(peelAsm21(raw))');
}

// COVERAGE — from the registry: every tools/*inverse*.js / *layers*.js that owns a hunk in an asm21 file reaches peelB5 first
{
  // the hook's own inner peels (peelB5's LEADING `src = require('./X').fn(file, src);` statements: this layer, then main's B5 18c layer) are
  // part of the hook, never pin tools — parsed from peelB5 itself, as b5-inverse.guard does (asm21 merge of main cda3c748a)
  const PB = /^function peelB5\(file, src\) \{\n((?:\s*src = require\('\.\/[\w-]+'\)\.\w+\(file, src\);[^\n]*\n)+)/m.exec(fs.readFileSync(path.join(__dirname, 'b5-module-inverse.js'), 'utf8'));
  const INNER_HOOK = new Set(PB ? [...PB[1].matchAll(/require\('\.\/([\w-]+)'\)/g)].map((x) => `${x[1]}.js`) : []);
  assert.ok(INNER_HOOK.has('asm21-module-inverse.js') && INNER_HOOK.has('b5r-module-inverse.js'), `premise: the hook's inner peels are parsed from peelB5 itself (${[...INNER_HOOK].join(', ')})`);
  const T = __dirname; const tools = fs.readdirSync(T).filter((f) => /(inverse|layers)\.js$/.test(f) && f !== 'asm21-module-inverse.js' && f !== 'b5-module-inverse.js' && !INNER_HOOK.has(f));
  assert.ok(tools.length >= 120, `premise: the registry is read (${tools.length} tools)`);
  const CALL = /^\s*src = require\('\.\/b5-module-inverse'\)\.peelB5\((file|'index\.js'), src\);/;
  const G = fs.readFileSync(path.join(T, 'b5-inverse.guard.test.js'), 'utf8');
  const NEWER_SRC = /^const newer = [^\n]*$/m.exec(G)[0];
  const EXEMPT = new Set([...NEWER_SRC.matchAll(/require\('\.\/([\w-]+)'\)/g)].map((x) => `${x[1]}.js`).filter((t) => t !== 'asm21-module-inverse.js'));
  assert.ok(EXEMPT.size >= 3 && /peelAsm21\(f, src\)\)+;$/.test(NEWER_SRC), `premise: b5-inverse.guard's \`newer\` peels this layer first, then the asm20 layers (${[...EXEMPT].join(', ')})`);
  const checkTool = (t, s, m, owners, missing, exempt) => {
    const owned = new Set([...(Array.isArray(m.FILES) ? m.FILES : []), ...[...s.matchAll(/"file": "([^"]+)"/g)].map((x) => x[1])]);
    if (!A.FILES.some((f) => owned.has(f))) return;
    if (EXEMPT.has(t)) { exempt.push(t); return; }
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
  assert.ok(owners.length >= 50, `premise: the owners are derived (${owners.length})`);
  assert.deepStrictEqual(missing, [], '🔴 ASM21-INV-COVERAGE: a pin tool that owns a hunk in an asm21 file does not call peelB5 first');
  ok(`coverage: all ${owners.length} pin tools that own a hunk in an asm21 file call peelB5 first; peeled after this layer by the B5 chain: ${exempt.join(', ') || 'none'}`);
}
console.log(`\nasm21-inverse guard: OK (${n})`);
