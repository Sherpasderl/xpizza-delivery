'use strict';
// PAYOUTS S3 (PLAN-payouts-golive r4 §5.1a, r5 §5.1a, r6 §D, r7 §5; NOTE-payouts-s3-build, advisor 11-28 A/B/C + partitions APPROVED)
// — the EVIDENCE DERIVER. The request path writes only OPERATIONAL evidence (the delivered batch — unchanged —, Central's cash handoff
// record, the driver's card-at-door confirm); this ONE scheduled job DERIVES the ledger ops from it, create-once with deterministic ids:
//   cash_collection    hash(cash_collection, order_id)            — a delivered Sherpa-app cash order (the driver now holds the cash)
//   cash_handoff       hash(cash_handoff, handoff_id + order_id)  — Central received that order's cash from the driver
//   card_door_receipt  hash(card_door_receipt, order_id)          — a delivered card-at-door order with a MATCHING confirm
// The op is the «sale» half the projector skips for a non-online order (it posts only the commission, cash_not_evidenced), with the SAME
// split from the SAME snapshot (projector.foodParts over rebuild.snapshotOf):
//   collection / receipt:  Dr <cash_with_driver | processor_receivable> total, Dr delivery_promo_expense promo (Sherpa-funded only)
//                          / Cr restaurant_payable food, delivery_revenue gross envío, tip_liability tip
//   handoff:               Dr cash_at_sherpa / Cr cash_with_driver, the order's total
// No fee here: the processor fee is known only from the BAC row and is booked by S4's matcher through ledger/card-fee.js.
// FROZEN inputs only (Codex #488 #1/#2) — a dispatcher may still edit an order's payment_method, delivered_at and delivered_by_driver_uid:
//   · the METHOD is the frozen snapshot's (alloc.payment_method). An order whose live method disagrees is HELD `method_changed` + ONE
//     Central alert; it never produces a second sale (the frozen method's op is the only one that can exist).
//   · the cash ROUTING (driver, HN partition of delivery, total) is frozen ONCE in `cash_due/{order_id}` (create-once, server-only), by
//     whichever runs first — this deriver or the handoff callable — through freezeDue. Every partition and op derives from it. A later
//     edit of the live fields is HELD `routing_changed` + ONE alert (a person reconciles); it can never open a second partition.
// Held, never guessed (rule 17): a card confirm whose amount ≠ the snapshot total ⇒ no receipt, `card_amount_mismatch` + one Central
// alert (Central's audited correction, card_door_corrections, resolves it); no confirm ⇒ `card_unconfirmed` (+ the «Falta confirmar
// tarjeta» alert after 24 h); no payee ⇒ `no_payee`. Anything held or not yet handed off stays in `ledger/evidence_open/{order_id}` =
// { reason, since } and is re-checked every run. A short handoff's alert is derived HERE from the stored record (#488 #4), so a lost
// alert write in the callable is always repaired.
const PJ = require('./projector');
const LA = require('./alloc-snapshot');   // allocVersionKnown: the ONE alloc-version predicate (S8b-L)
const RB = require('./rebuild');
const OPS = require('./ops');
const MAP = require('./payee-map');
const { pagedScan } = require('./paged-scan');

const WINDOW_MS = 21 * 86400000;
const CARD_ALERT_MS = 24 * 3600000;
const HN_OFFSET_MS = 6 * 3600000;   // Honduras: UTC−6, no daylight saving
const OPEN = 'ledger/evidence_open';
const CASH_NODE = 'cash_received';
// server-only: handoff_id ⇒ its ONE complete request { driver_uid, request_digest, plan: { date: { orders, expected_cents, received_cents } },
// expected_cents, received_cents, partitions, received_by, at, status? } — THE source of truth for a handoff's money (Codex #497 / #498)
const HANDOFFS = 'cash_handoffs';
const GRACE_MS = 10 * 60000;   // a bound handoff still incomplete after this is PARTIAL (the callable runs for seconds; a crash leaves it)
const DUE = 'cash_due';
const CORRECTIONS = 'card_door_corrections';
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const posInt = (x) => Number.isSafeInteger(x) && x > 0;
const TS = { '.sv': 'timestamp' };

// THE partition of an order's cash handoff (advisor 11-28): the HN date of its delivery — derived by the server, never sent
const partitionOf = (deliveredAt) => new Date(deliveredAt - HN_OFFSET_MS).toISOString().slice(0, 10);

// the NARROW reader (Codex #488, the callable's hot path): the order + its snapshot as rebuild.snapshotOf resolves it — for a cash or
// card-at-door order there is no payment attempt (an online-only object), so the snapshot is ledger_alloc (or payment_sdk's on the SDK
// flow) exactly as readSources would return. 2 reads in parallel (3 on the SDK flow), not 3 + one attempts query per order.
async function readOrderAlloc(db, orderId) {
  const v = async (p) => (await db.ref(p).once('value')).val();
  const [order, raw] = await Promise.all([v(`orders/${orderId}`), v(`ledger_alloc/${orderId}`)]);
  const sdk = !raw && isObj(order) && order.payment_flow === 'sdk_auth_v1' ? await v(`payment_sdk/${orderId}`) : null;
  return { orderId, order, alloc: RB.snapshotOf(raw, sdk, order, {}) };
}

// a Sherpa-app delivery that Sherpa collects: the snapshot is app / sdk (forms orders' cash is the restaurant's), not quarantined
function sherpaCollected(order, alloc) {
  return isObj(order) && order.status === 'delivered' && posInt(order.delivered_at) && order.order_type === 'delivery'
    && isObj(alloc) && LA.allocVersionKnown(alloc.v) && (alloc.mode === 'app' || alloc.mode === 'sdk') && alloc.mismatch !== true;
}
// the FROZEN method; null when the live order disagrees (method_changed) or it is neither evidence method
function methodOf(order, alloc) {
  const m = isObj(alloc) ? alloc.payment_method : null;
  if (m !== 'cash' && m !== 'card_delivery') return { method: null };
  return isObj(order) && order.payment_method === m ? { method: m } : { method: null, changed: true };
}
function saleLines(alloc, debitAccount) {
  const { total, tip, gross, promo, food } = PJ.foodParts(alloc);
  if (!posInt(total) || food < 0) return null;
  const sherpaPromo = alloc.envio && alloc.envio.delivery_discount_funder === 'sherpa' ? promo : 0;
  const lines = [{ account: debitAccount, dr: total }, { account: 'delivery_promo_expense', dr: sherpaPromo },
    { account: 'restaurant_payable', cr: food }, { account: 'delivery_revenue', cr: gross - (promo - sherpaPromo) }, { account: 'tip_liability', cr: tip }];
  return lines.filter((l) => (l.dr || l.cr) > 0);
}
// the order's restaurant is the SNAPSHOT's rid (advisor 11-29: ONE attribution source for S3, S4 and S5) — a later dispatcher edit of
// orders/{id}/restaurant_id never re-attributes money
const base = (orderId, alloc, payeeId) => ({ payee_id: payeeId, rid: alloc.rid, order_id: orderId });

// the live routing of a delivered cash order ⇒ { driver_uid, partition, delivered_at, total_cents } | null
function routeOf(order, alloc) {
  const { total } = PJ.foodParts(alloc);
  if (typeof order.delivered_by_driver_uid !== 'string' || !order.delivered_by_driver_uid || !posInt(order.delivered_at) || !posInt(total)) return null;
  return { driver_uid: order.delivered_by_driver_uid, partition: partitionOf(order.delivered_at), delivered_at: order.delivered_at, total_cents: total };
}
const sameRoute = (a, b) => !!a && !!b && a.driver_uid === b.driver_uid && a.partition === b.partition && a.delivered_at === b.delivered_at && a.total_cents === b.total_cents;
// freeze the routing ONCE ⇒ { due, changed } (due = the stored freeze; changed = the live routing no longer equals it) | null
async function freezeDue(db, orderId, order, alloc) {
  const live = routeOf(order, alloc); if (!live) return null;
  let stored = null;
  await db.ref(`${DUE}/${orderId}`).transaction((cur) => { if (cur === null) { stored = live; return { ...live, at: TS }; } stored = cur; return undefined; });
  const due = { driver_uid: stored.driver_uid, partition: stored.partition, delivered_at: stored.delivered_at, total_cents: stored.total_cents };
  return { due, changed: !sameRoute(due, live) };
}

// ⇒ { family, key, body } | null — every amount / time from the FROZEN due
function cashCollectionOf({ orderId, order, alloc, payeeId, due }) {
  if (!sherpaCollected(order, alloc) || methodOf(order, alloc).method !== 'cash' || !isObj(due)) return null;
  const lines = saleLines(alloc, 'cash_with_driver'); if (!lines) return null;
  return { family: 'cash_collection', key: orderId, body: { ...base(orderId, alloc, payeeId), recognized_at: due.delivered_at, lines, source_ref: `${DUE}/${orderId}` } };
}
function cashHandoffOf({ orderId, order, alloc, payeeId, due, handoffId, handoff }) {
  if (!sherpaCollected(order, alloc) || methodOf(order, alloc).method !== 'cash' || !isObj(due) || !isObj(handoff) || !posInt(handoff.at)) return null;
  return { family: 'cash_handoff', key: `${handoffId}+${orderId}`, body: { ...base(orderId, alloc, payeeId), recognized_at: handoff.at,
    lines: [{ account: 'cash_at_sherpa', dr: due.total_cents }, { account: 'cash_with_driver', cr: due.total_cents }], links: { handoff: handoffId }, source_ref: `${CASH_NODE}/${due.driver_uid}/${due.partition}#${handoffId}` } };
}
// the confirm that counts: Central's audited correction when one exists, else the driver's write-once confirm
async function effectiveConfirm(db, orderId) {
  const [corr, confirm] = await Promise.all([db.ref(`${CORRECTIONS}/${orderId}`).once('value'), db.ref(`card_door_confirm/${orderId}`).once('value')]);
  const c = corr.val(); return isObj(c) ? { auth_code: c.auth_code, amount_cents: c.amount_cents, at: c.at, corrected: true } : confirm.val();
}
// ⇒ { op } | { hold: reason } | null (not a card-at-door Sherpa-app order)
function cardDoorReceiptOf({ orderId, order, alloc, payeeId, confirm }) {
  if (!sherpaCollected(order, alloc) || methodOf(order, alloc).method !== 'card_delivery') return null;
  if (!isObj(confirm) || !posInt(confirm.amount_cents) || !posInt(confirm.at)) return { hold: 'card_unconfirmed' };
  const { total } = PJ.foodParts(alloc);
  if (confirm.amount_cents !== total) return { hold: 'card_amount_mismatch' };   // never a receipt for an amount nobody verified (B)
  const lines = saleLines(alloc, 'processor_receivable'); if (!lines) return null;
  return { op: { family: 'card_door_receipt', key: orderId, body: { ...base(orderId, alloc, payeeId), recognized_at: confirm.at, lines,
    source_ref: confirm.corrected ? `${CORRECTIONS}/${orderId}` : `card_door_confirm/${orderId}` } } };
}

async function alertOnce(db, id, payload) {
  await db.ref(`dispatcher_alerts/${id}`).transaction((cur) => (cur === null ? payload : undefined));
}
// THE settlement of ONE bound handoff, from its bind record (the callable's fast path and this deriver's sweep call the same function;
// Codex #498: atomicity across partitions is impossible in RTDB, so the recovery is DURABLE instead):
//   · every planned partition committed ⇒ status complete + the ONE shortage alert (the AGGREGATE lives on the bind record);
//   · a partition FAILED before ANY committed ⇒ status refused, nothing else (Central got the refusal; advisor 11-29);
//   · otherwise, when a partition FAILED (already_handed), the record is already partial, or the bind is older than GRACE_MS (a crash) ⇒
//     status partial (+ the committed partitions) and ONE create-once alert: the expected of the COMMITTED partitions vs the cash Central
//     RECEIVED — never silently posting less; a person resolves it in Central. The ops post only what was committed (the claims);
//   · else it is still in flight ⇒ nothing.
// ONE alert per handoff and kind, remembered ON the bind record (Codex #501): Central's × DELETES the alert node, so its absence never
// means «unsent». The alert and its mark are ONE atomic multi-path write; the alert id is deterministic, so a concurrent settle rewrites
// the same alert, never a second one.
async function handoffAlert(db, handoffId, kind, payload) {
  const mark = `${HANDOFFS}/${handoffId}/alerted/${kind}`;
  if ((await db.ref(mark).once('value')).val() !== null) return;
  await db.ref().update({ [`dispatcher_alerts/${kind}_${handoffId}`]: payload, [mark]: payload.created_at });
}
async function settleHandoff(db, handoffId, bind, now, { failed = false } = {}) {
  if (!isObj(bind) || !isObj(bind.plan) || typeof bind.driver_uid !== 'string') return null;
  if (bind.status === 'refused') return 'refused';
  const dates = Object.keys(bind.plan).sort();
  const got = await Promise.all(dates.map(async (p) => (await db.ref(`${CASH_NODE}/${bind.driver_uid}/${p}/handoffs/${handoffId}`).once('value')).val() !== null));
  const committed = dates.filter((_, i) => got[i]);
  if (committed.length === dates.length) {
    if (bind.status !== 'complete') await db.ref(`${HANDOFFS}/${handoffId}/status`).set('complete');
    const shortage = bind.expected_cents - bind.received_cents;
    if (posInt(shortage)) await handoffAlert(db, handoffId, 'cash_shortage', { type: 'cash_shortage', created_at: now, handoff_id: handoffId, shortage_cents: shortage });
    return 'complete';
  }
  if (!failed && bind.status !== 'partial' && !(posInt(bind.at) && now - bind.at >= GRACE_MS)) return 'in_flight';
  // a SYNCHRONOUS refusal with NOTHING committed is a KNOWN outcome (advisor 11-29): Central saw already_handed and still holds the cash ⇒
  // refused, no money, no alert; it resubmits under a new id. A crash with 0 committed has no answer ⇒ partial + alert after the grace.
  if (failed && !committed.length) {
    await db.ref(`${HANDOFFS}/${handoffId}/status`).transaction((st) => (st === null ? 'refused' : undefined));
    return 'refused';
  }
  // (a null first pass is the SDK's empty local cache: returning it unchanged lets the transaction rerun on the server value)
  await db.ref(`${HANDOFFS}/${handoffId}`).transaction((cur) => (cur === null ? null : isObj(cur) && cur.status !== 'complete'
    ? { ...cur, status: 'partial', ...(committed.length ? { committed: Object.fromEntries(committed.map((p) => [p, true])) } : {}) } : undefined));
  await handoffAlert(db, handoffId, 'cash_handoff_partial', { type: 'cash_handoff_partial', created_at: now, handoff_id: handoffId,
    committed_expected_cents: committed.reduce((s, p) => s + bind.plan[p].expected_cents, 0), received_cents: bind.received_cents,
    partitions: dates.length, committed_partitions: committed.length });
  return 'partial';
}

// ONE order ⇒ the ops it should have (created once) and its open reason (null when fully evidenced)
async function deriveOrder(db, orderId, { log, now }) {
  const { order, alloc } = await readOrderAlloc(db, orderId);
  if (!sherpaCollected(order, alloc)) return { open: null, made: [] };
  const mo = methodOf(order, alloc);
  if (mo.changed) { await alertOnce(db, `method_changed_${orderId}`, { type: 'method_changed', created_at: now, order_id: orderId }); return { open: 'method_changed', made: [] }; }
  if (!mo.method) return { open: null, made: [] };
  if (typeof alloc.rid !== 'string' || !alloc.rid) return { open: 'no_payee', made: [] };
  const hit = MAP.payeeAt(log, alloc.rid, alloc.created_at);   // the snapshot's rid, as of the snapshot's FROZEN creation time (S8b: never the editable order field)
  if (!hit) return { open: 'no_payee', made: [] };
  const made = []; const payeeId = hit.payee;
  if (mo.method === 'cash') {
    const fz = await freezeDue(db, orderId, order, alloc); if (!fz) return { open: 'cash_not_routable', made };
    const c = cashCollectionOf({ orderId, order, alloc, payeeId, due: fz.due }); if (c) made.push(await OPS.createOp(db, c.family, c.key, c.body));
    if (fz.changed) { await alertOnce(db, `routing_changed_${orderId}`, { type: 'routing_changed', created_at: now, order_id: orderId }); return { open: 'routing_changed', made }; }
    const at = `${CASH_NODE}/${fz.due.driver_uid}/${fz.due.partition}`;
    const hid = (await db.ref(`${at}/orders/${orderId}`).once('value')).val();
    if (typeof hid !== 'string') return { open: 'cash_not_handed', made };
    const handoff = (await db.ref(`${at}/handoffs/${hid}`).once('value')).val();
    const h = cashHandoffOf({ orderId, order, alloc, payeeId, due: fz.due, handoffId: hid, handoff });
    if (!h) return { open: 'cash_not_handed', made };
    made.push(await OPS.createOp(db, h.family, h.key, h.body));
    return { open: null, made };
  }
  const confirm = await effectiveConfirm(db, orderId);
  const r = cardDoorReceiptOf({ orderId, order, alloc, payeeId, confirm });
  if (r && r.hold) {
    if (r.hold === 'card_amount_mismatch') await alertOnce(db, `card_amount_mismatch_${orderId}`, { type: 'card_amount_mismatch', created_at: now, order_id: orderId });
    else if (now - order.delivered_at >= CARD_ALERT_MS) await alertOnce(db, `card_unconfirmed_${orderId}`, { type: 'card_unconfirmed', created_at: now, order_id: orderId });
    return { open: r.hold, made };
  }
  if (r && r.op) made.push(await OPS.createOp(db, r.op.family, r.op.key, r.op.body));
  return { open: null, made };
}

// the scheduled run ⇒ counts. Scans delivered orders in the 21-day window (paged by (delivered_at, key)) + the open set; never a whole
// node. Writes ONLY ledger/ops (create-once), ledger/evidence_open, cash_due (create-once) and the create-once alerts.
async function runDeriver({ db, clock }) {
  const now = clock();
  const log = (await db.ref(MAP.NODE).once('value')).val();
  const ids = new Set();
  for await (const [id] of pagedScan(db, 'orders', 'delivered_at', now - WINDOW_MS, now + 1)) ids.add(id);
  // + every cash order FROZEN in the window, by the freeze's own server time: an edited delivered_at can never hide an order (#488 #2)
  for await (const [id] of pagedScan(db, DUE, 'at', now - WINDOW_MS, now + 1)) ids.add(id);
  const openSet = (await db.ref(OPEN).once('value')).val();   // the held / not-yet-handed orders, older ones included
  for (const id of Object.keys(isObj(openSet) ? openSet : {})) ids.add(id);
  const counts = { scanned: 0, created: 0, exists: 0, conflict: 0, open: 0, handoffs: 0 };
  // every handoff BOUND in the window is settled from its bind record: a lost alert is repaired, a crashed or raced one becomes partial
  for await (const [hid, b] of pagedScan(db, HANDOFFS, 'at', now - WINDOW_MS, now + 1)) { counts.handoffs += 1; await settleHandoff(db, hid, b, now); }
  for (const id of [...ids].sort()) {
    counts.scanned += 1;
    const { open, made } = await deriveOrder(db, id, { log, now });
    for (const m of made) counts[m.outcome] += 1;
    const cur = (await db.ref(`${OPEN}/${id}`).once('value')).val();
    if (open) { counts.open += 1; if (!isObj(cur) || cur.reason !== open) await db.ref(`${OPEN}/${id}`).set({ reason: open, since: isObj(cur) && Number.isSafeInteger(cur.since) ? cur.since : now }); }
    else if (cur !== null) await db.ref(`${OPEN}/${id}`).remove();
  }
  return counts;
}

module.exports = { WINDOW_MS, CARD_ALERT_MS, GRACE_MS, OPEN, CASH_NODE, HANDOFFS, DUE, CORRECTIONS, partitionOf, readOrderAlloc, sherpaCollected, methodOf, routeOf, freezeDue,
  cashCollectionOf, cashHandoffOf, effectiveConfirm, cardDoorReceiptOf, settleHandoff, deriveOrder, runDeriver };
