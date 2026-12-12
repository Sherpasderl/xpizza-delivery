'use strict';
/*
 * MERIT on the REAL Admin SDK + RTDB emulator (PLAN-5f-merit-rebase r1 S1 / r5 fix 1) — the two transactions whose correctness depends
 * on the SDK's own speculative pass, which the in-memory models only imitate:
 *   MS-COLD   a SECOND, cold Admin app (nothing cached) saves the merit config at expected_version 1 over a stored v1 ⇒ 200, v2 stored
 *             (the old `return undefined` on the cached-null first call aborted locally: a false 409); a genuinely stale save ⇒ 409.
 *   MR-LEASE  two cold apps take the run lease at once ⇒ exactly one holds it; the holder's release leaves a foreign lease alone.
 * Run: npm run test:merit (RTDB emulator).
 */
require('./_emulator-required')('database');
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
const assert = require('assert');
const admin = require('firebase-admin');
require('../lib/admin');
const { getDatabase } = require('firebase-admin/database');
const A = require('../merit/config-admin');
const N = require('../merit/nightly');
const { APPROVED } = require('./_merit-seed');

const db = getDatabase();
assert.match(db.ref().toString(), /^http:\/\/(127\.0\.0\.1|localhost)/);
const coldApp = (name) => admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT, databaseURL: admin.app().options.databaseURL }, name);
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const call = (d, body) => A.setMeritConfigCore({ db: d, verifyIdToken: async () => ({ uid: 'uAdmin' }) }, { method: 'POST', body, get: () => 'Bearer x' });

(async () => {
  await db.ref().set({ platform_admins: { uAdmin: true } });
  assert.strictEqual((await call(db, { expected_version: 0, config: APPROVED })).status, 200, 'premise: v1 written');
  const cold = coldApp('cold-cas').database();
  const r = await call(cold, { expected_version: 1, config: { ...APPROVED, version: 2 } });
  assert.deepStrictEqual([r.status, (await db.ref(A.PATH).once('value')).val().version], [200, 2], `🔴 MS-COLD: a cold instance's save over v1 (${r.status} ${JSON.stringify(r.body)})`);
  const s = await call(coldApp('cold-stale').database(), { expected_version: 1, config: { ...APPROVED, version: 2 } });
  assert.deepStrictEqual([s.status, s.body.error], [409, 'version_conflict'], '🔴 MS-COLD: a genuinely stale save is still a conflict');
  ok('MS-COLD: the config CAS commits from a cold instance (no abort on the speculative null pass); a stale save is a 409');

  await db.ref(N.LEASE_PATH).remove();
  const now = Date.now();
  const [a, b] = await Promise.all([N.takeLease(coldApp('lease-a').database(), now), N.takeLease(coldApp('lease-b').database(), now)]);
  assert.strictEqual([a, b].filter(Boolean).length, 1, `🔴 MR-LEASE: exactly one of two concurrent cold runs holds the lease (${a}, ${b})`);
  const mine = a || b;
  await db.ref(N.LEASE_PATH).set({ run_id: 'newer', started_at: now, expires_at: now + 600000 });
  await N.releaseLease(db, mine);
  assert.strictEqual((await db.ref(`${N.LEASE_PATH}/run_id`).once('value')).val(), 'newer', '🔴 MR-LEASE: a release never removes a foreign lease');
  ok('MR-LEASE: one holder among concurrent cold runs; a release leaves a foreign lease alone');

  console.log(`\nmerit(emulator): OK (${n})`);
  await Promise.all(admin.apps.map((x) => x.delete()));
  process.exit(0);
})().catch((e) => { console.error('merit(emulator) FAILED:', e && e.stack || e); process.exit(1); });
