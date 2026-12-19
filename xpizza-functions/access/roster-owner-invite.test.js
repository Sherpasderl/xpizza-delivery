'use strict';
// G6 S4 / B13 (PLAN-5f-G6-B13-admin-cores r1 §1, §7) — THE OWNER INVITE IN THE ROSTER WRITER. A new brand has no owner, so no
// owner can register its first invite; and bootstrap_owner (CLI) has neither the current-invite check nor the applied marker.
// Three ops, all with the server-built actor { kind: 'platform' } that no merchant endpoint and no request field can produce:
//   register_owner_invite  { inviteId, emailKey, expectedSeq }  only while the roster has ZERO owners; becomes THE current owner invite
//   mark_owner_invite_sent { inviteId, sent, expectedSeq }      the admin's portal reports whether its email went out
//   grant_owner_by_invite  { uid, inviteId, profile }           grant + current-invite check + applied marker in ONE transaction
// brand_members/{b}/owner_invite = { current, email_key, seq, sent?: { ok, at } } — seq is the invite revision (an integer, no secret).
//   RO-PLATFORM   only the platform actor runs them; the platform actor runs nothing else; no owner op became callable
//   RO-REGISTER   first registration, a resend supersedes, a stale revision is refused, an owned roster refuses
//   RO-SENT       the sent mark lands on the current invite only
//   RO-GRANT      the owner, the profile, the marker and the index; replay; superseded; a second owner is impossible
//   RO-MANAGER    the manager invite flow is untouched after an owner was granted by invite
// Run: node --test access/roster-owner-invite.test.js
const test = require('node:test');
const assert = require('node:assert');
const { createFakeDb } = require('../merchant/_fake-db');
const R = require('./roster');

const KEY = 'a'.repeat(64); const KEY2 = 'b'.repeat(64);
const INV1 = 'inv1AAAAAAAAAAAAAAAAAAAAAA'; const INV2 = 'inv2AAAAAAAAAAAAAAAAAAAAAA';
const PROFILE = { name: 'Dueña Nueva', email: 'd@n.hn' };
const base = () => ({
  brands: { nb: { name: 'NB', active: true, locations: { nb_centro: 'staged' }, activation: { state: 'off', since: 1 }, projection_gen: 1 } },
  restaurants: { nb_centro: { identity: { brand_id: 'nb' } } },
});
let clock = 1000;
const deps = (db) => ({ db, now: () => clock });
const PLATFORM = { kind: 'platform' };
const run = (db, actor, op) => R.mutateRoster(deps(db), 'nb', actor, op);

test('RO-PLATFORM: only the platform actor runs the owner-invite ops, and it runs nothing else', async () => {
  const db = createFakeDb(base());
  assert.deepStrictEqual(R.PLATFORM_OPS, ['register_owner_invite', 'mark_owner_invite_sent', 'grant_owner_by_invite']);
  assert.deepStrictEqual(R.CALLABLE_OPS, ['grant_manager', 'revoke_manager', 'set_manager_perms', 'update_manager'], '🔴 RO-PLATFORM: no owner op became callable');
  const ops = [{ type: 'register_owner_invite', inviteId: INV1, emailKey: KEY, expectedSeq: 0 }, { type: 'mark_owner_invite_sent', inviteId: INV1, sent: true, expectedSeq: 1 }, { type: 'grant_owner_by_invite', uid: 'ownerN1', inviteId: INV1, profile: PROFILE }];
  for (const actor of [{ kind: 'owner', uid: 'ownerN1' }, { kind: 'cli', operator: 'op' }, { kind: 'admin' }, { kind: 'manager', uid: 'managerN1' }]) {
    for (const op of ops) assert.deepStrictEqual(await run(db, actor, op), { ok: false, code: 'forbidden' }, `🔴 RO-PLATFORM: ${actor.kind} cannot run ${op.type}`);
  }
  assert.strictEqual(db.get('brand_members/nb'), null, 'nothing written');
  for (const op of [{ type: 'bootstrap_owner', uid: 'ownerN1', profile: PROFILE }, { type: 'transfer_owner', uid: 'ownerN1', profile: PROFILE }, { type: 'grant_manager', uid: 'managerN1', rids: ['nb_centro'] }, { type: 'set_invite_current', emailKey: KEY, inviteId: INV1 }]) {
    assert.deepStrictEqual(await run(db, PLATFORM, op), { ok: false, code: 'forbidden' }, `🔴 RO-PLATFORM: the platform actor cannot run ${op.type}`);
  }
  assert.strictEqual(db.get('brand_members/nb'), null, 'nothing written');
});

test('RO-REGISTER: the first invite of an ownerless brand; a resend supersedes; a stale revision and an owned roster refuse', async () => {
  const db = createFakeDb(base());
  assert.deepStrictEqual(await run(db, PLATFORM, { type: 'register_owner_invite', inviteId: INV1, emailKey: KEY }), { ok: false, code: 'bad_invite' }, 'a revision is required');
  assert.deepStrictEqual(await run(db, PLATFORM, { type: 'register_owner_invite', inviteId: INV1, emailKey: 'nope', expectedSeq: 0 }), { ok: false, code: 'bad_invite' });
  assert.deepStrictEqual(await run(db, PLATFORM, { type: 'register_owner_invite', inviteId: INV1, emailKey: KEY, expectedSeq: 0 }), { ok: true, outcome: 'applied' });
  assert.deepStrictEqual(db.get('brand_members/nb'), { owner_invite: { current: INV1, email_key: KEY, seq: 1 } }, '🔴 RO-REGISTER: exactly the pointer and its revision — an ownerless roster is allowed for this op');
  assert.deepStrictEqual(await run(db, PLATFORM, { type: 'register_owner_invite', inviteId: INV1, emailKey: KEY, expectedSeq: 0 }), { ok: true, outcome: 'noop' }, 'the same registration again is a replay');
  assert.deepStrictEqual(await run(db, PLATFORM, { type: 'register_owner_invite', inviteId: INV2, emailKey: KEY2, expectedSeq: 0 }), { ok: false, code: 'stale' }, '🔴 RO-REGISTER: a stale revision is refused');
  assert.deepStrictEqual(await run(db, PLATFORM, { type: 'register_owner_invite', inviteId: INV2, emailKey: KEY2, expectedSeq: 1 }), { ok: true, outcome: 'applied' });
  assert.deepStrictEqual(db.get('brand_members/nb/owner_invite'), { current: INV2, email_key: KEY2, seq: 2 }, 'the resend is THE current invite; a sent mark of the old one is gone');
  // the old invite no longer grants
  assert.deepStrictEqual(await run(db, PLATFORM, { type: 'grant_owner_by_invite', uid: 'ownerN1', inviteId: INV1, profile: PROFILE }), { ok: false, code: 'superseded' }, '🔴 RO-REGISTER: a superseded invite never grants');
  assert.strictEqual(db.get('brand_members/nb/owners'), null);
});

test('RO-SENT: the sent mark lands on the current invite at the revision the screen read', async () => {
  const db = createFakeDb(base());
  await run(db, PLATFORM, { type: 'register_owner_invite', inviteId: INV1, emailKey: KEY, expectedSeq: 0 });
  assert.deepStrictEqual(await run(db, PLATFORM, { type: 'mark_owner_invite_sent', inviteId: INV2, sent: true, expectedSeq: 1 }), { ok: false, code: 'superseded' });
  assert.deepStrictEqual(await run(db, PLATFORM, { type: 'mark_owner_invite_sent', inviteId: INV1, sent: true, expectedSeq: 0 }), { ok: false, code: 'stale' });
  assert.deepStrictEqual(await run(db, PLATFORM, { type: 'mark_owner_invite_sent', inviteId: INV1, sent: 'yes', expectedSeq: 1 }), { ok: false, code: 'bad_invite' });
  clock = 2000;
  assert.deepStrictEqual(await run(db, PLATFORM, { type: 'mark_owner_invite_sent', inviteId: INV1, sent: false, expectedSeq: 1 }), { ok: true, outcome: 'applied' });
  assert.deepStrictEqual(db.get('brand_members/nb/owner_invite'), { current: INV1, email_key: KEY, seq: 2, sent: { ok: false, at: 2000 } }, '🔴 RO-SENT: the result and the next revision');
  clock = 1000;
});

test('RO-GRANT: grant, current-invite check and applied marker in ONE transaction; replay-safe; one owner only', async () => {
  const db = createFakeDb(base());
  assert.deepStrictEqual(await run(db, PLATFORM, { type: 'grant_owner_by_invite', uid: 'ownerN1', inviteId: INV1, profile: PROFILE }), { ok: false, code: 'superseded' }, 'no registered invite ⇒ nothing grants');
  await run(db, PLATFORM, { type: 'register_owner_invite', inviteId: INV1, emailKey: KEY, expectedSeq: 0 });
  assert.deepStrictEqual(await run(db, PLATFORM, { type: 'grant_owner_by_invite', uid: 'ownerN1', inviteId: INV1 }), { ok: false, code: 'bad_profile' }, 'an ownership grant carries the owner name');
  clock = 3000;
  assert.deepStrictEqual(await run(db, PLATFORM, { type: 'grant_owner_by_invite', uid: 'ownerN1', inviteId: INV1, profile: PROFILE }), { ok: true, outcome: 'applied' });
  assert.deepStrictEqual(db.get('brand_members/nb'), {
    owners: { ownerN1: { granted_at: 3000, granted_by: 'platform' } }, profiles: { ownerN1: PROFILE },
    invite_applied: { [INV1]: { uid: 'ownerN1', at: 3000 } }, owner_invite: { current: INV1, email_key: KEY, seq: 2 },
  }, '🔴 RO-GRANT: the owner, the profile, the marker and the revision — one write');
  assert.strictEqual(db.get('member_of/ownerN1/brands/nb'), 'owner', '🔴 RO-GRANT: the membership index');
  assert.deepStrictEqual(await run(db, PLATFORM, { type: 'grant_owner_by_invite', uid: 'ownerN1', inviteId: INV1, profile: PROFILE }), { ok: true, outcome: 'already_applied' }, '🔴 RO-GRANT: a replay (the process died before the invite was marked consumed)');
  assert.deepStrictEqual(await run(db, PLATFORM, { type: 'grant_owner_by_invite', uid: 'otherN9', inviteId: INV1, profile: PROFILE }), { ok: false, code: 'roster_not_empty' }, '🔴 RO-GRANT: the applied invite never grants a second person');
  assert.deepStrictEqual(await run(db, PLATFORM, { type: 'register_owner_invite', inviteId: INV2, emailKey: KEY2, expectedSeq: 2 }), { ok: false, code: 'roster_not_empty' }, '🔴 RO-GRANT: an owned brand takes no owner invite');
  assert.deepStrictEqual(await run(db, PLATFORM, { type: 'mark_owner_invite_sent', inviteId: INV1, sent: true, expectedSeq: 2 }), { ok: false, code: 'roster_not_empty' });
  assert.deepStrictEqual(Object.keys(db.get('brand_members/nb/owners')), ['ownerN1']);
  clock = 1000;
});

test('RO-MANAGER: after an owner was granted by invite, the manager flow works exactly as before', async () => {
  const db = createFakeDb(base());
  await run(db, PLATFORM, { type: 'register_owner_invite', inviteId: INV1, emailKey: KEY, expectedSeq: 0 });
  await run(db, PLATFORM, { type: 'grant_owner_by_invite', uid: 'ownerN1', inviteId: INV1, profile: PROFILE });
  const owner = { kind: 'owner', uid: 'ownerN1' };
  assert.deepStrictEqual(await run(db, owner, { type: 'set_invite_current', emailKey: KEY2, inviteId: INV2 }), { ok: true, outcome: 'applied' });
  assert.deepStrictEqual(await run(db, owner, { type: 'grant_manager', uid: 'managerN1', rids: ['nb_centro'], inviteId: INV2, emailKey: KEY2, profile: { name: 'Gerente', email: 'g@n.hn' } }), { ok: true, outcome: 'applied' });
  assert.deepStrictEqual(db.get('brand_members/nb/owner_invite'), { current: INV1, email_key: KEY, seq: 2 }, 'the owner-invite record is untouched by manager ops');
  assert.strictEqual(db.get('member_of/managerN1/locations/nb_centro'), 'manager');
});
