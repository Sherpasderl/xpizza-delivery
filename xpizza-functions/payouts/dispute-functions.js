'use strict';
// PAYOUTS S10 (PLAN-payouts-s10-FINAL §2.9 «Exports») — the disputes endpoints (HTTPS, the portal's CORS origins) + the scheduled worker,
// thin wrappers over payouts/dispute-core.js: every decision is in the core. index.js re-exports them. Deploy selectively, AFTER the rules
// (disputes / dispute_uploads server-only + their .indexOn).
//   merchant: openDispute (POST), disputePhotoStart (POST), getDisputeMine (GET)
//   admin:    decideDispute (POST), getDisputes (GET; view=nav for the nav booleans), getDisputeEvidence (GET)
//   payoutDisputeWorker (schedule, every 10 min, HN, ONE instance, no platform retry: the next slot is the retry)
// The photo bucket is resolved LAZILY (photos/buckets.js), inside photo I/O only.
require('../lib/admin');   // the ONE Admin app — before any module that may touch it, as in index.js
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getDatabase } = require('firebase-admin/database');
const { getAuth } = require('firebase-admin/auth');
const { PORTAL_ORIGINS } = require('../portal/origins');
const { serverClock } = require('../tools/payout-payee-core');
const C = require('./dispute-core');
const PH = require('./dispute-photo');

let store = null;
const lazyStore = () => {
  const real = () => store || (store = PH.makeGcsStore(require('firebase-admin/storage').getStorage(), require('../photos/buckets').photoBuckets().private));
  return { stat: (...a) => real().stat(...a), read: (...a) => real().read(...a), del: (...a) => real().del(...a), signPut: (...a) => real().signPut(...a), signGet: (...a) => real().signGet(...a) };
};
const log = { error: (name, code) => console.error(name, code) };   // codes only (no PII, no uid, no URL)
const OPTS = { region: 'us-central1', cors: PORTAL_ORIGINS, timeoutSeconds: 30, memory: '256MiB', maxInstances: 10 };

// the six HANDLERS (index.js wraps each in onRequest(OPTS, …), the repo's factory pattern, so the endpoint discovery sees every export)
function makeDisputeHandlers({ checkRateLimit }) {
  const deps = () => ({ db: getDatabase(), verifyIdToken: (t) => getAuth().verifyIdToken(t), now: () => Date.now(), serverClock: (db) => serverClock(db),
    store: lazyStore(), checkRateLimit, log });
  const handler = (name, core) => async (req, res) => {
    try { const out = await core(deps(), req); return res.status(out.status).json(out.body); }
    catch (e) { console.error(name, (e && e.code) || 'error'); return res.status(500).json({ error: 'error' }); }
  };
  return {
    openDispute: handler('openDispute', C.openDisputeCore),
    disputePhotoStart: handler('disputePhotoStart', C.disputePhotoStartCore),
    getDisputeMine: handler('getDisputeMine', C.getDisputeMineCore),
    decideDispute: handler('decideDispute', C.decideDisputeCore),
    getDisputes: handler('getDisputes', C.getDisputesCore),
    getDisputeEvidence: handler('getDisputeEvidence', C.getDisputeEvidenceCore),
  };
}

const payoutDisputeWorker = onSchedule(
  { schedule: '*/10 * * * *', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 300, memory: '512MiB', maxInstances: 1, concurrency: 1, retryCount: 0 },
  async () => {
    try {
      const db = getDatabase();
      const r = await C.runDisputeWorker({ db, store: lazyStore(), clock: await serverClock(db) });
      console.log('payout_disputes', JSON.stringify({ repaired: r.repaired, init_failed: r.init_failed, sla_won: r.sla_won, posted: r.posted, post_failed: r.post_failed, sweep: r.sweep }));
    } catch (e) { console.error('payout_disputes_failed', (e && e.code) || 'error'); }   // a code only, never a message
  },
);

module.exports = { OPTS, makeDisputeHandlers, payoutDisputeWorker };
