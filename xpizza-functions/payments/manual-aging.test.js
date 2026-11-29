'use strict';
// PLAN-5f-pending-sweep r0 R2 (advisor 11-14) — the human queue's 48 h aging alert, on the sweep's existing channel (paymentAlert →
// dispatcher_alerts). It NEVER changes the order (rule 17: an unknown payment outcome is decided by a person, never by a machine).
//   MA-AGED:   a manual_reconciliation order ≥ 48 h old ⇒ ONE alert per HN day (the second sweep that day: none; the next day: again)
//   MA-REVIEW: manual_review ages the same way
//   MA-YOUNG:  under 48 h ⇒ nothing, no marker
//   MA-OTHER:  any other payment_status (failed, confirmed, resolving_*, pending, abandoned) ⇒ nothing
//   MA-NOAGE:  no usable created_at ⇒ alerted with age_hours null (an order must not hide from the queue by missing a field)
//   MA-ORDER:  the order node is never written
//   MA-RACE:   two sweeps at once ⇒ one alert
//   MA-FAIL:   a marker read failure ⇒ false, never a throw (the sweep stays fail-open)
// Run: node payments/manual-aging.test.js
const assert = require('assert');
const { createFakeDb } = require('../merchant/_fake-db');
const MA = require('./manual-aging');

let n = 0; let FINISHED = false; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
process.on('exit', (c) => { if (c === 0 && !FINISHED) { process.stderr.write('  ✗ manual-aging: exited without completing\n'); process.exitCode = 1; } });

const H = 3600000;
const NOW = Date.UTC(2026, 10, 14, 18);   // Sat 14 Nov 2026 12:00 HN
const order = (o = {}) => ({ order_id: 'PZ-1', status: 'pending_payment', payment_method: 'online', payment_status: 'manual_reconciliation', created_at: NOW - 49 * H, total: 350, ...o });
function world(o) {
  const db = createFakeDb({ orders: { 'PZ-1': o } });
  const alerts = [];
  const run = (at = NOW) => MA.noteManualAging(db, { orderId: 'PZ-1', order: db.get('orders/PZ-1'), now: at, alert: async (kind, detail) => { alerts.push({ kind, detail }); } });
  return { db, alerts, run };
}

(async () => {
  await cell('MA-AGED: ≥ 48 h in manual_reconciliation ⇒ one alert per HN day', async (L) => {
    const w = world(order());
    assert.strictEqual(await w.run(), true, L);
    assert.deepStrictEqual(w.alerts, [{ kind: 'manual_queue_aging', detail: { orderId: 'PZ-1', payment_status: 'manual_reconciliation', age_hours: 49 } }], L);
    assert.strictEqual(await w.run(NOW + 5 * 60000), false, `${L}: the next sweep the same day`);
    assert.strictEqual(await w.run(NOW + 11 * H + 59 * 60000), false, `${L}: 23:59 HN, still the same day`);
    assert.strictEqual(await w.run(NOW + 12 * H), true, `${L}: the next HN day alerts again`);
    assert.strictEqual(w.alerts.length, 2, L);
  });
  await cell('MA-REVIEW: manual_review ages the same way', async (L) => {
    const w = world(order({ payment_status: 'manual_review' }));
    assert.strictEqual(await w.run(), true, L);
    assert.strictEqual(w.alerts[0].detail.payment_status, 'manual_review', L);
  });
  await cell('MA-YOUNG: under 48 h ⇒ nothing, no marker', async (L) => {
    const w = world(order({ created_at: NOW - 48 * H + 1 }));
    assert.strictEqual(await w.run(), false, L);
    assert.deepStrictEqual([w.alerts.length, w.db.get('manual_aging_alerted')], [0, null], L);
    const edge = world(order({ created_at: NOW - 48 * H }));
    assert.strictEqual(await edge.run(), true, `${L}: exactly 48 h alerts`);
  });
  await cell('MA-OTHER: any other payment_status ⇒ nothing', async (L) => {
    for (const ps of ['failed', 'confirmed', 'resolving_abandon', 'pending', 'abandoned', 'refund_pending', undefined]) {
      const w = world(order({ payment_status: ps }));
      assert.strictEqual(await w.run(), false, `${L}: ${ps}`);
      assert.strictEqual(w.alerts.length, 0, `${L}: ${ps}`);
    }
  });
  await cell('MA-NOAGE: no usable created_at ⇒ alerted with age_hours null (never hidden)', async (L) => {
    for (const c of [undefined, 'x', -1, NOW + H]) {
      const w = world(order({ created_at: c }));
      assert.strictEqual(await w.run(), true, `${L}: ${c}`);
      assert.strictEqual(w.alerts[0].detail.age_hours, null, `${L}: ${c}`);
    }
  });
  await cell('MA-ORDER: the order node is never written', async (L) => {
    const w = world(order()); const before = w.db.get('orders');
    await w.run(); await w.run(NOW + 12 * H);
    assert.deepStrictEqual(w.db.get('orders'), before, L);
  });
  await cell('MA-RACE: two sweeps at once ⇒ one alert', async (L) => {
    const w = world(order());
    w.db.hooks.onTxn = async () => { await w.run(); };   // the other sweep commits between this one's read and its commit
    const mine = await w.run();
    assert.deepStrictEqual([mine, w.alerts.length], [false, 1], L);
  });
  await cell('MA-FAIL: a marker read failure ⇒ false, never a throw', async (L) => {
    const w = world(order()); w.db.failReads.add('manual_aging_alerted');
    assert.strictEqual(await w.run(), false, L);
    assert.strictEqual(w.alerts.length, 0, L);
  });

  FINISHED = true;
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`manual-aging: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
