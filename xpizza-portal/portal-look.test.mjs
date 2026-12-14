// The portal's LOOK is the owner-approved LIGHT Bold Editorial (2026-10-05): light on EVERY device (no toggle), Archivo
// actually loaded for display type. Pins the three facts the live portal got wrong (it rendered black, in system type):
//   1. <html data-theme="light"> — exactly "light", never "dark", so neither the explicit dark block nor an OS dark-mode
//      preference can apply (the prefers-color-scheme block is guarded by :not([data-theme="light"]));
//   2. exactly ONE Google Fonts stylesheet, Archivo as the 600..800 weight range (covers the 750/800 in use), no Hanken;
//   3. the CSP already admits fonts.googleapis.com (style-src) and fonts.gstatic.com (font-src).
//
// Guarantee: no TRACKED static portal input changes without failing this test: the git-tracked file set of xpizza-portal
// and the bytes of every tracked non-JS file (HTML, CSS, Netlify config). Excluded: untracked deploy artifacts (anything
// in the folder at deploy time that git does not track), Netlify settings held outside the repo (site UI / environment),
// and external font responses.
// Out of scope: JS behaviour at runtime (CSSStyleSheet/insertRule, dynamically created links, style mutation, class/DOM
// placement, e.g. review.js:277), reviewed with the JS change; the Google Fonts stylesheet RESPONSE (its URL is pinned, its
// bytes are external); font files (none shipped today).
// The sweep, grammar and computed pairs are aids with no completeness claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
const html = read('./index.html');
const css = read('./styles.css');
const toml = read('./netlify.toml');

test('the page is LIGHT on every device: <html data-theme="light">, never "dark"', () => {
  const tag = html.match(/<html\b[^>]*>/);
  assert.ok(tag, 'an <html> tag');
  assert.match(tag[0], /\sdata-theme="light"/, 'data-theme is exactly "light"');
  assert.equal((tag[0].match(/data-theme=/g) || []).length, 1, 'one data-theme attribute');
  assert.ok(!/data-theme="dark"/.test(html), 'no data-theme="dark" anywhere in the page');
});

test('OS dark mode cannot override the explicit light attribute; the dark blocks are kept (unused)', () => {
  const media = css.match(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{\s*([^{]+)\{/);
  assert.ok(media, 'the prefers-color-scheme:dark block exists (kept for a future toggle)');
  assert.match(media[1], /:root:not\(\[data-theme="light"\]\)/, 'its selector is guarded by :not([data-theme="light"])');
  assert.ok(/:root\[data-theme="dark"\]\s*\{/.test(css), 'the explicit dark block is kept');
  assert.ok(/:root,\s*:root\[data-theme="light"\]\s*\{/.test(css), 'the light tokens apply to :root and [data-theme="light"]');
});

// PLAN-portal-fonts r1.1 §5 (moved pin) + PLAN-font-figtree-portal-r0 (owner 11-13: Figtree everywhere): the face is SELF-HOSTED
// (platform/fonts → portal-fonts.css), no Google stylesheet; the full font guards live in portal-fonts.test.mjs.
test('fonts: Figtree self-hosted (portal-fonts.css, the variable 300..900 range), no Google stylesheet; no Hanken anywhere', () => {
  assert.ok(!/fonts\.googleapis\.com|fonts\.gstatic\.com/.test(html), 'no Google font host in the shell');
  assert.ok(/<link rel="stylesheet" href="\.\/portal-fonts\.css">/.test(html), 'the self-hosted font css is linked');
  assert.match(read('./portal-fonts.css'), /font-family:'Figtree';font-style:normal;font-weight:300 900;/, 'the hosted face is the variable 300..900 range');
  assert.ok(!/Hanken/i.test(html) && !/Hanken/i.test(css), 'Hanken Grotesk is gone (nothing referenced it)');
  assert.match(css, /--body:'Figtree'/, 'the ONE stack leads with Figtree — the face now loaded');
  assert.match(css, /--disp:var\(--body\);/, 'the display token is the same family');
  assert.ok(!/Archivo|Söhne/.test(css), 'Archivo and the never-loaded Söhne are gone');
});

test('every rule that sets the display token (font-family:var(--disp)) declares a weight inside the hosted face\'s loaded range', () => {
  const [lo, hi] = (/font-family:'Figtree';font-style:normal;font-weight:(\d+) (\d+);/.exec(read('./portal-fonts.css')) || []).slice(1).map(Number);
  assert.ok(lo && hi, 'the hosted range was read from portal-fonts.css');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*font-family\s*:\s*var\(--disp\)[^{}]*)\}/g)];
  assert.ok(rules.length > 0, 'non-vacuity: --disp rules were found');
  for (const [, sel, body] of rules) {
    const w = [...body.matchAll(/font-weight\s*:\s*(\d+)/g)].map((m) => Number(m[1]));
    assert.equal(w.length, 1, `${sel.trim()}: declares exactly one font-weight (an inherited weight could fall outside the loaded range)`);
    assert.ok(w[0] >= lo && w[0] <= hi, `${sel.trim()}: weight ${w[0]} is inside the loaded ${lo}..${hi} range`);
  }
});

// ── WCAG AA (4.5:1) for the two text-on-soft pairs light mode exposed (codex REVISE on 0ae145f) ──
const lightBlock = css.match(/:root,\s*:root\[data-theme="light"\]\s*\{([^}]*)\}/)[1];
const token = (name) => { const m = lightBlock.match(new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`)); assert.ok(m, `light token --${name}`); return m[1]; };
const lum = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const ruleBody = (sel) => { const m = css.match(new RegExp(`${sel.replace(/\./g, '\\.')}\\{([^}]*)\\}`)); assert.ok(m, `rule ${sel}`); return m[1]; };
const varOf = (body, prop) => { const m = body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*var\\(--([a-z0-9-]+)\\)`)); assert.ok(m, `${prop} is a token`); return m[1]; };

const AA_PAIRS = [
  ['.pdelta.dn', 'the price-decrease %'], ['.err', 'the login error'],
  ['.tag.new', 'the NEW tag'], ['.dchip.add', 'the added diff chip'], ['.opill.ok', 'the paid order pill'], ['.bchip.add', 'the added bundle chip'],
  ['.del:hover', 'the delete hover'], ['.dchip.rem', 'the removed diff chip'], ['.model:hover', 'the modifier delete hover'],
  ['.opill.refund', 'the refund order pill'], ['.premove:hover', 'the remove hover'], ['.bchip.rem', 'the removed bundle chip'],
  ['.newtag', 'the add-product NUEVO tag'],
];
for (const [sel, label] of AA_PAIRS) {
  test(`AA: ${label} (${sel}) text clears 4.5:1 on its soft background in the light theme`, () => {
    const body = ruleBody(sel);
    const fg = token(varOf(body, 'color'));
    const bg = token(varOf(body, 'background'));
    const r = contrast(fg, bg);
    assert.ok(r >= 4.5, `${sel}: ${fg} on ${bg} = ${r.toFixed(2)}:1 (needs ≥ 4.5)`);
  });
}
// 1D add-product A — the new text whose background comes from ANOTHER rule: the drawer / modal / detail surface (--card),
// or the box it sits in (.unpub). Same light-theme tokens, same unrounded 4.5:1.
const CROSS_AA = [
  ['.unpub p', () => token(varOf(ruleBody('.unpub'), 'background')), 'the "Volver al menú publicado" message on its box'],
  ['.ferr', () => token('card'), 'the field error in the drawer'], ['.kdswarn', () => token('card'), 'the kitchen-sync warning on the receipt'],
  ['.bsec', () => token('card'), 'the section of a new product in the review'], ['.brules', () => token('card'), 'its inherited rules'],
  ['.fotosoon', () => token('card'), 'the photo placeholder copy'],
];
for (const [sel, bgOf, label] of CROSS_AA) {
  test(`AA: ${label} (${sel}) clears 4.5:1 in the light theme`, () => {
    const fg = token(varOf(ruleBody(sel), 'color'));
    const bg = bgOf();
    const r = contrast(fg, bg);
    assert.ok(r >= 4.5, `${sel}: ${fg} on ${bg} = ${r.toFixed(2)}:1 (needs ≥ 4.5)`);
  });
}
// ═══ SITE FREEZE (advisor FINAL ruling after codex r8) — freeze the hazard's WHOLE surface; parse nothing ════════════
// portal-site-freeze.golden.json pins (a) the exact SET of tracked files under xpizza-portal/ (`git ls-files`), so a new or
// removed file of ANY kind fails (_redirects, _headers, a second HTML entrypoint, extra.css, a new .js); and (b) SHA-256 +
// length of EVERY tracked non-JS file (anything not *.js / *.mjs: HTML, CSS, netlify.toml, *.json, *.md, …), excluding
// only the golden itself by exact path. JS file CONTENTS are excluded by design (reviewed with each JS change); their file
// SET is still frozen by (a). The colour-declaration list of styles.css is kept as a human-readable diff aid only.
// Write path: BOTH PORTAL_FREEZE_WRITE=1 AND the argv flag --write-golden (an inherited env var alone cannot write):
//   PORTAL_FREEZE_WRITE=1 node portal-look.test.mjs --write-golden
const FREEZE_PROPS = new Set(['color', 'background', 'background-color', 'border-color']);
const FREEZE_FILE = new URL('./portal-site-freeze.golden.json', import.meta.url);
const GOLDEN_NAME = 'portal-site-freeze.golden.json';
const SITE_MSG = 'static-site change: re-run the AA review (advisor + codex) and update the golden in the same commit';
const PORTAL_DIR = new URL('./', import.meta.url);
const isJs = (f) => /\.(js|mjs)$/.test(f);
const trackedFiles = () => execFileSync('git', ['ls-files', '-z', '--', '.'], { cwd: PORTAL_DIR, encoding: 'utf8' }).split('\0').filter(Boolean).sort();
const bytesInfo = (buf) => ({ sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf.length });
function siteSnapshot(files, read) {
  const frozen = {};
  for (const f of files) if (!isJs(f) && f !== GOLDEN_NAME) frozen[f] = bytesInfo(read(f));
  return { files: [...files].sort(), bytes: frozen };
}
// → [] when the file set + non-JS bytes equal the golden, else the reasons
function siteFreezeViolations(files, read, golden) {
  const out = [];
  const cur = siteSnapshot(files, read);
  const added = cur.files.filter((f) => !golden.files.includes(f)), removed = golden.files.filter((f) => !cur.files.includes(f));
  if (added.length || removed.length) out.push(`file set changed: +[${added.join(', ')}] -[${removed.join(', ')}]`);
  for (const f of new Set([...Object.keys(cur.bytes), ...Object.keys(golden.bytes)])) {
    const a = cur.bytes[f], b = golden.bytes[f];
    if (!a || !b) continue;   // a set change, reported above
    if (a.sha256 !== b.sha256 || a.bytes !== b.bytes) out.push(`${f} bytes changed: ${b.sha256.slice(0, 12)}…/${b.bytes} B → ${a.sha256.slice(0, 12)}…/${a.bytes} B`);
  }
  return out;
}
const readPortal = (f) => readFileSync(new URL(f, PORTAL_DIR));
function colourFreezeOf(cssText) {
  const text = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const decls = [];
  let tokens = null;
  const walk = (str, ctx) => {
    let i = 0;
    while (i < str.length) {
      const open = str.indexOf('{', i);
      if (open < 0) break;
      const prelude = str.slice(i, open).trim();
      let depth = 1, k = open + 1;
      while (k < str.length && depth) { if (str[k] === '{') depth += 1; else if (str[k] === '}') depth -= 1; k += 1; }
      const body = str.slice(open + 1, k - 1);
      if (prelude.startsWith('@')) {
        if (!(/^@media/.test(prelude) && /prefers-color-scheme\s*:\s*dark/.test(prelude))) walk(body, [...ctx, prelude.replace(/\s+/g, ' ')]);
      } else if (!ctx.length && normSel(prelude) === ':root,:root[data-theme="light"]') {
        tokens = Object.fromEntries(parseDecls(body).filter((d) => d.prop.startsWith('--')).map((d) => [d.prop, d.value]));
      } else if (!splitSelectors(prelude).every((x) => /^:root\[data-theme="dark"\]/.test(x.trim()))) {
        for (const d of parseDecls(body)) if (FREEZE_PROPS.has(d.prop)) decls.push([ctx.join(' '), prelude, d.prop, d.value]);
      }
      i = k;
    }
  };
  walk(text, []);
  return { tokens: tokens || {}, declarations: decls.map((x) => JSON.stringify(x)).sort().map((x) => JSON.parse(x)) };
}
function freezeDiff(cssText, golden) {
  const cur = colourFreezeOf(cssText);
  const count = (list) => { const m = new Map(); for (const x of list) { const k = JSON.stringify(x); m.set(k, (m.get(k) || 0) + 1); } return m; };
  const a = count(cur.declarations), b = count(golden.declarations);
  const added = [], removed = [];
  for (const [k, n] of a) for (let i = 0; i < n - (b.get(k) || 0); i += 1) added.push(k);
  for (const [k, n] of b) for (let i = 0; i < n - (a.get(k) || 0); i += 1) removed.push(k);
  const tokenChanges = [];
  for (const t of new Set([...Object.keys(cur.tokens), ...Object.keys(golden.tokens)])) if (cur.tokens[t] !== golden.tokens[t]) tokenChanges.push(`${t}: ${golden.tokens[t]} → ${cur.tokens[t]}`);
  return { added, removed, tokenChanges };
}
const FREEZE_MSG = 'colour change: re-run the AA review (advisor + codex) and update the golden in the same commit';

// DISCOVERING SWEEP (codex r2 S1) — every LIGHT-mode text-on-soft pairing in styles.css, found by parsing, not listed:
//   (a) a rule that sets BOTH a text color and a -soft background;
//   (b) a DESCENDANT rule (`A … B`) whose text sits on a -soft background INHERITED from an ancestor rule R whose last
//       compound contains A's classes (e.g. `.prow .arr` inside `.prow.big`) — using the most specific color override that
//       applies inside R (e.g. `.prow.big .arr`), and skipping a descendant that paints its own background;
//   (c) a -soft background rule with no color of its own: the SAME element's base color (a less specific rule on it), else
//       the inherited body ink.
// Both colors resolve through the light :root tokens; contrast is asserted UNROUNDED ≥ 4.5. Dark-scheme blocks are excluded.
function parseRules(src) {
  const text = src.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const walk = (str) => {
    let i = 0;
    while (i < str.length) {
      const open = str.indexOf('{', i);
      if (open < 0) break;
      const prelude = str.slice(i, open).trim();
      let depth = 1, k = open + 1;
      while (k < str.length && depth) { if (str[k] === '{') depth += 1; else if (str[k] === '}') depth -= 1; k += 1; }
      const body = str.slice(open + 1, k - 1);
      if (prelude.startsWith('@media')) { if (!/prefers-color-scheme\s*:\s*dark/.test(prelude)) walk(body); }
      else if (!prelude.startsWith('@')) out.push({ prelude, body });
      i = k;
    }
  };
  walk(text);
  return out;
}
const splitSelectors = (p) => { const r = []; let d = 0, cur = ''; for (const ch of p) { if (ch === '(') d += 1; if (ch === ')') d -= 1; if (ch === ',' && !d) { r.push(cur.trim()); cur = ''; } else cur += ch; } if (cur.trim()) r.push(cur.trim()); return r; };
const compounds = (sel) => sel.replace(/\s*[>+~]\s*/g, ' ').split(/\s+/).filter(Boolean);
const classesOf = (c) => new Set((c.replace(/::?[a-z-]+(\([^)]*\))?/g, '').match(/\.[A-Za-z0-9_-]+/g) || []).map((x) => x.slice(1)));
const subset = (a, b) => [...a].every((x) => b.has(x));
const pseudosOf = (c) => new Set(c.match(/::?[a-z-]+(\([^)]*\))?/g) || []);
const tagOf = (c) => { const m = c.match(/^[A-Za-z][A-Za-z0-9-]*|^\*/); return m ? m[0].toLowerCase() : ''; };
// ONE declaration normaliser for BOTH the grammar and the sweep (codex r5 e): property names LOWERCASED (so `COLOR:` is
// the same declaration everywhere), a CSS escape in a property name FLAGGED (the grammar refuses it), values
// whitespace-normalised with `var( --x )` → `var(--x)`.
const normDeclValue = (v) => v.trim().replace(/\s+/g, ' ').replace(/var\(\s*(--[A-Za-z0-9-]+)\s*\)/g, 'var($1)');
function parseDecls(body) {
  return body.split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
    const i = d.indexOf(':');
    if (i < 0) return null;
    const raw = d.slice(0, i).trim();
    return { raw, prop: raw.toLowerCase(), value: normDeclValue(d.slice(i + 1)), escaped: raw.includes('\\') };
  }).filter(Boolean);
}
// LAST declaration wins within a rule: the last declaration of the property decides (a non-var() value → no token)
const decl = (body, prop) => { const re = new RegExp(`^${prop}$`); let v = null; for (const d of parseDecls(body)) if (re.test(d.prop)) { const m = d.value.match(/^var\((--[a-z0-9-]+)\)$/); v = m ? m[1].slice(2) : null; } return v; };
const hasBg = (body) => parseDecls(body).some((d) => /^background(-color)?$/.test(d.prop));
// a background that PAINTS its own ground; transparent / none / inherit RETAIN the ancestor's (codex r4 #5, ruling A1)
const paintsOwnBg = (body) => { const bg = parseDecls(body).filter((d) => /^background(-color)?$/.test(d.prop)); if (!bg.length) return false; return !['transparent', 'none', 'inherit'].includes(bg[bg.length - 1].value.toLowerCase()); };

function discoverSoftPairs(cssText) {
  // the CASCADE within one selector: rules with the same selector merge, a later declaration wins per property
  const bySel = new Map();
  parseRules(cssText).forEach(({ prelude, body }, order) => {
    for (const sel of splitSelectors(prelude)) {
      if (/data-theme="dark"|:not\(\[data-theme="light"\]\)|^:root/.test(sel)) continue;
      const key = sel.replace(/\s+/g, ' ');
      const cs = compounds(key);
      const prev = bySel.get(key) || { sel: key, cs, last: classesOf(cs[cs.length - 1]), lastPseudo: pseudosOf(cs[cs.length - 1]), lastTag: tagOf(cs[cs.length - 1]), anc: cs.slice(0, -1).map(classesOf), color: null, bg: null, paintsBg: false, order };
      const c = decl(body, 'color'), b = decl(body, 'background(?:-color)?');
      bySel.set(key, { ...prev, color: c || prev.color, bg: hasBg(body) ? b : prev.bg, paintsBg: hasBg(body) ? paintsOwnBg(body) : prev.paintsBg, order });
    }
  });
  const entries = [...bySel.values()];
  const sameAnc = (x, y) => x.length === y.length && x.every((a, i) => a.size === y[i].size && subset(a, y[i]));
  const pairs = [];
  const soft = entries.filter((e) => e.bg && /-soft$/.test(e.bg));
  for (const R of soft) {
    if (R.color) pairs.push({ where: R.sel, fg: R.color, bg: R.bg, kind: 'same-rule' });                       // (a)
    else {
      // (c) a ground-only rule: its text color is first the SAME element's BASE declaration — a rule on the same element
      //     at equal-or-lower specificity (same ancestors, last compound's classes AND pseudo-classes ⊆ R's), e.g. `.dwf .delx`
      //     beneath `.dwf .delx:hover` — the most specific (then latest) one; only when none exists, the inherited body ink
      // the SAME element: B names ≥ 1 of R's classes (a bare type selector like `a` is NOT the same element) and no
      // conflicting element type
      const base = entries.filter((B) => B !== R && B.color && B.last.size > 0 && (B.lastTag === '' || B.lastTag === R.lastTag) && sameAnc(B.anc, R.anc) && subset(B.last, R.last) && subset(B.lastPseudo, R.lastPseudo))
        .sort((x, y) => ((x.last.size + x.lastPseudo.size) - (y.last.size + y.lastPseudo.size)) || (x.order - y.order));
      if (base.length) pairs.push({ where: `${R.sel} (base color from ${base[base.length - 1].sel})`, fg: base[base.length - 1].color, bg: R.bg, kind: 'base-color' });
      else pairs.push({ where: `${R.sel} (inherited body text)`, fg: 'ink', bg: R.bg, kind: 'inherited-ink' });
    }
    // (a') SAME-ELEMENT refinements: a more specific selector on the same element (same ancestors, last compound ⊇ R's)
    //      that sets a color but not its own background renders that color on R's soft ground (e.g. `.tag.x{color}`)
    for (const D of entries) {
      // D must be AT LEAST as specific as R on that element — classes AND pseudo-classes (`.del` does not refine `.del:hover`)
      if (D === R || !D.color || D.paintsBg || !R.last.size || !(R.lastTag === '' || D.lastTag === R.lastTag) || !sameAnc(D.anc, R.anc) || !subset(R.last, D.last) || !subset(R.lastPseudo, D.lastPseudo)) continue;
      if (D.last.size === R.last.size && D.lastPseudo.size === R.lastPseudo.size && D.order < R.order) continue;   // equal specificity: the later rule wins
      pairs.push({ where: `${R.sel} refined by ${D.sel}`, fg: D.color, bg: R.bg, kind: 'refinement' });
    }
    const RC = R.last;
    // (b) descendants: group candidate rules by their target (last compound), keep those whose ancestor classes ⊆ R's
    const targets = new Map();
    for (const D of entries) {
      // a TYPE-only last compound (`.zz b`) is a descendant too (codex r5 d: the type-only exemption from crossings rests on this)
      if (!D.anc.length || (!D.last.size && !D.lastTag)) continue;
      const a = D.anc[D.anc.length - 1];
      if (!a.size || !subset(a, RC)) continue;
      const key = D.last.size ? [...D.last].sort().join('.') : `<${D.lastTag}>`;
      if (!targets.has(key)) targets.set(key, []);
      targets.get(key).push({ D, spec: a.size });
    }
    for (const [key, list] of targets) {
      if (list.some(({ D }) => D.paintsBg)) continue;                                // the descendant paints its own ground
      const withColor = list.filter(({ D }) => D.color).sort((x, y) => (x.spec - y.spec) || (x.D.order - y.D.order));
      if (!withColor.length) continue;
      const eff = withColor[withColor.length - 1].D;                                 // the most specific (then latest) override
      pairs.push({ where: `${R.sel} → .${key} (via ${eff.sel})`, fg: eff.color, bg: R.bg, kind: 'descendant' });
    }
  }
  return pairs;
}
const allTokens = Object.fromEntries([...lightBlock.matchAll(/--([a-z0-9-]+):\s*(#[0-9A-Fa-f]{6})/g)].map((m) => [m[1], m[2]]));

// FAIL-CLOSED GUARD (advisor ruling, codex r3 — option A): the sweep does NOT model the full cascade, so every construct
// that could change a light-mode text-on-soft decision and that it does not model is REFUSED, by rule. Scoped to what
// can matter: color / background / background-color declarations, the rules that set them, and at-rules.
const TEXT_GROUND = new Set(['color', 'background', 'background-color']);
function cssRefusals(cssText) {
  const text = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const declsOf = (body) => body.split(';').map((d) => d.trim()).filter(Boolean).map((d) => { const i = d.indexOf(':'); return i < 0 ? null : { prop: d.slice(0, i).trim().toLowerCase(), value: d.slice(i + 1).trim() }; }).filter(Boolean);
  const checkRule = (prelude, body) => {
    const ds = declsOf(body);
    const tg = ds.filter((d) => TEXT_GROUND.has(d.prop));
    for (const d of tg) {
      if (/!\s*important/i.test(d.value)) out.push(`${prelude} — !important on ${d.prop}`);
      if (/var\(\s*--[A-Za-z0-9-]+\s*,/.test(d.value)) out.push(`${prelude} — var() with a fallback in ${d.prop}`);
    }
    for (const p of TEXT_GROUND) if (ds.filter((d) => d.prop === p).length > 1) out.push(`${prelude} — ${p} declared twice`);
    if (ds.some((d) => d.prop === 'background') && ds.some((d) => d.prop === 'background-color')) out.push(`${prelude} — background AND background-color`);
    if (tg.length && /:(is|where|not|has)\(/.test(prelude)) out.push(`${prelude} — a functional pseudo-class in a rule that sets color/background`);
  };
  const walk = (str) => {
    let i = 0;
    while (i < str.length) {
      const semi = str.indexOf(';', i), open = str.indexOf('{', i);
      // a block-less at-rule (@import, @charset, @layer x;) ends at ';' before any '{'
      if (semi >= 0 && (open < 0 || semi < open) && /^\s*@/.test(str.slice(i, semi))) { out.push(`${str.slice(i, semi).trim()} — at-rule not modelled`); i = semi + 1; continue; }
      if (open < 0) break;
      const prelude = str.slice(i, open).trim();
      let depth = 1, k = open + 1;
      while (k < str.length && depth) { if (str[k] === '{') depth += 1; else if (str[k] === '}') depth -= 1; k += 1; }
      const body = str.slice(open + 1, k - 1);
      if (prelude.startsWith('@media')) { if (!/prefers-color-scheme\s*:\s*dark/.test(prelude)) walk(body); }
      else if (prelude.startsWith('@keyframes')) { if (/(?:^|[;{\s])(color|background(?:-color)?)\s*:/.test(body)) out.push(`${prelude} — a @keyframes that sets color/background`); }
      else if (prelude.startsWith('@')) out.push(`${prelude} — at-rule not modelled`);
      else for (const sel of splitSelectors(prelude)) { if (!/data-theme="dark"|:not\(\[data-theme="light"\]\)|^:root/.test(sel)) { checkRule(sel, body); } }
      i = k;
    }
  };
  walk(text);
  return [...new Set(out)];
}

// ALLOWLIST GRAMMAR (advisor ruling, codex r4 — a denylist always leaks). In light-mode-applicable CSS every declaration
// that can affect a text-on-soft decision must take the ONE modelled form, else the test fails naming the rule:
//   R1 color / background / background-color = exactly var(--token) (whitespace-normalised; the token defined in the light
//      :root block) or transparent / inherit / currentColor (+ background:none ≡ transparent, ruling A1) — or a PINNED literal;
//   R2 custom properties (--x:) only inside the exact theme-token blocks;
//   R3 inside @media(prefers-color-scheme:dark) only the guarded theme block (+ the PINNED display-only icon rules);
//   R4 a selector beginning with :root only as an exact theme block (+ the PINNED icon rules).
// PINS (rulings B2, C2) — today's working declarations, each pinned EXACTLY; a new literal or a changed pin fails.
const PINNED_LITERALS = [
  ['.thumb .cam', 'background', 'rgba(0,0,0,.5)'], ['.thumb .cam', 'color', '#fff'],
  ['.uphoto .uprm', 'background', 'rgba(0,0,0,.6)'], ['.uphoto .uprm', 'color', '#fff'],
  ['.oav', 'color', '#fff'],   // ['.sealbadge', 'color', '#1c1608'] retired 11-13: the seal is sand + an INK badge (var(--ink) / var(--card)), owner-approved pastel chips
  ['.tog i', 'background', '#fff'], ['.motog i', 'background', '#fff'],
  ['.scrim', 'background', 'rgba(8,7,6,.6)'], ['.dscrim', 'background', 'rgba(8,7,6,.5)'],
  // DISH PHOTOS B (MOCKUP-portal-dish-photo.html, owner-approved): the upload veil + bar OVER a photo (same family as the
  // .uphoto .uprm pins: dark in both themes, because the ground is the picture), the crop grid, and the order page's OWN
  // card + shades in the P3 preview («Así se ve en la página de pedidos» — the customer's tokens, not the portal theme)
  ['.phov', 'background', 'rgba(10,10,11,.62)'], ['.phov', 'color', '#fff'],
  ['.phbar', 'background', 'rgba(255,255,255,.3)'], ['.phbar i', 'background', '#fff'],
  ['.phgrid', 'background', 'linear-gradient(to right,transparent calc(33.33% - .5px),rgba(255,255,255,.35) calc(33.33% - .5px),rgba(255,255,255,.35) calc(33.33% + .5px),transparent calc(33.33% + .5px)),linear-gradient(to right,transparent calc(66.66% - .5px),rgba(255,255,255,.35) calc(66.66% - .5px),rgba(255,255,255,.35) calc(66.66% + .5px),transparent calc(66.66% + .5px)),linear-gradient(to bottom,transparent calc(33.33% - .5px),rgba(255,255,255,.35) calc(33.33% - .5px),rgba(255,255,255,.35) calc(33.33% + .5px),transparent calc(33.33% + .5px)),linear-gradient(to bottom,transparent calc(66.66% - .5px),rgba(255,255,255,.35) calc(66.66% - .5px),rgba(255,255,255,.35) calc(66.66% + .5px),transparent calc(66.66% + .5px))'],
  ['.phocard', 'background', '#fff'], ['.phocard', 'color', '#1E1B18'], ['.phodesc', 'color', '#5A4F47'], ['.phoprice', 'color', '#7A5A08'],
  ['.phshc', 'background', 'linear-gradient(to bottom,transparent 40%,rgba(0,0,0,.35) 100%)'],
  ['.phshh', 'background', 'linear-gradient(to bottom,transparent 50%,rgba(0,0,0,.25) 100%)'],
  // UNSAVED EDITS (MOCKUP-portal-item-edit-unsaved.html, owner-approved 2026-11-11): the confirm's scrim over the DRAWER only
  // (the .phov family: a dark veil in both themes)
  ['.mk-cfscrim', 'background', 'rgba(10,10,11,.34)'],
  // «Disputas» (PAY-MK-7 v4 8mjfawbu, owner-approved 12-05): the restaurant photo's placeholder tile, the drawing's soft gradient of three tokens
  ['.ds .ds-thumb', 'background', 'linear-gradient(145deg,var(--card-2) 0%,var(--board-2) 55%,var(--card) 100%)'],
  ['.mk5b-scrim', 'background', 'rgba(8,7,6,.5)'], ['.mk5r-scrim', 'background', 'rgba(8,7,6,.6)'],   // Ofertas O2: the builder + review backdrops, MOCKUP-portal-marketing v5 .scrim.bld / .scrim (owner-approved 11-14)
  ['.teamv .tp-scrim', 'background', 'rgba(8,7,6,.38)'],   // D1 person sheet backdrop, MOCKUP-portal-equipo-phone .drsc (owner-approved 11-14)
];
const PINNED_ICON_RULES = {
  top: [':root[data-theme="dark"] .tbtn .moon,:root[data-theme="dark"] .miconbtn .moon', ':root[data-theme="dark"] .tbtn .sun,:root[data-theme="dark"] .miconbtn .sun'],
  darkMedia: [':root:not([data-theme="light"]) .tbtn .moon,:root:not([data-theme="light"]) .miconbtn .moon', ':root:not([data-theme="light"]) .tbtn .sun,:root:not([data-theme="light"]) .miconbtn .sun'],
};
const THEME_LIGHT = ':root,:root[data-theme="light"]', THEME_DARK = ':root[data-theme="dark"]', THEME_DARK_MEDIA = ':root:not([data-theme="light"])';
const normSel = (p) => p.replace(/\s+/g, ' ').replace(/\s*,\s*/g, ',').trim();
const normVal = (v) => v.trim().replace(/\s+/g, ' ').replace(/var\(\s*(--[A-Za-z0-9-]+)\s*\)/g, 'var($1)');
const LIGHT_TOKENS = new Set([...lightBlock.matchAll(/--([a-z0-9-]+)\s*:/g)].map((m) => m[1]));
// ── codex r5 (advisor ruling): REFUSAL BY CONSTRUCTION, no new modelling ────────────────────────────────────────────
//   (a) `color` never `transparent`; `inherit` / `currentColor` on color only as the 4 PINNED sites. `background`:
//       transparent / inherit / none modelled; `currentColor` refused.
//   (b) nested CSS — `&`, or a rule / at-rule INSIDE a rule body — refused.
//   (c) exactly ONE light :root block, ONE `:root[data-theme="dark"]`, ONE guarded dark-media block; a token declared once
//       per block.
//   (d) a rule that sets color/background must be one the sweep fully resolves: a single compound, or a plain descendant
//       chain with NO CROSSING. Pseudo-elements, attribute selectors and child/sibling combinators are refused, as is any
//       crossing — except the 21 EXACT pins below (selector + its color/background declarations; a crossing pin also
//       freezes its PARTNER set, so a new partner fails).
//       CROSSING (C2) = two rules whose LAST compounds share a CLASS (incl. state classes like `.on`), under ancestor
//       chains that DIFFER and are not refinements of each other (`.prow` vs `.prow.big` is the refinement the sweep
//       resolves), and BOTH set color or background. TYPE-only overlap (`.x b` vs `.y b`) is NOT a crossing: a type-only
//       rule on a soft ground is covered by the sweep's ANCESTOR-GROUND resolution — see the fixture
//       'type-only descendant on a soft ancestor fails via the sweep'.
//   (e) ONE declaration normaliser (parseDecls: lowercased property names) feeds BOTH the grammar and the sweep; a CSS
//       escape in a property name is refused.
const A1_INHERIT_PINS = ['.railitem', '.mgmain', '.mtop .mswitch', '.switchmenu-item'];   // color:inherit, ruling a1
// 7 pseudo-element rules (6 selectors; ::selection appears twice) + 4 attribute/child sites — exact color/background
const PINNED_COMPLEX = {
  '::selection': ['background:var(--tint2)', 'background:var(--tint2);color:var(--ink)'],   // two rules (:58, :396)
  '.tab.on::after': ['background:var(--green)'],
  '.search input::placeholder': ['color:var(--mute2)'],
  // ENVÍO: the restaurant picker's «Buscar restaurante o sucursal» — the same placeholder ink as the menu search above
  '.envio .psearch input::placeholder': ['color:var(--mute2)'],
  '::-webkit-scrollbar-thumb': ['background:var(--line)'],
  '::-webkit-scrollbar-thumb:hover': ['background:var(--mute2)'],
  '::-webkit-scrollbar-track': ['background:transparent'],
  // owner 11-23 (Codex #281): the team sheet's NATIVE modal <dialog> keeps today's own scrim; its UA backdrop is cleared, nothing more
  '.teamv .tp-dlg::backdrop': ['background:transparent'],
  '.fld>label': ['color:var(--mute2)'],
  '.fld input[type=text]': ['background:var(--board-2);color:var(--ink)'],
  '.hours input[type=time]': ['background:var(--board-2);color:var(--ink)'],
  '.btn.accent[data-busy] .spin': ['color:var(--card)'],
  '.mk-dirty::before': ['background:var(--accent)'],   // UNSAVED EDITS: the mark's dot — the bar's own .rb-dot token
};
// the 10 C2 crossings — exact color/background declarations AND the frozen partner set
const PINNED_CROSSINGS = {
  '.switch .chev': { tg: 'color:var(--mute2)', partners: ['.mtop .mswitch .chev'] },
  '.mtop .mswitch .chev': { tg: 'color:var(--mute2)', partners: ['.switch .chev'] },
  '.railitem.on .rcount': { tg: 'color:var(--accent);background:var(--tint2)', partners: ['.rcount'] },
  '.fiscal .ack': { tg: 'background:transparent', partners: ['.ack'] },
  '.fiscal .ackt': { tg: 'color:var(--on-dark)', partners: ['.ackt'] },
  '.gtype button.on': { tg: 'background:var(--accent);color:var(--accent-ink)', partners: ['.daychip.on', '.mnav .mn.on', '.nav.on', '.railitem.on', '.switchmenu-item.on', '.tab.on', '.tab.on::after', '.tslot.on'] },
  '.mnav .mn.on': { tg: 'background:var(--tint2);color:var(--accent)', partners: ['.daychip.on', '.gtype button.on', '.nav.on', '.railitem.on', '.switchmenu-item.on', '.tab.on', '.tab.on::after', '.tslot.on'] },
  '.modgrp.open .mgchev': { tg: 'color:var(--ink)', partners: ['.mgchev', '.mgchev:hover'] },
  '.prow .was': { tg: 'color:var(--mute)', partners: ['.sealbody .seachg .sv .was'] },
  '.sealbody .seachg .sv .was': { tg: 'color:var(--mute)', partners: ['.prow .was'] },
};
// the two crossing pins that legitimately sit INSIDE a soft-ground container: proven PRESENT (not absent) as the sweep's
// computed pair, where-string + both tokens frozen, and ≥ 4.5 (advisor ruling)
const SOFT_PRESENT_PINS = [
  { where: '.fiscal → .ackt (via .fiscal .ackt)', fg: 'on-dark', bg: 'sand-soft' },   // gold-soft → sand-soft (pastel chips 11-13)
  { where: '.prow.big → .was (via .prow .was)', fg: 'mute', bg: 'sand-soft' },   // amber-soft → sand-soft (pastel chips 11-13)
];

const tgOf = (decls) => decls.filter((d) => TEXT_GROUND.has(d.prop)).map((d) => `${d.prop}:${d.value}`).join(';');
const isComplexSel = (sel) => /::|\[|[>+~]/.test(sel);
const ancOf = (sel) => compounds(sel.replace(/\s*[>+~]\s*/g, ' ')).slice(0, -1).map((c) => [...classesOf(c), tagOf(c)].filter(Boolean).sort().join('.'));
const lastClassesOf = (sel) => { const cs = compounds(sel.replace(/\s*[>+~]\s*/g, ' ')); return classesOf(cs[cs.length - 1]); };
const refinesAnc = (x, y) => x.length === y.length && x.every((a, i) => { const A = new Set(a.split('.').filter(Boolean)), B = new Set(y[i].split('.').filter(Boolean)); return subset(A, B) || subset(B, A); });

// every LIGHT-applicable non-theme rule, one record per selector
function lightRecords(cssText) {
  const text = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const recs = [], theme = { light: [], dark: [], darkMedia: [] }, structural = [];
  const walk = (str, ctx) => {
    let i = 0;
    while (i < str.length) {
      const open = str.indexOf('{', i);
      if (open < 0) break;
      const prelude = str.slice(i, open).trim();
      let depth = 1, k = open + 1;
      while (k < str.length && depth) { if (str[k] === '{') depth += 1; else if (str[k] === '}') depth -= 1; k += 1; }
      const body = str.slice(open + 1, k - 1);
      const sel = normSel(prelude);
      if (prelude.startsWith('@media')) {
        if (/prefers-color-scheme\s*:\s*dark/.test(prelude)) { if (ctx === 'dark') structural.push(`${prelude} — nested dark-scheme @media`); else walk(body, 'dark'); }
        else walk(body, ctx === 'dark' ? 'dark' : 'light');
      } else if (prelude.startsWith('@')) { if (ctx === 'dark') structural.push(`${prelude} — R3 an at-rule inside the dark-scheme @media`); }
      else {
        if (/[{}]/.test(body) || /&/.test(prelude) || /&/.test(body)) structural.push(`${sel} — (b) nested CSS (\`&\` or a rule inside a rule body)`);
        const decls = parseDecls(body);
        if (ctx === 'dark') {
          if (sel === THEME_DARK_MEDIA) theme.darkMedia.push(decls);
          else if (PINNED_ICON_RULES.darkMedia.includes(sel)) { if (decls.some((d) => d.prop !== 'display')) structural.push(`${sel} — a pinned icon rule may declare ONLY display`); }
          else structural.push(`${sel} — R3 a non-theme rule inside @media(prefers-color-scheme:dark) applies on OS-dark devices in light mode`);
        } else if (sel === THEME_LIGHT) theme.light.push(decls);
        else if (sel === THEME_DARK) theme.dark.push(decls);
        else if (PINNED_ICON_RULES.top.includes(sel)) { if (decls.some((d) => d.prop !== 'display')) structural.push(`${sel} — a pinned icon rule may declare ONLY display`); }
        else if (splitSelectors(prelude).some((x) => /^:root\b/.test(x.trim()))) structural.push(`${sel} — R4 a :root selector that is not an exact theme block`);
        else for (const one of splitSelectors(prelude)) { const os = normSel(one); recs.push({ sel: os, decls, tg: tgOf(decls), hasTG: decls.some((d) => TEXT_GROUND.has(d.prop)), complex: isComplexSel(os), multi: compounds(os.replace(/\s*[>+~]\s*/g, ' ')).length > 1, last: lastClassesOf(os), anc: ancOf(os) }); }
      }
      i = k;
    }
  };
  walk(text, 'light');
  return { recs, theme, structural };
}
// C2 partners of a record: other color/background-setting records whose LAST compound shares a class, under a different
// ancestor chain that is not a refinement of this one
function crossingPartners(r, recs) {
  return [...new Set(recs.filter((t) => t !== r && t.hasTG && [...t.last].some((c) => r.last.has(c))
    && t.anc.join(' ') !== r.anc.join(' ') && !refinesAnc(t.anc, r.anc)).map((t) => t.sel))].sort();
}

function grammarViolations(cssText) {
  const { recs, theme, structural } = lightRecords(cssText);
  const out = [...structural];
  const pinSeen = new Set();
  // (c) theme blocks
  for (const [name, blocks] of [['light :root', theme.light], [':root[data-theme="dark"]', theme.dark], ['guarded dark-media :root', theme.darkMedia]]) {
    if (blocks.length !== 1) out.push(`(c) exactly ONE ${name} theme block is allowed (found ${blocks.length})`);
    for (const decls of blocks) { const seen = new Set(); for (const d of decls) { if (!d.prop.startsWith('--')) continue; if (seen.has(d.prop)) out.push(`(c) ${name}: token ${d.prop} declared twice`); seen.add(d.prop); } }
  }
  for (const r of recs) {
    // (e) + R1/R2/(a) per declaration
    for (const d of r.decls) {
      if (d.escaped) { out.push(`${r.sel} — (e) a CSS escape in the property name ${d.raw}`); continue; }
      if (d.prop.startsWith('--')) { out.push(`${r.sel} — R2 custom property ${d.prop} outside the theme-token blocks`); continue; }
      if (!TEXT_GROUND.has(d.prop)) continue;
      const v = d.value;
      const m = v.match(/^var\((--[a-z0-9-]+)\)$/);
      if (m && LIGHT_TOKENS.has(m[1].slice(2))) continue;
      const lv = v.toLowerCase();
      if (d.prop === 'color') {
        if ((lv === 'inherit') && A1_INHERIT_PINS.includes(r.sel)) { pinSeen.add(`a1|${r.sel}`); continue; }
        if (['transparent', 'inherit', 'currentcolor'].includes(lv)) { out.push(`${r.sel} — (a) color:${v} is refused (transparent never; inherit/currentColor only at the 4 pinned sites)`); continue; }
      } else {
        if (['transparent', 'inherit'].includes(lv) || (d.prop === 'background' && lv === 'none')) continue;
        if (lv === 'currentcolor') { out.push(`${r.sel} — (a) ${d.prop}:currentColor is refused (unmodelled)`); continue; }
      }
      const pin = PINNED_LITERALS.find(([ps, pp, pv]) => ps === r.sel && pp === d.prop && pv === v);
      if (pin) { pinSeen.add(pin.join('|')); continue; }
      out.push(`${r.sel} — R1 ${d.prop}:${v} is not the modelled form nor a pinned literal`);
    }
    if (!r.hasTG) continue;
    // (d) structure of a color/background-setting selector
    if (r.complex) {
      const allowed = PINNED_COMPLEX[r.sel];
      if (allowed && allowed.includes(r.tg)) { pinSeen.add(`complex|${r.sel}|${r.tg}`); continue; }
      out.push(`${r.sel} — (d) a pseudo-element / attribute / child-or-sibling selector that sets color/background (${r.tg}) is not a pinned site`);
      continue;
    }
    if (!r.multi) continue;
    const partners = crossingPartners(r, recs);
    if (!partners.length) continue;
    const pin = PINNED_CROSSINGS[r.sel];
    if (pin && pin.tg === r.tg && JSON.stringify(pin.partners) === JSON.stringify(partners)) { pinSeen.add(`cross|${r.sel}`); continue; }
    out.push(`${r.sel} — (d) a CROSSING (shares a last-compound class with ${partners.join(', ')} under a different ancestor chain) that is not the pinned one${pin ? ` (pinned: ${pin.tg} × ${pin.partners.join(', ')})` : ''}`);
  }
  return { violations: [...new Set(out)], pinSeen };
}

test('SITE FREEZE: the tracked file set of xpizza-portal and the bytes of every non-JS file equal the frozen golden', () => {
  const files = trackedFiles();
  if (process.env.PORTAL_FREEZE_WRITE === '1' && process.argv.includes('--write-golden')) {
    writeFileSync(FREEZE_FILE, `${JSON.stringify({ ...siteSnapshot(files, readPortal), diff_aid: colourFreezeOf(css) }, null, 1)}\n`);
    return;
  }
  const golden = JSON.parse(readFileSync(FREEZE_FILE, 'utf8'));
  assert.ok(golden.files.includes('index.html') && golden.files.includes('styles.css') && golden.files.includes('netlify.toml') && Object.keys(golden.bytes).length >= 5, 'non-vacuity: the golden freezes the real site');
  const v = siteFreezeViolations(files, readPortal, golden);
  if (v.length) {
    const d = freezeDiff(css, golden.diff_aid);   // a human-readable aid ONLY
    assert.fail(`🔴 ${SITE_MSG}\n  ${v.join('\n  ')}\n  (diff aid — styles.css colour declarations added: ${d.added.length}, removed: ${d.removed.length}, token changes: ${d.tokenChanges.join(', ') || 'none'})\n  ${[...d.added.map((x) => `+ ${x}`), ...d.removed.map((x) => `- ${x}`)].slice(0, 20).join('\n  ')}`);
  }
});

test('SITE FREEZE fails on every codex r8 evasion and any static change; a JS-only content edit is out of scope', () => {
  const golden = JSON.parse(readFileSync(FREEZE_FILE, 'utf8'));
  const files = trackedFiles();
  const over = (patch) => (f) => (f in patch ? Buffer.from(patch[f], 'utf8') : readPortal(f));
  const fails = (fs2, patch = {}) => siteFreezeViolations(fs2, over(patch), golden).length > 0;
  assert.deepEqual(siteFreezeViolations(files, readPortal, golden), [], 'today\'s site passes');
  const link = '<link rel="stylesheet" href="./styles.css">';
  assert.equal(html.split(link).length - 1, 1, 'fixture anchor');
  assert.ok(fails(files, { 'index.html': html.replace(link, `${link}\n<link rel=" stylesheet" href="./x.css">`) }), '🔴 codex: rel=" stylesheet" (leading space) fails — index.html bytes are frozen');
  assert.ok(fails(files, { 'index.html': html.replace(link, `${link}\n<link rel="preload stylesheet" href="./x.css">`) }), '🔴 codex: rel="preload stylesheet" fails');
  assert.ok(fails([...files, '_redirects'], { _redirects: '/styles.css /other.css 200!\n' }), '🔴 a new _redirects (a forced rewrite swapping the CSS) fails — file set');
  assert.ok(fails([...files, '_headers'], { _headers: '/*\n  X: y\n' }), '🔴 a new _headers fails — file set');
  assert.ok(fails([...files, 'index2.html'], { 'index2.html': '<!doctype html>' }), '🔴 a second HTML entrypoint fails');
  assert.ok(fails(files, { 'netlify.toml': readPortal('netlify.toml').toString('utf8').replace('X-Frame-Options = "DENY"', 'X-Frame-Options = "SAMEORIGIN"') }), '🔴 a netlify.toml header edit fails');
  assert.ok(fails(files, { 'styles.css': css.replace('.err.on{display:block}', '.err.on{ display:block}') }), '🔴 a styles.css byte edit fails (whitespace included)');
  assert.ok(fails([...files, 'extra.js'], { 'extra.js': 'export {}' }), '🔴 a NEW .js file fails — the JS file SET is frozen');
  assert.ok(fails(files.filter((f) => f !== 'review.js')), '🔴 a REMOVED file fails');
  // OUT OF SCOPE (stated): a JS-only CONTENT edit of an existing .js file passes this test
  assert.ok(!fails(files, { 'review.js': `${readPortal('review.js').toString('utf8')}\n// a JS-only change\n` }), 'a JS-only content edit of an existing .js file is out of scope here (reviewed with the JS change)');
});

test('aid: index.html carries no inline <style> element and no style= attribute (the CSP forbids them too)', () => {
  assert.equal((html.match(/<style\b/gi) || []).length, 0);
  assert.equal((html.match(/\sstyle\s*=/gi) || []).length, 0);
});

test('ALLOWLIST GRAMMAR: every light-applicable color/background declaration takes the modelled form; today\'s sheet passes', () => {
  const g = grammarViolations(css);
  assert.deepEqual(g.violations, [], `🔴 not in the modelled grammar:\n  ${g.violations.join('\n  ')}`);
  for (const pin of PINNED_LITERALS) assert.ok(g.pinSeen.has(pin.join('|')), `pinned literal still present EXACTLY (a change or removal fails): ${pin.join(' ')}`);
  for (const sel of A1_INHERIT_PINS) assert.ok(g.pinSeen.has(`a1|${sel}`), `pinned color:inherit still present: ${sel}`);
  for (const [sel, tgs] of Object.entries(PINNED_COMPLEX)) for (const tg of tgs) assert.ok(g.pinSeen.has(`complex|${sel}|${tg}`), `pinned complex selector still present EXACTLY: ${sel} {${tg}}`);
  for (const sel of Object.keys(PINNED_CROSSINGS)) assert.ok(g.pinSeen.has(`cross|${sel}`), `pinned crossing still present EXACTLY (declarations + partners): ${sel}`);
});


test('ALLOWLIST GRAMMAR refuses codex r4\'s 5 evasions and a raw literal; allows the modelled forms', () => {
  const g = (frag) => grammarViolations(css + '\n' + frag).violations;
  const pairsFail = (frag) => discoverSoftPairs(css + '\n' + frag).filter((p) => !(contrast(allTokens[p.fg], allTokens[p.bg]) >= 4.5));
  const REFUSED = {
    'E1 a :root-prefixed rule': ':root .tag{color:var(--sand-soft)}',
    'E2 a plain rule inside the dark-scheme @media': '@media(prefers-color-scheme:dark){.tag{color:var(--sand-soft)}}',
    'E3 an indirect token swap': '.tag{--sand-text:var(--sand-soft)}',
    'E4a a hex color': '.tag{color:#FBF0DC}',
    'raw rgb()': '.tag{color:rgb(1,2,3)}',
    'a named color': '.tag{color:white}',
    'a gradient ground': '.tag{background:linear-gradient(#fff,#000)}',
    'a token not in the light :root': '.tag{color:var(--nope)}',
    'a pinned literal CHANGED': '.oav{color:#ffe}',
    'a pinned icon rule given a color': ':root[data-theme="dark"] .tbtn .moon,:root[data-theme="dark"] .miconbtn .moon{color:var(--ink)}',
  };
  for (const [label, frag] of Object.entries(REFUSED)) assert.ok(g(frag).length > 0, `🔴 the grammar must refuse: ${label}`);
  // E4b — a spaced var() is MODELLED (allowed by the grammar) AND resolved by the sweep, so the 1:1 pair fails there
  assert.deepEqual(g('.tag{color:var( --sand-soft )}'), [], 'a whitespace-varied var() is the modelled form');
  assert.ok(pairsFail('.tag{color:var( --sand-soft )}').length > 0, '🔴 E4b: the spaced var() is RESOLVED by the sweep (sand-soft on sand-soft fails), not assumed ink');
  // E5 — background:transparent / none on a descendant RETAINS the inherited soft ground
  assert.ok(pairsFail('.prow.big .psub{background:transparent;color:var(--mute2)}').length > 0, '🔴 E5: background:transparent on a descendant keeps the soft ground (checked)');
  assert.ok(pairsFail('.prow.big .psub{background:none;color:var(--mute2)}').length > 0, '🔴 A1: background:none ≡ transparent, the soft ground is kept');
  assert.equal(pairsFail('.prow.big .psub{background:var(--board);color:var(--mute2)}').length, 0, 'an OPAQUE descendant ground replaces the soft one (mute2 on white passes)');
  const ALLOWED = {
    'var(--light-token)': '.okx{color:var(--ink);background:var(--board)}',
    'spaced var()': '.okx{color:var(  --ink  )}',
    'background transparent / inherit': '.okx{background:transparent}.oky{background:inherit}',   // (r5 a: color:inherit/currentColor are now REFUSED outside the 4 pins)
    'background:none': '.okx{background:none}',
    'a non-text property literal': '.okx{border-color:#ccc;box-shadow:0 0 0 1px #000}',
    'a light @media rule': '@media(max-width:920px){.okx{color:var(--ink)}}',
  };
  for (const [label, frag] of Object.entries(ALLOWED)) assert.deepEqual(g(frag), [], `the grammar must ALLOW: ${label}`);
});

test('the 2 soft-container crossings are PRESENT as the sweep\'s computed pair, tokens frozen, ≥ 4.5 (true by computation)', () => {
  const pairs = discoverSoftPairs(css);
  for (const sp of SOFT_PRESENT_PINS) {
    const real = pairs.find((x) => x.where === sp.where);
    assert.ok(real, `🔴 PRESENT: the sweep computes ${sp.where}`);
    assert.deepEqual([real.fg, real.bg], [sp.fg, sp.bg], `🔴 ${sp.where}: both tokens frozen (--${sp.fg} on --${sp.bg})`);
    const r = contrast(allTokens[real.fg], allTokens[real.bg]);
    assert.ok(r >= 4.5, `${sp.where}: ${r.toFixed(4)}:1 ≥ 4.5 unrounded`);
  }
});

test('r5 GRAMMAR refuses every new construct and codex\'s examples; allows the plain forms', () => {
  const g = (frag) => grammarViolations(css + '\n' + frag).violations;
  const pairsFail = (frag) => discoverSoftPairs(css + '\n' + frag).filter((p) => !(contrast(allTokens[p.fg], allTokens[p.bg]) >= 4.5));
  const REFUSED = {
    '(a) color:transparent': '.zza{color:transparent}',
    '(a) a NEW color:inherit': '.zza{color:inherit}',
    '(a) color:currentColor': '.zza{color:currentColor}',
    '(a) background:currentColor': '.zza{background:currentColor}',
    '(b) nested & rule': '.zzb{&:hover{color:var(--ink)}}',
    '(b) a rule inside a rule body': '.zzb{color:var(--ink); .zzc{color:var(--ink)}}',
    '(c) a second light :root block': ':root,:root[data-theme="light"]{--ink:#000000}',
    '(c) a token declared twice in the light block': null,   // built below
    '(d) codex: .panel .tag{color}': '.panel .tag{color:var(--ink)}',
    '(d) codex: .panel .oav{background}': '.panel .oav{background:var(--board)}',
    '(d) a NEW .on-state crossing': '.zzd .zzq.on{color:var(--ink)}',
    '(d) a NEW class crossing (.x .ack)': '.x .ack{color:var(--ink)}',
    '(d) a NEW partner for a pinned crossing': '.was{color:var(--ink)}',
    '(d) a NEW pseudo-element': '.zze::before{color:var(--ink)}',
    '(d) a NEW attribute selector': '.zze[data-x]{color:var(--ink)}',
    '(d) a NEW child combinator': '.zze>.zzf{color:var(--ink)}',
    '(d) a pinned complex selector with CHANGED declarations': '.fld>label{color:var(--mute)}',
    '(e) an escaped property name': '.zzg{c\\olor:var(--ink)}',
  };
  REFUSED['(c) a token declared twice in the light block'] = css.replace(/(:root,\s*:root\[data-theme="light"\]\s*\{)/, '$1--ink:#0A0A0B;') === css ? null : '__REPLACE__';
  for (const [label, frag] of Object.entries(REFUSED)) {
    if (frag === '__REPLACE__') { assert.ok(grammarViolations(css.replace(/(:root,\s*:root\[data-theme="light"\]\s*\{)/, '$1--ink:#0A0A0B;')).violations.some((v) => /declared twice/.test(v)), `🔴 the grammar must refuse: ${label}`); continue; }
    assert.ok(g(frag).length > 0, `🔴 the grammar must refuse: ${label}`);
  }
  // (e) the ONE normaliser: an UPPERCASE property is the same declaration for the grammar AND the sweep
  assert.ok(g('.zzh{COLOR:#fff}').length > 0, '(e) COLOR: is normalised and refused as a hex literal');
  assert.ok(pairsFail('.pdelta.up{COLOR:var(--sand-soft)}').length > 0, '(e) COLOR: is normalised for the SWEEP too (sand-soft on sand-soft fails)');
  // type-only exemption PROVEN: a type-only descendant on a soft ancestor fails via the sweep's ancestor-ground resolution
  assert.deepEqual(g('.zzt{background:var(--sand-soft)} .zzt b{color:var(--sand-soft)}'), [], 'type-only overlap is not a crossing (grammar allows it)');
  assert.ok(pairsFail('.zzt{background:var(--sand-soft)} .zzt b{color:var(--sand-soft)}').length > 0, '🔴 type-only descendant on a soft ancestor fails via the sweep (the claim that exempts type-only overlap from crossings)');
  // ALLOWED: a harmless new plain chain on a unique class; background transparent/inherit/none
  assert.deepEqual(g('.zzq1 .zzr1{color:var(--ink)}'), [], 'a harmless plain chain on a unique class is allowed (no crossing)');
  assert.deepEqual(g('.zzs{background:inherit}.zzu{background:none}.zzv{background-color:transparent}'), [], 'background transparent / inherit / none stay modelled');
});

test('FAIL-CLOSED GUARD: today\'s styles.css uses NO construct the sweep does not model (scoped to text-on-soft)', () => {
  assert.deepEqual(cssRefusals(css), [], `🔴 unmodelled constructs in light-mode rules:\n  ${cssRefusals(css).join('\n  ')}`);
});

test('FAIL-CLOSED GUARD fires on every refused construct, and allows the out-of-scope uses', () => {
  const REFUSED = {
    '!important on color': '.x{color:var(--ink)!important}',
    '!important on background': '.x{background:var(--green-soft) !important}',
    'var() fallback in color': '.x{color:var(--ink, #000)}',
    'var() fallback in background-color': '.x{background-color:var(--sand-soft,transparent)}',
    ':is() in a color rule': '.x:is(.y){color:var(--ink)}',
    ':where() in a background rule': ':where(.x) .y{background:var(--red-soft)}',
    ':not() in a color rule': '.x:not(.y){color:var(--ink)}',
    ':has() in a background rule': '.x:has(.y){background:var(--sand-soft)}',
    '@supports': '@supports (display:grid){.x{color:var(--ink)}}',
    '@layer (block)': '@layer base{.x{color:var(--ink)}}',
    '@layer (statement)': '@layer base, theme;',
    '@container': '@container (min-width:400px){.x{color:var(--ink)}}',
    '@import': '@import url("x.css");',
    '@keyframes that sets color': '@keyframes k{from{color:var(--ink)}to{color:var(--green-soft)}}',
    'color declared twice': '.x{color:var(--ink);color:var(--green-soft)}',
    'background declared twice': '.x{background:var(--board);background:var(--green-soft)}',
    'background + background-color': '.x{background:var(--board);background-color:var(--green-soft)}',
  };
  for (const [label, frag] of Object.entries(REFUSED)) assert.ok(cssRefusals(css + '\n' + frag).length > 0, `🔴 the guard must refuse: ${label}`);
  const ALLOWED = {
    '!important on display': '.y{display:none !important}',
    '!important on max-height': '.y{max-height:0!important}',
    ':not() on a margin-only rule': '.y .z:not(:first-child){margin-left:8px}',
    '@keyframes without color': '@keyframes k{from{opacity:0}to{opacity:1}}',
    'var() fallback outside color/background': '.y{border-color:var(--line,transparent)}',
    'light @media': '@media(max-width:920px){.y{color:var(--ink)}}',
    'dark-scheme @media': '@media(prefers-color-scheme:dark){:root:not([data-theme="light"]) .y{color:var(--ink) !important}}',
  };
  for (const [label, frag] of Object.entries(ALLOWED)) assert.deepEqual(cssRefusals(css + '\n' + frag), [], `the guard must ALLOW (out of scope): ${label}`);
});

test('LAST declaration wins within a rule (the sweep reads what the browser renders)', () => {
  const p = discoverSoftPairs('.lw{color:var(--ink);background:var(--green-soft);color:var(--green-soft)}').find((x) => x.where === '.lw');
  assert.ok(p, 'the pair is discovered'); assert.equal(p.fg, 'green-soft', 'the LAST color declaration is the one paired');
});

test('DISCOVERING SWEEP: every light-mode text-on-soft pairing (incl. inherited soft backgrounds) clears 4.5:1, unrounded', () => {
  const pairs = discoverSoftPairs(css);
  assert.ok(pairs.length >= 20, `non-vacuity: the sweep discovered the soft pairings (${pairs.length})`);
  assert.ok(pairs.some((p) => p.kind === 'descendant' && /\.prow\.big → \.arr/.test(p.where)), 'non-vacuity: an INHERITED pairing (.prow.big → .arr) is discovered');
  const bad = [];
  for (const p of pairs) {
    const fg = allTokens[p.fg], bg = allTokens[p.bg];
    assert.ok(fg && bg, `${p.where}: both colors resolve through the light tokens (--${p.fg} / --${p.bg})`);
    const r = contrast(fg, bg);
    if (!(r >= 4.5)) bad.push(`${p.where}: --${p.fg} ${fg} on --${p.bg} ${bg} = ${r.toFixed(4)}:1`);
  }
  assert.deepEqual(bad, [], `🔴 light-mode text on a soft background below 4.5:1:\n  ${bad.join('\n  ')}`);
});

test('the discovering sweep catches the defects it exists for (fixtures)', () => {
  const failing = (extra) => discoverSoftPairs(css + '\n' + extra).filter((p) => !(contrast(allTokens[p.fg], allTokens[p.bg]) >= 4.5));
  assert.equal(failing('').length, 0, 'the shipped stylesheet is clean');
  assert.ok(failing('.newpair{color:var(--green);background:var(--green-soft)}').length > 0, 'a new same-rule sub-4.5 pair fails');
  assert.ok(failing('.tagx{background:var(--sand-soft)} .tagx .sub{color:var(--mute2)}').length > 0, 'a descendant on an INHERITED soft ground fails');
  assert.ok(failing('.prow.big .arr{color:var(--mute2)}').length > 0, 'reverting the .prow.big override fails (the most specific rule wins)');
  assert.ok(failing('.tag{color:var(--board)}').length > 0, 'an existing pill turned unreadable fails');
  assert.ok(failing('.zz .item{color:var(--red)} .zz .item:hover{background:var(--red-soft)}').length > 0, 'a ground-only hover over a base color below 4.5 fails (the base color is resolved, not assumed ink)');
  const pz = discoverSoftPairs('a{color:var(--green-soft)} .chipq{background:var(--green-soft)}').find((x) => /^\.chipq/.test(x.where));
  assert.equal(pz.kind, 'inherited-ink', 'a bare type selector (`a`) is NOT the same element as `.chipq` — no false base color');
});

test('the dark theme keeps its green/red text values (dark unchanged)', () => {
  for (const blk of [css.match(/:root\[data-theme="dark"\]\s*\{([^}]*)\}/)[1], css.match(/:root:not\(\[data-theme="light"\]\)\s*\{([^}]*)\}/)[1]]) {
    assert.match(blk, /--green-text:#3FD98A;/); assert.match(blk, /--red-text:#F0685A;/);
    assert.match(blk, /--green:#3FD98A;/); assert.match(blk, /--red:#F0685A;/);
  }
});

// PLAN-portal-fonts r1.1 §5 (moved pin, inverted): the fonts are same-origin, so the CSP no longer admits the Google hosts.
test('the CSP admits NO Google font host: style-src and font-src are \'self\'', () => {
  const csp = (toml.match(/Content-Security-Policy\s*=\s*"([^"]+)"/) || [])[1] || '';
  assert.match(csp, /style-src 'self';/, "style-src 'self'");
  assert.match(csp, /font-src 'self';/, "font-src 'self'");
  assert.ok(!/fonts\.googleapis\.com|fonts\.gstatic\.com/.test(csp), 'no Google font host');
});

// DECISIONS 2026-10-23 follow-up: every switch is a <button class="tog"> (ops-dom toggle(), team.js, branches-view.js), and a button
// carries the UA's outset border + padding — the BASE .tog rule resets both, so no builder depends on a scoped patch (the .teamv /
// .ops .hrow1b resets predate it and stay harmless)
test('every .tog builder makes a <button>, and the base .tog rule resets the UA border and padding', () => {
  const builders = [];
  for (const f of readdirSync(new URL('./', import.meta.url)).filter((n) => n.endsWith('.js'))) {
    for (const m of read(`./${f}`).matchAll(/el\('([a-z]+)',\s*[`']tog(?:\$\{[^}]*\}|[ '`])/g)) builders.push({ f, tag: m[1] });
  }
  assert.ok(builders.length >= 2, `non-vacuity: at least two .tog builders found (${builders.length})`);
  for (const b of builders) assert.equal(b.tag, 'button', `${b.f}: a .tog is built as <${b.tag}>`);
  const base = (/(^|\n)\s*\.tog\{([^}]*)\}/.exec(css) || [])[2] || '';
  assert.ok(base, 'the base .tog rule exists');
  assert.match(base, /(^|;)border:none(;|$)/, 'the base .tog rule resets the UA border');
  assert.match(base, /(^|;)padding:0(;|$)/, 'the base .tog rule resets the UA padding');
});

// ── AA on the PLAIN grounds, BOTH themes (advisor 11-10, S4 AA review: dark --mute2 sat at 4.46 on --card unseen — the soft sweep
// above covers only text on a -soft ground, and only light). Every token a rule uses as TEXT without painting its own background
// must clear 4.5:1 on the page grounds (--card, --board-2), light AND dark (the dark blocks ship for the coming theme toggle).
// The reviewed exceptions sit on a coloured ancestor, not on the plain ground (each named, with why).
const PLAIN_GROUND_EXCEPTIONS = {
  '.mk5a-vh h2': 'Anuncio hero text on the HERO (ground = --vh-bg, set by .mk5a-vh; checked by AA HERO GROUND)',
  '.mk5a-vh p': 'Anuncio hero text on the HERO (ground = --vh-bg, set by .mk5a-vh; checked by AA HERO GROUND)',
  '.mk5a-vh p b': 'Anuncio hero text on the HERO (ground = --vh-bg, set by .mk5a-vh; checked by AA HERO GROUND)',
  '.mk5a-vhcap': 'Anuncio hero captions on the HERO (ground = --vh-bg, set by .mk5a-vh; checked by AA HERO GROUND)',
  '.kidhead .dot': 'a decorative dot glyph (a UI mark, not text)',
  '.btn.accent[data-busy] .spin': 'the busy spinner on the ACCENT button (ground = the button)',
  '.tslot.on .ap': 'text on the selected slot\'s accent fill (ground = .tslot.on)',

  '.pg .inv .il': 'Pagos factura text on the PAPER (ground = --paper, set by .pg .inv; checked by AA PAPER GROUND)',
  '.pg .inv .il b': 'Pagos factura text on the PAPER (ground = --paper, set by .pg .inv; checked by AA PAPER GROUND)',
  '.pg .inv .numl': 'Pagos factura text on the PAPER (ground = --paper, set by .pg .inv; checked by AA PAPER GROUND)',
  '.pg .inv .ilab': 'Pagos factura text on the PAPER (ground = --paper, set by .pg .inv; checked by AA PAPER GROUND)',
  '.pg .inv .ic .r': 'Pagos factura text on the PAPER (ground = --paper, set by .pg .inv; checked by AA PAPER GROUND)',
  '.pg .ln .ils': 'Pagos factura text on the PAPER (ground = --paper, set by .pg .inv; checked by AA PAPER GROUND)',
  '.pg .inv .words': 'Pagos factura text on the PAPER (ground = --paper, set by .pg .inv; checked by AA PAPER GROUND)',
  '.pg .inv .words b': 'Pagos factura text on the PAPER (ground = --paper, set by .pg .inv; checked by AA PAPER GROUND)',
  '.pg .inv .ileg': 'Pagos factura text on the PAPER (ground = --paper, set by .pg .inv; checked by AA PAPER GROUND)',
  '.pg .inv .ileg b': 'Pagos factura text on the PAPER (ground = --paper, set by .pg .inv; checked by AA PAPER GROUND)',
};
function plainGroundFailures(cssText) {
  const s = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const themes = { light: /:root,\s*:root\[data-theme="light"\]\s*\{([^}]*)\}/, dark: /:root\[data-theme="dark"\]\s*\{([^}]*)\}/, 'dark (OS)': /:root:not\(\[data-theme="light"\]\)\s*\{([^}]*)\}/ };
  const uses = new Map();
  for (const [, sel, body] of s.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    if (sel.includes(':root') || /(?:^|;)\s*background(?:-color)?\s*:/.test(body)) continue;
    const name = sel.trim().replace(/\s+/g, ' ');
    if (Object.prototype.hasOwnProperty.call(PLAIN_GROUND_EXCEPTIONS, name)) continue;
    for (const [, t] of body.matchAll(/(?:^|;)\s*color\s*:\s*var\(--([\w-]+)\)/g)) { if (!uses.has(t)) uses.set(t, name); }
  }
  const bad = [];
  for (const [th, re] of Object.entries(themes)) {
    const m = s.match(re); assert.ok(m, `the ${th} token block`);
    const T = Object.fromEntries([...m[1].matchAll(/--([\w-]+)\s*:\s*(#[0-9A-Fa-f]{6})/g)].map((x) => [x[1], x[2]]));
    for (const [t, where] of uses) for (const g of ['card', 'board-2']) {
      if (!T[t] || !T[g]) continue;
      const r = contrast(T[t], T[g]);
      if (!(r >= 4.5)) bad.push(`${th}: --${t} ${T[t]} on --${g} ${T[g]} = ${r.toFixed(3)}:1 (e.g. ${where})`);
    }
  }
  return { bad, uses };
}
test('AA PLAIN GROUNDS: every text token on --card / --board-2 clears 4.5:1 in light AND dark (the dark-theme sweep)', () => {
  const { bad, uses } = plainGroundFailures(css);
  assert.ok(uses.size >= 8 && uses.has('mute2') && uses.has('mute'), `non-vacuity: the text tokens were discovered (${[...uses.keys()].join(', ')})`);
  assert.deepEqual(bad, [], `🔴 text on a plain ground below 4.5:1:\n  ${bad.join('\n  ')}`);
});
// AA PAPER GROUND (U1 Pagos): the factura is a document — paper in both themes. Its text rules are exempt from the plain-ground sweep
// above (their ground is --paper, not --card / --board-2) and are checked HERE instead: every --paper-* text token those exempt rules
// paint clears 4.5:1 on --paper in light, dark and dark (OS). An exception whose rule paints any OTHER token fails (no blanket exemption).
function paperGroundFailures(cssText) {
  const s = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const themes = { light: /:root,\s*:root\[data-theme="light"\]\s*\{([^}]*)\}/, dark: /:root\[data-theme="dark"\]\s*\{([^}]*)\}/, 'dark (OS)': /:root:not\(\[data-theme="light"\]\)\s*\{([^}]*)\}/ };
  const paperRules = Object.keys(PLAIN_GROUND_EXCEPTIONS).filter((k) => /ground = --paper/.test(PLAIN_GROUND_EXCEPTIONS[k]));
  const uses = new Map(); const bad = []; const seen = new Set();
  for (const [, sel, body] of s.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    const name = sel.trim().replace(/\s+/g, ' ');
    if (!paperRules.includes(name)) continue;
    seen.add(name);
    for (const [, t] of body.matchAll(/(?:^|;)\s*color\s*:\s*var\(--([\w-]+)\)/g)) {
      if (!/^paper-/.test(t)) bad.push(`${name} paints --${t}, not a paper token (its exemption does not cover it)`);
      else if (!uses.has(t)) uses.set(t, name);
    }
  }
  for (const r of paperRules) if (!seen.has(r)) bad.push(`${r} — an exemption with no rule (stale)`);
  for (const [th, re] of Object.entries(themes)) {
    const m = s.match(re); assert.ok(m, `the ${th} token block`);
    const T = Object.fromEntries([...m[1].matchAll(/--([\w-]+)\s*:\s*(#[0-9A-Fa-f]{6})/g)].map((x) => [x[1], x[2]]));
    for (const [t, where] of uses) {
      if (!T[t] || !T.paper) { bad.push(`${th}: --${t} or --paper missing from the theme block`); continue; }
      const r = contrast(T[t], T.paper);
      if (!(r >= 4.5)) bad.push(`${th}: --${t} ${T[t]} on --paper ${T.paper} = ${r.toFixed(3)}:1 (e.g. ${where})`);
    }
  }
  return { bad, uses, paperRules };
}
test('AA PAPER GROUND: every factura text token clears 4.5:1 on --paper in light AND dark; each paper exemption paints only paper tokens', () => {
  const { bad, uses, paperRules } = paperGroundFailures(css);
  assert.ok(paperRules.length >= 10 && uses.has('paper-ink') && uses.has('paper-mute'), `non-vacuity: ${paperRules.length} rules, tokens ${[...uses.keys()].join(', ')}`);
  assert.deepEqual(bad, [], `🔴 ${bad.join('\n  ')}`);
});
test('AA PAPER GROUND catches what it exists for (fixtures)', () => {
  assert.ok(paperGroundFailures(css.replace(/(:root\[data-theme="dark"\]\s*\{[^}]*--paper-mute:)#[0-9A-Fa-f]{6}/, '$1#A0A0A0')).bad.some((b) => /^dark: --paper-mute/.test(b)), 'a pale dark --paper-mute fails');
  assert.ok(paperGroundFailures(css.replace('.pg .inv .numl{', '.pg .inv .numl{color:var(--mute);')).bad.some((b) => /numl paints --mute/.test(b)), 'an exempt rule painting a non-paper token fails');
});
test('AA PLAIN GROUNDS catches what it exists for (fixtures)', () => {
  assert.ok(plainGroundFailures(css + '\n.zzq{color:var(--line)}').bad.length > 0, 'a new pale text token fails');
  assert.ok(plainGroundFailures(css.replace(/(:root\[data-theme="dark"\]\s*\{[^}]*--mute2:)#[0-9A-Fa-f]{6}/, '$1#7C7C80')).bad.some((b) => /^dark: --mute2/.test(b)), 'the old dark --mute2 (4.46) fails');
});

// AA HERO GROUND (Anuncio, advisor 12-12 defect fix): the hero's text is white on its own gradient (--vh-bg over --vh-grad), in both
// themes. Its text rules are exempt from the plain-ground sweep (their ground is the hero, not --card / --board-2) and checked HERE:
// at every --vh-grad stop of every theme block, the paragraph ink (--vh-ink-2 over the stop) clears 4.5:1, white on the «off» line's
// glass (--vh-glass-2 over the stop) clears 4.5:1, and the large text (h2 / captions, --vh-ink) clears 3:1. An exempt rule painting
// any other token fails. (The corner glows are modelled in the commit's minima; this guard pins the stops + the tints.)
function heroGroundFailures(cssText) {
  const s = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const themes = { light: /:root,\s*:root\[data-theme="light"\]\s*\{([^}]*)\}/, dark: /:root\[data-theme="dark"\]\s*\{([^}]*)\}/, 'dark (OS)': /:root:not\(\[data-theme="light"\]\)\s*\{([^}]*)\}/ };
  const bad = [];
  const heroRules = Object.keys(PLAIN_GROUND_EXCEPTIONS).filter((k) => /ground = --vh-bg/.test(PLAIN_GROUND_EXCEPTIONS[k]));
  for (const [, sel, body] of s.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    const name = sel.trim().replace(/\s+/g, ' ');
    if (!heroRules.includes(name)) continue;
    for (const [, t] of body.matchAll(/(?:^|;)\s*color\s*:\s*var\(--([\w-]+)\)/g)) if (!/^vh-ink(-2)?$/.test(t)) bad.push(`${name} paints --${t}, not a hero ink token`);
  }
  const light = s.match(themes.light)[1];
  const tok = (name) => { const m = light.match(new RegExp(`--${name}\\s*:\\s*([^;]+);`)); return m ? m[1].trim() : null; };
  const rgbaA = (v) => { const m = /^rgba\(255,255,255,(\.\d+|0?\.\d+|1)\)$/.exec(String(v).replace(/\s+/g, '')); return m ? Number(m[1]) : null; };
  // the off line's glass may be any rgba tint (SBS 12-13, owner-approved: a light DARK tint, since a whiter glass lowers white text's contrast)
  const rgbaOf = (v) => { const m = /^rgba\((\d{1,3}),(\d{1,3}),(\d{1,3}),(\.\d+|0?\.\d+|1)\)$/.exec(String(v).replace(/\s+/g, '')); return m ? { c: [+m[1], +m[2], +m[3]], a: Number(m[4]) } : null; };
  const ink = tok('vh-ink'), a2 = rgbaA(tok('vh-ink-2')), gl = rgbaOf(tok('vh-glass-2'));
  if (!/^#[0-9A-Fa-f]{6}$/.test(String(ink)) || a2 === null || gl === null) return { bad: [...bad, 'the hero ink / glass tokens are not in the modelled form'], heroRules };
  const hexOf = (c) => `#${c.map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')}`;
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const over = (a, bg) => hexOf(rgb('#FFFFFF').map((w, i) => a * w + (1 - a) * rgb(bg)[i]));
  const overGlass = (bg) => hexOf(gl.c.map((g, i) => gl.a * g + (1 - gl.a) * rgb(bg)[i]));
  for (const [th, re] of Object.entries(themes)) {
    const m = s.match(re); const g = m && m[1].match(/--vh-grad\s*:\s*linear-gradient\(([^;]+)\);/);
    if (!g) { bad.push(`${th}: --vh-grad missing`); continue; }
    const stops = [...g[1].matchAll(/#[0-9A-Fa-f]{6}/g)].map((x) => x[0]);
    if (stops.length < 2) { bad.push(`${th}: --vh-grad has no stops`); continue; }
    for (const st of stops) {
      const p = contrast(over(a2, st), st), o = contrast(ink, overGlass(st)), big = contrast(ink, st);
      if (!(p >= 4.5)) bad.push(`${th}: paragraph on ${st} = ${p.toFixed(3)}:1`);
      if (!(o >= 4.5)) bad.push(`${th}: off line on ${st} = ${o.toFixed(3)}:1`);
      if (!(big >= 3)) bad.push(`${th}: large text on ${st} = ${big.toFixed(3)}:1`);
    }
  }
  return { bad, heroRules };
}
test('AA HERO GROUND: the Anuncio hero\'s paragraph and «off» line clear 4.5:1 (large text 3:1) at every --vh-grad stop in light AND dark; its exemptions paint only hero inks', () => {
  const { bad, heroRules } = heroGroundFailures(css);
  assert.deepEqual(heroRules.sort(), ['.mk5a-vh h2', '.mk5a-vh p', '.mk5a-vh p b', '.mk5a-vhcap'], 'non-vacuity: the four hero text rules');
  assert.deepEqual(bad, [], `🔴 ${bad.join('\n  ')}`);
});
test('AA HERO GROUND catches what it exists for (fixtures)', () => {
  assert.ok(heroGroundFailures(css.replace(/#0B6B66 46%,#5A3DD0/, '#0E8C86 46%,#5A3DD0')).bad.some((b) => /^light: paragraph on #0E8C86/.test(b)), 'the v5 teal stop (before the fix) fails');
  assert.ok(heroGroundFailures(css.replace('--vh-glass-2:rgba(8,24,38,.10)', '--vh-glass-2:rgba(255,255,255,.40)')).bad.some((b) => /off line/.test(b)), 'a whiter off-line glass fails');
  assert.ok(heroGroundFailures(css.replace('.mk5a-vh p{', '.mk5a-vh p{color:var(--mute);')).bad.some((b) => /paints --mute/.test(b)), 'an exempt hero rule painting a non-hero token fails');
});
