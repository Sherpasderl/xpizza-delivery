'use strict';
// MERIT D + E (PLAN-merit-server-r0 §4–5) — the nightly job and getMerchantLevel end to end over REAL writers:
//   stats_daily from the REAL stats rollup (stats-job over real-writer order fixtures), the pause log from the REAL order_control
//   transaction (txnCallback), the branch hours from a real identity (load-schedule), the authorization by the REAL authorizeCatalogEdit.
// 3a's merit facts (PLAN §1 A: stats_agg/{rid}/merit_ratings, stats_buckets/{rid}/{day}/merit/accept_s) have no writer yet: MF-3A-CONTRACT
// seeds the PLANNED shape and is to be re-pointed at 3a's real day close when it lands. Run: node merit/merit-flow.test.js
const assert = require('assert');
const { createFakeDb } = require('../merchant/_fake-db');
const { authorizeCatalogEdit } = require('../catalog/catalog-edit-auth');
const RD = require('./level-read');
let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }

const { RID, hn, world, nightly } = require('../test/_merit-seed');
// the stats read's authorization: a membership double (legacy brand + owner) under the REAL authorizer
const legacyBrand = { name: RID, active: true, locations: { [RID]: 'member' }, activation: { state: 'legacy', since: 1 } };
const MEMBERS = createFakeDb({ brand_members: { [RID]: { owners: { uOwner: { granted_at: 1, granted_by: 'x' } } } }, brands: { [RID]: legacyBrand }, restaurants: { [RID]: { kitchen_staff: { uStaff: true } } } });
const verifyIdToken = async (t) => ({ owner: { uid: 'uOwner' }, staff: { uid: 'uStaff' }, stranger: { uid: 'uX' } }[t] || (() => { throw new Error('bad'); })());
const read = (w, body, token = 'owner', method = 'POST', rtdb = w.rtdb, nowMs = hn(2026, 12, 15, 10)) => {
  const req = { method, body, get: (h) => (h.toLowerCase() === 'authorization' ? `Bearer ${token}` : undefined) };
  return RD.getMerchantLevelCore({ rtdb, authorize: (rid) => authorizeCatalogEdit({ db: MEMBERS, verifyIdToken }, req, rid), now: () => nowMs }, req);
};

(async () => {
  await cell('MF-MTD: a mid-month run writes the month-to-date facts — orders from stats_daily, paused from the log × hours; 3a\'s facts absent ⇒ null', async (L) => {
    const w = await world();
    const r = await nightly(w, hn(2026, 11, 15, 0, 20));
    assert.deepStrictEqual([r.mtd, r.closed], [1, []], L);
    const m = w.rtdb.get(`merit_mtd/${RID}`);
    assert.strictEqual(m.month, '2026-11', L); assert.strictEqual(m.through, '2026-11-14', L);
    assert.strictEqual(m.facts.orders, 25, `${L}: Nov 2–14 fulfilled (Nov 2–13 two a day, Nov 14 one: order i lands on day 2 + i % 20)`);
    assert.strictEqual(m.facts.paused_s, 90 * 60, `${L}: the 90-minute pause, all within hours`);
    assert.ok(m.facts.rating == null && m.facts.accept == null, `${L}: 3a's sources absent ⇒ null (the RTDB drops a null child; the read takes absent as null)`);
  });
  await cell('MF-CLOSE: on the 1st the previous month is closed ONCE (create-if-absent); a re-run is a no-op; no fulfilled order ⇒ no doc', async (L) => {
    const w = await world();
    const r1 = await nightly(w, hn(2026, 12, 1, 0, 20));
    assert.deepStrictEqual(r1.closed, [RID], L);
    const doc = w.rtdb.get(`merit_levels/${RID}/2026-11`);
    assert.strictEqual(doc.level, 'base', `${L}: no accept facts yet ⇒ Ascenso not reached (never a guess)`);
    assert.deepStrictEqual(doc.objectives.map((o) => [o.id, o.value, o.met]), [['orders', 32, true], ['rating', null, false], ['accept', null, false], ['paused', 5400, true]], L);
    const r2 = await nightly(w, hn(2026, 12, 1, 3, 0));
    assert.deepStrictEqual(r2.closed, [], `${L}: re-run`); assert.strictEqual(w.rtdb.get(`merit_levels/${RID}/2026-11`).computed_at, doc.computed_at, `${L}: never rewritten`);
    const z = await world({ orders: 0 });
    assert.deepStrictEqual((await nightly(z, hn(2026, 12, 1, 0, 20))).closed, [], `${L}: no orders`);
    assert.strictEqual(z.rtdb.get(`merit_levels/${RID}/2026-11`), null, L);
  });
  await cell('MF-CONFIG-ABSENT: no valid config ⇒ the job writes nothing, the read answers 503 unavailable', async (L) => {
    const w = await world({ config: null });
    assert.deepStrictEqual(await nightly(w, hn(2026, 11, 15)), { skipped: 'config_unavailable' }, L);
    assert.strictEqual(w.rtdb.get(`merit_mtd/${RID}`), null, L);
    const r = await read(w, { rid: RID });
    assert.deepStrictEqual([r.status, r.body.error], [503, 'unavailable'], L);
  });
  await cell('MF-READ-AUTH: authorization BEFORE any read — a stranger / kitchen staff / a bad rid / a GET read nothing', async (L) => {
    const w = await world(); const log = [];
    const spy = { ref: (p) => { log.push(p); return w.rtdb.ref(p); } };
    assert.deepStrictEqual([(await read(w, { rid: RID }, 'stranger', 'POST', spy)).status, log.length], [403, 0], `${L}: stranger`);
    assert.deepStrictEqual([(await read(w, { rid: RID }, 'staff', 'POST', spy)).body.error, log.length], ['not_owner', 0], `${L}: staff`);
    assert.deepStrictEqual([(await read(w, { rid: 'BAD RID!' }, 'owner', 'POST', spy)).body.error, log.length], ['bad_restaurant_id', 0], `${L}: bad rid`);
    assert.deepStrictEqual([(await read(w, { rid: RID }, 'owner', 'GET', spy)).status, log.length], [405, 0], `${L}: GET`);
    assert.strictEqual((await read(w, { rid: RID }, 'owner', 'POST', spy)).status, 200, `${L}: non-vacuity`); assert.ok(log.length > 0, L);
  });
  await cell('MF-READ-SHAPE: no level yet ⇒ current null + first_compute_date; after the close ⇒ that month\'s level, this month toward the next', async (L) => {
    const w = await world();
    await nightly(w, hn(2026, 11, 15, 0, 20));
    const a = (await read(w, { rid: RID }, 'owner', 'POST', w.rtdb, hn(2026, 11, 15, 10))).body;
    assert.deepStrictEqual([a.month, a.today, a.days_left, a.config_version], ['2026-11', '2026-11-15', 15, 1], L);
    assert.deepStrictEqual(a.level, { current: null, computed_from_month: null, first_compute_date: '2026-12-01' }, L);
    assert.deepStrictEqual(a.next, { level: 'ascenso', met: 1, of: 4 }, `${L}: 25 orders pending, paused met`);
    assert.deepStrictEqual(a.objectives.map((o) => [o.id, o.status]), [['orders', 'pending'], ['rating', 'no_data'], ['accept', 'no_data'], ['paused', 'met']], L);
    await nightly(w, hn(2026, 12, 1, 0, 20));
    const b = (await read(w, { rid: RID })).body;
    assert.deepStrictEqual(b.level, { current: 'base', computed_from_month: '2026-11', first_compute_date: null }, L);
    assert.strictEqual(b.next.level, 'ascenso', L);
    assert.ok(b.objectives.every((o) => o.status === 'no_data'), `${L}: December has no MTD for this month yet (the 1st's run was through Nov 30)`);
    const st = await world(); await nightly(st, hn(2026, 11, 15, 0, 20));   // the last run was mid-November: its MTD is NOT December's
    const c = (await read(st, { rid: RID }, 'owner', 'POST', st.rtdb, hn(2026, 12, 15, 10))).body;
    assert.ok(c.objectives.every((o) => o.status === 'no_data'), `${L}: a stale month's facts are never shown as this month's`);
  });
  await cell('MF-READ-LEVELS: the body carries BOTH levels\' published targets + benefit ids (the «Cómo funcionan los niveles» table) — exactly the stored config\'s, read-only', async (L) => {
    const w = await world();
    const b = (await read(w, { rid: RID })).body;
    const cfg = w.rtdb.get('platform_config/merit');
    assert.deepStrictEqual(b.levels, { ascenso: { targets: cfg.targets.ascenso, benefits: cfg.benefits.ascenso }, cumbre: { targets: cfg.targets.cumbre, benefits: cfg.benefits.cumbre }, min_ratings: cfg.min_ratings, cumbre_needs_ratings: cfg.cumbre_needs_ratings }, L);
    assert.deepStrictEqual([b.levels.ascenso.benefits.ranking_signal, b.levels.ascenso.benefits.badge, Object.values(b.levels.cumbre.benefits).every(Boolean)], [true, false, true], `${L}: the owner's plan`);
  });
  await cell('MF-3A-CONTRACT: with 3a\'s FINAL fact shapes (de47af4ad: merit_ratings {sum,count,as_of}; bucket .merit {accept_s sorted, accept_invalid}, accept_s ABSENT on a day with no valid accept, no .merit before part A) the month reaches Cumbre — re-point at aggregateRestaurant at assembly', async (L) => {
    const w = await world();
    w.rtdb.put(`stats_agg/${RID}/merit_ratings`, { sum: 47, count: 10, as_of: hn(2026, 11, 30, 23) });
    // Nov 2–4 closed before part A shipped (no .merit); Nov 5 closed after with no valid accept (accept_s absent); Nov 6–21 samples
    w.rtdb.put(`stats_buckets/${RID}/2026-11-05/merit`, { accept_invalid: 1 });
    for (let d = 6; d <= 21; d += 1) w.rtdb.put(`stats_buckets/${RID}/2026-11-${String(d).padStart(2, '0')}/merit`, { accept_s: [45, 60, 90], accept_invalid: 0 });
    await nightly(w, hn(2026, 12, 1, 0, 20));
    assert.strictEqual(w.rtdb.get(`merit_levels/${RID}/2026-11`).level, 'cumbre', L);
    const z = await world();   // only no-valid-accept days ⇒ the accept objective is no_data, never met
    z.rtdb.put(`stats_agg/${RID}/merit_ratings`, { sum: 47, count: 10, as_of: 1 });
    for (let d = 2; d <= 21; d += 1) z.rtdb.put(`stats_buckets/${RID}/2026-11-${String(d).padStart(2, '0')}/merit`, { accept_invalid: 3 });
    await nightly(z, hn(2026, 12, 1, 0, 20));
    const zd = z.rtdb.get(`merit_levels/${RID}/2026-11`);
    assert.deepStrictEqual([zd.level, zd.objectives.find((o) => o.id === 'accept').value], ['base', null], `${L}: accept_invalid only`);
  });

  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`merit-flow: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
