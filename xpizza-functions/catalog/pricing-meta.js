'use strict';
// B5 (PLAN-5f-B5-pricing-keying r0 §1.2, r1 §2, r5 §3) — a restaurant's PRICING PAIR is data:
//   key_mode      'id' | 'name'          which field of a line / an extra is its pricing key
//   extras_model  'qty' | 'count_once'   qty: one entry per extra, an integer quantity, price × qty, a duplicate refused
//                                        count_once: one entry per instance, each charged once, a quantity ignored
// `qty` requires `id` (a duplicate is refused BY KEY, which needs stable ids); `count_once` goes with either.
// ONE resolution for every reader: the version when it states both, else MISSING with its reason. Never a default, never
// another document; this module is handed no restaurant and names none.
const MODES = Object.freeze(['id', 'name']);
const MODELS = Object.freeze(['qty', 'count_once']);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const validPair = (keyMode, extrasModel) => MODES.includes(keyMode) && MODELS.includes(extrasModel) && (extrasModel !== 'qty' || keyMode === 'id');
const MISSING = (why) => ({ missing: true, why });
// B5-ONBOARD (PLAN-5f-B5-ONBOARD r1 §2; advisor 2026-12-07, Q1): the ONE platform standard for every NEW catalog. A single
// committed constant, checked by the pair's own validator at load; catalog/brand-catalog.js writes it and takes no pair
// argument, so no caller can choose another. The founders' seeded values are their own data and are never rewritten from this.
const PLATFORM_PAIR = Object.freeze({ key_mode: 'id', extras_model: 'qty' });
if (!validPair(PLATFORM_PAIR.key_mode, PLATFORM_PAIR.extras_model)) throw new Error('pricing-meta: PLATFORM_PAIR is not a valid pair');

// { record: the version record's own two fields } ⇒ { key_mode, extras_model, source: 'version' } | { missing: true, why }
// The pair comes from the VERSION and from nowhere else (advisor 12-07 on Codex #738 P1-1: no profile fallback — commit B
// requires migrated versions). A version stating neither field, or the mode alone, has NO pair; one stating anything it should
// not (a bad value, the model alone, an invalid pair) is INVALID. Never a default.
function resolvePricingMeta(sources) {
  const { record } = isObj(sources) ? sources : {};
  const r = isObj(record) ? record : {};
  const rMode = r.key_mode == null ? undefined : r.key_mode; const rModel = r.extras_model == null ? undefined : r.extras_model;
  if (rMode !== undefined && rModel !== undefined) return validPair(rMode, rModel) ? { key_mode: rMode, extras_model: rModel, source: 'version' } : MISSING('version_invalid');
  if (rModel !== undefined || (rMode !== undefined && !MODES.includes(rMode))) return MISSING('version_invalid');
  return MISSING('no_pair');
}

// The SOURCE's shape. Transitional (commit A): none · key_mode alone (what tools/seed-source-store.js builds) · the pair.
// strict (commit B, NEW publications): the pair only.
function sourceShape(source, { strict = false } = {}) {
  const s = isObj(source) ? source : {};
  const mode = s.key_mode == null ? undefined : s.key_mode; const model = s.extras_model == null ? undefined : s.extras_model;
  if (mode !== undefined && model !== undefined) return validPair(mode, model) ? { ok: true, shape: 'pair' } : { ok: false, error: 'pricing_pair_invalid' };
  if (strict) return { ok: false, error: 'pricing_pair_required' };
  if (model !== undefined) return { ok: false, error: 'extras_model_without_key_mode' };
  if (mode === undefined) return { ok: true, shape: 'none' };
  return MODES.includes(mode) ? { ok: true, shape: 'key_mode_only' } : { ok: false, error: 'key_mode_invalid' };
}

// extras_model on the DRAFT write paths — server-owned, the same contract as key_mode (catalog/key-mode.js): a draft may only
// echo what is stored; absent or null keeps the stored value; a change, or one added where none is stored, is refused.
function serverOwnedExtrasModel(draft, stored) {
  const want = stored && stored.extras_model != null ? stored.extras_model : undefined;
  const got = draft && draft.extras_model != null ? draft.extras_model : undefined;
  if (got !== undefined && got !== want) return { ok: false, error: 'extras_model_server_owned' };
  return { ok: true, extras_model: want };
}
function withServerExtrasModel(source, extrasModel) {
  const { extras_model: _ignored, ...rest } = source;   // eslint-disable-line no-unused-vars
  return extrasModel === undefined ? rest : { ...rest, extras_model: extrasModel };
}

module.exports = { MODES, MODELS, PLATFORM_PAIR, validPair, resolvePricingMeta, sourceShape, serverOwnedExtrasModel, withServerExtrasModel };
