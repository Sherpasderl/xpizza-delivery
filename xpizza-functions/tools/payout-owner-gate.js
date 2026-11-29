'use strict';
// PAYOUTS S2 (PLAN-payouts-golive r2 §4.3, F10) — the owner gate of EVERY owner-only payout CLI, PURE. Checked BEFORE any client or write:
//   1. the VERIFIED principal of the credentials in use (tools/principal.js resolvePrincipalInfo: the token's email via Google's tokeninfo
//      endpoint — never a typed name);
//   2. a HUMAN user account (a service-account key, an impersonated *.gserviceaccount.com token and the emulator are refused) LISTED in
//      tools/payout-owners.json (code-reviewed, not writable at runtime);
//   3. the caller records the returned actor in what it writes.
// IAM, not the CLI, is the final boundary (the owner confirms once that their account is the only human writer of the production RTDB).
const OWNERS = require('./payout-owners.json');
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[A-Za-z]{2,24}$/;

// ⇒ { actor } (the lowercased email) | { refusal: a value-free CODE } — no email or argument is ever echoed (Codex #452 #8)
function payoutOwner(info, owners = OWNERS.owners) {
  const list = Array.isArray(owners) ? owners.filter((e) => typeof e === 'string' && EMAIL_RE.test(e)).map((e) => e.toLowerCase()) : [];
  if (!info || typeof info.email !== 'string' || !EMAIL_RE.test(info.email)) return { refusal: 'no_verified_email' };
  const email = info.email.toLowerCase();
  if (info.source !== 'user_token' || /\.gserviceaccount\.com$/.test(email)) return { refusal: 'not_a_human_account' };
  if (!list.length) return { refusal: 'no_owner_listed' };
  if (!list.includes(email)) return { refusal: 'not_a_listed_owner' };
  return { actor: email };
}

module.exports = { payoutOwner };
