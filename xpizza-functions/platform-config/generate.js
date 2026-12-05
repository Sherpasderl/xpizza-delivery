'use strict';
// CONVERGENCE §1 — the GENERATOR: portal source store → the RTDB projection. It is the projection's ONLY writer.
//   restaurants/{rid}/platform_config = { schema_version, source_version, generated_at, fields }
// ONE RTDB transaction, MONOTONIC (plan §0 sync/version rule): a projection never moves to an OLDER source_version; the same
// version with the same fields is a no-op; the same version with DIFFERENT fields is a conflict (refused — something wrote outside
// the generator); a newer version replaces it whole. The updater never returns undefined (the Admin SDK first-run-on-null rule):
// "no change" returns the raw current value.
// G6 S2 (Codex #643 P2) — `proof`: the audit participant of ONE «Publicar ahora» attempt (admin/audit-proof.js), given its place in
// THIS transaction: a void there (the audit sweep closed the attempt) ⇒ `voided`, nothing projected; otherwise the attempt's proof is
// stamped with the write (or onto a projection already at this revision) — so «projected by this attempt» and «proved» are one
// commit. The node's audit_keys are carried across every write, whoever generates. `expectVersion`: the source revision the caller
// means — another one ⇒ `source_moved`, nothing projected.
const S = require('./schema');
const { readPlatformSource } = require('./source');
const { projectionRef, canonical } = require('./projection');
const { decodeFields } = require('./rtdb-encoding');   // Codex run 5 P1: RTDB drops null / [] — the stored node is DECODED before any compare

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
function projectionUpdater(next, out, proof = null) {
  return (raw) => {
    if (proof && proof.state(raw) === 'void') { out.outcome = 'voided'; return raw; }
    const keys = isObj(raw) && isObj(raw.audit_keys) ? { audit_keys: raw.audit_keys } : {};
    const stamp = (n) => (proof && proof.state(raw) === 'none' ? proof.stamp(n, raw, { prior_rev: next.source_version, new_rev: next.source_version }) : n);
    if (raw == null) { out.outcome = 'written'; return stamp(next); }
    const v = raw && Number.isSafeInteger(raw.source_version) ? raw.source_version : -1;   // (a node holding audit keys alone: -1 ⇒ written over, keys kept)
    if (v > next.source_version) { out.outcome = 'stale_refused'; return raw; }
    if (v === next.source_version) {
      out.outcome = canonical(decodeFields(raw.fields)) === canonical(next.fields) && raw.schema_version === next.schema_version ? 'unchanged' : 'conflict';
      return out.outcome === 'unchanged' ? stamp(raw) : raw;   // already at this revision: the attempt's outcome IS that — proved here
    }
    out.outcome = 'written'; return stamp({ ...next, ...keys });
  };
}

// → { rid, outcome: 'written' | 'unchanged' | 'stale_refused' | 'conflict' | 'no_source' | 'voided' | 'source_moved', source_version? }
async function generatePlatformConfig({ fs, db, now = Date.now(), proof = null, expectVersion }, rid) {
  const src = await readPlatformSource(fs, rid);              // a malformed source THROWS — nothing is projected
  if (!src) return { rid, outcome: 'no_source' };
  if (expectVersion !== undefined && src.version !== expectVersion) return { rid, outcome: 'source_moved', source_version: src.version };
  const next = { schema_version: S.SCHEMA_VERSION, source_version: src.version, generated_at: now, fields: src.fields };   // RTDB itself omits the empty values (rtdb-encoding documents the wire form)
  const out = {};
  await projectionRef(db, rid).transaction(projectionUpdater(next, out, proof));
  return { rid, outcome: out.outcome, source_version: src.version };
}

module.exports = { generatePlatformConfig, projectionUpdater };
