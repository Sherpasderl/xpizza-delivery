'use strict';
// Preload (`node -r ./test/_pc-admin-stub.js tools/platform-config-admin.js …`) for platform-config/cli.test.js: the REAL CLI entry
// runs with firebase-admin replaced IN-PROCESS by the Firestore fake + the honest RTDB model, the RTDB seeded from the JSON file
// named by PC_WORLD (built by the real writers in the parent test). No network, no credential, no real project is ever touched.
const fs = require('fs');
const world = process.env.PC_WORLD ? JSON.parse(fs.readFileSync(process.env.PC_WORLD, 'utf8')) : {};
const { makeHonestDb } = require('../_honest-rtdb-model');
const { makeDb: makeFs } = require('../catalog/firestore-fake');
const db = makeHonestDb(world.rtdb || {}); const fsx = makeFs();
// every client construction and every RTDB ref / Firestore access is COUNTED; the counts are written to PC_CALLS at exit (Codex #419:
// a refusal must prove NO client / read happened, not only print its text)
const calls = { initializeApp: 0, firestore: 0, database: 0, rtdb_ref: 0, fs_access: 0 };
const countedDb = { ref: (...a) => { calls.rtdb_ref += 1; return db.ref(...a); } };
const countedFs = new Proxy(fsx, { get: (t, k) => { calls.fs_access += 1; const v = t[k]; return typeof v === 'function' ? v.bind(t) : v; } });
const p = require.resolve('firebase-admin');
require.cache[p] = { id: p, filename: p, loaded: true, children: [], paths: [], exports: {
  initializeApp: () => { calls.initializeApp += 1; return {}; }, firestore: () => { calls.firestore += 1; return countedFs; }, database: () => { calls.database += 1; return countedDb; } } };
if (process.env.PC_CALLS) process.on('exit', () => { try { fs.writeFileSync(process.env.PC_CALLS, JSON.stringify(calls)); } catch (_) { /* best effort */ } });
