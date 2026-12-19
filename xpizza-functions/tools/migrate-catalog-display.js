'use strict';
// ---------------------------------------------------------------------------
// Portal 1A Task 8 — THE PROVENANCE MERGE. The migration that gives the live catalog its display
// dataset without changing one charged or served value.
//
// 🔴 PRICES COME FROM WHAT IS LIVE, NEVER FROM CODE. The whole reason this is a merge and not a
// re-seed: by the time it runs, a merchant may have published a price that no longer matches
// menu-pricing.js, and rebuilding from code would silently revert it. Every price in the candidate is
// the captured document's own. The code tables are never consulted here — not as a default, not as a
// fallback, not to fill a gap.
//
// WHAT COMES FROM WHERE, per field:
//   • price, display.price, item display records, item_order, categories, variants, gate cats,
//     redemption  → THE CAPTURED DOCUMENT (the live version, or the merchant's draft).
//   • extras display records, the extra-category namespace, badges, exposure
//     → THE DEPLOYED SERVING ARTIFACT, because the catalog has never carried them. An extra was
//       persisted as {key, price}; its name, its group and who is offered it live in the form.
//
// AMBIGUITY IS REFUSED, NEVER GUESSED. The join between "a priced key" and "a display record" is the
// only place this can go wrong quietly, so every way it can be non-1:1 is a rejection with a reason:
// two artifact records resolving to one pricing key, a record resolving to no priced key, a priced
// key no record describes. A migration that guesses is a migration that renames someone's dish.
//
// 🔴 PROVENANCE IS A REPORT, NOT A FIELD. The version content hash covers the structure document
// WHOLESALE, so a per-field provenance marker written into menu_structure would make two versions
// with an identical menu hash differently — and read as "the menu changed" to 1B and 1C. The
// provenance is returned alongside the candidate and never appears inside it.
//
// THE CANDIDATE IS A SOURCE DOCUMENT, built by the SAME builder every other publish path uses. Not a
// bespoke assembly: the key↔display bijection, the extras bijection and the complete validator are
// the rules that already govern a publish, and a migration that met different ones would be a
// migration whose output nothing else could accept.
// ---------------------------------------------------------------------------
const { SCHEMA_VERSION, KNOWN_STRUCTURE_FIELDS, validateSource, sourceToBuildInputs, sourceRefOf, encodeUpdateTime, canonicalize, extrasKeyOf } = require('../catalog/source-store');
const { buildCatalogV2, pricingKeyOf, formSource, readLiteral, readSetLiteral } = require('../catalog/form-menu-source');
const { attachExposure, assertExposureMatchesToday } = require('../catalog/exposure-source');
const { attachRedeemFields } = require('../catalog/redeem-source');
const { readPointerSnap } = require('../catalog/catalog-firestore');

const refuse = (reason, detail) => { const e = new Error(`migration_refused_${reason}: ${detail}`); e.code = `migration_refused_${reason}`; throw e; };

// ── THE DEPLOYED SERVING ARTIFACT ────────────────────────────────────────────────────────────────
// The shipped form, read as data. This is the artifact customers are being served from right now,
// which is what makes it the right provenance for display fields the catalog never carried.
function deployedArtifact(restaurantId, formText = null) {
  const src = formText === null ? formSource(restaurantId) : formText;
  const lit = (name, o, c) => { try { return readLiteral(src, name, o, c); } catch (_) { return null; } };
  assertExposureMatchesToday(restaurantId, src);   // the authored exclusion set still matches the renderer
  return {
    dishes: lit('MENU') || [],
    extras: lit('EXTRAS') || [],
    categories: lit('CATEGORIES'),
    variant_items: lit('VARIANT_ITEMS', '{', '}'),
    badges: lit('TAG_BADGES', '{', '}'),
    extras_by_category: lit('EXTRAS_BY_CATEGORY', '{', '}'),
    extras_by_item: lit('EXTRAS_BY_ITEM', '{', '}'),
    has_photo: (() => { try { return readSetLiteral(src, 'HAS_PHOTO'); } catch (_) { return []; } })(),
  };
}

// A display collection from the artifact, indexed by the PRICING key — the only join that means
// anything, and the one place a silent mismatch would rename someone's dish.
function indexByPricingKey(restaurantId, records, keyOf, what) {
  const byKey = new Map();
  for (const rec of records) {
    const key = keyOf(restaurantId, rec);
    if (typeof key !== 'string' || !key) {
      refuse('unkeyable', `${restaurantId} — a ${what} record in the deployed artifact resolves to no pricing key: ${JSON.stringify(rec).slice(0, 120)}`);
    }
    if (byKey.has(key)) {
      refuse('ambiguous', `${restaurantId}/${key} — two ${what} records in the deployed artifact resolve to the SAME pricing key; the merge will not choose between them`);
    }
    byKey.set(key, rec);
  }
  return byKey;
}

// ── THE MERGE ────────────────────────────────────────────────────────────────────────────────────
// `captured` is a source-shaped document whose PRICES are authoritative: the live version, or the
// merchant's draft. Both are merged by the same function, because "what this document already says
// wins, and only the gaps come from the artifact" is one rule, not two.
function upgradeDocument(restaurantId, captured, artifact) {
  const provenance = {};
  const note = (path, from) => { provenance[path] = from; };

  const capturedItems = Array.isArray(captured.items) ? captured.items : [];
  const capturedExtras = Array.isArray(captured.extras) ? captured.extras : [];
  if (!capturedItems.length) refuse('empty', `${restaurantId} — the captured document has no items; there is nothing to migrate`);

  /* B5: the key mode and the extras model are DATA, and — like every price here — they come from WHAT IS LIVE, never from code:
     the captured document's own statement (a draft states them at its top level; a captured version on its record). A capture
     that states no key mode is refused: this tool never supplies one. */
  const stated = (f) => (captured[f] !== undefined ? captured[f] : (captured.record && typeof captured.record === 'object' ? captured.record[f] : undefined));
  const km = stated('key_mode'); const extrasModel = stated('extras_model');
  if (km !== 'id' && km !== 'name') refuse('key_mode_missing', `${restaurantId} — the captured document states no key mode; it was published before the pricing migration and cannot be merged`);
  const dishByKey = indexByPricingKey(restaurantId, artifact.dishes, (r, rec) => pricingKeyOf(r, rec, km), 'dish');
  const extraByKey = indexByPricingKey(restaurantId, artifact.extras, (r, rec) => extrasKeyOf(r, rec, km), 'extra');
  const photo = new Set(artifact.has_photo || []);

  // ITEMS — price always the captured one; display kept if the capture has it, taken from the
  // artifact only to fill a gap.
  const items = capturedItems.map((it) => {
    if (typeof it.key !== 'string' || !it.key) refuse('malformed', `${restaurantId} — a captured item has no pricing key`);
    const out = { key: it.key, price: it.price };
    note(`items.${it.key}.price`, 'captured');
    if (it.display && typeof it.display === 'object') {
      out.display = it.display;
      note(`items.${it.key}.display`, 'captured');
    } else {
      const fromArtifact = dishByKey.get(it.key);
      if (!fromArtifact) {
        refuse('undescribed', `${restaurantId}/${it.key} — priced in the catalog and described nowhere: no display record in the capture and none in the deployed artifact`);
      }
      out.display = { ...fromArtifact };
      note(`items.${it.key}.display`, 'artifact');
    }
    // 🔴 THE SHOWN PRICE FOLLOWS THE CHARGED ONE. A display record taken from the artifact carries
    // the price the FORM was shipped with, which is exactly the value a live edit has moved on from.
    // Copying it over unchanged is how a migration reverts a price while every count still matches.
    if (out.display.price !== out.price) {
      out.display = { ...out.display, price: out.price };
      note(`items.${it.key}.display.price`, 'captured');
    }
    if (it.has_photo !== undefined) { out.has_photo = it.has_photo; note(`items.${it.key}.has_photo`, 'captured'); }
    else if (photo.size) { out.has_photo = photo.has(it.key); note(`items.${it.key}.has_photo`, 'artifact'); }
    return out;
  });

  // ...and the SAME reverse walk for dishes. A per-item loop only ever sees what is PRICED, so a dish
  // the deployed form offers and the catalog does not price is invisible to it — the candidate builds
  // cleanly and the dish is simply gone. That is a dish a customer can order today disappearing at
  // cutover, which is the loudest possible version of "ambiguity is refused, never guessed".
  //
  // It was enforced for extras and not for items. Same principle, one collection, unwritten.
  const pricedItems = new Set(items.map((i) => i.key));
  for (const [key] of dishByKey) {
    if (!pricedItems.has(key)) {
      refuse('unpriced', `${restaurantId}/${key} — the deployed artifact offers a dish the catalog does not price; migrating would silently drop a dish customers can order today`);
    }
  }

  // EXTRAS — the half the catalog never carried. Price captured, description from the artifact.
  //
  // 🔴 IN THE DEPLOYED ORDER, and this is not cosmetic. A capture comes back in Firestore's DOC-ID
  // order, and the ids are content hashes — so the captured sequence is effectively random
  // ("Salsa Blanca, Whipped Ricotta, Maíz, Pepperoni…" against a form that offers "Salsa Roja, Salsa
  // Blanca, Salsa Calabrian Chili…"). The builder derives extra_order from THIS array, so migrating
  // in capture order would serve every merchant's options shuffled, on the first read after cutover.
  // Anything the artifact does not order is appended rather than dropped.
  const artifactOrder = new Map([...extraByKey.keys()].map((k, i) => [k, i]));
  const orderedCaptured = capturedExtras.slice().sort((a, b) => {
    const ai = artifactOrder.has(a.key) ? artifactOrder.get(a.key) : Number.MAX_SAFE_INTEGER;
    const bi = artifactOrder.has(b.key) ? artifactOrder.get(b.key) : Number.MAX_SAFE_INTEGER;
    return ai - bi;
  });
  const extras = orderedCaptured.map((ex) => {
    if (typeof ex.key !== 'string' || !ex.key) refuse('malformed', `${restaurantId} — a captured extra has no pricing key`);
    const out = { key: ex.key, price: ex.price };
    note(`extras.${ex.key}.price`, 'captured');
    if (ex.display && typeof ex.display === 'object') {
      out.display = ex.display;
      note(`extras.${ex.key}.display`, 'captured');
    } else {
      const fromArtifact = extraByKey.get(ex.key);
      if (!fromArtifact) {
        refuse('undescribed', `${restaurantId}/${ex.key} — an option is charged for and described nowhere: no display record in the capture and none in the deployed artifact`);
      }
      out.display = { ...fromArtifact };
      note(`extras.${ex.key}.display`, 'artifact');
    }
    if (out.display.price !== out.price) {
      out.display = { ...out.display, price: out.price };
      note(`extras.${ex.key}.display.price`, 'captured');
    }
    return out;
  });

  // ...and the reverse direction. A record in the artifact that the catalog does not price is an
  // option a customer can be offered and never charged for — the one direction a per-item loop
  // cannot see, because it only ever walks what is priced.
  const pricedExtras = new Set(extras.map((e) => e.key));
  for (const [key] of extraByKey) {
    if (!pricedExtras.has(key)) {
      refuse('unpriced', `${restaurantId}/${key} — the deployed artifact offers an option the catalog does not price; migrating it would either invent a price or drop the option`);
    }
  }

  // STRUCTURE — the capture's, with the gaps filled and the authored "desde" stripped.
  const structure = JSON.parse(JSON.stringify(captured.structure || {}));
  // 🔴 ANYTHING THE SCHEMA DOES NOT KNOW ABOUT IS DROPPED HERE. The structure is deep-copied from the
  // capture, and the upgraded DRAFT is persisted verbatim — no builder in between to discard an
  // unknown key, unlike the publish path. So a stray field already sitting on a captured structure
  // (a debug stamp, a marker from some earlier tool, a provenance annotation someone added) would
  // ride into the draft and from there into the next published version's structure hash, where it
  // reads as "the menu changed".
  //
  // This is what makes "provenance can never reach a persisted document" unconditional rather than
  // true-of-what-this-file-writes. The field list lives in source-store beside the schema it
  // describes, and the seed's own keys are asserted to be a subset of it.
  for (const f of Object.keys(structure)) {
    if (!KNOWN_STRUCTURE_FIELDS.includes(f)) { delete structure[f]; note(`structure.${f}`, 'dropped-unknown'); }
  }
  structure.schema_version = SCHEMA_VERSION;
  for (const f of Object.keys(structure)) note(`structure.${f}`, 'captured');

  // 🔴 STRIP THE AUTHORED basePrice. Task 7's validator refuses one outright — "desde" is derived at
  // emission — so an un-stripped capture publishes nothing and an un-stripped DRAFT fails on the
  // merchant's next portal publish, with no clue that a migration put it there. The served bundle
  // re-derives the same number, so nothing a customer sees moves.
  if (structure.variant_items && typeof structure.variant_items === 'object') {
    for (const [launcher, spec] of Object.entries(structure.variant_items)) {
      if (spec && typeof spec === 'object' && Object.prototype.hasOwnProperty.call(spec, 'basePrice')) {
        const { basePrice, ...rest } = spec;      // eslint-disable-line no-unused-vars
        structure.variant_items[launcher] = rest;
        note(`structure.variant_items.${launcher}.basePrice`, 'stripped');
      }
    }
  }
  if (!Array.isArray(structure.item_order) || !structure.item_order.length) {
    structure.item_order = items.map((i) => i.key);
    note('structure.item_order', 'derived');
  }
  if (!structure.categories && artifact.categories) { structure.categories = artifact.categories; note('structure.categories', 'artifact'); }
  if (!structure.badges && artifact.badges && Object.keys(artifact.badges).length) { structure.badges = artifact.badges; note('structure.badges', 'artifact'); }

  // THE EXTRA-CATEGORY NAMESPACE, in the artifact's own order — the order options are offered in.
  if (structure.extra_categories === undefined) {
    const cats = [];
    for (const rec of artifact.extras) {
      const c = rec && rec.cat;
      if (typeof c === 'string' && c && !cats.includes(c)) cats.push(c);
    }
    if (cats.length) { structure.extra_categories = cats; note('structure.extra_categories', 'artifact'); }
  }
  // extra_order is NOT set here. The builder derives it from the extras array — which is now in the
  // deployed order — and a second copy computed here would be a second source for the same fact,
  // silently ignored by the one path that actually publishes. That is exactly how the ordering came
  // to be wrong in the first place.
  note('structure.extra_order', 'derived-from-extras-order');

  // EXPOSURE — extracted from the artifact's maps, or authored from its renderer. The legacy maps
  // are re-derived from it rather than carried, so there is one authority and one output.
  const hadExposure = Object.prototype.hasOwnProperty.call(structure, 'exposure');
  attachExposure(restaurantId, structure, items, { byCategory: artifact.extras_by_category, byItem: artifact.extras_by_item });
  if (!hadExposure && structure.exposure) note('structure.exposure', 'artifact');

  // Redemption eligibility, if the capture predates it carrying any.
  if (structure.redeem_eligible_cats === undefined) {
    const extraTable = {}; for (const e of extras) extraTable[e.key] = e.price;
    attachRedeemFields(restaurantId, structure, items, extraTable);
    note('structure.redeem_eligible_cats', 'derived');
  }

  const source = { restaurant_id: restaurantId, schema_version: SCHEMA_VERSION, key_mode: km, ...(extrasModel === undefined ? {} : { extras_model: extrasModel }), items, extras, structure };
  // Fail closed at ASSEMBLY, not at publish time: a candidate that cannot validate must not reach a
  // CLI that would try to publish it, and a draft that cannot validate must not be written back over
  // one that could.
  validateSource(source, restaurantId);
  return { source, provenance };
}

// THE PUBLISH CANDIDATE. Built with the same builder every other publish path uses, and bound to the
// version it was captured from: a concurrent publish invalidates it at the flip rather than
// overwriting whatever landed.
function buildMigrationCandidate(restaurantId, captured, artifact, { source_sha = 'migration' } = {}) {
  const { source, provenance } = upgradeDocument(restaurantId, captured, artifact);
  const inputs = sourceToBuildInputs(source);
  const built = buildCatalogV2(restaurantId, { formData: inputs.formData, priceTable: inputs.priceTable, extrasTable: inputs.extras, keyMode: inputs.keyMode, extrasModel: inputs.extrasModel });
  return {
    source,
    provenance,
    input: { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha, key_mode: built.key_mode, ...(built.extras_model == null ? {} : { extras_model: built.extras_model }) },   // B5: a publication carries its pair
    expected: { activeVersionId: captured.versionId === undefined ? null : captured.versionId },
  };
}

// ── I/O ─────────────────────────────────────────────────────────────────────────────────────────
// Capture the live version as a source-shaped document. The POINTER is read first and the version is
// read THROUGH it, so the id the candidate binds its CAS to is the id it actually captured.
async function captureActiveVersion(db, restaurantId) {
  const pointer = await db.collection('restaurants').doc(restaurantId).collection('meta').doc('active_version').get();
  /* 🔴 RECORDED, NOT FIXED (owner ruling, E-1): THIS BRANCHES ON RAW `pointer.exists` BEFORE THE SHARED
     READER, so "every caller goes through readPointerSnap" — the property E-1 exists for — is not true of
     this line. It refuses SAFELY: a missing pointer stops the tool with a typed sentence, which is the
     same outcome the shared reader would reach. So it is ARCHITECTURAL DRIFT, not a hazard: what it costs
     is the guarantee that one function decides what a pointer means, and the way that guarantee fails is
     by erosion at lines like this one rather than by a wrong answer here.
     TO FIX IT: read through readPointerSnap and map its `active_version_malformed` / `active_pointer_
     malformed` refusals onto this tool's own typed `refuse()`, keeping the operator-facing sentence.
     WHY IT IS NOT FIXED NOW: the slice is closing to a deploy and this changes no outcome. It is recorded
     HERE, at the branch, because that is where the next reader meets it — a notes file nobody opens is
     how this kind of drift becomes permanent. */
  if (!pointer.exists) refuse('no_active_version', `${restaurantId} — nothing is published; there is no live catalog to migrate`);
  /* 🔴 THROUGH THE SHARED READER. This validated the version itself and IGNORED the generation
     entirely, so a pointer whose fence value was garbage migrated happily here while the serving path
     refused it — the same two-readers-one-document split E-1 exists to remove. The tool's own typed
     refusal is kept, so an operator still gets a sentence rather than a stack. */
  let versionId;
  try { versionId = readPointerSnap(pointer, restaurantId).version; }
  catch (e) { refuse('no_active_version', `${restaurantId} — ${(e && e.message) || e}`); }
  const vref = db.collection('restaurants').doc(restaurantId).collection('versions').doc(versionId);
  const [rec, itemSnap, extraSnap, structSnap] = await Promise.all([
    vref.get(), vref.collection('menu_items').get(), vref.collection('extras').get(), vref.collection('meta').doc('menu_structure').get(),
  ]);
  if (!rec.exists) refuse('version_missing', `${restaurantId}/${versionId}`);
  const docsOf = (snap) => snap.docs.map((d) => d.data() || {});
  return {
    versionId,
    record: rec.data() || {},
    items: docsOf(itemSnap),
    extras: docsOf(extraSnap),
    structure: structSnap.exists ? (structSnap.data() || {}) : {},
  };
}

// THE DRAFT UPGRADE — in place, and it must not publish the merchant's pending edits.
//
// The draft is upgraded by the SAME merge, so its prices (which ARE the pending edits) are carried
// exactly as the live version's are. What it gains is the display dataset the schema now requires;
// what it does not gain is a publish. Without this the merchant's next portal publish fails the
// Task-7 validator on a document they never touched — an authored basePrice, or no exposure.
async function upgradeDraftInPlace(db, restaurantId, artifact, { apply = false } = {}) {
  const snap = await sourceRefOf(db, restaurantId).get();
  if (!snap.exists) return { upgraded: false, reason: 'no_draft' };
  const draft = snap.data();
  const revision = encodeUpdateTime(snap.updateTime);
  const { source, provenance } = upgradeDocument(restaurantId, draft, artifact);
  const before = JSON.stringify(canonicalize(draft));
  const after = JSON.stringify(canonicalize(source));
  if (before === after) return { upgraded: false, reason: 'already_current', revision, provenance };
  if (apply) {
    /* 🔴 THE PRECONDITION THAT WAS NEVER THERE. This read
         sourceRefOf(db, restaurantId).set(canonicalize(source), { lastUpdateTime: snap.updateTime })
       and it looked exactly like a guarded write. FIRESTORE'S set() DOES NOT TAKE A PRECONDITION —
       preconditions belong to update() and delete() — so the option was accepted and SILENTLY DROPPED.
       MEASURED against the emulator rather than taken from the docs: with a stale lastUpdateTime,
       `set()` COMMITTED (the value changed) while `update()` refused with code 9. So an operator running
       --apply would REPLACE a merchant's newer draft, by a tool that read as if it were protected.

       🔴 AND THE UNIT SUITE CERTIFIED THE GUARD THAT DID NOT EXIST, which is the part worth remembering:
       catalog/firestore-fake.js enforced `lastUpdateTime` ON set(), so the fake was STRICTER THAN
       FIRESTORE in exactly the direction that hides this. The cell drove the real function, the mutation
       sweep confirmed removing the option broke it, and all of it was measuring a capability the real API
       does not have. The fake no longer honours it on set() — see the note there.

       WHY A TRANSACTION WITH AN EXPLICIT COMPARISON, and not simply update(): update() MERGES, and this
       write must REPLACE — a canonicalized source that drops a field must not leave the old one behind.
       And the comparison is explicit rather than leaning on Firestore's implicit abort, for two reasons:
       it produces a NAMED refusal an operator can act on instead of an opaque ABORTED, and the fake's
       transactions model no conflict detection, so an implicit guard would be untestable — which is how
       this defect survived in the first place. */
    await db.runTransaction(async (tx) => {
      const now = await tx.get(sourceRefOf(db, restaurantId));
      const nowRevision = now.exists ? encodeUpdateTime(now.updateTime) : null;
      if (nowRevision !== revision) {
        throw new Error(`migrate_draft_moved: ${restaurantId} — the draft was at ${JSON.stringify(revision)} when this upgrade was computed and is at ${JSON.stringify(nowRevision)} now; a merchant saved in between and their edit must not be replaced by an upgrade of the draft they superseded. Re-run the migration.`);
      }
      tx.set(sourceRefOf(db, restaurantId), canonicalize(source));
    });
  }
  return { upgraded: true, revision, source, provenance, applied: !!apply };
}

module.exports = {
  deployedArtifact, upgradeDocument, buildMigrationCandidate, captureActiveVersion, upgradeDraftInPlace, indexByPricingKey,
};

// ── THE CLI (owner-run, Task 9) ─────────────────────────────────────────────────────────────────
//
//   node tools/migrate-catalog-display.js              # DRY RUN — reports, writes nothing
//   node tools/migrate-catalog-display.js --apply      # publish the candidate + upgrade the drafts
//
// 🔴 RE-RUNNING --apply PUBLISHES AGAIN AND ADVANCES THE GENERATION FENCE — recorded, not fixed (owner
// ruling, E-1). The DRAFT half is idempotent: it compares before/after and returns `already_current`. The
// PUBLISH half is not, so a rerun after a partial failure produces a second version and takes the fence
// from N to N+1, invalidating anything bound to N — a merchant's standing deletion claim most of all.
// BEFORE RETRYING: check whether the publish landed (`node tools/verify-catalog.js`, or read
// `meta/active_version`). If it did, the drafts can be upgraded without republishing; if it did not,
// rerun. The draft write itself is safe to retry — it refuses `migrate_draft_moved` rather than
// overwriting a merchant who saved in between.
//
// 🔴 THE CANDIDATE IS PUBLISHED HERE, NOT VIA `publish-version --from-store`. The plan's runbook
// sketch routed it that way, and it cannot go that way: --from-store publishes the DRAFT, and a draft
// may hold a merchant's pending, unpublished edits. Publishing it would ship an edit nobody reviewed —
// the one thing this task promises not to do. So the two outputs stay separate: the candidate (built
// from the ACTIVE VERSION) is published under the CAS that binds it to the version it captured, and
// the draft is upgraded in place and left unpublished. Flagged for Task 9's runbook.
if (require.main !== module) return;

try { require('dotenv').config(); } catch (_) { /* dotenv is a devDependency */ }
const admin = require('firebase-admin');
const { requireProject } = require('./require-project');
const { publishVersion } = require('../catalog/catalog-publish');
const { makeRtdbMirror, RTDB_URL } = require('../catalog/mirror-rtdb');

const APPLY = process.argv.includes('--apply');
const RIDS = ['x_pizza', 'la_musa'];

// THE PROJECT GUARD, before anything resolves a credential or constructs a client: a refusal
// here cannot have read or written a byte. See tools/require-project.js.
const PROJECT_ID = requireProject();
admin.initializeApp({ credential: admin.credential.applicationDefault(), projectId: PROJECT_ID, databaseURL: RTDB_URL });
const db = admin.firestore();

(async () => {
  console.log(APPLY ? 'MIGRATION — APPLYING (publishes a version + upgrades each draft)' : 'MIGRATION — DRY RUN (writes nothing)');
  for (const rid of RIDS) {
    const artifact = deployedArtifact(rid);
    const captured = await captureActiveVersion(db, rid);
    const cand = buildMigrationCandidate(rid, captured, artifact, { source_sha: `migrate-${captured.versionId}` });

    // A belt over the braces: by construction every price is the capture's own, so this can only
    // fire if that stopped being true — in which case nothing should be written on any account.
    const from = {}; for (const i of captured.items) from[i.key] = i.price;
    const to = {}; for (const i of cand.input.items) to[i.key] = i.price;
    const moved = Object.keys({ ...from, ...to }).filter((k) => from[k] !== to[k]);
    if (moved.length) throw new Error(`migration_refused_price_moved: ${rid} — ${moved.join(', ')}`);
    const bySource = {};
    for (const v of Object.values(cand.provenance)) bySource[v] = (bySource[v] || 0) + 1;
    console.log(`  ${rid}: captured ${captured.versionId} — ${cand.input.items.length} items + ${cand.input.extraRecords.length} options`);
    console.log(`    provenance: ${Object.entries(bySource).map(([k, v]) => `${v} ${k}`).join(', ')}`);
    console.log(`    prices moved: ${moved.length} (must be 0)`);

    if (APPLY) {
      const res = await publishVersion(db, rid, cand.input, {
        expected: cand.expected,                       // aborts if anything published since the capture
        mirror: makeRtdbMirror(admin.database()),
      });
      console.log(`    published ${res.versionId} (from ${captured.versionId})`);
    }
    const draft = await upgradeDraftInPlace(db, rid, artifact, { apply: APPLY });
    console.log(`    draft: ${draft.upgraded ? (APPLY ? 'UPGRADED in place (its pending edits preserved, nothing published)' : 'would be upgraded') : `unchanged (${draft.reason})`}`);
  }
  console.log(APPLY ? 'NEXT (required): node tools/verify-catalog.js' : 'nothing written. re-run with --apply when the parity gate has passed.');
  process.exit(0);
})().catch((e) => { console.error('migration failed (nothing published unless stated above):', (e && e.stack) || e); process.exit(1); });
