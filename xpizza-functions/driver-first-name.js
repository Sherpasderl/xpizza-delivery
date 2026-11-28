'use strict';
// PLAN-3a-capp-member-reads r4 (5) — the rider's customer-facing FIRST NAME: driver_accounts/<uid>/first_name, server-written only
// (driver_accounts is .write false; the dispatcher callables approveDriver / setDriverFirstName and the owner's script write it). It is
// what Central TYPES, never derived from a full name or a username: the field holds exactly one normalized first name (which may itself
// be two words, «María José»). The ONE rule every writer and reader applies:
//   trim and collapse runs of SPACES to one (a tab, newline or other control character is refused, never folded into a space); 1..24 characters; a letter first; then letters (accents / marks included),
//   spaces, an apostrophe (' or ’) or a hyphen — never a digit, punctuation, a control character or a newline.
const MAX = 24;
const SHAPE = /^\p{L}[\p{L}\p{M}'’ -]*$/u;

// → the normalized first name, or null when the value is not one
function normFirstName(v) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/^ +| +$/g, '').replace(/ +/g, ' ');   // spaces only: a tab / newline / control character is refused by SHAPE
  if (!s || s.length > MAX || !SHAPE.test(s)) return null;
  return s;
}

// the stored value for a driver uid, normalized (null when absent / malformed / unreadable) — a reader never trusts the stored bytes
async function readFirstName(db, uid) {
  if (typeof uid !== 'string' || !uid) return null;
  try { return normFirstName((await db.ref(`driver_accounts/${uid}/first_name`).once('value')).val()); } catch (_) { return null; }
}

module.exports = { normFirstName, readFirstName, MAX };
