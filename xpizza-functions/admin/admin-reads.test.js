'use strict';
// G6 S1 (PLAN-5f-G6-B13-admin-cores r0 §1, §3 + advisor D3 / D5 / D6 2026-12-02) — the Sherpa-admin endpoint WRAPPER, the two
// «Restaurantes» READS and the merchant's getSherpaSettings, over the faithful in-memory RTDB + Firestore fakes.
// Every world is built by the REAL writers: createBrandWithDraft / materializeBranch / activateBrand / setBranchActive
// (branches/branch-store), the legacy brand seed (brands/brand-store), the roster writer (access/roster), the platform-config source
// writer + generator. Facts no writer of this repo's server owns here (a paired tablet, a published menu, a live order, a founder's
// identity) are seeded as the documents they are. The key-ordered page query runs against the real SDK in
// test/admin-reads.emulator.test.js; here a shim gives the in-memory handle the same three query calls.
// Run: node admin/admin-reads.test.js
const { draftTokenOf } = require('../test/_draft-token');
const assert = require('assert');
const { readyReaders } = require('../test/_ready-readers');   // G6 S5a: setup activations of cells that are not about readiness
const { fakeRtdb } = require('../test/_fake-rtdb-sdk');
const { makeDb: makeFs } = require('../catalog/firestore-fake');
const S = require('../branches/branch-store');
const BS = require('../brands/brand-store');
const R = require('../access/roster');
const SRC = require('../platform-config/source');
const G = require('../platform-config/generate');
const { portalReaders } = require('../branches/readiness-readers');
const { adminEndpoint } = require('./endpoint');
const READS = require('./brand-reads');
const { getSherpaSettingsCore } = require('../portal/sherpa-settings-core');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label.split(':')[0]); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label.split(':')[0]}: ${e.message}`); } }

const NOW = 1_800_000_000_000;
const DAY = { open: true, start: '11:00', end: '22:00' };
const H7 = { sun: DAY, mon: { open: false }, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY };
const BOUNDS = { min_lat: 13, max_lat: 17, min_lng: -90, max_lng: -83 };
const LOC = { hub: { lat: 15.51, lng: -88.03 }, address_line: 'Blvd 1' };
const CLI = { kind: 'cli', operator: 'tb-operator' };
const TOKENS = { t_admin: { uid: 'tbadmin' }, t_staff: { uid: 'tbstaff' }, t_cust: { uid: 'tbc', customer: true }, t_hh: { uid: 'tbh', handheld: true },
  t_ownA: { uid: 'ownerAA' }, t_ownB: { uid: 'ownerBB' }, t_mgr: { uid: 'mgr001' }, t_kit: { uid: 'kit001' }, t_disp: { uid: 'disp01' } };
const verifyIdToken = async (t) => { if (!TOKENS[t]) throw new Error('bad'); return TOKENS[t]; };
const req = (tok, body, method = 'POST') => ({ method, get: (h) => (String(h).toLowerCase() === 'authorization' && tok ? `Bearer ${tok}` : null), body });

// the three key-ordered query calls the list makes, on the in-memory handle (RTDB key order for non-integer keys = UTF-16 code units)
function withKeyQuery(db) {
  const ref = db.ref; db.pages = []; db.reads = []; db.onRead = null;   // reads: every once() by path; onRead: an interleaving seam
  db.ref = (p) => {
    const r = ref(p);
    const once = r.once.bind(r);
    r.once = async (...a) => { db.reads.push(String(p)); if (db.onRead) await db.onRead(String(p)); return once(...a); };
    r.orderByKey = () => {
      const q = { after: null, n: Infinity };
      const api = { startAfter(k) { q.after = k; return api; }, limitToFirst(m) { q.n = m; return api; },
        async once() {
          const all = (await r.once('value')).val() || {};
          const keys = Object.keys(all).sort().filter((k) => q.after === null || k > q.after).slice(0, q.n);
          db.pages.push({ path: String(p), after: q.after, rows: keys.length });
          return { forEach(fn) { for (const key of keys) fn({ key, val: () => JSON.parse(JSON.stringify(all[key])) }); } };
        } };
      return api;
    };
    return r;
  };
  return db;
}
const mk = (init = {}) => withKeyQuery(fakeRtdb({ platform_admins: { tbadmin: true }, platform_config: { service_bounds: BOUNDS }, ...init }, { strict: true }));
const draftIn = (brandId, name) => ({ brand_id: brandId, location_name: name, phone: '+50499990000', hours: H7, prep_default_min: 20 });
const must = (r, what) => { assert.ok(r && r.ok === true, `setup — ${what}: ${JSON.stringify(r)}`); return r; };

// the real writers, in the order an onboarding runs them
let T = NOW;
// G7a A0 composed in: the world runs the owner's REAL id-claim seed (test/_seed-id-claims) before its first create
const ensureSeeded = async (db) => { if ((await db.ref('id_claims_meta/seeded').once('value')).val() == null) await require('../test/_seed-id-claims').seedIdClaims(db); };
async function newBrand(db, brandId, name, branch = 'Centro') { await ensureSeeded(db); return must(await S.createBrandWithDraft(db, { brandId, brandName: name, input: draftIn(brandId, branch), opId: `op_${brandId}`, callerUid: 'tbadmin', now: ++T, clock: () => T }), `create ${brandId}`).rid; }
async function materialize(db, rid) { must(await S.materializeBranch(db, { rid, token: await draftTokenOf(db, rid), location: LOC, now: ++T, clock: () => T }), `materialize ${rid}`); }
async function owner(db, brandId, uid, name = 'Dueña Uno') { must(await R.mutateRoster({ db, now: () => ++T }, brandId, CLI, { type: 'bootstrap_owner', uid, profile: { name, email: `${uid}@tb.example` } }), `owner ${uid}`); }
async function manager(db, brandId, ownerUid, uid, rids) { must(await R.mutateRoster({ db, now: () => ++T }, brandId, { kind: 'owner', uid: ownerUid }, { type: 'grant_manager', uid, rids }), `manager ${uid}`); }
async function activate(db, brandId, rid) {
  await db.ref(`restaurants/${rid}/handhelds/h1`).set({ kind: 'handheld', last_seen: T });   // a paired, online tablet
  await db.ref(`menus/${brandId}`).set({ published: true });                                  // a published menu
  await require('../test/_pricing-live').live(db);   // B5: after the pricing migration — the activation flag is set (the real writer)
  must(await S.activateBrand(db, { brandId, open: [rid], now: ++T, clock: () => T, readers: readyReaders(portalReaders(db, brandId)) }), `activate ${brandId}`);
}
const FOUNDER = { name: 'Fundadora', location_name: 'Casa', phone: '+50499990009', hours: H7, prep_default_min: 20, hub_lat: 15.5, hub_lng: -88.0, address_line: 'Calle 9',
  zone: { type: 'circle', radius_km: 5 }, delivery_radius_km: 5, whatsapp_instance: '', whatsapp_enabled: false, active: true, active_changed_at: 1, version: 4 };
async function founder(db, rid, identity = FOUNDER) {
  await db.ref(`restaurants/${rid}/identity`).set(identity);
  const plan = BS.planSeedLegacy({ rid, identity, existing: null, nowMs: ++T });
  must(plan, `seed plan ${rid}`); must(await BS.applySeedLegacy(db, plan), `seed ${rid}`);
}
const CFG = (over = {}) => ({ whatsapp_copy: { items_emoji: '🍕', ready_line: 'Tu pedido está listo', ack_emoji: '👍' }, rewards: null, ready_time: { cold_start_min: 20, has_items_schema: true }, ...over });
const PUNCH = { earn: { kind: 'punch' }, welcome: 2, goal: 8, redemption: { kind: 'punch', cost: 8, reward: 'pizza individual gratis' } };
const POINTS = { earn: { kind: 'points', points_per: 3, per_cents: 1000 }, welcome: 0, goal: 300, redemption: { kind: 'points', reward: 'descuento', rate: { points: 10, per_lempiras: 3 }, exclude: ['bebida_*'] } };
async function configure(db, fs, rid, fields, { generate = true, expectedVersion = null } = {}) {
  await SRC.writePlatformSource(fs, rid, fields, { expectedVersion, by: 'tb-operator', now: ++T });
  if (generate) assert.strictEqual((await G.generatePlatformConfig({ fs, db, now: ++T }, rid)).outcome, 'written', `setup — generate ${rid}`);
}

const list = adminEndpoint(READS.ENDPOINTS.adminListBrands);
const get = adminEndpoint(READS.ENDPOINTS.adminGetBrand);
const deps = (db, fs = makeFs()) => ({ db, fs, verifyIdToken, now: () => NOW });
const keysDeep = (v, at = '') => (v !== null && typeof v === 'object' ? Object.keys(v).flatMap((k) => { const p = Array.isArray(v) ? `${at}[]` : (at ? `${at}.${k}` : k); return [p, ...keysDeep(v[k], p)]; }) : []);
const uniq = (a) => [...new Set(a)].sort();
const quiet = async (fn) => { const lines = []; const o = console.error; console.error = (...a) => lines.push(a.map(String).join(' ')); try { return [await fn(), lines]; } finally { console.error = o; } };

(async () => {
  // ═══ 1. the wrapper ═══
  await cell('ADM-WRITER-REFUSED: a writer cannot be registered without its audit spec (the audited path: admin/admin-writes.test.js); a spec with no kind, name, parse or core is refused', async (L) => {
    const base = { name: 'adminSetThing', parse: () => ({ ok: true, args: {} }), core: async () => ({ status: 200, body: {} }) };
    assert.throws(() => adminEndpoint({ ...base, kind: 'write' }), /is a writer/, `🔴 ${L}: no audit spec`);
    assert.throws(() => adminEndpoint({ ...base, kind: 'write', audit: { op: 'x', target: () => ({}), summary: () => ({}) } }), /is a writer/, `🔴 ${L}: an incomplete audit spec (no proof store, no target path) does not admit it`);
    assert.throws(() => adminEndpoint({ ...base }), /must declare kind/, `🔴 ${L}: no kind`);
    assert.throws(() => adminEndpoint({ ...base, kind: 'read', name: '' }), /a name is required/, `🔴 ${L}: no name`);
    assert.throws(() => adminEndpoint({ ...base, kind: 'read', core: null }), /needs parse and core/, `🔴 ${L}: no core`);
    assert.throws(() => adminEndpoint({ ...base, kind: 'read', parse: null }), /needs parse and core/, `🔴 ${L}: no parse`);
    assert.strictEqual(typeof adminEndpoint({ ...base, kind: 'read' }), 'function', `🔴 ${L}: a read registers`);
    assert.deepStrictEqual(Object.values(READS.ENDPOINTS).map((e) => e.kind), ['read', 'read'], `🔴 ${L}: the two «Restaurantes» reads are reads`);
  });
  await cell('ADM-ORDER: method, then the gate, then the body, then the core — each answers before the next step reads anything', async (L) => {
    for (const ep of [list, get]) {
      const db = mk(); await newBrand(db, 'tb_alfa', 'Alfa');
      const seen = []; const ref = db.ref; db.ref = (p) => { seen.push(String(p)); return ref(p); };
      for (const m of ['GET', 'PUT', 'DELETE', 'OPTIONS', '']) assert.deepStrictEqual(await ep(deps(db), req(null, {}, m)), { status: 405, body: { error: 'method_not_allowed' } }, `🔴 ${L}: ${m} ⇒ 405 before the gate`);
      assert.deepStrictEqual(await ep(deps(db), null), { status: 405, body: { error: 'method_not_allowed' } }, `🔴 ${L}: no request`);
      assert.deepStrictEqual(seen, [], `🔴 ${L}: a wrong method reads nothing`);
      for (const [tok, status, error] of [[null, 401, 'missing_bearer_token'], ['t_forged', 401, 'invalid_credentials'], ['t_cust', 403, 'not_authorized'], ['t_hh', 403, 'not_authorized']]) {
        assert.deepStrictEqual(await ep(deps(db), req(tok, { brand_id: 'tb_alfa' })), { status, body: { error } }, `🔴 ${L}: ${tok} ⇒ ${status}`);
      }
      assert.deepStrictEqual(seen, [], `🔴 ${L}: a refused credential reads nothing`);
      for (const tok of ['t_staff', 't_ownA']) assert.deepStrictEqual(await ep(deps(db), req(tok, { brand_id: 'tb_alfa' })), { status: 403, body: { error: 'not_authorized' } }, `🔴 ${L}: ${tok} (a merchant / a signed-in non-admin) ⇒ 403`);
      assert.deepStrictEqual(seen, ['platform_admins/tbstaff', 'platform_admins/ownerAA'], `🔴 ${L}: a non-admin costs their own admin flag and nothing else`);
      seen.length = 0;
      for (const body of [[], 'x', 7, { brand_id: 'tb_alfa', extra: 1 }, { after: 'tb_alfa', brand_id: 'tb_alfa' }, { brand_id: '../x' }, { after: 7 }]) {
        const r = await ep(deps(db), req('t_admin', body));
        assert.deepStrictEqual([r.status, r.body.error], [400, 'bad_request'], `🔴 ${L}: body ${JSON.stringify(body)} ⇒ 400`);
      }
      assert.deepStrictEqual(uniq(seen), ['platform_admins/tbadmin'], `🔴 ${L}: a bad body reads only the gate's flag — never a brand`);
    }
  });
  await cell('ADM-OUTAGE: a core that throws (a failed read) ⇒ 503 unavailable; the log line carries the endpoint and a code, never data', async (L) => {
    const db = mk(); await newBrand(db, 'tb_alfa', 'Marca Secreta');
    const down = { once: async () => { const e = new Error('Marca Secreta tb_alfa down'); e.code = 'unavailable'; throw e; } };   // the read itself fails, however it is asked
    const ref = db.ref; db.ref = (p) => (String(p).startsWith('branch_op_ids') ? { ...down, orderByKey: () => ({ limitToFirst: () => down }) } : ref(p));
    for (const [ep, body, name] of [[list, {}, 'adminListBrands'], [get, { brand_id: 'tb_alfa' }, 'adminGetBrand']]) {
      const [r, lines] = await quiet(() => ep(deps(db), req('t_admin', body)));
      assert.deepStrictEqual(r, { status: 503, body: { error: 'unavailable', retryable: true } }, `🔴 ${L}: ${name}`);
      assert.deepStrictEqual(lines, [`${name}: failed unavailable`], `🔴 ${L}: ${name} logs a code only`);
    }
  });

  // ═══ 2. the chip ═══
  await cell('ADM-CHIP: active = on | legacy; off = off + ever activated; pending = off, never activated, ≥ 1 materialized branch (owner acceptance is not an input); draft otherwise', async (L) => {
    const rec = (state, ever) => ({ activation: { state }, ...(ever ? { ever_activated: true } : {}) });
    const got = [['on', false, 0], ['on', true, 3], ['legacy', false, 1], ['off', true, 0], ['off', true, 2], ['off', false, 1], ['off', false, 5], ['off', false, 0]].map(([s, e, m]) => READS.chipOf(rec(s, e), m));
    assert.deepStrictEqual(got, ['active', 'active', 'active', 'off', 'off', 'pending', 'pending', 'draft'], `🔴 ${L}`);
  });

  // ═══ 3. adminListBrands ═══
  const ROW_KEYS = ['activation_state', 'branches', 'branches.member', 'branches.staged', 'branches.total', 'brand_id', 'chip', 'ever_activated', 'generation', 'name', 'owners'];
  await cell('ADM-LIST: one row per brand from the real writers — draft-only, materialized (pending, with and without an owner), activated, a founder — counts, chip and the owner COUNT; exactly the row keys', async (L) => {
    const db = mk();
    await newBrand(db, 'tb_alfa', 'Alfa');                                                   // a draft only
    const beta = await newBrand(db, 'tb_beta', 'Beta'); await materialize(db, beta);        // materialized, no owner yet
    const gama = await newBrand(db, 'tb_gama', 'Gama'); await materialize(db, gama); await owner(db, 'tb_gama', 'ownerAA');   // materialized + an owner
    const delta = await newBrand(db, 'tb_delta', 'Delta'); await materialize(db, delta); await owner(db, 'tb_delta', 'ownerBB'); await activate(db, 'tb_delta', delta);
    await founder(db, 'tb_fund');
    const r = await list(deps(db), req('t_admin', {}));
    assert.strictEqual(r.status, 200, `🔴 ${L}: ${JSON.stringify(r.body)}`);
    assert.strictEqual(r.body.next, null, `🔴 ${L}: one page`);
    const by = Object.fromEntries(r.body.brands.map((b) => [b.brand_id, b]));
    assert.deepStrictEqual(r.body.brands.map((b) => b.brand_id), ['tb_alfa', 'tb_beta', 'tb_delta', 'tb_fund', 'tb_gama'], `🔴 ${L}: key order`);
    const view = (b) => [b.name, b.chip, b.activation_state, b.ever_activated, b.branches, b.owners];
    assert.deepStrictEqual(view(by.tb_alfa), ['Alfa', 'draft', 'off', false, { total: 1, staged: 1, member: 0 }, 0], `🔴 ${L}: a draft-only brand is «draft» although its record lists the branch as staged`);
    assert.deepStrictEqual(view(by.tb_beta), ['Beta', 'pending', 'off', false, { total: 1, staged: 1, member: 0 }, 0], `🔴 ${L}: materialized with NO owner yet is «pending» (frames 8–9)`);
    assert.deepStrictEqual(view(by.tb_gama), ['Gama', 'pending', 'off', false, { total: 1, staged: 1, member: 0 }, 1], `🔴 ${L}: materialized + owner`);
    assert.deepStrictEqual(view(by.tb_delta), ['Delta', 'active', 'on', true, { total: 1, staged: 0, member: 1 }, 1], `🔴 ${L}: activated (G6 S5a: the activation itself writes ever_activated)`);
    assert.deepStrictEqual(view(by.tb_fund), ['Fundadora', 'active', 'legacy', false, { total: 1, staged: 0, member: 1 }, 0], `🔴 ${L}: a founder shows active and counts as ONE branch (it has no op-id mapping)`);
    for (const b of r.body.brands) { assert.deepStrictEqual(uniq(keysDeep(b)), ROW_KEYS, `🔴 ${L}: ${b.brand_id} row keys`); assert.ok(Number.isInteger(b.generation) && b.generation >= 0, `🔴 ${L}: generation`); }
    assert.strictEqual(by.tb_delta.generation, db.get('brands/tb_delta/projection_gen'), `🔴 ${L}: generation is the brand's projection_gen`);
    const flat = JSON.stringify(r.body);
    for (const leak of ['Dueña Uno', 'ownerAA', 'ownerBB', '@tb.example', '+504']) assert.ok(!flat.includes(leak), `🔴 ${L}: the list carries no person or contact («${leak}»)`);
  });
  await cell('ADM-LIST-INVALID: a brand record the validator refuses is listed as { brand_id, invalid: true } and nothing of it is interpreted', async (L) => {
    const db = mk(); await newBrand(db, 'tb_alfa', 'Alfa');
    await db.ref('brands/tb_rota').set({ name: 'Rota', active: true, locations: { tb_rota: 'member' }, activation: { state: 'on', since: 1 }, surprise: 1 });
    const r = await list(deps(db), req('t_admin', {}));
    assert.deepStrictEqual(r.body.brands.find((b) => b.brand_id === 'tb_rota'), { brand_id: 'tb_rota', invalid: true }, `🔴 ${L}`);
    assert.strictEqual(r.body.brands.find((b) => b.brand_id === 'tb_alfa').chip, 'draft', `🔴 ${L}: its neighbours are unaffected`);
  });
  await cell('ADM-LIST-PAGE: ≤ 50 brands a page, by key; `next` is the last key of a full page that has more, null on the last; every brand appears exactly once', async (L) => {
    const db = mk(); const ids = [];
    for (let i = 0; i < 103; i++) { const rid = `tb_f${String(i).padStart(3, '0')}`; ids.push(rid); await founder(db, rid, { ...FOUNDER, name: `F ${i}` }); }
    const seen = []; let after; let pages = 0; const sizes = [];
    for (;;) {
      const r = await list(deps(db), req('t_admin', after === undefined ? {} : { after }));
      assert.strictEqual(r.status, 200, `🔴 ${L}`); pages++; sizes.push(r.body.brands.length); seen.push(...r.body.brands.map((b) => b.brand_id));
      if (r.body.next === null) break;
      assert.strictEqual(r.body.next, r.body.brands[r.body.brands.length - 1].brand_id, `🔴 ${L}: next = the page's last key`);
      after = r.body.next; assert.ok(pages < 10, `🔴 ${L}: paging terminates`);
    }
    assert.deepStrictEqual([sizes, seen], [[50, 50, 3], ids], `🔴 ${L}`);
    assert.deepStrictEqual(db.pages.filter((p) => p.path === 'brands').map((p) => p.rows), [51, 51, 3], `🔴 ${L}: each page asks the database for 51 rows at most — never the whole node`);
    const exact = mk(); for (let i = 0; i < 50; i++) await founder(exact, `tb_f${String(i).padStart(3, '0')}`);
    assert.strictEqual((await list(deps(exact), req('t_admin', {}))).body.next, null, `🔴 ${L}: exactly 50 ⇒ no next page`);
    assert.deepStrictEqual((await list(deps(mk()), req('t_admin', {}))).body, { brands: [], next: null }, `🔴 ${L}: no brands`);
  });

  const draftOf = async (db, brandId, name, opId) => must(await S.createDraft(db, { input: draftIn(brandId, name), opId, callerUid: 'tbadmin', now: ++T, clock: () => T }), `draft ${name}`).rid;
  const rowOf = async (db, brandId) => (await list(deps(db), req('t_admin', {}))).body.brands.find((b) => b.brand_id === brandId);
  await cell('ADM-LIST-TOTAL: the «N sucursales» total counts every non-retired branch, drafts included — a 2nd draft from the real create_draft counts, a deleted draft does not, a materialized branch is counted once', async (L) => {
    const db = mk();
    const centro = await newBrand(db, 'tb_gama', 'Gama', 'Centro');
    assert.deepStrictEqual((await rowOf(db, 'tb_gama')).branches, { total: 1, staged: 1, member: 0 }, `🔴 ${L}: a new brand's only branch, still a draft`);
    await materialize(db, centro); await owner(db, 'tb_gama', 'ownerAA'); await activate(db, 'tb_gama', centro);
    const norte = await draftOf(db, 'tb_gama', 'Norte', 'op_norte');
    assert.deepStrictEqual((await rowOf(db, 'tb_gama')).branches, { total: 2, staged: 0, member: 1 }, `🔴 ${L}: the open branch + a draft the record does not list (frame 1: «2 sucursales»)`);
    const sur = await draftOf(db, 'tb_gama', 'Sur', 'op_sur');
    assert.strictEqual((await rowOf(db, 'tb_gama')).branches.total, 3, `🔴 ${L}: a third`);
    must(await S.deleteBranchDraft(db, { rid: sur, brandId: 'tb_gama', now: ++T, clock: () => T }), 'delete sur');
    assert.strictEqual((await rowOf(db, 'tb_gama')).branches.total, 2, `🔴 ${L}: a deleted draft is not counted`);
    await materialize(db, norte);
    assert.deepStrictEqual((await rowOf(db, 'tb_gama')).branches, { total: 2, staged: 1, member: 1 }, `🔴 ${L}: a materialized branch (in the record AND in the mappings) is counted once`);
    // a retired branch is not counted. No writer retires a branch yet: the record is stamped with the brand model's own state, the
    // way that writer will leave it (its mapping stays), and the model's validator must accept the result.
    await db.ref(`brands/tb_gama/locations/${norte}`).set('retired');
    assert.ok(require('../brands/brand-model').validateBrand('tb_gama', db.get('brands/tb_gama')).ok, 'setup — a valid brand record');
    assert.deepStrictEqual((await rowOf(db, 'tb_gama')).branches, { total: 1, staged: 0, member: 1 }, `🔴 ${L}: a retired branch — listed in the record and still mapped — is not counted`);
    // the chip with TWO staged entries: the first branch still a draft + a second one materialized ⇒ pending (one identity exists)
    const d2 = mk(); await newBrand(d2, 'tb_beta', 'Beta', 'Centro');
    await materialize(d2, await draftOf(d2, 'tb_beta', 'Norte', 'op_norte'));
    const row = await rowOf(d2, 'tb_beta');
    assert.deepStrictEqual([row.branches, row.chip], [{ total: 2, staged: 2, member: 0 }, 'pending'], `🔴 ${L}: two staged entries, one of them materialized`);
  });
  await cell('ADM-READS-BOUNDED: the list reads at most 3 nodes per brand whatever its size — never a draft, an order or a per-branch node; the detail reads the mappings ONCE, no order, and nothing for a mapping the record lists as member', async (L) => {
    const perBrand = async (extraDrafts) => {
      const db = mk(); await newBrand(db, 'tb_gama', 'Gama', 'Centro');
      for (let i = 0; i < extraDrafts; i++) await draftOf(db, 'tb_gama', `Rama ${i}`, `op_r${i}`);
      db.reads.length = 0;
      const r = await list(deps(db), req('t_admin', {})); assert.strictEqual(r.body.brands[0].branches.total, 1 + extraDrafts, `🔴 ${L}: non-vacuity — ${extraDrafts} drafts counted`);
      return db.reads.filter((p) => p !== 'brands' && !p.startsWith('platform_admins')).sort();
    };
    const [one, many] = [await perBrand(1), await perBrand(30)];
    assert.deepStrictEqual(many, one, `🔴 ${L}: 30 drafts cost the list exactly the reads 1 draft costs`);
    assert.ok(one.length <= 3 && one.includes('branch_op_ids/tb_gama') && one.includes('brand_members/tb_gama/owners') && !one.some((p) => /\/draft$|^orders/.test(p)), `🔴 ${L}: ≤ 3 reads per brand: ${JSON.stringify(one)}`);
    // the detail
    const db = mk(); const fs = makeFs();
    const centro = await newBrand(db, 'tb_gama', 'Gama', 'Centro'); await materialize(db, centro); await owner(db, 'tb_gama', 'ownerAA'); await activate(db, 'tb_gama', centro);
    const norte = await draftOf(db, 'tb_gama', 'Norte', 'op_norte');
    const more = []; for (let i = 0; i < 9; i++) more.push(await draftOf(db, 'tb_gama', `Rama ${i}`, `op_r${i}`));   // 10 drafts in all
    await db.ref('orders').update({ o1: { restaurant_id: centro, status: 'preparing' } });   // a live order: the read must not look
    db.reads.length = 0;
    const r = await get(deps(db, fs), req('t_admin', { brand_id: 'tb_gama' }));
    assert.deepStrictEqual([r.status, r.body.branches.map((b) => [b.rid, b.lifecycle])], [200, [[centro, 'active'], [norte, 'draft'], ...more.map((rid) => [rid, 'draft'])].sort((a, z) => (a[0] < z[0] ? -1 : 1))], `🔴 ${L}: non-vacuity — the member and all 10 drafts`);
    assert.deepStrictEqual(db.reads.filter((p) => p.startsWith('branch_op_ids/')), ['branch_op_ids/tb_gama'], `🔴 ${L}: ONE mappings read for the whole brand — no per-draft mapping read (10 drafts)`);
    assert.deepStrictEqual(db.reads.filter((p) => p.startsWith('orders') || p === `restaurants/${centro}/draft` || p.startsWith('branch_op_ids/tb_gama/op_tb_gama')), [], `🔴 ${L}: no order read; no draft probe for the member branch's mapping`);
    assert.deepStrictEqual(db.pages.filter((p) => p.path === 'branch_op_ids/tb_gama').map((p) => p.rows <= READS.CAP + 1), [true], `🔴 ${L}: the mappings read is limited`);
  });
  await cell('ADM-DRAFT-DELETED-MIDWAY: a draft the real deleteBranchDraft removes while the detail is being read — after the mappings snapshot, before that draft is validated — is never listed (Codex #626)', async (L) => {
    for (const at of ['identity', 'draft']) {   // the delete lands right before the detail's read of the draft's identity / of the draft itself
      const db = mk(); const fs = makeFs();
      const centro = await newBrand(db, 'tb_gama', 'Gama', 'Centro'); await materialize(db, centro); await owner(db, 'tb_gama', 'ownerAA'); await activate(db, 'tb_gama', centro);
      const norte = await draftOf(db, 'tb_gama', 'Norte', 'op_norte'); const sur = await draftOf(db, 'tb_gama', 'Sur', 'op_sur');
      const before = []; let ran = 0;
      db.onRead = async (p) => {
        if (p !== `restaurants/${norte}/${at}`) { before.push(p); return; }
        db.onRead = null; ran += 1;
        must(await S.deleteBranchDraft(db, { rid: norte, brandId: 'tb_gama', now: ++T, clock: () => T }), 'delete norte');
      };
      const r = await get(deps(db, fs), req('t_admin', { brand_id: 'tb_gama' }));
      assert.ok(ran === 1 && before.includes('branch_op_ids/tb_gama') && db.get(`restaurants/${norte}/draft`) === null && db.get('branch_op_ids/tb_gama/op_norte') === null,
        `setup (${at}) — the real delete ran once, AFTER the mappings snapshot, and removed the draft and its mapping`);
      assert.deepStrictEqual([r.status, r.body.branches.map((b) => [b.rid, b.lifecycle])], [200, [[centro, 'active'], [sur, 'draft']].sort((a, z) => (a[0] < z[0] ? -1 : 1))],
        `🔴 ${L}: deleted before the ${at} read ⇒ not listed`);
    }
  });
  await cell('ADM-MATERIALIZE-MIDWAY: a draft the real materialize turns into a branch while the detail is being read — after its identity read (absent), before its draft read (now absent) — is never listed as a draft and never twice; a later draft is missing from that ONE response and is there on the next', async (L) => {
    const rows = (r) => [r.status, r.body.branches.map((b) => [b.rid, b.lifecycle])];
    const sorted = (a) => a.sort((x, z) => (x[0] < z[0] ? -1 : 1));
    // (1) a 2nd draft (the brand record does not list it yet)
    const db = mk(); const fs = makeFs();
    const centro = await newBrand(db, 'tb_gama', 'Gama', 'Centro'); await materialize(db, centro); await owner(db, 'tb_gama', 'ownerAA'); await activate(db, 'tb_gama', centro);
    const norte = await draftOf(db, 'tb_gama', 'Norte', 'op_norte'); const sur = await draftOf(db, 'tb_gama', 'Sur', 'op_sur');
    let ran = 0; const before = [];
    db.onRead = async (p) => { if (p !== `restaurants/${norte}/draft`) { before.push(p); return; } db.onRead = null; ran += 1; await materialize(db, norte); };
    const r = await get(deps(db, fs), req('t_admin', { brand_id: 'tb_gama' }));
    assert.ok(ran === 1 && before.includes(`restaurants/${norte}/identity`) && db.get(`restaurants/${norte}/draft`) == null && db.get(`restaurants/${norte}/identity`) != null,
      'setup — the real materialize ran once, between the identity read and the draft read');
    assert.deepStrictEqual(rows(r), [200, sorted([[centro, 'active'], [sur, 'draft']])], `🔴 ${L}: not a draft any more, and not listed from a record read before it was staged — absent from this one response`);
    assert.deepStrictEqual(rows(await get(deps(db, fs), req('t_admin', { brand_id: 'tb_gama' }))), [200, sorted([[centro, 'active'], [norte, 'staged'], [sur, 'draft']])], `🔴 ${L}: the next load lists it, once, as staged`);
    // (2) a new brand's FIRST branch (the record lists it staged while it is still a draft)
    const d2 = mk(); const f2 = makeFs();
    const uno = await newBrand(d2, 'tb_gama', 'Gama', 'Centro');
    let ran2 = 0;
    d2.onRead = async (p) => { if (p !== `restaurants/${uno}/draft`) return; d2.onRead = null; ran2 += 1; await materialize(d2, uno); };
    const r2 = await get(deps(d2, f2), req('t_admin', { brand_id: 'tb_gama' }));
    assert.strictEqual(ran2, 1, 'setup — materialize ran between the two reads');
    assert.deepStrictEqual(rows(r2), [200, [[uno, 'staged']]], `🔴 ${L}: a first branch materialized midway is listed ONCE, as staged`);
  });
  await cell('ADM-CAP: a brand at the cap (100 branch records) is served; one more ⇒ the list row says total: null (never a wrong number) and the detail refuses brand_too_large', async (L) => {
    const db = mk(); await newBrand(db, 'tb_gama', 'Gama', 'Centro');
    for (let i = 1; i < READS.CAP; i++) await draftOf(db, 'tb_gama', `Rama ${i}`, `op_r${i}`);
    assert.strictEqual(Object.keys(db.get('branch_op_ids/tb_gama')).length, READS.CAP, 'setup — exactly CAP mappings');
    assert.strictEqual((await rowOf(db, 'tb_gama')).branches.total, READS.CAP, `🔴 ${L}: at the cap the total is exact`);
    const at = await get(deps(db), req('t_admin', { brand_id: 'tb_gama' }));
    assert.deepStrictEqual([at.status, at.body.branches.length], [200, READS.CAP], `🔴 ${L}: at the cap the detail lists every branch`);
    await draftOf(db, 'tb_gama', 'Una más', 'op_over');
    const row = await rowOf(db, 'tb_gama');
    assert.deepStrictEqual([row.branches, row.chip, row.name], [{ total: null, staged: 1, member: 0 }, 'draft', 'Gama'], `🔴 ${L}: over the cap the row is still listed, total null`);
    assert.deepStrictEqual(await get(deps(db), req('t_admin', { brand_id: 'tb_gama' })), { status: 409, body: { error: 'brand_too_large' } }, `🔴 ${L}: the detail refuses`);
    await draftOf(db, 'tb_gama', 'Y otra', 'op_over2');   // CAP + 2 mappings stored
    assert.strictEqual((await rowOf(db, 'tb_gama')).branches.total, null, `🔴 ${L}: still null`);
    assert.deepStrictEqual(db.pages.filter((p) => p.path === 'branch_op_ids/tb_gama').map((p) => p.rows).slice(-1), [READS.CAP + 1], `🔴 ${L}: never more than CAP + 1 mappings are asked for, however many are stored`);
  });

  // ═══ 4. adminGetBrand ═══
  const CONFIG_KEYS = ['config', 'config.drift', 'config.published_at', 'config.published_rev', 'config.ready_time', 'config.saved_at', 'config.saved_by', 'config.source_rev', 'config.whatsapp_copy'];
  const LOC_KEYS = ['location', 'location.address_line', 'location.address_reference', 'location.hub', 'location.hub.lat', 'location.hub.lng', 'location.zone_radius_km'];
  await cell('ADM-GET: a brand with a draft, a materialized branch and an open one — each branch row by lifecycle, the tokens the writes will bind to, the counts of the team', async (L) => {
    const db = mk(); const fs = makeFs();
    const centro = await newBrand(db, 'tb_gama', 'Gama', 'Centro'); await materialize(db, centro); await owner(db, 'tb_gama', 'ownerAA'); await activate(db, 'tb_gama', centro);
    const norte = must(await S.createDraft(db, { input: draftIn('tb_gama', 'Norte'), opId: 'op_norte', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'draft norte').rid; await materialize(db, norte);
    const sur = must(await S.createDraft(db, { input: draftIn('tb_gama', 'Sur'), opId: 'op_sur', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'draft sur').rid;
    await manager(db, 'tb_gama', 'ownerAA', 'mgr001', [centro]); await manager(db, 'tb_gama', 'ownerAA', 'mgr002', [centro]); await manager(db, 'tb_gama', 'ownerAA', 'ownerAA', [centro]);
    const r = await get(deps(db, fs), req('t_admin', { brand_id: 'tb_gama' }));
    assert.strictEqual(r.status, 200, `🔴 ${L}: ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual(r.body.brand, { brand_id: 'tb_gama', name: 'Gama', chip: 'active', activation_state: 'on', ever_activated: true, generation: db.get('brands/tb_gama/projection_gen'), projection: { published: false, at: null } }, `🔴 ${L}: brand`);
    assert.strictEqual(db.get('public/brands/tb_gama'), null, 'premise — nothing in this world published the brand: «not published» is the truth (G6-b; REN-PROJECTION drives the real publishes)');
    assert.deepStrictEqual(r.body.team, { owners: 1, managers: 3, people: 3 }, `🔴 ${L}: team counts — the owner also manages a branch and is ONE person`);
    const rows = Object.fromEntries(r.body.branches.map((b) => [b.rid, b]));
    assert.deepStrictEqual(r.body.branches.map((b) => b.rid), [centro, norte, sur].sort(), `🔴 ${L}: sorted by rid`);
    const C = rows[centro], N = rows[norte], D = rows[sur];
    assert.deepStrictEqual([C.lifecycle, C.name, C.identity_version, C.off_since], ['active', 'Centro', db.get(`restaurants/${centro}/identity/version`), null], `🔴 ${L}: the open branch`);
    assert.deepStrictEqual(C.location, { address_line: 'Blvd 1', address_reference: null, hub: { lat: 15.51, lng: -88.03 }, zone_radius_km: db.get(`restaurants/${centro}/identity/delivery_radius_km`) }, `🔴 ${L}: location`);
    assert.deepStrictEqual([N.lifecycle, N.name, N.identity_version, N.off_since], ['staged', 'Norte', db.get(`restaurants/${norte}/identity/version`), null], `🔴 ${L}: the materialized branch`);
    assert.deepStrictEqual([D.lifecycle, D.name, D.draft_token], ['draft', 'Sur', require('../branches/branch-ops').draftToken(db.get(`restaurants/${sur}/draft`))], `🔴 ${L}: the draft carries its token`);
    assert.deepStrictEqual(uniq(keysDeep(D)), uniq(['rid', 'lifecycle', 'name', 'draft_token', 'is_founding', ...CONFIG_KEYS]), `🔴 ${L}: a draft row's keys`);
    for (const b of [C, N]) assert.deepStrictEqual(uniq(keysDeep(b)), uniq(['rid', 'lifecycle', 'name', 'identity_version', 'off_since', 'is_founding', ...LOC_KEYS, ...CONFIG_KEYS]), `🔴 ${L}: ${b.rid} row keys (no live-order count: the writes refuse branch_has_live_orders themselves)`);
    assert.deepStrictEqual(uniq(Object.keys(r.body)), ['branches', 'brand', 'team'], `🔴 ${L}: no owner_invite / rewards key yet, and no last_change on a brand no admin endpoint ever changed — absent, not null`);
    const flat = JSON.stringify(r.body);
    for (const leak of ['Dueña Uno', 'ownerAA', 'mgr001', '@tb.example', '+50499990000']) assert.ok(!flat.includes(leak), `🔴 ${L}: no person, contact or phone («${leak}»)`);
  });
  await cell('ADM-GET-OFF: a branch closed by the real writer shows inactive with the time it went off', async (L) => {
    const db = mk();
    const centro = await newBrand(db, 'tb_gama', 'Gama'); await materialize(db, centro); await owner(db, 'tb_gama', 'ownerAA'); await activate(db, 'tb_gama', centro);
    const v = db.get(`restaurants/${centro}/identity/version`);
    must(await S.setBranchActive(db, { rid: centro, active: false, expectedVersion: v, now: ++T, clock: () => T, readers: portalReaders(db, 'tb_gama') }), 'close');
    const r = await get(deps(db), req('t_admin', { brand_id: 'tb_gama' }));
    const b = r.body.branches[0];
    assert.deepStrictEqual([b.lifecycle, b.off_since], ['inactive', db.get(`restaurants/${centro}/identity/active_changed_at`)], `🔴 ${L}`);
    assert.ok(Number.isFinite(b.off_since) && b.off_since > NOW, `🔴 ${L}: non-vacuity — the writer stamped the change`);
  });
  await cell('ADM-GET-CONFIG: per-branch config from the SOURCE with its revision and the projection\'s state — unconfigured, in sync, behind, invalid — and never the rewards section', async (L) => {
    const db = mk(); const fs = makeFs();
    const centro = await newBrand(db, 'tb_gama', 'Gama', 'Centro'); await materialize(db, centro);
    const norte = must(await S.createDraft(db, { input: draftIn('tb_gama', 'Norte'), opId: 'op_norte', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'draft').rid; await materialize(db, norte);
    const cfgOf = async (rid) => (await get(deps(db, fs), req('t_admin', { brand_id: 'tb_gama' }))).body.branches.find((b) => b.rid === rid).config;
    assert.deepStrictEqual(await cfgOf(centro), { whatsapp_copy: null, ready_time: null, source_rev: null, drift: 'unconfigured', published_at: null, published_rev: null, saved_at: null, saved_by: null }, `🔴 ${L}: no source yet`);
    await configure(db, fs, centro, CFG({ rewards: PUNCH }));
    assert.deepStrictEqual(await cfgOf(centro), { whatsapp_copy: CFG().whatsapp_copy, ready_time: CFG().ready_time, source_rev: 1, drift: 'in_sync', published_at: T, published_rev: 1, saved_at: T - 1, saved_by: null }, `🔴 ${L}: in sync at rev 1 (published when the generator ran — S2)`);
    assert.deepStrictEqual(await cfgOf(norte), { whatsapp_copy: null, ready_time: null, source_rev: null, drift: 'unconfigured', published_at: null, published_rev: null, saved_at: null, saved_by: null }, `🔴 ${L}: the sibling branch has its OWN config`);
    await configure(db, fs, centro, CFG({ rewards: PUNCH, ready_time: { cold_start_min: 25, has_items_schema: true } }), { generate: false, expectedVersion: 1 });
    assert.deepStrictEqual(await cfgOf(centro), { whatsapp_copy: CFG().whatsapp_copy, ready_time: { cold_start_min: 25, has_items_schema: true }, source_rev: 2, drift: 'behind', published_at: T - 1, published_rev: 1, saved_at: T, saved_by: null }, `🔴 ${L}: saved, not yet projected (last published at rev 1)`);
    const whole = JSON.stringify((await get(deps(db, fs), req('t_admin', { brand_id: 'tb_gama' }))).body);
    for (const leak of ['rewards', 'earn', 'redemption', 'pizza individual gratis']) assert.ok(!whole.includes(leak), `🔴 ${L}: no rewards economics in the admin brand read («${leak}»)`);
    await SRC.sourceRef(fs, norte).set({ schema_version: 1, version: 1, fields: { whatsapp_copy: 7 } });   // a source the schema refuses
    assert.deepStrictEqual(await cfgOf(norte), { whatsapp_copy: null, ready_time: null, source_rev: null, drift: 'source_invalid', published_at: null, published_rev: null, saved_at: null, saved_by: null }, `🔴 ${L}: an invalid source is named, never served`);
  });
  await cell('ADM-GET-CONFIG-ONE-SNAPSHOT: a config edit landing while the brand is being read never yields fields of one revision with the drift of another', async (L) => {
    const db = mk(); const fs = makeFs();
    const centro = await newBrand(db, 'tb_gama', 'Gama', 'Centro'); await materialize(db, centro);
    await configure(db, fs, centro, CFG());
    // the real config writer saves revision 2 (not yet projected) at the moment the read reaches the projection — after its source read
    let fired = 0;
    db.onRead = async (p) => { if (p === `restaurants/${centro}/platform_config` && !fired) { fired = 1; await configure(db, fs, centro, CFG({ ready_time: { cold_start_min: 25, has_items_schema: true } }), { generate: false, expectedVersion: 1 }); } };
    const cfg = (await get(deps(db, fs), req('t_admin', { brand_id: 'tb_gama' }))).body.branches[0].config;
    db.onRead = null;
    assert.strictEqual(fired, 1, 'setup — the edit landed mid-read');
    assert.strictEqual(typeof cfg.published_at, 'number', `🔴 ${L}: published (S2)`);
    assert.strictEqual(typeof cfg.saved_at, 'number', `🔴 ${L}: saved`);
    assert.deepStrictEqual({ ...cfg, published_at: undefined, saved_at: undefined }, { whatsapp_copy: CFG().whatsapp_copy, ready_time: CFG().ready_time, source_rev: 1, drift: 'in_sync', published_at: undefined, published_rev: 1, saved_at: undefined, saved_by: null }, `🔴 ${L}: revision 1's fields with revision 1's state`);
    const next = (await get(deps(db, fs), req('t_admin', { brand_id: 'tb_gama' }))).body.branches[0].config;
    assert.deepStrictEqual([next.source_rev, next.drift], [2, 'behind'], `🔴 ${L}: the next read shows revision 2, behind`);
  });
  await cell('ADM-GET-REFUSALS: an unknown brand ⇒ 404 not_found; a record the validator refuses ⇒ 409 brand_invalid; a listed branch with no identity ⇒ 503, never a guessed row', async (L) => {
    const db = mk(); const centro = await newBrand(db, 'tb_gama', 'Gama'); await materialize(db, centro);
    assert.deepStrictEqual(await get(deps(db), req('t_admin', { brand_id: 'tb_nadie' })), { status: 404, body: { error: 'not_found' } }, `🔴 ${L}: 404`);
    await db.ref('brands/tb_rota').set({ name: 'Rota', active: true, locations: { tb_rota: 'member' }, activation: { state: 'on', since: 1 }, surprise: 1 });
    assert.deepStrictEqual(await get(deps(db), req('t_admin', { brand_id: 'tb_rota' })), { status: 409, body: { error: 'brand_invalid' } }, `🔴 ${L}: 409`);
    await db.ref(`restaurants/${centro}/identity`).set(null);
    const [r, lines] = await quiet(() => get(deps(db), req('t_admin', { brand_id: 'tb_gama' })));
    assert.deepStrictEqual([r.status, lines], [503, ['adminGetBrand: failed identity_missing']], `🔴 ${L}: 503`);
  });

  // ═══ 5. getSherpaSettings (the merchant's read) ═══
  async function merchantWorld() {
    const db = mk({ dispatchers: { disp01: true } }); const fs = makeFs();
    const centro = await newBrand(db, 'tb_gama', 'Gama', 'Centro'); await materialize(db, centro); await owner(db, 'tb_gama', 'ownerAA'); await activate(db, 'tb_gama', centro);
    const norte = must(await S.createDraft(db, { input: draftIn('tb_gama', 'Norte'), opId: 'op_norte', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'draft').rid; await materialize(db, norte);
    await manager(db, 'tb_gama', 'ownerAA', 'mgr001', [centro]);
    const otro = await newBrand(db, 'tb_otra', 'Otra', 'Centro'); await materialize(db, otro); await owner(db, 'tb_otra', 'ownerBB'); await activate(db, 'tb_otra', otro);
    await db.ref(`restaurants/${centro}/kitchen_staff/kit001`).set(true);
    return { db, fs, centro, norte, otro };
  }
  const settings = (w, tok, rid, method) => getSherpaSettingsCore({ db: w.db, verifyIdToken }, req(tok, { rid }, method));
  await cell('SS-ALLOWLIST: exactly { rewards, whatsapp_copy } — rewards as FACTS (kind, goal, welcome, prize) for punch and points, { on:false } when off; nothing configured ⇒ { on:false } + null', async (L) => {
    const w = await merchantWorld();
    assert.deepStrictEqual(await settings(w, 't_ownA', w.centro), { status: 200, body: { rewards: { on: false }, whatsapp_copy: null } }, `🔴 ${L}: nothing configured`);
    await configure(w.db, w.fs, w.centro, CFG({ rewards: PUNCH }));
    assert.deepStrictEqual(await settings(w, 't_ownA', w.centro), { status: 200, body: { rewards: { on: true, kind: 'punch', goal: 8, welcome: 2, reward: 'pizza individual gratis' }, whatsapp_copy: CFG().whatsapp_copy } }, `🔴 ${L}: punch`);
    await configure(w.db, w.fs, w.norte, CFG({ rewards: POINTS }));
    const pts = await settings(w, 't_ownA', w.norte);
    assert.deepStrictEqual(pts.body.rewards, { on: true, kind: 'points', goal: 300, welcome: 0, reward: 'descuento' }, `🔴 ${L}: points`);
    assert.deepStrictEqual(uniq(keysDeep(pts.body)), ['rewards', 'rewards.goal', 'rewards.kind', 'rewards.on', 'rewards.reward', 'rewards.welcome', 'whatsapp_copy', 'whatsapp_copy.ack_emoji', 'whatsapp_copy.items_emoji', 'whatsapp_copy.ready_line'], `🔴 ${L}: the exact deep key set`);
    const flat = JSON.stringify(pts.body);
    for (const leak of ['points_per', 'per_cents', 'rate', 'per_lempiras', 'exclude', 'bebida', 'cold_start', 'version', 'earn', 'redemption', 'cost']) assert.ok(!flat.includes(leak), `🔴 ${L}: «${leak}» never leaves`);
    await configure(w.db, w.fs, w.otro, CFG({ rewards: null }));
    assert.deepStrictEqual((await settings(w, 't_ownB', w.otro)).body, { rewards: { on: false }, whatsapp_copy: CFG().whatsapp_copy }, `🔴 ${L}: rewards off`);
  });
  await cell('SS-AUTH: the brand\'s owner and THAT branch\'s manager read it; a sibling branch\'s manager, another brand\'s owner, kitchen staff, a dispatcher, an admin with no membership, a customer and a tablet do not', async (L) => {
    const w = await merchantWorld(); await configure(w.db, w.fs, w.centro, CFG({ rewards: PUNCH })); await configure(w.db, w.fs, w.norte, CFG());
    const status = async (tok, rid) => { const r = await settings(w, tok, rid); return [r.status, r.status === 200 ? 'ok' : r.body.error]; };
    assert.deepStrictEqual([await status('t_ownA', w.centro), await status('t_ownA', w.norte), await status('t_mgr', w.centro)], [[200, 'ok'], [200, 'ok'], [200, 'ok']], `🔴 ${L}: owner (both branches) + the branch's manager`);
    const denied = [['t_mgr', w.norte], ['t_ownB', w.centro], ['t_ownA', w.otro], ['t_kit', w.centro], ['t_disp', w.centro], ['t_admin', w.centro], ['t_staff', w.centro], ['t_cust', w.centro], ['t_hh', w.centro], ['t_ownA', 'tb_nadie'], ['t_ownA', '../x']];
    for (const [tok, rid] of denied) assert.deepStrictEqual(await status(tok, rid), [403, 'not_authorized'], `🔴 ${L}: ${tok} on ${rid} ⇒ 403`);
    assert.deepStrictEqual([await status(null, w.centro), await status('t_forged', w.centro)], [[401, 'missing_bearer_token'], [401, 'invalid_credentials']], `🔴 ${L}: no / bad token`);
    const seen = []; const ref = w.db.ref; w.db.ref = (p) => { seen.push(String(p)); return ref(p); };
    await settings(w, 't_ownB', w.centro);
    assert.ok(seen.length > 0 && !seen.some((p) => p.includes('platform_config')), `🔴 ${L}: a refused caller never reaches the config (${seen.join(', ')})`);
  });
  await cell('SS-SHAPE: POST only; the body is exactly { rid }; a config the reader cannot trust, or an authorization outage, is 503 — never a guessed answer', async (L) => {
    const w = await merchantWorld(); await configure(w.db, w.fs, w.centro, CFG({ rewards: PUNCH }));
    assert.deepStrictEqual(await settings(w, 't_ownA', w.centro, 'GET'), { status: 405, body: { error: 'method_not_allowed' } }, `🔴 ${L}: GET`);
    for (const body of [undefined, null, [], {}, { rid: '' }, { rid: 7 }, { rid: w.centro, brand_id: 'tb_gama' }]) {
      const r = await getSherpaSettingsCore({ db: w.db, verifyIdToken }, req('t_ownA', body));
      assert.deepStrictEqual(r, { status: 400, body: { error: 'bad_request', field: 'rid' } }, `🔴 ${L}: body ${JSON.stringify(body)}`);
    }
    await w.db.ref(`restaurants/${w.centro}/platform_config/schema_version`).set(99);
    assert.deepStrictEqual(await settings(w, 't_ownA', w.centro), { status: 503, body: { error: 'unavailable', retryable: true } }, `🔴 ${L}: an untrusted projection`);
    const ref = w.db.ref; w.db.ref = (p) => (String(p).startsWith('brand_members') ? { once: async () => { throw new Error('down'); } } : ref(p));
    assert.deepStrictEqual(await settings(w, 't_ownA', w.norte), { status: 503, body: { error: 'unavailable', retryable: true } }, `🔴 ${L}: an authorization outage`);
  });

  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`admin-reads: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
