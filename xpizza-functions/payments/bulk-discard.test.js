'use strict';
// PLAN-5f-bulk-descartar r0 (owner-approved backlog; advisor APPROVED 11-19): a reviewed BULK «Descartar» for abandoned checkouts — a LOOP over
// the UNCHANGED single-Descartar core (resolve-manual.js resolveManualReconciliationCore, action 'abandon'), never a query-and-close. Each id
// the person listed is re-checked on a FRESH read (a D2 park: manual_reconciliation + sweep_park stale_no_callback + older than N + not SDK),
// then handed to the core, whose guards all run unchanged.
//   BD-ELIGIBLE    a REAL #10 D2 park older than N ⇒ discarded through the REAL core — byte-identical to a single «Descartar» of the same order
//   BD-SKIP        younger than N / another park reason / not swept / not in reconciliation / an SDK order / a missing order ⇒ skipped, nothing written
//   BD-PAID        the parked attempt gained a payment trace ⇒ payment_found (the core's own refusal; its claim released)
//   BD-RACE        a REAL resolver claim, or a REAL paid callback, lands between the fresh read and the core ⇒ already_resolved / payment_found
//   BD-REPEAT      the same batch again ⇒ all already_resolved; nothing written but the batch row
//   BD-ONE-FAILS   one id's core call throws ⇒ that id `failed`, the rest proceed
//   BD-BAD         0 / 51 ids, a bad id, N < 7, a bad note ⇒ 400, nothing written
//   BD-AUTH        the endpoint authorizes FIRST; a dispatcher identity only (the service secret ⇒ 403); the actor is the verified identity
//   BD-LATE-CALLBACK  after a bulk discard, a REAL paid callback ⇒ the webhook's cancel-branch auto-void (never a silent paid order)
//   BD-SUMMARY    Codex #220: the batch-summary write FAILS ⇒ the per-order outcomes are still returned (summary_written:false); the
//                 per-order audit rows (the source of truth) are intact
// Run: node payments/bulk-discard.test.js
process.env.PIXELPAY_MODE = 'sandbox';
const assert = require('assert');
const BD = require('./bulk-discard');
const SX = require('./sweep-exit');
const MR = require('../manual-resolve');
const { resolveManualReconciliationCore } = require('../resolve-manual');
const { handleHostedCallback } = require('../pixelpay-hosted-webhook');
const { voidOrRefund } = require('../pixelpay-cancel');
const realClient = require('../pixelpay-client');
const { buildMaterializeUpdates } = require('../materialize');
const { paymentHash } = require('../pixelpay');
const { resolvePixelPayConfig } = require('../pixelpay-config');
const { paymentAlert } = require('../lib/payment-alert');
const { makeHonestDb: makeDb } = require('../_honest-rtdb-model');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const DAY = 86400000, NOW = 1_800_000_000_000;
const quiet = async (f) => { const w = console.warn, e = console.error, l = console.log; console.warn = () => {}; console.error = () => {}; console.log = () => {}; try { return await f(); } finally { console.warn = w; console.error = e; console.log = l; } };
globalThis.fetch = async (url) => {
  if (!String(url).endsWith('/api/v2/transaction/void')) throw new Error(`unexpected fetch ${url}`);
  return new Response(JSON.stringify({ success: false, message: 'no' }), { status: 200 });   // a declined void ⇒ refund_pending (the webhook's backstop)
};
const AID = (oid) => `c0ffee00c0ff00${oid.slice(-2)}`;   // 16 hex (the webhook's attempt-suffix check)
const order = (oid, o = {}) => ({ order_id: oid, order_type: 'pickup', status: 'pending_payment', payment_method: 'online', payment_status: 'pending', total: 299, total_cents: 29900,
  customer_name: 'T', items_text: 'x', restaurant_id: 'x_pizza', active_attempt_id: AID(oid), active_attempt_at: NOW - 30 * DAY, created_at: NOW - 30 * DAY, ...o });
const issued = (oid) => ({ order_id: oid, hosted_state: 'expired', hosted_checkout_url: 'https://pay/x', hosted_order_id: `${oid}-${AID(oid)}`, hosted_created_at: NOW - 30 * DAY });
// a REAL #10 D2 park: sweep-exit's exitPastWindow with the stale-hosted reason parks the order (manual_reconciliation + sweep_park)
const seed = async (specs, hooks) => {
  const orders = {}, attempts = {};
  for (const [oid, o] of specs) { orders[oid] = order(oid, o); attempts[AID(oid)] = issued(oid); }
  const db = makeDb({ orders, payment_attempts: attempts }, hooks);
  return db;
};
const park = async (db, oid, ageDays, reason = 'stale_no_callback') => {
  const o = db.getAt(`orders/${oid}`);
  const r = await SX.exitPastWindow(db, { orderId: oid, order: o, now: NOW - ageDays * DAY, reason });
  assert.strictEqual(r, 'parked', `premise: ${oid} parked by the real sweep exit (${r})`);
};
const deps = (db) => ({ db, client: realClient, buildMaterializeUpdates, restaurant: { lat: 15.5, lng: -88, name: 'TB', phone: 'p' }, genToken: () => 'TOK',
  alert: (k, d) => paymentAlert(db, k, d), sanitizeText: (s, m) => String(s || '').slice(0, m), serverTimestamp: 0 });
let seq = 0;
const bulk = (db, over = {}) => quiet(() => BD.bulkDiscard(deps(db), { orderIds: ['BD01'], minAgeDays: 7, note: 'limpieza', actor: 'disp@tb', now: NOW, batchId: 'B1', newClaimId: () => `CL${++seq}`, ...over }));
const flat = (v, p = '', out = {}) => { if (v && typeof v === 'object') { for (const k of Object.keys(v)) flat(v[k], p ? `${p}/${k}` : k, out); } else out[p] = v; return out; };
const diff = (a, b) => { const A = flat(a), B = flat(b); return [...new Set([...Object.keys(A), ...Object.keys(B)])].filter((k) => A[k] !== B[k]).sort(); };
const snap = (db) => JSON.parse(JSON.stringify(db.root));
const outcomes = (r) => Object.fromEntries(r.body.results.map((x) => [x.order_id, x.outcome]));

(async () => {
  {
    // BD-ELIGIBLE: the same D2 park in two databases — one discarded by the bulk, one by a single «Descartar» (the core) — end byte-identical
    const a = await seed([['BD01', {}]]); await park(a, 'BD01', 10);
    const b = await seed([['BD01', {}]]); await park(b, 'BD01', 10);
    seq = 0; const r = await bulk(a);
    assert.deepStrictEqual([r.status, outcomes(r)], [200, { BD01: 'abandoned' }], `🔴 BD-ELIGIBLE: discarded (${JSON.stringify(r.body)})`);
    await quiet(() => resolveManualReconciliationCore(deps(b), { orderId: 'BD01', action: 'abandon', actor: 'disp@tb', note: 'bulk:B1 limpieza', now: NOW, claimId: 'CL1' }));
    const A = snap(a), B = snap(b);
    delete A.payment_audit.bulk_B1;
    assert.deepStrictEqual(A, B, '🔴 BD-ELIGIBLE: the bulk discard is byte-identical to a single «Descartar» (order, attempt, audit row) — the batch row aside');
    assert.deepStrictEqual([A.orders.BD01.status, A.orders.BD01.payment_status], ['cancelled', 'abandoned'], 'BD-ELIGIBLE: the «Descartar» end state');
    const row = snap(a).payment_audit.bulk_B1;
    assert.deepStrictEqual([row.action, row.actor, row.min_age_days, row.count_requested, row.counts], ['bulk_abandon', 'disp@tb', 7, 1, { abandoned: 1 }], 'BD-ELIGIBLE: the batch summary row');
    ok('BD-ELIGIBLE: a real D2 park older than N ⇒ discarded through the REAL core, byte-identical to a single «Descartar»; one batch row');
  }
  {
    // BD-SKIP: every non-eligible shape ⇒ skipped, nothing written
    const db = await seed([['BD01', {}], ['BD02', {}], ['BD03', {}], ['BD04', {}], ['BD05', { payment_status: 'manual_reconciliation' }], ['BD06', {}]]);
    await park(db, 'BD01', 3);                               // too young
    await park(db, 'BD02', 10, 'sweep_unclassified');        // another park reason
    await park(db, 'BD06', 10);
    await db.ref('orders/BD06/payment_flow').set('sdk_auth_v1');   // an SDK order (payments/sdk/flow.js SDK_FLOW)
    const before = snap(db);
    const r = await bulk(db, { orderIds: ['BD01', 'BD02', 'BD03', 'BD05', 'BD06', 'BD99'] });
    assert.deepStrictEqual(outcomes(r), { BD01: 'skipped:too_recent', BD02: 'skipped:not_stale_checkout', BD03: 'skipped:not_in_reconciliation', BD05: 'skipped:not_stale_checkout', BD06: 'skipped:sdk_order', BD99: 'not_found' }, `🔴 BD-SKIP: every non-eligible id is skipped (${JSON.stringify(r.body.results)})`);
    assert.deepStrictEqual(diff(before, snap(db)).filter((k) => !k.startsWith('payment_audit/bulk_B1/')), [], '🔴 BD-SKIP: nothing written but the batch row');
    ok('BD-SKIP: too recent / another park reason / not swept / not in reconciliation / SDK / missing ⇒ skipped or not_found, nothing written');
  }
  {
    // BD-PAID: a payment trace on the parked attempt ⇒ the core's own refusal
    const db = await seed([['BD01', {}]]); await park(db, 'BD01', 10);
    await db.ref(`payment_attempts/${AID('BD01')}/payment_uuid`).set('PAY-1');
    const r = await bulk(db);
    assert.deepStrictEqual([outcomes(r).BD01, db.getAt('orders/BD01/payment_status'), db.getAt('orders/BD01/resolving_claim_id') || null], ['payment_found', 'manual_reconciliation', null], '🔴 BD-PAID: payment_found; the order stays in reconciliation, the claim released');
    ok('BD-PAID: a payment trace ⇒ payment_found, left for «Reembolsar» (the core refused)');
  }
  {
    // BD-RACE (a): a REAL resolver claim lands between the fresh read and the core's claim (the order's FIRST transaction)
    let fired = false; let db;
    db = await seed([['BD01', {}]], { beforeTx: async (p) => { if (!db || fired || p !== 'orders/BD01' || !db.getAt('orders/BD01/sweep_park')) return; fired = true; await db.ref('orders/BD01').transaction((cur) => MR.claimDecision(cur, 'refund', 'OTHER', NOW)); } });
    await park(db, 'BD01', 10); fired = false;
    const r = await bulk(db);
    assert.ok(fired, 'BD-RACE premise: the other claim landed first');
    assert.deepStrictEqual([outcomes(r).BD01, db.getAt('orders/BD01/resolving_claim_id')], ['already_resolved', 'OTHER'], '🔴 BD-RACE: another resolver owns it ⇒ already_resolved, its claim intact');
    // (b): a REAL paid callback lands at the same point ⇒ payment evidence ⇒ never a discard of paid money
    const cfg = resolvePixelPayConfig();
    let fired2 = false; let db2;
    db2 = await seed([['BD02', {}]], { beforeTx: async (p) => { if (!db2 || fired2 || p !== 'orders/BD02' || !db2.getAt('orders/BD02/sweep_park')) return; fired2 = true;
      const hoid = `BD02-${AID('BD02')}`;
      await quiet(() => handleHostedCallback({ ...deps(db2), voidOrRefund }, { order: hoid, status: 'paid', amount: 299, uuid: 'PAY-2', transaction_id: 'T2', payment_hash: paymentHash(hoid, cfg.app_key, cfg.secret) }, NOW)); } });
    await park(db2, 'BD02', 10); fired2 = false;
    const r2 = await bulk(db2, { orderIds: ['BD02'] });
    assert.ok(fired2 && db2.getAt('orders/BD02/paid_during_resolve') === true, 'BD-RACE premise: the paid callback landed first AND the webhook recorded its evidence');
    assert.ok(outcomes(r2).BD02 !== 'abandoned' && db2.getAt('orders/BD02/payment_status') !== 'abandoned', `🔴 BD-RACE: a paid callback in the window ⇒ never discarded (${outcomes(r2).BD02}, ${db2.getAt('orders/BD02/payment_status')})`);
    ok('BD-RACE: a resolver claim / a paid callback landing after the fresh read ⇒ already_resolved / never a discard');
  }
  {
    // BD-REPEAT
    const db = await seed([['BD01', {}], ['BD02', {}]]); await park(db, 'BD01', 10); await park(db, 'BD02', 10);
    const r1 = await bulk(db, { orderIds: ['BD01', 'BD02'] });
    assert.deepStrictEqual(r1.body.counts, { abandoned: 2 }, 'BD-REPEAT premise');
    const before = snap(db);
    const r2 = await bulk(db, { orderIds: ['BD01', 'BD02'], batchId: 'B2' });
    assert.deepStrictEqual(outcomes(r2), { BD01: 'skipped:not_in_reconciliation', BD02: 'skipped:not_in_reconciliation' }, '🔴 BD-REPEAT: a repeated batch changes nothing');
    assert.deepStrictEqual(diff(before, snap(db)).filter((k) => !k.startsWith('payment_audit/bulk_B2/')), [], '🔴 BD-REPEAT: nothing written but the new batch row');
    ok('BD-REPEAT: the same batch again ⇒ every order already out of reconciliation, nothing written');
  }
  {
    // BD-ONE-FAILS: one id's core call throws (a write failure on that order) ⇒ `failed`, the next id still runs
    const db = await seed([['BD01', {}], ['BD02', {}]], { beforeTx: async (p) => { if (p === 'orders/BD01' && failNow) throw new Error('write failed'); } });
    var failNow = false;   // eslint-disable-line no-var
    await park(db, 'BD01', 10); await park(db, 'BD02', 10); failNow = true;
    let r; try { r = await bulk(db, { orderIds: ['BD01', 'BD02'] }); } catch (e) { r = { body: { results: [{ order_id: 'batch', outcome: 'THREW' }] } }; }   // a batch that died must still fail HERE
    assert.deepStrictEqual(outcomes(r), { BD01: 'failed', BD02: 'abandoned' }, `🔴 BD-ONE-FAILS: one failure never stops the batch (${JSON.stringify(r.body.results)})`);
    ok('BD-ONE-FAILS: a thrown core call ⇒ that id failed, the rest proceed');
  }
  {
    const db = await seed([['BD01', {}]]); await park(db, 'BD01', 10);
    const before = snap(db);
    for (const over of [{ orderIds: [] }, { orderIds: Array.from({ length: 51 }, (_, i) => `BD${i}`) }, { orderIds: ['a/b'] }, { orderIds: 'BD01' }, { minAgeDays: 6 }, { minAgeDays: 7.5 }, { note: 'x'.repeat(201) }, { note: 5 }]) {
      const r = await bulk(db, over);
      assert.strictEqual(r.status, 400, `🔴 BD-BAD: ${JSON.stringify(over).slice(0, 50)} ⇒ 400`);
    }
    assert.deepStrictEqual(diff(before, snap(db)), [], '🔴 BD-BAD: nothing written');
    const dup = await bulk(db, { orderIds: ['BD01', 'BD01'] });
    assert.deepStrictEqual(dup.body.results.map((x) => x.order_id), ['BD01'], 'BD-BAD: duplicate ids are processed once');
    ok('BD-BAD: 0 / 51 ids, a bad id, N < 7 or fractional, a bad note ⇒ 400, nothing written; duplicates deduplicated');
  }
  {
    // BD-AUTH: the endpoint (index.js wires onRequest + authorizeDispatcherActionWithUid + resolveDeps); it runs on the REAL clock, so park relative to it
    const db = await seed([['BD01', {}]]);
    assert.strictEqual(await SX.exitPastWindow(db, { orderId: 'BD01', order: db.getAt('orders/BD01'), now: Date.now() - 10 * DAY, reason: 'stale_no_callback' }), 'parked', 'BD-AUTH premise: parked 10 days ago (real clock)');
    let handler = null;
    const mk = (auth) => { handler = null; BD.endpoint({ onRequest: (_o, h) => { handler = h; return h; }, authorize: async () => auth, getDatabase: () => db, resolveDeps: deps, sanitizeText: (s, m) => String(s || '').slice(0, m) }); return handler; };
    const call = async (h, body, method = 'POST') => { const out = {}; const res = { set() { return res; }, status(c) { out.code = c; return res; }, json(b) { out.body = b; return res; } }; try { await quiet(() => h({ method, body }, res)); } catch (e) { out.code = 'threw'; } return out; };
    const before = snap(db);
    const BODY = { order_ids: ['BD01'], min_age_days: 7, note: 'x' };
    assert.deepStrictEqual([(await call(mk({ ok: false, code: 401, msg: 'no' }), BODY)).code, diff(before, snap(db))], [401, []], '🔴 BD-AUTH: a refused auth ⇒ its code, nothing runs');
    assert.deepStrictEqual([(await call(mk({ ok: true, actor: 'recon_secret', byKind: 'recon_secret' }), BODY)).code, diff(before, snap(db))], [403, []], '🔴 BD-AUTH: the service secret ⇒ 403 (a human action)');
    assert.strictEqual((await call(mk({ ok: true, actor: 'disp@tb', byKind: 'dispatcher' }), {}, 'GET')).code, 405, 'BD-AUTH: POST only');
    const r = await call(mk({ ok: true, actor: 'disp@tb', byKind: 'dispatcher' }), { ...BODY, actor: 'someone-else' });
    assert.deepStrictEqual([r.code, r.body.results[0].outcome, db.getAt(`payment_audit/bulk_${r.body.batch_id}/actor`)], [200, 'abandoned', 'disp@tb'], '🔴 BD-AUTH: a dispatcher runs it; the actor is the verified identity');
    ok('BD-AUTH: auth first; dispatcher identity only (service secret 403); POST only; the verified actor');
  }
  {
    // BD-LATE-CALLBACK: after a bulk discard, a REAL paid callback ⇒ the webhook's cancel-branch auto-void (declined here ⇒ refund_pending)
    const db = await seed([['BD01', {}]]); await park(db, 'BD01', 10);
    await bulk(db);
    const cfg = resolvePixelPayConfig(); const hoid = `BD01-${AID('BD01')}`;
    const r = await quiet(() => handleHostedCallback({ ...deps(db), voidOrRefund }, { order: hoid, status: 'paid', amount: 299, uuid: 'PAY-9', transaction_id: 'T9', payment_hash: paymentHash(hoid, cfg.app_key, cfg.secret) }, NOW + 1));
    assert.deepStrictEqual([r.outcome, db.getAt('orders/BD01/payment_status')], ['cancelled_refund_pending', 'refund_pending'], `🔴 BD-LATE-CALLBACK: a late paid callback is auto-voided (${r.outcome})`);
    ok('BD-LATE-CALLBACK: a late paid callback after a bulk discard ⇒ the webhook auto-voids it (never a silent paid order)');
  }
  {
    // BD-SUMMARY (Codex #220): the summary row's write fails AFTER every order was processed
    const db = await seed([['BD01', {}]], { beforeWrite: async (p) => { if (p.startsWith('payment_audit/bulk_')) throw new Error('write failed'); } });
    await park(db, 'BD01', 10);
    let r; try { r = await bulk(db); } catch (e) { r = { status: 'threw', body: {} }; }
    assert.deepStrictEqual([r.status, r.body.summary_written, r.body.results && outcomes(r), r.body.counts], [200, false, { BD01: 'abandoned' }, { abandoned: 1 }], `🔴 BD-SUMMARY: a failed summary write never hides the completed outcomes (${JSON.stringify(r)})`);
    const rows = Object.values(db.getAt('payment_audit') || {}).filter((a) => a && a.order_id === 'BD01' && a.outcome === 'abandoned');
    assert.strictEqual(rows.length, 1, 'BD-SUMMARY: the per-order audit row (the source of truth) is intact');
    assert.strictEqual((await bulk(db, { batchId: 'B9' })).body.summary_written, false, 'BD-SUMMARY: still reported honestly on a retry');
    ok('BD-SUMMARY: a failed batch-summary write ⇒ 200 with every per-order outcome, summary_written:false; the per-order audit is intact');
  }
  console.log(`bulk-discard: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
