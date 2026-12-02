'use strict';
// PORTAL SPEED P2a §2 (PLAN-portal-speed-p2a-r1, Codex P2-7 «a representative AUTHENTICATED request per TARGET») — THE 21 NEWLY
// ISOLATED PORTAL FUNCTIONS, THROUGH THE REAL EXPORTED HANDLERS, IN BOTH LOAD MODES, against the Firestore + RTDB emulators.
// Run: PATH="/opt/homebrew/opt/openjdk/bin:$PATH" npm run test:p2a-handlers
//
// For EVERY target it runs the SAME script in two fresh child processes, each on a wiped emulator:
//   full     — index.js with FUNCTION_TARGET unset (deploy discovery, tests: everything loads)
//   isolated — index.js with FUNCTION_TARGET=<that target> (production gen2: the early branch, its group only)
// Each child loads index.js FIRST — before any Admin import of its own — so a group whose early branch drops a require (lib/admin,
// a lazy reader) fails HERE, in the isolated child, instead of borrowing the test's app. The child seeds through the real writers
// (the publish-request suite's catalog path, ownerSeed, the marketing config writer, the real editCatalogCore for the edit token),
// then sends the target's requests behind a real HTTP server: no token, and an authenticated request that reaches the core's real
// answer (a 200 where the read / write is open; the core's own typed refusal where a switch is dark, e.g. writes_disabled).
// It asserts the answers per target, the group marker (exactly once, only in the isolated child), and the normalized transcripts
// IDENTICAL across the two modes. The lazy paths are exercised: catalogRequestPublish with a real edit token from the real signer
// (EDIT_TOKEN_SECRET shared by the children) and team's get fs() / readActiveBuilt / readDraft / photos / addProduct reads;
// marketing's mirror read (a real offer save); Envío's registry + zones-lock reads; reset's catalog path.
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

if (process.argv[2] !== '--child') {
  require('./_emulator-required')('firestore', 'database');
  let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
  let FINISHED = false;
  process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('p2a-handlers(emulator): FAILED — exited without completing'); process.exitCode = 1; } });
  assert.strictEqual(Object.keys(GROUP_OF).length, 21, 'the 21 targets');
  for (const t of Object.keys(GROUP_OF)) {
    const T = {};
    for (const mode of ['full', 'isolated']) {
      const env = { ...process.env, P2A_TARGET: t, P2A_MODE: mode, EDIT_TOKEN_SECRET: 'p2a-handlers-secret-'.padEnd(48, 'x') };
      if (mode === 'isolated') env.FUNCTION_TARGET = t; else delete env.FUNCTION_TARGET;
      const r = spawnSync(process.execPath, [__filename, '--child'], { env, encoding: 'utf8', timeout: 180000 });
      const out = r.stdout || '';
      if (r.status !== 0) { console.error(out.slice(-3000), (r.stderr || '').slice(-3000)); throw new Error(`🔴 p2a-handlers: ${t} (${mode}) failed (exit ${r.status})`); }
      const line = out.split('\n').find((l) => l.startsWith('TRANSCRIPT '));
      assert.ok(line, `${t} ${mode}: transcript printed`);
      T[mode] = JSON.parse(line.slice('TRANSCRIPT '.length));
      const markers = out.split('\n').filter((l) => /^(envio|marketing|team|reset)_entry /.test(l));
      assert.deepStrictEqual(markers, mode === 'isolated' ? [`${GROUP_OF[t]}_entry ${t}`] : [], `🔴 ${t} ${mode}: the group marker appears exactly once, only when the early branch ran`);
    }
    assert.deepStrictEqual(T.isolated, T.full, `🔴 ${t}: the isolated load answers differently from the full load`);
    ok(`${t} (${GROUP_OF[t]}): ${T.full.map((s) => ('value' in s ? `${s.step} ${s.value}` : `${s.step} ${s.status}${s.error ? ' ' + s.error : ''}`)).join(' · ')} — isolated == full`);
  }
  FINISHED = true;
  console.log(`\np2a-handlers(emulator): OK (${n})`);
  process.exit(0);
}

// ── the child: one target, one load mode, one wiped emulator ───────────────────────────────────────────────────────────
require('./_emulator-required')('firestore', 'database');   // BEFORE index.js — it pins the PRODUCTION databaseURL
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
const http = require('http');
const PROJECT = process.env.GCLOUD_PROJECT;
const TARGET = process.env.P2A_TARGET;
const RID = 'x_pizza';   // a platform-factura location (data: factura/eligibility) — catalogRequestPublish applies only there
const OWNER = 'uP2aOwner0001';
const MGR = 'uP2aManager01';   // manager of x_pizza WITH menu permission (the catalogRequestPublish caller)
const ADMIN = 'uP2aAdmin0001';   // platform_admins: the Envío gate
const ORIGIN = 'https://sherpa-portal.netlify.app';
const UNKNOWN_INVITE = 'zzzzzzzzzzzzzzzzzzzzzzzz';   // INVITE_ID_RE-shaped, never issued
const UNKNOWN_OFFER = 'o_aaaaaaaaaaaa';              // OFFER_ID_RE-shaped, never created
const UNKNOWN_BOOKING = 'b_aaaaaaaaaaaa';            // BOOKING_ID_RE-shaped, never booked

/* THE AUTH EMULATOR STAND-IN (as portal-handlers.emulator.test.js): the REAL Admin verifyIdToken accepts an unsigned emulator-format
   token and then asks the Auth emulator whether the user is disabled (accounts:lookup). This process answers that one lookup for the
   known users; anyone else USER_NOT_FOUND. Every other path 404s, so an unexpected Auth call fails loudly. */
const USERS = new Set([OWNER, MGR, ADMIN]);
const emailOf = (u) => (u === MGR ? 'm@p2a.hn' : `${u.toLowerCase()}@p2a.hn`);
function startAuthStandIn() {
  return new Promise((resolve) => {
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
}
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const idToken = (uid) => {
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, auth_time: now, user_id: uid, sub: uid, iat: now, exp: now + 3600,
    email: emailOf(uid), email_verified: true, firebase: { identities: {}, sign_in_provider: 'password' } })}.`;
};

async function call(fn, { method = 'GET', query = '', body, uid } = {}) {
  const srv = http.createServer((req, res) => {
    // what the Functions Framework provides: an express-shaped req (get/query/body) and res (status/json/set/send)
    const express = require('express');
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
}
const shape = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).sort() : typeof o);

(async () => {
  const authSrv = await startAuthStandIn();
  process.env.FIREBASE_AUTH_EMULATOR_HOST = `127.0.0.1:${authSrv.address().port}`;
  // index.js FIRST: the app every module below uses is the one index.js's load (full or the early branch) created
  const app = require(path.join(__dirname, '..', 'index.js'));
  assert.strictEqual(typeof app[TARGET], 'function', `${TARGET} is exported by this load`);
  const { getFirestore, Timestamp } = require('firebase-admin/firestore');
  const { getDatabase } = require('firebase-admin/database');
  const fs = getFirestore();
  const db = getDatabase();
  await db.ref('/').set(null);
  const w = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  assert.ok(w.ok, 'firestore emulator wiped');

  // ── seed through the real writers (the publish-request suite's catalog path) ──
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
  });
  const CFG = require('../marketing/config');
  const cfg = await CFG.writeMarketingConfig(db, { expected: 0, config: { offers_enabled: true, anuncio_enabled: true, collections_enabled: false, anuncio_price_cents: 45000,
    thresholds: { rating_min: 4.5, min_ratings: 10 } }, actor: 'cli:p2a', now: 1 });
  assert.strictEqual(cfg.ok, true, `premise: marketing config (${JSON.stringify(cfg)})`);
  const mirrored = (await db.ref(`catalog_snapshot/${RID}`).get()).val();
  const KEY = mirrored && mirrored.menu && Object.keys(mirrored.menu).sort()[0];
  assert.ok(KEY, 'premise: the published menu is mirrored (a real dish key for the offer)');

  const T = [];
  const step = async (name, opts, expect) => {
    const r = await call(app[TARGET], opts);
    assert.notStrictEqual(r.status, 500, `🔴 ${TARGET} ${name}: 500 (${r.text.slice(0, 200)})`);
    assert.ok(!/default.*app|no-app/i.test(r.text), `🔴 ${TARGET} ${name}: an Admin-app failure (${r.text.slice(0, 200)})`);
    if (expect !== undefined) assert.deepStrictEqual([r.status, r.json && r.json.error], expect, `🔴 ${TARGET} ${name}: ${r.text.slice(0, 300)}`);
    T.push({ step: name, status: r.status, error: (r.json && r.json.error) || null, shape: shape(r.json), acao: r.acao });
    return r;
  };
  const post = (body, uid) => ({ method: 'POST', body, uid });
  const q = `?rid=${RID}`;

  switch (TARGET) {
    // ── Envío: platform_admins gate (RTDB) → the registry + zones-lock reads / the validator ──
    case 'getDeliveryPricing':
      await step('no_token', {}, [401, 'missing_bearer_token']);
      await step('owner_not_admin', { uid: OWNER }, [403, 'not_authorized']);
      await step('admin', { uid: ADMIN }, [200, undefined]);
      break;
    case 'setDeliveryPricing':
      await step('no_token', post({}), [401, 'missing_bearer_token']);
      await step('owner_not_admin', post({}, OWNER), [403, 'not_authorized']);
      await step('admin_bad_body', post({}, ADMIN), [400, 'bad_request']);
      break;
    // ── Marketing: membership admit (marketing.read / .edit) → offers / anuncio reads and writes ──
    case 'getMarketing':
      await step('no_token', { query: q }, [401, 'missing_bearer_token']);
      await step('owner', { query: q, uid: OWNER }, [200, undefined]);
      break;
    case 'marketingOfferSave': {
      await step('no_token', post({ rid: RID }), [401, 'missing_bearer_token']);
      const NOW = Date.now();
      await step('owner_create', post({ rid: RID, expected_rev: 0, offer: { name: 'Prueba', type: 'bogo', params: { items: [KEY], free_per_order: 1 }, audience: 'all', branches: [RID],
        schedule: { start: NOW + 86400000, days: [5], window: { from: 1260, to: 0 } } } }, OWNER), [200, undefined]);
      break;
    }
    case 'marketingOfferSetState':
      await step('no_token', post({ rid: RID }), [401, 'missing_bearer_token']);
      await step('owner_unknown_offer', post({ rid: RID, offer_id: UNKNOWN_OFFER, to: 'paused_owner', expected_rev: 1 }, OWNER), [404, 'not_found']);
      break;
    case 'marketingOfferRepeat':
      await step('no_token', post({ rid: RID }), [401, 'missing_bearer_token']);
      await step('owner_unknown_source', post({ rid: RID, source_id: UNKNOWN_OFFER }, OWNER), [404, 'not_found']);
      break;
    case 'getAnuncioWeeks':
      await step('no_token', { query: q }, [401, 'missing_bearer_token']);
      await step('owner', { query: q, uid: OWNER }, [200, undefined]);
      break;
    case 'anuncioBook':
      await step('no_token', post({ rid: RID }), [401, 'missing_bearer_token']);
      await step('owner_no_week', post({ rid: RID }, OWNER), [400, 'bad_request']);
      break;
    case 'anuncioCancel':
      await step('no_token', post({ rid: RID, booking_id: UNKNOWN_BOOKING }), [401, 'missing_bearer_token']);
      await step('owner_unknown_booking', post({ rid: RID, booking_id: UNKNOWN_BOOKING }, OWNER), [404, 'not_found']);
      break;
    // ── Team: writes DARK (membership_writes_enabled unset) → the cores' own typed refusals; the reads answer for real ──
    case 'memberInvite':
      await step('no_token', post({ brandId: RID }), [401, 'missing_bearer_token']);
      await step('owner_writes_dark', post({ brandId: RID, email: 'nuevo@p2a.hn', name: 'Nuevo', branches: [RID] }, OWNER), [503, 'writes_disabled']);
      break;
    case 'memberCancelInvite': case 'memberReissueInvite':
      await step('no_token', post({ inviteId: UNKNOWN_INVITE }), [401, 'missing_bearer_token']);
      await step('owner_unknown_invite', post({ inviteId: UNKNOWN_INVITE }, OWNER), [404, 'not_found']);
      break;
    case 'memberRevoke': case 'memberSetMenuPermission': case 'memberUpdate':
      await step('no_token', post({ brandId: RID }), [401, 'missing_bearer_token']);
      await step('owner_writes_dark', post({ brandId: RID, uid: MGR }, OWNER), [503, 'writes_disabled']);
      break;
    case 'memberList': {
      await step('no_token', post({ brandId: RID }), [401, 'missing_bearer_token']);
      const r = await step('owner', post({ brandId: RID }, OWNER), [200, undefined]);
      T.push({ step: 'owner_list_has_manager', value: JSON.stringify(r.json).includes(MGR) });
      assert.ok(JSON.stringify(r.json).includes(MGR), 'the real roster read lists the seeded manager');
      break;
    }
    case 'memberAcceptInvite':
      await step('no_token', post({ inviteId: UNKNOWN_INVITE }), [401, 'missing_bearer_token']);
      await step('owner_unknown_invite', post({ inviteId: UNKNOWN_INVITE }, OWNER), [503, 'writes_disabled']);
      break;
    case 'memberPasswordSet':
      await step('no_token', post({}), [401, 'missing_bearer_token']);
      await step('owner', post({}, OWNER), [503, 'writes_disabled']);
      break;
    case 'memberInvitePreview':
      await step('public_unknown_invite', post({ inviteId: UNKNOWN_INVITE }), [404, 'not_found']);
      break;
    case 'catalogRequestPublish': {
      await step('no_token', post({ restaurantId: RID }), [401, 'missing_bearer_token']);
      await step('manager_writes_dark', post({ restaurantId: RID, token: 'x' }, MGR), [503, 'writes_disabled']);
      // the lazy path: a REAL edit token from the real signer (editCatalogCore, the manager's own save; EDIT_TOKEN_SECRET shared)
      const { editCatalogCore } = require('../catalog/edit-catalog-handler');
      const { authorizeCatalogEdit } = require('../catalog/catalog-edit-auth');
      const { addProductIo } = require('../catalog/add-product-io');
      const PR = require('../catalog/publish-request');
      const rq = { get: (h) => (h.toLowerCase() === 'authorization' ? 'Bearer t' : undefined) };
      const toPrecondition = (v) => { if (typeof v !== 'string') return v; const [s, ns] = v.split('.'); return new Timestamp(Number(s), Number(ns)); };
      const draft = (await sourceRefOf(fs, RID).get()).data();
      const src = JSON.parse(JSON.stringify(draft)); src.items[0].price += 1; src.items[0].display.price = src.items[0].price;
      const saved = await editCatalogCore({ db: fs, authorize: (rid) => authorizeCatalogEdit({ db, verifyIdToken: async () => ({ uid: MGR }) }, rq, rid),
        readActiveBuilt: (rid) => PR.readActiveBuiltFrom(fs, rid), toPrecondition, addProduct: addProductIo({ fs, rtdb: db }) },
      { restaurantId: RID, source: src, baseSourceUpdateTime: encodeUpdateTime((await sourceRefOf(fs, RID).get()).updateTime) }, rq);
      assert.strictEqual(saved.status, 200, `premise: the manager's real save (${JSON.stringify(saved.body).slice(0, 200)})`);
      await db.ref('platform_config/membership_writes_enabled').set(true);   // ON for this one write only (every other team write runs dark)
      await step('manager_real_token', post({ restaurantId: RID, token: saved.body.token }, MGR), [200, undefined]);
      const slot = await PR.requestRefOf(fs, RID).get();
      T.push({ step: 'request_written', value: slot.exists });
      assert.ok(slot.exists, 'the publish request was written through the isolated handler');
      break;
    }
    // ── Reset: the catalog-edit authorizer (RTDB) → the draft reset (Firestore) ──
    case 'resetDraftToLive': {
      await step('no_token', post({ restaurantId: RID }), [401, 'missing_bearer_token']);
      const rev = encodeUpdateTime((await sourceRefOf(fs, RID).get()).updateTime);
      await step('owner', post({ restaurantId: RID, expectedRevision: rev }, OWNER), [200, undefined]);
      break;
    }
    default: throw new Error(`no requests for ${TARGET}`);
  }
  console.log(`TRANSCRIPT ${JSON.stringify(T)}`);
  process.exit(0);
})().catch((e) => { console.error('p2a-handlers child FAILED:', e && e.stack || e); process.exit(1); });
