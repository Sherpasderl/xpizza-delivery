'use strict';
// S3 (PLAN-gcp-cost-fixes-simplify r2 §S3) — P1a bounded-read parity on the REAL RTDB index, in the emulator.
// Run: npm run test:p1a-feed-parity
//
// This is the one check only the emulator can carry: that the REAL orderByChild('status') index buckets EVERY
// status/value TYPE the way sweep-feed's ranges assume (RTDB value order null<bool<number<string<object), so the
// bounded status feed (production acquireFeed) equals the full /orders read for P1a, and the P1a selection
// (production sweepDecision) is identical on both sides. The pure suites (sweep-feed/-acquire/p1a-equivalence)
// prove the composition with a fake that only partitions strings + missing; cross-TYPE ordering is deferred HERE.
//
// Fixtures (advisor ruling A, 12-12):
//   • ONE writer-produced order through the REAL createOrder endpoint (status 'new') — a real order must flow
//     full → bounded → selection unchanged.
//   • realistic direct-seeds in their written shape: terminal strings (cancelled/delivered/completed → EXCLUDED
//     from the feed), non-terminal strings (assigned, and a selectable 'ready' with unassigned tasks), a
//     missing-status order (a real mid-write order).
//   • a FEW DEFENSIVE direct-seeds — status = number / boolean / object — labeled: no writer produces these, but
//     RTDB could hold them and the real index must still bucket each (number/bool → Q0 before strings; object →
//     the final open range). The full-read fallback makes any divergence a correctness check, not a live case.
require('./_emulator-required').harness(['firestore', 'database']);
const assert = require('assert');
const http = require('http');
const express = require('express');
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
process.env.MAKE_SECRET = process.env.MAKE_SECRET || 'p1a-secret';
require('./_quote-test-key').install('p1a-quote');   // asm21: the quote key comes from the one test helper (the server reads it through quoteKey())
process.env.PIXELPAY_RETURN_URL_LA_MUSA = process.env.PIXELPAY_RETURN_URL_LA_MUSA || 'https://lamusa.test';
const stub = (rel, exportsOf) => { const p = require.resolve(rel); const real = require(rel); require.cache[p] = { id: p, filename: p, loaded: true, children: [], paths: [], exports: exportsOf(real) }; };
stub('../whatsapp', (r) => ({ ...r, isEnabledForRestaurant: async () => false, sendMessage: async () => ({ ok: true }) }));
stub('../pixelpay-hosted', (r) => ({ ...r, createHostedCharge: async (q) => ({ ok: true, url: `https://pay.test/${q.pixelpayOrderId}` }) }));
stub('firebase-admin/auth', (r) => ({ ...r, getAuth: () => ({ verifyIdToken: async (t) => ({ uid: String(t), customer: true }) }) }));

const app = require('../index.js');
const admin = require('firebase-admin');
const rtdb = admin.database();
const fs = admin.firestore();
const { buildSourceCandidate } = require('../catalog/candidate-validate');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { sourceRefOf, canonicalize } = require('../catalog/source-store');
const { publishVersion } = require('../catalog/catalog-publish');
const { backfillIdentities } = require('../catalog/identity-backfill');
const { catalogSnapshot } = require('../catalog/generate-form-bundle');
const { getActivePointer } = require('../catalog/catalog-firestore');
const { makeRtdbMirror } = require('../catalog/mirror-rtdb');

// the tool under proof — the SAME production acquireFeed + sweepDecision the live sweep + the owner tool use.
const { runProof } = require('../tools/p1a-equivalence');
const { acquireFeed } = require('../sweep-acquire');
const { roDb } = require('../sweep-ro-facade');
const { HEAL_TERMINAL_STATUSES } = require('../sweep-pending');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('p1a-feed-parity(emulator): FAILED — exited without completing'); process.exitCode = 1; } });

function post(handler, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const w = express(); w.use(express.json()); w.use(handler);
    const s = http.createServer(w).listen(0, '127.0.0.1', async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${s.address().port}/`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.MAKE_SECRET}`, ...headers }, body: JSON.stringify(body) });
        const t = await res.text(); let j = null; try { j = JSON.parse(t); } catch (_) {}
        s.close(() => resolve({ status: res.status, json: j, text: t }));
      } catch (e) { s.close(() => reject(e)); }
    });
  });
}

const OPEN = { open: true, start: '00:00', end: '24:00' };
const identityFor = (rid) => ({ name: rid, phone: '+50400000000', active: true, hub_lat: 14.1, hub_lng: -87.2, delivery_radius_km: 8, version: 1,
  hours: { sun: OPEN, mon: OPEN, tue: OPEN, wed: OPEN, thu: OPEN, fri: OPEN, sat: OPEN } });
const RID = 'x_pizza';
const SRC = buildSourceFromCode(RID);
const ITEM = SRC.items.find((i) => i.display && i.display.cat === 'individual') || SRC.items[0];
const line = { name: ITEM.display.name, qty: 1, price: ITEM.price, extras: [] };

async function publishSource(src, tag) {
  await sourceRefOf(fs, RID).set(canonicalize(src));
  const p = await getActivePointer(fs, RID).catch(() => ({ version: null }));
  const { inputs, built } = buildSourceCandidate(RID, src);
  const input = { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: tag, key_mode: built.key_mode, extras_model: built.extras_model, ...(built.frozen_keys ? { frozen_keys: built.frozen_keys } : {}) };
  return publishVersion(fs, RID, input, { expected: { activeVersionId: p.version || null }, mirror: makeRtdbMirror(rtdb) });
}

(async () => {
  // clean slate so the expected id sets are literal + stable
  await Promise.all([rtdb.ref('orders').remove(), rtdb.ref('tasks').remove(), rtdb.ref('rate_limits').remove()]);

  // ── ONE writer-produced order through the REAL createOrder endpoint (status 'new') ──
  await publishSource(SRC, 'p1a-v0');
  await backfillIdentities(fs, RID, catalogSnapshot(RID), { captured: await getActivePointer(fs, RID) });
  await rtdb.ref(`restaurants/${RID}/identity`).set(identityFor(RID));
  const created = await post(app.createOrder, { restaurant_id: RID, order_id: 'wp_new', customer_name: 'P1a', customer_phone: '99460001', customer_email: 'p1a@example.com', items_text: '1x test', order_type: 'pickup', payment_method: 'cash', items: [line] }, { 'x-firebase-id-token': 'u_p1a' });
  assert.strictEqual(created.status, 200, `premise: the real createOrder wrote wp_new (${created.text.slice(0, 200)})`);
  const wpStatus = (await rtdb.ref('orders/wp_new/status').once('value')).val();
  assert.strictEqual(wpStatus, 'new', `premise: wp_new is a non-terminal 'new' order (got ${JSON.stringify(wpStatus)})`);

  // ── realistic direct-seeds (written shape) + a selectable 'ready' with unassigned tasks ──
  const now = Date.now();
  const OLD = now - 200000;   // older than grace(30s)+interval(60s) ⇒ not too_young
  await rtdb.ref('orders').update({
    a_assigned: { order_id: 'a_assigned', status: 'assigned', created_at: OLD },                 // feed, not auto-assignable
    r_sel:      { order_id: 'r_sel', status: 'ready', created_at: OLD },                           // feed, SELECTABLE (tasks below)
    m_missing:  { order_id: 'm_missing', created_at: OLD },                                        // feed (missing status → Q0)
    x_cancelled:{ order_id: 'x_cancelled', status: 'cancelled', created_at: OLD },                 // terminal → NOT in feed
    x_delivered:{ order_id: 'x_delivered', status: 'delivered', created_at: OLD },                 // terminal → NOT in feed
    x_completed:{ order_id: 'x_completed', status: 'completed', created_at: OLD },                 // terminal → NOT in feed
    // DEFENSIVE (no writer produces these; the real index must still bucket each type):
    d_number:   { order_id: 'd_number', status: 42, created_at: OLD },                             // number → Q0 (before strings)
    d_bool:     { order_id: 'd_bool', status: true, created_at: OLD },                             // boolean → Q0 (before strings)
    d_object:   { order_id: 'd_object', status: { phase: 'weird' }, created_at: OLD },             // object → the final open range
  });
  await rtdb.ref('tasks').update({
    r_sel_pickup: { order_id: 'r_sel', status: 'pending' },
    r_sel_delivery: { order_id: 'r_sel', status: 'pending', retry_count: 0 },
  });
  const tasks = (await rtdb.ref('tasks').once('value')).val() || {};

  // ── PROOF 1 — the REAL index buckets every type: the bounded feed == the full-read non-terminal set ──
  const acq = await acquireFeed(roDb(rtdb), { terminalStatuses: HEAL_TERMINAL_STATUSES });
  assert.strictEqual(acq.degraded, false, 'a clean real-index acquire, no G3 fallback');
  const EXPECTED_FEED = ['a_assigned', 'd_bool', 'd_number', 'd_object', 'm_missing', 'r_sel', 'wp_new'];   // every non-terminal, terminals excluded
  assert.deepStrictEqual(Object.keys(acq.ordersView).sort(), EXPECTED_FEED,
    'the real orderByChild(status) feed = every non-terminal order (strings + missing + number/bool/object), terminals excluded');
  ok('P1A-PARITY-FEED: the real RTDB index buckets every status type; bounded feed == full-read non-terminal set');

  // ── PROOF 2 — the P1a selection is IDENTICAL and same-order full vs bounded (production sweepDecision) ──
  const r = await runProof(roDb(rtdb), { tasks, now, opts: undefined });
  assert.strictEqual(r.ok, true, `full vs bounded P1a selection identical (reason=${r.reason})`);
  assert.strictEqual(r.degraded, false);
  assert.strictEqual(r.hashFull, r.hashBounded, 'ordered-ids hash matches');
  assert.ok(r.selectionFull.includes('r_sel'), 'the selectable ready order is chosen on both sides');
  // the terminal + defensive rows are never selected (not auto-assignable), so neither side selects them:
  for (const id of ['x_cancelled', 'x_delivered', 'x_completed', 'd_number', 'd_bool', 'd_object', 'a_assigned']) {
    assert.ok(!r.selectionFull.includes(id) && !r.selectionBounded.includes(id), `${id} is never selected`);
  }
  ok('P1A-PARITY-SELECTION: production sweepDecision yields the identical, same-order P1a selection full vs bounded');

  FINISHED = true;
  console.log(`\np1a-feed-parity(emulator): OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
