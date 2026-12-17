'use strict';
// B13 S5b — test helper: the REAL brand delete (branches/branch-store.js deleteBrand with the REAL effects,
// branches/brand-delete-effects.js) over an in-memory RTDB handle, for suites that build their worlds with the store's own writers
// and have no Firestore of their own. One in-memory Firestore per RTDB handle (a resumed delete must meet the first call's catalog).
const S = require('../branches/branch-store');
const { effectsOf } = require('../branches/brand-delete-effects');
const { makeDb: makeFs } = require('../catalog/firestore-fake');
const { withQueries } = require('./_activation-world');

const stores = new WeakMap();
function fxOf(db, fs) {
  if (!stores.has(db)) { withQueries(db); stores.set(db, makeFs()); }   // the orders-by-restaurant query the delete's refusal reads
  return effectsOf({ db, fs: fs || stores.get(db), adminAuth: { updateUser: async () => ({}), revokeRefreshTokens: async () => {} } });
}
const fsOf = (db) => { fxOf(db); return stores.get(db); };
const dropBrand = (db, brandId, { now, clock, callId, expectedGen, fs } = {}) => S.deleteBrand(db, { brandId, now, clock, ...(callId ? { callId } : {}), ...(expectedGen !== undefined ? { expectedGen } : {}), fx: fxOf(db, fs) });

module.exports = { dropBrand, fxOf, fsOf };
