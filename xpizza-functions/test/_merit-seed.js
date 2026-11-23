'use strict';
// MERIT F (PLAN-merit-server-r0 §0 F) — the REAL-WRITER seed for merit cells (5f's and portal-ui's): a branch with a month of fulfilled
// orders through the REAL stats rollup (stats_daily), a pause through the REAL order_control transaction, real branch hours, and the
// merit config through its REAL Sherpa-admin writer. Load it from the lane's ref (the MC_REF pattern): no hand-built facts.
//   const S = require('../test/_merit-seed'); const w = await S.world({ orders: 32 }); await S.nightly(w, nowMs); …
const assert = require('assert');
const W = require('./_partA-world');   // the ONE shared part-A lifter (real intake / lifecycle / fulfilment + the real producer)
const { makeDb } = require('../catalog/firestore-fake');
const J = require('../stats/stats-job');
const F = require('../stats/stats-fixtures');
const { makeRtdb } = require('../stats/stats-rtdb-fake');
const { makeCustomerKeyer } = require('../stats/stats-identity');
const OCC = require('../tools/order-control-core');
const N = require('../merit/nightly');
const quiet = { warn() {}, log() {}, error() {} };

const RID = 'tb_merit';
const APPROVED = { version: 1, levels: ['base', 'ascenso', 'cumbre'], min_ratings: 10, cumbre_needs_ratings: true,
  targets: { ascenso: { orders_min: 30, rating_min: 4.2, accept: { p90_s: 600 }, paused_max_s: 14400 },
             cumbre: { orders_min: 30, rating_min: 4.5, accept: { median_s: 120, p90_s: 300 }, paused_max_s: 7200 } },
  benefits: { ascenso: { badge: false, app_section: false, ranking_signal: true, priority_support: false, free_anuncio_week: false }, cumbre: { badge: true, app_section: true, ranking_signal: true, priority_support: true, free_anuncio_week: true } } };
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const HOURS = Object.fromEntries(DAYS.map((k) => [k, { open: true, start: '11:00', end: '21:00' }]));
const IDENT = { name: 'Merit', display_name: 'Merit', location_name: 'Centro', address_line: 'x', hub_lat: 14.1, hub_lng: -87.2, active: true, phone: '+50400000000', whatsapp_instance: 'inst_m', brand_id: 'tb_brand', hours: HOURS, version: 1, delivery_radius_km: 6 };
const hn = (y, mo, d, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h + 6, mi);

// the world (r5): November 2026 orders through the REAL intake + lifecycle + fulfilment writers (test/_partA-world.js, the ONE shared
// part-A lifter); part A's REAL producer closes EVERY day of November (the per-day proof); the REAL stats rollup reads the SAME orders;
// a 90-minute pause on Nov 10 through the REAL control txn; the branch onboarded before November (eligible); the config through its
// REAL Sherpa-admin writer. `accept` = seconds from new to preparing for every order (all inside Cumbre's 120 s median / 300 s p90).
async function world({ orders = 32, config = APPROVED, onboardedAt = '2026-10-01', accept = 60, closeNov = true, ratings = { sum: 470, count: 100 }, statsTo = '2026-12-01' } = {}) {
  const db = W.fakeDb();
  db.set(`restaurants/${RID}/identity`, { ...IDENT, ...(onboardedAt ? { onboarded_at: onboardedAt } : {}) });
  db.set('platform_admins/uAdmin', true);
  for (let i = 0; i < orders; i += 1) {
    await W.order(db, { rid: RID, created: hn(2026, 11, 2 + (i % 20), 13), steps: [['preparing', accept * 1000], ['ready', 10 * W.MIN], ['completed', 15 * W.MIN]] });
  }
  if (closeNov) await W.closeDays(db, RID, N.datesBetween('2026-11-01', '2026-12-01'));
  const fs = makeDb();
  await rollup({ fs, rtdb: db }, statsTo);
  let node = null; let v = 0;
  for (const [at, to] of [[hn(2026, 11, 10, 12), { paused: true }], [hn(2026, 11, 10, 13, 30), { paused: false }]]) { node = OCC.txnCallback({ expectedVersion: v, to, opId: `op${v + 1}`, actor: 'Ana', principal: 'owner', reason: 'r', timestamp: at })(node); v += 1; }
  db.set(`order_control/${RID}`, node);
  // TODO-3A-PRODUCER: hand-seeded in 3a's documented shape (PLAN-3a-merit-ratings-month-r0 §2.1) until 3a's producer lands; the release
  // guard (merit/release-todo.guard.test.js) fails while this token remains (advisor 11-23, condition 2)
  if (ratings) db.set(`stats_agg/${RID}/merit_ratings_month/2026-11`, { ...ratings, as_of: hn(2026, 12, 1, 4, 30) });
  if (config) {   // the config through its REAL writer (the Sherpa-admin setMeritConfig)
    const r = await require('../merit/config-admin').setMeritConfigCore({ db, verifyIdToken: async () => ({ uid: 'uAdmin' }) },
      { method: 'POST', body: { expected_version: config.version - 1, config }, get: (h) => (h.toLowerCase() === 'authorization' ? 'Bearer a' : undefined) });
    assert.strictEqual(r.status, 200, `premise: the admin wrote the config ${JSON.stringify(r.body)}`);
  }
  return { fs, rtdb: db };
}
// the REAL stats rollup over the world's orders, through `to` (INCLUSIVE, stats-job range mode) — a later call with a later `to` is the rollup's own repair
async function rollup(w, to = '2026-12-01') {
  const keyer = makeCustomerKeyer('s'.repeat(40));
  await J.runStatsRollup({ rtdb: makeRtdb(w.rtdb.get('orders') || {}), fsdb: w.fs, keyer, listRestaurants: async () => [RID], log: () => {} }, { nowMs: hn(2026, 12, 2, 4), mode: 'range', from: '2026-10-25', to, commit: true });
}
const nightly = (w, nowMs, o = {}) => N.runMeritNightly({ rtdb: w.rtdb, fs: w.fs, nowMs, listRestaurants: async () => [RID], log: o.log || quiet, ...(o.getIdentity ? { getIdentity: o.getIdentity } : {}) });


module.exports = { RID, APPROVED, HOURS, IDENT, hn, world, nightly, rollup };
