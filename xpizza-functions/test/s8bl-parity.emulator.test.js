'use strict';
// PAYOUTS S8b-L — the rule-27 proof (Codex #638 P2-2): BASE f5580bbe8 (S8b FINAL, before S8b-L) vs the CANDIDATE, through the REAL exported
// handlers, the COMPLETE RTDB I/O (every read and every write, in order, client-side values) and the full response (status, headers,
// body), on ONE pinned clock per scenario — via THE shared harness (test/_graph-parity.js, the sdk-hosted-parity machinery).
// The four entry paths: cash ASAP, cash HELD (scheduled), hosted card, SDK card — with delivery + the delivery PIN, a scheduled card order
// and an id-keyed (La Musa) order. Then the plan's FAILURE INJECTIONS on the candidate only: the pricer THROWS, and the catalog LABELS are
// missing (stripped before the REAL pricer runs) — each must equal the base too.
// The ONE accepted difference, applied by name and counted: every frozen allocation snapshot the candidate writes (ledger_alloc/<oid>,
// payment_attempts/<aid>.ledger, payment_sdk/<oid>.ledger) is v2 where the base's is v1, and — on a normal run — carries `lines` that pass
// THE shared validator + L3 binding (test/_ledger-declared withWrittenLines); on an injected run it carries NO lines. Removing exactly
// those two things must give the base byte for byte; anything else (a deadline, a PIN, a header, a read) fails.
// Run: npm run test:s8bl-parity
require('./_emulator-required')('database', 'firestore');
const REAL_NOW = Date.now.bind(Date);
let CLOCK = REAL_NOW() + 3600 * 1000;
Date.now = () => CLOCK;

const assert = require('assert');
const path = require('path');
const LD = require('./_ledger-declared');
const GP = require('./_graph-parity');
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
process.env.MAKE_SECRET = process.env.MAKE_SECRET || 's8bl-parity-secret';
process.env.QUOTE_TOKEN_SECRET = process.env.QUOTE_TOKEN_SECRET || 's8bl-parity-quote-secret';
process.env.PIXELPAY_RETURN_URL_LA_MUSA = process.env.PIXELPAY_RETURN_URL_LA_MUSA || 'https://lm.example';
{ const p = require.resolve('firebase-admin/auth'); const real = require('firebase-admin/auth'); require.cache[p] = { id: p, filename: p, loaded: true, children: [], paths: [], exports: { ...real, getAuth: () => ({ verifyIdToken: async (t) => (String(t).startsWith('admin') ? { uid: String(t) } : { uid: String(t), customer: true }) }) } }; }
const { makeAdapter } = require('../payments/sdk/psp-adapter');
const { makeFakePsp } = require('../payments/sdk/fake-adapter');
const PC = require('../../customer-app/capp-pay-card.js');
const CAPP = require('../../customer-app/capp-checkout.js');   // the LANDED app writer: every app order carries entry_mode (the PIN is app-only)
const { catalogSnapshot } = require('../catalog/generate-form-bundle');

const REPO = path.join(__dirname, '..', '..');
const BASE = 'f5580bbe8';
const SHARED = new Set(['xpizza-functions/lib/admin.js']);
require('../lib/admin');
const admin = require('firebase-admin');
const rtdb = admin.database();
const fs = admin.firestore();
// the external effects, stubbed IDENTICALLY in both graphs; the PSP is a FRESH contract fake per side (the same script each time)
let PSP_SCRIPT = { authorize: [{ outcome: 'approved' }] };
const STUBS = {
  'xpizza-functions/whatsapp.js': (r) => ({ ...r, isEnabledForRestaurant: async () => false, sendMessage: async () => ({ ok: true }) }),
  'xpizza-functions/pixelpay-hosted.js': (r) => ({ ...r, createHostedCharge: async (q) => ({ ok: true, url: `https://pay.test/${q.pixelpayOrderId}` }) }),
  'xpizza-functions/payments/sdk/deps.js': (r) => ({ ...r, productionDeps: (db) => ({ ...r.productionDeps(db), psp: makeAdapter(makeFakePsp(JSON.parse(JSON.stringify(PSP_SCRIPT))).impl), ppNamespace: 'sandbox' }) }),
};
const { loadGraph, readSrc } = GP.makeLoader({ repo: REPO, base: BASE, shared: SHARED, stubs: STUBS });
assert.strictEqual(readSrc('base', 'xpizza-functions/lib/admin.js'), readSrc('tip', 'xpizza-functions/lib/admin.js'), 'premise — the shared admin module is byte-identical at base and tip');
assert.ok(/ALLOC_V = 1|v: 1, mode/.test(readSrc('base', 'xpizza-functions/ledger/alloc-snapshot.js')) && !readSrc('base', 'xpizza-functions/index.js').includes('alloc-lines'), 'premise — the base is S8b FINAL: v1 snapshots, no lines writer');
const REC = GP.recorder(rtdb, { reads: true });
// crypto.randomInt (the delivery PIN, delivery-pin.js:39 — byte-identical at base and tip) is SEEDED per run: both sides draw the same
// sequence, so the PIN compares exactly; a candidate that drew a different number of values, or in another order, still differs
const nodeCrypto = require('crypto'); const realRandomInt = nodeCrypto.randomInt; let RSEQ = 0;
nodeCrypto.randomInt = (a, b, cb) => {
  if (typeof b === 'function' || typeof cb === 'function') return realRandomInt(a, b, cb);
  const [lo, hi] = b === undefined ? [0, a] : [a, b]; RSEQ += 1; return lo + ((RSEQ * 7919 + 1234) % (hi - lo));
};

// the failure injections (candidate graph only)
const INJECT = {
  throws: { 'xpizza-functions/ledger/alloc-lines.js': (ex) => { ex.pricedLinesOf = () => { throw new Error('s8bl-parity: injected pricer failure'); }; return ex; } },
  label_missing: { 'xpizza-functions/ledger/alloc-lines.js': (ex, load) => {
    const MP = load('xpizza-functions/menu-pricing.js'); const real = ex.pricedLinesOf;
    ex.pricedLinesOf = (items, rid, tables, red) => real(items, rid, MP.attachTablesLabels(MP.attachTablesPricingMeta(MP.attachTablesKeyMode({ restaurantId: rid, menu: tables.menu, extras: tables.extras }, MP.keyModeOfTables(tables)), MP.pricingMetaOfTables(tables)), {}), red);
    return ex;
  } },
};

// the ONE accepted difference: every allocation snapshot in the candidate's I/O → the base's form (counted, validated)
const isSnap = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && typeof v.v === 'number' && typeof v.mode === 'string';
// Codex #647 P2-2: the declared delta applies to a WRITE's snapshot (counted, validated) and, on a READ, ONLY at a location whose
// absolute path EXACTLY equals a snapshot path the candidate WROTE EARLIER in the same scenario (its own write read back). Every
// other read value is compared raw; the counter counts real writes only.
function toBaseForm(t, mode, label, count) {
  const written = new Set();
  const fix = (s, where, isRead) => {
    if (s.mode === 'unknown') { assert.strictEqual(s.v, 1, `🔴 ${label}: the FALLBACK snapshot stays v1 (${where})`); return; }
    assert.strictEqual(s.v, 2, `🔴 ${label}: the candidate writes a v2 snapshot (${where})`);
    if (mode === 'normal') {
      assert.ok(Array.isArray(s.lines) && s.lines.length > 0, `🔴 ${label}: the snapshot carries the order's lines (${where})`);
      const { lines, ...rest } = s; LD.withWrittenLines(rest, { lines }, `${label} ${where}`);   // THE validator + the L3 binding
    } else assert.strictEqual(s.lines, undefined, `🔴 ${label}: an injected ${mode} run writes NO lines (${where}; never FALLBACK, never a refusal)`);
    delete s.lines; s.v = 1;
    if (!isRead) { count.n += 1; written.add(where); }
  };
  const declared = (k) => k === 'ledger' || /(^|\/)ledger$/.test(k) || /(^|\/)ledger_alloc\/[^/]+$/.test(k);
  const walkWrite = (v, where) => {
    if (!v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v)) { if (declared(k) && isSnap(x)) fix(x, `${where}/${k}`, false); else walkWrite(x, `${where}/${k}`); }
  };
  const walkRead = (v, where) => {
    if (!v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v)) { const p = `${where}/${k}`; if (written.has(p) && isSnap(x)) fix(x, p, true); else walkRead(x, p); }
  };
  for (const o of t.out) for (const e of o.writes) {
    if (!e.value || typeof e.value !== 'object') continue;
    if (e.op === 'read') { if (written.has(e.path) && isSnap(e.value)) fix(e.value, e.path, true); else walkRead(e.value, e.path); continue; }
    if ((/(^|\/)ledger_alloc\/[^/]+$/.test(e.path) || /\/ledger$/.test(e.path)) && isSnap(e.value)) fix(e.value, e.path, false);
    else walkWrite(e.value, e.path);
  }
  return t;
}

const OPENH = { open: true, start: '00:00', end: '24:00' };
const HOURS = { sun: OPENH, mon: OPENH, tue: OPENH, wed: OPENH, thu: OPENH, fri: OPENH, sat: OPENH };
const HUB = { lat: 14.1, lng: -87.2 };
const PIN = { lat: HUB.lat + 3 / 111.195, lng: HUB.lng };
const LINE = { x_pizza: { name: 'Margherita', qty: 2, price: 0 }, la_musa: { id: 'rice_02', name: 'rice_02', qty: 2, price: 0 } };
const body = (rid, oid, extra = {}) => ({ restaurant_id: rid, order_id: oid, customer_name: 'Ana Pérez', customer_phone: '99770001', customer_email: 'ana.perez@gmail.com',
  items_text: `2x ${LINE[rid].name}`, order_type: 'pickup', payment_method: 'online', items: [LINE[rid]], ...extra });
const BEARER = { Authorization: `Bearer ${process.env.MAKE_SECRET}` };
const DELIV = { order_type: 'delivery', lat: PIN.lat, lng: PIN.lng, pin_confirmed: true, address_detected: 'Calle Principal', address_details: 'portón' };
const NEW_CARD = { kind: 'new', sdk_token: 'tok_s8bl', save: false, authentication_identifier: null, display: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2031 } };
const sdkBody = (oid, att) => { const b = PC.placeBody({ ...body('x_pizza', oid, DELIV), customer_phone: '99774001' }, NEW_CARD, att, { guest: false }, null); assert.ok(b, 'premise — the client builds the SDK body'); return b; };
const SDK_HDR = { Authorization: 'Bearer idt_s8bl_member', 'x-client-app': 'orders', 'x-client-deployment': 'orders-app' };
// an app MEMBER delivery through the real capp writer — the delivery PIN issues for app deliveries above min_food_cents (delivery-pin.js:17, :35)
const APP_H = { ...BEARER, 'x-client-app': 'orders', 'x-client-deployment': 'orders-app', 'x-client-build': 'capp-1', 'x-client-compat': '2', 'x-firebase-id-token': 'u_s8bl_member_0001' };
function cappDelivery(oid, pay) {
  const it = catalogSnapshot('x_pizza').items.find((i) => i.key === 'Carnivora');
  const fl = CAPP.freshFlow(null); CAPP.setMode(fl, 'delivery'); CAPP.setPin(fl, PIN.lat, PIN.lng, true); CAPP.chooseTip(fl, 0); fl.details = 'casa azul';
  Object.assign(fl, { name: 'Ana Pérez', phone: '9955-0001', email: 'ana.perez@gmail.com', pay });
  return JSON.parse(JSON.stringify(CAPP.orderBody(fl, { restaurantId: 'x_pizza', items: [{ name: it.display.name, qty: 2, price: it.price, extras: [] }], itemsText: `2x ${it.display.name}`, orderId: oid, member: null })));
}
const slotFrom = (now) => { const d = new Date(now + 3 * 3600e3); d.setMinutes(0, 0, 0); return d.getTime(); };


let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('s8bl-parity: FAILED — exited without completing'); process.exitCode = 1; } });

(async () => {
  try {
    await GP.wipe(rtdb, fs);
    // ── HARNESS SELF-TESTS (Codex #644): the comparison must SEE what it claims to compare ──
    {   // P2-1: a copied server timestamp is canonicalised ONLY at its exact value; a candidate-only shift (T+10 vs T+1010) fails
      const T = 1796400000000;
      const side = (copied) => {
        const order = GP.withResolved({ op: 'transaction', path: 'orders/o1', committed: true, value: { created_at: { '.sv': 'timestamp' } } }, { created_at: T + 10 });
        const claim = { op: 'transaction', path: 'payment_attempts/a1', committed: true, value: { ledger: { created_at: copied } } };
        return GP.markRequestEchoes([order, claim], {}, { at: copied }).writes.concat([]);
      };
      const exact = side(T + 10);
      assert.strictEqual(exact[1].value.ledger.created_at, '<TS:commit:1>', '🔴 HARNESS-TS: the exact copied server timestamp is identified');
      assert.notDeepStrictEqual(side(T + 1010), exact, '🔴 HARNESS-TS: a candidate-only timestamp shift (T+10 vs T+1010) must DIFFER');
      assert.strictEqual(side(T + 1010)[1].value.ledger.created_at, T + 1010, '🔴 HARNESS-TS: a non-matching number stays a number');
      ok('HARNESS-TS: an exact server-timestamp copy is canonicalised; T+10 vs T+1010 differs');
      // Codex #647 P2-1: committed T+10, stored T+60 — a copy moved from the commit value to the stored value MUST differ
      const two = (copied) => {
        const order = GP.withResolved({ op: 'transaction', path: 'orders/o1', committed: true, value: { created_at: { '.sv': 'timestamp' } } }, { created_at: T + 10 });
        const claim = { op: 'transaction', path: 'payment_attempts/a1', committed: true, value: { ledger: { created_at: copied } } };
        return GP.markRequestEchoes([order, claim], { orders: { o1: { created_at: T + 60 } } }, null).writes;
      };
      assert.strictEqual(two(T + 10)[1].value.ledger.created_at, '<TS:commit:1>', '🔴 HARNESS-TS2: the commit copy gets the COMMIT marker');
      assert.strictEqual(two(T + 60)[1].value.ledger.created_at, '<TS:stored:1>', '🔴 HARNESS-TS2: the stored copy gets the STORED marker');
      assert.notDeepStrictEqual(two(T + 60), two(T + 10), '🔴 HARNESS-TS2: a copy moved from the commit value (T+10) to the stored value (T+60) must DIFFER');
      ok('HARNESS-TS2: commit and stored timestamps carry distinct markers');
    }
    {   // P2-2: reads keep method + full query + returned value
      const q = async (oid, n) => { REC.start(); await rtdb.ref('payment_attempts').orderByChild('order_id').equalTo(oid).limitToFirst(n).once('value'); return REC.stop(); };
      const a = await q('o1', 20); const b = await q('o2', 1);
      assert.deepStrictEqual(a, [{ op: 'read', method: 'once', event: 'value', path: 'payment_attempts', query: [['orderByChild', 'order_id'], ['equalTo', 'o1'], ['limitToFirst', 20]], value: null }], '🔴 HARNESS-READ: the read records method, event, the full query and the value');
      assert.notDeepStrictEqual(a, b, '🔴 HARNESS-READ: equalTo(o1).limitToFirst(20) vs equalTo(o2).limitToFirst(1) must DIFFER');
      await rtdb.ref('payment_attempts/x1').set({ order_id: 'o1' });
      const c = await q('o1', 20); await rtdb.ref('payment_attempts').remove();
      assert.notDeepStrictEqual(c, a, '🔴 HARNESS-READ: a different RETURNED value must DIFFER');
      ok('HARNESS-READ: method / query / returned value are all compared');
    }
    {   // Codex #647 P2-2: the read-back delta is ONLY for the candidate's own earlier snapshot write; anything else is compared raw
      const snap = (v) => ({ v, mode: 'app', mismatch: false, rid: 'x_pizza', total_cents: 100 });   // no lines: the injected-mode branch
      const tr = (ents) => ({ out: [{ status: 200, headers: {}, body: null, writes: ents }] });
      const wr = (v) => ({ op: 'set', path: 'payment_sdk/o9/ledger', value: snap(v) });
      const rd = (v) => ({ op: 'read', method: 'once', event: 'value', path: 'payment_sdk/o9', query: [], value: { ledger: snap(v) } });
      const c1 = { n: 0 };   // positive control: the candidate WROTE the snapshot, then read it back ⇒ equal to the base
      assert.deepStrictEqual(toBaseForm(tr([wr(2), rd(2)]), 'throws', 'HARNESS-READBACK', c1), tr([wr(1), rd(1)]), '🔴 HARNESS-READBACK: the candidate\'s own snapshot read back takes the declared delta');
      assert.strictEqual(c1.n, 1, '🔴 HARNESS-READBACK: the counter counts the WRITE only, never the read');
      const c2 = { n: 0 };   // the SAME v2 read with NO preceding write ⇒ compared raw ⇒ differs
      assert.notDeepStrictEqual(toBaseForm(tr([rd(2)]), 'throws', 'HARNESS-READBACK', c2), tr([rd(1)]), '🔴 HARNESS-READBACK: a v1→v2 snapshot READ with no preceding candidate write must DIFFER');
      assert.strictEqual(c2.n, 0, '🔴 HARNESS-READBACK: a read alone counts nothing');
      ok('HARNESS-READBACK: the delta needs the candidate\'s own earlier write; an unrelated snapshot read is compared raw');
    }
    const { publishVersion } = require('../catalog/catalog-publish');
    const { buildPublishCandidate } = require('../tools/publish-version');
    const { makeRtdbMirror } = require('../catalog/mirror-rtdb');
    for (const rid of ['x_pizza', 'la_musa']) {
      await fs.collection('restaurants').doc(rid).set({ name: rid, pricing_key_mode: rid === 'la_musa' ? 'id' : 'name', active: true, schema_version: 2 });
      const seed = buildPublishCandidate(rid, { activeVersionId: null }, { source_sha: 's8bl-parity-seed' });
      await publishVersion(fs, rid, seed.input, { expected: { activeVersionId: null }, mirror: makeRtdbMirror(rtdb) });
      await rtdb.ref(`restaurants/${rid}/identity`).set({ name: rid, phone: '+504', active: true, hub_lat: HUB.lat, hub_lng: HUB.lng, delivery_radius_km: 8, version: 1, location_name: `Sucursal ${rid}`, hours: HOURS });
    }
    await rtdb.ref('platform_config/sdk_pay').set({ available: true, restaurants: { x_pizza: true } });
    await rtdb.ref('platform_config/delivery_pin').set({ min_food_cents: 10000 });   // the PIN issues on every delivery below (its effect is compared)
    // the delivery pricing policy, through the REAL admin writer (as delivery-pin-sdk): the SDK delivery path refuses without it (503
    // delivery_pricing_unavailable). Seeded ONCE before S0, so both sides start from the same data.
    await rtdb.ref('platform_admins/adminowner').set(true);
    { const r = await GP.post(loadGraph('tip').setDeliveryPricing, { expected_policy_version: 0, bands: [{ max_km: 2, cents: 3000 }, { max_km: 5.5, cents: 5000 }, { max_km: 7, cents: 7000 }], limits: [{ rid: 'x_pizza', km: 7 }, { rid: 'la_musa', km: 7 }] }, { Authorization: 'Bearer adminowner' });
      assert.deepStrictEqual([r.status, r.json && r.json.ok], [200, true], `premise: the real pricing writer saved (${r.text.slice(0, 200)})`); }
    await rtdb.ref('user_profiles/u_s8bl_member_0001').set({ phone: '50499990000', phone_hash: 'ph_u_s8bl_member_0001', created_at: 5, last_login: CLOCK, name: 'Ana' });
    const S0 = (await rtdb.ref().get()).val();
    const T0 = CLOCK;
    // [name, steps [handler, body | (clock) => body, headers], the BASE's intended statuses, the paths injected (true ⇒ both injections)]
    const MATRIX = [
      ['cash ASAP', [['createOrder', body('x_pizza', 'p8_cash', { payment_method: 'cash' }), BEARER]], [200], true],
      ['cash HELD (scheduled)', [['createOrder', (c) => body('x_pizza', 'p8_held', { payment_method: 'cash', scheduled_for: slotFrom(c) }), BEARER]], [200], true],
      ['cash app delivery + PIN', [['createOrder', () => cappDelivery('p8_cdel', 'cash'), APP_H]], [200], false],
      ['cash id-keyed (La Musa)', [['createOrder', body('la_musa', 'p8_lm', { payment_method: 'cash' }), BEARER]], [200], false],
      ['hosted card', [['chargeOnlineOrder', body('x_pizza', 'p8_host'), BEARER]], [200], true],
      ['hosted app delivery + PIN', [['chargeOnlineOrder', () => cappDelivery('p8_hdel', 'online'), APP_H]], [200], false],
      ['hosted scheduled', [['chargeOnlineOrder', (c) => body('x_pizza', 'p8_hsch', { scheduled_for: slotFrom(c) }), BEARER]], [200], false],
      ['sdk delivery + PIN', [['placeSdkOrder', sdkBody('sdk_261204-120001-S8BXPARX', 'att_s8bl_parity_0000001'), SDK_HDR]], [200], true],
    ];
    let k = 0;
    const runOn = async (side, steps, stubs) => {
      CLOCK = T0 + k * 3600e3;   // the SAME instant on both sides
      REC.stop(); await rtdb.ref().set(S0);
      RSEQ = 0;
      const h = loadGraph(side, stubs);
      const out = [];
      for (const [fn, b0, hdr] of steps) {
        REC.stop(); await rtdb.ref('rate_limits').remove(); await rtdb.ref('recent_order_content').remove();
        const b = typeof b0 === 'function' ? b0(CLOCK) : b0;
        const before = (await rtdb.ref().get()).val() || {};
        REC.start();
        const r = await GP.post(h[fn], b, hdr);
        await new Promise((res) => setTimeout(res, 400));   // fire-and-forget writes settle
        const writes = GP.markEchoes(REC.stop(), before);
        const after = (await rtdb.ref().get()).val() || {};
        const m = GP.markRequestEchoes(writes, after, r.json);   // EXACT server-resolved values only (Codex #644 P2-1)
        out.push({ status: r.status, headers: r.headers, body: m.body, writes: m.writes });
      }
      return GP.canon({ out });
    };
    let injected = 0; const OC_DELTA = {};
    const { preOneClockWrites } = require('../catalog/_hosted-claim-delta');
    for (const [name, steps, intended, inject] of MATRIX) {
      k += 1;
      const b = await runOn('base', steps, {});
      assert.deepStrictEqual(b.out.map((x) => x.status), intended, `${name}: the BASE reaches its INTENDED outcome (${JSON.stringify(b.out.map((x) => [x.status, x.body]))})`);
      if (/\+ PIN/.test(name)) assert.ok(/"pin":"\d{4}"/.test(JSON.stringify(b.out.map((o) => o.writes))), `${name}: premise — the delivery PIN is issued (its effect is compared)`);
      assert.ok(b.out.every((o) => o.writes.some((e) => e.op === 'read')) && b.out.every((o) => o.writes.some((e) => e.op !== 'read')), `${name}: premise — reads AND writes are recorded`);
      for (const mode of ['normal', ...(inject ? ['throws', 'label_missing'] : [])]) {
        const count = { n: 0 }; const label = mode === 'normal' ? name : `${name} [${mode}]`;
        // payouts one-clock (12-09): the hosted create stores created_at = the request now (CLOCK) — the declared delta through the ONE shared
        // helper (catalog/_hosted-claim-delta preOneClockWrites: the candidate's positive one-clock proof; the BASE's sentinel + every value derived
        // from it → the request now), COUNTED + pinned below; the candidate itself is compared untouched
        const t = toBaseForm(await runOn('tip', steps, mode === 'normal' ? {} : INJECT[mode]), mode, label, count);
        if (/^sdk /.test(name)) assert.ok(t.out.some((o) => (o.writes || []).some((w) => /^orders\/[^/]+$/.test(String(w.path)) && w.value && w.value.created_at && w.value.created_at['.sv'] === 'timestamp' && Object.keys(w.value.created_at).length === 1)), `🔴 ${label}: the SDK order write still carries the SERVER sentinel created_at (one-clock touches the hosted create only)`);
        assert.ok(count.n > 0, `🔴 ${label}: the candidate wrote its allocation snapshot (non-vacuity)`);
        assert.deepStrictEqual(t, preOneClockWrites(`hosted.${label}`, b, t, CLOCK, OC_DELTA), `🔴 ${label}: the CANDIDATE's status / headers / body / ORDERED reads + writes differ from the BASE (beyond v2 + lines)`);
        if (mode !== 'normal') injected += 1;
        ok(`${label}: base ≡ candidate (${intended.join(', ')}; ${count.n} snapshot(s), v2${mode === 'normal' ? ' + lines' : ', no lines'})`);
      }
    }
    assert.deepStrictEqual(OC_DELTA, { oneClockByLabel: { 'hosted.hosted card': 1, 'hosted.hosted card [throws]': 1, 'hosted.hosted card [label_missing]': 1, 'hosted.hosted app delivery + PIN': 1, 'hosted.hosted scheduled': 1 } }, `🔴 the one-clock delta is PINNED: the hosted creates only, never cash / SDK (${JSON.stringify(OC_DELTA)})`);
    assert.strictEqual(injected, 8, `🔴 both injections ran on all four entry paths (${injected})`);
    FINISHED = true;
    console.log(`\ns8bl-parity (emulator): OK (${n})`);
    process.exit(0);
  } catch (e) { console.error('s8bl-parity FAILED:', e && (e.stack || e)); process.exit(1); }
})();
