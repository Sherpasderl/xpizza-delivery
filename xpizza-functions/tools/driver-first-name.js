#!/usr/bin/env node
'use strict';
// PLAN-3a-capp-member-reads (5) — the OWNER's rider first-name backfill. DRY RUN unless --apply.
//   node tools/driver-first-name.js --project xpizza-delivery --input <path.json> [--apply]
// The input file is { "<driver uid>": "<first name>", … }, created by the owner (names are NEVER passed on the command line). Output is
// COUNTS ONLY; an entry needing attention is named by its position in the file. ABSENT-FILL ONLY (tools/driver-first-name-admin.js).
// Cut-over order (R3 / §5.3): run this for the two drivers the retired hardcoded map named, with the map's values, BEFORE deploying
// the release that deletes the map. --project must be the explicit flag: an inherited GOOGLE_CLOUD_PROJECT is refused.
const fs = require('fs');
const admin = require('firebase-admin');
const { requireProject } = require('./require-project');
const PROJECT_ID = requireProject({ requireFlag: true });
const { RTDB_URL } = require('../catalog/mirror-rtdb');
const { runFirstNames } = require('./driver-first-name-admin');

const argv = process.argv.slice(2);
const APPLY = argv.includes('--apply');
const i = argv.indexOf('--input');
const input = i >= 0 ? argv[i + 1] : null;
if (!input || input.startsWith('--')) { console.error('usage: driver-first-name.js --project <id> --input <path.json> [--apply]'); process.exit(2); }
let inputText;
try { inputText = fs.readFileSync(input, 'utf8'); } catch (_) { console.error('driver-first-name: REFUSED — the input file cannot be read'); process.exit(2); }

admin.initializeApp({ projectId: PROJECT_ID, databaseURL: RTDB_URL });
runFirstNames({ rtdb: admin.database(), inputText, apply: APPLY, project: PROJECT_ID, out: (l) => console.log(l), err: (l) => console.error(l) })
  .then((code) => process.exit(code))
  .catch((e) => { console.error('driver-first-name FAILED:', e && e.code ? e.code : 'error'); process.exit(1); });
