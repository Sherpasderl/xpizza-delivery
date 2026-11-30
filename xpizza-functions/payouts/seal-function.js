'use strict';
// PAYOUTS S5 — the Cloud Function of the weekly seal (PLAN-payouts-golive r7 §4). index.js re-exports it on ONE line. Deploy selectively.
//   payoutSealRun (schedule, Monday 05:00 then every 30 min until 23:30 HN) — ledger/seal-run.js runSealJob: the job lease, then each live
//                 payee's oldest uncommitted week. One instance, concurrency 1, no platform retry (the next slot is the retry); the
//                 400-s budget sits inside the 540-s timeout, and the 9-min lease covers it.
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getDatabase } = require('firebase-admin/database');
const SR = require('../ledger/seal-run');

exports.payoutSealRun = onSchedule(
  { schedule: '0,30 5-23 * * 1', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 540, memory: '512MiB', maxInstances: 1, concurrency: 1, retryCount: 0 },
  async () => {
    try { const r = await SR.runSealJob({ db: getDatabase(), clock: Date.now }); console.log('payout_seal', JSON.stringify({ outcome: r.outcome, results: r.results.map((x) => [x.week || null, x.outcome, x.reason || null]) })); }
    catch (e) { console.error('payout_seal_failed', (e && e.code) || 'error'); }   // a code only, never a message (no PII in logs)
  },
);
