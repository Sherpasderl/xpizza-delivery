'use strict';
// ---------------------------------------------------------------------------
// B12 (PLAN-5f-B12-deformed-builder r0 D-1 / D-2, r1 §1, r2 §1) — THE SHARED RENDERER VOCABULARY.
//
// A restaurant with no shipped order form is rendered by the Sherpa customer app alone, and the app is the same for every
// restaurant. What such a restaurant's catalog may say is therefore ONE vocabulary, stated here once:
//   SHARED_BADGES         the card badges the customer app draws (customer-app/capp-ui.js BADGE_PRIORITY). This is a synced
//                         copy: catalog/renderer-vocabulary.guard.test.js fails when the two lists differ (rule 4).
//   SHARED_CHOICE_BADGES  the marker on a choice — the same value both form-era contracts carry, so «Recomendada» works
//                         identically for every restaurant (r2 §1).
//   FORMLESS_CARRY        the optional fields a form-less catalog carries: all three, so its version states them the same
//                         way for every such restaurant (r1 §1).
// The two restaurants that still ship an order form keep their entry in the generated contract table
// (catalog/renderer-contract.generated.js) until the forms retire (rule 40); nothing here names them.
// ---------------------------------------------------------------------------
const SHARED_BADGES = Object.freeze(['signature_special', 'chefs_pick', 'must_try', 'crowd_favourite']);
const SHARED_CHOICE_BADGES = Object.freeze(['recommended']);
const FORMLESS_CARRY = Object.freeze({ has_photo: true, pickup_only_cats: true, weekend_only_cats: true });
const CARRY_FIELDS = Object.freeze(['has_photo', 'pickup_only_cats', 'weekend_only_cats']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// The generated table, or a refusal: a missing or malformed artifact is never read as «no restaurant has a form».
function table() {
  let t;
  try { t = require('./renderer-contract.generated'); } catch (e) {
    throw new Error(`source_malformed: the renderer contract artifact is missing or unreadable (${e.message}); refusing to guess what a renderer carries`);
  }
  if (!isObj(t)) throw new Error('source_malformed: the renderer contract artifact is not a table; refusing to guess what a renderer carries');
  return t;
}

// Is this catalog rendered by a shipped order form (an entry in the generated table)? Own-property membership: a present
// but broken entry is «described, and broken», never «absent».
function hasFormEntry(catalogId) {
  if (typeof catalogId !== 'string' || !catalogId) throw new Error('renderer-vocabulary: a catalog id is required');
  return own(table(), catalogId);
}

// THE CARRY SET of a catalog: its form's entry when it has one (exactly three booleans, or refused), the shared constant
// otherwise. The build and the served projection both read it here, so they cannot disagree about which fields exist.
function carryOf(catalogId) {
  if (!hasFormEntry(catalogId)) return FORMLESS_CARRY;
  const entry = table()[catalogId];
  const c = isObj(entry) ? entry.carry : undefined;
  if (!isObj(c) || Object.keys(c).length !== CARRY_FIELDS.length || !CARRY_FIELDS.every((f) => typeof c[f] === 'boolean')) {
    throw new Error(`source_malformed: the renderer contract for ${catalogId} carries no valid carry set; refusing to guess which fields its catalog carries`);
  }
  return { has_photo: c.has_photo, pickup_only_cats: c.pickup_only_cats, weekend_only_cats: c.weekend_only_cats };
}

// The two review-label facts (catalog/review-diff.js «Solo en la app Sherpa»): can the restaurant's renderer draw ANY served
// category / required-choice group? A form's entry says so for that form; the customer app draws whatever the catalog
// declares, so a form-less catalog reads true for both. A field its entry does not state reads null (never guessed).
function genericOf(catalogId) {
  if (!hasFormEntry(catalogId)) return { categoriesGeneric: true, choicesGeneric: true };
  const e = table()[catalogId];
  const b = (v) => (typeof v === 'boolean' ? v : null);
  return { categoriesGeneric: b(isObj(e) ? e.categoriesGeneric : undefined), choicesGeneric: b(isObj(e) ? e.choicesGeneric : undefined) };
}

module.exports = { SHARED_BADGES, SHARED_CHOICE_BADGES, FORMLESS_CARRY, CARRY_FIELDS, hasFormEntry, carryOf, genericOf };
