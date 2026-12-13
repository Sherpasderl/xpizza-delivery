'use strict';
// PAYOUTS S1 — the OPS store (ledger/ops.js) on the honest RTDB model: create-once canonical ids (created / exists / conflict, never an
// overwrite), recorded_at = the SERVER time, every op a balanced journal over named accounts, order- vs payee-scoped families, and S1's
// two producers. The tip absorb reads REAL journals: the hosted payment from the REAL webhook, its void through the REAL cancel path
// (voidPaid), the reversal from the REAL projector; the driver entitlement is the REAL driver completion batch's delivered_by_driver_uid
// (xpizza-driver/driver-complete.js buildCompleteTaskUpdates). No production writer refunds a delivered order's hosted payment (a post-
// delivery refund is a manual bank refund, a later OPS producer), so the entitled + reversed order joins those two real writers' outputs.
// Run: node ledger/ops.test.js
const assert = require('assert');
const { makeHonestDb } = require('../_honest-rtdb-model');
const LA = require('./alloc-snapshot');
const PJ = require('./projector');
const OPS = require('./ops');
const { rtdb } = require('../test/_rtdb-serialize');   // the Admin SDK's view of a stored value
const { handleHostedCallback } = require('../pixelpay-hosted-webhook');
const { buildMaterializeUpdates } = require('../materialize');
const { paymentHash } = require('../pixelpay');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
// a rejection that must satisfy pred — failing with THIS message (assert.rejects drops a custom message when a validator returns false)
const rejectsWith = async (fn, pred, msg) => { let e = null; try { await fn(); } catch (x) { e = x; } assert.ok(e && (pred instanceof RegExp ? pred.test(e.message) : pred(e)), msg); };
async function cell(label, fn) { try { await fn(); } catch (e) { console.error(`  ✗ ${label}`); throw e; } ok(label); }
const stored = (v) => { if (v === null || typeof v !== 'object') return v; const o = {}; for (const [k, x] of Object.entries(v)) { const y = stored(x); if (y !== null && !(typeof y === 'object' && !Object.keys(y).length)) o[k] = y; } return o; };

const ORDER_AT = 1763300000000; const NOW = ORDER_AT + 3600000;
const A = 'a1b2c3d4e5f6a7b8'; const KEY = '1234567890', SECRET = '@s4ndb0x-abcd-1234-n1l4-p1x3l';
const RESTAURANT = { lat: 15.5, lng: -88.0, name: 'X Pizza', phone: '+50497952893' };
// food 25000 + envío 5000 − Sherpa promo 1000 (net 4000) + tip 900 = 29900 (projector.test's CARD_REC)
const CARD_REC = { payment_method: 'online', order_type: 'delivery', total_cents: 29900, subtotal_cents: 25000, tax_cents: 0, delivery_cents: 5000, promo_discount_cents: 1000, delivery_discount_funder: 'sherpa', tip_cents: 900 };
const allocOf = (rec) => stored(LA.snapshotOf({ created_at: ORDER_AT - 5, restaurant_id: 'x_pizza', ...rec }, LA.modeOf({ body: { entry_mode: 'app' }, clientHdr: { app: 'capp', deployment: 'orders-app' } })));

// the REAL hosted payment (+ its void when cancel_pending), as projector.test drives it
async function hosted({ cancel = false } = {}) {
  const db = makeHonestDb({ orders: { O1: { order_id: 'O1', order_type: 'delivery', payment_method: 'online', payment_status: 'pending', status: 'pending_payment', total: 299, total_cents: 29900, customer_name: 'T', items_text: 'M', active_attempt_id: A, created_at: ORDER_AT, lat: 15.51, lng: -88.03, address_detected: 'x', address_details: 'y' } },
    payment_attempts: { [A]: { order_id: 'O1', hosted_state: 'created', hosted_order_id: `O1-${A}`, hosted_checkout_url: 'https://pay/x', ...(cancel ? { cancel_pending: true } : {}) } } }, { now: () => ORDER_AT + 60000 });
  await handleHostedCallback({ db, restaurant: RESTAURANT, buildMaterializeUpdates, alert: () => {}, genToken: () => 'TOK', client: {}, voidOrRefund: async () => ({ voided: true }) },
    { order: `O1-${A}`, ref: 'R', status: 'paid', amount: 299, uuid: 'P-1', transaction_id: 'T', payment_hash: paymentHash(`O1-${A}`, KEY, SECRET) }, ORDER_AT + 60000);
  return { order: db.getAt('orders/O1'), attempts: db.getAt('payment_attempts') };
}
// the REAL driver completion batch's order fields (delivered + the money-grade stamp)
async function delivered(driverId) {
  const DC = await import('../../xpizza-driver/driver-complete.js');
  const u = DC.buildCompleteTaskUpdates({ driverId, taskId: 'T-del', task: { type: DC.TASK_TYPE.DELIVERY, status: 'accepted', order_id: 'O1' }, allTasks: {}, now: NOW });
  const o = {}; for (const [p, v] of Object.entries(u)) if (p.startsWith('orders/O1/')) o[p.slice('orders/O1/'.length)] = v;
  return o;
}
const sumSide = (lines, side) => lines.reduce((s, l) => s + (l[side] || 0), 0);
const BODY = (over = {}) => ({ payee_id: 'p_xpizza', rid: 'x_pizza', order_id: 'O1', recognized_at: NOW, lines: [{ account: 'tip_loss', dr: 900 }, { account: 'tip_liability', cr: 900 }], links: { original: 'j1' }, source_ref: 'ledger/orders/O1#j1', ...over });

(async () => {
  // ── OPS-CREATE: canonical id, server recorded_at, create-once ──
  await cell('OPS-CREATE: a valid op is written ONCE at ledger/ops/{idOf(family, key)} with recorded_at = the SERVER time; nothing else', async () => {
    const db = makeHonestDb({}, { now: () => NOW + 7 });
    const r = await OPS.createOp(db, 'tip_absorb', 'j1', BODY());
    assert.deepStrictEqual(r, { id: PJ.idOf('tip_absorb', 'j1'), outcome: 'created' });
    assert.deepStrictEqual(db.getAt(`ledger/ops/${r.id}`), { ...BODY(), family: 'tip_absorb', recorded_at: NOW + 7 }, '🔴 OPS-CREATE: the stored op');
    assert.deepStrictEqual(Object.keys(db.getAt('ledger/ops')), [r.id], 'one op');
  });
  await cell('OPS-ONCE: the SAME op again ⇒ exists (idempotent, recorded_at kept); a DIFFERENT body at the same key ⇒ conflict, nothing overwritten', async () => {
    let t = NOW + 7; const db = makeHonestDb({}, { now: () => t });
    const { id } = await OPS.createOp(db, 'tip_absorb', 'j1', BODY());
    t = NOW + 99;
    assert.strictEqual((await OPS.createOp(db, 'tip_absorb', 'j1', BODY())).outcome, 'exists', '🔴 OPS-ONCE: a re-run is idempotent');
    assert.strictEqual(db.getAt(`ledger/ops/${id}/recorded_at`), NOW + 7, '🔴 OPS-ONCE: recorded_at is never moved');
    const before = JSON.stringify(db.getAt(`ledger/ops/${id}`));
    const c = await OPS.createOp(db, 'tip_absorb', 'j1', BODY({ lines: [{ account: 'tip_loss', dr: 800 }, { account: 'tip_liability', cr: 800 }] }));
    assert.strictEqual(c.outcome, 'conflict', '🔴 OPS-ONCE: different content at the same canonical id ⇒ conflict');
    assert.strictEqual(JSON.stringify(db.getAt(`ledger/ops/${id}`)), before, '🔴 OPS-ONCE: never an overwrite');
  });
  await cell('OPS-ID: the id is the family + the SOURCE key only (two families, same key ⇒ two ops; never a time or counter)', async () => {
    const db = makeHonestDb({}, { now: () => NOW });
    const a = await OPS.createOp(db, 'tip_absorb', 'K', BODY());
    const b = await OPS.createOp(db, 'refund_reclass', 'K', BODY({ lines: [{ account: 'processor_receivable', dr: 900 }, { account: 'bank', cr: 900 }] }));
    assert.notStrictEqual(a.id, b.id); assert.strictEqual(a.id, PJ.idOf('tip_absorb', 'K')); assert.strictEqual(b.id, PJ.idOf('refund_reclass', 'K'));
  });

  // ── OPS-SHAPE: every op is a balanced journal over named accounts, scoped by its family ──
  await cell('OPS-SHAPE: unbalanced / zero / fractional / unknown-account / two-sided lines, an unknown family or field, a payee op with an order, an order op without one, a bad rid / payee / time / source ⇒ refused, NOTHING written', async () => {
    const db = makeHonestDb({}, { now: () => NOW });
    const bad = [
      ['unbalanced', 'tip_absorb', BODY({ lines: [{ account: 'tip_loss', dr: 900 }, { account: 'tip_liability', cr: 800 }] })],
      ['bad_lines', 'tip_absorb', BODY({ lines: [] })],
      ['bad_lines', 'tip_absorb', BODY({ lines: [{ account: 'tip_loss', dr: 0 }, { account: 'tip_liability', cr: 0 }] })],
      ['bad_lines', 'tip_absorb', BODY({ lines: [{ account: 'tip_loss', dr: 9.5 }, { account: 'tip_liability', cr: 9.5 }] })],
      ['bad_lines', 'tip_absorb', BODY({ lines: [{ account: 'petty_cash', dr: 900 }, { account: 'tip_liability', cr: 900 }] })],
      ['bad_lines', 'tip_absorb', BODY({ lines: [{ account: 'tip_loss', dr: 900, cr: 900 }] })],
      ['unknown_family', 'gift', BODY()],
      ['unknown_field', 'tip_absorb', BODY({ note: 'x' })],
      ['bad_order_link', 'opening', BODY()],
      ['bad_order_link', 'tip_absorb', BODY({ order_id: undefined })],
      ['bad_rid', 'tip_absorb', BODY({ rid: 'X PIZZA' })],
      ['bad_payee', 'tip_absorb', BODY({ payee_id: '../x' })],
      ['bad_recognized_at', 'tip_absorb', BODY({ recognized_at: 0 })],
      ['bad_source_ref', 'tip_absorb', BODY({ source_ref: '' })],
      ['bad_links', 'tip_absorb', BODY({ links: { original: 'a/b' } })],
    ];
    for (const [code, fam, b] of bad) {
      const body = { ...b }; if (body.order_id === undefined) delete body.order_id;
      await rejectsWith(() => OPS.createOp(db, fam, 'k', body), (e) => e.code === code, `🔴 OPS-SHAPE: ${code} (${fam})`);
    }
    await rejectsWith(() => OPS.createOp(db, 'tip_absorb', '', BODY()), (e) => e.code === 'bad_key', '🔴 OPS-SHAPE: an empty key');
    assert.strictEqual(db.getAt('ledger/ops'), null, '🔴 OPS-SHAPE: nothing written');
    const { order_id: _o, ...payeeBody } = BODY(); payeeBody.lines = [{ account: 'bank', dr: 5000 }, { account: 'restaurant_payable', cr: 5000 }]; payeeBody.links = undefined; delete payeeBody.links;
    assert.strictEqual((await OPS.createOp(db, 'opening', 'p_xpizza', payeeBody)).outcome, 'created', 'premise: a payee-level op carries no order_id');
  });

  // ── RTDB storage shape (Codex #452 #5 / #6): the zero opening, and no empty optional, survive a retry ──
  await cell('OPS-ZERO: a payee\'s canonical opening at 0 is { zero_balance: true, no lines } — created, an identical retry ⇒ exists, a non-zero body at the same key ⇒ conflict; zero_balance is the opening family\'s only', async () => {
    const db = makeHonestDb({}, { now: () => NOW });
    const zero = { payee_id: 'p_xpizza', rid: 'x_pizza', recognized_at: NOW, zero_balance: true, source_ref: 'cutover/p_xpizza' };
    const r = await OPS.createOp(db, 'opening', 'p_xpizza\u0000live', zero);
    assert.strictEqual(r.outcome, 'created', '🔴 OPS-ZERO: the zero opening is representable');
    const stored = db.getAt(`ledger/ops/${r.id}`);
    assert.deepStrictEqual(rtdb(stored), stored, '🔴 OPS-ZERO: the stored op survives the SDK\'s serialization unchanged');
    assert.strictEqual((await OPS.createOp(db, 'opening', 'p_xpizza\u0000live', zero)).outcome, 'exists', '🔴 OPS-ZERO: a retry is idempotent');
    const { zero_balance: _z, ...nz } = zero; nz.lines = [{ account: 'bank', dr: 5000 }, { account: 'restaurant_payable', cr: 5000 }];
    assert.strictEqual((await OPS.createOp(db, 'opening', 'p_xpizza\u0000live', nz)).outcome, 'conflict', '🔴 OPS-ZERO: a different opening at the same key ⇒ conflict');
    for (const [why, fam, b] of [['zero on another family', 'adjustment', zero], ['zero with lines', 'opening', { ...zero, lines: nz.lines }], ['zero_balance false', 'opening', { ...zero, zero_balance: false }]])
      await rejectsWith(() => OPS.createOp(db, fam, 'k2', b), (e) => e.code === 'bad_zero_balance', `🔴 OPS-ZERO: ${why}`);
  });
  await cell('OPS-EMPTY: an empty links {} is refused BEFORE the first write (RTDB would drop it and a retry would read as a conflict); every stored op is an SDK fixed point', async () => {
    const db = makeHonestDb({}, { now: () => NOW });
    await rejectsWith(() => OPS.createOp(db, 'tip_absorb', 'j9', BODY({ links: {} })), (e) => e.code === 'bad_links', '🔴 OPS-EMPTY: links {}');
    assert.strictEqual(db.getAt('ledger/ops'), null, 'nothing written');
    const { id } = await OPS.createOp(db, 'tip_absorb', 'j9', BODY());
    assert.deepStrictEqual(rtdb(db.getAt(`ledger/ops/${id}`)), db.getAt(`ledger/ops/${id}`), '🔴 OPS-EMPTY: a fixed point of the SDK serialization');
    assert.strictEqual((await OPS.createOp(db, 'tip_absorb', 'j9', BODY())).outcome, 'exists');
  });

  // ── TIP-ABSORB (r3 R5 + r4 R5): the ACTUAL tip_liability debit of a reversal on a DRIVER-ENTITLED order ──
  await cell('TIP-ABSORB: the REAL reversal of a tipped card payment on a driver-entitled order ⇒ ONE op Dr tip_loss / Cr tip_liability for exactly the reversal\'s tip debit, keyed by the reversal journal', async () => {
    const h = await hosted({ cancel: true });
    const out = PJ.projectOrder({ orderId: 'O1', order: h.order, alloc: allocOf(CARD_REC), attempts: h.attempts }, { rateBp: 1000 });
    const [rev] = Object.values(out.journals).filter((j) => j.family === 'reversal');
    assert.ok(rev, 'premise: the real void produced a reversal');
    const tipDebit = rev.lines.filter((l) => l.account === 'tip_liability').reduce((s, l) => s + (l.dr || 0), 0);
    assert.strictEqual(tipDebit, 900, 'premise: the reversal debits the 900 tip');
    const order = { ...h.order, ...(await delivered('drv_ana')) };
    assert.strictEqual(order.delivered_by_driver_uid, 'drv_ana', 'premise: the real driver completion stamped the entitlement');
    const op = OPS.tipAbsorbOf({ journal: rev, order, payeeId: 'p_xpizza', rid: 'x_pizza', orderId: 'O1', recognizedAt: NOW });
    assert.deepStrictEqual(op.body.lines, [{ account: 'tip_loss', dr: 900 }, { account: 'tip_liability', cr: 900 }], '🔴 TIP-ABSORB: exactly the reversal\'s tip debit');
    assert.strictEqual(op.key, rev.id, '🔴 TIP-ABSORB: keyed by the reversal journal ⇒ hash(tip_absorb, reversal_id)');
    const db = makeHonestDb({}, { now: () => NOW });
    const r = await OPS.createOp(db, op.family, op.key, op.body);
    assert.strictEqual(r.id, PJ.idOf('tip_absorb', rev.id));
    const tl = [...rev.lines, ...op.body.lines].filter((l) => l.account === 'tip_liability');
    assert.strictEqual(sumSide(tl, 'cr') - sumSide(tl, 'dr'), 0, '🔴 TIP-ABSORB: tip_liability nets to 0 after the reversal (never negative)');
  });
  await cell('TIP-ABSORB-NONE: no driver entitlement (the order never delivered) ⇒ no op; a reversal with NO tip debit (a suspense-only mirror) ⇒ absorbs 0, no op', async () => {
    const h = await hosted({ cancel: true });
    const out = PJ.projectOrder({ orderId: 'O1', order: h.order, alloc: allocOf(CARD_REC), attempts: h.attempts }, { rateBp: 1000 });
    const [rev] = Object.values(out.journals).filter((j) => j.family === 'reversal');
    assert.strictEqual(h.order.delivered_by_driver_uid, undefined, 'premise: not delivered');
    assert.strictEqual(OPS.tipAbsorbOf({ journal: rev, order: h.order, payeeId: 'p_xpizza', rid: 'x_pizza', orderId: 'O1', recognizedAt: NOW }), null, '🔴 TIP-ABSORB-NONE: not driver-entitled');
    const order = { ...h.order, ...(await delivered('drv_ana')) };
    // the SAME real void's other reversals carry no tip line (the envío promo contra and the commission reversal) ⇒ absorb 0
    const noTip = Object.values(out.journals).filter((j) => /_reversal$/.test(j.family));
    assert.deepStrictEqual(noTip.map((j) => j.family).sort(), ['commission_reversal', 'envio_promo_reversal'], 'premise: the real reversals without a tip line');
    for (const j of noTip) assert.strictEqual(OPS.tipAbsorbOf({ journal: j, order, payeeId: 'p_xpizza', rid: 'x_pizza', orderId: 'O1', recognizedAt: NOW }), null, `🔴 TIP-ABSORB-NONE: ${j.family} (no tip debit) absorbs 0`);
  });

  // ── REFUND-RECLASS (r2 F6): a refund the bank took SEPARATELY ⇒ Dr processor_receivable / Cr bank, keyed by the BAC row ──
  await cell('REFUND-RECLASS: Dr processor_receivable / Cr bank for the row\'s amount, key = the BAC row id, at the import\'s recognition time; a malformed row ⇒ none', async () => {
    const op = OPS.refundReclassOf({ bacRowId: 'bac_2026_11_28_17', amountCents: 29900, payeeId: 'p_xpizza', rid: 'x_pizza', orderId: 'O1', recognizedAt: NOW + 86400000 });
    assert.deepStrictEqual([op.family, op.key, op.body.lines, op.body.recognized_at], ['refund_reclass', 'bac_2026_11_28_17', [{ account: 'processor_receivable', dr: 29900 }, { account: 'bank', cr: 29900 }], NOW + 86400000], '🔴 REFUND-RECLASS');
    const db = makeHonestDb({}, { now: () => NOW });
    assert.strictEqual((await OPS.createOp(db, op.family, op.key, op.body)).outcome, 'created');
    for (const bad of [{ bacRowId: 'a/b', amountCents: 1 }, { bacRowId: 'r', amountCents: 0 }, { bacRowId: 'r', amountCents: 1.5 }])
      assert.strictEqual(OPS.refundReclassOf({ ...bad, payeeId: 'p', rid: 'x_pizza', orderId: 'O1', recognizedAt: NOW }), null, `🔴 REFUND-RECLASS: ${JSON.stringify(bad)} ⇒ none`);
  });

  // ── OPS-ANUNCIO (PLAN-anuncio-ledger r5 §4, build step 4a): the two Anuncio families, the anuncio_revenue account, `detail` (these two
  //    families only, storage-stable) and the zero kinds' zero_balance — the op built by the REAL builder (ledger/anuncio-decision.js) ──
  await cell('OPS-ANUNCIO: a zero-kind anuncio_charge is { zero_balance, detail } — created, an SDK fixed point, a retry exists; detail and zero_balance stay refused elsewhere', async () => {
    const D = require('./anuncio-decision');
    const db = makeHonestDb({}, { now: () => NOW });
    const dec = D.decideWaivedOwner({ id: 'b_aaaaaaaaaaaa', booking: { rid: 'x_pizza', week: 'W2026-12-07' }, ownerDecisionId: 'od_1', now: NOW });
    const op = D.opFromDecision(dec, { state: 'posted', payee_id: 'p_xpizza', recognized_at: NOW });
    const r = await OPS.createOp(db, op.family, op.key, op.body).catch((e) => ({ outcome: e.code }));
    assert.strictEqual(r.outcome, 'created', '🔴 OPS-ANUNCIO: the zero anuncio_charge is representable');   // kills_with: ops-anuncio-unregistered
    const st = db.getAt(`ledger/ops/${r.id}`);
    assert.deepStrictEqual(rtdb(st), st, '🔴 OPS-ANUNCIO: the stored op survives the SDK\'s serialization unchanged');
    assert.strictEqual((await OPS.createOp(db, op.family, op.key, op.body)).outcome, 'exists', 'a retry is idempotent');
    const bad = [
      ['bad_detail', 'adjustment', { ...op.body, zero_balance: undefined, lines: [{ account: 'bank', dr: 5 }, { account: 'restaurant_payable', cr: 5 }] }],
      ['bad_zero_balance', 'anuncio_charge', { ...op.body, detail: { ...op.body.detail, kind: 'charge', gross_cents: 45000, net_cents: 39130, isv_cents: 5870 } }],   // a charge is never zero_balance
      ['bad_detail', 'anuncio_charge', { ...op.body, detail: { ...op.body.detail, extra: 1 } }],
      ['bad_detail', 'anuncio_charge', { ...op.body, detail: undefined }],
      ['bad_zero_balance', 'anuncio_refund', { ...op.body, links: { original: 'x1' }, detail: { ...op.body.detail, kind: 'refund', gross_cents: 45000, net_cents: 39130, isv_cents: 5870 } }],   // a refund carries money
      ['bad_links', 'anuncio_refund', { ...op.body, zero_balance: undefined, lines: [{ account: 'anuncio_revenue', dr: 39130 }, { account: 'isv_payable', dr: 5870 }, { account: 'restaurant_payable', cr: 45000 }], detail: { ...op.body.detail, kind: 'refund', gross_cents: 45000, net_cents: 39130, isv_cents: 5870 } }],   // a refund names its charge
    ];
    for (const [code, fam, b] of bad) { const body = { ...b }; for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
      await rejectsWith(() => OPS.createOp(db, fam, 'k3', body), (e) => e.code === code, `🔴 OPS-ANUNCIO: ${code} (${fam})`); }   // kills_with: ops-detail-anywhere
  });

  // ── OPS-RULES: server-only, indexed by recorded_at (the seal run's scan), and no other rule changed ──
  await cell('OPS-RULES: ledger/ops is server-only (.read false, .write false) and declares .indexOn recorded_at', async () => {
    const rules = require('../../xpizza-reference/database.rules.json').rules;
    const r = rules.ledger && rules.ledger.ops;
    assert.ok(r, '🔴 OPS-RULES: the ledger/ops block exists');
    assert.deepStrictEqual([r['.read'], r['.write'], r['.indexOn']], [false, false, ['recorded_at']], '🔴 OPS-RULES: server-only + the recorded_at index');
    assert.deepStrictEqual(Object.keys(rules.ledger), ['ops', 'orders', 'payout'], 'under ledger: ops + S5\'s orders (computed_at index) and payout (server-only)');
  });

  console.log(`\nledger/ops: OK (${n})`);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\nledger/ops: FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });
