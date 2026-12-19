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
const { readyReaders } = require('../test/_ready-readers');   // G6 S5a: setup activations of cells that are not about readiness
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
const ensureSeeded = async (db) => { if ((await db.ref('id_claims_meta/seeded').once('value')).val() == null) await require('../test/_seed-id-claims').seedIdClaims(db); };
async function newBrand(db, brandId, name, branch = 'Centro') { await ensureSeeded(db); return must(await S.createBrandWithDraft(db, { brandId, brandName: name, input: draftIn(brandId, branch), opId: `op_${brandId}`, callerUid: 'tbadmin', now: ++T, clock: () => T }), `create ${brandId}`).rid; }
const { draftTokenOf } = require('../test/_draft-token');
const P = require('../branches/branch-ops');
// a brand whose first branch is already staged, by the shared writer the CLI runs (no admin call: no audit rows in the world)
async function firstStaged(db, brandId, name) { const rid = await newBrand(db, brandId, name); must(await S.materializeBranch(db, { rid, token: await draftTokenOf(db, rid), location: LOC, now: ++T, clock: () => T }), `materialize ${rid}`); return rid; }
// a brand's SECOND draft: the brand record does not list it until its materialize stages it (the first branch is listed from creation)
// B13 S5b: a brand goes ONLY through the brand delete (the real store op with its real effects)
const dropBrand = (db, brandId) => require('../test/_delete-brand').dropBrand(db, brandId, { now: ++T, clock: () => T });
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
    assert.deepStrictEqual(w.db.get(`restaurants/${rid}/audit_keys`), { [k1]: { new_rev: 1 } }, `🔴 ${L}: the sweep leaves the proof exactly as written (only an op that asks for it gets a settled mark)`);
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
    await require('../test/_pricing-live').live(w.db);   // B5: after the pricing migration — the activation flag is set (the real writer)
    const act = await S.activateBrand(w.db, { brandId: 'tb_marca', open: [zeta], now: ++T, clock: () => T, readers: readyReaders(portalReaders(w.db, 'tb_marca')) });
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
  // r-simplify (owner 2026-12-06): NO name reservation exists. A brand's names are its ACTUAL branches' (identity, else draft), by nameKey.
  const names = (db, brandId) => Object.entries(db.get('restaurants') || {}).map(([r, n]) => (isObjT(n.identity)
    ? (n.identity.brand_id === brandId || (n.identity.brand_id == null && r === brandId) ? n.identity.location_name : null)
    : (isObjT(n.draft) && n.draft.brand_id === brandId ? n.draft.location_name : null))).filter((x) => typeof x === 'string').map(nameKey).sort();
  const noStores = (db) => [db.get('brand_branch_names'), db.get('brand_names'), db.get('brand_names_meta')];   // nothing ever writes the retired stores
  const ren = (w, rid, name, expected, opId, at) => w.call('adminRename', { kind: 'branch', id: rid, name, expected, op_id: opId }, at);
  await cell('REN-BRANCH: a branch rename is one audited lifecycle op — the identity carries the new name at version + 1, the old name is free again (no reservation exists anywhere), the projection is republished, and a past order is byte-identical', async (L) => {
    const w = world(); const rid = await stagedBranch(w);
    await w.db.ref('orders/o_past').set({ restaurant_id: rid, status: 'delivered', restaurant_name: 'Alfa', location_name: 'Centro', total: 250 });   // (the order writers are not this slice's)
    const order0 = JSON.stringify(w.db.get('orders/o_past'));
    const at = ++T;
    assert.deepStrictEqual(await ren(w, rid, 'Plaza Norte', 1, 'op-rename-0001', at), { status: 200, body: { ok: true, kind: 'branch', id: rid, version: 2, outcome: 'committed' } }, `🔴 ${L}: the reply`);
    const k = w.lastKey(); const id = w.db.get(`restaurants/${rid}/identity`);
    assert.deepStrictEqual([id.location_name, id.version, id.audit_keys[k]], ['Plaza Norte', 2, { prior_rev: 1, new_rev: 2 }], `🔴 ${L}: name, version, and the proof — one identity write`);
    assert.deepStrictEqual([names(w.db, 'tb_alfa'), noStores(w.db)], [[nameKey('Plaza Norte')], [null, null, null]], `🔴 ${L}: the brand's only name is the new one; no reservation store was written`);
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
    await require('../test/_pricing-live').live(w.db);   // B5: after the pricing migration — the activation flag is set (the real writer)
    must(await S.activateBrand(w.db, { brandId: 'tb_alfa', open: [rid], now: ++T, clock: () => T, readers: readyReaders(portalReaders(w.db, 'tb_alfa')) }), 'activate');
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
  await cell('REN-REFUSALS: a name another branch of the brand holds is name_taken (case and spacing do not make it new) with nothing changed; the same name is noop; a draft or unknown id is 404 before any attempt; a case-only change renames the identity', async (L) => {
    const w = world(); const rid = await stagedBranch(w); const norte = await secondDraft(w.db, 'tb_alfa', 'Norte');
    const before = JSON.stringify([w.db.get('restaurants'), names(w.db, 'tb_alfa')]);
    for (const taken of ['Norte', 'NORTE', 'norte']) {
      assert.deepStrictEqual(await ren(w, rid, taken, 1, `op-taken-${taken}-01`), { status: 409, body: { error: 'name_taken' } }, `🔴 ${L}: «${taken}»`);
      assert.deepStrictEqual([JSON.stringify([w.db.get('restaurants'), names(w.db, 'tb_alfa')]), w.db.get('brand_ops'), w.db.get('admin_ops'), recordOf(w.db, w.lastKey()).outcome], [before, null, null, 'refused:name_taken'], `🔴 ${L}: «${taken}» — nothing changed, no lock, no receipt`);
    }
    assert.deepStrictEqual(await ren(w, rid, 'Centro', 1, 'op-noop-00001'), { status: 409, body: { error: 'noop' } }, `🔴 ${L}: the same name`);
    const nOut = outbox(w.db).length + records(w.db).length;
    assert.deepStrictEqual(await ren(w, 'tb_nadie', 'Sur', 1, 'op-nadie-0001'), { status: 404, body: { error: 'not_found' } }, `🔴 ${L}: an unknown id`);
    assert.deepStrictEqual(await ren(w, 'tb_nadie', 'Sur', 'd.op_x.inc_x.0', 'op-nadie-0002'), { status: 404, body: { error: 'not_found' } }, `🔴 ${L}: an unknown id, named with a draft token`);
    assert.strictEqual(outbox(w.db).length + records(w.db).length, nOut, `🔴 ${L}: no attempt recorded for either`);
    // G6-b: a DRAFT is renamed with its draft token — the identity version a materialized branch uses never fits one (and the reverse)
    const draftBefore = JSON.stringify(w.db.get(`restaurants/${norte}`));
    assert.deepStrictEqual(await ren(w, norte, 'Sur', 1, 'op-draft-0001'), { status: 409, body: { error: 'stale_branch' } }, `🔴 ${L}: an integer on a draft`);
    assert.deepStrictEqual(await ren(w, rid, 'Sur', (await branchOf(w, 'tb_alfa', norte)).draft_token, 'op-draft-0002'), { status: 409, body: { error: 'stale_branch' } }, `🔴 ${L}: a draft token on a materialized branch`);
    assert.deepStrictEqual([JSON.stringify(w.db.get(`restaurants/${norte}`)), w.db.get(`restaurants/${rid}/identity/location_name`), w.db.get('brand_ops'), w.db.get('admin_ops')], [draftBefore, 'Centro', null, null], `🔴 ${L}: neither renamed; no lock, no receipt`);
    for (const bad of ['', 'x', 'd.', 1.5, null, true, 'd.a b.c.0']) {
      assert.deepStrictEqual(await w.call('adminRename', { kind: 'branch', id: norte, name: 'Sur', expected: bad, op_id: 'op-exp-000002' }), { status: 400, body: { error: 'bad_request', field: 'expected' } }, `🔴 ${L}: expected ${JSON.stringify(bad)}`);
    }
    assert.deepStrictEqual(await w.call('adminRename', { kind: 'brand', id: 'tb_alfa', name: 'Beta', expected: 'd.op_x.inc_x.0', op_id: 'op-exp-000003' }), { status: 400, body: { error: 'bad_request', field: 'expected' } }, `🔴 ${L}: a brand never takes a token`);
    for (const [body, field] of [[{ kind: 'marca', id: rid, name: 'X', expected: 1, op_id: 'op-kind-00001' }, 'kind'], [{ kind: 'branch', id: rid, name: ' X', expected: 1, op_id: 'op-name-00001' }, 'name'],
      [{ kind: 'branch', id: rid, name: 'X', expected: 0, op_id: 'op-exp-000001' }, 'expected'], [{ kind: 'branch', id: rid, name: 'X', expected: 1, op_id: 'short' }, 'op_id']]) {
      assert.deepStrictEqual(await w.call('adminRename', body), { status: 400, body: { error: 'bad_request', field } }, `🔴 ${L}: ${field}`);
    }
    // case only: the key stays, the entry stays, the identity is renamed
    assert.strictEqual(nameKey('Centro'), nameKey('CENTRO'), 'premise — case does not change the key');
    const entries = JSON.stringify(names(w.db, 'tb_alfa'));
    assert.deepStrictEqual((await ren(w, rid, 'CENTRO', 1, 'op-case-00001')).body, { ok: true, kind: 'branch', id: rid, version: 2, outcome: 'committed' }, `🔴 ${L}: a case-only rename`);
    assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity/location_name`), JSON.stringify(names(w.db, 'tb_alfa'))], ['CENTRO', entries], `🔴 ${L}: renamed; the brand's names (by key) unchanged`);
  });
  await cell('REN-PROJECTION: adminGetBrand says whether the public projection carries the LATEST committed names — false before the brand is ever projected, true once published, false after a rename whose publish was deferred (branch and brand alike), true again when the republish lands; a draft or staged rename never turns it false', async (L) => {
    const w = world(); const rid = await stagedBranch(w);
    const proj = async () => (await detail(w, 'tb_alfa')).brand.projection;
    assert.strictEqual((await proj()).published, w.db.get('public/brands/tb_alfa') != null, `🔴 ${L}: a brand with no member branch yet reads what its projection is`);
    await owner(w.db, 'tb_alfa', 'ownerAA');
    await w.db.ref(`restaurants/${rid}/handhelds/h1`).set({ kind: 'handheld', last_seen: T });
    await w.db.ref('menus/tb_alfa').set({ published: true });
    await require('../test/_pricing-live').live(w.db);   // B5: after the pricing migration — the activation flag is set (the real writer)
    must(await S.activateBrand(w.db, { brandId: 'tb_alfa', open: [rid], now: ++T, clock: () => T, readers: readyReaders(portalReaders(w.db, 'tb_alfa')) }), 'activate');   // G6 S5a: not a readiness cell — the four cross-store facts answer READY (test/_ready-readers.js)
    assert.strictEqual((await proj()).published, false, `🔴 ${L}: activated, not yet projected`);
    const PUB = require('../portal/projection-publish');
    let tp = ++T;   // the server time of each publish below (the endpoint calls move T themselves)
    assert.strictEqual(await PUB.publishAfterCommit({ db: w.db, now: () => tp }, 'tb_alfa', rid), 'published', 'setup — the CLI\'s publish step');
    assert.deepStrictEqual(await proj(), { published: true, at: tp }, `🔴 ${L}: projected, at the time of that publish`);
    // a branch rename whose publish dies: the reply says deferred, and the read says NOT published until the republish lands
    const die = () => { w.db.hooks['public/brands/tb_alfa'] = async () => { throw new Error('publish died'); }; };
    die();
    const [r1] = await quiet(() => ren(w, rid, 'Plaza Norte', w.db.get(`restaurants/${rid}/identity/version`), 'op-proj-00001'));
    assert.deepStrictEqual([r1.status, r1.body.outcome, JSON.stringify(w.db.get('public/brands/tb_alfa')).includes('Plaza Norte')], [200, 'committed_publication_deferred', false], `🔴 ${L}: the rename stands, the projection is behind`);
    assert.deepStrictEqual(await proj(), { published: false, at: tp }, `🔴 ${L}: the read says so — and still states WHEN the projection it has was written (null is only for a time nobody recorded; Codex #823 P3)`);
    tp = ++T; assert.strictEqual(await PUB.publishAfterCommit({ db: w.db, now: () => tp }, 'tb_alfa', rid), 'published', 'the resync');
    assert.deepStrictEqual([await proj(), JSON.stringify(w.db.get('public/brands/tb_alfa')).includes('Plaza Norte')], [{ published: true, at: tp }, true], `🔴 ${L}: published again, with the new name, at the time of the REPUBLISH`);
    const atNorte = tp;
    tp = ++T; assert.strictEqual(await PUB.publishAfterCommit({ db: w.db, now: () => tp }, 'tb_alfa', rid), 'published', 'a publish that changes nothing');
    assert.deepStrictEqual(await proj(), { published: true, at: atNorte }, `🔴 ${L}: a publish with nothing new does not move the time`);
    // a brand rename, the same way
    die();
    const gen = (await detail(w, 'tb_alfa')).brand.generation;
    const [r2] = await quiet(() => w.call('adminRename', { kind: 'brand', id: 'tb_alfa', name: 'Alfa Dos', expected: gen, op_id: 'op-proj-00002' }));
    assert.deepStrictEqual([r2.status, r2.body.outcome, await proj()], [200, 'committed_publication_deferred', { published: false, at: atNorte }], `🔴 ${L}: a brand rename with a deferred publish — behind, with the stored time: ${JSON.stringify(r2.body)}`);
    tp = ++T; assert.strictEqual(await PUB.publishAfterCommit({ db: w.db, now: () => tp }, 'tb_alfa'), 'published', 'the resync');
    assert.deepStrictEqual([await proj(), w.db.get('public/brands/tb_alfa/name')], [{ published: true, at: tp }, 'Alfa Dos'], `🔴 ${L}: published again`);
    // a draft is not in the projection: its rename changes nothing there
    const norte = await secondDraft(w.db, 'tb_alfa', 'Norte');
    assert.strictEqual((await ren(w, norte, 'Oriente', (await branchOf(w, 'tb_alfa', norte)).draft_token, 'op-proj-00003')).status, 200, L);
    assert.strictEqual((await proj()).published, true, `🔴 ${L}: a draft rename leaves it published`);
    assert.deepStrictEqual(Object.keys(await proj()).sort(), ['at', 'published'], `🔴 ${L}: exactly the two fields`);
  });
  // ═══ G6-b — the rename of a DRAFT branch (portal-ui wire contract 2026-12-12): `expected` = the draft token adminGetBrand serves ═══
  const tok = async (w, rid) => (await branchOf(w, 'tb_alfa', rid)).draft_token;
  const dren = async (w, rid, name, opId, at, token) => ren(w, rid, name, token === undefined ? await tok(w, rid) : token, opId, at);
  await cell('REN-DRAFT: a draft is renamed by ONE audited write under the brand lock — the draft carries the new name at version + 1, the reply carries the ROTATED draft token (no version), nothing is published, the proof sits beside the draft, and the renamed draft materializes with that token', async (L) => {
    const w = world(); await stagedBranch(w); const rid = await secondDraft(w.db, 'tb_alfa', 'Norte');
    const t0 = await tok(w, rid); const d0 = w.db.get(`restaurants/${rid}/draft`); const v0 = P.draftVersion(d0);
    const pub0 = JSON.stringify(w.db.get('public')); const at = ++T;
    const r = await ren(w, rid, 'Plaza Norte', t0, 'op-dren-00001', at);
    const d1 = w.db.get(`restaurants/${rid}/draft`); const k = w.lastKey();
    assert.deepStrictEqual(r, { status: 200, body: { ok: true, kind: 'branch', id: rid, draft_token: P.draftToken(d1), outcome: 'committed' } }, `🔴 ${L}: the reply`);
    assert.ok(r.body.draft_token !== t0 && typeof r.body.draft_token === 'string', `🔴 ${L}: the token rotated`);
    assert.deepStrictEqual(d1, { ...d0, location_name: 'Plaza Norte', version: v0 + 1 }, `🔴 ${L}: the draft: the name and version + 1, nothing else`);
    assert.deepStrictEqual([w.db.get(`restaurants/${rid}/audit_keys/${k}`), w.db.get(`restaurants/${rid}/identity`), w.db.get('brand_ops'), JSON.stringify(w.db.get('public'))], [{ prior_rev: v0, new_rev: v0 + 1 }, null, null, pub0], `🔴 ${L}: the proof beside the draft; no identity; lock free; nothing published`);
    const rec = recordOf(w.db, k);
    assert.deepStrictEqual([rec.op, rec.outcome, rec.prior_rev, rec.new_rev, rec.target, rec.summary], ['adminRename', 'committed', v0, v0 + 1, { rid, brand_id: 'tb_alfa' }, { fields: ['location_name'] }], `🔴 ${L}: the record`);
    assert.ok(!JSON.stringify([w.db.get('admin_audit'), w.db.get('admin_audit_last')]).includes('Plaza'), `🔴 ${L}: no name in the audit`);
    const row = await branchOf(w, 'tb_alfa', rid);
    assert.deepStrictEqual([row.lifecycle, row.name, row.draft_token], ['draft', 'Plaza Norte', r.body.draft_token], `🔴 ${L}: the admin read serves the name and the same token`);
    assert.deepStrictEqual((await checkBrand(w.db, 'tb_alfa', { now: at })).findings, [], `🔴 ${L}: the consistency check is clean`);
    const m = await w.call('adminMaterialize', { rid, draft_token: r.body.draft_token, location: LOC });
    assert.deepStrictEqual([m.status, w.db.get(`restaurants/${rid}/identity/location_name`), w.db.get(`restaurants/${rid}/draft`)], [200, 'Plaza Norte', null], `🔴 ${L}: materialized under its new name: ${JSON.stringify(m.body)}`);
  });
  await cell('REN-DRAFT-REPLAY: the same op_id + request after a lost reply answers the SAME token and writes nothing; another request on that id is op_conflict; a stale token is stale_branch and leaves no receipt', async (L) => {
    const w = world(); await stagedBranch(w); const rid = await secondDraft(w.db, 'tb_alfa', 'Norte'); const t0 = await tok(w, rid);
    const first = await ren(w, rid, 'Plaza Norte', t0, 'op-dren-00001');
    assert.strictEqual(first.status, 200, `${L}: ${JSON.stringify(first.body)}`);
    const after = JSON.stringify(w.db.get(`restaurants/${rid}`));
    assert.deepStrictEqual(w.db.get('admin_ops/op-dren-00001').result, { ok: true, rid, draft_token: first.body.draft_token }, `🔴 ${L}: the receipt is retained with the outcome`);
    assert.deepStrictEqual(await ren(w, rid, 'Plaza Norte', t0, 'op-dren-00001'), first, `🔴 ${L}: the retry — the same 200, never stale_branch`);
    assert.deepStrictEqual([JSON.stringify(w.db.get(`restaurants/${rid}`)), recordOf(w.db, w.lastKey()).outcome], [after, 'refused:replayed'], `🔴 ${L}: nothing written by the retry; its record says so`);
    assert.deepStrictEqual(await ren(w, rid, 'Otra', t0, 'op-dren-00001'), { status: 409, body: { error: 'op_conflict' } }, `🔴 ${L}: the id is bound to its request`);
    assert.deepStrictEqual(await ren(w, rid, 'Otra', t0, 'op-dren-00002'), { status: 409, body: { error: 'stale_branch' } }, `🔴 ${L}: a new request with the old token`);
    assert.deepStrictEqual([w.db.get('admin_ops/op-dren-00002'), w.db.get(`restaurants/${rid}/draft/location_name`), w.db.get('brand_ops')], [null, 'Plaza Norte', null], `🔴 ${L}: a refusal leaves no receipt, no change, no lock`);
    const again = await ren(w, rid, 'Otra', first.body.draft_token, 'op-dren-00002');
    assert.deepStrictEqual([again.status, again.body.draft_token === first.body.draft_token, w.db.get(`restaurants/${rid}/draft/location_name`)], [200, false, 'Otra'], `🔴 ${L}: …so the same id is usable for the corrected request`);
  });
  await cell('REN-DRAFT-REPLAY-DELETED: a completed draft rename is replayed from its receipt even after the draft was DELETED — the same 200, nothing written; any OTHER request for the deleted draft (on that id or a new one) is 404 (Codex #823 P2)', async (L) => {
    const w = world(); await stagedBranch(w); const rid = await secondDraft(w.db, 'tb_alfa', 'Norte'); const t0 = await tok(w, rid);
    const first = await ren(w, rid, 'Plaza Norte', t0, 'op-ddel-00001');
    assert.strictEqual(first.status, 200, `${L}: ${JSON.stringify(first.body)}`);
    must(await S.deleteBranchDraft(w.db, { rid, brandId: 'tb_alfa', now: ++T, clock: () => T }), 'the normal writer deletes the draft');
    assert.strictEqual(w.db.get(`restaurants/${rid}/draft`), null, 'premise — the draft is gone');
    const after = JSON.stringify([w.db.get('restaurants'), w.db.get('brands'), w.db.get('brand_ops'), w.db.get('admin_ops')]);
    assert.deepStrictEqual(await ren(w, rid, 'Plaza Norte', t0, 'op-ddel-00001'), first, `🔴 ${L}: the retry of the completed request — the same 200, never 404`);
    assert.deepStrictEqual([JSON.stringify([w.db.get('restaurants'), w.db.get('brands'), w.db.get('brand_ops'), w.db.get('admin_ops')]), recordOf(w.db, w.lastKey()).outcome], [after, 'refused:replayed'], `🔴 ${L}: nothing written by the retry; its record says so`);
    assert.deepStrictEqual(await ren(w, rid, 'Otra', t0, 'op-ddel-00001'), { status: 404, body: { error: 'not_found' } }, `🔴 ${L}: ANOTHER request on that id is not the completed one — the receipt answers only its own request, and the draft is gone`);
    assert.strictEqual(JSON.stringify([w.db.get('restaurants'), w.db.get('brands'), w.db.get('brand_ops'), w.db.get('admin_ops')]), after, `🔴 ${L}: the receipt is untouched`);
    assert.deepStrictEqual(await ren(w, rid, 'Otra', first.body.draft_token, 'op-ddel-00002'), { status: 404, body: { error: 'not_found' } }, `🔴 ${L}: a NEW request for the deleted draft is not found`);
    assert.strictEqual(w.db.get('admin_ops/op-ddel-00002'), null, `🔴 ${L}: and leaves no receipt`);
  });
  await cell('REN-DRAFT-REFUSALS: a draft cannot take the name of a materialized branch or of another draft (case and spacing do not make it new), and a materialized branch cannot take a draft\'s; the same name is noop; a draft that materialized since is stale_branch; a draft of ANOTHER brand is renamed under its own brand only', async (L) => {
    const w = world(); const centro = await stagedBranch(w); const norte = await secondDraft(w.db, 'tb_alfa', 'Norte');
    const sur = must(await S.createDraft(w.db, { input: draftIn('tb_alfa', 'Sur'), opId: 'op_tb_alfa_3', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'third draft').rid;
    const before = JSON.stringify(w.db.get('restaurants'));
    let n = 0;
    for (const taken of ['Centro', 'CENTRO', 'Sur', ' sur'.trim().toUpperCase()]) {
      assert.deepStrictEqual(await dren(w, norte, taken, `op-dtaken-${String(n += 1).padStart(4, '0')}`), { status: 409, body: { error: 'name_taken' } }, `🔴 ${L}: «${taken}»`);
      assert.deepStrictEqual([JSON.stringify(w.db.get('restaurants')), w.db.get('brand_ops'), w.db.get('admin_ops'), recordOf(w.db, w.lastKey()).outcome], [before, null, null, 'refused:name_taken'], `🔴 ${L}: «${taken}» — nothing changed, no lock, no receipt`);
    }
    assert.deepStrictEqual(await ren(w, centro, 'norte', 1, 'op-dtaken-0009'), { status: 409, body: { error: 'name_taken' } }, `🔴 ${L}: a materialized branch cannot take a draft's name`);
    assert.deepStrictEqual(await dren(w, norte, 'Norte', 'op-dnoop-00001'), { status: 409, body: { error: 'noop' } }, `🔴 ${L}: the same name`);
    assert.deepStrictEqual((await dren(w, norte, 'NORTE', 'op-dcase-00001')).status, 200, `🔴 ${L}: a case-only change renames the draft`);
    assert.strictEqual(w.db.get(`restaurants/${norte}/draft/location_name`), 'NORTE', L);
    // materialized since the screen read it
    const held = await tok(w, sur);
    assert.strictEqual((await w.call('adminMaterialize', { rid: sur, draft_token: held, location: LOC })).status, 200, 'setup — the third draft is materialized');
    assert.deepStrictEqual(await ren(w, sur, 'Oriente', held, 'op-dmat-000001'), { status: 409, body: { error: 'stale_branch' } }, `🔴 ${L}: materialized since`);
    assert.deepStrictEqual([w.db.get(`restaurants/${sur}/identity/location_name`), w.db.get('brand_ops')], ['Sur', null], `🔴 ${L}: the branch keeps its name; no lock`);
  });
  await cell('REN-DRAFT-RACES: a profile edit of the draft that lands between the plan and the write refuses the rename stale_branch; a stale token for a TAKEN name is stale_branch (never name_taken); the sweep closing a stalled attempt before its write refuses audit_voided with the draft untouched, and the retry then renames', async (L) => {
    {
      const w = world(); await stagedBranch(w); const rid = await secondDraft(w.db, 'tb_alfa', 'Norte'); const t0 = await tok(w, rid);
      must(await S.updateBranchProfile(w.db, { rid, patch: { prep_default_min: 25 }, expected: t0, now: ++T }), 'draft profile edit');
      assert.deepStrictEqual(await ren(w, rid, 'Centro', t0, 'op-drace-00001'), { status: 409, body: { error: 'stale_branch' } }, `🔴 ${L}: stale before name_taken`);
      assert.deepStrictEqual([w.db.get(`restaurants/${rid}/draft/location_name`), w.db.get('brand_ops'), w.db.get('admin_ops')], ['Norte', null, null], `🔴 ${L}: not renamed; lock and receipt gone`);
    }
    {   // THE FENCE at the write: the draft's token moved after the plan (what a takeover's refusal does to a frozen holder — every
        // real draft writer holds the brand lock, so here the version is moved directly, right before the transaction)
      const w = world(); await stagedBranch(w); const rid = await secondDraft(w.db, 'tb_alfa', 'Norte'); const t0 = await tok(w, rid);
      w.db.hooks[`restaurants/${rid}`] = async () => { await w.db.ref(`restaurants/${rid}/draft/version`).set(P.draftVersion(w.db.get(`restaurants/${rid}/draft`)) + 1); };
      assert.deepStrictEqual(await ren(w, rid, 'Plaza Norte', t0, 'op-drace-00002'), { status: 409, body: { error: 'stale_branch' } }, `🔴 ${L}: the token moved under the plan`);
      assert.deepStrictEqual([w.db.get(`restaurants/${rid}/draft/location_name`), w.db.get('brand_ops'), w.db.get('admin_ops')], ['Norte', null, null], `🔴 ${L}: not renamed; lock and receipt gone`);
    }
    {
      const w = world(); await stagedBranch(w); const rid = await secondDraft(w.db, 'tb_alfa', 'Norte'); const t0 = await tok(w, rid);
      const before = JSON.stringify(w.db.get(`restaurants/${rid}/draft`));
      const at = ++T; let swept = null;
      w.db.hooks[`restaurants/${rid}`] = async () => { swept = await w.sweep(at + AUDIT.SWEEP_AFTER_MS); };
      const r = await ren(w, rid, 'Plaza Norte', t0, 'op-dvoid-00001', at);
      const k = w.lastKey();
      assert.deepStrictEqual([swept, r], [{ finished: 1, pruned: 0 }, { status: 503, body: { error: 'audit_voided', retryable: true } }], `🔴 ${L}: closed, then refused`);
      assert.deepStrictEqual([JSON.stringify(w.db.get(`restaurants/${rid}/draft`)), w.db.get('brand_ops'), w.db.get(`restaurants/${rid}/audit_keys/${k}`)], [before, null, 'void'], `🔴 ${L}: the draft as before; no lock; the void stands`);
      delete w.db.hooks[`restaurants/${rid}`];
      const again = await ren(w, rid, 'Plaza Norte', t0, 'op-dvoid-00001', at + AUDIT.SWEEP_AFTER_MS + 1);
      assert.deepStrictEqual([again.status, w.db.get(`restaurants/${rid}/draft/location_name`)], [200, 'Plaza Norte'], `🔴 ${L}: the retry (same op_id, a fresh attempt) renames: ${JSON.stringify(again.body)}`);
    }
  });
  await cell('REN-DRAFT-CRASH-PLANNED: a draft rename that died after its plan and BEFORE its write changed nothing — the sweep records it refused; the op waits locked; a resume of that voided attempt renames nothing, moves the draft\'s version (the fence of a refusal: the dead worker can never land) and releases the lock; the screen refetches and the rename then succeeds', async (L) => {
    const w = world(); await stagedBranch(w); const rid = await secondDraft(w.db, 'tb_alfa', 'Norte'); const t0 = await tok(w, rid);
    const v0 = P.draftVersion(w.db.get(`restaurants/${rid}/draft`)); const at = ++T;
    w.db.hooks[`restaurants/${rid}`] = async () => { throw new Error('worker died before the draft write'); };
    const [r] = await quiet(() => ren(w, rid, 'Plaza Norte', t0, 'op-dcrash-0001', at));
    const k1 = w.lastKey();
    assert.deepStrictEqual([r.status, w.db.get(`restaurants/${rid}/draft/location_name`), w.db.get('brand_ops/tb_alfa/step'), w.db.get('brand_ops/tb_alfa/audit_key')], [503, 'Norte', 'planned', k1], `🔴 ${L}: setup — planned, not renamed, the op bound to its attempt`);
    assert.deepStrictEqual(await w.sweep(at + AUDIT.SWEEP_AFTER_MS), { finished: 1, pruned: 0 }, L);
    assert.strictEqual(recordOf(w.db, k1).outcome, 'refused:not_committed', `🔴 ${L}: nothing was renamed ⇒ refused`);
    const t2 = at + S.LEASE_MS + 5 * MIN;
    assert.deepStrictEqual(await S.resumeBranchOp(w.db, { brandId: 'tb_alfa', now: t2, callId: 'resume_cli', clock: () => t2 }), { ok: false, error: 'audit_voided' }, `🔴 ${L}: the CLI resume of the voided attempt is refused`);
    assert.deepStrictEqual([w.db.get(`restaurants/${rid}/draft/location_name`), P.draftVersion(w.db.get(`restaurants/${rid}/draft`)), w.db.get('brand_ops'), recordOf(w.db, k1).outcome],
      ['Norte', v0 + 1, null, 'refused:not_committed'], `🔴 ${L}: not renamed, the version moved (the fence), the lock free, the record still true`);
    assert.deepStrictEqual((await ren(w, rid, 'Plaza Norte', t0, 'op-dcrash-0001', t2 + 1)).body, { error: 'stale_branch' }, `🔴 ${L}: the same request names the token the fence left behind`);
    const again = await ren(w, rid, 'Plaza Norte', await tok(w, rid), 'op-dcrash-0002', t2 + 2);
    assert.deepStrictEqual([again.status, w.db.get(`restaurants/${rid}/draft/location_name`), P.draftVersion(w.db.get(`restaurants/${rid}/draft`))], [200, 'Plaza Norte', v0 + 2], `🔴 ${L}: the refetched request renames: ${JSON.stringify(again.body)}`);
  });
  await cell('REN-DRAFT-RESUME: a draft rename that died right after its write is COMMITTED and stays locked — the sweep records it from the proof; a retry after the lease finishes it with the SAME token and ONE version bump; the CLI resume finishes one too', async (L) => {
    for (const how of ['retry', 'cli']) {
      const w = world(); await stagedBranch(w); const rid = await secondDraft(w.db, 'tb_alfa', 'Norte'); const t0 = await tok(w, rid);
      const v0 = P.draftVersion(w.db.get(`restaurants/${rid}/draft`)); const at = ++T;
      w.db.failAfter[`restaurants/${rid}`] = true;   // the worker dies right after the draft write
      const [r] = await quiet(() => ren(w, rid, 'Plaza Norte', t0, 'op-dresume-001', at));
      const k1 = w.lastKey(); const d1 = w.db.get(`restaurants/${rid}/draft`); const t1 = P.draftToken(d1);
      assert.deepStrictEqual([r.status, d1.location_name, d1.version, w.db.get(`restaurants/${rid}/audit_keys/${k1}`), w.db.get('brand_ops/tb_alfa/kind')], [503, 'Plaza Norte', v0 + 1, { prior_rev: v0, new_rev: v0 + 1 }, 'rename_draft'], `🔴 ${L} ${how}: renamed + proved; the brand still locked`);
      await w.sweep(at + AUDIT.SWEEP_AFTER_MS);
      assert.strictEqual(recordOf(w.db, k1).outcome, 'committed', `🔴 ${L} ${how}: the dead attempt is committed, never refused`);
      const t2 = at + S.LEASE_MS + 5 * MIN;
      if (how === 'retry') {
        assert.deepStrictEqual(await ren(w, rid, 'Plaza Norte', t0, 'op-dresume-001', t2), { status: 200, body: { ok: true, kind: 'branch', id: rid, draft_token: t1, outcome: 'committed' } }, `🔴 ${L}: resumed to the end`);
        assert.deepStrictEqual(w.db.get(`restaurants/${rid}/audit_keys/${w.lastKey()}`), { prior_rev: v0, new_rev: v0 + 1 }, `🔴 ${L}: the joining attempt's own proof`);
      } else {
        assert.deepStrictEqual(await S.resumeBranchOp(w.db, { brandId: 'tb_alfa', now: t2, callId: 'resume_cli', clock: () => t2 }), { ok: true, rid, draft_token: t1 }, `🔴 ${L}: the CLI resume`);
      }
      assert.deepStrictEqual([w.db.get('brand_ops'), w.db.get(`restaurants/${rid}/draft/version`), w.db.get('admin_ops/op-dresume-001').result, (await checkBrand(w.db, 'tb_alfa', { now: t2 })).findings],
        [null, v0 + 1, { ok: true, rid, draft_token: t1 }, []], `🔴 ${L} ${how}: lock free, ONE version bump, receipt complete, check clean`);
    }
  });
  await cell('REN-VOID: the sweep closes a stalled rename before its identity write — it refuses audit_voided, the identity is untouched, the lock is free, ONE record: refused:not_committed', async (L) => {
    const w = world(); const rid = await stagedBranch(w);
    const before = JSON.stringify([w.db.get(`restaurants/${rid}/identity/location_name`), w.db.get(`restaurants/${rid}/identity/version`), names(w.db, 'tb_alfa')]);
    const at = ++T; let swept = null;
    w.db.hooks[`restaurants/${rid}/identity`] = async () => { swept = await w.sweep(at + AUDIT.SWEEP_AFTER_MS); };
    const r = await ren(w, rid, 'Plaza Norte', 1, 'op-void-00001', at);
    const k = w.lastKey();
    assert.deepStrictEqual([swept, r], [{ finished: 1, pruned: 0 }, { status: 503, body: { error: 'audit_voided', retryable: true } }], `🔴 ${L}: closed, then refused`);
    assert.deepStrictEqual([JSON.stringify([w.db.get(`restaurants/${rid}/identity/location_name`), w.db.get(`restaurants/${rid}/identity/version`), names(w.db, 'tb_alfa')]), w.db.get('brand_ops'), w.db.get(`restaurants/${rid}/identity/audit_keys/${k}`)],
      [before, null, 'void'], `🔴 ${L}: name, version and the brand's names as before; no lock; the void stands`);
    assert.deepStrictEqual(records(w.db).filter((x) => x.op === 'adminRename').map((x) => x.outcome), ['refused:not_committed'], `🔴 ${L}: exactly one record`);
    const again = await ren(w, rid, 'Plaza Norte', 1, 'op-void-00001', at + AUDIT.SWEEP_AFTER_MS + 1);
    assert.deepStrictEqual(again.body, { ok: true, kind: 'branch', id: rid, version: 2, outcome: 'committed' }, `🔴 ${L}: the retry (same op_id, a fresh attempt) renames`);
  });
  await cell('REN-RESUME: a rename that died after its identity write is COMMITTED and never left half-way unlocked — the sweep records it from the proof, the lock stays, a retry after the lease joins with its own proof; the CLI resume finishes one too', async (L) => {
    for (const how of ['retry', 'cli']) {
      const w = world(); const rid = await stagedBranch(w);
      const at = ++T;
      w.db.failAfter[`restaurants/${rid}/identity`] = true;   // the worker dies right after the identity write
      const [r] = await quiet(() => ren(w, rid, 'Plaza Norte', 1, 'op-resume-001', at));
      const k1 = w.lastKey();
      assert.deepStrictEqual([r.status, w.db.get(`restaurants/${rid}/identity/location_name`), w.db.get(`restaurants/${rid}/identity/version`), w.db.get(`restaurants/${rid}/identity/audit_keys/${k1}`), names(w.db, 'tb_alfa'), w.db.get('brand_ops/tb_alfa/kind')],
        [503, 'Plaza Norte', 2, { prior_rev: 1, new_rev: 2 }, [nameKey('Plaza Norte')], 'rename_branch'], `🔴 ${L} ${how}: renamed + proved; the brand still locked`);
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
      assert.deepStrictEqual([names(w.db, 'tb_alfa'), w.db.get('brand_ops'), w.db.get(`restaurants/${rid}/identity/version`), w.db.get('admin_ops/op-resume-001').result, (await checkBrand(w.db, 'tb_alfa', { now: t2 })).findings],
        [[nameKey('Plaza Norte')], null, 2, { ok: true, rid, version: 2 }, []], `🔴 ${L} ${how}: lock free, ONE version bump, receipt complete, check clean`);
    }
  });
  await cell('REN-LEGACY: a founder branch (older than the allocator: no op-id mapping) is renamed like any other — twice; the consistency check stays clean', async (L) => {
    const w = world(); const rid = 'tb_casa'; const BS = require('../brands/brand-store');
    // the founder as it exists before the platform (hand-stamped: no writer in this repo creates one), then the REAL legacy seed + enrichment
    const pre = { name: 'Fundadora', phone: '+50499990009', hours: H7, hub_lat: 15.5, hub_lng: -88.0, address_line: 'Calle 9', delivery_radius_km: 5, whatsapp_instance: '', whatsapp_enabled: false, active: true, active_changed_at: 1, version: 4 };
    await w.db.ref(`restaurants/${rid}/identity`).set(pre);
    const plan = BS.planSeedLegacy({ rid, identity: pre, existing: null, nowMs: ++T }); must(plan, 'seed plan'); must(await BS.applySeedLegacy(w.db, plan), 'seed');
    await ensureSeeded(w.db);   // the runbook: the id seed
    must(await S.enrichLegacyIdentity(w.db, { rid, input: { location_name: 'Casa', prep_default_min: 20 }, expectedVersion: 4 }), 'enrich');
    assert.deepStrictEqual([names(w.db, rid), w.db.get(`branch_op_ids/${rid}`), w.db.get(`restaurants/${rid}/identity/version`), w.db.get('brand_ops')], [['casa'], null, 5, null], 'premise — no allocator record; the enrichment gave the name');
    assert.deepStrictEqual((await ren(w, rid, 'Casa Matriz', 5, 'op-legacy-0001')).body, { ok: true, kind: 'branch', id: rid, version: 6, outcome: 'committed' }, `🔴 ${L}: the first rename`);
    assert.deepStrictEqual([names(w.db, rid), (await checkBrand(w.db, rid, { now: T })).findings], [[nameKey('Casa Matriz')], []], `🔴 ${L}: the founder carries the new name; the check is clean`);
    assert.deepStrictEqual((await ren(w, rid, 'Matriz', 6, 'op-legacy-0002')).body, { ok: true, kind: 'branch', id: rid, version: 7, outcome: 'committed' }, `🔴 ${L}: the second rename`);
    assert.deepStrictEqual([names(w.db, rid), (await checkBrand(w.db, rid, { now: T })).findings, w.db.get('brand_ops'), w.db.get(`restaurants/${rid}/identity/location_name`), noStores(w.db)],
      [[nameKey('Matriz')], [], null, 'Matriz', [null, null, null]], `🔴 ${L}: renamed again; nothing left behind`);
  });
  await cell('REN-CRASH-PLANNED: a rename that died after its plan and BEFORE its identity write changed nothing — the sweep records it refused; the op waits locked; a resume of that voided attempt renames nothing, moves the identity version (the fence of a refusal: the dead worker can never land) and releases the lock; the screen refetches and the rename then succeeds', async (L) => {
    const w = world(); const rid = await stagedBranch(w); const at = ++T;
    w.db.hooks[`restaurants/${rid}/identity`] = async () => { throw new Error('worker died before the identity write'); };
    const [r] = await quiet(() => ren(w, rid, 'Plaza Norte', 1, 'op-crash-0001', at));
    const k1 = w.lastKey();
    assert.deepStrictEqual([r.status, w.db.get(`restaurants/${rid}/identity/location_name`), names(w.db, 'tb_alfa'), w.db.get('brand_ops/tb_alfa/audit_key')],
      [503, 'Centro', [nameKey('Centro')], k1], `🔴 ${L}: setup — planned, not renamed, the op bound to its attempt`);
    assert.deepStrictEqual(await w.sweep(at + AUDIT.SWEEP_AFTER_MS), { finished: 1, pruned: 0 }, L);
    assert.strictEqual(recordOf(w.db, k1).outcome, 'refused:not_committed', `🔴 ${L}: nothing was renamed ⇒ refused`);
    const t2 = at + S.LEASE_MS + 5 * MIN;
    assert.deepStrictEqual(await S.resumeBranchOp(w.db, { brandId: 'tb_alfa', now: t2, callId: 'resume_cli', clock: () => t2 }), { ok: false, error: 'audit_voided' }, `🔴 ${L}: the CLI resume of the voided attempt is refused`);
    assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity/location_name`), w.db.get(`restaurants/${rid}/identity/version`), names(w.db, 'tb_alfa'), w.db.get('brand_ops'), recordOf(w.db, k1).outcome],
      ['Centro', 2, [nameKey('Centro')], null, 'refused:not_committed'], `🔴 ${L}: not renamed, the version moved (the fence), the lock free, the record still true`);
    assert.deepStrictEqual((await ren(w, rid, 'Plaza Norte', 1, 'op-crash-0001', t2 + 1)).body, { error: 'stale_branch' }, `🔴 ${L}: the same request names the version the fence left behind`);
    assert.deepStrictEqual((await ren(w, rid, 'Plaza Norte', 2, 'op-crash-0002', t2 + 2)).body, { ok: true, kind: 'branch', id: rid, version: 3, outcome: 'committed' }, `🔴 ${L}: the refetched request renames`);
  });
  await cell('REN-RACES: a profile edit that lands between the plan and the identity write refuses the rename stale_branch; a stale request for a TAKEN name is stale_branch (never name_taken); a voided attempt that joins an already-renamed op leaves it locked and intact; an attempt that joins after the identity step still writes its own proof', async (L) => {
    {   // the merchant's real profile writer bumps the version right before the rename's identity transaction
      const w = world(); const rid = await stagedBranch(w);
      w.db.hooks[`restaurants/${rid}/identity`] = async () => { must(await S.updateBranchProfile(w.db, { rid, patch: { prep_default_min: 25 }, expected: 1, now: ++T }), 'profile edit'); };
      assert.deepStrictEqual(await ren(w, rid, 'Plaza Norte', 1, 'op-race-00001'), { status: 409, body: { error: 'stale_branch' } }, `🔴 ${L}: the version moved under the plan`);
      assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity/location_name`), w.db.get(`restaurants/${rid}/identity/version`), names(w.db, 'tb_alfa'), w.db.get('brand_ops'), w.db.get('admin_ops')],
        ['Centro', 2, [nameKey('Centro')], null, null], `🔴 ${L}: not renamed; the edit stands; lock and receipt gone`);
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
      assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity/location_name`), names(w.db, 'tb_alfa'), w.db.get('brand_ops/tb_alfa/kind'), recordOf(w.db, w.lastKey()).outcome],
        ['Plaza Norte', [nameKey('Plaza Norte')], 'rename_branch', 'refused:not_committed'], `🔴 ${L}: the rename stays IN, the brand stays locked for a resume`);
      const t3 = t2 + S.LEASE_MS + 5 * MIN;
      assert.deepStrictEqual((await ren(w, rid, 'Plaza Norte', 1, 'op-race-00003', t3)).body, { ok: true, kind: 'branch', id: rid, version: 2, outcome: 'committed' }, `🔴 ${L}: the next attempt finishes it`);
      assert.deepStrictEqual([names(w.db, 'tb_alfa'), w.db.get('brand_ops')], [[nameKey('Plaza Norte')], null], `🔴 ${L}: finished`);
    }
    {   // died right after checkpointing the identity step (no receipt outcome yet): the joiner still proves itself on the identity
      const w = world(); const rid = await stagedBranch(w); const at = ++T;
      w.db.hooks[`restaurants/${rid}/identity`] = async () => { w.db.failAfter['brand_ops/tb_alfa'] = true; };   // armed AT the identity write: the next write there is the step checkpoint
      const [r] = await quiet(() => ren(w, rid, 'Plaza Norte', 1, 'op-race-00004', at));
      assert.deepStrictEqual([r.status, w.db.get('brand_ops/tb_alfa/step')], [503, 'identity'], 'setup — past the identity step');
      const t2 = at + S.LEASE_MS + 5 * MIN;
      assert.strictEqual((await ren(w, rid, 'Plaza Norte', 1, 'op-race-00004', t2)).status, 200, L);
      const k2 = w.lastKey();
      assert.deepStrictEqual([w.db.get(`restaurants/${rid}/identity/audit_keys/${k2}`), recordOf(w.db, k2).outcome, w.db.get(`restaurants/${rid}/identity/version`)], [{ prior_rev: 1, new_rev: 2 }, 'committed', 2], `🔴 ${L}: the late joiner's proof is on the identity; no second bump`);
    }
  });
  // ═══ G6 S3 — brand names: unique across the platform, checked against the ACTUAL brands inside the one transaction on `brands` that writes the name ═══
  const bnames = (db) => Object.values(db.get('brands') || {}).map((b) => nameKey(b.name)).sort();
  const renB = (w, brandId, name, expected, opId, at) => w.call('adminRename', { kind: 'brand', id: brandId, name, expected, op_id: opId }, at);
  const genOf = (db, b) => db.get(`brands/${b}/projection_gen`);
  await cell('BRN-CREATE-UNIQUE: a new brand name is unique among the ACTUAL brands (case and spacing do not make a name new); a taken name refuses brand_name_taken and leaves NOTHING behind; deleting a never-opened brand frees its name', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa Foods');
    assert.deepStrictEqual([bnames(w.db), noStores(w.db)], [[nameKey('Alfa Foods')], [null, null, null]], `🔴 ${L}: the brand exists under its name; no reservation store was written`);
    const before = JSON.stringify(w.db.get(''));
    for (const nm of ['Alfa Foods', 'ALFA  foods']) {
      const r = await S.createBrandWithDraft(w.db, { brandId: 'tb_beta', brandName: nm, input: draftIn('tb_beta', 'Centro'), opId: 'op_tb_beta', callerUid: 'tbadmin', now: ++T, clock: () => T });
      assert.deepStrictEqual([r, JSON.stringify(w.db.get(''))], [{ ok: false, error: 'brand_name_taken' }, before], `🔴 ${L}: «${nm}» — refused, the whole database as before (no rid, no mapping, no branch name, no lock)`);
    }
    // the same op re-run is not a conflict with itself
    assert.deepStrictEqual(await S.createBrandWithDraft(w.db, { brandId: 'tb_alfa', brandName: 'Alfa Foods', input: draftIn('tb_alfa', 'Centro'), opId: 'op_tb_alfa', callerUid: 'tbadmin', now: ++T, clock: () => T }), { ok: true, rid }, `🔴 ${L}: a replay of the creating op`);
    must(await dropBrand(w.db, 'tb_alfa'), 'delete the never-opened brand');
    assert.deepStrictEqual([w.db.get('brands/tb_alfa'), bnames(w.db)], [null, []], `🔴 ${L}: the brand is gone and its name is free`);
    assert.ok((await S.createBrandWithDraft(w.db, { brandId: 'tb_beta', brandName: 'Alfa Foods', input: draftIn('tb_beta', 'Centro'), opId: 'op_tb_beta', callerUid: 'tbadmin', now: ++T, clock: () => T })).ok, `🔴 ${L}: another brand may take it`);
  });
  await cell('BRN-RENAME: a brand rename is one audited lifecycle op — the brand record carries the name at generation + 1 with the proof, EVERY branch identity carries it (each version + 1), the projection is republished, a past order is byte-identical, a later branch is born with the new name', async (L) => {
    const w = world(); const r1 = await stagedBranch(w); const r2 = await secondDraft(w.db, 'tb_alfa');
    assert.strictEqual((await w.call('adminMaterialize', { rid: r2, draft_token: (await branchOf(w, 'tb_alfa', r2)).draft_token, location: LOC })).status, 200, 'setup');
    await w.db.ref('orders/o_past').set({ restaurant_id: r1, status: 'delivered', restaurant_name: 'Alfa', total: 250 });
    const order0 = JSON.stringify(w.db.get('orders/o_past')); const g = genOf(w.db, 'tb_alfa'); const world0 = JSON.stringify([w.db.get('brands'), w.db.get('restaurants'), bnames(w.db)]);
    const v = [r1, r2].map((r) => w.db.get(`restaurants/${r}/identity/version`)); const at = ++T;
    assert.deepStrictEqual(await renB(w, 'tb_alfa', 'Beta Foods', g, 'op-brand-0001', at), { status: 200, body: { ok: true, kind: 'brand', id: 'tb_alfa', generation: g + 1, outcome: 'committed' } }, `🔴 ${L}: the reply`);
    const k = w.lastKey(); const rec = w.db.get('brands/tb_alfa');
    assert.deepStrictEqual([rec.name, rec.projection_gen, rec.audit_keys[k], F1.validateBrand('tb_alfa', rec).ok], ['Beta Foods', g + 1, { prior_rev: g, new_rev: g + 1 }, true], `🔴 ${L}: the brand record — name, generation, proof; still a valid record`);
    assert.deepStrictEqual([r1, r2].map((r) => [w.db.get(`restaurants/${r}/identity/name`), w.db.get(`restaurants/${r}/identity/version`)]), [['Beta Foods', v[0] + 1], ['Beta Foods', v[1] + 1]], `🔴 ${L}: every branch identity, each version + 1`);
    assert.deepStrictEqual([w.db.get(`restaurants/${r1}/identity/brand_name_gen`), require('../tools/identity-preflight-core').preflight({ restaurants: w.db.get('restaurants'), writesEnabled: false, dispatchSources: [] }).findings.filter((f) => f.code === 'unknown_key')], [g + 1, []], `🔴 ${L}: the fence field is a registered server-internal identity field — the release preflight stays clean (Codex #705 P2-5)`);
    assert.deepStrictEqual([bnames(w.db), w.db.get('brand_ops'), w.db.get('admin_ops/op-brand-0001').result, w.db.get('public/brands/tb_alfa/name')],
      [[nameKey('Beta Foods')], null, { ok: true, brand_id: 'tb_alfa', generation: g + 1 }, 'Beta Foods'], `🔴 ${L}: the only brand name is the new one; lock free; receipt kept; the public projection shows the new name`);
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
    const w = world(); const r1 = await stagedBranch(w); await newBrand(w.db, 'tb_beta', 'Beta Foods');
    const g = genOf(w.db, 'tb_alfa'); const before = JSON.stringify([w.db.get('brands'), w.db.get('restaurants'), bnames(w.db)]);
    const same = (why) => assert.deepStrictEqual([JSON.stringify([w.db.get('brands'), w.db.get('restaurants'), bnames(w.db)]), w.db.get('brand_ops'), w.db.get('admin_ops')], [before, null, null], `🔴 ${L}: ${why} — nothing changed, no lock, no receipt`);
    for (const nm of ['Beta Foods', 'BETA FOODS']) { assert.deepStrictEqual(await renB(w, 'tb_alfa', nm, g, 'op-brand-taken'), { status: 409, body: { error: 'name_taken' } }, `🔴 ${L}: «${nm}»`); same(nm); }
    assert.deepStrictEqual(await renB(w, 'tb_alfa', 'Gama', g + 5, 'op-brand-stale'), { status: 409, body: { error: 'stale' } }, `🔴 ${L}: an old generation`); same('stale');
    assert.deepStrictEqual(await renB(w, 'tb_alfa', 'Beta Foods', g + 5, 'op-brand-stale'), { status: 409, body: { error: 'stale' } }, `🔴 ${L}: stale before name_taken`); same('stale + taken');
    assert.deepStrictEqual(await renB(w, 'tb_alfa', 'Alfa', g + 5, 'op-brand-stale'), { status: 409, body: { error: 'stale' } }, `🔴 ${L}: stale before noop`); same('stale + the same name');
    assert.deepStrictEqual(await renB(w, 'tb_alfa', 'Alfa', g, 'op-brand-noop0'), { status: 409, body: { error: 'noop' } }, `🔴 ${L}: the same name`); same('noop');
    // the brand moves BETWEEN the plan and the brand write (another writer bumped its generation): stale at the write's own check
    w.db.hooks.brands = async () => { await w.db.ref('brands/tb_alfa/projection_gen').set(g + 1); };
    const raced = await renB(w, 'tb_alfa', 'Gama', g, 'op-brand-raced');
    assert.deepStrictEqual([raced, w.db.get('brands/tb_alfa/name'), genOf(w.db, 'tb_alfa'), bnames(w.db), w.db.get('brand_ops'), w.db.get('admin_ops')],
      [{ status: 409, body: { error: 'stale' } }, 'Alfa', g + 1, [nameKey('Alfa'), nameKey('Beta Foods')].sort(), null, null], `🔴 ${L}: a generation that moved under the op ⇒ stale, nothing renamed, no lock`);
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
    // a brand's own name never blocks it: a case-only change is a rename like any other
    assert.deepStrictEqual([(await renB(w, 'tb_beta', 'ALFA', genOf(w.db, 'tb_beta'), 'op-brand-0003')).status, w.db.get('brands/tb_beta/name')], [200, 'ALFA'], `🔴 ${L}: a case-only brand rename`);
  });
  await cell('BRN-VOID-RESUME: the sweep closing a stalled brand rename before its brand write ⇒ audit_voided, nothing changed; one that died after the brand write is COMMITTED and stays locked until a later attempt finishes EVERY identity, each bumped exactly once — also when it died between two identities', async (L) => {
    {
      const w = world(); await stagedBranch(w); const g = genOf(w.db, 'tb_alfa');
      const before = JSON.stringify([w.db.get('brands/tb_alfa/name'), genOf(w.db, 'tb_alfa'), w.db.get('restaurants'), bnames(w.db)]);
      const at = ++T; let swept = null;
      w.db.hooks.brands = async () => { swept = await w.sweep(at + AUDIT.SWEEP_AFTER_MS); };
      const r = await renB(w, 'tb_alfa', 'Beta Foods', g, 'op-brand-void1', at);
      assert.deepStrictEqual([swept, r], [{ finished: 1, pruned: 0 }, { status: 503, body: { error: 'audit_voided', retryable: true } }], `🔴 ${L}: closed, then refused`);
      assert.deepStrictEqual([JSON.stringify([w.db.get('brands/tb_alfa/name'), genOf(w.db, 'tb_alfa'), w.db.get('restaurants'), bnames(w.db)]), w.db.get('brand_ops'), w.db.get(`brands/tb_alfa/audit_keys/${w.lastKey()}`), records(w.db).filter((x) => x.op === 'adminRename').map((x) => x.outcome)],
        [before, null, 'void', ['refused:not_committed']], `🔴 ${L}: name, generation, identities as before; no lock; the void stands; one record`);
      assert.ok(F1.validateBrand('tb_alfa', w.db.get('brands/tb_alfa')).ok, `🔴 ${L}: a brand record carrying a void is still valid`);
    }
    for (const dieAt of ['brand', 'identity']) {
      const w = world(); const r1 = await stagedBranch(w); const r2 = await secondDraft(w.db, 'tb_alfa');
      assert.strictEqual((await w.call('adminMaterialize', { rid: r2, draft_token: (await branchOf(w, 'tb_alfa', r2)).draft_token, location: LOC })).status, 200, 'setup');
      const g = genOf(w.db, 'tb_alfa'); const v = [r1, r2].sort().map((r) => w.db.get(`restaurants/${r}/identity/version`)); const at = ++T;
      w.db.failAfter[dieAt === 'brand' ? 'brands' : `restaurants/${[r1, r2].sort()[0]}/identity`] = true;
      const [r] = await quiet(() => renB(w, 'tb_alfa', 'Beta Foods', g, 'op-brand-res01', at));
      const k1 = w.lastKey();
      assert.deepStrictEqual([r.status, w.db.get('brands/tb_alfa/name'), genOf(w.db, 'tb_alfa'), w.db.get(`brands/tb_alfa/audit_keys/${k1}`), w.db.get('brand_ops/tb_alfa/kind'), bnames(w.db)],
        [503, 'Beta Foods', g + 1, { prior_rev: g, new_rev: g + 1 }, 'rename_brand', [nameKey('Beta Foods')]], `🔴 ${L} ${dieAt}: renamed + proved; locked`);
      await w.sweep(at + AUDIT.SWEEP_AFTER_MS);
      assert.strictEqual(recordOf(w.db, k1).outcome, 'committed', `🔴 ${L} ${dieAt}: the dead attempt is committed`);
      if (dieAt === 'brand') {
        // a JOINING attempt the sweep voids while it stalls: refused — and the half-renamed brand is NOT unlocked by it
        const tj = at + S.LEASE_MS + 2 * MIN; let sw = null;
        w.db.hooks.brands = async () => { sw = await w.sweep(tj + AUDIT.SWEEP_AFTER_MS); };
        const rj = await renB(w, 'tb_alfa', 'Beta Foods', g, 'op-brand-res01', tj);
        assert.deepStrictEqual([sw, rj, w.db.get('brand_ops/tb_alfa/kind'), w.db.get('brands/tb_alfa/name'), bnames(w.db), recordOf(w.db, w.lastKey()).outcome],
          [{ finished: 1, pruned: 0 }, { status: 503, body: { error: 'audit_voided', retryable: true } }, 'rename_brand', 'Beta Foods', [nameKey('Beta Foods')], 'refused:not_committed'],
          `🔴 ${L} ${dieAt}: a voided joiner changes nothing and the op stays LOCKED (the rename is in; a resume finishes it)`);
      }
      const t2 = at + 3 * S.LEASE_MS;
      assert.deepStrictEqual(await renB(w, 'tb_alfa', 'Beta Foods', g, 'op-brand-res01', t2), { status: 200, body: { ok: true, kind: 'brand', id: 'tb_alfa', generation: g + 1, outcome: 'committed' } }, `🔴 ${L} ${dieAt}: resumed to the end`);
      assert.deepStrictEqual([[r1, r2].sort().map((x) => [w.db.get(`restaurants/${x}/identity/name`), w.db.get(`restaurants/${x}/identity/version`)]), genOf(w.db, 'tb_alfa'), bnames(w.db), w.db.get('brand_ops'), w.db.get(`brands/tb_alfa/audit_keys/${w.lastKey()}`)],
        [[['Beta Foods', v[0] + 1], ['Beta Foods', v[1] + 1]], g + 1, [nameKey('Beta Foods')], null, { prior_rev: g, new_rev: g + 1 }], `🔴 ${L} ${dieAt}: every identity renamed ONCE, one generation bump, lock free, the joiner's own proof`);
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

  // ── Codex #702 / #705 / #706 (G6 S3), r-simplify (owner 2026-12-06): every reproduction stays a cell from the real writers. There is
  // NO name reservation: a name is taken when an ACTUAL branch / brand has it, checked where the name is written. The cells assert
  // the OUTCOME (who carries the name, who is refused it) and that nothing ever writes the retired stores. ──────────────────────
  const renameBrandDirect = (db, brandId, name, opId, more = {}) => S.renameBrand(db, { brandId, name, expectedGen: db.get(`brands/${brandId}/projection_gen`), opId, now: ++T, clock: () => T, ...more });
  const renameBranchDirect = (db, rid, name, opId, more = {}) => S.renameBranch(db, { rid, name, expectedVersion: db.get(`restaurants/${rid}/identity/version`), opId, now: ++T, clock: () => T, ...more });
  const resume = (db, brandId) => S.resumeBranchOp(db, { brandId, now: ++T, callId: `resume_${T}`, clock: () => T });
  const draftAs = (db, brandId, name, opId) => S.createDraft(db, { input: draftIn(brandId, name), opId, callerUid: 'tbadmin', now: ++T, clock: () => T });
  const brandAs = (db, brandId, name) => S.createBrandWithDraft(db, { brandId, brandName: name, input: draftIn(brandId, 'Centro'), opId: `op_${brandId}`, callerUid: 'tbadmin', now: ++T, clock: () => T });
  const { ridCandidates } = require('../branches/rid-alloc');
  const founderWorld = async (rid, enrich) => {   // a legacy founder, by the REAL legacy seed (+ an older deploy's real enrichment)
    const w = world(); const BSt = require('../brands/brand-store');
    const pre = { name: `Fundadora ${rid}`, phone: '+50499990009', hours: H7, hub_lat: 15.5, hub_lng: -88.0, address_line: 'Calle 9', delivery_radius_km: 5, whatsapp_instance: '', whatsapp_enabled: false, active: true, active_changed_at: 1, version: 4 };
    await w.db.ref(`restaurants/${rid}/identity`).set(pre);
    const plan = BSt.planSeedLegacy({ rid, identity: pre, existing: null, nowMs: ++T }); must(plan, 'seed plan'); must(await BSt.applySeedLegacy(w.db, plan), 'legacy seed');
    if (enrich) must(await storeAt(PRE_S3).enrichLegacyIdentity(w.db, { rid, input: { location_name: 'Casa', prep_default_min: 20 }, expectedVersion: 4 }), 'enrich (an older deploy)');
    return w;
  };

  await cell('FENCE-STALE-DELETE: a delete that paused before removing its brand, lost its lease, was finished by a resume and saw its NAME taken by a new brand — removes nothing of the new brand; its own id is retired and cannot be created again (Codex #702 P1-1; B13 S4, Codex #903)', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa Foods');
    w.db.hooks['brands/tb_alfa'] = async () => {   // c1 is about to remove the brand record it observed
      T += S.LEASE_MS + 1;
      must(await dropBrand(w.db, 'tb_alfa'), 'setup — a second call takes the delete over and finishes it');
      assert.deepStrictEqual([w.db.get('brands/tb_alfa'), bnames(w.db)], [null, []], 'setup — the brand is gone, its name free');
      // the same brand id can never be created again (it is retired on its claim) — not by its own creation op id either
      assert.deepStrictEqual(await S.createBrandWithDraft(w.db, { brandId: 'tb_alfa', brandName: 'Alfa Foods', input: draftIn('tb_alfa', 'Centro'), opId: 'op_tb_alfa', callerUid: 'tbadmin', now: ++T, clock: () => T }), { ok: false, error: 'id_retired' }, `🔴 ${L}: the deleted brand's id is retired`);
      rid2 = await newBrand(w.db, 'tb_alfa2', 'Alfa Foods');   // the freed NAME goes to a new brand, under a new id
    };
    let rid2 = null;
    const stale = await dropBrand(w.db, 'tb_alfa');
    assert.strictEqual(stale.ok, false, `setup — the stale delete does not report success: ${JSON.stringify(stale)}`);
    const ret = w.db.get('id_claims/tb_alfa');
    assert.deepStrictEqual([w.db.get('brands/tb_alfa'), ret && ret.retired, ret && 'op_id' in ret], [null, true, false], `🔴 ${L}: the deleted brand stays deleted, its id retired`);
    assert.deepStrictEqual([w.db.get('brands/tb_alfa2/name'), isObjT(w.db.get(`restaurants/${rid2}/draft`)), (await checkBrand(w.db, 'tb_alfa2', { now: T })).findings], ['Alfa Foods', true, []], `🔴 ${L}: the new brand of that name and its draft stand, consistent`);
    assert.deepStrictEqual([await brandAs(w.db, 'tb_otra', 'ALFA FOODS'), noStores(w.db)], [{ ok: false, error: 'brand_name_taken' }, [null, null, null]], `🔴 ${L}: another brand cannot take it`);
  });

  await cell('FENCE-RENAME-BACK: a rename that paused right before its write, lost its lease and was finished by a resume changes nothing once a LATER rename took the old name back — brand names and branch names alike (Codex #702 P1-1)', async (L) => {
    {
      const w = world(); await newBrand(w.db, 'tb_alfa', 'Alfa');
      w.db.hooks.brands = async () => {   // c1 is about to write «Beta»
        T += S.LEASE_MS + 1;
        must(await resume(w.db, 'tb_alfa'), 'setup — the takeover finishes Alfa → Beta');
        must(await renameBrandDirect(w.db, 'tb_alfa', 'Alfa', 'op-back-00001'), 'setup — a later rename back to Alfa');
      };
      const g0 = genOf(w.db, 'tb_alfa');
      const stale = await renameBrandDirect(w.db, 'tb_alfa', 'Beta', 'op-away-00001');
      assert.deepStrictEqual([stale.error, w.db.get('brands/tb_alfa/name'), genOf(w.db, 'tb_alfa'), bnames(w.db), w.db.get('brand_ops')], ['lease_lost', 'Alfa', g0 + 2, [nameKey('Alfa')], null], `🔴 ${L}: the brand keeps the name it took back; the expired holder wrote nothing`);
      assert.deepStrictEqual(await brandAs(w.db, 'tb_otra', 'alfa'), { ok: false, error: 'brand_name_taken' }, `🔴 ${L}: nobody else can take it`);
      assert.ok((await brandAs(w.db, 'tb_otra', 'Beta')).ok, `🔴 ${L}: the name it left is free`);
    }
    {
      const w = world(); const rid = await stagedBranch(w); const v0 = w.db.get(`restaurants/${rid}/identity/version`);
      w.db.hooks[`restaurants/${rid}/identity`] = async () => {   // c1 is about to write «Plaza»
        T += S.LEASE_MS + 1;
        must(await resume(w.db, 'tb_alfa'), 'setup — the takeover finishes Centro → Plaza');
        must(await renameBranchDirect(w.db, rid, 'Centro', 'op-brback-0001'), 'setup — a later rename back to Centro');
      };
      const stale = await renameBranchDirect(w.db, rid, 'Plaza', 'op-braway-0001');
      assert.deepStrictEqual([stale.error, w.db.get(`restaurants/${rid}/identity/location_name`), w.db.get(`restaurants/${rid}/identity/version`), names(w.db, 'tb_alfa'), w.db.get('brand_ops')], ['lease_lost', 'Centro', v0 + 2, [nameKey('Centro')], null], `🔴 ${L}: the branch keeps the name it took back; one bump per rename`);
      assert.deepStrictEqual(await draftAs(w.db, 'tb_alfa', 'CENTRO', 'op_dup'), { ok: false, error: 'name_taken' }, `🔴 ${L}: no second branch under that name`);
      assert.ok((await draftAs(w.db, 'tb_alfa', 'Plaza', 'op_free')).ok, `🔴 ${L}: the name it left is free`);
    }
  });

  await cell('REFUSAL-RACE: a takeover that is refusing while the EARLIER holder’s write lands — after the refusal began, before its fence — keeps the lock and leaves the rename in; the next attempt finishes it (branch and brand; owner 2026-12-07)', async (L) => {
    {   // c1 (no audit participant) stands at its identity write; c2 joins past c1's lease, is voided, and starts to refuse
      const w = world(); const rid = await stagedBranch(w); const v0 = w.db.get(`restaurants/${rid}/identity/version`);
      const idPath = `restaurants/${rid}/identity`; let c2 = null; let release; const held = new Promise((r) => { release = r; }); let atFence = null; let k = 0; let t2 = 0;
      const hb = async () => {
        k += 1;
        if (k === 1) { await w.sweep(t2 + AUDIT.SWEEP_AFTER_MS); w.db.hooks[idPath] = hb; return; }   // c2's own write: voided first ⇒ it refuses
        atFence([w.db.get(`${idPath}/location_name`), w.db.get('brand_ops/tb_alfa/lease/call_id') !== 'rename_c1']); await held;   // c2 is at its fence: c1's write lands now
      };
      w.db.hooks[idPath] = async () => {   // c1 is about to write «Plaza Norte»
        t2 = T + S.LEASE_MS + 5 * MIN; const reached = new Promise((r) => { atFence = r; });
        w.db.hooks[idPath] = hb; c2 = ren(w, rid, 'Plaza Norte', v0, 'op-refrace-001', t2);
        const at = await Promise.race([reached, c2.then(() => null)]);   // the fence, or the takeover ended without one — never a hang
        assert.ok(at, `🔴 ${L} branch: the refusal never reached its fence`);
        assert.deepStrictEqual(at, ['Centro', true], `setup — the takeover is refusing, at its fence, and the rename is not in yet`);
      };
      const r1 = await renameBranchDirect(w.db, rid, 'Plaza Norte', 'op-refrace-001', { callId: 'rename_c1' });
      assert.deepStrictEqual([r1.error, w.db.get(`${idPath}/location_name`), w.db.get(`${idPath}/version`)], ['lease_lost', 'Plaza Norte', v0 + 1], 'setup — the earlier holder\'s write landed, then it found its lease gone');
      release(); const r2 = await c2;
      assert.deepStrictEqual([r2, w.db.get(`${idPath}/location_name`), w.db.get(`${idPath}/version`), names(w.db, 'tb_alfa'), w.db.get('brand_ops/tb_alfa/kind')],
        [{ status: 503, body: { error: 'audit_voided', retryable: true } }, 'Plaza Norte', v0 + 1, [nameKey('Plaza Norte')], 'rename_branch'], `🔴 ${L} branch: refused, the rename stays IN (one bump), the brand stays LOCKED for a resume`);
      assert.deepStrictEqual((await ren(w, rid, 'Plaza Norte', v0, 'op-refrace-001', t2 + S.LEASE_MS + 5 * MIN)).body, { ok: true, kind: 'branch', id: rid, version: v0 + 1, outcome: 'committed' }, `🔴 ${L} branch: the next attempt finishes it`);
      assert.deepStrictEqual([names(w.db, 'tb_alfa'), w.db.get('brand_ops')], [[nameKey('Plaza Norte')], null], `🔴 ${L} branch: finished, unlocked`);
    }
    {   // the same on a brand: the write is on `brands`, the fence on the brand's own record
      const w = world(); await stagedBranch(w); const g = genOf(w.db, 'tb_alfa');
      let c2 = null; let release; const held = new Promise((r) => { release = r; }); let atFence = null; let t2 = 0;
      w.db.hooks.brands = async () => {   // c1 is about to write «Beta Foods»
        t2 = T + S.LEASE_MS + 5 * MIN; const reached = new Promise((r) => { atFence = r; });
        w.db.hooks.brands = async () => {   // c2's own write: voided first ⇒ it refuses; its fence is the next transaction on the brand
          await w.sweep(t2 + AUDIT.SWEEP_AFTER_MS);
          w.db.hooks['brands/tb_alfa'] = async () => { atFence([w.db.get('brands/tb_alfa/name'), w.db.get('brand_ops/tb_alfa/lease/call_id') !== 'rename_c1']); await held; };
        };
        c2 = renB(w, 'tb_alfa', 'Beta Foods', g, 'op-refrace-002', t2);
        const at = await Promise.race([reached, c2.then(() => null)]);   // the fence, or the takeover ended without one — never a hang
        assert.ok(at, `🔴 ${L} brand: the refusal never reached its fence`);
        assert.deepStrictEqual(at, ['Alfa', true], 'setup — the takeover is refusing, at its fence, and the rename is not in yet');
      };
      const r1 = await renameBrandDirect(w.db, 'tb_alfa', 'Beta Foods', 'op-refrace-002', { callId: 'rename_c1' });
      assert.deepStrictEqual([r1.error, w.db.get('brands/tb_alfa/name'), genOf(w.db, 'tb_alfa')], ['lease_lost', 'Beta Foods', g + 1], 'setup — the earlier holder\'s write landed, then it found its lease gone');
      release(); const r2 = await c2;
      assert.deepStrictEqual([r2, w.db.get('brands/tb_alfa/name'), genOf(w.db, 'tb_alfa'), bnames(w.db), w.db.get('brand_ops/tb_alfa/kind')],
        [{ status: 503, body: { error: 'audit_voided', retryable: true } }, 'Beta Foods', g + 1, [nameKey('Beta Foods')], 'rename_brand'], `🔴 ${L} brand: refused, the rename stays IN (one generation), the brand stays LOCKED for a resume`);
      assert.strictEqual((await renB(w, 'tb_alfa', 'Beta Foods', g, 'op-refrace-002', t2 + S.LEASE_MS + 5 * MIN)).status, 200, `🔴 ${L} brand: the next attempt finishes it`);
      assert.deepStrictEqual([w.db.get('brands/tb_alfa/name'), genOf(w.db, 'tb_alfa'), w.db.get('brand_ops')], ['Beta Foods', g + 1, null], `🔴 ${L} brand: finished, unlocked`);
    }
  });

  await cell('FENCE-EXPIRED-HOLDER: a rename whose holder lost its lease right before its identity write, finished meanwhile by a takeover, ends lease_lost having written nothing — one version bump, the takeover\'s (Codex #702 P1-1, the one fence)', async (L) => {
    const w = world(); const rid = await stagedBranch(w); const v0 = w.db.get(`restaurants/${rid}/identity/version`); let after;
    w.db.hooks[`restaurants/${rid}/identity`] = async () => {   // c1 is about to write «Plaza»
      T += S.LEASE_MS + 1;
      must(await resume(w.db, 'tb_alfa'), 'setup — the takeover finishes the rename'); after = JSON.stringify(w.db.get(`restaurants/${rid}/identity`));
    };
    const stale = await renameBranchDirect(w.db, rid, 'Plaza', 'op-expired-001', { callId: 'rename_c1' });
    assert.deepStrictEqual([stale.error, JSON.stringify(w.db.get(`restaurants/${rid}/identity`)), w.db.get(`restaurants/${rid}/identity/version`), w.db.get('brand_ops')], ['lease_lost', after, v0 + 1, null], `🔴 ${L}: the identity is exactly as the takeover left it`);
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

  await cell('NAMES-LEGACY-COUNT: a legacy founder\'s name counts like any branch\'s — whether an older deploy or this one enriched it — so a sibling can neither be created under it nor renamed to it; an enrichment is refused a sibling\'s name (Codex #702 P1-3)', async (L) => {
    for (const enrichFirst of [true, false]) {
      const rid = 'tb_casa'; const w = await founderWorld(rid, enrichFirst);
      await ensureSeeded(w.db);
      if (!enrichFirst) must(await S.enrichLegacyIdentity(w.db, { rid, input: { location_name: 'Casa', prep_default_min: 20 }, expectedVersion: 4, now: ++T, clock: () => T }), 'enrich after the id seed');
      assert.deepStrictEqual(names(w.db, rid), [nameKey('Casa')], `setup — the founder is «Casa» (${enrichFirst ? 'an older deploy\'s enrichment' : 'this deploy\'s'})`);
      assert.deepStrictEqual(await draftAs(w.db, rid, 'CASA', 'op_dup'), { ok: false, error: 'name_taken' }, `🔴 ${L}: no sibling is created under it`);
      const norte = must(await draftAs(w.db, rid, 'Norte', 'op_norte'), 'sibling draft').rid;
      must(await S.materializeBranch(w.db, { rid: norte, token: await draftTokenOf(w.db, norte), location: LOC, now: ++T, clock: () => T }), 'sibling materialized');
      const r = await ren(w, norte, 'Casa', w.db.get(`restaurants/${norte}/identity/version`), `op-dup-${enrichFirst ? 'a' : 'b'}-0001`);
      assert.deepStrictEqual([r.status, r.body.error, w.db.get(`restaurants/${norte}/identity/location_name`), noStores(w.db)], [409, 'name_taken', 'Norte', [null, null, null]], `🔴 ${L}: a sibling is not renamed to it`);
    }
    const w2 = await founderWorld('tb_casa', false); await ensureSeeded(w2.db);
    must(await draftAs(w2.db, 'tb_casa', 'Casa', 'op_sib'), 'a sibling draft named Casa');
    assert.deepStrictEqual([await S.enrichLegacyIdentity(w2.db, { rid: 'tb_casa', input: { location_name: 'CASA', prep_default_min: 20 }, expectedVersion: 4, now: ++T, clock: () => T }), w2.db.get('restaurants/tb_casa/identity/location_name'), w2.db.get('brand_ops')], [{ ok: false, error: 'name_taken' }, null, null], `🔴 ${L}: the enrichment is refused the sibling's name, lock released`);
  });

  await cell('RECEIPT-TARGET: a rename receipt is bound to its kind and its target — the same op id, name and generation sent for ANOTHER brand answers op_conflict, never the first brand\'s outcome (Codex #702 P2-4)', async (L) => {
    const w = world(); await newBrand(w.db, 'tb_alfa', 'Alfa'); await newBrand(w.db, 'tb_beta', 'Beta');
    const g = genOf(w.db, 'tb_alfa'); assert.strictEqual(genOf(w.db, 'tb_beta'), g, 'setup — both at the same generation');
    assert.strictEqual((await renB(w, 'tb_alfa', 'Zeta', g, 'op-same-00001')).status, 200, 'setup — the first brand renamed');
    const b0 = JSON.stringify(w.db.get('brands/tb_beta'));
    assert.deepStrictEqual([await renB(w, 'tb_beta', 'Zeta', g, 'op-same-00001'), JSON.stringify(w.db.get('brands/tb_beta')), w.db.get('admin_ops/op-same-00001/brand_id')], [{ status: 409, body: { error: 'op_conflict' } }, b0, 'tb_alfa'], `🔴 ${L}: op_conflict, the second brand untouched, the receipt still the first brand's`);
  });

  await cell('NO-NAME-SEED: a world an OLDER deploy left (a brand and an enriched founder that hold no reservation of any kind) needs no name seed — the older names already count, and creates and renames run (Codex #702 P2-5)', async (L) => {
    const w = await founderWorld('tb_casa', true); await ensureSeeded(w.db);
    must(await storeAt(PRE_S3).createBrandWithDraft(w.db, { brandId: 'tb_alpha', brandName: 'Alpha', input: draftIn('tb_alpha', 'Centro'), opId: 'op_tb_alpha', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'an older deploy\'s brand');
    const stores0 = JSON.stringify(noStores(w.db));   // (the older allocator's own entries: nothing reads them, nothing adds to them)
    assert.deepStrictEqual(noStores(w.db).slice(1), [null, null], 'setup — no brand-name store, no seed marker');
    assert.deepStrictEqual([await brandAs(w.db, 'tb_gemela', 'ALPHA'), await draftAs(w.db, 'tb_casa', 'casa', 'op_dup'), await draftAs(w.db, 'tb_alpha', 'CENTRO', 'op_dup2')],
      [{ ok: false, error: 'brand_name_taken' }, { ok: false, error: 'name_taken' }, { ok: false, error: 'name_taken' }], `🔴 ${L}: the older brand's and branches' names are taken`);
    assert.ok((await draftAs(w.db, 'tb_casa', 'Norte', 'op_norte')).ok && (await brandAs(w.db, 'tb_gemela', 'Gemela')).ok, `🔴 ${L}: a new branch and a new brand are created`);
    must(await renameBranchDirect(w.db, 'tb_casa', 'Matriz', 'op-early-0001'), 'the founder is renamed');
    must(await renameBrandDirect(w.db, 'tb_alpha', 'Alpha Dos', 'op-early-0002'), 'the older brand is renamed');
    assert.deepStrictEqual([w.db.get('restaurants/tb_casa/identity/location_name'), w.db.get('brands/tb_alpha/name'), JSON.stringify(noStores(w.db))], ['Matriz', 'Alpha Dos', stores0], `🔴 ${L}: renamed; nothing was added to any name store`);
  });

  await cell('BRN-LEGACY-IDENTITY: a brand rename reaches a legacy founder\'s identity that carries no brand_id (the established resolver, never brand_id presence); an identity that does not resolve to the brand refuses BEFORE anything is written (Codex #702 P2-6)', async (L) => {
    const w = await founderWorld('tb_casa', false); await ensureSeeded(w.db);
    assert.strictEqual(w.db.get('restaurants/tb_casa/identity/brand_id'), null, 'setup — an unenriched legacy identity');
    const g = genOf(w.db, 'tb_casa') || 0;   // a legacy brand record carries no generation yet
    assert.strictEqual((await renB(w, 'tb_casa', 'Casa Nueva', g, 'op-legacyb-001')).status, 200, `🔴 ${L}: the rename`);
    assert.deepStrictEqual([w.db.get('brands/tb_casa/name'), w.db.get('restaurants/tb_casa/identity/name'), w.db.get('restaurants/tb_casa/identity/version')], ['Casa Nueva', 'Casa Nueva', 5], `🔴 ${L}: the founder's identity carries the new name, version + 1`);
    // FAULT (hand-written: no writer produces it): the listed identity claims another brand
    await w.db.ref('restaurants/tb_casa/identity/brand_id').set('tb_ajena');
    const before = JSON.stringify([w.db.get('brands'), w.db.get('restaurants')]);
    assert.deepStrictEqual([await renB(w, 'tb_casa', 'Otra Casa', g + 1, 'op-legacyb-002'), JSON.stringify([w.db.get('brands'), w.db.get('restaurants')]), w.db.get('brand_ops')], [{ status: 409, body: { error: 'membership_conflict' } }, before, null], `🔴 ${L}: refused before any write`);
  });

  await cell('NAMES-OWN-KEYS: a brand or a branch called «Constructor» / «toString» is a name like any other — taken once, by whatever case, and never mistaken for a built-in (Codex #702 P2-7, P2-8)', async (L) => {
    const w = world(); await newBrand(w.db, 'tb_ctor', 'Constructor');
    assert.deepStrictEqual([await brandAs(w.db, 'tb_otra', 'constructor'), (await brandAs(w.db, 'tb_otra', 'toString')).ok], [{ ok: false, error: 'brand_name_taken' }, true], `🔴 ${L}: brand names`);
    assert.deepStrictEqual([(await draftAs(w.db, 'tb_ctor', 'Constructor', 'op_c1')).ok, await draftAs(w.db, 'tb_ctor', 'CONSTRUCTOR', 'op_c2'), (await draftAs(w.db, 'tb_ctor', 'hasOwnProperty', 'op_c3')).ok], [true, { ok: false, error: 'name_taken' }, true], `🔴 ${L}: branch names`);
  });

  const enrichCasa = (db, more = {}) => S.enrichLegacyIdentity(db, { rid: 'tb_casa', input: { location_name: 'Casa', prep_default_min: 20 }, expectedVersion: 4, now: ++T, clock: () => T, ...more });
  const CASA = 'restaurants/tb_casa/identity';
  const freshFounder = async () => { const w = await founderWorld('tb_casa', false); await ensureSeeded(w.db); return w; };

  await cell('OWN-OPID-REUSE: a create that reuses a RENAME\'s op id owns nothing of that rename — a draft under the renamed branch\'s name is refused name_taken and nothing changes (Codex #705 P1-1)', async (L) => {
    const w = world(); const rid = await stagedBranch(w);
    must(await renameBranchDirect(w.db, rid, 'Plaza', 'shared_op_1'), 'setup — Centro → Plaza under shared_op_1');
    const before = JSON.stringify(w.db.get('restaurants'));
    assert.deepStrictEqual(await draftAs(w.db, 'tb_alfa', 'Plaza', 'shared_op_1'), { ok: false, error: 'name_taken' }, `🔴 ${L}: the create is refused`);
    assert.deepStrictEqual([JSON.stringify(w.db.get('restaurants')), names(w.db, 'tb_alfa'), (await checkBrand(w.db, 'tb_alfa', { now: T })).findings], [before, [nameKey('Plaza')], []], `🔴 ${L}: no second «Plaza», the check is clean`);
  });

  await cell('ENRICH-LOCKED: a legacy enrichment runs under its brand\'s lock — a second one meanwhile is brand_busy; one interrupted after its write is finished by a resume; an expired holder a takeover finished writes nothing; one whose write does not land releases the lock and names nothing (Codex #705 P1-2)', async (L) => {
    {
      const w = await freshFounder(); let second;
      w.db.hooks[CASA] = async () => { second = await enrichCasa(w.db); };   // the first is about to write the identity
      const first = await enrichCasa(w.db);
      assert.deepStrictEqual([first, second.error, names(w.db, 'tb_casa'), w.db.get('brand_ops')], [{ ok: true, version: 5 }, 'brand_busy', [nameKey('Casa')], null], `🔴 ${L}: one at a time`);
      assert.deepStrictEqual(await draftAs(w.db, 'tb_casa', 'CASA', 'op_dup'), { ok: false, error: 'name_taken' }, `🔴 ${L}: no sibling under the founder's name`);
    }
    {
      const w = await freshFounder(); w.db.failAfter[CASA] = true;   // dies right after the identity write
      await assert.rejects(enrichCasa(w.db), /crash after/, 'setup — interrupted');
      T += S.LEASE_MS + 1;
      assert.deepStrictEqual([await resume(w.db, 'tb_casa'), w.db.get(`${CASA}/version`), names(w.db, 'tb_casa'), w.db.get('brand_ops')], [{ ok: true, version: 5 }, 5, [nameKey('Casa')], null], `🔴 ${L}: a resume finishes it — one version`);
    }
    {
      const w = await freshFounder(); let after;
      w.db.hooks[CASA] = async () => { T += S.LEASE_MS + 1; must(await resume(w.db, 'tb_casa'), 'setup — the takeover finishes'); after = JSON.stringify(w.db.get(CASA)); };
      const stale = await enrichCasa(w.db);
      assert.deepStrictEqual([stale.error, JSON.stringify(w.db.get(CASA)), w.db.get(`${CASA}/version`), w.db.get('brand_ops')], ['lease_lost', after, 5, null], `🔴 ${L}: the expired holder wrote nothing`);
    }
    {
      const w = await freshFounder();
      w.db.hooks[CASA] = async () => { must(await S.bumpIdentityVersion(w.db, { rid: 'tb_casa', expectedVersion: 4 }), 'setup — the identity moved meanwhile'); };
      assert.deepStrictEqual([await enrichCasa(w.db), names(w.db, 'tb_casa'), w.db.get('brand_ops'), w.db.get(`${CASA}/location_name`), noStores(w.db)], [{ ok: false, error: 'stale_branch' }, [], null, null, [null, null, null]], `🔴 ${L}: a write that does not land names nothing and releases the lock`);
      assert.ok((await draftAs(w.db, 'tb_casa', 'Casa', 'op_free')).ok, `🔴 ${L}: …so the name it asked for is free`);
    }
  });

  await cell('FENCE-SUPERSEDED-TAKEOVER: a takeover that was itself superseded — paused right before the identity write while a LATER takeover finished — writes nothing; a name the branch has since left is free, with nothing to clean up (Codex #705 P2-3, #706-4)', async (L) => {
    for (const dies of ['before the identity write', 'after the identity write']) for (const onward of [false, true]) {
      const w = world(); const rid = await stagedBranch(w); const ID = `restaurants/${rid}/identity`; const v = w.db.get(`${ID}/version`);
      if (dies === 'before the identity write') w.db.hooks[ID] = async () => { throw new Error('c1 dies'); }; else w.db.failAfter[ID] = true;
      await assert.rejects(renameBranchDirect(w.db, rid, 'Plaza', 'op-c1-000001'), /c1 dies|crash after/, 'setup — c1 interrupted');
      let after;
      w.db.hooks[ID] = async () => {   // c2 stands right before the identity write: c3 takes the op over and finishes it
        T += S.LEASE_MS + 1;
        must(await resume(w.db, 'tb_alfa'), 'setup — c3 finishes the rename');
        if (onward) must(await renameBranchDirect(w.db, rid, 'Sur', 'op-onward-001'), 'setup — renamed onward');
        after = JSON.stringify(w.db.get('restaurants'));
      };
      T += S.LEASE_MS + 1;
      const c2 = await S.resumeBranchOp(w.db, { brandId: 'tb_alfa', now: ++T, callId: `resume_c2_${T}`, clock: () => T });
      assert.deepStrictEqual([typeof after, c2.error, JSON.stringify(w.db.get('restaurants')), names(w.db, 'tb_alfa'), w.db.get(`${ID}/version`), w.db.get('brand_ops'), noStores(w.db)],
        ['string', 'lease_lost', after, [nameKey(onward ? 'Sur' : 'Plaza')], v + (onward ? 2 : 1), null, [null, null, null]], `🔴 ${L}: c1 dies ${dies}, ${onward ? 'renamed onward' : 'c3 holds it'} — c2 changed nothing`);
      if (onward) assert.ok((await draftAs(w.db, 'tb_alfa', 'Plaza', 'op_free')).ok, `🔴 ${L}: the abandoned name is free (c1 dies ${dies})`);
      else assert.deepStrictEqual(await draftAs(w.db, 'tb_alfa', 'plaza', 'op_dup'), { ok: false, error: 'name_taken' }, `🔴 ${L}: the name the branch carries is taken (c1 dies ${dies})`);
    }
  });

  await cell('ENRICH-RESUME-AFTER-EDIT: an enrichment that committed and died is recognised on resume even after a later edit moved the identity\'s version — it finishes, and the name it gave stays taken (Codex #706-1)', async (L) => {
    const w = await freshFounder(); w.db.failAfter[CASA] = true;
    await assert.rejects(enrichCasa(w.db), /crash after/, 'setup — committed «Casa» at version 5, then died');
    must(await S.bumpIdentityVersion(w.db, { rid: 'tb_casa', expectedVersion: 5 }), 'setup — a later edit: version 6');
    T += S.LEASE_MS + 1;
    assert.deepStrictEqual([await resume(w.db, 'tb_casa'), w.db.get(`${CASA}/location_name`), w.db.get(`${CASA}/version`), w.db.get('brand_ops')], [{ ok: true, version: 5 }, 'Casa', 6, null], `🔴 ${L}: the resume finishes — never stale_branch — and rewrites nothing`);
    assert.deepStrictEqual(await draftAs(w.db, 'tb_casa', 'Casa', 'op_dup'), { ok: false, error: 'name_taken' }, `🔴 ${L}: no second «Casa»`);
  });

  await cell('STALLED-CREATOR-FENCED: a creator paused AT its draft write, whose lease expired, whose creation a resume finished, whose draft was then deleted and whose name a sibling took — writes NOTHING when it wakes (lease_lost: the rid\'s delete count moved); no orphan draft, the sibling keeps the name (Codex #706-2, owner option B)', async (L) => {
    const w = world(); const sib = await stagedBranch(w); const cand = ridCandidates('tb_alfa', 'Norte', 1)[0];
    w.db.hooks[`restaurants/${cand}`] = async () => {   // c1 passed its last lease check and stands at the draft transaction
      T += S.LEASE_MS + 1;
      assert.deepStrictEqual(await resume(w.db, 'tb_alfa'), { ok: true, rid: cand }, 'setup — a resume finishes the creation');
      must(await S.deleteBranchDraft(w.db, { rid: cand, brandId: 'tb_alfa', now: ++T, clock: () => T }), 'setup — the draft is deleted');
      must(await renameBranchDirect(w.db, sib, 'Norte', 'shared_op_1'), 'setup — a sibling is renamed into the freed name, under the creator\'s op id');
    };
    const stale = await draftAs(w.db, 'tb_alfa', 'Norte', 'shared_op_1');
    assert.deepStrictEqual([stale, w.db.get(`restaurants/${cand}`), names(w.db, 'tb_alfa'), (await checkBrand(w.db, 'tb_alfa', { now: T })).findings, w.db.get('brand_ops')],
      [{ ok: false, error: 'lease_lost' }, { draft_seq: 1 }, [nameKey('Norte')], [], null], `🔴 ${L}: the stalled write is refused; the rid holds only its delete count; one «Norte»; the check is clean`);
    assert.deepStrictEqual(await draftAs(w.db, 'tb_alfa', 'NORTE', 'op_dup'), { ok: false, error: 'name_taken' }, `🔴 ${L}: no duplicate can be created`);
    // the freed rid is usable again: a later create lands on it, and ITS delete count is the new baseline
    must(await renameBranchDirect(w.db, sib, 'Centro', 'op-back-00002'), 'the sibling moves back');
    assert.deepStrictEqual([await draftAs(w.db, 'tb_alfa', 'Norte', 'op_again'), w.db.get(`restaurants/${cand}/draft_seq`), isObjT(w.db.get(`restaurants/${cand}/draft`))], [{ ok: true, rid: cand }, 1, true], `🔴 ${L}: the same rid takes a new draft`);
  });

  await cell('DRAFT-SEQ-READERS: the residue a deleted draft leaves at its rid ({ draft_seq }) is not a restaurant to ANY reader that lists `restaurants` — the consistency check, the branch status, the identities reader, the release preflight, the id seed, the access census, the membership census, the shared-identity check and the kitchen-floor CLI all pass over it (owner option B, condition 1)', async (L) => {
    const w = world(); const live = await stagedBranch(w);
    const gone = must(await draftAs(w.db, 'tb_alfa', 'Norte', 'op_norte'), 'a second draft').rid;
    must(await S.deleteBranchDraft(w.db, { rid: gone, brandId: 'tb_alfa', now: ++T, clock: () => T }), 'deleted');
    assert.deepStrictEqual(w.db.get(`restaurants/${gone}`), { draft_seq: 1 }, 'setup — the real delete leaves only the count');
    const has = (v) => JSON.stringify(v).includes(gone);
    assert.deepStrictEqual((await checkBrand(w.db, 'tb_alfa', { now: T })).findings, [], `🔴 ${L}: branch-check`);
    const out = []; assert.strictEqual(await require('../branches/branches-admin-core').runBranchesAdmin({ rtdb: w.db, op: 'status', id: 'tb_alfa', apply: false, nowMs: T, log: (l) => out.push(l) }), 0, 'status');
    assert.deepStrictEqual([Object.keys(JSON.parse(out.join('\n')).branches), has(out)], [[live], false], `🔴 ${L}: branches-admin status lists the live branch only`);
    assert.deepStrictEqual(Object.keys(await require('../brands/brand-store').readIdentities(w.db)), [live], `🔴 ${L}: the identities reader (projection publish, brands-admin)`);
    assert.strictEqual(has(PRE.preflight({ restaurants: w.db.get('restaurants'), writesEnabled: false, dispatchSources: [] })), false, `🔴 ${L}: the release preflight`);
    const SEED = require('../tools/id-claims-seed-core');
    const plan = SEED.planSeed(await SEED.readInputs({ db: w.db, fsPage: async () => ({ ids: [], next: null }), keys: async (p) => Object.keys(w.db.get(p) || {}) }));
    assert.deepStrictEqual([plan.conflicts, plan.uncovered, has(plan)], [[], [], false], `🔴 ${L}: the id seed plans no claim for it and stays clean`);
    const census = await require('../access/access-census-core').readWorld(w.db, 50);
    assert.deepStrictEqual([Object.keys(census.identities), [...census.rosters.keys()], [...census.locations].sort()], [[live], [], [live]], `🔴 ${L}: the access census`);
    assert.strictEqual(has(await require('../access/membership-admin-core').census(w.db)), false, `🔴 ${L}: the membership census`);
    // (this reader walks SDK snapshots — exists / forEach / child; the world's data is served to it through that shape)
    const sdkSnap = (v) => ({ val: () => v, exists: () => v != null, forEach: (cb) => { if (isObjT(v)) for (const k of Object.keys(v)) cb(sdkSnap(v[k])); }, child: (sub) => sdkSnap(sub.split('/').reduce((n, k) => (isObjT(n) && n[k] !== undefined ? n[k] : null), v)) });
    const sdkDb = { ref: (p) => ({ once: async () => sdkSnap(w.db.get(p)) }) };
    await w.db.ref(`restaurants/${live}/kitchen_staff/uid_cocina`).set(true);
    assert.deepStrictEqual([await require('../lib/driver-admin-ops').isSharedIdentity('uid_nadie', sdkDb), await require('../lib/driver-admin-ops').isSharedIdentity('uid_cocina', sdkDb)], [false, true], `🔴 ${L}: the shared-identity check walks past it and still finds a real kitchen member`);
    const FL = require('../tools/client-floor-admin');
    const d = await FL.discoverRestaurants(w.db, async () => [live]);
    const fp = FL.planFloor({ kind: 'kitchen', op: 'set', value: 1, current: await FL.readCurrent(w.db, 'kitchen', d.rids, d.floorKeys), rids: d.rids, floorKeys: d.floorKeys, registryOk: d.registryOk, maxCompat: 5 });
    assert.deepStrictEqual([d.rids, fp.ok, Object.keys(fp.updates), await FL.applyPlan(w.db, fp, { kind: 'kitchen', target: 1 }), w.db.get(`restaurants/${gone}`)],
      [[live], true, [FL.kitchenPath(live)], { ok: true, mismatched: [] }, { draft_seq: 1 }], `🔴 ${L}: the kitchen-floor CLI sets the floor on the live branch only; the residue is untouched and the re-scan passes`);
    assert.deepStrictEqual([await draftAs(w.db, 'tb_alfa', 'Norte', 'op_norte2'), w.db.get(`restaurants/${gone}/draft_seq`)], [{ ok: true, rid: gone }, 1], `🔴 ${L}: …and the rid takes a new draft`);
  });

  await cell('NUMERIC-OP-IDS: a brand whose op ids are all numbers — the SDK hands its op-id mappings back as an ARRAY — keeps every guarantee: a sibling draft\'s name is taken, the check is clean, the drafts are listed, a bound delete works, the id seed plans cleanly (Codex #708 P1-1)', async (L) => {
    const w = world(); await ensureSeeded(w.db);
    const first = must(await S.createBrandWithDraft(w.db, { brandId: 'tb_num', brandName: 'Num', input: draftIn('tb_num', 'Centro'), opId: '0', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'brand, op id 0').rid;
    // (the seed names a brand's creating op only while the brand has ONE allocating mapping — here [m0], an array)
    const SEED = require('../tools/id-claims-seed-core');
    const plan = SEED.planSeed(await SEED.readInputs({ db: w.db, fsPage: async () => ({ ids: [], next: null }), keys: async (p) => Object.keys(w.db.get(p) || {}) }));
    assert.deepStrictEqual([plan.conflicts, plan.uncovered], [[], []], `🔴 ${L}: the id seed finds the brand's claim owned by its creating op`);
    const norte = must(await draftAs(w.db, 'tb_num', 'Norte', '1'), 'draft, op id 1').rid;
    assert.ok(Array.isArray((await w.db.ref('branch_op_ids/tb_num').once('value')).val()), 'premise — the mappings come back as an array, as from the SDK');
    assert.deepStrictEqual(await draftAs(w.db, 'tb_num', 'NORTE', '2'), { ok: false, error: 'name_taken' }, `🔴 ${L}: no second «Norte»`);
    assert.deepStrictEqual([names(w.db, 'tb_num'), (await checkBrand(w.db, 'tb_num', { now: T })).findings], [[nameKey('Centro'), nameKey('Norte')].sort(), []], `🔴 ${L}: two branches, the check clean`);
    const listed = await require('../branches/drafts').draftsOfBrand(w.db, 'tb_num');
    assert.deepStrictEqual(listed.map((d) => d.rid).sort(), [first, norte].sort(), `🔴 ${L}: both drafts are listed`);
    assert.deepStrictEqual([await S.deleteBranchDraft(w.db, { rid: norte, brandId: 'tb_num', bind: true, now: ++T, clock: () => T }), w.db.get(`restaurants/${norte}`), w.db.get('branch_op_ids/tb_num/1')], [{ ok: true }, { draft_seq: 1 }, null], `🔴 ${L}: a bound (portal) delete finds the draft's mapping`);
    assert.ok((await draftAs(w.db, 'tb_num', 'NORTE', '2')).ok, `🔴 ${L}: …and the freed name is free`);
    // the SDK's boundary (max < 2 × count): op ids «1» and «3» alone are already an array [null, m1, null, m3] — holes and all
    must(await S.createBrandWithDraft(w.db, { brandId: 'tb_gap', brandName: 'Gap', input: draftIn('tb_gap', 'Centro'), opId: '1', callerUid: 'tbadmin', now: ++T, clock: () => T }), 'brand, op id 1');
    must(await draftAs(w.db, 'tb_gap', 'Norte', '3'), 'draft, op id 3');
    const gap = (await w.db.ref('branch_op_ids/tb_gap').once('value')).val();
    assert.deepStrictEqual([Array.isArray(gap), gap.length, gap[0], gap[2]], [true, 4, null, null], 'premise — an array with holes');
    assert.deepStrictEqual([await draftAs(w.db, 'tb_gap', 'norte', '5'), (await checkBrand(w.db, 'tb_gap', { now: T })).findings], [{ ok: false, error: 'name_taken' }, []], `🔴 ${L}: the holes are skipped, the names still found`);
  });

  await cell('REFUSAL-FENCES-OLDER-WORKER: a rename paused AT its identity write whose lease expired, whose op an audited takeover then joined, was swept and REFUSED (audit_voided, lock released) — never lands afterwards: the refusal moved the identity\'s version first, so a draft created under the freed name stays the only one (Codex #708 P1-2); a brand rename in the same order never lands either: the refusal moved the brand generation (Codex #709 P1-1)', async (L) => {
    {
      const w = world(); const rid = await stagedBranch(w); const ID = `restaurants/${rid}/identity`; let refused; let plaza;
      w.db.hooks[ID] = async () => {   // c1 passed its last lease check and stands at the identity transaction
        T += S.LEASE_MS + 1; const at = ++T;
        w.db.hooks[ID] = async () => { await w.sweep(at + AUDIT.SWEEP_AFTER_MS); };   // the audited takeover is swept before ITS write
        refused = await ren(w, rid, 'Plaza', 1, 'op-fence-0001', at);
        assert.deepStrictEqual([refused, w.db.get('brand_ops')], [{ status: 503, body: { error: 'audit_voided', retryable: true } }, null], 'setup — the takeover is refused and the lock released');
        plaza = await draftAs(w.db, 'tb_alfa', 'Plaza', 'op_plaza');
      };
      const stale = await renameBranchDirect(w.db, rid, 'Plaza', 'op-fence-0001');
      assert.deepStrictEqual([stale.error, plaza.ok, w.db.get(`${ID}/location_name`), w.db.get(`${ID}/version`), names(w.db, 'tb_alfa'), (await checkBrand(w.db, 'tb_alfa', { now: T })).findings],
        ['lease_lost', true, 'Centro', 2, [nameKey('Centro'), nameKey('Plaza')].sort(), []], `🔴 ${L}: the older worker wrote nothing — ONE «Plaza» (the draft); the refusal's fence is the version it moved`);
      assert.deepStrictEqual(records(w.db).filter((x) => x.op === 'adminRename').map((x) => x.outcome), ['refused:not_committed'], `🔴 ${L}: the audit still says nothing was renamed — and nothing was`);
    }
    {
      const w = world(); const rid = await stagedBranch(w); const g = genOf(w.db, 'tb_alfa');
      w.db.hooks.brands = async () => {   // c1 stands at the `brands` transaction; NO other brand takes the name (Codex #709 P1-1)
        T += S.LEASE_MS + 1; const at = ++T;
        w.db.hooks.brands = async () => { await w.sweep(at + AUDIT.SWEEP_AFTER_MS); };
        assert.deepStrictEqual([await renB(w, 'tb_alfa', 'Beta', g, 'op-fence-0002', at), w.db.get('brand_ops')], [{ status: 503, body: { error: 'audit_voided', retryable: true } }, null], 'setup — the takeover is refused and the lock released');
      };
      const stale = await renameBrandDirect(w.db, 'tb_alfa', 'Beta', 'op-fence-0002');
      assert.deepStrictEqual([stale.error, w.db.get('brands/tb_alfa/name'), w.db.get(`restaurants/${rid}/identity/name`), genOf(w.db, 'tb_alfa'), bnames(w.db)], ['lease_lost', 'Alfa', 'Alfa', g + 1, [nameKey('Alfa')]],
        `🔴 ${L}: the older brand rename wrote nothing — no half rename; the refusal's fence is the generation it moved`);
      assert.deepStrictEqual(records(w.db).filter((x) => x.op === 'adminRename').map((x) => x.outcome), ['refused:not_committed'], `🔴 ${L}: the audit is true`);
    }
  });

  await cell('CREATE-NEW-RID-ONLY: the draft is written by ONE transaction on the rid\'s node, and only while that node is not a restaurant — an identity that appears there first refuses rid_conflict with nothing written (owner option B, condition 2)', async (L) => {
    const w = world(); await stagedBranch(w); const cand = ridCandidates('tb_alfa', 'Norte', 1)[0];
    const live = { brand_id: 'tb_ajena', location_name: 'Ajena', version: 1 };
    w.db.hooks[`restaurants/${cand}`] = async () => { await w.db.ref(`restaurants/${cand}/identity`).set(live); };   // FAULT (hand-written: no writer puts an identity on a reserved rid)
    assert.deepStrictEqual([await draftAs(w.db, 'tb_alfa', 'Norte', 'op_norte'), w.db.get(`restaurants/${cand}`)], [{ ok: false, error: 'rid_conflict' }, { identity: live }], `🔴 ${L}: refused; the node is exactly the other writer's`);
  });

  await cell('SUPERSEDED-CREATE-RESTAMP: a create takeover that was itself superseded — paused before re-stamping the finished draft while the branch was materialized and renamed away and a sibling\'s rename into the freed name (same op id) was interrupted — touches nothing of that rename: it resumes to the end (Codex #706-3)', async (L) => {
    const w = world(); const sib = await stagedBranch(w); const cand = ridCandidates('tb_alfa', 'Norte', 1)[0];
    w.db.failAfter[`restaurants/${cand}`] = true;   // c1 dies right after its draft write
    await assert.rejects(draftAs(w.db, 'tb_alfa', 'Norte', 'shared_op_1'), /crash after/, 'setup — the creation is interrupted with its draft written');
    w.db.hooks[`rid_reservations/${cand}`] = async () => {   // c2 (a takeover) is about to re-stamp what the finished op owns
      T += S.LEASE_MS + 1;
      assert.deepStrictEqual(await resume(w.db, 'tb_alfa'), { ok: true, rid: cand }, 'setup — c3 finishes the creation');
      must(await S.materializeBranch(w.db, { rid: cand, token: await draftTokenOf(w.db, cand), location: LOC, now: ++T, clock: () => T }), 'setup — materialized');
      must(await renameBranchDirect(w.db, cand, 'Sur', 'op-away-00002'), 'setup — renamed away: «Norte» is free');
      w.db.hooks[`restaurants/${sib}/identity`] = async () => { throw new Error('rename dies'); };
      await assert.rejects(renameBranchDirect(w.db, sib, 'Norte', 'shared_op_1'), /rename dies/, 'setup — the sibling\'s rename into «Norte» (the creator\'s op id) is interrupted before its write');
    };
    T += S.LEASE_MS + 1;
    const c2 = await S.resumeBranchOp(w.db, { brandId: 'tb_alfa', now: ++T, callId: `resume_c2_${T}`, clock: () => T });
    assert.deepStrictEqual([c2.error, w.db.get('brand_ops/tb_alfa/kind')], ['lease_lost', 'rename_branch'], `🔴 ${L}: the superseded takeover ends lease_lost; the interrupted rename still holds the brand`);
    T += S.LEASE_MS + 1;
    const done = await resume(w.db, 'tb_alfa');
    assert.deepStrictEqual([done.ok, w.db.get(`restaurants/${sib}/identity/location_name`), names(w.db, 'tb_alfa'), w.db.get('brand_ops'), (await checkBrand(w.db, 'tb_alfa', { now: T })).findings, noStores(w.db)],
      [true, 'Norte', [nameKey('Norte'), nameKey('Sur')].sort(), null, [], [null, null, null]], `🔴 ${L}: the rename resumes to the end — never name_taken, no blocked name, the lock released`);
  });

  await cell('OLD-FORMAT-RESUME: a rename an EARLIER format of this slice left in flight (its reservation fields in the plan, its reserved / released steps) resumes to the end under this writer — whatever point it died at; its leftover reservation is inert (Codex #706-5, #705 P2-4)', async (L) => {
    const oldWorld = async (sha, seeded) => {
      const OLD = storeAt(sha); const w = world(); await ensureSeeded(w.db);
      if (seeded) await w.db.ref('brand_names_meta/seeded').set({ at: 1, count: 0 });   // the OLD writer's precondition (hand-stamped: its seed tool is gone with the stores)
      const rid = must(await OLD.createBrandWithDraft(w.db, { brandId: 'tb_alfa', brandName: 'Alfa', input: draftIn('tb_alfa', 'Centro'), opId: 'op_tb_alfa', callerUid: 'tbadmin', now: ++T, clock: () => T }), `the ${sha} writer's brand`).rid;
      must(await OLD.materializeBranch(w.db, { rid, token: await draftTokenOf(w.db, rid), location: LOC, now: ++T, clock: () => T }), 'materialized');
      return { OLD, w, rid, v: w.db.get(`restaurants/${rid}/identity/version`) };
    };
    {   // 69655e368: interrupted right after taking the lock (step `start`)
      const { OLD, w, rid, v } = await oldWorld('69655e368', false);
      w.db.hooks['brand_ops/tb_alfa'] = async () => { w.db.hooks['brand_ops/tb_alfa'] = async () => { throw new Error('dies'); }; };   // the lock is taken, then the holder dies
      await assert.rejects(OLD.renameBranch(w.db, { rid, name: 'Plaza', expectedVersion: v, opId: 'op-old-000001', now: ++T, clock: () => T }), /dies/, 'setup — interrupted right after the lock');
      T += S.LEASE_MS + 1;
      assert.deepStrictEqual([(await resume(w.db, 'tb_alfa')).ok, w.db.get(`restaurants/${rid}/identity/location_name`), w.db.get(`restaurants/${rid}/identity/version`), w.db.get('brand_ops')], [true, 'Plaza', v + 1, null], `🔴 ${L}: 69655e368 at start — renamed, the lock released`);
    }
    for (const sha of ['d8ef1977f', 'c82ee061c']) for (const dies of ['before the identity write', 'after the identity write']) {
      const { OLD, w, rid, v } = await oldWorld(sha, true); const ID = `restaurants/${rid}/identity`;
      if (dies === 'before the identity write') w.db.hooks[ID] = async () => { throw new Error('dies'); }; else w.db.failAfter[ID] = true;
      await assert.rejects(OLD.renameBranch(w.db, { rid, name: 'Plaza', expectedVersion: v, opId: 'op-old-000002', now: ++T, clock: () => T }), /dies|crash after/, 'setup — interrupted');
      assert.deepStrictEqual([w.db.get('brand_ops/tb_alfa/kind'), isObjT(w.db.get(`brand_branch_names/tb_alfa/${nameKey('Plaza')}`))], ['rename_branch', true], `setup — ${sha}: an op in flight, its reservation written`);
      T += S.LEASE_MS + 1;
      assert.deepStrictEqual([await resume(w.db, 'tb_alfa'), w.db.get(`${ID}/location_name`), w.db.get(`${ID}/version`), w.db.get('brand_ops')], [{ ok: true, rid, version: v + 1 }, 'Plaza', v + 1, null], `🔴 ${L}: ${sha}, died ${dies} — resumed to the end, ONE bump, the lock released`);
      assert.deepStrictEqual([(await draftAs(w.db, 'tb_alfa', 'Centro', 'op_free')).ok, await draftAs(w.db, 'tb_alfa', 'PLAZA', 'op_dup')], [true, { ok: false, error: 'name_taken' }], `🔴 ${L}: ${sha} — the old name is free, the new one taken (the leftover entries decide nothing)`);
    }
    {   // a BRAND rename the c82ee061c writer left after its brand write (step `reserved`): every identity still gets the name, once
      const { OLD, w, rid, v } = await oldWorld('c82ee061c', true); const g = genOf(w.db, 'tb_alfa');
      w.db.failAfter['brands/tb_alfa'] = true;
      await assert.rejects(OLD.renameBrand(w.db, { brandId: 'tb_alfa', name: 'Beta', expectedGen: g, opId: 'op-old-000003', now: ++T, clock: () => T }), /crash after/, 'setup — interrupted after the brand write');
      T += S.LEASE_MS + 1;
      assert.deepStrictEqual([await resume(w.db, 'tb_alfa'), w.db.get('brands/tb_alfa/name'), genOf(w.db, 'tb_alfa'), w.db.get(`restaurants/${rid}/identity/name`), w.db.get(`restaurants/${rid}/identity/version`), w.db.get('brand_ops')],
        [{ ok: true, brand_id: 'tb_alfa', generation: g + 1 }, 'Beta', g + 1, 'Beta', v + 1, null], `🔴 ${L}: the brand rename resumes — one generation, one identity bump, the lock released`);
      assert.ok((await brandAs(w.db, 'tb_otra', 'Alfa')).ok, `🔴 ${L}: the brand's old name is free`);
    }
  });

  await cell('DEADLINE-CHECK: a write that CREATES a node where nothing is — a new brand\'s id claim, the op-id mapping, the rid\'s claim, the rid reservation, the brand record — is made only in the first half of the lease: a holder whose clock passes the margin right before any of the five is refused (lease_lost) with that node and every later one unwritten, and a retry after the lease completes the creation cleanly (owner 2026-12-07, Codex #709 P1-2)', async (L) => {
    const cand = ridCandidates('tb_dl', 'Centro', 1)[0];
    const ROWS = [['the brand-id claim', 'id_claims/tb_dl'], ['the op-id mapping', 'branch_op_ids/tb_dl/op_dl'], ['the rid claim', `id_claims/${cand}`], ['the rid reservation', `rid_reservations/${cand}`], ['the brand record', 'brands/tb_dl'], ['the draft', `restaurants/${cand}/draft`]];
    const create = (db, clock) => S.createBrandWithDraft(db, { brandId: 'tb_dl', brandName: 'Deadline', input: draftIn('tb_dl', 'Centro'), opId: 'op_dl', callerUid: 'tbadmin', now: ++T, clock });
    const refusedAt = new Set();
    // the real creator, once per lease write k: its clock passes the margin right after its k-th write of the lock (a freeze
    // between a renewal and the write that follows it)
    for (let k = 1; ; k += 1) {
      const w = world(); await ensureSeeded(w.db);
      let locks = 0; let jumped = false;
      const clock = () => T;
      // every create among the five, as the store commits it: the holder's clock against the lease it holds at that instant
      const late = []; const made = new Set(); const push = w.db.writes.push.bind(w.db.writes);
      w.db.writes.push = (e) => {
        for (const [what, path] of ROWS) {
          if (made.has(path) || w.db.get(path) == null || !(e[1] === path || path.startsWith(`${e[1]}/`))) continue;
          made.add(path);
          if (!(T <= w.db.get('brand_ops/tb_dl/lease/until') - S.MARGIN_MS)) late.push(what);
        }
        if (e[1] === 'brand_ops/tb_dl' && (locks += 1) === k) { T += S.MARGIN_MS + 1; jumped = true; }
        return push(e);
      };
      const r = await create(w.db, clock);
      assert.deepStrictEqual(late, [], `🔴 ${L} (k=${k}): no create lands past the margin`);
      if (!jumped) { assert.deepStrictEqual(r, { ok: true, rid: cand }, 'the sweep ends on an undisturbed creation'); break; }
      if (r.ok) { assert.deepStrictEqual([r.rid, isObjT(w.db.get(`restaurants/${cand}/draft`)), w.db.get('brand_ops')], [cand, true, null], `🔴 ${L} (k=${k}): a creation the jump did not catch at a create completes`); continue; }
      const i = ROWS.findIndex(([, path]) => w.db.get(path) == null);
      assert.deepStrictEqual([r, i >= 0, ROWS.slice(Math.max(i, 0)).map(([, path]) => w.db.get(path)).filter((v) => v != null), w.db.get(`restaurants/${cand}`)], [{ ok: false, error: 'lease_lost' }, true, [], null],
        `🔴 ${L} (k=${k}): refused before ${i >= 0 ? ROWS[i][0] : '?'} — it and everything after it unwritten, no draft`);
      refusedAt.add(ROWS[i][0]);
      T += S.LEASE_MS + 1;
      assert.deepStrictEqual([await create(w.db, () => T), w.db.get('brands/tb_dl/name'), (await checkBrand(w.db, 'tb_dl', { now: T })).findings, w.db.get('brand_ops')], [{ ok: true, rid: cand }, 'Deadline', [], null],
        `🔴 ${L} (k=${k}): a retry after the lease completes the creation; the check is clean; the lock is released`);
    }
    assert.deepStrictEqual([...refusedAt], ROWS.map(([what]) => what), `🔴 ${L}: each create — and the draft — is refused when the margin passes right before it`);
    // the margin counts from the LAST renewal, not from the start of the op: a slow holder that keeps renewing (a minute per
    // lease write, well over the margin in all) is never refused
    const w = world(); await ensureSeeded(w.db); let slow = 0; const push = w.db.writes.push.bind(w.db.writes);
    w.db.writes.push = (e) => { if (e[1] === 'brand_ops/tb_dl') { T += 60 * 1000; slow += 60 * 1000; } return push(e); };
    assert.deepStrictEqual([await create(w.db, () => T), slow > S.MARGIN_MS, w.db.get('brand_ops')], [{ ok: true, rid: cand }, true, null], `🔴 ${L}: a slow creation that keeps renewing completes`);
  });

  await cell('DEADLINE-EVERY-OP: the deadline check stands before EVERY write of EVERY op kind (owner 2026-12-07, Codex #712) — the real writer of each kind, run once per write it makes (lease renewals and data writes alike) with its clock passing the margin right after it: it is refused (lease_lost) with NOTHING written from that instant on, or it had already renewed and ends exactly as an undisturbed run; no write of any kind ever commits past the margin', async (L) => {
    const PATHS = ['brands', 'restaurants', 'branch_op_ids', 'rid_reservations', 'id_claims', 'admin_ops', 'dispatcher_alerts', 'brand_members', 'public', 'member_invites', 'member_of', 'catalog_integrity'];
    const snapOf = (db) => JSON.stringify(PATHS.map((x) => db.get(x)));
    const ready = async (db, brandId, rid) => { await owner(db, brandId, 'ownerDK'); await db.ref(`restaurants/${rid}/handhelds/h1`).set({ kind: 'handheld', last_seen: T }); await db.ref(`menus/${brandId}`).set({ published: true }); await require('../test/_pricing-live').live(db); };   // B5: the activation flag is set (the real writer)
    const on = async (db, brandId) => { const rid = await firstStaged(db, brandId, 'Marca'); await ready(db, brandId, rid); must(await S.activateBrand(db, { brandId, open: [rid], now: ++T, clock: () => T, readers: readyReaders(portalReaders(db, brandId)) }), 'setup — on'); return rid; };
    const B = 'tb_dk';
    // each: a fresh world prepared by the real writers, and the ONE call under test (its clock injected)
    const KINDS = {
      edit_draft: async (db) => { const rid = await newBrand(db, B, 'Marca'); const token = await draftTokenOf(db, rid); return (clock) => S.updateBranchProfile(db, { rid, patch: { prep_default_min: 30 }, expected: token, now: ++T, clock }); },
      delete_draft: async (db) => { await newBrand(db, B, 'Marca'); const rid = await secondDraft(db, B); return (clock) => S.deleteBranchDraft(db, { rid, brandId: B, now: ++T, clock }); },
      delete_brand: async (db) => { await newBrand(db, B, 'Marca'); await secondDraft(db, B); const DB = require('../test/_delete-brand'); DB.fxOf(db); return (clock) => DB.dropBrand(db, B, { now: ++T, clock }); },   // B13 S5b
      materialize: async (db) => { const rid = await newBrand(db, B, 'Marca'); const token = await draftTokenOf(db, rid); return (clock) => S.materializeBranch(db, { rid, token, location: LOC, now: ++T, clock }); },
      rename_draft: async (db) => { const rid = await newBrand(db, B, 'Marca'); const token = await draftTokenOf(db, rid); return (clock) => S.renameDraft(db, { rid, name: 'Plaza', token, opId: 'op-dk-0000002', now: ++T, clock }); },   // G6-b
      rename_branch: async (db) => { const rid = await firstStaged(db, B, 'Marca'); return (clock) => S.renameBranch(db, { rid, name: 'Plaza', expectedVersion: db.get(`restaurants/${rid}/identity/version`), opId: 'op-dk-0000001', now: ++T, clock }); },
      rename_brand: async (db) => { await firstStaged(db, B, 'Marca'); return (clock) => S.renameBrand(db, { brandId: B, name: 'Otra Marca', expectedGen: db.get(`brands/${B}/projection_gen`), opId: 'op-dk-0000002', now: ++T, clock }); },
      enrich_legacy: async (db) => {
        const BS = require('../brands/brand-store');
        const pre = { name: 'Fundadora', phone: '+50499990009', hours: H7, hub_lat: 15.5, hub_lng: -88.0, address_line: 'Calle 9', delivery_radius_km: 5, whatsapp_instance: '', whatsapp_enabled: false, active: true, active_changed_at: 1, version: 4 };
        await db.ref(`restaurants/${B}/identity`).set(pre);
        must(await BS.applySeedLegacy(db, must(BS.planSeedLegacy({ rid: B, identity: pre, existing: null, nowMs: ++T }), 'seed plan')), 'seed'); await ensureSeeded(db);
        return (clock) => S.enrichLegacyIdentity(db, { rid: B, input: { location_name: 'Casa', prep_default_min: 20 }, expectedVersion: 4, now: ++T, clock });
      },
      activate_brand: async (db) => { const rid = await firstStaged(db, B, 'Marca'); await ready(db, B, rid); return (clock) => S.activateBrand(db, { brandId: B, open: [rid], now: ++T, clock, readers: readyReaders(portalReaders(db, B)) }); },
      deactivate_brand: async (db) => { await on(db, B); return (clock) => S.deactivateBrand(db, { brandId: B, now: ++T, clock }); },
      activate: async (db) => {
        await on(db, B); const rid = await secondDraft(db, B);
        must(await S.materializeBranch(db, { rid, token: await draftTokenOf(db, rid), location: LOC, now: ++T, clock: () => T }), 'setup — the second branch is staged');
        await db.ref(`restaurants/${rid}/handhelds/h1`).set({ kind: 'handheld', last_seen: T });
        return (clock) => S.setBranchActive(db, { rid, active: true, expectedVersion: db.get(`restaurants/${rid}/identity/version`), now: ++T, clock, readers: portalReaders(db, B) });
      },
    };
    const refusals = {};
    for (const [kind, build] of Object.entries(KINDS)) {
      const w0 = world(); const want = await (await build(w0.db))(() => T);
      assert.ok(want && want.ok === true && w0.db.get('brand_ops') == null, `setup — an undisturbed ${kind} succeeds: ${JSON.stringify(want)}`);
      refusals[kind] = 0;
      for (let k = 1; ; k += 1) {
        const w = world(); const run = await build(w.db);
        let locks = 0; let jumped = false; let atJump = null; const late = []; const push = w.db.writes.push.bind(w.db.writes);
        w.db.writes.push = (e) => {
          const r = push(e); const lease = w.db.get(`brand_ops/${B}/lease`);
          if (e[1] !== `brand_ops/${B}` && lease && !(T <= lease.until - S.MARGIN_MS)) late.push(e[1]);
          if ((locks += 1) === k) { T += S.MARGIN_MS + 1; jumped = true; atJump = snapOf(w.db); }   // the freeze: right after the k-th write, whichever it is
          return r;
        };
        const r = await run(() => T);
        assert.deepStrictEqual(late, [], `🔴 ${L} (${kind}, k=${k}): no write lands past the margin`);
        if (!jumped) break;
        if (r && r.error === 'lease_lost') { refusals[kind] += 1; assert.strictEqual(snapOf(w.db), atJump, `🔴 ${L} (${kind}, k=${k}): a refused holder wrote nothing after the margin passed`); } else assert.deepStrictEqual([r && r.ok, Object.keys(r || {}).sort(), w.db.get('brand_ops')], [true, Object.keys(want).sort(), null], `🔴 ${L} (${kind}, k=${k}): a holder that had renewed ends as an undisturbed run — done, lock released`);
      }
    }
    assert.deepStrictEqual(Object.entries(refusals).filter(([, n]) => n < 1).map(([kind]) => kind), [], `🔴 ${L}: every op kind is refused at its deadline at least once`);
    assert.deepStrictEqual(Object.keys(KINDS).concat('create_draft').sort(), ['activate', 'activate_brand', 'create_draft', 'deactivate_brand', 'delete_brand', 'delete_draft', 'edit_draft', 'enrich_legacy', 'materialize', 'rename_branch', 'rename_brand', 'rename_draft'], `🔴 ${L}: all eleven op kinds are covered (create_draft: DEADLINE-CHECK)`);
  });

  await cell('DEADLINE-ACCEPTED-LEFTOVER: the one case the owner accepted (2026-12-07) — a creator that passed the deadline check and then froze AT its brand-record write for longer than the whole lease, whose op a takeover refused (brand_name_taken) and undid, whose rival was then renamed away — leaves a brand record with nothing behind it, and the consistency check REPORTS it (Codex #709 P1-2 reproduction)', async (L) => {
    const w = world(); await ensureSeeded(w.db); let refused;
    w.db.hooks.brands = async () => {   // the creator passed its lease check and its deadline check and stands at the `brands` transaction
      T += S.LEASE_MS + 1;
      must(await brandAs(w.db, 'tb_rival', 'Orfa'), 'setup — a rival brand takes the name meanwhile');
      refused = await brandAs(w.db, 'tb_orfa', 'Orfa');   // the takeover of the frozen creation
      must(await renameBrandDirect(w.db, 'tb_rival', 'Otra', 'op-rival-00001'), 'setup — the rival is renamed away');
    };
    const stale = await brandAs(w.db, 'tb_orfa', 'Orfa');
    const rid = Object.keys(w.db.get('brands/tb_orfa/locations') || {})[0];
    assert.deepStrictEqual([refused, stale, w.db.get('id_claims/tb_orfa'), w.db.get('branch_op_ids/tb_orfa'), w.db.get(`restaurants/${rid}`), w.db.get('brand_ops/tb_orfa')],
      [{ ok: false, error: 'brand_name_taken' }, { ok: false, error: 'lease_lost' }, null, null, null, null], 'setup — the accepted case: the late brand record landed after the undo; the frozen creator wrote nothing more');
    assert.deepStrictEqual((await checkBrand(w.db, 'tb_orfa', { now: T })).findings, [{ code: 'listed_without_branch', rid }], `🔴 ${L}: the check reports the leftover brand`);
  });

  await cell('STALE-HOLDER-712: Codex #712, the three late writes — a brand rename on a brand deleted and created again (since B13 S4 its id is RETIRED: nothing can be created there again, so the late rename finds no brand), a materialize whose takeover was refused, a mapping update on an allocation made again. A holder whose clock passed the margin before the write is REFUSED there and the rest of the story ends clean; the one accepted case (frozen AT the write for longer than the whole lease) lands, and the consistency check REPORTS what it leaves', async (L) => {
    // the number of lease writes `run` makes before its n-th write of `target` (a dry run in its own world)
    const locksBefore = async (build, brand, target, nth = 1) => {
      const w = world(); const run = await build(w); let locks = 0; let seen = 0; let at = null; const push = w.db.writes.push.bind(w.db.writes);
      w.db.writes.push = (e) => { if (e[1] === `brand_ops/${brand}`) locks += 1; else if (e[1] === target && (seen += 1) === nth && at === null) at = locks; return push(e); };
      await run(); assert.ok(at > 0, `setup — the dry run reached ${target}`); return at;
    };
    // the freeze BEFORE the check: the holder's clock passes the margin right after its n-th lease write
    const freezeAfterLock = (db, brand, n) => { let c = 0; const push = db.writes.push.bind(db.writes); db.writes.push = (e) => { const r = push(e); if (e[1] === `brand_ops/${brand}` && (c += 1) === n) T += S.MARGIN_MS + 1; return r; }; };
    const findings = async (db, b) => (await checkBrand(db, b, { now: T })).findings;

    // (1) a brand rename; its brand is deleted — and its id is retired: the same id cannot be created again
    {
      const build = async (w) => { await newBrand(w.db, 'tb_gen', 'Alfa'); return () => renameBrandDirect(w.db, 'tb_gen', 'Beta', 'op-gen-000001'); };
      const after = async (w) => {   // the takeover finishes the rename; the founding draft goes with its brand; the same id is created again and staged
        T += S.LEASE_MS + 1;
        must(await resume(w.db, 'tb_gen'), 'setup — the takeover finishes the rename');
        must(await dropBrand(w.db, 'tb_gen'), 'setup — the never-opened brand is deleted');
        assert.deepStrictEqual(await S.createBrandWithDraft(w.db, { brandId: 'tb_gen', brandName: 'Gamma', input: draftIn('tb_gen', 'Centro'), opId: 'op_tb_gen', callerUid: 'tbadmin', now: ++T, clock: () => T }), { ok: false, error: 'id_retired' }, `🔴 ${L} (1): the deleted brand's id is retired — never created again`);
        return w.db.get('id_claims/tb_gen');
      };
      const n = await locksBefore(build, 'tb_gen', 'brands');
      const w = world(); const run = await build(w); freezeAfterLock(w.db, 'tb_gen', n);
      const refused = await run(); const b0 = w.db.get('brands/tb_gen/name'); const ret = await after(w);
      assert.deepStrictEqual([refused, b0, w.db.get('brands/tb_gen'), ret && ret.retired, w.db.get('brand_ops')],
        [{ ok: false, error: 'lease_lost' }, 'Alfa', null, true, null], `🔴 ${L} (1): past the margin the rename is refused before its write; the brand is then deleted and its id retired`);
      const v = world(); const stale0 = await build(v); let ret2;
      v.db.hooks.brands = async () => { ret2 = await after(v); };   // frozen AT the `brands` transaction: the brand is gone when the write lands
      const late = await stale0();
      assert.deepStrictEqual([late.ok, v.db.get('brands/tb_gen'), v.db.get('brands'), v.db.get('id_claims/tb_gen'), v.db.get('brand_ops')], [false, null, null, ret2, null],
        `🔴 ${L} (1): the late rename finds NO brand and writes nothing — the old accepted case (a brand created again under the same id took the stale name) cannot occur any more (${JSON.stringify(late)})`);
    }
    // (2) a materialize whose audited takeover is swept and refused
    {
      const build = async (w) => { await stagedBranch(w); const rid = await secondDraft(w.db, 'tb_alfa'); const token = await draftTokenOf(w.db, rid); return Object.assign(() => S.materializeBranch(w.db, { rid, token, location: LOC, now: ++T, clock: () => T }), { rid, token }); };
      const takeover = async (w, run) => {   // an audited attempt joins the op after the lease, is swept before its write and refused
        T += S.LEASE_MS + 1; const at = ++T;
        w.db.hooks[`restaurants/${run.rid}`] = async () => { await w.sweep(at + AUDIT.SWEEP_AFTER_MS); };
        const r = await w.call('adminMaterialize', { rid: run.rid, draft_token: run.token, location: LOC }, at);
        assert.deepStrictEqual([r, w.db.get('brand_ops')], [{ status: 503, body: { error: 'audit_voided', retryable: true } }, null], 'setup — the takeover is refused and the lock released');
      };
      const probe = await build(world()); const n = await locksBefore(build, 'tb_alfa', `restaurants/${probe.rid}`);
      const w = world(); const run = await build(w); freezeAfterLock(w.db, 'tb_alfa', n);
      const refused = await run(); await takeover(w, run);
      assert.deepStrictEqual([refused, w.db.get(`restaurants/${run.rid}/identity`), isObjT(w.db.get(`restaurants/${run.rid}/draft`)), await findings(w.db, 'tb_alfa')], [{ ok: false, error: 'lease_lost' }, null, true, []],
        `🔴 ${L} (2): past the margin the materialize is refused before its write; the draft stays a draft`);
      const v = world(); const stale0 = await build(v);
      v.db.hooks[`restaurants/${stale0.rid}`] = async () => { await takeover(v, stale0); };   // the accepted case: frozen AT the identity transaction
      assert.deepStrictEqual([await stale0(), isObjT(v.db.get(`restaurants/${stale0.rid}/identity`)), await findings(v.db, 'tb_alfa')], [{ ok: false, error: 'lease_lost' }, true, [{ code: 'identity_not_listed', rid: stale0.rid }]],
        `🔴 ${L} (2): the accepted case lands — and the check reports the identity its brand does not list`);
    }
    // (3) the mapping's rid update; the allocation is finished, deleted, its candidate taken by a brand, and the op id used again
    {
      const [cand, cand2] = ridCandidates('tb_alfa', 'Norte'); const MP = 'branch_op_ids/tb_alfa/op_map';
      const build = async (w) => { await stagedBranch(w); return () => draftAs(w.db, 'tb_alfa', 'Norte', 'op_map'); };
      const freed = async (w) => {   // the takeover finishes the creation; the draft is deleted; a brand takes the candidate as its id
        T += S.LEASE_MS + 1;
        assert.deepStrictEqual(await resume(w.db, 'tb_alfa'), { ok: true, rid: cand }, 'setup — the takeover finishes the creation');
        must(await S.deleteBranchDraft(w.db, { rid: cand, brandId: 'tb_alfa', now: ++T, clock: () => T }), 'setup — the draft is deleted');
        must(await brandAs(w.db, cand, 'Rival'), 'setup — a brand takes the candidate as its id');
      };
      const n = await locksBefore(build, 'tb_alfa', MP, 3);   // create, candidate, rid
      const w = world(); const run = await build(w); freezeAfterLock(w.db, 'tb_alfa', n);
      const refused = await run(); const rid0 = w.db.get(`${MP}/rid`); await freed(w);
      assert.deepStrictEqual([refused, rid0 == null, await draftAs(w.db, 'tb_alfa', 'Norte', 'op_map'), w.db.get(`${MP}/rid`), await findings(w.db, 'tb_alfa')], [{ ok: false, error: 'lease_lost' }, true, { ok: true, rid: cand2 }, cand2, []],
        `🔴 ${L} (3): past the margin the mapping update is refused; the op id used again gets its own rid`);
      const v = world(); const stale0 = await build(v); let again; let release; const gate = new Promise((res) => { release = res; });
      let n3 = 0; const arm = () => { v.db.hooks[MP] = async () => { n3 += 1; if (n3 < 3) { arm(); return; }   // the accepted case: frozen AT its third write of the mapping (the rid)
        await freed(v);
        await new Promise((atGate) => { v.db.hooks[`rid_reservations/${cand2}`] = async () => { atGate(); await gate; }; again = draftAs(v.db, 'tb_alfa', 'Norte', 'op_map'); });   // the op id used again, standing before its own reservation
      }; };
      arm();
      const stale = await stale0(); release();
      assert.deepStrictEqual([stale, await again, v.db.get(`${MP}/rid`), (await findings(v.db, 'tb_alfa')).map((f) => f.code).sort()], [{ ok: false, error: 'lease_lost' }, { ok: false, error: 'op_lost' }, cand, ['orphan_mapping', 'orphan_reservation']],
        `🔴 ${L} (3): the accepted case lands on the new allocation — and the check reports the orphan mapping and reservation`);
    }
  });

  await cell('AUDIT-SWEEP-SCALAR: the sweep\'s fence on a target that is not an object (tampered data) keeps the value beside the void instead of destroying it; the prune keeps it too (5f push limits, Codex #935)', async (L) => {
    const w = world(); const rid = await newBrand(w.db, 'tb_alfa', 'Alfa');
    const path = `restaurants/${rid}/identity`; const key = 'scal000000000000001';
    await w.db.ref(path).set('tampered');
    const at = ++T;
    await AUDIT.openIntent(w.db, { key: `${key}0`, actorUid: 'tbadmin', op: 'adminSetLocation', target: { rid }, summary: { expected_version: 1 }, store: 'rtdb', targetPath: path, at });
    await w.sweep(at + AUDIT.SWEEP_AFTER_MS);
    assert.deepStrictEqual(w.db.get(path), { audit_keys: { [`${key}0`]: 'void' }, prior_value: 'tampered' }, `🔴 ${L}: the value is kept beside the void: ${JSON.stringify(w.db.get(path))}`);
    assert.strictEqual(w.db.get(`admin_audit/${AUDIT.monthOf(at)}/${key}0`).outcome, 'refused:not_committed', `🔴 ${L}: the record is refused`);
    await w.sweep(at + AUDIT.SWEEP_AFTER_MS + AUDIT.PRUNE_AFTER_MS + 1);
    assert.deepStrictEqual(w.db.get(path), { prior_value: 'tampered' }, `🔴 ${L}: the prune removes only the void: ${JSON.stringify(w.db.get(path))}`);
    // an object whose bookkeeping is not a map: the WHOLE old node is kept (Codex #936)
    await w.db.ref(path).set({ version: 3, audit_keys: 'garbage' });
    const at2 = ++T + AUDIT.SWEEP_AFTER_MS + AUDIT.PRUNE_AFTER_MS + 10;
    await AUDIT.openIntent(w.db, { key: `${key}1`, actorUid: 'tbadmin', op: 'adminSetLocation', target: { rid }, summary: { expected_version: 3 }, store: 'rtdb', targetPath: path, at: at2 });
    await w.sweep(at2 + AUDIT.SWEEP_AFTER_MS);
    assert.deepStrictEqual(w.db.get(path), { audit_keys: { [`${key}1`]: 'void' }, prior_value: { version: 3, audit_keys: 'garbage' } }, `🔴 ${L}: the whole node is kept beside the void: ${JSON.stringify(w.db.get(path))}`);
  });

  finished = true;
  console.log(fails.length ? `\nadmin-writes: ${fails.length} FAILED\n  ${fails.join('\n  ')}` : `\nadmin-writes: OK (${n})`);
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
