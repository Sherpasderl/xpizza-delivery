'use strict';
// B7 r3 (PLAN-5f-B7-r3-delta-admin-only; owner 2026-11-30, supersedes OQ-2) — creating a branch (E6), opening and closing it (E8,
// both directions) and deleting a draft (E10) are SHERPA-ADMIN ONLY: the one gate `admit` (platform_admins/{uid} === true). No
// merchant role — the brand's owner, the branch's manager, staff — passes; restaurants keep their hours / phone / prep (E7, E2).
// Real E6 / E8 / E10 / E1 handlers, the real gate and the real branch writers over the FAITHFUL fake RTDB.
// Every refusal: the whole database byte-identical. Logical time only.
// Run: node portal/b7-admin-lifecycle.test.js
const assert = require('assert');
const C = require('./branch-lifecycle-core');
const O = require('./ops-core');
const P = require('../branches/branch-ops');
const M = require('../access/membership');
const { fakeRtdb } = require('../test/_fake-rtdb-sdk');

Date.now = () => { throw new Error('b7-admin-lifecycle.test: Date.now() read — every call here runs on logical time'); };

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('b7-admin-lifecycle: FAILED — exited without completing'); process.exitCode = 1; } });

const NOW = 1_800_000_000_000;
const DAY = { open: true, start: '11:00', end: '22:00' };
const H7 = { sun: DAY, mon: { open: false }, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY };
const g = { granted_at: 1, granted_by: 'x' };
const ident = (brand, name, over = {}) => ({ name: 'Third', brand_id: brand, location_name: name, phone: '+50431234567', hours: H7, prep_default_min: 20, hub_lat: 15.6, hub_lng: -88.0,
  zone: { type: 'circle', radius_km: 5 }, delivery_radius_km: 5, whatsapp_instance: '', whatsapp_enabled: false, active: true, active_changed_at: 1, version: 3, ...over });
const DRAFT = { brand_id: 'tb_brand', location_name: 'Plaza', phone: '+50431234567', hours: H7, prep_default_min: 20, created_at: 1, created_by: 'sherpaAdm', op_id: 'opP', inc: 'c1' };
// tb_brand (ON): tb_sur member + active, tb_este STAGED (never opened), a draft. tb_otra: another brand.
// sherpaAdm: a platform admin with NO merchant membership anywhere.
const { seeded: seeded_world } = require('../test/_seed-id-claims');   // G7a A0: the world runs the owner's REAL id-claim seed before its first create
const world = async (...a) => require('../test/_pricing-live').live(await seeded_world(world0(...a)));   // B5: after the pricing migration — the activation flag is set (the real writer)
function world0() {
  return fakeRtdb({
    platform_config: { membership_writes_enabled: true, service_bounds: { min_lat: 13, max_lat: 17, min_lng: -90, max_lng: -83 } },
    platform_admins: { sherpaAdm: true },
    brands: {
      tb_brand: { name: 'Third', active: true, locations: { tb_sur: 'member', tb_este: 'staged' }, activation: { state: 'on', since: 1 }, projection_gen: 2 },
      tb_otra: { name: 'Otra', active: true, locations: { tb_otra: 'member' }, activation: { state: 'on', since: 1 } },
    },
    restaurants: {
      tb_sur: { identity: ident('tb_brand', 'Sur'), handhelds: { h1: { kind: 'handheld', last_seen: NOW - 5 } } },
      tb_este: { identity: ident('tb_brand', 'Este', { active: false, version: 1 }), handhelds: { h2: { kind: 'handheld', last_seen: NOW - 5 } }, kitchen_staff: { staffEst: true } },
      tb_brand_plaza: { draft: DRAFT },
      tb_otra: { identity: ident('tb_otra', 'Otra') },
    },
    branch_op_ids: { tb_brand: { opP: { payload_hash: 'h', inc: 'c1', rid: 'tb_brand_plaza' } } },
    rid_reservations: { tb_brand_plaza: { op_id: 'opP', brand_id: 'tb_brand', inc: 'c1' } },
    brand_branch_names: { tb_brand: { plaza: { op_id: 'opP', inc: 'c1' } } },
    brand_members: {
      tb_brand: { owners: { ownerTB: g }, managers: { tb_sur: { mgrSur: g }, tb_este: { mgrEst: g } } },
      tb_otra: { owners: { ownerOT: g }, managers: { tb_otra: { mgrOtra: g } } },
    },
    member_of: { ownerTB: { brands: { tb_brand: 'owner' } }, ownerOT: { brands: { tb_otra: 'owner' } },
      mgrSur: { locations: { tb_sur: 'manager' } }, mgrEst: { locations: { tb_este: 'manager' } }, mgrOtra: { locations: { tb_otra: 'manager' } } },
    dispatchers: { disp01: true },
    menus: { tb_brand: { published: true } },
  });
}
let t = 0;
const deps = (db, extra = {}) => ({ db, verifyIdToken: async (tok) => ({ uid: tok }), now: () => NOW + (++t), clock: () => NOW + t, log: { warn() {}, log() {} }, ...extra });
const req = (uid, body, method = 'POST') => ({ method, body, get: (h) => (h === 'authorization' && uid ? `Bearer ${uid}` : undefined) });
const snap = (db) => JSON.stringify(db.get(''));
const DENIED = { status: 403, body: { error: 'not_authorized' } };
const createBody = (over = {}) => ({ op_id: 'opN1', brand_id: 'tb_brand', location_name: 'Norte', phone: '+50471234567', hours: H7, prep_default_min: 25, ...over });
// the four lifecycle actions, each against a world where a Sherpa admin succeeds
const ACTIONS = {
  'E6 create': (db, who) => C.createBranchDraftCore(deps(db), req(who, createBody())),
  'E8 open': (db, who) => C.setBranchActiveCore(deps(db), req(who, { rid: 'tb_este', expectedVersion: 1, active: true })),
  'E8 close': (db, who) => C.setBranchActiveCore(deps(db), req(who, { rid: 'tb_sur', expectedVersion: 3, active: false })),
  'E10 delete': (db, who) => C.deleteBranchDraftCore(deps(db), req(who, { rid: 'tb_brand_plaza', expectedVersion: P.draftToken(DRAFT) })),
};
// every read path of a call, in order (the gate is proven by the endpoint's own read, not by a manifest)
function readLog(db) {
  const log = []; const ref = db.ref;
  db.ref = (p) => { const r = ref(p); return { ...r, once: async (...a) => { log.push(String(p)); return r.once(...a); } }; };
  return log;
}
// a refusal that writes nothing: the branch records, the roster, the lock and the projection are byte-identical
async function refused(label, db, call, expected) {
  const before = snap(db);
  assert.deepStrictEqual(await call(), expected, label);
  assert.strictEqual(snap(db), before, `${label}: nothing written`);
}

(async () => {
  // ── the capability of the superseded ruling is gone ──
  {
    assert.ok(!M.CAP_NAMES.includes('location.activate'), 'B7-ADMIN-CAP location.activate is not a capability');
    for (const role of ['owner', 'manager', 'dispatcher', 'staff']) assert.strictEqual(M.can({ ok: true, role }, 'location.activate'), false, `B7-ADMIN-CAP role-only stub ${role}`);
    assert.deepStrictEqual(Object.keys(M.BRAND_CAPABILITIES), ['brand.locations'], 'B7-ADMIN-CAP the brand table is unchanged (brand.locations: the owner\'s drafts)');
    const plan = P.planSetActive({ identity: ident('tb_brand', 'Este', { active: false, version: 1 }), active: true, now: NOW, expectedVersion: 1, firstOpeningOnly: true,
      facts: { brandId: 'tb_brand', membership: 'member', brandState: 'on', handheldSeen: true, teamCount: 1, menuPublished: true } });
    assert.deepStrictEqual([plan.ok, plan.membershipTo], [true, null], 'B7-ADMIN-CAP the planner knows no first-opening rule (a member branch re-opens)');
    ok('B7-ADMIN-CAP: location.activate is not registered or granted anywhere; the planner has no first-opening rule; brand.locations stays');
  }

  // ── no merchant role creates, opens, closes or deletes ──
  {
    for (const [name, act] of Object.entries(ACTIONS)) {
      for (const who of ['ownerTB', 'mgrEst', 'mgrSur', 'ownerOT', 'mgrOtra', 'staffEst', 'disp01', 'stranger']) {
        const db = (await world()); const log = readLog(db);
        await refused(`B7-ADMIN-ONLY ${name} by ${who}`, db, () => act(db, who), DENIED);
        assert.ok(log.includes(`platform_admins/${who}`), `B7-ADMIN-ONLY ${name} by ${who}: the refusal is the admin gate's own read`);
      }
    }
    // re-opening a closed branch is no exception: the owner who could before cannot now
    const db = (await world());
    assert.strictEqual((await ACTIONS['E8 close'](db, 'sherpaAdm')).status, 200, 'premise: an admin closed tb_sur (v4)');
    await refused('B7-ADMIN-ONLY E8 re-open by ownerTB', db, () => C.setBranchActiveCore(deps(db), req('ownerTB', { rid: 'tb_sur', expectedVersion: 4, active: true })), DENIED);
    await refused('B7-ADMIN-ONLY E8 re-open by mgrSur', db, () => C.setBranchActiveCore(deps(db), req('mgrSur', { rid: 'tb_sur', expectedVersion: 4, active: true })), DENIED);
    ok('B7-ADMIN-ONLY: E6 create, E8 open, E8 close, E8 re-open and E10 delete are each 403 not_authorized for the brand owner, the branch\'s manager, a sibling / foreign owner or manager, staff, a dispatcher and a stranger — nothing written');
  }

  // ── a Sherpa admin with NO merchant membership does all of it; the replies are the former owner replies ──
  {
    let db = (await world()); let log = readLog(db);
    const c = await ACTIONS['E6 create'](db, 'sherpaAdm');
    assert.deepStrictEqual([c.status, c.body.rid, c.body.state, c.body.version], [200, 'tb_brand_norte', 'draft', P.draftToken(db.get('restaurants/tb_brand_norte/draft'))], 'B7-ADMIN-OK E6 creates the draft');
    assert.strictEqual(db.get('restaurants/tb_brand_norte/draft/created_by'), 'sherpaAdm', 'B7-ADMIN-OK E6 records the admin as the creator');
    assert.ok(log.includes('platform_admins/sherpaAdm'), 'B7-ADMIN-OK E6 read the grant');

    db = (await world()); log = readLog(db);
    const on = await ACTIONS['E8 open'](db, 'sherpaAdm');
    assert.deepStrictEqual(on, { status: 200, body: { ok: true, state: 'active', projection: 'published' } }, 'B7-ADMIN-OK E8 opens a staged branch');
    assert.deepStrictEqual([db.get('brands/tb_brand/locations/tb_este'), db.get('restaurants/tb_este/identity/active'), db.get('public/brands/tb_brand/locations/tb_este/active')], ['member', true, true], 'B7-ADMIN-OK staged → member, active, published');
    assert.ok(log.includes('platform_admins/sherpaAdm'), 'B7-ADMIN-OK E8 read the grant');
    const off = await C.setBranchActiveCore(deps(db), req('sherpaAdm', { rid: 'tb_este', expectedVersion: 2, active: false }));
    assert.deepStrictEqual([off.status, off.body.state, db.get('restaurants/tb_este/identity/active')], [200, 'inactive', false], 'B7-ADMIN-OK E8 closes');
    const again = await C.setBranchActiveCore(deps(db), req('sherpaAdm', { rid: 'tb_este', expectedVersion: 3, active: true }));
    assert.deepStrictEqual([again.status, again.body.state, db.get('restaurants/tb_este/identity/version')], [200, 'active', 4], 'B7-ADMIN-OK E8 re-opens a closed branch');
    assert.deepStrictEqual(await C.setBranchActiveCore(deps(db), req('sherpaAdm', { rid: 'tb_este', expectedVersion: 4, active: true })), { status: 200, body: { noop: true } }, 'B7-ADMIN-OK noop');
    await refused('B7-ADMIN-OK a stale version is the bare stale_branch (an admin has no branch membership, so no editable fields ride along)', db,
      () => C.setBranchActiveCore(deps(db), req('sherpaAdm', { rid: 'tb_este', expectedVersion: 2, active: false })), { status: 409, body: { error: 'stale_branch' } });

    db = (await world()); db.root.brands.tb_brand.activation.state = 'off';
    await refused('B7-ADMIN-OK not_ready is unchanged (a brand that is not on)', db, () => ACTIONS['E8 open'](db, 'sherpaAdm'), { status: 409, body: { error: 'not_ready', unmet: ['brand_not_on'] } });

    db = (await world()); log = readLog(db);
    assert.deepStrictEqual(await ACTIONS['E10 delete'](db, 'sherpaAdm'), { status: 200, body: { ok: true } }, 'B7-ADMIN-OK E10 deletes the draft');
    assert.deepStrictEqual([db.get('restaurants/tb_brand_plaza'), db.get('rid_reservations/tb_brand_plaza')], [{ draft_seq: 1 }, null]);
    assert.ok(log.includes('platform_admins/sherpaAdm'), 'B7-ADMIN-OK E10 read the grant');
    ok('B7-ADMIN-OK: a platform admin who is no merchant member creates a draft (recorded as its creator), opens / closes / re-opens a branch (staged → member, published) and deletes a draft; noop, stale_branch (bare) and not_ready answer as before');
  }

  // ── the grant is EXACTLY true; an unreadable grant is 503, never a pass and never a 403 ──
  {
    for (const [name, act] of Object.entries(ACTIONS)) {
      for (const grant of ['yes', 1, { a: true }, false]) {
        const db = (await world()); db.root.platform_admins.sherpaAdm = grant;
        await refused(`B7-ADMIN-GRANT ${name}: a grant of ${JSON.stringify(grant)} is not a grant`, db, () => act(db, 'sherpaAdm'), DENIED);
      }
      const db = (await world()); const ref = db.ref;
      db.ref = (p) => (String(p).startsWith('platform_admins/') ? { once: async () => { throw new Error('down'); } } : ref(p));
      await refused(`B7-ADMIN-GRANT ${name}: the grant cannot be read`, db, () => act(db, 'sherpaAdm'), { status: 503, body: { error: 'unavailable', retryable: true } });
      // a uid that is not path-safe never reaches platform_admins/<another admin>
      const db2 = (await world()); db2.root.platform_admins = { sherpaAdm: { x: true } }; const log2 = readLog(db2);
      await refused(`B7-ADMIN-GRANT ${name}: a '/'-bearing uid`, db2, () => act(db2, 'sherpaAdm/x'), DENIED);
      assert.ok(!log2.some((p) => p.startsWith('platform_admins')), `B7-ADMIN-GRANT ${name}: no read is made for a uid that is not path-safe`);
    }
    ok('B7-ADMIN-GRANT: on E6 / E8 / E10 the grant is platform_admins/{uid} === true exactly (a string, a number, an object, false → 403); an unreadable grant → 503 unavailable (retryable); a uid that is not path-safe is refused with no read — nothing written');
  }

  // ── the write switch still comes first: off → 503 writes_disabled for an admin too, before the grant is read ──
  {
    for (const [name, act] of Object.entries(ACTIONS)) {
      const db = (await world()); db.root.platform_config.membership_writes_enabled = false; const log = readLog(db);
      await refused(`B7-ADMIN-SWITCH ${name}`, db, () => act(db, 'sherpaAdm'), { status: 503, body: { error: 'writes_disabled' } });
      assert.ok(!log.some((p) => p.startsWith('platform_admins')), `B7-ADMIN-SWITCH ${name}: the grant is not read while the switch is off`);
    }
    ok('B7-ADMIN-SWITCH: with the membership write switch off E6 / E8 / E10 answer 503 writes_disabled to an admin too, before any grant read (unchanged order)');
  }

  // ── §5b: a DRAFT is hidden from the restaurant — E7 on a draft is a Sherpa admin's; E1 shows a merchant no draft ──
  {
    const tok = P.draftToken(DRAFT);
    const e7 = (db, who, rid, ver, patch) => C.updateBranchProfileCore(deps(db), req(who, { rid, expectedVersion: ver, patch }));
    for (const who of ['ownerTB', 'mgrSur', 'mgrEst', 'ownerOT', 'stranger']) {
      const db = (await world()); const log = readLog(db);
      await refused(`B7-DRAFT-HIDDEN E7 on the draft by ${who}`, db, () => e7(db, who, 'tb_brand_plaza', tok, { prep_default_min: 30 }), DENIED);
      assert.ok(!log.some((p) => p.startsWith('restaurants/tb_brand_plaza')), `B7-DRAFT-HIDDEN ${who}: refused before any read of the draft`);
      const db2 = (await world());
      await refused(`B7-DRAFT-HIDDEN an identity token on the draft rid by ${who}`, db2, () => e7(db2, who, 'tb_brand_plaza', 3, { prep_default_min: 30 }), { status: 409, body: { error: 'not_a_branch' } });
      assert.deepStrictEqual(await e7((await world()), who, 'tb_no_such', 3, { prep_default_min: 30 }), { status: 409, body: { error: 'not_a_branch' } }, `B7-DRAFT-HIDDEN ${who}: the same answer as a rid that does not exist`);
    }
    let db = (await world());
    const r = await e7(db, 'sherpaAdm', 'tb_brand_plaza', tok, { hours: { ...H7, mon: DAY }, prep_default_min: 30 });
    assert.deepStrictEqual([r.status, r.body.lifecycle, db.get('restaurants/tb_brand_plaza/draft/prep_default_min'), db.get('public')], [200, 'draft', 30, null], 'B7-DRAFT-HIDDEN a Sherpa admin fills the draft (no projection for a draft)');
    db = (await world()); db.root.platform_config.membership_writes_enabled = false; let log = readLog(db);
    await refused('B7-DRAFT-HIDDEN the write switch first', db, () => e7(db, 'sherpaAdm', 'tb_brand_plaza', tok, { prep_default_min: 30 }), { status: 503, body: { error: 'writes_disabled' } });
    assert.ok(!log.some((p) => p.startsWith('platform_admins')), 'B7-DRAFT-HIDDEN no grant read while the switch is off');
    db = (await world()); const ref = db.ref;
    db.ref = (p) => (String(p).startsWith('platform_admins/') ? { once: async () => { throw new Error('down'); } } : ref(p));
    await refused('B7-DRAFT-HIDDEN the grant cannot be read', db, () => e7(db, 'sherpaAdm', 'tb_brand_plaza', tok, { prep_default_min: 30 }), { status: 503, body: { error: 'unavailable', retryable: true } });

    // E1: the owner of a brand with a draft, and of a draft-ONLY brand, sees neither; an admin who owns the brand sees both
    const adminOf = (d) => ({ ...d, ref: (p) => { const x = d.ref(p); return { ...x, get: () => x.once('value') }; } });
    const e1 = async (d, who) => {
      const res = await O.getMyBranchesCore({ db: adminOf(d), verifyIdToken: async (t2) => ({ uid: t2 }), now: () => NOW, log: { warn() {}, log() {} } }, { method: 'GET', body: {}, get: (h) => (h === 'authorization' ? `Bearer ${who}` : undefined) });
      assert.strictEqual(res.status, 200, JSON.stringify(res.body));
      return res.body;
    };
    const withDraftOnlyBrand = () => {
      const d = world0();
      d.root.brands.tb_nueva = { name: 'Nueva', active: true, locations: { tb_nueva_centro: 'staged' }, activation: { state: 'off', since: 1 }, projection_gen: 1 };
      d.root.restaurants.tb_nueva_centro = { draft: { ...DRAFT, brand_id: 'tb_nueva', location_name: 'Centro', op_id: 'create_tb_nueva' } };
      d.root.branch_op_ids.tb_nueva = { create_tb_nueva: { payload_hash: 'h', inc: 'c1', rid: 'tb_nueva_centro' } };
      d.root.brand_members.tb_nueva = { owners: { ownerTB: g } };
      d.root.member_of.ownerTB.brands.tb_nueva = 'owner';
      return d;
    };
    const merchant = await e1(withDraftOnlyBrand(), 'ownerTB');
    assert.deepStrictEqual(merchant.brands.map((b) => [b.brand_id, b.caps, 'drafts' in b]), [['tb_brand', [], false]], 'B7-DRAFT-HIDDEN E1 for the owner: no drafts key, no brand capability, the draft-only brand is absent');
    assert.ok(!JSON.stringify(merchant).includes('plaza') && !JSON.stringify(merchant).includes('tb_nueva'), 'B7-DRAFT-HIDDEN E1 for the owner: no trace of a draft rid or a draft-only brand anywhere in the reply');
    const dAdm = withDraftOnlyBrand(); dAdm.root.platform_admins.ownerTB = true;
    const adm = await e1(dAdm, 'ownerTB');
    assert.deepStrictEqual(adm.brands.map((b) => [b.brand_id, b.caps, (b.drafts || []).map((x) => x.rid)]), [['tb_brand', ['brand.locations'], ['tb_brand_plaza']], ['tb_nueva', ['brand.locations'], ['tb_nueva_centro']]], 'B7-DRAFT-HIDDEN E1 for an admin who owns the brands: drafts and the draft-only brand, as before');
    ok('B7-DRAFT-HIDDEN: E7 on a draft is 403 for the brand owner / managers / others before any read of the draft, and an identity token on a draft rid is not_a_branch exactly as for a missing rid; a Sherpa admin fills the draft (switch first, unreadable grant 503); E1 gives a merchant no drafts, no brand capability and no draft-only brand — an admin-owner keeps them');
  }

  // ── what restaurants keep (owner option B): a never-opened STAGED branch stays its own team's — everything but opening it ──
  {
    const adminOf = (d) => ({ ...d, ref: (p) => { const x = d.ref(p); return { ...x, get: () => x.once('value') }; } });
    const e1 = async (d, who) => {
      const res = await O.getMyBranchesCore({ db: adminOf(d), verifyIdToken: async (t2) => ({ uid: t2 }), now: () => NOW, log: { warn() {}, log() {} } }, { method: 'GET', body: {}, get: (h) => (h === 'authorization' ? `Bearer ${who}` : undefined) });
      assert.strictEqual(res.status, 200, JSON.stringify(res.body));
      return res.body;
    };
    for (const who of ['ownerTB', 'mgrEst']) {
      const body = await e1((await world()), who);
      const este = body.branches.find((b) => b.rid === 'tb_este');
      assert.ok(este, `B7-STAGED-KEEP E1 for ${who}: the never-opened staged branch is listed`);
      assert.deepStrictEqual([este.lifecycle, 'readiness' in este, este.caps.includes('location.activate'), este.caps.includes('device.pair'), este.caps.includes('location.hours'), 'platform_admin' in body],
        ['staged', true, false, true, true, false], `B7-STAGED-KEEP E1 for ${who}: staged, pairing and hours capabilities, the restaurant part of readiness, no activation capability`);
      assert.ok(este.readiness.unmet.every((k) => ['identity_invalid', 'no_handheld_online', 'no_owner_or_manager'].includes(k)) && (este.readiness.identity_gaps || []).every((k) => ['hours', 'prep'].includes(k)),
        `B7-STAGED-KEEP E1 for ${who}: readiness names only the restaurant's own items (${JSON.stringify(este.readiness)})`);
    }
    const db = (await world());
    const r = await C.updateBranchProfileCore(deps(db), req('mgrEst', { rid: 'tb_este', expectedVersion: 1, patch: { hours: { ...H7, mon: DAY } } }));
    assert.deepStrictEqual([r.status, r.body.version, r.body.lifecycle], [200, 2, 'identity'], 'B7-STAGED-KEEP the staged branch\'s manager edits its hours (E7, an identity)');
    await refused('B7-STAGED-KEEP …and can never open it', db, () => C.setBranchActiveCore(deps(db), req('mgrEst', { rid: 'tb_este', expectedVersion: 2, active: true })), DENIED);
    await refused('B7-STAGED-KEEP nor can its owner', db, () => C.setBranchActiveCore(deps(db), req('ownerTB', { rid: 'tb_este', expectedVersion: 2, active: true })), DENIED);
    assert.deepStrictEqual(await C.updateBranchProfileCore(deps(db), req('sherpaAdm', { rid: 'tb_este', expectedVersion: 2, patch: { prep_default_min: 31 } })), DENIED, 'B7-STAGED-KEEP E7 on an identity is the merchant\'s: a bare admin is not admitted by it');
    ok('B7-STAGED-KEEP: a never-opened staged branch stays visible to its own owner / manager (E1 row, pairing and hours capabilities, E7 hours edit) with no readiness and no way to open it; E7 on an identity does not admit a bare admin');
  }

  FINISHED = true;
  console.log(`\nb7-admin-lifecycle: OK (${n})`);
})().catch((e) => {   // the failing cell's id first (the planted-bug runner reads it)
  const m = /^((?:B7|IP)-[A-Z0-9-]+)/.exec(String((e && e.message) || ''));
  if (m) console.error(`✗ ${m[1]}`);
  console.error(e); process.exit(1);
});
