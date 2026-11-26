'use strict';
// Preload (`node -r ./test/_pc-admin-stub.js tools/platform-config-admin.js …`) for platform-config/cli.test.js: the REAL CLI entry
// runs with firebase-admin replaced IN-PROCESS by the Firestore fake + the honest RTDB model, the RTDB seeded from the JSON file
// named by PC_WORLD (built by the real writers in the parent test). No network, no credential, no real project is ever touched.
const fs = require('fs');
const world = process.env.PC_WORLD ? JSON.parse(fs.readFileSync(process.env.PC_WORLD, 'utf8')) : {};
const { makeHonestDb } = require('../_honest-rtdb-model');
const { makeDb: makeFs } = require('../catalog/firestore-fake');
const db = makeHonestDb(world.rtdb || {}); const fsx = makeFs();
const p = require.resolve('firebase-admin');
require.cache[p] = { id: p, filename: p, loaded: true, children: [], paths: [], exports: { initializeApp: () => ({}), firestore: () => fsx, database: () => db } };
