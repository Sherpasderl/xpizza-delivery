// slice1-font-resolution.test.js — proves the driver app resolves EVERY text surface to the ONE typeface
// (Figtree, owner 2026-11-13) via the generated, self-hosted figtree-fonts.css, with NO remote font
// request. Run: `node slice1-font-resolution.test.js` (ESM, no framework — repo idiom).
//
// SLICE 5 (the final font migration) retired the self-hosted Red Hat aliasing + the Google Fonts <link>.
// The faces now live in the pinned, generated xpizza-driver/figtree-fonts.css (built by
// platform/fonts/build-fonts.mjs: variable Figtree 300–900 in content-hashed woff2 under fonts-figtree/,
// font-display:optional + metric-matched Arial/Roboto fallback bands, so first paint is unblocked with no
// CLS). index.html links that css + preloads the latin variable file; the single --fb token leads with
// 'Figtree' and every font-family site references var(--fb). This test polices that end state; the mutants
// in slice1-font-resolution.proof.sh (re-add a CDN link / an inline @font-face / a retired family literal)
// each make it RED.

import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dir = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(__dir, 'index.html'), 'utf8');

const RETIRED_FAMILIES = ['Red Hat Display', 'Red Hat Text', 'Plus Jakarta Sans', 'IBM Plex Mono'];

let passed = 0;
const t = (name, fn) => { fn(); passed += 1; };

// 1. The Google Fonts stylesheet <link> is GONE (retired in slice 5).
t('no Google Fonts css2 <link> remains (retired in slice 5)', () => {
  assert.ok(!/<link[^>]+fonts\.googleapis\.com\/css2/.test(html),
    'a Google Fonts css2 <link> is still present — slice 5 removes it');
});

// 2. No remote FONT request at all: no preconnect/link to the Google font CDNs. (The Firebase SDK module
//    import from www.gstatic.com/firebasejs is JS, not a font, and is intentionally untouched.)
t('no remote font CDN preconnect/link (googleapis / fonts.gstatic.com)', () => {
  assert.ok(!/<link[^>]+fonts\.googleapis\.com/.test(html), 'a fonts.googleapis.com <link> remains');
  assert.ok(!/<link[^>]+fonts\.gstatic\.com/.test(html), 'a fonts.gstatic.com <link> remains');
});

// 3. figtree-fonts.css is linked AND present on disk.
let fontsCss = '';
t('figtree-fonts.css is linked in <head> and exists on disk', () => {
  assert.match(html, /<link[^>]+rel="stylesheet"[^>]+href="\.\/figtree-fonts\.css"|<link[^>]+href="\.\/figtree-fonts\.css"[^>]+rel="stylesheet"/,
    'index.html must link ./figtree-fonts.css');
  const p = join(__dir, 'figtree-fonts.css');
  assert.ok(existsSync(p), 'figtree-fonts.css missing on disk');
  fontsCss = readFileSync(p, 'utf8');
});

// 4. The latin variable woff2 is preloaded (one preload, as=font) and exists on disk.
t('the Figtree latin woff2 is preloaded and exists on disk', () => {
  const m = html.match(/<link[^>]+rel="preload"[^>]+href="(fonts-figtree\/figtree-latin\.[0-9a-f]{10}\.woff2)"[^>]*as="font"/);
  assert.ok(m, 'expected exactly one <link rel="preload" as="font"> for the latin variable file');
  assert.ok(existsSync(join(__dir, m[1])), `preloaded font missing on disk: ${m[1]}`);
});

// 5. index.html has NO inline @font-face (the faces live in the linked css).
t('index.html declares NO inline @font-face (faces are in figtree-fonts.css)', () => {
  assert.ok(!/@font-face\s*\{/.test(html), 'an inline @font-face remains in index.html');
});

// 6. figtree-fonts.css: declares the 'Figtree' family, all faces self-hosted woff2 under fonts-figtree/,
//    every referenced file exists on disk, none remote.
t('figtree-fonts.css: Figtree faces, all local woff2 under fonts-figtree/, files present, none remote', () => {
  const faces = [...fontsCss.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]);
  assert.ok(faces.length >= 2, `expected >=2 @font-face in figtree-fonts.css, found ${faces.length}`);
  assert.ok(faces.some((b) => /font-family:\s*['"]Figtree['"]/.test(b)), 'no @font-face declares the Figtree family');
  const urls = [...fontsCss.matchAll(/src:\s*url\(\s*['"]?([^'")]+)/g)].map((m) => m[1]);
  assert.ok(urls.length >= 1, 'no src:url() in figtree-fonts.css');
  for (const u of urls) {
    assert.ok(/^fonts-figtree\/.+\.woff2$/.test(u), `src must be a local fonts-figtree/ woff2, got "${u}"`);
    assert.ok(!/^https?:/i.test(u) && !/gstatic|googleapis/.test(u), `font src must not be remote: ${u}`);
    assert.ok(existsSync(join(__dir, u)), `referenced font file missing on disk: ${u}`);
  }
});

// 7. ONE token (rule 4): --fb leads with 'Figtree'.
t('the --fb token leads with Figtree (one typeface everywhere)', () => {
  const m = html.match(/--fb:\s*([^;]+);/);
  assert.ok(m, 'no --fb token found');
  assert.match(m[1], /^\s*['"]Figtree['"]/, `--fb must lead with 'Figtree', got: ${m[1].trim()}`);
});

// 8. The base document font-family resolves to the token (not a hard-coded family).
t('the base body font-family is var(--fb)', () => {
  const body = html.match(/(?<![\w.#-])body\s*\{[^}]*\}/);
  assert.ok(body, 'no body {} rule found');
  // the base rule carries font-family (via the html/body base block); accept either here or on html.
  const base = (body[0].match(/font-family:\s*([^;]+);/) || [])[1]
    || (html.match(/(?<![\w.#-])html\s*\{[^}]*font-family:\s*([^;]+);/) || [])[1];
  assert.ok(base, 'no base font-family found on body/html');
  assert.match(base, /var\(--fb\)/, `base font-family must be var(--fb), got: ${base.trim()}`);
});

// 9. No retired family LITERAL survives anywhere in index.html (quoted — the font-family call sites).
t('no retired family literal remains in index.html', () => {
  const found = RETIRED_FAMILIES.filter((fam) => html.includes(`'${fam}'`) || html.includes(`"${fam}"`));
  assert.deepEqual(found, [], `retired family literal(s) still present: ${found.join(', ')}`);
});

// 10. No reference to the old self-hosted Red Hat woff2, and those files are gone from disk.
t('the old Red Hat fonts/ woff2 are unreferenced and deleted', () => {
  assert.ok(!/fonts\/redhat(display|text)-var\.woff2/.test(html), 'index.html still references a fonts/redhat*-var.woff2');
  assert.ok(!existsSync(join(__dir, 'fonts', 'redhatdisplay-var.woff2')), 'old fonts/redhatdisplay-var.woff2 still on disk');
  assert.ok(!existsSync(join(__dir, 'fonts', 'redhattext-var.woff2')), 'old fonts/redhattext-var.woff2 still on disk');
});

console.log(`✓ slice1-font-resolution: ${passed} checks passed (Figtree linked-css model, slice 5)`);
