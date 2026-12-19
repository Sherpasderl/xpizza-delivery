'use strict';
// MERIT D + E (PLAN-merit-server-r0 §4–5; rebased PLAN-5f-merit-rebase r4/r5) — the nightly and getMerchantLevel end to end over REAL
// writers (test/_merit-seed.js on test/_partA-world.js): orders through the real intake + lifecycle + fulfilment, part A's real producer
// closing every day, the real stats rollup, the real order_control txn, the config through its real writer, the authorization by the
// REAL authorizeCatalogEdit. The month-scoped ratings come from REAL customer ratings tallied by part A's REAL producer (3a ratings-month).
// Run: node merit/merit-flow.test.js
const assert = require('assert');
const { createFakeDb } = require('../merchant/_fake-db');
const { authorizeCatalogEdit } = require('../catalog/catalog-edit-auth');
const RD = require('./level-read');
const N = require('./nightly');
const W = require('../test/_partA-world');
let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }

const { RID, hn, world, nightly, rollup } = require('../test/_merit-seed');
const legacyBrand = { name: RID, active: true, locations: { [RID]: 'member' }, activation: { state: 'legacy', since: 1 } };
const MEMBERS = createFakeDb({ brand_members: { [RID]: { owners: { uOwner: { granted_at: 1, granted_by: 'x' } } } }, brands: { [RID]: legacyBrand }, restaurants: { [RID]: { kitchen_staff: { uStaff: true } } } });
const verifyIdToken = async (t) => ({ owner: { uid: 'uOwner' }, staff: { uid: 'uStaff' }, stranger: { uid: 'uX' } }[t] || (() => { throw new Error('bad'); })());
const read = (w, nowMs = hn(2026, 12, 15, 10), { body = { rid: RID }, token = 'owner', method = 'POST', rtdb = w.rtdb } = {}) => {
  const req = { method, body, get: (h) => (h.toLowerCase() === 'authorization' ? `Bearer ${token}` : undefined) };
  return RD.getMerchantLevelCore({ rtdb, authorize: (rid) => authorizeCatalogEdit({ db: MEMBERS, verifyIdToken }, req, rid), now: () => nowMs, log: { warn() {} } }, req);
};
const DEC2 = hn(2026, 12, 2, 5, 30); const DEC3 = hn(2026, 12, 3, 5, 30);
const doc = (w) => w.rtdb.get(`merit/current/by_rid/${RID}`) ?? null;   // the part-A db model answers undefined for an absent path

(async () => {
  await cell('MF-READ-AUTH: authorization BEFORE any read — a stranger / kitchen staff / a bad rid / a GET read nothing', async (L) => {
    const w = await world(); await nightly(w, hn(2026, 12, 15, 5, 30)); const log = [];   // a fresh MTD: the non-vacuity read is not degraded
    const spy = { ref: (p) => { log.push(p); return w.rtdb.ref(p); } };
    assert.deepStrictEqual([(await read(w, undefined, { token: 'stranger', rtdb: spy })).status, log.length], [403, 0], `${L}: stranger`);
    // G7a A1 (OWNER 2026-12-12, P2-13 = A): kitchen staff are refused AT the catalog front door (not_authorized), no longer admitted
    // and then refused by stats.read (not_owner) — still before any read, which is this cell's claim
    assert.deepStrictEqual([(await read(w, undefined, { token: 'staff', rtdb: spy })).body.error, log.length], ['not_authorized', 0], `${L}: staff`);
    assert.deepStrictEqual([(await read(w, undefined, { body: { rid: 'BAD RID!' }, rtdb: spy })).body.error, log.length], ['bad_restaurant_id', 0], `${L}: bad rid`);
    assert.deepStrictEqual([(await read(w, undefined, { method: 'GET', rtdb: spy })).status, log.length], [405, 0], `${L}: GET`);
    assert.strictEqual((await read(w, undefined, { rtdb: spy })).status, 200, `${L}: non-vacuity`); assert.ok(log.length > 0, L);
  });
  await cell('MR-PUBLISH: on Dec 2 November\'s level is published from complete inputs and read back, labelled with its month', async (L) => {
    const w = await world();
    const r = await nightly(w, DEC2);
    assert.deepStrictEqual([r.published, r.skipped], [[RID], []], `🔴 MR-PUBLISH: ${JSON.stringify(r)}`);
    assert.deepStrictEqual([doc(w).month, doc(w).level, doc(w).rev], ['2026-11', 'cumbre', 1], `🔴 MR-PUBLISH: ${JSON.stringify(doc(w))}`);
    assert.deepStrictEqual((await read(w)).body.level, { current: 'cumbre', computed_from_month: '2026-11', first_compute_date: null }, '🔴 MR-PUBLISH: the read');
  });
  await cell('MR-SAME: identical inputs the next night ⇒ zero writes (rev and as_of unchanged); a new config_version ⇒ exactly one write', async (L) => {
    const w = await world(); await nightly(w, DEC2); const d1 = doc(w);
    const r = await nightly(w, DEC3);
    assert.deepStrictEqual([r.published, doc(w)], [[], d1], '🔴 MR-SAME: an unchanged night writes nothing');
    const cfg = { ...require('../test/_merit-seed').APPROVED, version: 2 };
    const s = await require('./config-admin').setMeritConfigCore({ db: w.rtdb, verifyIdToken: async () => ({ uid: 'uAdmin' }) }, { method: 'POST', body: { expected_version: 1, config: cfg }, get: () => 'Bearer a' });
    assert.strictEqual(s.status, 200, L);
    await nightly(w, hn(2026, 12, 4, 5, 30));
    assert.deepStrictEqual([doc(w).rev, doc(w).config_version, doc(w).level], [2, 2, 'cumbre'], '🔴 MR-SAME: a config republish is one write');
    const wp = await world({ ratings: Array(5).fill(4) });   // insufficient ratings (5 < min_ratings): an objective with value null (RTDB prunes it)
    await nightly(wp, DEC2); const p1 = doc(wp);
    await nightly(wp, DEC3);
    assert.deepStrictEqual([p1.level, doc(wp)], ['ascenso', p1], '🔴 MR-SAME: a partial / insufficient month (pruned nulls) is unchanged — no nightly churn');
  });
  await cell('MR-LATE: a stats day missing on Dec 2 ⇒ the rid is SKIPPED; the rollup\'s own repair ⇒ the next night publishes', async (L) => {
    const w = await world({ statsTo: '2026-11-29' });   // Nov 30 not rolled up yet
    const r1 = await nightly(w, DEC2);
    assert.deepStrictEqual([r1.published, r1.skipped, doc(w)], [[], [RID], null], `🔴 MR-LATE: ${JSON.stringify(r1)}`);
    await rollup(w, '2026-12-01');
    const r2 = await nightly(w, DEC3);
    assert.deepStrictEqual([r2.published, doc(w) && doc(w).level], [[RID], 'cumbre'], `🔴 MR-LATE: ${JSON.stringify(r2)}`);
  });
  await cell('MR-SKIP-PENDING: a stats day of November still in pending_repair ⇒ SKIP (the rollup has not finished it)', async (L) => {
    const w = await world(); const SS = require('../stats/stats-store');
    await SS.metaRef(w.fs, RID).set({ ...(await SS.readMeta(w.fs, RID)), pending_repair: ['2026-11-28'] });
    assert.deepStrictEqual([(await nightly(w, DEC2)).skipped, doc(w)], [[RID], null], '🔴 MR-SKIP-PENDING');
  });
  await cell('MR-KEEP-ON-ERROR: an identity-read or MTD failure never disturbs the published level', async (L) => {
    const w = await world(); await nightly(w, DEC2); const before = doc(w);
    const failing = (bad) => ({ ref: (p) => (bad(p) ? { once: async () => { throw new Error('down'); }, set: async () => { throw new Error('down'); }, transaction: async () => { throw new Error('down'); } } : w.rtdb.ref(p)) });
    const r1 = await N.runMeritNightly({ rtdb: failing((p) => p.endsWith('/identity/onboarded_at')), fs: w.fs, nowMs: DEC3, listRestaurants: async () => [RID], log: { warn() {}, log() {}, error() {} } });
    assert.deepStrictEqual([r1.skipped, doc(w)], [[RID], before], '🔴 MR-KEEP-ON-ERROR: the identity read failed ⇒ skipped, level preserved');
    const r2 = await N.runMeritNightly({ rtdb: failing((p) => p.startsWith('merit_mtd/')), fs: w.fs, nowMs: DEC3, listRestaurants: async () => [RID], log: { warn() {}, log() {}, error() {} } });
    assert.deepStrictEqual([r2.mtd, r2.skipped, doc(w)], [0, [], before], '🔴 MR-KEEP-ON-ERROR: the MTD write failed ⇒ the level still evaluated and unchanged');
  });
  await cell('MR-SKIP-ACCEPT: a November day part A never closed (or a pre-merit bucket) ⇒ SKIP; a proven day with no samples is fine', async (L) => {
    const w = await world({ closeNov: false });
    await W.closeDays(w.rtdb, RID, N.datesBetween('2026-11-01', '2026-11-30'));   // Nov 30 never closed
    assert.deepStrictEqual((await nightly(w, DEC2)).skipped, [RID], '🔴 MR-SKIP-ACCEPT: an unproven day');
    const w2 = await world();
    w2.rtdb.set(`stats_buckets/${RID}/2026-11-25`, { v: 1, orders: 0, dish: {} });   // a pre-merit bucket: no .merit
    assert.deepStrictEqual((await nightly(w2, DEC2)).skipped, [RID], '🔴 MR-SKIP-ACCEPT: a pre-merit bucket');
  });
  await cell('MR-SKIP-RATINGS: the month tally absent, or not complete (as_of inside November) ⇒ SKIP', async (L) => {
    const w = await world(); w.rtdb.set(`stats_agg/${RID}/merit_ratings_month/2026-11`, null);   // the producer's November tally never landed (injected)
    assert.deepStrictEqual((await nightly(w, DEC2)).skipped, [RID], '🔴 MR-SKIP-RATINGS: absent');
    const w2 = await world();
    w2.rtdb.set(`stats_agg/${RID}/merit_ratings_month/2026-11/as_of`, hn(2026, 11, 30, 4, 30));   // only the Nov 30 run landed: part A failed on the 1st
    assert.deepStrictEqual((await nightly(w2, DEC2)).skipped, [RID], '🔴 MR-SKIP-RATINGS: incomplete');
  });
  await cell('MR-SKIP-HOURS: a CACHED identity (the fresh read failed) or a failed read ⇒ SKIP', async (L) => {
    const w = await world(); const id = w.rtdb.get(`restaurants/${RID}/identity`);
    assert.deepStrictEqual((await nightly(w, DEC2, { getIdentity: async () => ({ ...id, _source: 'cache' }) })).skipped, [RID], '🔴 MR-SKIP-HOURS: cached');
    assert.deepStrictEqual((await nightly(w, DEC2, { getIdentity: async () => { throw Object.assign(new Error('x'), { statusCode: 503 }); } })).skipped, [RID], '🔴 MR-SKIP-HOURS: unavailable');
    assert.strictEqual(doc(w), null, '🔴 MR-SKIP-HOURS: nothing written');
  });
  await cell('MR-SKIP-CONFIG: an invalid / absent config ⇒ the whole run writes nothing', async (L) => {
    const w = await world({ config: null });
    assert.deepStrictEqual([(await nightly(w, DEC2)).skipped, doc(w)], ['config_unavailable', null], '🔴 MR-SKIP-CONFIG');
  });
  await cell('MR-ZERO-VS-UNAVAILABLE: a SUCCESSFUL 0/0 ratings tally is evaluated (Ascenso, never Cumbre); an absent one is skipped', async (L) => {
    const w = await world({ ratings: [] });   // no rating at all: the REAL producer writes a genuine 0/0
    assert.deepStrictEqual([(await nightly(w, DEC2)).published, doc(w).level], [[RID], 'ascenso'], '🔴 MR-ZERO-VS-UNAVAILABLE: zero ratings');
    const w2 = await world(); w2.rtdb.set(`stats_agg/${RID}/merit_ratings_month/2026-11`, null);   // absent (injected)
    assert.deepStrictEqual([(await nightly(w2, DEC2)).skipped, doc(w2)], [[RID], null], '🔴 MR-ZERO-VS-UNAVAILABLE: unavailable ratings');
  });
  await cell('MR-ZERO: zero fulfilled orders in November ⇒ a doc WITHOUT a level (rule 5); the read says «no level»', async (L) => {
    const w = await world({ orders: 0 });
    await nightly(w, DEC2);
    assert.ok(doc(w) && doc(w).level === undefined && doc(w).month === '2026-11', `🔴 MR-ZERO: ${JSON.stringify(doc(w))}`);
    assert.strictEqual((await read(w)).body.level.current, null, '🔴 MR-ZERO: the read');
  });
  await cell('MR-ONBOARD: onboarded mid-November ⇒ no level for November, first_compute_date = the 1st after the first full month; unstamped ⇒ null', async (L) => {
    const w = await world({ onboardedAt: '2026-11-15' });
    await nightly(w, DEC2);
    assert.strictEqual(doc(w).level, undefined, '🔴 MR-ONBOARD: ineligible ⇒ no level');
    assert.deepStrictEqual((await read(w)).body.level, { current: null, computed_from_month: null, first_compute_date: '2027-01-01' }, '🔴 MR-ONBOARD: the date');
    const wn = await world({ onboardedAt: '2026-11-15' }); await nightly(wn, hn(2026, 11, 20, 5, 30));   // its own fresh MTD: not a degraded read
    assert.strictEqual((await read(wn, hn(2026, 11, 20, 10))).body.level.first_compute_date, '2027-01-01', '🔴 MR-ONBOARD: read in the onboarding month — December is the first FULL month');
    // Codex #280: ON the promised day (before its run) and after skipped runs later that month, the date stays the promised day
    const wj = await world({ onboardedAt: '2026-11-15' }); await nightly(wj, hn(2027, 1, 1, 3));   // a skipped Jan-1 run (no December data)
    const j1 = await read(wj, hn(2027, 1, 1, 4));
    assert.deepStrictEqual([j1.status, j1.body.degraded, j1.body.level.first_compute_date], [200, undefined, '2027-01-01'], '🔴 MR-ONBOARD: on the promised day it never slips (and the empty 1st-of-month MTD is not degraded)');
    await nightly(wj, hn(2027, 1, 9, 5, 30));
    assert.strictEqual((await read(wj, hn(2027, 1, 9, 10))).body.level.first_compute_date, '2027-01-01', '🔴 MR-ONBOARD: after skipped runs in the promised month');
    await nightly(wj, hn(2027, 2, 3, 5, 30));
    assert.strictEqual((await read(wj, hn(2027, 2, 3, 10))).body.level.first_compute_date, '2027-02-01', '🔴 MR-ONBOARD: the promised month passed ⇒ this month\'s 1st');
    const w1 = await world({ onboardedAt: '2026-11-01' }); await nightly(w1, DEC2);
    assert.strictEqual(doc(w1).level, 'cumbre', '🔴 MR-ONBOARD: onboarded on the 1st ⇒ eligible');
    const w2 = await world({ onboardedAt: null }); await nightly(w2, DEC2);
    assert.deepStrictEqual((await read(w2)).body.level, { current: null, computed_from_month: null, first_compute_date: null }, '🔴 MR-ONBOARD: unstamped');
  });
  await cell('MR-READ-LATEST / -BOUND / -ELIG: the latest level shows with its month within 2 months; older ⇒ «no level»; ineligible ⇒ «no level»', async (L) => {
    const w = await world(); await nightly(w, DEC2); await nightly(w, hn(2026, 12, 15, 5, 30));   // a fresh December MTD
    w.rtdb.set(`restaurants/${RID}/identity/onboarded_at`, '2026-11-20');
    assert.strictEqual((await read(w)).body.level.current, null, '🔴 MR-READ-ELIG: ineligible for the doc\'s month');
    w.rtdb.set(`restaurants/${RID}/identity/onboarded_at`, '2026-10-01');
    await nightly(w, hn(2027, 1, 5, 5, 30));   // December's inputs are unavailable ⇒ SKIPPED (the doc stays November's); a fresh MTD
    assert.strictEqual((await read(w, hn(2027, 1, 5, 10))).body.level.current, 'cumbre', '🔴 MR-READ-LATEST: after a skipped run, the latest level shows');
    await nightly(w, hn(2027, 2, 3, 5, 30));
    assert.strictEqual((await read(w, hn(2027, 2, 3, 10))).body.level.current, null, '🔴 MR-READ-BOUND: a doc three months old');
  });
  await cell('MR-READ-DEGRADED: a config / MTD failure never hides the level (200, progress: null); a level-read failure is 503', async (L) => {
    const w = await world(); await nightly(w, DEC2);
    w.rtdb.set('platform_config/merit', null);
    const r = await read(w);
    assert.deepStrictEqual([r.status, r.body.level.current, r.body.progress, r.body.degraded, 'levels' in r.body], [200, 'cumbre', null, ['progress'], false], '🔴 MR-READ-DEGRADED: config');
    const w2 = await world(); await nightly(w2, DEC2);
    const first = await read(w2, hn(2027, 1, 1, 3));   // the 1st before the run: the MTD is still December's
    assert.deepStrictEqual([first.status, first.body.degraded, first.body.level.current], [200, ['progress'], 'cumbre'], '🔴 MR-READ-DEGRADED: a stale MTD month (the 1st before the run) still shows the level');
    const broken = { ref: (p) => (p.startsWith('merit/current') ? { once: async () => { throw new Error('down'); } } : w2.rtdb.ref(p)) };
    assert.strictEqual((await read(w2, undefined, { rtdb: broken })).status, 503, '🔴 MR-READ-DEGRADED: the level itself unknown');
    // Codex #282: each read of the read core thrown in turn — the MTD read degrades progress (the level stays); the onboarding identity
    // read is part of the LEVEL (eligibility) ⇒ 503, never a silently ineligible «no level»
    const w3 = await world(); await nightly(w3, DEC2); await nightly(w3, hn(2026, 12, 15, 5, 30));
    const thrown = (pred) => ({ ref: (p) => (pred(p) ? { once: async () => { throw new Error('down'); } } : w3.rtdb.ref(p)) });
    const m = await read(w3, undefined, { rtdb: thrown((p) => p.startsWith('merit_mtd/')) });
    assert.deepStrictEqual([m.status, m.body.level.current, m.body.progress, m.body.degraded], [200, 'cumbre', null, ['progress']], '🔴 MR-READ-DEGRADED: a thrown MTD read keeps the level, progress degraded');
    const i = await read(w3, undefined, { rtdb: thrown((p) => p.endsWith('/identity/onboarded_at')) });
    assert.deepStrictEqual([i.status, i.body.error], [503, 'unavailable'], '🔴 MR-READ-IDENTITY: a thrown onboarding-identity read ⇒ 503 (the level cannot be known)');
  });
  await cell('MR-LEASE: two runs at once ⇒ one publishes, the other is busy and writes nothing; an expired lease is taken; a foreign lease is kept', async (L) => {
    const w = await world();
    const [a, b] = await Promise.all([nightly(w, DEC2), nightly(w, DEC2)]);
    assert.deepStrictEqual([[a, b].filter((x) => x.busy).length, [a, b].filter((x) => x.published && x.published.length).length], [1, 1], `🔴 MR-LEASE: ${JSON.stringify([a, b])}`);
    assert.strictEqual(w.rtdb.get(N.LEASE_PATH) ?? null, null, '🔴 MR-LEASE: released after the run');
    w.rtdb.set(N.LEASE_PATH, { run_id: 'other', started_at: DEC3 - 1000, expires_at: DEC3 + 60000 });
    assert.strictEqual((await nightly(w, DEC3)).busy, true, '🔴 MR-LEASE: a live foreign lease blocks');
    assert.strictEqual(w.rtdb.get(N.LEASE_PATH).run_id, 'other', '🔴 MR-LEASE: … and is never released by another run');
    assert.ok(!(await nightly(w, DEC3 + 120000)).busy, '🔴 MR-LEASE: an expired lease is taken');
    const w2 = await world(); const FOREIGN = { run_id: 'newer', started_at: DEC2, expires_at: DEC2 + 600000 };
    await N.runMeritNightly({ rtdb: w2.rtdb, fs: w2.fs, nowMs: DEC2, log: { warn() {}, log() {}, error() {} },
      listRestaurants: async () => { w2.rtdb.set(N.LEASE_PATH, FOREIGN); return [RID]; } });   // a newer holder took the lease mid-run
    assert.deepStrictEqual(w2.rtdb.get(N.LEASE_PATH), FOREIGN, '🔴 MR-LEASE: a run never releases a lease it no longer holds');
  });
  // ── RW (PLAN-merit-rewards-r4 §1): merit_rewards/by_rid/{rid} — the DISPLAY projection, written by the nightly with merit/current ──
  const SEED = require('../test/_merit-seed');
  const rew = (w) => w.rtdb.get(`merit_rewards/by_rid/${RID}`) ?? null;
  const setCfg = async (w, cfg) => { const r = await require('./config-admin').setMeritConfigCore({ db: w.rtdb, verifyIdToken: async () => ({ uid: 'uAdmin' }) }, { method: 'POST', body: { expected_version: cfg.version - 1, config: cfg }, get: () => 'Bearer a' }); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); };
  await cell('RW-PUBLISH: the published level\'s rewards = its config benefits, stamped with the COMMITTED doc rev, the run\'s config snapshot and clock — merit/current first, then merit_rewards (each one fenced transaction)', async (L) => {
    const w = await world(); const txs = [];
    const spy = { ref: (p) => { const r = w.rtdb.ref(p); return { ...r, transaction: async (...x) => { txs.push(p); return r.transaction(...x); } }; }, get: w.rtdb.get };
    await N.runMeritNightly({ rtdb: spy, fs: w.fs, nowMs: DEC2, listRestaurants: async () => [RID], log: { warn() {}, info() {}, log() {} } });
    assert.deepStrictEqual(rew(w), { level: 'cumbre', month: '2026-11', ...SEED.APPROVED.benefits.cumbre, source_rev: 1, config_version: 1, computed_at: DEC2 }, `🔴 RW-PUBLISH: ${JSON.stringify(rew(w))}`);   // kills_with: rw-benefits-ascenso
    assert.deepStrictEqual(txs.filter((p) => p === 'merit/current' || p === 'merit_rewards'), ['merit/current', 'merit_rewards'], `🔴 RW-PUBLISH: the docs commit first, then the rewards ${JSON.stringify(txs)}`);
    assert.deepStrictEqual([w.rtdb.get('merit/current/fence'), w.rtdb.get('merit_rewards/fence')], [DEC2, DEC2], 'each root carries the run\'s fence');
  });
  await cell('RW-KEYSPACE (brand-literal, advisor 12-13): the fence is NEVER a key of the rid map — each root = { fence, by_rid }, every by_rid key is a restaurant; the directory read sees only restaurants', async (L) => {
    const w = await world(); await nightly(w, DEC2);
    const keys = (p) => Object.keys(w.rtdb.get(p) || {}).sort();
    assert.deepStrictEqual([keys('merit/current'), keys('merit_rewards')], [['by_rid', 'fence'], ['by_rid', 'fence']], `🔴 RW-KEYSPACE: a root holds only its fence and its rid map ${JSON.stringify([keys('merit/current'), keys('merit_rewards')])}`);   // kills_with: rw-fence-in-rids
    assert.deepStrictEqual([keys('merit/current/by_rid'), keys('merit_rewards/by_rid')], [[RID], [RID]], '🔴 RW-KEYSPACE: every rid-map key is a restaurant');
    const warns = []; const rows = await require('./rewards-serve')._readRoot({ rtdb: w.rtdb, log: { warn: (...a) => warns.push(a) } });
    assert.deepStrictEqual([Object.keys(rows), warns], [[RID], []], `🔴 RW-KEYSPACE: the directory read over the REAL nightly output ${JSON.stringify([rows, warns])}`);
  });
  await cell('RW-REPAIR: a crash at the docs transaction writes neither; a crash at the rewards transaction leaves the committed doc and the next run writes rewards FROM it', async (L) => {
    const crashOn = (w, root) => { let boom = true; return { ref: (p) => { const r = w.rtdb.ref(p); return { ...r, transaction: async (...x) => { if (boom && p === root) { boom = false; throw new Error('crash'); } return r.transaction(...x); } }; }, get: w.rtdb.get }; };
    const Q = { warn() {}, info() {}, log() {} };
    const w = await world();
    await N.runMeritNightly({ rtdb: crashOn(w, 'merit/current'), fs: w.fs, nowMs: DEC2, listRestaurants: async () => [RID], log: Q });
    assert.deepStrictEqual([doc(w), rew(w)], [null, null], '🔴 RW-REPAIR: a failed docs commit writes neither');
    const w2 = await world();
    await N.runMeritNightly({ rtdb: crashOn(w2, 'merit_rewards'), fs: w2.fs, nowMs: DEC2, listRestaurants: async () => [RID], log: Q });
    assert.deepStrictEqual([doc(w2).level, rew(w2)], ['cumbre', null], 'premise: the doc committed, its rewards lag');
    await nightly(w2, DEC3);
    assert.deepStrictEqual([rew(w2) && rew(w2).level, rew(w2) && rew(w2).source_rev], ['cumbre', doc(w2).rev], '🔴 RW-REPAIR: the next run writes the rewards from the committed doc');   // kills_with: rw-repair-changed-only
  });
  await cell('RW-SAME + RW-CONFIG: an unchanged night writes no rewards (computed_at kept); a benefits change lands as a REWARDS-ONLY update on the next run', async (L) => {
    const w = await world(); await nightly(w, DEC2); const r1 = rew(w); const d1 = doc(w);
    await nightly(w, DEC3);
    assert.deepStrictEqual(rew(w), r1, '🔴 RW-SAME: no rewards write on an unchanged night');   // kills_with: rw-always-write
    await setCfg(w, { ...SEED.APPROVED, version: 2, benefits: { ...SEED.APPROVED.benefits, cumbre: { ...SEED.APPROVED.benefits.cumbre, badge: false } } });
    const D4 = hn(2026, 12, 4, 5, 30); await nightly(w, D4);
    assert.deepStrictEqual([rew(w).badge, rew(w).config_version, rew(w).computed_at, rew(w).source_rev], [false, 2, D4, doc(w).rev], '🔴 RW-CONFIG: the new config reaches the rewards');
  });
  await cell('RW-EXPIRY: a SKIPPED rid is recomputed from its kept doc — at the 2-month window its level expires and the node is REMOVED', async (L) => {
    const w = await world(); await nightly(w, DEC2); assert.strictEqual(rew(w).level, 'cumbre', 'premise');
    const FEB2 = hn(2027, 2, 2, 5, 30); const r = await nightly(w, FEB2);   // January's inputs are not complete ⇒ SKIP; November is now 3 months back
    assert.deepStrictEqual([r.skipped, doc(w).month], [[RID], '2026-11'], 'premise: skipped, the November doc kept');
    assert.strictEqual(rew(w), null, '🔴 RW-EXPIRY: the expired level\'s rewards node is removed');   // kills_with: rw-skip-no-rewards
  });
  await cell('RW-NONE: no level (onboarded after November) ⇒ no node; an unreadable config ⇒ the run writes NO rewards (the node is kept)', async (L) => {
    const w = await world({ onboardedAt: '2026-11-15' }); await nightly(w, DEC2);
    assert.strictEqual(rew(w), null, '🔴 RW-NONE: no level ⇒ no node');
    const w2 = await world(); await nightly(w2, DEC2); const r1 = rew(w2);
    w2.rtdb.set('platform_config/merit', { broken: true });
    assert.strictEqual((await nightly(w2, DEC3)).skipped, 'config_unavailable', 'premise');
    assert.deepStrictEqual(rew(w2), r1, '🔴 RW-NONE: config unknown ⇒ the node keeps its last value');
  });
  await cell('MR-FENCE (Codex #811 #4): a run that stalls past its lease never overwrites a NEWER run\'s publication (doc or rewards)', async (L) => {
    const w = await world(); const Q = { warn() {}, log() {}, error() {} };
    const NOWB = DEC2 + N.LEASE_TTL_MS + 60000;   // A\'s lease has expired: B takes it
    let stalled = false;
    const runB = async () => {
      const r = await require('./config-admin').setMeritConfigCore({ db: w.rtdb, verifyIdToken: async () => ({ uid: 'uAdmin' }) },
        { method: 'POST', body: { expected_version: 1, config: { ...require('../test/_merit-seed').APPROVED, version: 2 } }, get: (h) => (h.toLowerCase() === 'authorization' ? 'Bearer a' : undefined) });
      assert.strictEqual(r.status, 200, 'premise: config v2 by its real writer');
      const b = await N.runMeritNightly({ rtdb: w.rtdb, fs: w.fs, nowMs: NOWB, listRestaurants: async () => [RID], log: Q });
      assert.ok(!b.busy && doc(w).config_version === 2, `premise: B published under v2 ${JSON.stringify(b)}`);
    };
    // A stalls at its FIRST touch of the published docs (after its inputs and its config v1 were read), while B runs to completion
    const stall = (r, p) => (p.startsWith('merit/current') && !stalled ? { ...r,
      once: async (...x) => { if (!stalled) { stalled = true; await runB(); } return r.once(...x); },
      transaction: async (...x) => { if (!stalled) { stalled = true; await runB(); } return r.transaction(...x); } } : r);
    const rtdbA = { ...w.rtdb, ref: (p = '') => stall(w.rtdb.ref(p), p) };
    await N.runMeritNightly({ rtdb: rtdbA, fs: w.fs, nowMs: DEC2, listRestaurants: async () => [RID], log: Q });
    assert.ok(stalled, 'premise: A stalled at its publication');
    assert.deepStrictEqual([doc(w).config_version, rew(w).config_version], [2, 2], `🔴 MR-FENCE: the stale run overwrote ${JSON.stringify([doc(w), rew(w)])}`);   // kills_with: mr-fence-off
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`merit-flow: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
