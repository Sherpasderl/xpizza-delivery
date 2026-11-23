'use strict';
// MERIT (PLAN-merit-server-r0) — the HTTPS + scheduled functions. Thin wrappers: every decision is in merit/*.js. Exported by index.js's
// full load (one same-line export, merit layer).
//   getMerchantLevel  POST {rid} — the merchant's «Tu nivel» (stats.read), portal origins
//   getMeritConfig / setMeritConfig — the Sherpa-admin config (platform_admins), portal origins
//   meritNightly      every day 05:30 HN — month-to-date facts + the published level of the prior month (nightly.js: write-if-different)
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
const { handler } = require('./http');   // the pure wrapper: allowlisted log codes only (r1 P2-4)

const verifyIdToken = (t) => getAuth().verifyIdToken(t);
let registry = null;
const registryOf = () => (registry || (registry = createRestaurantRegistry({ listIds: makeFirestoreRegistryReader(getFirestore()) })));

const OPTS = { region: 'us-central1', cors: PORTAL_ORIGINS, timeoutSeconds: 30, memory: '256MiB', maxInstances: 5 };

exports.getMerchantLevel = onRequest(OPTS, handler('getMerchantLevel', getMerchantLevelCore,
  (req) => ({ rtdb: getDatabase(), authorize: (rid) => authorizeCatalogEdit({ db: getDatabase(), verifyIdToken }, req, rid) })));
exports.getMeritConfig = onRequest({ ...OPTS, maxInstances: 2 }, handler('getMeritConfig', getMeritConfigCore, () => ({ db: getDatabase(), verifyIdToken })));
exports.setMeritConfig = onRequest({ ...OPTS, maxInstances: 2 }, handler('setMeritConfig', setMeritConfigCore, () => ({ db: getDatabase(), verifyIdToken })));

exports.meritNightly = onSchedule(
  // r5 fix 1: 05:30 HN — after rollupDailyStats (03:10 + 540 s) and publishRatingAggregates (04:30 + 300 s); ONE instance, ONE request at
  // a time (v2 defaults to 80), no retry; the run lease (nightly.js) covers a manual «Run now» and a revision handover (MR-SCHED-PIN)
  { schedule: '30 5 * * *', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 300, memory: '256MiB', maxInstances: 1, concurrency: 1, retryCount: 0 },
  async () => {
    const out = await runMeritNightly({ rtdb: getDatabase(), fs: getFirestore(), nowMs: Date.now(),
      listRestaurants: async () => { const r = await registryOf().readNow(); if (!r || r.ok !== true || !Array.isArray(r.ids)) throw new Error('registry_unavailable'); return r.ids; } });
    console.log('merit_nightly', JSON.stringify(out));
  },
);
