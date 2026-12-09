'use strict';
// D4 (Codex handler r1 P1 + r2 design gaps) — hosted no-regression, DETERMINISTICALLY, BASE vs TIP, through the real exports.
//   (a) ISOLATED graphs: every scenario loads a FRESH module graph per side — the BASE graph from git (53edc481, the WHOLE
//       transitive relative graph, so no tip module ever leaks into it) and the TIP graph from the working tree — so caches start
//       cold on both sides. Shared: node_modules and the ONE firebase-admin app (lib/admin.js, asserted byte-identical at base).
//   (b) ORDERED writes, type-preserving: every RTDB write (set / update / remove / push / transaction) is recorded in order with
//       its CLIENT-side value (a server timestamp stays the {'.sv'} sentinel), and EVERY response header except date / connection.
//   (c) TIME is pinned (a logical clock, the same instant for both sides of a scenario); each scenario first asserts that the BASE
//       reaches its INTENDED outcome, then that the TIP is identical.
//   (d) the matrix: fresh issuance + reuse, a changed cart, closed, the pause, an 86'd item, pause + 86'd (competing), malformed
//       bearers, an unknown restaurant, cash fresh + retry, DELIVERY, SCHEDULED, REDEMPTION (quote-token path) and the
//       MISSING-ATTEMPT recovery. Random ids (attempt / poll / push keys) are renamed in first-appearance order.
// The one ACCEPTED difference (advisor): log order only. Run: npm run test:sdk-hosted-parity
require('./_emulator-required')('database', 'firestore');
const REAL_NOW = Date.now.bind(Date);
let CLOCK = REAL_NOW() + 3600 * 1000;
Date.now = () => CLOCK;

const assert = require('assert');
const LD = require('./_ledger-declared');   // LEDGER S1: the declared snapshot writes (exact leaves, value-checked)
const http = require('http');
const path = require('path');
const fsys = require('fs');
const Module = require('module');
const { execFileSync } = require('child_process');
const express = require('express');
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
process.env.MAKE_SECRET = process.env.MAKE_SECRET || 'sdk-parity-secret';
process.env.QUOTE_TOKEN_SECRET = process.env.QUOTE_TOKEN_SECRET || 'sdk-parity-quote-secret';
process.env.PIXELPAY_RETURN_URL_LA_MUSA = process.env.PIXELPAY_RETURN_URL_LA_MUSA || 'https://lm.example';
// the external effects: stubbed IDENTICALLY in both graphs
const STUBS = {
  'whatsapp.js': (r) => ({ ...r, isEnabledForRestaurant: async () => false, sendMessage: async () => ({ ok: true }) }),
  'pixelpay-hosted.js': (r) => ({ ...r, createHostedCharge: async (q) => ({ ok: true, url: `https://pay.test/${q.pixelpayOrderId}` }) }),
};
{ const p = require.resolve('firebase-admin/auth'); const real = require('firebase-admin/auth'); require.cache[p] = { id: p, filename: p, loaded: true, children: [], paths: [], exports: { ...real, getAuth: () => ({ verifyIdToken: async (t) => ({ uid: String(t), customer: true }) }) } }; }

const DIR = path.join(__dirname, '..');
const REPO = path.join(DIR, '..');
const BASE = '53edc481';
const SHARED = new Set(['xpizza-functions/lib/admin.js']);   // the ONE process-wide firebase-admin app
require('../lib/admin');
const admin = require('firebase-admin');
const rtdb = admin.database();
const fs = admin.firestore();
const GP = require('./_graph-parity');   // THE base-vs-candidate trace harness (moved here → test/_graph-parity.js; rule 4)
const { loadGraph, readSrc } = GP.makeLoader({ repo: REPO, base: BASE, shared: SHARED, stubs: Object.fromEntries(Object.entries(STUBS).map(([b, fn]) => [`xpizza-functions/${b}`, fn])) });
assert.strictEqual(readSrc('base', 'xpizza-functions/lib/admin.js'), readSrc('tip', 'xpizza-functions/lib/admin.js'), 'premise — the shared admin module is byte-identical at base and tip');
const REC = GP.recorder(rtdb);   // (b) the ORDERED write recorder
const { post, canon, markEchoes } = GP; const wipe = () => GP.wipe(rtdb, fs);
// random ids renamed in first-appearance order (type-preserving otherwise)
// LEDGER S1 (cb008ac98): the TIP's DECLARED snapshot writes — the ledger_alloc/<oid> key of the cash create update and the `ledger` field
// of the hosted claim transaction. EACH removed write's OWN payload (Codex #120 #2) is checked against the real writer (test/_ledger-
// declared: alloc-snapshot of the STORED order, the posted body, the sent headers) and BOUND to this request's order id; the cash
// payload carries the server-timestamp sentinel as created_at (resolved by the same write), the hosted one the committed order time
// (bounded). Only that key / that field is removed from that ONE write; every other byte stays compared. → the number removed
async function declareLedger(writes, body, hdr) {
  let n = 0; const oid = body && body.order_id;
  const order = oid ? (await rtdb.ref(`orders/${oid}`).get()).val() : null;
  for (const e of writes) {
    if (e.op === 'update' && e.path === '' && e.value && typeof e.value === 'object') {
      for (const k of Object.keys(e.value)) {
        if (!/^ledger_alloc\//.test(k)) continue;
        assert.strictEqual(k, `ledger_alloc/${oid}`, `🔴 parity: the snapshot key is bound to THIS request's order (${k} vs ${oid})`);
        const payload = e.value[k]; const expected = LD.expectedSnapshot(order, { body, headers: hdr });
        assert.deepStrictEqual(payload && payload.created_at, { '.sv': 'timestamp' }, `🔴 parity ${k}: the written created_at is the server-timestamp sentinel`);
        const { created_at: _p, ...pRest } = payload; const { created_at: _e, ...eRest } = expected;
        const wRest = LD.stored(pRest);   // S8b-L: written lines are checked by THE shared helper (validator + L3 binding), then compared like every key
        assert.deepStrictEqual(wRest, LD.withWrittenLines(eRest, wRest, `parity ${k}`), `🔴 parity ${k}: the WRITTEN payload is exactly the real writer's (alloc-snapshot of the stored order)`);
        delete e.value[k]; n += 1;
      }
    }
    if (e.op === 'transaction' && /^payment_attempts\/[^/]+$/.test(e.path) && e.value && typeof e.value === 'object' && e.value.ledger) {
      assert.strictEqual(e.value.order_id, oid, `🔴 parity: the claimed attempt ${e.path} is bound to THIS request's order`);
      LD.declaredLeaves({ root: `${e.path}/ledger`, written: e.value.ledger, expected: LD.expectedSnapshot(order, { body, headers: hdr, hosted: true }), label: `parity ${e.path}/ledger (the written payload)`, createdAtSkewMs: LD.HOSTED_SKEW_MS });
      delete e.value.ledger; n += 1;
    }
  }
  return n;
}
const OPENH = { open: true, start: '00:00', end: '24:00' };
const HOURS = { sun: OPENH, mon: OPENH, tue: OPENH, wed: OPENH, thu: OPENH, fri: OPENH, sat: OPENH };
const HUB = { lat: 14.1, lng: -87.2 };
const PIN = { lat: HUB.lat + 1 / 111.195, lng: HUB.lng };
const LINE = { x_pizza: { name: 'Margherita', qty: 1, price: 0 }, la_musa: { id: 'rice_02', name: 'rice_02', qty: 1, price: 0 } };
const body = (rid, oid, extra = {}) => ({ restaurant_id: rid, order_id: oid, customer_name: 'Ana Pérez', customer_phone: '99770001', customer_email: 'ana.perez@gmail.com',
  items_text: `1x ${LINE[rid].name}`, order_type: 'pickup', payment_method: 'online', items: [LINE[rid]], ...extra });
const BEARER = { Authorization: `Bearer ${process.env.MAKE_SECRET}` };
// PLAN-3a-order-owner (07a23b7f7; DECISIONS 2026-11-18 RULING: no identity presented on a member/guest replay ⇒ ownerOf is
// 'unverifiable' ⇒ the idempotent 200 carries tracking_token null): the ONE reviewed delta against the base — the identity-less
// cash retry. Expected tip = the base with that 200's tracking_token null and its content-length recomputed for that body;
// premises: the base retry was the idempotent 200 WITH a token, and neither request presented an identity. Counted.
const OWNER_DELTA = { n: 0 };
// #10 pending-sweep (Codex #198 P2-2; advisor ruling 11-28): a same-pointer RECOVERY stamps orders/{id}/active_attempt_at (the pointer's
// own time, so a sweep that judged the order before it no-ops). The SECOND reviewed delta: dropped from the TIP's order writes through the
// ONE shared declared-delta helper, counted per scenario and pinned below (the recovery scenario only, exactly once).
const PS_DELTA = {};
const OC_DELTA = {}; const { preOneClockWrites } = require('../catalog/_hosted-claim-delta');   // payouts one-clock (12-09)
function dropPointerTime(name, tip) {
  const { prePendingSweep } = require('../catalog/_hosted-claim-delta');
  for (const o of tip.out) for (const w of o.writes || []) {
    const m = /^orders\/([^/]+)$/.exec(w.path || '');
    if (m && w.value && typeof w.value === 'object') w.value = prePendingSweep(`hosted.${name}`, { data: { orders: { [m[1]]: w.value } } }, PS_DELTA).data.orders[m[1]];
  }
  return tip;
}
// my-orders-3a (e26c20f6f, Codex #47): a MEMBER order's reorder price snapshot is format v2 ({ v:2, lines:[{ unit_cents, line_cents,
// extras? }] }; reorder-normalize.js). The THIRD reviewed delta: the one scenario that presents an identity (the redemption) expects
// the base's snapshot with `v` 1 → 2 and NOTHING else (its one line has no extras, so the lines are equal). Premises + counted.
const SNAP_DELTA = { n: 0 };
function declaredSnapshotV2(name, base) {
  const want = JSON.parse(JSON.stringify(base));
  const walk = (x) => {
    if (!x || typeof x !== 'object') return;
    for (const [k, v] of Object.entries(x)) {
      if (k === 'reorder_price_snapshot' || k.endsWith('/reorder_price_snapshot')) {
        assert.ok(v && v.v === 1 && Array.isArray(v.lines) && v.lines.every((l) => l && l.extras === undefined), `${name}: premise — the base's snapshot is v1 with extras-free lines (${JSON.stringify(v)})`);
        v.v = 2; SNAP_DELTA.n += 1;
      } else walk(v);
    }
  };
  walk(want);
  assert.ok(SNAP_DELTA.n > 0, `${name}: premise — the base wrote a member price snapshot (non-vacuity)`);
  return want;
}
function declaredTip(name, steps, base) {
  if (name === 'redemption (quote-token path)') return declaredSnapshotV2(name, base);
  if (name !== 'cash: fresh + its retry') return base;
  assert.ok(steps.every((st) => Array.isArray(st) && !st[2]['x-firebase-id-token']), `${name}: premise — no step presents an identity`);
  const want = JSON.parse(JSON.stringify(base));
  const r = want.out[1];
  assert.ok(r && r.status === 200 && r.body && r.body.idempotent === true && typeof r.body.tracking_token === 'string', `${name}: premise — the base retry is the idempotent 200 with a token (${JSON.stringify(r && r.body)})`);
  r.body.tracking_token = null;
  r.headers['content-length'] = String(Buffer.byteLength(JSON.stringify(r.body)));
  OWNER_DELTA.n += 1;
  return want;
}

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('sdk-hosted-parity: FAILED — exited without completing'); process.exitCode = 1; } });

(async () => {
  try {
    { // the canonicaliser's own rule (Codex r3 P2-1), proven every run: ONLY a preserved server echo is canonicalised
      const before = { orders: { o1: { created_at: 1794000000000 } } };
      const w = markEchoes([{ op: 'transaction', path: 'orders/o1', value: { created_at: 1794000000000 } }, { op: 'transaction', path: 'orders/o1', value: { created_at: 0 } },
        { op: 'set', path: 'orders/o2', value: { created_at: 1794000000000 } }, { op: 'update', path: '', value: { 'orders/o1/created_at': 1794000000000, 'user_rewards/u/r/reservations/o1': { created_at: 1794000000123 } } }], before);
      assert.deepStrictEqual(w.map((e) => e.value), [{ created_at: '<server-ts-echo>' }, { created_at: 0 }, { created_at: 1794000000000 }, { 'orders/o1/created_at': '<server-ts-echo>', 'user_rewards/u/r/reservations/o1': { created_at: 1794000000123 } }],
        'premise — markEchoes canonicalises ONLY a preserved echo; a changed number (0), a new path and an application-clock value stay exact');
      const E = require('etag'); const body = '{"a":1}';
      assert.ok(E(body, { weak: true }).startsWith('W/') && E(body, { weak: true }) !== E('{"a":2}', { weak: true }), 'premise — the etag validator distinguishes bodies');
    }
    await wipe();
    const { publishVersion } = require('../catalog/catalog-publish');
    const { buildPublishCandidate } = require('../tools/publish-version');
    const { makeRtdbMirror } = require('../catalog/mirror-rtdb');
    const { availKey } = require('../avail-key');
    for (const rid of ['x_pizza', 'la_musa']) {
      await fs.collection('restaurants').doc(rid).set({ name: rid, pricing_key_mode: rid === 'la_musa' ? 'id' : 'name', active: true, schema_version: 2 });
      const seed = buildPublishCandidate(rid, { activeVersionId: null }, { source_sha: 'sdk-parity-seed' });
      await publishVersion(fs, rid, seed.input, { expected: { activeVersionId: null }, mirror: makeRtdbMirror(rtdb) });
      await rtdb.ref(`restaurants/${rid}/identity`).set({ name: rid, phone: '+504', active: true, hub_lat: HUB.lat, hub_lng: HUB.lng, delivery_radius_km: 8, version: 1, hours: HOURS });
    }
    await rtdb.ref('config/redemption_enabled').set(true);
    await rtdb.ref('user_rewards/u_par/x_pizza').set({ balance: 100, reserved: 0 });
    const S0 = (await rtdb.ref().get()).val();
    const M = availKey('Margherita');
    const T0 = CLOCK;
    const slotFrom = (now) => { const d = new Date(now + 3 * 3600e3); d.setMinutes(0, 0, 0); return d.getTime(); };   // 2–3 h ahead, on the hour
    const REWARD = { type: 'free_pizza_choice', item_id: 'Margherita', name: 'Margherita' };
    const PAID = { name: 'Carnivora', qty: 1, price: 0, extras: [] };
    // [name, setup, steps (a request [kind, body, headers] | an async (h) => body-builder step), the BASE's intended statuses]
    const MATRIX = [
      ['fresh issuance + its reuse', null, [['charge', body('x_pizza', 'par_fresh'), BEARER], ['charge', body('x_pizza', 'par_fresh'), BEARER]], [200, 200]],
      ['a changed cart on the same id', null, [['charge', body('x_pizza', 'par_cart'), BEARER], ['charge', body('x_pizza', 'par_cart', { items: [{ ...LINE.x_pizza, qty: 2 }], items_text: '2x Margherita' }), BEARER]], [200, 409]],
      ['a closed (cancelled) order', async () => rtdb.ref('orders/par_closed').set({ order_id: 'par_closed', restaurant_id: 'x_pizza', status: 'cancelled', payment_method: 'online', payment_status: 'pending', created_at: 1 }), [['charge', body('x_pizza', 'par_closed'), BEARER]], [409]],
      ['the pause', async () => rtdb.ref('order_control/la_musa/current').set({ paused: true }), [['charge', body('la_musa', 'par_pause'), BEARER]], [423]],
      ['an 86\'d item', async () => rtdb.ref(`restaurants/x_pizza/item_availability/${M}`).set({ available: false, updated_at: 1 }), [['charge', body('x_pizza', 'par_86'), BEARER]], [400]],
      ['the pause + an 86\'d item (competing)', async () => { await rtdb.ref('order_control/x_pizza/current').set({ paused: true }); await rtdb.ref(`restaurants/x_pizza/item_availability/${M}`).set({ available: false, updated_at: 1 }); }, [['charge', body('x_pizza', 'par_both'), BEARER]], [423]],
      ['malformed bearers', null, [['charge', body('x_pizza', 'par_b1'), { Authorization: 'Bearer wrong' }], ['charge', body('x_pizza', 'par_b2'), { Authorization: 'Basic x' }]], [401, 401]],
      ['an unknown restaurant', null, [['charge', body('x_pizza', 'par_rid', { restaurant_id: 'no_such_rid' }), BEARER]], [400]],
      ['cash: fresh + its retry', null, [['cash', body('x_pizza', 'par_cash', { payment_method: 'cash' }), BEARER], ['cash', body('x_pizza', 'par_cash', { payment_method: 'cash' }), BEARER]], [200, 200]],
      ['delivery', null, [['charge', body('x_pizza', 'par_deliv', { order_type: 'delivery', lat: PIN.lat, lng: PIN.lng, pin_confirmed: true, address_detected: 'Calle Principal', address_details: 'portón' }), BEARER]], [200]],
      ['scheduled', null, [async () => ['charge', body('x_pizza', 'par_sched', { scheduled_for: slotFrom(CLOCK) }), BEARER]], [200]],   // the slot from THIS scenario's pinned clock
      ['redemption (quote-token path)', null, [async (h) => {
        const items = [PAID]; const q = await post(h.quoteRedemption, { restaurant_id: 'x_pizza', items, redeem: REWARD, mode: 'pickup' }, BEARER);
        return ['charge', body('x_pizza', 'par_redeem', { items, items_text: '1x Carnivora', redeem: REWARD, quote_token: q.json && q.json.quote_token, expected_net_cents: q.json && q.json.net_total_cents }), { ...BEARER, 'x-firebase-id-token': 'u_par' }];
      }], [200]],
      ['the missing-attempt recovery', null, [['charge', body('x_pizza', 'par_recover'), BEARER], async () => { const o = (await rtdb.ref('orders/par_recover').get()).val(); await rtdb.ref(`payment_attempts/${o.active_attempt_id}`).remove(); return null; }, ['charge', body('x_pizza', 'par_recover'), BEARER]], [200, 200]],
    ];
    let k = 0;
    for (const [name, setup, steps, intended] of MATRIX) {
      k += 1;
      let TIP_DECL = 0;
      const runOn = async (side) => {
        CLOCK = T0 + k * 3600e3;   // the SAME instant on both sides
        REC.stop(); await rtdb.ref().set(S0); if (setup) await setup();
        const h = loadGraph(side);
        const out = [];
        for (const st of steps) {
          REC.stop(); await rtdb.ref('rate_limits').remove(); await rtdb.ref('recent_order_content').remove();
          const req = typeof st === 'function' ? await st(h) : st;
          if (!req) continue;   // a state step (unrecorded)
          const [kind, b, hdr] = req;
          const before = (await rtdb.ref().get()).val() || {};   // unrecorded: the state the echo test compares against
          REC.start();
          const r = await post(kind === 'cash' ? h.createOrder : h.chargeOnlineOrder, b, hdr);
          await new Promise((res) => setTimeout(res, 400));   // fire-and-forget writes settle
          const writes = markEchoes(REC.stop(), before);
          if (side === 'tip') TIP_DECL += await declareLedger(writes, b, hdr);   // LEDGER S1: the declared snapshot, verified then removed
          out.push({ status: r.status, headers: r.headers, body: r.json, writes });
        }
        return canon({ out });
      };
      const b = await runOn('base');
      assert.deepStrictEqual(b.out.map((x) => x.status), intended, `${name}: the BASE reaches its INTENDED outcome (${JSON.stringify(b.out.map((x) => [x.status, x.body]))})`);
      const t = dropPointerTime(name, await runOn('tip'));
      if (intended[0] === 200) assert.ok(TIP_DECL > 0, `🔴 ${name}: the tip's placement writes S1's declared snapshot (non-vacuity)`);
      // payouts one-clock (12-09): the declared created_at delta through the ONE shared helper (the candidate's positive proof; the BASE's
      // sentinel → the request now), pinned below; the candidate itself is compared untouched
      const want = preOneClockWrites(`hosted.${name}`, declaredTip(name, steps, b), t, CLOCK, OC_DELTA);   // PLAN-3a-order-owner: the reviewed, named deltas (else the base itself)
      assert.deepStrictEqual(t, want, `🔴 ${name}: the TIP's status / headers / body / ORDERED writes differ from the BASE`);
      ok(`${name}: base ≡ tip (${intended.join(', ')})`);
    }
    assert.deepStrictEqual(OC_DELTA, { oneClockByLabel: { 'hosted.fresh issuance + its reuse': 1, 'hosted.a changed cart on the same id': 1, 'hosted.delivery': 1, 'hosted.scheduled': 1, 'hosted.redemption (quote-token path)': 1, 'hosted.the missing-attempt recovery': 1 } }, `🔴 the one-clock delta is PINNED: the hosted creates only (${JSON.stringify(OC_DELTA)})`);
    assert.strictEqual(OWNER_DELTA.n, 1, `🔴 the declared order-owner delta was applied exactly once (${OWNER_DELTA.n})`);
    assert.deepStrictEqual(PS_DELTA, { pointerByLabel: { 'hosted.the missing-attempt recovery': 1 } }, `🔴 the declared pointer-time delta: the recovery scenario only, exactly once (${JSON.stringify(PS_DELTA)})`);
    FINISHED = true;
    console.log(`\nsdk-hosted-parity (emulator): OK (${n})`);
    process.exit(0);
  } catch (e) { console.error('sdk-hosted-parity FAILED:', e && (e.stack || e)); process.exit(1); }
})();
