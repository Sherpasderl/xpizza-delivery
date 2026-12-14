/**
 * PLAN-driver-min-version-gate r2 part A — the driver BUILD REPORT through the REAL client writer (xpizza-driver/build-sync.js
 * reportDriverBuild / subscribeToDriverMinVersion), driven on the REAL driver Web SDK db (xpizza-driver/xpizza-delivery.js loaded by
 * _web-sdk-loader, authenticated as the driver) with the npm firebase-database fns index.html imports, against PRODUCTION rules.
 *   DB-OWN    the driver's own report on its CURRENT shift commits: { build_code, shift_id, reported_at = server now }; returns true.
 *   DB-SHIFT  a report stamped with a stale / absent shift id is DENIED (the server gate trusts shift_id = the live shift); false.
 *   DB-UID    a driver cannot write (or read) another driver's report.
 *   DB-CODE   build_code must be a positive integer (0, 2.5, '3' denied).
 *   DB-DEACT  a deactivated account is denied.
 *   DB-SHAPE  an extra child / a client-chosen reported_at is denied (raw authenticated writes).
 *   DB-READ   own read allowed; a dispatcher reads the whole node (Central's «app desactualizada»); handheld / customer denied.
 *   DB-FLOOR  config/driver_min_version: a dispatcher may set a positive integer only; a driver may not write it; the driver SDK's
 *             subscribeToDriverMinVersion delivers the raw value (and null when absent).
 * Run: npm run test:driver-build-rules
 */
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { makeWebSdkLoader } from './_web-sdk-loader.mjs';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
require('./_emulator-required')('database');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const here = path.dirname(fileURLToPath(import.meta.url));
const RULES = fs.readFileSync(path.join(here, '..', '..', 'xpizza-reference', 'database.rules.json'), 'utf8');
const PROJECT = 'demo-xpizza-dbuild';
const D1 = 'u_drv_dbuild_100000000000', D2 = 'u_drv_dbuild_200000000000', DX = 'u_drv_dbuild_deact0000000', DSP = 'u_dsp_dbuild_000000000000';
let n = 0; const ok = (l) => console.log(`  ok ${++n} ${l}`);
const watchdog = setTimeout(() => { console.error('driver-build-rules: FAIL — timed out'); process.exit(1); }, 180000);
let env; const loaders = [];
const read = async (p) => { let v; await env.withSecurityRulesDisabled(async (ctx) => { v = (await ctx.database().ref(p).once('value')).val(); }); return v; };
const seed = (u) => env.withSecurityRulesDisabled(async (ctx) => { await ctx.database().ref().update(u); });
try {
  env = await initializeTestEnvironment({ projectId: PROJECT, database: { rules: RULES } });
  await seed({
    [`drivers/${D1}`]: { name: 'uno', status: 'available', active: true, current_shift_id: 'shf_a1' },
    [`drivers/${D2}`]: { name: 'dos', status: 'available', active: true, current_shift_id: 'shf_b1' },
    [`drivers/${DX}`]: { name: 'tres', status: 'available', active: true, current_shift_id: 'shf_x1' },
    [`driver_accounts/${DX}`]: { deactivated: true },
    [`dispatchers/${DSP}`]: { name: 'central' },
  });
  const fbm = await import(pathToFileURL(path.join(here, '..', 'node_modules', 'firebase', 'database', 'dist', 'index.mjs')).href);
  const fb = { ref: fbm.ref, update: fbm.update, onValue: fbm.onValue, serverTimestamp: fbm.serverTimestamp };
  const BS = await import(pathToFileURL(path.join(here, '..', '..', 'xpizza-driver', 'build-sync.js')).href);
  // each driver = its own REAL driver SDK client (own app / connection, authenticated as that uid); the writer runs on its db
  const load = async (uid) => { const L = makeWebSdkLoader({ project: PROJECT, site: 'xpizza-driver', uid }); loaders.push(L); const X = await L.load(); const db = X.getDb();
    return { reportDriverBuild: (u, s, c) => BS.reportDriverBuild(fb, db, u, s, c), subscribeToDriverMinVersion: (cb) => BS.subscribeToDriverMinVersion(fb, db, cb) }; };
  const X1 = await load(D1), X2 = await load(D2), XX = await load(DX);

  // DB-OWN
  const t0 = Date.now();
  assert.strictEqual(await X1.reportDriverBuild(D1, 'shf_a1', 3), true, '🔴 DB-OWN: the real report commits and returns true');
  const r1 = await read(`driver_build/${D1}`);
  assert.deepStrictEqual(Object.keys(r1).sort(), ['build_code', 'reported_at', 'shift_id']);
  assert.strictEqual(r1.build_code, 3); assert.strictEqual(r1.shift_id, 'shf_a1');
  assert.ok(Number.isSafeInteger(r1.reported_at) && r1.reported_at >= t0 - 5000, 'reported_at = the server clock');
  assert.strictEqual(await X1.reportDriverBuild(D1, 'shf_a1', 4), true, 'a re-report overwrites (a reload onto a new build)');
  assert.strictEqual((await read(`driver_build/${D1}`)).build_code, 4);
  ok('DB-OWN: the real reportDriverBuild commits { build_code, shift_id, reported_at = server now } on the own current shift; re-report overwrites');

  // DB-SHIFT
  assert.strictEqual(await X1.reportDriverBuild(D1, 'shf_a0', 5), false, '🔴 DB-SHIFT: a stale shift id is denied (returns false, never throws)');
  await seed({ [`drivers/${D1}/current_shift_id`]: null });
  assert.strictEqual(await X1.reportDriverBuild(D1, 'shf_a1', 5), false, '🔴 DB-SHIFT: off shift (no current_shift_id) ⇒ denied');
  await seed({ [`drivers/${D1}/current_shift_id`]: 'shf_a2' });
  assert.strictEqual(await X1.reportDriverBuild(D1, 'shf_a2', 5), true, 'the new shift reports');
  assert.strictEqual((await read(`driver_build/${D1}`)).build_code, 5);
  ok('DB-SHIFT: a stale or absent shift id is denied; the new shift reports');

  // DB-UID
  assert.strictEqual(await X1.reportDriverBuild(D2, 'shf_b1', 9), false, '🔴 DB-UID: writing another driver’s report is denied');
  assert.strictEqual(await read(`driver_build/${D2}`), null);
  const asD2 = env.authenticatedContext(D2).database();
  await assertFails(asD2.ref(`driver_build/${D1}`).once('value'));
  ok('DB-UID: another driver’s report can be neither written nor read');

  // DB-CODE
  for (const bad of [0, -1, 2.5, '3', null]) assert.strictEqual(await X2.reportDriverBuild(D2, 'shf_b1', bad), false, `🔴 DB-CODE: build_code ${JSON.stringify(bad)} denied`);
  assert.strictEqual(await read(`driver_build/${D2}`), null);
  assert.strictEqual(await X2.reportDriverBuild(D2, 'shf_b1', 1), true);
  ok('DB-CODE: build_code must be a positive integer');

  // DB-DEACT
  assert.strictEqual(await XX.reportDriverBuild(DX, 'shf_x1', 3), false, '🔴 DB-DEACT: a deactivated account is denied');
  ok('DB-DEACT: a deactivated account cannot report');

  // DB-SHAPE
  const asD1 = env.authenticatedContext(D1).database();
  const S = { serverNow: { '.sv': 'timestamp' } };
  await assertSucceeds(asD1.ref(`driver_build/${D1}`).set({ build_code: 6, shift_id: 'shf_a2', reported_at: S.serverNow }));
  await assertFails(asD1.ref(`driver_build/${D1}`).set({ build_code: 6, shift_id: 'shf_a2', reported_at: S.serverNow, extra: 1 }));
  await assertFails(asD1.ref(`driver_build/${D1}`).set({ build_code: 6, shift_id: 'shf_a2', reported_at: 1 }));
  await assertFails(asD1.ref(`driver_build/${D1}`).set({ build_code: 6, shift_id: 'shf_a2' }));
  await assertFails(asD1.ref(`driver_build/${D1}`).remove());
  ok('DB-SHAPE: an extra child, a client-chosen reported_at, a missing child or a delete is denied');

  // DB-READ
  await assertSucceeds(asD1.ref(`driver_build/${D1}`).once('value'));
  await assertSucceeds(env.authenticatedContext(DSP).database().ref('driver_build').once('value'));
  await assertFails(asD1.ref('driver_build').once('value'));
  await assertFails(env.authenticatedContext('u_hh_dbuild', { handheld: true }).database().ref(`driver_build/${D1}`).once('value'));
  await assertFails(env.authenticatedContext('u_cu_dbuild', { customer: true }).database().ref('driver_build').once('value'));
  ok('DB-READ: own read; a dispatcher reads the whole node; another driver / handheld / customer denied');

  // DB-FLOOR
  const seen = [];
  const unsub = X1.subscribeToDriverMinVersion((v) => seen.push(v));
  const asDsp = env.authenticatedContext(DSP).database();
  await assertSucceeds(asDsp.ref('config/driver_min_version').set(2));
  for (const bad of [0, -3, 2.5, 'x', true]) await assertFails(asDsp.ref('config/driver_min_version').set(bad));
  await assertFails(asD1.ref('config/driver_min_version').set(9));
  const until = Date.now() + 5000; while (!seen.includes(2) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  assert.ok(seen.includes(null) || seen[0] === 2, 'the subscription delivered (null when absent)');
  assert.ok(seen.includes(2), '🔴 DB-FLOOR: the driver SDK subscription delivers the floor');
  if (typeof unsub === 'function') unsub();
  ok('DB-FLOOR: a dispatcher sets a positive integer only; a driver cannot write it; the driver SDK subscription delivers it');

  console.log(`driver-build-rules: OK (${n})`);
  clearTimeout(watchdog);
} catch (e) {
  console.error('driver-build-rules: FAIL —', e && e.stack || e); process.exitCode = 1;
} finally {
  for (const L of loaders) { try { await L.cleanup(); } catch (_) {} }
  if (env) await env.cleanup();
  clearTimeout(watchdog);
  process.exit(process.exitCode || 0);
}
