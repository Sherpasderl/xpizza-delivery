'use strict';
// PAYOUTS S8b (PLAN-payouts-s8b r5 §8, Codex #613-6) — ledger/payout gains ONLY an index: ledger/payout/fiscal_queue .indexOn ["tried_at"],
// so the fiscal worker pages its queue by the least-recently-tried document (payouts/fiscal-worker.js) instead of downloading it. Client access
// stays EXACTLY as before: ledger/payout keeps its explicit `.read: false, .write: false` (server-only; the Admin SDK — the seal, the worker,
// the Pagos reads — touches it), no grant anywhere under it, and no cascading root grant. The f2-narrow artifacts carry the same node.
// Run: node payouts/payout-rules.guard.test.js
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const REF = path.join(__dirname, '..', '..', 'xpizza-reference');
const files = ['database.rules.json', 'f2-narrow/N-human.rules.json', 'f2-narrow/N-full.rules.json'];
for (const f of files) {
  const rules = JSON.parse(fs.readFileSync(path.join(REF, f), 'utf8')).rules;
  assert.deepStrictEqual(rules.ledger && rules.ledger.payout, { '.read': false, '.write': false, fiscal_queue: { '.indexOn': ['tried_at'] } },
    `🔴 PAYOUT-RULES ${f}: ledger/payout must stay server-only, with exactly the fiscal_queue index`);
  // PAYOUTS S10 (PLAN-payouts-s10-FINAL §2.9): disputes + dispute_uploads are server-only, with exactly their indexes
  assert.deepStrictEqual(rules.disputes, { '.read': false, '.write': false, '.indexOn': ['pending_by', 'review_since', 'init_pending_since', 'init_held_since', 'unposted_since', 'held_conflict_since', 'decided_at'] },
    `🔴 PAYOUT-RULES ${f}: disputes must stay server-only, with exactly its seven indexes`);
  assert.deepStrictEqual(rules.dispute_uploads, { '.read': false, '.write': false, '.indexOn': ['sweep_due_at'] }, `🔴 PAYOUT-RULES ${f}: dispute_uploads must stay server-only, with exactly the sweep index`);
  for (const k of ['.read', '.write']) {
    assert.ok(!(k in rules), `🔴 PAYOUT-RULES ${f}: a root ${k} would cascade over ledger/payout`);
    assert.ok(!(k in rules.ledger) || rules.ledger[k] === false, `🔴 PAYOUT-RULES ${f}: a ledger-level ${k} grant would cascade over ledger/payout`);
  }
  for (const [k, v] of Object.entries(rules)) if (k.startsWith('$')) assert.ok(!JSON.stringify(v).includes('".read"') && !JSON.stringify(v).includes('".write"'), `🔴 PAYOUT-RULES ${f}: root wildcard ${k} grants access`);
}
console.log(`payout rules guard: index only, server-only (ledger/payout, disputes, dispute_uploads), ${files.length} rule files OK`);
