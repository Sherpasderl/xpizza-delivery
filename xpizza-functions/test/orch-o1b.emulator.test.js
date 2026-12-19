'use strict';
// ORCHESTRATION O1b (PLAN-orch-o1b r3 §4) — the slice-1b lifecycle endpoints THROUGH THE REAL EXPORTED HANDLERS
// (portal/ops-functions.js — the objects index.js re-exports), behind a real HTTP server, with EMULATOR-ISSUED ID tokens verified
// by the real Admin SDK, against the RTDB + Auth emulators. Fixtures come from the REAL writers: a NEW brand via O1a's
// createBrandWithDraft, its location via the Sherpa materializeBranch, its owner / managers via roster.mutateRoster and the REAL
// invite → accept path, devices via the REAL pairDevice core.
// Run: PATH="/opt/homebrew/opt/openjdk/bin:$PATH" npm run test:orch-o1b
//
//   C1  the authority matrix (owner / manager / other-brand owner / dispatcher / customer / handheld × E6 / E7 / E8 / E10)
//   C2  a draft's life: E1 lists it (pending_location) → E7 edit (draft token) → rename_cli_only → E10 with a stale token →
//       Sherpa materializes → the draft screen's token is stale on E7 → E10 → not_a_draft
//   C3  a STAGED branch's team before opening: the owner invites a manager → the invitee ACCEPTS → the manager pairs a handheld →
//       lists it (getBranchDevices) → revokes it (revokeBranchDevice); location.pause stays refused
//   C4  E8: not_ready with identity_gaps (E1 shows the same) → fixed → activate (member, projection published) → deactivate
//       (consequences) → reactivate; R-LEGACY both directions → 409 legacy_branch, nothing written
//   C5  the write gate: flag off → 503 writes_disabled on E6 / E7 / E8 / E10, nothing written
const { draftTokenOf } = require('./_draft-token');
const assert = require('assert');
const http = require('http');
const crypto = require('crypto');

require('./_emulator-required')('firestore', 'database', 'auth');   // BEFORE any Admin import — refuses a production target
if (!process.env.FIREBASE_AUTH_EMULATOR_HOST) { console.error('🔴 REFUSED — FIREBASE_AUTH_EMULATOR_HOST not set (run via npm run test:orch-o1b)'); process.exit(2); }
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
const ORIGIN = 'https://sherpa-portal.netlify.app';

const OWNER = 'uO1bOwner0001';      // owner of the NEW brand tb_nuevo
const OWNER_L = 'uO1bOwnerLeg1';    // owner of the legacy singleton tb_leg
const MGR = 'uO1bManager01';        // invited + accepted manager of tb_nuevo's staged branch
const DISP = 'uO1bDispatch1';
const STRANGER = 'uO1bStranger1';
const ADMIN = 'uO1bSherpaAdm1';     // B7 r3: a Sherpa admin (platform_admins/{uid} === true) with NO merchant membership — the only caller of E6 / E8 / E10
const STAFF = 'uO1bKitchen01';     // kitchen staff of tb_nuevo_centro (catalog / staff columns only)
const AUTH_HOST = () => process.env.FIREBASE_AUTH_EMULATOR_HOST;
const TOK = new Map();
async function tokenOf(uid, claims = {}) {
  const k = `${uid}|${JSON.stringify(claims)}`;
  if (!TOK.has(k)) {
    const { getAuth } = require('firebase-admin/auth');
    const custom = await getAuth().createCustomToken(uid, Object.keys(claims).length ? claims : undefined);
    const r = await fetch(`http://${AUTH_HOST()}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=demo-key`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: custom, returnSecureToken: true }) });
    const j = await r.json();
    assert.ok(r.ok && j.idToken, `the Auth emulator signs ${uid} in (${r.status})`);
    TOK.set(k, j.idToken);
  }
  return TOK.get(k);
}
async function call(fn, { method = 'POST', query = '', body, uid, claims } = {}) {
  const express = require('express');
  const srv = http.createServer((req, res) => { const a = express(); a.use(express.json()); a.all('*', (rq, rs) => fn(rq, rs)); a(req, res); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const h = { Origin: ORIGIN };
    if (uid) h.Authorization = `Bearer ${await tokenOf(uid, claims)}`;
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/${query}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch (_) { /* empty */ }
    return { status: r.status, json, text };
  } finally { await new Promise((r) => srv.close(r)); }
}

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const DAY = { open: true, start: '11:00', end: '22:00' };
const H7 = { sun: DAY, mon: { open: false }, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY };

(async () => {
  require('../lib/admin');
  const { getDatabase, ServerValue } = require('firebase-admin/database');
  const { getAuth } = require('firebase-admin/auth');
  const db = getDatabase();
  const ops = require('../portal/ops-functions');
  const S = require('../branches/branch-store');
  const P = require('../branches/branch-ops');
  const { mutateRoster } = require('../access/roster');
  const I = require('../access/invites');
  const D = require('../merchant/merchant-devices');
  const PIO = require('../merchant/merchant-push-io');
  const { resolveBrand } = require('../merchant/merchant-brand');
  const { validateBrand, validateBranchIdentity } = require('../brands/brand-model');
  const val = async (p) => (await db.ref(p).get()).val();
  const snap = async () => JSON.stringify((await db.ref('/').get()).val());
  await db.ref('/').set(null);

  // ── seed through the real writers ──
  await db.ref(`platform_admins/${ADMIN}`).set(true);   // as the owner's CLI grants it
  await db.ref('platform_config').set({ membership_writes_enabled: true, handheld_pairing_enabled: true, service_bounds: { min_lat: 13, max_lat: 17, min_lng: -90, max_lng: -83 } });
  await require('./_pricing-live').live(db);   // B5: after the pricing migration — the activation flag is set (the real writer)
  await require('./_seed-id-claims').seedIdClaims(db, require('firebase-admin/firestore').getFirestore());   // G7a A0: the owner's REAL id-claim seed (RTDB + the Firestore restaurants ids), before the first create
  const cb = await S.createBrandWithDraft(db, { brandId: 'tb_nuevo', brandName: 'Nuevo', input: { location_name: 'Centro', phone: '+50431234567', hours: H7, prep_default_min: 20 }, opId: 'create_tb_nuevo', callerUid: 'sherpa', now: Date.now() });
  assert.deepStrictEqual(cb, { ok: true, rid: 'tb_nuevo_centro' });
  const cli = { kind: 'cli', operator: 'orch-o1b-test' };   // the roster's CLI actor shape (as test/portal-ops.emulator.test.js)
  assert.ok((await mutateRoster({ db }, 'tb_nuevo', cli, { type: 'bootstrap_owner', uid: OWNER, profile: { name: 'Dueña Nueva', email: 'duena@o1b.test' } })).ok);
  // a legacy singleton (as seed-legacy + enrich-legacy leave it)
  const legId = { name: 'Leg', brand_id: 'tb_leg', location_name: 'Leg', phone: '+50422223333', hours: H7, prep_default_min: 20, hub_lat: 15.5, hub_lng: -88.0,
    zone: { type: 'circle', radius_km: 5 }, delivery_radius_km: 5, whatsapp_instance: '', whatsapp_enabled: false, active: true, version: 3 };
  assert.ok(validateBranchIdentity('tb_leg', legId, 'tb_leg').ok);
  const legBrand = { name: 'Leg', active: true, locations: { tb_leg: 'member' }, activation: { state: 'legacy', since: 1 } };
  assert.ok(validateBrand('tb_leg', legBrand).ok);
  await db.ref('restaurants/tb_leg/identity').set(legId); await db.ref('brands/tb_leg').set(legBrand);
  assert.ok((await mutateRoster({ db }, 'tb_leg', cli, { type: 'bootstrap_owner', uid: OWNER_L, profile: { name: 'Dueño Leg', email: 'leg@o1b.test' } })).ok);
  await db.ref(`dispatchers/${DISP}`).set(true);
  ok('seeded through the real writers: a NEW brand + its first draft (createBrandWithDraft), owners (mutateRoster), a legacy singleton');

  // ── C2 a draft's life ──
  {
    let e1 = await call(ops.getMyBranches, { method: 'GET', uid: OWNER });
    assert.strictEqual(e1.status, 200, e1.text);
    // B7 r3 §5b: a DRAFT is hidden from the restaurant — its brand's owner sees neither the draft nor the draft-only brand, and cannot edit it
    assert.ok(!e1.json.brands.some((x) => x.brand_id === 'tb_nuevo') && !e1.text.includes('tb_nuevo_centro'), 'E1 hides the draft-only brand and its draft from the owner');
    const t0 = P.draftToken(await val('restaurants/tb_nuevo_centro/draft'));
    const hidden = await call(ops.updateBranchProfile, { uid: OWNER, body: { rid: 'tb_nuevo_centro', expectedVersion: t0, patch: { prep_default_min: 24 } } });
    assert.deepStrictEqual([hidden.status, hidden.json], [403, { error: 'not_authorized' }], 'E7 on a draft: the owner is refused');
    const e7 = await call(ops.updateBranchProfile, { uid: ADMIN, body: { rid: 'tb_nuevo_centro', expectedVersion: t0, patch: { prep_default_min: 25 } } });
    assert.strictEqual(e7.status, 200, e7.text); assert.strictEqual(e7.json.lifecycle, 'draft');
    assert.deepStrictEqual((await call(ops.updateBranchProfile, { uid: ADMIN, body: { rid: 'tb_nuevo_centro', expectedVersion: e7.json.version, patch: { location_name: 'Plaza' } } })).json, { error: 'rename_cli_only' });
    assert.deepStrictEqual((await call(ops.deleteBranchDraft, { uid: ADMIN, body: { rid: 'tb_nuevo_centro', expectedVersion: t0 } })).json, { error: 'stale_branch' }, 'E10 with the pre-edit token');
    // E6: a second draft; the allowlist refuses a location field with nothing written
    const before = await snap();
    assert.deepStrictEqual((await call(ops.createBranchDraft, { uid: ADMIN, body: { op_id: 'opNorte01', brand_id: 'tb_nuevo', location_name: 'Norte', phone: '+50471234567', hours: H7, prep_default_min: 20, hub: { lat: 1, lng: 1 } } })).json, { error: 'forbidden_field' });
    assert.strictEqual(await snap(), before, 'E6-ALLOWLIST nothing written (emulator)');
    const e6 = await call(ops.createBranchDraft, { uid: ADMIN, body: { op_id: 'opNorte01', brand_id: 'tb_nuevo', location_name: 'Norte', phone: '+50471234567', hours: H7, prep_default_min: 20 } });
    assert.strictEqual(e6.status, 200, e6.text); assert.strictEqual(e6.json.rid, 'tb_nuevo_norte');
    assert.deepStrictEqual((await call(ops.deleteBranchDraft, { uid: ADMIN, body: { rid: 'tb_nuevo_norte', expectedVersion: e6.json.version } })).json, { ok: true });
    // Sherpa materializes the first draft → the draft screen's token is stale
    const m = await S.materializeBranch(db, { rid: 'tb_nuevo_centro', token: await draftTokenOf(db, 'tb_nuevo_centro'), location: { hub: { lat: 15.51, lng: -88.03 }, address_line: 'Blvd 1' }, now: Date.now(), callId: 'materialize_o1b_test' });   // O1a: the CLI always passes a callId
    assert.strictEqual(m.ok, true, JSON.stringify(m));
    assert.deepStrictEqual((await call(ops.updateBranchProfile, { uid: ADMIN, body: { rid: 'tb_nuevo_centro', expectedVersion: e7.json.version, patch: { prep_default_min: 30 } } })).json, { error: 'stale_branch' }, 'a stale DRAFT screen after materialize (the admin\'s)');
    assert.deepStrictEqual((await call(ops.deleteBranchDraft, { uid: ADMIN, body: { rid: 'tb_nuevo_centro', expectedVersion: e7.json.version } })).json, { error: 'not_a_draft' });
    assert.strictEqual(await val('restaurants/tb_nuevo_centro/identity/prep_default_min'), 25, 'materialize carried the edited draft');
    ok('C2 a draft\'s life through the real handlers (a Sherpa admin\'s): hidden from its brand\'s owner in E1 and E7, E7 draft token, rename_cli_only, stale E10, E6 allowlist (nothing written), Sherpa materialize → stale draft token');
  }

  // ── C3 a STAGED branch's team before opening: invite → accept → pair → list → revoke ──
  {
    const inv = await I.createInvite({ db, randomToken: () => crypto.randomBytes(24).toString('base64url') }, { uid: OWNER, token: {} }, { brandId: 'tb_nuevo', rids: ['tb_nuevo_centro'], email: 'gerente@o1b.test', name: 'Gerente Prueba' });
    assert.strictEqual(inv.ok, true, `STAGED-INVITE ${JSON.stringify(inv)}`);
    const acc = await I.acceptInvite({ db }, { uid: MGR, token: { email: 'gerente@o1b.test', email_verified: true } }, inv.inviteId);
    assert.deepStrictEqual(acc, { ok: true, outcome: 'granted' }, 'the invitee accepts → a manager of the STAGED branch');
    class HttpsError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
    const hdeps = () => ({ db, adminAuth: getAuth(), resolveBrand, HttpsError, now: () => Date.now(), timestamp: () => ServerValue.TIMESTAMP,
      newOpId: () => `oc_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`, randomId: () => crypto.randomBytes(6).toString('hex'), newClaim: PIO.newClaim });
    await db.ref('restaurants/tb_nuevo_centro/order_surface').set('handheld');
    const dev = (await D.pairDevice(hdeps(), { uid: MGR, token: {} }, { rid: 'tb_nuevo_centro', label: 'Equipo de la sucursal' })).uid;
    assert.ok(dev, 'the manager pairs a handheld on the staged branch');
    const list = await call(ops.getBranchDevices, { method: 'GET', query: '?restaurantId=tb_nuevo_centro', uid: MGR });
    assert.strictEqual(list.status, 200, `the manager LISTS it: ${list.text}`);
    assert.deepStrictEqual(list.json.branches[0].devices.map((d) => d.uid), [dev], 'the manager LISTS it');
    const rv = await call(ops.revokeBranchDevice, { uid: MGR, body: { rid: 'tb_nuevo_centro', uid: dev } });
    assert.strictEqual(rv.status, 200, `the manager REVOKES it: ${rv.text}`);
    assert.strictEqual((await call(ops.setBranchPause, { uid: MGR, body: { rid: 'tb_nuevo_centro', op: 'pause', dur_min: 30, reason: 'Otro' } })).status, 403, 'location.pause stays refused on staged');
    // pair again for readiness, with a heartbeat
    const dev2 = (await D.pairDevice(hdeps(), { uid: MGR, token: {} }, { rid: 'tb_nuevo_centro', label: 'Equipo 2' })).uid;
    await D.heartbeat(hdeps(), { uid: dev2, token: { handheld: true, rid: 'tb_nuevo_centro' } }, { rid: 'tb_nuevo_centro' });
    ok('C3 a staged branch: the owner invites → the invitee accepts → the manager pairs, LISTS and REVOKES a handheld (real cores + handlers); pause refused');
  }

  // ── C4 E8: gaps → fixed → activate → deactivate → reactivate; R-LEGACY ──
  {
    // B12b: «menú publicado» is read from the publication — the brand's first menu, published by the real writers (never a hand-written node)
    await require('./_formless-world').publishFirstMenu({ fs: require('firebase-admin/firestore').getFirestore(), rtdb: db, loc: 'tb_nuevo_centro', catalogId: 'tb_nuevo', uid: OWNER });
    // G6 S5a: a brand is switched on only by opening its first branch (an empty open is refused), so the cell runs in the order
    // production now has: the never-opened branch's gap is seen and fixed while the brand is off → Sherpa activates the brand
    // opening it → E8 closes it → gap → fix → E8 reopens → closes → reopens. Then E8 opens a SECOND, staged branch of the on brand.
    const { readyReaders } = require('./_ready-readers'); const { portalReaders } = require('../branches/readiness-readers');
    assert.deepStrictEqual(await S.activateBrand(db, { brandId: 'tb_nuevo', open: [], now: Date.now(), readers: readyReaders() }), { ok: false, error: 'open_required' }, 'G6 S5a: an empty open is refused');
    await db.ref('restaurants/tb_nuevo_centro/identity/prep_default_min').set(3);
    const v0 = await val('restaurants/tb_nuevo_centro/identity/version');
    const e1row = (await call(ops.getMyBranches, { method: 'GET', uid: OWNER })).json.branches.find((r) => r.rid === 'tb_nuevo_centro');
    assert.deepStrictEqual(e1row.readiness, { unmet: ['identity_invalid'], identity_gaps: ['prep'] }, 'B7 follow-up: E1 gives a merchant owner the restaurant part of readiness on its own never-opened branch (here the prep gap)');
    const fix0 = await call(ops.updateBranchProfile, { uid: MGR, body: { rid: 'tb_nuevo_centro', expectedVersion: v0, patch: { prep_default_min: 20 } } });
    assert.strictEqual(fix0.status, 200, fix0.text);
    const act = await S.activateBrand(db, { brandId: 'tb_nuevo', open: ['tb_nuevo_centro'], now: Date.now(), readers: readyReaders(portalReaders(db, 'tb_nuevo', require('firebase-admin/firestore').getFirestore())) });
    assert.deepStrictEqual(act, { ok: true, opened: ['tb_nuevo_centro'] }, `Sherpa takes the NEW brand off → on, opening its first branch (${JSON.stringify(act)})`);
    assert.deepStrictEqual([await val('brands/tb_nuevo/activation/state'), await val('brands/tb_nuevo/ever_activated'), await val('brands/tb_nuevo/locations/tb_nuevo_centro'), await val('restaurants/tb_nuevo_centro/identity/active')], ['on', true, 'member', true]);
    const shut = await call(ops.setBranchActive, { uid: ADMIN, body: { rid: 'tb_nuevo_centro', expectedVersion: fix0.json.version + 1, active: false } });
    assert.deepStrictEqual([shut.json.ok, shut.json.state], [true, 'inactive'], shut.text);
    await db.ref('restaurants/tb_nuevo_centro/identity/prep_default_min').set(3);
    const v = await val('restaurants/tb_nuevo_centro/identity/version');
    const nr = await call(ops.setBranchActive, { uid: ADMIN, body: { rid: 'tb_nuevo_centro', expectedVersion: v, active: true } });
    assert.deepStrictEqual(nr.json, { error: 'not_ready', unmet: ['identity_invalid'], identity_gaps: ['prep'] }, 'E8 not_ready with the gap');
    const fix = await call(ops.updateBranchProfile, { uid: MGR, body: { rid: 'tb_nuevo_centro', expectedVersion: v, patch: { prep_default_min: 20 } } });
    assert.strictEqual(fix.status, 200, fix.text);
    const on = await call(ops.setBranchActive, { uid: ADMIN, body: { rid: 'tb_nuevo_centro', expectedVersion: fix.json.version, active: true } });
    assert.deepStrictEqual(on.json, { ok: true, state: 'active', projection: 'published' }, on.text);
    assert.strictEqual(await val('brands/tb_nuevo/locations/tb_nuevo_centro'), 'member');
    assert.strictEqual(await val('public/brands/tb_nuevo/locations/tb_nuevo_centro/active'), true);
    const off = await call(ops.setBranchActive, { uid: ADMIN, body: { rid: 'tb_nuevo_centro', expectedVersion: fix.json.version + 1, active: false } });
    assert.deepStrictEqual([off.json.ok, off.json.state, off.json.consequences.devices, off.json.projection], [true, 'inactive', 1, 'published']);
    const re = await call(ops.setBranchActive, { uid: ADMIN, body: { rid: 'tb_nuevo_centro', expectedVersion: fix.json.version + 2, active: true } });
    assert.deepStrictEqual(re.json, { ok: true, state: 'active', projection: 'published' }, 'reversible');
    {   // E8 opens a SECOND branch of the on brand while it is STAGED (staged → member): the real draft, materialize, pairing and heartbeat
      class HttpsError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
      const hdeps = () => ({ db, adminAuth: getAuth(), resolveBrand, HttpsError, now: () => Date.now(), timestamp: () => ServerValue.TIMESTAMP,
        newOpId: () => `oc_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`, randomId: () => crypto.randomBytes(6).toString('hex'), newClaim: PIO.newClaim });
      const d2 = await S.createDraft(db, { input: { brand_id: 'tb_nuevo', location_name: 'Sur', phone: '+50471234567', hours: H7, prep_default_min: 20 }, opId: 'opSurS5a01', callerUid: 'sherpa', now: Date.now() });
      assert.strictEqual(d2.ok, true, `the second draft (${JSON.stringify(d2)})`);
      const m2 = await S.materializeBranch(db, { rid: d2.rid, token: await draftTokenOf(db, d2.rid), location: { hub: { lat: 15.53, lng: -88.02 }, address_line: 'Blvd 2' }, now: Date.now(), callId: 'materialize_o1b_sur' });
      assert.deepStrictEqual([m2.ok, m2.state, await val(`brands/tb_nuevo/locations/${d2.rid}`)], [true, 'staged', 'staged'], JSON.stringify(m2));
      await db.ref(`restaurants/${d2.rid}/order_surface`).set('handheld');
      const dev = (await D.pairDevice(hdeps(), { uid: OWNER, token: {} }, { rid: d2.rid, label: 'Equipo Sur' })).uid;
      await D.heartbeat(hdeps(), { uid: dev, token: { handheld: true, rid: d2.rid } }, { rid: d2.rid });
      const on2 = await call(ops.setBranchActive, { uid: ADMIN, body: { rid: d2.rid, expectedVersion: await val(`restaurants/${d2.rid}/identity/version`), active: true } });
      assert.deepStrictEqual(on2.json, { ok: true, state: 'active', projection: 'published' }, `E8 opens a staged branch of an on brand: ${on2.text}`);
      assert.deepStrictEqual([await val(`brands/tb_nuevo/locations/${d2.rid}`), await val(`restaurants/${d2.rid}/identity/active`), await val(`public/brands/tb_nuevo/locations/${d2.rid}/active`)], ['member', true, true]);
    }
    const before = await snap();
    assert.deepStrictEqual((await call(ops.setBranchActive, { uid: ADMIN, body: { rid: 'tb_leg', expectedVersion: 3, active: false } })).json, { error: 'legacy_branch' });
    assert.deepStrictEqual((await call(ops.setBranchActive, { uid: ADMIN, body: { rid: 'tb_leg', expectedVersion: 3, active: true } })).json, { error: 'legacy_branch' });
    assert.strictEqual(await snap(), before, 'R-LEGACY nothing written');
    ok('C4 E8 through the real handlers: not_ready + identity_gaps (== E1) → a manager fixes prep → activate (member, projection) → deactivate → reactivate; legacy refused both ways, nothing written');
  }

  // ── C1 the authority matrix (Codex build r1 #6: a LIVE bound draft with its VALID token; exact 403; a staff actor) ──
  {
    await db.ref(`restaurants/tb_nuevo_centro/kitchen_staff/${STAFF}`).set(true);   // kitchen staff of the (now member) branch
    const d6 = await call(ops.createBranchDraft, { uid: ADMIN, body: { op_id: 'opMatrix0', brand_id: 'tb_nuevo', location_name: 'Matriz', phone: '+50431234567', hours: H7, prep_default_min: 20 } });
    assert.strictEqual(d6.status, 200, d6.text);
    const draftRid = d6.json.rid; const draftTok = d6.json.version;
    assert.ok((await val(`restaurants/${draftRid}/draft`)) && typeof draftTok === 'string', 'premise: a LIVE bound draft with a valid token');
    const v = await val('restaurants/tb_nuevo_centro/identity/version');
    const calls = {
      E6: (uid, claims) => call(ops.createBranchDraft, { uid, claims, body: { op_id: 'opMatrix1', brand_id: 'tb_nuevo', location_name: 'Matriz Dos', phone: '+50431234567', hours: H7, prep_default_min: 20 } }),
      'E7-identity': (uid, claims) => call(ops.updateBranchProfile, { uid, claims, body: { rid: 'tb_nuevo_centro', expectedVersion: v, patch: { hours: H7, prep_default_min: 21 } } }),
      'E7-draft': (uid, claims) => call(ops.updateBranchProfile, { uid, claims, body: { rid: draftRid, expectedVersion: draftTok, patch: { prep_default_min: 22 } } }),
      E8: (uid, claims) => call(ops.setBranchActive, { uid, claims, body: { rid: 'tb_nuevo_centro', expectedVersion: v, active: false } }),
      E10: (uid, claims) => call(ops.deleteBranchDraft, { uid, claims, body: { rid: draftRid, expectedVersion: draftTok } }),
    };
    const before = await snap();
    let cells = 0;
    for (const [who, claims] of [[OWNER, {}], [MGR, {}], [OWNER_L, {}], [DISP, {}], [STAFF, {}], [STRANGER, {}], [OWNER, { customer: true }], [OWNER, { handheld: true, rid: 'tb_nuevo_centro' }]]) {
      for (const [ep, fn] of Object.entries(calls)) {
        if (ep === 'E7-identity' && who === MGR && !Object.keys(claims).length) continue;   // a manager MAY edit hours / prep (asserted in C4)
        if (who === OWNER && !Object.keys(claims).length && ep === 'E7-identity') continue;   // B7 r3: the brand's OWNER is refused E6 / E8 / E10 and E7 on a DRAFT; E7 on an identity stays theirs
        const r = await fn(who, claims);
        assert.deepStrictEqual([r.status, r.json], [403, { error: 'not_authorized' }], `MATRIX ${ep} ${who} ${JSON.stringify(claims)} → ${r.status} ${r.text}`);
        cells += 1;
      }
    }
    assert.strictEqual(await snap(), before, 'MATRIX nothing written by any refused caller (the live draft preserved)');
    assert.deepStrictEqual((await call(ops.deleteBranchDraft, { uid: ADMIN, body: { rid: draftRid, expectedVersion: draftTok } })).json, { ok: true }, 'a Sherpa admin CAN delete it with that token (the refusals were authorization, not a dead token)');
    ok(`C1 the authority matrix (${cells} cells): manager / other-brand owner / dispatcher / STAFF / stranger / customer / handheld × E6 / E7 (identity + DRAFT) / E8 / E10 on a LIVE draft → exactly 403 not_authorized, nothing written; the brand's own OWNER is refused E6 / E8 / E10 too (B7 r3); a Sherpa admin's delete with the same token succeeds`);
  }

  // ── C5 the write gate ──
  {
    await db.ref('platform_config/membership_writes_enabled').set(false);
    const before = await snap();
    const v = await val('restaurants/tb_nuevo_centro/identity/version');
    for (const r of [
      await call(ops.createBranchDraft, { uid: ADMIN, body: { op_id: 'opGate001', brand_id: 'tb_nuevo', location_name: 'Gate', phone: '+50431234567', hours: H7, prep_default_min: 20 } }),
      await call(ops.updateBranchProfile, { uid: OWNER, body: { rid: 'tb_nuevo_centro', expectedVersion: v, patch: { prep_default_min: 22 } } }),
      await call(ops.setBranchActive, { uid: ADMIN, body: { rid: 'tb_nuevo_centro', expectedVersion: v, active: false } }),
      await call(ops.deleteBranchDraft, { uid: ADMIN, body: { rid: 'tb_nuevo_centro', expectedVersion: 'd.x.y.0' } }),
    ]) assert.deepStrictEqual([r.status, r.json], [503, { error: 'writes_disabled' }]);
    assert.strictEqual(await snap(), before, 'GATE nothing written');
    ok('C5 the write gate off → 503 writes_disabled on E6 / E7 / E8 / E10, nothing written');
  }

  console.log(`\norch-o1b(emulator): OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
