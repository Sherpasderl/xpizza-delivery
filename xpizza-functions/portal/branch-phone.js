'use strict';
// ORCHESTRATION O1b T5 (DECISIONS 2026-10-25 Q10) — the branch phone IS the store WhatsApp: a Honduran MOBILE, exactly as sent
// (the UI normalises — the server never trims or reformats). B7 r0 §4: ONE rule — the pattern lives with the branch planners
// (branches/branch-ops.js), which the draft, materialize and profile writers use; the portal endpoints read the same object here.
const { HN_MOBILE } = require('../branches/branch-ops');
const isHnMobile = (v) => typeof v === 'string' && HN_MOBILE.test(v);
module.exports = { HN_MOBILE, isHnMobile };
