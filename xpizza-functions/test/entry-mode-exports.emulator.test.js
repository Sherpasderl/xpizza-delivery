'use strict';
// entry-mode-exports.emulator.test.js — the per-EXPORT behavioural matrix of the entry-mode resolver (PLAN-5f-entry-mode-verified r1 §3;
// Codex #499 P2-3). The syntax-tree wiring guard only counts call sites; here every public export is DRIVEN, the REAL resolver is
// counted while it runs (exactly ONE call per request), and what it decided is read off the request's downstream result — the price
// (an app order pays the distance envío; a form order is fee-free) and the delivery PIN (app deliveries above the threshold only).
//   exports     createOrder · chargeOnlineOrder (hosted) · placeSdkOrder · quoteOrder · quoteOrder's schedule_only branch · quoteRedemption
//   restaurants one WITH its own legacy order form (the manifest gives it an orders deployment) and one with NONE (the synthetic third
//               brand: nothing in the manifest) — both DERIVED, no restaurant or deployment id is decided here
//   shapes      the app's own bodies (customer-app/capp-checkout.js orderBody / quoteBody; capp-pay-card.js placeBody for the SDK), sent
//               · with the WEB app deployment headers · with the NATIVE app deployment headers · with NO marker and NO header at all
//               (a form-shaped request: what the legacy forms send — no entry_mode, no app deployment)
//   EM-X-NOFORM   no form of its own ⇒ every export treats every shape as the app (envío priced, PIN issued), one resolver call each
//   EM-X-FORM     has a form: web / native headers ⇒ app on every export; the markerless + headerless shape ⇒ direct (fee-free, no PIN)
//   EM-X-SDK      placeSdkOrder: the shared charge handler's ONE resolver call sees 'app' (the SDK intake's own contract agrees), PIN issued
//   EM-X-MISMATCH an app deployment header (web, native) with a non-app marker ⇒ 400 entry_mode on every export, nothing stored
// Run: npm run test:entry-mode-exports
require('./_emulator-required')('database', 'firestore');

const assert = require('assert');
const http = require('http');
const path = require('path');
const express = require('express');
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
process.env.MAKE_SECRET = process.env.MAKE_SECRET || 'emx-secret';
process.env.QUOTE_TOKEN_SECRET = process.env.QUOTE_TOKEN_SECRET || 'emx-quote-secret';
process.env.OTP_SALT = process.env.OTP_SALT || 'test-salt-emx-0123456789abcdef0123456789';
process.env.PIXELPAY_MERCHANT_EMAIL = process.env.PIXELPAY_MERCHANT_EMAIL || 'pagos@example.com';
const stub = (rel, exportsOf) => { const p = require.resolve(rel); const real = require(rel); require.cache[p] = { id: p, filename: p, loaded: true, children: [], paths: [], exports: exportsOf(real) }; };
const CHARGED = [];
stub('../whatsapp', (r) => ({ ...r, isEnabledForRestaurant: async () => false, sendMessage: async () => ({ ok: true }) }));
stub('../pixelpay-hosted', (r) => ({ ...r, createHostedCharge: async (q) => { CHARGED.push(Number(q.amountLempiras)); return { ok: true, url: `https://pay.example/${q.pixelpayOrderId}` }; } }));
const IDT = require('./_id-token-fixture');   // the STRICT shared fixture verifier (rule 29)
stub('firebase-admin/auth', (r) => IDT.authStub(r));
const { makeAdapter } = require('../payments/sdk/psp-adapter');
const { makeFakePsp } = require('../payments/sdk/fake-adapter');
let FAKE = makeFakePsp({});
stub('../payments/sdk/deps', (r) => ({ ...r, productionDeps: (db) => ({ ...r.productionDeps(db), psp: makeAdapter(FAKE.impl), ppNamespace: 'sandbox' }) }));

// THE COUNTER: index.js calls require('./entry-mode').applyEntryMode(...) at request time, so the module's own export is wrapped —
// the REAL resolver runs, and every call is recorded with what it was given and what it answered.
const EM = require('../entry-mode');
const realApply = EM.applyEntryMode; const CALLS = [];
EM.applyEntryMode = (body, ctx) => { const out = realApply(body, ctx); CALLS.push({ rid: ctx && ctx.rid, out }); return out; };

const app = require('../index.js');
const admin = require('firebase-admin');
const rtdb = admin.database();
const fs = admin.firestore();
const ROOT = path.join(__dirname, '..', '..');
const { PLATFORM, PLATFORM_CONTEXT } = require('../platform-manifest');
const { publishVersion } = require('../catalog/catalog-publish');
const { buildPublishCandidate } = require('../tools/publish-version');
const { makeRtdbMirror } = require('../catalog/mirror-rtdb');
const { buildPublicMenu } = require('../catalog/public-menu');
const { publishThirdBrand, THIRD } = require('../contract/third-brand');
const { adaptMenu } = require(path.join(ROOT, 'customer-app/capp-menu.js'));
const { createCart } = require(path.join(ROOT, 'customer-app/capp-cart.js'));
const { serialize } = require(path.join(ROOT, 'customer-app/capp-serialize.js'));
const CAPP = require(path.join(ROOT, 'customer-app/capp-checkout.js'));
const PC = require(path.join(ROOT, 'customer-app/capp-pay-card.js'));

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('entry-mode-exports: FAILED — exited without completing'); process.exitCode = 1; } });

function post(handler, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const w = express(); w.use(express.json()); w.use(handler);
    const s = http.createServer(w).listen(0, '127.0.0.1', async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${s.address().port}/`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
        const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (_) {}
        s.close(() => resolve({ status: r.status, json: j, text: t }));
      } catch (e) { s.close(() => reject(e)); }
    });
  });
}
async function wipe() {
  assert.match(rtdb.ref().toString(), /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\//, '🔴 refusing to wipe a non-emulator RTDB');
  assert.match(String(process.env.FIRESTORE_EMULATOR_HOST || ''), /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/, '🔴 refusing to wipe a non-emulator Firestore');
  for (const c of await fs.listCollections()) await fs.recursiveDelete(c);
  await rtdb.ref().remove();
}
const fresh = async () => { await rtdb.ref('rate_limits').remove(); await rtdb.ref('recent_order_content').remove(); };
const val = async (p) => (await rtdb.ref(p).once('value')).val();

// ── the restaurants and the header sets, DERIVED from the manifest ──
const orders = PLATFORM.sites.deployments.filter((d) => d.app === 'orders');
const formDep = orders.find((d) => d.context !== PLATFORM_CONTEXT && d.pay_return);
const appDep = orders.find((d) => d.context === PLATFORM_CONTEXT);
assert.ok(formDep && appDep, 'premise: the manifest has a legacy orders deployment and the app deployment');
const WITH_FORM = formDep.context; const NO_FORM = THIRD;
assert.ok(!orders.some((d) => d.context === NO_FORM), 'premise: the synthetic third brand has no orders deployment');
const hdrOf = (dep) => ({ 'x-client-app': 'orders', 'x-client-deployment': dep, 'x-client-build': 'emx-1', 'x-client-compat': String(PLATFORM.maxCompat('orders')) });
const NATIVE_DEP = PLATFORM.nativeDeployment();
assert.ok(NATIVE_DEP && NATIVE_DEP !== appDep.id, 'premise: the manifest declares a native app deployment');
// shape → { headers, strip: drop the app marker from the app's own body }
const SHAPES = { web: { headers: hdrOf(appDep.id), strip: false }, native: { headers: hdrOf(NATIVE_DEP), strip: false }, bare: { headers: {}, strip: true } };
const KEY = { Authorization: `Bearer ${process.env.MAKE_SECRET}` };

const OPENH = { open: true, start: '00:00', end: '23:59' };   // the ONE hours grammar (schedule/hours-grammar.js): same-day HH:MM
const HOURS = { sun: OPENH, mon: OPENH, tue: OPENH, wed: OPENH, thu: OPENH, fri: OPENH, sat: OPENH };
const HUB = { lat: 14.1, lng: -87.2 }; const KM = 1 / 111.195;
const ENVIO = 3000; const PIN_MIN = 10000;
const MENU = {};
// a cart whose food is above the PIN threshold, from the restaurant's own served menu
function cartOf(rid) {
  const m = MENU[rid]; const d = m.dishes.find((x) => !x.launcher && !(m.weekendOnlyCats.has(String(x.cat)) || m.pickupOnlyCats.has(String(x.cat))));
  const c = createCart(m); c.add(d.key, [], 2); const s = serialize(c, m);
  assert.ok(s.subtotal_cents >= PIN_MIN * 2, `premise: the ${rid} cart is well above the PIN threshold (${s.subtotal_cents})`);
  return s;
}
let PH = 0; let OID = 0; let MEM = 0;
// the app's OWN flow + bodies (the landed writer); `strip` removes the marker (a form-shaped request names nothing about the app)
function appRequest(rid, pay, strip) {
  const s = cartOf(rid);
  const f = CAPP.freshFlow(null); CAPP.setMode(f, 'delivery'); CAPP.setPin(f, HUB.lat + KM, HUB.lng, true); CAPP.chooseTip(f, 0);
  Object.assign(f, { details: 'Portón negro', name: 'Ana Emx', phone: `9933${String(PH += 1).padStart(4, '0')}`, email: 'emx@example.com', pay });
  const ctx = { restaurantId: rid, items: s.items, itemsText: s.items_text, orderId: `emx_${String(OID += 1).padStart(4, '0')}`, member: null };
  const un = (b) => { const o = JSON.parse(JSON.stringify(b)); if (strip) delete o.entry_mode; return o; };
  return { s, order: un(CAPP.orderBody(f, ctx)), quote: un(CAPP.quoteBody(f, ctx)) };
}
const member = () => { const uid = `u_emx_${String(MEM += 1).padStart(4, '0')}`; return { uid, tok: IDT.issue(uid) }; };
// ONE request, the resolver counted around it
async function counted(fn) { await fresh(); CALLS.length = 0; const r = await fn(); return { r, calls: CALLS.slice() }; }
const once = (calls, rid, want, L) => assert.deepStrictEqual(calls, [{ rid, out: want }], `🔴 ${L}: the resolver ran exactly ONCE for this request and answered ${JSON.stringify(want)} (${JSON.stringify(calls)})`);

// every export for one (restaurant, shape); `mode` = what the resolver must answer
async function matrix(rid, shapeName, mode, L0) {
  const { headers, strip } = SHAPES[shapeName]; const L = `${L0} ${shapeName}`; const isApp = mode === 'app';
  const want = { mode };
  // quoteOrder
  const q = appRequest(rid, 'cash', strip);
  const cq = await counted(() => post(app.quoteOrder, q.quote, headers));
  once(cq.calls, rid, want, `${L} quoteOrder`);
  assert.ok(cq.r.status === 200 && cq.r.json && cq.r.json.ok === true, `${L} quoteOrder: premise, the cart is priced (${cq.r.text.slice(0, 200)})`);
  assert.strictEqual(cq.r.json.net_total_cents, q.s.subtotal_cents + (isApp ? ENVIO : 0), `🔴 ${L} quoteOrder: ${isApp ? 'an app quote pays the envío' : 'a form quote is fee-free'}`);
  // quoteOrder's schedule_only branch
  const so = await counted(() => post(app.quoteOrder, { ...(strip ? {} : { entry_mode: 'app' }), restaurant_id: rid, schedule_only: true }, headers));
  once(so.calls, rid, want, `${L} quoteOrder schedule_only`);
  // the schedule read is APP-scoped (schedule/schedule-only.js reads the body's RESOLVED marker): an app request gets the schedule; a
  // form request is not a schedule read at all and falls through to the ordinary quote
  assert.strictEqual(!!(so.r.status === 200 && so.r.json && so.r.json.ok === true && so.r.json.schedule), isApp, `🔴 ${L} quoteOrder schedule_only: ${isApp ? 'the app gets the schedule' : 'a form request is never served the app schedule'} (${so.r.status} ${so.r.text.slice(0, 160)})`);
  // quoteRedemption — an APP quote must name its mode (delivery-wire: mode_required); the same body with the mode dropped tells the two apart
  const qr = { ...q.quote, redeem: { type: 'points_ala_carte', items: [] } }; delete qr.mode; delete qr.pin;
  const cr = await counted(() => post(app.quoteRedemption, qr, headers));
  once(cr.calls, rid, want, `${L} quoteRedemption`);
  assert.strictEqual(!!(cr.r.json && cr.r.json.error === 'mode_required'), isApp, `🔴 ${L} quoteRedemption: ${isApp ? 'an app quote with no mode is mode_required' : 'a form quote is never asked for a mode'} (${cr.r.text.slice(0, 160)})`);
  // createOrder (a signed-in customer pays cash)
  {
    const a = appRequest(rid, 'cash', strip); const m = member();
    const pq = await post(app.quoteOrder, a.quote, { ...headers, 'x-firebase-id-token': m.tok });
    assert.ok(pq.json && pq.json.ok, `${L} createOrder: premise, the quote (${pq.text.slice(0, 160)})`);
    const body = { ...a.order, quote_token: pq.json.quote_token, expected_net_cents: pq.json.net_total_cents };
    const c = await counted(() => post(app.createOrder, body, { ...KEY, ...headers, 'x-firebase-id-token': m.tok }));
    once(c.calls, rid, want, `${L} createOrder`);
    assert.strictEqual(c.r.status, 200, `${L} createOrder: premise, placed (${c.r.text.slice(0, 200)})`);
    const o = await val(`orders/${body.order_id}`);
    assert.deepStrictEqual([o.delivery_cents || 0, /^\d{4}$/.test(String(c.r.json.pin || '')), !!(await val(`delivery_pins/${body.order_id}`))], [isApp ? ENVIO : 0, isApp, isApp],
      `🔴 ${L} createOrder: ${isApp ? 'app-priced (envío) AND a PIN issued' : 'fee-free, no PIN'} (${JSON.stringify([o.delivery_cents, Object.keys(c.r.json)])})`);
  }
  // chargeOnlineOrder (hosted)
  {
    const a = appRequest(rid, 'online', strip); const m = member();
    const pq = await post(app.quoteOrder, a.quote, { ...headers, 'x-firebase-id-token': m.tok });
    assert.ok(pq.json && pq.json.ok, `${L} chargeOnlineOrder: premise, the quote (${pq.text.slice(0, 160)})`);
    const body = { ...a.order, quote_token: pq.json.quote_token, expected_net_cents: pq.json.net_total_cents };
    CHARGED.length = 0;
    const c = await counted(() => post(app.chargeOnlineOrder, body, { ...KEY, ...headers, 'x-firebase-id-token': m.tok }));
    once(c.calls, rid, want, `${L} chargeOnlineOrder`);
    assert.ok(c.r.status === 200 && c.r.json.checkout_url, `${L} chargeOnlineOrder: premise, a checkout was issued (${c.r.text.slice(0, 200)})`);
    const o = await val(`orders/${body.order_id}`);
    assert.deepStrictEqual([o.delivery_cents || 0, Math.round(CHARGED[0] * 100), /^\d{4}$/.test(String(c.r.json.pin || ''))], [isApp ? ENVIO : 0, a.s.subtotal_cents + (isApp ? ENVIO : 0), isApp],
      `🔴 ${L} chargeOnlineOrder: ${isApp ? 'app-priced (the gateway amount includes the envío) AND a PIN' : 'fee-free, no PIN'} (${JSON.stringify([o.delivery_cents, CHARGED, Object.keys(c.r.json)])})`);
  }
}

let SDKN = 0;
async function sdkCell(rid, shapeName, L) {
  const { headers } = SHAPES[shapeName];
  const a = appRequest(rid, 'online', false); const m = member();
  const id = `sdk_261129-${String(130000 + (SDKN += 1)).padStart(6, '0')}-EMXMABCD`;
  const card = { kind: 'new', sdk_token: 'tok_emx', save: false, authentication_identifier: null, display: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2031 } };
  const base = { ...a.order, order_id: id }; delete base.entry_mode;   // the SDK writer owns its envelope (the intake's contract: marker omitted ⇒ app)
  const b = PC.placeBody(base, card, `att_emx_${String(SDKN).padStart(10, '0')}`, { guest: false }, null);
  assert.ok(b, `${L}: premise — the client builds the SDK body`);
  FAKE = makeFakePsp({ authorize: [{ outcome: 'approved' }] });
  const c = await counted(() => post(app.placeSdkOrder, b, { Authorization: `Bearer ${m.tok}`, ...headers }));
  once(c.calls, rid, { mode: 'app' }, `${L} placeSdkOrder (${shapeName})`);
  assert.strictEqual(c.r.status, 200, `${L} placeSdkOrder (${shapeName}): premise, placed (${c.r.text.slice(0, 200)})`);
  const o = await val(`orders/${id}`);
  assert.deepStrictEqual([o && o.payment_flow, o && o.delivery_cents, /^\d{4}$/.test(String(c.r.json.pin || ''))], ['sdk_auth_v1', ENVIO, true], `🔴 ${L} placeSdkOrder (${shapeName}): an app-priced SDK delivery with its PIN (${JSON.stringify([o && o.delivery_cents, Object.keys(c.r.json)])})`);
}

(async () => {
  await wipe();
  await fs.collection('restaurants').doc(WITH_FORM).set({ name: WITH_FORM, pricing_key_mode: 'name', active: true, schema_version: 2 });
  const seed = buildPublishCandidate(WITH_FORM, { activeVersionId: null }, { source_sha: 'emx-seed' });
  await publishVersion(fs, WITH_FORM, seed.input, { expected: { activeVersionId: null }, mirror: makeRtdbMirror(rtdb) });
  await publishThirdBrand(fs, { mirror: makeRtdbMirror(rtdb) });
  for (const rid of [WITH_FORM, NO_FORM]) {
    await rtdb.ref(`restaurants/${rid}/identity`).set({ name: rid, phone: '+504', active: true, hub_lat: HUB.lat, hub_lng: HUB.lng, delivery_radius_km: 8, version: 1, location_name: `Sucursal ${rid}`, hours: HOURS });
    const m = await buildPublicMenu(fs, rid, { known: new Set([rid]), isActive: async () => true });
    MENU[rid] = adaptMenu({ rid: m.rid, representation_version: m.representation_version, menu: m.body });
  }
  await rtdb.ref('platform_config/delivery_pricing').set({ policy_version: 1, bands: [{ max_km: 2, cents: ENVIO }], restaurants: { [WITH_FORM]: { active: true, free_delivery: false }, [NO_FORM]: { active: true, free_delivery: false } } });
  await rtdb.ref('platform_config/delivery_pin').set({ min_food_cents: PIN_MIN });
  // the schedule read serves only a member location of a published public/brands projection (the shape isPubliclyListed reads)
  await rtdb.ref('public/brands').set({ emx_brand_a: { name: 'A', locations: { [WITH_FORM]: { name: 'A' } } }, emx_brand_b: { name: 'B', locations: { [NO_FORM]: { name: 'B' } } } });
  await rtdb.ref('platform_config/sdk_pay').set({ available: true, restaurants: { [WITH_FORM]: true, [NO_FORM]: true } });

  // the quote endpoints read the restaurant registry WITHOUT awaiting its cold-start read (index.js: known() refreshes in the background),
  // so the registry is warmed first — as on any instance that has served a request — before a call is counted
  for (let i = 0; i < 40; i++) {
    const w = await post(app.quoteOrder, { restaurant_id: NO_FORM, schedule_only: true });
    if (CALLS.length) break;
    assert.ok(i < 39, `premise: the registry learned the form-less restaurant (${w.text.slice(0, 160)})`);
    await new Promise((r) => setTimeout(r, 250));
  }
  for (const shape of ['bare', 'web', 'native']) await matrix(NO_FORM, shape, 'app', 'EM-X-NOFORM');
  ok('EM-X-NOFORM: a restaurant with no form of its own — createOrder, hosted charge, quoteOrder, its schedule_only branch and quoteRedemption each run the resolver ONCE and treat EVERY shape (markerless + headerless, web, native) as the app: envío priced, PIN issued');

  await matrix(WITH_FORM, 'web', 'app', 'EM-X-FORM');
  await matrix(WITH_FORM, 'native', 'app', 'EM-X-FORM');
  await matrix(WITH_FORM, 'bare', 'direct', 'EM-X-FORM');
  ok('EM-X-FORM: a restaurant with a form — the web and native app headers make every export an app request (one resolver call each); the markerless + headerless shape is direct on every export: fee-free, no PIN');

  for (const rid of [WITH_FORM, NO_FORM]) for (const shape of ['bare', 'web', 'native']) await sdkCell(rid, shape, 'EM-X-SDK');
  ok('EM-X-SDK: placeSdkOrder — the shared charge handler resolves ONCE and sees the app for a founder and for a form-less restaurant (with and without app headers); app-priced, PIN issued');

  {
    const stored = async () => Object.keys((await val('orders')) || {}).length;
    for (const rid of [WITH_FORM, NO_FORM]) for (const shape of ['web', 'native']) {
      const { headers } = SHAPES[shape]; const L = `EM-X-MISMATCH ${rid === NO_FORM ? 'no-form' : 'form'} ${shape}`;
      const a = appRequest(rid, 'cash', false); const m = member(); const before = await stored();
      const attemptsBefore = Object.keys((await val('payment_attempts')) || {}).length;
      const bad = (b) => ({ ...b, entry_mode: 'direct' });
      for (const [ep, call] of [
        ['createOrder', () => post(app.createOrder, bad(a.order), { ...KEY, ...headers, 'x-firebase-id-token': m.tok })],
        ['chargeOnlineOrder', () => post(app.chargeOnlineOrder, bad({ ...a.order, payment_method: 'online' }), { ...KEY, ...headers, 'x-firebase-id-token': m.tok })],
        ['quoteOrder', () => post(app.quoteOrder, bad(a.quote), headers)],
        ['quoteOrder schedule_only', () => post(app.quoteOrder, { restaurant_id: rid, schedule_only: true, entry_mode: 'direct' }, headers)],
        ['quoteRedemption', () => post(app.quoteRedemption, bad({ ...a.quote, redeem: { type: 'points_ala_carte', items: [] } }), headers)],
      ]) {
        const c = await counted(call);
        once(c.calls, rid, { refuse: 'entry_mode' }, `${L} ${ep}`);
        assert.deepStrictEqual([c.r.status, c.r.json && c.r.json.error], [400, 'entry_mode'], `🔴 ${L} ${ep}: an app deployment header with a non-app marker is refused (${c.r.text.slice(0, 160)})`);
      }
      // placeSdkOrder: a VALID SDK envelope (the client's own placeBody) carrying a contradictory marker — refused 400 entry_mode (the SDK
      // intake's own contract: it answers BEFORE the shared handler, so the resolver runs ZERO times), with and without the app header; no order,
      // no SDK payment record, no gateway call
      for (const hd of [headers, {}]) {
        const sa = appRequest(rid, 'online', false); const sm = member();
        const sid = `sdk_261129-${String(130000 + (SDKN += 1)).padStart(6, '0')}-EMXMABCD`;
        const sbase = { ...sa.order, order_id: sid }; delete sbase.entry_mode;
        const sb = PC.placeBody(sbase, { kind: 'new', sdk_token: 'tok_emx', save: false, authentication_identifier: null, display: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2031 } }, `att_emx_${String(SDKN).padStart(10, '0')}`, { guest: false }, null);
        assert.ok(sb, `${L}: premise — the client builds the SDK body`);
        FAKE = makeFakePsp({ authorize: [{ outcome: 'approved' }] });
        const good = { ...sb }; const c = await counted(() => post(app.placeSdkOrder, { ...good, entry_mode: 'direct' }, { Authorization: `Bearer ${sm.tok}`, ...hd }));
        assert.deepStrictEqual([c.r.status, c.r.json && c.r.json.error, c.calls.length, await val(`orders/${sid}`), await val(`payment_sdk/${sid}`), FAKE.calls ? FAKE.calls.length : 0], [400, 'entry_mode', 0, null, null, 0], `🔴 ${L} placeSdkOrder (${Object.keys(hd).length ? 'app header' : 'no header'}): a valid SDK envelope with a non-app marker is refused, nothing stored (${c.r.status} ${c.r.text.slice(0, 160)}; resolver calls ${c.calls.length})`);
      }
      assert.strictEqual(Object.keys((await val('payment_attempts')) || {}).length, attemptsBefore, `🔴 ${L}: a refused SDK request left a payment attempt`);
      assert.strictEqual(await stored(), before, `🔴 ${L}: a refused request stored an order`);
    }
    ok('EM-X-MISMATCH: an app deployment header (web, native) with a non-app marker ⇒ 400 entry_mode on createOrder, hosted charge, quoteOrder, its schedule_only branch and quoteRedemption; a valid SDK envelope with a non-app marker ⇒ 400 entry_mode on placeSdkOrder; for either kind of restaurant; nothing stored');
  }
  FINISHED = true; console.log(`entry-mode-exports: OK (${n})`); process.exit(0);
})().catch((e) => { console.error('entry-mode-exports FAILED:', e && (e.stack || e.message)); process.exit(1); });
