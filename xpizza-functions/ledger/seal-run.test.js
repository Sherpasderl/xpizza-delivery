'use strict';
// PAYOUTS S5 — the seal job (ledger/seal-run.js, the I/O shell over ledger/seal-core.js) on the honest RTDB model, from the REAL writers: the order through createOrder's
// builder + its snapshot, the delivery through the driver completion batch, the payee map through S2's appender, the handoff through S3's
// callable, the evidence ops through S3's deriver, the projection through S5's OWN rebuildOrder (ledger/orders/{id}). The helpers below are
// the S3 suite's (ledger/evidence.test.js), verbatim.
// OWED (other slices' writers): BAC readiness + the bac_settlement fee line (S4's import), the opening op (S6's cutover CLI), the dispute
// credit (S10). Run: node ledger/seal-run.test.js
const assert = require('assert');
const { makeHonestDb } = require('../_honest-rtdb-model');
const { buildCreateOrderUpdates } = require('../create-order-build');
const DW = require('../delivery/delivery-wire');
const P = require('../delivery/delivery-pricing');
const LA = require('./alloc-snapshot');
const PJ = require('./projector');
const EV = require('./evidence');
const MAPCORE = require('../tools/payout-payee-core');
const { feeSplit } = require('./card-fee');
const { pagedScan } = require('./paged-scan');
const { makeEvidenceCallables } = require('../payouts/evidence-callables');
const { h0DismissUpdate } = require('../../xpizza-dispatch/dispatch-h0-dismiss.js');   // the REAL dispatch ×
const { assertDispatcherCaller } = require('../lib/driver-admin-ops');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
// a rejection that must satisfy pred — failing with THIS message (assert.rejects drops a custom message when a validator returns false)
const rejectsWith = async (fn, pred, msg) => { let e = null; try { await fn(); } catch (x) { e = x; } assert.ok(e && (pred instanceof RegExp ? pred.test(e.message) : pred(e)), msg); };
async function cell(label, fn) { try { await fn(); } catch (e) { console.error(`  ✗ ${label}`); throw e; } ok(label); }
const stored = (v) => { if (v === null || typeof v !== 'object') return v; const o = {}; for (const [k, x] of Object.entries(v)) { const y = stored(x); if (y !== null && !(typeof y === 'object' && !Object.keys(y).length)) o[k] = y; } return o; };
const T0 = Date.UTC(2026, 11, 7, 18); const H = 3600000; const DAY = 24 * H;
const DRIVER = 'drv_ana'; const CENTRAL = 'disp_1'; const OWNER = 'owner@example.com';
class HttpsError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const sum = (lines, side) => lines.reduce((s, l) => s + (l[side] || 0), 0);

// a Sherpa-app delivery order through createOrder's REAL builder + its snapshot as index.js composes it
function placed(db, id, { method = 'cash', at = T0, mode = 'app' } = {}) {
  const ctx = P.storedCtx({ delivery_snapshot: { mode: 'delivery', policy_version: 1, km: 3.2, band: 1, promo: null }, delivery_cents: 4000, promo_discount_cents: 0, tip_cents: 1000 });
  const bd = DW.withDelivery({ ctx }, { total_cents: 30000, subtotal_cents: 26087, tax_cents: 3913 });
  const u = buildCreateOrderUpdates({ orderId: id, orderType: 'delivery', now: at, trackingToken: `tk${id}`, total: bd.total_cents / 100, lat: 14.07, lng: -87.19,
    fields: { customer_name: 'Ana', customer_phone: '50499990000', items_text: '2x Margherita', notes: '', payment_method: method, address_detected: 'Col. Palmira', address_details: 'casa azul', address_area: 'Palmira' },
    hubSnap: { hub_lat: 1, hub_lng: 2, restaurant_name: 'R', restaurant_phone: '1' }, restaurantId: 'x_pizza', priceBreakdown: bd, facturaPriced: { items: null }, cashTenderedCents: method === 'cash' ? 50000 : null });
  const rec = u[`orders/${id}`];
  u[LA.allocPath(id)] = stored(LA.snapshotOf(rec, LA.modeOf(mode === 'direct' ? { body: {}, clientHdr: {} } : { body: { entry_mode: 'app' }, clientHdr: { app: 'capp', deployment: 'orders-app' } })));
  for (const [p, v] of Object.entries(u)) if (p.startsWith('orders/') || p.startsWith('ledger_alloc/')) db.setAt(p, stored(v));
  return rec;
}
// the REAL driver completion batch's order fields
async function deliver(db, id, at) {
  const DC = await import('../../xpizza-driver/driver-complete.js');
  const u = DC.buildCompleteTaskUpdates({ driverId: DRIVER, taskId: `${id}_delivery`, task: { type: DC.TASK_TYPE.DELIVERY, status: 'accepted', order_id: id }, allTasks: {}, now: at });
  for (const [p, v] of Object.entries(u)) if (p.startsWith(`orders/${id}/`)) db.setAt(p, v);
}
// hk.tx(path) ⇒ true makes that transaction throw (a kill); hk.reads counts every read (the hot-path budget)
async function world({ now = T0, hk = { tx: () => false, reads: [] } } = {}) {
  const c = { t: T0 - 31 * DAY };
  const db = makeHonestDb({ dispatchers: { [CENTRAL]: true } }, { now: () => c.t, beforeRead: async (p) => { hk.reads.push(p); },
    beforeTx: async (p) => { if (hk.before) await hk.before(p); if (hk.tx(p)) throw Object.assign(new Error('killed'), { code: 'killed' }); },
    beforeWrite: async (p, v) => { if (hk.write && hk.write(p, v)) throw Object.assign(new Error('killed'), { code: 'killed' }); } });
  // the mapping is RECORDED a month earlier (the server clock then) — S2's reader ignores an entry recorded after it takes effect
  await MAPCORE.appendMap(db, { rid: 'x_pizza', payee: 'p_xpizza', from: T0 - 30 * DAY }, OWNER, () => c.t);
  c.t = now;
  return { c, db };
}
const callables = (db, c) => makeEvidenceCallables({ getDatabase: () => db, getAuth: () => ({ getUser: async () => ({ disabled: false }) }), HttpsError, assertDispatcherCaller, clock: () => c.t });
const asCentral = { auth: { uid: CENTRAL, token: {} } };
// Central's × on an alert, exactly as the dispatch page sends it (xpizza-delivery.js dismissDispatcherAlert: the REAL h0 decision, else a remove)
async function dismiss(db, alertId) {
  const u = h0DismissUpdate(alertId, db.getAt(`dispatcher_alerts/${alertId}`));
  if (u) await db.ref().update(u); else await db.ref(`dispatcher_alerts/${alertId}`).remove();
}
const opsOf = (db, family) => Object.values(db.getAt('ledger/ops') || {}).filter((o) => o.family === family);
const SC = require('./seal-core');
const OPS = require('./ops');
const RB = require('./rebuild');
const MAP = require('./payee-map');
const DL = require('../driver-ledger/ledger-core');
const PAYEE = 'p_xpizza';
const W = DL.weekOf(T0);   // T0 = Mon 2026-12-07 12:00 HN ⇒ "W2026-12-07"
// the commission settings in the stored shape of tools/set-commission-rate-core (ledger_settings/commission); 1,000 bp is the pinned policy
const RATE = (bp) => ({ _default: { r1: { bp, effective_from: T0 - 60 * DAY } } });
// S5's REAL writer of ledger/orders/{id}
const project = async (db, c, id, bp = 1000) => { await RB.rebuildOrder(db, id, { settings: RATE(bp), now: c.t }); return db.getAt(`ledger/orders/${id}`); };
// the seal's per-order input, read the way payoutSealRun reads it (ops linked to the order, recorded before the cut)
function inputOf(db, id, cut, frozenPayee = null) {
  const ops = Object.entries(db.getAt('ledger/ops') || {}).filter(([, o]) => o.order_id === id && o.recorded_at < cut).map(([k, o]) => ({ id: k, ...o }));
  return { orderId: id, order: db.getAt(`orders/${id}`), proj: db.getAt(`ledger/orders/${id}`), alloc: db.getAt(`ledger_alloc/${id}`), ops, open: db.getAt(`ledger/evidence_open/${id}`), frozenPayee };
}
// a delivered Sherpa-app cash order, handed to Central, the deriver run, projected
async function cashOrder(db, c, id, { at = T0, handoff = true } = {}) {
  placed(db, id, { at }); await deliver(db, id, at + H); c.t = at + 2 * H;
  const total = PJ.foodParts(db.getAt(`ledger_alloc/${id}`)).total;
  if (handoff) await callables(db, c).recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids: [id], received_cents: total, handoff_id: `ho_${id}_000001` } });
  await EV.runDeriver({ db, clock: () => c.t });
  return project(db, c, id);
}
const plan = (db, xs, extra = {}) => SC.planStatement({ payee: PAYEE, week: W, cut: extra.cut, log: db.getAt(MAP.NODE), orders: xs, liveFrom: DL.weekBounds(W).start, ...extra });

const SR = require('./seal-run');
const { handleHostedCallback } = require('../pixelpay-hosted-webhook');
const { buildMaterializeUpdates } = require('../materialize');
const { paymentHash } = require('../pixelpay');
// a HOSTED card order paid through the REAL hosted webhook (S4's bac.test helper, verbatim): its frozen allocation rides the exclusive
// payment_attempts claim (pixelpay-hosted-charge `ledger:`), never ledger_alloc
const haOf = (id) => require('crypto').createHash('sha256').update(id).digest('hex').slice(0, 16); const HKEY = '1234567890', HSECRET = '@s4ndb0x-abcd-1234-n1l4-p1x3l';
async function hostedPaid(db, c, id) {
  const HA = haOf(id);
  placed(db, id, { method: 'online' });
  const snap = db.getAt(`ledger_alloc/${id}`); db.setAt(`ledger_alloc/${id}`, null);
  const total = PJ.foodParts(snap).total;
  db.setAt(`orders/${id}/status`, 'pending_payment'); db.setAt(`orders/${id}/payment_status`, 'pending'); db.setAt(`orders/${id}/active_attempt_id`, HA);
  db.setAt(`payment_attempts/${HA}`, { order_id: id, ledger: snap, hosted_state: 'created', hosted_order_id: `${id}-${HA}`, hosted_checkout_url: 'https://pay/x' });
  await handleHostedCallback({ db, restaurant: { lat: 15.5, lng: -88.0, name: 'R', phone: '+50400000000' }, buildMaterializeUpdates, alert: () => {}, genToken: () => 'TOK', client: {}, voidOrRefund: async () => ({ voided: true }) },
    { order: `${id}-${HA}`, ref: 'R', status: 'paid', amount: total / 100, uuid: `P-${id}`, transaction_id: `T${id}`, payment_hash: paymentHash(`${id}-${HA}`, HKEY, HSECRET) }, c.t);
  return total;
}
// an APP pickup CASH order (the anomaly: app pickup is card-only) from createOrder's REAL builder, as seal-core.test builds it
function appPickupCash(db, id, at = T0) {
  const bd = { total_cents: 30000, subtotal_cents: 26087, tax_cents: 3913 };
  const u = buildCreateOrderUpdates({ orderId: id, orderType: 'pickup', now: at, trackingToken: `tk${id}`, total: 300, lat: 14.07, lng: -87.19,
    fields: { customer_name: 'Ana', customer_phone: '50499990000', items_text: '1x Margherita', notes: '', payment_method: 'cash', pickup_time: 'asap' },
    hubSnap: { hub_lat: 1, hub_lng: 2, restaurant_name: 'R', restaurant_phone: '1' }, restaurantId: 'x_pizza', priceBreakdown: bd, facturaPriced: { items: null }, cashTenderedCents: 50000 });
  u[LA.allocPath(id)] = stored(LA.snapshotOf(u[`orders/${id}`], LA.modeOf({ body: { entry_mode: 'app' }, clientHdr: { app: 'capp', deployment: 'orders-app' } })));
  for (const [p, v] of Object.entries(u)) if (p.startsWith('orders/') || p.startsWith('ledger_alloc/')) db.setAt(p, stored(v));
}
const END = DL.weekBounds(W).end;
// the commission setting in the stored shape of tools/set-commission-rate-core (the nightly rebuild reads it from the database)
const settle = (db) => db.setAt('ledger_settings/commission', RATE(1000));
// S6's cutover writes live_from (not built yet): the payee is live from W's HN week boundary (W is the chain's first week)
const goLive = (db, at = DL.weekBounds(W).start) => db.setAt(`${SR.ROOT}/live_from/${PAYEE}`, at);
// S5's REAL nightly rebuild (the run record + every touched projection) at 03:00 HN after `weekEnd`
const nightly = async (db, c, weekEnd) => { c.t = weekEnd + 3 * H; return RB.runNightly({ db, clock: () => c.t }, { slot: 'run' }); };
const seal = (db, c, week, at) => { c.t = at; return SR.sealAttempt({ db, clock: () => c.t }, { payee: PAYEE, week }); };

(async () => {
  await cell('SEAL-COMMIT: after the REAL nightly run, ONE attempt states the evidenced cash order and commits chain[W] — bundle create-once, the caches from it, the watermark last; a second attempt finds W committed', async () => {
    const { c, db } = await world(); settle(db); goLive(db);
    await cashOrder(db, c, 'C1');
    assert.strictEqual((await nightly(db, c, END)).outcome, 'finished', 'premise: the nightly run finished');
    const r = await seal(db, c, W, END + 5 * H);
    const fp = PJ.foodParts(db.getAt('ledger_alloc/C1')); const k = PJ.commissionOf(fp.food, 1000);
    assert.deepStrictEqual([r.outcome, r.obligation_cents], ['committed', fp.food - k.commission - k.isv], '🔴 SEAL-COMMIT: committed with the obligation');
    const node = db.getAt(`${SR.ROOT}/payees/${PAYEE}`);
    assert.ok(node.chain[W] && db.getAt(`${SR.ROOT}/bundle/${PAYEE}/${W}/${node.chain[W].build_id}`), '🔴 SEAL-COMMIT: chain[W] names a stored bundle');
    assert.deepStrictEqual([db.getAt(`${SR.ROOT}/order_payee/C1`), db.getAt(`${SR.ROOT}/ckpt_mark/${PAYEE}`), Object.keys(db.getAt(`${SR.ROOT}/ckpt/${PAYEE}/by_order/C1`) || {}).length], [PAYEE, W, 2], '🔴 SEAL-COMMIT: the caches follow the committed bundle');
    assert.strictEqual((await seal(db, c, W, END + 6 * H)).outcome, 'committed_already', 'a committed week is never resealed');
  });

  await cell('SEAL-NOT-READY: no finished nightly run that started after W.end ⇒ exit without writing anything', async () => {
    const { c, db } = await world(); settle(db); goLive(db);
    await cashOrder(db, c, 'C1');
    const before = JSON.stringify(db.getAt(SR.ROOT));
    const r = await seal(db, c, W, END + 5 * H);
    assert.deepStrictEqual([r.outcome, r.reason, JSON.stringify(db.getAt(SR.ROOT))], ['not_ready', 's5_run', before], '🔴 SEAL-NOT-READY: nothing written');
  });

  await cell('SEAL-CUTOVER-GATE (r2 §5.2, advisor 11-29): FAIL CLOSED — no live_from, a live_from off the HN week boundary, or a week that ends by live_from ⇒ refused with its code BEFORE any write (no claim, no attempt); a valid live_from then commits', async () => {
    const { c, db } = await world(); settle(db);
    await cashOrder(db, c, 'C1'); await nightly(db, c, END);
    const wrote = () => JSON.stringify({ ...(db.getAt(SR.ROOT) || {}), live_from: null });
    const before = wrote();
    const cases = [[undefined, 'not_live'], [DL.weekBounds(W).start + 3 * H, 'live_from_invalid'], [DL.weekBounds(DL.nextWeek(W)).start, 'before_live']];
    for (const [at, code] of cases) {
      db.setAt(`${SR.ROOT}/live_from/${PAYEE}`, at === undefined ? null : at);
      const r = await seal(db, c, W, END + 5 * H);
      assert.deepStrictEqual([r.outcome, r.reason, wrote()], ['refused', code, before], `🔴 SEAL-CUTOVER-GATE: ${code} ⇒ refused, nothing written`);
    }
    goLive(db);
    assert.strictEqual((await seal(db, c, W, END + 5 * H)).outcome, 'committed', 'premise: a valid live_from commits');
  });

  await cell('SEAL-STABILITY (r7 §3.5): a nightly run that starts DURING the build ⇒ the attempt is ABANDONED — no bundle, no commit; the next slot commits', async () => {
    const hk = { tx: () => false, reads: [], before: null }; const { c, db } = await world({ hk }); settle(db); goLive(db);
    await cashOrder(db, c, 'C1'); await nightly(db, c, END);
    let fired = false;
    hk.before = async (p) => { if (!fired && p.startsWith(`${SR.ROOT}/attempts/`)) { fired = true; db.setAt(`ledger/run/${new Date(END + 5 * H + DAY - DL.HN_OFFSET_MS).toISOString().slice(0, 10)}`, { started_at: END + 5 * H, attempt: 'x' }); } };
    const r = await seal(db, c, W, END + 5 * H); hk.before = null;
    assert.deepStrictEqual([fired, r.outcome, r.reason, db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain`), db.getAt(`${SR.ROOT}/bundle`)], [true, 'abandoned', 's5_moved', null, null], '🔴 SEAL-STABILITY: abandoned, nothing authoritative written');
  });

  await cell('SEAL-CARRY: an order still held by S3 in W is carried (with its window op ids); after its handoff, the NEXT week states it — once', async () => {
    const { c, db } = await world(); settle(db); goLive(db);
    await cashOrder(db, c, 'C2', { handoff: false });
    await nightly(db, c, END);
    assert.strictEqual((await seal(db, c, W, END + 5 * H)).outcome, 'committed');
    const b1 = db.getAt(`${SR.ROOT}/bundle/${PAYEE}/${W}/${db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W}/build_id`)}`);
    assert.deepStrictEqual([b1.carried.C2 && b1.carried.C2.reason, b1.obligation_cents], ['evidence_held', 0], '🔴 SEAL-CARRY: held in W, nothing stated');
    c.t = END + 6 * H;
    const total = PJ.foodParts(db.getAt('ledger_alloc/C2')).total;
    await callables(db, c).recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids: ['C2'], received_cents: total, handoff_id: 'ho_C2_000001' } });
    await EV.runDeriver({ db, clock: () => c.t });
    const W2 = DL.nextWeek(W); const END2 = DL.weekBounds(W2).end;
    await nightly(db, c, END2);
    const r2 = await seal(db, c, W2, END2 + 5 * H);
    const fp = PJ.foodParts(db.getAt('ledger_alloc/C2')); const k = PJ.commissionOf(fp.food, 1000);
    assert.deepStrictEqual([r2.outcome, r2.obligation_cents], ['committed', fp.food - k.commission - k.isv], '🔴 SEAL-CARRY: stated the week its evidence arrived');
    const W3 = DL.nextWeek(W2); const END3 = DL.weekBounds(W3).end; await nightly(db, c, END3);
    assert.deepStrictEqual([(await seal(db, c, W3, END3 + 5 * H)).obligation_cents], [0], '🔴 SEAL-CARRY: never stated twice');
  });

  await cell('SEAL-LEASE (r7 §4): a second overlapping invocation finds a live lease and is refused; after the lease expires it is taken', async () => {
    const { c, db } = await world();
    assert.strictEqual(await SR.takeLease(db, 'inv-1', c.t), true);
    assert.strictEqual(await SR.takeLease(db, 'inv-2', c.t + 1000), false, '🔴 SEAL-LEASE: one invocation at a time');
    assert.strictEqual(await SR.takeLease(db, 'inv-2', c.t + SC.LEASE_MS + 1), true, 'an expired lease is taken');
  });

  await cell('SEAL-JOB (r7 §4): the lease, then each LIVE payee from its oldest uncommitted complete week in order (live a week before W ⇒ the empty first week, then W); a payee with a malformed live_from is refused alone; an overlapping invocation exits; caught up ⇒ nothing sealed', async () => {
    const { c, db } = await world(); settle(db); goLive(db, DL.weekBounds(DL.prevWeek(W)).start);   // live a week before W ⇒ that empty week first
    db.setAt(`${SR.ROOT}/live_from/pay_other`, DL.weekBounds(W).start + 3 * H);   // off the week boundary ⇒ refused, alone (payees run sorted: p_… < pay_…)
    await cashOrder(db, c, 'C1'); await nightly(db, c, END);
    c.t = END + 5 * H;
    const r = await SR.runSealJob({ db, clock: () => c.t, invocationId: 'inv-1' });
    assert.deepStrictEqual([r.outcome, r.results.map((x) => [x.payee, x.week || null, x.outcome, x.reason || null])],
      ['done', [[PAYEE, DL.prevWeek(W), 'committed', null], [PAYEE, W, 'committed', null], ['pay_other', null, 'refused', 'live_from_invalid']]], '🔴 SEAL-JOB: oldest week first, each committed; the malformed payee refused alone');
    assert.deepStrictEqual(Object.keys(db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain`)).sort(), [DL.prevWeek(W), W], '🔴 SEAL-JOB: both weeks in the chain');
    assert.strictEqual((await SR.runSealJob({ db, clock: () => c.t + 60000, invocationId: 'inv-2' })).outcome, 'leased_elsewhere', '🔴 SEAL-JOB: an overlapping invocation exits');
    const again = await SR.runSealJob({ db, clock: () => c.t + SC.LEASE_MS + 1, invocationId: 'inv-3' });
    assert.deepStrictEqual([again.outcome, again.results.filter((x) => x.payee === PAYEE)], ['done', []], 'caught up ⇒ nothing sealed');
  });

  // ── Codex #520 ──
  await cell('SEAL-HOSTED (#520 #1): a PAID hosted-card order (the REAL webhook; its snapshot rides the payment attempt) is DISCOVERED — the statement waits for BAC coverage, never a silent zero-obligation commit', async () => {
    const { c, db } = await world(); settle(db); goLive(db);
    await hostedPaid(db, c, 'H1'); await deliver(db, 'H1', T0 + H);
    assert.strictEqual(db.getAt('ledger_alloc/H1'), null, 'premise: no ledger_alloc for a hosted order');
    await nightly(db, c, END);
    assert.strictEqual(db.getAt('ledger/orders/H1/status'), 'final', 'premise: the projection is final');
    const r = await seal(db, c, W, END + 5 * H);
    assert.deepStrictEqual([r.outcome, r.reason, db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain`)], ['not_ready', 'bac_coverage', null], '🔴 SEAL-HOSTED: the hosted order is in scope (BAC coverage owed), nothing committed');
  });

  await cell('SEAL-RECOVER (#520 #2): a crash AFTER the head commit — at the checkpoint update, the order_payee write or the watermark — never blocks: the next run catches the caches up from the committed bundle (W stays committed once) and the next week seals', async () => {
    for (const [label, kill] of [['ckpt', (p, v) => p === '' && Object.keys(v || {}).some((k) => k.startsWith(`${SR.ROOT}/ckpt/`))], ['mark', (p) => p === `${SR.ROOT}/ckpt_mark/${PAYEE}`]]) {
      const hk = { tx: () => false, reads: [], write: null }; const { c, db } = await world({ hk }); settle(db); goLive(db);
      await cashOrder(db, c, 'C1'); await nightly(db, c, END);
      let fired = false; hk.write = (p, v) => { if (!fired && kill(p, v)) { fired = true; return true; } return false; };
      await assert.rejects(seal(db, c, W, END + 5 * H), /killed/, `premise: the ${label} write crashes`);
      assert.ok(db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W}`) && db.getAt(`${SR.ROOT}/ckpt_mark/${PAYEE}`) === null, `premise (${label}): W committed, the watermark behind`);
      hk.write = null;
      const again = await seal(db, c, W, END + 6 * H);
      assert.deepStrictEqual([again.outcome, db.getAt(`${SR.ROOT}/ckpt_mark/${PAYEE}`), Object.keys(db.getAt(`${SR.ROOT}/ckpt/${PAYEE}/by_order/C1`) || {}).length, db.getAt(`${SR.ROOT}/order_payee/C1`)],
        ['committed_already', W, 2, PAYEE], `🔴 SEAL-RECOVER: ${label} — the caches caught up from the chain`);
      const W2 = DL.nextWeek(W); await nightly(db, c, DL.weekBounds(W2).end);
      assert.strictEqual((await seal(db, c, W2, DL.weekBounds(W2).end + 5 * H)).outcome, 'committed', `🔴 SEAL-RECOVER: ${label} — the next week seals`);
    }
    const hk = { tx: () => false, reads: [] }; const { c, db } = await world({ hk }); settle(db); goLive(db);
    await cashOrder(db, c, 'C1'); await nightly(db, c, END);
    let fired = false; hk.tx = (p) => { if (!fired && p === `${SR.ROOT}/order_payee/C1`) { fired = true; return true; } return false; };
    await assert.rejects(seal(db, c, W, END + 5 * H), /killed/);
    hk.tx = () => false;
    assert.deepStrictEqual([(await seal(db, c, W, END + 6 * H)).outcome, db.getAt(`${SR.ROOT}/order_payee/C1`), db.getAt(`${SR.ROOT}/ckpt_mark/${PAYEE}`)], ['committed_already', PAYEE, W], '🔴 SEAL-RECOVER: order_payee — caught up');
  });

  await cell('SEAL-PRE-LIVE (#520 #3): a pre-live delivered cash order whose evidence ops land AFTER the cutover — nothing of it is stated (no baseline checkpoint), its journals listed as pre_live in the bundle; a post-live order the same week is stated. (A BASELINED pre-live journal\'s later delta needs S6\'s baseline writer: owed.)', async () => {
    const { c, db } = await world(); settle(db);
    placed(db, 'P0', { at: T0 - 9 * DAY }); await deliver(db, 'P0', T0 - 9 * DAY + H);   // created + delivered the week before live_from, cash not yet handed
    goLive(db);
    c.t = T0 - 9 * DAY + 2 * H; await callables(db, c).recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids: ['P0'], received_cents: PJ.foodParts(db.getAt('ledger_alloc/P0')).total, handoff_id: 'ho_P0_000001' } });
    c.t = T0; await EV.runDeriver({ db, clock: () => c.t });   // the deriver records P0's collection + handoff ops AFTER the cutover
    assert.ok(opsOf(db, 'cash_collection').some((o) => o.order_id === 'P0' && o.recognized_at < DL.weekBounds(W).start), 'premise: P0\'s collection op is recognized BEFORE live_from');
    await cashOrder(db, c, 'C1'); await project(db, c, 'P0');
    await nightly(db, c, END);
    const r = await seal(db, c, W, END + 5 * H);
    const node = db.getAt(`${SR.ROOT}/payees/${PAYEE}`); const b = db.getAt(`${SR.ROOT}/bundle/${PAYEE}/${W}/${node.chain[W].build_id}`);
    const fp = PJ.foodParts(db.getAt('ledger_alloc/C1')); const k = PJ.commissionOf(fp.food, 1000);
    assert.deepStrictEqual([r.outcome, r.obligation_cents, Object.values(b.applications).some((a) => a.order_id === 'P0')], ['committed', fp.food - k.commission - k.isv, false], '🔴 SEAL-PRE-LIVE: only the post-live order is stated');
    assert.ok(b.pre_live.length >= 2 && Object.keys(db.getAt(`${SR.ROOT}/ckpt/${PAYEE}/by_order/P0`) || {}).length === 0, '🔴 SEAL-PRE-LIVE: P0\'s journals recorded as pre_live, never checkpointed');
  });

  await cell('SEAL-ANOMALY-ALERT (#520 #4): an app-pickup-cash anomaly is alerted AT ONCE even when the attempt then exits not_ready (BAC coverage), once per order; a crash on that alert write leaves nothing committed and the rerun alerts', async () => {
    const hk = { tx: () => false, reads: [] }; const { c, db } = await world({ hk }); settle(db); goLive(db);
    appPickupCash(db, 'K1'); await hostedPaid(db, c, 'H1'); await deliver(db, 'H1', T0 + H);
    await nightly(db, c, END);
    let fired = false; hk.tx = (p) => { if (!fired && p.startsWith('dispatcher_alerts/payout_payout_anomaly_')) { fired = true; return true; } return false; };
    let crashed = false; try { await seal(db, c, W, END + 5 * H); } catch (e) { crashed = /killed/.test(e.message); }
    assert.ok(crashed, '🔴 SEAL-ANOMALY-ALERT: the anomaly alert is written right after planning, before any readiness exit');
    hk.tx = () => false;
    assert.strictEqual(db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain`), null, 'premise: nothing committed');
    const r = await seal(db, c, W, END + 6 * H);
    const ids = Object.keys(db.getAt('dispatcher_alerts') || {}).filter((k) => k.startsWith('payout_payout_anomaly_'));
    assert.deepStrictEqual([r.outcome, r.reason, ids], ['not_ready', 'bac_coverage', [`payout_payout_anomaly_${PAYEE}_K1`]], '🔴 SEAL-ANOMALY-ALERT: alerted once, despite the readiness exit');
  });

  await cell('SEAL-NEXT-WEEK (#520 #5): with live_from = W, sealing W+1 FIRST is refused (nothing claimed) — W then W+1 commit in order', async () => {
    const { c, db } = await world(); settle(db); goLive(db);
    await cashOrder(db, c, 'C1'); const W2 = DL.nextWeek(W); await nightly(db, c, DL.weekBounds(W2).end);
    const before = JSON.stringify(db.getAt(SR.ROOT));
    const r = await seal(db, c, W2, DL.weekBounds(W2).end + 5 * H);
    assert.deepStrictEqual([r.outcome, r.reason, JSON.stringify(db.getAt(SR.ROOT))], ['refused', 'not_next', before], '🔴 SEAL-NEXT-WEEK: W+1 before W refused, nothing written');
    assert.strictEqual((await seal(db, c, W, DL.weekBounds(W2).end + 5 * H)).outcome, 'committed');
    assert.strictEqual((await seal(db, c, W2, DL.weekBounds(W2).end + 6 * H)).outcome, 'committed', 'then W+1');
  });

  await cell('SEAL-OVERDUE (#520 #6): a week still uncommitted at its Monday\'s LAST slot (23:30 HN) ⇒ ONE create-once escalation (codes only); at 23:00 none; a later slot keeps the one', async () => {
    const { c, db } = await world(); settle(db); goLive(db);
    await cashOrder(db, c, 'C1');   // no nightly run ⇒ not_ready all Monday
    const esc = () => Object.entries(db.getAt('dispatcher_alerts') || {}).filter(([k]) => k.startsWith('payout_seal_overdue_'));
    c.t = END + 23 * H; await SR.runSealJob({ db, clock: () => c.t, invocationId: 'i1' });
    assert.deepStrictEqual(esc(), [], 'not overdue at 23:00');
    c.t = END + 23.5 * H; await SR.runSealJob({ db, clock: () => c.t, invocationId: 'i2' });
    assert.deepStrictEqual(esc().map(([k, v]) => [k, v.type, v.week, v.outcome, v.reason]), [[`payout_seal_overdue_${PAYEE}_${W}`, 'payout_seal_overdue', W, 'not_ready', 's5_run']], '🔴 SEAL-OVERDUE: escalated once at the last slot');
    c.t = END + 7 * DAY + H; await SR.runSealJob({ db, clock: () => c.t, invocationId: 'i3' });
    assert.strictEqual(esc().length, 1, 'a later slot keeps the one escalation');
  });

  await cell('SEAL-JOB-RECOVER (#522 #1): W committed but its watermark write crashed, and W is the LATEST ended week (nothing left to seal) ⇒ the JOB still catches the caches up under its lease', async () => {
    const hk = { tx: () => false, reads: [], write: null }; const { c, db } = await world({ hk }); settle(db); goLive(db);
    await cashOrder(db, c, 'C1'); await nightly(db, c, END);
    let fired = false; hk.write = (p) => { if (!fired && p === `${SR.ROOT}/ckpt_mark/${PAYEE}`) { fired = true; return true; } return false; };
    await assert.rejects(seal(db, c, W, END + 5 * H), /killed/);
    hk.write = null;
    assert.deepStrictEqual([!!db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W}`), db.getAt(`${SR.ROOT}/ckpt_mark/${PAYEE}`)], [true, null], 'premise: W committed, the watermark behind');
    c.t = END + 6 * H;
    const r = await SR.runSealJob({ db, clock: () => c.t, invocationId: 'j1' });
    assert.deepStrictEqual([r.outcome, r.results.filter((x) => x.payee === PAYEE), db.getAt(`${SR.ROOT}/ckpt_mark/${PAYEE}`)], ['done', [], W], '🔴 SEAL-JOB-RECOVER: caught up by the job, no seal attempted');
  });

  await cell('SEAL-JOB-BUDGET (#522 #2): the budget runs out during the first payee\'s attempt at the overdue Monday slot ⇒ EVERY remaining overdue payee is escalated before the job returns, with NO new attempt', async () => {
    let bumped = false; const c0 = { t: 0 };
    const hk = { tx: () => false, reads: { push: (p) => { if (!bumped && p.startsWith('ledger/run/')) { bumped = true; c0.bump = SR.BUDGET_MS + 1; } } } };
    const { c, db } = await world({ hk }); settle(db); goLive(db);
    for (const p of ['pay_b', 'pay_c']) db.setAt(`${SR.ROOT}/live_from/${p}`, DL.weekBounds(W).start);
    await cashOrder(db, c, 'C1');   // no nightly run ⇒ the first attempt is not_ready
    c.t = END + 23.5 * H; c0.bump = 0;
    const r = await SR.runSealJob({ db, clock: () => c.t + c0.bump, invocationId: 'j1' });
    const esc = Object.keys(db.getAt('dispatcher_alerts') || {}).filter((k) => k.startsWith('payout_seal_overdue_')).sort();
    assert.ok(bumped, 'premise: the budget ran out during the first attempt');
    assert.deepStrictEqual([r.outcome, esc], ['budget', [`payout_seal_overdue_${PAYEE}_${W}`, `payout_seal_overdue_pay_b_${W}`, `payout_seal_overdue_pay_c_${W}`]], '🔴 SEAL-JOB-BUDGET: every remaining overdue payee escalated');
    assert.deepStrictEqual([db.getAt(`${SR.ROOT}/attempts/pay_b`), db.getAt(`${SR.ROOT}/attempts/pay_c`), db.getAt(`${SR.ROOT}/payees/pay_b`), db.getAt(`${SR.ROOT}/payees/pay_c`)], [null, null, null, null], '🔴 SEAL-JOB-BUDGET: no new attempt or claim after the budget');
  });

  // ── DISCOVERY TIES (r8 §2, #367-2): 450 rows on ONE timestamp span three 200-row pages; each branch finds every one ──
  const TIES = 450; const ids = (p) => Array.from({ length: TIES }, (_, i) => `${p}${String(i).padStart(3, '0')}`);
  const noWin = { from: END + 20 * H, to: END + 21 * H };   // a window with nothing in it (isolates branch 1)
  await cell('SEAL-DISCOVERY-TIES-1: 450 orders created at the SAME instant in W (createOrder\'s REAL builder) are all discovered by branch 1; an order created AT W.end is not', async () => {
    const { db } = await world();
    for (const id of ids('A')) placed(db, id, { at: T0 });
    placed(db, 'Aend', { at: END });
    const { want } = await SR.discover(db, { payee: PAYEE, week: W, win: noWin });
    assert.deepStrictEqual([...want.keys()].sort(), ids('A'), '🔴 SEAL-DISCOVERY-TIES-1: every tied order once, none past W.end');
  });
  await cell('SEAL-DISCOVERY-TIES-2: 450 projections recomputed at the SAME instant (S5\'s REAL rebuildOrder) are all discovered by branch 2 — orders created weeks before W', async () => {
    const { c, db } = await world(); settle(db);
    for (const id of ids('B')) placed(db, id, { at: T0 - 14 * DAY });
    c.t = END + 4 * H; for (const id of ids('B')) await project(db, c, id);
    const { want } = await SR.discover(db, { payee: PAYEE, week: W, win: { from: END + 3 * H, to: END + 5 * H } });
    assert.deepStrictEqual([...want.keys()].sort(), ids('B'), '🔴 SEAL-DISCOVERY-TIES-2: every tied projection once');
  });
  await cell('SEAL-DISCOVERY-TIES-3: 450 payee-level ops recorded at the SAME instant (OPS.createOp, the store\'s writer) are all discovered by branch 3; another payee\'s op is not', async () => {
    const { c, db } = await world(); c.t = END + 4 * H;
    const adj = (payee) => ({ payee_id: payee, rid: 'x_pizza', recognized_at: END + 4 * H, lines: [{ account: 'restaurant_payable', dr: 100 }, { account: 'bank', cr: 100 }], source_ref: 'owner adjustment' });
    const made = []; for (const k of ids('C')) made.push((await OPS.createOp(db, 'adjustment', k, adj(PAYEE))).id);
    await OPS.createOp(db, 'adjustment', 'Cother', adj('p_other'));
    const { payeeOps, want } = await SR.discover(db, { payee: PAYEE, week: W, win: { from: END + 3 * H, to: END + 5 * H } });
    assert.deepStrictEqual([Object.keys(payeeOps).sort(), want.size], [made.sort(), 0], '🔴 SEAL-DISCOVERY-TIES-3: every tied payee op once, never another payee\'s');
  });

  // ── PAYOUTS S8b (PLAN-payouts-s8b r5 §1.2; advisor 12-03): the SAME-WEEK charge + reversal. Only a reversed CARD collection makes the
  // projector emit commission AND commission_reversal for one order in one week, and a card order cannot pass the seal SHELL's BAC gate
  // until S4's import writer exists (ledger/bac_imports has no writer yet) — so this cell runs the REAL writers + the seal's REAL pure
  // chain (orderInput ⇒ planStatement ⇒ planManifest ⇒ buildBundle), skipping only the shell's BAC gate. OWED: its seal-level twin when
  // S4's BAC import writer lands.
  await cell('MAN-CHARGE-THEN-REVERSAL (S8b r5 §1.2, pure chain from the real writers): a hosted order paid (REAL webhook) then voided (REAL voidOrRefund) in W ⇒ the factura invoices the CHARGE only (never netted) and ONE NC credits that same-week factura; nothing uncovered', async () => {
    const { c, db } = await world(); settle(db); goLive(db);
    await hostedPaid(db, c, 'H1'); await deliver(db, 'H1', T0 + H);
    const HA = db.getAt('orders/H1/active_attempt_id');
    c.t = T0 + 2 * H;
    await require('../pixelpay-cancel').voidOrRefund({ db, client: { voidTransaction: async () => ({ ok: true }) }, alert: () => {} },
      { orderId: 'H1', attemptId: HA, pixelpayOrderId: `H1-${HA}`, paymentUuid: 'P-H1', reason: 'cancel', now: c.t });
    await nightly(db, c, END);
    const J = Object.values(db.getAt('ledger/orders/H1/journals') || {}).map((j) => j.family).sort();
    assert.ok(J.includes('commission') && J.includes('commission_reversal'), `premise: the REAL projector emits the commission AND its reversal (${J})`);
    const cut = END + 5 * H;
    const x = await SR.orderInput(db, 'H1', { cut, extraIds: [], frozenPayee: null });
    const plan = SC.planStatement({ payee: PAYEE, week: W, cut, log: db.getAt(MAP.NODE), orders: [x], payeeOps: {}, ckpt: {}, prevCarried: {}, liveFrom: DL.weekBounds(W).start });
    const fiscal = SC.planManifest({ plan, ckpt: {}, fisPrev: {}, recipient: null, payee: PAYEE, week: W });
    const k = PJ.commissionOf(PJ.foodParts(x.alloc).food, 1000);
    const FAC = SC.docKeyOf('factura', PAYEE, W);
    const m = fiscal.manifest;
    assert.deepStrictEqual(m.factura && m.factura.totals, { commission_cents: k.commission, isv_cents: k.isv, total_cents: k.commission + k.isv }, '🔴 MAN-CHARGE-THEN-REVERSAL: factura = the CHARGE only (gross, never netted)');   // kills_with: s8b-man-ctr-factura
    assert.deepStrictEqual(Object.keys(m.ncs), [FAC], '🔴 MAN-CHARGE-THEN-REVERSAL: one NC against the same-week factura');   // kills_with: s8b-man-ctr-nc
    assert.deepStrictEqual([m.ncs[FAC].totals, m.ncs[FAC].original_week, m.ncs[FAC].original_input_digest], [m.factura.totals, W, m.factura.input_digest]);
    assert.deepStrictEqual([fiscal.fis_after.H1.uncovered, fiscal.fis_after.H1.credited, fiscal.alerts], [{ commission: 0, isv: 0 }, { commission: k.commission, isv: k.isv }, []], '🔴 MAN-CHARGE-THEN-REVERSAL: uncovered stays 0');   // kills_with: s8b-man-ctr-uncovered
    const b = SC.buildBundle({ payee: PAYEE, week: W, attemptRef: { attempt_id: 'a1', sealed_at: cut }, inputs: SC.inputsOf({ payee: PAYEE, week: W, cut, orders: [x], fisPrev: {}, recipient: null }), plan, prior: null, fiscal });
    assert.strictEqual(SC.rootDigestOf(stored(b)), b.digest, 'the bundle with its manifest re-hashes from its stored form');
  });

  console.log(`\nledger/seal-run: OK (${n})`);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\nledger/seal-run: FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });
