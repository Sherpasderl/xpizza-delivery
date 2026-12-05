'use strict';
// PAYOUTS S8b-L (PLAN-payouts-s8b-L-proof r5 §2 R3, §3) — the SDK writer carrying the snapshot's lines, through the REAL
// SDK finish (payments/sdk/finish.js → coordinator.placeOriginal) over the honest RTDB model (as ledger/ledger-s1-sites.test.js). The
// cash writers run on the emulator (test:ledger-s1); every entry path vs the base: test:s8bl-parity. Every cell runs.
//   SDK-LINES-FRESH      the request that CREATES the order freezes its lines in payment_sdk/{oid}.ledger (v2)
//   SDK-REPLAY      (a)  a known-attempt replay builds nothing: the first snapshot (and its lines) untouched
//   SDK-EXISTING    (b)  an existing payment_sdk record is kept: the first request's snapshot stands
//   SDK-AMOUNT-MISMATCH (c) / SDK-EQUAL-TOTAL (d)  a NEW record on an EXISTING order ⇒ lines null (advisor 12-03), the rest of the
//                        snapshot identical to the no-lines run
//   (the base-vs-candidate rule-27 proof and the failure injections: test/s8bl-parity.emulator.test.js)
// Run: node ledger/alloc-lines-sites.test.js
const assert = require('assert');
const { makeHonestDb } = require('../_honest-rtdb-model');
const { makeAdapter } = require('../payments/sdk/psp-adapter');
const { makeFakePsp } = require('../payments/sdk/fake-adapter');
const DW = require('../delivery/delivery-wire');

let n = 0; const failed = [];
async function cell(label, fn) { try { await fn(); console.log(`  ✓ ${++n} ${label}`); } catch (e) { console.error(`  ✗ ${label}`); console.error(`  ✗ ${(e && e.message) || e}`); failed.push(label); } }

const T0 = 1_000_000; const OID = 'tb_lines_1'; const RID = 'tb_rest'; const ATT = 'att_lines_cell_000001'; const ATT2 = 'att_lines_cell_000002';
const NEW_CARD = { kind: 'new', sdk_token: 'tok_new', save: false, authentication_identifier: null, display: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 } };
const pending = (o = {}) => ({ order_id: OID, restaurant_id: RID, status: 'pending_payment', payment_status: 'pending', payment_method: 'online', order_type: 'pickup',
  customer_name: 'Ana Pérez', customer_phone: '+50499990000', items_text: '1x Pizza', total: 100, total_cents: 10000, subtotal_cents: 8696, tax_cents: 1304, created_at: T0, ...o });
const NO_FLAGS = { controlRefuseFresh: false, menuRefuseFresh: false, choiceRefuseFresh: false, extrasRefuseFresh: null, cartBlocked: [], refuseFresh: false, payerRefuseFresh: false };
// the lines a request's priced cart would give (the binding is linesFor's, unit-tested in alloc-lines.test.js; here the writer is under test)
const LINES = [{ qty: 1, description: 'Pizza Uno', line_gross_cents: 10000, item_key: 'm1' }];
const OTHER = [{ qty: 2, description: 'Pizza Dos', line_gross_cents: 12000, item_key: 'm2' }];
const EQUAL = [{ qty: 2, description: 'Pizza Tres', line_gross_cents: 10000, item_key: 'm3' }];

function world({ seed = {} } = {}) {
  const t = T0;
  const base = makeHonestDb({ platform_config: { sdk_pay: { available: true, restaurants: { [RID]: true } } }, ...seed }, { now: () => t });
  const db = base;
  const fake = makeFakePsp({ authorize: [{ outcome: 'approved' }, { outcome: 'approved' }] });
  const deps = { db, psp: makeAdapter(fake.impl), clock: () => t, voidEligible: () => false, ppNamespace: 'sandbox', releaseResources: async () => {}, goLive: async () => {} };
  return { base, db, deps };
}
const ctx = (w, o = {}) => ({ orderId: OID, kind: 'member', uid: 'uid_A', guestPhoneHash: null, attemptId: ATT, card: NEW_CARD, replacesOrderId: null,
  pendingOrderRecord: pending({ customer_uid: 'uid_A' }), fingerprint: 'fp_cart_1', tipCents: 0, flags: NO_FLAGS, nowTs: T0, lines: null,
  runGate: async () => ({ refuse: null, provenance: null }), answerRefusal: (r) => ({ status: 'REFUSAL', body: r }),
  deliveryResume: (ord) => DW.deliveryResumeRefusal(w.db, ord, DW.loadPricing(w.db)), ...o });
const FINISH = (w, o) => require('../payments/sdk/finish').finishSdk(w.deps, ctx(w, o));
const ledgerOf = (w) => w.base.getAt(`payment_sdk/${OID}/ledger`);
const EXISTING_ORDER = () => ({ ...pending({ customer_uid: 'uid_A' }), payment_flow: 'sdk_auth_v1', pay_deadline_at: T0 + 9e5, payment_fingerprint: 'fp_cart_1' });

(async () => {
  await cell('SDK-LINES-FRESH: the request that CREATES the order freezes ITS lines in the payment_sdk record\'s snapshot (v2)', async () => {
    const w = world(); const r = await FINISH(w, { lines: LINES });
    const l = ledgerOf(w);
    assert.ok(r.status === 200, `premise: placed (${JSON.stringify(r)})`);
    assert.deepStrictEqual([l && l.v, l && l.lines], [2, LINES], '🔴 SDK-LINES-FRESH: the creating request\'s lines are frozen');
  });
  await cell('SDK-REPLAY (a): a known-attempt replay builds no snapshot — the first record\'s snapshot (with its lines) is untouched', async () => {
    const w = world(); await FINISH(w, { lines: LINES }); const before = JSON.stringify(ledgerOf(w));
    await FINISH(w, { lines: OTHER });
    assert.strictEqual(JSON.stringify(ledgerOf(w)), before, '🔴 SDK-REPLAY: the existing snapshot untouched');
  });
  await cell('SDK-EXISTING (b): an existing payment_sdk record is kept — a retry with a NEW attempt never rewrites the first request\'s snapshot', async () => {
    const w = world(); await FINISH(w, { lines: LINES }); const before = JSON.stringify(ledgerOf(w));
    await FINISH(w, { attemptId: ATT2, lines: OTHER });
    assert.strictEqual(JSON.stringify(ledgerOf(w)), before, '🔴 SDK-EXISTING: the existing snapshot untouched');
  });
  for (const [name, lines, why] of [['SDK-AMOUNT-MISMATCH (c)', OTHER, 'a retry whose priced cart differs in amount'], ['SDK-EQUAL-TOTAL (d)', EQUAL, 'a retry with the same total, a different cart']]) {
    await cell(`${name}: ${why}, on an EXISTING order (a new record) ⇒ lines null; the rest of the snapshot identical to the no-lines run`, async () => {
      const w = world({ seed: { orders: { [OID]: EXISTING_ORDER() } } }); const r = await FINISH(w, { lines });
      const v1 = world({ seed: { orders: { [OID]: EXISTING_ORDER() } } }); await FINISH(v1, { lines: null });
      assert.ok(r.status === 200 && ledgerOf(w), `premise: the reused order was placed with a NEW record (${JSON.stringify(r)})`);
      assert.deepStrictEqual([ledgerOf(w).lines, ledgerOf(w)], [undefined, ledgerOf(v1)], `🔴 ${name.split(' ')[0]}: lines null on a new record for an existing order`);
    });
  }
  // LINES-FAIL-EQUIV (SDK / hosted) RETIRED (Codex #638 P2-2): a self-comparison; the rule-27 proof is now base f5580bbe8 vs the candidate
  // through the real handlers, with the failure injections — test/s8bl-parity.emulator.test.js
  if (failed.length) { process.stderr.write(`\nledger/alloc-lines-sites: FAILED ${failed.length} cell(s): ${failed.join(' | ')}\n`); process.exit(1); }
  console.log(`\nledger/alloc-lines-sites: OK (${n})`);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\nledger/alloc-lines-sites: FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });
