'use strict';
// G6 S5a — TEST WORLD: a restaurant brand brought to «ready to activate» by the REAL writers only, over the in-memory RTDB +
// Firestore fakes. Nothing here writes a fact by hand: each readiness item becomes true the way it does in production.
//   create     adminCreateBrand (the wrapper)                     → the brand OFF, its first draft, the empty catalog, the owner invite
//   owner      the real acceptance of that invite (access/invites.js), a verified sign-in
//   branch     adminMaterialize (the wrapper)                     → the staged identity
//   menu       the editor's own path (test/_formless-world.js publishFirstMenu): read → stage → promote one product → save → publish
//   certified  Sherpa's catalog identity certification of the active version (catalog/identity-bootstrap.js bootstrapIdentityStamps — what
//              tools/bootstrap-identity.js --apply runs): a portal publication alone is NOT certified
//   pricing    the owner's tool (tools/pricing-meta-live.js --set --apply): the platform's pricing gate, as every activation needs it
//   config     adminInitConfig + adminPublishConfig (the wrapper) → the projection in sync
//   handheld   merchantPairDevice + the device's heartbeat (merchant/merchant-devices.js), as the brand's owner
//   integrity  the monitor's own reducer (catalog/identity-integrity-state.js applyActive) committed in ONE transaction on the
//              catalog's node, as the monitor commits it — for the catalog's ACTIVE generation, a clean observation with coverage
// The ONE stub of the slice is `routing` (the address router's check is G1's): world({ routing: true }) passes a reader that says
// ready through the wrapper's seam; the default passes none, exactly as the deployed endpoints.
const assert = require('assert');
const { fakeRtdb } = require('./_fake-rtdb-sdk');
const { makeDb: makeFs } = require('../catalog/firestore-fake');
const AUDIT = require('../admin/audit');
const { adminEndpoint } = require('../admin/endpoint');
const OW = require('../admin/owner-writes');
const BRW = require('../admin/branch-writes');
const CFGW = require('../admin/config-writes');
const ACT = require('../admin/activation-writes');
const READS = require('../admin/brand-reads');
const DEL = require('../admin/delete-writes');   // B13 S5b
const I = require('../access/invites');
const D = require('../merchant/merchant-devices');
const { resolveBrand } = require('../merchant/merchant-brand');
const CF = require('../catalog/catalog-firestore');
const ST = require('../catalog/identity-integrity-state');
const { publishFirstMenu } = require('./_formless-world');

const NOW = 1_800_000_000_000;
const DAY = { open: true, start: '11:00', end: '22:00' };
const H7 = { sun: DAY, mon: { open: false }, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY };
const BOUNDS = { min_lat: 13, max_lat: 17, min_lng: -90, max_lng: -83 };
const LOC = { hub: { lat: 15.51, lng: -88.03 }, address_line: 'Blvd 1' };
const COPY = { items_emoji: '🌮', ready_line: 'Pasá por tu pedido cuando gustes', ack_emoji: '🙌' };
const READY_TIME = { cold_start_min: 25, has_items_schema: false };
const MAIL = 'duena@taqueria.hn'; const PHONE = '+50499990000';
const TOKENS = { t_admin: { uid: 'tbadmin', name: 'Daniel R.' }, t_merchant: { uid: 'ownerN1' } };
const verifyIdToken = async (t) => { if (!TOKENS[t]) throw new Error('bad'); return TOKENS[t]; };
const req = (tok, body, method = 'POST') => ({ method, get: (h) => (String(h).toLowerCase() === 'authorization' && tok ? `Bearer ${tok}` : null), body });
const clone = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));
class HttpsError extends Error { constructor(code, message) { super(message); this.code = code; } }

// the sweep's ordered queries on the in-memory handle (as admin/admin-writes.test.js)
function withQueries(db) {
  const ref = db.ref;
  db.ref = (p) => {
    const r = ref(p); const byChild = r.orderByChild.bind(r);
    r.orderByKey = () => {
      const q = { after: null, n: Infinity };
      const api = { startAfter(k) { q.after = k; return api; }, limitToFirst(m) { q.n = m; return api; },
        async once() {
          const all = (await r.once('value')).val() || {};
          const keys = Object.keys(all).sort().filter((k) => q.after === null || k > q.after).slice(0, q.n);
          return { forEach(fn) { for (const key of keys) fn({ key, val: () => clone(all[key]) }); } };
        } };
      return api;
    };
    r.orderByChild = (child) => {
      const q = { end: Infinity, n: Infinity };
      const api = { ...byChild(child), endAt(x) { q.end = x; return api; }, limitToFirst(m) { q.n = m; return api; },
        async once() {
          const all = (await r.once('value')).val() || {};
          const rows = Object.entries(all).filter(([, v]) => v && typeof v[child] === 'number' && v[child] <= q.end).sort((a, b) => a[1][child] - b[1][child] || (a[0] < b[0] ? -1 : 1)).slice(0, q.n);
          return { forEach(fn) { for (const [key, v] of rows) fn({ key, val: () => clone(v) }); } };
        } };
      return api;
    };
    return r;
  };
  return db;
}

const EP = Object.fromEntries(Object.values({ ...OW.ENDPOINTS, ...BRW.ENDPOINTS, ...CFGW.ENDPOINTS, ...ACT.ENDPOINTS, ...READS.ENDPOINTS, ...DEL.ENDPOINTS }).map((e) => [e.name, adminEndpoint(e)]));
const quiet = async (fn) => { const keep = [console.log, console.warn, console.error]; console.log = console.warn = console.error = () => {}; try { return await fn(); } finally { [console.log, console.warn, console.error] = keep; } };
const must = (r, what) => { assert.strictEqual(r.status, 200, `setup — ${what}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`); return r.body; };

async function world({ routing = false } = {}) {
  const db = withQueries(fakeRtdb({ platform_admins: { tbadmin: true }, platform_config: { service_bounds: BOUNDS, membership_writes_enabled: true, handheld_pairing_enabled: true } }, { strict: true }));
  await require('./_seed-id-claims').seedIdClaims(db);   // the owner's REAL id-claim seed
  const live = await require('../tools/pricing-meta-live').run({ db, action: 'set', apply: true });
  assert.ok(live && live.ok === true && live.live === true, `setup — the pricing gate: ${JSON.stringify(live)}`);
  const fs = makeFs();
  let k = 0; let tok = 0; let hh = 0; let opn = 0;
  const w = { db, fs, T: NOW, routing, authCalls: [] };
  // the Auth admin a brand delete revokes devices through (B13 S5b): every call recorded, nothing else
  const adminAuth = { updateUser: async (uid, patch) => { w.authCalls.push(['updateUser', uid, patch]); return {}; }, revokeRefreshTokens: async (uid) => { w.authCalls.push(['revokeRefreshTokens', uid]); } };
  const key = () => `key${String(++k).padStart(17, '0')}`;
  const randomToken = () => `invite${String(++tok).padStart(4, '0')}AAAAAAAAAAAAAAAAAA`;
  w.tick = (ms = 1) => { w.T += ms; return w.T; };
  w.deps = (at) => ({ db, fs, adminAuth, verifyIdToken, now: () => at, newAuditKey: key, randomToken, ...(w.routing ? { routingReader: async () => true } : {}) });
  w.call = (name, body, at = w.tick(), t = 't_admin') => EP[name](w.deps(at), req(t, body));
  w.sweep = (at) => AUDIT.sweepAudit({ db, fs, now: () => at });
  w.lastKey = () => `key${String(k).padStart(17, '0')}`;
  w.month = AUDIT.monthOf(NOW);
  w.records = () => Object.values(db.get(`admin_audit/${w.month}`) || {});
  w.record = (auditKey = w.lastKey()) => db.get(`admin_audit/${w.month}/${auditKey}`);
  w.brand = async (b) => (await w.call('adminGetBrand', { brand_id: b })).body;
  w.gen = (b) => db.get(`brands/${b}/projection_gen`) || 0;

  // ── the steps, each one real writer ──
  w.create = async (name = 'Taquería Sol', branch = 'Centro') => {
    const r = must(await w.call('adminCreateBrand', { op_id: `create-op-${String(++opn).padStart(4, '0')}`, name, first_branch: { location_name: branch, phone: PHONE, hours: H7, prep_default_min: 20 }, owner: { name: 'Dueña Uno', email: MAIL } }), `create ${name}`);
    return { brandId: r.brand_id, rid: r.rid, inviteId: r.invite.invite_id, draftToken: r.draft_token };
  };
  w.acceptOwner = async (inviteId, uid = 'ownerN1') => { const a = await I.acceptInvite({ db, now: () => w.tick() }, { uid, token: { email: MAIL, email_verified: true } }, inviteId); assert.deepStrictEqual(a, { ok: true, outcome: 'granted' }, `setup — the owner accepts: ${JSON.stringify(a)}`); return uid; };
  w.materialize = async (rid, draftToken) => must(await w.call('adminMaterialize', { rid, draft_token: draftToken, location: LOC }), `materialize ${rid}`);
  w.publishMenu = (brandId, rid, uid = 'ownerN1') => quiet(() => publishFirstMenu({ fs, rtdb: db, loc: rid, catalogId: brandId, uid }));
  w.certify = async (brandId) => { const r = await quiet(() => require('../catalog/identity-bootstrap').bootstrapIdentityStamps(fs, brandId)); assert.ok(r && r.stamped === true, `setup — certification of ${brandId}: ${JSON.stringify(r)}`); return r; };
  w.config = async (rid) => { must(await w.call('adminInitConfig', { rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY_TIME } }), `config init ${rid}`); must(await w.call('adminPublishConfig', { rid, expected_rev: 1 }), `config publish ${rid}`); };
  // a config save whose publication is DEFERRED (the projection write fails before it lands): the source moves on, the projection is behind
  w.configBehind = async (rid, rev = 1) => {
    db.hooks[require('../platform-config/projection').projectionPath(rid)] = async () => { throw new Error('outage (test)'); };
    const r = await quiet(() => w.call('adminSetConfigSection', { rid, section: 'ready_time', value: { cold_start_min: 40, has_items_schema: false }, expected_rev: rev }));
    assert.deepStrictEqual([r.status, r.body.outcome], [200, 'committed_publication_deferred'], `setup — a deferred config publication on ${rid}: ${JSON.stringify(r.body)}`);
    return r.body.source_rev;
  };
  w.handheld = async (rid, uid = 'ownerN1') => {
    const dd = { db, resolveBrand, HttpsError, now: () => w.tick(), randomId: () => `dev${++hh}`, adminAuth: { createUser: async ({ uid: u }) => { w.authCalls.push(['createUser', u]); if (w.onCreateUser) { const f = w.onCreateUser; w.onCreateUser = null; await f(u); } return {}; }, deleteUser: async (u) => { w.authCalls.push(['deleteUser', u]); if (w.onDeleteUser) { const f = w.onDeleteUser; w.onDeleteUser = null; await f(u); } }, createCustomToken: async (u) => { w.authCalls.push(['createCustomToken', u]); return 'tok'; } } };
    const p = await D.pairDevice(dd, { uid, token: {} }, { rid, label: 'Tablet' });
    await D.heartbeat(dd, { uid: p.uid, token: { handheld: true, rid } }, { rid });
    return p.uid;
  };
  // the manager revokes a paired handheld (merchantRevokeDevice's own writer; lock-free, as in production)
  w.revokeHandheld = async (rid, deviceUid, uid = 'ownerN1') => D.revokeDevice({ db, resolveBrand, HttpsError, now: () => w.tick(), adminAuth: { updateUser: async () => ({}), revokeRefreshTokens: async () => {} } }, { uid, token: {} }, { rid, uid: deviceUid });
  // the monitor's commit for the catalog's ACTIVE generation: its reducer, in one transaction on its node
  w.observe = async (brandId, { state = 'ok', at = w.tick(), generation } = {}) => {
    const g = generation !== undefined ? generation : (await CF.getActivePointer(fs, brandId)).generation;
    await db.ref(`catalog_integrity/${brandId}`).transaction((cur) => ST.applyActive(cur, { state, findings: [], degradedPairs: [], coverage: state !== 'unavailable', ...(state === 'unavailable' ? { reason: 'oversized_values' } : {}) }, { obs_t: ST.fromMs(at), generation: g }).node);
    return g;
  };
  // a second branch: the merchant's own draft writer is the branch store's createDraft; the admin materializes it
  w.secondBranch = async (brandId, name = 'Norte') => {
    const S = require('../branches/branch-store'); const { draftTokenOf } = require('./_draft-token');
    const r = await S.createDraft(db, { input: { brand_id: brandId, location_name: name, phone: PHONE, hours: H7, prep_default_min: 20 }, opId: `op_${brandId}_${++opn}`, callerUid: 'tbadmin', now: w.tick(), clock: () => w.T });
    assert.ok(r && r.ok === true, `setup — second draft: ${JSON.stringify(r)}`);
    await w.materialize(r.rid, await draftTokenOf(db, r.rid));
    return r.rid;
  };
  // everything one branch needs beyond the brand-level facts
  w.readyBranch = async (rid) => { await w.config(rid); await w.handheld(rid); };
  // a brand ready to activate (every item but routing, which is the world's switch)
  w.readyBrand = async (name, branch) => {
    const c = await w.create(name, branch);
    await w.acceptOwner(c.inviteId);
    await w.materialize(c.rid, c.draftToken);
    await w.publishMenu(c.brandId, c.rid);
    await w.certify(c.brandId);
    await w.readyBranch(c.rid);
    await w.observe(c.brandId);
    return c;
  };
  return w;
}

module.exports = { world, NOW, LOC, H7, PHONE, MAIL, COPY, READY_TIME, clone, quiet, withQueries, verifyIdToken, req };
