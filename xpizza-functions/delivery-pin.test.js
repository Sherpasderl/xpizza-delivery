'use strict';
// V-6 delivery PIN core (PLAN-capp-v6-gaps-r4 V-6; data model PLAN-delivery-pin-r1 §1) over the honest RTDB model:
//   V6-C-CONFIG   platform_config/delivery_pin read: a valid min_food_cents is used; absent ⇒ the default 150000 (no alert);
//                 unreadable / malformed ⇒ the default + ONE code-only alert line (never «PIN on everything», never «no PIN»)
//   V6-C-DECIDE   decide(): capp (orders-app) DELIVERY only; food (the ledger's ONE formula over the order's own snapshot) ≥ min ⇒ PIN;
//                 = min − 1 ⇒ none; pickup / forms ⇒ none
//   V6-C-ENFORCED pinEnforced(cfg, rid): enforce_all === true OR enforce_rids[rid] === true — nothing else enforces
//   V6-C-ISSUE    issuePinIfAbsent: create-if-absent (a 4-digit PIN, attempts 0); a second issue never replaces it (concurrent callers
//                 converge on the first record)
// Run: node delivery-pin.test.js
const assert = require('assert');
const { makeHonestDb } = require('./_honest-rtdb-model');
const DP = require('./delivery-pin');
const LA = require('./ledger/alloc-snapshot');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const capture = () => { const out = []; const o = { log: console.log, warn: console.warn, error: console.error }; for (const k of Object.keys(o)) console[k] = (...a) => out.push(a.map(String).join(' ')); return { out, done: () => Object.assign(console, o) }; };
// the request shapes, through the REAL mode builder (ledger/alloc-snapshot modeOf) over a body as entry-mode.js leaves it: an app order
// carries the forced marker (with or without any header), a legacy form order carries none
const APP_HDR = { app: 'orders', deployment: 'orders-app' }; const FORM_HDR = { deployment: 'orders-xpizza' };
const M_APP = LA.modeOf({ body: { entry_mode: 'app' }, clientHdr: APP_HDR }); const M_APP_BARE = LA.modeOf({ body: { entry_mode: 'app' }, clientHdr: undefined });
const M_FORM = LA.modeOf({ body: {}, clientHdr: FORM_HDR }); const M_SDK = LA.modeOf({ sdk: true, body: {}, clientHdr: undefined });
// the order record the placement writes (its money fields) → the ledger snapshot built in the same update (the real snapshotOf)
const orderOf = ({ total, delivery = 5000, promo = 0, tip = 2000, type = 'delivery' }) => ({ restaurant_id: 'x_pizza', created_at: 1, payment_method: 'cash', order_type: type,
  total_cents: total, subtotal_cents: Math.round(total / 1.15), tax_cents: total - Math.round(total / 1.15), delivery_cents: delivery, promo_discount_cents: promo, tip_cents: tip });
const snap = (o, m = M_APP) => LA.snapshotOf(o, m);

(async () => {
  await cell('V6-C-CONFIG: valid min used; absent ⇒ default silently; unreadable / out-of-domain ⇒ default + a code-only alert per bad field; the selector stands', async (L) => {
    const rd = async (db) => { const c = capture(); try { return [await DP.readPinConfig(db), c.out]; } finally { c.done(); } };
    let [r, out] = await rd(makeHonestDb({ platform_config: { delivery_pin: { min_food_cents: 90000, enforce_rids: { x_pizza: true } } } }));
    assert.deepStrictEqual([r.cfg.min_food_cents, r.fallback, out], [90000, false, []], `🔴 ${L}: valid`);
    [r, out] = await rd(makeHonestDb({}));
    assert.deepStrictEqual([r.cfg.min_food_cents, r.fallback, out], [150000, false, []], `🔴 ${L}: absent ⇒ the default, no alert`);
    // field by field (delivery-pin-config effective): a bad NUMBER falls back alone, with its own code — the selector beside it stands
    [r, out] = await rd(makeHonestDb({ platform_config: { delivery_pin: { min_food_cents: 'lots', enforce_rids: { x_pizza: true } } } }));
    assert.deepStrictEqual([r.cfg.min_food_cents, r.fallback, out, DP.pinEnforced(r.cfg, 'x_pizza')], [150000, true, ['delivery_pin_config_fallback threshold'], true], `🔴 ${L}: a malformed threshold`);
    [r, out] = await rd(makeHonestDb({ platform_config: { delivery_pin: { min_food_cents: 1, max_attempts: 99, enforce_all: true } } }));
    assert.deepStrictEqual([r.cfg.min_food_cents, r.cfg.max_attempts, r.fallback, out, DP.pinEnforced(r.cfg, 'any_rid')], [150000, 5, true, ['delivery_pin_config_fallback threshold', 'delivery_pin_config_fallback attempts'], true], `🔴 ${L}: out-of-domain numbers ⇒ the defaults; enforcement unchanged`);
    [r, out] = await rd(makeHonestDb({ platform_config: { delivery_pin: 'on' } }));
    assert.deepStrictEqual([r.cfg, r.fallback, out], [{ min_food_cents: 150000, max_attempts: 5 }, true, ['delivery_pin_config_fallback malformed']], `🔴 ${L}: a node that is not an object`);
    [r, out] = await rd(makeHonestDb({}, { beforeRead: async (p) => { if (p.startsWith('platform_config/delivery_pin')) throw new Error('unavailable'); } }));
    assert.deepStrictEqual([r.cfg.min_food_cents, r.fallback, out], [150000, true, ['delivery_pin_config_fallback unreadable']], `🔴 ${L}: unreadable`);
  });
  await cell('V6-C-DECIDE: capp delivery only; food (total − net envío − tip, over the real snapshot) ≥ min ⇒ PIN', async (L) => {
    const cfg = { min_food_cents: 150000 };
    // food = total − (delivery − promo) − tip: total 157000, delivery 5000, promo 0, tip 2000 ⇒ food 150000 (= min)
    const at = orderOf({ total: 157000 }); const below = orderOf({ total: 156999 }); const promo = orderOf({ total: 154000, promo: 3000 });
    assert.strictEqual(require('./food-total').foodParts(snap(at)).food, 150000, `${L}: premise, the snapshot's food`);
    assert.strictEqual(DP.decide(snap(at), cfg), true, `🔴 ${L}: = min ⇒ PIN`);
    assert.strictEqual(DP.decide(snap(below), cfg), false, `🔴 ${L}: min − 1 ⇒ none`);
    assert.strictEqual(DP.decide(snap(promo), cfg), true, `🔴 ${L}: a promo lowers NET envío (food 151000) ⇒ PIN`);
    assert.strictEqual(DP.decide(snap(at, M_FORM), cfg), false, `🔴 ${L}: forms never`);
    const pk = orderOf({ total: 900000, type: 'pickup' }); assert.strictEqual(DP.decide(snap(pk), cfg), false, `🔴 ${L}: pickup never`);
  });
  await cell('V6-C-ENFORCED: enforce_all OR enforce_rids[rid] — nothing else', async (L) => {
    const M = [[{}, 'a', false], [{ enforce_all: true }, 'a', true], [{ enforce_rids: { a: true } }, 'a', true], [{ enforce_rids: { a: true } }, 'b', false], [{ enforce_all: 'yes' }, 'a', false], [{ enforce_rids: { a: 1 } }, 'a', false]];
    for (const [cfg, rid, want] of M) assert.strictEqual(DP.pinEnforced(cfg, rid), want, `🔴 ${L}: ${JSON.stringify([cfg, rid])}`);
  });
  await cell('V6-C-ISSUE: create-if-absent — a 4-digit PIN, attempts 0; a second issue never replaces it', async (L) => {
    const db = makeHonestDb({ orders: { o1: { status: 'preparing' } } });
    const a = await DP.issuePinIfAbsent(db, 'o1', { owner_uid: 'u1', now: 10 });
    assert.ok(/^\d{4}$/.test(a.pin) && a.attempts === 0 && a.owner_uid === 'u1' && a.issued_at === 10, `🔴 ${L}: ${JSON.stringify(a)}`);
    const b = await DP.issuePinIfAbsent(db, 'o1', { owner_uid: 'u2', now: 20 });
    assert.deepStrictEqual(b, a, `🔴 ${L}: the first record stands`);
    assert.deepStrictEqual((await db.ref('delivery_pins/o1').once('value')).val(), a, `🔴 ${L}: stored once`);
  });
  await cell('V6-C-MODE: «app delivery» is the snapshot\'s RESOLVED mode, never a client header (entry-mode r1 §5)', async (L) => {
    const cfg = { min_food_cents: 150000 }; const o = orderOf({ total: 157000 });
    assert.deepStrictEqual([M_APP.mode, M_APP_BARE.mode, M_SDK.mode, M_FORM.mode], ['app', 'app', 'sdk', 'direct'], `${L}: premise, the real mode builder`);
    assert.strictEqual(DP.decide(snap(o, M_APP), cfg), true, `🔴 ${L}: the app (its header present)`);
    assert.strictEqual(DP.decide(snap(o, M_APP_BARE), cfg), true, `🔴 ${L}: an app order with NO header (a form-less restaurant) gets its PIN`);
    assert.strictEqual(DP.decide(snap(o, M_SDK), cfg), true, `🔴 ${L}: the SDK finish`);
    assert.strictEqual(DP.decide(snap(o, M_FORM), cfg), false, `🔴 ${L}: a legacy form order stays PIN-free`);
    assert.strictEqual(DP.decide(snap(o, LA.modeOf({ body: {}, clientHdr: undefined })), cfg), false, `🔴 ${L}: a headerless form order stays PIN-free`);
    assert.strictEqual(DP.decide(LA.snapshotOf(o, { ...M_FORM, evidence: { client_app: 'orders', client_deployment: 'orders-app' } }), cfg), false, `🔴 ${L}: a direct snapshot is PIN-free whatever deployment evidence it carries (the header is not the authority)`);
    assert.strictEqual(DP.appDelivery(LA.snapshotOf(null, M_APP)), false, `🔴 ${L}: the fallback snapshot is never an app delivery`);
    assert.strictEqual(DP.appDelivery(snap(orderOf({ total: 157000, type: 'pickup' }), M_APP)), false, `🔴 ${L}: pickup never`);
    for (const m of [M_APP, M_APP_BARE, M_SDK, M_FORM]) assert.strictEqual(Object.keys(DP.placementPinUpdates('o1', snap(o, m), cfg, { now: 2 })).includes('delivery_pins/o1'), m.mode !== 'direct', `🔴 ${L}: placement agrees with decide (${m.mode})`);
  });
  // ── the driver / Central cores (r4.2 §2.2–2.5 + r4 state) over a REAL issued PIN ──
  const task = (uid, st = 'accepted', at = 100) => ({ [`o9_delivery`]: { assigned_driver_id: uid, status: st, assigned_at: at } });
  const world = async (extra = {}, cfg = { enforce_rids: { x_pizza: true } }) => {
    const db = makeHonestDb({ orders: { o9: { restaurant_id: 'x_pizza', status: 'out_for_delivery' } }, tasks: task('drv_a'), platform_config: { delivery_pin: cfg }, ...extra });
    const rec = await DP.issuePinIfAbsent(db, 'o9', { owner_uid: 'u1', now: 1 }); return { db, rec };
  };
  await cell('V6-V-MATCH: the current task owner + the right PIN ⇒ 200 cleared for the uid (UID-only, r4.2), one event; a repeat is idempotent', async (L) => {
    const { db, rec } = await world();
    const r = await DP.verifyCore(db, { uid: 'drv_a', orderId: 'o9', pin: rec.pin, now: 5 });
    const n1 = (await db.ref('delivery_pins/o9').once('value')).val();
    assert.deepStrictEqual([r.status, n1.cleared && [n1.cleared.via, n1.cleared.for_driver, n1.cleared.at], n1.seq, n1.events && n1.events[1] && n1.events[1].kind], [200, ['pin', 'drv_a', 5], 1, 'verified'], `🔴 ${L}: ${JSON.stringify([r, n1])}`);
    assert.strictEqual((await DP.verifyCore(db, { uid: 'drv_a', orderId: 'o9', pin: rec.pin, now: 6 })).status, 200, `🔴 ${L}: idempotent`);
  });
  await cell('V6-V-MISS-LOCK: a miss ⇒ 422 attempts_left; at max_attempts ⇒ locked (423), even with the right PIN', async (L) => {
    const { db, rec } = await world({}, { enforce_rids: { x_pizza: true }, max_attempts: 3 });
    const wrong = rec.pin === '0000' ? '1111' : '0000';
    const a = await DP.verifyCore(db, { uid: 'drv_a', orderId: 'o9', pin: wrong, now: 5 }); const b = await DP.verifyCore(db, { uid: 'drv_a', orderId: 'o9', pin: wrong, now: 6 });
    const c = await DP.verifyCore(db, { uid: 'drv_a', orderId: 'o9', pin: wrong, now: 7 }); const d = await DP.verifyCore(db, { uid: 'drv_a', orderId: 'o9', pin: rec.pin, now: 8 });
    assert.deepStrictEqual([a.status, a.body.attempts_left, b.body.attempts_left, c.status, d.status], [422, 2, 1, 423, 423], `🔴 ${L}: ${JSON.stringify([a, b, c, d])}`);
  });
  await cell('V6-V-FOREIGN: another driver, a finished task, a final order, a malformed PIN ⇒ refused, nothing written', async (L) => {
    const { db, rec } = await world();
    const before = JSON.stringify((await db.ref('delivery_pins/o9').once('value')).val());
    const r1 = await DP.verifyCore(db, { uid: 'drv_b', orderId: 'o9', pin: rec.pin, now: 5 });
    const r2 = await DP.verifyCore(db, { uid: 'drv_a', orderId: 'o9', pin: '12a4', now: 5 });
    await db.ref('orders/o9/status').set('delivered'); const r3 = await DP.verifyCore(db, { uid: 'drv_a', orderId: 'o9', pin: rec.pin, now: 5 });
    assert.deepStrictEqual([r1.status, r2.status, r3.status], [403, 400, 409], `🔴 ${L}: ${JSON.stringify([r1, r2, r3])}`);
    assert.strictEqual(JSON.stringify((await db.ref('delivery_pins/o9').once('value')).val()), before, `🔴 ${L}: nothing written`);
  });
  await cell('V6-ST-STATE: not_required (no node) / bypassed (not enforced) / open / cleared / locked — secret-free', async (L) => {
    const st = async (db) => (await DP.stateCore(db, { uid: 'drv_a', orderId: 'o9' })).body;
    const none = makeHonestDb({ orders: { o9: { restaurant_id: 'x_pizza', status: 'out_for_delivery' } }, tasks: task('drv_a'), platform_config: { delivery_pin: { enforce_all: true } } });
    const { db: off } = await world({}, {}); const { db: on, rec } = await world();
    const s1 = await st(none); const s2 = await st(off); const s3 = await st(on);
    await DP.verifyCore(on, { uid: 'drv_a', orderId: 'o9', pin: rec.pin, now: 5 }); const s4 = await st(on);
    assert.deepStrictEqual([s1.state, s2.state, s3.state, s4.state], ['not_required', 'bypassed', 'open', 'cleared'], `🔴 ${L}: ${JSON.stringify([s1, s2, s3, s4])}`);
    assert.ok(![s1, s2, s3, s4].some((x) => JSON.stringify(x).includes(rec.pin)), `🔴 ${L}: never the PIN`);
  });
  await cell('V6-O-OVERRIDE: Central clears for the CURRENT task owner, audited (reason, note), one event; a final order is refused', async (L) => {
    const { db } = await world();
    const r = await DP.overrideCore(db, { by: 'disp_1', orderId: 'o9', reason: 'no_contesta', note: '', now: 5 });
    const n1 = (await db.ref('delivery_pins/o9').once('value')).val();
    assert.deepStrictEqual([r.status, n1.cleared.via, n1.cleared.for_driver, n1.cleared.by, n1.cleared.reason, n1.events[1].kind], [200, 'override', 'drv_a', 'disp_1', 'no_contesta', 'override'], `🔴 ${L}: ${JSON.stringify([r, n1])}`);
    assert.strictEqual((await DP.overrideCore(db, { by: 'disp_1', orderId: 'o9', reason: 'otro', note: '', now: 6 })).status, 400, `🔴 ${L}: otro needs a note`);
  });
  await cell('V6-PURGE: terminal ⇒ the PIN value is removed, final + the audit kept', async (L) => {
    const { db } = await world();
    await DP.pinOnOrderStatus(db, 'o9', 'delivered', 9);
    const n1 = (await db.ref('delivery_pins/o9').once('value')).val();
    assert.ok(n1 && n1.pin === undefined && n1.final === 'delivered' && n1.issued_at === 1, `🔴 ${L}: ${JSON.stringify(n1)}`);
  });
  // ── RECOVERY (advisor 11-27) ──
  const recWorld = (alloc, pins) => makeHonestDb({ orders: { o9: { restaurant_id: 'x_pizza', status: 'out_for_delivery', customer_uid: 'u1' } }, tasks: task('drv_a'),
    platform_config: { delivery_pin: { enforce_rids: { x_pizza: true } } }, ...(alloc ? { ledger_alloc: { o9: alloc } } : {}), ...(pins ? { delivery_pins: { o9: pins } } : {}) });
  await cell('V6-REC-LOST: a lost issue (snapshot above threshold, no record) is recovered at the driver\'s read: open, a PIN issued for the owner', async (L) => {
    const db = recWorld(snap(orderOf({ total: 200000 })));
    const s1 = (await DP.stateCore(db, { uid: 'drv_a', orderId: 'o9', now: 3 })).body;
    const rec = (await db.ref('delivery_pins/o9').once('value')).val();
    assert.ok(s1.state === 'open' && rec && /^\d{4}$/.test(rec.pin) && rec.owner_uid === 'u1', `🔴 ${L}: ${JSON.stringify([s1, rec])}`);
  });
  await cell('V6-REC-NEVER-REDECIDED: an existing record stands even when the snapshot now says below threshold', async (L) => {
    const db = recWorld(snap(orderOf({ total: 1000 })), { pin: '4821', issued_at: 1, attempts: 0, seq: 0 });
    assert.strictEqual((await DP.stateCore(db, { uid: 'drv_a', orderId: 'o9', now: 3 })).body.state, 'open', `🔴 ${L}`);
    assert.strictEqual((await db.ref('delivery_pins/o9/pin').once('value')).val(), '4821', `🔴 ${L}: the same PIN`);
  });
  await cell('V6-REC-BELOW / PICKUP: a below-threshold or pickup snapshot never gets a PIN at recovery', async (L) => {
    for (const o of [orderOf({ total: 100000 }), orderOf({ total: 900000, type: 'pickup' })]) {
      const db = recWorld(snap(o));
      assert.strictEqual((await DP.stateCore(db, { uid: 'drv_a', orderId: 'o9', now: 3 })).body.state, 'not_required', `🔴 ${L}: ${o.order_type}`);
      assert.strictEqual((await db.ref('delivery_pins/o9').once('value')).val(), null, `🔴 ${L}: nothing issued`);
    }
  });
  await cell('V6-REC-ABSENT: no snapshot ⇒ not_required + ONE code-only alert (never blocks a delivery on our own missing data)', async (L) => {
    const db = recWorld(null); const c = capture();
    let st; try { st = (await DP.stateCore(db, { uid: 'drv_a', orderId: 'o9', now: 3 })).body.state; } finally { c.done(); }
    assert.deepStrictEqual([st, c.out], ['not_required', ['delivery_pin_snapshot_absent']], `🔴 ${L}: ${JSON.stringify([st, c.out])}`);
  });
  await cell('V6-PLACE: placementPinUpdates carries the record only when the snapshot decides so', async (L) => {
    const cfg = { min_food_cents: 150000 };
    const yes = DP.placementPinUpdates('o1', snap(orderOf({ total: 157000 })), cfg, { owner_uid: 'u1', now: 2 });
    assert.ok(yes['delivery_pins/o1'] && /^\d{4}$/.test(yes['delivery_pins/o1'].pin), `🔴 ${L}: ${JSON.stringify(yes)}`);
    const no = DP.placementPinUpdates('o1', snap(orderOf({ total: 156999 })), cfg, { now: 2 });
    assert.deepStrictEqual(Object.keys(no), ['delivery_pin_decisions/o1'], `🔴 ${L}: below ⇒ only the (negative) decision`);
    assert.strictEqual(no['delivery_pin_decisions/o1'].required, false, `🔴 ${L}: below ⇒ required:false persisted`);
  });
  await cell('V6-O-NOTE: an override event carries its reason AND note, immutably — a later override never erases the earlier explanation', async (L) => {
    const { db } = await world();
    await DP.overrideCore(db, { by: 'disp_1', orderId: 'o9', reason: 'otro', note: 'cliente en el portón', now: 5 });
    await DP.overrideCore(db, { by: 'disp_2', orderId: 'o9', reason: 'no_contesta', note: '', now: 6 });
    const ev = (await db.ref('delivery_pins/o9/events').once('value')).val();
    assert.deepStrictEqual([ev[1].note, ev[1].reason, ev[2].reason, ev[2].note], ['cliente en el portón', 'otro', 'no_contesta', undefined], `🔴 ${L}: ${JSON.stringify(ev)}`);
  });
  await cell('V6-PROJ: the projector writes one immutable audit row per event, the pin_locked alert while locked (gone after an override), the active index until terminal', async (L) => {
    const { db, rec } = await world({}, { enforce_rids: { x_pizza: true }, max_attempts: 3 });
    const wrong = rec.pin === '0000' ? '1111' : '0000';
    for (let i = 0; i < 3; i++) await DP.verifyCore(db, { uid: 'drv_a', orderId: 'o9', pin: wrong, now: 10 + i });
    await DP.projectPin(db, 'o9');
    const alert1 = (await db.ref('dispatcher_alerts/pin_locked_o9').once('value')).val();
    await DP.overrideCore(db, { by: 'disp_1', orderId: 'o9', reason: 'sin_codigo', note: '', now: 20 }); await DP.projectPin(db, 'o9');
    const alert2 = (await db.ref('dispatcher_alerts/pin_locked_o9').once('value')).val();
    const audit = (await db.ref('delivery_pin_audit/o9').once('value')).val();
    await DP.pinOnOrderStatus(db, 'o9', 'delivered', 30); await DP.projectPin(db, 'o9');
    assert.ok(alert1 && alert1.type === 'pin_locked' && alert2 === null && Object.keys(audit).length === 4 && (await db.ref('dispatcher_alerts/pin_locked_o9').once('value')).val() === null, `🔴 ${L}: ${JSON.stringify([alert1, alert2, Object.keys(audit || {})])}`);
  });
  await cell('V6-PROJ-OVERLAP: a projector that wrote «locked» while the order was purged converges to NO alert (apply-then-verify)', async (L) => {
    let reads = 0; let purged = false; let dbRef = null;
    const { db, rec } = await (async () => {
      const d = makeHonestDb({ orders: { o9: { restaurant_id: 'x_pizza', status: 'out_for_delivery' } }, tasks: task('drv_a'), platform_config: { delivery_pin: { enforce_all: true, max_attempts: 3 } } },
        { beforeRead: async (pth, api) => { if (pth === 'delivery_pins/o9' && dbRef && ++reads === 3 && !purged) { purged = true; await api.ref('orders/o9/status').set('cancelled'); await DP.pinOnOrderStatus(api, 'o9', 'cancelled', 99); } } });
      const r = await DP.issuePinIfAbsent(d, 'o9', { owner_uid: 'u1', now: 1 }); return { db: d, rec: r };
    })();
    const wrong = rec.pin === '0000' ? '1111' : '0000';
    for (let i = 0; i < 3; i++) await DP.verifyCore(db, { uid: 'drv_a', orderId: 'o9', pin: wrong, now: 10 + i });
    dbRef = db; await DP.projectPin(db, 'o9');   // read #1 events, #2 the loop (locked ⇒ alert written), #3 the verify ⇒ the purge lands first
    assert.ok(purged, `${L}: premise, the purge overlapped the projector`);
    assert.strictEqual((await db.ref('dispatcher_alerts/pin_locked_o9').once('value')).val(), null, `🔴 ${L}: converged to no alert`);
  });
  // ── #436: the real per-path snapshots, the ONCE decision, terminal-safe issuance ──
  const cappMode = M_APP;
  const liveRec = (extra = {}) => ({ ...orderOf({ total: 200000 }), status: 'pending_payment', payment_method: 'online', customer_uid: 'u1', ...extra });
  await cell('V6-REC-HOSTED: a lost issue on a HOSTED order recovers from the attempt snapshot written by the REAL acquireHostedAttempt', async (L) => {
    const db = makeHonestDb({}); const rec = liveRec();
    const r = await require('./pixelpay-hosted-charge').acquireHostedAttempt(db, 'oh1', rec, 'fp1', 1000, [], undefined, undefined, null, false, false, false, false, null, null, rec.tip_cents, false, null, LA.snapshotOf(rec, cappMode));
    assert.strictEqual(r.outcome, 'claimed', `${L}: premise, the real acquire claimed (${JSON.stringify(r).slice(0, 160)})`);
    assert.strictEqual((await db.ref('ledger_alloc/oh1').once('value')).val(), null, `${L}: premise, no cash snapshot`);
    const got = await DP.ensurePin(db, 'oh1', 2000);
    assert.ok(got && /^\d{4}$/.test(got.pin) && (await db.ref('delivery_pin_decisions/oh1/required').once('value')).val() === true, `🔴 ${L}: ${JSON.stringify(got)}`);
  });
  await cell('V6-REC-SDK: a lost issue on an SDK order recovers from the SDK record snapshot (the coordinator\'s own expression, the REAL createRecord)', async (L) => {
    const rec = liveRec({ payment_flow: 'sdk_auth_v1' }); const db = makeHonestDb({ orders: { os1: rec } });
    await require('./payments/sdk/record').createRecord(db, 'os1', { flow: 'sdk_auth_v1', phase: 'open', committed_revision: 0, fulfillment_total_cents: rec.total_cents, created_at: 1, ttl_at: 9e15,
      ledger: LA.snapshotOf(rec, LA.modeOf({ sdk: true, clientHdr: { app: null, deployment: 'orders-app' } })) });
    const got = await DP.ensurePin(db, 'os1', 2000);
    assert.ok(got && /^\d{4}$/.test(got.pin), `🔴 ${L}: ${JSON.stringify(got)}`);
  });
  await cell('V6-ONCE-NEG: a placed order decided NOT required stays so after the threshold is lowered (never re-decided)', async (L) => {
    const o = { ...orderOf({ total: 107000 }), status: 'preparing' };   // food 100000 < 150000
    const reads = []; const db = makeHonestDb({ orders: { on1: o }, ledger_alloc: { on1: snap(o) } }, { beforeRead: async (pth) => { reads.push(pth); } });
    await db.ref().update(DP.placementPinUpdates('on1', snap(o), { min_food_cents: 150000 }, { now: 1 }));
    await db.ref('platform_config/delivery_pin').set({ min_food_cents: 90000 });
    reads.length = 0;
    assert.strictEqual(await DP.ensurePin(db, 'on1', 2), null, `🔴 ${L}: not re-decided`);
    assert.ok(!reads.some((x) => x.startsWith('ledger_alloc') || x.startsWith('platform_config')), `🔴 ${L}: a stored «not required» answers from the decision alone (no snapshot / setting read: ${reads})`);
    assert.strictEqual((await db.ref('delivery_pins/on1').once('value')).val(), null, `🔴 ${L}: no PIN`);
  });
  await cell('V6-TERM-ISSUE: issuance refuses a terminal / ever-cancelled order; a cancel landing DURING issuance purges it (post-check) and returns nothing', async (L) => {
    for (const o of [{ status: 'cancelled' }, { status: 'delivered' }, { status: 'preparing', cancelled_at: 5 }]) {
      const db = makeHonestDb({ orders: { ot: o } });
      assert.strictEqual(await DP.issuePinIfAbsent(db, 'ot', { now: 1 }), null, `🔴 ${L}: ${JSON.stringify(o)}`);
      assert.strictEqual((await db.ref('delivery_pins/ot').once('value')).val(), null, `🔴 ${L}: nothing written`);
    }
    let raced = false;
    const db = makeHonestDb({ orders: { or: { status: 'preparing' } } }, { beforeTx: async (p, api) => { if (!raced && p === 'delivery_pins/or') { raced = true; await api.ref('orders/or/status').set('cancelled'); } } });
    const got = await DP.issuePinIfAbsent(db, 'or', { now: 1 });
    const node = (await db.ref('delivery_pins/or').once('value')).val();
    assert.ok(raced && got === null && node && node.pin === undefined && node.final === 'cancelled', `🔴 ${L}: ${JSON.stringify([got, node])}`);
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`delivery-pin: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
