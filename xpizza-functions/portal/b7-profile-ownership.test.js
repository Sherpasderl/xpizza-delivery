'use strict';
// B7 (PLAN-5f-B7-identity-ownership r0 → r1 → r2) — identity field ownership, over the real portal handlers (E2 updateBranch, E7
// updateBranchProfile, E8 setBranchActive, E6 createBranchDraft), the real access resolvers and the real branch writers, on the
// FAITHFUL fake RTDB. Logical time only.
//   OWN    r0 §1 / r1 §4: per field AND per endpoint, a merchant naming a Sherpa-owned field is refused with no write
//   PREP   r1 §1: ONE prep writer — the no-op and the version are decided INSIDE the identity transaction, for E2 and E7 alike;
//          E2 stays live without the write switch (rule 27) and gains the projection publish, its replies unchanged
//   STALE  r1 §2 + r2 §1: authorization first; the exact stale shapes (identity / draft / materialized-meanwhile / the Sherpa loser)
//   PHONE  r0 §4: one phone rule (the Honduran mobile) on the draft path too
// Run: node portal/b7-profile-ownership.test.js
const { draftTokenOf } = require('../test/_draft-token');
const assert = require('assert');
const C = require('./branch-lifecycle-core');
const O = require('./ops-core');
const S = require('../branches/branch-store');
const P = require('../branches/branch-ops');
const OWN = require('../branches/identity-ownership');
const PH = require('./branch-phone');
const { fakeRtdb } = require('../test/_fake-rtdb-sdk');

Date.now = () => { throw new Error('b7-profile-ownership.test: Date.now() read — every call here runs on logical time'); };

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('b7-profile-ownership: FAILED — exited without completing'); process.exitCode = 1; } });

const NOW = 1_800_000_000_000;
const DAY = { open: true, start: '11:00', end: '22:00' };
const H7 = { sun: DAY, mon: { open: false }, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY };
const H7B = { ...H7, mon: DAY };
const g = { granted_at: 1, granted_by: 'x' };
const ident = (brand, name, over = {}) => ({ name: 'Third', brand_id: brand, location_name: name, phone: '+50431234567', hours: H7, prep_default_min: 20, hub_lat: 15.6, hub_lng: -88.0,
  address_line: 'Calle 1', zone: { type: 'circle', radius_km: 5 }, delivery_radius_km: 5, whatsapp_instance: '', whatsapp_enabled: false, active: true, active_changed_at: 1, version: 3, ...over });
const DRAFT = { brand_id: 'tb_brand', location_name: 'Plaza', phone: '+50431234567', hours: H7, prep_default_min: 20, created_at: 1, created_by: 'ownerTB', op_id: 'opP', inc: 'c1' };
const { seeded: seeded_world } = require('../test/_seed-id-claims');   // G7a A0: the world runs the owner's REAL id-claim seed before its first create
const world = async (...a) => seeded_world(world0(...a));
function world0() {
  return fakeRtdb({
    platform_config: { membership_writes_enabled: true, service_bounds: { min_lat: 13, max_lat: 17, min_lng: -90, max_lng: -83 } },
    brands: {
      tb_brand: { name: 'Third', active: true, locations: { tb_sur: 'member', tb_este: 'staged' }, activation: { state: 'on', since: 1 }, projection_gen: 2 },
      tb_otra: { name: 'Otra', active: true, locations: { tb_otra: 'member' }, activation: { state: 'on', since: 1 } },
    },
    restaurants: {
      tb_sur: { identity: ident('tb_brand', 'Sur'), handhelds: { h1: { kind: 'handheld', last_seen: NOW - 5 } }, kitchen_staff: { staffSur: true } },
      tb_este: { identity: ident('tb_brand', 'Este', { active: false, version: 1 }), handhelds: { h2: { kind: 'handheld', last_seen: NOW - 5 } } },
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
    platform_admins: { sherpaAdm: true },   // B7 r3: a Sherpa admin with no merchant membership (E8's only caller)
    menus: { tb_brand: { published: true } },
  });
}
let t = 0;
const deps = (db, extra = {}) => ({ db, verifyIdToken: async (tok) => ({ uid: tok }), now: () => NOW + (++t), clock: () => NOW + t, log: { warn() {}, log() {} }, ...extra });
const req = (uid, body, method = 'POST') => ({ method, body, get: (h) => (h === 'authorization' && uid ? `Bearer ${uid}` : undefined) });
const snap = (db) => JSON.stringify(db.get(''));
const e2 = (db, who, rid, ver, prep, extra) => O.updateBranchCore(deps(db, extra), req(who, { rid, expectedVersion: ver, patch: { prep_default_min: prep } }));
const e7 = (db, who, rid, ver, patch, extra) => C.updateBranchProfileCore(deps(db, extra), req(who, { rid, expectedVersion: ver, patch }));
const e8 = (db, who, rid, ver, active) => C.setBranchActiveCore(deps(db), req(who, { rid, expectedVersion: ver, active }));
const DENIED = { status: 403, body: { error: 'not_authorized' } };
const PROFILE = (id) => ({ phone: id.phone, hours: id.hours, prep_default_min: id.prep_default_min });
async function refused(label, db, call, expected) {
  const before = snap(db);
  assert.deepStrictEqual(await call(), expected, label);
  assert.strictEqual(snap(db), before, `${label}: nothing written`);
}

(async () => {
  // ── OWN: the ownership table is the one list; per field and per endpoint a merchant cannot write a Sherpa field ──
  {
    assert.deepStrictEqual(Object.keys(OWN.OWNERSHIP).filter((f) => OWN.OWNERSHIP[f] === 'merchant').sort(), ['hours', 'phone', 'prep_default_min'], 'B7-OWN the merchant-owned fields');
    assert.deepStrictEqual(Object.keys(C.GROUP_CAP).filter((f) => f !== 'location_name').sort(), OWN.merchantFields().slice().sort(), 'B7-OWN E7 admits exactly the merchant fields (location_name is answered rename_cli_only first)');
    for (const f of Object.keys(ident('tb_brand', 'Sur'))) assert.ok(OWN.OWNERSHIP[f], `B7-OWN every field a real identity carries is in the table: ${f}`);
    const sherpa = OWN.sherpaFields().filter((f) => f !== 'location_name');
    assert.ok(['name', 'display_name', 'display_mark', 'hub_lat', 'hub_lng', 'address_line', 'address_reference', 'zone', 'delivery_radius_km', 'active', 'whatsapp_enabled', 'whatsapp_instance',
      'brand_color', 'brand_color_dark', 'uses_platform_factura'].every((f) => sherpa.includes(f)), 'B7-OWN the Sherpa-owned fields of r0 §1 / §5 / r1 §5');
    const VALUE = { name: 'Otro', display_name: 'Otro', display_mark: 'O', hub_lat: 15.7, hub_lng: -88.2, address_line: 'Blvd 9', address_reference: 'x', zone: { type: 'circle', radius_km: 9 },
      delivery_radius_km: 9, active: false, whatsapp_enabled: true, whatsapp_instance: 'otra', brand_color: '#112233', brand_color_dark: '#112233', uses_platform_factura: true };
    for (const f of [...sherpa, ...OWN.internalFields()]) {
      const value = f in VALUE ? VALUE[f] : 7;
      for (const [who, rid, ver] of [['ownerTB', 'tb_sur', 3], ['mgrSur', 'tb_sur', 3], ['ownerTB', 'tb_este', 1], ['sherpaAdm', 'tb_brand_plaza', P.draftToken(DRAFT)]]) {
        const db = (await world());
        await refused(`B7-OWN-E7 ${f} by ${who} on ${rid}`, db, () => e7(db, who, rid, ver, { [f]: value }), { status: 403, body: { error: 'forbidden_field' } });
        const db2 = (await world());
        await refused(`B7-OWN-E7 ${f} mixed with a merchant field`, db2, () => e7(db2, who, rid, ver, { prep_default_min: 30, [f]: value }), { status: 403, body: { error: 'forbidden_field' } });
      }
      const db = (await world());
      await refused(`B7-OWN-E2 ${f}`, db, () => O.updateBranchCore(deps(db), req('ownerTB', { rid: 'tb_sur', expectedVersion: 3, patch: { [f]: value } })), { status: 400, body: { error: 'bad_patch' } });
      const db3 = (await world());
      await refused(`B7-OWN-E2 ${f} beside prep`, db3, () => O.updateBranchCore(deps(db3), req('ownerTB', { rid: 'tb_sur', expectedVersion: 3, patch: { prep_default_min: 30, [f]: value } })), { status: 400, body: { error: 'bad_patch' } });
    }
    for (const [who, rid, ver] of [['ownerTB', 'tb_sur', 3], ['mgrSur', 'tb_sur', 3], ['sherpaAdm', 'tb_brand_plaza', P.draftToken(DRAFT)]]) {
      const db = (await world());
      await refused(`B7-OWN-E7 location_name by ${who}`, db, () => e7(db, who, rid, ver, { location_name: 'Otro' }), { status: 409, body: { error: 'rename_cli_only' } });
    }
    // the merchant fields: an owner and a manager succeed; a non-member, staff and a dispatcher do not
    const NEXT = { phone: '+50481234567', hours: H7B, prep_default_min: 35 };
    for (const f of OWN.merchantFields()) {
      for (const who of ['ownerTB', 'mgrSur']) {
        const db = (await world());
        const r = await e7(db, who, 'tb_sur', 3, { [f]: NEXT[f] });
        assert.deepStrictEqual(r, { status: 200, body: { version: 4, lifecycle: 'identity', projection: 'published' } }, `B7-OWN-E7 ${f} by ${who}`);
        assert.deepStrictEqual(db.get(`restaurants/tb_sur/identity/${f}`), NEXT[f]);
      }
      for (const who of ['ownerOT', 'mgrOtra', 'mgrEst', 'staffSur', 'disp01', 'nobody01']) {
        const db = (await world());
        await refused(`B7-OWN-E7 ${f} by ${who}`, db, () => e7(db, who, 'tb_sur', 3, { [f]: NEXT[f] }), DENIED);
      }
    }
    ok('B7-OWN: every Sherpa-owned or server-internal field is refused on E7 (403 forbidden_field, alone or mixed, identity / staged / draft) and on E2 (400 bad_patch); a rename is 409 rename_cli_only; phone / hours / prep are edited by the owner and the branch\'s manager only');
  }

  // ── PREP: E2 stays LIVE whatever the write switch says (rule 27) and republishes the projection; its replies keep their shape ──
  {
    for (const [label, mk] of [['missing', () => { const db = world0(); db.root.platform_config = { service_bounds: {} }; return db; }], ['false', () => { const db = world0(); db.root.platform_config.membership_writes_enabled = false; return db; }],
      ['read failure', () => { const db = world0(); const ref = db.ref; db.ref = (p) => (p === 'platform_config/membership_writes_enabled' ? { once: async () => { throw new Error('down'); } } : ref(p)); return db; }]]) {
      const db = mk(); const before = snap(db);
      // E7 (the membership write surface) still refuses on the same world, with nothing written …
      assert.deepStrictEqual(await e7(db, 'ownerTB', 'tb_sur', 3, { prep_default_min: 30 }), { status: 503, body: { error: 'writes_disabled' } }, `B7-E2-LIVE ${label}: E7 still refuses`);
      assert.strictEqual(snap(db), before, `B7-E2-LIVE ${label}: E7 wrote nothing`);
      // … while E2, the prep edit that is live today, commits exactly as before
      assert.deepStrictEqual(await e2(db, 'ownerTB', 'tb_sur', 3, 30), { status: 200, body: { identity_version: 4, editable: { prep_default_min: 30 } } }, `B7-E2-LIVE ${label}: E2 commits with the switch off`);
      assert.deepStrictEqual([db.get('restaurants/tb_sur/identity/prep_default_min'), db.get('restaurants/tb_sur/identity/version')], [30, 4], `B7-E2-LIVE ${label}: stored`);
    }
    let db;
    for (const who of ['ownerTB', 'mgrSur']) {
      db = (await world());
      assert.deepStrictEqual(await e2(db, who, 'tb_sur', 3, 30), { status: 200, body: { identity_version: 4, editable: { prep_default_min: 30 } } }, `B7-E2-SHAPE ${who}: the success reply is unchanged`);
      assert.strictEqual(db.get('public/brands/tb_brand/source/versions/tb_sur'), 4, `B7-E2-PUBLISH ${who}: the brand projection is republished at the new version`);
      assert.deepStrictEqual(await e2(db, who, 'tb_sur', 4, 30), { status: 200, body: { noop: true, identity_version: 4, editable: { prep_default_min: 30 } } }, 'B7-E2-SHAPE noop unchanged');
      assert.deepStrictEqual(await e2(db, who, 'tb_sur', 3, 31), { status: 409, body: { error: 'stale_branch', identity_version: 4, editable: { prep_default_min: 30 } } }, 'B7-E2-SHAPE stale unchanged');
    }
    // a staged branch is not in the projection: the write commits, nothing is published
    db = (await world());
    assert.deepStrictEqual(await e2(db, 'mgrEst', 'tb_este', 1, 30), { status: 200, body: { identity_version: 2, editable: { prep_default_min: 30 } } }, 'B7-E2 a staged branch');
    assert.strictEqual(db.get('public/brands/tb_brand'), null, 'B7-E2-PUBLISH a staged branch publishes nothing');
    // a publish that fails never changes E2's reply; the ONE projection_stale alert is raised
    db = (await world()); db.root.brands.tb_brand.locations.tb_mal = 'member'; db.root.restaurants.tb_mal = { identity: ident('tb_brand', 'Mal', { zone: 'x' }) };
    assert.deepStrictEqual(await e2(db, 'ownerTB', 'tb_sur', 3, 30), { status: 200, body: { identity_version: 4, editable: { prep_default_min: 30 } } }, 'B7-E2-PUBLISH-DEFERRED the reply is the committed one');
    assert.strictEqual(db.get('dispatcher_alerts/projection_stale_tb_brand/count'), 1, 'B7-E2-PUBLISH-DEFERRED the alert');
    // E2's own answers survive
    db = (await world()); db.root.restaurants.tb_sur.identity.hub_lat = 'x';
    await refused('B7-E2 identity_malformed kept', db, () => e2(db, 'ownerTB', 'tb_sur', 3, 30), { status: 409, body: { error: 'identity_malformed' } });
    db = (await world());
    await refused('B7-E2 foreign owner', db, () => e2(db, 'ownerOT', 'tb_sur', 3, 30), DENIED);
    ok('B7-E2: prep time stays live with the write switch missing / false / unreadable (E7 refuses 503 writes_disabled on the same world, zero writes); the member projection republished; success / noop / stale / malformed replies byte-identical to before; a staged branch publishes nothing; a failed publish only raises the alert');
  }

  // ── PREP: the no-op is decided inside the transaction — a concurrent edit is never answered «noop» (E2 and E7) ──
  {
    // the request asks for prep 20 at version 3 (what the screen shows); a concurrent edit makes it version 4 / prep 25.
    // `after` = the edit lands right after the request's k-th read of the identity node; 'txn' = right before its transaction.
    // a NEW node object, never an in-place edit: a snapshot already handed out keeps what it read (as a real RTDB snapshot does)
    const concurrent = (db) => { const r = db.root.restaurants.tb_sur; r.identity = { ...r.identity, prep_default_min: 25, version: 4 }; };
    const run = async (call, after) => {
      const db = (await world()); const ref = db.ref; let reads = 0; let landed = false;
      if (after === 'txn') db.hooks['restaurants/tb_sur/identity'] = async () => { concurrent(db); landed = true; };
      else db.ref = (p) => { const r = ref(p); if (p !== 'restaurants/tb_sur/identity') return r; return { ...r, once: async (...a) => { const s = await r.once(...a); if (++reads === after && !landed) { concurrent(db); landed = true; } return s; } }; };
      const r = await call(db);
      return { r, landed, version: db.get('restaurants/tb_sur/identity/version'), prep: db.get('restaurants/tb_sur/identity/prep_default_min') };
    };
    for (const [name, call, staleBody] of [
      ['E2', (db) => e2(db, 'mgrSur', 'tb_sur', 3, 20), { error: 'stale_branch', identity_version: 4, editable: { prep_default_min: 25 } }],
      ['E7', (db) => e7(db, 'mgrSur', 'tb_sur', 3, { prep_default_min: 20 }), { error: 'stale_branch', identity_version: 4, editable: { phone: '+50431234567', hours: H7, prep_default_min: 25 } }],
    ]) {
      let landings = 0;
      for (const after of [1, 2, 3, 4, 5, 6, 7, 8, 'txn']) {   // every read the request makes of the node (more than it makes: the tail is the honest no-op)
        const o = await run(call, after);
        if (o.landed) {
          landings += 1;
          assert.deepStrictEqual(o.r, { status: 409, body: staleBody }, `B7-PREP-INTERLEAVE ${name} (edit after ${after}): a concurrent edit is answered stale with the winner's record, never noop`);
          assert.deepStrictEqual([o.version, o.prep], [4, 25], 'the concurrent edit stands');
        } else {
          assert.deepStrictEqual([o.r.status, o.r.body.noop, o.version, o.prep], [200, true, 3, 20], `B7-PREP-INTERLEAVE ${name} (no edit landed at ${after}): an honest noop`);
        }
      }
      assert.ok(landings >= 1, `B7-PREP-INTERLEAVE ${name}: at least one interleaving really landed`);
      // and the write case: the request changes prep, the edit lands before the transaction → stale, the edit stands
      const db = (await world()); db.hooks['restaurants/tb_sur/identity'] = async () => concurrent(db);
      const w = name === 'E2' ? await e2(db, 'mgrSur', 'tb_sur', 3, 40) : await e7(db, 'mgrSur', 'tb_sur', 3, { prep_default_min: 40 });
      assert.deepStrictEqual(w, { status: 409, body: staleBody }, `B7-PREP-INTERLEAVE ${name} write`);
      assert.deepStrictEqual([db.get('restaurants/tb_sur/identity/version'), db.get('restaurants/tb_sur/identity/prep_default_min')], [4, 25]);
    }
    ok('B7-PREP-INTERLEAVE: for E2 and E7 alike a concurrent edit (version 3 → 4) is answered 409 stale_branch with the current record wherever it lands; «noop» only when the stored record still is the one the caller saw');
  }

  // ── STALE: the identity shape per caller, on E7 and E8 ──
  {
    for (const who of ['ownerTB', 'mgrSur']) {
      const db = (await world());
      await refused(`B7-STALE-E7 ${who}`, db, () => e7(db, who, 'tb_sur', 2, { prep_default_min: 30 }),
        { status: 409, body: { error: 'stale_branch', identity_version: 3, editable: PROFILE(ident('tb_brand', 'Sur')) } });
    }
    let db = (await world());
    await refused('B7-STALE-E7 a staged branch\'s manager', db, () => e7(db, 'mgrEst', 'tb_este', 9, { hours: H7B }),
      { status: 409, body: { error: 'stale_branch', identity_version: 1, editable: PROFILE(ident('tb_brand', 'Este')) } });
    // E8 (B7 r3: a Sherpa admin's, both directions): an admin holds no branch membership, so the stale reply is the BARE code;
    // the brand owner and the staged branch's manager are refused before any version is compared
    db = (await world());
    await refused('B7-STALE-E8 off', db, () => e8(db, 'sherpaAdm', 'tb_sur', 2, false), { status: 409, body: { error: 'stale_branch' } });
    db = (await world());
    await refused('B7-STALE-E8 on', db, () => e8(db, 'sherpaAdm', 'tb_este', 9, true), { status: 409, body: { error: 'stale_branch' } });
    for (const [who, rid, ver, active] of [['ownerTB', 'tb_sur', 2, false], ['ownerTB', 'tb_este', 9, true], ['mgrEst', 'tb_este', 9, true]]) {
      db = (await world());
      await refused(`B7-STALE-E8 ${who} ${rid}: a merchant learns nothing about the version`, db, () => e8(db, who, rid, ver, active), DENIED);
    }
    ok('B7-STALE identity: E7 answers 409 { stale_branch, identity_version, editable: the caller\'s editable fields } for an owner and a manager; E8 answers a Sherpa admin the bare stale_branch and a merchant 403 — nothing written');
  }

  // ── STALE: authorization FIRST — a caller with no access learns nothing about versions, on every path ──
  {
    const tok = P.draftToken(DRAFT);
    const cases = [
      ['identity, correct version', (db, who) => e7(db, who, 'tb_sur', 3, { prep_default_min: 30 })],
      ['identity, wrong version', (db, who) => e7(db, who, 'tb_sur', 99, { prep_default_min: 30 })],
      ['draft, correct token', (db, who) => e7(db, who, 'tb_brand_plaza', tok, { prep_default_min: 30 })],
      ['draft, wrong token', (db, who) => e7(db, who, 'tb_brand_plaza', 'd.opP.c1.7', { prep_default_min: 30 })],
      ['draft token against an identity (materialized meanwhile)', (db, who) => e7(db, who, 'tb_sur', tok, { prep_default_min: 30 })],
      ['draft token against a staged identity', (db, who) => e7(db, who, 'tb_este', tok, { prep_default_min: 30 })],
      ['E2 correct', (db, who) => e2(db, who, 'tb_sur', 3, 30)], ['E2 wrong', (db, who) => e2(db, who, 'tb_sur', 99, 30)],
      ['E8 correct', (db, who) => e8(db, who, 'tb_sur', 3, false)], ['E8 wrong', (db, who) => e8(db, who, 'tb_sur', 99, false)],
      ['E8 on correct', (db, who) => e8(db, who, 'tb_este', 1, true)], ['E8 on wrong', (db, who) => e8(db, who, 'tb_este', 99, true)],
    ];
    for (const [label, call] of cases) {
      for (const who of ['ownerOT', 'mgrOtra', 'nobody01']) {
        const db = (await world());
        await refused(`B7-STALE-AUTH-FIRST ${label} by ${who}`, db, () => call(db, who), DENIED);
      }
    }
    // B7 r3 §5b: a DRAFT is hidden from the restaurant — the brand's own owner and manager are 403 whatever the token
    for (const [label, call] of cases.filter(([l]) => /draft/.test(l))) {
      for (const who of ['ownerTB', 'mgrSur']) {
        const db = (await world());
        await refused(`B7-STALE-AUTH-FIRST ${label} by the brand's own ${who}`, db, () => call(db, who), DENIED);
      }
    }
    // an integer token against a draft rid: the SAME answer for everyone as a rid that does not exist
    for (const who of ['ownerTB', 'mgrSur', 'ownerOT', 'nobody01', 'sherpaAdm']) {
      for (const rid of ['tb_brand_plaza', 'tb_no_such']) {
        const db = (await world());
        await refused(`B7-STALE-AUTH-FIRST integer token on ${rid} by ${who}`, db, () => e7(db, who, rid, 3, { prep_default_min: 30 }), { status: 409, body: { error: 'not_a_branch' } });
      }
    }
    ok('B7-STALE-AUTH-FIRST: another brand\'s owner / manager and a stranger get the SAME 403 with a correct and an incorrect version, on the identity path, the draft path, a draft that was materialized meanwhile, E2 and E8; the brand\'s own owner and manager are 403 on every draft path; an integer token on a draft rid is not_a_branch for everyone, exactly as for a rid that does not exist');
  }

  // ── STALE: the draft shape, and the materialized-meanwhile shape, for a Sherpa admin (the draft's only editor) ──
  {
    let db = (await world());
    assert.strictEqual((await e7(db, 'sherpaAdm', 'tb_brand_plaza', P.draftToken(DRAFT), { prep_default_min: 40 })).status, 200, 'an edit since the screen was drawn');
    await refused('B7-STALE-DRAFT', db, () => e7(db, 'sherpaAdm', 'tb_brand_plaza', P.draftToken(DRAFT), { hours: H7B }),
      { status: 409, body: { error: 'stale_branch', draft_token: 'd.opP.c1.1', draft: { phone: '+50431234567', hours: H7, prep_default_min: 40 } } });
    const b = (await e7(db, 'sherpaAdm', 'tb_brand_plaza', 'd.opP.c1.9', { hours: H7B })).body;
    assert.ok(!('identity_version' in b) && !('editable' in b), 'B7-STALE-DRAFT a draft stale never carries an identity version');
    // materialized meanwhile: the bare stale (the portal re-reads the branch)
    db = (await world());
    const m = await S.materializeBranch(db, { rid: 'tb_brand_plaza', token: await draftTokenOf(db, 'tb_brand_plaza'), location: { hub: { lat: 15.51, lng: -88.03 }, address_line: 'Blvd 1' }, now: NOW + 500, clock: () => NOW + 500 });
    assert.strictEqual(m.ok, true, JSON.stringify(m));
    await refused('B7-STALE-MATERIALIZED', db, () => e7(db, 'sherpaAdm', 'tb_brand_plaza', P.draftToken(DRAFT), { prep_default_min: 30 }), { status: 409, body: { error: 'stale_branch' } });
    for (const who of ['ownerOT', 'ownerTB']) await refused(`B7-STALE-MATERIALIZED ${who} (a merchant)`, db, () => e7(db, who, 'tb_brand_plaza', P.draftToken(DRAFT), { prep_default_min: 30 }), DENIED);
    ok('B7-STALE draft: 409 { stale_branch, draft_token, draft: { phone, hours, prep_default_min } } with the current opaque token and never an identity version; a draft materialized meanwhile → the bare stale_branch, authorized first');
  }

  // ── STALE: a merchant edit against a Sherpa edit, both orders (one version CAS on the one node) ──
  {
    // Sherpa changes the radius (allowed while active); the merchant changes prep
    let db = (await world());
    assert.strictEqual((await e7(db, 'mgrSur', 'tb_sur', 3, { prep_default_min: 30 })).status, 200, 'the merchant wins');
    assert.deepStrictEqual(await S.setBranchLocation(db, { rid: 'tb_sur', input: { zone_radius_km: 6 }, expectedVersion: 3, now: NOW }), { ok: false, error: 'stale_branch' }, 'B7-STALE-SHERPA-LOSES the CLI gets the bare stale');
    assert.deepStrictEqual([db.get('restaurants/tb_sur/identity/version'), db.get('restaurants/tb_sur/identity/delivery_radius_km'), db.get('restaurants/tb_sur/identity/prep_default_min')], [4, 5, 30]);
    db = (await world());
    assert.deepStrictEqual(await S.setBranchLocation(db, { rid: 'tb_sur', input: { zone_radius_km: 6 }, expectedVersion: 3, now: NOW }), { ok: true, version: 4 }, 'Sherpa wins');
    await refused('B7-STALE-MERCHANT-LOSES', db, () => e7(db, 'mgrSur', 'tb_sur', 3, { prep_default_min: 30 }),
      { status: 409, body: { error: 'stale_branch', identity_version: 4, editable: PROFILE(ident('tb_brand', 'Sur')) } });
    assert.deepStrictEqual([db.get('restaurants/tb_sur/identity/delivery_radius_km'), db.get('restaurants/tb_sur/identity/prep_default_min')], [6, 20], 'exactly one of the two edits committed');
    // truly concurrent: the Sherpa write lands between the merchant's read and its transaction
    db = (await world());
    db.hooks['restaurants/tb_sur/identity'] = async () => { assert.strictEqual((await S.setBranchLocation(db, { rid: 'tb_sur', input: { zone_radius_km: 6 }, expectedVersion: 3, now: NOW })).ok, true); };
    assert.deepStrictEqual((await e7(db, 'mgrSur', 'tb_sur', 3, { prep_default_min: 30 })).body, { error: 'stale_branch', identity_version: 4, editable: PROFILE(ident('tb_brand', 'Sur')) }, 'B7-STALE-CONCURRENT');
    assert.deepStrictEqual([db.get('restaurants/tb_sur/identity/version'), db.get('restaurants/tb_sur/identity/delivery_radius_km'), db.get('restaurants/tb_sur/identity/prep_default_min')], [4, 6, 20]);
    ok('B7-STALE merchant vs Sherpa: exactly one commits in either order; the Sherpa CLI loser gets the bare stale_branch, the merchant loser the enriched one with the winner\'s version');
  }

  // ── PHONE: one rule, one module, on the draft path too ──
  {
    assert.strictEqual(P.HN_MOBILE, PH.HN_MOBILE, 'B7-PHONE the planners and the portal share ONE pattern object');
    const input = (phone) => ({ brand_id: 'tb_brand', location_name: 'Norte', phone, hours: H7, prep_default_min: 25 });
    for (const [phone, good] of [['+50431234567', true], ['+50471234567', true], ['+50481234567', true], ['+50491234567', true], ['+50421234567', false], ['+50411234567', false], ['+50461234567', false], ['+15551234567', false],
      ['+5043123456', false], ['+504312345678', false], ['50431234567', false], [' +50431234567', false], [50431234567, false]]) {
      assert.strictEqual(P.draftErrors(input(phone)).includes('bad_phone'), !good, `B7-PHONE draftErrors ${JSON.stringify(phone)}`);
      assert.strictEqual(PH.isHnMobile(phone), good, `B7-PHONE the portal predicate agrees ${JSON.stringify(phone)}`);
      const db = (await world()); const before = snap(db);
      const r = await S.createDraft(db, { input: input(phone), opId: 'opN1', callerUid: 'ownerTB', now: NOW, clock: () => NOW });
      if (good) assert.strictEqual(r.ok, true, `B7-PHONE the draft writer accepts ${phone}`);
      else { assert.deepStrictEqual([r.ok, r.error, r.errors], [false, 'bad_draft', ['bad_phone']], `B7-PHONE the draft writer refuses ${JSON.stringify(phone)}`); assert.strictEqual(snap(db), before, 'nothing written'); }
    }
    // a stored draft with a foreign number cannot be materialized (the preflight lists such drafts before the release)
    const db = (await world()); db.root.restaurants.tb_brand_plaza.draft.phone = '+15551234567';
    const m = await S.materializeBranch(db, { rid: 'tb_brand_plaza', token: await draftTokenOf(db, 'tb_brand_plaza'), location: { hub: { lat: 15.51, lng: -88.03 }, address_line: 'Blvd 1' }, now: NOW + 500, clock: () => NOW + 500 });
    assert.strictEqual(m.ok, false, 'B7-PHONE materialize'); assert.ok(JSON.stringify(m).includes('bad_phone'), JSON.stringify(m));
    assert.strictEqual(db.get('restaurants/tb_brand_plaza/identity'), null);
    // the identity patch planner: the same rule
    assert.deepStrictEqual(P.planProfilePatch({ current: ident('tb_brand', 'Sur'), patch: { phone: '+15551234567' }, expectedVersion: 3 }), { ok: false, errors: ['bad_phone'] }, 'B7-PHONE planProfilePatch');
    ok('B7-PHONE: the Honduran-mobile rule is ONE pattern shared by the portal and the planners; the draft writer, materialize and the profile planner refuse any other number with nothing written');
  }

  FINISHED = true;
  console.log(`\nb7-profile-ownership: OK (${n})`);
})().catch((e) => {   // the failing cell's id first (the planted-bug runner reads it)
  const m = /^((?:B7|IP)-[A-Z0-9-]+)/.exec(String((e && e.message) || ''));
  if (m) console.error(`✗ ${m[1]}`);
  console.error(e); process.exit(1);
});
