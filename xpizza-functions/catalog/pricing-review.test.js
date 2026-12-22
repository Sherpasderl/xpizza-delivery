'use strict';
// B5 18c (advisor 12-21, Option A) — the review SHOWS the migration publication. After the owner's populate (18a0 / 18b) the draft states
// the server-owned pricing data the live version lacks; the one canonical review diff now carries ONE `pricing` entry for it, the
// portal counts it as one «Estructura» line (so «Publicar» enables), the manager's request agrees (one rule), and on the fiscal brand a
// pricing-only publication needs no seal (the ONE fiscalAckWaived). Equal pricing data ⇒ the diff is today's, byte for byte.
// Real writers: the seed, the real publisher, the populate tool, editCatalogCore / requestPublishCore / publishEditedCore with the
// production live reader shape (publish-request readActiveBuiltFrom = portal/functions.js readActiveBuiltForEdit), the portal's own
// review model.   Run: node catalog/pricing-review.test.js
// MIGRATION CELLS RETIRED AT asm21 (advisor ruling 12-22, option b): 18c done 12-22, B5 commit B refuses a pair-less publish. The
// pre-migration state (a live version without the pair) can no longer be made by the publisher, so R2 (pricing-only), R3 (pricing + a price
// change) and R4 (one rule) left with the migration. What stays: R1 — equal pricing data ⇒ today's diff, byte for byte — on the post-18c
// state (the live version states the pair), and R0 — the real publisher refuses a pair-less publication (pricing_pair_required).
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
const PR = require('./publish-request');
const { addProductIo } = require('./add-product-io');
const CF = require('./catalog-firestore');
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
  return { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: sha, ...(built.key_mode == null ? {} : { key_mode: built.key_mode }), ...(built.extras_model == null ? {} : { extras_model: built.extras_model }) }; };

async function world(rid) {
  const fs = makeDb();
  const rtdb = createFakeDb({ brands: { [rid]: legacy(rid) }, restaurants: { [rid]: { identity: { name: 'L' } } },
    brand_members: { [rid]: { owners: { ownerA: { granted_at: 1 } }, managers: { [rid]: { mgrOn01: { granted_at: 1 } } }, manager_perms: { mgrOn01: { can_edit_menu: true } }, profiles: { mgrOn01: { name: 'Gerente', email: 'g@m.hn' } } } } });
  const seed = canonicalize(buildSourceFromCode(rid));   // asm21: the post-18c state — the code seed states the pair, so the source and the live version carry it
  assert.deepStrictEqual([seed.key_mode, seed.extras_model], [MODE[rid], MODEL[rid]], `premise ${rid}: the seed states the restaurant's pair`);
  const { extras_model: _pairHalf, ...bare } = seed;   // eslint-disable-line no-unused-vars — a pair-less source (key_mode alone), for R0
  await fs.collection('restaurants').doc(rid).set({ name: rid, pricing_key_mode: MODE[rid], active: true, schema_version: 2 });
  await quiet(() => publishVersion(fs, rid, inputOf(rid, seed, 'r0'), { expected: { activeVersionId: null } }));
  await sourceRefOf(fs, rid).set(seed);
  const reader = (r) => PR.readActiveBuiltFrom(fs, r);   // the production shape: { built, versionId, extraRecords, livePricing }
  const noPricingReader = async (r) => { const x = await reader(r); const { livePricing: _drop, ...rest } = x; return rest; };   // eslint-disable-line no-unused-vars
  const deps = (readActiveBuilt = reader) => ({ db: fs, authorize: owner, readActiveBuilt, toPrecondition: PROD_DECODE, addProduct: addProductIo({ fs, rtdb }) });
  const save = async (draftOf = (d) => d, readActiveBuilt = reader) => { const { source, updateTime } = await PR.readDraftFrom(fs, rid);
    return quiet(() => editCatalogCore(deps(readActiveBuilt), { restaurantId: rid, source: draftOf(clone(source)), baseSourceUpdateTime: updateTime }, {})); };
  const request = async (s) => quiet(() => PR.requestPublishCore({ fs, db: rtdb, now: () => 5000, readActiveBuilt: reader, readDraft: (r) => PR.readDraftFrom(fs, r) }, { uid: 'mgrOn01', token: {} }, { restaurantId: rid, token: s.body.token }));
  const active = () => CF.getActiveVersionId(fs, rid);
  // Codex #1037 P2-1: the STORED Inicio answer the save's writer leaves (restaurants/{rid}/meta/pending_summary), read back from the store
  const summary = async () => { const sn = await fs.collection('restaurants').doc(rid).collection('meta').doc('pending_summary').get(); return sn.exists ? sn.data().has_pending : 'deleted'; };
  return { fs, save, request, active, noPricingReader, rid, summary, bare, draft: async () => (await PR.readDraftFrom(fs, rid)).source };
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
    // ── R0: the real publisher refuses a pair-less publication (B5 commit B) — why the migration cells are retired ──
    {
      const w = await world(rid);
      const v0 = await w.active();
      let err = null;
      try { await quiet(() => publishVersion(w.fs, rid, inputOf(rid, w.bare, 'r0b'), { expected: { activeVersionId: v0 } })); } catch (e) { err = e; }
      assert.ok(err && /^pricing_pair_required\b/.test(String(err.message)), `🔴 PR-PAIR-REQUIRED ${rid}: a pair-less publication is refused (${err && err.message})`);
      assert.strictEqual(await w.active(), v0, `🔴 PR-PAIR-REQUIRED ${rid}: nothing was published`);
    }
  }
  ok('equal pricing data: the diff is byte-identical (no key), the waiver answer and «nothing to publish» are today\'s');
  ok('B5 commit B: the real publisher refuses a pair-less publication (pricing_pair_required) and publishes nothing — the migration cells are retired');
  FINISHED = true;
  console.log('\npricing-review: OK (2)');
})().catch((e) => { console.error('pricing-review: FAILED —', e && (e.stack || e.message)); process.exit(1); });
