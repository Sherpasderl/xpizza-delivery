'use strict';
// ORCHESTRATION O1a (PLAN-multi-location-orchestration r3.1 §2.3) — branch rid allocation + branch-name reservation keys. Pure.
//   ridCandidates(brandId, locationName, count) → the DETERMINISTIC candidate sequence `base_slug`, `base_slug_2`, … `_999`;
//   the writer (branch-store) persists the candidate it is about to reserve and walks this sequence only forward (§2.2).
//   Every candidate is valid under BOTH id grammars: F1 `isBrandId` (/^[a-z0-9_]{1,40}$/, not all digits, not reserved) and the
//   registry / portal RID_RE (/^[a-z0-9][a-z0-9_-]{1,39}$/).
//   nameKey(locationName) → the comparison key that makes a branch name unique within its brand (branch-store branchNameTaken):
//   case-, accent- and spacing-insensitive; a symbol-only name is keyed by a hash (never collides with another symbol name).
const crypto = require('crypto');

const BASE_MAX = 20;
const SLUG_MAX = 15;
const SUFFIX_MAX = 999;

const fold = (s) => String(s == null ? '' : s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
const runs = (s) => s.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

function ridBase(brandId) {
  const b = String(brandId || '').replace(/^_+/, '').slice(0, BASE_MAX).replace(/_+$/, '');
  return b || 'b';
}

function ridSlug(locationName) {
  const s = runs(fold(locationName)).slice(0, SLUG_MAX).replace(/_+$/, '');
  return s || 'sucursal';
}

function ridCandidates(brandId, locationName, count = SUFFIX_MAX) {
  const stem = `${ridBase(brandId)}_${ridSlug(locationName)}`;
  const out = [stem];
  for (let i = 2; out.length < Math.min(count, SUFFIX_MAX); i += 1) out.push(`${stem}_${i}`);
  return out;
}

// G6 S4 / B13 (PLAN-5f-G6-B13-admin-cores r0 D-2): a NEW brand's id is allocated from its name — the same scheme as a branch rid:
// the slug, then `slug_2` … `slug_999`. Every candidate satisfies both id grammars (never starts with `_`, never all digits, ≥ 2 chars).
const BRAND_SLUG_MAX = 30;
function brandIdCandidates(brandName, count = SUFFIX_MAX) {
  let stem = runs(fold(brandName)).slice(0, BRAND_SLUG_MAX).replace(/_+$/, '');
  if (stem.length < 2 || /^\d+$/.test(stem)) stem = stem ? `marca_${stem}` : 'marca';
  const out = [stem];
  for (let i = 2; out.length < Math.min(count, SUFFIX_MAX); i += 1) out.push(`${stem}_${i}`);
  return out;
}

function nameKey(locationName) {
  const norm = fold(locationName).trim().replace(/\s+/g, ' ');
  const k = runs(norm).slice(0, 48);
  if (k) return k;
  return `n_${crypto.createHash('sha256').update(String(locationName == null ? '' : locationName).normalize('NFC').trim().toLowerCase()).digest('hex').slice(0, 24)}`;
}

// A rid whose draft was deleted keeps a small RESIDUE at restaurants/{rid}: `draft_seq` (the count of drafts deleted there — the
// fence a stalled creator is refused by, branch-store create_draft / delete_draft) and, for a day, audit proofs. It is NOT a
// restaurant. A reader that lists `restaurants` and acts on every key skips it with this ONE predicate.
// RTDB hands a map whose keys are all small integers back as an ARRAY (Codex #708: op ids may be numbers — a brand's op-id mappings
// «0», «1», … arrive as [m0, m1]). Every reader of a map keyed by op id takes it through this ONE function: array → { index: value }
// without its holes, a map as it is, anything else → {}.
const keyedMap = (v) => (Array.isArray(v) ? Object.fromEntries(v.map((x, i) => [String(i), x]).filter(([, x]) => x !== null && x !== undefined))
  : (v !== null && typeof v === 'object' ? v : {}));
const RESIDUE_KEYS = ['draft_seq', 'audit_keys'];
const isRidResidue = (node) => node !== null && typeof node === 'object' && !Array.isArray(node) && Number.isSafeInteger(node.draft_seq) && Object.keys(node).every((k) => RESIDUE_KEYS.includes(k));

module.exports = { brandIdCandidates, ridCandidates, ridBase, ridSlug, nameKey, isRidResidue, keyedMap, BASE_MAX, SLUG_MAX, SUFFIX_MAX };
