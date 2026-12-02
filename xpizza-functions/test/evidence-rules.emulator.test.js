/**
 * PAYOUTS S3 (r5 §5.1a, r6 §D, r7 §5) — the NEW rules blocks of the card-at-door evidence, under the REAL database rules.
 * Run: npm run test:evidence-rules
 *   card_door_confirm/{order_id}: write-ONCE, only for a delivered card_delivery order, by its delivering driver (or a dispatcher, the voucher
 *   fallback, recording entered_by), auth_code 4–8 digits, an integer amount, the order's driver, the server time; readable by that driver
 *   and dispatchers only. card_door_conflicts/{order_id}/{driver_uid}: create-only by that driver, only once a confirm exists; dispatcher-read.
 *   cash_received: no client at all. The orders are written by the REAL builders (createOrder's record + the driver completion batch).
 */
require('./_emulator-required')('database');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { buildCreateOrderUpdates } = require('../create-order-build');
const DW = require('../delivery/delivery-wire');
const P = require('../delivery/delivery-pricing');
const RULES = fs.readFileSync(path.join(__dirname, '..', '..', 'xpizza-reference', 'database.rules.json'), 'utf8');
const DRIVER = 'drv_ana'; const OTHER = 'drv_otro'; const CENTRAL = 'disp_1'; const CUSTOMER = 'u_cust1';
const TS = { '.sv': 'timestamp' };
let n = 0; let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { process.stderr.write('  ✗ evidence-rules: exited without completing (a hang)\n'); process.exitCode = 1; } });

function orderRecord(id, method) {
  const ctx = P.storedCtx({ delivery_snapshot: { mode: 'delivery', policy_version: 1, km: 3.2, band: 1, promo: null }, delivery_cents: 4000, promo_discount_cents: 0 });
  const bd = DW.withDelivery({ ctx }, { total_cents: 30000, subtotal_cents: 26087, tax_cents: 3913 });
  const u = buildCreateOrderUpdates({ orderId: id, orderType: 'delivery', now: 1, trackingToken: `tk${id}`, total: bd.total_cents / 100, lat: 14.07, lng: -87.19,
    fields: { customer_name: 'Ana', customer_phone: '50499990000', items_text: '1x', notes: '', payment_method: method, address_detected: 'x', address_details: 'y', address_area: 'z' },
    hubSnap: { hub_lat: 1, hub_lng: 2, restaurant_name: 'R', restaurant_phone: '1' }, restaurantId: 'x_pizza', priceBreakdown: bd, facturaPriced: { items: null }, cashTenderedCents: null });
  return JSON.parse(JSON.stringify(u[`orders/${id}`]));
}

(async () => {
  const env = await initializeTestEnvironment({ projectId: 'demo-xpizza-evidence', database: { rules: RULES } });
  const ok = async (label, pr) => { try { await assertSucceeds(pr); } catch (e) { throw new Error(`${label} — ${e && e.message}`); } console.log(`  ✓ ${++n} ${label}`); };
  const no = async (label, pr) => { try { await assertFails(pr); } catch (e) { throw new Error(`${label} — ${e && e.message}`); } console.log(`  ✓ ${++n} ${label}`); };
  const admin = async (fn) => { await env.withSecurityRulesDisabled(async (ctx) => { await fn(ctx.database()); }); };
  const as = (uid, claims = {}) => env.authenticatedContext(uid, claims).database();
  const DC = await import('../../xpizza-driver/driver-complete.js');
  const seed = async (id, method, { deliver = true } = {}) => {
    await admin(async (db) => {
      await db.ref(`orders/${id}`).set(orderRecord(id, method));
      if (deliver) {
        const u = DC.buildCompleteTaskUpdates({ driverId: DRIVER, taskId: `${id}_delivery`, task: { type: DC.TASK_TYPE.DELIVERY, status: 'accepted', order_id: id }, allTasks: {}, now: 2 });
        for (const [p, v] of Object.entries(u)) if (p.startsWith(`orders/${id}/`)) await db.ref(p).set(v);
      }
    });
  };
  await admin(async (db) => { await db.ref(`dispatchers/${CENTRAL}`).set(true); });
  await seed('K1', 'card_delivery'); await seed('K2', 'card_delivery'); await seed('K3', 'card_delivery');
  await seed('C1', 'cash'); await seed('U1', 'card_delivery', { deliver: false });
  const confirm = (over = {}) => ({ auth_code: '123456', amount_cents: 34000, driver_uid: DRIVER, at: TS, ...over });

  // ── card_door_confirm ──
  await no('another driver cannot confirm', as(OTHER).ref('card_door_confirm/K1').set(confirm({ driver_uid: OTHER })));
  await no('a customer cannot confirm', as(CUSTOMER, { customer: true }).ref('card_door_confirm/K1').set(confirm()));
  await no('a 3-digit code is refused', as(DRIVER).ref('card_door_confirm/K1').set(confirm({ auth_code: '123' })));
  await no('a fractional amount is refused', as(DRIVER).ref('card_door_confirm/K1').set(confirm({ amount_cents: 10.5 })));
  await no('a client-chosen time is refused', as(DRIVER).ref('card_door_confirm/K1').set(confirm({ at: 5 })));
  await no('an extra field is refused', as(DRIVER).ref('card_door_confirm/K1').set(confirm({ note: 'x' })));
  await no('the driver cannot sign entered_by', as(DRIVER).ref('card_door_confirm/K1').set(confirm({ entered_by: DRIVER })));
  await ok('the delivering driver confirms once', as(DRIVER).ref('card_door_confirm/K1').set(confirm()));
  await no('a SECOND write (even identical) is refused: write-once', as(DRIVER).ref('card_door_confirm/K1').set(confirm()));
  await no('a cash order has no confirm', as(DRIVER).ref('card_door_confirm/C1').set(confirm()));
  await no('an undelivered order has no confirm', as(DRIVER).ref('card_door_confirm/U1').set(confirm()));
  await no('Central entering ANOTHER driver\'s voucher must sign entered_by (Codex #488 #7)', as(CENTRAL).ref('card_door_confirm/K2').set(confirm()));
  await ok('Central enters the voucher (entered_by itself)', as(CENTRAL).ref('card_door_confirm/K2').set(confirm({ entered_by: CENTRAL })));
  await no('Central cannot name another as entered_by', as(CENTRAL).ref('card_door_confirm/K3').set(confirm({ entered_by: DRIVER })));
  await ok('the driver reads their confirm (the replay compare)', as(DRIVER).ref('card_door_confirm/K1').once('value'));
  await no('another driver cannot read it', as(OTHER).ref('card_door_confirm/K1').once('value'));

  // ── card_door_conflicts ──
  const conflict = { auth_code: '654321', amount_cents: 34000, at: TS };
  await no('no conflict before a confirm exists', as(DRIVER).ref(`card_door_conflicts/K3/${DRIVER}`).set(conflict));
  await no('another driver cannot file the conflict', as(OTHER).ref(`card_door_conflicts/K1/${OTHER}`).set(conflict));
  await ok('the delivering driver files the conflict once', as(DRIVER).ref(`card_door_conflicts/K1/${DRIVER}`).set(conflict));
  await no('a second conflict write is refused', as(DRIVER).ref(`card_door_conflicts/K1/${DRIVER}`).set(conflict));
  // Codex #488 #6: commit → the ack is LOST → the replay re-reads its OWN conflict leaf and acknowledges an identical one (r7)
  const back = await as(DRIVER).ref(`card_door_conflicts/K1/${DRIVER}`).once('value');
  assert.deepStrictEqual([back.val().auth_code, back.val().amount_cents], [conflict.auth_code, conflict.amount_cents], '🔴 CONFLICT-ACK: the driver reads back the identical conflict');
  console.log(`  ✓ ${++n} the delivering driver reads their OWN conflict leaf (a lost ack is recovered by comparing it)`);
  await no('another driver cannot read that conflict leaf', as(OTHER).ref(`card_door_conflicts/K1/${DRIVER}`).once('value'));
  await ok('Central reads the conflicts', as(CENTRAL).ref('card_door_conflicts').once('value'));
  await no('a driver cannot read the conflicts', as(DRIVER).ref('card_door_conflicts').once('value'));

  // ── cash_received: server-only ──
  await no('no client writes a cash handoff (not even Central)', as(CENTRAL).ref(`cash_received/${DRIVER}/2026-12-07`).set({ orders: { C1: 'ho_x' } }));
  await no('no client reads cash handoffs', as(CENTRAL).ref('cash_received').once('value'));
  for (const node of ['cash_due/C1', 'card_door_corrections/K1', 'cash_handoffs/ho_abcdefgh01']) {
    await no(`no client writes ${node.split('/')[0]} (server-only)`, as(CENTRAL).ref(node).set({ x: 1 }));
    await no(`no client reads ${node.split('/')[0]}`, as(CENTRAL).ref(node).once('value'));
  }

  await env.cleanup();
  FINISHED = true;
  console.log(`\nevidence-rules: OK (${n})`);
  process.exit(0);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\nevidence-rules: FAILED\n`); process.exit(1); });
