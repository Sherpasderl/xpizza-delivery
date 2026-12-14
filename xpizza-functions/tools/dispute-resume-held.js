#!/usr/bin/env node
'use strict';
// PAYOUTS S10 (advisor ruling 12-05, Q3) — the OWNER's resume of HELD dispute inits. DRY RUN unless --apply.
//   node tools/dispute-resume-held --project xpizza-delivery [--apply]
// The explicit --project FIRST; then tools/dispute-resume-held-core.js: the arguments (pure), the VERIFIED owner (tools/payout-owners.json),
// and only then a client. --apply resumes through payouts/dispute-core.js finishOpen only. Output is value-free (counts, codes, id prefixes).
const { statedProjectsOk } = require('./payout-payee-core');
const badProject = statedProjectsOk(process.argv.slice(2));
if (badProject) { console.error(`dispute-resume-held: REFUSED — ${badProject}`); process.exit(2); }
const { requireProject } = require('./require-project');
const PROJECT_ID = requireProject({ requireFlag: true });
const { runResumeCli } = require('./dispute-resume-held-core');
const { resolvePrincipalInfo } = require('./principal');
const { serverClock } = require('./payout-payee-core');

let app = null;
const appOf = () => {
  if (app) return app;
  const admin = require('firebase-admin');
  const { RTDB_URL } = require('../catalog/mirror-rtdb');
  app = admin.initializeApp({ projectId: PROJECT_ID, databaseURL: RTDB_URL });
  return app;
};
const getDb = () => appOf().database();
const getStore = () => {
  const { makeGcsStore } = require('../payouts/dispute-photo');
  return makeGcsStore(require('firebase-admin/storage').getStorage(appOf()), require('../photos/buckets').photoBuckets({ explicit: PROJECT_ID }).private);   // the stated project, never an ambient one
};
runResumeCli({ argv: process.argv.slice(2), resolvePrincipalInfo, getDb, getStore, getClock: (db) => serverClock(db) })
  .then((code) => process.exit(code))
  .catch(() => { console.error('dispute-resume-held: FAILED'); process.exit(1); });
