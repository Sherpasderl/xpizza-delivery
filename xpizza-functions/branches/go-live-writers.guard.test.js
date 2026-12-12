'use strict';
// GL-8 (merit delta 12-07, advisor ownership ruling): goLivePatch (branches/branch-ops.js) is the ONE builder of a go-live — the
// identity write that turns a branch live and stamps onboarded_at (create-once). This guard walks every production .js file of
// xpizza-functions and refuses:
//   A. an object literal that carries BOTH `active` (the literal true, or any expression) and `active_changed_at` — the shape of an
//      identity go-live patch — anywhere but inside goLivePatch;
//   B. a write (.set / .update / .transaction) on a ref path that names `identity/active` directly.
// A future writer (O3's legacy cutover included) that bypasses goLivePatch goes red here. Whole-identity SEEDS that carry no
// active_changed_at (seed_identity.js legacy seed, deploy/emu-seed.js emulator seed) are not go-live transitions and are out of scope.
// Run: node branches/go-live-writers.guard.test.js
const fs = require('fs'); const path = require('path'); const assert = require('assert');
const acorn = require('acorn');

const ROOT = path.join(__dirname, '..');
const SKIP_DIR = new Set(['node_modules', '.git', 'lib-out', 'coverage']);
const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (SKIP_DIR.has(e.name)) continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.js$/.test(e.name) && !/\.test\.js$/.test(e.name) && !/(^|\/)_[^/]*\.js$/.test(path.relative(ROOT, p)) && !/-inverse\.js$|post-asm11-layers\.js$/.test(e.name)) files.push(p);
  }
})(ROOT);

const parse = (src) => { try { return acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true }); } catch (_) { return acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true }); } };
function walk(node, fn, stack = []) {
  if (!node || typeof node.type !== 'string') return;
  fn(node, stack);
  stack.push(node);
  for (const k of Object.keys(node)) { const v = node[k]; if (Array.isArray(v)) v.forEach((c) => walk(c, fn, stack)); else if (v && typeof v.type === 'string') walk(v, fn, stack); }
  stack.pop();
}
const keyOf = (p) => (p.type === 'Property' && !p.computed && p.key ? (p.key.name || p.key.value) : null);
const fnName = (n) => (n.type === 'FunctionDeclaration' && n.id ? n.id.name : null);
const literalText = (n) => (n.type === 'Literal' && typeof n.value === 'string' ? n.value : n.type === 'TemplateLiteral' ? n.quasis.map((q) => q.value.cooked).join('${}') : null);

function check(rel, src) {
  const errs = [];
  walk(parse(src), (n, stack) => {
    if (n.type === 'ObjectExpression') {
      const props = new Map(n.properties.map((p) => [keyOf(p), p]));
      const a = props.get('active');
      if (a && props.has('active_changed_at') && (a.value.type !== 'Literal' || a.value.value === true)) {   // a literal false (deactivate) or a string (the ownership map) is no go-live
        const inside = rel === 'branches/branch-ops.js' && stack.some((s) => fnName(s) === 'goLivePatch');
        if (!inside) errs.push(`${rel}:${src.slice(0, n.start).split('\n').length} builds a go-live patch outside goLivePatch`);
      }
    }
    if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && ['set', 'update', 'transaction'].includes(n.callee.property.name)) {
      const obj = n.callee.object;
      if (obj.type === 'CallExpression' && obj.callee.type === 'MemberExpression' && obj.callee.property.name === 'ref' && obj.arguments[0]) {
        const t = literalText(obj.arguments[0]);
        if (t && /identity\/active(?![_A-Za-z])/.test(t)) errs.push(`${rel}:${src.slice(0, n.start).split('\n').length} writes identity/active directly`);
      }
    }
  });
  return errs;
}

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const all = [];
for (const f of files) all.push(...check(path.relative(ROOT, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')));
assert.deepStrictEqual(all, [], `🔴 GL-8: every identity go-live is built by goLivePatch\n${all.join('\n')}`);   // kills_with: gl-brand-inline
ok(`GL-8: ${files.length} production files — no go-live patch outside goLivePatch, no direct identity/active write`);

// the guard must SEE the shapes it refuses (negatives over the real sources)
const OPS = fs.readFileSync(path.join(ROOT, 'branches/branch-ops.js'), 'utf8');
const STORE = fs.readFileSync(path.join(ROOT, 'branches/branch-store.js'), 'utf8');
const GO = 'P.goLivePatch(cur, now, clk())';
assert.ok(STORE.includes(GO), 'premise: activate_brand calls goLivePatch');
assert.ok(check('branches/branch-store.js', STORE.split(GO).join('{ ...cur, active: true, active_changed_at: now, version: cur.version + 1 }')).length > 0, 'GL-8 NEG: an inline go-live literal FAILS');
assert.ok(check('branches/x.js', "db.ref(`restaurants/${rid}/identity/active`).set(true);").length > 0, 'GL-8 NEG: a direct identity/active write FAILS');
assert.ok(check('branches/x.js', "db.ref(`restaurants/${rid}/identity/active`).once('value');").length === 0, 'GL-8: a READ of identity/active passes');
assert.ok(check('branches/branch-ops.js', OPS.split('function goLivePatch(').join('function otherPatch(')).length > 0, 'GL-8 NEG: the same literal outside goLivePatch FAILS');
ok('GL-8 negatives: an inline literal, a direct identity/active write, the literal moved out of goLivePatch — each FAILS; a read passes');
console.log(`go-live-writers: OK (${n})`);
