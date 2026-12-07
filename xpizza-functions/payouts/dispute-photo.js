'use strict';
// PAYOUTS S10 (PLAN-payouts-s10-FINAL §2.8) — the dispute PHOTO: one optional evidence image per dispute, in the PRIVATE bucket.
//   ISSUE  dispute_uploads/{upload_id} { dispute_id, payee, charge_id, uid, type, bytes, op_id, state: 'issued', issued_at, sweep_due_at }.
//          upload_id is random and SINGLE-USE: ONE signed create-only PUT (x-goog-if-generation-match: 0), never re-signed; a retry after
//          expiry is a NEW upload id. Object: disputes/{dispute_id}/{upload_id}.
//   BIND   (a transaction on the upload node only) after reading the object AT its generation, sniffing it (photos/sniff.js: the type must
//          match) and hashing it: issued + ids match ⇒ bound { generation, sha256, bytes, type }, sweep_due_at REMOVED in the same write.
//          bound with the SAME ids ⇒ a successful replay (the persisted metadata; the object is not re-read). Anything else ⇒ failure.
//   READ   every read / delete of a bound object pins its STORED generation: a re-created path is never served or deleted as the evidence.
//   SWEEP  claim (issued + unbound + due ⇒ sweeping, sweep_generation, the retry slot) → re-arm before EVERY delete (slot + attempts) → the
//          delete with ifGenerationMatch=sweep_generation: 404 / null generation ⇒ done (node removed); 412 ⇒ held (+ one alert, never
//          adopt the new generation); other errors ⇒ stays at its re-armed slot; a re-arm past 5 attempts ⇒ held (+ one alert).
//          Bound, held and done rows are never in the sweep index.
// The storage is INJECTED (`store`): stat / read / del / signPut / signGet (makeGcsStore below is the production adapter). No signed URL
// ever reaches an error, a response code path or a log line.
const crypto = require('crypto');
const { sniffImage } = require('../photos/sniff');
const { UPLOAD_MAX_BYTES, UPLOAD_URL_TTL_MS, ALLOWED_CONTENT_TYPES, extensionHeadersFor } = require('../photos/signer');
const DM = require('./dispute-model');

const H = 3600 * 1000; const MIN = 60 * 1000;
const SWEEP_AFTER_MS = 24 * H;          // an unbound upload is swept 24 h after issue
const RETRY_SLOT_MS = 15 * MIN;         // the claim's / each re-arm's retry slot
const MAX_SWEEP_ATTEMPTS = 5;           // a re-arm that would exceed this holds the row instead
const GET_TTL_MS = 5 * MIN;             // the admin's / merchant's short-lived signed GET
const UPLOAD_RE = /^[A-Za-z0-9_-]{16,64}$/;
const SNIFF_TYPE = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const objectOf = (disputeId, uploadId) => `disputes/${disputeId}/${uploadId}`;
const nodeOf = (uploadId) => `${DM.UPLOADS}/${uploadId}`;
const newUploadId = () => crypto.randomBytes(18).toString('base64url');

async function alertOnce(db, id, body, now) {
  await db.ref(`dispatcher_alerts/${id}`).transaction((cur) => (cur === null ? { type: 'payout_dispute', ...body, created_at: now } : undefined));
}

// ── ISSUE ── (the caller has passed the SAME admission as openDispute, §2.3 step 1) ⇒ { status, body }
async function issueUpload({ db, store, clock, newId = newUploadId }, { disputeId, payee, chargeId, uid, opId, contentType, bytes }) {
  if (!ALLOWED_CONTENT_TYPES.includes(contentType) || !Number.isInteger(bytes) || bytes < 1 || bytes > UPLOAD_MAX_BYTES) return { status: 400, body: { error: 'bad_request' } };
  const uploadId = newId();
  if (!UPLOAD_RE.test(uploadId)) throw Object.assign(new Error('dispute upload id'), { code: 'bad_upload_id' });
  const t = clock();
  let created = false;
  await db.ref(nodeOf(uploadId)).transaction((cur) => {
    if (cur !== null) { created = false; return undefined; }   // a random id never collides; a collision is refused, never reused
    created = true;
    return { dispute_id: disputeId, payee, charge_id: chargeId, uid, type: contentType, bytes, op_id: opId, state: 'issued', issued_at: t, sweep_due_at: t + SWEEP_AFTER_MS };
  });
  if (!created) return { status: 503, body: { error: 'unavailable' } };
  const headers = extensionHeadersFor();   // content-length-range + x-goog-if-generation-match: 0 (create-only, the ONE helper)
  const expiresMs = t + UPLOAD_URL_TTL_MS;
  const url = await store.signPut({ path: objectOf(disputeId, uploadId), contentType, headers, expiresMs });
  return { status: 200, body: { upload_id: uploadId, url, method: 'PUT', headers: { 'Content-Type': contentType, ...headers }, expires_at: expiresMs } };
}

// ── BIND ── ⇒ { ok: true, meta } | { ok: false, code }. meta = { upload_id, object, generation, sha256, bytes, type }
const sameIds = (u, w) => u.dispute_id === w.disputeId && u.payee === w.payee && u.charge_id === w.chargeId && u.uid === w.uid;
const metaOf = (uploadId, u) => ({ upload_id: uploadId, object: objectOf(u.dispute_id, uploadId), generation: u.bound.generation, sha256: u.bound.sha256, bytes: u.bound.bytes, type: u.bound.type,
  ...(Number.isSafeInteger(u.bound_at) ? { bound_at: u.bound_at } : {}) });   // G4: the bind's server time (when the photo was RECEIVED; never EXIF)
async function bindUpload({ db, store, clock }, want) {
  const { uploadId } = want;
  if (typeof uploadId !== 'string' || !UPLOAD_RE.test(uploadId)) return { ok: false, code: 'photo_unknown' };
  const u = (await db.ref(nodeOf(uploadId)).once('value')).val();
  if (!isObj(u)) return { ok: false, code: 'photo_unknown' };
  if (u.state === 'bound') return sameIds(u, want) && isObj(u.bound) ? { ok: true, meta: metaOf(uploadId, u), replay: true } : { ok: false, code: 'photo_bound_elsewhere' };
  if (u.state !== 'issued' || !sameIds(u, want)) return { ok: false, code: 'photo_mismatch' };
  const path = objectOf(u.dispute_id, uploadId);
  const st = await store.stat(path);
  if (!st || typeof st.generation !== 'string') return { ok: false, code: 'photo_missing_object' };
  const buf = await store.read(path, st.generation);   // the bytes OF that generation (a re-created path never answers for it)
  if (!Buffer.isBuffer(buf)) return { ok: false, code: 'photo_missing_object' };
  const sniffed = SNIFF_TYPE[sniffImage(buf)] || null;
  if (sniffed !== u.type) return { ok: false, code: 'photo_type_mismatch' };
  const bound = { generation: st.generation, sha256: crypto.createHash('sha256').update(buf).digest('hex'), bytes: buf.length, type: sniffed };
  let out = { ok: false, code: 'photo_mismatch' };
  await db.ref(nodeOf(uploadId)).transaction((cur) => {
    if (cur === null) { out = { ok: false, code: 'photo_unknown' }; return null; }   // the uncached first call: re-run with the real node
    if (cur.state === 'bound' && sameIds(cur, want) && isObj(cur.bound)) { out = { ok: true, meta: metaOf(uploadId, cur), replay: true }; return undefined; }
    if (cur.state !== 'issued' || !sameIds(cur, want)) { out = { ok: false, code: 'photo_mismatch' }; return undefined; }
    const next = { ...cur, state: 'bound', bound, bound_at: clock() };
    delete next.sweep_due_at;   // a bound row leaves the sweep index in the same write
    out = { ok: true, meta: metaOf(uploadId, next) };
    return next;
  });
  return out;
}

// the reconcile before photo_missing (§2.8): the upload node, re-read once ⇒ the bound meta for THIS dispute, else null
async function boundFor(db, uploadId, want) {
  if (typeof uploadId !== 'string' || !UPLOAD_RE.test(uploadId)) return null;
  const u = (await db.ref(nodeOf(uploadId)).once('value')).val();
  return isObj(u) && u.state === 'bound' && sameIds(u, want) && isObj(u.bound) ? metaOf(uploadId, u) : null;
}

// ── READ ── a short-lived signed GET of the STORED generation (never the path's current object)
async function signedGet({ store, clock }, photo) {
  if (!isObj(photo) || typeof photo.object !== 'string' || typeof photo.generation !== 'string') return null;
  return { url: await store.signGet({ path: photo.object, generation: photo.generation, expiresMs: clock() + GET_TTL_MS }), type: photo.type };
}

// ── SWEEP (worker phase 4) ── ONE query per run: the due rows of the sweep index
async function sweepPhase({ db, store, clock }, cap) {
  const t = clock();
  const v = (await db.ref(DM.UPLOADS).orderByChild('sweep_due_at').startAt(1).endBefore(t + 1).limitToFirst(cap).once('value')).val();
  const out = { done: 0, held: 0, claimed: 0, kept: 0 };
  for (const id of Object.keys(isObj(v) ? v : {}).sort()) {
    try { out[await sweepOne({ db, store, clock }, id)] += 1; } catch (_) { out.kept += 1; }   // a failure keeps the row at its slot
  }
  return out;
}
const held = (cur, now) => { const n = { ...cur, sweep_held_since: now }; delete n.sweep_due_at; return n; };
async function sweepOne({ db, store, clock }, id) {
  const ref = db.ref(nodeOf(id));
  const u0 = (await ref.once('value')).val();
  if (!isObj(u0)) return 'kept';
  if (u0.state === 'issued') {
    // CLAIM: issued + unbound + due ⇒ sweeping, with the generation read just before the claim (null = no object) and the retry slot
    const st = await store.stat(objectOf(u0.dispute_id, id));
    const gen = st && typeof st.generation === 'string' ? st.generation : null;
    let claimed = false;
    await ref.transaction((cur) => {
      if (cur === null) return null;
      const now = clock();
      if (cur.state !== 'issued' || !(Number.isSafeInteger(cur.sweep_due_at) && cur.sweep_due_at <= now)) { claimed = false; return undefined; }
      claimed = true;
      return { ...cur, state: 'sweeping', sweep_generation: gen, sweep_attempts: 0, sweep_due_at: now + RETRY_SLOT_MS };
    });
    if (!claimed) return 'kept';
  } else if (u0.state !== 'sweeping') return 'kept';
  // RE-ARM before EVERY delete attempt (keeps the ORIGINAL sweep_generation); past MAX_SWEEP_ATTEMPTS ⇒ held instead
  let armed = null;
  await ref.transaction((cur) => {
    if (cur === null) return null;
    const now = clock();
    if (cur.state !== 'sweeping') { armed = null; return undefined; }
    const n = (Number.isSafeInteger(cur.sweep_attempts) ? cur.sweep_attempts : 0) + 1;
    if (n > MAX_SWEEP_ATTEMPTS) { armed = { held: true }; return held(cur, now); }
    armed = { generation: cur.sweep_generation === undefined ? null : cur.sweep_generation, dispute_id: cur.dispute_id, payee: cur.payee };
    return { ...cur, sweep_attempts: n, sweep_due_at: now + RETRY_SLOT_MS };
  });
  if (!armed) return 'kept';
  if (armed.held) { await alertOnce(db, `dispute_upload_held_${id}`, { code: 'sweep_retries_exhausted', upload_id: id }, clock()); return 'held'; }
  if (armed.generation === null) { await ref.remove(); return 'done'; }   // nothing was ever uploaded: nothing to delete
  const r = await store.del(objectOf(armed.dispute_id, id), armed.generation);   // ONLY the claimed generation
  if (r === 'deleted' || r === 'missing') { await ref.remove(); return 'done'; }
  if (r === 'mismatch') {   // 412: the path was RE-CREATED — never adopt the new generation; held + one alert
    await ref.transaction((cur) => (cur === null ? null : cur.state === 'sweeping' ? held(cur, clock()) : undefined));
    await alertOnce(db, `dispute_upload_held_${id}`, { code: 'sweep_recreated', upload_id: id }, clock());
    return 'held';
  }
  return 'kept';   // any other answer: the row stays sweeping at its re-armed slot
}

// ── the production adapter over @google-cloud/storage (UNVERIFIED against GCS in this build: emulator-free; see NOTE-s10-build-status) ──
function makeGcsStore(storage, bucketName) {
  const file = (path, generation) => storage.bucket(bucketName).file(path, generation ? { generation } : undefined);
  const code = (e) => (e && (e.code || (e.response && e.response.statusCode))) || 0;
  return {
    async stat(path) { try { const [m] = await file(path).getMetadata(); return { generation: String(m.generation) }; } catch (e) { if (code(e) === 404) return null; throw e; } },
    async read(path, generation) { try { const [b] = await file(path, generation).download(); return b; } catch (e) { if (code(e) === 404 || code(e) === 412) return null; throw e; } },
    async del(path, generation) {
      try { await file(path).delete({ ifGenerationMatch: generation }); return 'deleted'; } catch (e) { if (code(e) === 404) return 'missing'; if (code(e) === 412) return 'mismatch'; throw e; }
    },
    async signPut({ path, contentType, headers, expiresMs }) {
      const [url] = await file(path).getSignedUrl({ version: 'v4', action: 'write', expires: expiresMs, contentType, extensionHeaders: headers, virtualHostedStyle: false });
      return url;
    },
    async signGet({ path, generation, expiresMs }) {
      const [url] = await file(path, generation).getSignedUrl({ version: 'v4', action: 'read', expires: expiresMs, virtualHostedStyle: false });
      return url;
    },
  };
}

module.exports = { issueUpload, bindUpload, boundFor, signedGet, sweepPhase, sweepOne, makeGcsStore, objectOf, nodeOf, UPLOAD_RE,
  SWEEP_AFTER_MS, RETRY_SLOT_MS, MAX_SWEEP_ATTEMPTS };
