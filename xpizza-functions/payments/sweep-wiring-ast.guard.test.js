'use strict';
// Codex #203 P1-3: a same-line edit once put the sweep's missing-attempt and stale-capture branches BEHIND an inline `//` comment, and a
// text-matching pin still passed (the text was there — as a comment). This guard reads the SYNTAX TREE of index.js (acorn, the parser the
// census already uses), never the text: inside sweepStalePending's per-order loop, each exit is a real, executable statement.
//   SWA-L1        `if (!attempt) { … toPerson(…) … continue; }` is a statement of the loop body (L1: the missing-attempt exit)
//   SWA-CAPTURE   `if (attempt.status === 'capturing' || …) { … escalateStaleCapture(…) … }` is a statement of the loop body
//   SWA-ORDER     toPerson is declared in the loop body BEFORE the L1 exit, and the L1 exit precedes the capture branch
//   SWA-COMMENT   no comment in the loop body contains `if (!attempt)` (the shape of the bug)
//   SWA-EVIDENCE  the hosted charge's retireAttempt forwards the create evidence to retireUnissuedAttempt (Codex #203 P1-2)
// Run: node payments/sweep-wiring-ast.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const acorn = require('acorn');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
const comments = [];
const ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true, allowHashBang: true, onComment: comments });

const walk = (node, fn) => { if (!node || typeof node.type !== 'string') return; fn(node); for (const k of Object.keys(node)) { const v = node[k]; if (Array.isArray(v)) v.forEach((c) => walk(c, fn)); else if (v && typeof v.type === 'string') walk(v, fn); } };
const textOf = (node) => src.slice(node.start, node.end);

// exports.sweepStalePending = onSchedule(opts, async () => { … })
let handler = null;
walk(ast, (node) => {
  if (node.type === 'AssignmentExpression' && textOf(node.left) === 'exports.sweepStalePending' && node.right.type === 'CallExpression') {
    handler = node.right.arguments.find((a) => a.type === 'ArrowFunctionExpression' || a.type === 'FunctionExpression');
  }
});
assert.ok(handler, 'premise: exports.sweepStalePending = onSchedule(…, async () => …) is found in the syntax tree');
let loop = null;
walk(handler.body, (node) => { if (!loop && node.type === 'ForOfStatement' && /Object\.keys\(orders\)/.test(textOf(node.right))) loop = node; });
assert.ok(loop && loop.body.type === 'BlockStatement', 'premise: the per-order loop `for (const orderId of Object.keys(orders))`');
const body = loop.body.body;

const isNotAttempt = (t) => t && t.type === 'UnaryExpression' && t.operator === '!' && t.argument.type === 'Identifier' && t.argument.name === 'attempt';
const l1 = body.findIndex((s) => s.type === 'IfStatement' && isNotAttempt(s.test));
assert.ok(l1 >= 0, '🔴 SWA-L1: `if (!attempt)` is an EXECUTABLE statement of the sweep loop (not a comment, not nested away)');
const l1Text = textOf(body[l1].consequent);
assert.ok(/\btoPerson\(/.test(l1Text) && /\bcontinue\b/.test(l1Text), '🔴 SWA-L1: the missing-attempt exit calls toPerson and continues with the next order');
ok('SWA-L1: the missing-attempt exit is a real statement of the loop (toPerson, then continue)');

const cap = body.findIndex((s) => s.type === 'IfStatement' && /attempt\.status === 'capturing'/.test(textOf(s.test)));
assert.ok(cap >= 0, '🔴 SWA-CAPTURE: the stale-capture branch is an EXECUTABLE statement of the sweep loop');
assert.ok(/\bescalateStaleCapture\(/.test(textOf(body[cap].consequent)), '🔴 SWA-CAPTURE: it escalates the stale capture');
ok('SWA-CAPTURE: the stale-capture escalation is a real statement of the loop');

const tp = body.findIndex((s) => s.type === 'VariableDeclaration' && s.declarations.some((d) => d.id.name === 'toPerson'));
assert.ok(tp >= 0 && tp < l1 && l1 < cap, `🔴 SWA-ORDER: toPerson declared (${tp}) before the L1 exit (${l1}), which precedes the capture branch (${cap})`);
ok('SWA-ORDER: toPerson → the L1 exit → the capture branch, in that order');

const inLoop = comments.filter((c) => c.start >= loop.body.start && c.end <= loop.body.end);
assert.deepStrictEqual(inLoop.filter((c) => /if \(!attempt\)|escalateStaleCapture\(/.test(c.value)).map((c) => c.value.slice(0, 80)), [], '🔴 SWA-COMMENT: no comment in the loop holds the exits\' code');
ok('SWA-COMMENT: no comment in the sweep loop swallows the exits\' code');
// SWA-EVIDENCE (Codex #203 P1-2): the hosted charge's retireAttempt forwards the create evidence to the writer (else every new rejection
// would be stored WITHOUT its proof and park forever — safe, but D1 would silently never fire)
{
  const hits = [];
  walk(ast, (node) => {
    if (node.type === 'Property' && node.key && (node.key.name === 'retireAttempt') && node.value.type === 'ArrowFunctionExpression'
      && node.value.body.type === 'CallExpression' && textOf(node.value.body.callee) === 'retireUnissuedAttempt') hits.push(node.value);
  });
  assert.ok(hits.length >= 1, 'premise: the hosted charge wires retireAttempt to retireUnissuedAttempt');
  for (const f of hits) {
    const third = f.params[2]; const args = f.body.arguments;
    assert.ok(third && third.type === 'Identifier' && args.length === 5 && args[4].type === 'Identifier' && args[4].name === third.name, `🔴 SWA-EVIDENCE: retireAttempt forwards its 3rd argument (the create evidence) to the writer: ${textOf(f).slice(0, 120)}`);
  }
  ok(`SWA-EVIDENCE: every retireAttempt → retireUnissuedAttempt wiring (${hits.length}) forwards the create evidence`);
}
console.log(`sweep-wiring-ast.guard: OK (${n})`);
