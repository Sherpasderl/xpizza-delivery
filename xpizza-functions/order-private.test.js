'use strict';
// §P the owner-checked private read (PLAN-capp-v6-gaps-r4 §P, V-6 + V-7) — order-private.js over the honest RTDB model, the REAL PIN
// issuer (delivery-pin.js) and member-auth's tombstone predicate:
//   P1-MEMBER        the order's member (verified ID token, not tombstoned) reads { pin } from placement until terminal; another member ⇒ 404
//   P2-TOKEN-ONLY    no key / an unknown key / the public tracking token as a key ⇒ 404; premise: the order's own guest key ⇒ 200
//   P2-EXPIRED       a guest key past exp (placement + 24 h) ⇒ 404
//   P2-TERMINAL      a delivered order ⇒ 404 for both, and its keys are revoked (revokeGuestKeys)
//   P2-CLAIMED       a guest key on an order a member has claimed (customer_uid set) ⇒ 404
//   V7-PHONE         out for delivery + the current delivery task owner consented ⇒ driver { phone, name, epoch (the tracker's mx.epoch) };
//                    no consent ⇒ no driver; an unassigned / terminal order ⇒ no driver
//   P3-NOSTORE / P3-NOLOG  Cache-Control no-store; no log line carries the PIN, the phone, the key, the order id or a uid
// Run: node order-private.test.js
process.env.MAKE_SECRET = process.env.MAKE_SECRET || 'test-make-secret-order-private';
const assert = require('assert');
const { makeHonestDb } = require('./_honest-rtdb-model');
const DP = require('./delivery-pin');
const OP = require('./order-private');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const LOGS = []; const quiet = async (fn) => { const o = { log: console.log, warn: console.warn, error: console.error }; for (const k of Object.keys(o)) console[k] = (...a) => LOGS.push(a.map(String).join(' ')); try { return await fn(); } finally { Object.assign(console, o); } };
const NOW = 1_800_000_000_000; const H = 3600e3;
const TOK = { t_mem: { uid: 'u_mem_000001', customer: true }, t_other: { uid: 'u_other_00001', customer: true } };
const verifyIdToken = async (t) => { if (!TOK[t]) throw new Error('bad'); return TOK[t]; };
const call = (db, { tok, key, oid = 'o9', now = NOW } = {}) => quiet(() => new Promise((resolve) => {
  const H2 = { ...(tok ? { 'x-firebase-id-token': tok } : {}), ...(key ? { 'x-capp-order-key': key } : {}) };
  const req = { method: 'GET', query: { order_id: oid }, body: {}, get: (k) => H2[k.toLowerCase()] };
  const res = { headers: {}, set(k, v) { this.headers[k.toLowerCase()] = v; return this; }, status(c) { this.c = c; return this; }, json(b) { resolve({ status: this.c, body: b, headers: this.headers }); } };
  OP.makeOrderPrivate({ verifyIdToken, getDatabase: () => db, now: () => now }).getOrderPrivate(req, res);
}));
const base = (order = {}, extra = {}) => ({ orders: { o9: { restaurant_id: 'x_pizza', status: 'preparing', order_type: 'delivery', created_at: NOW - H, tracking_token: 'tt_public_1', ...order } },
  order_tracking: { tt_public_1: { mx: { epoch: 4, mode: 'live' } } }, ...extra });
async function memberWorld(order = {}, extra = {}) { const db = makeHonestDb(base({ customer_uid: 'u_mem_000001', ...order }, extra)); const rec = await DP.issuePinIfAbsent(db, 'o9', { owner_uid: 'u_mem_000001', now: NOW - H }); return { db, rec }; }
async function guestWorld(order = {}, extra = {}) {
  const db = makeHonestDb(base({ customer_uid: null, guest_verified: { phone_hash: 'ph_g' }, ...order }, extra));
  const rec = await DP.issuePinIfAbsent(db, 'o9', { now: NOW - H }); const key = await OP.mintGuestKey(db, { orderId: 'o9', phoneHash: 'ph_g', placedAt: NOW - H }); return { db, rec, key };
}

(async () => {
  await cell('P1-MEMBER: the order\'s member reads its PIN; another member ⇒ 404', async (L) => {
    const { db, rec } = await memberWorld();
    const a = await call(db, { tok: 't_mem' }); const b = await call(db, { tok: 't_other' });
    assert.deepStrictEqual([a.status, a.body.pin, b.status], [200, rec.pin, 404], `🔴 ${L}: ${JSON.stringify([a, b])}`);
  });
  await cell('P2-TOKEN-ONLY: no key / unknown key / the tracking token ⇒ 404; the order\'s own key ⇒ 200', async (L) => {
    const { db, rec, key } = await guestWorld();
    const r = [await call(db, {}), await call(db, { key: 'k'.repeat(64) }), await call(db, { key: 'tt_public_1' }), await call(db, { key })];
    assert.deepStrictEqual(r.map((x) => x.status), [404, 404, 404, 200], `🔴 ${L}: ${JSON.stringify(r.map((x) => x.status))}`);
    assert.strictEqual(r[3].body.pin, rec.pin, `${L}: premise, the key reads the PIN`);
  });
  await cell('P2-EXPIRED: a guest key past placement + 24 h ⇒ 404', async (L) => {
    const { db, key } = await guestWorld();
    assert.strictEqual((await call(db, { key, now: NOW - H + 24 * H + 1 })).status, 404, `🔴 ${L}`);
  });
  await cell('P2-TERMINAL: a delivered order ⇒ 404 for both; revokeGuestKeys removes its keys', async (L) => {
    const { db, key } = await guestWorld({ status: 'delivered' });
    assert.strictEqual((await call(db, { key })).status, 404, `🔴 ${L}: guest`);
    const m = await memberWorld({ status: 'delivered' }); assert.strictEqual((await call(m.db, { tok: 't_mem' })).status, 404, `🔴 ${L}: member`);
    await OP.revokeGuestKeys(db, 'o9');
    assert.strictEqual((await db.ref('order_guest_keys').once('value')).val(), null, `🔴 ${L}: keys revoked`);
  });
  await cell('P2-CLAIMED: a guest key on a claimed order ⇒ 404', async (L) => {
    const { db, key } = await guestWorld(); await db.ref('orders/o9/customer_uid').set('u_mem_000001');
    assert.strictEqual((await call(db, { key })).status, 404, `🔴 ${L}`);
  });
  // V-7 (#436 P1-4 / P2-6): the phone via THE contact resolver (the approved onboarding profile, else the legacy drivers/{uid} record),
  // only when the tracker agrees on the owner and the assignment holds through the reads
  const { tagOf } = require('./tracking/tag'); const OPS = require('./lib/driver-admin-ops');
  class HE extends Error { constructor(c, m) { super(m); this.code = c; } }
  const onboard = async (db, uid, phone) => {   // the REAL writers: submitDriverProfile → approveDriver (auth stubbed)
    await db.ref(`driver_accounts/${uid}`).set({ enabled: false, onboarding_state: 'pending', version: 0, phone: '+504INVITE00', name: 'Invite Name' });
    const deps = { db, HttpsError: HE, now: 5, auth: { getUser: async () => ({ disabled: false }), updateUser: async () => ({}) } };
    await OPS.submitDriverProfile({ uid, name: 'Carlos P', phone, vehicle: 'moto', plate: 'P1' }, deps);
    await OPS.approveDriver({ uid, actorUid: 'adm' }, deps);
  };
  const tracked = (uid, epoch = 4) => ({ order_tracking: { tt_public_1: { mx: { epoch, mode: 'live', owner_tag: tagOf(process.env.MAKE_SECRET, uid) } } } });
  const task = (uid) => ({ tasks: { o9_delivery: { assigned_driver_id: uid, status: 'in_progress', assigned_at: 100 } } });
  await cell('V7-PHONE: an ONBOARDED consenting owner ⇒ { profile phone, profile name, epoch }; the invitation\'s phone is never used', async (L) => {
    const { db } = await memberWorld({ status: 'out_for_delivery' }, { ...task('drv_a'), ...tracked('drv_a'), drivers: { drv_a: { name: 'Carlos', contact_consent: true } } });
    await onboard(db, 'drv_a', '+50499991234');
    const r = await call(db, { tok: 't_mem' });
    assert.deepStrictEqual(r.body.driver, { phone: '+50499991234', name: 'Carlos P', epoch: 4 }, `🔴 ${L}: ${JSON.stringify(r.body)}`);
  });
  await cell('V7-LEGACY: a grandfathered driver (no profile) ⇒ the legacy drivers/{uid} phone', async (L) => {
    const acct = require('./driver-accounts-backfill.lib').accountRecord({}, 1);
    const { db } = await memberWorld({ status: 'out_for_delivery' }, { ...task('drv_g'), ...tracked('drv_g'), driver_accounts: { drv_g: acct }, drivers: { drv_g: { name: 'Gus', phone: '+50488887777', contact_consent: true } } });
    assert.deepStrictEqual((await call(db, { tok: 't_mem' })).body.driver, { phone: '+50488887777', name: 'Gus', epoch: 4 }, `🔴 ${L}`);
  });
  // V-7 E.164 (advisor 2026-11-30): the phone leaves in E.164 by the server's ONE phone parser (phone/intl.js), QUALIFIED input only — or not at all
  const legacyWorld = async (phone) => (await memberWorld({ status: 'out_for_delivery' }, { ...task('drv_g'), ...tracked('drv_g'), drivers: { drv_g: { name: 'Gus', phone, contact_consent: true } } })).db;
  await cell('V7-E164-TYPED: a number typed WITH its country code («+» or «00», with spaces / hyphens / dots / parentheses) ⇒ E.164', async (L) => {
    for (const [typed, want] of [['+504 9999-1234', '+50499991234'], ['00504 8888 7777', '+50488887777'], ['+504.8888.7777', '+50488887777'], ['+1 (504) 555-1234', '+15045551234'], ['+52 55 1234 5678', '+525512345678'], ['  +34 612 345 678 ', '+34612345678']]) {
      assert.deepStrictEqual((await call(await legacyWorld(typed), { tok: 't_mem' })).body.driver, { phone: want, name: 'Gus', epoch: 4 }, `🔴 ${L}: «${typed}»`);
    }
  });
  await cell('V7-E164-AMBIGUOUS: no «+» / «00» (even with the country digits), an unsupported country, a wrong length or stray characters ⇒ NO driver contact (never a guess)', async (L) => {
    for (const typed of ['9999-1234', '99991234', '504 8888 7777', '50488887777', '(504) 8888-7777', '(+504) 8888-7777', '5045551234', '+504 9999', '+504 9999 12345', '+44 20 7946 0958',
      '9999-1234 ext 2', '+504 9999-12a4', '50+499991234', '++50499991234', 'llamar a Central', '+504 9999-1234 (trabajo)', 'cel +50499991234', '+504 9999-1234 x']) {
      assert.strictEqual((await call(await legacyWorld(typed), { tok: 't_mem' })).body.driver, undefined, `🔴 ${L}: «${typed}»`);
    }
  });
  await cell('V7-E164-PROFILE: a profile phone that cannot be normalized ⇒ no contact — the legacy record is NOT used in its place', async (L) => {
    const { db } = await memberWorld({ status: 'out_for_delivery' }, { ...task('drv_a'), ...tracked('drv_a'), drivers: { drv_a: { name: 'Carlos', phone: '+50488887777', contact_consent: true } } });
    await onboard(db, 'drv_a', '9999-1234');
    assert.strictEqual((await call(db, { tok: 't_mem' })).body.driver, undefined, `🔴 ${L}`);
  });
  await cell('V7-E164-ONE-PARSER: toE164 is phone/intl.js parseSubmitted on qualified input and null on everything else, for every supported country', async (L) => {
    const INTL = require('./phone/intl'); const { toE164 } = require('./phone/e164');
    for (const c of INTL.SUPPORTED) {
      const nat = '9'.repeat(c.len);
      for (const q of [`+${c.cc}${nat}`, `00${c.cc}${nat}`, `+${c.cc} ${nat.slice(0, 4)}-${nat.slice(4)}`]) assert.deepStrictEqual([toE164(q), INTL.parseSubmitted(q).canonical], [`+${c.cc}${nat}`, `+${c.cc}${nat}`], `🔴 ${L}: «${q}»`);
      for (const bare of [nat, c.cc + nat, `(${c.cc}) ${nat}`]) assert.strictEqual(toE164(bare), null, `🔴 ${L}: bare «${bare}» is never given a country`);
    }
    assert.ok(INTL.parseSubmitted('99991234') && toE164('99991234') === null, `🔴 ${L}: non-vacuity — the parser's bare-8 ⇒ +504 rule exists and is NOT applied to a driver's phone`);
    for (const x of [null, undefined, 50499991234, '', '   ', {}, ['+50499991234']]) assert.strictEqual(toE164(x), null, `🔴 ${L}: ${JSON.stringify(x)}`);
  });
  await cell('V7-NOCONSENT / unassigned ⇒ no driver', async (L) => {
    const a = (await memberWorld({ status: 'out_for_delivery' }, { ...task('drv_a'), ...tracked('drv_a'), drivers: { drv_a: { name: 'C', phone: '+50477776666' } } })).db;
    const b = (await memberWorld({ status: 'out_for_delivery' }, { ...tracked('drv_a'), drivers: { drv_a: { name: 'C', phone: '+50477776666', contact_consent: true } } })).db;
    assert.deepStrictEqual([(await call(a, { tok: 't_mem' })).body.driver, (await call(b, { tok: 't_mem' })).body.driver], [undefined, undefined], `🔴 ${L}`);
  });
  await cell('V7-TRACKER-MISMATCH: the tracker names another owner (B) while the task still says A ⇒ no phone', async (L) => {
    const { db } = await memberWorld({ status: 'out_for_delivery' }, { ...task('drv_a'), ...tracked('drv_b', 5), drivers: { drv_a: { name: 'A', phone: '+50477776666', contact_consent: true } } });
    assert.strictEqual((await call(db, { tok: 't_mem' })).body.driver, undefined, `🔴 ${L}`);
  });
  await cell('V7-REASSIGN-RACE: A → B between the reads ⇒ no phone (never A\'s phone with B\'s epoch)', async (L) => {
    let flipped = false;
    const db = makeHonestDb(base({ customer_uid: 'u_mem_000001', status: 'out_for_delivery' }, { ...task('drv_a'), ...tracked('drv_a'), drivers: { drv_a: { name: 'A', phone: '+50477776666', contact_consent: true } } }),
      { beforeRead: async (p, api) => { if (!flipped && p === 'order_tracking/tt_public_1/mx') { flipped = true; await api.ref('tasks/o9_delivery/assigned_driver_id').set('drv_b'); await api.ref('order_tracking/tt_public_1/mx/epoch').set(5); } } });
    await DP.issuePinIfAbsent(db, 'o9', { owner_uid: 'u_mem_000001', now: NOW - H, checkOrder: false });
    const r = await call(db, { tok: 't_mem' });
    assert.ok(flipped && r.body.driver === undefined, `🔴 ${L}: ${JSON.stringify(r.body)}`);
  });
  await cell('P3-NOSTORE / P3-NOLOG: no-store; no log line carries the PIN, the phone, the key, the order id or a uid', async (L) => {
    const { db, key, rec } = await guestWorld(); const r = await call(db, { key }); await call(db, { key: 'zz' });
    assert.strictEqual(r.headers['cache-control'], 'no-store', `🔴 ${L}: no-store`);
    assert.deepStrictEqual(LOGS.filter((l) => [rec.pin, key, 'o9', 'u_mem_000001', 'drv_a', '+50499991234', '+50488887777', '+50477776666'].some((x) => l.includes(x))), [], `🔴 ${L}: ${JSON.stringify(LOGS)}`);
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`order-private: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
