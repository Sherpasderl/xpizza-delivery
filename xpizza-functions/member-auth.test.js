'use strict';
const { withPath } = require('./test/_ref-path');   // the SDK's path API on fake refs (Codex #404 P1)
// PLAN-3a-capp-member-reads r4 §R2.1 — member-auth.memberUidOf: the ONE member predicate of the capp's member reads. Its callers'
// handler suites (my-orders.test.js M1, …) prove the wiring; this file pins the predicate itself, cell by cell. Run: node member-auth.test.js
const assert = require('assert');
const { memberUidOf, verifiedMemberUid, isMemberTombstoned, readTomb, cappMemberUid, cappEligibleUid, isTombUnknown, TOMB_UNKNOWN, identityDeadline, APP_IDENTITY_DEADLINE_MS, FORMS_IDENTITY_DEADLINE_MS } = require('./member-auth');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { process.stderr.write('🔴 member-auth: FAILED — exited without completing (a hang)\n'); process.exitCode = 1; } });

function fakeDb(seed = {}) {
  const reads = [];
  const get = (p) => p.split('/').reduce((o, k) => (o == null ? undefined : o[k]), seed);
  return { reads, ref: (p) => (withPath({ once: async () => { reads.push(p); const v = get(p); return { exists: () => v != null, val: () => (v == null ? null : v) }; } }, p)) };
}
const U = 'u_member';
const TOK = { good: { uid: U, customer: true }, hh: { uid: U, customer: true, handheld: true }, staff: { uid: U }, nouid: { customer: true }, blank: { uid: '', customer: true } };
const verify = async (t) => { if (!TOK[t]) throw new Error('bad token'); return TOK[t]; };
const UNAUTH = { status: 401, reason: 'unauthenticated' };

(async () => {
  // 1. every 401 class — and none of them reads the database
  for (const [why, t] of [['no token', undefined], ['an empty token', ''], ['a non-string token', 42], ['a bad token', 'nope'],
    ['a non-customer token', 'staff'], ['a customer + HANDHELD token', 'hh'], ['no uid', 'nouid'], ['an empty uid', 'blank']]) {
    const db = fakeDb();
    assert.deepStrictEqual(await memberUidOf(db, t, verify), UNAUTH, `🔴 ${why} ⇒ 401`);
    assert.strictEqual(db.reads.length, 0, `🔴 ${why}: no database read before the token is a member's`);
  }
  ok('401 for no / empty / non-string / bad token, a non-customer token, a customer+HANDHELD token, no or empty uid — before any read');

  // 2. each of the THREE tombstones alone ⇒ 403 deleted
  for (const [why, seed] of [['deleted_uids', { deleted_uids: { [U]: 1 } }], ['user_private deleted_at', { user_private: { [U]: { deleted_at: 1 } } }],
    ['user_profiles deleting_at (the sweep claim)', { user_profiles: { [U]: { deleting_at: 1 } } }]]) {
    assert.deepStrictEqual(await memberUidOf(fakeDb(seed), 'good', verify), { status: 403, reason: 'deleted' }, `🔴 ${why} ⇒ 403`);
  }
  ok('403 deleted for EACH of the three tombstones alone (deleted_uids, user_private/deleted_at, user_profiles/deleting_at)');

  // 3. a live member ⇒ { uid }, after exactly the three tombstone reads
  {
    const db = fakeDb({ user_private: { [U]: { last_tip: { cents: 2000 } } }, user_profiles: { [U]: { name: 'Ana' } } });
    assert.deepStrictEqual(await memberUidOf(db, 'good', verify), { uid: U });
    assert.deepStrictEqual(db.reads.slice().sort(), [`deleted_uids/${U}`, `user_private/${U}/deleted_at`, `user_profiles/${U}/deleting_at`].sort());
  }
  ok('a live member ⇒ { uid } after exactly the three tombstone point reads (siblings of the tombstones never count)');

  // 4. the two steps compose to the same answer
  assert.strictEqual(await verifiedMemberUid('hh', verify), null);
  assert.strictEqual(await verifiedMemberUid('good', verify), U);
  assert.strictEqual(await isMemberTombstoned(fakeDb({ user_profiles: { [U]: { deleting_at: 1 } } }), U), true);
  assert.strictEqual(await isMemberTombstoned(fakeDb(), U), false);
  ok('the exported steps: verifiedMemberUid refuses a handheld token; isMemberTombstoned sees the sweep claim');

  // 5. Codex asm9b r1 P2: EACH tombstone read failing alone (an outage) ⇒ refused — the predicate rejects (its callers answer 503), it
  //    never resolves to a uid, and nothing is written
  for (const failing of [`deleted_uids/${U}`, `user_private/${U}/deleted_at`, `user_profiles/${U}/deleting_at`]) {
    const base = fakeDb({ user_profiles: { [U]: { name: 'Ana' } } });
    const writes = [];
    const db = { reads: base.reads, ref: (p) => (withPath({
      once: async () => { if (p === failing) { base.reads.push(p); throw new Error('rtdb unavailable'); } return base.ref(p).once(); },
      set: async () => { writes.push(p); }, update: async () => { writes.push(p); }, transaction: async () => { writes.push(p); }, remove: async () => { writes.push(p); } }, p)) };
    let out = 'resolved';
    try { out = await memberUidOf(db, 'good', verify); } catch (_) { out = 'rejected'; }
    assert.strictEqual(out, 'rejected', `🔴 ${failing} unreadable ⇒ refused (rejected), never a uid (${JSON.stringify(out)})`);
    let t = 'resolved';
    try { t = await isMemberTombstoned(db, U); } catch (_) { t = 'rejected'; }
    assert.strictEqual(t, 'rejected', `🔴 ${failing} unreadable ⇒ isMemberTombstoned rejects (never a guessed «live»)`);
    assert.deepStrictEqual(writes, [], `🔴 ${failing} unreadable ⇒ nothing written`);
  }
  ok('an outage on EACH tombstone read alone ⇒ refused (the predicate rejects; never a uid, never «live»); nothing written');

  // 6. 5f 12-22 (Codex #1045 P2, rule 6b; advisor ruling B): an UNKNOWN tombstone read is never a guest — readTomb (THE gated deleted_uids
  //    read of the order identity paths), cappMemberUid (app mode) and cappEligibleUid THROW TOMB_UNKNOWN on a failed read; their callers
  //    answer retryable. A live / deleted account and non-app modes are unchanged.
  const getting = (db) => ({ reads: db.reads, ref: (p) => { const r = db.ref(p); return withPath({ once: r.once, get: r.once }, p); } });   // the SDK's get on the fake (gatedGet)
  const live = getting(fakeDb({ user_profiles: { [U]: { name: 'Ana' } } }));
  const gone = getting(fakeDb({ deleted_uids: { [U]: 1 } }));
  assert.deepStrictEqual([(await readTomb(live, U)).exists(), (await readTomb(gone, U)).exists()], [false, true], 'TOMB-READ: live ⇒ not deleted, tombstoned ⇒ deleted');
  assert.deepStrictEqual([await cappMemberUid(live, 'app', U), await cappMemberUid(gone, 'app', U)], [U, null], 'TOMB-CAPP: a live member stays, a deleted one is no member');
  assert.deepStrictEqual([await cappEligibleUid(live, 'app', TOK.good), await cappEligibleUid(gone, 'app', TOK.good), await cappEligibleUid(live, 'app', TOK.staff)], [U, null, null], 'TOMB-ELIGIBLE: live ⇒ uid, deleted ⇒ null, a non-customer ⇒ null');
  for (const failing of [`deleted_uids/${U}`, `user_private/${U}/deleted_at`, `user_profiles/${U}/deleting_at`]) {
    const base = fakeDb({ user_profiles: { [U]: { name: 'Ana' } } });
    const down = { reads: base.reads, ref: (p) => { const r = base.ref(p); const f = async () => { if (p === failing) throw new Error('rtdb unavailable (test)'); return r.once(); }; return withPath({ once: f, get: f }, p); } };
    const caught = async (fn) => { try { return { v: await fn() }; } catch (e) { return { e }; } };
    const c = await caught(() => cappMemberUid(down, 'app', U));
    assert.ok(c.e && isTombUnknown(c.e) && c.e.code === TOMB_UNKNOWN, `🔴 TOMB-UNKNOWN cappMemberUid: ${failing} unreadable (injected) ⇒ throws TOMB_UNKNOWN, never null / a guest (${JSON.stringify(c.v)})`);
    const el = await caught(() => cappEligibleUid(down, 'app', TOK.good));
    assert.ok(el.e && isTombUnknown(el.e), `🔴 TOMB-UNKNOWN cappEligibleUid: ${failing} unreadable (injected) ⇒ throws TOMB_UNKNOWN (${JSON.stringify(el.v)})`);
    if (failing.startsWith('deleted_uids/')) {
      const rt = await caught(() => readTomb(down, U));
      assert.ok(rt.e && isTombUnknown(rt.e), `🔴 TOMB-UNKNOWN readTomb: deleted_uids unreadable (injected) ⇒ throws TOMB_UNKNOWN (${JSON.stringify(rt.v)})`);
    }
    assert.strictEqual(await cappMemberUid(down, 'direct', U), U, `TOMB-UNKNOWN: outside app mode cappMemberUid does no read (forms byte-identical)`);
  }
  assert.ok(!isTombUnknown(new Error('bad token')) && !isTombUnknown(null), 'TOMB-UNKNOWN: any other error is not an unknown tombstone (a bad token stays a guest)');
  ok('an unknown tombstone read is never a guest: readTomb / cappMemberUid (app) / cappEligibleUid throw TOMB_UNKNOWN on each failing read; live, deleted and non-app unchanged');

  {   // 7 — IDENTITY-DEADLINE (owner 12-22: no member friction in the app): the card charge's ONE deadline, keyed on the resolved mode
    const fire = (mode) => { const t = []; const p = identityDeadline(mode, { setTimer: (f, ms) => { t.push(ms); f(); } }); return p.then((v) => ({ v, ms: t }), (e) => ({ e, ms: t })); };
    const app = await fire('app');
    assert.ok(app.e && isTombUnknown(app.e) && app.v === undefined, `🔴 IDENTITY-DEADLINE app: a timeout is UNKNOWN (the 503 retryable answer), never a guest (${JSON.stringify(app.v)})`);
    assert.deepStrictEqual(app.ms, [8000], `🔴 IDENTITY-DEADLINE app: 8 s — a cold start's first RTDB connection + cert fetch fit, the function's 30 s keeps the charge (${app.ms})`);
    for (const mode of ['direct', null, undefined, 'forms']) {
      const f = await fire(mode);
      assert.ok(!f.e && f.v === null, `🔴 IDENTITY-DEADLINE ${mode}: forms are unchanged — a timeout is a guest (null), never thrown (${f.e && f.e.message})`);
      assert.deepStrictEqual(f.ms, [1500], `🔴 IDENTITY-DEADLINE ${mode}: forms keep the 1.5 s race (${f.ms})`);
    }
    assert.ok(APP_IDENTITY_DEADLINE_MS === 8000 && FORMS_IDENTITY_DEADLINE_MS === 1500, 'IDENTITY-DEADLINE: the exported constants');
    ok('IDENTITY-DEADLINE: app 8 s then TOMB_UNKNOWN (503 retryable, never a guest); forms 1.5 s then a guest (unchanged)');
  }

  FINISHED = true;
  console.log(`\nmember-auth: OK (${n})`);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\nmember-auth: FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });
