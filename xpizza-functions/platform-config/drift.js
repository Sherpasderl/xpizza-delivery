'use strict';
// CONVERGENCE §1 — the DRIFT check (read-only): does the projection equal a fresh generation from the current portal source?
//   → { rid, state: 'in_sync' | 'not_projected' | 'behind' | 'drift' | 'orphan_projection' | 'unconfigured' | 'source_invalid' }
// Names and states only — no field value is ever printed (the tool prints this object).
const { readPlatformSource } = require('./source');
const { projectionRef, hasProjection, canonical } = require('./projection');
const { decodeFields } = require('./rtdb-encoding');

// the state of ONE (source, projection) pair, both already read — pure, so a caller that also returns the source's fields derives the
// state from the very snapshot it shows (G6 S1, Codex #610: never a second source read)
function driftState(src, raw) {
  const proj = hasProjection(raw) ? raw : null;   // audit bookkeeping alone is no projection
  if (!src) return proj == null ? 'unconfigured' : 'orphan_projection';
  if (proj == null) return 'not_projected';
  if (!Number.isSafeInteger(proj.source_version) || proj.source_version > src.version) return 'drift';
  if (proj.source_version < src.version) return 'behind';
  return canonical(decodeFields(proj.fields)) === canonical(src.fields) ? 'in_sync' : 'drift';
}
const readProjection = async (db, rid) => (await projectionRef(db, rid).once('value')).val();

async function checkDrift({ fs, db }, rid) {
  let src;
  try { src = await readPlatformSource(fs, rid); } catch (_) { return { rid, state: 'source_invalid' }; }
  return { rid, state: driftState(src, await readProjection(db, rid)) };
}

module.exports = { checkDrift, driftState, readProjection };
