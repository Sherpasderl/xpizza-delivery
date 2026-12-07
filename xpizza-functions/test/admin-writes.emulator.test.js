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
const { runBrandsAdmin } = require('../brands/brands-admin-core');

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
  // transaction; the brand-name reservation and the one-time seed ──
  const tR = now0 + 4 * AUDIT.PRUNE_AFTER_MS;
  const id0 = await val(`restaurants/${rid}/identity`); const gen0 = (await val('brands/tb_emua/projection_gen')) || 0;
  // (the world ran the name seed with the id seed, before its first create — the runbook's order; here it is run AGAIN: idempotent)
  const seedOut = [];
  assert.strictEqual(await runBrandsAdmin({ rtdb: db, op: 'seed-names', apply: true, nowMs: tR, log: (l) => seedOut.push(l) }), 0, `EMU-REN-SEED: ${seedOut.join(' ')}`);
  assert.deepStrictEqual([Object.keys(await val('brand_names')).length, (await val('brand_names_meta/seeded')) !== null, (await val(`brand_names/emu_a/inc`)) === (await val('id_claims/tb_emua/inc'))], [2, true, true], 'EMU-REN-SEED: both brands hold their name (reserved by their creation, under the incarnation of their id claim), the marker stands');
  const rb = await call('adminRename', { kind: 'branch', id: rid, name: 'Plaza Emu', expected: id0.version, op_id: 'op-emu-branch-01' }, tR + 1);
  const kb = keys[keys.length - 1]; const id1 = await val(`restaurants/${rid}/identity`);
  assert.deepStrictEqual([rb, id1.location_name, id1.version, id1.audit_keys[kb], await val('brand_ops/tb_emua')],
    [{ status: 200, body: { ok: true, kind: 'branch', id: rid, version: id0.version + 1, outcome: 'committed' } }, 'Plaza Emu', id0.version + 1, { prior_rev: id0.version, new_rev: id0.version + 1 }, null], 'EMU-REN-BRANCH: name + version + proof in one real transaction, the lock released');
  assert.deepStrictEqual([(await call('adminRename', { kind: 'branch', id: rid, name: 'Plaza Emu', expected: id0.version, op_id: 'op-emu-branch-01' }, tR + 2)).body.version, (await val(`restaurants/${rid}/identity/version`))], [id0.version + 1, id0.version + 1], 'EMU-REN-REPLAY: the same op again answers the same version and writes nothing');
  const rB = await call('adminRename', { kind: 'brand', id: 'tb_emua', name: 'Emu Uno', expected: gen0, op_id: 'op-emu-brand-01' }, tR + 3);
  const kB = keys[keys.length - 1]; const br = await val('brands/tb_emua'); const id2 = await val(`restaurants/${rid}/identity`);
  assert.deepStrictEqual([rB, br.name, br.projection_gen, br.audit_keys[kB], id2.name, id2.version, Object.values(await val('brand_names')).filter((v) => v.brand_id === 'tb_emua').length],
    [{ status: 200, body: { ok: true, kind: 'brand', id: 'tb_emua', generation: gen0 + 1, outcome: 'committed' } }, 'Emu Uno', gen0 + 1, { prior_rev: gen0, new_rev: gen0 + 1 }, 'Emu Uno', id1.version + 1, 1], 'EMU-REN-BRAND: the brand, its identity (version + 1) and ONE name reservation (the old key released)');
  assert.deepStrictEqual([(await val(`admin_audit/${AUDIT.monthOf(tR + 1)}/${kb}`)).outcome, (await val(`admin_audit/${AUDIT.monthOf(tR + 3)}/${kB}`)).outcome], ['committed', 'committed'], 'EMU-REN-AUDIT: both renames are recorded committed');
  ok('rename of a branch and of a brand on the real SDK: proof in the writer\'s transaction, replay, seed gate, one reservation');

  console.log(`\nadmin-writes (emulator): OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
