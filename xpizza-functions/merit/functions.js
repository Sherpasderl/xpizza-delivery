'use strict';
// MERIT (PLAN-merit-server-r0) — the HTTPS + scheduled functions. Thin wrappers: every decision is in merit/*.js. Exported by index.js's
// full load (one same-line export, merit layer).
//   getMerchantLevel  POST {rid} — the merchant's «Tu nivel» (stats.read), portal origins
//   getMeritConfig / setMeritConfig — the Sherpa-admin config (platform_admins), portal origins
//   meritNightly      every day 00:20 HN — month-to-date facts; on the 1st, the previous month's levels (create-if-absent)
require('../lib/admin');   // the ONE Admin app — before any module that may touch it, as in index.js
const { onRequest } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getDatabase } = require('firebase-admin/database');
const { getFirestore } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const { PORTAL_ORIGINS } = require('../portal/origins');
const { createRestaurantRegistry, makeFirestoreRegistryReader } = require('../catalog/restaurant-registry');
const { authorizeCatalogEdit } = require('../catalog/catalog-edit-auth');
const { getMerchantLevelCore } = require('./level-read');
const { getMeritConfigCore, setMeritConfigCore } = require('./config-admin');
const { runMeritNightly } = require('./nightly');

const verifyIdToken = (t) => getAuth().verifyIdToken(t);
let registry = null;
const registryOf = () => (registry || (registry = createRestaurantRegistry({ listIds: makeFirestoreRegistryReader(getFirestore()) })));

function handler(name, core, depsOf) {
  return async (req, res) => {
    try {
      const out = await core(depsOf(req), req);
      return res.status(out.status).json(out.body);
    } catch (e) {
      console.error(name, e && e.message);
      return res.status(500).json({ error: 'error' });
    }
  };
}
const OPTS = { region: 'us-central1', cors: PORTAL_ORIGINS, timeoutSeconds: 30, memory: '256MiB', maxInstances: 5 };

exports.getMerchantLevel = onRequest(OPTS, handler('getMerchantLevel', getMerchantLevelCore,
  (req) => ({ rtdb: getDatabase(), authorize: (rid) => authorizeCatalogEdit({ db: getDatabase(), verifyIdToken }, req, rid) })));
exports.getMeritConfig = onRequest({ ...OPTS, maxInstances: 2 }, handler('getMeritConfig', getMeritConfigCore, () => ({ db: getDatabase(), verifyIdToken })));
exports.setMeritConfig = onRequest({ ...OPTS, maxInstances: 2 }, handler('setMeritConfig', setMeritConfigCore, () => ({ db: getDatabase(), verifyIdToken })));

exports.meritNightly = onSchedule(
  { schedule: '20 0 * * *', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 300, memory: '256MiB', maxInstances: 1, retryCount: 0 },
  async () => {
    const out = await runMeritNightly({ rtdb: getDatabase(), fs: getFirestore(), nowMs: Date.now(),
      listRestaurants: async () => { const r = await registryOf().readNow(); if (!r || r.ok !== true || !Array.isArray(r.ids)) throw new Error('registry_unavailable'); return r.ids; } });
    console.log('merit_nightly', JSON.stringify(out));
  },
);
