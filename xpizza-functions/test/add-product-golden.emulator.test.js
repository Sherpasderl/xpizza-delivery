'use strict';
// 1D add-product PHASE A §7 — "a price-only edit or publish behaves exactly as today": REAL-HANDLER GOLDENS, before vs
// after (part of `npm run test:add-product`). Status + normalized body + every Firestore call (method + path, through
// transactions and batches), for today's inputs on both brands and every tier.
//   AP_GOLDEN_CAPTURE=1 in a checkout of the BASE (37dcf43) writes test/add-product-base.golden.json; the candidate
//   compares against it. The SAME file runs on both: the base cores simply ignore the add-product dependencies.
// PERMITTED DIFFERENCES (plan §0.6, declared, and the ONLY ones accepted):
//   • editCatalog's body gains `source` (the canonical saved draft); its active-catalog reads move BEFORE the write
//     (compared as a multiset, so a reorder of the same reads is no difference);
//   • publishEdited additionally reads the active pointer + version after the flip (the KDS manifest sync);
//   • getEditableCatalog's body gains `renderedCategories` + `restaurantName`, and it reads the active version (the
//     draft assessment); an invalid stored draft's 503 gains `draft_unpublishable` + `sourceUpdateTime`.
//   • (PB-3) getEditableCatalog's body gains `groupAuthoring` (the platform switch, ON since the PB-3 flip) + `choiceBadges` (the
//     brand's renderer contract); both are code-derived, no read;
//   • (codex PB-1 r3 P2-2) a successful publish whose candidate has a dish↔extra key overlap (x_pizza's existing Pepperoni /
//     Prosciutto) reads exactly those keys' docs in the active version to prove the overlap is not new;
//   • (S0/S1a) getEditableCatalog's source echoes the restaurant's server-owned key_mode: asserted equal to its stored mode, then dropped;
//   • (PLAN 4 GATED G1) getEditableCatalog's source records + structure carry the REVIEWED data file's rows (reward_icon /
//     extras_policy / badge_priority): each value asserted equal to its row, then dropped;
//   • (reward-groups) getEditableCatalog states `rewardGroups` while the save guard is ON (extrasCatalog + legacy reward pickers):
//     asserted EQUAL to the guard's own derivation over the restaurant's live active build at the call, then dropped; absent when OFF;
//   Anything else — a status, a body field, a write, a missing or extra read of another kind — fails.
require('./_emulator-required')('firestore', 'database');

const assert = require('assert');
const path = require('path');
const fsys = require('fs');
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'add-product-golden-'.padEnd(48, 'x');
const admin = require('firebase-admin');
admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'demo-xpizza', databaseURL: `http://${process.env.FIREBASE_DATABASE_EMULATOR_HOST}?ns=demo-xpizza` });
const realDb = admin.firestore();
const RESERVED_AT = {};   // S2-5 with the switch ON: each brand's reserved names at its getEditableCatalog call (read from the stored docs right after it)
const REWARD_GROUPS_AT = {};   // reward-groups: rewardGroupsOf(the live active build) at each brand's getEditableCatalog call, or ABSENT when the guard is OFF
const SEEDED_MODE = {};   // S0/S1a: the pricing_key_mode each restaurant's profile was seeded with (the declared key_mode drop asserts it)
const rtdb = admin.database();
const CAPTURE = process.env.AP_GOLDEN_CAPTURE === '1';
const GOLDEN = path.join(__dirname, 'add-product-base.golden.json');

const tryReq = (m) => { try { return require(m); } catch (_) { return null; } };
const { editCatalogCore } = require('../catalog/edit-catalog-handler');
const { publishEditedCore } = require('../catalog/publish-edited-handler');
const { getEditableCatalogCore } = require('../catalog/portal-reads');
const { publishVersion, previewVersion } = require('../catalog/catalog-publish');
const { sourceRefOf, canonicalize, encodeUpdateTime } = require('../catalog/source-store');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { getActivePointer, getActiveVersionId } = require('../catalog/catalog-firestore');
const { makeRtdbMirror } = require('../catalog/mirror-rtdb');
const { catalogSnapshot } = require('../catalog/generate-form-bundle');
const { backfillIdentities } = require('../catalog/identity-backfill');
const io = tryReq('../catalog/add-product-io');   // absent on the base — the base cores do not take it

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('add-product-golden: FAILED — exited without completing'); process.exitCode = 1; } });

// ── a RECORDING Firestore: every get / write with its path, through refs, queries, transactions and batches ──
let REC = null;
const rec = (op, p) => { if (REC) REC.push(`${op} ${p}`); };
const pathOf = (x) => (x && typeof x.path === 'string' ? x.path : (x && x._queryOptions ? `query:${x._queryOptions.parentPath ? x._queryOptions.parentPath.relativeName : ''}/${x._queryOptions.collectionId}` : '?'));
function recorded(target, kind) {
  if (!target || (typeof target !== 'object' && typeof target !== 'function')) return target;
  return new Proxy(target, {
    get(t, prop) {
      const v = Reflect.get(t, prop, t);
      if (typeof v !== 'function') return v;
      return (...args) => {
        const unwrap = (a) => (a && a.__real ? a.__real : a);
        const real = args.map(unwrap);
        if (prop === 'get' && kind !== 'tx' && kind !== 'batch') rec('get', pathOf(t));
        if (['set', 'update', 'create', 'delete'].includes(prop) && kind !== 'tx' && kind !== 'batch') rec(prop, pathOf(t));
        if (kind === 'tx' && ['get', 'set', 'update', 'create', 'delete'].includes(prop)) rec(`tx.${prop}`, pathOf(real[0]));
        if (kind === 'batch' && ['set', 'update', 'create', 'delete'].includes(prop)) rec(`batch.${prop}`, pathOf(real[0]));
        if (kind === 'batch' && prop === 'commit') rec('batch.commit', '');
        if (prop === 'runTransaction') {
          rec('runTransaction', '');
          const fn = real[0];
          return v.call(t, (tx) => fn(recorded(tx, 'tx')), ...real.slice(1));
        }
        const out = v.apply(t, real);
        if (out && typeof out.then === 'function') return out;
        if (prop === 'batch') return recorded(out, 'batch');
        if (out && (typeof out.path === 'string' || out._queryOptions)) { const p = recorded(out, 'ref'); return p; }
        return out;
      };
    },
  });
}
const db = recorded(realDb, 'db');

const toPrecondition = (v) => {
  if (typeof v !== 'string') return v;
  const [sec, nanos] = v.split('.');
  if (!/^\d+$/.test(sec || '') || !/^\d+$/.test(nanos || '')) return v;
  return new admin.firestore.Timestamp(Number(sec), Number(nanos));
};
const as = (role) => async () => ({ ok: true, uid: `u_${role}`, role, actor: `${role}@x.hn` });
const addProduct = io ? io.addProductIo({ fs: db, rtdb }) : undefined;
const readActiveBuilt = (rid) => async () => {
  const versionId = await getActiveVersionId(db, rid);
  const p = await previewVersion(db, rid, versionId);
  const extras = {}; for (const e of p.extras) extras[e.key] = e.price;
  return { built: { items: p.items, structure: p.structure, extras }, versionId, extraRecords: p.extras };
};
const readDraft = (rid) => async () => { const s = await sourceRefOf(db, rid).get(); return { source: s.data(), updateTime: encodeUpdateTime(s.updateTime) }; };
const rev = async (rid) => encodeUpdateTime((await sourceRefOf(realDb, rid).get()).updateTime);
const draftOf = async (rid) => (await sourceRefOf(realDb, rid).get()).data();
const save = (rid, source, role, base) => editCatalogCore({ db, authorize: as(role), readActiveBuilt: readActiveBuilt(rid), toPrecondition, addProduct },
  { restaurantId: rid, source, baseSourceUpdateTime: base }, {});
const publish = (rid, token, role, { ack = [], fiscalAck = true } = {}) => publishEditedCore({ db, authorize: as(role), readActiveBuilt: readActiveBuilt(rid), readDraft: readDraft(rid),
  publishVersion, mirror: makeRtdbMirror(rtdb), sourceSha: 'golden', addProduct }, { restaurantId: rid, token, acknowledgedChanges: ack, fiscalAck }, {});
const editable = (rid) => getEditableCatalogCore({ db: rtdb, fsdb: db, authorize: as('owner'), readActiveVersionId: (f, r) => getActiveVersionId(f, r), readActiveBuilt: readActiveBuilt(rid) },
  { method: 'GET', query: { restaurantId: rid } });
const priced = (src, delta) => { const s = JSON.parse(JSON.stringify(src)); s.items[0].price += delta; s.items[0].display.price = s.items[0].price; return s; };

// normalization: per-run ids, times and tokens
const norm = (x) => JSON.parse(JSON.stringify(x === undefined ? null : x)
  .replace(/v-\d{10,}-[0-9a-f]{6,}/g, '<v>').replace(/"\d{9,11}\.\d{1,9}"/g, '"<t>"').replace(/\d{9,11}\.\d{1,9}/g, '<t>')
  .replace(/"token":"[^"]+"/g, '"token":"<token>"').replace(/"sourceHash":"[^"]+"/g, '"sourceHash":"<hash>"')
  .replace(/(lease|lock)[-_][A-Za-z0-9-]{8,}/g, '$1-<id>').replace(/\b[0-9a-f]{40}\b/g, '<sha>').replace(/\/[A-Za-z0-9]{20}(?=[\/"\s]|$)/g, '/<auto>').replace(/\b[0-9a-f]{20}\b/g, '<docid>'));
async function scenario(name, fn) {
  REC = [];
  const r = await fn();
  const calls = REC; REC = null;
  return { name, status: r.status, body: norm(r.body), calls: norm(calls).sort() };
}

async function seedBrand(rid) {
  SEEDED_MODE[rid] = rid === 'la_musa' ? 'id' : 'name'; await realDb.collection('restaurants').doc(rid).set({ name: rid, pricing_key_mode: SEEDED_MODE[rid], active: true, schema_version: 2 });
  await sourceRefOf(realDb, rid).set(canonicalize(buildSourceFromCode(rid)));
  const { input } = require('../tools/publish-version').buildPublishCandidate(rid, { activeVersionId: null }, { source_sha: 'seed' });
  await publishVersion(realDb, rid, input, { expected: { activeVersionId: null }, mirror: makeRtdbMirror(rtdb) });
  await backfillIdentities(realDb, rid, catalogSnapshot(rid), { captured: await getActivePointer(realDb, rid) });
}
const wipe = async () => { for (const c of await realDb.listCollections()) await realDb.recursiveDelete(c); await rtdb.ref().remove(); };

(async () => {
  const out = [];
  for (const rid of ['x_pizza', 'la_musa']) {
    await wipe(); await seedBrand(rid);
    out.push(await scenario(`${rid}: getEditableCatalog (owner)`, () => editable(rid)));
    RESERVED_AT[rid] = await (async () => {   // the stored reserved-key doc ∪ the draft's frozen values, normalized as the server judges them
      const { normalizeName } = require('../catalog/add-product'); const RK = require('../catalog/reserved-keys');
      const src = (await sourceRefOf(realDb, rid).get()).data() || {};
      const frozen = src.frozen_keys && typeof src.frozen_keys === 'object' ? Object.values(src.frozen_keys) : [];
      return [...new Set([...RK.reservedKeySet((await RK.reservedRefOf(realDb, rid).get()).data()).keys(), ...frozen].filter((k) => typeof k === 'string').map(normalizeName))].sort();
    })();
    REWARD_GROUPS_AT[rid] = await (async () => {   // the save guard's own derivation (catalog/choice-compare.js) over the same live read the handler makes
      const CC = require('../catalog/choice-compare');
      if (!CC.rewardGroupGuardOn(require('../catalog/platform-structure').structureCapabilities().extrasCatalog)) return undefined;
      const live = await readActiveBuilt(rid)();
      return CC.rewardGroupsOf({ extras: live.extraRecords, structure: live.built.structure });
    })();
    const s1 = await save(rid, priced(await draftOf(rid), 5), 'owner', await rev(rid));
    out.push({ ...(await scenario(`${rid}: owner price save (replayed for the record)`, async () => save(rid, priced(await draftOf(rid), 1), 'owner', await rev(rid)))) });
    const s2 = await save(rid, priced(await draftOf(rid), 1), 'owner', await rev(rid));
    void s1;
    out.push(await scenario(`${rid}: owner price publish`, () => publish(rid, s2.body.token, 'owner', { ack: s2.body.diff.largeChangeSet })));
    out.push(await scenario(`${rid}: token REPLAY after the publish`, () => publish(rid, s2.body.token, 'owner', { ack: s2.body.diff.largeChangeSet })));
    // G7a A1 (owner 2026-12-12, P2-13 = A): one rule for every restaurant — kitchen staff and dispatchers hold no catalog capability.
    // The token is the owner's (tokens are not role-bound); the staff publish and the dispatcher save are DECLARED differences below.
    const s3 = await save(rid, priced(await draftOf(rid), 1), 'owner', await rev(rid));
    out.push(await scenario(`${rid}: staff price publish`, () => publish(rid, s3.body.token, 'staff', { ack: s3.body.diff.largeChangeSet })));
    // At the base, this publish LANDED wherever no fiscal acknowledgement gated it. The owner lands it here, unrecorded, so
    // every later scenario starts from the same published state as the golden's walk (the difference stays the one declared).
    if (!require('../factura/eligibility').usesPlatformFactura(rid)) {
      const kept = await publish(rid, s3.body.token, 'owner', { ack: s3.body.diff.largeChangeSet });
      assert.strictEqual(kept.status, 200, `${rid}: the owner lands the walk's publish: ${JSON.stringify(kept.body).slice(0, 200)}`);
    }
    const s4 = await save(rid, priced(await draftOf(rid), 1), 'owner', await rev(rid));
    out.push(await scenario(`${rid}: owner publish WITHOUT the fiscal ack`, () => publish(rid, s4.body.token, 'owner', { ack: s4.body.diff.largeChangeSet, fiscalAck: false })));
    const big = await save(rid, priced(await draftOf(rid), 5000), 'owner', await rev(rid));
    out.push(await scenario(`${rid}: a large change, unconfirmed`, () => publish(rid, big.body.token, 'owner', { ack: [] })));
    const stale = await rev(rid);
    await save(rid, priced(await draftOf(rid), 1), 'owner', stale);
    out.push(await scenario(`${rid}: a stale save`, async () => save(rid, priced(await draftOf(rid), 1), 'owner', stale)));
    out.push(await scenario(`${rid}: an invalid source (price 0)`, async () => { const s = await draftOf(rid); s.items[0].price = 0; s.items[0].display.price = 0; return save(rid, s, 'owner', await rev(rid)); }));
    out.push(await scenario(`${rid}: dispatcher price save`, async () => save(rid, priced(await draftOf(rid), 1), 'dispatcher', await rev(rid))));
  }
  if (CAPTURE) {
    fsys.writeFileSync(GOLDEN, `${JSON.stringify(out, null, 1)}\n`);
    console.log(`captured ${out.length} scenarios → ${GOLDEN}`);
    FINISHED = true; process.exit(0);
  }
  const golden = JSON.parse(fsys.readFileSync(GOLDEN, 'utf8'));
  assert.deepStrictEqual(out.map((o) => o.name), golden.map((g) => g.name), 'the same scenarios');
  const isReservedKeysRead = (c) => /^get restaurants\/[^/]+\/meta\/reserved_keys$/.test(c);   // S2-5 (switch ON): getEditableCatalog's ONE reservedNames read
  const isKdsSyncRead = (c) => /^get (restaurants\/[^/]+\/meta\/active_version|restaurants\/[^/]+\/versions\/<v>(\/.*)?|query:restaurants\/[^/]+\/versions\/<v>\/[a-z_]+)$/.test(c);
  const declared = { body: new Set(), calls: [] };
  for (let i = 0; i < out.length; i += 1) {
    const c = out[i]; const g = golden[i];
    if (/staff price publish|dispatcher price save/.test(c.name)) {
      // G7a A1 (DECLARED, exact): refused at the capability gate, before any Firestore call — at every restaurant alike
      assert.deepStrictEqual([c.status, c.body, c.calls], [403, { error: 'not_authorized' }, []], `${c.name}: refused with no read and no write`);
      declared.body.add(`${c.name}: 403 not_authorized (G7a A1 one catalog rule; base ${g.status})`);
      continue;
    }
    assert.strictEqual(c.status, g.status, `${c.name}: status`);
    const body = { ...(c.body || {}) };
    if (/price save|stale save|invalid source/.test(c.name) && c.status === 200) delete body.source;
    if (/getEditableCatalog/.test(c.name)) {
      delete body.renderedCategories; delete body.restaurantName;
      // PB-3 (declared): the portal's group facts. Their VALUES are asserted, not just dropped: the shipped switch is OFF,
      // and the badges are exactly the brand's contract (no brand literal here).
      if (c.status === 200) {
        const rid = c.name.split(':')[0];
        assert.strictEqual(body.groupAuthoring, true, `${c.name}: groupAuthoring is the shipped switch (ON since the PB-3 flip)`);
        assert.deepStrictEqual(body.choiceBadges, [...require('../catalog/source-store').rendererContract(rid).choiceBadges], `${c.name}: choiceBadges = the brand's contract`);
      }
      delete body.groupAuthoring; delete body.choiceBadges;
      // T-d (declared): publish_via_request — every golden caller is the owner, so its VALUE is asserted false, then dropped
      if (c.status === 200) assert.strictEqual(body.publish_via_request, false, `${c.name}: the owner never gets the send-to-owner path`);
      delete body.publish_via_request;
      // PLAN 4 GATED (G1, declared): the bootstrap source carries the REVIEWED data file's rows (catalog/menu-structure-rows.js:
      // reward_icon / extras_policy …). Each authored field the base record lacked is asserted EQUAL to its reviewed row, then
      // dropped; a field the base already carried stays compared (the rows are additive). Nothing else is excused.
      // S0/S1a (declared): the editable draft echoes the restaurant's server-owned key mode (withServerKeyMode). Its VALUE is
      // asserted equal to the restaurant's STORED mode, then dropped — only where the base body lacked it. No golden re-baseline.
      if (c.status === 200 && body.source && typeof body.source === 'object' && Object.prototype.hasOwnProperty.call(body.source, 'key_mode')
        && !Object.prototype.hasOwnProperty.call(((g.body || {}).source || {}), 'key_mode')) {
        const rid = c.name.split(':')[0];
        const stored = SEEDED_MODE[rid];
        assert.ok(stored === 'name' || stored === 'id', `premise: ${rid} was seeded with a key mode`);
        assert.strictEqual(body.source.key_mode, stored, `${c.name}: source.key_mode is the restaurant's stored mode (S0 server-owned)`);
        body.source = { ...body.source }; delete body.source.key_mode;
        declared.body.add(`${c.name}: source.key_mode`);
      }
      if (c.status === 200 && body.source && typeof body.source === 'object') {
        const rid = c.name.split(':')[0];
        const rows = (require('../tools/migrations/2026-10-26-menu-structure.json').restaurants || {})[rid] || {};
        body.source = JSON.parse(JSON.stringify(body.source));
        let seen = 0;
        for (const coll of ['items', 'extras']) {
          for (const rec of (Array.isArray(body.source[coll]) ? body.source[coll] : [])) {
            const row = rows[coll] && rows[coll][rec.key];
            if (!row || !row.display || !rec.display) continue;
            const base = (((g.body || {}).source || {})[coll] || []).find((x) => x && x.key === rec.key);
            for (const [f, v] of Object.entries(row.display)) {
              if (base && base.display && Object.prototype.hasOwnProperty.call(base.display, f)) continue;
              assert.deepStrictEqual(rec.display[f], v, `${c.name}: ${coll} ${rec.key}.display.${f} = the reviewed row (PLAN 4 G1)`);
              delete rec.display[f]; seen += 1;
            }
          }
        }
        // and the rows' STRUCTURE block (e.g. la_musa badge_priority), the same rule: value-asserted, dropped only where the base lacked it
        const rs = rows.structure && typeof rows.structure === 'object' ? rows.structure : {};
        const bs = ((g.body || {}).source || {}).structure || {};
        if (body.source.structure && typeof body.source.structure === 'object') {
          for (const [f, v] of Object.entries(rs)) {
            if (Object.prototype.hasOwnProperty.call(bs, f)) continue;
            assert.deepStrictEqual(body.source.structure[f], v, `${c.name}: source.structure.${f} = the reviewed rows' structure (PLAN 4 G1)`);
            delete body.source.structure[f]; seen += 1;
          }
        }
        declared.body.add(`${c.name}: ${seen} reviewed-row field(s)`);
      }
    }
    // S2-5 (S2-DESIGN §1.1, the ONE declared additive field): getEditableCatalog states the text-edit switch — true since the flip
    if (/getEditableCatalog/.test(c.name) && c.status === 200 && body && !(g.body && Object.prototype.hasOwnProperty.call(g.body, 'textEditEnabled'))) {
      assert.strictEqual(body.textEditEnabled, true, `${c.name}: textEditEnabled:true (S2, the switch is ON)`);
      delete body.textEditEnabled; declared.body.add(`${c.name}: textEditEnabled (S2)`);
    }
    // S1 (declared, 1b1f0702): getEditableCatalog states the per-product extras-authoring switch — OFF here (the S1 platform switch)
    if (/getEditableCatalog/.test(c.name) && c.status === 200 && body && !(g.body && Object.prototype.hasOwnProperty.call(g.body, 'extrasAuthoring'))) {
      assert.strictEqual(body.extrasAuthoring, require('../catalog/platform-extras').extrasCapabilities().authoring === true, `${c.name}: extrasAuthoring = the S1 switch`);
      delete body.extrasAuthoring; declared.body.add(`${c.name}: extrasAuthoring (S1)`);
    }
    // S2-core (declared): the Extras-page switch (the shipped value) and the deletion fields the Extras page's removal needs — the baseline
    // is the active pointer's {version, generation}, the claim the stored one's ids, normalized
    if (/getEditableCatalog/.test(c.name) && c.status === 200 && body && !(g.body && Object.prototype.hasOwnProperty.call(g.body, 'extrasCatalog'))) {
      // the shipped switch, read from the SAME constant the writers enforce (the ED-CHOICE-SHIPPED pattern; ON since the extras switch-on, 5f 11-16)
      assert.strictEqual(body.extrasCatalog, require('../catalog/platform-structure').structureCapabilities().extrasCatalog, `${c.name}: extrasCatalog is the shipped switch (S2-core)`);
      assert.ok(body.deletionBase === null || (typeof body.deletionBase.version === 'string' && Number.isInteger(body.deletionBase.generation)), `${c.name}: deletionBase shape`);
      assert.ok(body.deletionClaim && Array.isArray(body.deletionClaim.ids), `${c.name}: deletionClaim shape`);
      delete body.extrasCatalog; delete body.deletionBase; delete body.deletionClaim; declared.body.add(`${c.name}: extrasCatalog / deletionBase / deletionClaim (S2-core)`);
    }
    // S3 B1 (declared): the choice-edit switch (shipped OFF), always stated like extrasCatalog
    if (/getEditableCatalog/.test(c.name) && c.status === 200 && body && !(g.body && Object.prototype.hasOwnProperty.call(g.body, 'choiceEdit'))) {
      assert.strictEqual(body.choiceEdit, false, `${c.name}: choiceEdit:false (S3 B1, shipped OFF)`);
      delete body.choiceEdit; declared.body.add(`${c.name}: choiceEdit (S3 B1)`);
    }
    // S4 (declared, R2.4): the sections switch, read from the SAME constant the writers enforce (ON since B12b), always stated like extrasCatalog
    if (/getEditableCatalog/.test(c.name) && c.status === 200 && body && !(g.body && Object.prototype.hasOwnProperty.call(g.body, 'sections'))) {
      assert.strictEqual(body.sections, require('../catalog/platform-structure').structureCapabilities().sections, `${c.name}: sections is the shipped switch (S4)`);
      delete body.sections; declared.body.add(`${c.name}: sections (S4)`);
    }
    // S2-5 (declared, switch ON): the restaurant's reserved names — asserted EQUAL to the stored docs at the call, then dropped
    if (/getEditableCatalog/.test(c.name) && c.status === 200 && body && !(g.body && Object.prototype.hasOwnProperty.call(g.body, 'reservedNames'))) {
      const rid = c.name.split(':')[0];
      assert.ok(Array.isArray(RESERVED_AT[rid]) && RESERVED_AT[rid].length > 0, `premise: ${rid}'s seed reserved names`);
      assert.deepStrictEqual(body.reservedNames, RESERVED_AT[rid], `${c.name}: reservedNames = the stored reserved keys ∪ frozen values, normalized (S2, switch ON)`);
      delete body.reservedNames; declared.body.add(`${c.name}: reservedNames (S2)`);
    }
    // reward-groups (declared): the save guard's reward groups — present exactly while the guard is ON, its VALUE asserted, then dropped
    if (/getEditableCatalog/.test(c.name) && c.status === 200 && body && !(g.body && Object.prototype.hasOwnProperty.call(g.body, 'rewardGroups'))) {
      const rid = c.name.split(':')[0];
      if (REWARD_GROUPS_AT[rid] === undefined) assert.ok(!Object.prototype.hasOwnProperty.call(body, 'rewardGroups'), `🔴 RG-GOLDEN: ${c.name}: rewardGroups stated while the save guard is OFF`);
      else {
        assert.ok(Object.prototype.hasOwnProperty.call(body, 'rewardGroups'), `🔴 RG-GOLDEN: ${c.name}: rewardGroups missing while the save guard is ON`);
        assert.deepStrictEqual(body.rewardGroups, REWARD_GROUPS_AT[rid], `🔴 RG-GOLDEN: ${c.name}: rewardGroups = the save guard's derivation over the live active build`);
        delete body.rewardGroups; declared.body.add(`${c.name}: rewardGroups (reward-groups)`);
      }
    }
    // «Quitar del menú» (declared, switch ON 11-19, owner #4): the editor read states productRemoval:true and carries the ON fields
    // (liveOrder / rewardKeys / pendingRemovals — their content is pinned by catalog/remove-product-server.test.js), then dropped
    if (/getEditableCatalog/.test(c.name) && c.status === 200 && body && !(g.body && Object.prototype.hasOwnProperty.call(g.body, 'productRemoval'))) {
      assert.strictEqual(body.productRemoval, true, `${c.name}: productRemoval:true («Quitar del menú», switched ON 11-19)`);
      delete body.productRemoval; delete body.liveOrder; delete body.rewardKeys; delete body.pendingRemovals; declared.body.add(`${c.name}: productRemoval / liveOrder / rewardKeys / pendingRemovals (Quitar del menú ON)`);
    }
    // B5 (declared): a source now STATES its extras model and its weekend policy. The golden predates both, so where the golden's
    // source lacks them they are asserted on the candidate, then dropped — never silently.
    if (body && body.source && typeof body.source === 'object' && g.body && g.body.source && !Object.prototype.hasOwnProperty.call(g.body.source, 'extras_model')) {
      assert.ok(['qty', 'count_once'].includes(body.source.extras_model), `${c.name}: the source states its extras model (B5)`);
      assert.deepStrictEqual(body.source.structure && body.source.structure.weekend_policy, { authored: true }, `${c.name}: the source states its weekend policy (B5)`);
      delete body.source.extras_model; delete body.source.structure.weekend_policy; declared.body.add(`${c.name}: source.extras_model / source.structure.weekend_policy (B5)`);
    }
    assert.deepStrictEqual(body, g.body, `${c.name}: body (beyond the declared fields)`);
    // calls: golden ⊆ candidate (as a multiset), and every EXTRA call is a declared read
    const left = [...c.calls];
    for (const x of g.calls) { const j = left.indexOf(x); assert.ok(j > -1, `${c.name}: the candidate no longer makes ${x}`); left.splice(j, 1); }
    // declared: publish's KDS-sync reads; getEditableCatalog's assessment reads; the save path reads the active catalog
    // (and, on a refusal that used to precede every read, the stored draft) BEFORE deciding
    const isSourceRead = (x) => /^get restaurants\/[^/]+\/meta\/source$/.test(x);
    const isOverlapBaselineRead = (x) => /^get restaurants\/[^/]+\/versions\/<v>\/(menu_items|extras)\/[0-9a-f]{20}$/.test(x);
    // per-product extras (DECLARED, exact): a successful publish writes the version's eligibility document — exactly ONE create
    const isEligibilityCreate = (x) => /^batch\.create restaurants\/[^/]+\/versions\/<v>\/meta\/extras_eligibility$/.test(x);
    if (/publish/.test(c.name) && c.status === 200) assert.strictEqual(left.filter(isEligibilityCreate).length, 1, `${c.name}: exactly one eligibility-document create per publish`);
    else assert.strictEqual(left.filter(isEligibilityCreate).length, 0, `${c.name}: no eligibility-document write without a publish`);
    // S1c (DECLARED, exact): every activation reads the restaurant's reserved-key set and the candidate version's dish and extra
    // docs inside its transaction, before any write — exactly ONE of each per successful publish, none on any other call
    const isReservedRead = (x) => /^tx\.get restaurants\/[^/]+\/(meta\/reserved_keys|versions\/<v>\/(menu_items|extras))$/.test(x);
    // S1a (DECLARED, exact, switch ON — catalog-publish.js, pinned by reserved-keys-wiring.guard): the activation also reads the LIVE
    // version's dish docs in its transaction (the rename check), so a successful publish makes 4: one more menu_items (both ids are <v>)
    const rkWant = (/publish/.test(c.name) && c.status === 200) ? 4 : 0;
    assert.strictEqual(left.filter(isReservedRead).length, rkWant, `${c.name}: reserved-key activation reads ${JSON.stringify(left.filter(isReservedRead))}`);
    if (rkWant) for (const [re, k] of [[/meta\/reserved_keys$/, 1], [/versions\/<v>\/menu_items$/, 2], [/versions\/<v>\/extras$/, 1]]) assert.strictEqual(left.filter((x) => isReservedRead(x) && re.test(x)).length, k, `${c.name}: ${k} × ${re}`);
    for (let k = left.length - 1; k >= 0; k -= 1) if (isReservedRead(left[k])) left.splice(k, 1);
    // T-a G3 + G7a A1 (DECLARED, exact): the OWNER's getEditableCatalog reads the publish-request slot ONCE at EVERY restaurant
    // (one catalog rule: a manager's request can wait for the owner anywhere); never on any other call
    const isPublishRequestRead = (x) => /^get restaurants\/[^/]+\/meta\/publish_request$/.test(x);
    const rqExpected = /getEditableCatalog \(owner\)/.test(c.name) && c.status === 200 ? 1 : 0;
    assert.strictEqual(left.filter(isPublishRequestRead).length, rqExpected, `${c.name}: publish-request slot reads`);
    for (let k = left.length - 1; k >= 0; k -= 1) if (isPublishRequestRead(left[k])) left.splice(k, 1);
    // F-1 (DECLARED, exact): getEditableCatalog reads the platform-pending stamp ONCE on its own (portal-reads.js readPlatformPending,
    // before any 200 reply, so every 200 reached it); never on any other call
    const isPlatformPendingRead = (x) => /^get restaurants\/[^/]+\/meta\/platform_pending$/.test(x);
    const ppExpected = /getEditableCatalog/.test(c.name) && c.status === 200 ? 1 : 0;
    assert.strictEqual(left.filter(isPlatformPendingRead).length, ppExpected, `${c.name}: platform-pending stamp reads`);
    for (let k = left.length - 1; k >= 0; k -= 1) if (isPlatformPendingRead(left[k])) left.splice(k, 1);
    // S3 r1 (DECLARED, exact — PLAN-5f-inicio-s3-pending-rebase-r0, pending-summary.js record): every successful save or publish writes
    // has_pending beside the draft — exactly ONE set (a price-only diff is always a known answer, never the delete); no other pending_summary call
    const isPendingSummarySet = (x) => /^set restaurants\/[^/]+\/meta\/pending_summary$/.test(x);
    const psWant = (/(save|publish)/.test(c.name) && c.status === 200) ? 1 : 0;
    assert.strictEqual(left.filter(isPendingSummarySet).length, psWant, `${c.name}: pending-summary records ${JSON.stringify(left.filter((x) => /meta\/pending_summary$/.test(x)))}`);
    assert.ok(left.every((x) => !/meta\/pending_summary$/.test(x) || isPendingSummarySet(x)), `${c.name}: no other pending-summary call`);
    for (let k = left.length - 1; k >= 0; k -= 1) if (isPendingSummarySet(left[k])) left.splice(k, 1);
    const allowExtra = (/publish/.test(c.name) && c.status === 200) ? left.every((x) => isKdsSyncRead(x) || isOverlapBaselineRead(x) || isEligibilityCreate(x))
      : /getEditableCatalog/.test(c.name) ? left.every((x) => isKdsSyncRead(x) || isReservedKeysRead(x)) && left.filter(isReservedKeysRead).length === (c.status === 200 ? 1 : 0)
      : /stale save/.test(c.name) ? left.every(isKdsSyncRead)
      : /invalid source/.test(c.name) ? left.every((x) => isKdsSyncRead(x) || isSourceRead(x)) : left.length === 0;
    assert.ok(allowExtra, `${c.name}: undeclared extra calls ${JSON.stringify(left)}`);
    if (left.length) declared.calls.push(`${c.name}: +${left.length} read(s)`);
  }
  ok(`price-only goldens (${out.length} scenarios, both brands, owner / staff / dispatcher, fiscal ack, large change, stale save, invalid source, token replay, getEditableCatalog): status + body + Firestore calls equal to the 37dcf43 capture except the DECLARED differences (${declared.calls.join('; ') || 'none'})`);
  FINISHED = true;
  console.log(`\nadd-product-golden: OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error('add-product-golden FAILED:', e && (e.stack || e)); process.exit(1); });
