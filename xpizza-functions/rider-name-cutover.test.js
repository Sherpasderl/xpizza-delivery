'use strict';
// PLAN-3a-capp-member-reads (5) §5.3 / R2.9 #13 — the rider-name CUT-OVER: the hardcoded DRIVER_DISPLAY_NAMES map (a rules-1/4 defect)
// is replaced by driver_accounts/<uid>/first_name (Central-authored, normalized) as step 1 of the ONE cascade, in BOTH mirrors
// (driver-attribution.resolveDriverName — C1 out_for_delivery text, C2 delivered_by_name, C3 driver-problem alert, C4 arrived
// expectedName — and tracking/driver-name.driverNameFrom — C5 the tracker driver_name). Proven through the REAL functions:
//   1. EQUALITY at the cut-over: with the owner's backfill applied (the two mapped uids' first_name = the map's values), the new cascade
//      is BYTE-IDENTICAL to the old map-based cascade (a pinned test copy) over every record shape and every uid — no consumer changes;
//   2. a CHANGED name for a formerly mapped driver reaches every live consumer C1–C5 (a retained map would keep the old name ⇒ dies);
//   3. SNAPSHOT IMMUTABILITY: an order delivered before the change keeps its delivered_by_name (first-writer-wins CAS);
//   4. the map is GONE: a formerly mapped uid without a first_name falls through to its driver record, like any driver.
// Run: node rider-name-cutover.test.js
const assert = require('assert');
const DA = require('./driver-attribution');
const { driverNameFrom } = require('./tracking/driver-name');
const { alertOnDriverProblem } = require('./driver-problem-alert');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const XAVIER = 'HUQ4nOdvNvQcbxoqyYinp8wAC7f2', HERMEZ = 'xaHcwaRND1V63w8tpXi5VZ7n9P72', PLAIN = 'u_plain_driver_000000000';
// the PRE-cut-over cascade, pinned verbatim (driver-attribution.js at asm9 604e96ab5) — the reference the equality is proven against
const OLD_MAP = { [XAVIER]: 'Xavier', [HERMEZ]: 'Hermez' };
function oldCascade(uid, record) {
  if (!uid) return null;
  if (OLD_MAP[uid]) return OLD_MAP[uid];
  const r = record && typeof record === 'object' ? record : {};
  if (r.display_name && typeof r.display_name === 'string') return r.display_name;
  if (r.name && typeof r.name === 'string') return r.name.charAt(0).toUpperCase() + r.name.slice(1).toLowerCase();
  return null;
}
function fakeDb(init = {}) {
  const tree = JSON.parse(JSON.stringify(init));
  const get = (p) => p.split('/').filter(Boolean).reduce((o, k) => (o == null || typeof o !== 'object' ? undefined : o[k]), tree);
  const set = (p, v) => { const ks = p.split('/').filter(Boolean); let o = tree; for (const k of ks.slice(0, -1)) o = o[k] = (o[k] && typeof o[k] === 'object') ? o[k] : {}; if (v == null) delete o[ks[ks.length - 1]]; else o[ks[ks.length - 1]] = v; };
  const snap = (v) => ({ val: () => (v === undefined ? null : JSON.parse(JSON.stringify(v))), exists: () => v !== undefined && v !== null });
  return { tree, get, set, ref: (p) => ({
    once: async () => snap(get(p)), get: async () => snap(get(p)), set: async (v) => set(p, v),
    transaction: async (fn) => { const cur = get(p); const next = fn(cur === undefined ? null : JSON.parse(JSON.stringify(cur))); if (next === undefined) return { committed: false, snapshot: snap(get(p)) }; set(p, next); return { committed: true, snapshot: snap(get(p)) }; },
  }) };
}
const SHAPES = [undefined, null, 'ana', 7, true, {}, { display_name: 'Ana María', name: 'zzz' }, { display_name: '', name: 'beto' }, { display_name: '   ', name: 'beto' },
  { name: '  carlos' }, { display_name: 42, name: 'dora' }, { display_name: { x: 1 }, name: 'eva' }, { name: 5 }, { name: '' }, { name: 'FERNANDO' }, { name: 'ñandu' }];
const quiet = { warn: () => {}, error: () => {}, log: () => {} };

(async () => {
  // 1. EQUALITY at the cut-over (the owner's backfill applied: the map's two names stored as first_name)
  {
    let cases = 0;
    for (const uid of [XAVIER, HERMEZ, PLAIN, null, '']) for (const rec of SHAPES) {
      const accounts = uid && OLD_MAP[uid] ? { [uid]: { enabled: true, first_name: OLD_MAP[uid] } } : {};
      const db = fakeDb({ drivers: uid ? { [uid]: rec } : {}, driver_accounts: accounts });
      const want = oldCascade(uid, rec);
      assert.strictEqual(await DA.resolveDriverName(db, uid), want, `🔴 C1–C4 cut-over: resolveDriverName(${uid}, ${JSON.stringify(rec)}) must equal the old cascade (${JSON.stringify(want)})`);
      assert.strictEqual(driverNameFrom(uid, rec, uid ? (accounts[uid] || {}).first_name : null), want, `🔴 C5 cut-over: driverNameFrom(${uid}, ${JSON.stringify(rec)})`);
      cases += 1;
    }
    ok(`cut-over equality: with the backfill applied, resolveDriverName and driverNameFrom equal the old map-based cascade over ${cases} (uid × record shape) cases — no consumer output changes`);
  }

  // 2. a CHANGED first_name for a formerly mapped driver reaches C1–C5 (a retained map keeps «Xavier» ⇒ dies here)
  {
    const db = fakeDb({ drivers: { [XAVIER]: { name: 'xavierlacayo', display_name: 'Xavier L.' } }, driver_accounts: { [XAVIER]: { enabled: true, first_name: 'Javier' } },
      orders: { O1: { status: 'delivered', restaurant_id: 'x_pizza' } } });
    assert.strictEqual(await DA.resolveDriverName(db, XAVIER), 'Javier', '🔴 C1/C4: resolveDriverName serves the CHANGED first_name (no retained map)');
    await DA.writeDeliveryAttribution(db, 'O1', XAVIER);
    assert.strictEqual(db.get('orders/O1/delivered_by_name'), 'Javier', '🔴 C2: a NEW delivery snapshots the changed first_name');
    const r = await alertOnDriverProblem(db, { oid: 'O1', pid: 'p1', rec: { by: XAVIER, reason: 'other', at: 1, note: 'x' }, now: 2 }, { resolveDriverName: DA.resolveDriverName, log: quiet });
    assert.strictEqual(r.alert.driver_name, 'Javier', '🔴 C3: the driver-problem alert names the changed first_name');
    assert.strictEqual(driverNameFrom(XAVIER, { name: 'xavierlacayo', display_name: 'Xavier L.' }, 'Javier'), 'Javier', '🔴 C5: the tracker name is the changed first_name');
    ok('a CHANGED first_name for a formerly mapped driver reaches C1 (status text), C2 (a new delivered_by_name), C3 (problem alert), C4 (arrived expectedName — the same resolveDriverName) and C5 (tracker)');
  }

  // 3. SNAPSHOT IMMUTABILITY: an order delivered before the change keeps its delivered_by_name
  {
    const db = fakeDb({ drivers: { [HERMEZ]: { name: 'hermez' } }, driver_accounts: { [HERMEZ]: { enabled: true, first_name: 'Hermez' } }, orders: { O2: { status: 'delivered' } } });
    await DA.writeDeliveryAttribution(db, 'O2', HERMEZ);
    assert.strictEqual(db.get('orders/O2/delivered_by_name'), 'Hermez');
    db.set(`driver_accounts/${HERMEZ}/first_name`, 'Ermes');
    await DA.writeDeliveryAttribution(db, 'O2', HERMEZ);   // a retry / the retention backstop
    assert.strictEqual(db.get('orders/O2/delivered_by_name'), 'Hermez', '🔴 the stored snapshot is immutable after a rename');
    ok('snapshot immutability: an order delivered before a rename keeps its delivered_by_name (first-writer-wins), the rename reaches only new deliveries');
  }

  // 4. the map is GONE: a formerly mapped uid without first_name falls through to its driver record
  {
    assert.ok(!('DRIVER_DISPLAY_NAMES' in DA), '🔴 the hardcoded map is no longer exported');
    const db = fakeDb({ drivers: { [XAVIER]: { name: 'xavierlacayo' } } });
    assert.strictEqual(await DA.resolveDriverName(db, XAVIER), 'Xavierlacayo', '🔴 no first_name ⇒ the record cascade, like any driver (no hidden map)');
    assert.strictEqual(driverNameFrom(XAVIER, { name: 'xavierlacayo' }, null), 'Xavierlacayo');
    // a malformed stored first_name is never served (the ONE rule); a read failure falls through
    const bad = fakeDb({ drivers: { [PLAIN]: { name: 'ana' } }, driver_accounts: { [PLAIN]: { first_name: 'Ana Pérez 2' } } });
    assert.strictEqual(await DA.resolveDriverName(bad, PLAIN), 'Ana', 'a malformed stored first_name ⇒ the record cascade');
    assert.strictEqual(driverNameFrom(PLAIN, { name: 'ana' }, 'Ana Pérez 2'), 'Ana');
    ok('the map is gone (not exported; a formerly mapped uid without first_name falls through to its record); a malformed stored first_name is never served');
  }
  console.log(`\nrider-name-cutover: OK (${n})`);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\nrider-name-cutover: FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });
