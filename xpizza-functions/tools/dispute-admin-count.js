#!/usr/bin/env node
'use strict';
// PAYOUTS S10 (PLAN-payouts-s10-FINAL §6) — the OWNER's read-only release count: Sherpa admins able to decide disputes (counts only).
//   node tools/dispute-admin-count --project xpizza-delivery
// The explicit --project FIRST; then tools/dispute-admin-count-core.js: the arguments (pure), the VERIFIED owner (tools/payout-owners.json),
// and only then a client. Output is value-free (counts and codes).
const { statedProjectsOk } = require('./payout-payee-core');
const badProject = statedProjectsOk(process.argv.slice(2));
if (badProject) { console.error(`dispute-admin-count: REFUSED — ${badProject}`); process.exit(2); }
const { requireProject } = require('./require-project');
const PROJECT_ID = requireProject({ requireFlag: true });
const { runCountCli } = require('./dispute-admin-count-core');
const { resolvePrincipalInfo } = require('./principal');

const getDb = () => {
  const admin = require('firebase-admin');
  const { RTDB_URL } = require('../catalog/mirror-rtdb');
  admin.initializeApp({ projectId: PROJECT_ID, databaseURL: RTDB_URL });
  return admin.database();
};
runCountCli({ argv: process.argv.slice(2), resolvePrincipalInfo, getDb })
  .then((code) => process.exit(code))
  .catch(() => { console.error('dispute-admin-count: FAILED'); process.exit(1); });
