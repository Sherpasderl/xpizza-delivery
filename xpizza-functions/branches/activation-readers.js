'use strict';
// G6 S5a — the readers of a BRAND ACTIVATION (branches/readiness.js): every item from its authority. Its own module: only the
// Sherpa-admin activation endpoints and the owner CLI load it, so the merchant portal's function groups (whose readers are
// branches/readiness-readers.js) load none of the catalog-integrity or platform-config code.
// NO routing reader: the address router's check is G1's — until it exists a brand that was never on answers routing_not_ready.
const { portalReaders, publishedAt } = require('./readiness-readers');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const val = async (db, p) => (await db.ref(p).once('value')).val();

// the catalog's readiness facts, ALL OF ONE READ OF THE ACTIVE POINTER (Codex #912 P2-1) — its version and generation:
//   published  = the ONE B12b verdict (readiness-readers.js publishedAt), judged for THAT version
//   certified  = THAT version's record says identity_certified (Sherpa's catalog identity certification)
//   generation = THAT pointer's (what the integrity observation must be OF)       version = THAT pointer's
async function catalogFacts(fs, db, catalogId) {
  const { version, generation } = await require('../catalog/catalog-firestore').getActivePointer(fs, catalogId);
  if (version == null) return { published: false, certified: false, generation: null, version: null };
  const v = await publishedAt(fs, db, catalogId, version);
  return { published: v.ok, certified: isObj(v.record) && v.record.identity_certified === true, generation, version };
}
// has the active pointer moved since `facts` were read? The evaluator asks LAST, after every other read: a publication that landed
// during the evaluation ⇒ stale (it never judges one generation's publication with another's certification or observation).
async function catalogMoved(fs, catalogId, facts) {
  const { version, generation } = await require('../catalog/catalog-firestore').getActivePointer(fs, catalogId);
  return !(isObj(facts) && (version == null ? null : version) === facts.version && (version == null ? null : generation) === facts.generation);
}

// the integrity monitor's observation of the catalog's ACTIVE version (catalog/identity-integrity-state.js applyActive), as the
// evaluator judges it: which generation it is of, its state, when, and how many violations are still open. No node ⇒ null.
async function integrityFacts(db, catalogId) {
  const n = await val(db, `catalog_integrity/${catalogId}`);
  const a = isObj(n) && isObj(n.active) ? n.active : null;
  if (!a) return null;
  const { obsMs, isObs } = require('../catalog/identity-integrity-state');
  return { generation: Number.isSafeInteger(a.generation) ? a.generation : null, state: typeof a.state === 'string' ? a.state : null,
    obs_ms: isObs(a.obs_t) ? obsMs(a.obs_t) : null, open_violations: isObj(n.summary) && Number.isSafeInteger(n.summary.open_violations) ? n.summary.open_violations : null };
}

const activationReaders = (db, brandId, fs) => ({ ...portalReaders(db, brandId, fs), catalog: (b) => catalogFacts(fs, db, b), catalogMoved: (b, facts) => catalogMoved(fs, b, facts), integrity: (b) => integrityFacts(db, b),
  config: async (rid) => (await require('../platform-config/drift').checkDrift({ fs, db }, rid)).state });

module.exports = { catalogFacts, catalogMoved, integrityFacts, activationReaders };
