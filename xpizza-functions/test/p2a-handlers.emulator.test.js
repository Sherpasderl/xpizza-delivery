'use strict';
// PORTAL SPEED P2a §2 (PLAN-portal-speed-p2a-r1, Codex P2-7 «a representative AUTHENTICATED request per TARGET»; Codex #571 P2-1/P2-3)
// — THE 21 NEWLY ISOLATED PORTAL FUNCTIONS, THROUGH THE REAL EXPORTED HANDLERS, IN BOTH LOAD MODES, against the Firestore + RTDB emulators.
// Run: PATH="/opt/homebrew/opt/openjdk/bin:$PATH" npm run test:p2a-handlers
//
// For EVERY target and BOTH load modes (full = FUNCTION_TARGET unset; isolated = FUNCTION_TARGET=<target>) it runs TWO processes:
//   seed   — `--seed`: wipes the emulators and seeds through the REAL writers (the publish-request suite's catalog path, ownerSeed, the
//            marketing config writer, platform_admins; for catalogRequestPublish the manager's real save → a REAL edit token)
//   serve  — `node -r tools/app-require-graph.js -e <SERVE>`: loads index.js FIRST (a dropped require can't borrow a test app), sends the
//            target's requests behind a real HTTP server, prints the COMPLETE response bodies and the application require graph AFTER
//            the requests (the driver is `-e` code, so its own harness packages — http, express for the framework shape — are not
//            application edges; tools/app-require-graph.js)
// and, for catalogRequestPublish, a `--check` process that reads the written request. The writers never share the handler's process.
// Asserted: each target's answers (pinned); the group marker exactly once, only in the isolated serve; COMPLETE bodies identical full vs
// isolated, a run-to-run value replaced ONLY at its declared path after its own validation (see below); in the isolated serve, the loaded graph stays inside the group's
// reviewed closure (test/p2a-closures.js) with no forbidden module or package — so a request-time require('googleapis') fails here.
const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');

const GROUPS = {
  envio: ['getDeliveryPricing', 'setDeliveryPricing'],
  marketing: ['getMarketing', 'marketingOfferSave', 'marketingOfferSetState', 'marketingOfferRepeat', 'getAnuncioWeeks', 'anuncioBook', 'anuncioCancel'],
  team: ['memberInvite', 'memberCancelInvite', 'memberReissueInvite', 'memberRevoke', 'memberSetMenuPermission', 'memberUpdate', 'memberList',
    'memberAcceptInvite', 'memberPasswordSet', 'memberInvitePreview', 'catalogRequestPublish'],
  reset: ['resetDraftToLive'],
};
const GROUP_OF = Object.fromEntries(Object.entries(GROUPS).flatMap(([g, ns]) => ns.map((n) => [n, g])));
const FN = path.join(__dirname, '..');
const RID = 'x_pizza';   // a platform-factura location (data: factura/eligibility) — catalogRequestPublish applies only there
const OWNER = 'uP2aOwner0001';
const MGR = 'uP2aManager01';   // manager of x_pizza WITH menu permission (the catalogRequestPublish caller)
const ADMIN = 'uP2aAdmin0001';   // platform_admins: the Envío gate
const emailOf = (u) => (u === MGR ? 'm@p2a.hn' : `${u.toLowerCase()}@p2a.hn`);
const SECRET = 'p2a-handlers-secret-'.padEnd(48, 'x');

/* Values that differ run to run BY CONSTRUCTION are validated and replaced in the SERVE, at exact response PATHS per step (step(...,
   PATHS)) — never by key name anywhere: each value is checked on its own (a clock inside THAT request's [before, after] window; a NEW
   offer's id only on the create response; the seed's version id equal to the one the seed published; a Firestore commit time inside
   the window), a value already equal to its placeholder fails, and a declared path that is absent fails. Everything else in every
   body is compared byte-for-byte. */
if (!['--seed', '--check'].includes(process.argv[2])) {
  require('./_emulator-required')('firestore', 'database');
  const { EXPECTED, CONDITIONAL, FORBIDDEN_LOCAL, PURE_OK, FORBIDDEN_NPM } = require('./p2a-closures');
  let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
  let FINISHED = false;
  process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('p2a-handlers(emulator): FAILED — exited without completing'); process.exitCode = 1; } });
  assert.strictEqual(Object.keys(GROUP_OF).length, 21, 'the 21 targets');
  const run = (args, env, what) => {
    const r = spawnSync(process.execPath, args, { cwd: FN, env, encoding: 'utf8', timeout: 180000 });
    if (r.status !== 0) { console.error((r.stdout || '').slice(-3000), (r.stderr || '').slice(-3000)); throw new Error(`🔴 p2a-handlers: ${what} failed (exit ${r.status})`); }
    return r.stdout || '';
  };
  const lineOf = (out, tag) => { const l = out.split('\n').find((x) => x.startsWith(tag + ' ')); assert.ok(l, `${tag} printed`); return JSON.parse(l.slice(tag.length + 1)); };
  for (const t of Object.keys(GROUP_OF)) {
    const T = {}; const NOW = String(Date.now());   // ONE clock for both modes' request inputs (an offer's schedule start)
    for (const mode of ['full', 'isolated']) {
      const base = { ...process.env, P2A_TARGET: t, P2A_NOW: NOW, EDIT_TOKEN_SECRET: SECRET };
      delete base.FUNCTION_TARGET;
      const seed = lineOf(run([__filename, '--seed'], base, `${t} seed (${mode})`), 'SEED');
      const env = { ...base, P2A_SEED: JSON.stringify(seed), P2A_FN: FN };
      if (mode === 'isolated') env.FUNCTION_TARGET = t;
      const out = run(['-r', './tools/app-require-graph.js', '-e', `(${serve.toString()})()`], env, `${t} serve (${mode})`);
      const tr = lineOf(out, 'TRANSCRIPT');
      const g = lineOf(out, 'GRAPH');
      const markers = out.split('\n').filter((l) => /^(envio|marketing|team|reset)_entry /.test(l));
      assert.deepStrictEqual(markers, mode === 'isolated' ? [`${GROUP_OF[t]}_entry ${t}`] : [], `🔴 ${t} ${mode}: the group marker appears exactly once, only when the early branch ran`);
      if (mode === 'isolated') {
        const group = GROUP_OF[t];
        const HARNESS = ['index.js', 'test/_emulator-required.js'];   // the serve driver's own two local requires: the entry, and the production-refusal guard (it loads only lib/emulator-endpoint, CONDITIONAL)
        const outside = g.local.filter((x) => !HARNESS.includes(x) && !EXPECTED[group].includes(x) && !CONDITIONAL.includes(x));
        assert.deepStrictEqual(outside, [], `🔴 ${t}: modules loaded by the requests OUTSIDE the ${group} group's reviewed closure`);
        assert.deepStrictEqual(g.local.filter((x) => FORBIDDEN_LOCAL.test(x) && !PURE_OK.includes(x)), [], `🔴 ${t}: a forbidden module was loaded by the requests`);
        for (const p of FORBIDDEN_NPM) assert.ok(!g.npm.includes(p), `🔴 ${t}: ${p} loaded by the requests`);
      }
      if (t === 'catalogRequestPublish') tr.push({ step: 'request_written', value: lineOf(run([__filename, '--check'], base, `${t} check (${mode})`), 'CHECK').written });
      T[mode] = tr;
    }
    assert.ok(T.full.find((s) => s.step === 'request_written') === undefined || T.full.find((s) => s.step === 'request_written').value === true, `🔴 ${t}: the publish request was written`);
    assert.deepStrictEqual(T.isolated, T.full, `🔴 ${t}: the isolated load answers differently from the full load (complete bodies)`);
    ok(`${t} (${GROUP_OF[t]}): ${T.full.map((s) => ('value' in s ? `${s.step} ${s.value}` : `${s.step} ${s.status}${s.body && s.body.error ? ' ' + s.body.error : ''}`)).join(' · ')} — complete bodies isolated == full; graph inside the reviewed closure`);
  }
  FINISHED = true;
  console.log(`\np2a-handlers(emulator): OK (${n})`);
  process.exit(0);
}

// ── --seed: the REAL writers, in their own process ─────────────────────────────────────────────────────────────────────────
if (process.argv[2] === '--seed') {
  require('./_emulator-required')('firestore', 'database');
  process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
  require('../lib/admin');   // the ONE Admin app (this process only writes fixtures)
  (async () => {
    const PROJECT = process.env.GCLOUD_PROJECT;
    const TARGET = process.env.P2A_TARGET;
    const { getFirestore, Timestamp } = require('firebase-admin/firestore');
    const { getDatabase } = require('firebase-admin/database');
    const fs = getFirestore(); const db = getDatabase();
    await db.ref('/').set(null);
    const w = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
    assert.ok(w.ok, 'firestore emulator wiped');
    const { sourceRefOf, canonicalize, encodeUpdateTime } = require('../catalog/source-store');
    const { buildSourceFromCode } = require('../tools/seed-source-store');
    const { publishVersion } = require('../catalog/catalog-publish');
    const { makeRtdbMirror } = require('../catalog/mirror-rtdb');
    const { getActivePointer } = require('../catalog/catalog-firestore');
    const { backfillIdentities } = require('../catalog/identity-backfill');
    const { catalogSnapshot } = require('../catalog/generate-form-bundle');
    const { candidateFromSource } = require('../contract/third-brand');
    await fs.collection('restaurants').doc(RID).set({ name: RID, pricing_key_mode: 'name', active: true, schema_version: 2 });
    await sourceRefOf(fs, RID).set(canonicalize(buildSourceFromCode(RID)));
    const seedSnap = await sourceRefOf(fs, RID).get();
    await publishVersion(fs, RID, { ...candidateFromSource(RID, seedSnap.data()), source_sha: 'seed' },
      { expected: { activeVersionId: null, draftRevision: encodeUpdateTime(seedSnap.updateTime) }, mirror: makeRtdbMirror(db) });
    await backfillIdentities(fs, RID, catalogSnapshot(RID), { captured: await getActivePointer(fs, RID) });
    const { ownerSeed } = require('./_membership-seed');
    await db.ref().update({
      ...ownerSeed(RID, OWNER),
      [`brand_members/${RID}/managers/${RID}/${MGR}`]: { granted_at: 1 },
      [`brand_members/${RID}/manager_perms/${MGR}`]: { can_edit_menu: true },
      [`brand_members/${RID}/profiles/${MGR}`]: { name: 'Dania Reyes', email: emailOf(MGR) },
      [`platform_admins/${ADMIN}`]: true,
      'platform_config/pending_sweep_exit': { at: 1, by: 'test' },   // the owner's go-live marker the config writer requires for offers
      // every real branch has its identity (hours): getAnuncioWeeks' eligibility reads the pause term through loadSchedule (5eb35c5bf4)
      [`restaurants/${RID}/identity`]: { ...require('./_anuncio-world').identityOf(RID), brand_id: RID },   // the brand ownerSeed(RID) seeds
    });
    const CFG = require('../marketing/config');
    const cfg = await CFG.writeMarketingConfig(db, { expected: 0, config: { offers_enabled: true, anuncio_enabled: true, collections_enabled: false, anuncio_price_cents: 45000,
      thresholds: { rating_min: 4.5, min_ratings: 10 } }, actor: 'cli:p2a', now: 1 });
    assert.strictEqual(cfg.ok, true, `premise: marketing config (${JSON.stringify(cfg)})`);
    const mirrored = (await db.ref(`catalog_snapshot/${RID}`).get()).val();
    const key = mirrored && mirrored.menu && Object.keys(mirrored.menu).sort()[0];
    assert.ok(key, 'premise: the published menu is mirrored (a real dish key for the offer)');
    const seed = { key, rev: encodeUpdateTime((await sourceRefOf(fs, RID).get()).updateTime), activeVersionId: await require('../catalog/catalog-firestore').getActiveVersionId(fs, RID) };
    if (TARGET === 'catalogRequestPublish') {
      // the lazy path's input: a REAL edit token from the real signer (the manager's own save through editCatalogCore; EDIT_TOKEN_SECRET shared)
      const { editCatalogCore } = require('../catalog/edit-catalog-handler');
      const { authorizeCatalogEdit } = require('../catalog/catalog-edit-auth');
      const { addProductIo } = require('../catalog/add-product-io');
      const PR = require('../catalog/publish-request');
      const rq = { get: (h) => (h.toLowerCase() === 'authorization' ? 'Bearer t' : undefined) };
      const toPrecondition = (v) => { if (typeof v !== 'string') return v; const [s, ns] = v.split('.'); return new Timestamp(Number(s), Number(ns)); };
      const src = JSON.parse(JSON.stringify((await sourceRefOf(fs, RID).get()).data())); src.items[0].price += 1; src.items[0].display.price = src.items[0].price;
      const saved = await editCatalogCore({ db: fs, authorize: (rid) => authorizeCatalogEdit({ db, verifyIdToken: async () => ({ uid: MGR }) }, rq, rid),
        readActiveBuilt: (rid) => PR.readActiveBuiltFrom(fs, rid), toPrecondition, addProduct: addProductIo({ fs, rtdb: db }) },
      { restaurantId: RID, source: src, baseSourceUpdateTime: seed.rev }, rq);
      assert.strictEqual(saved.status, 200, `premise: the manager's real save (${JSON.stringify(saved.body).slice(0, 200)})`);
      seed.token = saved.body.token;
    }
    console.log(`SEED ${JSON.stringify(seed)}`);
    process.exit(0);
  })().catch((e) => { console.error('p2a-handlers seed FAILED:', e && e.stack || e); process.exit(1); });
}

// ── --check: reads what the serve wrote (its own process, never the handler's) ─────────────────────────────────────────────
if (process.argv[2] === '--check') {
  require('./_emulator-required')('firestore', 'database');
  process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
  require('../lib/admin');
  (async () => {
    const { getFirestore } = require('firebase-admin/firestore');
    const slot = await require('../catalog/publish-request').requestRefOf(getFirestore(), RID).get();
    console.log(`CHECK ${JSON.stringify({ written: slot.exists })}`);
    process.exit(0);
  })().catch((e) => { console.error('p2a-handlers check FAILED:', e && e.stack || e); process.exit(1); });
}

// ── SERVE: run as `node -r ./tools/app-require-graph.js -e (serve)()` — self-contained (no closure over this file) ───────────
function serve() {
  const assert = require('assert');
  const http = require('http');
  const path = require('path');
  const FN = process.env.P2A_FN;
  require(path.join(FN, 'test', '_emulator-required'))('firestore', 'database');   // BEFORE index.js — it pins the PRODUCTION databaseURL
  process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
  const PROJECT = process.env.GCLOUD_PROJECT;
  const TARGET = process.env.P2A_TARGET;
  const SEED = JSON.parse(process.env.P2A_SEED);
  const RID = 'x_pizza'; const OWNER = 'uP2aOwner0001'; const MGR = 'uP2aManager01'; const ADMIN = 'uP2aAdmin0001';
  const emailOf = (u) => (u === MGR ? 'm@p2a.hn' : `${u.toLowerCase()}@p2a.hn`);
  const ORIGIN = 'https://sherpa-portal.netlify.app';
  const UNKNOWN_INVITE = 'zzzzzzzzzzzzzzzzzzzzzzzz';   // INVITE_ID_RE-shaped, never issued
  const UNKNOWN_OFFER = 'o_aaaaaaaaaaaa';              // OFFER_ID_RE-shaped, never created
  const UNKNOWN_BOOKING = 'b_aaaaaaaaaaaa';            // BOOKING_ID_RE-shaped, never booked
  /* THE AUTH EMULATOR STAND-IN (as portal-handlers.emulator.test.js): the REAL Admin verifyIdToken accepts an unsigned emulator-format
     token and then asks the Auth emulator whether the user is disabled (accounts:lookup); this answers that one lookup for the known
     users, USER_NOT_FOUND for anyone else, and 404s every other path so an unexpected Auth call fails loudly. */
  const USERS = new Set([OWNER, MGR, ADMIN]);
  const authStandIn = () => new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let raw = ''; req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        if (req.method === 'POST' && /\/accounts:lookup$/.test(req.url)) {
          const ids = (JSON.parse(raw || '{}').localId) || [];
          const users = ids.filter((u) => USERS.has(u)).map((u) => ({ localId: u, email: emailOf(u), emailVerified: true, disabled: false, providerUserInfo: [] }));
          res.writeHead(users.length ? 200 : 400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify(users.length ? { kind: 'identitytoolkit#GetAccountInfoResponse', users } : { error: { code: 400, message: 'USER_NOT_FOUND' } }));
        }
        res.writeHead(404); res.end();
      });
    }).listen(0, '127.0.0.1', () => resolve(srv));
  });
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const idToken = (uid) => {
    const now = Math.floor(Date.now() / 1000);
    return `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, auth_time: now, user_id: uid, sub: uid, iat: now, exp: now + 3600,
      email: emailOf(uid), email_verified: true, firebase: { identities: {}, sign_in_provider: 'password' } })}.`;
  };
  const call = async (fn, { method = 'GET', query = '', body, uid } = {}) => {
    const srv = http.createServer((req, res) => {
      // what the Functions Framework provides: an express-shaped req (get/query/body) and res (status/json/set/send)
      const express = require(path.join(FN, 'node_modules', 'express'));
      const a = express(); a.use(express.json()); a.all('*', (rq, rs) => fn(rq, rs)); a(req, res);
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const h = { Origin: ORIGIN };
      if (uid) h.Authorization = `Bearer ${idToken(uid)}`;
      if (body !== undefined) h['Content-Type'] = 'application/json';
      const r = await fetch(`http://127.0.0.1:${srv.address().port}/${query}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await r.text();
      let json = null; try { json = JSON.parse(text); } catch (_) { /* empty */ }
      return { status: r.status, json, text, acao: r.headers.get('access-control-allow-origin') };
    } finally { await new Promise((r) => srv.close(r)); }
  };

  (async () => {
    const authSrv = await authStandIn();
    process.env.FIREBASE_AUTH_EMULATOR_HOST = `127.0.0.1:${authSrv.address().port}`;
    // index.js FIRST: the app every module uses is the one this load (full or the early branch) created
    const app = require(path.join(FN, 'index.js'));
    assert.strictEqual(typeof app[TARGET], 'function', `${TARGET} is exported by this load`);
    const T = [];
    // the run-to-run values, each validated on its OWN at its exact path, then replaced by its placeholder (see the header)
    const KINDS = {
      clock: (v, w) => Number.isSafeInteger(v) && v >= w.t0 && v <= w.t1,                                  // the server's clock during THIS request
      new_offer_id: (v) => typeof v === 'string' && /^o_[a-z2-7]{12}$/.test(v),                            // crypto-random per create (OFFER_ID_RE)
      seed_version: (v) => typeof v === 'string' && /^v-\d+-[0-9a-f]{12}$/.test(v) && v === SEED.activeVersionId,   // the version the seed published
      commit_time: (v, w) => { const m = /^(\d+)\.(\d{9})$/.exec(typeof v === 'string' ? v : ''); if (!m) return false;
        const ms = Number(m[1]) * 1000 + Math.floor(Number(m[2]) / 1e6); return ms >= w.t0 && ms <= w.t1; },   // Firestore's commit time of THIS request's write
    };
    const pin = (body, paths, w, name) => {
      for (const [p, kind] of paths) {
        let o = body; for (const k of p.slice(0, -1)) { assert.ok(o && typeof o === 'object' && k in o, `🔴 ${TARGET} ${name}: ${p.join('.')} absent`); o = o[k]; }
        const last = p[p.length - 1];
        assert.ok(o && typeof o === 'object' && last in o, `🔴 ${TARGET} ${name}: ${p.join('.')} absent`);
        assert.notStrictEqual(o[last], `<${kind}>`, `🔴 ${TARGET} ${name}: ${p.join('.')} is already the placeholder`);
        assert.ok(KINDS[kind](o[last], w), `🔴 ${TARGET} ${name}: ${p.join('.')} = ${JSON.stringify(o[last])} is not a valid ${kind} (window ${w.t0}..${w.t1})`);
        o[last] = `<${kind}>`;
      }
    };
    const step = async (name, opts, expect, paths = []) => {
      const t0 = Date.now();
      const r = await call(app[TARGET], opts);
      const t1 = Date.now();
      if (paths.length) pin(r.json, paths, { t0, t1 }, name);
      assert.notStrictEqual(r.status, 500, `🔴 ${TARGET} ${name}: 500 (${r.text.slice(0, 200)})`);
      assert.ok(!/default.*app|no-app/i.test(r.text), `🔴 ${TARGET} ${name}: an Admin-app failure (${r.text.slice(0, 200)})`);
      if (expect !== undefined) assert.deepStrictEqual([r.status, r.json && r.json.error], expect, `🔴 ${TARGET} ${name}: ${r.text.slice(0, 300)}`);
      T.push({ step: name, status: r.status, body: r.json === null ? r.text : r.json, acao: r.acao });   // the COMPLETE body
      return r;
    };
    const post = (body, uid) => ({ method: 'POST', body, uid });
    const q = `?rid=${RID}`;
    const NO_TOKEN = [401, 'missing_bearer_token'];
    switch (TARGET) {
      // ── Envío: platform_admins gate (RTDB) → the registry + zones-lock reads / the validator ──
      case 'getDeliveryPricing':
        await step('no_token', {}, NO_TOKEN);
        await step('owner_not_admin', { uid: OWNER }, [403, 'not_authorized']);
        await step('admin', { uid: ADMIN }, [200, undefined]);
        break;
      case 'setDeliveryPricing':
        await step('no_token', post({}), NO_TOKEN);
        await step('owner_not_admin', post({}, OWNER), [403, 'not_authorized']);
        await step('admin_bad_body', post({}, ADMIN), [400, 'bad_request']);
        break;
      // ── Marketing: membership admit (marketing.read / .edit) → offers / anuncio reads and writes ──
      case 'getMarketing':
        await step('no_token', { query: q }, NO_TOKEN);
        await step('owner', { query: q, uid: OWNER }, [200, undefined]);
        break;
      case 'marketingOfferSave': {
        await step('no_token', post({ rid: RID }), NO_TOKEN);
        const NOW = Number(process.env.P2A_NOW);   // the parent's one clock: identical input in both modes
        await step('owner_create', post({ rid: RID, expected_rev: 0, offer: { name: 'Prueba', type: 'bogo', params: { items: [SEED.key], free_per_order: 1 }, audience: 'all', branches: [RID],
          schedule: { start: NOW + 86400000, days: [5], window: { from: 1260, to: 0 } } } }, OWNER), [200, undefined],
          [[['offer', 'id'], 'new_offer_id'], [['offer', 'created_at'], 'clock'], [['offer', 'updated_at'], 'clock']]);
        break;
      }
      case 'marketingOfferSetState':
        await step('no_token', post({ rid: RID }), NO_TOKEN);
        await step('owner_unknown_offer', post({ rid: RID, offer_id: UNKNOWN_OFFER, to: 'paused_owner', expected_rev: 1 }, OWNER), [404, 'not_found']);
        break;
      case 'marketingOfferRepeat':
        await step('no_token', post({ rid: RID }), NO_TOKEN);
        await step('owner_unknown_source', post({ rid: RID, source_id: UNKNOWN_OFFER }, OWNER), [404, 'not_found']);
        break;
      case 'getAnuncioWeeks':
        await step('no_token', { query: q }, NO_TOKEN);
        await step('owner', { query: q, uid: OWNER }, [200, undefined]);
        break;
      case 'anuncioBook':
        await step('no_token', post({ rid: RID }), NO_TOKEN);
        await step('owner_no_week', post({ rid: RID }, OWNER), [400, 'bad_request']);
        break;
      case 'anuncioCancel':
        await step('no_token', post({ rid: RID, booking_id: UNKNOWN_BOOKING }), NO_TOKEN);
        await step('owner_unknown_booking', post({ rid: RID, booking_id: UNKNOWN_BOOKING }, OWNER), [404, 'not_found']);
        break;
      // ── Team: writes DARK (membership_writes_enabled unset) → the cores' own typed refusals; the reads answer for real ──
      case 'memberInvite':
        await step('no_token', post({ brandId: RID }), NO_TOKEN);
        await step('owner_writes_dark', post({ brandId: RID, email: 'nuevo@p2a.hn', name: 'Nuevo', branches: [RID] }, OWNER), [503, 'writes_disabled']);
        break;
      case 'memberCancelInvite': case 'memberReissueInvite':
        await step('no_token', post({ inviteId: UNKNOWN_INVITE }), NO_TOKEN);
        await step('owner_unknown_invite', post({ inviteId: UNKNOWN_INVITE }, OWNER), [404, 'not_found']);
        break;
      case 'memberRevoke': case 'memberSetMenuPermission': case 'memberUpdate':
        await step('no_token', post({ brandId: RID }), NO_TOKEN);
        await step('owner_writes_dark', post({ brandId: RID, uid: MGR }, OWNER), [503, 'writes_disabled']);
        break;
      case 'memberList': {
        await step('no_token', post({ brandId: RID }), NO_TOKEN);
        const r = await step('owner', post({ brandId: RID }, OWNER), [200, undefined]);
        assert.ok(JSON.stringify(r.json).includes(MGR), 'the real roster read lists the seeded manager');
        break;
      }
      case 'memberAcceptInvite':
        await step('no_token', post({ inviteId: UNKNOWN_INVITE }), NO_TOKEN);
        await step('owner_unknown_invite', post({ inviteId: UNKNOWN_INVITE }, OWNER), [503, 'writes_disabled']);
        break;
      case 'memberPasswordSet':
        await step('no_token', post({}), NO_TOKEN);
        await step('owner', post({}, OWNER), [503, 'writes_disabled']);
        break;
      case 'memberInvitePreview':
        await step('public_unknown_invite', post({ inviteId: UNKNOWN_INVITE }), [404, 'not_found']);
        break;
      case 'catalogRequestPublish': {
        await step('no_token', post({ restaurantId: RID }), NO_TOKEN);
        await step('manager_writes_dark', post({ restaurantId: RID, token: 'x' }, MGR), [503, 'writes_disabled']);
        await require('firebase-admin/database').getDatabase().ref('platform_config/membership_writes_enabled').set(true);   // ON for this one write only
        await step('manager_real_token', post({ restaurantId: RID, token: SEED.token }, MGR), [200, undefined]);
        break;
      }
      // ── Reset: the catalog-edit authorizer (RTDB) → the draft reset (Firestore) ──
      case 'resetDraftToLive':
        await step('no_token', post({ restaurantId: RID }), NO_TOKEN);
        await step('owner', post({ restaurantId: RID, expectedRevision: SEED.rev }, OWNER), [200, undefined],
          [[['sourceUpdateTime'], 'commit_time'], [['activeVersionId'], 'seed_version']]);
        break;
      default: throw new Error(`no requests for ${TARGET}`);
    }
    console.log(`TRANSCRIPT ${JSON.stringify(T)}`);
    console.log(`GRAPH ${JSON.stringify(globalThis.appRequireGraph())}`);   // AFTER every request: the lazy requires are in it
    process.exit(0);
  })().catch((e) => { console.error('p2a-handlers serve FAILED:', e && e.stack || e); process.exit(1); });
}
