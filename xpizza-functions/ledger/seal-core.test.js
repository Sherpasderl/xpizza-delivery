'use strict';
// PAYOUTS S5 — the seal's PURE core (ledger/seal-core.js) on the honest RTDB model, from the REAL writers: the order through createOrder's
// builder + its snapshot, the delivery through the driver completion batch, the payee map through S2's appender, the handoff through S3's
// callable, the evidence ops through S3's deriver, the projection through S5's OWN rebuildOrder (ledger/orders/{id}). The helpers below are
// the S3 suite's (ledger/evidence.test.js), verbatim.
// OWED (other slices' writers): BAC readiness + the bac_settlement fee line (S4's import), the opening op (S6's cutover CLI), the dispute
// credit (S10). Run: node ledger/seal-core.test.js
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
const LIVE = DL.weekBounds(DL.prevWeek(W)).start;   // S6's live_from (not built yet): the payee is live from the week before W
const plan = (db, xs, extra = {}) => SC.planStatement({ payee: PAYEE, week: W, cut: extra.cut, log: db.getAt(MAP.NODE), orders: xs, liveFrom: LIVE, ...extra });

(async () => {
  await cell('COMPS: the REAL journals map to restaurant-side components — commission ⇒ −commission / −ISV, the cash collection ⇒ +food (+ the informational envío / tip), the handoff ⇒ nothing; their sum IS the restaurant_payable movement; a malformed commission throws', async () => {
    const { c, db } = await world(); const proj = await cashOrder(db, c, 'C1');
    const alloc = db.getAt('ledger_alloc/C1'); const fp = PJ.foodParts(alloc); const k = PJ.commissionOf(fp.food, 1000);
    const com = Object.values(proj.journals).find((j) => j.family === 'commission');
    assert.deepStrictEqual(SC.compsOf(com), { commission: -k.commission, isv: -k.isv }, '🔴 COMPS: the commission journal');
    const col = opsOf(db, 'cash_collection')[0];
    assert.deepStrictEqual(SC.compsOf(col), { food: fp.food, delivery: fp.netEnv, tip: fp.tip }, '🔴 COMPS: the cash collection');
    assert.deepStrictEqual(SC.compsOf(opsOf(db, 'cash_handoff')[0]), {}, 'the handoff moves no restaurant money');
    assert.strictEqual(SC.rpOf(SC.plus(SC.compsOf(com), SC.compsOf(col))), fp.food - k.commission - k.isv, '🔴 COMPS: Σ = the restaurant_payable movement');
    assert.throws(() => SC.compsOf({ ...com, lines: com.lines.map((l) => (l.account === 'isv_payable' ? { account: 'tip_liability', cr: l.cr } : l)) }), /commission \+ ISV/, 'a commission that does not split is a producer bug');
  });

  await cell('STATEMENT: a fully evidenced cash order ⇒ its commission + its cash collection stated once (the handoff states nothing), the obligation = food − commission − ISV, the payee FROZEN at this first application; the bundle keeps the exact projection used', async () => {
    const { c, db } = await world(); await cashOrder(db, c, 'C1'); const cut = c.t + H;
    const p = plan(db, [inputOf(db, 'C1', cut)], { cut });
    const fp = PJ.foodParts(db.getAt('ledger_alloc/C1')); const k = PJ.commissionOf(fp.food, 1000);
    assert.deepStrictEqual(Object.values(p.applications).map((a) => a.family).sort(), ['cash_collection', 'commission'], '🔴 STATEMENT: commission + collection, nothing else');
    assert.strictEqual(p.obligation_cents, fp.food - k.commission - k.isv, '🔴 STATEMENT: the obligation');
    assert.deepStrictEqual([p.order_payee, p.branches.x_pizza.orders, Object.keys(p.carried)], [{ C1: PAYEE }, 1, []], '🔴 STATEMENT: the payee frozen at the first application');
    assert.strictEqual(p.orders.C1.projection.inputs_hash, db.getAt('ledger/orders/C1/inputs_hash'), 'the frozen history is the projection used');
  });

  await cell('DELTA: re-planned against its own checkpoint ⇒ NOTHING restated; an OPS op absent from a read is never reversed; a later FINAL projection that no longer carries the stated commission ⇒ its full reversal + ONE alert', async () => {
    const { c, db } = await world(); await cashOrder(db, c, 'C1'); const cut = c.t + H;
    const p1 = plan(db, [inputOf(db, 'C1', cut)], { cut });
    const p2 = plan(db, [inputOf(db, 'C1', cut, PAYEE)], { cut, ckpt: p1.ckpt_after });
    assert.deepStrictEqual([Object.keys(p2.applications), p2.obligation_cents, p2.order_payee], [[], 0, {}], '🔴 DELTA: a stated journal is never stated twice');
    // a stated ORDER-LINKED op (S1's REAL tip-absorb producer + ops.createOp) MISSING from a later read — here a read whose cut precedes
    // its recorded_at, the evidence ops still in it — is a read gap, never a reversal
    const evAt = c.t; c.t = evAt + 2 * H;
    const ta = OPS.tipAbsorbOf({ journal: { id: 'rev_C1', lines: [{ account: 'tip_liability', dr: 900 }] }, order: db.getAt('orders/C1'), payeeId: PAYEE, rid: 'x_pizza', orderId: 'C1', recognizedAt: evAt });
    await OPS.createOp(db, ta.family, ta.key, ta.body);
    const cutA = c.t + H; const pA = plan(db, [inputOf(db, 'C1', cutA, PAYEE)], { cut: cutA, ckpt: p1.ckpt_after });
    assert.deepStrictEqual(Object.values(pA.applications).map((a) => a.family), ['tip_absorb'], 'premise: the tip absorb is stated once');
    const gap = plan(db, [inputOf(db, 'C1', evAt + H, PAYEE)], { cut, ckpt: { ...p1.ckpt_after, ...pA.ckpt_after } });
    assert.deepStrictEqual([Object.keys(gap.applications), gap.alerts], [[], []], '🔴 DELTA: an op absent from the read is never reversed');
    await project(db, c, 'C1', 0);   // the REAL rebuild at 0 bp: the commission journal is gone from the final projection
    const p3 = plan(db, [inputOf(db, 'C1', cut, PAYEE)], { cut, ckpt: p1.ckpt_after });
    const k = PJ.commissionOf(PJ.foodParts(db.getAt('ledger_alloc/C1')).food, 1000);
    const v = Object.values(p3.applications);
    assert.deepStrictEqual([v.length, v[0].family, v[0].delta, p3.alerts.map((a) => a.type)], [1, 'vanished', { commission: k.commission, isv: k.isv }, ['payout_journal_vanished']], '🔴 DELTA: the vanished journal is reversed once, alerted');
  });

  await cell('CARRY: S3\'s open item ⇒ carried evidence_held with ITS reason; no evidence yet (deriver not run) ⇒ cash_evidence_missing; nothing of a carried order is stated; the THIRD consecutive carry ⇒ ONE Central alert', async () => {
    const { c, db } = await world(); await cashOrder(db, c, 'C2', { handoff: false });
    placed(db, 'C3'); await deliver(db, 'C3', T0 + H); await project(db, c, 'C3'); const cut = c.t + H;
    const p = plan(db, [inputOf(db, 'C2', cut), inputOf(db, 'C3', cut)], { cut, prevCarried: { C3: { reason: 'cash_evidence_missing', count: 2 } } });
    assert.deepStrictEqual(p.carried.C2, { reason: 'evidence_held', detail: 'cash_not_handed', count: 1 }, '🔴 CARRY: S3\'s hold, with its reason');
    assert.deepStrictEqual(p.carried.C3, { reason: 'cash_evidence_missing', count: 3 }, '🔴 CARRY: no evidence ⇒ carried, counted');
    assert.deepStrictEqual([Object.keys(p.applications), p.obligation_cents, p.alerts.map((a) => [a.type, a.order_id])], [[], 0, [['payout_carried', 'C3']]], '🔴 CARRY: nothing stated; the 3rd carry alerts');
    assert.deepStrictEqual(p.review, { evidence_held: 1, cash_evidence_missing: 1 }, '«Semana en revisión» counts');
  });

  await cell('ANOMALY: an APP pickup CASH order (app pickup is card-only, owner 11-16) ⇒ held evidence_held / app_pickup_cash + ONE alert AT ONCE, nothing stated', async () => {
    const { c, db } = await world();
    const bd = { total_cents: 30000, subtotal_cents: 26087, tax_cents: 3913 };
    const u = buildCreateOrderUpdates({ orderId: 'K1', orderType: 'pickup', now: T0, trackingToken: 'tkK1', total: 300, lat: 14.07, lng: -87.19,
      fields: { customer_name: 'Ana', customer_phone: '50499990000', items_text: '1x Margherita', notes: '', payment_method: 'cash', pickup_time: 'asap' },
      hubSnap: { hub_lat: 1, hub_lng: 2, restaurant_name: 'R', restaurant_phone: '1' }, restaurantId: 'x_pizza', priceBreakdown: bd, facturaPriced: { items: null }, cashTenderedCents: 50000 });
    const rec = u['orders/K1'];   // the builder's record as if it slipped past the entry-mode gate (the anomaly under test)
    u[LA.allocPath('K1')] = stored(LA.snapshotOf(rec, LA.modeOf({ body: { entry_mode: 'app' }, clientHdr: { app: 'capp', deployment: 'orders-app' } })));
    for (const [p, v] of Object.entries(u)) if (p.startsWith('orders/') || p.startsWith('ledger_alloc/')) db.setAt(p, stored(v));
    c.t = T0 + H; const proj = await project(db, c, 'K1');
    assert.deepStrictEqual([proj.status, proj.reasons], ['quarantined', ['app_pickup_cash']], 'premise: the projector quarantines it');
    const cut = c.t + H; const p = plan(db, [inputOf(db, 'K1', cut)], { cut });
    assert.deepStrictEqual([p.carried.K1, p.alerts], [{ reason: 'evidence_held', detail: 'app_pickup_cash', count: 1 }, [{ type: 'payout_anomaly', order_id: 'K1', reason: 'app_pickup_cash' }]], '🔴 ANOMALY: held + alerted at once');
    assert.deepStrictEqual(Object.keys(p.applications), [], 'nothing stated');
  });

  await cell('WEEK: an order created AFTER W.end (found by the computed_at branch) ⇒ nothing stated in W, carried `deferred` so the next seal re-reads it', async () => {
    const { c, db } = await world(); const next = DL.weekBounds(W).end + H;
    await cashOrder(db, c, 'C4', { at: next }); const cut = c.t + H;
    const p = plan(db, [inputOf(db, 'C4', cut)], { cut });
    assert.deepStrictEqual([Object.keys(p.applications), p.carried.C4 && p.carried.C4.reason], [[], 'deferred'], '🔴 WEEK: a later-recognized journal waits, and the order is carried');
  });

  await cell('PAYEE: another payee\'s order (frozen, or by the map at created_at) is SKIPPED — never stated, never carried here; a legacy forms order is excluded; a rid that differs from the order\'s ⇒ attribution_conflict', async () => {
    const { c, db } = await world(); await cashOrder(db, c, 'C1'); const cut = c.t + H;
    const other = SC.planStatement({ payee: 'p_other', week: W, cut, log: db.getAt(MAP.NODE), orders: [inputOf(db, 'C1', cut)], liveFrom: LIVE });
    assert.deepStrictEqual([Object.keys(other.applications), Object.keys(other.carried)], [[], []], '🔴 PAYEE: the map names another payee ⇒ skipped');
    const frozen = plan(db, [inputOf(db, 'C1', cut, 'p_other')], { cut });
    assert.deepStrictEqual([Object.keys(frozen.applications), Object.keys(frozen.carried)], [[], []], '🔴 PAYEE: a frozen payee wins over the map');
    placed(db, 'F1', { mode: 'direct' }); await deliver(db, 'F1', T0 + H); await project(db, c, 'F1');
    db.setAt('orders/C1/restaurant_id', 'rid_other');
    const p = plan(db, [inputOf(db, 'F1', cut), inputOf(db, 'C1', cut)], { cut });
    assert.deepStrictEqual([p.excluded, p.carried.C1 && p.carried.C1.reason], [{ F1: 'legacy_direct' }, 'attribution_conflict'], '🔴 PAYEE: forms excluded; a conflicting rid carried');
  });

  await cell('HEAD (r3 §2.4): claim → commit appends chain[W] with the exact predecessor; a live claim of ANOTHER attempt, a second commit of W, a stale prior and a lost lease are each refused; the caches rebuilt from the chain equal the bundles\' checkpoints', async () => {
    const { c, db } = await world(); await cashOrder(db, c, 'C1'); const cut = c.t + H; const now = c.t;
    const p1 = plan(db, [inputOf(db, 'C1', cut)], { cut });
    const node = `ledger/payout/payees/${PAYEE}`;
    const tx = async (f) => { const out = {}; await db.ref(node).transaction(f(out)); return out.outcome; };
    const W2 = DL.nextWeek(W);
    // Codex #520 #5: the chain takes ONLY its next week (the first: live_from's week) — W+1 before W is refused, by the claim AND the commit
    assert.strictEqual(await tx((o) => SC.claimTx({ attemptId: 'a0', week: W2, firstWeek: W, now }, o)), 'not_next', '🔴 HEAD: only the next week can be claimed');
    assert.strictEqual(await tx((o) => SC.claimTx({ attemptId: 'a1', week: W, firstWeek: W, now }, o)), 'claimed_by_me');
    assert.strictEqual(await tx((o) => SC.claimTx({ attemptId: 'a2', week: W, firstWeek: W, now }, o)), 'claimed', '🔴 HEAD: one live claim');
    const b1 = SC.buildBundle({ payee: PAYEE, week: W, attemptRef: { attempt_id: 'a1' }, inputs: SC.inputsOf({ payee: PAYEE, week: W, cut, orders: [inputOf(db, 'C1', cut)] }), plan: p1, prior: SC.priorOf(db.getAt(node)), fiscal: SC.planManifest({ plan: p1, payee: PAYEE, week: W }) });   // S8b: the manifest is a required input
    assert.strictEqual(await tx((o) => SC.commitTx({ attemptId: 'a1', week: W, buildId: 'b1', bundle: b1, now }, o)), 'committed', '🔴 HEAD: the first commit');
    assert.deepStrictEqual([db.getAt(`${node}/ckpt_rev`), db.getAt(`${node}/chain/${W}/build_id`), db.getAt(`${node}/claim`)], [1, 'b1', null], 'chain[W] appended, the claim cleared');
    await tx((o) => SC.claimTx({ attemptId: 'a3', week: W, firstWeek: W, now }, o));
    assert.strictEqual(await tx((o) => SC.commitTx({ attemptId: 'a3', week: W, buildId: 'b9', bundle: b1, now }, o)), 'lease_lost', 'a committed week cannot be claimed');
    await tx((o) => SC.claimTx({ attemptId: 'a4', week: W2, firstWeek: W, now }, o));
    const stale = { ...b1, prior: null };
    assert.strictEqual(await tx((o) => SC.commitTx({ attemptId: 'a4', week: W2, buildId: 'b2', bundle: stale, now }, o)), 'prior_moved', '🔴 HEAD: a stale predecessor is refused');
    assert.strictEqual(await tx((o) => SC.commitTx({ attemptId: 'a4', week: W2, buildId: 'b2', bundle: { ...b1, prior: SC.priorOf(db.getAt(node)) }, now: now + SC.LEASE_MS + 1 }, o)), 'lease_lost', '🔴 HEAD: an expired lease is refused');
    const r = SC.replayChain([b1]);
    assert.deepStrictEqual([r.ckpt, r.order_payee], [p1.ckpt_after, p1.order_payee], 'the cache rebuild equals the chain');
  });

  await cell('DIGEST + WINDOW: the same inputs ⇒ the same bundle digest; a changed projection ⇒ a different input digest; a non-integer amount is refused; the seal window overlaps the previous seal by 10 min (cutover: from live_from)', async () => {
    const { c, db } = await world(); await cashOrder(db, c, 'C1'); const cut = c.t + H;
    const xs = [inputOf(db, 'C1', cut)]; const p = plan(db, xs, { cut });
    const mk = (orders) => SC.buildBundle({ payee: PAYEE, week: W, attemptRef: { attempt_id: 'a1' }, inputs: SC.inputsOf({ payee: PAYEE, week: W, cut, orders }), plan: p, prior: null, fiscal: SC.planManifest({ plan: p, payee: PAYEE, week: W }) });
    assert.strictEqual(mk(xs).digest, mk(xs).digest, 'deterministic');
    assert.notStrictEqual(mk([{ ...xs[0], proj: { ...xs[0].proj, inputs_hash: 'x' } }]).input_digest, mk(xs).input_digest, '🔴 DIGEST: the projection is in the input');
    assert.throws(() => SC.norm({ a: 1.5 }), /non-integer/, 'integers only');
    assert.deepStrictEqual(SC.sealWindow({ prevSealedAt: cut, sealedAt: cut + 7 * DAY }), { from: cut - SC.OVERLAP_MS, to: cut + 7 * DAY }, '🔴 WINDOW: the 10-min overlap');
    assert.deepStrictEqual(SC.sealWindow({ prevSealedAt: null, liveFrom: T0, sealedAt: cut }), { from: T0, to: cut }, 'cutover starts at live_from');
    assert.strictEqual(SC.sealWindow({ prevSealedAt: null, liveFrom: null, sealedAt: cut }), null);
  });

  console.log(`\nledger/seal-core: OK (${n})`);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\nledger/seal-core: FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });
