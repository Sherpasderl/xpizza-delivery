'use strict';
// PLAN-anuncio-ledger r5 §4 (build step 4b) — the Anuncio ops through the REAL seal: the booking by the real recorder, the op by the real
// producer, the week by the real nightly + seal (test/_anuncio-ledger-world.js), the bundle read back as STORED. Run: node ledger/anuncio-seal.test.js
//   SA-CHARGE   a posted charge (recognized at W1's end, recorded after W1's seal) is stated by INCLUSION in the next seal (W2):
//               component anuncio = −gross, the obligation moves by −gross, the checkpoint carries fiscal_key + the signed fiscal net / ISV,
//               the application names the booking; the bundle is an SDK fixed point; W3 never restates it
//   SA-PAGOS    getStatement draws them: { kind: 'anuncio', amount_cents, anuncio: { week, gross_cents, zero? } } (the fixed row shape + one field)
//   SA-FACTURA  step 5 (r5 §6): the charge's net / ISV on the week's factura (an anuncio section, manifest v2), its fis record by key,
//               getFiscalDoc returns the section; a v1 week and a zero kind are unchanged
//   SA-REFUND   step 6 (r2 §4.2 per-key discovery): a refund by the real CLI weeks after the charge ⇒ +gross by inclusion, the signed fiscal,
//               an NC against the charge's factura with the anuncio section (the charge's checkpoint + fis record loaded BY KEY), the Pagos row
//   SC-COMP     SHARED with rewards r4 §6 step 5: a comp booking with hidden days (the real day writer) ⇒ ONE zero op, no debit, no
//               hidden-day credit, retries create once; the seal lists it at L 0, nothing invoiced
//   SC-PAID     SHARED: a paid booking with hidden days ⇒ the full price, no credit
//   SA-ZERO     a zero kind (the merit comp) is listed ONCE (an application with no delta, a checkpoint with no comp), never again; no money
const assert = require('assert');
const AM = require('../marketing/anuncio-model');
const DL = require('../driver-ledger/ledger-core');
const PW = require('../test/_payouts-world');
const SR = require('./seal-run');
const PR = require('./anuncio-producer');
const { idOf } = require('./projector');
const SC = require('./seal-core');
const PCORE = require('../payouts/pay-core');
const CLI = require('../tools/payout-anuncio-core');
const A = require('../marketing/anuncio-core');
const { rtdb } = require('../test/_rtdb-serialize');
const { bookedWorld, RID } = require('../test/_anuncio-ledger-world');
const { at } = require('../test/_anuncio-world');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const { H, PAYEE } = PW;
const T0 = at('2026-12-02', 12); const W1 = 'W2026-12-07'; const W2 = DL.nextWeek(W1); const W3 = DL.nextWeek(W2);
const E1 = AM.weekBounds(W1).end; const E2 = DL.weekBounds(W2).end; const E3 = DL.weekBounds(W3).end;
const ID = (c) => `b_${c.repeat(12)}`;
const bundleOf = (db, week) => { const e = db.getAt(`${SR.ROOT}/payees/${PAYEE}/chain/${week}`); return e ? db.getAt(`${SR.ROOT}/bundle/${PAYEE}/${week}/${e.build_id}`) : null; };
async function sealWeek(w, week, end, { nightly = true } = {}) {
  if (nightly) await PW.nightly(w.db, w.c, end);
  const s = await PW.seal(w.db, w.c, week, end + 5 * H);
  assert.strictEqual(s.outcome, 'committed', `premise: ${week} sealed by the real seal ${JSON.stringify(s)}`);
  return bundleOf(w.db, week);
}
// at: the producer's run (and so the op's recorded_at, the db's clock) — default 6 h after W1 closed
async function posted({ free = false, id, at: t = E1 + 6 * H } = {}) {
  const w = await bookedWorld({ week: W1, id, bookAt: T0, free });
  w.c.t = t;
  const r = await PR.runAnuncioProducer({ db: w.db, now: () => t, invocationId: 'inv-1' });
  assert.deepStrictEqual(r.weeks, [{ week: W1, result: 'posted' }], `premise: posted by the real producer ${JSON.stringify(r)}`);
  return w;
}

(async () => {
  await cell('SA-CHARGE: stated by inclusion in the next seal — anuncio −gross, the obligation, the fiscal checkpoint; never restated', async () => {
    const w = await posted({ id: ID('p') });
    const opId = idOf('anuncio_charge', ID('p'));
    const b2 = await sealWeek(w, W2, E2);
    assert.deepStrictEqual(b2.applications && b2.applications[opId], { rid: RID, src: 'o', family: 'anuncio_charge', delta: { anuncio: -45000 }, anuncio: { kind: 'charge', week: W1, booking_id: ID('p') }, fiscal_key: `anuncio:${ID('p')}`, fiscal: { net: 39130, isv: 5870 } }, `🔴 SA-CHARGE: the application ${JSON.stringify(b2.applications)}`);   // kills_with: sa-not-payee-level
    assert.strictEqual(b2.obligation_cents, -45000, '🔴 SA-CHARGE: the obligation moves by −gross (no orders in W2)');   // kills_with: sa-anuncio-not-rp
    assert.deepStrictEqual(b2.ckpt_after[opId], { payee_id: PAYEE, src: 'o', comp: { anuncio: -45000 }, fiscal_key: `anuncio:${ID('p')}`, fiscal: { net: 39130, isv: 5870 }, through_week: W2 }, `🔴 SA-CHARGE: the checkpoint ${JSON.stringify(b2.ckpt_after[opId])}`);
    assert.deepStrictEqual(rtdb(b2), b2, 'the bundle is an SDK fixed point');
    const b3 = await sealWeek(w, W3, E3);
    assert.strictEqual((b3.applications || {})[opId], undefined, '🔴 SA-CHARGE: W3 never restates it');
  });
  await cell('SA-ZERO: a zero kind is listed ONCE (no delta, no comp) — also when the next seal\'s 10-min overlap re-discovers it; no money', async () => {
    // recorded 5 min before W2's seal ⇒ inside W3's overlap window [W2.sealed_at − 10 min, …): the next seal SEES it again
    const w0 = await bookedWorld({ week: W1, id: ID('c'), bookAt: T0, free: true });
    await PW.nightly(w0.db, w0.c, E2);
    w0.c.t = E2 + 5 * H - 5 * 60000;
    const r0 = await PR.runAnuncioProducer({ db: w0.db, now: () => w0.c.t, invocationId: 'inv-1' });
    assert.deepStrictEqual(r0.weeks[0], { week: W1, result: 'posted' }, `premise: posted ${JSON.stringify(r0)}`);   // W2 is closed too (no slot ⇒ none)
    const w = w0;
    const opId = idOf('anuncio_charge', ID('c'));
    const b2 = await sealWeek(w, W2, E2, { nightly: false });
    assert.deepStrictEqual([b2.applications && b2.applications[opId], b2.ckpt_after && b2.ckpt_after[opId], b2.obligation_cents],
      [{ rid: RID, src: 'o', family: 'anuncio_charge', anuncio: { kind: 'zero_comp', week: W1, booking_id: ID('c') } }, { payee_id: PAYEE, src: 'o', through_week: W2 }, 0], `🔴 SA-ZERO: listed once ${JSON.stringify(b2)}`.slice(0, 600));   // kills_with: sa-zero-not-listed
    const b3 = await sealWeek(w, W3, E3);
    assert.strictEqual((b3.applications || {})[opId], undefined, '🔴 SA-ZERO: never listed again');   // kills_with: sa-zero-relisted
  });
  await cell('SA-PAGOS: the statement\'s Anuncio rows — a charge (kind anuncio, −gross) and a zero kind (L 0, zero: comp); the split still sums', async () => {
    const w = await posted({ id: ID('p') });
    await sealWeek(w, W2, E2);
    w.c.t = E2 + 6 * H;
    const s = await PW.call(w.db, w.c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W2 });
    assert.strictEqual(s.status, 200, `premise: the statement ${JSON.stringify(s.body)}`.slice(0, 400));
    const row = (s.body.adjustments || []).find((x) => x.kind === 'anuncio');
    assert.deepStrictEqual(row, { kind: 'anuncio', order_ref: null, order_no: null, rid: RID, amount_cents: -45000, at: null, charge: null, delivered_at: null, anuncio: { week: W1, gross_cents: 45000 } }, `🔴 SA-PAGOS: the charge row ${JSON.stringify(s.body.adjustments)}`);   // kills_with: sa-pagos-other
    const z = await posted({ id: ID('c'), free: true });
    await sealWeek(z, W2, E2); z.c.t = E2 + 6 * H;
    const sz = await PW.call(z.db, z.c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W2 });
    assert.deepStrictEqual((sz.body.adjustments || []).find((x) => x.kind === 'anuncio'), { kind: 'anuncio', order_ref: null, order_no: null, rid: RID, amount_cents: 0, at: null, charge: null, delivered_at: null, anuncio: { week: W1, gross_cents: 0, zero: 'comp' } }, `🔴 SA-PAGOS: the zero row ${JSON.stringify(sz.body)}`.slice(0, 600));   // kills_with: sa-pagos-no-zero
  });
  await cell('SA-FACTURA: a charge is invoiced on the week\'s factura (manifest v2, the anuncio section, its fis record by key, getFiscalDoc); a zero kind never; v1 unchanged', async () => {
    const w = await posted({ id: ID('p') });
    const key = `anuncio:${ID('p')}`;
    await PW.nightly(w.db, w.c, E2);
    const s2 = await PW.seal(w.db, w.c, W2, E2 + 5 * H);
    assert.strictEqual(s2.outcome, 'committed', `🔴 SA-FACTURA: committed — the fiscal invariant holds BY KEY ${JSON.stringify(s2)}`);   // kills_with: sa-fac-stated-key, sa-no-fiscal
    const b2 = bundleOf(w.db, W2);
    const f = b2.manifest && b2.manifest.factura;
    assert.deepStrictEqual([f.anuncio, f.lines, f.totals], [[{ rid: RID, booking_id: ID('p'), week: W1, net_cents: 39130, isv_cents: 5870 }], undefined,
      { commission_cents: 0, isv_cents: 0, anuncio_net_cents: 39130, anuncio_isv_cents: 5870, total_cents: 45000 }], `🔴 SA-FACTURA: the anuncio section ${JSON.stringify(f)}`.slice(0, 600));   // kills_with: sa-fac-no-section
    assert.strictEqual(b2.manifest && b2.manifest.v, 2, `🔴 SA-FACTURA: an Anuncio document is manifest v2 ${JSON.stringify(b2.manifest)}`.slice(0, 500));   // kills_with: sa-fac-v1
    assert.strictEqual(f.input_digest, SC.docDigestOf(f), 'the digest covers the section');
    const fis = w.db.getAt(`${SR.ROOT}/fis/${PAYEE}/${key}`);
    assert.deepStrictEqual(fis, { inv: { [W2]: { doc_key: f.doc_key, commission: 39130, isv: 5870, rem_commission: 39130, rem_isv: 5870, digest: f.input_digest } }, base: { commission: 0, isv: 0 }, credited: { commission: 0, isv: 0 }, uncovered: { commission: 0, isv: 0 } }, `🔴 SA-FACTURA: the fis record by key ${JSON.stringify(fis)}`);
    w.c.t = E2 + 6 * H;
    const st = await PW.call(w.db, w.c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W2 });
    assert.strictEqual(st.status, 200, `🔴 SA-FACTURA: a v2 bundle still verifies ${JSON.stringify(st.body)}`.slice(0, 300));   // kills_with: sa-fac-verify-v1-only
    const g = await PW.call(w.db, w.c, 'getFiscalDocCore', 'ownerX1', { payee_id: PAYEE, week_id: W2, doc_ref: f.doc_key });
    assert.deepStrictEqual([g.status, g.body.anuncio, g.body.totals], [200, [{ rid: RID, booking_id: ID('p'), week: W1, net_cents: 39130, isv_cents: 5870 }], f.totals], `🔴 SA-FACTURA: getFiscalDoc ${JSON.stringify(g.body)}`.slice(0, 600));   // kills_with: sa-fac-read-drops
    assert.strictEqual(PCORE.manifestProblem(b2), null, '🔴 SA-FACTURA: the pay guard accepts a v2 manifest');   // kills_with: sa-fac-pay-v1-only
    const b1 = bundleOf(w.db, W1);
    assert.strictEqual(b1.manifest.v, 1, 'a week without an Anuncio document stays v1');
    const g1 = await PW.call(w.db, w.c, 'getFiscalDocCore', 'ownerX1', { payee_id: PAYEE, week_id: W1, doc_ref: b1.manifest.factura.doc_key });
    assert.strictEqual('anuncio' in g1.body, false, '🔴 SA-FACTURA: a v1 document reads exactly as today');   // kills_with: sa-fac-read-always
    const z = await posted({ id: ID('c'), free: true });
    const bz = await sealWeek(z, W2, E2);
    assert.deepStrictEqual([bz.manifest, z.db.getAt(`${SR.ROOT}/fis/${PAYEE}/anuncio:${ID('c')}`)], [{ v: 1, complete: true }, null], `🔴 SA-FACTURA: a zero kind is never invoiced ${JSON.stringify(bz.manifest)}`);
  });
  await cell('SA-REFUND: a refund (the real CLI) weeks after the charge is stated by inclusion (+gross) and credited on an NC against the charge\'s factura — the charge found BY KEY', async () => {
    const w = await posted({ id: ID('p') });
    const key = `anuncio:${ID('p')}`;
    const b2 = await sealWeek(w, W2, E2);
    const fac = b2.manifest.factura;
    w.c.t = E2 + 10 * H;   // W3: the owner approves the refund (the charge op left every discovery window long ago)
    const rr = await CLI.refund(w.db, ID('p'), { decision: 'tkt-r01', reason: 'owner_refund', now: w.c.t });
    assert.deepStrictEqual([rr.outcome, rr.op], ['written', 'created'], `premise: the refund by the real CLI ${JSON.stringify(rr)}`);
    await PW.nightly(w.db, w.c, E3);
    const s3 = await PW.seal(w.db, w.c, W3, E3 + 5 * H);
    assert.strictEqual(s3.outcome, 'committed', `🔴 SA-REFUND: committed — the key's stated amount is whole ${JSON.stringify(s3)}`);   // kills_with: sa-refund-no-orig-ckpt
    const b3 = bundleOf(w.db, W3);
    const rid = idOf('anuncio_refund', ID('p'));
    assert.deepStrictEqual([b3.applications[rid] && b3.applications[rid].delta, b3.obligation_cents, b3.ckpt_after[rid] && b3.ckpt_after[rid].fiscal], [{ anuncio: 45000 }, 45000, { net: -39130, isv: -5870 }], `🔴 SA-REFUND: stated +gross ${JSON.stringify(b3.applications)}`.slice(0, 500));
    const ncs = Object.values(b3.manifest.ncs || {});
    assert.deepStrictEqual([b3.manifest.v, ncs.length, ncs[0] && ncs[0].original, ncs[0] && ncs[0].anuncio, ncs[0] && ncs[0].totals],
      [2, 1, fac.doc_key, [{ rid: RID, booking_id: ID('p'), week: W1, net_cents: 39130, isv_cents: 5870 }], { commission_cents: 0, isv_cents: 0, anuncio_net_cents: 39130, anuncio_isv_cents: 5870, total_cents: 45000 }],
      `🔴 SA-REFUND: the NC against the charge's factura ${JSON.stringify(b3.manifest)}`.slice(0, 700));   // kills_with: sa-refund-no-fis-key
    const fis = w.db.getAt(`${SR.ROOT}/fis/${PAYEE}/${key}`);
    assert.deepStrictEqual([fis.credited, fis.uncovered, fis.inv[W2].rem_commission, fis.inv[W2].rem_isv], [{ commission: 39130, isv: 5870 }, { commission: 0, isv: 0 }, 0, 0], `🔴 SA-REFUND: credited in full, nothing uncovered ${JSON.stringify(fis)}`);
    w.c.t = E3 + 6 * H;
    const st = await PW.call(w.db, w.c, 'getStatementCore', 'ownerX1', { payee_id: PAYEE, week_id: W3 });
    assert.deepStrictEqual((st.body.adjustments || []).find((x) => x.kind === 'anuncio_refund'), { kind: 'anuncio_refund', order_ref: null, order_no: null, rid: RID, amount_cents: 45000, at: null, charge: null, delivered_at: null, anuncio: { week: W1, gross_cents: 45000 } }, `🔴 SA-REFUND: the Pagos refund row ${JSON.stringify(st.body)}`.slice(0, 500));
  });
  // rewards r4 §6 step 5 (SHARED with PLAN-merit-rewards-r4): hidden days recorded by the REAL day writer (a rating below the thresholds)
  const W1_DAYS = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];
  async function withHiddenDays({ id, free }) {
    const w = await bookedWorld({ week: W1, id, bookAt: T0, free });
    await A.recordAnuncioDays(w.adb, RID, W1_DAYS, {});   // no published rating ⇒ every day hidden
    const days = AM.hiddenDays(w.adb.get(`anuncio_bookings/${RID}/${id}`));
    assert.ok(days.length >= 1, `premise: hidden days recorded ${JSON.stringify(days)}`);
    w.carry();
    return w;
  }
  const opsOf = (db, id) => Object.values(db.getAt('ledger/ops') || {}).filter((o) => o && o.source_ref === id);
  await cell('SC-COMP (shared with rewards r4): a comp booking with hidden days ⇒ ONE zero op (no debit, no hidden-day credit), retries create once; listed once at L 0', async () => {
    const w = await withHiddenDays({ id: ID('c'), free: true });
    for (const [t, inv] of [[E1 + 6 * H, 'inv-1'], [E1 + 30 * H, 'inv-2'], [E1 + 54 * H, 'inv-3']]) await PR.runAnuncioProducer({ db: w.db, now: () => t, invocationId: inv });
    const ops = opsOf(w.db, ID('c'));
    assert.deepStrictEqual(ops.map((o) => [o.family, o.detail.kind, o.zero_balance, o.lines]), [['anuncio_charge', 'zero_comp', true, undefined]], `🔴 SC-COMP: ONE zero op, no lines, no credit ${JSON.stringify(ops)}`);   // kills_with: sc-comp-debit
    const b2 = await sealWeek(w, W2, E2, { nightly: true });
    assert.deepStrictEqual([b2.obligation_cents, b2.manifest], [0, { v: 1, complete: true }], '🔴 SC-COMP: no money, nothing invoiced');
  });
  await cell('SC-PAID (shared): a paid booking with hidden days ⇒ the FULL price, no hidden-day credit (owner 12-07: whole weeks only)', async () => {
    const w = await withHiddenDays({ id: ID('p'), free: false });
    await PR.runAnuncioProducer({ db: w.db, now: () => E1 + 6 * H, invocationId: 'inv-1' });
    const ops = opsOf(w.db, ID('p'));
    assert.deepStrictEqual(ops.map((o) => [o.family, o.detail.gross_cents]), [['anuncio_charge', 45000]], `🔴 SC-PAID: the full price, one op ${JSON.stringify(ops)}`);   // kills_with: sc-paid-prorata
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`anuncio-seal: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
