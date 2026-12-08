'use strict';
// B5 (PLAN-5f-B5-pricing-keying r0 §1.2, r1 §2, r5 §3) — a restaurant's PRICING PAIR is data:
//   key_mode      'id' | 'name'          which field of a line / an extra is its pricing key
//   extras_model  'qty' | 'count_once'   qty: one entry per extra, an integer quantity, price × qty, a duplicate refused
//                                        count_once: one entry per instance, each charged once, a quantity ignored
// `qty` requires `id` (a duplicate is refused BY KEY, which needs stable ids); `count_once` goes with either.
// ONE resolution for every reader (pricing, display, rollback): the version when it states both, else the profile,
// else MISSING with its reason. Never a default; this module is handed no restaurant and names none.
const MODES = Object.freeze(['id', 'name']);
const MODELS = Object.freeze(['qty', 'count_once']);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const validPair = (keyMode, extrasModel) => MODES.includes(keyMode) && MODELS.includes(extrasModel) && (extrasModel !== 'qty' || keyMode === 'id');
const MISSING = (why) => ({ missing: true, why });

// { record: the version record (or null: a flat layout), profile: the profile document (or null) }
//   ⇒ { key_mode, extras_model, source: 'version' | 'profile' } | { missing: true, why }
// A version that states anything it should not (a bad value, the model alone, an invalid pair) is MISSING — it never falls
// through to the profile, which would mask a corrupt version. A key_mode-only version (S0) takes the pair from the profile
// only when the two modes agree.
function resolvePricingMeta(sources) {
  const { record, profile } = isObj(sources) ? sources : {};
  const r =isObj(record) ? record : {}; const p = isObj(profile) ? profile : {};
  const rMode = r.key_mode == null ? undefined : r.key_mode; const rModel = r.extras_model == null ? undefined : r.extras_model;
  if (rMode !== undefined && rModel !== undefined) return validPair(rMode, rModel) ? { key_mode: rMode, extras_model: rModel, source: 'version' } : MISSING('version_invalid');
  if (rModel !== undefined || (rMode !== undefined && !MODES.includes(rMode))) return MISSING('version_invalid');
  const pMode = p.pricing_key_mode == null ? undefined : p.pricing_key_mode; const pModel = p.pricing_extras_model == null ? undefined : p.pricing_extras_model;
  if (pMode === undefined || pModel === undefined) return MISSING('no_pair');
  if (!validPair(pMode, pModel)) return MISSING('profile_invalid');
  if (rMode !== undefined && rMode !== pMode) return MISSING('mode_disagrees');
  return { key_mode: pMode, extras_model: pModel, source: 'profile' };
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

module.exports = { MODES, MODELS, validPair, resolvePricingMeta, sourceShape, serverOwnedExtrasModel, withServerExtrasModel };
