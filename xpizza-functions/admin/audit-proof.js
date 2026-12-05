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

// the participant a writer takes (branches/branch-store.js proofOf): this attempt's place in the writer's own transaction
const proofFor = (key) => ({ key, state: (node) => (voided(node, key) ? 'void' : (proved(node, key) ? 'proved' : 'none')), stamp: (next, node, revs) => withProof(next, node, key, revs) });

module.exports = { voided, proved, withProof, proofFor };
