'use strict';
// B5 18c (advisor 12-21, Option A) — the review SHOWS the migration publication. After the owner's populate (18a0 / 18b) the draft states
// the server-owned pricing data the live version lacks; the one canonical review diff now carries ONE `pricing` entry for it, the
// portal counts it as one «Estructura» line (so «Publicar» enables), the manager's request agrees (one rule), and on the fiscal brand a
// pricing-only publication needs no seal (the ONE fiscalAckWaived). Equal pricing data ⇒ the diff is today's, byte for byte.
// Real writers: the seed, the real publisher, the populate tool, editCatalogCore / requestPublishCore / publishEditedCore with the
// production live reader shape (publish-request readActiveBuiltFrom = portal/functions.js readActiveBuiltForEdit), the portal's own
// review model.   Run: node catalog/pricing-review.test.js
const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'l'.repeat(32);
const { makeDb } = require('./firestore-fake');
const { createFakeDb } = require('../merchant/_fake-db');
const { publishVersion } = require('./catalog-publish');
const { buildSourceCandidate } = require('./candidate-validate');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { sourceRefOf, canonicalize } = require('./source-store');
const { editCatalogCore } = require('./edit-catalog-handler');
const { publishEditedCore } = require('./publish-edited-handler');
const PR = require('./publish-request');
const { addProductIo } = require('./add-product-io');
const CF = require('./catalog-firestore');
const POP = require('../tools/populate-pricing-pair');
const { usesPlatformFactura } = require('../factura/eligibility');
const PROD_DECODE = (() => {
  const src = require('fs').readFileSync(path.join(__dirname, '../portal/functions.js'), 'utf8');
  const m = src.match(/function decodeUpdateTimeForEdit\(v\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'premise: portal/functions.js still defines decodeUpdateTimeForEdit');
  return new Function('FirestoreTimestamp', `${m[0]}; return decodeUpdateTimeForEdit;`)(require('firebase-admin/firestore').Timestamp);
})();
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('pricing-review: FAILED — exited without completing'); process.exitCode = 1; } });
const clone = (o) => JSON.parse(JSON.stringify(o));
const quiet = async (f) => { const l = console.log, w = console.warn; console.log = () => {}; console.warn = () => {}; try { return await f(); } finally { console.log = l; console.warn = w; } };
const show = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 240)}`;
const owner = async () => ({ ok: true, uid: 'ownerA', role: 'owner', actor: 'o@x.hn' });
const legacy = (rid) => ({ name: rid, active: true, locations: { [rid]: 'member' }, activation: { state: 'legacy', since: 1 } });
const MODE = { x_pizza: 'name', la_musa: 'id' }; const MODEL = { x_pizza: 'count_once', la_musa: 'qty' };
const inputOf = (rid, src, sha) => { const { inputs, built } = buildSourceCandidate(rid, src);
  return { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: sha, ...(built.key_mode == null ? {} : { key_mode: built.key_mode }) }; };
const LISTS = ['added', 'removed', 'renamed', 'changed', 'largeChangeSet'];

async function world(rid) {
  const fs = makeDb();
  const rtdb = createFakeDb({ brands: { [rid]: legacy(rid) }, restaurants: { [rid]: { identity: { name: 'L' } } },
    brand_members: { [rid]: { owners: { ownerA: { granted_at: 1 } }, managers: { [rid]: { mgrOn01: { granted_at: 1 } } }, manager_perms: { mgrOn01: { can_edit_menu: true } }, profiles: { mgrOn01: { name: 'Gerente', email: 'g@m.hn' } } } } });
  const seed = canonicalize(buildSourceFromCode(rid));
  await fs.collection('restaurants').doc(rid).set({ name: rid, pricing_key_mode: MODE[rid], active: true, schema_version: 2 });
  await quiet(() => publishVersion(fs, rid, inputOf(rid, seed, 'r0'), { expected: { activeVersionId: null } }));
  await sourceRefOf(fs, rid).set(seed);
  const reader = (r) => PR.readActiveBuiltFrom(fs, r);   // the production shape: { built, versionId, extraRecords, livePricing }
  const noPricingReader = async (r) => { const x = await reader(r); const { livePricing: _drop, ...rest } = x; return rest; };   // eslint-disable-line no-unused-vars
  const deps = (readActiveBuilt = reader) => ({ db: fs, authorize: owner, readActiveBuilt, toPrecondition: PROD_DECODE, addProduct: addProductIo({ fs, rtdb }) });
  const save = async (draftOf = (d) => d, readActiveBuilt = reader) => { const { source, updateTime } = await PR.readDraftFrom(fs, rid);
    return quiet(() => editCatalogCore(deps(readActiveBuilt), { restaurantId: rid, source: draftOf(clone(source)), baseSourceUpdateTime: updateTime }, {})); };
  const publish = async (s, { fiscalAck = false } = {}) => quiet(() => publishEditedCore({ db: fs, authorize: owner, readActiveBuilt: reader, readDraft: (r) => PR.readDraftFrom(fs, r), publishVersion, addProduct: addProductIo({ fs, rtdb }) },
    { restaurantId: rid, token: s.body.token, acknowledgedChanges: ((s.body.diff && s.body.diff.largeChangeSet) || []).map((l) => ({ key: l.key, surface: l.surface })), ...(fiscalAck ? { fiscalAck: true } : {}) }, {}));
  const request = async (s) => quiet(() => PR.requestPublishCore({ fs, db: rtdb, now: () => 5000, readActiveBuilt: reader, readDraft: (r) => PR.readDraftFrom(fs, r) }, { uid: 'mgrOn01', token: {} }, { restaurantId: rid, token: s.body.token }));
  const populate = async () => { const r = await POP.run({ fs, rid, extrasModel: MODEL[rid], apply: true }); assert.strictEqual(r.ok, true, `premise ${rid}: populate (${JSON.stringify(r)})`); };
  const active = () => CF.getActiveVersionId(fs, rid);
  // Codex #1037 P2-1: the STORED Inicio answer the save's writer leaves (restaurants/{rid}/meta/pending_summary), read back from the store
  const summary = async () => { const sn = await fs.collection('restaurants').doc(rid).collection('meta').doc('pending_summary').get(); return sn.exists ? sn.data().has_pending : 'deleted'; };
  return { fs, save, publish, request, populate, active, noPricingReader, rid, summary, draft: async () => (await PR.readDraftFrom(fs, rid)).source };
}

(async () => {
  const RV = await import(pathToFileURL(path.join(__dirname, '../../xpizza-portal/review.js')).href);
  const portalOf = (s, rid) => { const m = RV.reviewModel(s.body.diff, {}); const a = RV.attestationModel(s.body.diff, { usesPlatformFactura: usesPlatformFactura(rid), fiscalAckRequired: s.body.fiscalAckRequired });
    return { total: m.total, structure: m.structure, canPublish: RV.canPublish(a, false), needsSeal: a.needsSeal, hasNothing: a.hasNothing }; };
  for (const rid of ['x_pizza', 'la_musa']) {
    const fiscal = usesPlatformFactura(rid);
    // ── R1: equal pricing data ⇒ today's diff, byte for byte (with or without the live record's pair handed in) ──
    {
      const w = await world(rid);
      const a = await w.save(); const b = await w.save((d) => d, w.noPricingReader);
      assert.strictEqual([a.status, b.status].join(), '200,200', `premise ${rid}: ${show(a)} | ${show(b)}`);
      assert.ok(!('pricing' in a.body.diff), `🔴 PR-EQUAL ${rid}: equal pricing data adds no key (${JSON.stringify(a.body.diff.pricing)})`);
      assert.strictEqual(JSON.stringify(a.body.diff), JSON.stringify(b.body.diff), `🔴 PR-EQUAL ${rid}: the diff is byte-identical to the reader that hands in no pricing`);
      assert.strictEqual('fiscalAckRequired' in a.body, 'fiscalAckRequired' in b.body, `🔴 PR-EQUAL ${rid}: the waiver answer is unchanged`);
      const p = portalOf(a, rid);
      assert.deepStrictEqual([p.total, p.hasNothing, p.canPublish], [0, true, false], `🔴 PR-EQUAL ${rid}: an unchanged draft is still «nothing to publish» in the portal`);
      assert.strictEqual(await w.summary(), false, `🔴 PR-SUMMARY ${rid}: an unchanged draft stores has_pending false (Inicio «Todo en orden»)`);
      if (fiscal) { const q = await w.request(b); assert.deepStrictEqual([q.status, q.body.error], [409, 'nothing_to_publish'], `🔴 PR-EQUAL ${rid}: and for the manager's request (the latest save's token)`); }
    }
    // ── R2: pricing-only (the owner's 18c state) ⇒ one entry, one line, «Publicar» enables, no seal, the request agrees, the publish goes ──
    {
      const w = await world(rid);
      await w.populate();
      const s = await w.save();
      assert.strictEqual(s.status, 200, `premise ${rid}: ${show(s)}`);
      const want = buildSourceCandidate(rid, await w.draft()).built;
      assert.deepStrictEqual(s.body.diff.pricing, { old: { key_mode: MODE[rid], extras_model: null, weekend_policy: null }, new: { key_mode: MODE[rid], extras_model: MODEL[rid], weekend_policy: want.structure.weekend_policy } },
        `🔴 PR-ENTRY ${rid}: the one pricing entry names the live record's pair and the draft's (${JSON.stringify(s.body.diff.pricing)})`);
      for (const k of LISTS) assert.deepStrictEqual(s.body.diff[k] || [], [], `🔴 PR-ONLY ${rid}: no ${k} line`);
      assert.strictEqual(s.body.fiscalAckRequired, false, `🔴 PR-WAIVED ${rid}: a pricing-only save needs no fiscal acknowledgement (the ONE fiscalAckWaived)`);
      const p = portalOf(s, rid);
      assert.deepStrictEqual([p.total, p.hasNothing, p.canPublish, p.needsSeal], [1, false, true, false], `🔴 PR-PORTAL ${rid}: one line, «Publicar» enables, no seal (${JSON.stringify(p)})`);
      assert.strictEqual(await w.summary(), true, `🔴 PR-SUMMARY ${rid}: the pricing-only save stores has_pending true — Inicio keeps «Tenés cambios sin publicar» (Codex #1037)`);
      assert.deepStrictEqual(p.structure.map((r) => [r.name, r.sub, r.chip]), [['Cómo se calculan los precios', 'Sherpa actualizó el cálculo de precios de este menú. Tus clientes ven los mismos precios.', 'chg']], `🔴 PR-ROW ${rid}: one «Cambio» row, the owner-approved copy`);
      const q = await w.request(s);
      if (fiscal) assert.deepStrictEqual([q.status, q.body.ok], [200, true], `🔴 PR-REQUEST ${rid}: the manager's request agrees — a real change (${show(q)})`);
      else assert.deepStrictEqual([q.status, q.body.error], [409, 'not_applicable'], `premise ${rid}: the request does not apply here`);
      const v0 = await w.active();
      const pub = await w.publish(s);   // NO fiscalAck
      assert.strictEqual(pub.status, 200, `🔴 PR-PUBLISH ${rid}: the pricing-only publication goes through without a seal (${show(pub)})`);
      assert.notStrictEqual(await w.active(), v0, `🔴 PR-PUBLISH ${rid}: a new version is active`);
      assert.strictEqual(await w.summary(), false, `🔴 PR-SUMMARY ${rid}: the publish's writer stores has_pending false (draft = what it just published)`);
      const after = await w.save();
      assert.ok(!('pricing' in after.body.diff), `🔴 PR-AFTER ${rid}: after the publication the pricing data is equal again`);
      assert.deepStrictEqual(portalOf(after, rid).total, 0, `🔴 PR-AFTER ${rid}: nothing to publish`);
      if (fiscal) { const q2 = await w.request(after); assert.deepStrictEqual([q2.status, q2.body.error], [409, 'nothing_to_publish'], `🔴 PR-AFTER ${rid}: one rule — the request says nothing_to_publish`); }
    }
    // ── R4 (one rule, b5r-05): ONLY the record's pair differs (the live version already states the weekend policy, so the structures are
    //    equal) ⇒ the pricing entry alone makes it a change: the manager's request is NOT nothing_to_publish ──
    if (fiscal) {
      const w = await world(rid);
      await w.populate();
      const populated = await w.draft();
      const v0 = await w.active();
      await quiet(() => publishVersion(w.fs, rid, inputOf(rid, populated, 'r4'), { expected: { activeVersionId: v0 } }));   // the real publisher: the populated structure, no extras_model on the record
      const s = await w.save();
      assert.strictEqual(s.status, 200, `premise ${rid}: ${show(s)}`);
      assert.deepStrictEqual([s.body.diff.pricing && s.body.diff.pricing.old.extras_model, s.body.diff.pricing && s.body.diff.pricing.new.extras_model,
        s.body.diff.pricing && JSON.stringify(s.body.diff.pricing.old.weekend_policy) === JSON.stringify(s.body.diff.pricing.new.weekend_policy)], [null, MODEL[rid], true],
        `premise ${rid}: only the record's extras_model differs (${JSON.stringify(s.body.diff.pricing)})`);
      const q = await w.request(s);
      assert.deepStrictEqual([q.status, q.body.ok], [200, true], `🔴 PR-ONE-RULE ${rid}: the pricing entry alone is a change for the manager's request (${show(q)})`);
    }
    // ── R3: pricing + a real price change ⇒ the seal stays (fiscal); the price line is there as today ──
    {
      const w = await world(rid);
      await w.populate();
      const s = await w.save((d) => { const it = d.items[0]; it.price += 1; if (it.display && typeof it.display.price === 'number') it.display.price = it.price; return d; });
      assert.strictEqual(s.status, 200, `premise ${rid}: ${show(s)}`);
      assert.ok(s.body.diff.pricing && (s.body.diff.changed || []).some((c) => c.field === 'price'), `🔴 PR-MIXED ${rid}: both the pricing entry and the price line`);
      assert.notStrictEqual(s.body.fiscalAckRequired, false, `🔴 PR-MIXED ${rid}: a price change is never waived`);
      assert.strictEqual(await w.summary(), true, `🔴 PR-SUMMARY ${rid}: pricing + a price edit stores has_pending true (Codex #1037)`);
      const p = portalOf(s, rid);
      assert.strictEqual(p.needsSeal, fiscal, `🔴 PR-MIXED ${rid}: the seal is required exactly on the fiscal brand`);
      if (fiscal) {
        const r = await w.publish(s);
        assert.deepStrictEqual([r.status, r.body.error], [403, 'fiscal_ack_required'], `🔴 PR-MIXED ${rid}: without the seal the publish is refused (${show(r)})`);
        assert.strictEqual((await w.publish(s, { fiscalAck: true })).status, 200, `🔴 PR-MIXED ${rid}: with it, it goes`);
      } else assert.strictEqual((await w.publish(s)).status, 200, `🔴 PR-MIXED ${rid}: the non-fiscal publish is today's`);
    }
  }
  ok('equal pricing data: the diff is byte-identical (no key), the waiver answer and «nothing to publish» are today\'s');
  ok('pricing-only: one entry naming both pairs, no other line, fiscalAckRequired false, one «Cambio» row (approved copy), «Publicar» enables with no seal, the request agrees, the publication goes and leaves draft = live');
  ok('one rule: only the record\'s pair differs (structures equal) ⇒ the manager\'s request is a change, not nothing_to_publish');
  ok('the stored Inicio answer (pending_summary): false when unchanged and after the publication, true for pricing-only and pricing + a price edit');
  ok('pricing + a price change: the seal stays on the fiscal brand (refused without it, published with it); non-fiscal unchanged');
  FINISHED = true;
  console.log('\npricing-review: OK (5)');
})().catch((e) => { console.error('pricing-review: FAILED —', e && (e.stack || e.message)); process.exit(1); });
