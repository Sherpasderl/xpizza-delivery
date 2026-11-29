'use strict';
// bulk «Descartar» (PLAN-5f-bulk-descartar r0) — its one index.js edit is REAL code (the syntax tree, never the text: a same-line edit once
// hid code behind an inline comment, Codex #203 P1-3).
//   RBD-EXPORT   `exports.bulkDiscardStaleCheckouts = require('./payments/bulk-discard').endpoint({ onRequest,
//                authorize: authorizeDispatcherActionWithUid, getDatabase, resolveDeps, sanitizeText })` is an executable top-level statement —
//                the dispatcher gate (the module then requires a dispatcher identity) and the single «Descartar»'s OWN deps (resolveDeps)
// Run: node payments/bulk-discard-wiring.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const acorn = require('acorn');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
const ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true, allowHashBang: true });
const textOf = (node) => src.slice(node.start, node.end);
const hits = [];
for (const st of ast.body) {
  if (st.type === 'ExpressionStatement' && st.expression.type === 'AssignmentExpression' && textOf(st.expression.left) === 'exports.bulkDiscardStaleCheckouts') hits.push(st.expression.right);
}
assert.strictEqual(hits.length, 1, '🔴 RBD-EXPORT: exactly one top-level `exports.bulkDiscardStaleCheckouts = …`');
const call = hits[0];
assert.ok(call.type === 'CallExpression' && textOf(call.callee) === "require('./payments/bulk-discard').endpoint", `🔴 RBD-EXPORT: the module's endpoint factory (got ${textOf(call).slice(0, 80)})`);
const arg = call.arguments[0];
const prop = (k) => arg && arg.type === 'ObjectExpression' && arg.properties.find((p) => p.key && p.key.name === k);
assert.ok(prop('authorize') && textOf(prop('authorize').value) === 'authorizeDispatcherActionWithUid', '🔴 RBD-EXPORT: authorize is authorizeDispatcherActionWithUid');
assert.ok(prop('resolveDeps') && textOf(prop('resolveDeps').value) === 'resolveDeps', '🔴 RBD-EXPORT: the single «Descartar»\'s own deps (resolveDeps)');
for (const k of ['onRequest', 'getDatabase', 'sanitizeText']) assert.ok(prop(k) && textOf(prop(k).value) === k, `RBD-EXPORT: ${k} is passed through`);
assert.ok(!/MAKE_SECRET/.test(textOf(call)), 'RBD-EXPORT: never the order-intake secret');
ok('RBD-EXPORT: the bulk endpoint is wired with the dispatcher gate and the single «Descartar»\'s own deps (real code)');
console.log(`bulk-discard-wiring.guard: OK (${n})`);
