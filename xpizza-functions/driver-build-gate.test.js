'use strict';
// PLAN-driver-min-version-gate r2 part B — the SERVER gate's decisions (driver-build-gate.js), on the shared fake RTDB, with every
// driver_build record WRITTEN BY THE REAL CLIENT WRITER (xpizza-driver/build-sync.js reportDriverBuild — the same payload the rules
// suite commits on the emulator).
//   MV-OFF     floor absent ⇒ keepEligible keeps every candidate and reads ONLY the floor (driver_build is never read: inert node).
//   MV-ON      floor set ⇒ a candidate stays iff its report carries the CURRENT shift id AND build_code ≥ floor (no report / stale
//              shift / below floor / off shift ⇒ dropped).
//   MV-BAD     floor present but malformed, or any gate read failing ⇒ NO automatic placement (every candidate dropped) + ONE keyed
//              alert (set-if-absent, never repeated).
//   MV-STALL   every gate read and the alert write race ONE deadline per call: a stall ⇒ fail-closed + the keyed alert (committed,
//              the reads leave it the last ALERT_MS), within that deadline — never a fresh budget for the alert (Codex #872).
//   (No post-claim re-check: Codex #872 / advisor 12-14 — the gate is the pre-claim filter only.)
//   MV-RUN     a sweep run shares ONE gate scope: the first stall marks the floor unknown for the run (one stall, one alert).
// Run: node driver-build-gate.test.js
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { fakeRtdb } = require('./test/_fake-rtdb');
const BG = require('./driver-build-gate');

let n = 0; const ok = (l) => console.log(`  ok ${++n} ${l}`);
const NOW = 1_767_000_000_000;
const ALERT = 'dispatcher_alerts/driver_min_version_invalid';

(async () => {
  const BS = await import(pathToFileURL(path.join(__dirname, '..', 'xpizza-driver', 'build-sync.js')).href);
  // the REAL client writer into a fake db: fb.update merges at the path; serverTimestamp resolves to the server clock
  const report = async (db, uid, shiftId, code) => {
    const fb = { ref: (_d, p) => p, serverTimestamp: () => ({ '.sv': 'timestamp' }),
      update: async (p, v) => { const cur = (await db.ref(p).once()).val() || {}; const out = { ...cur };
        for (const [k, x] of Object.entries(v)) out[k] = (x && x['.sv'] === 'timestamp') ? NOW : x; await db.ref(p).set(out); } };
    assert.equal(await BS.reportDriverBuild(fb, db, uid, shiftId, code), true);
  };
  const drivers = { dA: { status: 'available', current_shift_id: 'sA' }, dB: { status: 'available', current_shift_id: 'sB2' },
    dC: { status: 'available', current_shift_id: 'sC' }, dD: { status: 'available', current_shift_id: 'sD' }, dE: { status: 'available', current_shift_id: null } };
  const world = async (floor) => {
    const db = fakeRtdb({ drivers, ...(floor === undefined ? {} : { config: { driver_min_version: floor } }) });
    await report(db, 'dA', 'sA', 5);    // current shift, at floor 5
    await report(db, 'dB', 'sB1', 9);   // a STALE shift (the driver started sB2 and has not re-reported)
    await report(db, 'dC', 'sC', 4);    // current shift, BELOW floor 5
    // dD: never reported; dE: off shift (a report could not exist under the rules)
    db.reads.length = 0;
    return db;
  };
  const cands = () => ['dA', 'dB', 'dC', 'dD', 'dE'].map((driverId) => ({ driverId }));

  // ── MV-OFF ──
  {
    const db = await world(undefined);
    const el = cands();
    assert.equal(await BG.keepEligible(db, el, drivers), true);
    assert.deepEqual(el.map((c) => c.driverId), ['dA', 'dB', 'dC', 'dD', 'dE'], '🔴 MV-OFF: floor absent ⇒ every candidate kept (today)');
    assert.deepEqual(db.reads, ['config/driver_min_version'], '🔴 MV-OFF: only the floor is read — driver_build stays inert');
    assert.equal(await BG.keepEligible(db, [], drivers), false, 'no candidates ⇒ false (the caller’s existing no-taker branch)');
    assert.equal(db.sets, 3, 'no write besides the three client reports');
  }
  ok('MV-OFF: floor absent ⇒ every candidate kept, only the floor is read, nothing written');

  // ── MV-ON ──
  {
    const db = await world(5);
    const el = cands();
    assert.equal(await BG.keepEligible(db, el, drivers), true);
    assert.deepEqual(el.map((c) => c.driverId), ['dA'], '🔴 MV-ON: only the current-shift report at/above the floor stays (stale shift / below / none / off shift dropped)');
    const none = [{ driverId: 'dC' }, { driverId: 'dD' }];
    assert.equal(await BG.keepEligible(db, none, drivers), false, 'nobody eligible ⇒ false');
    assert.deepEqual(none, []);
    assert.equal((await db.ref(ALERT).once()).val(), null, 'a valid floor raises no alert');
  }
  {
    assert.equal(BG.buildOk(5, { build_code: 5, shift_id: 's' }, 's'), true);
    assert.equal(BG.buildOk(5, { build_code: 6, shift_id: 's' }, 's'), true);
    assert.equal(BG.buildOk(5, { build_code: 4, shift_id: 's' }, 's'), false, '🔴 MV-ON: below the floor');
    assert.equal(BG.buildOk(5, { build_code: 9, shift_id: 's1' }, 's2'), false, '🔴 MV-ON: a stale shift id');
    assert.equal(BG.buildOk(5, { build_code: 9, shift_id: 's' }, null), false, 'off shift');
    assert.equal(BG.buildOk(5, null, 's'), false, 'no report');
    assert.equal(BG.buildOk(5, { build_code: '9', shift_id: 's' }, 's'), false, 'a non-integer code');
  }
  ok('MV-ON: a candidate stays iff its report carries the CURRENT shift id and build_code ≥ floor');

  // ── MV-BAD ──
  for (const bad of ['5', 0, -2, 2.5, true, { v: 5 }]) {
    const db = await world(bad);
    const el = cands();
    assert.equal(await BG.keepEligible(db, el, drivers), false, `🔴 MV-BAD: floor ${JSON.stringify(bad)} ⇒ no automatic placement`);
    assert.deepEqual(el, []);
    const a = (await db.ref(ALERT).once()).val();
    assert.equal(a && a.type, 'driver_min_version_invalid', '🔴 MV-BAD: one keyed alert (the candidate filter raises it)');
    assert.equal(a.reason, 'invalid');
    const txns = db.txns;
    await BG.keepEligible(db, cands(), drivers);
    assert.deepEqual((await db.ref(ALERT).once()).val(), a, 'the alert is set-if-absent (never rewritten / repeated)');
    assert.ok(db.txns >= txns);
  }
  {
    const db = await world(5);
    const orig = db.ref;
    db.ref = (p) => (p === 'driver_build' || p.startsWith('driver_build/') ? { once: async () => { throw new Error('unavailable'); } } : orig(p));
    const el = cands();
    assert.equal(await BG.keepEligible(db, el, drivers), false, '🔴 MV-BAD: a failed driver_build read ⇒ no automatic placement');
    assert.deepEqual(el, []);
    db.ref = orig;
    assert.equal((await db.ref(ALERT).once()).val().reason, 'unavailable');
  }
  {
    const db = await world(5);
    const orig = db.ref;
    db.ref = (p) => (p === 'config/driver_min_version' ? { once: async () => { throw new Error('unavailable'); } } : orig(p));
    const el = cands();
    assert.equal(await BG.keepEligible(db, el, drivers), false, '🔴 MV-BAD: a failed floor read ⇒ no automatic placement (never "off")');
    db.ref = orig;
    assert.equal((await db.ref(ALERT).once()).val().reason, 'unavailable');
  }
  ok('MV-BAD: a malformed floor or any failed gate read ⇒ no automatic placement + ONE keyed, set-if-absent alert');

  // ── MV-STALL (Codex #864 P1-2 / #872): every gate read and the alert write race ONE deadline per filter call. A stall = a failed
  //    read (ruling Q3) ⇒ fail-closed + the keyed alert; the reads stop ALERT_MS early so the alert has its slice of the SAME deadline ──
  const HUNG = Symbol('hung');
  const within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(HUNG), ms))]);
  const hangAt = (db, pred) => { const orig = db.ref; db.ref = (p) => (pred(p) ? { once: () => new Promise(() => {}), transaction: () => new Promise(() => {}) } : orig(p)); return () => { db.ref = orig; }; };
  // the alert write with a REAL latency (the fake commits instantly; a hosted write does not)
  const slowAlert = (db, ms) => { const orig = db.ref; db.ref = (p) => { const r = orig(p); return p !== ALERT ? r : { ...r, once: (...x) => r.once(...x), transaction: (...x) => new Promise((ok) => setTimeout(ok, ms)).then(() => r.transaction(...x)) }; }; return () => { db.ref = orig; }; };
  {
    const db = await world(5); const undoA = slowAlert(db, 50); const undo = hangAt(db, (p) => p === 'config/driver_min_version');
    const run = BG.runScope({ ms: 1000 }); const el = cands(); const t0 = Date.now();
    const r = await within(BG.keepEligible(db, el, drivers, run), 2500); const took = Date.now() - t0;
    undo(); undoA();
    const committed = ((await db.ref(ALERT).once()).val() || {}).reason;
    assert.strictEqual(r, false, '🔴 MV-STALL-FLOOR: a hanging floor read ⇒ no automatic placement (never hangs, never admits)');
    assert.deepStrictEqual(el, []);
    assert.ok(took < 1100, `🔴 MV-STALL-FLOOR: within the call's ONE deadline (took ${took} ms)`);
    assert.strictEqual(committed, 'unavailable', '🔴 MV-STALL-ROOM: the stalled read leaves room for the keyed alert — committed when the filter returns');
  }
  {
    const db = await world(5); const undo = hangAt(db, (p) => p === 'driver_build' || p.startsWith('driver_build/'));
    const run = BG.runScope({ ms: 700 }); const el = cands();
    const r = await within(BG.keepEligible(db, el, drivers, run), 1500);
    assert.strictEqual(r, false, '🔴 MV-STALL-PRE: a hanging driver_build read ⇒ no automatic placement (bounded)');
    assert.deepStrictEqual(el, []); undo();
  }
  {
    // malformed ⇒ alert; the alert WRITE hangs ⇒ the call still ends at its deadline (the alert races the SAME end — Codex #872 P2)
    const db = await world('5'); const undo = hangAt(db, (p) => p === ALERT);
    const run = BG.runScope({ ms: 300 }); const t0 = Date.now();
    const r = await within(BG.keepEligible(db, cands(), drivers, run), 1500); const took = Date.now() - t0; undo();
    assert.notStrictEqual(r, HUNG, '🔴 MV-STALL-ALERT: a hanging alert write never holds the call (it races the deadline)');
    assert.strictEqual(r, false, 'premise: no placement');
    assert.ok(took < 450, `🔴 MV-STALL-ALERT: a hanging alert write ends with the call's ONE deadline, never a fresh budget (took ${took} ms)`);
  }
  {
    // the alert never gets a fresh budget: a slow (not hung) floor read that uses most of the deadline leaves the alert only the rest
    const db = await world('5'); const orig = db.ref;
    db.ref = (p) => { const r = orig(p); return p !== 'config/driver_min_version' ? r : { ...r, once: (...x) => new Promise((ok) => setTimeout(ok, 200)).then(() => r.once(...x)) }; };
    const undo = hangAt(db, (p) => p === ALERT);
    const run = BG.runScope({ ms: 900 }); const t0 = Date.now();
    await within(BG.keepEligible(db, cands(), drivers, run), 2500); const took = Date.now() - t0; undo(); db.ref = orig;
    assert.ok(took < 1000, `🔴 MV-STALL-END: the alert races the call's original end (200 ms read + hung alert ⇒ ≈900 ms total, a fresh budget ⇒ ≈1100; took ${took} ms)`);
  }
  ok('MV-STALL: every gate read and the alert write race ONE deadline per call — a stall ⇒ no placement + the keyed alert (committed), never past that deadline');

  // ── MV-RUN (advisor 12-14 (b)): a sweep RUN shares one gate scope — the FIRST stall marks the floor «unknown» for the rest of the
  //    run (fail-closed: no automatic placement, ONE alert, no more waiting); the next run reads it fresh ──
  {
    const db = await world(5); const undo = hangAt(db, (p) => p === 'config/driver_min_version');
    const run = BG.runScope({ ms: 700 }); const t0 = Date.now(); const txns0 = db.txns;   // reads wait ms − ALERT_MS = 200 ms
    for (let i = 0; i < 6; i++) { const el = cands(); assert.strictEqual(await within(BG.keepEligible(db, el, drivers, run), 1500), false, `🔴 MV-RUN: order ${i} ⇒ no placement`); }
    const took = Date.now() - t0;
    assert.ok(took < 600, `🔴 MV-RUN: 6 orders cost ONE stall (≈200 ms + the alert), not 6 (≈1200 ms; took ${took} ms)`);
    assert.strictEqual(run.unknown, true, 'the run scope is marked unknown');
    undo();
    assert.ok(db.txns - txns0 <= 1, `🔴 MV-RUN: ONE alert attempt for the whole run (got ${db.txns - txns0})`);
    const fresh = BG.runScope({ ms: 150 }); const el = cands();
    assert.strictEqual(await BG.keepEligible(db, el, drivers, fresh), true, 'the NEXT run reads the floor fresh');
    assert.deepStrictEqual(el.map((c) => c.driverId), ['dA']);
  }
  ok('MV-RUN: one gate scope per sweep run — the first stall marks the floor unknown for the run (no placement, one alert, one stall of added time); the next run reads fresh');

  console.log(`driver-build-gate: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
