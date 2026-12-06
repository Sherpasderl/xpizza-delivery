'use strict';
// PAYOUTS S7 (PLAN-payouts-s7-FINAL; Codex #652 APPROVED) — the owner's manual payout: payout-batch / payout-confirm (tools/payout-pay-core.js)
// over payouts/pay-core.js. Every input comes from a REAL writer through the shared payouts world (test/_payouts-world.js): the orders,
// deliveries, cash handoffs, evidence, nightly projection, the REAL seal (committed weeks + bundles + manifests), the payee map + record
// (S2's appenders) and the fiscal documents ISSUED by the REAL fiscal worker through an ACTIVE CAI (the S8c path, rendererV 'v1').
// Each cell names the 🔴 assertion its mutant must die at (tools/mutation-sweep.mutants.json, slice payouts-s7).
// Run: node --test payouts/pay.test.js
const test = require('node:test');
const assert = require('node:assert');
const PW = require('../test/_payouts-world');
const PC = require('./pay-core');
const CLI = require('../tools/payout-pay-core');
const OPS = require('../ledger/ops');
const DL = require('../driver-ledger/ledger-core');
const { idOf } = require('../ledger/projector');
const PJ = require('../ledger/projector');
const EV = require('../ledger/evidence');

const { PAYEE, OWNER, W, H, DAY, T0 } = PW;
const REF = 'bac 2026-001.234/9';          // a raw deposit reference (normalised: BAC20260012349)
const RAW_PARTS = ['bac 2026', '2026-001', 'BAC20260012349'];

// ── the world ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// issued(): W committed by the REAL seal, its factura ISSUED by the REAL worker (rendererV 'v1', an ACTIVE CAI by the owner's core)
async function issued(o = {}) {
  const w = await PW.world(o); PW.online(w.db);
  await PW.activateCai(w.db, w.c, 'factura', 'v001', PW.SAR()); await PW.activateCai(w.db, w.c, 'nc', 'v001', PW.SAR_NC());
  const r = await PW.job(w.db, w.c, { rendererV: 'v1' });
  assert.ok(r.issued.every((x) => x.outcome === 'issued'), 'premise: every document issued by the REAL worker');
  return w;
}
const state = (db) => db.getAt(`${PC.ROOT}/${PAYEE}/state`);
// a counting wrapper: every write path the command makes (set / update / transaction), so a dry run can be shown to write NOTHING
function counted(db) {
  const writes = [];
  const ref0 = db.ref.bind(db);
  db.ref = (p) => { const r = ref0(p); const wrap = (k) => { const f = r[k]; if (typeof f === 'function') r[k] = (...a) => { writes.push(`${k}:${p}`); return f.apply(r, a); }; };
    ['set', 'update', 'transaction', 'remove', 'push'].forEach(wrap); return r; };
  return writes;
}
// ONE CLI run ⇒ { code, out: [lines], err: [lines] }
let seq = 0;
async function run(db, c, cmd, argv, { ref = REF, line = null, owner = OWNER, holder = null, onLine = null, owners = [OWNER] } = {}) {
  const out = []; const err = [];
  const code = await CLI[cmd === 'batch' ? 'runBatchCli' : 'runConfirmCli']({
    argv: ['--project', 'xpizza-delivery', '--payee', PAYEE, ...argv],
    resolvePrincipalInfo: async () => ({ email: owner, source: 'user_token' }), owners,
    getDb: () => db, clock: () => c.t, holder: holder || `h${++seq}`,
    readSecret: async () => ref, readLine: async (q) => { if (onLine) await onLine(q); return line; },
    out: (s) => out.push(s), err: (s) => err.push(s) });
  return { code, out, err };
}
const planOf = (r) => { const l = r.out.find((s) => s.startsWith('plan ')); return l ? l.slice(5) : null; };
const amountOf = (db) => { const a = state(db).active; return (a.amount_cents / 100).toFixed(2); };

// ══ BATCH ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
test('BATCH-HAPPY: the dry run writes NOTHING and prints a plan; --apply --plan reserves exactly the issued week, frozen in batches/{id}', async () => {
  const { c, db, obligation } = await issued();
  const writes = counted(db);
  const dry = await run(db, c, 'batch', []);
  assert.deepStrictEqual([dry.code, writes, state(db)], [0, [], null], '🔴 BATCH-DRY: a dry run writes nothing and takes no lease');   // kills_with: s7-24, s7-46
  const H1 = planOf(dry); assert.ok(/^[0-9a-f]{64}$/.test(H1), 'the plan hash is printed');
  const ap = await run(db, c, 'batch', ['--apply', '--plan', H1]);
  assert.strictEqual(ap.code, 0, ap.err.join('|'));
  const s = state(db);
  assert.deepStrictEqual([s.active.state, s.active.weeks, s.active.amount_cents, s.active.cutoff_week, s.ver, s.lease], ['reserved', { [W]: obligation }, obligation, W, 1, undefined],
    '🔴 BATCH-HAPPY: one reserved batch of the issued week, the lease released');
  assert.deepStrictEqual(db.getAt(`${PC.ROOT}/${PAYEE}/batches/${s.active.batch_id}`).weeks, { [W]: obligation }, 'the frozen batch record');
});

test('PLAN-CHANGED: --apply with a hash that is not the recomputed plan ⇒ plan_changed, nothing written', async () => {
  const { c, db } = await issued();
  const ap = await run(db, c, 'batch', ['--apply', '--plan', 'f'.repeat(64)]);
  assert.deepStrictEqual([ap.code, ap.err.some((s) => s.includes('plan_changed')), state(db).active], [1, true, undefined], '🔴 PLAN-CHANGED');   // kills_with: s7-47
});

test('BLOCK-ALERTS: a PENDING factura (production RENDERER_V null) is never paid ⇒ nothing_to_pay doc_pending + the blocking-week alert on apply', async () => {
  const { c, db } = await PW.world();
  const dry = await run(db, c, 'batch', []);
  assert.ok(dry.out.some((s) => s.includes('nothing_to_pay') && s.includes('doc_pending')), '🔴 BLOCK-ALERTS: pending is not issued');   // kills_with: s7-17
  const ap = await run(db, c, 'batch', ['--apply', '--plan', planOf(dry)]);
  assert.strictEqual(ap.code, 0);
  assert.ok(db.getAt(`dispatcher_alerts/payout_batch_blocked_${PAYEE}_${W}`), 'the blocking week alerts (apply only)');
  assert.strictEqual(state(db) && state(db).active, undefined, 'no batch');
});

test('ONE-ACTIVE: a second batch is refused while one is reserved', async () => {
  const { c, db } = await issued();
  await run(db, c, 'batch', ['--apply', '--plan', planOf(await run(db, c, 'batch', []))]);
  const again = await run(db, c, 'batch', []);
  assert.ok(again.err.some((s) => s.includes('batch_active')), 'ONE-ACTIVE (command)');
});

test('LEASE overlap: a command holding the payee lease makes a second one refuse payout_busy; an expired lease is taken over', async () => {
  const { c, db } = await issued();
  const L = await PC.acquire(db, PAYEE, () => c.t, 'other');
  const r = await run(db, c, 'batch', ['--apply', '--plan', 'f'.repeat(64)]);
  assert.ok(r.err.some((s) => s.includes('payout_busy')), '🔴 LEASE overlap');   // kills_with: s7-01
  c.t += PC.LEASE_MS + 1;
  const dry = await run(db, c, 'batch', []);
  const ap = await run(db, c, 'batch', ['--apply', '--plan', planOf(dry)]);
  assert.strictEqual(ap.code, 0, 'an expired lease is taken over');
  assert.strictEqual(state(db).inc, 2, 'the takeover incremented the incarnation');
  assert.strictEqual((await L.release()).outcome, 'lease_lost', 'the stale holder can no longer release');
});

// ══ CONFIRM ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════
async function reserved(o = {}) {
  const w = await issued(o);
  const ap = await run(w.db, w.c, 'batch', ['--apply', '--plan', planOf(await run(w.db, w.c, 'batch', []))]);
  assert.strictEqual(ap.code, 0, 'premise: reserved');
  return w;
}
async function confirm(db, c, extra = [], o = {}) {
  const dry = await run(db, c, 'confirm', ['--amount', amountOf(db), ...extra], o);
  if (!planOf(dry)) return dry;
  return run(db, c, 'confirm', ['--amount', amountOf(db), ...extra, '--apply', '--plan', planOf(dry)], o);
}

test('CONFIRM-HAPPY: the claim, ONE disbursement op (Dr RP / Cr bank, frozen), the paid transaction, the week marks; the raw ref nowhere', async () => {
  const { c, db, obligation } = await reserved();
  const B = state(db).active.batch_id;
  const r = await confirm(db, c);
  assert.strictEqual(r.code, 0, r.err.join('|'));
  const s = state(db);
  const opId = idOf('disbursement', PC.refHashOf(PC.normRef(REF)));
  const op = db.getAt(`${OPS.NODE}/${opId}`);
  assert.deepStrictEqual([s.active, s.paid_through, s.totals, s.last_paid.batch_id, s.last_terminal.outcome],
    [undefined, W, { paid_obligations_cents: obligation, disbursed_cents: obligation }, B, 'paid'], '🔴 HAPPY: paid in ONE state transaction');
  assert.deepStrictEqual([op.family, op.lines, op.links], ['disbursement', [{ account: 'restaurant_payable', dr: obligation }, { account: 'bank', cr: obligation }], { batch_id: B }], 'the op');
  assert.deepStrictEqual(db.getAt(`${PC.ROOT}/${PAYEE}/weeks/${W}`).batch_id, B, 'the week mark');
  const all = JSON.stringify([db.getAt(PC.ROOT), db.getAt(OPS.NODE), db.getAt('dispatcher_alerts'), r.out, r.err]);
  for (const p of RAW_PARTS) assert.ok(!all.includes(p), `🔴 privacy: the raw ref (${p}) is never stored, logged or echoed`);   // kills_with: s7-23
});

test('SAME-REF-AFTER-PAID ⇒ success, no write; DIFFERENT-REF-AFTER-PAID ⇒ rejected, nothing changes', async () => {
  const { c, db } = await reserved();
  await confirm(db, c);
  const before = JSON.stringify(db.getAt(PC.ROOT));
  const amt = (state(db).totals.paid_obligations_cents / 100).toFixed(2);
  const same = await run(db, c, 'confirm', ['--amount', amt]);
  assert.deepStrictEqual([same.code, JSON.stringify(db.getAt(PC.ROOT))], [0, before], '🔴 SAME-REF-AFTER-PAID');   // kills_with: s7-08
  const diff = await run(db, c, 'confirm', ['--amount', amt], { ref: 'OTHER9999' });
  assert.deepStrictEqual([diff.code, JSON.stringify(db.getAt(PC.ROOT))], [1, before], '🔴 DIFFERENT-REF-AFTER-PAID');   // kills_with: s7-09
});

test('AMOUNT: the typed amount must equal the reserved batch amount', async () => {
  const { c, db } = await reserved();
  const r = await run(db, c, 'confirm', ['--amount', '1.00']);
  assert.ok(r.err.some((s) => s.includes('amount_mismatch')), '🔴 AMOUNT');
  assert.strictEqual(state(db).active.state, 'reserved');
});

test('CANCEL: reserved ⇒ cancelled (weeks open again); confirming ⇒ refused', async () => {
  const { c, db } = await reserved();
  const dry = await run(db, c, 'batch', ['--cancel']);
  const ap = await run(db, c, 'batch', ['--cancel', '--apply', '--plan', planOf(dry)]);
  assert.deepStrictEqual([ap.code, state(db).active, state(db).last_terminal.outcome], [0, undefined, 'cancelled'], '🔴 RESERVED-OK');
  // a REAL confirm whose op write is killed (the createOp transaction) stays CONFIRMING — then cancel must refuse
  let kill = false;
  const w2 = await reserved({ onTx: (p) => kill && p.startsWith('ledger/ops/') });
  kill = true;
  const cf = await confirm(w2.db, w2.c);
  kill = false;
  assert.deepStrictEqual([cf.code, state(w2.db).active.state], [1, 'confirming'], 'premise: the op write failed after the claim ⇒ confirming');
  const r = await run(w2.db, w2.c, 'batch', ['--cancel']);
  assert.ok(r.err.some((x) => x.includes('not_reserved')), '🔴 CONFIRMING-REFUSED');   // kills_with: s7-03
  assert.strictEqual(state(w2.db).active.state, 'confirming', 'nothing changed');
});

// ══ FENCES (§2.9) — each predicate isolated: the lease HELD, every other predicate passing ══════════════════════════════════
test('RESERVE-FENCE: under a held lease, the reserve transaction refuses an active batch and a moved paid_through; ver unchanged', async () => {
  const { c, db } = await reserved();
  const before = state(db);
  const L = await PC.acquire(db, PAYEE, () => c.t, 'fence');
  const r1 = await L.run(PC.reserveTx, { expectPaidThrough: null, active: { batch_id: 'x'.repeat(32), state: 'reserved', weeks: {}, amount_cents: 1 } });
  assert.deepStrictEqual([r1.outcome, state(db).active.batch_id, state(db).ver], ['batch_active', before.active.batch_id, before.ver], '🔴 ONE-ACTIVE (tx): the reserve transaction refuses a second batch');   // kills_with: s7-13
  await L.release();
  const w2 = await issued();
  const L2 = await PC.acquire(w2.db, PAYEE, () => w2.c.t, 'fence2');
  const r2 = await L2.run(PC.reserveTx, { expectPaidThrough: W, active: { batch_id: 'y'.repeat(32), state: 'reserved', weeks: {}, amount_cents: 1 } });
  assert.deepStrictEqual([r2.outcome, state(w2.db).active, state(w2.db).ver], ['paid_through_moved', undefined, 0], '🔴 isolation (reserve): paid_through moved');   // kills_with: s7-52
});

test('LEASE-FENCE: a stale holder (taken over after expiry) can run NO accounting transaction', async () => {
  const { c, db } = await reserved();
  const A = await PC.acquire(db, PAYEE, () => c.t, 'A');
  c.t += PC.LEASE_MS + 1;
  await PC.acquire(db, PAYEE, () => c.t, 'B');
  const v = state(db).ver;
  const r = await A.run(PC.cancelTx, { batchId: state(db).active.batch_id });
  assert.deepStrictEqual([r.outcome, state(db).active.state, state(db).ver], ['lease_lost', 'reserved', v], '🔴 STALE: an old incarnation writes nothing');   // kills_with: s7-33
});

// ══ LEASE (§2.2) ═════════════════════════════════════════════════════════════════════════════════════════════════════════════
const S_PATH = `${PC.ROOT}/${PAYEE}/state`;
// pause(n, fn): on the n-th transaction on the payee's state node (counted from arming), run fn (a successor) ONCE, then continue
function pauser() {
  const p = { n: 0, at: 0, fn: null, busy: false };
  p.hook = async (path, db, c) => {
    if (path !== S_PATH || !p.fn || p.busy) return;
    if (++p.n === p.at) { p.busy = true; const fn = p.fn; p.fn = null; await fn(db, c); p.busy = false; }
  };
  p.arm = (at, fn) => { p.n = 0; p.at = at; p.fn = fn; };
  return p;
}

test('LEASE: LEASE-EXPIRED-NO-TAKEOVER — an expired lease nobody took over still writes correctly', async () => {
  const { c, db } = await reserved();
  const L = await PC.acquire(db, PAYEE, () => c.t, 'slow');
  c.t += PC.LEASE_MS + 60000;
  const r = await L.run(PC.cancelTx, { batchId: state(db).active.batch_id });
  assert.deepStrictEqual([r.outcome, state(db).active, state(db).last_terminal.outcome], ['ok', undefined, 'cancelled'], 'LEASE-EXPIRED-NO-TAKEOVER');
});

test('LEASE: STALE-REFRESH / STALE-REFRESH-HOLDER / STALE-RELEASE — the lease stays byte-equal', async () => {
  const { c, db } = await issued();
  const A = await PC.acquire(db, PAYEE, () => c.t, 'same');
  c.t += PC.LEASE_MS + 1;
  const B = await PC.acquire(db, PAYEE, () => c.t, 'same');          // the takeover re-issued the SAME holder id
  const lease0 = JSON.stringify(state(db).lease);
  await assert.rejects(A.refresh(), (e) => e.refusal === 'lease_lost', 'STALE-REFRESH: an old incarnation');
  const forged = PC.lease(db, PAYEE, () => c.t, 'other'); forged.me.inc = B.me.inc;   // the matching incarnation, a different holder
  await assert.rejects(forged.refresh(), (e) => e.refusal === 'lease_lost', '🔴 STALE-REFRESH-HOLDER: a different holder never refreshes');
  assert.strictEqual(JSON.stringify(state(db).lease), lease0, '🔴 STALE-REFRESH-HOLDER: the lease byte-equal');   // kills_with: s7-37
  assert.strictEqual((await A.release()).outcome, 'lease_lost', 'STALE-RELEASE');
  assert.strictEqual(JSON.stringify(state(db).lease), lease0, 'STALE-RELEASE: a no-op');
});

test('PLAN-UNCHANGED-APPLIES: nothing moves ⇒ the hash matches ⇒ apply succeeds; ver is unchanged by acquire, refresh and release', async () => {
  const { c, db } = await issued();
  const dry = await run(db, c, 'batch', []);
  const L = await PC.acquire(db, PAYEE, () => c.t, 'v');
  const v0 = state(db).ver; await L.refresh(); const v1 = state(db).ver; await L.release(); const v2 = state(db).ver;
  assert.deepStrictEqual([v0, v1, v2], [0, 0, 0], '🔴 PLAN-UNCHANGED-APPLIES: lease ops preserve ver');   // kills_with: s7-55
  assert.strictEqual((await run(db, c, 'batch', ['--apply', '--plan', planOf(dry)])).code, 0, 'the unchanged plan applies');
});

// ══ STALE WRITES (§3.2): pass the last check, pause BEFORE the state transaction, a successor takes over (same holder id) and
// progresses; the stale command resumes ⇒ its transaction aborts, nothing written ═══════════════════════════════════════════════
const snapshot = (db) => JSON.stringify({ s: state(db), w: db.getAt(`${PC.ROOT}/${PAYEE}/weeks`) || null });

test('STALE cancel: a successor confirms and pays meanwhile ⇒ the stale cancel writes nothing; no week reopened', async () => {
  const P = pauser();
  const w = await reserved({ atTx: (p, db, c) => P.hook(p, db, c) });
  const { db, c } = w;
  const dry = await run(db, c, 'batch', ['--cancel'], { holder: 'H' });
  // cancel apply: acquire (1) → cancelTx (2): pause at 2
  P.arm(2, async () => { c.t += PC.LEASE_MS + 1; const r = await confirm(db, c, [], { holder: 'H' }); assert.strictEqual(r.code, 0, 'premise: the successor paid'); });
  const stale = await run(db, c, 'batch', ['--cancel', '--apply', '--plan', planOf(dry)], { holder: 'H' });
  const s = state(db);
  assert.deepStrictEqual([stale.code, s.active, s.last_terminal.outcome, s.paid_through], [1, undefined, 'paid', W], '🔴 STALE cancel: the successor\'s paid state intact');   // kills_with: s7-34
});

test('STALE paid: a successor pays meanwhile ⇒ the stale paid transaction writes nothing; totals counted once', async () => {
  const P = pauser();
  const w = await reserved({ atTx: (p, db, c) => P.hook(p, db, c) });
  const { db, c, obligation } = w;
  const dry = await run(db, c, 'confirm', ['--amount', amountOf(db)], { holder: 'H' });
  // confirm apply from reserved: acquire (1) → refresh (2) → claimTx (3) → refresh (4) → paidTx (5): pause at 5
  P.arm(5, async () => { c.t += PC.LEASE_MS + 1; const r = await run(db, c, 'confirm', ['--amount', amountOf(db)], { holder: 'H' });
    const r2 = await run(db, c, 'confirm', ['--amount', amountOf(db), '--apply', '--plan', planOf(r)], { holder: 'H' }); assert.strictEqual(r2.code, 0, 'premise: the successor paid'); });
  const stale = await run(db, c, 'confirm', ['--amount', amountOf(db), '--apply', '--plan', planOf(dry)], { holder: 'H' });
  const s = state(db);
  assert.deepStrictEqual([stale.code, s.totals, s.ver], [1, { paid_obligations_cents: obligation, disbursed_cents: obligation }, 3], '🔴 STALE paid: counted once');   // kills_with: s7-33
});

// the INCARNATION-ONLY phase: the successor took over with the SAME holder id and merely HOLDS the lease (no progress), so the
// batch, state and claim predicates all pass and only `lease.inc` stops the stale write
test('STALE cancel (inc only): the successor holds the lease, same holder id ⇒ the stale cancel aborts, batch still reserved', async () => {
  const P = pauser();
  const w = await reserved({ atTx: (p, db, c) => P.hook(p, db, c) });
  const { db, c } = w;
  const dry = await run(db, c, 'batch', ['--cancel'], { holder: 'H' });
  P.arm(2, async () => { c.t += PC.LEASE_MS + 1; await PC.acquire(db, PAYEE, () => c.t, 'H'); });
  const stale = await run(db, c, 'batch', ['--cancel', '--apply', '--plan', planOf(dry)], { holder: 'H' });
  assert.deepStrictEqual([stale.code, state(db).active && state(db).active.state, state(db).inc], [1, 'reserved', 3], '🔴 STALE cancel: an old incarnation cancels nothing');   // kills_with: s7-34
});

test('STALE paid (inc only): the successor holds the lease, same holder id ⇒ the stale paid aborts, nothing counted', async () => {
  const P = pauser();
  const w = await reserved({ atTx: (p, db, c) => P.hook(p, db, c) });
  const { db, c } = w;
  const dry = await run(db, c, 'confirm', ['--amount', amountOf(db)], { holder: 'H' });
  P.arm(5, async () => { c.t += PC.LEASE_MS + 1; await PC.acquire(db, PAYEE, () => c.t, 'H'); });
  const stale = await run(db, c, 'confirm', ['--amount', amountOf(db), '--apply', '--plan', planOf(dry)], { holder: 'H' });
  const s = state(db);
  assert.deepStrictEqual([stale.code, s.active ? s.active.state : null, s.totals, s.paid_through], [1, 'confirming', { paid_obligations_cents: 0, disbursed_cents: 0 }, undefined], '🔴 STALE paid: an old incarnation pays nothing');   // kills_with: s7-33
});

// ══ PREDICATE ISOLATION (§2.9): ONE predicate wrong, every other passing, the lease HELD; state byte-equal after ════════════
// confirming(): a REAL confirm whose op write is killed after the claim ⇒ the batch stays confirming with a REAL claim
async function confirming() {
  let kill = false;
  const w = await reserved({ onTx: (p) => kill && p.startsWith(`${OPS.NODE}/`) });
  kill = true; const r = await confirm(w.db, w.c); kill = false;
  assert.deepStrictEqual([r.code, state(w.db).active.state], [1, 'confirming'], 'premise: confirming');
  return w;
}
const ISO = [
  // [cell, world, transaction, args from the active batch (a = state.active), expected outcome, marker]
  ['batch_id/claim', 'reserved', 'claimTx', (a) => ({ batchId: 'z'.repeat(32), claim: { claim_id: 'k', ref_hash: 'r', op_id: 'o' } }), 'batch_moved', 'isolation (active.batch_id) claim'],
  ['batch_id/cancel', 'reserved', 'cancelTx', (a) => ({ batchId: 'z'.repeat(32) }), 'batch_moved', 'isolation (active.batch_id) cancel'],
  ['batch_id/paid', 'confirming', 'paidTx', (a) => ({ batchId: 'z'.repeat(32), claimId: a.claim.claim_id, lastWeek: W, amount: a.amount_cents, lastPaid: {} }), 'batch_moved', 'isolation (active.batch_id) paid'],
  ['batch_id/resolve', 'confirming', 'resolveTx', (a) => ({ batchId: 'z'.repeat(32), opId: a.claim.op_id }), 'batch_moved', 'isolation (active.batch_id) resolve'],
  ['state/claim', 'confirming', 'claimTx', (a) => ({ batchId: a.batch_id, claim: { claim_id: 'k', ref_hash: 'r', op_id: 'o' } }), 'state_moved', 'isolation (active.state) claim'],
  ['state/cancel', 'confirming', 'cancelTx', (a) => ({ batchId: a.batch_id }), 'state_moved', 'isolation (active.state) cancel'],
  ['state/cancel-held', 'held', 'cancelTx', (a) => ({ batchId: a.batch_id }), 'state_moved', 'isolation (active.state) cancel-held'],   // kills_with: s7-04 (the transaction site)
  ['state/paid', 'reserved', 'paidTx', (a) => ({ batchId: a.batch_id, claimId: 'k', lastWeek: W, amount: a.amount_cents, lastPaid: {} }), 'state_moved', 'isolation (active.state) paid'],
  ['state/resolve', 'reserved', 'resolveTx', (a) => ({ batchId: a.batch_id, opId: 'o' }), 'state_moved', 'isolation (active.state) resolve'],
  ['claim_id/paid', 'confirming', 'paidTx', (a) => ({ batchId: a.batch_id, claimId: 'f'.repeat(32), lastWeek: W, amount: a.amount_cents, lastPaid: {} }), 'claim_moved', 'isolation (active.claim.claim_id) paid'],
  ['claim_id/resolve', 'confirming', 'resolveTx', (a) => ({ batchId: a.batch_id, opId: 'not-the-claimed-op' }), 'claim_moved', 'isolation (active.claim.op_id) resolve'],
];
for (const [name, kind, txName, argsOf, want, marker] of ISO) {
  test(`ISOLATION ${name}: ⇒ ${want}, nothing written`, async () => {
    const { c, db } = kind === 'reserved' ? await reserved() : kind === 'held' ? await held() : await confirming();
    const L = await PC.acquire(db, PAYEE, () => c.t, 'iso');
    const before = JSON.stringify(state(db));
    const r = await L.run(PC[txName], argsOf(state(db).active));
    assert.deepStrictEqual([r.outcome, JSON.stringify(state(db))], [want, before], `🔴 ${marker}`);
  });
}
// the HOLDER predicate: the SAME incarnation, a DIFFERENT holder ⇒ every accounting transaction refuses
test('ISOLATION lease.holder: the same incarnation with a different holder ⇒ lease_lost for each accounting transaction', async () => {
  const { c, db } = await confirming();
  const L = await PC.acquire(db, PAYEE, () => c.t, 'iso');
  const a = state(db).active;
  const forged = PC.lease(db, PAYEE, () => c.t, 'intruder'); forged.me.inc = L.me.inc;
  const before = JSON.stringify(state(db));
  const outs = [];
  for (const [tx, args] of [['paidTx', { batchId: a.batch_id, claimId: a.claim.claim_id, lastWeek: W, amount: a.amount_cents, lastPaid: {} }],
    ['resolveTx', { batchId: a.batch_id, opId: a.claim.op_id }], ['holdTx', { batchId: a.batch_id, code: 'x', at: c.t }]]) outs.push((await forged.run(PC[tx], args)).outcome);
  assert.deepStrictEqual([outs, JSON.stringify(state(db))], [['lease_lost', 'lease_lost', 'lease_lost'], before], '🔴 isolation (lease.holder)');   // kills_with: s7-49
});

// ══ PLAN HASH (§2.3) ══════════════════════════════════════════════════════════════════════════════════════════════════════════
test('PLAN-REPLAY-RESERVE-CANCEL: H → reserve → cancel → apply with H again ⇒ plan_changed, nothing reserved', async () => {
  const { c, db } = await issued();
  const H1 = planOf(await run(db, c, 'batch', []));
  assert.strictEqual((await run(db, c, 'batch', ['--apply', '--plan', H1])).code, 0);
  const C = planOf(await run(db, c, 'batch', ['--cancel']));
  assert.strictEqual((await run(db, c, 'batch', ['--cancel', '--apply', '--plan', C])).code, 0);
  const replay = await run(db, c, 'batch', ['--apply', '--plan', H1]);
  assert.deepStrictEqual([replay.code, replay.err.some((s) => s.includes('plan_changed')), state(db).active], [1, true, undefined], '🔴 PLAN-REPLAY-RESERVE-CANCEL');   // kills_with: s7-53
});

test('PLAN-REPLACEMENT-BATCH: a cancel plan for batch B1, B1 replaced by B2 meanwhile ⇒ the old cancel hash is refused, B2 stays', async () => {
  const { c, db } = await reserved();
  const C1 = planOf(await run(db, c, 'batch', ['--cancel']));
  assert.strictEqual((await run(db, c, 'batch', ['--cancel', '--apply', '--plan', C1])).code, 0);
  assert.strictEqual((await run(db, c, 'batch', ['--apply', '--plan', planOf(await run(db, c, 'batch', []))])).code, 0);
  const B2 = state(db).active.batch_id;
  const stale = await run(db, c, 'batch', ['--cancel', '--apply', '--plan', C1]);
  assert.deepStrictEqual([stale.code, state(db).active.batch_id, state(db).active.state], [1, B2, 'reserved'], '🔴 PLAN-REPLACEMENT-BATCH');
});

test('PLAN-CONFIRM-OPTIONS: H for one ref, applied with another ⇒ plan_changed; H without --original-account, applied with it ⇒ refused', async () => {
  const { c, db } = await reserved();
  const H = planOf(await run(db, c, 'confirm', ['--amount', amountOf(db)]));
  const other = await run(db, c, 'confirm', ['--amount', amountOf(db), '--apply', '--plan', H], { ref: 'OTHERREF99' });
  const flag = await run(db, c, 'confirm', ['--amount', amountOf(db), '--original-account', '--apply', '--plan', H]);
  assert.deepStrictEqual([other.code, other.err.some((s) => s.includes('plan_changed')), flag.code, state(db).active.state, state(db).active.claim],
    [1, true, 1, 'reserved', undefined], '🔴 PLAN-CONFIRM-OPTIONS: nothing claimed');
});

// ══ BATCH (§2.5) ══════════════════════════════════════════════════════════════════════════════════════════════════════════════
// chain(o): W (two cash orders, committed by the world) + W1 (C1 cancelled ⇒ a negative week) + W2 (D1, a new order) + W3 (D1 cancelled
// ⇒ negative), each committed by the REAL seal. `issueThrough` = the last week whose documents the REAL fiscal worker issues; every later
// week's documents stay PENDING (they are queued but no job runs after them).
async function chain({ issueThrough = 'W3', w1Cancels = ['C1'], refundIn = null, noBac = false, w3CancelD1 = true, upto = 'W3', ...o } = {}) {
  const seedBac = (db, wk) => (noBac ? null : PW.bacSeed(db, `bac_${wk}`, [wk], DL.weekBounds(wk).end + H));
  const w = await PW.world({ ...o, setup: refundIn ? async (db, c) => { await PW.hostedPaid(db, c, 'H1', T0 + 2 * H); await seedBac(db, W); } : o.setup });
  const { c, db } = w; PW.online(db);
  await PW.activateCai(db, c, 'factura', 'v001', PW.SAR()); await PW.activateCai(db, c, 'nc', 'v001', PW.SAR_NC());
  const W1 = DL.nextWeek(W); const W2 = DL.nextWeek(W1); const W3 = DL.nextWeek(W2); const WK = { W1, W2, W3 };
  const order = ['W', 'W1', 'W2', 'W3']; let upToIssue = order.indexOf(issueThrough);
  const sealWeek = async (wk) => { const e = DL.weekBounds(wk).end; await PW.nightly(db, c, e); const r = await PW.seal(db, c, wk, e + 5 * H); assert.strictEqual(r.outcome, 'committed', `premise: ${wk} (${JSON.stringify(r)})`); };
  const issue = async (i) => { if (i <= upToIssue) assert.ok((await PW.job(db, c, { rendererV: 'v1' })).issued.every((x) => x.outcome === 'issued'), 'premise: issued'); };
  const refund = async (wk) => { if (refundIn === wk) { await PW.refundCard(db, c, 'H1', DL.weekBounds(WK[wk]).start + DAY + H); await seedBac(db, WK[wk]); } };
  const steps = {
    W1: async () => { for (const id of w1Cancels) await PW.cancel(db, c, id, W1); await refund('W1'); await sealWeek(W1); await issue(1); },
    W2: async () => { await PW.cashOrder(db, c, 'D1', { at: DL.weekBounds(W2).start + DAY }); await refund('W2'); await sealWeek(W2); await issue(2); },
    W3: async () => { if (w3CancelD1) await PW.cancel(db, c, 'D1', W3); await refund('W3'); await sealWeek(W3); await issue(3); },
  };
  await issue(0);
  let built = 0;
  const next = async () => { built += 1; await steps[order[built]](); };
  while (order[built] !== upto) await next();
  // build the remaining weeks later (issueThrough applies to them too, unless widened)
  const rest = async ({ issue: widen = null } = {}) => { if (widen) upToIssue = order.indexOf(widen); while (built < 3) await next(); };
  const issueNow = async () => assert.ok((await PW.job(db, c, { rendererV: 'v1' })).issued.every((x) => x.outcome === 'issued'), 'premise: issued');
  return { ...w, W1, W2, W3, rest, issueNow };
}
const obligationOf = async (db, wk) => { const rows = await PC.chainAfter(db, PAYEE, DL.prevWeek(wk), wk); const v = await PC.verifiedWeek(db, PAYEE, wk, rows[rows.length - 1].entry); return v.obligation; };

test('OLDEST-FIRST + CUTOFF-RECORDED: every issued week, oldest first, at its own obligation; the cutoff = the chain head at preparation', async () => {
  const { c, db, W1, W2, W3 } = await chain();
  const obs = {}; for (const wk of [W, W1, W2, W3]) obs[wk] = await obligationOf(db, wk);
  assert.ok(Object.values(obs).every((x) => x > 0), 'premise: four positive committed weeks');
  const sum = Object.values(obs).reduce((s, x) => s + x, 0);
  assert.strictEqual((await run(db, c, 'batch', ['--apply', '--plan', planOf(await run(db, c, 'batch', []))])).code, 0);
  const a = state(db).active;
  assert.deepStrictEqual([Object.keys(a.weeks), a.weeks, a.amount_cents, a.cutoff_week], [[W, W1, W2, W3], obs, sum, W3], '🔴 OLDEST-FIRST / CUTOFF-RECORDED');
});
// ── NEGATIVE WEEKS (advisor ruling 12-05, Option A): a card order H1 (REAL hosted webhook) refunded through the REAL voidOrRefund in a later
// week = that week's negative obligation. Card weeks commit only with BAC coverage ⇒ the ONE round-tripped seed (PW.bacSeed; test debt,
// payouts/s7-boundary.guard.test.js). Everything else is a real writer.
test('BAC-SEED-ONLY-UNLOCK: with NO bac_imports seed, the same card-refund week stays not_ready: bac_coverage', async () => {
  // the SAME card week (H1 paid by the REAL webhook in W): unseeded ⇒ not ready; then seeded ⇒ the REAL seal commits it
  const w = await PW.world({ tolerant: true, setup: (db, c) => PW.hostedPaid(db, c, 'H1', T0 + 2 * H) });
  assert.deepStrictEqual([w.sealed.outcome, w.sealed.reason], ['not_ready', 'bac_coverage'], '🔴 BAC-SEED-ONLY-UNLOCK: no coverage ⇒ not ready');
  await PW.bacSeed(w.db, 'bac_W', [W], DL.weekBounds(W).end + H);
  assert.strictEqual((await PW.seal(w.db, w.c, W, DL.weekBounds(W).end + 6 * H)).outcome, 'committed', '🔴 BAC-SEED-ONLY-UNLOCK: the seed alone unlocks it');
});

test('NEG-AFTER-GAP-HOLDS: W, W1 issued; W2 pending; W3 negative ⇒ blocked negative_left_out, nothing reserved, alert on apply', async () => {
  const { c, db, W3 } = await chain({ refundIn: 'W3', issueThrough: 'W1' });
  assert.ok((await obligationOf(db, W3)) < 0, 'premise: W3 is negative');
  const dry = await run(db, c, 'batch', []);
  assert.ok(dry.out.some((x) => x.includes('blocked negative_left_out') && x.includes(W3)), '🔴 NEG-AFTER-GAP-HOLDS');   // kills_with: s7-11, s7-40
  const ap = await run(db, c, 'batch', ['--apply', '--plan', planOf(dry)]);
  assert.deepStrictEqual([ap.code, state(db) && state(db).active, !!db.getAt(`dispatcher_alerts/payout_batch_blocked_${PAYEE}_${W3}`)], [1, undefined, true], 'held + alerted');
});

test('NEW-NEGATIVE-AFTER-PREP: W3 (negative) commits AFTER the preparation read ⇒ the batch keeps its cutoff W2 and is paid; the next batch nets W3', async () => {
  let armed = false; let w;
  w = await chain({ refundIn: 'W3', upto: 'W2', atTx: async (p) => {
    if (!armed || !p.startsWith(`${PC.ROOT}/${PAYEE}/batches/`)) return;
    armed = false; await w.rest({ issue: 'W3' });   // W3 commits (negative) between the preparation read and the reserve
  } });
  const { c, db, W1, W2, W3 } = w;
  const dry = await run(db, c, 'batch', []);
  armed = true;
  const ap = await run(db, c, 'batch', ['--apply', '--plan', planOf(dry)]);
  assert.ok((await obligationOf(db, W3)) < 0, 'premise: W3 committed, negative');
  const a = state(db).active;
  assert.deepStrictEqual([ap.code, a && Object.keys(a.weeks), a && a.cutoff_week], [0, [W, W1, W2], W2], '🔴 NEW-NEGATIVE-AFTER-PREP: the cutoff of the preparation read');   // kills_with: s7-39
  assert.strictEqual((await confirm(db, c)).code, 0, 'paid');
  assert.ok((await run(db, c, 'batch', [])).out.some((x) => x.includes('nothing_to_pay')), 'the next batch nets W3 (nothing to pay, carried)');
});

test('EXACT-ZERO / NONPOSITIVE: a net of exactly zero, or below, makes no batch', async () => {
  // W, W1 paid first; then W2 = +D1 and W3 = the H1 refund only ⇒ the next batch nets to exactly 0
  const z = await chain({ refundIn: 'W3', w3CancelD1: false, issueThrough: 'W1', upto: 'W1' });
  assert.strictEqual((await run(z.db, z.c, 'batch', ['--apply', '--plan', planOf(await run(z.db, z.c, 'batch', []))])).code, 0);
  assert.strictEqual((await confirm(z.db, z.c)).code, 0, 'premise: W, W1 paid');
  await z.rest({ issue: 'W3' });
  assert.strictEqual((await obligationOf(z.db, z.W2)) + (await obligationOf(z.db, z.W3)), 0, 'premise: W2 + W3 = 0');
  const dry = await run(z.db, z.c, 'batch', []);
  assert.ok(dry.out.some((x) => x.includes('nothing_to_pay nonpositive')), '🔴 EXACT-ZERO');   // kills_with: s7-12
  assert.strictEqual(state(z.db).active, undefined, 'nothing reserved');
  // NONPOSITIVE: W3 alone (the refund, after W2 is paid) is negative ⇒ nothing to pay
  const n = await chain({ refundIn: 'W3', w3CancelD1: false, issueThrough: 'W2', upto: 'W2' });
  assert.strictEqual((await run(n.db, n.c, 'batch', ['--apply', '--plan', planOf(await run(n.db, n.c, 'batch', []))])).code, 0);
  assert.strictEqual((await confirm(n.db, n.c)).code, 0, 'premise: W..W2 paid');
  await n.rest({ issue: 'W3' });
  assert.ok((await run(n.db, n.c, 'batch', [])).out.some((x) => x.includes('nothing_to_pay nonpositive')), '🔴 NONPOSITIVE');
});

test('ONE-ACTIVE: a second batch is refused while the first is reserved, confirming or held', async () => {
  const states = [];
  const r1 = await reserved(); states.push([(await run(r1.db, r1.c, 'batch', [])).err.some((s) => s.includes('batch_active (reserved)'))]);
  const r2 = await confirming(); states.push([(await run(r2.db, r2.c, 'batch', [])).err.some((s) => s.includes('batch_active (confirming)'))]);
  const r3 = await confirming();
  const held = await run(r3.db, r3.c, 'confirm', ['--amount', amountOf(r3.db), '--apply', '--plan', planOf(await run(r3.db, r3.c, 'confirm', ['--amount', amountOf(r3.db)], { ref: 'OTHERREF99' }))], { ref: 'OTHERREF99' });
  assert.deepStrictEqual([held.code, state(r3.db).active.state], [1, 'held'], 'premise: a different ref while confirming ⇒ held');
  states.push([(await run(r3.db, r3.c, 'batch', [])).err.some((s) => s.includes('batch_active (held)'))]);
  assert.deepStrictEqual(states, [[true], [true], [true]], '🔴 ONE-ACTIVE');
});

// the chain query's RESULT rows, measured: every once('value') on the payee's chain node records the keys it returned
function chainRows(db) {
  const rows = []; const CH = PC.CHAIN(PAYEE); const ref0 = db.ref.bind(db);
  db.ref = (p) => { const r = ref0(p); if (p !== CH) return r;
    const wrapQ = (q) => new Proxy(q, { get: (t, k) => {
      const v = t[k]; if (typeof v !== 'function') return v;
      if (k === 'once') return async (...a) => { const snap = await v.apply(t, a); rows.push(Object.keys(snap.val() || {})); return snap; };
      return (...a) => wrapQ(v.apply(t, a)); } });
    return wrapQ(r); };
  return rows;
}

test('BACKLOG-13: 13 unpaid committed weeks ⇒ blocked backlog + alert; the chain query returns ≤ 13 rows (measured)', async () => {
  const w = await issued(); const { c, db } = w;
  let wk = W;
  for (let i = 0; i < 13; i++) { wk = DL.nextWeek(wk); const e = DL.weekBounds(wk).end; await PW.nightly(db, c, e);
    assert.strictEqual((await PW.seal(db, c, wk, e + 5 * H)).outcome, 'committed', `premise: ${wk} committed`); }
  const rows = chainRows(db);
  const dry = await run(db, c, 'batch', []);
  assert.ok(dry.out.some((s) => s.includes('blocked backlog')), 'BACKLOG-13: blocked');
  assert.ok(rows.length > 0 && rows.every((r) => r.length <= 13), `🔴 BACKLOG-13: ≤ 13 rows per chain read (${rows.map((r) => r.length)})`);   // kills_with: s7-41
  const ap = await run(db, c, 'batch', ['--apply', '--plan', planOf(dry)]);
  assert.deepStrictEqual([ap.code, !!db.getAt(`dispatcher_alerts/payout_backlog_${PAYEE}`), state(db).active], [1, true, undefined], 'alerted, nothing reserved');
});

test('BOUNDED-READ: after W is paid, the next batch reads the chain only AFTER paid_through (measured)', async () => {
  const { c, db, W1, W2, W3 } = await chain({ issueThrough: 'W' });
  // pay W alone: W1.. are pending, so the batch is W only
  assert.strictEqual((await run(db, c, 'batch', ['--apply', '--plan', planOf(await run(db, c, 'batch', []))])).code, 0);
  assert.deepStrictEqual(Object.keys(state(db).active.weeks), [W], 'premise: W alone');
  assert.strictEqual((await confirm(db, c)).code, 0, 'premise: W paid');
  const rows = chainRows(db);
  await run(db, c, 'batch', []);
  assert.ok(rows.length > 0 && rows.every((r) => !r.includes(W) && r.every((k) => k > W)), `🔴 BOUNDED-READ: no chain row at or before paid_through (${JSON.stringify(rows)})`);   // kills_with: s7-18
});

// advisor 12-05 (go-live): live_from = the CURRENT (go-live) week ⇒ the FIRST batch reads ≤ 1 week and carries no backlog — a cash order
// delivered and handed off BEFORE go-live (the restaurant was already trading), whose evidence ops the deriver records only AFTER the cutover
// (go-live day catch-up, so the seal DOES discover it), never reaches the first batch. GO-LIVE CHECKLIST: live_from is the go-live week,
// never backdated.
test('GO-LIVE-FIRST-BATCH: live_from = the current week ⇒ the first batch reads only that week, no backlog; a pre-go-live order is never paid', async () => {
  const pre = async (db, c) => {   // precedent: seal-run.test SEAL-PRE-LIVE (the same REAL writers, the same order of events)
    const at = DL.weekBounds(W).start - 2 * DAY;
    PW.placed(db, 'P0', { at }); await PW.stamp(db, 'P0', at); await PW.delivered(db, 'P0', at + H); c.t = at + 2 * H;
    await PW.callables(db, c).recordCashHandoff({ ...PW.asCentral, data: { driver_uid: PW.DRIVER, order_ids: ['P0'], received_cents: PJ.foodParts(db.getAt('ledger_alloc/P0')).total, handoff_id: 'ho_P0_000001' } });
    c.t = T0; await EV.runDeriver({ db, clock: () => c.t }); await PW.project(db, c, 'P0');
  };
  const base = await issued(); const w = await issued({ setup: pre });
  const P0ops = Object.values(w.db.getAt(OPS.NODE) || {}).filter((o) => o.order_id === 'P0');
  assert.ok(P0ops.some((o) => o.recognized_at < DL.weekBounds(W).start) && P0ops.every((o) => o.recorded_at >= DL.weekBounds(W).start),
    'premise: P0 recognized BEFORE live_from, its ops recorded AFTER it (so the seal discovers them)');
  const rows = chainRows(w.db);
  const dry = await run(w.db, w.c, 'batch', []);
  const ap = await run(w.db, w.c, 'batch', ['--apply', '--plan', planOf(dry)]);
  assert.strictEqual((await run(base.db, base.c, 'batch', ['--apply', '--plan', planOf(await run(base.db, base.c, 'batch', []))])).code, 0, 'premise: the twin reserves');
  const got = { rows, backlog: dry.out.some((s) => s.includes('backlog')), code: ap.code, weeks: Object.keys(state(w.db).active.weeks), amount: state(w.db).active.amount_cents };
  assert.deepStrictEqual(got, { rows: rows.map(() => [W]), backlog: false, code: 0, weeks: [W], amount: state(base.db).active.amount_cents },
    `🔴 GO-LIVE-FIRST-BATCH: one week read, no backlog, the pre-go-live order not paid (${JSON.stringify(got)})`);   // kills_with: s7-golive
  assert.ok(rows.length > 0, 'premise: the chain was read');
});

// ══ FISCAL GATE (§2.4): fail closed ═══════════════════════════════════════════════════════════════════════════════════════════
const SC = require('../ledger/seal-core');
const SR = require('../ledger/seal-run');
const REC = require('../ledger/payee-record');
const bundlePath = (db, wk) => `${SR.ROOT}/bundle/${PAYEE}/${wk}/${db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${wk}/build_id`)}`;
// a whole-chain rewrite (precedent pagos-reads WORKER-ORIGINAL): the manifest edited, the root digest recomputed and the chain re-pointed,
// so the bundle still VERIFIES and only S7's gate can refuse it
function forge(db, wk, edit) {
  const bp = bundlePath(db, wk); const b = db.getAt(bp);
  edit(b); b.digest = SC.rootDigestOf(b); db.setAt(bp, b); db.setAt(`${SR.ROOT}/payees/${PAYEE}/chain/${wk}/digest`, b.digest);
}
const dryLine = async (db, c) => (await run(db, c, 'batch', [])).out.join('\n');
const GATE = [
  ['UNKNOWN-VERSION', (b) => { b.manifest.v = 99; }, 'doc_manifest_invalid', null],
  ['INCOMPLETE', (b) => { b.manifest.complete = false; }, 'doc_manifest_invalid', null],
  ['MALFORMED-FACTURA', (b) => { b.manifest.factura = 'x'; }, 'doc_manifest_invalid', 's7-14'],
  ['MALFORMED-NCS', (b) => { b.manifest.ncs = { a: 'x' }; }, 'doc_manifest_invalid', 's7-15'],
  ['EXTRA-KEY', (b) => { b.manifest.extra = 1; }, 'doc_manifest_invalid', null],
  ['MANIFEST-NOT-OBJECT', (b) => { b.manifest = 'x'; }, 'doc_manifest_invalid', null],
];
for (const [name, edit, code, kill] of GATE) {
  test(`GATE ${name}: a verified bundle with that manifest ⇒ nothing paid, ${code}`, async () => {
    const { c, db } = await issued();
    forge(db, W, edit);
    const out = await dryLine(db, c);
    assert.ok(out.includes(`nothing_to_pay ${code}`) || out.includes(`blocked ${code}`), `🔴 GATE ${name} (${out})`);   // kills_with: ${kill}
  });
}

test('GATE PRE-S8B: a week sealed before S8b (no manifest at all) ⇒ doc_manifest_absent, never «no documents»', async () => {
  const w = await PW.world({ s8b: false }); const { c, db } = w;
  assert.strictEqual(db.getAt(bundlePath(db, W)).manifest ?? null, null, 'premise: the REAL pre-S8b seal wrote no manifest');
  assert.ok((await dryLine(db, c)).includes('doc_manifest_absent'), '🔴 GATE PRE-S8B');   // kills_with: s7-16
});

test('GATE PERSISTED-EMPTY: a committed week with NO documents ({ v, complete: true }) is payable alongside', async () => {
  const { c, db } = await issued();
  const W1 = DL.nextWeek(W); const e = DL.weekBounds(W1).end; await PW.nightly(db, c, e);
  assert.strictEqual((await PW.seal(db, c, W1, e + 5 * H)).outcome, 'committed');
  assert.deepStrictEqual(db.getAt(bundlePath(db, W1)).manifest, { v: SC.MANIFEST_V, complete: true }, 'premise: the persisted empty');
  assert.strictEqual((await run(db, c, 'batch', ['--apply', '--plan', planOf(await run(db, c, 'batch', []))])).code, 0);
  assert.deepStrictEqual(Object.keys(state(db).active.weeks), [W, W1], '🔴 GATE PERSISTED-EMPTY');
});

test('GATE CORRECTION-ONLY: a week holding only an issued NC is payable', async () => {
  const { c, db, W1 } = await chain({ issueThrough: 'W1', upto: 'W1' });
  const m = db.getAt(bundlePath(db, W1)).manifest;
  assert.ok(!m.factura && m.ncs && Object.keys(m.ncs).length === 1, 'premise: NC only');
  assert.strictEqual((await run(db, c, 'batch', ['--apply', '--plan', planOf(await run(db, c, 'batch', []))])).code, 0);
  assert.deepStrictEqual(Object.keys(state(db).active.weeks), [W, W1], '🔴 GATE CORRECTION-ONLY');
});

test('GATE HELD-RECIPIENT: documents frozen HELD (recipient_missing) ⇒ doc_hold_recipient_missing, nothing paid', async () => {
  const w = await PW.world({ setup: async (db2) => { db2.setAt(`${REC.NODE}/${PAYEE}/revs`, null); } }); const { c, db } = w;
  assert.strictEqual(db.getAt(bundlePath(db, W)).manifest.factura.hold, 'recipient_missing', 'premise: the REAL seal froze it held');
  const out = await dryLine(db, c);
  assert.ok(out.includes('doc_hold_recipient_missing'), `🔴 GATE HELD-RECIPIENT (${out})`);
});

test('GATE NC-ORIGINAL-INVALID: an NC re-keyed to ANOTHER payee\'s factura (every digest recomputed) ⇒ doc_invalid, nothing paid', async () => {
  const { c, db, W1 } = await chain({ issueThrough: 'W1', upto: 'W1' });
  const FACW = SC.docKeyOf('factura', PAYEE, W);
  forge(db, W1, (b) => { const nc = b.manifest.ncs[FACW]; const foreign = SC.docKeyOf('factura', 'p_other', W);
    const f = { ...nc, original: foreign, doc_key: SC.docKeyOf('nc', PAYEE, W1, foreign) }; f.input_digest = SC.docDigestOf(f); b.manifest.ncs = { [foreign]: f }; });
  const out = await dryLine(db, c);
  assert.ok(/waiting: \S+ doc_invalid:|doc_invalid:/.test(out) && out.includes(W1), `🔴 GATE NC-ORIGINAL-INVALID (${out})`);
  assert.ok(!out.includes(`weeks ${W} ${W1}`), 'W1 never in a batch');
});

// ══ CONFIRM (§2.6) ════════════════════════════════════════════════════════════════════════════════════════════════════════════
const MAPCORE = require('../tools/payout-payee-core');
const fieldsOf = (r) => Object.fromEntries(REC.FIELDS.map((k) => [k, r[k]]));
const opIdOf = (ref) => idOf('disbursement', PC.refHashOf(PC.normRef(ref)));
const opsOfPayee = (db) => Object.values(db.getAt(OPS.NODE) || {}).filter((o) => o && o.family === 'disbursement');
// a kill switch on the k-th state transaction counted from arming (0 = off)
function stateKiller() { const k = { n: 0, at: 0 }; k.pred = (p) => p === S_PATH && k.at > 0 && ++k.n === k.at; k.arm = (at) => { k.n = 0; k.at = at; }; return k; }

test('CRASH-AFTER-CLAIM: the claim transaction dies ⇒ NO op exists; the op crash after the claim ⇒ re-run, same ref ⇒ ONE op, paid; recognized_at frozen at the claim (ELAPSED-TIME)', async () => {
  const K = stateKiller(); let killOps = false;
  const w = await reserved({ onTx: (p) => K.pred(p) || (killOps && p.startsWith(`${OPS.NODE}/`)) });
  const { c, db } = w;
  // 1. confirm apply: acquire (1) → refresh (2) → claimTx (3) ⇒ kill 3
  K.arm(3); const r1 = await confirm(db, c); K.arm(0);
  assert.deepStrictEqual([r1.code, state(db).active.state, opsOfPayee(db).length], [1, 'reserved', 0], '🔴 CRASH-AFTER-CLAIM: no op without a committed claim');   // kills_with: s7-05
  // 2. the op write dies after a committed claim ⇒ confirming
  killOps = true; const r2 = await confirm(db, c); killOps = false;
  assert.deepStrictEqual([r2.code, state(db).active.state, opsOfPayee(db).length], [1, 'confirming', 0], 'premise: confirming, no op');
  const claimAt = db.getAt(`${PC.ROOT}/${PAYEE}/claims/${state(db).active.batch_id}/${state(db).active.claim.claim_id}`).at;
  // 3. much later, the same ref ⇒ resumes the referenced claim ⇒ one op, paid
  c.t += 3 * DAY;
  const r3 = await confirm(db, c);
  const ops = opsOfPayee(db);
  assert.deepStrictEqual([r3.code, state(db).last_terminal.outcome, ops.length], [0, 'paid', 1], 'CRASH-AFTER-CLAIM: paid, one op');
  assert.strictEqual(ops[0].recognized_at, claimAt, '🔴 ELAPSED-TIME: recognized_at = the claim time, not the retry time');
});

test('CRASH-AFTER-OP + LOST-ACK + MARKS-COMPLETED-BY-NEXT-COMMAND: the paid transaction dies after the op ⇒ re-run ⇒ exists ⇒ paid once; lost marks are completed by the next command', async () => {
  const K = stateKiller(); let killMarks = false;
  const w = await reserved({ onTx: (p) => K.pred(p) || (killMarks && p.startsWith(`${PC.ROOT}/${PAYEE}/weeks/`)) });
  const { c, db, obligation } = w;
  K.arm(5); const r1 = await confirm(db, c); K.arm(0);   // acquire 1, refresh 2, claim 3, refresh 4, paid 5
  assert.deepStrictEqual([r1.code, state(db).active.state, opsOfPayee(db).length], [1, 'confirming', 1], 'premise: op created, paid lost');
  killMarks = true; const r2 = await confirm(db, c); killMarks = false;   // LOST-ACK: paid commits, then the derived marks die
  assert.deepStrictEqual([state(db).last_terminal.outcome, state(db).totals.disbursed_cents, opsOfPayee(db).length, db.getAt(`${PC.ROOT}/${PAYEE}/weeks/${W}`) ?? null],
    ['paid', obligation, 1, null], 'CRASH-AFTER-OP: paid once; the marks were lost');
  assert.notStrictEqual(r2.code, null);
  await run(db, c, 'batch', ['--apply', '--plan', planOf(await run(db, c, 'batch', []))]);   // ANY next command on apply
  assert.strictEqual(db.getAt(`${PC.ROOT}/${PAYEE}/weeks/${W}`) && db.getAt(`${PC.ROOT}/${PAYEE}/weeks/${W}`).batch_id, state(db).last_paid.batch_id, '🔴 MARKS-COMPLETED-BY-NEXT-COMMAND');   // kills_with: s7-48
});

test('CLAIM-PREPUB-CRASH-TAKEOVER: claims/{B}/{K1} written, then the claim transaction dies; a successor confirms with K2 ⇒ only K2 is trusted; one op from K2', async () => {
  const K = stateKiller();
  const w = await reserved({ onTx: (p) => K.pred(p) });
  const { c, db } = w; const B = state(db).active.batch_id;
  K.arm(3); await confirm(db, c, [], { holder: 'A' }); K.arm(0);
  const K1 = Object.keys(db.getAt(`${PC.ROOT}/${PAYEE}/claims/${B}`) || {});
  assert.strictEqual(K1.length, 1, 'premise: one orphaned pre-published claim');
  c.t += PC.LEASE_MS + 60000;
  const r = await confirm(db, c, [], { holder: 'B' });
  const s = state(db); const K2 = s.last_paid.claim_id;
  assert.ok(r.code === 0 && K2 !== K1[0], 'the successor paid under its own claim');
  const k2 = db.getAt(`${PC.ROOT}/${PAYEE}/claims/${B}/${K2}`);
  assert.strictEqual(opsOfPayee(db)[0].recognized_at, k2.at, '🔴 CLAIM-PREPUB-CRASH-TAKEOVER: the op is the REFERENCED claim\'s');   // kills_with: s7-54
});

test('DIFFERENT-REF-CONFIRMING ⇒ held(ref_mismatch) + alert; HELD-SAME-REF-PAID: then the claimed ref reaches paid from held in ONE transaction', async () => {
  const { c, db } = await confirming();
  const other = await run(db, c, 'confirm', ['--amount', amountOf(db), '--apply', '--plan', planOf(await run(db, c, 'confirm', ['--amount', amountOf(db)], { ref: 'OTHERREF99' }))], { ref: 'OTHERREF99' });
  const B = state(db).active.batch_id;
  assert.deepStrictEqual([other.code, state(db).active.state, state(db).active.hold.code, !!db.getAt(`dispatcher_alerts/payout_batch_held_${PAYEE}_${B}`)], [1, 'held', 'ref_mismatch', true], '🔴 DIFFERENT-REF-CONFIRMING');
  const r = await confirm(db, c);
  const s2 = state(db);
  assert.deepStrictEqual([r.code, s2.last_terminal && s2.last_terminal.outcome, s2.last_paid && s2.last_paid.batch_id], [0, 'paid', B], '🔴 HELD-SAME-REF-PAID');   // kills_with: s7-44
});

test('REF-CONFLICT: a foreign op already at the claimed op id ⇒ held(deposit_ref_conflict) + alert, nothing paid', async () => {
  const { c, db } = await reserved();
  const foreign = PC.instructionOf({ payee: PAYEE, rid: 'x_pizza', amount: 1, recognizedAt: c.t, batchId: 'f'.repeat(32) });
  assert.strictEqual((await OPS.createOp(db, 'disbursement', PC.refHashOf(PC.normRef(REF)), foreign)).outcome, 'created', 'premise: a foreign op at that id');
  const r = await confirm(db, c);
  const B = state(db).active.batch_id;
  assert.deepStrictEqual([r.code, state(db).active.state, state(db).active.hold.code, state(db).paid_through, !!db.getAt(`dispatcher_alerts/payout_batch_held_${PAYEE}_${B}`)],
    [1, 'held', 'deposit_ref_conflict', undefined, true], '🔴 REF-CONFLICT');
});

test('REMAP-BEFORE-RETRY + RID-LOWEST-FROZEN: two rids mapped ⇒ the lowest is frozen in the claim; a later remap leaves the claimed op unchanged', async () => {
  let killOps = false;
  const w = await reserved({ onTx: (p) => killOps && p.startsWith(`${OPS.NODE}/`),
    pre: (db, c) => MAPCORE.appendMap(db, { rid: 'b_rest', payee: PAYEE, from: T0 - 30 * DAY }, OWNER, () => c.t) });
  const { c, db } = w;
  killOps = true; await confirm(db, c); killOps = false;
  const a = state(db).active; const claim = db.getAt(`${PC.ROOT}/${PAYEE}/claims/${a.batch_id}/${a.claim.claim_id}`);
  assert.strictEqual(claim.op.rid, 'b_rest', '🔴 RID-LOWEST-FROZEN: the lowest mapped rid');
  // remap: a third, lower rid joins the payee AFTER the claim
  await MAPCORE.appendMap(db, { rid: 'a_rest', payee: PAYEE, from: c.t + 2 * H }, OWNER, () => c.t);
  c.t += 3 * H;
  assert.strictEqual(PC.ridOf(db.getAt(require('../ledger/payee-map').NODE), PAYEE, c.t), 'a_rest', 'premise: the remap is live now');
  assert.strictEqual((await confirm(db, c)).code, 0);
  assert.strictEqual(opsOfPayee(db)[0].rid, 'b_rest', '🔴 REMAP-BEFORE-RETRY: the frozen rid, not the current one');   // kills_with: s7-06
});

test('LINKS-VALID: the op links are { batch_id } (a key-safe string) and the op passes the OPS schema', async () => {
  const { c, db } = await reserved();
  assert.strictEqual((await confirm(db, c)).code, 0);
  const op = opsOfPayee(db)[0];
  const { recorded_at: _r, ...body } = op;
  assert.deepStrictEqual([op.links, OPS.invalidReason(body)], [{ batch_id: state(db).last_paid.batch_id }, null], '🔴 LINKS-VALID');   // kills_with: s7-07
});

test('BANK-CHANGED: a billing-only revision changes nothing; a bank revision after the reserve ⇒ refused bank_changed, the batch stays reserved', async () => {
  const w1 = await reserved();
  const rec = require('../ledger/payee-record').currentRev(w1.db.getAt(`${REC.NODE}/${PAYEE}/revs`));
  await MAPCORE.appendRev(w1.db, PAYEE, { ...fieldsOf(rec), billing_email: 'otro@xpizza.hn' }, OWNER);
  assert.strictEqual((await confirm(w1.db, w1.c)).code, 0, '🔴 BANK-CHANGED: a billing-only revision has no effect');   // kills_with: s7-19
  const w2 = await reserved();
  const rec2 = require('../ledger/payee-record').currentRev(w2.db.getAt(`${REC.NODE}/${PAYEE}/revs`));
  await MAPCORE.appendRev(w2.db, PAYEE, { ...fieldsOf(rec2), bank: { ...rec2.bank, account_number: '99887766554433' } }, OWNER);
  const r = await run(w2.db, w2.c, 'confirm', ['--amount', amountOf(w2.db)]);
  assert.deepStrictEqual([r.err.some((x) => x.includes('bank_changed')), state(w2.db).active.state], [true, 'reserved'], '🔴 BANK-CHANGED: refused, still reserved');
});

test('ORIGINAL-ACCOUNT: the bank changed after the transfer ⇒ --original-account + «SENT TO <frozen last4>» ⇒ paid on the FROZEN binding; a wrong last4 ⇒ refused', async () => {
  const { c, db } = await reserved();
  const frozen = state(db).active.bank;
  const rec = require('../ledger/payee-record').currentRev(db.getAt(`${REC.NODE}/${PAYEE}/revs`));
  await MAPCORE.appendRev(db, PAYEE, { ...fieldsOf(rec), bank: { ...rec.bank, account_number: '99887766554433' } }, OWNER);
  const wrong = await confirm(db, c, ['--original-account'], { line: 'SENT TO 4433' });
  assert.deepStrictEqual([wrong.code, state(db).active.state], [1, 'reserved'], '🔴 ORIGINAL-ACCOUNT-WRONG-LAST4');
  const ok = await confirm(db, c, ['--original-account'], { line: `SENT TO ${frozen.last4}` });
  const s = state(db);
  const ev = Object.values(db.getAt(`${PC.ROOT}/${PAYEE}/events`) || {}).find((e) => e.kind === 'claimed');
  assert.deepStrictEqual([ok.code, s.last_terminal.outcome, s.paid_through, ev && ev.original_account], [0, 'paid', W, true], '🔴 ORIGINAL-ACCOUNT');   // kills_with: s7-45
});

test('ATOMIC-PAID: every state the paid step passes through is either fully before or fully after (no partial paid is ever visible)', async () => {
  const seen = [];
  const w = await reserved({ atTx: async (p, db) => { if (p === S_PATH) seen.push(db.getAt(S_PATH)); } });
  const { c, db } = w;
  assert.strictEqual((await confirm(db, c)).code, 0);
  seen.push(state(db));
  const partial = seen.filter((s) => s && ((s.paid_through && s.active) || (!s.active && s.totals && s.totals.disbursed_cents > 0 && !s.paid_through)
    || (s.active && s.totals && s.totals.disbursed_cents > 0)));
  assert.deepStrictEqual(partial, [], '🔴 ATOMIC-PAID: no partial paid state between transactions');   // kills_with: s7-10
});

// ══ CANCEL (§2.7) ═════════════════════════════════════════════════════════════════════════════════════════════════════════════
async function cancel(db, c, o = {}) {
  const dry = await run(db, c, 'batch', ['--cancel'], o);
  if (!planOf(dry)) return dry;
  return run(db, c, 'batch', ['--cancel', '--apply', '--plan', planOf(dry)], o);
}
async function held() {
  const w = await confirming(); const { c, db } = w;
  const dry = await run(db, c, 'confirm', ['--amount', amountOf(db)], { ref: 'OTHERREF99' });
  await run(db, c, 'confirm', ['--amount', amountOf(db), '--apply', '--plan', planOf(dry)], { ref: 'OTHERREF99' });
  assert.strictEqual(state(db).active.state, 'held', 'premise: held');
  return w;
}

test('CANCEL HELD-REFUSED: a held batch is never cancelled (only confirm or resolve-held exit it)', async () => {
  const { c, db } = await held();
  const before = JSON.stringify(state(db));
  const r = await cancel(db, c);
  assert.deepStrictEqual([r.code, r.err.some((x) => x.includes('not_reserved')), JSON.stringify(state(db))], [1, true, before], '🔴 CANCEL HELD-REFUSED');   // kills_with: s7-04
});

test('CANCEL / RESOLVE PAID-REFUSED: a paid batch is terminal — cancel and resolve both refuse, nothing changes', async () => {
  const { c, db } = await reserved();
  assert.strictEqual((await confirm(db, c)).code, 0);
  const before = JSON.stringify(state(db));
  const a = await cancel(db, c); const b = await resolve(db, c, { line: 'NO TRANSFER 0000' });
  assert.deepStrictEqual([a.code, a.err.some((x) => x.includes('not_reserved')), b.code, b.err.some((x) => x.includes('not_confirming_or_held')), JSON.stringify(state(db))],
    [1, true, 1, true, before], '🔴 PAID-REFUSED');
});

// ══ RESOLVE NOT-SENT (§2.7) ═══════════════════════════════════════════════════════════════════════════════════════════════════
async function resolve(db, c, { line = undefined, holder = null } = {}) {
  const a = state(db) && state(db).active;
  const l = line !== undefined ? line : `NO TRANSFER ${a && a.bank ? a.bank.last4 : ''}`;
  const dry = await run(db, c, 'batch', ['--resolve-held', '--not-sent'], { line: l, holder });
  if (!planOf(dry)) return dry;
  return run(db, c, 'batch', ['--resolve-held', '--not-sent', '--apply', '--plan', planOf(dry)], { line: l, holder });
}
// a confirming batch (REAL claim, the op write killed) whose world keeps the given hooks
async function confirmingWith({ atTx = null, onTx = null } = {}) {
  let kill = false;
  const w = await reserved({ atTx, onTx: (p) => (kill && p.startsWith(`${OPS.NODE}/`)) || (onTx ? onTx(p) : false) });
  kill = true; const r = await confirm(w.db, w.c); kill = false;
  assert.deepStrictEqual([r.code, state(w.db).active.state], [1, 'confirming'], 'premise: confirming');
  return w;
}
const { pagedScan } = require('../ledger/paged-scan');

test('RESOLVE-HAPPY + TOMBSTONE-INVISIBLE: tombstone first, then not_sent; the REAL pagedScan never sees it; the REAL seal is byte-equal with and without it', async () => {
  const A = await confirming(); const B = await confirming();
  const a = state(A.db).active;
  const r = await resolve(A.db, A.c);
  const t = A.db.getAt(`${OPS.NODE}/${a.claim.op_id}`);
  const rows = []; for await (const [id] of pagedScan(A.db, OPS.NODE, 'recorded_at', 0, A.c.t + 30 * DAY)) rows.push(id);
  assert.strictEqual(rows.filter((id) => id === a.claim.op_id).length, 0, '🔴 TOMBSTONE-INVISIBLE: the scan window rows exclude it');   // kills_with: s7-31'
  assert.deepStrictEqual([r.code, state(A.db).active, state(A.db).last_terminal.outcome, Object.keys(t).sort()],
    [0, undefined, 'not_sent', ['actor', 'batch_id', 'payee_key', 'ref_hash', 'tombstone', 'tombstoned_at']], 'RESOLVE-HAPPY');
  const ev = Object.values(A.db.getAt(`${PC.ROOT}/${PAYEE}/events`) || {}).find((e) => e.kind === 'resolved_not_sent');
  assert.deepStrictEqual([ev.affirmation, ev.batch_id], [true, a.batch_id], 'the affirmation is recorded');
  const W1 = DL.nextWeek(W); const e = DL.weekBounds(W1).end;
  for (const w of [A, B]) { await PW.nightly(w.db, w.c, e); assert.strictEqual((await PW.seal(w.db, w.c, W1, e + 5 * H)).outcome, 'committed'); }
  // across worlds the per-attempt fields (attempt_ref, input_digest, prior, digest) carry random attempt ids (measured: two identical worlds
  // differ there), so the bundle is compared without them; within ONE world the seal's own discovery is compared with and without the tombstone
  const view = (db) => { const { attempt_ref: _a, input_digest: _i, prior: _p, digest: _d, ...rest } = db.getAt(bundlePath(db, W1)); return JSON.stringify(SC.canon(rest)); };
  assert.strictEqual(view(A.db), view(B.db), '🔴 TOMBSTONE-INVISIBLE: the sealed bundle is byte-equal with and without the tombstone');
  const disc = async (db) => { const d = await SR.discover(db, { payee: PAYEE, week: W1, win: { from: 0, to: A.c.t + 30 * DAY } }); return JSON.stringify({ want: [...d.want].map(([k, v]) => [k, [...v].sort()]).sort(), ops: Object.keys(d.payeeOps).sort() }); };
  const withT = await disc(A.db); const tomb = A.db.getAt(`${OPS.NODE}/${a.claim.op_id}`);
  A.db.setAt(`${OPS.NODE}/${a.claim.op_id}`, null); const withoutT = await disc(A.db); A.db.setAt(`${OPS.NODE}/${a.claim.op_id}`, tomb);
  assert.strictEqual(withT, withoutT, '🔴 TOMBSTONE-INVISIBLE: the seal discovery is identical with and without it');
  // the weeks are open again
  assert.strictEqual((await run(A.db, A.c, 'batch', ['--apply', '--plan', planOf(await run(A.db, A.c, 'batch', []))])).code, 0);
  assert.ok(Object.keys(state(A.db).active.weeks).includes(W), 'W is batchable again');
});

test('AFFIRMATION-REQUIRED: a wrong or missing «NO TRANSFER <last4>» ⇒ refused, no tombstone, still confirming', async () => {
  const { c, db } = await confirming();
  const a = state(db).active;
  for (const line of ['NO TRANSFER 0000', null, `no transfer ${a.bank.last4}`]) {
    const r = await resolve(db, c, { line });
    assert.deepStrictEqual([r.code, db.getAt(`${OPS.NODE}/${a.claim.op_id}`) ?? null, state(db).active && state(db).active.state], [1, null, 'confirming'], `🔴 AFFIRMATION-REQUIRED (${line})`);   // kills_with: s7-28
  }
});

test('RESERVED-REFUSED: resolve on a reserved batch ⇒ refused (use --cancel), nothing written', async () => {
  const { c, db } = await reserved();
  const before = JSON.stringify(state(db));
  const r = await resolve(db, c, { line: `NO TRANSFER ${state(db).active.bank.last4}` });
  assert.deepStrictEqual([r.code, r.err.some((x) => x.includes('not_confirming_or_held')), JSON.stringify(state(db))], [1, true, before], '🔴 RESERVED-REFUSED');   // kills_with: s7-29
});

test('OP-PRESENT-REFUSED: the real op exists (before the plan, or lands just before the tombstone) ⇒ refused, the op intact, still confirming', async () => {
  // (a) the op already exists: the paid transaction was lost after createOp
  const K = stateKiller();
  const w = await reserved({ onTx: (p) => K.pred(p) }); const { c, db } = w;
  K.arm(5); await confirm(db, c); K.arm(0);
  const a = state(db).active; const op = db.getAt(`${OPS.NODE}/${a.claim.op_id}`);
  assert.ok(op && op.family === 'disbursement', 'premise: the real op exists');
  const r = await resolve(db, c);
  assert.deepStrictEqual([r.code, db.getAt(`${OPS.NODE}/${a.claim.op_id}`), state(db).active.state], [1, op, 'confirming'], 'OP-PRESENT-REFUSED (planned)');
  // (b) a paused confirmer's op lands between the resolve's plan and its tombstone transaction
  let armed = false; let ww;
  ww = await confirmingWith({ atTx: async (p, db2) => {
    const a2 = state(db2) && state(db2).active;
    if (!armed || !a2 || !a2.claim || p !== `${OPS.NODE}/${a2.claim.op_id}`) return;
    armed = false;
    const cl = db2.getAt(`${PC.ROOT}/${PAYEE}/claims/${a2.batch_id}/${a2.claim.claim_id}`);
    assert.strictEqual((await OPS.createOp(db2, 'disbursement', cl.ref_hash, cl.op)).outcome, 'created', 'premise: the confirmer\'s op lands');
  } });
  const a2 = state(ww.db).active;
  armed = true; const r2 = await resolve(ww.db, ww.c);
  const op2 = ww.db.getAt(`${OPS.NODE}/${a2.claim.op_id}`);
  assert.deepStrictEqual([r2.code, op2 && op2.family, op2 && op2.tombstone, state(ww.db).active && state(ww.db).active.state], [1, 'disbursement', undefined, 'confirming'], '🔴 OP-PRESENT-REFUSED: never overwritten');   // kills_with: s7-27
});

test('PAUSED-CONFIRMER-AFTER-RESOLVE: a confirmer paused before createOp; the owner resolves; it resumes ⇒ conflict, NO op, nothing paid; a failed tombstone never reopens', async () => {
  for (const tombFails of [false, true]) {
    let armed = false; let killTomb = false; let w;
    w = await confirmingWith({
      onTx: (p) => killTomb && p.startsWith(`${OPS.NODE}/`),
      atTx: async (p, db2, c2) => {
        const a2 = state(db2) && state(db2).active;
        if (!armed || !a2 || !a2.claim || p !== `${OPS.NODE}/${a2.claim.op_id}`) return;
        armed = false;   // the confirmer is paused right at its createOp; the lease expires; the owner resolves
        c2.t += PC.LEASE_MS + 60000;
        killTomb = tombFails; await resolve(db2, c2, { holder: 'owner2' }); killTomb = false;
      } });
    const { c, db } = w;
    armed = true; await confirm(db, c, [], { holder: 'paused' });
    const s = state(db);
    const real = opsOfPayee(db).length;
    // never: a real op AND the weeks reopened
    assert.ok(!(real > 0 && s.last_terminal && s.last_terminal.outcome === 'not_sent'), `🔴 PAUSED-CONFIRMER-AFTER-RESOLVE (tombFails=${tombFails}): an op exists for a not_sent batch`);   // kills_with: s7-26
    if (!tombFails) assert.deepStrictEqual([real, s.last_terminal.outcome, s.paid_through], [0, 'not_sent', undefined], 'resolved first ⇒ no op, nothing paid');
  }
});

// a confirming batch whose resolve crashed after the tombstone, before the state transaction
async function pendingResolve() {
  const K = stateKiller();
  const w = await confirmingWith({ onTx: (p) => K.pred(p) }); const { c, db } = w;
  const a = state(db).active;
  K.arm(3); const r1 = await resolve(db, c); K.arm(0);   // acquire 1, refresh 2, resolveTx 3
  const t1 = db.getAt(`${OPS.NODE}/${a.claim.op_id}`);
  assert.deepStrictEqual([r1.code, t1 && t1.tombstone, state(db).active.state], [1, PC.TOMBSTONE, 'confirming'], 'premise: the tombstone, then the crash');
  return { ...w, a, t1 };
}

test('RESOLVE-RESUME: a crash after the tombstone ⇒ the re-run (full command, startup check included) completes with the SAME one tombstone', async () => {
  const { c, db, a, t1 } = await pendingResolve();
  const r2 = await resolve(db, c);
  const t2 = db.getAt(`${OPS.NODE}/${a.claim.op_id}`);
  assert.deepStrictEqual([r2.code, state(db).last_terminal && state(db).last_terminal.outcome, t2], [0, 'not_sent', t1], '🔴 RESOLVE-RESUME: completes, the SAME one tombstone');   // kills_with: s7-42
});

test('RESOLVE-PENDING-BLOCKS + TOMBSTONE-FOREIGN: while a resolve is pending only resolve proceeds; a foreign tombstone is a violation', async () => {
  const { c, db, a } = await pendingResolve();
  const blocked = [await confirm(db, c), await run(db, c, 'batch', []), await cancel(db, c)];
  assert.deepStrictEqual(blocked.map((x) => [x.code, x.err.some((e) => e.includes('resolve_pending'))]), [[1, true], [1, true], [1, true]], '🔴 RESOLVE-PENDING-BLOCKS');
  for (const k of ['batch_id', 'ref_hash']) {
    const saved = db.getAt(`${OPS.NODE}/${a.claim.op_id}`);
    db.setAt(`${OPS.NODE}/${a.claim.op_id}`, { ...saved, [k]: 'f'.repeat(32) });
    const r = await run(db, c, 'batch', ['--resolve-held', '--not-sent'], { line: `NO TRANSFER ${a.bank.last4}` });
    assert.ok(r.code !== 0 && r.err.some((e) => e.includes('payout_check:active_op')), `🔴 TOMBSTONE-FOREIGN (${k})`);
    db.setAt(`${OPS.NODE}/${a.claim.op_id}`, saved);
  }
});

test('LOCK (resolve): another holder holds the lease ⇒ resolve refused, NO tombstone written', async () => {
  const { c, db } = await confirming();
  const a = state(db).active;
  await PC.acquire(db, PAYEE, () => c.t, 'someone');
  const r = await resolve(db, c);
  assert.deepStrictEqual([r.code, db.getAt(`${OPS.NODE}/${a.claim.op_id}`) ?? null, state(db).active.state], [1, null, 'confirming'], '🔴 LOCK (resolve)');   // kills_with: s7-30
});

test('STALE resolve (inc only): the successor holds the lease, same holder id ⇒ the stale resolve does not reopen', async () => {
  const P = pauser();
  const w = await confirmingWith({ atTx: (p, db, c) => P.hook(p, db, c) }); const { db, c } = w;
  const line = `NO TRANSFER ${state(db).active.bank.last4}`;
  const dry = await run(db, c, 'batch', ['--resolve-held', '--not-sent'], { line, holder: 'H' });
  P.arm(3, async () => { c.t += PC.LEASE_MS + 1; await PC.acquire(db, PAYEE, () => c.t, 'H'); });
  const stale = await run(db, c, 'batch', ['--resolve-held', '--not-sent', '--apply', '--plan', planOf(dry)], { line, holder: 'H' });
  assert.deepStrictEqual([stale.code, state(db).active && state(db).active.state], [1, 'confirming'], '🔴 STALE resolve: an old incarnation reopens nothing');   // kills_with: s7-35
});

test('CHECK-NOT-SENT: a not_sent batch whose tombstone is missing ⇒ every command refuses payout_check:not_sent_tombstone (+ alert on apply)', async () => {
  const { c, db } = await confirming();
  const a = state(db).active;
  assert.strictEqual((await resolve(db, c)).code, 0);
  db.setAt(`${OPS.NODE}/${a.claim.op_id}`, null);
  const dry = await run(db, c, 'batch', []);
  assert.ok(dry.code !== 0 && dry.err.some((e) => e.includes('payout_check:not_sent_tombstone')), '🔴 CHECK-NOT-SENT');   // kills_with: s7-32
});

// ══ CHECK (§2.8): a violation ⇒ refuse (+ alert on apply), nothing written ════════════════════════════════════════════════════
async function paid() { const w = await reserved(); assert.strictEqual((await confirm(w.db, w.c)).code, 0); return w; }
const CHECKS = [
  ['PAID-OP-MISSING', (db, lp) => db.setAt(`${OPS.NODE}/${lp.op_id}`, null), 'paid_op_missing', 's7-20'],
  ['OP-MISMATCH', (db, lp) => db.setAt(`${OPS.NODE}/${lp.op_id}/recognized_at`, db.getAt(`${OPS.NODE}/${lp.op_id}/recognized_at`) + 1), 'op_mismatch', null],
  ['DUPLICATE-WEEK', (db) => db.setAt(`${PC.ROOT}/${PAYEE}/weeks/${W}/batch_id`, 'f'.repeat(32)), 'duplicate_week', null],
  ['AMOUNT-MISMATCH', (db, lp) => db.setAt(`${PC.ROOT}/${PAYEE}/batches/${lp.batch_id}/amount_cents`, db.getAt(`${PC.ROOT}/${PAYEE}/batches/${lp.batch_id}/amount_cents`) + 1), 'amount_mismatch', null],
];
for (const [name, edit, code, kill] of CHECKS) {
  test(`CHECK ${name} ⇒ payout_check:${code}; on apply the alert, nothing written`, async () => {
    const { c, db } = await paid();
    edit(db, state(db).last_paid);
    const dry = await run(db, c, 'batch', []);
    assert.ok(dry.code !== 0 && dry.err.some((e) => e.includes(`payout_check:${code}`)), `🔴 CHECK ${name} (${dry.err.join(' | ')})`);   // kills_with: ${kill}
    const before = JSON.stringify(state(db));
    const ap = await run(db, c, 'batch', ['--apply', '--plan', 'a'.repeat(64)]);
    assert.deepStrictEqual([ap.code !== 0, !!db.getAt(`dispatcher_alerts/payout_check_${PAYEE}`), JSON.stringify(state(db))], [true, true, before], 'alerted, nothing written');
  });
}

// ══ BOUNDARIES (§3.2) ═════════════════════════════════════════════════════════════════════════════════════════════════════════
test('DRY-RUN ZERO WRITES on every path (happy, blocked, backlog, check violation, cancel, resolve, confirm ×4, status) and NO lease', async () => {
  const cases = [
    ['batch happy', async () => issued(), (db, c) => run(db, c, 'batch', [])],
    ['batch blocked (pending)', async () => PW.world(), (db, c) => run(db, c, 'batch', [])],
    ['batch backlog', async () => { const w = await issued(); let wk = W; for (let i = 0; i < 13; i++) { wk = DL.nextWeek(wk); const e = DL.weekBounds(wk).end; await PW.nightly(w.db, w.c, e); await PW.seal(w.db, w.c, wk, e + 5 * H); } return w; }, (db, c) => run(db, c, 'batch', [])],
    ['check violation', async () => { const w = await paid(); w.db.setAt(`${OPS.NODE}/${state(w.db).last_paid.op_id}`, null); return w; }, (db, c) => run(db, c, 'batch', [])],
    ['cancel', async () => reserved(), (db, c) => run(db, c, 'batch', ['--cancel'])],
    ['resolve', async () => confirming(), (db, c) => run(db, c, 'batch', ['--resolve-held', '--not-sent'])],
    ['confirm reserved', async () => reserved(), (db, c) => run(db, c, 'confirm', ['--amount', amountOf(db)])],
    ['confirm confirming', async () => confirming(), (db, c) => run(db, c, 'confirm', ['--amount', amountOf(db)])],
    ['confirm held', async () => held(), (db, c) => run(db, c, 'confirm', ['--amount', amountOf(db)])],
    ['confirm mismatch', async () => confirming(), (db, c) => run(db, c, 'confirm', ['--amount', amountOf(db)], { ref: 'OTHERREF99' })],
    ['status', async () => reserved(), (db, c) => run(db, c, 'batch', ['--status'])],
  ];
  for (const [name, mk, cmd] of cases) {
    const { c, db } = await mk();
    const lease0 = state(db) ? state(db).lease : undefined;
    const writes = counted(db);
    await cmd(db, c);
    assert.deepStrictEqual([writes, state(db) ? state(db).lease : undefined], [[], lease0], `🔴 dry-run zero writes (${name})`);   // kills_with: s7-24, s7-46
  }
});

test('NULL FIRST CALLBACK: every state updater, called on the first (cached) null, returns a value (never undefined ⇒ never an unseen abort)', () => {
  const me = { holder: 'h', inc: 1 }; const out = {}; const clock = () => T0;
  const ups = { acquireTx: PC.acquireTx('h', clock, out), refreshTx: PC.refreshTx(me, clock, out), releaseTx: PC.releaseTx(me, out),
    reserveTx: PC.reserveTx(me, { expectPaidThrough: null, active: {} }, out), claimTx: PC.claimTx(me, { batchId: 'b', claim: {} }, out),
    paidTx: PC.paidTx(me, { batchId: 'b', claimId: 'k', lastWeek: W, amount: 1, lastPaid: {} }, out), cancelTx: PC.cancelTx(me, { batchId: 'b' }, out),
    resolveTx: PC.resolveTx(me, { batchId: 'b', opId: 'o' }, out), holdTx: PC.holdTx(me, { batchId: 'b', code: 'x', at: T0 }, out) };
  const bad = Object.entries(ups).filter(([, f]) => f(null) === undefined).map(([k]) => k);
  assert.deepStrictEqual(bad, [], '🔴 NULL-FIRST: an updater aborts on the cached null');
});

test('SAFE-INTEGER: a paid transaction that would push totals past Number.MAX_SAFE_INTEGER refuses unsafe_integer, nothing changes', async () => {
  const { c, db } = await reserved();
  const big = Number.MAX_SAFE_INTEGER - 1;
  db.setAt(`${S_PATH}/totals`, { paid_obligations_cents: big, disbursed_cents: big });   // a boundary injection: totals are only ever S7's own
  const L = await PC.acquire(db, PAYEE, () => c.t, 'si');
  const a = state(db).active;
  await L.run(PC.claimTx, { batchId: a.batch_id, claim: { claim_id: 'k', ref_hash: 'r', op_id: 'o' } });
  const before = JSON.stringify(state(db));
  const r = await L.run(PC.paidTx, { batchId: a.batch_id, claimId: 'k', lastWeek: W, amount: a.amount_cents, lastPaid: {} });
  assert.deepStrictEqual([r.outcome, JSON.stringify(state(db))], ['unsafe_integer', before], '🔴 SAFE-INTEGER');
});

test('HN FRIDAY: pay_on is the first Friday (Honduras, UTC−6) strictly after W.end — across a year boundary too', () => {
  const PCAL = require('./pay-calendar');
  const dow = (d) => new Date(`${d}T12:00:00Z`).getUTCDay();
  let wk = W;
  for (let i = 0; i < 60; i++, wk = DL.nextWeek(wk)) {
    const p = PCAL.payOn(wk); const endDay = PCAL.hnDate(DL.weekBounds(wk).end);
    const gap = (Date.parse(`${p}T00:00:00Z`) - Date.parse(`${endDay}T00:00:00Z`)) / DAY;
    const FRIDAY = 5;   // the owner's pay day (r2 §2.8), stated here independently of the module's constant
    assert.ok(dow(p) === FRIDAY && gap >= 1 && gap <= 7, `🔴 HN FRIDAY ${wk}: ${p} (end ${endDay})`);
  }
  const yearEnd = [...Array(60).keys()].reduce((w) => DL.nextWeek(w), W);
  assert.ok(PCAL.payOn(yearEnd) > PCAL.hnDate(DL.weekBounds(yearEnd).end), 'monotone');
});

test('DISB-NOT-ACCRUAL: the REAL seal of the next week, with and without a REAL S7 disbursement op in its window, is byte-equal in money', async () => {
  const A = await paid(); const B = await reserved();
  assert.strictEqual(opsOfPayee(A.db).length, 1, 'premise: a real disbursement op in A');
  const W1 = DL.nextWeek(W); const e = DL.weekBounds(W1).end;
  for (const w of [A, B]) { await PW.nightly(w.db, w.c, e); assert.strictEqual((await PW.seal(w.db, w.c, W1, e + 5 * H)).outcome, 'committed'); }
  const op = opsOfPayee(A.db)[0];
  assert.ok(op.recorded_at > DL.weekBounds(W).end && op.recorded_at < e + 5 * H, 'premise: the op lies inside W1\'s seal window');
  const view = (db) => { const { attempt_ref: _a, input_digest: _i, prior: _p, digest: _d, ...rest } = db.getAt(bundlePath(db, W1)); return JSON.stringify(SC.canon(rest)); };
  assert.strictEqual(view(A.db), view(B.db), '🔴 DISB-NOT-ACCRUAL: a disbursement never accrues');
});

// ══ BOUNDS (§2.8, §3.2): every once('value') recorded (path, records returned, bytes) ════════════════════════════════════════
function readsOf(db) {
  const reads = []; const ref0 = db.ref.bind(db);
  const wrapQ = (q, p) => new Proxy(q, { get: (t, k) => {
    const v = t[k]; if (typeof v !== 'function') return v;
    if (k === 'once') return async (...a) => { const snap = await v.apply(t, a); const x = snap.val(); reads.push({ p, n: x && typeof x === 'object' ? Object.keys(x).length : 1, b: JSON.stringify(x === undefined ? null : x).length }); return snap; };
    if (['orderByKey', 'orderByChild', 'startAt', 'startAfter', 'endAt', 'endBefore', 'limitToFirst', 'limitToLast', 'equalTo'].includes(k)) return (...a) => wrapQ(v.apply(t, a), p);
    return v.bind(t); } });
  db.ref = (p) => wrapQ(ref0(p), p);
  reads.stop = () => { db.ref = ref0; };
  return reads;
}
// a payee with `weeks` weeks of PAID history (a cash order every week, issued, paid in batches of ≤ 12), then ONE more committed week
async function history(weeks) {
  const w = await issued(); const { c, db } = w;
  // a year outlives the fixture CAI (fecha_limite 2027-06-30, measured: held expired): the owner activates the next range, as in production
  await PW.activateCai(db, c, 'factura', 'v002', PW.SAR({ cai: 'B1B2C3-D4E5F6-A1B2C3-D4E5F6-A1B2C3-D5', range_start: 501, range_end: 1000, fecha_limite: '2028-12-31' }));
  const payNow = async () => { assert.strictEqual((await run(db, c, 'batch', ['--apply', '--plan', planOf(await run(db, c, 'batch', []))])).code, 0, 'premise: reserved'); assert.strictEqual((await confirm(db, c, [], { ref: `DEP${String(++nref).padStart(6, '0')}` })).code, 0, 'premise: paid'); };
  let wk = W; let unpaid = 1; let nref = 0;   // a distinct deposit ref per batch (the op id derives from it)
  const add = async (i) => {
    wk = DL.nextWeek(wk);
    await PW.cashOrder(db, c, `Y${i}`, { at: DL.weekBounds(wk).start + DAY });
    const e = DL.weekBounds(wk).end; await PW.nightly(db, c, e);
    assert.strictEqual((await PW.seal(db, c, wk, e + 5 * H)).outcome, 'committed', `premise: ${wk}`);
    const j = await PW.job(db, c, { rendererV: 'v1' }); assert.ok(j.issued.every((x) => x.outcome === 'issued'), `premise: issued ${wk} ${JSON.stringify(j.issued)}`);
  };
  // the history in batches of ≤ 12; the LAST paid batch is always ONE week (so both measured worlds carry the same last_paid shape)
  for (let i = 1; i < weeks - 1; i++) { await add(i); unpaid += 1; if (unpaid === 12) { await payNow(); unpaid = 0; } }
  if (unpaid) await payNow();
  if (weeks > 1) { await add(weeks - 1); await payNow(); }
  await add(weeks);
  return { ...w, last: wk };
}

test('BUDGET-COMMAND: a command\'s reads with ONE YEAR of paid history equal those with one week (reads, records), and stay ≤ 46', async () => {
  const measure = async (weeks) => {
    const { c, db } = await history(weeks);
    const reads = readsOf(db); const dry = await run(db, c, 'batch', []); reads.stop();
    assert.ok(dry.out.some((x) => x.trim().startsWith('weeks ')), `premise: one payable week (${dry.out.join(' | ')} ${dry.err.join(' | ')})`);
    // the measured week's OWN bundle is that week's content, not history: kept in the path shape, out of the record/byte sums
    const hist = reads.filter((r) => !r.p.startsWith(`${SR.ROOT}/bundle/`));
    const shape = reads.map((r) => r.p.replace(/[0-9a-f]{16,}/g, '<id>').replace(/W\d{4}-\d{2}-\d{2}/g, '<W>'));
    return { reads: reads.length, shape, records: hist.reduce((s, r) => s + r.n, 0), bytes: hist.reduce((s, r) => s + r.b, 0) };
  };
  const one = await measure(1); const year = await measure(52);
  assert.ok(one.reads <= 46, `≤ 46 reads (${one.reads})`);
  // bytes may differ only by the digits of counters (ver, totals): bounded, never growing with history
  assert.deepStrictEqual([year.reads, year.shape, year.records, Math.abs(year.bytes - one.bytes) < 64], [one.reads, one.shape, one.records, true], `🔴 BUDGET-COMMAND (1w ${JSON.stringify(one)} · 1y ${JSON.stringify(year)})`);
});

// ══ READERS (§2.11): getPagos weeks[i].payment + the getStatement «Conciliación» card ═══════════════════════════════════════════
const pagos = (db, c, q = {}) => PW.call(db, c, 'getPagosCore', 'ownerX1', { payee_id: PAYEE, ...q });
const stmt = (db, c, wk) => PW.call(db, c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: wk });
const payOfWeek = async (db, c, wk) => { const r = await pagos(db, c); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); const row = r.body.weeks.find((x) => x.week_id === wk); return row && row.payment; };
const PCAL = require('./pay-calendar');

test('PER-WEEK: before/after a MULTIWEEK payment every week shows its OWN obligation and paid_at; sent = its own; closing(W) = opening(next)', async () => {
  const { c, db, W1 } = await chain({ issueThrough: 'W1', upto: 'W1' });
  const oW = await obligationOf(db, W); const o1 = await obligationOf(db, W1);
  assert.ok(oW > 0 && o1 > 0 && oW !== o1, 'premise: two distinct positive weeks');
  const s1 = (await stmt(db, c, W1)).body.payment;
  assert.deepStrictEqual(s1, { opening_cents: oW, opening_week_id: W, movements_cents: o1, sent: [], closing_cents: oW + o1 }, 'before: W carried into W1');
  assert.strictEqual((await run(db, c, 'batch', ['--apply', '--plan', planOf(await run(db, c, 'batch', []))])).code, 0);
  assert.deepStrictEqual([(await payOfWeek(db, c, W)).state, (await payOfWeek(db, c, W1)).state], ['reserved', 'reserved'], 'reserved');
  assert.strictEqual((await confirm(db, c)).code, 0);
  const at = state(db).last_paid.paid_at;
  assert.deepStrictEqual([await payOfWeek(db, c, W), await payOfWeek(db, c, W1)],
    [{ state: 'paid', obligation_cents: oW, pay_on: PCAL.payOn(W), paid_at: at }, { state: 'paid', obligation_cents: o1, pay_on: PCAL.payOn(W1), paid_at: at }], 'PER-WEEK rows');
  const [a, b] = [(await stmt(db, c, W)).body.payment, (await stmt(db, c, W1)).body.payment];
  assert.deepStrictEqual([a, b], [{ opening_cents: 0, opening_week_id: null, movements_cents: oW, sent: [{ amount_cents: oW, paid_at: at }], closing_cents: 0 },
    { opening_cents: 0, opening_week_id: null, movements_cents: o1, sent: [{ amount_cents: o1, paid_at: at }], closing_cents: 0 }], '🔴 PER-WEEK: sent is each week\'s own');   // kills_with: s7-21
  assert.strictEqual(a.closing_cents, b.opening_cents, 'closing(W) = opening(W1)');
});

test('HELD-SHOWS-RESERVED: a held (and a confirming) batch shows its weeks as reserved to the merchant', async () => {
  for (const mk of [held, confirming]) {
    const { c, db } = await mk();
    assert.strictEqual((await payOfWeek(db, c, W)).state, 'reserved', `🔴 HELD-SHOWS-RESERVED (${state(db).active.state})`);
  }
});

test('UNMARKED-LAST-PAID: paid committed but the marks lost ⇒ the reader shows paid from last_paid', async () => {
  let killMarks = false;
  const w = await reserved({ onTx: (p) => killMarks && p.startsWith(`${PC.ROOT}/${PAYEE}/weeks/`) }); const { c, db } = w;
  killMarks = true; await confirm(db, c); killMarks = false;
  assert.deepStrictEqual([state(db).paid_through, db.getAt(`${PC.ROOT}/${PAYEE}/weeks/${W}`) ?? null], [W, null], 'premise: paid, no mark');
  const r = await pagos(db, c); const row = r.status === 200 ? r.body.weeks.find((x) => x.week_id === W) : null; const p = row ? row.payment : {};
  assert.deepStrictEqual([r.status, p.state, p.paid_at], [200, 'paid', state(db).last_paid.paid_at], '🔴 UNMARKED-LAST-PAID');
});

test('ORPHAN-ARCHIVE: a week mark NOT under paid_through (never paid) is never trusted', async () => {
  const { c, db } = await reserved();
  db.setAt(`${PC.ROOT}/${PAYEE}/weeks/${W}`, { batch_id: 'f'.repeat(32), paid_at: c.t });
  assert.strictEqual((await payOfWeek(db, c, W)).state, 'reserved', '🔴 ORPHAN-ARCHIVE');   // kills_with: s7-38
});

// a reader hook: run `fn` on the reader's Nth read of the payee's chain (the Conciliación's step-2 read)
function onChainRead(db, fn) {
  const CH = PC.CHAIN(PAYEE); const ref0 = db.ref.bind(db); let busy = false;
  db.ref = (p) => { const r = ref0(p); if (p !== CH || busy) return r;
    const wrapQ = (q) => new Proxy(q, { get: (t, k) => { const v = t[k]; if (typeof v !== 'function') return v;
      if (k === 'once') return async (...a) => { const snap = await v.apply(t, a); busy = true; try { await fn(); } finally { busy = false; } return snap; };
      return (...a) => wrapQ(v.apply(t, a)); } });
    return wrapQ(r); };
  return () => { db.ref = ref0; };
}

test('PAY-BETWEEN-READS: a payment lands between the reader\'s state read and its re-read ⇒ it re-reads ⇒ ONE consistent version', async () => {
  const { c, db } = await reserved();
  let n = 0;
  const stop = onChainRead(db, async () => { if (++n === 1) assert.strictEqual((await confirm(db, c)).code, 0, 'premise: paid mid-read'); });
  const r = await stmt(db, c, W); stop();
  const fresh = await stmt(db, c, W);
  assert.deepStrictEqual(r.body.payment, fresh.body.payment, '🔴 PAY-BETWEEN-READS: the answer is the version after the payment');   // kills_with: s7-43
  assert.strictEqual(r.body.payment.sent.length, 1, 'paid');
});

test('MOVED-TWICE: the state moves during both attempts ⇒ 503 busy_retry, never a mixed answer', async () => {
  const { c, db } = await reserved();
  let n = 0;
  const stop = onChainRead(db, async () => {
    n += 1;
    if (n === 1) assert.strictEqual((await cancel(db, c)).code, 0, 'premise: cancelled mid-read');
    if (n === 2) assert.strictEqual((await run(db, c, 'batch', ['--apply', '--plan', planOf(await run(db, c, 'batch', []))])).code, 0, 'premise: reserved again mid-read');
  });
  const r = await stmt(db, c, W); stop();
  assert.deepStrictEqual([r.status, r.body], [503, { error: 'busy_retry' }], '🔴 MOVED-TWICE');
});

test('NEGATIVE-CARRY: an unpaid negative week carries into the next week\'s opening; closing(W3) = opening(W4)', async () => {
  const w = await chain({ refundIn: 'W3', issueThrough: 'W2', upto: 'W2' }); const { c, db } = w;
  assert.strictEqual((await run(db, c, 'batch', ['--apply', '--plan', planOf(await run(db, c, 'batch', []))])).code, 0);
  assert.strictEqual((await confirm(db, c)).code, 0, 'premise: W..W2 paid');
  await w.rest({ issue: 'W3' });
  const W4 = DL.nextWeek(w.W3); const e = DL.weekBounds(W4).end; await PW.nightly(db, c, e);
  assert.strictEqual((await PW.seal(db, c, W4, e + 5 * H)).outcome, 'committed');
  const o3 = await obligationOf(db, w.W3); assert.ok(o3 < 0, 'premise: W3 negative');
  const [a, b] = [(await stmt(db, c, w.W3)).body.payment, (await stmt(db, c, W4)).body.payment];
  assert.deepStrictEqual([a.opening_cents, a.closing_cents, b.opening_cents, b.opening_week_id], [0, o3, o3, w.W3], '🔴 NEGATIVE-CARRY');
});

test('CROSS-BRAND-JOIN / OPENING-SCOPE: the opening sums only weeks < W (never W itself or later), each verified under W\'s admitted rids', async () => {
  const { c, db, W1 } = await chain({ issueThrough: 'W1', upto: 'W1' });
  const oW = await obligationOf(db, W);
  assert.deepStrictEqual([(await stmt(db, c, W)).body.payment.opening_cents, (await stmt(db, c, W1)).body.payment.opening_cents], [0, oW], '🔴 CROSS-BRAND-JOIN: scope < W');   // kills_with: s7-22
});

test('BACKLOG-503: more than 12 unpaid weeks before W ⇒ the Conciliación answers 503, never a partial sum', async () => {
  const { c, db } = await issued();
  let wk = W; for (let i = 0; i < 13; i++) { wk = DL.nextWeek(wk); const e = DL.weekBounds(wk).end; await PW.nightly(db, c, e); await PW.seal(db, c, wk, e + 5 * H); }
  const r = await stmt(db, c, wk);
  assert.deepStrictEqual([r.status, r.body.error], [503, 'unavailable'], '🔴 BACKLOG-503');
});

test('LONG-HISTORY: > 6 weeks page by before_week; every row carries its own payment; closing(W) = opening(next) for every pair', async () => {
  const { c, db, last } = await history(9);
  const p1 = await pagos(db, c); const p2 = await pagos(db, c, { before_week: p1.body.next_before_week });
  const rows = [...p1.body.weeks, ...p2.body.weeks].filter((x) => !x.held);
  assert.deepStrictEqual([rows.length, rows[0].week_id, rows.every((x) => x.payment && x.payment.obligation_cents === x.total_cents)], [10, last, true], 'LONG-HISTORY');
  assert.ok(!p2.body.weeks.some((x) => x.held), 'no held row past the first page');
  const ids = rows.map((x) => x.week_id).reverse();
  for (let i = 0; i + 1 < ids.length; i++) {
    const [a, b] = [(await stmt(db, c, ids[i])).body.payment, (await stmt(db, c, ids[i + 1])).body.payment];
    assert.strictEqual(a.closing_cents, b.opening_cents, `🔴 LONG-HISTORY: closing(${ids[i]}) = opening(${ids[i + 1]})`);
  }
});

test('HELD-ROW: the overdue, uncommitted week after the head shows ONLY on the first page, every money field null (never 0)', async () => {
  const { c, db } = await issued();
  const W1 = DL.nextWeek(W);
  c.t = DL.weekBounds(W1).end + 30 * DAY;   // far past any overdue threshold; W1 never sealed
  assert.ok(SC.overdue(W1, c.t) && !db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W1}`), 'premise: W1 overdue and uncommitted');
  const r = await pagos(db, c);
  const { start, end } = DL.weekBounds(W1);
  assert.deepStrictEqual(r.body.weeks[0], { week_id: W1, range_from: start, range_to: end, held: true, total_cents: null, orders: null, carried_count: null, payment: null },
    '🔴 HELD-ROW: money fields null, never 0');
  assert.deepStrictEqual(r.body.weeks.filter((x) => x.held).length, 1, 'once');
  const p2 = await pagos(db, c, { before_week: W1 });
  assert.ok(!p2.body.weeks.some((x) => x.held), 'never on a later page');
});

test('BUDGET-READ: getPagos and getStatement read the same paths and records with ONE YEAR of paid history as with one week', async () => {
  const measure = async (weeks) => {
    const { c, db, last } = await history(weeks);
    const reads = readsOf(db); const a = await pagos(db, c, { limit: '2' }); const b = await stmt(db, c, last); reads.stop();
    assert.deepStrictEqual([a.status, b.status], [200, 200]);
    const hist = reads.filter((r) => !r.p.startsWith(`${SR.ROOT}/bundle/`));
    return { shape: reads.map((r) => r.p.replace(/[0-9a-f]{16,}/g, '<id>').replace(/W\d{4}-\d{2}-\d{2}/g, '<W>')), records: hist.reduce((s, r) => s + r.n, 0) };
  };
  // baseline = 2 weeks: the chain's FIRST entry lacks one key every later entry has (measured), a property of week one, not of history
  const one = await measure(2); const year = await measure(52);
  assert.deepStrictEqual(year, one, '🔴 BUDGET-READ');
});

test('BANK-MISSING: no current payee record with a bank ⇒ blocked bank_missing, nothing reserved (a boundary injection: appendRev never writes an incomplete bank)', async () => {
  const { c, db } = await issued();
  db.setAt(`${REC.NODE}/${PAYEE}/revs`, null);
  const dry = await run(db, c, 'batch', []);
  assert.ok(dry.out.some((x) => x.includes('blocked bank_missing')), `🔴 BANK-MISSING (${dry.out.join(' | ')} ${dry.err.join(' | ')})`);
  assert.strictEqual(state(db), null, 'nothing written');
});

// ══ CODEX #679 FOLD (advisor 12-05) ══════════════════════════════════════════════════════════════════════════════════════════
// P1 (rule 17): a pending claim's frozen op instruction must BE the frozen batch's disbursement (amount, accounts, payee, batch, its own
// claim time after the paid weeks) — checked BEFORE the op is created or paid_through moves; a mismatch is HELD + alerted, never paid
const TAMPER = [
  ['AMOUNT', (o) => { o.lines = [{ account: 'restaurant_payable', dr: 1 }, { account: 'bank', cr: 1 }]; }],
  ['ACCOUNTS', (o) => { const x = o.lines[0].dr; o.lines = [{ account: 'restaurant_payable', dr: x }, { account: 'cash_at_sherpa', cr: x }]; }],
  ['PAYEE', (o) => { o.payee_id = 'p_' + 'b'.repeat(16); }],
  ['BATCH', (o) => { o.source_ref = 'f'.repeat(32); o.links = { batch_id: 'f'.repeat(32) }; }],
  ['TIME', (o) => { o.recognized_at -= 1; }],                                                   // still after the weeks; ≠ the claim time
  ['BEFORE-WEEKS', (o, cl) => { o.recognized_at = DL.weekBounds(W).start; cl.at = o.recognized_at; }],   // claim time and op agree, before W ended
  ['RID', (o) => { o.rid = 'zz_not_mapped'; }],
];
for (const [name, edit] of TAMPER) {
  test(`CLAIM-INSTRUCTION-BOUND ${name}: a pending claim whose frozen instruction no longer matches the frozen batch ⇒ held instruction_mismatch + alert; no op, paid_through and totals unchanged`, async () => {
    const { c, db } = await confirming();
    const a = state(db).active; const cp = `${PC.ROOT}/${PAYEE}/claims/${a.batch_id}/${a.claim.claim_id}`;
    const cl = db.getAt(cp); edit(cl.op, cl); db.setAt(cp, cl);
    const r = await confirm(db, c); const s = state(db); const h = s.active && s.active.hold;
    const got = [r.code, s.active && s.active.state, h && h.code, db.getAt(`${OPS.NODE}/${a.claim.op_id}`) ?? null, s.paid_through ?? null,
      (s.totals || {}).disbursed_cents || 0, !!db.getAt(`dispatcher_alerts/payout_batch_held_${PAYEE}_${a.batch_id}`)];
    assert.deepStrictEqual(got, [1, 'held', 'instruction_mismatch', null, null, 0, true], `🔴 CLAIM-INSTRUCTION-BOUND ${name} (${JSON.stringify(got)})`);
  });
}

// P2 (§2.8): the merchant reads run the SAME bounded proof inside their version window and answer 503 on any violation
test('READ-CHECK-503: a paid batch whose disbursement op is missing (paid_op_missing) ⇒ getPagos and getStatement answer 503, never paid / sent', async () => {
  const { c, db } = await reserved(); assert.strictEqual((await confirm(db, c)).code, 0, 'premise: paid');
  const before = [(await pagos(db, c)).status, (await stmt(db, c, W)).status];
  db.setAt(`${OPS.NODE}/${state(db).last_paid.op_id}`, null);
  assert.deepStrictEqual(await PC.checkOf(db, PAYEE, state(db)), { ok: false, code: 'paid_op_missing' }, 'premise: the proof sees it');
  const after = [(await pagos(db, c)).status, (await stmt(db, c, W)).status];
  assert.deepStrictEqual([before, after], [[200, 200], [503, 503]], '🔴 READ-CHECK-503');
});

// P2: the claim time and its rid are sampled AFTER the owner's affirmation, immediately before the claim is frozen
test('CLAIM-FRESH-CLOCK-RID: a lower rid becomes effective while the owner answers the prompt ⇒ plan_changed, nothing claimed; with only the clock moved, the claim and its op carry the FRESH time', async () => {
  const { c, db } = await reserved();
  const line = `SENT TO ${state(db).active.bank.last4}`;
  const rec = REC.currentRev(db.getAt(`${REC.NODE}/${PAYEE}/revs`));
  await MAPCORE.appendRev(db, PAYEE, { ...fieldsOf(rec), bank: { ...rec.bank, account_number: '99887766554433' } }, OWNER);
  await MAPCORE.appendMap(db, { rid: 'a_rest', payee: PAYEE, from: c.t + H }, OWNER, () => c.t);   // scheduled: effective in an hour
  const moved = await confirm(db, c, ['--original-account'], { line, onLine: async () => { c.t += 3 * H; } });
  const s1 = state(db);
  const got1 = [moved.code, moved.err.some((l) => l.includes('plan_changed')), s1.active ? s1.active.state : (s1.last_terminal || {}).outcome, s1.active ? s1.active.claim ?? null : 'no active'];
  assert.deepStrictEqual(got1, [1, true, 'reserved', null], `🔴 CLAIM-FRESH-RID (${JSON.stringify(got1)})`);
  let t1 = null;
  const ok = await confirm(db, c, ['--original-account'], { line, onLine: async () => { c.t += H; t1 = c.t; } });
  const lp = state(db).last_paid; const cl = lp ? db.getAt(`${PC.ROOT}/${PAYEE}/claims/${lp.batch_id}/${lp.claim_id}`) : null;
  const got2 = [ok.code, cl && cl.at, cl && cl.op.recognized_at, cl && cl.op.rid];
  assert.deepStrictEqual(got2, [0, t1, t1, 'a_rest'], `🔴 CLAIM-FRESH-CLOCK (${JSON.stringify(got2)})`);
});

// P2: a terminal transition persists its own event (kind, actor, affirmation), so crash recovery writes EXACTLY it
test('RESOLVE-EVENT-RECOVERY: the resolve commits but its event write dies ⇒ the next command (by ANOTHER owner) writes exactly the resolved_not_sent event, with the affirmation and the ORIGINAL actor', async () => {
  let killEv = false;
  const { c, db } = await confirmingWith({ onTx: (p) => killEv && p.startsWith(`${PC.ROOT}/${PAYEE}/events/`) });
  const a = state(db).active;
  killEv = true; await resolve(db, c); killEv = false;
  const lt = state(db).last_terminal; const evPath = `${PC.ROOT}/${PAYEE}/events/${PC.eventKey(lt.ver)}`;
  assert.deepStrictEqual([lt.outcome, db.getAt(evPath) ?? null], ['not_sent', null], 'premise: resolved, its event lost');
  const OTHER = 'otra.duena@example.com'; const o = { owner: OTHER, owners: [OWNER, OTHER] };
  await run(db, c, 'batch', ['--apply', '--plan', planOf(await run(db, c, 'batch', [], o))], o);
  const { at: _at, ...ev } = db.getAt(evPath) || {};
  assert.deepStrictEqual(ev, { kind: 'resolved_not_sent', batch_id: a.batch_id, actor: OWNER.toLowerCase(), affirmation: true }, `🔴 RESOLVE-EVENT-RECOVERY (${JSON.stringify(ev)})`);
});

// §2.7 the DAILY reminder (Codex #679 P2; advisor ruling 12-05, Option A): payouts/held-reminder.js
const HR = require('./held-reminder');
const { hnDate } = require('./pay-calendar');
const MIN = 60000;
const remind = (db, c) => HR.runHeldReminder({ db, clock: () => c.t });
const alertKeys = (db, pre) => Object.keys(db.getAt('dispatcher_alerts') || {}).filter((k) => k.startsWith(pre)).sort();
async function heldWorld() {
  const w = await confirming();
  const r = await confirm(w.db, w.c, [], { ref: 'bac 9999-000.111/2' });
  assert.deepStrictEqual([r.code, state(w.db).active.state, state(w.db).active.hold.code], [1, 'held', 'ref_mismatch'], 'premise: held ref_mismatch');
  return w;
}
for (const [name, make] of [['CONFIRMING', confirming], ['HELD', heldWorld]]) {
  test(`REMINDER-${name}: a ${name.toLowerCase()} batch alerts ONCE per HN day (the op-write failure's own alert shares the id; twice the same day ⇒ one; the next day ⇒ a new one); the run writes only alerts and leaves the state byte-equal; codes and ids only`, async () => {
    const { c, db } = await make();
    const U = `payout_batch_unresolved_${PAYEE}_`;
    const before = JSON.stringify(state(db)); const a = state(db).active;
    const pre = alertKeys(db, U);
    const writes = counted(db);
    await remind(db, c); const day1 = alertKeys(db, U); const first = db.getAt(`dispatcher_alerts/${day1[0]}`);
    c.t += MIN; await remind(db, c); const same = alertKeys(db, U);
    c.t += DAY; await remind(db, c); const next = alertKeys(db, U);
    const last = db.getAt(`dispatcher_alerts/${next[next.length - 1]}`) || {};
    const got = { pre: pre.length, day1: day1.length, same: same.length, firstKept: JSON.stringify(db.getAt(`dispatcher_alerts/${day1[0]}`)) === JSON.stringify(first),
      next: next.length, ids: next.every((k) => k.startsWith(`${U}${a.batch_id}_`)), untouched: JSON.stringify(state(db)) === before,
      onlyAlerts: writes.every((x) => x.startsWith('transaction:dispatcher_alerts/')), keys: Object.keys(first || {}).sort(), code: last.code };
    assert.deepStrictEqual(got, { pre: 1, day1: 1, same: 1, firstKept: true, next: 2, ids: true, untouched: true, onlyAlerts: true,
      keys: ['code', 'created_at', 'payee', 'type'], code: name === 'HELD' ? 'held:ref_mismatch' : 'confirming' }, `🔴 REMINDER-${name} (${JSON.stringify(got)})`);
  });
}
test('REMINDER-CLEAN: a reserved batch, a paid payee and a payee with no batch ⇒ no alert at all; the reads are the stated pages + N (1 page + 1 state)', async () => {
  const worlds = [['reserved', () => reserved()], ['paid', async () => { const w = await reserved(); assert.strictEqual((await confirm(w.db, w.c)).code, 0, 'premise: paid'); return w; }], ['none', () => issued()]];
  const got = [];
  for (const [name, make] of worlds) {
    const { c, db } = await make();
    const reads = []; const ref0 = db.ref.bind(db);
    db.ref = (p) => { const wrap = (q) => new Proxy(q, { get: (t, k) => { const v = t[k]; if (typeof v !== 'function') return v;
      if (k === 'once') return (...x) => { reads.push(p); return v.apply(t, x); }; return (...x) => wrap(v.apply(t, x)); } }); return wrap(ref0(p)); };
    const r = await remind(db, c); db.ref = ref0;
    got.push([name, r.alerted.length, alertKeys(db, 'payout_batch_unresolved_').length + alertKeys(db, 'payout_reminder_').length, reads]);
  }
  const want = worlds.map(([n]) => [n, 0, 0, ['ledger/payout/live_from', `${PC.ROOT}/${PAYEE}/state/active`]]);
  assert.deepStrictEqual(got, want, `🔴 REMINDER-CLEAN (${JSON.stringify(got)})`);
});
test('REMINDER-UNREADABLE: an unreadable state ⇒ its own alert for the day, never silence', async () => {
  let fail = false;
  const { c, db } = await reserved({ readFail: (p) => fail && p === `${PC.ROOT}/${PAYEE}/state/active` });
  fail = true; const r = await remind(db, c); fail = false;
  const al = db.getAt(`dispatcher_alerts/payout_reminder_unreadable_${PAYEE}_${hnDate(c.t)}`) || {};
  assert.deepStrictEqual([r.unreadable, al.code, al.payee], [[PAYEE], 'state_unreadable', PAYEE], '🔴 REMINDER-UNREADABLE');
});
