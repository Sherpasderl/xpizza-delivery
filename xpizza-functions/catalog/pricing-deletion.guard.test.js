'use strict';
// B5 commit B (PLAN-5f-B5-pricing-keying r1 §6, r4 §3 mutants, r7 A8) — THE DELETION GUARD, on the SYNTAX TREE (acorn).
// Commit B deleted the code rules that chose how a restaurant is priced: `defaultKeyMode`, the three
// `byId = restaurantId === 'la_musa'`, and the weekend gate's `restaurantId === 'x_pizza' ? X_PIZZA_WEEKEND_ONLY : null`.
// A pair is DATA (the published version states it). This file proves they are gone AND that a renamed replacement cannot
// slip back in:
//   1. `defaultKeyMode` is named by no production or tool module (declared, exported, imported, called).
//   2. KEY-CHOICE (no allowlist): in every module that touches the pair or serves a menu, NO comparison of a restaurant id
//      with a string decides a key mode, an extras model, a `byId`, or a weekend set.
//   3. SERVING-CLEAN: the pricing / reorder / serving modules name no seeded restaurant. The remaining restaurant literals in
//      scope are counted by the brand-literal ratchet alone (tools/brand-literal-guard.js); a cell here proves a deleted literal
//      re-planted in menu-pricing.js is red there.
//   4. The code seed's pair (catalog/form-menu-source.js CODE_SEED_PAIR, seed data beside FORM_PATH) is read ONLY by the
//      code build and the seed tools — never by pricing, reorder or serving code.
// The scope of 2–3 is DERIVED (every module whose code names the pair), plus the serving modules named below.
//   Run: node catalog/pricing-deletion.guard.test.js
const assert = require('assert');
const fs = require('fs'); const path = require('path');
const acorn = require('acorn');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

const ROOT = path.join(__dirname, '..');
const KNOWN = Object.keys(require('../menu-pricing').MENU_BY_RESTAURANT);   // the code-seeded restaurants' ids — derived, never typed here
assert.ok(KNOWN.length >= 2, 'premise: the code tables name the seeded restaurants');

// ── every production + tool module (tests, fixtures, captures and generated inverse layers are not production) ──
const SKIP_DIR = new Set(['node_modules', 'test', '.git']);
const NOT_PROD = /\.test\.js$|\.guard\.|\.capture\.|\.compare\.|\.fixture\.|(^|\/)tools\/[a-z0-9-]*-module-inverse\.js$/;
const all = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIR.has(e.name)) walk(path.join(dir, e.name)); continue; }
    const rel = path.relative(ROOT, path.join(dir, e.name)).split(path.sep).join('/');
    if (/\.js$/.test(rel) && !NOT_PROD.test(rel)) all.push(rel);
  }
})(ROOT);
all.sort();
assert.ok(all.length > 300, `premise: the tree was walked (${all.length} modules)`);

const PAIR = /^(key_mode|extras_model|keyMode|extrasModel|pricing_key_mode|pricing_extras_model|keyModeOfTables|pairOfTables|withPair|itemPricingKey|extraPricingKey|resolvePricingMeta|availIdentityField|effectiveKeyMode|attachTablesKeyMode|TABLES_KEY_MODE|TABLES_PRICING_META|weekendOnlyViolation|weekendOnlyKeysFrom|weekendOnlyKeysFor)$/;
const TARGET = /byId|key_?mode|extras_?model|weekend/i;                    // what a key choice is assigned to / returned from
const RID_NAME = /^(rid|restaurantId|restaurant_id|restaurant|brandId|brand_id)$/;
const PAIR_VALUE = new Set(['id', 'name', 'qty', 'count_once']);
const EQ = new Set(['==', '===', '!=', '!==']);
const parse = (src) => acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true, locations: true });
const each = (ast, f) => { (function go(x, parents) { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) { for (const y of x) go(y, parents); return; } let ps = parents; if (typeof x.type === 'string') { f(x, parents); ps = [...parents, x]; } for (const k of Object.keys(x)) if (k !== 'loc') go(x[k], ps); })(ast, []); };
const has = (node, pred) => { let hit = false; each(node, (x, ps) => { if (!hit && pred(x, ps)) hit = true; }); return hit; };
const isStr = (x) => x && x.type === 'Literal' && typeof x.value === 'string';
const isKnown = (x) => isStr(x) && KNOWN.includes(x.value);
const nameOf = (x) => (x && x.type === 'Identifier' ? x.name : x && x.type === 'MemberExpression' && !x.computed && x.property.type === 'Identifier' ? x.property.name : null);
const ridLike = (x) => { const nm = nameOf(x); return nm != null && RID_NAME.test(nm); };
// a comparison of a restaurant id with a string: `rid === '…'` (ANY string — a third hardcoded id counts) or `<anything> === '<a known id>'`
const ridCompare = (x) => x.type === 'BinaryExpression' && EQ.has(x.operator) && ((isStr(x.left) && (ridLike(x.right) || isKnown(x.left))) || (isStr(x.right) && (ridLike(x.left) || isKnown(x.right))));
const ridSwitch = (x) => x.type === 'SwitchStatement' && ridLike(x.discriminant) && x.cases.some((c) => isStr(c.test));
const ridMembership = (x) => x.type === 'CallExpression' && x.callee.type === 'MemberExpression' && nameOf(x.callee) === 'includes' && x.callee.object.type === 'ArrayExpression' && x.callee.object.elements.some(isStr) && x.arguments.some(ridLike);
const isRidTest = (x) => ridCompare(x) || ridSwitch(x) || ridMembership(x);
// does this subtree produce a pair value / name a pair / hold the weekend set?
const yieldsPair = (node) => has(node, (x, ps) => {
  if (x.type === 'Identifier' && (PAIR.test(x.name) || /^X_PIZZA_WEEKEND_ONLY$|WEEKEND_ONLY/.test(x.name))) return true;
  if (!isStr(x) || !PAIR_VALUE.has(x.value)) return false;
  if (x.value === 'qty' || x.value === 'count_once') return true;
  const p = ps[ps.length - 1];   // 'id' / 'name' count only where they are a VALUE handed on (never a property name read)
  return !p || p.type === 'ReturnStatement' || p.type === 'ConditionalExpression' || p.type === 'VariableDeclarator' || p.type === 'AssignmentExpression' || p.type === 'ArrowFunctionExpression' || (p.type === 'Property' && p.value === x) || p.type === 'LogicalExpression';
});

function scan(rel, src = fs.readFileSync(path.join(ROOT, rel), 'utf8')) {
  const ast = parse(src);
  const out = { pair: false, defaultKeyMode: [], seedPair: [], keyChoice: [], pins: {} };
  const pin = (sig) => { out.pins[sig] = (out.pins[sig] || 0) + 1; };
  each(ast, (x, ps) => {
    if (x.type === 'Identifier') {
      if (PAIR.test(x.name)) out.pair = true;
      if (x.name === 'defaultKeyMode') out.defaultKeyMode.push(x.loc.start.line);
      if (x.name === 'CODE_SEED_PAIR' || x.name === 'codeSeedPairOf') out.seedPair.push(x.loc.start.line);
    }
    if (isStr(x) && PAIR.test(x.value)) out.pair = true;
    if (isStr(x) && x.value === 'defaultKeyMode') out.defaultKeyMode.push(x.loc.start.line);
    // every literal / key / member that names a seeded restaurant
    if (isKnown(x)) pin(`lit:${x.value}`);
    if (x.type === 'TemplateElement' && KNOWN.some((k) => new RegExp(`(^|[^a-z0-9_])${k}([^a-z0-9_]|$)`).test(x.value.raw))) pin('template');
    if (x.type === 'Property' && !x.computed && x.key.type === 'Identifier' && KNOWN.includes(x.key.name)) pin(`key:${x.key.name}`);
    if (x.type === 'MemberExpression' && !x.computed && x.property.type === 'Identifier' && KNOWN.includes(x.property.name)) pin(`member:${x.property.name}`);
    if (isRidTest(x)) {
      pin('compare');
      // KEY-CHOICE: the comparison decides a key / model / byId / weekend set
      let why = null;
      for (let i = ps.length - 1; i >= 0 && !why; i -= 1) {
        const p = ps[i]; const child = i === ps.length - 1 ? x : ps[i + 1];
        if (p.type === 'VariableDeclarator' && p.init === child && p.id.type === 'Identifier' && TARGET.test(p.id.name)) why = `assigned to ${p.id.name}`;
        else if (p.type === 'AssignmentExpression' && p.right === child && TARGET.test(nameOf(p.left) || '')) why = `assigned to ${nameOf(p.left)}`;
        else if (p.type === 'Property' && p.value === child && TARGET.test(nameOf(p.key) || (isStr(p.key) ? p.key.value : ''))) why = `the value of ${nameOf(p.key) || p.key.value}`;
        else if ((p.type === 'ConditionalExpression' || p.type === 'IfStatement') && p.test === child && (yieldsPair(p.consequent) || (p.alternate && yieldsPair(p.alternate)))) why = 'its branches yield a pair value';
        else if (p.type === 'LogicalExpression' && (yieldsPair(p.left === child ? p.right : p.left))) why = 'it guards a pair value';
        else if (p.type === 'CallExpression' && p.arguments.includes(child) && PAIR.test(nameOf(p.callee) || '')) why = `an argument of ${nameOf(p.callee)}`;
        else if ((p.type === 'FunctionDeclaration' || p.type === 'FunctionExpression' || p.type === 'ArrowFunctionExpression') && (() => { const q = ps[i - 1]; const fn = (p.id && p.id.name) || (q && q.type === 'VariableDeclarator' && q.id.type === 'Identifier' ? q.id.name : q && q.type === 'Property' ? nameOf(q.key) : null); return fn && TARGET.test(fn) && (p.body === child || has(p.body, (y) => y.type === 'ReturnStatement' && y.argument && has(y.argument, (z) => z === x))); })()) why = 'returned by a key-choosing function';
        else if (x.type === 'SwitchStatement') { if (x.cases.some((c) => yieldsPair(c))) why = 'its cases yield a pair value'; }
        if (p.type === 'FunctionDeclaration' || p.type === 'FunctionExpression' || p.type === 'ArrowFunctionExpression') break;   // a choice is made inside one function
      }
      if (!why && x.type === 'SwitchStatement' && x.cases.some((c) => yieldsPair(c))) why = 'its cases yield a pair value';
      if (why) out.keyChoice.push(`${rel}:${x.loc.start.line} — ${why}`);
    }
  });
  return out;
}

// ── 0. the detector itself: each deleted literal, and renamed replacements, are SEEN (the guard cannot pass by seeing nothing) ──
{
  const seen = (src) => scan('probe.js', src).keyChoice.length;
  const BAD = [
    "const defaultKeyMode = (rid) => (rid === 'la_musa' ? 'id' : 'name');",                       // the deleted default (a key-choosing function)
    "function f(items, restaurantId) { const byId = restaurantId === 'la_musa'; return byId; }",   // the three byId literals
    "function w(restaurantId, injected) { return injected || (restaurantId === 'x_pizza' ? X_PIZZA_WEEKEND_ONLY : null); }",   // the weekend fallback
    "const pick = (rid) => (rid === 'tb_other' ? 'id' : 'name');",                                 // renamed, a third hardcoded id
    "function m(o) { if (o.restaurant_id !== 'la_musa') return 'count_once'; return 'qty'; }",     // an extras model by restaurant
    "function k(rid) { let extrasModel; if (rid === 'x_pizza') { extrasModel = 'count_once'; } return extrasModel; }",
    "function s(rid) { switch (rid) { case 'la_musa': return 'id'; default: return 'name'; } }",
    "const t = { keyMode: rid === 'la_musa' ? 'id' : 'name' };",
    "function a(rid, d) { return itemPricingKey(d, rid, ['la_musa'].includes(rid) ? 'id' : 'name'); }",
    "const km = 'la_musa' === brandId ? 'id' : 'name';",
  ];
  for (const src of BAD) assert.ok(seen(src) >= 1, `🔴 DEL-DETECTOR: not seen as a key choice — ${src}`);
  const FINE = [
    "function h(restaurantId) { if (restaurantId !== 'x_pizza') { return loadHours(restaurantId); } return null; }",   // a brand branch that chooses no key
    "const byId = extrasModel === 'qty';",                                                          // the pair as DATA
    "function g(o) { return o.kind === 'name' ? o.name : o.id; }",                                  // not a restaurant comparison
    "const keyMode = keyModeOfTables(tables);",
  ];
  for (const src of FINE) assert.strictEqual(seen(src), 0, `🔴 DEL-DETECTOR: a harmless statement was flagged — ${src}`);
  assert.deepStrictEqual(scan('probe.js', "const a = defaultKeyMode('x'); module.exports = { defaultKeyMode };").defaultKeyMode.length, 3);
  ok(`the detector sees each deleted literal and ${BAD.length - 3} renamed replacements, and leaves ${FINE.length} harmless statements alone`);
}

const S = {}; for (const rel of all) { try { S[rel] = scan(rel); } catch (e) { S[rel] = { error: String(e && e.message) }; } }
// a module the parser cannot read is only tolerated when its TEXT names neither the pair nor a seeded restaurant
for (const [rel, s] of Object.entries(S)) if (s.error) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  assert.ok(!/key_?mode|extras_?model|defaultKeyMode|keyMode|extrasModel/i.test(src), `🔴 DEL-UNPARSED: ${rel} names the pair but could not be parsed (${s.error})`);
}

// ── 1. defaultKeyMode is gone, everywhere ──
{
  const hits = Object.entries(S).filter(([, s]) => !s.error && s.defaultKeyMode.length).map(([rel, s]) => `${rel}:${s.defaultKeyMode.join(',')}`);
  assert.deepStrictEqual(hits, [], '🔴 DEL-DEFAULT-KEY-MODE: `defaultKeyMode` is named again (declared, exported, imported or called) — a restaurant\'s key mode is the pair its version states');
  assert.strictEqual(typeof require('../menu-pricing').defaultKeyMode, 'undefined', '🔴 DEL-DEFAULT-KEY-MODE: menu-pricing exports it');
  ok('`defaultKeyMode` is named by no production or tool module, and menu-pricing does not export it');
}

// ── the scope: every module that names the pair (derived) + the serving modules ──
const SERVING = ['menu-pricing.js', 'reorder-normalize.js', 'availability-gate.js', 'quote-token.js', 'ratings/dish-qty.js', 'ledger/alloc-lines.js', 'index.js',
  'catalog/pricing-meta.js', 'catalog/pricing-carriers.js', 'catalog/menu-gates.js', 'catalog/weekend-policy.js', 'catalog/public-menu.js', 'catalog/catalog-menu.js',
  'catalog/group-intake.js', 'catalog/canonical-binding.js', 'catalog/catalog-publish.js', 'catalog/mirror-rtdb.js'];
for (const rel of SERVING) assert.ok(S[rel] && !S[rel].error, `premise: ${rel} exists and parses`);
const SCOPE = [...new Set([...all.filter((rel) => !S[rel].error && S[rel].pair), ...SERVING])].sort();
assert.ok(SCOPE.length >= 60, `premise: the derived scope is not empty (${SCOPE.length})`);
for (const rel of ['menu-pricing.js', 'reorder-normalize.js', 'catalog/pricing-meta.js', 'catalog/public-menu.js', 'index.js']) assert.ok(S[rel].pair, `premise: ${rel} is in the DERIVED scope (it names the pair)`);

// ── 2. KEY-CHOICE: no restaurant comparison decides a key, a model, a byId or the weekend set — no allowlist ──
{
  const hits = SCOPE.flatMap((rel) => S[rel].keyChoice);
  assert.deepStrictEqual(hits, [], '🔴 DEL-KEY-CHOICE: a restaurant id is compared with a string to choose how it is priced — the pair is DATA (the published version states it)');
  ok(`no module of the ${SCOPE.length} in scope chooses a key mode, an extras model, a byId or a weekend set by comparing a restaurant id`);
}

// ── 3. SERVING-CLEAN + the ratchet owns the literals ──
// The restaurant LITERALS that remain in scope are not counted here: tools/brand-literal-guard.js already pins every one, per file
// and per count, and only shrinks (advisor 12-08, STANDING 6c: one check per risk). What stays here is the structural zero — the
// modules that price, rebuild a recipe or serve a menu name NO seeded restaurant — with the names taken from the code tables (KNOWN).
{
  // the modules that PRICE, rebuild a recipe or SERVE a menu name no restaurant at all (menu-pricing.js holds the two code PRICE
  // tables; index.js holds the older brand branches PLAN-brand-agnostic-convergence owns — the ratchet counts both)
  const CLEAN = SERVING.filter((f) => f !== 'menu-pricing.js' && f !== 'index.js');
  for (const rel of CLEAN) assert.deepStrictEqual(S[rel].pins, {}, `🔴 DEL-SERVING-CLEAN: ${rel} names a seeded restaurant`);
  ok(`the ${CLEAN.length} pricing / reorder / serving modules name no seeded restaurant (names from the code tables)`);
}
// A deleted literal put back in menu-pricing.js is RED at the brand-literal ratchet (its cell R) — proven on the real scanner and
// the real baseline, with each deleted rule re-planted as it was written (the restaurant id comes from KNOWN, never typed here).
{
  const G = require('../tools/brand-literal-guard');
  const FILE = 'xpizza-functions/menu-pricing.js';
  const src = fs.readFileSync(path.join(ROOT, 'menu-pricing.js'), 'utf8');
  const base = G.readBaseline();
  const clean = G.diff(G.collect(undefined, { overrides: { [FILE]: src } }), base).added.filter((x) => x.file === FILE);
  assert.deepStrictEqual(clean, [], 'premise: menu-pricing.js as it stands is at or below the ratchet baseline');
  const PLANTS = KNOWN.flatMap((k) => [
    [`defaultKeyMode for ${k}`, `const zzDefaultKeyMode = (rid) => (rid === '${k}' ? 'id' : 'name');`],
    [`byId for ${k}`, `function zzById(restaurantId) { const byId = restaurantId === '${k}'; return byId; }`],
    [`the weekend set for ${k}`, `function zzWeekend(restaurantId) { return restaurantId === '${k}' ? new Set() : null; }`],
  ]);
  for (const [label, plant] of PLANTS) {
    const added = G.diff(G.collect(undefined, { overrides: { [FILE]: `${src}\n${plant}\n` } }), base).added.filter((x) => x.file === FILE);
    assert.ok(added.length >= 1, `🔴 DEL-RATCHET-REPLANT: ${label} re-planted in menu-pricing.js is NOT red at the brand-literal ratchet`);
  }
  ok(`a deleted literal re-planted in menu-pricing.js is RED at the brand-literal ratchet (${PLANTS.length} plants, every code-seeded restaurant)`);
}

// ── 4. the code seed's pair is read only by the code build and the seed tools ──
{
  const READERS = {
    'catalog/form-menu-source.js': 'defines it, beside FORM_PATH; keys the code build (buildCatalogV2 without formData)',
    'catalog/menu-structure-rows.js': 'the reviewed bootstrap rows ARE code-seed data (applyBootstrapRows — seed / bake tools only)',
    'tools/seed-source-store.js': 'buildSourceFromCode emits the full shape (pair + statement)',
    'tools/publish-version.js': 'the code-seed publisher',
    'tools/migrations/gen-menu-structure-2026-10-26.js': 'a dated, already-run migration generator (frozen)',
  };
  const found = Object.entries(S).filter(([, s]) => !s.error && s.seedPair.length).map(([rel]) => rel).sort();
  assert.deepStrictEqual(found, Object.keys(READERS).sort(), '🔴 DEL-SEED-PAIR-READERS: CODE_SEED_PAIR / codeSeedPairOf is read outside the code build and the seed tools — pricing, reorder and serving take the pair from the published version only');
  // …and menu-structure-rows is loaded by no pricing / serving module (static requires of the scope's serving list)
  const loads = (rel) => [...fs.readFileSync(path.join(ROOT, rel), 'utf8').matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
  for (const rel of SERVING) for (const spec of loads(rel)) assert.ok(!/menu-structure-rows|seed-source-store/.test(spec), `🔴 DEL-SEED-PAIR-READERS: ${rel} loads ${spec}`);
  ok(`the code seed's pair has exactly ${found.length} readers (the code build and the seed tools); no pricing / serving module loads them`);
}

console.log(`pricing-deletion.guard: OK (${n})`);
