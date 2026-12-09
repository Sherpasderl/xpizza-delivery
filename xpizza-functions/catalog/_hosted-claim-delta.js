'use strict';
// FINDING-hosted-charge-recover-race (fix/hosted-recover-exclusive) — the ONE declared I/O delta against older baselines:
// the hosted attempt claim moved from `update payment_attempts/<id>` to an EXCLUSIVE `transaction payment_attempts/<id>`
// (absent → creating; the same stored data). Differential / golden tests map exactly that call back before comparing,
// for hosted scenarios only, and count every mapping so the delta is PINNED (a test asserts it occurred), never hidden.
// Stored data and results are still compared byte-for-byte.
const RE = /^transaction (payment_attempts\/[^/]+)$/;

function preExclusiveClaim(label, rec, counter) {
  if (typeof label !== 'string' || !/^hosted\./.test(label) || !rec || !Array.isArray(rec.calls)) return rec;
  return { ...rec, calls: rec.calls.map((c) => {
    const m = String(c).match(RE);
    if (!m) return c;
    if (counter) { counter.n += 1; counter.byLabel = counter.byLabel || {}; counter.byLabel[label] = (counter.byLabel[label] || 0) + 1; }
    return `update ${m[1]}`;
  }) };
}

// The same delta for recorders that log op OBJECTS (test/order-exists.emulator.test.js: { db, op, path, keys? }; an update
// carries its value's sorted keys, a transaction none). The exclusive claim writes exactly these fields (pixelpay-hosted-charge.js,
// the claim transaction's absent → creating value), so the mapped op is the base's `update` of the same fields; the stored
// data is compared separately. Only a `transaction` on a payment_attempts/<…> path is mapped, and every mapping is counted.
const CLAIM_KEYS = Object.freeze(['hosted_created_at', 'hosted_expires_at', 'hosted_order_id', 'hosted_state', 'order_id', 'poll_token', 'total_cents']);
function preExclusiveClaimOps(ops, counter) {
  if (!Array.isArray(ops)) return ops;
  return ops.map((o) => {
    if (!o || o.db !== 'rtdb' || o.op !== 'transaction' || !/^payment_attempts\/[^/]+$/.test(String(o.path))) return o;
    if (counter) counter.n += 1;
    return { db: 'rtdb', op: 'update', path: o.path, keys: [...CLAIM_KEYS] };
  });
}

// pending-sweep (#10: Codex #192 P2-2 + B3) — the SECOND declared delta, two named parts, hosted scenarios only, every drop COUNTED per label
// (a test pins where each occurs): (1) the install / rotate CAS stamps the order's active_attempt_at (when the pointer was set), so the
// sweep never mistakes a fresh pointer on an older order for an aged orphan — dropped from the stored orders; (2) a committed rotation of an
// ISSUED checkout pushes ONE dispatcher alert payment_expired_attempt_rotated — that push call and its record are dropped.
function prePendingSweep(label, rec, counter) {
  if (typeof label !== 'string' || !/^hosted\./.test(label) || !rec) return rec;
  const bump = (k) => { if (counter) { counter[k] = counter[k] || {}; counter[k][label] = (counter[k][label] || 0) + 1; } };
  let out = rec;
  if (rec.data && rec.data.orders && typeof rec.data.orders === 'object') {
    const orders = {};
    for (const [k, o] of Object.entries(rec.data.orders)) {
      if (o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, 'active_attempt_at')) { const { active_attempt_at: _t, ...rest } = o; orders[k] = rest; bump('pointerByLabel'); }   // eslint-disable-line no-unused-vars
      else orders[k] = o;
    }
    out = { ...out, data: { ...out.data, orders } };
  }
  const da = out.data && out.data.dispatcher_alerts;
  if (da && typeof da === 'object') {
    const keep = {}; let dropped = 0;
    for (const [k, a] of Object.entries(da)) { if (a && a.type === 'payment_expired_attempt_rotated') { dropped += 1; bump('rotationAlertByLabel'); } else keep[k] = a; }
    if (dropped) {
      const data = { ...out.data }; if (Object.keys(keep).length) data.dispatcher_alerts = keep; else delete data.dispatcher_alerts;
      let left = dropped; const calls = Array.isArray(out.calls) ? out.calls.filter((c) => { if (left > 0 && c === 'push dispatcher_alerts') { left -= 1; return false; } return true; }) : out.calls;
      out = { ...out, data, calls };
    }
  }
  return out;
}

// The rotation alert for recorders that log op OBJECTS (order-control / order-exists emulator suites; advisor ruling 11-28): in a card
// case ONE `push dispatcher_alerts` op with exactly the alert's keys is dropped and counted per label (a rotation also happens in cases
// whose name does not say ROTATE, e.g. a race over an expired checkout). A second push, another path or other keys stay in the sequence
// (still red); each suite PINS the exact number of labels, one push each.
const ALERT_KEYS = Object.freeze(['created_at', 'detail', 'type']);
function prePendingSweepOps(label, ops, counter) {
  if (!Array.isArray(ops) || typeof label !== 'string') return ops;
  const i = ops.findIndex((o) => o && o.db === 'rtdb' && o.op === 'push' && o.path === 'dispatcher_alerts' && JSON.stringify(o.keys) === JSON.stringify(ALERT_KEYS));
  if (i < 0) return ops;
  if (counter) { counter.rotationAlertByLabel = counter.rotationAlertByLabel || {}; counter.rotationAlertByLabel[label] = (counter.rotationAlertByLabel[label] || 0) + 1; }
  return [...ops.slice(0, i), ...ops.slice(i + 1)];
}

// …and the same two parts in a CHANGED-PATH set (normalised paths, the suites' own <oid> / <push> placeholders): the pointer time on the
// order, and the ONE rotation alert record — dropped only as the COMPLETE record (all five leaves), each counted per label.
const ALERT_PATHS = Object.freeze(['dispatcher_alerts/<push>/created_at', 'dispatcher_alerts/<push>/detail/hosted_order_id', 'dispatcher_alerts/<push>/detail/orderId', 'dispatcher_alerts/<push>/detail/rotated_attempt_id', 'dispatcher_alerts/<push>/type']);
const POINTER_PATH = 'orders/<oid>/active_attempt_at';
function prePendingSweepChanged(label, changed, counter) {
  if (!Array.isArray(changed) || typeof label !== 'string') return changed;
  const bump = (k) => { if (counter) { counter[k] = counter[k] || {}; counter[k][label] = (counter[k][label] || 0) + 1; } };
  let out = changed;
  if (out.includes(POINTER_PATH)) { out = out.filter((q) => q !== POINTER_PATH); bump('pointerPathByLabel'); }
  if (ALERT_PATHS.every((q) => out.includes(q))) { out = out.filter((q) => !ALERT_PATHS.includes(q)); bump('alertPathsByLabel'); }
  return out;
}

// payouts one-clock (3a, advisor 12-08) — the THIRD declared delta, hosted scenarios only: the hosted CREATE now stores the request's nowTs
// as the order's created_at (pixelpay-hosted-charge.js, NOTE-payouts-hosted-one-clock-reader-proof). Older baselines stored the record
// without it (a fake has no server clock). Dropped ONLY when it equals the scenario's exact `now` — any other value (a second clock, a
// sentinel, a recover/rotate rewriting it) stays in the record and is red — and COUNTED per label (counter.oneClockByLabel), so each
// test pins exactly where it occurs (the creates), never hides it.
function preOneClock(label, rec, now, counter) {
  if (typeof label !== 'string' || !/^hosted\./.test(label) || !rec || !rec.data || !rec.data.orders || typeof rec.data.orders !== 'object') return rec;
  if (!Number.isFinite(now)) throw new Error('preOneClock: the scenario now is required');
  const orders = {}; let hit = false;
  for (const [k, o] of Object.entries(rec.data.orders)) {
    if (o && typeof o === 'object' && o.created_at === now) {
      const { created_at: _c, ...rest } = o; orders[k] = rest; hit = true;   // eslint-disable-line no-unused-vars
      if (counter) { counter.oneClockByLabel = counter.oneClockByLabel || {}; counter.oneClockByLabel[label] = (counter.oneClockByLabel[label] || 0) + 1; }
    } else orders[k] = o;
  }
  return hit ? { ...rec, data: { ...rec.data, orders } } : rec;
}

module.exports = { preExclusiveClaim, preExclusiveClaimOps, prePendingSweep, prePendingSweepOps, prePendingSweepChanged, preOneClock, CLAIM_KEYS };
