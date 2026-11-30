#!/usr/bin/env node
'use strict';
// B7 r1 §6 — READ-ONLY preflight before the identity rules release (owner-run; never writes).
//
//   node tools/identity-preflight.js --project <id>
//
// Prints restaurant ids, field names, categories and counts only — never a stored value. Exit 0 = PASS, 1 = HALT (a finding or a
// failed read). --project must be the explicit flag: an inherited GOOGLE_CLOUD_PROJECT is refused. No brand literal: the hubs to
// compare come from the dispatch clients' own sources.
const fs = require('fs');
const path = require('path');
const admin = require('firebase-admin');
const { requireProject } = require('./require-project');
const PROJECT_ID = requireProject({ requireFlag: true });   // FIRST: before any client is constructed
const { RTDB_URL } = require('../catalog/mirror-rtdb');
const { preflight, linesOf } = require('./identity-preflight-core');

const REPO = path.join(__dirname, '..', '..');
const SOURCES = ['xpizza-dispatch/xpizza-delivery.js', 'xpizza-dispatch-mobile/xpizza-delivery.js'];

admin.initializeApp({ projectId: PROJECT_ID, databaseURL: RTDB_URL });

(async () => {
  console.log(`identity-preflight — project ${PROJECT_ID} (read-only)`);
  const db = admin.database();
  const restaurants = (await db.ref('restaurants').once('value')).val();
  const writesEnabled = (await db.ref('platform_config/membership_writes_enabled').once('value')).val();
  const dispatchSources = Object.fromEntries(SOURCES.filter((f) => fs.existsSync(path.join(REPO, f))).map((f) => [f, fs.readFileSync(path.join(REPO, f), 'utf8')]));
  const result = preflight({ restaurants, writesEnabled, dispatchSources });
  for (const l of linesOf(result)) console.log(l);
  process.exit(result.ok ? 0 : 1);
})().catch((e) => { console.error('identity-preflight FAILED:', e && e.code ? e.code : 'read_failed'); process.exit(1); });
