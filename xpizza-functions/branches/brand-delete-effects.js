'use strict';
// B13 S5b — what the delete of a never-opened brand does OUTSIDE the branch store (branches/branch-store.js STEPS.delete_brand runs
// them, each right after its lease check, in the order its header states). Every effect is the owning module's own writer — this
// file adds no rule of its own — and is idempotent, so a resumed delete repeats it safely.
//   deps = { db (RTDB), fs (Firestore), adminAuth (the Auth admin: updateUser, revokeRefreshTokens) }
const CF = require('../catalog/catalog-firestore');
const { closeBrandCatalog } = require('../catalog/brand-catalog');
const R = require('../access/roster');
const BS = require('../brands/brand-store');
const D = require('../merchant/merchant-devices');
const SRC = require('../platform-config/source');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function effectsOf({ db, fs, adminAuth }) {
  if (!db || !fs || !adminAuth || typeof adminAuth.updateUser !== 'function' || typeof adminAuth.revokeRefreshTokens !== 'function') throw new Error('brand-delete-effects: db, fs and the Auth admin are required');
  return {
    // advisory (the catalog transaction below decides): is a menu published?
    catalogPublished: async (brandId) => (await CF.getActiveVersionId(fs, brandId)) != null,
    // THE DECISION → 'closed' | 'published'
    closeCatalog: (brandId, at) => closeBrandCatalog(fs, brandId, at),
    closeRoster: (brandId, at) => R.closeRoster(db, brandId, at),
    settleRoster: (brandId) => R.settleClosedRoster(db, brandId),
    // SHUT the branch's device registry (Codex #925): the one fact a pairing commits against, in its own registration transaction.
    // It is shut BEFORE the brand is flagged closing, hence before the scan below, and stays shut for good once the delete goes on.
    closeDevices: async (rid) => {
      const r = await db.ref(`restaurants/${rid}/handhelds`).transaction((cur) => (D.registryClosed(cur) ? undefined : { ...(isObj(cur) ? cur : {}), ...D.CLOSED_REGISTRY }));
      if (!D.registryClosed(r && r.snapshot ? r.snapshot.val() : null)) throw new Error('brand-delete-effects: the device registry is not shut');
    },
    // …and reopened when the delete is REFUSED after it shut them (the brand stays): only the marker goes
    openDevices: async (rid) => {
      await db.ref(`restaurants/${rid}/handhelds`).transaction((cur) => {
        if (!D.registryClosed(cur)) return cur === null ? null : undefined;
        const next = { ...cur }; delete next._closed;
        return Object.keys(next).length ? next : null;
      });
    },
    // every registered handheld of the branch, through the handheld module's own revocation (row, Auth user, tokens)
    revokeDevices: async (rid, at) => {
      const rows = (await db.ref(`restaurants/${rid}/handhelds`).once('value')).val();
      for (const [uid, row] of Object.entries(isObj(rows) ? rows : {}).sort(([a], [b]) => (a < b ? -1 : 1))) {
        if (!isObj(row) || row.kind !== 'handheld') continue;
        await D.revokeRow({ db, adminAuth }, rid, uid, row, 'platform', at);
      }
    },
    tombstoneProjection: (brandId, gen) => BS.tombstoneProjection(db, brandId, gen),
    // the branch's config SOURCE (Firestore); its projection is under restaurants/{rid} and goes with that node
    removeConfig: async (rid) => { await SRC.sourceRef(fs, rid).delete(); },
  };
}

module.exports = { effectsOf };
