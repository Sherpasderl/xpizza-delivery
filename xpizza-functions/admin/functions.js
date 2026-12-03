'use strict';
// G6 S1 — the «Restaurantes» Sherpa-admin HTTPS functions and the merchant's getSherpaSettings. Thin wrappers: every admin decision
// is in admin/endpoint.js (method → gate → body → core) and its cores; getSherpaSettings' is in portal/sherpa-settings-core.js.
require('../lib/admin');   // the ONE Admin app — before any module that may touch it, as in index.js
const { onRequest } = require('firebase-functions/v2/https');
const { getDatabase } = require('firebase-admin/database');
const { getFirestore } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const { PORTAL_ORIGINS } = require('../portal/origins');
const { adminEndpoint } = require('./endpoint');
const READS = require('./brand-reads');
const { getSherpaSettingsCore } = require('../portal/sherpa-settings-core');

const deps = () => ({ db: getDatabase(), fs: getFirestore(), verifyIdToken: (t) => getAuth().verifyIdToken(t), now: () => Date.now() });

function handler(name, core) {
  return async (req, res) => {
    try {
      const out = await core(deps(), req);
      res.set('Cache-Control', 'no-store');
      return res.status(out.status).json(out.body);
    } catch (e) {
      console.error(name, e && typeof e.code === 'string' ? e.code : 'error');
      return res.status(500).json({ error: 'error' });
    }
  };
}

const OPTS = { region: 'us-central1', cors: PORTAL_ORIGINS, timeoutSeconds: 30, memory: '256MiB', maxInstances: 2 };
exports.adminListBrands = onRequest(OPTS, handler('adminListBrands', adminEndpoint(READS.ENDPOINTS.adminListBrands)));
exports.adminGetBrand = onRequest(OPTS, handler('adminGetBrand', adminEndpoint(READS.ENDPOINTS.adminGetBrand)));
exports.getSherpaSettings = onRequest({ ...OPTS, maxInstances: 10 }, handler('getSherpaSettings', getSherpaSettingsCore));
