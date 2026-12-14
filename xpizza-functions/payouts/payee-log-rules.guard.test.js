'use strict';
// PAYOUTS S11 C2 fold (Codex #599 P2, advisor 12-03) — the payee-map log gains ONLY an index: ledger_settings/payees/log
// .indexOn ["payee","rid"], so the Pagos reads query ONE payee's / ONE rid's entries instead of downloading the whole log. Client access
// stays EXACTLY as before the fold: no .read / .write anywhere on the path (the rules' default deny; only the Admin SDK — the owner CLI
// tools/payout-payee.js and the server reads — touches it), and no cascading root grant. The f2-narrow artifacts carry the same node.
// Run: node payouts/payee-log-rules.guard.test.js
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const REF = path.join(__dirname, '..', '..', 'xpizza-reference');
const files = ['database.rules.json', 'f2-narrow/N-human.rules.json', 'f2-narrow/N-full.rules.json'];
for (const f of files) {
  const rules = JSON.parse(fs.readFileSync(path.join(REF, f), 'utf8')).rules;
  const node = rules.ledger_settings;
  assert.deepStrictEqual(node, { payees: { log: { '.indexOn': ['payee', 'rid'] } } }, `🔴 PAYEE-LOG-RULES ${f}: ledger_settings must be exactly the index (no access rule)`);
  for (const k of ['.read', '.write']) assert.ok(!(k in rules), `🔴 PAYEE-LOG-RULES ${f}: a root ${k} would cascade over the log`);
  // no wildcard sibling at the root that could match `ledger_settings` and grant access
  for (const [k, v] of Object.entries(rules)) if (k.startsWith('$')) assert.ok(!JSON.stringify(v).includes('".read"') && !JSON.stringify(v).includes('".write"'), `🔴 PAYEE-LOG-RULES ${f}: root wildcard ${k} grants access`);
}
console.log(`payee-log rules guard: index only, default deny, ${files.length} rule files OK`);
