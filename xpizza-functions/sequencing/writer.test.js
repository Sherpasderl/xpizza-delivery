'use strict';
// BUILD-stacked-seq-server r5 T5 — the writer-side helpers autoAssign and sweep call (index.js keeps only the hunks):
//   readSeqFlag    — config/stack_sequencing_enabled, read ONCE per invocation; only `true` is ON (absent / false / junk /
//                    read error → OFF)
//   filterEligible — the {stackFilter} candidate filter: a 1-order driver stays a candidate iff the pair is CROSS-HUB (D7:
//                    today's rule exactly) or same-hub AND the cheap gate passes; 0-order drivers untouched; read error → drop
//   planForWriter  — today (cross-hub / not one order) | single (any same-hub refusal, deadline, no time left) | stack
//   postClaimSeq   — the bounded (3 s) post-claim checks: changed | confirm false | ok; a stall throws `deadline`
// Run: node sequencing/writer.test.js
const assert = require('assert');
const { createFakeDb } = require('../merchant/_fake-db');
const W = require('./writer');
const { isDeadline } = require('./bounded');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('writer: FAILED — exited without completing'); process.exitCode = 1; } });

const HUB = { lat: 15.5, lng: -88.0 }; const NORTE = { lat: 15.6, lng: -88.1 };
const ident = (h) => ({ hub_lat: h.lat, hub_lng: h.lng, delivery_radius_km: 8, version: 1, active: true, name: 'TB', phone: '+504' });
const R = 2_000_000_000_000;
const prep = (r) => ({ committed_min: 20, extra_min: 0, accepted_at: r - 1200000, ready_at: r });
const hubOf = { tb_centro: HUB, tb_norte: NORTE };
const pk = (oid, rid, drv, status) => ({ order_id: oid, type: 'pickup', restaurant_id: rid, destination_lat: hubOf[rid].lat, destination_lng: hubOf[rid].lng, assigned_driver_id: drv, status });
const dl = (oid, drv, status) => ({ order_id: oid, type: 'delivery', assigned_driver_id: drv, status });
const ord = (rid, over = {}) => ({ order_type: 'delivery', status: 'preparing', restaurant_id: rid, lat: 15.52, lng: -88.02, prep: prep(R), ...over });
// drivers: d0 free; d1 holds a tb_centro order WITH prep; d2 holds a tb_norte order; d3 holds a tb_centro order WITHOUT prep
function world(newRid = 'tb_centro', newOver = {}) {
  return createFakeDb({
    config: {},
    restaurants: { tb_centro: { identity: ident(HUB) }, tb_norte: { identity: ident(NORTE) } },
    tasks: {
      o1_pickup: pk('o1', 'tb_centro', 'd1', 'accepted'), o1_delivery: dl('o1', 'd1', 'accepted'),
      o2_pickup: pk('o2', 'tb_norte', 'd2', 'accepted'), o2_delivery: dl('o2', 'd2', 'accepted'),
      o3_pickup: pk('o3', 'tb_centro', 'd3', 'accepted'), o3_delivery: dl('o3', 'd3', 'accepted'),
      nx_pickup: pk('nx', newRid, null, 'pending'), nx_delivery: dl('nx', null, 'pending'),
    },
    orders: { o1: ord('tb_centro'), o2: ord('tb_norte'), o3: ord('tb_centro', { prep: null }), nx: ord(newRid, newOver) },
  });
}
const E = (driverId, orderCount) => ({ driverId, orderCount });
const ELIGIBLE = [E('d0', 0), E('d1', 1), E('d2', 1), E('d3', 1)];
const active = { d1: new Set(['o1']), d2: new Set(['o2']), d3: new Set(['o3']) };

(async () => {
  // ── 1. the flag: only `true` is ON ──────────────────────────────────────────────────────────────────────────
  {
    const db = createFakeDb({});
    assert.strictEqual(await W.readSeqFlag(db), false, 'absent → OFF');
    for (const v of [false, 'true', 1, {}]) { db.put('config/stack_sequencing_enabled', v); assert.strictEqual(await W.readSeqFlag(db), false, `${JSON.stringify(v)} → OFF`); }
    // Codex r1 P1 ruling: stop-order sequencing REQUIRES the tracker-fixes tracker — BOTH flags `true`, each failing OFF
    for (const [seq, trk, want] of [[true, true, true], [true, false, false], [true, 'ABSENT', false], [true, 'true', false], [false, true, false], ['ABSENT', true, false]]) {
      const d = createFakeDb({ config: { ...(seq === 'ABSENT' ? {} : { stack_sequencing_enabled: seq }), ...(trk === 'ABSENT' ? {} : { tracker_fixes_enabled: trk }) } });
      assert.strictEqual(await W.readSeqFlag(d), want, `stack_sequencing ${JSON.stringify(seq)} × tracker_fixes ${JSON.stringify(trk)} → ${want ? 'ON' : 'OFF'}`);
    }
    db.put('config/stack_sequencing_enabled', true); db.put('config/tracker_fixes_enabled', true); assert.strictEqual(await W.readSeqFlag(db), true, 'both true → ON');
    db.failReads.add('config'); assert.strictEqual(await W.readSeqFlag(db), false, 'a read error → OFF');
    ok('readSeqFlag: ON only when stack_sequencing_enabled AND tracker_fixes_enabled are === true; every other combination, junk or a read error → OFF');
  }

  // ── 2. the candidate filter (D7) ────────────────────────────────────────────────────────────────────────────
  {
    const tasksOf = (db) => db.get('tasks');
    const ids = (xs) => xs.map((x) => x.driverId);
    // a tb_centro new order: d1 same-hub + prep → kept; d2 cross-hub → kept (today's rule); d3 same-hub no prep → dropped
    let db = world('tb_centro');
    assert.deepStrictEqual(ids(await W.filterEligible(db, tasksOf(db), ELIGIBLE, active, 'nx')), ['d0', 'd1', 'd2'], 'D7: d1 same-hub kept, d2 cross-hub kept, d3 dropped');
    // a tb_norte new order: d2 is now same-hub (+prep) → kept; d1 and d3 are cross-hub → kept regardless of prep
    db = world('tb_norte');
    assert.deepStrictEqual(ids(await W.filterEligible(db, tasksOf(db), ELIGIBLE, active, 'nx')), ['d0', 'd1', 'd2', 'd3'], 'cross-hub pairs keep today’s rule even without prep (D7)');
    // the NEW order has no prep: every same-hub 1-order driver is dropped, cross-hub ones stay
    db = world('tb_centro', { prep: null });
    assert.deepStrictEqual(ids(await W.filterEligible(db, tasksOf(db), ELIGIBLE, active, 'nx')), ['d0', 'd2']);
    // a read failure on an order → that 1-order driver is dropped (fail closed); 0-order drivers never read anything
    db = world('tb_centro'); db.failReads.add('orders/o1');
    assert.deepStrictEqual(ids(await W.filterEligible(db, tasksOf(db), ELIGIBLE, active, 'nx')), ['d0', 'd2'], 'd1 dropped on the read error (d3 has no prep)');
    ok('filterEligible: 0-order untouched; cross-hub 1-order kept (today’s rule, D7); same-hub kept only with the cheap gate (prep + coords); a read error drops');
  }

  // ── 3. planForWriter: today | single | stack ────────────────────────────────────────────────────────────────
  {
    const fake = (legs) => async () => ({ ok: true, status: 200, text: async () => JSON.stringify([
      { originIndex: 0, destinationIndex: 0, condition: 'ROUTE_EXISTS', duration: `${legs[0]}s` }, { originIndex: 0, destinationIndex: 1, condition: 'ROUTE_EXISTS', duration: `${legs[1]}s` },
      { originIndex: 1, destinationIndex: 1, condition: 'ROUTE_EXISTS', duration: `${legs[2]}s` }, { originIndex: 2, destinationIndex: 0, condition: 'ROUTE_EXISTS', duration: `${legs[3]}s` }]) });
    const base = { uid: 'd1', newOid: 'nx', key: 'k', transport: fake([600, 650, 50, 100]), now: () => R - 3600000 };
    const far = Date.now() + 60000;
    let db = world('tb_centro');
    const s = await W.planForWriter({ db, ...base, invocationDeadline: far });
    assert.strictEqual(s.mode, 'stack'); assert.ok(s.decision && s.deadlineAt <= Date.now() + 5000, 'a planning deadline ≤ 5 s');
    db = world('tb_norte');
    assert.deepStrictEqual(await W.planForWriter({ db, ...base, invocationDeadline: far }), { mode: 'today', reason: 'cross_hub' }, 'cross-hub → today (D7)');
    db = world('tb_centro');
    assert.deepStrictEqual(await W.planForWriter({ db, ...base, uid: 'd0', invocationDeadline: far }), { mode: 'today', reason: 'not_one' }, 'no incumbent → today');
    db = world('tb_centro');
    assert.deepStrictEqual(await W.planForWriter({ db, ...base, transport: fake([300, 300, 900, 900]), invocationDeadline: far }), { mode: 'single', reason: 'over_6min' });
    db = world('tb_centro', { prep: null });
    assert.deepStrictEqual(await W.planForWriter({ db, ...base, invocationDeadline: far }), { mode: 'single', reason: 'no_prep' });
    db = world('tb_centro');
    assert.deepStrictEqual(await W.planForWriter({ db, ...base, key: '', invocationDeadline: far }), { mode: 'single', reason: 'no_key' });
    // no time left (< 20 s of the invocation) — the GATE still runs, so a cross-hub pair keeps today's path; same-hub → single
    db = world('tb_centro'); let calls = 0; const counting = async (...a) => { calls++; return fake([600, 650, 50, 100])(...a); };
    assert.deepStrictEqual(await W.planForWriter({ db, ...base, transport: counting, invocationDeadline: Date.now() + 19000 }), { mode: 'single', reason: 'no_time' });
    assert.strictEqual(calls, 0, 'no call without time');
    db = world('tb_norte');
    assert.deepStrictEqual(await W.planForWriter({ db, ...base, invocationDeadline: Date.now() + 19000 }), { mode: 'today', reason: 'cross_hub' }, 'no time + cross-hub → still today');
    // the caller's plan budget is spent (sweep: > 2 plans this tick) → same as no time
    db = world('tb_centro');
    assert.deepStrictEqual(await W.planForWriter({ db, ...base, invocationDeadline: far, mayPlan: false }), { mode: 'single', reason: 'no_time' });
    ok('planForWriter: stack (deadline ≤ 5 s); cross-hub / not one → today; over_6min / no_prep / no_key → single; < 20 s left or plan budget spent → gate only (cross-hub today, same-hub single, no call)');
  }

  // ── 4. postClaimSeq: bounded fresh reads → changed | confirm false | ok ─────────────────────────────────────
  {
    const decision = { stack_id: 'stk_x', pair: ['nx', 'o1'], ranks: { o1: 1, nx: 2 }, plus_min: 2, incumbentOid: 'o1' };
    const policy = { isAssignable: (o) => ['new', 'preparing', 'ready'].includes(o.status), isHeld: () => false };
    const claimed = () => { const db = world('tb_centro'); db.put('tasks/nx_delivery/assigned_driver_id', 'd1'); return db; };
    const run = (db, over = {}) => W.postClaimSeq({ db, uid: 'd1', newOid: 'nx', decision, reassert: async () => ({ ok: true }), parked: false, ...policy, ...over });
    assert.deepStrictEqual(await run(claimed()), { ok: true });
    let db = claimed(); db.put('tasks/nx_pickup/status', 'cancelled');
    assert.deepStrictEqual(await run(db), { changed: 'cancelled' });
    db = claimed(); db.put('orders/nx/dispatch_parked', true);
    assert.deepStrictEqual(await run(db, { sweep: true }), { changed: 'held' }, 'sweep reads parked fresh');
    db = claimed(); db.put('tasks/o1_pickup/status', 'completed');
    assert.deepStrictEqual(await run(db), { ok: false }, 'the incumbent picked up → confirm false');
    assert.deepStrictEqual(await run(claimed(), { reassert: async () => ({ ok: false, reason: 'off_shift' }) }), { ok: false }, 'reassert refuses → confirm false');
    // a stall → throws deadline within the 3 s budget (the caller's rollbackOrAlert)
    const t0 = Date.now();
    await assert.rejects(run(claimed(), { reassert: () => new Promise(() => {}), budgetMs: 80 }), (e) => isDeadline(e));
    assert.ok(Date.now() - t0 < 500);
    assert.strictEqual(W.POST_CLAIM_MS, 3000, 'a separate 3 s post-claim budget');
    ok('postClaimSeq: ok | changed (fresh, parked for sweep) | confirm false (incumbent moved, reassert refuses); a stall → deadline within budget');
  }

  // ── 5. r1 P1 (deadline): ONE deadline from the claim; not sequenced → the identity ─────────────────────────────
  {
    const p = Promise.resolve(7); const same = W.claimBudget(null);
    assert.strictEqual(same(p), p, 'not sequenced: the very same promise is awaited (today’s path)'); assert.strictEqual(same.end, null);
    const t0 = Date.now(); const b = W.claimBudget({ decision: {} }, 80);
    assert.ok(b.end >= t0 + 80 && b.end <= Date.now() + 80, 'sequenced: the deadline starts at the claim');
    await assert.rejects(b(new Promise(() => {})), (e) => isDeadline(e), 'a stalled read rejects with deadline');
    assert.ok(Date.now() - t0 < 500);
    ok('claimBudget: not sequenced → the identity (same promise); sequenced → ONE deadline from the claim, a stall rejects within it');
  }

  // ── 6. r1 P1 ×2: sequencedPostClaim — every non-ok outcome rolls back ONCE through the caller's rollback; a stalled FIRST
  //       check (holdAfterClaim) is bounded by the claim's deadline ─────────────────────────────────────────────────────
  {
    const decision = { stack_id: 'stk_x', pair: ['nx', 'o1'], ranks: { o1: 1, nx: 2 }, plus_min: 2, incumbentOid: 'o1' };
    const policy = { isAssignable: (o) => ['new', 'preparing', 'ready'].includes(o.status), isHeld: () => false };
    const claimed = () => { const db = world('tb_centro'); db.put('tasks/nx_delivery/assigned_driver_id', 'd1'); return db; };
    const go = async (db, over = {}) => {
      let rb = 0; const out = await W.sequencedPostClaim({ budget: W.claimBudget({ decision }, over.ms || 3000), hold: async () => false, rollback: async () => { rb++; }, db, uid: 'd1', newOid: 'nx', decision, reassert: async () => ({ ok: true }), ...policy, ...over });
      return { out, rb };
    };
    assert.deepStrictEqual(await go(claimed()), { out: 'ok', rb: 0 }, 'ok → no rollback');
    assert.deepStrictEqual(await go(claimed(), { hold: async () => 'held' }), { out: 'held', rb: 1 }, 'held → ONE rollback');
    let db = claimed(); db.put('tasks/nx_pickup/status', 'cancelled');
    assert.deepStrictEqual(await go(db), { out: 'changed', rb: 1 }, 'changed → ONE rollback through the caller');
    db = claimed(); db.put('tasks/o1_pickup/status', 'completed');
    assert.deepStrictEqual(await go(db), { out: 'refused', rb: 1 }, 'confirm false → ONE rollback through the caller');
    assert.deepStrictEqual(await go(claimed(), { reassert: async () => { throw new Error('boom'); } }), { out: 'error', rb: 1 }, 'a throw → ONE rollback');
    const t0 = Date.now();
    assert.deepStrictEqual(await go(claimed(), { hold: () => new Promise(() => {}), ms: 80 }), { out: 'error', rb: 1 }, 'a stalled holdAfterClaim → deadline → ONE rollback');
    assert.ok(Date.now() - t0 < 500, 'the stalled FIRST check is bounded by the claim deadline');
    // the deadline is SHARED: a hold that eats most of it leaves postClaimSeq only the remainder
    const t1 = Date.now();
    assert.deepStrictEqual(await go(claimed(), { hold: () => new Promise((r) => setTimeout(() => r(false), 60)), reassert: () => new Promise(() => {}), ms: 100 }), { out: 'error', rb: 1 }, 'hold + stalled reassert share ONE deadline');
    assert.ok(Date.now() - t1 < 300, 'ONE deadline, not two');
    ok('sequencedPostClaim: ok → none; held / changed / confirm false / throw / stalled hold → ONE rollback via the caller; ONE shared deadline');
  }

  // ── 7. r1 P1 (rollback recovery): autoAssign wires the sequenced refusals to the REAL rollbackOrAlert — a failing
  //       claim.rollback() on every branch → the retry recovers it, a double failure → the assignment_strand alert ──────────
  {
    const fs = require('fs'); const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
    const a = src.indexOf('async function rollbackOrAlert('); const z = src.indexOf('\n}\n', a);
    assert.ok(a > 0 && z > a, 'premise: rollbackOrAlert found');
    const rollbackOrAlert = new Function('ServerValue', `${src.slice(a, z + 2)}\nreturn rollbackOrAlert;`)({ TIMESTAMP: 'TS' });
    // the autoAssign sequenced region passes exactly this rollback, and holds no bare claim.rollback()
    const r0 = src.indexOf('exports.autoAssignOnOrderCreate'); const r1 = src.indexOf('\nexports.', r0 + 10);
    const region = src.slice(src.indexOf('    if (seq) {\n      const v = await SEQ.sequencedPostClaim(', r0), src.indexOf('    // attempts=1 = initial assignment.', r0));
    assert.ok(region.length > 0 && src.indexOf('SEQ.sequencedPostClaim(', r0) < r1, 'premise: the autoAssign sequenced region');
    assert.ok(region.includes("rollback: () => rollbackOrAlert(db, claim, orderId, 'autoAssign')"), 'autoAssign: sequenced refusals roll back through rollbackOrAlert');
    assert.ok(!/claim\.rollback\(\)/.test(region), 'autoAssign: no bare claim.rollback() in the sequenced region');
    const decision = { stack_id: 'stk_x', pair: ['nx', 'o1'], ranks: { o1: 1, nx: 2 }, plus_min: 2, incumbentOid: 'o1' };
    const policy = { isAssignable: (o) => ['new', 'preparing', 'ready'].includes(o.status), isHeld: () => false };
    const branches = {
      held: (over) => ({ ...over, hold: async () => 'held' }),
      changed: (over) => { over.db.put('tasks/nx_pickup/status', 'cancelled'); return over; },
      refused: (over) => { over.db.put('tasks/o1_pickup/status', 'completed'); return over; },
      error: (over) => ({ ...over, reassert: async () => { throw new Error('boom'); } }),
      deadline: (over) => ({ ...over, hold: () => new Promise(() => {}), ms: 60 }),
    };
    let k = 0; const withPush = (db) => ({ ...db, ref: (p) => (p === 'dispatcher_alerts' ? { push: async (v) => db.put(`dispatcher_alerts/a${++k}`, v) } : db.ref(p)) });   // the fake has no push()
    for (const [name, mk] of Object.entries(branches)) {
      for (const fails of [1, 2]) {
        const db = world('tb_centro'); db.put('tasks/nx_delivery/assigned_driver_id', 'd1');
        let calls = 0; const claim = { rollback: async () => { if (++calls <= fails) throw new Error('rollback down'); db.put('tasks/nx_delivery/assigned_driver_id', null); } };
        const o = mk({ db });
        const out = await W.sequencedPostClaim({ budget: W.claimBudget({ decision }, o.ms || 3000), hold: o.hold || (async () => false), rollback: () => rollbackOrAlert(withPush(db), claim, 'nx', 'autoAssign'), db, uid: 'd1', newOid: 'nx', decision, reassert: o.reassert || (async () => ({ ok: true })), ...policy });
        assert.strictEqual(out, name === 'deadline' ? 'error' : name, `${name}: outcome`);
        const alertsNow = Object.values(db.get('dispatcher_alerts') || {});
        if (fails === 1) {
          assert.strictEqual(calls, 2, `${name}: a failed rollback is retried`); assert.strictEqual(db.get('tasks/nx_delivery/assigned_driver_id'), null, `${name}: the retry recovers the delivery`);
          assert.deepStrictEqual(alertsNow, [], `${name}: recovered → no alert`);
        } else {
          assert.strictEqual(calls, 2, `${name}: retried once`);
          assert.deepStrictEqual(alertsNow.map((x) => [x.type, x.order_id, x.context]), [['assignment_strand', 'nx', 'autoAssign']], `${name}: a double failure → the assignment_strand alert`);
        }
      }
    }
    ok('autoAssign sequenced refusals use the REAL rollbackOrAlert: held / changed / confirm false / throw / deadline × a failing rollback → retried + recovered; twice → assignment_strand alert');
  }

  // ── 8. Codex #864 P1-1 / P1-2 (min-version gate): the build gate is the LAST check of the shared post-claim step, under the SAME
  //       claim deadline and rollback path. driver_build is written by the REAL client writer (xpizza-driver/build-sync.js). ─────
  {
    const path = require('path'); const { pathToFileURL } = require('url');
    const BG = require('../driver-build-gate');
    const BS = await import(pathToFileURL(path.join(__dirname, '..', '..', 'xpizza-driver', 'build-sync.js')).href);
    const decision = { stack_id: 'stk_x', pair: ['nx', 'o1'], ranks: { o1: 1, nx: 2 }, plus_min: 2, incumbentOid: 'o1' };
    const policy = { isAssignable: (o) => ['new', 'preparing', 'ready'].includes(o.status), isHeld: () => false };
    const claimedAt = async (floor, code) => {
      const db = world('tb_centro'); db.put('tasks/nx_delivery/assigned_driver_id', 'd1');
      db.put('drivers/d1', { status: 'assigned', current_shift_id: 's1' }); db.put('config/driver_min_version', floor);
      const fb = { ref: (_d, p) => p, serverTimestamp: () => ({ '.sv': 'timestamp' }),
        update: async (p, v) => db.ref(p).update(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x && x['.sv'] ? R : x]))) };
      assert.strictEqual(await BS.reportDriverBuild(fb, db, 'd1', 's1', code), true, 'the real client report lands');
      return db;
    };
    const gate = (db) => (end) => BG.refusedAfterClaim(db, 'd1', end);
    const go = async (db, over = {}) => {
      let rb = 0; const t0 = Date.now();
      const out = await W.sequencedPostClaim({ budget: W.claimBudget({ decision }, over.ms || 3000), hold: async () => false, rollback: async () => { rb++; }, db, uid: 'd1', newOid: 'nx', decision, reassert: async () => ({ ok: true }), gate: gate(db), ...policy, ...over });
      return { out, rb, ms: Date.now() - t0 };
    };
    // at the floor, nothing changes ⇒ ok, no rollback
    { const r = await go(await claimedAt(5, 5)); assert.deepStrictEqual([r.out, r.rb], ['ok', 0], 'at the floor ⇒ ok'); }
    // P1-1: the floor RISES during the post-claim reads (the reassert runs mid-step) ⇒ the gate, run LAST, reads it FRESH ⇒ refused
    {
      const db = await claimedAt(5, 5);
      const r = await go(db, { reassert: async () => { db.put('config/driver_min_version', 6); return { ok: true }; } });
      assert.deepStrictEqual([r.out, r.rb], ['refused', 1], '🔴 MV-SEQ-LATE: a floor raised during the post-claim reads ⇒ refused + ONE rollback (the gate is the LAST check)');
    }
    // P1-2: a HANGING gate read ⇒ the claim deadline ⇒ rolled back within it, never finalized late
    {
      const db = await claimedAt(5, 5); const orig = db.ref;
      db.ref = (p) => (p === 'config/driver_min_version' ? { once: () => new Promise(() => {}) } : orig(p));
      const r = await go(db, { ms: 120 });
      assert.notStrictEqual(r.out, 'ok', '🔴 MV-SEQ-HANG: a hanging gate read never yields ok (no late finalize)');
      assert.strictEqual(r.rb, 1, '🔴 MV-SEQ-HANG: ONE rollback through the caller');
      assert.ok(r.ms < 600, `🔴 MV-SEQ-HANG: bounded by the claim deadline (took ${r.ms} ms)`);
    }
    // the sweep calls postClaimSeq directly: a gate refusal is told apart (the sweep raises no_drivers_available for it — P2-3)
    {
      const db = await claimedAt(6, 5);
      const pc = await W.postClaimSeq({ db, uid: 'd1', newOid: 'nx', decision, reassert: async () => ({ ok: true }), gate: gate(db), ...policy, sweep: true });
      assert.deepStrictEqual(pc, { ok: false, gate: true }, '🔴 MV-SEQ-SWEEP: below the floor ⇒ { ok:false, gate:true } (the sweep alerts on it)');
      const pass = await W.postClaimSeq({ db: await claimedAt(5, 5), uid: 'd1', newOid: 'nx', decision, reassert: async () => ({ ok: true }), ...policy, sweep: true });
      assert.deepStrictEqual(pass, { ok: true }, 'no gate given ⇒ today (the flag-OFF / pre-gate callers)');
    }
    {
      const src = require('fs').readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
      const r0 = src.indexOf('exports.autoAssignOnOrderCreate'); const r1 = src.indexOf('\nexports.', r0 + 10);
      const autoSeq = src.slice(src.indexOf('const v = await SEQ.sequencedPostClaim(', r0), src.indexOf('\n', src.indexOf('const v = await SEQ.sequencedPostClaim(', r0)));
      assert.ok(src.indexOf('const v = await SEQ.sequencedPostClaim(', r0) < r1, 'premise: the autoAssign sequenced call');
      assert.ok(autoSeq.includes('gate: (end) => BG.refusedAfterClaim(db, chosen.driverId, end)'), '🔴 MV-SEQ-WIRE: autoAssign passes the gate INTO sequencedPostClaim (same deadline, same rollback)');
      const s0 = src.indexOf('exports.sweepPendingOrders'); const pcAt = src.indexOf('const pc = await SEQ.postClaimSeq(', s0);
      const sweepSeq = src.slice(pcAt, src.indexOf('\n', src.indexOf('\n', pcAt) + 1));
      assert.ok(pcAt > s0, 'premise: the sweep sequenced call');
      assert.ok(sweepSeq.includes('gate: (end) => BG.refusedAfterClaim(db, chosen.driverId, end, gateRun)'), '🔴 MV-SEQ-WIRE: the sweep passes the gate INTO postClaimSeq (the run scope too)');
      assert.ok(/if \(pc\.gate\) await db\.ref\('dispatcher_alerts'\)\.push\(\{ type: 'no_drivers_available'/.test(sweepSeq), '🔴 MV-SEQ-WIRE: a sequenced sweep gate refusal raises no_drivers_available (P2-3)');
    }
    ok('min-version gate in the shared post-claim step: LAST (a floor raised mid-step ⇒ refused), under the claim deadline (a hanging read ⇒ ONE rollback, never a late ok); the sweep sees { gate:true }');
  }

  FINISHED = true;
  console.log(`\nwriter: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
