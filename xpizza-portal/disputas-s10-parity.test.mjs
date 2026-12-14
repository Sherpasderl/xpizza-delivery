// «Disputas» (U3) — the contract fake HELD to 3a's REAL S10 handlers at S10 FINAL (61f0e8c7b). Each cell builds ONE server state twice:
// in a real payouts world (disputas-s10-world.mjs: every input from a real writer, the dispute opened / completed / held / decided /
// awarded by the real cores) and in the fake (disputas-contract-fake.mjs), then asks both the SAME questions the page asks and requires
// the same answers: statuses, refusal codes, which queue lists the dispute, the nav booleans, the keys and value types of every answer,
// and what the client's own wire functions make of them. A fake that drifts from the server goes red here.
// Run: node --test xpizza-portal/disputas-s10-parity.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { s10World, ADMIN, ADMIN_DRV, S10_FINAL } from './disputas-s10-world.mjs';
import { s4Snapshot } from './real-backend.mjs';
import { readFileSync } from 'node:fs';
import { makeDisputesFake } from './disputas-contract-fake.mjs';
import * as W from './disputas-wire.js';

const H = 3600e3;
// the shape of an answer: keys (sorted) and value types, recursively; arrays by their first element
function shape(v, path = '', out = {}) {
  if (v === null) out[path] = 'null';
  else if (Array.isArray(v)) { out[path] = 'array'; if (v.length) shape(v[0], `${path}[]`, out); }
  else if (typeof v === 'object') { out[path] = `{${Object.keys(v).sort().join(',')}}`; for (const k of Object.keys(v)) shape(v[k], path ? `${path}.${k}` : k, out); }
  else out[path] = typeof v;
  return out;
}
// both backends, one state: real(w) and fake(f) each return the dispute id; the fake runs on the real world's clock
async function both(real, fake, worldOpts) {
  const w = await s10World(worldOpts); w.as(ADMIN);
  const f = makeDisputesFake({ now: () => w.c.t }); f.users.set(ADMIN, { admin: true, driver: false, ...(worldOpts && worldOpts.adminName !== undefined ? { name: worldOpts.adminName } : {}) }); f.as(ADMIN);   // the same token claims on both
  const rid = await real(w), fid = await fake(f, w);
  const ask = async (b, id, fn, x = {}) => b.call(fn, x.body ? { method: 'POST', body: { dispute_id: id, ...x.body } } : { params: fn === 'getDisputeEvidence' ? { dispute_id: id } : x.params });
  return { w, f, rid, fid, ask: (fn, x) => Promise.all([ask(w, rid, fn, x), ask(f, fid, fn, x)]) };
}
const ids = (r) => (r.body.rows || []).map((x) => x.dispute_id);
// the same question to both: equal status and error; equal shape; the queues list the dispute in the same views
async function same(B, label) {
  for (const v of ['pending', 'review', 'resolved']) {
    const [a, b] = await B.ask('getDisputes', { params: { view: v } });
    assert.equal(a.status, 200, `${label}: real ${v}`); assert.equal(b.status, 200, `${label}: fake ${v}`);
    assert.deepEqual([ids(a).includes(B.rid), ids(a).length], [ids(b).includes(B.fid), ids(b).length], `${label}: «${v}» lists it on both`);
    if (a.body.rows.length) assert.deepEqual(shape(b.body.rows[0]), shape(a.body.rows[0]), `${label}: «${v}» row keys and types`);
    if (a.body.rows.length) {
      const [ra, rb] = [a.body.rows[0], b.body.rows[0]];
      assert.deepEqual([rb.order_ref === rb.order_id, typeof rb.order_ref], [ra.order_ref === ra.order_id, typeof ra.order_ref], `${label}: «${v}» order_ref is the order id, as the server answers it`);
      assert.equal(ra.order_ref, ra.order_id, `${label}: premise: the REAL row's order_ref is its order id`);
      assert.deepEqual([rb.state, rb.eligibility, rb.init_done, rb.code, rb.decide_by === null, rb.review_since === null, rb.decided_at],
        [ra.state, ra.eligibility, ra.init_done, ra.code, ra.decide_by === null, ra.review_since === null, ra.decided_at], `${label}: «${v}» row values (decided_at by value)`);
    }
  }
  const [na, nb] = await B.ask('getDisputes', { params: { view: 'nav' } });
  assert.deepEqual(nb.body, na.body, `${label}: the nav booleans`);
  const [ea, eb] = await B.ask('getDisputeEvidence');
  assert.equal(eb.status, ea.status, `${label}: evidence status`);
  assert.deepEqual(shape(eb.body), shape(ea.body), `${label}: evidence keys and types`);
  if (ea.body.dispute) assert.deepEqual([eb.body.dispute.order_ref === eb.body.dispute.order_id, ea.body.dispute.order_ref === ea.body.dispute.order_id], [true, true], `${label}: evidence order_ref is the order id on both`);
  // Codex #747 P2: the instants by VALUE — the decision, the credit post, the conflict flag (both run on the real world's clock)
  const ts = (e) => (e.body.dispute ? [e.body.dispute.decision && e.body.dispute.decision.at, e.body.dispute.posted_at, e.body.dispute.held_conflict] : null);
  assert.deepEqual(ts(eb), ts(ea), `${label}: the decision / posting instants and the conflict flag (values)`);
  const pa = W.parseEvidence(ea.body), pb = W.parseEvidence(eb.body);
  assert.ok(pa && pb, `${label}: both evidences parse`);
  assert.deepEqual([W.decideMode(pb, B.w.c.t), (W.outcomeOf(pb) || {}).kind, pb.canDecide, pb.initDone, pb.review, pb.charge.verified, pb.decideBy === null],
    [W.decideMode(pa, B.w.c.t), (W.outcomeOf(pa) || {}).kind, pa.canDecide, pa.initDone, pa.review, pa.charge.verified, pa.decideBy === null], `${label}: the client reads both the same`);
  return { ea, eb, pa };
}
async function decideBoth(B, outcome, code, label, extra = {}) {
  const [a, b] = await B.ask('decideDispute', { body: { outcome, code, ...extra } });
  assert.deepEqual([b.status, b.body.error, shape(b.body)], [a.status, a.body.error, shape(a.body)], `${label}: the decide answer`);
  assert.deepEqual(W.classifyDecide(b), W.classifyDecide(a), `${label}: classified the same`);
  return a;
}

test('S10 PARITY: an ok dispute, complete — «Pendientes», the nav, decidable; the decide, then the second decide (already_decided)', async () => {
  const B = await both((w) => w.open('H1'), (f) => f.seed({}));
  const { pa } = await same(B, 'ok');
  assert.equal(W.decideMode(pa, B.w.c.t), 'decide', 'premise: the real one is decidable');
  assert.equal((await decideBoth(B, 'won', 'evidence_supports_restaurant', 'decide')).status, 200);
  const { ea, eb } = await same(B, 'decided');
  // G3 (3a 043ad5e55): a token with no name claim ⇒ nothing stored ⇒ by_name null on both («Sherpa»)
  assert.deepEqual([ea.body.dispute.decision.by_name, eb.body.dispute.decision.by_name], [null, null], 'no name claim ⇒ by_name null on both');
  assert.equal((await decideBoth(B, 'lost', 'other_lost', 'again')).body.error, 'already_decided');
});

test('S10 PARITY 🔴 INCOMPLETE + HELD IN THE QUEUE (Codex #710 P2): listed in «En revisión» with init_done false, no deadline, counted by the nav; decide refused (not_initialized ⇒ the preparing notice); completed ⇒ «Pendientes»', async () => {
  for (const held of [false, true]) {
    const label = held ? 'held' : 'incomplete';
    const B = await both((w) => w.openIncomplete('H1', { held }), (f) => f.seed({ init_done: false }));
    const [rv] = await B.ask('getDisputes', { params: { view: 'review' } });
    assert.deepEqual(rv.body.rows.map((r) => [r.dispute_id, r.init_done, r.decide_by, Number.isSafeInteger(r.review_since)]), [[B.rid, false, null, true]], `🔴 ${label}: the REAL review queue lists it`);
    const { pa } = await same(B, label);
    assert.equal(W.decideMode(pa, B.w.c.t), 'preparing', `🔴 ${label}: the client shows the preparing notice, never the controls`);
    for (const [o, c] of [['won', 'evidence_supports_restaurant'], ['lost', 'missing_item_confirmed']]) {
      const a = await decideBoth(B, o, c, `${label} ${o}`);
      assert.deepEqual([a.status, a.body.error, W.classifyDecide(a).kind], [409, 'not_initialized', 'preparing'], `🔴 ${label}: decide refused`);
    }
    assert.equal(await B.w.finish(B.rid), 'completed', 'premise: the REAL completion');
    B.f.st.disputes.get(B.fid).init_done = true; B.f.st.disputes.get(B.fid).review_since = null; B.f.st.disputes.get(B.fid).decide_by = B.w.row(B.rid).decide_by;
    await same(B, `${label} → completed`);
  }
});

test('S10 PARITY: a review dispute (a cancelled order, no delivery stamp) — «En revisión», «Sin registro» for the driver, decidable by a person', async () => {
  const B = await both((w) => w.open('H2'), (f) => f.seed({ eligibility: 'review', driver: null, previous: ['Ana'] }));   // H2: delivered by a driver, then cancelled — no stamp, one earlier name
  const { pa } = await same(B, 'review');
  assert.deepEqual([pa.review, pa.delivery.by, W.decideMode(pa, B.w.c.t)], [true, null, 'decide']);
});

test('S10 PARITY: an admin who also drives — readable, not decidable (403 not_independent)', async () => {
  const B = await both((w) => w.open('H1'), (f) => { f.users.set(ADMIN_DRV, { admin: true, driver: true, name: 'Beto' }); return f.seed({}); });
  B.w.as(ADMIN_DRV); B.f.as(ADMIN_DRV);
  const { pa } = await same(B, 'driver');
  assert.equal(W.decideMode(pa, B.w.c.t), 'driver');
  assert.equal((await decideBoth(B, 'won', 'other_won', 'driver')).body.error, 'not_independent');
});

test('S10 PARITY: the charge\'s money does not verify (G9) — readable, the preparing notice, 409 money_unverified; even an incomplete one says money first', async () => {
  const B = await both((w) => w.open('H1'), (f) => f.seed({ charge: { verified: false, amount_cents: 30000, week_id: 'x', week_from: 1, week_to: 2 } }));
  B.w.tamper('H1');
  const { pa } = await same(B, 'unverified');
  assert.equal(W.decideMode(pa, B.w.c.t), 'preparing');
  assert.equal((await decideBoth(B, 'won', 'other_won', 'unverified')).body.error, 'money_unverified');
  const C = await both((w) => w.openIncomplete('H1'), (f) => f.seed({ init_done: false, charge: { verified: false, amount_cents: 30000, week_id: 'x', week_from: 1, week_to: 2 } }));
  C.w.tamper('H1');
  assert.equal((await decideBoth(C, 'won', 'other_won', 'unverified + incomplete')).body.error, 'money_unverified');
});

test('S10 PARITY: past the deadline — before the worker 409 expired and no controls; the REAL SLA award ⇒ «Vencida»; urgent under 6 h', async () => {
  const B = await both((w) => w.open('H1'), (f) => f.seed({}));
  const due = B.w.row(B.rid).decide_by;
  B.f.st.disputes.get(B.fid).decide_by = due;   // the same deadline on both
  B.w.c.t = due - H;
  await same(B, 'urgent');
  const [na] = await B.ask('getDisputes', { params: { view: 'nav' } });
  assert.deepEqual(na.body, { has_pending: true, urgent: true }, 'premise: urgent on the real nav');
  B.w.c.t = due + 60e3;
  await same(B, 'past due');
  assert.equal((await decideBoth(B, 'won', 'other_won', 'expired')).body.error, 'expired');
  assert.equal((await B.w.sla(B.rid)).sla_won, 1, 'premise: the REAL worker awarded it');
  B.f.expire(B.fid);
  const { pa } = await same(B, 'sla');
  assert.equal(W.outcomeOf(pa).kind, 'expired');
});

test('S10 PARITY: the deadline comes with the money unverified — the REAL worker MOVES it to review (no award)', async () => {
  const B = await both((w) => w.open('H1'), (f) => f.seed({ charge: { verified: false, amount_cents: 30000, week_id: 'x', week_from: 1, week_to: 2 } }));
  B.f.st.disputes.get(B.fid).decide_by = B.w.row(B.rid).decide_by;
  B.w.tamper('H1');
  await B.w.sla(B.rid);
  assert.equal(B.w.row(B.rid).eligibility, 'review', 'premise: the REAL worker moved it');
  B.f.slaToReview(B.fid);
  await same(B, 'moved');
});

test('S10 PARITY: refusals — a bad body (400), an unknown or malformed id, a bad view or cursor, a merchant token (403 not_authorized)', async () => {
  const B = await both((w) => w.open('H1'), (f) => f.seed({}));
  for (const [label, body] of [['extra key', { outcome: 'won', code: 'other_won', x: 1 }], ['code of the other outcome', { outcome: 'won', code: 'other_lost' }],
    ['note > 500', { outcome: 'lost', code: 'other_lost', note: 'a'.repeat(501) }], ['no outcome', { code: 'other_won' }],
    ['a note with a line break (Codex #747 P2)', { outcome: 'lost', code: 'other_lost', note: 'Primera línea\nSegunda línea' }],
    ['a note with a tab', { outcome: 'won', code: 'other_won', note: 'a\tb' }], ['a note that is not text', { outcome: 'won', code: 'other_won', note: 5 }]]) {
    const [a, b] = await B.ask('decideDispute', { body });
    assert.deepEqual([b.status, b.body.error], [a.status, a.body.error], label); assert.equal(a.status, 400, label);
  }
  const unknown = 'f'.repeat(64);
  for (const [fn, x] of [['getDisputeEvidence', { params: { dispute_id: unknown } }], ['getDisputeEvidence', { params: { dispute_id: 'nope' } }],
    ['decideDispute', { method: 'POST', body: { dispute_id: unknown, outcome: 'won', code: 'other_won' } }],
    ['getDisputes', { params: { view: 'all' } }], ['getDisputes', { params: { view: 'pending', cursor: 'c50' } }], ['getDisputes', { params: { view: 'resolved', cursor: `1_${unknown}` } }]]) {
    const [a, b] = [await B.w.call(fn, x), await B.f.call(fn, x)];
    assert.deepEqual([b.status, b.body.error], [a.status, a.body.error], `${fn} ${JSON.stringify(x)}`);
  }
  // independence is checked BEFORE the row is read: an admin who drives gets 403 even for an unknown id
  B.w.as(ADMIN_DRV); B.f.users.set(ADMIN_DRV, { admin: true, driver: true, name: 'Beto' }); B.f.as(ADMIN_DRV);
  { const x = { method: 'POST', body: { dispute_id: unknown, outcome: 'won', code: 'other_won' } }; const [a, b] = [await B.w.call('decideDispute', x), await B.f.call('decideDispute', x)];
    assert.deepEqual([b.status, b.body.error], [a.status, a.body.error], 'driver + unknown id'); assert.deepEqual([a.status, a.body.error], [403, 'not_independent']); }
  B.w.as('ownerX1'); B.f.users.set('ownerX1', { admin: false }); B.f.as('ownerX1');
  const [a, b] = await B.ask('getDisputes', { params: { view: 'pending' } });
  assert.deepEqual([b.status, b.body.error], [a.status, a.body.error]); assert.deepEqual([a.status, a.body.error], [403, 'not_authorized']);
});

test('S10 PARITY: the note is stored as S10 noteOf normalizes it — trimmed; blank ⇒ null; ≤ 500 after the trim', async () => {
  for (const [note, want] of [['  Revisado en cocina.  ', 'Revisado en cocina.'], ['   ', null], [` ${'a'.repeat(500)} `, 'a'.repeat(500)]]) {
    const B = await both((w) => w.open('H1'), (f) => f.seed({}));
    assert.equal((await decideBoth(B, 'lost', 'other_lost', 'note', { note })).status, 200, JSON.stringify(note).slice(0, 30));
    const [ea, eb] = await B.ask('getDisputeEvidence');
    assert.deepEqual([ea.body.dispute.decision.note, eb.body.dispute.decision.note], [want, want], `the stored note ${JSON.stringify(note).slice(0, 30)}`);
  }
});

test('S10 PARITY: a won decision whose credit post is DEFERRED (the op write died) or CONFLICTED (another op holds its id) — the same instants and flags on both', async () => {
  const B = await both((w) => w.open('H1'), (f) => f.seed({ post: 'defer' }));
  assert.equal((await B.w.deferPosting(() => decideBoth(B, 'won', 'other_won', 'deferred'))).status, 200, 'premise: the decision commits');
  const { ea } = await same(B, 'deferred');
  assert.deepEqual([ea.body.dispute.posted_at, ea.body.dispute.held_conflict], [null, false], 'premise: the REAL credit is not posted yet');
  B.w.c.t += H;
  await B.w.worker(); B.f.postLater(B.fid);
  const { ea: e2 } = await same(B, 'deferred → posted by the worker');
  assert.equal(e2.body.dispute.posted_at, B.w.c.t, 'posted at the worker\'s instant, not the decision\'s');
  const C = await both((w) => w.open('H1'), (f) => f.seed({ post: 'conflict' }));
  C.w.conflictPost(C.rid);
  assert.equal((await decideBoth(C, 'won', 'other_won', 'conflict')).status, 200, 'premise: the decision commits');
  const { ea: e3 } = await same(C, 'conflicted');
  assert.deepEqual([e3.body.dispute.posted_at, e3.body.dispute.held_conflict], [null, true], 'premise: the REAL post conflicted');
});

// dispute.test.js RESOLVED-30D's pattern: ONE real dispute as the template, 118 copies under fixed ids with tied values (groups of 4)
async function pageAll(b, view, mask) {
  const seen = [], curs = []; let cursor; let n = 0;
  do {
    const r = await b.call('getDisputes', { params: { view, ...(cursor ? { cursor } : {}) } });
    assert.equal(r.status, 200, `${view} page ${n}`);
    seen.push(...r.body.rows.map((x) => mask(x.dispute_id))); cursor = r.body.next_cursor; curs.push(cursor && cursor.replace(/_[0-9a-f]{64}$/, (m) => `_${mask(m.slice(1))}`)); n += 1;
  } while (cursor && n < 10);
  return { seen, curs };
}
test('S10 PARITY (Codex #747): multi-page cursors — «Resueltas» (decided_at, newest first) and «Pendientes» (pending_by, oldest first) page the same rows, order and cursors', async () => {
  const key = (i) => `${'a'.repeat(60)}${String(i).padStart(4, '0')}`;
  // «Resueltas»
  const B = await both((w) => w.open('H1'), (f) => f.seed({}));
  assert.equal((await decideBoth(B, 'lost', 'other_lost', 'template')).status, 200);
  const tr = B.w.row(B.rid); const t = B.w.c.t; const fr = B.f.st.disputes.get(B.fid);
  for (let i = 0; i < 118; i++) {
    const at = t - 1000 - Math.floor(i / 4) * 60000;
    B.w.db.setAt(`${B.w.DM.ROOT}/${key(i)}`, { ...tr, decided_at: at, decision: { ...tr.decision, at } });
    B.f.seed({ dispute_id: key(i), state: 'lost', opened_at: fr.opened_at, decide_by: fr.decide_by, decision: { ...fr.decision, at } });
  }
  const mB = (id) => (id === B.rid || id === B.fid ? 'TEMPLATE' : id);
  const [ra, rb] = [await pageAll(B.w, 'resolved', mB), await pageAll(B.f, 'resolved', mB)];
  assert.deepEqual([ra.seen.length, ra.curs.length], [119, 3], 'premise: every REAL row once, three pages');
  assert.deepEqual(rb, ra, '«Resueltas»: the same rows, order and cursors');
  // «Pendientes»: the copies come strictly after the template (no tie with its id), in tied groups of 4
  const C = await both((w) => w.open('H1'), (f) => f.seed({}));
  const tp = C.w.row(C.rid); const fp = C.f.st.disputes.get(C.fid);
  C.f.st.disputes.get(C.fid).decide_by = tp.decide_by;
  for (let i = 0; i < 118; i++) {
    const by = tp.decide_by + (1 + Math.floor(i / 4)) * 60000;
    C.w.db.setAt(`${C.w.DM.ROOT}/${key(i)}`, { ...tp, pending_by: by, decide_by: by });
    C.f.seed({ dispute_id: key(i), opened_at: fp.opened_at, decide_by: by });
  }
  const mC = (id) => (id === C.rid || id === C.fid ? 'TEMPLATE' : id);
  const [pa, pb] = [await pageAll(C.w, 'pending', mC), await pageAll(C.f, 'pending', mC)];
  assert.deepEqual([pa.seen.length, pa.curs.length], [119, 3], 'premise: every REAL row once, three pages');
  assert.deepEqual(pb, pa, '«Pendientes»: the same rows, order and cursors');
});

test('snapshot paths (Codex #747 P3): a ref or extra that could be read as a git option, or leaves the repository, is refused BEFORE git runs', () => {
  for (const bad of ['--add-file=/etc/hosts', '-x', '/etc/hosts', '../outside', 'xpizza-driver/../../x', ''])
    assert.throws(() => s4Snapshot(S10_FINAL, [bad]), /repository-relative/, JSON.stringify(bad));
  assert.throws(() => s4Snapshot('--output=/tmp/x'), /never an option/);
  assert.ok(readFileSync(new URL('./real-backend.mjs', import.meta.url), 'utf8').includes("'archive', '--format=tar', ref, '--', 'xpizza-functions'"), '`--` ends git options before the paths');
});

test('S10 PARITY G3: the decider\'s display name — a named token ⇒ both store and serve the trimmed name; an email claim ⇒ null on both', async () => {
  for (const [claim, want] of [['  Ana López ', 'Ana López'], ['ana@sherpa.hn', null]]) {
    const B = await both((w) => w.open('H1'), (f) => f.seed({}), { adminName: claim });
    assert.equal((await decideBoth(B, 'won', 'evidence_supports_restaurant', `named ${want}`)).status, 200);
    const { ea, eb } = await same(B, `decided (${claim})`);
    assert.equal(ea.body.dispute.decision.by_name, want, `premise: the REAL decide + reader serve ${JSON.stringify(want)}`);
    assert.equal(eb.body.dispute.decision.by_name, want, `🔴 G3: the fake serves the same decider name (${claim})`);
  }
});
