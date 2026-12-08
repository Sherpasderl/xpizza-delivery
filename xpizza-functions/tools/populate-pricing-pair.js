#!/usr/bin/env node
'use strict';
// B5 (PLAN-5f-B5-pricing-keying r5 §4; r7 addendum) — state a restaurant's PRICING PAIR and WEEKEND-POLICY statement as data.
// OWNER-RUN, DRY RUN unless --apply. The same command for every restaurant; the values are arguments, never code.
//
//   node tools/populate-pricing-pair.js --project xpizza-delivery --rid <rid> --extras-model <qty|count_once>            (dry run)
//   node tools/populate-pricing-pair.js --project xpizza-delivery --rid <rid> --extras-model <qty|count_once> --apply
//   node tools/populate-pricing-pair.js --project xpizza-delivery --rid <rid> --revert [--apply]
//
// What it writes, in ONE transaction (both documents or neither):
//   restaurants/{rid}                 pricing_extras_model            (the profile already holds pricing_key_mode)
//   restaurants/{rid}/meta/source     extras_model                    (the source already holds key_mode)
//                                     structure.weekend_policy = { authored: true }
// The statement says «this menu's weekend policy is stated; its list is weekend_only_cats, and an absent list means none».
// weekend_only_cats is NEVER read for writing and never touched. Nothing is published: the restaurant's next publication
// carries the pair and the policy onto its version (catalog/catalog-publish.js).
//
// Refused (nothing written) when: the profile or the source is missing; the profile has no valid pricing_key_mode; the source's
// key_mode is not the profile's; the pair is not a valid pair (`qty` requires `id`); a different model is already stored
// (--revert first); the resulting source would not validate. Re-running with the same values is a no-op.
// --revert removes exactly the three fields above, whatever their values. Prints field NAMES and outcomes only — never a menu.
const PM = require('../catalog/pricing-meta');
const WP = require('../catalog/weekend-policy');
const { sourceRefOf, validateSource } = require('../catalog/source-store');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const refuse = (code, detail) => ({ ok: false, refused: code, detail });
const clone = (o) => JSON.parse(JSON.stringify(o));

// PURE: what a populate would write, judged on the two documents as read. ⇒ { ok, changes: [names], after: { profile, source } } | refusal
function planPopulate(rid, { profile, source }, extrasModel) {
  if (!isObj(profile)) return refuse('profile_missing', 'the restaurant has no profile document');
  if (!isObj(source)) return refuse('source_missing', 'the restaurant has no menu source');
  const mode = profile.pricing_key_mode;
  if (!PM.MODES.includes(mode)) return refuse('profile_key_mode_missing', 'the profile has no valid pricing_key_mode — it is set at onboarding, not here');
  if (source.key_mode !== mode) return refuse('key_mode_disagrees', 'the source key_mode is not the profile pricing_key_mode');
  if (!PM.MODELS.includes(extrasModel)) return refuse('extras_model_invalid', `--extras-model is one of ${PM.MODELS.join(' | ')}`);
  if (!PM.validPair(mode, extrasModel)) return refuse('pricing_pair_invalid', `${extrasModel} is not valid with key mode ${mode}`);
  for (const [where, have] of [['profile', profile.pricing_extras_model], ['source', source.extras_model]]) {
    if (have != null && have !== extrasModel) return refuse('extras_model_already_set', `the ${where} already states a different model — run --revert first`);
  }
  const st = isObj(source.structure) ? source.structure : {};
  if (Object.prototype.hasOwnProperty.call(st, 'weekend_policy') && !WP.isStatement(st.weekend_policy)) return refuse('weekend_policy_malformed', 'the source holds a malformed weekend_policy — run --revert first');
  const changes = [];
  if (profile.pricing_extras_model !== extrasModel) changes.push('profile.pricing_extras_model');
  if (source.extras_model !== extrasModel) changes.push('source.extras_model');
  if (!WP.isStatement(st.weekend_policy)) changes.push('source.structure.weekend_policy');
  const after = { profile: { ...clone(profile), pricing_extras_model: extrasModel }, source: { ...clone(source), extras_model: extrasModel, structure: { ...clone(st), weekend_policy: { authored: true } } } };
  try { validateSource(after.source, rid); } catch (e) { return refuse('source_would_not_validate', String((e && e.message) || e).slice(0, 160)); }
  return { ok: true, changes, after };
}
function planRevert(rid, { profile, source }) {
  if (!isObj(profile)) return refuse('profile_missing', 'the restaurant has no profile document');
  if (!isObj(source)) return refuse('source_missing', 'the restaurant has no menu source');
  const st = isObj(source.structure) ? source.structure : {};
  const changes = [];
  if (Object.prototype.hasOwnProperty.call(profile, 'pricing_extras_model')) changes.push('profile.pricing_extras_model');
  if (Object.prototype.hasOwnProperty.call(source, 'extras_model')) changes.push('source.extras_model');
  if (Object.prototype.hasOwnProperty.call(st, 'weekend_policy')) changes.push('source.structure.weekend_policy');
  const after = { profile: clone(profile), source: { ...clone(source), structure: clone(st) } };
  delete after.profile.pricing_extras_model; delete after.source.extras_model; delete after.source.structure.weekend_policy;
  try { validateSource(after.source, rid); } catch (e) { return refuse('source_would_not_validate', String((e && e.message) || e).slice(0, 160)); }
  return { ok: true, changes, after };
}

// I/O: read both documents and (with apply) write the plan, in ONE transaction — a concurrent menu save re-runs it on the new source.
async function run({ fs, rid, extrasModel = null, revert = false, apply = false }) {
  if (typeof rid !== 'string' || !rid) return refuse('rid_required', '--rid is required');
  if (revert && extrasModel != null) return refuse('bad_arguments', '--revert takes no --extras-model');
  const profileRef = fs.collection('restaurants').doc(rid); const sourceRef = sourceRefOf(fs, rid);
  const planOf = (profile, source) => (revert ? planRevert(rid, { profile, source }) : planPopulate(rid, { profile, source }, extrasModel));
  const read = async (get) => { const [p, s] = [await get(profileRef), await get(sourceRef)]; const docs = { profile: p.exists ? p.data() : null, source: s.exists ? s.data() : null }; return { ...planOf(docs.profile, docs.source), docs }; };
  const refusal = (plan) => ({ ok: false, refused: plan.refused, detail: plan.detail });
  if (!apply) { const plan = await read((ref) => ref.get()); return plan.ok ? { ok: true, dryRun: true, revert, changes: plan.changes } : refusal(plan); }
  return fs.runTransaction(async (tx) => {
    const plan = await read((ref) => tx.get(ref));
    if (!plan.ok) return refusal(plan);
    if (plan.changes.length === 0) return { ok: true, applied: true, revert, changes: [] };
    if (revert) {
      // a removal REPLACES each document with itself minus the field, inside this transaction (both were read in it, so nothing
      // concurrent is lost). The stored values are copied as they are — never through JSON — so every other field keeps its type.
      if (plan.changes.includes('profile.pricing_extras_model')) { const next = { ...plan.docs.profile }; delete next.pricing_extras_model; tx.set(profileRef, next); }
      if (plan.changes.some((c) => c.startsWith('source.'))) {
        const next = { ...plan.docs.source }; delete next.extras_model;
        if (isObj(next.structure)) { next.structure = { ...next.structure }; delete next.structure.weekend_policy; }
        tx.set(sourceRef, next);
      }
    } else {
      if (plan.changes.includes('profile.pricing_extras_model')) tx.update(profileRef, { pricing_extras_model: extrasModel });
      const src = {};
      if (plan.changes.includes('source.extras_model')) src.extras_model = extrasModel;
      if (plan.changes.includes('source.structure.weekend_policy')) src['structure.weekend_policy'] = { authored: true };
      if (Object.keys(src).length) tx.update(sourceRef, src);
    }
    return { ok: true, applied: true, revert, changes: plan.changes };
  });
}

module.exports = { planPopulate, planRevert, run };

if (require.main === module) {
  const argv = process.argv.slice(2);
  const val = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const { requireProject } = require('./require-project');
  const PROJECT_ID = requireProject({ requireFlag: true });
  const admin = require('firebase-admin');
  admin.initializeApp({ projectId: PROJECT_ID });
  run({ fs: admin.firestore(), rid: val('--rid'), extrasModel: val('--extras-model'), revert: argv.includes('--revert'), apply: argv.includes('--apply') })
    .then((r) => {
      if (!r.ok) { console.error(`populate-pricing-pair: REFUSED — ${r.refused}: ${r.detail}`); process.exit(2); }
      const verb = r.revert ? 'remove' : 'write';
      console.log(`populate-pricing-pair: ${r.dryRun ? `DRY RUN — would ${verb}` : `${verb === 'write' ? 'wrote' : 'removed'}`} ${r.changes.length} field(s)${r.changes.length ? `: ${r.changes.join(', ')}` : ' (already in place)'}`);
      if (r.dryRun) console.log('populate-pricing-pair: nothing was written. Re-run with --apply.');
      process.exit(0);
    })
    .catch((e) => { console.error(`populate-pricing-pair: FAILED — ${String((e && e.message) || e).slice(0, 200)}`); process.exit(1); });
}
