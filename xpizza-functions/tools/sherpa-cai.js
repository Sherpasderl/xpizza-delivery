#!/usr/bin/env node
'use strict';
// PAYOUTS S8 — the OWNER's CAI activation CLI (PLAN-payouts-golive r3 §3.2, r4 R6). DRY RUN unless --apply.
//
//   node tools/sherpa-cai.js activate --project xpizza-delivery --type factura --cv v001 --file ./cai-factura-v001.json          ← plan only
//   node tools/sherpa-cai.js activate --project xpizza-delivery --type nc --cv v001 --file ./cai-nc-v001.json --apply
//
// APPEND-ONLY: adds ONE create-only version to fiscal/sherpa/issuer/types/{type}/versions/{cv} (its `next` starts at range_start) and
// activates it, in ONE transaction on the issuer node. The explicit --project FIRST; then tools/sherpa-cai-core.js runCli: the arguments
// (pure), the VERIFIED owner (tools/payout-owners.json), and only then a client. Output is value-free.
const { statedProjectsOk } = require('./payout-payee-core');
const badProject = statedProjectsOk(process.argv.slice(2));
if (badProject) { console.error(`sherpa-cai: REFUSED — ${badProject}`); process.exit(2); }
const { requireProject } = require('./require-project');
const PROJECT_ID = requireProject({ requireFlag: true });
const { runCli } = require('./sherpa-cai-core');
const { resolvePrincipalInfo } = require('./principal');

const getDb = () => {
  const admin = require('firebase-admin');
  const { RTDB_URL } = require('../catalog/mirror-rtdb');
  admin.initializeApp({ projectId: PROJECT_ID, databaseURL: RTDB_URL });
  return admin.database();
};
runCli({ argv: process.argv.slice(2), resolvePrincipalInfo, getDb })
  .then((code) => process.exit(code))
  .catch(() => { console.error('sherpa-cai: FAILED'); process.exit(1); });
