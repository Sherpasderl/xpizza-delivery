'use strict';
// B5 COMMIT B (no code default) — THE DIFFERENTIAL CAPTURE through the REAL writers, built on the S0 capture
// (test/keymode-noop.capture.js). Not run by CI: it is run in the heavy slot — once against commit A's handlers (KM_FN = the
// commit-A worktree's xpizza-functions) and once against this tip — and test/b5-pricing-pair.compare.js gives the verdict.
// Emulator only (refuses without both services).
//   KM_FN=<handlers' functions dir> KM_DATA_FN=<commit-A functions dir> KM_STATES=<state>[,…] CAPTURE_OUT=<file> node test/b5-pricing-pair.capture.js
// THE DATA of every state is built by the DATA tree's REAL tools (commit A's: what production holds when B is deployed) — under B
// a version without its pair cannot even be published. States (fresh database each; `<state>_again` = the same, captured twice;
// `<state>@gate_fail|fs_down|pointer_fail` = the outage matrix alone):
//   today          a version as every live one was before the migration (key mode, no model, no policy)
//   populated      today + A's tools/populate-pricing-pair.js --apply (the source only); the version is still the un-migrated one
//   migrated       populated + the next publication, by A's publisher (record, snapshot and mirror carry the pair and the policy)
//   migrated_tip   the same, the migration version published by THIS TIP's publisher
//   rolled_back    migrated, then A's rollback to the un-migrated version
//   rolled_paired  migrated, a third publication, then THIS TIP's rollback to the migration version (a target with its pair)
//   drift          migrated, then the source stops stating the model and the policy (nothing published)
// Beyond S0's matrix each cell also captures: the stored ledger lines (ledger_alloc), the pricing shadow's event(s) for the
// request (tip only — the base logs none), the request's duration, the public menu body, and weekend cells (a weekend-only
// dish scheduled for a weekday / a weekend day, cash and card).
require('./_emulator-required').harness(['firestore', 'database']);
// ONE FRESH PROCESS PER STATE. The handlers cache the active-version pointer and the priced tables in the process (a 45 s pointer
// TTL, last-good, the gate reader), so a second state captured in the same process is priced from the FIRST state's menu — the
// first full verdict (12-07) found every state reporting the first state's version. A state is a cold instance, as in production
// after a deploy: with several states this file re-runs ITSELF once per state (same emulators, same preloads) and merges the files.
if (String(process.env.KM_STATES || 'today').split(',').filter(Boolean).length > 1) {
  const cpx = require('child_process'); const fsx = require('fs'); const outFile = process.env.CAPTURE_OUT;
  require('assert').ok(outFile, 'CAPTURE_OUT is required');
  const merged = { fn: null, states: {} };
  for (const st of String(process.env.KM_STATES).split(',').filter(Boolean)) {
    const part = `${outFile}.${st}.part`;
    const r = cpx.spawnSync(process.execPath, [...process.execArgv, __filename], { stdio: 'inherit', env: { ...process.env, KM_STATES: st, CAPTURE_OUT: part } });
    if (r.status !== 0) { console.error(`b5-pricing-pair capture FAILED: state ${st} exited ${r.status}`); process.exit(1); }
    const one = JSON.parse(fsx.readFileSync(part, 'utf8')); fsx.unlinkSync(part);
    merged.fn = one.fn; Object.assign(merged.states, one.states);
  }
  fsx.writeFileSync(outFile, JSON.stringify(merged, null, 1));
  console.log(`b5-pricing-pair capture: OK (${Object.keys(merged.states).join(', ')}; one process each) → ${outFile}`);
  process.exit(0);
}
const assert = require('assert');
const http = require('http');
const path = require('path');
const fsys = require('fs');
const express = require('express');
const FN = path.resolve(process.env.KM_FN || path.join(__dirname, '..'));
const ROOT = path.join(__dirname, '..', '..');
const STATES = String(process.env.KM_STATES || 'today').split(',').filter(Boolean);
const OUT = process.env.CAPTURE_OUT;
assert.ok(OUT, 'CAPTURE_OUT is required');
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
process.env.MAKE_SECRET = process.env.MAKE_SECRET || 'km-noop-secret';
require('./_quote-test-key').install('km-noop-quote'); require('./_quote-test-key').forReleasedTree();   // the functions dir under capture may be a base checkout released before the key moved
process.env.PIXELPAY_RETURN_URL_LA_MUSA = process.env.PIXELPAY_RETURN_URL_LA_MUSA || 'https://lamusa.test';
process.env.OTP_SALT = process.env.OTP_SALT || 'k'.repeat(40);
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'l'.repeat(32);
const req = (rel) => require(path.join(FN, rel));
const stub = (rel, exportsOf) => { const p = require.resolve(path.join(FN, rel)); const real = require(p); require.cache[p] = { id: p, filename: p, loaded: true, children: [], paths: [], exports: exportsOf(real) }; };
const CHARGED = [];
const EVENTS = []; { const real = console.log; console.log = (...a) => { if (a[0] === 'pricing_mode_compare') { try { EVENTS.push(JSON.parse(a[1])); } catch (_) { EVENTS.push({ unparsed: true }); } return; } real(...a); }; }
const TIP = path.join(__dirname, '..');
// COMMIT B: the data of every state is built by the DATA tree's real tools — commit A's (KM_DATA_FN), never this tip's: under B a
// version without its pair is not publishable at all, and production's data is what A's tools wrote.
assert.ok(process.env.KM_DATA_FN, 'KM_DATA_FN is required: the functions dir of the commit-A worktree, whose real tools build the data');
const DATA = path.resolve(process.env.KM_DATA_FN);

stub('whatsapp', (r) => ({ ...r, isEnabledForRestaurant: async () => false, sendMessage: async () => ({ ok: true }) }));
stub('pixelpay-hosted', (r) => ({ ...r, createHostedCharge: async (q) => { CHARGED.push(Number(q.amountLempiras)); return { ok: true, url: `https://pay.test/${q.pixelpayOrderId}` }; } }));
{ const p = require.resolve('firebase-admin/auth', { paths: [FN] }); const real = require(p); require.cache[p] = { id: p, filename: p, loaded: true, children: [], paths: [], exports: { ...real, getAuth: () => ({ verifyIdToken: async (t) => (String(t).startsWith('admin') ? { uid: String(t) } : { uid: String(t), customer: true }) }) } }; }

// the SDK order endpoint's PSP: the contract fake behind the REAL adapter (the harness of test/delivery-pin-sdk.emulator.test.js)
const { makeAdapter } = req('payments/sdk/psp-adapter'); const { makeFakePsp } = req('payments/sdk/fake-adapter');
let FAKE = makeFakePsp({}); let PSP_CALLS = 0;   // every provider call of the state, across the per-cell fakes
stub('payments/sdk/deps', (r) => ({ ...r, productionDeps: (db) => ({ ...r.productionDeps(db), psp: makeAdapter(FAKE.impl), ppNamespace: 'sandbox' }) }));
const PC = require(path.join(ROOT, 'customer-app/capp-pay-card.js'));
const NEW_CARD = { kind: 'new', sdk_token: 'tok_b5', save: false, authentication_identifier: null, display: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2031 } };
let SDKN = 0;

const app = req('index.js');
const admin = require(require.resolve('firebase-admin', { paths: [FN] }));
const rtdb = admin.database();
const fs = admin.firestore();
// THIS TIP's data tools write through THIS TIP's own firebase-admin (its FieldValue classes are its own): under a base run the
// handlers' admin is another installed copy, and a transform built by one copy cannot be written through the other. Same
// emulators, same project, same database — two clients of one store. On a tip run both are the same module.
const tipAdmin = require(require.resolve('firebase-admin', { paths: [path.join(__dirname, '..')] }));
if (tipAdmin !== admin && !tipAdmin.apps.length) require(path.join(__dirname, '..', 'lib', 'admin.js'));   // the tip's own initializer: its emulator-endpoint guard, then its default app — exactly as its handlers start
const tipFs = tipAdmin === admin ? fs : tipAdmin.firestore(); const tipRtdb = tipAdmin === admin ? rtdb : tipAdmin.database();
// …and the DATA tree's tools through ITS own copy, the same way (on a base run the data tree IS the handlers' tree)
const dataAdmin = require(require.resolve('firebase-admin', { paths: [DATA] }));
if (dataAdmin !== admin && dataAdmin !== tipAdmin && !dataAdmin.apps.length) require(path.join(DATA, 'lib', 'admin.js'));
const dataFs = dataAdmin === admin ? fs : dataAdmin === tipAdmin ? tipFs : dataAdmin.firestore(); const dataRtdb = dataAdmin === admin ? rtdb : dataAdmin === tipAdmin ? tipRtdb : dataAdmin.database();

// ── PLANTED OUTAGES (PLAN r4 §4's founder matrix; harness only) ── a Firestore READ of the handlers' own client is made to fail
// while FAULT.on(path) says so: every read (Firestore down), the active-version pointer, or the version's structure document
// (the gate read). Off during seeding and during every read this harness makes for itself. No product code changes.
const FAULT = { on: null, hits: 0 };
const HEALTH = { fs_down: () => true, pointer_fail: (pth) => /\/meta\/active_version$/.test(pth), gate_fail: (pth) => /\/meta\/menu_structure$/.test(pth) };
{
  const outage = () => { FAULT.hits += 1; return Promise.reject(Object.assign(new Error('14 UNAVAILABLE: b5 planted outage'), { code: 14 })); };
  const hit = (pth) => typeof FAULT.on === 'function' && FAULT.on(String(pth || ''));
  const docProto = Object.getPrototypeOf(fs.collection('b5x').doc('b5y')); const collProto = Object.getPrototypeOf(fs.collection('b5x')); const queryProto = Object.getPrototypeOf(collProto); const fsProto = Object.getPrototypeOf(fs);
  assert.ok(typeof docProto.get === 'function' && typeof queryProto.get === 'function' && typeof fsProto.getAll === 'function' && typeof fsProto.runTransaction === 'function', 'premise: the Firestore client has the read methods this harness plants an outage on');
  const dGet = docProto.get; docProto.get = function get(...a) { return hit(this.path) ? outage() : dGet.apply(this, a); };
  const qGet = queryProto.get; queryProto.get = function get(...a) { return hit(typeof this.path === 'string' ? this.path : '<query>') ? outage() : qGet.apply(this, a); };
  const gAll = fsProto.getAll; fsProto.getAll = function getAll(...a) { return a.some((r) => r && typeof r.path === 'string' && hit(r.path)) ? outage() : gAll.apply(this, a); };
  const rTx = fsProto.runTransaction; fsProto.runTransaction = function runTransaction(...a) { return hit('<transaction>') ? outage() : rTx.apply(this, a); };
}
// the handlers' warnings, counted by their tag (a planted gate outage must be SEEN by the gate reader)
const WARNED = {}; { const real = console.warn; console.warn = (...a) => { if (typeof a[0] === 'string' && /^[a-z0-9_]{3,60}$/.test(a[0])) WARNED[a[0]] = (WARNED[a[0]] || 0) + 1; real(...a); }; }
// AN «ASAP» ORDER ON A CHOSEN DAY: the handlers take «now» from Date.now() (index.js: the fulfillment time of an order with no
// schedule). For the duration of ONE request the clock is moved forward by whole days to the next such weekday — the same on
// the base and the tip — and restored right after.
const REAL_NOW = Date.now;
const daysTo = (dow) => { for (let d = 0; d < 7; d += 1) if (new Date(REAL_NOW() + d * 86400000 - 6 * 3600000).getUTCDay() === dow) return d; throw new Error('no such weekday'); };
async function onDay(dow, f) { const shift = daysTo(dow) * 86400000; if (!shift) return f(); Date.now = () => REAL_NOW() + shift; try { return await f(); } finally { Date.now = REAL_NOW; } }
// the self-check (advisor 12-07): outside such a request the clock is the real one — the function itself, and its reading against
// the monotonic clock this process started with
const MONO0 = process.hrtime.bigint(); const WALL0 = REAL_NOW();
function assertRealClock(where) {
  assert.strictEqual(Date.now, REAL_NOW, `🔴 CLOCK ${where}: the real clock is in force outside a now-on-a-day request`);
  const drift = Math.abs(Date.now() - (WALL0 + Number(process.hrtime.bigint() - MONO0) / 1e6));
  assert.ok(drift < 5000, `🔴 CLOCK ${where}: the wall clock reads real time (${Math.round(drift)} ms from the monotonic clock)`);
}
const { adaptMenu } = require(path.join(ROOT, 'customer-app/capp-menu.js'));
const { createCart } = require(path.join(ROOT, 'customer-app/capp-cart.js'));
const { serialize } = require(path.join(ROOT, 'customer-app/capp-serialize.js'));
const { getActivePointer } = req('catalog/catalog-firestore');
const { availKey } = req('avail-key');

function post(handler, body, hdr = {}) {
  return new Promise((resolve, reject) => {
    const w = express(); w.use(express.json()); w.use(handler);
    const s = http.createServer(w).listen(0, '127.0.0.1', async () => {
      try {
        EVENTS.length = 0; const t0 = process.hrtime.bigint();
        const r = await fetch(`http://127.0.0.1:${s.address().port}/`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.MAKE_SECRET}`, ...hdr }, body: JSON.stringify(body) });
        const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (_) {}
        const ms = Number(process.hrtime.bigint() - t0) / 1e6; const shadow = EVENTS.splice(0).map(({ order_id: _o, ...e }) => e);
        s.close(() => resolve({ status: r.status, json: j, ms, shadow }));
      } catch (e) { s.close(() => reject(e)); }
    });
  });
}
async function wipe() {
  assert.match(rtdb.ref().toString(), /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\//, '🔴 refusing to wipe: not the local RTDB emulator');
  assert.match(String(process.env.FIRESTORE_EMULATOR_HOST || ''), /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/, '🔴 refusing to wipe: not the local Firestore emulator');
  for (const c of await fs.listCollections()) await fs.recursiveDelete(c);
  await rtdb.ref().remove();
}
const OPENH = { open: true, start: '00:00', end: '24:00' };
const HOURS = { sun: OPENH, mon: OPENH, tue: OPENH, wed: OPENH, thu: OPENH, fri: OPENH, sat: OPENH };
const HUB = { lat: 14.1, lng: -87.2 };
const PIN = { lat: HUB.lat + 1 / 111.195, lng: HUB.lng };
const UID = 'u_b5';
const BALANCE = { x_pizza: 8, la_musa: 20000 };   // enough for the first reward each page's picker offers
const PROFILE_MODE = { x_pizza: 'name', la_musa: 'id' }; const EXTRAS_MODEL = { x_pizza: 'count_once', la_musa: 'qty' };
function nextDay(dow) {
  const now = Date.now();
  const hnNow = new Date(now - 6 * 3600000);
  const HOURS_HN = [12, 13, 11, 14, 10, 15, 9, 16, 8, 17, 7, 18, 6, 19, 5, 20, 4, 21, 3, 22, 2, 23, 1, 0];
  for (let d = 0; d <= 7; d += 1) {
    for (const h of HOURS_HN) {
      const t = Date.UTC(hnNow.getUTCFullYear(), hnNow.getUTCMonth(), hnNow.getUTCDate() + d, h + 6, 0, 0);   // h:00 HN = (h+6):00 UTC
      if (new Date(t - 6 * 3600000).getUTCDay() === dow && t > now + 2 * 3600000 && t < now + 160 * 3600000) return t;
    }
  }
  throw new Error(`no ${dow} within the horizon`);
}
const WEEKDAY_AT = nextDay(3); const WEEKEND_AT = nextDay(6);
let PH = 0; let OID = 0; let MEM = 0;
const member = () => ({ 'x-firebase-id-token': `b5m_${MEM += 1}` });   // the app's member transport header (capp-api headersFor); one member per cell
const clean = async () => { await rtdb.ref('rate_limits').remove(); await rtdb.ref('recent_order_content').remove(); };
const MENU = {}; const ENV = {};
async function serve(rid) {
  // the menu the APP holds: the data tree's own body (commit A serves every state; on a version with its pair the tree under test
  // must serve the same body — the public-menu cell compares the endpoint's answer). Carts are built from it in EVERY state, so a
  // state the tree under test refuses still gets the app's real bodies.
  const m = await require(path.join(DATA, 'catalog/public-menu')).buildPublicMenu(dataFs, rid, { known: new Set([rid]), isActive: async () => true });
  ENV[rid] = { rid: m.rid, representation_version: m.representation_version, menu: m.body };
  MENU[rid] = adaptMenu(ENV[rid]);
}
const orderableDish = (m) => m.dishes.find((d) => !d.launcher && !(m.weekendOnlyCats.has(String(d.cat)) || m.pickupOnlyCats.has(String(d.cat))));
const configurable = (m) => m.dishes.find((d) => !d.launcher && m.extrasFor(d.key).length >= 2 && !(m.weekendOnlyCats.has(String(d.cat)) || m.pickupOnlyCats.has(String(d.cat))));
function carts(rid) {
  const m = MENU[rid]; const out = [];
  const p = orderableDish(m); const plain = createCart(m); plain.inc(p.key); out.push(['plain', plain]);
  const d = configurable(m);
  // ONE extra per line: the serializer orders a line's extras by key, and the keys are identity ids minted at random per publish, so a
  // multi-extra line's text (and the payment fingerprint over it) would differ between two publishes of the same menu — not a no-op signal
  if (d) { const [e1, e2] = m.extrasFor(d.key); const t = createCart(m); t.add(d.key, [e1.key], 2); t.add(d.key, [e2.key], 1); out.push(['extras', t]); }
  const g = Object.values(m.groups)[0];
  if (g) { const c = createCart(m); c.add(g.choices[0], [], 1); c.add(g.choices[1], [], 2); out.push(['launcher choices', c]); }
  return out;
}
// WHOLE bodies from the app's REAL builders (PLAN r4 §8): capp-checkout's orderBody / quoteBody over a checkout flow — so entry_mode
// and every other field the app sends reach the handlers. `extra` carries only what the app's send step adds AFTER orderBody (the quote
// token and its ceiling) — nothing else. (A redemption has one writer, the order form: the reward cells below send the form's own order.)
const CK = require(path.join(ROOT, 'customer-app/capp-checkout.js'));
const flowOf = (method, o = {}) => ({ mode: o.order_type || 'delivery', pin: { ...PIN, confirmed: true }, name: 'B5 Pair', phone: `9966${String(PH += 1).padStart(4, '0')}`, notes: '',
  pay: method, details: 'portón', email: 'km@example.com', time: o.scheduled_for ? 'schedule' : 'asap', ...(o.scheduled_for ? { slot: o.scheduled_for } : {}) });
function bodyOf(rid, method, items, itemsText, extra = {}) {
  const { order_type, scheduled_for, ...added } = extra;
  const b = CK.orderBody(flowOf(method, { order_type, scheduled_for }), { restaurantId: rid, items, itemsText, orderId: `b5_${rid}_${method}_${OID += 1}` });
  assert.strictEqual(b.entry_mode, CK.ENTRY_MODE, 'premise: the body is the app\'s own (it carries the app\'s entry mode)');
  return { ...b, ...added };
}
const quoteBodyOf = (rid, items, extra = {}) => ({ ...CK.quoteBody(flowOf('cash'), { restaurantId: rid, items }), ...extra });
// the fields a signed quote token carries, compared in the token's place (r4 §1): the token itself is the one opaque blob
function withTokenFields(r) {
  const t = r && r.json && r.json.quote_token; if (typeof t !== 'string') return r;
  const pl = JSON.parse(Buffer.from(t.split('.')[0], 'base64url').toString('utf8'));
  const { issued_at, expires_at, quote_id: _q, ...bound } = pl;
  return { ...r, quote_token_fields: { ...bound, lifetime_ms: expires_at - issued_at } };
}
function get(handler, urlPath) {
  return new Promise((resolve, reject) => {
    const w = express(); w.use(handler);
    const s = http.createServer(w).listen(0, '127.0.0.1', async () => {
      try { const r = await fetch(`http://127.0.0.1:${s.address().port}${urlPath}`); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (_) {} s.close(() => resolve({ status: r.status, json: j })); } catch (e) { s.close(() => reject(e)); }
    });
  });
}
let HARNESS = null;
async function oldBody(rid, build, { method = 'cash', redeem = false } = {}) {
  if (!HARNESS) HARNESS = { cap: await import(path.join(ROOT, 'xpizza-functions/contract/capp/capture.mjs')), fh: await import(path.join(ROOT, 'form-harness.mjs')) };
  const { w } = await HARNESS.cap.boot(rid === 'x_pizza' ? 'xpizza-orders' : 'la-musa-orders', ENV[rid]);
  try {
    await build(w, HARNESS.fh.settle);
    w.document.getElementById('cname').value = 'B5 Pair'; w.document.getElementById('cphone').value = `9966${String(PH += 1).padStart(4, '0')}`;
    { const d = w.document.getElementById('address-details'); if (d) d.value = 'portón'; }
    w.eval(`lat = ${PIN.lat}; lng = ${PIN.lng}; selectedPayment = '${method}'; orderType = 'delivery';`);
    { const e = w.document.getElementById('cemail'); if (e) e.value = 'km@example.com'; }
    let quoteItems = null;
    if (redeem) {
      // the reward, from the page's REAL picker catalog, in the shape the page's account module commits (account.js rkCommit) and
      // handed to that module — so the order's `redeem` is what its own getRedeemPayload returns at buildOrder (the accepted scope
      // of test/s3-rewards-endpoints.emulator.test.js: the picker's click-through needs a signed-in session the harness has not)
      const row = w.buildRedeemCatalog()[0]; assert.ok(row && row.key, `premise ${rid}: the page's reward picker offers a reward`);
      w.__ACCOUNT.restoreRedeem(rid === 'x_pizza' ? { type: 'free_pizza_choice', item_id: row.key, name: row.name } : { type: 'points_ala_carte', items: [{ id: row.key, qty: 1, name: row.name }] }, null, null);
      assert.ok(w.__ACCOUNT.getRedeemPayload(), `premise ${rid}: the page holds the reward`);
      quoteItems = JSON.parse(JSON.stringify(w.redeemCartItems()));
    }
    assert.strictEqual(w.buildOrder(), true, 'premise: the live page built the order');
    // the page's COMPLETE order object (r4 §8), with the customer's fields typed into the page. Two leaves are replaced, both minted by
    // the page per load and opaque to the handlers: the random order id and the client clock's timestamp.
    const b = JSON.parse(JSON.stringify(w.eval('currentOrder')));
    assert.ok(b.customer_name && b.customer_phone && b.payment_method === method && Array.isArray(b.items) && b.items.length && (!redeem || b.redeem), `premise: the page's order is complete (${Object.keys(b).join(',')})`);
    const order = { ...b, order_id: `b5_${rid}_form_${OID += 1}`, timestamp: '2026-12-07T00:00:00.000Z' };
    return redeem ? { order, quoteItems } : order;
  } finally { HARNESS.fh.closeAll(); }
}
// IDENTITY IDS ARE MINTED WITH REAL RANDOMNESS at a publish (catalog/identity-registry.js), so two fresh databases would hold
// different dish / extra ids — and every leaf that carries or hashes one (the public menu, charge_inputs_fp) would differ between
// captures for no reason of the code under test. Advisor 12-07: the random source is DETERMINISTIC for the duration of a SEED
// PUBLISH CALL ONLY — the same stream on the base and the tip captures — and restored the moment the call returns. No product
// code changes; the order endpoints keep real randomness (asserted before every state's requests, and by the verdict tool's
// rule (b): a tracking token that stopped differing between two captures is a red).
const nodeCrypto = require('crypto'); const REAL_RANDOM_BYTES = nodeCrypto.randomBytes;
async function withSeededRandom(label, f) {
  let n = 0;
  nodeCrypto.randomBytes = (len, cb) => { const out = Buffer.alloc(len); let off = 0;
    while (off < len) { const h = nodeCrypto.createHash('sha256').update(`b5-seed|${label}|${n += 1}`).digest(); off += h.copy(out, off, 0, Math.min(h.length, len - off)); }
    if (typeof cb === 'function') { cb(null, out); return undefined; } return out; };
  try { return await f(); } finally { nodeCrypto.randomBytes = REAL_RANDOM_BYTES; }
}
function assertRealRandom() {
  assert.strictEqual(nodeCrypto.randomBytes, REAL_RANDOM_BYTES, 'premise: the real random source is in force outside a seed publish');
  assert.notStrictEqual(nodeCrypto.randomBytes(16).toString('hex'), nodeCrypto.randomBytes(16).toString('hex'), 'premise: two draws differ');
}
async function stored(orderId) {
  const order = (await rtdb.ref(`orders/${orderId}`).get()).val();
  const attempt = order && order.active_attempt_id ? (await rtdb.ref(`payment_attempts/${order.active_attempt_id}`).get()).val() : null;
  const alloc = (await rtdb.ref(`ledger_alloc/${orderId}`).get()).val();
  const sdk = (await rtdb.ref(`payment_sdk/${orderId}`).get()).val();   // the in-app card's own record: its amounts and its frozen allocation (Codex #738 P2-5)
  return { order, attempt, alloc, ...(sdk ? { sdk } : {}) };
}

async function seed(state0) {
  const state = state0.replace(/_again$/, '');
  assert.ok(['today', 'populated', 'migrated', 'migrated_tip', 'rolled_back', 'rolled_paired', 'drift'].includes(state), `unknown data state ${state0}`);
  await wipe(); PH = 0; OID = 0; MEM = 0; CHARGED.length = 0;
  const versions = {};
  // THE DATA IS BUILT BY THE DATA TREE'S REAL TOOLS (commit A — what production holds when B is deployed): the legacy first
  // publication, the owner's populate tool, the migration publication, the rollback. Two steps are THIS TIP's on purpose:
  // `migrated_tip` publishes the migration version with this tip's publisher, `rolled_paired` rolls back with this tip's rollback.
  const D = (rel) => require(path.join(DATA, rel)); const Tp = (rel) => require(path.join(TIP, rel));
  for (const rid of ['x_pizza', 'la_musa']) {
    await fs.collection('restaurants').doc(rid).set({ name: rid, pricing_key_mode: PROFILE_MODE[rid], active: true, schema_version: 2 });
    const seedC = D('tools/publish-version').buildPublishCandidate(rid, { activeVersionId: null }, { source_sha: 'b5-seed' });
    const v1 = await withSeededRandom(`${rid}|v1`, () => D('catalog/catalog-publish').publishVersion(dataFs, rid, { ...seedC.input }, { expected: { activeVersionId: null }, mirror: D('catalog/mirror-rtdb').makeRtdbMirror(dataRtdb) }));
    versions[rid] = [v1.versionId];
    if (state !== 'today') {
      const { sourceRefOf, canonicalize } = D('catalog/source-store'); const { buildSourceFromCode } = D('tools/seed-source-store');
      await sourceRefOf(dataFs, rid).set(canonicalize(buildSourceFromCode(rid)));
      const pop = await D('tools/populate-pricing-pair').run({ fs: dataFs, rid, extrasModel: EXTRAS_MODEL[rid], apply: true });
      assert.deepStrictEqual([pop.ok, pop.changes], [true, ['source.extras_model', 'source.structure.weekend_policy']], `premise ${rid}: the populate tool wrote its two source fields`);
      if (state !== 'populated') {
        // the migration publication: by the data tree's publisher, or (migrated_tip) by this tip's
        const byTip = state === 'migrated_tip'; const P = byTip ? Tp : D; const pFs = byTip ? tipFs : dataFs; const pRtdb = byTip ? tipRtdb : dataRtdb;
        const publishFrom = async (src, expected, sha, label) => {
          const { inputs, built } = P('catalog/candidate-validate').buildSourceCandidate(rid, src);
          return withSeededRandom(`${rid}|${label}`, () => P('catalog/catalog-publish').publishVersion(pFs, rid, { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: sha, key_mode: built.key_mode, extras_model: built.extras_model },
            { expected: { activeVersionId: expected }, mirror: P('catalog/mirror-rtdb').makeRtdbMirror(pRtdb) }));
        };
        const src = (await sourceRefOf(dataFs, rid).get()).data();
        const v2 = await publishFrom(src, v1.versionId, 'b5-migrate', 'v2');
        versions[rid].push(v2.versionId);
        // DRIFT (r0 §4): after the migration publication the SOURCE stops stating the model and the policy (the owner's --revert), nothing is
        // published — the active version still carries both, and it alone prices
        if (state === 'drift') { const rv = await D('tools/populate-pricing-pair').run({ fs: dataFs, rid, revert: true, apply: true }); assert.deepStrictEqual([rv.ok, rv.changes.length], [true, 2], `premise ${rid}: the revert removed the two source fields`); }
        if (state === 'rolled_back') await D('catalog/catalog-publish').rollbackVersion(dataFs, rid, v1.versionId, { mirror: D('catalog/mirror-rtdb').makeRtdbMirror(dataRtdb), expected: { activeVersionId: v2.versionId } });
        // ROLLED_PAIRED (advisor 12-08): a third publication (one price moved), then THIS TIP's rollback to the migration version — a
        // target that carries the pair. The active version is v2 again; both trees must answer as on `migrated`.
        if (state === 'rolled_paired') {
          const next = JSON.parse(JSON.stringify(src)); next.items[0].price += 1; if (next.items[0].display && next.items[0].display.price !== undefined) next.items[0].display.price = next.items[0].price;
          const v3 = await publishFrom(next, v2.versionId, 'b5-third', 'v3');
          versions[rid].push(v3.versionId);
          await Tp('catalog/catalog-publish').rollbackVersion(tipFs, rid, v2.versionId, { mirror: Tp('catalog/mirror-rtdb').makeRtdbMirror(tipRtdb), expected: { activeVersionId: v3.versionId } });
        }
      }
    }
    await rtdb.ref(`restaurants/${rid}/identity`).set({ name: rid, phone: '+504', active: true, hub_lat: HUB.lat, hub_lng: HUB.lng, delivery_radius_km: 8, version: 1, hours: HOURS });
    await serve(rid);
  }
  await rtdb.ref('config/redemption_enabled').set(true);
  await rtdb.ref('platform_admins/adminowner').set(true);
  { const r = await post(app.setDeliveryPricing, { expected_policy_version: 0, bands: [{ max_km: 2, cents: 3000 }, { max_km: 5.5, cents: 5000 }, { max_km: 7, cents: 7000 }], limits: [{ rid: 'x_pizza', km: 7 }, { rid: 'la_musa', km: 7 }] }, { Authorization: 'Bearer adminowner' });
    assert.deepStrictEqual([r.status, r.json && r.json.ok], [200, true], `premise: the real delivery-pricing writer saved (${JSON.stringify(r.json).slice(0, 200)})`); }
  await rtdb.ref('platform_config/sdk_pay').set({ available: true, restaurants: { x_pizza: true, la_musa: true } });   // the SDK switch, ON for both (data)
  SDKN = 0;
  for (const rid of ['x_pizza', 'la_musa']) await rtdb.ref(`user_rewards/${UID}/${rid}`).set({ balance: BALANCE[rid], reserved: 0 });
  return versions;
}

// THE WEEKEND MATRIX (PLAN r4 §4), through both order endpoints: a plain dish and a weekend-only one × an order for NOW on a
// weekday / NOW on a weekend day / scheduled for a weekday / scheduled for a weekend day. In an outage state it is the whole run.
async function matrix(out, rid) {
  const m = MENU[rid];
  const wk = m.dishes.find((d) => !d.launcher && m.weekendOnlyCats.has(String(d.cat)));   // where the weekend-only category is pickup-only too, the order is a pickup
  const dishes = [['plain', orderableDish(m)], ...(wk ? [['weekend-only', wk]] : [])];
  for (const [dl, d] of dishes) for (const [wl, when, dow] of [['weekday', WEEKDAY_AT, 3], ['weekend', WEEKEND_AT, 6]]) for (const method of ['cash', 'online']) {
    const pickup = m.pickupOnlyCats.has(String(d.cat)) ? { order_type: 'pickup' } : {};
    const cart = createCart(m); cart.inc(d.key); const s = serialize(cart, m);
    await clean();
    const b = bodyOf(rid, method, s.items, s.items_text, { scheduled_for: when, ...pickup });
    out.cells[`${rid} | ${dl} scheduled ${wl} | ${method}`] = { res: await post(method === 'cash' ? app.createOrder : app.chargeOnlineOrder, b, member()), ...(await stored(b.order_id)) };
    await clean();
    const nowBody = bodyOf(rid, method, s.items, s.items_text, { ...pickup });
    const res = await onDay(dow, () => post(method === 'cash' ? app.createOrder : app.chargeOnlineOrder, nowBody, member()));
    assertRealClock(`after ${rid} | ${dl} now on a ${wl} | ${method}`);   // the NEXT request sees real time
    out.cells[`${rid} | ${dl} now on a ${wl} | ${method}`] = { res, ...(await stored(nowBody.order_id)) };
  }
  // a plain dish as a PICKUP paid by card (advisor 12-07): the order both founders can place while the pickup-only check of a
  // DELIVERY order cannot be read — so each has an order priced and accepted through an outage
  { const d = orderableDish(m); const cart = createCart(m); cart.inc(d.key); const s = serialize(cart, m);
    for (const [wl, dow] of [['weekday', 3], ['weekend', 6]]) {
      await clean(); const b = bodyOf(rid, 'online', s.items, s.items_text, { order_type: 'pickup' });
      const res = await onDay(dow, () => post(app.chargeOnlineOrder, b, member()));
      assertRealClock(`after ${rid} | plain pickup now on a ${wl} | online`);
      out.cells[`${rid} | plain pickup now on a ${wl} | online`] = { res, ...(await stored(b.order_id)) };
    } }
}

async function captureState(state) {
  const [data, health = null] = state.split('@');
  assert.ok(health === null || HEALTH[health], `unknown health state ${health}`);
  const versions = await seed(data);
  assertRealRandom();
  const out = { meta: { random: 'real outside the seed publish' }, cells: {} };
  // a version id is `v-<server millis>-<nonce>`: its millis move with the clock. In the capture each is named by its POSITION in
  // the restaurant's publications (`<x_pizza:v1>`), so the leaf that says WHICH version priced an order is compared exactly.
  const VTOK = []; for (const rid of ['x_pizza', 'la_musa']) versions[rid].forEach((vid, i) => VTOK.push([vid, `<${rid}:v${i + 1}>`]));
  const named = (v) => { let j = JSON.stringify(v); for (const [vid, tok] of VTOK) j = j.split(vid).join(tok); return JSON.parse(j); };
  for (const rid of ['x_pizza', 'la_musa']) {
    const active = (await getActivePointer(fs, rid)).version;
    const vdoc = (await fs.collection('restaurants').doc(rid).collection('versions').doc(active).get()).data() || {};
    const snap = (await fs.collection('restaurants').doc(rid).collection('meta').doc('active_snapshot').get()).data() || {};
    const mir = (await rtdb.ref(`catalog_snapshot/${rid}`).get()).val() || {};
    const prof = (await fs.collection('restaurants').doc(rid).get()).data() || {};
    const carrier = (d) => ({ key_mode: d.key_mode === undefined ? null : d.key_mode, extras_model: d.extras_model === undefined ? null : d.extras_model, weekend_policy: d.weekend_policy === undefined ? null : { authored: d.weekend_policy.authored, keys: (d.weekend_policy.keys || []).length } });
    const keysOf = (d) => Object.keys(d).sort();
    out.meta[rid] = { stored: { record_fields: keysOf(vdoc), snapshot_fields: keysOf(snap), mirror_fields: keysOf(mir), content: [vdoc.menu_hash, vdoc.extras_hash, vdoc.item_count, vdoc.extra_count].map((x) => (x === undefined ? null : x)) },
      active_version: `<${rid}:v${versions[rid].indexOf(active) + 1}>`, record: carrier(vdoc), snapshot: carrier(snap), mirror: carrier(mir), profile: { pricing_key_mode: prof.pricing_key_mode || null, pricing_extras_model: prof.pricing_extras_model || null },
      active_is_first: active === versions[rid][0], versions: versions[rid].length };
    if (health) continue;   // an outage state runs the outage matrix only (below), on a process that has priced nothing yet
    { const pm = await get(app.getPublicMenu, `/menu/${rid}`);
      if (out.meta[rid].record.extras_model !== null) assert.strictEqual(pm.status, 200, `premise ${rid}: the public-menu ENDPOINT of the tree under test serves the active version (${JSON.stringify(pm.json).slice(0, 160)})`);
      out.cells[`${rid} | public menu`] = { status: pm.status, endpoint: pm.json }; }
    const m = MENU[rid];
    for (const [label, cart] of carts(rid)) {
      const s = serialize(cart, m);
      await clean();
      const mq = member();   // the same member quotes and pays by card: the token binds the customer
      const q = withTokenFields(await post(app.quoteOrder, quoteBodyOf(rid, s.items), mq));
      out.cells[`${rid} | ${label} | quoteOrder`] = q;
      await clean();
      const cb = bodyOf(rid, 'cash', s.items, s.items_text);
      out.cells[`${rid} | ${label} | cash`] = { res: await post(app.createOrder, cb, member()), ...(await stored(cb.order_id)) };
      await clean();
      const kb = bodyOf(rid, 'online', s.items, s.items_text, q.json && q.json.quote_token ? { quote_token: q.json.quote_token, expected_net_cents: q.json.net_total_cents } : {});
      out.cells[`${rid} | ${label} | card`] = { res: await post(app.chargeOnlineOrder, kb, mq), ...(await stored(kb.order_id)), charged: CHARGED[CHARGED.length - 1] };
      // a GUEST's app order: cash is refused, the hosted card needs a ticket — the app's own contract, before any pricing
      await clean();
      const gb = bodyOf(rid, 'cash', s.items, s.items_text);
      out.cells[`${rid} | ${label} | guest cash`] = { res: await post(app.createOrder, gb), ...(await stored(gb.order_id)) };
      // the in-app card (placeSdkOrder), by the app's own body builder: an approved placement, the SAME request again (a replay — no
      // second order), and a declined first attempt (the order is created, so it is a placement too). One member per cell.
      for (const [tag, script] of [['approved', [{ outcome: 'approved' }]], ['declined', [{ outcome: 'definitive_decline', code: '05' }]]]) {
        await clean(); SDKN += 1;
        const id = `sdk_261207-${String(100000 + SDKN).padStart(6, '0')}-B5PAR${String(SDKN).padStart(3, '0').replace(/0/g, 'A').replace(/1/g, 'B')}`;
        const base = { ...bodyOf(rid, 'online', s.items, s.items_text), order_id: id };
        const sb = PC.placeBody(base, NEW_CARD, `att_b5pair_${String(SDKN).padStart(10, '0')}`, { guest: false }, null);
        assert.ok(sb, 'premise: the app builds the SDK body');
        const hdr = { Authorization: `Bearer b5sdk_${rid}_${SDKN}`, 'x-client-app': 'orders', 'x-client-deployment': 'orders-app' };
        PSP_CALLS += FAKE.calls.length; FAKE = makeFakePsp({ authorize: script });
        const res = await post(app.placeSdkOrder, sb, hdr);
        const cell = { res, ...(await stored(id)) };
        if (tag === 'approved') cell.again = await post(app.placeSdkOrder, sb, hdr);
        out.cells[`${rid} | ${label} | sdk ${tag}`] = cell;
      }
    }
    await matrix(out, rid);
    {
      // the SAME order sent twice: the second answer is a replay, never a second placement
      { const cart = createCart(m); cart.inc(orderableDish(m).key); const s = serialize(cart, m); await clean();
        const b = bodyOf(rid, 'cash', s.items, s.items_text); const mm = member(); const first = await post(app.createOrder, b, mm); const again = await post(app.createOrder, b, mm);
        out.cells[`${rid} | same order twice | cash`] = { res: first, again, ...(await stored(b.order_id)) }; }
    }
    // rewards — the order FORM's own flow (the only writer of a redemption): its reward from its picker, its cart, its whole order.
    // quoteRedemption with the page's own quote items, then the redeemed cash order and the redeemed card order
    {
      const d = configurable(m) || orderableDish(m); const ex = m.extrasFor(d.key); const auth = { 'x-firebase-id-token': UID };
      for (const method of ['cash', 'online']) {
        await rtdb.ref(`user_rewards/${UID}/${rid}`).set({ balance: BALANCE[rid], reserved: 0 });
        await clean();
        const { order, quoteItems } = await oldBody(rid, async (w, settle) => {
          w.chg(d.id, 2); await settle();
          if (ex.length) { w.openDetailModal(d.id); await settle(); if (rid === 'x_pizza') w.toggleDetailExtra(String(ex[0].id), d.id, 0); else w.chgDetailExtra(String(ex[0].id), d.id, 1); await settle(); w.closeDetailModal(); await settle(); }
        }, { method, redeem: true });
        const qr = withTokenFields(await post(app.quoteRedemption, { restaurant_id: rid, items: quoteItems, redeem: order.redeem }, auth));
        out.cells[`${rid} | reward | quoteRedemption | ${method}`] = qr;
        const b = { ...order, ...(qr.json && qr.json.quote_token ? { quote_token: qr.json.quote_token, expected_net_cents: qr.json.net_total_cents } : {}) };
        const res = await post(method === 'cash' ? app.createOrder : app.chargeOnlineOrder, b, auth);
        out.cells[`${rid} | reward | ${method}`] = { res, ...(await stored(b.order_id)), wallet: (await rtdb.ref(`user_rewards/${UID}/${rid}`).get()).val() };
      }
    }
    // the OLD live page's body for a configured cart, through cash createOrder
    {
      const d = configurable(m) || orderableDish(m); const ex = m.extrasFor(d.key);
      const ob = await oldBody(rid, async (w, settle) => {
        w.chg(d.id, 2); await settle();
        if (ex.length) {
          w.openDetailModal(d.id); await settle();
          if (rid === 'x_pizza') w.toggleDetailExtra(String(ex[0].id), d.id, 0); else w.chgDetailExtra(String(ex[0].id), d.id, 2);
          await settle(); w.closeDetailModal(); await settle();
        }
      });
      await clean();
      out.cells[`${rid} | old form | cash`] = { res: await post(app.createOrder, ob), ...(await stored(ob.order_id)) };
    }
    // an 86'd item (its availability key is the PRICED key), and a line no table knows
    {
      const p = orderableDish(m); const cart = createCart(m); cart.inc(p.key); const s = serialize(cart, m);
      const priced = rid === 'la_musa' ? s.items[0].id : s.items[0].name;   // today's rule, written out: what the 86 gate must read
      await rtdb.ref(`restaurants/${rid}/item_availability/${availKey(priced)}`).set({ available: false });
      await clean();
      const b86 = bodyOf(rid, 'cash', s.items, s.items_text);
      out.cells[`${rid} | 86 | cash`] = { res: await post(app.createOrder, b86, member()), ...(await stored(b86.order_id)) };
      await rtdb.ref(`restaurants/${rid}/item_availability`).remove();
      await clean();
      // HOSTILE input, not a writer's body: a real line with every identifier replaced by one no table knows
      const bad = bodyOf(rid, 'cash', [{ ...s.items[0], id: 'b5_ghost', name: 'B5 Ghost', ...(s.items[0].dish_id !== undefined ? { dish_id: 'B5GHOST000' } : {}), ...(s.items[0].item_key !== undefined ? { item_key: 'B5GHOST000' } : {}) }], '1x B5 Ghost');
      out.cells[`${rid} | unknown line | cash`] = { res: await post(app.createOrder, bad, member()), ...(await stored(bad.order_id)) };
      // KEYED and RENAMED lines (r4 §8), both writers: the app's own line with only its held key (the legacy field that prices today
      // removed), and the same line under another label (a dish renamed since the customer's page loaded)
      const L = s.items[0]; assert.ok(typeof L.item_key === 'string' && L.item_key, `premise ${rid}: the app's line holds its item_key`);
      const legacyField = rid === 'la_musa' ? 'id' : 'name';   // today's rule, written out
      const keyed = { ...L }; delete keyed[legacyField]; const renamed = { ...L, name: 'B5 Renombrado' };
      for (const [tag, line] of [['keyed line', keyed], ['renamed line', renamed]]) for (const method of ['cash', 'online']) {
        await clean(); const b = bodyOf(rid, method, [line], s.items_text);
        out.cells[`${rid} | ${tag} | ${method}`] = { res: await post(method === 'cash' ? app.createOrder : app.chargeOnlineOrder, b, member()), ...(await stored(b.order_id)) };
      }
      // HOSTILE input (r4 §8), not a writer's body: the app's configured line, malformed one way at a time
      const dc = configurable(m) || p; const cc = createCart(m); cc.add(dc.key, m.extrasFor(dc.key).slice(0, 1).map((e) => e.key), 1); const sc = serialize(cc, m); const X = sc.items[0];
      assert.ok(Array.isArray(X.extras) && X.extras.length === 1, `premise ${rid}: the app's configured line carries one extra`);
      const hostile = [['the same line twice', [X, X]], ['a duplicated extra', [{ ...X, extras: [X.extras[0], X.extras[0]] }]], ['extras not a list', [{ ...X, extras: 'x' }]],
        ['quantity zero', [{ ...X, qty: 0 }]], ['an extra at quantity 99', [{ ...X, extras: [{ ...X.extras[0], qty: 99 }] }]], ['an extra with no identifier', [{ ...X, extras: [{ qty: 1 }] }]]];
      for (const [tag, items] of hostile) for (const method of (tag === 'a duplicated extra' ? ['cash', 'online'] : ['cash'])) {
        await clean(); const b = bodyOf(rid, method, JSON.parse(JSON.stringify(items)), sc.items_text);
        out.cells[`${rid} | hostile: ${tag} | ${method}`] = { res: await post(method === 'cash' ? app.createOrder : app.chargeOnlineOrder, b, member()), ...(await stored(b.order_id)) };
      }
    }
  }
  if (health) {
    // THE OUTAGE MATRIX on a process that has priced nothing: the planted outage is on for exactly these requests
    FAULT.hits = 0; for (const k of Object.keys(WARNED)) delete WARNED[k];
    FAULT.on = HEALTH[health];
    try {
      for (const rid of ['x_pizza', 'la_musa']) {
        if (health === 'gate_fail') {   // «a warm instance»: one order first (priced; its gate read already fails), not part of the matrix
          const m = MENU[rid]; const c = createCart(m); c.inc(orderableDish(m).key); const sw = serialize(c, m); await clean();
          const w = await post(app.createOrder, bodyOf(rid, 'cash', sw.items, sw.items_text), member());
          out.meta[rid].warm_up = { status: w.status, error: (w.json && w.json.error) || null };
        }
        await matrix(out, rid);
      }
    } finally { FAULT.on = null; }
    out.meta.health = { fault: health, failed_reads: FAULT.hits, warned: { ...WARNED } };
  } else {
    // A DRAFT THAT STATES THE MODEL, saved through the save handler of the tree under test (r4 §6): where the source is populated,
    // the editor's draft carries the model and the statement. The base refuses it; the tip saves it. LAST, so nothing above saw it.
    for (const rid of ['x_pizza', 'la_musa']) {
      const PRq = req('catalog/publish-request'); const cur = await PRq.readDraftFrom(fs, rid).catch(() => null);
      if (!cur || !cur.source || cur.source.extras_model === undefined) { out.meta[rid].draft_save = null; continue; }
      const DEC = (() => { const src = fsys.readFileSync(path.join(FN, 'portal/functions.js'), 'utf8'); const mm = src.match(/function decodeUpdateTimeForEdit\(v\) \{[\s\S]*?\n\}/); assert.ok(mm, 'premise: the tree defines decodeUpdateTimeForEdit');
        return new Function('FirestoreTimestamp', `${mm[0]}; return decodeUpdateTimeForEdit;`)(require(require.resolve('firebase-admin/firestore', { paths: [FN] })).Timestamp); })();
      const deps = { db: fs, authorize: async () => ({ ok: true, uid: 'ownerA', role: 'owner', actor: 'o@x.hn' }), readActiveBuilt: (r) => PRq.readActiveBuiltFrom(fs, r), toPrecondition: DEC, addProduct: req('catalog/add-product-io').addProductIo({ fs, rtdb }) };
      const r = await req('catalog/edit-catalog-handler').editCatalogCore(deps, { restaurantId: rid, source: JSON.parse(JSON.stringify(cur.source)), baseSourceUpdateTime: cur.updateTime }, {});
      out.meta[rid].draft_save = { status: r.status, error: (r.body && r.body.error) || null };
    }
  }
  // EVERYTHING THE STATE WROTE on the money paths (advisor 12-08): the rows under each root and every charge call, counted at the
  // end — a state whose version has no pair must leave all of them at zero, whatever each response said.
  { const count = async (root) => { const v = (await rtdb.ref(root).get()).val(); return v && typeof v === 'object' ? Object.keys(v).length : 0; };
    out.meta.writes = { orders: await count('orders'), payment_attempts: await count('payment_attempts'), ledger_alloc: await count('ledger_alloc'), payment_sdk: await count('payment_sdk'),
      hosted_charges: CHARGED.length, psp_calls: PSP_CALLS + FAKE.calls.length }; }
  assertRealClock('at the end of the state'); out.meta.clock = 'real outside a now-on-a-day request';
  out.cells = named(out.cells);
  assert.ok(!/"v-\d{10,}-[0-9a-f]{12}"/.test(JSON.stringify(out.cells)), 'premise: every version id in the capture is one this state published (an unknown one would be a stale cache)');
  return out;
}

(async () => {
  const result = { fn: FN, states: {} };
  assert.strictEqual(STATES.length, 1, 'one state per process (the parent above splits a list)');
  for (const st of STATES) { result.states[st] = await captureState(st); console.log(`  captured ${st}: ${Object.keys(result.states[st].cells).length} cells`); }
  fsys.writeFileSync(OUT, JSON.stringify(result, null, 1));
  console.log(`b5-pricing-pair capture: OK (${STATES.join(', ')}) → ${OUT}`);
  process.exit(0);
})().catch((e) => { console.error('b5-pricing-pair capture FAILED:', e); process.exit(1); });
