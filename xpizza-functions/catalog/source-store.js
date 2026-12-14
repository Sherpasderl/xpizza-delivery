'use strict';
// ---------------------------------------------------------------------------
// Portal Phase 2a — THE SOURCE STORE. `restaurants/{rid}/meta/source` becomes the single authority
// for everything menu-derived: prices, display records, category structure, variants, photo flags,
// the gate categories, and the form-side extras exposure maps.
//
// Everything here is FAIL-CLOSED. A source that is missing, malformed, or internally inconsistent
// throws rather than returning partial build inputs — a half-read source would publish a half-menu,
// and a publish is what customers are charged from.
//
// KEY ASYMMETRY (the thing most likely to be got wrong): the pricing key is per-brand, and it applies
// to EXTRAS as well as items. x_pizza keys both by NAME; la_musa keys both by ID. The store carries
// `key` explicitly and validates it against the display record, so the two can never drift apart.
// ---------------------------------------------------------------------------
const { pricingKeyOf, deriveStartingPrice } = require('./catalog-build'); const FK = require('./frozen-keys');   // S1a: recorded renames keep their key
const { assertDisplaySafe, checkValue: assertFieldSafe } = require('./display-safety');
const { REWARD_ICONS } = require('./reward-icons');

// The COMPLETE display schema. A source stamped with this validates as a full customer-display
// payload — every dish priced and described, every extra a first-class record, exposure resolvable,
// the variant graph closed, and nothing in it able to carry an XSS payload to today's renderers.
const SCHEMA_VERSION = 2;

// The EXTRAS pricing key now lives BESIDE the item rule in form-menu-source.js — which is what its
// comment always claimed, while the two sat in different modules. Re-exported here so every existing
// importer keeps working and there is still exactly one definition.
const { extrasKeyOf } = require('./catalog-build');
const { ALL: EXPOSURE_ALL } = require('./extras-exposure');
const EXPOSURE_OVERRIDE_FIELDS = new Set(['deny', 'add', 'deny_extras']);   // per-product extras: + the typed, key-only exclusions

// The code-path literals this schema covers. The completeness test asserts every literal the code
// path reads appears here — so a future code-only field cannot silently become uneditable in 2b.
// EXTRAS / EXTRAS_BY_CATEGORY / EXTRAS_BY_ITEM are form-side (no server consumer today) but are
// menu-derived data the portal must own, so they are carried too.
const SOURCE_COVERED_LITERALS = [
  'MENU', 'CATEGORIES', 'VARIANT_ITEMS', 'HAS_PHOTO', 'PICKUP_ONLY_CATS', 'WEEKEND_ONLY_CATS',
  'EXTRAS', 'EXTRAS_BY_CATEGORY', 'EXTRAS_BY_ITEM',
  // 1A Task 4 — badge DEFINITIONS become store data, so a merchant can rename a badge. TAG_PRIORITY
  // (the order they are chosen in) is deliberately NOT here yet: the source carries no priority list,
  // so badge ORDER remains a code literal. Flagged rather than smuggled in — it is Component F work.
  'TAG_BADGES',
];

const sourceRefOf = (db, rid) => db.collection('restaurants').doc(rid).collection('meta').doc('source');

// EVERY field the structure schema knows about. One list, because two would drift: the migration
// strips anything not here before persisting a draft, and the completeness test asserts the real
// seed's own keys are a subset of it — so a field added to the schema and not to this list fails the
// build rather than being silently dropped by the migration that was meant to carry it.
const KNOWN_STRUCTURE_FIELDS = Object.freeze([
  'schema_version', 'item_order', 'extra_order', 'categories', 'extra_categories',
  'variant_items', 'badges', 'exposure', 'extras_by_category', 'extras_by_item',
  'pickup_only_cats', 'weekend_only_cats',
  'badge_priority', 'staged_categories',
  'weekend_policy',   // B5: the weekend-policy STATEMENT ({ authored: true }) — catalog/weekend-policy.js; the list stays in weekend_only_cats
  'redeem_eligible_cats', 'redeem_eligible_items', 'redeem_eligible_extras',
]);

// The draft's REVISION, as a comparable string. Nanoseconds are preserved on purpose: an ISO round
// trip truncates them, and a revision built from a truncated time can never equal the stored one.
// It lives here, beside sourceRefOf, because two things now compare draft revisions — the edit
// token's binding and the pointer-flip CAS — and a second spelling of "which draft is this" is a
// comparison that agrees until someone edits one of them.
const encodeUpdateTime = (ts) => (ts && typeof ts.seconds === 'number'
  ? `${ts.seconds}.${String(ts.nanoseconds || 0).padStart(9, '0')}`
  : String(ts));

// Stable RECURSIVE key ordering. Arrays are left alone: their order is CONTENT here (item_order,
// categories, variant lists), and sorting them would silently rewrite the menu.
//
// 1A Task 5: the definition MOVED to canonical-json.js and is re-exported here, because the version
// content hash needs the same bytes and two copies of a canonicalizer are a hash that agrees until
// someone edits one of them. Importers are unchanged.
const { canonicalize } = require('./canonical-json');

const isPositiveInt = (p) => Number.isInteger(p) && p > 0;   // same rule as the reader + the calculators

function fail(msg) { throw new Error(`source_malformed: ${msg}`); }

// ═══ THE RENDERER CONTRACT ═══════════════════════════════════════════════════════════════════════
// 🔴 SOME FACTS ARE NOT THE SUBMISSION'S TO DECIDE. Whether a category label is printed, and which
// badges exist at all, are properties of the SHIPPED RENDERER — so they must be read from the
// renderer, not inferred from the document being validated.
//
// Inferring them from the submission is a validator that can be talked out of its own rules. Requiring
// a category name only when "some names remain" means deleting EVERY name satisfies it. Checking tags
// against the badges the SOURCE declares means a source can define a ghost badge and reference it —
// and the renderer, which selects from its own list, silently shows nothing.
//
// Derived per brand from that brand's own shipped form, so there is no new restaurant literal here:
// a brand whose form has no CATEGORIES literal renders id-only categories and legitimately carries no
// names; a brand with no badge literal has no badge system to reference.
// 🔴 READ FROM THE COMMITTED ARTIFACT, NOT FROM THE FORM. Deriving this at request time by reading
// the shipped form worked locally and was a hole in production: the forms are not in the functions
// deploy bundle, so the read threw, the throw was caught, and the contract quietly constrained
// nothing — precisely where the constraint mattered. tools/generate-renderer-contract.js bakes it
// into the package and a parity test regenerates and compares, so it cannot drift.
//
// FAIL CLOSED. A missing or unparseable artifact is a broken deployment, not a licence to validate
// less. Everything stops.
let CONTRACT_TABLE = null;
function contractTable() {
  if (CONTRACT_TABLE) return CONTRACT_TABLE;
  let table;
  try { table = require('./renderer-contract.generated'); } catch (e) {
    throw new Error(`source_malformed: the renderer contract artifact is missing or unreadable (${e.message}); refusing to validate against an unknown renderer`);
  }
  if (!table || typeof table !== 'object' || Array.isArray(table)) {
    throw new Error('source_malformed: the renderer contract artifact is not a table; refusing to validate against an unknown renderer');
  }
  CONTRACT_TABLE = table;
  return table;
}

function rendererContract(rid, source) {
  const table = contractTable();
  // 🔴 ABSENT AND FALSY ARE DIFFERENT ANSWERS. `if (!entry)` read null, false, 0 and "" as "this brand
  // is not in the table" — so a corrupted entry for la_musa re-opened exactly the fail-open hole the
  // artifact was baked to close, for that brand only and silently. Own-property membership separates
  // "nobody described this brand" from "this brand's description is broken".
  if (!Object.prototype.hasOwnProperty.call(table, rid)) {
    // B12 (PLAN-5f-B12 r0 D-1, r2 §1): NO SHIPPED FORM — the Sherpa customer app is this catalog's only renderer, and it is
    // the same for every restaurant. It prints category names, so names are required; it draws the catalog's OWN declared
    // categories, so a product can be placed only in one of those (an undeclared one is still category_not_renderable);
    // its badge vocabulary is the shared one — never the keys the submission declares, which would be the document
    // deciding its own rules. `source` is the document being judged: without it there is nothing to derive from, and
    // guessing «no categories» or «any category» would each be wrong for someone, so it is refused.
    const st = source !== null && typeof source === 'object' && !Array.isArray(source) ? source.structure : undefined;
    if (st === null || typeof st !== 'object' || Array.isArray(st) || !Array.isArray(st.categories)) {
      throw new Error(`source_malformed: ${rid} has no shipped renderer, so its contract is derived from the catalog being judged — and none (with a categories list) was given`);
    }
    const declared = [];
    for (const c of st.categories) { const id = c !== null && typeof c === 'object' ? c.id : undefined; if (typeof id === 'string' && id && !declared.includes(id)) declared.push(id); }
    const V = require('./renderer-vocabulary');
    return { categoriesNamed: true, badges: new Set(V.SHARED_BADGES), renderedCategories: declared, choiceBadges: new Set(V.SHARED_CHOICE_BADGES) };
  }
  const entry = table[rid];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)
    || typeof entry.categoriesNamed !== 'boolean' || !Array.isArray(entry.badges)) {
    throw new Error(`source_malformed: the renderer contract for ${rid} is present but malformed; refusing to validate against a renderer it does not describe`);
  }
  // 1D add-product A §1: the categories this renderer DRAWS. Absent → [] (nothing is known to render, so
  // nothing can be ADDED); present but not an array of non-empty strings → malformed, like the fields above.
  let renderedCategories = [];
  if (Object.prototype.hasOwnProperty.call(entry, 'renderedCategories')) {
    if (!Array.isArray(entry.renderedCategories) || entry.renderedCategories.some((c) => typeof c !== 'string' || !c)) {
      throw new Error(`source_malformed: the renderer contract for ${rid} carries a malformed renderedCategories; refusing to guess what it draws`);
    }
    renderedCategories = entry.renderedCategories.slice();
  }
  // 1D add-product B: the badges the shared picker draws on a CHOICE row. Absent → none (fail closed); malformed → refused.
  let choiceBadges = [];
  if (Object.prototype.hasOwnProperty.call(entry, 'choiceBadges')) {
    if (!Array.isArray(entry.choiceBadges) || entry.choiceBadges.some((b) => typeof b !== 'string' || !b)) {
      throw new Error(`source_malformed: the renderer contract for ${rid} carries a malformed choiceBadges; refusing to guess what its picker draws`);
    }
    choiceBadges = entry.choiceBadges.slice();
  }
  return { categoriesNamed: entry.categoriesNamed, badges: new Set(entry.badges), renderedCategories, choiceBadges: new Set(choiceBadges) };
}

// THREE SEPARATE QUESTIONS PER FIELD: is it required, what TYPE must it be, and is its content safe.
// Answering them with one check is how wrong-typed values got through — `desc: {}` stringified to
// "[object Object]", a perfectly safe-looking string, so the only rule that looked at it passed. Each
// field now declares all three and they are evaluated in that order: a missing field is not a type
// error, and a wrong-typed one is not an injection.
const TYPES = {
  string: (v) => (typeof v === 'string' ? null : 'must be a string'),
  number: (v) => (typeof v === 'number' && Number.isFinite(v) ? null : 'must be a finite number'),
  int_positive: (v) => (isPositiveInt(v) ? null : 'must be a positive integer'),
  boolean: (v) => (typeof v === 'boolean' ? null : 'must be a boolean'),
  object: (v) => (v && typeof v === 'object' && !Array.isArray(v) ? null : 'must be an object'),
  array: (v) => (Array.isArray(v) ? null : 'must be an array'),
  string_array: (v) => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? null : 'must be an array of strings'),
  id_ref: (v) => (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) ? null : 'must be a string or a number'),
};

// Evaluate one field against its rule. The ORDER is the point: required, then type, then value, then
// content safety.
function checkField(value, rule, label, field) {
  // 🔴 NULL IS PRESENT, NOT ABSENT. Treating them the same let `structure.badges = null` pass the type
  // gate as "not there" and then crash on Object.entries(null) further down — a TypeError instead of
  // a rejection. Absent means the field was never written; null means it was written as nothing.
  if (value === undefined) {
    if (rule.required) fail(`${label} — ${field} is required`);
    return;
  }
  const typeReason = TYPES[rule.type](value);
  if (typeReason) fail(`${label} — ${field} ${typeReason} (got ${typeof value})`);
  if (rule.nonEmpty && typeof value === 'string' && !value.trim()) fail(`${label} — ${field} must not be blank`);
  // ...and an EMPTY LIST is not non-empty either. `nonEmpty` meant "not a blank string" and silently
  // said nothing about arrays, so a rule asking for a non-empty list got no check at all.
  if (rule.nonEmpty && Array.isArray(value) && value.length === 0) fail(`${label} — ${field} must not be empty`);
  if (rule.enum && !rule.enum.includes(value)) fail(`${label} — ${field} must be one of ${rule.enum.join(', ')} (got ${String(value)})`);
  if (rule.unique && Array.isArray(value) && new Set(value).size !== value.length) fail(`${label} — ${field} has duplicate entries`);
  if (rule.sink) {
    const unsafe = assertFieldSafe(value, rule.sink);
    if (unsafe) fail(`display_unsafe: ${label} — ${field} ${unsafe} [${rule.sink} sink]`);
  }
}

// THE ID TYPE FOLLOWS THE RENDERER, AND THE RENDERER FOLLOWS THE KEYING CONVENTION — so it is derived
// from the one place that convention already lives rather than from a second brand literal. A brand
// that prices items BY ID renders `chg('<id>',1)` and its ids are string slugs; a brand that prices BY
// NAME renders `openDetailModal(<id>)` bare, and its ids are numeric DOM handles. Getting this wrong
// is silent: 'ghost' and '2' both validated as x_pizza dish ids and neither one works.
const ID_S = 'sentinel_id';
const NAME_S = 'sentinel_name';
// A numeric UI id is a DOM handle and an argument to an inline handler — it must be a positive
// integer, not merely a number. -0.5 was accepted and would produce `openDetailModal(-0.5)`.
const dishIdTypeFor = (rid, keyMode) => (pricingKeyOf(rid, { id: ID_S, name: NAME_S }, keyMode) === ID_S ? 'string' : 'int_positive');


// Reject anything that could produce a wrong or partial build. Ordering of checks is deliberate:
// identity → shape → values → bijection → structural coverage, so the error names the first real problem.
// B12b (r3 §2.2): `opts.firstMenu === true` — the TRUSTED authoring context (the caller read that the catalog has no active pointer;
// never taken from a request) — allows the emptiness a first menu starts from: no item yet, no category yet. Every other rule is the same.
function validateSource(source, rid, opts) { const firstMenu = Object(opts).firstMenu === true;
  if (!source || typeof source !== 'object') fail(`${rid} — source is not an object`);
  if (source.restaurant_id !== rid) fail(`${rid} — restaurant_id mismatch (${String(source.restaurant_id)})`); const keyMode = source.key_mode; if (keyMode === undefined) fail(`${rid} — key_mode is required (a source states its key mode; there is no restaurant default)`); if (keyMode !== 'id' && keyMode !== 'name') fail(`${rid} — key_mode must be 'id' or 'name' (${JSON.stringify(keyMode).slice(0, 30)})`); if (source.extras_model === null) fail(`${rid} — extras_model must be 'qty' or 'count_once' (null)`); { const shape = require('./pricing-meta').sourceShape({ key_mode: keyMode, extras_model: source.extras_model }); if (!shape.ok) fail(`${rid} — ${shape.error} (${JSON.stringify(source.extras_model === undefined ? null : source.extras_model).slice(0, 30)})`); } /* B5: none · key_mode alone · the pair (qty only with id) */ const fkProblem = source.frozen_keys === undefined ? null : FK.frozenKeysProblem(source.frozen_keys); if (fkProblem) fail(`${rid} — ${fkProblem}`); const frozen = FK.activeFrozenKeys(source); const FXK = require('./frozen-extra-keys'); const fxProblem = source.frozen_extra_keys === undefined ? null : FXK.frozenExtraKeysProblem(source.frozen_extra_keys); if (fxProblem) fail(`${rid} — ${fxProblem}`); const frozenX = FXK.activeFrozenExtraKeys(source);   /* S2b §3: the recorded extras */ const itemKeys = new Set((Array.isArray(source.items) ? source.items : []).map((i) => i && i.key));
  if (!Array.isArray(source.items) || (source.items.length === 0 && !firstMenu)) fail(`${rid} — items must be a non-empty array`);
  if (!Array.isArray(source.extras)) fail(`${rid} — extras must be an array`);
  const st = source.structure;
  if (!st || typeof st !== 'object') fail(`${rid} — structure missing`);
  if (Object.prototype.hasOwnProperty.call(st, 'weekend_policy') && !require('./weekend-policy').isStatement(st.weekend_policy)) fail(`${rid} — structure.weekend_policy must be exactly { authored: true }`);   // B5: a statement, never a list
  if (!Array.isArray(st.categories) || (st.categories.length === 0 && !firstMenu)) fail(`${rid} — structure.categories must be a non-empty array`);
  if (!Array.isArray(st.item_order)) fail(`${rid} — structure.item_order must be an array`); require('./staged-categories').validateStaged(st, rid, fail);   // S4 §1.2: staged categories

  const catIds = new Set(st.categories.map((c) => c && c.id));
  // Duplicate category ids become duplicate DOM ids (`id="cat-<id>"`), so the second section is
  // unreachable and every lookup finds the first.
  if (catIds.size !== st.categories.length) fail(`${rid} — structure.categories has duplicate ids`);
  // 🔴 CATEGORY NAME IS ALL-OR-NOTHING, stated as ONE rule. A brand whose renderer prints category
  // labels must supply one for every category — dropping a single name leaves a blank tab. It is a
  // requiredness that DEPENDS ON THE DATA rather than an unconditional one, because a brand whose
  // categories are ids only (its labels still HTML literals until 1B) is a coherent state, while a
  // partially named set never is.
  //
  // An aggregate "n of m are named" check said exactly the same thing from the other direction, and
  // the two covered each other so completely that neither could be killed on its own. One rule.
  const contract = rendererContract(rid, source);
  const CATEGORY_RULES = {
    id: { required: true, type: 'string', nonEmpty: true, sink: 'identifier' },
    name: { required: contract.categoriesNamed, type: 'string', nonEmpty: true, sink: 'body' },
    subcats: { required: false, type: 'string_array', unique: true },
    layout: { required: false, type: 'string', enum: ['list', 'grid'] },
  };
  // PLAN-public-menu-display r2 T1: where names are OPTIONAL (the renderer prints none), they are all-or-nothing — a
  // partially named set is never coherent. Where they are REQUIRED (above), the per-category rule already says more.
  if (!contract.categoriesNamed) {
    const namedCount = st.categories.filter((cat) => cat && cat.name !== undefined).length;
    if (namedCount !== 0 && namedCount !== st.categories.length) fail(`${rid} — structure.categories names are all-or-nothing (${namedCount} of ${st.categories.length} named)`);
  }
  for (const c of st.categories) {
    for (const [f, rule] of Object.entries(CATEGORY_RULES)) checkField(c && c[f], rule, `${rid}/cat ${c && c.id}`, f);
    // Each declared subcategory becomes its own grid; declaring one twice renders every dish in it
    // twice, which reads as a duplicated menu rather than as a mistake.
    for (const sc of (Array.isArray(c.subcats) ? c.subcats : [])) {
      const unsafe = assertFieldSafe(sc, 'body');
      if (unsafe) fail(`display_unsafe: ${rid}/cat ${c.id} — subcats entry ${unsafe} [body sink]`);
    }
  }
  const seen = new Set();
  for (const it of source.items) {
    if (!it || typeof it !== 'object') fail(`${rid} — a non-object item`);
    if (typeof it.key !== 'string' || !it.key) fail(`${rid} — item missing a string key`);
    if (!isPositiveInt(it.price)) fail(`${rid}/${it.key} — price is not a positive integer`);
    if (!it.display || typeof it.display !== 'object') fail(`${rid}/${it.key} — item missing its display record`);
    // The key IS the pricing identity; it must agree with the display record it describes, or an edit
    // to the display name would silently reprice (x_pizza) or orphan (la_musa) the item.
    const derived = pricingKeyOf(rid, it.display, keyMode);
    if (derived !== it.key && frozen.get(String(it.display.id)) !== it.key) fail(`${rid}/${it.key} — key does not match its display record (derived ${String(derived)})`); if (derived !== it.key && itemKeys.has(derived)) fail(`${rid}/${it.key} — renamed to ${JSON.stringify(derived)}, another product's key`);
    if (seen.has(it.key)) fail(`${rid}/${it.key} — duplicate item key`);
    seen.add(it.key);
    if (it.display.cat != null && !catIds.has(it.display.cat)) fail(`${rid}/${it.key} — references unknown category ${it.display.cat}`);
  }
  const eseen = new Set();
  for (const ex of source.extras) {
    if (!ex || typeof ex.key !== 'string' || !ex.key) fail(`${rid} — extra missing a string key`);
    if (!isPositiveInt(ex.price)) fail(`${rid}/extra ${ex.key} — price is not a positive integer`);
    if (eseen.has(ex.key)) fail(`${rid}/extra ${ex.key} — duplicate extra key`);
    eseen.add(ex.key);
    // EXTRAS CARRY THE SAME PRICING-KEY ASYMMETRY AS ITEMS, and it is easy to get wrong: x_pizza
    // extras price by NAME while their display record ALSO has an `id` ('e1'), and la_musa extras
    // price by that id. A seed that keyed x_pizza extras by `e1` would round-trip cleanly and hash
    // stably — and price nothing, because no cart line would ever match. Fail closed on it.
    if (ex.display) {
      const derived = extrasKeyOf(rid, ex.display, keyMode);
      const recorded = frozenX.get(String(ex.display.id)) === ex.key && (!source.frozen_extra_keys[ex.key].minted || require('./mint-opaque').OPAQUE_SYNTAX.test(ex.key));   /* S2b §3: a server-recorded entry (a minted reuse / a rename) */ if (derived !== ex.key && !recorded) fail(`${rid}/extra ${ex.key} — key does not match its display record (derived ${String(derived)} under key mode ${String(keyMode)}: an extra is keyed by its name under «name», by its id under «id»)`);
    }
  }
  // (The old conditional display-price checks lived here. They only compared when the field happened
  // to be present — the case that renders a blank price was the one they skipped — and the strict
  // rules below subsume them entirely. A redundant guard no test can distinguish is how drift returns.)
  // CATEGORY SUPERSET (portal ruling): the authored categories must cover every category the dishes
  // actually use. Categories are store-authored so a merchant can rename/reorder/group them, which
  // means they can also drift — this catches both a dropped category and a dish pointing at a ghost.
  const usedCats = new Set(source.items.map((i) => i.display && i.display.cat).filter((c) => c != null));
  for (const c of usedCats) if (!catIds.has(c)) fail(`${rid} — authored categories are missing ${c}, which a dish uses`);

  // ═══ THE COMPLETE DISPLAY PAYLOAD (1A Task 2) ══════════════════════════════════════════════════
  // Everything below exists because 1A makes this source the ONE thing the customer form is built
  // from. "Valid" therefore has to mean "a customer can be shown this", not just "the prices add up".
  if (source.schema_version !== SCHEMA_VERSION) {
    fail(`${rid} — schema_version must be ${SCHEMA_VERSION} (the complete display schema); got ${String(source.schema_version)}`);
  }

  // ── DISHES: display price MANDATORY, not "checked when present" ───────────────────────────────
  // The old rule only compared display.price when it happened to exist, so a dish with no display
  // price passed validation and then rendered blank or fell back to a literal. Mandatory closes it.
  // Every dish field, declared once: what must be there, what type it must be, and which sink it
  // reaches. Ad-hoc checks were how `desc: {}` and a string dish id got through — each was written
  // for the one failure someone had in mind at the time.
  // The STRUCTURE carries its own version, distinct from the source's. It was ruled exempt and so was
  // never checked at all — the census refuses an exemption, which is how this surfaced.
  checkField(st.schema_version, { required: false, type: 'int_positive' }, `${rid}`, 'structure.schema_version');
  const dishIdType = dishIdTypeFor(rid, keyMode);
  const ITEM_RULES = {
    key: { required: true, type: 'string', nonEmpty: true },
    price: { required: true, type: 'int_positive' },
    display: { required: true, type: 'object' },
    has_photo: { required: false, type: 'boolean' },
  };
  const DISPLAY_RULES = {
    id: { required: true, type: dishIdType, sink: 'identifier' },
    cat: { required: true, type: 'string', nonEmpty: true, sink: 'identifier' },
    name: { required: true, type: 'string', nonEmpty: true, sink: 'attribute' },
    price: { required: true, type: 'int_positive' },
    desc: { required: false, type: 'string', sink: 'body' },
    subcat: { required: false, type: 'string', nonEmpty: true, sink: 'body' },
    emoji: { required: false, type: 'string', sink: 'body' },
    color: { required: false, type: 'string', sink: 'color' },
    img: { required: false, type: 'string', sink: 'url' },
    tags: { required: false, type: 'string_array', unique: true, sink: 'identifier_list' },
    variantOf: { required: false, type: 'id_ref' },
    choice: { required: false, type: 'string', nonEmpty: true, sink: 'body' },
    // 1D add-product B (rev 6, §0b.7): the ONE "no extras" representation, stamped on a launcher and every variant.
    // Absent = today's behaviour; the only authored value is 'none'.
    extras_policy: { required: false, type: 'string', enum: ['none'] },
    // PLAN 4 r3 §8.1 (OWNER RULING (a)): the reward-picker icon, from the closed set the shipped sprite draws.
    reward_icon: { required: false, type: 'string', enum: REWARD_ICONS },
  };
  const uiIds = new Map();
  for (const it of source.items) {
    for (const [f, rule] of Object.entries(ITEM_RULES)) checkField(it[f], rule, `${rid}/${it.key}`, f);
    const d = it.display;
    for (const [f, rule] of Object.entries(DISPLAY_RULES)) checkField(d[f], rule, `${rid}/${it.key}`, `display.${f}`);
    // Present AND equal in one rule: `undefined !== 340`, so strict equality already rejects a missing
    // display price. The old rule's mistake was the opposite — it skipped the comparison when the
    // field was absent, which is exactly the case that renders a blank price.
    if (d.price !== it.price) fail(`${rid}/${it.key} — display price ${String(d.price)} must be present and equal to the authoritative price ${it.price}`);
    // A variant with no choice label renders a blank row in a REQUIRED selection list.
    if (d.variantOf != null && (typeof d.choice !== 'string' || !d.choice.trim())) {
      fail(`${rid}/${it.key} — is a variant but carries no choice label, so its row in the required selection would be blank`);
    }
    // UI ids reach the DOM as strings, so two that differ only by type collide there.
    const uid = String(d.id);
    if (uiIds.has(uid)) fail(`${rid}/${it.key} — duplicate UI id ${uid} (also ${uiIds.get(uid)}); ids collide as DOM strings`);
    uiIds.set(uid, it.key);
  }

  // ── SUBCATEGORY COVERAGE ─────────────────────────────────────────────────────────────────────
  // An item whose subcat its category never declares DISAPPEARS: the renderer groups by the declared
  // subcats and silently drops the rest. A vanished dish is indistinguishable from a deleted one.
  const subcatsByCat = new Map(st.categories.map((c) => [c && c.id, Array.isArray(c && c.subcats) ? c.subcats : null]));
  for (const it of source.items) {
    const sub = it.display.subcat;
    const declared = subcatsByCat.get(it.display.cat);
    // BOTH directions vanish. If the category groups by subcats, the renderer builds one grid per
    // declared subcat and an item with NO subcat is in none of them — so "absent" is as fatal as
    // "wrong", and only checking the value when it happened to exist missed exactly half of it.
    if (declared && declared.length) {
      if (sub == null) fail(`${rid}/${it.key} — category ${it.display.cat} groups by subcategory, so an item without a subcat would not render at all`);
      if (!declared.includes(sub)) fail(`${rid}/${it.key} — subcat ${sub} is not declared by category ${it.display.cat}, so the item would not render at all`);
    } else if (sub != null) {
      fail(`${rid}/${it.key} — declares subcat ${sub} but category ${it.display.cat} declares no subcategories`);
    }
  }

  // ── EXTRAS AS FIRST-CLASS DISPLAY RECORDS ────────────────────────────────────────────────────
  // The extra-category namespace is SEPARATE from structure.categories: "Salsas & Queso" is not a
  // dish category and never was, so requiring membership there would reject every real extra.
  // 🔴 TYPE-VALIDATED WHENEVER PRESENT; REQUIRED only when extras exist. The whole block used to sit
  // inside `if (extras.length > 0)`, so a menu that sells no add-ons could carry
  // `extra_categories: null` / 7 / "broken" / {} and nothing looked at it. An emptiness test may
  // decide whether a value is NEEDED; it must never decide whether a present value is CHECKED.
  const extraCats = st.extra_categories;
  checkField(extraCats, { required: source.extras.length > 0, type: 'string_array', unique: true }, `${rid}`, 'structure.extra_categories');
  if (Array.isArray(extraCats)) {
    for (const c of extraCats) if (!c.trim()) fail(`${rid} — structure.extra_categories holds a blank entry`);
  }
  if (source.extras.length > 0 && extraCats.length === 0) {
    fail(`${rid} — structure.extra_categories (the ordered extra-category namespace) must be non-empty when extras exist`);
  }
  const extraCatSet = new Set(Array.isArray(extraCats) ? extraCats : []);
  // 🔴 A THIRD NAMESPACE. Extras are selected by UI id — `EXTRAS.find(e => e.id === id)` — so two
  // extras sharing one resolve to the FIRST and the second can never be chosen, whatever the customer
  // taps. Independent of the dish ids and of the pricing keys: x_pizza extras key by NAME and their
  // ids are form-local handles, so uniqueness there is not implied by anything already checked.
  const extraUiIds = new Map();
  for (const ex of source.extras) {
    checkField(ex.display, { required: true, type: 'object' }, `${rid}/extra ${ex.key}`, 'display');
    // An extra is SELECTED by a STRING id — `EXTRAS.find(e => e.id === id)` compares against the id
    // that came back out of the DOM, so a numeric one never matches and the extra becomes
    // unselectable. The dish id follows its brand's convention; this one is a string in both.
    const EXTRA_RULES = {
      id: { required: true, type: 'string', nonEmpty: true, sink: 'identifier' },
      cat: { required: true, type: 'string', nonEmpty: true, sink: 'body' },
      name: { required: true, type: 'string', nonEmpty: true, sink: 'body' },
      price: { required: true, type: 'int_positive' },
      // PLAN 4 r3 §8.1 (advisor ruling, flag 2): an extra the reward picker offers carries its icon too
      reward_icon: { required: false, type: 'string', enum: REWARD_ICONS },
    };
    for (const [f, rule] of Object.entries(EXTRA_RULES)) checkField(ex.display[f], rule, `${rid}/extra ${ex.key}`, `display.${f}`);
    if (ex.display.price !== ex.price) fail(`${rid}/extra ${ex.key} — display price ${String(ex.display.price)} must be present and equal to the authoritative price ${ex.price}`);
    if (!extraCatSet.has(ex.display.cat)) {
      fail(`${rid}/extra ${ex.key} — cat ${ex.display.cat} is not in the declared extra-category namespace (it is a separate namespace from the dish categories)`);
    }
    const euid = String(ex.display.id);
    if (extraUiIds.has(euid)) fail(`${rid}/extra ${ex.key} — duplicate extra UI id ${euid} (also ${extraUiIds.get(euid)}); selection resolves to the first and the second is unreachable`);
    extraUiIds.set(euid, ex.key);
  }

  // ── EXPOSURE MAP VALUES ──────────────────────────────────────────────────────────────────────
  // The keys were already checked; the VALUES were not, so a map could expose a category that does
  // not exist and simply offer nothing — invisible, and exactly the kind of silence 1A removes.
  // A value may name an extra-CATEGORY or an individual extra KEY (the resolver's key-level add).
  const extraKeys = new Set(source.extras.map((e) => e.key));
  const legalExposureValue = (v) => extraCatSet.has(v) || extraKeys.has(v);
  for (const field of ['extras_by_category', 'extras_by_item']) {
    const map = st[field];
    if (map === undefined) continue;
    // A plain object BEFORE traversal: `extras_by_item = 7` walked straight past Object.entries(7),
    // which yields nothing, so a scalar where a map belongs was silently an empty map.
    checkField(map, { required: false, type: 'object' }, `${rid}`, `structure.${field}`);
    for (const [k, vals] of Object.entries(map)) {
      // (the map's KEYS are already checked against the category/item namespaces further up; a second
      //  copy here was redundant and could not be killed on its own)
      checkField(vals, { required: true, type: 'string_array', unique: true }, `${rid}`, `structure.${field}.${k}`);
      for (const v of vals) {
        if (!legalExposureValue(v)) fail(`${rid} — structure.${field}.${k} references ${v}, which is neither a declared extra-category nor a known extra`);
      }
    }
  }

  // ── EXPOSURE: THE AUTHORITY ──────────────────────────────────────────────────────────────────
  // 🔴 THE MAPS ABOVE CANNOT SAY NO. Their shape is purely additive, so "this dish is offered nothing
  // at all" — x_pizza's Nutella — is not expressible in them; it lived as a name comparison inside a
  // renderer, where no merchant could see it, edit it, or publish it. `structure.exposure` is the
  // shape that can, and the maps are re-derived from it as output for pre-1B consumers.
  //
  // REQUIRED once the menu sells options. A menu with extras and no exposure is a menu whose options
  // nobody is offered — which renders as an empty options panel, not as an error, and is precisely the
  // silence this slice exists to remove.
  const exposure = st.exposure;
  checkField(exposure, { required: source.extras.length > 0, type: 'object' }, `${rid}`, 'structure.exposure');
  if (exposure !== undefined && exposure !== null && typeof exposure === 'object' && !Array.isArray(exposure)) {
    checkField(exposure.category_allow, { required: true, type: 'object' }, `${rid}`, 'structure.exposure.category_allow');
    checkField(exposure.item_overrides, { required: true, type: 'object' }, `${rid}`, 'structure.exposure.item_overrides');
    for (const [cat, allow] of Object.entries(exposure.category_allow || {})) {
      if (!catIds.has(cat)) fail(`${rid} — structure.exposure.category_allow references unknown category ${cat}`);
      checkField(allow, { required: true, type: 'string_array', unique: true }, `${rid}`, `structure.exposure.category_allow.${cat}`);
      for (const v of allow) {
        if (!extraCatSet.has(v)) fail(`${rid} — structure.exposure.category_allow.${cat} references ${v}, which is not a declared extra-category`);
      }
    }
    // per-product extras (PLAN rev 2.1 §2/§3): a VARIANT never carries its own typed exclusions — its launcher's list governs
    // the whole group — so the variant keys are known before the overrides are read
    const variantKeys = new Set(source.items.filter((it) => it && it.display && it.display.variantOf !== undefined && it.display.variantOf !== null).map((it) => it.key));
    for (const [key, ov] of Object.entries(exposure.item_overrides || {})) {
      if (!seen.has(key)) fail(`${rid} — structure.exposure.item_overrides references unknown item ${key}`);
      checkField(ov, { required: true, type: 'object' }, `${rid}/${key}`, 'exposure override');
      // An override that says nothing is a no-op someone believed was doing something.
      if (ov && typeof ov === 'object' && !Array.isArray(ov)
        && !Object.prototype.hasOwnProperty.call(ov, 'deny') && !Object.prototype.hasOwnProperty.call(ov, 'add')
        && !Object.prototype.hasOwnProperty.call(ov, 'deny_extras')) {
        fail(`${rid}/${key} — an exposure override must deny, add or deny_extras something`);
      }
      // the override's fields are exactly these three: an unknown one is an instruction nothing carries out
      if (ov && typeof ov === 'object' && !Array.isArray(ov)) {
        for (const f of Object.keys(ov)) if (!EXPOSURE_OVERRIDE_FIELDS.has(f)) fail(`${rid}/${key} — exposure override has an unknown field ${f}`);
      }
      // TYPED, KEY-ONLY exclusions (§2, codex r3 P2-2): entries resolve EXCLUSIVELY as existing extra keys — category
      // selectors and the '*' sentinel are unsupported; a key spelled like a category is still a key and never expands
      const typed = ov && ov.deny_extras;
      if (typed !== undefined) {
        checkField(typed, { required: true, type: 'string_array', unique: true, nonEmpty: true }, `${rid}/${key}`, 'exposure deny_extras');
        for (const v of typed) {
          if (!extraKeys.has(v)) fail(`${rid}/${key} — deny_extras references ${v}, which is not an existing extra key (category selectors and ${EXPOSURE_ALL} are not supported here)`);
        }
        if (variantKeys.has(key)) fail(`${rid}/${key} — deny_extras on a variant: its launcher's list governs the whole group`);
      }
      for (const side of ['deny', 'add']) {
        const list = ov && ov[side];
        if (list === undefined) continue;
        // nonEmpty: an override carrying `deny: []` says nothing — the dish should simply not be in
        // the map. A rule that is present and empty reads as "considered and decided" when nobody did.
        checkField(list, { required: true, type: 'string_array', unique: true, nonEmpty: true }, `${rid}/${key}`, `exposure ${side}`);
        for (const v of list) {
          // The deny-everything sentinel is legal ONLY as a deny: "add everything" is not a rule this
          // resolver has, and accepting it would be accepting an instruction nothing carries out.
          if (v === EXPOSURE_ALL) {
            if (side === 'deny') continue;
            fail(`${rid}/${key} — ${EXPOSURE_ALL} is a deny-everything sentinel and has no meaning as an add`);
          }
          if (!extraCatSet.has(v) && !extraKeys.has(v)) {
            fail(`${rid}/${key} — exposure ${side} references ${v}, which is neither a declared extra-category nor a known extra`);
          }
          // per-product extras (§2): a legacy entry naming BOTH an extra-category and an extra key is ambiguous — it would
          // reach the whole category while reading like one extra (none exist today; the gate-0 audit found none). The typed
          // deny_extras says "this extra" unambiguously.
          if (extraCatSet.has(v) && extraKeys.has(v)) {
            fail(`${rid}/${key} — exposure ${side} ${v} names both an extra-category and an extra key (ambiguous); use deny_extras for the one extra`);
          }
        }
      }
    }
  }

  // ── VARIANT GRAPH ────────────────────────────────────────────────────────────────────────────
  // A launcher offers a required choice between real variants. Every way that graph can be open —
  // an orphan, a dangling id, an empty choice, a cycle, a variant claimed by two launchers, a
  // variant nobody lists — ends as a dish a customer can reach and cannot order.
  // (A pre-traversal typing pass over every collection lived here. Once `null` counts as PRESENT
  //  rather than absent, each collection is already typed where it is used — badges in the badge
  //  block, the exposure maps in theirs, the gate and redemption arrays in theirs — so a present-null
  //  one is a clean rejection at that point rather than a TypeError. The extra pass was a duplicate no
  //  test could distinguish, which is the shape of a guard that quietly stops meaning anything.)
  // Typed BEFORE traversal. Substituting {} for anything non-object meant a null or a string where the
  // variant map belongs simply became "this menu has no variants" — the launcher's own dishes then
  // validated as ordinary items and the required choice vanished.
  checkField(st.variant_items, { required: false, type: 'object' }, `${rid}`, 'structure.variant_items');
  // Subsumed by the type check above (a present-but-wrong map is already rejected), so restoring the
  // old `typeof === 'object' ? x : {}` breaks no test. Kept because "absent means none" and "anything
  // I cannot read means none" are different statements, and only one of them is true.
  const vi = st.variant_items === undefined ? {} : st.variant_items;
  {
    const byUiId = new Map(source.items.map((i) => [String(i.display.id), i]));
    const claimed = new Map();
    for (const [launcherId, spec] of Object.entries(vi)) {
      if (!byUiId.has(String(launcherId))) fail(`${rid} — variant launcher ${launcherId} is not a real item (orphan)`);
      const ids = spec && spec.variantIds;
      if (!Array.isArray(ids) || ids.length === 0) fail(`${rid} — variant launcher ${launcherId} offers an empty choice list`);
      // 🔴 basePrice IS THE "desde" AND IT REACHES UNESCAPED HTML TWICE. Typed as a number, which is
      // what closes the injection: a number cannot be markup. It must also be the real minimum
      // SELECTABLE variant price — the launcher keeps its own, higher, authoritative price (Pad Thai
      // launches at L414 and starts from L307), so the two are deliberately NOT equated.
      const VARIANT_RULES = {
        label: { required: true, type: 'string', nonEmpty: true, sink: 'body' },
        variantIds: { required: true, type: 'array' },
        // 1D add-product B (§0b.7): an optional authored prompt (the picker derives "Elegí tu {label}" otherwise)
        prompt: { required: false, type: 'string', nonEmpty: true, sink: 'body' },
      };
      for (const [f, rule] of Object.entries(VARIANT_RULES)) checkField(spec && spec[f], rule, `${rid}/variant ${launcherId}`, f);

      // 🔴 "DESDE" IS DERIVED, SO IT MUST NOT BE AUTHORED. Task 2 required an authored basePrice and
      // checked it equalled the cheapest selectable variant — which caught a drifted copy. Not storing
      // one at all is stronger: there is no second number for the variants to disagree with, so the
      // form's "desde" is a fact about the variants by construction rather than a claim checked after
      // the fact. Refused even when the authored value is CORRECT, because being right today is not
      // the property being protected.
      // 🔴 THE KEY, NOT THE VALUE. `spec.basePrice !== undefined` reads `{ basePrice: undefined }` —
      // an own property that is very much authored — as absent. The third time this exact confusion
      // has produced a hole here, and the answer is the same each time: ask whether the field was
      // WRITTEN, not what it was written as.
      if (spec && Object.prototype.hasOwnProperty.call(spec, 'basePrice')) {
        fail(`${rid} — variant launcher ${launcherId} authors a basePrice; "desde" is derived from the variants at emission and must not be stored (an authored copy is a number that can drift from what it summarises)`);
      }
      // ...and one must be DERIVABLE, or the form renders a launcher with no starting price at all.
      const desde = deriveStartingPrice(byUiId.get(String(launcherId)), ids.map((v) => byUiId.get(String(v))).filter(Boolean));
      if (desde == null) {
        fail(`${rid} — variant launcher ${launcherId} has no variant carrying a usable price, so no starting price could be derived for it`);
      }
      for (const v of ids) {
        // The renderer matches STRICTLY (`p.id === vid`), so a non-primitive reference silently
        // matches nothing and the choice vanishes from a REQUIRED selection. `[id]` stringifies to
        // the same text as `id`, which is exactly how it got through a String()-based comparison.
        if (typeof v !== 'string' && typeof v !== 'number') fail(`${rid} — variant launcher ${launcherId} lists a ${Array.isArray(v) ? 'array' : typeof v} where a variant id belongs; the renderer matches strictly and would drop it`);
        if (String(v) === String(launcherId)) fail(`${rid} — variant launcher ${launcherId} lists itself as a variant (cycle)`);
        const item = byUiId.get(String(v));
        if (!item) fail(`${rid} — variant launcher ${launcherId} lists ${v}, which is not a real item`);
        if (claimed.has(String(v))) fail(`${rid} — variant ${v} is claimed by both ${claimed.get(String(v))} and ${launcherId}`);
        claimed.set(String(v), String(launcherId));
        const parent = item.display.variantOf;
        if (String(parent) !== String(launcherId)) {
          fail(`${rid} — variant ${v} points at launcher ${String(parent)} but is listed by ${launcherId} (bad parent)`);
        }
      }
      // ── 1D add-product B (rev 6, UNIFORM): the GROUP rules, identical for every brand and every group (today's Pad
      //    Thai satisfies each). A group the renderer could not present truthfully is refused here, at SAVE and PUBLISH.
      const launcher = byUiId.get(String(launcherId));
      const members = ids.map((v) => byUiId.get(String(v))).filter(Boolean);
      if (members.length < 2) fail(`${rid} — variant launcher ${launcherId} offers ${members.length} choice(s); a required choice needs at least 2`);
      const seenChoice = new Set();
      for (const m of members) {
        const ch = m.display.choice;
        if (typeof ch !== 'string' || !ch.trim()) fail(`${rid}/${m.key} — a variant of ${launcherId} carries no choice label`);
        const folded = ch.trim().toLowerCase();
        if (seenChoice.has(folded)) fail(`${rid}/${m.key} — the choice "${ch}" appears twice in ${launcherId}`);
        seenChoice.add(folded);
        // category inheritance: a variant can never escape its launcher's restrictions (weekend / redemption / exposure)
        if (m.display.cat !== launcher.display.cat || (m.display.subcat ?? null) !== (launcher.display.subcat ?? null)) {
          fail(`${rid}/${m.key} — a variant must share its launcher's category/subcategory (${launcher.display.cat}${launcher.display.subcat ? '/' + launcher.display.subcat : ''})`);
        }
        // the full pricing / fulfilment name: "{launcher name} - {choice}" (the short choice label is for the picker)
        if (m.display.name !== `${launcher.display.name} - ${ch}`) {
          fail(`${rid}/${m.key} — a variant's name must be "${launcher.display.name} - ${ch}" (got ${JSON.stringify(m.display.name)})`);
        }
      }
      // ONE "no extras" decision per group: the launcher and every variant carry the same extras_policy (or none)
      const pol = (it) => (it.display.extras_policy === undefined ? null : it.display.extras_policy);
      if (members.some((m) => pol(m) !== pol(launcher))) fail(`${rid} — variant launcher ${launcherId}: extras_policy must be the same on the launcher and every variant`);
    }
    // ...and the other direction, checked UNCONDITIONALLY. This used to sit inside `if (variant_items)`,
    // so deleting the whole map made every variant in the menu orphaned and validated cleanly.
    for (const it of source.items) {
      const parent = it.display.variantOf;
      if (parent == null) continue;
      if (!claimed.has(String(it.display.id))) fail(`${rid}/${it.key} — declares variantOf ${parent} but no launcher lists it (missing coverage)`);
    }
    // 🔴 CYCLES IN GENERAL, not just self-reference. `a.variantOf = b; b.variantOf = a` has no
    // self-edge and no launcher, and walking upward from either never terminates — the old check only
    // compared a launcher against its own id, which is one shape of one case.
    for (const it of source.items) {
      const seenPath = new Set();
      let cur = it;
      while (cur && cur.display.variantOf != null) {
        const id = String(cur.display.id);
        if (seenPath.has(id)) fail(`${rid}/${it.key} — variantOf forms a cycle (${[...seenPath].join(' → ')} → ${id})`);
        seenPath.add(id);
        cur = byUiId.get(String(cur.display.variantOf));
      }
    }
  }

  // ── BADGES ───────────────────────────────────────────────────────────────────────────────────
  // A tag is a lookup key into the badge definitions. One that names no definition renders no badge —
  // the merchant sees their "Chef's pick" simply not appear, with nothing to explain it.
  // Badge DEFINITIONS are records too, and `badges.ghost = {}` was accepted — then a tag naming it
  // rendered nothing, which is the same silence the tag rule was written to stop. `cls` reaches a
  // class attribute, so it is constrained like any other attribute-context value.
  if (st.badges !== undefined) {
    checkField(st.badges, { required: false, type: 'object' }, `${rid}`, 'structure.badges');
    for (const [k, def] of Object.entries(st.badges)) {
      checkField(def, { required: true, type: 'object' }, `${rid}/badge ${k}`, 'definition');
      checkField(def.label, { required: true, type: 'string', nonEmpty: true, sink: 'body' }, `${rid}/badge ${k}`, 'label');
      checkField(def.cls, { required: true, type: 'string', nonEmpty: true, sink: 'attribute' }, `${rid}/badge ${k}`, 'cls');
    }
  }
  // The definitions a source may declare are the ones its renderer can actually select. A definition
  // outside that set renders nothing however well-formed it is.
  if (st.badges !== undefined) {                 // a null map was already rejected as a wrong type above
    for (const k of Object.keys(st.badges)) {
      if (!contract.badges.has(k)) fail(`${rid} — badge ${k} is not one the renderer can select (the badge set is fixed by the shipped form, not by this document)`);
    }
  }
  // PLAN 4 r3 §8.1 — the ORDER badges are chosen in. Every entry names a badge THIS document declares, once: a priority
  // entry naming no definition would be chosen and then render nothing.
  if (st.badge_priority !== undefined) {
    checkField(st.badge_priority, { required: false, type: 'string_array', unique: true }, `${rid}`, 'structure.badge_priority');
    for (const k of st.badge_priority) {
      if (!st.badges || !Object.prototype.hasOwnProperty.call(st.badges, k)) fail(`${rid} — badge_priority names ${k}, which this document declares no badge for`);
    }
  }
  // ALWAYS the contract's set — never the source's own keys. A brand with no badge renderer has an
  // EMPTY set, so any tag on it is refused; falling back to what the document declares would hand the
  // decision back to the document.
  // 🔴 A SOURCE-KEYS FALLBACK HERE IS KILLABLE, NOT EQUIVALENT — and this comment used to claim the
  // opposite. The definitions above are bound to the contract set, which makes the source's keys a
  // SUBSET of it, not equal to it: a tag naming a badge the renderer CAN select but that this
  // document never declared is accepted by the rule as written and rejected by the fallback. Subset
  // is not agreement, and reading it as agreement is how an untested branch gets written down as
  // proven. Covered deliberately by the acceptance fixture in source-store.test.js.
  const badgeKeys = contract.badges;
  // 1D add-product B: a CHOICE (a variant) is drawn by the shared picker, which can also show its choice badges; every other
  // item is drawn as a card and may carry only the card badges. Nothing that would render nothing passes, on any brand.
  const choiceBadgeKeys = contract.choiceBadges || new Set();
  for (const it of source.items) {
    const isChoice = it.display.variantOf != null;
    for (const t of (Array.isArray(it.display.tags) ? it.display.tags : [])) {
      if (!badgeKeys.has(t) && !(isChoice && choiceBadgeKeys.has(t))) fail(`${rid}/${it.key} — tag ${t} is not a badge the renderer can select${isChoice ? ' on a choice' : ''}, so it would render nothing`);
    }
  }

  // ── REVERSE MEMBERSHIP: NOTHING DECLARED AND UNUSED ──────────────────────────────────────────
  // The forward direction (every used category is declared) was already checked. 1A means COMPLETE
  // AND CONSISTENT, so the reverse holds too: a declared category nothing is in renders an empty
  // section, and a declared subcategory nothing is in renders an empty heading. Both are far more
  // likely a rename that half-landed than an intention. Refused now; if pre-creating empty categories
  // is ever wanted, that is a deliberate relaxation rather than a gap nobody noticed.
  // The same rule for the EXTRA-category namespace: a declared extra-category no extra is in renders
  // an empty option group. Reverse coverage was written for dish categories only.
  const usedExtraCats = new Set(source.extras.map((e) => e.display && e.display.cat));
  for (const c of (Array.isArray(extraCats) ? extraCats : [])) {
    if (!usedExtraCats.has(c)) fail(`${rid} — extra-category ${c} is declared but no extra is in it (it would render an empty option group)`);
  }
  const usedCatIds = new Set(source.items.map((i) => i.display.cat));
  for (const c of st.categories) {
    if (!usedCatIds.has(c.id)) fail(`${rid} — category ${c.id} is declared but no dish is in it (it would render an empty section)`);
    if (!Array.isArray(c.subcats)) continue;
    const usedSubs = new Set(source.items.filter((i) => i.display.cat === c.id).map((i) => i.display.subcat));
    for (const sc of c.subcats) {
      if (!usedSubs.has(sc)) fail(`${rid} — category ${c.id} declares subcategory ${sc} but no dish is in it (it would render an empty heading)`);
    }
  }

  // ── RENDERING SAFETY, LAST ───────────────────────────────────────────────────────────────────
  // Structure first, then content: an unsafe value in a record that is also malformed should name the
  // malformation. 1B replaces the unsafe renderers; until then this is the only thing standing
  // between an authored value and an executable one.
  for (const it of source.items) assertDisplaySafe(it.display, 'item', `${rid}/${it.key}`);
  for (const ex of source.extras) assertDisplaySafe(ex.display, 'extra', `${rid}/extra/${ex.key}`);
  for (const c of st.categories) assertDisplaySafe(c, 'category', `${rid}/cat/${c && c.id}`);

  // item_order must be a BIJECTION with items — the same three-legged check the display reader uses.
  // Any two of exists/length/uniqueness can hold while the menu is still wrong.
  if (new Set(st.item_order).size !== st.item_order.length) fail(`${rid} — item_order has duplicate keys`);
  for (const k of st.item_order) if (!seen.has(k)) fail(`${rid} — item_order references missing item ${k}`);
  if (st.item_order.length !== source.items.length) fail(`${rid} — item_order covers ${st.item_order.length} of ${source.items.length} items`);
  // the gate categories must exist, or a gate would silently apply to nothing
  for (const field of ['pickup_only_cats', 'weekend_only_cats']) {
    const arr = st[field];
    if (arr === undefined) continue;
    // Unique, like every other reference array: gating the same category twice is not an error the
    // renderer reports, it is simply a list that says one thing twice.
    checkField(arr, { required: false, type: 'string_array', unique: true }, `${rid}`, `structure.${field}`);
    for (const c of arr) if (!catIds.has(c)) fail(`${rid} — structure.${field} references unknown category ${c}`);
  }
  // 2a Task 6 — redemption eligibility. Same shape of guard as the availability gates: a reference to
  // something that does not exist would make a reward silently unredeemable (or, worse, a category
  // whose contents nobody checked). MONEY-ADJACENT, so the reference check is not optional.
  if (st.redeem_eligible_cats !== undefined) {
    if (!Array.isArray(st.redeem_eligible_cats)) fail(`${rid} — structure.redeem_eligible_cats must be an array`);
    if (new Set(st.redeem_eligible_cats).size !== st.redeem_eligible_cats.length) fail(`${rid} — structure.redeem_eligible_cats has duplicates`);
    for (const c of st.redeem_eligible_cats) if (!catIds.has(c)) fail(`${rid} — structure.redeem_eligible_cats references unknown category ${c}`);
  }
  if (st.redeem_eligible_extras !== undefined) {
    if (!Array.isArray(st.redeem_eligible_extras)) fail(`${rid} — structure.redeem_eligible_extras must be an array`);
    if (new Set(st.redeem_eligible_extras).size !== st.redeem_eligible_extras.length) fail(`${rid} — structure.redeem_eligible_extras has duplicates`);
    const extraKeys = new Set((source.extras || []).map((e) => e && e.key));
    for (const k of st.redeem_eligible_extras) {
      // An unpriced allowlist entry is an entry that can never be redeemed — silent, so fail on it.
      if (!extraKeys.has(k)) fail(`${rid} — structure.redeem_eligible_extras references unknown extra ${k}`);
    }
  }
  if (st.redeem_eligible_items !== undefined) {
    if (!Array.isArray(st.redeem_eligible_items)) fail(`${rid} — structure.redeem_eligible_items must be an array`);
    if (new Set(st.redeem_eligible_items).size !== st.redeem_eligible_items.length) fail(`${rid} — structure.redeem_eligible_items has duplicates`);
    // MENU namespace only — an extra belongs in redeem_eligible_extras, and a key in neither namespace
    // is an allowlist entry that can never match anything.
    for (const k of st.redeem_eligible_items) if (!seen.has(k)) fail(`${rid} — structure.redeem_eligible_items references unknown item ${k}`);
  }
  if (st.extras_by_category) {
    for (const c of Object.keys(st.extras_by_category)) if (!catIds.has(c)) fail(`${rid} — extras_by_category references unknown category ${c}`);
  }
  if (st.extras_by_item) {
    { const ids = new Set(source.items.map((i) => String(i.display && i.display.id))); for (const k of Object.keys(st.extras_by_item)) if (!seen.has(k) && !ids.has(k)) fail(`${rid} — extras_by_item references unknown item ${k}`); }   // S2-core §2.2: the build's projection keys by display id (both readers try it first)
  }
}

// Map the store object to EXACTLY the shapes buildCatalogV2 consumes. Items are emitted in
// item_order, so the built structure's ordering comes from the store rather than array happenstance.
function sourceToBuildInputs(source) {
  const byKey = new Map(source.items.map((i) => [i.key, i]));
  const ordered = source.structure.item_order.map((k) => byKey.get(k));
  const priceTable = {};
  for (const i of ordered) priceTable[i.key] = i.price;
  const extras = {};
  for (const e of source.extras) extras[e.key] = e.price;
  const formData = {
    dishes: ordered.map((i) => i.display),                    // VERBATIM — losslessness is by construction
    item_order: source.structure.item_order.slice(),
    categories: source.structure.categories,
    has_photo: ordered.filter((i) => i.has_photo).map((i) => i.key),
  };
  // 1A Task 4: extra_categories (the ordered option-group namespace) and badges (the definitions a tag
  // resolves against) join the list. Both are display data the build was silently dropping, so a
  // catalog built from a source could not group its options or render a badge.
  for (const f of ['variant_items', 'pickup_only_cats', 'weekend_only_cats', 'extras_by_category', 'extras_by_item', 'exposure', 'extra_categories', 'badges', 'badge_priority', 'weekend_policy', 'redeem_eligible_cats', 'redeem_eligible_items', 'redeem_eligible_extras', 'staged_categories']) {   // S4 R2.1: staged categories carried
    if (source.structure[f] !== undefined) formData[f] = source.structure[f];
  }
  if (Array.isArray(source.extras) && source.extras.some((e) => e.display)) {
    formData.extras_display = source.extras.map((e) => e.display).filter(Boolean);
  }
  const fz = source.frozen_keys === undefined ? null : FK.activeFrozenKeys(source); if (fz) formData.frozen_keys = Object.fromEntries(fz); const fx = source.frozen_extra_keys === undefined ? null : require('./frozen-extra-keys').activeFrozenExtraKeys(source); if (fx && fx.size) formData.frozen_extra_keys = Object.fromEntries(fx); return { priceTable, formData, extras, ...(source.extras_model == null ? {} : { extrasModel: source.extras_model }), ...(source.key_mode === undefined ? {} : { keyMode: source.key_mode }), ...(fz ? { frozenKeys: source.frozen_keys } : {}), ...(source.frozen_extra_keys === undefined ? {} : { frozenExtraKeys: source.frozen_extra_keys }) };   // S2b §3: the extras' display id → kept key, losslessly
}

// Read + validate in one step. There is deliberately no "read without validating" export: every
// consumer of the source gets a validated one or an exception.
//
// 🔴 IT RETURNS THE REVISION IT READ, and the two travel together because they are one fact: THIS
// document, AS OF this revision. The cutover CLI used to read the source, build a candidate from it,
// and then separately re-read the draft to state which revision it had published against — so a
// merchant editing and publishing in between was captured as the CLI's OWN baseline, the CAS
// compared that fresh revision against itself, passed, and the stale candidate reverted the edit.
// A price went 230 → 223 with every guard green. Handing the revision back with the document is what
// makes "the revision I built from" the only revision a caller has.
async function readSource(db, rid) {
  const snap = await sourceRefOf(db, rid).get();
  if (!snap || !snap.exists) throw new Error(`source_missing: ${rid}`);
  const source = snap.data();
  validateSource(source, rid);
  return { source, revision: encodeUpdateTime(snap.updateTime) };
}

module.exports = { SCHEMA_VERSION, KNOWN_STRUCTURE_FIELDS, readSource, validateSource, rendererContract, encodeUpdateTime, sourceToBuildInputs, canonicalize, sourceRefOf, isPositiveInt, extrasKeyOf, SOURCE_COVERED_LITERALS };
