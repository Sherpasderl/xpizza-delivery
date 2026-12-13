'use strict';
// PLAN-anuncio-ledger r5 §1 — the Anuncio switch log, written ONLY by the real writer (writeMarketingConfig's version-CAS transaction),
// judged by the ONE week predicate (marketing/switch-log weekVerdict). The fake commits like the server: the transaction function's
// output is stored with every { '.sv': 'timestamp' } sentinel resolved to the SERVER clock at the committing attempt (never the writer's
// `now`). The real SDK's clock cells (prepared before / committed after a boundary, skewed writer, CAS retry) run in the emulator suite.
//   SL-BOOT      the first write turning anuncio on with no log ⇒ { head 1, e['000001'] { at: server time, on, policy_version } }
//   SL-CARRY     a non-switch write keeps the log byte-equal; history still bounded
//   SL-APPEND    on → off → on: seqs 1..3, each at its own commit time, policy_version = the version written
//   SL-SUPERSEDE a concurrent writer loses the CAS ⇒ superseded, no seq reused, nothing appended
//   SL-FULL      head 1000 ⇒ a switch change is refused (switch_log_full), nothing written; a non-switch write still allowed
//   SL-ALERT     the write that brings head to 800 raises ONE create-once Central alert
//   SL-MALFORMED a malformed stored log ⇒ a switch change refused (switch_log_malformed), nothing written
//   SL-READERS   parseConfig / readMarketingConfig are byte-equal with a log present
//   SL-WEEK      the half-open predicate: on exactly at start; off exactly at start; off exactly at end; the same-instant collapse;
//                a gap / an entry beyond head / malformed / decreasing `at` / no start state ⇒ unprovable; the bootstrap week
//   SL-BUDGET    a 1,000-entry node: read + CAS write through the real writer (size recorded)
// Run: node marketing/switch-log.test.js
const assert = require('assert');
const { createFakeDb } = require('../merchant/_fake-db');
const CFG = require('./config');
const SL = require('./switch-log');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const resolveSv = (v, t) => (v && typeof v === 'object' ? (v['.sv'] === 'timestamp' && Object.keys(v).length === 1 ? t : Array.isArray(v) ? v.map((x) => resolveSv(x, t)) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveSv(x, t)]))) : v);
// production transaction semantics (the uncached first run sees null) + the server's commit-time resolution of ServerValue.TIMESTAMP
function serverDb(fake, clock, hooks = {}) {
  return { ref(p = '') { const r = fake.ref(p); return { ...r, async transaction(fn) {
    const cold = fn(null);
    if (cold === undefined) return { committed: false, snapshot: { val: () => null } };
    if (fake.get(p) === null) { fake.put(p, resolveSv(cold, clock.t)); return { committed: true, snapshot: { val: () => fake.get(p) } }; }
    if (hooks.beforeCommit) await hooks.beforeCommit();
    const out = fn(fake.get(p));
    if (out === undefined) return { committed: false, snapshot: { val: () => fake.get(p) } };
    fake.put(p, resolveSv(out, clock.t));
    return { committed: true, snapshot: { val: () => fake.get(p) } };
  } }; } };
}
const SET = { offers_enabled: false, anuncio_enabled: false, collections_enabled: false, anuncio_price_cents: 45000, thresholds: { rating_min: 4.5, min_ratings: 10 } };
const ON = { ...SET, anuncio_enabled: true };
const W0 = Date.UTC(2027, 0, 4, 6);   // Monday 00:00 HN
const WEEK = 7 * 86400e3;
const world = () => { const fake = createFakeDb({}); const clock = { t: W0 - 3600e3 }; return { fake, clock, db: serverDb(fake, clock) }; };
const write = (db, expected, config, now = 1) => CFG.writeMarketingConfig(db, { expected, config, actor: 'cli:owner', now });
const logOf = (fake) => fake.get(CFG.PATH).switch_log ?? null;
const mk = (rows) => ({ head: rows.length, e: Object.fromEntries(rows.map(([at, on], i) => [SL.seqKey(i + 1), { at, on, policy_version: i + 1 }])) });

(async () => {
  await cell('SL-BOOT: the first anuncio-on write creates head 1 at the SERVER commit time', async () => {
    const { fake, clock, db } = world();
    assert.deepStrictEqual(await write(db, 0, SET, 999), { ok: true, policy_version: 1 });
    assert.strictEqual(logOf(fake), null, '🔴 SL-BOOT: an off write with no log writes no log');
    clock.t = W0 + 5;
    assert.deepStrictEqual(await write(db, 1, ON, 999), { ok: true, policy_version: 2 });
    assert.deepStrictEqual(logOf(fake), { head: 1, e: { '000001': { at: W0 + 5, on: true, policy_version: 2 } } }, `🔴 SL-BOOT: ${JSON.stringify(logOf(fake))}`);   // kills_with: sl-no-append
  });
  await cell('SL-CARRY: a non-switch write keeps the log byte-equal', async () => {
    const { fake, clock, db } = world(); await write(db, 0, ON); const before = JSON.stringify(logOf(fake));
    clock.t += 1000; await write(db, 1, { ...ON, anuncio_price_cents: 50000 });
    assert.strictEqual(JSON.stringify(logOf(fake)), before, '🔴 SL-CARRY: the log is carried through unchanged');   // kills_with: sl-carry-drop
  });
  await cell('SL-APPEND: on → off → on ⇒ seqs 1..3, each at its commit time', async () => {
    const { fake, clock, db } = world(); await write(db, 0, ON); clock.t += 10; await write(db, 1, SET); clock.t += 10; await write(db, 2, ON);
    const t0 = W0 - 3600e3;
    assert.deepStrictEqual(logOf(fake), { head: 3, e: { '000001': { at: t0, on: true, policy_version: 1 }, '000002': { at: t0 + 10, on: false, policy_version: 2 }, '000003': { at: t0 + 20, on: true, policy_version: 3 } } }, `🔴 SL-APPEND: ${JSON.stringify(logOf(fake))}`);
  });
  await cell('SL-SUPERSEDE: the CAS loser appends nothing and reuses no seq', async () => {
    const { fake, clock, db } = world(); await write(db, 0, ON);
    const a = await write(db, 1, SET); const b = await write(db, 1, ON);
    assert.deepStrictEqual([a.ok, b], [true, { ok: false, code: 'superseded', current: 2 }]);
    assert.deepStrictEqual(Object.keys(logOf(fake).e), ['000001', '000002'], '🔴 SL-SUPERSEDE'); assert.strictEqual(logOf(fake).head, 2); void clock;
  });
  await cell('SL-FULL: head 1000 ⇒ switch change refused, nothing written; a non-switch write passes', async () => {
    const { fake, db } = world(); await write(db, 0, ON);
    const rows = Array.from({ length: SL.LOG_MAX }, (_, i) => [W0 + i, i % 2 === 0]); fake.put(`${CFG.PATH}/switch_log`, mk(rows));
    fake.put(`${CFG.PATH}/anuncio_enabled`, false);
    const before = JSON.stringify(fake.get(CFG.PATH));
    assert.deepStrictEqual(await write(db, 1, ON), { ok: false, code: 'switch_log_full' }, '🔴 SL-FULL');   // kills_with: sl-no-full
    assert.strictEqual(JSON.stringify(fake.get(CFG.PATH)), before, '🔴 SL-FULL: nothing written');
    assert.strictEqual((await write(db, 1, { ...SET, anuncio_price_cents: 46000 })).ok, true, 'a non-switch write is never refused by the budget');
  });
  await cell('SL-ALERT: the write that brings head to 800 raises ONE create-once alert', async () => {
    const { fake, db } = world(); await write(db, 0, ON);
    fake.put(`${CFG.PATH}/switch_log`, mk(Array.from({ length: SL.LOG_ALERT_AT - 1 }, (_, i) => [W0 + i, i % 2 === 0])));
    fake.put(`${CFG.PATH}/anuncio_enabled`, false);   // seq 799 is on:false
    assert.strictEqual((await write(db, 1, ON)).ok, true);
    const al = fake.get('dispatcher_alerts/marketing_switch_log_budget');
    assert.ok(al && al.type === 'marketing_switch_log_budget' && al.head === SL.LOG_ALERT_AT, `🔴 SL-ALERT: ${JSON.stringify(al)}`);   // kills_with: sl-no-alert
    const first = JSON.stringify(al); await write(db, 2, SET);
    assert.strictEqual(JSON.stringify(fake.get('dispatcher_alerts/marketing_switch_log_budget')), first, 'create-once: a later write leaves it');
  });
  await cell('SL-MALFORMED: a malformed stored log ⇒ switch change refused, nothing written', async () => {
    const { fake, db } = world(); await write(db, 0, ON); fake.put(`${CFG.PATH}/switch_log`, { head: 'x' });
    const before = JSON.stringify(fake.get(CFG.PATH));
    assert.deepStrictEqual(await write(db, 1, SET), { ok: false, code: 'switch_log_malformed' }, '🔴 SL-MALFORMED');
    assert.strictEqual(JSON.stringify(fake.get(CFG.PATH)), before);
  });
  await cell('SL-READERS: parseConfig / readMarketingConfig byte-equal with a log present', async () => {
    const { fake, db } = world(); await write(db, 0, ON);
    const withLog = await CFG.readMarketingConfig(db); const raw = { ...fake.get(CFG.PATH) }; delete raw.switch_log;
    assert.strictEqual(JSON.stringify(withLog), JSON.stringify(CFG.parseConfig(raw)), '🔴 SL-READERS');
  });
  await cell('SL-WEEK: the half-open predicate over [weekStart, weekEnd)', async () => {
    const S = W0; const E = W0 + WEEK; const v = (rows) => SL.weekVerdict(mk(rows), S, E);
    assert.strictEqual(v([[S - 10, false], [S, true]]), 'on', '🔴 SL-WEEK: on exactly at the start ⇒ on for all of W');   // kills_with: sl-start-strict
    assert.strictEqual(v([[S - 10, true], [S, false]]), 'off', 'off exactly at the start ⇒ off');
    assert.strictEqual(v([[S - 10, true], [E, false]]), 'on', '🔴 SL-WEEK: off exactly at the end belongs to the next week');   // kills_with: sl-end-inclusive
    assert.strictEqual(v([[S - 10, true], [S + 5, false], [S + 5, true]]), 'on', '🔴 SL-WEEK: a same-instant off then on collapses to the highest seq');   // kills_with: sl-no-collapse
    assert.strictEqual(v([[S - 10, true], [S + 5, false], [S + 9, true]]), 'off', 'an interior off moment ⇒ off');
    assert.strictEqual(v([[S + 1, true]]), 'unprovable', '🔴 SL-WEEK: no state at the start ⇒ unprovable (the bootstrap week)');
    assert.strictEqual(SL.weekVerdict({ head: 2, e: { '000001': { at: S - 10, on: true, policy_version: 1 } } }, S, E), 'unprovable', 'SL-WEEK: a gap ⇒ unprovable');
    assert.strictEqual(SL.weekVerdict({ head: 1, e: { '000001': { at: S - 10, on: true, policy_version: 1 }, '000002': { at: S + 5, on: false, policy_version: 2 } } }, S, E), 'unprovable', '🔴 SL-WEEK: an entry beyond head ⇒ unprovable (e holds EXACTLY 1..head)');   // kills_with: sl-extra-ok
    assert.strictEqual(v([[S - 5, true], [S - 10, true]]), 'unprovable', 'a decreasing at ⇒ unprovable');
    assert.strictEqual(SL.weekVerdict(undefined, S, E), 'unprovable', 'no log ⇒ unprovable');
    const after = await (async () => { const { fake, clock, db } = world(); clock.t = S + 60e3; await write(db, 0, ON); return logOf(fake); })();
    assert.deepStrictEqual([SL.weekVerdict(after, S, E), SL.weekVerdict(after, E, E + WEEK)], ['unprovable', 'on'], 'the real bootstrap write: its own week unprovable, the next week on');
  });
  await cell('SL-BUDGET: a 1,000-entry node — read + a CAS write through the real writer', async () => {
    const { fake, db } = world(); await write(db, 0, ON);
    fake.put(`${CFG.PATH}/switch_log`, mk(Array.from({ length: SL.LOG_MAX }, (_, i) => [W0 + i, i % 2 === 0])));
    const t0 = process.hrtime.bigint(); const r = await CFG.readMarketingConfig(db); const w = await write(db, 1, { ...ON, anuncio_price_cents: 47000 });
    const ms = Number(process.hrtime.bigint() - t0) / 1e6; const bytes = JSON.stringify(logOf(fake)).length;
    assert.ok(r.policy_version === 1 && w.ok && ms < 1500 && logOf(fake).head === SL.LOG_MAX, `🔴 SL-BUDGET: ${ms} ms`);
    console.log(`    (1,000 entries: ${bytes} bytes, read + CAS ${ms.toFixed(1)} ms in the fake; the hosted figure is the emulator cell's)`);
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`switch-log: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
