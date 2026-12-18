'use strict';
// G6 S5a / B13 (PLAN-5f-G6-B13-admin-cores r0 D-6 D-7, r1 §4 §5 §9, r2 §3, r3 §1; PLAN-5f-B13-S5-build-order §8) — the readiness
// evaluator and the brand's activation / deactivation. Every world is built by the REAL writers (test/_activation-world.js): the
// created brand, the accepted owner, the materialized branch, the published + certified menu, the published config, the paired
// handheld, the monitor's observation — then the REAL wrapper (admin/endpoint.js) and the REAL audit sweep in the fake's seams.
//   AA-ITEMS      each item is unmet until ITS real writer runs, with its own hint; flipping one changes exactly that key
//   AA-ROUTING    the deployed endpoints pass no routing reader: a brand never on ⇒ routing_not_ready, nothing written
//   AA-ACTIVATE   off → on: brand on + ever_activated, founding_rid gone, the branch a member and active — one committed record
//   AA-RECHECK    preview green, then one fact changes before the commit ⇒ not_ready from the WRITER, nothing written
//   AA-OPEN       empty open; the first branch omitted on a first launch; an already-on brand; a stale generation
//   AA-CLOSE      A + B on → off → B unready → open [A] ⇒ committed, B closed FIRST; open [A, B] ⇒ not_ready naming B
//   AA-ORDERS     an excluded branch holding a scheduled order ⇒ not_ready (closing), nothing written
//   AA-RESUME     a crash after each step ⇒ the retry finishes; the brand is never on while an unevaluated branch is active
//   AA-STALE      an excluded branch edited between the plan and its close ⇒ abort, the brand still off
//   AA-INTEGRITY  green for generation N, publish N + 1 ⇒ integrity_pending; the monitor observes N + 1 ⇒ ok; red / stale / unavailable
//   AA-VOID       the sweep voids before the first write ⇒ audit_voided, nothing changed, ONE refused record (both first targets);
//                 the first write then the sweep ⇒ committed, the retry finishes; a voided joiner runs no later step
//   AA-TARGET     an attempt whose audit row names another node than the plan's first write ⇒ stale, nothing written
//   AA-DEACTIVATE on → off, audited on the brand record; stale / not_on; a void; the branches keep their own state
//   AA-E8-FOUR    the single-branch open asks ONLY for today's four facts (config / integrity / routing are never read)
//   AA-CONTRACT   KEYS and HINTS are what the portal maps (xpizza-portal/restaurantes-logic.js)
//   AA-LAST       adminGetBrand.last_change = { kind, at } of the newest committed admin change — never who
//   AA-PII        nothing but ids, field names and numbers in the audit rows and records of these ops
// Run: node admin/admin-activate.test.js
const assert = require('assert');
const { readFileSync } = require('fs');
const { join } = require('path');
const { world, NOW, quiet, clone } = require('../test/_activation-world');
const S = require('../branches/branch-store');
const READY = require('../branches/readiness');
const RR = require('../branches/activation-readers');
const D = require('../merchant/merchant-devices');
const { resolveBrand } = require('../merchant/merchant-brand');
const { handleOf } = require('../test/_formless-world');
const { gated } = require('../test/_gated-db');
const SEED = require('../seed_identity');

let n = 0; const fails = [];
let finished = false;
process.on('exit', (code) => { if (!finished && code === 0) { console.log(`admin-activate: the run ended before its last cell (${n} passed)`); process.exitCode = 1; } });
async function cell(label, fn) { try { await fn(label.split(':')[0]); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label.split(':')[0]}: ${e.message}`); } }

const MIN = 60 * 1000;
const unmetOf = (items) => items.filter((i) => !i.ok).map((i) => `${i.key}:${i.fix_hint}`);
const keysOf = (items) => items.map((i) => i.key);
const preview = async (w, b, open) => (await w.call('adminGetReadiness', { brand_id: b, open, expected_generation: w.gen(b) }));
const activate = (w, b, open, at) => w.call('adminActivateBrand', { brand_id: b, open, expected_generation: w.gen(b) }, at === undefined ? w.tick() : at);
const deactivate = (w, b, at) => w.call('adminDeactivateBrand', { brand_id: b, expected_generation: w.gen(b) }, at === undefined ? w.tick() : at);
const identity = (w, rid) => w.db.get(`restaurants/${rid}/identity`);
const activeOf = (w, rids) => rids.map((r) => identity(w, r).active);
const outcomes = (w, op) => w.records().filter((r) => r.op === op).map((r) => r.outcome).sort();
class HttpsError extends Error { constructor(code, message) { super(message); this.code = code; } }
// the brand's business state (audit bookkeeping aside), for «nothing written»
const stateOf = (w, b, rids) => clone({ brand: (() => { const x = clone(w.db.get(`brands/${b}`)); delete x.audit_keys; return x; })(), ids: rids.map((r) => { const x = clone(identity(w, r)); if (x) delete x.audit_keys; return x; }), lock: w.db.get(`brand_ops/${b}`) });
// a brand with TWO ready branches, on (A = the first branch, B = the second)
async function twoOn(w, name = 'Taquería Sol') {
  const c = await w.readyBrand(name);
  const B = await w.secondBranch(c.brandId);
  await w.readyBranch(B);
  const a = await activate(w, c.brandId, [c.rid, B]);
  assert.strictEqual(a.status, 200, `setup — A + B on: ${JSON.stringify(a.body)}`);
  return { b: c.brandId, A: c.rid, B };
}
// a second publication through the editor's own path (a price edit), as the brand's owner
async function republish(w, brandId, rid) {
  const h = handleOf({ fs: w.fs, rtdb: w.db, loc: rid, catalogId: brandId, uid: 'ownerN1' });
  const g = await h.get(); assert.strictEqual(g.status, 200, `setup — the editor's read: ${JSON.stringify(g.body).slice(0, 200)}`);
  const src = clone(g.body.source); src.items[0].price += 5; src.items[0].display.price = src.items[0].price;
  const s = await h.save(src, g.body.sourceUpdateTime); assert.strictEqual(s.status, 200, `setup — the save: ${JSON.stringify(s.body).slice(0, 200)}`);
  const p = await h.publish(s); assert.strictEqual(p.status, 200, `setup — the second publication: ${JSON.stringify(p.body).slice(0, 200)}`);
}

(async () => {
  await cell('AA-ITEMS: each item is unmet until its own real writer runs — one hint each, one key at a time', async (L) => {
    const w = await world({ routing: true });
    const c = await w.create(); const b = c.brandId; const rid = c.rid;
    // a draft-only brand: its first branch is not materialized — the identity does not exist
    const p0 = await preview(w, b, [rid]);
    assert.deepStrictEqual([p0.status, p0.body.ready, keysOf(p0.body.branches[0].items)], [200, false, READY.KEYS], `🔴 ${L}: seven items, in KEYS order — ${JSON.stringify(p0.body)}`);
    assert.deepStrictEqual(unmetOf(p0.body.branches[0].items), ['identity:identity_location', 'team:no_owner_or_manager', 'handheld:no_handheld_online', 'catalog:catalog_not_published', 'catalog_integrity:integrity_pending', 'config:config_unconfigured', 'routing:routing_invalid'], `🔴 ${L}: nothing is ready on a fresh brand`);
    const step = async (what, run, gone) => {
      const before = unmetOf((await preview(w, b, [rid])).body.branches[0].items);
      await run();
      const after = unmetOf((await preview(w, b, [rid])).body.branches[0].items);
      const k = (l) => l.map((x) => x.split(':')[0]);
      assert.deepStrictEqual(k(before).filter((x) => !k(after).includes(x)), gone, `🔴 ${L} ${what}: exactly ${gone.join(' + ')} became ready (${before.join(', ')} → ${after.join(', ')})`);
      return after;
    };
    await step('materialize', () => w.materialize(rid, c.draftToken), ['identity', 'routing']);   // the routing-valid identity IS the located identity
    await step('owner accepts', () => w.acceptOwner(c.inviteId), ['team']);
    const pub = await step('menu published', () => w.publishMenu(b, rid), []);
    assert.ok(pub.includes('catalog:catalog_not_certified'), `🔴 ${L}: a published menu Sherpa has not certified says so — ${pub.join(', ')}`);
    await step('certified', () => w.certify(b), ['catalog']);
    await step('config saved + published', () => w.config(rid), ['config']);
    // a later save whose publication is deferred: the projection is behind its source until «Publicar ahora»
    const rev = await w.configBehind(rid);
    assert.ok(unmetOf((await preview(w, b, [rid])).body.branches[0].items).includes('config:config_behind'), `🔴 ${L}: a config whose publication is deferred is «behind»`);
    await step('config published again', async () => { const r = await w.call('adminPublishConfig', { rid, expected_rev: rev }); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); }, ['config']);
    await step('handheld paired + seen', () => w.handheld(rid), ['handheld']);
    await step('the monitor observes the active generation', () => w.observe(b), ['catalog_integrity']);
    const done = await preview(w, b, [rid]);
    assert.deepStrictEqual([done.body.ready, unmetOf(done.body.branches[0].items), done.body.closes, done.body.closing], [true, [], [], []], `🔴 ${L}: ready — ${JSON.stringify(done.body)}`);
    assert.strictEqual(w.records().filter((r) => r.op === 'adminGetReadiness').length, 0, 'a preview is a read: it leaves no audit record');
  });

  await cell('AA-ROUTING: the deployed endpoints pass no routing reader — a brand never on answers routing_not_ready, nothing written', async (L) => {
    const w = await world();   // no routing reader, as admin/functions.js
    const c = await w.readyBrand(); const b = c.brandId;
    const p = await preview(w, b, [c.rid]);
    assert.deepStrictEqual([p.body.ready, unmetOf(p.body.branches[0].items)], [false, ['routing:routing_not_ready']], `🔴 ${L}: the one unmet item — ${JSON.stringify(p.body)}`);
    const before = stateOf(w, b, [c.rid]);
    const a = await activate(w, b, [c.rid]);
    assert.deepStrictEqual([a.status, a.body.error], [409, 'not_ready'], `🔴 ${L}: refused by the writer — ${JSON.stringify(a.body)}`);
    assert.deepStrictEqual(unmetOf(a.body.branches[0].items), ['routing:routing_not_ready'], `🔴 ${L}: the writer names the item`);
    assert.deepStrictEqual(stateOf(w, b, [c.rid]), before, `🔴 ${L}: nothing written`);
    assert.deepStrictEqual(outcomes(w, 'adminActivateBrand'), ['refused:not_ready']);
    // the seam is G1's: the deployed functions and the readers carry no routing reader
    const fn = readFileSync(join(__dirname, 'functions.js'), 'utf8');
    assert.ok(!/routingReader/.test(fn), `🔴 ${L}: admin/functions.js passes no routing reader`);
    assert.deepStrictEqual(Object.keys(RR.activationReaders(w.db, b, w.fs)).sort(), ['catalog', 'catalogMoved', 'config', 'integrity', 'menuPublished', 'teamCount'], `🔴 ${L}: the activation readers carry no routing reader`);
  });

  await cell('AA-ACTIVATE: off → on — brand on + ever_activated, founding_rid gone, the branch a member and active; one committed record, published', async (L) => {
    const w = await world({ routing: true });
    const c = await w.readyBrand(); const b = c.brandId; const rid = c.rid;
    const v0 = identity(w, rid).version; const at = w.tick();
    const a = await activate(w, b, [rid], at);
    assert.deepStrictEqual([a.status, a.body], [200, { ok: true, brand_id: b, generation: 2, opened: [rid], closed: [], outcome: 'committed' }], `🔴 ${L}: the reply — ${JSON.stringify(a.body)}`);
    const brand = w.db.get(`brands/${b}`);
    assert.deepStrictEqual([brand.activation, brand.ever_activated, brand.founding_rid, brand.locations, brand.projection_gen], [{ state: 'on', since: at }, true, undefined, { [rid]: 'member' }, 2], `🔴 ${L}: the brand record`);
    assert.deepStrictEqual([identity(w, rid).active, identity(w, rid).version, identity(w, rid).active_changed_at], [true, v0 + 1, at], `🔴 ${L}: the branch is open`);
    const rec = w.record();
    assert.deepStrictEqual([rec.op, rec.outcome, rec.target, rec.summary, rec.prior_rev, rec.new_rev], ['adminActivateBrand', 'committed', { brand_id: b }, { expected_version: 1, fields: ['activation'], open: 1 }, 1, 2], `🔴 ${L}: one committed record, generations as revisions`);
    assert.deepStrictEqual(Object.keys(brand.audit_keys), [w.lastKey()], `🔴 ${L}: the proof sits on the brand record — the first write when nothing is closed`);
    assert.deepStrictEqual([w.db.get('admin_audit_outbox'), w.db.get(`brand_ops/${b}`)], [null, null], 'the intent is closed, the lock released');
    assert.ok(w.db.get(`public/brands/${b}`), `🔴 ${L}: the public projection is published after the commit`);
    const head = (await w.brand(b)).brand;
    assert.deepStrictEqual([head.chip, head.activation_state, head.ever_activated, head.generation], ['active', 'on', true, 2], `🔴 ${L}: adminGetBrand`);
    // a second activation of an on brand
    const again = await activate(w, b, [rid]);
    assert.deepStrictEqual([again.status, again.body.error], [409, 'brand_already_on'], `🔴 AA-OPEN: an already-on brand`);
    const pv = await preview(w, b, [rid]);
    assert.deepStrictEqual([pv.status, pv.body], [409, { error: 'brand_already_on' }], `🔴 AA-OPEN: the preview of an already-on brand says so (never a readiness list)`);
  });

  await cell('AA-RECHECK: preview green, then one fact changes before the commit ⇒ not_ready from the writer — nothing written', async (L) => {
    const w = await world({ routing: true });
    const c = await w.readyBrand(); const b = c.brandId; const rid = c.rid;
    assert.strictEqual((await preview(w, b, [rid])).body.ready, true, 'premise: the preview is green');
    // the handheld is revoked (the real revoke) between the preview and the commit
    const hh = Object.keys(w.db.get(`restaurants/${rid}/handhelds`))[0];
    await D.revokeDevice({ db: w.db, resolveBrand, HttpsError, now: () => w.tick(), adminAuth: { updateUser: async () => ({}), revokeRefreshTokens: async () => ({}) } }, { uid: 'ownerN1', token: {} }, { rid, uid: hh });
    const before = stateOf(w, b, [rid]);
    const a = await activate(w, b, [rid]);
    assert.deepStrictEqual([a.status, a.body.error], [409, 'not_ready'], `🔴 ${L}: the writer's own evaluation — ${JSON.stringify(a.body)}`);
    assert.deepStrictEqual(unmetOf(a.body.branches[0].items), ['handheld:no_handheld_online'], `🔴 ${L}: the writer names the item`);
    assert.deepStrictEqual(stateOf(w, b, [rid]), before, `🔴 ${L}: nothing written`);
    assert.deepStrictEqual(outcomes(w, 'adminActivateBrand'), ['refused:not_ready']);
  });

  await cell('AA-OPEN: an empty open, the first branch omitted on a first launch, a stale generation, a branch that is not the brand\'s', async (L) => {
    const w = await world({ routing: true });
    const c = await w.readyBrand(); const b = c.brandId; const A = c.rid;
    const B = await w.secondBranch(b); await w.readyBranch(B);
    const before = stateOf(w, b, [A, B]);
    const empty = await activate(w, b, []);
    assert.deepStrictEqual([empty.status, empty.body], [409, { error: 'open_required' }], `🔴 ${L}: an empty open — ${JSON.stringify(empty.body)}`);
    const noFirst = await activate(w, b, [B]);
    assert.deepStrictEqual([noFirst.status, noFirst.body], [409, { error: 'open_required', rid: A }], `🔴 ${L}: the first branch omitted on a first launch — ${JSON.stringify(noFirst.body)}`);
    const stale = await w.call('adminActivateBrand', { brand_id: b, open: [A], expected_generation: w.gen(b) + 1 });
    assert.deepStrictEqual([stale.status, stale.body], [409, { error: 'stale' }], `🔴 ${L}: a stale generation`);
    const foreign = await activate(w, b, [A, 'otra_marca_centro']);
    assert.deepStrictEqual([foreign.status, foreign.body], [409, { error: 'not_staged', rids: ['otra_marca_centro'] }], `🔴 ${L}: a branch the brand does not list`);
    const twice = await activate(w, b, [A, A]);
    assert.deepStrictEqual([twice.status, twice.body.error], [409, 'open_required'], `🔴 ${L}: a branch named twice`);
    assert.deepStrictEqual(stateOf(w, b, [A, B]), before, `🔴 ${L}: nothing written by any of them`);
    for (const p of [[], [B]]) assert.strictEqual((await preview(w, b, p)).body.error, 'open_required', `🔴 ${L}: the preview answers the same`);
    const sp = await w.call('adminGetReadiness', { brand_id: b, open: [A], expected_generation: 9 });
    assert.deepStrictEqual([sp.status, sp.body], [409, { error: 'stale' }], `🔴 ${L}: a stale preview`);
    const nf = await w.call('adminActivateBrand', { brand_id: 'no_existe', open: ['no_existe_centro'], expected_generation: 1 });
    assert.deepStrictEqual([nf.status, nf.body, w.db.get('admin_audit_outbox')], [404, { error: 'not_found' }, null], `🔴 ${L}: no brand ⇒ 404 before any attempt is recorded`);
    for (const body of [{ brand_id: b, open: [A] }, { brand_id: b, open: 'x', expected_generation: 1 }, { brand_id: b, open: [A], expected_generation: 1, extra: 1 }, { brand_id: b, open: [7], expected_generation: 1 }]) {
      assert.strictEqual((await w.call('adminActivateBrand', body)).status, 400, `🔴 ${L}: a malformed body ${JSON.stringify(body)}`);
    }
    // with both: the first launch opens exactly what was chosen
    const ok = await activate(w, b, [A, B]);
    assert.deepStrictEqual([ok.status, ok.body.opened, activeOf(w, [A, B]), w.db.get(`brands/${b}/locations`)], [200, [A, B], [true, true], { [A]: 'member', [B]: 'member' }], `🔴 ${L}: both opened — ${JSON.stringify(ok.body)}`);
  });

  await cell('AA-CLOSE: A + B on → off → B unready → open [A] ⇒ committed with B closed first; open [A, B] ⇒ not_ready naming B', async (L) => {
    const w = await world({ routing: true });
    const { b, A, B } = await twoOn(w);
    assert.strictEqual((await deactivate(w, b)).status, 200, 'setup — off');
    assert.deepStrictEqual(activeOf(w, [A, B]), [true, true], 'premise (r1 §4): a deactivation leaves every branch active:true');
    // B becomes unready: its config is edited and the publication is deferred
    await w.configBehind(B);
    const both = await activate(w, b, [A, B]);
    assert.ok(Array.isArray(both.body.branches), `🔴 ${L}: open [A, B] — ${both.status} ${JSON.stringify(both.body)}`);
    assert.deepStrictEqual([both.status, both.body.error, both.body.branches.map((x) => [x.rid, unmetOf(x.items)])], [409, 'not_ready', [[A, []], [B, ['config:config_behind']]]], `🔴 ${L}: open [A, B] names B — ${JSON.stringify(both.body)}`);
    assert.deepStrictEqual(activeOf(w, [A, B]), [true, true], 'nothing written');
    const p = await preview(w, b, [A]);
    assert.deepStrictEqual([p.body.ready, p.body.closes, p.body.closing], [true, [B], [{ rid: B, key: 'closing', ok: true }]], `🔴 ${L}: the preview says B will be closed — ${JSON.stringify(p.body)}`);
    // the order of the writes: B is closed BEFORE the brand goes on
    const vB = identity(w, B).version; const from = w.db.writes.length; const at = w.tick();
    const a = await activate(w, b, [A], at);
    assert.deepStrictEqual([a.status, a.body.opened, a.body.closed], [200, [A], [B]], `🔴 ${L}: committed — ${JSON.stringify(a.body)}`);
    const order = w.db.writes.slice(from).filter(([, path]) => path === `restaurants/${B}/identity` || path === `brands/${b}`).map(([, path]) => path);
    assert.deepStrictEqual(order, [`restaurants/${B}/identity`, `brands/${b}`], `🔴 ${L}: the excluded branch is closed first, then the brand goes on`);
    assert.deepStrictEqual([activeOf(w, [A, B]), identity(w, B).version, identity(w, B).active_changed_at, w.db.get(`brands/${b}/activation/state`)], [[true, false], vB + 1, at, 'on'], `🔴 ${L}: A open, B closed, the brand on`);
    const rec = w.record();
    assert.deepStrictEqual([rec.outcome, rec.prior_rev, rec.new_rev, Object.keys(identity(w, B).audit_keys)], ['committed', vB, vB + 1, [w.lastKey()]], `🔴 ${L}: the proof is on the FIRST write — B's identity`);
    assert.strictEqual((w.db.get(`brands/${b}/audit_keys`) || {})[w.lastKey()], undefined, 'and not on the brand record');
  });

  await cell('AA-ORDERS: an excluded branch holding a scheduled order ⇒ not_ready (closing), nothing written; once it is terminal the activation closes it', async (L) => {
    const w = await world({ routing: true });
    const { b, A, B } = await twoOn(w);
    assert.strictEqual((await deactivate(w, b)).status, 200, 'setup — off');
    await w.db.ref('orders/o_sched').set({ restaurant_id: B, status: 'scheduled' });   // (the order writers are not this slice's)
    const p = await preview(w, b, [A]);
    assert.deepStrictEqual([p.body.ready, p.body.closing], [false, [{ rid: B, key: 'closing', ok: false, fix_hint: 'branch_has_live_orders' }]], `🔴 ${L}: the preview reports it — ${JSON.stringify(p.body)}`);
    const before = stateOf(w, b, [A, B]);
    const a = await activate(w, b, [A]);
    assert.deepStrictEqual([a.status, a.body.error, a.body.closing], [409, 'not_ready', [{ rid: B, key: 'closing', ok: false, fix_hint: 'branch_has_live_orders' }]], `🔴 ${L}: refused naming B — ${JSON.stringify(a.body)}`);
    assert.deepStrictEqual(stateOf(w, b, [A, B]), before, `🔴 ${L}: nothing written`);
    // an order that arrives AFTER the plan, before B's close: the op aborts there, the brand still off
    await w.db.ref('orders/o_sched').update({ status: 'cancelled' });
    w.db.hooks[`restaurants/${B}/identity`] = async () => {};   // (unused: the re-read is before the transaction)
    delete w.db.hooks[`restaurants/${B}/identity`];
    const realOnce = w.db.ref;
    let armed = true;
    w.db.ref = (path) => { const r = realOnce(path); if (armed && path === 'brand_ops/' + b) { const tx = r.transaction.bind(r); r.transaction = async (fn) => { const out = await tx(fn); const cur = w.db.get('brand_ops/' + b); if (armed && cur && cur.step === 'ready' && cur.plan && cur.plan.admit === 'done') { armed = false; w.db.root.orders.o_late = { restaurant_id: B, status: 'scheduled' }; } return out; }; } return r; };
    const late = await activate(w, b, [A]);
    w.db.ref = realOnce;
    assert.deepStrictEqual([late.status, late.body.error, late.body.closing, w.db.get(`brands/${b}/activation/state`), activeOf(w, [A, B])], [409, 'not_ready', [{ rid: B, key: 'closing', ok: false, fix_hint: 'branch_has_live_orders' }], 'off', [true, true]], `🔴 ${L}: an order that arrived after the plan stops the close — ${JSON.stringify(late.body)}`);
    assert.strictEqual(w.db.get(`brand_ops/${b}`), null, 'the op is released: nothing of it was written');
    await w.db.ref('orders/o_late').update({ status: 'delivered' });
    const ok = await activate(w, b, [A]);
    assert.deepStrictEqual([ok.status, ok.body.closed, activeOf(w, [A, B])], [200, [B], [true, false]], `🔴 ${L}: with no outstanding order B is closed — ${JSON.stringify(ok.body)}`);
  });

  await cell('AA-RESUME: a crash after each step ⇒ the retry finishes; the brand is never on while an unevaluated branch is active', async (L) => {
    for (const [what, path, kth] of [['the close of B', (x) => `restaurants/${x.B}/identity`, 1], ['the brand ON', (x) => `brands/${x.b}`, 1], ['the open of A', (x) => `restaurants/${x.A}/identity`, 1]]) {
      const w = await world({ routing: true });
      const x = await twoOn(w); const { b, A, B } = x;
      assert.strictEqual((await deactivate(w, b)).status, 200, 'setup — off');
      // A is closed by its own endpoint so the activation has something to open
      const offA = await S.setBranchActive(w.db, { rid: A, active: false, expectedVersion: identity(w, A).version, now: w.tick() });
      assert.strictEqual(offA.ok, true, 'setup — A closed');
      const body = { brand_id: b, open: [A], expected_generation: w.gen(b) };
      const at = w.tick();
      w.db.failAfter[path(x)] = kth;
      const [crashed] = await quietLines(() => w.call('adminActivateBrand', body, at));
      assert.strictEqual(crashed.status, 503, `🔴 ${L} (${what}): the crash is an outage — ${JSON.stringify(crashed.body)}`);
      const on = w.db.get(`brands/${b}/activation/state`) === 'on';
      assert.ok(!(on && identity(w, B).active === true), `🔴 ${L} (${what}): the brand is never on while B, which nobody evaluated, is active`);
      assert.ok(w.db.get(`brand_ops/${b}`), `${what}: the op waits for a resume`);
      const busy = await w.call('adminActivateBrand', body, at + 1000);
      assert.deepStrictEqual([busy.status, busy.body.error], [409, 'brand_busy'], `${what}: within the lease the brand is busy`);
      // after the lease: the same request takes the op over and finishes it
      const retry = await w.call('adminActivateBrand', body, at + S.LEASE_MS + MIN);
      assert.deepStrictEqual([retry.status, retry.body.opened, retry.body.closed, retry.body.generation], [200, [A], [B], body.expected_generation + 1], `🔴 ${L} (${what}): the retry finishes — ${JSON.stringify(retry.body)}`);
      assert.deepStrictEqual([w.db.get(`brands/${b}/activation`), activeOf(w, [A, B]), w.db.get(`brand_ops/${b}`), w.db.get(`brands/${b}/projection_gen`)], [{ state: 'on', since: at }, [true, false], null, body.expected_generation + 1], `🔴 ${L} (${what}): on, A open, B closed, ONE generation step`);
      assert.deepStrictEqual([identity(w, B).active_changed_at, identity(w, A).active_changed_at], [at, at], `${what}: every write is the op's own (its time), none repeated`);
    }
  });

  await cell('AA-STALE: an excluded branch edited between the plan and its close ⇒ abort — the brand still off, nothing opened', async (L) => {
    const w = await world({ routing: true });
    const { b, A, B } = await twoOn(w);
    assert.strictEqual((await deactivate(w, b)).status, 200, 'setup — off');
    const offA = await S.setBranchActive(w.db, { rid: A, active: false, expectedVersion: identity(w, A).version, now: w.tick() });
    assert.strictEqual(offA.ok, true);
    w.db.hooks[`restaurants/${B}/identity`] = async () => { const r = await S.bumpIdentityVersion(w.db, { rid: B, expectedVersion: identity(w, B).version }); assert.strictEqual(r.ok, true); };
    const a = await activate(w, b, [A]);
    assert.deepStrictEqual([a.status, a.body], [409, { error: 'stale_branch', rid: B }], `🔴 ${L}: the close is a CAS on the version the evaluator read — ${JSON.stringify(a.body)}`);
    assert.deepStrictEqual([w.db.get(`brands/${b}/activation/state`), activeOf(w, [A, B]), w.db.get(`brand_ops/${b}`)], ['off', [false, true], null], `🔴 ${L}: the brand is still off, A was not opened, the op is released`);
    assert.deepStrictEqual(outcomes(w, 'adminActivateBrand').slice(-1), ['refused:stale_branch'], 'audited refused: nothing of it committed');
  });

  await cell('AA-INTEGRITY: green for generation N, publish N + 1 ⇒ integrity_pending; observed ⇒ ok; red, unavailable and old observations', async (L) => {
    const w = await world({ routing: true });
    const c = await w.readyBrand(); const b = c.brandId; const rid = c.rid;
    const items = async () => unmetOf((await preview(w, b, [rid])).body.branches[0].items);
    assert.deepStrictEqual(await items(), [], 'premise: green for generation N');
    await republish(w, b, rid);
    assert.deepStrictEqual(await items(), ['catalog_integrity:integrity_pending'], `🔴 ${L}: N's green never satisfies N + 1`);
    const a = await activate(w, b, [rid]);
    assert.deepStrictEqual([a.status, a.body.error, unmetOf(a.body.branches[0].items)], [409, 'not_ready', ['catalog_integrity:integrity_pending']], `🔴 ${L}: the commit re-reads it — ${JSON.stringify(a.body)}`);
    await w.observe(b, { state: 'violation' });
    assert.deepStrictEqual(await items(), ['catalog_integrity:integrity_red'], `🔴 ${L}: a violation is red`);
    await w.observe(b, { state: 'unavailable' });
    assert.deepStrictEqual(await items(), ['catalog_integrity:integrity_stale'], `🔴 ${L}: an observation with no coverage is stale`);
    const seenAt = w.tick();
    await w.observe(b, { at: seenAt });
    assert.deepStrictEqual(await items(), [], `🔴 ${L}: the monitor observed N + 1 clean ⇒ ok`);
    w.T = seenAt + READY.INTEGRITY_FRESH_MS;
    assert.deepStrictEqual(unmetOf((await w.call('adminGetReadiness', { brand_id: b, open: [rid], expected_generation: w.gen(b) }, w.T)).body.branches[0].items), [], 'exactly 30 min old is still fresh');
    assert.deepStrictEqual(unmetOf((await w.call('adminGetReadiness', { brand_id: b, open: [rid], expected_generation: w.gen(b) }, w.T + 1)).body.branches[0].items), ['catalog_integrity:integrity_stale'], `🔴 ${L}: older than two monitor periods is stale`);
  });

  // Codex #912 P2-1: the pointer is read ONCE per evaluation — published, certified, generation and the observation it is compared
  // with all belong to that one read; a publication that lands during the evaluation ⇒ stale, never a mix of two generations.
  await cell('AA-POINTER: a publication landing between the evaluation\'s reads ⇒ stale, nothing written; then N + 1 must be observed', async (L) => {
    const w = await world({ routing: true });
    const c = await w.readyBrand(); const b = c.brandId; const rid = c.rid;
    assert.strictEqual((await activate(w, b, [rid])).status, 200, 'setup — on');
    assert.strictEqual((await deactivate(w, b)).status, 200, 'setup — off again (the brand was on before)');
    await w.observe(b);
    assert.deepStrictEqual(unmetOf((await preview(w, b, [rid])).body.branches[0].items), [], 'premise: generation N observed green');
    const before = clone([w.db.get(`brands/${b}`), identity(w, rid)]);
    const CF = require('../catalog/catalog-firestore'); const real = CF.getActivePointer; let n = 0; let seenGen = null;
    // the real publisher runs right after the evaluation's FIRST read of the active pointer (the seam is the read itself)
    CF.getActivePointer = async (...args) => { const r = await real(...args); if (++n === 1) { seenGen = r.generation; await republish(w, b, rid); } return r; };
    let a;
    try { a = await activate(w, b, [rid]); } finally { CF.getActivePointer = real; }
    const nowGen = (await real(w.fs, b)).generation;
    assert.deepStrictEqual([n >= 1, nowGen], [true, seenGen + 1], 'premise: the publication landed during the evaluation');
    assert.deepStrictEqual([a.status, a.body.error], [409, 'stale'], `🔴 ${L}: the pointer moved under the evaluation — ${JSON.stringify(a.body)}`);
    assert.deepStrictEqual([clone([w.db.get(`brands/${b}`), identity(w, rid)]), w.db.get(`brand_ops/${b}`)], [before, null], `🔴 ${L}: nothing written (the brand still off, the branch record untouched), the op released`);
    const again = await activate(w, b, [rid]);
    assert.deepStrictEqual([again.status, again.body.error], [409, 'not_ready'], `🔴 ${L}: N's green never passes for N + 1 — ${JSON.stringify(again.body)}`);
    assert.deepStrictEqual(unmetOf(again.body.branches[0].items), ['catalog_integrity:integrity_pending'], `🔴 ${L}: the item names it`);
    await w.observe(b);
    assert.strictEqual((await activate(w, b, [rid])).status, 200, `${L}: observed clean ⇒ activated`);
  });

  // Codex #912 P2-2: an op that resumes BEFORE its first effect (plan saved, pricing admission still pending) is evaluated again, at
  // the current time. The first effect = the first write on a branch identity or the brand record; it exists only after admission.
  await cell('AA-RETRY: interrupted before admission, an integrity violation meanwhile ⇒ the retry is not_ready, nothing opened', async (L) => {
    // two crash points, both BEFORE the first effect: at the pricing admission (plan admit 'pending'), and right before the first
    // business write, the admission already checkpointed (plan admit 'done' — Codex #914: admitted is not «has an effect»)
    for (const [point, admit] of [['platform_config/pricing_meta', 'pending'], ['brands/taqueria_sol', 'done']]) {
      const w = await world({ routing: true });
      const c = await w.readyBrand(); const b = c.brandId; const rid = c.rid;
      const body = { brand_id: b, open: [rid], expected_generation: w.gen(b) };
      const core = () => { const { audit_keys: _k, ...rest } = w.db.get(`brands/${b}`); return JSON.stringify(rest); };   // (the sweep's void mark for the dead attempt is not an effect)
      const at = w.tick(); const brandBefore = core(); const v = identity(w, rid).version;
      w.db.hooks[point] = async () => { throw new Error('outage (test): before the first effect'); };
      const [crashed] = await quietLines(() => w.call('adminActivateBrand', body, at));
      assert.strictEqual(crashed.status, 503, `premise (${admit}): the crash is an outage — ${JSON.stringify(crashed.body)}`);
      const op = w.db.get(`brand_ops/${b}`);
      assert.deepStrictEqual([op && op.kind, op && op.plan && op.plan.admit, core(), identity(w, rid).version], ['activate_brand', admit, brandBefore, v], `premise (${admit}): the plan is saved, no effect`);
      await w.observe(b, { state: 'violation', at: at + MIN });
      await quiet(() => w.sweep(at + S.LEASE_MS));
      const later = at + S.LEASE_MS + MIN;
      assert.deepStrictEqual(unmetOf((await w.call('adminGetReadiness', body, later)).body.branches[0].items), ['catalog_integrity:integrity_red'], 'premise: the preview says red');
      const retry = await w.call('adminActivateBrand', body, later + 1);
      assert.deepStrictEqual([retry.status, retry.body.error], [409, 'not_ready'], admit === 'pending' ? `🔴 ${L}: the retry evaluates again — ${JSON.stringify(retry.body)}` : `🔴 ${L}: admitted but no effect yet ⇒ the retry evaluates again — ${JSON.stringify(retry.body)}`);
      assert.deepStrictEqual(unmetOf(retry.body.branches[0].items), ['catalog_integrity:integrity_red'], `🔴 ${L}: it names the violation`);
      assert.deepStrictEqual([core(), identity(w, rid).active, identity(w, rid).version, w.db.get(`brand_ops/${b}`)], [brandBefore, false, v, null], `🔴 ${L} (${admit}): the brand record and the branch unchanged, the op released`);
    }
    // an old observation alone does it too: the resume judges freshness at ITS time, not the op's
    const w2 = await world({ routing: true });
    const c2 = await w2.readyBrand(); const body2 = { brand_id: c2.brandId, open: [c2.rid], expected_generation: w2.gen(c2.brandId) };
    const at2 = w2.tick();
    w2.db.hooks['platform_config/pricing_meta'] = async () => { throw new Error('outage (test)'); };
    await quietLines(() => w2.call('adminActivateBrand', body2, at2));
    const stale = await w2.call('adminActivateBrand', body2, at2 + READY.INTEGRITY_FRESH_MS + S.LEASE_MS + MIN);
    assert.deepStrictEqual([stale.status, stale.body.error, unmetOf((stale.body.branches || [{ items: [] }])[0].items)], [409, 'not_ready', ['catalog_integrity:integrity_stale']], `🔴 ${L}: judged at the resume's time — ${JSON.stringify(stale.body)}`);
  });

  await cell('AA-RETRY-ALTERED: the first effect is in and ANOTHER writer then moved its target ⇒ never the «no effect» re-ask: the saved plan answers', async (L) => {
    // brand activation: B is closed by the op (its first write), the worker dies, the merchant edits B's profile (lock-free, version + 1),
    // the monitor turns red. The retry must NOT conclude «nothing landed» and release on not_ready: B was closed by this very op
    {
      const w = await world({ routing: true });
      const { b, A, B } = await twoOn(w);
      assert.strictEqual((await deactivate(w, b)).status, 200);
      assert.strictEqual((await S.setBranchActive(w.db, { rid: A, active: false, expectedVersion: identity(w, A).version, now: w.tick() })).ok, true);
      const body = { brand_id: b, open: [A], expected_generation: w.gen(b) }; const at = w.tick(); const seen = identity(w, B).version;
      w.db.failAfter[`restaurants/${B}/identity`] = 1;   // dies right after its first write (B closed)
      const [crashed] = await quietLines(() => w.call('adminActivateBrand', body, at));
      assert.deepStrictEqual([crashed.status, identity(w, B).active, identity(w, B).version], [503, false, seen + 1], 'premise: the first effect is in — B closed by the op');
      assert.deepStrictEqual(await S.updateBranchProfile(w.db, { rid: B, patch: { prep_default_min: 35 }, expected: seen + 1, now: w.tick() }).then((r) => r.ok), true, 'premise: a profile edit moves B on');
      assert.strictEqual(identity(w, B).version, seen + 2);
      await w.observe(b, { state: 'violation', at: at + MIN });
      await quiet(() => w.sweep(at + S.LEASE_MS));
      const retry = await quiet(() => w.call('adminActivateBrand', body, at + S.LEASE_MS + MIN));
      assert.notStrictEqual(retry.body.error, 'not_ready', `🔴 ${L}: an altered target is not «no effect landed» — ${JSON.stringify(retry.body)}`);
      assert.deepStrictEqual([retry.status, retry.body.error, retry.body.rid], [409, 'stale_branch', B], `🔴 ${L}: the saved plan answers (the close's version moved) — ${JSON.stringify(retry.body)}`);
      assert.deepStrictEqual([identity(w, B).active, w.db.get(`brands/${b}/activation/state`)], [false, 'off'], `🔴 ${L}: B stays closed, the brand off`);
    }
    // the single-branch open: the identity write (its first effect here: B is already a member) is in, the worker dies before the
    // release, the merchant edits the profile, the handheld is revoked. The retry must not re-ask and answer «no handheld»
    {
      const w = await world({ routing: true });
      const { b, B } = await twoOn(w);
      assert.strictEqual((await S.setBranchActive(w.db, { rid: B, active: false, expectedVersion: identity(w, B).version, now: w.tick() })).ok, true);
      const readers = RR.activationReaders(w.db, b, w.fs); const v = identity(w, B).version; const at = w.tick();
      w.db.failAfter[`restaurants/${B}/identity`] = 1;   // dies right after the open is written
      await quiet(() => assert.rejects(S.setBranchActive(w.db, { rid: B, active: true, expectedVersion: v, now: at, readers })));
      assert.deepStrictEqual([identity(w, B).active, identity(w, B).version, w.db.get(`brand_ops/${b}/kind`)], [true, v + 1, 'activate'], 'premise: the open is in, the op not yet released');
      assert.deepStrictEqual(await S.updateBranchProfile(w.db, { rid: B, patch: { prep_default_min: 35 }, expected: v + 1, now: w.tick() }).then((r) => r.ok), true, 'premise: a profile edit moves B on');
      const devices = Object.keys(w.db.get(`restaurants/${B}/handhelds`));
      await w.revokeHandheld(B, devices[0]);
      const retry = await S.setBranchActive(w.db, { rid: B, active: true, expectedVersion: v, now: at + S.LEASE_MS + MIN, readers });
      assert.notStrictEqual(retry.error, 'not_ready', `🔴 ${L} (single-branch open): an altered target is not «no effect landed» — ${JSON.stringify(retry)}`);
      assert.deepStrictEqual([retry.ok, retry.error, identity(w, B).active], [false, 'stale_branch', true], `🔴 ${L} (single-branch open): the saved plan answers; the branch stays open — ${JSON.stringify(retry)}`);
    }
    // the same, taken over by a reader-less resume (the owner's CLI): the re-ask path would answer `interrupted` there, the saved
    // plan answers stale_branch (Codex #921: this is where the two paths differ for the single-branch open)
    {
      const w = await world({ routing: true });
      const { b, B } = await twoOn(w);
      assert.strictEqual((await S.setBranchActive(w.db, { rid: B, active: false, expectedVersion: identity(w, B).version, now: w.tick() })).ok, true);
      const readers = RR.activationReaders(w.db, b, w.fs); const v = identity(w, B).version; const at = w.tick();
      w.db.failAfter[`restaurants/${B}/identity`] = 1;
      await quiet(() => assert.rejects(S.setBranchActive(w.db, { rid: B, active: true, expectedVersion: v, now: at, readers })));
      assert.deepStrictEqual(await S.updateBranchProfile(w.db, { rid: B, patch: { prep_default_min: 35 }, expected: v + 1, now: w.tick() }).then((r) => r.ok), true, 'premise: a profile edit moves B on');
      const r = await S.resumeBranchOp(w.db, { rid: B, now: at + S.LEASE_MS + MIN, callId: 'resume1' });
      assert.deepStrictEqual([r, identity(w, B).active, identity(w, B).version, w.db.get(`brand_ops/${b}`)], [{ ok: false, error: 'stale_branch' }, true, v + 2, null], `🔴 ${L} (single-branch open, reader-less resume): the saved plan answers stale_branch, not interrupted — ${JSON.stringify(r)}`);
    }
  });

  await cell('AA-SEED-LATE: an identity seed that lands late never overwrites — the version cannot go back, so «untouched» stays a proof', async (L) => {
    // Codex #921: the seed starts while the branch does not exist yet, and its write lands after the branch was created, opened,
    // closed by an activation that then died. The REAL seed body (seed_identity.js seedIdentities), held at its one database call.
    const w = await world({ routing: true });
    const c = await w.readyBrand(); const b = c.brandId; const A = c.rid; const B = 'taqueria_sol_norte';
    assert.strictEqual(w.db.get(`restaurants/${B}/identity`), null, 'premise: the branch does not exist when the seed starts');
    const g = gated(w.db);
    const atWrite = g.pause((m) => m === 'set' || m === 'transaction', `restaurants/${B}/identity`);
    const lines = [];
    const seeding = SEED.seedIdentities(g.db, { [B]: { ...SEED.IDENTITIES.la_musa, version: 1 } }, (l) => lines.push(l));
    await atWrite.reached;   // whatever it read before this point, it read «absent»
    assert.strictEqual(await w.secondBranch(b), B, 'premise: the branch the seed names');
    await w.readyBranch(B);
    assert.strictEqual((await activate(w, b, [A, B])).status, 200);
    assert.strictEqual((await deactivate(w, b)).status, 200);
    assert.strictEqual((await S.setBranchActive(w.db, { rid: A, active: false, expectedVersion: identity(w, A).version, now: w.tick() })).ok, true);
    const body = { brand_id: b, open: [A], expected_generation: w.gen(b) }; const at = w.tick(); const seen = identity(w, B).version;
    w.db.failAfter[`restaurants/${B}/identity`] = 1;   // the activation closes B (its first write) and dies
    const [crashed] = await quietLines(() => w.call('adminActivateBrand', body, at));
    assert.deepStrictEqual([crashed.status, identity(w, B).active, identity(w, B).version], [503, false, seen + 1], 'premise: B closed by the op');
    const closedB = JSON.stringify(identity(w, B));
    atWrite.release();
    const out = await seeding;
    assert.deepStrictEqual([out, JSON.stringify(identity(w, B))], [{ [B]: 'skipped' }, closedB], `🔴 ${L}: the late seed writes nothing — the identity and its version are as the activation left them (${lines.join(' | ')})`);
    assert.deepStrictEqual(await S.updateBranchProfile(w.db, { rid: B, patch: { prep_default_min: 35 }, expected: seen + 1, now: w.tick() }).then((r) => r.ok), true, 'the merchant edits the profile');
    await w.observe(b, { state: 'violation', at: at + MIN });
    await quiet(() => w.sweep(at + S.LEASE_MS));
    const retry = await quiet(() => w.call('adminActivateBrand', body, at + S.LEASE_MS + MIN));
    assert.deepStrictEqual([retry.status, retry.body.error, retry.body.rid, identity(w, B).active], [409, 'stale_branch', B, false], `🔴 ${L}: the retry follows its saved plan (stale_branch), never «no effect» — ${JSON.stringify(retry.body)}`);
    // and on a rid with no identity the same body creates it, once
    const w2 = await world({ routing: true });
    assert.deepStrictEqual(await SEED.seedIdentities(w2.db, { seed_new: { ...SEED.IDENTITIES.la_musa, version: 1 } }), { seed_new: 'written' }, `🔴 ${L}: an absent identity is created`);
    assert.deepStrictEqual([w2.db.get('restaurants/seed_new/identity/version'), await SEED.seedIdentities(w2.db, { seed_new: { ...SEED.IDENTITIES.la_musa, version: 1 } })], [1, { seed_new: 'skipped' }], `🔴 ${L}: and a second run skips it`);
  });

  await cell('AA-RESUME: a reader-less resume of a plan saved before admission ⇒ interrupted, nothing written, the op released; the retry asks again', async (L) => {
    const w = await world({ routing: true });
    const c = await w.readyBrand(); const b = c.brandId; const rid = c.rid;
    const body = { brand_id: b, open: [rid], expected_generation: w.gen(b) };
    const at = w.tick(); const v = identity(w, rid).version; const brandBefore = JSON.stringify(w.db.get(`brands/${b}`));
    w.db.hooks['platform_config/pricing_meta'] = async () => { throw new Error('outage (test): before the pricing admission'); };
    const [crashed] = await quietLines(() => w.call('adminActivateBrand', body, at));
    assert.strictEqual(crashed.status, 503, `premise: the crash is an outage — ${JSON.stringify(crashed.body)}`);
    assert.strictEqual(w.db.get(`brand_ops/${b}/plan/admit`), 'pending', 'premise: the plan is saved, admission pending');
    const later = at + S.LEASE_MS + MIN;
    // the owner's `branches-admin resume` path: no caller, no readers — it cannot ask the facts again
    const r = await S.resumeBranchOp(w.db, { brandId: b, now: later, callId: 'resume1' });
    assert.deepStrictEqual(r, { ok: false, error: 'interrupted' }, `🔴 ${L}: the saved plan is not carried forward — ${JSON.stringify(r)}`);
    assert.deepStrictEqual([JSON.stringify(w.db.get(`brands/${b}`)), identity(w, rid).active, identity(w, rid).version, w.db.get(`brand_ops/${b}`)], [brandBefore, false, v, null], `🔴 ${L}: the brand record and the branch unchanged, the op released`);
    const again = await w.call('adminActivateBrand', body, later + 1);
    assert.deepStrictEqual([again.status, again.body.opened], [200, [rid]], `🔴 ${L}: the retry asks the facts again and commits — ${JSON.stringify(again.body)}`);
  });

  await cell('AA-VOID: the sweep voids before the first write ⇒ audit_voided, nothing changed, one refused record — on the brand record and on a closed branch', async (L) => {
    for (const closing of [false, true]) {
      const w = await world({ routing: true });
      let b; let A; let B = null;
      if (closing) { ({ b, A, B } = await twoOn(w)); assert.strictEqual((await deactivate(w, b)).status, 200); } else { const c = await w.readyBrand(); b = c.brandId; A = c.rid; }
      const first = closing ? `restaurants/${B}/identity` : `brands/${b}`;
      const rids = closing ? [A, B] : [A];
      const before = stateOf(w, b, rids); const at = w.tick();
      w.db.hooks[first] = async () => { const out = await w.sweep(at + 3 * MIN); assert.strictEqual(out.finished, 1, 'the sweep closed the paused attempt'); };
      const a = await activate(w, b, [A], at);
      assert.deepStrictEqual([a.status, a.body], [503, { error: 'audit_voided', retryable: true }], `🔴 ${L} (${first}): the paused worker's first write is refused — ${JSON.stringify(a.body)}`);
      const after = stateOf(w, b, rids);
      assert.deepStrictEqual(after, before, `🔴 ${L} (${first}): no node changed, the op is released`);
      assert.deepStrictEqual([w.record().outcome, w.db.get(`${first}/audit_keys/${w.lastKey()}`)], ['refused:not_committed', 'void'], `🔴 ${L} (${first}): ONE record, refused; the void is on the first target`);
      // the retry is a new attempt and commits
      const again = await activate(w, b, [A]);
      assert.strictEqual(again.status, 200, `🔴 ${L} (${first}): a new attempt commits — ${JSON.stringify(again.body)}`);
    }
  });

  await cell('AA-VOID (after): the first write commits, then the sweep ⇒ committed; the retry finishes; a voided joiner runs no later step', async (L) => {
    const w = await world({ routing: true });
    const { b, A, B } = await twoOn(w);
    assert.strictEqual((await deactivate(w, b)).status, 200);
    assert.strictEqual((await S.setBranchActive(w.db, { rid: A, active: false, expectedVersion: identity(w, A).version, now: w.tick() })).ok, true);
    const body = { brand_id: b, open: [A], expected_generation: w.gen(b) }; const at = w.tick();
    w.db.failAfter[`restaurants/${B}/identity`] = 1;   // dies right after its first write (B closed, with its proof)
    const [crashed] = await quietLines(() => w.call('adminActivateBrand', body, at)); const k1 = w.lastKey();
    assert.strictEqual(crashed.status, 503);
    assert.deepStrictEqual(await w.sweep(at + 3 * MIN).then((o) => o.finished), 1, 'the sweep settles the dead attempt');
    assert.deepStrictEqual([w.record(k1).outcome, w.record(k1).new_rev, identity(w, B).active, w.db.get(`brands/${b}/activation/state`)], ['committed', identity(w, B).version, false, 'off'], `🔴 ${L}: its first write is in ⇒ committed (never refused), the brand still off`);
    // a joiner the sweep voids BEFORE it reaches the first target: it writes nothing and runs no later step
    const at2 = at + S.LEASE_MS + MIN;
    w.db.hooks[`restaurants/${B}/identity`] = async () => { await w.sweep(at2 + 3 * MIN); };
    const joiner = await w.call('adminActivateBrand', body, at2); const k2 = w.lastKey();
    assert.deepStrictEqual([joiner.status, joiner.body.error], [503, 'audit_voided'], `🔴 ${L}: the voided joiner — ${JSON.stringify(joiner.body)}`);
    assert.deepStrictEqual([w.db.get(`brands/${b}/activation/state`), identity(w, A).active, w.record(k2).outcome], ['off', false, 'refused:not_committed'], `🔴 ${L}: no later step ran for the voided attempt: the brand is off, A closed`);
    assert.ok(w.db.get(`brand_ops/${b}`), `🔴 ${L}: the op is NOT released half-way — it waits for a resume`);
    // a third attempt finishes forward
    const fin = await w.call('adminActivateBrand', body, at2 + S.LEASE_MS + MIN);
    assert.deepStrictEqual([fin.status, fin.body.opened, fin.body.closed, activeOf(w, [A, B]), w.db.get(`brands/${b}/activation`)], [200, [A], [B], [true, false], { state: 'on', since: at }], `🔴 ${L}: finished forward as the op it is — ${JSON.stringify(fin.body)}`);
    assert.strictEqual(w.record().outcome, 'committed', 'the finishing attempt put its proof on the same first target');
    assert.strictEqual(identity(w, B).audit_keys[k2], 'void', 'the voided attempt stays void there');
  });

  await cell('AA-TARGET: the audit row names another node than the plan\'s first write ⇒ stale, nothing written', async (L) => {
    const w = await world({ routing: true });
    const { b, A, B } = await twoOn(w);
    assert.strictEqual((await deactivate(w, b)).status, 200);
    // prepare reads «B is open ⇒ its identity is the first write»; B is then closed by its own endpoint before the lock
    assert.strictEqual(await S.activationTarget(w.db, b, [A]), `restaurants/${B}/identity`, 'premise: the target while B is open');
    w.db.hooks[`brand_ops/${b}`] = async () => { const r = await S.setBranchActive(w.db, { rid: B, active: false, expectedVersion: identity(w, B).version, now: w.tick() }); assert.strictEqual(r.ok, true); };
    const before = () => stateOf(w, b, [A, B]);
    const a = await activate(w, b, [A]);
    assert.deepStrictEqual([a.status, a.body], [409, { error: 'stale' }], `🔴 ${L}: the plan's first write is now the brand record, the row names B's identity — ${JSON.stringify(a.body)}`);
    assert.deepStrictEqual([w.db.get(`brands/${b}/activation/state`), w.db.get(`brand_ops/${b}`), identity(w, B).audit_keys === undefined || !Object.keys(identity(w, B).audit_keys).includes(w.lastKey())], ['off', null, true], `🔴 ${L}: nothing written, no proof anywhere`);
    assert.strictEqual(w.record().outcome, 'refused:stale');
    const st = before();
    const ok = await activate(w, b, [A]);
    assert.strictEqual(ok.status, 200, `the next attempt reads the new target and commits — ${JSON.stringify(ok.body)} ${JSON.stringify(st.brand.activation)}`);
    assert.deepStrictEqual(Object.keys(w.db.get(`brands/${b}/audit_keys`)).includes(w.lastKey()), true, 'its proof is on the brand record');
  });

  await cell('AA-DEACTIVATE: on → off audited on the brand record; stale / not_on refused; a void refuses; the branches keep their own state', async (L) => {
    const w = await world({ routing: true });
    const { b, A, B } = await twoOn(w);
    const stale = await w.call('adminDeactivateBrand', { brand_id: b, expected_generation: w.gen(b) - 1 });
    assert.deepStrictEqual([stale.status, stale.body], [409, { error: 'stale' }], `🔴 ${L}: a stale generation`);
    // a void before the write
    const at0 = w.tick(); const before = stateOf(w, b, [A, B]);
    w.db.hooks[`brands/${b}`] = async () => { await w.sweep(at0 + 3 * MIN); };
    const voided = await deactivate(w, b, at0);
    assert.deepStrictEqual([voided.status, voided.body.error, stateOf(w, b, [A, B]), w.record().outcome], [503, 'audit_voided', before, 'refused:not_committed'], `🔴 ${L}: a voided attempt writes nothing — ${JSON.stringify(voided.body)}`);
    const g = w.gen(b); const at = w.tick();
    const d = await deactivate(w, b, at);
    assert.deepStrictEqual([d.status, d.body], [200, { ok: true, brand_id: b, generation: g + 1, outcome: 'committed' }], `🔴 ${L}: the reply — ${JSON.stringify(d.body)}`);
    const brand = w.db.get(`brands/${b}`);
    assert.deepStrictEqual([brand.activation, brand.ever_activated, brand.projection_gen, activeOf(w, [A, B])], [{ state: 'off', since: at }, true, g + 1, [true, true]], `🔴 ${L}: off; ever_activated stays; its branches keep their own state`);
    const rec = w.record();
    assert.deepStrictEqual([rec.op, rec.outcome, rec.prior_rev, rec.new_rev, rec.summary, isProof(brand.audit_keys[w.lastKey()])], ['adminDeactivateBrand', 'committed', g, g + 1, { expected_version: g, fields: ['activation'] }, true], `🔴 ${L}: audited with the generations, the proof on the brand record`);
    assert.strictEqual((await w.brand(b)).brand.chip, 'off', `🔴 ${L}: the chip of a brand that was on before`);
    const again = await deactivate(w, b);
    assert.deepStrictEqual([again.status, again.body], [409, { error: 'not_on' }], `🔴 ${L}: an off brand`);
    // a brand that was on before re-activates with the basic routing check alone (no reader)
    w.routing = false;
    const re = await activate(w, b, [A, B]);
    assert.deepStrictEqual([re.status, re.body.opened], [200, [A, B]], `🔴 AA-ROUTING: a brand that was on before needs no router reader — ${JSON.stringify(re.body)}`);
  });

  await cell('AA-E8-FOUR: the single-branch open asks only for today\'s four facts — config, integrity and routing are never read', async (L) => {
    assert.deepStrictEqual(READY.BRANCH_FACTS, ['identity', 'team', 'handheld', 'catalog'], `🔴 ${L}: the single-branch open's fact list (it gains config + routing in the G1 slice, deliberately)`);
    const w = await world({ routing: true });
    const { A, B } = await twoOn(w);
    // B is closed; its config then goes out of sync and the catalog's observation is made red — neither is a fact of this path
    assert.strictEqual((await S.setBranchActive(w.db, { rid: B, active: false, expectedVersion: identity(w, B).version, now: w.tick() })).ok, true);
    await w.configBehind(B);
    await w.observe('taqueria_sol', { state: 'violation' });
    const asked = [];
    const spy = (name, fn) => async (...a) => { asked.push(name); return fn(...a); };
    const full = RR.activationReaders(w.db, 'taqueria_sol', w.fs);
    const readers = Object.fromEntries([...Object.entries(full), ['routing', async () => false]].map(([k, fn]) => [k, spy(k, fn)]));
    const r = await S.setBranchActive(w.db, { rid: B, active: true, expectedVersion: identity(w, B).version, now: w.tick(), readers });
    assert.deepStrictEqual(r, { ok: true, rid: B, state: 'active' }, `🔴 ${L}: opened on the four facts alone — ${JSON.stringify(r)}`);
    assert.deepStrictEqual(asked.sort(), ['menuPublished', 'teamCount'], `🔴 ${L}: only the team and the published-menu readers were asked (${asked.join(', ')})`);
    assert.strictEqual(identity(w, A).active, true);
  });

  await cell('AA-E8-RETRY: the single-branch open interrupted before admission, its handheld revoked meanwhile ⇒ the retry is not_ready, nothing opened', async (L) => {
    // the same two crash points as AA-RETRY: at the admission (admit 'pending') and right before the first business write (admit 'done')
    for (const [point, admit] of [['platform_config/pricing_meta', 'pending'], ['restaurants/taqueria_sol_norte/identity', 'done']]) {
      const w = await world({ routing: true });
      const { b, A, B } = await twoOn(w);
      assert.strictEqual(B, 'taqueria_sol_norte', 'premise: the second branch id the crash point names');
      assert.strictEqual((await S.setBranchActive(w.db, { rid: B, active: false, expectedVersion: identity(w, B).version, now: w.tick() })).ok, true);
      const readers = RR.activationReaders(w.db, b, w.fs); const v = identity(w, B).version; const at = w.tick();
      w.db.hooks[point] = async () => { throw new Error('outage (test): before the first effect'); };
      await quiet(() => assert.rejects(S.setBranchActive(w.db, { rid: B, active: true, expectedVersion: v, now: at, readers }), /outage \(test\)/, `premise (${admit}): the attempt dies before its first effect`));
      const op = w.db.get(`brand_ops/${b}`);
      assert.deepStrictEqual([op && op.kind, op && op.plan && op.plan.admit, identity(w, B).active, identity(w, B).version], ['activate', admit, false, v], `premise (${admit}): the plan is saved, no effect`);
      const devices = Object.keys(w.db.get(`restaurants/${B}/handhelds`));
      assert.strictEqual(devices.length, 1, 'premise: B has one handheld');
      assert.deepStrictEqual(await w.revokeHandheld(B, devices[0]), { ok: true, uid: devices[0] });
      const retry = await S.setBranchActive(w.db, { rid: B, active: true, expectedVersion: v, now: at + S.LEASE_MS + MIN, readers });
      assert.deepStrictEqual(retry, { ok: false, error: 'not_ready', unmet: ['no_handheld_online'] }, admit === 'pending' ? `🔴 ${L}: the retry asks the facts again — ${JSON.stringify(retry)}` : `🔴 ${L}: admitted but no effect yet ⇒ the retry asks the facts again — ${JSON.stringify(retry)}`);
      assert.deepStrictEqual([identity(w, B).active, identity(w, B).version, w.db.get(`brand_ops/${b}`), identity(w, A).active], [false, v, null, true], `🔴 ${L} (${admit}): B still closed at its version, the op released, A untouched`);
    }
  });

  await cell('AA-CONTRACT: KEYS and HINTS are exactly what the portal maps to copy', async (L) => {
    const portal = readFileSync(join(__dirname, '../../xpizza-portal/restaurantes-logic.js'), 'utf8');
    const keys = JSON.parse(portal.match(/export const KEYS = Object\.freeze\((\[[^\]]*\])\)/)[1].replace(/'/g, '"'));
    assert.deepStrictEqual([...READY.KEYS].sort(), keys.sort(), `🔴 ${L}: the same seven keys (the portal lists them in its own display order)`);
    const body = portal.slice(portal.indexOf('export const HINTS = Object.freeze({'), portal.indexOf('export const closingLine'));
    const portalHints = [...body.matchAll(/^\s{2}([a-z_]+): \[/gm)].map((m) => m[1]).sort();
    const mine = Object.values(READY.HINTS).flat().sort();
    assert.deepStrictEqual(mine, portalHints, `🔴 ${L}: every hint the server can send has copy, and the portal maps no hint the server never sends`);
    assert.deepStrictEqual(Object.keys(READY.HINTS), [...READY.KEYS, 'closing'], 'one hint family per key, plus closing');
  });

  await cell('AA-LAST: adminGetBrand.last_change = { kind, at } of the newest committed admin change to the brand — never who', async (L) => {
    const w = await world({ routing: true });
    const at = w.tick();
    const cr = await w.call('adminCreateBrand', { op_id: 'create-op-9001', name: 'Pupusas Luna', first_branch: { location_name: 'Centro', phone: '+50499990000', hours: require('../test/_activation-world').H7, prep_default_min: 20 }, owner: { name: 'Dueña Uno', email: 'duena@taqueria.hn' } }, at);
    assert.strictEqual(cr.status, 200); const b = cr.body.brand_id;
    const head = await w.brand(b);
    assert.deepStrictEqual(head.last_change, { kind: 'adminCreateBrand', at }, `🔴 ${L}: «Creado por Sherpa · fecha» — ${JSON.stringify(head.last_change)}`);
    assert.deepStrictEqual(Object.keys(head.last_change), ['kind', 'at'], `🔴 ${L}: the kind and the date, nothing else (no uid, no name, no email)`);
    // a refused attempt is not a change; a later committed one replaces it
    const refused = await w.call('adminActivateBrand', { brand_id: b, open: [], expected_generation: 1 });
    assert.strictEqual(refused.status, 409);
    assert.deepStrictEqual((await w.brand(b)).last_change, { kind: 'adminCreateBrand', at }, `🔴 ${L}: a refusal is not a «last change»`);
    // the sent mark and a plain resend are audited — and are not changes to the restaurant: «Creado por Sherpa» stays
    const at2 = w.tick();
    assert.strictEqual((await w.call('adminMarkOwnerInviteSent', { brand_id: b, invite_rev: 1, ok: true }, at2)).status, 200);
    assert.deepStrictEqual((await w.brand(b)).last_change, { kind: 'adminCreateBrand', at }, `🔴 ${L}: after create + the sent mark the kind is still adminCreateBrand`);
    assert.strictEqual((await w.call('adminResendOwnerInvite', { brand_id: b, invite_rev: 2 })).status, 200);
    assert.deepStrictEqual((await w.brand(b)).last_change, { kind: 'adminCreateBrand', at }, `🔴 ${L}: a plain resend does not move it`);
    assert.deepStrictEqual([w.record().op, w.record().outcome, (await require('./audit').lastChange(w.db, 'brand', b)).op], ['adminResendOwnerInvite', 'committed', 'adminResendOwnerInvite'], `🔴 ${L}: both keep their audit record, and the audit's own «last» index means what it did`);
    // a resend that corrects the owner's address IS a change
    const at3 = w.tick();
    assert.strictEqual((await w.call('adminResendOwnerInvite', { brand_id: b, invite_rev: 3, email: 'nueva@taqueria.hn' }, at3)).status, 200);
    assert.deepStrictEqual((await w.brand(b)).last_change, { kind: 'adminCorrectOwnerEmail', at: at3 }, `🔴 ${L}: a corrected address moves it`);
    // an older change settled late (the sweep) never moves it back
    const K = require('./change-kinds');
    assert.ok(K.CHANGE_KINDS.includes((await w.brand(b)).last_change.kind));
    // a brand no admin op ever touched: null
    await w.db.ref('brands/vieja').set({ name: 'Vieja', active: true, locations: { vieja: 'member' }, activation: { state: 'legacy', since: 1 } });
    await w.db.ref('restaurants/vieja/identity').set({ name: 'Vieja', version: 1, active: true });
    const old = await w.brand('vieja');
    assert.deepStrictEqual([old.brand.brand_id, Object.prototype.hasOwnProperty.call(old, 'last_change')], ['vieja', false], `🔴 ${L}: no audited change ⇒ the key is absent — ${JSON.stringify(old).slice(0, 200)}`);
  });

  await cell('AA-KINDS: every admin write endpoint is classified exactly once — a change to the restaurant, or audit-only', async (L) => {
    const K = require('./change-kinds');
    const writers = Object.values({ ...require('./owner-writes').ENDPOINTS, ...require('./branch-writes').ENDPOINTS, ...require('./config-writes').ENDPOINTS, ...require('./rename-writes').ENDPOINTS, ...require('./activation-writes').ENDPOINTS, ...require('./delete-writes').ENDPOINTS, ...require('./push-writes').ENDPOINTS }).filter((e) => e.kind === 'write').map((e) => e.name).sort();
    const fn = readFileSync(join(__dirname, 'functions.js'), 'utf8');
    const exported = [...fn.matchAll(/^exports\.(admin[A-Za-z]+) = admin\(/gm)].map((m) => m[1]);
    for (const name of exported) assert.ok(writers.includes(name) || /Get|List|Preview/.test(name), `🔴 ${L}: ${name} is exported and not among the modules this cell reads`);
    assert.deepStrictEqual([...K.CHANGE_KINDS.filter((k) => k !== K.CORRECT_EMAIL), ...K.AUDIT_ONLY].sort(), writers, `🔴 ${L}: each writer is in exactly one list`);
    assert.deepStrictEqual(K.CHANGE_KINDS.filter((k) => K.AUDIT_ONLY.includes(k)), [], `🔴 ${L}: never in both`);
    assert.deepStrictEqual([K.changeKindOf('adminMarkOwnerInviteSent', { fields: ['owner_invite'] }), K.changeKindOf('adminResendOwnerInvite', { fields: ['owner_invite'] }), K.changeKindOf('adminResendOwnerInvite', { fields: ['owner_email', 'owner_invite'] }), K.changeKindOf('adminRename', {}), K.changeKindOf('other', {})],
      [null, null, 'adminCorrectOwnerEmail', 'adminRename', null], `🔴 ${L}: the kinds`);
  });

  await cell('AA-PII: ids, field names and numbers only in every audit row and record of these ops', async (L) => {
    const w = await world({ routing: true });
    const { b } = await twoOn(w, 'Baleadas Mar');
    await deactivate(w, b);
    const recs = w.records().filter((r) => /Activate|Deactivate/.test(r.op));
    assert.ok(recs.length >= 2, 'premise: activation and deactivation records exist');
    for (const r of recs) {
      assert.deepStrictEqual(Object.keys(r).sort(), ['actor_uid', 'at', 'new_rev', 'op', 'outcome', 'prior_rev', 'summary', 'target'].filter((k) => r[k] !== undefined).sort(), `🔴 ${L}: the record's keys — ${JSON.stringify(r)}`);
      assert.deepStrictEqual(Object.keys(r.target), ['brand_id']);
      const text = JSON.stringify(r);
      for (const secret of ['Baleadas', 'Dueña', 'duena@', '+504', 'invite', 'Centro', 'Norte']) assert.ok(!text.includes(secret), `🔴 ${L}: ${secret} in an audit record — ${text}`);
    }
  });

  finished = true;
  console.log(fails.length ? `\nadmin-activate: ${fails.length} FAILED\n  ${fails.join('\n  ')}` : `\nadmin-activate: OK (${n})`);
  process.exitCode = fails.length ? 1 : 0;
})();

function isProof(v) { return v !== null && typeof v === 'object' && Number.isSafeInteger(v.new_rev); }
async function quietLines(fn) { const lines = []; const [e, w0] = [console.error, console.warn]; console.error = (...a) => lines.push(a.map(String).join(' ')); console.warn = console.error; try { return [await fn(), lines]; } finally { console.error = e; console.warn = w0; } }
