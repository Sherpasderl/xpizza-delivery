'use strict';
// PAYOUTS S8b → S8c (PLAN-payouts-s8b r5 §5.3, advisor ruling on Codex #612-7; Codex #613-3) — THE renderer version a fiscal document is
// numbered for. null = there is NO renderer yet: the fiscal worker verifies and holds every document `renderer_not_ready`, never calls the
// issuer, consumes no number and raises no alert (we do not number a document that cannot be rendered, nor invent a version).
// S8c sets 'v1' (the issuer's RENDERER_RE = /^v\d{1,3}$/, fiscal/sherpa-issuer.js) TOGETHER with renderer v1 and its byte-freeze guard.
const RENDERER_V = null;

module.exports = { RENDERER_V };
