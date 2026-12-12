'use strict';
// tools/merit-onboarded.js — the owner's create-only onboarded_at backfill (PLAN-5f-merit-rebase r3 §B / r5). Run: node tools/merit-onboarded.test.js
const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { makeHonestDb } = require('../_honest-rtdb-model');
const T = require('./merit-onboarded');
const { IDENTITIES } = require('../seed_identity');
const S = require('../branches/branch-store');
let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const NOW = Date.parse('2026-12-10T18:00:00Z');
const ID = { ...IDENTITIES.x_pizza, whatsapp_instance: 'instance_test', version: 3 };
const world = (id = ID) => makeHonestDb({ restaurants: { x_pizza: { identity: id } } });
const idOf = async (db) => (await db.ref('restaurants/x_pizza/identity').once('value')).val();

(async () => {
  await cell('MOB-DATE: only a real ISO date that is not in the future (HN) is accepted', async (L) => {
    for (const [d, code] of [['2026-02-30', 'bad_date'], ['2026-1-05', 'bad_date'], ['', 'bad_date'], [null, 'bad_date'], ['2026-12-11', 'future_date']])
      assert.strictEqual(T.dateRefusal(d, NOW), code, `${L}: ${JSON.stringify(d)}`);
    assert.strictEqual(T.dateRefusal('2026-12-10', NOW), null, `${L}: today (HN) is allowed`);
  });
  await cell('MOB-STAMP: an unstamped identity gets onboarded_at + version + 1 in ONE write; every other field byte-identical', async (L) => {
    const db = world();
    assert.deepStrictEqual(await T.stamp(db, { rid: 'x_pizza', date: '2026-03-01', nowMs: NOW }), { ok: true, version: 4 }, L);
    assert.deepStrictEqual(await idOf(db), { ...ID, onboarded_at: '2026-03-01', version: 4 }, L);
  });
  await cell('MOB-CREATE-ONLY: a stamped identity is refused and unchanged; a missing identity is refused', async (L) => {
    const db = world({ ...ID, onboarded_at: '2025-01-01' });
    assert.deepStrictEqual(await T.stamp(db, { rid: 'x_pizza', date: '2026-03-01', nowMs: NOW }), { ok: false, code: 'already_stamped' }, L);
    assert.deepStrictEqual(await idOf(db), { ...ID, onboarded_at: '2025-01-01' }, `${L}: unchanged`);
    assert.deepStrictEqual(await T.stamp(makeHonestDb({}), { rid: 'x_pizza', date: '2026-03-01', nowMs: NOW }), { ok: false, code: 'no_identity' }, L);
  });
  await cell('MOB-RACE: a version-CAS writer that read the pre-stamp version is refused stale — the stamp survives', async (L) => {
    const db = world();
    assert.strictEqual((await T.stamp(db, { rid: 'x_pizza', date: '2026-03-01', nowMs: NOW })).ok, true, L);
    const r = await S.updateBranchProfile(db, { rid: 'x_pizza', patch: { prep_default_min: 25 }, expected: 3, now: NOW });   // read before the stamp
    assert.deepStrictEqual([r.ok, r.error], [false, 'stale_branch'], `${L}: the stale profile edit (${JSON.stringify(r)})`);
    assert.strictEqual((await idOf(db)).onboarded_at, '2026-03-01', `${L}: the stamp survives`);
  });
  await cell('MOB-COLD: on a cold instance (the speculative null pass) an already-stamped identity is never re-stamped', async (L) => {
    const db = world({ ...ID, onboarded_at: '2025-01-01' });
    assert.strictEqual((await T.stamp(db, { rid: 'x_pizza', date: '2026-03-01', nowMs: NOW })).code, 'already_stamped', L);
  });
  await cell('MOB-PIN: a missing / wrong --project refuses before touching anything (exit 2)', async (L) => {
    for (const args of [['list'], ['--project', 'demo-other', 'list']]) {
      const r = spawnSync(process.execPath, [path.join(__dirname, 'merit-onboarded.js'), ...args], { encoding: 'utf8', timeout: 20000, env: { ...process.env, GOOGLE_APPLICATION_CREDENTIALS: '' } });
      assert.strictEqual(r.status, 2, `${L}: ${args.join(' ')} → ${r.status} ${(r.stderr || '').slice(0, 200)}`);
    }
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`merit-onboarded (CLI): OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
