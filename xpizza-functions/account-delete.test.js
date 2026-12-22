'use strict';
// S-3 (PLAN-capp-C1-account-deletion-r3 §4): deleteAccount refuses mid-order — through the REAL deleteAccount / pruneInactiveAccounts
// exports (index.js, in-process) and the REAL deletion core, over the honest RTDB model (transactions, multi-path updates, queries).
//   S3-409            a member with an order in progress (< 24 h) → 409 order_in_progress, NOTHING written
//   S3-DELETED        no blocking order → 200 deleted: tombstoned, profile gone, the obligation cleared, the phone index freed
//   S3-REQUESTED      a blocking order and an existing request → 200 requested; marker kept, sessions revoked, not deleted
//   S3-STUCK          an old non-terminal order with a resolved payment does not block: deleted + ONE create-once alert (counts only)
//   S3-UNRESOLVED     an old order whose payment is unresolved (manual_review / pending_payment / extra_payment_review) blocks
//   S3-UNAVAILABLE    a discovery read failure → 503 unavailable, nothing written
//   S3-STATUS         GET: active → requested → deleted; a sweep claim alone → pending; Cache-Control no-store
//   S3-SWEEP          a requested account completes on the sweep once its order is delivered (whatever its activity)
//   S3-SWEEP-RELEASE  an inactive account with a blocking order: skipped, a stale sweep claim released; a request never released
//   S3-REPEAT         the obligation is create-once (a repeat keeps it byte-identical); a failed cleanup is drained by pruneResidual,
//                     and a phone already reassigned is kept
//   S3-RESIDUE        a late history / rewards / favorites commit after the deletion is removed / re-fenced by the residue pass
//   S3-CAPP-UID       cappMemberUid: capp + requested → null; capp + live → uid; capp + failed read → throws TOMB_UNKNOWN (5f 12-22, Codex #1045 P2:
//                     was null ⇒ a live member refused as a guest); forms → uid with ZERO reads
//   S3-INDEX          the rules index orders/.indexOn customer_uid backs every discovery query
//   S3-LOGS           no deleteAccount / sweep log line carries a uid
// Run: node account-delete.test.js
for (const k of ['FUNCTION_TARGET', 'FIREBASE_DATABASE_EMULATOR_HOST', 'FIRESTORE_EMULATOR_HOST', 'FIREBASE_EMULATOR_HUB', 'FIREBASE_AUTH_EMULATOR_HOST']) delete process.env[k];
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const WATCHDOG = setTimeout(() => { console.error('account-delete: FAILED — watchdog (30 s)'); process.exit(1); }, 30000);
const { makeHonestDb } = require('./_honest-rtdb-model');

let DB = null; const revoked = [];
const TOKENS = { tok_a: { uid: 'u_member_aaaa000001', customer: true } };
require('firebase-admin/auth').getAuth = () => ({ verifyIdToken: async (t) => { if (!TOKENS[t]) throw new Error('bad'); return TOKENS[t]; }, revokeRefreshTokens: async (uid) => { revoked.push(uid); } });
require('firebase-admin/database').getDatabase = () => DB;   // BEFORE index.js destructures it
const idx = require('./index.js');
const AD = require('./account-delete');
const MA = require('./member-auth');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const LOGS = [];
const quiet = async (fn) => { const o = { log: console.log, warn: console.warn, error: console.error }; for (const k of Object.keys(o)) console[k] = (...a) => { LOGS.push(a.map(String).join(' ')); }; try { return await fn(); } finally { Object.assign(console, o); } };
function call(method, tok = 'tok_a') {
  return quiet(() => new Promise((resolve) => {
    const headers = {};
    const res = Object.assign(new (require('events').EventEmitter)(), {
      statusCode: 200, setHeader: (k, v) => { headers[k.toLowerCase()] = v; }, getHeader: (k) => headers[k.toLowerCase()], removeHeader: () => {}, set(k, v) { headers[k.toLowerCase()] = v; return this; },
      status(c) { this.statusCode = c; return this; },
      json(b) { resolve({ status: this.statusCode, body: b, headers }); this.emit('finish'); return this; },
      send(b) { resolve({ status: this.statusCode, body: b, headers }); this.emit('finish'); return this; },
      end(b) { resolve({ status: this.statusCode, body: b, headers }); this.emit('finish'); return this; },
    });
    const h = { 'x-firebase-id-token': tok, origin: 'https://example.test' };
    const req = { method, headers: h, body: {}, ip: '203.0.113.7', get: (k) => h[k.toLowerCase()], header: (k) => h[k.toLowerCase()], url: '/', originalUrl: '/' };
    Promise.resolve().then(() => idx.deleteAccount(req, res)).catch((e) => resolve({ status: 'threw', body: String(e && e.stack) }));
  }));
}
const UID = TOKENS.tok_a.uid; const PH = 'ph_' + 'a'.repeat(61); const NOW = Date.now(); const H = 3600e3;
const profile = (extra = {}) => ({ phone_hash: PH, created_at: NOW - 400 * 24 * H, last_login: NOW - 2 * H, name: 'Ana', ...extra });
const world = (orders = {}, prof = profile(), extra = {}) => ({ user_profiles: { [UID]: prof }, phone_index: { [PH]: UID }, orders, user_orders: { [UID]: { o1: { ts: 1 } } }, ...extra });
const order = (o) => ({ customer_uid: UID, restaurant_id: 'x_pizza', payment_method: 'cash', ...o });
const read = async (p) => (await DB.ref(p).once('value')).val();
const writes = (db) => JSON.stringify(db.dump ? db.dump() : null);

(async () => {
  assert.strictEqual(typeof idx.deleteAccount, 'function', 'premise: the real deleteAccount export');
  await cell('S3-409: an order in progress (< 24 h) → 409 order_in_progress, nothing written', async (L) => {
    DB = makeHonestDb(world({ o_live: order({ status: 'preparing', created_at: NOW - H }) })); const before = JSON.stringify(await read(''));
    const r = await call('POST');
    assert.deepStrictEqual([r.status, r.body], [409, { ok: false, reason: 'order_in_progress' }], `🔴 ${L}: ${JSON.stringify(r).slice(0, 200)}`);
    assert.strictEqual(JSON.stringify(await read('')), before, `🔴 ${L}: nothing written`);
  });
  await cell('S3-DELETED: nothing blocks → 200 deleted; tombstoned, the obligation cleared, the phone index freed', async (L) => {
    DB = makeHonestDb(world({ o_done: order({ status: 'delivered', created_at: NOW - H }) }));
    const r = await call('POST');
    assert.deepStrictEqual([r.status, r.body], [200, { ok: true, state: 'deleted' }], `🔴 ${L}: ${JSON.stringify(r).slice(0, 200)}`);
    assert.ok((await read(`deleted_uids/${UID}`)) != null && (await read(`user_profiles/${UID}`)) === null, `🔴 ${L}: tombstoned + profile gone`);
    assert.deepStrictEqual([await read(`deletion_cleanup_owed/${UID}`), await read(`phone_index/${PH}`)], [null, null], `🔴 ${L}: obligation cleared, phone freed`);
  });
  await cell('S3-REQUESTED: a blocking order with the request already marked → 200 requested; marker kept, revoked, not deleted', async (L) => {
    DB = makeHonestDb(world({ o_live: order({ status: 'preparing', created_at: NOW - H }) }, profile({ deletion_requested: { at: NOW - 60e3 }, deleting_at: NOW - 60e3 }))); revoked.length = 0;
    const r = await call('POST');
    assert.deepStrictEqual([r.status, r.body], [200, { ok: true, state: 'requested' }], `🔴 ${L}: ${JSON.stringify(r).slice(0, 200)}`);
    assert.deepStrictEqual([revoked, await read(`deleted_uids/${UID}`), (await read(`user_profiles/${UID}`)).deletion_requested], [[UID], null, { at: NOW - 60e3 }], `🔴 ${L}`);
    assert.strictEqual((await read(`deletion_cleanup_owed/${UID}`)).phone_hash, PH, `🔴 ${L}: the obligation holds the phone hash read while the profile existed`);
  });
  await cell('S3-STUCK: an old order with a resolved payment does not block → deleted + one create-once alert, counts only', async (L) => {
    DB = makeHonestDb(world({ o_old: order({ status: 'preparing', created_at: NOW - 30 * H, payment_status: 'paid' }) }));
    const r = await call('POST');
    assert.deepStrictEqual(r.body, { ok: true, state: 'deleted' }, `🔴 ${L}: ${JSON.stringify(r.body)}`);
    const a = await read(`dispatcher_alerts/account_delete_stuck_order_${UID}`);
    assert.deepStrictEqual(a && [a.type, a.count], ['account_delete_stuck_order', 1], `🔴 ${L}: ${JSON.stringify(a)}`);
  });
  for (const [tag, o] of [['MANUAL-REVIEW', { payment_status: 'manual_review' }], ['PENDING-PAYMENT', { status: 'pending_payment' }], ['EXTRA-REVIEW', { extra_payment_review: { at: 1 } }], ['RESOLVING', { payment_status: 'resolving_refund' }]]) {
    await cell(`S3-UNRESOLVED-${tag}: an order older than 24 h with an unresolved payment blocks → 409`, async (L) => {
      DB = makeHonestDb(world({ o_old: order({ status: 'preparing', created_at: NOW - 25 * H, ...o }) }));
      assert.strictEqual((await call('POST')).status, 409, `🔴 ${L}`);
    });
  }
  await cell('S3-UNAVAILABLE: a discovery read failure → 503 unavailable, nothing written', async (L) => {
    DB = makeHonestDb(world(), { beforeRead: async (p) => { if (p === 'orders') throw new Error('unavailable'); } }); const before = JSON.stringify(await read(`user_profiles/${UID}`));
    const r = await call('POST');
    assert.deepStrictEqual([r.status, r.body], [503, { ok: false, reason: 'unavailable' }], `🔴 ${L}: ${JSON.stringify(r).slice(0, 200)}`);
    assert.strictEqual(JSON.stringify(await read(`user_profiles/${UID}`)), before, `🔴 ${L}: nothing written`);
  });
  await cell('S3-LOGIN-REFUSED: a requested account answers «claimed» at the ONE login gate (loginTouch), with no new code; a live one stays live', async (L) => {
    const SC = require('./signup-core');
    DB = makeHonestDb(world({ o_live: order({ status: 'preparing', created_at: NOW - H }) }, profile({ deletion_requested: { at: NOW - 60e3 }, deleting_at: NOW - 60e3 })));
    await call('POST');
    assert.strictEqual(await SC.loginTouch(DB, UID, NOW), 'claimed', `🔴 ${L}: requested ⇒ claimed`);
    DB = makeHonestDb(world()); assert.strictEqual(await SC.loginTouch(DB, UID, NOW), 'live', `${L}: premise, a live account`);
  });
  await cell('S3-STATUS: GET active → requested → deleted; a sweep claim alone → pending; no-store', async (L) => {
    const st = async () => { const r = await call('GET'); assert.strictEqual(r.headers['cache-control'], 'no-store', `🔴 ${L}: no-store`); return r.body.state; };
    DB = makeHonestDb(world()); const a = await st();
    DB = makeHonestDb(world({}, profile({ deleting_at: NOW }))); const p = await st();
    DB = makeHonestDb(world({}, profile({ deletion_requested: { at: NOW }, deleting_at: NOW }))); const q = await st();
    DB = makeHonestDb(world()); await call('POST'); const d = await st();
    assert.deepStrictEqual([a, p, q, d], ['active', 'pending', 'requested', 'deleted'], `🔴 ${L}`);
  });
  await cell('S3-SWEEP: a requested account (recently active) completes on the sweep once its order is delivered', async (L) => {
    DB = makeHonestDb(world({ o_live: order({ status: 'preparing', created_at: NOW - H }) }, profile({ deletion_requested: { at: NOW - 60e3 }, deleting_at: NOW - 60e3 })));
    await quiet(() => idx.pruneInactiveAccounts.run({}));
    assert.strictEqual(await read(`deleted_uids/${UID}`), null, `🔴 ${L}: still blocked`);
    await DB.ref('orders/o_live/status').set('delivered');
    await quiet(() => idx.pruneInactiveAccounts.run({}));
    assert.ok((await read(`deleted_uids/${UID}`)) != null, `🔴 ${L}: completed`);
    assert.deepStrictEqual([await read(`phone_index/${PH}`), await read(`deletion_cleanup_owed/${UID}`)], [null, null], `🔴 ${L}: cleanup done`);
  });
  await cell('S3-SWEEP-RELEASE: an inactive account with a blocking order is skipped and its stale claim released; a request never', async (L) => {
    const old = { last_login: NOW - 400 * 24 * H, deleting_at: NOW - 5 * 24 * H };
    DB = makeHonestDb(world({ o_live: order({ status: 'preparing', created_at: NOW - H }) }, profile(old)));
    await quiet(() => idx.pruneInactiveAccounts.run({}));
    const p = await read(`user_profiles/${UID}`);
    assert.ok(p && p.deleting_at === undefined && (await read(`deleted_uids/${UID}`)) === null, `🔴 ${L}: skipped + claim released (${JSON.stringify(p)})`);
    // a user request landing AFTER the sweep read the profiles (before the release): the release compares and keeps the claim
    let landed = false;
    DB = makeHonestDb(world({ o_live: order({ status: 'preparing', created_at: NOW - H }) }, profile(old)), { beforeTx: async (p, api) => { if (!landed && p === `user_profiles/${UID}`) { landed = true; await api.ref(`user_profiles/${UID}/deletion_requested`).set({ at: NOW }); } } });
    await quiet(() => idx.pruneInactiveAccounts.run({}));
    assert.ok(landed, `${L}: premise, the request landed before the release`);
    assert.strictEqual((await read(`user_profiles/${UID}`)).deleting_at, old.deleting_at, `🔴 ${L}: a user request is never released`);
  });
  await cell('S3-RACE: an order admitted between the pre-check and the re-check → 200 requested (not deleted); the sweep completes it later', async (L) => {
    let raced = false;
    DB = makeHonestDb(world(), { beforeTx: async (p, api) => { if (!raced && p === `user_profiles/${UID}`) { raced = true; await api.ref('orders/o_race').set(order({ status: 'new', created_at: NOW })); } } });
    const r = await call('POST');
    assert.ok(raced, `${L}: premise, the order landed after the pre-check`);
    assert.deepStrictEqual([r.status, r.body, await read(`deleted_uids/${UID}`)], [200, { ok: true, state: 'requested' }, null], `🔴 ${L}: ${JSON.stringify(r.body)}`);
    await DB.ref('orders/o_race/status').set('delivered'); await quiet(() => idx.pruneInactiveAccounts.run({}));
    assert.ok((await read(`deleted_uids/${UID}`)) != null, `🔴 ${L}: completed by the sweep`);
  });
  await cell('S3-REPEAT: the obligation is create-once; a failed cleanup is drained; a reassigned phone is kept', async (L) => {
    let failLinks = false; let failed = 0;
    DB = makeHonestDb(world({ o_live: order({ status: 'preparing', created_at: NOW - H }) }, profile({ deletion_requested: { at: NOW - 60e3 }, deleting_at: NOW - 60e3 })), { beforeRead: async (p) => { if (failLinks && p.startsWith('auth_links')) { failLinks = false; failed++; throw new Error('unavailable'); } } });
    await call('POST'); const first = await read(`deletion_cleanup_owed/${UID}`);
    await new Promise((r) => setTimeout(r, 5));   // a later instant: an overwrite would change `at`
    await call('POST'); assert.deepStrictEqual(await read(`deletion_cleanup_owed/${UID}`), first, `🔴 ${L}: byte-identical on repeat`);
    await DB.ref('orders/o_live/status').set('delivered');
    await DB.ref(`phone_index/${PH}`).set('u_new_owner_0000001');   // the phone was reassigned meanwhile
    failLinks = true;   // the core's cleanup (its first auth_links read) fails ONCE: the request still completes, the obligation stays open
    const r = await quiet(() => idx.pruneInactiveAccounts.run({}).then(() => 'ok', (e) => String(e)));
    assert.deepStrictEqual([r, failed], ['ok', 1], `${L}: premise, the cleanup failed once and the sweep did not throw`);
    assert.ok((await read(`deleted_uids/${UID}`)) != null, `🔴 ${L}: committed`);
    assert.deepStrictEqual([await read(`deletion_cleanup_owed/${UID}`), await read(`phone_index/${PH}`)], [null, 'u_new_owner_0000001'], `🔴 ${L}: drained by pruneResidual, the reassigned phone kept`);
  });
  await cell('S3-RESIDUE: a late history / rewards / favorites commit after the deletion is removed / re-fenced', async (L) => {
    DB = makeHonestDb(world()); await call('POST'); const at = (await read(`user_private/${UID}`)).deleted_at;
    await DB.ref(`user_orders/${UID}/o9`).set({ ts: 9 }); await DB.ref(`user_rewards/${UID}/balance`).set(5); await DB.ref(`user_favorites/${UID}`).set({ d1: true });
    await quiet(() => require('./signup-endpoints').pruneResidual(DB, NOW));
    assert.deepStrictEqual([await read(`user_orders/${UID}`), await read(`user_rewards/${UID}`), await read(`user_favorites/${UID}`)], [null, null, { _deleted: at }], `🔴 ${L}`);
  });
  await cell('S3-CAPP-UID: app mode + requested → null; app + live → uid; app + failed read → TOMB_UNKNOWN (never a guest); direct (forms) and a bare header object → uid with zero reads', async (L) => {
    const capp = 'app';   // the RESOLVED entry mode (entry-mode.js): the member check no longer trusts a client header
    const reads = []; const mk = (prof, fail) => makeHonestDb(world({}, prof), { beforeRead: async (p) => { reads.push(p); if (fail) throw new Error('unavailable'); } });
    assert.strictEqual(await MA.cappMemberUid(mk(profile({ deletion_requested: { at: 1 }, deleting_at: 1 })), capp, UID), null, `🔴 ${L}: requested`);
    assert.strictEqual(await MA.cappMemberUid(mk(profile()), capp, UID), UID, `🔴 ${L}: live`);
    { let e = null; try { await MA.cappMemberUid(mk(profile(), true), capp, UID); } catch (x) { e = x; } assert.ok(MA.isTombUnknown(e), `🔴 ${L}: a failed read throws TOMB_UNKNOWN (the caller's retryable answer), never null / a guest`); }   // 5f 12-22 (Codex #1045 P2, advisor B)
    reads.length = 0;
    for (const hdr of [null, undefined, 'direct', {}, { deployment: 'orders-app' }]) assert.strictEqual(await MA.cappMemberUid(mk(profile({ deleting_at: 1 })), hdr, UID), UID, `🔴 ${L}: forms unchanged`);
    assert.deepStrictEqual(reads, [], `🔴 ${L}: zero reads off capp`);
  });
  await cell('S3-INDEX: every discovery query is backed by orders/.indexOn customer_uid', async (L) => {
    const rules = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'xpizza-reference', 'database.rules.json'), 'utf8')).rules;
    assert.ok(rules.orders['.indexOn'].includes('customer_uid'), `🔴 ${L}: the rules index`);
    DB = makeHonestDb(world()); await AD.blockingOrdersOf(DB, UID, NOW);
    assert.ok((DB.queries || []).some((q) => q.path === 'orders' && q.child === 'customer_uid'), `${L}: premise, the query is logged (${JSON.stringify(DB.queries)})`);
  });
  await cell('S3-LOGS: no deleteAccount / sweep log line carries a uid', async (L) => {
    const lines = LOGS.filter((l) => /deleteAccount|pruneInactiveAccounts|account_delete/.test(l));
    assert.ok(lines.length >= 3, `${L}: premise (${lines.length})`);
    assert.deepStrictEqual(lines.filter((l) => l.includes(UID) || l.includes(PH)), [], `🔴 ${L}`);
  });
  await cell('S3-EQUIV-CHARGEUID: chargeUidOf answers byte-identically to main for every non-requested uid, forms and capp (rule 27)', async (L) => {
    // main's checkout-guest-gate.js, loaded from git (its own siblings resolve absolutely), against the same deps and worlds
    const os = require('os'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's3-prior-cgg-'));
    const src = require('child_process').execFileSync('git', ['show', '984c74199:xpizza-functions/checkout-guest-gate.js'], { cwd: __dirname, encoding: 'utf8' })
      .replace(/require\('\.\/([^']+)'\)/g, (_, m) => `require(${JSON.stringify(path.join(__dirname, m))})`);
    fs.writeFileSync(path.join(dir, 'cgg.js'), src); const PRIOR = require(path.join(dir, 'cgg.js')); const NOW_ = require('./checkout-guest-gate');
    try {
      const attributionUid = (dec, tomb) => (tomb ? null : dec.uid);
      const PMF = require('./platform-manifest'); const FORM_RID = PMF.PLATFORM.sites.deployments.find((d) => d.app === 'orders' && d.context !== PMF.PLATFORM_CONTEXT).context;   // a restaurant with a legacy form, from the manifest
      const req = (dep) => ({ get: (k) => ({ 'x-firebase-id-token': 'tok_a', 'x-client-deployment': dep }[k.toLowerCase()]), headers: { 'x-client-deployment': dep } });
      const worlds = { live: world(), deleted: world({}, profile(), { deleted_uids: { [UID]: 1 } }), sweepClaim: world({}, profile({ deleting_at: 1 })) };
      for (const [wn, w] of Object.entries(worlds)) for (const dep of [undefined, 'x_pizza-form', 'orders-app']) {
        if (dep === 'orders-app' && wn !== 'live' && wn !== 'deleted') continue;   // capp + requested / claimed is the INTENDED change (S3-CAPP-UID)
        const deps = () => ({ getAuth: require('firebase-admin/auth').getAuth, getDatabase: () => makeHonestDb(w), attributionUid });
        // NOW takes the handler's RESOLVED mode (entry-mode.js): for a restaurant that has a legacy form, these header sets resolve as the old header rule did
        const mode = require('./entry-mode').resolveEntryMode({ rid: FORM_RID, body: {}, clientHdr: require('./client-floor').readClientHeaders(req(dep)) }).mode;
        const [a, b] = [await PRIOR.chargeUidOf(req(dep), deps()), await NOW_.chargeUidOf(req(dep), { ...deps(), mode })];
        assert.deepStrictEqual(b, a, `🔴 ${L}: ${wn} / ${dep}: ${JSON.stringify([a, b])}`);
      }
      const reqd = world({}, profile({ deletion_requested: { at: 1 }, deleting_at: 1 }));
      assert.strictEqual(await NOW_.chargeUidOf(req('orders-app'), { getAuth: require('firebase-admin/auth').getAuth, getDatabase: () => makeHonestDb(reqd), attributionUid, mode: 'app' }), null, `🔴 ${L}: capp + requested ⇒ a guest`);
      // entry-mode r1 (advisor 11-28): the member check follows the RESOLVED mode — an app-resolved request with NO app header (a form-less restaurant) gets the same answer
      assert.strictEqual(await NOW_.chargeUidOf(req(undefined), { getAuth: require('firebase-admin/auth').getAuth, getDatabase: () => makeHonestDb(reqd), attributionUid, mode: 'app' }), null, `🔴 ${L}: headerless + resolved app + requested ⇒ a guest`);
      assert.strictEqual(await NOW_.chargeUidOf(req('orders-app'), { getAuth: require('firebase-admin/auth').getAuth, getDatabase: () => makeHonestDb(reqd), attributionUid, mode: 'direct' }), UID, `${L}: the header alone decides nothing (the handler never passes direct for an app header; pinned so the header cannot regain authority)`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  await cell('S3-REWARDS-HELD: getMyProfile rewards_held true / false / null (leaf balance reads; a failure never fails the profile)', async (L) => {
    const RC = Object.keys(require('./rewards-core').REWARDS_CONFIG);
    const bal = (v) => ({ user_rewards: { [UID]: Object.fromEntries(RC.map((rid, i) => [rid, { balance: i === 0 ? v : 0 }])) } });
    DB = makeHonestDb(world({}, profile(), bal(7))); assert.strictEqual(await AD.rewardsHeld(DB, UID), true, `🔴 ${L}: true`);
    DB = makeHonestDb(world({}, profile(), bal(0))); assert.strictEqual(await AD.rewardsHeld(DB, UID), false, `🔴 ${L}: false`);
    DB = makeHonestDb(world()); assert.strictEqual(await AD.rewardsHeld(DB, UID), false, `🔴 ${L}: absent ⇒ false`);
    DB = makeHonestDb(world(), { beforeRead: async (p) => { if (p.startsWith('user_rewards/')) throw new Error('unavailable'); } });
    assert.strictEqual(await AD.rewardsHeld(DB, UID), null, `🔴 ${L}: a failure ⇒ null`);
  });
  await cell('S3-FACTORY: makeDeleteAccountHandler is what index.js mounts (one handler for the server and the capp harness)', async (L) => {
    const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
    assert.ok(/exports\.deleteAccount = onRequest\(\n[^\n]*\n  require\('\.\/account-delete'\)\.makeDeleteAccountHandler\(\{ getAuth, getDatabase \}\),/.test(src), `🔴 ${L}`);
    DB = makeHonestDb(world()); const h = AD.makeDeleteAccountHandler({ getAuth: require('firebase-admin/auth').getAuth, getDatabase: () => DB, now: () => NOW });
    const r = await new Promise((resolve) => h({ method: 'PUT', get: () => undefined }, { status(c) { this.c = c; return this; }, json(b) { resolve([this.c, b]); } }));
    assert.deepStrictEqual(r, [405, { ok: false }], `🔴 ${L}: ${JSON.stringify(r)}`);
  });
  await cell('S3-FIXTURE-HASH: capp-del-responses.json (C-1) carries the sha256 of its own scenarios and every named scenario', async (L) => {
    const F = path.join(__dirname, 'test', 'fixtures', 'capp-del-responses.json');
    const j = JSON.parse(fs.readFileSync(F, 'utf8'));
    assert.strictEqual(require('crypto').createHash('sha256').update(JSON.stringify(j.scenarios, null, 1)).digest('hex'), j.sha256, `🔴 ${L}: sha256`);
    assert.deepStrictEqual(Object.keys(j.scenarios).sort(), ['get_active', 'get_deleted', 'get_pending', 'get_requested', 'post_401', 'post_403', 'post_405', 'post_409', 'post_500', 'post_503', 'post_deleted', 'post_requested', 'profile_held_false', 'profile_held_null', 'profile_held_true'], `🔴 ${L}: the 15 scenario names`);
  });
  assert.strictEqual(AD.RETAIN_MS, require('./signup-endpoints').REDACT_RETAIN_MS, 'RETAIN_MS = REDACT_RETAIN_MS');
  clearTimeout(WATCHDOG);
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`account-delete: OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
