'use strict';
// G6 S2 (PLAN-5f-G6-B13-admin-cores r0 §1 D-5 / D-11 + §2, r1 §6 §8, r2 §4 §5, r3 §1; advisor rulings 2026-12-02 / 12-03) — the first
// Sherpa-admin WRITES and their audit, over the faithful in-memory RTDB + Firestore fakes:
//   adminInitConfig · adminSetConfigSection · adminPublishConfig · adminMaterialize · adminSetLocation · adminPreviewMessages (read)
// Every world is built by the REAL writers (createBrandWithDraft, the endpoints themselves, the roster writer, the platform-config
// source writer + generator), every endpoint is called through the REAL wrapper (admin/endpoint.js), and every interleaving runs
// the REAL sweep (admin/audit.js sweepAudit) inside the fake's transaction seam. The sweep's two ordered queries run against the
// real SDK in test/admin-writes.emulator.test.js; here a shim gives the in-memory handle the same three query calls.
// Run: node admin/admin-writes.test.js
const assert = require('assert');
const { fakeRtdb } = require('../test/_fake-rtdb-sdk');
const { makeDb: makeFs } = require('../catalog/firestore-fake');
const S = require('../branches/branch-store');
const R = require('../access/roster');
const SRC = require('../platform-config/source');
const G = require('../platform-config/generate');
const W = require('../whatsapp');
const WI = require('../whatsapp_inbound');
const AUDIT = require('./audit');
const { adminEndpoint } = require('./endpoint');
const READS = require('./brand-reads');
const { createPlatformConfigReader } = require('../platform-config/reader');
const CFGW = require('./config-writes');
const BRW = require('./branch-writes');
const RNW = require('./rename-writes');
const { nameKey } = require('../branches/rid-alloc');
const { checkBrand } = require('../branches/branch-check');
const PREV = require('./preview-messages');
const { getSherpaSettingsCore } = require('../portal/sherpa-settings-core');
const { portalReaders } = require('../branches/readiness-readers');
const F1 = require('../brands/brand-model');
const PRE = require('../tools/identity-preflight-core');

let n = 0; const fails = [];
// a cell that waits on a pause which never comes would let the process drain and exit 0 with cells unrun: an unfinished run is RED
let finished = false;
process.on('exit', (code) => { if (!finished && code === 0) { console.log(`admin-writes: the run ended before its last cell (${n} passed)`); process.exitCode = 1; } });
async function cell(label, fn) { try { await fn(label.split(':')[0]); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label.split(':')[0]}: ${e.message}`); } }

const NOW = 1_800_000_000_000;
const MIN = 60 * 1000;
const DAY = { open: true, start: '11:00', end: '22:00' };
const H7 = { sun: DAY, mon: { open: false }, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY };
const BOUNDS = { min_lat: 13, max_lat: 17, min_lng: -90, max_lng: -83 };
const LOC = { hub: { lat: 15.51, lng: -88.03 }, address_line: 'Blvd 1' };
const CLI = { kind: 'cli', operator: 'tb-operator' };
const TOKENS = { t_admin: { uid: 'tbadmin' }, t_staff: { uid: 'tbstaff' }, t_ownA: { uid: 'ownerAA' },
  t_named: { uid: 'tbadmin', name: ' Daniel R. ', email: 'daniel@tb.example' }, t_mailname: { uid: 'tbadmin', name: 'daniel@tb.example' },
  t_phone: { uid: 'tbadmin', name: '+504 9999-1234' }, t_namephone: { uid: 'tbadmin', name: 'Ana 9999 1234' }, t_digits: { uid: 'tbadmin', name: '2026 12' }, t_shortnum: { uid: 'tbadmin', name: 'Ana 2' },
  t_fullwidth: { uid: 'tbadmin', name: 'Ana +５０４ ９９９９-１２３４' }, t_arabic: { uid: 'tbadmin', name: 'Ana +٥٠٤ ٩٩٩٩-١٢٣٤' }, t_wide: { uid: 'tbadmin', name: ' Ａｎａ Ｒ. ' },
  t_dingbat: { uid: 'tbadmin', name: 'Ana ❺⓿❹ ❾❾❾❾-❶❷❸❹' }, t_dcircled: { uid: 'tbadmin', name: 'Ana ⓹⓵⓸ ⓽⓽⓽⓽-⓵⓶⓷⓸' } };
const verifyIdToken = async (t) => { if (!TOKENS[t]) throw new Error('bad'); return TOKENS[t]; };
const req = (tok, body, method = 'POST') => ({ method, get: (h) => (String(h).toLowerCase() === 'authorization' && tok ? `Bearer ${tok}` : null), body });
const isObjT = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));

// the sweep's two ordered queries on the in-memory handle: orderByChild(c).endAt(x).limitToFirst(n) (RTDB: ascending by the child,
// children without it first — none here). equalTo (the live-orders query) keeps the fake's own implementation.
function withQueries(db) {
  const ref = db.ref; db.queries = [];
  db.ref = (p) => {
    const r = ref(p);
    const byChild = r.orderByChild.bind(r);
    r.orderByKey = () => {   // the admin detail's bounded mappings read (as in admin/admin-reads.test.js)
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
      const api = { ...byChild(child),
        endAt(x) { q.end = x; return api; }, limitToFirst(m) { q.n = m; return api; },
        async once() {
          const all = (await r.once('value')).val() || {};
          const rows = Object.entries(all).filter(([, v]) => v && typeof v[child] === 'number' && v[child] <= q.end).sort((a, b) => a[1][child] - b[1][child] || (a[0] < b[0] ? -1 : 1)).slice(0, q.n);
          db.queries.push({ path: String(p), child, end: q.end, limit: q.n, rows: rows.length });
          return { forEach(fn) { for (const [key, v] of rows) fn({ key, val: () => clone(v) }); } };
        } };
      return api;
    };
    return r;
  };
  return db;
}
// a Firestore handle with a one-shot seam before the next transaction (an interleaving) and a switch that fails every transaction
function mkFs() {
  const fs = makeFs(); const run = fs.runTransaction.bind(fs);
  fs.beforeTxn = null;
  fs.runTransaction = async (fn) => { if (fs.beforeTxn) { const h = fs.beforeTxn; fs.beforeTxn = null; await h(); } return run(fn); };
  return fs;
}
const mk = (init = {}) => withQueries(fakeRtdb({ platform_admins: { tbadmin: true }, platform_config: { service_bounds: BOUNDS }, ...init }, { strict: true }));
const draftIn = (brandId, name) => ({ brand_id: brandId, location_name: name, phone: '+50499990000', hours: H7, prep_default_min: 20 });
const must = (r, what) => { assert.ok(r && r.ok === true, `setup — ${what}: ${JSON.stringify(r)}`); return r; };
let T = NOW;
// G7a A0 composed in: the world runs the owner's REAL id-claim seed (test/_seed-id-claims) before its first create
const ensureSeeded = async (db) => { if ((await db.ref('id_claims_meta/seeded').once('value')).val() == null) await require('../test/_seed-id-claims').seedIdClaims(db); };   // + the name seed (G6 S3): the runbook's order
async function newBrand(db, brandId, name, branch = 'Centro') { await ensureSeeded(db); return must(await S.createBrandWithDraft(db, { brandId, brandName: name, input: draftIn(brandId, branch), opId: `op_${brandId}`, callerUid: 'tbadmin', now: ++T, clock: () => T }), `create ${brandId}`).rid; }
const { draftTokenOf } = require('../test/_draft-token');
// a brand whose first branch is already staged, by the shared writer the CLI runs (no admin call: no audit rows in the world)
async function firstStaged(db, brandId, name) { const rid = await newBrand(db, brandId, name); must(await S.materializeBranch(db, { rid, token: await draftTokenOf(db, rid), location: LOC, now: ++T, clock: () => T }), `materialize ${rid}`); return rid; }
// a brand's SECOND draft: the brand record does not list it until its materialize stages it (the first branch is listed from creation)
async function secondDraft(db, brandId, name = 'Norte') { return must(await S.createDraft(db, { input: draftIn(brandId, name), opId: `op_${brandId}_2`, callerUid: 'tbadmin', now: ++T, clock: () => T }), `second draft ${brandId}`).rid; }
async function owner(db, brandId, uid) { must(await R.mutateRoster({ db, now: () => ++T }, brandId, CLI, { type: 'bootstrap_owner', uid, profile: { name: 'Dueña Uno', email: `${uid}@tb.example` } }), `owner ${uid}`); }

// the endpoints, through the real wrapper. `at` = the server clock of that call; keys are deterministic per world (k1, k2, …)
const EP = Object.fromEntries(Object.values({ ...CFGW.ENDPOINTS, ...BRW.ENDPOINTS, ...RNW.ENDPOINTS, ...PREV.ENDPOINTS, ...READS.ENDPOINTS }).map((e) => [e.name, adminEndpoint(e)]));
function world(init) {
  const db = mk(init); const fs = mkFs(); let k = 0;
  const key = () => `key${String(++k).padStart(17, '0')}`;
  const call = (name, body, at = ++T, tok = 't_admin') => EP[name]({ db, fs, verifyIdToken, now: () => at, newAuditKey: key }, req(tok, body));
  const sweep = (at) => AUDIT.sweepAudit({ db, fs, now: () => at });
  return { db, fs, call, sweep, lastKey: () => `key${String(k).padStart(17, '0')}` };
}
// a branch store as it was at an older commit (the REAL earlier writer, from git) — for worlds an older deploy left behind
function storeAt(sha) {
  const src = require('child_process').execFileSync('git', ['show', `${sha}:xpizza-functions/branches/branch-store.js`], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 26 });
  const Module = require('module'); const file = require('path').join(__dirname, '..', 'branches', `branch-store.at-${sha}.js`);
  const m = new Module(file, module); m.filename = file; m.paths = Module._nodeModulePaths(require('path').dirname(file)); m._compile(src, file);
  return m.exports;
}
const PRE_S3 = '9b4523497';   // the commit S3 sits on: its creator reserves no brand name
const brandsAdmin = async (db, op, apply) => { const out = []; const code = await require('../brands/brands-admin-core').runBrandsAdmin({ rtdb: db, op, apply, nowMs: T, log: (l) => out.push(l) }); return { code, out: JSON.parse(out.join('\n')) }; };
const noInc = (m) => (m && typeof m === 'object' ? Object.fromEntries(Object.entries(m).map(([k, v]) => { const { inc, tok, ...r } = v; return [k, r]; })) : m);   // a reservation without its incarnation stamp / attempt token
const seedNames = async (db) => { const r = await brandsAdmin(db, 'seed-names', true); assert.strictEqual(r.code, 0, `setup — seed-names: ${JSON.stringify(r.out)}`); return r.out; };
const quiet = async (fn) => { const lines = []; const o = console.error; const w = console.warn; console.error = (...a) => lines.push(a.map(String).join(' ')); console.warn = (...a) => lines.push(a.map(String).join(' ')); try { return [await fn(), lines]; } finally { console.error = o; console.warn = w; } };
const month = AUDIT.monthOf(NOW);
const records = (db) => Object.values(db.get(`admin_audit/${month}`) || {});
const outbox = (db) => Object.keys(db.get('admin_audit_outbox') || {});
const recordOf = (db, key) => db.get(`admin_audit/${month}/${key}`);
const sourceOf = async (fs, rid) => { const s = await SRC.sourceRef(fs, rid).get(); return s.exists ? s.data() : null; };
const proofOf = async (fs, key) => { const s = await AUDIT.proofDoc(fs, key).get(); return s.exists ? s.data() : null; };
const COPY = { items_emoji: '🌮', ready_line: 'Pasá por tu pedido cuando gustes', ack_emoji: '🙌' };
const READY = { cold_start_min: 25, has_items_schema: false };
const detail = async (w, brandId) => (await w.call('adminGetBrand', { brand_id: brandId })).body;
const branchOf = async (w, brandId, rid) => (await detail(w, brandId)).branches.find((b) => b.rid === rid);
// a staged branch, materialized through the real endpoint with the token the admin read
async function stagedBranch(w, brandId = 'tb_alfa', name = 'Alfa') {
  const rid = await newBrand(w.db, brandId, name);
  const b = await branchOf(w, brandId, rid);
  const r = await w.call('adminMaterialize', { rid, draft_token: b.draft_token, location: LOC });
  assert.strictEqual(r.status, 200, `setup — materialize ${rid}: ${JSON.stringify(r.body)}`);
  return rid;
}

(async () => {
  // ═══ 1. the wrapper: a writer registers only with its audit, and nothing runs without its intent ═══
  await cell('ADMW-REGISTER: a writer registers only WITH a complete audit spec; a read carries none; the five writers and the preview read are registered as what they are', async (L) => {
    const base = { name: 'adminSetThing', parse: () => ({ ok: true, args: {} }), core: async () => ({ status: 200, body: {} }) };
    const au = { store: 'rtdb', target: () => ({ rid: 'tb_a' }), targetPath: () => 'x', summary: () => ({}) };
    assert.throws(() => adminEndpoint({ ...base, kind: 'write' }), /is a writer/, `🔴 ${L}: no audit spec`);
    for (const miss of ['target', 'targetPath', 'summary']) assert.throws(() => adminEndpoint({ ...base, kind: 'write', audit: { ...au, [miss]: undefined } }), /is a writer/, `🔴 ${L}: an audit spec without ${miss}`);
    assert.throws(() => adminEndpoint({ ...base, kind: 'write', audit: { ...au, store: 'memory' } }), /is a writer/, `🔴 ${L}: an unknown proof store`);
    assert.throws(() => adminEndpoint({ ...base, kind: 'read', audit: au }), /is a read/, `🔴 ${L}: a read with an audit spec`);
    assert.strictEqual(typeof adminEndpoint({ ...base, kind: 'write', audit: au }), 'function', `🔴 ${L}: a complete writer registers`);
    assert.deepStrictEqual(Object.values({ ...CFGW.ENDPOINTS, ...BRW.ENDPOINTS }).map((e) => [e.name, e.kind, e.audit.store]),
      [['adminInitConfig', 'write', 'firestore'], ['adminSetConfigSection', 'write', 'firestore'], ['adminPublishConfig', 'write', 'rtdb'], ['adminMaterialize', 'write', 'rtdb'], ['adminSetLocation', 'write', 'rtdb']], `🔴 ${L}: the writers`);
    assert.deepStrictEqual(Object.values(PREV.ENDPOINTS).map((e) => [e.name, e.kind, e.audit]), [['adminPreviewMessages', 'read', undefined]], `🔴 ${L}: the preview is a read`);
  });

  await cell('ADMW-GATE: every writer answers the gate before anything — no token 401, a non-admin 403 — with no intent, no record and nothing written', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa');
    const before = clone(w.db.root);
    const bodies = { adminInitConfig: { rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY } }, adminSetConfigSection: { rid, section: 'ready_time', value: READY, expected_rev: 1 },
      adminPublishConfig: { rid, expected_rev: 1 }, adminMaterialize: { rid, draft_token: 'd.x.1.1', location: LOC }, adminSetLocation: { rid, expected_version: 1, location: LOC } };
    for (const [name, body] of Object.entries(bodies)) {
      assert.strictEqual((await w.call(name, body, ++T, null)).status, 401, `🔴 ${L}: ${name} without a token`);
      assert.deepStrictEqual(await w.call(name, body, ++T, 't_staff'), { status: 403, body: { error: 'not_authorized' } }, `🔴 ${L}: ${name} for a non-admin`);
      assert.deepStrictEqual(await w.call(name, { ...body, extra: 1 }), { status: 400, body: { error: 'bad_request' } }, `🔴 ${L}: ${name} with an unknown key`);
    }
    assert.deepStrictEqual(clone(w.db.root), before, `🔴 ${L}: nothing written (no intent for a call the gate or the parser refused)`);
    assert.strictEqual(await sourceOf(w.fs, rid), null, `🔴 ${L}: no source`);
  });

  await cell('ADMW-INTENT-FIRST: when the intent cannot be written the core never runs — 503, nothing changed; with the intent written, the core runs', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa');
    const body = { rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY } };
    const real = w.db.ref;
    w.db.ref = (p) => { const r = real(p); if (String(p).startsWith('admin_audit_outbox/')) r.transaction = async () => { throw new Error('down'); }; return r; };
    const [out] = await quiet(() => w.call('adminInitConfig', body));
    assert.deepStrictEqual(out, { status: 503, body: { error: 'unavailable', retryable: true } }, `🔴 ${L}: no intent ⇒ an outage`);
    assert.strictEqual(await sourceOf(w.fs, rid), null, `🔴 ${L}: the core did not run`);
    w.db.ref = real;
    assert.strictEqual((await w.call('adminInitConfig', body)).status, 200, `🔴 ${L}: with its intent the same call commits`);
  });

  // ═══ 2. platform config: init, one section, publish ═══
  await cell('CFG-INIT: the first save creates the source (rewards null, set by the server), publishes it, and leaves ONE committed record, a «last change» for the branch and its brand, and no outbox row', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa');
    assert.deepStrictEqual((await branchOf(w, 'tb_alfa', rid)).config, { whatsapp_copy: null, ready_time: null, source_rev: null, drift: 'unconfigured', published_at: null, published_rev: null, saved_at: null, saved_by: null }, `🔴 ${L}: before — unconfigured, never published`);
    const at = ++T;
    const r = await w.call('adminInitConfig', { rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY } }, at);
    assert.deepStrictEqual(r, { status: 200, body: { ok: true, source_rev: 1, outcome: 'committed' } }, `🔴 ${L}: the reply (and no audit detail in it)`);
    const src = await sourceOf(w.fs, rid);
    assert.deepStrictEqual(src.fields, { whatsapp_copy: COPY, rewards: null, ready_time: READY }, `🔴 ${L}: the source — both sections as sent, rewards null`);
    assert.deepStrictEqual([src.version, src.updated_by, src.updated_at], [1, 'sherpa-admin', at], `🔴 ${L}: version 1, authored by the role (never a uid)`);
    assert.deepStrictEqual((await branchOf(w, 'tb_alfa', rid)).config, { whatsapp_copy: COPY, ready_time: READY, source_rev: 1, drift: 'in_sync', published_at: at, published_rev: 1, saved_at: at, saved_by: null }, `🔴 ${L}: the read — in sync, published at the save`);
    const key = w.lastKey();
    assert.deepStrictEqual(recordOf(w.db, 'key00000000000000001'), { actor_uid: 'tbadmin', op: 'adminInitConfig', target: { rid, brand_id: 'tb_alfa' }, at, outcome: 'committed', new_rev: 1,
      summary: { fields: ['ready_time.cold_start_min', 'ready_time.has_items_schema', 'whatsapp_copy.ack_emoji', 'whatsapp_copy.items_emoji', 'whatsapp_copy.ready_line'] } }, `🔴 ${L}: the record (prior_rev null is not stored by RTDB)`);
    assert.ok(key, L);
    assert.deepStrictEqual(outbox(w.db), [], `🔴 ${L}: the outbox row is gone`);
    assert.deepStrictEqual(await proofOf(w.fs, 'key00000000000000001'), { state: 'proof', prior_rev: null, new_rev: 1 }, `🔴 ${L}: the proof document, written with the source`);
    assert.deepStrictEqual([await AUDIT.lastChange(w.db, 'branch', rid), await AUDIT.lastChange(w.db, 'brand', 'tb_alfa')], [{ at, op: 'adminInitConfig' }, { at, op: 'adminInitConfig' }], `🔴 ${L}: «last change»`);
  });

  await cell('CFG-INIT-REFUSALS: a missing field ⇒ platform_config_invalid naming it, nothing created; a request carrying rewards ⇒ bad_request; a second init ⇒ stale; a rid that is no branch ⇒ not_found — each audited as refused', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa');
    const { ready_line: _drop, ...noLine } = COPY;
    const bad = await w.call('adminInitConfig', { rid, expected_rev: null, value: { whatsapp_copy: noLine, ready_time: READY } });
    assert.deepStrictEqual(bad, { status: 400, body: { error: 'platform_config_invalid', field: 'whatsapp_copy' } }, `🔴 ${L}: an incomplete section`);
    const long = await w.call('adminInitConfig', { rid, expected_rev: null, value: { whatsapp_copy: { ...COPY, ready_line: 'x'.repeat(121) }, ready_time: READY } });
    assert.deepStrictEqual(long, { status: 400, body: { error: 'platform_config_invalid', field: 'whatsapp_copy.ready_line' } }, `🔴 ${L}: the field is named`);
    assert.strictEqual(await sourceOf(w.fs, rid), null, `🔴 ${L}: nothing created`);
    assert.deepStrictEqual((await w.call('adminInitConfig', { rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY, rewards: null } })).body, { error: 'bad_request', field: 'value' }, `🔴 ${L}: rewards is not the admin's to send`);
    assert.deepStrictEqual((await w.call('adminInitConfig', { rid, expected_rev: 1, value: { whatsapp_copy: COPY, ready_time: READY } })).body, { error: 'bad_request', field: 'expected_rev' }, `🔴 ${L}: init takes expected_rev null only`);
    assert.strictEqual((await w.call('adminInitConfig', { rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY } })).status, 200, L);
    assert.deepStrictEqual(await w.call('adminInitConfig', { rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: { ...READY, cold_start_min: 30 } } }), { status: 409, body: { error: 'stale' } }, `🔴 ${L}: init twice`);
    assert.strictEqual((await sourceOf(w.fs, rid)).fields.ready_time.cold_start_min, 25, `🔴 ${L}: the second init changed nothing`);
    assert.deepStrictEqual(await w.call('adminInitConfig', { rid: 'tb_nadie', expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY } }), { status: 404, body: { error: 'not_found' } }, `🔴 ${L}: no such branch`);
    assert.strictEqual(await sourceOf(w.fs, 'tb_nadie'), null, `🔴 ${L}: no source for a rid that is no branch`);
    assert.deepStrictEqual(records(w.db).map((r) => r.outcome).sort(), ['committed', 'refused:not_found', 'refused:platform_config_invalid', 'refused:platform_config_invalid', 'refused:stale'], `🔴 ${L}: one record per attempt that passed the parser`);
    assert.deepStrictEqual(outbox(w.db), [], `🔴 ${L}: no row left`);
  });

  await cell('CFG-SECTION: a section save needs an existing source (init_required, nothing written); then it replaces ONLY that section — the siblings byte-for-byte — bumps the revision, publishes, and refuses a moved revision', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa');
    assert.deepStrictEqual(await w.call('adminSetConfigSection', { rid, section: 'ready_time', value: READY, expected_rev: 1 }), { status: 409, body: { error: 'init_required' } }, `🔴 ${L}: before init`);
    assert.strictEqual(await sourceOf(w.fs, rid), null, `🔴 ${L}: nothing written`);
    // a source whose rewards section is ON (the brand's economics, written by the source writer the owner CLI uses)
    const REWARDS = { earn: { kind: 'points', points_per: 3, per_cents: 1000 }, welcome: 0, goal: 300, redemption: { kind: 'points', reward: 'descuento', rate: { points: 10, per_lempiras: 3 }, exclude: ['bebida_*'] } };
    await SRC.writePlatformSource(w.fs, rid, { whatsapp_copy: COPY, rewards: REWARDS, ready_time: READY }, { expectedVersion: null, by: 'tb-operator', now: ++T });
    const before = await sourceOf(w.fs, rid);
    const at = ++T;
    const r = await w.call('adminSetConfigSection', { rid, section: 'ready_time', value: { cold_start_min: 40, has_items_schema: true }, expected_rev: 1 }, at);
    assert.deepStrictEqual(r, { status: 200, body: { ok: true, source_rev: 2, outcome: 'committed' } }, `🔴 ${L}: the save`);
    const after = await sourceOf(w.fs, rid);
    assert.strictEqual(JSON.stringify(after.fields.whatsapp_copy), JSON.stringify(before.fields.whatsapp_copy), `🔴 ${L}: whatsapp_copy byte-for-byte`);
    assert.strictEqual(JSON.stringify(after.fields.rewards), JSON.stringify(before.fields.rewards), `🔴 ${L}: rewards byte-for-byte`);
    assert.deepStrictEqual([after.fields.ready_time, after.version, after.updated_by], [{ cold_start_min: 40, has_items_schema: true }, 2, 'sherpa-admin'], `🔴 ${L}: the section, the revision`);
    assert.deepStrictEqual((await branchOf(w, 'tb_alfa', rid)).config, { whatsapp_copy: COPY, ready_time: { cold_start_min: 40, has_items_schema: true }, source_rev: 2, drift: 'in_sync', published_at: at, published_rev: 2, saved_at: at, saved_by: null }, `🔴 ${L}: published`);
    assert.deepStrictEqual(await w.call('adminSetConfigSection', { rid, section: 'whatsapp_copy', value: { ...COPY, ack_emoji: '' }, expected_rev: 1 }), { status: 409, body: { error: 'stale' } }, `🔴 ${L}: a moved revision`);
    assert.deepStrictEqual(await w.call('adminSetConfigSection', { rid, section: 'ready_time', value: { cold_start_min: 0, has_items_schema: true }, expected_rev: 2 }), { status: 400, body: { error: 'platform_config_invalid', field: 'ready_time.cold_start_min' } }, `🔴 ${L}: an invalid value`);
    assert.deepStrictEqual((await w.call('adminSetConfigSection', { rid, section: 'rewards', value: REWARDS, expected_rev: 2 })).body, { error: 'bad_request', field: 'section' }, `🔴 ${L}: rewards is not a section here`);
    assert.deepStrictEqual(clone(await sourceOf(w.fs, rid)), clone(after), `🔴 ${L}: the three refusals wrote nothing`);
    const rec = records(w.db).find((x) => x.outcome === 'committed');
    assert.deepStrictEqual([rec.op, rec.prior_rev, rec.new_rev, rec.summary], ['adminSetConfigSection', 1, 2, { fields: ['ready_time.cold_start_min', 'ready_time.has_items_schema'], expected_rev: 1 }], `🔴 ${L}: the record — names and revisions`);
  });

  await cell('CFG-DEFERRED-PUBLISH: a save whose publication fails still stands (committed_publication_deferred, drift behind); «Publicar ahora» then projects it; publish refuses a moved revision and a branch with no source', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa');
    assert.deepStrictEqual(await w.call('adminPublishConfig', { rid, expected_rev: 1 }), { status: 409, body: { error: 'init_required' } }, `🔴 ${L}: nothing to publish`);
    const t0 = ++T;
    assert.strictEqual((await w.call('adminInitConfig', { rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY } }, t0)).status, 200, L);
    const real = w.db.ref; const proj = `restaurants/${rid}/platform_config`;
    w.db.ref = (p) => { const r = real(p); if (String(p) === proj) r.transaction = async () => { throw new Error('down'); }; return r; };
    const ts = ++T;
    const r = await w.call('adminSetConfigSection', { rid, section: 'ready_time', value: { cold_start_min: 35, has_items_schema: false }, expected_rev: 1 }, ts);
    w.db.ref = real;
    assert.deepStrictEqual(r, { status: 200, body: { ok: true, source_rev: 2, outcome: 'committed_publication_deferred' } }, `🔴 ${L}: the save stands, its publication is deferred`);
    assert.deepStrictEqual((await branchOf(w, 'tb_alfa', rid)).config, { whatsapp_copy: COPY, ready_time: { cold_start_min: 35, has_items_schema: false }, source_rev: 2, drift: 'behind', published_at: t0, published_rev: 1, saved_at: ts, saved_by: null }, `🔴 ${L}: the read shows which — behind, last published at the first save`);
    assert.deepStrictEqual(records(w.db).filter((x) => x.op === 'adminSetConfigSection').map((x) => [x.outcome, x.prior_rev, x.new_rev]), [['committed', 1, 2]], `🔴 ${L}: a deferred publication is a COMMITTED change`);
    assert.deepStrictEqual(await w.call('adminPublishConfig', { rid, expected_rev: 1 }), { status: 409, body: { error: 'stale' } }, `🔴 ${L}: publish with the old revision`);
    assert.strictEqual((await branchOf(w, 'tb_alfa', rid)).config.drift, 'behind', `🔴 ${L}: a refused publish projected nothing`);
    const t1 = ++T;
    assert.deepStrictEqual(await w.call('adminPublishConfig', { rid, expected_rev: 2 }, t1), { status: 200, body: { ok: true, source_rev: 2, outcome: 'committed' } }, `🔴 ${L}: «Publicar ahora»`);
    assert.deepStrictEqual((await branchOf(w, 'tb_alfa', rid)).config, { whatsapp_copy: COPY, ready_time: { cold_start_min: 35, has_items_schema: false }, source_rev: 2, drift: 'in_sync', published_at: t1, published_rev: 2, saved_at: ts, saved_by: null }, `🔴 ${L}: in sync, published now (a publish is not a save: saved_at stays)`);
    assert.strictEqual((await sourceOf(w.fs, rid)).version, 2, `🔴 ${L}: publishing never changes the source`);
    assert.deepStrictEqual(records(w.db).filter((x) => x.op === 'adminPublishConfig').map((x) => [x.outcome, x.prior_rev, x.new_rev]).sort(), [['committed', 2, 2], ['refused:init_required', undefined, undefined], ['refused:stale', undefined, undefined]], `🔴 ${L}: every publish attempt is recorded`);
  });

  await cell('CFG-ORPHAN: an init over a projection that has no source (its source was removed by hand) commits the source; an older-or-equal orphan revision is never silently replaced — the publication is deferred and the read says drift', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa');
    await SRC.writePlatformSource(w.fs, rid, { whatsapp_copy: { ...COPY, items_emoji: '🍕' }, rewards: null, ready_time: READY }, { expectedVersion: null, by: 'tb-operator', now: ++T });
    assert.strictEqual((await G.generatePlatformConfig({ fs: w.fs, db: w.db, now: ++T }, rid)).outcome, 'written', L);
    await SRC.sourceRef(w.fs, rid).delete();   // no writer removes a source: the orphan is seeded as the state it is
    assert.strictEqual((await branchOf(w, 'tb_alfa', rid)).config.drift, 'orphan_projection', `🔴 ${L}: the world`);
    const r = await w.call('adminInitConfig', { rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY } });
    assert.deepStrictEqual(r, { status: 200, body: { ok: true, source_rev: 1, outcome: 'committed_publication_deferred' } }, `🔴 ${L}: the source is created; the generator refuses to overwrite a same-revision projection with other fields`);
    const c = (await branchOf(w, 'tb_alfa', rid)).config;
    assert.deepStrictEqual([c.source_rev, c.drift, c.whatsapp_copy], [1, 'drift', COPY], `🔴 ${L}: the read — the new source, and DRIFT (a person resolves the orphan)`);
    assert.strictEqual(w.db.get(`restaurants/${rid}/platform_config/fields/whatsapp_copy/items_emoji`), '🍕', `🔴 ${L}: the projection was not touched`);
  });

  // ═══ 3. the audit: one record per attempt, whoever finishes it ═══
  await cell('AUDIT-SWEEP-COMMITTED: a commit whose record could not be written still answers 200; the row stays and the sweep, two minutes later, writes the committed record from the proof — original actor, time and summary', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa');
    const real = w.db.ref;
    w.db.ref = (p) => { const r = real(p); if (String(p).startsWith('admin_audit/')) r.transaction = async () => { throw new Error('down'); }; return r; };
    const at = ++T;
    const [r, lines] = await quiet(() => w.call('adminInitConfig', { rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY } }, at));
    w.db.ref = real;
    assert.deepStrictEqual(r, { status: 200, body: { ok: true, source_rev: 1, outcome: 'committed' } }, `🔴 ${L}: the answer is the commit's`);
    assert.ok(lines.some((x) => /adminInitConfig: audit record deferred/.test(x)), `🔴 ${L}: logged by name only`);
    assert.deepStrictEqual([records(w.db), outbox(w.db)], [[], ['key00000000000000001']], `🔴 ${L}: no record yet, the row waits`);
    assert.deepStrictEqual(await w.sweep(at + AUDIT.SWEEP_AFTER_MS - 1), { finished: 0, pruned: 0 }, `🔴 ${L}: not before two minutes`);
    assert.deepStrictEqual(await w.sweep(at + AUDIT.SWEEP_AFTER_MS), { finished: 1, pruned: 0 }, `🔴 ${L}: the sweep finishes it`);
    assert.deepStrictEqual(recordOf(w.db, 'key00000000000000001'), { actor_uid: 'tbadmin', op: 'adminInitConfig', target: { rid, brand_id: 'tb_alfa' }, at, outcome: 'committed', new_rev: 1,
      summary: { fields: ['ready_time.cold_start_min', 'ready_time.has_items_schema', 'whatsapp_copy.ack_emoji', 'whatsapp_copy.items_emoji', 'whatsapp_copy.ready_line'] } }, `🔴 ${L}: the same record the wrapper would have written`);
    assert.deepStrictEqual([outbox(w.db), await AUDIT.lastChange(w.db, 'branch', rid)], [[], { at, op: 'adminInitConfig' }], `🔴 ${L}: row gone, «last change» set`);
    assert.deepStrictEqual(await w.sweep(at + 10 * MIN), { finished: 0, pruned: 0 }, `🔴 ${L}: a second sweep finds nothing`);
  });

  await cell('AUDIT-VOID-CONFIG: the sweep closes a stalled config save BEFORE its transaction — the save then refuses audit_voided (503, retryable), the source is untouched, and there is exactly ONE record: refused:not_committed', async (L) => {
    for (const [name, body] of [['adminInitConfig', (rid) => ({ rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY } })],
      ['adminSetConfigSection', (rid) => ({ rid, section: 'ready_time', value: { cold_start_min: 50, has_items_schema: true }, expected_rev: 1 })],
      ['adminPublishConfig', (rid) => ({ rid, expected_rev: 1 })]]) {
      const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa');
      if (name !== 'adminInitConfig') await SRC.writePlatformSource(w.fs, rid, { whatsapp_copy: COPY, rewards: null, ready_time: READY }, { expectedVersion: null, by: 'tb-operator', now: ++T });
      const before = clone(await sourceOf(w.fs, rid)); const projBefore = clone(w.db.get(`restaurants/${rid}/platform_config`));
      const at = ++T; let swept = null;
      const stall = async () => { swept = await w.sweep(at + AUDIT.SWEEP_AFTER_MS); };
      // a save stalls right before its transaction. A publish has no source transaction: it stalls right before its PROJECTION
      // transaction — after every check it makes (Codex #643 P2); the void is found inside that transaction
      const pub = name === 'adminPublishConfig';
      if (pub) w.db.hooks[`restaurants/${rid}/platform_config`] = stall;
      else w.fs.beforeTxn = stall;
      const r = await w.call(name, body(rid), at);
      assert.deepStrictEqual(swept, { finished: 1, pruned: 0 }, `🔴 ${L} ${name}: the sweep closed the attempt`);
      assert.deepStrictEqual(r, { status: 503, body: { error: 'audit_voided', retryable: true } }, `🔴 ${L} ${name}: the stalled save refuses`);
      assert.deepStrictEqual([clone(await sourceOf(w.fs, rid)), clone(w.db.get(`restaurants/${rid}/platform_config`))], [before, pub ? { audit_keys: { [w.lastKey()]: 'void' } } : projBefore], `🔴 ${L} ${name}: neither the source nor the projection changed (a publish: NOTHING projected — the node holds the void alone)`);
      assert.deepStrictEqual(records(w.db).map((x) => [x.op, x.outcome]), [[name, 'refused:not_committed']], `🔴 ${L} ${name}: exactly one record`);
      assert.deepStrictEqual([outbox(w.db), await proofOf(w.fs, w.lastKey())], [[], pub ? null : { state: 'void' }], `🔴 ${L} ${name}: no row; the void stands`);
      assert.strictEqual(await AUDIT.lastChange(w.db, 'branch', rid), null, `🔴 ${L} ${name}: a refusal is not a «last change»`);
    }
  });

  await cell('AUDIT-PROOF-WINS-CONFIG: the sweep that runs AFTER a config save committed (its worker died before answering) finds the proof and records committed — never a void over a commit', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa');
    const real = w.db.ref; const proj = `restaurants/${rid}/platform_config`;
    // the worker dies right after its source transaction: the brand lookup of its publish step throws un-caught by the core
    const at = ++T; let died = false;
    const run = w.fs.runTransaction; w.fs.runTransaction = async (fn) => { const out = await run(fn); if (!died) { died = true; throw new Error('worker died'); } return out; };
    const [r] = await quiet(() => w.call('adminInitConfig', { rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY } }, at));
    w.fs.runTransaction = run; w.db.ref = real;
    assert.deepStrictEqual(r, { status: 503, body: { error: 'unavailable', retryable: true } }, `🔴 ${L}: the caller saw an outage`);
    assert.strictEqual((await sourceOf(w.fs, rid)).version, 1, `🔴 ${L}: but the source committed`);
    assert.deepStrictEqual([records(w.db), outbox(w.db).length, w.db.get(proj)], [[], 1, null], `🔴 ${L}: no record, the row waits, nothing projected`);
    assert.deepStrictEqual(await w.sweep(at + AUDIT.SWEEP_AFTER_MS), { finished: 1, pruned: 0 }, L);
    assert.deepStrictEqual(records(w.db).map((x) => [x.op, x.outcome, x.new_rev, x.actor_uid, x.at]), [['adminInitConfig', 'committed', 1, 'tbadmin', at]], `🔴 ${L}: committed, from the proof`);
    assert.deepStrictEqual(await proofOf(w.fs, w.lastKey()), { state: 'proof', prior_rev: null, new_rev: 1 }, `🔴 ${L}: the proof was not replaced by a void`);
  });

  // ═══ 4. materialize: bound to the draft token; the proof on restaurants/{rid} ═══
  await cell('MAT-TOKEN: materialize needs the draft token the admin read — none ⇒ refused by the writer itself; a draft edited since ⇒ stale_branch, nothing written; the current token ⇒ staged, published, one committed record', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa');
    assert.deepStrictEqual(await S.materializeBranch(w.db, { rid, location: LOC, now: ++T }), { ok: false, error: 'token_required' }, `🔴 ${L}: the shared writer refuses a call with no token (the CLI passes the one it read)`);
    const b = await branchOf(w, 'tb_alfa', rid);
    assert.strictEqual(b.lifecycle, 'draft', L);
    must(await S.updateBranchProfile(w.db, { rid, patch: { prep_default_min: 30 }, expected: b.draft_token, now: ++T, clock: () => T }), 'the merchant edits the draft');
    const before = clone(w.db.get(`restaurants/${rid}`));
    assert.deepStrictEqual(await w.call('adminMaterialize', { rid, draft_token: b.draft_token, location: LOC }), { status: 409, body: { error: 'stale_branch' } }, `🔴 ${L}: the token the admin read is stale`);
    assert.deepStrictEqual([clone(w.db.get(`restaurants/${rid}`)), w.db.get('brand_ops/tb_alfa')], [before, null], `🔴 ${L}: nothing written, the brand lock released`);
    assert.deepStrictEqual(await w.call('adminMaterialize', { rid, draft_token: b.draft_token, location: { hub: { lat: 40, lng: -88 }, address_line: 'Blvd 1' } }), { status: 409, body: { error: 'stale_branch' } }, `🔴 ${L}: stale wins over a bad location (the admin reloads first)`);
    const fresh = (await branchOf(w, 'tb_alfa', rid)).draft_token;
    assert.deepStrictEqual(await w.call('adminMaterialize', { rid, draft_token: fresh, location: { hub: { lat: 40, lng: -88 }, address_line: 'Blvd 1' } }), { status: 409, body: { error: 'out_of_bounds', errors: ['out_of_bounds'] } }, `🔴 ${L}: outside the service bounds`);
    assert.deepStrictEqual(await w.call('adminMaterialize', { rid, draft_token: fresh, location: { hub: { lat: 15.5 }, address_line: '' } }), { status: 400, body: { error: 'bad_location', errors: ['bad_hub', 'bad_address'] } }, `🔴 ${L}: input mistakes`);
    const at = ++T;
    assert.deepStrictEqual(await w.call('adminMaterialize', { rid, draft_token: fresh, location: LOC }, at), { status: 200, body: { ok: true, rid, state: 'staged', outcome: 'committed' } }, `🔴 ${L}: staged`);
    const node = w.db.get(`restaurants/${rid}`);
    assert.deepStrictEqual([node.draft, node.identity.version, node.identity.prep_default_min, node.identity.hub_lat, w.db.get(`brands/tb_alfa/locations/${rid}`)], [undefined, 1, 30, 15.51, 'staged'], `🔴 ${L}: the identity from the edited draft; the brand lists it staged`);
    assert.deepStrictEqual(node.audit_keys, { [w.lastKey()]: { new_rev: 1 } }, `🔴 ${L}: the proof beside the identity, in the same write`);
    assert.strictEqual(node.identity.audit_keys, undefined, `🔴 ${L}: not inside the identity`);
    assert.deepStrictEqual(records(w.db).map((x) => x.outcome).sort(), ['committed', 'refused:bad_location', 'refused:out_of_bounds', 'refused:stale_branch', 'refused:stale_branch'], `🔴 ${L}: one record per attempt`);
    assert.deepStrictEqual(recordOf(w.db, w.lastKey()), { actor_uid: 'tbadmin', op: 'adminMaterialize', target: { rid, brand_id: 'tb_alfa' }, at, outcome: 'committed', new_rev: 1, summary: { fields: ['address_line', 'hub'] } }, `🔴 ${L}: names only — never the address or the coordinates`);
    assert.strictEqual((await branchOf(w, 'tb_alfa', rid)).lifecycle, 'staged', `🔴 ${L}: the read`);
    // a repeat after it is staged answers the same, changes nothing, and is NOT recorded as a second commit
    const proofs = clone(node.audit_keys);
    assert.deepStrictEqual(await w.call('adminMaterialize', { rid, draft_token: fresh, location: LOC }), { status: 200, body: { ok: true, rid, state: 'staged', outcome: 'committed' } }, `🔴 ${L}: a repeat`);
    assert.deepStrictEqual([w.db.get(`restaurants/${rid}/audit_keys`), recordOf(w.db, w.lastKey()).outcome], [proofs, 'refused:already_done'], `🔴 ${L}: no new proof; the repeat's record says it changed nothing`);
  });

  await cell('MAT-VOID: the sweep closes a stalled materialize before its first write — it then refuses audit_voided, the draft is intact, the brand does not list the branch, one record refused:not_committed; a fresh attempt then succeeds', async (L) => {
    const w = world(); await firstStaged(w.db, 'tb_alfa', 'Alfa'); const rid = await secondDraft(w.db, 'tb_alfa');
    const tok = (await branchOf(w, 'tb_alfa', rid)).draft_token;
    const draft = clone(w.db.get(`restaurants/${rid}/draft`));
    const at = ++T; let swept = null;
    w.db.hooks[`restaurants/${rid}`] = async () => { swept = await w.sweep(at + AUDIT.SWEEP_AFTER_MS); };
    const r = await w.call('adminMaterialize', { rid, draft_token: tok, location: LOC }, at);
    const key = w.lastKey();
    assert.deepStrictEqual([swept, r], [{ finished: 1, pruned: 0 }, { status: 503, body: { error: 'audit_voided', retryable: true } }], `🔴 ${L}: closed by the sweep, then refused`);
    assert.deepStrictEqual([clone(w.db.get(`restaurants/${rid}/draft`)), w.db.get(`restaurants/${rid}/identity`), w.db.get(`brands/tb_alfa/locations/${rid}`), w.db.get('brand_ops/tb_alfa')], [draft, null, null, null], `🔴 ${L}: no node changed, the lock released`);
    assert.deepStrictEqual(records(w.db).map((x) => [x.op, x.outcome]), [['adminMaterialize', 'refused:not_committed']], `🔴 ${L}: exactly one record`);
    assert.deepStrictEqual(w.db.get(`restaurants/${rid}/audit_keys`), { [key]: 'void' }, `🔴 ${L}: the void on the first target`);
    assert.strictEqual((await w.call('adminMaterialize', { rid, draft_token: tok, location: LOC })).status, 200, `🔴 ${L}: a new attempt (a new key) materializes — the draft token is unchanged by a void`);
  });

  await cell('MAT-PRE-S2-OP: a materialize the PRE-S2 writer left interrupted (its stored record carries no draft token) is still resumed to the end by today\'s code — before its plan and after it (rule 27)', async (L) => {
    // the pre-S2 writer, as on the base this slice was built on: its source straight from git, compiled next to today's modules
    const src = require('child_process').execFileSync('git', ['show', 'e66054109:xpizza-functions/branches/branch-store.js'], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 26 });
    const Module = require('module'); const file = require('path').join(__dirname, '..', 'branches', 'branch-store.pre-s2.js');
    const m = new Module(file, module); m.filename = file; m.paths = Module._nodeModulePaths(require('path').dirname(file)); m._compile(src, file);
    const OLD = m.exports;
    for (const [why, crashAt, k] of [['before its plan', () => 'brand_ops/tb_alfa', 2], ['after its identity write', (rid) => `restaurants/${rid}`, true]]) {
      const w = world(); await firstStaged(w.db, 'tb_alfa', 'Alfa'); const rid = await secondDraft(w.db, 'tb_alfa');
      w.db.failAfter[crashAt(rid)] = k;
      await assert.rejects(OLD.materializeBranch(w.db, { rid, location: LOC, now: ++T, clock: () => T }), `setup — the old writer dies ${why}`);
      const rec = w.db.get('brand_ops/tb_alfa');
      assert.deepStrictEqual([rec.kind, 'token' in rec.inputs, w.db.get(`brands/tb_alfa/locations/${rid}`)], ['materialize', false, null], `setup — an interrupted token-less record (${why})`);
      T += S.LEASE_MS + 1;
      const r = await S.resumeBranchOp(w.db, { brandId: 'tb_alfa', now: ++T, callId: 'resume_c2', clock: () => T });
      assert.deepStrictEqual([r.ok, w.db.get(`brands/tb_alfa/locations/${rid}`), w.db.get(`restaurants/${rid}/draft`), w.db.get('brand_ops')], [true, 'staged', null, null], `🔴 ${L}: resumed to the end (${why}): ${JSON.stringify(r)}`);
    }
    // a FRESH call still needs the token
    const w = world(); await firstStaged(w.db, 'tb_alfa', 'Alfa'); const rid = await secondDraft(w.db, 'tb_alfa');
    assert.deepStrictEqual(await S.materializeBranch(w.db, { rid, location: LOC, now: ++T, clock: () => T }), { ok: false, error: 'token_required' }, `🔴 ${L}: today's writer never starts a token-less op`);
  });
  await cell('MAT-RESUME: a materialize that died after its first write is COMMITTED (the sweep records it from the proof); a retry while its lease lives is busy; after the lease the retry joins the op with its OWN proof and stages the branch', async (L) => {
    const w = world(); await firstStaged(w.db, 'tb_alfa', 'Alfa'); const rid = await secondDraft(w.db, 'tb_alfa');
    const tok = (await branchOf(w, 'tb_alfa', rid)).draft_token;
    const at = ++T;
    w.db.failAfter[`restaurants/${rid}`] = true;   // the worker dies right after the identity write
    const [r] = await quiet(() => w.call('adminMaterialize', { rid, draft_token: tok, location: LOC }, at));
    const k1 = w.lastKey();
    assert.deepStrictEqual(r, { status: 503, body: { error: 'unavailable', retryable: true } }, `🔴 ${L}: the caller saw an outage`);
    assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity/version`), w.db.get(`brands/tb_alfa/locations/${rid}`), w.db.get(`restaurants/${rid}/audit_keys`)], [1, null, { [k1]: { new_rev: 1 } }], `🔴 ${L}: identity + proof written together; not yet staged`);
    const busy = await w.call('adminMaterialize', { rid, draft_token: tok, location: LOC }, at + 1000);
    assert.deepStrictEqual(busy, { status: 409, body: { error: 'brand_busy', interrupted: false } }, `🔴 ${L}: the first worker's lease still lives`);
    assert.deepStrictEqual(await w.sweep(at + AUDIT.SWEEP_AFTER_MS), { finished: 1, pruned: 0 }, L);
    assert.deepStrictEqual(recordOf(w.db, k1).outcome, 'committed', `🔴 ${L}: the dead attempt is committed, never refused`);
    const t2 = at + S.LEASE_MS + 5 * MIN;
    const again = await w.call('adminMaterialize', { rid, draft_token: tok, location: LOC }, t2);
    const k3 = w.lastKey();
    assert.deepStrictEqual(again, { status: 200, body: { ok: true, rid, state: 'staged', outcome: 'committed' } }, `🔴 ${L}: resumed to the end`);
    assert.deepStrictEqual([w.db.get(`brands/tb_alfa/locations/${rid}`), w.db.get('brand_ops/tb_alfa')], ['staged', null], `🔴 ${L}: staged, lock released`);
    assert.deepStrictEqual(Object.keys(w.db.get(`restaurants/${rid}/audit_keys`)).sort(), [k1, k3].sort(), `🔴 ${L}: the retry wrote its own proof on the first target (the busy attempt wrote none)`);
    assert.deepStrictEqual(records(w.db).map((x) => x.outcome).sort(), ['committed', 'committed', 'refused:brand_busy'], `🔴 ${L}: three attempts, three records`);
  });

  await cell('MAT-JOIN-GATED: an attempt that joins an op after its first write gets no later step without its own proof — the sweep voids it while it stalls, it refuses audit_voided and the brand is NOT staged by it; the op stays LOCKED (the identity is written) until a new admin attempt or the CLI resume finishes it', async (L) => {
    for (const resumeBy of ['admin', 'cli']) {
    const w = world(); await firstStaged(w.db, 'tb_alfa', 'Alfa'); const rid = await secondDraft(w.db, 'tb_alfa');
    const tok = (await branchOf(w, 'tb_alfa', rid)).draft_token;
    const at = ++T;
    w.db.failAfter[`restaurants/${rid}`] = true;
    await quiet(() => w.call('adminMaterialize', { rid, draft_token: tok, location: LOC }, at));
    const t2 = at + S.LEASE_MS + 5 * MIN; let swept = null;
    w.db.hooks[`restaurants/${rid}`] = async () => { swept = await w.sweep(t2 + AUDIT.SWEEP_AFTER_MS); };   // the joining worker stalls before the first target's transaction
    const r = await w.call('adminMaterialize', { rid, draft_token: tok, location: LOC }, t2);
    const k2 = w.lastKey();
    assert.deepStrictEqual(swept, { finished: 2, pruned: 0 }, `🔴 ${L}: the sweep closed both rows (the dead one committed, the stalled one void)`);
    assert.deepStrictEqual(r, { status: 503, body: { error: 'audit_voided', retryable: true } }, `🔴 ${L}: the stalled attempt refuses`);
    assert.strictEqual(w.db.get(`brands/tb_alfa/locations/${rid}`), null, `🔴 ${L}: a voided attempt ran no later step — the brand does not list the branch`);
    assert.deepStrictEqual([w.db.get(`restaurants/${rid}/audit_keys/${k2}`), recordOf(w.db, k2).outcome], ['void', 'refused:not_committed'], `🔴 ${L}: its void and its one record`);
    // the identity IS written (the first attempt's, recorded committed): the op is never released half-way — it stays locked for a resume
    assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity/version`), w.db.get('brand_ops/tb_alfa/kind'), w.db.get('brand_ops/tb_alfa/step')], [1, 'materialize', 'planned'], `🔴 ${L}: identity written, brand not listing it ⇒ the lock is KEPT`);
    const t3 = t2 + S.LEASE_MS + 5 * MIN;
    if (resumeBy === 'admin') {
      assert.deepStrictEqual(await w.call('adminMaterialize', { rid, draft_token: tok, location: LOC }, t3), { status: 200, body: { ok: true, rid, state: 'staged', outcome: 'committed' } }, `🔴 ${L}: a new admin attempt finishes the op`);
      assert.deepStrictEqual([typeof w.db.get(`restaurants/${rid}/audit_keys/${w.lastKey()}`), recordOf(w.db, w.lastKey()).outcome], ['object', 'committed'], `🔴 ${L}: …with its own proof and record`);
    } else {
      const res = await S.resumeBranchOp(w.db, { brandId: 'tb_alfa', now: t3, callId: 'resume_cli', clock: () => t3 });
      assert.deepStrictEqual([res.ok, Object.keys(w.db.get(`restaurants/${rid}/audit_keys`)).length], [true, 2], `🔴 ${L}: the CLI resume completes the committed change — and stamps nothing for the refused attempt: ${JSON.stringify(res)}`);
    }
    assert.deepStrictEqual([w.db.get(`brands/tb_alfa/locations/${rid}`), w.db.get('brand_ops'), w.db.get(`restaurants/${rid}/draft`)], ['staged', null, null], `🔴 ${L} ${resumeBy}: staged, the lock free — never an identity the brand does not list`);
    }
  });

  await cell('MAT-SIBLING-DRAFT: materializing a branch while the brand\'s FIRST branch is still a draft commits, but the brand projection cannot be built yet — committed_publication_deferred and the ONE stale-projection alert, cleared by the publish that follows the sibling\'s materialize', async (L) => {
    const w = world(); const first = await newBrand(w.db, 'tb_alfa', 'Alfa'); const rid = await secondDraft(w.db, 'tb_alfa');
    const [r] = await quiet(async () => w.call('adminMaterialize', { rid, draft_token: (await branchOf(w, 'tb_alfa', rid)).draft_token, location: LOC }));
    assert.deepStrictEqual(r, { status: 200, body: { ok: true, rid, state: 'staged', outcome: 'committed_publication_deferred' } }, `🔴 ${L}: staged; publication deferred`);
    assert.strictEqual((w.db.get('dispatcher_alerts/projection_stale_tb_alfa') || {}).reason, 'refused', `🔴 ${L}: the alert`);
    const r2 = await w.call('adminMaterialize', { rid: first, draft_token: (await branchOf(w, 'tb_alfa', first)).draft_token, location: LOC });
    assert.deepStrictEqual([r2.body.outcome, w.db.get('dispatcher_alerts/projection_stale_tb_alfa')], ['committed', null], `🔴 ${L}: the sibling's materialize publishes and clears the alert`);
  });

  await cell('MAT-STOPPED: a materialize refused at a LATER step, after its identity write, is recorded COMMITTED (its proof is on the first target) — the caller gets the refusal, the audit never says nothing changed', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa');
    const tok = (await branchOf(w, 'tb_alfa', rid)).draft_token;
    // between the identity write and the brand step the brand record comes to list the rid in a state no materialize may overwrite
    // (no writer of this slice retires a branch: the state is seeded as the value it is)
    w.db.hooks['brands/tb_alfa'] = async () => { await w.db.ref(`brands/tb_alfa/locations/${rid}`).set('retired'); };
    const r = await w.call('adminMaterialize', { rid, draft_token: tok, location: LOC });
    const key = w.lastKey();
    assert.deepStrictEqual(r, { status: 409, body: { error: 'membership_conflict' } }, `🔴 ${L}: the refusal of the later step`);
    assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity/version`), w.db.get(`restaurants/${rid}/audit_keys/${key}`)], [1, { new_rev: 1 }], `🔴 ${L}: the identity was written, with the proof`);
    assert.deepStrictEqual([recordOf(w.db, key).outcome, recordOf(w.db, key).new_rev, outbox(w.db)], ['committed', 1, []], `🔴 ${L}: recorded as the commit it is`);
    assert.deepStrictEqual(await AUDIT.lastChange(w.db, 'branch', rid), { at: recordOf(w.db, key).at, op: 'adminMaterialize' }, `🔴 ${L}: and it is the branch's last change`);
  });

  // ═══ 5. set-location: the proof on the identity ═══
  await cell('LOC-SET: a location change through the shared writer — refused while recently active, with a live order, out of bounds or stale; committed with the version bump, the proof in the SAME identity write, and the republished projection', async (L) => {
    const w = world(); const rid = await stagedBranch(w);
    const t0 = w.db.get(`restaurants/${rid}/identity/active_changed_at`);
    const move = { hub: { lat: 15.6, lng: -88.1 }, address_line: 'Avenida 2' };
    assert.deepStrictEqual(await w.call('adminSetLocation', { rid, expected_version: 1, location: move }, t0 + 9 * MIN), { status: 409, body: { error: 'branch_recently_active', errors: ['branch_recently_active'] } }, `🔴 ${L}: within ten minutes of OFF`);
    const later = t0 + 11 * MIN;
    await w.db.ref('orders/o1').set({ restaurant_id: rid, status: 'preparing' });   // a live order (the order writers are not this slice's)
    assert.deepStrictEqual(await w.call('adminSetLocation', { rid, expected_version: 1, location: move }, later), { status: 409, body: { error: 'branch_has_live_orders', errors: ['branch_has_live_orders'] } }, `🔴 ${L}: a live order`);
    await w.db.ref('orders/o1').remove();
    assert.deepStrictEqual(await w.call('adminSetLocation', { rid, expected_version: 1, location: { hub: { lat: 40, lng: -88 } } }, later), { status: 409, body: { error: 'out_of_bounds', errors: ['out_of_bounds'] } }, `🔴 ${L}: out of bounds`);
    assert.deepStrictEqual(await w.call('adminSetLocation', { rid, expected_version: 7, location: move }, later), { status: 409, body: { error: 'stale_branch' } }, `🔴 ${L}: a stale version`);
    assert.deepStrictEqual(await w.call('adminSetLocation', { rid, expected_version: 1, location: { hub: { lat: 15.51, lng: -88.03 } } }, later), { status: 400, body: { error: 'bad_location', errors: ['noop'] } }, `🔴 ${L}: nothing to change`);
    assert.deepStrictEqual(await w.call('adminSetLocation', { rid: 'tb_nadie', expected_version: 1, location: move }, later), { status: 404, body: { error: 'not_found' } }, `🔴 ${L}: no such branch`);
    const idBefore = clone(w.db.get(`restaurants/${rid}/identity`));
    assert.strictEqual(idBefore.audit_keys, undefined, `🔴 ${L}: six refusals left the identity untouched`);
    const r = await w.call('adminSetLocation', { rid, expected_version: 1, location: move }, later + 1);
    const key = w.lastKey();
    assert.deepStrictEqual(r, { status: 200, body: { ok: true, rid, version: 2, outcome: 'committed' } }, `🔴 ${L}: moved`);
    const id = w.db.get(`restaurants/${rid}/identity`);
    assert.deepStrictEqual(id, { ...idBefore, hub_lat: 15.6, hub_lng: -88.1, address_line: 'Avenida 2', version: 2, audit_keys: { [key]: { prior_rev: 1, new_rev: 2 } } }, `🔴 ${L}: the identity — only the location, the version and the proof`);
    assert.deepStrictEqual(recordOf(w.db, key), { actor_uid: 'tbadmin', op: 'adminSetLocation', target: { rid, brand_id: 'tb_alfa' }, at: later + 1, outcome: 'committed', prior_rev: 1, new_rev: 2, summary: { fields: ['hub', 'address_line'].sort(), expected_version: 1 } }, `🔴 ${L}: the record`);
    assert.deepStrictEqual(await AUDIT.lastChange(w.db, 'branch', rid), { at: later + 1, op: 'adminSetLocation' }, `🔴 ${L}: «last change»`);
    // a radius-only change is allowed any time
    assert.deepStrictEqual(await w.call('adminSetLocation', { rid, expected_version: 2, location: { zone_radius_km: 7 } }, later + 2), { status: 200, body: { ok: true, rid, version: 3, outcome: 'committed' } }, `🔴 ${L}: the radius`);
    assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity/zone`), w.db.get(`restaurants/${rid}/identity/delivery_radius_km`)], [{ type: 'circle', radius_km: 7 }, 7], `🔴 ${L}: zone and radius together`);
  });

  await cell('LOC-VOID: the sweep closes a stalled location change before its identity write — audit_voided, the identity keeps its version and fields (plus the void), one record refused:not_committed', async (L) => {
    const w = world(); const rid = await stagedBranch(w);
    const later = w.db.get(`restaurants/${rid}/identity/active_changed_at`) + 11 * MIN;
    const idBefore = clone(w.db.get(`restaurants/${rid}/identity`)); let swept = null;
    w.db.hooks[`restaurants/${rid}/identity`] = async () => { swept = await w.sweep(later + AUDIT.SWEEP_AFTER_MS); };
    const r = await w.call('adminSetLocation', { rid, expected_version: 1, location: { address_line: 'Avenida 2' } }, later);
    const key = w.lastKey();
    assert.deepStrictEqual([swept, r], [{ finished: 1, pruned: 0 }, { status: 503, body: { error: 'audit_voided', retryable: true } }], `🔴 ${L}: closed, then refused`);
    assert.deepStrictEqual(w.db.get(`restaurants/${rid}/identity`), { ...idBefore, audit_keys: { [key]: 'void' } }, `🔴 ${L}: the identity is the same record (version 1) + the void`);
    assert.deepStrictEqual(recordOf(w.db, key).outcome, 'refused:not_committed', `🔴 ${L}: its one record`);
    assert.strictEqual(records(w.db).filter((x) => x.op === 'adminSetLocation').length, 1, `🔴 ${L}: exactly one`);
    // the void bumped no version: the admin's (and a merchant's) open form is not stale
    assert.strictEqual((await w.call('adminSetLocation', { rid, expected_version: 1, location: { address_line: 'Avenida 2' } }, later + 5 * MIN)).status, 200, `🔴 ${L}: a new attempt with the SAME version commits`);
  });

  await cell('LOC-PUBLISH-DEFERRED: a location change whose republish fails still stands — committed_publication_deferred, the identity moved, the record committed, and the ONE stale-projection alert raised for the resync', async (L) => {
    const w = world(); const rid = await stagedBranch(w);
    const later = w.db.get(`restaurants/${rid}/identity/active_changed_at`) + 11 * MIN;
    const real = w.db.ref;
    w.db.ref = (p) => { const r = real(p); if (String(p) === 'public/brands/tb_alfa') r.transaction = async () => { throw new Error('down'); }; return r; };
    const [r] = await quiet(() => w.call('adminSetLocation', { rid, expected_version: 1, location: { address_line: 'Avenida 2' } }, later));
    w.db.ref = real;
    const key = w.lastKey();
    assert.deepStrictEqual(r, { status: 200, body: { ok: true, rid, version: 2, outcome: 'committed_publication_deferred' } }, `🔴 ${L}: the change stands; its publication is deferred`);
    assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity/address_line`), recordOf(w.db, key).outcome], ['Avenida 2', 'committed'], `🔴 ${L}: committed and recorded`);
    const alert = w.db.get('dispatcher_alerts/projection_stale_tb_alfa');
    assert.deepStrictEqual([alert && alert.type, alert && alert.rid, alert && alert.reason], ['projection_stale', rid, 'exception'], `🔴 ${L}: the stale-projection alert`);
  });

  await cell('LOC-IDENTITY-STAYS-CLEAN: the proof on the identity is invisible to everyone else — the next profile edit by the shared writer keeps it, the public brand projection and the merchant\'s settings read never carry it, and 24 h after its record the sweep prunes it with NO version change', async (L) => {
    const w = world(); const rid = await stagedBranch(w); await owner(w.db, 'tb_alfa', 'ownerAA');
    const later = w.db.get(`restaurants/${rid}/identity/active_changed_at`) + 11 * MIN;
    assert.strictEqual((await w.call('adminSetLocation', { rid, expected_version: 1, location: { address_line: 'Avenida 2' } }, later)).status, 200, L);
    const key = w.lastKey();
    must(await S.updateBranchProfile(w.db, { rid, patch: { prep_default_min: 35 }, expected: 2, now: later + 1 }), 'a merchant profile edit after the admin change');
    const id = w.db.get(`restaurants/${rid}/identity`);
    assert.deepStrictEqual([id.version, id.prep_default_min, id.audit_keys], [3, 35, { [key]: { prior_rev: 1, new_rev: 2 } }], `🔴 ${L}: the profile writer kept the proof and bumped its own version`);
    const deepKeys = (v) => (v !== null && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [k, ...deepKeys(x)]) : []);
    assert.ok(!deepKeys(w.db.get('public')).includes('audit_keys'), `🔴 ${L}: the public projection`);
    const settings = await getSherpaSettingsCore({ db: w.db, fs: w.fs, verifyIdToken, now: () => later + 2 }, req('t_ownA', { rid }));
    assert.strictEqual(settings.status, 200, `🔴 ${L}: the merchant read answers: ${JSON.stringify(settings.body).slice(0, 120)}`);
    assert.ok(!deepKeys(settings.body).includes('audit_keys') && !JSON.stringify(settings.body).includes(key), `🔴 ${L}: the merchant's settings read`);
    assert.ok(!deepKeys(await detail(w, 'tb_alfa')).includes('audit_keys'), `🔴 ${L}: the admin detail read`);
    assert.deepStrictEqual(await w.sweep(later + AUDIT.PRUNE_AFTER_MS - 1), { finished: 0, pruned: 1 }, `🔴 ${L}: one millisecond short of 24 h after the location change, only the OLDER materialize proof goes`);
    assert.deepStrictEqual([w.db.get(`restaurants/${rid}/audit_keys`), w.db.get(`restaurants/${rid}/identity/audit_keys`)], [null, { [key]: { prior_rev: 1, new_rev: 2 } }], `🔴 ${L}: the identity's proof is still there`);
    assert.deepStrictEqual(await w.sweep(later + AUDIT.PRUNE_AFTER_MS), { finished: 0, pruned: 1 }, `🔴 ${L}: at 24 h it goes`);
    assert.deepStrictEqual(w.db.get(`restaurants/${rid}/identity`), (() => { const x = { ...id }; delete x.audit_keys; return x; })(), `🔴 ${L}: the identity minus the proof — same version, same fields`);
    assert.strictEqual(w.db.get('admin_audit_done'), null, `🔴 ${L}: the prune list is empty`);
    assert.strictEqual(recordOf(w.db, key).outcome, 'committed', `🔴 ${L}: the record itself stays`);
  });

  // ═══ 6. no personal data, bounded work ═══
  // ═══ Codex #636 fold ═══
  await cell('MAT-CLI-RESUME-BOUND: an op an admin attempt started carries that attempt\'s audit key — the CLI resume of a VOIDED attempt is refused with nothing materialized; of an unvoided one it writes that attempt\'s proof (Codex #636 P1)', async (L) => {
    {
      const w = world(); await firstStaged(w.db, 'tb_alfa', 'Alfa'); const rid = await secondDraft(w.db, 'tb_alfa');
      const tok = (await branchOf(w, 'tb_alfa', rid)).draft_token; const at = ++T;
      w.db.failAfter['brand_ops/tb_alfa'] = 2;   // the worker dies BEFORE its identity transaction (right after its first lease renewal)
      const [r] = await quiet(() => w.call('adminMaterialize', { rid, draft_token: tok, location: LOC }, at));
      const k1 = w.lastKey();
      assert.deepStrictEqual([r.status, w.db.get(`restaurants/${rid}/identity`), w.db.get('brand_ops/tb_alfa/audit_key'), w.db.get('brand_ops/tb_alfa/audit_month')], [503, null, k1, AUDIT.monthOf(at)], `🔴 ${L}: setup — died before the identity; the op record is bound to the attempt (its key and record month)`);
      assert.deepStrictEqual(await w.sweep(at + AUDIT.SWEEP_AFTER_MS), { finished: 1, pruned: 0 }, L);
      assert.deepStrictEqual([recordOf(w.db, k1).outcome, w.db.get(`restaurants/${rid}/audit_keys/${k1}`)], ['refused:not_committed', 'void'], `🔴 ${L}: setup — the sweep voided and recorded the attempt refused`);
      const t2 = at + S.LEASE_MS + 5 * MIN;
      const res = await S.resumeBranchOp(w.db, { brandId: 'tb_alfa', now: t2, callId: 'resume_cli', clock: () => t2 });
      assert.deepStrictEqual(res, { ok: false, error: 'audit_voided' }, `🔴 ${L}: the CLI resume is refused`);
      assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity`), w.db.get(`brands/tb_alfa/locations/${rid}`), w.db.get(`restaurants/${rid}/draft`) != null, w.db.get('brand_ops'), recordOf(w.db, k1).outcome],
        [null, null, true, null, 'refused:not_committed'], `🔴 ${L}: nothing materialized, the draft intact, the lock released, the refusal record true`);
      const again = await S.materializeBranch(w.db, { rid, token: await draftTokenOf(w.db, rid), location: LOC, now: t2 + 1, clock: () => t2 + 1 });
      assert.deepStrictEqual([again.ok, w.db.get(`brands/tb_alfa/locations/${rid}`)], [true, 'staged'], `🔴 ${L}: a NEW CLI materialize (its own op, no binding) still works: ${JSON.stringify(again)}`);
    }
    {
      // Codex #643 P1: the same refused attempt a DAY later — its void has been pruned, its record has not. The resume reads the
      // RECORD: refused, nothing materialized.
      const w = world(); await firstStaged(w.db, 'tb_alfa', 'Alfa'); const rid = await secondDraft(w.db, 'tb_alfa');
      const tok = (await branchOf(w, 'tb_alfa', rid)).draft_token; const at = ++T;
      w.db.failAfter['brand_ops/tb_alfa'] = 2;
      await quiet(() => w.call('adminMaterialize', { rid, draft_token: tok, location: LOC }, at));
      const k1 = w.lastKey();
      await w.sweep(at + AUDIT.SWEEP_AFTER_MS);
      const t2 = at + AUDIT.SWEEP_AFTER_MS + AUDIT.PRUNE_AFTER_MS;
      assert.deepStrictEqual([await w.sweep(t2), w.db.get(`restaurants/${rid}/audit_keys`), w.db.get('admin_audit_done'), recordOf(w.db, k1).outcome, w.db.get('brand_ops/tb_alfa/audit_key')],
        [{ finished: 0, pruned: 1 }, null, null, 'refused:not_committed', k1], `🔴 ${L}: setup — 24 h later the void is pruned; the record and the interrupted op remain`);
      const res = await S.resumeBranchOp(w.db, { brandId: 'tb_alfa', now: t2 + 1, callId: 'resume_cli', clock: () => t2 + 1 });
      assert.deepStrictEqual(res, { ok: false, error: 'audit_voided' }, `🔴 ${L}: the CLI resume is refused from the durable record`);
      assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity`), w.db.get(`brands/tb_alfa/locations/${rid}`), w.db.get(`restaurants/${rid}/draft`) != null, w.db.get('brand_ops'), w.db.get(`restaurants/${rid}/audit_keys`)],
        [null, null, true, null, null], `🔴 ${L}: nothing materialized, the draft intact, the lock released, nothing stamped`);
    }
    {
      // an attempt that COMMITTED its first write and died, resumed after its proof was pruned: finished with no new stamp
      const w = world(); await firstStaged(w.db, 'tb_alfa', 'Alfa'); const rid = await secondDraft(w.db, 'tb_alfa');
      const tok = (await branchOf(w, 'tb_alfa', rid)).draft_token; const at = ++T;
      w.db.failAfter[`restaurants/${rid}`] = true;
      await quiet(() => w.call('adminMaterialize', { rid, draft_token: tok, location: LOC }, at));
      const k1 = w.lastKey();
      await w.sweep(at + AUDIT.SWEEP_AFTER_MS);
      const t2 = at + AUDIT.SWEEP_AFTER_MS + AUDIT.PRUNE_AFTER_MS;
      assert.deepStrictEqual([await w.sweep(t2), recordOf(w.db, k1).outcome, w.db.get(`restaurants/${rid}/audit_keys`), w.db.get(`brands/tb_alfa/locations/${rid}`)], [{ finished: 0, pruned: 1 }, 'committed', null, null], 'setup — committed, proof pruned, not yet staged');
      const res = await S.resumeBranchOp(w.db, { brandId: 'tb_alfa', now: t2 + 1, callId: 'resume_cli', clock: () => t2 + 1 });
      assert.deepStrictEqual([res.ok, w.db.get(`brands/tb_alfa/locations/${rid}`), w.db.get(`restaurants/${rid}/audit_keys`), w.db.get('brand_ops')], [true, 'staged', null, null], `🔴 ${L}: the resume completes the committed op and stamps NO new proof (none would ever be pruned): ${JSON.stringify(res)}`);
    }
    {
      const w = world(); await firstStaged(w.db, 'tb_alfa', 'Alfa'); const rid = await secondDraft(w.db, 'tb_alfa');
      const tok = (await branchOf(w, 'tb_alfa', rid)).draft_token; const at = ++T;
      w.db.failAfter['brand_ops/tb_alfa'] = 2;
      await quiet(() => w.call('adminMaterialize', { rid, draft_token: tok, location: LOC }, at));
      const k1 = w.lastKey();
      const t2 = at + S.LEASE_MS + 5 * MIN;   // (no sweep ran in between: the attempt is neither proved nor voided)
      const res = await S.resumeBranchOp(w.db, { brandId: 'tb_alfa', now: t2, callId: 'resume_cli', clock: () => t2 });
      assert.deepStrictEqual([res.ok, w.db.get(`brands/tb_alfa/locations/${rid}`), w.db.get(`restaurants/${rid}/audit_keys/${k1}`)], [true, 'staged', { new_rev: 1 }], `🔴 ${L}: the resume finishes the op AS that attempt — its proof is written with the identity: ${JSON.stringify(res)}`);
      assert.deepStrictEqual(await w.sweep(t2 + 1), { finished: 1, pruned: 0 }, L);
      assert.deepStrictEqual([recordOf(w.db, k1).outcome, recordOf(w.db, k1).actor_uid], ['committed', 'tbadmin'], `🔴 ${L}: …so the sweep records the admin's attempt committed`);
    }
  });
  await cell('CFG-PUBLISH-PROOF: a publish is committed exactly when its proof is in the projection node, stamped by the projection\'s own transaction — a failed projection is refused and stays refused when a later save publishes a newer revision; one that projected and died is committed even after a newer revision replaced it; a conflict is refused, also when its record write failed (Codex #636 P2-2, #643 P2)', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa');
    assert.strictEqual((await w.call('adminInitConfig', { rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY } })).status, 200, L);
    const real = w.db.ref; const proj = `restaurants/${rid}/platform_config`;
    const down = () => { w.db.ref = (p) => { const r = real(p); if (String(p) === proj) r.transaction = async () => { throw new Error('down'); }; return r; }; };
    const save = async (rev, min) => (await w.call('adminSetConfigSection', { rid, section: 'ready_time', value: { cold_start_min: min, has_items_schema: false }, expected_rev: rev })).body.outcome;
    down();
    assert.strictEqual(await save(1, 35), 'committed_publication_deferred', 'setup — source 2, projection 1');
    const last0 = await AUDIT.lastChange(w.db, 'branch', rid); const at = ++T;
    const [r] = await quiet(() => w.call('adminPublishConfig', { rid, expected_rev: 2 }, at));
    w.db.ref = real;
    const k1 = w.lastKey();
    assert.deepStrictEqual([r.status, w.db.get(`${proj}/audit_keys`), w.db.get(`${proj}/source_version`)], [503, null, 1], `🔴 ${L}: the projection failed — an outage, and NO proof`);
    // …and BEFORE the sweep looks, another save publishes revision 3: revision 2 was never projected by anyone
    assert.strictEqual(await save(2, 36), 'committed', 'setup — a later save publishes revision 3');
    const last1 = await AUDIT.lastChange(w.db, 'branch', rid);
    assert.deepStrictEqual(await w.sweep(at + AUDIT.SWEEP_AFTER_MS), { finished: 1, pruned: 0 }, L);
    assert.deepStrictEqual([recordOf(w.db, k1).outcome, await AUDIT.lastChange(w.db, 'branch', rid), w.db.get(`${proj}/source_version`), w.db.get(`${proj}/audit_keys/${k1}`)], ['refused:not_committed', last1, 3, 'void'],
      `🔴 ${L}: recorded refused although the projection is now PAST its revision; «last change» is the save's; its void is in the node`);
    assert.notDeepStrictEqual(last0, last1, 'premise — the save moved «last change»');
    // the worker dies AFTER its projection commit (the proof is in that same commit), before it answers or records
    const at2 = ++T;
    w.db.failAfter[proj] = true;
    const [r2] = await quiet(() => w.call('adminPublishConfig', { rid, expected_rev: 3 }, at2));
    const k2 = w.lastKey();
    assert.deepStrictEqual([r2.status, w.db.get(`${proj}/audit_keys/${k2}`), outbox(w.db)], [503, { prior_rev: 3, new_rev: 3 }, [k2]], `🔴 ${L}: setup — projected (already at 3: unchanged) and PROVED in one commit; no record yet`);
    assert.strictEqual(await save(3, 37), 'committed', 'setup — a newer revision replaces the projection before the sweep');
    assert.deepStrictEqual([w.db.get(`${proj}/source_version`), w.db.get(`${proj}/audit_keys/${k2}`)], [4, { prior_rev: 3, new_rev: 3 }], `🔴 ${L}: the generator carries the node's audit keys across a newer write`);
    assert.deepStrictEqual(await w.sweep(at2 + AUDIT.SWEEP_AFTER_MS), { finished: 1, pruned: 0 }, L);
    assert.deepStrictEqual([recordOf(w.db, k2).outcome, recordOf(w.db, k2).prior_rev, recordOf(w.db, k2).new_rev], ['committed', 3, 3], `🔴 ${L}: recorded committed at ITS revision although the projection has moved on`);
    // a publish over a projection already at the revision: nothing to write, still this attempt's outcome — committed, proved
    const ok = await w.call('adminPublishConfig', { rid, expected_rev: 4 });
    assert.deepStrictEqual([ok, w.db.get(`${proj}/audit_keys/${w.lastKey()}`), recordOf(w.db, w.lastKey()).outcome], [{ status: 200, body: { ok: true, source_rev: 4, outcome: 'committed' } }, { prior_rev: 4, new_rev: 4 }, 'committed'], `🔴 ${L}: unchanged ⇒ committed`);
    // the reader and the drift check see the projection, never the bookkeeping
    const read = await createPlatformConfigReader().read(w.db, rid);
    assert.deepStrictEqual([read.ok, read.source_version, (await branchOf(w, 'tb_alfa', rid)).config.drift], [true, 4, 'in_sync'], `🔴 ${L}: a projection carrying audit keys reads as before`);
    // FAULT: something other than the generator rewrote the projection at the same revision ⇒ conflict ⇒ REFUSED
    await w.db.ref(`${proj}/fields/ready_time/cold_start_min`).set(99);
    assert.deepStrictEqual(await w.call('adminPublishConfig', { rid, expected_rev: 4 }), { status: 409, body: { error: 'projection_conflict' } }, `🔴 ${L}: a projection conflict`);
    assert.deepStrictEqual([recordOf(w.db, w.lastKey()).outcome, w.db.get(`${proj}/audit_keys/${w.lastKey()}`)], ['refused:projection_conflict', null], `🔴 ${L}: …is recorded refused, with no proof`);
    // …and the same conflict whose RECORD write failed: the sweep finds no proof ⇒ still refused, «last change» untouched
    const last2 = await AUDIT.lastChange(w.db, 'branch', rid); const at3 = ++T;
    w.db.ref = (p) => { const r0 = real(p); if (String(p).startsWith('admin_audit/')) r0.transaction = async () => { throw new Error('down'); }; return r0; };
    const [r3] = await quiet(() => w.call('adminPublishConfig', { rid, expected_rev: 4 }, at3));
    w.db.ref = real;
    const k3 = w.lastKey();
    assert.deepStrictEqual([r3, recordOf(w.db, k3), outbox(w.db)], [{ status: 409, body: { error: 'projection_conflict' } }, null, [k3]], `🔴 ${L}: setup — refused, its record not written`);
    assert.deepStrictEqual(await w.sweep(at3 + AUDIT.SWEEP_AFTER_MS), { finished: 1, pruned: 0 }, L);
    assert.deepStrictEqual([recordOf(w.db, k3).outcome, await AUDIT.lastChange(w.db, 'branch', rid)], ['refused:not_committed', last2], `🔴 ${L}: a refused conflict never becomes committed in the sweep`);
  });
  await cell('CFG-PUBLISHED-REV: the read names the revision the app is running on — published_rev is the projection\'s own source revision (a save whose publication was deferred: source 4, published 3), null while nothing is projected, and null for a node that holds only an audit void', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa'); const proj = `restaurants/${rid}/platform_config`;
    const cfg = async () => { const c = (await branchOf(w, 'tb_alfa', rid)).config; return [c.source_rev, c.published_rev, c.drift]; };
    assert.deepStrictEqual(await cfg(), [null, null, 'unconfigured'], `🔴 ${L}: nothing yet`);
    assert.strictEqual((await w.call('adminInitConfig', { rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY } })).status, 200, L);
    for (const [rev, min] of [[1, 31], [2, 32]]) assert.strictEqual((await w.call('adminSetConfigSection', { rid, section: 'ready_time', value: { cold_start_min: min, has_items_schema: false }, expected_rev: rev })).status, 200, L);
    assert.deepStrictEqual(await cfg(), [3, 3, 'in_sync'], `🔴 ${L}: revision 3 published`);
    const real = w.db.ref;
    w.db.ref = (p) => { const r = real(p); if (String(p) === proj) r.transaction = async () => { throw new Error('down'); }; return r; };
    const r = await w.call('adminSetConfigSection', { rid, section: 'ready_time', value: { cold_start_min: 34, has_items_schema: false }, expected_rev: 3 });
    w.db.ref = real;
    assert.deepStrictEqual([r.body, await cfg()], [{ ok: true, source_rev: 4, outcome: 'committed_publication_deferred' }, [4, 3, 'behind']], `🔴 ${L}: saved 4, the app still runs 3`);
    assert.deepStrictEqual([(await w.call('adminPublishConfig', { rid, expected_rev: 4 })).status, await cfg()], [200, [4, 4, 'in_sync']], `🔴 ${L}: published — 4`);
    // never projected, then a node holding only a void: no revision
    const w2 = world(); const rid2 = await newBrand(w2.db, 'tb_alfa', 'Alfa'); const proj2 = `restaurants/${rid2}/platform_config`;
    await SRC.writePlatformSource(w2.fs, rid2, { whatsapp_copy: COPY, rewards: null, ready_time: READY }, { expectedVersion: null, by: 'tb-operator', now: ++T });
    const cfg2 = async () => { const c = (await branchOf(w2, 'tb_alfa', rid2)).config; return [c.source_rev, c.published_rev, c.published_at, c.drift]; };
    assert.deepStrictEqual(await cfg2(), [1, null, null, 'not_projected'], `🔴 ${L}: a source, never projected`);
    const at = ++T;
    w2.db.hooks[proj2] = async () => { await w2.sweep(at + AUDIT.SWEEP_AFTER_MS); };
    assert.strictEqual((await w2.call('adminPublishConfig', { rid: rid2, expected_rev: 1 }, at)).status, 503, L);
    assert.deepStrictEqual([Object.keys(w2.db.get(proj2)), await cfg2()], [['audit_keys'], [1, null, null, 'not_projected']], `🔴 ${L}: a void-only node is no projection`);
  });
  await cell('CFG-PUBLISH-FENCED: the sweep\'s void is read INSIDE the projection transaction — a publish paused after all its checks, closed by the sweep, projects NOTHING (existing projection: untouched at its revision; no projection yet: still none for every reader); a source that moved since the publish read it is refused with nothing projected; the void is pruned a day later (Codex #643 P2)', async (L) => {
    {
      const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa'); const proj = `restaurants/${rid}/platform_config`;
      assert.strictEqual((await w.call('adminInitConfig', { rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY } })).status, 200, L);
      const real = w.db.ref;
      w.db.ref = (p) => { const r = real(p); if (String(p) === proj) r.transaction = async () => { throw new Error('down'); }; return r; };
      await w.call('adminSetConfigSection', { rid, section: 'ready_time', value: { cold_start_min: 35, has_items_schema: false }, expected_rev: 1 });
      w.db.ref = real;
      const before = clone(w.db.get(proj)); const at = ++T; let swept = null;
      assert.strictEqual(before.source_version, 1, 'setup — source 2, projection 1');
      w.db.hooks[proj] = async () => { swept = await w.sweep(at + AUDIT.SWEEP_AFTER_MS); };   // paused between the checks and the projection
      const r = await w.call('adminPublishConfig', { rid, expected_rev: 2 }, at);
      const k = w.lastKey();
      assert.deepStrictEqual([swept, r], [{ finished: 1, pruned: 0 }, { status: 503, body: { error: 'audit_voided', retryable: true } }], `🔴 ${L}: closed by the sweep, then refused`);
      assert.deepStrictEqual(clone(w.db.get(proj)), { ...before, audit_keys: { [k]: 'void' } }, `🔴 ${L}: the projection is still revision 1, byte for byte — only the void was added`);
      assert.deepStrictEqual([records(w.db).filter((x) => x.op === 'adminPublishConfig').map((x) => x.outcome), (await branchOf(w, 'tb_alfa', rid)).config.drift], [['refused:not_committed'], 'behind'], `🔴 ${L}: ONE record, refused — and it is true`);
      assert.deepStrictEqual(await w.call('adminPublishConfig', { rid, expected_rev: 2 }), { status: 200, body: { ok: true, source_rev: 2, outcome: 'committed' } }, `🔴 ${L}: a new attempt publishes`);
      assert.deepStrictEqual([w.db.get(`${proj}/source_version`), w.db.get(`${proj}/audit_keys/${k}`), w.db.get(`${proj}/audit_keys/${w.lastKey()}`)], [2, 'void', { prior_rev: 2, new_rev: 2 }], `🔴 ${L}: …the earlier void is kept through the write, and the new attempt's proof is in the SAME node (one commit with its projection)`);
      // the source moves between the publish's read and the generator's: nothing is projected by this attempt
      const realRead = SRC.readPlatformSource; let n = 0;
      SRC.readPlatformSource = async (...a) => { const v = await realRead(...a); n += 1; if (n === 1) await SRC.mergePlatformSection(w.fs, rid, 'ready_time', { cold_start_min: 41, has_items_schema: false }, { expectedVersion: 2, by: 'tb-operator', now: ++T }); return v; };
      const moved = await w.call('adminPublishConfig', { rid, expected_rev: 2 });
      SRC.readPlatformSource = realRead;
      assert.deepStrictEqual([moved, w.db.get(`${proj}/source_version`), w.db.get(`${proj}/audit_keys/${w.lastKey()}`), recordOf(w.db, w.lastKey()).outcome], [{ status: 409, body: { error: 'stale' } }, 2, null, 'refused:stale'], `🔴 ${L}: a moved source ⇒ stale, the projection untouched, no proof`);
      await w.sweep(T + AUDIT.PRUNE_AFTER_MS + AUDIT.SWEEP_AFTER_MS + 1);
      assert.deepStrictEqual([w.db.get(`${proj}/audit_keys`), w.db.get(`${proj}/source_version`)], [null, 2], `🔴 ${L}: voids and proofs are pruned from the projection node; the projection stays`);
    }
    {
      const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa'); const proj = `restaurants/${rid}/platform_config`;
      await SRC.writePlatformSource(w.fs, rid, { whatsapp_copy: COPY, rewards: null, ready_time: READY }, { expectedVersion: null, by: 'tb-operator', now: ++T });
      const at = ++T; let swept = null;
      w.db.hooks[proj] = async () => { swept = await w.sweep(at + AUDIT.SWEEP_AFTER_MS); };
      const r = await w.call('adminPublishConfig', { rid, expected_rev: 1 }, at);
      const k = w.lastKey();
      assert.deepStrictEqual([swept, r, clone(w.db.get(proj))], [{ finished: 1, pruned: 0 }, { status: 503, body: { error: 'audit_voided', retryable: true } }, { audit_keys: { [k]: 'void' } }], `🔴 ${L}: no projection yet — the void lands anyway and nothing is projected`);
      const c = (await branchOf(w, 'tb_alfa', rid)).config;
      assert.deepStrictEqual([await createPlatformConfigReader().read(w.db, rid), c.drift, c.published_at, (await require('../platform-config/drift').checkDrift({ fs: w.fs, db: w.db }, rid)).state],
        [{ ok: false, reason: 'absent' }, 'not_projected', null, 'not_projected'], `🔴 ${L}: for every reader there is still NO projection (never «unavailable», never drift)`);
      const out = {}; const kept = G.projectionUpdater({ schema_version: 1, source_version: 1, generated_at: 5, fields: {} }, out)(clone(w.db.get(proj)));
      assert.deepStrictEqual([out.outcome, kept.audit_keys], ['written', { [k]: 'void' }], `🔴 ${L}: ANY generator run (a save's, the CLI's) writes over it as over nothing and keeps the void`);
      assert.strictEqual((await w.call('adminPublishConfig', { rid, expected_rev: 1 })).status, 200, `🔴 ${L}: a new attempt publishes the first projection`);
      await w.sweep(T + AUDIT.PRUNE_AFTER_MS + AUDIT.SWEEP_AFTER_MS + 1);
      assert.deepStrictEqual([w.db.get(`${proj}/audit_keys`), w.db.get(`${proj}/source_version`)], [null, 1], `🔴 ${L}: pruned`);
    }
    {
      // a void that was the node's ONLY content goes with its prune: the node is absent again
      const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa'); const proj = `restaurants/${rid}/platform_config`;
      await SRC.writePlatformSource(w.fs, rid, { whatsapp_copy: COPY, rewards: null, ready_time: READY }, { expectedVersion: null, by: 'tb-operator', now: ++T });
      const real = w.db.ref; const at = ++T;
      w.db.ref = (p) => { const r = real(p); if (String(p) === proj) r.transaction = async () => { throw new Error('down'); }; return r; };
      await quiet(() => w.call('adminPublishConfig', { rid, expected_rev: 1 }, at));
      w.db.ref = real;
      await w.sweep(at + AUDIT.SWEEP_AFTER_MS);
      assert.deepStrictEqual(w.db.get(proj), { audit_keys: { [w.lastKey()]: 'void' } }, 'setup — the void alone');
      await w.sweep(at + AUDIT.SWEEP_AFTER_MS + AUDIT.PRUNE_AFTER_MS);
      assert.strictEqual(w.db.get(proj), null, `🔴 ${L}: nothing left behind`);
    }
  });
  await cell('MAT-HOUSEKEEPING: an audit void that lands on the identity between a materialize\'s identity write and its retry does not strand the op — the retry stages the branch and the void is kept (Codex #636 P2-3)', async (L) => {
    const w = world(); await firstStaged(w.db, 'tb_alfa', 'Alfa'); const rid = await secondDraft(w.db, 'tb_alfa');
    const tok = (await branchOf(w, 'tb_alfa', rid)).draft_token; const at = ++T;
    w.db.failAfter[`restaurants/${rid}`] = true;   // materialize dies right after its identity write
    await quiet(() => w.call('adminMaterialize', { rid, draft_token: tok, location: LOC }, at));
    assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity/version`), w.db.get(`brands/tb_alfa/locations/${rid}`)], [1, null], 'setup — identity written, not yet staged');
    w.db.hooks[`restaurants/${rid}/identity`] = async () => { throw new Error('down'); };   // a set-location attempt dies before its identity transaction
    const at2 = at + 11 * MIN;
    const [r2] = await quiet(() => w.call('adminSetLocation', { rid, expected_version: 1, location: { zone_radius_km: 6 } }, at2));
    const k2 = w.lastKey();
    assert.strictEqual(r2.status, 503, `setup — the location attempt was interrupted: ${JSON.stringify(r2.body)}`);
    await w.sweep(at2 + AUDIT.SWEEP_AFTER_MS);
    assert.strictEqual(w.db.get(`restaurants/${rid}/identity/audit_keys/${k2}`), 'void', 'setup — the sweep left a void ON the identity');
    const t3 = at + S.LEASE_MS + 30 * MIN;
    const again = await w.call('adminMaterialize', { rid, draft_token: tok, location: LOC }, t3);
    assert.deepStrictEqual(again, { status: 200, body: { ok: true, rid, state: 'staged', outcome: 'committed' } }, `🔴 ${L}: the retry stages the branch (never identity_conflict)`);
    assert.deepStrictEqual([w.db.get(`brands/tb_alfa/locations/${rid}`), w.db.get(`restaurants/${rid}/identity/version`), w.db.get(`restaurants/${rid}/identity/audit_keys/${k2}`), w.db.get('brand_ops'), w.db.get(`dispatcher_alerts/branch_identity_conflict_${rid}`)],
      ['staged', 1, 'void', null, null], `🔴 ${L}: staged, identity untouched, the void still there, no lock, no conflict alert`);
  });
  await cell('LOC-ABSENT: a location change for a rid with no identity is refused 404 BEFORE any intent — so no attempt can be swept «refused» against an absent identity and commit later (Codex #636 P2-4)', async (L) => {
    const w = world(); await firstStaged(w.db, 'tb_alfa', 'Alfa'); const rid = await secondDraft(w.db, 'tb_alfa');
    const before = JSON.stringify(w.db.get(''));
    assert.deepStrictEqual(await w.call('adminSetLocation', { rid, expected_version: 1, location: { zone_radius_km: 6 } }), { status: 404, body: { error: 'not_found' } }, `🔴 ${L}: a draft has no identity`);
    assert.deepStrictEqual(await w.call('adminSetLocation', { rid: 'tb_nadie', expected_version: 1, location: { zone_radius_km: 6 } }), { status: 404, body: { error: 'not_found' } }, `🔴 ${L}: an unknown rid`);
    assert.strictEqual(JSON.stringify(w.db.get('')), before, `🔴 ${L}: no intent, no record, nothing written`);
    // Codex's interleaving can no longer start: the identity appears later (materialize), and the old request left nothing that could commit
    const tok = (await branchOf(w, 'tb_alfa', rid)).draft_token;
    assert.strictEqual((await w.call('adminMaterialize', { rid, draft_token: tok, location: LOC })).status, 200, L);
    const t0 = w.db.get(`restaurants/${rid}/identity/active_changed_at`);
    const ok = await w.call('adminSetLocation', { rid, expected_version: 1, location: { zone_radius_km: 6 } }, t0 + 11 * MIN);
    assert.deepStrictEqual([ok.status, ok.body.version, recordOf(w.db, w.lastKey()).outcome], [200, 2, 'committed'], `🔴 ${L}: with the identity present the change is made and recorded: ${JSON.stringify(ok.body)}`);
  });
  await cell('LOC-PREFLIGHT: an identity the audited writers produced (a proof and a void on it) passes the release preflight — audit_keys is a declared server-internal key (Codex #636 P2-5)', async (L) => {
    const w = world(); const rid = await stagedBranch(w);
    const t0 = w.db.get(`restaurants/${rid}/identity/active_changed_at`);
    const clean = PRE.preflight({ restaurants: w.db.get('restaurants'), writesEnabled: false, dispatchSources: [] });
    assert.strictEqual((await w.call('adminSetLocation', { rid, expected_version: 1, location: { zone_radius_km: 6 } }, t0 + 11 * MIN)).status, 200, L);
    assert.ok(isObjT(w.db.get(`restaurants/${rid}/identity/audit_keys/${w.lastKey()}`)), 'setup — the proof is on the identity');
    const after = PRE.preflight({ restaurants: w.db.get('restaurants'), writesEnabled: false, dispatchSources: [] });
    assert.deepStrictEqual(after.findings, clean.findings, `🔴 ${L}: the same findings as before the audited write: ${JSON.stringify(after.findings)}`);
    assert.ok(!JSON.stringify(after.findings).includes('audit_keys'), `🔴 ${L}: audit_keys is never an unknown key`);
  });
  await cell('AUDIT-PRUNE-FROM-DONE: the proof / void is pruned 24 h after the RECORD was written, not after the intent — a record finished after a long outage keeps it a full day (Codex #636 P3)', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa'); const at = ++T;
    w.fs.beforeTxn = async () => { throw new Error('down'); };
    await quiet(() => w.call('adminInitConfig', { rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY } }, at));
    const k1 = w.lastKey(); const late = at + 25 * 60 * MIN;   // the audit sweep was out for 25 hours
    assert.deepStrictEqual(await w.sweep(late), { finished: 1, pruned: 0 }, `🔴 ${L}: the record is finished and its marker is NOT pruned in the same pass`);
    assert.deepStrictEqual([w.db.get(`admin_audit_done/${k1}/at`), w.db.get(`admin_audit_done/${k1}/done_at`), (await proofOf(w.fs, k1)).state], [at, late, 'void'], `🔴 ${L}: the completion time is its own field`);
    assert.deepStrictEqual(await w.sweep(late + AUDIT.PRUNE_AFTER_MS - 1), { finished: 0, pruned: 0 }, `🔴 ${L}: one millisecond short of a day after completion`);
    assert.deepStrictEqual([await w.sweep(late + AUDIT.PRUNE_AFTER_MS), await proofOf(w.fs, k1), w.db.get('admin_audit_done')], [{ finished: 0, pruned: 1 }, null, null], `🔴 ${L}: pruned a day after completion`);
  });
  await cell('CFG-SAVED-BY: the config read shows when the current version was saved and by whom — the admin\'s display name from the verified token, stamped in the save\'s own transaction; never an email or a uid; no name ⇒ null', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa');
    assert.deepStrictEqual([(await branchOf(w, 'tb_alfa', rid)).config.saved_at, (await branchOf(w, 'tb_alfa', rid)).config.saved_by], [null, null], `🔴 ${L}: nothing saved yet`);
    const t1 = ++T;
    assert.strictEqual((await w.call('adminInitConfig', { rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY } }, t1, 't_named')).status, 200, L);
    let c = (await branchOf(w, 'tb_alfa', rid)).config;
    assert.deepStrictEqual([c.source_rev, c.saved_at, c.saved_by], [1, t1, 'Daniel R.'], `🔴 ${L}: version 1, saved at the server's time by the token's name`);
    const doc = await sourceOf(w.fs, rid);
    assert.deepStrictEqual([doc.updated_at, doc.updated_by, doc.updated_by_name], [t1, 'sherpa-admin', 'Daniel R.'], `🔴 ${L}: stamped in the source document itself (the save's transaction)`);
    assert.ok(!/tb\.example|tbadmin/.test(JSON.stringify(doc)) && !/tb\.example|tbadmin/.test(JSON.stringify(c)), `🔴 ${L}: no email, no uid — in the document or in the read`);
    const t2 = ++T;
    assert.strictEqual((await w.call('adminSetConfigSection', { rid, section: 'ready_time', value: { cold_start_min: 35, has_items_schema: false }, expected_rev: 1 }, t2, 't_admin')).status, 200, L);
    c = (await branchOf(w, 'tb_alfa', rid)).config;
    assert.deepStrictEqual([c.source_rev, c.saved_at, c.saved_by], [2, t2, null], `🔴 ${L}: an account with no display name ⇒ null (the screen prints «Sherpa»), and the earlier name is not carried over`);
    const t3 = ++T;
    assert.strictEqual((await w.call('adminSetConfigSection', { rid, section: 'ready_time', value: { cold_start_min: 40, has_items_schema: false }, expected_rev: 2 }, t3, 't_mailname')).status, 200, L);
    c = (await branchOf(w, 'tb_alfa', rid)).config;
    assert.deepStrictEqual([c.saved_at, c.saved_by, (await sourceOf(w.fs, rid)).updated_by_name], [t3, null, null], `🔴 ${L}: a «name» that is an email address is not a name`);
    // a phone number is not a name (Codex #643 P2): through the REAL writer, nothing of it is stored or returned
    let rev = 3;
    for (const tok of ['t_phone', 't_namephone', 't_digits', 't_fullwidth', 't_arabic', 't_dingbat', 't_dcircled']) {   // (fullwidth and Arabic-Indic digits: Codex #659)
      const t4 = ++T;
      assert.strictEqual((await w.call('adminSetConfigSection', { rid, section: 'ready_time', value: { cold_start_min: 40 + rev, has_items_schema: false }, expected_rev: rev }, t4, tok)).status, 200, L);
      rev += 1; c = (await branchOf(w, 'tb_alfa', rid)).config;
      const stored = JSON.stringify(await sourceOf(w.fs, rid));
      assert.deepStrictEqual([c.saved_at, c.saved_by, (await sourceOf(w.fs, rid)).updated_by_name, /9999|1234|2026|９９９９|١٢٣٤|٩٩٩٩|❾|⓽/.test(stored + JSON.stringify(c))], [t4, null, null, false], `🔴 ${L}: ${tok} — a «name» carrying a phone number, or no letter, is not a name; no digit of it is stored`);
    }
    assert.strictEqual((await w.call('adminSetConfigSection', { rid, section: 'ready_time', value: { cold_start_min: 59, has_items_schema: false }, expected_rev: rev }, ++T, 't_shortnum')).status, 200, L);
    assert.strictEqual((await branchOf(w, 'tb_alfa', rid)).config.saved_by, 'Ana 2', `🔴 ${L}: a name with a short number is still a name`);
    assert.strictEqual((await w.call('adminSetConfigSection', { rid, section: 'ready_time', value: { cold_start_min: 58, has_items_schema: false }, expected_rev: rev + 1 }, ++T, 't_wide')).status, 200, L);
    assert.deepStrictEqual([(await branchOf(w, 'tb_alfa', rid)).config.saved_by, (await sourceOf(w.fs, rid)).updated_by_name], ['Ana R.', 'Ana R.'], `🔴 ${L}: the NORMALIZED form is what is stored and shown`);
    assert.ok(!JSON.stringify(w.db.get('admin_audit')).includes('Daniel'), `🔴 ${L}: the audit records carry no name`);
  });
  await cell('FOUNDING: the brand record names its founding branch (written once, at creation) and the detail read marks it — not creation order, not list position; it holds through materialize and is gone at the first activation', async (L) => {
    const w = world();
    const zeta = await newBrand(w.db, 'tb_marca', 'Marca', 'Zeta');        // created with the brand
    const alfa = await secondDraft(w.db, 'tb_marca', 'Alfa');              // created later, sorts FIRST
    const marks = async () => (await detail(w, 'tb_marca')).branches.map((b) => [b.rid, b.lifecycle, b.is_founding]);
    assert.deepStrictEqual([w.db.get('brands/tb_marca/founding_rid'), await marks()], [zeta, [[alfa, 'draft', false], [zeta, 'draft', true]]], `🔴 ${L}: Zeta is founding although Alfa lists first`);
    for (const rid of [zeta, alfa]) assert.strictEqual((await w.call('adminMaterialize', { rid, draft_token: (await branchOf(w, 'tb_marca', rid)).draft_token, location: LOC })).status, 200, `setup — materialize ${rid}`);
    assert.deepStrictEqual([w.db.get('brands/tb_marca/founding_rid'), await marks()], [zeta, [[alfa, 'staged', false], [zeta, 'staged', true]]], `🔴 ${L}: still Zeta once both are materialized`);
    // immutable: no writer may set it later or change it; only the first activation removes it
    const rec = w.db.get('brands/tb_marca');
    assert.ok(F1.validateBrand('tb_marca', rec, rec).ok, `${L}: PREMISE — the stored record is valid against itself`);
    assert.ok(!F1.validateBrand('tb_marca', { ...rec, founding_rid: alfa }, rec).ok, `🔴 ${L}: changed`);
    const bare = { ...rec }; delete bare.founding_rid;
    assert.ok(!F1.validateBrand('tb_marca', bare, rec).ok && !F1.validateBrand('tb_marca', rec, bare).ok, `🔴 ${L}: removed while never activated / set later`);
    assert.ok(!F1.validateBrand('tb_marca', { ...rec, founding_rid: 'no es un id' }).ok && !F1.validateBrand('tb_marca', { ...rec, activation: { state: 'on', since: 1 } }).ok, `🔴 ${L}: a malformed one / one on an activated brand`);
    // the first activation
    await owner(w.db, 'tb_marca', 'ownerMM');
    await w.db.ref(`restaurants/${zeta}/handhelds/h1`).set({ kind: 'handheld', last_seen: T });
    await w.db.ref('menus/tb_marca').set({ published: true });
    const act = await S.activateBrand(w.db, { brandId: 'tb_marca', open: [zeta], now: ++T, clock: () => T, readers: portalReaders(w.db, 'tb_marca') });
    assert.strictEqual(act.ok, true, `🔴 ${L}: the first activation of a brand carrying the marker SUCCEEDS (the marker is removed in the activation's own write): ${JSON.stringify(act)}`);
    assert.deepStrictEqual([w.db.get('brands/tb_marca/founding_rid'), (await marks()).map((m) => m[2])], [null, [false, false]], `🔴 ${L}: gone at the first activation`);
    // the owner's read-only count (brands-admin status): a brand the PRE-S2 writer created (the real one, from git) is off and unmarked
    const status = async () => { const out = []; await require('../brands/brands-admin-core').runBrandsAdmin({ rtdb: w.db, op: 'status', apply: false, nowMs: T, log: (l) => out.push(l) }); return JSON.parse(out.join('\n')).founding_unmarked; };
    assert.strictEqual(await status(), 0, `🔴 ${L}: an activated brand and no other — nothing unmarked`);
    const src = require('child_process').execFileSync('git', ['show', 'e66054109:xpizza-functions/branches/branch-store.js'], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 26 });
    const Module = require('module'); const file = require('path').join(__dirname, '..', 'branches', 'branch-store.pre-s2b.js');
    const m = new Module(file, module); m.filename = file; m.paths = Module._nodeModulePaths(require('path').dirname(file)); m._compile(src, file);
    must(await m.exports.createBrandWithDraft(w.db, { brandId: 'tb_vieja', brandName: 'Vieja', input: draftIn('tb_vieja', 'Casa'), opId: 'op_v', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'pre-S2 brand');
    await newBrand(w.db, 'tb_nueva', 'Nueva');
    assert.deepStrictEqual([w.db.get('brands/tb_vieja/founding_rid'), await status(), (await detail(w, 'tb_vieja')).branches.map((b) => b.is_founding)], [null, 1, [false]], `🔴 ${L}: the count names how many OFF brands carry no marker (the pre-S2 one; not the new one) — and nothing is guessed for it`);
    must(await S.deactivateBrand(w.db, { brandId: 'tb_marca', now: ++T, clock: () => T }), 'deactivate');
    assert.strictEqual(await status(), 2, `🔴 ${L}: a brand turned off after its activation counts too — the record cannot tell it from a never-activated one`);
    assert.deepStrictEqual([w.db.get('brands/tb_marca/founding_rid'), (await marks()).map((m) => m[2])], [null, [false, false]], `🔴 ${L}: …and it does not come back when the brand is turned off again`);
  });
  // ═══ G6 S3 — rename ═══
  const names = (db, brandId) => db.get(`brand_branch_names/${brandId}`);
  const ren = (w, rid, name, expected, opId, at) => w.call('adminRename', { kind: 'branch', id: rid, name, expected, op_id: opId }, at);
  await cell('REN-BRANCH: a branch rename is one audited lifecycle op — the identity carries the new name at version + 1, the name reservation MOVES (new key held, old key free), the projection is republished, and a past order is byte-identical', async (L) => {
    const w = world(); const rid = await stagedBranch(w);
    await w.db.ref('orders/o_past').set({ restaurant_id: rid, status: 'delivered', restaurant_name: 'Alfa', location_name: 'Centro', total: 250 });   // (the order writers are not this slice's)
    const order0 = JSON.stringify(w.db.get('orders/o_past')); const entry0 = names(w.db, 'tb_alfa')[nameKey('Centro')];
    assert.ok(isObjT(entry0), 'setup — the allocator reserved the first name');
    const at = ++T;
    assert.deepStrictEqual(await ren(w, rid, 'Plaza Norte', 1, 'op-rename-0001', at), { status: 200, body: { ok: true, kind: 'branch', id: rid, version: 2, outcome: 'committed' } }, `🔴 ${L}: the reply`);
    const k = w.lastKey(); const id = w.db.get(`restaurants/${rid}/identity`);
    assert.deepStrictEqual([id.location_name, id.version, id.audit_keys[k]], ['Plaza Norte', 2, { prior_rev: 1, new_rev: 2 }], `🔴 ${L}: name, version, and the proof — one identity write`);
    assert.deepStrictEqual([noInc(names(w.db, 'tb_alfa')), typeof names(w.db, 'tb_alfa')[nameKey('Plaza Norte')].tok], [{ [nameKey('Plaza Norte')]: { kind: 'rename', rid, op_id: 'op-rename-0001' } }, 'string'], `🔴 ${L}: the reservation moved — this rename's own fenced entry, old key free`);
    assert.deepStrictEqual([(await checkBrand(w.db, 'tb_alfa', { now: at })).findings, w.db.get('brand_ops')], [[], null], `🔴 ${L}: the consistency check is clean, the lock released`);
    assert.strictEqual(JSON.stringify(w.db.get('orders/o_past')), order0, `🔴 ${L}: the past order keeps its frozen name, byte for byte`);
    const rec = recordOf(w.db, k);
    assert.deepStrictEqual([rec.op, rec.outcome, rec.prior_rev, rec.new_rev, rec.target, rec.summary], ['adminRename', 'committed', 1, 2, { rid, brand_id: 'tb_alfa' }, { fields: ['location_name'], expected_version: 1 }], `🔴 ${L}: the record`);
    assert.ok(!JSON.stringify([w.db.get('admin_audit'), w.db.get('admin_audit_last')]).includes('Plaza'), `🔴 ${L}: no name in the audit`);
    assert.deepStrictEqual((await branchOf(w, 'tb_alfa', rid)).name, 'Plaza Norte', `🔴 ${L}: the admin read`);
    // an OPEN branch: the public projection carries its name, and the rename republishes it
    await owner(w.db, 'tb_alfa', 'ownerAA');
    await w.db.ref(`restaurants/${rid}/handhelds/h1`).set({ kind: 'handheld', last_seen: T });
    await w.db.ref('menus/tb_alfa').set({ published: true });
    must(await S.activateBrand(w.db, { brandId: 'tb_alfa', open: [rid], now: ++T, clock: () => T, readers: portalReaders(w.db, 'tb_alfa') }), 'activate');
    assert.strictEqual(await require('../portal/projection-publish').publishAfterCommit({ db: w.db, now: () => T }, 'tb_alfa', rid), 'published', 'setup — the activation is projected (the CLI\'s publish step)');
    const v = w.db.get(`restaurants/${rid}/identity/version`);
    const pub = () => JSON.stringify(w.db.get('public/brands/tb_alfa'));
    assert.ok(pub().includes('Plaza Norte'), `premise — the projection lists the open branch by name: ${pub()}`);
    assert.deepStrictEqual((await ren(w, rid, 'Plaza Sur', v, 'op-rename-0002')).body, { ok: true, kind: 'branch', id: rid, version: v + 1, outcome: 'committed' }, `🔴 ${L}: an open branch is renamed`);
    assert.ok(pub().includes('Plaza Sur') && !pub().includes('Plaza Norte'), `🔴 ${L}: the public projection shows the new name: ${pub()}`);
    // a freed name is free: another branch may take the old one
    const norte = await secondDraft(w.db, 'tb_alfa', 'Centro');
    assert.ok(typeof norte === 'string', `🔴 ${L}: «Centro» can be used again`);
  });
  await cell('REN-REPLAY: the same op_id + request after a lost reply answers the SAME version and renames nothing twice; the same op_id with another request is op_conflict; a refused request leaves no receipt', async (L) => {
    const w = world(); const rid = await stagedBranch(w);
    assert.strictEqual((await ren(w, rid, 'Plaza Norte', 1, 'op-rename-0001')).status, 200, L);
    const idAfter = JSON.stringify(w.db.get(`restaurants/${rid}/identity`));
    assert.deepStrictEqual(w.db.get('admin_ops/op-rename-0001').result, { ok: true, rid, version: 2 }, `🔴 ${L}: the receipt is retained with the outcome`);
    assert.deepStrictEqual(await ren(w, rid, 'Plaza Norte', 1, 'op-rename-0001'), { status: 200, body: { ok: true, kind: 'branch', id: rid, version: 2, outcome: 'committed' } }, `🔴 ${L}: the retry — never stale_branch`);
    assert.deepStrictEqual([JSON.stringify(w.db.get(`restaurants/${rid}/identity`)), recordOf(w.db, w.lastKey()).outcome], [idAfter, 'refused:replayed'], `🔴 ${L}: nothing written by the retry; its record says so`);
    assert.deepStrictEqual(await ren(w, rid, 'Otra', 1, 'op-rename-0001'), { status: 409, body: { error: 'op_conflict' } }, `🔴 ${L}: the id is bound to its request`);
    assert.deepStrictEqual(await ren(w, rid, 'Otra', 1, 'op-rename-0002'), { status: 409, body: { error: 'stale_branch' } }, `🔴 ${L}: a new request with an old version`);
    assert.deepStrictEqual([w.db.get('admin_ops/op-rename-0002'), w.db.get(`restaurants/${rid}/identity/location_name`), w.db.get('brand_ops')], [null, 'Plaza Norte', null], `🔴 ${L}: a refusal leaves no receipt, no change, no lock`);
    assert.deepStrictEqual(await ren(w, rid, 'Otra', 2, 'op-rename-0002'), { status: 200, body: { ok: true, kind: 'branch', id: rid, version: 3, outcome: 'committed' } }, `🔴 ${L}: …so the same id is usable for the corrected request`);
  });
  await cell('REN-REFUSALS: a name another branch of the brand holds is name_taken (case and spacing do not make it new) with nothing changed; the same name is noop; a draft or unknown id is 404 before any attempt; a name change that keeps the key moves no reservation', async (L) => {
    const w = world(); const rid = await stagedBranch(w); const norte = await secondDraft(w.db, 'tb_alfa', 'Norte');
    const before = JSON.stringify([w.db.get('restaurants'), names(w.db, 'tb_alfa')]);
    for (const taken of ['Norte', 'NORTE', 'norte']) {
      assert.deepStrictEqual(await ren(w, rid, taken, 1, `op-taken-${taken}-01`), { status: 409, body: { error: 'name_taken' } }, `🔴 ${L}: «${taken}»`);
      assert.deepStrictEqual([JSON.stringify([w.db.get('restaurants'), names(w.db, 'tb_alfa')]), w.db.get('brand_ops'), w.db.get('admin_ops'), recordOf(w.db, w.lastKey()).outcome], [before, null, null, 'refused:name_taken'], `🔴 ${L}: «${taken}» — nothing changed, no lock, no receipt`);
    }
    assert.deepStrictEqual(await ren(w, rid, 'Centro', 1, 'op-noop-00001'), { status: 409, body: { error: 'noop' } }, `🔴 ${L}: the same name`);
    const nOut = outbox(w.db).length + records(w.db).length;
    assert.deepStrictEqual(await ren(w, norte, 'Sur', 1, 'op-draft-0001'), { status: 404, body: { error: 'not_found' } }, `🔴 ${L}: a draft is not renamed here`);
    assert.deepStrictEqual(await ren(w, 'tb_nadie', 'Sur', 1, 'op-nadie-0001'), { status: 404, body: { error: 'not_found' } }, `🔴 ${L}: an unknown id`);
    assert.strictEqual(outbox(w.db).length + records(w.db).length, nOut, `🔴 ${L}: no attempt recorded for either`);
    for (const [body, field] of [[{ kind: 'marca', id: rid, name: 'X', expected: 1, op_id: 'op-kind-00001' }, 'kind'], [{ kind: 'branch', id: rid, name: ' X', expected: 1, op_id: 'op-name-00001' }, 'name'],
      [{ kind: 'branch', id: rid, name: 'X', expected: 0, op_id: 'op-exp-000001' }, 'expected'], [{ kind: 'branch', id: rid, name: 'X', expected: 1, op_id: 'short' }, 'op_id']]) {
      assert.deepStrictEqual(await w.call('adminRename', body), { status: 400, body: { error: 'bad_request', field } }, `🔴 ${L}: ${field}`);
    }
    // case only: the key stays, the entry stays, the identity is renamed
    assert.strictEqual(nameKey('Centro'), nameKey('CENTRO'), 'premise — case does not change the key');
    const entries = JSON.stringify(names(w.db, 'tb_alfa'));
    assert.deepStrictEqual((await ren(w, rid, 'CENTRO', 1, 'op-case-00001')).body, { ok: true, kind: 'branch', id: rid, version: 2, outcome: 'committed' }, `🔴 ${L}: a case-only rename`);
    assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity/location_name`), JSON.stringify(names(w.db, 'tb_alfa'))], ['CENTRO', entries], `🔴 ${L}: renamed; the reservations untouched`);
  });
  await cell('REN-VOID: the sweep closes a stalled rename before its identity write — it refuses audit_voided, the identity is untouched, its new-name reservation is released, the lock is free, ONE record: refused:not_committed', async (L) => {
    const w = world(); const rid = await stagedBranch(w);
    const before = JSON.stringify([w.db.get(`restaurants/${rid}/identity/location_name`), w.db.get(`restaurants/${rid}/identity/version`), names(w.db, 'tb_alfa')]);
    const at = ++T; let swept = null;
    w.db.hooks[`restaurants/${rid}/identity`] = async () => { swept = await w.sweep(at + AUDIT.SWEEP_AFTER_MS); };
    const r = await ren(w, rid, 'Plaza Norte', 1, 'op-void-00001', at);
    const k = w.lastKey();
    assert.deepStrictEqual([swept, r], [{ finished: 1, pruned: 0 }, { status: 503, body: { error: 'audit_voided', retryable: true } }], `🔴 ${L}: closed, then refused`);
    assert.deepStrictEqual([JSON.stringify([w.db.get(`restaurants/${rid}/identity/location_name`), w.db.get(`restaurants/${rid}/identity/version`), names(w.db, 'tb_alfa')]), w.db.get('brand_ops'), w.db.get(`restaurants/${rid}/identity/audit_keys/${k}`)],
      [before, null, 'void'], `🔴 ${L}: name, version and reservations as before; no lock; the void stands`);
    assert.deepStrictEqual(records(w.db).filter((x) => x.op === 'adminRename').map((x) => x.outcome), ['refused:not_committed'], `🔴 ${L}: exactly one record`);
    const again = await ren(w, rid, 'Plaza Norte', 1, 'op-void-00001', at + AUDIT.SWEEP_AFTER_MS + 1);
    assert.deepStrictEqual(again.body, { ok: true, kind: 'branch', id: rid, version: 2, outcome: 'committed' }, `🔴 ${L}: the retry (same op_id, a fresh attempt) renames`);
  });
  await cell('REN-RESUME: a rename that died after its identity write is COMMITTED and never left half-way unlocked — the sweep records it from the proof, the lock stays, a retry after the lease joins with its own proof and releases the old name; the CLI resume finishes one too', async (L) => {
    for (const how of ['retry', 'cli']) {
      const w = world(); const rid = await stagedBranch(w);
      const at = ++T;
      w.db.failAfter[`restaurants/${rid}/identity`] = true;   // the worker dies right after the identity write
      const [r] = await quiet(() => ren(w, rid, 'Plaza Norte', 1, 'op-resume-001', at));
      const k1 = w.lastKey();
      assert.deepStrictEqual([r.status, w.db.get(`restaurants/${rid}/identity/location_name`), w.db.get(`restaurants/${rid}/identity/version`), w.db.get(`restaurants/${rid}/identity/audit_keys/${k1}`), Object.keys(names(w.db, 'tb_alfa')).sort(), w.db.get('brand_ops/tb_alfa/kind')],
        [503, 'Plaza Norte', 2, { prior_rev: 1, new_rev: 2 }, [nameKey('Centro'), nameKey('Plaza Norte')].sort(), 'rename_branch'], `🔴 ${L} ${how}: renamed + proved; both keys still held; the brand still locked`);
      assert.deepStrictEqual((await ren(w, rid, 'Plaza Norte', 1, 'op-resume-001', at + 1000)).body, { error: 'brand_busy', interrupted: false }, `🔴 ${L} ${how}: the first worker's lease still lives`);
      await w.sweep(at + AUDIT.SWEEP_AFTER_MS);
      assert.strictEqual(recordOf(w.db, k1).outcome, 'committed', `🔴 ${L} ${how}: the dead attempt is committed, never refused`);
      const t2 = at + S.LEASE_MS + 5 * MIN;
      if (how === 'retry') {
        assert.deepStrictEqual(await ren(w, rid, 'Plaza Norte', 1, 'op-resume-001', t2), { status: 200, body: { ok: true, kind: 'branch', id: rid, version: 2, outcome: 'committed' } }, `🔴 ${L}: resumed to the end`);
        assert.deepStrictEqual(w.db.get(`restaurants/${rid}/identity/audit_keys/${w.lastKey()}`), { prior_rev: 1, new_rev: 2 }, `🔴 ${L}: the joining attempt's own proof`);
      } else {
        assert.deepStrictEqual(await S.resumeBranchOp(w.db, { brandId: 'tb_alfa', now: t2, callId: 'resume_cli', clock: () => t2 }), { ok: true, rid, version: 2 }, `🔴 ${L}: the CLI resume`);
      }
      assert.deepStrictEqual([Object.keys(names(w.db, 'tb_alfa')), w.db.get('brand_ops'), w.db.get(`restaurants/${rid}/identity/version`), w.db.get('admin_ops/op-resume-001').result, (await checkBrand(w.db, 'tb_alfa', { now: t2 })).findings],
        [[nameKey('Plaza Norte')], null, 2, { ok: true, rid, version: 2 }, []], `🔴 ${L} ${how}: old name released, lock free, ONE version bump, receipt complete, check clean`);
    }
  });
  await cell('REN-LEGACY: a founder branch (older than the allocator: no op-id mapping, no name reservation) is renamed like any other — the new name is reserved under its rid, a second rename releases the first, the consistency check stays clean', async (L) => {
    const w = world(); const rid = 'tb_casa'; const BS = require('../brands/brand-store');
    // the founder as it exists before the platform (hand-stamped: no writer in this repo creates one), then the REAL legacy seed + enrichment
    const pre = { name: 'Fundadora', phone: '+50499990009', hours: H7, hub_lat: 15.5, hub_lng: -88.0, address_line: 'Calle 9', delivery_radius_km: 5, whatsapp_instance: '', whatsapp_enabled: false, active: true, active_changed_at: 1, version: 4 };
    await w.db.ref(`restaurants/${rid}/identity`).set(pre);
    const plan = BS.planSeedLegacy({ rid, identity: pre, existing: null, nowMs: ++T }); must(plan, 'seed plan'); must(await BS.applySeedLegacy(w.db, plan), 'seed');
    await ensureSeeded(w.db);   // the runbook: id seed, then the name seed (the founder has no branch name yet)
    must(await S.enrichLegacyIdentity(w.db, { rid, input: { location_name: 'Casa', prep_default_min: 20 }, expectedVersion: 4 }), 'enrich');
    assert.deepStrictEqual([noInc(w.db.get(`brand_branch_names/${rid}`)), w.db.get(`branch_op_ids/${rid}`), w.db.get(`restaurants/${rid}/identity/version`), w.db.get('brand_ops')], [{ casa: { kind: 'enrich', rid, op_id: 'enrich' } }, null, 5, null], 'premise — no allocator record; the enrichment reserved the name it gave');
    assert.deepStrictEqual((await ren(w, rid, 'Casa Matriz', 5, 'op-legacy-0001')).body, { ok: true, kind: 'branch', id: rid, version: 6, outcome: 'committed' }, `🔴 ${L}: the first rename`);
    assert.deepStrictEqual(noInc(names(w.db, rid)), { [nameKey('Casa Matriz')]: { kind: 'rename', rid, op_id: 'op-legacy-0001' } }, `🔴 ${L}: the new name is reserved, owned by the branch's rid`);
    assert.deepStrictEqual((await checkBrand(w.db, rid, { now: T })).findings, [], `🔴 ${L}: not an orphan name`);
    assert.deepStrictEqual((await ren(w, rid, 'Matriz', 6, 'op-legacy-0002')).body, { ok: true, kind: 'branch', id: rid, version: 7, outcome: 'committed' }, `🔴 ${L}: the second rename`);
    assert.deepStrictEqual([noInc(names(w.db, rid)), (await checkBrand(w.db, rid, { now: T })).findings, w.db.get('brand_ops'), w.db.get(`restaurants/${rid}/identity/location_name`)],
      [{ [nameKey('Matriz')]: { kind: 'rename', rid, op_id: 'op-legacy-0002' } }, [], null, 'Matriz'], `🔴 ${L}: the first rename's reservation is released by the second`);
    // an orphan stays an orphan: an entry naming a rid that is not this brand's identity is still reported
    await w.db.ref(`brand_branch_names/${rid}/suelto`).set({ rid: 'tb_otro', op_id: 'op-x' });
    assert.deepStrictEqual((await checkBrand(w.db, rid, { now: T })).findings, [{ code: 'orphan_name', name: 'suelto' }], `🔴 ${L}: the check still reports a stray name`);
  });
  await cell('REN-CRASH-RESERVED: a rename that died after reserving the new name and BEFORE its identity write changed nothing — the sweep records it refused; the op waits locked; a resume of that voided attempt releases the reservation and the lock, renaming nothing; the same request then succeeds', async (L) => {
    const w = world(); const rid = await stagedBranch(w); const at = ++T;
    w.db.failAfter[`brand_branch_names/tb_alfa/${nameKey('Plaza Norte')}`] = true;
    const [r] = await quiet(() => ren(w, rid, 'Plaza Norte', 1, 'op-crash-0001', at));
    const k1 = w.lastKey();
    assert.deepStrictEqual([r.status, w.db.get(`restaurants/${rid}/identity/location_name`), Object.keys(names(w.db, 'tb_alfa')).sort(), w.db.get('brand_ops/tb_alfa/audit_key')],
      [503, 'Centro', [nameKey('Centro'), nameKey('Plaza Norte')].sort(), k1], `🔴 ${L}: setup — reserved, not renamed, the op bound to its attempt`);
    assert.deepStrictEqual(await w.sweep(at + AUDIT.SWEEP_AFTER_MS), { finished: 1, pruned: 0 }, L);
    assert.strictEqual(recordOf(w.db, k1).outcome, 'refused:not_committed', `🔴 ${L}: nothing was renamed ⇒ refused`);
    const t2 = at + S.LEASE_MS + 5 * MIN;
    assert.deepStrictEqual(await S.resumeBranchOp(w.db, { brandId: 'tb_alfa', now: t2, callId: 'resume_cli', clock: () => t2 }), { ok: false, error: 'audit_voided' }, `🔴 ${L}: the CLI resume of the voided attempt is refused`);
    assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity/location_name`), w.db.get(`restaurants/${rid}/identity/version`), Object.keys(names(w.db, 'tb_alfa')), w.db.get('brand_ops'), recordOf(w.db, k1).outcome],
      ['Centro', 1, [nameKey('Centro')], null, 'refused:not_committed'], `🔴 ${L}: not renamed, the reservation released, the lock free, the record still true`);
    assert.deepStrictEqual((await ren(w, rid, 'Plaza Norte', 1, 'op-crash-0001', t2 + 1)).body, { ok: true, kind: 'branch', id: rid, version: 2, outcome: 'committed' }, `🔴 ${L}: the same request, a fresh attempt`);
  });
  await cell('REN-RACES: a profile edit that lands between the plan and the identity write refuses the rename stale_branch with its reservation released; a stale request for a TAKEN name is stale_branch (never name_taken); a voided attempt that joins an already-renamed op leaves it locked and intact; an attempt that joins after the identity step still writes its own proof', async (L) => {
    {   // the merchant's real profile writer bumps the version right before the rename's identity transaction
      const w = world(); const rid = await stagedBranch(w);
      w.db.hooks[`restaurants/${rid}/identity`] = async () => { must(await S.updateBranchProfile(w.db, { rid, patch: { prep_default_min: 25 }, expected: 1, now: ++T }), 'profile edit'); };
      assert.deepStrictEqual(await ren(w, rid, 'Plaza Norte', 1, 'op-race-00001'), { status: 409, body: { error: 'stale_branch' } }, `🔴 ${L}: the version moved under the plan`);
      assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity/location_name`), w.db.get(`restaurants/${rid}/identity/version`), Object.keys(names(w.db, 'tb_alfa')), w.db.get('brand_ops'), w.db.get('admin_ops')],
        ['Centro', 2, [nameKey('Centro')], null, null], `🔴 ${L}: not renamed; the edit stands; reservation, lock and receipt gone`);
    }
    {   // an old version AND a taken name: the screen is stale — that is the answer
      const w = world(); const rid = await stagedBranch(w); await secondDraft(w.db, 'tb_alfa', 'Norte');
      must(await S.updateBranchProfile(w.db, { rid, patch: { prep_default_min: 25 }, expected: 1, now: ++T }), 'profile edit');
      assert.deepStrictEqual(await ren(w, rid, 'Norte', 1, 'op-race-00002'), { status: 409, body: { error: 'stale_branch' } }, `🔴 ${L}: stale before name_taken`);
    }
    {   // died right after the identity write (step not yet checkpointed); the joining attempt is voided before it reaches the identity
      const w = world(); const rid = await stagedBranch(w); const at = ++T;
      w.db.failAfter[`restaurants/${rid}/identity`] = true;
      await quiet(() => ren(w, rid, 'Plaza Norte', 1, 'op-race-00003', at));
      const t2 = at + S.LEASE_MS + 5 * MIN;
      w.db.hooks[`restaurants/${rid}/identity`] = async () => { await w.sweep(t2 + AUDIT.SWEEP_AFTER_MS); };
      assert.deepStrictEqual(await ren(w, rid, 'Plaza Norte', 1, 'op-race-00003', t2), { status: 503, body: { error: 'audit_voided', retryable: true } }, `🔴 ${L}: the voided joiner is refused`);
      assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity/location_name`), Object.keys(names(w.db, 'tb_alfa')).sort(), w.db.get('brand_ops/tb_alfa/kind'), recordOf(w.db, w.lastKey()).outcome],
        ['Plaza Norte', [nameKey('Centro'), nameKey('Plaza Norte')].sort(), 'rename_branch', 'refused:not_committed'], `🔴 ${L}: the rename stays IN, its new name stays reserved, the brand stays locked for a resume`);
      const t3 = t2 + S.LEASE_MS + 5 * MIN;
      assert.deepStrictEqual((await ren(w, rid, 'Plaza Norte', 1, 'op-race-00003', t3)).body, { ok: true, kind: 'branch', id: rid, version: 2, outcome: 'committed' }, `🔴 ${L}: the next attempt finishes it`);
      assert.deepStrictEqual([Object.keys(names(w.db, 'tb_alfa')), w.db.get('brand_ops')], [[nameKey('Plaza Norte')], null], `🔴 ${L}: finished`);
    }
    {   // died while releasing the old name (the identity step is checkpointed): the joiner still proves itself on the identity
      const w = world(); const rid = await stagedBranch(w); const at = ++T;
      w.db.failAfter[`brand_branch_names/tb_alfa/${nameKey('Centro')}`] = true;
      const [r] = await quiet(() => ren(w, rid, 'Plaza Norte', 1, 'op-race-00004', at));
      assert.deepStrictEqual([r.status, w.db.get('brand_ops/tb_alfa/step')], [503, 'identity'], 'setup — past the identity step');
      const t2 = at + S.LEASE_MS + 5 * MIN;
      assert.strictEqual((await ren(w, rid, 'Plaza Norte', 1, 'op-race-00004', t2)).status, 200, L);
      const k2 = w.lastKey();
      assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity/audit_keys/${k2}`), recordOf(w.db, k2).outcome, w.db.get(`restaurants/${rid}/identity/version`)], [{ prior_rev: 1, new_rev: 2 }, 'committed', 2], `🔴 ${L}: the late joiner's proof is on the identity; no second bump`);
    }
  });
  // ═══ G6 S3 — brand names: reserved at creation, seeded once for older brands, moved by a brand rename ═══
  const bnames = (db) => db.get('brand_names');
  const renB = (w, brandId, name, expected, opId, at) => w.call('adminRename', { kind: 'brand', id: brandId, name, expected, op_id: opId }, at);
  const genOf = (db, b) => db.get(`brands/${b}/projection_gen`);
  await cell('BRN-CREATE-RESERVES: every new brand reserves its name (case and spacing do not make a name new); a taken name refuses brand_name_taken and leaves NOTHING behind; deleting a never-opened brand frees its name', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa Foods');
    assert.deepStrictEqual([noInc(bnames(w.db)), bnames(w.db)[nameKey('Alfa Foods')].inc], [{ [nameKey('Alfa Foods')]: { brand_id: 'tb_alfa', op_id: 'op_tb_alfa' } }, w.db.get('id_claims/tb_alfa/inc')], `🔴 ${L}: reserved by the creator, under the SAME incarnation as its id claim`);
    const before = JSON.stringify(w.db.get(''));
    for (const nm of ['Alfa Foods', 'ALFA  foods']) {
      const r = await S.createBrandWithDraft(w.db, { brandId: 'tb_beta', brandName: nm, input: draftIn('tb_beta', 'Centro'), opId: 'op_tb_beta', callerUid: 'tbadmin', now: ++T, clock: () => T });
      assert.deepStrictEqual([r, JSON.stringify(w.db.get(''))], [{ ok: false, error: 'brand_name_taken' }, before], `🔴 ${L}: «${nm}» — refused, the whole database as before (no rid, no mapping, no branch name, no lock)`);
    }
    // the same op re-run is not a conflict with itself
    assert.deepStrictEqual(await S.createBrandWithDraft(w.db, { brandId: 'tb_alfa', brandName: 'Alfa Foods', input: draftIn('tb_alfa', 'Centro'), opId: 'op_tb_alfa', callerUid: 'tbadmin', now: ++T, clock: () => T }), { ok: true, rid }, `🔴 ${L}: a replay of the creating op`);
    must(await S.deleteBranchDraft(w.db, { rid, brandId: 'tb_alfa', now: ++T, clock: () => T }), 'delete the never-opened brand');
    assert.deepStrictEqual([w.db.get('brands/tb_alfa'), bnames(w.db)], [null, null], `🔴 ${L}: the brand is gone and its name is free`);
    assert.ok((await S.createBrandWithDraft(w.db, { brandId: 'tb_beta', brandName: 'Alfa Foods', input: draftIn('tb_beta', 'Centro'), opId: 'op_tb_beta', callerUid: 'tbadmin', now: ++T, clock: () => T })).ok, `🔴 ${L}: another brand may take it`);
  });
  await cell('BRN-SEED: the one-time seed gives every OLDER brand its name reservation and then the marker — dry run by default; refused with the write switch on, while any brand lock is held, and when two brands share a name; idempotent; a brand that appears while it runs ⇒ no marker', async (L) => {
    const OLD = storeAt(PRE_S3);
    const old = async (db, id, name) => must(await OLD.createBrandWithDraft(db, { brandId: id, brandName: name, input: draftIn(id, 'Centro'), opId: `op_${id}`, callerUid: 'tbadmin', now: ++T, clock: () => T }), `pre-S3 brand ${id}`);
    const w = world(); await old(w.db, 'tb_vieja', 'Vieja');   // (no S3 creation exists before the seed: it is refused names_not_seeded)
    assert.deepStrictEqual(bnames(w.db), null, 'premise — the older brand holds no reservation');
    const snap = () => JSON.stringify([bnames(w.db), w.db.get('brand_names_meta')]);
    const s0 = snap();
    assert.deepStrictEqual(await brandsAdmin(w.db, 'seed-names', false), { code: 0, out: { to_write: 1, kept: 0, branch_to_write: 0, branch_kept: 0, conflicts: [], invalid: [], stray: 0, seeded: false, dry_run: true } }, `🔴 ${L}: the dry run — counts`);
    assert.strictEqual(snap(), s0, `🔴 ${L}: a dry run writes nothing`);
    await w.db.ref('platform_config/membership_writes_enabled').set(true);
    assert.deepStrictEqual([await brandsAdmin(w.db, 'seed-names', true), snap()], [{ code: 1, out: { refused: 'writes_enabled' } }, s0], `🔴 ${L}: the write switch is on`);
    await w.db.ref('platform_config/membership_writes_enabled').remove();
    for (const lock of [{ kind: 'create_draft', lease: { call_id: 'c', until: T + 60000 } }, { x: 1 }]) {
      await w.db.ref('brand_ops/tb_otra').set(lock);
      assert.deepStrictEqual([await brandsAdmin(w.db, 'seed-names', true), snap()], [{ code: 1, out: { refused: 'writer_active', locks: 1 } }, s0], `🔴 ${L}: a live / unreadable brand lock`);
      await w.db.ref('brand_ops/tb_otra').remove();
    }
    await old(w.db, 'tb_gemela', 'VIEJA');
    const dup = await brandsAdmin(w.db, 'seed-names', true);
    assert.deepStrictEqual([dup.code, dup.out.conflicts, dup.out.refused, snap()], [1, [{ code: 'same_name', brands: ['tb_gemela', 'tb_vieja'] }], 'not_clean', s0], `🔴 ${L}: two brands, one name — nothing written, ids only`);
    must(await OLD.deleteBranchDraft(w.db, { rid: w.db.get('brands/tb_gemela/founding_rid') || Object.keys(w.db.get('brands/tb_gemela/locations'))[0], brandId: 'tb_gemela', now: ++T, clock: () => T }), 'the owner removes one');
    // a brand appears while the seed runs (an older deploy's creator, mid-run): the reservations are written, the marker is NOT
    w.db.hooks[`brand_names/${nameKey('Vieja')}`] = async () => { await old(w.db, 'tb_tardia', 'Tardia'); };
    const mid = await brandsAdmin(w.db, 'seed-names', true);
    assert.deepStrictEqual([mid.code, mid.out.refused, w.db.get('brand_names_meta'), bnames(w.db)[nameKey('Vieja')]], [1, 'changed_during_seed', null, { brand_id: 'tb_vieja', op_id: 'seed' }], `🔴 ${L}: no marker over a world that moved`);
    const done = await seedNames(w.db);
    assert.deepStrictEqual([done.to_write, done.kept, done.written, done.seeded, Object.keys(bnames(w.db)).sort(), w.db.get('brand_names_meta/seeded/count')],
      [1, 1, 1, true, [nameKey('Tardia'), nameKey('Vieja')].sort(), 2], `🔴 ${L}: the re-run finishes: every brand holds its name, the marker is set`);
    const again = await brandsAdmin(w.db, 'seed-names', true); const s1 = snap();
    assert.deepStrictEqual([again.code, again.out.to_write, again.out.kept, again.out.seeded, snap()], [0, 0, 2, true, s1], `🔴 ${L}: idempotent`);
    await w.db.ref('brand_names/suelto').set({ brand_id: 'tb_nadie', op_id: 'x' });
    assert.strictEqual((await brandsAdmin(w.db, 'seed-names', false)).out.stray, 1, `🔴 ${L}: a stray reservation is counted, never removed`);
  });
  await cell('BRN-RENAME: a brand rename is one audited lifecycle op — refused names_not_seeded until the seed ran; then the brand record carries the name at generation + 1 with the proof, EVERY branch identity carries it (each version + 1), the reservation moves, the projection is republished, a past order is byte-identical, a later branch is born with the new name', async (L) => {
    const w = world(); const r1 = await stagedBranch(w); const r2 = await secondDraft(w.db, 'tb_alfa');
    assert.strictEqual((await w.call('adminMaterialize', { rid: r2, draft_token: (await branchOf(w, 'tb_alfa', r2)).draft_token, location: LOC })).status, 200, 'setup');
    await w.db.ref('orders/o_past').set({ restaurant_id: r1, status: 'delivered', restaurant_name: 'Alfa', total: 250 });
    const order0 = JSON.stringify(w.db.get('orders/o_past')); const g = genOf(w.db, 'tb_alfa'); const world0 = JSON.stringify([w.db.get('brands'), w.db.get('restaurants'), bnames(w.db)]);
    {   // before the name seed (a brand an OLDER deploy created): refused, nothing changed
      const u = world(); must(await storeAt(PRE_S3).createBrandWithDraft(u.db, { brandId: 'tb_alfa', brandName: 'Alfa', input: draftIn('tb_alfa', 'Centro'), opId: 'op_tb_alfa', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'a pre-S3 brand');
      const u0 = JSON.stringify([u.db.get('brands'), u.db.get('restaurants'), bnames(u.db)]);
      assert.deepStrictEqual(await renB(u, 'tb_alfa', 'Beta Foods', genOf(u.db, 'tb_alfa'), 'op-brand-0000'), { status: 409, body: { error: 'names_not_seeded' } }, `🔴 ${L}: before the seed`);
      assert.deepStrictEqual([JSON.stringify([u.db.get('brands'), u.db.get('restaurants'), bnames(u.db)]), u.db.get('admin_ops'), u.db.get('brand_ops'), recordOf(u.db, u.lastKey()).outcome], [u0, null, null, 'refused:names_not_seeded'], `🔴 ${L}: …nothing changed`);
    }
    const v = [r1, r2].map((r) => w.db.get(`restaurants/${r}/identity/version`)); const at = ++T;
    assert.deepStrictEqual(await renB(w, 'tb_alfa', 'Beta Foods', g, 'op-brand-0001', at), { status: 200, body: { ok: true, kind: 'brand', id: 'tb_alfa', generation: g + 1, outcome: 'committed' } }, `🔴 ${L}: the reply`);
    const k = w.lastKey(); const rec = w.db.get('brands/tb_alfa');
    assert.deepStrictEqual([rec.name, rec.projection_gen, rec.audit_keys[k], F1.validateBrand('tb_alfa', rec).ok], ['Beta Foods', g + 1, { prior_rev: g, new_rev: g + 1 }, true], `🔴 ${L}: the brand record — name, generation, proof; still a valid record`);
    assert.deepStrictEqual([r1, r2].map((r) => [w.db.get(`restaurants/${r}/identity/name`), w.db.get(`restaurants/${r}/identity/version`)]), [['Beta Foods', v[0] + 1], ['Beta Foods', v[1] + 1]], `🔴 ${L}: every branch identity, each version + 1`);
    assert.deepStrictEqual([w.db.get(`restaurants/${r1}/identity/brand_name_gen`), require('../tools/identity-preflight-core').preflight({ restaurants: w.db.get('restaurants'), writesEnabled: false, dispatchSources: [] }).findings.filter((f) => f.code === 'unknown_key')], [g + 1, []], `🔴 ${L}: the fence field is a registered server-internal identity field — the release preflight stays clean (Codex #705 P2-5)`);
    assert.deepStrictEqual([noInc(bnames(w.db)), w.db.get('brand_ops'), w.db.get('admin_ops/op-brand-0001').result, w.db.get('public/brands/tb_alfa/name')],
      [{ [nameKey('Beta Foods')]: { kind: 'rename', brand_id: 'tb_alfa', op_id: 'op-brand-0001' } }, null, { ok: true, brand_id: 'tb_alfa', generation: g + 1 }, 'Beta Foods'], `🔴 ${L}: the reservation moved; lock free; receipt kept; the public projection shows the new name`);
    assert.strictEqual(JSON.stringify(w.db.get('orders/o_past')), order0, `🔴 ${L}: the past order keeps its frozen name`);
    const a = recordOf(w.db, k);
    assert.deepStrictEqual([a.op, a.outcome, a.prior_rev, a.new_rev, a.target, a.summary, await AUDIT.lastChange(w.db, 'brand', 'tb_alfa')], ['adminRename', 'committed', g, g + 1, { brand_id: 'tb_alfa' }, { fields: ['name'], expected_version: g }, { at, op: 'adminRename' }], `🔴 ${L}: the record and the brand's «last change»`);
    assert.ok(!JSON.stringify([w.db.get('admin_audit'), w.db.get('admin_audit_last')]).includes('Beta'), `🔴 ${L}: no name in the audit`);
    const d = await detail(w, 'tb_alfa');
    assert.deepStrictEqual([d.brand.name, d.brand.generation], ['Beta Foods', g + 1], `🔴 ${L}: the admin read`);
    // the proof is pruned like any other, and the record stays valid
    await w.sweep(at + AUDIT.PRUNE_AFTER_MS + 1);
    assert.deepStrictEqual([w.db.get('brands/tb_alfa/audit_keys'), F1.validateBrand('tb_alfa', w.db.get('brands/tb_alfa')).ok], [null, true], `🔴 ${L}: the proof is pruned a day later`);
    // a branch created and materialized AFTER the rename is born with the new brand name
    const r3 = must(await S.createDraft(w.db, { input: draftIn('tb_alfa', 'Sur'), opId: 'op_tb_alfa_3', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'third draft').rid;
    must(await S.materializeBranch(w.db, { rid: r3, token: await draftTokenOf(w.db, r3), location: LOC, now: ++T, clock: () => T }), 'materialize');
    assert.strictEqual(w.db.get(`restaurants/${r3}/identity/name`), 'Beta Foods', `🔴 ${L}: a later branch`);
  });
  await cell('BRN-REFUSALS: another brand\'s name is name_taken (whatever the case), an old generation is stale, the same name is noop, an unknown brand is 404 before any attempt, the same op_id with another request is op_conflict; a retry after a lost reply answers the same generation and renames nothing twice', async (L) => {
    const w = world(); const r1 = await stagedBranch(w); await newBrand(w.db, 'tb_beta', 'Beta Foods'); await seedNames(w.db);
    const g = genOf(w.db, 'tb_alfa'); const before = JSON.stringify([w.db.get('brands'), w.db.get('restaurants'), bnames(w.db)]);
    const same = (why) => assert.deepStrictEqual([JSON.stringify([w.db.get('brands'), w.db.get('restaurants'), bnames(w.db)]), w.db.get('brand_ops'), w.db.get('admin_ops')], [before, null, null], `🔴 ${L}: ${why} — nothing changed, no lock, no receipt`);
    for (const nm of ['Beta Foods', 'BETA FOODS']) { assert.deepStrictEqual(await renB(w, 'tb_alfa', nm, g, 'op-brand-taken'), { status: 409, body: { error: 'name_taken' } }, `🔴 ${L}: «${nm}»`); same(nm); }
    assert.deepStrictEqual(await renB(w, 'tb_alfa', 'Gama', g + 5, 'op-brand-stale'), { status: 409, body: { error: 'stale' } }, `🔴 ${L}: an old generation`); same('stale');
    assert.deepStrictEqual(await renB(w, 'tb_alfa', 'Beta Foods', g + 5, 'op-brand-stale'), { status: 409, body: { error: 'stale' } }, `🔴 ${L}: stale before name_taken`); same('stale + taken');
    assert.deepStrictEqual(await renB(w, 'tb_alfa', 'Alfa', g, 'op-brand-noop0'), { status: 409, body: { error: 'noop' } }, `🔴 ${L}: the same name`); same('noop');
    // the brand moves BETWEEN the plan and the brand write (another writer bumped its generation): stale at the write's own check,
    // and this op's reservation of the new name is released with the lock
    w.db.hooks['brands/tb_alfa'] = async () => { await w.db.ref('brands/tb_alfa/projection_gen').set(g + 1); };
    const raced = await renB(w, 'tb_alfa', 'Gama', g, 'op-brand-raced');
    assert.deepStrictEqual([raced, w.db.get('brands/tb_alfa/name'), genOf(w.db, 'tb_alfa'), Object.keys(bnames(w.db)).sort(), w.db.get('brand_ops'), w.db.get('admin_ops')],
      [{ status: 409, body: { error: 'stale' } }, 'Alfa', g + 1, [nameKey('Alfa'), nameKey('Beta Foods')].sort(), null, null], `🔴 ${L}: a generation that moved under the op ⇒ stale, nothing renamed, «Gama» not held, no lock`);
    await w.db.ref('brands/tb_alfa/projection_gen').set(g); same('after the race is undone');
    const n0 = outbox(w.db).length + records(w.db).length;
    assert.deepStrictEqual(await renB(w, 'tb_nadie', 'Gama', 1, 'op-brand-nadie'), { status: 404, body: { error: 'not_found' } }, `🔴 ${L}: an unknown brand`);
    assert.strictEqual(outbox(w.db).length + records(w.db).length, n0, `🔴 ${L}: …with no attempt recorded`);
    for (const [body, field] of [[{ kind: 'brand', id: 'tb_alfa', name: 'x'.repeat(81), expected: g, op_id: 'op-brand-long0' }, 'name'], [{ kind: 'brand', id: 'Tb Alfa', name: 'X', expected: g, op_id: 'op-brand-id000' }, 'id'], [{ kind: 'brand', id: 'tb_alfa', name: 'X', expected: -1, op_id: 'op-brand-exp00' }, 'expected']]) {
      assert.deepStrictEqual(await w.call('adminRename', body), { status: 400, body: { error: 'bad_request', field } }, `🔴 ${L}: ${field}`);
    }
    const ok = { status: 200, body: { ok: true, kind: 'brand', id: 'tb_alfa', generation: g + 1, outcome: 'committed' } };
    assert.deepStrictEqual(await renB(w, 'tb_alfa', 'Gama', g, 'op-brand-0001'), ok, L);
    const after = JSON.stringify([w.db.get('brands'), w.db.get(`restaurants/${r1}/identity/version`)]);
    assert.deepStrictEqual([await renB(w, 'tb_alfa', 'Gama', g, 'op-brand-0001'), JSON.stringify([w.db.get('brands'), w.db.get(`restaurants/${r1}/identity/version`)]), recordOf(w.db, w.lastKey()).outcome], [ok, after, 'refused:replayed'], `🔴 ${L}: the retry — the same answer, nothing renamed twice`);
    assert.deepStrictEqual(await renB(w, 'tb_alfa', 'Delta', g, 'op-brand-0001'), { status: 409, body: { error: 'op_conflict' } }, `🔴 ${L}: the id is bound to its request`);
    // the freed name is free: the other brand may now take «Alfa»
    assert.strictEqual((await renB(w, 'tb_beta', 'Alfa', genOf(w.db, 'tb_beta'), 'op-brand-0002')).status, 200, `🔴 ${L}: the old name is released`);
  });
  await cell('BRN-VOID-RESUME: the sweep closing a stalled brand rename before its brand write ⇒ audit_voided, nothing changed, its reservation released; one that died after the brand write is COMMITTED and stays locked until a later attempt finishes EVERY identity, each bumped exactly once — also when it died between two identities', async (L) => {
    {
      const w = world(); await stagedBranch(w); await seedNames(w.db); const g = genOf(w.db, 'tb_alfa');
      const before = JSON.stringify([w.db.get('brands/tb_alfa/name'), genOf(w.db, 'tb_alfa'), w.db.get('restaurants'), bnames(w.db)]);
      const at = ++T; let swept = null;
      w.db.hooks['brands/tb_alfa'] = async () => { swept = await w.sweep(at + AUDIT.SWEEP_AFTER_MS); };
      const r = await renB(w, 'tb_alfa', 'Beta Foods', g, 'op-brand-void1', at);
      assert.deepStrictEqual([swept, r], [{ finished: 1, pruned: 0 }, { status: 503, body: { error: 'audit_voided', retryable: true } }], `🔴 ${L}: closed, then refused`);
      assert.deepStrictEqual([JSON.stringify([w.db.get('brands/tb_alfa/name'), genOf(w.db, 'tb_alfa'), w.db.get('restaurants'), bnames(w.db)]), w.db.get('brand_ops'), w.db.get(`brands/tb_alfa/audit_keys/${w.lastKey()}`), records(w.db).filter((x) => x.op === 'adminRename').map((x) => x.outcome)],
        [before, null, 'void', ['refused:not_committed']], `🔴 ${L}: name, generation, identities, reservations as before; no lock; the void stands; one record`);
      assert.ok(F1.validateBrand('tb_alfa', w.db.get('brands/tb_alfa')).ok, `🔴 ${L}: a brand record carrying a void is still valid`);
    }
    for (const dieAt of ['brand', 'identity']) {
      const w = world(); const r1 = await stagedBranch(w); const r2 = await secondDraft(w.db, 'tb_alfa');
      assert.strictEqual((await w.call('adminMaterialize', { rid: r2, draft_token: (await branchOf(w, 'tb_alfa', r2)).draft_token, location: LOC })).status, 200, 'setup');
      await seedNames(w.db); const g = genOf(w.db, 'tb_alfa'); const v = [r1, r2].sort().map((r) => w.db.get(`restaurants/${r}/identity/version`)); const at = ++T;
      w.db.failAfter[dieAt === 'brand' ? 'brands/tb_alfa' : `restaurants/${[r1, r2].sort()[0]}/identity`] = true;
      const [r] = await quiet(() => renB(w, 'tb_alfa', 'Beta Foods', g, 'op-brand-res01', at));
      const k1 = w.lastKey();
      assert.deepStrictEqual([r.status, w.db.get('brands/tb_alfa/name'), genOf(w.db, 'tb_alfa'), w.db.get(`brands/tb_alfa/audit_keys/${k1}`), w.db.get('brand_ops/tb_alfa/kind'), Object.keys(bnames(w.db)).sort()],
        [503, 'Beta Foods', g + 1, { prior_rev: g, new_rev: g + 1 }, 'rename_brand', [nameKey('Alfa'), nameKey('Beta Foods')].sort()], `🔴 ${L} ${dieAt}: renamed + proved; both names held; locked`);
      await w.sweep(at + AUDIT.SWEEP_AFTER_MS);
      assert.strictEqual(recordOf(w.db, k1).outcome, 'committed', `🔴 ${L} ${dieAt}: the dead attempt is committed`);
      if (dieAt === 'brand') {
        // a JOINING attempt the sweep voids while it stalls: refused — and the half-renamed brand is NOT unlocked by it
        const tj = at + S.LEASE_MS + 2 * MIN; let sw = null;
        w.db.hooks['brands/tb_alfa'] = async () => { sw = await w.sweep(tj + AUDIT.SWEEP_AFTER_MS); };
        const rj = await renB(w, 'tb_alfa', 'Beta Foods', g, 'op-brand-res01', tj);
        assert.deepStrictEqual([sw, rj, w.db.get('brand_ops/tb_alfa/kind'), w.db.get('brands/tb_alfa/name'), Object.keys(bnames(w.db)).sort(), recordOf(w.db, w.lastKey()).outcome],
          [{ finished: 1, pruned: 0 }, { status: 503, body: { error: 'audit_voided', retryable: true } }, 'rename_brand', 'Beta Foods', [nameKey('Alfa'), nameKey('Beta Foods')].sort(), 'refused:not_committed'],
          `🔴 ${L} ${dieAt}: a voided joiner changes nothing and the op stays LOCKED (the rename is in; a resume finishes it)`);
      }
      const t2 = at + 3 * S.LEASE_MS;
      assert.deepStrictEqual(await renB(w, 'tb_alfa', 'Beta Foods', g, 'op-brand-res01', t2), { status: 200, body: { ok: true, kind: 'brand', id: 'tb_alfa', generation: g + 1, outcome: 'committed' } }, `🔴 ${L} ${dieAt}: resumed to the end`);
      assert.deepStrictEqual([[r1, r2].sort().map((x) => [w.db.get(`restaurants/${x}/identity/name`), w.db.get(`restaurants/${x}/identity/version`)]), genOf(w.db, 'tb_alfa'), Object.keys(bnames(w.db)), w.db.get('brand_ops'), w.db.get(`brands/tb_alfa/audit_keys/${w.lastKey()}`)],
        [[['Beta Foods', v[0] + 1], ['Beta Foods', v[1] + 1]], g + 1, [nameKey('Beta Foods')], null, { prior_rev: g, new_rev: g + 1 }], `🔴 ${L} ${dieAt}: every identity renamed ONCE, one generation bump, old name released, lock free, the joiner's own proof`);
    }
  });
  await cell('AUDIT-NO-VALUES: no record, outbox row, proof or log line ever carries a value the admin typed (a phrase, an address, a coordinate) or a name / email — field NAMES and revision numbers only', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa Pizzería'); await owner(w.db, 'tb_alfa', 'ownerAA');
    const tok = (await branchOf(w, 'tb_alfa', rid)).draft_token;
    const SECRET = { whatsapp_copy: { items_emoji: '🥟', ready_line: 'FraseSecretaDelAdmin', ack_emoji: '🫶' }, ready_time: { cold_start_min: 77, has_items_schema: true } };
    const real = w.db.ref; const seenRows = [];
    w.db.ref = (p) => { const r = real(p); if (String(p).startsWith('admin_audit_outbox/')) { const tx = r.transaction.bind(r); r.transaction = async (fn) => { const o = await tx(fn); seenRows.push(clone(o.snapshot.val())); return o; }; } return r; };
    const [, lines] = await quiet(async () => {
      await w.call('adminInitConfig', { rid, expected_rev: null, value: SECRET });
      await w.call('adminSetConfigSection', { rid, section: 'whatsapp_copy', value: { ...SECRET.whatsapp_copy, ready_line: 'OtraFraseSecreta' }, expected_rev: 1 });
      await w.call('adminSetConfigSection', { rid, section: 'whatsapp_copy', value: { ...SECRET.whatsapp_copy, ready_line: 'x'.repeat(200) }, expected_rev: 2 });
      await w.call('adminMaterialize', { rid, draft_token: tok, location: { hub: { lat: 15.4321, lng: -88.1234 }, address_line: 'CalleSecreta 99', address_reference: 'PortonSecreto' } });
      w.db.hooks[`restaurants/${rid}/platform_config`] = async () => { throw new Error('FraseSecretaDelAdmin en el error'); };   // the publish's projection transaction fails with the admin's words in the error
      await w.call('adminPublishConfig', { rid, expected_rev: 2 });
    });
    w.db.ref = real;
    const blob = JSON.stringify([w.db.get('admin_audit'), w.db.get('admin_audit_outbox'), w.db.get('admin_audit_last'), w.db.get('admin_audit_done'), seenRows, lines]);
    for (const s of ['FraseSecreta', 'OtraFrase', 'CalleSecreta', 'PortonSecreto', '15.4321', '88.1234', '🥟', '🫶', 'xxxx', 'Alfa Pizzería', 'Dueña', '@tb.example', tok]) assert.ok(!blob.includes(s), `🔴 ${L}: «${s}» in the audit trail or a log line`);
    assert.ok(seenRows.length >= 5 && seenRows.every((r) => r && r.state === 'intent' && typeof r.target_path === 'string'), `🔴 ${L}: the rows were really inspected`);
    assert.ok(blob.includes('whatsapp_copy.ready_line') && blob.includes('address_reference'), `🔴 ${L}: the NAMES are there`);
  });

  await cell('AUDIT-SUMMARY-SHAPE: the audit module itself refuses a summary that is not field names and numbers — a free string, a nested object or an odd key never reaches the outbox, whatever a future endpoint\'s spec returns', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa');
    const open = (summary) => AUDIT.openIntent(w.db, { key: 'shape000000000000001', actorUid: 'tbadmin', op: 'adminSetLocation', target: { rid }, summary, store: 'rtdb', targetPath: `restaurants/${rid}/identity`, at: ++T });
    for (const [what, summary] of [['a free string', { address_line: 'Calle 9' }], ['a list with a free string', { fields: ['Calle 9'] }], ['a nested object', { location: { lat: 15 } }], ['a key that is not a field name', { 'Calle 9': 1 }], ['a fraction', { lat: 15.5 }]]) {
      await assert.rejects(open(summary), /admin-audit: a summary/, `🔴 ${L}: ${what}`);
    }
    assert.strictEqual(w.db.get('admin_audit_outbox'), null, `🔴 ${L}: nothing written`);
    assert.deepStrictEqual((await open({ fields: ['hub', 'address_line'], expected_version: 3, moved: true })).summary, { fields: ['address_line', 'hub'], expected_version: 3, moved: true }, `🔴 ${L}: names (sorted), a number, a boolean`);
  });

  await cell('AUDIT-SWEEP-BOUNDED: the sweep reads only rows older than two minutes, at most SWEEP_BATCH per pass, oldest first, by the indexed `at` — never the whole outbox', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa');
    const base = ++T;
    for (let i = 0; i < AUDIT.SWEEP_BATCH + 5; i += 1) {
      await AUDIT.openIntent(w.db, { key: `row${String(i).padStart(17, '0')}`, actorUid: 'tbadmin', op: 'adminPublishConfig', target: { rid }, summary: { expected_rev: 1 }, store: 'firestore', targetPath: 'admin_audit_proofs', at: base + i });
    }
    w.db.queries.length = 0;
    const out = await w.sweep(base + AUDIT.SWEEP_BATCH + 4 + AUDIT.SWEEP_AFTER_MS);
    assert.deepStrictEqual(out, { finished: AUDIT.SWEEP_BATCH, pruned: 0 }, `🔴 ${L}: one bounded pass`);
    assert.deepStrictEqual(w.db.queries, [{ path: 'admin_audit_outbox', child: 'at', end: base + AUDIT.SWEEP_BATCH + 4, limit: AUDIT.SWEEP_BATCH, rows: AUDIT.SWEEP_BATCH }, { path: 'admin_audit_done', child: 'done_at', end: base + AUDIT.SWEEP_BATCH + 4 + AUDIT.SWEEP_AFTER_MS - AUDIT.PRUNE_AFTER_MS, limit: AUDIT.SWEEP_BATCH, rows: 0 }], `🔴 ${L}: the two ordered, limited queries`);
    assert.deepStrictEqual(outbox(w.db).sort(), Array.from({ length: 5 }, (_, i) => `row${String(AUDIT.SWEEP_BATCH + i).padStart(17, '0')}`), `🔴 ${L}: the oldest went first; the newest five wait for the next pass`);
    assert.ok(records(w.db).every((x) => x.outcome === 'refused:not_committed'), `🔴 ${L}: never-run attempts are closed as not committed`);
  });

  // ═══ 7. the preview read ═══
  await cell('PREVIEW: the draft phrases through the LIVE renderers over one fixed sample order — the same text a real send produces for that emoji; nothing written, nothing sent; an invalid draft and a non-branch are refused', async (L) => {
    const w = world(); const rid = await stagedBranch(w);
    const before = clone(w.db.root);
    const r = await w.call('adminPreviewMessages', { rid, draft: { items_emoji: '🌮', ack_emoji: '🙌' } });
    assert.strictEqual(r.status, 200, `🔴 ${L}: ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual(Object.keys(r.body).sort(), ['auto_reply', 'order_received'], `🔴 ${L}: the two messages (no pickup-ready)`);
    const live = (emoji) => W.renderTemplate(W.tplOrderReceived({ ...PREV.SAMPLE, restaurantId: rid }), 'Alfa').replace(`${W.itemsEmojiFor(rid)} ${PREV.SAMPLE.itemsText}`, `${emoji} ${PREV.SAMPLE.itemsText}`);
    assert.strictEqual(r.body.order_received, live('🌮'), `🔴 ${L}: the live order-received text with the draft emoji on the items line — and the branch's own brand`);
    assert.strictEqual(r.body.auto_reply, WI.tplShortAck({ ackEmoji: '🙌' }), `🔴 ${L}: the live short reply`);
    assert.strictEqual((await w.call('adminPreviewMessages', { rid, draft: { items_emoji: '🌮', ack_emoji: '' } })).body.auto_reply, '¡Con gusto! ', `🔴 ${L}: an empty reply emoji is allowed, as on save`);
    assert.deepStrictEqual(clone(w.db.root), before, `🔴 ${L}: a read — nothing written, no intent, no record`);
    assert.deepStrictEqual((await w.call('adminPreviewMessages', { rid, draft: { items_emoji: '', ack_emoji: '🙌' } })).body, { error: 'bad_request', field: 'draft.items_emoji' }, `🔴 ${L}: validated as a save validates it`);
    assert.deepStrictEqual((await w.call('adminPreviewMessages', { rid, draft: { items_emoji: '<b>', ack_emoji: '🙌' } })).body, { error: 'bad_request', field: 'draft.items_emoji' }, `🔴 ${L}: no markup`);
    assert.deepStrictEqual((await w.call('adminPreviewMessages', { rid, draft: { items_emoji: '🌮', ack_emoji: '🙌', ready_line: 'x' } })).body, { error: 'bad_request', field: 'draft' }, `🔴 ${L}: only the two previewed phrases`);
    assert.deepStrictEqual(await w.call('adminPreviewMessages', { rid: 'tb_nadie', draft: { items_emoji: '🌮', ack_emoji: '🙌' } }), { status: 404, body: { error: 'not_found' } }, `🔴 ${L}: no such branch`);
    assert.strictEqual((await w.call('adminPreviewMessages', { rid, draft: { items_emoji: '🌮', ack_emoji: '🙌' } }, ++T, 't_staff')).status, 403, `🔴 ${L}: admin only`);
  });

  await cell('PREVIEW-FAILS-CLOSED: if the live renderer ever stops producing the one items line, the preview is an outage (503) — never a message the draft is not in', async (L) => {
    const w = world(); const rid = await stagedBranch(w);
    const args = { rid, itemsEmoji: '🌮', ackEmoji: '🙌' };
    await assert.rejects(PREV.ENDPOINTS.adminPreviewMessages.core({ db: w.db }, args, { render: () => 'Hola\nsin linea de productos\n' }), /no single items line/, `🔴 ${L}: no items line`);
    const twice = `\n${W.itemsEmojiFor(rid)} ${PREV.SAMPLE.itemsText}\n`;
    await assert.rejects(PREV.ENDPOINTS.adminPreviewMessages.core({ db: w.db }, args, { render: () => `Hola${twice}medio${twice}` }), /no single items line/, `🔴 ${L}: two items lines`);
    const ok = await PREV.ENDPOINTS.adminPreviewMessages.core({ db: w.db }, args);
    assert.ok(ok.body.order_received.includes(`\n🌮 ${PREV.SAMPLE.itemsText}\n`) && !ok.body.order_received.includes(`${W.itemsEmojiFor(rid)} ${PREV.SAMPLE.itemsText}`), `🔴 ${L}: the draft emoji replaced the restaurant's own on that line`);
  });

  // ── Codex #702 (G6 S3): ONE fence · ONE complete namespace · the established resolver ──────────────────────────────────────
  const seedIdsOnly = (db) => require('../test/_seed-id-claims').seedIdClaims(db, undefined, { names: false });
  const renameBrandDirect = (db, brandId, name, opId, more = {}) => S.renameBrand(db, { brandId, name, expectedGen: db.get(`brands/${brandId}/projection_gen`), opId, now: ++T, clock: () => T, ...more });
  const resume = (db, brandId) => S.resumeBranchOp(db, { brandId, now: ++T, callId: `resume_${T}`, clock: () => T });
  const founderWorld = async (rid, enrich) => {   // a legacy founder, by the REAL legacy seed (+ the real enrichment)
    const w = world(); const BSt = require('../brands/brand-store');
    const pre = { name: `Fundadora ${rid}`, phone: '+50499990009', hours: H7, hub_lat: 15.5, hub_lng: -88.0, address_line: 'Calle 9', delivery_radius_km: 5, whatsapp_instance: '', whatsapp_enabled: false, active: true, active_changed_at: 1, version: 4 };
    await w.db.ref(`restaurants/${rid}/identity`).set(pre);
    const plan = BSt.planSeedLegacy({ rid, identity: pre, existing: null, nowMs: ++T }); must(plan, 'seed plan'); must(await BSt.applySeedLegacy(w.db, plan), 'legacy seed');
    if (enrich) must(await storeAt(PRE_S3).enrichLegacyIdentity(w.db, { rid, input: { location_name: 'Casa', prep_default_min: 20 }, expectedVersion: 4 }), 'enrich (an older deploy: it reserved no name)');
    return w;
  };

  await cell('FENCE-STALE-DELETE: a delete that paused before releasing its brand NAME, lost its lease, was finished by a resume and saw the brand created AGAIN under the same op id — leaves the new brand its name; nobody else can take it (Codex #702 P1-1)', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa Foods'); const key = `brand_names/${nameKey('Alfa Foods')}`;
    w.db.hooks[key] = async () => {   // c1 is about to remove the name it observed
      T += S.LEASE_MS + 1;
      must(await resume(w.db, 'tb_alfa'), 'setup — the resume finishes the delete');
      assert.deepStrictEqual([w.db.get('brands/tb_alfa'), w.db.get(key)], [null, null], 'setup — brand and name gone');
      await newBrand(w.db, 'tb_alfa', 'Alfa Foods');   // the same brand id, the same creation op id — a new incarnation
    };
    const stale = await S.deleteBranchDraft(w.db, { rid, brandId: 'tb_alfa', now: ++T, clock: () => T });
    assert.strictEqual(stale.ok, false, `setup — the stale delete does not report success: ${JSON.stringify(stale)}`);
    assert.deepStrictEqual([noInc({ k: w.db.get(key) }).k, w.db.get(`${key}/inc`)], [{ brand_id: 'tb_alfa', op_id: 'op_tb_alfa' }, w.db.get('id_claims/tb_alfa/inc')], `🔴 ${L}: the recreated brand still holds its name`);
    assert.deepStrictEqual(await S.createBrandWithDraft(w.db, { brandId: 'tb_otra', brandName: 'ALFA FOODS', input: draftIn('tb_otra', 'Centro'), opId: 'op_tb_otra', callerUid: 'tbadmin', now: ++T, clock: () => T }), { ok: false, error: 'brand_name_taken' }, `🔴 ${L}: another brand cannot take it`);
  });

  await cell('FENCE-RENAME-BACK: a rename that paused before releasing its OLD name, lost its lease and was finished by a resume never releases that name once a LATER rename took it back — brand names and branch names alike (Codex #702 P1-1)', async (L) => {
    {
      const w = world(); await newBrand(w.db, 'tb_alfa', 'Alfa'); const oldKey = `brand_names/${nameKey('Alfa')}`;
      w.db.hooks[oldKey] = async () => {   // c1 is about to release «Alfa»
        T += S.LEASE_MS + 1;
        must(await resume(w.db, 'tb_alfa'), 'setup — the takeover finishes Alfa → Beta');
        must(await renameBrandDirect(w.db, 'tb_alfa', 'Alfa', 'op-back-00001'), 'setup — a later rename back to Alfa');
      };
      const stale = await renameBrandDirect(w.db, 'tb_alfa', 'Beta', 'op-away-00001');
      assert.deepStrictEqual([stale.ok === true && stale.replayed !== true, w.db.get('brands/tb_alfa/name'), noInc(bnames(w.db))], [false, 'Alfa', { [nameKey('Alfa')]: { kind: 'rename', brand_id: 'tb_alfa', op_id: 'op-back-00001' } }], `🔴 ${L}: the brand keeps the name it took back`);
      assert.deepStrictEqual(await S.createBrandWithDraft(w.db, { brandId: 'tb_otra', brandName: 'alfa', input: draftIn('tb_otra', 'Centro'), opId: 'op_tb_otra', callerUid: 'tbadmin', now: ++T, clock: () => T }), { ok: false, error: 'brand_name_taken' }, `🔴 ${L}: nobody else can take it`);
    }
    {
      const w = world(); const rid = await stagedBranch(w); const oldKey = `brand_branch_names/tb_alfa/${nameKey('Centro')}`;
      const renBr = (name, opId) => S.renameBranch(w.db, { rid, name, expectedVersion: w.db.get(`restaurants/${rid}/identity/version`), opId, now: ++T, clock: () => T });
      w.db.hooks[oldKey] = async () => {
        T += S.LEASE_MS + 1;
        must(await resume(w.db, 'tb_alfa'), 'setup — the takeover finishes Centro → Plaza');
        must(await renBr('Centro', 'op-brback-0001'), 'setup — a later rename back to Centro');
      };
      await renBr('Plaza', 'op-braway-0001');
      assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity/location_name`), noInc(names(w.db, 'tb_alfa'))], ['Centro', { [nameKey('Centro')]: { kind: 'rename', rid, op_id: 'op-brback-0001' } }], `🔴 ${L}: the branch keeps the name it took back`);
      assert.deepStrictEqual(await S.createDraft(w.db, { input: draftIn('tb_alfa', 'CENTRO'), opId: 'op_dup', callerUid: 'tbadmin', now: ++T, clock: () => T }), { ok: false, error: 'name_taken' }, `🔴 ${L}: no second branch under that name`);
    }
  });

  await cell('FENCE-EXPIRED-HOLDER: a rename whose holder lost its lease before it reserved the new name never puts its OWN incarnation on the reservation the takeover made — it ends lease_lost having written nothing (Codex #702 P1-1, the one fence)', async (L) => {
    const w = world(); const rid = await stagedBranch(w); const key = `brand_branch_names/tb_alfa/${nameKey('Plaza')}`; let takeover;
    w.db.hooks[key] = async () => {   // c1 is about to reserve «Plaza»
      T += S.LEASE_MS + 1;
      must(await resume(w.db, 'tb_alfa'), 'setup — the takeover finishes the rename'); takeover = w.db.get(`${key}/tok`);
    };
    const stale = await S.renameBranch(w.db, { rid, name: 'Plaza', expectedVersion: w.db.get(`restaurants/${rid}/identity/version`), opId: 'op-expired-001', now: ++T, clock: () => T, callId: 'rename_c1' });
    assert.deepStrictEqual([stale.error, typeof takeover, w.db.get(`${key}/tok`), w.db.get(`restaurants/${rid}/identity/location_name`)], ['lease_lost', 'string', takeover, 'Plaza'], `🔴 ${L}: the reservation stays the takeover's`);
  });

  await cell('FENCE-STALE-RENAME: a brand rename that paused before a branch identity, lost its lease and was finished by a resume writes NOTHING once a newer rename has run — the identity keeps the newer name and is bumped once per rename (Codex #702 P1-2)', async (L) => {
    const w = world(); const rid = await stagedBranch(w); const v0 = w.db.get(`restaurants/${rid}/identity/version`);
    w.db.hooks[`restaurants/${rid}/identity`] = async () => {   // c1 (→ Beta) is about to write this identity
      T += S.LEASE_MS + 1;
      must(await resume(w.db, 'tb_alfa'), 'setup — the takeover finishes → Beta');
      must(await renameBrandDirect(w.db, 'tb_alfa', 'Gamma', 'op-gamma-0001'), 'setup — a newer rename → Gamma');
    };
    const stale = await renameBrandDirect(w.db, 'tb_alfa', 'Beta', 'op-beta-00001');
    const id = w.db.get(`restaurants/${rid}/identity`);
    assert.deepStrictEqual([w.db.get('brands/tb_alfa/name'), id.name, id.version, id.brand_name_gen, stale.error], ['Gamma', 'Gamma', v0 + 2, w.db.get('brands/tb_alfa/projection_gen'), 'lease_lost'], `🔴 ${L}: brand and identity agree on the newer name; one bump per rename`);
  });

  await cell('NAMES-LEGACY-RESERVED: the name seed reserves every EXISTING branch name, a legacy founder\'s included, and a legacy enrichment reserves the name it gives — a sibling can neither be renamed to it nor created under it (Codex #702 P1-3)', async (L) => {
    for (const enrichFirst of [true, false]) {
      const rid = 'tb_casa'; const w = await founderWorld(rid, enrichFirst);
      await ensureSeeded(w.db);
      if (!enrichFirst) must(await S.enrichLegacyIdentity(w.db, { rid, input: { location_name: 'Casa', prep_default_min: 20 }, expectedVersion: 4 }), 'enrich after the seed');
      assert.deepStrictEqual(noInc(names(w.db, rid)), { [nameKey('Casa')]: enrichFirst ? { rid, op_id: 'seed' } : { kind: 'enrich', rid, op_id: 'enrich' } }, `🔴 ${L}: the founder's name is reserved (${enrichFirst ? 'by the seed' : 'by the enrichment'})`);
      assert.deepStrictEqual(await S.createDraft(w.db, { input: draftIn(rid, 'CASA'), opId: 'op_dup', callerUid: 'tbadmin', now: ++T, clock: () => T }), { ok: false, error: 'name_taken' }, `🔴 ${L}: no sibling is created under it`);
      const norte = must(await S.createDraft(w.db, { input: draftIn(rid, 'Norte'), opId: 'op_norte', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'sibling draft').rid;
      must(await S.materializeBranch(w.db, { rid: norte, token: await draftTokenOf(w.db, norte), location: LOC, now: ++T, clock: () => T }), 'sibling materialized');
      const r = await ren(w, norte, 'Casa', w.db.get(`restaurants/${norte}/identity/version`), `op-dup-${enrichFirst ? 'a' : 'b'}-0001`);
      assert.deepStrictEqual([r.status, r.body.error, w.db.get(`restaurants/${norte}/identity/location_name`)], [409, 'name_taken', 'Norte'], `🔴 ${L}: a sibling is not renamed to it`);
    }
    // an enrichment whose name a sibling already holds is refused, and one whose write does not land releases what it reserved
    const w2 = await founderWorld('tb_casa', false); await ensureSeeded(w2.db);
    must(await S.createDraft(w2.db, { input: draftIn('tb_casa', 'Casa'), opId: 'op_sib', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'a sibling draft named Casa');
    assert.deepStrictEqual([await S.enrichLegacyIdentity(w2.db, { rid: 'tb_casa', input: { location_name: 'CASA', prep_default_min: 20 }, expectedVersion: 4 }), w2.db.get('restaurants/tb_casa/identity/location_name')], [{ ok: false, error: 'name_taken' }, null], `🔴 ${L}: the enrichment is refused the sibling's name`);
    assert.strictEqual((await S.enrichLegacyIdentity(w2.db, { rid: 'tb_casa', input: { location_name: 'Matriz', prep_default_min: 20 }, expectedVersion: 9 })).ok, false, 'setup — a stale enrichment');
    assert.strictEqual(w2.db.get(`brand_branch_names/tb_casa/${nameKey('Matriz')}`), null, `🔴 ${L}: a refused enrichment leaves no reservation`);
  });

  await cell('RECEIPT-TARGET: a rename receipt is bound to its kind and its target — the same op id, name and generation sent for ANOTHER brand answers op_conflict, never the first brand\'s outcome (Codex #702 P2-4)', async (L) => {
    const w = world(); await newBrand(w.db, 'tb_alfa', 'Alfa'); await newBrand(w.db, 'tb_beta', 'Beta');
    const g = genOf(w.db, 'tb_alfa'); assert.strictEqual(genOf(w.db, 'tb_beta'), g, 'setup — both at the same generation');
    assert.strictEqual((await renB(w, 'tb_alfa', 'Zeta', g, 'op-same-00001')).status, 200, 'setup — the first brand renamed');
    const b0 = JSON.stringify(w.db.get('brands/tb_beta'));
    assert.deepStrictEqual([await renB(w, 'tb_beta', 'Zeta', g, 'op-same-00001'), JSON.stringify(w.db.get('brands/tb_beta')), w.db.get('admin_ops/op-same-00001/brand_id')], [{ status: 409, body: { error: 'op_conflict' } }, b0, 'tb_alfa'], `🔴 ${L}: op_conflict, the second brand untouched, the receipt still the first brand's`);
  });

  await cell('NAMES-GATE: before the name seed NOTHING reserves a name — a new brand, a new branch and a branch rename all answer names_not_seeded and write nothing (Codex #702 P2-5)', async (L) => {
    const w = await founderWorld('tb_casa', true); await seedIdsOnly(w.db);
    must(await storeAt(PRE_S3).createBrandWithDraft(w.db, { brandId: 'tb_alpha', brandName: 'Alpha', input: draftIn('tb_alpha', 'Centro'), opId: 'op_tb_alpha', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'an older deploy\'s brand');
    const before = JSON.stringify(w.db.get(''));
    const tries = [
      await S.createBrandWithDraft(w.db, { brandId: 'tb_gemela', brandName: 'ALPHA', input: draftIn('tb_gemela', 'Centro'), opId: 'op_tb_gemela', callerUid: 'tbadmin', now: ++T, clock: () => T }),
      await S.createDraft(w.db, { input: draftIn('tb_casa', 'Norte'), opId: 'op_norte', callerUid: 'tbadmin', now: ++T, clock: () => T }),
      await S.renameBranch(w.db, { rid: 'tb_casa', name: 'Matriz', expectedVersion: 5, opId: 'op-early-0001', now: ++T, clock: () => T }),
    ];
    assert.deepStrictEqual([tries, JSON.stringify(w.db.get(''))], [[1, 2, 3].map(() => ({ ok: false, error: 'names_not_seeded' })), before], `🔴 ${L}: refused, the whole database as before`);
    await require('../test/_seed-id-claims').seedNames(w.db, T);
    assert.ok((await S.createDraft(w.db, { input: draftIn('tb_casa', 'Norte'), opId: 'op_norte', callerUid: 'tbadmin', now: ++T, clock: () => T })).ok, `🔴 ${L}: after the seed the same create runs`);
  });

  await cell('BRN-LEGACY-IDENTITY: a brand rename reaches a legacy founder\'s identity that carries no brand_id (the established resolver, never brand_id presence); an identity that does not resolve to the brand refuses BEFORE anything is written (Codex #702 P2-6)', async (L) => {
    const w = await founderWorld('tb_casa', false); await ensureSeeded(w.db);
    assert.strictEqual(w.db.get('restaurants/tb_casa/identity/brand_id'), null, 'setup — an unenriched legacy identity');
    const g = genOf(w.db, 'tb_casa') || 0;   // a legacy brand record carries no generation yet
    assert.strictEqual((await renB(w, 'tb_casa', 'Casa Nueva', g, 'op-legacyb-001')).status, 200, `🔴 ${L}: the rename`);
    assert.deepStrictEqual([w.db.get('brands/tb_casa/name'), w.db.get('restaurants/tb_casa/identity/name'), w.db.get('restaurants/tb_casa/identity/version')], ['Casa Nueva', 'Casa Nueva', 5], `🔴 ${L}: the founder's identity carries the new name, version + 1`);
    // FAULT (hand-written: no writer produces it): the listed identity claims another brand
    await w.db.ref('restaurants/tb_casa/identity/brand_id').set('tb_ajena');
    const before = JSON.stringify([w.db.get('brands'), w.db.get('restaurants'), bnames(w.db)]);
    assert.deepStrictEqual([await renB(w, 'tb_casa', 'Otra Casa', g + 1, 'op-legacyb-002'), JSON.stringify([w.db.get('brands'), w.db.get('restaurants'), bnames(w.db)]), w.db.get('brand_ops')], [{ status: 409, body: { error: 'membership_conflict' } }, before, null], `🔴 ${L}: refused before any write`);
  });

  await cell('SEED-NAMES-SAFE: the name seed handles a brand called «Constructor» (own-key lookups only), and over a malformed root it refuses with a finding and writes NO marker (Codex #702 P2-7, P2-8)', async (L) => {
    const w = world(); await seedIdsOnly(w.db);
    must(await storeAt(PRE_S3).createBrandWithDraft(w.db, { brandId: 'tb_ctor', brandName: 'Constructor', input: draftIn('tb_ctor', 'Centro'), opId: 'op_tb_ctor', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'a brand named Constructor');
    const dry = await brandsAdmin(w.db, 'seed-names', false);
    assert.deepStrictEqual([dry.code, dry.out.to_write, dry.out.conflicts], [0, 1, []], `🔴 ${L}: the dry run plans it`);
    for (const [path, bad] of [['brands', 'x'], ['brand_names', 7], ['brand_branch_names', true]]) {   // FAULT: a scalar where a map belongs
      const keep = w.db.get(path); await w.db.ref(path).set(bad);
      const r = await brandsAdmin(w.db, 'seed-names', true);
      assert.deepStrictEqual([r.code, r.out.refused, r.out.findings.map((f) => f.code), w.db.get('brand_names_meta')], [1, 'root_invalid', [path === 'brands' ? 'brands_root_invalid' : 'root_invalid'], null], `🔴 ${L}: ${path} malformed — refused, no marker`);
      if (keep == null) await w.db.ref(path).remove(); else await w.db.ref(path).set(keep);
    }
    const done = await brandsAdmin(w.db, 'seed-names', true);
    assert.deepStrictEqual([done.code, done.out.seeded, w.db.get('brand_names/constructor')], [0, true, { brand_id: 'tb_ctor', op_id: 'seed' }], `🔴 ${L}: the apply reserves «constructor» and sets the marker`);
  });

  // ── Codex #705 (G6 S3): WHO OWNS A NAME RESERVATION — the allocator's entry, per-attempt tokens, enrichment under the brand lock ──
  const enrichCasa = (db, more = {}) => S.enrichLegacyIdentity(db, { rid: 'tb_casa', input: { location_name: 'Casa', prep_default_min: 20 }, expectedVersion: 4, now: ++T, clock: () => T, ...more });

  await cell('OWN-OPID-REUSE: a create that reuses a RENAME\'s op id owns nothing of that rename — a draft under the renamed branch\'s name is refused name_taken and the reservation is untouched (Codex #705 P1-1)', async (L) => {
    const w = world(); const rid = await stagedBranch(w);
    must(await S.renameBranch(w.db, { rid, name: 'Plaza', expectedVersion: w.db.get(`restaurants/${rid}/identity/version`), opId: 'shared_op_1', now: ++T, clock: () => T }), 'setup — Centro → Plaza under shared_op_1');
    const before = JSON.stringify([names(w.db, 'tb_alfa'), w.db.get('restaurants')]);
    assert.deepStrictEqual(await S.createDraft(w.db, { input: draftIn('tb_alfa', 'Plaza'), opId: 'shared_op_1', callerUid: 'tbadmin', now: ++T, clock: () => T }), { ok: false, error: 'name_taken' }, `🔴 ${L}: the create is refused`);
    assert.deepStrictEqual([JSON.stringify([names(w.db, 'tb_alfa'), w.db.get('restaurants')]), (await checkBrand(w.db, 'tb_alfa', { now: T })).findings], [before, []], `🔴 ${L}: the branch keeps its reservation, no second «Plaza», the check is clean`);
  });

  await cell('ENRICH-LOCKED: a legacy enrichment runs under its brand\'s lock with its own attempt token — a second one meanwhile is brand_busy; one interrupted after its write is finished by a resume; a takeover leaves the expired holder nothing to remove; one whose write does not land releases exactly its own reservation (Codex #705 P1-2)', async (L) => {
    const ID = 'restaurants/tb_casa/identity'; const casa = { [nameKey('Casa')]: { kind: 'enrich', rid: 'tb_casa', op_id: 'enrich' } };
    const fresh = async () => { const w = await founderWorld('tb_casa', false); await ensureSeeded(w.db); return w; };
    {
      const w = await fresh(); let second;
      w.db.hooks[ID] = async () => { second = await enrichCasa(w.db); };   // the first is about to write the identity
      const first = await enrichCasa(w.db);
      assert.deepStrictEqual([first, second.error, noInc(names(w.db, 'tb_casa')), w.db.get('brand_ops')], [{ ok: true, version: 5 }, 'brand_busy', casa, null], `🔴 ${L}: one at a time — the winner keeps its reservation`);
      assert.deepStrictEqual(await S.createDraft(w.db, { input: draftIn('tb_casa', 'CASA'), opId: 'op_dup', callerUid: 'tbadmin', now: ++T, clock: () => T }), { ok: false, error: 'name_taken' }, `🔴 ${L}: no sibling under the founder's name`);
    }
    {
      const w = await fresh(); w.db.failAfter[ID] = true;   // dies right after the identity write
      await assert.rejects(enrichCasa(w.db), /crash after/, 'setup — interrupted');
      T += S.LEASE_MS + 1;
      assert.deepStrictEqual([await resume(w.db, 'tb_casa'), w.db.get(`${ID}/version`), noInc(names(w.db, 'tb_casa')), w.db.get('brand_ops')], [{ ok: true, version: 5 }, 5, casa, null], `🔴 ${L}: a resume finishes it — one version, one reservation`);
    }
    {
      const w = await fresh(); let tok;
      w.db.hooks[ID] = async () => { T += S.LEASE_MS + 1; must(await resume(w.db, 'tb_casa'), 'setup — the takeover finishes'); tok = w.db.get(`brand_branch_names/tb_casa/${nameKey('Casa')}/tok`); };
      const stale = await enrichCasa(w.db);
      assert.deepStrictEqual([stale.error, typeof tok, w.db.get(`brand_branch_names/tb_casa/${nameKey('Casa')}/tok`), w.db.get(`${ID}/location_name`), w.db.get(`${ID}/version`)], ['lease_lost', 'string', tok, 'Casa', 5], `🔴 ${L}: the expired holder removed nothing`);
    }
    {
      const w = await fresh();
      w.db.hooks[ID] = async () => { must(await S.bumpIdentityVersion(w.db, { rid: 'tb_casa', expectedVersion: 4 }), 'setup — the identity moved meanwhile'); };
      assert.deepStrictEqual([await enrichCasa(w.db), names(w.db, 'tb_casa'), w.db.get('brand_ops'), w.db.get(`${ID}/location_name`)], [{ ok: false, error: 'stale_branch' }, null, null, null], `🔴 ${L}: a write that does not land releases its reservation and the lock`);
    }
  });

  await cell('FENCE-SUPERSEDED-TAKEOVER: a takeover that was itself superseded — paused right before the reservation while a LATER takeover finished — neither re-stamps the later holder\'s reservation nor recreates one that has since moved on (Codex #705 P2-3)', async (L) => {
    for (const dies of ['after reserving', 'before reserving']) for (const onward of [false, true]) {
      const w = world(); const rid = await stagedBranch(w); const key = `brand_branch_names/tb_alfa/${nameKey('Plaza')}`; const v = w.db.get(`restaurants/${rid}/identity/version`);
      w.db.hooks[dies === 'after reserving' ? `restaurants/${rid}/identity` : key] = async () => { throw new Error('c1 dies'); };
      await assert.rejects(S.renameBranch(w.db, { rid, name: 'Plaza', expectedVersion: v, opId: 'op-c1-000001', now: ++T, clock: () => T }), /c1 dies/, 'setup — c1 interrupted');
      let done = false; let after;
      const fire = async () => {   // c2 stands right before the reservation: c3 takes the op over and finishes it
        if (done) return; done = true; T += S.LEASE_MS + 1;
        must(await resume(w.db, 'tb_alfa'), 'setup — c3 finishes the rename');
        if (onward) must(await S.renameBranch(w.db, { rid, name: 'Sur', expectedVersion: v + 1, opId: 'op-onward-001', now: ++T, clock: () => T }), 'setup — renamed onward');
        after = JSON.stringify(names(w.db, 'tb_alfa'));
      };
      w.db.hooks[key] = fire;
      const paused = { ...w.db, ref: (p) => { const r = w.db.ref(p); if (p === `${key}/inc`) { const once = r.once.bind(r); r.once = async (...a) => { await fire(); return once(...a); }; } return r; } };
      T += S.LEASE_MS + 1;
      const c2 = await S.resumeBranchOp(paused, { brandId: 'tb_alfa', now: ++T, callId: `resume_c2_${T}`, clock: () => T });
      assert.deepStrictEqual([done, c2.error, JSON.stringify(names(w.db, 'tb_alfa')), Object.keys(names(w.db, 'tb_alfa'))], [true, 'lease_lost', after, [nameKey(onward ? 'Sur' : 'Plaza')]], `🔴 ${L}: c1 dies ${dies}, ${onward ? 'renamed onward' : 'c3 holds it'} — c2 changed nothing`);
      if (onward) assert.ok((await S.createDraft(w.db, { input: draftIn('tb_alfa', 'Plaza'), opId: 'op_free', callerUid: 'tbadmin', now: ++T, clock: () => T })).ok, `🔴 ${L}: the abandoned name is free (c1 dies ${dies})`);
    }
  });

  await cell('NAMES-GATE-RESUME: the name-seed gate lives in the resumable step — a branch rename an OLDER deploy left interrupted before the seed is refused names_not_seeded when resumed, nothing renamed, the lock released (Codex #705 P2-4)', async (L) => {
    const OLD = storeAt('69655e368'); const w = world(); await seedIdsOnly(w.db);
    const rid = must(await OLD.createBrandWithDraft(w.db, { brandId: 'tb_alfa', brandName: 'Alfa', input: draftIn('tb_alfa', 'Centro'), opId: 'op_tb_alfa', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'an older deploy\'s brand').rid;
    must(await OLD.materializeBranch(w.db, { rid, token: await draftTokenOf(w.db, rid), location: LOC, now: ++T, clock: () => T }), 'materialized');
    w.db.hooks['brand_ops/tb_alfa'] = async () => { w.db.hooks['brand_ops/tb_alfa'] = async () => { throw new Error('dies'); }; };   // the lock is taken, then the holder dies
    await assert.rejects(OLD.renameBranch(w.db, { rid, name: 'Plaza', expectedVersion: w.db.get(`restaurants/${rid}/identity/version`), opId: 'op-old-000001', now: ++T, clock: () => T }), /dies/, 'setup — interrupted right after the lock');
    assert.deepStrictEqual([w.db.get('brand_ops/tb_alfa/kind'), w.db.get('brand_names_meta')], ['rename_branch', null], 'setup — an interrupted rename, no seed marker');
    const before = JSON.stringify([names(w.db, 'tb_alfa'), w.db.get('restaurants')]);
    T += S.LEASE_MS + 1;
    assert.deepStrictEqual([await resume(w.db, 'tb_alfa'), JSON.stringify([names(w.db, 'tb_alfa'), w.db.get('restaurants')]), w.db.get('brand_ops')], [{ ok: false, error: 'names_not_seeded' }, before, null], `🔴 ${L}: refused on resume, nothing written, the lock released`);
  });

  finished = true;
  console.log(fails.length ? `\nadmin-writes: ${fails.length} FAILED\n  ${fails.join('\n  ')}` : `\nadmin-writes: OK (${n})`);
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
