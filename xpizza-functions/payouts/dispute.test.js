'use strict';
// PAYOUTS S10 (PLAN-payouts-s10-FINAL §3.1 + Appendix B) — the disputes server: open, eligibility, repair, decide (admin + SLA), poster,
// photo, sweep, merchant + admin reads. Every input comes from a REAL writer (the shared payouts world, test/_payouts-world.js): the orders
// (createOrder's builder), the delivery (the REAL completion batch) + its attribution (driver-attribution.writeDeliveryAttribution, the
// Piece-1 CAS), the hosted card payment (the REAL webhook) and its refund (the REAL voidOrRefund), the cancel, the nightly projection and
// the REAL seal (the verified bundle whose reversal IS the charge). The storage is a fake with real generation semantics (create-only PUT
// precondition, generation-pinned read / delete) — never laxer than GCS on the properties the cells assert.
// RED first: written before the build ran; every §3.2 mutant dies at a 🔴 assertion (catalogue: ~/Downloads/xpizza-3a-scratch-saved/s10/s10-mutants.json).
// Run: node --test payouts/dispute.test.js
const test = require('node:test');
const assert = require('node:assert');
const PW = require('../test/_payouts-world');
const DL = require('../driver-ledger/ledger-core');
const SR = require('../ledger/seal-run');
const OPS = require('../ledger/ops');
const { idOf } = require('../ledger/projector');
const { writeDeliveryAttribution } = require('../driver-attribution');
const DM = require('./dispute-model');
const DC = require('./dispute-core');
const PH = require('./dispute-photo');
const PC = require('./pagos-core');
const RBX = require('../ledger/rebuild');   // U2 field 4 parity: the seal's own readSources ⇒ snapshotOf
const { foodParts: foodPartsX } = require('../food-total');

const { PAYEE, W, H, DAY, DRIVER, CENTRAL } = PW;
const MIN = 60 * 1000;
const ADMIN = 'adm_indep01'; const ADMIN_DRV = 'adm_drives01'; const ADMIN_OPS = 'adm_opsonly1';
const TOK = { ...PW.TOKENS, admin: { uid: ADMIN }, adminNamed: { uid: ADMIN, name: '  Ana López ' }, adminMail: { uid: ADMIN, name: 'ana@sherpa.hn' }, adminDrv: { uid: ADMIN_DRV }, adminOps: { uid: ADMIN_OPS }, central: { uid: CENTRAL } };
const verifyIdToken = async (t) => { if (!TOK[t]) throw new Error('bad'); return TOK[t]; };
const JPEG = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3, 4, 5, 6, 7, 8]);
const PNG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4]);
const PII_NOTE = 'Llamar a Ana +50499998888 ana@cliente.hn';

// ── the fake storage: GCS generation semantics ─────────────────────────────────────────────────────────────────────────────────
function fakeStore() {
  const objs = new Map(); let gen = 100; const log = [];
  const s = {
    objs, log,
    // the CLIENT's PUT with the headers the server signed: x-goog-if-generation-match: 0 ⇒ create-only (412 when present)
    put(path, buf, headers = {}) { if (headers['x-goog-if-generation-match'] === '0' && objs.has(path)) return 412; objs.set(path, { generation: String(++gen), buf }); return 200; },
    async stat(path) { log.push(['stat', path]); const o = objs.get(path); return o ? { generation: o.generation } : null; },
    async read(path, g) { log.push(['read', path, g]); const o = objs.get(path); return o && o.generation === g ? o.buf : null; },
    async del(path, g) { log.push(['del', path, g]); if (s.delFails && s.delFails(path)) throw Object.assign(new Error('x'), { code: 'gcs_503' }); const o = objs.get(path); if (!o) return 'missing'; if (o.generation !== g) return 'mismatch'; objs.delete(path); return 'deleted'; },
    async signPut({ path, headers }) { log.push(['signPut', path, headers]); return `https://signed.invalid/put/${path}?sig=SECRET`; },
    async signGet({ path, generation }) { log.push(['signGet', path, generation]); const o = objs.get(path); return o && o.generation === generation ? `https://signed.invalid/get/${path}?g=${generation}&sig=SECRET` : `https://signed.invalid/stale/${path}?g=${generation}`; },
  };
  return s;
}

// ── the world: W (cash C1..C3 + the hosted card H1, delivered + attributed by the REAL writers; plus each cancelled CARD order, H2 / H3,
// paid + delivered by the same writers, unattributed) committed; W1 (refund H1 + each cancel: cancelled and refunded by the REAL
// void/refund writer — a cash cancel is a `vanished` application, never a charge)
// committed ⇒ the W1 bundle holds the reversals that ARE the charges ──────────────────────────────────────────────────────────────
async function dworld({ cancels = ['H2'], stampH3 = false, dropH1Stamp = false, ...o } = {}) {
  const reads = []; const txs = []; const hook = { w: null };
  const w = await PW.world({ ...o,
    onRead: async (p, db, c) => { reads.push(p); if (o.onRead) await o.onRead(p, db, c); },
    atTx: async (p, db, c) => { txs.push(p); if (o.atTx) await o.atTx(p, db, c); if (hook.w && hook.w.txHook) await hook.w.txHook(p); },
    setup: async (db, c) => { await PW.hostedPaid(db, c, 'H1', PW.T0 + 2 * H); await writeDeliveryAttribution(db, 'H1', DRIVER); for (const [i, id] of cancels.entries()) await PW.hostedPaid(db, c, id, PW.T0 + (4 + 2 * i) * H); await PW.bacSeed(db, `bac_${W}`, [W], PW.END + H); } });
  const { c, db } = w;
  if (stampH3) await writeDeliveryAttribution(db, 'H3', DRIVER);
  if (dropH1Stamp) await db.ref('orders/H1/delivered_by_uid').remove();   // a dispatcher deleted the leaf (the rules allow it: RULE-LEAF-DELETE-SUCCEEDS)
  const W1 = DL.nextWeek(W); const E1 = DL.weekBounds(W1).end;
  for (const [i, id] of cancels.entries()) { await PW.cancel(db, c, id, W1); await PW.refundCard(db, c, id, DL.weekBounds(W1).start + DAY + (2 + i) * H); }
  await PW.refundCard(db, c, 'H1', DL.weekBounds(W1).start + DAY + H);
  await PW.bacSeed(db, `bac_${W1}`, [W1], E1 + H);
  await PW.nightly(db, c, E1);
  assert.strictEqual((await PW.seal(db, c, W1, E1 + 5 * H)).outcome, 'committed', 'premise: W1 committed by the REAL seal');
  return attach(w, W1, { reads, txs, hook });
}
// the dispute handles over a world whose week W1 holds the charge (a reversal), committed: shared by dworld and the S7-* worlds
function attach(w, W1, { reads = [], txs = [], hook = { w: null } } = {}) {
  const { c, db } = w; const E1 = DL.weekBounds(W1).end;
  const entry = db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W1}`);
  const b = db.getAt(`${SR.ROOT}/bundle/${PAYEE}/${W1}/${entry.build_id}`);
  const chargeOf = (order) => { const k = Object.keys(b.applications || {}).find((j) => b.applications[j].family === 'reversal' && b.applications[j].order_id === order); assert.ok(k, `premise: a reversal of ${order} in W1`); return k; };
  const store = fakeStore(); const logs = [];
  const deps = (x = {}) => ({ db, verifyIdToken, now: () => c.t, serverClock: async () => () => c.t, checkRateLimit: async () => ({ allowed: true }), store, log: { error: (...a) => logs.push(a) }, ...x });
  const wdeps = () => ({ db, store, clock: () => c.t });
  const out = { ...w, W1, E1, entry, b, chargeOf, store, logs, reads, txs, deps, wdeps, until: entry.committed_at + 14 * 24 * 3600 * 1000 /* §2.1: the PLAN value, never DM.WINDOW_MS (s10-01) */, txHook: null };
  hook.w = out;
  return out;
}
const post = (who, body) => ({ method: 'POST', body, get: (h) => (h.toLowerCase() === 'authorization' && who ? `Bearer ${who}` : undefined) });
const get = (who, query) => ({ method: 'GET', query, get: (h) => (h.toLowerCase() === 'authorization' && who ? `Bearer ${who}` : undefined) });
const open = (w, who, charge, x = {}) => DC.openDisputeCore(w.deps(), post(who, { payee_id: PAYEE, week_id: w.W1, charge_id: charge, reason_code: 'delivered_complete', ...x }));
const admins = (db) => { db.setAt(`platform_admins/${ADMIN}`, true); db.setAt(`platform_admins/${ADMIN_DRV}`, true); db.setAt(`platform_admins/${ADMIN_OPS}`, true);
  db.setAt(`driver_accounts/${ADMIN_DRV}`, { first_name: 'Beto', status: 'active' }); db.setAt(`drivers/${ADMIN_OPS}`, { name: 'Ops', status: 'available' }); };
const decide = (w, who, id, outcome, code, note) => DC.decideDisputeCore(w.deps(), post(who, { dispute_id: id, outcome, code, ...(note ? { note } : {}) }));
const row = (w, id) => w.db.getAt(`${DM.ROOT}/${id}`);
async function opened(w, order = 'H1', x = {}) {
  const r = await open(w, 'ownerX1', w.chargeOf(order), x);
  assert.strictEqual(r.status, 200, `premise: opened ${JSON.stringify(r)}`);
  return r.body.dispute_id;
}

// ══ ELIGIBILITY (§2.1) ══════════════════════════════════════════════════════════════════════════════════════════════════════════
test('DELIVERED: completion + attribution ⇒ ok; the dispute is pending with decide_by = opened_at + 48 h', async () => {
  const w = await dworld();
  const r = await open(w, 'ownerX1', w.chargeOf('H1'));
  assert.deepStrictEqual([r.status, r.body.state, r.body.eligibility_review], [200, 'pending', false], '🔴 DELIVERED: ok');
  const d = row(w, r.body.dispute_id);
  assert.deepStrictEqual([d.eligibility, d.init_done, d.decide_by, d.pending_by, d.init_pending_since], ['ok', true, d.opened_at + DC.SLA_MS, d.opened_at + DC.SLA_MS, undefined], '🔴 DELIVERED: completed in the open');
  assert.strictEqual(r.body.dispute_id, DM.disputeIdOf(PAYEE, w.chargeOf('H1')));
});
test('CANCELLED-NO-STAMP-REVIEW: a cancelled order with no stamp opens as review, never 404', async () => {
  const w = await dworld({ cancels: ['H2'] });
  const r = await open(w, 'ownerX1', w.chargeOf('H2'));
  assert.deepStrictEqual([r.status, r.body.eligibility_review], [200, true], '🔴 CANCELLED-NO-STAMP-REVIEW');
  const d = row(w, r.body.dispute_id);
  assert.deepStrictEqual([d.eligibility, d.review_since, d.pending_by, d.decide_by], ['review', d.opened_at, undefined, undefined]);
});
test('MISSING-EVIDENCE: a delivered order whose leaf a dispatcher deleted ⇒ review', async () => {
  const w = await dworld({ dropH1Stamp: true });
  const r = await open(w, 'ownerX1', w.chargeOf('H1'));
  assert.deepStrictEqual([r.status, r.body.eligibility_review], [200, true], '🔴 MISSING-EVIDENCE');
});
test('CONTRADICTORY + DELETE-AFTER-CONTRADICTION: stamp + cancelled ⇒ review; the stamp deleted afterwards ⇒ still review', async () => {
  const w = await dworld({ cancels: ['H3'], stampH3: true });
  assert.strictEqual(w.db.getAt('orders/H3/delivered_by_uid'), DRIVER, 'premise: H3 stamped by the real writer');
  const r = await open(w, 'ownerX1', w.chargeOf('H3'));
  assert.deepStrictEqual([r.status, r.body.eligibility_review], [200, true], '🔴 CONTRADICTORY');
  await w.db.ref('orders/H3/delivered_by_uid').remove();
  assert.strictEqual(DM.eligibilityOf(await DM.readDeliveryEvidence(w.db, 'H3')), 'review', '🔴 DELETE-AFTER-CONTRADICTION');
});

// ══ OPEN (§2.3) ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════
test('OPEN-NOT-REVERSAL + OPEN-POSITIVE-DELTA: a non-reversal application (a positive sale) is not disputable', async () => {
  const w = await dworld();
  const sale = Object.keys(w.b.applications).find((j) => w.b.applications[j].family !== 'reversal');
  assert.ok(sale, 'premise: a non-reversal application in W1');
  const r = await open(w, 'ownerX1', sale);
  assert.deepStrictEqual([r.status, r.body.error], [404, 'not_disputable'], 'OPEN-NOT-REVERSAL (endpoint)');
  // each guard ISOLATED, every other predicate passing: the REAL reversal application with one property changed
  const app = w.b.applications[w.chargeOf('H1')]; const rids = new Set(['x_pizza']);
  const K = 'b'.repeat(32); const withApp = (a) => ({ ...w.b, applications: { [K]: a } });
  assert.ok(DM.chargeOf(withApp(app), K, rids), 'premise: the unchanged application is a charge');
  assert.strictEqual(DM.chargeOf(withApp({ ...app, family: 'sale' }), K, rids), null, '🔴 OPEN-NOT-REVERSAL');
  // food still negative, the STATEMENT delta positive (another component outweighs it) ⇒ never a charge
  assert.strictEqual(DM.chargeOf(withApp({ ...app, delta: { ...app.delta, other: (app.delta.other || 0) - 2 * app.delta.food } }), K, rids), null, '🔴 OPEN-POSITIVE-DELTA');
});
test('OPEN-UNVERIFIED-BUNDLE: a bundle whose digest no longer verifies ⇒ refused, no dispute', async () => {
  const w = await dworld();
  w.db.setAt(`${SR.ROOT}/bundle/${PAYEE}/${w.W1}/${w.entry.build_id}/applications/${w.chargeOf('H1')}/delta/food`, 2 * w.b.applications[w.chargeOf('H1')].delta.food);   // still a charge: only the digest catches it
  const r = await open(w, 'ownerX1', w.chargeOf('H1'));
  assert.notStrictEqual(r.status, 200, '🔴 OPEN-UNVERIFIED-BUNDLE');
  assert.strictEqual(w.db.getAt(DM.ROOT), null);
});
test('OPEN-RID-UNADMITTED: a charge on a rid outside the admitted set ⇒ not disputable', async () => {
  const w = await dworld();
  const k = w.chargeOf('H1');
  assert.ok(DM.chargeOf(w.b, k, new Set(['x_pizza'])), 'premise: admitted');
  assert.strictEqual(DM.chargeOf(w.b, k, new Set(['tb_centro'])), null, '🔴 OPEN-RID-UNADMITTED');
});
test('OPEN-WINDOW: the 14 d edge is inclusive; one ms later ⇒ window_closed', async () => {
  const w = await dworld();
  w.c.t = w.until + 1;
  const late = await open(w, 'ownerX1', w.chargeOf('H1'));
  assert.deepStrictEqual([late.status, late.body.error], [409, 'window_closed'], '🔴 the 14 d edge');
  w.c.t = w.until;
  assert.strictEqual((await open(w, 'ownerX1', w.chargeOf('H1'))).status, 200, '🔴 the 14 d edge (inclusive)');
});
test('OPEN-WINDOW-RETRY: the instant is read INSIDE the transaction — an attempt paused across the edge is refused', async () => {
  let cross = false;
  const w = await dworld({ atTx: async (p, db, c) => { if (cross && p.startsWith(`${DM.ROOT}/`)) c.t = w.until + 1; } });
  w.c.t = w.until - MIN; cross = true;
  const r = await open(w, 'ownerX1', w.chargeOf('H1'));
  assert.deepStrictEqual([r.status, r.body.error], [409, 'window_closed'], '🔴 OPEN-WINDOW-RETRY');
});
test('OPEN-ONCE: a duplicate (concurrent) open ⇒ ONE dispute; the second is already_disputed with its state', async () => {
  const w = await dworld();
  const [a, b] = await Promise.all([open(w, 'ownerX1', w.chargeOf('H1')), open(w, 'mgrPay1', w.chargeOf('H1'))]);
  assert.deepStrictEqual([a.status, b.status].sort(), [200, 409], '🔴 OPEN-ONCE');
  const loser = a.status === 409 ? a : b;
  assert.deepStrictEqual(loser.body, { error: 'already_disputed', state: 'pending' });
  assert.strictEqual(Object.keys(w.db.getAt(DM.ROOT)).length, 1);
});
test('OPEN-ADMISSION: another payee / a manager without payouts / a customer ⇒ refused before any dispute or order read', async () => {
  const w = await dworld();
  for (const who of ['mgrNo01', 'stranger', 'customer']) {
    w.reads.length = 0;
    const r = await open(w, who, w.chargeOf('H1'));
    assert.ok(r.status === 403 || r.status === 401, `premise: ${who} refused (${r.status})`);
    assert.deepStrictEqual(w.reads.filter((p) => p.startsWith(`${DM.ROOT}/`) || p.startsWith('orders/') || p.startsWith(`${SR.ROOT}/bundle/`)), [], `🔴 no read before admission (${who})`);
  }
  assert.strictEqual(w.db.getAt(DM.ROOT), null);
});
test('OPEN-INPUTS: reason_code, note bounds (≤ 500, trimmed, no control chars), «other» needs a note', async () => {
  const w = await dworld();
  const k = w.chargeOf('H1');
  for (const x of [{ reason_code: 'nope' }, { reason_code: 'other' }, { reason_code: 'other', note: '   ' }, { note: 'a'.repeat(501) }, { note: 'a\u0007b' }, { photo_upload_id: 'short' }]) {
    assert.deepStrictEqual((await open(w, 'ownerX1', k, x)).body, { error: 'bad_request' }, `🔴 OPEN-INPUTS ${JSON.stringify(x).slice(0, 40)}`);
  }
  assert.strictEqual(w.db.getAt(DM.ROOT), null);
  const r = await open(w, 'ownerX1', k, { reason_code: 'other', note: `  ${'a'.repeat(500)}  ` });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(row(w, r.body.dispute_id).note, 'a'.repeat(500));
});

// ══ REPAIR / INIT (§2.3 steps 6–7, §2.6 phase 1) ═══════════════════════════════════════════════════════════════════════════════
// a killed transaction on an EXISTING dispute row: the create (row absent) passes; the completion and the failure count die
const killExisting = () => { const k = { on: false, w: null }; k.onTx = (p) => k.on && p.startsWith(`${DM.ROOT}/`) && !!k.w.db.getAt(p); return k; };
test('OPEN-CRASH + REPAIR-SLA-RESTART: create done, completion lost ⇒ the worker completes it; the SLA never sees an incomplete row; decide_by restarts at the repair (repaired_at + 48 h), never an award in the repair run', async () => {
  const k = killExisting();
  const w = k.w = await dworld({ onTx: k.onTx });
  k.on = true;
  const r = await open(w, 'ownerX1', w.chargeOf('H1'));
  assert.strictEqual(r.status, 200, 'premise: the open answers (the create committed)');
  const id = r.body.dispute_id;
  assert.ok(Number.isSafeInteger(row(w, id).init_pending_since) && row(w, id).init_done === undefined, 'premise: incomplete');
  w.c.t = row(w, id).opened_at + DC.SLA_MS + DC.MARGIN_MS + H;
  // past the deadline, the repair dies too: the row is still incomplete (no pending_by), so the SLA query cannot see it
  const dead = await DC.runDisputeWorker(w.wdeps());
  assert.deepStrictEqual([dead.repaired, dead.sla_won, row(w, id).pending_by, row(w, id).init_done], [0, 0, undefined, undefined], '🔴 OPEN-CRASH: the SLA could not see it while incomplete');
  k.on = false;
  w.c.t += H; const repairedAt = w.c.t;   // > 48 h after the open: the old rule (opened_at + 48 h) would award it in this very run
  const out = await DC.runDisputeWorker(w.wdeps());
  assert.strictEqual(out.repaired, 1, '🔴 OPEN-CRASH: repaired');
  assert.deepStrictEqual([row(w, id).init_done, row(w, id).init_pending_since], [true, undefined]);
  // advisor 12-07 ruling: decide_by = repaired_at + 48 h, so no award in the repair run, nor before an admin had 48 h with the complete row
  assert.deepStrictEqual([out.sla_won, row(w, id).state, row(w, id).decide_by, row(w, id).pending_by], [0, 'pending', repairedAt + DC.SLA_MS, repairedAt + DC.SLA_MS], '🔴 REPAIR-SLA-RESTART: decide_by = repaired_at + 48 h, no award in the repair run');
  w.c.t = repairedAt + DC.SLA_MS + DC.MARGIN_MS - MIN;
  assert.deepStrictEqual([(await DC.runDisputeWorker(w.wdeps())).sla_won, row(w, id).state], [0, 'pending'], '🔴 REPAIR-SLA-RESTART: not due before the restarted deadline');
  w.c.t = repairedAt + DC.SLA_MS + DC.MARGIN_MS;
  assert.deepStrictEqual([(await DC.runDisputeWorker(w.wdeps())).sla_won, row(w, id).state, row(w, id).credit.instruction.recognized_at], [1, 'won', repairedAt + DC.SLA_MS], 'REPAIR-SLA-RESTART: awarded at the restarted deadline (recognized at decide_by)');
});
test('HELD-NOT-DECIDABLE + PENDING-NOT-DECIDABLE: an incomplete or held init refuses both outcomes; decidable once repaired', async () => {
  const k = killExisting();
  const w = k.w = await dworld({ onTx: k.onTx });
  admins(w.db);
  k.on = true;
  const r = await open(w, 'ownerX1', w.chargeOf('H1'));   // the completion dies: a REAL incomplete open
  k.on = false;
  assert.strictEqual(r.status, 200, 'premise: opened');
  const id = r.body.dispute_id;
  assert.ok(Number.isSafeInteger(row(w, id).init_pending_since) && row(w, id).init_done === undefined, 'premise: incomplete');
  for (const o of [['won', 'evidence_supports_restaurant'], ['lost', 'missing_item_confirmed']]) {
    assert.deepStrictEqual((await decide(w, 'admin', id, ...o)).body, { error: 'not_initialized' }, '🔴 PENDING-NOT-DECIDABLE');
  }
  await DC.noteInitFailure(w.db, id, () => w.c.t); await DC.noteInitFailure(w.db, id, () => w.c.t);
  assert.ok(Number.isSafeInteger(row(w, id).init_held_since) && row(w, id).init_pending_since === undefined, 'premise: held');
  assert.ok(w.db.getAt(`dispatcher_alerts/dispute_init_held_${id}`), 'one alert');
  assert.deepStrictEqual((await decide(w, 'admin', id, 'lost', 'missing_item_confirmed')).body, { error: 'not_initialized' }, '🔴 HELD-NOT-DECIDABLE');
  // the repair (no kill) completes it
  assert.strictEqual(await DC.finishOpen(w.wdeps(), id), 'completed');
  assert.strictEqual((await decide(w, 'admin', id, 'lost', 'missing_item_confirmed')).status, 200, '🔴 HELD-NOT-DECIDABLE: decidable after the repair');
});
// Codex #710 P2: a REAL write failure on one alert leaf only (a db wrapper, the NAMES-ROWS-HEADER injection style)
const alertFails = (db, prefix) => new Proxy(db, { get: (t, k) => (k === 'ref'
  ? (p) => (typeof p === 'string' && p.startsWith(`dispatcher_alerts/${prefix}`) ? { transaction: async () => { throw Object.assign(new Error('unavailable'), { code: 'unavailable' }); } } : t.ref(p))
  : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) });
test('HELD-ALERT-DURABLE (rule 17, Codex #710 P2): the init_held alert is written BEFORE the row leaves the retry index; a lost alert write is retried by the next failure, never lost', async () => {
  const k = killExisting();
  const w = k.w = await dworld({ onTx: k.onTx });
  k.on = true; const id = (await open(w, 'ownerX1', w.chargeOf('H1'))).body.dispute_id; k.on = false;   // the completion dies AND its note dies: attempts 0
  await DC.noteInitFailure(w.db, id, () => w.c.t);   // failure 1
  const alertId = `dispatcher_alerts/dispute_init_held_${id}`;
  await assert.rejects(DC.noteInitFailure(alertFails(w.db, 'dispute_init_held_'), id, () => w.c.t));   // failure 2: the alert write fails
  assert.deepStrictEqual([w.db.getAt(alertId), Number.isSafeInteger(row(w, id).init_pending_since), row(w, id).init_held_since],
    [null, true, undefined], '🔴 HELD-ALERT-DURABLE: no alert ⇒ the row stays in the retry index (never held silently)');
  await DC.noteInitFailure(w.db, id, () => w.c.t);   // the next failure (the worker repair fails again)
  assert.ok(w.db.getAt(alertId) && Number.isSafeInteger(row(w, id).init_held_since) && row(w, id).init_pending_since === undefined, '🔴 HELD-ALERT-DURABLE: alerted, then held');
});
test('INCOMPLETE-IN-QUEUE (Codex #710 P2): an incomplete or held dispute is in the admin review queue (init_done false) and counts for has_pending; once repaired an ok dispute moves to pending', async () => {
  const k = killExisting();
  const w = k.w = await dworld({ onTx: k.onTx }); admins(w.db);
  k.on = true; const id = (await open(w, 'ownerX1', w.chargeOf('H1'))).body.dispute_id; k.on = false;
  const view = async (v) => (await DC.getDisputesCore(w.deps(), get('admin', { view: v }))).body;
  const rv = await view('review');
  assert.deepStrictEqual([(rv.rows || []).map((r) => [r.dispute_id, r.init_done]), (await view('nav')).has_pending], [[[id, false]], true], '🔴 INCOMPLETE-IN-QUEUE: in the review queue, not decidable yet');
  await DC.noteInitFailure(w.db, id, () => w.c.t); await DC.noteInitFailure(w.db, id, () => w.c.t);
  assert.deepStrictEqual((await view('review')).rows.map((r) => [r.dispute_id, r.init_done]), [[id, false]], '🔴 INCOMPLETE-IN-QUEUE: a held init stays in the queue');
  assert.strictEqual(await DC.finishOpen(w.wdeps(), id), 'completed');
  assert.deepStrictEqual([(await view('review')).rows.length, (await view('pending')).rows.map((r) => [r.dispute_id, r.init_done]), row(w, id).review_since],
    [0, [[id, true]], undefined], '🔴 INCOMPLETE-IN-QUEUE: repaired ok ⇒ pending, out of review');
});
test('REPAIR-PAGE-2: 60 completed rows + 30 incomplete ⇒ all completed over runs (the index, never a full scan)', async () => {
  const w = await dworld();
  const base = (await opened(w)); const tmpl = row(w, base);
  for (let i = 0; i < 60; i++) w.db.setAt(`${DM.ROOT}/${'0'.repeat(62)}${String(i).padStart(2, '0')}`, { ...tmpl });   // completed rows: FIRST by key
  for (let i = 0; i < 30; i++) { const t = { ...tmpl, init_pending_since: tmpl.opened_at + i }; delete t.init_done; delete t.pending_by; delete t.decide_by; w.db.setAt(`${DM.ROOT}/${'f'.repeat(62)}${String(i).padStart(2, '0')}`, t); }
  const a = await DC.runDisputeWorker(w.wdeps()); const b = await DC.runDisputeWorker(w.wdeps());
  assert.deepStrictEqual([a.repaired, b.repaired], [25, 5], '🔴 REPAIR-PAGE-2');
});

// ══ DECIDE (§2.4, §2.5) ═════════════════════════════════════════════════════════════════════════════════════════════════════════
test('ADMIN-WON: one transaction — decision, decided_at, the FROZEN instruction (amount from the bundle delta), recognized_at = decision.at; posted', async () => {
  const w = await dworld(); admins(w.db);
  w.db.setAt('orders/H1/total', 1);   // the live order differs from the bundle: the credit must not follow it
  const id = await opened(w);
  const amount = -w.b.applications[w.chargeOf('H1')].delta.food;
  assert.strictEqual(row(w, id).amount_cents, amount, '🔴 ADMIN-WON amount (the bundle delta)');   // stored at open: never the live order (s10-31)
  w.c.t += H;
  const r = await decide(w, 'admin', id, 'won', 'evidence_supports_restaurant', PII_NOTE);
  assert.strictEqual(r.status, 200);
  const d = row(w, id);
  assert.deepStrictEqual([d.state, d.decided_at, d.decision.at, d.decision.by, d.pending_by], ['won', w.c.t, w.c.t, ADMIN, undefined], '🔴 RESOLVED-30D: decided_at with the decision');
  assert.strictEqual(d.credit.instruction.lines[0].dr, amount, '🔴 ADMIN-WON credit = the stored bundle delta');
  assert.strictEqual(d.credit.instruction.recognized_at, w.c.t);
  const op = w.db.getAt(`${OPS.NODE}/${idOf('dispute_credit', id)}`);
  assert.ok(op && op.family === 'dispute_credit' && op.source_ref === id, 'posted in the decide (best effort)');
  assert.deepStrictEqual([d.unposted_since, typeof row(w, id).posted_at], [undefined, 'number']);
});
test('ADMIN-LOST + LOST-NOTHING: a loss writes no credit, no op, no unposted marker', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w);
  assert.strictEqual((await decide(w, 'admin', id, 'lost', 'missing_item_confirmed')).status, 200);
  const d = row(w, id);
  assert.deepStrictEqual([d.state, d.credit, d.unposted_since, w.db.getAt(`${OPS.NODE}/${idOf('dispute_credit', id)}`)], ['lost', undefined, undefined, null], '🔴 LOST-NOTHING');
});
test('ADMIN-CONCURRENT: a win and a loss at once ⇒ exactly one decision', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w);
  const [a, b] = await Promise.all([decide(w, 'admin', id, 'won', 'other_won', 'x'), decide(w, 'admin', id, 'lost', 'other_lost', 'y')]);
  assert.deepStrictEqual([a.status, b.status].sort(), [200, 409], '🔴 ADMIN-CONCURRENT');
});
test('ADMIN-AFTER-DEADLINE: an ok dispute past decide_by ⇒ 409 expired', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w);
  w.c.t = row(w, id).decide_by + 1;
  assert.deepStrictEqual((await decide(w, 'admin', id, 'lost', 'missing_item_confirmed')).body, { error: 'expired' }, '🔴 ADMIN-AFTER-DEADLINE');
  w.c.t = row(w, id).decide_by;
  assert.strictEqual((await decide(w, 'admin', id, 'lost', 'missing_item_confirmed')).status, 200);
});
test('ADMIN-PAUSED-ACROSS-DEADLINE: admitted before decide_by, the transaction runs after ⇒ refused', async () => {
  let cross = null;
  const w = await dworld({ atTx: async (p, db, c) => { if (cross && p === `${DM.ROOT}/${cross.id}`) c.t = cross.at; } });
  admins(w.db);
  const id = await opened(w);
  w.c.t = row(w, id).decide_by - MIN; cross = { id, at: row(w, id).decide_by + 1 };
  assert.deepStrictEqual((await decide(w, 'admin', id, 'lost', 'missing_item_confirmed')).body, { error: 'expired' }, '🔴 ADMIN-PAUSED-ACROSS-DEADLINE');
});
test('REVIEW-NO-DEADLINE: a review dispute is decided by an admin any time, never by the SLA', async () => {
  const w = await dworld({ cancels: ['H2'] }); admins(w.db);
  const id = await opened(w, 'H2');
  w.c.t += 30 * DAY;
  const out = await DC.runDisputeWorker(w.wdeps());
  assert.deepStrictEqual([out.sla_won, row(w, id).state], [0, 'pending'], '🔴 REVIEW-NO-DEADLINE: never the SLA');
  // the SLA decide itself, driven directly at a review row (s10-22 RETIRED EQUIVALENT, Q10: a review dispute never has decide_by)
  const sla = await DC.decideTx(w.db, id, { by: 'sla_expired', outcome: 'won', code: 'sla_expired' }, () => w.c.t, 'sla');
  assert.deepStrictEqual([sla.status, row(w, id).state], [409, 'pending'], '🔴 REVIEW-NO-DEADLINE: the SLA decide refuses a review dispute');
  assert.strictEqual((await decide(w, 'admin', id, 'won', 'customer_unresponsive')).status, 200, '🔴 REVIEW-NO-DEADLINE: an admin any time');
});
test('NON-ADMIN: a dispatcher and the merchant owner ⇒ 403', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w);
  for (const who of ['central', 'ownerX1']) assert.strictEqual((await decide(w, who, id, 'lost', 'other_lost', 'n')).status, 403, `🔴 NON-ADMIN ${who}`);
  assert.strictEqual(row(w, id).state, 'pending');
});
test('INDEPENDENT-DELIVERING-ADMIN / -OPERATIONAL-ONLY / -OK: an admin with any driver record is refused both outcomes', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w);
  for (const who of ['adminDrv', 'adminOps']) {
    for (const o of [['won', 'other_won', 'n'], ['lost', 'other_lost', 'n']]) {
      assert.deepStrictEqual((await decide(w, who, id, ...o)).body, { error: 'not_independent' }, `🔴 INDEPENDENT-DELIVERING-ADMIN ${who} ${o[0]}`);
    }
  }
  assert.strictEqual((await decide(w, 'admin', id, 'lost', 'other_lost', 'n')).status, 200, 'INDEPENDENT-OK');
});
test('INDEPENDENT-READ-FAIL: a failed driver-record read ⇒ 403, never a pass', async () => {
  let fail = false;
  const w = await dworld({ readFail: (p) => fail && (p.startsWith('drivers/') || p.startsWith('driver_accounts/')) });
  admins(w.db);
  const id = await opened(w);
  fail = true;
  assert.deepStrictEqual((await decide(w, 'admin', id, 'lost', 'other_lost', 'n')).body, { error: 'not_independent' }, '🔴 INDEPENDENT-READ-FAIL');
});
// asm18 (PLAN-asm18 §2a): the ONE gate is access/platform-admin.js (G6 S1). pricing-admin-core no longer exports `admit` (it requires it
// from there), so the cell proves the SHARED gate by binding: both admin surfaces take `admit` from that ONE module, and the S10 copy is gone.
test('GATE-SHARED + GATE-BYTE-EQUAL: disputes and pricing-admin take the ONE gate (access/platform-admin.js)', () => {
  const fs = require('fs'); const path = require('path'); const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(src('payouts/dispute-core.js'), /^const GATE = require\('\.\.\/access\/platform-admin'\);/m, '🔴 GATE-SHARED (disputes bind the ONE gate)');
  assert.match(src('delivery/pricing-admin-core.js'), /^const \{ admit \} = require\('\.\.\/access\/platform-admin'\);/m, '🔴 GATE-BYTE-EQUAL (pricing-admin binds the ONE gate, not a copy)');
  assert.strictEqual(typeof require('../access/platform-admin').admit, 'function', '🔴 GATE-SHARED (the gate exists)');
  assert.ok(!fs.existsSync(path.join(__dirname, '..', 'lib/platform-admin-gate.js')), '🔴 GATE-SHARED (no second gate module)');
});

// ══ SLA (§2.4, §2.6 phase 2) ═══════════════════════════════════════════════════════════════════════════════════════════════════
test('SLA-WON + SLA-MARGIN + POST-FROZEN: at decide_by + 4 min nothing; at + 5 min won, recognized_at = decide_by, the op replays it', async () => {
  const w = await dworld();
  const id = await opened(w);
  const by = row(w, id).decide_by;
  w.c.t = by + 4 * MIN;
  assert.strictEqual((await DC.runDisputeWorker(w.wdeps())).sla_won, 0, '🔴 SLA-MARGIN: + 4 min nothing');
  w.c.t = by + 5 * MIN;
  const out = await DC.runDisputeWorker(w.wdeps());
  assert.strictEqual(out.sla_won, 1, '🔴 SLA-MARGIN: + 5 min won');
  const d = row(w, id);
  assert.deepStrictEqual([d.state, d.decision.by, d.decision.code, d.credit.instruction.recognized_at], ['won', 'sla_expired', 'sla_expired', by], '🔴 SLA-WON');
  const op = w.db.getAt(`${OPS.NODE}/${idOf('dispute_credit', id)}`);
  assert.strictEqual(op.recognized_at, by, '🔴 POST-FROZEN');
});
test('SLA-STALE-CANDIDATE: decided between the query and the transaction ⇒ abort, no credit; the index is removed and the page progresses', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w);
  assert.strictEqual((await decide(w, 'admin', id, 'lost', 'other_lost', 'n')).status, 200);
  assert.strictEqual(row(w, id).pending_by, undefined, '🔴 SLA-STALE-CANDIDATE: pending_by removed with the decision');
  w.c.t = row(w, id).opened_at + DC.SLA_MS + DC.MARGIN_MS;
  const r = await DC.decideTx(w.db, id, { by: 'sla_expired', outcome: 'won', code: 'sla_expired' }, () => w.c.t, 'sla');
  assert.deepStrictEqual([r.status, row(w, id).state, row(w, id).credit], [409, 'lost', undefined], '🔴 SLA-STALE-CANDIDATE: abort');
});
test('SLA-STARVATION + SLA-BOUNDED: 60 resolved rows ahead of an overdue one ⇒ still awarded; ≤ 50 per run', async () => {
  const w = await dworld();
  const id = await opened(w);
  const tmpl = row(w, id);
  for (let i = 0; i < 60; i++) { const t = { ...tmpl, state: 'lost', decided_at: tmpl.opened_at }; delete t.pending_by; w.db.setAt(`${DM.ROOT}/${'0'.repeat(62)}${String(i).padStart(2, '0')}`, t); }
  for (let i = 0; i < 55; i++) w.db.setAt(`${DM.ROOT}/${'f'.repeat(62)}${String(i).padStart(2, '0')}`, { ...tmpl });
  w.c.t = tmpl.decide_by + DC.MARGIN_MS;
  const out = await DC.runDisputeWorker(w.wdeps());
  assert.strictEqual(out.sla_won, 50, '🔴 SLA-STARVATION: 50 awarded past 60 resolved rows (≤ 50 a run: SLA-BOUNDED)');
  assert.strictEqual((await DC.runDisputeWorker(w.wdeps())).sla_won, 6, '🔴 SLA-STARVATION: every overdue row awarded over runs');
  assert.strictEqual(row(w, id).state, 'won');
});

// ══ POSTER (§2.6 phase 3) ══════════════════════════════════════════════════════════════════════════════════════════════════════
test('POST-ONCE + POST-CRASH: op created, the mark lost ⇒ the next run marks (exists), one op', async () => {
  // the MARK (the second transaction on the row, once the op exists) dies; the decide itself commits
  let w = null; let on = false;
  // the mark is lost once ANY dispute_credit op of this dispute exists (by source_ref), never keyed on the deterministic id under test (s10-39)
  w = await dworld({ onTx: (p) => on && p.startsWith(`${DM.ROOT}/`) && Object.values(w.db.getAt(OPS.NODE) || {}).some((o) => o && o.family === 'dispute_credit' && o.source_ref === p.slice(DM.ROOT.length + 1)) });
  admins(w.db);
  const id = await opened(w);
  on = true;
  assert.strictEqual((await decide(w, 'admin', id, 'won', 'other_won', 'n')).status, 200, 'premise: the decision commits');
  on = false;
  assert.ok(w.db.getAt(`${OPS.NODE}/${idOf('dispute_credit', id)}`) && Number.isSafeInteger(row(w, id).unposted_since), 'premise: op created, mark lost');
  const out = await DC.runDisputeWorker(w.wdeps());
  assert.deepStrictEqual([out.posted, row(w, id).unposted_since, typeof row(w, id).posted_at], [1, undefined, 'number'], '🔴 POST-CRASH');
  assert.strictEqual(Object.keys(w.db.getAt(OPS.NODE)).filter((k) => w.db.getAt(`${OPS.NODE}/${k}`).family === 'dispute_credit').length, 1, '🔴 POST-ONCE');
});
test('POST-CRASH-OP-LOST: the op write dies ⇒ nothing is marked; the next run creates the op and marks it', async () => {
  let w = null; let on = false;
  w = await dworld({ onTx: (p) => on && p.startsWith(`${OPS.NODE}/`) });
  admins(w.db);
  const id = await opened(w);
  on = true;
  assert.strictEqual((await decide(w, 'admin', id, 'won', 'other_won', 'n')).status, 200, 'premise: the decision commits');
  on = false;
  assert.deepStrictEqual([Number.isSafeInteger(row(w, id).unposted_since), row(w, id).posted_at], [true, undefined], '🔴 POST-CRASH: a mark never precedes the op');
  await DC.runDisputeWorker(w.wdeps());
  assert.ok(w.db.getAt(`${OPS.NODE}/${idOf('dispute_credit', id)}`) && typeof row(w, id).posted_at === 'number');
});
test('POST-CONFLICT + POST-CONFLICT-NO-STARVE: a conflicting op ⇒ held_conflict_since + alert, out of the index; a valid row behind 50 conflicts posts', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w);
  assert.strictEqual((await decide(w, 'admin', id, 'won', 'other_won', 'n')).status, 200);
  const tmpl = row(w, id);
  const conflicts = [];
  for (let i = 0; i < 50; i++) {
    const k = `${'0'.repeat(62)}${String(i).padStart(2, '0')}`; conflicts.push(k);
    const t = { ...tmpl, unposted_since: tmpl.decided_at - 1000 + i }; delete t.posted_at;
    w.db.setAt(`${DM.ROOT}/${k}`, t);
    await OPS.createOp(w.db, 'dispute_credit', k, { ...t.credit.instruction, family: undefined, source_ref: 'other' });   // a different body at the same op id
  }
  const valid = `${'e'.repeat(62)}00`; const tv = { ...tmpl, unposted_since: tmpl.decided_at, credit: { op_id: idOf('dispute_credit', `${'e'.repeat(62)}00`), instruction: { ...tmpl.credit.instruction, source_ref: `${'e'.repeat(62)}00` } } }; delete tv.posted_at;
  w.db.setAt(`${DM.ROOT}/${valid}`, tv);
  await DC.runDisputeWorker(w.wdeps()); await DC.runDisputeWorker(w.wdeps());   // the conflicts LEAVE the index, so the next page reaches it
  for (const k of conflicts) assert.ok(Number.isSafeInteger(row(w, k).held_conflict_since) && row(w, k).unposted_since === undefined && row(w, k).posted_at === undefined, `🔴 POST-CONFLICT ${k.slice(-2)}`);
  assert.ok(w.db.getAt(`dispatcher_alerts/dispute_credit_conflict_${conflicts[0]}`), 'one alert each');
  assert.strictEqual(typeof row(w, valid).posted_at, 'number', '🔴 POST-CONFLICT-NO-STARVE');
});
test('CONFLICT-ALERT-DURABLE (rule 17, Codex #710 P2): the credit_conflict alert is written BEFORE unposted_since is cleared; a lost alert write leaves the row in the poster index, the next run alerts and holds', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w);
  w.c.t += H;
  assert.strictEqual((await decide(w, 'admin', id, 'won', 'other_won', 'n')).status, 200);
  // a won row whose deterministic op id already holds a DIFFERENT body (the POST-CONFLICT seed)
  const k = `${'0'.repeat(62)}99`; const t = { ...row(w, id), unposted_since: row(w, id).decided_at }; delete t.posted_at; w.db.setAt(`${DM.ROOT}/${k}`, t);
  await OPS.createOp(w.db, 'dispute_credit', k, { ...t.credit.instruction, family: undefined, source_ref: 'other' });
  const alertId = `dispatcher_alerts/dispute_credit_conflict_${k}`;
  await assert.rejects(DC.postOne({ db: alertFails(w.db, 'dispute_credit_conflict_'), clock: () => w.c.t }, k));
  assert.deepStrictEqual([w.db.getAt(alertId), row(w, k).unposted_since, row(w, k).held_conflict_since], [null, t.unposted_since, undefined], '🔴 CONFLICT-ALERT-DURABLE: no alert ⇒ still unposted (in the poster index)');
  await DC.runDisputeWorker(w.wdeps());
  assert.ok(w.db.getAt(alertId) && Number.isSafeInteger(row(w, k).held_conflict_since) && row(w, k).unposted_since === undefined, '🔴 CONFLICT-ALERT-DURABLE: the next run alerts, then holds');
});
test('POST-ALERT-1H: unposted for more than an hour ⇒ one create-once alert', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w);
  assert.strictEqual((await decide(w, 'admin', id, 'won', 'other_won', 'n')).status, 200);
  w.db.setAt(`${DM.ROOT}/${id}/unposted_since`, w.c.t - 2 * H); w.db.setAt(`${DM.ROOT}/${id}/posted_at`, null);
  await DC.runDisputeWorker(w.wdeps());
  assert.ok(w.db.getAt(`dispatcher_alerts/dispute_credit_unposted_${id}`), '🔴 POST-ALERT-1H');
});
test('LOSER-NO-POST: an aborted decision never invokes the poster', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w);
  assert.strictEqual((await decide(w, 'admin', id, 'lost', 'other_lost', 'n')).status, 200);
  const r = await decide(w, 'admin', id, 'won', 'other_won', 'n');
  assert.strictEqual(r.status, 409);
  assert.strictEqual(w.db.getAt(`${OPS.NODE}/${idOf('dispute_credit', id)}`), null, '🔴 LOSER-NO-POST');
});

// ══ READS (§2.7) + PRIVACY ═════════════════════════════════════════════════════════════════════════════════════════════════════
test('CHARGE-FIELD + MERCHANT-NO-NOTE: the statement row carries charge {charge_id, disputable_until, dispute}; never the admin note', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w, 'H1', { reason_code: 'other', note: PII_NOTE });
  assert.strictEqual((await decide(w, 'admin', id, 'lost', 'other_lost', `ADMIN ${PII_NOTE}`)).status, 200);
  const st = await PC.getStatementCore({ db: w.db, verifyIdToken, now: () => w.c.t, log: { error() {}, warn() {}, log() {} } }, get('ownerX1', { payee_id: PAYEE, week_id: w.W1 }));
  assert.strictEqual(st.status, 200, `premise: statement ${JSON.stringify(st.body).slice(0, 80)}`);
  const s = JSON.stringify(st.body);
  assert.ok(s.includes(w.chargeOf('H1')) && s.includes('"disputable_until"'), '🔴 CHARGE-FIELD');
  assert.ok(!s.includes('ADMIN') && !s.includes(DRIVER), '🔴 MERCHANT-NO-NOTE (statement)');
  const mine = await DC.getDisputeMineCore(w.deps(), get('ownerX1', { payee_id: PAYEE, week_id: w.W1, charge_id: w.chargeOf('H1') }));
  assert.strictEqual(mine.status, 200);
  const m = JSON.stringify(mine.body);
  assert.ok(!m.includes('ADMIN') && !m.includes(DRIVER) && !m.includes('driver_uid'), '🔴 MERCHANT-NO-NOTE');
  assert.strictEqual(mine.body.note, PII_NOTE, 'the merchant sees its OWN note');
});
test('QUEUE-ORDER + REVIEW-QUEUE + HAS-PENDING-BOOL: pending by deadline asc, review by age asc; the nav is booleans only', async () => {
  const w = await dworld({ cancels: ['H2'] }); admins(w.db);
  const nav0 = await DC.getDisputesCore(w.deps(), get('admin', { view: 'nav' }));
  assert.deepStrictEqual(nav0.body, { has_pending: false, urgent: false });
  const rid = await opened(w, 'H2');
  const nav1 = await DC.getDisputesCore(w.deps(), get('admin', { view: 'nav' }));
  assert.deepStrictEqual(nav1.body, { has_pending: true, urgent: false }, '🔴 HAS-PENDING-BOOL: review alone counts');
  w.c.t += H; const oid = await opened(w, 'H1');
  const pend = await DC.getDisputesCore(w.deps(), get('admin', { view: 'pending' }));
  const rev = await DC.getDisputesCore(w.deps(), get('admin', { view: 'review' }));
  assert.deepStrictEqual([pend.body.rows.map((r) => r.dispute_id), rev.body.rows.map((r) => r.dispute_id)], [[oid], [rid]], '🔴 QUEUE-ORDER / REVIEW-QUEUE');
  w.c.t = row(w, oid).decide_by - H;
  assert.strictEqual((await DC.getDisputesCore(w.deps(), get('admin', { view: 'nav' }))).body.urgent, true);
});
test('EVIDENCE + Privacy + NO-PAYMENT-READS + LOG-NO-SIGNED-URL: whitelist only; driver_first_name «Repartidor» fallback; can_decide; no payment reads', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w);
  w.db.setAt('orders/H1/customer_phone', '+50499998888');
  w.reads.length = 0;
  const r = await DC.getDisputeEvidenceCore(w.deps(), get('admin', { dispute_id: id }));
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(Object.keys(r.body).sort(), ['can_decide', 'charge', 'delivery_photo', 'delivery_photo_note', 'dispute', 'driver_first_name', 'photo', 'photo_missing', 'previous_first_names', 'previous_truncated', 'tickets', 'timeline', 'truncated'], '🔴 Privacy: the whitelist');
  const s = JSON.stringify(r.body);
  assert.ok(!s.includes('+50499998888') && !s.includes(DRIVER), '🔴 Privacy: no customer phone, no driver uid');
  assert.deepStrictEqual([r.body.driver_first_name, r.body.can_decide, r.body.charge.verified], ['Repartidor', true, true]);
  assert.deepStrictEqual(w.reads.filter((p) => p.startsWith('payment_attempts') || p.startsWith('refund_attempts')), [], '🔴 NO-PAYMENT-READS');
  const drv = await DC.getDisputeEvidenceCore(w.deps(), get('adminDrv', { dispute_id: id }));
  assert.strictEqual(drv.body.can_decide, false, 'can_decide shares the independence predicate');
  assert.ok(!JSON.stringify(w.logs).includes('signed.invalid') && !JSON.stringify(w.logs).includes(DRIVER), '🔴 LOG-NO-SIGNED-URL');
});

// ══ PHOTO (§2.8) ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════
async function upload(w, who, charge, buf, type = 'image/jpeg') {
  const s = await DC.disputePhotoStartCore(w.deps(), post(who, { payee_id: PAYEE, week_id: w.W1, charge_id: charge, op_id: 'op_0000001', contentType: type, bytes: buf.length }));
  assert.strictEqual(s.status, 200, `premise: photo start ${JSON.stringify(s.body)}`);
  const path = PH.objectOf(DM.disputeIdOf(PAYEE, charge), s.body.upload_id);
  assert.strictEqual(w.store.put(path, buf, s.body.headers), 200);
  return { ...s.body, path };
}
test('PHOTO-HAPPY + BIND-REMOVES-INDEX + SECOND-PUT-REFUSED: issue → PUT → bind; the sweep index is gone; a second PUT ⇒ 412; the admin gets the stored generation', async () => {
  const w = await dworld(); admins(w.db);
  const u = await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG);
  assert.strictEqual(w.store.put(u.path, PNG, u.headers), 412, '🔴 SECOND-PUT-REFUSED');
  const id = await opened(w, 'H1', { photo_upload_id: u.upload_id });
  const d = row(w, id);
  assert.ok(d.photo && d.photo.generation === w.store.objs.get(u.path).generation && d.photo_missing === undefined, 'PHOTO-HAPPY');
  assert.strictEqual(w.db.getAt(`${PH.nodeOf(u.upload_id)}/sweep_due_at`), null, '🔴 BIND-REMOVES-INDEX');
  const ev = await DC.getDisputeEvidenceCore(w.deps(), get('admin', { dispute_id: id }));
  assert.ok(ev.body.photo.url.includes(`g=${d.photo.generation}`));
});
test('PHOTO-OTHER-PAYEE / PHOTO-OTHER-UID / PHOTO-TYPE-MISMATCH ⇒ photo failure; PHOTO-FAILURE-COMPLETES (photo_missing, still opens)', async () => {
  const w = await dworld({ cancels: ['H2'] });
  // another uid (the manager) uploads; the owner opens with it
  const u1 = await upload(w, 'mgrPay1', w.chargeOf('H1'), JPEG);
  const id = await opened(w, 'H1', { photo_upload_id: u1.upload_id });
  assert.deepStrictEqual([row(w, id).photo, row(w, id).photo_missing, row(w, id).init_done], [undefined, true, true], '🔴 PHOTO-OTHER-UID / PHOTO-FAILURE-COMPLETES');
  // the payee ALONE differs (dispute id, charge, uid all match): never bound
  const u2 = await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG);
  const bad = await PH.bindUpload(w.wdeps(), { uploadId: u2.upload_id, disputeId: DM.disputeIdOf(PAYEE, w.chargeOf('H1')), payee: 'p_other', chargeId: w.chargeOf('H1'), uid: 'ownerX1' });
  assert.deepStrictEqual(bad, { ok: false, code: 'photo_mismatch' }, '🔴 PHOTO-OTHER-PAYEE');
  // a PNG under a JPEG upload ⇒ the sniff refuses
  const u3 = await upload(w, 'ownerX1', w.chargeOf('H2'), PNG, 'image/jpeg');
  const d3 = await opened(w, 'H2', { photo_upload_id: u3.upload_id });
  assert.deepStrictEqual([row(w, d3).photo, row(w, d3).photo_missing], [undefined, true], '🔴 PHOTO-TYPE-MISMATCH');
});
test('CRASH-AFTER-BIND: the bind commits, the process dies before the completion ⇒ the repair completes WITH the photo', async () => {
  const k = killExisting();
  const w = k.w = await dworld({ onTx: k.onTx });
  const u = await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG);
  k.on = true;
  const r = await open(w, 'ownerX1', w.chargeOf('H1'), { photo_upload_id: u.upload_id });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(w.db.getAt(`${PH.nodeOf(u.upload_id)}/state`), 'bound', 'premise: the bind committed');
  // the upload is bound; a second bind attempt from the repair sees a replay, and the reconcile never writes photo_missing
  k.on = false;
  await DC.runDisputeWorker(w.wdeps());
  const d = row(w, r.body.dispute_id);
  assert.deepStrictEqual([!!d.photo, d.photo_missing], [true, undefined], '🔴 CRASH-AFTER-BIND');
});
test('CONCURRENT-COMPLETION: the repair bind loses to a committed bind ⇒ the reconcile finds it: exactly one photo, never photo_missing', async () => {
  let w = null; let killBind = false;
  w = await dworld({ onTx: (p) => killBind && p.startsWith(`${PH.nodeOf('')}`) });
  const u = await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG);
  killBind = true;
  const r = await open(w, 'ownerX1', w.chargeOf('H1'), { photo_upload_id: u.upload_id });   // the open's bind dies: incomplete
  killBind = false;
  const id = r.body.dispute_id;
  assert.ok(r.status === 200 && Number.isSafeInteger(row(w, id).init_pending_since), 'premise: incomplete');
  // the repair reads the node (issued); while it reads the object, the other completion binds it; its own read then fails
  const realRead = w.store.read; let raced = false;
  w.store.read = async (p, g) => { if (!raced) { raced = true; w.store.read = realRead; assert.strictEqual((await PH.bindUpload(w.wdeps(), { uploadId: u.upload_id, disputeId: id, payee: PAYEE, chargeId: w.chargeOf('H1'), uid: 'ownerX1' })).ok, true); return null; } return realRead(p, g); };
  await DC.runDisputeWorker(w.wdeps());
  const d = row(w, id);
  assert.deepStrictEqual([!!d.photo, d.photo_missing, d.init_done], [true, undefined, true], '🔴 CRASH-AFTER-BIND: the reconcile before photo_missing');
});
test('PATH-RECREATION-READ: a re-created object at the path is never served as the evidence', async () => {
  const w = await dworld(); admins(w.db);
  const u = await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG);
  const id = await opened(w, 'H1', { photo_upload_id: u.upload_id });
  w.store.objs.delete(u.path); w.store.put(u.path, PNG);   // deleted + re-created out of band (a new generation)
  const ev = await DC.getDisputeEvidenceCore(w.deps(), get('admin', { dispute_id: id }));
  assert.ok(ev.body.photo.url.includes(`g=${row(w, id).photo.generation}`) && ev.body.photo.url.includes('/stale/'), '🔴 PATH-RECREATION-READ');
});

// ══ SWEEP (§2.8) ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════
test('SWEEP-UNBOUND-ONLY: an unbound stale upload is swept (its generation); a bound one never is', async () => {
  const w = await dworld();
  const stale = await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG);
  const kept = await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG);
  await opened(w, 'H1', { photo_upload_id: kept.upload_id });
  w.c.t += PH.SWEEP_AFTER_MS + 1;
  const out = await DC.runDisputeWorker(w.wdeps());
  assert.strictEqual(out.sweep.done, 1);
  assert.deepStrictEqual([w.store.objs.has(stale.path), w.store.objs.has(kept.path)], [false, true], '🔴 SWEEP-UNBOUND-ONLY');
  assert.strictEqual(w.db.getAt(PH.nodeOf(stale.upload_id)), null);
});
test('SWEEP-RECREATED: re-created between the claim and the delete ⇒ 412 ⇒ held + alert; the new object survives', async () => {
  const w = await dworld();
  const u = await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG);
  w.c.t += PH.SWEEP_AFTER_MS + 1;
  let done = false;
  w.txHook = (p) => { if (!done && p === PH.nodeOf(u.upload_id) && w.db.getAt(`${p}/state`) === 'sweeping') { done = true; w.store.objs.delete(u.path); w.store.put(u.path, PNG); } };   // re-created after the claim
  const out = await DC.runDisputeWorker(w.wdeps());
  assert.strictEqual(out.sweep.held, 1, '🔴 SWEEP-RECREATED: held');
  assert.ok(w.store.objs.has(u.path), '🔴 SWEEP-RECREATED: the new object survives');
  assert.ok(w.db.getAt(`dispatcher_alerts/dispute_upload_held_${u.upload_id}`));
  assert.strictEqual(w.db.getAt(`${PH.nodeOf(u.upload_id)}/sweep_due_at`), null, '🔴 SWEEP-RECREATED: a held row leaves the index');
});
test('SWEEP-BUDGET: 60 stale uploads ⇒ 25 + 25 + 10, done in exactly 3 runs', async () => {
  const w = await dworld();
  for (let i = 0; i < 60; i++) await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG);
  w.c.t += PH.SWEEP_AFTER_MS + 1;
  const runs = [];
  for (let i = 0; i < 3; i++) runs.push((await DC.runDisputeWorker(w.wdeps())).sweep.done);
  assert.deepStrictEqual(runs, [25, 25, 10], '🔴 SWEEP-BUDGET');
});
test('SWEEP-RETRY-BOUND: deletes that keep failing re-arm out of the window; held after 5 attempts with one alert each, never indexed', async () => {
  const w = await dworld();
  const bad = []; for (let i = 0; i < 25; i++) bad.push(await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG));
  w.c.t += 1; const good = await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG);
  const badPaths = new Set(bad.map((u) => u.path));
  w.store.delFails = (p) => badPaths.has(p);
  w.c.t += PH.SWEEP_AFTER_MS + 2;
  await DC.runDisputeWorker(w.wdeps());
  w.c.t += PH.RETRY_SLOT_MS;   // the healthy one is next once the failing rows re-armed
  await DC.runDisputeWorker(w.wdeps());
  assert.strictEqual(w.store.objs.has(good.path), false, '🔴 SWEEP-RETRY-BOUND: the healthy one is swept');
  for (let i = 0; i < 6; i++) { w.c.t += PH.RETRY_SLOT_MS + 1; await DC.runDisputeWorker(w.wdeps()); }
  for (const u of bad) {
    const n = w.db.getAt(PH.nodeOf(u.upload_id));
    assert.ok(Number.isSafeInteger(n.sweep_held_since) && n.sweep_due_at === undefined, `🔴 SWEEP-RETRY-BOUND: held ${u.upload_id.slice(0, 4)}`);
    assert.ok(w.db.getAt(`dispatcher_alerts/dispute_upload_held_${u.upload_id}`));
  }
});

// ══ ADVISOR RULINGS 12-05 ═══════════════════════════════════════════════════════════════════════════════════════════════════════
const RES = require('../tools/dispute-resume-held-core');
const { createSupportTicketCore } = require('../support/support-tickets');

// ── RESOLVED-30D (the honest model's limitToLast, parity-proven: test/honest-model-limittolast-parity.emulator.test.js) ──
test('RESOLVED-30D: newest first within 30 days, (decided_at, id) cursor across pages — every row once, ties by key, the 30-day edge', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w);
  assert.strictEqual((await decide(w, 'admin', id, 'lost', 'other_lost', 'n')).status, 200);
  const tmpl = row(w, id); const t = w.c.t;
  const want = [[tmpl.decided_at, id]];
  for (let i = 0; i < 118; i++) {   // groups of 4 equal decided_at values (ties inside page boundaries)
    const k = `${'a'.repeat(60)}${String(i).padStart(4, '0')}`; const at = t - 1000 - Math.floor(i / 4) * 60000;
    w.db.setAt(`${DM.ROOT}/${k}`, { ...tmpl, decided_at: at, decision: { ...tmpl.decision, at } }); want.push([at, k]);
  }
  const old = `${'b'.repeat(60)}0000`; w.db.setAt(`${DM.ROOT}/${old}`, { ...tmpl, decided_at: t - DC.RESOLVED_MS - 1 });
  want.sort((x, y) => (y[0] - x[0]) || (x[1] < y[1] ? 1 : -1));
  const seen = []; let cursor; let pages = 0;
  do {
    const r = await DC.getDisputesCore(w.deps(), get('admin', { view: 'resolved', ...(cursor ? { cursor } : {}) }));
    assert.strictEqual(r.status, 200, `premise: page ${pages}`);
    assert.ok(r.body.rows.length <= DC.CAP.page);
    seen.push(...r.body.rows.map((x) => x.dispute_id)); cursor = r.body.next_cursor; pages += 1;
  } while (cursor && pages < 10);
  assert.deepStrictEqual(seen, want.map(([, k]) => k), '🔴 RESOLVED-30D: newest first, every row once, ties by key, nothing older than 30 days');
  assert.strictEqual(pages, 3);
});

// ── HELD-INIT owner CLI (ruling Q3) ──
async function heldWorld() {
  const k = killExisting();
  const w = k.w = await dworld({ onTx: k.onTx });
  k.on = true; const r = await open(w, 'ownerX1', w.chargeOf('H1')); k.on = false;
  const id = r.body.dispute_id;
  await DC.noteInitFailure(w.db, id, () => w.c.t); await DC.noteInitFailure(w.db, id, () => w.c.t);
  assert.ok(Number.isSafeInteger(row(w, id).init_held_since), 'premise: held');
  return { w, id };
}
const resume = async (w, argv) => { const out = []; const err = [];
  const code = await RES.runResumeCli({ argv: ['--project', 'xpizza-delivery', ...argv], resolvePrincipalInfo: async () => ({ email: PW.OWNER, source: 'user_token' }), owners: [PW.OWNER],
    getDb: () => w.db, getStore: () => w.store, getClock: async () => () => w.c.t, out: (s) => out.push(s), err: (s) => err.push(s) });
  return { code, out, err }; };
test('RESUME-HELD: the alert names the CLI; a dry run changes nothing; --apply completes via finishOpen; a second --apply is a no-op', async () => {
  const { w, id } = await heldWorld();
  assert.strictEqual(w.db.getAt(`dispatcher_alerts/dispute_init_held_${id}/resume_with`), DC.RESUME_CLI, '🔴 RESUME-HELD: the held alert names the CLI');
  const before = JSON.stringify(w.db.root);
  const dry = await resume(w, []);
  assert.deepStrictEqual([dry.code, JSON.stringify(w.db.root) === before], [0, true], '🔴 RESUME-HELD: a dry run changes nothing');
  w.c.t += 3 * H;   // the owner resumes it later: the resume is a REPAIR ⇒ decide_by restarts at the resume instant (advisor 12-07)
  const ap = await resume(w, ['--apply']);
  assert.strictEqual(ap.code, 0);
  const d = row(w, id);
  assert.deepStrictEqual([d.init_done, d.init_held_since, d.decide_by, d.init_resumed && d.init_resumed.by], [true, undefined, w.c.t + DC.SLA_MS, PW.OWNER.toLowerCase()], '🔴 RESUME-HELD: completed through finishOpen');
  const snap = JSON.stringify(w.db.root);
  const again = await resume(w, ['--apply']);
  assert.deepStrictEqual([again.code, JSON.stringify(w.db.root) === snap], [0, true], '🔴 RESUME-HELD: a second apply is a no-op');
  const refused = await RES.runResumeCli({ argv: ['--apply'], resolvePrincipalInfo: async () => ({ email: 'x@y.hn', source: 'user_token' }), owners: [PW.OWNER], getDb: () => { throw new Error('client before gate'); }, out() {}, err() {} });
  assert.strictEqual(refused, 2, 'a non-owner is refused before any client');
});

// ── PHOTO-RATE-SHARED (ruling Q7): disputePhotoStart spends the SAME per-payee bucket as openDispute ──
test('PHOTO-RATE-SHARED: open + photo start share dispute_open/{payee} (30 an hour); over it ⇒ 429 on both', async () => {
  const w = await dworld({ cancels: ['H2'] });
  const calls = []; const counts = new Map();
  const limiter = async (db, bucket, key, cfg) => { calls.push([bucket, key]); const k = `${bucket}/${key}`; const n = (counts.get(k) || 0) + 1; if (n > cfg.max) return { allowed: false, retryAfterSec: 60 }; counts.set(k, n); return { allowed: true }; };
  const d = () => w.deps({ checkRateLimit: limiter });
  const ps = (charge) => DC.disputePhotoStartCore(d(), post('ownerX1', { payee_id: PAYEE, week_id: w.W1, charge_id: charge, op_id: 'op_0000001', contentType: 'image/jpeg', bytes: 10 }));
  for (let i = 0; i < 29; i++) assert.strictEqual((await ps(w.chargeOf('H1'))).status, 200);
  assert.strictEqual((await DC.openDisputeCore(d(), post('ownerX1', { payee_id: PAYEE, week_id: w.W1, charge_id: w.chargeOf('H1'), reason_code: 'delivered_complete' }))).status, 200);
  assert.deepStrictEqual([...new Set(calls.map((c) => c.join('/')))], [`dispute_open/${PAYEE}`], '🔴 PHOTO-RATE-SHARED: one bucket, the payee key');
  assert.strictEqual((await ps(w.chargeOf('H2'))).status, 429, '🔴 PHOTO-RATE-SHARED: photo start over the shared limit');
  assert.strictEqual((await DC.openDisputeCore(d(), post('ownerX1', { payee_id: PAYEE, week_id: w.W1, charge_id: w.chargeOf('H2'), reason_code: 'delivered_complete' }))).status, 429);
  // failing open the same way: the limiter answers allowed on its own error (index.js checkRateLimit) ⇒ served
  assert.strictEqual((await DC.disputePhotoStartCore(w.deps({ checkRateLimit: async () => ({ allowed: true, retryAfterSec: 0 }) }), post('ownerX1', { payee_id: PAYEE, week_id: w.W1, charge_id: w.chargeOf('H2'), op_id: 'op_0000002', contentType: 'image/jpeg', bytes: 10 }))).status, 200);
});

// ── SEAL (§3.1 Seal + S7): the REAL seal states the credit by inclusion ──
async function sealNext(w, wk) {
  const e = DL.weekBounds(wk).end;
  await PW.bacSeed(w.db, `bac_${wk}`, [wk], e + H);
  await PW.nightly(w.db, w.c, e);
  const s = await PW.seal(w.db, w.c, wk, e + 5 * H);
  assert.strictEqual(s.outcome, 'committed', `premise: ${wk} committed (${JSON.stringify(s).slice(0, 120)})`);
  const entry = w.db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${wk}`);
  return { s, b: w.db.getAt(`${SR.ROOT}/bundle/${PAYEE}/${wk}/${entry.build_id}`) };
}
const creditsIn = (b) => Object.entries((b && b.applications) || {}).filter(([, a]) => a.family === 'dispute_credit');
test('STATED-NEXT + LOST-NOTHING: a won credit is stated in the next seal under dispute_credit on its branch, the obligation +amount; a lost one states nothing', async () => {
  const w = await dworld({ cancels: ['H2'] }); admins(w.db);
  const won = await opened(w, 'H1'); const lost = await opened(w, 'H2');
  w.c.t += H;
  assert.strictEqual((await decide(w, 'admin', won, 'won', 'evidence_supports_restaurant')).status, 200);
  assert.strictEqual((await decide(w, 'admin', lost, 'lost', 'missing_item_confirmed')).status, 200);
  const amount = row(w, won).amount_cents;
  const W2 = DL.nextWeek(w.W1);
  const { s, b } = await sealNext(w, W2);
  const cr = creditsIn(b);
  assert.deepStrictEqual(cr.map(([k, a]) => [k, a.order_id, a.rid, a.delta.dispute_credit]), [[idOf('dispute_credit', won), 'H1', 'x_pizza', amount]], '🔴 STATED-NEXT');
  const others = Object.values(b.applications).filter((a) => a.family !== 'dispute_credit').reduce((x, a) => x + require('../ledger/seal-core').rpOf(a.delta), 0);
  assert.strictEqual(s.obligation_cents - others, amount, '🔴 STATED-NEXT: the obligation moves by +amount');
  assert.ok(!cr.some(([, a]) => a.order_id === 'H2'), '🔴 LOST-NOTHING: a lost dispute states nothing');
});
test('STATED-ONCE: a credit posted twice (decide, mark lost; worker) is ONE op and stated once; never again next week', async () => {
  let w = null; let on = false;
  // the mark is lost once ANY dispute_credit op of this dispute exists (by source_ref), never keyed on the deterministic id under test (s10-39)
  w = await dworld({ onTx: (p) => on && p.startsWith(`${DM.ROOT}/`) && Object.values(w.db.getAt(OPS.NODE) || {}).some((o) => o && o.family === 'dispute_credit' && o.source_ref === p.slice(DM.ROOT.length + 1)) });
  admins(w.db);
  const id = await opened(w); w.c.t += H;
  on = true; assert.strictEqual((await decide(w, 'admin', id, 'won', 'other_won', 'n')).status, 200); on = false;
  w.c.t += MIN; await DC.runDisputeWorker(w.wdeps());
  const W2 = DL.nextWeek(w.W1); const W3 = DL.nextWeek(W2);
  assert.strictEqual(creditsIn((await sealNext(w, W2)).b).length, 1, '🔴 STATED-ONCE');
  assert.strictEqual(creditsIn((await sealNext(w, W3)).b).length, 0, '🔴 STATED-ONCE: never again');
});
// rule 17 (advisor 12-05): the decide-time post is only an optimisation. The decision transaction freezes the credit instruction and
// marks it unposted; the worker re-creates the op from that instruction under the ONE deterministic op id; the seal states the
// dispute_credit family by inclusion, once. So a failed post is stated exactly once, later — never lost, never doubled.
test('POST-FAILED-STATED-ONCE: the decide-time post fails ⇒ 200 and unposted; nothing stated while no op exists; the worker posts from the FROZEN instruction ⇒ the next real seal states it once; a later seal never again', async () => {
  let w = null; let on = false;
  w = await dworld({ onTx: (p) => on && p.startsWith(`${OPS.NODE}/`) });
  admins(w.db);
  const id = await opened(w); w.c.t += H;
  on = true; assert.strictEqual((await decide(w, 'admin', id, 'won', 'other_won', 'n')).status, 200, 'premise: the decision commits although its post failed'); on = false;
  assert.deepStrictEqual([!!w.db.getAt(`${OPS.NODE}/${idOf('dispute_credit', id)}`), Number.isSafeInteger(row(w, id).unposted_since)], [false, true], 'premise: no op, marked unposted');
  const amount = row(w, id).amount_cents; const op = idOf('dispute_credit', id);
  const W2 = DL.nextWeek(w.W1); const W3 = DL.nextWeek(W2); const W4 = DL.nextWeek(W3);
  assert.strictEqual(creditsIn((await sealNext(w, W2)).b).length, 0, 'premise: nothing is stated while no op exists');
  await DC.runDisputeWorker(w.wdeps());
  const got = [creditsIn((await sealNext(w, W3)).b).map(([k, a]) => [k, a.delta.dispute_credit]), creditsIn((await sealNext(w, W4)).b).length];
  assert.deepStrictEqual(got, [[[op, amount]], 0], `🔴 POST-FAILED-STATED-ONCE: stated once by the next seal, never again (${JSON.stringify(got)})`);
});
test('POSTED-AFTER-CUT: a credit posted after a seal cut is stated in the FOLLOWING week', async () => {
  const w = await dworld({ cancels: ['H2'] }); admins(w.db);
  const id = await opened(w, 'H2');   // review: an admin decides any time (past W2's cut)
  const W2 = DL.nextWeek(w.W1); const W3 = DL.nextWeek(W2);
  assert.strictEqual(creditsIn((await sealNext(w, W2)).b).length, 0, 'premise: nothing before the decision');
  w.c.t += H;
  assert.strictEqual((await decide(w, 'admin', id, 'won', 'customer_unresponsive')).status, 200);
  const cr = creditsIn((await sealNext(w, W3)).b);
  assert.deepStrictEqual(cr.map(([k]) => k), [idOf('dispute_credit', id)], '🔴 POSTED-AFTER-CUT');
});

// ── EVIDENCE-BUDGET ──
test('EVIDENCE-BUDGET: a bounded set of fixed paths with a long history (5 real tickets, the cap) — never a scan, never the order node', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w);
  const tok = w.db.getAt('orders/H1/tracking_token');
  assert.ok(typeof tok === 'string' && tok, 'premise: the real release wrote a tracking token');
  let seq = 0;
  for (let i = 0; i < 7; i++) {
    await createSupportTicketCore({ db: w.db, verifyIdToken, checkRateLimit: async () => ({ allowed: true }), now: () => w.c.t + i, newId: () => `tk_${++seq}` },
      { method: 'POST', body: { order_id: 'H1', reason: 'missing', channel: 'inapp', text: `${PII_NOTE} ${i}`, tracking_token: tok }, get: () => undefined });
  }
  assert.strictEqual(Object.keys(w.db.getAt('support_ticket_counts/H1/committed') || {}).length, 5, 'premise: the real writer capped at 5');
  BO._reset(); w.reads.length = 0;
  const r = await DC.getDisputeEvidenceCore(w.deps(), get('admin', { dispute_id: id }));
  assert.strictEqual(r.status, 200);
  const paths = [...w.reads];
  assert.ok(paths.length <= 32, `🔴 EVIDENCE-BUDGET: ${paths.length} reads`);   // r4: + 2 name leaves (G1) + 3 previous-driver reads (G6) + ≤ 3 brand reads (Q15), no other driver here
  assert.ok(!paths.some((p) => p === 'orders/H1' || p === 'orders' || p === DM.ROOT || p === 'support_tickets' || p.startsWith('order_timelines/H1') && !/_at$/.test(p)), '🔴 EVIDENCE-BUDGET: fixed leaves only');
  assert.strictEqual(paths.filter((p) => p.startsWith('support_tickets/')).length, 5);
  assert.deepStrictEqual([r.body.tickets.length, r.body.truncated], [5, false]);
  assert.ok(JSON.stringify(r.body).length < 16 * 1024, '🔴 EVIDENCE-BUDGET: bytes');
});

// ── SWEEP (the remaining cells) ──
test('SWEEP-CRASH-AFTER-CLAIM: the claim commits, the run dies ⇒ resumes at the retry slot and deletes the CLAIMED generation', async () => {
  let w = null; let kill = false;
  w = await dworld({ onTx: (p) => kill && p.startsWith(PH.nodeOf('')) && w.db.getAt(`${p}/state`) === 'sweeping' });
  const u = await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG);
  const gen = w.store.objs.get(u.path).generation;
  w.c.t += PH.SWEEP_AFTER_MS + 1;
  kill = true; await DC.runDisputeWorker(w.wdeps()); kill = false;
  assert.strictEqual(w.db.getAt(`${PH.nodeOf(u.upload_id)}/state`), 'sweeping', 'premise: claimed, the re-arm died');
  await DC.runDisputeWorker(w.wdeps());
  assert.ok(w.store.objs.has(u.path), 'not due again before the retry slot');
  w.c.t += PH.RETRY_SLOT_MS;
  await DC.runDisputeWorker(w.wdeps());
  assert.deepStrictEqual([w.store.objs.has(u.path), w.db.getAt(PH.nodeOf(u.upload_id))], [false, null], '🔴 SWEEP-CRASH-AFTER-CLAIM');
  assert.ok(w.store.log.some(([op, p, g]) => op === 'del' && p === u.path && g === gen), 'the claimed generation');
});
test('SWEEP-CRASH-AFTER-DELETE: the object is deleted, the node removal dies ⇒ the retry sees 404 ⇒ done', async () => {
  let w = null; let kill = false;
  w = await dworld();
  // the node REMOVAL dies (the honest model's remove() has no write hook, so the cell wraps it on the upload node only)
  const ref0 = w.db.ref.bind(w.db);
  w.db.ref = (q) => { const r = ref0(q); if (typeof q === 'string' && q.startsWith(PH.nodeOf(''))) { const rm = r.remove.bind(r); r.remove = async () => { if (kill) throw Object.assign(new Error('killed'), { code: 'killed' }); return rm(); }; } return r; };
  const u = await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG);
  w.c.t += PH.SWEEP_AFTER_MS + 1;
  kill = true; await DC.runDisputeWorker(w.wdeps()); kill = false;
  assert.deepStrictEqual([w.store.objs.has(u.path), w.db.getAt(`${PH.nodeOf(u.upload_id)}/state`)], [false, 'sweeping'], 'premise: deleted, node kept');
  w.c.t += PH.RETRY_SLOT_MS;
  const out = await DC.runDisputeWorker(w.wdeps());
  assert.deepStrictEqual([out.sweep.done, w.db.getAt(PH.nodeOf(u.upload_id))], [1, null], '🔴 SWEEP-CRASH-AFTER-DELETE');
});
test('SWEEP-PROGRESS: 25 bound + 25 held rows issued BEFORE one eligible stale row ⇒ the first run sweeps the eligible one', async () => {
  const w = await dworld();
  const toHold = []; for (let i = 0; i < 25; i++) toHold.push(await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG));
  w.c.t += PH.SWEEP_AFTER_MS + 1;
  const holdPaths = new Set(toHold.map((u) => u.path)); const recreated = new Set();
  w.txHook = (p) => { const id = p.slice(PH.nodeOf('').length); const u = toHold.find((x) => x.upload_id === id);
    if (u && !recreated.has(id) && w.db.getAt(`${p}/state`) === 'sweeping') { recreated.add(id); w.store.objs.delete(u.path); w.store.put(u.path, PNG); } };
  await DC.runDisputeWorker(w.wdeps()); w.txHook = null;
  assert.ok(toHold.every((u) => Number.isSafeInteger(w.db.getAt(`${PH.nodeOf(u.upload_id)}/sweep_held_since`))), 'premise: 25 held');
  w.c.t += 1;
  const bound = []; for (let i = 0; i < 25; i++) { const u = await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG); bound.push(u);
    assert.strictEqual((await PH.bindUpload(w.wdeps(), { uploadId: u.upload_id, disputeId: DM.disputeIdOf(PAYEE, w.chargeOf('H1')), payee: PAYEE, chargeId: w.chargeOf('H1'), uid: 'ownerX1' })).ok, true); }
  w.c.t += 1; const eligible = await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG);
  w.c.t += PH.SWEEP_AFTER_MS + 1;
  await DC.runDisputeWorker(w.wdeps());
  assert.strictEqual(w.store.objs.has(eligible.path), false, '🔴 SWEEP-PROGRESS');
  assert.ok(bound.every((u) => w.store.objs.has(u.path)) && [...holdPaths].every((p) => w.store.objs.has(p)), 'bound and held objects survive');
});
test('BIND-VS-SWEEP (interleaved): a bind committing between the sweep\'s read and its claim wins — a bound object is never deleted; a sweep claiming first makes the bind fail', async () => {
  const w = await dworld();
  const want = (u) => ({ uploadId: u.upload_id, disputeId: DM.disputeIdOf(PAYEE, w.chargeOf('H1')), payee: PAYEE, chargeId: w.chargeOf('H1'), uid: 'ownerX1' });
  // (1) the bind lands inside the sweep (after its node read + stat, before its claim)
  const u1 = await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG);
  w.c.t += PH.SWEEP_AFTER_MS + 1;
  const realStat = w.store.stat; let raced = false;
  w.store.stat = async (p) => { const r = await realStat(p); if (!raced && p === u1.path) { raced = true; w.store.stat = realStat; assert.strictEqual((await PH.bindUpload(w.wdeps(), want(u1))).ok, true); } return r; };
  await DC.runDisputeWorker(w.wdeps());
  assert.deepStrictEqual([w.db.getAt(`${PH.nodeOf(u1.upload_id)}/state`), w.store.objs.has(u1.path)], ['bound', true], '🔴 BIND-VS-SWEEP: a bound object is never deleted');
  // (2) the sweep claims and deletes inside the bind (before its transaction) ⇒ the bind fails, nothing bound
  const u2 = await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG);
  w.c.t += PH.SWEEP_AFTER_MS + 1;
  let swept = false;
  w.txHook = async (p) => { if (!swept && p === PH.nodeOf(u2.upload_id) && w.db.getAt(`${p}/state`) === 'issued') { swept = true; w.txHook = null; await PH.sweepOne(w.wdeps(), u2.upload_id); } };
  const b2 = await PH.bindUpload(w.wdeps(), want(u2));
  assert.deepStrictEqual([b2.ok, w.store.objs.has(u2.path)], [false, false], 'BIND-VS-SWEEP: the sweep won, the bind failed');
});

// ── S7-RESERVED / S7-CONFIRMING / S7-PAID (advisor 12-05 Q12: the S7 helpers, imported from test/_pay-helpers.js) ──
// W (H1, the hosted card order, delivered + attributed; two cash orders) committed + ISSUED; a batch over W in the given state; THEN W1
// (H1 refunded ⇒ the charge) committed + issued; the dispute on that charge is won and posted WHILE the batch sits in that state.
const P7 = require('../test/_pay-helpers');
const PAYC = require('./pay-core');
async function s7world(phase) {
  let kill = false;
  const w = await P7.reserved({ onTx: (p) => kill && p.startsWith(`${OPS.NODE}/`),
    setup: async (db, c) => { await PW.hostedPaid(db, c, 'H1', PW.T0 + 2 * H); await writeDeliveryAttribution(db, 'H1', DRIVER); await PW.bacSeed(db, `bac_${W}`, [W], PW.END + H); } });
  const { c, db } = w;
  if (phase === 'confirming') { kill = true; const r = await P7.confirm(db, c); kill = false; assert.deepStrictEqual([r.code, P7.state(db).active.state], [1, 'confirming'], 'premise: confirming'); }
  if (phase === 'paid') { assert.strictEqual((await P7.confirm(db, c)).code, 0, 'premise: paid'); assert.strictEqual(P7.state(db).paid_through, W); }
  if (phase === 'reserved') assert.strictEqual(P7.state(db).active.state, 'reserved', 'premise: reserved');
  const W1 = DL.nextWeek(W); const E1 = DL.weekBounds(W1).end;
  await PW.refundCard(db, c, 'H1', DL.weekBounds(W1).start + DAY + H);
  await PW.bacSeed(db, `bac_${W1}`, [W1], E1 + H);
  await PW.nightly(db, c, E1);
  assert.strictEqual((await PW.seal(db, c, W1, E1 + 5 * H)).outcome, 'committed', 'premise: W1 committed');
  assert.ok((await PW.job(db, c, { rendererV: 'v1' })).issued.every((x) => x.outcome === 'issued'), 'premise: W1 issued');
  return attach(w, W1);
}
const frozenOf = (w) => { const a = P7.state(w.db).active; const bid = a ? a.batch_id : P7.state(w.db).last_paid.batch_id;
  return JSON.stringify({ W: w.db.getAt(P7.bundlePath(w.db, W)), W1: w.db.getAt(P7.bundlePath(w.db, w.W1)), batch: w.db.getAt(`${PAYC.ROOT}/${PAYEE}/batches/${bid}`), active: a || null }); };
async function s7cell(phase) {
  const w = await s7world(phase); admins(w.db);
  const before = frozenOf(w);
  const id = await opened(w); w.c.t += H;
  assert.strictEqual((await decide(w, 'admin', id, 'won', 'evidence_supports_restaurant')).status, 200);
  assert.ok(w.db.getAt(`${OPS.NODE}/${idOf('dispute_credit', id)}`), 'premise: posted');
  const W2 = DL.nextWeek(w.W1);
  const { b } = await sealNext(w, W2);
  assert.ok((await PW.job(w.db, w.c, { rendererV: 'v1' })).issued.every((x) => x.outcome === 'issued'), 'premise: W2 issued');
  assert.strictEqual(frozenOf(w), before, `🔴 S7-${phase.toUpperCase()}: prior bundles and the batch's frozen instruction byte-equal`);
  assert.deepStrictEqual(creditsIn(b).map(([k]) => k), [idOf('dispute_credit', id)], `🔴 S7-${phase.toUpperCase()}: the credit lands in the next uncommitted week`);
  // finish the batch in flight, then a LATER batch pays the credit's week
  if (phase !== 'paid') assert.strictEqual((await P7.confirm(w.db, w.c)).code, 0, 'premise: the batch in flight completes');
  const plan = await P7.run(w.db, w.c, 'batch', []);
  assert.strictEqual((await P7.run(w.db, w.c, 'batch', ['--apply', '--plan', P7.planOf(plan)])).code, 0, `premise: a later batch reserved (${plan.err.join(' | ')})`);
  assert.strictEqual((await P7.confirm(w.db, w.c, [], { ref: 'DEP000777' })).code, 0, 'premise: the later batch paid');
  assert.strictEqual(P7.state(w.db).paid_through, W2, `🔴 S7-${phase.toUpperCase()}: a later batch pays the credit's week`);
}
test('S7-RESERVED: a credit while a batch is RESERVED — prior bundles + the frozen batch byte-equal; next uncommitted week; a later batch pays it', () => s7cell('reserved'));
test('S7-CONFIRMING: a credit while a batch is CONFIRMING — the same', () => s7cell('confirming'));
test('S7-PAID: a credit after a batch is PAID — the same', () => s7cell('paid'));

// ══ ROUND 4 (advisor 12-05): the U3 shapes G1–G9 + the SLA money ruling + the boundary injections (Q11, Q13b) ═══════════════════
const { timelineStampKey } = require('../order-lifecycle');
const U = require('../unassign-core');
const PH7 = require('../test/_pay-helpers');
const BO = require('../marketing/brand-of');
const DOPS = require('../lib/driver-admin-ops');
class HE extends Error { constructor(c, m) { super(m); this.code = c; } }
// Q16 RULED: a driver's first name by the REAL writers, as order-private.test.js's onboard does: the invitation record → submitDriverProfile →
// approveDriver({ uid, actorUid, firstName }) (auth stubbed). approveDriver NORMALIZES the name; an unresolvable one is an ABSENT account here.
async function named(w, uid, firstName) {
  await w.db.ref(`driver_accounts/${uid}`).set({ enabled: false, onboarding_state: 'pending', version: 0, phone: '+504INVITE00', name: 'Invite Name' });
  const deps = { db: w.db, HttpsError: HE, now: w.c.t, auth: { getUser: async () => ({ disabled: false }), updateUser: async () => ({}) } };
  await DOPS.submitDriverProfile({ uid, name: `${firstName} P`, phone: '+50499991234', vehicle: 'moto', plate: 'P1' }, deps);
  await DOPS.approveDriver({ uid, actorUid: CENTRAL, firstName }, deps);
  assert.strictEqual(w.db.getAt(`driver_accounts/${uid}/first_name`), firstName, 'premise: the real approve wrote the first name');
}
const tamper = (w, order = 'H1') => {   // the OPEN-UNVERIFIED-BUNDLE tamper: still a charge, only the digest catches it ⇒ returns the restore
  const p = `${SR.ROOT}/bundle/${PAYEE}/${w.W1}/${w.entry.build_id}/applications/${w.chargeOf(order)}/delta/food`;
  const was = w.db.getAt(p); w.db.setAt(p, 2 * was); return () => w.db.setAt(p, was);
};
// the unassign audit exactly as unassign-core writes it (its exported create-only record, at its path)
const unassignEvent = (w, op, from) => w.db.ref(`order_events/H1/unassign_${op}`).transaction(U.auditCreateOnly({ action: 'unassign', by: 'central', by_uid: CENTRAL, by_kind: 'dispatcher', from_driver: from, at: w.c.t }));

test('NAMES-ROWS-HEADER + ORDER-AT: rows and the evidence header carry order_ref, order_no, branch_name (Pagos readers); order_at = the timeline new_at', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w);
  const no = w.db.getAt('orders/H1/display_number');
  assert.ok(Number.isSafeInteger(no), 'premise: the real stamp wrote the display number');
  const rows = (await DC.getDisputesCore(w.deps(), get('admin', { view: 'pending' }))).body.rows;
  assert.deepStrictEqual(rows.map((r) => [r.order_ref, r.order_no, r.brand_name, r.branch_name]), [['H1', no, 'X. Pizza', 'X. Pizza']], '🔴 NAMES-ROWS-HEADER: the row');
  const before = w.db.getAt('order_timelines/H1/new_at');
  let ev = (await DC.getDisputeEvidenceCore(w.deps(), get('admin', { dispute_id: id }))).body.dispute;
  assert.deepStrictEqual([ev.order_ref, ev.order_no, ev.brand_name, ev.branch_name, ev.order_at], ['H1', no, 'X. Pizza', 'X. Pizza', Number.isSafeInteger(before) ? before : null], '🔴 NAMES-ROWS-HEADER: the header');
  if (!Number.isSafeInteger(before)) {   // the lifecycle writer's first-entry stamp (index.js logOrderLifecycle: its key fn, create-only)
    const at = w.c.t - 3 * DAY;
    await w.db.ref(`order_timelines/H1/${timelineStampKey('new')}`).transaction((cur) => (cur === null ? at : undefined));
    ev = (await DC.getDisputeEvidenceCore(w.deps(), get('admin', { dispute_id: id }))).body.dispute;
    assert.strictEqual(ev.order_at, at, '🔴 ORDER-AT: the timeline new_at, never opened_at');
  }
  assert.notStrictEqual(ev.order_at, ev.opened_at, '🔴 ORDER-AT: never opened_at');
  // ROW-BUDGET: two resolved rows on ONE rid ⇒ the brand resolved once (the per-call memo); 2 leaves per row; never a whole order
  const c1 = await opened(w, 'H2');
  assert.strictEqual((await decide(w, 'admin', id, 'won', 'evidence_supports_restaurant')).status, 200);
  assert.strictEqual((await decide(w, 'admin', c1, 'lost', 'missing_item_confirmed')).status, 200);
  BO._reset(); w.reads.length = 0;
  const res = await DC.getDisputesCore(w.deps(), get('admin', { view: 'resolved' }));
  assert.deepStrictEqual(res.body.rows.map((r) => r.brand_name), ['X. Pizza', 'X. Pizza']);
  const brandReads = w.reads.filter((p) => p.startsWith('brands/') || p.endsWith('/identity/brand_id'));
  assert.ok(brandReads.length <= 3 && new Set(brandReads).size === brandReads.length, `🔴 ROW-BUDGET: the brand once per rid (${brandReads})`);
  // the budget: the admin gate (platform_admins/{uid}) + the page query + 2 leaves per row + ≤ 3 brand reads
  assert.ok(w.reads.length <= 1 + 1 + 2 * 2 + 3 && !w.reads.some((p) => p === 'orders/H1' || p === 'orders/H2'), `🔴 ROW-BUDGET: ${w.reads.length} reads: ${w.reads.join(" ")}`);
  // fail-soft: a REAL read failure on the brand-name leaf only (a db wrapper, the S7 NULL-FIRST / onChainRead injection style) ⇒
  // brand_name null, the rows still served — never a refusal
  const nameFails = new Proxy(w.db, { get: (t, k) => (k === 'ref'
    ? (p) => (p === 'brands/x_pizza/name' ? { once: async () => { throw Object.assign(new Error('unavailable'), { code: 'unavailable' }); } } : t.ref(p))
    : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) });
  BO._reset();
  const soft = await DC.getDisputesCore(w.deps({ db: nameFails }), get('admin', { view: 'resolved' }));
  const softRows = (soft.body && Array.isArray(soft.body.rows)) ? soft.body.rows : null;   // a refusal reaches the marked assertion (s10-68), never a TypeError
  assert.deepStrictEqual([soft.status, softRows && softRows.map((r) => r.order_ref).sort(), softRows && softRows.map((r) => r.brand_name)], [200, ['H1', 'H2'], [null, null]], '🔴 NAMES-ROWS-HEADER: brand fail-soft');
  // and a non-string stored name ⇒ null (brandNameOf's own type check)
  BO._reset(); w.db.setAt('brands/x_pizza/name', 7);
  assert.deepStrictEqual((await DC.getDisputesCore(w.deps(), get('admin', { view: 'resolved' }))).body.rows.map((r) => r.brand_name), [null, null], 'NAMES-ROWS-HEADER: a non-string name ⇒ null');
});
test('BY-NAME (G3, plan 12-08): an ADMIN decision stores and serves the decider\'s display name (admin/endpoint displayName of the verified token, the ONE rule); no name claim / not a name / an SLA award / a legacy row ⇒ null; the uid never', async () => {
  const w = await dworld({ cancels: ['H2', 'H3', 'H4', 'H5'] }); admins(w.db);
  const sla = await opened(w, 'H1'); const named = await opened(w, 'H2'); const bare = await opened(w, 'H3'); const mail = await opened(w, 'H4');
  for (const [who, id] of [['adminNamed', named], ['admin', bare], ['adminMail', mail]]) assert.strictEqual((await decide(w, who, id, 'lost', 'missing_item_confirmed')).status, 200, `premise: ${who} decides`);
  w.c.t = row(w, sla).decide_by + 5 * MIN;
  assert.strictEqual((await DC.runDisputeWorker(w.wdeps())).sla_won, 1, 'premise: the SLA award');
  // the WRITER: the name is stamped on the decision in the decide transaction (NFKC + trim, as «guardada por …»); nothing else stored
  assert.strictEqual(row(w, named).decision.by_name, 'Ana López', '🔴 BY-NAME: the decide transaction stores the display name');   // kills_with: g3-name-dropped, g3-raw-claim (an untrimmed claim is not the display name)
  assert.deepStrictEqual([row(w, bare).decision.by_name, row(w, mail).decision.by_name, row(w, sla).decision.by_name], [undefined, undefined, undefined], '🔴 BY-NAME-NONE: no name claim / an email / the SLA ⇒ no by_name stored');
  // a legacy decision (decided before G3: no by_name) ⇒ null
  const legacy = await opened(w, 'H5'); w.db.setAt(`disputes/${legacy}/state`, 'lost'); w.db.setAt(`disputes/${legacy}/decision`, { by: ADMIN, at: w.c.t, code: 'missing_item_confirmed' });
  for (const [id, bySla, name] of [[named, false, 'Ana López'], [bare, false, null], [mail, false, null], [sla, true, null], [legacy, false, null]]) {
    const r = await DC.getDisputeEvidenceCore(w.deps(), get('admin', { dispute_id: id }));
    assert.deepStrictEqual([r.body.dispute.decision.by_sla, r.body.dispute.decision.by_name], [bySla, name], `🔴 BY-NAME: the reader serves the STORED name (${id})`);   // kills_with: g3-reader-null
    assert.ok(!JSON.stringify(r.body).includes(ADMIN), '🔴 BY-NAME: never the decider uid');
  }
});
test('UPLOADED-AT: the bind records bound_at (server time); the completion copies it; the evidence returns photo.uploaded_at — no capture time', async () => {
  const w = await dworld(); admins(w.db);
  const u = await upload(w, 'ownerX1', w.chargeOf('H1'), JPEG);
  w.c.t += 7 * MIN;
  const id = await opened(w, 'H1', { photo_upload_id: u.upload_id });
  const boundAt = w.db.getAt(`${PH.nodeOf(u.upload_id)}/bound_at`);
  assert.strictEqual(boundAt, w.c.t, 'premise: the bind stamped its server time');
  assert.strictEqual(row(w, id).photo.bound_at, boundAt, '🔴 UPLOADED-AT: the completion copies bound_at into photo');
  const ev = await DC.getDisputeEvidenceCore(w.deps(), get('admin', { dispute_id: id }));
  assert.deepStrictEqual([Object.keys(ev.body.photo).sort(), ev.body.photo.uploaded_at], [['type', 'uploaded_at', 'url'], boundAt], '🔴 UPLOADED-AT');
});
test('STRICT-BODY: openDispute, disputePhotoStart and decideDispute refuse a non-object body or any unknown key ⇒ 400 bad_request, nothing written', async () => {
  const w = await dworld(); admins(w.db);
  const ok = { open: { payee_id: PAYEE, week_id: w.W1, charge_id: w.chargeOf('H1'), reason_code: 'delivered_complete' },
    photo: { payee_id: PAYEE, week_id: w.W1, charge_id: w.chargeOf('H1'), op_id: 'op_0000009', contentType: 'image/jpeg', bytes: 12 } };
  const bad = (b) => [null, 'x', [], [ok.open], 7, ...(b ? [{ ...b, extra: 1 }, { ...b, __proto_x: true }] : [])];
  for (const body of bad(ok.open)) {
    assert.deepStrictEqual(await DC.openDisputeCore(w.deps(), post('ownerX1', body)), { status: 400, body: { error: 'bad_request' } }, `🔴 STRICT-BODY: open ${JSON.stringify(body)}`);
  }
  for (const body of bad(ok.photo)) {
    assert.deepStrictEqual(await DC.disputePhotoStartCore(w.deps(), post('ownerX1', body)), { status: 400, body: { error: 'bad_request' } }, `🔴 STRICT-BODY: photo ${JSON.stringify(body)}`);
  }
  assert.deepStrictEqual([w.db.getAt(DM.ROOT), w.db.getAt(DM.UPLOADS)], [null, null], '🔴 STRICT-BODY: nothing written');
  const id = await opened(w);
  const okd = { dispute_id: id, outcome: 'won', code: 'evidence_supports_restaurant' };
  for (const body of bad(okd)) {
    assert.deepStrictEqual(await DC.decideDisputeCore(w.deps(), post('admin', body)), { status: 400, body: { error: 'bad_request' } }, `🔴 STRICT-BODY: decide ${JSON.stringify(body)}`);
  }
  assert.strictEqual(row(w, id).state, 'pending', '🔴 STRICT-BODY: no decision');
  assert.strictEqual((await DC.decideDisputeCore(w.deps(), post('admin', { ...okd, note: 'ok' }))).status, 200, 'the four keys exactly are accepted');
});
test('DRIVER-NAME-3: driver_first_name = the name (stamp + account) | «Repartidor» (stamp, unresolvable) | null (NO stamp: never folded)', async () => {
  const w = await dworld({ cancels: ['H2'] }); admins(w.db);
  const h = await opened(w, 'H1'); const c1 = await opened(w, 'H2');
  const nameOf = async (id) => (await DC.getDisputeEvidenceCore(w.deps(), get('admin', { dispute_id: id }))).body.driver_first_name;
  assert.strictEqual(await nameOf(h), 'Repartidor', '🔴 DRIVER-NAME-3: a stamp with no resolvable name');
  assert.strictEqual(await nameOf(c1), null, '🔴 DRIVER-NAME-3: no stamp ⇒ null, never «Repartidor»');
  await named(w, DRIVER, 'Carlos');   // Q16: the REAL approve path
  assert.strictEqual(await nameOf(h), 'Carlos', '🔴 DRIVER-NAME-3: the stamp\'s first name');
});
test('PREVIOUS-NAMES: the other known drivers\' first names only (deduped, never the stamp, «Repartidor» unresolved, [] when none), ≤ 20 + truncated; no uid anywhere', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w);
  const ev = async () => (await DC.getDisputeEvidenceCore(w.deps(), get('admin', { dispute_id: id }))).body;
  assert.deepStrictEqual([(await ev()).previous_first_names, (await ev()).previous_truncated], [[], false], '🔴 PREVIOUS-NAMES: deduped, the stamp excluded; none but the stamp ⇒ []');
  await named(w, 'drv_prev01', 'Lucía');   // Q16: the REAL approve path; drv_prev02 has NO account (unresolvable ⇒ «Repartidor»)
  await unassignEvent(w, 'op_a1', 'drv_prev01'); await unassignEvent(w, 'op_a2', DRIVER); await unassignEvent(w, 'op_a3', 'drv_prev02'); await unassignEvent(w, 'op_a4', 'drv_prev01');
  let b = await ev();
  assert.deepStrictEqual([b.previous_first_names, b.previous_truncated], [['Lucía', 'Repartidor'], false], '🔴 PREVIOUS-NAMES: deduped, the stamp excluded, unresolved ⇒ «Repartidor»');
  let s = JSON.stringify(b);
  assert.ok(!s.includes('drv_prev01') && !s.includes('drv_prev02') && !s.includes(DRIVER) && !s.includes(ADMIN), '🔴 Privacy: no uid anywhere');
  for (let i = 0; i < 20; i++) await unassignEvent(w, `op_b${String(i).padStart(2, '0')}`, `drv_more${String(i).padStart(2, '0')}`);
  b = await ev(); s = JSON.stringify(b);
  // the read is BOUNDED at 20 unassign events (+1 for an honest flag, PLAN §2.7 / NOTE G6): the first 20 keys are op_a1..a4 + op_b00..b15,
  // so the names are drv_prev01, drv_prev02 + drv_more00..15 (the stamp and the duplicate dropped) = 18, truncated; never a read past the cap
  assert.deepStrictEqual([b.previous_first_names.length, b.previous_truncated], [18, true], '🔴 PREVIOUS-NAMES: ≤ 20 + truncated');
  assert.ok(!/drv_/.test(s) && !s.includes(DRIVER), '🔴 Privacy: no uid anywhere (capped)');
});
test('DECIDE-MONEY-UNVERIFIED: the charge\'s bundle no longer verifies ⇒ can_decide false, decideDispute 409 money_unverified, nothing written; the evidence stays readable', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w);
  const before = JSON.stringify(row(w, id));
  tamper(w);
  const ev = await DC.getDisputeEvidenceCore(w.deps(), get('admin', { dispute_id: id }));
  assert.deepStrictEqual([ev.status, ev.body.charge.verified, ev.body.can_decide], [200, false, false], '🔴 DECIDE-MONEY-UNVERIFIED: readable, not decidable');
  for (const [o, c] of [['won', 'evidence_supports_restaurant'], ['lost', 'missing_item_confirmed']]) {
    const r = await decide(w, 'admin', id, o, c);
    assert.deepStrictEqual(r, { status: 409, body: { error: 'money_unverified' } }, '🔴 DECIDE-MONEY-UNVERIFIED: refused with its own code');
  }
  assert.strictEqual(JSON.stringify(row(w, id)), before, '🔴 DECIDE-MONEY-UNVERIFIED: nothing written');
  assert.strictEqual(w.db.getAt(`${OPS.NODE}/${idOf('dispute_credit', id)}`), null);
});
test('SLA-MONEY-UNVERIFIED: an overdue dispute whose money does not verify is MOVED to review (one tx) + one alert, never awarded, out of the SLA index; an outage leaves it', async () => {
  let down = false;
  const w = await dworld({ readFail: (p) => down && p.startsWith(`${SR.ROOT}/bundle/`) }); admins(w.db);
  const id = await opened(w);
  w.c.t = row(w, id).decide_by + 5 * MIN;
  down = true;   // an OUTAGE (a thrown read) is never «unverified»: the row stays for the next run
  let out = await DC.runDisputeWorker(w.wdeps());
  assert.deepStrictEqual([out.sla_won, out.sla_unverified, out.sla_deferred, row(w, id).eligibility, Number.isSafeInteger(row(w, id).pending_by)], [0, 0, 1, 'ok', true], '🔴 SLA-MONEY-UNVERIFIED: an outage moves nothing');
  down = false; tamper(w);
  out = await DC.runDisputeWorker(w.wdeps());
  const d = row(w, id);
  assert.deepStrictEqual([out.sla_won, out.sla_unverified, d.state, d.eligibility, d.review_since, d.pending_by, d.decide_by, d.credit, d.decision],
    [0, 1, 'pending', 'review', w.c.t, undefined, undefined, undefined, undefined], '🔴 SLA-MONEY-UNVERIFIED: moved to review, no award');
  assert.strictEqual(w.db.getAt(`dispatcher_alerts/dispute_money_unverified_${id}/code`), 'money_unverified', '🔴 SLA-MONEY-UNVERIFIED: the alert');
  assert.strictEqual((await w.db.ref(DM.ROOT).orderByChild('pending_by').startAt(1).limitToFirst(1).once('value')).val(), null, '🔴 SLA-MONEY-UNVERIFIED: out of the SLA index (the next page progresses)');
  const at = w.db.getAt(`dispatcher_alerts/dispute_money_unverified_${id}/created_at`);
  w.c.t += H; out = await DC.runDisputeWorker(w.wdeps());
  assert.deepStrictEqual([out.sla_unverified, w.db.getAt(`dispatcher_alerts/dispute_money_unverified_${id}/created_at`)], [0, at], '🔴 SLA-MONEY-UNVERIFIED: the alert once');
  assert.strictEqual(w.db.getAt(`${OPS.NODE}/${idOf('dispute_credit', id)}`), null, '🔴 SLA-MONEY-UNVERIFIED: no credit');
});
test('RE-VERIFIES-DECIDABLE: moved to review on unverified money; the bundle verifies again ⇒ can_decide true and an admin decide succeeds', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w);
  w.c.t = row(w, id).decide_by + 5 * MIN;
  const restore = tamper(w);
  assert.strictEqual((await DC.runDisputeWorker(w.wdeps())).sla_unverified, 1, 'premise: moved to review');
  restore();
  const ev = await DC.getDisputeEvidenceCore(w.deps(), get('admin', { dispute_id: id }));
  assert.deepStrictEqual([ev.body.charge.verified, ev.body.can_decide], [true, true], '🔴 RE-VERIFIES-DECIDABLE: decidable again');
  const r = await decide(w, 'admin', id, 'won', 'evidence_supports_restaurant');
  assert.deepStrictEqual([r.status, row(w, id).state], [200, 'won'], '🔴 RE-VERIFIES-DECIDABLE: an admin decides it');
});
// Q11 RULED: a BOUNDARY INJECTION (like S7's BANK-MISSING): no real writer produces > 20 adjustments for one order in a week. It plants 21
// order-scoped adjustments into the verified W1 bundle (re-digested exactly as the pay helpers' forge does) and asserts the cap.
// ══ U2 «Disputar cargo» fields (MK-6, advisor 12-08) ═══════════════════════════════════════════════════════════════════════════════════
const pdeps = (w) => ({ db: w.db, verifyIdToken, now: () => w.c.t, log: { error() {}, warn() {}, log() {} } });
const pagosOrder = (w, ref = 'H1', wk = w.W1) => PC.getPagosOrderCore(pdeps(w), get('ownerX1', { payee_id: PAYEE, week_id: wk, order_ref: ref }));
const stmtRows = async (w) => (await PC.getStatementCore(pdeps(w), get('ownerX1', { payee_id: PAYEE, week_id: w.W1 }))).body.adjustments;
const mineOf = (w) => DC.getDisputeMineCore(w.deps(), get('ownerX1', { payee_id: PAYEE, week_id: w.W1, charge_id: w.chargeOf('H1') }));
const chargeRow = (rows) => rows.find((x) => x.charge !== null);
// the REAL ticket writer (support-tickets createSupportTicketCore), with the id it would mint injected (time-prefixed, as in production)
const ticket = async (w, id, reason) => { const tok = w.db.getAt('orders/H1/tracking_token');
  const r = await createSupportTicketCore({ db: w.db, verifyIdToken, checkRateLimit: async () => ({ allowed: true }), now: () => w.c.t, newId: () => id },
    { method: 'POST', body: { order_id: 'H1', reason, channel: 'inapp', tracking_token: tok }, get: () => undefined });
  assert.ok(r && r.status === 200, `premise: the real writer committed ticket ${id} (${JSON.stringify(r && r.body).slice(0, 60)})`); };
const tid = (t, tail) => `${t.toString(36)}_${tail}`;   // production's id: `${Date.now().toString(36)}_…`

test('U2-REASON (field 1): the customer\'s reason = the FIRST committed ticket by its time-prefixed id — written OUT of order, the older id wins; an equal prefix tiebreaks by the whole id; an unknown or missing code ⇒ \'other\'; NO committed ticket ⇒ null; on getPagosOrder\'s charge and getDisputeMine, never on the statement rows', async () => {
  const w = await dworld(); const id = await opened(w);
  assert.deepStrictEqual([chargeRow((await pagosOrder(w)).body.adjustments).charge.customer_reason, (await mineOf(w)).body.customer_reason], [null, null], '🔴 U2-REASON: no ticket ⇒ null');   // kills_with: u2-reason-none
  const t = w.c.t;
  await ticket(w, tid(t + 60000, 'b'), 'late');    // the NEWER ticket is written first
  await ticket(w, tid(t, 'z'), 'wrong');           // the OLDER one second
  assert.deepStrictEqual([chargeRow((await pagosOrder(w)).body.adjustments).charge.customer_reason, (await mineOf(w)).body.customer_reason], ['wrong', 'wrong'], '🔴 U2-REASON: the oldest id wins, not the first written');   // kills_with: u2-reason-last
  await ticket(w, tid(t, 'a'), 'missing');         // the SAME time prefix: the whole id tiebreaks
  assert.strictEqual((await mineOf(w)).body.customer_reason, 'missing', '🔴 U2-REASON: an equal prefix ⇒ the smaller whole id');
  w.db.setAt(`support_tickets/${tid(t, 'a')}/reason`, 'legacy_code');   // a perturbation of the REAL ticket: a code this build does not know
  assert.strictEqual((await mineOf(w)).body.customer_reason, 'other', '🔴 U2-REASON: an unknown code ⇒ other (the neutral sentence)');   // kills_with: u2-reason-unknown-null
  w.db.setAt(`support_tickets/${tid(t, 'a')}`, null);   // the committed id whose record is gone
  assert.strictEqual((await mineOf(w)).body.customer_reason, 'other', '🔴 U2-REASON: a committed ticket without a readable code ⇒ other');
  assert.ok((await stmtRows(w)).every((x) => !(x.charge && 'customer_reason' in x.charge)), '🔴 U2-REASON: never on the statement rows');
  assert.ok(id, 'premise: a dispute exists (getDisputeMine)');
});

test('U2-DELIVERED (fields 2 + 5): getPagosOrder serves delivered_at (the order_timelines leaf the lifecycle trigger stamps) ONLY with a charge; the statement\'s charged row carries it, a plain row null; ONE read per request', async () => {
  const w = await dworld();
  // the lifecycle trigger's OWN first-entry stamp (index.js logOrderLifecycle: the transaction set only if absent), at the REAL delivery time
  const at = w.db.getAt('orders/H1/delivered_at');
  assert.ok(Number.isSafeInteger(at), 'premise: the real completion batch delivered H1');
  await w.db.ref(`order_timelines/H1/${timelineStampKey('delivered')}`).transaction((cur) => (cur === null ? at : undefined));
  w.reads.length = 0;
  const po = await pagosOrder(w);
  assert.deepStrictEqual([po.status, po.body.delivered_at], [200, at], '🔴 U2-DELIVERED: getPagosOrder with a charge');   // kills_with: u2-delivered-off
  const rows = await stmtRows(w);
  const of = (ref) => rows.filter((x) => x.order_ref === ref).map((x) => [x.kind, x.charge !== null, x.delivered_at]).sort();
  assert.deepStrictEqual(of('H1'), [['commission_reversal', false, null], ['refund_charge', true, at]], '🔴 U2-DELIVERED: the charged row only');   // kills_with: u2-delivered-every-row
  assert.ok(of('H2').every(([, , d]) => d === null), 'U2-DELIVERED: H2 (never stamped delivered) ⇒ null even when charged');
  const c1 = await pagosOrder(w, 'C1', W);   // a cash order of W: no charge
  assert.deepStrictEqual([c1.status, c1.body.delivered_at, c1.body.total_cents], [200, null, null], '🔴 U2-DELIVERED: no charge ⇒ null');
});

test('U2-ROLE (field 3): getDisputeMine serves opened_role from the dispute record (the opener\'s admitted role), no read', async () => {
  const w = await dworld(); const id = await opened(w);
  assert.deepStrictEqual([row(w, id).opened_role, (await mineOf(w)).body.opened_role], ['owner', 'owner'], '🔴 U2-ROLE');   // kills_with: u2-role-null
});

test('U2-TOTAL (field 4): getPagosOrder total_cents = the seal\'s OWN frozen snapshot total (snapshotOf over readSources) — H1 resolves at the active attempt with NO attempts query; a dispatcher\'s edit of orders/H1/total changes nothing', async () => {
  const w = await dworld();
  const viaSeal = await RBX.readSources(w.db, 'H1');   // the seal's OWN resolution (snapshotOf over readSources)
  assert.ok(viaSeal.alloc && !w.db.getAt('ledger_alloc/H1'), 'premise: H1 resolves through its hosted attempt, not ledger_alloc');
  w.db.setAt('orders/H1/total', 1);   // a dispatcher may write the order (rules: orders/$order_id .write) — never a source of the frozen total
  w.reads.length = 0;
  const po = await pagosOrder(w);
  assert.strictEqual(po.body.total_cents, foodPartsX(viaSeal.alloc).total, '🔴 U2-TOTAL: parity with the seal');   // kills_with: u2-total-orders
  assert.ok(!w.reads.some((p) => p === 'payment_attempts'), '🔴 U2-TOTAL: no attempts query when the active attempt resolves');
  assert.ok(!w.reads.some((p) => p === 'orders/H1' || p === 'orders/H1/total'), '🔴 U2-TOTAL: never orders/{id} whole, never its total');
});

test('U2-TOTAL-STEP4 (field 4, advisor 12-08): the active pointer names NO attempt record (the hosted flow\'s own «pointer set, record missing» state) ⇒ snapshotOf\'s step 4: the SAME bounded attempts query runs and the total still equals the seal\'s', async () => {
  const w = await dworld();
  w.db.setAt('orders/H1/active_attempt_id', 'zz_missing_attempt');   // a perturbation of REAL data: the pointer to a record that does not exist
  const viaSeal = await RBX.readSources(w.db, 'H1');
  assert.ok(viaSeal.alloc, 'premise: the seal still resolves a snapshot (the deduped attempts)');
  w.reads.length = 0;
  const po = await pagosOrder(w);
  assert.ok(w.reads.includes('payment_attempts'), '🔴 U2-TOTAL-STEP4: the attempts query ran');   // kills_with: u2-total-skip4
  assert.strictEqual(po.body.total_cents, foodPartsX(viaSeal.alloc).total, '🔴 U2-TOTAL-STEP4: parity with the seal');
});

test('U2-TOTAL-FOREIGN (field 4, Codex #766 P2-1): the editable active pointer names ANOTHER order\'s real attempt ⇒ never that attempt\'s money: the seal only sees attempts whose order_id is this order, so the adapter falls through to the same bounded query and parity holds', async () => {
  const w = await dworld();
  const foreign = w.db.getAt('orders/H2/active_attempt_id');
  assert.ok(typeof foreign === 'string' && w.db.getAt(`payment_attempts/${foreign}/ledger`) && w.db.getAt(`payment_attempts/${foreign}/order_id`) === 'H2', 'premise: H2\'s real attempt, with its ledger');
  const ownSnap = (await RBX.readSources(w.db, 'H1')).alloc; const own = foodPartsX(ownSnap).total;
  assert.notDeepStrictEqual(w.db.getAt(`payment_attempts/${foreign}/ledger`), ownSnap, 'premise: H2\'s attempt is a DIFFERENT snapshot (its own created_at)');
  w.db.setAt('orders/H1/active_attempt_id', foreign);   // a dispatcher may write the order (rules: orders/$order_id .write)
  const viaSeal = await RBX.readSources(w.db, 'H1');
  assert.deepStrictEqual(viaSeal.alloc, ownSnap, 'premise: the seal ignores the foreign pointer');
  const leafMap = new Map(); const leaf = (p) => { if (!leafMap.has(p)) leafMap.set(p, Promise.resolve(w.db.getAt(p))); return leafMap.get(p); };
  assert.deepStrictEqual(await RBX.frozenSnapshotOf(w.db, leaf, 'H1'), viaSeal.alloc, '🔴 U2-TOTAL-FOREIGN: the adapter\'s snapshot = the seal\'s, never the other order\'s attempt');   // kills_with: u2-total-no-bind
  w.reads.length = 0;
  const po = await pagosOrder(w);
  assert.strictEqual(po.body.total_cents, own, '🔴 U2-TOTAL-FOREIGN: the served total = the seal\'s');
  assert.ok(w.reads.includes('payment_attempts'), '🔴 U2-TOTAL-FOREIGN: the bounded query ran (the seal\'s step 4)');
});

test('U2-DISPUTE-TIMES (fields 6 + 7): charge.dispute carries opened_at and decide_by FROM THE RECORD — ok ⇒ opened_at + 48 h; review open ⇒ null; an SLA move to review ⇒ null, opened_at kept; a repaired open ⇒ repair + 48 h; no added read', async () => {
  const served = async (w, order = 'H1') => { const r = (await stmtRows(w)).find((x) => x.charge && x.charge.charge_id === w.chargeOf(order)); return r.charge.dispute; };
  const w = await dworld({ cancels: ['H2'] }); admins(w.db);
  const h = await opened(w, 'H1'); w.c.t += H; const c2 = await opened(w, 'H2');
  const dh = await served(w, 'H1'); const d2 = await served(w, 'H2');
  assert.deepStrictEqual([dh.opened_at, dh.decide_by], [row(w, h).opened_at, row(w, h).opened_at + DC.SLA_MS], '🔴 U2-DISPUTE-TIMES: ok ⇒ opened_at + 48 h');
  assert.deepStrictEqual([row(w, c2).eligibility, d2.opened_at, d2.decide_by], ['review', row(w, c2).opened_at, null], '🔴 U2-DISPUTE-TIMES: a review open ⇒ null');   // kills_with: u2-decide-computed
  w.c.t = row(w, h).decide_by + 5 * MIN; const restore = tamper(w);
  assert.strictEqual((await DC.runDisputeWorker(w.wdeps())).sla_unverified, 1, 'premise: moved to review');
  restore();
  const moved = await served(w, 'H1');
  assert.deepStrictEqual([moved.opened_at, moved.decide_by], [row(w, h).opened_at, null], '🔴 U2-DISPUTE-TIMES: an SLA move ⇒ null, opened_at kept');   // kills_with: u2-decide-raw
  const k = killExisting(); const w2 = k.w = await dworld({ onTx: k.onTx }); k.on = true;
  const r = await open(w2, 'ownerX1', w2.chargeOf('H1')); const id2 = r.body.dispute_id;
  k.on = false; w2.c.t += 3 * H; const repairedAt = w2.c.t;
  assert.strictEqual((await DC.runDisputeWorker(w2.wdeps())).repaired, 1, 'premise: the worker repaired the open');
  const rep2 = await served(w2, 'H1');
  assert.deepStrictEqual([rep2.decide_by, row(w2, id2).decide_by], [repairedAt + DC.SLA_MS, repairedAt + DC.SLA_MS], '🔴 U2-DISPUTE-TIMES: a repaired open ⇒ repair + 48 h');   // kills_with: u2-decide-computed
});

test('PAGOS-ORDER-CAP: a boundary injection: no real writer produces > 20 adjustments for one order in a week ⇒ 20 rows + more: true', async () => {
  const w = await dworld();
  assert.strictEqual(PC.ORDER_ADJ_MAX, 20, '🔴 PAGOS-ORDER-CAP: the pin');
  PH7.forge(w.db, w.W1, (b) => { for (let i = 0; i < 21; i++) b.applications[`inj_${String(i).padStart(2, '0')}`] = { family: 'other', order_id: 'H1', rid: 'x_pizza', delta: { other: -100 } }; });
  const r = await PC.getPagosOrderCore(w.deps(), get('ownerX1', { payee_id: PAYEE, week_id: w.W1, order_ref: 'H1' }));
  assert.strictEqual(r.status, 200, `premise: ${JSON.stringify(r.body).slice(0, 120)}`);
  assert.deepStrictEqual([r.body.adjustments.length, r.body.more], [20, true], '🔴 PAGOS-ORDER-CAP: 20 + more');
});
// Q13b RULED (a): a BOUNDARY INJECTION, UNREACHABLE from today's writers — S3's deriver opens items only on DELIVERED cash / card-at-door
// orders, while a dispute charge comes only from a cancel or a refund of an ONLINE card order. It guards a FUTURE writer; it is not a
// claimed real path. The plant is the deriver's exact write (ledger/evidence.js:227 { reason, since }).
test('CARRIED-ORDER: a boundary injection (unreachable today): a won, posted credit on a carried order is NOT stated; the item removed ⇒ the following seal states it', async () => {
  const w = await dworld(); admins(w.db);
  const id = await opened(w, 'H1');
  w.c.t += H;
  assert.strictEqual((await decide(w, 'admin', id, 'won', 'evidence_supports_restaurant')).status, 200);
  assert.ok(Number.isSafeInteger(row(w, id).posted_at), 'premise: posted');
  const W2 = DL.nextWeek(w.W1); const e2 = DL.weekBounds(W2).end;
  await PW.bacSeed(w.db, `bac_${W2}`, [W2], e2 + H);
  await PW.nightly(w.db, w.c, e2);
  await w.db.ref('ledger/evidence_open/H1').set({ reason: 'method_changed', since: w.c.t });   // the deriver's exact shape (evidence.js:227)
  assert.strictEqual((await PW.seal(w.db, w.c, W2, e2 + 5 * H)).outcome, 'committed', 'premise: W2 committed');
  const b2 = w.db.getAt(`${SR.ROOT}/bundle/${PAYEE}/${W2}/${w.db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W2}/build_id`)}`);
  assert.deepStrictEqual([creditsIn(b2).length, b2.carried && b2.carried.H1 && b2.carried.H1.reason], [0, 'evidence_held'], '🔴 CARRIED-ORDER: carried, the credit NOT stated');
  await w.db.ref('ledger/evidence_open/H1').remove();   // the deriver's own clear
  const { b: b3 } = await sealNext(w, DL.nextWeek(W2));
  assert.deepStrictEqual(creditsIn(b3).map(([k]) => k), [idOf('dispute_credit', id)], '🔴 CARRIED-ORDER: the following seal states it');
});
test('ROW-REVIEW-SINCE: the row carries the stored review_since — a review open ⇒ opened_at; an SLA move ⇒ the move time (the review view orders by it); pending ok / decided ⇒ null', async () => {
  const w = await dworld({ cancels: ['H2'] }); admins(w.db);
  const h = await opened(w, 'H1');
  w.c.t += H; const c1 = await opened(w, 'H2');
  const view = async (v) => (await DC.getDisputesCore(w.deps(), get('admin', { view: v }))).body.rows;
  assert.deepStrictEqual((await view('review')).map((r) => [r.dispute_id, r.review_since]), [[c1, row(w, c1).opened_at]], '🔴 ROW-REVIEW-SINCE: (a) a review open ⇒ opened_at');
  assert.deepStrictEqual((await view('pending')).map((r) => [r.dispute_id, r.review_since]), [[h, null]], '🔴 ROW-REVIEW-SINCE: (c) pending ok ⇒ null');
  w.c.t = row(w, h).decide_by + 5 * MIN; const restore = tamper(w);
  assert.strictEqual((await DC.runDisputeWorker(w.wdeps())).sla_unverified, 1, 'premise: moved to review');
  const moved = w.c.t;
  assert.ok(moved !== row(w, h).opened_at, 'premise: the move time differs from opened_at');
  assert.deepStrictEqual((await view('review')).map((r) => [r.dispute_id, r.review_since]), [[c1, row(w, c1).opened_at], [h, moved]],
    '🔴 ROW-REVIEW-SINCE: (b) the move time, not opened_at; the review view orders by it (H1 opened first, listed second)');
  restore();   // the tamper breaks the WHOLE W1 bundle (H2's charge too); restored before deciding H2
  assert.strictEqual((await decide(w, 'admin', c1, 'lost', 'missing_item_confirmed')).status, 200);
  assert.deepStrictEqual((await view('resolved')).map((r) => [r.dispute_id, r.review_since]), [[c1, null]], '🔴 ROW-REVIEW-SINCE: (c) decided ⇒ null');
});
