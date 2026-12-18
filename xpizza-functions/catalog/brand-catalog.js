'use strict';
// G7a A1 + B5-ONBOARD (PLAN-5f-G7a-catalog-foundation r1 §2, §8; PLAN-5f-B5-ONBOARD r1 §2, r2 §1, r3) — the ONE step that
// creates a new restaurant's catalog. Nothing else creates one: the founders' catalogs were seeded once and are never touched
// here, and B13's init only calls this function.
//
// ONE create-once transaction writes BOTH documents or neither:
//   restaurants/{brand_id}              { catalog: { kind: 'brand', brand_id }, pricing_key_mode }   the brand-catalog marker (r1 §2)
//                                       + the key mode the item writer reads (catalog/add-product-io.js readKeyMode)
//   restaurants/{brand_id}/meta/source  the EMPTY source in the `bootstrap` state, stating the platform's pricing pair and the
//                                       authored weekend policy
// If EITHER document already exists nothing is written (`already_created`) — the missing half is never created beside a
// document this call did not write. The absence checks are reads INSIDE the transaction and both writes are create(), so two
// simultaneous callers produce exactly one winner and a failed write leaves no partial catalog.
//
// The pair is catalog/pricing-meta.js PLATFORM_PAIR and is not a parameter. This module names no restaurant.
//
// The bootstrap state has NO active pointer: the published-menu validator (source-store.js validateSource) stays strict, and the
// first publication goes through the normal publisher (B12 / B12b author the first category and product from this state).
const { PLATFORM_PAIR, validPair } = require('./pricing-meta');
const { isStatement } = require('./weekend-policy');
const { sourceRefOf, SCHEMA_VERSION } = require('./source-store');
const { isBrandId } = require('../brands/brand-model');

const BOOTSTRAP = 'bootstrap';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const parentRefOf = (fs, brandId) => fs.collection('restaurants').doc(brandId);
const sameKeys = (o, keys) => { const k = Object.keys(o); return k.length === keys.length && keys.every((x) => Object.prototype.hasOwnProperty.call(o, x)); };

const parentDoc = (brandId) => ({ catalog: { kind: 'brand', brand_id: brandId }, pricing_key_mode: PLATFORM_PAIR.key_mode });
// the empty catalog a new restaurant starts from: no item, no extra, no category; the pair and the weekend-policy statement stated
const bootstrapSource = (brandId) => ({
  restaurant_id: brandId, schema_version: SCHEMA_VERSION, state: BOOTSTRAP,
  key_mode: PLATFORM_PAIR.key_mode, extras_model: PLATFORM_PAIR.extras_model,
  items: [], extras: [],
  structure: { categories: [], item_order: [], weekend_policy: { authored: true } },
});

// THE BOOTSTRAP VALIDATOR — accepts exactly the state createBrandCatalog writes: an EMPTY catalog that states the platform pair
// and the authored policy. Anything else (another catalog's source, a missing or different pair, any content, any unknown
// field) is refused. Content authored from this state is validated by the writers that add it (B12 / B12b), which extend
// this function with their own rules; it never accepts what it has not checked.
function validateBootstrapSource(source, brandId) {
  const fail = (why) => { throw new Error(`bootstrap_malformed: ${String(brandId)} — ${why}`); };
  if (!isObj(source)) fail('the source is not an object');
  if (!sameKeys(source, ['restaurant_id', 'schema_version', 'state', 'key_mode', 'extras_model', 'items', 'extras', 'structure'])) fail('unexpected or missing fields');
  if (source.restaurant_id !== brandId) fail('the source belongs to another catalog');
  if (source.schema_version !== SCHEMA_VERSION) fail('schema_version');
  if (source.state !== BOOTSTRAP) fail('not in the bootstrap state');
  if (!validPair(source.key_mode, source.extras_model) || source.key_mode !== PLATFORM_PAIR.key_mode || source.extras_model !== PLATFORM_PAIR.extras_model) fail('the pricing pair is not the platform pair');
  if (!Array.isArray(source.items) || source.items.length || !Array.isArray(source.extras) || source.extras.length) fail('a bootstrap catalog holds no item and no extra');
  const st = source.structure;
  if (!isObj(st) || !sameKeys(st, ['categories', 'item_order', 'weekend_policy'])) fail('structure: unexpected or missing fields');
  if (!Array.isArray(st.categories) || st.categories.length || !Array.isArray(st.item_order) || st.item_order.length) fail('a bootstrap catalog holds no category');
  if (!isStatement(st.weekend_policy)) fail('structure.weekend_policy must be exactly the authored statement');
}

// B13 S5b — CLOSING THE CATALOG OF A BRAND THAT IS BEING DELETED. ONE transaction reads the active pointer, the source and the
// parent marker and decides, at that instant, the one fact about this brand that is not under its lifecycle lock:
//   a pointer exists            ⇒ 'published': a menu was published — NOTHING is written (the delete answers not_a_draft)
//   otherwise                   ⇒ 'closed': the source becomes the CLOSED MARKER { restaurant_id, state: 'closed', closed_at }
//                                 (created when the catalog never existed), and the parent marker document is removed
// The marker is permanent. Every writer of this document refuses it on the read it already makes: the publication's flip
// (catalog-publish.js, inside its own transaction — so a publication either committed before this one, and we refuse, or meets the
// marker and writes nothing), the draft save and the draft reset; and createBrandCatalog finds a source and creates nothing — so a
// create that stopped before its catalog step can never build a catalog under a retired id. The parent marker is what the catalog
// listings enumerate (the integrity monitor): without it the closed catalog is no longer listed.
const CLOSED = 'closed';
const isClosedSource = (data) => isObj(data) && data.state === CLOSED;
async function closeBrandCatalog(fs, brandId, at) {
  if (!isBrandId(brandId) || !Number.isFinite(at)) throw new Error('brand-catalog: a brand id and a time are required');
  const [parentRef, sourceRef, pointerRef] = [parentRefOf(fs, brandId), sourceRefOf(fs, brandId), require('./catalog-firestore').activePointerRef(fs, brandId)];
  const hwmRef = parentRef.collection('meta').doc('display_id_hwm');   // the draft's display-id counter (catalog/add-product-io.js): goes with the draft
  return fs.runTransaction(async (tx) => {
    const [pointer, src, parent] = [await tx.get(pointerRef), await tx.get(sourceRef), await tx.get(parentRef)];   // every read first
    if (pointer.exists) return 'published';
    if (!(src.exists && isClosedSource(src.data()))) tx.set(sourceRef, { restaurant_id: brandId, state: CLOSED, closed_at: at });
    if (parent.exists) tx.delete(parentRef);
    tx.delete(hwmRef);
    return CLOSED;
  });
}

async function createBrandCatalog(fs, brandId) {
  if (arguments.length !== 2) throw new Error('brand-catalog: takes exactly (fs, brandId) — the pricing pair is not a parameter');
  if (!isBrandId(brandId)) throw new Error('brand-catalog: bad brand id');
  const source = bootstrapSource(brandId);
  validateBootstrapSource(source, brandId);   // what is written is what the validator accepts, by construction and by check
  const [parentRef, sourceRef] = [parentRefOf(fs, brandId), sourceRefOf(fs, brandId)];
  return fs.runTransaction(async (tx) => {
    const [parent, src] = [await tx.get(parentRef), await tx.get(sourceRef)];   // BOTH absence checks inside the transaction
    if (parent.exists || src.exists) return { ok: true, outcome: 'already_created' };
    tx.create(parentRef, parentDoc(brandId));
    tx.create(sourceRef, source);
    return { ok: true, outcome: 'created' };
  });
}

module.exports = { closeBrandCatalog, isClosedSource, CLOSED, createBrandCatalog, validateBootstrapSource, bootstrapSource, parentRefOf, BOOTSTRAP };
