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
const RC = require('../test/_payouts-recreate');
const BV = require('../ledger/bundle-verify');
const PWX = require('../test/_payouts-world');   // the refund-split worlds (owner 12-08): hostedPaid / refundCard / bacSeed, the REAL writers
const { writeDeliveryAttribution } = require('../driver-attribution');   // the shared re-create transition (Codex #629)

// the shared payouts world (MOVED to test/_payouts-world.js for S7 — rule 4; the helpers are unchanged)
const { stored, T0, H, DAY, DRIVER, CENTRAL, OWNER, HttpsError, PAYEE, W, END, RATE, ACCOUNT, PII, placed, placedLinesOf, delivered, callables, asCentral, project, cashOrder, stamp, handoff, nightly, seal, world, TOKENS, verifyIdToken, req, call, foodOf, noLeak, FW, ISS, CAI, RENDERER_V, SAR, SAR_NC, online, activateCai, job, queueAll, queue, bound, nextOf, fiscalAlerts, cancel, multiweek } = require('../test/_payouts-world');

let shared = null;
const W0 = async () => (shared || (shared = await world()));

// ── pagosAccess ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

// LEGACY-DATA (owner 12-08 «a branch never changes company»: the writer now REFUSES a second payee for a rid): a moved branch, in the EXACT
// shape appendMap stores, at the log's next key — the readers must keep treating such a log fail-closed (cross-brand refusal, history)
const legacyMap = (db, e, t) => db.setAt(`${MAP.NODE}/${MAP.nextKey(db.getAt(MAP.NODE))}`, { ...e, recorded_at: t, actor: OWNER });

// the cross-brand world needs tb_centro mapped BEFORE W's orders: built from scratch (the shared world maps only x_pizza)
// LEGACY-DATA: its tb_centro move P → p_other is seeded (legacyMap), never written by the refusing writer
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
  await assert.rejects(MAPCORE.appendMap(db, { rid: 'tb_centro', payee: 'p_other', from: END + 8 * H }, OWNER, () => END + 6 * H), (e) => e.codes.join() === 'onboard_as_new_restaurant', 'premise: the writer refuses the move (owner 12-08), so it is LEGACY-DATA');
  c.t = END + 6 * H; legacyMap(db, { rid: 'tb_centro', payee: 'p_other', from: END + 8 * H }, c.t);   // LEGACY-DATA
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
  assert.deepStrictEqual(r, { status: 200, body: { payees: [{ payee_id: PAYEE, razon_social: 'Pizzas del Valle S. de R.L.', brand_name: 'X. Pizza', role: 'owner', brand_ids: ['x_pizza'] }] } });   // kills_with: pay11-pa-owner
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

// ── brand_ids (Codex #753 P2-2, portal U1): the brands the caller is admitted for under each payee — the admission's OWN brand set
// (listable → decide), no new read. Admission needs payouts.read on EVERY brand of the payee's rids, so a brand the caller does not hold never
// shows as a filtered entry: the whole payee is absent. A payee listed only from history carries that admitted span's brand set.
async function worldTwoBrands() {   // ONE payee holding two brands, both owned by ownerX1; mgrNo01 reads payouts on tb only (the real map + roster writers)
  const c = { t: T0 - 31 * DAY };
  const db = makeHonestDb({ dispatchers: { [CENTRAL]: true },
    brands: { x_pizza: { name: 'X. Pizza', active: true, locations: { x_pizza: 'member' }, activation: { state: 'legacy', since: 1 } },
              tb: { name: 'TB', active: true, locations: { tb_centro: 'member' }, activation: { state: 'on', since: 1 } } },
    restaurants: { x_pizza: { identity: { name: 'X. Pizza' } }, tb_centro: { identity: { brand_id: 'tb', name: 'TB Centro' } } } }, { now: () => c.t });
  await MAPCORE.appendMap(db, { rid: 'x_pizza', payee: PAYEE, from: T0 - 30 * DAY }, OWNER, () => c.t);
  await MAPCORE.appendMap(db, { rid: 'tb_centro', payee: PAYEE, from: T0 - 30 * DAY }, OWNER, () => c.t);
  const cli = { kind: 'cli', operator: 'op' }; const deps = { db, now: () => c.t };
  for (const b of ['x_pizza', 'tb']) await R.mutateRoster(deps, b, cli, { type: 'bootstrap_owner', uid: 'ownerX1', profile: { name: 'Dueña', email: 'd@x.hn' } });
  await R.mutateRoster(deps, 'tb', { kind: 'owner', uid: 'ownerX1' }, { type: 'grant_manager', uid: 'mgrNo01', rids: ['tb_centro'] });
  await R.mutateRoster(deps, 'tb', { kind: 'owner', uid: 'ownerX1' }, { type: 'update_manager', uid: 'mgrNo01', rids: ['tb_centro'], can_edit_menu: false, can_read_payouts: true });
  c.t = T0;
  return { c, db };
}

test('PA-BRAND-IDS-TWO: a payee whose branches span two brands the caller owns ⇒ brand_ids lists BOTH, sorted', async () => {
  const { c, db } = await worldTwoBrands();
  const r = await call(db, c, 'pagosAccessCore', 'ownerX1');
  assert.strictEqual(r.status, 200, 'premise: the owner of both brands is admitted');
  assert.deepStrictEqual(r.body.payees.map((p) => [p.payee_id, p.brand_ids]), [[PAYEE, ['tb', 'x_pizza']]], '🔴 PA-BRAND-IDS-TWO');   // kills_with: bids-first-only
});

test('PA-BRAND-IDS-ABSENT: a reader holding payouts on ONE of the payee\'s two brands never sees the other: the payee is absent (403 no_access), never a filtered brand list', async () => {
  const { c, db } = await worldTwoBrands();
  const r = await call(db, c, 'pagosAccessCore', 'mgrNo01');
  assert.deepStrictEqual([r.status, r.body.error, r.body.payees], [403, 'no_access', undefined], '🔴 PA-BRAND-IDS-ABSENT');
});

test('PA-BRAND-IDS-PER-PAYEE: two payees ⇒ each carries ITS OWN admitted brand set — P keeps the brand of a branch that moved away (its money is still in P, PA-CROSS-BRAND), Q only the moved branch\'s', async () => {
  const { c, db } = await worldCross();   // tb_centro moved P → p_other inside W+1: P's admission still spans BOTH brands, p_other's only tb
  const a1 = await call(db, c, 'pagosAccessCore', 'ownerX1');
  assert.strictEqual(a1.status, 200);
  const by1 = Object.fromEntries(a1.body.payees.map((p) => [p.payee_id, p.brand_ids]));
  assert.deepStrictEqual(by1, { [PAYEE]: ['tb', 'x_pizza'], p_other: ['tb'] }, '🔴 PA-BRAND-IDS-PER-PAYEE');   // kills_with: bids-union
});

test('PA-BRAND-IDS-HISTORY (Codex #756 P2): a payee listed ONLY from its admitted history (current admission refused) carries THAT span\'s brand set — W committed with x_pizza alone, tb_centro joined P later ⇒ the x_pizza-only manager sees brand_ids EXACTLY [x_pizza], never P\'s current set', async () => {
  const { c, db } = await world();
  db.setAt('brands/tb', { name: 'TB', active: true, locations: { tb_centro: 'member' }, activation: { state: 'on', since: 1 } });   // the PA-JOINED seed
  db.setAt('restaurants/tb_centro', { identity: { brand_id: 'tb', name: 'TB Centro' } });
  await MAPCORE.appendMap(db, { rid: 'tb_centro', payee: PAYEE, from: c.t + 2 * H }, OWNER, () => c.t); c.t += 3 * H;
  assert.strictEqual((await call(db, c, 'getStatementCore', 'mgrPay1', { payee_id: PAYEE, week_id: DL.nextWeek(W) })).status, 403, 'premise: the current admission is refused (cross-brand), so the history path answers');
  const acc = await call(db, c, 'pagosAccessCore', 'mgrPay1');
  assert.strictEqual(acc.status, 200);
  assert.deepStrictEqual(acc.body.payees.map((p) => [p.payee_id, p.brand_ids, p.brand_name]), [[PAYEE, ['x_pizza'], 'X. Pizza']], '🔴 PA-BRAND-IDS-HISTORY');   // kills_with: bids-current-set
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
  c.t += H; legacyMap(db, { rid: 'x_pizza', payee: 'p_other', from: c.t + 2 * H }, c.t); c.t += 3 * H;   // LEGACY-DATA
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
    plan: { branches: {}, totals: {}, review: {}, obligation_cents: 0, applications: {}, ckpt_after: {}, order_payee: {}, carried: {}, orders: { o1: { projection: { journals: {} } } }, alerts: [], pre_live: [] },
    fiscal: SC.planManifest({ plan: { applications: {} }, payee: PAYEE, week: W }) });   // S8b: the (empty) manifest is a required input
  assert.deepStrictEqual(stored(stored(b)), stored(b));
  assert.strictEqual(SC.rootDigestOf(stored(b)), b.digest, 'nulls and empty containers never change the digest');   // kills_with: pay11-digest-stable
});

// ── getPagos ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('GP-WEEKS: the committed week, total = the verified obligation; the header bank MASKED; each week\'s OWN payment (S7: open, its Friday); top-level payment null (Q3); no PII', async () => {
  const { c, db, obligation } = await W0();
  const r = await call(db, c, 'getPagosCore', 'ownerX1', { payee_id: PAYEE });
  assert.strictEqual(r.status, 200);
  const { start, end } = DL.weekBounds(W);
  assert.deepStrictEqual(r.body.weeks, [{ week_id: W, range_from: start, range_to: end, held: false, total_cents: obligation, orders: 2, carried_count: 1,
    payment: { state: 'open', obligation_cents: obligation, pay_on: require('./pay-calendar').payOn(W), paid_at: null } }]);   // kills_with: pay11-gp-weeks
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
// REFUND SPLIT (owner 12-08): the served invariants. (a) the «Resumen» lines sum to total_cents; (b) refunds + other_adjustments = the
// «Ajustes» header = the sum of EVERY adjustment row (all pages), refunds = the refund_charge rows
async function splitOk(db, c, wk, body, label) {
  const s = body.summary; const rows = [...body.adjustments]; let cur = body.adjustments_next_cursor;
  while (cur !== null) { const r = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: wk, part: 'adjustments', cursor: cur }); rows.push(...r.body.rows); cur = r.body.next_cursor; }
  const sum = (xs) => xs.reduce((a, x) => a + x.amount_cents, 0);
  assert.strictEqual(s.food_cents + s.commission_cents + s.isv_cents + s.card_fee_cents + s.offer_credit_cents + s.refunds_cents + s.other_adjustments_cents, s.total_cents, `🔴 RS-INV-A ${label}: the Resumen lines sum to the total`);
  assert.deepStrictEqual([s.refunds_cents + s.other_adjustments_cents, s.adjustments_cents, s.refunds_cents], [s.adjustments_cents, sum(rows), sum(rows.filter((x) => x.kind === 'refund_charge'))], `🔴 RS-INV-B ${label}: refunds + other = the header = the sum of the rows`);
}
// H1 paid by card through the REAL hosted webhook in W, delivered + attributed by the REAL writers, refunded by the REAL voidOrRefund — in
// W itself (sameWeek) or in W1 (a LATE refund), with a new cash sale X9 in W1 when mixed
async function rworld({ sameWeek = false, mixed = false } = {}) {
  const w = await world({ setup: async (db, c) => {
    await PWX.hostedPaid(db, c, 'H1', T0 + 2 * H); await writeDeliveryAttribution(db, 'H1', DRIVER);
    if (sameWeek) await PWX.refundCard(db, c, 'H1', T0 + 4 * H);
    await PWX.bacSeed(db, `bac_${W}`, [W], END + H);
  } });
  const { c, db } = w; const W1 = DL.nextWeek(W); const E1 = DL.weekBounds(W1).end;
  const hFood = PJ.foodParts(db.getAt(`payment_attempts/${db.getAt('orders/H1/active_attempt_id')}/ledger`)).food;
  if (!sameWeek) {
    if (mixed) await cashOrder(db, c, 'X9', { at: DL.weekBounds(W1).start + DAY });
    await PWX.refundCard(db, c, 'H1', DL.weekBounds(W1).start + DAY + 2 * H);
    await PWX.bacSeed(db, `bac_${W1}`, [W1], E1 + H);
    await nightly(db, c, E1); assert.strictEqual((await seal(db, c, W1, E1 + 5 * H)).outcome, 'committed', 'premise: W1 committed by the REAL seal');
  }
  const wk = sameWeek ? W : W1;
  const bundle = db.getAt(`${SR.ROOT}/bundle/${PAYEE}/${wk}/${db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${wk}/build_id`)}`);
  return { ...w, W1, wk, hFood, bundle };
}
// RS-UNCHANGED: the RS-REFUND-ONLY world's refund week as the REAL seal froze it BEFORE the read split (captured at 3c87d3e72)
const RS_PIN = { obligation: -26550, totals: { food: -30000, commission: 3000, isv: 450, delivery: -4000, tip: -1000 },
  branches: { x_pizza: { comp: { food: -30000, commission: 3000, isv: 450, delivery: -4000, tip: -1000 }, orders: 1 } }, factura: null, ncs: [{ commission_cents: 3000, isv_cents: 450, total_cents: 3450 }] };
const appOf = (b, order, family) => Object.values(b.applications).find((a) => a.order_id === order && a.family === family);

test('RS-REFUND-ONLY (owner 12-08): a week holding ONLY a late card refund ⇒ «0 pedidos», no negative sales, commission/ISV on sales only (0); the refund ONCE in refunds_cents (its Ajustes row), the commission/ISV reversal ONCE in other_adjustments; the refund-only order leaves the orders list, its detail still opens (food 0)', async () => {
  const { c, db, wk, hFood } = await rworld();
  const r = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: wk });
  assert.strictEqual(r.status, 200); const s = r.body.summary;
  const kinds = r.body.adjustments.map((a) => a.kind).sort();
  assert.deepStrictEqual(kinds, ['commission_reversal', 'refund_charge'], 'premise: the REAL refund books a reversal + a commission/ISV reversal');
  assert.deepStrictEqual([s.food_cents, s.orders, s.commission_cents, s.isv_cents], [0, 0, 0, 0], '🔴 RS-REFUND-ONLY: no sales lines');   // kills_with: rs-food, rs-comm
  assert.strictEqual(s.refunds_cents, -hFood, '🔴 RS-REFUND-ONLY: «Reembolsos a clientes» = the refunded food');
  const crev = r.body.adjustments.find((a) => a.kind === 'commission_reversal').amount_cents;
  assert.deepStrictEqual([s.other_adjustments_cents, s.adjustments_cents, s.adjustments_count, s.total_cents], [crev, -hFood + crev, 2, -hFood + crev], '🔴 RS-REFUND-ONLY: other = the reversal; header = all rows = the total');   // kills_with: rs-other
  await splitOk(db, c, wk, r.body, 'RS-REFUND-ONLY');
  assert.deepStrictEqual(r.body.branches.map((b) => [b.rid, b.orders, b.food_cents, b.total_cents]), [['x_pizza', 0, 0, s.total_cents]], '🔴 RS-REFUND-ONLY: the branch line (its total still nets everything)');
  const so = await call(db, c, 'getStatementOrdersCore', 'ownerX1', { payee_id: PAYEE, week_id: wk, rid: 'x_pizza' });
  assert.deepStrictEqual([so.status, so.body.total_orders, so.body.total_food_cents, so.body.rows, so.body.days], [200, 0, 0, [], null], '🔴 RS-REFUND-ONLY: the refund-only order is not a row');   // kills_with: rs-orders
  const po = await call(db, c, 'getPagosOrderCore', 'ownerX1', { payee_id: PAYEE, week_id: wk, order_ref: 'H1' });
  assert.deepStrictEqual([po.status, po.body.food_cents, po.body.adjustments.map((a) => a.kind).sort()], [200, 0, ['commission_reversal', 'refund_charge']], '🔴 RS-REFUND-ONLY: the detail opens with food 0, the refund in its adjustments');
});

test('RS-MIXED (owner 12-08): a week with a new cash sale X9 AND the late refund of H1 ⇒ the sales lines are X9 alone (food, 1 order, its commission/ISV); the refund in refunds_cents; the orders list is X9 only', async () => {
  const { c, db, wk, hFood, bundle } = await rworld({ mixed: true });
  const r = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: wk });
  assert.strictEqual(r.status, 200, '🔴 RS-MIXED: 200 — the split (sums AND row counts) holds'); const s = r.body.summary; const k9 = appOf(bundle, 'X9', 'commission').delta;   // kills_with: u2-count-all-split
  assert.deepStrictEqual([s.food_cents, s.orders, s.commission_cents, s.isv_cents, s.refunds_cents], [foodOf(db, 'X9'), 1, k9.commission, k9.isv, -hFood], '🔴 RS-MIXED: sales = X9 only; the refund apart');   // kills_with: rs-food, rs-comm
  await splitOk(db, c, wk, r.body, 'RS-MIXED');
  // U2 field 8 (advisor 12-08): «N movimientos» = the NON-refund rows; refund rows + other = adjustments_count (H1's late refund = its refund_charge + its commission_reversal)
  const kinds = r.body.adjustments.map((x) => x.kind);
  assert.deepStrictEqual([s.adjustments_count, kinds.filter((k) => k === 'refund_charge').length, s.other_adjustments_count, kinds.filter((k) => k !== 'refund_charge').length], [2, 1, 1, 1], '🔴 RS-MIXED: other_adjustments_count = the non-refund rows');   // kills_with: u2-count-all
  assert.deepStrictEqual(r.body.branches.map((b) => [b.orders, b.food_cents]), [[1, foodOf(db, 'X9')]], '🔴 RS-MIXED: the branch line');
  const so = await call(db, c, 'getStatementOrdersCore', 'ownerX1', { payee_id: PAYEE, week_id: wk, rid: 'x_pizza' });
  assert.deepStrictEqual([so.body.total_orders, so.body.total_food_cents, so.body.rows.map((x) => [x.order_ref, x.food_cents]), so.body.days.map((d) => [d.orders, d.food_cents])],
    [1, foodOf(db, 'X9'), [['X9', foodOf(db, 'X9')]], [[1, foodOf(db, 'X9')]]], '🔴 RS-MIXED: the orders list is the sale only');   // kills_with: rs-orders
});

test('RS-SAME-WEEK (owner 12-08): H1 sold AND refunded inside W ⇒ its sale counts in W\'s sales (food, orders, commission) and the refund shows ONCE, as refunds_cents — never a silent net 0', async () => {
  const { c, db, wk, hFood, bundle } = await rworld({ sameWeek: true });
  const r = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: wk });
  assert.strictEqual(r.status, 200); const s = r.body.summary;
  const kc = ['C1', 'C2', 'H1'].map((o) => appOf(bundle, o, 'commission').delta);
  assert.deepStrictEqual([s.food_cents, s.orders, s.commission_cents, s.isv_cents, s.refunds_cents],
    [foodOf(db, 'C1') + foodOf(db, 'C2') + hFood, 3, kc.reduce((a, k) => a + k.commission, 0), kc.reduce((a, k) => a + k.isv, 0), -hFood], '🔴 RS-SAME-WEEK: the sale in sales, the refund apart');   // kills_with: rs-food, rs-comm
  await splitOk(db, c, wk, r.body, 'RS-SAME-WEEK');
  const so = await call(db, c, 'getStatementOrdersCore', 'ownerX1', { payee_id: PAYEE, week_id: wk, rid: 'x_pizza' });
  assert.deepStrictEqual(so.body.rows.find((x) => x.order_ref === 'H1').food_cents, hFood, '🔴 RS-SAME-WEEK: H1\'s row is its sale');
});

test('RS-UNCHANGED (owner 12-08: read layer only): the refund week\'s bundle obligation, statement totals and fiscal documents are the SAME values as before the split (pinned at 3c87d3e72), and the served total is the obligation', async () => {
  const { c, db, wk, bundle } = await rworld();
  const docs = BV.documentsOf(bundle);
  const got = { obligation: bundle.obligation_cents, totals: bundle.statement.totals, branches: bundle.statement.branches, factura: docs && docs.factura ? docs.factura.totals : null, ncs: (docs ? docs.ncs : []).map((d) => d.totals) };
  assert.deepStrictEqual(got, RS_PIN, '🔴 RS-UNCHANGED: the money the seal froze');
  assert.strictEqual((await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: wk })).body.summary.total_cents, bundle.obligation_cents, '🔴 RS-UNCHANGED: total = obligation');
});

test('RS-SPLIT-GUARD (owner 12-08; advisor: a perturbation of REAL data): the RS-MIXED bundle with ONE base comp off by one cent — the bundle AND the chain digest re-signed, so only the split can catch it ⇒ splitOf says not ok and getStatement answers 503 bundle_mismatch, never a number that does not add up', async () => {
  const { c, db, wk, bundle } = await rworld({ mixed: true });
  const adjOf = (b) => Object.entries(b.applications).filter(([, a]) => !PC.BASE_FAMILIES.has(a.family)).map(([jid, a]) => ({ ...a, jid }));
  assert.strictEqual(PC.splitOf(bundle, adjOf(bundle)).ok, true, 'premise: the REAL bundle splits cleanly');
  const [jid] = Object.entries(bundle.applications).find(([, a]) => a.order_id === 'X9' && a.family === 'commission');
  const entryP = `${SR.ROOT}/payees/${PAYEE}/chain/${wk}`; const p = `${SR.ROOT}/bundle/${PAYEE}/${wk}/${db.getAt(entryP).build_id}`;
  db.setAt(`${p}/applications/${jid}/delta/isv`, db.getAt(`${p}/applications/${jid}/delta/isv`) + 1);   // the statement totals and obligation untouched
  db.setAt(`${p}/digest`, SC.rootDigestOf(db.getAt(p))); db.setAt(`${entryP}/digest`, db.getAt(`${p}/digest`));   // re-signed: the digest checks pass
  const bad = db.getAt(p);
  assert.strictEqual(PC.splitOf(bad, adjOf(bad)).ok, false, '🔴 RS-SPLIT-GUARD: splitOf refuses a base line off by one cent');
  assert.deepStrictEqual(await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: wk }), { status: 503, body: { error: 'bundle_mismatch' } }, '🔴 RS-SPLIT-GUARD: 503, never a number that does not add up');   // kills_with: rs-guard-off
});

test('ST-SUMMARY: the summary = the verified statement components; total = obligation; branches; carried with its CODE only; documents = the PENDING factura (S8b: no number until S8c); payment null; no PII', async () => {
  const { c, db, obligation } = await W0();
  const r = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W });
  assert.strictEqual(r.status, 200);
  const food = foodOf(db, 'C1') + foodOf(db, 'C2');
  const k1 = PJ.commissionOf(foodOf(db, 'C1'), 1000); const k2 = PJ.commissionOf(foodOf(db, 'C2'), 1000);
  const s = r.body.summary;
  assert.deepStrictEqual([s.food_cents, s.orders, s.branches, s.commission_cents, s.isv_cents, s.total_cents, s.factura_no],
    [food, 2, 1, -(k1.commission + k2.commission), -(k1.isv + k2.isv), obligation, null]);   // kills_with: pay11-st-summary
  await splitOk(db, c, W, r.body, 'ST-SUMMARY');
  assert.deepStrictEqual(r.body.branches, [{ rid: 'x_pizza', name: 'X. Pizza', orders: 2, food_cents: food, total_cents: obligation }]);
  // the carry reason is the REAL seal's (C3 has S3's open cash item ⇒ evidence_held, with an internal detail that must NOT be sent)
  const sealed = db.getAt(`${SR.ROOT}/bundle/${PAYEE}/${W}/${db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W}/build_id`)}/carried/C3`);
  assert.deepStrictEqual([sealed.reason, typeof sealed.detail], ['evidence_held', 'string'], 'premise: the seal carried C3 with a reason AND an internal detail');
  assert.deepStrictEqual(r.body.carried, { count: 1, food_cents: null, to_week_id: DL.nextWeek(W), orders: [{ order_ref: 'C3', order_no: db.getAt('orders/C3/display_number'), reason: 'evidence_held' }], next_cursor: null });   // kills_with: pay11-st-carried
  // S8b (r5 §7.1, additive): the week's commission is invoiced on ONE factura, PENDING (RENDERER_V null ⇒ never numbered); no NC
  const factura = { doc_ref: SC.docKeyOf('factura', PAYEE, W), doc_type: 'factura', status: 'pending', number: null, total_cents: k1.commission + k1.isv + k2.commission + k2.isv, issued_at: null, original: null, original_number: null };
  assert.deepStrictEqual([r.body.adjustments, r.body.adjustments_next_cursor, r.body.documents, r.body.payment], [[], null, { factura, ncs: [], ncs_next_cursor: null }, { opening_cents: 0, opening_week_id: null, movements_cents: obligation, sent: [], closing_cents: obligation }]);   // S7: the Conciliación card
  assert.strictEqual(r.body.published_at, db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W}/committed_at`));
  noLeak(r.body, 'getStatement');
  assert.ok(JSON.stringify(r.body).length <= 10240, '≤ ~10 KB');
});

test('OLD-ST-SUMMARY (S8b r5 §7.1: a PRE-S8b bundle keeps the S11 contract): the summary = the verified statement components; total = obligation; branches; carried with its CODE only; documents/payment null; no PII', async () => {
  const { c, db, obligation } = await world({ s8b: false });
  const r = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W });
  assert.strictEqual(r.status, 200);
  const food = foodOf(db, 'C1') + foodOf(db, 'C2');
  const k1 = PJ.commissionOf(foodOf(db, 'C1'), 1000); const k2 = PJ.commissionOf(foodOf(db, 'C2'), 1000);
  const s = r.body.summary;
  assert.deepStrictEqual([s.food_cents, s.orders, s.branches, s.commission_cents, s.isv_cents, s.total_cents, s.factura_no],
    [food, 2, 1, -(k1.commission + k2.commission), -(k1.isv + k2.isv), obligation, null]);   // kills_with: pay11-st-summary
  await splitOk(db, c, W, r.body, 'ST-SUMMARY');
  assert.deepStrictEqual(r.body.branches, [{ rid: 'x_pizza', name: 'X. Pizza', orders: 2, food_cents: food, total_cents: obligation }]);
  // the carry reason is the REAL seal's (C3 has S3's open cash item ⇒ evidence_held, with an internal detail that must NOT be sent)
  const sealed = db.getAt(`${SR.ROOT}/bundle/${PAYEE}/${W}/${db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W}/build_id`)}/carried/C3`);
  assert.deepStrictEqual([sealed.reason, typeof sealed.detail], ['evidence_held', 'string'], 'premise: the seal carried C3 with a reason AND an internal detail');
  assert.deepStrictEqual(r.body.carried, { count: 1, food_cents: null, to_week_id: DL.nextWeek(W), orders: [{ order_ref: 'C3', order_no: db.getAt('orders/C3/display_number'), reason: 'evidence_held' }], next_cursor: null });   // kills_with: pay11-st-carried
  assert.deepStrictEqual([r.body.adjustments, r.body.adjustments_next_cursor, r.body.documents, r.body.payment], [[], null, null, { opening_cents: 0, opening_week_id: null, movements_cents: obligation, sent: [], closing_cents: obligation }]);   // S7: the Conciliación card (pre-S8b bundles too)
  assert.strictEqual(r.body.published_at, db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W}/committed_at`));
  noLeak(r.body, 'getStatement');
  assert.ok(JSON.stringify(r.body).length <= 10240, '≤ ~10 KB');
});

test('U2-ROW-READS (field 5): plain adjustment rows (no charge) carry delivered_at null at ZERO extra reads — no order_timelines read for the statement, first page or pages', async () => {
  const adj = (n) => ({ payee_id: PAYEE, rid: 'x_pizza', recognized_at: T0 + n * H, lines: [{ account: 'restaurant_payable', dr: 100 * n }, { account: 'bank', cr: 100 * n }], source_ref: 'owner adjustment' });
  const reads = [];
  const { c, db } = await world({ onRead: async (p) => { reads.push(p); }, setup: async (db2) => { for (const n of [1, 2, 3]) await OPS.createOp(db2, 'adjustment', `A${n}`, adj(n)); } });
  reads.length = 0;
  const full = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W });
  const page = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W, part: 'adjustments', limit: '2' });
  assert.deepStrictEqual([full.status, full.body.adjustments.length, page.body.rows.length], [200, 3, 2], 'premise: 3 plain rows, paged');
  assert.ok([...full.body.adjustments, ...page.body.rows].every((x) => x.charge === null && x.delivered_at === null), '🔴 U2-ROW-READS: a plain row ⇒ delivered_at null (a fixed shape)');
  assert.deepStrictEqual(reads.filter((p) => p.startsWith('order_timelines')), [], '🔴 U2-ROW-READS: zero order_timelines reads');   // kills_with: u2-delivered-every-row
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
  await splitOk(db, c, W, full.body, 'ST-PAGES');   // payee-level adjustments: other_adjustments, never refunds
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
    for (let i = 0; i < 51; i++) { const id = `K${String(i).padStart(2, '0')}`; placed(db2, id, { at: T0 + 3 * DAY }); await stamp(db2, id, T0 + 3 * DAY); await delivered(db2, id, T0 + 3 * DAY + H); }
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
test('SO-PAGES: rows page by cursor without overlap or loss, newest frozen sale first; totals and day groups cover the WHOLE branch-week; at / method from the frozen sale (S8b)', async () => {
  const { c, db } = await W0();
  const qy = { payee_id: PAYEE, week_id: W, rid: 'x_pizza', limit: '1' };
  const p1 = await call(db, c, 'getStatementOrdersCore', 'ownerX1', qy);
  assert.strictEqual(p1.status, 200);
  const p2 = await call(db, c, 'getStatementOrdersCore', 'ownerX1', { ...qy, cursor: p1.body.next_cursor });
  assert.strictEqual(p2.body.next_cursor, null);
  const rows = [...p1.body.rows, ...p2.body.rows];
  // S8b (r5 §3, brief O-11; additive): newest frozen sale first — C2 (T0 + 1 day) before C1 (T0); the carried one is not a row
  assert.deepStrictEqual(rows.map((x) => x.order_ref), ['C2', 'C1'], '🔴 SO-PAGES: every stated order once, newest frozen sale first; the carried one is not a row');   // kills_with: pay11-so-pages
  const at = (id) => db.getAt(`ledger_alloc/${id}/created_at`);   // the REAL cash writer's snapshot time
  for (const x of rows) assert.deepStrictEqual(x, { order_ref: x.order_ref, order_no: db.getAt(`orders/${x.order_ref}/display_number`), at: at(x.order_ref), method: 'cash', food_cents: foodOf(db, x.order_ref) }, '🔴 SO-PAGES: at / method from the frozen sale');
  const day = (id) => new Date(at(id) - DL.HN_OFFSET_MS).toISOString().slice(0, 10);
  assert.notStrictEqual(day('C1'), day('C2'), 'premise: two HN days');
  assert.deepStrictEqual([p1.body.total_orders, p1.body.total_food_cents, p1.body.days], [2, foodOf(db, 'C1') + foodOf(db, 'C2'),
    [{ day: day('C2'), orders: 1, food_cents: foodOf(db, 'C2') }, { day: day('C1'), orders: 1, food_cents: foodOf(db, 'C1') }]], 'the day groups of the WHOLE branch-week, newest first (not the page)');
  noLeak(p1.body, 'getStatementOrders');
});

test('OLD-SO-PAGES (S8b r5 §7.1: a PRE-S8b bundle keeps the S11 contract; the cursor is an offset since S8b): rows page by cursor without overlap or loss; totals cover the WHOLE branch-week; days / at / method null until S8b\'s freeze', async () => {
  const { c, db } = await world({ s8b: false });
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
test('PO-ORDER: an order stated in THAT verified week ⇒ its number, stated food and FROZEN method (S8b); items null (S8b-L), times null (owner O-12); adjustments of that week only, charge null (S10)', async () => {
  const { c, db } = await W0();
  const r = await call(db, c, 'getPagosOrderCore', 'ownerX1', { payee_id: PAYEE, week_id: W, order_ref: 'C1' });
  assert.deepStrictEqual(r, { status: 200, body: { order_ref: 'C1', order_no: db.getAt('orders/C1/display_number'), items: null, food_cents: foodOf(db, 'C1'), method: 'cash', times: null, delivered_at: null, total_cents: null, adjustments: [], more: false } });   // kills_with: pay11-po-order (S10: + more, the ≤ 20 adjustments cap)
  noLeak(r.body, 'getPagosOrder');
});

test('PO-ITEMS (S8b-L): an order whose frozen snapshot carries priced lines ⇒ getPagosOrder serves them as items, from the VERIFIED bundle (qty, the catalog label, the line cents, comped false); the rest of the answer as PO-ORDER', async () => {
  const { c, db } = await world({ lines: true });
  assert.ok(Array.isArray(db.getAt('ledger_alloc/C1/lines')), 'premise: C1 snapshot carries lines');
  const r = await call(db, c, 'getPagosOrderCore', 'ownerX1', { payee_id: PAYEE, week_id: W, order_ref: 'C1' });
  assert.deepStrictEqual(r.body.items, [{ qty: 2, description: 'Pizza Margherita', line_gross_cents: foodOf(db, 'C1'), comped: false }], '🔴 PO-ITEMS: the frozen lines are served as items');
  assert.deepStrictEqual([r.status, r.body.method, r.body.food_cents, r.body.times], [200, 'cash', foodOf(db, 'C1'), null]);
  noLeak(r.body, 'getPagosOrder items');
});

test('OLD-PO-ORDER (S8b r5 §7.1: a PRE-S8b bundle keeps the S11 contract): an order stated in THAT verified week ⇒ its number and stated food; items / method / times null (S8b); adjustments of that week only, charge null (S10)', async () => {
  const { c, db } = await world({ s8b: false });
  const r = await call(db, c, 'getPagosOrderCore', 'ownerX1', { payee_id: PAYEE, week_id: W, order_ref: 'C1' });
  assert.deepStrictEqual(r, { status: 200, body: { order_ref: 'C1', order_no: db.getAt('orders/C1/display_number'), items: null, food_cents: foodOf(db, 'C1'), method: null, times: null, delivered_at: null, total_cents: null, adjustments: [], more: false } });   // kills_with: pay11-po-order (S10: + more, the ≤ 20 adjustments cap)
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

// ══ PAYOUTS S8b (PLAN-payouts-s8b r5; Codex #612–#615 APPROVED) — the fiscal manifest, the per-order freeze, getFiscalDoc ══════════════
// Every document is PENDING (fiscal/render/version.js RENDERER_V = null ⇒ the worker never calls the issuer): number, issued_at, cai,
// range, fecha_limite and issuer are null. The manifest, the fiscal records and the recipient come from the REAL seal.
const REC = require('../ledger/payee-record');
const FAC = (wk) => SC.docKeyOf('factura', PAYEE, wk);
const bundleOf = (db, wk) => db.getAt(`${SR.ROOT}/bundle/${PAYEE}/${wk}/${db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${wk}/build_id`)}`);
const RECIPIENT = { razon_social: 'Pizzas del Valle S. de R.L.', rtn: '08011999123456', address: 'Col. Palmira, Tegucigalpa' };   // the world's S2 record
const PENDING_FISCAL = { status: 'pending', number: null, issued_at: null, cai: null, range: null, fecha_limite: null, issuer: null };
// the payee's OWN fiscal address legitimately names «Palmira»; every other PII marker must stay out
const noLeakFiscal = (body, label) => { const s = JSON.stringify(body); for (const p of PII.filter((x) => x !== 'Palmira')) assert.ok(!s.includes(p), `${label}: «${p}» leaked`); for (const k of ['bank', 'billing_email', 'account_number', '"rev"']) assert.ok(!s.includes(k), `${label}: ${k} leaked`); };
const zeroFis = { commission: 0, isv: 0 };

test('MAN-SIGN (r5 §1.2, Codex #612-1): the week\'s commission + ISV are invoiced as POSITIVE Sherpa-side amounts on ONE factura (the projector\'s per-order rounding, never re-taxed); food never enters it; each order\'s fiscal record names that factura', async () => {
  const { c, db, sealed } = await world({ tolerant: true });
  const k1 = PJ.commissionOf(foodOf(db, 'C1'), 1000); const k2 = PJ.commissionOf(foodOf(db, 'C2'), 1000);
  const kc = k1.commission + k2.commission; const ki = k1.isv + k2.isv;
  // the seal itself is the first observer of the sign: a charge read as a reduction has no capacity and breaks the replay invariant
  assert.deepStrictEqual([sealed.outcome, kc > 0 && ki > 0, bundleOf(db, W) && bundleOf(db, W).manifest.factura.totals], ['committed', true, { commission_cents: kc, isv_cents: ki, total_cents: kc + ki }], '🔴 MAN-SIGN: the charge is invoiced POSITIVE on the factura');   // pay8b-01
  const r = await call(db, c, 'getFiscalDocCore', 'ownerX1', { payee_id: PAYEE, week_id: W, doc_ref: FAC(W) });
  const { start, end } = DL.weekBounds(W);
  assert.deepStrictEqual(r, { status: 200, body: { doc_ref: FAC(W), doc_type: 'factura', ...PENDING_FISCAL, recipient: RECIPIENT, period: { week_id: W, from: start, to: end },
    lines: [{ rid: 'x_pizza', name: 'X. Pizza', commission_cents: kc, isv_cents: ki, orders: 2 }], totals: { commission_cents: kc, isv_cents: ki, total_cents: kc + ki }, original: null, pdf: null } });   // kills_with: s8b-man-sign
  const b = bundleOf(db, W);
  assert.deepStrictEqual([b.manifest.v, b.manifest.complete, b.manifest.ncs, b.manifest.factura.input_digest], [SC.MANIFEST_V, true, undefined, SC.docDigestOf(b.manifest.factura)], 'the persisted manifest: discriminator, no NC, the doc re-hashes');
  for (const [id, k] of [['C1', k1], ['C2', k2]]) {
    assert.deepStrictEqual(db.getAt(`${SR.ROOT}/fis/${PAYEE}/${id}`), { inv: { [W]: { doc_key: FAC(W), digest: b.manifest.factura.input_digest, commission: k.commission, isv: k.isv, rem_commission: k.commission, rem_isv: k.isv } },
      base: zeroFis, credited: zeroFis, uncovered: zeroFis }, `${id}: the fiscal record (per ORDER, outside the journal checkpoint)`);
  }
  noLeakFiscal(r.body, 'getFiscalDoc');
});

test('MAN-EMPTY-PERSISTED (r5 §1.1, Codex #612-3): a week with NO commission movement persists its manifest as { v, complete } (factura null / ncs {} dropped by RTDB) and reads as an EMPTY document set, never as a pre-S8b null', async () => {
  const { c, db } = await world();
  const W1 = DL.nextWeek(W); const E1 = DL.weekBounds(W1).end;
  await nightly(db, c, E1); assert.strictEqual((await seal(db, c, W1, E1 + 5 * H)).outcome, 'committed', 'premise: W+1 committed');
  assert.deepStrictEqual(bundleOf(db, W1).manifest, { v: SC.MANIFEST_V, complete: true }, '🔴 MAN-EMPTY-PERSISTED: the persisted discriminator');
  const r = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W1 });
  assert.deepStrictEqual([r.status, r.body.documents, r.body.summary.factura_no], [200, { factura: null, ncs: [], ncs_next_cursor: null }, null]);   // kills_with: s8b-man-empty
});

test('REC-CONCURRENT (r5 §1.3, Codex #612-4): a payee revision recorded AFTER the attempt\'s sealed_at never enters that attempt — the older revision is frozen with its key', async () => {
  const revs = `${REC.NODE}/${PAYEE}/revs`; let appended = false;
  const { c, db } = await world({ onRead: async (p, db2) => {
    // the moment the seal reads the record (its attempt — and so its cut — already written): S2's REAL appender writes a NEW revision
    if (!appended && p === revs && db2.getAt(`${SR.ROOT}/attempts/${PAYEE}/${W}`)) {
      appended = true;
      await MAPCORE.appendRev(db2, PAYEE, { razon_social: 'Otra Razón S.A.', rtn: '08011999123456', address: 'Col. Palmira, Tegucigalpa', billing_email: 'pagos@xpizza.hn',
        bank: { bank_name: 'BAC', account_type: 'ahorro', account_number: ACCOUNT, holder: 'Pizzas del Valle' } }, OWNER);
    }
  } });
  assert.ok(appended, 'premise: the revision landed between the attempt and the build');
  const keys = Object.keys(db.getAt(revs)).sort();
  const cut = Object.values(db.getAt(`${SR.ROOT}/attempts/${PAYEE}/${W}`))[0].sealed_at;
  assert.ok(keys.length === 2 && db.getAt(`${revs}/${keys[1]}/recorded_at`) >= cut, 'premise: the new revision is at or after the cut');
  assert.deepStrictEqual(bundleOf(db, W).manifest.factura.recipient, { rev: keys[0], ...RECIPIENT }, '🔴 REC-CONCURRENT: the revision before the cut, with its key');   // kills_with: s8b-rec-concurrent
  assert.strictEqual((await call(db, c, 'getFiscalDocCore', 'ownerX1', { payee_id: PAYEE, week_id: W, doc_ref: FAC(W) })).body.recipient.razon_social, RECIPIENT.razon_social);
});

test('REC-MISSING (r5 §1.3): no eligible recipient ⇒ every document is frozen HELD (recipient_missing, no recipient) — pending, recipient null', async () => {
  const { c, db } = await world({ setup: async (db2) => { db2.setAt(`${REC.NODE}/${PAYEE}/revs`, null); } });
  const doc = bundleOf(db, W).manifest.factura;
  assert.deepStrictEqual([doc.hold, doc.recipient], ['recipient_missing', undefined], '🔴 REC-MISSING: held');   // kills_with: s8b-rec-missing
  const r = await call(db, c, 'getFiscalDocCore', 'ownerX1', { payee_id: PAYEE, week_id: W, doc_ref: FAC(W) });
  assert.deepStrictEqual([r.status, r.body.status, r.body.number, r.body.recipient], [200, 'pending', null, null]);
});

test('FREEZE-CASH-DISPATCHER-EDIT (r5 §3, Codex #612-10): a dispatcher edit of orders/{id}.payment_method before the seal never reaches the frozen sale — the cash snapshot (ledger_alloc) decides', async () => {
  let edited = false;
  const { c, db } = await world({ onRead: async (p, db2) => { if (!edited && p === `${SR.ROOT}/live_from/${PAYEE}`) { edited = true; db2.setAt('orders/C1/payment_method', 'online'); } } });
  assert.ok(edited && db.getAt('orders/C1/payment_method') === 'online', 'premise: the order record says online at the seal');
  const r = await call(db, c, 'getPagosOrderCore', 'ownerX1', { payee_id: PAYEE, week_id: W, order_ref: 'C1' });
  assert.strictEqual(r.body.method, 'cash', '🔴 FREEZE-CASH-DISPATCHER-EDIT');   // kills_with: s8b-freeze-edit
  assert.strictEqual(bundleOf(db, W).orders.C1.sale.at, db.getAt('ledger_alloc/C1/created_at'));
});

// NC-WHOLE (#621 fold, replacing NC-MULTIWEEK): from the REAL writers an order is charged ONCE and its reduction is the WHOLE charge — the rate
// and the date are FROZEN in the snapshot (S8b created_at fix), a cancel is permanent, a card reversal is total. Each NC credits the ONE
// entry that has capacity; the fiscal record is cached by the seal and its remaining capacity spent.
test('NC-WHOLE (r5 §2.6, real-writer form): C1 cancelled in W+1 ⇒ ONE NC vs W for its whole charge, the record cached and its W entry spent; D1 charged in W+2 and cancelled in W+3 ⇒ the NC vs W+2', async () => {
  // inline (not multiweek): W+1's seal is part of the property — a broken fiscal record abandons it, and that must die HERE, not at a premise
  const { c, db } = await world();
  const W1 = DL.nextWeek(W); const W2 = DL.nextWeek(W1); const W3 = DL.nextWeek(W2);
  const k1 = PJ.commissionOf(foodOf(db, 'C1'), 1000);
  await cancel(db, c, 'C1', W1); const e1 = DL.weekBounds(W1).end; await nightly(db, c, e1);
  const s1 = await seal(db, c, W1, e1 + 5 * H);
  const f = db.getAt(`${SR.ROOT}/fis/${PAYEE}/C1`);
  assert.ok(f && f.inv && f.inv[W], '🔴 NC-WHOLE: the fiscal record is cached by the seal');   // pay8b-05
  assert.deepStrictEqual([s1.outcome, f.inv[W].rem_commission, f.inv[W].rem_isv, f.credited, f.uncovered], ['committed', 0, 0, { commission: k1.commission, isv: k1.isv }, zeroFis], '🔴 NC-WHOLE: the credited entry is spent');   // pay8b-03
  const sealWeek = async (wk) => { const e = DL.weekBounds(wk).end; await nightly(db, c, e); assert.strictEqual((await seal(db, c, wk, e + 5 * H)).outcome, 'committed', `premise: ${wk}`); };
  await cashOrder(db, c, 'D1', { at: DL.weekBounds(W2).start + DAY }); await sealWeek(W2);
  await cancel(db, c, 'D1', W3); await sealWeek(W3);
  const kd = PJ.commissionOf(foodOf(db, 'D1'), 1000);
  const m1 = bundleOf(db, W1).manifest;
  assert.deepStrictEqual([m1.factura, Object.keys(m1.ncs || {}), m1.ncs[FAC(W)].totals], [undefined, [FAC(W)], { commission_cents: k1.commission, isv_cents: k1.isv, total_cents: k1.commission + k1.isv }], 'W+1: one NC against W\'s factura, the whole charge');
  assert.deepStrictEqual([bundleOf(db, W2).manifest.factura.totals.commission_cents, Object.keys(bundleOf(db, W3).manifest.ncs || {})], [kd.commission, [FAC(W2)]], 'D1: charged in W+2, its NC in W+3 against W+2');
  const st = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W3 });
  assert.deepStrictEqual(st.body.documents.ncs.map((d) => [d.doc_type, d.status, d.original]), [['nc', 'pending', FAC(W2)]]);
});

// ── getFiscalDoc admission (r5 §7.2, Codex #612-11): the S11 enumeration does not cover it ──
test('FD-ADMIT: no payouts.read / a stranger / another payee ⇒ 403; a bad payee or doc_ref ⇒ 400', async () => {
  const { c, db } = await W0();
  const qy = { payee_id: PAYEE, week_id: W, doc_ref: FAC(W) };
  for (const who of ['mgrNo01', 'stranger']) assert.deepStrictEqual(await call(db, c, 'getFiscalDocCore', who, qy), { status: 403, body: { error: 'no_access' } }, who);   // kills_with: s8b-fd-admit
  assert.strictEqual((await call(db, c, 'getFiscalDocCore', 'ownerX1', { ...qy, payee_id: 'p_other' })).status, 403);
  for (const bad of [{ payee_id: 'NOT A PAYEE' }, { doc_ref: 'x' }, { doc_ref: FAC(W).toUpperCase() }]) assert.strictEqual((await call(db, c, 'getFiscalDocCore', 'ownerX1', { ...qy, ...bad })).status, 400, JSON.stringify(bad));
  assert.strictEqual((await call(db, c, 'getFiscalDocCore', 'customer', qy)).status, 403, 'a customer token');
});

test('FD-REVOKED: revoking the manager removes getFiscalDoc on the NEXT read', async () => {
  const { c, db } = await world();
  const qy = { payee_id: PAYEE, week_id: W, doc_ref: FAC(W) };
  assert.strictEqual((await call(db, c, 'getFiscalDocCore', 'mgrPay1', qy)).status, 200);
  await R.mutateRoster({ db, now: () => c.t }, 'x_pizza', { kind: 'owner', uid: 'ownerX1' }, { type: 'revoke_manager', uid: 'mgrPay1' });
  assert.deepStrictEqual(await call(db, c, 'getFiscalDocCore', 'mgrPay1', qy), { status: 403, body: { error: 'no_access' } });   // kills_with: s8b-fd-revoked
});

test('FD-CROSS-BRAND: a week holding another brand\'s branch ⇒ the x_pizza-only manager is refused the document; the owner of both reads it', async () => {
  const { c, db, W2 } = await worldCross();
  const qy = { payee_id: PAYEE, week_id: W2, doc_ref: FAC(W2) };
  assert.ok(bundleOf(db, W2).manifest.factura, 'premise: W+2 has a factura (T1, tb_centro)');
  assert.deepStrictEqual(await call(db, c, 'getFiscalDocCore', 'mgrPay1', qy), { status: 403, body: { error: 'no_access' } });   // kills_with: s8b-fd-cross
  assert.strictEqual((await call(db, c, 'getFiscalDocCore', 'ownerX1', qy)).status, 200);
});

test('FD-EPOCH: a same-brand branch mapped EXACTLY at W.end is not in W ⇒ its manager is refused W\'s document (the PA-JOINED-AT-END boundary)', async () => {
  const brands = { brands: { x_pizza: { name: 'X. Pizza', active: true, locations: { x_pizza: 'member', x_pizza_2: 'member' }, activation: { state: 'on', since: 1 } } },
    restaurants: { x_pizza: { identity: { brand_id: 'x_pizza', name: 'X. Pizza' } }, x_pizza_2: { identity: { brand_id: 'x_pizza', name: 'X. Pizza Norte' } } } };
  const { c, db } = await world({ brands, setup: async (db2, c2, deps) => {
    await R.mutateRoster(deps, 'x_pizza', { kind: 'owner', uid: 'ownerX1' }, { type: 'grant_manager', uid: 'mgrLate', rids: ['x_pizza_2'] });
    await R.mutateRoster(deps, 'x_pizza', { kind: 'owner', uid: 'ownerX1' }, { type: 'update_manager', uid: 'mgrLate', rids: ['x_pizza_2'], can_edit_menu: false, can_read_payouts: true });
    await MAPCORE.appendMap(db2, { rid: 'x_pizza_2', payee: PAYEE, from: END }, OWNER, () => c2.t);
  } });
  assert.deepStrictEqual(await call(db, c, 'getFiscalDocCore', 'mgrLate', { payee_id: PAYEE, week_id: W, doc_ref: FAC(W) }), { status: 403, body: { error: 'no_access' } });   // kills_with: s8b-fd-epoch
});

test('FD-BEARER-ONLY: the token is read ONLY from the Authorization header — a token in the query ⇒ 401', async () => {
  const { c, db } = await W0();
  const r = await PC.getFiscalDocCore({ db, verifyIdToken, now: () => c.t, log: { error() {} } }, { method: 'GET', query: { payee_id: PAYEE, week_id: W, doc_ref: FAC(W), token: 'ownerX1', access_token: 'ownerX1' }, get: () => undefined });
  assert.deepStrictEqual(r, { status: 401, body: { error: 'missing_bearer_token' } });   // kills_with: s8b-fd-bearer
});

test('FD-ADMIT-FIRST: a refused call reads NO fiscal node and no bundle (admission before any fiscal / money read)', async () => {
  const { c, db } = await W0();
  const k = counted(db);
  const r = await PC.getFiscalDocCore({ db: k.db, verifyIdToken, now: () => c.t, log: { error() {} } }, req('mgrNo01', { payee_id: PAYEE, week_id: W, doc_ref: FAC(W) }));
  assert.strictEqual(r.status, 403);
  assert.deepStrictEqual(k.log.filter((x) => x.p.startsWith('fiscal/') || x.p.startsWith(`${SR.ROOT}/bundle/`) || x.p.startsWith(`${SR.ROOT}/payees/`)), [], '🔴 FD-ADMIT-FIRST');   // kills_with: s8b-fd-first
});

test('FD-404: a document of another week, an unknown key, and any key on a pre-S8b week ⇒ 404', async () => {
  const { c, db } = await world();
  const W1 = DL.nextWeek(W); const E1 = DL.weekBounds(W1).end;
  await nightly(db, c, E1); await seal(db, c, W1, E1 + 5 * H);
  for (const [wk, ref] of [[W1, FAC(W)], [W, FAC(W1)], [W, 'a'.repeat(64)]]) {
    assert.deepStrictEqual(await call(db, c, 'getFiscalDocCore', 'ownerX1', { payee_id: PAYEE, week_id: wk, doc_ref: ref }), { status: 404, body: { error: 'not_found' } }, `${wk} ${ref.slice(0, 6)}`);   // kills_with: s8b-fd-404
  }
  const old = await world({ s8b: false });
  assert.deepStrictEqual(await call(old.db, old.c, 'getFiscalDocCore', 'ownerX1', { payee_id: PAYEE, week_id: W, doc_ref: FAC(W) }), { status: 404, body: { error: 'not_found' } }, 'a pre-S8b bundle has no documents');
});

// ══ PAYOUTS S8b — the fiscal issue worker (payouts/fiscal-worker.js, r5 §5) ══════════════════════════════════════════════════════════

test('RENDERER-HOLD (r5 §5.3, advisor ruling #612-7): production RENDERER_V is null ⇒ the worker publishes, VERIFIES and holds every document renderer_not_ready — no issuer call, no number, no alert', async () => {
  assert.strictEqual(RENDERER_V, null, 'premise: S8b ships with no renderer version');
  const { c, db } = await world(); online(db);
  await activateCai(db, c, 'factura', 'v001', SAR());   // even with an ACTIVE CAI, nothing is numbered before S8c
  const r = await job(db, c);
  assert.deepStrictEqual(r.issued, [{ key: FAC(W), outcome: 'held', hold: 'renderer_not_ready', step: 'renderer' }], '🔴 RENDERER-HOLD');   // kills_with: s8b-renderer-hold
  assert.deepStrictEqual([bound(db), nextOf(db, 'factura', 'v001'), fiscalAlerts(db)], [{}, 1, []], 'no binding, no number, no alert');
  assert.deepStrictEqual([queue(db)[FAC(W)].hold, queue(db)[FAC(W)].tried_at], ['renderer_not_ready', c.t]);
  assert.deepStrictEqual(db.getAt(`${FW.PUB}/${PAYEE}`), { week: DL.nextWeek(W), at: c.t, inc: 1 }, 'the progress waits at the first uncommitted week (fenced by the lease incarnation)');
  const st = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W });
  assert.deepStrictEqual([st.body.documents.factura.status, st.body.documents.factura.number, st.body.summary.factura_no], ['pending', null, null]);
});

test('RENDERER-V-SHAPE (#613-3): the version S8c will set is \'v1\' — the REAL issuer refuses \'1\' (renderer_v), so the constant\'s shape is pinned', async () => {
  const { c, db } = await world(); online(db);
  await activateCai(db, c, 'factura', 'v001', SAR());
  assert.deepStrictEqual((await job(db, c, { rendererV: '1' })).issued, [{ key: FAC(W), outcome: 'held', hold: 'renderer_v', step: 'issuer' }], '🔴 RENDERER-V-SHAPE');   // kills_with: s8b-renderer-shape
  assert.deepStrictEqual(bound(db), {});
});

test('ISSUE-ENABLED + READ-FORMAT (#613-4): on the S8c path the factura is numbered by the REAL issuer; the reads format it with formatNumber(VERSION, n) — exact strings — and show the CAI details of the bound cv', async () => {
  const { c, db } = await world(); online(db);
  await activateCai(db, c, 'factura', 'v001', SAR());
  const r = await job(db, c, { rendererV: 'v1' });
  assert.deepStrictEqual([r.issued, queue(db), nextOf(db, 'factura', 'v001')], [[{ key: FAC(W), outcome: 'issued' }], {}, 2], 'issued once, dequeued');
  const st = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W });
  assert.deepStrictEqual([st.body.documents.factura.status, st.body.documents.factura.number, st.body.summary.factura_no], ['issued', '000-001-01-00000001', '000-001-01-00000001'], '🔴 READ-FORMAT: the number');   // kills_with: s8b-read-format
  const fd = await call(db, c, 'getFiscalDocCore', 'ownerX1', { payee_id: PAYEE, week_id: W, doc_ref: FAC(W) });
  assert.deepStrictEqual([fd.body.status, fd.body.number, fd.body.cai, fd.body.range, fd.body.fecha_limite, fd.body.issuer, Number.isSafeInteger(fd.body.issued_at)],
    ['issued', '000-001-01-00000001', SAR().cai, { from: '000-001-01-00000001', to: '000-001-01-00000500' }, '2027-06-30', SAR().issuer, true], '🔴 READ-FORMAT: the range endpoints and the bound cv\'s data');
  noLeakFiscal(fd.body, 'getFiscalDoc issued');
});

test('NC-ISSUED + FD-ORIGINAL-PREFIX (#613-5): the NC is numbered under the NC version AFTER its original factura; its original number uses the FACTURA version\'s prefix (binding.original.cv)', async () => {
  const { c, db, W1 } = await multiweek(); online(db);
  await activateCai(db, c, 'factura', 'v001', SAR()); await activateCai(db, c, 'nc', 'v001', SAR_NC());
  await job(db, c, { rendererV: 'v1' });
  const NC1 = SC.docKeyOf('nc', PAYEE, W1, FAC(W));
  assert.ok(bound(db)[FAC(W)] && bound(db)[NC1], 'premise: the factura and its NC are bound');
  const fd = await call(db, c, 'getFiscalDocCore', 'ownerX1', { payee_id: PAYEE, week_id: W1, doc_ref: NC1 });
  // facturas are numbered in week order: W's is #1, W+2's #2; the NC of W+1 (original W) is the first NC
  assert.deepStrictEqual([bound(db)[FAC(W)].number, bound(db)[FAC(DL.nextWeek(W1))].number], [1, 2], 'premise: the facturas numbered chronologically');
  assert.deepStrictEqual([fd.body.doc_type, fd.body.status, fd.body.number, fd.body.original], ['nc', 'issued', '000-001-03-00000001', { doc_ref: FAC(W), number: '000-001-01-00000001' }], '🔴 FD-ORIGINAL-PREFIX');   // kills_with: s8b-fd-original-prefix
});

test('NC-ORIGINAL-CONFLICT (#613-1): the original factura\'s binding is the issuer\'s CONFLICT shape (another input_digest) ⇒ the NC is held original_unverified, the issuer is never called for it, no NC number is consumed; the reads show nothing as issued', async () => {
  const { c, db, W1 } = await multiweek(); online(db);
  await activateCai(db, c, 'factura', 'v001', SAR()); await activateCai(db, c, 'nc', 'v001', SAR_NC());
  db.setAt(`${ISS.NODE}/bound/${FAC(W)}`, { doc_type: 'factura', cv: 'v001', number: 7, issued_at: c.t, input_digest: 'f'.repeat(64), renderer_v: 'v1' });   // the planted conflicting binding
  const r = await job(db, c, { rendererV: 'v1' });
  const NC1 = SC.docKeyOf('nc', PAYEE, W1, FAC(W));
  assert.deepStrictEqual(r.issued.find((x) => x.key === NC1), { key: NC1, outcome: 'held', hold: 'original_unverified', step: 7 }, '🔴 NC-ORIGINAL-CONFLICT');   // kills_with: s8b-nc-original-conflict
  const NC3 = SC.docKeyOf('nc', PAYEE, DL.nextWeek(DL.nextWeek(W1)), FAC(DL.nextWeek(W1)));
  assert.deepStrictEqual([bound(db)[NC1], !!bound(db)[NC3], nextOf(db, 'nc', 'v001')], [undefined, true, 2], 'no number for the NC on the conflicting original (the other NC, on a valid original, is numbered)');
  const st = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W });
  assert.deepStrictEqual([st.body.documents.factura.status, st.body.documents.factura.number, st.body.summary.factura_no], ['pending', null, null], '🔴 READ-CONFLICT: a binding that does not match is never shown as issued');   // kills_with: s8b-read-conflict
});

test('READ-CV (#612-6): a later CAI activation never re-formats an issued document — its CAI details come from the binding\'s OWN cv', async () => {
  const { c, db } = await world(); online(db);
  await activateCai(db, c, 'factura', 'v001', SAR());
  await job(db, c, { rendererV: 'v1' });
  await activateCai(db, c, 'factura', 'v002', SAR({ cai: 'FFFFFF-D4E5F6-A1B2C3-D4E5F6-A1B2C3-D4', prefix: '000-002-01', range_start: 1, range_end: 900 }));
  const fd = await call(db, c, 'getFiscalDocCore', 'ownerX1', { payee_id: PAYEE, week_id: W, doc_ref: FAC(W) });
  assert.deepStrictEqual([fd.body.number, fd.body.cai, fd.body.range.to], ['000-001-01-00000001', SAR().cai, '000-001-01-00000500'], '🔴 READ-CV');   // kills_with: s8b-read-cv
});

// C1 invoiced in W, D1 in W+2; both cancelled in W+3 ⇒ W+3 holds TWO NCs (vs W and vs W+2) — every step a REAL writer
async function twoNcWorld() {
  const w = await world(); const { c, db } = w;
  const W1 = DL.nextWeek(W); const W2 = DL.nextWeek(W1); const W3 = DL.nextWeek(W2);
  const sealWeek = async (wk) => { const e = DL.weekBounds(wk).end; await nightly(db, c, e); assert.strictEqual((await seal(db, c, wk, e + 5 * H)).outcome, 'committed', `premise: ${wk}`); };
  await sealWeek(W1);
  await cashOrder(db, c, 'D1', { at: DL.weekBounds(W2).start + DAY }); await sealWeek(W2);
  c.t = DL.weekBounds(W3).start + DAY; for (const id of ['C1', 'D1']) await db.ref(`orders/${id}`).update({ status: 'cancelled', cancelled_at: c.t });
  await sealWeek(W3);
  return { ...w, W1, W2, W3, N1: SC.docKeyOf('nc', PAYEE, W3, FAC(W)), N2: SC.docKeyOf('nc', PAYEE, W3, FAC(W2)) };
}

test('READ-MIXED-VERSIONS (#613-5): two NCs on one statement page, bound under two NC versions (a re-activation between them), each formatted with ITS version; one version read per distinct (doc_type, cv)', async () => {
  const { c, db, W3, N1, N2 } = await twoNcWorld();
  online(db);
  await activateCai(db, c, 'factura', 'v001', SAR()); await activateCai(db, c, 'nc', 'v001', SAR_NC());
  await job(db, c, { rendererV: 'v1', page: 3 });   // both facturas + the first NC by page order
  const first = bound(db)[N1] ? N1 : N2;
  assert.ok(bound(db)[first] && !bound(db)[first === N1 ? N2 : N1], 'premise: exactly one NC bound under nc v001');
  await activateCai(db, c, 'nc', 'v002', SAR_NC({ cai: 'EEEEEE-D4E5F6-A1B2C3-D4E5F6-A1B2C3-D4', prefix: '000-002-03' }));
  c.t += 60000; await job(db, c, { rendererV: 'v1' });
  const k = counted(db);
  const st = await PC.getStatementCore({ db: k.db, verifyIdToken, now: () => c.t, log: { error() {} } }, req('ownerX1', { payee_id: PAYEE, week_id: W3 }));
  const nums = Object.fromEntries(st.body.documents.ncs.map((d) => [d.doc_ref, d.number]));
  assert.deepStrictEqual([nums[first], nums[first === N1 ? N2 : N1]], ['000-001-03-00000001', '000-002-03-00000001'], '🔴 READ-MIXED-VERSIONS: each NC with its own version');   // kills_with: s8b-read-mixed
  const vReads = k.log.filter((x) => /\/versions\//.test(x.p)).map((x) => x.p);
  assert.deepStrictEqual(vReads.length, new Set(vReads).size, 'each (doc_type, cv) read once per request');
});

test('WORKER-TAMPER (#612-5): a stored document altered with its input_digest RECOMPUTED fails the ROOT digest (step 2) — no issuer call, no number', async () => {
  const { c, db } = await world(); online(db);
  await activateCai(db, c, 'factura', 'v001', SAR());
  await job(db, c);   // publish (held renderer_not_ready)
  const p = `${SR.ROOT}/bundle/${PAYEE}/${W}/${db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W}/build_id`)}/manifest/factura`;
  const doc = db.getAt(p); doc.lines[0].commission_cents += 1; doc.totals.commission_cents += 1; doc.input_digest = SC.docDigestOf(doc); db.setAt(p, doc);
  c.t += 60000;
  assert.deepStrictEqual((await job(db, c, { rendererV: 'v1' })).issued, [{ key: FAC(W), outcome: 'held', hold: 'root_digest', step: 2 }], '🔴 WORKER-TAMPER');   // kills_with: s8b-worker-tamper
  assert.deepStrictEqual([bound(db), nextOf(db, 'factura', 'v001')], [{}, 1]);
});

test('WORKER-ORIGINAL (#612-5 step 4): an NC whose `original` names ANOTHER payee\'s factura — even with every digest and the chain rewritten to match — is held at step 4, never issued', async () => {
  const { c, db, W1 } = await multiweek(); online(db);
  await activateCai(db, c, 'factura', 'v001', SAR()); await activateCai(db, c, 'nc', 'v001', SAR_NC());
  await job(db, c);
  const bid = db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W1}/build_id`); const bp = `${SR.ROOT}/bundle/${PAYEE}/${W1}/${bid}`;
  const b = db.getAt(bp); const oldKey = SC.docKeyOf('nc', PAYEE, W1, FAC(W)); const nc = b.manifest.ncs[FAC(W)];   // the manifest keys an NC by its ORIGINAL's doc_key (r5 §1.1)
  const foreign = SC.docKeyOf('factura', 'p_other', W);   // a whole-chain rewrite: the NC re-keyed to another payee's factura, every digest recomputed
  const forged = { ...nc, original: foreign, doc_key: SC.docKeyOf('nc', PAYEE, W1, foreign) }; forged.input_digest = SC.docDigestOf(forged);
  b.manifest.ncs = { [foreign]: forged }; b.digest = SC.rootDigestOf(b); db.setAt(bp, b); db.setAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W1}/digest`, b.digest);
  db.setAt(`${FW.QUEUE}/${oldKey}`, null); db.setAt(`${FW.QUEUE}/${forged.doc_key}`, { payee: PAYEE, week: W1, build_id: bid, doc_type: 'nc', enq_at: c.t, tried_at: 0 });
  c.t += 60000; const r = await job(db, c, { rendererV: 'v1' });
  assert.deepStrictEqual(r.issued.find((x) => x.key === forged.doc_key), { key: forged.doc_key, outcome: 'held', hold: 'original', step: 4 }, '🔴 WORKER-ORIGINAL');   // kills_with: s8b-worker-original
  assert.strictEqual(bound(db)[forged.doc_key], undefined);
});

test('WORKER-STALE-REF (#613-7 / #614-2) + WORKER-ABANDONED: a REAL abandoned build is never published; a queue ref INJECTED to it is rejected at step 1 with exactly stale_build on the ENABLED path', async () => {
  // a REAL abandoned attempt: its bundle is written, then its commit transaction dies; the next attempt commits another build
  let kill = false; let commits = 0;
  const { c, db } = await world({ onTx: (p) => { if (p === `${SR.ROOT}/payees/${PAYEE}` && kill) { commits += 1; if (commits === 2) return true; } return false; },
    setup: async () => {} });
  // the world already committed W; build W+1 twice: the first attempt is killed at its commit (2nd payee-node transaction: claim, then commit)
  const W1 = DL.nextWeek(W); const E1 = DL.weekBounds(W1).end;
  await cashOrder(db, c, 'E1', { at: DL.weekBounds(W1).start + DAY });
  await nightly(db, c, E1);
  kill = true; await assert.rejects(seal(db, c, W1, E1 + 5 * H), /killed/, 'premise: the first attempt dies at its commit');
  kill = false;
  const dead = Object.keys(db.getAt(`${SR.ROOT}/bundle/${PAYEE}/${W1}`))[0];
  assert.strictEqual((await seal(db, c, W1, E1 + 6 * H)).outcome, 'committed', 'premise: a second attempt commits');
  const live = db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W1}/build_id`);
  assert.notStrictEqual(dead, live, 'premise: the abandoned build is not the chain\'s');
  online(db); await activateCai(db, c, 'factura', 'v001', SAR());
  await job(db, c);
  assert.ok(Object.values(queue(db)).every((q) => q.build_id !== dead), '🔴 WORKER-ABANDONED: never published');   // kills_with: s8b-worker-abandoned
  db.setAt(`${FW.QUEUE}/${FAC(W1)}/build_id`, dead);   // the injected stale ref
  c.t += 60000; const r = await job(db, c, { rendererV: 'v1' });
  assert.deepStrictEqual(r.issued.find((x) => x.key === FAC(W1)), { key: FAC(W1), outcome: 'held', hold: 'stale_build', step: 1 }, '🔴 WORKER-STALE-REF: exactly step 1');   // kills_with: s8b-worker-stale
  assert.strictEqual(bound(db)[FAC(W1)], undefined);
});

// a second payee (its own brand + branch, mapped a month early by S2's REAL appender) whose week W is sealed beside P's
const PB = 'p_xpizzab';
const TWO = { brands: { x_pizza: { name: 'X. Pizza', active: true, locations: { x_pizza: 'member' }, activation: { state: 'legacy', since: 1 } }, xb: { name: 'XB', active: true, locations: { xb_centro: 'member' }, activation: { state: 'on', since: 1 } } },
  restaurants: { x_pizza: { identity: { name: 'X. Pizza' } }, xb_centro: { identity: { brand_id: 'xb', name: 'XB Centro' } } } };
async function twoPayees(o = {}) {
  const w = await world({ ...o, brands: TWO,
    pre: async (db, c) => {
      await MAPCORE.appendMap(db, { rid: 'xb_centro', payee: PB, from: T0 - 30 * DAY }, OWNER, () => c.t);
      await MAPCORE.appendRev(db, PB, { razon_social: 'XB Comidas S.A.', rtn: '08011999654321', address: 'Col. Kennedy, Tegucigalpa', billing_email: 'pagos@xb.hn', bank: { bank_name: 'BAC', account_type: 'ahorro', account_number: '000987654321', holder: 'XB' } }, OWNER);
    },
    setup: async (db, c) => { db.setAt(`${SR.ROOT}/live_from/${PB}`, DL.weekBounds(W).start); await cashOrder(db, c, 'B1', { at: T0 + 2 * H, rid: 'xb_centro' }); c.t = T0; } });
  assert.strictEqual((await seal(w.db, w.c, W, END + 6 * H, { payee: PB })).outcome, 'committed', 'premise: the second payee\'s W committed');
  return w;
}
const FACB = () => SC.docKeyOf('factura', PB, W);

test('QUEUE-WRITE-FAIL (#613-2): the queue writes fail for payee A ⇒ the SEALS of A and B still committed with NO queue node written by the seal job; B is published in the same pass; A resumes from its unchanged progress, no doc lost or doubled', async () => {
  let failA = true;
  const { c, db } = await twoPayees({ onTx: (p) => failA && p === `${FW.QUEUE}/${FAC(W)}` });   // A's queue create (a fenced transaction) fails
  assert.ok(!db.getAt(FW.QUEUE) && !db.getAt(FW.PUB), '🔴 QUEUE-WRITE-FAIL: the seals wrote no queue / progress node');   // kills_with: s8b-queue-seal
  const r1 = await job(db, c);
  assert.deepStrictEqual([Object.keys(queue(db)), db.getAt(`${FW.PUB}/${PAYEE}`)], [[FACB()], null], '🔴 QUEUE-WRITE-FAIL: B published, A untouched');   // kills_with: s8b-queue-fail
  assert.ok(r1.published.some((x) => x.payee === PAYEE && x.error === 'killed'), 'A\'s failure is recorded, not thrown');
  failA = false; c.t += 60000; await job(db, c);
  assert.deepStrictEqual(Object.keys(queue(db)).sort(), [FAC(W), FACB()].sort(), 'A resumes: each doc exactly once');
});

test('QUEUE-LARGE (#613-2, #621-2 units): with a pass budget of 2 units (each week walked costs 1, each entry 1) the four documents of four real weeks — two NCs in the SAME week, so a page ends inside that week and the saved position decides — publish across passes, each exactly once; the last pass publishes nothing', async () => {
  const { c, db, W2, N1, N2 } = await twoNcWorld();
  const all = [FAC(W), FAC(W2), N1, N2].sort();
  const n = (r) => r.published.reduce((sum, x) => sum + (x.published || 0), 0);
  const got = [];
  // W: 1 + FAC(W) | W+1 (empty) 1 + W+2 1 (nothing fits: the position stays) | W+2 1 + FAC(W+2) | W+3 1 + NC | W+3 1 + NC | W+4 uncommitted
  for (let i = 0; i < 6; i++) { got.push(n(await job(db, c, { pubPage: 2 }))); c.t += 60000; }
  assert.deepStrictEqual([got, Object.keys(queue(db)).sort()], [[1, 0, 1, 1, 1, 0], all], '🔴 QUEUE-LARGE: each document exactly once, across the in-week page boundary');   // pay8b-28
});

// #621-3 fold: publication is no longer ONE multi-path update. Exactly once comes from CREATE-ONCE entries (an existing entry or tombstone is a
// no-op) and a FORWARD-ONLY progress: a write that fails leaves the progress where it was, and the replay re-runs the same no-op creates.
for (const [label, keyOf] of [['PUB-PARTIAL', () => `${FW.QUEUE}/${FAC(W)}`], ['PUB-PROGRESS-FAIL', () => `${FW.PUB}/${PAYEE}`]]) {
  test(`${label} (#614-1 / #621-3): ${label === 'PUB-PARTIAL' ? 'a queue create' : 'the progress checkpoint'} fails ⇒ the progress does not move; the replays publish every document once and issue each exactly once (create-once over the issued tombstone); a last pass publishes nothing`, async () => {
    let fail = true;
    const { c, db, W1 } = await multiweek({ onTx: (p) => fail && p === keyOf() }); online(db);
    await activateCai(db, c, 'factura', 'v001', SAR()); await activateCai(db, c, 'nc', 'v001', SAR_NC());
    const pubs = []; const pubOf = (r) => r.published.reduce((s, x) => s + (x.published || 0), 0);
    const r1 = await job(db, c, { rendererV: 'v1' }); pubs.push(Object.keys(queueAll(db)).length);   // a failed payee reports 0: count its created entries
    assert.deepStrictEqual([db.getAt(`${FW.PUB}/${PAYEE}`), r1.issued.map((x) => x.key)], [null, label === 'PUB-PARTIAL' ? [] : [FAC(W)]], `🔴 ${label}: the progress did not move past the failed write`);   // pay8b-27
    fail = false;
    for (let i = 0; i < 3; i++) { c.t += 60000; pubs.push(pubOf(await job(db, c, { rendererV: 'v1' }))); }
    const docs = [FAC(W), SC.docKeyOf('nc', PAYEE, W1, FAC(W)), FAC(DL.nextWeek(W1)), SC.docKeyOf('nc', PAYEE, DL.nextWeek(DL.nextWeek(W1)), FAC(DL.nextWeek(W1)))];
    assert.deepStrictEqual([docs.every((d) => bound(db)[d]), nextOf(db, 'factura', 'v001'), nextOf(db, 'nc', 'v001'), queue(db), pubs.reduce((a, b) => a + b, 0), pubs[pubs.length - 1]],
      [true, 3, 3, {}, 4, 0], `🔴 ${label}: each document published and issued exactly once`);   // pay8b-34 (create-once)
  });
}

test('ALERT-ONE-PER-DAY + ALERT-TYPES + ALERT-PAYEES (#612-8, advisor ruling): the worker raises NO alert of its own; the issuer\'s ONE refusal alert per (doc_type, reason, HN day) — two payee-weeks share it, a pass after midnight raises the next day\'s', async () => {
  const { c, db } = await twoPayees(); online(db);
  await job(db, c, { rendererV: 'v1' }); c.t += 60000; await job(db, c, { rendererV: 'v1' });
  const d1 = ISS.hnDate(c.t);
  assert.deepStrictEqual(fiscalAlerts(db), [`fiscal_issue_factura_no_active_version_${d1}`], '🔴 ALERT-PAYEES / ONE-PER-DAY: two payees, two passes, ONE alert');   // kills_with: s8b-alert-one
  c.t += DAY; await job(db, c, { rendererV: 'v1' });
  assert.deepStrictEqual(fiscalAlerts(db), [`fiscal_issue_factura_no_active_version_${d1}`, `fiscal_issue_factura_no_active_version_${ISS.hnDate(c.t)}`].sort(), 'after midnight: the next day\'s alert');
  assert.deepStrictEqual(Object.keys(db.getAt('dispatcher_alerts') || {}).filter((k) => /fiscal|nc_/.test(k) && !k.startsWith('fiscal_issue_')), [], '🔴 ALERT-ONE-PER-DAY: the worker itself alerts nothing');   // pay8b-14
});

test('ALERT-TYPES: an NC refused for its own type raises the NC alert beside the factura\'s, on the same day', async () => {
  const { c, db } = await multiweek(); online(db);
  await job(db, c, { rendererV: 'v1' });   // no CAI at all: the factura refused
  await activateCai(db, c, 'factura', 'v001', SAR()); c.t += 60000; await job(db, c, { rendererV: 'v1' }); c.t += 60000; await job(db, c, { rendererV: 'v1' });   // facturas issued; NCs reach the issuer: no nc version
  const d = ISS.hnDate(c.t);
  assert.deepStrictEqual(fiscalAlerts(db), [`fiscal_issue_factura_no_active_version_${d}`, `fiscal_issue_nc_no_active_version_${d}`], '🔴 ALERT-TYPES');   // kills_with: s8b-alert-types
});

test('WORKER-FAIR: held documents rotate — with a page of 1, the next pass takes the OTHER document, never the same one twice in a row', async () => {
  const { c, db } = await twoPayees();
  const r1 = await job(db, c, { page: 1 }); const firstKey = r1.issued.length === 1 ? r1.issued[0].key : null;   // #621-8: no TypeError on a mutant
  c.t += 60000; const r = await job(db, c, { page: 1 });
  assert.deepStrictEqual([firstKey !== null, r.issued.map((x) => x.key)], [true, [[FAC(W), FACB()].find((k) => k !== firstKey)]], '🔴 WORKER-FAIR: the next pass takes the other document');   // pay8b-15
});

test('WORKER-LEASE: a second invocation inside the lease exits without reading; one issuer call per document', async () => {
  const { c, db } = await world(); online(db);
  await activateCai(db, c, 'factura', 'v001', SAR());
  assert.ok(await FW.takeLease(db, 'other', c.t), 'premise: another invocation holds the lease');
  assert.deepStrictEqual(await job(db, c, { rendererV: 'v1' }), { outcome: 'leased_elsewhere', published: [], issued: [] }, '🔴 WORKER-LEASE');   // kills_with: s8b-worker-lease
  c.t += FW.LEASE_MS + 1; await job(db, c, { rendererV: 'v1' }); c.t += 60000; await job(db, c, { rendererV: 'v1' });
  assert.strictEqual(nextOf(db, 'factura', 'v001'), 2, 'one number');
});

test('REC-RETRY (#612-4): issuer retries after a NEW payee revision still issue the FROZEN recipient — the binding\'s input_digest is the sealed document\'s', async () => {
  const { c, db } = await world(); online(db);
  await job(db, c, { rendererV: 'v1' });   // refused: no CAI yet
  c.t += H; await MAPCORE.appendRev(db, PAYEE, { razon_social: 'Otra Razón S.A.', rtn: '08011999123456', address: 'Otra dirección', billing_email: 'pagos@xpizza.hn', bank: { bank_name: 'BAC', account_type: 'ahorro', account_number: ACCOUNT, holder: 'Pizzas del Valle' } }, OWNER);
  await activateCai(db, c, 'factura', 'v001', SAR()); c.t += 60000; await job(db, c, { rendererV: 'v1' });
  assert.strictEqual(bound(db)[FAC(W)].input_digest, bundleOf(db, W).manifest.factura.input_digest, '🔴 REC-RETRY');   // kills_with: s8b-rec-retry
  assert.strictEqual((await call(db, c, 'getFiscalDocCore', 'ownerX1', { payee_id: PAYEE, week_id: W, doc_ref: FAC(W) })).body.recipient.razon_social, RECIPIENT.razon_social);
});

test('SEAL-UNBLOCKED (#613-2): a stuck fiscal queue never touches the seal — the seal job reads no fiscal_queue / fiscal_pub node and the next week commits', async () => {
  const { c, db } = await world();
  await job(db, c);   // a held queue (renderer_not_ready)
  const W1 = DL.nextWeek(W); const E1 = DL.weekBounds(W1).end; await nightly(db, c, E1);
  const k = counted(db);
  const s = await SR.sealAttempt({ db: k.db, clock: () => E1 + 5 * H }, { payee: PAYEE, week: W1 });
  assert.strictEqual(s.outcome, 'committed');
  assert.deepStrictEqual(k.log.filter((x) => x.p.includes('fiscal_queue') || x.p.includes('fiscal_pub') || x.p.startsWith('fiscal/')), [], '🔴 SEAL-UNBLOCKED');   // kills_with: s8b-seal-unblocked
});

test('NC-CAPACITY (r5 §2.4, real-writer form): a commission stated in a PRE-S8b bundle was never on a Sherpa factura; its reduction after S8b has NO capacity ⇒ no NC, recorded as uncovered, ONE accountant alert per order; the week still commits (the invariant holds: base + Σinv − credited − uncovered = stated)', async () => {
  const { c, db } = await world({ s8b: false });   // W sealed by the REAL pre-S8b seal: C1's commission stated, no manifest, no fis
  const k1 = PJ.commissionOf(foodOf(db, 'C1'), 1000);
  assert.strictEqual(db.getAt(`${SR.ROOT}/fis/${PAYEE}/C1`), null, 'premise: no fiscal record before S8b');
  const W1 = DL.nextWeek(W); c.t = DL.weekBounds(W1).start + DAY; await db.ref('orders/C1').update({ status: 'cancelled', cancelled_at: c.t });
  const e = DL.weekBounds(W1).end; await nightly(db, c, e);
  const s1 = await seal(db, c, W1, e + 5 * H);   // the seal outcome is part of the property: a dropped reduction breaks the invariant (abandoned)
  assert.deepStrictEqual([s1.outcome, bundleOf(db, W1) && bundleOf(db, W1).manifest, db.getAt(`${SR.ROOT}/fis/${PAYEE}/C1`)],
    ['committed', { v: SC.MANIFEST_V, complete: true }, { base: { commission: k1.commission, isv: k1.isv }, credited: zeroFis, uncovered: { commission: k1.commission, isv: k1.isv } }], '🔴 NC-CAPACITY: no NC, uncovered recorded, the week commits');   // pay8b-04
  assert.ok(db.getAt(`dispatcher_alerts/payout_payout_nc_uncovered_${PAYEE}_C1`), 'ONE alert for the accountant, keyed by order');
});

test('NC-REPLAY (r5 §2.2/§2.6): a crash after the commit — at the checkpoint + fiscal update, or at the watermark — converges: the next run replays the committed bundle and the fiscal record is exactly the one a clean run writes', async () => {
  const want = {};
  for (const kill of [null, 'cache', 'mark']) {
    let armed = false;   // armed only for W+1's seal (the world's own W seal writes fiscal records too)
    const { c, db } = await world({ onWrite: (p, v) => armed && ((kill === 'mark' && p === `${SR.ROOT}/ckpt_mark/${PAYEE}`) || (kill === 'cache' && p === '' && Object.keys(v || {}).some((k) => k.startsWith(`${SR.ROOT}/fis/`)))) });
    const W1 = DL.nextWeek(W); c.t = DL.weekBounds(W1).start + DAY; await db.ref('orders/C1').update({ status: 'cancelled', cancelled_at: c.t });
    const e = DL.weekBounds(W1).end; await nightly(db, c, e);
    if (kill) { armed = true; await assert.rejects(seal(db, c, W1, e + 5 * H), /killed/, `premise: the ${kill} write crashes`); armed = false; assert.strictEqual((await seal(db, c, W1, e + 6 * H)).outcome, 'committed_already'); }
    else assert.strictEqual((await seal(db, c, W1, e + 5 * H)).outcome, 'committed');
    const f = db.getAt(`${SR.ROOT}/fis/${PAYEE}/C1`);
    if (!kill) { want.f = f; continue; }
    assert.deepStrictEqual(f, want.f, `🔴 NC-REPLAY (${kill}): the replayed fiscal record = the clean run's`);   // kills_with: s8b-nc-replay
  }
  assert.ok(want.f && want.f.credited.commission > 0, 'premise: the clean run credited the NC');
});

test('READ-NC-ORIGINAL (#613-1, the read side): an NC that IS bound is shown issued only while its ORIGINAL\'s binding still matches the digest frozen in the NC — a mismatching original ⇒ the NC reads pending, nothing issued', async () => {
  const { c, db, W1 } = await multiweek(); online(db);
  await activateCai(db, c, 'factura', 'v001', SAR()); await activateCai(db, c, 'nc', 'v001', SAR_NC());
  await job(db, c, { rendererV: 'v1' });
  const NC1 = SC.docKeyOf('nc', PAYEE, W1, FAC(W));
  const read = async () => (await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W1 })).body.documents.ncs.find((d) => d.doc_ref === NC1);
  assert.strictEqual((await read()).status, 'issued', 'premise: the NC is bound and shown issued');
  db.setAt(`${ISS.NODE}/bound/${FAC(W)}/input_digest`, 'f'.repeat(64));   // the original's binding no longer matches the NC's frozen original_input_digest
  assert.deepStrictEqual(await read(), { doc_ref: NC1, doc_type: 'nc', status: 'pending', number: null, total_cents: (await read()).total_cents, issued_at: null, original: FAC(W), original_number: null }, '🔴 READ-NC-ORIGINAL');   // kills_with: s8b-read-nc-original
});

// ── NC original_number (portal U1 «Corrige la factura {número}», advisor 12-08; shape confirmed by portal-ui) ──
// original_number follows the ORIGINAL factura's state only (FV.originalBound, the ONE shared check) — never the NC's own state.
const ncRow = async (db, c, wk, part) => {
  const r = await call(db, c, 'getStatementCore', 'ownerX1', part ? { payee_id: PAYEE, week_id: wk, part: 'ncs' } : { payee_id: PAYEE, week_id: wk });
  const rows = part ? r.body.rows : r.body.documents.ncs;
  return rows.find((d) => d.original === FAC(W));
};
const facNumber = async (db, c) => (await call(db, c, 'getFiscalDocCore', 'ownerX1', { payee_id: PAYEE, week_id: W, doc_ref: FAC(W) })).body.number;

test('NCNUM-XWEEK: the NC in week W+1 serves its ORIGINAL factura\'s number from week W — the same string getFiscalDoc serves for that factura; the factura row carries original_number null, key present', async () => {
  const { c, db, W1 } = await multiweek(); online(db);
  await activateCai(db, c, 'factura', 'v001', SAR()); await activateCai(db, c, 'nc', 'v001', SAR_NC());
  await job(db, c, { rendererV: 'v1' });
  const num = await facNumber(db, c);
  assert.ok(typeof num === 'string' && num.length > 0, 'premise: W\'s factura is issued and numbered');
  const [full, page] = [await ncRow(db, c, W1, false), await ncRow(db, c, W1, true)];
  assert.strictEqual(full.status, 'issued', 'premise: the NC is issued');
  assert.deepStrictEqual([full.original_number, page.original_number], [num, num], '🔴 NCNUM-XWEEK');   // kills_with: ncnum-xweek
  const fac = (await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W })).body.documents.factura;
  assert.ok(Object.prototype.hasOwnProperty.call(fac, 'original_number') && fac.original_number === null, '🔴 NCNUM-FACTURA-NULL: the factura row\'s key is present and null');   // kills_with: ncnum-factura-null
});

test('NCNUM-PENDING-NC: an NC still pending («En emisión»: no NC CAI yet) whose original IS issued serves the original\'s number', async () => {
  const { c, db, W1 } = await multiweek(); online(db);
  await activateCai(db, c, 'factura', 'v001', SAR());
  await job(db, c, { rendererV: 'v1' });   // facturas numbered; NCs refused (no NC version)
  const num = await facNumber(db, c);
  const row = await ncRow(db, c, W1, false);
  assert.deepStrictEqual([row.status, typeof num], ['pending', 'string'], 'premise: the NC pending, its original issued');
  assert.strictEqual(row.original_number, num, '🔴 NCNUM-PENDING-NC');   // kills_with: ncnum-pending-nc
});

test('NCNUM-DETAIL-PARITY (Codex #750 P2): for the SAME NC, getFiscalDoc\'s original.number = the list\'s original_number — while the NC is pending (original issued) and once it is issued', async () => {
  const { c, db, W1 } = await multiweek(); online(db);
  await activateCai(db, c, 'factura', 'v001', SAR());
  await job(db, c, { rendererV: 'v1' });   // facturas numbered; NCs refused (no NC version)
  const NC1 = SC.docKeyOf('nc', PAYEE, W1, FAC(W));
  const num = await facNumber(db, c);
  const detail = async () => (await call(db, c, 'getFiscalDocCore', 'ownerX1', { payee_id: PAYEE, week_id: W1, doc_ref: NC1 })).body;
  const d1 = await detail(); const row1 = await ncRow(db, c, W1, false);
  assert.deepStrictEqual([d1.status, row1.status, typeof num], ['pending', 'pending', 'string'], 'premise: the NC pending, its original issued');
  assert.deepStrictEqual(d1.original, { doc_ref: FAC(W), number: row1.original_number }, '🔴 NCNUM-DETAIL-PENDING: detail ≠ list for a pending NC');   // kills_with: ncnum-detail-pending
  assert.strictEqual(d1.original.number, num, '🔴 NCNUM-DETAIL-PENDING: the original\'s number');
  await activateCai(db, c, 'nc', 'v001', SAR_NC());
  await job(db, c, { rendererV: 'v1' });
  const d2 = await detail(); const row2 = await ncRow(db, c, W1, false);
  assert.deepStrictEqual([d2.status, row2.status], ['issued', 'issued'], 'premise: the NC issued');
  assert.deepStrictEqual(d2.original, { doc_ref: FAC(W), number: row2.original_number }, '🔴 NCNUM-DETAIL-ISSUED: detail ≠ list for an issued NC');
  assert.strictEqual(d2.original.number, num, 'NCNUM-DETAIL-ISSUED: the original\'s number');
});

test('NCNUM-UNVERIFIED: original_number is null (key present) while the original is pending, and when the original\'s binding no longer matches the digest frozen in the NC', async () => {
  const { c, db, W1 } = await multiweek(); online(db);
  const pend = await ncRow(db, c, W1, false);
  assert.ok(Object.prototype.hasOwnProperty.call(pend, 'original_number') && pend.original_number === null, '🔴 NCNUM-ORIGINAL-PENDING');   // kills_with: ncnum-original-pending
  await activateCai(db, c, 'factura', 'v001', SAR());
  await job(db, c, { rendererV: 'v1' });
  assert.strictEqual(typeof (await ncRow(db, c, W1, false)).original_number, 'string', 'premise: verified ⇒ a number');
  db.setAt(`${ISS.NODE}/bound/${FAC(W)}/input_digest`, 'f'.repeat(64));
  assert.strictEqual((await ncRow(db, c, W1, false)).original_number, null, '🔴 NCNUM-MISMATCH');   // kills_with: ncnum-mismatch
});

test('PUB-UNVERIFIED (r5 §5.1): a committed bundle that fails verification is never published and the payee\'s progress does NOT move past it (no silent skip); the failure is recorded, not thrown', async () => {
  const { c, db } = await world();
  const p = `${SR.ROOT}/bundle/${PAYEE}/${W}/${db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W}/build_id`)}/manifest/factura/totals/commission_cents`;
  db.setAt(p, db.getAt(p) + 1);   // a tampered committed body (its root digest no longer recomputes)
  const r = await job(db, c);
  assert.deepStrictEqual([r.published, queue(db), db.getAt(`${FW.PUB}/${PAYEE}`)], [[{ payee: PAYEE, published: 0, error: 'bundle_mismatch' }], {}, null], '🔴 PUB-UNVERIFIED');   // kills_with: s8b-pub-unverified
});

test('FIS-INVARIANT (r5 §2.5): a corrupted fiscal record (credited ≠ what its entries consumed) ⇒ the seal ABANDONS the attempt (fis_invariant) and commits nothing — never a manifest built on a broken state', async () => {
  const { c, db } = await world();
  db.setAt(`${SR.ROOT}/fis/${PAYEE}/C1/credited/commission`, 1);   // the corruption the replay invariant exists to catch
  const W1 = DL.nextWeek(W); c.t = DL.weekBounds(W1).start + DAY; await db.ref('orders/C1').update({ status: 'cancelled', cancelled_at: c.t });
  const e = DL.weekBounds(W1).end; await nightly(db, c, e);
  const s = await seal(db, c, W1, e + 5 * H);
  assert.deepStrictEqual([s.outcome, s.reason, db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W1}`)], ['abandoned', 'fis_invariant', null], '🔴 FIS-INVARIANT');   // kills_with: s8b-fis-invariant
});

// ── #621 fold: the publication order, the pass budget, the fence, the issuance isolation, the original's version, the frozen order time ──

test('PUB-ORDER (#621-1): a page that ends on a factura whose doc_key sorts AFTER the same week\'s NC resumes at the NC — the position is (week, kind rank, doc_key), never doc_key alone', async () => {
  // W+3 also cancels C2 (charged in W) and sells E1 ⇒ W+3 holds its factura AND an NC against W
  const { c, db, W3 } = await multiweek({ extraW3: async (db2, c2, wk) => { await db2.ref('orders/C2').update({ status: 'cancelled', cancelled_at: c2.t }); await cashOrder(db2, c2, 'E1', { at: DL.weekBounds(wk).start + 2 * DAY }); } });
  const NC3 = SC.docKeyOf('nc', PAYEE, W3, FAC(W));
  assert.ok(FAC(W3) > NC3 && bundleOf(db, W3).manifest.factura && bundleOf(db, W3).manifest.ncs[FAC(W)], 'premise (Codex\'s W2026-12-28): W+3 holds a factura AND an NC, the factura\'s key the greater');
  // 8 units: W 1+1, W+1 1+1, W+2 1+1, W+3 1 + its factura ⇒ the page ends ON W+3's factura
  await job(db, c, { pubPage: 8 }); c.t += 60000; await job(db, c, { pubPage: 8 });
  assert.ok(queue(db)[NC3], '🔴 PUB-ORDER: the NC after a greater-keyed factura is published on the next pass');   // pay8b-35
  assert.strictEqual(Object.keys(queue(db)).length, 6, 'every document of the four weeks, once');
});

async function emptyWeeks(n) {
  const w = await world(); const { c, db } = w; const weeks = [];
  let wk = W;
  for (let i = 0; i < n; i++) { wk = DL.nextWeek(wk); weeks.push(wk); const e = DL.weekBounds(wk).end; await nightly(db, c, e); assert.strictEqual((await seal(db, c, wk, e + 5 * H)).outcome, 'committed', `premise: ${wk}`); }
  return { ...w, weeks };
}

test('PUB-EMPTY-WEEKS (#621-2): ten committed EMPTY weeks — every week walked costs a unit, so a 5-unit pass stops after W (1 + its factura) and three empty weeks, its progress checkpointed there', async () => {
  const { c, db, weeks } = await emptyWeeks(10);
  const r = await job(db, c, { pubPage: 5 });
  assert.deepStrictEqual([r.published, db.getAt(`${FW.PUB}/${PAYEE}/week`)], [[{ payee: PAYEE, published: 1 }], weeks[3]], '🔴 PUB-EMPTY-WEEKS: every week walked costs a unit');   // pay8b-36
});

test('PUB-DEADLINE (#621-2): slow reads — the deadline is checked per WEEK and each page is checkpointed, so a pass that runs out of time keeps the weeks it walked', async () => {
  const { c, db, weeks } = await emptyWeeks(10);
  // each chain read now costs 20 s of the 60 s publication budget
  let slow = false; const ref = db.ref.bind(db);
  db.ref = (p) => { const r = ref(p); if (slow && typeof p === 'string' && /\/chain\//.test(p)) { const once = r.once.bind(r); r.once = async (...a) => { c.t += 20000; return once(...a); }; } return r; };
  slow = true; const r = await job(db, c, { pubPage: 50 }); slow = false;
  const at = db.getAt(`${FW.PUB}/${PAYEE}/week`);
  assert.ok(r.outcome === 'done' && typeof at === 'string' && at > W && at < weeks[9], `🔴 PUB-DEADLINE: stopped by the clock and checkpointed mid-walk (at ${at})`);
});

test('PUB-RR (#621-2, the round-robin discovery that replaces r5 §5.1\'s least-recently-published order): live payees are taken in key order after the durable cursor — a 2-unit pass serves one payee, the next pass the other', async () => {
  const { c, db } = await twoPayees();
  const who = (r) => r.published.filter((x) => x.published).map((x) => x.payee);
  const a = who(await job(db, c, { pubPage: 2 })); c.t += 60000; const b = who(await job(db, c, { pubPage: 2 }));
  assert.deepStrictEqual([a, b, db.getAt(`${FW.RR}/after`)], [[PAYEE], [PB], PB], '🔴 PUB-RR: one payee per pass, in turn');
});

test('LEASE-INC (#621-3): the takeover is ONE transaction that bumps the incarnation; a live lease held by another invocation refuses', async () => {
  const { c, db } = await W0();
  const t = c.t + 10 * DAY;
  const i1 = await FW.takeLease(db, 'A', t); const no = await FW.takeLease(db, 'B', t + 1000); const i2 = await FW.takeLease(db, 'B', t + FW.LEASE_MS + 1);
  assert.deepStrictEqual([no, i2 - i1, db.getAt(`${FW.LEASE}/inc`)], [null, 1, i2], '🔴 LEASE-INC: the takeover bumps the incarnation');
});

// worker A is paused at its n-th read of W's chain entry; B takes the lease after A's expires and runs to the end; then A resumes
async function staleAB({ n, rendererV = null, cai = false }) {
  let armed = false; let seen = 0; let release = null;
  const chainW = `${SR.ROOT}/payees/${PAYEE}/chain/${W}`;
  const { c, db } = await world({ onRead: async (p) => { if (armed && p === chainW && ++seen === n) { armed = false; await new Promise((r) => { release = r; }); } } });
  online(db); if (cai) await activateCai(db, c, 'factura', 'v001', SAR());
  armed = true; const pA = job(db, c, { invocationId: 'A', rendererV });
  for (let i = 0; !release; i++) { if (i > 5000) throw new Error('premise: worker A never reached its pause point'); await new Promise((r) => setImmediate(r)); }
  c.t += FW.LEASE_MS + 1; const rB = await job(db, c, { invocationId: 'B', rendererV });
  const afterB = { entry: queueAll(db)[FAC(W)], pub: db.getAt(`${FW.PUB}/${PAYEE}`) };
  release(); const rA = await pA;
  return { c, db, rA, rB, afterB };
}

test('STALE-HOLD (#621-3): A, paused after stamping, resumes after B stamped and held the same entry under a higher incarnation ⇒ A\'s hold write ABORTS (stale) — B\'s entry stands', async () => {
  const { db, rA, afterB } = await staleAB({ n: 2 });   // read 1: A's publication; read 2: A's step 1 on the stamped entry
  assert.ok(afterB.entry && afterB.entry.inc === 2 && afterB.entry.hold === 'renderer_not_ready', 'premise: B stamped and held the entry under inc 2');
  assert.deepStrictEqual([rA.outcome, queueAll(db)[FAC(W)]], ['stale', afterB.entry], '🔴 STALE-HOLD: a stale owner never overwrites a newer incarnation\'s write');   // pay8b-37
});

test('STALE-RESURRECT (#621-3): A, paused before its queue create, resumes after B issued the document ⇒ the TOMBSTONE refuses A (stale): no live entry comes back, the progress stays B\'s, one number', async () => {
  const { db, rA, afterB } = await staleAB({ n: 1, rendererV: 'v1', cai: true });
  assert.ok(bound(db)[FAC(W)], 'premise: B issued the document');   // what B left behind (tombstone or not) is the property, asserted below
  assert.deepStrictEqual([rA.outcome, queue(db), db.getAt(`${FW.PUB}/${PAYEE}`), nextOf(db, 'factura', 'v001')], ['stale', {}, afterB.pub, 2], '🔴 STALE-RESURRECT: an issued entry is never resurrected');   // pay8b-38
});

test('TOMBSTONE-INVISIBLE (#621-3): an issued document\'s tombstone is never taken by issuance and never changes a read — the statement and getFiscalDoc show it ISSUED', async () => {
  const { c, db } = await world(); online(db);
  await activateCai(db, c, 'factura', 'v001', SAR());
  await job(db, c, { rendererV: 'v1' });
  assert.deepStrictEqual(queueAll(db)[FAC(W)] && [queueAll(db)[FAC(W)].done, queueAll(db)[FAC(W)].tried_at], [true, -1], 'premise: the tombstone');
  c.t += 60000; const r = await job(db, c, { rendererV: 'v1' });
  const st = await call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W });
  const fd = await call(db, c, 'getFiscalDocCore', 'ownerX1', { payee_id: PAYEE, week_id: W, doc_ref: FAC(W) });
  assert.deepStrictEqual([r.issued, st.body.documents.factura.status, fd.status, fd.body.status, nextOf(db, 'factura', 'v001')], [[], 'issued', 200, 'issued', 2], '🔴 TOMBSTONE-INVISIBLE');
});

// two payees' facturas; the document whose verification READ fails is the first one the page takes
async function failingPair() {
  let armed = false; let dbr = null;
  const first = [FAC(W), FACB()].sort()[0]; const failPayee = first === FAC(W) ? PAYEE : PB; const healthy = first === FAC(W) ? FACB() : FAC(W);
  const chainF = `${SR.ROOT}/payees/${failPayee}/chain/${W}`;
  const w = await twoPayees({ readFail: (p) => armed && p === chainF && !!dbr.getAt(`${FW.QUEUE}/${first}`) });
  dbr = w.db;
  return { ...w, first, healthy, arm: () => { armed = true; } };
}

test('STARVATION (#621-4): a document whose verification keeps failing never starves the queue — its attempt is recorded BEFORE it is processed, so over three passes of one the healthy document is processed', async () => {
  const { c, db, first, healthy, arm } = await failingPair();
  arm();
  const keys = [];
  for (let i = 0; i < 3; i++) { const r = await job(db, c, { page: 1 }).catch((e) => ({ issued: [{ key: 'THROWN', hold: e.code }] })); keys.push(r.issued.map((x) => x.key)[0]); c.t += 60000; }
  assert.deepStrictEqual([keys.includes(healthy), queue(db)[first] && queue(db)[first].hold], [true, 'error'], '🔴 STARVATION: the healthy document progresses');   // covered by pay8b-15 (the stamp)
});

test('STARVATION-PAGE (#621-4): a failing document is handled ALONE — the healthy one behind it in the same page is still processed in that pass', async () => {
  const { c, db, first, healthy, arm } = await failingPair();
  await job(db, c, { page: 1 }); c.t += 60000;   // publish both; the first is tried once
  arm();
  const r = await job(db, c, { page: 2 }).catch((e) => ({ thrown: e.code, issued: [] }));
  assert.deepStrictEqual(r.issued.map((x) => [x.key, x.hold]).sort(), [[first, 'error'], [healthy, 'renderer_not_ready']].sort(), '🔴 STARVATION-PAGE: one failing document never aborts the page');   // pay8b-39
});

test('WORKER-ORIGINAL-VERSION (#621-5): an NC whose original factura is bound but whose CAI VERSION is gone is held original_unverified — the read side\'s own originalBound decides; no NC number is consumed', async () => {
  const { c, db } = await multiweek(); online(db);
  await activateCai(db, c, 'factura', 'v001', SAR());
  await job(db, c, { rendererV: 'v1' });   // the facturas are numbered; the NCs refused (no NC version yet)
  assert.ok(bound(db)[FAC(W)] && bound(db)[FAC(DL.nextWeek(DL.nextWeek(W)))], 'premise: both facturas bound');
  db.setAt(`${ISS.NODE}/types/factura/versions/v001`, null);   // the original's immutable version is gone
  await activateCai(db, c, 'nc', 'v001', SAR_NC()); c.t += 60000;
  const r = await job(db, c, { rendererV: 'v1' });
  assert.deepStrictEqual([r.issued.filter((x) => x.hold === 'original_unverified').length, nextOf(db, 'nc', 'v001')], [2, 1], '🔴 WORKER-ORIGINAL-VERSION: no NC on an original without its version');   // pay8b-40
});

test('REOPEN-CARRIED (#621-7): a dispatcher reopens a delivered cash order (permitted for an order without payment_flow: test:payouts-fiscal-rules R4) ⇒ its projection is not final ⇒ the seal CARRIES it (not_final) — no NC, no vanish', async () => {
  const { c, db } = await world();
  const W1 = DL.nextWeek(W); c.t = DL.weekBounds(W1).start + DAY; await db.ref('orders/C1').update({ status: 'preparing' });
  const e = DL.weekBounds(W1).end; await nightly(db, c, e);
  assert.strictEqual((await seal(db, c, W1, e + 5 * H)).outcome, 'committed', 'premise: W+1 committed');
  const b = bundleOf(db, W1);
  assert.deepStrictEqual([b.carried && b.carried.C1 && b.carried.C1.reason, b.manifest], [SC.CARRY ? SC.CARRY.not_final : 'not_final', { v: SC.MANIFEST_V, complete: true }], '🔴 REOPEN-CARRIED: carried, no NC');
});

// CREATED-AT-EDIT (S8b created_at fix, advisor 12-03): the rate, the order date (pre-live split), the payee as-of and the evidence routing key
// on the FROZEN snapshot time. A twin world without the edit is the oracle.
async function editWorld(edit) {
  const w = await world(); const { c, db } = w;
  const { appendRate } = require('../tools/set-commission-rate-core');
  await appendRate(db, '_default', { bp: 1200, effective_from: T0 + 3 * DAY }, () => 'r2', () => T0 + 3 * DAY - 2 * H);   // the REAL appender
  const W1 = DL.nextWeek(W); const at = DL.weekBounds(W1).start + DAY;
  placed(db, 'E1', { at }); await stamp(db, 'E1', at);
  if (edit) await db.ref('orders/E1').update({ created_at: T0 - 40 * DAY });   // the dispatcher's edit (permitted: test:payouts-fiscal-rules R5)
  await delivered(db, 'E1', at + H); c.t = at + 2 * H; await handoff(db, c, 'E1'); await EV.runDeriver({ db, clock: () => c.t });
  const e = DL.weekBounds(W1).end; await nightly(db, c, e);
  const s = await seal(db, c, W1, e + 5 * H);
  return { ...w, W1, s };
}
const opsOf = (db, id) => Object.values(db.getAt(OPS.NODE) || {}).filter((o) => o && o.order_id === id).map((o) => [o.family, o.payee_id]).sort();
const bundleW = (db, wk) => db.getAt(`${SR.ROOT}/bundle/${PAYEE}/${wk}/${db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${wk}/build_id`)}`);

test('CREATED-AT-EDIT (S8b created_at fix): a dispatcher edit of orders/{id}/created_at moves NOTHING on the payouts path — the evidence routing, the rate, the journal date (pre-live split) and the statement equal the unedited twin\'s', async () => {
  const a = await editWorld(true); const b = await editWorld(false);
  assert.ok(a.db.getAt('orders/E1/created_at') === T0 - 40 * DAY && a.db.getAt('ledger_alloc/E1/created_at') === b.db.getAt('ledger_alloc/E1/created_at'), 'premise: the order field edited, the snapshot untouched');
  assert.deepStrictEqual([opsOf(a.db, 'E1'), a.db.getAt('ledger/evidence_open/E1')], [opsOf(b.db, 'E1'), b.db.getAt('ledger/evidence_open/E1')], '🔴 CREATED-AT-EDIT: the evidence routing');   // pay8b-41 (evidence.js)
  const j = (db) => db.getAt('ledger/orders/E1/journals') || {};
  const lines = (db) => Object.fromEntries(Object.entries(j(db)).map(([k, x]) => [k, x.lines]));
  const dates = (db) => Object.fromEntries(Object.entries(j(db)).map(([k, x]) => [k, x.date]));
  assert.deepStrictEqual(lines(a.db), lines(b.db), '🔴 CREATED-AT-EDIT: the rate');   // pay8b-42 (rebuild.js:89)
  assert.deepStrictEqual(dates(a.db), dates(b.db), '🔴 CREATED-AT-EDIT: the order date');   // pay8b-43 (projector.js)
  // inputs_hash covers the RAW sources (the edited order record included), so it alone may differ; everything stated must not
  const noHash = (v) => (v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'inputs_hash').map(([k, x]) => [k, noHash(x)])) : v);
  const stated = (w) => { const o = bundleW(w.db, w.W1); return [w.s.outcome, noHash(o && o.orders && o.orders.E1), o && o.obligation_cents]; };
  assert.deepStrictEqual(stated(a), stated(b), '🔴 CREATED-AT-EDIT: the payee and the statement');   // pay8b-44 (seal-core)
});

// NC-ALLOC-ORDER (Codex #625, P2-6; advisor ruling 12-03): two outstanding capacities ARE reachable with the real writers. A dispatcher may
// DELETE a delivered, offer-free cash order (canonical rules; test:payouts-fiscal-rules R6), and createOrder re-creates the SAME id, so its
// builder overwrites ledger_alloc/{id} and its frozen time (index.js createOrder, the live path, unchanged: rule 27). Rates by the REAL
// appender: 10 % ⇒ 20 % from W+3 ⇒ 10 % from W+4. Charged 10 % in W, re-created at 20 % in W+3 (a second charge), re-created at 10 % in
// W+4 (a reduction) ⇒ newest-first (THE specified allocation) credits W+3; oldest-first or doc_key order would credit W. Pinned here.
test('NC-ALLOC-ORDER (#625): delete + re-create of the same cash order across rate changes ⇒ two outstanding capacities; the reduction credits the NEWEST invoiced week', async () => {
  const { c, db } = await world();
  const { appendRate } = require('../tools/set-commission-rate-core');
  const W1 = DL.nextWeek(W); const W2 = DL.nextWeek(W1); const W3 = DL.nextWeek(W2); const W4 = DL.nextWeek(W3);
  await appendRate(db, '_default', { bp: 2000, effective_from: DL.weekBounds(W3).start }, () => 'r20', () => DL.weekBounds(W3).start - 2 * H);
  await appendRate(db, '_default', { bp: 1000, effective_from: DL.weekBounds(W4).start }, () => 'r10b', () => DL.weekBounds(W4).start - 2 * H);
  const sealWeek = async (wk) => { const e = DL.weekBounds(wk).end; await nightly(db, c, e); const s = await seal(db, c, wk, e + 5 * H); assert.strictEqual(s.outcome, 'committed', `premise: ${wk} (${s.reason || ''})`); };
  for (const wk of [W1, W2]) await sealWeek(wk);   // quiet weeks
  // the dispatcher's delete (R6), then createOrder's builder + snapshot writer re-create the SAME id (a NEW frozen time ⇒ the rate of that
  // time). The cash evidence froze the order's routing ONCE (cash_due: driver, partition, delivered_at, total), so the dispatcher writes the
  // ORIGINAL delivery time back (R7, Codex #628: the REAL transition under the canonical rules) — the re-created order is 'new' with no
  // driver, so the SAME driver is assigned and completes it through the REAL completion batch (delivered_by_driver_uid created by the
  // driver, as the rules require), then the dispatcher overwrites delivered_at (now existing) with the original. The deriver, running as
  // scheduled, then finds the routing unchanged and holds nothing.
  const orig = { delivered_at: db.getAt('orders/C1/delivered_at'), driver: db.getAt('orders/C1/delivered_by_driver_uid') };
  const recreate = async (wk) => {
    c.t = DL.weekBounds(wk).start + DAY;
    // THE shared transition (test/_payouts-recreate.js, Codex #629): the SAME helper test:payouts-fiscal-rules R7 runs under the canonical
    // rules — delete + re-create, ASSIGN the task, the driver's FULL real completion batch, the dispatcher's delivered_at overwrite
    await RC.recreateDelivered({ recreate: async () => { await db.ref('orders/C1').remove(); placed(db, 'C1', { at: c.t }); await stamp(db, 'C1', c.t); },
      dispatcherDb: db, driverDb: db, orderId: 'C1', driverUid: orig.driver, assignedAt: c.t, completedAt: c.t + H, originalDeliveredAt: orig.delivered_at });
    assert.deepStrictEqual([db.getAt('orders/C1/status'), db.getAt('orders/C1/delivered_by_driver_uid'), db.getAt('orders/C1/delivered_at')], ['delivered', orig.driver, orig.delivered_at], 'premise: delivered by the same driver, at the original time');
    c.t += 2 * H; await EV.runDeriver({ db, clock: () => c.t });
    assert.strictEqual(db.getAt('ledger/evidence_open/C1'), null, `premise: ${wk}: the routing matches the frozen one, nothing held`);
  };
  await recreate(W3); await sealWeek(W3);
  await recreate(W4); await sealWeek(W4);
  const f = db.getAt(`${SR.ROOT}/fis/${PAYEE}/C1`);
  assert.ok(f && f.inv && f.inv[W] && f.inv[W3] && f.inv[W3].commission > 0, 'premise: two invoiced weeks for one order (W at 10 %, W+3 the 20 % increment)');
  const m4 = bundleOf(db, W4).manifest;
  assert.deepStrictEqual(Object.keys((m4 && m4.ncs) || {}), [FAC(W3)], '🔴 NC-ALLOC-ORDER: the reduction credits the NEWEST invoiced week');
  assert.deepStrictEqual([f.inv[W3].rem_commission, f.inv[W].rem_commission > 0], [0, true], 'the newest entry spent first, the oldest untouched');
});
