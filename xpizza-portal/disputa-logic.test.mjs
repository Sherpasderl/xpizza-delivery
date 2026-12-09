// «Disputar cargo» (U2 = MK-6 GRkz4aKa + crop Y6s2oRht) — the pure decisions (disputa-logic.js), fed by 3a's REAL dispute answers PINNED at
// S10 FINAL 61f0e8c7b (payouts/dispute-core.js + pagos-core.js chargeField) over 3a's OWN worlds (pagos-s10-world.mjs charge(): the REAL
// open, decide, SLA worker). Cells marked (pure) pin a field 3a has not served yet (G1 customer_reason, G3 opened_role, fields 6–7) or a
// guard no real world reaches; each served-later field has a PREMISE cell that goes RED the day 3a lands it.
// Run: node --test xpizza-portal/disputa-logic.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as D from './disputa-logic.js';
import * as P from './pagos-logic.js';
import { ROLE_LABEL } from './team-logic.js';
import * as WD from './pagos-s10-world.mjs';

const NB = ' ';
const { PAYEE } = WD;
const ok = async (w, fn, q, who = 'ownerX1') => { const r = await w.call(fn, { payee_id: PAYEE, ...q }, who); assert.equal(r.status, 200, `premise: ${fn} ${JSON.stringify(r.body)}`); return r.body; };
const mine = (w, who) => ok(w, 'getDisputeMine', { week_id: w.W1, charge_id: w.chargeId }, who);
const rowOf = async (w) => (await ok(w, 'getStatement', { week_id: w.W1 })).adjustments.find((a) => a.kind === 'refund_charge');
const orderAdj = async (w) => (await ok(w, 'getPagosOrder', { week_id: w.W1, order_ref: 'H1' })).adjustments.find((a) => a.kind === 'refund_charge');
const when = (ms) => `${P.dayDate(ms)}, ${P.at12(ms)}`;
const L300 = `L${NB}300.00`;

// ── the form ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('form: the three reasons in MK-6 order, each the server\'s own code', () => {
  assert.deepEqual(D.FORM_REASONS.map((r) => r.text), ['El pedido se entregó completo', 'El cliente recibió lo que pidió', 'Otro']);
  assert.deepEqual(D.FORM_REASONS.map((r) => r.code), ['delivered_complete', 'received_as_ordered', 'other']);
});

test('form: «Otro» needs a note; a note is trimmed, ≤ 500, no control characters; a blank optional note is left out', () => {
  assert.deepEqual(D.formCheck({ reason: null }), { ok: false, error: 'reason' });
  assert.deepEqual(D.formCheck({ reason: 'delivered_complete', note: '   ' }), { ok: true, body: { reason_code: 'delivered_complete' } });
  assert.deepEqual(D.formCheck({ reason: 'other', note: '  ' }), { ok: false, error: 'note_required' });
  assert.deepEqual(D.formCheck({ reason: 'other', note: '  salió completo ' }), { ok: true, body: { reason_code: 'other', note: 'salió completo' } });
  assert.deepEqual(D.formCheck({ reason: 'other', note: 'a'.repeat(500) }).ok, true);
  assert.deepEqual(D.formCheck({ reason: 'other', note: 'a'.repeat(501) }), { ok: false, error: 'note_long' });
  assert.deepEqual(D.formCheck({ reason: 'other', note: 'a\u0007b' }), { ok: false, error: 'note_bad' });
  assert.deepEqual(D.formCheck({ reason: 'odd' }), { ok: false, error: 'reason' });
});

test('[S10 REAL] photo parity: the client accepts EXACTLY what the REAL disputePhotoStart accepts — every type and the size edges (never looser, never stricter)', async () => {
  const w = await WD.charge(); let n = 0;
  for (const type of ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'application/pdf'])
    for (const size of [0, 1, D.PHOTO_MAX, D.PHOTO_MAX + 1]) {
      const r = await w.call('disputePhotoStart', { payee_id: PAYEE, week_id: w.W1, charge_id: w.chargeId, op_id: `op_parity${String(n++).padStart(3, '0')}`, contentType: type, bytes: size }, 'ownerX1');
      assert.ok([200, 400].includes(r.status), `premise: ${type} ${size} ⇒ ${r.status}`);
      assert.equal(D.formCheck({ reason: 'delivered_complete', photo: { type, size } }).ok, r.status === 200, `${type}, ${size} B: client = server`);
    }
});

test('form: one optional photo, ≤ 10 MiB (the server\'s UPLOAD_MAX_BYTES)', () => {
  const r = { reason: 'delivered_complete' };
  assert.equal(D.formCheck({ ...r, photo: { type: 'image/jpeg', size: 1 } }).ok, true);
  assert.equal(D.formCheck({ ...r, photo: { type: 'image/png', size: 10485760 } }).ok, true);
  assert.deepEqual(D.formCheck({ ...r, photo: { type: 'image/png', size: 10485761 } }), { ok: false, error: 'photo_big' });
  assert.deepEqual(D.formCheck({ ...r, photo: { type: 'image/png', size: 0 } }), { ok: false, error: 'photo_big' });
  assert.deepEqual(D.formCheck({ ...r, photo: { type: 'image/gif', size: 10 } }), { ok: false, error: 'photo_type' });
});

test('[S10 REAL] form parity: every form the client accepts, the REAL openDispute accepts; every note it refuses, the server refuses (never laxer)', async () => {
  const forms = [{ reason: 'delivered_complete' }, { reason: 'received_as_ordered', note: ' bien ' }, { reason: 'other', note: 'a'.repeat(500) }];
  for (const f of forms) {
    const c = D.formCheck(f); assert.equal(c.ok, true);
    const w = await WD.charge();
    const r = await w.call('openDispute', { payee_id: PAYEE, week_id: w.W1, charge_id: w.chargeId, ...c.body }, 'ownerX1');
    assert.equal(r.status, 200, `the server accepts ${JSON.stringify(c.body)}`);
  }
  const w = await WD.charge();
  for (const f of [{ reason: 'other' }, { reason: 'other', note: 'a'.repeat(501) }, { reason: 'other', note: 'a\u0007b' }]) {
    assert.equal(D.formCheck(f).ok, false);
    const r = await w.call('openDispute', { payee_id: PAYEE, week_id: w.W1, charge_id: w.chargeId, reason_code: f.reason, ...(f.note !== undefined ? { note: f.note } : {}) }, 'ownerX1');
    assert.equal(r.status, 400, `the server refuses ${JSON.stringify(f).slice(0, 40)} too`);
  }
});

test('form explanation: the standard three lines; a dispute Sherpa must review gets two and no 48-hour promise', () => {
  assert.deepEqual(D.explanation(false), ['Sherpa revisa y responde en 48 horas con el motivo de la decisión.',
    'Si no hay respuesta en 48 horas, la disputa se resuelve a tu favor.', 'Si ganás, se acredita en tu próximo estado de cuenta.']);
  assert.deepEqual(D.explanation(true), ['Sherpa revisa la entrega de este pedido; te avisamos la decisión.', 'Si ganás, se acredita en tu próximo estado de cuenta.']);
});

// ── fixed sentences ─────────────────────────────────────────────────────────────────────────────────────────────────────────
test('customer reason (G1, pure): one fixed sentence per code; an unknown code ⇒ the neutral one; null ⇒ nothing', () => {
  assert.equal(D.customerReason('missing'), 'El cliente reportó que faltó algo en el pedido.');
  assert.equal(D.customerReason('wrong'), 'El cliente reportó que recibió algo distinto a lo que pidió.');
  assert.equal(D.customerReason('late'), 'El cliente reportó que el pedido llegó tarde.');
  assert.equal(D.customerReason('other'), 'El cliente reportó un problema con el pedido.');
  assert.equal(D.customerReason('zzz'), 'El cliente reportó un problema con el pedido.');
  assert.equal(D.customerReason(null), null);
});

test('decision: one fixed sentence per code; an unknown code ⇒ its outcome\'s neutral one; the admin note is never read', () => {
  assert.equal(D.decisionText('won', 'evidence_supports_restaurant'), 'La evidencia del pedido respalda tu disputa.');
  assert.equal(D.decisionText('won', 'customer_unresponsive'), 'El cliente no respondió a la consulta de Sherpa.');
  assert.equal(D.decisionText('won', 'other_won'), 'Sherpa revisó el caso y lo resolvió a tu favor.');
  assert.equal(D.decisionText('won', 'zzz'), 'Sherpa revisó el caso y lo resolvió a tu favor.');
  assert.equal(D.decisionText('lost', 'missing_item_confirmed'), 'Se confirmó que faltó un producto en el pedido.');
  assert.equal(D.decisionText('lost', 'quality_issue_confirmed'), 'Se confirmó un problema de calidad en el pedido.');
  assert.equal(D.decisionText('lost', 'zzz'), 'Sherpa revisó el caso y el cargo se mantiene.');
  assert.equal(D.decisionText('won', 'sla_expired'), 'Pasaron 48 horas sin una decisión de Sherpa, así que la disputa se resolvió a tu favor.');
  assert.equal(D.decisionText('pending', null), null);
});

// ── the status card (frames 3, 4a–c) ────────────────────────────────────────────────────────────────────────────────────────
test('[S10 REAL] frame 3 pending: «En revisión» sky; «Respuesta antes del {decide_by}»; what you sent, reason + date', async () => {
  const w = await WD.charge(); await w.open();
  const m = await mine(w);
  const c = D.statusCard(m, -30000);
  assert.deepEqual(c.chip, { tone: 'sky', text: 'En revisión' });
  assert.equal(c.title, `Respuesta antes del ${when(m.decide_by)}`);
  assert.equal(c.body, 'Sherpa está revisando tu disputa. Si no hay respuesta antes de esa hora, se resuelve a tu favor y se acredita en tu próximo estado de cuenta.');
  assert.equal(c.decision, null);
  assert.equal(c.sent.reason, 'El pedido se entregó completo');
  assert.equal(c.sent.note, null);
});

test('[S10 REAL] frame 3 review: the same chip, one calm line, no clock', async () => {
  const w = await WD.charge({ stamp: false }); await w.open();
  const m = await mine(w);
  assert.equal(m.eligibility_review, true, 'premise: the REAL §2.1 review');
  const c = D.statusCard(m, -30000);
  assert.deepEqual(c.chip, { tone: 'sky', text: 'En revisión' });
  assert.equal(c.title, null);
  assert.equal(c.body, 'Sherpa revisa la entrega de este pedido; te avisamos la decisión.');
});

test('[S10 REAL] frame 4a Ganada: mint; credit line; «Decisión de Sherpa» + «Sherpa · {decided_at}» + the fixed sentence', async () => {
  const w = await WD.charge(); const id = await w.open(); await w.decide(id, 'won', 'evidence_supports_restaurant');
  const m = await mine(w);
  const c = D.statusCard(m, -30000);
  assert.deepEqual(c.chip, { tone: 'mint', text: 'Ganada' });
  assert.equal(c.title, 'Se acredita en tu próximo estado de cuenta');
  assert.equal(c.body, `Decidida el ${when(m.decided_at)} El crédito de ${L300} aparece como su propia línea.`);
  assert.ok(/m\. El crédito/.test(c.body) && !c.body.includes('..'), 'the clock\'s «m.» ends the sentence: never «m..» (16b, SBS 12-08)');
  assert.deepEqual(c.decision, { head: 'Decisión de Sherpa', by: `Sherpa · ${when(m.decided_at)}`, text: 'La evidencia del pedido respalda tu disputa.' });
});

test('[S10 REAL] frame 4b No aprobada: rose; «El cargo de L X se mantiene»; final; the fixed sentence (a manager reads it too)', async () => {
  const w = await WD.charge(); const id = await w.open(); await w.decide(id, 'lost', 'missing_item_confirmed');
  const m = await mine(w, 'mgrPay1');
  const c = D.statusCard(m, -30000);
  assert.deepEqual(c.chip, { tone: 'rose', text: 'No aprobada' });
  assert.equal(c.title, `El cargo de ${L300} se mantiene`);
  assert.equal(c.body, `Decidida el ${when(m.decided_at)} Esta decisión es final. Si tenés dudas, escribinos desde Ayuda.`);
  assert.ok(!c.body.includes('..'), 'never «m..»');
  assert.equal(c.decision.text, 'Se confirmó que faltó un producto en el pedido.');
});

test('[S10 REAL] frame 4c Vencida: the REAL SLA worker; mint «Vencida: ganada por el restaurante»; «Automática · {decide_by}», the instant it won', async () => {
  const w = await WD.charge(); await w.open();
  const before = await mine(w);
  await w.worker(before.decide_by + 6 * 60000);
  const m = await mine(w);
  assert.deepEqual([m.state, m.code], ['won', 'sla_expired'], 'premise: the REAL SLA decision');
  assert.notEqual(m.decided_at, m.decide_by, 'premise: the worker ran after the deadline');
  const c = D.statusCard(m, -30000);
  assert.deepEqual(c.chip, { tone: 'mint', text: 'Vencida: ganada por el restaurante' });
  assert.equal(c.title, 'Se acredita en tu próximo estado de cuenta');
  assert.equal(c.body, `El crédito de ${L300} aparece como su propia línea.`);
  assert.deepEqual(c.decision, { head: 'Decisión', by: `Automática · ${when(m.decide_by)}`, text: 'Pasaron 48 horas sin una decisión de Sherpa, así que la disputa se resolvió a tu favor.' });
});

test('[S10 REAL] what you sent: «Enviada el {opened_at}»; the note quoted; never the admin note', async () => {
  const w = await WD.charge();
  const r = await w.call('openDispute', { payee_id: PAYEE, week_id: w.W1, charge_id: w.chargeId, reason_code: 'other', note: 'Salió completo.' }, 'ownerX1');
  assert.equal(r.status, 200);
  const m = await mine(w);
  const s = D.statusCard(m, -30000).sent;
  assert.deepEqual(s, { reason: 'Otro', note: '«Salió completo.»', line: `Enviada el ${when(m.opened_at)} por el dueño` }, 'G3 served (3a 3039876c4): the owner opened it');
});

test('[REAL 3039876c4] G3 served: getDisputeMine opened_role is the opener\'s role (the owner opened it)', async () => {
  const w = await WD.charge(); await w.open();
  assert.equal((await mine(w)).opened_role, 'owner');
});

test('who sent it (G3, pure): «por el dueño» / «por el gerente de sucursal» from the ONE role label; any other role ⇒ nothing', () => {
  const m = { state: 'pending', eligibility_review: true, reason_code: 'delivered_complete', note: null, opened_at: 1797850800000, decide_by: null, decided_at: null, code: null };
  assert.equal(D.statusCard({ ...m, opened_role: 'owner' }, -1).sent.line, `Enviada el ${when(m.opened_at)} por el ${ROLE_LABEL.owner.toLowerCase()}`);
  assert.equal(D.statusCard({ ...m, opened_role: 'owner' }, -1).sent.line.endsWith('por el dueño'), true);
  assert.equal(D.statusCard({ ...m, opened_role: 'manager' }, -1).sent.line.endsWith('por el gerente de sucursal'), true);
  assert.equal(D.statusCard({ ...m, opened_role: 'admin' }, -1).sent.line, `Enviada el ${when(m.opened_at)}`);
});

test('status card: an unknown state draws nothing (pure guard)', () => {
  assert.equal(D.statusCard({ state: 'odd' }, -1), null);
  assert.equal(D.statusCard(null, -1), null);
});

// ── rows (frame 1 statement, frame 6 order) ─────────────────────────────────────────────────────────────────────────────────
test('[S10 REAL] statement row, open: «{branch} · Podés disputar hasta el {d}» + «Disputar cargo» until disputable_until (inclusive), then closed', async () => {
  const w = await WD.charge();
  const a = await rowOf(w); const until = a.charge.disputable_until;
  assert.deepEqual(D.statementRow(a.charge, { branch: 'X. Pizza', deliveredAt: null, now: until }),
    { sub: 'X. Pizza', due: `Podés disputar hasta el ${P.dayDate(until)}`, chip: null, action: 'dispute', closed: null });
  assert.deepEqual(D.statementRow(a.charge, { branch: 'X. Pizza', deliveredAt: null, now: until + 1 }),
    { sub: 'X. Pizza', due: null, chip: null, action: null, closed: 'Plazo para disputar vencido' });
});

test('[REAL 3039876c4] field 5 served: the charged statement row carries the order\'s delivered time (REAL timeline stamp), null without it; the row reads «· entregado el …»', async () => {
  const no = await WD.charge();
  assert.equal((await rowOf(no)).delivered_at, null, 'no delivered timeline ⇒ null');
  const w = await WD.charge({ delivered: true });
  const a = await rowOf(w); const at = w.db.getAt('orders/H1/delivered_at');
  assert.equal(a.delivered_at, at, 'the order\'s own delivered time');
  assert.equal(D.statementRow(a.charge, { branch: 'X. Pizza', deliveredAt: a.delivered_at, now: w.c.t }).sub, `X. Pizza · entregado el ${P.dayDate(at)}`);
});

test('statement row (field 5, pure): «· entregado el {d}» once delivered_at is served', () => {
  const ch = { charge_id: 'c', disputable_until: 2000000000000, dispute: null };
  const o = D.statementRow(ch, { branch: 'X. Pizza', deliveredAt: 1797000000000, now: 1 });
  assert.deepEqual([o.sub, o.due], [`X. Pizza · entregado el ${P.dayDate(1797000000000)}`, `Podés disputar hasta el ${P.dayDate(2000000000000)}`]);
  assert.equal(D.statementRow(ch, { branch: 'X. Pizza', deliveredAt: 1797000000000, now: 2000000000001 }).sub, `X. Pizza · entregado el ${P.dayDate(1797000000000)}`);
});

test('[S10 REAL] statement row per dispute state: pending / review / Ganada / Vencida / No aprobada', async () => {
  const pend = await WD.charge(); await pend.open();
  const pc = (await rowOf(pend)).charge;
  assert.deepEqual(D.statementRow(pc, { branch: 'X. Pizza', now: pend.c.t }),
    { sub: `X. Pizza · disputa enviada el ${P.dayDate(pc.dispute.opened_at)}`, due: null, chip: { tone: 'sky', text: 'En revisión' }, action: null, closed: null }, 'MK-6 frame 1: a chip, no button; field 6 served');
  const rev = await WD.charge({ stamp: false }); await rev.open();
  const rr = D.statementRow((await rowOf(rev)).charge, { branch: 'X. Pizza', now: rev.c.t });
  assert.deepEqual([rr.sub, rr.chip], ['X. Pizza', { tone: 'sky', text: 'En revisión' }], 'review: «{branch}», never a date');
  const won = await WD.charge(); await won.decide(await won.open(), 'won', 'other_won');
  assert.deepEqual(D.statementRow((await rowOf(won)).charge, { branch: 'X. Pizza', now: won.c.t }),
    { sub: 'X. Pizza · se acredita en tu próximo estado de cuenta', due: null, chip: { tone: 'mint', text: 'Ganada' }, action: null, closed: null });
  const sla = await WD.charge(); await sla.open(); await sla.worker((await mine(sla)).decide_by + 6 * 60000);
  assert.deepEqual(D.statementRow((await rowOf(sla)).charge, { branch: 'X. Pizza', now: sla.c.t }).chip, { tone: 'mint', text: 'Vencida' });
  const lost = await WD.charge(); await lost.decide(await lost.open(), 'lost', 'quality_issue_confirmed');
  const lc = (await rowOf(lost)).charge;
  assert.deepEqual(D.statementRow(lc, { branch: 'X. Pizza', now: lost.c.t }),
    { sub: `X. Pizza · decidida el ${P.dayDate(lc.dispute.decided_at)}`, due: null, chip: { tone: 'rose', text: 'No aprobada' }, action: null, closed: null });
});

test('[REAL 3039876c4] fields 6–7 served: charge.dispute opened_at = the dispute\'s; decide_by = its 48 h deadline, null while Sherpa reviews', async () => {
  const w = await WD.charge(); await w.open();
  const d = (await rowOf(w)).charge.dispute; const m = await mine(w);
  assert.deepEqual([d.opened_at, d.decide_by], [m.opened_at, m.decide_by]);
  assert.ok(Number.isSafeInteger(d.decide_by), 'pending: a deadline');
  const rev = await WD.charge({ stamp: false }); await rev.open();
  assert.equal((await rowOf(rev)).charge.dispute.decide_by, null, 'review: no deadline');
});

test('rows (fields 6–7, pure): pending «disputa enviada el {opened_at}» / «respuesta antes del {decide_by}»; review never a date', () => {
  const ch = (d) => ({ charge_id: 'c', disputable_until: 2000000000000, dispute: { state: 'pending', eligibility_review: false, opened_at: 1797850800000, decide_by: 1798023600000, ...d } });
  assert.equal(D.statementRow(ch({}), { branch: 'X. Pizza', now: 1 }).sub, `X. Pizza · disputa enviada el ${P.dayDate(1797850800000)}`);
  assert.equal(D.orderRow(ch({}), { range: '14 – 20 dic', now: 1 }).sub, `Cargado en tu semana 14 – 20 dic · respuesta antes del ${P.dayDate(1798023600000)}`);
  assert.equal(D.orderRow(ch({ eligibility_review: true, decide_by: null }), { range: '14 – 20 dic', now: 1 }).sub, 'Cargado en tu semana 14 – 20 dic');
});

test('[S10 REAL] order row (frame 6), from getPagosOrder: open / pending / won / lost / closed', async () => {
  const w = await WD.charge();
  const a = await orderAdj(w); const until = a.charge.disputable_until; const R = '14 – 20 dic';
  assert.deepEqual(D.orderRow(a.charge, { range: R, now: w.c.t }),
    { sub: `Cargado en tu semana ${R}`, due: `Podés disputar hasta el ${P.dayDate(until)}`, chip: null, action: 'dispute', closed: null });
  assert.deepEqual(D.orderRow(a.charge, { range: R, now: until + 1 }), { sub: `Cargado en tu semana ${R}`, due: null, chip: null, action: null, closed: 'Plazo para disputar vencido' });
  await w.open();
  const pc = (await orderAdj(w)).charge;
  assert.deepEqual(D.orderRow(pc, { range: R, now: w.c.t }), { sub: `Cargado en tu semana ${R} · respuesta antes del ${P.dayDate(pc.dispute.decide_by)}`, due: null, chip: { tone: 'sky', text: 'En revisión' }, action: 'view', closed: null });
  const won = await WD.charge(); await won.decide(await won.open(), 'won', 'customer_unresponsive');
  assert.deepEqual(D.orderRow((await orderAdj(won)).charge, { range: R, now: won.c.t }), { sub: 'Se acredita en tu próximo estado de cuenta', due: null, chip: { tone: 'mint', text: 'Ganada' }, action: 'view', closed: null });
  const lost = await WD.charge(); await lost.decide(await lost.open(), 'lost', 'other_lost');
  const lc = (await orderAdj(lost)).charge;
  assert.deepEqual(D.orderRow(lc, { range: R, now: lost.c.t }).sub, `Cargado en tu semana ${R} · decidida el ${P.dayDate(lc.dispute.decided_at)}`);
});

test('rows: no charge, or a dispute in an unknown state, draws no dispute part (pure guard)', () => {
  assert.equal(D.statementRow(null, { branch: 'X', now: 1 }), null);
  assert.deepEqual(D.statementRow({ charge_id: 'c', disputable_until: 9, dispute: { state: 'odd' } }, { branch: 'X', now: 1 }), { sub: 'X', due: null, chip: null, action: null, closed: null });
});

test('[REAL 3039876c4] «El pedido» facts from ONE getPagosOrder body: Entregado (G2), Total del pedido (G4), the customer\'s reason (G1) of THIS charge; each absent ⇒ null (its row is not drawn)', async () => {
  const w = await WD.charge({ delivered: true, ticket: 'wrong' });
  const body = await ok(w, 'getPagosOrder', { week_id: w.W1, order_ref: 'H1' });
  assert.deepEqual(D.orderFacts(body, w.chargeId), { delivered: w.db.getAt('orders/H1/delivered_at'), total: body.total_cents, reason: 'El cliente reportó que recibió algo distinto a lo que pidió.' });
  assert.ok(Number.isSafeInteger(body.total_cents) && body.total_cents > 0, 'premise: the REAL frozen total');
  assert.equal(D.orderFacts(body, 'another_charge').reason, null, 'another charge\'s reason is never this one\'s');
  const bare = await WD.charge();
  const b2 = await ok(bare, 'getPagosOrder', { week_id: bare.W1, order_ref: 'H1' });
  assert.deepEqual(D.orderFacts(b2, bare.chargeId), { delivered: null, total: b2.total_cents, reason: null }, 'no timeline, no ticket ⇒ null');
  assert.deepEqual(D.orderFacts(null, 'x'), { delivered: null, total: null, reason: null }, 'no body ⇒ nothing');
  assert.deepEqual(D.orderFacts({ delivered_at: 1.5, total_cents: -1, adjustments: [] }, 'x'), { delivered: null, total: null, reason: null }, 'never a malformed value');
});
