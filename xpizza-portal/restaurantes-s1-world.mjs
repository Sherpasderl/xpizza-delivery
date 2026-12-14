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
  const db = withKeyQuery(fakeRtdb({ platform_admins: { tbadmin: true }, platform_config: { service_bounds: BOUNDS } }, { strict: true }));
  const fs = makeFs();
  let T = NOW; let D = 0;
  const draftIn = (brandId, name) => ({ brand_id: brandId, location_name: name, phone: '+50499990000', hours: H7, prep_default_min: 20 });
  const eps = { adminListBrands: adminEndpoint(READS.ENDPOINTS.adminListBrands), adminGetBrand: adminEndpoint(READS.ENDPOINTS.adminGetBrand) };
  for (const e of [...Object.values(CONFIG.ENDPOINTS), ...Object.values(BRANCH.ENDPOINTS), ...Object.values(RENAME.ENDPOINTS)]) eps[e.name] = adminEndpoint(e);
  const ensureSeeded = async () => { if ((await db.ref('id_claims_meta/seeded').once('value')).val() == null) await seedIdClaims(db, fs); };
  let K = 0; const newAuditKey = () => `key${String(++K).padStart(17, '0')}`;   // deterministic audit keys per world (as admin-writes.test.js)
  const w = {
    db, fs, FNS: Object.keys(eps),
    async brand(brandId, name, branch = 'Centro') { await ensureSeeded(); return must(await S.createBrandWithDraft(db, { brandId, brandName: name, input: draftIn(brandId, branch), opId: `op_${brandId}`, callerUid: 'tbadmin', now: ++T, clock: () => T }), `create ${brandId}`).rid; },
    CAP: READS.CAP,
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
    callNow: NOW,   // the endpoints' clock (a cell may move it past the sweep's window)
    sweep(at) { return AUDIT.sweepAudit({ db, fs, now: () => at }); },   // the REAL sweep (Codex #851-2)
    SWEEP_AFTER_MS: AUDIT.SWEEP_AFTER_MS,
    async call(fn, body, token = 'TK-test') {
      const ep = eps[fn]; if (!ep) return null;
      const req = { method: 'POST', get: (h) => (String(h).toLowerCase() === 'authorization' ? `Bearer ${token}` : null), body };
      return ep({ db, fs, verifyIdToken, now: () => w.callNow, newAuditKey }, req);
    },
  };
  return w;
}
