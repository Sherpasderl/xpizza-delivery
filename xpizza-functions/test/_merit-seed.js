'use strict';
// MERIT F (PLAN-merit-server-r0 §0 F) — the REAL-WRITER seed for merit cells (5f's and portal-ui's): a branch with a month of fulfilled
// orders through the REAL stats rollup (stats_daily), a pause through the REAL order_control transaction, real branch hours, and the
// merit config through its REAL Sherpa-admin writer. Load it from the lane's ref (the MC_REF pattern): no hand-built facts.
//   const S = require('../test/_merit-seed'); const w = await S.world({ orders: 32 }); await S.nightly(w, nowMs); …
const assert = require('assert');
const { createFakeDb } = require('../merchant/_fake-db');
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

// the world: November 2026 orders (32 fulfilled) through the REAL rollup; a 90-minute pause on Nov 10 through the REAL control txn
async function world({ orders = 32, config = APPROVED } = {}) {
  const keyer = makeCustomerKeyer('s'.repeat(40));
  const od = {};
  for (let i = 0; i < orders; i += 1) { const o = F.deliver(F.pickup(F.cashOrder({ rid: RID, pm: 'cash', now: hn(2026, 11, 2 + (i % 20), 13), phone: `+504 8888-${String(1000 + i)}`, totalCents: 10000 })), hn(2026, 11, 2 + (i % 20), 14)); od[o.order_id] = o; }
  const fs = makeDb();
  await J.runStatsRollup({ rtdb: makeRtdb(od), fsdb: fs, keyer, listRestaurants: async () => [RID], log: () => {} }, { nowMs: hn(2026, 12, 2, 4), mode: 'range', from: '2026-10-25', to: '2026-12-01', commit: true });
  let node = null; let v = 0;
  for (const [at, to] of [[hn(2026, 11, 10, 12), { paused: true }], [hn(2026, 11, 10, 13, 30), { paused: false }]]) { node = OCC.txnCallback({ expectedVersion: v, to, opId: `op${v + 1}`, actor: 'Ana', principal: 'owner', reason: 'r', timestamp: at })(node); v += 1; }
  const rtdb = createFakeDb({ restaurants: { [RID]: { identity: IDENT } }, order_control: { [RID]: node }, platform_admins: { uAdmin: true } });
  if (config) {   // the config through its REAL writer (the Sherpa-admin setMeritConfig)
    const r = await require('../merit/config-admin').setMeritConfigCore({ db: rtdb, verifyIdToken: async () => ({ uid: 'uAdmin' }) },
      { method: 'POST', body: { expected_version: config.version - 1, config }, get: (h) => (h.toLowerCase() === 'authorization' ? 'Bearer a' : undefined) });
    assert.strictEqual(r.status, 200, `premise: the admin wrote the config ${JSON.stringify(r.body)}`);
  }
  return { fs, rtdb };
}
const nightly = (w, nowMs) => N.runMeritNightly({ rtdb: w.rtdb, fs: w.fs, nowMs, listRestaurants: async () => [RID], log: quiet });


module.exports = { RID, APPROVED, HOURS, IDENT, hn, world, nightly };
