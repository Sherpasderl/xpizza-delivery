/* money-purity.js — the PURITY + FILE-INVENTORY lock (C) for the driver freeze retirement.
 *
 * Migrates (does NOT drop) the two offset-independent checks the old slice2 region freeze carried that are
 * unrelated to the region apparatus (PLAN-2f-retire-driver-freezes-r1 §"Keep"):
 *
 *   1. NEW-MODULE PURITY — the FULL `assertPure` logic from the retired slice2-freeze.guard (2f removal), verbatim: the two pure
 *      view modules may use ONLY allowlisted named imports (no default/namespace/side-effect/dynamic import, no
 *      require) and must carry NO DOM / Firebase / global / IO / nondeterminism token in their code. These
 *      modules import cash-helpers money renderers (collectionFor/paymentRowHtml/queuePayHtml), so a rewiring or
 *      an impurity sneaking in is money-relevant — hence it belongs with the money locks. Offset-independent:
 *      reads the two files from disk, no markers, no line offsets, no baseline commit.
 *
 *   2. FILE INVENTORY — "no driver file deleted/renamed; adds on an allowlist." Offset- AND baseline-independent:
 *      the sanctioned PRODUCTION-source set (non-test .js + .html under xpizza-driver/) is pinned here as DATA
 *      (captured at the retirement tip 71166b82e). The live tracked set must equal it EXACTLY — a deleted or
 *      renamed module (money code vanishing or moving to an unpinned path = a silent coverage hole) and a NEW
 *      production module (money code that could land in an unguarded file) each trip the guard → re-review.
 *      It deliberately makes NO per-module money-vs-not CALL (that is the coverage inventory + advisor open
 *      question #1, e.g. pay-rate.js); it only forces every production-file add/delete/rename through review.
 *      NEW *.test.js files stay free (not production source). Mirrors slice2's ALLOWED_ADDS posture without any
 *      marker/restore/offset machinery.
 *
 * Analysis module (like money-files.js): it REPORTS; the guard (money-freeze.guard.test.js)
 * asserts the report is clean and pins it. `node contract/money-purity.js` prints a human summary.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const DRV = path.join(__dirname, '..', '..', 'xpizza-driver');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// ── Byte-vendored money mirrors: files whose money code is carried byte-identical from a canonical source and
// cannot be pinned by A's `module#name` AST (pay-rate.js is a UMD IIFE — its reader/writer functions
// rateCentsInEffect/shiftEarningsCents/validEntry/writableEntry are nested in the factory, not top-level
// bindings). Pin the whole file by sha (advisor 2026-11-24: driver pay is money; cover its reader/writer fns).
// This is NOT redundant with xpizza-functions/pay-rate.test.js: that guard fails on DRIFT from the canonical
// copy, but a money-math change synced across all three copies passes it silently — this pin makes any content
// change to the driver copy trip the money lock for re-review (a different risk, so rule 6c is satisfied).
const VENDORED_SHA = {
  'xpizza-driver/pay-rate.js': 'd2cbcc84a6847d0931c9d5ae900847e4d93c8152985003b2fda4eb41df979420',
};

// ── Part 1: purity, ported VERBATIM from the retired slice2-freeze.guard (IMPORT_ALLOWLIST + IMPURITY + assertPure).
// The allowlist is a permission SUPERSET (e.g. driverGreeting stays permitted though currently unused) — kept
// identical to the old freeze so the proof gate can show the new guard is equivalent, not stricter, first.
const IMPORT_ALLOWLIST = {
  'overview-map.js': {},   // imports NOTHING
  'stacked-view.js': {
    './single-order-view.js': new Set(['navTarget', 'wazeHref', 'mapsHref', 'brandLabel', 'waPhone', 'itemLines']),
    './brand-helpers.js': new Set(['brandMeta', 'driverGreeting']),
    './order-helpers.js': new Set(['displayOrderLabel']),
    './cash-helpers.js': new Set(['collectionFor', 'paymentRowHtml', 'queuePayHtml']),
  },
};
const PURE_MODULES = Object.keys(IMPORT_ALLOWLIST);

const IMPURITY = [
  /\bdocument\b/, /\bwindow\b/, /\bglobalThis\b/, /\bself\b/, /\bfirebase\b/,
  /\blocalStorage\b/, /\bsessionStorage\b/, /\bindexedDB\b/, /\bfetch\s*\(/, /\bXMLHttpRequest\b/,
  /\bgetElementById\b/, /\bquerySelector\b/, /\baddEventListener\b/, /\.innerHTML\b/, /\bappendChild\b/,
  /\bXPD\b/, /\bDate\s*\.\s*now\b/, /\bMath\s*\.\s*random\b/, /\bnew\s+Date\b/,
  /\bsetTimeout\b/, /\bsetInterval\b/, /\bimport\s*\(/, /\brequire\s*\(/,
];

// Returns the list of purity problems for one module (empty = pure). Same assertions as slice2's assertPure,
// re-expressed as collected problems so this stays an analysis module (the guard turns a non-empty list RED).
function purityProblems(file) {
  const problems = [];
  let src;
  try { src = fs.readFileSync(path.join(DRV, file), 'utf8'); }
  catch { return [`${file}: cannot read (deleted/renamed?)`]; }
  if (/^\s*import\s+[A-Za-z_$]/m.test(src)) problems.push(`${file}: default/namespace import is not allowed`);
  if (/^\s*import\s+['"]/m.test(src)) problems.push(`${file}: side-effect import is not allowed`);
  if (/\bimport\s*\(/.test(src)) problems.push(`${file}: dynamic import() is not allowed`);
  if (/\brequire\s*\(/.test(src)) problems.push(`${file}: require() is not allowed`);
  const allow = IMPORT_ALLOWLIST[file];
  const re = /import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const names = m[1].split(',').map((s) => s.trim()).filter(Boolean);
    const mod = m[2];
    if (!allow[mod]) { problems.push(`${file}: import from a non-allowlisted module: ${mod}`); continue; }
    for (const n of names) if (!allow[mod].has(n)) problems.push(`${file}: import "${n}" from ${mod} not allowlisted`);
  }
  const codeLines = src.split('\n').filter((line) => {
    const s = line.trim();
    return !(s.startsWith('//') || s.startsWith('/*') || s.startsWith('*') || s === '*/' || s.startsWith('*/'));
  });
  for (const rx of IMPURITY) if (rx.test(codeLines.join('\n'))) problems.push(`${file}: impurity token ${rx.source}`);
  return problems;
}

// ── Part 2: file inventory. The sanctioned PRODUCTION source set, pinned as DATA at the retirement tip. git
// ls-files resolves renames/deletes/adds for us (a rename shows as old-gone + new-present → both trip). Repo-
// relative paths exactly as `git ls-files` prints them.
const PINNED_PRODUCTION = [
  'xpizza-driver/brand-helpers.js',
  'xpizza-driver/build-sync.js',   // PLAN-driver-min-version-gate A+C: the build report + self-heal (no money)
  'xpizza-driver/capture-earnings.mjs',
  'xpizza-driver/cash-helpers.js',
  'xpizza-driver/delivery-pin.js',
  'xpizza-driver/driver-complete.js',
  'xpizza-driver/driver-feed.js',
  'xpizza-driver/index.html',
  'xpizza-driver/native-location.js',
  'xpizza-driver/native-push.js',
  'xpizza-driver/nav-view.js',
  'xpizza-driver/onboarding-helpers.js',
  'xpizza-driver/order-helpers.js',
  'xpizza-driver/overview-map.js',
  'xpizza-driver/pay-rate.js',
  'xpizza-driver/postact-route.js',
  'xpizza-driver/practica-fixture.js',
  'xpizza-driver/single-order-view.js',
  'xpizza-driver/stack-validity.js',
  'xpizza-driver/stacked-view.js',
  'xpizza-driver/stacking-helpers.js',
  'xpizza-driver/sw.js',
  'xpizza-driver/tab-bar-view.js',
  'xpizza-driver/time-format.js',
  'xpizza-driver/xpizza-delivery.js',
];

// Known tracked-file extensions under xpizza-driver/ (code/markup + assets). A NEW extension outside this set could
// carry money code unclassified, so the inventory fails closed on it (Codex #676: the inventory missed .mjs).
const KNOWN_EXT = new Set(['js', 'mjs', 'html', 'css', 'woff2', 'png', 'svg', 'wav', 'json', 'sh', 'md', 'txt']);
// production SOURCE = code/markup that can carry money logic: .js/.mjs/.html (css is visual-only; a money .css would
// be an ADD → caught as a stray extension review). Codex #676: .mjs was missing (capture-earnings.mjs).
const SOURCE_RE = /\.(js|mjs|html)$/;

function tracked() {
  const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: DRV }).toString('utf8').trim();
  const out = execFileSync('git', ['ls-files', 'xpizza-driver/'], { cwd: repo, maxBuffer: 64 * 1024 * 1024 })
    .toString('utf8').split('\n').map((s) => s.trim()).filter(Boolean);
  return { repo, out };
}
function liveProductionSet() {
  return tracked().out.filter((p) => SOURCE_RE.test(p) && !/\.test\.js$/.test(p)).sort();
}

function inventoryProblems() {
  const { repo, out } = tracked();
  const live = out.filter((p) => SOURCE_RE.test(p) && !/\.test\.js$/.test(p)).sort();
  const pinned = new Set(PINNED_PRODUCTION);
  const liveSet = new Set(live);
  const missing = PINNED_PRODUCTION.filter((p) => !liveSet.has(p));   // deleted or renamed-away (git view)
  const stray = live.filter((p) => !pinned.has(p));                   // added (or renamed-to) — needs re-review
  // on-disk existence (Codex #676): a pinned file tracked by git but absent from the worktree must fail, not pass.
  const absent = PINNED_PRODUCTION.filter((p) => !fs.existsSync(path.join(repo, p)));
  // unknown extension (Codex #676): any tracked driver file whose extension is outside KNOWN_EXT — classify first.
  const unknownExt = out.filter((p) => {
    const b = p.replace(/^.*\//, '');
    if (b.startsWith('.')) return false;                             // dotfiles (.gitignore) are known
    const dot = b.lastIndexOf('.');
    return !KNOWN_EXT.has(dot === -1 ? '' : b.slice(dot + 1));
  });
  return { missing, stray, absent, unknownExt, count: live.length };
}

// Byte-vendored money mirrors: each pinned file's current sha must equal its pin.
function vendoredProblems() {
  const problems = [];
  for (const [repoPath, pin] of Object.entries(VENDORED_SHA)) {
    const rel = repoPath.replace(/^xpizza-driver\//, '');
    let bytes;
    try { bytes = fs.readFileSync(path.join(DRV, rel)); }
    catch { problems.push(`vendored: ${repoPath} missing (deleted/renamed?)`); continue; }
    const got = sha256(bytes);
    if (got !== pin) problems.push(`vendored: ${repoPath} content changed (sha ${got.slice(0, 12)} ≠ pinned ${pin.slice(0, 12)}) — a money-math change to a vendored pay mirror needs re-review`);
  }
  return problems;
}

function buildPurityReport() {
  const impurity = {};
  for (const f of PURE_MODULES) impurity[f] = purityProblems(f);
  const inv = inventoryProblems();
  const vendored = vendoredProblems();
  const problems = [
    ...PURE_MODULES.flatMap((f) => impurity[f]),
    ...inv.missing.map((p) => `inventory: pinned production file missing (deleted/renamed): ${p}`),
    ...inv.stray.map((p) => `inventory: production file not on the pinned allowlist (new/renamed → re-review): ${p}`),
    ...inv.absent.map((p) => `inventory: pinned production file not on disk (worktree deletion?): ${p}`),
    ...inv.unknownExt.map((p) => `inventory: tracked driver file with an unclassified extension (classify before it ships unguarded): ${p}`),
    ...vendored,
  ];
  return { pureModules: PURE_MODULES, impurity, inventory: inv, vendored, problems };
}

module.exports = { buildPurityReport, purityProblems, inventoryProblems, vendoredProblems, PURE_MODULES, PINNED_PRODUCTION, VENDORED_SHA, IMPORT_ALLOWLIST, IMPURITY };

if (require.main === module) {   // `node contract/money-purity.js` → a human summary (not the guard)
  const r = buildPurityReport();
  console.log(JSON.stringify({
    pureModules: r.pureModules,
    impurityProblems: r.pureModules.flatMap((f) => r.impurity[f]),
    inventory: { tracked: r.inventory.count, pinned: PINNED_PRODUCTION.length, missing: r.inventory.missing, stray: r.inventory.stray, absent: r.inventory.absent, unknownExt: r.inventory.unknownExt },
    vendored: { pinned: Object.keys(VENDORED_SHA), problems: r.vendored },
    problems: r.problems,
  }, null, 2));
}
