#!/usr/bin/env node
'use strict';
// G7a A0 — the OWNER's one-time id-claim seed (PLAN-5f-G7a-catalog-foundation r2 §5). DRY RUN unless --apply.
//
//   node tools/id-claims-seed.js --project xpizza-delivery            ← the plan: counts only, nothing written
//   node tools/id-claims-seed.js --project xpizza-delivery --apply    ← writes the claims (create-once) and, when clean, the seeded marker
//
//   node tools/id-claims-seed.js --project xpizza-delivery --repair            ← lists STRANDS (a claim nothing owns): ids + counts, nothing written
//   node tools/id-claims-seed.js --project xpizza-delivery --repair --apply    ← removes exactly the listed claims, each with a create-once record
//
// Until it has run with a clean result, no new brand or branch can be created (branches/id-claims.js: claims_not_seeded).
// REPAIR RUNBOOK (only when a create answers id_taken for an id nothing uses, or the seed's dry run prints
// «CONFLICT <id>: claim_without_owner»): switch OFF → `--repair --apply` (arms the same 12-minute drain, answers drain_wait) → wait
// with the switch OFF → `--repair` (read the list) → `--repair --apply` → switch back ON. Same refusals as the seed while a writer
// holds a lease. A claim whose id has a Firestore restaurants subtree is never removed. Writes: id_claims_meta/repairs/{id}~{inc}
// (the record, ids only) and the removal of id_claims/{id}.
// RUNBOOK: deploy A0 → turn the branch-write switch OFF → `--apply` (it only ARMS the drain: ONE production write, the stamp
// id_claims_meta/writes_off = { at }, and answers drain_wait) → wait 12 minutes
// with the switch still OFF → dry run → `--apply` → enable the switch. It refuses, dry run and --apply alike, while any branch
// writer still holds a brand lease (run no branches-admin / brands-admin CLI while the seed is in progress); --apply also refuses with the switch ON or OFF for less than 12 minutes (see the core).
// Reads (bounded — see the core): the KEYS of RTDB brands, branch_op_ids, rid_reservations, id_claims, restaurants, then each small
// record by key (a restaurant: only its draft and identity); the Firestore restaurants ids (parents present or not), in pages; the
// brand_ops keys and each lease's expiry. ONE discovery per run.
// Writes (only with --apply): id_claims_meta/writes_off (when the switch was first seen OFF), id_claims/{id} create-once, then id_claims_meta/seeded. A conflict or an uncovered id is REPORTED (its id,
// a restaurant id) and blocks the marker; nothing is guessed. Exit 0 clean / dry run; 1 conflicts or uncovered ids; 2 usage / project.
const { requireProject } = require('./require-project');
const PROJECT_ID = requireProject({ requireFlag: true });   // the project guard FIRST, before any client
const C = require('./id-claims-seed-core');
const parsed = C.parseArgs(process.argv.slice(2));
if (!parsed.ok) { console.error(`id-claims-seed: REFUSED — ${parsed.error}`); process.exit(2); }
const admin = require('firebase-admin');
const { RTDB_URL } = require('../catalog/mirror-rtdb');

const { shallowKeys } = require('./rtdb-shallow');
const { idPager } = require('./firestore-ids');
const app = admin.initializeApp({ projectId: PROJECT_ID, credential: admin.credential.applicationDefault(), databaseURL: RTDB_URL });   // the credential is explicit: the shallow REST read (rtdb-shallow.js) asks it for its token

const repairMain = async () => {
  const r = await C.runRepair({ db: admin.database(), fsPage: idPager(app, 'restaurants', C.FS_PAGE), keys: shallowKeys(app) }, { apply: parsed.apply });
  if (r.refused === 'writer_active') { console.log(`REFUSED — ${r.active} branch operation(s) still hold a brand lease. Nothing was read or written.`); process.exit(1); }
  console.log(JSON.stringify({ project: PROJECT_ID, mode: parsed.apply ? 'repair_apply' : 'repair_dry_run', write_switch: r.writes_on ? 'ON' : 'OFF', strands: r.strands.length, kept_firestore: r.kept_fs.length, malformed: r.malformed }, null, 2));
  for (const c of r.strands) console.log(`STRAND ${c.id}: ${c.kind} claim of brand ${c.brand_id} (incarnation ${c.inc}) — nothing owns it`);
  for (const id of r.kept_fs) console.log(`KEPT ${id}: a Firestore restaurants subtree exists under this id — never removed here`);
  if (!parsed.apply) { console.log('DRY RUN — nothing written.'); process.exit(0); }
  if (r.refused === 'drain_wait') { console.log(`NOT REPAIRED YET — the switch must stay OFF for 12 minutes first. Wait ${Math.ceil(r.wait_ms / 1000)} s more, then run --repair --apply again.`); process.exit(1); }
  if (r.refused === 'writes_enabled') { console.log(`STOPPED — the branch-write switch is ON or a writer appeared. Removed so far: ${r.removed || 0}. Turn it OFF and run again.`); process.exit(1); }
  console.log(JSON.stringify({ removed: r.removed, changed_since_listing: r.changed }));
  process.exit(r.changed ? 1 : 0);
};

(async () => {
  if (parsed.repair) return repairMain();
  const { plan, result: r, writes_on: writesOn, refused, active, wait_ms: waitMs } = await C.runSeed({ db: admin.database(), fsPage: idPager(app, 'restaurants', C.FS_PAGE), keys: shallowKeys(app) }, { apply: parsed.apply });
  if (refused === 'writer_active') { console.log(`REFUSED — ${active} branch operation(s) still hold a brand lease. Nothing was read or written. Wait for them to finish (a lease lasts at most 10 minutes), then run again.`); process.exit(1); }
  console.log(JSON.stringify({ project: PROJECT_ID, mode: parsed.apply ? 'apply' : 'dry_run', write_switch: writesOn ? 'ON' : 'OFF', ...C.summary(plan) }, null, 2));
  for (const c of plan.conflicts) console.log(`CONFLICT ${c.id}: ${c.why}`);
  for (const id of plan.uncovered) console.log(`UNCOVERED ${id}: a Firestore restaurants subtree no brand or location accounts for`);
  if (plan.conflicts.length || plan.uncovered.length) { console.log('NOT SEEDED — resolve the lines above first; nothing was written.'); process.exit(1); }
  if (!parsed.apply) { console.log(`DRY RUN — nothing written. ${writesOn ? 'The write switch is ON: --apply will refuse until it is OFF.' : 'Re-run with --apply.'}`); process.exit(0); }
  if (refused === 'drain_wait') { console.log(`NOT SEEDED YET — the switch must stay OFF for 12 minutes before the seed may write. Wait ${Math.ceil(waitMs / 1000)} s more, keep the switch OFF, then run --apply again.`); process.exit(1); }
  if (refused === 'writes_enabled') { console.log('NOT SEEDED — the branch-write switch is ON. Turn it OFF, then run again (no writer may run while the seed does).'); process.exit(1); }
  console.log(JSON.stringify({ written: r.written, kept: r.kept, conflicts: r.conflicts, seeded: r.seeded }));
  process.exit(r.seeded ? 0 : 1);
})().catch((e) => { console.error('id-claims-seed FAILED:', e && e.code ? e.code : 'error'); process.exit(1); });
