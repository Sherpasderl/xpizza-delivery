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

// payouts one-clock (3a, advisor 12-08/12-09) — the THIRD declared delta, hosted CREATES only: the hosted create stores the request's
// nowTs as the order's created_at (pixelpay-hosted-charge.js, NOTE-payouts-hosted-one-clock-reader-proof), where older baselines stored
// the server sentinel (or, in a fake with no server clock, nothing). ONE core decides and PROVES each mapping (oneClockOrder); two forms
// apply it: a stored tree (preOneClock: drops it, the baseline stored none) and an ORDERED write trace (preOneClockWrites: restores the
// baseline's sentinel + its frozen ledger copy's commit marker). ONLY created_at is ever touched. Every mapping is COUNTED per label
// (counter.oneClockByLabel) so each test pins exactly where it occurs. Positive, not just tolerant — a mapped order must show ONE clock:
//   created_at === now === its attempt's hosted_created_at (=== the attempt's frozen ledger snapshot, when written), and no active_attempt_at
//   (a create stamps no pointer time: the sweep's max(created_at, active_attempt_at, hosted_created_at) is now this one value).
// Any other created_at (a second clock, a sentinel, a recover/rotate rewriting it) is never mapped and stays red.
const SV_KEY = '.sv';
const isSv = (v) => !!v && typeof v === 'object' && v[SV_KEY] === 'timestamp' && Object.keys(v).length === 1;
function oneClockOrder(where, o, attempt, now) {
  if (!Number.isFinite(now)) throw new Error(`${where}: one-clock — the scenario now is required`);
  if (!o || typeof o !== 'object' || o.created_at !== now) return false;
  if (o.active_attempt_at !== undefined) throw new Error(`🔴 ${where}: one-clock — a create stamps no pointer time (active_attempt_at ${JSON.stringify(o.active_attempt_at)})`);
  if (!attempt || attempt.hosted_created_at !== now) throw new Error(`🔴 ${where}: one-clock — order created_at ${now} !== its attempt's hosted_created_at ${JSON.stringify(attempt && attempt.hosted_created_at)}`);
  const snap = attempt.ledger;   // LEDGER S1: the frozen snapshot rides the ATTEMPT (payment_attempts/{aid}.ledger)
  if (snap && typeof snap === 'object' && snap.created_at !== undefined && snap.created_at !== now) throw new Error(`🔴 ${where}: one-clock — the attempt's frozen ledger snapshot ${JSON.stringify(snap.created_at)} !== the order's ${now}`);
  return true;
}
const bumpOneClock = (counter, label) => { if (counter) { counter.oneClockByLabel = counter.oneClockByLabel || {}; counter.oneClockByLabel[label] = (counter.oneClockByLabel[label] || 0) + 1; } };

function preOneClock(label, rec, now, counter) {
  if (typeof label !== 'string' || !/^hosted\./.test(label) || !rec || !rec.data || !rec.data.orders || typeof rec.data.orders !== 'object') return rec;
  const atts = (rec.data.payment_attempts && typeof rec.data.payment_attempts === 'object') ? rec.data.payment_attempts : {};
  const orders = {}; let hit = false;
  for (const [k, o] of Object.entries(rec.data.orders)) {
    if (oneClockOrder(`${label} orders/${k}`, o, o && atts[o.active_attempt_id], now)) {
      const { created_at: _c, ...rest } = o; orders[k] = rest; hit = true; bumpOneClock(counter, label);   // eslint-disable-line no-unused-vars
    } else orders[k] = o;
  }
  return hit ? { ...rec, data: { ...rec.data, orders } } : rec;
}

// The ORDERED trace form (test/_graph-parity recorders: { out: [{ status, headers, body, writes: [{ op, path, value, resolved? }] }] }),
// applied to the BASELINE, never the candidate: the baseline's hosted create stored the server sentinel, and every value DERIVED from
// it (its frozen ledger snapshot = the SDK commit value <TS:commit:K>, read-backs and copies of the stored time <TS:stored:K>, K = that
// sentinel's ordinal in the step, the order GP.markRequestEchoes numbers them in) is now the request's ONE clock. The candidate decides
// WHERE (its order create transaction must pass oneClockOrder: created_at === now === the attempt's hosted_created_at === its ledger
// snapshot, no pointer time) and the baseline must hold the sentinel at that exact write; then that sentinel and its K markers become
// `now`, later markers of the step move down by one, and the candidate must equal the result BYTE FOR BYTE (hosted_created_at, every
// other number, every other marker unchanged). A trace without markers (markEchoes-only suites) maps the sentinel alone.
function countSv(v) { if (isSv(v)) return 1; if (!v || typeof v !== 'object') return 0; let n = 0; for (const x of Object.values(v)) n += countSv(x); return n; }
function oneClockMarkers(v, k, now) {
  if (typeof v === 'string') {
    const m = /^<TS:(commit|stored):(\d+)>$/.exec(v); if (!m) return v;
    const n = Number(m[2]); return n === k ? now : (n > k ? `<TS:${m[1]}:${n - 1}>` : v);
  }
  if (!v || typeof v !== 'object') return v;
  for (const [key, x] of Object.entries(v)) v[key] = oneClockMarkers(x, k, now);
  return v;
}
function preOneClockWrites(label, base, tip, now, counter) {
  if (typeof label !== 'string' || !/^hosted\./.test(label) || !base || !tip || !Array.isArray(base.out) || !Array.isArray(tip.out)) return base;
  const want = JSON.parse(JSON.stringify(base));
  tip.out.forEach((tStep, i) => {
    const tw = Array.isArray(tStep.writes) ? tStep.writes : [];
    tw.forEach((e, j) => {
      const o = (e && e.op === 'transaction' && /^orders\/[^/]+$/.test(String(e.path)) && e.value && typeof e.value === 'object') ? e.value : null;
      const att = o && o.active_attempt_id !== undefined ? (tw.find((w) => w && w.op !== 'read' && w.path === `payment_attempts/${o.active_attempt_id}`) || {}).value : null;
      if (!o || !oneClockOrder(`${label} ${e.path}`, o, att, now)) return;
      const bStep = want.out[i]; const bw = bStep && Array.isArray(bStep.writes) ? bStep.writes : [];
      const be = bw[j];
      if (!be || be.op !== e.op || be.path !== e.path || !be.value || !isSv(be.value.created_at)) throw new Error(`🔴 ${label} ${e.path}: one-clock — the baseline's write #${j} is not the same create holding the server sentinel (${JSON.stringify(be && { op: be.op, path: be.path, created_at: be.value && be.value.created_at })})`);
      let k = 1;
      for (const w of bw.slice(0, j)) if (w && w.op !== 'read') k += countSv(w.value);
      for (const [key, x] of Object.entries(be.value)) { if (key === 'created_at') break; k += countSv(x); }
      be.value.created_at = now;
      bStep.writes = oneClockMarkers(bw, k, now); if (bStep.body !== undefined) bStep.body = oneClockMarkers(bStep.body, k, now);
      bumpOneClock(counter, label);
    });
  });
  return want;
}

module.exports = { preExclusiveClaim, preExclusiveClaimOps, prePendingSweep, prePendingSweepOps, prePendingSweepChanged, preOneClock, preOneClockWrites, CLAIM_KEYS };
