'use strict';
// B5 (PLAN-5f-B5-pricing-keying r5 §1, r6 §2, r7 §2) — the weekend policy, and the ONLY place its two forms are converted:
//   SOURCE     structure.weekend_policy = { authored: true }      a statement: «this menu's weekend policy is stated; its list
//                                                                 is weekend_only_cats, and an ABSENT list means none»
//   PUBLISHED  weekend_policy = { authored: true, keys: [...] }   on the version, its snapshot and its mirror
// The wrapper exists because the realtime database drops an empty list: «authored, none» must stay distinguishable from
// «absent». «Authored» comes only from the source statement — never from a published version. A reader that finds no
// well-formed wrapper knows NOTHING (null), which is never the same as «no restriction».
// This module is handed no restaurant and names none.
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isStatement = (v) => isObj(v) && Object.keys(v).length === 1 && v.authored === true;
const okKeys = (ks) => Array.isArray(ks) && ks.every((k) => typeof k === 'string' && k.length > 0);
const STATEMENT = () => ({ authored: true });

// structure: the SOURCE structure being published; deriveKeys(): the weekend-only keys of that same menu (a Set or an array)
// — called only when the structure has a weekend_only_cats list.  ⇒ the published wrapper | undefined (no statement)
function toPublished(structure, deriveKeys) {
  const st = isObj(structure) ? structure : {};
  if (!Object.prototype.hasOwnProperty.call(st, 'weekend_policy')) return undefined;
  if (!isStatement(st.weekend_policy)) throw new Error('weekend_policy_invalid: the source statement is exactly { authored: true }');
  if (st.weekend_only_cats === undefined) return { authored: true, keys: [] };   // an absent list means none
  if (!Array.isArray(st.weekend_only_cats)) throw new Error('weekend_only_cats_invalid: not a list');
  const derived = deriveKeys();
  const keys = derived instanceof Set ? [...derived] : derived;
  if (!okKeys(keys)) throw new Error('weekend_policy_keys_invalid: the derived keys are not a list of non-empty strings');
  return { authored: true, keys: [...new Set(keys)].sort() };
}

const wellFormed = (p) => isObj(p) && p.authored === true && (p.keys === undefined || okKeys(p.keys)) && Object.keys(p).every((k) => k === 'authored' || k === 'keys');

// the published wrapper ⇒ the source statement (reset-to-published). Never the keys. absent ⇒ absent.
function toSource(published) {
  if (published == null) return undefined;
  if (!wellFormed(published)) throw new Error('weekend_policy_invalid: not a published weekend policy');
  return STATEMENT();
}

// what a READER may conclude from a version / snapshot / mirror: { known: true, keys: Set } | null (unknown — fail closed)
function readPublished(published) {
  return wellFormed(published) ? { known: true, keys: new Set(published.keys || []) } : null;
}

// the statement on the DRAFT write paths — server-owned, as key_mode is (catalog/key-mode.js): a draft that does not carry
// the field keeps the stored statement; one that carries anything but an echo of it (a change, an addition, a null) is refused.
function serverOwnedStatement(draftStructure, storedStructure) {
  const d = isObj(draftStructure) ? draftStructure : {}; const s = isObj(storedStructure) ? storedStructure : {};
  const want = isStatement(s.weekend_policy) ? STATEMENT() : undefined;
  if (Object.prototype.hasOwnProperty.call(d, 'weekend_policy') && !(want !== undefined && isStatement(d.weekend_policy))) return { ok: false, error: 'weekend_policy_server_owned' };
  return { ok: true, weekend_policy: want };
}
function withServerStatement(structure, statement) {
  const { weekend_policy: _ignored, ...rest } = structure;   // eslint-disable-line no-unused-vars
  return statement === undefined ? rest : { ...rest, weekend_policy: STATEMENT() };
}

module.exports = { toPublished, toSource, readPublished, serverOwnedStatement, withServerStatement, isStatement };
