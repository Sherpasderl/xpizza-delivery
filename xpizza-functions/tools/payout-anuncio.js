#!/usr/bin/env node
'use strict';
// PLAN-anuncio-ledger r5 §5 (build step 6) — the OWNER's Anuncio CLI. DRY RUN unless --apply.
//
//   node tools/payout-anuncio.js waive <booking_id> --project xpizza-delivery --decision <ref> --reason <code>           ← plan only
//   node tools/payout-anuncio.js waive <booking_id> --project xpizza-delivery --decision <ref> --reason <code> --apply
//   node tools/payout-anuncio.js refund <booking_id> --project xpizza-delivery --decision <ref> --reason <code> [--apply]
//   node tools/payout-anuncio.js bind-week <W2026-12-07> --booking <booking_id> --rid <rid> --project xpizza-delivery --decision <ref> --reason <code> [--apply]
//   node tools/payout-anuncio.js close-week <W2026-12-07> --project xpizza-delivery --decision <ref> --reason <code> [--apply]
//
// Acts ONLY on an existing closed-week hold, through the producer's own create-once records (tools/payout-anuncio-core.js). The explicit
// --project FIRST; then the arguments (pure), the VERIFIED owner (tools/payout-owners.json, a human account), and only then a client.
// Output is value-free.
const { statedProjectsOk } = require('./payout-payee-core');
const badProject = statedProjectsOk(process.argv.slice(2));   // the shared guard below echoes what it is given: refuse a malformed value first
if (badProject) { console.error(`payout-anuncio: REFUSED — ${badProject}`); process.exit(2); }
const { requireProject } = require('./require-project');
const PROJECT_ID = requireProject({ requireFlag: true });
const { runCli } = require('./payout-anuncio-core');
const { resolvePrincipalInfo } = require('./principal');

const getDb = () => {
  const admin = require('firebase-admin');
  const { RTDB_URL } = require('../catalog/mirror-rtdb');
  admin.initializeApp({ projectId: PROJECT_ID, databaseURL: RTDB_URL });
  return admin.database();
};
runCli({ argv: process.argv.slice(2), resolvePrincipalInfo, getDb })
  .then((code) => process.exit(code))
  .catch(() => { console.error('payout-anuncio: FAILED'); process.exit(1); });
