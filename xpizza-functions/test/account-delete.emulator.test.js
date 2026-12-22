'use strict';
// S-3 (PLAN-capp-C1-account-deletion r3 §4–§5) through the REAL handlers on the RTDB + Firestore emulators (harness from capp-guest):
//   E-409          a member order placed by the REAL createOrder (capp, cash) → POST deleteAccount 409; delivered → 200 deleted
//   E-CAPP-REQ     a requested member on the capp: createOrder refuses it as a guest (guest_cash_not_allowed), no order written
//   E-FORMS-REQ    the SAME requested member on a form deployment: attributed exactly as before (customer_uid = the uid; rule 27)
//   E-CAPP-LIVE    a live member on the capp: unchanged (200, customer_uid = the uid)
//   E-RECORD       capp-del-responses.json (C-1's fixture): every scenario's status + body from the REAL producers, sha256-pinned
// Run: npm run test:account-delete-emu      Record: S3_RECORD=1 npm run test:account-delete-emu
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
require.cache[wr] = { id: wr, filename: wr, loaded: true, children: [], paths: [], exports: { ...realWhatsapp, isEnabledForRestaurant: async () => false, sendMessage: async () => ({ ok: true }) } };
const ph = require.resolve('../pixelpay-hosted');
const realHosted = require('../pixelpay-hosted');
let URLSEQ = 0;
require.cache[ph] = { id: ph, filename: ph, loaded: true, children: [], paths: [], exports: { ...realHosted, createHostedCharge: async (r) => ({ ok: true, url: `https://pay.test/${r.pixelpayOrderId}/${URLSEQ += 1}` }) } };
const fa = require.resolve('firebase-admin/auth');
const realAuth = require('firebase-admin/auth');
require.cache[fa] = { id: fa, filename: fa, loaded: true, children: [], paths: [], exports: { ...realAuth, getAuth: () => ({ verifyIdToken: async (t) => { if (String(t).startsWith('bad')) throw new Error('bad'); return { uid: String(t), customer: !String(t).startsWith('nc_') }; }, revokeRefreshTokens: async () => {} }) } };

const RP = require('./_render-pin');
RP.setRender(RP.SHIPPED);
// the capp-timing seam: index.js's getDatabase hands out refs whose READS of a chosen path are delayed or fail (every write and every
// other path is the real emulator ref) — so the tombstone reads inside the hosted card handler's 1.5 s race can be slow / failing
const TIMING = { delayMs: 0, fail: false, match: null, late: [] };
const fdb = require.resolve('firebase-admin/database'); const realDbMod = require('firebase-admin/database');
const slowRef = (r, p) => new Proxy(r, { get: (t, k) => ((k === 'once' || k === 'get') && TIMING.match && TIMING.match.test(p)
  ? async (...a) => { if (TIMING.fail) throw Object.assign(new Error('unavailable'), { code: 'unavailable' }); await new Promise((res) => setTimeout(res, TIMING.delayMs)); const v = await t[k](...a); TIMING.late.push(p); return v; }
  : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) });
const wrapDb = (db) => new Proxy(db, { get: (t, k) => (k === 'ref' ? (p) => slowRef(t.ref(p), String(p || '')) : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) });
require.cache[fdb] = { id: fdb, filename: fdb, loaded: true, children: [], paths: [], exports: { ...realDbMod, getDatabase: (...a) => wrapDb(realDbMod.getDatabase(...a)) } };
const app = require('../index.js');
const admin = require('firebase-admin');
const rtdb = admin.database();
const fs = admin.firestore();
const G = require('../checkout-guest-lib');
const OTP = require('../otp-lib');
const { makeCheckoutOtp } = require('../checkout-otp');
const CAPP = require(path.join(__dirname, '..', '..', 'customer-app', 'capp-checkout.js'));   // the LANDED writer (fixture refresh, 5f 11-28)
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
const charge = (body, h = APP_H) => post(app.chargeOnlineOrder, body, h);
const cash = (body, h = APP_H) => post(app.createOrder, body, h);
const crypto = require('crypto');
const fsys = require('fs');
const AD = require('../account-delete');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { process.stderr.write('🔴 account-delete.emulator: exited without completing\n'); process.exitCode = 1; } });
function hit(handler, method, headers = {}, query = '') {
  return new Promise((resolve, reject) => {
    const w = express(); w.use(express.json()); w.use(handler);
    const s = http.createServer(w).listen(0, '127.0.0.1', async () => {
      try { const r = await fetch(`http://127.0.0.1:${s.address().port}/${query}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: method === 'GET' ? undefined : '{}' });
        const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (_) {} s.close(() => resolve({ status: r.status, body: j })); } catch (e) { s.close(() => reject(e)); }
    });
  });
}
const MEM = (uid) => ({ 'x-firebase-id-token': uid });
const profile = (uid, extra = {}) => rtdb.ref(`user_profiles/${uid}`).set({ phone: '50499990000', phone_hash: 'ph_' + uid, created_at: 5, last_login: Date.now(), name: 'Ana', ...extra });
const FIXTURE = path.join(__dirname, 'fixtures', 'capp-del-responses.json');

(async () => {
  for (const rid of ['x_pizza', 'la_musa']) { await seed(rid); await rtdb.ref(`restaurants/${rid}/identity`).set(identityFor(rid)); }
  // entry-mode r1 + the landed app writer: every app order carries the marker, and an app PICKUP is card only (owner 11-16) — so the member's
  // cash orders below are DELIVERIES, which need the Envío table (an app delivery with no table fails closed)
  {
    // Envío pricing through the REAL admin writer (as sdk-envlim): without it quoteOrder answers before the identity step (delivery-wire:139)
    await rtdb.ref('platform_admins/nc_adminowner').set(true);
    const pw = await post(app.setDeliveryPricing, { expected_policy_version: 0, bands: [{ max_km: 2, cents: 3000 }, { max_km: 5.5, cents: 5000 }, { max_km: 7, cents: 7000 }], limits: [{ rid: 'x_pizza', km: 7 }] }, { Authorization: 'Bearer nc_adminowner' });
    assert.ok(pw.status === 200 && pw.json && pw.json.ok === true, `premise: the REAL setDeliveryPricing saved the bands (${pw.text.slice(0, 200)})`);
  }
  // ═══ E-409: a REAL member order blocks; delivered, the deletion proceeds ═══
  {
    const U = 'u_s3_member_000001'; await profile(U);
    const c = capp('x_pizza', 's3_o1', { pay: 'cash', mode: 'delivery' });
    const r = await cash(c.body, { ...APP_H, ...MEM(U) });
    assert.strictEqual(r.status, 200, `premise: the real createOrder placed the member order (${r.text.slice(0, 200)})`);
    assert.strictEqual((await rtdb.ref('orders/s3_o1/customer_uid').get()).val(), U, 'premise: attributed to the member');
    const d1 = await hit(app.deleteAccount, 'POST', MEM(U));
    assert.deepStrictEqual([d1.status, d1.body], [409, { ok: false, reason: 'order_in_progress' }], `🔴 E-409: ${JSON.stringify(d1)}`);
    await rtdb.ref('orders/s3_o1/status').set('delivered');
    const d2 = await hit(app.deleteAccount, 'POST', MEM(U));
    assert.deepStrictEqual([d2.status, d2.body], [200, { ok: true, state: 'deleted' }], `🔴 E-409: after delivery ${JSON.stringify(d2)}`);
    ok('E-409: a member order placed by the real createOrder blocks (409); once delivered → 200 deleted');
  }
  // ═══ E-CAPP-REQ / E-FORMS-REQ / E-CAPP-LIVE: the capp-only resolver ═══
  {
    const R = 'u_s3_requested_0001'; await profile(R, { deletion_requested: { at: 1 }, deleting_at: 1 });
    const c = capp('x_pizza', 's3_o2', { pay: 'cash', mode: 'delivery' });
    const r = await cash(c.body, { ...APP_H, ...MEM(R) });
    assert.deepStrictEqual([r.status, r.json], [400, { error: 'guest_cash_not_allowed' }], `🔴 E-CAPP-REQ: ${r.text.slice(0, 200)}`);
    assert.strictEqual((await rtdb.ref('orders/s3_o2').get()).exists(), false, '🔴 E-CAPP-REQ: no order');
    ok('E-CAPP-REQ: a requested member on the capp is a guest → guest_cash_not_allowed, no order');
    const f = capp('x_pizza', 's3_o3', { pay: 'cash', mode: 'delivery' });
    const fb = { ...f.body }; delete fb.entry_mode;   // a legacy FORM request: the forms send no marker (with it the request IS an app order, whatever the header)
    const rf = await cash(fb, { ...FORM_H('orders-xpizza'), ...MEM(R) });
    assert.strictEqual(rf.status, 200, `🔴 E-FORMS-REQ: ${rf.text.slice(0, 200)}`);
    assert.strictEqual((await rtdb.ref('orders/s3_o3/customer_uid').get()).val(), R, '🔴 E-FORMS-REQ: the form attributes exactly as before');
    ok('E-FORMS-REQ: the same requested member on a form deployment → attributed as before (rule 27)');
    const L = 'u_s3_live_00000001'; await profile(L);
    const cl = capp('x_pizza', 's3_o4', { pay: 'cash', mode: 'delivery' });
    const rl = await cash(cl.body, { ...APP_H, ...MEM(L) });
    assert.strictEqual(rl.status, 200, `🔴 E-CAPP-LIVE: ${rl.text.slice(0, 200)}`);
    assert.strictEqual((await rtdb.ref('orders/s3_o4/customer_uid').get()).val(), L, '🔴 E-CAPP-LIVE');
    ok('E-CAPP-LIVE: a live member on the capp → unchanged');
  }
  // ═══ E-CAPP-TIMING: the hosted card handler's tombstone reads delayed past the 1.5 s forms race / past the app's 8 s / failing ═══
  // owner 12-22 («members… seamless, no friction»): in the APP the identity read is not raced against the 1.5 s guest timer — it waits
  // up to member-auth.identityDeadline's 8 s, so a slow cold start costs latency, never a re-sign-in; only a true timeout or failure is
  // 503 unavailable retryable. (Forms keep the 1.5 s race ⇒ guest: member-auth.test IDENTITY-DEADLINE.)
  {
    const U = 'u_s3_timing_000001'; await profile(U);
    const snapshotWrites = async () => JSON.stringify(((await rtdb.ref('orders').get()).val() || {})) + JSON.stringify(((await rtdb.ref('payment_attempts').get()).val() || {}));
    const CASES = [
      ['delayed', { delayMs: 2500, fail: false }],   // past the old 1.5 s, inside the app's 8 s ⇒ the member, the checkout issued
      ['timeout', { delayMs: 9000, fail: false }],   // past the app's 8 s ⇒ UNKNOWN ⇒ 503 retryable, never a guest
      ['failing', { delayMs: 0, fail: true }],       // a failing read ⇒ UNKNOWN ⇒ 503 retryable (Codex #1045 P2)
    ];
    for (const [tag, t] of CASES) {
      Object.assign(TIMING, t); TIMING.match = new RegExp(`^(user_profiles/${U}/deleting_at|user_private/${U}/deleted_at)$`); TIMING.late = [];
      const before = await snapshotWrites();
      const c = capp('x_pizza', `s3_t_${tag}`, { pay: 'online' });
      const r = await charge(c.body, { ...APP_H, ...MEM(U) });
      if (tag === 'delayed') {
        // a guest with no ticket is refused 400 guest_ticket_invalid BEFORE any write — a 200 + checkout is the member
        assert.ok(r.status === 200 && r.json && r.json.checkout_url, `🔴 E-CAPP-TIMING delayed: a member whose identity read takes 2.5 s on the app completes AS THE MEMBER (no guest_ticket_invalid, no re-sign-in): ${r.text.slice(0, 200)}`);
        assert.ok(TIMING.late.length >= 1, `E-CAPP-TIMING delayed: premise, the delayed read was awaited (${TIMING.late})`);
        assert.notStrictEqual(await snapshotWrites(), before, 'E-CAPP-TIMING delayed: premise, the charge wrote its attempt');
      } else {
        assert.deepStrictEqual([r.status, r.json], [503, { error: 'unavailable', retryable: true }], `🔴 E-CAPP-TIMING ${tag}: ${tag === 'timeout' ? 'an identity read past the app deadline' : 'a failing tombstone read'} is UNKNOWN (retry), never a guest: ${r.text.slice(0, 200)}`);
        if (tag === 'timeout') await new Promise((res) => setTimeout(res, 2000));   // let the late read land: it must change nothing
        assert.strictEqual(await snapshotWrites(), before, `🔴 E-CAPP-TIMING ${tag}: zero order / payment-attempt writes, also after the late result`);
        if (tag === 'timeout') assert.ok(TIMING.late.length >= 1, `E-CAPP-TIMING timeout: premise, the late read did land (${TIMING.late})`);
      }
      TIMING.match = null;
    }
    ok('E-CAPP-TIMING: an app member whose identity read takes 2.5 s completes as the member (no re-sign-in); past 8 s or failing → 503 unavailable retryable with zero writes, the late result changes nothing');
  }
  // ═══ E-HOSTED-UNRESOLVED / E-STUCK-RESOLVED: Q4 on REAL orders (createOrder; the REAL cancel park writer) ═══
  {
    const U = 'u_s3_parked_0000001'; await profile(U);
    // a hosted card order captured with NO resolvable uuid, 25 h old: the REAL cancelOrderCore refuses to strand the money and PARKS it
    // for a person (payment_status manual_review, status unchanged) — the real writer of the unresolved state
    const now = Date.now();
    await rtdb.ref('orders/s3_park').set({ restaurant_id: 'x_pizza', status: 'preparing', order_type: 'delivery', payment_method: 'online', payment_status: 'confirmed', active_attempt_id: 's3_att1', created_at: now - 25 * 3600e3, customer_uid: U, total_cents: 200000 });
    await rtdb.ref('payment_attempts/s3_att1').set({ order_id: 's3_park', status: 'captured', hosted_state: 'paid', amount_cents: 200000 });
    const pr = await require('../cancel-order-core').cancelOrderCore({ db: rtdb, voidOrRefund: async () => { throw new Error('no void expected'); }, alert: async () => {}, serverTimestamp: now }, { orderId: 's3_park', actor: 'disp_1', reason: 'cliente', now, claimId: 'c1' });
    assert.deepStrictEqual([pr.status, (await rtdb.ref('orders/s3_park/payment_status').get()).val(), (await rtdb.ref('orders/s3_park/status').get()).val()], [409, 'manual_review', 'preparing'], 'premise: parked by the real cancel core');
    const d = await hit(app.deleteAccount, 'POST', MEM(U));
    assert.deepStrictEqual([d.status, d.body], [409, { ok: false, reason: 'order_in_progress' }], `🔴 E-HOSTED-UNRESOLVED: ${JSON.stringify(d)}`);
    ok('E-HOSTED-UNRESOLVED: an order parked manual_review by the REAL cancelOrderCore, 25 h old, non-terminal → 409');
    const V = 'u_s3_stuck_00000001'; await profile(V);
    const c2 = capp('x_pizza', 's3_stuck', { pay: 'cash', mode: 'delivery' });
    assert.strictEqual((await cash(c2.body, { ...APP_H, ...MEM(V) })).status, 200, 'premise: the real order');
    await rtdb.ref('orders/s3_stuck/created_at').set(Date.now() - 25 * 3600e3);
    const d2 = await hit(app.deleteAccount, 'POST', MEM(V));
    assert.deepStrictEqual([d2.status, d2.body], [200, { ok: true, state: 'deleted' }], `🔴 E-STUCK-RESOLVED: ${JSON.stringify(d2)}`);
    const al = (await rtdb.ref(`dispatcher_alerts/account_delete_stuck_order_${V}`).get()).val();
    assert.deepStrictEqual(al && [al.type, al.count], ['account_delete_stuck_order', 1], `🔴 E-STUCK-RESOLVED: one alert (${JSON.stringify(al)})`);
    ok('E-STUCK-RESOLVED: the same age with no unresolved payment → deleted + one create-once alert');
  }
  // ═══ E-QUOTE-FORMS: quoteRedemption (knownUid) and quoteOrder (delivery-wire:146) — forms answer the same for a requested member as
  // for a live one (rule 27: no read, no change); the capp prices a requested member exactly as a guest ═══
  {
    const R = 'u_s3_qreq_000000001'; await profile(R, { deletion_requested: { at: 1 }, deleting_at: 1 });
    const L = 'u_s3_qlive_00000001'; await profile(L);
    // (the Envío table is saved once at the top of this file: entry-mode r1)
    const c = capp('x_pizza', 's3_q', { pay: 'cash', mode: 'delivery' });
    const norm = (r) => { const j = JSON.parse(JSON.stringify(r.json || {})); for (const k of ['quote_token', 'expires_at', 'issued_at', 'token']) delete j[k]; return [r.status, j]; };
    for (const [name, h] of [['quoteOrder', app.quoteOrder]]) {   // quoteRedemption answers only with redemption ON + a valid reward (its site: unit S3-CAPP-UID)
      const qb = JSON.parse(JSON.stringify(CAPP.quoteBody(c.f, c.ctx)));   // the REAL app quote body (entry_mode app, delivery, the pin): an order body carries no entry_mode, so quoteOrder answered before the identity step and the cell proved nothing
      assert.ok(qb.entry_mode === 'app' && qb.mode === 'delivery', `premise: the app's own quote body is an app delivery quote (${JSON.stringify(qb).slice(0, 200)})`);
      const q = (hdr) => post(h, qb, hdr);
      const fq = { ...qb }; delete fq.entry_mode;   // the FORM's quote: no marker (with it the request is an app quote, whatever the header says)
      const qForm = (hdr) => post(h, fq, hdr);
      Object.assign(TIMING, { delayMs: 0, fail: false, match: new RegExp(`^(user_profiles/${R}/deleting_at|user_private/${R}/deleted_at)$`), late: [] });
      const fr = await qForm({ ...FORM_H('orders-xpizza'), ...MEM(R) });
      const formReads = TIMING.late.slice(); TIMING.late = [];
      assert.deepStrictEqual(formReads, [], `🔴 E-QUOTE-FORMS ${name}: a form quote reads NO member tombstone (rule 27: forms do no new work) — ${formReads}`);
      const fl = await qForm({ ...FORM_H('orders-xpizza'), ...MEM(L) });
      assert.ok(fr.status === 200 && fr.json && fr.json.ok === true, `premise: ${name} PRICES the cart (a fail-soft «200 ok:false» answers before the identity step and would make this cell vacuous): ${fr.text.slice(0, 200)}`);
      assert.deepStrictEqual(norm(fr), norm(fl), `🔴 E-QUOTE-FORMS ${name}: a form prices a requested member exactly as a live one`);
      TIMING.late = []; const cr = await q({ ...APP_H, ...MEM(R) }); const cappReads = TIMING.late.slice(); TIMING.match = null;
      assert.ok(cappReads.length >= 1, `🔴 E-QUOTE-FORMS ${name}: positive control, the SAME seam sees the capp quote read the member tombstone (else «a form reads none» proves nothing) — ${cappReads}`);
      const cg = await q({ ...APP_H });
      assert.deepStrictEqual(norm(cr), norm(cg), `🔴 E-QUOTE-FORMS ${name}: the capp prices a requested member exactly as a guest`);
    }
    ok('E-QUOTE-FORMS: forms unchanged for a requested member (quoteOrder / delivery-wire); the capp prices it as a guest');
  }
  // ═══ E-RECORD: C-1's fixture — every scenario from the REAL producers ═══
  {
    const S = {}; const put = (name, producer, r) => { S[name] = { producer, status: r.status, body: r.body }; };
    const fresh = async (tag, extra) => { const u = `u_s3_rec_${tag}`.padEnd(20, '0'); await profile(u, extra); return u; };
    const DA = app.deleteAccount; const prod = 'index.js deleteAccount = account-delete.makeDeleteAccountHandler';
    put('post_deleted', prod, await hit(DA, 'POST', MEM(await fresh('del'))));
    { const u = await fresh('req', { deletion_requested: { at: 1 }, deleting_at: 1 }); await rtdb.ref('orders/s3_rq').set({ customer_uid: u, status: 'preparing', created_at: Date.now() }); put('post_requested', prod, await hit(DA, 'POST', MEM(u))); }
    { const u = await fresh('blk'); await rtdb.ref('orders/s3_bk').set({ customer_uid: u, status: 'preparing', created_at: Date.now() }); put('post_409', prod, await hit(DA, 'POST', MEM(u))); }
    put('post_401', prod, await hit(DA, 'POST', {}));
    put('post_403', prod, await hit(DA, 'POST', MEM('nc_u_s3_staff_0001')));
    put('post_405', prod, await hit(DA, 'PUT', MEM(await fresh('put'))));
    const factory = (getDatabase) => AD.makeDeleteAccountHandler({ getAuth: require('firebase-admin/auth').getAuth, getDatabase });
    put('post_500', 'account-delete.makeDeleteAccountHandler (getDatabase throws)', await hit(factory(() => { throw new Error('down'); }), 'POST', MEM(await fresh('500'))));
    const failingOrders = new Proxy(rtdb, { get: (t, k) => (k === 'ref' ? (p) => (p === 'orders' ? { orderByChild: () => ({ equalTo: () => ({ once: async () => { throw new Error('unavailable'); } }) }) } : t.ref(p)) : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) });
    put('post_503', 'account-delete.makeDeleteAccountHandler (the orders query fails)', await hit(factory(() => failingOrders), 'POST', MEM(await fresh('503'))));
    put('get_active', prod, await hit(DA, 'GET', MEM(await fresh('gact'))));
    put('get_pending', prod, await hit(DA, 'GET', MEM(await fresh('gpen', { deleting_at: 1 }))));
    put('get_requested', prod, await hit(DA, 'GET', MEM(await fresh('greq', { deletion_requested: { at: 1 }, deleting_at: 1 }))));
    { const u = await fresh('gdel'); await hit(DA, 'POST', MEM(u)); put('get_deleted', prod, await hit(DA, 'GET', MEM(u))); }
    const GP = app.getMyProfile; const gprod = 'index.js getMyProfile = signup-platform.makeSignupPlatform';
    const RC = Object.keys(require('../rewards-core').REWARDS_CONFIG);
    { const u = await fresh('pht'); await rtdb.ref(`user_rewards/${u}/${RC[0]}/balance`).set(25); put('profile_held_true', gprod, await hit(GP, 'GET', MEM(u), '?context=platform')); }
    put('profile_held_false', gprod, await hit(GP, 'GET', MEM(await fresh('phf')), '?context=platform'));
    { const failingRewards = new Proxy(rtdb, { get: (t, k) => (k === 'ref' ? (p) => (/^user_rewards\//.test(String(p)) ? { once: async () => { throw new Error('unavailable'); } } : t.ref(p)) : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) });
      const SP = require('../signup-platform').makeSignupPlatform({ getDatabase: () => failingRewards, getAuth: require('firebase-admin/auth').getAuth, checkRateLimit: app.checkRateLimit, sendPlatformOtp: async () => ({ ok: false }), senderConfigured: () => false, isSendConfirmed: () => false, grantSecret: () => '' });
      put('profile_held_null', 'signup-platform.makeSignupPlatform (the rewards reads fail)', await hit(SP.getMyProfile, 'GET', MEM(await fresh('phn')), '?context=platform')); }
    for (const [k, v] of Object.entries(S)) if (k.startsWith('profile_')) { const { name, rewards_held, ok: o } = v.body || {}; v.body = { ok: o, name, rewards_held }; }   // the fields C-1 reads (no PII drift)
    const want = { post_deleted: [200, 'deleted'], post_requested: [200, 'requested'], post_409: [409], post_401: [401], post_403: [403], post_405: [405], post_500: [500], post_503: [503], get_active: [200, 'active'], get_pending: [200, 'pending'], get_requested: [200, 'requested'], get_deleted: [200, 'deleted'], profile_held_true: [200, true], profile_held_false: [200, false], profile_held_null: [200, null] };
    for (const [k, [st, x]] of Object.entries(want)) {
      assert.strictEqual(S[k].status, st, `🔴 E-RECORD ${k}: ${JSON.stringify(S[k])}`);
      if (x !== undefined) assert.strictEqual(k.startsWith('profile_') ? S[k].body.rewards_held : S[k].body.state, x, `🔴 E-RECORD ${k}: ${JSON.stringify(S[k])}`);
    }
    const payload = JSON.stringify(S, null, 1); const sha256 = crypto.createHash('sha256').update(payload).digest('hex');
    if (process.env.S3_RECORD) { fsys.writeFileSync(FIXTURE, `${JSON.stringify({ _doc: 'GENERATED by test/account-delete.emulator.test.js (S3_RECORD=1) from the REAL producers — C-1 client cells consume it by scenario name', sha256, scenarios: S }, null, 1)}\n`); console.log(`  recorded ${FIXTURE} sha256 ${sha256}`); }
    const pinned = JSON.parse(fsys.readFileSync(FIXTURE, 'utf8'));
    assert.deepStrictEqual(pinned.scenarios, S, '🔴 E-RECORD: the recorded fixture equals what the real producers answer now (re-record with S3_RECORD=1)');
    assert.strictEqual(pinned.sha256, sha256, '🔴 E-RECORD: sha256');
    ok(`E-RECORD: ${Object.keys(S).length} scenarios from the real producers === ${path.relative(path.join(__dirname, '..'), FIXTURE)}`);
  }
  FINISHED = true; console.log(`account-delete.emulator: OK (${n})`); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
