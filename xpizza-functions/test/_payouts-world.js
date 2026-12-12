'use strict';
// PAYOUTS — THE shared payouts test world (MOVED from payouts/pagos-reads.test.js, S7 build 12-05; rule 4: one source, no copy). Every input
// comes from a REAL writer (see pagos-reads.test.js's header): the order (createOrder's builder + its snapshot), the delivery (the shared
// completeDelivery), the cash handoff (S3's callable), the evidence (S3's deriver), the projection (S5's nightly rebuild), the bundle (S5's
// seal), the payee map + record (S2's appenders), the roster, the kitchen number, the fiscal issue worker + CAI activation (S8b).
// Users: payouts/pagos-reads.test.js (S11 / S8b cells) and payouts/pay.test.js (S7). Not a test file itself.
const assert = require('node:assert');
const { makeHonestDb } = require('../_honest-rtdb-model');
const { buildCreateOrderUpdates } = require('../create-order-build');
const DW = require('../delivery/delivery-wire');
const P = require('../delivery/delivery-pricing');
const LA = require('../ledger/alloc-snapshot');
const PJ = require('../ledger/projector');
const EV = require('../ledger/evidence');
const RB = require('../ledger/rebuild');
const SR = require('../ledger/seal-run');
const DL = require('../driver-ledger/ledger-core');
const MAPCORE = require('../tools/payout-payee-core');
const R = require('../access/roster');
const { decideDisplayNumber } = require('../order-display-number');
const { hnDateISO } = require('../factura/build-record');
const { makeEvidenceCallables } = require('../payouts/evidence-callables');
const { assertDispatcherCaller } = require('../lib/driver-admin-ops');
const PC = require('../payouts/pagos-core');
const RC = require('./_payouts-recreate');

const stored = (v) => { if (v === null || typeof v !== 'object') return v; const o = {}; for (const [k, x] of Object.entries(v)) { const y = stored(x); if (y !== null && !(typeof y === 'object' && !Object.keys(y).length)) o[k] = y; } return o; };
const T0 = Date.UTC(2026, 11, 7, 18); const H = 3600000; const DAY = 24 * H;
const DRIVER = 'drv_ana'; const CENTRAL = 'disp_1'; const OWNER = 'owner@example.com';
class HttpsError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const PAYEE = 'p_xpizza';
const W = DL.weekOf(T0); const END = DL.weekBounds(W).end;
const RATE = (bp) => ({ _default: { r1: { bp, effective_from: T0 - 60 * DAY } } });
const ACCOUNT = '000123456789';   // the full account: must NEVER leave the server
const PII = ['Ana', '50499990000', 'Palmira', 'casa azul', 'tkC1', ACCOUNT];

// ── the world (seal-run.test.js helpers, verbatim) ───────────────────────────────────────────────────────────────────────────
function placed(db, id, { method = 'cash', at = T0, mode = 'app', rid = 'x_pizza', lines = false } = {}) {
  const ctx = P.storedCtx({ delivery_snapshot: { mode: 'delivery', policy_version: 1, km: 3.2, band: 1, promo: null }, delivery_cents: 4000, promo_discount_cents: 0, tip_cents: 1000 });
  const bd = DW.withDelivery({ ctx }, { total_cents: 30000, subtotal_cents: 26087, tax_cents: 3913 });
  const u = buildCreateOrderUpdates({ orderId: id, orderType: 'delivery', now: at, trackingToken: `tk${id}`, total: bd.total_cents / 100, lat: 14.07, lng: -87.19,
    fields: { customer_name: 'Ana', customer_phone: '50499990000', items_text: '2x Margherita', notes: '', payment_method: method, address_detected: 'Col. Palmira', address_details: 'casa azul', address_area: 'Palmira' },
    hubSnap: { hub_lat: 1, hub_lng: 2, restaurant_name: 'R', restaurant_phone: '1' }, restaurantId: rid, priceBreakdown: bd, facturaPriced: { items: null }, cashTenderedCents: method === 'cash' ? 50000 : null });
  const rec = u[`orders/${id}`];
  const m = LA.modeOf(mode === 'direct' ? { body: {}, clientHdr: {} } : { body: { entry_mode: 'app' }, clientHdr: { app: 'capp', deployment: 'orders-app' } });
  const snap = LA.snapshotOf(rec, m, lines ? placedLinesOf(rec, rid, m) : null);
  u[LA.allocPath(id)] = snap.lines ? { ...stored({ ...snap, lines: null }), lines: snap.lines } : stored(snap);   // RTDB keeps a dense array an array (this file's stored() maps objects only)
  for (const [p, v] of Object.entries(u)) if (p.startsWith('orders/') || p.startsWith('ledger_alloc/')) db.setAt(p, p.startsWith('ledger_alloc/') && v.lines ? v : stored(v));
  return rec;
}
// S8b-L: the order's priced lines through the REAL linesFor + pricedLinesOf over catalog-shaped tables (2 × Margherita, labelled), priced so
// the cart equals the frozen food (the writer's binding)
function placedLinesOf(rec, rid, m) {
  const MP = require('../menu-pricing'); const food = PJ.foodParts(LA.snapshotOf(rec, m)).food; const price = food / 200;
  assert.ok(Number.isInteger(price) && price > 0, 'premise: the frozen food prices two equal items');
  const t = MP.attachTablesLabels(MP.withPair({ restaurantId: rid, menu: { Margherita: price }, extras: {} }, { key_mode: 'name', extras_model: 'count_once' }), { Margherita: 'Pizza Margherita' });   // B5: tables state their pair
  const l = require('../ledger/alloc-lines').linesFor({ record: rec, items: [{ name: 'Margherita', qty: 2 }], restaurantId: rid, tables: t });
  assert.ok(Array.isArray(l), 'premise: the real writer produced lines'); return l;
}
// every delivery is the REAL transition (Codex #630): the dispatcher-maintained driver record (Central writes it, with its name — the
// canonical drivers/$uid validator), then the shared completeDelivery: the dispatcher ASSIGNS the task and the driver applies the FULL real
// completion batch (test/_payouts-recreate.js — the SAME helper test:payouts-fiscal-rules runs under the canonical rules). No partial batch.
async function delivered(db, id, at) {
  if (!db.getAt(`drivers/${DRIVER}/name`)) await db.ref(`drivers/${DRIVER}`).update({ name: 'Repartidor Uno', status: 'available' });
  await RC.completeDelivery({ dispatcherDb: db, driverDb: db, orderId: id, driverUid: DRIVER, assignedAt: at - H / 2, completedAt: at });
}
const callables = (db, c) => makeEvidenceCallables({ getDatabase: () => db, getAuth: () => ({ getUser: async () => ({ disabled: false }) }), HttpsError, assertDispatcherCaller, clock: () => c.t });
const asCentral = { auth: { uid: CENTRAL, token: {} } };
const project = async (db, c, id, bp = 1000) => { await RB.rebuildOrder(db, id, { settings: RATE(bp), now: c.t }); return db.getAt(`ledger/orders/${id}`); };
async function cashOrder(db, c, id, { at = T0, handoff = true, rid = 'x_pizza', lines = false } = {}) {
  placed(db, id, { at, rid, lines }); await stamp(db, id, at, rid); await delivered(db, id, at + H); c.t = at + 2 * H;
  const total = PJ.foodParts(db.getAt(`ledger_alloc/${id}`)).total;
  if (handoff) await callables(db, c).recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids: [id], received_cents: total, handoff_id: `ho_${id}_000001` } });
  await EV.runDeriver({ db, clock: () => c.t });
  return project(db, c, id);
}
// the kitchen's daily #N, as allocateDisplayNumberOnSale composes it (index.js: decideDisplayNumber in the counter transaction, then the stamp)
let draw = 100;
async function stamp(db, id, at, rid = 'x_pizza') {
  let n = null;
  await db.ref(`counters/order_display_seq/${rid}/${hnDateISO(at)}`).transaction((cur) => { const d = decideDisplayNumber(cur, id, () => ++draw); n = d.number; return d.next === undefined ? undefined : d.next; });
  await db.ref().update({ [`orders/${id}/display_number`]: n });
}
const handoff = async (db, c, id) => { const total = PJ.foodParts(db.getAt(`ledger_alloc/${id}`)).total; await callables(db, c).recordCashHandoff({ ...asCentral, data: { driver_uid: DRIVER, order_ids: [id], received_cents: total, handoff_id: `ho_${id}_000001` } }); await EV.runDeriver({ db, clock: () => c.t }); };
const nightly = async (db, c, weekEnd) => { c.t = weekEnd + 3 * H; return RB.runNightly({ db, clock: () => c.t }, { slot: 'run' }); };
// s8b: false = the ONE old-bundle seam (PLAN-payouts-s8b r5 §4) — the OLD-* cells keep their S11 expectations on a REAL pre-S8b seal
const seal = (db, c, week, at, { s8b = true, payee = PAYEE } = {}) => { c.t = at; return SR.sealAttempt({ db, clock: () => c.t, s8b }, { payee, week }); };

// THE world: X. Pizza's brand (legacy record) with its owner (CLI bootstrap) + a manager WITH the payouts key + one WITHOUT; the payee
// map + record (S2); two evidenced cash orders on two days + one carried (no handoff); the nightly run; ONE committed seal of W.
async function world({ readFail = () => false, setup = null, brands = null, s8b = true, onRead = null, onWrite = null, onTx = null, atTx = null, pre = null, tolerant = false, lines = false } = {}) {
  const c = { t: T0 - 31 * DAY };
  const db = makeHonestDb({ dispatchers: { [CENTRAL]: true },
    brands: (brands && brands.brands) || { x_pizza: { name: 'X. Pizza', active: true, locations: { x_pizza: 'member' }, activation: { state: 'legacy', since: 1 } } },
    restaurants: (brands && brands.restaurants) || { x_pizza: { identity: { name: 'X. Pizza' } } } },
  { now: () => c.t, beforeRead: async (p) => { if (onRead) await onRead(p, db, c); if (readFail(p)) throw Object.assign(new Error('unavailable'), { code: 'unavailable' }); },
    beforeWrite: async (p, v) => { if (onWrite && onWrite(p, v)) throw Object.assign(new Error('killed'), { code: 'killed' }); },
    beforeTx: async (p) => { if (atTx) await atTx(p, db, c); if (onTx && onTx(p)) throw Object.assign(new Error('killed'), { code: 'killed' }); } });
  await MAPCORE.appendMap(db, { rid: 'x_pizza', payee: PAYEE, from: T0 - 30 * DAY }, OWNER, () => c.t);
  if (pre) await pre(db, c);   // S8b: extra REAL-writer state recorded a month early (a second payee's map entry)
  await MAPCORE.appendRev(db, PAYEE, { razon_social: 'Pizzas del Valle S. de R.L.', rtn: '08011999123456', address: 'Col. Palmira, Tegucigalpa', billing_email: 'pagos@xpizza.hn',
    bank: { bank_name: 'BAC', account_type: 'ahorro', account_number: ACCOUNT, holder: 'Pizzas del Valle' } }, OWNER);
  const cli = { kind: 'cli', operator: 'op' }; const deps = { db, now: () => c.t };
  assert.deepStrictEqual(await R.mutateRoster(deps, 'x_pizza', cli, { type: 'bootstrap_owner', uid: 'ownerX1', profile: { name: 'Dueña', email: 'd@x.hn' } }), { ok: true, outcome: 'applied' });
  const owner = { kind: 'owner', uid: 'ownerX1' };
  await R.mutateRoster(deps, 'x_pizza', owner, { type: 'grant_manager', uid: 'mgrPay1', rids: ['x_pizza'] });
  await R.mutateRoster(deps, 'x_pizza', owner, { type: 'update_manager', uid: 'mgrPay1', rids: ['x_pizza'], can_edit_menu: false, can_read_payouts: true });   // C1's writer
  await R.mutateRoster(deps, 'x_pizza', owner, { type: 'grant_manager', uid: 'mgrNo01', rids: ['x_pizza'] });
  c.t = T0;
  if (setup) await setup(db, c, deps);   // #599 fold: extra REAL-writer state before the week's orders
  db.setAt('ledger_settings/commission', RATE(1000));
  db.setAt(`${SR.ROOT}/live_from/${PAYEE}`, DL.weekBounds(W).start);
  await cashOrder(db, c, 'C1', { at: T0, lines });
  await cashOrder(db, c, 'C2', { at: T0 + DAY });
  await cashOrder(db, c, 'C3', { at: T0 + DAY, handoff: false });
  await nightly(db, c, END);
  const s = await seal(db, c, W, END + 5 * H, { s8b });
  // tolerant: the cell asserts the seal's outcome itself, under its own marker (#621-8: a mutant dies at the cell's assertion, not here)
  if (!tolerant) assert.strictEqual(s.outcome, 'committed', 'premise: W committed by the REAL seal');
  return { c, db, obligation: s.obligation_cents, sealed: s };
}
const TOKENS = { ownerX1: { uid: 'ownerX1' }, mgrPay1: { uid: 'mgrPay1' }, mgrNo01: { uid: 'mgrNo01' }, mgrLate: { uid: 'mgrLate' }, stranger: { uid: 'strang01' }, customer: { uid: 'cust0001', customer: true } };
const verifyIdToken = async (t) => { if (!TOKENS[t]) throw new Error('bad'); return TOKENS[t]; };
const req = (who, query = {}) => ({ method: 'GET', query, get: (h) => (h.toLowerCase() === 'authorization' && who ? `Bearer ${who}` : undefined) });
const call = (db, c, core, who, query) => PC[core]({ db, verifyIdToken, now: () => c.t, log: { error() {}, warn() {}, log() {} } }, req(who, query));
const foodOf = (db, id) => PJ.foodParts(db.getAt(`ledger_alloc/${id}`)).food;
const noLeak = (body, label) => { const s = JSON.stringify(body); for (const p of PII) assert.ok(!s.includes(p), `${label}: «${p}» leaked`); };

// ── PAYOUTS S8b — the fiscal issue worker helpers (moved with the world) ──
// The enabled path (`rendererV: 'v1'`, the issuer's real RENDERER_RE) is what S8c switches on; it runs here through the REAL issuer and an
// ACTIVE CAI version made by the owner's REAL activation core (tools/sherpa-cai-core.activate). Production passes RENDERER_V = null.
const FW = require('../payouts/fiscal-worker');
const ISS = require('../fiscal/sherpa-issuer');
const CAI = require('../tools/sherpa-cai-core');
const { RENDERER_V } = require('../fiscal/render/version');
const SAR = (o = {}) => ({ cai: 'A1B2C3-D4E5F6-A1B2C3-D4E5F6-A1B2C3-D4', prefix: '000-001-01', range_start: 1, range_end: 500, fecha_limite: '2027-06-30',
  issuer: { razon_social: 'Sherpa Test S. de R.L.', rtn: '08019999999999', address: 'Tegucigalpa' }, ...o });   // shape-valid test SAR data
const SAR_NC = (o = {}) => SAR({ prefix: '000-001-03', ...o });
// the SDK's .info/connected (the issuer never STARTS a transaction offline): connected, as sherpa-issuer.test's world
const online = (db) => { const ref = db.ref.bind(db); db.ref = (p) => (p === '.info/connected' ? { on: (ev, cb) => { cb({ val: () => true }); return cb; }, off: () => {} } : ref(p)); return db; };
const activateCai = (db, c, docType, cv, version) => CAI.activate(db, { docType, cv, version }, OWNER, () => c.t);
// ONE scheduled worker: the same invocation renews its own lease pass after pass (WORKER-LEASE drives a foreign one explicitly)
const job = (db, c, o = {}) => FW.runFiscalJob({ db, clock: () => c.t, invocationId: 'inv-test', ...o });
const queueAll = (db) => db.getAt(FW.QUEUE) || {};
// the LIVE queue: a tombstone { done, inc, tried_at: −1 } is the worker's own fence record (#621-3), never a queued document
const queue = (db) => Object.fromEntries(Object.entries(queueAll(db)).filter(([, q]) => !(q && q.done === true)));
const bound = (db) => db.getAt(`${ISS.NODE}/bound`) || {};
const nextOf = (db, type, cv) => db.getAt(`${ISS.NODE}/types/${type}/versions/${cv}/next`);
const fiscalAlerts = (db) => Object.keys(db.getAt('dispatcher_alerts') || {}).filter((k) => k.startsWith('fiscal_issue_')).sort();
// the four-document real-writer sequence (#621 fold): factura W (C1, C2) → NC W+1 vs W (C1 CANCELLED from delivered — a dispatcher write the
// canonical rules permit for a cash order: test:payouts-fiscal-rules R1) → factura W+2 (D1, a new cash order) → NC W+3 vs W+2 (D1 cancelled).
// Every order is charged ONCE and every reduction is its WHOLE charge (a cancel is permanent: R2) — no rule is bypassed.
const cancel = async (db, c, id, wk) => { c.t = DL.weekBounds(wk).start + DAY; await db.ref(`orders/${id}`).update({ status: 'cancelled', cancelled_at: c.t }); };
// a HOSTED card order paid through the REAL hosted webhook, then (refundCard) refunded through the REAL voidOrRefund — the SAME real-writer
// sequence as ledger/seal-run.test.js hostedPaid / MAN-CHARGE-THEN-REVERSAL (S4's bac.test helper). Its frozen allocation rides the exclusive
// payment_attempts claim, never ledger_alloc. A refund in a later week is that week's NEGATIVE obligation (a reversal charging the restaurant).
const haOf = (id) => require('crypto').createHash('sha256').update(id).digest('hex').slice(0, 16);
const HKEY = '1234567890', HSECRET = '@s4ndb0x-abcd-1234-n1l4-p1x3l';
async function hostedPaid(db, c, id, at) {
  const { handleHostedCallback } = require('../pixelpay-hosted-webhook');
  const { buildMaterializeUpdates } = require('../materialize');
  const { paymentHash } = require('../pixelpay');
  const HA = haOf(id);
  placed(db, id, { method: 'online', at });
  const snap = db.getAt(`ledger_alloc/${id}`); db.setAt(`ledger_alloc/${id}`, null);
  const total = PJ.foodParts(snap).total;
  db.setAt(`orders/${id}/status`, 'pending_payment'); db.setAt(`orders/${id}/payment_status`, 'pending'); db.setAt(`orders/${id}/active_attempt_id`, HA);
  db.setAt(`payment_attempts/${HA}`, { order_id: id, ledger: snap, hosted_state: 'created', hosted_order_id: `${id}-${HA}`, hosted_checkout_url: 'https://pay/x' });
  c.t = at;
  await handleHostedCallback({ db, restaurant: { lat: 15.5, lng: -88.0, name: 'R', phone: '+50400000000' }, buildMaterializeUpdates, alert: () => {}, genToken: () => 'TOK', client: {}, voidOrRefund: async () => ({ voided: true }) },
    { order: `${id}-${HA}`, ref: 'R', status: 'paid', amount: total / 100, uuid: `P-${id}`, transaction_id: `T${id}`, payment_hash: paymentHash(`${id}-${HA}`, HKEY, HSECRET) }, c.t);
  await stamp(db, id, at); await delivered(db, id, at + H); c.t = at + 2 * H;
  return total;
}
async function refundCard(db, c, id, at) {
  const HA = db.getAt(`orders/${id}/active_attempt_id`); c.t = at;
  await require('../pixelpay-cancel').voidOrRefund({ db, client: { voidTransaction: async () => ({ ok: true }) }, alert: () => {} },
    { orderId: id, attemptId: HA, pixelpayOrderId: `${id}-${HA}`, paymentUuid: `P-${id}`, reason: 'cancel', now: c.t });
}

// TEST DEBT (advisor ruling 12-05, S7 Option A): ledger/bac_imports has NO writer on this base (S4's BAC import writer is not built), so a
// week holding card money can only commit through this ONE seed. The record is built from seal-core's own day list and, BEFORE it is
// written, round-tripped through seal-core's own reader (SC.bacReady, the exact check seal-run.js uses): it must unlock every covered week
// and must NOT unlock the week after, so the seed can never be laxer than production. No client rule covers the path (S4's writer is a server
// write). payouts/s7-boundary.guard.test.js fails the day a non-test writer of ledger/bac_imports exists: switch these cells to it.
async function bacSeed(db, id, weeks, recordedAt) {
  const SCX = require('../ledger/seal-core');
  const days = {}; for (const wk of weeks) for (const d of SCX.daysOf(wk)) days[d] = true;
  const rec = { recorded_at: recordedAt, days_covered: days };
  const cut = recordedAt + 1;
  for (const wk of weeks) assert.strictEqual(SCX.bacReady({ [id]: rec }, wk, cut), true, `bacSeed: the reader accepts ${wk}`);
  assert.strictEqual(SCX.bacReady({ [id]: rec }, DL.nextWeek(weeks[weeks.length - 1]), cut), false, 'bacSeed: the reader is not laxer (an uncovered week stays not ready)');
  assert.strictEqual(SCX.bacReady({ [id]: rec }, weeks[0], recordedAt), false, 'bacSeed: the reader is not laxer (recorded_at must precede the cut)');
  await db.ref(`ledger/bac_imports/${id}`).set(rec);
}

async function multiweek(o = {}) {
  const w = await world(o); const { c, db } = w;
  const W1 = DL.nextWeek(W); const W2 = DL.nextWeek(W1); const W3 = DL.nextWeek(W2);
  const sealWeek = async (wk) => { const e = DL.weekBounds(wk).end; await nightly(db, c, e); assert.strictEqual((await seal(db, c, wk, e + 5 * H)).outcome, 'committed', `premise: ${wk}`); };
  await cancel(db, c, 'C1', W1); await sealWeek(W1);
  await cashOrder(db, c, 'D1', { at: DL.weekBounds(W2).start + DAY }); await sealWeek(W2);
  await cancel(db, c, 'D1', W3); if (o.extraW3) await o.extraW3(db, c, W3); await sealWeek(W3);
  return { ...w, W1, W2, W3 };
}

module.exports = { bacSeed, hostedPaid, refundCard, stored, T0, H, DAY, DRIVER, CENTRAL, OWNER, HttpsError, PAYEE, W, END, RATE, ACCOUNT, PII, placed, placedLinesOf, delivered, callables, asCentral, project, cashOrder, stamp, handoff, nightly, seal, world, TOKENS, verifyIdToken, req, call, foodOf, noLeak, FW, ISS, CAI, RENDERER_V, SAR, SAR_NC, online, activateCai, job, queueAll, queue, bound, nextOf, fiscalAlerts, cancel, multiweek };
