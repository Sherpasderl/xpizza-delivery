'use strict';
// PAYOUTS S7 §2.7 (Codex #679 P2; advisor ruling 12-05, Option A) — the Cloud Function of the daily held-batch reminder. index.js re-exports
// it on ONE line. Deploy selectively (the owner's scoped list in RUNBOOK-d4-release.md).
//   payoutHeldReminder (schedule, daily 08:00 HN) — payouts/held-reminder.js runHeldReminder: read-only apart from one create-once owner
//                      alert per (payee, batch, HN day) for a batch left confirming or held. No lease is needed (no state is written). One
//                      instance, concurrency 1, no platform retry (tomorrow's run is the retry; the day's alert id dedupes a re-run).
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getDatabase } = require('firebase-admin/database');
const HR = require('./held-reminder');

exports.payoutHeldReminder = onSchedule(
  { schedule: '0 8 * * *', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 120, memory: '256MiB', maxInstances: 1, concurrency: 1, retryCount: 0 },
  async () => {
    try {
      const r = await HR.runHeldReminder({ db: getDatabase(), clock: Date.now });
      console.log('payout_held_reminder', JSON.stringify({ outcome: r.outcome, payees: r.payees, alerted: r.alerted.length, unreadable: r.unreadable.length }));
    } catch (e) { console.error('payout_held_reminder_failed', (e && e.code) || 'error'); }   // a code only, never a message (no PII in logs)
  },
);
