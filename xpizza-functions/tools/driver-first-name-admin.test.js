'use strict';
// PLAN-3a-capp-member-reads (5) R2.9 #12 — the owner's rider first-name backfill core: absent-fill only, counts-only output, entries
// named by POSITION, and an OUTPUT-CAPTURE proof that no input uid or name ever reaches stdout / stderr (plan, apply, error paths).
// Run: node tools/driver-first-name-admin.test.js
const assert = require('assert');
const { planFirstNames, runFirstNames } = require('./driver-first-name-admin');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
function fakeDb(init) {
  const tree = JSON.parse(JSON.stringify(init)); const writes = [];
  const get = (p) => p.split('/').reduce((o, k) => (o == null ? undefined : o[k]), tree);
  const set = (p, v) => { const ks = p.split('/'); let o = tree; for (const k of ks.slice(0, -1)) o = o[k] = o[k] || {}; o[ks[ks.length - 1]] = v; };
  return { tree, writes, ref: (p) => ({
    once: async () => ({ val: () => (get(p) === undefined ? null : JSON.parse(JSON.stringify(get(p)))) }),
    transaction: async (fn) => { const cur = get(p); const next = fn(cur === undefined ? null : cur); if (next === undefined) return { committed: false }; writes.push(p); set(p, next); return { committed: true }; },
    set: async () => { throw new Error('the backfill never uses set (create-only transactions)'); },
  }) };
}
const SEED = { driver_accounts: { uidXavier01: { enabled: true, onboarding_state: 'active' }, uidHermez002: { enabled: true, onboarding_state: 'active', first_name: 'Hermez' }, uidOther0003: { enabled: true, onboarding_state: 'active', first_name: 'Otro' } } };
const capture = () => { const lines = []; return { lines, out: (l) => lines.push(l), err: (l) => lines.push(l) }; };
const SECRETS = ['uidXavier01', 'uidHermez002', 'uidOther0003', 'uidGhost999', 'Xavier', 'Hermez', 'Beto', 'Ana2', 'Otro'];
const assertNoPII = (lines, label) => { const all = lines.join('\n'); for (const s of SECRETS) assert.ok(!all.includes(s), `🔴 ${label}: the output leaked ${s}`); };

(async () => {
  // 1. the plan: absent ⇒ planned, equal ⇒ unchanged, different ⇒ conflict, invalid name / unknown uid / malformed uid ⇒ invalid
  {
    const db = fakeDb(SEED);
    const p = await planFirstNames(db, [['uidXavier01', ' Xavier '], ['uidHermez002', 'Hermez'], ['uidOther0003', 'Beto'], ['uidXavier01x', 'Ana2'], ['uidGhost999', 'Ana'], ['bad uid!', 'Ana']]);
    assert.deepStrictEqual(p.counts, { planned: 1, unchanged: 1, conflicts: 1, invalid: 3 });
    assert.deepStrictEqual(p.planned, [{ uid: 'uidXavier01', name: 'Xavier' }], 'the normalized name');
    assert.deepStrictEqual(p.attention.map((a) => a.pos), [3, 4, 5, 6], 'entries named by 1-based POSITION');
    assert.strictEqual(p.exit, 1); assert.deepStrictEqual(db.writes, [], 'a plan writes nothing');
  }
  ok('plan: absent ⇒ planned (normalized), equal ⇒ unchanged, a different stored name ⇒ conflict (preserved), an invalid name / unknown or malformed uid ⇒ invalid; attention by position; nothing written');

  // 2. dry run, apply, and the error paths — with OUTPUT CAPTURE: no uid or name ever printed
  {
    let db = fakeDb(SEED); let c = capture();
    assert.strictEqual(await runFirstNames({ rtdb: db, inputText: JSON.stringify({ uidXavier01: 'Xavier', uidHermez002: 'Hermez' }), apply: false, project: 'xpizza-delivery', ...c }), 0);
    assert.deepStrictEqual(db.writes, [], '🔴 the dry run writes nothing'); assertNoPII(c.lines, 'dry run');
    assert.ok(c.lines.some((l) => l.includes('planned 1 · unchanged 1 · conflicts 0 · invalid 0')), 'counts only');
    c = capture();
    assert.strictEqual(await runFirstNames({ rtdb: db, inputText: JSON.stringify({ uidXavier01: 'Xavier', uidHermez002: 'Hermez' }), apply: true, project: 'xpizza-delivery', ...c }), 0);
    assert.strictEqual(db.tree.driver_accounts.uidXavier01.first_name, 'Xavier'); assert.deepStrictEqual(db.writes, ['driver_accounts/uidXavier01/first_name'], 'ONLY the absent one is written');
    assert.ok(c.lines.some((l) => l.includes('written 1 · verified 1'))); assertNoPII(c.lines, 'apply');
    // a conflict / invalid entry: exit 1, nothing written, positions only
    db = fakeDb(SEED); c = capture();
    assert.strictEqual(await runFirstNames({ rtdb: db, inputText: JSON.stringify({ uidXavier01: 'Xavier', uidOther0003: 'Beto', uidGhost999: 'Ana2' }), apply: true, project: 'xpizza-delivery', ...c }), 1);
    assert.deepStrictEqual(db.writes, [], '🔴 any conflict / invalid ⇒ NOTHING written (not even the valid entry)');
    assert.ok(c.lines.some((l) => l.includes('entry #2')) && c.lines.some((l) => l.includes('entry #3'))); assertNoPII(c.lines, 'conflict / invalid');
    // a value that appeared between the plan and the write is a conflict, never overwritten
    db = fakeDb(SEED); c = capture();
    const orig = db.ref; db.ref = (p) => { const r = orig(p); if (p === 'driver_accounts/uidXavier01/first_name') { const t = r.transaction; r.transaction = async (fn) => { db.tree.driver_accounts.uidXavier01.first_name = 'Otro'; return t(fn); }; } return r; };
    assert.strictEqual(await runFirstNames({ rtdb: db, inputText: JSON.stringify({ uidXavier01: 'Xavier' }), apply: true, project: 'p', ...c }), 1);
    assert.strictEqual(db.tree.driver_accounts.uidXavier01.first_name, 'Otro', '🔴 a value that appeared since the plan is PRESERVED'); assertNoPII(c.lines, 'race');
    // not JSON / not an object
    c = capture();
    assert.strictEqual(await runFirstNames({ rtdb: fakeDb(SEED), inputText: 'uidXavier01=Xavier', apply: false, project: 'p', ...c }), 2); assertNoPII(c.lines, 'not JSON');
    c = capture();
    assert.strictEqual(await runFirstNames({ rtdb: fakeDb(SEED), inputText: '["uidXavier01","Xavier"]', apply: false, project: 'p', ...c }), 2); assertNoPII(c.lines, 'an array');
  }
  ok('runs: the dry run writes nothing; --apply writes ONLY absent names by create-only transaction and reads back; any conflict / invalid ⇒ exit 1 and NOTHING written; a value appearing mid-run is preserved; OUTPUT CAPTURE: no uid or name in any path');

  console.log(`\ndriver-first-name-admin: OK (${n})`);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\ndriver-first-name-admin: FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });
