'use strict';
// PAYOUTS S11 C1 (PLAN-payouts-s11-r1 §1 + DELTA (a'), advisor 12-02) — the per-manager «payouts.read» permission (portal Pagos, ruling A):
// stored at brand_members/{b}/manager_perms/{uid}.can_read_payouts, ABSENT = false. Its ONE writer is the owner's «Editar»
// (update_manager via teamUpdateManager / memberUpdate) with an OPTIONAL can_read_payouts: absent = keep, non-boolean = bad_perms. Never
// seeded by a grant or an invite; never written on migration; no new op, no new endpoint. Every cell runs the REAL writers (roster /
// team cores / invites) and the REAL resolver (membership.resolveAccess) over the in-memory RTDB stand-in.
const test = require('node:test');
const assert = require('node:assert');
const { createFakeDb } = require('../merchant/_fake-db');
const R = require('./roster');
const I = require('./invites');
const T = require('./team-core');
const M = require('./membership');
const PA = require('../payouts/pagos-access');

const base = () => ({
  brands: { tb: { name: 'TB', active: true, locations: { tb_centro: 'member', tb_sur: 'member', tb_norte: 'retired' }, activation: { state: 'on', since: 1 } } },
  restaurants: { tb_centro: { identity: { brand_id: 'tb' } }, tb_sur: { identity: { brand_id: 'tb' } }, tb_norte: { identity: { brand_id: 'tb' } } },
  brand_members: { tb: { owners: { ownerA: { granted_at: 1, granted_by: 'cli:op' } } } },
  platform_config: { membership_writes_enabled: true },
});
let clock = 1000;
const deps = (db) => ({ db, now: () => clock });
const owner = (uid) => ({ kind: 'owner', uid });
const ctx = (uid, token = {}) => ({ uid, token });
const grantMgr = (db, uid, rids, extra = {}) => R.mutateRoster(deps(db), 'tb', owner('ownerA'), { type: 'grant_manager', uid, rids, ...extra });
const perms = (db, uid) => db.get(`brand_members/tb/manager_perms/${uid}`);
const ridsOf = (db, uid) => Object.keys(db.get('brand_members/tb/managers') || {}).filter((rid) => db.get(`brand_members/tb/managers/${rid}/${uid}`)).sort();
// the «Editar» sheet as U1 sends it: the manager's CURRENT branches + menu permission, plus the payouts toggle
const editar = (db, actorUid, uid, extra) => T.teamUpdateManager(deps(db), ctx(actorUid), { brandId: 'tb', uid, rids: ridsOf(db, uid), can_edit_menu: (perms(db, uid) || {}).can_edit_menu === true, ...extra });
const setPayouts = (db, actorUid, uid, v) => editar(db, actorUid, uid, { can_read_payouts: v });
// the ONE per-branch predicate (payouts/pagos-access.js; PLAN-payouts-s11 r2 §A: membership.js stays unchanged)
const canPay = async (db, uid, rid = 'tb_centro') => { const r = await PA.payoutsReadAt({ db }, ctx(uid), rid); assert.strictEqual(r.ok, true, `premise: resolved (${r.code})`); return r.holds; };

test('C1-DEFAULT: a granted manager has NO payouts.read (absent = false); the grant never seeds it', async () => {
  const db = createFakeDb(base());
  assert.deepStrictEqual(await grantMgr(db, 'mgr001', ['tb_centro'], { can_edit_menu: true }), { ok: true, outcome: 'applied' });
  assert.deepStrictEqual(perms(db, 'mgr001'), { can_edit_menu: true }, 'the grant writes only the menu permission');   // kills_with: pay11-c1-default
  assert.strictEqual(await canPay(db, 'mgr001'), false);
  assert.strictEqual(await canPay(db, 'ownerA'), true, 'the owner reads Pagos');
});

test('C1-GRANT: the owner grants payouts.read through «Editar»; the resolver admits that manager at every branch they manage', async () => {
  const db = createFakeDb(base());
  await grantMgr(db, 'mgr001', ['tb_centro', 'tb_sur']);
  assert.deepStrictEqual(await setPayouts(db, 'ownerA', 'mgr001', true), { ok: true, outcome: 'applied' });
  assert.strictEqual(perms(db, 'mgr001').can_read_payouts, true);
  assert.strictEqual(await canPay(db, 'mgr001', 'tb_centro'), true);   // kills_with: pay11-c1-grant
  assert.strictEqual(await canPay(db, 'mgr001', 'tb_sur'), true);
  assert.deepStrictEqual(await setPayouts(db, 'ownerA', 'mgr001', true), { ok: true, outcome: 'noop' }, 'idempotent');
  assert.deepStrictEqual(await T.teamUpdateManager(deps(db), ctx('ownerA'), { brandId: 'tb', uid: 'nobody9', rids: ['tb_centro'], can_edit_menu: false, can_read_payouts: true }), { ok: false, code: 'not_a_manager' });
});

test('C1-NONBOOL: a non-boolean can_read_payouts is refused (bad_perms) and writes nothing', async () => {
  const db = createFakeDb(base());
  await grantMgr(db, 'mgr001', ['tb_centro']);
  const before = JSON.stringify(db.get('brand_members/tb'));
  for (const v of ['yes', 1, 0, null, {}, []]) {
    assert.deepStrictEqual(await setPayouts(db, 'ownerA', 'mgr001', v), { ok: false, code: 'bad_perms' }, JSON.stringify(v));   // kills_with: pay11-c1-nonbool
  }
  assert.strictEqual(JSON.stringify(db.get('brand_members/tb')), before);
});

test('C1-REVOKE: the owner revokes it; the resolver refuses at once', async () => {
  const db = createFakeDb(base());
  await grantMgr(db, 'mgr001', ['tb_centro']);
  await setPayouts(db, 'ownerA', 'mgr001', true);
  assert.deepStrictEqual(await setPayouts(db, 'ownerA', 'mgr001', false), { ok: true, outcome: 'applied' });
  assert.strictEqual(perms(db, 'mgr001').can_read_payouts, false);
  assert.strictEqual(await canPay(db, 'mgr001'), false);   // kills_with: pay11-c1-revoke
});

test('C1-NONOWNER: a manager (even one holding the key), a dispatcher, staff and a stranger can never set it', async () => {
  const db = createFakeDb({ ...base(), dispatchers: { disp001: true }, restaurants: { ...base().restaurants, tb_centro: { identity: { brand_id: 'tb' }, kitchen_staff: { staff001: true } } } });
  await grantMgr(db, 'mgr001', ['tb_centro']);
  await grantMgr(db, 'mgr002', ['tb_centro']);
  await setPayouts(db, 'ownerA', 'mgr001', true);
  for (const who of ['mgr001', 'disp001', 'staff001', 'nobody9']) {
    assert.deepStrictEqual(await setPayouts(db, who, 'mgr002', true), { ok: false, code: 'forbidden' }, who);   // kills_with: pay11-c1-nonowner
  }
  assert.deepStrictEqual(await setPayouts(db, 'mgr002', 'mgr002', true), { ok: false, code: 'forbidden' }, 'never self-granted');
  assert.strictEqual(perms(db, 'mgr002').can_read_payouts, undefined, 'nothing written');
  db.put('platform_config/membership_writes_enabled', false);
  assert.deepStrictEqual(await setPayouts(db, 'ownerA', 'mgr002', true), { ok: false, code: 'writes_disabled' }, 'the team-writes flag gates it like every team write');
});

test('C1-ABSENT: «Editar» without the key keeps a TRUE value (absent = keep), whatever else it changes', async () => {
  const db = createFakeDb(base());
  await grantMgr(db, 'mgr001', ['tb_centro']);
  await setPayouts(db, 'ownerA', 'mgr001', true);
  assert.deepStrictEqual(await T.teamUpdateManager(deps(db), ctx('ownerA'), { brandId: 'tb', uid: 'mgr001', rids: ['tb_centro', 'tb_sur'], can_edit_menu: true }), { ok: true, outcome: 'applied' });
  assert.deepStrictEqual(perms(db, 'mgr001'), { can_edit_menu: true, can_read_payouts: true }, 'update_manager without the key keeps it');   // kills_with: pay11-c1-absent
  assert.strictEqual(await canPay(db, 'mgr001', 'tb_sur'), true, 'an added branch is covered (the permission is per manager, never per branch)');
});

test('C1-MERGE: the menu toggle (set_manager_perms) keeps payouts.read (merge, never replace); the payouts toggle keeps the menu one', async () => {
  const db = createFakeDb(base());
  await grantMgr(db, 'mgr001', ['tb_centro'], { can_edit_menu: true });
  await setPayouts(db, 'ownerA', 'mgr001', true);
  assert.deepStrictEqual(perms(db, 'mgr001'), { can_edit_menu: true, can_read_payouts: true });
  assert.deepStrictEqual(await T.teamSetMenuPermission(deps(db), ctx('ownerA'), { brandId: 'tb', uid: 'mgr001', can_edit_menu: false }), { ok: true, outcome: 'applied' });
  assert.deepStrictEqual(perms(db, 'mgr001'), { can_edit_menu: false, can_read_payouts: true }, 'set_manager_perms keeps it');   // kills_with: pay11-c1-merge
  assert.deepStrictEqual(await T.teamSetMenuPermission(deps(db), ctx('ownerA'), { brandId: 'tb', uid: 'mgr001', can_edit_menu: true, can_read_payouts: false }), { ok: true, outcome: 'applied' });
  assert.deepStrictEqual(perms(db, 'mgr001'), { can_edit_menu: true, can_read_payouts: true }, 'the menu endpoint never writes the payouts key (named fields only)');
});

test('C1-LIVE: the live portal body (no key) leaves the roster byte-identical to today\'s writer — for a manager without and with the key', async () => {
  // today's live client: xpizza-portal/api.js:295 sends { brandId, uid, rids, can_edit_menu } only
  const live = (db, uid, rids, can_edit_menu) => T.teamUpdateManager(deps(db), ctx('ownerA'), { brandId: 'tb', uid, rids, can_edit_menu });
  const db = createFakeDb(base());
  await grantMgr(db, 'mgr001', ['tb_centro'], { can_edit_menu: false });
  await live(db, 'mgr001', ['tb_centro', 'tb_sur'], true);
  // the node today's (e6ba1065e) writer produces: perms = { can_edit_menu } exactly — no new key appears
  assert.deepStrictEqual(db.get('brand_members/tb/manager_perms'), { mgr001: { can_edit_menu: true } });   // kills_with: pay11-c1-live
  assert.deepStrictEqual(Object.keys(db.get('brand_members/tb')).sort(), ['managers', 'manager_perms', 'owners'].sort());
  assert.deepStrictEqual(await live(db, 'mgr001', ['tb_centro', 'tb_sur'], true), { ok: true, outcome: 'noop' }, 'an unchanged live body is still a noop');
  // and a manager who already holds the key: the live body changes only what it names
  await setPayouts(db, 'ownerA', 'mgr001', true);
  await live(db, 'mgr001', ['tb_centro'], false);
  assert.deepStrictEqual(db.get('brand_members/tb/manager_perms'), { mgr001: { can_edit_menu: false, can_read_payouts: true } });
});

test('C1-LASTREVOKE: removing the last branch clears it; a later re-grant starts without it', async () => {
  const db = createFakeDb(base());
  await grantMgr(db, 'mgr001', ['tb_centro']);
  await setPayouts(db, 'ownerA', 'mgr001', true);
  assert.deepStrictEqual(await T.teamRevoke(deps(db), ctx('ownerA'), { brandId: 'tb', uid: 'mgr001' }), { ok: true, outcome: 'applied' });
  assert.strictEqual(perms(db, 'mgr001'), null);
  await grantMgr(db, 'mgr001', ['tb_centro']);
  assert.strictEqual(await canPay(db, 'mgr001'), false);   // kills_with: pay11-c1-lastrevoke
});

test('C1-INVITE: an accepted invite seeds payouts.read = false; an invite never carries it', async () => {
  const db = createFakeDb(base());
  let tok = 0;
  const d = { ...deps(db), randomToken: () => `tok${String(++tok).padStart(4, '0')}AAAAAAAAAAAAAAAAAAAAAAA` };   // as roster.test.js
  const c = await I.createInvite(d, ctx('ownerA'), { name: 'Gerente Prueba', brandId: 'tb', rids: ['tb_centro'], email: 'newmgr1@m.hn', can_read_payouts: true });
  assert.strictEqual(c.ok, true);
  assert.strictEqual(db.get(`member_invites/${c.inviteId}/can_read_payouts`), null, 'the invite record never stores it');
  assert.deepStrictEqual(await I.acceptInvite(d, ctx('newMgr1', { email: 'newmgr1@m.hn', email_verified: true }), c.inviteId), { ok: true, outcome: 'granted' });
  assert.strictEqual(await canPay(db, 'newMgr1'), false);   // kills_with: pay11-c1-invite
});

test('C1-TABLE: payouts.read = owner at a member OR retired branch (history), manager WITH the key at a member branch only', () => {
  const holds = (facts, state, key) => PA.holdsFrom({ ok: true, facts: { owner: false, manager: false, manager_menu: false, dispatcher: false, staff: false, ...facts }, state }, key);
  assert.deepStrictEqual(holds({ owner: true }, 'member', false), { holds: true, role: 'owner' });
  assert.deepStrictEqual(holds({ owner: true }, 'retired', false), { holds: true, role: 'owner' }, 'the retired owner: history (advisor 12-02)');
  assert.deepStrictEqual(holds({ manager: true }, 'member', false), { holds: false, role: null }, 'a manager without the key');   // kills_with: pay11-c1-table
  assert.deepStrictEqual(holds({ manager: true }, 'member', true), { holds: true, role: 'manager' });
  assert.deepStrictEqual(holds({ manager: true }, 'retired', true), { holds: false, role: null }, 'a retired branch: managers lose it');
  assert.deepStrictEqual(holds({ manager: true }, 'staged', true), { holds: false, role: null }, 'a staged branch has no statements');
  assert.deepStrictEqual(holds({ owner: true }, 'staged', false), { holds: false, role: null });
  assert.deepStrictEqual(holds({}, 'member', true), { holds: false, role: null }, 'the key without a grant is nothing');
  assert.deepStrictEqual(holds({ dispatcher: true, staff: true }, 'member', true), { holds: false, role: null });
  assert.deepStrictEqual(PA.holdsFrom({ ok: false, code: 'unavailable' }, true), { holds: false, role: null });
});

test('C1-MEMBERSHIP-UNCHANGED: the location capability table, CAP_NAMES and the facts shape are e6ba1065e\'s (no payouts key there)', async () => {
  assert.ok(!M.CAP_NAMES.includes('payouts.read'));   // kills_with: pay11-c1-membership
  const db = createFakeDb(base());
  await grantMgr(db, 'mgr001', ['tb_centro']);
  await setPayouts(db, 'ownerA', 'mgr001', true);
  assert.deepStrictEqual(Object.keys((await M.resolveAccess({ db }, ctx('mgr001'), 'tb_centro')).facts), ['owner', 'manager', 'manager_menu', 'dispatcher', 'staff']);
});

test('C1-503: a failed authorization read is unavailable (never a lower answer)', async () => {
  const db = createFakeDb(base());
  await grantMgr(db, 'mgr001', ['tb_centro']);
  db.failReads.add('brand_members/tb/manager_perms/mgr001/can_read_payouts');   // ONLY the key leaf: resolveAccess's own perms read still succeeds
  assert.deepStrictEqual(await PA.payoutsReadAt({ db }, ctx('mgr001'), 'tb_centro'), { ok: false, code: 'unavailable' });   // kills_with: pay11-c1-503
});

test('C1-LIST: the owner\'s team list shows each manager\'s payouts.read (the U1 Equipos toggle reads it)', async () => {
  const db = createFakeDb(base());
  await grantMgr(db, 'mgr001', ['tb_centro']);
  await grantMgr(db, 'mgr002', ['tb_sur']);
  await setPayouts(db, 'ownerA', 'mgr002', true);
  const l = await T.teamList(deps(db), ctx('ownerA'), { brandId: 'tb' });
  assert.deepStrictEqual(l.managers.map((m) => [m.uid, m.can_read_payouts]), [['mgr001', undefined], ['mgr002', true]], 'present only when granted: every existing list body stays byte-identical');   // kills_with: pay11-c1-list
});
