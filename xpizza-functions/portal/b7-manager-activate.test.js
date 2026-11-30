'use strict';
// B7 OQ-2 (PLAN-5f-B7-identity-ownership-r1-delta-OQ, FINAL STATE + ROUND 2; owner 11-29) — the manager ASSIGNED TO A BRANCH may
// turn it ON for its FIRST OPENING only; turning OFF and re-opening stay the brand OWNER's; the first launch of a brand stays
// Sherpa's. Real E8 / E6 / E1 handlers, the real access resolvers and the real branch writers over the FAITHFUL fake RTDB.
// Every refusal: the whole database byte-identical. Logical time only.
// Run: node portal/b7-manager-activate.test.js
const assert = require('assert');
const C = require('./branch-lifecycle-core');
const O = require('./ops-core');
const P = require('../branches/branch-ops');
const M = require('../access/membership');
const { fakeRtdb } = require('../test/_fake-rtdb-sdk');

Date.now = () => { throw new Error('b7-manager-activate.test: Date.now() read — every call here runs on logical time'); };

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('b7-manager-activate: FAILED — exited without completing'); process.exitCode = 1; } });

const NOW = 1_800_000_000_000;
const DAY = { open: true, start: '11:00', end: '22:00' };
const H7 = { sun: DAY, mon: { open: false }, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY };
const g = { granted_at: 1, granted_by: 'x' };
const ident = (brand, name, over = {}) => ({ name: 'Third', brand_id: brand, location_name: name, phone: '+50431234567', hours: H7, prep_default_min: 20, hub_lat: 15.6, hub_lng: -88.0,
  zone: { type: 'circle', radius_km: 5 }, delivery_radius_km: 5, whatsapp_instance: '', whatsapp_enabled: false, active: true, active_changed_at: 1, version: 3, ...over });
// tb_brand (ON): tb_sur member + active, tb_este STAGED (never opened). tb_otra: another brand with its own manager.
function world() {
  return fakeRtdb({
    platform_config: { membership_writes_enabled: true, service_bounds: { min_lat: 13, max_lat: 17, min_lng: -90, max_lng: -83 } },
    brands: {
      tb_brand: { name: 'Third', active: true, locations: { tb_sur: 'member', tb_este: 'staged' }, activation: { state: 'on', since: 1 }, projection_gen: 2 },
      tb_otra: { name: 'Otra', active: true, locations: { tb_otra: 'member' }, activation: { state: 'on', since: 1 } },
    },
    restaurants: {
      tb_sur: { identity: ident('tb_brand', 'Sur'), handhelds: { h1: { kind: 'handheld', last_seen: NOW - 5 } } },
      tb_este: { identity: ident('tb_brand', 'Este', { active: false, version: 1 }), handhelds: { h2: { kind: 'handheld', last_seen: NOW - 5 } }, kitchen_staff: { staffEst: true } },
      tb_otra: { identity: ident('tb_otra', 'Otra') },
    },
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
const e8 = (db, who, rid, ver, active, d = deps(db)) => C.setBranchActiveCore(d, req(who, { rid, expectedVersion: ver, active }));
const DENIED = { status: 403, body: { error: 'not_authorized' } };
// a refusal that writes nothing: the branch record, the roster, the lock and the projection are byte-identical
async function refused(label, db, call, expected) {
  const before = snap(db);
  assert.deepStrictEqual(await call(), expected, label);
  assert.strictEqual(snap(db), before, `${label}: nothing written`);
}

(async () => {
  // ── R2-2: the capability is REGISTERED (capsFor filters by CAP_NAMES) and granted ONLY while the branch is staged ──
  {
    const has = (facts, state) => M.capsFor(facts, state).includes('location.activate');
    assert.ok(M.CAP_NAMES.includes('location.activate'), 'B7-CAP-REGISTERED the name is in CAP_NAMES');
    assert.strictEqual(has({ owner: true }, 'staged'), true, 'B7-CAP staged owner ✓');
    assert.strictEqual(has({ manager: true }, 'staged'), true, 'B7-CAP staged manager ✓');
    assert.strictEqual(has({ owner: true }, 'member'), false, 'B7-CAP member owner ✗');
    assert.strictEqual(has({ manager: true }, 'member'), false, 'B7-CAP member manager ✗');
    assert.strictEqual(has({ manager: true, manager_menu: true }, 'member'), false, 'B7-CAP manager_menu ✗');
    assert.strictEqual(has({ dispatcher: true }, 'member'), false, 'B7-CAP dispatcher ✗');
    assert.strictEqual(has({ dispatcher: true }, 'staged'), false, 'B7-CAP dispatcher on a staged branch ✗');
    assert.strictEqual(has({ staff: true }, 'member'), false, 'B7-CAP staff ✗');
    assert.strictEqual(has({ staff: true }, 'staged'), false, 'B7-CAP staff on a staged branch ✗');
    assert.strictEqual(has({ owner: true }, 'retired'), false, 'B7-CAP retired owner ✗');
    for (const role of ['owner', 'manager', 'dispatcher', 'staff']) assert.strictEqual(M.can({ ok: true, role }, 'location.activate'), false, `B7-CAP role-only stub ${role} ✗`);
    assert.deepStrictEqual(Object.keys(M.BRAND_CAPABILITIES), ['brand.locations'], 'B7-CAP the brand table is untouched');
    ok('B7-CAP: location.activate is registered, held by a STAGED branch\'s owner and manager only — no member-state role, no role-only stub, no brand capability');
  }

  // ── MANAGER-ON: the staged branch's own manager opens it ──
  {
    const db = world();
    assert.deepStrictEqual(await e8(db, 'mgrEst', 'tb_este', 1, true), { status: 200, body: { ok: true, state: 'active', projection: 'published' } }, 'B7-E8-MANAGER-ON');
    assert.deepStrictEqual([db.get('restaurants/tb_este/identity/active'), db.get('restaurants/tb_este/identity/version'), db.get('brands/tb_brand/locations/tb_este'), db.get('public/brands/tb_brand/locations/tb_este/active')],
      [true, 2, 'member', true], 'B7-E8-MANAGER-ON the branch is active, a member, and published');
    ok('B7-E8-MANAGER-ON: the manager assigned to a ready, never-opened branch turns it on (200, staged → member, projection published)');
  }

  // ── every refusal of the ON direction that is about WHO asks ──
  {
    for (const [label, who] of [['B7-E8-MANAGER-SIBLING (same brand, other branch)', 'mgrSur'], ['B7-E8-MANAGER-FOREIGN (another brand)', 'mgrOtra'], ['B7-E8-OWNER-FOREIGN', 'ownerOT'],
      ['B7-E8-STAFF on', 'staffEst'], ['B7-E8-DISPATCHER on', 'disp01'], ['B7-E8-NOBODY on', 'nobody01']]) {
      const db = world();
      await refused(label, db, () => e8(db, who, 'tb_este', 1, true), DENIED);
    }
    ok('B7-E8 who: a sibling branch\'s manager, another brand\'s manager / owner, kitchen staff, a dispatcher and a stranger are each 403 not_authorized with nothing written');
  }

  // ── the OFF direction never consults the capability ──
  {
    let db = world();
    await refused('B7-E8-STAGED-MANAGER-OFF', db, () => e8(db, 'mgrEst', 'tb_este', 1, false), DENIED);   // holds location.activate (staged); the owner here would get 200 noop
    db = world();
    await refused('B7-E8-MANAGER-OFF', db, () => e8(db, 'mgrSur', 'tb_sur', 3, false), DENIED);
    db = world();
    await refused('B7-E8-STAFF off', db, () => e8(db, 'staffEst', 'tb_este', 1, false), DENIED);
    db = world();
    assert.deepStrictEqual(await e8(db, 'ownerTB', 'tb_este', 1, false), { status: 200, body: { noop: true } }, 'B7-E8-OWNER-OFF the owner on the same staged branch is admitted (noop)');
    assert.strictEqual((await e8(db, 'ownerTB', 'tb_sur', 3, false)).status, 200, 'B7-E8-OWNER-OFF the owner turns a branch off');
    ok('B7-E8 off: a staged branch\'s manager (who holds the capability), an open branch\'s manager and staff are 403 with nothing written; the owner is unchanged');
  }

  // ── MANAGER-FIRST-LAUNCH + MANAGER-NOT-READY: the readiness gate is the owner's, codes from READINESS_CODES ──
  {
    const cases = [
      ['brand_not_on', (db) => { db.root.brands.tb_brand.activation.state = 'off'; }, {}],
      ['identity_invalid', (db) => { db.root.restaurants.tb_este.identity.prep_default_min = 2; }, { identity_gaps: ['prep'] }],
      ['no_handheld_online', (db) => { delete db.root.restaurants.tb_este.handhelds; }, {}],
      ['menu_not_published', (db) => { delete db.root.menus; }, {}],
    ];
    for (const [code, breakIt, extra] of cases) {
      assert.ok(P.READINESS_CODES.includes(code), `${code} is a published readiness code`);
      const db = world(); breakIt(db);
      await refused(`B7-E8-MANAGER-NOT-READY ${code}`, db, () => e8(db, 'mgrEst', 'tb_este', 1, true), { status: 409, body: { error: 'not_ready', unmet: [code], ...extra } });
      assert.strictEqual(db.get('brands/tb_brand/locations/tb_este'), 'staged');
    }
    ok('B7-E8-MANAGER-FIRST-LAUNCH / NOT-READY: a brand that is not on → 409 not_ready brand_not_on (the first launch stays Sherpa\'s); identity / handheld / menu gaps answer as for the owner; nothing activated');
  }

  // ── MANAGER-ACCESS-DOWN: a failed access read is retryable, never a refusal and never an admission ──
  {
    const db = world(); const ref = db.ref; const before = snap(db);
    db.ref = (p) => (p === 'brand_members/tb_brand/managers/tb_este/mgrEst' ? { once: async () => { throw new Error('down'); } } : ref(p));
    assert.deepStrictEqual(await e8(db, 'mgrEst', 'tb_este', 1, true), { status: 503, body: { error: 'unavailable', retryable: true } }, 'B7-E8-MANAGER-ACCESS-DOWN');
    assert.strictEqual(snap(db), before, 'nothing written');
    ok('B7-E8-MANAGER-ACCESS-DOWN: the access read failing for a non-owner → 503 unavailable (retryable), nothing written');
  }

  // ── MANAGER-REOPEN: an owner's deliberate «off» is not reversible by the manager ──
  {
    const db = world();
    assert.strictEqual((await e8(db, 'ownerTB', 'tb_este', 1, true)).status, 200, 'the owner opens');
    assert.strictEqual((await e8(db, 'ownerTB', 'tb_este', 2, false)).status, 200, 'the owner closes');
    await refused('B7-E8-MANAGER-REOPEN', db, () => e8(db, 'mgrEst', 'tb_este', 3, true), DENIED);
    assert.deepStrictEqual(await e8(db, 'ownerTB', 'tb_este', 3, true), { status: 200, body: { ok: true, state: 'active', projection: 'published' } }, 'B7-E8-OWNER-REOPEN the owner re-opens as today');
    ok('B7-E8-MANAGER-REOPEN: after the owner opened and closed the branch its manager is 403 (nothing written); the owner re-opens');
  }

  // ── MANAGER-RACE (Codex #503): admitted while staged, then the owner opens + closes BEFORE the writer runs ──
  {
    // the manager's request pauses at the WRITER's first read (the whole identity node) — admission reads only the brand_id leaf
    const race = async (expectedVersion) => {
      const db = world(); const ref = db.ref;
      let release; const gate = new Promise((r) => { release = r; });
      let reached; const atWriter = new Promise((r) => { reached = r; });
      let armed = true;
      db.ref = (p) => {
        const r = ref(p);
        if (p !== 'restaurants/tb_este/identity' || !armed) return r;
        return { ...r, once: async (...a) => { if (armed) { armed = false; reached(); await gate; } return r.once(...a); } };
      };
      const pending = e8(db, 'mgrEst', 'tb_este', expectedVersion, true);
      await atWriter;
      assert.strictEqual(db.get('brands/tb_brand/locations/tb_este'), 'staged', 'premise: the manager was admitted while the branch was staged');
      assert.strictEqual((await e8(db, 'ownerTB', 'tb_este', 1, true)).status, 200, 'the owner opens (v2)');
      assert.strictEqual((await e8(db, 'ownerTB', 'tb_este', 2, false)).status, 200, 'the owner closes (v3)');
      const was = JSON.parse(snap(db));
      release();
      const r = await pending;
      const after = JSON.parse(snap(db));
      assert.deepStrictEqual([after.restaurants, after.brands, after.brand_members, after.public], [was.restaurants, was.brands, was.brand_members, was.public], 'B7-E8-MANAGER-RACE identity, roster and projection unchanged');
      assert.strictEqual(db.get('restaurants/tb_este/identity/active'), false, 'B7-E8-MANAGER-RACE the branch stays inactive');
      return r;
    };
    assert.deepStrictEqual(await race(3), DENIED, 'B7-E8-MANAGER-RACE the first-opening proof is made under the brand lock, at commit');
    const stale = await race(1);   // r1 §2: the stale reply carries the current version and the caller's editable fields (never a Sherpa field)
    assert.deepStrictEqual([stale.status, stale.body.error, stale.body.identity_version, Object.keys(stale.body).sort(), Object.keys(stale.body.editable || {}).sort()],
      [409, 'stale_branch', 3, ['editable', 'error', 'identity_version'], ['hours', 'phone', 'prep_default_min']], 'B7-E8-MANAGER-RACE the stale form (old version)');
    ok('B7-E8-MANAGER-RACE: a manager admitted while staged whose write lands after the owner opened and closed the branch is 403 (current version) or 409 stale_branch (old version); the branch stays inactive');
  }

  // ── the pure planner: the first-opening line sits after the version and noop checks, on the ON direction only ──
  {
    const id = ident('tb_brand', 'Este', { active: false, version: 3 });
    const facts = (membership) => ({ membership, brandState: 'on', handheldSeen: true, teamCount: 1, menuPublished: true, brandId: 'tb_brand' });
    const plan = (over) => P.planSetActive({ identity: id, active: true, facts: facts('member'), now: 5, expectedVersion: 3, ...over });
    assert.deepStrictEqual(plan({ firstOpeningOnly: true }), { ok: false, error: 'not_first_opening' }, 'B7-PLAN a member branch is not a first opening');
    assert.strictEqual(plan({ firstOpeningOnly: true, facts: facts('staged') }).ok, true, 'B7-PLAN a staged branch is');
    assert.strictEqual(plan({}).ok, true, 'B7-PLAN without the flag a member re-opens (the owner)');
    assert.deepStrictEqual(plan({ firstOpeningOnly: true, expectedVersion: 2 }), { ok: false, error: 'stale_branch' }, 'B7-PLAN stale first');
    assert.deepStrictEqual(P.planSetActive({ identity: { ...id, active: true }, active: true, facts: facts('member'), now: 5, expectedVersion: 3, firstOpeningOnly: true }), { ok: false, error: 'noop' }, 'B7-PLAN noop first');
    assert.strictEqual(P.planSetActive({ identity: { ...id, active: true }, active: false, facts: {}, now: 5, expectedVersion: 3, firstOpeningOnly: true }).ok, true, 'B7-PLAN the OFF direction never sees the flag');
    ok('B7-PLAN: planSetActive refuses not_first_opening only for an activation carrying the flag on a branch that is not staged; stale and noop come first');
  }

  // ── E6 is not widened: a manager (even one holding location.activate) cannot create a draft ──
  {
    const body = { op_id: 'opN1', brand_id: 'tb_brand', location_name: 'Norte', phone: '+50471234567', hours: H7, prep_default_min: 25 };
    for (const who of ['mgrEst', 'mgrSur']) {
      const db = world();
      await refused(`B7-E6-MANAGER ${who}`, db, () => C.createBranchDraftCore(deps(db), req(who, body)), DENIED);
    }
    ok('B7-E6-MANAGER: creating a branch draft stays owner-only (403, nothing written)');
  }

  // ── E1: readiness rides with the capability, and the owner keeps it for re-opening ──
  {
    const adminOf = (db) => ({ ...db, ref: (p) => { const r = db.ref(p); return { ...r, get: () => r.once('value') }; } });
    const e1 = async (db, who) => {
      const r = await O.getMyBranchesCore({ db: adminOf(db), verifyIdToken: async (tok) => ({ uid: tok }), now: () => NOW, log: { warn() {}, log() {} } }, { method: 'GET', body: {}, get: (h) => (h === 'authorization' ? `Bearer ${who}` : undefined) });
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      return Object.fromEntries(r.body.branches.map((b) => [b.rid, b]));
    };
    let db = world(); db.root.restaurants.tb_este.identity.prep_default_min = 2;
    let rows = await e1(db, 'mgrEst');
    assert.ok(rows.tb_este.caps.includes('location.activate'), 'B7-E1-MANAGER-READINESS the staged row carries the capability');
    assert.deepStrictEqual(rows.tb_este.readiness, { unmet: ['identity_invalid'], identity_gaps: ['prep'] }, 'B7-E1-MANAGER-READINESS the manager sees why its branch is not ready');
    assert.deepStrictEqual(rows.tb_este.readiness, (({ unmet, identity_gaps }) => ({ unmet, identity_gaps }))((await e8(db, 'mgrEst', 'tb_este', 1, true)).body), 'E1 readiness = E8 not_ready for the same caller');
    rows = await e1(db, 'mgrSur');
    assert.deepStrictEqual(Object.keys(rows), ['tb_sur'], 'a sibling manager has no row for the staged branch');
    assert.ok(!('readiness' in rows.tb_sur) && !rows.tb_sur.caps.includes('location.activate'), 'an open branch\'s manager row: no capability, no readiness');
    // the owner: opens → closes → the inactive MEMBER row still carries readiness → re-opens
    db = world();
    assert.strictEqual((await e8(db, 'ownerTB', 'tb_este', 1, true)).status, 200);
    assert.strictEqual((await e8(db, 'ownerTB', 'tb_este', 2, false)).status, 200);
    rows = await e1(db, 'ownerTB');
    assert.ok(!rows.tb_este.caps.includes('location.activate'), 'a branch that has opened before never carries the capability');
    assert.deepStrictEqual(rows.tb_este.readiness, { unmet: [] }, 'B7-E1-OWNER-REOPEN the owner keeps readiness on an inactive member row');
    assert.strictEqual((await e8(db, 'ownerTB', 'tb_este', 3, true)).status, 200, 'B7-E1-OWNER-REOPEN and re-opens');
    rows = await e1(db, 'mgrEst');
    assert.ok(!('readiness' in rows.tb_este) && !rows.tb_este.caps.includes('location.activate'), 'after the first opening the manager row has neither');
    ok('B7-E1: a staged branch\'s manager row carries location.activate + readiness (equal to E8\'s answer); a member row never carries the capability; the owner keeps readiness for re-opening');
  }

  FINISHED = true;
  console.log(`\nb7-manager-activate: OK (${n})`);
})().catch((e) => {   // the failing cell's id first (the planted-bug runner reads it)
  const m = /^((?:B7|IP)-[A-Z0-9-]+)/.exec(String((e && e.message) || ''));
  if (m) console.error(`✗ ${m[1]}`);
  console.error(e); process.exit(1);
});
