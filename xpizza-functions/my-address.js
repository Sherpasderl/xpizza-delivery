'use strict';
// PLAN-3a-addr r0 S-ADDR-2 (advisor APPROVED 2026-11-13) — useMyAddress: the capp «Direcciones» «en uso» selection, PERSISTED as
// user_profiles/{uid}/default_address (advisor Q1).
//   POST ?context=platform   header x-firebase-id-token (never a URL or body token — rule 20)
//        body EXACTLY { id: a_[a-f0-9]{6,32}, expected_rev: safe integer ≥ 0, expected_default: an address id | null }
//        → 200 { ok, default_address: id, default_address_rev } | 409 stale_address { default_address, default_address_rev }
//          | 400 bad_request | 401 unauthenticated | 403 deleted | 404 not_found | 405 | 429 | 503
// PLAN-3a-addr-rev r0 (advisor GO 2026-11-18): a REVISION CAS — default_address_rev (address-book.revOf: absent/malformed ⇒ 0) must
// equal expected_rev, else 409 stale_address with the PROJECTED current selection + rev and NOTHING written; an accepted write mints
// rev + 1. So an older write landing late never overwrites its successor. Refusal order: 401 → 429 → 403 → 409 → 404.
// THE CLIENT CONTRACT ON A 409 (owner, after Codex #164/#165): trust ONLY «stale». The body's pair may be SPECULATIVE (see below) —
// never success, never the observed selection. The client MUST re-read through the authenticated getMyProfile: success ⇔ that re-read
// shows its pick; otherwise it adopts the RE-READ pair (default_address + default_address_rev) for any further write.
// r1 (advisor GO, Option B — rule 6b: no known gap accepted): the CAS ALSO compares the selection — expected_default (what the client
// last saw: getMyProfile's re-read or its own 200 — never a 409 body) must equal the PROJECTED current default_address (address-book.projectBook: the value
// getMyProfile serves, so a malformed stored default never locks a client out). The frozen forms' saveAddress / deleteAddress change
// default_address without the rev; this half refuses an older write over such a change, the no-rev window included. A → B → A back to
// the client's own view is accepted (nothing newer is lost); a content edit of the selected entry is not a selection change.
// MEMBER-ONLY through member-auth (customer, never handheld; the three tombstones) — checked BEFORE the write. A uid or any address
// content is never accepted: the server only SELECTS an entry the member's own book already holds.
// The write is ONE PARENT transaction on user_profiles/{uid} (loginTouch / sweepClaim's lifecycle node, so they linearize):
//   · a COLD null returns null — RTDB commits it ONLY if the server is null too (then nothing is written), else re-runs with the real
//     node; so a purged profile (account-lib nulls the whole node) is never resurrected, and a cold first run never aborts;
//   · deleting_at OBSERVED ⇒ abort ⇒ 403 (the sweep's claim won);
//   · the stored rev ≠ expected_rev, or the projected default ≠ expected_default ⇒ abort ⇒ 409 (the current selection captured
//     from THIS run's node);
//   · the entry missing, or off the RULES' shape (address-book.isValidEntry — never repaired) ⇒ abort ⇒ 404;
//   · else default_address = id, default_address_rev = rev + 1 and addresses[id].last_used_at = now — nothing else; every other
//     byte of the profile is kept.
// Codex #163 / #164 → OWNER (rule 36, the simpler option): one instance's SDK hands an overlapping updater another request's PENDING
// write and an `undefined` abort is decided on that local view — so a 409 (its status and its pair) can be SPECULATIVE. It can never
// make a wrong STATE: an abort writes nothing, and the SDK commits a proposal only when its base hash matches the server (a base that
// was a pending write re-runs on the real node). The 409 body's pair is therefore a HINT; the client trusts only «stale» and re-reads
// getMyProfile (success ⇔ the re-read shows its pick). No in-process queue (it could be held forever by a transaction that never
// settles — Codex #164).
// Owner-only PII: nothing here logs an address field.
const MA = require('./member-auth');
const AB = require('./address-book');

const RATE = Object.freeze({ windowMs: 10 * 60 * 1000, max: 60 });   // the write tier (setFavorite's); an EXPLICIT limiter policy
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// the parent-transaction updater. out.outcome ∈ used | absent | fenced | stale | not_found; out.current (stale) / out.rev (used)
function useUpdater({ id, expectedRev, expectedDefault, now }, out) {
  return (cur) => {
    out.current = null; out.rev = null;
    if (cur === null) { out.outcome = 'absent'; return null; }
    if (!isObj(cur)) { out.outcome = 'absent'; return undefined; }
    if (cur.deleting_at != null) { out.outcome = 'fenced'; return undefined; }
    const p = AB.projectBook(cur);
    const rev = p.default_address_rev;
    if (rev !== expectedRev || p.default_address !== expectedDefault) {
      out.outcome = 'stale'; out.current = { default_address: p.default_address, default_address_rev: rev };
      return undefined;
    }
    const book = isObj(cur.addresses) ? cur.addresses : {};
    if (!AB.isValidEntry(id, book[id])) { out.outcome = 'not_found'; return undefined; }
    out.outcome = 'used'; out.rev = rev + 1;
    return { ...cur, default_address: id, default_address_rev: rev + 1, addresses: { ...book, [id]: { ...book[id], last_used_at: now } } };
  };
}

function makeMyAddress({ getDatabase, getAuth, checkRateLimit, now = () => Date.now() }) {
  async function useMyAddress(req, res) {
    res.set('Cache-Control', 'no-store');
    try {
      if (req.method !== 'POST') return res.status(405).json({ ok: false, reason: 'method_not_allowed' });
      const q = isObj(req.query) ? req.query : {};
      const b = req.body;
      if (q.context !== 'platform' || Object.keys(q).some((k) => k !== 'context')
        || !isObj(b) || Object.keys(b).length !== 3 || typeof b.id !== 'string' || !AB.ADDR_ID_RE.test(b.id)
        || !Number.isSafeInteger(b.expected_rev) || b.expected_rev < 0
        || !('expected_default' in b) || !(b.expected_default === null || (typeof b.expected_default === 'string' && AB.ADDR_ID_RE.test(b.expected_default)))) return res.status(400).json({ ok: false, reason: 'bad_request' });
      const uid = await MA.verifiedMemberUid(typeof req.get === 'function' ? req.get('x-firebase-id-token') : null, (t) => getAuth().verifyIdToken(t));
      if (!uid) return res.status(401).json({ ok: false, reason: 'unauthenticated' });
      const db = getDatabase();
      const rl = await checkRateLimit(db, 'use_address', uid, RATE);
      if (!rl || rl.allowed !== true) { res.set('Retry-After', String((rl && rl.retryAfterSec) || 60)); return res.status(429).json({ ok: false, reason: 'rate_limited' }); }
      if (await MA.isMemberTombstoned(db, uid)) return res.status(403).json({ ok: false, reason: 'deleted' });
      const out = {};
      await db.ref(`user_profiles/${uid}`).transaction(useUpdater({ id: b.id, expectedRev: b.expected_rev, expectedDefault: b.expected_default, now: now() }, out));
      if (out.outcome === 'fenced') return res.status(403).json({ ok: false, reason: 'deleted' });
      if (out.outcome === 'stale') return res.status(409).json({ ok: false, reason: 'stale_address', ...out.current });
      if (out.outcome !== 'used') return res.status(404).json({ ok: false, reason: 'not_found' });
      return res.status(200).json({ ok: true, default_address: b.id, default_address_rev: out.rev });
    } catch (e) {
      console.error('useMyAddress', e && e.code ? e.code : 'error');
      return res.status(503).json({ ok: false, reason: 'unavailable', retryable: true });
    }
  }
  return { useMyAddress };
}

// V-10 (PLAN-capp-v6-gaps-r4, owner APPROVED 11-26, advisor GO 11-27) — deleteMyAddress: the capp removes ONE saved address.
//   POST ?context=platform   header x-firebase-id-token; body EXACTLY { id, expected_rev, expected_default } (useMyAddress's shape)
//        → 200 { ok, default_address, default_address_rev } | 409 stale_address { default_address, default_address_rev }
//          | 400 | 401 | 403 deleted | 404 not_found | 405 | 429 | 503
// The SAME CAS and the SAME parent transaction as useMyAddress (above): the projected (default_address, default_address_rev) must equal
// (expected_default, expected_rev), else 409 with nothing written (the 409 pair is a HINT: the client re-reads getMyProfile); a cold
// null is never resurrected; deleting_at ⇒ 403; the entry missing or off the rules' shape ⇒ 404. Refusal order 401 → 429 → 403 → 409
// → 404. Accepted: addresses[id] is removed; when it IS the selection, default_address is cleared AND the rev bumps in the same write
// (the selection changed); a non-selected entry leaves the selection and the rev untouched (advisor 11-27: the rev moves only when the
// selection does). Every other byte of the profile is kept. The frozen form's deleteAddress stays as it is (it never bumps the rev; the
// selection half of the CAS covers it).
function deleteUpdater({ id, expectedRev, expectedDefault }, out) {
  return (cur) => {
    out.current = null; out.rev = null; out.def = null;
    if (cur === null) { out.outcome = 'absent'; return null; }
    if (!isObj(cur)) { out.outcome = 'absent'; return undefined; }
    if (cur.deleting_at != null) { out.outcome = 'fenced'; return undefined; }
    const p = AB.projectBook(cur);
    const rev = p.default_address_rev;
    if (rev !== expectedRev || p.default_address !== expectedDefault) {
      out.outcome = 'stale'; out.current = { default_address: p.default_address, default_address_rev: rev };
      return undefined;
    }
    const book = isObj(cur.addresses) ? cur.addresses : {};
    if (!AB.isValidEntry(id, book[id])) { out.outcome = 'not_found'; return undefined; }
    const { [id]: _gone, ...rest } = book;
    const wasDefault = p.default_address === id;
    out.outcome = 'deleted'; out.rev = wasDefault ? rev + 1 : rev; out.def = wasDefault ? null : p.default_address;
    const next = { ...cur, addresses: rest };
    if (wasDefault) { delete next.default_address; next.default_address_rev = rev + 1; }   // removed (RTDB drops a null child)
    return next;
  };
}
const casBodyOk = (q, b) => q.context === 'platform' && !Object.keys(q).some((k) => k !== 'context')
  && isObj(b) && Object.keys(b).length === 3 && typeof b.id === 'string' && AB.ADDR_ID_RE.test(b.id)
  && Number.isSafeInteger(b.expected_rev) && b.expected_rev >= 0
  && 'expected_default' in b && (b.expected_default === null || (typeof b.expected_default === 'string' && AB.ADDR_ID_RE.test(b.expected_default)));

function makeDeleteMyAddress({ getDatabase, getAuth, checkRateLimit }) {
  async function deleteMyAddress(req, res) {
    res.set('Cache-Control', 'no-store');
    try {
      if (req.method !== 'POST') return res.status(405).json({ ok: false, reason: 'method_not_allowed' });
      const b = req.body;
      if (!casBodyOk(isObj(req.query) ? req.query : {}, b)) return res.status(400).json({ ok: false, reason: 'bad_request' });
      const uid = await MA.verifiedMemberUid(typeof req.get === 'function' ? req.get('x-firebase-id-token') : null, (t) => getAuth().verifyIdToken(t));
      if (!uid) return res.status(401).json({ ok: false, reason: 'unauthenticated' });
      const db = getDatabase();
      const rl = await checkRateLimit(db, 'delete_address', uid, RATE);
      if (!rl || rl.allowed !== true) { res.set('Retry-After', String((rl && rl.retryAfterSec) || 60)); return res.status(429).json({ ok: false, reason: 'rate_limited' }); }
      if (await MA.isMemberTombstoned(db, uid)) return res.status(403).json({ ok: false, reason: 'deleted' });
      const out = {};
      await db.ref(`user_profiles/${uid}`).transaction(deleteUpdater({ id: b.id, expectedRev: b.expected_rev, expectedDefault: b.expected_default }, out));
      if (out.outcome === 'fenced') return res.status(403).json({ ok: false, reason: 'deleted' });
      if (out.outcome === 'stale') return res.status(409).json({ ok: false, reason: 'stale_address', ...out.current });
      if (out.outcome !== 'deleted') return res.status(404).json({ ok: false, reason: 'not_found' });
      return res.status(200).json({ ok: true, default_address: out.def, default_address_rev: out.rev });
    } catch (e) {
      console.error('deleteMyAddress', e && e.code ? e.code : 'error');
      return res.status(503).json({ ok: false, reason: 'unavailable', retryable: true });
    }
  }
  return { deleteMyAddress };
}

// V-10 (PLAN-capp-v6-gaps-r4; owner APPROVED the edit mockup C9wiJNfW 11-27, DECISIONS) — editMyAddress: the capp edits ONE saved address.
//   POST ?context=platform   header x-firebase-id-token; body EXACTLY { id, fields, expected_rev, expected_default }
//        fields ⊂ { label, details } ∪ the pin unit { detected, lat, lng } (all three or none — mockup B2), at least one key; nothing
//        else is editable. label 1–40, details 3–200 (the reference — mockup B3, the frozen forms' rule now server-side), detected 1–200,
//        lat −90…90, lng −180…180. The edited entry must still pass the rules' shape (address-book.isValidEntry), else 400.
//        → 200 { ok, default_address, default_address_rev } | 409 stale_address { … } | 400 | 401 | 403 deleted | 404 not_found | 405 | 429 | 503
// The SAME CAS, parent transaction and refusal order as useMyAddress / deleteMyAddress. Accepted: only the sent fields of addresses[id]
// change (created_at / last_used_at kept); an edit of the SELECTED entry bumps the rev (the plan: what «en uso» points at changed), any
// other edit leaves the rev untouched. Placed orders keep their own snapshot (nothing here touches orders).
const EDIT_KEYS = ['label', 'details', 'detected', 'lat', 'lng'];
const PIN_UNIT = ['detected', 'lat', 'lng'];
const strIn = (v, min, max) => typeof v === 'string' && v.length >= min && v.length <= max;
const numIn = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
function fieldsOk(f) {
  if (!isObj(f)) return false;
  const ks = Object.keys(f);
  if (!ks.length || ks.some((k) => !EDIT_KEYS.includes(k))) return false;
  const pin = PIN_UNIT.filter((k) => k in f).length;
  if ('label' in f && !strIn(f.label, 1, 40)) return false;
  if ('details' in f && !strIn(f.details, 3, 200)) return false;
  if (pin && !(strIn(f.detected, 1, 200) && numIn(f.lat, -90, 90) && numIn(f.lng, -180, 180))) return false;   // any pin key ⇒ all three, valid
  return true;
}
function editUpdater({ id, fields, expectedRev, expectedDefault }, out) {
  return (cur) => {
    out.current = null; out.rev = null; out.def = null;
    if (cur === null) { out.outcome = 'absent'; return null; }
    if (!isObj(cur)) { out.outcome = 'absent'; return undefined; }
    if (cur.deleting_at != null) { out.outcome = 'fenced'; return undefined; }
    const p = AB.projectBook(cur);
    const rev = p.default_address_rev;
    if (rev !== expectedRev || p.default_address !== expectedDefault) {
      out.outcome = 'stale'; out.current = { default_address: p.default_address, default_address_rev: rev };
      return undefined;
    }
    const book = isObj(cur.addresses) ? cur.addresses : {};
    if (!AB.isValidEntry(id, book[id])) { out.outcome = 'not_found'; return undefined; }
    const entry = { ...book[id], ...fields };
    if (!AB.isValidEntry(id, entry)) { out.outcome = 'invalid'; return undefined; }   // defense in depth: fieldsOk already holds the bounds
    const isDefault = p.default_address === id;
    out.outcome = 'edited'; out.rev = isDefault ? rev + 1 : rev; out.def = p.default_address;
    return { ...cur, addresses: { ...book, [id]: entry }, ...(isDefault ? { default_address_rev: rev + 1 } : {}) };
  };
}
const editBodyOk = (q, b) => isObj(b) && Object.keys(b).length === 4 && 'fields' in b && fieldsOk(b.fields)
  && casBodyOk(q, Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'fields')));

function makeEditMyAddress({ getDatabase, getAuth, checkRateLimit }) {
  async function editMyAddress(req, res) {
    res.set('Cache-Control', 'no-store');
    try {
      if (req.method !== 'POST') return res.status(405).json({ ok: false, reason: 'method_not_allowed' });
      const b = req.body;
      if (!editBodyOk(isObj(req.query) ? req.query : {}, b)) return res.status(400).json({ ok: false, reason: 'bad_request' });
      const uid = await MA.verifiedMemberUid(typeof req.get === 'function' ? req.get('x-firebase-id-token') : null, (t) => getAuth().verifyIdToken(t));
      if (!uid) return res.status(401).json({ ok: false, reason: 'unauthenticated' });
      const db = getDatabase();
      const rl = await checkRateLimit(db, 'edit_address', uid, RATE);
      if (!rl || rl.allowed !== true) { res.set('Retry-After', String((rl && rl.retryAfterSec) || 60)); return res.status(429).json({ ok: false, reason: 'rate_limited' }); }
      if (await MA.isMemberTombstoned(db, uid)) return res.status(403).json({ ok: false, reason: 'deleted' });
      const out = {};
      await db.ref(`user_profiles/${uid}`).transaction(editUpdater({ id: b.id, fields: b.fields, expectedRev: b.expected_rev, expectedDefault: b.expected_default }, out));
      if (out.outcome === 'fenced') return res.status(403).json({ ok: false, reason: 'deleted' });
      if (out.outcome === 'stale') return res.status(409).json({ ok: false, reason: 'stale_address', ...out.current });
      if (out.outcome === 'invalid') return res.status(400).json({ ok: false, reason: 'bad_request' });
      if (out.outcome !== 'edited') return res.status(404).json({ ok: false, reason: 'not_found' });
      return res.status(200).json({ ok: true, default_address: out.def, default_address_rev: out.rev });
    } catch (e) {
      console.error('editMyAddress', e && e.code ? e.code : 'error');
      return res.status(503).json({ ok: false, reason: 'unavailable', retryable: true });
    }
  }
  return { editMyAddress };
}

module.exports = { makeMyAddress, makeDeleteMyAddress, makeEditMyAddress, useUpdater, deleteUpdater, editUpdater, fieldsOk, RATE };
