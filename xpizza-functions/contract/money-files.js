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
 *   • index.html's money is NOT hashed here — it is covered by money-html.js, which raw-byte hashes the ENTIRE bytes
 *     of every tracked xpizza-driver/*.html (owner decision 2026-12-06, whole-file taken literally; Codex #689).
 *     index.html is an ALLOWED importer here.
 *   • pay-rate.js (money, loaded as a UMD <script>, not an ES import) is pinned by the C vendored-sha (money-purity.js).
 *
 * FAIL CLOSED: a pinned module missing on disk; a NEW file importing a money module (directly OR transitively, so a
 * barrel re-export is caught) that is neither pinned nor an excused non-production tool; a DYNAMIC import() with a
 * non-literal source; a driver source file that cannot be parsed (its imports can't be verified).
 *
 * IMPORT DISCOVERY uses a real parse (acorn): ImportDeclaration, Export…From, ExportAll…From, and ImportExpression.
 * Sources are compared by DECODED basename (acorn resolves `.` etc.), so comment-in-specifier, quoted import
 * names, export-from, and escaped spellings are all recognized — the regex forms Codex #678 bypassed. Module hashing
 * is still raw-byte (no AST), the one sound way to freeze content.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const acorn = require('acorn');
const { execFileSync } = require('child_process');

const DRV = path.join(__dirname, '..', '..', 'xpizza-driver');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// The money JS modules, pinned by RAW-BYTE sha (the pins live in money-freeze.pins.json, sha-verified by the guard).
// cash-helpers.js = the pure money math; single-order-view/stacked-view/driver-complete/xpizza-delivery = its importers.
// driver-feed.js is NOT an importer — it is the runtime money PRODUCER: its buildAllOrders() builds the ordersMap and
// computeReadiness() the readiness gate that cash-helpers.computeShiftCash/collectionFor consume, so a change to its
// output changes cashOwed without touching any importer (Codex #703/#704: a `publish()→{}` mutant moved cashOwed
// 350→0 while every other lock stayed green). Whole-content hashing it closes that producer gap.
const MONEY_MODULES = [
  'cash-helpers.js', 'single-order-view.js', 'stacked-view.js', 'driver-complete.js', 'xpizza-delivery.js',
  'driver-feed.js',
];
const MONEY_BASENAMES = new Set(MONEY_MODULES);

// index.html imports money modules but its money is covered by money-html.js (whole-file) → ALLOWED, not hashed here.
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

// Parse one driver source file and return the DECODED basenames it imports (static import/export-from/export-all-from
// + dynamic import() with a literal source), whether it has a non-literal dynamic import (fail-closed), and whether it
// failed to parse at all (fail-closed — an unparseable file's imports can't be verified). acorn resolves `.` and
// any other escapes in the source string, so escaped spellings resolve to the same basename.
function parseImports(code) {
  let ast = null; let parseError = null;
  for (const sourceType of ['module', 'script']) {
    try {
      ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType, allowHashBang: true, allowReturnOutsideFunction: true });
      parseError = null; break;
    } catch (e) { parseError = e.message; }
  }
  const sources = new Set();
  let dynamicNonLiteral = false;
  if (ast) (function walk(n) {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { for (const c of n) walk(c); return; }
    if (n.type === 'ImportDeclaration' || n.type === 'ExportNamedDeclaration' || n.type === 'ExportAllDeclaration') {
      if (n.source && typeof n.source.value === 'string') sources.add(basename(n.source.value));
    } else if (n.type === 'ImportExpression') {
      if (n.source && n.source.type === 'Literal' && typeof n.source.value === 'string') sources.add(basename(n.source.value));
      else dynamicNonLiteral = true;   // import(expr) — can't verify the target statically
    }
    for (const k in n) if (k !== 'type') walk(n[k]);
  })(ast);
  return { sources, dynamicNonLiteral, parseError };
}

// Every tracked driver .js/.mjs (minus tests) whose imports reach a money module — DIRECTLY or TRANSITIVELY, so a
// barrel that re-exports a money module (and anything importing that barrel) is caught. index.html (.html) is handled
// OUTSIDE this scan (the slice freeze + the region-content hash) and is an ALLOWED importer. A non-literal dynamic
// import or an unparseable file is a fail-closed problem.
function scanImporters() {
  const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: DRV }).toString('utf8').trim();
  // -z: NUL-delimited, names VERBATIM (git octal-quotes non-ASCII / special names without it, so a module named
  // e.g. envío.js would be mis-read). Split on NUL, NO trimming — byte-exact names.
  const files = execFileSync('git', ['ls-files', '-z', 'xpizza-driver/'], { cwd: repo, maxBuffer: 64 * 1024 * 1024 })
    .toString('utf8').split('\u0000').filter(Boolean)
    .filter((p) => /\.(js|mjs)$/.test(p) && !/\.test\.js$/.test(p));
  const graph = new Map();   // basename -> { name, sources:Set<basename> }
  const dynamicProblems = []; const parseProblems = [];
  let moneyEdgeCount = 0;    // real import edges whose source is a money module — liveness proof (not a no-op scan)
  for (const rel of files) {
    const name = rel.replace(/^xpizza-driver\//, '');
    const { sources, dynamicNonLiteral, parseError } = parseImports(fs.readFileSync(path.join(DRV, name), 'utf8'));
    if (parseError) parseProblems.push(`${name}: could not be parsed as a module or script (${parseError}) — its imports can't be verified (fail closed)`);
    if (dynamicNonLiteral) dynamicProblems.push(`${name}: a dynamic import() with a non-literal source — can't statically verify it is not a money module (fail closed)`);
    for (const s of sources) if (MONEY_BASENAMES.has(s)) moneyEdgeCount += 1;
    graph.set(basename(name), { name, sources });   // flat driver tree; a basename collision only over-taints
  }
  // Transitive taint: seed with the money modules, then add any file importing something already tainted, to fixpoint.
  const tainted = new Set(MONEY_MODULES);
  for (let changed = true; changed;) {
    changed = false;
    for (const [bn, { sources }] of graph) {
      if (tainted.has(bn)) continue;
      for (const s of sources) if (tainted.has(s)) { tainted.add(bn); changed = true; break; }
    }
  }
  const importers = [...tainted].filter((bn) => !MONEY_BASENAMES.has(bn)).sort();   // tainted files beyond the seed
  return { importers, dynamicProblems, parseProblems, parsed: files.length, moneyEdgeCount };
}

// The live importer set must be a SUBSET of {money modules} ∪ {allowed: index.html} ∪ {excused non-production}.
function importerProblems() {
  const { importers, dynamicProblems, parseProblems, parsed, moneyEdgeCount } = scanImporters();
  const allowed = new Set([...MONEY_BASENAMES, ...ALLOWED_IMPORTERS, ...Object.keys(EXCUSED_IMPORTERS)]);
  const problems = [...dynamicProblems, ...parseProblems];
  for (const f of importers) if (!allowed.has(f)) {
    problems.push(`${f} imports a money module (directly or transitively via a re-export) but is neither pinned (add it to MONEY_MODULES) nor excused (non-production) — a new money importer must be reviewed`);
  }
  return { importers, problems, parsed, moneyEdgeCount };
}

function buildMoneyFilesLock() {
  const { hashes, missing } = moduleHashes();
  const imp = importerProblems();
  const problems = [
    ...missing.map((m) => `money module missing on disk (deleted/renamed?): ${m}`),
    ...imp.problems,
  ];
  return { modules: MONEY_MODULES, hashes, importers: imp.importers, problems, parsed: imp.parsed, moneyEdgeCount: imp.moneyEdgeCount };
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
