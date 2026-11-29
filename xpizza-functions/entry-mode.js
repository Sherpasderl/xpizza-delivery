'use strict';
// entry-mode.js — the server decides «is this an APP order?» from VERIFIED facts, never from the client body alone
// (PLAN-5f-entry-mode-verified r0 §3 + r1; owner 2026-11-28 «close it now»). PURE: zero reads, zero awaits.
//
// THE FACT that can be verified is data: whether the restaurant HAS a legacy order form (its own `orders` deployment in the
// platform manifest). No restaurant id or name appears here (rule 1).
//   1. the restaurant has NO legacy form ⇒ it can only be ordered from through the app ⇒ every request for it is an app
//      order, whatever the body or the headers say;
//   2. the restaurant HAS a legacy form:
//        · the request identifies itself as the app in ANY way (the body marker, an app deployment header — web or native,
//          from the manifest's own set — or a guest checkout ticket) ⇒ app;
//        · otherwise ⇒ direct: a legacy form request, exactly what the public form gives any customer today.
//   3. a request that CLAIMS an app deployment while sending a non-app marker ⇒ refused `entry_mode` (crafted or broken; the
//      SDK intake's existing code), for either kind of restaurant.
// Each public handler calls applyEntryMode ONCE, right after it resolves the restaurant; every downstream isApp(body) site then
// reads the resolved value (no second rule).
const { PLATFORM } = require('./platform-manifest');
const { hasOwnDeployment } = require('./pixelpay-return-url');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const present = (v) => v !== undefined && v !== null && v !== '';

// the manifest's own «is this the customer app?» set (web + native). With an injected manifest the same derivation runs on it.
function appDeploymentCheck(sites) {
  if (!sites || sites === PLATFORM.sites) return PLATFORM.isAppDeployment;
  const { loadPlatform } = require('./platform-manifest');
  return loadPlatform(sites).isAppDeployment;
}

// → { mode: 'app' | 'direct' } | { refuse: 'entry_mode' }
function resolveEntryMode({ rid, body, clientHdr, sites } = {}) {
  const b = isObj(body) ? body : {};
  const manifest = sites || PLATFORM.sites;
  const claimsApp = appDeploymentCheck(manifest)(isObj(clientHdr) ? clientHdr.deployment : null);
  const marker = b.entry_mode;
  if (claimsApp && present(marker) && marker !== 'app') return { refuse: 'entry_mode' };
  if (!hasOwnDeployment(rid, manifest)) return { mode: 'app' };
  if (marker === 'app' || claimsApp || present(b.checkout_ticket)) return { mode: 'app' };
  return { mode: 'direct' };
}

// Resolve and write the answer onto the handler's OWN body. `app` ⇒ the marker is forced; `direct` ⇒ the body is left
// byte-identical (rule 27: a form request reaches every downstream site exactly as it did); refuse ⇒ untouched.
function applyEntryMode(body, { rid, clientHdr, sites } = {}) {
  const out = resolveEntryMode({ rid, body, clientHdr, sites });
  if (out.mode === 'app' && isObj(body)) body.entry_mode = 'app';
  return out;
}

// r1 §1 — the guest predicate: the RESOLVED mode + the handler's VERIFIED customer uid. Strict `=== null` (a member's uid is a
// string; the handlers pass null for an unresolved identity).
const isAppGuest = (mode, uid) => mode === 'app' && uid === null;

module.exports = { resolveEntryMode, applyEntryMode, isAppGuest };
