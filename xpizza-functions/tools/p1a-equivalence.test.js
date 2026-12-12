'use strict';
// S3 equivalence CORE (PLAN-gcp-cost-fixes-simplify r2 §S3, P1a only). Run: node tools/p1a-equivalence.test.js
//
// compareP1aSelection is the one-time parity PROOF's engine: given the data the owner `.py` launcher read
// read-only from prod — the full /orders map, the captured status-range snapshots, /tasks, a shared `now` and
// opts — it runs the REAL PRODUCTION code on both sides (acquireFeed for the bounded view, sweepDecision for the
// selection) and asserts the P1a selection is IDENTICAL AND in the same order under a full read vs the bounded
// feed. It NEVER reimplements the feed or the predicate (a mutant on either moves this proof too), and an
// incomplete / fallback (degraded) acquire FAILS the proof — it must never compare full-vs-full (#807-4, #746-8).
//
// The replay facade serves the launcher's CAPTURED bytes, so acquireFeed's own composition (ranges → rtdbKeyOrder
// view → G3 fallback) runs verbatim over real prod range results. Every expected selection here is written
// LITERALLY (never computed from the terminal set), so a mutant on HEAL_TERMINAL_STATUSES cannot move both sides.
const assert = require('assert');
const { compareP1aSelection, redact, selfTest, selfTestProof } = require('./p1a-equivalence');

let n = 0;
const ok = (m) => { n++; console.log(`  ✓ ${n} ${m}`); };

// sorted(HEAL_TERMINAL_STATUSES) = ['cancelled','completed','delivered'] ⇒ feedRanges = Q0..Q3:
//   Q0 status < 'cancelled'            → 'assigned' (a<c)
//   Q1 'cancelled' < status < 'completed'
//   Q2 'completed' < status < 'delivered'
//   Q3 status > 'delivered'            → 'new','preparing','ready' (all > 'delivered')
const NOW = 10_000_000;
const OLD = NOW - 200_000;   // older than grace(30s)+interval(60s)=90s ⇒ not too_young

// A selectable order: auto-assignable status, not parked, both tasks unassigned/not-cancelled/no-deadline,
// retry below max, old enough. tasks are keyed `${order_id}_pickup` / `_delivery`.
function selectableTasks(oid) {
  return {
    [`${oid}_pickup`]: { status: 'pending' },
    [`${oid}_delivery`]: { status: 'pending', retry_count: 0 },
  };
}

(async () => {
  // P1A-EQ-IDENTICAL — a realistic mix (terminal, non-terminal non-auto-assignable, selectable, parked). The
  // bounded feed excludes the terminal orders; the P1a selection is identical and same-order on both sides.
  {
    const orders = {
      o_new:    { order_id: 'o_new', status: 'new', created_at: OLD },                       // Q3, SELECTABLE
      o_ready:  { order_id: 'o_ready', status: 'ready', created_at: OLD, dispatch_parked: true }, // Q3, parked ⇒ not selected
      o_assign: { order_id: 'o_assign', status: 'assigned', created_at: OLD },               // Q0, not auto-assignable
      o_done:   { order_id: 'o_done', status: 'delivered', created_at: OLD },                // terminal, not in feed
      o_cancel: { order_id: 'o_cancel', status: 'cancelled', created_at: OLD },              // terminal, not in feed
    };
    const tasks = Object.assign({}, selectableTasks('o_new'), selectableTasks('o_ready'), selectableTasks('o_assign'));
    // captured range snapshots, written literally per range (how the prod index would partition the non-terminal set):
    const rangeSnaps = [
      { o_assign: orders.o_assign },                       // Q0
      {},                                                   // Q1
      {},                                                   // Q2
      { o_new: orders.o_new, o_ready: orders.o_ready },    // Q3
    ];
    const r = await compareP1aSelection({ orders, rangeSnaps, tasks, now: NOW, opts: {} });
    assert.strictEqual(r.ok, true, 'selections identical ⇒ proof passes');
    assert.strictEqual(r.degraded, false, 'a clean bounded acquire, no fallback');
    assert.deepStrictEqual(r.selectionFull, ['o_new'], 'only the selectable order is chosen (full)');
    assert.deepStrictEqual(r.selectionBounded, ['o_new'], 'same selection from the bounded feed');
    assert.strictEqual(r.hashFull, r.hashBounded, 'the ordered-ids hash matches');
    assert.strictEqual(r.counts.fullOrders, 5);
    assert.strictEqual(r.counts.feedOrders, 3, 'feed = 3 non-terminal (o_new, o_ready, o_assign)');
    ok('P1A-EQ-IDENTICAL: full vs bounded P1a selection identical over a realistic mix');
  }

  // P1A-EQ-ORDER — the selection is compared as an ORDERED list in baseline rtdbKeyOrder (the full read's visiting
  // order), not a sorted-id hash. z9 is acquired in a range before a1, but both sides enumerate rtdbKeyOrder [a1,z9].
  {
    const orders = {
      z9: { order_id: 'z9', status: 'new', created_at: OLD },
      a1: { order_id: 'a1', status: 'new', created_at: OLD },
    };
    const tasks = Object.assign({}, selectableTasks('z9'), selectableTasks('a1'));
    const rangeSnaps = [ {}, {}, {}, { z9: orders.z9, a1: orders.a1 } ];   // both in Q3, range order [z9,a1]
    const r = await compareP1aSelection({ orders, rangeSnaps, tasks, now: NOW, opts: {} });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.selectionFull, ['a1', 'z9'], 'enumerated in baseline rtdbKeyOrder');
    assert.deepStrictEqual(r.selectionBounded, ['a1', 'z9'], 'bounded matches the baseline order, not range order [z9,a1]');
    ok('P1A-EQ-ORDER: the proof compares an ordered list in baseline rtdbKeyOrder (#807-4)');
  }

  // P1A-EQ-DEGRADED-FAILS — a captured range GET that FAILED ⇒ acquireFeed takes its G3 full-read fallback
  // (degraded). The proof must FAIL (never compare the fallback's full read against the full read — that is
  // full-vs-full and proves nothing). ok=false, reason bounded_degraded.
  {
    const orders = { o_new: { order_id: 'o_new', status: 'new', created_at: OLD } };
    const tasks = selectableTasks('o_new');
    const rangeSnaps = [ {}, { __error: true }, {}, { o_new: orders.o_new } ];   // Q1 GET failed
    const r = await compareP1aSelection({ orders, rangeSnaps, tasks, now: NOW, opts: {} });
    assert.strictEqual(r.ok, false, 'a degraded acquire fails the proof');
    assert.strictEqual(r.degraded, true, 'acquireFeed fell back to its G3 full read');
    assert.strictEqual(r.reason, 'bounded_degraded', 'the fixed failure reason');
    ok('P1A-EQ-DEGRADED-FAILS: a fallback (degraded) acquire fails the proof, never compares full-vs-full');
  }

  // P1A-EQ-MISMATCH-DETECTED — the comparator is NOT vacuous: if the bounded feed were to MISS a selectable
  // non-terminal order (a hypothetical bounding bug — here the Q3 snapshot omits it), the proof catches it.
  {
    const orders = { o_new: { order_id: 'o_new', status: 'new', created_at: OLD } };
    const tasks = selectableTasks('o_new');
    const rangeSnaps = [ {}, {}, {}, {} ];   // all ranges empty ⇒ bounded feed misses o_new (but ranges "succeeded")
    const r = await compareP1aSelection({ orders, rangeSnaps, tasks, now: NOW, opts: {} });
    assert.strictEqual(r.ok, false, 'a genuine selection divergence is caught');
    assert.strictEqual(r.degraded, false, 'no fallback — the ranges returned (wrongly) empty');
    assert.strictEqual(r.reason, 'selection_mismatch');
    assert.deepStrictEqual(r.selectionFull, ['o_new'], 'full read still selects it');
    assert.deepStrictEqual(r.selectionBounded, [], 'the (buggy) bounded feed missed it');
    ok('P1A-EQ-MISMATCH-DETECTED: a real full-vs-bounded selection divergence fails the proof');
  }

  // P1A-EQ-REDACT — the printed report carries ONLY counts, bytes and the two hashes; NEVER a value or an order id
  // (the owner compares the hashes). redact() must strip the selection id arrays.
  {
    const orders = { o_new: { order_id: 'o_new', status: 'new', created_at: OLD } };
    const r = await compareP1aSelection({ orders, rangeSnaps: [ {}, {}, {}, { o_new: orders.o_new } ], tasks: selectableTasks('o_new'), now: NOW, opts: {} });
    const red = redact(r);
    assert.ok(!('selectionFull' in red) && !('selectionBounded' in red), 'no order ids in the printed report');
    for (const k of ['ok', 'reason', 'degraded', 'counts', 'bytes', 'hashFull', 'hashBounded']) assert.ok(k in red, `report carries ${k}`);
    // bytes is the full-vs-bounded read-size measure (the real savings figure over prod-scale data, where the feed
    // excludes the many terminal orders; on this 1-order fixture the per-range overhead dominates, so no inequality
    // is asserted here — only the shape).
    for (const k of ['full', 'bounded', 'ranges', 'fallbackFull']) assert.strictEqual(typeof red.bytes[k], 'number', `bytes.${k} is a number`);
    ok('P1A-EQ-REDACT: the report is counts + bytes + hashes only, never a value or id');
  }

  // P1A-EQ-SELFTEST — the self-test PROVES the tool refuses every write (zero writes reach the raw db) and that the
  // proof logic is sound on an in-memory fixture. Also exercised through the CLI (exit 0, redacted stdout, no ids).
  {
    const rf = selfTest();
    assert.strictEqual(rf.writeRefusalOk, true, 'every write/escape is refused by the facade');
    assert.strictEqual(rf.writes, 0, 'zero writes reached the raw db');
    assert.ok(rf.attempts.some((a) => a.m === 'set') && rf.attempts.every((a) => a.refused), 'set/update/remove/push/transaction/… all refused');
    const proof = await selfTestProof();
    assert.strictEqual(proof.ok, true, 'the proof returns ok on the identical in-memory fixture');

    const { spawnSync } = require('child_process');
    const path = require('path');
    const cli = path.join(__dirname, 'p1a-equivalence.js');
    const st = spawnSync(process.execPath, [cli, '--self-test'], { encoding: 'utf8' });
    assert.strictEqual(st.status, 0, '--self-test exits 0 when the tool refuses writes and the proof is sound');
    const stJson = JSON.parse(st.stdout);
    assert.strictEqual(stJson.writeRefusalOk, true);
    assert.ok(!/selectionFull|selectionBounded|order_id/.test(st.stdout), 'self-test output leaks no ids');
    ok('P1A-EQ-SELFTEST: proves write-refusal (zero writes) + sound proof; CLI exits 0 with redacted output');
  }

  // P1A-EQ-CLI-GUARD — a bad/absent mode exits 2 (usage); --live with the project resolved to ANYTHING other than
  // xpizza-delivery is REFUSED before any admin SDK is touched (hard pin), exit 2, no value echoed.
  {
    const { spawnSync } = require('child_process');
    const path = require('path');
    const cli = path.join(__dirname, 'p1a-equivalence.js');
    const noArg = spawnSync(process.execPath, [cli], { encoding: 'utf8' });
    assert.strictEqual(noArg.status, 2, 'no mode ⇒ usage, exit 2');
    const wrong = spawnSync(process.execPath, [cli, '--live'], { encoding: 'utf8', env: Object.assign({}, process.env, { GOOGLE_CLOUD_PROJECT: 'some-other-project' }) });
    assert.strictEqual(wrong.status, 2, '--live refuses a non-xpizza project before touching the admin SDK');
    assert.strictEqual(JSON.parse(wrong.stderr).reason, 'wrong_project');
    assert.ok(!/some-other-project/.test(wrong.stderr), 'the rejected project value is never echoed back');
    ok('P1A-EQ-CLI-GUARD: usage exit 2; --live hard-pins to xpizza-delivery, refuses else without echo');
  }

  console.log(`\np1a-equivalence: ${n} cells passed.`);
})().catch((e) => { console.error(e); process.exit(1); });
