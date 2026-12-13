'use strict';
// PORTAL SPEED P2a §2 (PLAN-portal-speed-p2a-r1) — the test-only INVERSE for the slice's ONE same-line edit to index.js: the four new
// isolated groups (ENVIO / MARKETING / TEAM / RESET) appended to line 6 right after the photos branch. Older slices pin index.js
// byte-for-byte; applying the hunk returns index.js to BASE (main 7d63f41b3, asm15 deployed) byte-for-byte (p2aiso-wiring.guard). Its hunk is line 6, which the
// o1b / photos / portalui inverses also carry, so it must be peeled BEFORE them: it sits immediately OUTSIDE the D4 peel (the d4-wiring
// INNER rule keeps D4 on the raw read; D4 never touches line 6), and on the raw read where a chain has no D4. Other files pass through.
const BASE = '7d63f41b3ddec1280b8a6d108d3f4e3a2fb6ed9a';
const HUNKS = Object.freeze([
 {
  "file": "index.js",
  "now": "const PORTAL_ISOLATED_TARGETS = Object.freeze(new Set(['getMyRestaurants', 'getEditableCatalog', 'editCatalog', 'publishEdited', 'getSalesStats'])); const PORTAL_OPS_TARGETS = Object.freeze(new Set(['getMyBranches', 'updateBranch', 'setBranchPause', 'getBranchAvailability', 'setBranchAvailability', 'getBranchDevices', 'revokeBranchDevice', 'createBranchDraft', 'updateBranchProfile', 'setBranchActive', 'deleteBranchDraft'])); if (PORTAL_OPS_TARGETS.has(process.env.FUNCTION_TARGET)) { console.log('portal_ops_entry', process.env.FUNCTION_TARGET); module.exports = require('./portal/ops-functions'); return; } const PHOTOS_TARGETS = Object.freeze(new Set(['photoUploadStart', 'photoProcess', 'photoSweep'])); if (PHOTOS_TARGETS.has(process.env.FUNCTION_TARGET)) { console.log('photos_entry', process.env.FUNCTION_TARGET); module.exports = require('./photos/functions'); return; } const ENVIO_TARGETS = Object.freeze(new Set(['getDeliveryPricing', 'setDeliveryPricing'])); if (ENVIO_TARGETS.has(process.env.FUNCTION_TARGET)) { console.log('envio_entry', process.env.FUNCTION_TARGET); module.exports = require('./delivery/pricing-admin-functions'); return; } const MARKETING_TARGETS = Object.freeze(new Set(['getMarketing', 'marketingOfferSave', 'marketingOfferSetState', 'marketingOfferRepeat', 'getAnuncioWeeks', 'anuncioBook', 'anuncioCancel'])); if (MARKETING_TARGETS.has(process.env.FUNCTION_TARGET)) { console.log('marketing_entry', process.env.FUNCTION_TARGET); module.exports = require('./marketing/functions'); return; } const TEAM_TARGETS = Object.freeze(new Set(['memberInvite', 'memberCancelInvite', 'memberReissueInvite', 'memberRevoke', 'memberSetMenuPermission', 'memberUpdate', 'memberList', 'memberAcceptInvite', 'memberPasswordSet', 'memberInvitePreview', 'catalogRequestPublish'])); if (TEAM_TARGETS.has(process.env.FUNCTION_TARGET)) { console.log('team_entry', process.env.FUNCTION_TARGET); module.exports = require('./access/team-http'); return; } const RESET_TARGETS = Object.freeze(new Set(['resetDraftToLive'])); if (RESET_TARGETS.has(process.env.FUNCTION_TARGET)) { console.log('reset_entry', process.env.FUNCTION_TARGET); module.exports = require('./portal/reset-draft'); return; }   // PORTAL-UI 1a + slice 2: the branch-ops functions, isolated the same way (portal/ops-functions.js)",
  "was": "const PORTAL_ISOLATED_TARGETS = Object.freeze(new Set(['getMyRestaurants', 'getEditableCatalog', 'editCatalog', 'publishEdited', 'getSalesStats'])); const PORTAL_OPS_TARGETS = Object.freeze(new Set(['getMyBranches', 'updateBranch', 'setBranchPause', 'getBranchAvailability', 'setBranchAvailability', 'getBranchDevices', 'revokeBranchDevice', 'createBranchDraft', 'updateBranchProfile', 'setBranchActive', 'deleteBranchDraft'])); if (PORTAL_OPS_TARGETS.has(process.env.FUNCTION_TARGET)) { console.log('portal_ops_entry', process.env.FUNCTION_TARGET); module.exports = require('./portal/ops-functions'); return; } const PHOTOS_TARGETS = Object.freeze(new Set(['photoUploadStart', 'photoProcess', 'photoSweep'])); if (PHOTOS_TARGETS.has(process.env.FUNCTION_TARGET)) { console.log('photos_entry', process.env.FUNCTION_TARGET); module.exports = require('./photos/functions'); return; }   // PORTAL-UI 1a + slice 2: the branch-ops functions, isolated the same way (portal/ops-functions.js)"
 }
]);
const FILES = Object.freeze([...new Set(HUNKS.map((h) => h.file))]);
function unapplyP2aIsoModule(file, src) {
  src = require('./b5-module-inverse').peelB5(file, src);   // B5: the newest layer, peeled FIRST; safe to call again further out (tools/b5-module-inverse.js)
  if (!FILES.includes(file)) return src;
  let out = src;
  for (const h of HUNKS) {
    if (h.file !== file) continue;
    const n = out.split(h.now).length - 1;
    if (n !== 1) throw new Error(`p2aiso-module-inverse: ${file}: a hunk occurs ${n} times (expected exactly 1)`);
    out = out.replace(h.now, () => h.was);
  }
  return out;
}
module.exports = { BASE, HUNKS, FILES, unapplyP2aIsoModule };
