'use strict';
// G6 S1 — the «Restaurantes» Sherpa-admin HTTPS functions and the merchant's getSherpaSettings. Thin wrappers: every admin decision
// is in admin/endpoint.js (method → gate → body → [intent] → core → [record]) and its cores; getSherpaSettings' is in
// portal/sherpa-settings-core.js. G6 S2 adds the first WRITES (config, materialize, set-location), the preview read, and the audit
// sweep that finishes every attempt its own process did not (admin/audit.js).
require('../lib/admin');   // the ONE Admin app — before any module that may touch it, as in index.js
const { onRequest } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getDatabase } = require('firebase-admin/database');
const { getFirestore } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const { PORTAL_ORIGINS } = require('../portal/origins');
const { adminEndpoint } = require('./endpoint');
const READS = require('./brand-reads');
const CONFIG = require('./config-writes');
const BRANCH = require('./branch-writes');
const RENAME = require('./rename-writes');
const OWNER = require('./owner-writes');
const ACTIVATION = require('./activation-writes');
const DELETE = require('./delete-writes');
const PUSH = require('./push-writes');
const PREVIEW = require('./preview-messages');
const AUDIT = require('./audit');
const { getSherpaSettingsCore } = require('../portal/sherpa-settings-core');

const deps = () => ({ db: getDatabase(), fs: getFirestore(), adminAuth: getAuth(), verifyIdToken: (t) => getAuth().verifyIdToken(t), now: () => Date.now() });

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
// G6 S2 — writes (each audited by the wrapper) and the preview read
const admin = (spec) => onRequest(OPTS, handler(spec.name, adminEndpoint(spec)));
exports.adminInitConfig = admin(CONFIG.ENDPOINTS.adminInitConfig);
exports.adminSetConfigSection = admin(CONFIG.ENDPOINTS.adminSetConfigSection);
exports.adminPublishConfig = admin(CONFIG.ENDPOINTS.adminPublishConfig);
exports.adminMaterialize = admin(BRANCH.ENDPOINTS.adminMaterialize);
exports.adminSetLocation = admin(BRANCH.ENDPOINTS.adminSetLocation);
exports.adminRename = admin(RENAME.ENDPOINTS.adminRename);   // G6 S3
exports.adminCreateBrand = admin(OWNER.ENDPOINTS.adminCreateBrand);   // G6 S4: a new brand + its owner invite
exports.adminResendOwnerInvite = admin(OWNER.ENDPOINTS.adminResendOwnerInvite);
exports.adminMarkOwnerInviteSent = admin(OWNER.ENDPOINTS.adminMarkOwnerInviteSent);
exports.adminPreviewMessages = admin(PREVIEW.ENDPOINTS.adminPreviewMessages);
// G6 S5a: the readiness preview and the brand's activation / deactivation (ONE evaluator: branches/readiness.js)
exports.adminGetReadiness = admin(ACTIVATION.ENDPOINTS.adminGetReadiness);
exports.adminActivateBrand = admin(ACTIVATION.ENDPOINTS.adminActivateBrand);
exports.adminDeactivateBrand = admin(ACTIVATION.ENDPOINTS.adminDeactivateBrand);
// B13 S5b: delete a restaurant that never opened (ids retired, name freed)
exports.adminDeleteDraftBrand = admin(DELETE.ENDPOINTS.adminDeleteDraftBrand);
// 5f push limits: the «Notificaciones» read and save (Sherpa only; the limits and their setter are marketing/push-policy.js)
exports.adminGetPushPolicy = admin(PUSH.ENDPOINTS.adminGetPushPolicy);
exports.adminSetPushPolicy = admin(PUSH.ENDPOINTS.adminSetPushPolicy);
// the audit sweep: closes attempts older than two minutes that their own process did not (committed from the proof, else void +
// refused) and prunes proofs 24 h after their record. Two indexed, limited queries per run; an empty outbox costs two empty reads.
exports.sweepAdminAudit = onSchedule({ schedule: 'every 5 minutes', region: 'us-central1', timeoutSeconds: 120, memory: '256MiB', maxInstances: 1 }, async () => {
  try {
    const out = await AUDIT.sweepAudit({ db: getDatabase(), fs: getFirestore() });
    if (out.finished || out.pruned) console.log('admin_audit_sweep', JSON.stringify(out));
  } catch (e) { console.error('admin_audit_sweep_failed', e && typeof e.code === 'string' ? e.code : 'error'); }   // retried by its own schedule
});
