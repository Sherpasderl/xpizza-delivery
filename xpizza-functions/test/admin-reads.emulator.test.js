'use strict';
// G6 S1 (PLAN-5f-G6-B13-admin-cores r0 §3) — the «Restaurantes» admin reads on the REAL Admin SDK (RTDB + Firestore emulators):
// what the in-memory handle cannot prove — the key-ordered page query (orderByKey / startAfter / limitToFirst, and the snapshot's
// forEach order) and the reads' answers over nodes the real database stored. The brands are written by the real writers (the legacy
// brand seed; createBrandWithDraft + materializeBranch). The decisions are admin/endpoint.js + admin/brand-reads.js, unchanged.
// Run: npm run test:admin-reads
require('./_emulator-required')('database', 'firestore');   // BEFORE any Admin import — refuses a production target
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';

const { draftTokenOf } = require('./_draft-token');
const assert = require('assert');
require('../lib/admin');
const admin = require('firebase-admin');
const db = admin.database();
const fs = admin.firestore();
const S = require('../branches/branch-store');
const BS = require('../brands/brand-store');
const { adminEndpoint } = require('../admin/endpoint');
const READS = require('../admin/brand-reads');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const NOW = Date.now();
const DAY = { open: true, start: '11:00', end: '22:00' };
const H7 = { sun: DAY, mon: { open: false }, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY };
const FOUNDER = { name: 'Fundadora', location_name: 'Casa', phone: '+50499990009', hours: H7, prep_default_min: 20, hub_lat: 15.5, hub_lng: -88.0, address_line: 'Calle 9',
  zone: { type: 'circle', radius_km: 5 }, delivery_radius_km: 5, whatsapp_instance: '', whatsapp_enabled: false, active: true, active_changed_at: 1, version: 4 };
const verifyIdToken = async (t) => { if (t !== 't_admin' && t !== 't_other') throw new Error('bad'); return { uid: t === 't_admin' ? 'tbEmuAdmin1' : 'tbEmuOther1' }; };
const req = (tok, body) => ({ method: 'POST', get: (h) => (String(h).toLowerCase() === 'authorization' ? `Bearer ${tok}` : null), body });
const deps = () => ({ db, fs, verifyIdToken, now: () => Date.now() });
const list = adminEndpoint(READS.ENDPOINTS.adminListBrands);
const get = adminEndpoint(READS.ENDPOINTS.adminGetBrand);

(async () => {
  // two leaves on a fresh emulator database (no root write): the admin grant and the service bounds materialize needs
  await db.ref().update({ 'platform_admins/tbEmuAdmin1': true, 'platform_config/service_bounds': { min_lat: 13, max_lat: 17, min_lng: -90, max_lng: -83 } });
  assert.strictEqual((await db.ref('brands').once('value')).val(), null, 'EMU-SETUP: a fresh database (no brand yet)');

  // 103 founders through the real seed (ids chosen so plain string order and the database's key order must agree on every boundary)
  const ids = [];
  for (let i = 0; i < 103; i++) ids.push(`tb_f${String(i).padStart(3, '0')}`);
  for (const rid of ids) {
    const identity = { ...FOUNDER, name: `F ${rid}` };
    await db.ref(`restaurants/${rid}/identity`).set(identity);
    const plan = BS.planSeedLegacy({ rid, identity, existing: null, nowMs: NOW });
    assert.ok(plan.ok && (await BS.applySeedLegacy(db, plan)).ok, `seed ${rid}`);
  }
  await require('./_seed-id-claims').seedIdClaims(db, fs);   // G7a A0 composed in: the owner's REAL id-claim seed (RTDB + the Firestore restaurants ids), before the first create
  // one NEW brand: a draft, then materialized
  const c = await S.createBrandWithDraft(db, { brandId: 'tb_zeta', brandName: 'Zeta', input: { brand_id: 'tb_zeta', location_name: 'Centro', phone: '+50499990000', hours: H7, prep_default_min: 20 }, opId: 'op_zeta', callerUid: 'tbEmuAdmin1', now: NOW });
  assert.ok(c.ok, `create: ${JSON.stringify(c)}`);

  assert.deepStrictEqual(await list(deps(), req('t_other', {})), { status: 403, body: { error: 'not_authorized' } }, 'EMU-GATE');
  ok('a signed-in non-admin is refused by the gate on the real SDK');

  {
    const seen = []; const sizes = []; let after;
    for (let guard = 0; guard < 10; guard++) {
      const r = await list(deps(), req('t_admin', after === undefined ? {} : { after }));
      assert.strictEqual(r.status, 200, `EMU-PAGE: ${JSON.stringify(r.body).slice(0, 200)}`);
      sizes.push(r.body.brands.length); seen.push(...r.body.brands.map((b) => b.brand_id));
      if (r.body.next === null) break;
      assert.strictEqual(r.body.next, seen[seen.length - 1], 'EMU-PAGE: next = the last key of the page');
      after = r.body.next;
    }
    assert.deepStrictEqual(sizes, [50, 50, 4], 'EMU-PAGE: 104 brands ⇒ pages of 50, 50, 4');
    assert.deepStrictEqual(seen, [...ids, 'tb_zeta'], 'EMU-PAGE: every brand exactly once, in key order');
    const first = (await list(deps(), req('t_admin', {}))).body.brands[0];
    assert.deepStrictEqual(first, { brand_id: 'tb_f000', name: 'F tb_f000', chip: 'active', activation_state: 'legacy', ever_activated: false, generation: 0, branches: { total: 1, staged: 0, member: 1 }, owners: 0 }, 'EMU-PAGE: a founder row');
  }
  ok('adminListBrands pages 104 brands by key on the real SDK: 50 / 50 / 4, each once, next = the last key');

  {
    let r = await list(deps(), req('t_admin', { after: 'tb_f102' }));
    assert.deepStrictEqual(r.body, { brands: [{ brand_id: 'tb_zeta', name: 'Zeta', chip: 'draft', activation_state: 'off', ever_activated: false, generation: 1, branches: { total: 1, staged: 1, member: 0 }, owners: 0 }], next: null }, 'EMU-NEW: a draft-only brand');
    r = await get(deps(), req('t_admin', { brand_id: 'tb_zeta' }));
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual(r.body.branches.map((b) => [b.rid, b.lifecycle, b.name, typeof b.draft_token, b.config]), [[c.rid, 'draft', 'Centro', 'string', { whatsapp_copy: null, ready_time: null, source_rev: null, published_at: null, published_rev: null, saved_at: null, saved_by: null, drift: 'unconfigured' }]], 'EMU-NEW: the draft row');
    const m = await S.materializeBranch(db, { rid: c.rid, token: await draftTokenOf(db, c.rid), location: { hub: { lat: 15.51, lng: -88.03 }, address_line: 'Blvd 1' }, now: Date.now() });
    assert.ok(m.ok, `materialize: ${JSON.stringify(m)}`);
    r = await get(deps(), req('t_admin', { brand_id: 'tb_zeta' }));
    assert.deepStrictEqual([r.body.brand.chip, r.body.branches.map((b) => [b.lifecycle, b.identity_version, b.location.hub]), r.body.team], ['pending', [['staged', (await db.ref(`restaurants/${c.rid}/identity/version`).once('value')).val(), { lat: 15.51, lng: -88.03 }]], { owners: 0, managers: 0, people: 0 }], 'EMU-NEW: materialized ⇒ pending, a staged row');
    assert.deepStrictEqual(await get(deps(), req('t_admin', { brand_id: 'tb_nadie' })), { status: 404, body: { error: 'not_found' } }, 'EMU-NEW: 404');
  }
  ok('a new brand on the real SDK: draft ⇒ «draft» with its token; materialized ⇒ «pending» with a staged row; an unknown brand ⇒ 404');

  console.log(`\nadmin-reads(emulator): OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
