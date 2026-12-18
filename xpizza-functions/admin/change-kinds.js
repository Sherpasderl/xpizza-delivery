'use strict';
// G6 S5a (advisor ruling 2026-12-15) — THE ONE LIST of the Sherpa-admin operations that CHANGE a restaurant: only these move the
// brand's `last_change` («Creado por Sherpa · fecha», adminGetBrand). Every admin write is audited either way; an operation that
// only handles the owner's invitation mail (a sent mark, a plain resend) keeps its audit record and moves nothing here.
// A leaf: the audit (admin/audit.js) asks it when a record commits; the portal keeps a drift cell against CHANGE_KINDS.
//   kind = the endpoint's name, except a resend that CORRECTS the owner's address: 'adminCorrectOwnerEmail'.
// A new admin write endpoint must be put in exactly one of the two lists (admin/admin-activate.test.js AA-KINDS).
const OWNER_EMAIL_FIELD = 'owner_email';   // the audit summary's field NAME a corrected resend carries (admin/owner-writes.js)
const CORRECT_EMAIL = 'adminCorrectOwnerEmail';
const CHANGE_KINDS = Object.freeze(['adminCreateBrand', 'adminRename', 'adminMaterialize', 'adminSetLocation', 'adminInitConfig', 'adminSetConfigSection',
  'adminPublishConfig', 'adminActivateBrand', 'adminDeactivateBrand', CORRECT_EMAIL]);
// adminDeleteDraftBrand (B13 S5b): after it the brand is gone — every read answers not_found, so there is no `last_change` to move.
// adminSetPushPolicy (5f push limits): a PLATFORM setting — its target is no brand and no branch, so there is no `last_change` to move.
const AUDIT_ONLY = Object.freeze(['adminDeleteDraftBrand', 'adminMarkOwnerInviteSent', 'adminResendOwnerInvite', 'adminSetPushPolicy']);
// the kind a committed record of `op` with this audit summary is, or null (audited, not a change)
function changeKindOf(op, summary) {
  if (op === 'adminResendOwnerInvite') return summary && Array.isArray(summary.fields) && summary.fields.includes(OWNER_EMAIL_FIELD) ? CORRECT_EMAIL : null;
  return CHANGE_KINDS.includes(op) ? op : null;
}
module.exports = { CHANGE_KINDS, AUDIT_ONLY, OWNER_EMAIL_FIELD, CORRECT_EMAIL, changeKindOf };
