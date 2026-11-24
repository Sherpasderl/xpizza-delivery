/* money-closure.js — the computed, binding-aware MONEY dependency closure for the driver app.
 *
 * Replaces the offset-based slice2/slice3 index.html region freezes' MONEY coverage with a lock that is
 * offset-independent and transitive (Codex #295 P1): from a set of money ROOTS it follows referenced
 * bindings — constants, callbacks, aliases, and IMPORTED implementations — across the driver modules, and
 * returns the reachable money membership + each member's normalized-AST hash. The guard pins both.
 *
 * Fail-closed: an unresolved root, an import to a module we don't load, or an imported name that isn't a
 * real export, each FAILS (never a silent skip). Reference edges are collected CONSERVATIVELY (any used
 * identifier that matches a known top-level/imported binding is an edge), so the closure over-includes
 * rather than under-includes — a freeze must never miss a real dependency.
 *
 * Reuses the repo's acorn (xpizza-functions/node_modules) + parse5 (for index.html inline <script type=module>).
 * Pure analysis of source on disk; no DOM, no network.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const acorn = require('acorn');
const parse5 = require('parse5');

const DRV = path.join(__dirname, '..', '..', 'xpizza-driver');

// The money-MATH ROOTS (money-surface-inventory.md ⬤, the PURE cash-helpers module). "module#name"; the closure
// seeds here and follows referenced bindings TRANSITIVELY. cash-helpers.js is pure (no DOM/Firebase), so the
// closure stays inside the money-math module — tight and offset-independent, and it catches the dependency-only
// case Codex #295 named (isCashPayment → collectionFor → shift cash, none of them edited by name). The index.html
// / SDK / single-order-view / driver-complete money CONSUMERS, WRITERS, GATES and math-input helpers are pinned
// INDIVIDUALLY by the content lock (money-content.js) — pinning them here would transitively drag in general UI
// (renderCuadreReceipt → $/escapeHtml/toast/ICONS → ~all of index.html), defeating the retirement.
const ROOTS = [
  'cash-helpers.js#computeShiftCash', 'cash-helpers.js#shiftDeliveries', 'cash-helpers.js#collectionFor',
  'cash-helpers.js#isCashPayment', 'cash-helpers.js#computeVuelto', 'cash-helpers.js#cuadreRecordPayload',
  'cash-helpers.js#shiftIdentityError',
];

// Driver modules that may hold money code (money-surface-inventory.md). index.html is the inline module script.
// stacked-view.js is parsed so the content lock (A) can pin its money RENDER functions individually (its calls to
// paymentRowHtml/queuePayHtml/collectionFor + amount rendering — advisor 2026-11-24). It does NOT enter B's closure:
// B seeds from cash-helpers exports and follows OUTWARD edges; stacked-view→cash-helpers edges are inward, so B's
// membership is unchanged (re-verified: still 18).
const MODULES = ['index.html', 'cash-helpers.js', 'single-order-view.js', 'xpizza-delivery.js', 'driver-complete.js', 'stacked-view.js'];

const PARSE_OPTS = { ecmaVersion: 'latest', sourceType: 'module', locations: false,
  allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, allowImportExportEverywhere: true };

function readModuleCode(mod) {
  if (mod !== 'index.html') return fs.readFileSync(path.join(DRV, mod), 'utf8');
  // index.html: the single inline <script type="module"> body (there is exactly one; buildMoneyClosure asserts).
  const doc = parse5.parse(fs.readFileSync(path.join(DRV, 'index.html'), 'utf8'));
  const scripts = [];
  (function walk(n) {
    if (n.nodeName === 'script' && !(n.attrs || []).some((a) => a.name === 'src')) {
      const type = (n.attrs || []).find((a) => a.name === 'type');
      const t = n.childNodes && n.childNodes[0];
      if (type && type.value === 'module' && t && t.value && t.value.trim()) scripts.push(t.value);
    }
    (n.childNodes || []).forEach(walk);
  })(doc);
  if (scripts.length !== 1) throw new Error(`money-closure: expected exactly 1 inline module script in index.html, found ${scripts.length}`);
  return scripts[0];
}

function parse(code, mod) {
  try { return acorn.parse(code, PARSE_OPTS); }
  catch (e) { throw new Error(`money-closure: cannot parse ${mod}: ${e.message}`); }
}

// Collect referenced identifier NAMES in a node (conservative): every Identifier used as a value reference.
// Skips the non-computed property name of a MemberExpression and non-computed object-property keys (those are
// not free-variable references). Includes everything else — locals that shadow a top-level name are an
// acceptable over-inclusion for a freeze.
function usedIdents(node, out) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const c of node) usedIdents(c, out); return out; }
  if (node.type === 'Identifier') { out.add(node.name); return out; }
  for (const k of Object.keys(node)) {
    if (k === 'start' || k === 'end' || k === 'loc') continue;
    if (node.type === 'MemberExpression' && k === 'property' && !node.computed) continue;
    if (node.type === 'Property' && k === 'key' && !node.computed) continue;
    if (node.type === 'MethodDefinition' && k === 'key' && !node.computed) continue;
    usedIdents(node[k], out);
  }
  return out;
}

// Deterministic normalized-AST hash: drop positions, keep literals/templates/operators; sha256 of a stable JSON.
function astHash(node) {
  const json = JSON.stringify(node, (k, v) => (k === 'start' || k === 'end' || k === 'loc' ? undefined : v));
  return crypto.createHash('sha256').update(json).digest('hex');
}

// Build the per-module top-level binding table + the import map. `exported` names the module's exports.
function collectBindings(mod, ast) {
  const bindings = new Map();   // name -> { id, module, name, kind, node }
  const imports = new Map();    // localName -> { fromModule, importedName }
  const exported = new Set();   // names this module exports
  const add = (name, kind, node) => bindings.set(name, { id: `${mod}#${name}`, module: mod, name, kind, node });
  for (const n of ast.body) {
    if (n.type === 'FunctionDeclaration' && n.id) add(n.id.name, 'function', n);
    else if (n.type === 'VariableDeclaration') for (const d of n.declarations) { if (d.id.type === 'Identifier') add(d.id.name, 'var', d.init || d); }
    else if (n.type === 'ClassDeclaration' && n.id) add(n.id.name, 'class', n);
    else if (n.type === 'ExportNamedDeclaration' && n.declaration) {
      const d = n.declaration;
      if (d.type === 'FunctionDeclaration' && d.id) { add(d.id.name, 'function', d); exported.add(d.id.name); }
      else if (d.type === 'ClassDeclaration' && d.id) { add(d.id.name, 'class', d); exported.add(d.id.name); }
      else if (d.type === 'VariableDeclaration') for (const dd of d.declarations) { if (dd.id.type === 'Identifier') { add(dd.id.name, 'var', dd.init || dd); exported.add(dd.id.name); } }
    } else if (n.type === 'ExportNamedDeclaration' && !n.declaration) {
      for (const s of n.specifiers) exported.add(s.local.name);   // export { a, b }
    } else if (n.type === 'ImportDeclaration') {
      const from = resolveImportSource(n.source.value);
      for (const s of n.specifiers) {
        if (s.type === 'ImportSpecifier') imports.set(s.local.name, { fromModule: from, importedName: s.imported.name });
        else if (s.type === 'ImportDefaultSpecifier') imports.set(s.local.name, { fromModule: from, importedName: 'default' });
        else if (s.type === 'ImportNamespaceSpecifier') imports.set(s.local.name, { fromModule: from, importedName: '*' });
      }
    }
  }
  return { bindings, imports, exported };
}

// Map an import source like './cash-helpers.js?v=20' or './cash-helpers.js' to one of MODULES, else null (external).
function resolveImportSource(src) {
  const base = src.replace(/[?#].*$/, '').replace(/^.*\//, '');
  return MODULES.includes(base) ? base : null;
}

// Parse every driver module once → { mods (per-module bindings/imports/exported), byId (global id→binding) }.
// Shared by buildMoneyClosure (B) and the content lock (A, money-content.js) so both parse from one source.
function loadModules() {
  const mods = {};
  for (const m of MODULES) { const code = readModuleCode(m); mods[m] = collectBindings(m, parse(code, m)); }
  const byId = new Map();
  for (const m of MODULES) for (const b of mods[m].bindings.values()) byId.set(b.id, b);
  return { mods, byId };
}

function buildMoneyClosure() {
  const { mods, byId } = loadModules();

  // Resolve a NAME used inside module `mod` to a binding id (local top-level, or an import to another module's export).
  const problems = [];
  // Follow an export of `importedName` from `fromModule` to its DEFINING binding, chasing re-export chains
  // (`export { x }` where x is itself imported — e.g. single-order-view.js re-exports brandLabel from brand-helpers.js).
  // Returns: a binding id (resolved to a loaded module's own declaration), null (the chain ends at a module we don't
  // load → external, not a money dep), {star} (a namespace/default re-export), or undefined (the name is NOT an
  // export of fromModule at all → the caller records a fail-closed problem). Cycle-guarded.
  function followExport(fromModule, importedName, seen) {
    seen = seen || new Set();
    const key = `${fromModule}#${importedName}`;
    if (seen.has(key)) return null;   // re-export cycle — treat as resolved-nowhere
    seen.add(key);
    const FM = mods[fromModule];
    if (!FM) return null;                                 // module not loaded (external)
    if (FM.bindings.has(importedName)) return key;        // a real local declaration → resolved
    if (FM.imports.has(importedName) && FM.exported.has(importedName)) {
      const imp = FM.imports.get(importedName);           // a re-exported import → chase it one hop further
      if (!imp.fromModule) return null;                   // re-exported from an external module → external
      if (imp.importedName === '*' || imp.importedName === 'default') return { star: imp.fromModule };
      return followExport(imp.fromModule, imp.importedName, seen);
    }
    return undefined;                                     // genuinely not an export → fail closed
  }
  function resolve(mod, name) {
    const M = mods[mod];
    if (M.bindings.has(name)) return `${mod}#${name}`;
    if (M.imports.has(name)) {
      const imp = M.imports.get(name);
      if (!imp.fromModule) return null;                 // external module (firebase, etc.) — not a money dep
      if (imp.importedName === '*' || imp.importedName === 'default') {
        // namespace/default import of one of our modules: conservatively edge to EVERY export of that module
        return { star: imp.fromModule };
      }
      const r = followExport(imp.fromModule, imp.importedName);
      if (r === undefined) { problems.push(`import ${name} -> ${imp.fromModule}#${imp.importedName} not an export of ${imp.fromModule}`); return null; }
      return r;                                           // binding id, null (external), or {star}
    }
    return null;                                         // a global, a local, or unrelated — not a money edge
  }

  // Edges: binding id -> set of reachable binding ids.
  const edges = new Map();
  for (const b of byId.values()) {
    const names = usedIdents(b.node, new Set());
    const outs = new Set();
    for (const nm of names) {
      if (nm === b.name) continue;
      const r = resolve(b.module, nm);
      if (!r) continue;
      if (typeof r === 'string') outs.add(r);
      else if (r.star) for (const t of mods[r.star].bindings.values()) outs.add(t.id);
    }
    edges.set(b.id, outs);
  }

  // B is the whole PURE money module: seed EVERY export of cash-helpers.js (its exports are all money/cash code)
  // and let the closure pull in any internal non-exported helper they use. cash-helpers.js must import NOTHING
  // (purity) so the closure stays inside the money module — offset-independent, and a new cash-helpers export or
  // internal helper shows up as membership drift ⇒ the guard fails ⇒ re-review (Codex "newly discovered helper").
  const CH = 'cash-helpers.js';
  if (mods[CH].imports.size !== 0) {
    problems.push(`${CH} is no longer pure — it imports ${[...mods[CH].imports.keys()].join(', ')}; the money-math closure must stay self-contained`);
  }
  const seedRoots = [...mods[CH].exported].map((n) => `${CH}#${n}`).sort();
  // the documented math anchors (ROOTS) must be real exports — a renamed/removed anchor fails loudly.
  const unresolvedRoots = ROOTS.filter((r) => !byId.has(r));
  for (const r of ROOTS) if (!seedRoots.includes(r)) unresolvedRoots.push(`${r} (documented root is not a cash-helpers export)`);

  // BFS the closure from every cash-helpers export.
  const members = new Set();
  const queue = seedRoots.filter((r) => byId.has(r));
  while (queue.length) {
    const id = queue.shift();
    if (members.has(id)) continue;
    members.add(id);
    for (const t of (edges.get(id) || [])) if (!members.has(t)) queue.push(t);
  }

  const membership = [...members].sort();
  const hashes = {};
  for (const id of membership) hashes[id] = astHash(byId.get(id).node);

  return { roots: ROOTS, seedRoots, membership, hashes, unresolvedRoots, problems };
}

module.exports = { buildMoneyClosure, loadModules, ROOTS, MODULES, astHash };

if (require.main === module) {   // `node contract/money-closure.js` → a human summary (not the guard)
  const c = buildMoneyClosure();
  console.log(JSON.stringify({
    roots: c.roots.length, members: c.membership.length,
    unresolvedRoots: c.unresolvedRoots, problems: c.problems,
    sample: c.membership.slice(0, 20),
  }, null, 2));
}
