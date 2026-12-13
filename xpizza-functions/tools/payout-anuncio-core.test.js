'use strict';
// PLAN-anuncio-ledger r5 §5 (build step 6) — the owner's Anuncio CLI core, over the REAL records: bookings by the real recorder, holds by the
// real producer, decisions / publications by the same create-once transactions, the next producer run settling the item. Run:
// node tools/payout-anuncio-core.test.js
//   WV-NOHOLD   no open hold ⇒ refused, nothing written (a booking whose money is terminal; an unknown booking)
//   WV-DECIDE   a decide-stage hold (switch_unprovable, the bootstrap week) ⇒ the decision waived_owner; the next run publishes and posts the
//               zero op once, the item closes
//   WV-PUBLISH  a publish-stage hold (attribution_pending) ⇒ the publication closed; the next run drops the item; no op, ever
//   WV-POSTED   the producer's `posted` won first ⇒ refused publication_posted, nothing changes
//   WV-RACE     the producer's posted winner commits between the waive's plan and its write ⇒ refused publication_posted
//   WV-LOSTACK  a second waive (a lost ack; another decision id; a later clock) ⇒ the FIRST record stands, no second write
//   RF-REFUSE   refund only for a charge decision, a posted publication, an EXISTING charge op equal to the committed records, no open item
//   RF-REFUND   the record (create-once) + the op: the exact mirror of the charge, links.original, recognized_at = approved_at; no item left
//   RF-LOSTACK  a second refund (lost ack / another decision id / a later clock) ⇒ the FIRST record, ONE op
//   RF-RACE     two refunds at once with different decision ids ⇒ one record, one op
//   RF-CRASH    a crash between the record and the op ⇒ the next producer run posts the op ONCE and closes the item
//   RF-APPROVED the approval rides the repair item (ONE transaction): a crash before the record ⇒ the producer records THAT approval and
//               posts once; a repair item never expires
//   RF-REPLAY   the charge week replays (its cursor write died) after a refund died before its op ⇒ the refund item survives, posts once
//   RF-RETRY    the owner's retry commits while the producer settles the item ⇒ one record, one op, never stranded
//   RF-LATE     a paused charge worker resumes after a takeover finished the charge and the refund died before its record ⇒ never erased
//   BW-REFUSE   bind-week only on an unresolved source hold, for a booking that EXISTS, names this week and is reserved
//   BW-BIND     bind-week ⇒ the resolution recorded; the next producer run decides + publishes + posts that booking normally, once
//   CW-CLOSE    close-week ⇒ the resolution recorded, no money, ever; a later bind is refused (resolved)
//   WV-CLI      arguments, the owner gate before any client, a DRY RUN writes nothing, value-free output
const assert = require('assert');
const AM = require('../marketing/anuncio-model');
const DL = require('../driver-ledger/ledger-core');
const PW = require('../test/_payouts-world');
const AP = require('../ledger/anuncio-publication');
const PR = require('../ledger/anuncio-producer');
const { idOf } = require('../ledger/projector');
const C = require('./payout-anuncio-core');
const { bookedWorld, RID } = require('../test/_anuncio-ledger-world');
const { at } = require('../test/_anuncio-world');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const { H } = PW;
const T0 = at('2026-12-02', 12); const W1 = 'W2026-12-07';
const { start: S1, end: E1 } = AM.weekBounds(W1);
const ID = (c) => `b_${c.repeat(12)}`;
const RUN = E1 + 6 * H;
const run = (db, t, inv) => PR.runAnuncioProducer({ db, now: () => t, invocationId: inv });
const RF = (db, id, t, decision = 'tkt-r01') => C.refund(db, id, { decision, reason: 'owner_refund', now: t });
const OPS = require('../ledger/ops');
const D = require('../ledger/anuncio-decision');
const charged = async (o = {}) => { const w = await bookedWorld({ week: W1, id: ID('p'), bookAt: T0, ...o }); const r = await run(w.db, RUN, 'inv-1'); return { w, r }; };
const W = (db, id, t, decision = 'tkt-001') => C.waive(db, id, { decision, reason: 'owner_waive', now: t });
const refusedWith = async (p) => { try { await p; return null; } catch (e) { return e && e.code === 'refused' ? e.codes : `threw ${e && e.message}`; } };
const OWNER_INFO = { email: 'owner@example.com', source: 'user_token' };
// a hold made by the REAL producer → the world
async function held(kind) {
  const w = kind === 'decide' ? await bookedWorld({ week: W1, id: ID('u'), bookAt: T0, switchAt: S1 + 60e3 })
    : await bookedWorld({ week: W1, id: ID('u'), bookAt: T0, map: 'p_otro' });
  await run(w.db, RUN, 'inv-1');
  const item = w.db.getAt(`${AP.WORK}/${ID('u')}`);
  assert.deepStrictEqual([item && item.stage, item && item.reason], kind === 'decide' ? ['decide', 'switch_unprovable'] : ['publish', 'attribution_pending'], `premise: the producer's hold ${JSON.stringify(item)}`);
  return w;
}

(async () => {
  await cell('WV-NOHOLD: no open hold ⇒ refused, nothing written', async () => {
    const w = await bookedWorld({ week: W1, id: ID('p'), bookAt: T0 });
    await run(w.db, RUN, 'inv-1');   // charged and posted: the item is closed
    const before = JSON.stringify(w.db.getAt(AP.ROOT));
    assert.deepStrictEqual(await refusedWith(W(w.db, ID('p'), RUN + H)), ['no_hold'], '🔴 WV-NOHOLD: a posted booking has no hold');   // kills_with: wv-any-item
    assert.deepStrictEqual(await refusedWith(W(w.db, ID('z'), RUN + H)), ['no_hold'], 'an unknown booking');
    assert.strictEqual(JSON.stringify(w.db.getAt(AP.ROOT)), before, 'nothing written');
    // an OPEN item with no hold reason (the producer died at the decision write, after creating the item): not a hold ⇒ refused
    const v = await bookedWorld({ week: W1, id: ID('q'), bookAt: T0, onTx: (p) => p === `${AP.DECISIONS}/${ID('q')}` });
    const rr = await run(v.db, RUN, 'inv-1');
    assert.strictEqual(rr.stopped, 'killed', `premise: the decision write dies ${JSON.stringify(rr)}`);
    assert.deepStrictEqual([v.db.getAt(`${AP.WORK}/${ID('q')}`).stage, v.db.getAt(`${AP.WORK}/${ID('q')}`).reason], ['decide', undefined], 'premise: an open item, no reason');
    assert.deepStrictEqual(await refusedWith(W(v.db, ID('q'), RUN + H)), ['no_hold'], '🔴 WV-NOHOLD: an item without a reason is not a hold');
  });
  await cell('WV-DECIDE: a decide-stage hold ⇒ waived_owner; the next run publishes + posts the zero op ONCE, the item closes', async () => {
    const w = await held('decide');
    const r = await W(w.db, ID('u'), RUN + H).catch((e) => ({ error: e.codes }));
    assert.deepStrictEqual([r.stage, r.outcome, w.db.getAt(`${AP.DECISIONS}/${ID('u')}`)], ['decide', 'written',
      { v: 1, booking_id: ID('u'), rid: w.db.getAt(`${AP.WORK}/${ID('u')}`).rid, week: W1, kind: 'waived_owner', gross_cents: 0, net_cents: 0, isv_cents: 0, basis: 'owner', owner_decision_id: 'tkt-001', decided_at: RUN + H }],
      `🔴 WV-DECIDE: the decision ${JSON.stringify(r)}`);   // kills_with: wv-decide-none
    await run(w.db, RUN + 24 * H, 'inv-2');
    const op = w.db.getAt(`ledger/ops/${idOf('anuncio_charge', ID('u'))}`);
    assert.deepStrictEqual([w.db.getAt(`${AP.WORK}/${ID('u')}`), op && op.detail && op.detail.kind, op && op.zero_balance], [null, 'waived_owner', true], `WV-DECIDE: settled by the next run ${JSON.stringify(op)}`);
  });
  await cell('WV-PUBLISH: a publish-stage hold ⇒ the publication closed; the next run drops the item; no op, ever', async () => {
    const w = await held('publish');
    const r = await W(w.db, ID('u'), RUN + H);
    assert.deepStrictEqual([r.stage, r.outcome, w.db.getAt(`${AP.PUB}/${ID('u')}`)], ['publish', 'written', { state: 'closed', owner_decision_id: 'tkt-001', reason: 'owner_waive', at: RUN + H }], `🔴 WV-PUBLISH: closed ${JSON.stringify(r)}`);   // kills_with: wv-publish-none
    await run(w.db, RUN + 24 * H, 'inv-2');
    w.db.setAt(`${AP.ROOT}/live_from/p_otro`, DL.weekBounds(W1).start);   // even once the payee is live
    await run(w.db, RUN + 48 * H, 'inv-3');
    assert.deepStrictEqual([w.db.getAt(`${AP.WORK}/${ID('u')}`), w.db.getAt(`ledger/ops/${idOf('anuncio_charge', ID('u'))}`)], [null, null], '🔴 WV-PUBLISH: the item dropped, no op');
  });
  await cell('WV-POSTED: the producer\'s posted won first ⇒ refused publication_posted, nothing changes', async () => {
    const w = await held('publish');
    w.db.setAt(`${AP.ROOT}/live_from/p_otro`, DL.weekBounds(W1).start);
    const d = w.db.getAt(`${AP.DECISIONS}/${ID('u')}`);
    const p = await AP.proposalFor(w.db, d, RUN + H);   // the producer's own proposal + winner transaction, ahead of the waive
    assert.ok(p.candidate, `premise: proven ${JSON.stringify(p)}`);
    await AP.propose(w.db, ID('u'), p.candidate);
    const before = JSON.stringify(w.db.getAt(AP.ROOT));
    assert.deepStrictEqual(await refusedWith(W(w.db, ID('u'), RUN + 2 * H)), ['publication_posted'], '🔴 WV-POSTED: refused');   // kills_with: wv-posted-ignored
    assert.strictEqual(JSON.stringify(w.db.getAt(AP.ROOT)), before, 'nothing changes');
    const out = [];   // the DRY RUN tells the truth too: the plan refuses, before any write is attempted
    const c = await C.runCli({ argv: ['waive', ID('u'), '--decision', 'tkt-1', '--reason', 'owner_waive'], resolvePrincipalInfo: async () => OWNER_INFO, getDb: () => w.db, serverNow: () => RUN + 2 * H, out: (l) => out.push(l), err: (l) => out.push(l), owners: [OWNER_INFO.email] });
    assert.deepStrictEqual([c, out.some((l) => l.includes('REFUSED — publication_posted'))], [1, true], `🔴 WV-POSTED: the dry run refuses ${out.join(' | ')}`);   // kills_with: wv-posted-ignored
  });
  await cell("WV-RACE: a posted winner lands between the waive's plan and its write ⇒ refused publication_posted, the posted winner stands", async () => {
    let planted = false; let armed = false;
    const posted = { state: 'posted', payee_id: PW.PAYEE, recognized_at: AM.weekBounds(W1).end };
    const w = await bookedWorld({ week: W1, id: ID('u'), bookAt: T0, map: 'p_otro', atTx: async (p, db) => {
      if (!armed || planted || p !== `${AP.PUB}/${ID('u')}`) return;
      planted = true; await AP.propose(db, ID('u'), posted);   // the producer's REAL winner transaction, committed first
    } });
    await run(w.db, RUN, 'inv-1');
    assert.strictEqual((w.db.getAt(`${AP.WORK}/${ID('u')}`) || {}).reason, 'attribution_pending', 'premise: the publish hold');
    armed = true;
    assert.deepStrictEqual(await refusedWith(W(w.db, ID('u'), RUN + H)), ['publication_posted'], '🔴 WV-RACE: refused');
    assert.ok(planted, 'premise: the race ran');
    assert.deepStrictEqual(w.db.getAt(`${AP.PUB}/${ID('u')}`), posted, 'the posted winner stands');
  });
  await cell('WV-LOSTACK: a second waive (lost ack / another decision id / a later clock) ⇒ the FIRST record stands', async () => {
    const w = await held('publish');
    await W(w.db, ID('u'), RUN + H, 'tkt-001');
    const r = await W(w.db, ID('u'), RUN + 3 * H, 'tkt-999');
    assert.deepStrictEqual([r.outcome, r.winner.owner_decision_id, w.db.getAt(`${AP.PUB}/${ID('u')}`).at], ['earlier', 'tkt-001', RUN + H], `🔴 WV-LOSTACK: the first stands ${JSON.stringify(r)}`);
    const v = await held('decide');
    await W(v.db, ID('u'), RUN + H, 'tkt-001');
    assert.deepStrictEqual(await refusedWith(W(v.db, ID('u'), RUN + 3 * H, 'tkt-999')), ['decision_exists'], 'a decided hold: the decision stands (the item settles on the next run)');
  });
  await cell('WV-CLI: arguments; the owner gate BEFORE any client; a DRY RUN writes nothing; value-free output', async () => {
    for (const [argv, code] of [[['charge', ID('u')], 'bad_command'], [['waive', 'nope'], 'bad_booking'], [['waive', ID('u'), '--reason', 'owner_waive'], 'needs_decision'],
      [['waive', ID('u'), '--decision', 'tkt-1'], 'needs_reason'], [['waive', ID('u'), '--decision', 'tkt-1', '--reason', 'Free text!'], 'needs_reason'], [['waive', ID('u'), '--x', '1'], 'unknown_argument']]) {
      assert.strictEqual(C.parseArgs(argv).error, code, `parse ${argv.join(' ')}`);
    }
    let opened = 0; const lines = [];
    const code = await C.runCli({ argv: ['waive', ID('u'), '--decision', 'tkt-1', '--reason', 'owner_waive'], resolvePrincipalInfo: async () => ({ email: 'svc@x.iam.gserviceaccount.com', source: 'user_token' }), getDb: () => { opened += 1; }, err: (l) => lines.push(l), out: (l) => lines.push(l), owners: [OWNER_INFO.email] });
    assert.deepStrictEqual([code, opened], [2, 0], '🔴 WV-CLI: a non-owner is refused before any client');   // kills_with: wv-cli-gate-late
    const w = await held('publish');
    const before = JSON.stringify(w.db.getAt(AP.ROOT)); const out = [];
    const c2 = await C.runCli({ argv: ['waive', ID('u'), '--decision', 'tkt-1', '--reason', 'owner_waive'], resolvePrincipalInfo: async () => OWNER_INFO, getDb: () => w.db, serverNow: () => RUN + H, out: (l) => out.push(l), err: (l) => out.push(l), owners: [OWNER_INFO.email] });
    assert.deepStrictEqual([c2, JSON.stringify(w.db.getAt(AP.ROOT)) === before], [0, true], `🔴 WV-CLI: a dry run writes nothing ${out.join(' | ')}`);   // kills_with: wv-cli-dry-writes
    const c3 = await C.runCli({ argv: ['waive', ID('u'), '--decision', 'tkt-1', '--reason', 'owner_waive', '--apply'], resolvePrincipalInfo: async () => OWNER_INFO, getDb: () => w.db, serverNow: () => RUN + H, out: (l) => out.push(l), err: (l) => out.push(l), owners: [OWNER_INFO.email] });
    assert.deepStrictEqual([c3, w.db.getAt(`${AP.PUB}/${ID('u')}`).state], [0, 'closed'], `apply ${out.join(' | ')}`);
    assert.ok(!out.join(' ').includes(OWNER_INFO.email), 'value-free: no email');
  });
  await cell('RF-REFUSE: only a charge, posted, with its EXISTING op equal to the committed records, and no open item', async () => {
    const z = await bookedWorld({ week: W1, id: ID('c'), bookAt: T0, free: true }); await run(z.db, RUN, 'inv-1');
    assert.deepStrictEqual(await refusedWith(RF(z.db, ID('c'), RUN + H)), ['not_a_charge'], '🔴 RF-REFUSE: a zero kind has nothing to refund');   // kills_with: rf-any-kind
    const h = await held('publish');
    assert.deepStrictEqual(await refusedWith(RF(h.db, ID('u'), RUN + H)), ['not_posted'], '🔴 RF-REFUSE: not posted');   // kills_with: rf-unposted
    // the producer died after the publication, before the charge op ⇒ no op yet
    const opPath = `ledger/ops/${idOf('anuncio_charge', ID('p'))}`;
    const a = await charged({ onTx: (p) => p === opPath });
    assert.ok(a.w.db.getAt(`${AP.PUB}/${ID('p')}`) && !a.w.db.getAt(opPath), `premise: posted, no op ${JSON.stringify(a.r)}`);
    const before = JSON.stringify(a.w.db.getAt(AP.ROOT));
    assert.deepStrictEqual(await refusedWith(RF(a.w.db, ID('p'), RUN + H)), ['charge_op_missing'], '🔴 RF-REFUSE: the charge op must EXIST');   // kills_with: rf-no-op-check
    assert.strictEqual(JSON.stringify(a.w.db.getAt(AP.ROOT)), before, 'nothing written');
    // the producer died after the op, before the item delete ⇒ the item is still open
    let kill = true; const b = await charged({ atTx: (p, db) => { if (kill && p === `${AP.WORK}/${ID('p')}` && db.getAt(opPath)) throw Object.assign(new Error('killed'), { code: 'killed' }); } });
    assert.ok(b.w.db.getAt(opPath) && b.w.db.getAt(`${AP.WORK}/${ID('p')}`), `premise: op + open item ${JSON.stringify(b.r)}`);
    kill = false;
    assert.deepStrictEqual(await refusedWith(RF(b.w.db, ID('p'), RUN + H)), ['work_open'], '🔴 RF-REFUSE: an open item waits for the producer');   // kills_with: rf-work-open
    const out = [];   // the DRY RUN tells the truth too
    const c = await C.runCli({ argv: ['refund', ID('p'), '--decision', 'tkt-r01', '--reason', 'owner_refund'], resolvePrincipalInfo: async () => OWNER_INFO, getDb: () => b.w.db, serverNow: () => RUN + H, out: (l) => out.push(l), err: (l) => out.push(l), owners: [OWNER_INFO.email] });
    assert.deepStrictEqual([c, out.some((l) => l.includes('REFUSED — work_open'))], [1, true], `🔴 RF-REFUSE: the dry run refuses an open item ${out.join(' | ')}`);   // kills_with: rf-work-open
  });
  await cell('RF-REFUND: the record + the op (the charge\'s exact mirror, links.original, recognized_at = approved_at); no item left', async () => {
    const { w } = await charged();
    const r = await RF(w.db, ID('p'), RUN + 30 * H).catch((e) => ({ error: e.codes }));
    const rec = w.db.getAt(`${AP.ROOT}/anuncio_refunds/${ID('p')}`);
    assert.deepStrictEqual([r.outcome, rec], ['written', { booking_id: ID('p'), owner_decision_id: 'tkt-r01', reason: 'owner_refund', approved_at: RUN + 30 * H }], `🔴 RF-REFUND: the record ${JSON.stringify(r)}`);   // kills_with: rf-no-record
    const op = w.db.getAt(`ledger/ops/${idOf('anuncio_refund', ID('p'))}`);
    const { recorded_at: _ra, ...body } = op || {};
    assert.deepStrictEqual(body, { family: 'anuncio_refund', payee_id: PW.PAYEE, rid: w.db.getAt(`${AP.DECISIONS}/${ID('p')}`).rid, recognized_at: RUN + 30 * H, source_ref: ID('p'), links: { original: idOf('anuncio_charge', ID('p')) },
      detail: { kind: 'refund', week: W1, booking_id: ID('p'), gross_cents: 45000, net_cents: 39130, isv_cents: 5870 },
      lines: [{ account: 'anuncio_revenue', dr: 39130 }, { account: 'isv_payable', dr: 5870 }, { account: 'restaurant_payable', cr: 45000 }] }, `🔴 RF-REFUND: the op ${JSON.stringify(op)}`);   // kills_with: rf-no-op
    assert.strictEqual(w.db.getAt(`${AP.REFUND_WORK}/${ID('p')}`), null, '🔴 RF-REFUND: no item left');   // kills_with: rf-item-left
  });
  await cell('RF-LOSTACK + RF-RACE: a second refund ⇒ the FIRST record, ONE op; two at once ⇒ one record, one op', async () => {
    const { w } = await charged();
    await RF(w.db, ID('p'), RUN + 30 * H, 'tkt-r01');
    const r2 = await RF(w.db, ID('p'), RUN + 40 * H, 'tkt-r99').catch((e) => ({ error: e.codes }));
    assert.deepStrictEqual([r2.outcome, w.db.getAt(`${AP.ROOT}/anuncio_refunds/${ID('p')}`).owner_decision_id, w.db.getAt(`ledger/ops/${idOf('anuncio_refund', ID('p'))}`).recognized_at], ['earlier', 'tkt-r01', RUN + 30 * H], `🔴 RF-LOSTACK: the first stands ${JSON.stringify(r2)}`);   // kills_with: rf-record-overwrite
    const v = await charged();
    const both = await Promise.all([RF(v.w.db, ID('p'), RUN + 30 * H, 'tkt-a'), RF(v.w.db, ID('p'), RUN + 31 * H, 'tkt-b')].map((p) => p.catch((e) => ({ error: e.codes }))));
    const rec = v.w.db.getAt(`${AP.ROOT}/anuncio_refunds/${ID('p')}`); const op = v.w.db.getAt(`ledger/ops/${idOf('anuncio_refund', ID('p'))}`);
    assert.deepStrictEqual([both.filter((x) => x.outcome === 'written').length, op && op.recognized_at], [1, rec.approved_at], `RF-RACE: one record, one op ${JSON.stringify(both)}`);
  });
  await cell('RF-CRASH: a crash between the record and the op ⇒ the next producer run posts the op ONCE and closes the item', async () => {
    const refundOp = `ledger/ops/${idOf('anuncio_refund', ID('p'))}`;
    let kill = true; const { w } = await charged({ onTx: (p) => kill && p === refundOp });
    await assert.rejects(RF(w.db, ID('p'), RUN + 30 * H), /killed/, 'premise: the refund op write dies');
    assert.deepStrictEqual([!!w.db.getAt(`${AP.ROOT}/anuncio_refunds/${ID('p')}`), w.db.getAt(`${AP.REFUND_WORK}/${ID('p')}`) && !!w.db.getAt(`${AP.REFUND_WORK}/${ID('p')}`).approval, w.db.getAt(refundOp)], [true, true, null], 'premise: the record + its repair item, no op');
    kill = false;
    const r = await run(w.db, RUN + 48 * H, 'inv-2');
    const op = w.db.getAt(refundOp);
    assert.deepStrictEqual([r.work.posted, op && op.recognized_at, w.db.getAt(`${AP.REFUND_WORK}/${ID('p')}`)], [1, RUN + 30 * H, null], `🔴 RF-CRASH: posted once by the producer ${JSON.stringify(r)}`);   // kills_with: rf-no-repair
    await run(w.db, RUN + 72 * H, 'inv-3');
    assert.strictEqual(w.db.getAt(refundOp).recognized_at, RUN + 30 * H, 'once');
  });
  await cell('RF-APPROVED: the approval rides the repair item ⇒ a crash before the record: the next run records THAT approval and posts ONCE; never an expiry', async () => {
    const recPath = `${AP.REFUNDS}/${ID('p')}`; const refundOp = `ledger/ops/${idOf('anuncio_refund', ID('p'))}`;
    let kill = true; const { w } = await charged({ onTx: (p) => kill && p === recPath });
    await assert.rejects(RF(w.db, ID('p'), RUN + 30 * H), /killed/, 'premise: the record write dies');
    kill = false;
    assert.strictEqual(w.db.getAt(`${AP.REFUND_WORK}/${ID('p')}`).approval.owner_decision_id, 'tkt-r01', 'premise: the repair item carries the approval, no record');
    const r = await run(w.db, RUN + 30 * H + 10 * 60e3, 'inv-2');
    const rec = w.db.getAt(recPath); const op = w.db.getAt(refundOp);
    assert.deepStrictEqual([rec, op && op.recognized_at, w.db.getAt(`${AP.REFUND_WORK}/${ID('p')}`) ?? null],
      [{ booking_id: ID('p'), owner_decision_id: 'tkt-r01', reason: 'owner_refund', approved_at: RUN + 30 * H }, RUN + 30 * H, null], `🔴 RF-APPROVED: the committed approval is posted ${JSON.stringify(r)}`);   // kills_with: rf-item-no-approval
    await run(w.db, RUN + 60 * H, 'inv-3');
    assert.strictEqual(w.db.getAt(refundOp).recognized_at, RUN + 30 * H, 'once');
  });
  await cell('RF-REPLAY: the charge week replays (its cursor write died) after a refund died before its op ⇒ the refund item survives; the refund posts ONCE', async () => {
    const refundOp = `ledger/ops/${idOf('anuncio_refund', ID('p'))}`;
    let killCursor = true; let killRefund = false;
    const w = await bookedWorld({ week: W1, id: ID('p'), bookAt: T0, onTx: (p) => (killCursor && p === PR.CURSOR) || (killRefund && p === refundOp) });
    await assert.rejects(run(w.db, RUN, 'inv-1'), /killed/, 'premise: the cursor write dies after the charge posted');
    killCursor = false;
    assert.ok(w.db.getAt(`ledger/ops/${idOf('anuncio_charge', ID('p'))}`) && (w.db.getAt(`${AP.WORK}/${ID('p')}`) ?? null) === null && w.db.getAt(PR.CURSOR).week === W1, 'premise: charged, item closed, the cursor still at W1');
    killRefund = true;
    await assert.rejects(RF(w.db, ID('p'), RUN + 30 * H), /killed/, 'premise: the refund op write dies');
    killRefund = false;
    assert.strictEqual((w.db.getAt(`${AP.REFUND_WORK}/${ID('p')}`) || {}).approval && true, true, 'premise: the repair item');
    const r = await run(w.db, RUN + 48 * H, 'inv-2');
    const op = w.db.getAt(refundOp);
    assert.deepStrictEqual([op && op.recognized_at, w.db.getAt(`${AP.REFUND_WORK}/${ID('p')}`) ?? null, w.db.getAt(PR.CURSOR).week], [RUN + 30 * H, null, DL.nextWeek(W1)], `🔴 RF-REPLAY: the replay never drops the refund item ${JSON.stringify(r)}`);   // kills_with: rf-shared-node
  });
  await cell("RF-RETRY: the owner's retry commits while the producer settles the repair item (the first attempt died before its record) ⇒ ONE record, ONE op, never lost", async () => {
    const recPath = `${AP.REFUNDS}/${ID('p')}`; const refundOp = `ledger/ops/${idOf('anuncio_refund', ID('p'))}`; const workPath = `${AP.REFUND_WORK}/${ID('p')}`;
    let killRec = false; let killOp = false; let armed = false; let planted = false;
    const w = await bookedWorld({ week: W1, id: ID('p'), bookAt: T0, onTx: (p) => (killRec && p === recPath) || (killOp && p === refundOp), atTx: async (p, db) => {
      if (!armed || planted || p !== workPath) return;
      planted = true; killOp = true;   // the owner's REAL retry: its approval commits, it dies before its op
      await RF(db, ID('p'), RUN + 40 * H, 'tkt-r02').catch(() => null);
      killOp = false;
    } });
    await run(w.db, RUN, 'inv-1');
    killRec = true;
    await assert.rejects(RF(w.db, ID('p'), RUN + 30 * H), /killed/, 'premise: the first attempt dies at its record');
    killRec = false; armed = true;
    await run(w.db, RUN + 33 * H, 'inv-2');
    assert.ok(planted, 'premise: the race ran');
    await run(w.db, RUN + 60 * H, 'inv-3'); await run(w.db, RUN + 90 * H, 'inv-4');
    const rec = w.db.getAt(recPath); const op = w.db.getAt(refundOp);
    assert.deepStrictEqual([!!rec, !!op && !!rec && op.recognized_at === rec.approved_at, w.db.getAt(workPath) ?? null], [true, true, null], `🔴 RF-RETRY: the approval is never stranded ${JSON.stringify({ rec, op: !!op })}`);   // kills_with: rf-expiry-race
  });
  await cell("RF-LATE: a paused charge worker resumes after a takeover finished the charge and the owner's refund died before its record ⇒ the approval is never erased; the refund posts ONCE", async () => {
    const recPath = `${AP.REFUNDS}/${ID('p')}`; const refundOp = `ledger/ops/${idOf('anuncio_refund', ID('p'))}`;
    let killRec = false; let paused = false; let planted = false;
    const w = await bookedWorld({ week: W1, id: ID('p'), bookAt: T0, onTx: (p) => killRec && p === recPath, atTx: async (p, db) => {
      if (!paused || planted || p !== `${AP.WORK}/${ID('p')}`) return;
      planted = true;   // worker A paused before its first work transaction: B takes over and finishes the charge, the owner refunds
      const b = await run(db, RUN + PR.LEASE_MS + 60e3, 'inv-B');
      assert.ok(db.getAt(`ledger/ops/${idOf('anuncio_charge', ID('p'))}`), `premise: B posted the charge ${JSON.stringify(b)}`);
      killRec = true;
      await assert.rejects(RF(db, ID('p'), RUN + PR.LEASE_MS + 2 * 60e3), /killed/, 'premise: the refund dies before its record');
      killRec = false;
    } });
    paused = true;
    await run(w.db, RUN, 'inv-A').catch(() => null);   // A resumes on its stale incarnation
    assert.ok(planted, 'premise: the interleaving ran');
    await run(w.db, RUN + 48 * H, 'inv-2'); await run(w.db, RUN + 72 * H, 'inv-3');
    const rec = w.db.getAt(recPath); const op = w.db.getAt(refundOp);
    assert.deepStrictEqual([rec && rec.owner_decision_id, op && rec && op.recognized_at === rec.approved_at], ['tkt-r01', true], `🔴 RF-LATE: the approval survives a late charge worker ${JSON.stringify({ rec, op: !!op })}`);   // kills_with: rf-shared-node
  });
  // a source hold made by the REAL producer over a malformed slot (PR-SOURCE's anomaly), the real booking intact
  async function sourceHeld() {
    const w = await bookedWorld({ week: W1, id: ID('p'), bookAt: T0 });
    w.db.setAt(`anuncio_slots/${W1}`, { rid: RID });
    const r0 = await run(w.db, RUN, 'inv-1');
    assert.deepStrictEqual(r0.weeks, [{ week: W1, result: 'source_hold' }], `premise: the source hold ${JSON.stringify(r0)}`);
    return w;
  }
  const BW = (db, week, t, o = {}) => C.bindWeek(db, week, { booking: ID('p'), rid: RID, decision: 'tkt-b01', reason: 'owner_bind', now: t, ...o });
  const CW = (db, week, t) => C.closeWeek(db, week, { decision: 'tkt-c01', reason: 'owner_close', now: t });
  await cell('BW-REFUSE: only an unresolved source hold, a booking that exists, names the week and is reserved', async () => {
    const ok = await bookedWorld({ week: W1, id: ID('p'), bookAt: T0 }); await run(ok.db, RUN, 'inv-1');
    assert.deepStrictEqual(await refusedWith(BW(ok.db, W1, RUN + H)), ['no_source_hold'], 'no hold');
    const w = await sourceHeld();
    assert.deepStrictEqual(await refusedWith(BW(w.db, W1, RUN + H, { booking: ID('z') })), ['booking_not_bindable'], '🔴 BW-REFUSE: an unknown booking');   // kills_with: bw-any-booking
    assert.deepStrictEqual(await refusedWith(BW(w.db, DL.nextWeek(W1), RUN + H)), ['no_source_hold'], '🔴 BW-REFUSE: another week — no hold is reported first');   // kills_with: bw-no-hold-check
    const g = w.db.getAt(`anuncio_bookings/${RID}/${ID('p')}`);
    w.db.setAt(`anuncio_bookings/${RID}/${ID('p')}/state`, 'cancelled');
    assert.deepStrictEqual(await refusedWith(BW(w.db, W1, RUN + H)), ['booking_not_bindable'], '🔴 BW-REFUSE: a cancelled booking');   // kills_with: bw-any-state
    w.db.setAt(`anuncio_bookings/${RID}/${ID('p')}`, g);
    assert.ok(!w.db.getAt(`${PR.SRC}/${W1}`).resolution, 'nothing written');
  });
  await cell('BW-BIND: the resolution recorded; the next run decides + publishes + posts that booking once', async () => {
    const w = await sourceHeld();
    const r = await BW(w.db, W1, RUN + H).catch((e) => ({ error: e.codes }));
    assert.deepStrictEqual([r.outcome, w.db.getAt(`${PR.SRC}/${W1}`).resolution], ['written', { kind: 'bind', booking_id: ID('p'), rid: RID, owner_decision_id: 'tkt-b01', reason: 'owner_bind', at: RUN + H }], `🔴 BW-BIND: the resolution ${JSON.stringify(r)}`);   // kills_with: bw-no-write
    await run(w.db, RUN + 24 * H, 'inv-2');
    const op = w.db.getAt(`ledger/ops/${idOf('anuncio_charge', ID('p'))}`);
    assert.deepStrictEqual([op && op.detail.kind, op && op.detail.gross_cents, w.db.getAt(`${AP.WORK}/${ID('p')}`), w.db.getAt(`${PR.SRC}/${W1}`).applied], ['charge', 45000, null, true], `🔴 BW-BIND: decided + posted by the producer ${JSON.stringify(op)}`);   // kills_with: bw-no-apply
    await run(w.db, RUN + 48 * H, 'inv-3');
    assert.strictEqual(w.db.getAt(`${AP.WORK}/${ID('p')}`), null, 'once: no item re-created');
    assert.deepStrictEqual(await refusedWith(BW(w.db, W1, RUN + 50 * H)), ['resolved'], 'a resolved hold is never re-bound');
  });
  await cell('CW-CLOSE: the resolution recorded, no money ever; a later bind is refused', async () => {
    const w = await sourceHeld();
    const r = await CW(w.db, W1, RUN + H).catch((e) => ({ error: e.codes }));
    assert.deepStrictEqual([r.outcome, w.db.getAt(`${PR.SRC}/${W1}`).resolution], ['written', { kind: 'close', owner_decision_id: 'tkt-c01', reason: 'owner_close', at: RUN + H }], `🔴 CW-CLOSE: the resolution ${JSON.stringify(r)}`);   // kills_with: cw-no-write
    await run(w.db, RUN + 24 * H, 'inv-2');
    assert.deepStrictEqual([w.db.getAt(`${AP.WORK}/${ID('p')}`), w.db.getAt(`${AP.DECISIONS}/${ID('p')}`)], [null, null], 'CW-CLOSE: no money');
    assert.deepStrictEqual(await refusedWith(BW(w.db, W1, RUN + 30 * H)), ['resolved'], '🔴 CW-CLOSE: a later bind is refused');   // kills_with: bw-rebind
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`payout-anuncio-core: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
