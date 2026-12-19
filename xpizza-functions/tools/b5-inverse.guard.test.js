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
const base = (f) => cp.execFileSync('git', ['show', `${B.BASE}:xpizza-functions/${f}`], { cwd: FN, encoding: 'utf8', maxBuffer: 1 << 28 });

assert.ok(B.FILES.length >= 20 && B.HUNKS.length >= 50, `non-vacuity: the layer owns files and hunks (${B.FILES.length} / ${B.HUNKS.length})`);
assert.deepStrictEqual([...new Set(B.HUNKS.map((h) => h.file))].sort(), [...B.FILES].sort(), '🔴 B5-INV-FILES: FILES is exactly the files the hunks own');
for (const f of B.FILES) {
  const d = B.peelNewer(f, disk(f)); const b = base(f);   // the file as THIS layer left it: newer layers (G7a A1, B12) peeled off the raw read first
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
ok(`${B.FILES.length} files, ${B.HUNKS.length} hunks: each file minus the B5 hunks is ${B.BASE} byte-for-byte; a second call is a no-op; a duplicate or a half-peeled file is refused`);

// COVERAGE — from the registry: every tools/*inverse*.js / *layers*.js that owns a hunk in a B5 file
{
  const T = __dirname; const tools = fs.readdirSync(T).filter((f) => /(inverse|layers)\.js$/.test(f) && f !== 'b5-module-inverse.js' && f !== 'g7a-module-inverse.js' && f !== 'b12-module-inverse.js' && f !== 'b12b-module-inverse.js' /* NEWER layers: peelB5 calls them, never the reverse (tools/g7a-inverse.guard.test.js, tools/b12-inverse.guard.test.js, tools/b12b-inverse.guard.test.js) */);
  assert.ok(tools.length >= 120, `premise: the registry is read (${tools.length} tools)`);
  const CALL = /^\s*src = require\('\.\/b5-module-inverse'\)\.peelB5\((file|'index\.js'), src\);/;
  const owners = []; const missing = [];
  for (const t of tools) {
    const s = fs.readFileSync(path.join(T, t), 'utf8'); const m = require(path.join(T, t));
    const owned = new Set([...(Array.isArray(m.FILES) ? m.FILES : []), ...[...s.matchAll(/"file": "([^"]+)"/g)].map((x) => x[1])]);
    if (!B.FILES.some((f) => owned.has(f))) continue;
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
  }
  assert.ok(owners.length >= 50, `premise: the owners are derived (${owners.length})`);
  assert.deepStrictEqual(missing, [], '🔴 B5-INV-COVERAGE: a pin tool that owns a hunk in a B5 file does not call peelB5 first');
  ok(`coverage: all ${owners.length} pin tools that own a hunk in a B5 file call the hook first (derived from the registry)`);
}

// ── the layer AUTHORS no brand literal (advisor 12-08) ──
// Every brand-literal baseline key of this file (tools/brand-literal.baseline.json) is text the layer COPIED: a hunk's «was» text,
// present verbatim in that file at the layer's base revision, or a hunk's «now» text, present verbatim in today's file. The layer
// stores removed source lines (comments included) as string data; it never adds a brand literal of its own.
{
  const G = require('./brand-literal-guard');
  const INV = 'xpizza-functions/tools/b5-module-inverse.js';
  const norm = (v) => String(v).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const keys = [...G.readBaseline().values()].filter((e) => e.file === INV);
  assert.ok(keys.length >= 10, `premise: the baseline carries this layer's keys (${keys.length})`);
  const atBase = new Map(); const baseOf = (rel) => { if (!atBase.has(rel)) atBase.set(rel, cp.execFileSync('git', ['show', `${B.BASE}:xpizza-functions/${rel}`], { cwd: path.join(__dirname, '..', '..'), encoding: 'utf8', maxBuffer: 1 << 28 })); return atBase.get(rel); };
  let was = 0, now = 0;
  for (const e of keys) {
    const w = B.HUNKS.find((h) => norm(h.was).includes(e.snippet) && baseOf(h.file).includes(h.was));
    const t = w ? null : B.HUNKS.find((h) => norm(h.now).includes(e.snippet) && fs.readFileSync(path.join(__dirname, '..', h.file), 'utf8').includes(h.now));
    assert.ok(w || t, `🔴 B5-INV-NO-NEW-LITERAL: «${e.snippet.slice(0, 80)}» (${e.kind} ${e.brand}) is in no hunk text copied from a real file — the layer must not author a brand literal`);
    if (w) was += 1; else now += 1;
  }
  // sensitivity: a key whose text is in no hunk is refused by the same lookup
  assert.ok(!B.HUNKS.some((h) => norm(h.was).includes('zz_brand_authored_here') || norm(h.now).includes('zz_brand_authored_here')), 'sensitivity: an authored literal maps to no hunk');
  ok(`the layer authors no brand literal: all ${keys.length} baseline keys are copied text (${was} removed lines at ${B.BASE}, ${now} lines present in today's files)`);
}
console.log(`\nb5-inverse guard: OK (${n})`);
