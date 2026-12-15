'use strict';
// B12b commit 2 (Codex #874; advisor rulings 2026-12-14) — THE WEEKEND CHECK APPLIES TO A NEW ADMISSION ONLY, through the REAL
// createOrder / chargeOnlineOrder handlers on the emulator. Pre-existing, live and money-adjacent: a card attempt started late on a
// Sunday and retried on Monday was answered 400 weekend_only although its checkout was live (or being created, or already PAID).
//   WE-FRESH     a NEW card order on a weekday with a weekend-only dish ⇒ 400 weekend_only, nothing written (exactly as before)
//   WE-REUSE     a live Sunday checkout, retried on Monday ⇒ 200, the SAME checkout, no second attempt
//   WE-PROGRESS  a Sunday checkout still being created, retried on Monday ⇒ 202 in_progress, no weekend_only, no second attempt
//   WE-PAID      a paid Sunday order, retried on Monday ⇒ 409 Already paid, never weekend_only
//   WE-DRIFT     a Monday retry whose checkout expires between the classification and the acquire ⇒ the menu guard refuses the fresh
//                issuance (503 menu_updating, Retry-After 2, no attempt); the client's retry is then a new admission ⇒ 400 weekend_only
//   WE-UNKNOWN   a live Sunday checkout, retried on Monday while the classification read FAILS ⇒ 503 menu_updating, Retry-After 2 —
//                UNKNOWN, never the weekend_only decline (Codex #889, rule 17); no second attempt; the next retry gets the SAME checkout
//   WE-MISSING   a Sunday order whose referenced attempt record is GONE, retried on Monday ⇒ 503 menu_updating, Retry-After 2 — nothing is
//                positively known about its checkout, so never the weekend_only decline (Codex #890); no attempt, no checkout
//   WE-MYSTERY   a Sunday attempt in a state the server does not recognise ⇒ the same 503, the attempt untouched
//   WE-MALFORMED a classification that is not one the classifier produces ({}) ⇒ the same 503; the next retry gets the SAME checkout
//   WE-CASH      a Sunday cash order re-sent on Monday ⇒ the idempotent 200 (the replay answers before the weekend check)
//   WE-PICKUP    the pickup-only rule is on the same footing: a pickup checkout being created, retried as DELIVERY ⇒ never
//                pickup_only_item, no second attempt
// Run: npm run test:weekend-existing  (emulators: database, firestore)
require('./_emulator-required')('database', 'firestore');

const assert = require('assert');
const http = require('http');
const express = require('express');
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
process.env.MAKE_SECRET = process.env.MAKE_SECRET || 'we-secret';
process.env.PIXELPAY_RETURN_URL_LA_MUSA = process.env.PIXELPAY_RETURN_URL_LA_MUSA || 'https://lamusa.test';

// ONE clock for the handlers: real time plus an offset the cells move (Sunday 23:50 → Monday 00:10, Honduras time).
const REAL_NOW = Date.now.bind(Date); let CLOCK_OFFSET = 0;
Date.now = () => REAL_NOW() + CLOCK_OFFSET;

const stub = (rel, exportsOf) => { const p = require.resolve(rel); const real = require(rel); require.cache[p] = { id: p, filename: p, loaded: true, children: [], paths: [], exports: exportsOf(real) }; };
stub('../whatsapp', (r) => ({ ...r, isEnabledForRestaurant: async () => false, sendMessage: async () => ({ ok: true }) }));
// PixelPay's HTTP only: the answer is the stub's, and one call can be HELD open so its attempt stays «creating» (the real in-flight state)
let HOLD = null; const CHARGED = [];
stub('../pixelpay-hosted', (r) => ({ ...r, createHostedCharge: async (q) => { CHARGED.push(q.pixelpayOrderId); if (HOLD) await HOLD; return { ok: true, url: `https://pay.test/${q.pixelpayOrderId}` }; } }));
stub('firebase-admin/auth', (r) => ({ ...r, getAuth: () => ({ verifyIdToken: async (t) => ({ uid: String(t), customer: true }) }) }));
let DRIFT = null; let CLASSIFY_DOWN = 0; let MALFORMED = 0;   // MALFORMED: the classification answers an object the classifier never produces   // CLASSIFY_DOWN: the classification read fails (the real function is not reached — a failed read answers nothing)
stub('../pixelpay-hosted-charge', (r) => ({ ...r, classifyHostedAttempt: async (...a) => { if (CLASSIFY_DOWN > 0) { CLASSIFY_DOWN -= 1; throw new Error('classification read failed (test)'); } const c = await r.classifyHostedAttempt(...a); if (MALFORMED > 0) { MALFORMED -= 1; return {}; } if (DRIFT) await DRIFT(a[1]); return c; } }));

const app = require('../index.js');
const admin = require('firebase-admin');
const rtdb = admin.database();
const fs = admin.firestore();
const realPublish = require('../catalog/catalog-publish');
const { buildPublishCandidate } = require('../tools/publish-version');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { sourceRefOf, canonicalize } = require('../catalog/source-store');
const { makeRtdbMirror } = require('../catalog/mirror-rtdb');
const { HOSTED_TTL_MS } = require('../pixelpay-hosted-charge');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('weekend-existing-attempt: FAILED — exited without completing'); process.exitCode = 1; } });

const RID = 'x_pizza';
const OPENH = { open: true, start: '00:00', end: '24:00' };
const HOURS = { sun: OPENH, mon: OPENH, tue: OPENH, wed: OPENH, thu: OPENH, fri: OPENH, sat: OPENH };
const MIN = 60000;
// the next Sunday 23:50, Honduras time (UTC−6) = Monday 05:50 UTC
const sundayNight = () => { const now = REAL_NOW(); const hn = new Date(now - 6 * 3600000);
  for (let d = 0; d <= 7; d += 1) { const t = Date.UTC(hn.getUTCFullYear(), hn.getUTCMonth(), hn.getUTCDate() + d, 23 + 6, 50, 0); if (new Date(t - 6 * 3600000).getUTCDay() === 0 && t > now) return t; }
  throw new Error('no Sunday'); };
const setClock = (t) => { CLOCK_OFFSET = t - REAL_NOW(); };
const dayHN = () => new Date(Date.now() - 6 * 3600000).getUTCDay();

function post(handler, body) {
  return new Promise((resolve, reject) => {
    const w = express(); w.use(express.json()); w.use(handler);
    const s = http.createServer(w).listen(0, '127.0.0.1', async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${s.address().port}/`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.MAKE_SECRET}`, 'x-firebase-id-token': 'u_we' }, body: JSON.stringify(body) });
        const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (_) {}
        s.close(() => resolve({ status: r.status, json: j, text: t, retryAfter: r.headers.get('retry-after') }));
      } catch (e) { s.close(() => reject(e)); }
    });
  });
}
let PH = 0; const phone = () => `9955${String(PH += 1).padStart(4, '0')}`;
const bodyOf = (oid, method, it, ph, extra = {}) => ({ restaurant_id: RID, order_id: oid, customer_name: 'Weekend', customer_phone: ph, customer_email: 'we@example.com',
  items_text: `1x ${it.key}`, order_type: 'pickup', payment_method: method, items: [{ name: it.key, qty: 1, price: it.price, extras: [] }], ...extra });
const send = async (b) => { await rtdb.ref('rate_limits').remove(); await rtdb.ref('recent_order_content').remove(); return post(b.payment_method === 'online' ? app.chargeOnlineOrder : app.createOrder, b); };
const order = async (oid) => (await rtdb.ref(`orders/${oid}`).get()).val();
const attemptsOf = async (oid) => Object.entries((await rtdb.ref('payment_attempts').get()).val() || {}).filter(([, a]) => a && a.order_id === oid).map(([id, a]) => ({ id, state: a.hosted_state }));
const until = async (what, f) => { for (let i = 0; i < 200; i += 1) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } throw new Error(`timed out waiting for ${what}`); };
const WEEKEND = (it) => ({ ok: false, error: 'weekend_only', item: it.key, message: `${it.display.name} solo se vende viernes, sábado y domingo.` });

(async () => {
  const src = canonicalize(buildSourceFromCode(RID));
  await sourceRefOf(fs, RID).set(src);
  const { input } = buildPublishCandidate(RID, { activeVersionId: null }, { source_sha: 'we-seed' });
  await realPublish.publishVersion(fs, RID, input, { expected: { activeVersionId: null }, mirror: makeRtdbMirror(rtdb) });
  await rtdb.ref(`restaurants/${RID}/identity`).set({ name: 'X', phone: '+504', active: true, hub_lat: 14.1, hub_lng: -87.2, delivery_radius_km: 8, version: 1, hours: HOURS });
  const NY = src.items.find((i) => src.structure.weekend_only_cats.includes(i.display.cat) && src.structure.pickup_only_cats.includes(i.display.cat));
  assert.ok(NY, 'premise: the catalog states a dish that is weekend-only AND pickup-only');
  const SUN = sundayNight(); const MON = SUN + 20 * MIN;
  assert.ok(20 * MIN < HOSTED_TTL_MS, 'premise: a Sunday 23:50 checkout is still live at Monday 00:10');

  // ── Sunday 23:50: the orders that Monday will retry ──
  setClock(SUN); assert.strictEqual(dayHN(), 0, 'premise: the clock says Sunday');
  const mk = async (oid, method = 'online', extra = {}) => { const b = bodyOf(oid, method, NY, phone(), extra); const r = await send(b); assert.strictEqual(r.status, 200, `setup ${oid}: ${r.text.slice(0, 200)}`); return { b, r }; };
  const reuse = await mk('we_reuse'); const paid = await mk('we_paid'); const drift = await mk('we_drift'); const unknown = await mk('we_unknown'); const missing = await mk('we_missing'); const mystery = await mk('we_mystery'); const malformed = await mk('we_malformed'); const cash = await mk('we_cash', 'cash');
  await rtdb.ref('orders/we_paid/payment_status').set('confirmed');
  // two checkouts still being created when Monday comes (their gateway calls are held open)
  let release; HOLD = new Promise((r) => { release = r; });
  const prog = bodyOf('we_progress', 'online', NY, phone()); const progFirst = send(prog);
  // «being created» is observed where it happens: the handler has CALLED the gateway (and is parked on the hold). Nothing is read from the
  // database while the handler is still working — only once it waits — and the stored state is then asserted, not assumed.
  const creating = async (oid) => { await until(`${oid} reaching the gateway`, async () => CHARGED.some((x) => String(x).startsWith(`${oid}-`)));
    const o = await order(oid); const st = (await rtdb.ref(`payment_attempts/${o.active_attempt_id}/hosted_state`).get()).val();
    assert.strictEqual(st, 'creating', `premise: ${oid}'s attempt is being created`); return o.active_attempt_id; };
  const progAttempt = await creating('we_progress');
  const pk = bodyOf('we_pickup', 'online', NY, phone()); const pkFirst = send(pk);
  const pkAttempt = await creating('we_pickup');

  // ── Monday 00:10 ──
  setClock(MON); assert.strictEqual(dayHN(), 1, 'premise: the clock says Monday');
  {
    const c0 = CHARGED.length; const b = bodyOf('we_fresh', 'online', NY, phone()); const r = await send(b);
    assert.deepStrictEqual([r.status, r.json], [400, WEEKEND(NY)], `🔴 WE-FRESH: a NEW card order on a Monday is refused weekend_only (${r.text.slice(0, 200)})`);
    assert.deepStrictEqual([await order('we_fresh'), await attemptsOf('we_fresh'), CHARGED.length - c0], [null, [], 0], '🔴 WE-FRESH-NOTHING: no order, no attempt, no checkout');
    ok('a NEW card order with a weekend-only dish on a Monday: 400 weekend_only, nothing written (as before)');
  }
  {
    const c0 = CHARGED.length; const before = await attemptsOf('we_reuse'); const r = await send(reuse.b);
    assert.deepStrictEqual([r.status, r.json && r.json.error || null, r.json && r.json.checkout_url], [200, null, reuse.r.json.checkout_url], `🔴 WE-REUSE: a live Sunday checkout retried on Monday is honoured, the SAME checkout (${r.text.slice(0, 200)})`);
    assert.deepStrictEqual([await attemptsOf('we_reuse'), CHARGED.length - c0], [before, 0], '🔴 WE-REUSE-ONE: no second attempt, no second checkout');
    ok('a live Sunday checkout retried on Monday: the same checkout, one attempt');
  }
  {
    const c0 = CHARGED.length; const r = await send(prog);
    assert.deepStrictEqual([r.status, r.json && r.json.status, r.json && r.json.error || null], [202, 'in_progress', null], `🔴 WE-PROGRESS: a checkout being created, retried on Monday ⇒ 202 in_progress, never weekend_only (${r.text.slice(0, 200)})`);
    assert.deepStrictEqual([await attemptsOf('we_progress'), CHARGED.length - c0], [[{ id: progAttempt, state: 'creating' }], 0], '🔴 WE-PROGRESS-ONE: no second attempt, no second checkout');
    ok('a Sunday checkout still being created, retried on Monday: 202 in_progress, one attempt');
  }
  {
    const c0 = CHARGED.length; const r = await send(bodyOf('we_pickup', 'online', NY, pk.customer_phone, { order_type: 'delivery', lat: 14.105, lng: -87.2, pin_confirmed: true, address_detected: 'Calle', address_details: 'portón' }));
    assert.notStrictEqual(r.json && r.json.error, 'pickup_only_item', `🔴 WE-PICKUP: an existing attempt is never answered with the pickup-only refusal (${r.status} ${r.text.slice(0, 200)})`);
    assert.notStrictEqual(r.json && r.json.error, 'weekend_only', `🔴 WE-PICKUP-WEEKEND: nor with weekend_only (${r.status} ${r.text.slice(0, 200)})`);
    assert.deepStrictEqual([await attemptsOf('we_pickup'), CHARGED.length - c0], [[{ id: pkAttempt, state: 'creating' }], 0], '🔴 WE-PICKUP-ONE: no second attempt, no second checkout');
    console.log(`    (the changed retry was answered ${r.status} ${r.json && (r.json.error || r.json.status)})`);
    ok('a pickup checkout being created, retried as DELIVERY: never pickup_only_item, one attempt');
  }
  // the held creations finish as the Sunday requests they are — BEFORE the cells below, so no later gateway call can wait on the hold
  release(); HOLD = null;
  const [a, b] = [await progFirst, await pkFirst];
  assert.deepStrictEqual([a.status, b.status], [200, 200], `premise: the two held Sunday requests completed (${a.text.slice(0, 120)} | ${b.text.slice(0, 120)})`);
  {
    const r = await send(paid.b);
    assert.deepStrictEqual([r.status, r.json && r.json.error], [409, 'Already paid'], `🔴 WE-PAID: a paid Sunday order retried on Monday says it is paid, never weekend_only (${r.text.slice(0, 200)})`);
    ok('a PAID Sunday order retried on Monday: 409 Already paid');
  }
  {
    // the classification read fails on this retry: the server cannot say whether this is a new admission or the live Sunday checkout
    const c0 = CHARGED.length; const before = await attemptsOf('we_unknown');
    CLASSIFY_DOWN = 1; const r = await send(unknown.b);
    assert.strictEqual(CLASSIFY_DOWN, 0, 'premise: the request reached the classification, and it failed');
    assert.deepStrictEqual([r.status, r.json && r.json.error, r.retryAfter], [503, 'menu_updating', '2'], `🔴 WE-UNKNOWN: a failed classification is UNKNOWN — the retryable 503, never the weekend_only decline (${r.text.slice(0, 200)})`);
    assert.deepStrictEqual([await attemptsOf('we_unknown'), CHARGED.length - c0], [before, 0], '🔴 WE-UNKNOWN-NONE: no second attempt, no second checkout');
    const again = await send(unknown.b);
    assert.deepStrictEqual([again.status, again.json && again.json.error || null, again.json && again.json.checkout_url], [200, null, unknown.r.json.checkout_url], `🔴 WE-UNKNOWN-RETRY: the retry, classified, is the live Sunday checkout — the SAME one (${again.text.slice(0, 200)})`);
    assert.deepStrictEqual([await attemptsOf('we_unknown'), CHARGED.length - c0], [before, 0], '🔴 WE-UNKNOWN-RETRY-ONE: still one attempt, one checkout');
    ok('a live Sunday checkout retried on Monday while the classification read fails: 503 menu_updating (retryable), then the same checkout');
  }
  {
    // Codex #890: «fresh» that rests on NOTHING KNOWN is not a new admission. The pointer names an attempt whose record is gone.
    const at = (await order('we_missing')).active_attempt_id; assert.ok(at, 'premise: we_missing references an attempt');
    await rtdb.ref(`payment_attempts/${at}`).remove();
    const c0 = CHARGED.length; const r = await send(missing.b);
    assert.deepStrictEqual([r.status, r.json && r.json.error, r.retryAfter], [503, 'menu_updating', '2'], `🔴 WE-MISSING: a referenced attempt with no record is UNKNOWN — the retryable 503, never weekend_only (${r.text.slice(0, 200)})`);
    assert.deepStrictEqual([(await order('we_missing')).active_attempt_id, await attemptsOf('we_missing'), CHARGED.length - c0], [at, [], 0], '🔴 WE-MISSING-NONE: the pointer untouched, no attempt, no checkout');
    ok('a Sunday order whose attempt record is gone, retried on Monday: 503 menu_updating, nothing written');
  }
  {
    const at = (await order('we_mystery')).active_attempt_id;
    await rtdb.ref(`payment_attempts/${at}/hosted_state`).set('mystery');
    const before = await attemptsOf('we_mystery'); const c0 = CHARGED.length; const r = await send(mystery.b);
    assert.deepStrictEqual([r.status, r.json && r.json.error, r.retryAfter], [503, 'menu_updating', '2'], `🔴 WE-MYSTERY: an unrecognised attempt state is UNKNOWN — the retryable 503, never weekend_only (${r.text.slice(0, 200)})`);
    assert.deepStrictEqual([await attemptsOf('we_mystery'), CHARGED.length - c0], [before, 0], '🔴 WE-MYSTERY-NONE: the attempt untouched, no checkout');
    ok('a Sunday attempt in an unrecognised state, retried on Monday: 503 menu_updating, nothing written');
  }
  {
    const before = await attemptsOf('we_malformed'); const c0 = CHARGED.length;
    MALFORMED = 1; const r = await send(malformed.b);
    assert.strictEqual(MALFORMED, 0, 'premise: the request reached the classification, and it answered {}');
    assert.deepStrictEqual([r.status, r.json && r.json.error, r.retryAfter], [503, 'menu_updating', '2'], `🔴 WE-MALFORMED: a classification the classifier never produces is UNKNOWN — the retryable 503 (${r.text.slice(0, 200)})`);
    assert.deepStrictEqual([await attemptsOf('we_malformed'), CHARGED.length - c0], [before, 0], '🔴 WE-MALFORMED-NONE: no second attempt, no second checkout');
    const again = await send(malformed.b);
    assert.deepStrictEqual([again.status, again.json && again.json.error || null, again.json && again.json.checkout_url], [200, null, malformed.r.json.checkout_url], `🔴 WE-MALFORMED-RETRY: the retry, classified, is the live Sunday checkout — the SAME one (${again.text.slice(0, 200)})`);
    ok('a malformed classification: 503 menu_updating, then the same live checkout on the retry');
  }
  {
    const r = await send(cash.b);
    assert.deepStrictEqual([r.status, r.json && r.json.idempotent, r.json && r.json.order_id], [200, true, 'we_cash'], `🔴 WE-CASH: a Sunday cash order re-sent on Monday is the idempotent 200 (${r.text.slice(0, 200)})`);
    ok('a Sunday cash order re-sent on Monday: the idempotent 200');
  }
  {
    // the checkout dies between the classification (reuse ⇒ honoured, guard armed) and the acquire ⇒ a FRESH issuance would be needed
    const before = await attemptsOf('we_drift'); const c0 = CHARGED.length; const live = (await order('we_drift')).active_attempt_id;
    DRIFT = async () => { DRIFT = null; await rtdb.ref(`payment_attempts/${live}/hosted_expires_at`).set(1); };
    const d = await send(drift.b); DRIFT = null;
    assert.deepStrictEqual([d.status, d.json && d.json.error, d.retryAfter], [503, 'menu_updating', '2'], `🔴 WE-DRIFT: the armed guard refuses the fresh issuance (${d.text.slice(0, 200)})`);
    assert.deepStrictEqual([(await attemptsOf('we_drift')).map((a) => a.id), CHARGED.length - c0], [before.map((a) => a.id), 0], '🔴 WE-DRIFT-NONE: no fresh attempt, no checkout');
    const again = await send(drift.b);
    assert.deepStrictEqual([again.status, again.json], [400, WEEKEND(NY)], `🔴 WE-DRIFT-RETRY: the retry is a new admission on a Monday ⇒ 400 weekend_only (${again.text.slice(0, 200)})`);
    assert.deepStrictEqual([(await attemptsOf('we_drift')).map((a) => a.id), CHARGED.length - c0], [before.map((a) => a.id), 0], '🔴 WE-DRIFT-RETRY-NONE: still no fresh attempt, no checkout');
    ok('a Monday retry whose checkout expires mid-request: 503 menu_updating (no attempt), then 400 weekend_only on the retry');
  }

  FINISHED = true;
  console.log(`\nweekend-existing-attempt: OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error('weekend-existing-attempt FAILED:', e && (e.stack || e)); process.exit(1); });
