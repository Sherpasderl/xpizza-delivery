// run: `node driver-complete-lostack.test.js` (no framework, repo idiom). PURE V-6 lost-acknowledgement predicate
// (#432-2): a delivered commit that landed but whose client ACK was lost must be an idempotent success on retry —
// never an error (the server deletes the task legs on the delivered edge) and never a denied rewrite of the
// write-once attribution. The SDK completeTask wiring (the reads + the PERMISSION_DENIED re-check) is exercised by
// the emulator at the slot; these cover the pure decision + the task-id→order-id recovery.
import assert from 'node:assert/strict';
import { isDeliveredByMe, orderIdFromTaskId, deliveryStillActionable } from './driver-complete.js';

let passed = 0;
function t(name, fn) { fn(); passed++; }

// ---- isDeliveredByMe: the idempotent-success predicate (V6-D-ACK-BEFORE / V6-D-ACK-AFTER) ----
t('delivered/completed AND attributed to me ⇒ already delivered by me (idempotent success)', () => {
  assert.equal(isDeliveredByMe({ status: 'delivered', delivered_by_driver_uid: 'D1' }, 'D1'), true);
  assert.equal(isDeliveredByMe({ status: 'completed', delivered_by_driver_uid: 'D1' }, 'D1'), true);
});
t('V6-D-FOREIGN: delivered by ANOTHER driver ⇒ not me (the retry keeps today\'s error)', () => {
  assert.equal(isDeliveredByMe({ status: 'delivered', delivered_by_driver_uid: 'D2' }, 'D1'), false);
});
t('a non-terminal / cancelled status ⇒ not me (a normal completion still proceeds)', () => {
  assert.equal(isDeliveredByMe({ status: 'out_for_delivery', delivered_by_driver_uid: 'D1' }, 'D1'), false);
  assert.equal(isDeliveredByMe({ status: 'cancelled', delivered_by_driver_uid: 'D1' }, 'D1'), false);
});
t('missing order / missing attribution / missing driver ⇒ not me (fail-safe: never a false success)', () => {
  assert.equal(isDeliveredByMe(null, 'D1'), false);
  assert.equal(isDeliveredByMe(undefined, 'D1'), false);
  assert.equal(isDeliveredByMe({ status: 'delivered' }, 'D1'), false);                               // no delivered_by_driver_uid
  assert.equal(isDeliveredByMe({ status: 'delivered', delivered_by_driver_uid: 'D1' }, ''), false);  // no driverId
  assert.equal(isDeliveredByMe({ status: 'delivered', delivered_by_driver_uid: null }, 'D1'), false);
});

// ---- orderIdFromTaskId: order-id recovery once the server deleted the task (V6-D-ACK-AFTER) ----
t('orderIdFromTaskId: strips the trailing _delivery / _pickup leg suffix', () => {
  assert.equal(orderIdFromTaskId('ORD123_delivery'), 'ORD123');
  assert.equal(orderIdFromTaskId('ORD123_pickup'), 'ORD123');
  assert.equal(orderIdFromTaskId('abc_def_delivery'), 'abc_def');   // the oid itself may contain underscores
});
t('orderIdFromTaskId: an unrecognized shape ⇒ null', () => {
  assert.equal(orderIdFromTaskId('ORD123'), null);
  assert.equal(orderIdFromTaskId(''), null);
  assert.equal(orderIdFromTaskId(null), null);
  assert.equal(orderIdFromTaskId(undefined), null);
});

// ---- deliveryStillActionable: the post-PIN-gate completion revalidation (Codex #446 P1-2) ----
t('deliveryStillActionable: an owned, actionable task whose pointer names it OR is null (steady-state fallback) ⇒ true', () => {
  assert.equal(deliveryStillActionable({ assigned_driver_id: 'D1', status: 'accepted' }, 'D1', 'T1', 'T1'), true);
  assert.equal(deliveryStillActionable({ assigned_driver_id: 'D1', status: 'in_progress' }, 'D1', 'T1', 'T1'), true);
  // #491 P2: a null/absent pointer is the steady-state "this active delivery is selected" and MUST pass — it matches
  // the pre-existing render/swipe fallback drv2PointerStillBound (`!ptr || ptr === taskId`); rejecting it regressed the
  // PIN-OFF completion that works today (rule 27). A pointer CLEARED during the PIN wait is rejected at the handler
  // (the gate's before/after snapshot), not here.
  assert.equal(deliveryStillActionable({ assigned_driver_id: 'D1', status: 'accepted' }, 'D1', null, 'T1'), true);
  assert.equal(deliveryStillActionable({ assigned_driver_id: 'D1', status: 'in_progress' }, 'D1', undefined, 'T1'), true);
});
t('deliveryStillActionable: cancelled/completed/reassigned/deleted task, or a pointer naming a DIFFERENT stop ⇒ false', () => {
  assert.equal(deliveryStillActionable({ assigned_driver_id: 'D1', status: 'cancelled' }, 'D1', 'T1', 'T1'), false);   // not actionable
  assert.equal(deliveryStillActionable({ assigned_driver_id: 'D1', status: 'completed' }, 'D1', 'T1', 'T1'), false);
  assert.equal(deliveryStillActionable({ assigned_driver_id: 'D2', status: 'accepted' }, 'D1', 'T1', 'T1'), false);   // reassigned to another driver
  assert.equal(deliveryStillActionable(undefined, 'D1', 'T1', 'T1'), false);                                          // deleted task
  assert.equal(deliveryStillActionable(null, 'D1', 'T1', 'T1'), false);
  assert.equal(deliveryStillActionable({ assigned_driver_id: 'D1', status: 'accepted' }, 'D1', 'T2', 'T1'), false);   // pointer MOVED to a different stop
  assert.equal(deliveryStillActionable({ assigned_driver_id: 'D1', status: 'accepted' }, '', 'T1', 'T1'), false);     // no driver id
});

console.log(`✓ driver-complete lost-ack: ${passed} tests passed`);
