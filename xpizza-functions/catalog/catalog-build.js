'use strict';
// ---------------------------------------------------------------------------
// B12 (PLAN-5f-B12-deformed-builder r0 D-4, r1 §1–§2, §5) — THE FORM-FREE CATALOG BUILD.
//
// The live catalog path (save, pre-flight, publish, publish request, draft assessment, the portal read, the served menu)
// builds and projects a catalog from DATA: the source's own records, the price tables it is handed and the `carry` set its
// renderer contract declares. This module reads no file, knows no restaurant by name and holds no per-brand table. A
// restaurant with no shipped order form is built exactly as the two that have one.
//
// The legacy order-form READER (catalog/form-menu-source.js) keeps text EXTRACTION and calls `assembleCatalog` with a `text`
// reader for its code build; the live path calls `buildCatalog`, which accepts none. One body, so the two cannot drift.
// ---------------------------------------------------------------------------
const { attachRedeemFields } = require('./redeem-source');
const { attachExposure } = require('./exposure-source');
const { effectiveKeyMode } = require('./../menu-pricing');

const CARRY_FIELDS = ['has_photo', 'pickup_only_cats', 'weekend_only_cats'];
// The declared set, exactly: an object stating each of the three fields as a boolean. Anything else is refused — a build
// that guessed which fields to emit is the hidden per-restaurant branch this module exists to remove.
function carrySetOf(carry, restaurantId) {
  const ok = carry !== null && typeof carry === 'object' && !Array.isArray(carry)
    && Object.keys(carry).length === CARRY_FIELDS.length && CARRY_FIELDS.every((f) => typeof carry[f] === 'boolean');
  if (!ok) throw new Error(`carry_required: ${restaurantId} — the build needs the declared carry set (has_photo, pickup_only_cats, weekend_only_cats)`);
  return carry;
}

// PIN 2 — `key` is the IMMUTABLE pricing identity; `name` is display DATA. x_pizza prices by NAME so
// key === name there (guarded by a test); la_musa prices by the id slug.
const pricingKeyOf = (restaurantId, dish, keyMode) => (effectiveKeyMode(keyMode) === 'id' ? dish.id : dish.name);

// The EXTRAS pricing key — the mirror of the rule above, carrying the same per-brand asymmetry:
// x_pizza extras price by NAME (their display `id` is a form-local handle like 'e1' that prices
// nothing), la_musa extras by that id slug.
//
// It lived in source-store.js under a comment saying it was "kept beside the item rule so the two
// cannot drift apart" — while sitting in a different module from it. Moved here, where that is true.
const extrasKeyOf = (restaurantId, display, keyMode) => (effectiveKeyMode(keyMode) === 'id' ? (display && display.id) : (display && display.name));

// Build the schema-v2 records for one restaurant: items (key + authoritative price + verbatim display)
// and the structure doc (category order/labels, variants, gate flags, and the ITEM ORDER — Firestore
// returns docs in hashed-id order, so the form's array order must be carried explicitly or a
// regenerated bundle would be correct but reordered).
// Portal 2a: `opts.formData` is the STRUCTURED input path — the same build, fed from the source store
// instead of parsed form text. It must produce byte-identical {items, structure}: the cutover's
// "provable no-op" claim rests entirely on these two paths being interchangeable, so the branch below
// changes only WHERE each value comes from, never how it is assembled or validated.
//
// When formData is absent the text path is used unchanged, so every existing caller is untouched.
function assembleCatalog(restaurantId, opts, text) {
  const fd = opts.formData || null;
  if (!fd && !text) throw new Error(`formdata_required: ${restaurantId}`);   // B12: the live build has no form to read
  const carry = carrySetOf(opts.carry, restaurantId);
  const keyMode = opts.keyMode != null ? opts.keyMode : (text ? text.keyMode : undefined);   // B5: stated by the caller; the form reader's code build states its seed's; otherwise required (pricingKeyOf throws)
  const priceTable = opts.priceTable;   // B12: handed in, always — no per-brand table is known here
  if (!priceTable) throw new Error(`no_price_table: ${restaurantId}`);
  if (fd && !Array.isArray(fd.dishes)) throw new Error(`formdata_missing_dishes: ${restaurantId}`);
  const dishes = fd ? fd.dishes : text.read('MENU');

  const items = dishes.map((dish) => {
    const key = fd && fd.frozen_keys && dish && dish.id != null && Object.prototype.hasOwnProperty.call(fd.frozen_keys, String(dish.id)) ? fd.frozen_keys[String(dish.id)] : pricingKeyOf(restaurantId, dish, keyMode);   // S1a: a recorded rename keeps its key
    if (typeof key !== 'string' || !key) throw new Error(`bootstrap_bad_key: ${restaurantId}/${JSON.stringify(dish).slice(0, 60)}`);
    if (!Object.prototype.hasOwnProperty.call(priceTable, key)) throw new Error(`bootstrap_unpriced_item: ${restaurantId}/${key}`);
    const price = priceTable[key];                                          // menu-pricing is the AUTHORITY
    if (!Number.isInteger(price) || price < 0) throw new Error(`bootstrap_bad_price: ${restaurantId}/${key}`);
    return { key, price, display: dish };
  });

  // Every priced key must have exactly one display record, or the catalog is not lossless.
  const seen = new Set();
  for (const it of items) {
    if (seen.has(it.key)) throw new Error(`bootstrap_duplicate_key: ${restaurantId}/${it.key}`);
    seen.add(it.key);
  }
  for (const key of Object.keys(priceTable)) {
    if (!seen.has(key)) throw new Error(`bootstrap_missing_display_record: ${restaurantId}/${key}`);
  }

  // 🔴 EXTRAS TRAVEL WITH THE BUILD. sourceToBuildInputs has produced extras_display all along and
  // this function dropped it on the floor, so a built catalog could PRICE an extra and not NAME it.
  // The numeric table is untouched — the display record is carried ALONGSIDE it, never inside it.
  const extrasTable = opts.extrasTable || {};
  const extrasDisplay = fd ? (fd.extras_display || null) : text.read('EXTRAS');
  const extras = [];
  const byKey = new Set();
  for (const display of (extrasDisplay || [])) {
    const key = fd && fd.frozen_extra_keys && display && display.id != null && Object.prototype.hasOwnProperty.call(fd.frozen_extra_keys, String(display.id)) ? fd.frozen_extra_keys[String(display.id)] : extrasKeyOf(restaurantId, display, keyMode);   // S2b §3: a recorded extra keeps its key
    if (typeof key !== 'string' || !key) throw new Error(`bootstrap_bad_extra_key: ${restaurantId}`);
    if (byKey.has(key)) throw new Error(`bootstrap_duplicate_extra_key: ${restaurantId}/${key}`);
    if (!Object.prototype.hasOwnProperty.call(extrasTable, key)) throw new Error(`bootstrap_unpriced_extra: ${restaurantId}/${key}`);
    byKey.add(key);
    extras.push({ key, price: extrasTable[key], display });   // the AUTHORITY prices it, never the display record
  }
  // 🔴 OUTSIDE THE GUARD. This completeness check sat inside `if (extrasDisplay)`, so a MISSING display
  // collection skipped it entirely: 14 priced extras, zero display records, and no error — a catalog
  // that charges for options it cannot name. Presence of the collection decided whether the collection
  // was checked, which is the fail-open shape again, one call frame out from where it was last found.
  //
  // Every priced key needs exactly one display record, whether or not any were supplied at all.
  for (const key of Object.keys(extrasTable)) {
    if (!byKey.has(key)) throw new Error(`bootstrap_missing_extra_display_record: ${restaurantId}/${key}`);
  }
  // PLAN 4 GATED (G1): the TEXT bootstrap takes the post-migration data from the ONE reviewed data file (additive; the store
  // path already carries it once the migration ran). Before the exposure is derived — "no options" is the data's extras_policy.
  const bootstrapStructure = fd ? {} : text.bootstrapRows({ items, extras });
  // 🔴 EXTRA_ORDER IS THE MIRROR OF ITEM_ORDER, and it exists for the same reason: Firestore hands
  // docs back in hashed-id order, so an ordering that is not carried explicitly is an ordering that
  // is lost. Items have had this since 1c-a; extras never did, because nothing read them back. Once
  // the reader returns extras, "which option comes first in the group" is a customer-visible fact
  // with no other home — it cannot be derived from the category namespace (that orders the GROUPS)
  // and it cannot be derived from the keys (sorting them would reorder the menu).
  const structure = { schema_version: 2, item_order: items.map((i) => i.key), extra_order: extras.map((e) => e.key) };
  // 1A Task 4 — the display structures the build used to drop. Each comes from the STORE when the
  // store authored it (the portal owns these once a merchant has edited them) and from the form
  // literal otherwise, which is the same source the seed bootstraps from — so the two paths agree at
  // cutover and the parity gate can prove it.
  // A form literal this brand may simply not declare — x_pizza has no exposure maps at all.
  const safeLiteral = (name) => { try { return text.read(name, '{', '}'); } catch (_) { return null; } };
  const carryStructure = (field, fromLiteral) => {
    if (fd) { if (fd[field] !== undefined) structure[field] = fd[field]; return; }
    try { const v = fromLiteral(); if (v !== undefined && v !== null) structure[field] = v; } catch (_) { /* this brand's form declares none */ }
  };
  // B12 (PLAN-5f-B12 r1 §1): WHICH optional fields a build emits is DECLARED by `carry` (the renderer contract), never
  // decided by the restaurant's name and never inferred from what happens to be present. The value forms are today's:
  // a per-item boolean for has_photo (including an explicit false); the two lists exactly as given.
  // The STRUCTURED path reads the store's authored categories, so a merchant can rename, reorder and group categories in
  // the portal rather than having them silently follow dish `cat` values; self-consistency is guarded by validateSource,
  // which requires the authored categories to be a superset of the categories the dishes actually use. The TEXT path's
  // categories are the form reader's business (its literal, or the order of first appearance when it declares none).
  structure.categories = fd ? fd.categories : text.categories(dishes);                 // id/name/subcats/layout, in order
  if (carry.has_photo) {
    const hasPhoto = new Set(fd ? (fd.has_photo || []) : text.readSet('HAS_PHOTO'));
    for (const it of items) it.has_photo = hasPhoto.has(it.key);            // per-item; the Set regenerates from these
  }
  // A carried list the source does not STATE is left OUT (B12, Codex #860): absence is meaningful (menu-gates reads «not authored»
  // from it) and `undefined` is not a value Firestore stores — the publisher's write would be refused. A stated list, even [], is kept.
  for (const [field, readText] of [['pickup_only_cats', () => text.read('PICKUP_ONLY_CATS')], ['weekend_only_cats', () => text.read('WEEKEND_ONLY_CATS')]]) {
    // B12b (Codex #867 P1-1): a list the SOURCE states is carried for every restaurant — the carry flag decides only whether a
    // form's TEXT is read for it. (A flag-false catalog used to save an authored list and then drop it here: never enforced.)
    if (!fd && !carry[field]) continue;
    const list = fd ? fd[field] : readText();
    if (list !== undefined) structure[field] = list;
  }
  // ── 1D add-product B (rev 6, UNIFORM): required-choice groups for EVERY brand — outside the brand branches. ──
  // launcher → variant ids, from the store when it authored them, else the form literal (absent ⇒ no groups, and the
  // key stays ABSENT — never `{}`). The literal's basePrice is STRIPPED: "desde" is derived at emission and an
  // authored copy is only something to drift. Placed right after the branches so la_musa's structure key order
  // (categories → variant_items → badges …) is exactly today's.
  {
    // ABSENT vs MALFORMED: only a literal the form does not DECLARE means "no groups" (x_pizza's form has none); a declared
    // literal that will not parse still throws, exactly as before — a silently-dropped map would vanish every launcher.
    const declaredLiteral = (name) => { try { return text.read(name, '{', '}'); } catch (e) { if (/^form_literal_not_found:/.test(String(e && e.message))) return null; throw e; } };
    const authoredVariants = fd ? fd.variant_items : declaredLiteral('VARIANT_ITEMS');
    if (authoredVariants) {
      structure.variant_items = {};
      for (const [k, spec] of Object.entries(authoredVariants)) {
        const { basePrice, ...rest } = spec;      // eslint-disable-line no-unused-vars
        structure.variant_items[k] = rest;
      }
    }
  }
  // 2a Task 6 — redemption eligibility. The order forms carry no literal for this (it lives in
  // rewards-redeem-config.js), so BOTH paths derive it from that code authority: the store path so the
  // seed can author it, the text path so the pre-flip parity gate has something to compare against.
  // Without it on the code side, every publish would trip the gate on a field code never emitted.
  // The option-group namespace and the badge definitions — display structures the build used to drop.
  // The namespace is DERIVED from the extras' own categories when the form is the source, exactly as
  // the seed derives it, so both bootstrap paths produce the same ordering.
  carryStructure('badges', () => text.read('TAG_BADGES', '{', '}'));
  // PLAN 4 r3 §8.1 — the ORDER badges are chosen in: STORE-ONLY. It reaches the store through the additive migration
  // (§8.2), never the bootstrap text, so the text path stays byte-identical (and so do the goldens it feeds).
  carryStructure('badge_priority', () => bootstrapStructure.badge_priority);
  // 🔴 THE STORE WINS ONCE IT HAS AUTHORED ONE. This read `structure.extra_categories === undefined`
  // without ever COPYING fd.extra_categories, so the check always fell through and a merchant who
  // reordered their option groups had that order silently replaced by first-appearance .cat order.
  // Source-inversion is the point of the whole slice: derivation is the BOOTSTRAP, not the authority.
  //
  // Invisible to the parity gate, because at bootstrap the authored order IS the derived order.
  carryStructure('extra_categories', () => undefined); carryStructure('staged_categories', () => undefined);   // S4 R2.1: carried into the version, never served (CARRIED_FROM_STRUCTURE)
  if (structure.extra_categories === undefined) {
    const cats = [];
    for (const e of extras) {
      const c = e.display && e.display.cat;
      if (typeof c === 'string' && c && !cats.includes(c)) cats.push(c);
    }
    if (cats.length) structure.extra_categories = cats;
  } structure.extra_order = require('./extras-projection').groupMajorOrder(structure.extra_order, extras, structure.extra_categories);   // S2-core §2.3: the ONE group order (group-major)

  // 🔴 EXPOSURE — which options each dish is offered — and the LEGACY maps DERIVED from it.
  //
  // The maps used to be carried straight from the form literal, which made them a second authored
  // source for a fact the exposure model already owns, and one that cannot express a deny: the shape
  // is purely additive, so x_pizza's "Nutella is offered nothing" is not representable in it at all.
  // They are output now, re-derived on every build. The store's own exposure wins once it has one;
  // otherwise it is extracted from the brand's maps (la_musa) or authored from its renderer (x_pizza).
  //
  // After extra_categories, deliberately: an authored allow-all is a list OF those categories.
  carryStructure('exposure', () => undefined);
  attachExposure(restaurantId, structure, items, {
    byCategory: fd ? fd.extras_by_category : safeLiteral('EXTRAS_BY_CATEGORY'),
    byItem: fd ? fd.extras_by_item : safeLiteral('EXTRAS_BY_ITEM'),
  });

  const REDEEM_FIELDS = ['redeem_eligible_cats', 'redeem_eligible_items', 'redeem_eligible_extras'];
  if (fd && REDEEM_FIELDS.some((f) => fd[f] !== undefined)) {
    // The STORE authored it → the store wins. This is the whole inversion: once a merchant edits
    // eligibility in the portal, the code constants must stop having a vote.
    for (const f of REDEEM_FIELDS) if (fd[f] !== undefined) structure[f] = fd[f];
  } else {
    attachRedeemFields(restaurantId, structure, items, opts.extrasTable);
  }
  // B5 (UNIFORM, outside every brand branch): the weekend-policy statement is carried for EVERY restaurant; appended last, so a
  // structure without one is byte-identical to today's. weekend_only_cats is not touched here.
  if (fd && fd.weekend_policy !== undefined) structure.weekend_policy = fd.weekend_policy;
  if (!fd) structure.weekend_policy = { authored: true };   // B5: the CODE seed states its policy, as it states its pair (the list is weekend_only_cats) — the only shape a version is published in
  return { items, extras, structure, ...(opts.keyMode == null ? {} : { key_mode: opts.keyMode }), ...(opts.extrasModel == null ? {} : { extras_model: opts.extrasModel }), ...(opts.frozenKeys == null ? {} : { frozen_keys: opts.frozenKeys }), ...(opts.frozenExtraKeys == null ? {} : { frozen_extra_keys: opts.frozenExtraKeys }) };
}

// 🔴 "DESDE" IS DERIVED, EVERY TIME. The launcher keeps its own authoritative price — a bare launcher
// id is orderable and costs that (menu-pricing.js:83) — while the customer is shown the cheapest thing
// they can actually pick. Two different facts about the same dish: Pad Thai launches at L414 and
// starts from L307.
//
// Derived rather than authored because an authored copy is a number that can disagree with the
// variants it claims to summarise, and nothing about it would look wrong. Nobody notices "desde L 307"
// over a menu whose cheapest protein is now L280 until a customer does.
//
// Returns null rather than a guess when no variant carries a usable price: a starting price that is
// not a real variant's price is worse than none, because the form would render it.
function deriveStartingPrice(launcher, variants) {
  void launcher;                       // the launcher's own price is deliberately NOT an input
  const prices = (variants || [])
    .map((v) => v && v.price)
    .filter((p) => Number.isInteger(p) && p > 0);
  return prices.length ? Math.min(...prices) : null;
}

// The inverse — reconstruct the form's dish array + aux structures from schema-v2 records. 1c-b will
// render a bundle from this; 1c-a uses it to PROVE the round-trip is lossless.
// The LAUNCHER MAP as it is SERVED: label + variant ids as authored, and a "desde" DERIVED at
// emission from the variants those ids name. Shared by the bundle generator and the catalog reader —
// one definition, so a version cannot generate one starting price and read back another.
//
// The shape is the one the form literal had (label, basePrice, variantIds, then anything else), so
// the regenerated bundle is byte-identical to what ships today. `basePrice` is destructured OUT
// explicitly: without that it lands in `...others`, and the spread comes last — a stale authored
// copy would overwrite the value just derived, which is the one thing this emission exists to
// prevent.
function resolveVariants(items, structure) {
  const out = {};
  const spec_map = (structure && structure.variant_items) || null;
  if (!spec_map || typeof spec_map !== 'object') return out;
  const byUiId = new Map(items.map((i) => [String(i.display && i.display.id), i]));
  for (const [launcherId, spec] of Object.entries(spec_map)) {
    const variants = (spec.variantIds || []).map((id) => byUiId.get(String(id))).filter(Boolean);
    const { label, basePrice: _authored, variantIds, ...others } = spec;    // eslint-disable-line no-unused-vars
    out[launcherId] = { label, basePrice: deriveStartingPrice(byUiId.get(String(launcherId)), variants), variantIds, ...others };
  }
  return out;
}

function rebuildFormMenu(restaurantId, items, structure, extras, carryIn) {
  const carry = carrySetOf(carryIn, restaurantId);   // B12: the same declared set the build wrote by (r1 §2) — never the restaurant's name
  const byKey = new Map(items.map((i) => [i.key, i]));
  const order = (structure && structure.item_order) || items.map((i) => i.key);
  const dishes = order.map((k) => {
    const rec = byKey.get(k);
    if (!rec) throw new Error(`rebuild_missing_item: ${restaurantId}/${k}`);
    return rec.display;
  });
  // 🔴 EXTRAS ARE REQUIRED, not optional. Emitting them "when supplied" would mean a caller that
  // forgot produces a bundle with no options on it and no error — a menu whose every dish silently
  // loses its add-ons. The one thing this task exists to fix must not be skippable by omission.
  if (!Array.isArray(extras)) {
    throw new Error(`rebuild_missing_extras: ${restaurantId} — the bundle must carry the extras display records`);
  }
  const byExtraKey = new Map(extras.map((e) => [e.key, e]));
  const extraOrder = (structure && structure.extra_order) || extras.map((e) => e.key);
  const out = {
    dishes,
    extras: extraOrder.map((k) => {
      const rec = byExtraKey.get(k);
      if (!rec) throw new Error(`rebuild_missing_extra: ${restaurantId}/${k}`);
      return rec.display;
    }),
  };
  // 1D add-product B (rev 6, UNIFORM): categories, then the groups, for EVERY brand — before the brand-specific tail,
  // so la_musa's body order (categories → variant_items → has_photo) is exactly today's and x_pizza's is unchanged
  // while it has no groups.
  out.categories = structure.categories;
  if (Object.prototype.hasOwnProperty.call(structure, 'variant_items') && structure.variant_items) {
    // THE COMPAT ALIAS. 1A ships before 1B, and the live form reads variant_items[...].basePrice for
    // its "desde" and its per-choice delta maths (la-musa-orders/index.html:1974, 2165, 4136, 4144).
    // Emitting only a new field would render "desde L undefined" and wrong deltas on a form nobody has
    // updated yet — so the bundle still carries basePrice, now DERIVED here rather than authored
    // upstream. It is an output of the variants, computed at emission, and there is no stored copy of
    // it anywhere for the two to drift apart.
    // Emitted by the SAME resolver the READER uses, so the bundle's variants and the reader's
    // variants cannot say different things about the same version — the parity gate compares two
    // outputs of one function rather than two implementations that happen to agree today.
    out.variant_items = resolveVariants(items, structure);
  }
  // The per-item booleans become ONE array of the keys whose flag is true, SORTED, placed after variant_items (r2 §3).
  if (carry.has_photo) out.has_photo = order.filter((k) => byKey.get(k).has_photo).sort();
  for (const field of ['pickup_only_cats', 'weekend_only_cats']) if (structure[field] !== undefined) out[field] = structure[field];   // absent stays absent (above); a list the version carries is always stated (B12b: the build decides, once)
  return out;
}

// THE LIVE BUILD: structured input only. formData, the item price table, the extras table and the carry set are all handed
// in; there is no text reader, so nothing here can open a form.
function buildCatalog(catalogId, opts) {
  const o = opts || {};
  if (!o.formData) throw new Error(`formdata_required: ${catalogId}`);
  if (o.extrasTable === null || typeof o.extrasTable !== 'object' || Array.isArray(o.extrasTable)) throw new Error(`no_extras_table: ${catalogId}`);   // handed in, always — no per-brand table is known here
  return assembleCatalog(catalogId, o, null);
}

module.exports = { buildCatalog, assembleCatalog, rebuildFormMenu, resolveVariants, deriveStartingPrice, pricingKeyOf, extrasKeyOf, carrySetOf, CARRY_FIELDS };
