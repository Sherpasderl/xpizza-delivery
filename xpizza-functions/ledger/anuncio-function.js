'use strict';
// PLAN-anuncio-ledger r5 §3.2 — the Cloud Function of the Anuncio producer. index.js re-exports it on the merit line (one swap).
//   payoutAnuncioPost (schedule, every day 05:00 HN) — ledger/anuncio-producer.js runAnuncioProducer: its OWN lease (6 min > the 300-s
//                     timeout), closed weeks only, fenced progress. DARK until go-live: with no ledger/payout/anuncio_cursor (written only
//                     by the go-live step) it decides no week, and an empty work index walks nothing. One instance, concurrency 1, no
//                     platform retry (the next day is the retry). Logs counts and codes only (no PII).
const crypto = require('crypto');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getDatabase } = require('firebase-admin/database');
const PR = require('./anuncio-producer');

exports.payoutAnuncioPost = onSchedule(
  { schedule: '0 5 * * *', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 300, memory: '256MiB', maxInstances: 1, concurrency: 1, retryCount: 0 },
  async () => {
    try {
      const r = await PR.runAnuncioProducer({ db: getDatabase(), now: Date.now, invocationId: crypto.randomBytes(8).toString('hex') });
      console.log('payout_anuncio', JSON.stringify({ outcome: r.outcome, live: !!r.live, weeks: (r.weeks || []).length, work: r.work || {}, ...(r.stopped ? { stopped: r.stopped } : {}) }));
    } catch (e) { console.error('payout_anuncio_failed', (e && e.code) || 'error'); }   // a code only, never a message
  },
);
