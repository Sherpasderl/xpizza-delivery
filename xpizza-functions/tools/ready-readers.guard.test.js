'use strict';
// G6 S5a (advisor condition 2026-12-15) — test/_ready-readers.js answers «ready» for facts whose real writers live elsewhere. It
// exists ONLY as the setup of suites that are not about readiness. This guard fails if:
//   • any PRODUCTION module (a file that is not a test, a test helper, or under test/) mentions it; or
//   • the readiness rule's own proof — admin/admin-activate.test.js and its world test/_activation-world.js — mentions it:
//     the rule stays proven from the real writers of every fact, never through a stub.
// Run: node tools/ready-readers.guard.test.js
const assert = require('assert');
const { readdirSync, readFileSync, statSync } = require('fs');
const { join, relative, sep } = require('path');
const ROOT = join(__dirname, '..');
const NAME = '_ready-readers';
const REAL_PROOF = ['admin/admin-activate.test.js', 'test/_activation-world.js'];
const SELF = 'tools/ready-readers.guard.test.js';
const GENERATED = 'tools/asm21-module-inverse.js';   // the generated, test-only inverse (asm21: B12b's layer folded into the assembly re-base): it may quote the changed test helpers' text
const isTestFile = (rel) => /\.test\.(js|mjs)$/.test(rel) || rel.startsWith('test/') || /(^|\/)_[^/]+\.js$/.test(rel);
// → the offences of one file: [rel, why]
function judge(rel, text) {
  if (rel === SELF || rel === `test/${NAME}.js` || rel === GENERATED) return [];
  if (!text.includes(NAME)) return [];
  if (REAL_PROOF.includes(rel)) return [[rel, 'the readiness rule is proven from the real writers only']];
  if (!isTestFile(rel)) return [[rel, 'a production module']];
  return [];
}
function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    if (n === 'node_modules' || n.startsWith('.')) continue;
    const p = join(dir, n); const st = statSync(p);
    if (st.isDirectory()) walk(p, out); else if (/\.(js|mjs|cjs)$/.test(n)) out.push(p);
  }
  return out;
}
const files = walk(ROOT).map((p) => relative(ROOT, p).split(sep).join('/'));
const users = files.filter((rel) => rel !== SELF && rel !== GENERATED && rel !== `test/${NAME}.js` && readFileSync(join(ROOT, rel), 'utf8').includes(NAME));
const bad = files.flatMap((rel) => judge(rel, readFileSync(join(ROOT, rel), 'utf8')));
assert.deepStrictEqual(bad, [], `🔴 READY-READERS-SCOPE: ${JSON.stringify(bad)}`);
assert.ok(users.length >= 1 && files.includes(`test/${NAME}.js`) && REAL_PROOF.every((f) => files.includes(f)), '🔴 READY-READERS-SCOPE: the helper, its users and the real-writer proof are all present (a rename must move this guard)');
// the guard judges: three probes are flagged, one control passes
assert.deepStrictEqual(judge('branches/branch-store.js', `require('../test/${NAME}')`).length, 1, '🔴 READY-READERS-PROBE: a production module');
assert.deepStrictEqual(judge('admin/admin-activate.test.js', `require('../test/${NAME}')`).length, 1, '🔴 READY-READERS-PROBE: the rule\'s own cells');
assert.deepStrictEqual(judge('test/_activation-world.js', `require('./${NAME}')`).length, 1, '🔴 READY-READERS-PROBE: the rule\'s world');
assert.deepStrictEqual(judge('branches/branch-races.test.js', `require('../test/${NAME}')`), [], 'control: a suite that is not about readiness');
console.log(`ready-readers.guard: OK (${users.length} users, all test setup: ${users.join(', ')})`);
