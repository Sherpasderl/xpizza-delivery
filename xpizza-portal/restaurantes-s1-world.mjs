// TEST-ONLY — 5f's REAL G6 S1 reads (adminListBrands / adminGetBrand, 77d805fa4 + the #610 fold 969e7b6ba) over the faithful in-memory RTDB + Firestore fakes,
// every world built by the REAL writers in onboarding order (createBrandWithDraft, materializeBranch, the roster writer, the
// platform-config source writer + generator). The portal's S1-backed cells call these instead of the provisional contract fake
// (advisor 12-03: re-pin before any slot). Mirrors xpizza-functions/admin/admin-reads.test.js's setup; never laxer.
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const FN = join(dirname(fileURLToPath(import.meta.url)), '..', 'xpizza-functions');
const require = createRequire(join(FN, 'package.json'));
const { fakeRtdb } = require('./test/_fake-rtdb-sdk');
const { makeDb: makeFs } = require('./catalog/firestore-fake');
const S = require('./branches/branch-store');
const R = require('./access/roster');
const SRC = require('./platform-config/source');
const G = require('./platform-config/generate');
const { adminEndpoint } = require('./admin/endpoint');
const READS = require('./admin/brand-reads');
const CONFIG = require('./admin/config-writes');   // G6 S2 (5f 13a55a2ed): the config writes and «Publicar ahora»
const BRANCH = require('./admin/branch-writes');   // G6 S2: materialize / set-location
const RENAME = require('./admin/rename-writes');   // G6 S3 (5f 925eb355f): adminRename — the Sherpa-admin rename of a branch / a brand
const { draftTokenOf } = require('./test/_draft-token');
const OWNER = require('./admin/owner-writes');   // G6 S4 (5f cc6926cbe): adminCreateBrand, adminMarkOwnerInviteSent, adminResendOwnerInvite
const DELETE = require('./admin/delete-writes');   // B13 S5b (5f 2093a2fa0): adminDeleteDraftBrand
const CLAIMS = require('./branches/id-claims');
const INVITES = require('./access/invites');     // the ordinary preview + acceptance of the invite a create makes
const { projectionRef } = require('./platform-config/projection');
// G7a A0 composed in (asm17, 2e): the world runs the owner's REAL id-claim seed (test/_seed-id-claims) before its first create, as
// admin-reads.test.js / admin-writes.test.js do since A0 (never laxer: without it every real create answers claims_not_seeded)
const { seedIdClaims } = require('./test/_seed-id-claims');
const AUDIT = require('./admin/audit');   // Codex #851-2: the REAL audit sweep (admin/audit.js sweepAudit), as 5f's REN-DRAFT-RACES drives it
// Codex #862-1: the ordered query is answered by the Firebase SDK's OWN query engine, offline (goOffline before any use: no
// network, no project): the rows are written locally and the SDK orders, filters and limits them exactly as RTDB does
// (null/missing < false < true < numbers < strings < objects, ties by key; endAt/limitToFirst in that order)
const SDK = { app: require('@firebase/app'), db: require('@firebase/database') };
let sdkDb = null; let sdkN = 0;
function sdkOrdered(all, child, end, n) {
  if (!sdkDb) {
    const app = SDK.app.initializeApp({ databaseURL: 'https://s1-world-offline-default-rtdb.firebaseio.com', projectId: 's1-world-offline' }, 's1-world-offline');
    sdkDb = SDK.db.getDatabase(app); SDK.db.goOffline(sdkDb);
  }
  const D = SDK.db; const at = D.ref(sdkDb, `q${++sdkN}`);
  D.set(at, all).catch(() => {});   // offline: the local write is visible at once; its server ack never comes
  let q = D.query(at, D.orderByChild(child));
  if (end !== undefined) q = D.query(q, D.endAt(end));
  if (n !== undefined) q = D.query(q, D.limitToFirst(n));
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('the offline SDK raised no event')), 2000);
    D.onValue(q, (snap) => { const keys = []; snap.forEach((c) => { keys.push(c.key); }); clearTimeout(t); D.set(at, null).catch(() => {}); resolve(keys); }, { onlyOnce: true });   // the event is raised synchronously
  });
}
export const _sdkOrdered = sdkOrdered;   // the [#862] cell compares the shim with a hand-stated RTDB order

const NOW = 1_800_000_000_000;
const DAY = { open: true, start: '11:00', end: '22:00' };
const H7 = { sun: DAY, mon: { open: false }, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY };
const BOUNDS = { min_lat: 13, max_lat: 17, min_lng: -90, max_lng: -83 };
const LOC = { hub: { lat: 15.51, lng: -88.03 }, address_line: 'Blvd 1' };
const CLI = { kind: 'cli', operator: 'tb-operator' };
// the admin's token carries a display name: S2 stamps it on a save (config.saved_by, NFKC-normalized by the endpoint)
const TOKENS = { 'TK-test': { uid: 'tbadmin', name: 'Daniel R.' }, 'TK-merchant': { uid: 'ownerAA' } };
const verifyIdToken = async (t) => { if (!TOKENS[t]) throw new Error('bad'); return TOKENS[t]; };
const must = (r, what) => { if (!r || r.ok !== true) throw new Error(`world setup — ${what}: ${JSON.stringify(r)}`); return r; };

// the key-ordered page query the list makes, on the in-memory handle (the shim admin-reads.test.js uses)
function withKeyQuery(db) {
  const ref = db.ref;
  db.ref = (p) => {
    const r = ref(p);
    // the audit sweep's ordered query: orderByChild(c).endAt(x).limitToFirst(n), ordered and limited by the SDK's own engine
    // (Codex #862-1, sdkOrdered above); equalTo keeps the fake's own implementation
    const byChild = r.orderByChild.bind(r);
    r.orderByChild = (child) => {
      const q = { end: undefined, n: undefined };
      const api = { ...byChild(child), endAt(x) { q.end = x; return api; }, limitToFirst(m) { q.n = m; return api; },
        async once() {
          const all = (await r.once('value')).val() || {};
          const rows = (await sdkOrdered(all, child, q.end, q.n)).map((k) => [k, all[k]]);
          return { forEach(fn) { for (const [key, v] of rows) fn({ key, val: () => JSON.parse(JSON.stringify(v)) }); }, val: () => Object.fromEntries(rows), exists: () => rows.length > 0 };
        } };
      return api;
    };
    r.orderByKey = () => {
      const q = { after: null, n: Infinity };
      const api = { startAfter(k) { q.after = k; return api; }, limitToFirst(m) { q.n = m; return api; },
        async once() {
          const all = (await r.once('value')).val() || {};
          const keys = Object.keys(all).sort().filter((k) => q.after === null || k > q.after).slice(0, q.n);
          return { forEach(fn) { for (const key of keys) fn({ key, val: () => JSON.parse(JSON.stringify(all[key])) }); } };
        } };
      return api;
    };
    return r;
  };
  return db;
}

export function realWorld() {
  const db = withKeyQuery(fakeRtdb({ platform_admins: { tbadmin: true }, platform_config: { service_bounds: BOUNDS, membership_writes_enabled: true } }, { strict: true }));
  const fs = makeFs();
  let T = NOW; let D = 0;
  let CLOCK = NOW;   // the endpoints' clock: fixed, until a cell lets time pass (a dead op's lease)
  const draftIn = (brandId, name) => ({ brand_id: brandId, location_name: name, phone: '+50499990000', hours: H7, prep_default_min: 20 });
  const eps = { adminListBrands: adminEndpoint(READS.ENDPOINTS.adminListBrands), adminGetBrand: adminEndpoint(READS.ENDPOINTS.adminGetBrand) };
  for (const e of [...Object.values(CONFIG.ENDPOINTS), ...Object.values(BRANCH.ENDPOINTS)]) eps[e.name] = adminEndpoint(e);
  for (const e of Object.values(RENAME.ENDPOINTS)) eps[e.name] = adminEndpoint(e);
  for (const e of Object.values(OWNER.ENDPOINTS)) eps[e.name] = adminEndpoint(e);
  for (const e of Object.values(DELETE.ENDPOINTS)) eps[e.name] = adminEndpoint(e);
  // the Auth admin the delete revokes devices through (5f's own stub, test/_activation-world.js: it records, it refuses nothing)
  const authCalls = []; const adminAuth = { updateUser: async (uid, patch) => { authCalls.push(['updateUser', uid, patch]); return {}; }, revokeRefreshTokens: async (uid) => { authCalls.push(['revokeRefreshTokens', uid]); } };
  let V = 0; const randomToken = () => `invite${String(++V).padStart(4, '0')}AAAAAAAAAAAAAAAAAA`;   // the invite id (as admin-create.test.js)
  const ensureSeeded = async () => { if ((await db.ref('id_claims_meta/seeded').once('value')).val() == null) await seedIdClaims(db, fs); };
  let K = 0; const newAuditKey = () => `key${String(++K).padStart(17, '0')}`;   // deterministic audit keys per world (as admin-writes.test.js)
  const w = {
    db, fs, FNS: Object.keys(eps),
    async brand(brandId, name, branch = 'Centro') { await ensureSeeded(); return must(await S.createBrandWithDraft(db, { brandId, brandName: name, input: draftIn(brandId, branch), opId: `op_${brandId}`, callerUid: 'tbadmin', now: ++T, clock: () => T }), `create ${brandId}`).rid; },
    CAP: READS.CAP,
    LOC,
    now: () => CLOCK,   // the endpoints' ONE clock (asm21: the same CLOCK the endpoints, callNow and pastLease use)
    firstBranch: (name) => { const { brand_id: _b, ...first } = draftIn('x', name); return first; },
    seed: ensureSeeded,   // the owner's id-claim seed on a platform with no brand yet (a create through the page needs it)
    // another brand takes the NAME / another holder takes the ID after the server's own check, before the brand step (AC-RACE's two
    // interleavings, through the real writers). `id` = the id the create under test was allocated
    raceName(id, name) { db.hooks[`brand_ops/${id}`] = async () => { must(await S.createBrandWithDraft(db, { brandId: 'rival', brandName: name, input: draftIn('rival', 'Norte'), opId: 'op_rival', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'rival brand'); }; },
    raceId(id) { db.hooks[`brand_ops/${id}`] = async () => { must(await CLAIMS.claimId(db, id, { kind: 'brand', brand_id: id, op_id: 'op_rival_claim' }, { inc: 'other', seeded: true }), 'rival claim'); }; },
    failCatalog(n) { const run = fs.runTransaction.bind(fs); let left = n; fs.runTransaction = async (fn) => { if (left > 0) { left -= 1; throw new Error('firestore down (test)'); } return run(fn); }; },
    switchOff: () => db.ref('platform_config/membership_writes_enabled').set(false),
    // B13 S5b seams (admin-delete.test.js's own interleavings, through the real store):
    //   dieInDelete — the next `n` deletes of the brand die right before the roster tombstone (AD-CRASH-CATALOG: 503 unavailable, the brand closing)
    //   holdDelete — ANOTHER admin's delete holds the brand's lock, stopped right before its closing flag (AD-BUSY), until `open()`
    dieInDelete(brandId, n = 1) { const arm = (left) => { db.hooks[`brand_members/${brandId}`] = async () => { if (left > 1) arm(left - 1); throw new Error('outage (test): before the roster tombstone'); }; }; arm(n); },
    heal(brandId) { delete db.hooks[`brand_members/${brandId}`]; },   // the outage is over
    pastLease() { CLOCK += S.LEASE_MS + 60 * 1000; },   // the dead call's lease has ended (AD-CRASH-CATALOG's retry time)
    gen: async (brandId) => (await w.call('adminGetBrand', { brand_id: brandId })).body.brand.generation,
    async holdDelete(brandId, opId = 'op_rival_delete') {
      const body = { brand_id: brandId, op_id: opId, expected_generation: await w.gen(brandId) };
      let open; const gate = new Promise((r) => { open = r; }); db.hooks[`brands/${brandId}`] = () => gate;
      const done = w.call('adminDeleteDraftBrand', body);
      return { open, done, body };
    },
    preview: (inviteId) => INVITES.invitePreview({ db, now: () => CLOCK }, inviteId),
    accept: (inviteId, uid, email) => INVITES.acceptInvite({ db, now: () => CLOCK }, { uid, token: { email, email_verified: true } }, inviteId),
    // a further branch of an existing brand, from the REAL create_draft (it counts in branches.total; its op-id mapping is what the cap bounds)
    async draft(brandId, name) { await ensureSeeded(); return must(await S.createDraft(db, { input: draftIn(brandId, name), opId: `op_${brandId}_d${++D}`, callerUid: 'tbadmin', now: ++T, clock: () => T }), `draft ${name}`).rid; },
    async materialize(rid) { must(await S.materializeBranch(db, { rid, token: await draftTokenOf(db, rid), location: LOC, now: ++T, clock: () => T }), `materialize ${rid}`); },
    async owner(brandId, uid, name = 'Dueña Uno') { must(await R.mutateRoster({ db, now: () => ++T }, brandId, CLI, { type: 'bootstrap_owner', uid, profile: { name, email: `${uid}@tb.example` } }), `owner ${uid}`); },
    async manager(brandId, ownerUid, uid, rids) { must(await R.mutateRoster({ db, now: () => ++T }, brandId, { kind: 'owner', uid: ownerUid }, { type: 'grant_manager', uid, rids }), `manager ${uid}`); },
    async configure(rid, { whatsapp_copy, ready_time }, { generate = true } = {}) {
      await SRC.writePlatformSource(fs, rid, { whatsapp_copy, rewards: null, ready_time }, { expectedVersion: null, by: 'tb-operator', now: ++T });
      if (generate) { const g = await G.generatePlatformConfig({ fs, db, now: ++T }, rid); if (g.outcome !== 'written') throw new Error(`world setup — generate ${rid}`); }
    },
    // another admin's save of one section, by the REAL source writer (S2's merge), unpublished unless asked
    async save(rid, section, value, { generate = false, byName = 'Ana M.' } = {}) {
      const cur = await SRC.readPlatformSource(fs, rid);
      const r = await SRC.mergePlatformSection(fs, rid, section, value, { expectedVersion: cur.version, by: 'sherpa-admin', byName, now: ++T });
      if (generate) await G.generatePlatformConfig({ fs, db, now: ++T }, rid);
      return r.version;
    },
    // something wrote the projection OUTSIDE the generator: the same version, other fields (the generator's own `conflict` case)
    async tamperProjection(rid) { const p = (await projectionRef(db, rid).once('value')).val(); await projectionRef(db, rid).set({ ...p, fields: { ...p.fields, ready_time: { cold_start_min: 99, has_items_schema: true } } }); },
    async invalid(brandId) { await db.ref(`brands/${brandId}`).set({ name: 7 }); },   // a record the brand validator refuses
    // the portal's transport: (fn, body, token) → { status, body } from the REAL endpoint wrapper (POST, Bearer, strict body)
    get callNow() { return CLOCK; }, set callNow(v) { CLOCK = v; },   // the endpoints' ONE clock (asm21 merge: G6-b's cells move it past the sweep's window; B13's pastLease moves the same clock)
    sweep(at) { return AUDIT.sweepAudit({ db, fs, now: () => at }); },   // the REAL sweep (Codex #851-2)
    SWEEP_AFTER_MS: AUDIT.SWEEP_AFTER_MS,
    async call(fn, body, token = 'TK-test') {
      const ep = eps[fn]; if (!ep) return null;
      const req = { method: 'POST', get: (h) => (String(h).toLowerCase() === 'authorization' ? `Bearer ${token}` : null), body };
      return ep({ db, fs, adminAuth, verifyIdToken, now: () => CLOCK, newAuditKey, randomToken }, req);
    },
  };
  return w;
}

// G6 S5a — the ACTIVATION cells' world: 5f's own (test/_activation-world.js: every readiness fact from its real writer; the one stub is
// the address router, as there), wearing the portal's transport. `routing: false` = exactly the deployed endpoints.
const ACTIVATION = require('./test/_activation-world');
export async function activationWorld({ routing = true } = {}) {
  const a = await ACTIVATION.world({ routing });
  const FNS = ['adminListBrands', 'adminGetBrand', 'adminGetReadiness', 'adminActivateBrand', 'adminDeactivateBrand'];
  const on = async (brandId, open) => must200(await a.call('adminActivateBrand', { brand_id: brandId, open, expected_generation: a.gen(brandId) }), 'on');
  const off = async (brandId) => must200(await a.call('adminDeactivateBrand', { brand_id: brandId, expected_generation: a.gen(brandId) }), 'off');
  return {
    a, FNS, on, off,
    // two ready branches, activated together and then switched off: re-opening with one of them CLOSES the other
    async twoOff(name) { const c = await a.readyBrand(name); const B = await a.secondBranch(c.brandId, 'Norte'); await a.readyBranch(B); await on(c.brandId, [c.rid, B]); await off(c.brandId); return { b: c.brandId, A: c.rid, B }; },
    state: (brandId) => a.db.get(`brands/${brandId}/activation/state`),
    active: (rid) => a.db.get(`restaurants/${rid}/identity`).active,
    pricingOff: async () => { const r = await require('./tools/pricing-meta-live').run({ db: a.db, action: 'revoke', apply: true }); if (!r || r.live !== false) throw new Error(`activation world — pricing: ${JSON.stringify(r)}`); },   // the owner's own tool
    order: (id, rid, status) => a.db.ref(`orders/${id}`).set({ restaurant_id: rid, status }),
    // an order that lands AFTER the server's plan, before it closes the branch (admin-activate.test.js AA-ORDERS' interleaving)
    orderAfterPlan(brandId, rid) {
      const ref = a.db.ref; let armed = true;
      a.db.ref = (path) => { const r = ref(path); if (armed && path === `brand_ops/${brandId}`) { const tx = r.transaction.bind(r);
        r.transaction = async (fn) => { const out = await tx(fn); const cur = a.db.get(`brand_ops/${brandId}`); if (armed && cur && cur.step === 'ready' && cur.plan && cur.plan.admit === 'done') { armed = false; a.db.root.orders = { ...(a.db.root.orders || {}), o_late: { restaurant_id: rid, status: 'scheduled' } }; } return out; }; } return r; };
      return () => { a.db.ref = ref; return !armed; };
    },
    call: (fn, body) => a.call(fn, body),
  };
}
function must200(r, what) { if (r.status !== 200) throw new Error(`activation world — ${what}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`); return r.body; }
