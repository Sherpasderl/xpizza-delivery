'use strict';
// G6 S4 / B13 (PLAN-5f-G6-B13-admin-cores r0 §1 D-2 D-3 D-4 D-8 + §6, r1 §1 §2 §7, r3 §1) — the Sherpa-admin CREATION of a new
// restaurant brand and its owner invite, over the faithful in-memory RTDB + Firestore fakes. Every world is built by the REAL
// writers through the REAL wrapper (admin/endpoint.js): adminCreateBrand, adminResendOwnerInvite, adminMarkOwnerInviteSent, then
// the ordinary invite preview + acceptance (access/invites.js), and the REAL audit sweep inside the fake's transaction seams.
//   AC-CREATE    the brand born OFF with its draft, the empty catalog, the owner invite at revision 1, one committed audit record
//   AC-INPUT     input mistakes are answered by code before anything is written; the membership switch off refuses
//   AC-ID        the id comes from the name; a held id gives the next candidate; a taken NAME is refused, nothing written
//   AC-REPLAY    the same op_id + request after the reply was lost ⇒ the SAME brand, draft, catalog and invite; another request ⇒ op_conflict
//   AC-RESUME    a crash at each step boundary (after the receipt, after the brand, after the catalog, after the invite) ⇒ the retry finishes
//   AC-RACE      the name / the id taken between the checks and the brand's transaction ⇒ refused, nothing of the create left, audited
//                refused; the receipt STAYS and the op id is spent (the same request keeps its refusal, a new op creates)
//   AC-FORWARD   the create committed, its result write failed, the brand grew ⇒ the retry finishes forward with the same brand
//   AC-ONE-PROOF a refused attempt paused before its last write while a sibling creates the brand ⇒ the receipt stays, ONE committed record
//   AC-VOID      an attempt the sweep voided before its first write can never commit; the retry is a new attempt
//   AC-FLOW      create → sent mark → the emailed link's preview → verified acceptance ⇒ the roster has the owner
//   AC-RESEND    a resend at the revision read: new link, old one dead, the email in that reply only; stale / accepted refused
//   AC-READ      adminGetBrand shows the invite's state for «Reenviar invitación»: masked email, revision, sent / failed / accepted
//   AC-ADMIT     a merchant or an unknown caller never reaches a core
//   AC-PII       no name, email, phone or invite id in any audit row, proof, record, receipt or log line
// Run: node admin/admin-create.test.js
const assert = require('assert');
const { fakeRtdb } = require('../test/_fake-rtdb-sdk');
const { makeDb: makeFs } = require('../catalog/firestore-fake');
const AUDIT = require('./audit');
const { adminEndpoint } = require('./endpoint');
const OW = require('./owner-writes');
const READS = require('./brand-reads');
const I = require('../access/invites');
const S = require('../branches/branch-store');
const BC = require('../catalog/brand-catalog');
const { sourceRefOf } = require('../catalog/source-store');
const { draftTokenOf } = require('../test/_draft-token');

let n = 0; const fails = [];
let finished = false;
process.on('exit', (code) => { if (!finished && code === 0) { console.log(`admin-create: the run ended before its last cell (${n} passed)`); process.exitCode = 1; } });
async function cell(label, fn) { try { await fn(); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label.split(':')[0]}: ${e.message}`); } }

const NOW = 1_800_000_000_000;
const DAY = { open: true, start: '11:00', end: '22:00' };
const H7 = { sun: DAY, mon: { open: false }, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY };
const BOUNDS = { min_lat: 13, max_lat: 17, min_lng: -90, max_lng: -83 };
const TOKENS = { t_admin: { uid: 'tbadmin', name: 'Daniel R.' }, t_merchant: { uid: 'ownerAA' } };
const verifyIdToken = async (t) => { if (!TOKENS[t]) throw new Error('bad'); return TOKENS[t]; };
const req = (tok, body, method = 'POST') => ({ method, get: (h) => (String(h).toLowerCase() === 'authorization' && tok ? `Bearer ${tok}` : null), body });
const clone = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));
const MAIL = 'duena@taqueria.hn'; const PHONE = '+50499990000'; const OWNER = 'Dueña Uno';
const BODY = (over = {}) => ({ op_id: 'create-op-0001', name: 'Taquería Sol', first_branch: { location_name: 'Centro', phone: PHONE, hours: H7, prep_default_min: 20 }, owner: { name: OWNER, email: MAIL }, ...over });

// the sweep's ordered queries on the in-memory handle (as admin/admin-writes.test.js)
function withQueries(db) {
  const ref = db.ref;
  db.ref = (p) => {
    const r = ref(p); const byChild = r.orderByChild.bind(r);
    r.orderByKey = () => {   // the admin detail's bounded mappings read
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
const EP = Object.fromEntries(Object.values({ ...OW.ENDPOINTS, adminGetBrand: READS.ENDPOINTS.adminGetBrand }).map((e) => [e.name, adminEndpoint(e)]));
let T = NOW;
async function world(init = {}) {
  const db = withQueries(fakeRtdb({ platform_admins: { tbadmin: true }, platform_config: { service_bounds: BOUNDS, membership_writes_enabled: true }, ...init }, { strict: true }));
  await require('../test/_seed-id-claims').seedIdClaims(db);   // the owner's REAL id-claim seed
  const fs = makeFs(); const run = fs.runTransaction.bind(fs);
  fs.failNext = 0; fs.runTransaction = async (fn) => { if (fs.failNext > 0) { fs.failNext -= 1; throw new Error('firestore down (test)'); } return run(fn); };
  let k = 0; let tok = 0; const w = { db, fs, badToken: 0 };
  const key = () => `key${String(++k).padStart(17, '0')}`;
  const randomToken = () => (w.badToken > 0 ? (w.badToken -= 1, 'short') : `invite${String(++tok).padStart(4, '0')}AAAAAAAAAAAAAAAAAA`);
  w.call = (name, body, at = ++T, t = 't_admin') => EP[name]({ db, fs, verifyIdToken, now: () => at, newAuditKey: key, randomToken }, req(t, body));
  w.sweep = (at) => AUDIT.sweepAudit({ db, fs, now: () => at });
  w.lastKey = () => `key${String(k).padStart(17, '0')}`;
  return w;
}
const month = AUDIT.monthOf(NOW);
const records = (db) => Object.values(db.get(`admin_audit/${month}`) || {});
const recordOf = (db, key) => db.get(`admin_audit/${month}/${key}`);
const outcomes = (db) => records(db).map((r) => r.outcome).sort();
const quiet = async (fn) => { const lines = []; const [e, w0, l] = [console.error, console.warn, console.log]; console.error = (...a) => lines.push(a.map(String).join(' ')); console.warn = console.error; try { return [await fn(), lines]; } finally { console.error = e; console.warn = w0; console.log = l; } };
const catalogOf = async (fs, brandId) => { const [p, s] = [await BC.parentRefOf(fs, brandId).get(), await sourceRefOf(fs, brandId).get()]; return { parent: p.exists ? p.data() : null, source: s.exists ? s.data() : null }; };
const acc = (uid, email) => ({ uid, token: { email, email_verified: true } });
// everything durable a create leaves, for «the same» / «nothing» comparisons (audit bookkeeping and the receipt aside)
const footprint = (db) => clone({ brands: db.get('brands'), restaurants: db.get('restaurants'), id_claims: db.get('id_claims'), branch_op_ids: db.get('branch_op_ids'), rid_reservations: db.get('rid_reservations'), brand_members: db.get('brand_members'), member_invites: db.get('member_invites'), brand_ops: db.get('brand_ops') });

(async () => {
  await cell('AC-CREATE: the brand born OFF with its draft, the empty catalog, the owner invite — one committed audit record', async () => {
    const w = await world();
    const r = await w.call('adminCreateBrand', BODY());
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const { brand_id: b, rid } = r.body;
    assert.deepStrictEqual([b, rid], ['taqueria_sol', 'taqueria_sol_centro'], '🔴 AC-CREATE: ids allocated from the names');
    assert.deepStrictEqual(r.body, { ok: true, brand_id: b, rid, draft_token: await draftTokenOf(w.db, rid), invite: { invite_id: 'invite0001AAAAAAAAAAAAAAAAAA', invite_rev: 1 }, outcome: 'committed' }, '🔴 AC-CREATE: the reply');
    const brand = w.db.get(`brands/${b}`);
    assert.deepStrictEqual([brand.name, brand.activation.state, brand.locations, brand.founding_rid], ['Taquería Sol', 'off', { [rid]: 'staged' }, rid], '🔴 AC-CREATE: the brand is born OFF listing its first branch');
    assert.strictEqual(w.db.get(`restaurants/${rid}/draft/location_name`), 'Centro');
    assert.deepStrictEqual(await catalogOf(w.fs, b), { parent: { catalog: { kind: 'brand', brand_id: b }, pricing_key_mode: BC.bootstrapSource(b).key_mode }, source: BC.bootstrapSource(b) }, '🔴 AC-CREATE: the empty bootstrap catalog under the brand id');
    assert.deepStrictEqual(w.db.get(`brand_members/${b}`), { owner_invite: { current: 'invite0001AAAAAAAAAAAAAAAAAA', email_key: I.emailKey(MAIL), seq: 1 } }, '🔴 AC-CREATE: the owner invite is THE current one, revision 1');
    assert.deepStrictEqual([w.db.get('member_invites/invite0001AAAAAAAAAAAAAAAAAA/kind'), w.db.get('member_invites/invite0001AAAAAAAAAAAAAAAAAA/brandId')], ['owner', b]);
    const rec = recordOf(w.db, w.lastKey());
    assert.deepStrictEqual([rec.op, rec.outcome, rec.target, rec.summary, rec.actor_uid, rec.prior_rev === undefined, rec.new_rev], ['adminCreateBrand', 'committed', { brand_id: b }, { fields: ['first_branch', 'name', 'owner'] }, 'tbadmin', true, 1], '🔴 AC-CREATE: one committed record — ids and field names only');
    assert.strictEqual(w.db.get('admin_audit_outbox'), null, 'the intent is closed');
    assert.deepStrictEqual(w.db.get('admin_ops/create-op-0001/result'), { rid });
    assert.deepStrictEqual([w.db.get(`public/brands/${b}`), w.db.get('dispatcher_alerts')], [null, null], '🔴 AC-CREATE: a draft-only brand publishes nothing and raises no stale-projection alert');
  });

  await cell('AC-INPUT: input mistakes by code, the switch, a malformed body — nothing written', async () => {
    const w = await world(); const before = footprint(w.db);
    const bad = async (over, status, error, errors) => { const r = await w.call('adminCreateBrand', BODY(over)); assert.deepStrictEqual([r.status, r.body.error, r.body.errors], [status, error, errors], `🔴 AC-INPUT: ${JSON.stringify(over).slice(0, 80)} → ${JSON.stringify(r.body)}`); };
    await bad({ first_branch: { ...BODY().first_branch, phone: '123' } }, 400, 'bad_phone', ['bad_phone']);
    await bad({ first_branch: { ...BODY().first_branch, hours: { mon: DAY } } }, 400, 'bad_hours', ['bad_hours']);
    await bad({ owner: { name: OWNER, email: 'no-es-correo' } }, 400, 'bad_email', ['bad_email']);
    await bad({ name: ' Sol ', first_branch: { ...BODY().first_branch, prep_default_min: -1 }, owner: { name: ' ', email: MAIL } }, 400, 'bad_name', ['bad_name', 'bad_prep', 'bad_name']);
    for (const body of [{ ...BODY(), extra: 1 }, { ...BODY(), op_id: 'short' }, { ...BODY(), owner: { name: OWNER } }, { ...BODY(), first_branch: { ...BODY().first_branch, brand_id: 'x_pizza' } }]) {
      const r = await w.call('adminCreateBrand', body); assert.deepStrictEqual([r.status, r.body.error], [400, 'bad_request'], '🔴 AC-INPUT: a malformed body');
    }
    await w.db.ref('platform_config/membership_writes_enabled').set(false);
    const off = await w.call('adminCreateBrand', BODY());
    assert.deepStrictEqual([off.status, off.body.error], [409, 'writes_disabled'], '🔴 AC-INPUT: the membership switch off refuses the create (its invite is a roster write)');
    assert.deepStrictEqual(footprint(w.db), before, '🔴 AC-INPUT: nothing written');
    assert.strictEqual(w.db.get('admin_ops'), null, 'no receipt');
    assert.deepStrictEqual(outcomes(w.db), ['refused:bad_email', 'refused:bad_hours', 'refused:bad_name', 'refused:bad_phone', 'refused:writes_disabled'], 'each attempted refusal is one record; a malformed body is not an attempt');
  });

  await cell('AC-ID: a held id gives the next candidate; a taken NAME is refused with nothing written', async () => {
    const w = await world();
    const a = await w.call('adminCreateBrand', BODY());
    assert.strictEqual(a.status, 200);
    // another NAME with the same slug: the id is held ⇒ the next candidate
    const b = await w.call('adminCreateBrand', BODY({ op_id: 'create-op-0002', name: 'Taqueria Sol!', owner: { name: OWNER, email: 'otra@taqueria.hn' } }));
    // «Taqueria Sol!» and «Taquería Sol» compare equal as names (case, accents, symbols) ⇒ name_taken — the id never gets that far
    assert.deepStrictEqual([b.status, b.body.error], [409, 'name_taken'], `🔴 AC-ID: the same name in another spelling is taken (${JSON.stringify(b.body)})`);
    const before = footprint(w.db);
    const c = await w.call('adminCreateBrand', BODY({ op_id: 'create-op-0003', name: 'Taquería Sol' }));
    assert.deepStrictEqual([c.status, c.body.error], [409, 'name_taken'], '🔴 AC-ID: a taken name');
    assert.deepStrictEqual(footprint(w.db), before, '🔴 AC-ID: a refused name writes nothing');
    assert.deepStrictEqual([w.db.get('admin_ops/create-op-0002'), w.db.get('admin_ops/create-op-0003')], [null, null], 'no receipt for a refused name');
    // a DIFFERENT name whose slug is held (by a branch rid here: the two id spaces are one) ⇒ _2
    const d = await w.call('adminCreateBrand', BODY({ op_id: 'create-op-0004', name: 'Taqueria Sol Centro', owner: { name: OWNER, email: 'tres@taqueria.hn' } }));
    assert.deepStrictEqual([d.status, d.body.brand_id], [200, 'taqueria_sol_centro_2'], `🔴 AC-ID: the slug is a branch's rid ⇒ the next candidate (${JSON.stringify(d.body)})`);
    assert.strictEqual(w.db.get('brands/taqueria_sol_centro'), null);
  });

  await cell('AC-REPLAY: a lost reply ⇒ the same brand, draft, catalog and invite; another request with that op_id ⇒ op_conflict', async () => {
    const w = await world();
    const a = await w.call('adminCreateBrand', BODY());
    const before = footprint(w.db); const cat = await catalogOf(w.fs, a.body.brand_id);
    const b = await w.call('adminCreateBrand', BODY());
    assert.deepStrictEqual([b.status, b.body], [200, a.body], '🔴 AC-REPLAY: the same answer');
    assert.deepStrictEqual([footprint(w.db), await catalogOf(w.fs, a.body.brand_id)], [before, cat], '🔴 AC-REPLAY: nothing re-run, nothing new');
    assert.strictEqual(recordOf(w.db, w.lastKey()).outcome, 'refused:replayed', 'the replay is its own record');
    const c = await w.call('adminCreateBrand', BODY({ owner: { name: OWNER, email: 'otro@taqueria.hn' } }));
    assert.deepStrictEqual([c.status, c.body.error], [409, 'op_conflict'], '🔴 AC-REPLAY: the op id is bound to its request');
    const d = await w.call('adminCreateBrand', BODY({ name: 'Otra Marca' }));
    assert.deepStrictEqual([d.status, d.body.error], [409, 'op_conflict'], '🔴 AC-REPLAY: … whatever changed');
    assert.deepStrictEqual(footprint(w.db), before);
    // after the brand moved on (the draft materialized, the owner in), the replay still answers — from the result, re-running nothing
    await S.materializeBranch(w.db, { rid: a.body.rid, token: a.body.draft_token, location: { hub: { lat: 15.51, lng: -88.03 }, address_line: 'Blvd 1' }, now: ++T, clock: () => T });
    await I.acceptInvite({ db: w.db, now: () => T }, acc('ownerN1', MAIL), a.body.invite.invite_id);
    const e = await w.call('adminCreateBrand', BODY());
    assert.deepStrictEqual([e.status, e.body.brand_id, e.body.rid, e.body.draft_token, e.body.invite], [200, a.body.brand_id, a.body.rid, null, null], `🔴 AC-REPLAY: a late replay answers from the result (${JSON.stringify(e.body)})`);
  });

  await cell('AC-RESUME: a crash after each step ⇒ the retry finishes the SAME brand, catalog and invite', async () => {
    const steps = {
      'after the receipt': (w) => { w.db.hooks['brand_ops/taqueria_sol'] = async () => { throw new Error('down'); }; },
      'after the brand': (w) => { w.fs.failNext = 1; },
      'after the catalog': (w) => { w.badToken = 1; },
      'after the invite': (w) => { w.db.hooks['brand_members/taqueria_sol'] = async () => { w.db.hooks['admin_ops/create-op-0001'] = async () => { throw new Error('down'); }; }; },   // the result write fails
    };
    for (const [label, arm] of Object.entries(steps)) {
      const w = await world(); arm(w);
      const [a] = await quiet(() => w.call('adminCreateBrand', BODY()));
      assert.strictEqual(a.status, 503, `🔴 AC-RESUME (${label}): the interrupted attempt is an outage (${JSON.stringify(a.body)})`);
      assert.strictEqual(w.db.get('admin_ops/create-op-0001/kind'), 'create_brand', `(${label}) the receipt stands`);
      // the dead attempt's row is settled by the sweep from its proof: committed
      await w.sweep(T + AUDIT.SWEEP_AFTER_MS + 1);
      assert.strictEqual(recordOf(w.db, w.lastKey()).outcome, 'committed', `🔴 AC-RESUME (${label}): the attempt that wrote the receipt is committed`);
      const b = await w.call('adminCreateBrand', BODY(), T + AUDIT.SWEEP_AFTER_MS + 2);
      assert.strictEqual(b.status, 200, `🔴 AC-RESUME (${label}): the retry finishes (${JSON.stringify(b.body)})`);
      assert.deepStrictEqual([b.body.brand_id, b.body.rid, b.body.invite && b.body.invite.invite_rev], ['taqueria_sol', 'taqueria_sol_centro', 1], `(${label}) the same brand and branch, the invite at revision 1`);
      assert.deepStrictEqual([Object.keys(w.db.get('brands')), Object.keys(w.db.get('member_invites')).length, (await catalogOf(w.fs, 'taqueria_sol')).source.state], [['taqueria_sol'], 1, 'bootstrap'], `🔴 AC-RESUME (${label}): one brand, one invite, one catalog`);
      assert.strictEqual(recordOf(w.db, w.lastKey()).outcome, 'refused:replayed', `(${label}) the resuming attempt is recorded as a replay`);
      // Codex #903 P2: the invite the retry answers is a LIVE one — the owner accepts it (a roster write that committed and then
      // reported an error registered the invite: it must not have been cancelled)
      assert.strictEqual(w.db.get(`member_invites/${b.body.invite.invite_id}/state`), 'open', `🔴 AC-RESUME (${label}): the invite the reply names is open`);
      assert.deepStrictEqual(await I.acceptInvite({ db: w.db, now: () => T + AUDIT.SWEEP_AFTER_MS + 3 }, acc('ownerR1', MAIL), b.body.invite.invite_id), { ok: true, outcome: 'granted' }, `🔴 AC-RESUME (${label}): the owner accepts the invite of the resumed create`);
      assert.deepStrictEqual(Object.keys(w.db.get('brand_members/taqueria_sol/owners')), ['ownerR1'], `(${label}) the roster has the owner`);
    }
  });

  await cell('AC-RESUME (roster): a roster write that COMMITS and then reports a failure registered the invite — it is not cancelled, and the owner accepts it', async () => {
    // Codex #903 P2: before the fix the registered invite was cancelled, and every replay answered that dead link
    const w = await world(); w.db.failAfter['brand_members/taqueria_sol'] = true;
    const [a] = await quiet(() => w.call('adminCreateBrand', BODY()));
    assert.deepStrictEqual([a.status, a.body.invite], [200, { invite_id: 'invite0001AAAAAAAAAAAAAAAAAA', invite_rev: 1 }], `🔴 AC-RESUME (roster): the roster is read, the invite is the current one (${JSON.stringify(a.body)})`);
    assert.deepStrictEqual([w.db.get('brand_members/taqueria_sol/owner_invite/current'), w.db.get('member_invites/invite0001AAAAAAAAAAAAAAAAAA/state'), Object.keys(w.db.get('member_invites')).length], ['invite0001AAAAAAAAAAAAAAAAAA', 'open', 1], '🔴 AC-RESUME (roster): the registered invite stays open — never cancelled');
    const b = await w.call('adminCreateBrand', BODY());
    assert.deepStrictEqual([b.status, b.body.invite], [200, a.body.invite], 'a replay answers the same live invite');
    assert.deepStrictEqual(await I.acceptInvite({ db: w.db, now: () => T }, acc('ownerR2', MAIL), a.body.invite.invite_id), { ok: true, outcome: 'granted' }, '🔴 AC-RESUME (roster): the owner accepts it');
    assert.deepStrictEqual(Object.keys(w.db.get('brand_members/taqueria_sol/owners')), ['ownerR2']);
    // the roster write did NOT land (a real refusal): the invite is cancelled, nothing points at it, the retry registers a new one
    const w2 = await world(); w2.db.hooks['brand_members/taqueria_sol'] = async () => { await w2.db.ref('brand_members/taqueria_sol/owner_invite').set({ current: 'invite9999AAAAAAAAAAAAAAAAAA', seq: 4, email_key: 'x' }); };
    const [c] = await quiet(() => w2.call('adminCreateBrand', BODY()));
    assert.strictEqual(w2.db.get('member_invites/invite0001AAAAAAAAAAAAAAAAAA/state'), 'cancelled', `🔴 AC-RESUME (roster): an invite the roster does not point at is cancelled (${c.status} ${JSON.stringify(c.body)})`);
    assert.strictEqual(w2.db.get('brand_members/taqueria_sol/owner_invite/current'), 'invite9999AAAAAAAAAAAAAAAAAA', 'the pointer is untouched');
  });

  await cell('AC-RETIRE: a brand id freed by deleting its first draft is RETIRED — a later create of that name gets a NEW id, never the leftovers', async () => {
    const CLAIMS = require('../branches/id-claims');
    const w = await world();
    const a = await w.call('adminCreateBrand', BODY());
    assert.deepStrictEqual([a.status, a.body.brand_id, a.body.rid], [200, 'taqueria_sol', 'taqueria_sol_centro'], JSON.stringify(a.body));
    const rosterA = clone(w.db.get('brand_members/taqueria_sol')); const catalogA = await catalogOf(w.fs, 'taqueria_sol');
    assert.ok(rosterA && rosterA.owner_invite && catalogA.source, 'premise: A left a roster pointer and a catalog');
    // the real brand delete (B13 S5b: the ONE way a brand goes — the store op the admin endpoint and the CLI run)
    const del = await require('../test/_delete-brand').dropBrand(w.db, 'taqueria_sol', { now: ++T, clock: () => T, fs: w.fs });
    assert.deepStrictEqual(del, { ok: true, brand_id: 'taqueria_sol' }, JSON.stringify(del));
    assert.strictEqual(w.db.get('brands/taqueria_sol'), null, 'premise: the brand is gone');
    const retired = w.db.get('id_claims/taqueria_sol');
    assert.deepStrictEqual([retired && retired.kind, retired && retired.brand_id, retired && retired.retired, retired && typeof retired.at, retired && 'op_id' in retired], ['brand', 'taqueria_sol', true, 'number', false], `🔴 AC-RETIRE: the brand id's claim is retired, owned by no op (${JSON.stringify(retired)})`);
    const ridRet = w.db.get('id_claims/taqueria_sol_centro');
    assert.deepStrictEqual([ridRet && ridRet.kind, ridRet && ridRet.retired, ridRet && 'op_id' in ridRet], ['location', true, false], `the rid of a deleted brand is retired too (B13 S5b): ${JSON.stringify(ridRet)}`);
    // nobody can claim a retired id: not a new op, not the op that held it
    for (const op of ['create-op-0001', 'op_new']) assert.deepStrictEqual(await CLAIMS.claimId(w.db, 'taqueria_sol', { kind: 'brand', brand_id: 'taqueria_sol', op_id: op }, { inc: 'x1', seeded: true }), { ok: false, error: 'id_taken' }, `🔴 AC-RETIRE: ${op} cannot claim the retired id`);
    assert.strictEqual(await CLAIMS.releaseClaim(w.db, 'taqueria_sol', { kind: 'brand', brand_id: 'taqueria_sol', op_id: 'create-op-0001', inc: 'x1' }), false, 'a release never removes a retired claim');
    assert.deepStrictEqual(w.db.get('id_claims/taqueria_sol'), retired, '🔴 AC-RETIRE: the retired claim is unchanged by claim and release attempts');
    // the same NAME again, another owner: a NEW id, its own catalog and its own invite
    const b = await w.call('adminCreateBrand', BODY({ op_id: 'create-op-0002', owner: { name: 'Dueño Dos', email: 'otro@taqueria.hn' } }));
    assert.deepStrictEqual([b.status, b.body.brand_id], [200, 'taqueria_sol_2'], `🔴 AC-RETIRE: the same name gets a fresh id (${JSON.stringify(b.body)})`);
    assert.notStrictEqual(b.body.invite.invite_id, a.body.invite.invite_id, '🔴 AC-RETIRE: B has its own invite');
    assert.deepStrictEqual([w.db.get(`member_invites/${b.body.invite.invite_id}/email`), w.db.get(`member_invites/${b.body.invite.invite_id}/brandId`)], ['otro@taqueria.hn', 'taqueria_sol_2'], '🔴 AC-RETIRE: B\'s invite is for B\'s owner');
    const tomb = clone(w.db.get('brand_members/taqueria_sol'));
    assert.deepStrictEqual([Object.keys(tomb).sort(), tomb._closed], [['_closed', 'closed_at'], true], `A's roster is its permanent tombstone, adopted by nobody: ${JSON.stringify(tomb)}`);
    assert.strictEqual((await catalogOf(w.fs, 'taqueria_sol_2')).source.state, 'bootstrap', 'B has its own empty catalog');
    // A's invitee can never become an owner of anything
    const deps = { db: w.db, now: () => T };
    const old = await I.acceptInvite(deps, acc('ownerA1', MAIL), a.body.invite.invite_id);
    assert.strictEqual(old.ok, false, `🔴 AC-RETIRE: the deleted brand's invite grants nothing (${JSON.stringify(old)})`);
    assert.deepStrictEqual([w.db.get('brand_members/taqueria_sol/owners'), w.db.get('brand_members/taqueria_sol_2/owners')], [null, null], '🔴 AC-RETIRE: no owner anywhere from A\'s link');
    assert.deepStrictEqual(await I.acceptInvite(deps, acc('ownerB1', 'otro@taqueria.hn'), b.body.invite.invite_id), { ok: true, outcome: 'granted' }, '🔴 AC-RETIRE: B\'s owner accepts B\'s invite');
    // a replay of A's finished op creates nothing and adopts nothing
    const replay = await w.call('adminCreateBrand', BODY());
    assert.deepStrictEqual([Object.keys(w.db.get('brands')), w.db.get('id_claims/taqueria_sol')], [['taqueria_sol_2'], retired], `🔴 AC-RETIRE: a replay of A's op re-creates nothing (${replay.status} ${JSON.stringify(replay.body)})`);
  });

  // ── Codex #906 (advisor ruling 12-15): the receipt is NEVER deleted. A refused op keeps answering its refusal (the op id is spent),
  // a create whose brand has grown finishes FORWARD, and a receipt carries at most ONE live proof.
  const CLAIMS = require('../branches/id-claims');
  const LOC2 = { hub: { lat: 15.51, lng: -88.03 }, address_line: 'Blvd 1' };
  const rivalClaim = { kind: 'brand', brand_id: 'taqueria_sol', op_id: 'op_other' };
  const failResultWrite = (w) => { w.db.hooks['brand_members/taqueria_sol'] = async () => { w.db.hooks['admin_ops/create-op-0001'] = async () => { throw new Error('down'); }; }; };
  // the brand GROWS (real writers): a second branch is drafted and materialized — the store's own replay of the create then answers brand_exists
  const grow = async (w) => {
    const d = await S.createDraft(w.db, { input: { brand_id: 'taqueria_sol', location_name: 'Norte', phone: PHONE, hours: H7, prep_default_min: 20 }, opId: 'op_second_0001', callerUid: 'tbadmin', now: ++T, clock: () => T });
    assert.ok(d.ok, `premise: a second draft (${JSON.stringify(d)})`);
    const m = await S.materializeBranch(w.db, { rid: d.rid, token: await draftTokenOf(w.db, d.rid), location: LOC2, now: ++T, clock: () => T });
    assert.ok(m.ok, `premise: materialized (${JSON.stringify(m)})`);
    assert.strictEqual(Object.keys(w.db.get('brands/taqueria_sol/locations')).length, 2, 'premise: the brand lists two locations');
    const direct = await S.createBrandWithDraft(w.db, { brandId: 'taqueria_sol', brandName: 'Taquería Sol', input: BODY().first_branch, opId: 'create-op-0001', callerUid: 'tbadmin', now: ++T, clock: () => T });
    assert.deepStrictEqual([direct.ok, direct.error], [false, 'brand_exists'], `premise: the store's replay of the create answers brand_exists (${JSON.stringify(direct)})`);
  };
  const liveProofs = (w) => Object.entries(w.db.get('admin_ops/create-op-0001/audit_keys') || {}).filter(([, v]) => v !== 'void').map(([k]) => k);

  await cell('AC-FORWARD: the create committed, its result write failed, the brand grew — the retry FINISHES and answers the same brand (the receipt is never withdrawn)', async () => {
    // Codex #906 (1): before the fix the retry's brand_exists was read as «nothing of this op exists», the receipt was deleted, and the next retries answered allocation_lost, then name_taken
    const w = await world(); failResultWrite(w);
    const [a] = await quiet(() => w.call('adminCreateBrand', BODY()));
    assert.deepStrictEqual([a.status, w.db.get('admin_ops/create-op-0001/result'), Object.keys(w.db.get('brands'))], [503, null, ['taqueria_sol']], `premise: everything was created, the result write failed (${JSON.stringify(a.body)})`);
    const keyA = w.lastKey();
    await grow(w);
    const before = clone([w.db.get('brands'), w.db.get('id_claims'), w.db.get('member_invites'), w.db.get('brand_members'), w.db.get('restaurants')]);
    const b = await w.call('adminCreateBrand', BODY());
    assert.deepStrictEqual([b.status, b.body.brand_id, b.body.rid, b.body.invite && b.body.invite.invite_rev, b.body.outcome], [200, 'taqueria_sol', 'taqueria_sol_centro', 1, 'committed'], `🔴 AC-FORWARD: the retry finishes forward with the SAME brand and branch (${JSON.stringify(b.body)})`);
    assert.deepStrictEqual([w.db.get('admin_ops/create-op-0001/kind'), w.db.get('admin_ops/create-op-0001/brand_id'), w.db.get('admin_ops/create-op-0001/result')], ['create_brand', 'taqueria_sol', { rid: 'taqueria_sol_centro' }], '🔴 AC-FORWARD: the receipt stands and now carries the result');
    assert.deepStrictEqual(clone([w.db.get('brands'), w.db.get('id_claims'), w.db.get('member_invites'), w.db.get('brand_members'), w.db.get('restaurants')]), before, '🔴 AC-FORWARD: nothing is created again, nothing is changed');
    const c = await w.call('adminCreateBrand', BODY());
    assert.deepStrictEqual([c.status, c.body], [200, b.body], 'a later replay answers from the result');
    // ONE live proof — the attempt that wrote the receipt; the two that resumed it are replays
    assert.deepStrictEqual(liveProofs(w), [keyA], '🔴 AC-FORWARD: the receipt keeps exactly ONE live proof, the creator\'s — the finishing attempt stamps none');
    await w.sweep(T + AUDIT.SWEEP_AFTER_MS + 1);
    assert.deepStrictEqual(outcomes(w.db), ['committed', 'refused:replayed', 'refused:replayed'], `🔴 AC-FORWARD: one committed record for the one create (${JSON.stringify(outcomes(w.db))})`);
    // the forward step is THIS op's brand only: another op asking for that name is refused as before, and is handed nothing of the brand
    const [other] = await quiet(() => w.call('adminCreateBrand', BODY({ op_id: 'create-op-0009' })));
    assert.deepStrictEqual([other.status, other.body.error, other.body.brand_id, other.body.rid], [409, 'name_taken', undefined, undefined], `🔴 AC-FORWARD: another op is not finished into this brand (${JSON.stringify(other.body)})`);
    assert.deepStrictEqual(clone([w.db.get('brands'), w.db.get('id_claims'), w.db.get('member_invites'), w.db.get('brand_members'), w.db.get('restaurants')]), before, 'and it changed nothing');
  });

  for (const [label, grown] of [['#906 (2)', false], ['siblings', true]]) {
    await cell(`AC-ONE-PROOF (${label}): a refused attempt paused before its last write, while another attempt of the op creates the brand — the receipt stays, the brand is reachable, ONE committed record`, async () => {
      // Codex #906 (2): before the fix the paused attempt, resuming, DELETED the receipt of the brand its sibling had created — a live brand with no receipt
      const w = await world(); let inner = null;
      w.db.hooks['brand_ops/taqueria_sol'] = async () => {   // a rival holds the id when attempt A reaches the brand step
        assert.ok((await CLAIMS.claimId(w.db, 'taqueria_sol', rivalClaim, { inc: 'other', seeded: true })).ok);
        w.db.hooks['admin_ops/create-op-0001'] = async () => {   // A is refused and PAUSES before its last write on the receipt
          const [b] = await quiet(() => w.call('adminCreateBrand', BODY()));   // B: the same op, refused as well
          assert.deepStrictEqual([b.status, b.body.error], [409, 'allocation_lost'], `premise: B is refused too (${JSON.stringify(b.body)})`);
          assert.strictEqual(await CLAIMS.releaseClaim(w.db, 'taqueria_sol', { ...rivalClaim, inc: 'other' }), true, 'premise: the rival gives the id back');
          failResultWrite(w);
          const [c] = await quiet(() => w.call('adminCreateBrand', BODY()));   // C: creates the brand; its result write fails
          inner = { c, brand: clone(w.db.get('brands/taqueria_sol')), result: w.db.get('admin_ops/create-op-0001/result') };
        };
      };
      const [a] = await quiet(() => w.call('adminCreateBrand', BODY()));
      assert.ok(inner && inner.brand && inner.c.status === 503 && inner.result === null, `premise: C created the brand and died before the result (${JSON.stringify(inner && inner.c && inner.c.body)})`);
      assert.deepStrictEqual([a.status, a.body.error, a.body.retryable], [409, 'allocation_lost', true], `A answers its refusal (${JSON.stringify(a.body)})`);
      assert.deepStrictEqual([w.db.get('admin_ops/create-op-0001/kind'), w.db.get('admin_ops/create-op-0001/brand_id'), clone(w.db.get('brands/taqueria_sol'))], ['create_brand', 'taqueria_sol', inner.brand], '🔴 AC-ONE-PROOF: the receipt of the live brand is INTACT after the paused attempt resumes');
      assert.deepStrictEqual(liveProofs(w), [], 'A\'s proof is voided (the op had no result yet) and nothing else was stamped');
      if (grown) await grow(w);
      const d = await w.call('adminCreateBrand', BODY());
      assert.deepStrictEqual([d.status, d.body.brand_id, d.body.rid, d.body.invite && d.body.invite.invite_rev], [200, 'taqueria_sol', 'taqueria_sol_centro', 1], `🔴 AC-ONE-PROOF: the brand is reachable by its op${grown ? ' — through the forward step' : ''} (${JSON.stringify(d.body)})`);
      assert.deepStrictEqual([liveProofs(w), w.db.get('admin_ops/create-op-0001/proof_key')], [[w.lastKey()], w.lastKey()], '🔴 AC-ONE-PROOF: the attempt that wrote the result stamped its own proof — the only live one');
      assert.deepStrictEqual([Object.keys(w.db.get('brands')).length, Object.keys(w.db.get('member_invites')).length], [grown ? 1 : 1, 1], 'one brand, one invite');
      await w.sweep(T + AUDIT.SWEEP_AFTER_MS + 1);
      assert.deepStrictEqual(outcomes(w.db), ['committed', 'refused:allocation_lost', 'refused:allocation_lost', 'refused:not_committed'], `🔴 AC-ONE-PROOF: exactly ONE committed record (${JSON.stringify(outcomes(w.db))})`);
    });
  }

  await cell('AC-ONE-PROOF (result first): the sibling finishes BEFORE the refused attempt\'s last write — that write changes nothing, and the creator\'s proof stays the one live proof', async () => {
    const w = await world(); let b = null;
    w.db.hooks['brand_ops/taqueria_sol'] = async () => {
      assert.ok((await CLAIMS.claimId(w.db, 'taqueria_sol', rivalClaim, { inc: 'other', seeded: true })).ok);
      w.db.hooks['admin_ops/create-op-0001'] = async () => {
        assert.strictEqual(await CLAIMS.releaseClaim(w.db, 'taqueria_sol', { ...rivalClaim, inc: 'other' }), true);
        b = await w.call('adminCreateBrand', BODY());   // the sibling creates everything AND writes the result
      };
    };
    const a = await w.call('adminCreateBrand', BODY());
    assert.deepStrictEqual([b && b.status, b && b.body.brand_id, a.status, a.body.error], [200, 'taqueria_sol', 409, 'allocation_lost'], `premise: the sibling finished, the first attempt was refused (${JSON.stringify([a.body, b && b.body])})`);
    assert.deepStrictEqual([w.db.get('admin_ops/create-op-0001/result'), liveProofs(w).length, w.db.get('admin_ops/create-op-0001/proof_key')], [{ rid: 'taqueria_sol_centro' }, 1, liveProofs(w)[0]], '🔴 AC-ONE-PROOF: a receipt with a result keeps its proof — the create IS committed');
    await w.sweep(T + AUDIT.SWEEP_AFTER_MS + 1);
    assert.deepStrictEqual(outcomes(w.db), ['committed', 'refused:replayed'], `🔴 AC-ONE-PROOF: one committed record (${JSON.stringify(outcomes(w.db))})`);
  });

  // ── Codex #908: the receipt's void, stamp and result write all read the SWEEP's settlement too — through the real sweep
  await cell('AC-SETTLED (#908 (1)): the sweep settles a paused, refused attempt as committed — its proof is never voided, and the retry that creates stamps no second proof: ONE committed record', async () => {
    const w = await world(); const at = ++T; let swept = null; let keyA = null;
    w.db.hooks['brand_ops/taqueria_sol'] = async () => {   // a rival holds the id when A reaches the brand step
      assert.ok((await CLAIMS.claimId(w.db, 'taqueria_sol', rivalClaim, { inc: 'other', seeded: true })).ok);
      w.db.hooks['admin_ops/create-op-0001'] = async () => { keyA = w.lastKey(); swept = await w.sweep(at + AUDIT.SWEEP_AFTER_MS + 1); };   // A is refused and PAUSES before its refusal write; the real sweep runs
    };
    const [a] = await quiet(() => w.call('adminCreateBrand', BODY(), at));
    assert.ok(swept && swept.finished === 1, `premise: the sweep settled A inside the pause (${JSON.stringify(swept)})`);
    assert.strictEqual(recordOf(w.db, keyA).outcome, 'committed', 'premise: the sweep found A\'s proof and recorded it committed');
    assert.deepStrictEqual([a.status, a.body.error, a.body.retryable], [409, 'allocation_lost', true], `A answers its refusal (${JSON.stringify(a.body)})`);
    assert.deepStrictEqual([liveProofs(w), w.db.get('admin_ops/create-op-0001/proof_key'), w.db.get(`admin_ops/create-op-0001/audit_keys/${keyA}/settled`)], [[keyA], keyA, true], '🔴 AC-SETTLED: a proof the sweep settled is NOT voided by the resumed refusal');
    assert.strictEqual(await CLAIMS.releaseClaim(w.db, 'taqueria_sol', { ...rivalClaim, inc: 'other' }), true, 'premise: the rival gives the id back');
    T = at + AUDIT.SWEEP_AFTER_MS + 5;
    const b = await w.call('adminCreateBrand', BODY());
    assert.deepStrictEqual([b.status, b.body.brand_id, b.body.rid], [200, 'taqueria_sol', 'taqueria_sol_centro'], `the same op, retried once the id is free, creates (${JSON.stringify(b.body)})`);
    assert.deepStrictEqual([liveProofs(w), w.db.get('admin_ops/create-op-0001/result')], [[keyA], { rid: 'taqueria_sol_centro' }], '🔴 AC-SETTLED: the result is written under the settled proof — no second proof is stamped');
    await w.sweep(T + AUDIT.SWEEP_AFTER_MS + 1);
    assert.deepStrictEqual(outcomes(w.db), ['committed', 'refused:replayed'], `🔴 AC-SETTLED: exactly ONE committed record for the one create (${JSON.stringify(outcomes(w.db))})`);
  });

  await cell('AC-SETTLED (#908 (2)): the sweep voids an attempt paused before its result write — it writes nothing and answers audit_voided; the next retry finishes', async () => {
    const w = await world(); failResultWrite(w); const at = ++T;
    const [a] = await quiet(() => w.call('adminCreateBrand', BODY(), at));
    const keyA = w.lastKey();
    assert.deepStrictEqual([a.status, w.db.get('admin_ops/create-op-0001/result'), Object.keys(w.db.get('brands'))], [503, null, ['taqueria_sol']], `premise: everything was created, the result write failed (${JSON.stringify(a.body)})`);
    let swept = null; const atB = at + 10;
    w.db.hooks['brand_ops/taqueria_sol'] = async () => {   // B resumes; after its brand step it PAUSES before its result write, and the real sweep runs
      w.db.hooks['admin_ops/create-op-0001'] = async () => { swept = await w.sweep(atB + AUDIT.SWEEP_AFTER_MS + 1); };
    };
    const [b] = await quiet(() => w.call('adminCreateBrand', BODY(), atB));
    const keyB = w.lastKey();
    assert.ok(swept && swept.finished === 2, `premise: the sweep settled A and B inside the pause (${JSON.stringify(swept)})`);
    assert.deepStrictEqual([recordOf(w.db, keyA).outcome, recordOf(w.db, keyB).outcome, w.db.get(`admin_ops/create-op-0001/audit_keys/${keyB}`)], ['committed', 'refused:not_committed', 'void'], 'premise: A committed, B voided on the receipt');
    assert.deepStrictEqual([b.status, b.body], [503, { error: 'audit_voided', retryable: true }], `🔴 AC-SETTLED: the voided attempt answers audit_voided (${JSON.stringify(b.body)})`);
    assert.strictEqual(w.db.get('admin_ops/create-op-0001/result'), null, '🔴 AC-SETTLED: the voided attempt wrote NO result');
    T = atB + AUDIT.SWEEP_AFTER_MS + 5;
    const c = await w.call('adminCreateBrand', BODY());
    assert.deepStrictEqual([c.status, c.body.brand_id, w.db.get('admin_ops/create-op-0001/result'), liveProofs(w)], [200, 'taqueria_sol', { rid: 'taqueria_sol_centro' }, [keyA]], `the next retry finishes under the creator's proof (${JSON.stringify(c.body)})`);
    // a voided attempt answers audit_voided at ITS FIRST receipt read too, whatever the receipt already holds
    const atD = ++T; let sweptD = null;
    w.db.hooks['admin_ops/create-op-0001'] = async () => { sweptD = await w.sweep(atD + AUDIT.SWEEP_AFTER_MS + 1); };
    const d = await w.call('adminCreateBrand', BODY(), atD);
    assert.ok(sweptD, 'premise: the sweep ran before D read the receipt');
    assert.deepStrictEqual([d.status, d.body.error], [503, 'audit_voided'], `🔴 AC-SETTLED: a voided replay answers audit_voided, not 200 (${JSON.stringify(d.body)})`);
    assert.deepStrictEqual(outcomes(w.db), ['committed', 'refused:not_committed', 'refused:not_committed', 'refused:replayed'], `one committed record (${JSON.stringify(outcomes(w.db))})`);
  });

  await cell('AC-RACE: the name or the id taken between the checks and the brand step ⇒ refused, nothing of the create left, audited refused — the receipt STAYS and the op id is spent', async () => {
    // the NAME: another brand of that name appears after this attempt's own check
    const w = await world();
    const rival = async () => { const r = await S.createBrandWithDraft(w.db, { brandId: 'rival', brandName: 'Taquería Sol', input: { brand_id: 'rival', location_name: 'Norte', phone: PHONE, hours: H7, prep_default_min: 20 }, opId: 'op_rival', callerUid: 'tbadmin', now: ++T, clock: () => T }); assert.ok(r.ok, JSON.stringify(r)); };
    w.db.hooks['brand_ops/taqueria_sol'] = rival;
    const a = await w.call('adminCreateBrand', BODY());
    assert.deepStrictEqual([a.status, a.body.error], [409, 'name_taken'], `🔴 AC-RACE: the brand's own transaction decides (${JSON.stringify(a.body)})`);
    assert.deepStrictEqual([w.db.get('brands/taqueria_sol'), w.db.get('id_claims/taqueria_sol'), w.db.get('id_claims/taqueria_sol_centro'), w.db.get('branch_op_ids/taqueria_sol'), w.db.get('rid_reservations/taqueria_sol_centro'), w.db.get('brand_members/taqueria_sol'), w.db.get('member_invites')], [null, null, null, null, null, null, null], '🔴 AC-RACE: nothing of the refused create is left');
    assert.strictEqual((await catalogOf(w.fs, 'taqueria_sol')).source, null, 'no catalog');
    assert.strictEqual(recordOf(w.db, w.lastKey()).outcome, 'refused:name_taken', '🔴 AC-RACE: the refused attempt is audited refused');
    const receipt = clone(w.db.get('admin_ops/create-op-0001'));
    assert.deepStrictEqual([receipt.kind, receipt.brand_id, typeof receipt.payload_hash, receipt.result, 'proof_key' in receipt, receipt.audit_keys], ['create_brand', 'taqueria_sol', 'string', undefined, false, { [w.lastKey()]: 'void' }], `🔴 AC-RACE: the receipt STAYS — its body kept, this attempt's proof replaced by its void (${JSON.stringify(receipt)})`);
    // the op id is SPENT: the same request keeps answering the refusal; another request under it is op_conflict; a NEW op creates
    const same = await w.call('adminCreateBrand', BODY());
    assert.deepStrictEqual([same.status, same.body.error, recordOf(w.db, w.lastKey()).outcome], [409, 'name_taken', 'refused:name_taken'], `🔴 AC-RACE: the spent op keeps answering its refusal (${JSON.stringify(same.body)})`);
    const edited = await w.call('adminCreateBrand', BODY({ name: 'Taquería Luna' }));
    assert.deepStrictEqual([edited.status, edited.body.error], [409, 'op_conflict'], `🔴 AC-RACE: another request under the spent op id is op_conflict (${JSON.stringify(edited.body)})`);
    assert.deepStrictEqual(clone(w.db.get('admin_ops/create-op-0001')), { ...receipt, audit_keys: clone(w.db.get('admin_ops/create-op-0001/audit_keys')) }, 'the receipt body is unchanged by the retries');
    const again = await w.call('adminCreateBrand', BODY({ op_id: 'create-op-0002', name: 'Taquería Luna' }));
    assert.deepStrictEqual([again.status, again.body.brand_id], [200, 'taqueria_luna'], `🔴 AC-RACE: a NEW op id creates (${JSON.stringify(again.body)})`);
    // even if the sweep settles the refused attempt, it is refused (the void is on the receipt)
    await w.sweep(T + AUDIT.SWEEP_AFTER_MS + 1);
    assert.deepStrictEqual(outcomes(w.db), ['committed', 'refused:name_taken', 'refused:name_taken', 'refused:op_conflict'], JSON.stringify(outcomes(w.db)));
    // the ID: another holder claims the allocated id after the wrapper chose it (the real claim writer), before our brand step
    const w2 = await world();
    w2.db.hooks['brand_ops/taqueria_sol'] = async () => { const c = await CLAIMS.claimId(w2.db, 'taqueria_sol', rivalClaim, { inc: 'other', seeded: true }); assert.ok(c.ok, JSON.stringify(c)); };
    const b = await w2.call('adminCreateBrand', BODY());
    assert.deepStrictEqual([b.status, b.body.error, b.body.retryable], [409, 'allocation_lost', true], `🔴 AC-RACE: the id went to another holder ⇒ refused, «retry as a new op» (${JSON.stringify(b.body)})`);
    assert.deepStrictEqual([w2.db.get('brands'), w2.db.get('branch_op_ids'), w2.db.get('member_invites')], [null, null, null]);
    assert.strictEqual(recordOf(w2.db, w2.lastKey()).outcome, 'refused:allocation_lost');
    assert.deepStrictEqual([w2.db.get('admin_ops/create-op-0001/kind'), w2.db.get('admin_ops/create-op-0001/brand_id')], ['create_brand', 'taqueria_sol'], '🔴 AC-RACE: the receipt stays');
    const c = await w2.call('adminCreateBrand', BODY());
    assert.deepStrictEqual([c.status, c.body.error, c.body.retryable], [409, 'allocation_lost', true], `🔴 AC-RACE: the spent op keeps answering while the id is held (${JSON.stringify(c.body)})`);
    const d = await w2.call('adminCreateBrand', BODY({ op_id: 'create-op-0002' }));
    assert.deepStrictEqual([d.status, d.body.brand_id], [200, 'taqueria_sol_2'], `🔴 AC-RACE: a NEW op allocates the next candidate (${JSON.stringify(d.body)})`);
  });

  await cell('AC-VOID: an attempt voided before its first write never commits; the retry is a new attempt', async () => {
    const w = await world(); const before = footprint(w.db); const at = ++T;
    let swept = null;
    w.db.hooks['admin_ops/create-op-0001'] = async () => { swept = await w.sweep(at + AUDIT.SWEEP_AFTER_MS + 1); };   // paused before the receipt; the sweep closes the row first
    const a = await w.call('adminCreateBrand', BODY(), at);
    assert.ok(swept, 'premise: the sweep ran inside the pause');
    assert.deepStrictEqual([a.status, a.body], [503, { error: 'audit_voided', retryable: true }], `🔴 AC-VOID: the voided attempt cannot commit (${JSON.stringify(a.body)})`);
    assert.deepStrictEqual(footprint(w.db), before, '🔴 AC-VOID: nothing written');
    assert.deepStrictEqual(records(w.db).map((r) => r.outcome), ['refused:not_committed'], '🔴 AC-VOID: exactly one record');
    const b = await w.call('adminCreateBrand', BODY(), at + AUDIT.SWEEP_AFTER_MS + 5);
    assert.deepStrictEqual([b.status, b.body.brand_id], [200, 'taqueria_sol'], `🔴 AC-VOID: the retry (a new attempt) creates (${JSON.stringify(b.body)})`);
    assert.deepStrictEqual(outcomes(w.db), ['committed', 'refused:not_committed']);
  });

  await cell('AC-FLOW + AC-RESEND: sent mark → preview → verified acceptance; a resend supersedes; stale and accepted are refused', async () => {
    const w = await world(); const deps = { db: w.db, now: () => T };
    const a = await w.call('adminCreateBrand', BODY()); const b = a.body.brand_id;
    const stale = await w.call('adminMarkOwnerInviteSent', { brand_id: b, invite_rev: 7, ok: true });
    assert.deepStrictEqual([stale.status, stale.body.error], [409, 'stale'], '🔴 AC-FLOW: a stale revision');
    const sent = await w.call('adminMarkOwnerInviteSent', { brand_id: b, invite_rev: 1, ok: true });
    assert.deepStrictEqual([sent.status, sent.body], [200, { ok: true, brand_id: b, invite_rev: 2 }], '🔴 AC-FLOW: the sent mark');
    assert.deepStrictEqual(w.db.get(`brand_members/${b}/owner_invite/sent/ok`), true);
    const rec = recordOf(w.db, w.lastKey());
    assert.deepStrictEqual([rec.op, rec.outcome, rec.prior_rev, rec.new_rev, rec.summary], ['adminMarkOwnerInviteSent', 'committed', 1, 2, { expected_version: 1, fields: ['owner_invite'] }], '🔴 AC-FLOW: audited with the revisions');
    assert.deepStrictEqual(Object.keys(w.db.get(`brand_members/${b}/audit_keys`)), [w.lastKey()], 'the proof sits on the roster node');
    // a resend at the revision read
    const re = await w.call('adminResendOwnerInvite', { brand_id: b, invite_rev: 2 });
    assert.deepStrictEqual([re.status, re.body], [200, { ok: true, brand_id: b, invite: { invite_id: 'invite0002AAAAAAAAAAAAAAAAAA', invite_rev: 3 }, owner: { name: OWNER, email: MAIL } }], `🔴 AC-RESEND: the new link, and the email in THIS reply only (${JSON.stringify(re.body)})`);
    assert.strictEqual(w.db.get(`brand_members/${b}/owner_invite/sent`), null, 'the sent mark belonged to the old invite');
    assert.deepStrictEqual(await I.acceptInvite(deps, acc('ownerN1', MAIL), a.body.invite.invite_id), { ok: false, code: 'superseded' }, '🔴 AC-RESEND: the old link is dead');
    const again = await w.call('adminResendOwnerInvite', { brand_id: b, invite_rev: 2 });
    assert.deepStrictEqual([again.status, again.body.error], [409, 'stale'], '🔴 AC-RESEND: a stale revision');
    assert.deepStrictEqual(Object.values(w.db.get('member_invites')).map((i) => i.state).sort(), ['open', 'superseded'], 'a refused resend leaves no live link');
    // the emailed link: the real preview, the verified sign-in, the real acceptance
    assert.deepStrictEqual(await I.invitePreview(deps, re.body.invite.invite_id), { ok: true, kind: 'owner', state: 'open', brand_name: 'Taquería Sol' });
    assert.deepStrictEqual(await I.acceptInvite(deps, acc('intrusoZ9', 'otro@x.hn'), re.body.invite.invite_id), { ok: false, code: 'email_mismatch' });
    assert.deepStrictEqual(await I.acceptInvite(deps, acc('ownerN1', MAIL), re.body.invite.invite_id), { ok: true, outcome: 'granted' }, '🔴 AC-FLOW: the verified recipient is the owner');
    assert.deepStrictEqual(Object.keys(w.db.get(`brand_members/${b}/owners`)), ['ownerN1']);
    assert.strictEqual(w.db.get(`member_of/ownerN1/brands/${b}`), 'owner');
    for (const [name, body] of [['adminResendOwnerInvite', { brand_id: b, invite_rev: 4 }], ['adminMarkOwnerInviteSent', { brand_id: b, invite_rev: 4, ok: true }]]) {
      const r = await w.call(name, body); assert.deepStrictEqual([r.status, r.body.error], [409, 'already_accepted'], `🔴 AC-RESEND: ${name} after the acceptance`);
    }
    const ghost = await w.call('adminResendOwnerInvite', { brand_id: 'nadie_aqui', invite_rev: 1 });
    assert.deepStrictEqual([ghost.status, ghost.body.error], [404, 'not_found'], 'an unknown brand: nothing attempted');
    assert.strictEqual(Object.keys(w.db.get(`brand_members/${b}/owners`)).length, 1);
  });

  await cell('AC-VOID (invite): a resend the sweep voided before its roster write registers nothing and leaves no live link', async () => {
    const w = await world();
    const a = await w.call('adminCreateBrand', BODY()); const b = a.body.brand_id; const at = ++T;
    w.db.hooks[`brand_members/${b}`] = async () => { await w.sweep(at + AUDIT.SWEEP_AFTER_MS + 1); };
    const r = await w.call('adminResendOwnerInvite', { brand_id: b, invite_rev: 1 }, at);
    assert.deepStrictEqual([r.status, r.body.error], [503, 'audit_voided'], `🔴 AC-VOID: ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual(w.db.get(`brand_members/${b}/owner_invite`), { current: a.body.invite.invite_id, email_key: I.emailKey(MAIL), seq: 1 }, '🔴 AC-VOID: the pointer is untouched');
    assert.deepStrictEqual(Object.values(w.db.get('member_invites')).map((i) => i.state).sort(), ['cancelled', 'open'], '🔴 AC-VOID: the unregistered link is cancelled; the current one still works');
    assert.strictEqual(recordOf(w.db, w.lastKey()).outcome, 'refused:not_committed');
  });

  await cell('AC-EMAIL: «Corregir correo» — a resend with a new address re-addresses the invite in the roster write; the old link and the old address are refused; stale / bad address refused; no address ⇒ a plain resend, unchanged', async () => {
    const NEW = 'nueva@taqueria.hn';
    const w = await world(); const deps = { db: w.db, now: () => T };
    const a = await w.call('adminCreateBrand', BODY()); const b = a.body.brand_id; const old = a.body.invite.invite_id;
    // refused before any attempt: an address creation would refuse, or not a string
    for (const bad of ['sin-arroba', '', 'a@b', 7, null]) {
      const r = await w.call('adminResendOwnerInvite', { brand_id: b, invite_rev: 1, email: bad });
      assert.deepStrictEqual([r.status, r.body.field, w.db.get('admin_audit_outbox')], [400, 'email', null], `🔴 AC-EMAIL: a bad address ${JSON.stringify(bad)} is refused before any attempt (${JSON.stringify(r.body)})`);
    }
    const stale = await w.call('adminResendOwnerInvite', { brand_id: b, invite_rev: 5, email: NEW });
    assert.deepStrictEqual([stale.status, stale.body.error], [409, 'stale'], `🔴 AC-EMAIL: the same revision check`);
    assert.deepStrictEqual([w.db.get(`brand_members/${b}/owner_invite`), Object.values(w.db.get('member_invites')).map((i) => [i.email, i.state])], [{ current: old, email_key: I.emailKey(MAIL), seq: 1 }, [[MAIL, 'open']]], `🔴 AC-EMAIL: a stale correction changes nothing and leaves no second link`);
    // the correction (typed with capitals and spaces: normalized as at creation)
    const re = await w.call('adminResendOwnerInvite', { brand_id: b, invite_rev: 1, email: '  Nueva@Taqueria.HN ' }); const k = w.lastKey();
    assert.deepStrictEqual([re.status, re.body], [200, { ok: true, brand_id: b, invite: { invite_id: 'invite0002AAAAAAAAAAAAAAAAAA', invite_rev: 2 }, owner: { name: OWNER, email: NEW } }], `🔴 AC-EMAIL: the reply names the new address, in this reply only (${JSON.stringify(re.body)})`);
    const fresh = re.body.invite.invite_id;
    assert.deepStrictEqual(w.db.get(`brand_members/${b}/owner_invite`), { current: fresh, email_key: I.emailKey(NEW), seq: 2 }, `🔴 AC-EMAIL: the roster pointer and its address key moved together, in one write`);
    const inv = w.db.get(`member_invites/${fresh}`);
    assert.deepStrictEqual([inv.email, inv.name, inv.state, inv.kind, w.db.get(`member_invites/${old}/state`), w.db.get(`member_invites/${old}/email`)], [NEW, OWNER, 'open', 'owner', 'superseded', MAIL], `🔴 AC-EMAIL: the new invite carries the new address; the old one is superseded`);
    const rec = recordOf(w.db, k);
    assert.deepStrictEqual([rec.outcome, rec.prior_rev, rec.new_rev, rec.summary], ['committed', 1, 2, { expected_version: 1, fields: ['owner_email', 'owner_invite'] }], `🔴 AC-EMAIL: audited by field NAME`);
    const audit = JSON.stringify([w.db.get('admin_audit'), w.db.get('admin_audit_last'), w.db.get(`brand_members/${b}/audit_keys`)]);
    for (const leak of [NEW, MAIL, 'taqueria.hn']) assert.ok(!audit.includes(leak), `🔴 AC-EMAIL: no address in the audit («${leak}»)`);
    // the old link is dead, for either address; the new link is bound to the NEW address only
    assert.deepStrictEqual(await I.acceptInvite(deps, acc('ownerN1', MAIL), old), { ok: false, code: 'superseded' }, `🔴 AC-EMAIL: the old link is refused`);
    assert.deepStrictEqual(await I.acceptInvite(deps, acc('ownerN2', NEW), old), { ok: false, code: 'email_mismatch' }, `🔴 AC-EMAIL: the old link is refused for the new address too`);
    assert.deepStrictEqual(await I.acceptInvite(deps, acc('ownerN1', MAIL), fresh), { ok: false, code: 'email_mismatch' }, `🔴 AC-EMAIL: the old address cannot accept the new link`);
    assert.strictEqual(w.db.get(`brand_members/${b}/owners`), null, 'nobody is an owner yet');
    assert.deepStrictEqual(await I.acceptInvite(deps, acc('ownerN2', NEW), fresh), { ok: true, outcome: 'granted' }, `🔴 AC-EMAIL: the corrected recipient becomes the owner`);
    assert.deepStrictEqual(Object.keys(w.db.get(`brand_members/${b}/owners`)), ['ownerN2']);
    const after = await w.call('adminResendOwnerInvite', { brand_id: b, invite_rev: 3, email: 'otra@taqueria.hn' });
    assert.deepStrictEqual([after.status, after.body.error], [409, 'already_accepted'], `🔴 AC-EMAIL: no correction once accepted`);
    // no address ⇒ exactly a plain resend: the same world, the same call with and without the address on record, ends identical
    const twin = async (extra) => { const t0 = T; const x = await world(); const c = await x.call('adminCreateBrand', BODY()); const r = await x.call('adminResendOwnerInvite', { brand_id: c.body.brand_id, invite_rev: 1, ...extra }); const out = [r.status, r.body, JSON.parse(JSON.stringify({ roster: x.db.get(`brand_members/${c.body.brand_id}`), invites: x.db.get('member_invites'), admin_audit: x.db.get('admin_audit'), outbox: x.db.get('admin_audit_outbox') }).replace(/"fields":\["owner_email","owner_invite"\]/g, '"fields":["owner_invite"]'))]; T = t0; return out; };
    const plain = await twin({}); const same = await twin({ email: MAIL });
    assert.deepStrictEqual(same, plain, `🔴 AC-EMAIL: with the address on record the result is a plain resend's (only the audited field name differs)`);
    assert.ok(JSON.stringify(plain[2]).includes('"fields":["owner_invite"]') && !JSON.stringify((await twin({}))[2].admin_audit).includes('owner_email'), `🔴 AC-EMAIL: a plain resend's audit summary is today's`);
  });

  await cell('AC-READ: adminGetBrand shows the owner invite — masked email, the revision, sent / failed / accepted; never the invite id', async () => {
    const w = await world();
    const a = await w.call('adminCreateBrand', BODY()); const b = a.body.brand_id;
    const read = async () => { const r = await w.call('adminGetBrand', { brand_id: b }); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); assert.ok(!JSON.stringify(r.body).includes(MAIL) && !JSON.stringify(r.body).includes('invite00'), '🔴 AC-READ: no full email, no invite id'); return r.body; };
    let g = await read();
    assert.deepStrictEqual(g.owner_invite, { name: OWNER, email_masked: 'd•••@taqueria.hn', status: 'sent', sent_at: null, accepted_at: null, invite_rev: 1 }, '🔴 AC-READ: after the create');
    assert.deepStrictEqual(Object.keys(g), ['brand', 'branches', 'owner_invite', 'last_change', 'team']);   // G6 S5a: + last_change { kind, at } (a brand created by the admin endpoint has one)
    assert.deepStrictEqual(Object.keys(g.last_change), ['kind', 'at']);
    const tf = ++T; await w.call('adminMarkOwnerInviteSent', { brand_id: b, invite_rev: 1, ok: false }, tf);
    assert.deepStrictEqual((await read()).owner_invite, { name: OWNER, email_masked: 'd•••@taqueria.hn', status: 'failed', sent_at: null, accepted_at: null, invite_rev: 2 }, '🔴 AC-READ: the portal reported a failed send');
    const re = await w.call('adminResendOwnerInvite', { brand_id: b, invite_rev: 2 });
    const ts = ++T; await w.call('adminMarkOwnerInviteSent', { brand_id: b, invite_rev: 3, ok: true }, ts);
    assert.deepStrictEqual((await read()).owner_invite, { name: OWNER, email_masked: 'd•••@taqueria.hn', status: 'sent', sent_at: ts, accepted_at: null, invite_rev: 4 }, '🔴 AC-READ: resent and sent');
    const ta = ++T; await I.acceptInvite({ db: w.db, now: () => ta }, acc('ownerN1', MAIL), re.body.invite.invite_id);
    g = await read();
    assert.deepStrictEqual([g.owner_invite, g.team], [{ name: OWNER, email_masked: 'd•••@taqueria.hn', status: 'accepted', sent_at: null, accepted_at: ta, invite_rev: 5 }, { owners: 1, managers: 0, people: 1 }], '🔴 AC-READ: accepted');
    // a brand with no owner invite (made by the owner CLI path) carries no such key
    await S.createBrandWithDraft(w.db, { brandId: 'sin_invite', brandName: 'Sin Invite', input: { brand_id: 'sin_invite', location_name: 'Uno', phone: PHONE, hours: H7, prep_default_min: 20 }, opId: 'op_sin', callerUid: 'tbadmin', now: ++T, clock: () => T });
    assert.deepStrictEqual(Object.keys((await w.call('adminGetBrand', { brand_id: 'sin_invite' })).body), ['brand', 'branches', 'team'], '🔴 AC-READ: no invite ⇒ the shape is what it was');
  });

  await cell('AC-ADMIT: a merchant, an unknown caller and a GET never reach a core', async () => {
    const w = await world(); const before = footprint(w.db);
    for (const name of Object.keys(OW.ENDPOINTS)) {
      const body = name === 'adminCreateBrand' ? BODY() : { brand_id: 'taqueria_sol', invite_rev: 1, ...(name === 'adminMarkOwnerInviteSent' ? { ok: true } : {}) };
      assert.strictEqual((await w.call(name, body, ++T, 't_merchant')).status, 403, `🔴 AC-ADMIT: a merchant on ${name}`);
      assert.strictEqual((await w.call(name, body, ++T, null)).status, 401, `🔴 AC-ADMIT: no token on ${name}`);
      assert.strictEqual((await EP[name]({ db: w.db, fs: w.fs, verifyIdToken, now: () => T }, req('t_admin', body, 'GET'))).status, 405);
    }
    assert.deepStrictEqual([footprint(w.db), w.db.get('admin_ops'), w.db.get('admin_audit_outbox'), w.db.get('admin_audit')], [before, null, null, null], '🔴 AC-ADMIT: nothing attempted, nothing written');
  });

  await cell('AC-PII: no name, email, phone or invite id in the audit, the proofs, the receipt or a log line', async () => {
    const w = await world();
    const [, lines] = await quiet(async () => {
      const a = await w.call('adminCreateBrand', BODY()); const b = a.body.brand_id;
      await w.call('adminMarkOwnerInviteSent', { brand_id: b, invite_rev: 1, ok: false });
      await w.call('adminResendOwnerInvite', { brand_id: b, invite_rev: 2 });
      await w.call('adminResendOwnerInvite', { brand_id: b, invite_rev: 2 });   // refused: stale
      w.badToken = 1; await w.call('adminResendOwnerInvite', { brand_id: b, invite_rev: 3 });   // an outage, logged by code
      await w.sweep(T + AUDIT.SWEEP_AFTER_MS + 1);
    });
    const ids = Object.keys(w.db.get('member_invites'));
    assert.ok(ids.length >= 2, 'premise: two invites exist');
    const haystack = JSON.stringify([w.db.get('admin_audit'), w.db.get('admin_audit_outbox'), w.db.get('admin_audit_done'), w.db.get('admin_audit_last'), w.db.get('admin_ops'), w.db.get('brand_members/taqueria_sol/audit_keys'), w.db.get('branch_op_ids'), lines]);
    for (const secret of [MAIL, 'duena', OWNER, PHONE, '99990000', 'Taquería', ...ids]) assert.ok(!haystack.includes(secret), `🔴 AC-PII: «${secret.slice(0, 12)}…» must not appear in audit rows, proofs, receipts or logs`);
    assert.ok(records(w.db).length >= 5, 'premise: committed, refused and swept records were all scanned');
  });

  finished = true;
  if (fails.length) { console.log(`\nadmin-create: ${fails.length} FAILED — ${fails.join(' | ')}`); process.exit(1); }
  console.log(`\nadmin-create: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
