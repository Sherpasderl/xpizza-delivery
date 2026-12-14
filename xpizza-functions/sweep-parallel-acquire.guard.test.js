'use strict';
// GCP-COST §S2b / Codex #827 P1-2 — the sweepPendingOrders bounded-read cutover must ACQUIRE ORDERS IN PARALLEL with the
// config/tasks batch, NOT serialized after it. asm18 read /orders inside the same Promise.all as config + tasks, so the
// tick finished at max(reads); the cutover must preserve that so OFF/fallback stays inside the 60 s sequencing budget
// (rule 27): with modeled 25 s tasks + 40 s orders reads, parallel finishes at 40 s, serial at 65 s — over budget,
// skipping otherwise-eligible same-hub assignments. This is a STRUCTURAL proof over the live index.js source (the repo's
// idiom for an index.js invariant): the orders acquisition is a Promise.all ARGUMENT in the batch, and there is NO
// serialized `const orders = await … readFeedOrders(…)` statement after the batch. Run: node sweep-parallel-acquire.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

let n = 0; const ok = (m) => { n++; console.log(`  ✓ ${n} ${m}`); };
const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');

// the sweepPendingOrders body (from its export to the next top-level export)
const a = src.indexOf('exports.sweepPendingOrders = onSchedule(');
assert.ok(a > 0, 'premise: sweepPendingOrders is present');
const b = src.indexOf('\nexports.', a + 10);
assert.ok(b > a, 'premise: the next export bounds the body');
const body = src.slice(a, b);

// the config/tasks acquisition batch: `const [ … ] = await Promise.all([ … ]);`
const dStart = body.indexOf('const [sweepEnabledSnap');
assert.ok(dStart >= 0, 'premise: the config/tasks acquisition batch is present');
const paOpen = body.indexOf('await Promise.all([', dStart);
assert.ok(paOpen > dStart, 'premise: the batch uses Promise.all');
const paClose = body.indexOf(']);', paOpen);
assert.ok(paClose > paOpen, 'premise: the Promise.all array closes');
const destructure = body.slice(dStart, body.indexOf(']', dStart) + 1);   // `const [ … ]`
const promiseAllArray = body.slice(paOpen, paClose);                      // the `[ … ` inside Promise.all

// P1-2 (a): orders is acquired INSIDE the Promise.all array (parallel), via readFeedOrders, and destructured from the batch.
{
  assert.match(promiseAllArray, /require\('\.\/sweep-acquire'\)\.readFeedOrders\(db, 'p1a',/,
    'the bounded orders acquisition (readFeedOrders) is a Promise.all ARGUMENT — acquired in parallel with config/tasks');
  assert.match(destructure, /\bordersFeed\b/,
    'the batch destructures the acquisition result (ordersFeed), so the read starts with the batch, not after it');
  assert.match(body, /const orders = ordersFeed;/,
    'orders is bound synchronously from the batch result (ordersFeed) — no second await');
  ok('SWEEP-PARALLEL-ACQUIRE (a) [#827 P1-2]: readFeedOrders runs inside the config/tasks Promise.all — the reads start together');
}

// P1-2 (b): there is NO serialized acquisition — no `const orders = await … readFeedOrders(…)` after the batch.
{
  assert.doesNotMatch(body, /=\s*await\s+require\('\.\/sweep-acquire'\)\.readFeedOrders/,
    'readFeedOrders must NOT be awaited as a separate statement after the batch (that serializes it after config/tasks — the asm18→cutover regression)');
  // exactly one readFeedOrders('p1a') call in the body, and it is the in-batch (non-awaited) one.
  const calls = body.match(/readFeedOrders\(db, 'p1a',/g) || [];
  assert.strictEqual(calls.length, 1, 'exactly one bounded acquisition in the sweep body');
  ok('SWEEP-PARALLEL-ACQUIRE (b) [#827 P1-2]: the acquisition is never serialized after the batch (OFF/fallback stays within the 60 s budget)');
}

console.log(`\nsweep-parallel-acquire: ${n} cells passed.`);
