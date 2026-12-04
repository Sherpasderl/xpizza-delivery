'use strict';
// PAYOUTS S8b (Codex #628 / #629 / #630, advisor rulings): THE delivery transitions of a cash order, in ONE place, so the canonical-rules
// scenario (test:payouts-fiscal-rules — the PROOF) and the in-memory smoke cell (payouts/pagos-reads NC-ALLOC-ORDER) can never drift:
//   completeDelivery  — ASSIGN: the dispatcher writes the delivery task, assigned to the driver; COMPLETE: the driver applies the FULL real
//                       completion batch (xpizza-driver/driver-complete buildCompleteTaskUpdates — the order's status / delivered_at /
//                       delivered_by_driver_uid, the task, the driver record — never a part of it). Every delivery goes through here.
//   recreateDelivered — recreate() (the dispatcher's delete + createOrder re-creating the SAME id, caller-specific), completeDelivery,
//                       then RESTORE: the dispatcher overwrites the now-existing delivered_at with the original delivery time.
// dispatcherDb / driverDb: each a database handle AS that actor (the rules-unit-testing contexts, or the same in-memory db for both).
// The driver's own record must already exist WITH its `name` (the canonical drivers/$uid validator): Central maintains it (the
// dispatcher-maintained driver node — driver-contact.js); the caller seeds it through that writer.
const path = require('path');
const { pathToFileURL } = require('url');

let DC = null;
const driverComplete = async () => DC || (DC = await import(pathToFileURL(path.join(__dirname, '..', '..', 'xpizza-driver', 'driver-complete.js')).href));

async function completeDelivery({ dispatcherDb, driverDb, orderId, driverUid, assignedAt, completedAt }) {
  const taskId = `${orderId}_delivery`;
  const D = await driverComplete();
  await dispatcherDb.ref(`tasks/${taskId}`).set({ order_id: orderId, type: D.TASK_TYPE.DELIVERY, status: 'accepted', assigned_driver_id: driverUid, assigned_at: assignedAt });
  const task = (await dispatcherDb.ref(`tasks/${taskId}`).once('value')).val();
  await driverDb.ref().update(D.buildCompleteTaskUpdates({ driverId: driverUid, taskId, task, allTasks: {}, now: completedAt }));
}

async function recreateDelivered({ recreate, dispatcherDb, driverDb, orderId, driverUid, assignedAt, completedAt, originalDeliveredAt }) {
  await recreate();
  await completeDelivery({ dispatcherDb, driverDb, orderId, driverUid, assignedAt, completedAt });
  await dispatcherDb.ref(`orders/${orderId}/delivered_at`).set(originalDeliveredAt);
}

module.exports = { completeDelivery, recreateDelivered };
