#!/usr/bin/env node
'use strict';
// PAYOUTS S7 (PLAN-payouts-s7-FINAL) — the OWNER's payout CLI. DRY RUN unless --apply --plan <hash>.
//   node tools/payout-confirm --project xpizza-delivery --payee <p_…> --amount <0.00> [--original-account] [--apply --plan <hash>]   (the deposit reference: stdin or a no-echo prompt)
// The explicit --project FIRST; then tools/payout-pay-core.js: the arguments (pure), the VERIFIED owner (tools/payout-owners.json), and
// only then a client. Output is value-free.
const { statedProjectsOk } = require('./payout-payee-core');
const badProject = statedProjectsOk(process.argv.slice(2));
if (badProject) { console.error(`payout-confirm: REFUSED — ${badProject}`); process.exit(2); }
const { requireProject } = require('./require-project');
const PROJECT_ID = requireProject({ requireFlag: true });
const { runConfirmCli } = require('./payout-pay-core');
const { resolvePrincipalInfo } = require('./principal');
const { readSecret, readLine } = require('./payout-tty');

const getDb = () => {
  const admin = require('firebase-admin');
  const { RTDB_URL } = require('../catalog/mirror-rtdb');
  admin.initializeApp({ projectId: PROJECT_ID, databaseURL: RTDB_URL });
  return admin.database();
};
runConfirmCli({ argv: process.argv.slice(2), resolvePrincipalInfo, getDb, readSecret, readLine })
  .then((code) => process.exit(code))
  .catch(() => { console.error('payout-confirm: FAILED'); process.exit(1); });
