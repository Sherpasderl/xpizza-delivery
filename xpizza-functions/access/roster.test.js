'use strict';
// PLAN-portal-membership r3 §5 / §10 + OWNER DECISIONS (2026-10-19) — the ONE writer (mutateRoster), invite links and the team
// cores, over the in-memory RTDB stand-in. ONE owner per brand (CLI bootstrap / transfer only); the owner invites «Gerente de
// sucursal» users (one or more branches) and toggles their «Puede editar el menú y los precios».
const test = require('node:test');
const assert = require('node:assert');
const { createFakeDb } = require('../merchant/_fake-db');
const R = require('./roster');
const I = require('./invites');
const { myLocations, resolveAccess } = require('./membership');

const legacy = (rid) => ({ name: rid, active: true, locations: { [rid]: 'member' }, activation: { state: 'legacy', since: 1 } });
const base = () => ({
  brands: { x_pizza: legacy('x_pizza'),
            tb: { name: 'TB', active: true, locations: { tb_centro: 'member', tb_sur: 'member', tb_norte: 'retired' }, activation: { state: 'on', since: 1 } } },
  restaurants: { x_pizza: { identity: { name: 'X' } }, tb_centro: { identity: { brand_id: 'tb' } }, tb_sur: { identity: { brand_id: 'tb' } }, tb_norte: { identity: { brand_id: 'tb' } } },
  brand_members: { tb: { owners: { ownerA: { granted_at: 1, granted_by: 'cli:op' } } } },
});
const CLI = { kind: 'cli', operator: 'op' };
const owner = (uid) => ({ kind: 'owner', uid });
let clock = 1000;
const deps = (db) => ({ db, now: () => clock });
let tok = 0;
const randomToken = () => `tok${String(++tok).padStart(4, '0')}AAAAAAAAAAAAAAAAAAAAAAA`;
const acc = (uid, extra = {}) => ({ uid, token: { email: `${uid.toLowerCase()}@m.hn`, email_verified: true, ...extra } });   // email-link sign-in
const mail = (uid) => `${uid.toLowerCase()}@m.hn`;
const grantMgr = (db, uid, rids, extra = {}) => R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'grant_manager', uid, rids, ...extra });

test('ONE owner per brand: bootstrap (CLI, empty roster, idempotent) and transfer (CLI) are the only owner ops — never callable', async () => {
  const db = createFakeDb(base());
  assert.deepStrictEqual(R.CALLABLE_OPS, ['grant_manager', 'revoke_manager', 'set_manager_perms', 'update_manager'], 'no owner op is callable');
  assert.deepStrictEqual(await R.mutateRoster(deps(db), 'x_pizza', CLI, { type: 'bootstrap_owner', uid: 'ownerX1' }), { ok: false, code: 'bad_profile' }, 'an ownership grant without a name is refused (codex T-c build r1)');
  assert.deepStrictEqual(await R.mutateRoster(deps(db), 'x_pizza', CLI, { type: 'bootstrap_owner', uid: 'ownerX1', profile: { name: 'Dueña Uno', email: 'd1@x.hn' } }), { ok: true, outcome: 'applied' });
  assert.deepStrictEqual(db.get('brand_members/x_pizza/profiles/ownerX1'), { name: 'Dueña Uno', email: 'd1@x.hn' }, 'the profile lands in the SAME transaction');
  assert.strictEqual(db.get('member_of/ownerX1/brands/x_pizza'), 'owner');
  assert.deepStrictEqual(await R.mutateRoster(deps(db), 'x_pizza', CLI, { type: 'bootstrap_owner', uid: 'ownerX1', profile: { name: 'Dueña Uno', email: 'd1@x.hn' } }), { ok: true, outcome: 'noop' }, 'idempotent');
  assert.deepStrictEqual(await R.mutateRoster(deps(db), 'x_pizza', CLI, { type: 'bootstrap_owner', uid: 'otherX9', profile: { name: 'Dueña Uno', email: 'd1@x.hn' } }), { ok: false, code: 'roster_not_empty' });
  // an OWNER actor can never run an owner op (no co-owners, no self-transfer)
  assert.deepStrictEqual(await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'transfer_owner', uid: 'ownerZ9', profile: { name: 'Dueña Nueva', email: 'd@x.hn' } }), { ok: false, code: 'forbidden' });
  assert.deepStrictEqual(await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'bootstrap_owner', uid: 'ownerZ9', profile: { name: 'Dueña Uno', email: 'd1@x.hn' } }), { ok: false, code: 'forbidden' });
  // the platform transfer: the old owner is REPLACED (exactly one), index follows
  assert.deepStrictEqual(await R.mutateRoster(deps(db), 'tb', CLI, { type: 'transfer_owner', uid: 'ownerB', profile: { name: 'Dueña Nueva', email: 'd@x.hn' } }), { ok: true, outcome: 'applied' });
  assert.deepStrictEqual(Object.keys(db.get('brand_members/tb/owners')), ['ownerB']);
  assert.deepStrictEqual([db.get('member_of/ownerB/brands/tb'), db.get('member_of/ownerA/brands/tb')], ['owner', null]);
  assert.deepStrictEqual(await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'grant_manager', uid: 'mgr001', rids: ['tb_centro'] }), { ok: false, code: 'forbidden' }, 'the former owner has no authority');
});

test('managers: the owner grants one or more branches (several managers per branch allowed); revoke one branch or all', async () => {
  const db = createFakeDb(base());
  assert.deepStrictEqual(await R.mutateRoster(deps(db), 'tb', owner('nobody1'), { type: 'grant_manager', uid: 'mgr001', rids: ['tb_centro'] }), { ok: false, code: 'forbidden' });
  assert.deepStrictEqual(await grantMgr(db, 'mgr001', ['tb_centro', 'tb_sur']), { ok: true, outcome: 'applied' });
  assert.deepStrictEqual(await grantMgr(db, 'mgr002', ['tb_centro']), { ok: true, outcome: 'applied' }, 'a second manager on the same branch');
  assert.deepStrictEqual(Object.keys(db.get('brand_members/tb/managers/tb_centro')).sort(), ['mgr001', 'mgr002']);
  assert.deepStrictEqual(db.get('member_of/mgr001/locations'), { tb_centro: 'manager', tb_sur: 'manager' });
  assert.deepStrictEqual((await myLocations({ db }, { uid: 'mgr001', token: {} })).map((l) => l.rid), ['tb_centro', 'tb_sur'], 'the real reader sees the real writer');
  assert.deepStrictEqual(await grantMgr(db, 'mgr003', ['tb_norte']), { ok: false, code: 'location_not_member' }, 'a retired branch');
  assert.deepStrictEqual(await grantMgr(db, 'mgr003', ['x_pizza']), { ok: false, code: 'location_not_member' }, 'another brand\'s branch');
  assert.deepStrictEqual(await grantMgr(db, 'mgr003', ['tb_centro', 'tb_centro']), { ok: false, code: 'bad_rids' });
  assert.deepStrictEqual(await grantMgr(db, 'mgr003', []), { ok: false, code: 'bad_rids' });
  // revoke ONE branch, then ALL
  assert.deepStrictEqual(await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'revoke_manager', uid: 'mgr001', rid: 'tb_sur' }), { ok: true, outcome: 'applied' });
  assert.deepStrictEqual(db.get('member_of/mgr001/locations'), { tb_centro: 'manager' });
  assert.deepStrictEqual(await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'revoke_manager', uid: 'mgr001' }), { ok: true, outcome: 'applied' });
  assert.strictEqual(db.get('brand_members/tb/managers/tb_centro/mgr001'), null);
  // a revoke works after retirement (cleanup)
  db.put('brand_members/tb/managers/tb_norte/mgr009', { granted_at: 1, granted_by: 'ownerA', can_edit_menu: false });
  assert.deepStrictEqual(await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'revoke_manager', uid: 'mgr009', rid: 'tb_norte' }), { ok: true, outcome: 'applied' });
});

test('«Puede editar el menú y los precios»: a toggle on the manager\'s grant, set by the owner, read by the resolver', async () => {
  const db = createFakeDb(base());
  await grantMgr(db, 'mgr010', ['tb_centro', 'tb_sur']);
  const before = await resolveAccess({ db }, { uid: 'mgr010', token: {} }, 'tb_centro');
  assert.ok(!before.caps.includes('catalog.edit') && before.caps.includes('availability.set'), 'off by default');
  assert.deepStrictEqual(await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'set_manager_perms', uid: 'mgr010', can_edit_menu: true }), { ok: true, outcome: 'applied' });
  assert.deepStrictEqual(db.get('brand_members/tb/manager_perms/mgr010'), { can_edit_menu: true }, 'ONE per-manager setting (not per branch)');
  assert.strictEqual(db.get('brand_members/tb/managers/tb_sur/mgr010/can_edit_menu'), null, 'the branch grant carries no copy');
  const after = await resolveAccess({ db }, { uid: 'mgr010', token: {} }, 'tb_centro');
  for (const c of ['catalog.read_editor', 'catalog.edit', 'catalog.add_product', 'catalog.reset_draft', 'catalog.request_publish']) assert.ok(after.caps.includes(c), c);
  assert.ok(!after.caps.includes('catalog.publish'), '🔴 the owner publishes; the permitted manager sends to the owner (G7a A1 (owner 2026-12-12, P2-13 = A))');
  assert.ok(!after.caps.includes('catalog.fiscal_ack'), '🔴 the fiscal acknowledgement stays OWNER-only');
  assert.deepStrictEqual(await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'set_manager_perms', uid: 'mgr010', can_edit_menu: true }), { ok: true, outcome: 'noop' });
  assert.deepStrictEqual(await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'set_manager_perms', uid: 'nobody9', can_edit_menu: true }), { ok: false, code: 'not_a_manager' });
  assert.deepStrictEqual(await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'set_manager_perms', uid: 'mgr010', can_edit_menu: 'yes' }), { ok: false, code: 'bad_perms' });
  // the grant carries the toggle from the start too
  await grantMgr(db, 'mgr011', ['tb_sur'], { can_edit_menu: true });
  assert.ok((await resolveAccess({ db }, { uid: 'mgr011', token: {} }, 'tb_sur')).caps.includes('catalog.edit'));
});

test('actor authority re-validated INSIDE the transaction: a transfer lands between the read and the commit → the old owner is refused', async () => {
  const db = createFakeDb(base());
  db.hooks.onTxn = async () => { await R.mutateRoster(deps(db), 'tb', CLI, { type: 'transfer_owner', uid: 'ownerB', profile: { name: 'Dueña Nueva', email: 'd@x.hn' } }); };
  assert.deepStrictEqual(await grantMgr(db, 'mgr020', ['tb_centro']), { ok: false, code: 'forbidden' });
  assert.strictEqual(db.get('brand_members/tb/managers'), null);
});

test('member_of failure after commit is swallowed (reconcile repairs it); the grant stands', async () => {
  const db = createFakeDb(base());
  const realRef = db.ref;
  db.ref = (p) => { const r = realRef(p); if (!p) return { ...r, update: async () => { throw new Error('index down'); } }; return r; };
  const logs = [];
  const r = await R.mutateRoster({ db, now: () => clock, log: (k) => logs.push(k) }, 'tb', owner('ownerA'), { type: 'grant_manager', uid: 'mgr030', rids: ['tb_centro'] });
  assert.deepStrictEqual(r, { ok: true, outcome: 'applied' });
  assert.ok(db.get('brand_members/tb/managers/tb_centro/mgr030'));
  assert.deepStrictEqual(logs, ['member_of_update_failed']);
});

test('invite marker is checked INSIDE every grant: overlapping recoveries + a revoke between them → no re-grant', async () => {
  const db = createFakeDb(base());
  const K = I.emailKey('mgr040@m.hn');
  await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'set_invite_current', emailKey: K, inviteId: 'inviteAAAAAAAAAAAAAAAAAAAA' });
  const op = { type: 'grant_manager', uid: 'mgr040', rids: ['tb_centro'], inviteId: 'inviteAAAAAAAAAAAAAAAAAAAA', emailKey: K };
  assert.deepStrictEqual(await R.mutateRoster(deps(db), 'tb', owner('ownerA'), op), { ok: true, outcome: 'applied' }, 'recovery 1 applies');
  await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'revoke_manager', uid: 'mgr040' });
  assert.deepStrictEqual(await R.mutateRoster(deps(db), 'tb', owner('ownerA'), op), { ok: true, outcome: 'already_applied' }, 'recovery 2 (read "absent" earlier) runs now');
  assert.strictEqual(db.get('brand_members/tb/managers'), null, 'the manager stays revoked');
  assert.ok(db.get('brand_members/tb/invite_applied/inviteAAAAAAAAAAAAAAAAAAAA'), 'the marker is kept after the revoke');
});

test('invites: owner-only, «Gerente de sucursal» with branches + toggle, bound to the invitee\'s VERIFIED email; accept → granted; replay → consumed', async () => {
  const db = createFakeDb(base());
  const d = { ...deps(db), randomToken };
  assert.deepStrictEqual(await I.createInvite(d, { uid: 'nobody1', token: {} }, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_centro'], email: mail('x') }), { ok: false, code: 'forbidden' });
  assert.strictEqual((await I.createInvite(d, { uid: 'ownerA', token: {} }, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_norte'], email: mail('x') })).code, 'location_not_member');
  assert.strictEqual((await I.createInvite(d, { uid: 'ownerA', token: {} }, { name: 'Gerente Prueba', brandId: 'tb', rids: [], email: mail('x') })).code, 'bad_rids');
  const c = await I.createInvite(d, { uid: 'ownerA', token: {} }, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_sur', 'tb_centro'], email: mail('newMgr1'), can_edit_menu: true });
  assert.ok(c.ok && c.expires_at === clock + I.TTL_MS);
  assert.deepStrictEqual(db.get(`member_invites/${c.inviteId}/rids`), ['tb_centro', 'tb_sur']);
  assert.deepStrictEqual(await I.acceptInvite(d, acc('newMgr1', { customer: true }), c.inviteId), { ok: false, code: 'forbidden' });
  assert.deepStrictEqual(await I.acceptInvite(d, acc('newMgr1'), c.inviteId), { ok: true, outcome: 'granted' });
  assert.deepStrictEqual(db.get('brand_members/tb/manager_perms/newMgr1'), { can_edit_menu: true }, 'the invite seeds the new manager\'s setting');
  assert.deepStrictEqual(await I.acceptInvite(d, acc('newMgr1'), c.inviteId), { ok: true, outcome: 'consumed' });
  assert.deepStrictEqual(await I.acceptInvite(d, acc('otherU1'), c.inviteId), { ok: false, code: 'email_mismatch' }, 'another account never reaches the invite');
  // RECIPIENT BINDING (email invites): another verified mailbox, or an unverified token, cannot accept — the invite stays open
  const b2 = await I.createInvite(d, { uid: 'ownerA', token: {} }, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_centro'], email: ' Real.Mgr@M.hn ' });
  assert.strictEqual(db.get(`member_invites/${b2.inviteId}/email`), 'real.mgr@m.hn', 'normalized');
  assert.deepStrictEqual(await I.acceptInvite(d, { uid: 'thief001', token: { email: 'thief@m.hn', email_verified: true } }, b2.inviteId), { ok: false, code: 'email_mismatch' });
  assert.deepStrictEqual(await I.acceptInvite(d, { uid: 'thief001', token: { email: 'real.mgr@m.hn', email_verified: false } }, b2.inviteId), { ok: false, code: 'email_unverified' });
  assert.deepStrictEqual(await I.acceptInvite(d, { uid: 'thief001', token: { email: 'real.mgr@m.hn' } }, b2.inviteId), { ok: false, code: 'email_unverified' });
  assert.strictEqual(db.get(`member_invites/${b2.inviteId}/state`), 'open', 'still open for its real recipient');
  assert.deepStrictEqual(await I.acceptInvite(d, { uid: 'realMgr1', token: { email: 'REAL.mgr@m.hn', email_verified: true } }, b2.inviteId), { ok: true, outcome: 'granted' });
  assert.strictEqual((await I.createInvite(d, { uid: 'ownerA', token: {} }, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_centro'], email: 'not-an-email' })).code, 'bad_email');
});

test('invites: crash → revoke → retry never re-grants; in-flight retry → pending; expired; inviter lost authority (transfer) → cancelled', async () => {
  const db = createFakeDb(base());
  const d = { ...deps(db), randomToken };
  const c = await I.createInvite(d, { uid: 'ownerA', token: {} }, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_centro'], email: mail('mgrX01') });
  db.put(`member_invites/${c.inviteId}/state`, 'consuming');
  db.put(`member_invites/${c.inviteId}/consuming`, { by: 'mgrX01', at: clock });
  await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'grant_manager', uid: 'mgrX01', rids: ['tb_centro'], inviteId: c.inviteId, emailKey: I.emailKey(mail('mgrX01')) });
  assert.deepStrictEqual(await I.acceptInvite(d, acc('mgrX01'), c.inviteId), { ok: false, code: 'pending' }, 'inside the in-flight window');
  await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'revoke_manager', uid: 'mgrX01' });
  clock += I.INFLIGHT_MS + 1;
  assert.deepStrictEqual(await I.acceptInvite(d, acc('mgrX01'), c.inviteId), { ok: true, outcome: 'consumed' });
  assert.strictEqual(db.get('brand_members/tb/managers'), null, '🔴 the revoked manager is NOT re-granted');
  const e = await I.createInvite(d, { uid: 'ownerA', token: {} }, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_centro'], email: mail('late001') });
  clock += I.TTL_MS + 1;
  assert.deepStrictEqual(await I.acceptInvite(d, acc('late001'), e.inviteId), { ok: false, code: 'expired' });
  const g = await I.createInvite(d, { uid: 'ownerA', token: {} }, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_centro'], email: mail('wouldBe1') });
  await R.mutateRoster(deps(db), 'tb', CLI, { type: 'transfer_owner', uid: 'ownerB', profile: { name: 'Dueña Nueva', email: 'd@x.hn' } });   // the platform transfers the brand
  assert.deepStrictEqual(await I.acceptInvite(d, acc('wouldBe1'), g.inviteId), { ok: false, code: 'inviter_not_authorized' });
  assert.strictEqual(db.get(`member_invites/${g.inviteId}/state`), 'cancelled', 'an outstanding invite dies with its issuer\'s authority');
  assert.strictEqual(db.get('brand_members/tb/managers/tb_centro/wouldBe1'), null);
});

test('invites: cancel (the brand\'s owner only); a cancelled link refuses', async () => {
  const db = createFakeDb(base());
  const d = { ...deps(db), randomToken };
  const c = await I.createInvite(d, { uid: 'ownerA', token: {} }, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_centro'], email: mail('someone1') });
  assert.deepStrictEqual(await I.cancelInvite(d, { uid: 'nobody1', token: {} }, c.inviteId), { ok: false, code: 'forbidden' });
  assert.deepStrictEqual(await I.cancelInvite(d, { uid: 'ownerA', token: {} }, c.inviteId), { ok: true });
  assert.deepStrictEqual(await I.acceptInvite(d, acc('someone1'), c.inviteId), { ok: false, code: 'cancelled' });
  assert.deepStrictEqual(await I.acceptInvite(d, acc('someone1'), 'tooShort'), { ok: false, code: 'bad_invite' });
});

test('team-core: every write refuses while membership_writes_enabled is OFF (the freeze); owner-only; list shows branches + toggle', async () => {
  const T = require('./team-core');
  const db = createFakeDb(base());
  const d = { ...deps(db), randomToken };
  const own = { uid: 'ownerA', token: {} };
  for (const [name, fn, body] of [['invite', T.teamInvite, { brandId: 'tb', rids: ['tb_centro'] }],
    ['cancel', T.teamCancelInvite, { inviteId: 'inviteAAAAAAAAAAAAAAAAAAAA' }], ['accept', T.teamAcceptInvite, { inviteId: 'inviteAAAAAAAAAAAAAAAAAAAA' }],
    ['revoke', T.teamRevoke, { brandId: 'tb', uid: 'mgr001' }], ['perms', T.teamSetMenuPermission, { brandId: 'tb', uid: 'mgr001', can_edit_menu: true }]]) {
    assert.deepStrictEqual(await fn(d, own, body), { ok: false, code: 'writes_disabled' }, `${name} refused while the flag is off`);
  }
  db.put('platform_config/membership_writes_enabled', 'true');   // not the boolean true → still off
  assert.strictEqual((await T.teamInvite(d, own, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_centro'], email: mail('mgrT001') })).code, 'writes_disabled');
  db.put('platform_config/membership_writes_enabled', true);
  const inv = await T.teamInvite(d, own, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_centro', 'tb_sur'], email: mail('mgrT001') });
  assert.ok(inv.ok);
  assert.deepStrictEqual(await T.teamAcceptInvite(d, acc('mgrT001'), { inviteId: inv.inviteId }), { ok: true, outcome: 'granted', password_set: false });
  assert.deepStrictEqual(await T.teamSetMenuPermission(d, own, { brandId: 'tb', uid: 'mgrT001', can_edit_menu: true }), { ok: true, outcome: 'applied' });
  assert.deepStrictEqual(await T.teamList(d, own, { brandId: 'tb' }), { ok: true, owner: { uid: 'ownerA', name: null, email: null },
    managers: [{ uid: 'mgrT001', name: 'Gerente Prueba', email: mail('mgrT001').toLowerCase(), rids: ['tb_centro', 'tb_sur'], can_edit_menu: true }], pending: [], uses_platform_factura: false });
  assert.deepStrictEqual(await T.teamSetMenuPermission(d, { uid: 'mgrT001', token: {} }, { brandId: 'tb', uid: 'mgrT001', can_edit_menu: false }), { ok: false, code: 'forbidden' }, 'a manager cannot change roles');
  assert.deepStrictEqual(await T.teamRevoke(d, own, { brandId: 'tb', uid: 'mgrT001', rid: 'tb_sur' }), { ok: true, outcome: 'applied' });
  assert.deepStrictEqual(await T.teamList(d, { uid: 'mgrT001', token: {} }, { brandId: 'tb' }), { ok: false, code: 'forbidden' });
  assert.deepStrictEqual(await T.teamList(d, { uid: 'ownerA', token: { handheld: true } }, { brandId: 'tb' }), { ok: false, code: 'forbidden' });
  // Codex #824 P2 (the same class, every resolver): the owner grant is the caller's OWN stored record — a uid that matches a name every object inherits owns nothing
  for (const uid of ['__proto__', 'constructor', 'toString']) assert.deepStrictEqual(await T.teamList(d, { uid, token: {} }, { brandId: 'tb' }), { ok: false, code: 'forbidden' }, `🔴 ${uid} is not an owner`);
});

test('SUPERSESSION (codex build r1 P1-2): A, then B for the same email; accept B; revoke; accept A → refused (A is not current)', async () => {
  const db = createFakeDb(base());
  const d = { ...deps(db), randomToken };
  const A = await I.createInvite(d, { uid: 'ownerA', token: {} }, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_centro'], email: mail('mgrS01') });
  const B = await I.createInvite(d, { uid: 'ownerA', token: {} }, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_centro', 'tb_sur'], email: mail('mgrS01') });
  assert.strictEqual(db.get(`member_invites/${A.inviteId}/state`), 'superseded', 'the predecessor is marked superseded');
  assert.deepStrictEqual(await I.acceptInvite(d, acc('mgrS01'), B.inviteId), { ok: true, outcome: 'granted' });
  await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'revoke_manager', uid: 'mgrS01' });
  assert.deepStrictEqual(await I.acceptInvite(d, acc('mgrS01'), A.inviteId), { ok: false, code: 'superseded' });
  assert.strictEqual(db.get('brand_members/tb/managers'), null, '🔴 the revoked manager is not re-granted by an older invite');
  // even if A's record were still "open" (a lost state write), the roster pointer refuses it inside the grant transaction
  const A2 = await I.createInvite(d, { uid: 'ownerA', token: {} }, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_centro'], email: mail('mgrS02') });
  await I.createInvite(d, { uid: 'ownerA', token: {} }, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_centro'], email: mail('mgrS02') });
  db.put(`member_invites/${A2.inviteId}/state`, 'open');
  assert.deepStrictEqual(await I.acceptInvite(d, acc('mgrS02'), A2.inviteId), { ok: false, code: 'superseded' });
  assert.strictEqual(db.get(`member_invites/${A2.inviteId}/state`), 'superseded');
});

// Codex #906 Q1: the roster transaction can COMMIT and still report a failure. Before the fix the new invite was then cancelled while
// the roster already pointed at it — and, on a reissue, the predecessor was no longer current either: BOTH links dead.
test('RECOVERY (Codex #906): a roster write that commits and then reports a failure keeps the invite it registered — create and reissue', async () => {
  const { fakeRtdb } = require('../test/_fake-rtdb-sdk');
  const db = fakeRtdb(base(), { strict: true });
  const d = { ...deps(db), randomToken };
  const ctx = { uid: 'ownerA', token: {} };
  const K = I.emailKey(mail('mgrR01'));
  // create: the pointer write commits, the SDK then throws
  db.failAfter['brand_members/tb'] = true;
  const A = await I.createInvite(d, ctx, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_centro'], email: mail('mgrR01') });
  assert.strictEqual(A.ok, true, `🔴 RECOVERY: the registered invite is answered as created (${JSON.stringify(A)})`);
  assert.deepStrictEqual([db.get(`brand_members/tb/invites_current/${K}`), db.get(`member_invites/${A.inviteId}/state`)], [A.inviteId, 'open'], '🔴 RECOVERY: the roster points at it and it stays open');
  assert.deepStrictEqual(Object.keys(A).sort(), ['email', 'expires_at', 'inviteId', 'name', 'ok'], 'the same reply shape as an ordinary create');
  // reissue: the same failure — the NEW link is the live one, the old one is superseded; never both dead
  db.failAfter['brand_members/tb'] = true;
  const B = await I.reissueInvite(d, ctx, A.inviteId);
  assert.strictEqual(B.ok, true, `🔴 RECOVERY: the reissue is answered with its new link (${JSON.stringify(B)})`);
  assert.deepStrictEqual([db.get(`brand_members/tb/invites_current/${K}`), db.get(`member_invites/${B.inviteId}/state`), db.get(`member_invites/${A.inviteId}/state`)], [B.inviteId, 'open', 'superseded'], '🔴 RECOVERY: the new link is current and open, the old one superseded');
  assert.deepStrictEqual(await I.acceptInvite(d, acc('mgrR01'), B.inviteId), { ok: true, outcome: 'granted' }, '🔴 RECOVERY: the invitee accepts the new link');
  assert.ok(db.get('brand_members/tb/managers/tb_centro/mgrR01'));
  // a REAL refusal (the roster write did not land): the new invite is cancelled, the pointer and the predecessor are untouched
  const C = await I.createInvite(d, ctx, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_sur'], email: mail('mgrR02') });
  const K2 = I.emailKey(mail('mgrR02'));
  db.hooks['brand_members/tb'] = async () => { await db.ref('brand_members/tb/owners').set({ ownerZ: { granted_at: 2, granted_by: 'cli:op' } }); };   // the caller stops being the owner before the transaction
  const D = await I.createInvite(d, ctx, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_sur'], email: mail('mgrR02') });
  assert.strictEqual(D.ok, false, `a refused roster write fails the create (${JSON.stringify(D)})`);
  const made = Object.keys(db.get('member_invites')).filter((k) => ![A.inviteId, B.inviteId, C.inviteId].includes(k));
  assert.deepStrictEqual([made.length, db.get(`member_invites/${made[0]}/state`), db.get(`brand_members/tb/invites_current/${K2}`), db.get(`member_invites/${C.inviteId}/state`)], [1, 'cancelled', C.inviteId, 'open'], '🔴 RECOVERY: an invite the roster does not point at is cancelled; the current one is untouched');
  // the pointer cannot be read after a reported failure: nothing is cancelled
  const db2 = fakeRtdb(base(), { strict: true }); const d2 = { ...deps(db2), randomToken };
  db2.failAfter['brand_members/tb'] = true;
  const realRef = db2.ref.bind(db2); let armed = false;
  db2.ref = (p) => { const r = realRef(p); if (armed && /^brand_members\/tb\/invites_current\//.test(String(p))) return { ...r, once: async () => { throw new Error('read down'); } }; return r; };
  const K3 = I.emailKey(mail('mgrR03'));
  const orig = db2.failAfter; void orig;
  const p = I.createInvite({ ...d2, db: db2 }, ctx, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_centro'], email: mail('mgrR03') });
  db2.hooks['brand_members/tb'] = async () => { armed = true; };   // the read of `prev` passed; every later pointer read fails
  const E = await p;
  assert.deepStrictEqual(E, { ok: false, code: 'unavailable' }, `an unreadable pointer is an outage (${JSON.stringify(E)})`);
  const cur3 = db2.get(`brand_members/tb/invites_current/${K3}`);
  assert.strictEqual(db2.get(`member_invites/${cur3}/state`), 'open', '🔴 RECOVERY: with the pointer unreadable nothing is cancelled');
});

test('reissue: a fresh link for the same scope; the old link is superseded; cancel clears the current pointer', async () => {
  const db = createFakeDb(base());
  const d = { ...deps(db), randomToken };
  const A = await I.createInvite(d, { uid: 'ownerA', token: {} }, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_sur'], email: mail('mgrR01'), can_edit_menu: true });
  assert.deepStrictEqual(await I.reissueInvite(d, { uid: 'nobody1', token: {} }, A.inviteId), { ok: false, code: 'forbidden' });
  const B = await I.reissueInvite(d, { uid: 'ownerA', token: {} }, A.inviteId);
  assert.ok(B.ok && B.inviteId !== A.inviteId);
  assert.deepStrictEqual([db.get(`member_invites/${A.inviteId}/state`), db.get(`member_invites/${B.inviteId}/rids`), db.get(`member_invites/${B.inviteId}/can_edit_menu`)], ['superseded', ['tb_sur'], true]);
  assert.deepStrictEqual(await I.acceptInvite(d, acc('mgrR01'), A.inviteId), { ok: false, code: 'superseded' });
  assert.deepStrictEqual(await I.cancelInvite(d, { uid: 'ownerA', token: {} }, B.inviteId), { ok: true });
  assert.strictEqual(db.get(`brand_members/tb/invites_current/${I.emailKey(mail('mgrR01'))}`), null, 'a cancel clears the pointer');
  assert.deepStrictEqual(await I.acceptInvite(d, acc('mgrR01'), B.inviteId), { ok: false, code: 'cancelled' });
});

test('PER-MANAGER permission (codex build r1 P2-3): branches never diverge; an invite cannot re-enable what the owner disabled', async () => {
  const db = createFakeDb(base());
  const d = { ...deps(db), randomToken };
  const T = require('./team-core');
  db.put('platform_config/membership_writes_enabled', true);
  // branch A with the toggle OFF; then an invite to branch B with it ON → the CURRENT (off) setting stands for BOTH branches
  await grantMgr(db, 'mgrP01', ['tb_centro'], { can_edit_menu: false });
  const inv = await I.createInvite(d, { uid: 'ownerA', token: {} }, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_sur'], email: mail('mgrP01'), can_edit_menu: true });
  assert.deepStrictEqual(await I.acceptInvite(d, acc('mgrP01'), inv.inviteId), { ok: true, outcome: 'granted' });
  for (const rid of ['tb_centro', 'tb_sur']) assert.ok(!(await resolveAccess({ db }, acc('mgrP01'), rid)).caps.includes('catalog.edit'), `${rid}: off`);
  // the owner turns it ON → both branches; then OFF; a pending invite (created while ON) cannot turn it back on
  await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'set_manager_perms', uid: 'mgrP01', can_edit_menu: true });
  for (const rid of ['tb_centro', 'tb_sur']) assert.ok((await resolveAccess({ db }, acc('mgrP01'), rid)).caps.includes('catalog.edit'), `${rid}: on`);
  await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'revoke_manager', uid: 'mgrP01', rid: 'tb_sur' });
  const pending = await I.createInvite(d, { uid: 'ownerA', token: {} }, { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_sur'], email: mail('mgrP01'), can_edit_menu: true });
  await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'set_manager_perms', uid: 'mgrP01', can_edit_menu: false });
  assert.deepStrictEqual(await I.acceptInvite(d, acc('mgrP01'), pending.inviteId), { ok: true, outcome: 'granted' });
  assert.deepStrictEqual(db.get('brand_members/tb/manager_perms/mgrP01'), { can_edit_menu: false }, 'acceptance applies the CURRENT setting');
  { const e = (await T.teamList(d, { uid: 'ownerA', token: {} }, { brandId: 'tb' })).managers.find((x) => x.uid === 'mgrP01'); assert.deepStrictEqual({ rids: e.rids, can_edit_menu: e.can_edit_menu }, { rids: ['tb_centro', 'tb_sur'], can_edit_menu: false }, 'teamList: the one real value'); }
  // losing the last branch drops the setting; a new invite seeds a fresh one
  await R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'revoke_manager', uid: 'mgrP01' });
  assert.strictEqual(db.get('brand_members/tb/manager_perms/mgrP01'), null);
});
