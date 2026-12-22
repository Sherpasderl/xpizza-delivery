'use strict';
// PLAN-portal-team-invites r1 §2 G3 — «Enviar al dueño para publicar». A manager with the per-manager «Puede editar el menú y
// los precios» permission edits and saves a draft; the OWNER publishes (G7a A1, owner 2026-12-12: ONE rule for every
// restaurant). This module records the manager's REQUEST that the owner review that exact draft. It is a note, never an
// authorization: the owner then uses the unchanged publish path (diff, large-change ack, and the owner fiscal ack where the
// brand issues platform facturas).
//
// WHO: whoever holds catalog.request_publish and not catalog.publish (canRequestPublish, below) — the capability table's answer.
// STORAGE + SERIALIZATION (P1-2): ONE Firestore doc restaurants/{rid}/meta/publish_request beside meta/source and
// meta/active_version (firestore.rules deny every unenumerated meta/* doc). The edit token is verified exactly as
// publishEditedCore verifies it, then ONE transaction re-reads the draft + the pointer and writes the slot only if both
// are still what the token was verified against. FRESHNESS is derived at read time (requestState), so the publish / reset
// paths stay byte-identical: a slot that names an older draft or pointer can never read as fresh. ABA: the slot also binds the
// pointer's MONOTONIC generation (every flip — publish or rollback — bumps it), so a flip-back to the same version id after
// a publish never makes an old request fresh again.
const { validateSource, sourceRefOf, encodeUpdateTime, canonicalize } = require('./source-store');
const { buildSourceCandidate } = require('./candidate-validate');
const { verifyEditToken, sha256 } = require('./catalog-edit');
const { activePointerRef, readPointerSnap, getActivePointer } = require('./catalog-firestore');
const { resolveAccess, refuseContext, can } = require('../access/membership');
const { catalogOf } = require('./catalog-binding');

const MAX_AGE_MS = 14 * 24 * 3600 * 1000;   // an older request is ignored (never shown)
const requestRefOf = (fs, rid) => fs.collection('restaurants').doc(rid).collection('meta').doc('publish_request');
const reply = (status, body) => ({ status, body });
const STALE = 'publish_request_stale';

// THE ONE PREDICATE (PLAN-portal-team-invites T-d; G7a A1, owner 2026-12-12 P2-13 = A): may this resolved caller SEND the draft
// to the owner instead of publishing? Whoever holds catalog.request_publish (the ONE catalog rule, access/membership.js
// CATALOG_RULE: a manager with the per-manager menu permission) and cannot publish himself — at EVERY restaurant; there is no
// platform-factura condition any more. requestPublishCore refuses everyone else; getEditableCatalog's publish_via_request
// offers the «Enviar al dueño» CTA from this same function, so the button exists exactly when the endpoint accepts.
function canRequestPublish(a, _rid) {
  return !!(a && a.ok === true) && can(a, 'catalog.request_publish') && !can(a, 'catalog.publish');
}

// → { status, body }. deps: { fs, db, now, readActiveBuilt(rid), readDraft(rid), photos? {readActive} }; ctx = the VERIFIED caller { uid, token }.
async function requestPublishCore(deps, ctx, body) {
  const { fs, db, now = () => Date.now(), readActiveBuilt, readDraft, photos = null } = deps;
  const refused = refuseContext(ctx); if (refused) return reply(403, { error: 'forbidden' });
  const loc = body && body.restaurantId;
  const token = body && body.token;
  if (typeof loc !== 'string' || !loc) return reply(400, { error: 'bad_request' });
  if (typeof token !== 'string' || !token) return reply(400, { error: 'bad_request', detail: 'token is required' });
  let a;
  try { a = await resolveAccess({ db }, ctx, loc); } catch (_) { return reply(503, { error: 'unavailable' }); }
  if (!a || !a.ok) return a && a.code === 'unavailable' ? reply(503, { error: 'unavailable' }) : reply(403, { error: 'forbidden' });
  if (can(a, 'catalog.publish')) return reply(409, { error: 'not_applicable', detail: 'the owner publishes directly' });
  if (!canRequestPublish(a, loc)) return reply(403, { error: 'forbidden' });
  // G7a A1 (plan r1 §6): authorized at the LOCATION `loc`; the draft, the live version, the token's identity and the request
  // slot are at the CATALOG id from that same result — so a request sent through one branch is the request the owner reads
  // through any other (a founder: the same string).
  let rid; try { rid = catalogOf(a, loc).id; } catch (_) { return reply(503, { error: 'unavailable' }); }

  // the SAME freshness check publishEditedCore runs (token bound to base active version + draft revision + hash + diff)
  let live, baseActiveVersionId, draft, sourceUpdateTime, liveExtraRecords, livePricing;
  try {
    const [activeRes, draftRes] = await Promise.all([readActiveBuilt(rid), readDraft(rid)]);
    ({ built: live, versionId: baseActiveVersionId, extraRecords: liveExtraRecords, livePricing } = activeRes);
    ({ source: draft, updateTime: sourceUpdateTime } = draftRes);
  } catch (_) { return reply(503, { error: 'store_unavailable', retryable: true }); }
  if (!draft || typeof draft !== 'object') return reply(409, { error: 'source_missing' });
  try { validateSource(draft, rid); } catch (e) { return reply(400, { error: 'invalid_source' }); }
  /* DISH PHOTOS A2 step 10 — when wired, the SAME photo maps publishEdited / editCatalog put in the diff (so the token re-matches and a
     photo-only draft is a real change, never nothing_to_publish). Without it: today's diff. */
  let draftPhotos = null, activePhotos = null;
  if (photos) {
    draftPhotos = draft.photos && typeof draft.photos === 'object' && !Array.isArray(draft.photos) && Object.keys(draft.photos).length ? draft.photos : null;
    try { activePhotos = await photos.readActive(rid, baseActiveVersionId); } catch (_) { return reply(503, { error: 'store_unavailable', retryable: true }); }
  }
  let diff, sameStructure;
  try {
    const { inputs, built } = buildSourceCandidate(rid, draft);
    const draftBuilt = { ...built, extras: inputs.extras };   // as the save builds it (edit-catalog-handler.js)
    // S2-core §1.6: THE one canonical review diff — the same function the save and the owner publish bind their token to
    diff = require('./review-diff').reviewDiff({ rid, live, livePricing, liveExtraRecords, draftBuilt, draftExtraRecords: built.extras, photos: photos ? { active: activePhotos, draft: draftPhotos } : null, extrasCatalog: require('./platform-structure').structureCapabilities().extrasCatalog, removal: require('./catalog-edit').removalDiffOptions(live, draft) });
    sameStructure = JSON.stringify(canonicalize(built.structure || null)) === JSON.stringify(canonicalize((live && live.structure) || null));
  } catch (_) { return reply(500, { error: 'draft_build_failed' }); }
  const sourceHash = sha256(draft);
  const v = verifyEditToken(token, { rid, baseActiveVersionId, sourceUpdateTime, sourceHash, diff });
  if (!v.ok) return reply(409, { error: 'edit_superseded', reason: v.reason });
  // S2-core (Codex build r1 P2-6): the SAME current-state judgment the owner publish runs — the typed switch refusal, accounting and the
  // claims (compareToActive), every new extra, the caps and budgets — before anything is written; a request is never a draft the owner's
  // publish would refuse
  try {
    const { inputs: gi, built: gb } = buildSourceCandidate(rid, draft);
    const g = await require('./structure-gate').judge({ rid, draft, draftRecords: { items: gb.items, extras: gb.extras, structure: gb.structure }, live, liveExtraRecords,
      addProduct: deps.addProduct, compare: true, photos: photos ? { active: activePhotos, draft: draftPhotos } : null });
    void gi;
    if (g.unavailable) return reply(503, { error: 'store_unavailable', retryable: true });
  } catch (e) {
    if (e instanceof require('./add-product').AddProductError) return reply(e.status || 400, { error: e.code, detail: e.detail, ...(e.field ? { field: e.field } : {}), ...(e.key ? { key: e.key } : {}), ...(e.group != null ? { group: e.group } : {}) });
    return reply(500, { error: 'structural_check_failed' });
  }
  // NOTHING TO PUBLISH (codex plan r2 P1-1): a request exists only while draft ≠ active. Getting back to equality then
  // needs a source change (a new updateTime) or an activation (a new generation), and either retires the request, so a
  // no-op reset (Firestore keeps the updateTime of an unchanged document) can never resurrect one.
  if (!diff.added.length && !diff.removed.length && !diff.renamed.length && !diff.changed.length && sameStructure && !diff.pricing) {   // B5 18c: the review's pricing line is a change (the same reviewDiff entry the token binds)
    return reply(409, { error: 'nothing_to_publish' });
  }

  // the sender's display name from the SERVER profile written at invite acceptance (codex build r1 P2) — never the token
  let name = null;
  try { const p = (await db.ref(`brand_members/${a.brandId}/profiles/${ctx.uid}`).once('value')).val(); name = p && typeof p.name === 'string' ? p.name : null; }
  catch (_) { return reply(503, { error: 'unavailable' }); }
  const slot = {
    by: ctx.uid, name, at: now(),
    base_active_version: baseActiveVersionId, base_generation: null, source_update_time: sourceUpdateTime, source_hash: sourceHash,
    counts: { changed: diff.changed.length, added: diff.added.length, removed: diff.removed.length, large: diff.largeChangeSet.length },
  };
  try {
    await fs.runTransaction(async (tx) => {
      const [s, p] = await Promise.all([tx.get(sourceRefOf(fs, rid)), tx.get(activePointerRef(fs, rid))]);
      const ut = s && s.exists && s.updateTime ? encodeUpdateTime(s.updateTime) : null;
      const { version, generation } = readPointerSnap(p, rid);
      if (ut !== sourceUpdateTime || version !== baseActiveVersionId) throw new Error(STALE);   // moved since the verify
      tx.set(requestRefOf(fs, rid), { ...slot, base_generation: generation });
    });
  } catch (e) {
    if (e && e.message === STALE) return reply(409, { error: 'edit_superseded', reason: 'raced' });
    return reply(503, { error: 'store_unavailable', retryable: true });
  }
  return reply(200, { ok: true, counts: slot.counts });
}

// The slot's state against the CURRENT draft + pointer (pure): fresh | draft_changed | published | null (none / too old / bad).
function requestState(slot, { sourceUpdateTime, sourceHash, activeVersionId, generation, now }) {
  if (!slot || typeof slot !== 'object' || typeof slot.at !== 'number' || !(now - slot.at <= MAX_AGE_MS)) return null;
  // any flip since (publish OR rollback, the generation is monotonic) → done, whatever the draft did afterwards
  if (slot.base_active_version !== activeVersionId || slot.base_generation !== generation) return 'published';
  if (slot.source_update_time !== sourceUpdateTime || slot.source_hash !== sourceHash) return 'draft_changed';
  return 'fresh';
}

// The stored slot + its state against the CURRENT draft and pointer: the ONE read both sides of the request share.
async function readSlotState(fs, rid, current) {
  const snap = await requestRefOf(fs, rid).get();
  const slot = snap && snap.exists ? snap.data() : null;
  if (!slot) return { slot: null, state: null };
  const { version, generation } = await getActivePointer(fs, rid);   // the CURRENT pointer + its monotonic generation
  return { slot, state: requestState(slot, { ...current, activeVersionId: version, generation }) };
}
// What the SENDER's editor receives (getEditableCatalog, `publish_request_sent`): is a request for exactly THIS draft with the
// owner right now? true only while the state is fresh — false once the draft changed, the owner published, or it aged out.
async function isRequestSent(fs, rid, current) {
  return (await readSlotState(fs, rid, current)).state === 'fresh';
}

// What the OWNER's editor receives (getEditableCatalog): only fresh / draft_changed; never for anyone else.
async function readRequestForOwner(fs, rid, current) {
  const { slot, state } = await readSlotState(fs, rid, current);
  if (!slot) return null;
  if (state !== 'fresh' && state !== 'draft_changed') return null;
  const c = slot.counts || {};
  return { state, by_name: typeof slot.name === 'string' ? slot.name : null, at: slot.at,
    counts: { changed: c.changed | 0, added: c.added | 0, removed: c.removed | 0, large: c.large | 0 } };
}

// The two reads the token is bound to, from a Firestore handle — the same shapes portal/functions.js gives publishEditedCore
// (readActiveBuiltForEdit / readDraftForEdit), so the verify above is the publish's verify.
async function readActiveBuiltFrom(fs, rid) {
  const { previewVersion } = require('./catalog-publish');
  const { readVersionDocs, getActiveVersionId } = require('./catalog-firestore');
  const { buildTablesFromDocs } = require('./catalog-transform');
  const versionId = await getActiveVersionId(fs, rid);
  if (versionId == null) throw new Error(`no_active_version: ${rid}`);
  const [preview, docs] = await Promise.all([previewVersion(fs, rid, versionId), readVersionDocs(fs, rid, versionId)]);
  const { extras } = buildTablesFromDocs(docs.itemDocs, docs.extraDocs);
  return { built: { items: preview.items, structure: preview.structure, extras }, versionId, extraRecords: preview.extras,
    livePricing: { key_mode: (preview.record || {}).key_mode, extras_model: (preview.record || {}).extras_model } };   // B5 18c: as portal/functions.js readActiveBuiltForEdit
}
async function readDraftFrom(fs, rid) {
  const snap = await sourceRefOf(fs, rid).get();
  if (!snap.exists) return { source: null, updateTime: null };
  return { source: snap.data(), updateTime: snap.updateTime ? encodeUpdateTime(snap.updateTime) : null };
}

module.exports = { requestPublishCore, canRequestPublish, requestState, readRequestForOwner, isRequestSent, requestRefOf, readActiveBuiltFrom, readDraftFrom, MAX_AGE_MS };
