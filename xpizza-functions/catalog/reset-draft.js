'use strict';
// ---------------------------------------------------------------------------
// 1D add-product PHASE A §0.1 — resetDraftToLive: "Volver al menú publicado".
//
// The recovery for a saved draft that cannot publish (a structural drift, an unbuildable draft, an addition the
// owner no longer wants after a rollback). It reconstructs the EDITABLE SOURCE from the ACTIVE catalog — the
// very projection publish validates before every flip (candidateSource over the read-back version: items with
// their identity stamps, extras in extra_order, the structure incl. item_order and categories) — and REPLACES the
// saved draft with it, conditional on the revision the owner saw. The standing D4-P1 deletion claim is cleared
// (stored as the null sentinel): going back to what is published withdraws it.
//
// Owner-only. Writes ONE document (meta/source), under CAS. Never moves the pointer, never touches the registry.
// Distinct from the portal's "Descartar", which only throws away unsaved browser edits.
// ---------------------------------------------------------------------------
const { validateSource, sourceRefOf, canonicalize, encodeUpdateTime } = require('./source-store');
const { candidateSource } = require('./candidate-validate');
const { isPreconditionFailure } = require('./edit-catalog-handler');
const PS = require('../photos/photo-state');   // DISH PHOTOS A2: the three-state vocabulary (pure)
const { resolvePlatformPending } = require('./platform-pending');   // F-1 (2026-11-07): Sherpa-written draft fields are never reset away

const { can } = require('../access/membership');   // PLAN-portal-membership r3 §3.2 — the ONE capability table
const { catalogOf } = require('./catalog-binding');   // G7a A1: the id this request stores at
const reply = (status, body) => ({ status, body });

async function resetDraftToLiveCore({ db, authorize, readActiveVersionId, previewVersion, toPrecondition = (v) => v, readActivePhotos = null, attach = null, alertMalformed = null }, body, req) {
  const loc = body && body.restaurantId;
  const auth = await authorize(loc, req);
  if (!auth || !auth.ok) return reply((auth && auth.status) || 403, { error: (auth && auth.error) || 'not_authorized' });
  if (!can(auth, 'catalog.reset_draft')) return reply(403, { error: 'not_owner', detail: 'only the restaurant owner can reset the draft' });
  let rid; try { rid = catalogOf(auth, loc).id; } catch (_) { return reply(503, { error: 'authorization_unavailable', retryable: true }); }   // G7a A1 (plan r1 §6): authorized at the LOCATION `loc`; every catalog read and write below is at the CATALOG id from that same result (a founder: the same string)
  const expected = body && body.expectedRevision;
  if (typeof expected !== 'string' || !expected) return reply(400, { error: 'bad_request', detail: 'expectedRevision is required (the reset is conditional on it)' });

  let versionId, preview;
  try {
    versionId = await readActiveVersionId(db, rid);
    if (versionId == null) return reply(409, { error: 'no_active_version', detail: 'nothing is published yet — there is no menu to go back to' });
    preview = await previewVersion(db, rid, versionId);
  } catch (e) {
    return reply(503, { error: 'live_version_unavailable', retryable: true });
  }
  // DISH PHOTOS A2 step 11 (§2.1): the draft photo map comes back from the ACTIVE version's meta/photos (pid / removed; legacy = absent).
  // Without the dependency, or with no photo doc on the active version, nothing is added (a stale draft map is cleared below).
  let photoMap = null;
  if (readActivePhotos) {
    try { photoMap = PS.resetMapFromActive(await readActivePhotos(rid, versionId)); } catch (e) { return reply(503, { error: 'live_version_unavailable', retryable: true }); }
  }

  let projected = canonicalize({ ...candidateSource(rid, { items: preview.items, extras: preview.extras, structure: preview.structure, key_mode: preview.record && preview.record.key_mode, extras_model: preview.record && preview.record.extras_model, frozen_keys: preview.record && preview.record.frozen_keys, frozen_extra_keys: preview.record && preview.record.frozen_extra_keys }), deleted_ids: null, ...(photoMap ? { photos: photoMap } : {}) });
  try {
    validateSource(projected, rid);
  } catch (e) {
    // The active version passed this exact validation before it was flipped live; failing now is a contradiction.
    return reply(500, { error: 'projection_invalid', detail: String((e && e.message) || e).slice(0, 200) });
  }

  /* F-1 (BRIEF-portal-stale-draft-clobber, ruled 2026-11-07) — a draft carrying fields a SHERPA tool wrote (the platform-pending
     stamp) that live does not carry yet is NOT the merchant's to throw away: going back to live would silently discard them (the
     11-02 loss). Refused until live carries them; a draft that merely differs from live (a rollback) still resets — the stamp,
     not the difference, decides. Live already carrying every stamped field clears the stamp here. Fails CLOSED. */
  let pend;
  try { pend = await resolvePlatformPending(db, rid, projected); } catch (e) { return reply(503, { error: 'store_unavailable', retryable: true }); }
  if (pend.pending) {
    // a malformed stamp: still refused (fail closed), and never silent — the one deduped owner alert (best effort)
    if (pend.malformed && alertMalformed) { try { await alertMalformed(rid); } catch (e) { console.error('platform_pending_alert_failed', JSON.stringify({ rid })); } }
    return reply(409, { error: 'platform_changes_pending', detail: 'Sherpa is updating this menu; the draft cannot be reset until that update is published', fields: pend.fields });
  }

  /* codex r1 P1-3 — the restored pids go through the SAME fenced attach editCatalog uses (registry draft|published + last_ref_at bump,
     one transaction) BEFORE the CAS below: a concurrent publish + prune + sweep can no longer delete a photo this reset is about to
     reference. A pid already deleting/deleted refuses (the owner re-uploads); an attach I/O failure fails closed. */
  if (attach && photoMap) {
    const pids = PS.referencedPids(photoMap);
    if (pids.length) {
      let a;
      try { a = await attach(rid, pids); } catch (e) { return reply(503, { error: 'store_unavailable', retryable: true }); }
      if (!a || a.ok !== true) return reply(409, { error: 'photo_unavailable', detail: 'a published photo is no longer available — publish again or upload it again' });
    }
  }

  const ref = sourceRefOf(db, rid);
  let snap;
  try { snap = await ref.get(); } catch (e) { return reply(503, { error: 'store_unavailable', retryable: true }); }
  if (!snap || !snap.exists) return reply(409, { error: 'source_missing' });
  if (((snap.data && snap.data()) || {}).state === 'closed') return reply(409, { error: 'catalog_closed' });   // B13 S5b: a deleted brand's catalog — never written again
  /* B5 (PLAN r6 §2; r7 addendum A2) — the pricing pair's model and the weekend-policy statement are server-owned source fields a
     merchant cannot re-add. A live version that carries them gives them back above (the model from its record, the statement from
     its structure). A live version that PREDATES them must not wipe what is stored — the restaurant's next publication is the one
     that carries them — so the stored model and statement stay, and the result is validated as the document it will be. */
  {
    const stored = (snap.data && snap.data()) || {}; const WP = require('./weekend-policy');
    const keepModel = projected.extras_model == null && stored.extras_model != null;
    const keepStatement = !Object.prototype.hasOwnProperty.call(projected.structure || {}, 'weekend_policy') && WP.isStatement(stored.structure && stored.structure.weekend_policy);
    if (keepModel || keepStatement) {
      const next = canonicalize({ ...projected,
        ...(keepModel ? { extras_model: stored.extras_model, ...(projected.key_mode == null && stored.key_mode != null ? { key_mode: stored.key_mode } : {}) } : {}),
        ...(keepStatement ? { structure: { ...projected.structure, weekend_policy: { authored: true } } } : {}) });
      try { validateSource(next, rid); } catch (e) { return reply(500, { error: 'projection_invalid', detail: String((e && e.message) || e).slice(0, 200) }); }
      projected = next;
    }
  }
  const payload = { ...projected };
  const storedFk = ((snap.data && snap.data()) || {}).frozen_keys; const keepFk = !!storedFk && typeof storedFk === 'object' && !Array.isArray(storedFk); for (const k of Object.keys((snap.data && snap.data()) || {})) if (!Object.prototype.hasOwnProperty.call(projected, k) && k !== 'key_mode' && !(k === 'frozen_keys' && keepFk)) payload[k] = null; if (keepFk) payload.frozen_keys = { ...storedFk, ...(projected.frozen_keys || {}) };   // S0: a version with no recorded mode leaves the stored mode in place; S1a: recorded renames are never dropped (stored ∪ version)

  let writeTime;
  try {
    const res = await ref.update(payload, { lastUpdateTime: toPrecondition(expected) });
    writeTime = (res && (res.writeTime || res.updateTime)) || null;
    if (writeTime && typeof writeTime === 'object') writeTime = encodeUpdateTime(writeTime);
  } catch (e) {
    if (isPreconditionFailure(e)) return reply(409, { error: 'stale_edit', detail: 'the draft changed since you loaded it — reload and try again' });
    return reply(503, { error: 'store_unavailable', retryable: true });
  }
  console.log('catalog_draft_reset', JSON.stringify({ rid, actor: auth.actor || auth.uid, to: versionId, updateTime: writeTime }));
  return reply(200, { source: projected, sourceUpdateTime: writeTime, activeVersionId: versionId });
}

module.exports = { resetDraftToLiveCore };
