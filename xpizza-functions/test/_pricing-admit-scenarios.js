'use strict';
// B5 commit B (PLAN-5f-B5-pricing-keying r4 §3, r5 §2, r6 §1) — THE ACTIVATION GATE, as DETERMINISTIC interleavings of the REAL
// lifecycle ops (branches/branch-store.js), the REAL gate (branches/pricing-admit.js) and the REAL owner tool
// (tools/pricing-meta-live.js), paused at one named database call (test/_gated-db.js). A «crash» is a call that is paused and
// never released: the op's lease then expires and another caller resumes it from its durable record.
// Shared by branches/pricing-admit.test.js (the in-memory Admin-SDK fake) and test/pricing-admit.emulator.test.js (the REAL
// RTDB): same scenarios, same markers. The gate's node is ONE for the platform, so every scenario starts by clearing it and
// they run one after another; each uses its own brand id.
//   R1  flag set, nobody activated → revoke: no floor (a rollback may proceed) → an activation is refused, nothing written
//   R2  admitted (stamp written), paused before the effect write, a revocation in between → the revoke reports the floor
//   R3  the slow planner: planned, paused, revoked during the pause → its admit aborts: no stamp, no effect
//   R4  a restaurant activated then deactivated → the floor stays, a revoke still reports it
//   R6  two activations racing one revocation → «stamp seen by the revoke» or «admit aborted», never an effect without a stamp
//   C1–C5  the five crash → revoke → resume cells of r6 §1, C4b (no revocation: the resume admits again, the stamp is kept),
//   and a saved plan from a revision that had no gate (refused, never released).
//   (R5 — one order priced identically across the rollback to the floor — is a pricing cell: catalog/pricing-pair-third.)
const assert = require('assert');
const S = require('../branches/branch-store');
const PA = require('../branches/pricing-admit');
const TOOL = require('../tools/pricing-meta-live');
const { gated } = require('./_gated-db');
const { draftTokenOf } = require('./_draft-token');

const DAY = { open: true, start: '11:00', end: '22:00' };
const H7 = { sun: DAY, mon: { open: false }, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY };
const BOUNDS = { min_lat: 13, max_lat: 17, min_lng: -90, max_lng: -83 };
const LOC = { hub: { lat: 15.51, lng: -88.03 }, address_line: 'Blvd 1' };
const NOW = 1_800_000_000_000;
const LATER = NOW + S.LEASE_MS + 1000;   // past any lease taken at NOW
const NINE_MIN = 9 * 60 * 1000;
const input = (brandId, name) => ({ brand_id: brandId, location_name: name, phone: '+50499990000', hours: H7, prep_default_min: 20 });
const readers = require('./_ready-readers').readyReaders();   // G6 S5a: these cells are the GATE's; the readiness rule is admin/admin-activate.test.js
const FIRST = 'stamped-by-the-first-admission';
const NOT_LIVE = { ok: false, error: 'pricing_meta_not_live', retryable: true };
const quiet = async (f) => { const w = console.warn, e = console.error; const seen = []; console.warn = (...a) => seen.push(['warn', ...a]); console.error = (...a) => seen.push(['error', ...a]);
  try { return [await f(), seen]; } finally { console.warn = w; console.error = e; } };
const q = async (f) => (await quiet(f))[0];

// a platform where the flag was never set + one brand whose branches are STAGED and ready, built by the real writers
async function world(db, brandId, { names = ['Centro'], brandOn = true, live = true } = {}) {
  const read = async (p) => (await db.ref(p).once('value')).val();
  await db.ref(PA.NODE).set(null);
  await db.ref('platform_config/service_bounds').set(BOUNDS);
  const rids = [];
  for (const [i, name] of names.entries()) {
    const c = i === 0
      ? await S.createBrandWithDraft(db, { brandId, brandName: `Marca ${brandId}`, input: input(brandId, name), opId: `o${i}`, callerUid: 'own', now: NOW })
      : await S.createDraft(db, { input: input(brandId, name), opId: `o${i}`, callerUid: 'own', now: NOW });
    assert.ok(c && c.rid, `premise: the draft ${name} was created (${JSON.stringify(c)})`);
    const m = await S.materializeBranch(db, { rid: c.rid, token: await draftTokenOf(db, c.rid), location: LOC, now: NOW, callId: `m${i}` });
    assert.deepStrictEqual(m, { ok: true, rid: c.rid, state: 'staged' }, 'premise: the branch is staged');
    await db.ref(`restaurants/${c.rid}/handhelds/h1`).set({ revoked: false, last_seen: 5 });
    rids.push(c.rid);
  }
  await db.ref(`menus/${brandId}`).set({ v: 1 });
  // a brand ALREADY on (switched on before this revision): as the brand activation's own write leaves it — on, the founding marker gone
  if (brandOn) await db.ref(`brands/${brandId}`).update({ activation: { state: 'on', since: 1 }, founding_rid: null });
  if (live) assert.deepStrictEqual(await TOOL.run({ db, action: 'set', apply: true }), { ok: true, action: 'set', live: true, floor: false, written: true, pass: true }, 'premise: Sherpa set the flag (the real tool)');
  const versions = {}; for (const rid of rids) versions[rid] = (await read(`restaurants/${rid}/identity`)).version;
  // what an activation's EFFECT writes touch, to compare before / after
  const effects = async () => ({ brand: await read(`brands/${brandId}`), identities: await Promise.all(rids.map((rid) => read(`restaurants/${rid}/identity`))) });
  // the node, with a floor stamped by an op that started at NOW (inside its first lease) shown as FIRST: the op clock is the
  // real elapsed time, and a resume runs at LATER — so a floor stamped AGAIN by a resume is never FIRST
  const node = async () => { const v = await read(PA.NODE); return v && typeof v === 'object' && v.floor && Number.isFinite(v.floor.at) && v.floor.at >= NOW && v.floor.at < NOW + S.LEASE_MS ? { ...v, floor: { ...v.floor, at: FIRST } } : v; };
  const lock = () => read(`brand_ops/${brandId}`);
  const revoke = () => TOOL.run({ db, action: 'revoke', apply: true });   // the FIRST step of a rollback: the owner's tool, its own result
  return { read, rids, rid: rids[0], versions, effects, node, lock, revoke, brandId };
}
const activeOf = async (w) => Promise.all(w.rids.map(async (rid) => { const i = await w.read(`restaurants/${rid}/identity`); return [i.active === true, i.version - w.versions[rid]]; }));
const lockTxn = (brandId) => (m, p) => m === 'transaction' && p === `brand_ops/${brandId}`;
// the caller is stopped at the op's NEXT checkpoint after the call paused at `first` goes through — i.e. it crashed right
// after `first` committed and before it could record so
async function crashAfter(g, first, brandId) {
  await first.reached;
  const next = g.pause(lockTxn(brandId), () => true);
  first.release();
  await next.reached;   // never released
}

const SCENARIOS = [
  ['R1: flag set, nobody activated → the revoke reports no floor → an activation is then refused and writes nothing', async (db) => {
    const w = await world(db, 'pa_r1');
    const before = await w.effects();
    assert.deepStrictEqual(await w.revoke(), { ok: true, action: 'revoke', live: false, floor: false, written: true, pass: true }, '🔴 ADMIT-R1: nobody was admitted — the revoke passes (the rollback may proceed)');
    const [r, logs] = await quiet(() => S.setBranchActive(db, { rid: w.rid, active: true, expectedVersion: w.versions[w.rid], now: NOW, callId: 'c1', readers }));
    assert.deepStrictEqual(r, NOT_LIVE, '🔴 ADMIT-R1-REFUSED: with the flag revoked an activation is refused');
    assert.deepStrictEqual([await w.effects(), await w.lock(), await w.node()], [before, null, { live: false }], '🔴 ADMIT-R1-REFUSED: nothing written, the op released, no floor');
    assert.deepStrictEqual(logs, [['warn', 'pricing_meta_not_live', JSON.stringify({ kind: 'activate' })]], 'one code-only line: no restaurant, no id');
    // the same on a platform where the flag was never set, or holds anything that is not exactly live:true
    for (const bad of [null, { live: false }, { live: 'true' }, { live: 1 }, true, { floor: { at: 5 } }]) {
      await db.ref(PA.NODE).set(bad);
      assert.deepStrictEqual(await q(() => S.setBranchActive(db, { rid: w.rid, active: true, expectedVersion: w.versions[w.rid], now: NOW, callId: 'c2', readers })), NOT_LIVE, `🔴 ADMIT-R1-REFUSED: node ${JSON.stringify(bad)} ⇒ refused`);
      assert.deepStrictEqual([await w.effects(), await w.lock()], [before, null], `🔴 ADMIT-R1-REFUSED: node ${JSON.stringify(bad)} ⇒ nothing written`);
      assert.deepStrictEqual(await w.node(), bad === true ? true : bad, `🔴 ADMIT-R1-REFUSED: node ${JSON.stringify(bad)} ⇒ a refused admit changes nothing (no floor stamped)`);
    }
    // G6 S5a: a brand activation exists only from OFF and opens at least one branch — so «gated the same way» is shown on a brand that is off
    const wb = await world(db, 'pa_r1b', { brandOn: false, live: false });
    const beforeB = await wb.effects();
    assert.deepStrictEqual(await q(() => S.activateBrand(db, { brandId: 'pa_r1b', open: [wb.rid], now: NOW, callId: 'c3', readers })), NOT_LIVE, '🔴 ADMIT-R1-REFUSED: a brand activation is gated the same way');
    assert.deepStrictEqual([await wb.effects(), await wb.lock()], [beforeB, null], '🔴 ADMIT-R1-REFUSED: and writes nothing');
  }],

  ['R2: admitted (stamp written), paused before the effect write, revoked in the pause → the revoke reports the floor (rollback refused); the op completes', async (db) => {
    const w = await world(db, 'pa_r2');
    const before = await w.effects();
    const g = gated(db);
    const atEffect = g.pause('transaction', 'brands/pa_r2');
    const A = S.setBranchActive(g.db, { rid: w.rid, active: true, expectedVersion: w.versions[w.rid], now: NOW, callId: 'c1', readers });
    await atEffect.reached;
    assert.deepStrictEqual(await w.node(), { live: true, floor: { at: FIRST } }, '🔴 ADMIT-R2-STAMP-FIRST: the floor is durable BEFORE the first effect write is attempted');
    assert.strictEqual((await w.lock()).plan.admit, 'done', '🔴 ADMIT-R2-STAMP-FIRST: and the op has recorded its admission before any effect');
    assert.deepStrictEqual(await w.effects(), before, 'premise: no effect yet');
    const rv = await w.revoke();
    assert.deepStrictEqual([rv.live, rv.floor, rv.pass], [false, true, false], '🔴 ADMIT-R2: the revoke\'s own result shows the floor — the rollback is refused');
    assert.match(TOOL.describe(rv), /REFUSED, permanently/, 'and the tool says so');
    atEffect.release();
    assert.deepStrictEqual(await A, { ok: true, rid: w.rid, state: 'active' }, '🔴 ADMIT-R2: the admitted op runs to completion whatever the flag says now');
    assert.deepStrictEqual([await activeOf(w), await w.lock(), await w.node()], [[[true, 1]], null, { live: false, floor: { at: FIRST } }]);
  }],

  ['R3 — the slow planner: planned, paused nine minutes, renewed, revoked during the pause → its admit aborts: no stamp, no effect; a retry is refused', async (db) => {
    const w = await world(db, 'pa_r3', { brandOn: false });
    const before = await w.effects();
    let t = NOW; const clock = () => t;
    const g = gated(db);
    const atAdmit = g.pause('transaction', PA.NODE);
    const A = quiet(() => S.activateBrand(g.db, { brandId: 'pa_r3', open: [w.rid], now: NOW, callId: 'c1', clock, readers }));
    await atAdmit.reached;
    { const rec = await w.lock(); assert.deepStrictEqual([rec.kind, rec.step, rec.plan.admit], ['activate_brand', 'ready', 'pending'], 'premise: planned, not yet admitted'); }
    t = NOW + NINE_MIN;   // the planner is slow; its lease is renewed on the new clock
    const rv = await w.revoke();
    assert.deepStrictEqual([rv.live, rv.floor, rv.pass], [false, false, true], '🔴 ADMIT-R3: revoked during the pause — no floor, the rollback may proceed');
    atAdmit.release();
    const [r] = await A;
    assert.deepStrictEqual(r, NOT_LIVE, '🔴 ADMIT-R3-ONE-TRANSACTION: the check and the stamp are ONE transaction — an admit after the revoke aborts');
    assert.deepStrictEqual([await w.effects(), await w.lock(), await w.node()], [before, null, { live: false }], '🔴 ADMIT-R3-ONE-TRANSACTION: no stamp, no effect write, the op released');
    assert.deepStrictEqual(await q(() => S.activateBrand(db, { brandId: 'pa_r3', open: [w.rid], now: t + 1, callId: 'c2', readers })), NOT_LIVE, 'the retry is refused');
    assert.deepStrictEqual([await w.effects(), await w.node()], [before, { live: false }]);
  }],

  ['R4: a restaurant activated, then deactivated → the floor is never removed; a revoke still reports it', async (db) => {
    const w = await world(db, 'pa_r4', { brandOn: false });
    assert.deepStrictEqual(await S.activateBrand(db, { brandId: 'pa_r4', open: [w.rid], now: NOW, callId: 'c1', readers }), { ok: true, opened: [w.rid] });
    assert.deepStrictEqual(await w.node(), { live: true, floor: { at: FIRST } });
    const d = await S.setBranchActive(db, { rid: w.rid, active: false, expectedVersion: w.versions[w.rid] + 1, now: NOW + 5 });
    assert.strictEqual(d.ok, true, `premise: the branch is deactivated (${JSON.stringify(d)})`);
    assert.deepStrictEqual(await S.deactivateBrand(db, { brandId: 'pa_r4', now: NOW + 6 }), { ok: true });
    assert.deepStrictEqual(await w.node(), { live: true, floor: { at: FIRST } }, '🔴 ADMIT-R4-FLOOR-STAYS: a deactivation never removes the floor');
    const rv = await w.revoke();
    assert.deepStrictEqual([rv.live, rv.floor, rv.pass], [false, true, false], '🔴 ADMIT-R4-FLOOR-STAYS: the revoke still refuses the rollback');
    assert.deepStrictEqual(await TOOL.run({ db, action: 'set', apply: true }), { ok: true, action: 'set', live: true, floor: true, written: true, pass: true }, '🔴 ADMIT-SET-KEEPS-FLOOR: setting the flag again keeps the floor');
    assert.deepStrictEqual(await w.node(), { live: true, floor: { at: FIRST } }, '🔴 ADMIT-SET-KEEPS-FLOOR: the node holds it');
  }],

  ['R6: two activations racing one revocation → each is «stamp seen by the revoke» or «admit aborted» — never an effect write without a stamp', async (db) => {
    // (a) one admitted before the revoke, one after
    const wa = await world(db, 'pa_r6a'); const wb = await world(db, 'pa_r6b');   // the second world() cleared the node and set the flag again
    const g = gated(db);
    const gA = g.pause('transaction', PA.NODE); const gB = g.pause('transaction', PA.NODE);
    const A = S.setBranchActive(g.db, { rid: wa.rid, active: true, expectedVersion: wa.versions[wa.rid], now: NOW, callId: 'cA', readers });
    await gA.reached;
    const B = quiet(() => S.setBranchActive(g.db, { rid: wb.rid, active: true, expectedVersion: wb.versions[wb.rid], now: NOW + 7, callId: 'cB', readers }));
    await gB.reached;
    gA.release();
    assert.deepStrictEqual(await A, { ok: true, rid: wa.rid, state: 'active' });
    const rv = await wa.revoke();
    assert.deepStrictEqual([rv.live, rv.floor, rv.pass], [false, true, false], '🔴 ADMIT-R6: the admission that committed before the revoke is IN the revoke\'s result');
    gB.release();
    assert.deepStrictEqual((await B)[0], NOT_LIVE, '🔴 ADMIT-R6: the admission after the revoke aborts');
    assert.deepStrictEqual([await activeOf(wa), await activeOf(wb), await wb.lock(), await wa.node()], [[[true, 1]], [[false, 0]], null, { live: false, floor: { at: FIRST } }], '🔴 ADMIT-R6: effects only for the admitted op');
    // (b) both after the revoke
    const wc = await world(db, 'pa_r6c'); const wd = await world(db, 'pa_r6d');
    const g2 = gated(db);
    const gC = g2.pause('transaction', PA.NODE); const gD = g2.pause('transaction', PA.NODE);
    const C = quiet(() => S.setBranchActive(g2.db, { rid: wc.rid, active: true, expectedVersion: wc.versions[wc.rid], now: NOW, callId: 'cC', readers }));
    const D = quiet(() => S.setBranchActive(g2.db, { rid: wd.rid, active: true, expectedVersion: wd.versions[wd.rid], now: NOW, callId: 'cD', readers }));
    await gC.reached; await gD.reached;
    const rv2 = await wc.revoke();
    assert.deepStrictEqual([rv2.live, rv2.floor, rv2.pass], [false, false, true]);
    gC.release(); gD.release();
    assert.deepStrictEqual([(await C)[0], (await D)[0]], [NOT_LIVE, NOT_LIVE], '🔴 ADMIT-R6: both admissions after the revoke abort');
    assert.deepStrictEqual([await activeOf(wc), await activeOf(wd), await wc.node()], [[[false, 0]], [[false, 0]], { live: false }], '🔴 ADMIT-R6: no stamp ⇒ no effect, for both');
  }],

  ['C1: brand activation crashed right after its brand write, revoked → the resume COMPLETES (never a half-open brand)', async (db) => {
    const w = await world(db, 'pa_c1', { brandOn: false });
    const g = gated(db);
    S.activateBrand(g.db, { brandId: 'pa_c1', open: [w.rid], now: NOW, callId: 'c1', readers }).catch(() => {});
    await crashAfter(g, g.pause('transaction', 'brands/pa_c1'), 'pa_c1');
    { const b = await w.read('brands/pa_c1'); const rec = await w.lock();
      assert.deepStrictEqual([b.activation, b.locations[w.rid], rec.step, rec.plan.admit, await activeOf(w)], [{ state: 'on', since: NOW }, 'member', 'ready', 'done', [[false, 0]]], 'premise: the brand write committed, its checkpoint and the identity write did not'); }
    const rv = await w.revoke();
    assert.deepStrictEqual([rv.floor, rv.pass], [true, false]);
    const r = await S.resumeBranchOp(db, { brandId: 'pa_c1', now: LATER, callId: 'r1' });
    assert.deepStrictEqual(r, { ok: true, opened: [w.rid] }, '🔴 ADMIT-C1-DONE-COMPLETES: an op that was admitted is finished whatever the flag says now');
    assert.deepStrictEqual([await activeOf(w), await w.lock(), await w.node()], [[[true, 1]], null, { live: false, floor: { at: FIRST } }], '🔴 ADMIT-C1-DONE-COMPLETES: the branch is open, the op closed, the stamp as written');
  }],

  ['C2: one branch\'s activation crashed right after its membership write, revoked → the resume completes', async (db) => {
    const w = await world(db, 'pa_c2');
    const g = gated(db);
    S.setBranchActive(g.db, { rid: w.rid, active: true, expectedVersion: w.versions[w.rid], now: NOW, callId: 'c1', readers }).catch(() => {});
    await crashAfter(g, g.pause('transaction', 'brands/pa_c2'), 'pa_c2');
    { const rec = await w.lock(); assert.deepStrictEqual([await w.read(`brands/pa_c2/locations/${w.rid}`), rec.step, rec.plan.admit, await activeOf(w)], ['member', 'planned', 'done', [[false, 0]]], 'premise: member, not yet active'); }
    assert.deepStrictEqual((await w.revoke()).floor, true);
    assert.deepStrictEqual(await S.resumeBranchOp(db, { rid: w.rid, now: LATER, callId: 'r1' }), { ok: true, rid: w.rid, state: 'active' }, '🔴 ADMIT-C2-DONE-COMPLETES');
    assert.deepStrictEqual([await activeOf(w), await w.lock()], [[[true, 1]], null]);
  }],

  ['C3: brand activation crashed between two identity writes, revoked → the resume completes, each branch stamped exactly once', async (db) => {
    const w = await world(db, 'pa_c3', { names: ['Centro', 'Norte'], brandOn: false });
    const [r1, r2] = w.rids;
    const g = gated(db);
    const atSecond = g.pause('transaction', `restaurants/${r2}/identity`);
    S.activateBrand(g.db, { brandId: 'pa_c3', open: [r1, r2], now: NOW, callId: 'c1', readers }).catch(() => {});
    await atSecond.reached;   // never released
    assert.deepStrictEqual(await activeOf(w), [[true, 1], [false, 0]], 'premise: the first branch is open, the second is not');
    assert.deepStrictEqual((await w.revoke()).floor, true);
    assert.deepStrictEqual(await S.resumeBranchOp(db, { brandId: 'pa_c3', now: LATER, callId: 'r1' }), { ok: true, opened: [r1, r2] }, '🔴 ADMIT-C3-DONE-COMPLETES');
    assert.deepStrictEqual(await activeOf(w), [[true, 1], [true, 1]], '🔴 ADMIT-C3-ONCE: each branch\'s version moved by exactly one');
    assert.deepStrictEqual([(await w.read(`restaurants/${r1}/identity`)).active_changed_at, (await w.read(`restaurants/${r2}/identity`)).active_changed_at, await w.lock()], [NOW, NOW, null]);
  }],

  // G6 S5a (Codex #912, advisor 12-16 option A): a plan saved BEFORE admission is never carried forward. A reader-less resume (the
  // owner's `branches-admin resume`) cannot ask the facts again, so it ends `interrupted` — nothing written, the op released, the
  // floor stamp left as it is. The caller's own retry is a live attempt: it asks the facts again and meets the admission as before.
  ['C4: crashed after the admit and before its checkpoint, revoked → the resume is interrupted and released (no effect, the stamp stays); the retry is refused', async (db) => {
    const w = await world(db, 'pa_c4');
    const before = await w.effects();
    const g = gated(db);
    S.setBranchActive(g.db, { rid: w.rid, active: true, expectedVersion: w.versions[w.rid], now: NOW, callId: 'c1', readers }).catch(() => {});
    await crashAfter(g, g.pause('transaction', PA.NODE), 'pa_c4');
    assert.deepStrictEqual([await w.node(), (await w.lock()).plan.admit, await w.effects()], [{ live: true, floor: { at: FIRST } }, 'pending', before], 'premise: stamped, the admission not yet recorded on the op, no effect');
    const rv = await w.revoke();
    assert.deepStrictEqual([rv.floor, rv.pass], [true, false], 'the stamp refuses the rollback (the safe direction)');
    assert.deepStrictEqual(await q(() => S.resumeBranchOp(db, { rid: w.rid, now: LATER, callId: 'r1' })), { ok: false, error: 'interrupted' }, '🔴 ADMIT-C4-INTERRUPTED: a plan saved before admission is not carried forward by a reader-less resume');
    assert.deepStrictEqual([await w.effects(), await w.lock(), await w.node()], [before, null, { live: false, floor: { at: FIRST } }], '🔴 ADMIT-C4-INTERRUPTED: no effect, released, the stamp stays');
    assert.deepStrictEqual(await q(() => S.setBranchActive(db, { rid: w.rid, active: true, expectedVersion: w.versions[w.rid], now: LATER + 1, callId: 'c2', readers })), NOT_LIVE, '🔴 ADMIT-C4-PENDING-READMITS: the retry meets the admission AGAIN — revoked ⇒ refused');
    assert.deepStrictEqual([await w.effects(), await w.lock(), await w.node()], [before, null, { live: false, floor: { at: FIRST } }], '🔴 ADMIT-C4-PENDING-READMITS: no effect, released, the stamp stays');
  }],

  ['C4b: the same crash with NO revocation → the resume is interrupted and released; the retry admits again and completes; the floor keeps its first stamp', async (db) => {
    const w = await world(db, 'pa_c4b');
    const g = gated(db);
    S.setBranchActive(g.db, { rid: w.rid, active: true, expectedVersion: w.versions[w.rid], now: NOW, callId: 'c1', readers }).catch(() => {});
    await crashAfter(g, g.pause('transaction', PA.NODE), 'pa_c4b');
    assert.deepStrictEqual(await S.resumeBranchOp(db, { rid: w.rid, now: LATER, callId: 'r1' }), { ok: false, error: 'interrupted' }, '🔴 ADMIT-C4B-INTERRUPTED: the reader-less resume carries no plan forward');
    assert.deepStrictEqual([await activeOf(w), await w.lock(), await w.node()], [[[false, 0]], null, { live: true, floor: { at: FIRST } }], '🔴 ADMIT-C4B-INTERRUPTED: nothing opened, released, the stamp stays');
    assert.deepStrictEqual(await S.setBranchActive(db, { rid: w.rid, active: true, expectedVersion: w.versions[w.rid], now: LATER + 1, callId: 'c2', readers }), { ok: true, rid: w.rid, state: 'active' }, '🔴 ADMIT-C4B: still live ⇒ the retry admits and completes');
    assert.deepStrictEqual([await w.node(), await activeOf(w), await w.lock()], [{ live: true, floor: { at: FIRST } }, [[true, 1]], null], '🔴 ADMIT-FLOOR-ONCE: the floor is written once — the second admission does not re-stamp it');
  }],

  ['C5: crashed after planning and before the admit, revoked → the resume is interrupted and released (no stamp, no effect); the retry is refused', async (db) => {
    const w = await world(db, 'pa_c5');
    const before = await w.effects();
    const g = gated(db);
    const atAdmit = g.pause('transaction', PA.NODE);
    S.setBranchActive(g.db, { rid: w.rid, active: true, expectedVersion: w.versions[w.rid], now: NOW, callId: 'c1', readers }).catch(() => {});
    await atAdmit.reached;   // never released
    { const rec = await w.lock(); assert.deepStrictEqual([rec.step, rec.plan.admit], ['planned', 'pending'], 'premise: planned, never admitted'); }
    const rv = await w.revoke();
    assert.deepStrictEqual([rv.floor, rv.pass], [false, true]);
    assert.deepStrictEqual(await q(() => S.resumeBranchOp(db, { rid: w.rid, now: LATER, callId: 'r1' })), { ok: false, error: 'interrupted' }, '🔴 ADMIT-C5-INTERRUPTED: a plan saved before admission is not carried forward by a reader-less resume');
    assert.deepStrictEqual([await w.effects(), await w.lock(), await w.node()], [before, null, { live: false }], '🔴 ADMIT-C5-INTERRUPTED: no stamp, no effect, released');
    assert.deepStrictEqual(await q(() => S.setBranchActive(db, { rid: w.rid, active: true, expectedVersion: w.versions[w.rid], now: LATER + 1, callId: 'c2', readers })), NOT_LIVE, '🔴 ADMIT-C5-SAVED-PLAN-ADMITS: the retry does not skip the admit');
    assert.deepStrictEqual([await w.effects(), await w.lock(), await w.node()], [before, null, { live: false }], '🔴 ADMIT-C5-SAVED-PLAN-ADMITS: no stamp, no effect, released');
  }],

  ['a saved plan from a revision that had no gate (no admit field): refused, NEVER released, one code-only alert — live or not', async (db) => {
    const w = await world(db, 'pa_old');
    const before = await w.effects();
    const g = gated(db);
    const atAdmit = g.pause('transaction', PA.NODE);
    S.setBranchActive(g.db, { rid: w.rid, active: true, expectedVersion: w.versions[w.rid], now: NOW, callId: 'c1', readers }).catch(() => {});
    await atAdmit.reached;   // never released
    // the record such a revision saved: this op's own, without the field
    assert.strictEqual(await w.read('brand_ops/pa_old/plan/admit'), 'pending', 'premise');
    await db.ref('brand_ops/pa_old/plan/admit').set(null);
    const rec = await w.lock();
    const [r, logs] = await quiet(() => S.resumeBranchOp(db, { rid: w.rid, now: LATER, callId: 'r1' }));
    assert.deepStrictEqual(r, { ok: false, error: 'activation_plan_unadmitted' }, '🔴 ADMIT-OLD-PLAN: effects unknown ⇒ refused');
    const after = await w.lock();
    assert.ok(after, '🔴 ADMIT-OLD-PLAN: the record STAYS for a person (never released)');
    assert.deepStrictEqual([after.op_id, after.kind, after.plan, after.inputs], [rec.op_id, rec.kind, rec.plan, rec.inputs], '🔴 ADMIT-OLD-PLAN: the record STAYS for a person (never released)');
    assert.deepStrictEqual([await w.effects(), await w.node()], [before, { live: true }], '🔴 ADMIT-OLD-PLAN: no effect, no stamp');
    assert.deepStrictEqual(logs, [['error', 'activation_plan_without_admit', JSON.stringify({ kind: 'activate', step: 'planned' })]], '🔴 ADMIT-OLD-PLAN: one code-only alert');
    assert.deepStrictEqual(await TOOL.run({ db, action: 'open-activations' }), { ok: true, action: 'open-activations', open: 1, written: false, pass: false }, '🔴 ADMIT-TOOL-OPEN: and the release gate counts it (count only)');
  }],

  ['the owner tool: read-only by default, dry run without --apply, presence only', async (db) => {
    const w = await world(db, 'pa_tool', { live: false });
    assert.deepStrictEqual(await TOOL.run({ db, action: 'status' }), { ok: true, action: 'status', live: false, floor: false, written: false, dryRun: false, pass: true });
    for (const action of ['set', 'revoke']) {
      assert.deepStrictEqual(await TOOL.run({ db, action }), { ok: true, action, live: false, floor: false, written: false, dryRun: true, pass: true }, `🔴 ADMIT-TOOL-DRY: --${action} without --apply`);
      assert.strictEqual(await w.node(), null, `🔴 ADMIT-TOOL-DRY: --${action} without --apply writes nothing`);
    }
    assert.deepStrictEqual(await TOOL.run({ db, action: 'open-activations' }), { ok: true, action: 'open-activations', open: 0, written: false, pass: true });
    assert.strictEqual((await TOOL.run({ db, action: 'bogus', apply: true })).refused, 'bad_arguments');
    await TOOL.run({ db, action: 'set', apply: true });
    assert.deepStrictEqual(await S.setBranchActive(db, { rid: w.rid, active: true, expectedVersion: w.versions[w.rid], now: NOW, callId: 'c1', readers }), { ok: true, rid: w.rid, state: 'active' }, '🔴 ADMIT-LIVE-ADMITS: with the flag set a ready branch activates (the admit decides on the database\'s value, never on an empty cache)');
    for (const action of ['status', 'set', 'revoke']) {
      const r = await TOOL.run({ db, action, apply: action !== 'status' });
      const out = TOOL.describe(r);
      assert.ok(!out.includes(String(NOW)) && !out.includes('pa_tool') && !out.includes(w.rid), `🔴 ADMIT-TOOL-PRESENCE: --${action} prints no time and no id (${out})`);
      assert.deepStrictEqual(Object.keys(r).sort(), ['action', 'floor', 'live', 'ok', 'pass', 'written', ...(action === 'status' ? ['dryRun'] : [])].sort(), `🔴 ADMIT-TOOL-PRESENCE: --${action} returns booleans only`);
      assert.strictEqual(typeof r.floor, 'boolean');
    }
  }],
];

// `only`: a label prefix (the mutant sweep runs one scenario: node branches/pricing-admit.test.js 'R2:')
async function runScenarios(makeDb, { perScenarioMs = 20000, log = console.log, only = null } = {}) {
  let done = 0; const failed = [];
  const list = only ? SCENARIOS.filter(([l]) => l.startsWith(only)) : SCENARIOS;
  assert.ok(list.length >= 1, `ADMIT-RUNNER no scenario starts with «${only}»`);
  for (const [label, run] of list) {
    let timer;
    const deadline = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`SCENARIO-TIMEOUT did not finish within ${perScenarioMs} ms`)), perScenarioMs); });
    try { await Promise.race([run(await makeDb()), deadline]); log(`  ✓ ${done + failed.length + 1} ${label}`); done += 1; } catch (e) { failed.push(label); log(`  ✗ ${label}\n      ${e && e.message}`); } finally { clearTimeout(timer); }
  }
  assert.strictEqual(done + failed.length, list.length, `ADMIT-RUNNER not every scenario completed (${done + failed.length}/${list.length})`);
  if (!only) assert.strictEqual(list.length, 13, 'ADMIT-RUNNER the scenario list is whole');
  return { done, failed, total: list.length };
}

module.exports = { SCENARIOS, runScenarios };
