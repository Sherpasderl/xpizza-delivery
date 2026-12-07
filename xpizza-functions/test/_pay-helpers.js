'use strict';
// PAYOUTS S7 world + CLI helpers (PLAN-payouts-s7-FINAL), MOVED VERBATIM out of payouts/pay.test.js (S10, advisor ruling 12-05 Q12) so the S10
// S7-* cells (payouts/dispute.test.js) import them instead of copying (rule 4). A PURE MOVE: the bodies below are byte-identical to the
// pay.test.js definitions they replace; pay.test.js imports every one. Not a test file (no node:test cells).
const assert = require('node:assert');
const PW = require('./_payouts-world');
const PC = require('../payouts/pay-core');
const CLI = require('../tools/payout-pay-core');
const OPS = require('../ledger/ops');
const DL = require('../driver-ledger/ledger-core');
const SC = require('../ledger/seal-core');
const SR = require('../ledger/seal-run');

const { PAYEE, OWNER, W, H, DAY, T0 } = PW;
const REF = 'bac 2026-001.234/9';          // a raw deposit reference (normalised: BAC20260012349)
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
// confirming(): a REAL confirm whose op write is killed after the claim ⇒ the batch stays confirming with a REAL claim
async function confirming() {
  let kill = false;
  const w = await reserved({ onTx: (p) => kill && p.startsWith(`${OPS.NODE}/`) });
  kill = true; const r = await confirm(w.db, w.c); kill = false;
  assert.deepStrictEqual([r.code, state(w.db).active.state], [1, 'confirming'], 'premise: confirming');
  return w;
}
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
const bundlePath = (db, wk) => `${SR.ROOT}/bundle/${PAYEE}/${wk}/${db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${wk}/build_id`)}`;
// a whole-chain rewrite (precedent pagos-reads WORKER-ORIGINAL): the manifest edited, the root digest recomputed and the chain re-pointed,
// so the bundle still VERIFIES and only S7's gate can refuse it
function forge(db, wk, edit) {
  const bp = bundlePath(db, wk); const b = db.getAt(bp);
  edit(b); b.digest = SC.rootDigestOf(b); db.setAt(bp, b); db.setAt(`${SR.ROOT}/payees/${PAYEE}/chain/${wk}/digest`, b.digest);
}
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
async function paid() { const w = await reserved(); assert.strictEqual((await confirm(w.db, w.c)).code, 0); return w; }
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

module.exports = { REF, issued, state, counted, run, planOf, amountOf, reserved, confirm, confirming, chain, obligationOf, bundlePath, forge, cancel, held, resolve, confirmingWith, paid, readsOf, history };
