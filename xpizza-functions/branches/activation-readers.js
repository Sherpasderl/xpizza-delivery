'use strict';
// G6 S5a — the readers of a BRAND ACTIVATION (branches/readiness.js): every item from its authority. Its own module: only the
// Sherpa-admin activation endpoints and the owner CLI load it, so the merchant portal's function groups (whose readers are
// branches/readiness-readers.js) load none of the catalog-integrity or platform-config code.
// NO routing reader: the address router's check is G1's — until it exists a brand that was never on answers routing_not_ready.
const { portalReaders, menuPublished } = require('./readiness-readers');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const val = async (db, p) => (await db.ref(p).once('value')).val();

// the catalog's readiness facts:
//   published  = the ONE B12b verdict (readiness-readers.js menuPublished), exactly as the portal reads it
//   certified  = the ACTIVE version's record says identity_certified (Sherpa's catalog identity certification)
//   generation = the active pointer's (what the integrity observation must be OF)
async function catalogFacts(fs, db, catalogId) {
  const { version, generation } = await require('../catalog/catalog-firestore').getActivePointer(fs, catalogId);
  if (version == null) return { published: false, certified: false, generation: null };
  const rec = await fs.collection('restaurants').doc(catalogId).collection('versions').doc(version).get();
  const record = rec.exists ? rec.data() : null;
  return { published: (await menuPublished(fs, db, catalogId)) === true, certified: isObj(record) && record.identity_certified === true, generation };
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

const activationReaders = (db, brandId, fs) => ({ ...portalReaders(db, brandId, fs), catalog: (b) => catalogFacts(fs, db, b), integrity: (b) => integrityFacts(db, b),
  config: async (rid) => (await require('../platform-config/drift').checkDrift({ fs, db }, rid)).state });

module.exports = { catalogFacts, integrityFacts, activationReaders };
