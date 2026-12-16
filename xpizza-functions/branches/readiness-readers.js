'use strict';
// ORCHESTRATION O1b T2 (PLAN-orch-o1b r3) — the activation-readiness TEAM reader (O1a injected it; absent = fail closed).
// teamCount = the brand's owners + THIS branch's managers (advisor Q5: an owner counts, so a portal-created branch normally
// passes no_owner_or_manager). A read failure THROWS: the caller refuses `unavailable`, never no_owner_or_manager from an outage.
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const val = async (db, p) => (await db.ref(p).once('value')).val();

async function teamCount(db, brandId, rid) {
  const [owners, managers] = [await val(db, `brand_members/${brandId}/owners`), await val(db, `brand_members/${brandId}/managers/${rid}`)];
  const count = (m) => (isObj(m) ? Object.values(m).filter(isObj).length : 0);
  return count(owners) + count(managers);
}

// B12b (PLAN-5f-B12b-server r3 §2.2) — the readiness fact «menú publicado», READ from the publication (nothing is stamped): the ONE
// verdict publishedWithPair over the catalog's three carriers, the same reads the pricing-pair preflight makes. `catalogId` is the
// brand's catalog. No active pointer ⇒ false. A read failure THROWS (the caller refuses `unavailable`, never menu_not_published).
const { publishedWithPair } = require('../catalog/pricing-carriers');   // pure; loaded with this module, so a group's load graph is its static closure
// G6 S5a: the catalog's readiness facts from ONE set of reads — the pointer (version + generation), then the verdict's three carriers.
//   published  = the B12b verdict (above)        certified = the active version record says identity_certified
//   generation = the active pointer's (what the integrity observation must be OF)
async function catalogFacts(fs, db, catalogId) {
  const { version: activeVersionId, generation } = await require('../catalog/catalog-firestore').getActivePointer(fs, catalogId);
  if (activeVersionId == null) return { published: false, certified: false, generation: null };
  const base = fs.collection('restaurants').doc(catalogId);
  const [rec, snap, mir] = await Promise.all([base.collection('versions').doc(activeVersionId).get(), base.collection('meta').doc('active_snapshot').get(), db.ref(`catalog_snapshot/${catalogId}`).once('value')]);
  const record = rec.exists ? rec.data() : null;
  return { published: publishedWithPair({ record, snapshot: snap.exists ? snap.data() : null, mirror: mir.val(), activeVersionId }).ok === true,
    certified: isObj(record) && record.identity_certified === true, generation };
}
const menuPublished = async (fs, db, catalogId) => (await catalogFacts(fs, db, catalogId)).published;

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

// the readers object the O1a writers take: { teamCount(rid), menuPublished(brandId) }. `fs` (the catalog store) is what the deployed
// endpoints pass; without it the menu fact keeps branch-store's own default.
const portalReaders = (db, brandId, fs = null) => ({ teamCount: (rid) => teamCount(db, brandId, rid), ...(fs ? { menuPublished: (b) => menuPublished(fs, db, b) } : {}) });

// G6 S5a — the readers of a BRAND ACTIVATION (branches/readiness.js): every item from its authority. NO routing reader: the address
// router's check is G1's — until it exists a brand that was never on answers routing_not_ready.
const activationReaders = (db, brandId, fs) => ({ ...portalReaders(db, brandId, fs), catalog: (b) => catalogFacts(fs, db, b), integrity: (b) => integrityFacts(db, b),
  config: async (rid) => (await require('../platform-config/drift').checkDrift({ fs, db }, rid)).state });

module.exports = { teamCount, menuPublished, catalogFacts, integrityFacts, portalReaders, activationReaders };
