'use strict';
// PLAN-capp-S1-admission r4 §2.2 / §3 cells 4 + 15 — THE identity-eligibility step through the REAL exports on the emulator:
//   E-S1-4   the SAME decoded credentials through exports.sdkPayStatus (the status read) and exports.placeSdkOrder (the card handler's
//            SDK branch: B1 authorize, then customer_uid through member-auth.cappEligibleUid, then intake.admit), under a restriction
//            to the listed uids: «admitted» on one ⇔ «admitted» on the other, for every decoded state.
//   E-S1-15  the extraction leaves the LIVE card handler's attribution unchanged (rule 27): the hosted (forms) path and the SDK (app)
//            path resolve the same customer_uid per decoded state as main e6ba1065e's inline lines — the table below is main's
//            behaviour (cappMemberUid's non-app passthrough keeps a pending-deletion uid on a form; the 1500 ms deadline ⇒ guest).
// Stubbed: WhatsApp, the hosted checkout create, the ID-token verifier (decoded states by token), the PSP (the contract fake).
// Run: npm run test:s1-eligibility
require('./_emulator-required')('database', 'firestore');

const assert = require('assert');
const http = require('http');
const express = require('express');
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
process.env.MAKE_SECRET = process.env.MAKE_SECRET || 's1-elig-secret';
process.env.OTP_SALT = process.env.OTP_SALT || 'test-salt-s1-eligibility-0123456789abcdef012';
const stub = (rel, exportsOf) => { const p = require.resolve(rel); const real = require(rel); require.cache[p] = { id: p, filename: p, loaded: true, children: [], paths: [], exports: exportsOf(real) }; };
stub('../whatsapp', (r) => ({ ...r, isEnabledForRestaurant: async () => false, sendMessage: async () => ({ ok: true }) }));
stub('../pixelpay-hosted', (r) => ({ ...r, createHostedCharge: async (q) => ({ ok: true, url: `https://pay.test/${q.pixelpayOrderId}` }) }));
// the decoded state each token stands for (exactly what verifyIdToken hands back)
const OP = 'uid_s1_op', TOMB = 'uid_s1_tomb', PEND = 'uid_s1_pend';
const DECODED = {
  idt_cust: { uid: OP, customer: true },
  idt_noncust: { uid: OP },
  idt_tomb: { uid: TOMB, customer: true },
  idt_pend: { uid: PEND, customer: true },
};
stub('firebase-admin/auth', (r) => ({ ...r, getAuth: () => ({ verifyIdToken: async (t) => {
  if (Object.prototype.hasOwnProperty.call(DECODED, t)) return { ...DECODED[t] };
  if (t === 'idt_hang') return new Promise(() => {});
  throw new Error('bad token');
} }) }));
const { makeAdapter } = require('../payments/sdk/psp-adapter');
const { makeFakePsp } = require('../payments/sdk/fake-adapter');
const FAKE = makeFakePsp({});
stub('../payments/sdk/deps', (r) => ({ ...r, productionDeps: (db) => ({ ...r.productionDeps(db), psp: makeAdapter(FAKE.impl), ppNamespace: 'sandbox' }) }));

const app = require('../index.js');
const admin = require('firebase-admin');
const rtdb = admin.database();
const fs = admin.firestore();
const { publishVersion } = require('../catalog/catalog-publish');
const { buildPublishCandidate } = require('../tools/publish-version');
const { makeRtdbMirror } = require('../catalog/mirror-rtdb');
const PC = require('../../customer-app/capp-pay-card.js');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('s1-eligibility: FAILED — exited without completing'); process.exitCode = 1; } });

function call(handler, { method = 'POST', body = null, headers = {}, query = '' } = {}) {
  return new Promise((resolve, reject) => {
    const w = express(); w.use(express.json()); w.use(handler);
    const s = http.createServer(w).listen(0, '127.0.0.1', () => {
      const payload = body ? JSON.stringify(body) : '';
      const rq = http.request({ host: '127.0.0.1', port: s.address().port, path: `/${query}`, method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), ...headers } }, (r) => {
        let t = ''; r.setEncoding('utf8'); r.on('data', (c) => { t += c; });
        r.on('end', () => { let j = null; try { j = JSON.parse(t); } catch (_) {} s.close(() => resolve({ status: r.statusCode, json: j, text: t })); });
      });
      rq.on('error', (e) => s.close(() => reject(e)));
      rq.end(payload);
    });
  });
}
async function wipe() {
  const url = rtdb.ref().toString();
  assert.match(url, /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\//, `🔴 refusing to wipe: the RTDB handle resolves to ${url}`);
  assert.match(String(process.env.FIRESTORE_EMULATOR_HOST || ''), /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/, '🔴 refusing to wipe: Firestore is not the local emulator');
  for (const c of await fs.listCollections()) await fs.recursiveDelete(c);
  await rtdb.ref().remove();
}
const OPENH = { open: true, start: '00:00', end: '24:00' };
const HOURS = { sun: OPENH, mon: OPENH, tue: OPENH, wed: OPENH, thu: OPENH, fri: OPENH, sat: OPENH };
let PH = 0;
const orderBody = (extra = {}) => ({ restaurant_id: 'x_pizza', order_id: `s1el_${PH += 1}_${Date.now()}`, customer_name: 'Ana Pérez', customer_phone: `9966${String(PH).padStart(4, '0')}`,
  customer_email: 'ana.perez@gmail.com', items_text: '1x Margherita', order_type: 'pickup', payment_method: 'online', items: [{ name: 'Margherita', qty: 1, price: 0 }], ...extra });
const NEW_CARD = { kind: 'new', sdk_token: 'tok_emu', save: false, authentication_identifier: null, display: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2031 } };
let NSN = 0; const sdkId = () => `sdk_261205-${String(101500 + (NSN += 1)).padStart(6, '0')}-ABCDEFGH`;
let ATT = 0;
// the SDK body is the CLIENT's — the real capp-pay-card placeBody
const sdkBody = () => { const b = PC.placeBody(orderBody({ order_id: sdkId() }), NEW_CARD, `att_s1el_${String(ATT += 1).padStart(12, '0')}`, { guest: false }, null); assert.ok(b, 'premise — the client builds the SDK body'); return b; };
const fresh = async () => { await rtdb.ref('rate_limits').remove(); await rtdb.ref('recent_order_content').remove(); };
const val = async (p) => (await rtdb.ref(p).once('value')).val();
const TOKENS = ['idt_cust', 'idt_noncust', 'idt_tomb', 'idt_pend', 'idt_bad', 'idt_hang'];

(async () => {
  await wipe();
  await fs.collection('restaurants').doc('x_pizza').set({ name: 'x_pizza', pricing_key_mode: 'name', active: true, schema_version: 2 });
  const seed = buildPublishCandidate('x_pizza', { activeVersionId: null }, { source_sha: 's1-eligibility-seed' });
  await publishVersion(fs, 'x_pizza', seed.input, { expected: { activeVersionId: null }, mirror: makeRtdbMirror(rtdb) });
  await rtdb.ref('restaurants/x_pizza/identity').set({ name: 'x_pizza', phone: '+504', active: true, hub_lat: 14.1, hub_lng: -87.2, delivery_radius_km: 8, version: 1, hours: HOURS });
  // the account states, as their REAL writers leave them: the deletion tombstone, and the inactivity sweep's claim
  await rtdb.ref(`deleted_uids/${TOMB}`).set({ at: Date.now() });
  await rtdb.ref(`user_profiles/${PEND}`).set({ phone: '50499990001', created_at: 5, deleting_at: Date.now() });

  // ═══ E-S1-15: the live handler's attribution, per decoded state (main e6ba1065e's behaviour) ═══
  await rtdb.ref('platform_config/sdk_pay').set({ available: true, restaurants: { x_pizza: true } });
  const HOSTED_WANT = { idt_cust: OP, idt_noncust: null, idt_tomb: null, idt_pend: PEND, idt_bad: null, idt_hang: null };   // forms: non-app passthrough
  for (const t of TOKENS) {
    await fresh();
    const b = orderBody();
    const r = await call(app.chargeOnlineOrder, { body: b, headers: { Authorization: `Bearer ${process.env.MAKE_SECRET}`, 'x-firebase-id-token': t } });
    assert.strictEqual(r.status, 200, `premise — the hosted checkout exists for ${t} (${r.text.slice(0, 160)})`);
    assert.strictEqual(await val(`orders/${b.order_id}/customer_uid`), HOSTED_WANT[t], `S1-15: hosted attribution remains unchanged (${t})`);
  }
  ok('E-S1-15 hosted: the form attributes exactly as main (customer → uid; pending deletion kept outside the app; non-customer / tombstoned / bad / late → guest)');
  // the SDK (app) path, the same tokens: B1 refuses every non-member state before attribution; a member is attributed
  const SDK_WANT = { idt_cust: [200, OP], idt_noncust: [401, null], idt_tomb: [401, null], idt_pend: [401, null], idt_bad: [401, null], idt_hang: [503, null] };
  for (const t of TOKENS) {
    await fresh();
    const b = sdkBody();
    const r = await call(app.placeSdkOrder, { body: b, headers: { Authorization: `Bearer ${t}` } });
    assert.strictEqual(r.status, SDK_WANT[t][0], `S1-15: the SDK path's answer is unchanged (${t}: ${r.text.slice(0, 160)})`);
    assert.strictEqual(await val(`orders/${b.order_id}/customer_uid`), SDK_WANT[t][1], `S1-15: the SDK path's attribution is unchanged (${t})`);
  }
  ok('E-S1-15 app: the SDK placement attributes exactly as main (member → uid; every other state refused at B1)');

  // ═══ E-S1-4: status read ≡ placement, for the same decoded credentials, under a restriction ═══
  await rtdb.ref('platform_config/sdk_pay').set({ available: true, retry_after_s: 120, restaurants: { x_pizza: true }, admit_mode: 'restricted', admit_uids: [OP, TOMB, PEND] });
  const ELIGIBLE = { idt_cust: true, idt_noncust: false, idt_tomb: false, idt_pend: false, idt_bad: false, idt_hang: false };
  for (const t of TOKENS) {
    await fresh();
    const st = await call(app.sdkPayStatus, { method: 'GET', headers: { Authorization: `Bearer ${t}` }, query: '?restaurant_id=x_pizza' });
    assert.strictEqual(st.status, 200, `premise — the status read answers (${t})`);
    assert.strictEqual(st.json.available, ELIGIBLE[t], `S1-4: a non-customer operator token is public (status, ${t})`);
    // C-9b r2 (Codex #748 P2): the body says `auth: 'member'` only for a VERIFIED eligible member — a rejected (idt_bad), late (idt_hang),
    // non-customer, tombstoned or pending token is answered public, unconfirmed; never the uid
    assert.strictEqual(st.json.auth, ELIGIBLE[t] ? 'member' : undefined, `C9-21 (emulator): only a verified member is confirmed (${t})`);
    assert.ok(!JSON.stringify(st.json).includes(OP), `C9-21 (emulator): the uid never goes out (${t})`);
    const b = sdkBody();
    const p = await call(app.placeSdkOrder, { body: b, headers: { Authorization: `Bearer ${t}` } });
    const admitted = p.status === 200 && !(p.json && p.json.outcome === 'unavailable');
    assert.strictEqual(admitted, st.json.available, `S1-4: status and placement decide together (${t}: status ${st.json.available}, placement ${p.status} ${p.text.slice(0, 120)})`);
  }
  // a guest (no credential at the status read) is public under the restriction; the operator alone is admitted
  const g = await call(app.sdkPayStatus, { method: 'GET', query: '?restaurant_id=x_pizza' });
  assert.deepStrictEqual([g.status, g.json.available, g.json.admission], [200, false, 'operator_only'], 'S1-4: a guest is public under the restriction');
  assert.strictEqual(g.json.auth, undefined, 'C9-21 (emulator): a guest is never confirmed');
  ok('E-S1-4: the status read and the placement agree for every decoded state; a non-customer operator token is public on both');

  FINISHED = true;
  console.log(`\ns1-eligibility: ${n} passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exitCode = 1; process.exit(1); });
