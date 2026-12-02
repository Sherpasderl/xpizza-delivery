#!/usr/bin/env node
'use strict';
// READ-ONLY preflight of the live delivery-PIN setting, run BEFORE deploying the validator slice (PLAN r1 §5):
//
//   node tools/delivery-pin-preflight.js --project xpizza-delivery
//
// ONE read of platform_config/delivery_pin; prints classifications and counts only, never a value. Exit 1 when any stored value is
// incompatible with the new reader ⇒ the runbook HALTS the deploy until the owner sets the intended policy.
const { requireProject } = require('./require-project');
const PROJECT_ID = requireProject({ requireFlag: true });
const extra = process.argv.slice(2).filter((a, i, all) => !(a === '--project' || all[i - 1] === '--project' || a.startsWith('--project=')));
if (extra.length) { console.error('delivery-pin-preflight: REFUSED — the only argument is --project'); process.exit(2); }
const admin = require('firebase-admin');
const { RTDB_URL } = require('../catalog/mirror-rtdb');
const { classify, lines } = require('./delivery-pin-preflight-core');

admin.initializeApp({ projectId: PROJECT_ID, databaseURL: RTDB_URL });
(async () => {
  const raw = (await admin.database().ref('platform_config/delivery_pin').once('value')).val();
  const c = classify(raw);
  console.log(`delivery-pin-preflight — project ${PROJECT_ID} (read-only)`);
  for (const l of lines(c)) console.log(`  ${l}`);
  process.exit(c.incompatible.length ? 1 : 0);
})().catch((e) => { console.error('delivery-pin-preflight FAILED:', e && e.code ? e.code : 'error'); process.exit(1); });
