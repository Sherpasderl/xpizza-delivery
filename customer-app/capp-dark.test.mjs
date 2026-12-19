// capp-dark (PLAN-capp-dark-mode r2, APPROVED) — §2.1 the PAIRING GUARD: every dark rule exists in its three forms (the forced class
// .app.dark, :root[data-theme="dark"] .app, and the OS media query under :root:not([data-theme="light"]) .app) with byte-identical
// declarations; no orphan; the media forms only inside @media (prefers-color-scheme: dark); the canvas (--page-bg) and the theme-color
// metas equal the app's own backgrounds. Parsed at the SOURCE level (comments stripped, braces matched), NOT with jsdom's CSSOM: the
// CSSOM silently drops values it cannot parse (color-mix(…)), which would make every form compare equal — the guard would be vacuous
// for exactly the drift Codex named. Run: node --test customer-app/capp-dark.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { inventory, servedSources } from './capp-colour-scan.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = join(HERE, '..');
const CSS = readFileSync(join(HERE, 'capp.css'), 'utf8');

const FORCED = '.app.dark', ATTR = ':root[data-theme="dark"] .app', MEDIA = ':root:not([data-theme="light"]) .app';
// the rules of a stylesheet source → [{ selector, body } | { media, rules }] (comments stripped; strings are not expected in capp.css)
function rulesOf(src) {
  const t = src.replace(/\/\*[\s\S]*?\*\//g, ''); let i = 0;
  function list(end) {
    const out = [];
    while (i < t.length) {
      while (i < t.length && /\s/.test(t[i])) i++;
      if (i >= t.length || t[i] === '}') { i++; return out; }
      const open = t.indexOf('{', i); if (open < 0) { i = t.length; return out; }
      const head = t.slice(i, open).trim(); i = open + 1;
      // a GROUPING at-rule keeps its rules (and its head, for the ancestry — Codex dark r1 #6); @font-face / @keyframes are not theme rules
      if (/^@(media|supports|container|layer|document)\b/.test(head)) { out.push({ at: head.replace(/\s+/g, ' '), rules: list('}') }); continue; }
      if (head.startsWith('@')) { let d = 1; while (i < t.length && d) { d += (t[i] === '{') - (t[i] === '}'); i++; } continue; }
      const close = t.indexOf('}', i); out.push({ selector: head, body: t.slice(i, close).trim().replace(/;\s*$/, '') }); i = close + 1;
    }
    return out;
  }
  return list();
}
const split = (sel) => sel.split(',').map((x) => x.trim()).filter(Boolean);
// → { pairs: Map(suffix → { forced, attr, media }), stray: [selectors] } for one stylesheet's text
export function pairsOf(cssText) {
  const pairs = new Map(), stray = [];
  const put = (suffix, form, d, where) => { const e = pairs.get(suffix) || {}; if (e[form] !== undefined) stray.push(`${form} twice: ${suffix || '(the tokens)'}`); e[form] = d; e[`${form}At`] = where; pairs.set(suffix, e); };
  // the plan's EXACT placement (Codex dark r1 #6): the forced / attr forms at the top level; the media form inside exactly ONE at-rule,
  // `@media (prefers-color-scheme: dark)` — any other ancestry (an outer @media(min-width:…), an @supports, a nested group) is refused
  const AUTO = '@media (prefers-color-scheme: dark)';
  const visit = (rules, anc) => {
    for (const r of rules) {
      if (r.rules) { visit(r.rules, [...anc, r.at]); continue; }
      const d = r.body, where = anc.length ? anc.join(' > ') : 'the top level';
      for (const s of split(r.selector)) {
        if (s.startsWith(FORCED) && !/^\.app\.dark[\w-]/.test(s)) { if (anc.length) stray.push(`forced form inside ${where}: ${s}`); else put(s.slice(FORCED.length), 'forced', d, s); continue; }
        if (s.startsWith(ATTR)) { if (anc.length) stray.push(`attr form inside ${where}: ${s}`); else put(s.slice(ATTR.length), 'attr', d, s); continue; }
        if (s.startsWith(MEDIA)) { if (anc.length !== 1 || anc[0] !== AUTO) stray.push(`media form outside @media (prefers-color-scheme: dark) [it is in ${where}]: ${s}`); else put(s.slice(MEDIA.length), 'media', d, s); continue; }
        // a theme selector in any OTHER shape (a bare «.dark X» descendant) can never follow the OS — refused; the .btn2.dark button
        // variant and the review page's own chrome (.dark-sys, :root[data-theme] .dec) are not theme rules of the app
        if (/(^|\s)\.dark(\s|$|[.:#[])/.test(s) && !/\.btn2\.dark/.test(s)) stray.push(`a theme selector outside the three forms: ${s}`);
      }
    }
  };
  visit(rulesOf(cssText), []);
  return { pairs, stray };
}
function problems(cssText) {
  const { pairs, stray } = pairsOf(cssText), out = [...stray];
  for (const [suffix, e] of pairs) {
    const name = suffix || '(the tokens)';
    for (const f of ['forced', 'attr', 'media']) if (e[f] === undefined) out.push(`${name}: the ${f} form is missing`);
    if (e.forced !== undefined && e.attr !== undefined && e.forced !== e.attr) out.push(`${name}: the attr form's declarations differ from the forced form's`);
    if (e.forced !== undefined && e.media !== undefined && e.forced !== e.media) out.push(`${name}: the media form's declarations differ from the forced form's`);
  }
  return out;
}

test('capp-dark §2.1: every dark rule in capp.css exists in its THREE forms with byte-identical declarations; no orphan; media forms only in @media (prefers-color-scheme: dark)', () => {
  const { pairs } = pairsOf(CSS);
  assert.ok(pairs.size >= 5, `premise: the token block + the dark component rules are found (${[...pairs.keys()].join(' | ')})`);
  assert.ok(pairs.has('') && pairs.has(' .okbtn .fill') && pairs.has(' .map'), 'premise: the tokens, .okbtn .fill, the map');
  assert.deepEqual(problems(CSS), [], '🔴 DK-pair: every dark rule paired');
});
test('capp-dark §2.1 controls: the guard SEES drift (Codex r2: only the auto .okbtn .fill 55% → 72%), a missing form, a form moved out of its @media, a bare .dark rule', () => {
  const auto = CSS.replace(/(:root:not\(\[data-theme="light"\]\) \.app \.okbtn \.fill\{background:color-mix\(in srgb,var\(--acc\) )55%/, '$172%');
  assert.notEqual(auto, CSS, 'premise: the auto counterpart of .okbtn .fill exists');
  assert.ok(problems(auto).some((p) => /okbtn .fill: the media form's declarations differ/.test(p)), '🔴 control: the 55% → 72% drift is caught');
  const gone = CSS.replace(/@media \(prefers-color-scheme: dark\)\{:root:not\(\[data-theme="light"\]\) \.app \.map\{[^}]*\}\}/, '');
  assert.notEqual(gone, CSS); assert.ok(problems(gone).some((p) => / \.map: the media form is missing/.test(p)), '🔴 control: a deleted counterpart');
  const moved = CSS.replace(/@media \(prefers-color-scheme: dark\)\{(:root:not\(\[data-theme="light"\]\) \.app \.order-map\{[^}]*\})\}/, '$1');
  assert.notEqual(moved, CSS); assert.ok(problems(moved).some((p) => /media form outside @media/.test(p)), '🔴 control: a form moved out of its @media');
  assert.ok(problems(CSS + '\n.dark .newthing{color:#fff}').some((p) => /outside the three forms/.test(p)), '🔴 control: a bare .dark rule');
  // Codex dark r1 #6: the AUTO token block wrapped in an outer @media(min-width:2000px) — phones would stay light
  const wide = CSS.replace(/@media \(prefers-color-scheme: dark\)\{(:root:not\(\[data-theme="light"\]\) \.app\{[^}]*\})\}/, '@media(min-width:2000px){@media (prefers-color-scheme: dark){$1}}');
  assert.notEqual(wide, CSS, 'premise: the auto token block exists');
  assert.ok(problems(wide).some((p) => /media form outside @media \(prefers-color-scheme: dark\) \[it is in @media\(min-width:2000px\) > @media \(prefers-color-scheme: dark\)\]/.test(p)), '🔴 control: the outer media ancestry is SEEN');
  const sup = CSS.replace('.app.dark .okbtn .fill', '@supports (color:red){.app.dark .okbtn .fill{background:red}}\n.app.dark .okbtn .fill');
  assert.ok(problems(sup).some((p) => /forced form inside @supports/.test(p)), '🔴 control: a dark form inside @supports is SEEN (never skipped)');
});
test('capp-dark §2.2/§2.3: the canvas (--page-bg on html.capp-shell) and the theme-color metas equal the app\'s own backgrounds, light and dark; shell.html declares color-scheme', () => {
  const light = /\.app\{[^}]*--bg:(#[0-9A-Fa-f]{6})/.exec(CSS)[1], dark = /\.app\.dark,:root\[data-theme="dark"\] \.app\{[^}]*?--bg:(#[0-9A-Fa-f]{6})/.exec(CSS)[1];
  assert.equal(/:root\{--page-bg:(#[0-9A-Fa-f]{6})\}/.exec(CSS)[1], light, '🔴 --page-bg light = the app\'s --bg');
  assert.equal(/:root\[data-theme="dark"\]\{--page-bg:(#[0-9A-Fa-f]{6})\}/.exec(CSS)[1], dark, '🔴 --page-bg forced dark = the dark --bg');
  assert.equal(/@media \(prefers-color-scheme: dark\)\{:root:not\(\[data-theme="light"\]\)\{--page-bg:(#[0-9A-Fa-f]{6})\}\}/.exec(CSS)[1], dark, '🔴 --page-bg auto dark = the dark --bg');
  assert.match(CSS, /\.capp-shell,\.capp-shell body\{background:var\(--page-bg\)\}/);
  const shell = readFileSync(join(HERE, 'shell.html'), 'utf8');
  assert.match(shell, /<html lang="es-HN" class="capp-shell">/, 'the shell page opts in (markup only, no script)');
  assert.match(shell, /<meta name="color-scheme" content="light dark">/);
  assert.equal(/<meta name="theme-color" content="(#[0-9A-Fa-f]{6})" media="\(prefers-color-scheme: light\)">/.exec(shell)[1], light, '🔴 theme-color light');
  assert.equal(/<meta name="theme-color" content="(#[0-9A-Fa-f]{6})" media="\(prefers-color-scheme: dark\)">/.exec(shell)[1], dark, '🔴 theme-color dark');
  assert.ok(!/<script>/.test(shell), 'no inline script (the CSP is unchanged: script-src stays \'self\')');
});
test('capp-dark §3: the schematic maps (the checkout map\'s fallback, the order screen\'s map) carry NO hex literal — their colours are the --map-* tokens, which have dark values in the token blocks', () => {
  const require = createRequire(import.meta.url);
  const svgs = [require('./capp-ui.js').MAP_SVG, (/<svg class="mapsvg"[\s\S]*?<\/svg>/.exec(require('./capp-order.js').orderHtml({ order_id: 'X', mode: 'delivery', status: 'new', storeName: 'S', lines: [], total: 1, pay: 'cash', addr: 'a' }, { entry: 'app', now: 0 })) || [''])[0]];
  for (const svg of svgs) {
    assert.ok(svg.includes('var(--map-park)') && svg.includes('var(--map-road)'), 'premise: the tokens are used');
    assert.ok(!/#[0-9A-Fa-f]{3,8}\b/.test(svg), `🔴 DK-map: a hex literal in a schematic map: ${(/#[0-9A-Fa-f]{3,8}\b/.exec(svg) || [])[0]}`);
  }
  const { pairs } = pairsOf(CSS), tok = pairs.get('');
  for (const k of ['--map-road', '--map-minor', '--map-park', '--map-water']) assert.ok(new RegExp(`${k}:#`).test(tok.forced), `🔴 DK-map: ${k} has a dark value`);
});
// ── §2.5 CappTheme: the one theme source for the JS surfaces ──
function fakeWin(dark, attr = null) {
  const ls = new Set(), vis = new Set(), res = new Set(); let d = dark;
  const mq = { get matches() { return d; }, addEventListener: (t, f) => { if (t === 'change') ls.add(f); }, removeEventListener: (t, f) => ls.delete(f) };
  const doc = { visibilityState: 'visible', documentElement: { getAttribute: (k) => (k === 'data-theme' ? attr : null) }, addEventListener: (t, f) => { if (t === 'visibilitychange') vis.add(f); if (t === 'resume') res.add(f); }, removeEventListener: (t, f) => { vis.delete(f); res.delete(f); } };
  return { win: { matchMedia: () => mq, document: doc }, flip: (v) => { d = v; for (const f of [...ls]) f(); }, silentFlip: (v) => { d = v; }, wake: () => { for (const f of [...vis]) f(); }, resume: () => { for (const f of [...res]) f(); }, ls, vis, res };
}
test('CappTheme: the OS preference (fail-safe light), an explicit data-theme wins, change notifies ONCE per real change, a wake re-reads, unsubscribe detaches', () => {
  const require = createRequire(import.meta.url), T = require('./capp-theme.js');
  assert.equal(T.isDark(fakeWin(true).win), true); assert.equal(T.isDark(fakeWin(false).win), false);
  assert.equal(T.isDark(fakeWin(false, 'dark').win), true, 'a manual dark wins'); assert.equal(T.isDark(fakeWin(true, 'light').win), false, 'a manual light wins');
  assert.equal(T.isDark({ matchMedia: () => { throw new Error('x'); } }), false, '🔴 DK-theme: a throwing matchMedia ⇒ light'); assert.equal(T.isDark(null), false);
  const f = fakeWin(false), seen = [];
  const un = T.subscribe(f.win, (v) => seen.push(v));
  f.flip(true); f.flip(true); f.flip(false);
  assert.deepEqual(seen, [true, false], '🔴 DK-theme: one call per real change');
  f.silentFlip(true); f.wake(); assert.deepEqual(seen, [true, false, true], '🔴 DK-theme: a wake (the media event lost while backgrounded) re-reads');
  f.silentFlip(false); f.resume(); assert.deepEqual(seen, [true, false, true, false], '🔴 DK-theme: the NATIVE resume (no visibilitychange) re-reads (Codex dark r1 #2)');
  f.resume(); assert.equal(seen.length, 4, 'deduplicated: no call without a change');
  un(); assert.equal(f.ls.size + f.vis.size + f.res.size, 0, '🔴 DK-theme: unsubscribe detaches every listener (media, visibility, native resume)');
  assert.equal(T.mapStyles(fakeWin(true).win), T.MAP_DARK); assert.equal(T.mapStyles(fakeWin(false).win), null);
  assert.deepEqual([T.barStyle(fakeWin(true).win), T.barStyle(fakeWin(false).win)], ['DARK', 'LIGHT'], '🔴 DK-bar: Style.Dark (light icons) on dark, Style.Light on light');
});

// ── §5 the LITERAL-COLOUR guard: every colour literal outside the token blocks (capp.css rule by rule, every served module's SVG
// attributes / template styles / cssText / CSSOM strings) is listed in capp-colour-allowlist.json with its disposition. A new literal
// (a post-v6 rule that would not follow dark) ⇒ red; a stale entry ⇒ red. Dispositions per PLAN §5 + the advisor's 2026-11-01 rulings
// (v6-exact for the qty controls / store nav / map tag). v6-parity entries were checked once against the pinned
// customer-app-prototype-v6.html (not in this repo) on 2026-11-01. Update: node customer-app/capp-colour-scan.mjs --print, then review.
const ALLOW = JSON.parse(readFileSync(join(HERE, 'capp-colour-allowlist.json'), 'utf8'));
const DISPOSITIONS = new Set(['theme-pair', 'v6-parity', 'fixed', 'unused', 'ported', 'external']);
const missingFrom = (a, b) => a.filter((x) => !b.includes(x));

test('capp-dark §5: every colour literal in the served app is in the allowlist, with a disposition and its reason — and no stale entry', () => {
  const inv = inventory(), listed = Object.keys(ALLOW);
  assert.deepEqual(missingFrom(inv, listed), [], '🔴 DK-lit: a colour literal NOT in capp-colour-allowlist.json (a new rule that will not follow dark — use a token, or list it with its disposition)');
  assert.deepEqual(missingFrom(listed, inv), [], '🔴 DK-lit: a stale allowlist entry (its literal is gone — drop it)');
  for (const [site, e] of Object.entries(ALLOW)) {
    assert.ok(e && DISPOSITIONS.has(e.disposition), `🔴 DK-lit: ${site}: unknown disposition ${e && e.disposition}`);
    assert.ok(e && typeof e.why === 'string' && e.why.length >= 12, `🔴 DK-lit: ${site}: no reason`);
  }
});

test('capp-dark §5: each disposition holds — a theme-pair has both sides in all three forms, «ported» is a guarded byte copy, «unused» is never rendered', () => {
  const sites = Object.keys(ALLOW), css = sites.filter((k) => k.startsWith('css ')).map((k) => ({ k, sel: k.slice(4).split(' | ')[0], prop: k.split(' | ')[1].split(' ')[0] }));
  const darkSel = (sel) => [`${FORCED} ${sel},${ATTR} ${sel}`, `@media (prefers-color-scheme: dark) ${MEDIA} ${sel}`];
  for (const c of css.filter((x) => ALLOW[x.k].disposition === 'theme-pair')) {
    if (/^(\.app\.dark |@media )/.test(c.sel)) {
      const base = c.sel.startsWith('@media') ? c.sel.slice(`@media (prefers-color-scheme: dark) ${MEDIA} `.length) : c.sel.split(',')[0].slice(FORCED.length + 1);
      assert.ok(css.some((x) => x.sel === base && x.prop === c.prop && ALLOW[x.k].disposition === 'theme-pair'), `🔴 DK-lit: ${c.k}: a dark side with no light side`);
    } else for (const d of darkSel(c.sel)) assert.ok(css.some((x) => x.sel === d && x.prop === c.prop), `🔴 DK-lit: ${c.k}: its dark form «${d}» is missing`);
  }
  const guards = readFileSync(join(HERE, 'capp-guards.test.mjs'), 'utf8'), ported = ((guards.match(/const PORTED = \{([\s\S]*?)\};/) || [])[1] || '').match(/'[\w.-]+\.js'(?=:)/g) || [];
  assert.ok(ported.length >= 4, 'premise: the PORTED map read from capp-guards');
  for (const k of sites.filter((x) => ALLOW[x].disposition === 'ported')) assert.ok(ported.includes(`'${k.split(' ')[1]}'`), `🔴 DK-lit: ${k}: «ported» but not a PORTED byte copy`);
  const src = servedSources(), markup = Object.values(src.js).join('\n') + readFileSync(join(HERE, 'shell.html'), 'utf8');
  for (const c of css.filter((x) => ALLOW[x.k].disposition === 'unused')) {
    const cls = (c.sel.match(/\.([a-z][\w-]*)/g) || []).map((x) => x.slice(1)).filter((x) => x !== 'app' && x !== 'dark-sys')[0];
    assert.ok(cls, `premise: ${c.k} names a class`);
    assert.ok(!new RegExp(`class="[^"]*\\b${cls}\\b|classList\\.(add|toggle)\\('${cls}'|className = '[^']*\\b${cls}\\b`).test(markup), `🔴 DK-lit: ${c.k}: «unused» but .${cls} is rendered`);
  }
});

test('capp-dark §5 controls: the scan SEES a new rule, an SVG attribute, a template style, cssText after «:», a CSSOM rgb() — and ignores token blocks, comments, HTML entities', () => {
  const base = { css: '.app{--bg:#FFFFFF}\n.app.dark,:root[data-theme="dark"] .app{--bg:#0A0F1C}\n@media (prefers-color-scheme: dark){:root:not([data-theme="light"]) .app{--bg:#0A0F1C}}\n/* .x{color:#999} */\n', js: { 'a.js': "// fill=\"#888\"\nconst q = '&#039;';\n/* '#777' */\n" } };
  assert.deepEqual(inventory(base), [], '🔴 DK-lit control: token blocks (light + the three dark forms), comments and entities are not sites');
  const plus = { css: base.css + '.newx{color:#123456;box-shadow:0 1px 2px rgba(0,0,0,.2)}', js: { 'a.js': base.js['a.js'] + 'const svg = `<path fill="#ABCDEF"/>`; el.style.cssText = \'background:#abc;color:#111\'; s.color = \'rgb(1, 2, 3)\'; const h = `<b style="color:#C0FFEE">`;' } };
  assert.deepEqual(inventory(plus), ['css .newx | box-shadow rgba(0,0,0,.2)', 'css .newx | color #123456', 'js a.js @svg #111 ×1', 'js a.js @svg #ABCDEF ×1', 'js a.js @svg #C0FFEE ×1', 'js a.js @svg #abc ×1', 'js a.js @svg rgb(1,2,3) ×1'], '🔴 DK-lit control: every new literal is a site');
  // Codex dark r1 #5 — each verified bypass is now a site:
  const CSSX = (extra) => inventory({ css: base.css + extra, js: {} });
  assert.deepEqual(CSSX('.new{color:red;background:white}'), ['css .new | background white', 'css .new | color red'], '🔴 DK-lit: a NAMED colour is a literal');
  assert.deepEqual(CSSX('.app .new{--gap:1px;color:#123456;--ink2:#222}'), ['css .app .new | --ink2 #222', 'css .app .new | color #123456'], '🔴 DK-lit: a token-LOOKING rule is not a token home (only the six exact homes are)');
  assert.deepEqual(CSSX('.app{--x:1px;color:#123456}'), ['css .app | color #123456'], '🔴 DK-lit: inside a real home, only its custom properties are the theme');
  assert.deepEqual(CSSX('@supports (display:grid){.g{color:#123456}}'), ['css @supports (display:grid) .g | color #123456'], '🔴 DK-lit: literals inside @supports are scanned (never skipped)');
  assert.deepEqual(CSSX('.f{font-family:Red Hat Display;grid-area:white}'), [], 'a colour WORD outside a colour property is not a colour');
  // Codex dark r2 #5: any case, every colour function; color-mix() over tokens is not a literal
  assert.deepEqual(CSSX('.u{color:RGB(1,2,3);background:oklch(0.7 0.1 200);border-color:Lab(50% 40 59);outline-color:color(display-p3 1 0 0);fill:hwb(194 0% 0%);stroke:LCH(52 72 56);caret-color:oklab(0.6 0.1 0.1)}'),
    ['css .u | background oklch(0.70.1200)', 'css .u | border-color Lab(50%4059)', 'css .u | caret-color oklab(0.60.10.1)', 'css .u | color RGB(1,2,3)', 'css .u | fill hwb(1940%0%)', 'css .u | outline-color color(display-p3100)', 'css .u | stroke LCH(527256)'], '🔴 DK-lit: every colour function, any case');
  assert.deepEqual(CSSX('.m{background:color-mix(in srgb,var(--acc) 55%,var(--pill))}'), [], 'color-mix() over tokens is not a literal');
  const JSX = (src) => inventory({ css: base.css, js: { 'b.js': src } });
  assert.deepEqual(JSX('function chip() { return `<b style="background:white;color:black">x</b>`; }'), ['js b.js @chip black ×1', 'js b.js @chip white ×1'], '🔴 DK-lit: named colours inside a JS inline style string');
  assert.deepEqual(JSX("function paint(el) { el.style.color = 'white'; el.setAttribute('fill', 'none'); return '<path fill=\"red\"/>'; }"), ['js b.js @paint red ×1', 'js b.js @paint white ×1'], '🔴 DK-lit: a CSSOM assignment and an SVG attribute');
  assert.deepEqual(JSX('function pick(x) { return x.color(1) + o.rgb(2); }'), [], 'a JS METHOD named like a colour function is not a literal (a bare call is listed — the guard errs to listing, never to missing)');
  const SRV = servedSources(), home = SRV.js['capp-home.js'];
  const extraFn = home + '\nfunction promoBadge() { return `<b style="background:#FFFFFF">x</b>`; }\n';
  assert.ok(inventory({ css: SRV.css, js: { ...SRV.js, 'capp-home.js': extraFn } }).includes('js capp-home.js @promoBadge #FFFFFF ×1'), '🔴 DK-lit: another inline #FFFFFF in an exempted file is a NEW site (per-site, never file-wide)');
  const pal = home.replace("white: '#FFFFFF'", "white: '#FFFFFF', white2: '#FFFFFF'");
  assert.notEqual(pal, home, 'premise: the palette entry');
  assert.ok(inventory({ css: SRV.css, js: { ...SRV.js, 'capp-home.js': pal } }).includes('js capp-home.js @CUIS_PAL #FFFFFF ×2'), '🔴 DK-lit: one more occurrence at a listed site changes its count');
  const all = servedSources(), first = Object.keys(ALLOW).find((k) => k.startsWith('css .qty-add-btn | background'));
  assert.ok(first, 'premise: the qty-add-btn background is listed');
  const cut = { ...all, css: all.css.replace('.qty-add-btn{width:36px;height:36px;border-radius:50%;background:#fff;', '.qty-add-btn{width:36px;height:36px;border-radius:50%;background:var(--surf2);') };
  assert.ok(cut.css !== all.css && !inventory(cut).includes(first), '🔴 DK-lit control: a literal turned into a token leaves the inventory (its entry would be stale)');
});
// LOC-SAND (owner 2026-11-18, MOCKUP-capp-location-off-banner.html option A): «Ubicación desactivada» loses its amber fill for the
// approved sand caution (MOCKUP-pastel-chips, the portal's sand) — fill, text, icon and «Activar» take the sand pair, plus the sand
// hairline. ONE .locrow rule serves the checkout (capp-ui.js) AND Inicio (capp-home.js; owner: «apply it on Inicio too»). The --warn
// tokens are untouched here (their sweep is a later, separate mockup).
const declsOf = (body) => new Map(body.split(';').map((d) => d.trim()).filter(Boolean).map((d) => { const k = d.indexOf(':'); return [d.slice(0, k).trim(), d.slice(k + 1).trim()]; }));
test('LOC-SAND: the sand trio is a theme token (light + all three dark forms, the mockup\'s exact hexes); .locrow is sand with the hairline, layout unchanged; ONE rule for checkout + Inicio; --warn untouched', () => {
  const top = rulesOf(CSS).filter((r) => r.selector);
  const light = top.filter((r) => r.selector === '.app');
  assert.equal(light.length, 1, 'premise: one light token home (.app)');
  const L = declsOf(light[0].body);
  assert.deepEqual(['--sand', '--sand-bg', '--sand-line'].map((k) => L.get(k)), ['#7A4A24', '#F7EEE5', '#E6D2BE'], '🔴 LOC-SAND: the light sand trio');
  const dark = pairsOf(CSS).pairs.get('');
  for (const f of ['forced', 'attr', 'media']) {
    const D = declsOf(dark[f]);
    assert.deepEqual(['--sand', '--sand-bg', '--sand-line'].map((k) => D.get(k)), ['#E6BC93', '#2B2119', '#51402F'], `🔴 LOC-SAND: the dark sand trio (${f} form)`);
  }
  const loc = top.filter((r) => /locrow/.test(r.selector));
  assert.deepEqual(loc.map((r) => r.selector), ['.locrow', '.locrow svg.i', '.locrow button'], '🔴 LOC-SAND: ONE rule set — no screen-scoped .locrow override (checkout and Inicio look the same)');
  assert.deepEqual(Object.fromEntries(declsOf(loc[0].body)), { display: 'flex', 'align-items': 'center', gap: '10px', padding: '10px 14px', 'border-radius': '12px',
    background: 'var(--sand-bg)', color: 'var(--sand)', 'box-shadow': 'inset 0 0 0 1px var(--sand-line)', 'font-size': '13.5px', 'font-weight': '500' }, '🔴 LOC-SAND: the row is sand + the sand hairline; padding, radius and type unchanged');
  assert.deepEqual(Object.fromEntries(declsOf(loc[1].body)), { width: '18px', height: '18px' }, 'the icon is untouched (it takes the row\'s colour)');
  assert.deepEqual(Object.fromEntries(declsOf(loc[2].body)), { 'margin-left': 'auto', border: '0', background: 'transparent', color: 'var(--sand)', 'font-weight': '700', 'font-size': '13.5px',
    padding: '6px 0 6px 8px', 'text-decoration': 'underline', 'text-underline-offset': '3px' }, '🔴 LOC-SAND: «Activar» is sand, still the underlined text link');
  assert.deepEqual([L.get('--warn'), L.get('--warn-bg')], ['#8A5A00', '#FFF1D6'], 'the --warn tokens are untouched (their sweep comes later)');
  assert.deepEqual([declsOf(dark.forced).get('--warn'), declsOf(dark.forced).get('--warn-bg')], ['#F2BE4B', '#3A2B06'], 'dark --warn untouched');
});
// LATE-SAND (owner 2026-11-12 / 11-18: no amber or mustard, a caution is sand): the arrival late notice «Va un poco tarde» (frame 6)
// was drawn on --warn-bg (amber cream in light, mustard in dark). It takes the sand fill plus the sand hairline, like .locrow and
// .sandline; the text stays --ink and the box (radius, padding, type, margin) is unchanged, so nothing moves.
const lum = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
// Codex #893 P2: the walk RECURSES into grouping rules (@media / @supports / @container / @layer), so an override such as
// «@media (prefers-color-scheme: dark) { .app .late { background: var(--warn-bg) } }» is seen: every rule that names .late, at any depth.
// Codex #894: .late is matched as a CLASS TOKEN anywhere in a compound selector (div.late, .app div.late, .x.late), never as part of
// another name (.plate, .late-x, .slate). Attribute forms ([class~=late]) are out by ruling: capp has no [class…] selector at all.
const LATE_RE = /\.late(?![\w-])/;
const lateRules = (cssText) => { const out = []; const walk = (rules, anc) => { for (const r of rules) { if (r.rules) walk(r.rules, [...anc, r.at]); else if (LATE_RE.test(r.selector)) out.push({ selector: r.selector, body: r.body, where: anc.length ? anc.join(' > ') : 'the top level' }); } }; walk(rulesOf(cssText), []); return out; };
// the whole late-notice contract over ONE stylesheet text: the real sheet passes it, every control below must die in it
const lateCheck = (cssText) => {
  const late = lateRules(cssText);
  assert.deepEqual(late.map((r) => `${r.selector} @ ${r.where}`), ['.late @ the top level', '.late b @ the top level'], '🔴 LATE-SAND: ONE rule set, no screen-scoped or grouped override');
  assert.ok(late.every((r) => !/warn/.test(r.body)), '🔴 LATE-SAND: no --warn token on the late notice (amber / mustard)');
  assert.deepEqual(Object.fromEntries(declsOf(late[0].body)), { background: 'var(--sand-bg)', color: 'var(--ink)', 'box-shadow': 'inset 0 0 0 1px var(--sand-line)',
    'border-radius': '12px', padding: '10px 12px', 'font-size': '14px', 'margin-top': '12px' }, '🔴 LATE-SAND: sand fill + the sand hairline; text, radius, padding, type and margin unchanged');
  assert.deepEqual(Object.fromEntries(declsOf(late[1].body)), { 'font-weight': '600' }, '🔴 LATE-SAND: the bold lead is untouched');
};
test('LATE-SAND: the late notice is sand (fill + hairline), never --warn; ONE rule set at ANY depth and in any compound selector; the exact declarations; --ink on the sand fill is AA in light and in all three dark forms', () => {
  const top = rulesOf(CSS).filter((r) => r.selector);
  lateCheck(CSS);
  // negative controls: each one is the real sheet with ONE planted change, and each dies in lateCheck at its own assertion
  const ONE = /LATE-SAND: ONE rule set/, DECL = /LATE-SAND: sand fill \+ the sand hairline/;
  for (const group of ['@media (prefers-color-scheme: dark)', '@supports (display: grid)', '@container (min-width: 300px)', '@layer theme']) {
    const sheet = `${CSS}\n${group}{.app .late{background:var(--warn-bg)}}\n`;
    assert.throws(() => lateCheck(sheet), ONE, `🔴 LATE-SAND control: an override inside ${group} dies`);
    assert.deepEqual(lateRules(sheet).slice(2).map((r) => `${r.selector} @ ${r.where}`), [`.app .late @ ${group}`], `🔴 LATE-SAND control: the ${group} override is read with its ancestry`);
  }
  const nested = `${CSS}\n@supports (display: grid){@media (min-width: 1px){.late{background:var(--warn-bg)}}}\n`;
  assert.throws(() => lateCheck(nested), ONE, '🔴 LATE-SAND control: a NESTED group override dies');
  assert.equal(lateRules(nested)[2].where, '@supports (display: grid) > @media (min-width: 1px)', 'the nested ancestry');
  // Codex #894 (2): a compound selector is still the late notice
  for (const sel of ['div.late', '.app div.late', '.sheet.late', '.late:not(.x)', '.late>b']) {
    assert.throws(() => lateCheck(`${CSS}\n${sel}{background:var(--warn-bg) !important}\n`), ONE, `🔴 LATE-SAND control: «${sel}» at the top level dies`);
    assert.throws(() => lateCheck(`${CSS}\n@media (prefers-color-scheme: dark){${sel}{background:var(--warn-bg) !important}}\n`), ONE, `🔴 LATE-SAND control: «${sel}» inside @media dies`);
  }
  assert.equal(lateRules('.plate{x:y}.late-x{x:y}.slate .k{x:y}.late_x{x:y}.isolated{x:y}').length, 0, 'control: .plate / .late-x / .slate / .late_x are not the late notice');
  // Codex #894 (1): the declarations are exact — another fill and another box die even with no --warn and ONE rule
  const real = top.filter((r) => r.selector === '.late');
  assert.equal(real.length, 1, 'premise: the top-level .late rule');
  const src = `.late{${real[0].body}}`;
  assert.equal(CSS.split(src).length, 2, 'premise: the .late rule text occurs once in the sheet');
  assert.throws(() => lateCheck(CSS.replace(src, () => '.late{background:var(--acc);color:var(--ink);padding:99px}')), DECL, '🔴 LATE-SAND control: another fill with another padding dies');
  assert.throws(() => lateCheck(CSS.replace(src, () => src.replace('box-shadow:inset 0 0 0 1px var(--sand-line);', ''))), DECL, '🔴 LATE-SAND control: the hairline dropped dies');
  assert.throws(() => lateCheck(CSS.replace(src, () => src.replace('var(--sand-bg)', 'var(--warn-bg)'))), /LATE-SAND: no --warn token/, '🔴 LATE-SAND control: the amber fill back dies');
  assert.throws(() => lateCheck(CSS.replace('.late b{font-weight:600}', () => '.late b{font-weight:800}')), /LATE-SAND: the bold lead/, '🔴 LATE-SAND control: a heavier lead dies');
  const L = declsOf(top.filter((r) => r.selector === '.app')[0].body);
  assert.ok(ratio(L.get('--ink'), L.get('--sand-bg')) >= 4.5, '🔴 LATE-SAND: light --ink on --sand-bg is AA');
  const dark = pairsOf(CSS).pairs.get('');
  for (const f of ['forced', 'attr', 'media']) {
    const D = declsOf(dark[f]);
    assert.ok(ratio(D.get('--ink'), D.get('--sand-bg')) >= 4.5, `🔴 LATE-SAND: dark --ink on --sand-bg is AA (${f} form)`);
  }
});
