'use strict';
// PAYOUTS S8b — the Cloud Function of the fiscal issue worker (PLAN-payouts-s8b r5 §5.1). index.js re-exports it on ONE line. Deploy
// selectively, AFTER the rules (ledger/payout/fiscal_queue .indexOn ["tried_at"]).
//   payoutFiscalIssue (schedule, every 30 min, every day, HN) — payouts/fiscal-worker.js runFiscalJob: its OWN lease, publication then
//                     issuance. One instance, concurrency 1, no platform retry (the next slot is the retry); the 240-s budget sits inside
//                     the 300-s timeout, and the 6-min lease covers it. Inert until S8c (fiscal/render/version.js RENDERER_V null): it
//                     publishes the queue and holds every document renderer_not_ready — no issuer call, no number, no alert.
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getDatabase } = require('firebase-admin/database');
const FW = require('./fiscal-worker');

exports.payoutFiscalIssue = onSchedule(
  { schedule: '*/30 * * * *', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 300, memory: '512MiB', maxInstances: 1, concurrency: 1, retryCount: 0 },
  async () => {
    try {
      const r = await FW.runFiscalJob({ db: getDatabase(), clock: Date.now });
      console.log('payout_fiscal', JSON.stringify({ outcome: r.outcome, published: r.published.reduce((s, x) => s + (x.published || 0), 0), held: r.issued.filter((x) => x.outcome === 'held').length, issued: r.issued.filter((x) => x.outcome !== 'held').length }));
    } catch (e) { console.error('payout_fiscal_failed', (e && e.code) || 'error'); }   // a code only, never a message (no PII in logs)
  },
);
