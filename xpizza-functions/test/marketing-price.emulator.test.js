'use strict';
// PLAN-5f-marketing-price r0 (APPROVED 2026-11-14) step 1 — a restaurant offer through the REAL handlers on the emulator:
//   the catalog published through the real path (x_pizza = the platform-factura restaurant; THIRD = the synthetic, non-factura brand),
//   offers by 3a's REAL cores (marketingOfferSaveCore → SetStateCore) on the emulator RTDB, carts by the REAL capp modules
//   (capp-cart → capp-serialize), quoteOrder → createOrder / chargeOnlineOrder (the hosted PixelPay call stubbed: its AMOUNT recorded).
//   E1 OFF: offers switched off ⇒ the quote response and the stored order are those of a world with no offer at all
//   E2 cash: quote total_cents = the GROSS cart (the capp's compare); net discounted; the stored total = the net; order.offer frozen;
//      the rebaja on the platform-factura restaurant, none on THIRD; the summary foots with a «Descuento» line
//   E3 card: the captured PixelPay amount × 100 = the quoted discounted net; the pending record carries the offer
//   E4 envío offer: the fee waived on the stored order, promo_discount_cents = the fee, delivery_discount_funder 'restaurant'
//   E5 the offer paused between quote and order ⇒ 409 offer_changed, NOTHING written
//   E6 a legacy-form order (no entry_mode 'app') ⇒ no offer
// Run: npm run test:marketing-price
require('./_emulator-required')('database', 'firestore');

const assert = require('assert');
const http = require('http');
const path = require('path');
const express = require('express');
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
process.env.MAKE_SECRET = process.env.MAKE_SECRET || 'mkt-price-secret';
process.env.QUOTE_TOKEN_SECRET = process.env.QUOTE_TOKEN_SECRET || 'mkt-price-quote-secret';
process.env.OTP_SALT = process.env.OTP_SALT || 'c'.repeat(40);
process.env.RECON_SECRET = process.env.RECON_SECRET || 'mkt-price-recon';   // E12: the dispatcher's abandon (resolveManualReconciliation)
const stub = (rel, exportsOf) => { const p = require.resolve(rel); const real = require(rel); require.cache[p] = { id: p, filename: p, loaded: true, children: [], paths: [], exports: exportsOf(real) }; };
const CHARGED = [];
stub('../whatsapp', (r) => ({ ...r, isEnabledForRestaurant: async () => false, sendMessage: async () => ({ ok: true }) }));
stub('../pixelpay-hosted', (r) => ({ ...r, createHostedCharge: async (q) => { CHARGED.push(Number(q.amountLempiras)); return { ok: true, url: `https://pay.test/${q.pixelpayOrderId}` }; } }));
stub('firebase-admin/auth', (r) => ({ ...r, getAuth: () => ({ verifyIdToken: async (t) => ({ uid: String(t), customer: true }) }) }));

// E13: the SDK placement's provider is the fake adapter (the SDK suites' recipe) — every call recorded, none expected here
const { makeAdapter } = require('../payments/sdk/psp-adapter');
const { makeFakePsp } = require('../payments/sdk/fake-adapter');
const FAKE = makeFakePsp({});
stub('../payments/sdk/deps', (r) => ({ ...r, productionDeps: (db) => ({ ...r.productionDeps(db), psp: makeAdapter(FAKE.impl), ppNamespace: 'sandbox' }) }));
const PC = require(path.join(__dirname, '..', '..', 'customer-app', 'capp-pay-card.js'));

const app = require('../index.js');
const admin = require('firebase-admin');
const rtdb = admin.database();
const fs = admin.firestore();
const ROOT = path.join(__dirname, '..', '..');
const { adaptMenu } = require(path.join(ROOT, 'customer-app/capp-menu.js'));
const { createCart } = require(path.join(ROOT, 'customer-app/capp-cart.js'));
const { serialize } = require(path.join(ROOT, 'customer-app/capp-serialize.js'));
const { publishVersion } = require('../catalog/catalog-publish');
const { buildPublishCandidate } = require('../tools/publish-version');
const { makeRtdbMirror } = require('../catalog/mirror-rtdb');
const { makeRtdbMirrorReader } = require('../catalog/snapshot-fallback');
const { buildPublicMenu } = require('../catalog/public-menu');
const { publishThirdBrand, THIRD } = require('../contract/third-brand');
const { orderBreakdownCents } = require('../order-money');
const R = require('../access/roster');
const CFG = require('../marketing/config');
const C = require('../marketing/offers-core');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('marketing-price(emulator): FAILED — exited without completing'); process.exitCode = 1; } });

function post(handler, body, bearer = process.env.MAKE_SECRET) {
  return new Promise((resolve, reject) => {
    const w = express(); w.use(express.json()); w.use(handler);
    const s = http.createServer(w).listen(0, '127.0.0.1', async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${s.address().port}/`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}`, ...require('./_app-request').forBody(body, {}) }, body: JSON.stringify(body) });
        const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (_) {}
        s.close(() => resolve({ status: r.status, json: j, text: t }));
      } catch (e) { s.close(() => reject(e)); }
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
const HUB = { lat: 14.1, lng: -87.2 };
const PIN = { lat: HUB.lat + 1 / 111.195, lng: HUB.lng };   // 1 km → the first band (L 30)
const FEE = 3000;
const clean = async () => { await rtdb.ref('rate_limits').remove(); await rtdb.ref('recent_order_content').remove(); };
let PH = 0; const phone = () => `9966${String(PH += 1).padStart(4, '0')}`;
let OID = 0; const oid = (tag) => `mkp_${tag}_${OID += 1}`;
const OWNER = 'ownerMkp1';
const MENU = {};

const bodyOf = (rid, method, s, extra = {}) => ({ restaurant_id: rid, order_id: oid(`${rid}_${method}`), customer_name: 'Mkt', customer_phone: phone(), customer_email: 'm@example.com',
  order_type: 'delivery', payment_method: method, lat: PIN.lat, lng: PIN.lng, pin_confirmed: true, address_detected: 'Calle', address_details: 'portón',
  items: s.items, items_text: s.items_text, entry_mode: 'app', ...extra });
const quote = (rid, items, extra = {}) => post(app.quoteOrder, { restaurant_id: rid, items, mode: 'delivery', pin: { ...PIN, confirmed: true }, entry_mode: 'app', ...extra });
const order = async (id) => (await rtdb.ref(`orders/${id}`).get()).val();
const strip = (j) => { const o = { ...j }; delete o.quote_token; return o; };

// offers by 3a's REAL cores on the emulator RTDB
const offerDeps = () => ({ db: rtdb, verifyIdToken: async (t) => { if (t !== `t-${OWNER}`) throw new Error('bad token'); return { uid: OWNER }; }, now: () => Date.now(),
  readMirror: makeRtdbMirrorReader(rtdb), readCategoryMenu: async () => { throw new Error('no category offers here'); } });
const oreq = (rid, body) => ({ method: 'POST', body: { rid, ...body }, get: (h) => (h === 'authorization' ? `Bearer t-${OWNER}` : undefined) });
async function publish(rid, o) {
  const offer = { name: 'Oferta', audience: 'all', branches: [rid], schedule: { start: Date.now(), end: Date.now() + 30 * 86400000, days: [0, 1, 2, 3, 4, 5, 6] }, ...o };
  const s = await C.marketingOfferSaveCore(offerDeps(), oreq(rid, { expected_rev: 0, offer }));
  assert.strictEqual(s.status, 200, `premise: saved (${JSON.stringify(s.body)})`);
  const m = await C.marketingOfferSetStateCore(offerDeps(), oreq(rid, { offer_id: s.body.offer.id, to: 'active', expected_rev: 1 }));
  assert.strictEqual(m.status, 200, `premise: published (${JSON.stringify(m.body)})`);
  return s.body.offer.id;
}
// the ACTIVE ids in 3a's brand mirror: a paused / ended offer leaves a tombstone { removed: true, rev } there (offers-core, c4538460a), never priced
const liveIds = async (brand, rid) => Object.entries((await rtdb.ref(`marketing_brand/${brand}/live/${rid}`).get()).val() || {}).filter(([, e]) => e && e.removed !== true).map(([id]) => id);
async function pauseOffer(rid, brand, id) {
  const rev = (await rtdb.ref(`marketing_brand/${brand}/offers/${id}`).get()).val().rev;
  const m = await C.marketingOfferSetStateCore(offerDeps(), oreq(rid, { offer_id: id, to: 'paused_owner', expected_rev: rev }));
  assert.strictEqual(m.status, 200, `premise: paused (${JSON.stringify(m.body)})`);
}
async function setOffers(on) {
  const cur = (await rtdb.ref('platform_config/marketing').get()).val();
  await rtdb.ref('platform_config/pending_sweep_exit').set({ at: 1, by: 'test' });   // the owner's go-live marker (PLAN-5f-pending-sweep r1 §4)
  const r = await CFG.writeMarketingConfig(rtdb, { expected: cur ? cur.policy_version : 0, config: { offers_enabled: on, anuncio_enabled: false, collections_enabled: false, anuncio_price_cents: 45000, thresholds: { rating_min: 4.5, min_ratings: 10 } }, actor: 'cli:op', now: Date.now() });
  assert.strictEqual(r.ok, true, 'premise: the marketing switch');
  await new Promise((r2) => setTimeout(r2, 0));
}
const cartOf = (rid, qty = 2) => { const m = MENU[rid]; const d = m.dishes.find((x) => !x.launcher && !(m.weekendOnlyCats.has(String(x.cat)) || m.pickupOnlyCats.has(String(x.cat)))); const c = createCart(m); c.add(d.key, [], qty); return { cart: c, s: serialize(c, m) }; };
const offerCaches = () => require('../marketing/offer-wire')._resetCaches();   // the 60 s per-instance caches, between phases

(async () => {
  await wipe();
  await fs.collection('restaurants').doc('x_pizza').set({ name: 'x_pizza', pricing_key_mode: 'name', active: true, schema_version: 2 });
  const seed = buildPublishCandidate('x_pizza', { activeVersionId: null }, { source_sha: 'mkt-price-seed' });
  await publishVersion(fs, 'x_pizza', seed.input, { expected: { activeVersionId: null }, mirror: makeRtdbMirror(rtdb) });
  await publishThirdBrand(fs, { mirror: makeRtdbMirror(rtdb) });
  const BRAND = { x_pizza: 'bxp', [THIRD]: 'bth' };
  for (const rid of ['x_pizza', THIRD]) {
    await rtdb.ref(`restaurants/${rid}/identity`).set({ name: rid, phone: '+504', active: true, hub_lat: HUB.lat, hub_lng: HUB.lng, delivery_radius_km: 8, version: 1, hours: HOURS, brand_id: BRAND[rid] });
    await rtdb.ref(`brands/${BRAND[rid]}`).set({ name: rid, active: true, locations: { [rid]: 'member' }, activation: { state: 'on', since: 1 } });
    assert.strictEqual((await R.mutateRoster({ db: rtdb, now: () => 1 }, BRAND[rid], { kind: 'cli', operator: 'op' }, { type: 'bootstrap_owner', uid: OWNER, profile: { name: 'Dueña', email: 'd@m.hn' } })).ok, true, 'premise: owner');
    const m = await buildPublicMenu(fs, rid, { known: new Set([rid]), isActive: async () => true });
    MENU[rid] = adaptMenu({ rid: m.rid, representation_version: m.representation_version, menu: m.body });
  }
  await rtdb.ref('platform_config/delivery_pricing').set({ policy_version: 1, bands: [{ max_km: 2, cents: FEE }, { max_km: 5, cents: 5000 }],
    restaurants: { x_pizza: { active: true, free_delivery: false }, [THIRD]: { active: true, free_delivery: false } } });
  await setOffers(true);

  // ── E1. OFF ⇒ the world with no offer at all ──
  {
    const { s } = cartOf('x_pizza');
    await clean(); offerCaches();
    const qNone = await quote('x_pizza', s.items);
    const cbNone = bodyOf('x_pizza', 'cash', s, { quote_token: qNone.json.quote_token, expected_net_cents: qNone.json.net_total_cents });
    await clean(); assert.strictEqual((await post(app.createOrder, cbNone)).status, 200, 'E1 premise: the no-offer order');
    const id = await publish('x_pizza', { type: 'pct', params: { pct: 20, max_cents: 100000 } });
    await setOffers(false); offerCaches();
    await clean();
    const qOff = await quote('x_pizza', s.items);
    assert.deepStrictEqual(strip(qOff.json), strip(qNone.json), '🔴 E1: OFF — the quote response equals the no-offer world');
    const cbOff = bodyOf('x_pizza', 'cash', s, { quote_token: qOff.json.quote_token, expected_net_cents: qOff.json.net_total_cents });
    await clean(); assert.strictEqual((await post(app.createOrder, cbOff)).status, 200, 'E1: the OFF order');
    const a = await order(cbNone.order_id), b = await order(cbOff.order_id);
    for (const k of ['total', 'total_cents', 'subtotal_cents', 'tax_cents', 'delivery_cents', 'promo_discount_cents', 'desc_rebaja_cents', 'offer', 'delivery_discount_funder', 'summary_lines'])
      assert.deepStrictEqual(b[k], a[k], `🔴 E1: OFF — order.${k} equals the no-offer world`);
    await setOffers(true); offerCaches();
    ok(`E1 OFF: an ACTIVE offer (${id}) with the switch off ⇒ the quote response and the stored cash order equal the no-offer world`);
  }

  // ── E2. cash, platform-factura + non-factura ──
  for (const rid of ['x_pizza', THIRD]) {
    if (rid === THIRD) await publish(THIRD, { type: 'pct', params: { pct: 20, max_cents: 100000 } });
    const { cart, s } = cartOf(rid);
    const gross = cart.subtotalCents(); const d = Math.floor((gross * 20) / 10000) * 100;
    await clean(); offerCaches();
    const q = await quote(rid, s.items);
    assert.ok(q.json && q.json.ok, `E2 ${rid}: quote — ${q.text.slice(0, 200)}`);
    assert.strictEqual(q.json.total_cents, gross, `🔴 E2 ${rid}: quote total_cents = the GROSS cart (the capp's compare)`);
    assert.deepStrictEqual([q.json.offer && q.json.offer.discount_cents, q.json.net_total_cents], [d, gross - d + FEE], `E2 ${rid}: the offer block + the discounted net`);
    assert.ok(!('offer_id' in q.json.offer), `E2 ${rid}: no offer id to the customer (Q9)`);
    assert.deepStrictEqual([q.json.offer, 'offer_next' in q.json], [{ type: 'pct', pct: 20, discount_cents: d, waived_envio_cents: 0 }, false], `🔴 E2 ${rid}: the quote's offer = the label facts (pct), no name; an applied offer ⇒ no offer_next (advisor 11-14)`);
    const cb = bodyOf(rid, 'cash', s, { quote_token: q.json.quote_token, expected_net_cents: q.json.net_total_cents });
    await clean(); const c = await post(app.createOrder, cb);
    assert.strictEqual(c.status, 200, `E2 ${rid} cash: ${c.text.slice(0, 200)}`);
    const o = await order(cb.order_id);
    assert.strictEqual(o.total_cents, q.json.net_total_cents, `🔴 E2 ${rid}: the STORED total = the quoted net`);
    assert.deepStrictEqual([o.offer.type, o.offer.discount_cents, o.offer.funded_by, o.offer.waived_envio_cents], ['pct', d, 'restaurant', 0], `E2 ${rid}: order.offer frozen`);
    // PAYOUTS S8b-L LINES-OFFER (PLAN r5 §4): a FOOD offer through the real cash writer — the frozen snapshot's lines are the GROSS
    // priced lines, and Σ paid − the snapshot's OWN offer discount = the snapshot's food (the equation the writer binds)
    { const la = (await rtdb.ref(`ledger_alloc/${cb.order_id}`).get()).val(); const paidL = (la && Array.isArray(la.lines) ? la.lines : []).filter((l) => l.comped !== true).reduce((x, l) => x + l.line_gross_cents, 0);
      assert.ok(la && Array.isArray(la.lines) && la.lines.length > 0, `premise LINES-OFFER ${rid}: the snapshot carries lines`);
      assert.deepStrictEqual([paidL, paidL - la.offer.discount_cents], [gross, require('../food-total').foodParts(la).food], `🔴 LINES-OFFER: Σ paid − the snapshot's offer = its food (${rid})`); }
    const paid = orderBreakdownCents((gross - d) / 100, rid), full = orderBreakdownCents(gross / 100, rid);
    assert.deepStrictEqual([o.subtotal_cents, o.tax_cents], [paid.subtotal_cents, paid.tax_cents], `E2 ${rid}: the ISV split of the PAID food`);
    if (rid === 'x_pizza') assert.strictEqual(o.desc_rebaja_cents, full.subtotal_cents - paid.subtotal_cents, 'E2 x_pizza: the rebaja (platform factura)');
    else assert.ok(!o.desc_rebaja_cents, `E2 ${rid}: no fiscal rebaja off the platform factura`);
    const sl = o.summary_lines || [];
    assert.strictEqual(sl.reduce((a, l) => a + l.cents, 0), gross - d, `E2 ${rid}: the summary foots to the charged food`);
    assert.deepStrictEqual(sl[sl.length - 1], { name: 'Descuento', qty: 1, cents: -d }, `E2 ${rid}: the «Descuento» line`);
  }
  ok('E2 cash: gross total_cents kept, net discounted, stored = quoted, order.offer frozen, ISV of the paid food, rebaja only on the platform factura, summary foots');

  // ── E3. card ──
  {
    const { cart, s } = cartOf('x_pizza', 3);
    const gross = cart.subtotalCents(); const d = Math.floor((gross * 20) / 10000) * 100;
    await clean(); offerCaches(); CHARGED.length = 0;
    const q = await quote('x_pizza', s.items);
    const kb = bodyOf('x_pizza', 'online', s, { quote_token: q.json.quote_token, expected_net_cents: q.json.net_total_cents });
    await clean(); const k = await post(app.chargeOnlineOrder, kb);
    assert.ok(k.status === 200 && k.json.checkout_url && CHARGED.length === 1, `E3 card: ${k.text.slice(0, 200)}`);
    assert.strictEqual(Math.round(CHARGED[0] * 100), gross - d + FEE, '🔴 E3: the captured PixelPay amount = the discounted net');
    const po = await order(kb.order_id);
    assert.deepStrictEqual([po.total_cents, po.offer && po.offer.discount_cents], [gross - d + FEE, d], 'E3: the pending record carries the total and the offer');
    // E3b (Q5): the REAL customer poll (paymentStatus) — pending: no offer; paid: the frozen offer's summary (the order screen's
    // «Descuento»), never its id; an order without an offer answers exactly the pre-offer keys
    const ptok = (await rtdb.ref(`payment_attempts/${po.active_attempt_id}/poll_token`).get()).val();
    const poll = async () => (await post(app.paymentStatus, { order_id: kb.order_id, token: ptok })).json;
    const pend = await poll();
    assert.ok(pend && pend.ok && !('offer' in pend), `E3b: a pending checkout shows no offer (${JSON.stringify(pend)})`);
    await rtdb.ref(`orders/${kb.order_id}`).update({ status: 'new', payment_status: 'confirmed' });   // the confirmed shape (d4b-readers F precedent)
    await rtdb.ref(`payment_attempts/${po.active_attempt_id}/hosted_state`).set('paid');
    const paid = await poll();
    assert.deepStrictEqual([paid.state, paid.offer], ['paid', { type: 'pct', discount_cents: d, waived_envio_cents: 0 }], `🔴 E3b: the paid poll shows the offer summary (${JSON.stringify(paid)})`);
    assert.ok(!JSON.stringify(paid).includes(po.offer.offer_id), 'E3b: no offer id reaches the customer (Q9)');
    assert.ok(po.offer.name && !('name' in paid.offer), 'E3b: no merchant offer name reaches the customer (advisor 11-14)');
    await rtdb.ref(`orders/${kb.order_id}/offer`).remove();
    assert.deepStrictEqual(Object.keys(await poll()).sort(), ['ok', 'redemption', 'state', 'total_cents', 'tracking_token'], 'E3b: no offer ⇒ the poll is the pre-offer shape');
  }
  ok('E3 card: the PixelPay amount × 100 = the quoted discounted net; the pending record carries the offer; E3b the paid poll shows the offer summary, never its id');

  // ── E4. envío offer: 3a's v1 core REFUSES the type (owner 11-15: «envío gratis» held until the payout ledger) ──
  {
    const r = await C.marketingOfferSaveCore(offerDeps(), oreq(THIRD, { expected_rev: 0, offer: { name: 'Envío', audience: 'all', branches: [THIRD], schedule: { start: Date.now(), end: Date.now() + 30 * 86400000, days: [0, 1, 2, 3, 4, 5, 6] }, type: 'envio', params: {} } }));
    assert.deepStrictEqual([r.status, r.body && r.body.reason], [400, 'type_not_supported'], `E4: 3a's REAL v1 core refuses an envío offer (${JSON.stringify(r.body)})`);
    // an envío entry that reaches the mirror anyway (PLANTED: a real pct projection turned into envío, no params = «sin mínimo») is never priced
    for (const id of await liveIds(BRAND[THIRD], THIRD)) await pauseOffer(THIRD, BRAND[THIRD], id);
    const pid = await publish(THIRD, { type: 'pct', params: { pct: 5 } });
    const path = `marketing_brand/${BRAND[THIRD]}/live/${THIRD}/${pid}`;
    const e = { ...(await rtdb.ref(path).get()).val(), type: 'envio' }; delete e.params;
    await rtdb.ref(path).set(e);
    const { cart, s } = cartOf(THIRD);
    await clean(); offerCaches();
    const q = await quote(THIRD, s.items);
    assert.deepStrictEqual([q.json.offer || null, q.json.net_total_cents], [null, cart.subtotalCents() + FEE], `🔴 E4: a mirrored envío entry is not quoted — the full fee (${q.text.slice(0, 160)})`);
    const cb = bodyOf(THIRD, 'cash', s, { quote_token: q.json.quote_token, expected_net_cents: q.json.net_total_cents });
    await clean(); assert.strictEqual((await post(app.createOrder, cb)).status, 200, 'E4: placed');
    const o = await order(cb.order_id);
    assert.deepStrictEqual([o.offer || null, o.total_cents, o.delivery_cents, o.promo_discount_cents || 0, o.delivery_discount_funder || null], [null, cart.subtotalCents() + FEE, FEE, 0, null], '🔴 E4: the order charges the full fee, no offer, no restaurant funder');
    { const la = (await rtdb.ref(`ledger_alloc/${cb.order_id}`).get()).val(); const paidL = (la && Array.isArray(la.lines) ? la.lines : []).reduce((x, l) => x + (l.comped ? 0 : l.line_gross_cents), 0);   // PAYOUTS S8b-L OFFER-ENVIO-REFUSED
      assert.deepStrictEqual([la.offer || null, paidL, require('../food-total').foodParts(la).food], [null, cart.subtotalCents(), cart.subtotalCents()], '🔴 OFFER-ENVIO-REFUSED: no offer frozen; the lines bind to the full food'); }
    await pauseOffer(THIRD, BRAND[THIRD], pid);
  }
  ok('E4 envío (v1): 3a\'s core refuses the type; an envío entry in the mirror anyway is never priced — the full fee charged');

  // ── E5. paused between quote and order ──
  {
    const id = (await liveIds(BRAND.x_pizza, 'x_pizza'))[0];
    const { s } = cartOf('x_pizza');
    await clean(); offerCaches();
    const q = await quote('x_pizza', s.items);
    assert.ok(q.json.offer, 'E5 premise: quoted with the offer');
    await pauseOffer('x_pizza', BRAND.x_pizza, id);
    const cb = bodyOf('x_pizza', 'cash', s, { quote_token: q.json.quote_token, expected_net_cents: q.json.net_total_cents });
    await clean(); const c = await post(app.createOrder, cb);
    assert.deepStrictEqual([c.status, c.json && c.json.error], [409, 'offer_changed'], `🔴 E5: offer_changed (${c.text.slice(0, 160)})`);
    assert.strictEqual(await order(cb.order_id), null, 'E5: nothing written');
  }
  ok('E5: the offer paused between quote and order ⇒ 409 offer_changed, nothing written');

  // ── E7 / E8. the payment fingerprints with an offer (advisor 11-14: a cell for EACH) ──
  {
    const { orderFingerprint } = require('../pixelpay-charge');
    if (!(await liveIds(BRAND.x_pizza, 'x_pizza')).length) await publish('x_pizza', { type: 'pct', params: { pct: 20, max_cents: 100000 } });
    const { cart, s } = cartOf('x_pizza');
    const gross = cart.subtotalCents(); const d = Math.floor((gross * 20) / 10000) * 100;
    // E7 cash: the fingerprint stays on the GROSS food (computed before the offer, stable across retries) — a retry of the SAME order
    // with the offer applied is still recognised as the same order (idempotent, nothing re-written, one order)
    await clean(); offerCaches();
    const q = await quote('x_pizza', s.items);
    const cb = bodyOf('x_pizza', 'cash', s, { quote_token: q.json.quote_token, expected_net_cents: q.json.net_total_cents });
    await clean(); assert.strictEqual((await post(app.createOrder, cb)).status, 200, 'E7 premise: placed with the offer');
    const first = await order(cb.order_id);
    assert.strictEqual(first.offer.discount_cents, d, 'E7 premise: the offer applied');
    await clean(); const again = await post(app.createOrder, cb);
    assert.deepStrictEqual([again.status, again.json && again.json.idempotent], [200, true], `🔴 E7: the cash retry is the SAME order (${again.text.slice(0, 160)})`);
    assert.deepStrictEqual(await order(cb.order_id), first, 'E7: nothing re-written');
    // E8 card: the fingerprint binds the DISCOUNTED net (what is charged), never the gross
    await clean(); offerCaches(); CHARGED.length = 0;
    const qk = await quote('x_pizza', s.items);
    const kb = bodyOf('x_pizza', 'online', s, { quote_token: qk.json.quote_token, expected_net_cents: qk.json.net_total_cents });
    await clean(); const k = await post(app.chargeOnlineOrder, kb);
    assert.ok(k.status === 200 && CHARGED.length === 1, `E8 premise: card issued (${k.text.slice(0, 160)})`);
    const po = await order(kb.order_id);
    assert.strictEqual(po.payment_fingerprint, orderFingerprint(kb.order_id, gross - d + FEE, po.items_text, ''), '🔴 E8: the card fingerprint binds the discounted net');
    assert.notStrictEqual(po.payment_fingerprint, orderFingerprint(kb.order_id, gross + FEE, po.items_text, ''), 'E8: never the gross');
  }
  ok('E7 cash retry with an offer = the same order (gross fingerprint); E8 the card fingerprint binds the discounted net');

  // ── E9–E12. offers v1 (owner 11-15, limits = A): NO usage anywhere — cash, a second order, the cancel trigger, a card + its retry, the
  //    sweep → manual_reconciliation → abandon: marketing_usage is never written and the frozen offer carries no usage field ──
  {
    const usageOf = async (id) => (await rtdb.ref(`marketing_usage/${id}`).get()).val();
    const noUsage = (o) => !['usage', 'usage_week', 'usage_sales_cents', 'caps'].some((k) => k in o.offer);
    for (const id of await liveIds(BRAND[THIRD], THIRD)) await pauseOffer(THIRD, BRAND[THIRD], id);
    const oid3 = await publish(THIRD, { type: 'pct', params: { pct: 10, max_cents: 100000 } });
    const { cart, s } = cartOf(THIRD);
    const d = Math.floor((cart.subtotalCents() * 10) / 10000) * 100;
    for (const tag of ['first', 'second']) {
      await clean(); offerCaches();
      const q = await quote(THIRD, s.items);
      assert.strictEqual(q.json.offer && q.json.offer.discount_cents, d, `E9 premise: the ${tag} quote is offered`);
      const b = bodyOf(THIRD, 'cash', s, { quote_token: q.json.quote_token, expected_net_cents: q.json.net_total_cents });
      await clean(); assert.strictEqual((await post(app.createOrder, b)).status, 200, `E9: the ${tag} cash order`);
      const o = await order(b.order_id);
      assert.ok(o.offer.discount_cents === d && noUsage(o), `🔴 E9: the ${tag} order applies the offer with no usage field (${JSON.stringify(o.offer)})`);
      if (tag === 'first') {
        // E10: the cancel trigger runs as before (no offer usage to give back)
        await rtdb.ref(`orders/${b.order_id}/status`).set('cancelled');
        const ev = { data: { before: { val: () => 'new' }, after: { val: () => 'cancelled' } }, params: { orderId: b.order_id } };
        await app.onOrderCancelled.run(ev);
        assert.ok(noUsage(await order(b.order_id)), '🔴 E10: the cancel writes no usage');
      }
    }
    assert.strictEqual(await usageOf(oid3), null, '🔴 E9/E10: marketing_usage is never written (cash, cancel)');
    // E11: a card order and its retried request
    await pauseOffer(THIRD, BRAND[THIRD], oid3);
    const xId = (await liveIds(BRAND.x_pizza, 'x_pizza'))[0] || await publish('x_pizza', { type: 'pct', params: { pct: 20, max_cents: 100000 } });
    const k = cartOf('x_pizza', 4);
    await clean(); offerCaches(); CHARGED.length = 0;
    const qk = await quote('x_pizza', k.s.items);
    const kb = bodyOf('x_pizza', 'online', k.s, { quote_token: qk.json.quote_token, expected_net_cents: qk.json.net_total_cents });
    await clean(); const r1 = await post(app.chargeOnlineOrder, kb);
    assert.ok(r1.status === 200 && CHARGED.length === 1, `E11 premise: issued (${r1.text.slice(0, 160)})`);
    await clean(); const r2 = await post(app.chargeOnlineOrder, kb);
    assert.ok(r2.status === 200 || r2.status === 202, `E11: the retry answered (${r2.text.slice(0, 160)})`);
    assert.ok(noUsage(await order(kb.order_id)) && (await usageOf(xId)) === null, '🔴 E11: the card gate writes no usage, nor its retry');
    // E12: the REAL sweep → manual_reconciliation → the REAL abandon → the cancel hook: still no usage
    const aid = (await order(kb.order_id)).active_attempt_id;
    assert.strictEqual((await rtdb.ref(`payment_attempts/${aid}/hosted_state`).get()).val(), 'created', 'E12 premise: a live, unpaid hosted checkout');
    await rtdb.ref(`payment_attempts/${aid}/hosted_expires_at`).set(Date.now() - 16 * 60000);
    await app.sweepStalePending.run({});
    const flagged = await order(kb.order_id);
    assert.deepStrictEqual([flagged.status, flagged.payment_status], ['pending_payment', 'manual_reconciliation'], 'E12 premise: the REAL sweep flagged it for a person');
    const ab = await post(app.resolveManualReconciliation, { order_id: kb.order_id, action: 'abandon' }, process.env.RECON_SECRET);
    assert.strictEqual((await order(kb.order_id)).status, 'cancelled', `E12 premise: the REAL abandon cancels (${ab.status} ${ab.text.slice(0, 160)})`);
    await app.onOrderCancelled.run({ data: { before: { val: () => 'pending_payment' }, after: { val: () => 'cancelled' } }, params: { orderId: kb.order_id } });
    assert.ok(noUsage(await order(kb.order_id)) && (await usageOf(xId)) === null, '🔴 E12: sweep, abandon and cancel write no usage');
  }
  ok('E9 v1 no caps: two cash orders both apply the offer, no usage field, marketing_usage never written; E10 the cancel trigger; E11 a card + its retry; E12 sweep → abandon → cancel — no usage anywhere');

  // ── E13. the SDK placement (placeSdkOrder = the same card handler in SDK mode) refuses a changed offer with the SAME body ──
  {
    const xid = (await liveIds(BRAND.x_pizza, 'x_pizza'))[0] || await publish('x_pizza', { type: 'pct', params: { pct: 20, max_cents: 100000 } });
    const k = cartOf('x_pizza', 2);
    await clean(); offerCaches();
    const qk = await quote('x_pizza', k.s.items);
    assert.ok(qk.json.offer && qk.json.offer.discount_cents > 0, `E13 premise: quoted with the offer (${qk.text.slice(0, 160)})`);
    const before = ((await rtdb.ref(`marketing_usage/${xid}`).get()).val() || {}).redemptions || 0;
    await pauseOffer('x_pizza', BRAND.x_pizza, xid);
    const base = bodyOf('x_pizza', 'online', k.s, { quote_token: qk.json.quote_token, expected_net_cents: qk.json.net_total_cents, order_id: `sdk_261114-${String(Date.now() % 1e6).padStart(6, '0')}-MKTPRCEX` });   // the SDK id grammar (no I L O U)
    const sb = PC.placeBody(base, { kind: 'new', sdk_token: 'tok_emu', save: false, authentication_identifier: null, display: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2031 } }, 'att_emu_mktprice000001', { guest: false });
    assert.ok(sb, 'E13 premise: the client builds the SDK body');
    await rtdb.ref('platform_config/sdk_pay').set({ available: true, restaurants: { x_pizza: true } });   // Admin's SDK switch ON for this branch (absent ⇒ «unavailable», fail-closed)
    await clean(); offerCaches(); const r = await post(app.placeSdkOrder, sb, 'idt_member');
    assert.deepStrictEqual([r.status, r.json], [409, { error: 'offer_changed', net_total_cents: qk.json.net_total_cents + qk.json.offer.discount_cents, order_id: sb.order_id }], `🔴 E13: the SDK placement answers the SAME offer_changed body (${r.text.slice(0, 200)})`);
    assert.strictEqual(FAKE.calls.length, 0, 'E13: no provider call (nothing charged)');
    assert.strictEqual(((await rtdb.ref(`marketing_usage/${xid}`).get()).val() || {}).redemptions || 0, before, 'E13: nothing counted');
  }
  ok('E13 the SDK placement refuses a changed offer with the same 409 offer_changed body; no provider call, nothing counted');

  // ── E14. offer_next (capp Slice A): a quote under an offer's minimum names it and what is missing; at the minimum it applies ──
  {
    for (const id of await liveIds(BRAND[THIRD], THIRD)) await pauseOffer(THIRD, BRAND[THIRD], id);
    const one = cartOf(THIRD, 1); const unit = one.cart.subtotalCents();
    await publish(THIRD, { type: 'lps', params: { off_cents: 5000, min_cents: 2 * unit } });
    await clean(); offerCaches();
    const under = await quote(THIRD, one.s.items);
    assert.ok(under.json && under.json.ok && !under.json.offer, `E14 premise: under the minimum, no offer (${under.text.slice(0, 160)})`);
    assert.deepStrictEqual(under.json.offer_next, { type: 'lps', remaining_cents: unit, off_cents: 5000 }, `🔴 E14: offer_next names the offer and what is missing (${JSON.stringify(under.json.offer_next)})`);
    await clean(); offerCaches();
    const at = await quote(THIRD, cartOf(THIRD, 2).s.items);
    assert.deepStrictEqual([at.json.offer, 'offer_next' in at.json], [{ type: 'lps', min_cents: 2 * unit, discount_cents: 5000, waived_envio_cents: 0 }, false], `🔴 E14: at the minimum the offer applies (min_cents shown), no offer_next (${at.text.slice(0, 200)})`);
  }
  ok('E14 offer_next under the minimum (type, remaining, off); at the minimum the lps offer applies with its min_cents and no offer_next');

  // ── E15 (Codex REVISE #1 P1). a LIVE card checkout whose stored order carries a restaurant envío waiver is never resumed at it ──
  {
    const xid = (await liveIds(BRAND.x_pizza, 'x_pizza'))[0] || await publish('x_pizza', { type: 'pct', params: { pct: 20, max_cents: 100000 } });
    void xid;
    const k = cartOf('x_pizza', 3);
    await clean(); offerCaches(); CHARGED.length = 0;
    const qk = await quote('x_pizza', k.s.items);
    const kb = bodyOf('x_pizza', 'online', k.s, { quote_token: qk.json.quote_token, expected_net_cents: qk.json.net_total_cents });
    await clean(); const r1 = await post(app.chargeOnlineOrder, kb);
    assert.ok(r1.status === 200 && CHARGED.length === 1, `E15 premise: a live checkout issued (${r1.text.slice(0, 160)})`);
    const o = await order(kb.order_id); const aid = o.active_attempt_id;
    // the order as a pre-v1 envío offer would have stored it (no v1 writer can): the fee waived, funded by the restaurant
    await rtdb.ref(`orders/${kb.order_id}`).update({ promo_discount_cents: o.delivery_cents, delivery_discount_funder: 'restaurant', offer: { offer_id: 'o_aaaaaaaaaaaa', rev: 1, type: 'envio', name: 'Envío', discount_cents: 0, waived_envio_cents: o.delivery_cents, funded_by: 'restaurant' } });
    await clean(); const r2 = await post(app.chargeOnlineOrder, kb);
    assert.deepStrictEqual([r2.status, r2.json && r2.json.error], [409, 'offer_changed'], `🔴 E15: the stored envío waiver is refused, never resumed (${r2.text.slice(0, 200)})`);
    const after = await order(kb.order_id);
    assert.deepStrictEqual([CHARGED.length, after.active_attempt_id, (await rtdb.ref(`payment_attempts/${aid}/hosted_state`).get()).val()], [1, aid, 'created'], '🔴 E15: no new charge, the attempt untouched (nothing charged, refunded or rotated)');
  }
  ok('E15 a live card checkout at a stored restaurant envío waiver: refused offer_changed, no reuse, no new charge, the attempt untouched');

  // ── E6. a legacy-form order ⇒ no offer ──
  {
    // entry-mode r1: a LEGACY-FORM order exists only for a restaurant that HAS a form (the synthetic third brand has none: every request for
    // it is an app order), so this cell uses the founder
    const { s } = cartOf('x_pizza');
    await clean(); offerCaches();
    const cb = bodyOf('x_pizza', 'cash', s, { entry_mode: undefined });
    delete cb.entry_mode;
    await clean(); const c = await post(app.createOrder, cb);
    assert.strictEqual(c.status, 200, `E6: ${c.text.slice(0, 200)}`);
    const o = await order(cb.order_id);
    assert.ok(!o.offer && !o.delivery_discount_funder, 'E6: a legacy-form order carries no offer');
  }
  ok('E6: a legacy-form order (no entry_mode app) gets no offer');

  FINISHED = true;
  console.log(`marketing-price(emulator): OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
