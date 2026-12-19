'use strict';
// B12b server (PLAN-5f-B12b-server r3 §2.2) — THE AUTHORING STATE: a catalog that has NO ACTIVE POINTER. Read from the store, never from
// the request and never from a field of the source (the `state:'bootstrap'` marker createBrandCatalog writes is inert: nothing here, and
// nothing anywhere else, branches on it).
// ONE idea, so there is no second validator (rule 6c): such a catalog's draft is judged against an EMPTY ACTIVE — the stored source's
// own pair and weekend statement, no item, no extra, no category — and every existing rule then sees the whole draft as additions.
// `firstMenu: true` on the result is the TRUSTED context the save and the publication derive from this read: it lets the validators
// accept the emptiness a first menu starts from, and switches off the three per-PUBLICATION budgets that exist to keep a LIVE menu's
// review small. The absolute limits never depend on it.
const CF = require('./catalog-firestore');
const { sourceRefOf } = require('./source-store');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// the empty active of a catalog, from its stored source (the pair and the statement are server-owned: equal to these on every save)
function emptyActive(source) {
  const st = isObj(source && source.structure) ? source.structure : {};
  const structure = { categories: [], item_order: [], ...(Object.prototype.hasOwnProperty.call(st, 'weekend_policy') ? { weekend_policy: st.weekend_policy } : {}) };
  return { built: { items: [], extras: {}, structure, key_mode: source.key_mode, extras_model: source.extras_model }, versionId: null, extraRecords: [], firstMenu: true };
}
// → what readActiveBuilt answers, or the empty active when the catalog has no active pointer. The live path is readActiveBuilt alone,
// exactly as before (no extra read). Only when it refuses with its own `no_active_version` is the pointer read HERE, from the store, and
// only a null pointer gives the empty active; anything else rethrows what readActiveBuilt threw.
async function liveOrFirstMenu(db, rid, readActiveBuilt) {
  try { return await readActiveBuilt(rid); } catch (e) {
    if (!/^no_active_version\b/.test(String((e && e.message) || ''))) throw e;
    if ((await CF.getActiveVersionId(db, rid)) != null) throw e;
    const snap = await sourceRefOf(db, rid).get();
    if (!snap || !snap.exists) throw e;   // nothing to author from: today's answer
    return emptyActive(snap.data() || {});
  }
}
// Is this location serving customers? Its identity is active AND its brand is activated (on, or a legacy brand). For the first
// publication's answer only (the portal's «cuando Sherpa active tu restaurante» line); a failed read throws and the caller omits the field.
const servingReader = (rtdb) => async (loc) => {
  const identity = await require('../restaurant-config').getIdentity(rtdb, loc);
  if (!(identity && identity.active)) return false;
  const brandId = typeof identity.brand_id === 'string' && identity.brand_id ? identity.brand_id : loc;
  const state = (await rtdb.ref(`brands/${brandId}/activation/state`).once('value')).val();
  return state === 'on' || state === 'legacy';
};
module.exports = { emptyActive, liveOrFirstMenu, servingReader };
