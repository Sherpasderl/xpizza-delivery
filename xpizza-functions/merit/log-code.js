'use strict';
// MERIT (PLAN-5f-merit-rebase r1 P2-4) — the ONE log-code rule for merit: a log line carries an ALLOWLISTED code (plus a rid or a month,
// which are not personal), never an exception's message (it can carry paths, document data, tokens or a uid) and never a raw identity.
// codeOf(e) normalizes the error's `code` (lowercase, '-' → '_') or its message when it IS one of merit's own codes (merit throws only
// those), and answers 'internal' for anything else.
const CODES = Object.freeze(['registry_unavailable', 'config_unavailable', 'unavailable', 'permission_denied', 'deadline_exceeded',
  'busy', 'stale', 'invalid']);
const norm = (x) => (typeof x === 'string' ? x.trim().toLowerCase().replace(/-/g, '_') : null);
function codeOf(e) {
  for (const c of [norm(e && e.code), norm(e && e.message)]) if (c && CODES.includes(c)) return c;
  return 'internal';
}
module.exports = { codeOf, CODES };
