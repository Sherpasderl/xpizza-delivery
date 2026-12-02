'use strict';
// PLAN-portal-membership (codex build r1 P1-1) — the deployable team endpoints: thin onRequest wrappers over the tested core
// (access/team-http-core.js). CORS = the portal origins. index.js re-exports each by name in its /* membership:begin team */
// block. Every write is DARK until platform_config/membership_writes_enabled === true.
require('../lib/admin');   // the ONE Admin app — before any module that may touch it, as in index.js (P2a §2: team loads alone under its isolated entry)
const crypto = require('crypto');
const { onRequest } = require('firebase-functions/v2/https');
const { getDatabase } = require('firebase-admin/database');
const { getAuth } = require('firebase-admin/auth');
const { PORTAL_ORIGINS } = require('../portal/origins');
const { handle, ROUTES } = require('./team-http-core');

const deps = () => ({
  db: getDatabase(),
  // catalogRequestPublish (G3): the catalog store + the two reads its edit token is bound to (lazy: only that route uses them)
  get fs() { return require('firebase-admin/firestore').getFirestore(); },
  readActiveBuilt: (rid) => require('../catalog/publish-request').readActiveBuiltFrom(require('firebase-admin/firestore').getFirestore(), rid),
  readDraft: (rid) => require('../catalog/publish-request').readDraftFrom(require('firebase-admin/firestore').getFirestore(), rid), photos: { readActive: (rid, vid) => require('../photos/edit-io').makePhotoEditIo({ fs: require('firebase-admin/firestore').getFirestore(), enabled: async () => false }).readActive(rid, vid) },   // DISH PHOTOS A2 step 10: the request diff carries the photo lines (lazy)
  // S2-core (Codex build r1 P2-6): the request's current-state gate reads the key mode and reserved keys through the add-product I/O (lazy)
  get addProduct() { return require('../catalog/add-product-io').addProductIo({ fs: require('firebase-admin/firestore').getFirestore(), rtdb: getDatabase() }); },
  verifyIdToken: (t) => getAuth().verifyIdToken(t),
  now: () => Date.now(),
  randomToken: () => crypto.randomBytes(16).toString('base64url'),   // 128-bit invite id (22 chars)
});
const endpoint = (name) => onRequest(
  { region: 'us-central1', cors: PORTAL_ORIGINS, timeoutSeconds: 30, memory: '256MiB', maxInstances: 5 },
  async (req, res) => {
    try {
      const out = await handle(name, deps(), req);
      return res.status(out.status).json(out.body);
    } catch (e) {
      console.error(name, e && e.message);
      return res.status(500).json({ error: 'error' });
    }
  },
);

module.exports = Object.fromEntries(Object.keys(ROUTES).map((n) => [n, endpoint(n)]));
