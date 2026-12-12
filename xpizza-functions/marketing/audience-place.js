'use strict';
// offer-audience (PLAN-5f-offer-audience r4.1 §2 placement row, §5 deadline index) — the handlers' audience glue, kept OUT of index.js
// (whose pinned lines each cost an inverse hunk):
//   · memberOf(req, db, { knownUid, getAuth, attributionUid }) → a LAZY thunk: the quote's verified member — the envío's uid when it already
//     verified one, else the X-Firebase-ID-Token verified here (customer claim; a tombstoned uid ⇒ attributionUid's answer); anything else
//     ⇒ null (a guest). A client-supplied uid is never read. Only an audience-exposed quote calls it.
//   · stampCash(updates, orderId, dq, nowMs): the signed codes frozen on the cash order AND audience_ids_by_day/{HN day}_{orderId} (a FLAT key: the deadline sweep's range read is bounded) in the
//     SAME multi-path update.
//   · stampCard(db, record, orderId, dq, nowMs): the day index FIRST, then the codes on the pending record (its CAS write is one path) —
//     an index entry whose order holds no codes is harmless (the deadline sweep removes it); codes without an entry could outlive it.
//   · both stamps STORE the entry's HN day on the order (audience_day), in the SAME write as the codes, and every remover deletes by that
//     stored day (entryKey) — never re-deriving it from created_at (Codex #774 P2-1, advisor 12-09 option 4): the codes and their entry share
//     ONE key forever, whichever clock created_at uses (hosted, SDK, cash alike). A legacy order (codes frozen before the field) falls back to
//     its created_at day — the ONE fallback, here.
const AC = require('./audience-core');

function memberOf(req, db, { knownUid = null, getAuth, attributionUid }) {
  return async () => {
    if (typeof knownUid === 'string' && knownUid) return knownUid;
    const idTok = req && typeof req.get === 'function' ? req.get('x-firebase-id-token') : null;
    if (!idTok) return null;
    try {
      const dec = await getAuth().verifyIdToken(idTok);
      if (!(dec && dec.customer === true && dec.uid)) return null;
      return attributionUid(dec, (await require('../lib/rtdb-gate').afterGets(db.ref(`deleted_uids/${dec.uid}`), (r) => r.once('value'))).exists()) || null;
    } catch (_) { return null; }   // malformed / expired / foreign ⇒ a guest
  };
}

const idsOfDq = (dq) => (dq && AC.idsShapeOk(dq.audience_ids) ? dq.audience_ids : null);
// the index day at the stamp = the ORDER's own created_at when it is already a number (cash); the caller's clock otherwise (a sentinel)
const dayAt = (rec, nowMs) => AC.hnDayOf(rec && Number.isSafeInteger(rec.created_at) ? rec.created_at : nowMs);
const dayPath = (orderId, rec, nowMs) => `audience_ids_by_day/${dayAt(rec, nowMs)}_${orderId}`;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
// the audience_ids_by_day KEY an order's codes were filed under (every remover): the STORED day; a legacy order without it ⇒ its created_at
// day; neither ⇒ null
function entryKey(orderId, o) {
  if (o && typeof o.audience_day === 'string' && DAY_RE.test(o.audience_day)) return `${o.audience_day}_${orderId}`;
  return o && Number.isSafeInteger(o.created_at) ? AC.dayKey(o.created_at, orderId) : null;
}

function stampCash(updates, orderId, dq, nowMs) {
  const ids = idsOfDq(dq);
  if (!ids || !updates[`orders/${orderId}`]) return updates;
  const day = dayAt(updates[`orders/${orderId}`], nowMs);
  updates[`orders/${orderId}`].audience_ids = ids;
  updates[`orders/${orderId}`].audience_day = day;
  updates[`audience_ids_by_day/${day}_${orderId}`] = true;
  return updates;
}

async function stampCard(db, record, orderId, dq, nowMs) {
  const ids = idsOfDq(dq);
  if (!ids) return record;
  const day = dayAt(record, nowMs);
  await db.ref(`audience_ids_by_day/${day}_${orderId}`).set(true);
  record.audience_ids = ids;
  record.audience_day = day;
  return record;
}

module.exports = { memberOf, stampCash, stampCard, dayPath, entryKey };
