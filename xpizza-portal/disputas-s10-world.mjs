// TEST-ONLY — 3a's REAL S10 disputes handlers at S10 FINAL (61f0e8c7b, Codex #711 APPROVED, slot 12-07) for the «Disputas» (U3) cells.
// The functions tree is a git-archive SNAPSHOT of that commit (real-backend.mjs s4Snapshot, approach (A), advisor 11-13): nothing is merged,
// nothing is written in any worktree. Every world is built by the REAL writers, exactly as payouts/dispute.test.js's dworld builds it:
// the orders (createOrder's builder), the delivery (the REAL completion batch) + its attribution (writeDeliveryAttribution), the hosted
// card payment + its refund (the REAL webhook / voidOrRefund), the cancel, the nightly projection and the REAL seal, whose verified W1
// bundle holds the reversals that ARE the charges. Disputes are opened by the REAL openDisputeCore (the owner's token), completed or held
// by the REAL completion / noteInitFailure, awarded by the REAL worker, decided by the REAL decideDisputeCore. Never laxer than the server.
import assert from 'node:assert/strict';
import { s4Snapshot } from './real-backend.mjs';

export const S10_FINAL = '043ad5e55';   // 3a G3 by_name (on asm18 main 9bfd34702: S10 FINAL + NC original_number)
let freq = null;
// + the driver's pure completion builder (and its one import): _payouts-recreate.js loads it from the repo root (the REAL completion batch)
const req = () => (freq || (freq = s4Snapshot(S10_FINAL, ['xpizza-driver/driver-complete.js', 'xpizza-driver/stack-validity.js'])));

// the admins of S10's own cells (dispute.test.js admins()): an independent one, one who also drives, one with a Central record
export const ADMIN = 'adm_indep01', ADMIN_DRV = 'adm_drives01', ADMIN_OPS = 'adm_opsonly1';
const clone = (v) => JSON.parse(JSON.stringify(v));

export async function s10World({ cancels = ['H2'], stampH3 = false, adminName } = {}) {   // adminName: the admin token's `name` claim (G3); absent ⇒ no claim
  const r = req();
  const PW = r('./test/_payouts-world');
  const DL = r('./driver-ledger/ledger-core');
  const SR = r('./ledger/seal-run');
  const DM = r('./payouts/dispute-model');
  const DC = r('./payouts/dispute-core');
  const { writeDeliveryAttribution } = r('./driver-attribution');
  const { PAYEE, W, H, DAY, DRIVER, CENTRAL } = PW;
  const kill = { on: false };
  const killOps = { on: false };   // dispute.test.js POST-CRASH-OP-LOST: the credit's op write dies ⇒ the decision commits, the post is DEFERRED   // dispute.test.js killExisting(): the completion transaction on an EXISTING dispute row dies ⇒ a REAL incomplete open
  let db0 = null;
  const w = await PW.world({
    onTx: (p) => (kill.on && p.startsWith(`${DM.ROOT}/`) && !!db0.getAt(p)) || (killOps.on && p.startsWith('ledger/ops/')),
    setup: async (db, c) => {
      db0 = db;
      await PW.hostedPaid(db, c, 'H1', PW.T0 + 2 * H); await writeDeliveryAttribution(db, 'H1', DRIVER);
      for (const [i, id] of cancels.entries()) await PW.hostedPaid(db, c, id, PW.T0 + (4 + 2 * i) * H);
      await PW.bacSeed(db, `bac_${W}`, [W], PW.END + H);
    } });
  const { c, db } = w;
  if (stampH3) await writeDeliveryAttribution(db, 'H3', DRIVER);
  const W1 = DL.nextWeek(W); const E1 = DL.weekBounds(W1).end;
  for (const [i, id] of cancels.entries()) { await PW.cancel(db, c, id, W1); await PW.refundCard(db, c, id, DL.weekBounds(W1).start + DAY + (2 + i) * H); }
  await PW.refundCard(db, c, 'H1', DL.weekBounds(W1).start + DAY + H);
  await PW.bacSeed(db, `bac_${W1}`, [W1], E1 + H);
  await PW.nightly(db, c, E1);
  assert.equal((await PW.seal(db, c, W1, E1 + 5 * H)).outcome, 'committed', 'premise: W1 committed by the REAL seal');
  const entry = db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${W1}`);
  const b = db.getAt(`${SR.ROOT}/bundle/${PAYEE}/${W1}/${entry.build_id}`);
  const chargeOf = (order) => { const k = Object.keys(b.applications || {}).find((j) => b.applications[j].family === 'reversal' && b.applications[j].order_id === order); assert.ok(k, `premise: a reversal of ${order} in W1`); return k; };
  // the admins, as dispute.test.js admins() writes them; the driver records through the paths independentOf reads
  db.setAt(`platform_admins/${ADMIN}`, true); db.setAt(`platform_admins/${ADMIN_DRV}`, true); db.setAt(`platform_admins/${ADMIN_OPS}`, true);
  db.setAt(`driver_accounts/${ADMIN_DRV}`, { first_name: 'Beto', status: 'active' }); db.setAt(`drivers/${ADMIN_OPS}`, { name: 'Ops', status: 'available' });
  const TOK = { ...PW.TOKENS, [ADMIN]: { uid: ADMIN, ...(adminName !== undefined ? { name: adminName } : {}) }, [ADMIN_DRV]: { uid: ADMIN_DRV }, [ADMIN_OPS]: { uid: ADMIN_OPS }, central: { uid: CENTRAL } };
  const verifyIdToken = async (t) => { if (!TOK[t]) throw new Error('bad'); return TOK[t]; };
  const store = { async stat() { return null; }, async read() { return null; }, async del() { return 'missing'; }, async signPut() { return 'https://signed.invalid/put'; }, async signGet() { return 'https://signed.invalid/get'; } };
  const deps = () => ({ db, verifyIdToken, now: () => c.t, serverClock: async () => () => c.t, checkRateLimit: async () => ({ allowed: true }), store, log: { error() {} } });
  const wdeps = () => ({ db, store, clock: () => c.t });
  const rq = (who, method, x) => ({ method, ...(method === 'GET' ? { query: x || {} } : { body: x }), get: (h) => (String(h).toLowerCase() === 'authorization' && who ? `Bearer ${who}` : undefined) });
  const CORE = { getDisputes: DC.getDisputesCore, getDisputeEvidence: DC.getDisputeEvidenceCore, decideDispute: DC.decideDisputeCore };

  const out = {
    c, db, W1, chargeOf, DC, DM, uid: ADMIN,
    as(uid) { out.uid = uid; },
    // the portal's wire, verbatim: { status, body } from the REAL core (cloned, as JSON crosses the network)
    async call(fn, { method = 'GET', params = {}, body } = {}) {
      const core = CORE[fn]; if (!core) return { status: 404, body: { error: 'not_found' } };
      const r0 = await core(deps(), rq(out.uid, method, method === 'GET' ? params : body));
      return { status: r0.status, body: clone(r0.body) };
    },
    row: (id) => db.getAt(`${DM.ROOT}/${id}`),
    // the REAL open by the owner (eligibility by the §2.1 table: H1 delivered + stamped ⇒ ok; a cancel ⇒ review)
    async open(order = 'H1', x = {}) {
      const r0 = await DC.openDisputeCore(deps(), rq('ownerX1', 'POST', { payee_id: PAYEE, week_id: W1, charge_id: chargeOf(order), reason_code: 'delivered_complete', ...x }));
      assert.equal(r0.status, 200, `premise: opened ${JSON.stringify(r0.body)}`);
      return r0.body.dispute_id;
    },
    // a REAL incomplete open (the completion transaction dies), then optionally HELD (two REAL init failures)
    async openIncomplete(order = 'H1', { held = false } = {}) {
      kill.on = true; let id; try { id = await out.open(order); } finally { kill.on = false; }
      assert.ok(Number.isSafeInteger(out.row(id).init_pending_since) && out.row(id).init_done === undefined, 'premise: a REAL incomplete open');
      if (held) { await DC.noteInitFailure(db, id, () => c.t); await DC.noteInitFailure(db, id, () => c.t); assert.ok(Number.isSafeInteger(out.row(id).init_held_since), 'premise: held'); }
      return id;
    },
    finish: (id) => DC.finishOpen(wdeps(), id),
    // the credit post DEFERRED: fn runs with the op write killed (the decision itself commits)
    async deferPosting(fn) { killOps.on = true; try { return await fn(); } finally { killOps.on = false; } },
    // POST-CONFLICT: another op already holds this dispute's credit id ⇒ the post conflicts (held_conflict_since, never posted)
    conflictPost(id) { const { idOf } = r('./ledger/projector'); db.setAt(`ledger/ops/${idOf('dispute_credit', id)}`, { family: 'dispute_credit', source_ref: 'another' }); },
    worker: () => DC.runDisputeWorker(wdeps()),
    // the REAL worker past the deadline (+ its margin): the SLA award, or — money unverified — the move to review
    async sla(id) { c.t = out.row(id).decide_by + DC.MARGIN_MS; return DC.runDisputeWorker(wdeps()); },
    // dispute.test.js tamper(): still a charge, only the digest catches it ⇒ returns the restore
    tamper(order = 'H1') { const p = `${SR.ROOT}/bundle/${PAYEE}/${W1}/${entry.build_id}/applications/${chargeOf(order)}/delta/food`; const was = db.getAt(p); db.setAt(p, 2 * was); return () => db.setAt(p, was); },
  };
  return out;
}
