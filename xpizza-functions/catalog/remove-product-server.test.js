'use strict';
// «Quitar del menú» server prerequisites (PLAN-portal-remove-product-r1 §1b; advisor 11-12), behind ONE platform switch:
//   P-R5  catalog/platform-removal.js removalCapabilities().productRemoval — OFF (the rollback value; ON shipped 11-19) = today's refusals and today's response bytes;
//         ON: getEditableCatalog states `productRemoval: true`.
//   P-R4  (d1309843 + Codex r1 P2-1) a declared removal's own entries leave with it, and an emptied extras_by_item is {} — ON only.
//   P-R3  catalogDiff never rename-pairs a DECLARED removal (its live identity is in the draft's claim) — ON only; the save, the owner
//         publish and the manager request pass the same option (removalDiffOptions), so the token re-matches.
//   P-R1  getEditableCatalog serves `pendingRemovals: [{ key, identity_id, row, after, photo }]` (sorted by key) — the live dishes the
//         SAVED draft removes: `row` the live item, `after` its live item_order predecessor (or null), `photo` its live photo entry (or null).
//   P-R2  getEditableCatalog serves `rewardKeys: [key]` — the live keys gateFlagsOf (the ONE derivation) marks redeem_eligible, sorted.
// Real seed data, the REAL save (editCatalogCore) and the REAL editor read (getEditableCatalogCore). Run: node catalog/remove-product-server.test.js
const assert = require('assert');
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'x'.repeat(32);
const SW = { on: false };
{ const p = require.resolve('./platform-removal'); require.cache[p] = { id: p, filename: p, loaded: true, exports: { removalCapabilities: () => ({ productRemoval: SW.on }) } }; }
const EXTRAS = { authoring: false };   // the per-product extras authoring switch (shipped OFF), settable for Codex r3's deny_extras repro
{ const p = require.resolve('./platform-extras'); const real = require(p); require.cache[p] = { id: p, filename: p, loaded: true, exports: { ...real, extrasCapabilities: () => ({ ...real.extrasCapabilities(), authoring: EXTRAS.authoring }) } }; }
const fs = require('fs'); const path = require('path');
const { editCatalogCore } = require('./edit-catalog-handler');
const { getEditableCatalogCore } = require('./portal-reads');
const { catalogDiff, gateFlagsOf, removalDiffOptions } = require('./catalog-edit');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { sourceToBuildInputs, canonicalize } = require('./source-store');
const { buildCatalogV2 } = require('./form-menu-source');
const { NO_STAMP } = require('../test/_no-stamp');
const { publishEditedCore } = require('./publish-edited-handler');
const PS = require('../photos/photo-state');
let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const ON = async (fn) => { SW.on = true; try { return await fn(); } finally { SW.on = false; } };
const T0 = '2026-10-24T10:00:00.000000Z'; const T1 = '2026-10-24T11:00:00.000000Z'; const ACTIVE = 'v-active-1';
const owner = async () => ({ ok: true, uid: 'u_owner', role: 'owner', actor: 'o@x.hn' });
const clone = (x) => JSON.parse(JSON.stringify(x));
const base = (rid) => { const s = clone(buildSourceFromCode(rid)); for (const it of s.items) it.display.identity_id = `id_${String(it.key).replace(/[^A-Za-z0-9]/g, '_')}`; return s; };
const builtOf = (src, rid) => { const i = sourceToBuildInputs(src); return { ...buildCatalogV2(rid, { formData: i.formData, priceTable: i.priceTable, keyMode: i.keyMode }), extras: i.extras }; };
const activeOf = (rid, src = base(rid)) => { const i = sourceToBuildInputs(src); const b = buildCatalogV2(rid, { formData: i.formData, priceTable: i.priceTable, keyMode: i.keyMode });
  return { built: { items: b.items, structure: b.structure, extras: i.extras }, versionId: ACTIVE, generation: 0, extraRecords: b.extras }; };
function saveDb(rid) {
  const state = { source: { data: base(rid), updateTime: T0 } };
  const doc = (p) => ({
    get: async () => {
      if (state.docs && state.docs[p]) { const d = clone(state.docs[p]); return { exists: true, data: () => d }; } if (p === `restaurants/${rid}/meta/source`) { const frozen = clone(state.source.data); return { exists: true, data: () => frozen, updateTime: state.source.updateTime }; }
      if (p === `restaurants/${rid}/meta/active_version`) return { exists: true, data: () => ({ version: ACTIVE, generation: 0 }) };
      return { exists: false, data: () => ({}) };
    },
    set: async (data) => { if (p !== `restaurants/${rid}/meta/source`) { (state.docs = state.docs || {})[p] = clone(data); return { writeTime: T1 }; } state.source = { data, updateTime: T1 }; return { writeTime: T1 }; },   // path-aware: only meta/source is the draft (S3's meta/pending_summary is its own doc)
    update: async (data, pre) => { if (!pre || pre.lastUpdateTime !== state.source.updateTime) { const e = new Error('FAILED_PRECONDITION'); e.code = 9; throw e; } state.source = { data, updateTime: T1 }; return { writeTime: T1 }; },
  });
  return { state, collection: (c) => ({ doc: (d) => ({ collection: (c2) => ({ doc: (d2) => doc(`${c}/${d}/${c2}/${d2}`) }), get: async () => ({ exists: true, data: () => ({}) }) }) }) };
}
const save = async (rid, source, ids, { live = activeOf(rid), photos = null, stored = null, shape = 'object' } = {}) => { const db = saveDb(rid); if (stored) db.state.source.data = clone(stored); const r = await editCatalogCore({ db, authorize: owner, readActiveBuilt: async () => live, ...(photos ? { photos } : {}) },
  { restaurantId: rid, source: ids ? (shape === 'portal' ? PORTAL.mergeDeletionClaim(clone(source), [{ deletedIds: ids }]) : { ...source, deleted_ids: { ids } }) : source, baseSourceUpdateTime: T0, ...(ids ? { deleted_ids_loaded_base: { version: ACTIVE, generation: 0 } } : {}) }, {}); return { r, saved: db.state.source.data, db }; };
function removed(src, key) {
  const s = clone(src);
  s.items = s.items.filter((i) => i.key !== key);
  s.structure.item_order = s.structure.item_order.filter((k) => k !== key);
  const ov = s.structure.exposure && s.structure.exposure.item_overrides; if (ov && ov[key]) delete ov[key];
  if (s.structure.extras_by_item && s.structure.extras_by_item[key]) delete s.structure.extras_by_item[key];
  if (Array.isArray(s.structure.redeem_eligible_items)) s.structure.redeem_eligible_items = s.structure.redeem_eligible_items.filter((k) => k !== key);
  return s;
}
const stamp = (rid, key) => base(rid).items.find((i) => i.key === key).display.identity_id;
const editor = (rid, source, extra = {}) => getEditableCatalogCore({ db: { ref: () => ({ get: async () => ({ val: () => 'Nombre' }) }) }, fsdb: NO_STAMP, authorize: owner,
  readActiveVersionId: async () => ACTIVE, readActiveBuilt: async () => activeOf(rid), ...extra,
  _sourceRefOf: () => ({ get: async () => ({ exists: true, data: () => source, updateTime: { seconds: 1788754374, nanoseconds: 0 } }) }) },
{ method: 'GET', query: { restaurantId: rid }, get: () => 'Bearer tok' });
const show = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`;

let PORTAL = null;   // the portal's ONE claim writer (xpizza-portal/editor.js mergeDeletionClaim) — it sends `deleted_ids` as a sorted ARRAY
(async () => {
  PORTAL = await import(require('url').pathToFileURL(path.join(__dirname, '..', '..', 'xpizza-portal', 'editor.js')).href);
  await cell('PR5-OFF: switch OFF — removing a dish named in an override is today\'s structure_changed; the editor read carries no removal fields', async (L) => {
    const { r } = await save('x_pizza', removed(base('x_pizza'), 'Nutella'), [stamp('x_pizza', 'Nutella')]);
    assert.deepStrictEqual([r.status, r.body.error], [400, 'structure_changed'], `${L}: ${show(r)}`);
    const e = await editor('la_musa', canonicalize(base('la_musa')));
    assert.strictEqual(e.status, 200, show(e));
    for (const k of ['productRemoval', 'pendingRemovals', 'rewardKeys', 'liveOrder']) assert.ok(!(k in e.body), `${L}: no ${k}`);
  });
  await cell('PR5-ON: switch ON — the same removal saves; the editor read states productRemoval: true', () => ON(async () => {
    const { r } = await save('x_pizza', removed(base('x_pizza'), 'Nutella'), [stamp('x_pizza', 'Nutella')]);
    assert.strictEqual(r.status, 200, show(r));
    const e = await editor('la_musa', canonicalize(base('la_musa')));
    assert.strictEqual(e.body.productRemoval, true);
  }));
  await cell('PR5-SHIPPED: the REAL platform-removal module ships the switch ON (owner #4, 11-19; OFF stays the rollback value)', () => {
    const out = require('child_process').execFileSync(process.execPath, ['-e', "process.stdout.write(JSON.stringify(require('./catalog/platform-removal').removalCapabilities()))"], { cwd: require('path').join(__dirname, '..'), encoding: 'utf8' });
    assert.deepStrictEqual(JSON.parse(out), { productRemoval: true }, '🔴 PR5-SHIPPED: platform-removal.js does not ship productRemoval ON');
  });
  await cell('PR1-ON: the editor read serves the SAVED draft\'s removals: { key, identity_id, row, after, photo }, sorted', () => ON(async () => {
    const rid = 'la_musa'; const live = activeOf(rid).built;
    const { r, saved } = await save(rid, removed(removed(base(rid), 'soft_01'), 'rice_03'), [stamp(rid, 'soft_01'), stamp(rid, 'rice_03')]);
    assert.strictEqual(r.status, 200, show(r));
    const e = await editor(rid, saved);
    const order = live.structure.item_order; const before = (k) => { const i = order.indexOf(k); return i > 0 ? order[i - 1] : null; };
    assert.deepStrictEqual(e.body.pendingRemovals.map(({ refs, ...rest }) => rest), ['rice_03', 'soft_01'].map((k) => ({ key: k, identity_id: stamp(rid, k), row: live.items.find((it) => it.key === k), after: before(k), photo: null })));
  }));
  await cell('PR1-NONE: a draft that removes nothing serves no pendingRemovals', () => ON(async () => {
    const e = await editor('la_musa', canonicalize(base('la_musa')));
    assert.ok(!('pendingRemovals' in e.body), JSON.stringify(e.body.pendingRemovals));
  }));
  await cell('PR2-ON: rewardKeys = the live keys gateFlagsOf marks redeem_eligible (both brands), sorted', () => ON(async () => {
    for (const rid of ['x_pizza', 'la_musa']) {
      const want = [...gateFlagsOf(activeOf(rid).built)].filter(([, f]) => f.redeem_eligible).map(([k]) => k).sort();
      assert.ok(want.length > 0, `premise: ${rid} has reward dishes`);
      const e = await editor(rid, canonicalize(base(rid)));
      assert.deepStrictEqual(e.body.rewardKeys, want, rid);
    }
  }));
  await cell('PR3: a DECLARED removal + an addition at its price is removed + added (ON); OFF is today\'s rename pairing; an undeclared one still pairs', async (L) => {
    const rid = 'la_musa'; const src = base(rid);
    const gone = src.items.find((i) => i.key === 'noodle_02');
    const d = removed(src, 'noodle_02'); d.items.push({ key: 'noodle_nuevo', price: gone.price, display: { ...gone.display, id: 'noodle_nuevo', name: 'Noodle Nuevo', identity_id: undefined } }); d.structure.item_order.push('noodle_nuevo');
    d.deleted_ids = { ids: [stamp(rid, 'noodle_02')] };
    const live = builtOf(src, rid); const draft = builtOf(d, rid);
    const off = catalogDiff(live, draft, removalDiffOptions(live, d));
    assert.deepStrictEqual(off.renamed.map((x) => [x.from, x.to]), [['noodle_02', 'noodle_nuevo']], `${L}: OFF — today's pairing`);
    await ON(async () => {
      const on = catalogDiff(live, draft, removalDiffOptions(live, d));
      assert.deepStrictEqual([on.renamed, on.removed.map((x) => x.key), on.added.map((x) => x.key)], [[], ['noodle_02'], ['noodle_nuevo']], `${L}: ON — Quitado + the addition`);
      const undeclared = { ...d, deleted_ids: { ids: [] } };
      assert.deepStrictEqual(catalogDiff(live, draft, removalDiffOptions(live, undeclared)).renamed.map((x) => x.from), ['noodle_02'], `${L}: an undeclared removal still pairs`);
    });
  });
  await cell('CLAIM-SHAPE: removalDiffOptions reads the claim in BOTH shapes the save accepts — the portal\'s ARRAY (mergeDeletionClaim) and the stored { ids }', async (L) => {
    const rid = 'la_musa'; const src = base(rid); const live = builtOf(src, rid);
    const portal = PORTAL.mergeDeletionClaim(removed(src, 'noodle_02'), [{ deletedIds: [stamp(rid, 'noodle_02')] }]);
    assert.ok(Array.isArray(portal.deleted_ids), `${L}: premise — the portal's writer sends an ARRAY (${JSON.stringify(portal.deleted_ids)})`);
    const stored = { ...removed(src, 'noodle_02'), deleted_ids: { ids: [stamp(rid, 'noodle_02')], base_version: ACTIVE, base_generation: 0 } };
    await ON(async () => {
      const a = removalDiffOptions(live, portal); const o = removalDiffOptions(live, stored);
      assert.deepStrictEqual([a && [...a.declared], o && [...o.declared]], [['noodle_02'], ['noodle_02']], `${L}: CLAIM-ARRAY — both shapes declare the removal`);
      assert.strictEqual(removalDiffOptions(live, { ...portal, deleted_ids: [] }), null, `${L}: an empty array declares nothing`);
      assert.strictEqual(removalDiffOptions(live, { ...portal, deleted_ids: 'x' }), null, `${L}: a malformed claim declares nothing (the save refuses it)`);
    });
  });
  await cell('CLAIM-ONE-RULE: catalog/deletion-claim.claimIds IS the save\'s own declaredIds rule (edit-catalog-handler), over every shape', (L) => {
    const src = fs.readFileSync(path.join(__dirname, 'edit-catalog-handler.js'), 'utf8');
    const m = src.match(/const declaredIds = (\(next\.deleted_ids && typeof next\.deleted_ids === 'object' && !Array\.isArray\(next\.deleted_ids\)\)\n\s*\? next\.deleted_ids\.ids\n\s*: next\.deleted_ids);/);
    assert.ok(m, `${L}: premise — the save's declaredIds rule is where it was`);
    const handlerRule = new Function('next', `return ${m[1]};`);   // eslint-disable-line no-new-func
    const { claimIds } = require('./deletion-claim');
    for (const v of [['a', 'b'], [], { ids: ['a'] }, { ids: 'x' }, {}, null, undefined, 'x', 0, { ids: ['a'], base_version: 'v', base_generation: 1 }]) {
      assert.deepStrictEqual(claimIds(v), handlerRule({ deleted_ids: v }), `${L}: ${JSON.stringify(v)}`);
    }
  });
  await cell('PR3-WIRING: the save, the owner publish and the manager request diff with the SAME option (the token re-matches)', () => {
    for (const f of ['edit-catalog-handler.js', 'publish-edited-handler.js', 'publish-request.js']) {
      const src = fs.readFileSync(path.join(__dirname, f), 'latin1');
      // train/portal-structure: S2-core routes all three through THE one review diff (review-diff.js), which hands the option to catalogDiff
      const calls = (src.match(/(?:catalogDiff|reviewDiff)\(/g) || []).length;
      const withOpt = (src.match(/(?:catalogDiff|reviewDiff)\([^\n]*removalDiffOptions\(/g) || []).length;
      assert.ok(calls >= 1 && withOpt === calls, `${f}: every review-diff call passes removalDiffOptions (${withOpt}/${calls})`);
    }
  });
  // ── Codex r2 (advisor 11-12) ──
  const publishOf = async (rid, saved, token, { ack, role = 'owner' } = {}) => { const pubs = [];
    const r = await publishEditedCore({ db: saveDb(rid), authorize: async () => ({ ok: true, uid: `u_${role}`, role, actor: `${role}@x.hn` }), readActiveBuilt: async () => activeOf(rid), readDraft: async () => ({ source: saved, updateTime: T1 }),
      publishVersion: async (_db, _r, input) => { pubs.push(input); return { versionId: 'v-new', item_count: input.items.length, extra_count: Object.keys(input.extras).length }; } },
    { restaurantId: rid, token, ...(ack ? { fiscalAck: true } : {}) }, {}); return { r, pubs }; };
  await cell('B1: a removal-only publish needs no fiscalAck (ON); removal + a reprice still needs it; a non-owner is still refused; OFF is today', async (L) => {
    const rid = 'x_pizza';
    await ON(async () => {
      const { r, saved } = await save(rid, removed(base(rid), 'Carnivora'), [stamp(rid, 'Carnivora')]);
      assert.strictEqual(r.status, 200, show(r));
      const p = await publishOf(rid, saved, r.body.token);
      assert.deepStrictEqual([p.r.status, p.pubs.length], [200, 1], `${L}: removal-only publishes without the ack (${show(p.r)})`);
      const d = await publishOf(rid, saved, r.body.token, { role: 'dispatcher' });
      // G7a A1 (owner 2026-12-12, P2-13 = A): a dispatcher holds no catalog capability, so it is refused at the publish gate itself
      assert.deepStrictEqual([d.r.status, d.r.body.error, d.pubs.length], [403, 'not_authorized', 0], `${L}: only the owner publishes (${show(d.r)})`);
      const both = removed(base(rid), 'Carnivora'); const o = both.items.find((i) => i.key !== 'Carnivora' && !i.display.variantOf); o.price += 5; o.display.price = o.price;
      const { r: r2, saved: s2 } = await save(rid, both, [stamp(rid, 'Carnivora')]);
      assert.strictEqual(r2.status, 200, show(r2));
      const q = await publishOf(rid, s2, r2.body.token);
      assert.deepStrictEqual([q.r.status, q.r.body.error], [403, 'fiscal_ack_required'], `${L}: removal + a reprice keeps the ack (${show(q.r)})`);
    });
    // OFF: the switch's removal path is today's — a plain removal publish still needs the ack
    const { r, saved } = await save(rid, removed(base(rid), 'Carnivora'), [stamp(rid, 'Carnivora')]);
    assert.strictEqual(r.status, 200, show(r));
    const p = await publishOf(rid, saved, r.body.token);
    assert.deepStrictEqual([p.r.status, p.r.body.error], [403, 'fiscal_ack_required'], `${L}: OFF — today's ack (${show(p.r)})`);
  });
  await cell('Q12: the save states fiscalAckRequired: false exactly when the publish gate would waive the ack (ON + removal-only); absent otherwise', async (L) => {
    const rid = 'x_pizza';
    await ON(async () => {
      const { r } = await save(rid, removed(base(rid), 'Carnivora'), [stamp(rid, 'Carnivora')]);
      assert.strictEqual(r.body.fiscalAckRequired, false, `${L}: removal-only (${show(r)})`);
      const both = removed(base(rid), 'Carnivora'); const o = both.items.find((i) => i.key !== 'Carnivora' && !i.display.variantOf); o.price += 5; o.display.price = o.price;
      const { r: r2 } = await save(rid, both, [stamp(rid, 'Carnivora')]);
      assert.ok(r2.status === 200 && !('fiscalAckRequired' in r2.body), `${L}: removal + reprice → absent`);
    });
    const { r } = await save(rid, removed(base(rid), 'Carnivora'), [stamp(rid, 'Carnivora')]);
    assert.ok(r.status === 200 && !('fiscalAckRequired' in r.body), `${L}: OFF → absent (today's bytes)`);
  });
  // ── Codex r3 (advisor 11-12) ──
  await cell('A3: the waiver is whole-document equality — a removal beside a deny_extras change (x_pizza) or a badge_priority reversal (la_musa) asks the ack; a pure removal is waived', async (L) => {
    await ON(async () => {
      EXTRAS.authoring = true;
      try {
        const d = removed(base('x_pizza'), 'Carnivora'); d.structure.exposure.item_overrides['Crispy Bacon'] = { deny_extras: ['Salsa Roja'] };
        const { r, saved } = await save('x_pizza', d, [stamp('x_pizza', 'Carnivora')]);
        assert.strictEqual(r.status, 200, `${L}: premise — the save accepts it (${show(r)})`);
        assert.ok(!('fiscalAckRequired' in r.body), `${L}: deny_extras beside a removal → not waived`);
        const p = await publishOf('x_pizza', saved, r.body.token);
        assert.deepStrictEqual([p.r.status, p.r.body.error], [403, 'fiscal_ack_required'], `${L}: publish asks the ack (${show(p.r)})`);
      } finally { EXTRAS.authoring = false; }
      const b = removed(base('la_musa'), 'soft_01'); b.structure.badge_priority = [...b.structure.badge_priority].reverse();
      const { r: r2 } = await save('la_musa', b, [stamp('la_musa', 'soft_01')]);
      // train/portal-structure: S2-core's accounting refuses an unexplained structure change at the save itself — stricter than «not waived»
      assert.deepStrictEqual([r2.status, r2.body.error, r2.body.field], [400, 'structure_unexplained', 'structure.badge_priority'], `${L}: badge_priority beside a removal is refused outright, never waived (${show(r2)})`);
      const { r: r3 } = await save('la_musa', removed(base('la_musa'), 'soft_01'), [stamp('la_musa', 'soft_01')]);
      assert.strictEqual(r3.body.fiscalAckRequired, false, `${L}: a pure removal (its reward entry leaving) is waived`);
    });
  });
  await cell('A3-RESIDUAL (advisor RULED ACCEPTED, r4): source-only fields the BUILDER discards (structure.schema_version, an item\'s has_photo) may ride a waived removal, and never reach the published payload', () => ON(async () => {
    const rid = 'x_pizza';
    const d = removed(base(rid), 'Carnivora'); const other = d.items.find((i) => i.key !== 'Carnivora' && !i.display.variantOf);
    other.has_photo = true; d.structure.schema_version = 99;
    const { r, saved } = await save(rid, d, [stamp(rid, 'Carnivora')]);
    assert.strictEqual(r.status, 200, show(r));
    assert.strictEqual(r.body.fiscalAckRequired, false, 'the residual is waived (accepted)');
    const p = await publishOf(rid, saved, r.body.token);
    assert.deepStrictEqual([p.r.status, p.pubs.length], [200, 1], show(p.r));
    const input = p.pubs[0];
    assert.strictEqual(input.items.find((i) => i.key === other.key).has_photo, activeOf(rid).built.items.find((i) => i.key === other.key).has_photo, 'has_photo: the published item is the live one\'s');
    assert.strictEqual(input.structure.schema_version, activeOf(rid).built.structure.schema_version, 'schema_version: never published from the draft');
    assert.ok(!JSON.stringify(input).includes('"schema_version":99'), 'the draft value appears nowhere in the published payload');
  }));
  await cell('A5: a waived publish logs no fiscal_ack_by; an acknowledged one does (the publisher is the actor)', () => ON(async () => {
    const rid = 'x_pizza'; const lines = [];
    const { r, saved } = await save(rid, removed(base(rid), 'Carnivora'), [stamp(rid, 'Carnivora')]);
    const l = console.log; console.log = (...a) => { lines.push(a.join(' ')); };
    try { await publishOf(rid, saved, r.body.token); await publishOf(rid, saved, r.body.token, { ack: true }); } finally { console.log = l; }
    const pub = lines.filter((x) => x.startsWith('catalog_edit_published')).map((x) => JSON.parse(x.slice('catalog_edit_published '.length)));
    assert.strictEqual(pub.length, 2, 'premise: both publishes logged');
    assert.ok(!('fiscal_ack_by' in pub[0]) && pub[0].actor, `waived: no fiscal_ack_by, the actor logged (${JSON.stringify(pub[0])})`);
    assert.strictEqual(pub[1].fiscal_ack_by, pub[1].actor, 'acknowledged: fiscal_ack_by = the acknowledging owner');
  }));
  await cell('A4: withdrawing a saved removal restores THAT dish\'s active photo with uploads off; another pid for it, or an unrelated photo change, stays refused', () => ON(async () => {
    const rid = 'la_musa'; const pid = 'c'.repeat(32);
    const active = PS.versionPhotosDoc({ rice_03: { state: 'pid', pid } }, (q) => `https://cdn.test/${q}.jpg`).entries;
    const photos = { enabled: async () => false, readActive: async () => active, attach: async () => ({ ok: true }) };
    const stored = removed(base(rid), 'rice_03'); stored.deleted_ids = { ids: [stamp(rid, 'rice_03')], base_version: ACTIVE, base_generation: 0 };
    const back = base(rid); back.photos = { rice_03: { state: 'pid', pid } };
    const { r } = await save(rid, back, null, { photos, stored });
    assert.strictEqual(r.status, 200, `restore: ${show(r)}`);
    const wrong = base(rid); wrong.photos = { rice_03: { state: 'pid', pid: 'd'.repeat(32) } };
    const { r: r2 } = await save(rid, wrong, null, { photos, stored });
    assert.deepStrictEqual([r2.status, r2.body.error], [409, 'photo_change_disabled'], 'another pid stays refused');
    const other = base(rid); other.photos = { rice_03: { state: 'pid', pid }, noodle_02: { state: 'removed' } };
    const { r: r3 } = await save(rid, other, null, { photos, stored });
    assert.deepStrictEqual([r3.status, r3.body.error], [409, 'photo_change_disabled'], 'an unrelated photo change stays refused');
  }));
  await cell('LIVE-ORDER: switch ON — the editor read serves the live item_order and reward order ONCE (liveOrder), with or without pendingRemovals (Q-13)', () => ON(async () => {
    const rid = 'la_musa'; const live = activeOf(rid).built;
    const { saved } = await save(rid, removed(removed(base(rid), 'soft_01'), 'dimsum_01'), [stamp(rid, 'soft_01'), stamp(rid, 'dimsum_01')]);
    const e = await editor(rid, saved);
    assert.deepStrictEqual(e.body.liveOrder, { items: live.structure.item_order, rewards: live.structure.redeem_eligible_items });
    const e0 = await editor(rid, canonicalize(base(rid)));
    assert.deepStrictEqual(e0.body.liveOrder, { items: live.structure.item_order, rewards: live.structure.redeem_eligible_items }, 'Q-13: ON with no removal yet → served too (the first in-session removal has it)');
  }));
  await cell('A1+B2: pendingRemovals carries the ACTIVE photo entry (draft shape) and the dish\'s own refs (override, extras_by_item, reward position)', () => ON(async () => {
    const rid = 'la_musa'; const live = activeOf(rid).built;
    const pid = 'a'.repeat(32);
    const activeEntries = PS.versionPhotosDoc({ rice_03: { state: 'pid', pid } }, (p) => `https://cdn.test/${p}.jpg`).entries;
    const { r, saved } = await save(rid, removed(removed(base(rid), 'soft_01'), 'rice_03'), [stamp(rid, 'soft_01'), stamp(rid, 'rice_03')]);
    assert.strictEqual(r.status, 200, show(r));
    const e = await editor(rid, saved, { photoReads: { fieldsFor: async () => ({}), readActive: async (rr, vid) => { assert.strictEqual(vid, ACTIVE); return activeEntries; } } });
    const by = new Map(e.body.pendingRemovals.map((x) => [x.key, x]));
    assert.deepStrictEqual(by.get('rice_03').photo, { state: 'pid', pid }, 'A1: the active photo, as the draft map holds it');
    assert.strictEqual(by.get('soft_01').photo, null, 'A1: no photo → null');
    assert.deepStrictEqual(by.get('rice_03').refs, { item_override: live.structure.exposure.item_overrides.rice_03, extras_by_item: live.structure.extras_by_item.rice_03, redeem_index: null }, 'B2: rice_03 refs');
    assert.deepStrictEqual(by.get('soft_01').refs, { item_override: null, extras_by_item: null, redeem_index: live.structure.redeem_eligible_items.indexOf('soft_01') }, 'B2: soft_01 refs');
  }));
  await cell('B3: the source keeps its authored extras_by_item: {} — keeping the emptied map saves; deleting the field is structure_changed (assertSameAuthoredFields)', () => ON(async () => {
    const rid = 'la_musa';
    const keep = removed(base(rid), 'rice_03'); assert.deepStrictEqual(keep.structure.extras_by_item, {}, 'premise: the emptied authored map');
    const { r } = await save(rid, keep, [stamp(rid, 'rice_03')]);
    assert.strictEqual(r.status, 200, show(r));
    const drop = clone(keep); delete drop.structure.extras_by_item;
    const { r: r2 } = await save(rid, drop, [stamp(rid, 'rice_03')]);
    assert.deepStrictEqual([r2.status, r2.body.error], [400, 'structure_changed'], show(r2));
  }));
  await cell('A2: an extras_by_item: {} already published stays editable with the switch OFF (an ordinary description edit saves)', async () => {
    const rid = 'la_musa'; const src = removed(base(rid), 'rice_03');
    const live = activeOf(rid, src); live.built.structure.extras_by_item = {};   // what an ON removal published
    const ed = clone(src); ed.items.find((i) => i.key === 'noodle_02').display.desc = 'Otra';
    const { r } = await save(rid, ed, null, { live, stored: src });
    assert.strictEqual(r.status, 200, show(r));
  });
  await cell('B5: a declared removal\'s OWN photo entry may leave with uploads disabled (ON; OFF is today\'s photo_change_disabled), and the diff shows only «Quitado» (no photo line)', async (L) => {
    const rid = 'la_musa'; const pid = 'b'.repeat(32);
    const stored = base(rid); stored.photos = { rice_03: { state: 'pid', pid } };
    const photos = { enabled: async () => false, readActive: async () => PS.versionPhotosDoc({ rice_03: { state: 'pid', pid } }, (p) => `https://cdn.test/${p}.jpg`).entries, attach: async () => ({ ok: true }) };
    const draft = removed(stored, 'rice_03'); delete draft.photos;
    await ON(async () => {
      const { r } = await save(rid, draft, [stamp(rid, 'rice_03')], { photos, stored });
      assert.strictEqual(r.status, 200, `${L}: ${show(r)}`);
      assert.deepStrictEqual(r.body.diff.removed.map((x) => x.key), ['rice_03']);
      assert.deepStrictEqual(r.body.diff.changed.filter((c) => c.field === 'photo'), [], `${L}: no separate photo line`);
      const other = clone(draft); other.photos = { noodle_02: { state: 'removed' } };
      const { r: r2 } = await save(rid, other, [stamp(rid, 'rice_03')], { photos, stored });
      assert.deepStrictEqual([r2.status, r2.body.error], [409, 'photo_change_disabled'], `${L}: any OTHER photo change is still refused`);
    });
    const { r } = await save(rid, draft, [stamp(rid, 'rice_03')], { photos, stored });
    assert.deepStrictEqual([r.status, r.body.error], [409, 'photo_change_disabled'], `${L}: OFF — today (${show(r)})`);
  });
  await cell('B5-PORTAL: the same removal with the claim AS THE PORTAL SENDS IT (mergeDeletionClaim\'s ARRAY) — its photo may leave with uploads disabled (ON), the claim is stored normalized', async (L) => {
    const rid = 'la_musa'; const pid = 'b'.repeat(32);
    const stored = base(rid); stored.photos = { rice_03: { state: 'pid', pid } };
    const photos = { enabled: async () => false, readActive: async () => PS.versionPhotosDoc({ rice_03: { state: 'pid', pid } }, (p) => `https://cdn.test/${p}.jpg`).entries, attach: async () => ({ ok: true }) };
    const draft = removed(stored, 'rice_03'); delete draft.photos;
    await ON(async () => {
      const { r, saved } = await save(rid, draft, [stamp(rid, 'rice_03')], { photos, stored, shape: 'portal' });
      assert.strictEqual(r.status, 200, `${L}: CLAIM-PORTAL — ${show(r)}`);
      assert.deepStrictEqual(r.body.diff.removed.map((x) => x.key), ['rice_03'], `${L}: «Quitado»`);
      assert.deepStrictEqual(saved.deleted_ids && saved.deleted_ids.ids, [stamp(rid, 'rice_03')], `${L}: stored as { ids, … }`);
    });
  });
  if (fails.length) { console.error(`remove-product-server FAILED ${fails.length} cell(s): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`remove-product-server: OK (${n})`);
})();
