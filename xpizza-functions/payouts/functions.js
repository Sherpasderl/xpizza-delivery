'use strict';
// PAYOUTS S3 — the Cloud Functions of the evidence layer. index.js re-exports them on ONE line. Deploy selectively.
//   recordCashHandoff      (callable, Central: the existing dispatcher gate) — Central received a driver's cash for the ticked orders
//   myPendingCardConfirms  (callable, the signed-in driver) — their own card-at-door orders of the last 48 h with no confirm
//   correctCardConfirm     (callable, Central: the existing dispatcher gate) — the audited correction of a card-at-door confirm
//   deriveEvidence         (schedule, every 15 min) — the ONE deriver: cash collection, cash handoff and card-at-door receipt ops.
//                          One instance, no platform retry (the next run is the retry; every op is create-once).
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getDatabase } = require('firebase-admin/database');
const { getAuth } = require('firebase-admin/auth');
const { assertDispatcherCaller } = require('../lib/driver-admin-ops');
const { makeEvidenceCallables } = require('./evidence-callables');
const EV = require('../ledger/evidence');

const C = makeEvidenceCallables({ getDatabase, getAuth, HttpsError, assertDispatcherCaller });
const OPTS = { region: 'us-central1', timeoutSeconds: 60, memory: '256MiB', maxInstances: 10 };
exports.recordCashHandoff = onCall(OPTS, (request) => C.recordCashHandoff(request));
exports.myPendingCardConfirms = onCall(OPTS, (request) => C.myPendingCardConfirms(request));
exports.correctCardConfirm = onCall(OPTS, (request) => C.correctCardConfirm(request));
exports.deriveEvidence = onSchedule(
  { schedule: 'every 15 minutes', timeZone: 'America/Tegucigalpa', region: 'us-central1', timeoutSeconds: 300, memory: '256MiB', maxInstances: 1, concurrency: 1, retryCount: 0 },
  async () => {
    try { const r = await EV.runDeriver({ db: getDatabase(), clock: Date.now }); console.log('evidence_derive', JSON.stringify(r)); }
    catch (e) { console.error('evidence_derive_failed', (e && e.code) || 'error'); }   // a code only, never a message (no PII in logs)
  },
);
