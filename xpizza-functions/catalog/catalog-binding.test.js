'use strict';
// G7a A1 (PLAN-5f-G7a-catalog-foundation r0 D-2, r1 §6) — the ONE binding of a location to its catalog.
// The brand records below are validated by the real model (brands/brand-model.js) and resolved by the real resolver
// (access/membership.js resolveLocation / resolveAccess) over the shared fake RTDB; nothing here decides a binding by hand.
const assert = require('node:assert');
const F1 = require('../brands/brand-model');
const { createFakeDb } = require('../merchant/_fake-db');
const { resolveAccess, resolveLocation } = require('../access/membership');
const { bindCatalog } = require('./catalog-binding');

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${n} ${m}`); };
const brand = (id, rec) => { assert.deepStrictEqual(F1.validateBrand(id, rec).errors || [], [], `premise — ${id} is a valid brand record`); return rec; };
const world = () => createFakeDb({
  brands: {
    casa: brand('casa', { name: 'Casa', active: true, locations: { casa: 'member', casa_sur: 'staged' }, activation: { state: 'legacy', since: 1 } }),   // a founder + its staged sibling
    marca: brand('marca', { name: 'Marca', active: true, locations: { mc_centro: 'member', mc_norte: 'staged', mc_viejo: 'retired' }, activation: { state: 'on', since: 1 } }),
    nueva: brand('nueva', { name: 'Nueva', active: true, locations: { nv_uno: 'staged' }, activation: { state: 'off', since: 1 }, founding_rid: 'nv_uno' }),
  },
  restaurants: {
    casa: { identity: {} }, casa_sur: { identity: { brand_id: 'casa' } },
    mc_centro: { identity: { brand_id: 'marca' } }, mc_norte: { identity: { brand_id: 'marca' } }, mc_viejo: { identity: { brand_id: 'marca' } },
    nv_uno: { identity: { brand_id: 'nueva' } },
    suelto: { identity: { brand_id: 'nadie' } },   // names a brand that does not exist
    ajeno: { identity: { brand_id: 'marca' } },    // names a brand that does not list it (not reciprocal)
  },
  brand_members: { marca: { owners: { ownerM1: { granted_at: 1, granted_by: 'cli:op' } } }, casa: { owners: { ownerC1: { granted_at: 1, granted_by: 'cli:op' } } } },
});

(async () => {
  const db = world();
  const bound = async (rid) => bindCatalog(await resolveLocation(db, rid), rid);

  assert.deepStrictEqual(await bound('casa'), { id: 'casa', legacy: true });
  ok('a founder (validated legacy record): its catalog is its own rid — the string the request already carried');

  assert.deepStrictEqual(await bound('casa_sur'), { id: 'casa_sur', legacy: true });
  ok('a STAGED SIBLING of a legacy founder keeps its own separate id (it joins the brand catalog only at the legacy cutover)');

  assert.deepStrictEqual([await bound('mc_centro'), await bound('mc_norte'), await bound('mc_viejo')], [{ id: 'marca', legacy: false }, { id: 'marca', legacy: false }, { id: 'marca', legacy: false }]);
  ok('a brand that is ON: every listed location (member, staged, retired) binds to the ONE brand catalog');

  assert.deepStrictEqual(await bound('nv_uno'), { id: 'nueva', legacy: false });
  ok('a brand that is OFF (never activated): its staged location binds to the brand catalog (pre-activation authoring)');

  assert.deepStrictEqual([await bound('suelto'), await bound('ajeno'), await bound('nadie_aqui')], [{ id: 'suelto', legacy: true }, { id: 'ajeno', legacy: true }, { id: 'nadie_aqui', legacy: true }]);
  ok('everything else is today\'s path — a missing brand, a non-reciprocal location, an unknown rid: its own id, no new refusal');

  {   // PURE: no read, no clock — the same answer from the same resolved location, and it never mutates its input
    const loc = Object.freeze(await resolveLocation(db, 'mc_centro'));
    const reads = db.reads === undefined ? null : db.reads;
    assert.deepStrictEqual([bindCatalog(loc, 'mc_centro'), bindCatalog(loc, 'mc_centro')], [{ id: 'marca', legacy: false }, { id: 'marca', legacy: false }]);
    if (reads !== null) assert.strictEqual(db.reads, reads, 'no read');
    assert.throws(() => bindCatalog(loc, ''), /catalog-binding: a rid is required/);
    assert.throws(() => bindCatalog(null, 'mc_centro'), /catalog-binding: a resolved location is required/);
    ok('the binding is a pure function of the resolved location; a caller with no rid or no location is a bug, never a default');
  }

  {   // the ONE trusted result: resolveAccess carries the addressed rid, the brand's activation state and the binding
    const f = await resolveAccess({ db }, { uid: 'ownerC1', token: {} }, 'casa');
    const m = await resolveAccess({ db }, { uid: 'ownerM1', token: {} }, 'mc_centro');
    const s = await resolveAccess({ db }, { uid: 'ownerM1', token: {} }, 'mc_norte');
    const u = await resolveAccess({ db }, { uid: 'ownerM1', token: {} }, 'suelto');
    assert.deepStrictEqual([[f.rid, f.activation, f.catalog], [m.rid, m.activation, m.catalog], [s.rid, s.activation, s.catalog], [u.rid, u.activation, u.catalog]],
      [['casa', 'legacy', { id: 'casa', legacy: true }], ['mc_centro', 'on', { id: 'marca', legacy: false }], ['mc_norte', 'on', { id: 'marca', legacy: false }], ['suelto', null, { id: 'suelto', legacy: true }]]);
    for (const bad of ['', undefined, null]) {
      const x = await resolveAccess({ db }, { uid: 'ownerM1', token: {} }, bad);
      assert.deepStrictEqual([x.ok, x.catalog, x.caps], [true, null, []], `a call with no rid (${JSON.stringify(bad)}) answers as before, with no catalog`);
    }
    ok('resolveAccess returns rid, activation and catalog { id, legacy } beside today\'s fields');
  }
  {   // the id a handler stores at: from the authorization result of the request, checked
    const { catalogOf } = require('./catalog-binding');
    assert.deepStrictEqual([catalogOf({ ok: true, role: 'owner' }, 'casa'), catalogOf({ rid: 'casa', catalog: { id: 'casa', legacy: true } }, 'casa'), catalogOf({ rid: 'mc_sur', catalog: { id: 'marca', legacy: false } }, 'mc_sur')],
      [{ id: 'casa', legacy: true }, { id: 'casa', legacy: true }, { id: 'marca', legacy: false }]);
    for (const [label, auth, rid] of [
      ['a legacy binding that is not the addressed rid', { rid: 'casa', catalog: { id: 'otra', legacy: true } }, 'casa'],
      ['a binding resolved for another location', { rid: 'mc_sur', catalog: { id: 'marca', legacy: false } }, 'mc_centro'],
      ['a null binding', { rid: 'casa', catalog: null }, 'casa'],
      ['a binding with no id', { rid: 'casa', catalog: { legacy: false } }, 'casa'],
      ['a binding with an empty id', { rid: 'casa', catalog: { id: '', legacy: false } }, 'casa'],
      ['a binding with no legacy flag', { rid: 'casa', catalog: { id: 'casa' } }, 'casa'],
      ['no rid', { catalog: { id: 'casa', legacy: true } }, ''],
    ]) assert.throws(() => catalogOf(auth, rid), /catalog-binding/, `🔴 ${label} is refused, never a guessed id`);
    ok('catalogOf: the checked binding of THIS request; a role-only result is the addressed rid; anything malformed or foreign throws');
  }
  {   // the front door hands the binding to every handler
    const { authorizeCatalogEdit } = require('./catalog-edit-auth');
    const db = world();
    const door = (uid, rid) => authorizeCatalogEdit({ db, verifyIdToken: async () => ({ uid }) }, { get: (h) => (h.toLowerCase() === 'authorization' ? 'Bearer t' : undefined) }, rid);
    const pick = (a) => [a.ok, a.rid, a.brandId, a.catalog];
    assert.deepStrictEqual([pick(await door('ownerC1', 'casa')), pick(await door('ownerM1', 'mc_centro')), pick(await door('ownerM1', 'mc_norte'))],
      [[true, 'casa', 'casa', { id: 'casa', legacy: true }], [true, 'mc_centro', 'marca', { id: 'marca', legacy: false }], [true, 'mc_norte', 'marca', { id: 'marca', legacy: false }]]);
    ok('authorizeCatalogEdit passes rid, brandId and catalog through: a member and a staged branch of one brand carry the SAME catalog id');
  }
  {   // PHOTOS (plan r1 §8): the upload's stored identity is the CATALOG id of the authorized request
    const { authorizeCatalogEdit } = require('./catalog-edit-auth');
    const { callerOf } = require('../photos/errors');
    const db = world();
    const door = (uid, rid) => authorizeCatalogEdit({ db, verifyIdToken: async () => ({ uid }) }, { get: (h) => (h.toLowerCase() === 'authorization' ? 'Bearer t' : undefined) }, rid);
    assert.deepStrictEqual([callerOf(await door('ownerC1', 'casa'), 'casa'), callerOf(await door('ownerM1', 'mc_centro'), 'mc_centro'), callerOf(await door('ownerM1', 'mc_norte'), 'mc_norte')],
      [{ uid: 'ownerC1', cid: 'casa' }, { uid: 'ownerM1', cid: 'marca' }, { uid: 'ownerM1', cid: 'marca' }], 'a founder: its own id; two branches of one brand: the ONE brand id');
    assert.deepStrictEqual([callerOf(await door('ownerC1', 'mc_centro'), 'mc_centro'), callerOf(await door('ownerM1', 'bad id'), 'bad id'), callerOf({ ok: false, status: 503 }, 'casa'), callerOf({ ok: false, status: 401 }, 'casa')],
      [{ fail: 'not_authorized' }, { fail: 'bad_request' }, { fail: 'unavailable' }, { fail: 'not_authorized' }], 'the door\'s refusals, on the photo error table as before');
    assert.deepStrictEqual([callerOf({ ok: true, uid: 'u', caps: ['catalog.read_editor'], rid: 'casa', catalog: { id: 'casa', legacy: true } }, 'casa'), callerOf({ ok: true, uid: 'u', caps: ['catalog.edit'], rid: 'casa', catalog: { id: 'otra', legacy: true } }, 'casa'),
      callerOf({ ok: true, uid: 'u', caps: ['catalog.edit'], rid: 'mc_sur', catalog: { id: 'marca', legacy: false } }, 'mc_centro')],
      [{ fail: 'not_authorized' }, { fail: 'unavailable' }, { fail: 'unavailable' }], '🔴 no catalog.edit ⇒ refused; a malformed or foreign binding ⇒ unavailable, never a guessed id');
    ok('photos: the caller\'s storage identity is the catalog id of the authorized request; refusals map as before');
  }
  console.log(`\ncatalog-binding: OK (${n})`);
})().catch((e) => { console.error('catalog-binding FAILED:', e); process.exit(1); });
