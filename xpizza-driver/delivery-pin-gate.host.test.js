// run: `node delivery-pin-gate.host.test.js` (no framework, repo idiom). EXECUTES the REAL carved V-6 money gate —
// the slice of attachActiveCardHandlers' «¡Entregado!» handler from the delivery-PIN snapshot through the
// completeTask call — lifted verbatim from the shipped index.html and run via `new Function` with injected deps and
// the REAL deliveryStillActionable. No source-grep. It proves Codex #491 P2: with PIN OFF (the gate returns true,
// no sheet) and the SAME owned, actionable delivery still selected, completion runs EXACTLY as today — including the
// pre-existing NULL-pointer fallback (current_task_id null/absent). It keeps rejecting a session change, a
// reassignment, a cancellation, a pointer MOVED to another stop, and a pointer CLEARED during the PIN wait.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { deliveryStillActionable } from './driver-complete.js';   // the REAL pure revalidation the gate calls

const SCRIPT = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'index.html'), 'utf8')
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1];

// Lift the REAL gate slice verbatim: from the pre-gate snapshot to the money write (inclusive). If the shipped gate
// changes, this test re-lifts the new code — it can never drift from what ships.
const GATE_START = 'const beforeGateAuthGen = authGen;';
const GATE_END = 'const p = XPD.completeTask(actingUid, o.deliveryTask.id);';
const s = SCRIPT.indexOf(GATE_START);
const e = SCRIPT.indexOf(GATE_END);
assert.ok(s !== -1 && e !== -1 && e > s, 'could not locate the V-6 money gate slice in index.html');
const GATE_SLICE = SCRIPT.slice(s, e + GATE_END.length);
// Sanity: the slice IS the carved gate (its #491 clauses are present) and stops AT the money write, not past it.
assert.ok(/drv2DeliveryPinOk\(o\)/.test(GATE_SLICE), 'slice missing the PIN gate call');
assert.ok(/pointerClearedDuringWait/.test(GATE_SLICE), 'slice missing the #491 cleared-during-wait clause');
assert.ok(/deliveryStillActionable\(/.test(GATE_SLICE), 'slice missing the revalidation call');

const TASK_ID = 'ORD9_delivery';
const OWNED_ACTIVE = { assigned_driver_id: 'D1', status: 'in_progress', type: 'delivery', order_id: 'ORD9' };

// Run the real gate slice with injected deps. `pinOk` is what drv2DeliveryPinOk resolves to (PIN OFF ⇒ true with no
// sheet). `pointers` = [before, after] returned by the two drv2RawPointer() calls (models a change DURING the wait).
// `uidNow` differing from `actingUid` models a session whose uid changed. Returns 'completed' iff execution reached
// XPD.completeTask, else 'reset'. authGen is a fixed binding here (the authGen-change clause is a structural twin of
// the uid clause, which IS exercised below; #491 P2 is about the pointer, not authGen).
async function runGate({ task, pointers, pinOk = true, actingUid = 'D1', uidNow = 'D1' }) {
  let calls = 0;
  const rawSeq = pointers.slice();
  const deps = {
    authGen: 0,
    currentUser: { uid: uidNow },
    allTasks: { [TASK_ID]: task },
    o: { deliveryTask: { id: TASK_ID }, orderId: 'ORD9', order: {} },
    drv2RawPointer: () => (rawSeq.length > 1 ? rawSeq.shift() : rawSeq[0]),
    drv2DeliveryPinOk: async () => pinOk,
    renderActiveAndQueue: () => { /* slider reset — no completion */ },
    deliveryStillActionable,
    XPD: { completeTask: () => { calls += 1; return Promise.resolve(); } },
  };
  // `actingUid` is defined just ABOVE the slice in the shipped handler; inject it as a leading const.
  const body = `const actingUid = ${JSON.stringify(actingUid)};\n${GATE_SLICE}\nreturn;`;
  const fn = new Function('authGen', 'currentUser', 'allTasks', 'o', 'drv2RawPointer', 'drv2DeliveryPinOk',
    'renderActiveAndQueue', 'deliveryStillActionable', 'XPD', `return (async () => { ${body} })();`);
  await fn(deps.authGen, deps.currentUser, deps.allTasks, deps.o, deps.drv2RawPointer, deps.drv2DeliveryPinOk,
    deps.renderActiveAndQueue, deps.deliveryStillActionable, deps.XPD);
  return calls > 0 ? 'completed' : 'reset';
}

let passed = 0;
const check = async (expect, opts, msg) => { assert.equal(await runGate(opts), expect, msg); passed += 1; };

await check('completed', { task: OWNED_ACTIVE, pointers: [null, null], pinOk: true },
  'Codex #491 P2: PIN-OFF + null pointer + same owned actionable delivery MUST complete (rule 27 — exactly as today)');
await check('completed', { task: OWNED_ACTIVE, pointers: [TASK_ID, TASK_ID], pinOk: true },
  'PIN-OFF with the pointer naming this delivery MUST complete');
await check('completed', { task: OWNED_ACTIVE, pointers: [null, TASK_ID], pinOk: true },
  'a pointer that RESOLVED to this delivery during the gate still completes');
await check('reset', { task: OWNED_ACTIVE, pointers: [TASK_ID, null], pinOk: true },
  'a pointer CLEARED during the wait (was this task, now null) must NOT complete');
await check('reset', { task: OWNED_ACTIVE, pointers: [TASK_ID, 'OTHER_delivery'], pinOk: true },
  'a pointer MOVED to another stop must NOT complete');
await check('reset', { task: OWNED_ACTIVE, pointers: [null, 'OTHER_delivery'], pinOk: true },
  'a pointer moved to another stop (from null) must NOT complete');
await check('reset', { task: { ...OWNED_ACTIVE, assigned_driver_id: 'D2' }, pointers: [null, null], pinOk: true },
  'a reassigned delivery (now another driver) must NOT complete');
await check('reset', { task: { ...OWNED_ACTIVE, status: 'cancelled' }, pointers: [null, null], pinOk: true },
  'a cancelled delivery must NOT complete');
await check('reset', { task: undefined, pointers: [null, null], pinOk: true },
  'a deleted delivery (absent from allTasks) must NOT complete');
await check('reset', { task: OWNED_ACTIVE, pointers: [null, null], pinOk: false },
  'a dismissed / unverified PIN sheet (gate false) must NOT complete');
await check('reset', { task: OWNED_ACTIVE, pointers: [null, null], pinOk: true, uidNow: 'D2' },
  'a session whose uid changed must NOT complete');

console.log(`✓ delivery-pin-gate.host: ${passed} checks passed`);
