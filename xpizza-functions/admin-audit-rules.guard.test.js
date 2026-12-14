'use strict';
// G6 S2 (PLAN-5f-G6-B13-admin-cores r0 §2, r1 §6) — the Sherpa-admin AUDIT nodes are SERVER-ONLY in the RTDB rules: no client of
// any role reads or writes the trail, the outbox, the «last change» index, the prune list, or a restaurant's audit keys.
//   🔴 AAR-NODES    each node has exactly .read:false / .write:false (the two swept lists also carry .indexOn ['at'], the sweep's query)
//   🔴 AAR-NO-GRANT no rule at the root or at restaurants/$restaurant_id grants a read or a write that would cascade over them
//   🔴 AAR-PROOF-DOC the Firestore companion documents (admin_audit_proofs) fall under the global default-deny: no rule names them
// Run: node admin-audit-rules.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const raw = fs.readFileSync(path.join(__dirname, '..', 'xpizza-reference', 'database.rules.json'), 'utf8');
const rules = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, '')).rules;
const closed = (extra = {}) => ({ '.read': false, '.write': false, ...extra });

assert.deepStrictEqual(rules.admin_audit, closed(), '🔴 AAR-NODES: admin_audit');
assert.deepStrictEqual(rules.admin_audit_outbox, closed({ '.indexOn': ['at'] }), '🔴 AAR-NODES: admin_audit_outbox');
assert.deepStrictEqual(rules.admin_audit_last, closed(), '🔴 AAR-NODES: admin_audit_last');
assert.deepStrictEqual(rules.admin_audit_done, closed({ '.indexOn': ['done_at'] }), '🔴 AAR-NODES: admin_audit_done');
const rest = rules.restaurants.$restaurant_id;
assert.deepStrictEqual(rest.audit_keys, closed(), '🔴 AAR-NODES: restaurants/$restaurant_id/audit_keys');
console.log('  ✓ 1 the five audit nodes are closed to every client (the two swept lists indexed on `at`)');

for (const [where, node] of [['the root', rules], ['restaurants', rules.restaurants], ['restaurants/$restaurant_id', rest]]) {
  for (const k of ['.read', '.write']) assert.ok(node[k] === undefined || node[k] === false, `🔴 AAR-NO-GRANT: ${where} carries ${k} — it would cascade over the audit nodes`);
}
console.log('  ✓ 2 no cascading grant above them');

const fsRules = fs.readFileSync(path.join(__dirname, 'firestore.rules'), 'utf8');
assert.ok(!/admin_audit/.test(fsRules), '🔴 AAR-PROOF-DOC: firestore.rules names an admin_audit collection — the proofs must stay under the default-deny');
assert.ok(/match \/\{document=\*\*\} \{ allow read, write: if false; \}/.test(fsRules), '🔴 AAR-PROOF-DOC: the global default-deny is gone');
console.log('  ✓ 3 the Firestore proof documents are under the global default-deny');
console.log('\nadmin-audit-rules.guard: OK (3)');
