// Portal «Pagos» Anuncio rows — 3a's REAL statement at the pinned ref: every row is made by 3a's own writers, end to end
// (test/_anuncio-ledger-world bookedWorld: the booking by the real recorder, the switch log by the real config writer, the go-live
// cursor; the real producer; the real nightly + seal; the real refund / waive CLI cores) and read back through the real getStatementCore.
// One source for the pin and the five worlds the Pagos cells read (OWNER-APPROVED 12-12 lines 1–5). Nothing is patched in.
import assert from 'node:assert/strict';
import { s4Snapshot } from './real-backend.mjs';

export const ST_REF = '021520120';   // 3a feat/merit-group-3a M2 step 9 CHECKPOINT (dev pin) — re-pin to the M2 FINAL before the slot
const rq = s4Snapshot(ST_REF, ['xpizza-driver/driver-complete.js', 'xpizza-driver/stack-validity.js']);   // the payouts world loads them (as pagos-s10-world)
const PW = rq('./test/_payouts-world');
const DL = rq('./driver-ledger/ledger-core');
const AM = rq('./marketing/anuncio-model');
const PR = rq('./ledger/anuncio-producer');
const CLI = rq('./tools/payout-anuncio-core');
const { bookedWorld, setSwitch } = rq('./test/_anuncio-ledger-world');
const { at } = rq('./test/_anuncio-world');

const { H, PAYEE } = PW;
export const T0 = at('2026-12-02', 12);
export const W1 = 'W2026-12-07'; export const W2 = DL.nextWeek(W1); export const W3 = DL.nextWeek(W2);
const { start: S1, end: E1 } = AM.weekBounds(W1); const E2 = DL.weekBounds(W2).end; const E3 = DL.weekBounds(W3).end;
const RUN = E1 + 6 * H;
const ID = (c) => `b_${c.repeat(12)}`;
const run = (w, t, inv) => PR.runAnuncioProducer({ db: w.db, now: () => t, invocationId: inv });
async function sealWeek(w, week, end) {
  await PW.nightly(w.db, w.c, end);
  const s = await PW.seal(w.db, w.c, week, end + 5 * H);
  assert.equal(s.outcome, 'committed', `premise: ${week} sealed by the real seal ${JSON.stringify(s)}`.slice(0, 300));
}
async function statementOf(w, week, end) {
  w.c.t = end + 6 * H;
  const s = await PW.call(w.db, w.c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: week });
  assert.equal(s.status, 200, `premise: the statement ${JSON.stringify(s.body)}`.slice(0, 300));
  return s.body;
}
async function posted({ id, free = false }) {
  const w = await bookedWorld({ week: W1, bookAt: T0, id, free });
  w.c.t = RUN; const r = await run(w, RUN, 'inv-1');
  assert.deepEqual(r.weeks, [{ week: W1, result: 'posted' }], `premise: posted by the real producer ${JSON.stringify(r)}`);
  return w;
}
// kind ⇒ { body (the REAL getStatement answer), week (the statement's week), w (the world: its clock for the page) }
export async function anuncioStatement(kind) {
  if (kind === 'charge' || kind === 'comp') {
    const w = await posted({ id: ID(kind === 'comp' ? 'c' : 'p'), free: kind === 'comp' });
    await sealWeek(w, W2, E2);
    return { w, week: W2, body: await statementOf(w, W2, E2) };
  }
  if (kind === 'switch_off') {   // anuncio-decision AD-OFF through the producer: an off moment inside W1 by the REAL config writer
    const w = await bookedWorld({ week: W1, id: ID('s'), bookAt: T0 });
    await setSwitch(w.adb, false, S1 + H); await setSwitch(w.adb, true, S1 + 2 * H); w.carry();
    w.c.t = RUN; const r = await run(w, RUN, 'inv-1');
    assert.deepEqual(r.weeks, [{ week: W1, result: 'posted' }], `premise: posted ${JSON.stringify(r)}`);
    await sealWeek(w, W2, E2);
    return { w, week: W2, body: await statementOf(w, W2, E2) };
  }
  if (kind === 'owner') {        // payout-anuncio-core WV-DECIDE: the bootstrap-week hold, the REAL waive CLI, the next producer run
    const w = await bookedWorld({ week: W1, id: ID('u'), bookAt: T0, switchAt: S1 + 60e3 });
    w.c.t = RUN; await run(w, RUN, 'inv-1');
    w.c.t = RUN + H; const v = await CLI.waive(w.db, ID('u'), { decision: 'tkt-001', reason: 'owner_waive', now: RUN + H });
    assert.equal(v.outcome, 'written', `premise: waived by the real CLI ${JSON.stringify(v)}`);
    w.c.t = RUN + 24 * H; await run(w, RUN + 24 * H, 'inv-2');
    await sealWeek(w, W2, E2);
    return { w, week: W2, body: await statementOf(w, W2, E2) };
  }
  if (kind === 'refund') {       // anuncio-seal SA-REFUND: the charge sealed in W2, the REAL refund CLI in W3, W3 sealed
    const w = await posted({ id: ID('p') });
    await sealWeek(w, W2, E2);
    w.c.t = E2 + 10 * H;
    const rr = await CLI.refund(w.db, ID('p'), { decision: 'tkt-r01', reason: 'owner_refund', now: w.c.t });
    assert.equal(rr.outcome, 'written', `premise: refunded by the real CLI ${JSON.stringify(rr)}`);
    await sealWeek(w, W3, E3);
    return { w, week: W3, body: await statementOf(w, W3, E3) };
  }
  throw new Error(`unknown kind ${kind}`);
}
export const anuncioRow = (body) => (body.adjustments || []).find((a) => a.kind === 'anuncio' || a.kind === 'anuncio_refund') || null;
// the page's reads into the SAME world's real cores (the Pagos view's transport; as pagos-s10-world callIn)
const CORE = { pagosAccess: 'pagosAccessCore', getPagos: 'getPagosCore', getStatement: 'getStatementCore', getStatementOrders: 'getStatementOrdersCore',
  getPagosOrder: 'getPagosOrderCore', getFiscalDoc: 'getFiscalDocCore' };
export async function callIn(w, fn, query, who) {
  if (!CORE[fn]) return null;
  const r = await PW.call(w.db, w.c, CORE[fn], who, query);
  return { status: r.status, body: JSON.parse(JSON.stringify(r.body)) };
}
