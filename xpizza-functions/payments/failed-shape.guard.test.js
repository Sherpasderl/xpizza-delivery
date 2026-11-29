'use strict';
// PLAN-5f-pending-sweep r0 R3 (advisor 11-14) — the «failed but still pending» shape cannot come back unnoticed. The order shape
// { status: 'pending_payment', payment_status: 'failed' } is skipped by sweepStalePending forever (closed to automation) and is in no
// human queue (NOTE-declined-hosted-orders-never-closed.md). Its ONLY writer is confirmOnlinePayment (pixelpay-confirm.js), the RETIRED
// direct-charge flow. This guard pins that, statically, over every live .js file:
//   (1) every 'failed' value written to payment_status — a `payment_status:` property, a computed `…/payment_status` key, or an
//       assignment, conditionals included — lies INSIDE confirmOnlinePayment;
//   (2) confirmOnlinePayment's only reference outside its file is runConfirm (index.js), and runConfirm has NO call site.
// A new live writer of that value, or a revived caller, fails here and must be reviewed (and close the order, or join a human queue).
// Probes: the detector catches a planted writer of each form, and a planted caller. Run: node payments/failed-shape.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const acorn = require('acorn');
// every node, depth first (acorn-walk is not a dependency; this visits each object-valued child that has a `type`)
const walk = { full(node, cb) { const seen = new Set(); (function go(x) { if (!x || typeof x !== 'object' || seen.has(x)) return; seen.add(x);
  if (typeof x.type === 'string') cb(x); for (const k of Object.keys(x)) { if (k === 'loc') continue; const v = x[k]; if (Array.isArray(v)) v.forEach(go); else if (v && typeof v === 'object') go(v); } })(node); } };

const ROOT = path.join(__dirname, '..');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

const isPsKey = (p) => (!p.computed && ((p.key.type === 'Identifier' && p.key.name === 'payment_status') || (p.key.type === 'Literal' && p.key.value === 'payment_status')))
  || (p.computed && p.key.type === 'TemplateLiteral' && /\/payment_status$/.test(p.key.quasis[p.key.quasis.length - 1].value.cooked))
  || (p.computed && p.key.type === 'Literal' && typeof p.key.value === 'string' && /\/payment_status$/.test(p.key.value));
const failedIn = (node) => { const hits = []; walk.full(node, (x) => { if (x.type === 'Literal' && x.value === 'failed') hits.push(x); }); return hits; };

// → [{ line, fn }] for every 'failed' written to payment_status in `src`; fn = the enclosing top-level function's name (or null)
function failedWriters(src) {
  const ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', locations: true, allowHashBang: true, allowReturnOutsideFunction: true });
  const fnAt = (pos) => { for (const s of ast.body) if (s.start <= pos && pos < s.end) return s.type === 'FunctionDeclaration' ? s.id.name : null; return null; };
  const out = [];
  walk.full(ast, (x) => {
    if (x.type === 'Property' && isPsKey(x)) for (const h of failedIn(x.value)) out.push({ line: h.loc.start.line, fn: fnAt(h.start) });
    if (x.type === 'AssignmentExpression' && x.left.type === 'MemberExpression' && !x.left.computed && x.left.property.name === 'payment_status') for (const h of failedIn(x.right)) out.push({ line: h.loc.start.line, fn: fnAt(h.start) });
  });
  return out;
}
const callsOf = (src, name) => (src.match(new RegExp(`(?<![\\w.])${name}\\(`, 'g')) || []).length;
const declOf = (src, name) => (src.match(new RegExp(`function ${name}\\(`, 'g')) || []).length;

const live = execFileSync('git', ['ls-files', '*.js'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)
  .filter((f) => !/(^|\/)(node_modules|test|tools|contract|scripts)\//.test(f) && !/\.test\.js$|(^|\/)_[^/]*\.js$/.test(f));
assert.ok(live.length > 100, `premise: the live files (${live.length})`);

// (1)
const sites = [];
for (const f of live) {
  const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
  if (!src.includes("'failed'") && !src.includes('"failed"')) continue;
  let w; try { w = failedWriters(src); } catch (e) { throw new Error(`🔴 FAILED-SHAPE: cannot parse ${f}: ${e.message}`); }
  for (const s of w) sites.push({ f, ...s });
}
assert.ok(sites.length >= 5, `premise: the retired writer's sites are found (${sites.length})`);
const outside = sites.filter((s) => !(s.f === 'pixelpay-confirm.js' && s.fn === 'confirmOnlinePayment'));
assert.deepStrictEqual(outside, [], `🔴 FAILED-SHAPE: a live writer of payment_status 'failed' outside the retired confirmOnlinePayment: ${JSON.stringify(outside)}`);
ok(`every payment_status 'failed' write (${sites.length} sites) lies inside the retired confirmOnlinePayment`);

// (2)
const callers = [];
for (const f of live) {
  if (f === 'pixelpay-confirm.js') continue;
  const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
  if (callsOf(src, 'confirmOnlinePayment')) callers.push(f);
}
assert.deepStrictEqual(callers, ['index.js'], `🔴 FAILED-SHAPE: confirmOnlinePayment is called from ${JSON.stringify(callers)}`);
const idx = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');
assert.strictEqual(callsOf(idx, 'confirmOnlinePayment'), 1, '🔴 FAILED-SHAPE: index.js calls confirmOnlinePayment once (runConfirm)');
assert.deepStrictEqual([declOf(idx, 'runConfirm'), callsOf(idx, 'runConfirm') - declOf(idx, 'runConfirm')], [1, 0], '🔴 FAILED-SHAPE: runConfirm has NO call site (retired 2026-11-12)');
for (const f of live) if (f !== 'index.js' && callsOf(fs.readFileSync(path.join(ROOT, f), 'utf8'), 'runConfirm')) assert.fail(`🔴 FAILED-SHAPE: runConfirm called from ${f}`);
ok('confirmOnlinePayment stays unreachable: its one outside reference is runConfirm, which has no call site');

// probes — the detector is not vacuous
const probe = (code) => failedWriters(code).length;
assert.deepStrictEqual([
  probe("function a() { o.update({ payment_status: 'failed' }); }"),
  probe("function a() { o.update({ payment_status: x ? 'failed' : 'refunded' }); }"),
  probe("function a() { o.update({ [`orders/${id}/payment_status`]: 'failed' }); }"),
  probe("function a() { order.payment_status = 'failed'; }"),
  probe("function a() { o.update({ status: 'failed', note: 'failed' }); }"),
], [1, 1, 1, 1, 0], 'probes: each writer form caught; a non-payment_status "failed" ignored');
assert.deepStrictEqual(failedWriters("function other() { o.update({ payment_status: 'failed' }); }").map((s) => s.fn), ['other'], 'probe: the enclosing function is named');
assert.deepStrictEqual([callsOf('runConfirm(db)', 'runConfirm'), callsOf('x.runConfirm(db)', 'runConfirm'), callsOf('function runConfirm(', 'runConfirm')], [1, 0, 1], 'probe: call counting');
ok('probes: every writer form and a revived caller are caught');

console.log(`failed-shape.guard: OK (${n})`);
