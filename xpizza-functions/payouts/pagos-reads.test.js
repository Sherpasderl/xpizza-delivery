'use strict';
// PAYOUTS S11 C2 (PLAN-payouts-s11 r1 §2 + r2 + r3; Codex #587 APPROVED) — the five Pagos reads (payouts/pagos-core.js), each `(deps, req) ⇒ { status, body }`
// in the portal core pattern (ID token in the Authorization header; authorize BEFORE any money read). MONEY comes ONLY from the committed
// bundle (S5's REAL seal: ledger/seal-run.sealAttempt after the REAL nightly run), VERIFIED (root digest recomputed over the stored form).
// Not frozen yet ⇒ explicit null: payment (S7), documents + factura_no (S8b), days / at / times / items / method (S8b's per-order freeze),
// charge (S10). Admission per (actor, payee, week) over rids(P, ≤W), cross-brand ⇒ refuse (r3 §1).
// Every input comes from a REAL writer — the order (createOrder's builder + its snapshot), the delivery (the driver completion batch), the
// cash handoff (S3's callable), the evidence (S3's deriver), the projection (S5's nightly rebuild), the bundle (S5's seal), the payee map +
// record (S2's appenders), the roster (roster.mutateRoster), the kitchen number (order-display-number.decideDisplayNumber, composed as the
// allocateDisplayNumberOnSale trigger composes it). The world helpers are seal-run.test.js's, verbatim.
// Run: node --test payouts/pagos-reads.test.js
const test = require('node:test');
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
const SC = require('../ledger/seal-core');
const DL = require('../driver-ledger/ledger-core');
const MAPCORE = require('../tools/payout-payee-core');
const R = require('../access/roster');
const { decideDisplayNumber } = require('../order-display-number');
const { hnDateISO } = require('../factura/build-record');
const { makeEvidenceCallables } = require('./evidence-callables');
const { assertDispatcherCaller } = require('../lib/driver-admin-ops');
const PC = require('./pagos-core');
const OPS = require('../ledger/ops');
const MAP = require('../ledger/payee-map');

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
function placed(db, id, { method = 'cash', at = T0, mode = 'app', rid = 'x_pizza' } = {}) {
  const ctx = P.storedCtx({ delivery_snapshot: { mode: 'delivery', policy_version: 1, km: 3.2, band: 1, promo: null }, delivery_cents: 4000, promo_discount_cents: 0, tip_cents: 1000 });
  const bd = DW.withDelivery({ ctx }, { total_cents: 30000, subtotal_cents: 26087, tax_cents: 3913 });
  const u = buildCreateOrderUpdates({ orderId: id, orderType: 'delivery', now: at, trackingToken: `tk${id}`, total: bd.total_cents / 100, lat: 14.07, lng: -87.19,
    fields: { customer_name: 'Ana', customer_phone: '50499990000', items_text: '2x Margherita', notes: '', payment_method: method, address_detected: 'Col. Palmira', address_details: 'casa azul', address_area: 'Palmira' },
    hubSnap: { hub_lat: 1, hub_lng: 2, restaurant_name: 'R', restaurant_phone: '1' }, restaurantId: rid, priceBreakdown: bd, facturaPriced: { items: null }, cashTenderedCents: method === 'cash' ? 50000 : null });
  const rec = u[`orders/${id}`];
  u[LA.allocPath(id)] = stored(LA.snapshotOf(rec, LA.modeOf(mode === 'direct' ? { body: {}, clientHdr: {} } : { body: { entry_mode: 'app' }, clientHdr: { app: 'capp', deployment: 'orders-app' } })));
  for (const [p, v] of Object.entries(u)) if (p.startsWith('orders/') || p.startsWith('ledger_alloc/')) db.setAt(p, stored(v));
  return rec;
}
async function deliver(db, id, at) {
  const DC = await import('../../xpizza-driver/driver-complete.js');
  const u = DC.buildCompleteTaskUpdates({ driverId: DRIVER, taskId: `${id}_delivery`, task: { type: DC.TASK_TYPE.DELIVERY, status: 'accepted', order_id: id }, allTasks: {}, now: at });
  for (const [p, v] of Object.entries(u)) if (p.startsWith(`orders/${id}/`)) db.setAt(p, v);
}
const callables = (db, c) => makeEvidenceCallables({ getDatabase: () => db, getAuth: () => ({ getUser: async () => ({ disabled: false }) }), HttpsError, assertDispatcherCaller, clock: () => c.t });
const asCentral = { auth: { uid: CENTRAL, token: {} } };
const project = async (db, c, id, bp = 1000) => { await RB.rebuildOrder(db, id, { settings: RATE(bp), now: c.t }); return db.getAt(`ledger/orders/${id}`); };
async function cashOrder(db, c, id, { at = T0, handoff = true, rid = 'x_pizza' } = {}) {
  placed(db, id, { at, rid }); await stamp(db, id, at, rid); await deliver(db, id, at + H); c.t = at + 2 * H;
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
const seal = (db, c, week, at) => { c.t = at; return SR.sealAttempt({ db, clock: () => c.t }, { payee: PAYEE, week }); };

// THE world: X. Pizza's brand (legacy record) with its owner (CLI bootstrap) + a manager WITH the payouts key + one WITHOUT; the payee
// map + record (S2); two evidenced cash orders on two days + one carried (no handoff); the nightly run; ONE committed seal of W.
async function world({ readFail = () => false, setup = null, brands = null } = {}) {
  const c = { t: T0 - 31 * DAY };
  const db = makeHonestDb({ dispatchers: { [CENTRAL]: true },
    brands: (brands && brands.brands) || { x_pizza: { name: 'X. Pizza', active: true, locations: { x_pizza: 'member' }, activation: { state: 'legacy', since: 1 } } },
    restaurants: (brands && brands.restaurants) || { x_pizza: { identity: { name: 'X. Pizza' } } } },
  { now: () => c.t, beforeRead: async (p) => { if (readFail(p)) throw Object.assign(new Error('unavailable'), { code: 'unavailable' }); } });
  await MAPCORE.appendMap(db, { rid: 'x_pizza', payee: PAYEE, from: T0 - 30 * DAY }, OWNER, () => c.t);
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
  await cashOrder(db, c, 'C1', { at: T0 });
  await cashOrder(db, c, 'C2', { at: T0 + DAY });
  await cashOrder(db, c, 'C3', { at: T0 + DAY, handoff: false });
  await nightly(db, c, END);
  const s = await seal(db, c, W, END + 5 * H);
  assert.strictEqual(s.outcome, 'committed', 'premise: W committed by the REAL seal');
  return { c, db, obligation: s.obligation_cents };
}
const TOKENS = { ownerX1: { uid: 'ownerX1' }, mgrPay1: { uid: 'mgrPay1' }, mgrNo01: { uid: 'mgrNo01' }, mgrLate: { uid: 'mgrLate' }, stranger: { uid: 'strang01' }, customer: { uid: 'cust0001', customer: true } };
const verifyIdToken = async (t) => { if (!TOKENS[t]) throw new Error('bad'); return TOKENS[t]; };
const req = (who, query = {}) => ({ method: 'GET', query, get: (h) => (h.toLowerCase() === 'authorization' && who ? `Bearer ${who}` : undefined) });
const call = (db, c, core, who, query) => PC[core]({ db, verifyIdToken, now: () => c.t, log: { error() {}, warn() {}, log() {} } }, req(who, query));
const foodOf = (db, id) => PJ.foodParts(db.getAt(`ledger_alloc/${id}`)).food;
const noLeak = (body, label) => { const s = JSON.stringify(body); for (const p of PII) assert.ok(!s.includes(p), `${label}: «${p}» leaked`); };

let shared = null;
const W0 = async () => (shared || (shared = await world()));

// ── pagosAccess ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

// the cross-brand world needs tb_centro mapped BEFORE W's orders: built from scratch (the shared world maps only x_pizza)
async function worldCross() {
  const c = { t: T0 - 31 * DAY };
  const db = makeHonestDb({ dispatchers: { [CENTRAL]: true },
    brands: { x_pizza: { name: 'X. Pizza', active: true, locations: { x_pizza: 'member' }, activation: { state: 'legacy', since: 1 } },
              tb: { name: 'TB', active: true, locations: { tb_centro: 'member' }, activation: { state: 'on', since: 1 } } },
    restaurants: { x_pizza: { identity: { name: 'X. Pizza' } }, tb_centro: { identity: { brand_id: 'tb', name: 'TB Centro' } } } }, { now: () => c.t });
  await MAPCORE.appendMap(db, { rid: 'x_pizza', payee: PAYEE, from: T0 - 30 * DAY }, OWNER, () => c.t);
  await MAPCORE.appendMap(db, { rid: 'tb_centro', payee: PAYEE, from: T0 - 30 * DAY }, OWNER, () => c.t);
  const cli = { kind: 'cli', operator: 'op' }; const deps = { db, now: () => c.t };
  for (const b of ['x_pizza', 'tb']) await R.mutateRoster(deps, b, cli, { type: 'bootstrap_owner', uid: 'ownerX1', profile: { name: 'Dueña', email: 'd@x.hn' } });
  await R.mutateRoster(deps, 'x_pizza', { kind: 'owner', uid: 'ownerX1' }, { type: 'grant_manager', uid: 'mgrPay1', rids: ['x_pizza'] });
  await R.mutateRoster(deps, 'x_pizza', { kind: 'owner', uid: 'ownerX1' }, { type: 'update_manager', uid: 'mgrPay1', rids: ['x_pizza'], can_edit_menu: false, can_read_payouts: true });
  c.t = T0;
  db.setAt('ledger_settings/commission', RATE(1000));
  db.setAt(`${SR.ROOT}/live_from/${PAYEE}`, DL.weekBounds(W).start);
  await cashOrder(db, c, 'X1', { at: T0 });
  await cashOrder(db, c, 'T1', { at: T0 + DAY, rid: 'tb_centro', handoff: false });
  const W1 = DL.nextWeek(W); const W2 = DL.nextWeek(W1);
  await nightly(db, c, END); assert.strictEqual((await seal(db, c, W, END + 5 * H)).outcome, 'committed');
  // tb_centro moves to payee Q, effective inside W+1 (written now, ≥ 1 h ahead: S2's never-retro rule)
  c.t = END + 6 * H; await MAPCORE.appendMap(db, { rid: 'tb_centro', payee: 'p_other', from: END + 8 * H }, OWNER, () => c.t);
  const E1 = DL.weekBounds(W1).end; const E2 = DL.weekBounds(W2).end;
  await nightly(db, c, E1); assert.strictEqual((await seal(db, c, W1, E1 + 5 * H)).outcome, 'committed');
  c.t = DL.weekBounds(W2).start + DAY; await handoff(db, c, 'T1'); await project(db, c, 'T1');
  await nightly(db, c, E2); assert.strictEqual((await seal(db, c, W2, E2 + 5 * H)).outcome, 'committed');
  const node = db.getAt(`${SR.ROOT}/payees/${PAYEE}`);
  const b2 = db.getAt(`${SR.ROOT}/bundle/${PAYEE}/${W2}/${node.chain[W2].build_id}`);
  assert.ok(Object.values(b2.applications || {}).some((a) => a.order_id === 'T1' && a.rid === 'tb_centro'), 'premise: T1 (tb_centro, moved away) is stated in P\'s W+2');
  return { c, db, W1, W2 };
}

// ── pagosAccess ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('PA-OWNER: the brand owner sees the payee with its razón social, brand name and role owner', async () => {
  const { c, db } = await W0();
  const r = await call(db, c, 'pagosAccessCore', 'ownerX1');
  assert.deepStrictEqual(r, { status: 200, body: { payees: [{ payee_id: PAYEE, razon_social: 'Pizzas del Valle S. de R.L.', brand_name: 'X. Pizza', role: 'owner' }] } });   // kills_with: pay11-pa-owner
  assert.ok(JSON.stringify(r.body).length < 1024, '< 1 KB, no money');
});

test('PA-MANAGER: a manager WITH payouts.read is admitted as manager; WITHOUT it ⇒ 403 no_access (with the razón social for frame 6)', async () => {
  const { c, db } = await W0();
  const yes = await call(db, c, 'pagosAccessCore', 'mgrPay1');
  assert.strictEqual(yes.status, 200, 'the manager WITH the key is admitted');
  assert.deepStrictEqual(yes.body.payees.map((p) => [p.payee_id, p.role]), [[PAYEE, 'manager']]);
  const no = await call(db, c, 'pagosAccessCore', 'mgrNo01');
  assert.deepStrictEqual([no.status, no.body], [403, { error: 'no_access', razon_social: 'Pizzas del Valle S. de R.L.' }]);   // kills_with: pay11-pa-nokey
});

test('PA-REFUSE: no bearer ⇒ 401; a customer token ⇒ 403; a stranger ⇒ 403 no_access; a POST ⇒ 405', async () => {
  const { c, db } = await W0();
  assert.strictEqual((await call(db, c, 'pagosAccessCore', null)).status, 401);
  assert.strictEqual((await call(db, c, 'pagosAccessCore', 'customer')).status, 403);
  assert.deepStrictEqual(await call(db, c, 'pagosAccessCore', 'stranger'), { status: 403, body: { error: 'no_access', razon_social: null } });
  assert.strictEqual((await PC.pagosAccessCore({ db, verifyIdToken, now: () => c.t }, { ...req('ownerX1'), method: 'POST' })).status, 405);
});

test('PA-503: an authorization READ that fails is 503, never a lower role or an empty list', async () => {
  const { c, db } = await world({ readFail: (p) => p.startsWith('brand_members/x_pizza/owners') });
  assert.deepStrictEqual(await call(db, c, 'pagosAccessCore', 'ownerX1'), { status: 503, body: { error: 'unavailable' } });   // kills_with: pay11-pa-503
});

test('PA-REVOKE-ALL: revoking every branch of the manager removes Pagos on the NEXT read (nothing cached)', async () => {
  const { c, db } = await world();
  assert.strictEqual((await call(db, c, 'getStatementCore', 'mgrPay1', { payee_id: PAYEE, week_id: W })).status, 200);
  assert.deepStrictEqual(await R.mutateRoster({ db, now: () => c.t }, 'x_pizza', { kind: 'owner', uid: 'ownerX1' }, { type: 'revoke_manager', uid: 'mgrPay1' }), { ok: true, outcome: 'applied' });
  for (const [core, qy] of [['pagosAccessCore', {}], ['getPagosCore', { payee_id: PAYEE }], ['getStatementCore', { payee_id: PAYEE, week_id: W }]]) {
    assert.strictEqual((await call(db, c, core, 'mgrPay1', qy)).status, 403, core);   // kills_with: pay11-pa-revoke
  }
});

// ── admission, shared by every read ──────────────────────────────────────────────────────────────────────────────────────────
test('ADMIT: every money read refuses a caller without payouts.read on that payee (403 no_access)', async () => {
  const { c, db } = await W0();
  for (const [core, qy] of [['getPagosCore', { payee_id: PAYEE }], ['getStatementCore', { payee_id: PAYEE, week_id: W }],
    ['getStatementOrdersCore', { payee_id: PAYEE, week_id: W, rid: 'x_pizza' }], ['getPagosOrderCore', { payee_id: PAYEE, week_id: W, order_ref: 'C1' }]]) {
    for (const who of ['mgrNo01', 'stranger']) assert.deepStrictEqual(await call(db, c, core, who, qy), { status: 403, body: { error: 'no_access' } }, `${core} ${who}`);   // kills_with: pay11-admit
    assert.strictEqual((await call(db, c, core, 'ownerX1', { ...qy, payee_id: 'p_other' })).status, 403, `${core}: another payee`);
    assert.strictEqual((await call(db, c, core, 'ownerX1', { ...qy, payee_id: 'NOT A PAYEE' })).status, 400, `${core}: a bad payee id`);
  }
});

test('PA-CROSS-BRAND (r3 §1, Codex #586-1): a branch MOVED AWAY before W still puts money in P\'s W ⇒ the x_pizza-only manager is refused (every week of P); the owner of BOTH brands reads it, the moved branch\'s rid shown', async () => {
  const { c, db, W2 } = await worldCross();
  const mgr = await call(db, c, 'getStatementCore', 'mgrPay1', { payee_id: PAYEE, week_id: W2 });
  assert.deepStrictEqual(mgr, { status: 403, body: { error: 'no_access' } });   // kills_with: pay11-cross
  assert.deepStrictEqual((await call(db, c, 'getPagosCore', 'mgrPay1', { payee_id: PAYEE })).status, 403, 'the payee is not listable for an x_pizza-only reader');
  const own = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W2 });
  assert.strictEqual(own.status, 200);
  assert.deepStrictEqual(own.body.branches.map((b) => b.rid), ['tb_centro'], 'W+2 states only the moved branch\'s order');
  assert.deepStrictEqual((await call(db, c, 'getPagosCore', 'ownerX1', { payee_id: PAYEE })).body.weeks.map((x) => x.week_id), [W2, DL.nextWeek(W), W]);
});

test('PA-HISTORY (Codex #585 P2-4): a branch that moved to another payee keeps its owner\'s access to the weeks it belonged to P; pagosAccess lists P from history', async () => {
  const { c, db, W1 } = await worldCross();
  // x_pizza ALSO leaves P now: nothing maps to P any more — the history stays readable
  c.t += H; await MAPCORE.appendMap(db, { rid: 'x_pizza', payee: 'p_other', from: c.t + 2 * H }, OWNER, () => c.t); c.t += 3 * H;
  const acc = await call(db, c, 'pagosAccessCore', 'ownerX1');
  assert.strictEqual(acc.status, 200, 'the owner keeps Pagos after every branch left P');
  assert.deepStrictEqual(acc.body.payees.map((p) => p.payee_id).sort(), ['p_other', PAYEE].sort());   // kills_with: pay11-history
  assert.strictEqual((await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W })).status, 200);
  assert.strictEqual((await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W1 })).status, 200);
});

test('PA-JOINED (r2 §A, per-week admission): a branch of ANOTHER brand joins P after W ⇒ the x_pizza-only manager is refused NOW but keeps P listed for W, the week it alone made up', async () => {
  const { c, db } = await world();
  db.setAt('brands/tb', { name: 'TB', active: true, locations: { tb_centro: 'member' }, activation: { state: 'on', since: 1 } });   // the seed shape worldCross uses
  db.setAt('restaurants/tb_centro', { identity: { brand_id: 'tb', name: 'TB Centro' } });
  await MAPCORE.appendMap(db, { rid: 'tb_centro', payee: PAYEE, from: c.t + 2 * H }, OWNER, () => c.t); c.t += 3 * H;
  assert.strictEqual((await call(db, c, 'getStatementCore', 'mgrPay1', { payee_id: PAYEE, week_id: DL.nextWeek(W) })).status, 403, 'premise: the joined week is cross-brand for this manager');
  const acc = await call(db, c, 'pagosAccessCore', 'mgrPay1');
  assert.deepStrictEqual(acc.status === 200 && acc.body.payees.map((p) => [p.payee_id, p.role]), [[PAYEE, 'manager']], 'P stays listed from its history');   // kills_with: pay11-joined
  assert.deepStrictEqual((await call(db, c, 'getPagosCore', 'mgrPay1', { payee_id: PAYEE })).body.weeks.map((x) => x.week_id), [W]);
  assert.strictEqual((await call(db, c, 'getStatementCore', 'mgrPay1', { payee_id: PAYEE, week_id: W })).status, 200);
});

test('PA-JOINED-COMMITTED (Codex #599 fold, mutant pay11-46): weeks KEEP sealing after a branch of ANOTHER brand joins P ⇒ the x_pizza-only manager still has P listed with W only; the committed cross-brand W+1 is never served', async () => {
  const { c, db } = await world();
  db.setAt('brands/tb', { name: 'TB', active: true, locations: { tb_centro: 'member' }, activation: { state: 'on', since: 1 } });   // the seed shape worldCross uses
  db.setAt('restaurants/tb_centro', { identity: { brand_id: 'tb', name: 'TB Centro' } });
  await MAPCORE.appendMap(db, { rid: 'tb_centro', payee: PAYEE, from: c.t + 2 * H }, OWNER, () => c.t); c.t += 3 * H;
  const W1 = DL.nextWeek(W); const E1 = DL.weekBounds(W1).end;
  await cashOrder(db, c, 'X2', { at: DL.weekBounds(W1).start + DAY });
  await nightly(db, c, E1); assert.strictEqual((await seal(db, c, W1, E1 + 5 * H)).outcome, 'committed', 'premise: W+1 (the cross-brand epoch) is committed');
  assert.strictEqual((await call(db, c, 'getStatementCore', 'mgrPay1', { payee_id: PAYEE, week_id: W1 })).status, 403, 'premise: W+1 is cross-brand for this manager');
  const acc = await call(db, c, 'pagosAccessCore', 'mgrPay1');
  assert.deepStrictEqual(acc.status === 200 && acc.body.payees.map((p) => [p.payee_id, p.role]), [[PAYEE, 'manager']], 'P stays listed from its admitted history');   // kills_with: pay11-46
  const pg = await call(db, c, 'getPagosCore', 'mgrPay1', { payee_id: PAYEE });
  assert.deepStrictEqual(pg.status === 200 && pg.body.weeks.map((x) => x.week_id), [W], 'only the admitted week is listed, never the committed cross-brand W+1');
  assert.strictEqual((await call(db, c, 'getStatementCore', 'mgrPay1', { payee_id: PAYEE, week_id: W })).status, 200);
});

test('PA-JOINED-AT-END (Codex #599 P1): a same-brand branch whose map entry starts EXACTLY at W.end (next Monday 00:00) is not in W ⇒ its manager gets 403 on every money read of W', async () => {
  // a two-branch brand is an ACTIVATED brand (a legacy brand has exactly one member): both identities carry brand_id, as worldCross's TB
  const brands = { brands: { x_pizza: { name: 'X. Pizza', active: true, locations: { x_pizza: 'member', x_pizza_2: 'member' }, activation: { state: 'on', since: 1 } } },
    restaurants: { x_pizza: { identity: { brand_id: 'x_pizza', name: 'X. Pizza' } }, x_pizza_2: { identity: { brand_id: 'x_pizza', name: 'X. Pizza Norte' } } } };
  const { c, db } = await world({ brands, setup: async (db2, c2, deps) => {
    await R.mutateRoster(deps, 'x_pizza', { kind: 'owner', uid: 'ownerX1' }, { type: 'grant_manager', uid: 'mgrLate', rids: ['x_pizza_2'] });
    await R.mutateRoster(deps, 'x_pizza', { kind: 'owner', uid: 'ownerX1' }, { type: 'update_manager', uid: 'mgrLate', rids: ['x_pizza_2'], can_edit_menu: false, can_read_payouts: true });
    await MAPCORE.appendMap(db2, { rid: 'x_pizza_2', payee: PAYEE, from: END }, OWNER, () => c2.t);   // starts at W.end itself
  } });
  for (const [core, qy] of [['getStatementCore', { payee_id: PAYEE, week_id: W }], ['getStatementOrdersCore', { payee_id: PAYEE, week_id: W, rid: 'x_pizza' }],
    ['getPagosOrderCore', { payee_id: PAYEE, week_id: W, order_ref: 'C1' }]]) {
    assert.deepStrictEqual(await call(db, c, core, 'mgrLate', qy), { status: 403, body: { error: 'no_access' } }, core);   // kills_with: pay11-joined-at-end
  }
  const gp = await call(db, c, 'getPagosCore', 'mgrLate', { payee_id: PAYEE });
  assert.ok(gp.status === 403 || (gp.status === 200 && gp.body.weeks.length === 0), 'W is never listed for the late branch\'s manager');
  assert.strictEqual((await call(db, c, 'getStatementCore', 'mgrPay1', { payee_id: PAYEE, week_id: W })).status, 200, 'the x_pizza manager still reads W');
});

// a read counter over the REAL model: `full` = a whole-node once(), `query` = an ordered/bounded query (Codex #599 P2)
function counted(db) {
  const log = [];
  const wrap = (r, p) => new Proxy(r, { get(t, k) {
    if (k === 'once' || k === 'get') return (...a) => { log.push({ kind: 'full', p }); return t[k](...a); };
    if (k === 'orderByChild' || k === 'orderByKey') return (...a) => { log.push({ kind: 'query', p, by: a[0] || 'key' }); return t[k](...a); };
    return typeof t[k] === 'function' ? t[k].bind(t) : t[k];
  } });
  return { db: new Proxy(db, { get(t, k) { return k === 'ref' ? (p = '') => wrap(t.ref(p), p) : (typeof t[k] === 'function' ? t[k].bind(t) : t[k]); } }), log };
}
test('READS-BOUNDED (Codex #599 P2): no endpoint reads the whole payee-map log or the whole chain; the read count does not grow with unrelated map history', async () => {
  const noise = async (db2, c2) => { for (let i = 0; i < 40; i++) await MAPCORE.appendMap(db2, { rid: `zz_${String(i).padStart(3, '0')}`, payee: 'p_noise', from: c2.t + 2 * H }, OWNER, () => c2.t); };
  const counts = [];
  for (const setup of [null, noise]) {
    const { c, db } = await world({ setup });
    const k = counted(db); const per = {};
    for (const [core, qy] of [['pagosAccessCore', {}], ['getPagosCore', { payee_id: PAYEE }], ['getStatementCore', { payee_id: PAYEE, week_id: W }],
      ['getStatementOrdersCore', { payee_id: PAYEE, week_id: W, rid: 'x_pizza' }], ['getPagosOrderCore', { payee_id: PAYEE, week_id: W, order_ref: 'C1' }]]) {
      const from = k.log.length;
      const r = await PC[core]({ db: k.db, verifyIdToken, now: () => c.t, log: { error() {}, warn() {}, log() {} } }, req('ownerX1', qy));
      assert.strictEqual(r.status, 200, core);
      const mine = k.log.slice(from); per[core] = mine.length;
      assert.ok(!mine.some((x) => x.kind === 'full' && x.p === MAP.NODE), `${core}: never the whole payee-map log`);   // kills_with: pay11-reads-bounded
      assert.ok(!mine.some((x) => x.kind === 'full' && (x.p === `${SR.ROOT}/payees/${PAYEE}` || x.p === `${SR.ROOT}/payees/${PAYEE}/chain`)), `${core}: never the whole chain`);
      assert.ok(mine.every((x) => x.kind !== 'query' || x.p !== MAP.NODE || x.by === 'payee' || x.by === 'rid'), `${core}: the log only by an indexed child`);
    }
    counts.push(per);
  }
  assert.deepStrictEqual(counts[1], counts[0], 'the reads do not grow with 40 unrelated map entries');
  for (const [core, n] of Object.entries(counts[0])) assert.ok(n <= 30, `${core}: ${n} reads ≤ 30`);
});

// ── the verified bundle (r3 §2) ───────────────────────────────────────────────────────────────────────────────────────────────
test('DIGEST-PERSISTED: a REAL sealed bundle, persisted through the honest RTDB model, re-hashes to its chain digest ⇒ served (200)', async () => {
  const { c, db } = await W0();
  const node = db.getAt(`${SR.ROOT}/payees/${PAYEE}`);
  const b = db.getAt(`${SR.ROOT}/bundle/${PAYEE}/${W}/${node.chain[W].build_id}`);
  assert.strictEqual(SC.rootDigestOf(b), node.chain[W].digest);   // kills_with: pay11-digest-persisted
  assert.strictEqual((await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W })).status, 200);
});

test('DIGEST-BODY / DIGEST-FIELD / DIGEST-REWRITTEN: a changed body with an untouched digest, a changed digest, or a changed body whose digest field was RE-COMPUTED to match (only the chain catches it) ⇒ 503 bundle_mismatch, nothing served', async () => {
  for (const kind of ['body', 'field', 'rewritten']) {
    const { c, db } = await world();
    const node = db.getAt(`${SR.ROOT}/payees/${PAYEE}`);
    const p = `${SR.ROOT}/bundle/${PAYEE}/${W}/${node.chain[W].build_id}`;
    if (kind !== 'field') db.setAt(`${p}/obligation_cents`, db.getAt(`${p}/obligation_cents`) + 100);
    if (kind === 'field') db.setAt(`${p}/digest`, 'f'.repeat(64));
    if (kind === 'rewritten') db.setAt(`${p}/digest`, SC.rootDigestOf(db.getAt(p)));
    const at = kind;
    for (const [core, qy] of [['getPagosCore', { payee_id: PAYEE }], ['getStatementCore', { payee_id: PAYEE, week_id: W }], ['getPagosOrderCore', { payee_id: PAYEE, week_id: W, order_ref: 'C1' }]]) {
      assert.deepStrictEqual(await call(db, c, core, 'ownerX1', qy), { status: 503, body: { error: 'bundle_mismatch' } }, `${core} ${at.split('/').pop()}`);   // kills_with: pay11-digest-tamper
    }
  }
});

test('DIGEST-STABLE: the stored form is idempotent and the build-time digest IS the recompute over its own stored copy', () => {
  const { stored } = require('../ledger/rtdb-stored');
  const b = SC.buildBundle({ payee: PAYEE, week: W, attemptRef: { attempt_id: 'a1', sealed_at: END }, inputs: {}, prior: null,
    plan: { branches: {}, totals: {}, review: {}, obligation_cents: 0, applications: {}, ckpt_after: {}, order_payee: {}, carried: {}, orders: { o1: { projection: { journals: {} } } }, alerts: [], pre_live: [] } });
  assert.deepStrictEqual(stored(stored(b)), stored(b));
  assert.strictEqual(SC.rootDigestOf(stored(b)), b.digest, 'nulls and empty containers never change the digest');   // kills_with: pay11-digest-stable
});

// ── getPagos ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('GP-WEEKS: the committed week, total = the verified obligation; the header bank MASKED; payment null (S7); no PII', async () => {
  const { c, db, obligation } = await W0();
  const r = await call(db, c, 'getPagosCore', 'ownerX1', { payee_id: PAYEE });
  assert.strictEqual(r.status, 200);
  const { start, end } = DL.weekBounds(W);
  assert.deepStrictEqual(r.body.weeks, [{ week_id: W, range_from: start, range_to: end, total_cents: obligation, orders: 2, carried_count: 1 }]);   // kills_with: pay11-gp-weeks
  assert.deepStrictEqual(r.body.header, { razon_social: 'Pizzas del Valle S. de R.L.', bank: { bank_name: 'BAC', account_type: 'ahorro', account_last4: '6789', holder: 'Pizzas del Valle' } });
  assert.deepStrictEqual([r.body.payment, r.body.next_before_week], [null, null]);
  noLeak(r.body, 'getPagos');   // kills_with: pay11-gp-mask
  assert.ok(!('state' in r.body.weeks[0]) && !('pay_date' in r.body.weeks[0]), 'no derived payment state before S7 (6b)');
});

test('GP-PAGE: limit ≤ 6; before_week pages backwards; a bad limit / week ⇒ 400', async () => {
  const { c, db } = await worldCross();
  const p1 = await call(db, c, 'getPagosCore', 'ownerX1', { payee_id: PAYEE, limit: '2' });
  assert.strictEqual(p1.status, 200);
  assert.deepStrictEqual(p1.body.weeks.map((x) => x.week_id), [DL.nextWeek(DL.nextWeek(W)), DL.nextWeek(W)]);
  const p2 = await call(db, c, 'getPagosCore', 'ownerX1', { payee_id: PAYEE, limit: '2', before_week: p1.body.next_before_week });
  assert.deepStrictEqual([p2.body.weeks.map((x) => x.week_id), p2.body.next_before_week], [[W], null]);   // kills_with: pay11-gp-page
  assert.strictEqual((await call(db, c, 'getPagosCore', 'ownerX1', { payee_id: PAYEE, limit: '7' })).status, 400);
  assert.strictEqual((await call(db, c, 'getPagosCore', 'ownerX1', { payee_id: PAYEE, before_week: 'W2026-13-99' })).status, 400);
});

// ── getStatement ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('ST-SUMMARY: the summary = the verified statement components; total = obligation; branches; carried with its CODE only; documents/payment null; no PII', async () => {
  const { c, db, obligation } = await W0();
  const r = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W });
  assert.strictEqual(r.status, 200);
  const food = foodOf(db, 'C1') + foodOf(db, 'C2');
  const k1 = PJ.commissionOf(foodOf(db, 'C1'), 1000); const k2 = PJ.commissionOf(foodOf(db, 'C2'), 1000);
  const s = r.body.summary;
  assert.deepStrictEqual([s.food_cents, s.orders, s.branches, s.commission_cents, s.isv_cents, s.total_cents, s.factura_no],
    [food, 2, 1, -(k1.commission + k2.commission), -(k1.isv + k2.isv), obligation, null]);   // kills_with: pay11-st-summary
  assert.strictEqual(s.food_cents + s.commission_cents + s.isv_cents + s.card_fee_cents + s.offer_credit_cents + s.adjustments_cents, s.total_cents, 'the components add up to the total');
  assert.deepStrictEqual(r.body.branches, [{ rid: 'x_pizza', name: 'X. Pizza', orders: 2, food_cents: food, total_cents: obligation }]);
  // the carry reason is the REAL seal's (C3 has S3's open cash item ⇒ evidence_held, with an internal detail that must NOT be sent)
  const sealed = db.getAt(`${SR.ROOT}/bundle/${PAYEE}/${W}/${db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W}/build_id`)}/carried/C3`);
  assert.deepStrictEqual([sealed.reason, typeof sealed.detail], ['evidence_held', 'string'], 'premise: the seal carried C3 with a reason AND an internal detail');
  assert.deepStrictEqual(r.body.carried, { count: 1, food_cents: null, to_week_id: DL.nextWeek(W), orders: [{ order_ref: 'C3', order_no: db.getAt('orders/C3/display_number'), reason: 'evidence_held' }], next_cursor: null });   // kills_with: pay11-st-carried
  assert.deepStrictEqual([r.body.adjustments, r.body.adjustments_next_cursor, r.body.documents, r.body.payment], [[], null, null, null]);
  assert.strictEqual(r.body.published_at, db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W}/committed_at`));
  noLeak(r.body, 'getStatement');
  assert.ok(JSON.stringify(r.body).length <= 10240, '≤ ~10 KB');
});

test('ST-PAGES (Codex #599 P3): adjustments and carried orders page over the IMMUTABLE verified bundle by offset cursor — no overlap, no loss; the summary counts stay whole', async () => {
  const adj = (n) => ({ payee_id: PAYEE, rid: 'x_pizza', recognized_at: T0 + n * H, lines: [{ account: 'restaurant_payable', dr: 100 * n }, { account: 'bank', cr: 100 * n }], source_ref: 'owner adjustment' });
  const { c, db } = await world({ setup: async (db2, c2) => {
    for (const n of [1, 2, 3]) await OPS.createOp(db2, 'adjustment', `A${n}`, adj(n));   // the store's REAL writer
    for (const id of ['C4', 'C5']) await cashOrder(db2, c2, id, { at: T0 + 2 * DAY, handoff: false });
    c2.t = T0;
  } });
  const full = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W });
  assert.strictEqual(full.status, 200);
  assert.deepStrictEqual([full.body.adjustments.length, full.body.adjustments_next_cursor, full.body.summary.adjustments_count], [3, null, 3], 'premise: 3 stated adjustments');
  assert.deepStrictEqual([full.body.carried.count, full.body.carried.orders.length, full.body.carried.next_cursor], [3, 3, null], 'premise: 3 carried');
  for (const [part, whole, lim] of [['carried', full.body.carried.orders, 1], ['adjustments', full.body.adjustments, 2]]) {
    const got = []; let cursor; let pages = 0;
    do {
      const r = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W, part, limit: String(lim), ...(cursor === undefined ? {} : { cursor }) });
      assert.strictEqual(r.status, 200, part);
      assert.ok(r.body.rows.length <= lim, `${part}: a page ≤ limit`);
      got.push(...r.body.rows); cursor = r.body.next_cursor; pages += 1;
    } while (cursor !== null && pages < 10);
    assert.deepStrictEqual(got, whole, `${part}: the pages are exactly the whole list, in order`);   // kills_with: pay11-st-pages
  }
  for (const bad of [{ part: 'orders' }, { part: 'carried', cursor: '-1' }, { part: 'carried', cursor: '4' }, { part: 'carried', limit: '51' }]) {
    assert.deepStrictEqual(await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W, ...bad }), { status: 400, body: { error: 'bad_query' } }, JSON.stringify(bad));
  }
});

test('ST-CAP (Codex #599 P3): 52 carried orders ⇒ getStatement serves the first 50 with a cursor, reads ≤ 50 labels, and the count stays 52', async () => {
  const { c, db } = await world({ setup: async (db2, c2) => {
    for (let i = 0; i < 51; i++) { const id = `K${String(i).padStart(2, '0')}`; placed(db2, id, { at: T0 + 3 * DAY }); await stamp(db2, id, T0 + 3 * DAY); await deliver(db2, id, T0 + 3 * DAY + H); }
    c2.t = T0;
  } });
  const k = counted(db);
  const r = await PC.getStatementCore({ db: k.db, verifyIdToken, now: () => c.t, log: { error() {}, warn() {}, log() {} } }, req('ownerX1', { payee_id: PAYEE, week_id: W }));
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual([r.body.carried.count, r.body.carried.orders.length, r.body.carried.next_cursor], [52, 50, '50']);   // kills_with: pay11-st-cap
  assert.ok(k.log.filter((x) => /^orders\/[^/]+\/display_number$/.test(x.p)).length <= 50, 'at most one page of label reads');
  const rest = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W, part: 'carried', cursor: '50' });
  assert.deepStrictEqual([rest.body.rows.length, rest.body.next_cursor], [2, null]);
});

test('ST-404: a week the chain has not committed ⇒ 404 (never an empty statement)', async () => {
  const { c, db } = await W0();
  assert.deepStrictEqual(await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: DL.nextWeek(W) }), { status: 404, body: { error: 'not_found' } });   // kills_with: pay11-st-404
});

// ── getStatementOrders ───────────────────────────────────────────────────────────────────────────────────────────────────────
test('SO-PAGES: rows page by cursor without overlap or loss; totals cover the WHOLE branch-week; days / at / method null until S8b\'s freeze', async () => {
  const { c, db } = await W0();
  const qy = { payee_id: PAYEE, week_id: W, rid: 'x_pizza', limit: '1' };
  const p1 = await call(db, c, 'getStatementOrdersCore', 'ownerX1', qy);
  assert.strictEqual(p1.status, 200);
  const p2 = await call(db, c, 'getStatementOrdersCore', 'ownerX1', { ...qy, cursor: p1.body.next_cursor });
  assert.strictEqual(p2.body.next_cursor, null);
  const rows = [...p1.body.rows, ...p2.body.rows];
  assert.deepStrictEqual(rows.map((x) => x.order_ref), ['C1', 'C2'], 'every stated order once, in order; the carried one is not a row');   // kills_with: pay11-so-pages
  for (const x of rows) assert.deepStrictEqual(x, { order_ref: x.order_ref, order_no: db.getAt(`orders/${x.order_ref}/display_number`), at: null, method: null, food_cents: foodOf(db, x.order_ref) });
  assert.deepStrictEqual([p1.body.total_orders, p1.body.total_food_cents, p1.body.days], [2, foodOf(db, 'C1') + foodOf(db, 'C2'), null]);
  noLeak(p1.body, 'getStatementOrders');
});

test('SO-BAD: limit > 50 ⇒ 400; a branch the statement does not carry ⇒ 404', async () => {
  const { c, db } = await W0();
  assert.strictEqual((await call(db, c, 'getStatementOrdersCore', 'ownerX1', { payee_id: PAYEE, week_id: W, rid: 'x_pizza', limit: '51' })).status, 400);
  assert.strictEqual((await call(db, c, 'getStatementOrdersCore', 'ownerX1', { payee_id: PAYEE, week_id: W, rid: 'la_musa' })).status, 404);
});

// ── getPagosOrder ────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('PO-ORDER: an order stated in THAT verified week ⇒ its number and stated food; items / method / times null (S8b); adjustments of that week only, charge null (S10)', async () => {
  const { c, db } = await W0();
  const r = await call(db, c, 'getPagosOrderCore', 'ownerX1', { payee_id: PAYEE, week_id: W, order_ref: 'C1' });
  assert.deepStrictEqual(r, { status: 200, body: { order_ref: 'C1', order_no: db.getAt('orders/C1/display_number'), items: null, food_cents: foodOf(db, 'C1'), method: null, times: null, adjustments: [] } });   // kills_with: pay11-po-order
  noLeak(r.body, 'getPagosOrder');
});

test('PO-WEEK: an order stated in another week is not this week\'s (404); the carried C3 and an unknown id ⇒ 404; a bad ref ⇒ 400', async () => {
  const { c, db, W2 } = await worldCross();
  assert.strictEqual((await call(db, c, 'getPagosOrderCore', 'ownerX1', { payee_id: PAYEE, week_id: W2, order_ref: 'T1' })).status, 200);
  for (const [wk, ref] of [[W, 'T1'], [W2, 'X1'], [W, 'NOPE1']]) {
    assert.deepStrictEqual(await call(db, c, 'getPagosOrderCore', 'ownerX1', { payee_id: PAYEE, week_id: wk, order_ref: ref }), { status: 404, body: { error: 'not_found' } }, `${wk} ${ref}`);   // kills_with: pay11-po-week
  }
  assert.strictEqual((await call(db, c, 'getPagosOrderCore', 'ownerX1', { payee_id: PAYEE, week_id: W, order_ref: 'bad/../x' })).status, 400);
});
