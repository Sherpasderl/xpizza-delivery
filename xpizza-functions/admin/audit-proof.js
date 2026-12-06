'use strict';
// admin/audit-proof.js — G6 S2: the audit PROOF inside a writer's own RTDB transaction. A LEAF (no requires): the audited writers
// (branches/branch-store.js) take it without pulling the audit log, its sweep or the config stores into their closure; admin/audit.js
// re-exports every name here (ONE definition).
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const rev = (v) => (Number.isSafeInteger(v) ? v : null);

// ── the PROOF, inside a writer's RTDB transaction ───────────────────────────────────────────────────────────────────────────
// `cur` = the node the writer transacts on. voided(cur, key) ⇒ the writer answers audit_voided and writes nothing.
const voided = (cur, key) => isObj(cur) && isObj(cur.audit_keys) && cur.audit_keys[key] === 'void';
const proved = (cur, key) => (isObj(cur) && isObj(cur.audit_keys) && isObj(cur.audit_keys[key]) ? cur.audit_keys[key] : null);
// the writer's next value, carrying the proof (the node's other audit keys are kept)
const withProof = (next, cur, key, revs) => ({ ...next, audit_keys: { ...(isObj(cur) && isObj(cur.audit_keys) ? cur.audit_keys : {}), [key]: { prior_rev: rev(revs.prior_rev), new_rev: rev(revs.new_rev) } } });

// the participant a writer takes (branches/branch-store.js proofOf): this attempt's place in the writer's own transaction. `month`
// (the attempt's record month) lets a multi-step op BIND itself to the attempt durably (see settlementOf).
const proofFor = (key, month) => ({ key, ...(month !== undefined ? { month } : {}), state: (node) => (voided(node, key) ? 'void' : (proved(node, key) ? 'proved' : 'none')), stamp: (next, node, revs) => withProof(next, node, key, revs) });

// ── the DURABLE settlement of an attempt (Codex #643 P1) ──────────────────────────────────────────────────────────────────────
// The record admin_audit/{month}/{key} is create-once and never pruned (a void and a proof ARE pruned, a day after the record).
// → 'committed' | 'refused' | null (not settled yet: then the proof / void in the target still decides, and cannot have been pruned)
const recordPath = (month, key) => `admin_audit/${month}/${key}`;
async function settlementOf(db, key, month) {
  const r = (await db.ref(recordPath(month, key)).once('value')).val();
  return isObj(r) && typeof r.outcome === 'string' ? (r.outcome === 'committed' ? 'committed' : 'refused') : null;
}

module.exports = { voided, proved, withProof, proofFor, recordPath, settlementOf };
