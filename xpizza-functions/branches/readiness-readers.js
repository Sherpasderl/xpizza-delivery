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
// publishedAt = that verdict for the version id the CALLER read from the active pointer (G6 S5a, Codex #912: a caller that also
// needs the pointer's generation reads the pointer ONCE and hands the version in) → { ok, record }: the verdict and the version
// record it was judged on. menuPublished = the same verdict on a pointer it reads itself.
async function publishedAt(fs, db, catalogId, activeVersionId) {
  const base = fs.collection('restaurants').doc(catalogId);
  const [rec, snap, mir] = await Promise.all([base.collection('versions').doc(activeVersionId).get(), base.collection('meta').doc('active_snapshot').get(), db.ref(`catalog_snapshot/${catalogId}`).once('value')]);
  const record = rec.exists ? rec.data() : null;
  return { ok: publishedWithPair({ record, snapshot: snap.exists ? snap.data() : null, mirror: mir.val(), activeVersionId }).ok === true, record };
}
async function menuPublished(fs, db, catalogId) {
  const activeVersionId = await require('../catalog/catalog-firestore').getActiveVersionId(fs, catalogId);
  if (activeVersionId == null) return false;
  return (await publishedAt(fs, db, catalogId, activeVersionId)).ok;
}

// the readers object the O1a writers take: { teamCount(rid), menuPublished(brandId) }. `fs` (the catalog store) is what the deployed
// endpoints pass; without it the menu fact keeps branch-store's own default.
const portalReaders = (db, brandId, fs = null) => ({ teamCount: (rid) => teamCount(db, brandId, rid), ...(fs ? { menuPublished: (b) => menuPublished(fs, db, b) } : {}) });

module.exports = { teamCount, menuPublished, publishedAt, portalReaders };
