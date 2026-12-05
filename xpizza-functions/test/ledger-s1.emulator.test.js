'use strict';
// LEDGER S1 (PLAN-5f-ledger-shadow-s1-r3 §1) — the CASH sites end to end through the REAL createOrder on the emulator (the real Firebase
// writer: an invalid value would reject the whole multi-path update):
//   S1-FORMS-ABSENT  a plain FORM pickup in cash (every optional absent) is written exactly as today AND carries ledger_alloc/{id}
//   S1-CASH          an APP delivery in cash: ledger_alloc carries mode app, the envío components and the order's totals
//   S1-NO-DIVERGE    two CONCURRENT creates for one order id (different carts): the stored ledger_alloc is the snapshot of the STORED order
//                    (they ride one multi-path update — last writer wins for both together; concurrent create = the demoted backlog item)
//   S1-MISMATCH      a request priced as direct but carrying the app deployment header ⇒ mismatch true (a hand-made request)
//   S1-RULES         no client role reads or writes ledger_alloc
// The card sites run over the honest model (ledger/ledger-s1-sites.test.js). Run: npm run test:ledger-s1
require('./_emulator-required')('database', 'firestore');
const assert = require('assert');
const http = require('http');
const express = require('express');
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
process.env.MAKE_SECRET = process.env.MAKE_SECRET || 'ls1-secret';
process.env.QUOTE_TOKEN_SECRET = process.env.QUOTE_TOKEN_SECRET || 'ls1-quote-secret';
const stub = (rel, exportsOf) => { const p = require.resolve(rel); const real = require(rel); require.cache[p] = { id: p, filename: p, loaded: true, children: [], paths: [], exports: exportsOf(real) }; };
stub('../whatsapp', (r) => ({ ...r, isEnabledForRestaurant: async () => false, sendMessage: async () => ({ ok: true }) }));
stub('firebase-admin/auth', (r) => ({ ...r, getAuth: () => ({ verifyIdToken: async (t) => ({ uid: String(t), customer: true }) }) }));
const app = require('../index.js');
const admin = require('firebase-admin');
const rtdb = admin.database();
const fs = admin.firestore();
const { publishVersion } = require('../catalog/catalog-publish');
const { buildPublishCandidate } = require('../tools/publish-version');
const LA = require('../ledger/alloc-snapshot');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

function post(handler, body, hdr = {}) {
  return new Promise((resolve, reject) => {
    const w = express(); w.use(express.json()); w.use(handler);
    const s = http.createServer(w).listen(0, '127.0.0.1', async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${s.address().port}/`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.MAKE_SECRET}`, ...require('./_app-request').forBody(body, hdr) }, body: JSON.stringify(body) });
        const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (_) {}
        s.close(() => resolve({ status: r.status, json: j, text: t }));
      } catch (e) { s.close(() => reject(e)); }
    });
  });
}
async function wipe() {
  assert.match(rtdb.ref().toString(), /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\//, '🔴 refusing to wipe: not the RTDB emulator');
  assert.match(String(process.env.FIRESTORE_EMULATOR_HOST || ''), /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/, '🔴 refusing to wipe: Firestore is not the emulator');
  for (const c of await fs.listCollections()) await fs.recursiveDelete(c);
  await rtdb.ref().remove();
}
const OPENH = { open: true, start: '00:00', end: '24:00' };
const HOURS = { sun: OPENH, mon: OPENH, tue: OPENH, wed: OPENH, thu: OPENH, fri: OPENH, sat: OPENH };
const HUB = { lat: 14.1, lng: -87.2 };
const RID = 'x_pizza';
let PH = 0; const phone = () => `9955${String(PH += 1).padStart(4, '0')}`;
const clean = async () => { await rtdb.ref('rate_limits').remove(); await rtdb.ref('recent_order_content').remove(); };
const LINE = { name: 'Margherita', qty: 1, price: 0 };
const body = ({ type = 'pickup', app: isApp = false, id = null, qty = 1, method = 'cash' } = {}) => ({
  restaurant_id: RID, order_id: id || `ls1_${PH}_${Date.now()}`, customer_name: 'Ledger S1', customer_phone: phone(), customer_email: 'ls1@example.com',
  items_text: `${qty}x ${LINE.name}`, order_type: type, payment_method: method, items: [{ ...LINE, qty }],
  ...(type === 'delivery' ? { lat: HUB.lat + 1 / 111.195, lng: HUB.lng, address_detected: 'Col. Prueba', address_details: 'Casa 1', pin_confirmed: true } : {}),
  ...(isApp ? { entry_mode: 'app' } : {}) });
const APP_HDR = { 'x-client-app': 'capp', 'x-client-deployment': 'orders-app', 'x-client-build': '1', 'x-client-compat': '1' };
const read = async (p) => (await rtdb.ref(p).get()).val();
// RTDB keeps no null leaf (and no empty object): the stored form of a snapshot
const stored = (v) => { if (v === null || typeof v !== 'object') return v; if (Array.isArray(v)) return v.map(stored); const o = {}; for (const [k, x] of Object.entries(v)) { const y = stored(x); if (y !== null && !(typeof y === 'object' && !Object.keys(y).length)) o[k] = y; } return o; };

(async () => {
  await wipe();
  await fs.collection('restaurants').doc(RID).set({ name: RID, pricing_key_mode: 'name', active: true, schema_version: 2 });
  const seed = buildPublishCandidate(RID, { activeVersionId: null }, { source_sha: 'ls1-seed' });
  await publishVersion(fs, RID, seed.input, { expected: { activeVersionId: null }, mirror: require('../catalog/mirror-rtdb').makeRtdbMirror(rtdb) });
  await rtdb.ref(`restaurants/${RID}/identity`).set({ name: RID, phone: '+504', active: true, hub_lat: HUB.lat, hub_lng: HUB.lng, delivery_radius_km: 8, version: 1, hours: HOURS });

  {   // S1-FORMS-ABSENT
    await clean(); const b = body();
    const r = await post(app.createOrder, b);
    assert.strictEqual(r.status, 200, `🔴 S1-FORMS-ABSENT: the plain form order succeeds (${r.text.slice(0, 200)})`);
    const o = await read(`orders/${b.order_id}`); const a = await read(`ledger_alloc/${b.order_id}`);
    assert.ok(o && a, '🔴 S1-FORMS-ABSENT: order and snapshot both written');
    assert.deepStrictEqual(a, stored(LA.snapshotOf(o, LA.modeOf({ body: b, clientHdr: {} }), a.lines || null)), '🔴 S1-FORMS-ABSENT: the snapshot is the stored order\'s');
    assert.deepStrictEqual([a.mode, a.mismatch, a.order_type, a.payment_method, 'tip_cents' in a, 'offer' in a], ['direct', false, 'pickup', 'cash', false, false]);
  }
  ok('S1-FORMS-ABSENT: a plain form pickup in cash is accepted as today and carries ledger_alloc (absent optionals not stored)');

  {   // S1-CASH (app delivery, priced)
    await rtdb.ref('platform_config/delivery_pricing').set({ policy_version: 1, bands: [{ max_km: 7, cents: 3000 }], restaurants: {} });
    await clean(); const b = body({ type: 'delivery', app: true });
    // a signed-in MEMBER (guests are card-only: guest_cash_not_allowed, owner 10-27) — the stubbed verifyIdToken makes the token the uid
    const r = await post(app.createOrder, b, { ...APP_HDR, 'x-firebase-id-token': 'ls1member' });
    assert.strictEqual(r.status, 200, `🔴 S1-CASH (${r.text.slice(0, 200)})`);
    const o = await read(`orders/${b.order_id}`); const a = await read(`ledger_alloc/${b.order_id}`);
    assert.deepStrictEqual(a, stored(LA.snapshotOf(o, LA.modeOf({ body: b, clientHdr: { app: 'capp', deployment: 'orders-app' } }), a.lines || null)), '🔴 S1-CASH: the snapshot is the stored order\'s');
    assert.deepStrictEqual([a.mode, a.mismatch, a.envio.delivery_cents, a.total_cents, a.evidence.client_deployment], ['app', false, 3000, o.total_cents, 'orders-app']);
    await rtdb.ref('platform_config/delivery_pricing').remove();
  }
  ok('S1-CASH: an app delivery in cash — ledger_alloc mode app, the envío and the totals of the stored order, the header evidence');

  {   // S1-NO-DIVERGE
    await clean(); const id = `ls1_nd_${Date.now()}`;
    const [r1, r2] = await Promise.all([post(app.createOrder, body({ id, qty: 1 })), post(app.createOrder, body({ id, qty: 3 }))]);
    assert.ok([r1.status, r2.status].includes(200), `premise: at least one create landed (${r1.status} ${r2.status})`);
    const o = await read(`orders/${id}`); const a = await read(`ledger_alloc/${id}`);
    assert.strictEqual(a.total_cents, o.total_cents, '🔴 S1-NO-DIVERGE: the stored snapshot is the stored order\'s, whichever write landed last');
    assert.deepStrictEqual([a.food.subtotal_cents, a.food.tax_cents], [o.subtotal_cents, o.tax_cents], '🔴 S1-NO-DIVERGE: components too');
  }
  ok('S1-NO-DIVERGE: two concurrent creates for one id — ledger_alloc always equals the stored order (one multi-path update)');

  {   // S1-MISMATCH (entry-mode r1: the server resolves the mode, so «priced as a form while claiming the app» can no longer be stored)
    // (a) a form-shaped body under the APP deployment header is an APP order now: an app pickup paid in cash is refused, nothing is written
    await clean(); const b = body();
    const r = await post(app.createOrder, b, { ...APP_HDR, 'x-firebase-id-token': 'ls1member' });
    assert.deepStrictEqual([r.status, r.json && r.json.error], [400, 'pickup_card_only'], `🔴 S1-MISMATCH (a): the app header makes it an app order (${r.text.slice(0, 200)})`);
    assert.deepStrictEqual([await read(`orders/${b.order_id}`), await read(`ledger_alloc/${b.order_id}`)], [null, null], '🔴 S1-MISMATCH (a): no order and no snapshot — the old direct + app-header snapshot cannot exist');
    // (b) the mismatch the ledger still records: an order that says it is the app (the body marker) while carrying a FORM deployment header
    await rtdb.ref('platform_config/delivery_pricing').set({ policy_version: 1, bands: [{ max_km: 7, cents: 3000 }], restaurants: {} });
    await clean(); const m = body({ type: 'delivery', app: true });
    const formDep = require('../platform-manifest').PLATFORM.sites.deployments.find((d) => d.app === 'orders' && d.context === RID).id;   // this restaurant's own legacy form deployment, from the manifest
    const rm = await post(app.createOrder, m, { 'x-client-app': 'orders', 'x-client-deployment': formDep, 'x-client-build': '1', 'x-client-compat': '1', 'x-firebase-id-token': 'ls1member' });
    assert.strictEqual(rm.status, 200, `S1-MISMATCH (b): ${rm.text.slice(0, 200)}`);
    const am = await read(`ledger_alloc/${m.order_id}`);
    assert.deepStrictEqual([am.mode, am.mismatch, am.evidence.client_deployment], ['app', true, formDep], '🔴 S1-MISMATCH (b): app pricing under a form deployment header is marked mismatch');
    await rtdb.ref('platform_config/delivery_pricing').remove();
  }
  ok('S1-MISMATCH: an app-header request is priced as the app (a cash pickup refused, nothing stored); app pricing under a form deployment header is marked mismatch (the ledger quarantines it)');

  // ── PAYOUTS S8b-L (PLAN r5): the CASH writers' lines, through the REAL createOrder ──
  const MPR = require('../menu-pricing');
  // the tables the handler prices from: the REAL catalog reader + pricing resolver over the seeded catalog (as item-s3-rename / keymode-publish)
  const tablesNow = async () => require('../catalog/pricing-tables').createPricingResolver({ reader: require('../catalog/catalog').createCatalogReader({ getRestaurantDocs: (r) => require('../catalog/catalog-firestore').getRestaurantDocs(fs, r) }), alarm: () => {} }).getPricingTables(RID);
  const ALN = require('../ledger/alloc-lines');   // pricedLinesOf lives here (advisor 12-04); linesFor reads the export at call time
  const slotAt = () => { const now = Date.now(); for (let k = 2; k < 400; k += 1) { const t = Math.ceil((now + k * 15 * 60000) / (15 * 60000)) * 15 * 60000; if (require('../scheduled-orders').validateScheduledFor(HOURS, t, now, 'pickup').valid) return t; } throw new Error('no valid slot'); };
  // the stored RTDB root with times (≥ 2020 epoch ms) normalised and every ledger snapshot's `lines` removed: the ONLY permitted difference
  const norm = (v) => JSON.parse(JSON.stringify(v, (k, x) => {
    if (typeof x === 'number' && x > 1.5e12) return 'T';
    if (x && typeof x === 'object' && !Array.isArray(x) && x.ledger_alloc) { const la = {}; for (const [id, s] of Object.entries(x.ledger_alloc)) { const { lines, ...r } = s; la[id] = r; } return { ...x, ledger_alloc: la }; }   // eslint-disable-line no-unused-vars
    return x;
  }));
  {   // S8b-L S1-LINES: a cash ASAP order and a cash HELD (scheduled) order freeze the priced, catalog-labelled lines
    const label = MPR.labelsOfTables(await tablesNow())[LINE.name];
    assert.ok(typeof label === 'string' && label, 'premise: the seeded catalog labels the item');
    for (const held of [false, true]) {
      await clean(); const b = { ...body({ qty: 2 }), ...(held ? { scheduled_for: slotAt() } : {}) };
      const r = await post(app.createOrder, b);
      assert.strictEqual(r.status, 200, `S1-LINES premise (${held ? 'held' : 'asap'}): ${r.text.slice(0, 200)}`);
      const o = await read(`orders/${b.order_id}`); const a = await read(`ledger_alloc/${b.order_id}`);
      assert.ok(!held || o.status === 'scheduled' || o.scheduled_for, 'premise: the held path wrote a scheduled order');
      assert.deepStrictEqual([a.v, a.lines], [2, [{ qty: 2, description: label, line_gross_cents: o.total_cents, item_key: LINE.name }]], `🔴 S1-LINES: the ${held ? 'held' : 'asap'} cash order freezes its priced, catalog-labelled lines`);
    }
  }
  ok('S1-LINES: a cash ASAP and a cash HELD order freeze v2 snapshots with the priced, catalog-labelled lines');

  const real = ALN.pricedLinesOf;
  const withPricer = async (fake, fn) => { ALN.pricedLinesOf = fake; try { return await fn(); } finally { ALN.pricedLinesOf = real; } };
  {   // LINES-BIND-DRIFT (L3, #617-1): an INJECTED pricer drift — schema-valid, labelled lines, ONE line +100 cents ⇒ the binding nulls them
    await clean(); const b = body({ qty: 2 });
    const r = await withPricer((...a) => { const p = real(...a); return p.lines ? { lines: p.lines.map((l, i) => (i === 0 ? { ...l, line_gross_cents: l.line_gross_cents + 100 } : l)), why: null } : p; }, () => post(app.createOrder, b));
    assert.strictEqual(r.status, 200, `LINES-BIND-DRIFT premise: ${r.text.slice(0, 200)}`);
    const a = await read(`ledger_alloc/${b.order_id}`);
    assert.deepStrictEqual([a.v, a.mode !== 'unknown', a.lines], [2, true, undefined], '🔴 LINES-BIND-DRIFT: Σ disagrees ⇒ lines null');
  }
  ok('LINES-BIND-DRIFT: a drifted line (+100) through the real cash writer ⇒ the snapshot keeps no lines (the order is written as always)');

  {   // LINES-FAIL-EQUIV (cash ASAP + held, R3): a throwing pricer vs the real one, SAME request from the SAME starting root ⇒ the COMPLETE
      // RTDB root and the HTTP body identical, except the snapshot's `lines` (never FALLBACK, never a refusal)
    for (const held of [false, true]) {
      await clean(); const b = { ...body({ qty: 2 }), ...(held ? { scheduled_for: slotAt() } : {}) };
      const R0 = (await rtdb.ref().get()).val();
      const ra = await withPricer(() => { throw new Error('boom'); }, () => post(app.createOrder, b));
      const A = (await rtdb.ref().get()).val();
      await rtdb.ref().set(R0);
      const rb = await post(app.createOrder, b);
      const B = (await rtdb.ref().get()).val();
      assert.ok(A.ledger_alloc[b.order_id].lines === undefined && Array.isArray(B.ledger_alloc[b.order_id].lines) && A.ledger_alloc[b.order_id].mode !== 'unknown', `premise (${held ? 'held' : 'asap'}): one run without lines (not FALLBACK), one with`);
      // each run mints its OWN random tracking token (the one legitimate per-request difference): that run's token — from its own
      // stored order — is replaced by one placeholder wherever it occurs (values AND keys); every other byte stays compared. A held
      // (scheduled) order carries no token at all (index.js: scheduled orders have no tracking_token) ⇒ nothing is replaced for it
      const tokOf = (root) => (root && root.orders && root.orders[b.order_id] && root.orders[b.order_id].tracking_token) || null;
      const tokA = tokOf(A); const tokB = tokOf(B);
      assert.ok(tokA === null && tokB === null ? held : (typeof tokA === 'string' && tokA.length >= 8 && typeof tokB === 'string' && tokB.length >= 8 && tokA !== tokB), `premise (${held ? 'held' : 'asap'}): each run has its own tracking token (asap), or neither has one (held)`);
      const untok = (v, t) => (t === null ? v : JSON.parse(JSON.stringify(v).split(t).join('<TOKEN>')));
      assert.deepStrictEqual([norm(untok(A, tokA)), ra.status, norm(untok(ra.json, tokA))], [norm(untok(B, tokB)), rb.status, norm(untok(rb.json, tokB))], `🔴 LINES-FAIL-EQUIV: never FALLBACK — the ${held ? 'held' : 'asap'} cash writes identical`);
    }
  }
  ok('LINES-FAIL-EQUIV (cash ASAP + held): a lines failure changes nothing but the snapshot\'s lines — the whole RTDB root and the answer identical');

  {   // S1-RULES
    const { initializeTestEnvironment, assertFails } = require('@firebase/rules-unit-testing');
    const RULES = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'xpizza-reference', 'database.rules.json'), 'utf8');
    const env = await initializeTestEnvironment({ projectId: 'demo-ls1', database: { rules: RULES } });
    try {
      await env.withSecurityRulesDisabled(async (c) => { await c.database().ref('ledger_alloc/o1').set({ v: 1, mode: 'direct' }); await c.database().ref('dispatchers/d1').set(true); });
      for (const c of [env.unauthenticatedContext(), env.authenticatedContext('u1', { customer: true }), env.authenticatedContext('d1'), env.authenticatedContext('h1', { handheld: true })]) {
        await assertFails(c.database().ref('ledger_alloc/o1').get()); await assertFails(c.database().ref('ledger_alloc').get());
        await assertFails(c.database().ref('ledger_alloc/o1').set({ v: 1 })); await assertFails(c.database().ref('ledger_alloc/o2').set({ v: 1 }));
      }
    } finally { await env.cleanup(); }
  }
  ok('S1-RULES: anonymous, a customer, a dispatcher and a handheld are denied read / write / create on ledger_alloc');
  console.log(`ledger-s1(emulator): OK (${n})`);
  process.exit(0);
})().catch((e) => { process.stderr.write(`ledger-s1(emulator): FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });
