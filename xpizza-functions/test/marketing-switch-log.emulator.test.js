/**
 * PLAN-anuncio-ledger r5 §1 — the switch log's clock under the REAL SDK + database emulator: the stored `at` is the SERVER's commit
 * time (the transaction sends the unresolved { '.sv': 'timestamp' } placeholder in its hash-conditioned put), whatever the writer's
 * own clock or how long it took to prepare. Run: npm run test:marketing-switch-log
 *   SLE-PREPARED  `now` taken (prepared) before a wait, committed after it ⇒ `at` is inside the COMMIT window, after the prepare
 *   SLE-SKEW      the writer's clock +30 s ⇒ `at` follows the server, not the writer
 *   SLE-CAS       a superseded first attempt, then success ⇒ `at` is the successful commit's
 *   SLE-BUDGET    a 1,000-entry node: a read AND a CAS write through the real writer, each inside the switch-memo's 1.5 s (size recorded)
 * Synthetic config only (no ids, no PII).
 */
require('./_emulator-required')('database');

const assert = require('assert');
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');
const CFG = require('../marketing/config');
const SL = require('../marketing/switch-log');

const SET = { offers_enabled: false, anuncio_enabled: false, collections_enabled: false, anuncio_price_cents: 45000, thresholds: { rating_min: 4.5, min_ratings: 10 } };
const ON = { ...SET, anuncio_enabled: true };
const SKEW = 30e3; const SLACK = 2e3;   // the emulator's clock is this host's; SLACK covers the round trip only
let n = 0; let FINISHED = false;
const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
process.on('exit', (c) => { if (c === 0 && !FINISHED) { process.stderr.write('  ✗ marketing-switch-log: exited without completing (a hang)\n'); process.exitCode = 1; } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const env = await initializeTestEnvironment({ projectId: 'demo-xpizza-switch-log', database: { rules: '{"rules":{".read":false,".write":false}}' } });
  try {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.database();
      const head = async () => (await db.ref(`${CFG.PATH}/switch_log`).once('value')).val();
      const w = (expected, config, now) => CFG.writeMarketingConfig(db, { expected, config, actor: 'cli:owner', now });
      await db.ref('/').set(null);
      assert.strictEqual((await w(0, SET, Date.now())).ok, true);

      const prepared = Date.now(); await sleep(1500); const c0 = Date.now();
      assert.deepStrictEqual(await w(1, ON, prepared), { ok: true, policy_version: 2 }); const c1 = Date.now();
      const e1 = (await head()).e['000001'];
      assert.ok(e1.at >= c0 - SLACK && e1.at <= c1 + SLACK && e1.at > prepared + 1000, `🔴 SLE-PREPARED: at ${e1.at - prepared} ms after the prepare, window [${c0 - prepared}, ${c1 - prepared}]`);
      ok('SLE-PREPARED: the stored at is the commit time, after the prepare');

      const s0 = Date.now(); assert.strictEqual((await w(2, SET, Date.now() + SKEW)).ok, true); const s1 = Date.now();
      const e2 = (await head()).e['000002'];
      assert.ok(e2.at >= s0 - SLACK && e2.at <= s1 + SLACK, `🔴 SLE-SKEW: at follows the server (offset ${e2.at - s1} ms)`);
      ok('SLE-SKEW: a writer clock +30 s ⇒ at follows the server');

      assert.deepStrictEqual(await w(2, ON, Date.now()), { ok: false, code: 'superseded', current: 3 }, 'premise: the first attempt is superseded');
      assert.strictEqual((await head()).head, 2, 'SLE-CAS: the loser appended nothing');
      await sleep(300); const r0 = Date.now(); assert.strictEqual((await w(3, ON, Date.now())).ok, true); const r1 = Date.now();
      const e3 = (await head()).e['000003'];
      assert.ok(e3.at >= r0 - SLACK && e3.at <= r1 + SLACK && (await head()).head === 3, `🔴 SLE-CAS: ${JSON.stringify(e3)}`);
      ok('SLE-CAS: superseded first, then success ⇒ the successful commit stamps at; no seq reused');

      const base = Date.now() - 1e9;
      const e = Object.fromEntries(Array.from({ length: SL.LOG_MAX }, (_, i) => [SL.seqKey(i + 1), { at: base + i, on: i % 2 === 0, policy_version: 4 }]));
      await db.ref(`${CFG.PATH}/switch_log`).set({ head: SL.LOG_MAX, e });
      const bytes = JSON.stringify({ head: SL.LOG_MAX, e }).length;
      const t0 = Date.now(); const rd = await CFG.readMarketingConfig(db); const t1 = Date.now();
      const wr = await w(4, { ...ON, anuncio_price_cents: 46000 }, Date.now()); const t2 = Date.now();
      assert.ok(rd.policy_version === 4 && wr.ok && t1 - t0 < 1500 && t2 - t1 < 1500 && (await head()).head === SL.LOG_MAX, `🔴 SLE-BUDGET: read ${t1 - t0} ms, CAS ${t2 - t1} ms`);
      ok(`SLE-BUDGET: 1,000 entries (${bytes} bytes): read ${t1 - t0} ms, CAS write ${t2 - t1} ms — each < 1.5 s`);
    });
    FINISHED = true;
    console.log(`marketing-switch-log: OK (${n})`);
  } finally { await env.cleanup(); }
})().catch((e) => { console.error(e); process.exit(1); });
