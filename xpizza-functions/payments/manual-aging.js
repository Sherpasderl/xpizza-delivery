'use strict';
// PLAN-5f-pending-sweep r0 R2 (advisor 11-14) — the human queue's aging alert. A pending_payment order parked for a person
// (payment_status manual_reconciliation / manual_review) for 48 h or more raises ONE dispatcher alert per HN day, on the channel the
// sweep's own manual_reconciliation flag uses (paymentAlert → dispatcher_alerts, type payment_<kind>). It NEVER touches the order: an
// unknown payment outcome is decided by a person (rule 17) — the alert only keeps the queue worked instead of becoming history.
// Dedupe: manual_aging_alerted/{orderId} = the HN day it last alerted (a transaction, so concurrent sweeps alert once; server-only —
// the rules have no grant for it). Called from sweepStalePending's closed-to-automation skip (which already holds the order).
const { hnDateISO } = require('../lib/hn-date');

const AGE_MS = 48 * 3600000;
const PARKED = new Set(['manual_reconciliation', 'manual_review']);

// → true when THIS call raised the alert. Never throws (the sweep is fail-open per order).
async function noteManualAging(db, { orderId, order, now, alert }) {
  try {
    if (!order || !PARKED.has(order.payment_status)) return false;
    const created = order.created_at;
    const known = Number.isSafeInteger(created) && created > 0 && created <= now;
    if (known && now - created < AGE_MS) return false;
    const day = hnDateISO(now);
    let mine = false;
    const r = await db.ref(`manual_aging_alerted/${orderId}`).transaction((cur) => { mine = false; if (cur === day) return undefined; mine = true; return day; });
    if (!(r && r.committed && mine)) return false;
    await alert('manual_queue_aging', { orderId, payment_status: order.payment_status, age_hours: known ? Math.floor((now - created) / 3600000) : null });
    return true;
  } catch (_) { return false; }
}

module.exports = { noteManualAging, AGE_MS };
