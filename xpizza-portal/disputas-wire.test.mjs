// «Disputas» (U3) — the wire decisions against the contract fake, PINNED to S10 FINAL 61f0e8c7b (held to the real handlers by disputas-s10-parity.test.mjs).
// Every body here comes from the fake's real answers (rule 29), never hand-built, except the malformed cases.
// Run: node --test xpizza-portal/disputas-wire.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as W from './disputas-wire.js';
import { makeDisputesFake } from './disputas-contract-fake.mjs';

const H = 3600e3;
const NOW = Date.UTC(2026, 11, 2, 17, 22);
const get = (f, fn, params) => f.call(fn, { method: 'GET', params });
const post = (f, body) => f.call('decideDispute', { method: 'POST', body });

test('rows: the queue row as drawn — order «#N», restaurant · branch, the charge, and per view the deadline / since / decided', async () => {
  const f = makeDisputesFake({ now: () => NOW });
  f.seed({ order_no: 518, amount_cents: 42000, opened_at: NOW - 45 * H + 10 * 60e3 });
  f.seed({ eligibility: 'review', brand_name: 'Casa Mía', branch_name: null, order_no: null, opened_at: NOW - 5 * 24 * H });
  const p = W.parseRows((await get(f, 'getDisputes', { view: 'pending' })).body);
  assert.equal(p.rows.length, 1); assert.equal(p.next, null);
  const r = p.rows[0];
  assert.deepEqual([r.orderNo, r.brand, r.branch, r.amount, r.review, r.expired], ['#518', 'Brasa Norte', 'Altara', 42000, false, false]);
  assert.equal(r.decideBy, NOW + 3 * H + 10 * 60e3);
  const v = W.parseRows((await get(f, 'getDisputes', { view: 'review' })).body).rows[0];
  assert.deepEqual([v.orderNo, v.brand, v.branch, v.review, v.decideBy], [null, 'Casa Mía', null, true, null], 'no number ⇒ no number line; a null name stays null');
  assert.equal(v.reviewSince, NOW - 5 * 24 * H);
});

test('rows: «Vencida» = won + sla_expired; a decided row carries its outcome; malformed ⇒ null (never a silently dropped dispute)', async () => {
  const f = makeDisputesFake({ now: () => NOW });
  const a = f.seed({ opened_at: NOW - 49 * H }); f.expire(a);
  const b = f.seed({}); f.decideAs('uAdmin', b, 'lost', 'other_lost');
  const rows = W.parseRows((await get(f, 'getDisputes', { view: 'resolved' })).body).rows;
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.deepEqual([byId[a].state, byId[a].expired, byId[b].state, byId[b].expired], ['won', true, 'lost', false]);
  assert.equal(W.parseRows(null), null);
  const good = (await get(f, 'getDisputes', { view: 'resolved' })).body.rows[0];
  assert.equal(W.parseRows({ view: 'resolved', rows: [good, { dispute_id: 'x' }], next_cursor: null }), null, 'one bad row among good ones ⇒ the page says it could not load');
  assert.equal(W.parseRows({ view: 'pending', rows: {}, next_cursor: null }), null);
});

test('nav: has_pending ⇒ the quiet dot; urgent ⇒ the rose dot; neither ⇒ none; malformed ⇒ none', async () => {
  const f = makeDisputesFake({ now: () => NOW });
  assert.equal(W.navDot((await get(f, 'getDisputes', { view: 'nav' })).body), null);
  f.seed({ eligibility: 'review' });
  assert.equal(W.navDot((await get(f, 'getDisputes', { view: 'nav' })).body), 'on', 'a review dispute waits, with no deadline');
  f.seed({ opened_at: NOW - 43 * H });
  assert.equal(W.navDot((await get(f, 'getDisputes', { view: 'nav' })).body), 'urgent');
  assert.equal(W.navDot({ has_pending: 'yes', urgent: false }), null);
  assert.equal(W.navDot(null), null);
});

test('decide mode: frame 4 «decide»; frame 8 driver notice; G9/G10 «preparing»; decided or past the deadline ⇒ no controls', async () => {
  const f = makeDisputesFake({ now: () => NOW });
  const ev = async (id) => W.parseEvidence((await get(f, 'getDisputeEvidence', { dispute_id: id })).body);
  const ok = f.seed({});
  assert.equal(W.decideMode(await ev(ok), NOW), 'decide');
  const late = f.seed({ opened_at: NOW - 49 * H });
  assert.equal(W.decideMode(await ev(late), NOW), 'none', 'past decide_by, before the worker settles: no controls');
  const unver = f.seed({ charge: { verified: false, amount_cents: 42000, week_id: '2026-W48', week_from: 1, week_to: 2 } });
  assert.equal(W.decideMode(await ev(unver), NOW), 'preparing', 'G9: unverified money ⇒ the G10 notice');
  const init = f.seed({ init_done: false });
  assert.equal(W.decideMode(await ev(init), NOW), 'preparing');
  const held = f.seed({ init_done: false }); f.st.disputes.get(held).review_since = NOW - H;   // a HELD init (S10 FINAL): still init_done false
  assert.equal(W.decideMode(await ev(held), NOW), 'preparing');
  f.decideAs('uAdmin', ok, 'won', 'other_won');
  assert.equal(W.decideMode(await ev(ok), NOW), 'none');
  f.users.set('uMarco', { admin: true, driver: true, name: 'Marco' }); f.as('uMarco');
  const fresh = f.seed({});
  assert.equal(W.decideMode(await ev(fresh), NOW), 'driver', 'frame 8: readable, not decidable');
  f.users.set('uMarco', { admin: true, driver: 'unreadable', name: 'Marco' });
  assert.equal(W.decideMode(await ev(fresh), NOW), 'driver', 'an unreadable driver check is not independent either');
});

test('evidence: the cards\' values — charge week, the drawn delivery fallbacks, the photo upload time, tickets + «more»', async () => {
  const f = makeDisputesFake({ now: () => NOW });
  const id = f.seed({ driver: null, previous: ['Repartidor'], photo: { url: 'https://signed.example/p.jpg', uploaded_at: NOW - 3 * 24 * H },
    tickets: Array.from({ length: 6 }, (_, i) => ({ reason: i ? 'missing' : 'bogus', text: `t${i}`, created_at: NOW - H })),
    timeline: { new_at: NOW - 6 * 24 * H } });
  const e = W.parseEvidence((await get(f, 'getDisputeEvidence', { dispute_id: id })).body);
  assert.deepEqual([e.delivery.by, e.delivery.before], [null, ['Repartidor']], 'G7: null = no stamp ⇒ «Sin registro»');
  assert.equal(e.photo.uploadedAt, NOW - 3 * 24 * H);
  assert.equal(e.tickets.length, 5, 'the server caps at 5'); assert.equal(e.truncated, true);
  assert.equal(e.orderAt, NOW - 6 * 24 * H);
  assert.equal(e.charge.weekFrom, Date.UTC(2026, 10, 23, 6));
  assert.equal(JSON.stringify(e).includes('uAdmin'), false, 'no uid anywhere');
  assert.equal(W.parseEvidence({ dispute: null }), null);
  const real = (await get(f, 'getDisputeEvidence', { dispute_id: id })).body;
  assert.equal(W.parseEvidence({ ...real, photo: { ...real.photo, url: 'javascript:alert(1)' } }).photo, null, 'only an https link is ever offered as «Ver foto»');
});

test('outcome: who decided (no name claim ⇒ «Sherpa»; a named admin ⇒ the name, G3), the sentence the restaurant reads, the private note; «Vencida» has no decider', async () => {
  const f = makeDisputesFake({ now: () => NOW });
  const ev = async (id) => W.parseEvidence((await get(f, 'getDisputeEvidence', { dispute_id: id })).body);
  const a = f.seed({}); f.decideAs('uAdmin', a, 'won', 'customer_unresponsive', 'No contestó en 24 h.');
  assert.deepEqual(W.outcomeOf(await ev(a)), { kind: 'won', by: 'Sherpa', at: NOW, sentence: 'El cliente no respondió a la consulta de Sherpa.', note: 'No contestó en 24 h.' });
  f.users.set('uAna', { admin: true, driver: false, name: null });
  const b = f.seed({}); f.decideAs('uAna', b, 'lost', 'quality_issue_confirmed');
  assert.deepEqual(W.outcomeOf(await ev(b)), { kind: 'lost', by: 'Sherpa', at: NOW, sentence: 'Se confirmó un problema de calidad en el pedido.', note: null });
  f.users.set('uLu', { admin: true, driver: false, name: ' Lucía Paz ' });
  const n = f.seed({}); f.decideAs('uLu', n, 'lost', 'quality_issue_confirmed');
  assert.equal(W.outcomeOf(await ev(n)).by, 'Lucía Paz', '🔴 G3: the decider by name (the display-name rule trims)');
  const c = f.seed({ opened_at: NOW - 49 * H }); f.expire(c);
  assert.equal(W.outcomeOf(await ev(c)).kind, 'expired'); assert.equal(W.outcomeOf(await ev(c)).by, null);
  assert.equal(W.outcomeOf(await ev(f.seed({}))), null, 'pending ⇒ no outcome');
});

test('classifyDecide: every r3 refusal keeps its meaning; a lost answer is UNKNOWN (settled by re-read, never resent)', async () => {
  const f = makeDisputesFake({ now: () => NOW });
  const body = (id, o = 'won', c = 'other_won') => ({ dispute_id: id, outcome: o, code: c });
  const k = async (b) => W.classifyDecide(await post(f, b)).kind;
  assert.equal(await k(body(f.seed({}))), 'committed');
  assert.equal(await k(body(f.seed({ opened_at: NOW - 49 * H }))), 'expired');
  assert.equal(await k(body(f.seed({ init_done: false }))), 'preparing');
  assert.equal(await k(body(f.seed({ charge: { verified: false, amount_cents: 1, week_id: 'w', week_from: 1, week_to: 2 } }))), 'preparing', '409 money_unverified');
  const raced = f.seed({}); f.decideAs('uOther', raced, 'lost', 'other_lost');
  assert.equal(await k(body(raced)), 'already_decided');
  assert.equal(await k(body('f'.repeat(64))), 'not_found');
  assert.equal(await k(body(f.seed({}), 'won', 'other_lost')), 'refused', 'a code outside the outcome\'s set');
  assert.equal(await k({ ...body(f.seed({})), extra: 1 }), 'refused', 'G5 strict body');
  f.users.set('uMarco', { admin: true, driver: true, name: 'Marco' }); f.as('uMarco');
  assert.equal(await k(body(f.seed({}))), 'not_independent');
  f.users.set('uMerchant', { admin: false }); f.as('uMerchant');
  assert.equal(await k(body(f.seed({}))), 'forbidden');
  for (const raw of [{ transport: true }, { status: 503, body: { error: 'unavailable' } }, { status: 200, body: null, malformed: true }, { status: 502, body: null }])
    assert.equal(W.classifyDecide(raw).kind, 'unknown', JSON.stringify(raw));
});

