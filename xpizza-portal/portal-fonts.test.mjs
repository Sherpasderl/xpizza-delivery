// PLAN-portal-fonts r1.1 §5 + PLAN-font-figtree-portal-r0 (owner 11-13: Figtree everywhere) — the portal's self-hosted Figtree, static guards (light; in test:portal). The ONE pipeline
// (platform/fonts, PLAN-forms-fonts-preconnect r6.1) generates the assets; this asserts the portal wires them exactly:
// no Google font host anywhere, optional only, the baseline's RANGE descriptor verbatim, preload = the manifest's set on BOTH
// entry pages, the metric-matched fallbacks named right after 'Figtree', CSP style/font-src 'self', the hashed .woff2 immutable,
// and the preconnects tied to their source constants. Run: node --test xpizza-portal/portal-fonts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadManifest, plan, parseBaseline, loadBaseline, check } from '../platform/fonts/build-fonts.mjs';

const DIR = dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(join(DIR, f), 'utf8');
const PAGES = ['index.html', 'aceptar.html'];
const SHEETS = ['styles.css', 'aceptar.css'];
const man = loadManifest();
const P = plan('portal', man);
const csp = (/Content-Security-Policy = "([^"]+)"/.exec(read('netlify.toml')) || [])[1] || '';
const dir = (name) => (csp.split(';').map((x) => x.trim()).find((x) => x.startsWith(`${name} `)) || '').split(/\s+/).slice(1);
const linksOf = (html) => [...html.matchAll(/<link\b[^>]*>/g)].map((m) => m[0]);
const attr = (tag, a) => (new RegExp(`\\b${a}="([^"]*)"`).exec(tag) || [])[1];

test('no Google font host anywhere: the entry pages, the stylesheets, the CSP', () => {
  for (const f of [...PAGES, ...SHEETS]) assert.ok(!/fonts\.(googleapis|gstatic)\.com/.test(read(f)), `${f} still names a Google font host`);
  assert.ok(!/fonts\.(googleapis|gstatic)\.com/.test(csp), 'the CSP still admits a Google font host');
  assert.ok(csp.length > 50, 'non-vacuity: the CSP was read');
});

test('the generated css: the pinned baseline\'s faces VERBATIM (variable 300 900), font-display optional only; the pipeline --check is clean', () => {
  const css = read(P.cssName);
  assert.equal(css, P.css, 'portal-fonts.css is exactly what the pipeline produces');
  assert.equal(man.surfaces.portal.baseline, 'baseline/figtree', 'the ONE shared Figtree pin (capp + driver use the same bytes)');
  const { css: baseline } = loadBaseline('portal', man);
  const base = parseBaseline(baseline);
  assert.deepEqual(base.map((f) => f.subset), ['latin-ext', 'latin'], 'two subsets: latin-ext, latin');
  for (const f of base) {
    assert.equal(f.weight, '300 900', `${f.subset}: the variable RANGE as Google declares it (400–800 incl. 650 / 750 render as requested)`);
    assert.equal(f.stretch, undefined, 'no font-stretch descriptor in the Figtree baseline');
    assert.ok(css.includes(`font-family:'Figtree';font-style:normal;font-weight:300 900;font-display:optional;`), f.subset);
    assert.ok(css.includes(`unicode-range:${f.unicodeRange}`), `${f.subset}: the unicode-range verbatim`);
  }
  const displays = [...css.matchAll(/font-display:([a-z]+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(displays)], ['optional'], 'font-display:optional only (never swaps after paint)');
  assert.deepEqual(check(man), [], 'build-fonts --check: pinned files, css, OFL, site identity (both surfaces)');
  const woff = readdirSync(join(DIR, 'fonts')).filter((n) => n.endsWith('.woff2')).sort();
  assert.deepEqual(woff, [...P.files.keys()].sort(), 'exactly the pinned files, no orphan');
  assert.ok(existsSync(join(DIR, 'fonts', 'OFL.txt')) && read('fonts/OFL.txt').includes('The Figtree Project Authors'), 'the OFL notice with Figtree\'s copyright');
  assert.ok(!read('fonts/OFL.txt').includes('Archivo'), 'Archivo has left');
});

test('every fallback face carries all four metric overrides; --body names them right after \'Figtree\' in BOTH stylesheets; --disp = var(--body)', () => {
  const fb = [...P.css.matchAll(/@font-face\{font-family:'(Figtree Fallback[^']*)';font-weight:([0-9 ]+);([^}]*)\}/g)];
  assert.deepEqual(fb.map((m) => `${m[1]}|${m[2]}`), ['Figtree Fallback|400 550', 'Figtree Fallback|600 800', 'Figtree Fallback Roboto|400 550', 'Figtree Fallback Roboto|600 800'],
    'Arial / Arial Bold + Roboto / Roboto Bold: regular and bold bands, so weights are real, never synthesized');
  for (const [, name, , body] of fb) for (const o of ['size-adjust', 'ascent-override', 'descent-override', 'line-gap-override']) assert.match(body, new RegExp(`${o}:[0-9.]+%`), `${name}: ${o}`);
  for (const f of SHEETS) {
    const css = read(f);
    assert.match(css, /--body:'Figtree','Figtree Fallback','Figtree Fallback Roboto',system-ui,-apple-system,'Segoe UI',sans-serif;/, `${f}: ONE family — Figtree, its fallbacks right after it`);
    assert.match(css, /--disp:var\(--body\);/, `${f}: --disp is the same family (every rule keeps its token and weight)`);
    assert.doesNotMatch(css, /Archivo|Söhne/, `${f}: Archivo and the never-loaded Söhne leave every stack`);
  }
});

test('preload ⇔ the manifest\'s critical set, on BOTH entry pages (as=font, type=font/woff2, crossorigin), before the stylesheets; the font heads are identical', () => {
  assert.deepEqual(P.preload, ['fonts/figtree-latin.8330490a01.woff2'], 'the latin subset only (Spanish UI)');
  const heads = PAGES.map((page) => {
    const links = linksOf(read(page));
    const pre = links.filter((l) => attr(l, 'rel') === 'preload');
    assert.deepEqual(pre.map((l) => attr(l, 'href')), P.preload, `${page}: preload = the manifest's set`);
    for (const l of pre) { assert.equal(attr(l, 'as'), 'font'); assert.equal(attr(l, 'type'), 'font/woff2'); assert.ok(/\bcrossorigin\b/.test(l), `${page}: crossorigin`); }
    const iPre = links.indexOf(pre[0]);
    const sheets = links.filter((l) => attr(l, 'rel') === 'stylesheet');
    assert.deepEqual(sheets.map((l) => attr(l, 'href')), ['./portal-fonts.css', page === 'index.html' ? './styles.css' : './aceptar.css'], `${page}: the self-hosted font css, then the page's own`);
    for (const s of sheets) assert.ok(iPre < links.indexOf(s), `${page}: the preload precedes ${attr(s, 'href')}`);
    return links.filter((l) => /rel="(preload|preconnect)"|portal-fonts\.css/.test(l)).join('\n');
  });
  assert.equal(heads[0], heads[1], 'the two entry pages carry the same font head');
});

test('CSP: style-src \'self\' and font-src \'self\' (tightened, nothing widened); script-src keeps the Firebase SDK host', () => {
  assert.deepEqual(dir('style-src'), ["'self'"]);
  assert.deepEqual(dir('font-src'), ["'self'"]);
  assert.ok(dir('script-src').includes('https://www.gstatic.com'), 'the SDK import still loads');
});

test('/fonts/*.woff2 — and ONLY the hashed woff2 — is immutable', () => {
  const toml = read('netlify.toml');
  const blocks = [...toml.matchAll(/\[\[headers\]\]\s*\n\s*for = "([^"]+)"\s*\n\s*\[headers\.values\]([\s\S]*?)(?=\n\[\[|\n#|$)/g)].map((m) => [m[1], m[2]]);
  const imm = blocks.filter(([, v]) => /immutable/.test(v)).map(([f]) => f);
  assert.deepEqual(imm, ['/fonts/*.woff2'], 'one immutable rule, on the hashed files only (OFL.txt / portal-fonts.css keep the default)');
  assert.match(blocks.find(([f]) => f === '/fonts/*.woff2')[1], /Cache-Control = "public, max-age=31536000, immutable"/);
});

// the Firebase Auth REST hosts the SDK may call; one is preconnected ONLY when the §3.1 trace shows it before the useful paint
const AUTH_HOSTS = ['https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com'];
const origins = () => JSON.parse(read('perf/portal.origins.json'));

test('preconnects: www.gstatic.com + the Functions origin (tied to their source constants) + exactly the trace-admitted auth hosts, both pages, each crossorigin', () => {
  const sdkOrigin = new URL(/from '(https:\/\/www\.gstatic\.com\/[^']+)'/.exec(read('firebase.js'))[1]).origin;
  const base = (f) => new URL(/const BASE = '([^']+)'/.exec(read(f))[1]).origin;
  assert.equal(base('api.js'), base('aceptar-boot.js'), 'one Functions origin');
  const auth = origins().admitted.filter((o) => AUTH_HOSTS.includes(o));
  const want = [sdkOrigin, base('api.js'), ...auth].sort();
  for (const page of PAGES) {
    const pc = linksOf(read(page)).filter((l) => attr(l, 'rel') === 'preconnect');
    assert.deepEqual(pc.map((l) => attr(l, 'href')).sort(), want, `${page}: exactly the SDK origin + the Functions origin`);
    for (const l of pc) assert.ok(/\bcrossorigin\b/.test(l), `${page}: ${attr(l, 'href')} needs crossorigin (CORS module / fetch pool)`);
  }
});

// P2 — the §4 rendered-font census (portal-fonts.cdp.mjs, heavy slot; FF-same at the first view×theme, every repeat identical): gate (b)
// has a verdict for EVERY primary declaration × every weight a --disp rule requests, none is FAIL, the latin subset is COVERED at both
// requested weights, and every §4 state is in it (P-crop only with the dish-photos B tip)
// the newer panes (PLAN-portal-fonts-census-gaps-r0 §1, advisor 11-16), answered by the lanes' REAL cores. Extras is NOT here: it is dark
// (catalog/platform-structure.js EXTRAS_CATALOG = false) — its state joins with the commit that turns the page on
const CORE = ['IN-inicio', 'V-rend', 'V-detail', 'C-calif', 'C-filters', 'C-earlier', 'M-ofertas', 'M-builder', 'M-review', 'M-detail', 'N-envio',
  'M-builder-bogo', 'M-review-bogo'];   // owed 2 (advisor 11-18): the 2×1 builder / review draw the dishes (marketing-builder.js:133/195/540)
test('the committed census (platform/fonts/census/portal.census.json): gate (b) per declaration × requested weight, every state', () => {
  const c = JSON.parse(readFileSync(join(DIR, '..', 'platform/fonts/census/portal.census.json'), 'utf8'));
  // the census must have MEASURED the hosted face — a record of the previous face is stale evidence (the subsets' ranges can start
  // alike, so a range match alone would pass it): re-captured in the heavy slot (portal-fonts.cdp.mjs) after every face change
  const hosted = Object.keys(man.surfaces.portal.families);
  assert.deepEqual([...new Set(c.gateB.map((x) => x.family))], hosted, `🔴 the census measured ${[...new Set(c.gateB.map((x) => x.family))]} but the portal hosts ${hosted} — re-capture it (heavy slot)`);
  assert.ok(c.repeats >= 3 && c.repeatsAgree === true, 'three repeats, identical');
  // Codex #105 r2 (advisor ruling 11-16): no core THREW in any state; every core state showed a value from the answer its OWN data
  // function served; every state carries its `unserved` calls (an empty array, never absent); and every unserved section whose
  // real-data render is measured nowhere in this record is in «owed» — no silent hole
  for (const k of ['threw', 'unserved', 'served', 'rendered', 'data', 'unservedSections']) {
    assert.ok(c[k] && typeof c[k] === 'object', `🔴 the census record carries no measured ${k} (re-capture with the fixed tool)`);
    assert.deepEqual(Object.keys(c[k]).sort(), Object.keys(c.states).sort(), `a ${k} entry for exactly every state`);
  }
  for (const [s, t] of Object.entries(c.threw)) assert.deepEqual(t, [], `🔴 ${s}: a core threw during the capture: ${JSON.stringify(t)}`);
  for (const [s, u] of Object.entries(c.unserved)) assert.ok(Array.isArray(u), `${s}: unserved is a list`);
  for (const s of CORE) {
    const d = c.data[s];
    assert.ok(d && typeof d.fn === 'string' && typeof d.shown === 'string' && d.shown.length > 0, `🔴 ${s}: no served value recorded on the page`);
    assert.ok(!c.unserved[s].includes(d.fn), `🔴 ${s}: its own data function ${d.fn} went unserved`);
  }
  assert.ok(Array.isArray(c.owed), '🔴 the census record carries no «owed» list');
  assert.ok(c.notes && /FAILURE pane/.test(c.notes['N-envio'] || ''), '🔴 the record notes that N-envio measures the map FAILURE pane (advisor 11-18: the ready pane is unreachable off the production origin)');
  assert.deepEqual(c.owed, [], '🔴 a section is owed: its real-data render is measured nowhere (owed 2, advisor 11-18: none may stay owed)');
  // Codex #105 r3: measured only on POSITIVE evidence in the measuredIn state's own record — it was served the function (2xx), never
  // went without it, and rendered that very section (its root measured on that state's pane); an existing state alone proves nothing
  const measured = (x) => x.section !== null && x.measuredIn !== null && !!c.states[x.measuredIn] && !c.unserved[x.measuredIn].includes(x.fn)
    && c.served[x.measuredIn].includes(x.fn) && c.rendered[x.measuredIn][x.section] === true;
  for (const [s, xs] of Object.entries(c.unservedSections)) {
    assert.deepEqual([...new Set(xs.map((x) => x.fn))].sort(), [...c.unserved[s]].sort(), `${s}: a section entry for exactly every unserved function`);
    for (const x of xs) assert.equal(c.owed.some((o) => o.fn === x.fn && o.section === x.section), !measured(x), `${s} ${x.fn} «${x.section}»: in «owed» exactly when its real-data render is measured nowhere`);
  }
  const weights = new Set();
  for (const f of SHEETS) for (const m of read(f).matchAll(/\{([^{}]*font-family\s*:\s*var\(--disp\)[^{}]*)\}/g)) for (const x of m[1].matchAll(/font-weight\s*:\s*(\d{3})/g)) weights.add(Number(x[1]));
  assert.deepEqual([...weights].sort(), [750, 800], 'the weights --disp rules request (the census is keyed on exactly these)');
  const subsets = parseBaseline(loadBaseline('portal', man).css);
  for (const s of subsets) for (const w of weights) {
    const v = c.gateB.filter((x) => x.weight === w && s.unicodeRange.startsWith(x.raw.slice(0, 12)));
    assert.equal(v.length, 1, `${s.subset} × ${w}: one verdict`);
    assert.ok(!/^FAIL/.test(v[0].verdict), `${s.subset} × ${w}: ${v[0].verdict}`);
  }
  for (const w of weights) assert.ok(c.gateB.some((x) => x.weight === w && x.verdict === 'covered' && /^U\+0000-00FF/.test(x.raw)), `latin × ${w} is covered by a painted codepoint`);
  const want = ['L-login', 'L-error', 'I-email', 'I-busy', 'I-busy-retry', 'I-busy-fallback', 'I-password', 'I-reset-sent', 'I-error', 'I-invalid',
    'P-editor', 'P-drawer', 'P-review', 'P-receipt', 'P-conflict', 'P-readonly', 'A-drawer', 'S-list', 'S-detail', 'Z-pause', 'E-devices', 'E-unlink',
    'V-ventas', 'T-team', 'T-invite', 'T-edit', 'T-sent', 'T-remove', ...(existsSync(join(DIR, 'photo.js')) ? ['P-crop'] : []),
    ...CORE];
  assert.deepEqual(Object.keys(c.states).sort(), want.sort(), 'every §4 state is in the census');
});

// P2 — the §3.1 real-SDK origin trace (portal-origins.cdp.mjs --write, heavy slot) recorded perf/portal.origins.json: the preconnect
// set IS its admitted set, it ran the SDK firebase.js imports from the pinned bytes, and nothing it admitted is an excluded origin.
test('the trace-ratified preconnect set (perf/portal.origins.json)', () => {
  const rec = origins();
  for (const page of PAGES) {
    const pc = linksOf(read(page)).filter((l) => attr(l, 'rel') === 'preconnect').map((l) => attr(l, 'href')).sort();
    assert.deepEqual(pc, [...rec.admitted].sort(), `${page}: preconnects = the trace's admitted set`);
  }
  assert.equal(rec.sdkVersion, /firebasejs\/([0-9.]+)\//.exec(read('firebase.js'))[1], 'the trace ran the SDK firebase.js imports');
  const pin = JSON.parse(readFileSync(join(DIR, '..', 'platform/perf/sdk/firebasejs', rec.sdkVersion, 'sdk.pin.json'), 'utf8'));
  assert.deepEqual(rec.sdkFiles, pin.files.map(({ name, sha256, bytes }) => ({ name, sha256, bytes })), 'the trace ran the PINNED SDK bytes');
  assert.ok(rec.repeats >= 3 && ['T1', 'T2', 'T3', 'T4'].every((t) => rec.states[t] && rec.states[t].runs.length === rec.repeats), 'every boot state, every repeat');
  for (const o of rec.admitted) assert.ok(!/fonts\.(googleapis|gstatic)\.com|storage\.googleapis\.com|firebaseio\.com/.test(o), `excluded origin admitted: ${o}`);
  for (const o of rec.admitted) assert.ok(['T2', 'T4'].some((t) => rec.states[t].runs.every((r) => r.origins.some((x) => x.origin === o && x.beforeMarker))), `${o}: admitted only on T2/T4 evidence before the marker, every repeat`);
  assert.ok(!/AIza/.test(read('perf/portal.origins.json')), 'the record carries no api key');
});

// advisor 11-13 (Figtree r0 Q1): the dish-photo preview card mirrors the CUSTOMER ORDER PAGE truthfully, its type included (DM Sans / Playfair,
// beside the .phoprice gold that portal-no-amber exempts), and the section ids read in monospace. These are the ONLY font-family literals
// outside the --disp / --body tokens: a deliberate exemption, pinned so no font sweep «fixes» it. Revisit when the old forms retire or the
// owner answers the gold question.
test('the font-family literals outside the tokens are EXACTLY the preview card\'s and .secnmid\'s (the deliberate exemption)', () => {
  const css = read('styles.css');
  const lits = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const fam = /font-family:\s*([^;}]+)/.exec(m[2]);
    if (fam && !/var\(--(disp|body)\)|^inherit$/.test(fam[1].trim())) lits.push([m[1].trim(), fam[1].trim()]);
  }
  assert.deepEqual(lits, [
    // the Anuncio hero's handwritten captions (owner-approved delta art, aria-hidden): a script stack until the self-hosted Caveat lands (owner's yes pending)
    ['.mk5a-vhcap', "'Caveat','Bradley Hand','Segoe Script','Noteworthy',cursive"],
    ['.secnmid', 'ui-monospace,SFMono-Regular,Menlo,monospace'],
    ['.phoname', "'DM Sans',system-ui,sans-serif"],
    ['.phoname.phoh', "'Playfair Display',Georgia,serif"],
    ['.phoprice', "'DM Sans',system-ui,sans-serif"],
    ['.rs .rs-mono', 'ui-monospace,SFMono-Regular,Menlo,monospace'],   // G6 «Restaurantes»: the brand id, same purpose as .secnmid (advisor 12-04)
  ], '🔴 the only literal families: the preview card (the customer page\'s type), the section ids and the brand id');
});
