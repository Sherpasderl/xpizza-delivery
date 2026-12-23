'use strict';
const { withPath } = require('./test/_ref-path');   // the SDK's path API on fake refs
/**
 * PLAN-createonce r2.1 (owner 12-23 «quick fix now, full later»; Codex #1073): the hosted acquire never puts a card
 * attempt on an order that is not an ONLINE order. A cash order on the same id (createOrder's unconditional root
 * write) is refused with conflict/'method' at three points: the pre-read (a), the CAS updater (b) and the committed
 * snapshot (c), before any payment_attempts claim. The classifier answers the same (parity).
 *
 * Real writers only: the cash record is createOrder's own update (buildCreateOrderUpdates, COMBOS.cash_delivery); the
 * pending online record is the same builder with payment_method 'online'; the acquire and classify are the real ones.
 * The fake RTDB is the honest Admin-SDK null-first model (pixelpay-hosted-recover-race.test.js), with counters for
 * orders/{id} transactions and payment_attempts reads, and a one-shot hook that runs a write just before the order CAS.
 * Each failure message starts with its cell label. Run: node hosted-method-guard.test.js
 */
const assert = require('assert');
const { acquireHostedAttempt, classifyHostedAttempt } = require('./pixelpay-hosted-charge');
const { buildCreateOrderUpdates } = require('./create-order-build');
const { orderFingerprint } = require('./pixelpay-charge');
const { COMBOS } = require('./deploy/combo-validation');

function makeDb(initial = {}) {
  const root = JSON.parse(JSON.stringify(initial));
  const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
  const getAt = (p) => { if (!p) return root; let n = root; for (const k of p.split('/')) { if (n == null) return null; n = n[k]; } return n === undefined ? null : n; };
  const setAt = (p, val) => { const a = p.split('/'); let n = root; for (let i = 0; i < a.length - 1; i++) { if (n[a[i]] == null || typeof n[a[i]] !== 'object') n[a[i]] = {}; n = n[a[i]]; } const l = a[a.length - 1]; if (val === null) delete n[l]; else n[l] = val; };
  const count = { orderTx: 0, attemptReads: 0 };
  const hooks = { beforeOrderTx: null };
  const ref = (p = '') => (withPath({
    async once() { if (p.startsWith('payment_attempts/')) count.attemptReads += 1; return { val: () => clone(getAt(p)), exists: () => getAt(p) !== null }; },
    // Admin-SDK null-first semantics: the uncached call sees null; undefined there ABORTS; a value is sent, and only a
    // mismatch with the server re-runs fn with the real value (a stub never laxer than RTDB).
    async transaction(fn) {
      if (p.startsWith('orders/')) { count.orderTx += 1; if (hooks.beforeOrderTx) { const h = hooks.beforeOrderTx; hooks.beforeOrderTx = null; await h(); } }
      const cur = clone(getAt(p));
      let nx = fn(null);
      if (nx === undefined) return { committed: false, snapshot: { val: () => cur } };
      if (cur !== null) { nx = fn(clone(cur)); if (nx === undefined) return { committed: false, snapshot: { val: () => cur } }; }
      setAt(p, clone(nx));
      return { committed: true, snapshot: { val: () => clone(getAt(p)) } };
    },
    async update(patch) { if (!p) { for (const [k, v] of Object.entries(patch)) setAt(k, clone(v)); return; } setAt(p, Object.assign({}, getAt(p) || {}, clone(patch))); },
    async set(v) { setAt(p, clone(v)); },
  }, p));
  return { ref, getAt, count, hooks };
}

const combo = COMBOS.cash_delivery;
const ID = combo.input.orderId;
const FP = orderFingerprint(ID, Math.round(combo.input.total * 100), combo.input.fields.items_text);   // the same cart, either tender
const NOW = combo.input.now || 1_700_000_000_000;
const cashUpdates = (token) => JSON.parse(JSON.stringify(buildCreateOrderUpdates({ ...combo.input, trackingToken: token, hubSnap: combo.snapshot, paymentFingerprint: FP })));
const onlineRecord = () => JSON.parse(JSON.stringify(buildCreateOrderUpdates({ ...combo.input, fields: { ...combo.input.fields, payment_method: 'online' }, hubSnap: combo.snapshot, paymentFingerprint: FP })[`orders/${ID}`]));
const acquire = (db, aid = 'AT_NEW') => acquireHostedAttempt(db, ID, onlineRecord(), FP, NOW, [], () => aid, () => 'PT_1');
const cashDb = async (extra = {}) => { const db = makeDb(); await db.ref().update(cashUpdates('TOK_CASH')); if (Object.keys(extra).length) await db.ref(`orders/${ID}`).update(extra); return db; };
const snap = (db) => JSON.parse(JSON.stringify(db.getAt(`orders/${ID}`)));

const cells = [];
const cell = (label, fn) => cells.push([label, fn]);

// M0 control (founders): a pointer-less ONLINE order still installs and claims — the guard is not over-broad.
cell('M0 online install still claims', async () => {
  const db = makeDb({ orders: { [ID]: { ...onlineRecord(), payment_fingerprint: FP } } });
  const acq = await acquire(db);
  assert.strictEqual(acq.outcome, 'claimed', `M0: an online order installs (got ${acq.outcome}/${acq.reason || ''})`);
  assert.ok(db.getAt('payment_attempts/AT_NEW'), 'M0: the attempt row is written');
});

// M1 cash present, no pointer (install): refused AT THE PRE-READ — zero order transactions, zero attempt reads.
cell('M1 cash order: install refused at the pre-read', async () => {
  const db = await cashDb(); const before = snap(db);
  const acq = await acquire(db);
  assert.deepStrictEqual([acq.outcome, acq.reason], ['conflict', 'method'], `M1: conflict/method (got ${acq.outcome}/${acq.reason || ''})`);
  assert.strictEqual(db.count.orderTx, 0, 'M1: the refusal is at the pre-read — no orders/{id} transaction');
  assert.strictEqual(db.count.attemptReads, 0, 'M1: no payment_attempts read');
  assert.deepStrictEqual(snap(db), before, 'M1: the cash order is byte-identical');
  assert.strictEqual(db.getAt('payment_attempts'), null, 'M1: no payment_attempts row');
});

// M2 cash carrying a stale pointer whose attempt row is missing (recover): refused at the pre-read, no attempt read.
cell('M2 cash order with a stale pointer: recover refused at the pre-read', async () => {
  const db = await cashDb({ active_attempt_id: 'AT_OLD' }); const before = snap(db);
  const acq = await acquire(db);
  assert.deepStrictEqual([acq.outcome, acq.reason], ['conflict', 'method'], `M2: conflict/method (got ${acq.outcome}/${acq.reason || ''})`);
  assert.strictEqual(db.count.orderTx, 0, 'M2: the refusal is at the pre-read — no orders/{id} transaction');
  assert.strictEqual(db.count.attemptReads, 0, 'M2: no payment_attempts read (the stale pointer is never followed)');
  assert.deepStrictEqual(snap(db), before, 'M2: the cash order is byte-identical');
  assert.strictEqual(db.getAt('payment_attempts'), null, 'M2: no payment_attempts row');
});

// M3 install race: the pre-read sees a pointer-less ONLINE order; createOrder's cash write lands before the CAS.
// The CAS (b) must leave the cash order untouched (no pointer installed); the committed check refuses.
cell('M3 install race: the CAS leaves the cash order byte-identical', async () => {
  const db = makeDb({ orders: { [ID]: { ...onlineRecord(), payment_fingerprint: FP } } });
  let written = null;
  db.hooks.beforeOrderTx = async () => { await db.ref().update(cashUpdates('TOK_CASH')); written = snap(db); };
  const acq = await acquire(db);
  assert.deepStrictEqual([acq.outcome, acq.reason], ['conflict', 'method'], `M3: conflict/method (got ${acq.outcome}/${acq.reason || ''})`);
  assert.deepStrictEqual(snap(db), written, 'M3: the cash order is byte-identical to what createOrder wrote (no pointer installed by the CAS)');
  assert.strictEqual(db.getAt('payment_attempts'), null, 'M3: no payment_attempts row');
});

// M4 classify parity: the classifier answers the M1 state exactly as the acquire (never a fresh URL).
cell('M4 classify parity on a cash order', async () => {
  const db = await cashDb();
  const cls = await classifyHostedAttempt(db, ID, FP, NOW, null, null, 0);
  assert.strictEqual(cls.willIssueFreshUrl, false, `M4: no fresh URL on a cash order (got ${JSON.stringify(cls)})`);
  assert.deepStrictEqual([cls.outcome, cls.reason], ['conflict', 'method'], `M4: conflict/method (got ${cls.outcome}/${cls.reason || ''})`);
});

// M5 recover race (Codex #1073 P2-1): the pre-read sees an ONLINE order with pointer P whose attempt row is missing
// (⇒ recover); createOrder's cash write, still holding P, lands before the CAS. Only the committed check (c) refuses.
cell('M5 recover race: the committed snapshot refuses before any claim', async () => {
  const db = makeDb({ orders: { [ID]: { ...onlineRecord(), payment_fingerprint: FP, active_attempt_id: 'AT_P' } } });
  db.hooks.beforeOrderTx = async () => { const u = cashUpdates('TOK_CASH'); u[`orders/${ID}`].active_attempt_id = 'AT_P'; await db.ref().update(u); };
  const acq = await acquire(db);
  assert.deepStrictEqual([acq.outcome, acq.reason], ['conflict', 'method'], `M5: conflict/method (got ${acq.outcome}/${acq.reason || ''})`);
  assert.strictEqual(db.getAt('payment_attempts/AT_P'), null, 'M5: no payment_attempts row claimed for the cash order');
});

// M6 the repro (race-repro case 2): the charge's pre-read found nothing; the cash write lands before its create CAS.
cell('M6 cash-then-hosted create race (repro case 2)', async () => {
  const db = makeDb();
  let written = null;
  db.hooks.beforeOrderTx = async () => { await db.ref().update(cashUpdates('TOK_CASH')); written = snap(db); };
  const acq = await acquire(db, 'AT_1');
  assert.deepStrictEqual([acq.outcome, acq.reason], ['conflict', 'method'], `M6: conflict/method (got ${acq.outcome}/${acq.reason || ''})`);
  assert.deepStrictEqual(snap(db), written, 'M6: the cash order is byte-identical (no pointer, method stays cash)');
  assert.strictEqual(db.getAt('payment_attempts'), null, 'M6: no payment_attempts row');
});

// M7 (advisor 12-23): a pending card record with NO payment_method is never refused on recovery — it still installs and claims.
cell('M7 a record with no payment_method still installs', async () => {
  const rec = { ...onlineRecord(), payment_fingerprint: FP }; delete rec.payment_method;
  const db = makeDb({ orders: { [ID]: rec } });
  const acq = await acquire(db);
  assert.strictEqual(acq.outcome, 'claimed', `M7: a record with no method installs (got ${acq.outcome}/${acq.reason || ''})`);
});

// M8 createOrder with no valid method writes payment_method '' (index.js:646-647): still a cash-side record ⇒ refused at the pre-read.
cell('M8 a createOrder record with an empty method is refused', async () => {
  const db = makeDb(); const u = cashUpdates('TOK_CASH'); u[`orders/${ID}`].payment_method = ''; await db.ref().update(u);
  const before = snap(db);
  const acq = await acquire(db);
  assert.deepStrictEqual([acq.outcome, acq.reason], ['conflict', 'method'], `M8: conflict/method (got ${acq.outcome}/${acq.reason || ''})`);
  assert.strictEqual(db.count.orderTx, 0, 'M8: refused at the pre-read');
  assert.deepStrictEqual(snap(db), before, 'M8: the order is byte-identical');
});

(async () => {
  let failed = 0;
  for (const [label, fn] of cells) {
    try { await fn(); console.log(`  ✓ ${label}`); } catch (e) { failed += 1; console.log(`  ✗ ${label}\n      ${e && e.message}`); }
  }
  console.log(`hosted-method-guard: ${cells.length - failed}/${cells.length} passed`);
  if (failed) process.exitCode = 1;
})();
