/**
 * B7 §0 (PLAN-5f-B7-identity-ownership-r0 §0; rule 2) — NO client writes restaurants/{rid}/identity. Behavioural suite against the
 * RTDB emulator, in ALL THREE rules variants (base, N-human, N-full):
 *   D  a DISPATCHER (the only client the old rule admitted) can no longer change, add, replace, create or delete any identity
 *      field — on a legacy identity with no brand_id, on a legacy-brand identity, and on a fresh rid. Every denial leaves the node
 *      byte-identical. Every other client role is denied too.
 *   R  the readers are unaffected: a dispatcher still reads identity/name and the whole node; a customer and a handheld do not.
 *   W  the server writers still succeed (the real branch-store version bump over a real RTDB transaction).
 *   npm run test:b7-identity-rules
 */
require('./_emulator-required')('database');

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const S = require('../branches/branch-store');

const REF = path.join(__dirname, '..', '..', 'xpizza-reference');
const VARIANTS = [
  ['base', path.join(REF, 'database.rules.json')],
  ['N-human', path.join(REF, 'f2-narrow', 'N-human.rules.json')],
  ['N-full', path.join(REF, 'f2-narrow', 'N-full.rules.json')],
];
const DISP = 'disp-uid'; const KIT = 'kit-uid'; const DRV = 'drv-uid';
const DAY = { open: true, start: '11:00', end: '22:00' };
const H7 = { sun: DAY, mon: { open: false }, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY };
// the founders' shape today: no brand_id (the old rule let a dispatcher change AND delete it)
const LEGACY = { name: 'Loc', hub_lat: 15.5, hub_lng: -88.0, phone: '+50431234567', whatsapp_instance: 'i', whatsapp_enabled: false, delivery_radius_km: 5, hours: H7, active: true, version: 1 };
// an enriched legacy branch: brand_id set, its brand in the `legacy` state (the old rule's second admitted case)
const ENRICHED = { ...LEGACY, brand_id: 'leg_b', location_name: 'Centro', zone: { type: 'circle', radius_km: 5 }, prep_default_min: 20, version: 4 };
// one valid new value per field of the ownership table (each sent with a correct version + 1, so only `.write` decides)
const FIELD_WRITES = {
  name: 'Otro', display_name: 'Otro', display_mark: 'O', location_name: 'Norte', phone: '+50439999999', hours: { ...H7, mon: DAY }, prep_default_min: 30,
  hub_lat: 15.6, hub_lng: -88.1, address_line: 'Blvd 1', address_reference: 'frente al parque', zone: { type: 'circle', radius_km: 9 }, delivery_radius_km: 9,
  active: false, active_changed_at: 5, whatsapp_enabled: true, whatsapp_instance: 'otra', brand_color: '#112233',
};

let n = 0;
const ok = async (l, p) => { await assertSucceeds(p); console.log(`  ✓ ${++n} ${l}`); };
const no = async (l, p) => { await assertFails(p); console.log(`  ✓ ${++n} ${l}`); };
const pass = (l) => console.log(`  ✓ ${++n} ${l}`);

(async () => {
  for (const [tag, file] of VARIANTS) {
    const env = await initializeTestEnvironment({ projectId: `demo-xpizza-b7-identity-${tag.toLowerCase()}`, database: { rules: fs.readFileSync(file, 'utf8') } });
    const admin = (fn) => env.withSecurityRulesDisabled((ctx) => fn(ctx.database()));
    const raw = async (p) => { let v; await admin(async (db) => { v = (await db.ref(p).once('value')).val(); }); return v; };
    await admin(async (db) => {
      await db.ref(`dispatchers/${DISP}`).set(true);
      await db.ref(`kitchen/${KIT}`).set(true);
      await db.ref(`drivers/${DRV}`).set({ name: 'Drv', status: 'available' });
      await db.ref('brands/leg_b').set({ name: 'Leg', active: true, locations: { leg_b: 'member' }, activation: { state: 'legacy', since: 1 } });
      await db.ref('restaurants/leg_x/identity').set(LEGACY);
      await db.ref('restaurants/leg_b/identity').set(ENRICHED);
    });
    const disp = env.authenticatedContext(DISP).database();
    const others = [['kitchen', env.authenticatedContext(KIT).database()], ['driver', env.authenticatedContext(DRV).database()],
      ['handheld', env.authenticatedContext('hh', { handheld: true, rid: 'leg_x' }).database()], ['customer', env.authenticatedContext('cu', { customer: true }).database()],
      ['anon', env.unauthenticatedContext().database()]];

    // ── D: the dispatcher path is closed, per field, on both legacy shapes ──
    for (const [rid, seed] of [['leg_x', LEGACY], ['leg_b', ENRICHED]]) {
      const node = `restaurants/${rid}/identity`;
      for (const [field, value] of Object.entries(FIELD_WRITES)) {
        await no(`[${tag}] D: a dispatcher cannot change ${rid} identity.${field}`, disp.ref(node).update({ [field]: value, version: seed.version + 1 }));
      }
      await no(`[${tag}] D: a dispatcher cannot add an unknown key to ${rid}`, disp.ref(node).update({ anything: 'x', version: seed.version + 1 }));
      await no(`[${tag}] D: a dispatcher cannot write one leaf of ${rid}`, disp.ref(`${node}/name`).set('Otro'));
      await no(`[${tag}] D: a dispatcher cannot replace ${rid}'s identity`, disp.ref(node).set({ ...seed, name: 'Otro', version: seed.version + 1 }));
      await no(`[${tag}] D: a dispatcher cannot delete ${rid}'s identity`, disp.ref(node).remove());
      await no(`[${tag}] D: a dispatcher cannot delete one leaf of ${rid}`, disp.ref(`${node}/whatsapp_instance`).remove());
      assert.deepStrictEqual(await raw(node), seed, `[${tag}] ${rid} identity byte-identical after every denial`);
    }
    await no(`[${tag}] D: a dispatcher cannot create an identity at a fresh rid`, disp.ref('restaurants/new_x/identity').set(LEGACY));
    assert.strictEqual(await raw('restaurants/new_x'), null);
    for (const [who, db] of others) {
      await no(`[${tag}] D: ${who} cannot change the identity`, db.ref('restaurants/leg_x/identity').update({ name: 'Otro', version: 2 }));
      await no(`[${tag}] D: ${who} cannot delete the identity`, db.ref('restaurants/leg_x/identity').remove());
    }
    assert.deepStrictEqual(await raw('restaurants/leg_x/identity'), LEGACY);
    pass(`[${tag}] D: both identities intact after the whole matrix`);

    // ── R: the readers are unaffected ──
    await ok(`[${tag}] R: a dispatcher reads identity/name (the dispatch client's read)`, disp.ref('restaurants/leg_x/identity/name').get());
    await ok(`[${tag}] R: a dispatcher reads the identity node`, disp.ref('restaurants/leg_x/identity').get());
    await no(`[${tag}] R: a customer does not read the identity`, others[3][1].ref('restaurants/leg_x/identity').get());
    await no(`[${tag}] R: a handheld does not read the identity`, others[2][1].ref('restaurants/leg_x/identity').get());

    // ── W: a server writer over a real RTDB transaction ──
    let bump;
    await admin(async (db) => { bump = await S.bumpIdentityVersion(db, { rid: 'leg_b', expectedVersion: 4 }); });
    assert.deepStrictEqual(bump, { ok: true, version: 5 }, `[${tag}] W: the server writer commits`);
    assert.strictEqual(await raw('restaurants/leg_b/identity/version'), 5);
    pass(`[${tag}] W: the branch-store version bump still commits (server path)`);

    await env.cleanup();
  }
  console.log(`\nb7-identity-server-only-rules: OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error('b7-identity-server-only-rules FAILED:', e); process.exit(1); });
