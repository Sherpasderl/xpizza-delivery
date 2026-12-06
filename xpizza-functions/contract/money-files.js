/* money-files.js — the whole-content MONEY FILE lock for the driver app (money-freeze, rebuilt per Codex #676).
 *
 * Codex #676 proved the SELECTIVE locks (the old A surface list / B binding closure) unsound BY CONSTRUCTION: any
 * hand-picked surface list or binding graph leaves an edge — a missed dependency/caller/gate, a top-level statement
 * the binding walk ignores (`computeShiftCash = () => ({cashOwed:0})`), an import alias / basename collision / a
 * re-export the resolver mis-maps. The sound replacement is WHOLE-CONTENT hashing: pin the RAW bytes of every file
 * that carries driver money code. No AST, no resolver, no normalization (a normalizer is itself a soundness hole),
 * nothing to fool — any byte change to a money module trips the guard.
 *
 * SCOPE (advisor ruling 2026-12-06): the money JS modules — cash-helpers.js (the pure money math) and every file
 * that imports it: single-order-view.js, stacked-view.js, driver-complete.js, xpizza-delivery.js (the SDK).
 *   • index.html's money (its inline <script>, full <style> and cuadre DOM) is NOT hashed here — it stays protected
 *     by the KEPT slice2/slice3 marker-region freeze (whole-file byte restoration — the sound original, which Codex
 *     confirmed catches the CSS-outside-markers and history/cutover cases). index.html is an ALLOWED importer.
 *   • pay-rate.js (money, loaded as a UMD <script>, not an ES import) is pinned by the C vendored-sha (money-purity.js).
 *
 * FAIL CLOSED: a pinned module missing on disk; a NEW file importing a money module that is neither pinned nor an
 * excused non-production tool; a DYNAMIC import() whose target can't be verified statically.
 *
 * Pure byte/text analysis of source on disk + `git ls-files`; no acorn/parse5, no DOM, no network.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const DRV = path.join(__dirname, '..', '..', 'xpizza-driver');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// The money JS modules, pinned by RAW-BYTE sha (the pins live in money-freeze.pins.json, sha-verified by the guard).
const MONEY_MODULES = [
  'cash-helpers.js', 'single-order-view.js', 'stacked-view.js', 'driver-complete.js', 'xpizza-delivery.js',
];
const MONEY_BASENAMES = new Set(MONEY_MODULES);

// index.html imports money modules but its money is covered by the KEPT slice freeze → ALLOWED, not hashed here.
const ALLOWED_IMPORTERS = new Set(['index.html']);
// Non-production importers: tracked driver source that imports a money module but never ships / is never loaded by
// the app, so it cannot change production money behaviour. Each carries a reason; a NEW importer not listed fails.
const EXCUSED_IMPORTERS = {
  'capture-earnings.mjs': 'non-production capture harness — a node script that WRITES a standalone screenshot HTML (no app runtime, Chrome only with --shoot); imports money modules solely to reproduce earnings fixtures, never served or bundled to the native app',
};

// Raw-byte sha of each money module; a pinned module missing on disk is a fail-closed problem.
function moduleHashes() {
  const hashes = {};
  const missing = [];
  for (const m of MONEY_MODULES) {
    const p = path.join(DRV, m);
    if (!fs.existsSync(p)) { missing.push(m); continue; }
    hashes[m] = sha256(fs.readFileSync(p));
  }
  return { hashes, missing };
}

const basename = (src) => src.replace(/[?#].*$/, '').replace(/^.*\//, '');   // strip ?query/#hash and any path prefix

// Every tracked driver source file (.js/.mjs/.html, minus tests) that imports a money module — static `… from '…'`,
// side-effect `import '…'`, or dynamic `import('…')` — matched by SOURCE BASENAME (conservative: query strings and
// relative prefixes stripped, so an alias or a different path to the same file still matches). A dynamic import with
// a NON-literal argument is recorded as a fail-closed problem (its target can't be verified statically).
function scanImporters() {
  const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: DRV }).toString('utf8').trim();
  const files = execFileSync('git', ['ls-files', 'xpizza-driver/'], { cwd: repo, maxBuffer: 64 * 1024 * 1024 })
    .toString('utf8').split('\n').map((s) => s.trim()).filter(Boolean)
    .filter((p) => /\.(js|mjs|html)$/.test(p) && !/\.test\.js$/.test(p));
  const importers = new Set();
  const dynamicProblems = [];
  const staticRe = /(?:^|[\s;])(?:import|export)\b[^'"]*?\bfrom\s*['"]([^'"]+)['"]/g;   // import/export … from '…'
  const sideEffectRe = /(?:^|[\s;])import\s*['"]([^'"]+)['"]/g;                          // import '…' (side-effect)
  const dynLiteralRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;                         // import('…')
  const dynAnyRe = /\bimport\s*\(/g;                                                     // any dynamic import(
  for (const rel of files) {
    const name = rel.replace(/^xpizza-driver\//, '');
    const code = fs.readFileSync(path.join(DRV, name), 'utf8');
    for (const re of [staticRe, sideEffectRe, dynLiteralRe]) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(code)) !== null) if (MONEY_BASENAMES.has(basename(m[1]))) importers.add(name);
    }
    const litCount = (code.match(dynLiteralRe) || []).length;
    const anyCount = (code.match(dynAnyRe) || []).length;
    if (anyCount > litCount) dynamicProblems.push(`${name}: a dynamic import() with a non-literal argument — can't statically verify it is not a money module (fail closed)`);
  }
  return { importers: [...importers].sort(), dynamicProblems };
}

// The live importer set must be a SUBSET of {money modules} ∪ {allowed: index.html} ∪ {excused non-production}.
function importerProblems() {
  const { importers, dynamicProblems } = scanImporters();
  const allowed = new Set([...MONEY_BASENAMES, ...ALLOWED_IMPORTERS, ...Object.keys(EXCUSED_IMPORTERS)]);
  const problems = [...dynamicProblems];
  for (const f of importers) if (!allowed.has(f)) {
    problems.push(`${f} imports a money module but is neither pinned (add it to MONEY_MODULES) nor excused (non-production) — a new money importer must be reviewed`);
  }
  return { importers, problems };
}

function buildMoneyFilesLock() {
  const { hashes, missing } = moduleHashes();
  const imp = importerProblems();
  const problems = [
    ...missing.map((m) => `money module missing on disk (deleted/renamed?): ${m}`),
    ...imp.problems,
  ];
  return { modules: MONEY_MODULES, hashes, importers: imp.importers, problems };
}

module.exports = {
  buildMoneyFilesLock, moduleHashes, scanImporters, importerProblems,
  MONEY_MODULES, ALLOWED_IMPORTERS, EXCUSED_IMPORTERS,
};

if (require.main === module) {   // `node contract/money-files.js` → a human summary (not the guard)
  const r = buildMoneyFilesLock();
  console.log(JSON.stringify({
    modules: r.modules, importers: r.importers, problems: r.problems,
    hashes: Object.fromEntries(Object.entries(r.hashes).map(([k, v]) => [k, v.slice(0, 12)])),
  }, null, 2));
}
