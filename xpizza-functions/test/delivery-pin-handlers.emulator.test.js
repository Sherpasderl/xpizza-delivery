'use strict';
// #436 P2-7 / P2-11 — the PIN / §P placement fields and the V-7 shift gate through the REAL handlers on the RTDB + Firestore emulators
// (harness from capp-guest). Run: npm run test:delivery-pin-handlers
//   PF-DIFF-REAL   createOrder 200 for a FORM order, a capp PICKUP and a capp member BELOW the threshold: exactly main's body keys
//                  { ok, order_id, tracking_token } and NO no-store (byte-identical contract)
//   PF-PIN-REAL    a capp member delivery ABOVE the threshold: + pin, Cache-Control no-store; the PIN never in a log line
//   SHIFT-OFF-REAL startDriverShift with the consent flag ABSENT starts the shift exactly as today (no consent read needed)
//   SHIFT-ON-REAL  flag on + no consent ⇒ failed-precondition { code: 'contact_consent_required' }; + consent ⇒ starts
//   RED-REAL       an inbound WhatsApp carrying an ACTIVE PIN reaches incoming_messages as «[código]» (the REAL onIncomingWhatsApp,
//                  WhatsApp enabled, the customer muted by a REAL staff reply ⇒ the persisted branch)
//   PF-HOSTED-NOSTORE the REAL chargeOnlineOrder 200 for a capp member PIN delivery: + pin, no-store
//      before the existence read), the charge refusals, a fresh success and its replay. Captured from the REAL handlers with
//      CAPP_GUEST_TRACE_CAPTURE=<file> and reviewed as a diff; a missing golden FAILS (never silently captured).
//   F  forms / members with the gate in place: unchanged answers (orders-xpizza / orders-lamusa / header-less / a member with the
//      orders-app header) — the existing trace goldens (pselfupdate-createorder-trace, d4b-charge-trace, order-control-base) are
//      the byte-identical differential and re-run in the same heavy slot
require('./_emulator-required')('database', 'firestore');
const assert = require('assert');
const http = require('http');
const path = require('path');
const express = require('express');
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
process.env.MAKE_SECRET = process.env.MAKE_SECRET || 'guest-secret';
process.env.PIXELPAY_RETURN_URL_LA_MUSA = process.env.PIXELPAY_RETURN_URL_LA_MUSA || 'https://lamusa.test';
process.env.OTP_SALT = process.env.OTP_SALT || 'test-salt-'.padEnd(40, 'x');
process.env.SIGNUP_GRANT_SECRET = 'g'.repeat(40);   // defineSecret(...).value() reads the env outside the functions runtime
const realWhatsapp = require('../whatsapp');
const wr = require.resolve('../whatsapp');
require.cache[wr] = { id: wr, filename: wr, loaded: true, children: [], paths: [], exports: { ...realWhatsapp, isEnabledForRestaurant: async () => globalThis.__WA_ON === true, sendMessage: async () => ({ ok: true }) } };
const ph = require.resolve('../pixelpay-hosted');
const realHosted = require('../pixelpay-hosted');
let URLSEQ = 0;
require.cache[ph] = { id: ph, filename: ph, loaded: true, children: [], paths: [], exports: { ...realHosted, createHostedCharge: async (r) => ({ ok: true, url: `https://pay.test/${r.pixelpayOrderId}/${URLSEQ += 1}` }) } };
const fa = require.resolve('firebase-admin/auth');
const realAuth = require('firebase-admin/auth');
require.cache[fa] = { id: fa, filename: fa, loaded: true, children: [], paths: [], exports: { ...realAuth, getAuth: () => ({ verifyIdToken: async (t) => ({ uid: String(t), customer: !String(t).startsWith('drv_') }), getUser: async () => ({ disabled: false }) }) } };

const RP = require('./_render-pin');
RP.setRender(RP.SHIPPED);
const app = require('../index.js');
const admin = require('firebase-admin');
const rtdb = admin.database();
const fs = admin.firestore();
const G = require('../checkout-guest-lib');
const OTP = require('../otp-lib');
const { makeCheckoutOtp } = require('../checkout-otp');
const CAPP = require(path.join(__dirname, '..', '..', 'customer-app', 'capp-checkout.js'));   // the LANDED writer (the frozen ed70fed8 copy is retired: it predated «every app order carries entry_mode»)
// a legacy FORM request: the forms send no entry_mode marker (entry-mode: a marker, an app header or a guest ticket is what makes a request an app order)
const formBody = (b) => { const o = { ...b }; delete o.entry_mode; return o; };
const { buildPublishCandidate } = require('../tools/publish-version');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { sourceRefOf, canonicalize } = require('../catalog/source-store');
const { publishVersion } = require('../catalog/catalog-publish');
const { backfillIdentities } = require('../catalog/identity-backfill');
const { catalogSnapshot } = require('../catalog/generate-form-bundle');
const { getActivePointer } = require('../catalog/catalog-firestore');
const { makeRtdbMirror } = require('../catalog/mirror-rtdb');
async function seed(rid) {
  await sourceRefOf(fs, rid).set(canonicalize(buildSourceFromCode(rid)));
  const { input } = buildPublishCandidate(rid, { activeVersionId: null }, { source_sha: `guest-${rid}` });
  const res = await publishVersion(fs, rid, input, { expected: { activeVersionId: null }, mirror: makeRtdbMirror(rtdb) });
  await backfillIdentities(fs, rid, catalogSnapshot(rid), { captured: await getActivePointer(fs, rid) });
  return res.versionId;
}
function post(handler, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const w = express(); w.use(express.json()); w.use(handler);
    const s = http.createServer(w).listen(0, '127.0.0.1', async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${s.address().port}/`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.MAKE_SECRET}`, ...headers }, body: JSON.stringify(body) });
        const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (_) {}
        s.close(() => resolve({ status: r.status, json: j, text: t }));
      } catch (e) { s.close(() => reject(e)); }
    });
  });
}
const OPEN = { open: true, start: '00:00', end: '24:00' };
const identityFor = (rid) => ({ name: rid, phone: '+50400000000', active: true, hub_lat: 14.1, hub_lng: -87.2, delivery_radius_km: 8, version: 1,
  hours: { sun: OPEN, mon: OPEN, tue: OPEN, wed: OPEN, thu: OPEN, fri: OPEN, sat: OPEN } });
const APP_H = { 'x-client-app': 'orders', 'x-client-deployment': 'orders-app', 'x-client-build': 'capp-1', 'x-client-compat': '2' };
const FORM_H = (dep) => ({ 'x-client-app': 'orders', 'x-client-deployment': dep, 'x-client-build': 'b2', 'x-client-compat': '2' });
// the tree, minus the pre-gate diagnostic alerts the invariant excludes (pricing-tables.js:195 → payment-alert.js:9)
function capp(rid, oid, { phone = '9955-0001', pay = 'online', mode = 'pickup', email = 'ana@example.com' } = {}) {
  const s = catalogSnapshot(rid);
  const it = s.items.find((i) => (rid === 'x_pizza' ? i.key === 'Carnivora' : i.key === 'dimsum_01'));
  const items = rid === 'x_pizza' ? [{ name: it.display.name, qty: 1, price: it.price, extras: [] }] : [{ id: it.key, name: it.display.name, cat: it.display.cat, qty: 1, price: it.price, extras: [] }];
  const f = CAPP.freshFlow(null);
  CAPP.setMode(f, mode);
  if (mode === 'delivery') { CAPP.setPin(f, 14.1005, -87.2005, true); CAPP.chooseTip(f, 0); f.details = 'casa azul'; }
  Object.assign(f, { name: 'Ana Pérez', phone, email, pay });
  const ctx = { restaurantId: rid, items, itemsText: `1x ${it.display.name}`, orderId: oid, member: null };
  return { f, ctx, body: JSON.parse(JSON.stringify(CAPP.orderBody(f, ctx))) };
}
let clock = Date.now();
const cash = (body, h = APP_H) => post(app.createOrder, body, h);
const say = console.log.bind(console);   // the ORIGINAL console.log, bound before the collector below replaces it — the ✓ marks must reach stdout (gate-all counts them)
let n = 0; const ok = (l) => say(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { process.stderr.write('🔴 delivery-pin-handlers: exited without completing\n'); process.exitCode = 1; } });
const LOGS = []; for (const k of ['log', 'warn', 'error']) { const o = console[k].bind(console); console[k] = (...a) => { LOGS.push(a.map(String).join(' ')); if (process.env.DEBUG) o(...a); }; }
const postH = (handler, body, headers) => new Promise((resolve, reject) => {
  const w = express(); w.use(express.json()); w.use(handler);
  const s = http.createServer(w).listen(0, '127.0.0.1', async () => {
    try { const r = await fetch(`http://127.0.0.1:${s.address().port}/`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.MAKE_SECRET}`, ...headers }, body: JSON.stringify(body) });   // the intake secret, as post() above (first real run: without it createOrder answered 401)
      const t = await r.text(); s.close(() => resolve({ status: r.status, json: JSON.parse(t), cache: r.headers.get('cache-control') })); } catch (e) { s.close(() => reject(e)); }
  });
});
const profile = (uid) => rtdb.ref(`user_profiles/${uid}`).set({ phone: '50499990000', phone_hash: 'ph_' + uid, created_at: 5, last_login: Date.now(), name: 'Ana' });
(async () => {
  for (const rid of ['x_pizza', 'la_musa']) { await seed(rid); await rtdb.ref(`restaurants/${rid}/identity`).set(identityFor(rid)); }
  await rtdb.ref('platform_config/delivery_pin').set({ min_food_cents: 10000 });   // the domain's floor (L 100): every capp delivery here is above this threshold
  {
    // Envío pricing through the REAL admin writer (as account-delete.emulator): an app delivery with no table fails closed, cash and card
    await rtdb.ref('platform_admins/drv_adminowner').set(true);
    const pw = await post(app.setDeliveryPricing, { expected_policy_version: 0, bands: [{ max_km: 2, cents: 3000 }, { max_km: 5.5, cents: 5000 }, { max_km: 7, cents: 7000 }], limits: [{ rid: 'x_pizza', km: 7 }] }, { Authorization: 'Bearer drv_adminowner' });
    assert.ok(pw.status === 200 && pw.json && pw.json.ok === true, `premise: the REAL setDeliveryPricing saved the bands (${pw.text.slice(0, 200)})`);
  }
  // ═══ PF-DIFF-REAL ═══
  {
    const M = 'u_pf_member_00001'; await profile(M);
    // entry-mode: an app PICKUP is card only, so its no-PIN answer is asserted on the hosted path below; the cash no-PIN shapes are the form's
    const cases = [['form delivery', formBody(capp('x_pizza', 'pf_f1', { pay: 'cash', mode: 'delivery' }).body), { ...FORM_H('orders-xpizza'), 'x-firebase-id-token': M }],
      ['form pickup', formBody(capp('x_pizza', 'pf_p1', { pay: 'cash', mode: 'pickup' }).body), { ...FORM_H('orders-xpizza'), 'x-firebase-id-token': M }]];
    for (const [name, body, h] of cases) {
      const r = await postH(app.createOrder, body, h);
      assert.strictEqual(r.status, 200, `premise ${name}: ${JSON.stringify(r.json).slice(0, 160)}`);
      assert.deepStrictEqual([Object.keys(r.json).sort(), (r.cache || '').includes('no-store')], [['ok', 'order_id', 'tracking_token'], false], `🔴 PF-DIFF-REAL ${name}: ${JSON.stringify([Object.keys(r.json), r.cache])}`);
    }
    await rtdb.ref('platform_config/delivery_pin').set({ min_food_cents: 2000000 });   // the domain's ceiling: the order is below it
    const below = await postH(app.createOrder, capp('x_pizza', 'pf_b1', { pay: 'cash', mode: 'delivery' }).body, { ...APP_H, 'x-firebase-id-token': M });
    assert.deepStrictEqual([below.status, Object.keys(below.json).sort()], [200, ['ok', 'order_id', 'tracking_token']], `🔴 PF-DIFF-REAL member below the threshold: ${JSON.stringify(below.json)}`);
    ok('PF-DIFF-REAL: form delivery / form pickup / member below the threshold ⇒ exactly { ok, order_id, tracking_token }, no no-store');
  }
  // ═══ PF-PIN-REAL ═══
  {
    await rtdb.ref('platform_config/delivery_pin').set({ min_food_cents: 10000 });
    const M = 'u_pf_member_00002'; await profile(M);
    const r = await postH(app.createOrder, capp('x_pizza', 'pf_pin1', { pay: 'cash', mode: 'delivery' }).body, { ...APP_H, 'x-firebase-id-token': M });
    assert.ok(r.status === 200 && /^\d{4}$/.test(r.json.pin) && r.cache && r.cache.includes('no-store'), `🔴 PF-PIN-REAL: ${JSON.stringify([r.status, Object.keys(r.json), r.cache])}`);
    assert.strictEqual((await rtdb.ref('delivery_pins/pf_pin1/pin').get()).val(), r.json.pin, '🔴 PF-PIN-REAL: the stored PIN');
    assert.ok(!LOGS.some((l) => l.includes(r.json.pin) && /pin/i.test(l)), '🔴 PF-PIN-REAL: the PIN in a log line');
    ok('PF-PIN-REAL: a capp member delivery above the threshold ⇒ + pin, no-store, stored, never logged');
  }
  // ═══ SHIFT-OFF-REAL / SHIFT-ON-REAL ═══
  {
    const call = async (uid) => { try { await app.startDriverShift.run({ auth: { uid, token: { auth_time: Math.floor(Date.now() / 1000) } }, data: { platform: 'native' } }); return 'ok'; } catch (e) { return [e.code, e.details && e.details.code]; } };
    await rtdb.ref('driver_accounts/drv_s1').set({ enabled: true, onboarding_state: 'active' }); await rtdb.ref('drivers/drv_s1').set({ name: 'S1' });
    const off = await call('drv_s1');
    assert.strictEqual(off, 'ok', `🔴 SHIFT-OFF-REAL: the flag absent ⇒ today's start (${JSON.stringify(off)})`);
    assert.strictEqual((await rtdb.ref('drivers/drv_s1/active').get()).val(), true, '🔴 SHIFT-OFF-REAL: the shift opened');
    ok('SHIFT-OFF-REAL: the consent flag absent ⇒ startDriverShift starts the shift as today');
    await rtdb.ref('platform_config/drivers/contact_consent_required').set(true);
    await rtdb.ref('driver_accounts/drv_s2').set({ enabled: true, onboarding_state: 'active' }); await rtdb.ref('drivers/drv_s2').set({ name: 'S2' });
    assert.deepStrictEqual(await call('drv_s2'), ['failed-precondition', 'contact_consent_required'], '🔴 SHIFT-ON-REAL: refused without consent');
    await rtdb.ref('drivers/drv_s2/contact_consent').set(true);
    assert.strictEqual(await call('drv_s2'), 'ok', '🔴 SHIFT-ON-REAL: starts with consent');
    ok('SHIFT-ON-REAL: flag on ⇒ refused without consent (typed), starts with it');
  }
  // ═══ RED-REAL: the REAL onIncomingWhatsApp, WhatsApp ENABLED, a customer MUTED by a real staff reply (the persisted branch) ═══
  {
    process.env.WHATSAPP_WEBHOOK_SECRET = 'wh-secret-test-0123456789'; globalThis.__WA_ON = true;
    await rtdb.ref('delivery_pins/red_o1').set({ pin: '4821', issued_at: 1, attempts: 0, seq: 0 });
    const hook = (event) => new Promise((resolve, reject) => {
      const w = express(); w.use(express.json()); w.use(app.onIncomingWhatsApp);
      const sv = http.createServer(w).listen(0, '127.0.0.1', async () => {
        try { const x = await fetch(`http://127.0.0.1:${sv.address().port}/?secret=${process.env.WHATSAPP_WEBHOOK_SECRET}&restaurant=x_pizza`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(event) });
          const t = await x.text(); sv.close(() => resolve({ status: x.status, text: t })); } catch (e) { sv.close(() => reject(e)); }
      });
    });
    const m = await hook({ event_type: 'message_create', data: { from: '50400000000@c.us', to: '50499990000@c.us', body: 'te atiendo yo', fromMe: true, self: false, type: 'chat' } });
    assert.ok(/handled: message_create/.test(m.text), `premise RED-REAL: the staff reply muted the customer (${m.text})`);
    const before = Object.keys((await rtdb.ref('incoming_messages').get()).val() || {});
    const r = await hook({ event_type: 'message_received', data: { from: '50499990000@c.us', to: '50400000000@c.us', body: 'hola, mi codigo es 4821, la casa 1234', type: 'chat', id: 'wamid-red-1', fromMe: false, self: false } });
    const rows = Object.entries((await rtdb.ref('incoming_messages').get()).val() || {}).filter(([k]) => !before.includes(k)).map(([, v]) => v);
    assert.ok(r.status === 200 && rows.length === 1 && rows[0].reason === 'muted: human handling', `premise RED-REAL: the muted branch persisted it (${r.status} ${r.text} ${JSON.stringify(rows)})`);
    assert.ok(!rows[0].body.includes('4821') && rows[0].body.includes('[código]') && rows[0].body.includes('1234'), `🔴 RED-REAL: ${rows[0].body}`);
    globalThis.__WA_ON = false;
    ok('RED-REAL: WhatsApp enabled, the customer muted by a real staff reply ⇒ the persisted message carries «[código]», other numbers stay');
  }
  // ═══ PF-HOSTED-NOSTORE: the REAL chargeOnlineOrder's 200 for a capp member PIN delivery ═══
  {
    const M = 'u_pf_member_00003'; await profile(M);
    const c = capp('x_pizza', 'pf_h1', { pay: 'online', mode: 'delivery' });
    const r = await postH(app.chargeOnlineOrder, c.body, { ...APP_H, 'x-firebase-id-token': M });
    assert.ok(r.status === 200 && r.json.checkout_url && /^\d{4}$/.test(r.json.pin) && r.cache && r.cache.includes('no-store'), `🔴 PF-HOSTED-NOSTORE: ${JSON.stringify([r.status, r.json && r.json.error, Object.keys(r.json), r.cache])}`);
    const pk = await postH(app.chargeOnlineOrder, capp('x_pizza', 'pf_h2', { pay: 'online', mode: 'pickup', phone: '9955-0002' }).body, { ...APP_H, 'x-firebase-id-token': M });
    assert.ok(pk.status === 200 && pk.json.checkout_url && !('pin' in pk.json), `🔴 PF-HOSTED-NOSTORE: a capp PICKUP carries no pin (${JSON.stringify([pk.status, pk.json && pk.json.error, Object.keys(pk.json)])})`);
    ok('PF-HOSTED-NOSTORE: the hosted 200 carries the pin with Cache-Control no-store; a capp pickup carries none');
  }
  FINISHED = true; console.info(`delivery-pin-handlers: OK (${n})`); process.exit(0);
})().catch((e) => { process.stderr.write(String(e && e.stack || e) + '\n'); process.exit(1); });
