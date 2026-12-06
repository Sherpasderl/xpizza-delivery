#!/usr/bin/env node
'use strict';
// G7a A0 — the OWNER's one-time id-claim seed (PLAN-5f-G7a-catalog-foundation r2 §5). DRY RUN unless --apply.
//
//   node tools/id-claims-seed.js --project xpizza-delivery            ← the plan: counts only, nothing written
//   node tools/id-claims-seed.js --project xpizza-delivery --apply    ← writes the claims (create-once) and, when clean, the seeded marker
//
//   node tools/id-claims-seed.js --project xpizza-delivery --repair            ← lists STRANDS (a claim nothing owns): ids + counts, nothing written
//   node tools/id-claims-seed.js --project xpizza-delivery --repair --apply    ← removes exactly the listed claims, each with a create-once record
//   node tools/id-claims-seed.js --project xpizza-delivery --repair --cancel   ← releases the repair's hold on id allocation, removes nothing
//
// Until it has run with a clean result, no new brand or branch can be created (branches/id-claims.js: claims_not_seeded).
// REPAIR RUNBOOK (only when a create answers id_taken for an id nothing uses, or the seed's dry run prints
// «CONFLICT <id>: claim_without_owner»): `--repair` (read the list) → `--repair --apply` (ARMS THE HOLD: from this moment no brand
// or branch can be CREATED by anyone — creates answer id_repair_in_progress — and it answers drain_wait) → wait 12 minutes →
// `--repair --apply` (removes the listed strands and releases the hold). To give up instead: `--repair --cancel` (releases the
// hold, removes nothing). Creation stays blocked from the arming until the apply completes or the hold is cancelled; every
// --repair run prints the hold, so one left by an interrupted run is visible. Refused while a writer holds a brand lease. A claim
// whose id has a Firestore restaurants subtree is never removed. Writes: the hold (id_claims_meta/seeded.repair_at),
// id_claims_meta/repairs/{id}~{inc} (the record, ids only) and the removal of id_claims/{id}.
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
  const r = await C.runRepair({ db: admin.database(), fsPage: idPager(app, 'restaurants', C.FS_PAGE), keys: shallowKeys(app) }, { apply: parsed.apply, cancel: parsed.cancel === true });
  if (parsed.cancel) { console.log(r.cancelled ? 'HOLD RELEASED — brands and branches can be created again. Nothing was removed.' : 'NO HOLD — nothing to cancel, nothing written.'); process.exit(0); }
  const holdLine = (h) => (h ? `HOLD: id allocation is HELD by a repair armed ${h.age_ms === null ? 'at an unknown time' : `${Math.floor(h.age_ms / 60000)} min ago`} — no brand or branch can be created until --repair --apply completes or --repair --cancel` : 'HOLD: none');
  if (r.refused === 'writer_active' && r.removed === undefined) { console.log(`REFUSED — ${r.active} branch operation(s) still hold a brand lease. Nothing was read or written.`); process.exit(1); }
  console.log(JSON.stringify({ project: PROJECT_ID, mode: parsed.apply ? 'repair_apply' : 'repair_dry_run', write_switch: r.writes_on ? 'ON' : 'OFF', strands: r.strands.length, kept_firestore: r.kept_fs.length, malformed: r.malformed }, null, 2));
  for (const c of r.strands) console.log(`STRAND ${c.id}: ${c.kind} claim of brand ${c.brand_id} (incarnation ${c.inc}) — nothing owns it`);
  for (const id of r.kept_fs) console.log(`KEPT ${id}: a Firestore restaurants subtree exists under this id — never removed here`);
  console.log(holdLine(r.hold));
  if (!parsed.apply) { console.log('DRY RUN — nothing written.'); process.exit(0); }
  if (r.refused === 'claims_not_seeded') { console.log('REFUSED — the id-claims seed has not run in this project. Nothing written.'); process.exit(1); }
  if (r.refused === 'drain_wait') { console.log(`NOT REPAIRED YET — the hold must be 12 minutes old first. Wait ${Math.ceil(r.wait_ms / 1000)} s more, then run --repair --apply again (or --repair --cancel to give up).`); process.exit(1); }
  if (r.refused === 'writer_active') { console.log(`STOPPED — a branch operation took a brand lease mid-run. Removed so far: ${r.removed || 0}. The hold stays; run --repair --apply again.`); process.exit(1); }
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
