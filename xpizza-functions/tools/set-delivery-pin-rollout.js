#!/usr/bin/env node
'use strict';
// The OWNER's delivery-PIN rollout stage CLI (PLAN-5f-pin-config-validator-rollout r0 §2.2 + r1). DRY RUN unless --apply.
//
//   node tools/set-delivery-pin-rollout.js --project xpizza-delivery --stage canary_ok --canary <rid>[,<rid>]      ← plan only
//   node tools/set-delivery-pin-rollout.js --project xpizza-delivery --stage canary_ok --canary <rid> --apply
//   node tools/set-delivery-pin-rollout.js --project xpizza-delivery --stage all_ok --apply
//   node tools/set-delivery-pin-rollout.js --project xpizza-delivery --stage dark --apply
//
// The stage is the server-held lock on PIN ENFORCEMENT: dark ⇒ nobody can turn enforcement on; canary_ok ⇒ only for the canary
// restaurants; all_ok ⇒ any valid selector. This CLI is the ONLY way to move it (setDeliveryPinConfig refuses a body naming it).
// RUNBOOK step 0: move past `dark` only after the server + rules, the customer PIN display, the driver PIN sheet and Central's override
// are deployed and verified. Lowering the stage while enforcement is on is REFUSED (the output names what to clear first).
// Prints names and counts only. --project must be the explicit flag.
const { requireProject } = require('./require-project');
const PROJECT_ID = requireProject({ requireFlag: true });   // the project guard FIRST, before any client
const { parseArgs, report } = require('./set-delivery-pin-rollout-core');
const req = parseArgs(process.argv.slice(2));
if (req.error) { console.error(`set-delivery-pin-rollout: REFUSED — ${req.error}`); process.exit(2); }
const admin = require('firebase-admin');
const { RTDB_URL } = require('../catalog/mirror-rtdb');
const { createRestaurantRegistry, makeFirestoreRegistryReader } = require('../catalog/restaurant-registry');
const { setRolloutCore } = require('../delivery-pin-admin');

admin.initializeApp({ projectId: PROJECT_ID, databaseURL: RTDB_URL });
const db = admin.database();
const registry = createRestaurantRegistry({ listIds: makeFirestoreRegistryReader(admin.firestore()) });

(async () => {
  console.log(`set-delivery-pin-rollout ${req.apply ? 'APPLY' : 'DRY RUN'} — project ${PROJECT_ID}`);
  const result = await setRolloutCore({ db, readRegistry: () => registry.readNow() }, { stage: req.stage, canary_rids: req.canary_rids, apply: req.apply });
  for (const line of report(result)) (result.ok ? console.log : console.error)(`  ${line}`);
  if (!result.ok) process.exit(1);
  if (!req.apply) console.log('(dry run — nothing written; add --apply)');
  process.exit(0);
})().catch((e) => { console.error('set-delivery-pin-rollout FAILED:', e && e.code ? e.code : 'error'); process.exit(1); });
