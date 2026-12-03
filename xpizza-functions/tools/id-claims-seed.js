#!/usr/bin/env node
'use strict';
// G7a A0 — the OWNER's one-time id-claim seed (PLAN-5f-G7a-catalog-foundation r2 §5). DRY RUN unless --apply.
//
//   node tools/id-claims-seed.js --project xpizza-delivery            ← the plan: counts only, nothing written
//   node tools/id-claims-seed.js --project xpizza-delivery --apply    ← writes the claims (create-once) and, when clean, the seeded marker
//
// Until it has run with a clean result, no new brand or branch can be created (branches/id-claims.js: claims_not_seeded).
// Reads: RTDB brands, restaurants, rid_reservations, branch_op_ids, id_claims; the Firestore restaurants ids (parents present or not).
// Writes (only with --apply): id_claims/{id} create-once, then id_claims_meta/seeded. A conflict or an uncovered id is REPORTED (its id,
// a restaurant id) and blocks the marker; nothing is guessed. Exit 0 clean / dry run; 1 conflicts or uncovered ids; 2 usage / project.
const { requireProject } = require('./require-project');
const PROJECT_ID = requireProject({ requireFlag: true });   // the project guard FIRST, before any client
const C = require('./id-claims-seed-core');
const parsed = C.parseArgs(process.argv.slice(2));
if (!parsed.ok) { console.error(`id-claims-seed: REFUSED — ${parsed.error}`); process.exit(2); }
const admin = require('firebase-admin');
const { RTDB_URL } = require('../catalog/mirror-rtdb');

admin.initializeApp({ projectId: PROJECT_ID, databaseURL: RTDB_URL });

(async () => {
  const { plan } = await C.runSeed({ db: admin.database(), fs: admin.firestore() }, { apply: false });   // the plan first, always printed
  console.log(JSON.stringify({ project: PROJECT_ID, mode: parsed.apply ? 'apply' : 'dry_run', ...C.summary(plan) }, null, 2));
  for (const c of plan.conflicts) console.log(`CONFLICT ${c.id}: ${c.why}`);
  for (const id of plan.uncovered) console.log(`UNCOVERED ${id}: a Firestore restaurants subtree no brand or location accounts for`);
  if (plan.conflicts.length || plan.uncovered.length) { console.log('NOT SEEDED — resolve the lines above first; nothing was written.'); process.exit(1); }
  if (!parsed.apply) { console.log('DRY RUN — nothing written. Re-run with --apply.'); process.exit(0); }
  const r = (await C.runSeed({ db: admin.database(), fs: admin.firestore() }, { apply: true })).result;   // re-reads: the apply never runs on a stale plan
  if (!r) { console.log('NOT SEEDED — the state changed since the plan above; run again.'); process.exit(1); }
  console.log(JSON.stringify({ written: r.written, kept: r.kept, conflicts: r.conflicts, seeded: r.seeded }));
  process.exit(r.seeded ? 0 : 1);
})().catch((e) => { console.error('id-claims-seed FAILED:', e && e.code ? e.code : 'error'); process.exit(1); });
