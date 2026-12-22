'use strict';
// entry-mode-wiring.guard.test.js — the SECOND line behind the behavioural cells (PLAN-5f-entry-mode-verified r1 §3): the syntax tree
// of index.js shows the resolver called exactly ONCE in each of the four public handlers, on the handler's own body, with the resolved
// restaurant and the client headers, BEFORE that handler's tip check and guest gates; and no handler, gate or member check decides
// «is this the app?» from the client's deployment header any more. Run: node entry-mode-wiring.guard.test.js
// It cannot prove once-per-REQUEST: that is behavioural — test/entry-mode-exports.emulator.test.js drives every export with the REAL
// resolver counted (web, native, markerless; a form-less restaurant and one with a form) and reads the price + PIN outcome.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const acorn = require('acorn');
// a minimal ancestor walk (acorn-walk is not a dependency here)
const fullAncestor = (root, visit) => { const anc = []; (function go(node) { if (!node || typeof node.type !== 'string') return; anc.push(node); visit(node, anc); for (const k of Object.keys(node)) { const v = node[k]; if (Array.isArray(v)) v.forEach(go); else if (v && typeof v.type === 'string') go(v); } anc.pop(); })(root); };
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const src = read('index.js');
const ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true });
const text = (node) => src.slice(node.start, node.end);

// every call of require('./entry-mode').applyEntryMode(...)
const calls = [];
fullAncestor(ast, (node, anc) => {
  if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression' || node.callee.property.name !== 'applyEntryMode') return;
  assert.strictEqual(text(node.callee.object), "require('./entry-mode')", '🔴 the resolver is the entry-mode module\'s');
  const fn = anc.slice(0, -1).reverse().find((a) => /Function/.test(a.type));
  calls.push({ node, fn });
});
assert.strictEqual(calls.length, 4, `🔴 exactly FOUR resolver calls in index.js (createOrder, the shared charge handler, quoteOrder, quoteRedemption) — found ${calls.length}`);
assert.strictEqual(new Set(calls.map((c) => c.fn)).size, 4, '🔴 one resolver call per handler function (never twice in one request)');
for (const { node } of calls) {
  assert.strictEqual(node.arguments.length, 2);
  assert.strictEqual(text(node.arguments[0]), 'body', '🔴 the resolver writes onto the handler\'s own body');
  assert.strictEqual(text(node.arguments[1]).replace(/\s+/g, ' '), '{ rid: restaurantId, clientHdr }', '🔴 the resolver is given the RESOLVED restaurant and the client headers (no injected manifest in production)');
}
ok('four resolver calls, one per handler function, each (body, { rid: restaurantId, clientHdr })');

// in each handler: restaurant resolution < the resolver < the tip check and every consumer of the mode
const NAMES = ['createOrder', 'chargeOnlineOrder', 'quoteOrder', 'quoteRedemption'];
const seen = [];
for (const { node, fn } of calls) {
  const body = src.slice(fn.start, fn.end); const at = node.start - fn.start;
  const rid = body.indexOf('resolveRestaurantId(body.restaurant_id');
  assert.ok(rid >= 0 && rid < at, '🔴 the resolver runs AFTER the restaurant is resolved');
  // the statement right after the resolver refuses on .refuse
  assert.ok(/^\); if \(entryMode\.refuse\) return res\.status\(400\)\.json\(/.test(body.slice(node.end - fn.start - 1)), '🔴 a refusal is answered 400 at once');
  for (const later of ['TIP.refuse(', 'DW.loadPricing(', 'entryMode.mode', 'createOrderRefusal(', 'chargeGate(', 'chargeUidOf(', 'DW.deliveryFor(', 'DW.quoteDeliveryFor(', 'DW.isApp(', 'validateOrderPayload(', 'schedule-only\').handle(']) {
    const i = body.indexOf(later);
    if (i >= 0) assert.ok(i > at, `🔴 «${later}» must come after the resolver in its handler`);
  }
  const m = /resolved ONCE here \((\w+)\)/.exec(body.slice(at, at + 600)); assert.ok(m, '🔴 each call site names its handler'); seen.push(m[1]);
}
assert.deepStrictEqual([...seen].sort(), [...NAMES].sort(), '🔴 the four call sites are the four handlers');
ok('each handler: restaurant resolution → the resolver (400 on refuse) → the tip check, pricing, validation, guest gates and delivery quote');

// no «is this the app?» decision from the client's deployment header
assert.ok(!/clientHdr\.deployment\s*[!=]==/.test(src), '🔴 index.js compares the client deployment header again');
for (const [f, re, why] of [
  ['index.js', /cappMemberUid\((?:getDatabase\(\)|db), clientHdr\b/, 'the member check is fed the header'],
  ['index.js', /createOrderRefusal\(clientHdr\b/, 'the createOrder guest gate is fed the header'],
  ['index.js', /chargeGate\(\{\s*clientHdr\b/, 'the charge guest gate is fed the header'],
  ['checkout-guest-gate.js', /isCappGuest|readClientHeaders/, 'the guest gate reads the header'],
  ['checkout-guest-lib.js', /function isCappGuest/, 'the header-keyed discriminator is back'],
  ['member-auth.js', /clientHdr|CAPP_DEPLOYMENT/, 'the member check reads the header'],
  ['delivery/delivery-wire.js', /cappMemberUid\(db, require\('\.\.\/client-floor'\)/, 'the quote member check reads the header'],
]) assert.ok(!re.test(read(f)), `🔴 ${f}: ${why}`);
const count = (needle) => src.split(needle).length - 1;
// S-1 (PLAN-capp-S1-admission r4 §2.2.1): the card handler's member check moved, line for line, into member-auth.cappEligibleUid (THE
// eligibility step, shared with sdkPayStatus) — it is still a member check in index.js, still on the RESOLVED mode, and the step itself
// hands that mode, unchanged, to cappMemberUid (no header read in between)
assert.strictEqual(count('cappMemberUid(') + count('cappEligibleUid('), 3, 'premise: three member checks in index.js');
assert.strictEqual(count('cappMemberUid(getDatabase(), entryMode.mode, ') + count('cappMemberUid(db, entryMode.mode, ') + count('cappEligibleUid(getDatabase(), entryMode.mode, '), 3, '🔴 every member check in index.js takes the RESOLVED mode');
{
  const ma = read('member-auth.js'); const i = ma.indexOf('async function cappEligibleUid(db, mode, decoded) {'); const body = i < 0 ? '' : ma.slice(i, ma.indexOf('\n}\n', i));
  assert.ok(body && /return cappMemberUid\(db, mode, /.test(body) && !/clientHdr|CAPP_DEPLOYMENT|deployment/.test(body), '🔴 member-auth.cappEligibleUid passes the RESOLVED mode through to cappMemberUid');
}
assert.ok(/createOrderRefusal\(entryMode\.mode, customer_uid, body\)/.test(src) && /chargeGate\(\{ mode: entryMode\.mode, uid: customer_uid, body,/.test(src) && /entryMode\.mode === 'app'\n\s+&& \(await require\('\.\/checkout-guest-gate'\)\.chargeUidOf\(req, \{ getAuth, getDatabase, attributionUid, mode: entryMode\.mode \}\)\) === null/.test(src), '🔴 the three guest gates take the resolved mode');
ok('no handler, gate or member check decides from the client deployment header; all take the resolved mode');
{ // the slice's inverse for index.js (consumed by the own pins of psweep / bdisc, which compare index.js with the assembly tip)
  const INV = require('./tools/entrymode-module-inverse'); const cp = require('child_process');
  const base = cp.execFileSync('git', ['show', `${INV.BASE}:xpizza-functions/index.js`], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 27 });
  const own = require('./tools/pinrollout-module-inverse').unapplyPinRollout('index.js', require('./tools/p2aiso-module-inverse').unapplyP2aIsoModule('index.js', require('./tools/payouts-module-inverse').unapplyPayouts('index.js', require('./tools/g6s1-module-inverse').unapplyG6S1('index.js', require('./tools/s1-module-inverse').unapplyS1Admission('index.js', require('./tools/d9-inverse').unapplyD9('index.js', require('./tools/merit-index-inverse').unapplyMeritIndex('index.js', require('./tools/gcp-cost-p1a-inverse').unapplyGcpCostP1a('index.js', require('./tools/minver-inverse').unapplyMinVersion('index.js', require('./tools/duid-inverse').unapplyDuidGate('index.js', src))))))))));   // minus the pin-rollout slice (5f, newer; disjoint hunks): this pin is about the entry-mode edits only
  assert.notStrictEqual(own, base, 'non-vacuity — index.js carries the entry-mode edits');
  assert.strictEqual(INV.unapplyEntryMode('index.js', own), base, `🔴 index.js minus the entry-mode hunks is not ${INV.BASE}:index.js`);
  for (const h of INV.HUNKS) { const k = Math.floor(h.now.length / 2); assert.throws(() => INV.unapplyEntryMode('index.js', own.replace(h.now, h.now.slice(0, k) + '\u0000' + h.now.slice(k + 1))), /occurs 0 times/, '🔴 a byte inside a hunk is not noticed'); }
  ok(`tools/entrymode-module-inverse: ${INV.HUNKS.length} hunks return index.js to ${INV.BASE} byte-for-byte; a tampered hunk is refused`);
}
console.log(`entry-mode-wiring.guard: OK (${n})`);
