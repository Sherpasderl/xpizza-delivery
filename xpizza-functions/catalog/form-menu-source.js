'use strict';
// ---------------------------------------------------------------------------
// Phase 1c-a — BOOTSTRAP source for the schema-v2 catalog.
//
// The display half of the menu (names, descriptions, categories, tags, emoji, colours, photos,
// variants) exists in exactly one place today: the order forms. The PRICE authority is
// menu-pricing.js. This module reads both and produces the schema-v2 catalog records, so the
// catalog becomes a LOSSLESS full-menu store and 1c-b can regenerate the form bundle from it.
//
// The form arrays are plain object literals, so they are SLICED and EVALUATED rather than
// regex-scraped field by field. Field-wise regex would silently drop any field nobody thought to
// match — the opposite of lossless. Evaluation carries the record verbatim, whatever it contains.
//
// SCHEMA NOTE (executor call, flagged for the gate): the verbatim form dish object is stored NESTED
// under `display`, not flattened alongside key/price. Two reasons. (1) Losslessness is then true by
// CONSTRUCTION — 1c-b regenerates a dish by emitting `display` as-is, with no field mapping to get
// wrong. (2) It avoids a real collision: the form record has its own `price` and `id`, and for
// x_pizza the form `id` is a NUMBER while the pricing key is the name, so flattening would need
// renames that are exactly the kind of silent mapping this phase exists to eliminate.
// `{ key, price }` stay top-level and pristine, so the 1b pricing reader is untouched (PIN 1).
// ---------------------------------------------------------------------------
const { readFileSync } = require('fs');
const { join } = require('path');
const { applyBootstrapRows } = require('./menu-structure-rows');
const { MENU_BY_RESTAURANT, EXTRAS_BY_RESTAURANT } = require('./../menu-pricing');

// Relative to this file (xpizza-functions/catalog/) → up two, to the repo root.
const FORM_PATH = {
  x_pizza: ['..', '..', 'xpizza-orders', 'index.html'],
  la_musa: ['..', '..', 'la-musa-orders', 'index.html'],
};
/* B5 — THE CODE SEED'S PRICING PAIR. The two restaurants above were seeded from their order-form files; the pair their seed
   is keyed by is SEED DATA of that legacy path, stated here beside the forms it describes and retired with them. It keys the
   code build (no formData) and the seed tools ONLY. No pricing, reorder or serving code reads it — those read the pair of
   the version they serve — and a restaurant not seeded from a form has no entry (its pair is written at catalog creation).
   RETIRES WITH THE LEGACY FORMS (STANDING rule 40; the tracked form-menu-source retirement item): this module is the frozen
   legacy-form reader, and the constant goes with it. */
const CODE_SEED_PAIR = Object.freeze({ x_pizza: Object.freeze({ key_mode: 'name', extras_model: 'count_once' }), la_musa: Object.freeze({ key_mode: 'id', extras_model: 'qty' }) });
function codeSeedPairOf(restaurantId) {
  if (!Object.prototype.hasOwnProperty.call(CODE_SEED_PAIR, restaurantId)) throw new Error(`code_seed_pair_unknown: ${String(restaurantId).slice(0, 40)} is not a code-seeded restaurant`);
  return CODE_SEED_PAIR[restaurantId];
}

// Scan a balanced <open>…<close> region starting at `begin`, counting delimiters ONLY in code
// position: string bodies (single, double, template) and comments are skipped.
//
// A naive raw-character count works on today's forms but would mis-slice the moment a description or
// a comment contained a bracket — and menu copy is free Spanish prose, while the arrays already carry
// `// ── Individual ──`-style comments. The seed re-runs this on EVERY re-seed (it is not a one-time
// bootstrap), so a silent mis-slice is worth designing out rather than documenting around. The
// round-trip parity stays the backstop: a bad slice fails loudly, never seeds silently.
function scanBalanced(src, begin, open, close, label) {
  let depth = 0;
  for (let i = begin; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {                     // string body — skip to its close
      const quote = c;
      for (i++; i < src.length; i++) {
        if (src[i] === '\\') { i++; continue; }                     // escaped char inside the string
        if (src[i] === quote) break;
      }
      continue;
    }
    if (c === '/' && src[i + 1] === '/') { const nl = src.indexOf('\n', i); if (nl < 0) break; i = nl; continue; }
    if (c === '/' && src[i + 1] === '*') { const ce = src.indexOf('*/', i); if (ce < 0) break; i = ce + 1; continue; }
    if (c === open) depth++;
    else if (c === close) { depth--; if (depth === 0) return src.slice(begin, i + 1); }
  }
  throw new Error(`form_literal_unbalanced: ${label}`);
}
// `const NAME = [ … ]` / `const NAME = { … }`
//
// 1c-b3 COUPLING (important): the form cutover renames each hard-coded literal to `FALLBACK_<NAME>`
// during the expand phase, because the served value now comes from the generated bundle. This
// bootstrap reads the FORM, so it must accept either spelling or the seed itself breaks the moment
// the forms are cut over — and re-seeding is an owner operation that runs on every menu change.
// Both names are tried, `NAME` first (pre-cutover), then `FALLBACK_NAME` (post-cutover). When 1d makes
// the catalog authoritative the form stops being a source at all and this lookup retires with it.
// The cutover's fallback names are spelled out rather than derived, because two of them are not a
// plain prefix of the original (PICKUP_ONLY_CATS → FALLBACK_PICKUP_ONLY).
const FALLBACK_ALIAS = { PICKUP_ONLY_CATS: 'FALLBACK_PICKUP_ONLY', WEEKEND_ONLY_CATS: 'FALLBACK_WEEKEND_ONLY' };
function literalNames(name) { return [name, FALLBACK_ALIAS[name] || `FALLBACK_${name}`]; }
/* 🔴 `const` OR `let`, AND THE KEYWORD IS NOT THE POINT. Portal 1B Task 6 made the globals that the
   live apply REPLACES reassignable, so the form now declares `let MENU = [` and `let EXTRAS = [`. This
   reader is about the LITERAL's contents — the prices the catalog is built from — and matching on the
   declaration keyword made it refuse a form that had merely changed how the binding is declared.
   It failed closed and loudly (form_literal_not_found) rather than silently reading nothing, which is
   the behaviour that made this a five-minute fix instead of a wrong catalog. */
const DECLARATORS = ['const', 'let'];
function findDecl(src, name, open) {
  for (const candidate of literalNames(name)) {
    for (const kw of DECLARATORS) {
      const at = src.indexOf(`${kw} ${candidate} = ${open}`);
      if (at >= 0) return { at, candidate };
    }
  }
  return null;
}
function sliceLiteral(src, name, open, close) {
  const found = findDecl(src, name, open);
  if (!found) throw new Error(`form_literal_not_found: ${name} (tried ${literalNames(name).join(', ')})`);
  return scanBalanced(src, src.indexOf(open, found.at), open, close, found.candidate);
}
const evalLiteral = (lit) => new Function(`return (${lit})`)();          // object/array literals only
const readLiteral = (src, name, open = '[', close = ']') => evalLiteral(sliceLiteral(src, name, open, close));
// `const NAME = new Set([ … ])` — slice the inner array with the same scanner.
function readSetLiteral(src, name) {
  // Post-1c-b3 the form keeps the plain ARRAY as `FALLBACK_<NAME>` (the Set is constructed by the
  // validated select), so accept both the `new Set([…])` and the bare-array spellings.
  for (const candidate of literalNames(name)) {
    // Require `new Set([` — the literal form. After the 1c-b3 cutover the form also contains
    // `const HAS_PHOTO = new Set(<validated select>)`, which must NOT be mistaken for the data.
    const asSet = src.indexOf(`const ${candidate} = new Set([`);
    if (asSet >= 0) return evalLiteral(scanBalanced(src, src.indexOf('[', asSet), '[', ']', candidate));
    const asArr = src.indexOf(`const ${candidate} = [`);
    if (asArr >= 0) return evalLiteral(scanBalanced(src, src.indexOf('[', asArr), '[', ']', candidate));
  }
  throw new Error(`form_literal_not_found: ${name} (tried ${literalNames(name).join(', ')})`);
}

function formSource(restaurantId, root) {
  const rel = FORM_PATH[restaurantId];
  if (!rel) throw new Error(`unknown_restaurant: ${restaurantId}`);
  return readFileSync(join(root || __dirname, ...rel), 'utf8');
}
// A file SHIPPED BESIDE a brand's form (a shared form module it loads by <script src>), or null when it does not exist.
function formSiblingSource(restaurantId, file, root) {
  const rel = FORM_PATH[restaurantId];
  if (!rel) throw new Error(`unknown_restaurant: ${restaurantId}`);
  if (typeof file !== 'string' || !/^[\w.-]+$/.test(file)) throw new Error(`bad_form_sibling: ${file}`);
  try { return readFileSync(join(root || __dirname, ...rel.slice(0, -1), file), 'utf8'); } catch (e) { if (e && e.code === 'ENOENT') return null; throw e; }
}

// B12 (PLAN-5f-B12 r0 D-4, r1 §5): the BUILD, the served projection and the pure key / price helpers live in the form-free
// module catalog/catalog-build.js. This file keeps what is form-era: reading the order forms' text, the code seed's pair and
// the two per-restaurant price tables of the legacy code build. It hands them to the one shared body.
const CB = require('./catalog-build');
const { pricingKeyOf, extrasKeyOf, deriveStartingPrice, resolveVariants } = CB;

// The carry set of a restaurant seeded from a form: its entry in the generated renderer contract (derived by the generator
// from the literals that form declares). Read lazily — the generator itself loads this module.
const carryOfSeeded = (restaurantId) => require('./renderer-vocabulary').carryOf(restaurantId);

// Build the schema-v2 records for one restaurant: items (key + authoritative price + verbatim display)
// and the structure doc (category order/labels, variants, gate flags, and the ITEM ORDER — Firestore
// returns docs in hashed-id order, so the form's array order must be carried explicitly or a
// regenerated bundle would be correct but reordered).
// Portal 2a: `opts.formData` is the STRUCTURED input path — the same build, fed from the source store
// instead of parsed form text. When formData is absent the text path is used: the form is read HERE and
// handed to the shared body as a `text` reader, so every existing caller is untouched.
function buildCatalogV2(restaurantId, opts = {}) {
  const fd = opts.formData || null;
  const seedKeyMode = fd ? undefined : (opts.keyMode != null ? opts.keyMode : codeSeedPairOf(restaurantId).key_mode);   // B5: the CODE build (no formData) is keyed by its seed's pair unless the caller states one
  const src = fd ? null : (opts.formSource || formSource(restaurantId, opts.root));
  const text = fd ? null : {
    keyMode: seedKeyMode,
    read: (name, open, close) => readLiteral(src, name, open, close),
    readSet: (name) => readSetLiteral(src, name),
    bootstrapRows: (built) => applyBootstrapRows(restaurantId, built),
    // A form with a CATEGORIES literal states its categories (id/name/subcats/layout, in order); one with none has nothing
    // else to bootstrap from, so the order of first appearance in MENU is used.
    categories: (dishes) => {
      try { return readLiteral(src, 'CATEGORIES'); } catch (e) { if (!/^form_literal_not_found:/.test(String(e && e.message))) throw e; }
      const order = [];
      for (const d of dishes) if (!order.includes(d.cat)) order.push(d.cat);
      return order.map((id) => ({ id }));
    },
  };
  // the legacy code build's per-restaurant tables: the fallback of THIS reader only (the live build is always handed its tables)
  const built = CB.assembleCatalog(restaurantId, { ...opts, priceTable: opts.priceTable || MENU_BY_RESTAURANT[restaurantId], extrasTable: opts.extrasTable || EXTRAS_BY_RESTAURANT[restaurantId], carry: opts.carry || carryOfSeeded(restaurantId) }, text);
  return built;
}

// The form bundle of a restaurant seeded from a form (the old order forms load it): the shared projection, by that form's carry set.
function rebuildFormMenu(restaurantId, items, structure, extras, carry) {
  return CB.rebuildFormMenu(restaurantId, items, structure, extras, carry || carryOfSeeded(restaurantId));
}

module.exports = { buildCatalogV2, rebuildFormMenu, resolveVariants, deriveStartingPrice, formSource, formSiblingSource, readLiteral, readSetLiteral, pricingKeyOf, extrasKeyOf, codeSeedPairOf };
