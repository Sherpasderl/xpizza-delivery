'use strict';
// CONVERGENCE §1 — the ONE module that names the RTDB projection path restaurants/{rid}/platform_config (the single-writer guard
// enforces it: platform-config-single-writer.guard). The generator WRITES through projectionRef; the reader READS through it.
const { RID_RE } = require('./source');
function projectionPath(rid) {
  if (typeof rid !== 'string' || !RID_RE.test(rid)) throw new Error('platform_config: bad restaurant id');
  return `restaurants/${rid}/platform_config`;
}
const projectionRef = (db, rid) => db.ref(projectionPath(rid));
// G6 S2 (Codex #643): the node may carry `audit_keys` — the Sherpa-admin audit's proofs / voids of «Publicar ahora» attempts, read and
// written INSIDE the generator's own transaction (admin/audit.js). They are bookkeeping, never projection: a node holding nothing
// else (a void placed before the first projection) is NO projection.
const hasProjection = (raw) => raw != null && !(typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).every((k) => k === 'audit_keys'));
const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object'
  ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v));
module.exports = { projectionRef, projectionPath, hasProjection, canonical };
