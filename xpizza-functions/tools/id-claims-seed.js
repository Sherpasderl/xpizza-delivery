#!/usr/bin/env node
'use strict';
// G7a A0 — the OWNER's one-time id-claim seed (PLAN-5f-G7a-catalog-foundation r2 §5). DRY RUN unless --apply.
//
//   node tools/id-claims-seed.js --project xpizza-delivery            ← the plan: counts only, nothing written
//   node tools/id-claims-seed.js --project xpizza-delivery --apply    ← writes the claims (create-once) and, when clean, the seeded marker
//
// Until it has run with a clean result, no new brand or branch can be created (branches/id-claims.js: claims_not_seeded).
// Run it ONLY with the branch-write switch OFF (it refuses --apply otherwise): deploy A0 → switch OFF → dry run → --apply → enable.
// Reads (bounded — see the core): the KEYS of RTDB brands, branch_op_ids, rid_reservations, id_claims, restaurants, then each small
// record by key (a restaurant: only its draft and identity); the Firestore restaurants ids (parents present or not). ONE discovery per run.
// Writes (only with --apply): id_claims/{id} create-once, then id_claims_meta/seeded. A conflict or an uncovered id is REPORTED (its id,
// a restaurant id) and blocks the marker; nothing is guessed. Exit 0 clean / dry run; 1 conflicts or uncovered ids; 2 usage / project.
const { requireProject } = require('./require-project');
const PROJECT_ID = requireProject({ requireFlag: true });   // the project guard FIRST, before any client
const C = require('./id-claims-seed-core');
const parsed = C.parseArgs(process.argv.slice(2));
if (!parsed.ok) { console.error(`id-claims-seed: REFUSED — ${parsed.error}`); process.exit(2); }
const admin = require('firebase-admin');
const { RTDB_URL } = require('../catalog/mirror-rtdb');

const { shallowKeys } = require('./rtdb-shallow');
const app = admin.initializeApp({ projectId: PROJECT_ID, credential: admin.credential.applicationDefault(), databaseURL: RTDB_URL });   // the credential is explicit: the shallow REST read (rtdb-shallow.js) asks it for its token

(async () => {
  const { plan, result: r, writes_on: writesOn, refused } = await C.runSeed({ db: admin.database(), fs: admin.firestore(), keys: shallowKeys(app) }, { apply: parsed.apply });
  console.log(JSON.stringify({ project: PROJECT_ID, mode: parsed.apply ? 'apply' : 'dry_run', write_switch: writesOn ? 'ON' : 'OFF', ...C.summary(plan) }, null, 2));
  for (const c of plan.conflicts) console.log(`CONFLICT ${c.id}: ${c.why}`);
  for (const id of plan.uncovered) console.log(`UNCOVERED ${id}: a Firestore restaurants subtree no brand or location accounts for`);
  if (plan.conflicts.length || plan.uncovered.length) { console.log('NOT SEEDED — resolve the lines above first; nothing was written.'); process.exit(1); }
  if (!parsed.apply) { console.log(`DRY RUN — nothing written. ${writesOn ? 'The write switch is ON: --apply will refuse until it is OFF.' : 'Re-run with --apply.'}`); process.exit(0); }
  if (refused === 'writes_enabled') { console.log('NOT SEEDED — the branch-write switch is ON. Turn it OFF, then run again (no writer may run while the seed does).'); process.exit(1); }
  console.log(JSON.stringify({ written: r.written, kept: r.kept, conflicts: r.conflicts, seeded: r.seeded }));
  process.exit(r.seeded ? 0 : 1);
})().catch((e) => { console.error('id-claims-seed FAILED:', e && e.code ? e.code : 'error'); process.exit(1); });
