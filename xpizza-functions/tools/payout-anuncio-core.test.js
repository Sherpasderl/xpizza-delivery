'use strict';
// PLAN-anuncio-ledger r5 §5 (build step 6) — the owner's Anuncio CLI core, over the REAL records: bookings by the real recorder, holds by the
// real producer, decisions / publications by the same create-once transactions, the next producer run settling the item. Run:
// node tools/payout-anuncio-core.test.js
//   WV-NOHOLD   no open hold ⇒ refused, nothing written (a booking whose money is terminal; an unknown booking)
//   WV-DECIDE   a decide-stage hold (switch_unprovable, the bootstrap week) ⇒ the decision waived_owner; the next run publishes and posts the
//               zero op once, the item closes
//   WV-PUBLISH  a publish-stage hold (attribution_pending) ⇒ the publication closed; the next run drops the item; no op, ever
//   WV-POSTED   the producer's `posted` won first ⇒ refused publication_posted, nothing changes
//   WV-LOSTACK  a second waive (a lost ack; another decision id; a later clock) ⇒ the FIRST record stands, no second write
//   WV-CLI      arguments, the owner gate before any client, a DRY RUN writes nothing, value-free output
const assert = require('assert');
const AM = require('../marketing/anuncio-model');
const DL = require('../driver-ledger/ledger-core');
const PW = require('../test/_payouts-world');
const AP = require('../ledger/anuncio-publication');
const PR = require('../ledger/anuncio-producer');
const { idOf } = require('../ledger/projector');
const C = require('./payout-anuncio-core');
const { bookedWorld } = require('../test/_anuncio-ledger-world');
const { at } = require('../test/_anuncio-world');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const { H } = PW;
const T0 = at('2026-12-02', 12); const W1 = 'W2026-12-07';
const { start: S1, end: E1 } = AM.weekBounds(W1);
const ID = (c) => `b_${c.repeat(12)}`;
const RUN = E1 + 6 * H;
const run = (db, t, inv) => PR.runAnuncioProducer({ db, now: () => t, invocationId: inv });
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
    assert.deepStrictEqual([w.db.getAt(`${AP.WORK}/${ID('u')}`), op && op.detail && op.detail.kind, op && op.zero_balance], [null, 'waived_owner', true], `🔴 WV-DECIDE: settled by the next run ${JSON.stringify(op)}`);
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
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`payout-anuncio-core: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
