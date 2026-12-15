'use strict';
// G6 S4 / B13 (PLAN-5f-G6-B13-admin-cores r0 D-4, r1 §1, §2, §7) — THE OWNER INVITE on the SAME invite machinery as the team's.
// Created only by the platform (the Sherpa-admin cores call createOwnerInvite / resendOwnerInvite; no merchant function takes a kind),
// accepted through the ordinary acceptInvite by the person whose VERIFIED email it names, and shown by the ordinary preview.
//   OI-CREATE    the invite record (kind 'owner', no rids) and the roster pointer at revision 1
//   OI-ACCEPT    the emailed-link flow: preview → verified sign-in → accept ⇒ the roster has the owner; wrong / unverified email refused
//   OI-REPLAY    the grant committed and the process died before the invite was marked consumed ⇒ the retry finishes it, one owner
//   OI-RESEND    a resend supersedes: the old link is dead, the new one grants; a stale revision is refused; an accepted invite cannot be resent
//   OI-RACE      an acceptance overlapping a resend: exactly one wins, the other is superseded
//   OI-SECOND    an owned brand takes no further owner invite
//   OI-PREVIEW   { kind:'owner', state, brand_name } from the BRAND record — no email, no inviter, no branches; a manager preview is unchanged
//   OI-SECRET    the invite id is in the invite node and the roster pointer only; the revision is an integer
// Run: node --test access/owner-invite.test.js
const test = require('node:test');
const assert = require('node:assert');
const { createFakeDb } = require('../merchant/_fake-db');
const R = require('./roster');
const I = require('./invites');

const base = () => ({
  brands: { nb: { name: 'Nueva Marca', active: true, locations: { nb_centro: 'staged' }, activation: { state: 'off', since: 1 }, projection_gen: 1 } },
  restaurants: { nb_centro: { identity: { brand_id: 'nb', name: 'Identidad Vieja' } } },
});
let clock = 1000; let tok = 0;
const randomToken = () => `own${String(++tok).padStart(4, '0')}AAAAAAAAAAAAAAAAAAAAAAA`;
const deps = (db) => ({ db, now: () => clock, randomToken });
const acc = (uid, email, extra = {}) => ({ uid, token: { email, email_verified: true, ...extra } });
const MAIL = 'duena@nueva.hn';
const create = (db, over = {}) => I.createOwnerInvite(deps(db), { brandId: 'nb', email: MAIL, name: 'Dueña Nueva', expectedSeq: 0, ...over });

test('OI-CREATE: the invite record and the roster pointer', async () => {
  const db = createFakeDb(base());
  assert.deepStrictEqual(await create(db, { email: 'no' }), { ok: false, code: 'bad_email' });
  assert.deepStrictEqual(await create(db, { name: '  ' }), { ok: false, code: 'bad_name' });
  assert.deepStrictEqual(await create(db, { brandId: 'ghost' }), { ok: false, code: 'brand_invalid' });
  assert.strictEqual(db.get('member_invites'), null, 'a refused create leaves nothing');
  const r = await create(db, { email: '  Duena@Nueva.HN ' });
  assert.deepStrictEqual(r, { ok: true, inviteId: r.inviteId, invite_rev: 1, expires_at: 1000 + I.TTL_MS, email: MAIL }, '🔴 OI-CREATE: the reply');
  assert.deepStrictEqual(db.get(`member_invites/${r.inviteId}`), { kind: 'owner', brandId: 'nb', name: 'Dueña Nueva', email: MAIL, invited_by: 'sherpa_admin', created_at: 1000, expires_at: 1000 + I.TTL_MS, state: 'open' }, '🔴 OI-CREATE: kind owner, no rids');
  assert.deepStrictEqual(db.get('brand_members/nb'), { owner_invite: { current: r.inviteId, email_key: I.emailKey(MAIL), seq: 1 } });
  // a create whose registration is refused leaves no live link
  const stale = await create(db, { expectedSeq: 0, email: 'otra@nueva.hn' });
  assert.deepStrictEqual(stale, { ok: false, code: 'stale' });
  assert.deepStrictEqual(Object.values(db.get('member_invites')).map((i) => i.state).sort(), ['cancelled', 'open'], '🔴 OI-CREATE: the unregistered invite is cancelled');
});

test('OI-ACCEPT + OI-PREVIEW: the emailed-link flow ends with the owner in the roster', async () => {
  const db = createFakeDb(base());
  const { inviteId } = await create(db);
  assert.deepStrictEqual(await I.invitePreview(deps(db), inviteId), { ok: true, kind: 'owner', state: 'open', brand_name: 'Nueva Marca' }, '🔴 OI-PREVIEW: the brand name from the brand record; nothing else');
  assert.deepStrictEqual(await I.acceptInvite(deps(db), acc('intrusoZ9', 'otro@x.hn'), inviteId), { ok: false, code: 'email_mismatch' }, '🔴 OI-ACCEPT: another email is refused');
  assert.deepStrictEqual(await I.acceptInvite(deps(db), acc('ownerN1', MAIL, { email_verified: false }), inviteId), { ok: false, code: 'email_unverified' });
  assert.strictEqual(db.get('brand_members/nb/owners'), null);
  clock = 2000;
  assert.deepStrictEqual(await I.acceptInvite(deps(db), acc('ownerN1', MAIL), inviteId), { ok: true, outcome: 'granted' }, '🔴 OI-ACCEPT: the verified recipient becomes the owner');
  assert.deepStrictEqual(db.get('brand_members/nb/owners'), { ownerN1: { granted_at: 2000, granted_by: 'platform' } });
  assert.deepStrictEqual(db.get('brand_members/nb/profiles/ownerN1'), { name: 'Dueña Nueva', email: MAIL });
  assert.strictEqual(db.get('member_of/ownerN1/brands/nb'), 'owner');
  assert.strictEqual(db.get(`member_invites/${inviteId}/state`), 'consumed');
  assert.strictEqual(db.get('brand_members/nb/owner_invite/seq'), 2, 'the acceptance moves the revision');
  assert.deepStrictEqual(await I.acceptInvite(deps(db), acc('ownerN1', MAIL), inviteId), { ok: true, outcome: 'consumed' }, 'a second acceptance by the owner is a replay');
  assert.deepStrictEqual(await I.invitePreview(deps(db), inviteId), { ok: true, kind: 'owner', state: 'used', brand_name: 'Nueva Marca' });
  clock = 1000;
});

test('OI-REPLAY: the grant committed, the invite was never marked consumed ⇒ the retry finishes it', async () => {
  const db = createFakeDb(base());
  const { inviteId } = await create(db);
  // the process dies between the roster grant and the invite's final state: both writes are the real ones, the last is undone
  assert.deepStrictEqual(await I.acceptInvite(deps(db), acc('ownerN1', MAIL), inviteId), { ok: true, outcome: 'granted' });
  await db.ref(`member_invites/${inviteId}`).update({ state: 'consuming', consuming: { by: 'ownerN1', at: 1000 } });
  clock = 1000 + I.INFLIGHT_MS + 1;
  assert.deepStrictEqual(await I.acceptInvite(deps(db), acc('ownerN1', MAIL), inviteId), { ok: true, outcome: 'consumed' }, '🔴 OI-REPLAY: the marker decides — finished, the roster untouched');
  assert.deepStrictEqual(Object.keys(db.get('brand_members/nb/owners')), ['ownerN1']);
  assert.strictEqual(db.get(`member_invites/${inviteId}/state`), 'consumed');
  clock = 1000;
});

test('OI-RESEND: the old link dies, the new one grants; stale and accepted are refused', async () => {
  const db = createFakeDb(base());
  const first = await create(db);
  assert.deepStrictEqual(await I.resendOwnerInvite(deps(db), { brandId: 'nb', expectedSeq: 0 }), { ok: false, code: 'stale' }, '🔴 OI-RESEND: a stale revision');
  const second = await I.resendOwnerInvite(deps(db), { brandId: 'nb', expectedSeq: 1 });
  assert.deepStrictEqual(second, { ok: true, inviteId: second.inviteId, invite_rev: 2, expires_at: 1000 + I.TTL_MS, email: MAIL, name: 'Dueña Nueva' });
  assert.notStrictEqual(second.inviteId, first.inviteId);
  assert.strictEqual(db.get(`member_invites/${first.inviteId}/state`), 'superseded', '🔴 OI-RESEND: the old link is dead');
  assert.deepStrictEqual(await I.acceptInvite(deps(db), acc('ownerN1', MAIL), first.inviteId), { ok: false, code: 'superseded' });
  assert.strictEqual(db.get('brand_members/nb/owners'), null);
  assert.deepStrictEqual(await I.acceptInvite(deps(db), acc('ownerN1', MAIL), second.inviteId), { ok: true, outcome: 'granted' });
  assert.deepStrictEqual(await I.resendOwnerInvite(deps(db), { brandId: 'nb', expectedSeq: 3 }), { ok: false, code: 'already_accepted' }, '🔴 OI-RESEND: an accepted invite cannot be resent');
  assert.deepStrictEqual(await I.resendOwnerInvite(deps(db), { brandId: 'ghost', expectedSeq: 0 }), { ok: false, code: 'not_found' });
});

test('OI-RACE: an acceptance overlapping a resend — exactly one wins', async () => {
  // the acceptance has marked the OLD invite consuming, then the resend lands before its roster grant
  const db = createFakeDb(base());
  const first = await create(db);
  await db.ref(`member_invites/${first.inviteId}`).update({ state: 'consuming', consuming: { by: 'ownerN1', at: 1000 } });
  const second = await I.resendOwnerInvite(deps(db), { brandId: 'nb', expectedSeq: 1 });
  assert.deepStrictEqual([second.ok, second.code || null], [false, 'not_reissuable:consuming'], '🔴 OI-RACE: an invite being accepted is not resent (as for the team)');
  clock = 1000 + I.INFLIGHT_MS + 1;
  assert.deepStrictEqual(await I.acceptInvite(deps(db), acc('ownerN1', MAIL), first.inviteId), { ok: true, outcome: 'granted' }, 'the acceptance recovers and wins');
  clock = 1000;
  // the other interleaving: the resend's pointer moved first, the old acceptance then reaches the roster
  const db2 = createFakeDb(base());
  const a = await create(db2);
  const b = await I.resendOwnerInvite(deps(db2), { brandId: 'nb', expectedSeq: 1 });
  await db2.ref(`member_invites/${a.inviteId}`).update({ state: 'open' });   // the old invite's state write lost the race; the POINTER is the authority
  assert.deepStrictEqual(await I.acceptInvite(deps(db2), acc('ownerN1', MAIL), a.inviteId), { ok: false, code: 'superseded' }, '🔴 OI-RACE: the roster pointer decides, not the invite state');
  assert.strictEqual(db2.get('brand_members/nb/owners'), null);
  assert.deepStrictEqual(await I.acceptInvite(deps(db2), acc('ownerN1', MAIL), b.inviteId), { ok: true, outcome: 'granted' });
});

test('OI-SECOND: an owned brand takes no further owner invite, and its invite cannot grant a second person', async () => {
  const db = createFakeDb(base());
  const { inviteId } = await create(db);
  await I.acceptInvite(deps(db), acc('ownerN1', MAIL), inviteId);
  assert.deepStrictEqual(await create(db, { expectedSeq: 2, email: 'dos@nueva.hn' }), { ok: false, code: 'roster_not_empty' }, '🔴 OI-SECOND');
  assert.deepStrictEqual(Object.keys(db.get('brand_members/nb/owners')), ['ownerN1']);
  // an owner invite planted for an owned brand (state only) never grants
  await db.ref('member_invites/plantAAAAAAAAAAAAAAAAAAAAAA').set({ kind: 'owner', brandId: 'nb', name: 'Otra', email: 'dos@nueva.hn', invited_by: 'sherpa_admin', created_at: 1000, expires_at: 1000 + I.TTL_MS, state: 'open' });
  assert.deepStrictEqual(await I.acceptInvite(deps(db), acc('otherN9x', 'dos@nueva.hn'), 'plantAAAAAAAAAAAAAAAAAAAAAA'), { ok: false, code: 'roster_not_empty' });
  assert.strictEqual(db.get('member_invites/plantAAAAAAAAAAAAAAAAAAAAAA/state'), 'cancelled', 'it dies');
});

test('OI-SECRET + merchant reach: the id stays in two places; no merchant call makes an owner invite', async () => {
  const db = createFakeDb(base());
  const { inviteId } = await create(db);
  const dump = JSON.stringify({ ...db.get(''), member_invites: null, brand_members: { nb: { ...db.get('brand_members/nb'), owner_invite: null } } });
  assert.ok(!dump.includes(inviteId), '🔴 OI-SECRET: the invite id is only in the invite node and the roster pointer');
  assert.ok(Number.isSafeInteger(db.get('brand_members/nb/owner_invite/seq')));
  await I.acceptInvite(deps(db), acc('ownerN1', MAIL), inviteId);
  // the merchant create takes no kind: whatever is passed, a manager invite is made
  const m = await I.createInvite(deps(db), acc('ownerN1', MAIL), { brandId: 'nb', rids: ['nb_centro'], email: 'g@n.hn', name: 'Gerente', kind: 'owner' });
  assert.strictEqual(db.get(`member_invites/${m.inviteId}/kind`), 'manager', '🔴 a merchant cannot create an owner invite');
  assert.deepStrictEqual(Object.keys(await I.invitePreview(deps(db), m.inviteId)).sort(), ['branch_names', 'brand_name', 'inviter_name', 'ok', 'state'], 'a manager preview is unchanged');
  assert.deepStrictEqual(R.PLATFORM_OPS.filter((o) => R.CALLABLE_OPS.includes(o)), []);
});
