'use strict';
// PAYOUTS S11 C2 — the portal Pagos READ endpoints (HTTPS, GET, the portal's CORS origins), thin wrappers over payouts/pagos-core.js:
// every decision (authorization, the verified bundle, the nulls) is in the core. index.js re-exports them on ONE line. Deploy selectively.
require('../lib/admin');   // the ONE Admin app — before any module that may touch it, as in index.js
const { onRequest } = require('firebase-functions/v2/https');
const { getDatabase } = require('firebase-admin/database');
const { getAuth } = require('firebase-admin/auth');
const { PORTAL_ORIGINS } = require('../portal/origins');
const C = require('./pagos-core');

const OPTS = { region: 'us-central1', cors: PORTAL_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 };
const deps = () => ({ db: getDatabase(), verifyIdToken: (t) => getAuth().verifyIdToken(t), now: () => Date.now(), log: { error: (...a) => console.error(...a) } });
const handler = (name, core) => async (req, res) => {
  try { const out = await core(deps(), req); return res.status(out.status).json(out.body); }
  catch (e) { console.error(name, (e && e.code) || 'error'); return res.status(500).json({ error: 'error' }); }   // a code only (no PII in logs)
};
exports.pagosAccess = onRequest(OPTS, handler('pagosAccess', C.pagosAccessCore));
exports.getPagos = onRequest(OPTS, handler('getPagos', C.getPagosCore));
exports.getStatement = onRequest(OPTS, handler('getStatement', C.getStatementCore));
exports.getStatementOrders = onRequest(OPTS, handler('getStatementOrders', C.getStatementOrdersCore));
exports.getPagosOrder = onRequest(OPTS, handler('getPagosOrder', C.getPagosOrderCore));
exports.getFiscalDoc = onRequest(OPTS, handler('getFiscalDoc', C.getFiscalDocCore));   // PAYOUTS S8b (r5 §6.2)
