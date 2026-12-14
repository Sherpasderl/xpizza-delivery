'use strict';
// PLAN-brand-agnostic-convergence §4 STEP 0 + §3-G — the brand-literal RATCHET, in the light chain.
//   R  the real tree has NO occurrence beyond the committed baseline (tools/brand-literal.baseline.json)
//   S  shrink-only: the working baseline never exceeds origin/main's (no key added, no count raised)
//   B  bypass cells: each planted form is caught — planted into a REAL shipped file and pushed through the SAME per-file path the
//      real check uses (rowsOfFile), then diffed against the real baseline. A planted literal that does not trip = a RED cell.
//   N  negative controls: a comment, a platform infra name, and an unchanged file add nothing (the guard is not trivially red)
//   P  (runs first) the rid-predicate scanner alone: a presence check (`rid !== ''`) is not a predicate
//   V  the vendored native templates are scanned (none unscanned) at ZERO tolerance: no native baseline entry, a literal planted in each
//      native format is RED even against a baseline entry (one whole-file pass: any split, raw or escape-decoded)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const G = require('./brand-literal-guard');
const C = require('./brand-census');

const ROOT = path.join(__dirname, '..', '..');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

// P  the rid-predicate scanner alone, BEFORE the tree scan (a real-tree line must not shadow it): the empty string names no
//    restaurant, so a presence check is not a predicate; a named literal still is (the control)
{
  const preds = (src) => G.predicatesIn(src, 'zz.js').out.map((o) => o.snippet);
  assert.deepStrictEqual(preds("function zzS(b) { return b.rid !== ''; }"), [], '🔴 false positive: a rid PRESENCE check (the empty string names no restaurant) is not a predicate');
  assert.deepStrictEqual(preds("function zzT(rid) { return rid === 'brand_c'; }"), ['brand_c'], '🔴 the scanner lost the named-literal predicate');
  ok('P a rid presence check (`!== \'\'`) adds no predicate; a named literal still does');
  // a const alias shadowed by a second binding of ANY pattern is ambiguous, never resolved (Codex #425); the control resolves
  assert.deepStrictEqual(preds("const zzV0R = 'brand_s'; function zzV0(rid) { return rid === zzV0R; }"), ['brand_s'], '🔴 the scanner lost the const-alias predicate');
  // names that exist on Object.prototype are ordinary names (Codex #426): resolved once, ambiguous when bound twice
  for (const nm of ['constructor', '__proto__', 'toString']) {
    assert.deepStrictEqual(preds(`const ${nm} = 'brand_ab'; function zzW(rid) { return rid === ${nm}; }`), ['brand_ab'], `🔴 a const alias named «${nm}» (an Object.prototype name) was not resolved`);
    assert.deepStrictEqual(preds(`const ${nm} = 'brand_ab'; function zzW(rid, ${nm}) { return rid === ${nm}; }`), [], `🔴 false positive: «${nm}» bound twice was resolved`);
  }
  ok('P const aliases named constructor / __proto__ / toString resolve once and are ambiguous when bound twice');
  for (const [label, src] of [
    ['a destructured param', "const zzV1R = 'brand_t'; function zzV1(rid, { zzV1R }) { return rid === zzV1R; }"],
    ['a param default', "const zzV2R = 'brand_u'; function zzV2(rid, zzV2R = '') { return rid === zzV2R; }"],
    ['a rest param', "const zzV3R = ['brand_v']; function zzV3(rid, ...zzV3R) { return zzV3R.includes(rid); }"],
    ['an array-destructured const', "const zzV4R = 'brand_w'; function zzV4(rid, a) { const [zzV4R] = a; return rid === zzV4R; }"],
    ['a catch binding', "const zzV5R = 'brand_x'; function zzV5(rid) { try { return 0; } catch (zzV5R) { return rid === zzV5R; } }"],
    ['a named function expression', "const zzV6R = 'brand_y'; const zzV6 = function zzV6R(rid) { return rid === zzV6R; };"],
    ['a destructured default + object rest', "const zzV7R = new Set(['brand_z']); function zzV7(rid, { a = 1, ...zzV7R }) { return zzV7R.has(rid); }"],
    ['a nested object/array pattern', "const zzV8R = { brand_aa: 1 }; function zzV8(rid, { p: [{ zzV8R }] }) { return zzV8R[rid]; }"],
  ]) {
    assert.deepStrictEqual(preds(src), [], `🔴 false positive: a const alias shadowed by ${label} was resolved`);
    ok(`P a const alias shadowed by ${label} is ambiguous → no predicate`);
  }
}

const rows = G.collect();
const base = G.readBaseline();
const vocab = JSON.parse(fs.readFileSync(path.join(__dirname, 'brand-vocabulary.json'), 'utf8'));
const match = C.matcher(vocab);

// R
{
  const { added } = G.diff(rows, base);
  assert.deepStrictEqual(added.map((a) => `${a.file}:${a.lines.join(',')} ${a.kind} ${a.brand} «${a.snippet}» ${a.count}>${a.allowed}`), [],
    '🔴 NEW brand-literal occurrence(s): make the difference portal-sourced data, never a new literal (run `node tools/brand-literal-guard.js` for the list)');
  ok(`R the tree is at or below the baseline (${G.tally(rows).size} keys / ${rows.length} occurrences; baseline ${base.size} keys)`);
}

// S
{
  let main = null;
  try { main = execFileSync('git', ['show', 'origin/main:xpizza-functions/tools/brand-literal.baseline.json'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (_) { main = null; }
  if (main === null) ok('S shrink-only vs origin/main: no baseline on origin/main yet (this commit INTRODUCES it) — checked from the next change on');
  else {
    const m = new Map(JSON.parse(main).entries.map((e) => [G.keyOf(e), e]));
    const grew = [...base.values()].filter((e) => !m.has(G.keyOf(e)) || e.count > m.get(G.keyOf(e)).count);
    assert.deepStrictEqual(grew.map((e) => `${e.file} ${e.kind} «${e.snippet}» ${e.count}`), [], '🔴 the baseline GREW vs origin/main — it only shrinks (--write); new debt is not baselined');
    ok(`S shrink-only: every baseline key/count ≤ origin/main's (${base.size} ≤ ${m.size} keys)`);
  }
  assert.ok([...base.values()].every((e) => e.file && e.snippet !== '' && e.snippet !== '*'), '🔴 a whole-file / wildcard baseline entry (no exemptions)');
}

// B + N: plant into a REAL shipped file; re-collect ONLY that file (same rowsOfFile path); diff the whole tree vs the baseline
const planted = (file, add, where = 'end') => {
  const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const mut = where === 'body' ? src.replace('</body>', `${add}\n</body>`) : where === 'json' ? src.replace('{', `{${add}, `) : `${src}\n${add}\n`;
  assert.notStrictEqual(mut, src, `cannot plant into ${file}`);
  const r = G.rowsOfFile(file, mut, match);
  const others = rows.filter((x) => x.file !== file);
  const fileRows = r.unscanned ? r.rows.concat([{ file, kind: 'unscanned', brand: '-', snippet: r.unscanned, line: 0 }]) : r.rows;
  return G.diff(others.concat(fileRows), base).added;
};
const JS = 'xpizza-functions/restaurant-config.js';
const HTML = 'xpizza-orders/index.html';
const JSON_F = 'xpizza-dispatch/manifest.json';
const CELLS = [
  ['plain rid', JS, "const zzA = 'x_pizza';", 'rid'],
  ['UPPER-case rid', JS, "const zzB = 'X_PIZZA';", 'rid'],
  ['hex escape', JS, "const zzC = '\\x78_pizza';", 'rid'],
  ['unicode escape', JS, "const zzD = '\\u006ca_musa';", 'rid'],
  ['concatenation', JS, "const zzE = 'x_' + 'pizza';", 'rid'],
  ['template', JS, "const zzF = `la_${'musa'}`;", 'rid'],
  ['const alias concat', JS, "const zzG1 = 'la_'; const zzG2 = zzG1 + 'musa';", 'rid'],
  ['rid as object key', JS, "const zzH = { la_musa: 1 };", 'rid'],
  ['brand name, spacing + case', JS, "const zzI = 'LA   MUSA';", 'name'],
  ['brand name, punctuation', JS, "const zzJ = 'X. Pizza';", 'name'],
  ['host → brand map', JS, "const zzK = { 'lamusakitchendisplay.netlify.app': 1 };", 'host'],
  ['ARBITRARY future rid ===', JS, "function zzL(restaurantId) { return restaurantId === 'brand_c'; }", 'rid-predicate'],
  ['ARBITRARY future rid !== on a member', JS, "function zzM(o) { return o.restaurant_id !== 'brand_d'; }", 'rid-predicate'],
  ['ARBITRARY future rid switch', JS, "function zzN(rid) { switch (rid) { case 'brand_e': return 1; } return 0; }", 'rid-predicate'],
  ['ARBITRARY future rid [list].includes', JS, "function zzO(rid) { return ['brand_f', 'brand_g'].includes(rid); }", 'rid-predicate'],
  // r9 B0 (#334-13): constant operands, aliases, and literal-set membership — a third restaurant through each form
  ['3rd rid, === a constant concatenation', JS, "function zzT1(rid) { return rid === 'brand_' + 'i'; }", 'rid-predicate'],
  ['3rd rid, === a same-file const alias', JS, "const zzT2R = 'brand_j'; function zzT2(rid) { return rid === zzT2R; }", 'rid-predicate'],
  ['3rd rid, switch on an aliased template', JS, "const zzT3R = `brand_${'k'}`; function zzT3(rid) { switch (rid) { case zzT3R: return 1; } return 0; }", 'rid-predicate'],
  ['3rd rid, new Set([..]).has(rid)', JS, "function zzT4(rid) { return new Set(['brand_l']).has(rid); }", 'rid-predicate'],
  ['3rd rid, an aliased Set .has(rid)', JS, "const zzT5S = new Set(['brand_m']); function zzT5(o) { return zzT5S.has(o.restaurant_id); }", 'rid-predicate'],
  ['3rd rid, an aliased array .includes(rid)', JS, "const zzT6L = ['brand_n']; function zzT6(rid) { return zzT6L.includes(rid); }", 'rid-predicate'],
  ['3rd rid, an object-key lookup ({..})[rid]', JS, "function zzT7(rid) { return ({ brand_o: true })[rid]; }", 'rid-predicate'],
  ['3rd rid, an aliased map lookup MAP[rid]', JS, "const zzT8M = { brand_p: 1 }; function zzT8(rid) { return zzT8M[rid]; }", 'rid-predicate'],
  ['3rd rid, rid in MAP', JS, "const zzT9M = { brand_q: 1 }; function zzT9(rid) { return rid in zzT9M; }", 'rid-predicate'],
  ['HTML text with an entity', HTML, '<p>La&#32;Musa</p>', 'name', 'body'],
  ['inline <script> concatenation', HTML, "<script>var zzP = 'la_m' + 'usa';</script>", 'rid', 'body'],
  ['inline on* handler predicate', HTML, `<button onclick="if (rid === 'brand_h') go()">x</button>`, 'rid-predicate', 'body'],
  ['a shipped JSON / manifest value', JSON_F, '"zz_label": "La Musa Cocina"', 'name', 'json'],
  ['a SECOND copy of an existing literal (count)', HTML, null, null],
  ['unparseable shipped JS (blind spot)', JS, 'const = ;', 'unscanned'],
];
for (const [label, file, add, kind, where] of CELLS) {
  if (add === null) {   // duplicate an occurrence the baseline already allows: the COUNT must trip
    const e = [...base.values()].find((x) => x.file === file && x.kind === 'name' && x.snippet.length > 3 && x.snippet.length < 40 && !/[<>&]/.test(x.snippet));
    assert.ok(e, `no baselined name in ${file} to duplicate`);
    const added = planted(file, `<p>${e.snippet}</p>`, 'body');
    assert.ok(added.some((a) => a.kind === e.kind && a.snippet === e.snippet && a.count > a.allowed), `🔴 BYPASS: ${label} («${e.snippet}») did not trip (${JSON.stringify(added.slice(0, 2))})`);
    ok(`B ${label}: «${e.snippet}» ×${e.count + 1} > baseline ${e.count} → RED`);
    continue;
  }
  const added = planted(file, add, where);
  assert.ok(added.some((a) => a.kind === kind), `🔴 BYPASS: «${label}» planted in ${file} was NOT caught (kind ${kind}; got ${JSON.stringify(added.map((a) => a.kind + ':' + a.snippet))})`);
  ok(`B ${label} → RED (${kind})`);
}
// N
for (const [label, file, add] of [
  ['a comment is never a token', JS, '// x_pizza La Musa lamusakitchendisplay.netlify.app'],
  ['a platform infra name (the Firebase project id), scoped by exact string', JS, "const zzQ = 'us-central1-xpizza-delivery';"],
  ['a rid compared with a VARIABLE (data-driven) is not a predicate', JS, 'function zzR(rid, cfg) { return rid === cfg.rid; }'],
  ['a lookup in a DATA map (a parameter) is not a predicate', JS, 'function zzU1(rid, cfg) { return cfg.byRid[rid] || (rid in cfg.byRid); }'],
  ['a `let` (reassignable) is not a constant alias', JS, "let zzU2R = 'brand_r'; function zzU2(rid) { return rid === zzU2R; }"],
  ['a name declared twice is not resolved as an alias', JS, "const zzU3R = 'brand_s'; function zzU3(rid, zzU3R) { return rid === zzU3R; }"],
]) {
  const added = planted(file, add);
  assert.deepStrictEqual(added.map((a) => a.kind + ':' + a.snippet), [], `🔴 false positive: ${label}`);
  ok(`N ${label} → no new occurrence`);
}
// V (Codex/asm18 2e, advisor 12-09 option a): the vendored native templates (.java .xml .swift .plist .pbxproj .storyboard) are SCANNED
//   as plain text, line by line (the census's native-text collector) — never «unsupported», never exempt
const VENDOR = 'platform/native/vendor/';
{
  const blind = rows.filter((r) => r.file.startsWith(VENDOR) && r.kind === 'unscanned').map((r) => `${r.file} «${r.snippet}»`);
  assert.deepStrictEqual(blind, [], '🔴 a vendored native template is unscanned (a blind spot): scan it as text');
  const real = execFileSync('git', ['ls-files', VENDOR], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((f) => /\.(java|xml|storyboard)$/.test(f));
  assert.ok(real.length >= 3, `premise: the tree carries vendored native templates (${real.length})`);
  ok(`V every vendored native template is scanned (${real.length} in the tree, none unscanned)`);
}
{
  const T = `${VENDOR}capacitor-templates/${JSON.parse(fs.readFileSync(path.join(ROOT, VENDOR, 'capacitor-templates.lock.json'), 'utf8')).version}/`;
  // ZERO tolerance (Codex #787, advisor 12-09; rule 1): the baseline holds NO native-template entry, and no entry can allow a native hit
  const nativeKeys = [...base.values()].filter((e) => C.NATIVE_RE.test(e.file)).map((e) => `${e.file} ${e.kind}`);
  assert.deepStrictEqual(nativeKeys, [], '🔴 the baseline carries a native-template entry (a native file never carries a brand: zero tolerance)');
  ok('V the baseline holds no native-template entry');
  // [label, file, planted source, its clean control (the same file, the literal replaced), the kind it must raise]
  for (const [label, file, src, clean, kind] of [
    ['a name split over three lines inside a Swift """ string', `${T}ios/ZzMulti3.swift`, 'let zzN = """\n    X\n    .\n    Pizza\n    """\n', 'let zzN = """\n    Zz\n    .\n    Zz\n    """\n', 'name'],
    ['a name split over three lines inside an Android <style> item', `${T}android/zz_styles3.xml`, '<resources>\n<style name="T">\n<item name="t">X\n.\nPizza</item>\n</style>\n</resources>\n', '<resources>\n<style name="T">\n<item name="t">Zz\n.\nZz</item>\n</style>\n</resources>\n', 'name'],
    ['a name split over three lines inside a Java text block', `${T}android/ZzBlock3.java`, 'class Zz { String n = """\n    La\n\n    Musa\n    """; }\n', 'class Zz { String n = """\n    Zz\n\n    Zz\n    """; }\n', 'name'],
    ['a brand name in an XML element (multi-word)', `${T}android/zz_strings.xml`, '<resources>\n  <string name="app_name">La Musa</string>\n</resources>\n', '<resources>\n  <string name="app_name">Zz Zz</string>\n</resources>\n', 'name'],
    ['a name split across lines in an .xml element', `${T}android/zz_ml.xml`, '<resources>\n  <string name="a">La\n    Musa</string>\n</resources>\n', '<resources>\n  <string name="a">Zz\n    Zz</string>\n</resources>\n', 'name'],
    ['a name split across lines in a .plist', `${T}ios/ZzMl.plist`, '<plist><dict>\n<key>N</key>\n<string>La\nMusa</string>\n</dict></plist>\n', '<plist><dict>\n<key>N</key>\n<string>Zz\nZz</string>\n</dict></plist>\n', 'name'],
    ['a name split across lines in a .storyboard', `${T}ios/ZzMl.storyboard`, '<document><label>\n<string key="text">La\nMusa</string>\n</label></document>\n', '<document><label>\n<string key="text">Zz\nZz</string>\n</label></document>\n', 'name'],
    ['a character reference in an .xml element (La&#32;Musa)', `${T}android/zz_ent.xml`, '<resources><string name="a">La&#32;Musa</string></resources>\n', '<resources><string name="a">Zz&#32;Zz</string></resources>\n', 'name'],
    ['a name in an Android <style> item (HTML reads <style> as CSS)', `${T}android/zz_styles.xml`, '<resources>\n<style name="T">\n<item name="t">La Musa</item>\n</style>\n</resources>\n', '<resources>\n<style name="T">\n<item name="t">Zz Zz</item>\n</style>\n</resources>\n', 'name'],
    ['a name in a CDATA section (HTML drops it)', `${T}android/zz_cdata.xml`, '<resources><string name="a"><![CDATA[X. Pizza]]></string></resources>\n', '<resources><string name="a"><![CDATA[Zz Zz]]></string></resources>\n', 'name'],
    ['a rid in a vendored .swift file', `${T}ios/ZzDelegate.swift`, 'import UIKit\nlet zzRid = "x_pizza"\n', 'import UIKit\nlet zzRid = "zz_zz"\n', 'rid'],
    ['a Swift unicode escape (La\\u{20}Musa)', `${T}ios/ZzEsc.swift`, 'let zzN = "La\\u{20}Musa"\n', 'let zzN = "Zz\\u{20}Zz"\n', 'name'],
    ['a brand name in a .java file', `${T}android/ZzActivity.java`, 'package zz;\npublic class Zz { String n = "X. Pizza"; }\n', 'package zz;\npublic class Zz { String n = "Zz Zz"; }\n', 'name'],
    ['a Java unicode escape (La\\u0020Musa)', `${T}android/ZzEsc.java`, 'class Zz { String n = "La\\u0020Musa"; }\n', 'class Zz { String n = "Zz\\u0020Zz"; }\n', 'name'],
    ['a host in an Info.plist', `${T}ios/Zz.plist`, '<plist><dict><key>U</key><string>https://lamusakitchendisplay.netlify.app</string></dict></plist>\n', '<plist><dict><key>U</key><string>https://zz.example</string></dict></plist>\n', 'host'],
    ['a rid in a project.pbxproj', `${T}ios/zz.pbxproj`, '\t\tPRODUCT_BUNDLE_IDENTIFIER = app.la_musa.zz;\n', '\t\tPRODUCT_BUNDLE_IDENTIFIER = app.zz_zz.zz;\n', 'rid'],
    ['a brand name in a storyboard attribute', `${T}ios/Zz.storyboard`, '<label text="XPizza"/>\n', '<label text="ZzZz"/>\n', 'name'],
    ['two separate elements naming the brand', `${T}android/zz_two.xml`, '<resources>\n<string name="a">La Musa</string>\n<string name="b">La Musa</string>\n</resources>\n', '<resources>\n<string name="a">Zz Zz</string>\n<string name="b">Zz Zz</string>\n</resources>\n', 'name'],
    ['the brand twice on one line', `${T}ios/ZzTwice.swift`, 'let zzA = "La Musa"; let zzB = "La Musa"\n', 'let zzA = "Zz Zz"; let zzB = "Zz Zz"\n', 'name'],
  ]) {
    const r = G.rowsOfFile(file, src, match);
    assert.strictEqual(r.unscanned, null, `🔴 ${label}: the file is unscanned («${r.unscanned}»)`);
    const added = G.diff(rows.concat(r.rows), base).added;
    assert.ok(added.some((a) => a.file === file && a.kind === kind), `🔴 BYPASS: «${label}» was NOT caught (kind ${kind}; got ${JSON.stringify(r.rows.map((x) => x.kind + ':' + x.snippet))})`);
    // zero tolerance: even a baseline that LISTS every planted key at its count allows nothing in a native file
    const allowAll = new Map(base); for (const [k, e] of G.tally(r.rows)) allowAll.set(k, { ...e });
    assert.ok(G.diff(rows.concat(r.rows), allowAll).added.some((a) => a.file === file && a.kind === kind), `🔴 ZERO TOLERANCE: «${label}» was allowed by a baseline entry for a native file`);
    const c = G.rowsOfFile(file, clean, match);
    assert.deepStrictEqual([c.unscanned, c.rows.length], [null, 0], `🔴 ${label}: the clean control is not clean`);
    ok(`V ${label} → RED (${kind}), even against a baseline entry; the clean control adds nothing`);
  }
}
// V (Codex #788): the infra exclusions are masked on the WHOLE native text before it is windowed — the platform's project id across any
//   window edge (offsets 240–310 span the 250 start and the 300 end) adds nothing; a real rid at the same offsets is still caught
{
  const F = `${VENDOR}capacitor-templates/${JSON.parse(fs.readFileSync(path.join(ROOT, VENDOR, 'capacitor-templates.lock.json'), 'utf8')).version}/ios/ZzEdge.swift`; const fill = (k) => 'q'.repeat(k);
  const leaks = []; const missed = [];
  for (let at = 240; at <= 310; at++) {
    const infra = G.rowsOfFile(F, `${fill(at)}xpizza-delivery${fill(400)}\n`, match);
    if (infra.unscanned || infra.rows.length) leaks.push(`${at}:${infra.rows.map((r) => r.kind + ':' + r.brand).join(',')}`);
    const real = G.rowsOfFile(F, `${fill(at)}-x_pizza-${fill(400)}\n`, match);
    if (!real.rows.some((r) => r.brand === 'x_pizza')) missed.push(at);
  }
  assert.deepStrictEqual(leaks, [], '🔴 an infra name across a window edge became a brand hit (the mask must cover the whole text before windowing)');
  assert.deepStrictEqual(missed, [], '🔴 a real rid at a window edge was missed');
  ok('V the project id across every window edge (offsets 240–310) adds nothing; a real x_pizza at each offset is caught');
}
console.log(`\nbrand-literal.guard: OK (${n})`);
