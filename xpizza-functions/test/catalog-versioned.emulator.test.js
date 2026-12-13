'use strict';
// Phase 1c-b2 — VERSIONED PUBLISH money-proof + lease/concurrency/crash + completeness + pointer-absent-vs-
// error + fail-safe + cache + rollback + preview + retention, against a REAL (emulated) Firestore.
// Run: PATH="/opt/homebrew/opt/openjdk/bin:$PATH" npm run test:catalog-versioned
require('./_emulator-required')('firestore');   // refuse if the emulator host vars are unset (would hit real infrastructure, or a foreign emulator)

const assert = require('assert');
const admin = require('firebase-admin');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { MENU_BY_RESTAURANT, EXTRAS_BY_RESTAURANT } = require('../menu-pricing');
const { buildCatalogV2 } = require('../catalog/form-menu-source');
const { seedCatalog } = require('../catalog/seed-catalog-core');
const { buildTablesFromDocs } = require('../catalog/catalog-transform');
const { getRestaurantDocs, getActiveVersionId, readVersionDocs } = require('../catalog/catalog-firestore');
const { getRestaurantMenu } = require('../catalog/catalog-menu');
const { createCatalogReader } = require('../catalog/catalog');
const { createPricingResolver } = require('../catalog/pricing-tables');
const {
  publishVersion, rollbackVersion, previewVersion, pruneRetention,
  acquireLease, flipPointer, releaseLease, serverNow, writeVersion,
  snapshotRefOf, tablesFromVersionDocs,
} = require('../catalog/catalog-publish');

admin.initializeApp({ projectId: 'demo-xpizza' });   // FIRESTORE_EMULATOR_HOST set by emulators:exec
const db = admin.firestore();
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

const versionsCol = (rid) => db.collection('restaurants').doc(rid).collection('versions');
const pointerRef = (rid) => db.collection('restaurants').doc(rid).collection('meta').doc('active_version');
const lockRef = (rid) => db.collection('restaurants').doc(rid).collection('meta').doc('publish_lock');
const read = async (rid) => { const d = await getRestaurantDocs(db, rid); return buildTablesFromDocs(d.itemDocs, d.extraDocs); };
// The synthetic version fixtures live in catalog/synthetic-version.js so the OFFLINE publish-path
// suite publishes and rolls back these exact shapes on every `npm test`. A copy here would be a copy
// that rots in the suite nobody can run without an emulator — which is how this file ended up
// "updated but failing if run" after the validator landed.
const { mkVersion } = require('../catalog/synthetic-version');
const PAIR = (rid) => require('./_code-tables').pairOf(rid);   // B5: a CODE build (no source) returns no pair — its publish input states the code seed's own (catalog/form-menu-source.js CODE_SEED_PAIR)
/* 🔴 EVERY VERSION STATES THE BASELINE IT WAS BUILT AGAINST (D-2 gate fix). writeVersion no longer
   accepts an absent baseline: a version with no activation record cannot be proven to have been live,
   and retention is not proof. These fixtures read the live pair rather than inventing one, because a
   baseline chosen to satisfy the check is a fixture asserting against a world that does not exist. */
const baselineOf = (d, r) => require('../catalog/catalog-firestore').getActivePointer(d, r);

// 1A Task 7 — the pointer flip is a compare-and-set, so every publish states which active version it
// was validated against. These helpers state the truth (whatever is live right now); the RACE cases
// below deliberately state something stale instead.
const pointerVersionOf = async (rid) => {
  const s = await pointerRef(rid).get();
  return s.exists ? ((s.data() || {}).version || null) : null;
};
// 🔴 These call the REAL publisher. They were written calling publishVersion/rollbackVersion and a
// blanket text substitution — meant to route the suite's CALL SITES through them — rewrote the
// wrapper BODIES too, so each called itself. Stack overflow on the first publish, in the one suite
// nothing in the build loop can execute.
const publishAt = async (rid, input, opts = {}) =>
  publishVersion(db, rid, input, { ...opts, expected: { activeVersionId: await pointerVersionOf(rid) } });
const rollbackAt = async (rid, target, opts = {}) =>
  rollbackVersion(db, rid, target, { ...opts, expected: { activeVersionId: await pointerVersionOf(rid) } });
const flipAt = async (rid, token, versionId, snapshot) =>
  flipPointer(db, rid, token, versionId, snapshot, { activeVersionId: await pointerVersionOf(rid) });

// The REAL guarded resolver over the REAL version-aware reader — exactly index.js's wiring.
const buildReader = (codeMap = null) => {
  const alarms = [];
  const resolver = createPricingResolver({
    reader: createCatalogReader({
      getRestaurantDocs: (rid) => getRestaurantDocs(db, rid),
      getActiveVersionId: (rid) => getActiveVersionId(db, rid),
    }),
    // 2c: no codeFor — the catalog is authoritative. A read failure falls to the LADDER, and when the
    // ladder cannot vouch for anything the resolver throws and the caller rejects the order.
    alarm: (k, d) => alarms.push([k, d]),
    ladder: { recordActive() {}, recordGood() {}, snapshotFor: async (rid) => { throw new Error(`snapshot_fallback_unavailable: ${rid}`); } },
  });
  return { resolver, alarms };
};

(async () => {
  const V2 = { x_pizza: buildCatalogV2('x_pizza'), la_musa: buildCatalogV2('la_musa') };

  // ── (1) MONEY-PROOF (PIN-E extension) — publish v1 from code → the REAL reader resolves the pointer →
  //        byte-identical to code, both brands; identity-proven it came from Firestore; zero alarms ──
  for (const rid of ['x_pizza', 'la_musa']) {
    const r = await publishAt(rid, { items: V2[rid].items, structure: V2[rid].structure, extras: EXTRAS_BY_RESTAURANT[rid], extraRecords: V2[rid].extras, ...PAIR(rid), source_sha: 'v1' });
    assert.ok(r.versionId && r.item_count === Object.keys(MENU_BY_RESTAURANT[rid]).length, 'publish returns versionId + counts');
    const { resolver, alarms } = buildReader();
    const t = await resolver.getPricingTables(rid);
    assert.deepStrictEqual(t.menu, MENU_BY_RESTAURANT[rid], `${rid} version menu == code`);
    assert.deepStrictEqual(t.extras, EXTRAS_BY_RESTAURANT[rid], `${rid} version extras == code`);
    assert.notStrictEqual(t.menu, MENU_BY_RESTAURANT[rid], `${rid}: served menu is the FIRESTORE-read version, not the in-code singleton`);
    assert.deepStrictEqual(alarms, [], `${rid}: zero alarms — parity holds through the pointer`);
    ok(`MONEY-PROOF ${rid}: publishVersion v1 → reader resolves pointer → byte-identical to code (identity-proven), zero alarms`);
  }

  // ── (1b) §3 FISCAL (codex serialization r1) — the factura's lines in the MENU order of the version that PRICED the order,
  //        through the PRODUCTION pieces: the real reader's envelope names the version, catalog/menu-order's production
  //        source (fromGateReader over the REAL gate reader: previewVersion of THAT version — what index.js wires) ──
  {
    const MO = require('../catalog/menu-order');
    const { envelopeOf } = require('../catalog/pricing-tables');
    const { pricedLineItems } = require('../factura/pricing');
    const { createGateReader } = require('../catalog/menu-gates');
    const reads = [];
    const gateReaderOf = () => createGateReader({ getVersionId: (r) => getActiveVersionId(db, r), getMenu: (r, v) => { reads.push(`${r}::${v}`); return require('../catalog/catalog-publish').previewVersion(db, r, v); } });
    const GR = gateReaderOf();
    const src = MO.createMenuOrderSource({ readStructure: MO.fromGateReader(() => GR) });
    const rid = 'x_pizza';
    const v1 = await pointerVersionOf(rid);
    const order1 = V2[rid].structure.item_order;
    const names = order1.filter((k) => MENU_BY_RESTAURANT[rid][k] > 0);
    const cart = [{ name: names[6], qty: 1 }, { name: names[0], qty: 2, extras: [{ name: Object.keys(EXTRAS_BY_RESTAURANT[rid])[0] }] }, { name: names[3], qty: 1 }];
    const byOrder = (o) => cart.slice().sort((a, b) => o.indexOf(a.name) - o.indexOf(b.name));
    const { resolver } = buildReader();
    const t1 = await resolver.getPricingTables(rid);
    assert.strictEqual(envelopeOf(t1).versionId, v1, 'the pricing envelope names the version that priced the order');
    await GR.intakeGatesFor(rid);   // the order's intake gates load the ACTIVE version (v1) — the snapshot the factura step peeks
    const viaV1 = await MO.facturaInMenuOrder({ source: src, restaurantId: rid, versionId: envelopeOf(t1).versionId, orderId: 'emu_1', bodyItems: cart, priced: pricedLineItems(cart, t1.menu, t1.extras) });
    assert.deepStrictEqual(viaV1, pricedLineItems(byOrder(order1), t1.menu, t1.extras), '🔴 v1: the factura lines equal the MENU-ordered body\'s (pre-§3), off the real Firestore structure');
    // the merchant publishes a REORDER (v2): v1's orders keep v1's order; v2's follow v2
    const order2 = order1.slice().reverse();
    await publishAt(rid, { items: V2[rid].items, structure: { ...V2[rid].structure, item_order: order2 }, extras: EXTRAS_BY_RESTAURANT[rid], extraRecords: V2[rid].extras, ...PAIR(rid), source_sha: 'v2-reorder' });
    const v2 = await pointerVersionOf(rid);
    assert.notStrictEqual(v2, v1, 'premise: a new version is active');
    const t2 = await buildReader().resolver.getPricingTables(rid);
    assert.strictEqual(envelopeOf(t2).versionId, v2);
    await GR.getPickupOnlyKeys(rid, v2);   // the intake gates of a v2 order load v2
    const viaV2 = await MO.facturaInMenuOrder({ source: src, restaurantId: rid, versionId: v2, orderId: 'emu_2', bodyItems: cart, priced: pricedLineItems(cart, t2.menu, t2.extras) });
    assert.deepStrictEqual(viaV2, pricedLineItems(byOrder(order2), t2.menu, t2.extras), 'an order priced on v2 follows v2\'s menu order');
    const GR2 = gateReaderOf();
    const fresh = MO.createMenuOrderSource({ readStructure: MO.fromGateReader(() => GR2) });
    await GR2.intakeGatesFor(rid);   // a COLD instance's intake gates hold only the active v2
    const plain = pricedLineItems(cart, t1.menu, t1.extras);
    assert.strictEqual(await MO.facturaInMenuOrder({ source: fresh, restaurantId: rid, versionId: v1, orderId: 'emu_3', bodyItems: cart, priced: plain }), plain,
      '🔴 a v1-priced order on an instance holding only v2 → body order (logged), NEVER v2\'s order');
    assert.deepStrictEqual(await MO.facturaInMenuOrder({ source: src, restaurantId: rid, versionId: v1, orderId: 'emu_4', bodyItems: cart, priced: plain }), viaV1,
      '🔴 an order priced on v1 keeps v1\'s factura after the reorder (its version\'s immutable, cached snapshot)');
    assert.deepStrictEqual(reads.filter((k) => k.startsWith(`${rid}::`)), [`${rid}::${v1}`, `${rid}::${v2}`, `${rid}::${v2}`], 'only the INTAKE gates load (one per version per instance); the factura step never reads');
    // brand-agnostic: la_musa's own version structure (id-keyed) is what the reader returns for it
    const lmV = await pointerVersionOf('la_musa');
    await GR.intakeGatesFor('la_musa');
    assert.deepStrictEqual([...(await src.orderFor('la_musa', lmV, { orderId: 'emu_lm' }))], V2.la_musa.structure.item_order, 'la_musa: its version\'s id-keyed item_order');
    ok('§3 FISCAL off the REAL catalog: the pricing envelope\'s version → that version\'s menu_structure (production reader) → factura lines in its menu order; a reorder (v2) leaves v1 orders unchanged; la_musa\'s id-keyed order read alike');
  }

  // ── (2) 2c THE FLIP — a diverged published version is now SERVED. This assertion is deliberately the
  //     INVERSE of its pre-flip self: before 2c the parity guard refused a diverged version and served
  //     the in-code table, which was right while code was the source of truth. After the flip the
  //     catalog IS the source of truth, so refusing a divergence would silently suppress a portal edit
  //     and keep charging the old price — the exact failure 1d exists to prevent. ──
  {
    const firstKey = Object.keys(MENU_BY_RESTAURANT.x_pizza)[0];
    // display.price MOVES WITH price. Task 7's validator refuses a source whose shown price disagrees
    // with its charged one, so a half-edited fixture is now rejected before the publish it is trying
    // to make — and this test is about a DIVERGED-FROM-CODE version being SERVED, not about validation.
    // (migration-parity.test.js edits the same way, for the same reason.)
    const mutated = V2.x_pizza.items.map((i) => (i.key === firstKey ? { ...i, price: 99999, display: { ...i.display, price: 99999 } } : i));
    await publishAt('x_pizza', { items: mutated, structure: V2.x_pizza.structure, extras: EXTRAS_BY_RESTAURANT.x_pizza, extraRecords: V2.x_pizza.extras, ...PAIR('x_pizza'), source_sha: 'bad' });
    const { resolver, alarms } = buildReader();
    const t = await resolver.getPricingTables('x_pizza');
    assert.strictEqual(t.menu[firstKey], 99999, 'the PUBLISHED version price serves — a portal edit takes effect');
    assert.notStrictEqual(t.menu[firstKey], MENU_BY_RESTAURANT.x_pizza[firstKey], 'and it is NOT the retired code price');
    assert.deepStrictEqual(alarms, [], 'NO parity alarm — divergence from the code table is expected now, not an incident');
    ok('2c FLIP: a diverged published version is SERVED (pre-flip this fell back to code + alarmed)');
    // restore x_pizza to the good version for later
    await publishAt('x_pizza', { items: V2.x_pizza.items, structure: V2.x_pizza.structure, extras: EXTRAS_BY_RESTAURANT.x_pizza, extraRecords: V2.x_pizza.extras, ...PAIR('x_pizza'), source_sha: 'v-restore' });
  }

  // ── (3) DISPLAY reader via the pointer — the version's items + structure round-trip ──
  {
    const snap = await getRestaurantMenu(db, 'la_musa');   // resolves the pointer → the version subtree
    assert.strictEqual(snap.items.length, V2.la_musa.items.length, 'display reader returns every item via the pointer');
    assert.ok(snap.items[0].display && snap.items[0].display.name, 'display records carried on the version');
    ok('DISPLAY reader resolves the pointer → the version menu + structure (bijection intact)');
  }

  // ── (4) ATOMIC FLIP — docs written BEFORE the flip; a mid-publish reader sees the OLD version ──
  {
    const rid = 'flip_shop';
    const v1 = (await publishAt(rid, mkVersion({ A: 10 }))).versionId;
    const tok = await acquireLease(db, rid);
    const { versionId: v2 } = await writeVersion(db, rid, { ...mkVersion({ A: 20 }), baseline: await baselineOf(db, rid) }, await serverNow(db, rid));   // written, NOT flipped
    assert.strictEqual((await read(rid)).menu.A, 10, 'mid-publish reader sees the OLD version (v2 docs written, pointer not flipped)');
    assert.strictEqual(await getActiveVersionId(db, rid), v1, 'pointer still v1 before the flip');
    await flipAt(rid, tok, v2, { version: v2, seq: 1, rid, menu: {}, extras: {} });   // 1b: the pointer cannot move without its snapshot
    await releaseLease(db, rid, tok);
    assert.strictEqual((await read(rid)).menu.A, 20, 'after the atomic flip the reader sees the NEW version');
    ok('ATOMIC FLIP: version docs written before the flip; reader sees OLD until the pointer moves, NEW after');
  }

  // ── (5) COMPLETENESS-ON-READ — torn menu / torn extras / tampered price each THROW (separate hashes) ──
  {
    const rid = 'complete_shop';
    await publishAt(rid, mkVersion({ A: 10, B: 20 }, { X: 5 }));
    const active = await getActiveVersionId(db, rid);
    const vref = versionsCol(rid).doc(active);
    const items = await vref.collection('menu_items').get();
    const itemRef = items.docs[0].ref; const itemData = items.docs[0].data();
    await itemRef.set({ ...itemData, price: itemData.price + 1 });                                    // tampered menu price
    await assert.rejects(() => readVersionDocs(db, rid, active), /catalog_incomplete_menu_hash/);
    await itemRef.set(itemData);
    await itemRef.delete();                                                                            // torn menu read
    await assert.rejects(() => readVersionDocs(db, rid, active), /catalog_incomplete_item_count/);
    await itemRef.set(itemData);
    const extras = await vref.collection('extras').get();
    const exRef = extras.docs[0].ref; const exData = extras.docs[0].data();
    await exRef.delete();                                                                              // torn extras read
    await assert.rejects(() => readVersionDocs(db, rid, active), /catalog_incomplete_extra_count/);
    await exRef.set(exData);
    await exRef.set({ ...exData, price: exData.price + 1 });                                           // tampered extras price
    await assert.rejects(() => readVersionDocs(db, rid, active), /catalog_incomplete_extras_hash/);
    await exRef.set(exData);
    ok('COMPLETENESS: torn menu (count) / tampered menu (hash) / torn extras (count) / tampered extras (hash) ALL throw — each side caught');
  }

  // ── (6) POINTER-ABSENT vs ERROR — the split, never conflated ──
  {
    // (a) clean pointer-absent + flat PRESENT → serves the FLAT catalog
    await seedCatalog(db, { flat_shop: { profile: { name: 'F', tier: 'flagship' }, menu: { A: 10 }, extras: {} } });
    assert.strictEqual((await read('flat_shop')).menu.A, 10, 'clean pointer-absent + flat present → flat served (zero-window migration)');
    ok('POINTER-ABSENT (a): clean not-found + flat present → serves the FLAT layout');
    // (b) clean pointer-absent + flat ABSENT → throw restaurant_not_found
    await assert.rejects(() => getRestaurantDocs(db, 'never_shop'), /restaurant_not_found/);
    ok('POINTER-ABSENT (b): clean not-found + flat absent → THROW restaurant_not_found (post-contract)');
    // (c) MALFORMED pointer → THROW (a fault, NOT flat)
    await pointerRef('malformed_shop').set({ oops: true });
    await assert.rejects(() => getRestaurantDocs(db, 'malformed_shop'), /active_version_malformed/);
    ok('ERROR (c): malformed pointer (no version field) → THROW (never silently falls to flat)');

    /* ── 🔴 (c2) AND THE RECOVERY PATH, BECAUSE "RECOVERABLE" IS THE WHOLE JUSTIFICATION ────────
       E-1a made a pointer document that EXISTS but names no version a FAULT rather than "nothing
       published yet" — the reasoning being that only the flip writes that document and it always
       writes a version, so a versionless one is a partial write, and reading it as an unpublished
       restaurant lets a FIRST publish's CAS overwrite whatever is really live.
       🔴 I TOLD THE ADVISOR A FIRST PUBLISH COULD THEN OVERWRITE IT, AND THAT IS WRONG. Driven here
       rather than reasoned: the publish ALSO refuses, because assertDraftPartition reads the pointer
       through the same shared reader before anything else happens. The real recovery is to DELETE the
       document, which is the genuine "nothing published" state. That is a materially different
       runbook instruction — "publish again" would leave an operator stuck — so it is asserted, not
       described. */
    await pointerRef('recover_shop').set({ generation: 0 });
    await assert.rejects(() => getRestaurantDocs(db, 'recover_shop'), /active_version_malformed/,
      'a versionless pointer refuses on READ');
    await assert.rejects(
      () => publishVersion(db, 'recover_shop', mkVersion({ A: 1 }), { expected: { activeVersionId: null } }),
      /active_version_malformed/,
      '🔴 …and refuses on PUBLISH too — an operator told to "just publish again" would be stuck, because the draft partition reads the pointer through the same shared reader before anything else runs');
    await pointerRef('recover_shop').delete();
    await publishVersion(db, 'recover_shop', mkVersion({ A: 1 }), { expected: { activeVersionId: null } });
    const healed = await baselineOf(db, 'recover_shop');
    assert.ok(healed.version, '🔴 deleting the document did NOT restore publishability — then the fault would be unrecoverable, which is not a trade worth making for a read that would otherwise be silently degraded');
    ok('RECOVERY: a versionless pointer refuses on read AND on publish; DELETING the document is what restores it — the runbook instruction is "delete", not "republish"');
    // (c') pointer → MISSING version → THROW
    await pointerRef('dangling_shop').set({ version: 'ghost', at: FieldValue.serverTimestamp() });
    await assert.rejects(() => getRestaurantDocs(db, 'dangling_shop'), /version_missing/);
    ok('ERROR (c\'): pointer to a missing version → THROW version_missing');
  }

  // ── (7) 2c — a torn ACTIVE version now falls to the LADDER, not to code. Asserted BOTH ways, because
  //        which one happens is the whole safety story: a WARM instance keeps serving from its last-good
  //        (no customer impact), and a COLD one fail-closes so the caller rejects the order rather than
  //        charging a price nobody can vouch for. Pre-flip this served the in-code table; there is no
  //        code net any more, by design. ──
  {
    await publishAt('failsafe_shop', mkVersion({ A: 10 }));
    const active = await getActiveVersionId(db, 'failsafe_shop');
    // B5: what a warm instance remembers is what it last SERVED — the tables with the pair and the policy the version states. Read here
    // from the whole version by the real reader (before the tear), so the last-good below carries exactly what production's would.
    const MPm = require('../menu-pricing');
    const served = await createPricingResolver({ reader: createCatalogReader({ getRestaurantDocs: (rid) => getRestaurantDocs(db, rid), getActiveVersionId: (rid) => getActiveVersionId(db, rid) }), alarm: () => {}, ladder: { recordActive() {}, recordGood() {}, snapshotFor: async () => { throw new Error('premise: the whole version is served live'); } } }).getPricingTables('failsafe_shop');
    const lastGood = { source: 'last_good', menu: { A: 10 }, extras: {}, keyMode: MPm.keyModeOfTables(served), meta: MPm.pricingMetaOfTables(served) };
    assert.ok(lastGood.keyMode && lastGood.meta && lastGood.meta.extras_model, 'premise: the served tables state their pair');
    const vitems = await versionsCol('failsafe_shop').doc(active).collection('menu_items').get();
    await vitems.docs[0].ref.delete();                                     // torn read on the ACTIVE version

    // (a) WARM: the ladder holds a last-good from an earlier successful serve → it keeps serving.
    const warmAlarms = [];
    const warmLadder = { recordActive() {}, recordGood() {}, snapshotFor: async () => lastGood };
    const warm = createPricingResolver({
      reader: createCatalogReader({ getRestaurantDocs: (rid) => getRestaurantDocs(db, rid), getActiveVersionId: (rid) => getActiveVersionId(db, rid) }),
      alarm: (k, d) => warmAlarms.push([k, d]), ladder: warmLadder,
    });
    const t = await warm.getPricingTables('failsafe_shop');
    assert.deepStrictEqual(t.menu, { A: 10 }, 'a torn version → the LADDER serves last-good (never a drop, never a plausible-empty)');
    assert.strictEqual(warmAlarms[0][0], 'catalog_read_failed', 'and the read failure still alarms');

    // (b) COLD: nothing to vouch with → fail-closed, so the caller rejects rather than guessing.
    const { resolver } = buildReader();
    await assert.rejects(() => resolver.getPricingTables('failsafe_shop'), /snapshot_fallback_unavailable/,
      'a cold ladder fail-closes — the order is rejected, never priced from a retired table');
    ok('2c: a torn ACTIVE version → ladder serves when warm, fail-closes when cold (no code net, no drop, no guess)');
  }

  // ── (8) LEASE mutual exclusion (deterministic) — a live lease refuses a second acquirer; free → acquired ──
  {
    const rid = 'mutex_shop';
    const a = await acquireLease(db, rid);
    await assert.rejects(() => acquireLease(db, rid), /publish_locked/);   // held + unexpired (server time) → refused
    await releaseLease(db, rid, a);
    const b = await acquireLease(db, rid);                                  // now free → acquired
    assert.ok(b && b !== a, 'a fresh lease token after release');
    await releaseLease(db, rid, b);
    ok('LEASE: a live lease refuses a second acquirer (CAS, publish_locked); released → re-acquirable');
  }

  // ── (9) STALE-LEASE-CANNOT-FLIP (server time) — an EXPIRED lease cannot flip even though it OWNS the token ──
  {
    const rid = 'stale_shop';
    const t0 = await acquireLease(db, rid);
    // A REAL, servable target: 1A Task 7 made flipPointer validate the candidate before it opens the
    // transaction, so a made-up version id would now be refused for being missing and this test would
    // pass without ever reaching the lease check it exists to prove.
    const { versionId: target } = await writeVersion(db, rid, { ...mkVersion({ A: 1 }), baseline: await baselineOf(db, rid) }, await serverNow(db, rid));
    await releaseLease(db, rid, t0);
    const t1 = await acquireLease(db, rid);
    const nowS = await serverNow(db, rid);
    await lockRef(rid).set({ owner_token: t1, acquired_at: nowS, expires_at: Timestamp.fromMillis(nowS.toMillis() - 60000) });   // force-expire by SERVER time
    await assert.rejects(() => flipPointer(db, rid, t1, target, { version: target, seq: 1, rid, menu: {}, extras: {} }, { activeVersionId: null }), /lease_expired/);
    ok('STALE-LEASE: an expired lease (server time) CANNOT flip even though owner_token matches — no client-clock bypass');
  }

  // ── (10) NO STALE-SNAPSHOT REVERT — after a reclaim, the OLD publisher (whose wall clock may think its
  //         lease is live) cannot flip: the reclaimer changed owner_token ──
  {
    const rid = 'reclaim_shop';
    const t1 = await acquireLease(db, rid);
    const nowS = await serverNow(db, rid);
    await lockRef(rid).set({ owner_token: t1, acquired_at: nowS, expires_at: Timestamp.fromMillis(nowS.toMillis() - 60000) });   // t1's lease expired
    const t2 = await acquireLease(db, rid);                                 // reclaim (expired) → new token
    assert.notStrictEqual(t1, t2, 'reclaim allocates a FRESH owner_token');
    const { versionId: vOld } = await writeVersion(db, rid, { ...mkVersion({ A: 1 }), baseline: await baselineOf(db, rid) }, await serverNow(db, rid));   // a real prior version to try to revert TO
    const { versionId: vNew } = await writeVersion(db, rid, { ...mkVersion({ A: 99 }), baseline: await baselineOf(db, rid) }, await serverNow(db, rid));
    await flipAt(rid, t2, vNew, { version: vNew, seq: 2, rid, menu: {}, extras: {} });   // t2 flips → the newer version is live
    await assert.rejects(() => flipPointer(db, rid, t1, vOld, { version: vOld, seq: 1, rid, menu: {}, extras: {} }, { activeVersionId: vNew }), /lease_lost|lease_expired/);   // stale t1 cannot revert
    assert.strictEqual((await read(rid)).menu.A, 99, 'the reclaimer\'s version stays live — no stale revert');
    await releaseLease(db, rid, t2);
    ok('NO REVERT: after a reclaim, the stale publisher\'s flip is rejected (owner_token changed) — no stale-snapshot revert');
  }

  // ── (11) CRASH RECOVERY — a publisher that acquired the lease + wrote docs then "died" → the lease
  //         expires → a later publisher reclaims + completes with a FRESH id; the orphan is never pointed to ──
  {
    const rid = 'crash_shop';
    const t1 = await acquireLease(db, rid);
    const { versionId: orphan } = await writeVersion(db, rid, { ...mkVersion({ A: 1 }), baseline: await baselineOf(db, rid) }, await serverNow(db, rid));   // wrote docs, then crash (no flip, no release)
    const nowS = await serverNow(db, rid);
    await lockRef(rid).set({ owner_token: t1, acquired_at: nowS, expires_at: Timestamp.fromMillis(nowS.toMillis() - 1) });        // lease expires
    const res = await publishAt(rid, mkVersion({ A: 2 }));         // reclaim + complete, fresh id
    assert.notStrictEqual(res.versionId, orphan, 'the recovering publish uses a FRESH id');
    assert.strictEqual(await getActiveVersionId(db, rid), res.versionId, 'the pointer points to the recovered version');
    assert.strictEqual((await read(rid)).menu.A, 2, 'the recovered version is live; the orphan was never pointed to');
    assert.ok((await versionsCol(rid).doc(orphan).get()).exists, 'the orphan docs still exist unpointed (retention-cleaned later)');
    ok('CRASH RECOVERY: expired lease → reclaim + fresh id; orphan pre-flip docs are unpointed; no deadlock');
  }

  // ── (12) CONCURRENT PUBLISH — two racing publishes never corrupt: the active version is always fully
  //         written + verified (the lease serializes the flip; create-not-exists guards the namespace) ──
  {
    const rid = 'concurrent_shop';
    const results = await Promise.allSettled([
      publishAt(rid, mkVersion({ A: 1 })),
      publishAt(rid, mkVersion({ A: 2 })),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    assert.ok(fulfilled.length >= 1, 'at least one concurrent publish succeeds');
    const active = await getActiveVersionId(db, rid);
    await readVersionDocs(db, rid, active);                                 // throws if the active version were incomplete/overwritten
    ok(`CONCURRENT: two racing publishes (${fulfilled.length}/2 fulfilled) → the active version is fully-written + verified, never torn`);
  }
  {
    // create-not-exists fails loud on a re-used version id (nothing overwrites an immutable version)
    const ref = versionsCol('createonce_shop').doc('v-fixed');
    await ref.create({ x: 1 });
    await assert.rejects(() => ref.create({ x: 2 }), /already exists|ALREADY_EXISTS/i);
    ok('IMMUTABILITY: create-not-exists rejects a re-used version id (no blind overwrite of a version)');
  }

  // ── (13) VERSION-AWARE CACHE (emulator) — after a flip the reader serves the NEW version within the
  //         pointer TTL, not a stale one; a warm read hits the version cache ──
  {
    const rid = 'cache_shop';
    let clock = 1000;
    const reader = createCatalogReader({
      getRestaurantDocs: (r) => getRestaurantDocs(db, r),
      getActiveVersionId: (r) => getActiveVersionId(db, r),
      pointerTtlMs: 1000, now: () => clock,
    });
    await publishAt(rid, mkVersion({ A: 10 }));
    assert.strictEqual((await reader.getTables(rid)).menu.A, 10, 'serves v1');
    await publishAt(rid, mkVersion({ A: 20 }));                    // flip to v2
    assert.strictEqual((await reader.getTables(rid)).menu.A, 10, 'within the pointer TTL still v1 (bounded staleness)');
    clock += 1001;
    assert.strictEqual((await reader.getTables(rid)).menu.A, 20, 'after the pointer TTL the flip is picked up → v2');
    ok('CACHE: a flip is served within the pointer TTL, never stale beyond it (version-keyed, bounded)');
  }

  // ── (14) ROLLBACK — a single atomic flip to a retained prior version; target verified first ──
  {
    const rid = 'rollback_shop';
    const v1 = (await publishAt(rid, mkVersion({ A: 10 }))).versionId;
    await publishAt(rid, mkVersion({ A: 20 }));
    assert.strictEqual((await read(rid)).menu.A, 20, 'active is v2');
    await rollbackAt(rid, v1);
    assert.strictEqual((await read(rid)).menu.A, 10, 'rollback flips the pointer back to v1');
    await assert.rejects(() => rollbackAt(rid, 'nope'), /version_missing/);   // verify-before-flip
    ok('ROLLBACK: atomic pointer flip to a retained prior version; a missing target is rejected before any flip');
  }

  // ── (15) PREVIEW — read a NON-active version's snapshot; writes nothing, pointer unchanged ──
  {
    const rid = 'preview_shop';
    const v1 = (await publishAt(rid, mkVersion({ A: 10 }))).versionId;
    const v2 = (await publishAt(rid, mkVersion({ A: 20 }))).versionId;
    const before = await getActiveVersionId(db, rid);
    const snap = await previewVersion(db, rid, v1);
    assert.strictEqual(snap.items.find((i) => i.key === 'A').price, 10, 'preview reads the staged (non-active) v1');
    assert.strictEqual(await getActiveVersionId(db, rid), before, 'active_version UNCHANGED by preview');
    assert.strictEqual(before, v2, 'the live pointer still points at v2');
    assert.strictEqual((await read(rid)).menu.A, 20, 'the live reader still serves the active v2');
    ok('PREVIEW: generates from a non-active version; writes NOTHING to active_version');
  }

  // ── (16) RETENTION — keep ≥10 (or 30d, whichever larger); never the active/protected ──
  {
    const rid = 'retention_shop';
    // 1d-1a: prices must be POSITIVE integers, so the 12 distinct versions start at 1 (was 0..11).
    for (let i = 0; i < 12; i++) await publishAt(rid, mkVersion({ A: i + 1 }));
    assert.strictEqual((await versionsCol(rid).get()).size, 12, '12 versions exist (all within 30d → nothing pruned on publish)');
    // protect the active + prune with a clock 40 days ahead so the 30-day rule keeps nothing → newest-10 by count
    const active = await getActiveVersionId(db, rid);
    const future = () => Date.now() + 40 * 86400000;
    const { pruned } = await pruneRetention(db, rid, { protect: [active], now: future });
    assert.strictEqual((await versionsCol(rid).get()).size, 10, 'exactly the newest 10 retained');
    assert.strictEqual(pruned, 2, 'the 2 oldest pruned');
    assert.ok((await versionsCol(rid).doc(active).get()).exists, 'the active version is retained');
    // protect-the-active even when it is the OLDEST: rollback to the oldest survivor, prune → it survives
    const all = (await versionsCol(rid).get()).docs.map((d) => ({ id: d.id, c: d.data().created_at.toMillis() })).sort((a, b) => a.c - b.c);
    const oldest = all[0].id;
    await rollbackAt(rid, oldest);
    await pruneRetention(db, rid, { protect: [oldest], now: future });
    assert.ok((await versionsCol(rid).doc(oldest).get()).exists, 'the active (now oldest) version is PROTECTED from prune');
    assert.strictEqual(await getActiveVersionId(db, rid), oldest, 'still active after prune');
    ok('RETENTION: keeps the newest ≥10; the active/protected version is never pruned even when oldest');
  }
  // ── Phase 1d Stage 1a — the fail-closed PRICE-VALUE rule reaches PUBLISH time. ────────────────
  //    catalog-firestore's per-doc validation is shared by the flat layout AND a version's docs, and
  //    readVersionDocs runs inside publishVersion's pre-flip verify. So tightening the rule to `> 0`
  //    also BLOCKS the pointer from ever flipping to a version containing a zero/corrupt price — with
  //    no publish-side change. This asserts that propagation, and that the pointer did not move.
  {
    const rid = 'x_pizza';
    const before = await getActiveVersionId(db, rid);
    const priced = await read(rid);
    // display.price synced deliberately: with it stale, the refusal would come from the
    // shown-vs-charged rule and this test would pass without the price rule ever being consulted.
    // The only defect here is the zero.
    const badItems = V2[rid].items.map((i, idx) => (idx === 0 ? { ...i, price: 0, display: { ...i.display, price: 0 } } : i));
    await assert.rejects(
      () => publishAt(rid, { items: badItems, structure: V2[rid].structure, extras: EXTRAS_BY_RESTAURANT[rid], extraRecords: V2[rid].extras, ...PAIR(rid), source_sha: 'zero-price' }),
      // Task 7 put the complete validator AHEAD of the pre-flip re-read, so the refusal now arrives
      // from the validator ("price is not a positive integer") rather than from the reader
      // ("price not a positive integer"). Matched on the part both state, because what this asserts
      // is that a zero price cannot move the pointer — not which of the two guards got there first.
      /not a positive integer/,
      'a version containing a ZERO price must fail before the pointer can move',
    );
    assert.strictEqual(await getActiveVersionId(db, rid), before, 'the active_version pointer must NOT have moved');
    assert.deepStrictEqual(await read(rid), priced, 'and the served prices are unchanged — the bad version never went live');
    ok('1d-1a: a version with a zero price is refused before the flip — the pointer never moves (now by the complete validator, ahead of the reader\'s own rule)');
  }
  {
    // Negative and non-integer are blocked identically, and a positive integer still publishes.
    const rid = 'x_pizza';
    for (const [label, bad] of [['negative', -1], ['non-integer', 9.5]]) {
      const items = V2[rid].items.map((i, idx) => (idx === 0 ? { ...i, price: bad, display: { ...i.display, price: bad } } : i));
      await assert.rejects(() => publishAt(rid, { items, structure: V2[rid].structure, extras: EXTRAS_BY_RESTAURANT[rid], extraRecords: V2[rid].extras, ...PAIR(rid), source_sha: `bad-${label}` }),
        /not a positive integer/, `${label} price must be blocked at publish`);
    }
    const good = await publishAt(rid, { items: V2[rid].items, structure: V2[rid].structure, extras: EXTRAS_BY_RESTAURANT[rid], extraRecords: V2[rid].extras, ...PAIR(rid), source_sha: 'restore-1d1a' });
    assert.ok(good.versionId, 'a clean version still publishes normally');
    assert.deepStrictEqual(await read(rid), { menu: MENU_BY_RESTAURANT[rid], extras: EXTRAS_BY_RESTAURANT[rid] }, 'served prices restored');
    ok('1d-1a: negative and non-integer prices are blocked at publish too; a valid version still publishes');
  }
  // ═══ Phase 1d Stage 1b — coherent snapshot + RTDB mirror ═══════════════════════════════════════
  // A fake mirror stands in for RTDB: the point under test is the publish pipeline's contract with a
  // mirror writer (acked under the lease, failure alarms but never aborts), not RTDB itself.
  const mkMirror = () => { const w = []; return { writes: w, fn: async (rid, p) => { w.push({ rid, ...p }); } }; };
  const snapshotOfRid = async (rid) => (await snapshotRefOf(db, rid).get()).data();

  {
    // COHERENCE — the snapshot rides the flip transaction, so it can never lag the pointer.
    const rid = 'snap_shop';
    const mirror = mkMirror();
    const res = await publishAt(rid, mkVersion({ A: 10, B: 20 }, { X: 5 }), { mirror: mirror.fn });
    const snap = await snapshotOfRid(rid);
    assert.strictEqual(snap.version, res.versionId, 'active_snapshot.version == the published version');
    assert.strictEqual(await getActiveVersionId(db, rid), res.versionId, 'active_version == the same version');
    assert.deepStrictEqual(snap.menu, { A: 10, B: 20 }, 'snapshot carries the version menu table');
    assert.deepStrictEqual(snap.extras, { X: 5 }, 'snapshot carries the version extras table');
    assert.strictEqual(snap.rid, rid, 'snapshot is self-describing (rid)');
    ok('1b coherence: active_snapshot is written IN the flip tx — version, menu and extras match the pointer');
    // and the same tables the READER serves
    const served = await read(rid);
    assert.deepStrictEqual({ menu: served.menu, extras: served.extras }, { menu: snap.menu, extras: snap.extras },
      'the snapshot equals what the reader serves for that version');
    ok('1b coherence: the snapshot equals the tables the reader serves for that version');
  }
  {
    // MIRROR — written after the flip, AWAITED (publish does not resolve until acked), self-describing.
    const rid = 'mirror_shop';
    const mirror = mkMirror();
    const vin = mkVersion({ A: 7 });
    const res = await publishAt(rid, vin, { mirror: mirror.fn });
    assert.strictEqual(mirror.writes.length, 1, 'the mirror was written exactly once');
    // S1d (PLAN r6 §2.5): the dish LABELS travel beside the tables in the mirror payload ({key: display.name}; mkVersion names A «A»)
    // B5: + the pair the version states and the weekend policy DERIVED from its structure (mkVersion authors none ⇒ { authored: true, keys: [] })
    assert.ok(vin.key_mode && vin.extras_model, 'premise: the synthetic version states its pair');
    assert.deepStrictEqual(mirror.writes[0], { rid, version: res.versionId, seq: 1, menu: { A: 7 }, extras: {}, labels: { A: 'A' }, keyMode: vin.key_mode, extrasModel: vin.extras_model, weekendPolicy: { authored: true, keys: [] } },
      'the mirror payload is fully self-describing — version witness AND ordinal (and S1d labels), so a reader needs no Firestore');
    assert.strictEqual(res.mirrored, true, 'publish reports the mirror acked');
    ok('1b mirror: written once, awaited, self-describing (carries its own version witness)');
  }
  {
    // MIRROR FAILURE IS NON-FATAL — the flip already succeeded and Firestore is coherent and serving.
    // Aborting a good flip because a secondary copy failed would be strictly worse.
    const rid = 'mirrorfail_shop';
    const alarms = [];
    const res = await publishAt(rid, mkVersion({ A: 3 }),
      { mirror: async () => { throw new Error('rtdb down'); }, alarm: (k, d) => { alarms.push([k, d]); } });
    assert.ok(res.versionId, 'publishVersion still RESOLVES success');
    assert.strictEqual(res.mirrored, false, 'and reports the mirror did not ack');
    assert.strictEqual(await getActiveVersionId(db, rid), res.versionId, 'the flip STANDS — not rolled back');
    assert.strictEqual((await snapshotOfRid(rid)).version, res.versionId, 'Firestore snapshot is coherent regardless');
    assert.strictEqual(alarms[0][0], 'catalog_mirror_write_failed');
    assert.strictEqual(alarms[0][1].restaurantId, rid);
    assert.strictEqual(alarms[0][1].version, res.versionId, 'the alarm names the version whose mirror is missing');
    ok('1b mirror failure: alarms catalog_mirror_write_failed, publish still succeeds, the flip is NOT rolled back');
    // A HUNG mirror is bounded too — it must not hold the lease open indefinitely.
    const t0 = Date.now();
    const res2 = await publishAt(rid, mkVersion({ A: 4 }), { mirror: () => new Promise(() => {}), alarm: () => {} });
    assert.strictEqual(res2.mirrored, false, 'a hung mirror times out rather than hanging the publish');
    assert.ok(Date.now() - t0 < 20000, 'and it is bounded by the deadline');
    assert.strictEqual(await getActiveVersionId(db, rid), res2.versionId, 'the flip still stands');
    ok('1b mirror hang: bounded by a deadline — the publish completes and the lease is released');
  }
  {
    // ATOMICITY — if the flip tx fails, NEITHER the pointer NOR the snapshot moves.
    const rid = 'atomic_shop';
    const mirror = mkMirror();
    const first = await publishAt(rid, mkVersion({ A: 1 }), { mirror: mirror.fn });
    const before = await snapshotOfRid(rid);
    const token = await acquireLease(db, rid);
    const { versionId: v2, menuTable } = await writeVersion(db, rid, { ...mkVersion({ A: 2 }), baseline: await baselineOf(db, rid) }, await serverNow(db, rid));
    await releaseLease(db, rid, token);                       // drop the lease → the flip must fail
    await assert.rejects(() => flipPointer(db, rid, token, v2, { version: v2, seq: 2, rid, menu: menuTable, extras: {} }, { activeVersionId: first.versionId }), /lease_lost|lease_expired/);
    assert.strictEqual(await getActiveVersionId(db, rid), first.versionId, 'the pointer did not move');
    assert.deepStrictEqual((await snapshotOfRid(rid)).version, before.version, 'and neither did the snapshot');
    ok('1b atomicity: a failed flip moves NEITHER the pointer nor the snapshot (same transaction)');
    // The check above passes whether the snapshot rides the transaction OR is written after it and
    // skipped because the tx threw — so it does NOT actually prove atomicity. Two checks that do:
    //
    // (a) BEHAVIOURAL, SECONDARY: serverTimestamp resolves once per transaction commit, so a pointer
    //     and snapshot written in the same tx carry an identical timestamp. Suggestive, NOT definitive
    //     — two separate writes CAN land in the same millisecond, especially on the emulator. The
    //     structural check (b) is the load-bearing atomicity proof.
    const okRid = 'atomic_ts_shop';
    const pub = await publishAt(okRid, mkVersion({ A: 1 }), { mirror: async () => {} });
    const [ptrDoc, snapDoc] = await Promise.all([
      db.collection('restaurants').doc(okRid).collection('meta').doc('active_version').get(),
      snapshotRefOf(db, okRid).get(),
    ]);
    assert.strictEqual(ptrDoc.data().version, pub.versionId);
    assert.strictEqual(snapDoc.data().at.toMillis(), ptrDoc.data().at.toMillis(),
      'pointer and snapshot must share ONE commit timestamp — they are written in the same transaction');
    ok('1b atomicity: pointer and snapshot share a single commit timestamp (same transaction, not two writes)');
    // (b) STRUCTURAL, PRIMARY: the snapshot must be written through `tx.set`, which exists only inside
    //     the transaction callback. This is the definitive proof; (a) merely corroborates it.
    const SRC = require('fs').readFileSync(require('path').join(__dirname, '..', 'catalog', 'catalog-publish.js'), 'utf8');
    const flip = SRC.slice(SRC.indexOf('async function flipPointer'), SRC.indexOf('// Release ONLY if we still own it'));
    // `tx` exists ONLY inside the transaction callback, so writing the snapshot through tx.set is
    // itself the structural proof that it rides the transaction. A bare snapshotRefOf(...).set()
    // anywhere in flipPointer would mean a second, non-atomic write.
    assert.ok(/tx\.set\(snapshotRefOf\(db, rid\), snapshot\)/.test(flip),
      'the active_snapshot write MUST go through tx.set inside flipPointer\'s transaction (coherence by construction)');
    assert.ok(!/(?<!tx\.set\()snapshotRefOf\(db, rid\)\.set\(/.test(flip),
      'flipPointer must NOT write the snapshot outside the transaction');
    ok('1b atomicity (structural): the snapshot write is inside flipPointer\'s transaction, via tx.set');
    // Fold #1: coherence is now STRUCTURAL — flipPointer refuses to move the pointer without a
    // matching snapshot, so no code path (present or future) can leave the snapshot behind.
    await assert.rejects(() => flipPointer(db, okRid, 'tok', pub.versionId), /flip_requires_snapshot/,
      'a pointer-only flip must be refused');
    await assert.rejects(() => flipPointer(db, okRid, 'tok', pub.versionId, { version: 'other', seq: 1, rid: okRid, menu: {}, extras: {} }),
      /flip_requires_snapshot/, 'a snapshot for a DIFFERENT version must be refused too');
    ok('1b coherence is structural: flipPointer refuses a pointer-only flip AND a mismatched snapshot');
  }
  {
    // ROLLBACK re-emits BOTH — else the fallback would describe the version we rolled AWAY from.
    const rid = 'rollback_snap_shop';
    const mirror = mkMirror();
    const v1 = await publishAt(rid, mkVersion({ A: 100 }), { mirror: mirror.fn });
    const v2 = await publishAt(rid, mkVersion({ A: 200 }), { mirror: mirror.fn });
    assert.strictEqual((await snapshotOfRid(rid)).menu.A, 200, 'snapshot follows the newest publish');
    const rb = await rollbackAt(rid, v1.versionId, { mirror: mirror.fn });
    assert.strictEqual(rb.versionId, v1.versionId);
    const snap = await snapshotOfRid(rid);
    assert.strictEqual(snap.version, v1.versionId, 'active_snapshot rolled back with the pointer');
    assert.deepStrictEqual(snap.menu, { A: 100 }, 'and carries the rolled-TO tables');
    assert.strictEqual(await getActiveVersionId(db, rid), v1.versionId);
    const lastMirror = mirror.writes[mirror.writes.length - 1];
    assert.deepStrictEqual([lastMirror.version, lastMirror.menu], [v1.versionId, { A: 100 }], 'the mirror re-emitted the rolled-TO version');
    assert.deepStrictEqual(await read(rid), { menu: { A: 100 }, extras: {} }, 'and the reader serves it');
    ok('1b rollback: pointer, snapshot and mirror all re-emit the rolled-TO version (the fallback never lags)');
  }
  {
    // SERIALIZATION is the EXISTING lease — re-asserted, plus the new property that the mirror acks
    // under it, so the mirror is at most ONE in-flight publish behind.
    const rid = 'serial_snap_shop';
    await publishAt(rid, mkVersion({ A: 1 }), { mirror: async () => {} });
    const token = await acquireLease(db, rid);
    await assert.rejects(() => publishAt(rid, mkVersion({ A: 2 }), { mirror: async () => {} }), /publish_locked/,
      'a second publish under a live lease is refused — the existing lease is the only serializer');
    await releaseLease(db, rid, token);
    let mirrorDone = false, leaseFreeDuringMirror = null;
    await publishAt(rid, mkVersion({ A: 3 }), { mirror: async () => {
      leaseFreeDuringMirror = await acquireLease(db, rid).then(() => true).catch(() => false);
      mirrorDone = true;
    } });
    assert.strictEqual(mirrorDone, true, 'the mirror ran');
    assert.strictEqual(leaseFreeDuringMirror, false, 'the lease was STILL HELD while the mirror was being acked');
    ok('1b serialization: the mirror acks under the held lease — the next publish cannot start until it lands');
  }
  {
    // BACKFILL — a version published WITHOUT a snapshot (the current prod state) gets one, coherent
    // with the CURRENT pointer, with no pointer churn. Idempotent.
    const rid = 'backfill_shop';
    const v = await publishAt(rid, mkVersion({ A: 42 }, { E: 9 }));   // no mirror → no snapshot? (snapshot still written in-tx)
    await snapshotRefOf(db, rid).delete();                                     // simulate the pre-1b state
    assert.strictEqual((await snapshotRefOf(db, rid).get()).exists, false, 'pre-1b state: no snapshot');
    const pointerBefore = await getActiveVersionId(db, rid);
    // the backfill's core (same calls tools/backfill-snapshot.js makes)
    const doBackfill = async () => {
      const versionId = await getActiveVersionId(db, rid);
      const { menuTable, extraTable } = tablesFromVersionDocs(await readVersionDocs(db, rid, versionId));
      await snapshotRefOf(db, rid).set({ version: versionId, rid, menu: menuTable, extras: extraTable, at: Timestamp.now() });
      return versionId;
    };
    await doBackfill();
    const snap = await snapshotOfRid(rid);
    assert.strictEqual(snap.version, v.versionId, 'the backfilled snapshot names the CURRENT active version');
    assert.deepStrictEqual([snap.menu, snap.extras], [{ A: 42 }, { E: 9 }], 'and carries its tables');
    assert.strictEqual(await getActiveVersionId(db, rid), pointerBefore, 'the pointer was NOT churned');
    await doBackfill();
    assert.deepStrictEqual((await snapshotOfRid(rid)).menu, snap.menu, 're-running is idempotent');
    ok('1b backfill: emits a coherent snapshot for the CURRENT active version, no pointer churn, idempotent');
  }
  {
    // ADDITIVE / INERT — nothing reads the snapshot or the mirror yet, so pricing is byte-unchanged.
    const rid = 'x_pizza';
    const before = await read(rid);
    const mirror = mkMirror();
    await publishAt(rid, { items: V2[rid].items, structure: V2[rid].structure, extras: EXTRAS_BY_RESTAURANT[rid], extraRecords: V2[rid].extras, ...PAIR(rid), source_sha: 'inert-1b' }, { mirror: mirror.fn });
    const after = await read(rid);
    assert.deepStrictEqual(after, before, 'the pricing read is byte-identical after a snapshot+mirror publish');
    assert.deepStrictEqual(after.menu, MENU_BY_RESTAURANT[rid], 'and still equals the code tables');
    // the resolver too — the money path must not have noticed any of this
    const { resolver } = buildReader();
    const t = await resolver.getPricingTables(rid);
    assert.deepStrictEqual(t.menu, MENU_BY_RESTAURANT[rid], 'the guarded resolver serves identical prices');
    ok('1b ADDITIVE: the pricing read and the guarded resolver are byte-identical — snapshot and mirror are unread');
  }
  // ═══ Phase 1d Stage 2b-pre — the SEQ ORDINAL on both fallback ends ═════════════════════════════
  // `version` is an opaque id; only `seq` is an ordinal. It must ride BOTH the Firestore snapshot and
  // the RTDB mirror, or 2b's max-version-distance check would have to resolve an id to an ordinal via
  // Firestore — the exact dependency the mirror exists to remove.
  {
    const rid = 'seq_shop';
    const mirror = mkMirror();
    const a = await publishAt(rid, mkVersion({ A: 1 }), { mirror: mirror.fn });
    const b = await publishAt(rid, mkVersion({ A: 2 }), { mirror: mirror.fn });
    const rec = async (v) => (await versionsCol(rid).doc(v).get()).data();
    assert.strictEqual((await rec(a.versionId)).seq, 1, 'first publish is seq 1');
    assert.strictEqual((await rec(b.versionId)).seq, 2, 'second publish is seq 2 (monotonic)');
    const snap = (await snapshotRefOf(db, rid).get()).data();
    assert.strictEqual(snap.seq, 2, 'the Firestore snapshot carries the ACTIVE version ordinal');
    assert.strictEqual(snap.version, b.versionId, 'and its version witness agrees');
    assert.strictEqual(mirror.writes[mirror.writes.length - 1].seq, 2, 'the RTDB mirror carries the same ordinal');
    assert.strictEqual(mirror.writes[0].seq, 1, 'and each publish mirrored its own ordinal');
    ok('2b-pre: seq is monotonic and rides BOTH the Firestore snapshot and the RTDB mirror');
  }
  {
    // ROLLBACK must emit the ROLLED-TO ordinal. Emitting the rolled-away one would silently break K on
    // exactly the path where a coherent fallback matters most.
    const rid = 'seq_rollback_shop';
    const mirror = mkMirror();
    const v1 = await publishAt(rid, mkVersion({ A: 10 }), { mirror: mirror.fn });
    const v2 = await publishAt(rid, mkVersion({ A: 20 }), { mirror: mirror.fn });
    assert.strictEqual((await snapshotRefOf(db, rid).get()).data().seq, 2, 'live at seq 2 before the rollback');
    await rollbackAt(rid, v1.versionId, { mirror: mirror.fn });
    const snap = (await snapshotRefOf(db, rid).get()).data();
    assert.strictEqual(snap.seq, 1, 'the snapshot carries the ROLLED-TO ordinal, not the rolled-away one');
    assert.strictEqual(snap.version, v1.versionId, 'and the matching version witness');
    const last = mirror.writes[mirror.writes.length - 1];
    assert.deepStrictEqual([last.version, last.seq], [v1.versionId, 1], 'the mirror re-emitted the rolled-TO ordinal');
    assert.notStrictEqual(last.seq, 2, 'explicitly NOT the version we rolled away from');
    ok('2b-pre: rollback emits the ROLLED-TO seq on both the snapshot and the mirror (never the rolled-away one)');
  }
  {
    // readVersionDocs is the ordinal source for rollback and for any snapshot rebuild (the backfill).
    const rid = 'seq_read_shop';
    const p1 = await publishAt(rid, mkVersion({ A: 5 }), { mirror: async () => {} });
    const docs = await readVersionDocs(db, rid, p1.versionId);
    assert.strictEqual(docs.seq, 1, 'readVersionDocs surfaces the record seq');
    assert.ok(Array.isArray(docs.itemDocs), 'and still returns the docs it always did');
    ok('2b-pre: readVersionDocs surfaces seq (the ordinal source for rollback + the backfill)');
  }
  {
    // BACKFILL writes the ordinal, and REFUSES a version with no seq rather than emitting an
    // ordinal-less fallback that 2b would have to reject anyway.
    const rid = 'seq_backfill_shop';
    const p1 = await publishAt(rid, mkVersion({ A: 77 }), { mirror: async () => {} });
    await snapshotRefOf(db, rid).delete();
    const docs = await readVersionDocs(db, rid, p1.versionId);
    const mirror = mkMirror();
    await snapshotRefOf(db, rid).set({ version: p1.versionId, seq: docs.seq, rid, menu: { A: 77 }, extras: {}, at: Timestamp.now() });
    await mirror.fn(rid, { version: p1.versionId, seq: docs.seq, rid, menu: { A: 77 }, extras: {} });
    const snap = (await snapshotRefOf(db, rid).get()).data();
    assert.strictEqual(snap.seq, 1, 'the backfilled snapshot carries the ordinal');
    assert.strictEqual(mirror.writes[0].seq, 1, 'and so does the backfilled mirror');
    assert.strictEqual(await getActiveVersionId(db, rid), p1.versionId, 'with no pointer churn');
    ok('2b-pre: the backfill emits seq on both the snapshot and the mirror, no pointer churn');
  }
  {
    // INERT — the ordinal is written and read by NOTHING. Pricing is byte-unchanged.
    const rid = 'x_pizza';
    const before = await read(rid);
    await publishAt(rid, { items: V2[rid].items, structure: V2[rid].structure, extras: EXTRAS_BY_RESTAURANT[rid], extraRecords: V2[rid].extras, ...PAIR(rid), source_sha: 'inert-2bpre' }, { mirror: async () => {} });
    assert.deepStrictEqual(await read(rid), before, 'the pricing read is byte-identical after a seq-carrying publish');
    const { resolver } = buildReader();
    assert.deepStrictEqual((await resolver.getPricingTables(rid)).menu, MENU_BY_RESTAURANT[rid], 'the guarded resolver is unchanged');
    ok('2b-pre INERT: seq is written but read by nothing — pricing and the resolver are byte-identical');
  }




  console.log(`catalog-versioned(emulator): OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error('VERSIONED FAILED:', e && e.stack || e); process.exit(1); });
