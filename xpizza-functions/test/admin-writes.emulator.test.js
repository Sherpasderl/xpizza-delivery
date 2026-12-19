'use strict';
// G6 S2 (PLAN-5f-G6-B13-admin-cores r1 §6, r2 §4, r3 §1) — the first Sherpa-admin WRITES and their audit on the REAL Admin SDK (RTDB +
// Firestore emulators): what the in-memory handles cannot prove —
//   • the sweep's two ordered queries (orderByChild('at').endAt().limitToFirst()) and their snapshot order;
//   • the proof / void competition inside a REAL RTDB transaction (first run on an uncached node) and a REAL Firestore transaction;
//   • what the database actually stores for a record (a null revision is omitted) and for a proof.
// The world is written by the real writers (createBrandWithDraft, then the endpoints themselves). The decisions are
// admin/endpoint.js + admin/audit.js + the cores, unchanged. Run: npm run test:admin-writes
require('./_emulator-required')('database', 'firestore');   // BEFORE any Admin import — refuses a production target
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';

const assert = require('assert');
require('../lib/admin');
const admin = require('firebase-admin');
const db = admin.database();
const fs = admin.firestore();
const S = require('../branches/branch-store');
const SRC = require('../platform-config/source');
const AUDIT = require('../admin/audit');
const { adminEndpoint } = require('../admin/endpoint');
const READS = require('../admin/brand-reads');
const CFGW = require('../admin/config-writes');
const BRW = require('../admin/branch-writes');
const RENW = require('../admin/rename-writes');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const DAY = { open: true, start: '11:00', end: '22:00' };
const H7 = { sun: DAY, mon: { open: false }, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY };
const LOC = { hub: { lat: 15.51, lng: -88.03 }, address_line: 'Blvd 1' };
const COPY = { items_emoji: '🌮', ready_line: 'Pasá por tu pedido', ack_emoji: '🙌' };
const READY = { cold_start_min: 25, has_items_schema: false };
const verifyIdToken = async (t) => { if (t !== 't_admin') throw new Error('bad'); return { uid: 'tbEmuAdmin2' }; };
const req = (body) => ({ method: 'POST', get: (h) => (String(h).toLowerCase() === 'authorization' ? 'Bearer t_admin' : null), body });
const EP = Object.fromEntries(Object.values({ ...CFGW.ENDPOINTS, ...BRW.ENDPOINTS, ...RENW.ENDPOINTS, ...READS.ENDPOINTS }).map((e) => [e.name, adminEndpoint(e)]));
let k = 0; const keys = [];
const isObjM = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const newAuditKey = () => { const key = `emu${String(++k).padStart(17, '0')}`; keys.push(key); return key; };
const call = (name, body, at = Date.now()) => EP[name]({ db, fs, verifyIdToken, now: () => at, newAuditKey }, req(body));
const val = async (p) => (await db.ref(p).once('value')).val();
const draftIn = (brandId) => ({ brand_id: brandId, location_name: 'Centro', phone: '+50499990000', hours: H7, prep_default_min: 20 });

(async () => {
  await db.ref().update({ 'platform_admins/tbEmuAdmin2': true, 'platform_config/service_bounds': { min_lat: 13, max_lat: 17, min_lng: -90, max_lng: -83 } });
  assert.strictEqual(await val('admin_audit'), null, 'EMU-SETUP: a fresh database (no audit yet)');
  const NOW = Date.now(); const month = AUDIT.monthOf(NOW);

  // ── the whole path on the real SDK: draft → config → materialize → set-location, each with its record ──
  await require('./_seed-id-claims').seedIdClaims(db, fs);   // G7a A0 composed in: the owner's REAL id-claim seed (RTDB + the Firestore restaurants ids), before the first create
  const c = await S.createBrandWithDraft(db, { brandId: 'tb_emua', brandName: 'Emu A', input: draftIn('tb_emua'), opId: 'op_emua', callerUid: 'tbEmuAdmin2', now: NOW });
  assert.ok(c.ok, `create: ${JSON.stringify(c)}`);
  const rid = c.rid;
  const branch = async () => (await call('adminGetBrand', { brand_id: 'tb_emua' })).body.branches.find((b) => b.rid === rid);

  assert.deepStrictEqual(await call('adminInitConfig', { rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY } }, NOW + 1), { status: 200, body: { ok: true, source_rev: 1, outcome: 'committed' } }, 'EMU-CFG-INIT');
  assert.deepStrictEqual(await call('adminSetConfigSection', { rid, section: 'ready_time', value: { cold_start_min: 40, has_items_schema: true }, expected_rev: 1 }, NOW + 2), { status: 200, body: { ok: true, source_rev: 2, outcome: 'committed' } }, 'EMU-CFG-SECTION');
  assert.deepStrictEqual(await call('adminSetConfigSection', { rid, section: 'ready_time', value: READY, expected_rev: 1 }, NOW + 3), { status: 409, body: { error: 'stale' } }, 'EMU-CFG-STALE');
  assert.deepStrictEqual(await call('adminPublishConfig', { rid, expected_rev: 2 }, NOW + 4), { status: 200, body: { ok: true, source_rev: 2, outcome: 'committed' } }, 'EMU-CFG-PUBLISH');
  assert.deepStrictEqual((await branch()).config, { whatsapp_copy: COPY, ready_time: { cold_start_min: 40, has_items_schema: true }, source_rev: 2, drift: 'in_sync', published_at: NOW + 2, published_rev: 2, saved_at: NOW + 2, saved_by: null }, 'EMU-CFG-READ (a publish of an unchanged revision keeps the projection, and its time)');
  assert.deepStrictEqual((await AUDIT.proofDoc(fs, keys[0]).get()).data(), { state: 'proof', prior_rev: null, new_rev: 1 }, 'EMU-CFG-PROOF: the companion document, written with the source');
  assert.deepStrictEqual(Object.values(await val(`restaurants/${rid}/platform_config/audit_keys`)), [{ prior_rev: 2, new_rev: 2 }], 'EMU-CFG-PUBLISH-PROOF: the publish proof is IN the projection node, stamped by the generator\'s own transaction');
  ok('config init / section / stale / publish through the real Firestore transaction, each with its companion proof');

  const tok = (await branch()).draft_token;
  assert.deepStrictEqual(await call('adminMaterialize', { rid, draft_token: tok, location: LOC }, NOW + 5), { status: 200, body: { ok: true, rid, state: 'staged', outcome: 'committed' } }, 'EMU-MAT');
  const matKey = keys[keys.length - 1];
  assert.deepStrictEqual(await val(`restaurants/${rid}/audit_keys`), { [matKey]: { new_rev: 1 } }, 'EMU-MAT-PROOF: beside the identity (a null prior revision is not stored)');
  const later = (await val(`restaurants/${rid}/identity/active_changed_at`)) + 11 * 60 * 1000;
  assert.deepStrictEqual(await call('adminSetLocation', { rid, expected_version: 1, location: { address_line: 'Avenida 2' } }, later), { status: 200, body: { ok: true, rid, version: 2, outcome: 'committed' } }, 'EMU-LOC');
  const locKey = keys[keys.length - 1];
  assert.deepStrictEqual(await val(`restaurants/${rid}/identity/audit_keys`), { [locKey]: { prior_rev: 1, new_rev: 2 } }, 'EMU-LOC-PROOF: in the identity write');
  assert.deepStrictEqual(await val(`admin_audit/${AUDIT.monthOf(later)}/${locKey}`), { actor_uid: 'tbEmuAdmin2', op: 'adminSetLocation', target: { rid, brand_id: 'tb_emua' }, at: later, outcome: 'committed', prior_rev: 1, new_rev: 2, summary: { fields: ['address_line'], expected_version: 1 } }, 'EMU-LOC-RECORD');
  assert.strictEqual(await val('admin_audit_outbox'), null, 'EMU-OUTBOX: every row closed by its own wrapper');
  ok('materialize and set-location through the real RTDB transactions: proof in the same write, one record, no outbox row');

  // ── the sweep's queries on the real SDK: only rows older than two minutes, oldest first, at most the batch ──
  const base = NOW + 1000;
  for (let i = 0; i < 4; i++) await AUDIT.openIntent(db, { key: `row${String(i).padStart(17, '0')}`, actorUid: 'tbEmuAdmin2', op: 'adminPublishConfig', target: { rid }, summary: { expected_rev: 2 }, store: 'firestore', targetPath: 'admin_audit_proofs', at: base + (3 - i) * 10 });   // key order is the REVERSE of time order
  const young = await AUDIT.sweepAudit({ db, fs, now: () => base + 15 + AUDIT.SWEEP_AFTER_MS });   // rows at base and base+10 are due; base+20 / +30 are not
  assert.deepStrictEqual(young, { finished: 2, pruned: 0 }, 'EMU-SWEEP-AGE');
  assert.deepStrictEqual(Object.keys(await val('admin_audit_outbox')).sort(), ['row00000000000000000', 'row00000000000000001'], 'EMU-SWEEP-AGE: the two newest rows wait (by `at`, not by key)');
  assert.deepStrictEqual([(await AUDIT.proofDoc(fs, 'row00000000000000003').get()).data(), (await val(`admin_audit/${month}/row00000000000000003`)).outcome], [{ state: 'void' }, 'refused:not_committed'], 'EMU-SWEEP-VOID-FS: a never-run attempt is voided in Firestore, then recorded');
  await assert.rejects(SRC.mergePlatformSection(fs, rid, 'ready_time', READY, { expectedVersion: 2, by: 'sherpa-admin', now: Date.now(), audit: { ref: AUDIT.proofDoc(fs, 'row00000000000000003') } }), (e) => e.code === 'audit_voided', 'EMU-VOID-FS: the real Firestore transaction refuses a voided key');
  assert.strictEqual((await SRC.readPlatformSource(fs, rid)).version, 2, 'EMU-VOID-FS: nothing written');
  ok('the sweep on the real SDK: due rows only, by time; a Firestore void refuses the stalled save');

  // ── the void / proof competition inside a real RTDB transaction ──
  const c2 = await S.createBrandWithDraft(db, { brandId: 'tb_emub', brandName: 'Emu B', input: draftIn('tb_emub'), opId: 'op_emub', callerUid: 'tbEmuAdmin2', now: NOW });
  assert.ok(c2.ok, `create b: ${JSON.stringify(c2)}`);
  const rid2 = c2.rid; const vKey = 'void0000000000000001';
  await AUDIT.openIntent(db, { key: vKey, actorUid: 'tbEmuAdmin2', op: 'adminMaterialize', target: { rid: rid2, brand_id: 'tb_emub' }, summary: { fields: ['hub'] }, store: 'rtdb', targetPath: `restaurants/${rid2}`, at: NOW });
  assert.deepStrictEqual(await AUDIT.sweepAudit({ db, fs, now: () => NOW + AUDIT.SWEEP_AFTER_MS }), { finished: 1, pruned: 0 }, 'EMU-SWEEP-VOID-RTDB');
  assert.strictEqual(await val(`restaurants/${rid2}/audit_keys/${vKey}`), 'void', 'EMU-SWEEP-VOID-RTDB: the void on the draft\'s node (an uncached node: the transaction re-ran on the server value)');
  const P = require('../branches/branch-ops');
  const tok2 = P.draftToken(await val(`restaurants/${rid2}/draft`));
  assert.deepStrictEqual(await S.materializeBranch(db, { rid: rid2, location: LOC, token: tok2, now: Date.now(), proof: AUDIT.proofFor(vKey, month) }), { ok: false, error: 'audit_voided' }, 'EMU-VOID-RTDB: the writer refuses the voided attempt');
  assert.deepStrictEqual([await val(`restaurants/${rid2}/identity`), await val(`brands/tb_emub/locations/${rid2}`), await val('brand_ops/tb_emub')], [null, 'staged', null], 'EMU-VOID-RTDB: no identity written (a new brand\'s first branch is listed staged from its creation), the lock released');
  // the other order: the proof first, then the sweep
  const pKey = 'proof000000000000001';
  await AUDIT.openIntent(db, { key: pKey, actorUid: 'tbEmuAdmin2', op: 'adminMaterialize', target: { rid: rid2, brand_id: 'tb_emub' }, summary: { fields: ['hub'] }, store: 'rtdb', targetPath: `restaurants/${rid2}`, at: NOW });
  assert.deepStrictEqual(await S.materializeBranch(db, { rid: rid2, location: LOC, token: tok2, now: Date.now(), proof: AUDIT.proofFor(pKey, month) }), { ok: true, rid: rid2, state: 'staged' }, 'EMU-PROOF-RTDB: a fresh key materializes');
  assert.deepStrictEqual(await AUDIT.sweepAudit({ db, fs, now: () => NOW + AUDIT.SWEEP_AFTER_MS }), { finished: 1, pruned: 0 }, 'EMU-PROOF-RTDB');
  assert.deepStrictEqual([await val(`restaurants/${rid2}/audit_keys/${pKey}`), (await val(`admin_audit/${month}/${pKey}`)).outcome], [{ new_rev: 1 }, 'committed'], 'EMU-PROOF-RTDB: the sweep found the proof — committed, never voided');
  ok('void-then-write refuses, write-then-sweep records committed — inside real RTDB transactions');

  // ── the prune: 24 h after the record, proofs and voids go; the identity keeps its version ──
  const idBefore = await val(`restaurants/${rid}/identity`);
  const pr = await AUDIT.sweepAudit({ db, fs, now: () => later + AUDIT.PRUNE_AFTER_MS + AUDIT.SWEEP_AFTER_MS });
  assert.ok(pr.pruned >= 6, `EMU-PRUNE: ${JSON.stringify(pr)}`);
  // the two rows that pass itself finished are pruned a day after THEIR record (done_at), by the next pass
  const pr2 = await AUDIT.sweepAudit({ db, fs, now: () => later + 2 * AUDIT.PRUNE_AFTER_MS + AUDIT.SWEEP_AFTER_MS });
  assert.deepStrictEqual(pr2, { finished: 0, pruned: 2 }, `EMU-PRUNE-DONE-AT: ${JSON.stringify(pr2)}`);
  const idAfter = await val(`restaurants/${rid}/identity`);
  assert.deepStrictEqual([idAfter.version, idAfter.audit_keys, { ...idBefore, audit_keys: undefined }], [idBefore.version, undefined, { ...idAfter, audit_keys: undefined }], 'EMU-PRUNE: the identity minus its proof, same version');
  assert.deepStrictEqual([await val(`restaurants/${rid}/audit_keys`), await val(`restaurants/${rid2}/audit_keys`), (await AUDIT.proofDoc(fs, keys[0]).get()).exists, await val('admin_audit_done')], [null, null, false, null], 'EMU-PRUNE: every proof and void gone, the prune list empty');
  assert.strictEqual((await val(`admin_audit/${month}/${keys[0]}`)).outcome, 'committed', 'EMU-PRUNE: the records stay');
  assert.strictEqual(await val(`restaurants/${rid}/platform_config/audit_keys`), null, 'EMU-PRUNE: the projection node carries no audit key either');
  ok('the prune removes proofs and voids from RTDB and Firestore; records stay');

  // ── the publish fence on the real SDK (Codex #643 P2): a void lands on an ABSENT projection node and is read inside the generator's transaction ──
  const G = require('../platform-config/generate');
  const fKey = 'fence000000000000001'; const projPath = `restaurants/${rid2}/platform_config`; const now0 = later + 3 * AUDIT.PRUNE_AFTER_MS;
  await AUDIT.openIntent(db, { key: fKey, actorUid: 'tbEmuAdmin2', op: 'adminPublishConfig', target: { rid: rid2, brand_id: 'tb_emub' }, summary: { expected_rev: 1 }, store: 'rtdb', targetPath: projPath, fenceAbsent: true, at: now0 });
  assert.deepStrictEqual(await AUDIT.sweepAudit({ db, fs, now: () => now0 + AUDIT.SWEEP_AFTER_MS }), { finished: 1, pruned: 0 }, 'EMU-FENCE-ABSENT');
  assert.deepStrictEqual(await val(projPath), { audit_keys: { [fKey]: 'void' } }, 'EMU-FENCE-ABSENT: the void is the node\'s only content');
  await SRC.writePlatformSource(fs, rid2, { whatsapp_copy: COPY, rewards: null, ready_time: READY }, { expectedVersion: null, by: 'sherpa-admin', now: now0 });
  assert.deepStrictEqual([(await G.generatePlatformConfig({ fs, db, now: now0, proof: AUDIT.proofFor(fKey, AUDIT.monthOf(now0)) }, rid2)).outcome, await val(projPath)], ['voided', { audit_keys: { [fKey]: 'void' } }], 'EMU-FENCE-ABSENT: the voided attempt projects NOTHING');
  assert.deepStrictEqual([(await G.generatePlatformConfig({ fs, db, now: now0 }, rid2)).outcome, await val(`${projPath}/source_version`), await val(`${projPath}/audit_keys/${fKey}`)], ['written', 1, 'void'], 'EMU-FENCE-ABSENT: another generation writes over it as over nothing and keeps the void');
  assert.deepStrictEqual([await AUDIT.sweepAudit({ db, fs, now: () => now0 + AUDIT.SWEEP_AFTER_MS + AUDIT.PRUNE_AFTER_MS }), await val(`${projPath}/audit_keys`), await val(`${projPath}/source_version`)], [{ finished: 0, pruned: 1 }, null, 1], 'EMU-FENCE-ABSENT: pruned, the projection stays');
  ok('a publish void on an absent projection node fences the generator inside its real transaction');

  // ── G6 S3 on the real SDK: the rename of a branch and of a brand, each ONE audited op whose proof is written by the writer's own
  // transaction; a brand name checked and written by ONE real transaction on `brands` (no name store) ──
  const tR = now0 + 4 * AUDIT.PRUNE_AFTER_MS;
  const id0 = await val(`restaurants/${rid}/identity`); const gen0 = (await val('brands/tb_emua/projection_gen')) || 0;
  const rb = await call('adminRename', { kind: 'branch', id: rid, name: 'Plaza Emu', expected: id0.version, op_id: 'op-emu-branch-01' }, tR + 1);
  const kb = keys[keys.length - 1]; const id1 = await val(`restaurants/${rid}/identity`);
  assert.deepStrictEqual([rb, id1.location_name, id1.version, id1.audit_keys[kb], await val('brand_ops/tb_emua')],
    [{ status: 200, body: { ok: true, kind: 'branch', id: rid, version: id0.version + 1, outcome: 'committed' } }, 'Plaza Emu', id0.version + 1, { prior_rev: id0.version, new_rev: id0.version + 1 }, null], 'EMU-REN-BRANCH: name + version + proof in one real transaction, the lock released');
  assert.deepStrictEqual([(await call('adminRename', { kind: 'branch', id: rid, name: 'Plaza Emu', expected: id0.version, op_id: 'op-emu-branch-01' }, tR + 2)).body.version, (await val(`restaurants/${rid}/identity/version`))], [id0.version + 1, id0.version + 1], 'EMU-REN-REPLAY: the same op again answers the same version and writes nothing');
  const rB = await call('adminRename', { kind: 'brand', id: 'tb_emua', name: 'Emu Uno', expected: gen0, op_id: 'op-emu-brand-01' }, tR + 3);
  const kB = keys[keys.length - 1]; const br = await val('brands/tb_emua'); const id2 = await val(`restaurants/${rid}/identity`);
  assert.deepStrictEqual([rB, br.name, br.projection_gen, br.audit_keys[kB], id2.name, id2.version, [await val('brand_names'), await val('brand_names_meta'), await val('brand_branch_names')]],
    [{ status: 200, body: { ok: true, kind: 'brand', id: 'tb_emua', generation: gen0 + 1, outcome: 'committed' } }, 'Emu Uno', gen0 + 1, { prior_rev: gen0, new_rev: gen0 + 1 }, 'Emu Uno', id1.version + 1, [null, null, null]], 'EMU-REN-BRAND: the brand and its identity (version + 1); no name store is written');
  const taken = await call('adminRename', { kind: 'brand', id: 'tb_emub', name: 'EMU UNO', expected: (await val('brands/tb_emub/projection_gen')) || 0, op_id: 'op-emu-brand-02' }, tR + 4);
  assert.deepStrictEqual([taken, await val('brand_ops')], [{ status: 409, body: { error: 'name_taken' } }, null], 'EMU-REN-BRAND-TAKEN: another brand\'s name is refused inside the real transaction on `brands`, the lock released');
  assert.deepStrictEqual([(await val(`admin_audit/${AUDIT.monthOf(tR + 1)}/${kb}`)).outcome, (await val(`admin_audit/${AUDIT.monthOf(tR + 3)}/${kB}`)).outcome], ['committed', 'committed'], 'EMU-REN-AUDIT: both renames are recorded committed');
  ok('rename of a branch and of a brand on the real SDK: proof in the writer\'s transaction, replay, a taken brand name refused');

  // ── G6 S4 on the real SDK: a new brand + its owner invite as ONE resumable op — the receipt and its proof created by a REAL
  // transaction on an uncached node, the catalog by a REAL Firestore transaction, the invite's proof by the roster's own transaction ──
  const OWN = require('../admin/owner-writes'); const INV = require('../access/invites'); const BCAT = require('../catalog/brand-catalog');
  const OEP = Object.fromEntries(Object.values(OWN.ENDPOINTS).map((e) => [e.name, adminEndpoint(e)]));
  let minted = 0; const randomToken = () => `emuinvite${String(++minted).padStart(4, '0')}AAAAAAAAAAAAAAA`;
  const ocall = (name, body, at) => OEP[name]({ db, fs, verifyIdToken, now: () => at, newAuditKey, randomToken }, req(body));
  await db.ref('platform_config/membership_writes_enabled').set(true);
  const tC = tR + 100; const MAIL = 'duena@emu.hn';
  const CBODY = { op_id: 'op-emu-create-01', name: 'Emu Nueva', first_branch: { location_name: 'Centro', phone: '+50499990000', hours: H7, prep_default_min: 20 }, owner: { name: 'Dueña Emu', email: MAIL } };
  const cr = await ocall('adminCreateBrand', CBODY, tC); const kC = keys[keys.length - 1];
  assert.deepStrictEqual([cr.status, cr.body.brand_id, cr.body.rid, cr.body.invite, cr.body.outcome], [200, 'emu_nueva', 'emu_nueva_centro', { invite_id: 'emuinvite0001AAAAAAAAAAAAAAA', invite_rev: 1 }, 'committed'], `EMU-CREATE: ${JSON.stringify(cr.body)}`);
  const rcpt = await val('admin_ops/op-emu-create-01');
  assert.deepStrictEqual([rcpt.kind, rcpt.brand_id, rcpt.result, rcpt.audit_keys[kC], rcpt.proof_key, Object.keys(rcpt).sort()], ['create_brand', 'emu_nueva', { rid: 'emu_nueva_centro' }, { new_rev: 1 }, kC, ['at', 'audit_keys', 'brand_id', 'kind', 'payload_hash', 'proof_key', 'result']], 'EMU-CREATE-RECEIPT: the receipt and its proof, as stored (a null prior revision is omitted; no name, email or invite id)');
  assert.deepStrictEqual([(await val('brands/emu_nueva')).activation.state, (await val('brand_members/emu_nueva')).owner_invite.seq, (await BCAT.parentRefOf(fs, 'emu_nueva').get()).data().catalog, (await val(`admin_audit/${AUDIT.monthOf(tC)}/${kC}`)).outcome, await val('public/brands/emu_nueva')],
    ['off', 1, { kind: 'brand', brand_id: 'emu_nueva' }, 'committed', null], 'EMU-CREATE: born OFF, the invite at revision 1, the catalog in Firestore, recorded committed, nothing published');
  const cr2 = await ocall('adminCreateBrand', CBODY, tC + 1);
  assert.deepStrictEqual([cr2.status, cr2.body, Object.keys(await val('member_invites')).filter((i) => i.startsWith('emuinvite')).length], [200, cr.body, 1], 'EMU-CREATE-REPLAY: the same op answers the same and mints nothing');
  assert.deepStrictEqual((await ocall('adminCreateBrand', { ...CBODY, owner: { name: 'Dueña Emu', email: 'otra@emu.hn' } }, tC + 2)).body, { error: 'op_conflict' }, 'EMU-CREATE-CONFLICT');
  assert.deepStrictEqual((await ocall('adminCreateBrand', { ...CBODY, op_id: 'op-emu-create-02', name: 'EMU nueva' }, tC + 3)).body, { error: 'name_taken' }, 'EMU-CREATE-NAME');
  assert.strictEqual(await val('admin_ops/op-emu-create-02'), null, 'a refused name leaves no receipt');
  const sm = await ocall('adminMarkOwnerInviteSent', { brand_id: 'emu_nueva', invite_rev: 1, ok: true }, tC + 4); const kS = keys[keys.length - 1];
  assert.deepStrictEqual([sm.body, (await val('brand_members/emu_nueva/audit_keys'))[kS]], [{ ok: true, brand_id: 'emu_nueva', invite_rev: 2 }, { prior_rev: 1, new_rev: 2 }], 'EMU-SENT: the mark and its proof in the roster\'s real transaction');
  const rs = await ocall('adminResendOwnerInvite', { brand_id: 'emu_nueva', invite_rev: 2 }, tC + 5);
  assert.deepStrictEqual([rs.status, rs.body.invite, rs.body.owner], [200, { invite_id: 'emuinvite0002AAAAAAAAAAAAAAA', invite_rev: 3 }, { name: 'Dueña Emu', email: MAIL }], `EMU-RESEND: ${JSON.stringify(rs.body)}`);
  assert.deepStrictEqual((await ocall('adminResendOwnerInvite', { brand_id: 'emu_nueva', invite_rev: 2 }, tC + 6)).body, { error: 'stale' }, 'EMU-RESEND-STALE');
  const who = (uid) => ({ uid, token: { email: MAIL, email_verified: true } }); const ideps = { db, now: () => tC + 7 };
  assert.deepStrictEqual([await INV.acceptInvite(ideps, who('emuOwnerA1'), cr.body.invite.invite_id), await INV.acceptInvite(ideps, who('emuOwnerA1'), rs.body.invite.invite_id), Object.keys(await val('brand_members/emu_nueva/owners')), await val('member_of/emuOwnerA1/brands/emu_nueva')],
    [{ ok: false, code: 'superseded' }, { ok: true, outcome: 'granted' }, ['emuOwnerA1'], 'owner'], 'EMU-ACCEPT: the old link is dead; the current one makes the verified recipient the owner');
  assert.deepStrictEqual([(await call('adminGetBrand', { brand_id: 'emu_nueva' }, tC + 8)).body.owner_invite, (await ocall('adminResendOwnerInvite', { brand_id: 'emu_nueva', invite_rev: 4 }, tC + 9)).body],
    [{ name: 'Dueña Emu', email_masked: 'd•••@emu.hn', status: 'accepted', sent_at: null, accepted_at: tC + 7, invite_rev: 4 }, { error: 'already_accepted' }], 'EMU-READ: the detail shows it accepted; no resend after that');
  ok('a new brand + its owner invite on the real SDK: receipt + proof, catalog, replay, conflict, name, sent mark, resend, acceptance');

  // ── G6 S4 fold (Codex #903 P1): a brand id freed by deleting its first draft is RETIRED on the real database ──
  const RBODY = { op_id: 'op-emu-retire-01', name: 'Emu Borrada', first_branch: { location_name: 'Centro', phone: '+50499990000', hours: H7, prep_default_min: 20 }, owner: { name: 'Dueño Uno', email: 'uno@emu.hn' } };
  const r1 = await ocall('adminCreateBrand', RBODY, tC + 20);
  assert.deepStrictEqual([r1.status, r1.body.brand_id, r1.body.rid], [200, 'emu_borrada', 'emu_borrada_centro'], `EMU-RETIRE premise (${JSON.stringify(r1.body)})`);
  // B13 S5b: a draft delete never closes a brand; the brand goes through the REAL brand delete (the store op + its real effects, on the real stores)
  assert.deepStrictEqual(await S.deleteBranchDraft(db, { rid: r1.body.rid, brandId: 'emu_borrada', now: tC + 21 }), { ok: false, error: 'brand_last_draft' }, 'EMU-RETIRE: the draft delete refuses the brand\'s one draft');
  const delFx = require('../branches/brand-delete-effects').effectsOf({ db, fs, adminAuth: { updateUser: async () => ({}), revokeRefreshTokens: async () => {} } });
  assert.deepStrictEqual(await S.deleteBrand(db, { brandId: 'emu_borrada', now: tC + 21, fx: delFx }), { ok: true, brand_id: 'emu_borrada' }, 'EMU-RETIRE: the real brand delete');
  assert.deepStrictEqual([await val('brands/emu_borrada'), await val('id_claims/emu_borrada'), await val('id_claims/emu_borrada_centro'), await val('brand_members/emu_borrada/_closed'), await val('public/brands/emu_borrada/deleted'), (await fs.doc('restaurants/emu_borrada/meta/source').get()).data().state],
    [null, { kind: 'brand', brand_id: 'emu_borrada', retired: true, at: tC + 21 }, { kind: 'location', brand_id: 'emu_borrada', retired: true, at: tC + 21 }, true, true, 'closed'], 'EMU-RETIRE: the brand id and its rid are retired (no op owns them); the roster, the listing and the catalog are their tombstones');
  assert.deepStrictEqual(await require('../branches/id-claims').claimId(db, 'emu_borrada', { kind: 'brand', brand_id: 'emu_borrada', op_id: 'op-emu-retire-01' }, { inc: 'x1' }), { ok: false, error: 'id_taken' }, 'EMU-RETIRE: not even its old op can claim a retired id');
  const r2 = await ocall('adminCreateBrand', { ...RBODY, op_id: 'op-emu-retire-02', owner: { name: 'Dueña Dos', email: 'dos@emu.hn' } }, tC + 22);
  assert.deepStrictEqual([r2.status, r2.body.brand_id, r2.body.invite.invite_id !== r1.body.invite.invite_id, await val(`member_invites/${r2.body.invite.invite_id}/email`)], [200, 'emu_borrada_2', true, 'dos@emu.hn'], `EMU-RETIRE: the same name gets a NEW id and its own invite (${JSON.stringify(r2.body)})`);
  assert.deepStrictEqual([(await INV.acceptInvite({ db, now: () => tC + 23 }, { uid: 'tbEmuOwnerOld', token: { email: 'uno@emu.hn', email_verified: true } }, r1.body.invite.invite_id)).ok, await val('brand_members/emu_borrada_2/owners')], [false, null], 'EMU-RETIRE: the deleted brand\'s link grants nothing');
  ok('a brand id freed by the brand delete is retired: the same name gets a new id, the old link grants nothing');

  // ── Codex #908: the sweep MARKS the create's proof it settles, in its own real transaction on the receipt ──
  const createSpec = OWN.ENDPOINTS.adminCreateBrand;
  const dying = adminEndpoint({ ...createSpec, core: async (ctx, args) => { await createSpec.core(ctx, args); throw new Error('the worker died before answering (test)'); } });   // the REAL core, then no answer: the row is left to the sweep
  const MBODY = { ...CBODY, op_id: 'op-emu-mark-01', name: 'Emu Marcada', owner: { name: 'Dueña Tres', email: 'tres@emu.hn' } };
  const tM = tC + 40; const errM = console.error; console.error = () => {};
  let dm; try { dm = await dying({ db, fs, verifyIdToken, now: () => tM, newAuditKey, randomToken }, req(MBODY)); } finally { console.error = errM; }
  const kM = keys[keys.length - 1];
  assert.deepStrictEqual([dm.status, (await val('admin_ops/op-emu-mark-01')).audit_keys, isObjM(await val(`admin_audit_outbox/${kM}`)), (await val(`admin_audit_outbox/${kM}`)).mark_settled], [503, { [kM]: { new_rev: 1 } }, true, true], 'EMU-MARK premise: created, unanswered, the row waits with its mark_settled flag');
  await AUDIT.sweepAudit({ db, fs, now: () => tM + AUDIT.SWEEP_AFTER_MS });
  assert.deepStrictEqual([(await val('admin_ops/op-emu-mark-01')).audit_keys, (await val(`admin_audit/${AUDIT.monthOf(tM)}/${kM}`)).outcome, await val(`admin_audit_outbox/${kM}`)], [{ [kM]: { new_rev: 1, settled: true } }, 'committed', null], 'EMU-MARK: the sweep recorded the create committed and marked its proof settled, in one real transaction');
  const rm = await ocall('adminCreateBrand', MBODY, tM + AUDIT.SWEEP_AFTER_MS + 1); const kM2 = keys[keys.length - 1];
  assert.deepStrictEqual([rm.status, rm.body.brand_id, Object.keys((await val('admin_ops/op-emu-mark-01')).audit_keys), (await val(`admin_audit/${AUDIT.monthOf(tM + AUDIT.SWEEP_AFTER_MS + 1)}/${kM2}`)).outcome], [200, 'emu_marcada', [kM], 'refused:replayed'], `EMU-MARK: the retry answers the same brand under the settled proof — no second proof (${JSON.stringify(rm.body)})`);
  ok('the sweep marks the proof of a create it settles; the retry stamps no second proof');

  // ── 5f push limits (PLAN-5f-push-limits-server r1): the platform setting's read / save on the REAL transaction ─────────────
  // what the in-memory handle cannot prove: the first save on a node the SDK has never cached, the sweep's void as that node's
  // only content, and the version a total-damage repair gets.
  const PUSHW = require('../admin/push-writes'); const PP = require('../marketing/push-policy');
  const PEP = Object.fromEntries(Object.values(PUSHW.ENDPOINTS).map((e) => [e.name, adminEndpoint(e)]));
  const pcall = (name, body, at) => PEP[name]({ db, fs, verifyIdToken, now: () => at, newAuditKey }, req(body));
  const POL = { promo_daily_max: 2, promo_weekly_max: 5, quiet_from: 1260, quiet_to: 480 };
  const tP = Date.now() + 10 * 60 * 1000;   // after every row above
  assert.deepStrictEqual([await val(PP.PATH), (await pcall('adminGetPushPolicy', {}, tP)).body.state], [null, 'default'], 'EMU-PUSH: premise — never saved ⇒ the defaults');
  const vP = newAuditKey();
  await AUDIT.openIntent(db, { key: vP, actorUid: 'tbEmuAdmin2', op: 'adminSetPushPolicy', target: { platform: true }, summary: { repair: false, expected_version: 0 }, store: 'rtdb', targetPath: PP.PATH, at: tP, fenceAbsent: true });
  await AUDIT.sweepAudit({ db, fs, now: () => tP + AUDIT.SWEEP_AFTER_MS + 1 });   // an attempt that never wrote: closed on the absent node
  assert.deepStrictEqual([await val(PP.PATH), (await val(`admin_audit/${AUDIT.monthOf(tP)}/${vP}`)).target, (await pcall('adminGetPushPolicy', {}, tP + 1)).body.state, await PP.readPushPolicy(db)],
    [{ audit_keys: { [vP]: 'void' } }, { platform: true }, 'default', { ...PP.DEFAULTS }], 'EMU-PUSH: the sweep\'s mark alone still reads as the defaults, for the admin and for the sender');
  const tS = tP + AUDIT.SWEEP_AFTER_MS + 10;
  const s1 = await pcall('adminSetPushPolicy', { expected_version: 0, policy: POL }, tS); const kPush = keys[keys.length - 1];
  const stored = await val(PP.PATH);
  assert.deepStrictEqual([s1.status, s1.body.version, s1.body.policy, stored.v, stored.by, stored.at, stored.audit_keys[kPush], (await val(`admin_audit/${AUDIT.monthOf(tS)}/${kPush}`)).outcome],
    [200, tS, POL, tS, 'sherpa-admin', tS, { prior_rev: 0, new_rev: tS }, 'committed'], `EMU-PUSH: the first save ⇒ the commit time as its version, with its proof: ${JSON.stringify(s1.body)}`);
  const s2 = await pcall('adminSetPushPolicy', { expected_version: 0, policy: POL }, tS + 1);
  assert.deepStrictEqual([s2.status, s2.body.error, s2.body.current.version, (await val(PP.PATH)).v], [409, 'stale', tS, tS], 'EMU-PUSH: the same save again ⇒ stale, nothing written');
  await db.ref(PP.PATH).set('garbage');
  const blind = await pcall('adminSetPushPolicy', { expected_version: 1, policy: POL }, tS + 2);
  const rep = await pcall('adminSetPushPolicy', { expected_version: 'damaged', policy: POL }, tS + 3);
  const tab = await pcall('adminSetPushPolicy', { expected_version: 1, policy: { ...POL, promo_daily_max: 0 } }, tS + 4);
  assert.deepStrictEqual([blind.status, blind.body.error, rep.status, rep.body.version, tab.status, tab.body.error, (await val(PP.PATH)).v, (await val(PP.PATH)).promo_daily_max],
    [409, 'damaged', 200, tS + 3, 409, 'stale', tS + 3, 2], 'EMU-PUSH: total damage — a version number never overwrites it; the repair takes the commit time as its version; the tab that read version 1 is stale');
  ok('push limits: the sweep\'s mark reads as the defaults; first save, stale repeat, and a total-damage repair on the real transaction');

  console.log(`\nadmin-writes (emulator): OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
