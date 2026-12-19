'use strict';
// THE ONE shared PART-A world (advisor 11-23, condition 1): the REAL writers that produce part A's day facts — the intake
// (create-order-build.buildCreateOrderUpdates), index.js's OWN logOrderLifecycle handler (lifted with vm, the order_timelines first-entry
// writer), the fulfilment stamp (rating-fulfilment.stampRatingFulfilment → rating_index) — over the in-memory RTDB model they were
// pinned with, plus closeDays(): part A's REAL producer (aggregate-producer.aggregateRestaurant) run once per day as production does.
// Extracted VERBATIM from 3a's ratings/merit-facts.test.js (PLAN-3a-merit-A); before merit ships, merit-facts re-points to this file so
// no duplicate lifter ships (the advisor's release condition 1). Used by merit's flow cells (merit/merit-flow.test.js).
process.env.OTP_SALT = process.env.OTP_SALT || 'merit-facts-test-salt-'.padEnd(40, 'x');
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const vm = require('vm');
const FN = path.join(__dirname, '..');
const { withPath } = require('./_ref-path');   // the SDK's path API on fake refs (Codex #404 P1)
const P = require('../ratings/aggregate-producer');
const { stampRatingFulfilment } = require('../ratings/rating-fulfilment');
const { buildCreateOrderUpdates, attachCustomerAttribution } = require(path.join(FN, 'create-order-build'));
const LC = require(path.join(FN, 'order-lifecycle'));
const { publishedTables } = require('./_published-tables');   // B5: tables as production serves them (the real publisher + resolver), as _anuncio-world
const R = 'x_pizza';
const MIN = 60e3;

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
let pushSeq = 0;
function fakeDb() {
  const tree = {}; const reads = [];
  const parts = (p) => String(p).split('/').filter(Boolean);
  const get = (p) => parts(p).reduce((o, k) => (o == null ? undefined : o[k]), tree);
  const set = (p, v) => { const ks = parts(p); let o = tree; for (const k of ks.slice(0, -1)) { if (o[k] == null || typeof o[k] !== 'object') o[k] = {}; o = o[k]; } if (v === null || v === undefined) delete o[ks[ks.length - 1]]; else o[ks[ks.length - 1]] = clone(v); };
  const prune = (v) => { if (v === null || typeof v !== 'object') return v; if (Array.isArray(v)) return v.map(prune); const o = {}; for (const [k, x] of Object.entries(v)) { const p = prune(x); if (p !== null && p !== undefined && !(typeof p === 'object' && !Object.keys(p).length)) o[k] = p; } return o; };
  const snap = (v, rows) => ({ exists: () => v != null, val: () => (v == null ? null : clone(v)),
    forEach: (cb) => { for (const [k, x] of (rows || Object.entries(v || {}))) if (cb({ key: k, val: () => clone(x) }) === true) return true; return false; } });
  const ref = (p = '') => (withPath({
    push: async (v) => { reads.push({ kind: "push", path: p }); set(`${p}/p${String(++pushSeq).padStart(6, "0")}`, prune(v)); },
    get: async () => { reads.push({ kind: 'get', path: p }); return snap(get(p)); }, once: async () => { reads.push({ kind: 'get', path: p }); return snap(get(p)); },
    set: async (v) => set(p, prune(v)), update: async (m) => { for (const [k, v] of Object.entries(m)) set(p ? `${p}/${k}` : k, v === null ? null : prune(v)); },
    orderByKey: () => { const q = {}; const api = {
      startAt: (k) => { q.ge = k; return api; }, endAt: (k) => { q.le = k; return api; }, startAfter: (k) => { q.gt = k; return api; }, limitToFirst: (m) => { q.first = m; return api; },
      once: async () => {
        reads.push({ kind: 'query', path: p, ...q });
        let rows = Object.entries(get(p) || {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        rows = rows.filter(([k]) => (q.ge === undefined || k >= q.ge) && (q.le === undefined || k <= q.le) && (q.gt === undefined || k > q.gt));
        if (q.first !== undefined) rows = rows.slice(0, q.first);
        return snap(rows.length ? Object.fromEntries(rows) : null, rows);
      } }; return api; },
    orderByChild: (c) => ({ equalTo: (v) => ({ once: async () => { const rows = Object.entries(get(p) || {}).filter(([, r]) => r && r[c] === v); return snap(rows.length ? Object.fromEntries(rows) : null); } }) }),
    transaction: async (fn) => {
      const actual = clone(get(p)) ?? null;
      let next = fn(null);
      if (next === undefined) return { committed: false, snapshot: snap(get(p)) };
      if (actual !== null) { next = fn(actual); if (next === undefined) return { committed: false, snapshot: snap(get(p)) }; }
      set(p, prune(next)); return { committed: true, snapshot: snap(get(p)) };
    },
  }, p));   // the SDK's path API (lib/rtdb-gate reads ref.toString()), as ratings/merit-facts.test.js's fake (Codex #404)
  return { tree, reads, get, set, ref };
}


const IDX = fs.readFileSync(path.join(FN, 'index.js'), 'utf8');
const LC_AT = IDX.indexOf('exports.logOrderLifecycle = onValueWritten(');
const H_AT = IDX.indexOf('async (event) => {', LC_AT);
const H_END = IDX.indexOf('\n  }\n);', H_AT);
assert.ok(LC_AT > 0 && H_AT > LC_AT && H_END > H_AT, 'premise: index.js defines logOrderLifecycle\'s handler');
let CLOCK = 0;
const lifecycleHandler = (db) => vm.runInNewContext(`(${IDX.slice(H_AT, H_END + 4)})`, {
  getDatabase: () => db, ServerValue: { get TIMESTAMP() { return CLOCK; } }, console: { error: (...a) => { throw new Error(`logOrderLifecycle failed: ${a.join(' ')}`); } },
  countKitchenLoadAhead: LC.countKitchenLoadAhead, countDriverSupply: LC.countDriverSupply, buildLifecycleEvent: LC.buildLifecycleEvent, timelineStampKey: LC.timelineStampKey,
});
// the status write + its trigger at time `at` (before = the stored status)
async function status(db, id, to, at) {
  const before = db.get(`orders/${id}/status`) ?? null;
  db.set(`orders/${id}/status`, to);
  CLOCK = at; await lifecycleHandler(db)({ data: { before: { val: () => before }, after: { val: () => to } }, params: { orderId: id } });
}
// a write that already happened (a real writer changed the status): fire the trigger for before → the stored status
async function fired(db, id, before, at) {
  CLOCK = at; const to = db.get(`orders/${id}/status`);
  await lifecycleHandler(db)({ data: { before: { val: () => before }, after: { val: () => to } }, params: { orderId: id } });
}


let seq = 0;
const intake = (id, at, rid, extra = {}) => ({ orderId: id, orderType: 'pickup', now: at, trackingToken: 'tk' + id.slice(-4), total: 300, lat: null, lng: null,
  fields: { customer_name: 'Ana', customer_phone: `5049${String(1000000 + seq).slice(-7)}`, items_text: '1x', notes: '', payment_method: 'cash' },
  hubSnap: { hub_lat: 1, hub_lng: 2, restaurant_name: 'R', restaurant_phone: '1' }, restaurantId: rid,
  priceBreakdown: { total_cents: 30000, subtotal_cents: 26087, tax_cents: 3913 }, facturaPriced: { items: null }, cashTenderedCents: 30000, ...extra });
// an order through the real intake + lifecycle: `steps` = [[status, ms after created]…]; ending fulfilled ⇒ the real fulfilment stamp
async function order(db, { created, steps, rid = R, uid = null }) {
  const id = `XPZ-${String(++seq).padStart(5, '0')}`;
  const u = buildCreateOrderUpdates(intake(id, created, rid));
  if (uid) attachCustomerAttribution(u, id, uid, { now: created, total: 300, orderType: 'pickup', items_text: '1x', restaurantId: rid, items: [{ name: 'X', qty: 1 }], tables: await publishedTables(rid) });   // the rating owner (real intake attribution; B5: with the tables that priced it)
  const first = u[`orders/${id}`].status; delete u[`orders/${id}`].status;
  await db.ref().update(u);
  await status(db, id, first, created);
  let end = created;
  for (const [s, dt] of steps) { end = created + dt; await status(db, id, s, end); }
  const last = db.get(`orders/${id}/status`);
  if (last === 'delivered' || last === 'completed') await stampRatingFulfilment(db, { orderId: id, status: last, eventTime: end });
  return id;
}

/* closeDays(db, rid, days) — part A's REAL producer once per day, at 04:30 HN of the next day (its schedule): day 1's run starts the
   watermark at yesterday (= day 1), each later run closes exactly the next day. → the producer reports */
async function closeDays(db, rid, days) {
  const out = [];
  for (const day of days) {
    const nowMs = P.dayRange(day)[1] + 4.5 * 3600e3;
    out.push(await P.aggregateRestaurant({ db, nowMs, keyOf: P.repeatKeyer(process.env.OTP_SALT), priceOf: () => null, runId: `run-${day}` }, rid));
  }
  return out;
}

module.exports = { fakeDb, order, status, fired, closeDays, MIN, R };
