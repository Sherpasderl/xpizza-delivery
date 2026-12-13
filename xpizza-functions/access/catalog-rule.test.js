'use strict';
// G7a A1 (PLAN-5f-G7a-catalog-foundation r1 §6 / §7; owner 2026-12-12, P2-13 = A) — WHO MAY EDIT AND PUBLISH A MENU: ONE rule for
// every restaurant. The owner publishes; a manager with «Puede editar el menú y los precios» edits and sends to the owner
// («Enviar al dueño»); nobody else holds a catalog capability. No founder exception.
// Brand records are validated by the real model; every grant is written by the REAL roster writer (access/roster.js); the
// capabilities come from the REAL resolver. Dispatchers and kitchen staff are the two nodes no writer in this module owns.
const assert = require('node:assert');
const F1 = require('../brands/brand-model');
const R = require('./roster');
const M = require('./membership');
const { createFakeDb } = require('../merchant/_fake-db');

let n = 0; let T = 1000;
const ok = (m) => { n += 1; console.log(`  ✓ ${n} ${m}`); };
const must = (r, what) => { assert.ok(r && r.ok === true, `setup — ${what}: ${JSON.stringify(r)}`); return r; };
const brand = (id, rec) => { assert.deepStrictEqual(F1.validateBrand(id, rec).errors || [], [], `premise — ${id} is a valid brand record`); return rec; };
const CLI = { kind: 'cli', operator: 'tb-operator' };
const EDIT = ['catalog.read_editor', 'catalog.edit', 'catalog.add_product', 'catalog.reset_draft'];
const cat = (a) => (a.caps || []).filter((c) => c.startsWith('catalog.')).sort();
const OWNER = [...EDIT, 'catalog.publish', 'catalog.fiscal_ack'].sort();
const MANAGER = [...EDIT, 'catalog.request_publish'].sort();

async function world() {
  const db = createFakeDb({
    brands: {
      casa: brand('casa', { name: 'Casa', active: true, locations: { casa: 'member', casa_sur: 'staged' }, activation: { state: 'legacy', since: 1 } }),
      marca: brand('marca', { name: 'Marca', active: true, locations: { mc_centro: 'member', mc_sur: 'member', mc_norte: 'staged', mc_viejo: 'retired' }, activation: { state: 'on', since: 1 } }),
      nueva: brand('nueva', { name: 'Nueva', active: true, locations: { nv_uno: 'staged' }, activation: { state: 'off', since: 1 }, founding_rid: 'nv_uno' }),
      otra: brand('otra', { name: 'Otra', active: true, locations: { ot_uno: 'member' }, activation: { state: 'on', since: 1 } }),
    },
    restaurants: {
      casa: { identity: {}, kitchen_staff: { cocina01: true } }, casa_sur: { identity: { brand_id: 'casa' } },
      mc_centro: { identity: { brand_id: 'marca' }, kitchen_staff: { cocina02: true } }, mc_sur: { identity: { brand_id: 'marca' } }, mc_norte: { identity: { brand_id: 'marca' } }, mc_viejo: { identity: { brand_id: 'marca' } },
      nv_uno: { identity: { brand_id: 'nueva' } }, ot_uno: { identity: { brand_id: 'otra' } },
      suelto: { identity: { brand_id: 'nadie' } },
    },
    dispatchers: { despacho1: true },
    platform_config: { membership_writes_enabled: true },
  });
  const deps = { db, now: () => ++T };
  for (const [b, uid] of [['casa', 'ownerC1'], ['marca', 'ownerM1'], ['nueva', 'ownerN1'], ['otra', 'ownerO1']]) must(await R.mutateRoster(deps, b, CLI, { type: 'bootstrap_owner', uid, profile: { name: 'Dueña', email: `${uid}@tb.example` } }), `owner ${uid}`);
  const grant = async (b, owner, uid, rids, menu) => must(await R.mutateRoster(deps, b, { kind: 'owner', uid: owner }, { type: 'grant_manager', uid, rids, can_edit_menu: menu }), `manager ${uid}`);
  await grant('casa', 'ownerC1', 'mgrCmenu', ['casa'], true); await grant('casa', 'ownerC1', 'mgrCplain', ['casa'], false);
  await grant('marca', 'ownerM1', 'mgrMmenu', ['mc_centro'], true); await grant('marca', 'ownerM1', 'mgrMplain', ['mc_centro'], false);
  await grant('marca', 'ownerM1', 'mgrMstaged', ['mc_norte'], true);   // his only grant sits on a STAGED location
  await grant('otra', 'ownerO1', 'mgrOmenu', ['ot_uno'], true);
  return { db, deps };
}
const at = async (db, uid, rid) => M.resolveAccess({ db }, { uid, token: {} }, rid);

(async () => {
  assert.deepStrictEqual([M.catalogRuleFor({ id: 'casa', legacy: true }), M.catalogRuleFor({ id: 'marca', legacy: false }) === M.catalogRuleFor({ id: 'casa', legacy: true }), Object.isFrozen(M.CATALOG_RULE)],
    [{ edit: ['owner', 'manager'], publish: ['owner'], request: ['manager'] }, true, true]);
  ok('ONE rule object, the SAME for every catalog: owner + permitted manager edit; the owner publishes; the permitted manager requests');

  {   // a FOUNDER (legacy): the same rule as everyone
    const { db } = await world();
    assert.deepStrictEqual([cat(await at(db, 'ownerC1', 'casa')), cat(await at(db, 'mgrCmenu', 'casa')), cat(await at(db, 'mgrCplain', 'casa'))], [OWNER, MANAGER, []]);
    assert.deepStrictEqual([cat(await at(db, 'despacho1', 'casa')), cat(await at(db, 'cocina01', 'casa'))], [[], []], '🔴 a dispatcher and kitchen staff hold NO catalog capability (owner P2-13 A: no founder exception)');
    assert.deepStrictEqual([cat(await at(db, 'ownerC1', 'casa_sur')), cat(await at(db, 'mgrCmenu', 'casa_sur'))], [[], []], 'a legacy founder\'s STAGED sibling: no catalog capability, as today');
    ok('a founder: owner = edit + publish + fiscal ack; a manager with the menu permission = edit + «Enviar al dueño», never publish; plain manager, dispatcher, kitchen staff = none');
  }
  {   // a brand that is ON: one catalog, opened from any member branch
    const { db } = await world();
    assert.deepStrictEqual([cat(await at(db, 'ownerM1', 'mc_centro')), cat(await at(db, 'ownerM1', 'mc_sur')), cat(await at(db, 'ownerM1', 'mc_norte')), cat(await at(db, 'ownerM1', 'mc_viejo'))], [OWNER, OWNER, OWNER, []]);
    ok('non-legacy owner: the brand catalog from a member AND from a staged location; nothing at a retired one');
    const [granted, sibling, staged] = [await at(db, 'mgrMmenu', 'mc_centro'), await at(db, 'mgrMmenu', 'mc_sur'), await at(db, 'mgrMmenu', 'mc_norte')];
    assert.deepStrictEqual([cat(granted), cat(sibling), cat(staged)], [MANAGER, MANAGER, []]);
    assert.deepStrictEqual([granted.caps.includes('availability.set'), sibling.caps.filter((c) => !c.startsWith('catalog.'))], [true, []], '🔴 the catalog capability never widens an operational one: the branch he does not manage gives him the menu only');
    ok('a manager with the menu permission on ONE member branch opens the brand catalog from ANY member branch — and gains nothing operational there');
    assert.deepStrictEqual([cat(await at(db, 'mgrMplain', 'mc_centro')), cat(await at(db, 'mgrMplain', 'mc_sur')), cat(await at(db, 'mgrMstaged', 'mc_centro')), cat(await at(db, 'mgrMstaged', 'mc_norte'))], [[], [], [], []]);
    ok('no permission ⇒ none; a grant that sits only on a STAGED location does not count toward the brand catalog');
    assert.deepStrictEqual([cat(await at(db, 'mgrOmenu', 'mc_centro')), cat(await at(db, 'ownerO1', 'mc_centro')), cat(await at(db, 'mgrMmenu', 'ot_uno')), cat(await at(db, 'despacho1', 'mc_centro')), cat(await at(db, 'cocina02', 'mc_centro'))], [[], [], [], [], []]);
    ok('another brand\'s owner or manager, a dispatcher and kitchen staff: none');
  }
  {   // revocation and the permission are read on every request
    const { db, deps } = await world();
    must(await R.mutateRoster(deps, 'marca', { kind: 'owner', uid: 'ownerM1' }, { type: 'set_manager_perms', uid: 'mgrMmenu', can_edit_menu: false }), 'permission off');
    assert.deepStrictEqual([cat(await at(db, 'mgrMmenu', 'mc_centro')), cat(await at(db, 'mgrMmenu', 'mc_sur'))], [[], []]);
    must(await R.mutateRoster(deps, 'marca', { kind: 'owner', uid: 'ownerM1' }, { type: 'set_manager_perms', uid: 'mgrMmenu', can_edit_menu: true }), 'permission on');
    assert.deepStrictEqual(cat(await at(db, 'mgrMmenu', 'mc_sur')), MANAGER, 'premise — back on');
    must(await R.mutateRoster(deps, 'marca', { kind: 'owner', uid: 'ownerM1' }, { type: 'revoke_manager', uid: 'mgrMmenu' }), 'revoke');
    assert.deepStrictEqual([cat(await at(db, 'mgrMmenu', 'mc_centro')), cat(await at(db, 'mgrMmenu', 'mc_sur'))], [[], []]);
    ok('the permission taken away, then the last qualifying grant revoked: refused on the next request');
  }
  {   // pre-activation authoring
    const { db } = await world();
    const a = await at(db, 'ownerN1', 'nv_uno');
    assert.deepStrictEqual([cat(a), a.caps.includes('location.pause'), a.caps.includes('location.hours')], [OWNER, false, true]);
    ok('a brand that is OFF: its owner authors and publishes the catalog from the staged location; the staged operational set is unchanged');
  }
  {   // an unresolved brand: no catalog capability for anyone
    const { db } = await world();
    assert.deepStrictEqual([cat(await at(db, 'despacho1', 'suelto')), cat(await at(db, 'ownerM1', 'suelto'))], [[], []]);
    ok('a location whose brand does not resolve: none');
  }
  {   // the owner's own lists agree with the resolver
    const { db } = await world();
    const mine = async (uid) => Object.fromEntries((await M.myLocations({ db }, { uid, token: {} })).map((l) => [l.rid, l.caps.filter((c) => c.startsWith('catalog.')).sort()]));
    assert.deepStrictEqual(await mine('ownerM1'), { mc_centro: OWNER, mc_sur: OWNER, mc_norte: OWNER, mc_viejo: [] });
    assert.deepStrictEqual([await mine('ownerN1'), await mine('ownerC1'), await mine('mgrMmenu'), await mine('mgrCmenu')], [{ nv_uno: OWNER }, { casa: OWNER, casa_sur: [] }, { mc_centro: MANAGER }, { casa: MANAGER }]);
    for (const [uid, rids] of [['ownerM1', ['mc_centro', 'mc_sur', 'mc_norte', 'mc_viejo']], ['ownerN1', ['nv_uno']], ['ownerC1', ['casa', 'casa_sur']], ['mgrMmenu', ['mc_centro']]]) {
      const list = await M.myLocations({ db }, { uid, token: {} });
      for (const rid of rids) assert.deepStrictEqual(list.find((l) => l.rid === rid).caps.slice().sort(), (await at(db, uid, rid)).caps.slice().sort(), `🔴 ${uid} at ${rid}: «my locations» lists exactly what the resolver grants`);
    }
    ok('«my locations» lists the same capabilities the resolver grants, location by location');
  }
  {   // a role-only stub (older callers / tests): the same rule
    const can = (role, cap) => M.can({ ok: true, role }, cap);
    assert.deepStrictEqual([can('owner', 'catalog.publish'), can('owner', 'catalog.edit'), can('dispatcher', 'catalog.edit'), can('staff', 'catalog.publish'), can('manager', 'catalog.edit'), can('owner', 'catalog.request_publish')], [true, true, false, false, false, false]);
    ok('a role-only result follows the same table: owner yes; dispatcher, staff and a plain manager no');
  }
  console.log(`\ncatalog-rule: OK (${n})`);
})().catch((e) => { console.error('catalog-rule FAILED:', e); process.exit(1); });
