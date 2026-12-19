'use strict';
// offer-audience BUILD (PLAN-5f-offer-audience r4.1, BRIEF) — the audience through the REAL handlers on the emulator (the
// marketing-price suite's world): the catalog published through the real path, offers by 3a's REAL cores with the program ON,
// the member's profile = the verifyOtp expression (index.js:7307), carts by the REAL capp modules, quoteOrder → createOrder /
// chargeOnlineOrder (the hosted PixelPay call stubbed: its AMOUNT recorded), the writer through its own trigger (.run), the sweeps (.run).
//   A1 program OFF: an active 'new' offer ⇒ the quote equals the world without it; no aud signed
//   A2 a NEW member, cash: the quote signs aud + the member; the order charges the nuevos discount, freezes audience + kind and the codes
//      + its day index; delivered ⇒ the writer decides restaurant/first, sets the marker, deletes the codes; the next quote is RETURNING
//   A3 card: the captured amount = the discounted net; the pending record carries the codes and the day index
//   A4 the token placed by ANOTHER member ⇒ 409 offer_changed, nothing written
//   A5 the sweeps run (bounded) and touch nothing in the window
//   QK (PLAN-quote-token-secret r3 §5 E / F) the quote key through the same handlers: no usable key ⇒ quotes without a token, a sent token
//      refused (grace + enforcement); an old-key token ⇒ the REAL client modules' silent unsigned resend (one order, the same price);
//      a plain offer survives it; a menu price rise ⇒ price_increased; the audience case is the excluded one (pinned)
// Run: npm run test:offer-audience
require('./_emulator-required')('database', 'firestore');

const assert = require('assert');
const http = require('http');
const path = require('path');
const express = require('express');
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
process.env.MAKE_SECRET = process.env.MAKE_SECRET || 'aud-secret';
require('./_quote-test-key').install('aud-quote');
process.env.OTP_SALT = process.env.OTP_SALT || 'c'.repeat(40);
process.env.RECON_SECRET = process.env.RECON_SECRET || 'aud-recon';
process.env.AUDIENCE_KEY_V1 = process.env.AUDIENCE_KEY_V1 || 'k'.repeat(48);   // defineSecret('AUDIENCE_KEY_V1').value() reads the env in-process
const stub = (rel, exportsOf) => { const p = require.resolve(rel); const real = require(rel); require.cache[p] = { id: p, filename: p, loaded: true, children: [], paths: [], exports: exportsOf(real) }; };
const CHARGED = [];
stub('../whatsapp', (r) => ({ ...r, isEnabledForRestaurant: async () => false, sendMessage: async () => ({ ok: true }) }));
stub('../pixelpay-hosted', (r) => ({ ...r, createHostedCharge: async (q) => { CHARGED.push(Number(q.amountLempiras)); return { ok: true, url: `https://pay.test/${q.pixelpayOrderId}` }; } }));
stub('firebase-admin/auth', (r) => ({ ...r, getAuth: () => ({ verifyIdToken: async (t) => ({ uid: String(t), customer: true }) }) }));

const app = require('../index.js');
const admin = require('firebase-admin');
const rtdb = admin.database();
const fs = admin.firestore();
const ROOT = path.join(__dirname, '..', '..');
const { adaptMenu } = require(path.join(ROOT, 'customer-app/capp-menu.js'));
const { createCart } = require(path.join(ROOT, 'customer-app/capp-cart.js'));
const { publishVersion } = require('../catalog/catalog-publish');
const { buildPublishCandidate } = require('../tools/publish-version');
const { makeRtdbMirror } = require('../catalog/mirror-rtdb');
const { makeRtdbMirrorReader } = require('../catalog/snapshot-fallback');
const { buildPublicMenu } = require('../catalog/public-menu');
const R = require('../access/roster');
const CFG = require('../marketing/config');
const C = require('../marketing/offers-core');
const AC = require('../marketing/audience-core');
const OTP = require('../otp-lib');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('offer-audience(emulator): FAILED — exited without completing'); process.exitCode = 1; } });

function post(handler, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const w = express(); w.use(express.json()); w.use(handler);
    const s = http.createServer(w).listen(0, '127.0.0.1', async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${s.address().port}/`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.MAKE_SECRET}`, ...require('./_app-request').forBody(body, headers) }, body: JSON.stringify(body) });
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
const PIN = { lat: HUB.lat + 1 / 111.195, lng: HUB.lng };
const FEE = 3000;
const RID = 'x_pizza', BRAND = 'bxp';
const clean = async () => { await rtdb.ref('rate_limits').remove(); await rtdb.ref('recent_order_content').remove(); };
let PH = 0; const phone = () => `9966${String(PH += 1).padStart(4, '0')}`;
let OID = 0; const oid = (tag) => `aud_${tag}_${OID += 1}`;
const OWNER = 'ownerAud1';
let MENU = null;
const bodyOf = (method, s, extra = {}) => ({ restaurant_id: RID, order_id: oid(method), customer_name: 'Aud', customer_phone: phone(), customer_email: 'a@example.com',
  order_type: 'delivery', payment_method: method, lat: PIN.lat, lng: PIN.lng, pin_confirmed: true, address_detected: 'Calle', address_details: 'portón',
  items: s.items, items_text: s.items_text, entry_mode: 'app', ...extra });
const member = (uid) => ({ 'x-firebase-id-token': uid });
const quote = (items, headers = {}) => post(app.quoteOrder, { restaurant_id: RID, items, mode: 'delivery', pin: { ...PIN, confirmed: true }, entry_mode: 'app' }, headers);
const order = async (id) => (await rtdb.ref(`orders/${id}`).get()).val();
// What a GATE REFUSAL leaves behind, read from the store. Cash: no order. Card: hosted's order is acquire → gate (hosted-charge-flow.js), so the
// pending order the acquire wrote is there, with its attempt RETIRED as never created (the gate's own reason) and NO checkout on either record.
const left = async (id) => { const o = await order(id); if (!o) return null; const a = (await rtdb.ref(`payment_attempts/${o.active_attempt_id}`).get()).val() || {};
  return { status: o.status, payment_status: o.payment_status, attempt: a.hosted_state || null, reason: a.failed_create_reason || null, checkout: !!(a.hosted_checkout_url || a.checkout_url || o.checkout_url) }; };
const LEFT = { cash: null, online: { status: 'pending_payment', payment_status: 'pending', attempt: 'failed_create', reason: 'quote_gate_refused', checkout: false } };
const payload = (t) => JSON.parse(Buffer.from(t.split('.')[0], 'base64url').toString('utf8'));
const profile = async (uid, ph) => rtdb.ref(`user_profiles/${uid}`).set({ phone: OTP.normalizePhone(ph), phone_hash: OTP.phoneHash(ph), created_at: 1, last_login: 1 });   // the verifyOtp expression
const offerDeps = () => ({ db: rtdb, verifyIdToken: async (t) => { if (t !== `t-${OWNER}`) throw new Error('bad token'); return { uid: OWNER }; }, now: () => Date.now(),
  readMirror: makeRtdbMirrorReader(rtdb), readCategoryMenu: async () => { throw new Error('no category offers here'); } });
const oreq = (body) => ({ method: 'POST', body: { rid: RID, ...body }, get: (h) => (h === 'authorization' ? `Bearer t-${OWNER}` : undefined) });
async function publish(o) {
  const offer = { name: 'Bienvenida', audience: 'all', branches: [RID], schedule: { start: Date.now(), end: Date.now() + 30 * 86400000, days: [0, 1, 2, 3, 4, 5, 6] }, ...o };
  const s = await C.marketingOfferSaveCore(offerDeps(), oreq({ expected_rev: 0, offer }));
  assert.strictEqual(s.status, 200, `premise: saved (${JSON.stringify(s.body)})`);
  const m = await C.marketingOfferSetStateCore(offerDeps(), oreq({ offer_id: s.body.offer.id, to: 'active', expected_rev: 1 }));
  assert.strictEqual(m.status, 200, `premise: published (${JSON.stringify(m.body)})`);
  return s.body.offer.id;
}
async function setSwitches(audience) {
  const cur = (await rtdb.ref('platform_config/marketing').get()).val();
  await rtdb.ref('platform_config/pending_sweep_exit').set({ at: 1, by: 'test' });
  const r = await CFG.writeMarketingConfig(rtdb, { expected: cur ? cur.policy_version : 0, config: { offers_enabled: true, anuncio_enabled: false, collections_enabled: false, audience_enabled: audience, anuncio_price_cents: 45000, thresholds: { rating_min: 4.5, min_ratings: 10 } }, actor: 'cli:op', now: Date.now() });
  assert.strictEqual(r.ok, true, 'premise: the switches');
}
const caches = () => { require('../marketing/offer-wire')._resetCaches(); require('../marketing/brand-of')._reset(); };
const cartOf = (qty = 2) => { const d = MENU.dishes.find((x) => !x.launcher && !(MENU.weekendOnlyCats.has(String(x.cat)) || MENU.pickupOnlyCats.has(String(x.cat)))); const c = createCart(MENU); c.add(d.key, [], qty); return { cart: c, s: require(path.join(ROOT, 'customer-app/capp-serialize.js')).serialize(c, MENU) }; };
const deliver = async (orderId) => { await rtdb.ref(`orders/${orderId}/status`).set('delivered'); const after = await rtdb.ref(`orders/${orderId}/status`).get();
  await app.markAudienceOnStatus.run({ data: { before: { val: () => 'new' }, after }, params: { orderId }, time: new Date().toISOString() }); };

(async () => {
  await wipe();
  await fs.collection('restaurants').doc(RID).set({ name: RID, pricing_key_mode: 'name', active: true, schema_version: 2 });
  const seed = buildPublishCandidate(RID, { activeVersionId: null }, { source_sha: 'aud-seed' });
  await publishVersion(fs, RID, seed.input, { expected: { activeVersionId: null }, mirror: makeRtdbMirror(rtdb) });
  await rtdb.ref(`restaurants/${RID}/identity`).set({ name: RID, phone: '+504', active: true, hub_lat: HUB.lat, hub_lng: HUB.lng, delivery_radius_km: 8, version: 1, hours: HOURS, brand_id: BRAND });
  await rtdb.ref(`brands/${BRAND}`).set({ name: RID, active: true, locations: { [RID]: 'member' }, activation: { state: 'on', since: 1 } });
  assert.strictEqual((await R.mutateRoster({ db: rtdb, now: () => 1 }, BRAND, { kind: 'cli', operator: 'op' }, { type: 'bootstrap_owner', uid: OWNER, profile: { name: 'Dueña', email: 'd@m.hn' } })).ok, true, 'premise: owner');
  const m = await buildPublicMenu(fs, RID, { known: new Set([RID]), isActive: async () => true });
  MENU = adaptMenu({ rid: m.rid, representation_version: m.representation_version, menu: m.body });
  await rtdb.ref('platform_config/delivery_pricing').set({ policy_version: 1, bands: [{ max_km: 2, cents: FEE }], restaurants: { [RID]: { active: true, free_delivery: false } } });
  await setSwitches(true);
  await publish({ type: 'nuevos', params: { off_cents: 5000 }, audience: 'new' });
  await profile('u_aud1', '+504 8888-4444'); await profile('u_aud2', '+504 9999-1111');

  // ── A1. program OFF ⇒ the world without the audience offer ──
  {
    const { s } = cartOf();
    await setSwitches(false); caches(); await clean();
    const q = await quote(s.items, member('u_aud1'));
    assert.ok(q.json && q.json.ok && !q.json.offer, `🔴 A1: no audience offer while OFF (${q.text.slice(0, 160)})`);
    assert.ok(!('aud' in payload(q.json.quote_token)), '🔴 A1: no aud signed while OFF');
    await setSwitches(true); caches();
    ok('A1 program OFF: an active new-customer offer is neither priced nor signed');
  }
  // ── A2. a NEW member, cash, through delivery ──
  let firstCash;
  {
    const { cart, s } = cartOf(); const gross = cart.subtotalCents();
    await clean(); caches();
    const q = await quote(s.items, member('u_aud1'));
    assert.deepStrictEqual([q.json.offer && q.json.offer.type, q.json.offer && q.json.offer.discount_cents, q.json.net_total_cents], ['nuevos', 5000, gross - 5000 + FEE], `🔴 A2: the quote (${q.text.slice(0, 200)})`);
    const p = payload(q.json.quote_token);
    const ids = AC.idsOf({ key: process.env.AUDIENCE_KEY_V1, brandId: BRAND, phoneHash: OTP.phoneHash('+504 8888-4444') });
    assert.deepStrictEqual([p.customer_id, p.aud.kind, p.aud.ids], ['u_aud1', 'new', ids], '🔴 A2: aud + the member signed');
    const cb = bodyOf('cash', s, { quote_token: q.json.quote_token, expected_net_cents: q.json.net_total_cents });
    await clean(); const c = await post(app.createOrder, cb, member('u_aud1'));
    assert.strictEqual(c.status, 200, `A2 cash: ${c.text.slice(0, 200)}`);
    const o = await order(cb.order_id); firstCash = cb.order_id;
    assert.deepStrictEqual([o.total_cents, o.offer.type, o.offer.audience, o.offer.audience_kind, o.audience_ids], [gross - 5000 + FEE, 'nuevos', 'new', 'new', ids], '🔴 A2: the stored order');
    assert.strictEqual((await rtdb.ref(`audience_ids_by_day/${AC.dayKey(o.created_at, cb.order_id)}`).get()).val(), true, '🔴 A2: the day index');
    await deliver(cb.order_id);
    const d = await order(cb.order_id);
    assert.deepStrictEqual([d.offer_reconcile && d.offer_reconcile.funded_by, d.audience_ids || null], ['restaurant', null], '🔴 A2: decided restaurant/first; codes deleted');
    assert.ok((await rtdb.ref(`customer_seen/${BRAND}/${ids.p}`).get()).exists(), '🔴 A2: the marker');
    caches(); await clean();
    const q2 = await quote(s.items, member('u_aud1'));
    assert.deepStrictEqual([q2.json.offer || null, payload(q2.json.quote_token).aud.kind], [null, 'returning'], '🔴 A2: the next quote is RETURNING — no new-customer discount');
    ok('A2 a NEW member (cash): signed aud → charged the nuevos discount → frozen audience + codes + day index → delivered ⇒ restaurant/first, marker, codes deleted → RETURNING');
  }
  // ── A3. card ──
  {
    const { cart, s } = cartOf(3); const gross = cart.subtotalCents();
    await clean(); caches(); CHARGED.length = 0;
    const q = await quote(s.items, member('u_aud2'));
    const kb = bodyOf('online', s, { quote_token: q.json.quote_token, expected_net_cents: q.json.net_total_cents });
    await clean(); const k = await post(app.chargeOnlineOrder, kb, member('u_aud2'));
    assert.ok(k.status === 200 && k.json.checkout_url && CHARGED.length === 1, `A3 card: ${k.text.slice(0, 200)}`);
    assert.strictEqual(Math.round(CHARGED[0] * 100), gross - 5000 + FEE, '🔴 A3: the captured amount = the discounted net');
    const po = await order(kb.order_id);
    assert.ok(AC.idsShapeOk(po.audience_ids) && po.offer.audience === 'new', '🔴 A3: the pending record carries the codes + the audience offer');
    assert.strictEqual((await rtdb.ref(`audience_ids_by_day/${AC.dayKey(po.created_at, kb.order_id)}`).get()).val(), true, '🔴 A3: the day index');
    ok('A3 card: the captured amount = the discounted net; the pending record carries the codes and the day index');
  }
  // ── A4. the token placed by ANOTHER member ──
  {
    const { s } = cartOf();
    await rtdb.ref('customer_seen').remove(); await profile('u_aud3', '+504 7777-2222');
    await clean(); caches();
    const q = await quote(s.items, member('u_aud3'));
    assert.strictEqual(payload(q.json.quote_token).aud.kind, 'new', 'premise: u_aud3 is NEW');
    const cb = bodyOf('cash', s, { quote_token: q.json.quote_token, expected_net_cents: q.json.net_total_cents });
    await clean(); const c = await post(app.createOrder, cb, member('u_aud2'));
    assert.deepStrictEqual([c.status, c.json && c.json.error], [409, 'offer_changed'], `🔴 A4: refused (${c.text.slice(0, 160)})`);
    assert.strictEqual(await order(cb.order_id), null, '🔴 A4: nothing written');
    ok('A4 a token issued to one member, placed by another ⇒ 409 offer_changed, nothing written');
  }
  // ── A5. the sweeps ──
  {
    const before = JSON.stringify((await rtdb.ref('audience_ids_by_day').get()).val());
    await app.sweepAudienceIds.run({}); await app.sweepAudienceMarkers.run({});
    assert.strictEqual(JSON.stringify((await rtdb.ref('audience_ids_by_day').get()).val()), before, 'A5: nothing in the window swept');
    void firstCash;
    ok('A5 the two scheduled sweeps run and touch nothing inside the window');
  }
  // ══ THE QUOTE KEY through the REAL handlers (PLAN-quote-token-secret r3 §5 E / F) ══════════════════════════════════════════════════
  // The server reads the key through index.js quoteKey() at every request, so swapping the test key (test/_quote-test-key.js) is a
  // key change as the server sees it. The client side is the REAL confirm module of the customer app AND of the shared order form
  // (no client file is changed): store the quote, send, and on a refusal do exactly what handleRejection answers.
  {
    const QTK = require('./_quote-test-key');
    const { verifyQuoteToken } = require('../quote-token');
    const { getActivePointer } = require('../catalog/catalog-firestore');
    const { buildSourceFromCode } = require('../tools/seed-source-store');
    const { candidateFromSource } = require('../contract/third-brand');
    const NOW_KEY = QTK.key(); const OLD_KEY = QTK.testKey('aud-quote-old');
    const CLIENTS = [['the customer app', require(path.join(ROOT, 'customer-app/capp-confirm-quote.js'))], ['the shared order form', require(path.join(ROOT, 'xpizza-orders/form-confirm-quote.js'))]];
    const HANDLER = { cash: app.createOrder, online: app.chargeOnlineOrder };
    const quoteUnder = (key, items, headers) => QTK.withKey(key, () => quote(items, headers));
    // one placement by the real client loop: [send, the server's answer] and, after a refusal, whatever handleRejection decides
    async function clientPlace(mod, method, body, q, headers, { between } = {}) {
      const cq = mod.createConfirmQuote({}); const SIG = 'cart-1'; const shown = q.json.net_total_cents; const sheets = [];
      assert.strictEqual(cq.store(q.json, SIG), true, 'premise: the client stored the quote\'s token');
      const sent = []; const charged0 = CHARGED.length;
      // NOTHING is cleaned between the refused send and the client's resend (Codex #877): the retry meets the rate limits and the content
      // stamps the first send left, as in production. The caller cleans once, before the whole scenario.
      const once = async (kind) => { const r = await post(HANDLER[method], body, headers);
        sent.push({ kind, status: r.status, error: (r.json && r.json.error) || null, token: typeof body.quote_token === 'string', ceiling: body.expected_net_cents }); return r; };
      let r = await once(cq.send(body, SIG, shown));
      let decision = null; let afterRefusal = null;
      if (r.status === 409) {
        afterRefusal = { left: await left(body.order_id), charged: CHARGED.length - charged0 };
        decision = await cq.handleRejection({ err: r.json, shownCents: shown, retried: false, hasReward: false, sheet: async (o) => { sheets.push(o); return false; } });
        if (decision.handled && decision.resend) { if (between) await between(); r = await once(cq.send(body, SIG, decision.expectedNetCents)); }
      }
      return { r, sent, decision, sheets, afterRefusal, charged: CHARGED.length - charged0, shown };
    }

    // ── QK-E. no usable key on the server ──
    {
      await setSwitches(false); caches();
      const { s } = cartOf();
      await clean(); const q = await quote(s.items, member('u_aud2'));
      assert.ok(typeof q.json.quote_token === 'string' && verifyQuoteToken(q.json.quote_token, NOW_KEY, Date.now()).ok, 'premise: a token under the key in force');
      for (const [label, run] of [['absent', (f) => QTK.withoutKey(f)], ['empty', (f) => QTK.withKey('', f)], ['31 bytes', (f) => QTK.withKey('k'.repeat(31), f)]]) {
        await clean(); const noTok = await run(() => quote(s.items, member('u_aud2')));
        assert.deepStrictEqual([noTok.status, noTok.json.quote_token === undefined || noTok.json.quote_token === null, noTok.json.net_total_cents], [200, true, q.json.net_total_cents],
          `🔴 QK-E-ISSUE: key ${label} ⇒ the same price, NO token (${noTok.text.slice(0, 160)})`);
        for (const enforce of [false, true]) {
          await rtdb.ref('config/token_enforce').set(enforce);
          for (const method of ['cash', 'online']) {
            const b = bodyOf(method, s, { quote_token: q.json.quote_token, expected_net_cents: q.json.net_total_cents }); const c0 = CHARGED.length;
            await clean(); const r = await run(() => post(HANDLER[method], b, member('u_aud2')));
            assert.deepStrictEqual([r.status, r.json && r.json.error], [409, 'quote_invalid'], `🔴 QK-E-REFUSED: key ${label}, ${method}, enforce ${enforce}: a sent token is refused (${r.text.slice(0, 160)})`);
            assert.deepStrictEqual([await left(b.order_id), CHARGED.length - c0], [LEFT[method], 0], `🔴 QK-E-NOTHING-WRITTEN: key ${label}, ${method}, enforce ${enforce}: no payable order, no checkout (cash: no order; card: the attempt retired, never created)`);
          }
        }
        await rtdb.ref('config/token_enforce').remove();
      }
      ok('QK-E no usable key (absent, empty, 31 bytes): quotes keep their price with no token; a sent token ⇒ 409 quote_invalid, nothing written — cash and card, under grace and under enforcement');
    }
    // ── QK-E-AUD. no usable key + an audience token ⇒ never the audience price, and refused ──
    {
      await setSwitches(true); caches();
      await rtdb.ref('customer_seen').remove(); await profile('u_qk_e', '+504 7000-1001');
      const { cart, s } = cartOf(); const gross = cart.subtotalCents();
      await clean(); const q = await quote(s.items, member('u_qk_e'));
      assert.deepStrictEqual([payload(q.json.quote_token).aud.kind, q.json.net_total_cents], ['new', gross - 5000 + FEE], 'premise: a NEW member\'s discounted, signed quote');
      for (const method of ['cash', 'online']) {
        const b = bodyOf(method, s, { quote_token: q.json.quote_token, expected_net_cents: q.json.net_total_cents }); const c0 = CHARGED.length;
        await clean(); const r = await QTK.withoutKey(() => post(HANDLER[method], b, member('u_qk_e')));
        assert.deepStrictEqual([r.status, r.json && r.json.error], [409, 'quote_invalid'], `🔴 QK-E-AUD-REFUSED: ${method}: an audience token with no usable key is refused at the gate (${r.text.slice(0, 160)})`);
        assert.deepStrictEqual([await left(b.order_id), CHARGED.length - c0], [LEFT[method], 0], `🔴 QK-E-AUD-NOTHING: ${method}: no payable order, no checkout — the discount is never granted on an unverified token`);
      }
      ok('QK-E-AUD an audience-discounted token with no usable key: refused 409 quote_invalid on cash and card, nothing written');
    }
    // ── QK-F1. the key changed between the quote and the order (audience OFF, no offer): refused once, recovered silently, charged once ──
    {
      await setSwitches(false); caches();
      let cells = 0;
      for (const [who, mod] of CLIENTS) for (const method of ['cash', 'online']) {
        const { cart, s } = cartOf(); const net = cart.subtotalCents() + FEE;
        await clean(); const q = await quoteUnder(OLD_KEY, s.items, member('u_aud2'));
        assert.deepStrictEqual([verifyQuoteToken(q.json.quote_token, OLD_KEY, Date.now()).ok, verifyQuoteToken(q.json.quote_token, NOW_KEY, Date.now()).reason, q.json.net_total_cents, q.json.offer || null],
          [true, 'bad_signature', net, null], 'premise: a token signed with the OLD key (the server saw the swap), no offer in the price');
        const b = bodyOf(method, s); const out = await clientPlace(mod, method, b, q, member('u_aud2'));
        assert.deepStrictEqual(out.sent, [{ kind: 'signed', status: 409, error: 'quote_invalid', token: true, ceiling: net }, { kind: 'degraded', status: 200, error: null, token: false, ceiling: net }],
          `🔴 QK-F1-LOOP: ${who}, ${method}: refused once (quote_invalid), then the client's own unsigned resend at the shown net is accepted`);
        assert.deepStrictEqual([out.decision.silent, out.decision.mintNewOrderId, out.sheets.length], [true, false, 0], `🔴 QK-F1-SILENT: ${who}, ${method}: no sheet, the same order id`);
        assert.deepStrictEqual(out.afterRefusal, { left: LEFT[method], charged: 0 }, `🔴 QK-F1-NO-HOLD: ${who}, ${method}: the refusal left no payable order and opened no checkout`);
        const o = await order(b.order_id);
        assert.deepStrictEqual([o && o.total_cents, out.charged], [net, method === 'online' ? 1 : 0], `🔴 QK-F1-ONE-ORDER: ${who}, ${method}: ONE order at the SAME price; ${method === 'online' ? 'one checkout' : 'no checkout'}`);
        if (method === 'online') assert.strictEqual(Math.round(CHARGED[CHARGED.length - 1] * 100), net, `🔴 QK-F1-AMOUNT: ${who}: the checkout amount is the shown net`);
        cells += 1;
      }
      ok(`QK-F1 an old-key token, non-audience order (${cells} runs: both client modules × cash, card): 409 quote_invalid once ⇒ silent unsigned resend ⇒ one order, the same price, charged once`);
    }
    // ── QK-F5. the refused send is a request like any other: it spends a rate-limit slot, and the client's resend meets what is left (Codex #877) ──
    {
      await setSwitches(false); caches();
      const IPMAX = app.RATE_LIMIT_BUCKETS.ip.max; let cells = 0;
      for (const method of ['cash', 'online']) {
        const IP = `203.0.113.${method === 'cash' ? 71 : 72}`; const hdr = { ...member('u_aud2'), 'x-forwarded-for': IP };
        const { cart, s } = cartOf(); const net = cart.subtotalCents() + FEE;
        await clean(); const q = await quoteUnder(OLD_KEY, s.items, member('u_aud2'));
        // the production limiter itself brings this address to ONE slot short of its limit
        for (let i = 0; i < IPMAX - 1; i += 1) assert.strictEqual((await app.checkRateLimit(rtdb, 'ip', IP, app.RATE_LIMIT_BUCKETS.ip)).allowed, true, 'premise: a slot was free');
        const b = bodyOf(method, s); const out = await clientPlace(CLIENTS[0][1], method, b, q, hdr);
        assert.deepStrictEqual(out.sent.map((x) => [x.kind, x.status, x.error, x.ceiling]), [['signed', 409, 'quote_invalid', net], ['degraded', 429, 'Too Many Requests', net]],
          `🔴 QK-F5-LIMIT: ${method}: the refused send spent the last slot ⇒ the silent resend is rate-limited (429), not accepted`);
        assert.deepStrictEqual([await left(b.order_id), out.charged], [LEFT[method], 0], `🔴 QK-F5-NOTHING: ${method}: no payable order, nothing charged`);
        cells += 1;
      }
      ok(`QK-F5 one slot left on the address (${cells} runs: cash, card): the refused old-key send spends it ⇒ the resend is 429; no payable order, nothing charged`);
    }
    // ── QK-F4. THE EXCLUDED CASE, pinned: an audience-discounted order with an old-key token ⇒ the unsigned resend has no audience evidence ──
    {
      await setSwitches(true); caches();
      await rtdb.ref('customer_seen').remove(); await profile('u_qk_4', '+504 7000-1004');
      for (const [who, mod] of CLIENTS) for (const method of ['cash', 'online']) {
        const { cart, s } = cartOf(); const gross = cart.subtotalCents();
        await clean(); caches(); const q = await quoteUnder(OLD_KEY, s.items, member('u_qk_4'));
        assert.deepStrictEqual([payload(q.json.quote_token).aud.kind, q.json.net_total_cents], ['new', gross - 5000 + FEE], 'premise: a NEW member\'s discounted quote, signed with the old key');
        const b = bodyOf(method, s); const out = await clientPlace(mod, method, b, q, member('u_qk_4'));
        assert.deepStrictEqual(out.sent.map((x) => [x.kind, x.status, x.error]), [['signed', 409, 'quote_invalid'], ['degraded', 409, 'price_increased']],
          `🔴 QK-F4-EXCLUDED: ${who}, ${method}: the unsigned resend is priced WITHOUT the audience discount ⇒ price_increased (why the release needs the audience program off)`);
        assert.strictEqual(out.r.json.net_total_cents, gross + FEE, `🔴 QK-F4-NET: ${who}, ${method}: the refusal states the undiscounted net`);
        assert.deepStrictEqual([await left(b.order_id), out.charged], [LEFT[method], 0], `🔴 QK-F4-NOTHING: ${who}, ${method}: no payable order, nothing charged`);
      }
      ok('QK-F4 the excluded case: an audience discount + an old-key token ⇒ quote_invalid, then price_increased at the undiscounted net; nothing written (both client modules × cash, card)');
    }
    // ── QK-F2. a plain live offer survives the unsigned resend ──
    {
      await setSwitches(false);
      await publish({ name: 'Veinte', type: 'pct', params: { pct: 20, max_cents: 100000 } }); caches();
      for (const [who, mod] of CLIENTS) for (const method of ['cash', 'online']) {
        const { s } = cartOf();
        await clean(); caches(); const q = await quoteUnder(OLD_KEY, s.items, member('u_aud2'));
        assert.ok(q.json.offer && q.json.offer.type === 'pct' && q.json.offer.discount_cents > 0, `premise: the plain offer is in the quote (${q.text.slice(0, 200)})`);
        const net = q.json.net_total_cents;
        const b = bodyOf(method, s); const out = await clientPlace(mod, method, b, q, member('u_aud2'));
        assert.deepStrictEqual(out.sent.map((x) => [x.kind, x.status, x.error, x.token]), [['signed', 409, 'quote_invalid', true], ['degraded', 200, null, false]],
          `🔴 QK-F2-LOOP: ${who}, ${method}: with a plain offer applied the unsigned resend is accepted`);
        const o = await order(b.order_id);
        assert.deepStrictEqual([o && o.total_cents, o && o.offer && o.offer.type, out.charged], [net, 'pct', method === 'online' ? 1 : 0], `🔴 QK-F2-SAME-OFFER: ${who}, ${method}: one order, the SAME discounted price, the same offer`);
      }
      ok('QK-F2 a plain (non-audience) live offer: the unsigned resend is priced with the same offer — one order, the same price (both client modules × cash, card)');
    }
    // ── QK-F3. the menu price ROSE between the quote and the resend ⇒ price_increased, nothing charged (LAST: it republishes the menu) ──
    {
      const { cart, s } = cartOf();
      await clean(); caches(); const q = await quoteUnder(OLD_KEY, s.items, member('u_aud2'));
      const d = MENU.dishes.find((x) => !x.launcher && !(MENU.weekendOnlyCats.has(String(x.cat)) || MENU.pickupOnlyCats.has(String(x.cat))));
      const republishUp = async () => {
        const src = buildSourceFromCode(RID);
        const it = src.items.find((i) => String(i.display && i.display.id) === String(MENU.dish(d.key).id));   // the source row of the served dish, by its display id
        assert.ok(it, 'premise: the cart\'s dish is in the source');
        it.price += 10; it.display = { ...it.display, price: it.price };
        const active = await getActivePointer(fs, RID);
        await publishVersion(fs, RID, { ...candidateFromSource(RID, src), source_sha: 'aud-qk-v2' }, { expected: { activeVersionId: active.version }, mirror: makeRtdbMirror(rtdb) });
        await new Promise((r) => setTimeout(r, 46000));   // the per-instance catalog pointer cache (45 s)
        caches();
      };
      const b = bodyOf('cash', s); const out = await clientPlace(CLIENTS[0][1], 'cash', b, q, member('u_aud2'), { between: republishUp });
      assert.deepStrictEqual(out.sent.map((x) => [x.kind, x.status, x.error]), [['signed', 409, 'quote_invalid'], ['degraded', 409, 'price_increased']],
        '🔴 QK-F3-INCREASE: the menu price rose before the resend ⇒ the existing price_increased answer');
      assert.ok(out.r.json.net_total_cents > out.shown, `🔴 QK-F3-NET: the refusal states the higher net (${out.r.json.net_total_cents} > ${out.shown})`);
      assert.deepStrictEqual([await order(b.order_id), out.charged], [null, 0], '🔴 QK-F3-NOTHING: nothing written, nothing charged');
      void cart;
      ok('QK-F3 the menu price rose between the quote and the unsigned resend ⇒ 409 price_increased at the new net, nothing written');
    }
  }
  FINISHED = true;
  console.log(`\noffer-audience(emulator): OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error('offer-audience(emulator): FAILED —', e && e.stack || e); process.exit(1); });
