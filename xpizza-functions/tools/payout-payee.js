#!/usr/bin/env node
'use strict';
// PAYOUTS S2 — the OWNER's payee CLI (PLAN-payouts-golive r2 §1.2 / §4.3, r3 R2). DRY RUN unless --apply.
//
//   node tools/payout-payee.js map --project xpizza-delivery --rid x_pizza --payee p_xpizza --from 2026-12-07            ← plan only
//   node tools/payout-payee.js rev --project xpizza-delivery --payee p_xpizza --file ./p_xpizza.json --apply
//
// APPEND-ONLY: `map` adds ONE entry to ledger_settings/payees/log (never retroactive: from ≥ the SERVER's now + 1 h at the write); `rev`
// adds ONE revision to ledger_settings/payees/records/{payee}/revs (a correction never changes a frozen statement). The explicit --project
// FIRST; then tools/payout-payee-core.js runCli: the arguments (pure), the VERIFIED owner (a human account in tools/payout-owners.json —
// never a service account), and only then a client. The actor is recorded in what is written; output is value-free.
const { statedProjectsOk } = require('./payout-payee-core');
const badProject = statedProjectsOk(process.argv.slice(2));   // the shared guard below echoes what it is given: refuse a malformed value first
if (badProject) { console.error(`payout-payee: REFUSED — ${badProject}`); process.exit(2); }
const { requireProject } = require('./require-project');
const PROJECT_ID = requireProject({ requireFlag: true });
const { runCli } = require('./payout-payee-core');
const { resolvePrincipalInfo } = require('./principal');

const getDb = () => {
  const admin = require('firebase-admin');
  const { RTDB_URL } = require('../catalog/mirror-rtdb');
  admin.initializeApp({ projectId: PROJECT_ID, databaseURL: RTDB_URL });
  return admin.database();
};
runCli({ argv: process.argv.slice(2), resolvePrincipalInfo, getDb })
  .then((code) => process.exit(code))
  .catch(() => { console.error('payout-payee: FAILED'); process.exit(1); });
