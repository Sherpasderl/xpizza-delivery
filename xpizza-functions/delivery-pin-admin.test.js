'use strict';
// delivery-pin-admin.test.js — the delivery PIN setting's two authorized writers and its admin read, through the REAL handlers
// (makePinAdmin) and the REAL rollout core (setRolloutCore), over the honest RTDB model (PLAN-5f-pin-config-validator-rollout r0 §4,
// r1 §4 / §6 / §7, r2 §2).
//   PA-READ       ONE read per answer: config, rollout, rev and attribution from the same snapshot; an absent node shows the defaults, rev 0
//   PA-SETTING    an admin moves the numbers (CAS on rev); the reader sees them; non-admin / customer refused; each bad value its own code
//   PA-GATE       the rollout gate judges the MERGED selector: dark / canary_ok / all_ok; a partial update cannot keep an illegal selector
//   PA-STALE      a stale rev answers with the CURRENT node (no second call); the replay with the fresh rev commits; a cold cache
//   PA-SNAPSHOT   the 200 is built from the transaction's committed snapshot, never a re-read
//   PA-REGISTRY   rids are checked against a FRESH registry: unknown ⇒ bad_selector; a retained unregistered rid ⇒ bad_selector;
//                 a newly registered rid is accepted; an unreadable registry ⇒ 503, nothing written
//   PA-ROLLOUT    the CLI core: dry run writes nothing; lowering the stage under an active selector is refused and names what to clear;
//                 canary rids outside the registry are refused; a stage move bumps the rev (an open screen's next save is stale)
//   PA-RACE       a concurrent CLI move and callable write: exactly one wins, the other answers stale with the winner's node
//   PA-AUDIT      committed ⇒ exactly one record at admin_audit/{month}/pin_{rev}; refused ⇒ a refused record, the node unchanged;
//                 no value, rid or uid-like name in any summary
//   PA-AUDIT-N    revision N's projection FAILS, N+1 commits, recovery runs ⇒ pin_N and pin_{N+1} each exist once with their OWN actor,
//                 revs and ORIGINAL time; pending_audit is empty; a second recovery changes nothing
//   PA-AUDIT-ARRAY the database returns pending_audit/{1..n} as an ARRAY: both writers keep the waiting payloads, the sweep recovers them
//   PA-ROLLOUT-REFUSED an APPLIED CLI refusal leaves a refused record (op, rev, field names); a dry run and «unavailable» write nothing
//   PA-UNENFORCED an unregistered rid written AROUND the callable enforces nothing for any registered restaurant and blocks nothing
// Run: node delivery-pin-admin.test.js
const assert = require('assert');
const { makeHonestDb } = require('./_honest-rtdb-model');
const DP = require('./delivery-pin');
const PC = require('./delivery-pin-config');
const AUD = require('./delivery-pin-config-audit');
const { makePinAdmin, setRolloutCore } = require('./delivery-pin-admin');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const TOK = { t_admin: { uid: 'adm_1' }, t_admin2: { uid: 'adm_2' }, t_staff: { uid: 'staff_1' }, t_cust: { uid: 'c_1', customer: true } };
const call = (h, method, tok, body = {}) => new Promise((resolve) => {
  const req = { method, body, query: {}, get: (k) => (k.toLowerCase() === 'authorization' && tok ? `Bearer ${tok}` : undefined) };
  const res = { headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(c) { this.c = c; return this; }, json(b) { resolve({ status: this.c, body: b, cache: this.headers['Cache-Control'] }); } };
  h(req, res);
});
const NODE = 'platform_config/delivery_pin';
// a world: the db, a registry the cell can change or break, a clock, the handlers
function world({ seed = {}, known = ['r_a', 'r_b', 'r_c'], hooks = {} } = {}) {
  const db = makeHonestDb({ platform_admins: { adm_1: true, adm_2: true }, ...seed }, hooks);
  const W = { db, known: [...known], registryOk: true, clock: Date.UTC(2026, 10, 29, 12, 0, 0), registryReads: 0 };
  W.readRegistry = async () => { W.registryReads += 1; return W.registryOk ? { ok: true, ids: [...W.known] } : { ok: false, error: 'down' }; };
  W.A = makePinAdmin({ verifyIdToken: async (t) => { if (!TOK[t]) throw new Error('bad'); return TOK[t]; }, getDatabase: () => db, readRegistry: W.readRegistry, now: () => W.clock });
  W.node = async () => (await db.ref(NODE).once('value')).val();
  W.set = (body, tok = 't_admin') => call(W.A.setDeliveryPinConfig, 'POST', tok, body);
  W.get = (tok = 't_admin') => call(W.A.getDeliveryPinConfig, 'GET', tok);
  W.rollout = (args) => setRolloutCore({ db, readRegistry: W.readRegistry, now: () => W.clock }, args);
  W.audit = async () => (await db.ref('admin_audit').once('value')).val() || {};
  return W;
}
const quiet = async (fn) => { const e = console.error, l = console.log, w = console.warn; const lines = []; console.error = (...a) => lines.push(a.join(' ')); console.log = (...a) => lines.push(a.join(' ')); console.warn = (...a) => lines.push(a.join(' ')); try { return [await fn(), lines]; } finally { console.error = e; console.log = l; console.warn = w; } };
const EMPTY = { config: { min_food_cents: 150000, max_attempts: 5, enforce_all: false, enforce_rids: {} }, rollout: { stage: 'dark', canary_rids: {} }, rev: 0, updated_at: null, updated_by_name: null };

(async () => {
  await cell('PA-READ: one snapshot per answer; an absent node shows the defaults at rev 0; no-store; GET only', async (L) => {
    let reads = 0;
    const W = world({ hooks: { beforeRead: (p) => { if (p === NODE) reads += 1; } } });
    const [g0] = await quiet(() => W.get());
    assert.deepStrictEqual([g0.status, g0.body, g0.cache, reads], [200, { ok: true, ...EMPTY }, 'no-store', 1], `🔴 ${L}: absent ${JSON.stringify(g0)} reads=${reads}`);
    await W.db.ref(NODE).set({ min_food_cents: 90000, max_attempts: 4, enforce_rids: { r_a: true }, rollout: { stage: 'canary_ok', canary_rids: { r_a: true } }, version: 6, updated_by: 'adm_1', updated_at: 77, pending_audit: { 6: { op: 'pin_config_set' } } });
    reads = 0;
    const [g1] = await quiet(() => W.get());
    assert.deepStrictEqual([g1.body, reads], [{ ok: true, config: { min_food_cents: 90000, max_attempts: 4, enforce_all: false, enforce_rids: { r_a: true } }, rollout: { stage: 'canary_ok', canary_rids: { r_a: true } }, rev: 6, updated_at: 77, updated_by_name: null }, 1], `🔴 ${L}: present ${JSON.stringify(g1.body)} reads=${reads}`);
    const [[post, staff, cust]] = await quiet(async () => [await call(W.A.getDeliveryPinConfig, 'POST', 't_admin'), await W.get('t_staff'), await W.get('t_cust')]);
    assert.deepStrictEqual([post.status, staff.status, cust.status], [405, 403, 403], `🔴 ${L}: method / admit`);
  });

  await cell('PA-SETTING: an admin moves the numbers (CAS); the reader sees them; non-admins refused; each bad value has its own code; nothing written by a refusal', async (L) => {
    const W = world();
    const [w] = await quiet(() => W.set({ expected_rev: 0, min_food_cents: 90000, max_attempts: 4 }));
    assert.deepStrictEqual([w.status, w.body, w.cache], [200, { ok: true, config: { min_food_cents: 90000, max_attempts: 4, enforce_all: false, enforce_rids: {} }, rollout: { stage: 'dark', canary_rids: {} }, rev: 1, updated_at: W.clock, updated_by_name: null }, 'no-store'], `🔴 ${L}: ${JSON.stringify(w)}`);
    const rd = (await DP.readPinConfig(W.db));
    assert.deepStrictEqual([rd.cfg.min_food_cents, rd.cfg.max_attempts, rd.fallback, (await W.node()).updated_by], [90000, 4, false, 'adm_1'], `🔴 ${L}: the reader sees the write`);
    const before = JSON.stringify(await W.node());
    const [codes] = await quiet(async () => {
      const out = [];
      for (const [b, tok] of [[{ min_food_cents: 9900 }], [{ min_food_cents: 10050 }], [{ min_food_cents: 2000100 }], [{ min_food_cents: 'x' }], [{ max_attempts: 2 }], [{ max_attempts: 11 }], [{ enforce_all: 'yes' }],
        [{ enforce_rids: { 'a/b': true } }], [{ enforce_rids: { r_a: false } }], [{ surprise: 1 }], [{ rollout: { stage: 'all_ok' } }], [{ pending_audit: {} }], [{ min_food_cents: 100000 }, 't_staff'], [{ min_food_cents: 100000 }, 't_cust']]) {
        const r = await W.set({ expected_rev: 1, ...b }, tok); out.push([r.status, r.body.error]);
      }
      const noRev = await W.set({ min_food_cents: 100000 }); out.push([noRev.status, noRev.body.error]);
      const oldField = await W.set({ expected_version: 1, min_food_cents: 100000 }); out.push([oldField.status, oldField.body.error]);
      return out;
    });
    assert.deepStrictEqual(codes, [[400, 'bad_threshold'], [400, 'bad_threshold'], [400, 'bad_threshold'], [400, 'bad_threshold'], [400, 'bad_attempts'], [400, 'bad_attempts'], [400, 'bad_selector'],
      [400, 'bad_selector'], [400, 'bad_selector'], [400, 'bad_request'], [400, 'bad_request'], [400, 'bad_request'], [403, 'not_authorized'], [403, 'not_authorized'], [400, 'bad_request'], [400, 'bad_request']], `🔴 ${L}: ${JSON.stringify(codes)}`);
    assert.strictEqual(JSON.stringify(await W.node()), before, `🔴 ${L}: a refusal wrote the node`);
    const [m] = await quiet(() => call(W.A.setDeliveryPinConfig, 'GET', 't_admin'));
    assert.strictEqual(m.status, 405, `🔴 ${L}: POST only`);
  });

  await cell('PA-GATE: the stage judges the MERGED selector — dark, canary_ok, all_ok; a partial update cannot keep an illegal selector', async (L) => {
    const W = world();
    const snap = async () => JSON.stringify(await W.node());
    const locked = async (body, why) => { const before = await snap(); const [r] = await quiet(() => W.set(body)); assert.deepStrictEqual([r.status, r.body.error, r.body.rev, await snap()], [409, 'rollout_locked', PC.revOf(JSON.parse(before)), before], `🔴 ${L}: ${why} (${JSON.stringify(r.body)})`); return r; };
    // dark (no rollout node)
    await locked({ expected_rev: 0, enforce_all: true }, 'dark + enforce_all');
    await locked({ expected_rev: 0, enforce_rids: { r_a: true } }, 'dark + a restaurant');
    const [d0] = await quiet(() => W.set({ expected_rev: 0, enforce_all: false, max_attempts: 6 }));
    assert.deepStrictEqual([d0.status, d0.body.rev], [200, 1], `🔴 ${L}: dark allows a write that enforces nothing`);
    // canary_ok { r_a, r_b }
    assert.deepStrictEqual((await W.rollout({ stage: 'canary_ok', canary_rids: { r_a: true, r_b: true }, apply: true })).ok, true, 'premise: the CLI moved the stage');
    const rev = async () => PC.revOf(await W.node());
    const whole = await locked({ expected_rev: await rev(), enforce_rids: { r_a: true, r_b: true, r_c: true } }, 'canary_ok + the whole registry');
    assert.deepStrictEqual(whole.body.rollout, { stage: 'canary_ok', canary_rids: { r_a: true, r_b: true } }, `🔴 ${L}: the refusal carries the current node`);
    await locked({ expected_rev: await rev(), enforce_all: true }, 'canary_ok + enforce_all');
    await locked({ expected_rev: await rev(), enforce_rids: { r_c: true } }, 'canary_ok + a restaurant outside the canary');
    const [sub] = await quiet(async () => W.set({ expected_rev: await rev(), enforce_rids: { r_a: true } }));
    assert.deepStrictEqual([sub.status, sub.body.config.enforce_rids, DP.pinEnforced((await DP.readPinConfig(W.db)).cfg, 'r_a'), DP.pinEnforced((await DP.readPinConfig(W.db)).cfg, 'r_b')], [200, { r_a: true }, true, false], `🔴 ${L}: a subset of the canary commits and is enforced`);
    // all_ok
    assert.deepStrictEqual((await W.rollout({ stage: 'all_ok', apply: true })).ok, true, 'premise: all_ok');
    const [all] = await quiet(async () => W.set({ expected_rev: await rev(), enforce_all: true }));
    assert.deepStrictEqual([all.status, all.body.config.enforce_all, DP.pinEnforced((await DP.readPinConfig(W.db)).cfg, 'r_c')], [200, true, true], `🔴 ${L}: at all_ok enforce_all commits and enforces everywhere`);
    // a now-illegal STORED selector (the stage was lowered around the CLI's own refusal) cannot ride a partial update
    await W.db.ref(`${NODE}/rollout`).set({ stage: 'dark' });
    await locked({ expected_rev: await rev(), max_attempts: 7 }, 'a partial update keeping a stored selector the stage no longer allows');
    const [clear] = await quiet(async () => W.set({ expected_rev: await rev(), enforce_all: false, enforce_rids: {}, max_attempts: 7 }));
    assert.deepStrictEqual([clear.status, PC.selectorOf(await W.node()), (await W.node()).max_attempts], [200, { enforce_all: false, rids: [] }, 7], `🔴 ${L}: clearing the selector in the same write is allowed`);
  });

  await cell('PA-STALE: a stale rev answers with the current node; the replay commits; a cold local cache never decides', async (L) => {
    const W = world();
    await quiet(() => W.set({ expected_rev: 0, min_food_cents: 90000 }));
    const before = JSON.stringify(await W.node());
    const [s] = await quiet(() => W.set({ expected_rev: 0, min_food_cents: 120000 }));
    assert.deepStrictEqual([s.status, s.body.error, s.body.rev, s.body.config.min_food_cents, JSON.stringify(await W.node())], [409, 'stale', 1, 90000, before], `🔴 ${L}: ${JSON.stringify(s.body)}`);
    const [replay] = await quiet(() => W.set({ expected_rev: s.body.rev, min_food_cents: 120000 }));
    assert.deepStrictEqual([replay.status, replay.body.rev, replay.body.config.min_food_cents], [200, 2, 120000], `🔴 ${L}: the replay with the fresh rev`);
    const [ahead] = await quiet(() => W.set({ expected_rev: 9, min_food_cents: 130000 }));
    assert.deepStrictEqual([ahead.status, ahead.body.error, ahead.body.rev], [409, 'stale', 2], `🔴 ${L}: a rev from the future`);
    // an absent node with a non-zero rev: stale with the EMPTY node (the transaction's first run sees a null local cache)
    const W2 = world();
    const [none] = await quiet(() => W2.set({ expected_rev: 3, min_food_cents: 130000 }));
    assert.deepStrictEqual([none.status, none.body, await W2.node()], [409, { ok: false, error: 'stale', ...EMPTY }, null], `🔴 ${L}: absent + rev 3 ${JSON.stringify(none.body)}`);
    // rev 0 against a node that exists: the first (cached null) run would commit — the server's value re-runs it ⇒ stale, node intact
    const [zero] = await quiet(() => W.set({ expected_rev: 0, enforce_all: true }));
    assert.deepStrictEqual([zero.status, zero.body.error, zero.body.rev], [409, 'stale', 2], `🔴 ${L}: rev 0 on an existing node is stale (never judged on the cached null)`);
  });

  await cell('PA-SNAPSHOT: the 200 is the transaction\'s COMMITTED snapshot — a write landing right after the commit is not in the answer; no separate read of the node', async (L) => {
    let nodeReads = 0; let after = null;
    const W = world({ hooks: { beforeRead: async (p) => { if (p === NODE) nodeReads += 1; if (p === `${NODE}/pending_audit` && after) { const f = after; after = null; await f(); } } } });
    // the next thing the handler does after its commit is the audit projection's read: a concurrent CLI move lands exactly there
    after = async () => { const r = await W.rollout({ stage: 'all_ok', apply: true }); assert.strictEqual(r.ok, true, 'premise: the concurrent move committed'); };
    const [w] = await quiet(() => W.set({ expected_rev: 0, min_food_cents: 90000 }));
    assert.deepStrictEqual([w.status, w.body.rev, w.body.rollout.stage, w.body.config.min_food_cents, nodeReads], [200, 1, 'dark', 90000, 0], `🔴 ${L}: the answer is the committed snapshot of THIS write (${JSON.stringify(w.body)}; node reads ${nodeReads})`);
    assert.deepStrictEqual([PC.revOf(await W.node()), PC.rolloutOf(await W.node()).stage], [2, 'all_ok'], 'premise: the later write is in the node, not in the answer');
  });

  await cell('PA-REGISTRY: a fresh registry read per write, fail closed; the MERGED rids are checked', async (L) => {
    const W = world({ seed: { platform_config: { delivery_pin: { rollout: { stage: 'all_ok' }, version: 1 } } } });
    const [unk] = await quiet(() => W.set({ expected_rev: 1, enforce_rids: { r_new: true } }));
    assert.deepStrictEqual([unk.status, unk.body.error, unk.body.rev, unk.body.unknown_rids], [400, 'bad_selector', 1, ['r_new']], `🔴 ${L}: an unregistered rid (${JSON.stringify(unk.body)})`);
    W.known.push('r_new');
    const [okNew] = await quiet(() => W.set({ expected_rev: 1, enforce_rids: { r_new: true, r_a: true } }));
    assert.deepStrictEqual([okNew.status, okNew.body.config.enforce_rids], [200, { r_a: true, r_new: true }], `🔴 ${L}: a newly registered rid is accepted without a redeploy`);
    assert.ok(W.registryReads >= 2, `🔴 ${L}: the registry is read fresh for each write (${W.registryReads})`);
    // the restaurant leaves the registry: a later write that RETAINS it is refused, with the current node
    W.known = W.known.filter((r) => r !== 'r_new');
    const before = JSON.stringify(await W.node());
    const [kept] = await quiet(() => W.set({ expected_rev: 2, max_attempts: 6 }));
    assert.deepStrictEqual([kept.status, kept.body.error, kept.body.config.enforce_rids, kept.body.unknown_rids, JSON.stringify(await W.node())], [400, 'bad_selector', { r_a: true, r_new: true }, ['r_new'], before], `🔴 ${L}: a retained unregistered rid (${JSON.stringify(kept.body)})`);
    const [fixed] = await quiet(() => W.set({ expected_rev: 2, max_attempts: 6, enforce_rids: { r_a: true } }));
    assert.deepStrictEqual([fixed.status, fixed.body.config.enforce_rids], [200, { r_a: true }], `🔴 ${L}: removing it in the same write is accepted`);
    // an outage
    W.registryOk = false; const b2 = JSON.stringify(await W.node());
    const [down] = await quiet(() => W.set({ expected_rev: 3, max_attempts: 7 }));
    assert.deepStrictEqual([down.status, down.body, JSON.stringify(await W.node())], [503, { ok: false, error: 'unavailable' }, b2], `🔴 ${L}: registry outage ⇒ 503, nothing written`);
    assert.deepStrictEqual(await W.rollout({ stage: 'dark', apply: true }).catch((e) => e), { ok: false, error: 'unavailable' }, `🔴 ${L}: the CLI core fails closed too`);
    assert.strictEqual(JSON.stringify(await W.node()), b2, `🔴 ${L}: the CLI wrote during the outage`);
  });

  await cell('PA-ROLLOUT: the CLI core — dry run writes nothing; lowering under an active selector is refused; canary must be registered; a move bumps the rev', async (L) => {
    const W = world();
    assert.deepStrictEqual([await W.rollout({ stage: 'nope' }), await W.rollout({ stage: 'canary_ok', canary_rids: { r_a: 1 } }), await W.rollout({ stage: 'canary_ok', canary_rids: { r_zz: true }, apply: true })],
      [{ ok: false, error: 'bad_stage' }, { ok: false, error: 'bad_canary' }, { ok: false, error: 'bad_canary', unknown: ['r_zz'] }], `🔴 ${L}: argument refusals`);
    const dry = await W.rollout({ stage: 'canary_ok', canary_rids: { r_a: true } });
    assert.deepStrictEqual([dry, await W.node()], [{ ok: true, applied: false, rev: 0, stage: 'canary_ok', canary_count: 1, selector: { enforce_all: false, enforce_rids_count: 0 } }, null], `🔴 ${L}: a dry run writes nothing`);
    const up = await W.rollout({ stage: 'canary_ok', canary_rids: { r_a: true, r_b: true }, apply: true });
    const node = await W.node();
    assert.deepStrictEqual([up, node.rollout, node.version, node.updated_at, 'updated_by' in node], [{ ok: true, applied: true, rev: 1, stage: 'canary_ok', canary_count: 2, selector: { enforce_all: false, enforce_rids_count: 0 } }, { stage: 'canary_ok', canary_rids: { r_a: true, r_b: true } }, 1, W.clock, false], `🔴 ${L}: the move`);
    // an open screen that loaded rev 0 is stale now
    const [stale] = await quiet(() => W.set({ expected_rev: 0, max_attempts: 6 }));
    assert.deepStrictEqual([stale.status, stale.body.error, stale.body.rollout.stage], [409, 'stale', 'canary_ok'], `🔴 ${L}: a stage move makes an open screen stale`);
    await quiet(() => W.set({ expected_rev: 1, enforce_rids: { r_a: true, r_b: true } }));
    const before = JSON.stringify(await W.node());
    const down = await W.rollout({ stage: 'dark', apply: true });
    const shrink = await W.rollout({ stage: 'canary_ok', canary_rids: { r_a: true }, apply: true });
    assert.deepStrictEqual([down, shrink, JSON.stringify(await W.node())], [{ ok: false, error: 'selector_outside_stage', enforce_all: false, outside: ['r_a', 'r_b'] }, { ok: false, error: 'selector_outside_stage', enforce_all: false, outside: ['r_b'] }, before], `🔴 ${L}: lowering / shrinking under an active selector is refused, naming what to clear`);
    await quiet(() => W.set({ expected_rev: 2, enforce_rids: {} }));
    assert.deepStrictEqual([(await W.rollout({ stage: 'dark', apply: true })).ok, PC.rolloutOf(await W.node())], [true, { stage: 'dark', canary_rids: {} }], `🔴 ${L}: after clearing, the stage lowers`);
    // a stored selector that is malformed is never carried across a stage move
    await W.db.ref(`${NODE}/enforce_all`).set('true');
    assert.strictEqual((await W.rollout({ stage: 'all_ok', apply: true })).error, 'bad_selector', `🔴 ${L}: a malformed stored selector blocks the move`);
  });

  await cell('PA-RACE: a CLI stage move and a callable write at the same time — one wins, the other is stale with the winner\'s node', async (L) => {
    // the callable's transaction is about to run when the CLI's move lands (the conflict re-runs it with the server value)
    let fire = null;
    const W = world({ seed: { platform_config: { delivery_pin: { rollout: { stage: 'all_ok' }, version: 1 } } }, hooks: { beforeTx: async (p) => { if (p === NODE && fire) { const f = fire; fire = null; await f(); } } } });
    fire = async () => { const r = await W.rollout({ stage: 'canary_ok', canary_rids: { r_a: true }, apply: true }); assert.strictEqual(r.ok, true, 'premise: the CLI move committed first'); };
    const [lost] = await quiet(() => W.set({ expected_rev: 1, enforce_all: true }));
    assert.deepStrictEqual([lost.status, lost.body.error, lost.body.rev, lost.body.rollout], [409, 'stale', 2, { stage: 'canary_ok', canary_rids: { r_a: true } }], `🔴 ${L}: the callable lost and carries the winner's node (${JSON.stringify(lost.body)})`);
    assert.deepStrictEqual([PC.selectorOf(await W.node()), PC.revOf(await W.node())], [{ enforce_all: false, rids: [] }, 2], `🔴 ${L}: enforce_all never landed under canary_ok`);
    // the other order: the callable commits first, then the CLI's lowering is judged on the NEW selector and refused
    const W2 = world({ seed: { platform_config: { delivery_pin: { rollout: { stage: 'all_ok' }, version: 1 } } } });
    const [won] = await quiet(() => W2.set({ expected_rev: 1, enforce_all: true }));
    const late = await W2.rollout({ stage: 'dark', apply: true });
    assert.deepStrictEqual([won.status, late.error, PC.rolloutOf(await W2.node()).stage], [200, 'selector_outside_stage', 'all_ok'], `🔴 ${L}: the callable won; the lowering is refused`);
  });

  await cell('PA-AUDIT: committed ⇒ exactly one record at pin_{rev}; refused ⇒ a refused record and no node change; names and counts only', async (L) => {
    const W = world({ seed: { platform_config: { delivery_pin: { rollout: { stage: 'all_ok' }, version: 1 } } } });
    const month = AUD.monthOf(W.clock);
    const [c] = await quiet(() => W.set({ expected_rev: 1, min_food_cents: 90000, enforce_rids: { r_a: true, r_b: true } }, 't_admin2'));
    assert.strictEqual(c.status, 200, 'premise: committed');
    let a = await W.audit();
    assert.deepStrictEqual([Object.keys(a), Object.keys(a[month]), a[month].pin_2, (await W.node()).pending_audit === undefined],
      [[month], ['pin_2'], { actor_uid: 'adm_2', op: 'pin_config_set', at: W.clock, outcome: 'committed', prior_rev: 1, new_rev: 2, summary: { fields: ['min_food_cents', 'enforce_rids'], enforce_rids_count: 2, canary_count: 0 } }, true], `🔴 ${L}: the committed record ${JSON.stringify(a)}`);
    // a second projection (the sweep) changes nothing
    const again = await AUD.projectPending(W.db);
    assert.deepStrictEqual([again, JSON.stringify(await W.audit())], [{ projected: 0, kept: 0, failed: 0 }, JSON.stringify(a)], `🔴 ${L}: a replayed projection`);
    // the CLI's move: actor null, its own op. A move to the SAME stage changes no field: `fields` is [] and the database stores no empty
    // array, so the record has no `fields` key (absent IS the stored form; a reader treats it as none)
    assert.strictEqual((await W.rollout({ stage: 'all_ok', canary_rids: {}, apply: true })).ok, true, 'premise: a CLI move');
    a = await W.audit();
    assert.deepStrictEqual(a[month].pin_3, { op: 'pin_rollout_set', at: W.clock, outcome: 'committed', prior_rev: 2, new_rev: 3, summary: { enforce_rids_count: 2, canary_count: 0 } }, `🔴 ${L}: the CLI record ${JSON.stringify(a[month].pin_3)}`);
    // refusals: rollout_locked (after lowering is impossible here, use a registry miss), bad_threshold, stale
    const before = JSON.stringify(await W.node());
    await quiet(async () => { await W.set({ expected_rev: 3, min_food_cents: 5 }); await W.set({ expected_rev: 0, max_attempts: 6 }); await W.set({ expected_rev: 3, enforce_rids: { r_zz: true } }); });
    const W3 = world(); await quiet(() => W3.set({ expected_rev: 0, enforce_all: true }));
    const refusedHere = Object.entries((await W.audit())[month]).filter(([k]) => !k.startsWith('pin_')).map(([, v]) => v);
    const lockedThere = Object.values((await W3.audit())[month] || {});
    assert.deepStrictEqual([refusedHere.map((r) => r.outcome).sort(), lockedThere.map((r) => [r.outcome, r.actor_uid, r.op, r.summary]), JSON.stringify(await W.node()), await W3.node()],
      [['refused:bad_selector', 'refused:bad_threshold', 'refused:stale'], [['refused:rollout_locked', 'adm_1', 'pin_config_set', { fields: ['enforce_all'] }]], before, null], `🔴 ${L}: refused records, node unchanged (${JSON.stringify(refusedHere)})`);
    // nothing but field names and counts in any stored summary; no value, no rid
    const everything = JSON.stringify([Object.values((await W.audit())[month]).map((r) => r.summary), lockedThere.map((r) => r.summary)]);
    assert.ok(!/r_a|r_b|r_zz|90000|150000|\b5\b|@|\+504/.test(everything), `🔴 ${L}: a value or a restaurant id in a summary: ${everything}`);
    for (const r of [...Object.values((await W.audit())[month]), ...lockedThere]) assert.deepStrictEqual(Object.keys(r).filter((k) => !['actor_uid', 'op', 'at', 'outcome', 'prior_rev', 'new_rev', 'summary'].includes(k)), [], `🔴 ${L}: an unexpected audit field`);
  });

  await cell('PA-AUDIT-N: revision N\'s projection fails, N+1 commits, recovery ⇒ both records once, each with its own actor, revs and ORIGINAL time', async (L) => {
    let failAudit = true;
    const W = world({ hooks: { beforeTx: async (p) => { if (failAudit && p.startsWith('admin_audit/')) throw new Error('audit write down'); } } });
    const t1 = W.clock;
    const [[c1, lines1]] = [await quiet(() => W.set({ expected_rev: 0, min_food_cents: 90000 }, 't_admin'))];
    assert.deepStrictEqual([c1.status, c1.body.rev, await W.audit(), Object.keys((await W.node()).pending_audit)], [200, 1, {}, ['1']], `🔴 ${L}: the change stands; its payload waits (${JSON.stringify(c1.body)})`);
    assert.ok(lines1.some((l) => l === 'delivery_pin_audit_alert projection_failed'), `🔴 ${L}: the failed projection alerts, code only (${JSON.stringify(lines1)})`);
    W.clock = Date.UTC(2026, 11, 1, 3, 0, 0);   // the NEXT month
    const t2 = W.clock;
    const [c2] = await quiet(() => W.set({ expected_rev: 1, max_attempts: 7 }, 't_admin2'));
    assert.deepStrictEqual([c2.status, c2.body.rev, Object.keys((await W.node()).pending_audit).sort()], [200, 2, ['1', '2']], `🔴 ${L}: revision N+1 keeps revision N's payload`);
    failAudit = false; W.clock = Date.UTC(2026, 11, 5, 0, 0, 0);
    const [rec] = await quiet(() => AUD.projectPending(W.db));
    const a = await W.audit();
    assert.deepStrictEqual([rec, a], [{ projected: 2, kept: 0, failed: 0 }, {
      [AUD.monthOf(t1)]: { pin_1: { actor_uid: 'adm_1', op: 'pin_config_set', at: t1, outcome: 'committed', prior_rev: 0, new_rev: 1, summary: { fields: ['min_food_cents'], enforce_rids_count: 0, canary_count: 0 } } },
      [AUD.monthOf(t2)]: { pin_2: { actor_uid: 'adm_2', op: 'pin_config_set', at: t2, outcome: 'committed', prior_rev: 1, new_rev: 2, summary: { fields: ['max_attempts'], enforce_rids_count: 0, canary_count: 0 } } } }], `🔴 ${L}: ${JSON.stringify(a)}`);
    assert.notStrictEqual(AUD.monthOf(t1), AUD.monthOf(t2), 'premise: two months');
    assert.strictEqual((await W.node()).pending_audit, undefined, `🔴 ${L}: pending_audit is empty after recovery`);
    const node = JSON.stringify(await W.node());
    const [again] = await quiet(() => AUD.projectPending(W.db));
    assert.deepStrictEqual([again, JSON.stringify(await W.audit()), JSON.stringify(await W.node())], [{ projected: 0, kept: 0, failed: 0 }, JSON.stringify(a), node], `🔴 ${L}: a second recovery changes nothing`);
    // a record that already exists is never replaced by a later projection of the same rev
    await W.db.ref(`${NODE}/pending_audit/2`).set({ ...a[AUD.monthOf(t2)].pin_2, actor_uid: 'someone_else' });
    const [dup] = await quiet(() => AUD.projectPending(W.db));
    assert.deepStrictEqual([dup, (await W.audit())[AUD.monthOf(t2)].pin_2.actor_uid, (await W.node()).pending_audit], [{ projected: 0, kept: 1, failed: 0 }, 'adm_2', undefined], `🔴 ${L}: create-once`);
  });

  await cell('PA-AUDIT-ARRAY: the database hands dense numeric keys back as an ARRAY — a waiting payload survives the next commit and recovers, in both shapes', async (L) => {
    const t1 = Date.UTC(2026, 9, 3, 9, 0, 0);   // an EARLIER month than the world's clock: each record lands in the month of its own time
    const p1 = AUD.payloadFor({ actor_uid: 'adm_1', op: 'pin_config_set', at: t1, prior_rev: 0, new_rev: 1, summary: { fields: ['min_food_cents'], enforce_rids_count: 0, canary_count: 0 } });
    assert.deepStrictEqual([AUD.pendingOf([null, p1]), AUD.pendingOf({ 1: p1 }), AUD.pendingOf([undefined, p1, null]), AUD.pendingOf(null), AUD.pendingOf('x'), AUD.pendingOf([])],
      [{ 1: p1 }, { 1: p1 }, { 1: p1 }, {}, {}, {}], `🔴 ${L}: ONE reader of the waiting payloads — the map and the array give the same children, empty slots skipped`);
    for (const [who, commit] of [['the portal writer', (W) => W.set({ expected_rev: 1, max_attempts: 7 }, 't_admin2')], ['the rollout CLI', (W) => W.rollout({ stage: 'all_ok', apply: true })]]) {
      let failAudit = true;
      const W = world({ seed: { platform_config: { delivery_pin: { min_food_cents: 90000, version: 1, updated_by: 'adm_1', updated_at: t1, pending_audit: [null, p1] } } },
        hooks: { beforeTx: async (p) => { if (failAudit && p.startsWith('admin_audit/')) throw new Error('audit write down'); } } });
      assert.ok(Array.isArray((await W.node()).pending_audit), 'premise: the stored form read back is the array (what the SDK returns for pending_audit/{1})');
      await quiet(() => commit(W));
      const waiting = AUD.pendingOf((await W.node()).pending_audit);
      assert.deepStrictEqual([(await W.node()).version, Object.keys(waiting).sort(), waiting[1]], [2, ['1', '2'], p1], `🔴 ${L} (${who}): revision 2 keeps revision 1's waiting payload`);
      failAudit = false;
      const [rec, lines] = await quiet(() => AUD.projectPending(W.db));
      const a = await W.audit();
      assert.deepStrictEqual([rec, lines, a[AUD.monthOf(t1)] && a[AUD.monthOf(t1)].pin_1, Object.keys(a[AUD.monthOf(W.clock)] || {}), (await W.node()).pending_audit],
        [{ projected: 2, kept: 0, failed: 0 }, [], p1, ['pin_2'], undefined], `🔴 ${L} (${who}): both records recovered once, no false alert for an empty slot`);
    }
    // the recovery alone, on the array form: slot 0 is not a payload and raises nothing
    const W = world({ seed: { platform_config: { delivery_pin: { version: 1, pending_audit: [null, p1] } } } });
    const [rec, lines] = await quiet(() => AUD.projectPending(W.db));
    assert.deepStrictEqual([rec, lines, (await W.audit())[AUD.monthOf(t1)]], [{ projected: 1, kept: 0, failed: 0 }, [], { pin_1: p1 }], `🔴 ${L}: the sweep projects the array form`);
  });

  await cell('PA-ROLLOUT-REFUSED: an APPLIED stage move that is refused leaves a refused record (names only); a dry run writes nothing', async (L) => {
    const W = world({ seed: { platform_config: { delivery_pin: { enforce_all: true, rollout: { stage: 'all_ok' }, version: 3 } } } });
    const before = JSON.stringify(await W.node());
    const [dry] = await quiet(() => W.rollout({ stage: 'dark' }));
    assert.deepStrictEqual([dry.error, await W.audit(), JSON.stringify(await W.node())], ['selector_outside_stage', {}, before], `🔴 ${L}: a dry-run refusal writes nothing`);
    const [dryCanary] = await quiet(() => W.rollout({ stage: 'canary_ok', canary_rids: { r_zz: true } }));
    assert.deepStrictEqual([dryCanary.error, await W.audit(), JSON.stringify(await W.node())], ['bad_canary', {}, before], `🔴 ${L}: a dry run refused before the node is read writes nothing either`);
    const [r] = await quiet(() => W.rollout({ stage: 'dark', apply: true }));
    const recs = Object.values((await W.audit())[AUD.monthOf(W.clock)] || {});
    assert.deepStrictEqual([r.ok, r.error, r.enforce_all, JSON.stringify(await W.node()), recs],
      [false, 'selector_outside_stage', true, before, [{ op: 'pin_rollout_set', at: W.clock, outcome: 'refused:selector_outside_stage', prior_rev: 3, summary: { fields: ['rollout'] } }]],
      `🔴 ${L}: the refusal is recorded once — the tool's op, no actor, the rev it judged, field names only (${JSON.stringify(recs)})`);
    const [c] = await quiet(() => W.rollout({ stage: 'canary_ok', canary_rids: { r_zz: true }, apply: true }));
    const recs2 = Object.values((await W.audit())[AUD.monthOf(W.clock)] || {}).filter((x) => x.outcome === 'refused:bad_canary');
    assert.deepStrictEqual([c.error, recs2], ['bad_canary', [{ op: 'pin_rollout_set', at: W.clock, outcome: 'refused:bad_canary', summary: { fields: ['rollout'] } }]], `🔴 ${L}: a refused canary list is recorded too (no rid in the record)`);
    assert.ok(!/r_zz|true/.test(JSON.stringify(recs.concat(recs2).map((x) => x.summary))), `🔴 ${L}: no value or restaurant id in a summary`);
    W.registryOk = false;
    const n0 = Object.keys((await W.audit())[AUD.monthOf(W.clock)]).length;
    const [u] = await quiet(() => W.rollout({ stage: 'dark', apply: true }));
    assert.deepStrictEqual([u.error, Object.keys((await W.audit())[AUD.monthOf(W.clock)]).length], ['unavailable', n0], `🔴 ${L}: «unavailable» judged nothing and records nothing (as the portal writer)`);
  });

  await cell('PA-UNENFORCED: an unregistered rid written around the callable enforces nothing for a registered restaurant and blocks nothing', async (L) => {
    const W = world({ seed: { platform_config: { delivery_pin: { enforce_rids: { r_ghost: true }, min_food_cents: 90000, version: 4 } } } });
    const { cfg, fallback } = await DP.readPinConfig(W.db);
    assert.deepStrictEqual([['r_a', 'r_b', 'r_c'].map((r) => DP.pinEnforced(cfg, r)), cfg.min_food_cents, fallback], [[false, false, false], 90000, false], `🔴 ${L}: the readers consult no registry and no registered restaurant matches`);
    const [g] = await quiet(() => W.get());
    assert.deepStrictEqual([g.status, g.body.config.enforce_rids], [200, { r_ghost: true }], `🔴 ${L}: the admin read shows what is stored`);
  });

  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`delivery-pin-admin: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
