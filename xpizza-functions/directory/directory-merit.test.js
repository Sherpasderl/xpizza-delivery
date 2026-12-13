'use strict';
// MERIT REWARDS in the directory (PLAN-merit-rewards-r4 §2.1, §2.2, §4) — from the REAL writer (the merit nightly over the real-producer
// world, test/_merit-seed.js) through the REAL reader (merit/rewards-serve meritRewardsOf, catalog/serve-memo):
//   DM-PARTITION   rows with ranking_signal first, each bucket in reg.ids order; per-row merit { badge?, section? } only when on
//   DM-RANK-ONLY   a level with ranking only (no badge / section) moves the row and carries NO merit key
//   DM-ETAG        a badge change changes the ETag; a projection change the public body does not show (computed_at) does not
//   DM-COLD-FAIL   unreadable with no last good ⇒ no merit keys, plain reg.ids order, complete: false (never stored / 304'd)
//   DM-STALE       a failed refresh within stale max serves the last good; beyond it ⇒ DM-COLD-FAIL's body
//   DM-MALFORMED   a malformed node for one rid is absent for that rid; the others are served
//   DM-FAIL-TTL    a cached failure (no last good) answers at once for FAIL_TTL_MS; past it, one new read
//   DM-COLD-AWAIT  a cold instance awaits its ONE bounded read (the first body already carries merit; no partial cold start)
// Run: node directory/directory-merit.test.js
const assert = require('assert');
const D = require('./directory');
const PC = require('./platform-config');
const SCHED = require('../scheduled-orders');
const MS = require('../merit/rewards-serve');
const SEED = require('../test/_merit-seed');
const { RID, hn, world, nightly } = SEED;

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const IDS = ['tb_a', RID, 'tb_b'];
const H7 = Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((d) => [d, { open: true, start: '11:00', end: '21:30' }]));
const IDENT = (rid) => ({ name: rid, display_name: rid, location_name: 'Centro', address_line: 'x', hub_lat: 14.1, hub_lng: -87.2, active: true, brand_id: 'xb', version: 1 });
const DEC2 = hn(2026, 12, 2, 5, 30);
const NOW0 = hn(2026, 12, 2, 12);
const quiet = { warn() {} };

// the directory's deps: stubbed rows, the REAL merit reader over `rtdb` with its own memo (seams: memo / inflight / now / read)
function depsOf(rtdb, seams = {}) {
  const memo = new Map(); const inflight = new Map(); let now = NOW0;
  const mdeps = { rtdb, memo, inflight, now: () => now, log: quiet, ...seams };
  return {
    clock: { set: (t) => { now = t; } }, mdeps,
    deps: {
      readRegistry: async () => ({ ok: true, ids: IDS }),
      readPlatform: async () => PC.pickPlatform({ city_label: 'Tegucigalpa' }),
      activity: async (rid) => ({ active: true, source: 'fresh', identity: IDENT(rid) }),
      loadSchedule: async () => ({ valid: true, hours: H7, cfg: SCHED.resolveCfg(), source: 'fresh' }),
      readPresentation: async () => null,
      pricingView: async () => ({ fee: { state: 'none' }, promo: null, coverage_km: 5 }),
      merit: () => MS.meritRewardsOf(mdeps),
    },
  };
}
const order = (b) => b.restaurants.map((r) => r.restaurant_id);
const merits = (b) => Object.fromEntries(b.restaurants.filter((r) => r.merit !== undefined).map((r) => [r.restaurant_id, r.merit]));
const cumbreWorld = async (opts) => { const w = await world(opts); await nightly(w, DEC2); return w; };

(async () => {
  await cell('DM-PARTITION: the ranked row first, the rest in reg.ids order; merit { badge, section } on that row only', async (L) => {
    const w = await cumbreWorld(); assert.strictEqual(w.rtdb.get(`merit_rewards/by_rid/${RID}`).level, 'cumbre', 'premise: the nightly wrote the node');
    const { deps } = depsOf(w.rtdb); const r = await D.buildDirectory(deps);
    assert.deepStrictEqual([r.status, r.body.complete, order(r.body)], [200, true, [RID, 'tb_a', 'tb_b']], `🔴 DM-PARTITION: ${JSON.stringify(order(r.body))}`);   // kills_with: dm-no-partition
    assert.deepStrictEqual(merits(r.body), { [RID]: { badge: true, section: true } }, `🔴 DM-PARTITION: merit keys ${JSON.stringify(merits(r.body))}`);   // kills_with: dm-merit-always
  });
  await cell('DM-RANK-ONLY: ranking without badge / section ⇒ the row moves, NO merit key', async (L) => {
    const cfg = { ...SEED.APPROVED, benefits: { ...SEED.APPROVED.benefits, cumbre: { ...SEED.APPROVED.benefits.ascenso } } };
    const w = await cumbreWorld({ config: cfg }); const { deps } = depsOf(w.rtdb); const r = await D.buildDirectory(deps);
    assert.deepStrictEqual([order(r.body), merits(r.body)], [[RID, 'tb_a', 'tb_b'], {}], `🔴 DM-RANK-ONLY: ${JSON.stringify([order(r.body), merits(r.body)])}`);
    assert.ok(!('merit' in r.body.restaurants[0]), '🔴 DM-RANK-ONLY: absent-when-off (no empty object)');
  });
  await cell('DM-ETAG: a badge change changes the ETag; a computed_at-only change keeps it', async (L) => {
    const w = await cumbreWorld(); const a = depsOf(w.rtdb); const e1 = D.etagOf((await D.buildDirectory(a.deps)).body);
    w.rtdb.set(`merit_rewards/by_rid/${RID}/computed_at`, DEC2 + 1);
    const e2 = D.etagOf((await D.buildDirectory(depsOf(w.rtdb).deps)).body);
    assert.strictEqual(e2, e1, '🔴 DM-ETAG: a projection change the body does not show keeps the ETag');
    w.rtdb.set(`merit_rewards/by_rid/${RID}/badge`, false);
    const e3 = D.etagOf((await D.buildDirectory(depsOf(w.rtdb).deps)).body);
    assert.notStrictEqual(e3, e1, '🔴 DM-ETAG: a badge change changes the ETag');
  });
  await cell('DM-COLD-FAIL: unreadable with no last good ⇒ no merit keys, reg.ids order, complete: false', async (L) => {
    const w = await cumbreWorld(); const { deps } = depsOf(w.rtdb, { read: async () => { throw new Error('down'); } });
    const r = await D.buildDirectory(deps);
    assert.deepStrictEqual([r.body.complete, order(r.body), merits(r.body)], [false, IDS, {}], `🔴 DM-COLD-FAIL: ${JSON.stringify([r.body.complete, order(r.body)])}`);   // kills_with: dm-fail-complete
  });
  await cell('DM-STALE: a failed refresh within stale max serves the last good; beyond it ⇒ the plain partial body', async (L) => {
    const w = await cumbreWorld(); let down = false;
    const t = depsOf(w.rtdb, { read: async () => { if (down) throw new Error('down'); return MS._readRoot({ rtdb: w.rtdb, log: quiet }); } });
    assert.deepStrictEqual(order((await D.buildDirectory(t.deps)).body), [RID, 'tb_a', 'tb_b'], 'premise: warm');
    down = true; t.clock.set(NOW0 + MS.OK_TTL_MS + 1000);
    await D.buildDirectory(t.deps); await Promise.all([...t.mdeps.inflight.values()]);   // the failed refresh lands
    const r = await D.buildDirectory(t.deps);
    assert.deepStrictEqual([r.body.complete, order(r.body)], [true, [RID, 'tb_a', 'tb_b']], '🔴 DM-STALE: the last good within stale max');
    t.clock.set(NOW0 + MS.OK_TTL_MS + MS.STALE_MAX_MS + 1000);
    const r2 = await D.buildDirectory(t.deps);
    assert.deepStrictEqual([r2.body.complete, order(r2.body), merits(r2.body)], [false, IDS, {}], '🔴 DM-STALE: beyond stale max ⇒ plain + partial');   // kills_with: dm-stale-forever
  });
  await cell('DM-MALFORMED: a malformed node is absent for its rid; the others are served', async (L) => {
    const w = await cumbreWorld(); w.rtdb.set('merit_rewards/by_rid/tb_a', { level: 'cumbre', badge: 'yes', app_section: true, ranking_signal: true });
    const warns = []; const { deps } = depsOf(w.rtdb, { log: { warn: (c, j) => warns.push([c, JSON.parse(j)]) } });
    const r = await D.buildDirectory(deps);
    assert.deepStrictEqual([r.body.complete, order(r.body), merits(r.body)], [true, [RID, 'tb_a', 'tb_b'], { [RID]: { badge: true, section: true } }], `🔴 DM-MALFORMED: ${JSON.stringify(order(r.body))}`);
    assert.deepStrictEqual(warns, [['merit_rewards_malformed', { rid: 'tb_a', code: 'malformed' }]], '🔴 DM-MALFORMED: logged by code, once per read');
  });
  await cell('DM-COLD-AWAIT: the FIRST build of a cold instance already carries merit (one bounded read, coalesced)', async (L) => {
    const w = await cumbreWorld(); let reads = 0;
    const { deps } = depsOf(w.rtdb, { read: async () => { reads += 1; return MS._readRoot({ rtdb: w.rtdb, log: quiet }); } });
    const [r1, r2] = await Promise.all([D.buildDirectory(deps), D.buildDirectory(deps)]);
    assert.deepStrictEqual([order(r1.body), order(r2.body), r1.body.complete, reads], [[RID, 'tb_a', 'tb_b'], [RID, 'tb_a', 'tb_b'], true, 1], `🔴 DM-COLD-AWAIT: reads=${reads}`);   // kills_with: dm-cold-no-await
  });
  await cell('DM-FAIL-TTL (Codex #811 #5): during an outage a cached failure answers at once for FAIL_TTL — no new read per request', async (L) => {
    const w = await cumbreWorld(); let reads = 0;
    const t = depsOf(w.rtdb, { read: async () => { reads += 1; throw new Error('down'); } });
    const r1 = await D.buildDirectory(t.deps); const r2 = await D.buildDirectory(t.deps);
    assert.deepStrictEqual([r1.body.complete, r2.body.complete, reads], [false, false, 1], `🔴 DM-FAIL-TTL: reads=${reads}`);   // kills_with: dm-fail-reread
    t.clock.set(NOW0 + MS.FAIL_TTL_MS + 1000);
    await D.buildDirectory(t.deps); await Promise.all([...t.mdeps.inflight.values()]);
    assert.strictEqual(reads, 2, 'past FAIL_TTL the next request reads again');
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`directory-merit: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
