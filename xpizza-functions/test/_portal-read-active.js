'use strict';
// TEST FIXTURE: the LIVE version exactly as production reads it for an edit (portal/functions.js readActiveBuiltForEdit) — the
// version's own preview and docs, through the real readers. Nothing is rebuilt from a hand-assembled source (rule 29): before B5
// two suites rebuilt it through the builder with a key mode the menu did not state, which the builder now refuses.
const { previewVersion } = require('../catalog/catalog-publish');
const { readVersionDocs, getActiveVersionId } = require('../catalog/catalog-firestore');
const { buildTablesFromDocs } = require('../catalog/catalog-transform');
const portalReadActive = (db, rid) => async () => {
  const versionId = await getActiveVersionId(db, rid);
  if (versionId == null) throw new Error(`no_active_version: ${rid}`);
  const [preview, docs] = await Promise.all([previewVersion(db, rid, versionId), readVersionDocs(db, rid, versionId)]);
  const { extras } = buildTablesFromDocs(docs.itemDocs, docs.extraDocs);
  return { built: { items: preview.items, structure: preview.structure, extras }, versionId, extraRecords: preview.extras };
};
module.exports = { portalReadActive };
