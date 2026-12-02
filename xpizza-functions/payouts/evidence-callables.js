'use strict';
// PAYOUTS S3 (r4/r5 §5.1a, r6 §D; NOTE-payouts-s3-build, advisor 11-28; Codex #488) — the evidence callables (dependencies injected; the
// Cloud Functions wrappers only pass the real ones):
//   recordCashHandoff({ driver_uid, order_ids, received_cents, handoff_id })   Central (the existing dispatcher gate) records that it
//     RECEIVED a driver's cash for the ticked orders (PAY-MK-8: partial handoffs). Each order's ROUTING (driver, partition, total) is the
//     FROZEN `cash_due` (ledger/evidence.freezeDue — shared with the deriver): a live edit of delivered_at / the driver after the freeze is
//     refused `routing_changed`, so an order can never reach a second partition (#488 #2). ONE transaction per partition carries the
//     claims AND the record, so an order is handed off at most once and no claim is ever stranded. One handoff_id across the partitions;
//     the id is FIRST bound, create-once, to the digest of the COMPLETE request (driver, orders, received, partition plan) in the
//     server-only `cash_handoffs/{handoff_id}`, BEFORE any partition claim: reusing the id for anything else is refused
//     `handoff_id_reused` there, so no partition of it commits (#488 #3, #497); every partition record carries the same digest, and a
//     replay returns the PERSISTED amounts. `received_cents` fills the partitions' expected
//     totals in date order; the BIND record carries the handoff's AGGREGATE expected / received and the per-partition plan — the source
//     of truth for its money (#488 #10, #498). The partitions cannot commit atomically together (RTDB): one that fails leaves the bind
//     record PARTIAL + ONE alert (committed expected vs received) for a person; a crash is found by the deriver's sweep; a complete one
//     gets the ONE shortage alert from the bind record (evidence.settleHandoff — the deriver repairs a lost write, #488 #4).
//   myPendingCardConfirms()   the CALLER's own card-at-door orders delivered in the last 48 h with no confirm — order id, display
//     number and total only — so a crash after «Entregado» or a reinstall never loses the confirmation step (r6 §D).
//   correctCardConfirm({ order_id, auth_code, amount_cents })   Central's AUDITED correction of a card-at-door confirm (#488 #5): only for
//     a delivered Sherpa-app card-at-door order that HAS the driver's confirm, only to the order's snapshot total (an amount the order does
//     not carry is a real money difference — it stays held for a person), create-once in `card_door_corrections/{order_id}` = { auth_code,
//     amount_cents, by, at, replaces: { auth_code, amount_cents } }. The driver's evidence stays write-once and untouched.
const crypto = require('crypto');
const EV = require('../ledger/evidence');
const PJ = require('../ledger/projector');
const { pagedScan } = require('../ledger/paged-scan');

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const HANDOFF_RE = /^ho_[A-Za-z0-9_-]{8,40}$/;
const AUTH_RE = /^\d{4,8}$/;
const MAX_ORDERS = 100;
const PENDING_MS = 48 * 3600000;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const TS = { '.sv': 'timestamp' };
// the canonical COMPLETE request: driver, sorted orders, received, and the partition plan [[date, sorted orders]] (frozen routing)
const digestOf = (driverUid, orderIds, received, partitions) => crypto.createHash('sha256').update(JSON.stringify([driverUid, [...orderIds].sort(), received,
  partitions.map((x) => [x.p, [...x.orders].sort()])])).digest('hex').slice(0, 32);

// received allocated to the partitions' expected totals in DATE order (the aggregate lives on the bind record) ⇒ [{ p, orders, expected, received }]
function allocate(parts, receivedCents) {
  const dates = [...parts.keys()].sort(); let left = receivedCents;
  return dates.map((p) => { const e = parts.get(p).expected; const got = Math.min(left, e); left -= got; return { p, ...parts.get(p), received: got }; });
}

function makeEvidenceCallables({ getDatabase, getAuth, HttpsError, assertDispatcherCaller, clock = Date.now }) {
  const bad = (m) => new HttpsError('invalid-argument', m);
  const pre = (m) => new HttpsError('failed-precondition', m);

  async function recordCashHandoff(request) {
    const db = getDatabase(); const uid = request.auth && request.auth.uid;
    await assertDispatcherCaller(uid, request.auth && request.auth.token, { db, auth: getAuth(), HttpsError });
    const d = isObj(request.data) ? request.data : {};
    if (Object.keys(d).some((k) => !['driver_uid', 'order_ids', 'received_cents', 'handoff_id'].includes(k))) throw bad('bad_request');
    if (typeof d.driver_uid !== 'string' || !ID_RE.test(d.driver_uid)) throw bad('bad_driver');
    if (!Array.isArray(d.order_ids) || !d.order_ids.length || d.order_ids.length > MAX_ORDERS || !d.order_ids.every((x) => typeof x === 'string' && ID_RE.test(x)) || new Set(d.order_ids).size !== d.order_ids.length) throw bad('bad_orders');
    if (!Number.isSafeInteger(d.received_cents) || d.received_cents < 0) throw bad('bad_amount');
    if (typeof d.handoff_id !== 'string' || !HANDOFF_RE.test(d.handoff_id)) throw bad('bad_handoff_id');
    // every order, read in parallel (2 reads each): a delivered Sherpa-app CASH order (frozen method) whose FROZEN routing names this driver
    const ids = [...d.order_ids].sort();
    const routed = await Promise.all(ids.map(async (oid) => {
      const { order, alloc } = await EV.readOrderAlloc(db, oid);
      const mo = EV.methodOf(order, alloc);
      if (!EV.sherpaCollected(order, alloc) || mo.method !== 'cash') return { oid, refusal: mo.changed ? 'method_changed' : 'not_a_driver_cash_order' };
      const fz = await EV.freezeDue(db, oid, order, alloc);
      if (!fz) return { oid, refusal: 'not_a_driver_cash_order' };
      if (fz.changed) return { oid, refusal: 'routing_changed' };
      if (fz.due.driver_uid !== d.driver_uid) return { oid, refusal: 'not_a_driver_cash_order' };
      return { oid, due: fz.due };
    }));
    const refusal = routed.find((r) => r.refusal); if (refusal) throw pre(refusal.refusal);
    const parts = new Map();
    for (const { oid, due } of routed) { if (!parts.has(due.partition)) parts.set(due.partition, { orders: [], expected: 0 }); parts.get(due.partition).orders.push(oid); parts.get(due.partition).expected += due.total_cents; }
    const plan = allocate(parts, d.received_cents);
    const expected = plan.reduce((s, x) => s + x.expected, 0);
    if (d.received_cents > expected) throw pre('received_exceeds_expected');
    const digest = digestOf(d.driver_uid, ids, d.received_cents, plan);
    // FIRST, before ANY partition claim (Codex #497): bind handoff_id ⇒ this complete request, create-once. The bind record carries the
    // whole money of the handoff (received, expected, the per-partition plan) and is its source of truth (#498). A reuse for anything else
    // is refused HERE, so no partition of a conflicting request can ever commit; the identical request passes (a replay, or a resubmit
    // after a crash between partitions, which then completes the remaining partitions).
    const bindRec = { driver_uid: d.driver_uid, request_digest: digest, expected_cents: expected, received_cents: d.received_cents, partitions: plan.length,
      plan: Object.fromEntries(plan.map((x) => [x.p, { orders: Object.fromEntries(x.orders.map((o) => [o, true])), expected_cents: x.expected, received_cents: x.received }])),
      received_by: uid, at: TS };
    let bound = null;
    await db.ref(`${EV.HANDOFFS}/${d.handoff_id}`).transaction((cur) => {
      if (cur === null) { bound = 'new'; return bindRec; }
      bound = isObj(cur) && cur.request_digest === digest && cur.driver_uid === d.driver_uid ? 'same' : 'reused'; return undefined;
    });
    if (bound === 'reused') throw pre('handoff_id_reused');
    const bind = () => db.ref(`${EV.HANDOFFS}/${d.handoff_id}`).once('value').then((s) => s.val());
    // ONE transaction per partition: its claims + its record, or nothing. RTDB cannot make the partitions atomic together: a partition
    // that fails (another handoff claimed one of its orders in between) leaves the earlier ones committed, so the bind record is marked
    // PARTIAL and ONE alert asks a person (evidence.settleHandoff, #498); a crash is found by the deriver's sweep the same way.
    for (const x of plan) {
      let outcome = null;
      const rec0 = { order_ids: Object.fromEntries(x.orders.map((o) => [o, true])), expected_cents: x.expected, received_cents: x.received, request_digest: digest, received_by: uid, at: TS };
      await db.ref(`${EV.CASH_NODE}/${d.driver_uid}/${x.p}`).transaction((cur) => {
        const node = isObj(cur) ? cur : {}; const claimed = isObj(node.orders) ? node.orders : {}; const recs = isObj(node.handoffs) ? node.handoffs : {};
        if (recs[d.handoff_id]) { outcome = 'replay'; return undefined; }   // the binding above proved it is THIS request
        if (x.orders.some((o) => claimed[o] !== undefined)) { outcome = 'already_handed'; return cur === null ? null : undefined; }
        outcome = 'written';
        return { ...node, orders: { ...claimed, ...Object.fromEntries(x.orders.map((o) => [o, d.handoff_id])) }, handoffs: { ...recs, [d.handoff_id]: rec0 } };
      });
      if (outcome === 'already_handed') { await EV.settleHandoff(db, d.handoff_id, await bind(), clock(), { failed: true }); throw pre(outcome); }
    }
    const stored = await bind();
    await EV.settleHandoff(db, d.handoff_id, stored, clock());
    // the PERSISTED amounts, never the request's (#488 #3)
    return { ok: true, handoff_id: d.handoff_id, expected_cents: stored.expected_cents, received_cents: stored.received_cents, shortage_cents: stored.expected_cents - stored.received_cents, partitions: stored.partitions };
  }

  async function myPendingCardConfirms(request) {
    const uid = request.auth && request.auth.uid; const token = (request.auth && request.auth.token) || {};
    if (typeof uid !== 'string' || !ID_RE.test(uid) || token.customer === true) throw new HttpsError('unauthenticated', 'Sign in required');
    if (isObj(request.data) && Object.keys(request.data).length) throw bad('bad_request');
    const db = getDatabase(); const now = clock(); const out = [];
    for await (const [oid, o] of pagedScan(db, 'orders', 'delivered_at', now - PENDING_MS, now + 1)) {
      if (!isObj(o) || o.delivered_by_driver_uid !== uid || o.payment_method !== 'card_delivery' || o.status !== 'delivered') continue;
      if ((await db.ref(`card_door_confirm/${oid}`).once('value')).val() !== null) continue;
      out.push({ order_id: oid, ...(Number.isFinite(o.display_number) ? { display_number: o.display_number } : {}), total_cents: Number.isSafeInteger(o.total_cents) ? o.total_cents : null });
    }
    return { ok: true, pending: out };
  }

  async function correctCardConfirm(request) {
    const db = getDatabase(); const uid = request.auth && request.auth.uid;
    await assertDispatcherCaller(uid, request.auth && request.auth.token, { db, auth: getAuth(), HttpsError });
    const d = isObj(request.data) ? request.data : {};
    if (Object.keys(d).some((k) => !['order_id', 'auth_code', 'amount_cents'].includes(k))) throw bad('bad_request');
    if (typeof d.order_id !== 'string' || !ID_RE.test(d.order_id)) throw bad('bad_order');
    if (typeof d.auth_code !== 'string' || !AUTH_RE.test(d.auth_code)) throw bad('bad_auth_code');
    if (!Number.isSafeInteger(d.amount_cents) || d.amount_cents <= 0) throw bad('bad_amount');
    const { order, alloc } = await EV.readOrderAlloc(db, d.order_id);
    if (!EV.sherpaCollected(order, alloc) || EV.methodOf(order, alloc).method !== 'card_delivery') throw pre('not_a_card_door_order');
    const confirm = (await db.ref(`card_door_confirm/${d.order_id}`).once('value')).val();
    if (!isObj(confirm)) throw pre('no_confirm');   // a missing confirm is entered through the voucher fallback, not corrected
    if (d.amount_cents !== PJ.foodParts(alloc).total) throw pre('amount_differs_from_order');
    let outcome = null;
    const body = { auth_code: d.auth_code, amount_cents: d.amount_cents, by: uid, replaces: { auth_code: confirm.auth_code, amount_cents: confirm.amount_cents } };
    await db.ref(`${EV.CORRECTIONS}/${d.order_id}`).transaction((cur) => {
      if (cur === null) { outcome = 'written'; return { ...body, at: TS }; }
      outcome = cur.auth_code === body.auth_code && cur.amount_cents === body.amount_cents ? 'replay' : 'already_corrected'; return undefined;
    });
    if (outcome === 'already_corrected') throw pre('already_corrected');
    return { ok: true, order_id: d.order_id, outcome };
  }

  return { recordCashHandoff, myPendingCardConfirms, correctCardConfirm };
}

module.exports = { makeEvidenceCallables, allocate, digestOf, MAX_ORDERS, PENDING_MS };
