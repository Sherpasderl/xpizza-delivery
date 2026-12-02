'use strict';
// V-8 «Llegando» (PLAN-capp-v6-gaps-r4 V-8, owner: GPS within 300 m, no minutes) — through the REAL tracker updaters (pure):
// makeIngestUpdater (the fenced ingest transaction) latches `arriving` when a fresh live sample is ≤ 300 m from the destination;
// makeNodeUpdater (mx-txn, every recompute) clears it on every epoch change (reassignment, a stacked stop going live, a shift change)
// and at terminal, and keeps it while the epoch holds (no flapping across recomputes).
//   V8-ARR        a fresh live sample ≤ 300 m → arriving true, latched to the epoch (mx.arr_epoch); 301 m → not yet
//   V8-LATCH      once arriving, a later sample farther away keeps it (no flapping); a same-epoch recompute keeps it
//   V8-STALE      a sample at or before the watermark (the existing freshness fence) never sets it
//   V8-REASSIGN   another driver takes the order (owner change ⇒ epoch +1) → cleared; the new driver must come within 300 m again
//   V8-STACK      a mode change (the stacked stop going live / back to waiting) ⇒ epoch +1 → cleared
//   V8-TERMINAL   terminal → cleared
//   V8-NOMIN      the ingest writes no ETA / minutes field (only the boolean is public)
// Run: node tracking/arriving.test.js
const assert = require('assert');
const { makeIngestUpdater } = require('./ingest-txn');
const { makeNodeUpdater } = require('./mx-txn');
const { tagOf } = require('./tag');

let n = 0; const fails = [];
function cell(label, fn) { try { fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const T = tagOf('k', 'drv_a'); const T2 = tagOf('k', 'drv_b');
const DEST = { lat: 14.1, lng: -87.2 };
const north = (m) => ({ lat: DEST.lat + m / 111195, lng: DEST.lng });   // m metres due north of the destination
const live = (extra = {}) => ({ status: 'out_for_delivery', mx: { seq: 4, mode: 'live', owner_tag: T, shift_id: 'sh1', epoch: 3, name: 'Uno', smp: { owner_tag: T, shift_id: 'sh1', sample_at: 500 } }, ...extra });
const ingest = (node, m, at = 600, o = {}) => makeIngestUpdater({ uidTag: T, shiftId: 'sh1', epoch: 3, sample: { ...north(m), measured_at: at }, dest: DEST, ...o })(node);
const order = { status: 'out_for_delivery', lat: DEST.lat, lng: DEST.lng };
const recompute = (node, derived, ord = order, s = 9) => makeNodeUpdater({ s, derived, smp: { owner_tag: derived.owner_tag, shift_id: derived.shift_id }, name: 'Uno', order: ord })(node);

cell('V8-ARR: a fresh live sample ≤ 300 m → arriving, latched to the epoch; 301 m → not yet', (L) => {
  const at = ingest(live(), 250);
  assert.deepStrictEqual([at.arriving, at.mx.arr_epoch], [true, 3], `🔴 ${L}: ${JSON.stringify([at.arriving, at.mx.arr_epoch])}`);
  const far = ingest(live(), 301);
  assert.ok(far && far.arriving === undefined && far.mx.arr_epoch === undefined, `🔴 ${L}: 301 m is not arriving (${JSON.stringify(far && [far.arriving, far.mx.arr_epoch])})`);
});
cell('V8-LATCH: a later sample farther away keeps it; a same-epoch recompute keeps it', (L) => {
  const a = ingest(live(), 250);
  const b = ingest(a, 900, 700);
  assert.deepStrictEqual([b.arriving, b.mx.arr_epoch], [true, 3], `🔴 ${L}: no flapping on the next sample`);
  const c = recompute(b, { mode: 'live', owner_tag: T, shift_id: 'sh1' });
  assert.deepStrictEqual([c.mx.epoch, c.arriving, c.mx.arr_epoch], [3, true, 3], `🔴 ${L}: same epoch ⇒ kept (${JSON.stringify([c.mx.epoch, c.arriving, c.mx.arr_epoch])})`);
});
cell('V8-STALE: a sample at or before the watermark never sets it (the existing fence)', (L) => {
  assert.strictEqual(ingest(live(), 100, 500), undefined, `🔴 ${L}: the stale sample is refused by the fence`);
});
cell('V8-REASSIGN: another driver (epoch +1) → cleared; the new driver must come within 300 m again', (L) => {
  const a = ingest(live(), 250);
  const b = recompute(a, { mode: 'live', owner_tag: T2, shift_id: 'sh2' });
  assert.ok(b.mx.epoch === 4 && b.arriving == null && b.mx.arr_epoch === undefined, `🔴 ${L}: ${JSON.stringify([b.mx.epoch, b.arriving, b.mx.arr_epoch])}`);
});
cell('V8-STACK: a mode change (back to waiting / going live) ⇒ epoch +1 → cleared', (L) => {
  const a = ingest(live(), 250);
  const b = recompute(a, { mode: 'waiting', owner_tag: T, shift_id: 'sh1' });
  assert.ok(b.mx.epoch === 4 && b.arriving == null, `🔴 ${L}: ${JSON.stringify([b.mx.epoch, b.arriving])}`);
});
cell('V8-TERMINAL: terminal → cleared', (L) => {
  const a = ingest(live(), 250);
  const b = recompute(a, { mode: 'terminal', owner_tag: T, shift_id: 'sh1' }, { ...order, status: 'delivered', delivered_at: 1 });
  assert.ok(b.arriving == null && b.mx.arr_epoch === undefined, `🔴 ${L}: ${JSON.stringify([b.mx.mode, b.arriving])}`);
});
cell('V8-NOMIN: the ingest writes no ETA / minutes field — only the boolean', (L) => {
  const before = live(); const a = ingest(before, 250);
  const added = Object.keys(a).filter((k) => !(k in before)).sort();
  assert.deepStrictEqual(added, ['arriving', 'dest_lat', 'dest_lng', 'driver_location', 'driver_name', 'is_active_drop'], `🔴 ${L}: ${added}`);
  assert.ok(!Object.keys(a.mx).some((k) => /eta|min/i.test(k)), `🔴 ${L}: no ETA in mx`);
});
if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
console.log(`arriving: OK (${n})`);
