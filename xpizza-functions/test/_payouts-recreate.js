'use strict';
// PAYOUTS S8b (Codex #628 / #629, advisor ruling): THE re-create transition of a delivered cash order, in ONE place, so the canonical-rules
// proof (test:payouts-fiscal-rules R7) and the money cell (payouts/pagos-reads NC-ALLOC-ORDER) can never drift apart:
//   1. recreate()         — the dispatcher's delete + createOrder re-creating the SAME id (status 'new', no driver; caller-specific)
//   2. ASSIGN             — the dispatcher writes the delivery task, assigned to the driver
//   3. COMPLETE           — the driver applies the FULL real completion batch (xpizza-driver/driver-complete buildCompleteTaskUpdates:
//                           the order's status / delivered_at / delivered_by_driver_uid, the task, the driver record — never a part of it)
//   4. RESTORE            — the dispatcher overwrites the now-existing delivered_at with the original delivery time
// dispatcherDb / driverDb: each a database handle AS that actor (the rules-unit-testing contexts, or the same in-memory db for both).
const path = require('path');
const { pathToFileURL } = require('url');

let DC = null;
const driverComplete = async () => DC || (DC = await import(pathToFileURL(path.join(__dirname, '..', '..', 'xpizza-driver', 'driver-complete.js')).href));

async function recreateDelivered({ recreate, dispatcherDb, driverDb, orderId, driverUid, assignedAt, completedAt, originalDeliveredAt }) {
  await recreate();
  const taskId = `${orderId}_delivery`;
  const D = await driverComplete();
  await dispatcherDb.ref(`tasks/${taskId}`).set({ order_id: orderId, type: D.TASK_TYPE.DELIVERY, status: 'accepted', assigned_driver_id: driverUid, assigned_at: assignedAt });
  const task = (await dispatcherDb.ref(`tasks/${taskId}`).once('value')).val();
  await driverDb.ref().update(D.buildCompleteTaskUpdates({ driverId: driverUid, taskId, task, allTasks: {}, now: completedAt }));
  await dispatcherDb.ref(`orders/${orderId}/delivered_at`).set(originalDeliveredAt);
}

module.exports = { recreateDelivered };
