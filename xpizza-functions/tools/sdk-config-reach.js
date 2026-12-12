'use strict';
// The SDK_PP_CONFIG reach set, DERIVED from the code (moved verbatim from sdk-config-bindings.guard.test.js, S-1 PLAN-capp-S1-admission r4
// §2.4.4: ONE derivation, read by the guard AND by tools/sdk-config-set.js, which prints the owner's exact scoped redeploy command for the
// functions that bind the secret). CONFIG_READERS: reviewed exports that bind SDK_PP_CONFIG to CLASSIFY it but never reach the provider.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FN = path.join(__dirname, '..');
// Codex S7 r1 P2-1: the reach set is DERIVED from the code (export → handler → deps), never hard-coded:
//   payments/sdk/functions.js  an export reaches iff its handler is handlerOf('n') with n in the PSP_HANDLERS set literal, or it calls
//                              productionDeps( directly;
//   merchant/merchant-wiring.js an export reaches iff its handler uses a name tainted by the injected cancelCore() (fixpoint);
//   index.js                   an export reaches iff its handler — the SDK_MODE branches kept ONLY for placeSdkOrder's app
//                              (placeSdkApp mounts chargeOnlineApp in SDK mode) — contains productionDeps( / cancelOrderCore( /
//                              cancelSdkOrder( or a top-level name tainted by them (fixpoint).
// MIN is only a non-vacuity floor (the derivation must at least find these).
const acorn = require('acorn');
const MIN = ['cancelPaidOrder', 'merchantReject', 'placeSdkOrder', 'placeSdkStatus'];
const TOKENS = ['productionDeps(', 'cancelOrderCore(', 'cancelSdkOrder('];
const parse = (f) => { const src = fs.readFileSync(path.join(FN, f), 'utf8'); return { src, ast: acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true }) }; };
const walk = (x, fn) => { if (!x || typeof x.type !== 'string') return; fn(x); for (const k of Object.keys(x)) { const v = x[k]; if (Array.isArray(v)) v.forEach((c) => walk(c, fn)); else if (v && typeof v.type === 'string') walk(v, fn); } };
const textOf = (src, x) => src.slice(x.start, x.end);
// top-level names whose definition (transitively) contains a token
function tainted(src, ast, tokens) {
  const defs = [];
  for (const st of ast.body) {
    if (st.type === 'FunctionDeclaration' && st.id) defs.push([st.id.name, textOf(src, st)]);
    if (st.type === 'VariableDeclaration') for (const d of st.declarations) if (d.id.type === 'Identifier' && d.init) defs.push([d.id.name, textOf(src, d.init)]);
  }
  const T = new Set();
  for (let changed = true; changed;) {
    changed = false;
    for (const [name, text] of defs) if (!T.has(name) && (tokens.some((t) => text.includes(t)) || [...T].some((n) => new RegExp(`(?<![A-Za-z0-9_$.])${n}\\b`).test(text)))) { T.add(name); changed = true; }
  }
  return T;
}
const reaches = (text, tokens, T) => tokens.some((t) => text.includes(t)) || [...T].some((n) => new RegExp(`(?<![A-Za-z0-9_$.])${n}\\b`).test(text));
function deriveReach() {
  const reach = new Set();
  { // payments/sdk/functions.js
    const { src, ast } = parse('payments/sdk/functions.js');
    let psp = null;
    walk(ast, (x) => { if (x.type === 'VariableDeclarator' && x.id.name === 'PSP_HANDLERS' && x.init && x.init.type === 'NewExpression') psp = new Set(x.init.arguments[0].elements.map((e) => e.value)); });
    assert.ok(psp && psp.size, 'SCB-DERIVE premise: the PSP_HANDLERS set literal');
    walk(ast, (x) => {
      if (x.type !== 'AssignmentExpression' || x.left.type !== 'MemberExpression' || x.left.object.name !== 'exports' || x.right.type !== 'CallExpression') return;
      const h = x.right.arguments[x.right.arguments.length - 1]; const ht = h ? textOf(src, h) : '';
      const m = ht.match(/handlerOf\('([A-Za-z]+)'\)/);
      if ((m && psp.has(m[1])) || ht.includes('productionDeps(')) reach.add(x.left.property.name);
    });
  }
  { // merchant/merchant-wiring.js
    const { src, ast } = parse('merchant/merchant-wiring.js');
    const T = tainted(src, ast, ['cancelCore()']);
    walk(ast, (x) => {
      if (x.type !== 'Property' || !x.value || x.value.type !== 'CallExpression' || x.value.callee.name !== 'onCall') return;
      const h = x.value.arguments[x.value.arguments.length - 1];
      if (h && reaches(textOf(src, h), ['cancelCore()'], T)) reach.add(x.key.name || x.key.value);
    });
  }
  { // index.js
    const { src, ast } = parse('index.js');
    const T = tainted(src, ast, TOKENS);
    const appHandler = (app) => { let h = null; walk(ast, (x) => { if (!h && x.type === 'CallExpression' && x.callee.type === 'MemberExpression' && x.callee.object.name === app && x.callee.property.name === 'all') h = x.arguments[1]; }); return h; };
    const withoutSdkBranches = (node) => { let t = textOf(src, node); const cuts = []; walk(node, (x) => { if (x.type === 'IfStatement' && x.test.type === 'Identifier' && x.test.name === 'SDK_MODE') cuts.push([x.consequent.start - node.start, x.consequent.end - node.start]); }); for (const [a, b] of cuts.sort((p, q) => q[0] - p[0])) t = t.slice(0, a) + '{}' + t.slice(b); return t; };
    walk(ast, (x) => {
      if (x.type !== 'AssignmentExpression' || x.left.type !== 'MemberExpression' || x.left.object.name !== 'exports' || x.right.type !== 'CallExpression') return;
      const h = x.right.arguments[x.right.arguments.length - 1]; if (!h) return;
      let text;
      if (h.type === 'Identifier' && h.name === 'placeSdkApp') text = textOf(src, appHandler('chargeOnlineApp'));   // SDK mode: every branch
      else if (h.type === 'Identifier' && appHandler(h.name)) text = withoutSdkBranches(appHandler(h.name));     // hosted mode: SDK branches never run
      else text = textOf(src, h);
      if (reaches(text, TOKENS, T)) reach.add(x.left.property.name);
    });
  }
  return [...reach].sort();
}
// S-1: the readiness read classifies the config (it binds the secret) and never reaches the provider
const CONFIG_READERS = Object.freeze(['sdkConfigReadiness']);
// every export that must bind SDK_PP_CONFIG: the provider-reaching ones and the reviewed config readers
const bindingSet = () => [...new Set([...deriveReach(), ...CONFIG_READERS])].sort();
module.exports = { deriveReach, CONFIG_READERS, bindingSet, MIN, TOKENS };
