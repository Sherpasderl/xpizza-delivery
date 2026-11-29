'use strict';
/**
 * S1 / G2 acceptance on REAL-WRITER principals (PLAN-2e-S1-G2-rules-r1 §5; Codex #468 P2-1), both narrowed variants.
 * The positive principals are produced by the production writers, then deliberate mutations through the SAME writers make the
 * negatives:
 *   owner    access/roster.js mutateRoster bootstrap_owner (the platform CLI path)
 *   manager  access/roster.js mutateRoster grant_manager (the portal team path) → revoke_manager
 *   kitchen  access/kitchen-roster-core.js runKitchenRoster (the only kitchen-roster path) → re-applied without the uid
 *   device   merchant/merchant-devices.js pairDevice → revokeDevice
 *   orders   create-order-build.js (createOrder's writer)
 * The brand record uses 3a's fixture shape (test/_membership-seed.js legacyBrand for the legacy location). Dispatcher membership has
 * NO in-repo writer (the owner manages /dispatchers), so it is seeded; a driver's self-read needs no membership grant.
 *   npm run test:s1-real-writer-access
 */
require('./_emulator-required')('database');
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const R = require('../access/roster');
const { runKitchenRoster } = require('../access/kitchen-roster-core');
const D = require('../merchant/merchant-devices');
const { buildCreateOrderUpdates } = require('../create-order-build');
const { legacyBrand } = require('./_membership-seed');
require('../lib/admin');
const { getDatabaseWithUrl } = require('firebase-admin/database');
const HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST;

const REF = path.join(__dirname, '..', '..', 'xpizza-reference', 'f2-narrow');
const VARIANTS = { H: fs.readFileSync(path.join(REF, 'N-human.rules.json'), 'utf8'), F: fs.readFileSync(path.join(REF, 'N-full.rules.json'), 'utf8') };
const RA = 'rb_centro'; const RF = 'rf_solo';
class HttpsError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
let n = 0; const pass = (l) => console.log(`  ✓ ${++n} ${l}`);
const order = (id, rid) => buildCreateOrderUpdates({ orderId: id, orderType: 'pickup', now: 1, trackingToken: `tk${id}`, total: 100, lat: null, lng: null,
  fields: { customer_name: 'Ana', customer_phone: '50499990000', items_text: '1x', notes: '', payment_method: 'cash', pickup_time: 'standard' },
  hubSnap: { hub_lat: 1, hub_lng: 2, restaurant_name: 'R', restaurant_phone: '1' }, restaurantId: rid,
  priceBreakdown: { total_cents: 10000, subtotal_cents: 8696, tax_cents: 1304 }, facturaPriced: { items: null }, cashTenderedCents: 10000 });

(async () => {
  const fails = [];
  for (const v of ['H', 'F']) {
    const env = await initializeTestEnvironment({ projectId: `demo-s1rw-${v.toLowerCase()}`, database: { rules: VARIANTS[v] } });
    // the writers' handle: the Admin SDK on the SAME emulator namespace the rules env uses (Admin bypasses the rules, as in production)
    // ONE explicit namespace for the writers (Admin, rules bypassed as in production) and every principal (rules enforced), with the
    // variant loaded into it through the emulator's admin REST endpoint (as test/handheld-client does)
    const url = `http://${HOST}?ns=s1rw-${v.toLowerCase()}`;
    const put = await fetch(`http://${HOST}/.settings/rules.json?ns=s1rw-${v.toLowerCase()}`, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: VARIANTS[v] });
    if (!put.ok) throw new Error(`rules load failed: ${put.status}`);
    const adb = getDatabaseWithUrl(url);
    const W = (u) => adb.ref().update(u);
    // the world (data, not principals): a multi-location brand rbrand (RA) + a legacy location RF, orders, driver live records
    await W({ 'brands/rbrand': { name: 'RB', active: true, locations: { [RA]: 'member' }, activation: { state: 'on', since: 1 } }, [`brands/${RF}`]: legacyBrand(RF),
      [`restaurants/${RA}/identity`]: { brand_id: 'rbrand', location_name: 'Centro', prep_default_min: 18 }, [`restaurants/${RF}/identity`]: { location_name: 'Solo', prep_default_min: 18 },
      'platform_config/handheld_pairing_enabled': true, 'dispatchers/dispS1a': true,
      'drivers/drvS1a01': { status: 'available', lat: 14.1, lng: -87.2 }, 'drivers/drvS1b01': { status: 'assigned', lat: 14.2, lng: -87.3 },
      [`order_control/${RA}`]: { paused: false } });
    await W({ ...order('s1o1', RA), ...order('s1o2', RF) });
    // the principals, through the REAL writers
    const cli = { kind: 'cli', operator: 'emu' };
    const g1 = await R.mutateRoster({ db: adb }, 'rbrand', cli, { type: 'bootstrap_owner', uid: 'ownS1a01', profile: { name: 'Dueña S1', email: 'd@s1.hn' } });
    const g2 = await R.mutateRoster({ db: adb }, 'rbrand', { kind: 'owner', uid: 'ownS1a01' }, { type: 'grant_manager', uid: 'mgrS1a01', rids: [RA] });
    assert.ok(g1.ok && g2.ok, `premise: the roster writer granted the owner + manager (${JSON.stringify([g1, g2])})`);
    const map = (uids) => ({ kitchen: Object.fromEntries(uids.map((u) => [u, { rids: [RA], kind: 'human' }])) });
    assert.strictEqual(await runKitchenRoster({ rtdb: adb, mapping: map(['kitS1a01']), kitchenDeployments: new Map(), apply: true, log: () => {} }), 0, 'premise: the kitchen roster writer applied');
    const auth = { claims: {}, async createUser() {}, async createCustomToken(uid, c) { auth.claims[uid] = c; return 't'; }, async updateUser() {}, async revokeRefreshTokens() {} };
    const resolveBrand = async (_db, rid) => (rid === RA ? 'rbrand' : rid);
    const deps = { db: adb, adminAuth: auth, resolveBrand, HttpsError, now: () => 1, randomId: () => 's1rw' };
    const { uid: dev } = await D.pairDevice(deps, { uid: 'mgrS1a01', token: {} }, { rid: RA, label: 'Mostrador' });
    const as = (uid, token = {}) => env.authenticatedContext(uid, token).database(url);
    const byRid = (db, rid) => db.ref('orders').orderByChild('restaurant_id').equalTo(rid).once('value');
    const get = (db, p) => db.ref(p).once('value');
    const want = { H: 0, F: 1 };
    const rows = (phase) => [
      ['owner: own-location query', () => byRid(as('ownS1a01'), RA), 'AA'],
      ['owner: a foreign location query', () => byRid(as('ownS1a01'), RF), 'DD'],
      ['owner: whole /drivers', () => get(as('ownS1a01'), 'drivers'), 'DD'],
      ['owner: a driver record', () => get(as('ownS1a01'), 'drivers/drvS1a01'), 'DD'],
      ['manager: own-location query', () => byRid(as('mgrS1a01'), RA), phase === 'after' ? 'DD' : 'DA'],
      ['manager: whole /drivers', () => get(as('mgrS1a01'), 'drivers'), 'DD'],
      ['kitchen: own-location query', () => byRid(as('kitS1a01'), RA), phase === 'after' ? 'DD' : 'AA'],
      ['kitchen: a foreign location query', () => byRid(as('kitS1a01'), RF), 'DD'],
      ['kitchen: whole /drivers', () => get(as('kitS1a01'), 'drivers'), 'DD'],
      ['driver: own record', () => get(as('drvS1a01'), 'drivers/drvS1a01'), phase === 'after' ? 'DD' : 'AA'],
      ["driver: another driver's record", () => get(as('drvS1a01'), 'drivers/drvS1b01'), 'DD'],
      ['driver: whole /drivers', () => get(as('drvS1a01'), 'drivers'), 'DD'],
      ['dispatcher: whole /drivers', () => get(as('dispS1a'), 'drivers'), 'AA'],
      ['device: own order_control', () => get(as(dev, auth.claims[dev]), `order_control/${RA}`), phase === 'after' ? 'DD' : 'DA'],
      ['device: whole /drivers', () => get(as(dev, auth.claims[dev]), 'drivers'), 'DD'],
    ];
    const run = async (phase) => { for (const [label, fn, exp] of rows(phase)) { const w = exp[want[v]]; try { await (w === 'A' ? assertSucceeds : assertFails)(fn()); } catch (e) { fails.push(`[${v}/${phase}] ${label} — expected ${w === 'A' ? 'ALLOW' : 'DENY'}: ${String(e.message || e).slice(0, 80)}`); } } };
    await run('before');
    // the deliberate mutations, through the SAME writers
    const r1 = await R.mutateRoster({ db: adb }, 'rbrand', { kind: 'owner', uid: 'ownS1a01' }, { type: 'revoke_manager', uid: 'mgrS1a01' });
    assert.ok(r1.ok, `premise: revoke_manager (${JSON.stringify(r1)})`);
    assert.strictEqual(await runKitchenRoster({ rtdb: adb, mapping: { kitchen: {} }, kitchenDeployments: new Map(), apply: true, log: () => {} }), 0, 'premise: the kitchen roster re-applied without the uid');
    await D.revokeDevice({ ...deps, db: adb }, { uid: 'ownS1a01', token: {} }, { rid: RA, uid: dev });
    await W({ 'driver_accounts/drvS1a01/deactivated': true });   // deactivation's effect on the rules (the account flag the G expression reads)
    await run('after');
    await env.cleanup();
    pass(`${v === 'H' ? 'N-human' : 'N-full'}: ${rows('before').length} real-writer rows, then the same rows after revoke_manager / the kitchen roster removal / revokeDevice / deactivation`);
  }
  assert.deepStrictEqual(fails, [], `real-writer access mismatches:\n  ${fails.join('\n  ')}`);
  console.log(`s1-real-writer-access.emulator: OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error('s1-real-writer-access.emulator: FAIL\n', e && e.message ? e.message : e); process.exit(1); });
