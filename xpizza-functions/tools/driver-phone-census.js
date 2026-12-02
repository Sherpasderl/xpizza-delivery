#!/usr/bin/env node
'use strict';
// V-7 driver phone census (read-only, owner-run) — how many drivers the customer app can be given a dialable number for:
//
//   node tools/driver-phone-census.js --project xpizza-delivery
//
// Output is COUNTS ONLY (no phone, digits, name or uid): drivers with a stored phone per source (approved profile / legacy record),
// how many normalize to E.164 and how many do not, and the stored-format classes. Two reads (driver_accounts, drivers). Writes nothing.
const admin = require('firebase-admin');
const { requireProject, resolveProject } = require('./require-project');
const C = require('./driver-phone-census-core');

// A refusal prints a FIXED line. Nothing that was typed is repeated — a stray argument or a wrong --project value may be a pasted phone,
// and the project guard's own refusal names the value it was given. So the same guard decides here first, silently; only a run it accepts
// reaches requireProject (which then announces the project and arms the emulator checks, as in every owner CLI).
const parsed = C.parseArgs(process.argv.slice(2));
if (!parsed.ok) { console.error(`driver-phone-census: REFUSED — ${parsed.error}`); process.exit(2); }
const PROJECT_REFUSAL = 'driver-phone-census: REFUSED — state the project once, as this repo\'s own (.firebaserc): --project <id>';
try { resolveProject({ requireFlag: true }); }
catch (e) { console.error(PROJECT_REFUSAL); console.error('project_guard_refused: nothing was read and nothing was written.'); process.exit(2); }   // the shared marker every owner CLI's project refusal carries (catalog/project-guard.test.js)
const PROJECT_ID = requireProject({ requireFlag: true });   // --project mandatory, before any client
const { RTDB_URL } = require('../catalog/mirror-rtdb');

admin.initializeApp({ projectId: PROJECT_ID, databaseURL: RTDB_URL });

(async () => {
  const db = admin.database();
  const [accounts, drivers] = await Promise.all([db.ref('driver_accounts').once('value').then((s) => s.val()), db.ref('drivers').once('value').then((s) => s.val())]);
  console.log(JSON.stringify({ project: PROJECT_ID, generated_at: new Date().toISOString(), ...C.aggregate({ accounts, drivers }) }, null, 2));
  process.exit(0);
})().catch((e) => { console.error('driver-phone-census FAILED:', e && e.code ? e.code : 'error'); process.exit(1); });
