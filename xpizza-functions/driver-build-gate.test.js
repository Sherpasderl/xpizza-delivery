'use strict';
// PLAN-driver-min-version-gate r2 part B — the SERVER gate's decisions (driver-build-gate.js), on the shared fake RTDB, with every
// driver_build record WRITTEN BY THE REAL CLIENT WRITER (xpizza-driver/build-sync.js reportDriverBuild — the same payload the rules
// suite commits on the emulator).
//   MV-OFF     floor absent ⇒ keepEligible keeps every candidate and reads ONLY the floor (driver_build is never read: inert node);
//              refusedAfterClaim ⇒ false with that one read.
//   MV-ON      floor set ⇒ a candidate stays iff its report carries the CURRENT shift id AND build_code ≥ floor (no report / stale
//              shift / below floor / off shift ⇒ dropped).
//   MV-BAD     floor present but malformed, or any gate read failing ⇒ NO automatic placement (every candidate dropped; the
//              post-claim check refuses) + ONE keyed alert (set-if-absent, never repeated).
//   MV-RECHECK refusedAfterClaim reads FRESH floor + report + current_shift_id: a floor raised / a new shift after selection ⇒ refused.
//   MV-STALL   every gate read (and the alert write) is BOUNDED: a stall ⇒ fail-closed + the keyed alert, within the claim deadline.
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
    db.reads.length = 0;
    assert.equal(await BG.refusedAfterClaim(db, 'dD'), false, '🔴 MV-OFF: the post-claim check never refuses with no floor');
    assert.deepEqual(db.reads, ['config/driver_min_version']);
    assert.equal(db.sets, 3, 'no write besides the three client reports');
  }
  ok('MV-OFF: floor absent ⇒ every candidate kept, the post-claim check passes, only the floor is read, nothing written');

  // ── MV-ON ──
  {
    const db = await world(5);
    const el = cands();
    assert.equal(await BG.keepEligible(db, el, drivers), true);
    assert.deepEqual(el.map((c) => c.driverId), ['dA'], '🔴 MV-ON: only the current-shift report at/above the floor stays (stale shift / below / none / off shift dropped)');
    const none = [{ driverId: 'dC' }, { driverId: 'dD' }];
    assert.equal(await BG.keepEligible(db, none, drivers), false, 'nobody eligible ⇒ false');
    assert.deepEqual(none, []);
    assert.equal(await BG.refusedAfterClaim(db, 'dA'), false);
    for (const u of ['dB', 'dC', 'dD', 'dE']) assert.equal(await BG.refusedAfterClaim(db, u), true, `🔴 MV-ON: ${u} refused after the claim`);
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
  ok('MV-ON: a candidate stays iff its report carries the CURRENT shift id and build_code ≥ floor; the post-claim check agrees');

  // ── MV-BAD ──
  for (const bad of ['5', 0, -2, 2.5, true, { v: 5 }]) {
    const db = await world(bad);
    const el = cands();
    assert.equal(await BG.keepEligible(db, el, drivers), false, `🔴 MV-BAD: floor ${JSON.stringify(bad)} ⇒ no automatic placement`);
    assert.deepEqual(el, []);
    const a = (await db.ref(ALERT).once()).val();
    assert.equal(a && a.type, 'driver_min_version_invalid', '🔴 MV-BAD: one keyed alert (the candidate filter raises it)');
    await db.ref(ALERT).set(null);
    assert.equal(await BG.refusedAfterClaim(db, 'dA'), true, `🔴 MV-BAD: floor ${JSON.stringify(bad)} ⇒ the post-claim check refuses`);
    assert.equal(((await db.ref(ALERT).once()).val() || {}).type, 'driver_min_version_invalid', '🔴 MV-BAD-POST: the post-claim check raises the keyed alert too');
    await db.ref(ALERT).set(a);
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
    assert.equal(await BG.refusedAfterClaim(db, 'dA'), true, '🔴 MV-BAD: a failed report read after the claim ⇒ refused');
    db.ref = orig;
    assert.equal((await db.ref(ALERT).once()).val().reason, 'unavailable');
  }
  {
    const db = await world(5);
    const orig = db.ref;
    db.ref = (p) => (p === 'config/driver_min_version' ? { once: async () => { throw new Error('unavailable'); } } : orig(p));
    const el = cands();
    assert.equal(await BG.keepEligible(db, el, drivers), false, '🔴 MV-BAD: a failed floor read ⇒ no automatic placement (never "off")');
    assert.equal(await BG.refusedAfterClaim(db, 'dA'), true, '🔴 MV-BAD: a failed floor read after the claim ⇒ refused');
    db.ref = orig;
    assert.equal((await db.ref(ALERT).once()).val().reason, 'unavailable');
  }
  ok('MV-BAD: a malformed floor or any failed gate read ⇒ no automatic placement + ONE keyed, set-if-absent alert');

  // ── MV-RECHECK: fresh reads after the claim ──
  {
    const db = await world(5);
    const el = cands(); await BG.keepEligible(db, el, drivers);
    assert.deepEqual(el.map((c) => c.driverId), ['dA']);
    await db.ref('config/driver_min_version').set(6);   // the owner raises the floor between selection and the claim
    assert.equal(await BG.refusedAfterClaim(db, 'dA'), true, '🔴 MV-RECHECK: a floor raised after selection ⇒ refused');
    await db.ref('config/driver_min_version').set(5);
    await db.ref('drivers/dA/current_shift_id').set('sA2');   // a new shift, not yet re-reported
    assert.equal(await BG.refusedAfterClaim(db, 'dA'), true, '🔴 MV-RECHECK: a new shift after selection ⇒ refused');
    await report(db, 'dA', 'sA2', 5);
    assert.equal(await BG.refusedAfterClaim(db, 'dA'), false, 'the re-report on the new shift ⇒ admitted');
  }
  ok('MV-RECHECK: the post-claim check reads FRESH floor / report / shift — a raised floor or a new shift after selection ⇒ refused');

  // ── MV-STALL (Codex #864 P1-2, advisor 12-14): every gate read is BOUNDED. A stall = a failed read (ruling Q3) ⇒ fail-closed + the
  //    keyed alert. refusedAfterClaim honours the caller's claim deadline (`end`); without one, its own GATE_MS (= POST_CLAIM_MS). ──
  const HUNG = Symbol('hung');
  const within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(HUNG), ms))]);
  const hangAt = (db, pred) => { const orig = db.ref; db.ref = (p) => (pred(p) ? { once: () => new Promise(() => {}), transaction: () => new Promise(() => {}) } : orig(p)); return () => { db.ref = orig; }; };
  assert.strictEqual(BG.GATE_MS, require('./sequencing/writer').POST_CLAIM_MS, 'the gate bound IS the post-claim budget (one budget)');
  {
    const db = await world(5); const undo = hangAt(db, (p) => p === 'config/driver_min_version');
    const t0 = Date.now();
    const r = await within(BG.refusedAfterClaim(db, 'dA', Date.now() + 100), 1500);
    assert.strictEqual(r, true, '🔴 MV-STALL-POST: a hanging floor read after the claim ⇒ refused within the claim deadline (never hangs, never admits)');
    assert.ok(Date.now() - t0 < 600, `bounded by the caller's deadline (took ${Date.now() - t0} ms)`);
    undo(); assert.strictEqual(((await db.ref(ALERT).once()).val() || {}).reason, 'unavailable', '🔴 MV-STALL-POST: the keyed alert (unavailable)');
  }
  {
    const db = await world(5); const undo = hangAt(db, (p) => p === 'driver_build' || p.startsWith('driver_build/'));
    const run = BG.runScope({ ms: 100 }); const el = cands();
    const r = await within(BG.keepEligible(db, el, drivers, run), 1500);
    assert.strictEqual(r, false, '🔴 MV-STALL-PRE: a hanging driver_build read before the claim ⇒ no automatic placement (bounded)');
    assert.deepStrictEqual(el, []); undo();
  }
  {
    const db = await world('5');   // malformed ⇒ alert; the alert WRITE hangs ⇒ still bounded by the claim deadline
    const undo = hangAt(db, (p) => p === ALERT);
    const t0 = Date.now();
    assert.strictEqual(await within(BG.refusedAfterClaim(db, 'dA', Date.now() + 100), 1500), true, '🔴 MV-STALL-ALERT: a hanging alert write never holds the claim past its deadline');
    assert.ok(Date.now() - t0 < 600); undo();
  }
  {
    const db = await world(5); const undo = hangAt(db, (p) => p.startsWith('driver_build/'));
    const t0 = Date.now();
    assert.strictEqual(await within(BG.refusedAfterClaim(db, 'dA', Date.now() + 100), 1500), true, '🔴 MV-STALL-REPORT: a hanging report read after the claim ⇒ refused within the claim deadline');
    assert.ok(Date.now() - t0 < 600); undo();
  }
  {
    // slot B r2 (emulator MV-HANG): a stalled floor read must not eat the alert's time — the keyed alert is COMMITTED by the time the
    // gate refuses, with a real write latency (the fake commits instantly; a hosted write does not), all within the claim deadline
    const db = await world(5); const undo = hangAt(db, (p) => p === 'config/driver_min_version');
    const orig = db.ref; db.ref = (p) => { const r = orig(p); if (p !== ALERT) return r; return { ...r, once: (...x) => r.once(...x), transaction: (...x) => new Promise((ok) => setTimeout(ok, 50)).then(() => r.transaction(...x)) }; };
    const t0 = Date.now();
    const r = await within(BG.refusedAfterClaim(db, 'dA', Date.now() + 1000), 2500); const took = Date.now() - t0;
    db.ref = orig; undo();
    const committed = ((await db.ref(ALERT).once()).val() || {}).reason;
    assert.strictEqual(r, true, 'premise: refused');
    assert.ok(took < 1100, `within the claim deadline (took ${took} ms)`);
    assert.strictEqual(committed, 'unavailable', '🔴 MV-STALL-ROOM: the stalled floor read leaves room for the keyed alert — committed by the time the gate refuses');
  }
  ok('MV-STALL: every gate read (and the alert write) is bounded — a stall after the claim ⇒ refused within the claim deadline + the keyed alert; before the claim ⇒ no placement');

  // ── MV-RUN (advisor 12-14 (b)): a sweep RUN shares one gate scope — the FIRST stall marks the floor «unknown» for the rest of the
  //    run (fail-closed: no automatic placement, ONE alert, no more waiting); the next run reads it fresh ──
  {
    const db = await world(5); const undo = hangAt(db, (p) => p === 'config/driver_min_version');
    const run = BG.runScope({ ms: 150 }); const t0 = Date.now(); const txns0 = db.txns;
    for (let i = 0; i < 6; i++) { const el = cands(); assert.strictEqual(await within(BG.keepEligible(db, el, drivers, run), 1500), false, `🔴 MV-RUN: order ${i} ⇒ no placement`); }
    assert.strictEqual(await within(BG.refusedAfterClaim(db, 'dA', Date.now() + 3000, run), 1500), true, '🔴 MV-RUN: the post-claim check in the same run ⇒ refused at once');
    const took = Date.now() - t0;
    assert.ok(took < 400, `🔴 MV-RUN: 6 orders + a post-claim check cost ONE stall (≈150 ms), not 7 (took ${took} ms)`);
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
