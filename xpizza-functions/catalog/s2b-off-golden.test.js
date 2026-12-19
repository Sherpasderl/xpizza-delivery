'use strict';
// S2b switch-OFF proof (PLAN-structure-S2b-r3 §8) — with MINT_OPAQUE_EXTRAS OFF (as shipped) and no affected extra, every payload the
// slice touches is BYTE-IDENTICAL to the base (S3 e97f70f2): both brands, the REAL writers and readers, compared against a golden
// CAPTURED by running these same scenarios on the base handlers (`node catalog/s2b-off-golden.test.js --capture <base xpizza-functions>`):
//   PUBLISH  the version metadata + docs, the snapshot, the pointer and the reserved keys (the whole store) + both mirror payloads
//   ROLLBACK a second (price-edited) version published, then rolled back: the store + the mirror payload
//   SERVED   the public-menu body, representation version and the etag formula over them (the identity overlay on)
//   TABLES   the pricing tables, their labels (the symbol) and key mode, the encoded mirror tables; LAST_GOOD the injected last-good rung
//   EXTRA_ALLOC the REAL extras allocator: a fresh extra, an i_… named one (OFF accepts), a retired name re-added (name_needs_new_id)
//   + PUBLISH / ROLLBACK carry the REAL RTDB mirror writer's encoded writes; the tip re-runs everything with the switch ON (before any mint)
//   CAPP     the customer app's request body (the real adaptMenu → createCart → serialize) and its items_text
//   INTAKE   resolveLines (with any items_text: no derivation without an affected extra), the server total, the quote fingerprint
//   FACTURA  pricedLineItems; REORDER normalizeReorderItemsWithPrices
//   SAVE     the source doc a price edit writes; the refusal of a new dish named like a minted key (`i_abcdefghijkl`)
//   RESET    the source doc a reset to live writes
// Run: node catalog/s2b-off-golden.test.js
const assert = require('assert');
const path = require('path');
const fs = require('fs');
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'x'.repeat(32);
const capIdx = process.argv.indexOf('--capture');
const FN = capIdx > 0 ? path.resolve(process.argv[capIdx + 1]) : path.join(__dirname, '..');
const GOLDEN = path.join(__dirname, 's2b-off.golden.json');
const R = (rel) => require(path.join(FN, rel));
// ON-before-first-mint (Codex S2b r1 P2-7): the tip runs every scenario a SECOND time with the dark switch ON — no affected identity yet ⇒
// the same bytes. The base has no switch module (captured once).
const SW = { on: false };
if (fs.existsSync(path.join(FN, 'catalog/extra-identity.js'))) { const p = require.resolve(path.join(FN, 'catalog/extra-identity')); const real = require(p); require.cache[p] = { id: p, filename: p, loaded: true, exports: { ...real, extraIdentityCapabilities: () => ({ mintExtras: SW.on }) } }; }
const APP = (rel) => require(path.join(FN, '..', 'customer-app', rel));
const { makeDb } = require('./firestore-fake');   // the TEST DOUBLE is the tip's, for the capture too (it is not the subject; a batch commits at ONE time, as Firestore does — 5f 11-13)
const MP = R('menu-pricing');
const { makeRtdbMirror } = R('catalog/mirror-rtdb');
const { createSnapshotFallback } = R('catalog/snapshot-fallback');
const { allocateExtras } = R('catalog/extras-allocate');
const { publishVersion, rollbackVersion, previewVersion } = R('catalog/catalog-publish');
const { buildSourceCandidate } = R('catalog/candidate-validate');
const { buildPublicMenu } = R('catalog/public-menu');
const { buildSourceFromCode } = R('tools/seed-source-store');
const { createCatalogReader } = R('catalog/catalog');
const { createPricingResolver } = R('catalog/pricing-tables');
const CF = R('catalog/catalog-firestore');
const { resolveLines } = R('catalog/resolve-lines');
const { computeServerTotal } = R('menu-pricing');
const { encodeMirrorTables } = R('catalog/mirror-keys');
const { normalizeCartForFingerprint, cartFingerprint } = R('quote-token');
const { pricedLineItems } = R('factura/pricing');
const { normalizeReorderItemsWithPrices } = R('reorder-normalize');
const { editCatalogCore } = R('catalog/edit-catalog-handler');
const { resetDraftToLiveCore } = R('catalog/reset-draft');
const { sourceRefOf, encodeUpdateTime } = R('catalog/source-store');
const { adaptMenu } = APP('capp-menu.js');
const { createCart } = APP('capp-cart.js');
const { serialize } = APP('capp-serialize.js');

const clone = (o) => JSON.parse(JSON.stringify(o));
const quiet = async (f) => { const l = console.log, w = console.warn, e = console.error; console.log = console.warn = console.error = () => {}; try { return await f(); } finally { console.log = l; console.warn = w; console.error = e; } };
// canonical JSON: sorted keys, Timestamps as millis, Maps / Sets as sorted entries
const canon = (v) => {
  if (v && typeof v.toMillis === 'function') return { $ts: v.toMillis() };
  if (v instanceof Map) return { $map: [...v.entries()].map(([k, x]) => [k, canon(x)]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))) };
  if (v instanceof Set) return { $set: [...v].map(canon).sort() };
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v).sort()) o[k] = canon(v[k]); return o; }
  return v;
};
const dump = (db) => canon(Object.fromEntries([...db._raw.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([p, d]) => [p, { data: d.data, updateTime: d.updateTime }])));
const inputOf = (rid, src, sha) => { const { inputs, built } = buildSourceCandidate(rid, src);
  return { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: sha, ...(built.key_mode == null ? {} : { key_mode: built.key_mode }), ...(built.extras_model == null ? {} : { extras_model: built.extras_model }), ...(built.frozen_keys == null ? {} : { frozen_keys: built.frozen_keys }) }; };
const owner = async () => ({ ok: true, uid: 'u_owner', role: 'owner', actor: 'o@x.hn' });

async function scenarios(rid) {
  const out = {};
  const seed = buildSourceFromCode(rid);
  const db = makeDb(); const mirrors = [];
  const rtdbWrites = []; const fakeRtdb = { ref: (p) => ({ set: async (v) => { const { at: _at, ...rest } = v; rtdbWrites.push({ path: p, value: canon(clone(rest)) }); } }) };   // the REAL encoder's write (its wall-clock `at` aside)
  const realMirror = makeRtdbMirror(fakeRtdb);
  const mirror = async (r, payload) => { mirrors.push(canon(clone(payload))); await realMirror(r, payload); };
  const v1 = (await quiet(() => publishVersion(db, rid, inputOf(rid, seed, 'off1'), { mirror, expected: { activeVersionId: null } }))).versionId;
  out.PUBLISH = { store: dump(db), mirrors: mirrors.splice(0), rtdb: rtdbWrites.splice(0) };
  const m = await quiet(() => buildPublicMenu(db, rid, { known: new Set(['x_pizza', 'la_musa']), isActive: async () => true }));
  // the etag hashes the body, whose identity overlay carries the registry's random ids: compared as the FORMULA (an equal body ⇒ an equal etag)
  const etagOfBody = m.etag === `"${require('crypto').createHash('sha256').update(`${rid} ${m.representation_version} ${R('catalog/canonical-json').canonicalJson(m.body)}`).digest('hex')}"`;
  out.SERVED = { body: canon(m.body), representation_version: m.representation_version, etag_is_sha256_of_rid_representation_body: etagOfBody };
  const reader = createCatalogReader({ getRestaurantDocs: (r) => CF.getRestaurantDocs(db, r) });
  const tables = await quiet(() => createPricingResolver({ reader, alarm: () => {} }).getPricingTables(rid));
  const labels = MP.labelsOfTables(tables) || null;   // the labels live under a non-enumerable symbol (Codex S2b r1 P2-7)
  out.TABLES = { tables: canon(tables), labels: canon(labels), keyMode: MP.keyModeOfTables(tables) || null, mirror: canon(encodeMirrorTables(tables.menu, tables.extras, labels)) };
  // the LAST-GOOD rung: recorded on the happy path, served when the mirror is unreadable
  { const fb = createSnapshotFallback({ mirrorReader: async () => null, alarm: () => {} });
    fb.recordActive(rid, 'v-off', 1); fb.recordGood(rid, { versionId: 'v-off', seq: 1, menu: tables.menu, extras: tables.extras, keyMode: MP.keyModeOfTables(tables), labels });
    out.LAST_GOOD = canon(await fb.snapshotFor(rid)); }
  // the customer app's cart: a dish with one extra ×2, the same dish with another ×1, a plain dish
  const menu = adaptMenu({ rid: m.rid, representation_version: m.representation_version, menu: clone(m.body) });
  const d = menu.dishes.find((x) => !x.launcher && menu.extrasFor(x.key).length >= 2); const [e1, e2] = menu.extrasFor(d.key);
  const p = menu.dishes.find((x) => !x.launcher && x.key !== d.key);
  const cart = createCart(menu); cart.add(d.key, [e1.key], 2); cart.add(d.key, [e2.key], 1); cart.inc(p.key);   // one extra per configuration: the serializer orders a line's extras by the registry's (random) extra id
  const body = serialize(cart, menu);
  out.CAPP = canon(body);
  const judged = clone(body); judged.items_text = 'cualquier texto';
  const rl = resolveLines(rid, judged, tables);
  const total = computeServerTotal(clone(body.items), rid, tables);
  const MPK = R('menu-pricing'); const norm = normalizeCartForFingerprint(clone(body.items), rid, typeof MPK.keyModeOfTables === 'function' ? MPK.keyModeOfTables(tables) : tables.keyMode);   // B5: the fingerprint keys by the tables' stated mode (no default)
  out.INTAKE = { resolve: canon(rl), total: canon(total), fingerprint: norm ? cartFingerprint(norm, null) : null };
  out.FACTURA = canon(pricedLineItems(clone(body.items), tables.menu, tables.extras, labels, tables.versionId));
  out.REORDER = canon(normalizeReorderItemsWithPrices(clone(body.items), rid, tables));
  // a second (price-edited) version, then rolled back to the first
  const edited = clone(seed); edited.items[0].price += 10; edited.items[0].display.price = edited.items[0].price;
  const v2 = (await quiet(() => publishVersion(db, rid, inputOf(rid, edited, 'off2'), { mirror, expected: { activeVersionId: v1 } }))).versionId;
  await quiet(() => rollbackVersion(db, rid, v1, { mirror, expected: { activeVersionId: v2 } }));
  out.ROLLBACK = { store: dump(db), mirrors: mirrors.splice(0), rtdb: rtdbWrites.splice(0) };
  // reset the (edited) draft to live
  { const ref = sourceRefOf(db, rid); await ref.set(edited); const snap = await ref.get();
    const r = await quiet(() => resetDraftToLiveCore({ db, authorize: owner, readActiveVersionId: async () => v1, previewVersion, toPrecondition: () => snap.updateTime },
      { restaurantId: rid, expectedRevision: encodeUpdateTime(snap.updateTime) }, {}));
    out.RESET = { status: r.status, source: canon((await ref.get()).data()) }; }
  // the save: a price edit's written source doc; a new dish named like a minted key is refused as today
  const T0 = '2026-10-24T10:00:00.000000Z'; const T1 = '2026-10-24T11:00:00.000000Z';
  const saveDb = () => { const state = { source: { data: clone(seed), updateTime: T0 } };
    const doc = (pth) => ({ get: async () => { if (state.docs && state.docs[pth]) { const d = clone(state.docs[pth]); return { exists: true, data: () => d }; } if (pth === `restaurants/${rid}/meta/source`) { const f = clone(state.source.data); return { exists: true, data: () => f, updateTime: state.source.updateTime }; }
      if (pth === `restaurants/${rid}/meta/active_version`) return { exists: true, data: () => ({ version: 'v-off', generation: 0 }) }; return { exists: false, data: () => ({}) }; },
    set: async (data) => { if (pth !== `restaurants/${rid}/meta/source`) { (state.docs = state.docs || {})[pth] = clone(data); return { writeTime: T1 }; } state.source = { data, updateTime: T1 }; return { writeTime: T1 }; },   // path-aware: only meta/source is the draft (S3's meta/pending_summary is its own doc)
    update: async (data, pre) => { if (!pre || pre.lastUpdateTime !== state.source.updateTime) { const e = new Error('FAILED_PRECONDITION'); e.code = 9; throw e; } state.source = { data, updateTime: T1 }; return { writeTime: T1 }; } });
    return { state, collection: (c) => ({ doc: (dd) => ({ collection: (c2) => ({ doc: (d2) => doc(`${c}/${dd}/${c2}/${d2}`) }), get: async () => ({ exists: true, data: () => ({}) }) }) }) }; };
  const liveRead = async () => { const { inputs, built } = buildSourceCandidate(rid, seed); return { built: { ...built, extras: inputs.extras }, versionId: 'v-off', extraRecords: built.extras }; };
  const strip = (b) => { const c = clone(b); delete c.token; delete c.updateTime; return canon(c); };
  { const sdb = saveDb(); const r = await quiet(() => editCatalogCore({ db: sdb, authorize: owner, readActiveBuilt: liveRead }, { restaurantId: rid, source: edited, baseSourceUpdateTime: T0 }, {}));
    out.SAVE = { status: r.status, body: strip(r.body), stored: canon(sdb.state.source.data) }; }
  { const named = clone(seed); const t = clone(named.items[named.items.length - 1]); t.display.name = 'i_abcdefghijkl'; delete t.display.identity_id;
    if (rid === 'la_musa') { t.display.id = 'zz_off_new'; t.key = 'zz_off_new'; } else { t.key = 'i_abcdefghijkl'; t.display.id = Math.max(...named.items.map((y) => Number(y.display.id) || 0)) + 1; }
    named.items.push(t); named.structure.item_order.push(t.key);
    const sdb = saveDb(); const r = await quiet(() => editCatalogCore({ db: sdb, authorize: owner, readActiveBuilt: liveRead }, { restaurantId: rid, source: named, baseSourceUpdateTime: T0 }, {}));
    out.SAVE_OPAQUE_NAME = { status: r.status, body: strip(r.body) }; }
  // EXTRA allocations / refusals through the REAL allocator (Codex S2b r1 P2-7): a fresh extra, an extra named like an opaque key (OFF
  // accepts it), and a RETIRED extra name re-added (name_needs_new_id)
  { const keyMode = rid === 'la_musa' ? 'id' : 'name'; const g = seed.extras[0].display.cat;
    const inc = clone(seed); inc.extras.push({ ref: 'tmp:off-gold-0001', price: 15, display: { name: 'Nueva Salsa Off', cat: g, price: 15 } }, { ref: 'tmp:off-gold-0002', price: 16, display: { name: 'i_abcdefghijkl', cat: g, price: 16 } });
    const call = (incoming, live, reserved) => { try { return { ok: true, source: canon(allocateExtras({ incoming, activeExtras: live.extras, activeItems: live.items, keyMode, reserved, switchOn: true, mintExtras: SW.on }).source) }; } catch (e) { return { ok: false, code: e.code || String(e.message).slice(0, 80) }; } };
    const gone = seed.extras[0]; const live = clone(seed); live.extras = live.extras.slice(1);
    for (const f of ['extras_by_category', 'extras_by_item']) if (live.structure[f]) for (const v of Object.values(live.structure[f])) if (Array.isArray(v)) { const i = v.indexOf(gone.key); if (i >= 0) v.splice(i, 1); }
    if (Array.isArray(live.structure.extra_order)) live.structure.extra_order = live.structure.extra_order.filter((k) => k !== gone.key);
    if (Array.isArray(live.structure.redeem_eligible_extras)) live.structure.redeem_eligible_extras = live.structure.redeem_eligible_extras.filter((k) => k !== gone.key);
    const readd = clone(live); readd.extras.push({ ref: 'tmp:off-gold-0003', price: gone.price, display: { name: gone.display.name, cat: gone.display.cat, price: gone.price } });
    const derived = keyMode === 'id' ? R('catalog/add-product').slugify(gone.display.name) : gone.display.name;
    out.EXTRA_ALLOC = { fresh: call(inc, seed, new Map()), retired: call(readd, live, new Map([[derived, ['extra']]])) }; }
  return normalize(out);
}
// the run-to-run noise, named — never a content byte: the registry's random identity ids (→ their kind + legacy key, from the registry
// docs themselves), the identity-evidence digests over them (→ vid#n), the version ids' content-hash suffix order (→ v#1, v#2 by first appearance) and wall-clock ISO stamps
function normalize(out) {
  let text = JSON.stringify(out);
  const ids = new Map();
  for (const st of [out.PUBLISH.store, out.ROLLBACK.store]) for (const [p, d] of Object.entries(st)) {
    const m = /^restaurants\/[^/]+\/identity\/([^/]+)\/ids\/([^/]+)$/.exec(p);
    if (m && d.data && typeof d.data.legacy_key === 'string') ids.set(m[2], `ID<${m[1]}:${d.data.legacy_key}>`);
  }
  for (const [id, name] of [...ids.entries()].sort((a, b) => b[0].length - a[0].length)) text = text.split(id).join(name);
  const vs = []; text = text.replace(/v-\d{13}-[0-9a-f]{12}/g, (v) => { let i = vs.indexOf(v); if (i < 0) { vs.push(v); i = vs.length - 1; } return `v#${i + 1}`; });
  text = text.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, '<iso>');
  const vids = []; text = text.replace(/"vid":"([A-Za-z0-9_-]{43})"/g, (_, v) => { let i = vids.indexOf(v); if (i < 0) { vids.push(v); i = vids.length - 1; } return `"vid":"vid#${i + 1}"`; });   // the evidence digest over those random ids
  return canon(JSON.parse(text));   // re-sorted: the renamed keys' order no longer follows the random ids
}

(async () => {
  const now = {};
  for (const rid of ['x_pizza', 'la_musa']) now[rid] = await scenarios(rid);
  let on = null;
  if (capIdx < 0 && fs.existsSync(path.join(FN, 'catalog/extra-identity.js'))) { SW.on = true; try { on = {}; for (const rid of ['x_pizza', 'la_musa']) on[rid] = await scenarios(rid); } finally { SW.on = false; } }
  const text = JSON.stringify(now, null, 1) + '\n';
  if (capIdx > 0) { fs.writeFileSync(GOLDEN, text); console.log(`s2b-off-golden: CAPTURED from ${FN} → ${path.relative(process.cwd(), GOLDEN)} (${text.length} bytes)`); return; }
  // PLAN-3a-capp-member-reads (3) — the representation marker advanced 1d.3 → 1d.4 AFTER this base (the body may carry dish_stats).
  // PEELED like an inverse layer, asserted first: SERVED must be exactly 1d.4 with NO dish_stats in its body (this harness passes no
  // stats reader, so the decoration is omitted), then the marker reads as the base's 1d.3; every other SERVED byte stays pinned.
  // Codex capp-offers r1 P2 (documented): this bump is dish-stats' APPROVED 1d.3 → 1d.4, and it is the ONLY reason every ETag moves
  // between the base and this head. The offers decoration adds NO bump (PLAN-3a-capp-offers-read Q-A; offers-serve.test.js pins
  // REPRESENTATION_VERSION) and, OFF, adds no byte: with the marker peeled, every SERVED body below is the base's, byte for byte.
  for (const [label, set] of [['OFF', now], ['ON', on]]) if (set) for (const rid of Object.keys(set)) if (set[rid].SERVED) {
    assert.strictEqual(set[rid].SERVED.representation_version, '1d.4', `🔴 ${label} ${rid} SERVED: the (3) peel expects 1d.4`);
    assert.ok(!('dish_stats' in set[rid].SERVED.body), `🔴 ${label} ${rid} SERVED: no dish_stats without a stats reader`);
    set[rid].SERVED = { ...set[rid].SERVED, representation_version: '1d.3' };
  }
  const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  let n = 0;
  // PLAN-3a-capp-member-reads (4) R2.7 — the reorder price snapshot became v:2 AFTER this base (e97f70f2 captured S-D's v:1). The
  // delta is PEELED, exactly like an inverse layer, so every other REORDER byte stays pinned to the base: each snapshot must be v:2,
  // and each line's `extras` must be EXACTLY the recipe line's options as { k } entries (absent when the line has none); then v → 1 and
  // extras dropped. Anything else — a v:1 snapshot, a stray key, extras on an option-less line — fails here. (The c values are pinned
  // by reorder-price-snapshot.test.js.)
  const peelSnapV2 = (x, where) => {
    if (!x || !x.snapshot) return x;
    assert.strictEqual(x.snapshot.v, 2, `🔴 ${where}: the (4) peel expects a v:2 snapshot`);
    const lines = x.snapshot.lines.map((l, i) => {
      const opts = (x.items[i] && x.items[i].options) || [];
      if (!opts.length) { assert.ok(!('extras' in l), `🔴 ${where}: line ${i} has no options ⇒ no extras`); return l; }
      assert.deepStrictEqual(Object.keys(l).sort(), ['extras', 'line_cents', 'unit_cents'], `🔴 ${where}: line ${i} keys`);
      assert.deepStrictEqual(l.extras.map((e) => Object.keys(e).sort().join()), opts.map(() => 'c,k'), `🔴 ${where}: line ${i} extras are { k, c } entries`);
      assert.deepStrictEqual(l.extras.map((e) => e.k), opts.map((o) => (o.name !== undefined ? o.name : o.id)), `🔴 ${where}: line ${i} extras k = the recipe options`);
      const { extras, ...rest } = l; return rest;
    });
    return canon({ ...x, snapshot: { ...x.snapshot, v: 1, lines } });
  };
  for (const [label, set] of [['OFF', now], ['ON', on]]) if (set) for (const rid of Object.keys(set)) if (set[rid].REORDER) set[rid].REORDER = peelSnapV2(set[rid].REORDER, `${label} ${rid} REORDER`);
  assert.ok(Object.values(golden).some((g) => g.REORDER && g.REORDER.snapshot && g.REORDER.snapshot.v === 1), 'premise: the base golden holds S-D\'s v:1 snapshot (the peel is not vacuous)');
  /* ── B5 (commit B): the code seed STATES its pricing pair and its weekend policy. So every document that carries a source, a version
     record, a snapshot or a mirror payload gains exactly those two fields, and the three content hashes computed over them change.
     NOTHING ELSE may differ from the base bytes. The peel removes exactly that delta from the tip's side — each removed leaf is
     asserted for its VALUE first, each replaced hash for its shape — and the set of peeled paths is PINNED below, so a difference
     this does not explain still fails the byte comparison, and a peel that stops finding one of them fails the pin. ── */
  const B5_FIELDS = { extras_model: 'model', extrasModel: 'model', weekend_policy: 'policy', weekendPolicy: 'policy' };
  const B5_HASHES = new Set(['content_hash', 'ch', 'sourceHash']);
  const WP = require('./weekend-policy'); const seedModel = (rid) => require('./form-menu-source').codeSeedPairOf(rid).extras_model;
  const peelB5 = (set, label) => {
    const seen = new Set();
    for (const rid of Object.keys(golden)) for (const k of Object.keys(golden[rid])) {
      (function walk(x, y, p) {
        if (!x || typeof x !== 'object' || !y || typeof y !== 'object') return;
        for (const key of Object.keys(x)) {
          const at = `${p}/${key}`; const pat = `${k}${at}`.replace(new RegExp(`/${rid}(?=/|$)`, 'g'), '/R').replace(/\/g0+\d+(?=\/|$)/g, '/G').replace(/\/\d+(?=\/|$)/g, '/#');
          if (B5_FIELDS[key] && !Object.prototype.hasOwnProperty.call(y, key)) {
            if (B5_FIELDS[key] === 'model') assert.strictEqual(x[key], seedModel(rid), `🔴 S2B-B5-DELTA ${label} ${rid} ${k}${at}: the added extras model is the seed's own`);
            else assert.ok(WP.isStatement(x[key]) || (x[key] && x[key].authored === true && WP.readPublished(x[key])), `🔴 S2B-B5-DELTA ${label} ${rid} ${k}${at}: the added weekend policy is the statement or its published wrapper (${JSON.stringify(x[key]).slice(0, 80)})`);
            delete x[key]; seen.add(pat);
          } else if (B5_HASHES.has(key) && typeof x[key] === 'string' && typeof y[key] === 'string' && x[key] !== y[key]) {
            assert.ok(x[key].length === y[key].length && /^[A-Za-z0-9_-]+$/.test(x[key]), `🔴 S2B-B5-DELTA ${label} ${rid} ${k}${at}: a content hash of the same shape`);
            x[key] = y[key]; seen.add(pat);
          } else walk(x[key], y[key], at);
        }
      })(set[rid][k], golden[rid][k], '');
    }
    return [...seen].sort();
  };
  const B5_DELTA = [
    'EXTRA_ALLOC/fresh/source/extras_model', 'EXTRA_ALLOC/fresh/source/structure/weekend_policy',
    ...['PUBLISH', 'ROLLBACK'].flatMap((sc) => [`${sc}/mirrors/#/extrasModel`, `${sc}/mirrors/#/weekendPolicy`, `${sc}/rtdb/#/value/extras_model`, `${sc}/rtdb/#/value/weekend_policy`,
      `${sc}/store/restaurants/R/identity_evidence/G/data/ch`, `${sc}/store/restaurants/R/meta/active_snapshot/data/extras_model`, `${sc}/store/restaurants/R/meta/active_snapshot/data/weekend_policy`]),
    ...[['PUBLISH', 'v#1'], ['ROLLBACK', 'v#1'], ['ROLLBACK', 'v#2']].flatMap(([sc, v]) => ['data/content_hash', 'data/extras_model', 'data/weekend_policy', 'meta/menu_structure/data/weekend_policy'].map((t) => `${sc}/store/restaurants/R/versions/${v}/${t}`)),
    'RESET/source/extras_model', 'RESET/source/structure/weekend_policy',
    'SAVE/body/source/extras_model', 'SAVE/body/source/structure/weekend_policy', 'SAVE/body/sourceHash', 'SAVE/stored/extras_model', 'SAVE/stored/structure/weekend_policy',
  ].sort();
  assert.deepStrictEqual(peelB5(now, 'OFF'), B5_DELTA, '🔴 S2B-B5-DELTA OFF: the tip differs from the base bytes by EXACTLY the B5 fields and the hashes over them');
  if (on) assert.deepStrictEqual(peelB5(on, 'ON'), B5_DELTA, '🔴 S2B-B5-DELTA ON: the same delta, nothing more');
  console.log(`  ✓ ${++n} B5 delta: exactly ${B5_DELTA.length} path patterns (the pair, the weekend policy, three content hashes) — each value asserted, the set pinned`);
  for (const rid of Object.keys(golden)) for (const k of Object.keys(golden[rid])) {
    assert.deepStrictEqual(now[rid][k], golden[rid][k], `🔴 S2B-OFF ${rid} ${k}: differs from the base (e97f70f2) bytes`);
    console.log(`  ✓ ${++n} ${rid} ${k} byte-identical to the base`);
    if (on && k === 'EXTRA_ALLOC') {   // the allocator WITH the switch (Codex S2b r2 P2-7): a fresh / i_… extra allocates as today; the retired name now MINTS (the first mint)
      assert.deepStrictEqual(on[rid][k].fresh, golden[rid][k].fresh, `🔴 S2B-ON-BEFORE-MINT ${rid} EXTRA_ALLOC.fresh differs from the base bytes`);
      const m = on[rid][k].retired; assert.ok(m.ok === true && m.source && m.source.frozen_extra_keys && Object.values(m.source.frozen_extra_keys).some((e) => e.minted === true), `S2B-ON ${rid}: the retired name mints with the switch ON (${JSON.stringify(m).slice(0, 160)})`);
      console.log(`  ✓ ${++n} ${rid} ${k} ON: fresh byte-identical, the retired name mints`);
    } else if (on) { assert.deepStrictEqual(on[rid][k], golden[rid][k], `🔴 S2B-ON-BEFORE-MINT ${rid} ${k}: the switch ON with no affected identity differs from the base bytes`); console.log(`  ✓ ${++n} ${rid} ${k} ON-before-first-mint byte-identical`); }
  }
  assert.deepStrictEqual(Object.keys(now).map((r) => Object.keys(now[r]).sort()), Object.keys(golden).map((r) => Object.keys(golden[r]).sort()), 'the same scenarios as the golden');
  console.log(`s2b-off-golden: OK (${n})`);
})().catch((e) => { console.error('s2b-off-golden FAILED:', e && e.message); process.exit(1); });
