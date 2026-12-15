// Customer app G6 — the sign-in / sign-up TRANSPORT, `context:'platform'` (CONTRACT-capp-signup-platform-wire.md, PROPOSED 2026-10-27:
// the order forms' own endpoints, scoped to the platform — never a restaurant id; additive fields only). UMD, brand-agnostic. DARK.
//
//   createSignupApi({ endpoints, fetch?, timeoutMs?, timers? }) → { config, requestOtp, verifyOtp, googleStart, googleSignIn,
//   completeProfile, redeemSignupGrant, setPromos }. Every call is BOUNDED (timeoutMs) and returns a plain result — never throws:
//     { ok:true, … } | { ok:false, reason } with reason ∈ the contract's codes, or 'offline' (network / timeout / unparsable).
//   endpoints: one URL per key of ENDPOINTS (below) — the app runtime's (the same deployed functions the forms call; the app's web
//   origin is already in their CORS list). ENDPOINTS is the ONE source of the set: the host that builds runtime.signup builds its
//   endpoints from it, and a guard holds every call here to a key in it.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CappSignupApi = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  const CONTEXT = 'platform';
  const TIMEOUT_MS = 12000;
  // the runtime.signup endpoint set — every call below uses one of these keys (capp-signup.test.mjs guard)
  const ENDPOINTS = Object.freeze(['requestOtp', 'verifyOtp', 'getSignupConfig', 'googleStart', 'googleSignIn', 'completeProfile', 'redeemSignupGrant', 'setPromos', 'getMyOrders', 'getMyRating', 'rateOrder', 'getMyFavorites', 'setFavorite', 'registerCustomerPushToken', 'unregisterCustomerPushToken', 'setCustomerPushPrefs', 'getCustomerPushPrefs', 'getMyProfile', 'useMyAddress', 'deleteMyAddress', 'editMyAddress', 'deleteAccount']);

  function createSignupApi(opts) {
    const o = opts || {};
    const E = o.endpoints || {};
    const T = o.timers || { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t) };
    const timeoutMs = Number.isFinite(o.timeoutMs) && o.timeoutMs > 0 ? o.timeoutMs : TIMEOUT_MS;
    // the forms' canonical wrapper (pselfupdate-wrapper-lint): the page loads sherpa-client.js first
    function sherpaFetch(u, o){ var S = root && root.SherpaClient; return (S && typeof S.fetch === 'function') ? S.fetch(u, o) : fetch(u, o); }
    const doFetch = typeof o.fetch === 'function' ? o.fetch : sherpaFetch;
    async function call(base, { method = 'POST', body = null, idToken = null, query = null, ms = timeoutMs } = {}) {
      if (!base) return { status: 0, json: null };
      const url = query ? `${base}?${query}` : base;   // a GET's query is built by the caller from fixed keys (getMyOrders)
      const headers = { 'Content-Type': 'application/json', ...(idToken ? { 'x-firebase-id-token': idToken } : {}) };
      // a GET carries no body; the member's token still rides its header (getMyOrders — never in the URL, NOTE-getMyOrders §1)
      const req = Promise.resolve().then(() => doFetch(url, method === 'GET' ? (idToken ? { method, headers: { 'x-firebase-id-token': idToken } } : { method }) : { method, headers, body: JSON.stringify(body) }))
        .then(async (r) => { let j = null; try { j = await r.json(); } catch (_) { j = null; } return { status: r.status, json: j && typeof j === 'object' ? j : null }; }, () => ({ status: 0, json: null }));
      return new Promise((res) => { const t = T.setTimeout(() => res({ status: 0, json: null }), ms); req.then((v) => { T.clearTimeout(t); res(v); }); });
    }
    const off = { ok: false, reason: 'offline' };
    // 3a e73a605a2: prefs carry their rev (setPrefs is a rev CAS — expected_rev; stale ⇒ 409 stale_prefs with the current prefs)
    const prefsOf = (p) => (p && typeof p === 'object' && typeof p.pedidos === 'boolean' && typeof p.promociones === 'boolean' && Number.isSafeInteger(p.rev) && p.rev >= 0 ? { pedidos: p.pedidos, promociones: p.promociones, rev: p.rev } : null);
    // register / setPrefs → { ok, prefs } | a reason (3a: the «Ofertas de Sherpa» switch IS the push-offers consent, server-recorded)
    const pushPrefsOut = (r) => { const j = r.json; if (r.status === 200 && j && j.ok === true && prefsOf(j.prefs)) return { ok: true, prefs: prefsOf(j.prefs) };
      return { ok: false, reason: r.status === 403 ? 'deleted' : reasonOf(r) }; };
    const reasonOf = (r) => (r.json && typeof r.json.reason === 'string' ? r.json.reason : r.status === 429 ? 'rate_limited' : r.status === 401 ? 'unauthenticated' : r.status === 0 || !r.json ? 'offline' : 'failed');
    const COMPLETION = new Set(['complete', 'needed', 'off']);
    const signedIn = (j) => ({ ok: true, token: j.token, isNew: j.is_new === true, name: typeof j.name === 'string' ? j.name : null,
      completion: COMPLETION.has(j.completion) ? j.completion : 'needed',   // an old server without the field ⇒ ask (never skip consent)
      profile: j.profile && typeof j.profile === 'object' ? { name: typeof j.profile.name === 'string' ? j.profile.name : null, email: typeof j.profile.email === 'string' ? j.profile.email : null,
        ...(typeof j.profile.promos === 'boolean' ? { promos: j.profile.promos } : {}) } : null });   // Codex G7 r1 #3: the stored consent (omitted when none is stored)

    // C-1 (PLAN-capp-C1-account-deletion r1 §3.2 + r3 §3.1; S-3's handler): POST deleteAccount, body {}, the token in its header only.
    // The POST's own bound is 25 s, above the function's 20 s, so a client timeout only fires after the server's own deadline. Mapped on
    // status + state only: 403 is NEVER «deleted»; anything unclear is 'unknown' (the caller then reads the status, never re-sends)
    const DEL_STATES = new Set(['deleted', 'requested']), STATUS_STATES = new Set(['deleted', 'requested', 'pending', 'active']);
    const DELETE_MS = 25000;
    return {
      CONTEXT,
      async deleteAccount({ idToken }) {
        const r = await call(E.deleteAccount, { body: {}, idToken, ms: DELETE_MS }), j = r.json;
        if (r.status === 200 && j && j.ok === true && DEL_STATES.has(j.state)) return { ok: true, state: j.state };
        if (r.status === 409 && j && j.reason === 'order_in_progress') return { ok: false, reason: 'order_in_progress' };
        return { ok: false, reason: r.status === 401 ? 'unauthenticated' : r.status === 403 ? 'forbidden' : 'unknown' };
      },
      // GET deleteAccount: the account's state — 'deleted' | 'requested' | 'pending' | 'active', else 'unknown'
      async deletionStatus({ idToken }) {
        const r = await call(E.deleteAccount, { method: 'GET', idToken }), j = r.json;
        return { state: r.status === 200 && j && j.ok === true && STATUS_STATES.has(j.state) ? j.state : 'unknown' };
      },
      async config() {
        if (!E.getSignupConfig) return off;
        const r = await call(`${E.getSignupConfig}${E.getSignupConfig.includes('?') ? '&' : '?'}context=${CONTEXT}`, { method: 'GET' });
        const j = r.json;
        if (r.status !== 200 || !j || j.ok !== true) return { ok: false, reason: reasonOf(r) };
        return { ok: true, termsUrl: j.terms_url || null, privacyUrl: j.privacy_url || null, legalReady: j.legal_ready === true,
          googleEnabled: j.google_enabled === true && typeof j.google_client_id === 'string' && !!j.google_client_id, googleClientId: j.google_client_id || null };
      },
      // always 200 {ok:true, cooldown:30} by design (no enumeration) — only the transport can fail
      async requestOtp({ phone, linkTicket, sessionId }) {
        const r = await call(E.requestOtp, { body: { phone, context: CONTEXT, ...(linkTicket ? { link_ticket: linkTicket, session_id: sessionId } : {}) } });
        return r.status === 200 && r.json && r.json.ok === true ? { ok: true, cooldown: Number.isFinite(r.json.cooldown) ? r.json.cooldown : 30 } : off;
      },
      async verifyOtp({ phone, code, linkTicket, sessionId }) {
        const r = await call(E.verifyOtp, { body: { phone, code, context: CONTEXT, ...(linkTicket ? { link_ticket: linkTicket, session_id: sessionId } : {}) } });
        const j = r.json;
        if (r.status === 200 && j && j.ok === true && typeof j.token === 'string' && j.token) return { ...signedIn(j), link: typeof j.link === 'string' ? j.link : null };
        if (r.status === 200 && j && j.ok === false) return { ok: false, reason: typeof j.reason === 'string' ? j.reason : 'code_invalid', retryInS: Number.isFinite(j.retry_in_s) ? j.retry_in_s : null };
        return { ok: false, reason: reasonOf(r) };
      },
      async googleStart({ sessionId }) {
        const r = await call(E.googleStart, { body: { context: CONTEXT, session_id: sessionId } });
        return r.status === 200 && r.json && r.json.ok === true && typeof r.json.nonce === 'string' ? { ok: true, nonce: r.json.nonce } : { ok: false, reason: reasonOf(r) };
      },
      async googleSignIn({ sessionId, idToken }) {
        const r = await call(E.googleSignIn, { body: { context: CONTEXT, session_id: sessionId, id_token: idToken } });
        const j = r.json;
        if (r.status === 200 && j && j.ok === true && j.linked === true && typeof j.token === 'string') return { ...signedIn(j), linked: true };
        if (r.status === 200 && j && j.ok === true && j.linked === false && typeof j.ticket === 'string') return { ok: true, linked: false, ticket: j.ticket, email: j.email || '', name: j.name || '' };
        return { ok: false, reason: reasonOf(r) };
      },
      async completeProfile({ idToken, email, name, promos }) {
        const r = await call(E.completeProfile, { idToken, body: { context: CONTEXT, email, accept_terms: true, promos: promos === true, name } });
        return r.status === 200 && r.json && r.json.ok === true ? { ok: true } : { ok: false, reason: reasonOf(r) };
      },
      // G7 (CONTRACT-capp-signup-platform-wire §6): the member's promotions choice — {context:'platform', value}, the member's ID token
      async setPromos({ idToken, value }) {
        const r = await call(E.setPromos, { idToken, body: { context: CONTEXT, value: value === true } });
        // the platform answer reads the committed value back ({ok:true, value}, contract §6) — adopted when present
        return r.status === 200 && r.json && r.json.ok === true ? { ok: true, ...(typeof r.json.value === 'boolean' ? { value: r.json.value } : {}) } : { ok: false, reason: reasonOf(r) };
      },
      // «Pedidos» (NOTE-getMyOrders, 3a, APPROVED): the member's own orders, newest first, paged by an opaque cursor. ONLY the contract's
      // Row whitelist is kept (a field the server never promised is dropped; a malformed row is dropped, never guessed)
      async getMyOrders({ idToken, limit, cursor } = {}) {
        if (!idToken) return { ok: false, reason: 'unauthenticated' };
        // an argument that is SUPPLIED must be valid — refused locally, never silently dropped into a first-page request (Codex r1)
        if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= 50)) return { ok: false, reason: 'bad_request' };
        if (cursor !== undefined && cursor !== null && !(typeof cursor === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(cursor))) return { ok: false, reason: 'bad_request' };
        const q = ['context=platform'];
        if (limit !== undefined) q.push(`limit=${limit}`);
        if (typeof cursor === 'string') q.push(`cursor=${cursor}`);
        const r = await call(E.getMyOrders, { method: 'GET', idToken, query: q.join('&') });
        const j = r.json;
        if (r.status !== 200 || !j || j.ok !== true || !Array.isArray(j.active) || !Array.isArray(j.past)) return { ok: false, reason: r.status === 403 ? 'deleted' : reasonOf(r) };
        return { ok: true, active: j.active.map(rowOf).filter(Boolean), past: j.past.map(rowOf).filter(Boolean), next_cursor: typeof j.next_cursor === 'string' && j.next_cursor ? j.next_cursor : null };
      },
      // C-DIR-1 (3a S-ADDR-1): the member's address book from getMyProfile — GET ?context=platform, the token in its header (never a URL
      // or a body); only the book survives (bookOf); a refusal is a failure, never a guessed book
      async getMyProfile({ idToken } = {}) {
        if (!idToken) return { ok: false, reason: 'unauthenticated' };
        const r = await call(E.getMyProfile, { method: 'GET', idToken, query: 'context=platform' });
        const j = r.json;
        if (r.status !== 200 || !j || j.ok !== true) return { ok: false, reason: r.status === 403 ? 'deleted' : reasonOf(r) };
        // C-1 (PLAN-capp-C1-account-deletion r1 §3.8): rewards_held — true only for true, false only for false, else unknown (null); the book's parse is unchanged
        return { ok: true, book: bookOf(j), rewardsHeld: j.rewards_held === true ? true : j.rewards_held === false ? false : null };
      },
      // C-DIR-1 (3a S-ADDR-2) + r3 (PLAN-3a-addr-rev @805a5015): «en uso» persisted as default_address through the SELECTION CAS —
      // POST ?context=platform, body EXACTLY { id, expected_rev, expected_default } (the pair this device last SAW from the server: a read
      // or its own 200, never a 409 body); a malformed body never leaves the device. 200 ⇒ the pick and its new revision; 409 ⇒ 'stale'
      // and NOTHING else of its body is trusted (owner 11-18: the caller re-reads); anything else ⇒ its reason
      async useMyAddress({ idToken, id, expected_rev, expected_default } = {}) {
        if (!(typeof id === 'string' && ADDR_ID_RE.test(id)) || !(Number.isSafeInteger(expected_rev) && expected_rev >= 0)
          || !(expected_default === null || (typeof expected_default === 'string' && ADDR_ID_RE.test(expected_default)))) return { ok: false, reason: 'bad_request' };
        if (!idToken) return { ok: false, reason: 'unauthenticated' };
        const r = await call(E.useMyAddress, { method: 'POST', idToken, query: 'context=platform', body: { id, expected_rev, expected_default } });
        const j = r.json;
        if (r.status === 200 && j && j.ok === true && j.default_address === id && Number.isSafeInteger(j.default_address_rev) && j.default_address_rev > expected_rev) return { ok: true, default_address: id, default_address_rev: j.default_address_rev };
        return { ok: false, reason: r.status === 409 ? 'stale' : r.status === 404 ? 'not_found' : r.status === 403 ? 'deleted' : reasonOf(r) };
      },
      // V-10 (PLAN-capp-v6-gaps-r4; 3a deleteMyAddress 6cf7bfe92): remove ONE saved address under useMyAddress's CAS — the same body shape
      // EXACTLY { id, expected_rev, expected_default } and the same pair rule (a read or its own 200, never a 409 body). 200 ⇒ the selection
      // after the delete: deleting the SELECTED entry clears it and bumps the rev in one write; any other entry leaves both untouched.
      // 409 ⇒ 'stale' and nothing else of its body is trusted (the caller re-reads getMyProfile)
      async deleteMyAddress({ idToken, id, expected_rev, expected_default } = {}) {
        if (!(typeof id === 'string' && ADDR_ID_RE.test(id)) || !(Number.isSafeInteger(expected_rev) && expected_rev >= 0)
          || !(expected_default === null || (typeof expected_default === 'string' && ADDR_ID_RE.test(expected_default)))) return { ok: false, reason: 'bad_request' };
        if (!idToken) return { ok: false, reason: 'unauthenticated' };
        const r = await call(E.deleteMyAddress, { method: 'POST', idToken, query: 'context=platform', body: { id, expected_rev, expected_default } });
        const j = r.json, wasSel = expected_default === id;
        const okBody = r.status === 200 && j && j.ok === true && Number.isSafeInteger(j.default_address_rev)
          && (wasSel ? j.default_address === null && j.default_address_rev > expected_rev : j.default_address === expected_default && j.default_address_rev === expected_rev);
        if (okBody) return { ok: true, default_address: j.default_address, default_address_rev: j.default_address_rev };
        return { ok: false, reason: r.status === 409 ? 'stale' : r.status === 404 ? 'not_found' : r.status === 403 ? 'deleted' : r.status === 200 ? 'failed' : reasonOf(r) };
      },
      // V-10 (3a editMyAddress 0d09c0357): edit ONE saved address under the same CAS — body EXACTLY { id, fields, expected_rev,
      // expected_default }; fields ⊂ { label 1–40, details 3–200 } ∪ the pin unit { detected 1–200, lat, lng } (all three or none), at
      // least one key — the server's own fieldsOk, so a malformed edit never leaves the device. 200 ⇒ the selection is unchanged and the rev
      // moves only when the edited entry IS the selection; 409 ⇒ 'stale' and nothing else of its body is trusted (the caller re-reads)
      async editMyAddress({ idToken, id, fields, expected_rev, expected_default } = {}) {
        if (!(typeof id === 'string' && ADDR_ID_RE.test(id)) || !(Number.isSafeInteger(expected_rev) && expected_rev >= 0)
          || !(expected_default === null || (typeof expected_default === 'string' && ADDR_ID_RE.test(expected_default))) || !editFieldsOk(fields)) return { ok: false, reason: 'bad_request' };
        if (!idToken) return { ok: false, reason: 'unauthenticated' };
        const r = await call(E.editMyAddress, { method: 'POST', idToken, query: 'context=platform', body: { id, fields, expected_rev, expected_default } });
        const j = r.json, want = expected_rev + (expected_default === id ? 1 : 0);
        if (r.status === 200 && j && j.ok === true && j.default_address === expected_default && j.default_address_rev === want) return { ok: true, default_address: expected_default, default_address_rev: want };
        return { ok: false, reason: r.status === 409 ? 'stale' : r.status === 404 ? 'not_found' : r.status === 403 ? 'deleted' : r.status === 200 ? 'failed' : reasonOf(r) };
      },
      // the RECEIPT detail mode (NOTE-getMyOrders-receipt, 3a 75eed212, APPROVED): ONE order of the member's own, ?order_id alone with the
      // same header auth; a uniform 404 for anything not hers ⇒ 'not_found'. Only the contract's receipt whitelist survives (receiptOf)
      async getReceipt({ idToken, orderId } = {}) {
        if (!idToken) return { ok: false, reason: 'unauthenticated' };
        if (!(typeof orderId === 'string' && ORDER_ID_RE.test(orderId))) return { ok: false, reason: 'bad_request' };
        const r = await call(E.getMyOrders, { method: 'GET', idToken, query: `context=platform&order_id=${orderId}` });
        const j = r.json, rc = r.status === 200 && j && j.ok === true ? receiptOf(j.receipt) : null;
        if (rc && rc.order_id === orderId) return { ok: true, receipt: rc };
        return { ok: false, reason: r.status === 404 ? 'not_found' : r.status === 403 ? 'deleted' : r.status === 200 ? 'failed' : reasonOf(r) };
      },
      // C-2 (PLAN §C-2; 3a's getMyRating 1958b8ed): the member's OWN rating of one order — GET ?order_id alone (the endpoint refuses any
      // other key), the token in its header. Only the contract's fields survive (myRatingOf); 403 is the ONE generic refusal
      async getMyRating({ idToken, orderId } = {}) {
        if (!idToken) return { ok: false, reason: 'unauthenticated' };
        if (!(typeof orderId === 'string' && ORDER_ID_RE.test(orderId))) return { ok: false, reason: 'bad_request' };
        const r = await call(E.getMyRating, { method: 'GET', idToken, query: `order_id=${orderId}` });
        const v = r.status === 200 && r.json && r.json.ok === true ? myRatingOf(r.json) : null;
        if (v) return { ok: true, ...v };
        return { ok: false, reason: r.status === 403 ? 'not_allowed' : r.status === 200 ? 'failed' : reasonOf(r) };
      },
      // C-2 (the S-A1 writer rateOrder, v2): ONLY the fields the customer set — a body the server would refuse is refused HERE (never sent)
      async rateOrder({ idToken, orderId, fields } = {}) {
        if (!idToken) return { ok: false, reason: 'unauthenticated' };
        if (!(typeof orderId === 'string' && ORDER_ID_RE.test(orderId)) || !rateFieldsOk(fields)) return { ok: false, reason: 'bad_request' };
        const r = await call(E.rateOrder, { body: { order_id: orderId, ...fields }, idToken });
        const j = r.json || {};
        if (r.status === 200 && j.ok === true) return { ok: true, dishesUnavailable: j.dishes === 'unavailable' };
        if (r.status === 409 && RATE_409.has(j.error)) return { ok: false, reason: j.error };
        if (r.status === 400 && j.error === 'dish_not_purchased') return { ok: false, reason: 'dish_not_purchased' };
        return { ok: false, reason: r.status === 403 ? 'not_allowed' : reasonOf(r) };
      },
      // C-1b (3a's member-reads (1), my-favorites.js @990cf8c4): the member's favorites (newest first, ≤ 50) + the restaurants they
      // recently ordered from — a GET ?context=platform, the token in its HEADER (rule 20). Field by field: a malformed entry is dropped
      async getMyFavorites({ idToken } = {}) {
        if (!idToken) return { ok: false, reason: 'unauthenticated' };
        const r = await call(E.getMyFavorites, { method: 'GET', idToken, query: 'context=platform' });
        const j = r.json;
        if (r.status !== 200 || !j || j.ok !== true || !Array.isArray(j.favorites) || !Array.isArray(j.recent)) return { ok: false, reason: r.status === 403 ? 'deleted' : reasonOf(r) };
        const favorites = j.favorites.filter((x) => typeof x === 'string' && RID_RE.test(x));
        const recent = j.recent.filter((x) => x && typeof x === 'object' && typeof x.rid === 'string' && RID_RE.test(x.rid) && Number.isSafeInteger(x.last_at) && x.last_at > 0).map((x) => ({ rid: x.rid, last_at: x.last_at }));
        return { ok: true, favorites, more: j.more === true, recent };
      },
      // ── PLAN-capp-push r1 §6b (3a's customer-push.js @615bda7c4): the member's push token + prefs. Every route ?context=platform, the
      // ID token in its HEADER (rule 20 — the FCM token only in a POST body, never a URL). prefs { pedidos, promociones } once per
      // person; limits are the server's ONE policy (HN minutes) — the client shows them, never enforces them ──
      // install_id (3a e73a605a2): this installation's stable id — a token held by another uid moves only for the SAME installation;
      // another installation's replay ⇒ 409 token_in_use. A register never rewrites prefs / consent (it only initializes them, rev 1)
      async pushRegister({ idToken, token, platform, app_build, install_id, pedidos, promociones } = {}) {
        if (!idToken) return { ok: false, reason: 'unauthenticated' };
        if (!(typeof token === 'string' && token && token.length <= 4096 && !/\s/.test(token)) || !['ios', 'android'].includes(platform) || !(typeof app_build === 'string' && /^[A-Za-z0-9._+-]{1,32}$/.test(app_build)) || !(typeof install_id === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(install_id)) || typeof pedidos !== 'boolean' || typeof promociones !== 'boolean') return { ok: false, reason: 'bad_request' };   // = 3a's vToken / vBuild / vInstall: never a request the server must refuse
        const r = await call(E.registerCustomerPushToken, { body: { token, platform, app_build, install_id, pedidos, promociones }, idToken, query: 'context=platform' });
        return pushPrefsOut(r);
      },
      async pushUnregister({ idToken, token } = {}) {
        if (!idToken) return { ok: false, reason: 'unauthenticated' };
        if (!(typeof token === 'string' && token)) return { ok: false, reason: 'bad_request' };
        const r = await call(E.unregisterCustomerPushToken, { body: { token }, idToken, query: 'context=platform' });
        return r.status === 200 && r.json && r.json.ok === true ? { ok: true } : { ok: false, reason: r.status === 403 ? 'deleted' : reasonOf(r) };
      },
      // expected_rev: the rev the switches were drawn from (0 = no prefs yet). 409 stale_prefs ⇒ the server's CURRENT prefs come back
      // (or null) — the caller re-applies the person's own change on them, never overwrites blindly
      async pushSetPrefs({ idToken, pedidos, promociones, expected_rev } = {}) {
        if (!idToken) return { ok: false, reason: 'unauthenticated' };
        if (typeof pedidos !== 'boolean' || typeof promociones !== 'boolean' || !Number.isSafeInteger(expected_rev) || expected_rev < 0) return { ok: false, reason: 'bad_request' };
        const r = await call(E.setCustomerPushPrefs, { body: { pedidos, promociones, expected_rev }, idToken, query: 'context=platform' });
        if (r.status === 409 && r.json && r.json.reason === 'stale_prefs') return { ok: false, reason: 'stale_prefs', prefs: prefsOf(r.json.prefs) };
        return pushPrefsOut(r);
      },
      async pushGetPrefs({ idToken } = {}) {
        if (!idToken) return { ok: false, reason: 'unauthenticated' };
        const r = await call(E.getCustomerPushPrefs, { method: 'GET', idToken, query: 'context=platform' });
        const j = r.json;
        if (r.status !== 200 || !j || j.ok !== true) return { ok: false, reason: r.status === 403 ? 'deleted' : reasonOf(r) };
        const prefs = j.prefs === null ? null : prefsOf(j.prefs);
        if (j.prefs !== null && !prefs) return { ok: false, reason: 'failed' };
        const L = j.limits, min = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 1439, cnt = (v) => Number.isSafeInteger(v) && v >= 0;
        const limits = L && cnt(L.promo_daily_max) && cnt(L.promo_weekly_max) && min(L.quiet_from) && min(L.quiet_to) ? { promo_daily_max: L.promo_daily_max, promo_weekly_max: L.promo_weekly_max, quiet_from: L.quiet_from, quiet_to: L.quiet_to } : null;
        return { ok: true, prefs, limits };
      },
      // the heart: { rid, on } — idempotent; 409 too_many (the cap) / 404 unknown_restaurant / 403 deleted are reasons
      async setFavorite({ idToken, rid, on } = {}) {
        if (!idToken) return { ok: false, reason: 'unauthenticated' };
        if (!(typeof rid === 'string' && RID_RE.test(rid)) || typeof on !== 'boolean') return { ok: false, reason: 'bad_request' };
        const r = await call(E.setFavorite, { body: { context: 'platform', rid, on }, idToken });
        const j = r.json || {};
        if (r.status === 200 && j.ok === true && typeof j.on === 'boolean') return { ok: true, on: j.on };
        if (r.status === 409 && j.reason === 'too_many') return { ok: false, reason: 'too_many' };
        if (r.status === 404 && j.reason === 'unknown_restaurant') return { ok: false, reason: 'unknown_restaurant' };
        return { ok: false, reason: r.status === 403 ? 'deleted' : reasonOf(r) };
      },
      // G3 (PLAN-capp-multitab-gate-r7): the redemption names WHO is redeeming — EXACTLY ONE of the admitted member's ID token (the
      // header the signup endpoints take) or as_guest (a tab settled as a guest). Neither or both ⇒ nothing is sent
      async redeemSignupGrant({ grant, email, name, promos, idToken, asGuest }) {
        const member = typeof idToken === 'string' && !!idToken, guest = asGuest === true;
        if (member === guest) return { ok: false, reason: 'bad_request' };
        const r = await call(E.redeemSignupGrant, { ...(member ? { idToken } : {}), body: { grant, context: CONTEXT, email, name, accept_terms: true, promos: promos === true, ...(guest ? { as_guest: true } : {}) } });
        const j = r.json;
        if (r.status === 200 && j && j.ok === true && typeof j.token === 'string') return signedIn({ ...j, completion: 'complete' });
        return { ok: false, reason: reasonOf(r) };
      },
    };
  }

  // C-DIR-1: the address book, field by field — the RULES' own shape (3a's address-book.js: id a_[a-f0-9]{6,32}, label 1–40, detected
  // 1–200, details ≤ 200, lat / lng ranged), in the server's order (newest use first), at most 20; a malformed entry is DROPPED (never
  // repaired); default_address only when it names a kept entry, else null. Owner-only PII: nothing here is logged
  const ADDR_ID_RE = /^a_[a-f0-9]{6,32}$/, BOOK_MAX = 20;
  // V-10: the edit's field set — 3a's fieldsOk (my-address.js), byte-for-byte in meaning: only these keys, the bounds, the pin unit whole
  const EDIT_KEYS = ['label', 'details', 'detected', 'lat', 'lng'];
  const strIn = (v, a, b) => typeof v === 'string' && v.length >= a && v.length <= b, numIn = (v, a, b) => typeof v === 'number' && Number.isFinite(v) && v >= a && v <= b;
  function editFieldsOk(f) {
    if (!f || typeof f !== 'object' || Array.isArray(f)) return false;
    const ks = Object.keys(f), pin = ['detected', 'lat', 'lng'].filter((k) => k in f).length;
    if (!ks.length || ks.some((k) => !EDIT_KEYS.includes(k))) return false;
    if ('label' in f && !strIn(f.label, 1, 40)) return false;
    if ('details' in f && !strIn(f.details, 3, 200)) return false;
    return !pin || (strIn(f.detected, 1, 200) && numIn(f.lat, -90, 90) && numIn(f.lng, -180, 180));
  }
  const strLen = (v, lo, hi) => typeof v === 'string' && v.length >= lo && v.length <= hi;
  const inRange = (v, lim) => typeof v === 'number' && Number.isFinite(v) && v >= -lim && v <= lim;
  function bookOf(j) {
    const addresses = (Array.isArray(j && j.addresses) ? j.addresses : [])
      .filter((a) => a && typeof a === 'object' && typeof a.id === 'string' && ADDR_ID_RE.test(a.id) && strLen(a.label, 1, 40) && strLen(a.detected, 1, 200) && strLen(a.details, 0, 200) && inRange(a.lat, 90) && inRange(a.lng, 180))
      .slice(0, BOOK_MAX).map((a) => ({ id: a.id, label: a.label, detected: a.detected, details: a.details, lat: a.lat, lng: a.lng }));
    const d = j && typeof j.default_address === 'string' && addresses.some((a) => a.id === j.default_address) ? j.default_address : null;
    // r3 (PLAN-3a-addr-rev): the selection's revision — always served; absent / malformed ⇒ null (the caller treats that book as no book)
    const rev = j && Number.isSafeInteger(j.default_address_rev) && j.default_address_rev >= 0 ? j.default_address_rev : null;
    return { addresses, default_address: d, default_address_rev: rev };
  }
  // the contract's Row (NOTE-getMyOrders §3), field by field — nothing else survives
  const ORDER_ID_RE = /^[A-Za-z0-9_-]{4,64}$/, RID_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;
  // the reorder price snapshot (C-3r; PLAN-3a-capp-member-reads R2.7 / R3.2): RECEIPT-ONLY (the list row never carries it). S-D's v1
  // { v:1, lines:[{ unit_cents, line_cents }] } or (4)'s v2 — each line ALSO `extras: [{ k, c }]` (k = the recipe option key VERBATIM, a
  // value never a key; c = the committed per-unit cents; ABSENT = no extras, RTDB drops an empty array). snapShape checks the snapshot
  // alone (the receipt has no items); snapshotOf also requires it ALIGNED 1:1 with the row's items. Anything else (another version, a
  // non-integer, a negative, extras not an entry array) ⇒ null — the reorder then shows live prices without a historical note
  const cents0 = (v) => Number.isSafeInteger(v) && v >= 0;
  function snapShape(ps) {
    if (!ps || typeof ps !== 'object' || (ps.v !== 1 && ps.v !== 2) || !Array.isArray(ps.lines) || !ps.lines.length) return null;
    const lines = [];
    for (const l of ps.lines) {
      if (!l || typeof l !== 'object' || !cents0(l.unit_cents) || !cents0(l.line_cents)) return null;
      if (ps.v === 1 || l.extras === undefined) { lines.push({ unit_cents: l.unit_cents, line_cents: l.line_cents }); continue; }
      if (!Array.isArray(l.extras) || !l.extras.every((e) => e && typeof e === 'object' && typeof e.k === 'string' && e.k && cents0(e.c))) return null;
      lines.push({ unit_cents: l.unit_cents, line_cents: l.line_cents, extras: l.extras.map((e) => ({ k: e.k, c: e.c })) });
    }
    return { v: ps.v, lines };
  }
  function snapshotOf(ps, items) {
    const s = snapShape(ps);
    return s && Array.isArray(items) && s.lines.length === items.length ? s : null;
  }
  function rowOf(x) {
    if (!x || typeof x !== 'object' || typeof x.order_id !== 'string' || !ORDER_ID_RE.test(x.order_id) || !Number.isFinite(x.ts) || typeof x.restaurant !== 'string' || !RID_RE.test(x.restaurant)) return null;
    return { order_id: x.order_id, ts: x.ts, total: Number.isFinite(x.total) ? x.total : null, order_type: x.order_type === 'pickup' ? 'pickup' : x.order_type === 'delivery' ? 'delivery' : null,
      restaurant: x.restaurant, status: typeof x.status === 'string' ? x.status : null, items_text: typeof x.items_text === 'string' ? x.items_text : null, items: Array.isArray(x.items) ? x.items : [],
      ...(typeof x.recipe_format === 'string' ? { recipe_format: x.recipe_format } : {}),
      ...(Number.isInteger(x.display_number) && x.display_number > 0 ? { display_number: x.display_number } : {}),   // advisor 11-01: 3a adds it to the whitelist
      // C-2 rider name (3a (5) 5c): the rider's FIRST name, snapshotted at delivery — the server's normFirstName already holds it to one
      // first name (≤ 24, letters first); the client keeps only a bounded string and renders it escaped. Absent / anything else ⇒ dropped
      ...(typeof x.driver_first_name === 'string' && x.driver_first_name.trim() && x.driver_first_name.length <= 24 ? { driver_first_name: x.driver_first_name.trim() } : {}),
      // the row's tender (owner 12-14 cash-cancel rule; 3a resolves it ONLY for a cancelled row): 'cash' | 'card', anything else ⇒ absent (unknown)
      ...(x.tender_method === 'cash' || x.tender_method === 'card' ? { tender_method: x.tender_method } : {}) };
  }
  // the contract's receipt (NOTE-getMyOrders-receipt §3), field by field: lines only when EVERY line is well-formed (else null ⇒ the
  // items_text lines), totals = the present integer keys only (never 0-filled), the tender as cash / card with no digits, the address
  // for a delivery only — anything else the server might add never survives
  const isInt = (v) => Number.isSafeInteger(v), str = (v) => (typeof v === 'string' ? v : null);
  const TOTAL_KEYS = ['subtotal_cents', 'tax_cents', 'delivery_cents', 'promo_discount_cents', 'tip_cents', 'total_cents'];
  function receiptOf(x) {
    if (!x || typeof x !== 'object' || typeof x.order_id !== 'string' || !ORDER_ID_RE.test(x.order_id) || typeof x.restaurant !== 'string' || !RID_RE.test(x.restaurant)) return null;
    const type = x.order_type === 'pickup' ? 'pickup' : x.order_type === 'delivery' ? 'delivery' : null;
    const lines = Array.isArray(x.lines) && x.lines.length && x.lines.every((l) => l && typeof l === 'object' && isInt(l.qty) && l.qty >= 1 && typeof l.description === 'string' && isInt(l.line_cents))
      ? x.lines.map((l) => ({ qty: l.qty, description: l.description, line_cents: l.line_cents })) : null;
    const totals = {}; const t = x.totals && typeof x.totals === 'object' ? x.totals : {}; for (const k of TOTAL_KEYS) if (isInt(t[k])) totals[k] = t[k];
    const tn = x.tender && typeof x.tender === 'object' ? x.tender : {}, method = tn.method === 'cash' || tn.method === 'card' ? tn.method : null;
    const a = type === 'delivery' && x.address && typeof x.address === 'object' ? x.address : null;
    return { order_id: x.order_id, ...(Number.isInteger(x.display_number) && x.display_number > 0 ? { display_number: x.display_number } : {}),
      ts: Number.isFinite(x.ts) ? x.ts : null, restaurant: x.restaurant, order_type: type, status: str(x.status), lines, items_text: str(x.items_text), totals,
      tender: { method, ...(method === 'cash' && isInt(tn.cash_tendered_cents) ? { cash_tendered_cents: tn.cash_tendered_cents } : {}) },
      ...(a ? { address: { detected: str(a.detected), details: str(a.details), area: str(a.area) } } : {}),
      ...(snapShape(x.price_snapshot) ? { price_snapshot: snapShape(x.price_snapshot) } : {}),   // C-3r v2: the reorder's snapshot (receipt-only)
      // V-3 (b) (3a fb308456f): the tracking token of the caller's OWN live order, for its cross-device tracker — a string only, never
      // stored; the shell checks it with the ONE token rule (CappOrder.TOKEN_RE) before any use
      ...(typeof x.track_token === 'string' && x.track_token.length <= 128 ? { track_token: x.track_token } : {}) };
  }
  // C-2: getMyRating's 200 body, field by field (the S-A(d) contract) — a malformed body is a failure, never a guess
  const ts = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
  const thumbOk = (v) => v === 1 || v === -1;
  // the SERVER's dish-id rule, mirrored (Codex C-2 r1 #3): rating-v2.dishIdOk = catalog/identity-registry.validIdShape ∧ ¬RTDB_KEY_UNSAFE
  // — a copy guarded against the server's own rule (capp-signup.test «C-2 r2 dish ids»); capp-rate uses THIS one
  const RTDB_KEY_UNSAFE = /[.$#[\]/\u0000-\u001f\u007f]/;
  const dishIdOk = (id) => typeof id === 'string' && id.length > 0 && id.length <= 200 && id.indexOf('/') === -1 && id !== '.' && id !== '..' && !/^__.*__$/.test(id) && !RTDB_KEY_UNSAFE.test(id);
  const COMMENT_MAX = 500, DISHES_MAX = 30;
  const RATE_409 = new Set(['window_closed', 'not_fulfilled', 'not_rated']);
  function myRatingOf(j) {
    if (typeof j.can_rate !== 'boolean') return null;
    const until = j.editable_until === null ? null : ts(j.editable_until);
    if (j.editable_until !== null && until === null) return null;
    let rating = null;
    if (j.rating !== null) {
      const x = j.rating; if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
      const store = x.store === null ? null : Number.isInteger(x.store) && x.store >= 1 && x.store <= 5 ? x.store : undefined;
      const d = x.dishes; if (!d || typeof d !== 'object' || Array.isArray(d) || Object.entries(d).some(([k, v]) => !dishIdOk(k) || !thumbOk(v))) return null;
      if (store === undefined || !(x.delivery === null || thumbOk(x.delivery)) || !(x.legacy_thumb === null || thumbOk(x.legacy_thumb))) return null;
      if (!(x.comment === null || (typeof x.comment === 'string' && x.comment.length <= COMMENT_MAX))) return null;
      rating = { store, dishes: { ...d }, delivery: x.delivery, comment: x.comment, legacyThumb: x.legacy_thumb, ratedAt: ts(x.rated_at), editedAt: ts(x.edited_at) };
    }
    return { rating, canRate: j.can_rate, editableUntil: until };
  }
  // the writer's parseRequest, mirrored: at least one of store / dishes / delivery / comment, each in its shape
  function rateFieldsOk(f) {
    if (!f || typeof f !== 'object' || Array.isArray(f)) return false;
    const keys = Object.keys(f); if (!keys.length || keys.some((k) => !['store', 'dishes', 'delivery', 'comment'].includes(k))) return false;
    if ('store' in f && !(f.store === null || (Number.isInteger(f.store) && f.store >= 1 && f.store <= 5))) return false;
    if ('delivery' in f && !(f.delivery === null || thumbOk(f.delivery))) return false;
    if ('comment' in f && !(f.comment === null || (typeof f.comment === 'string' && f.comment.length <= COMMENT_MAX))) return false;
    if ('dishes' in f) { const d = f.dishes; if (!d || typeof d !== 'object' || Array.isArray(d)) return false; const ids = Object.keys(d); if (ids.length > DISHES_MAX || ids.some((k) => !dishIdOk(k) || !thumbOk(d[k]))) return false; }
    return true;
  }
  return { createSignupApi, CONTEXT, TIMEOUT_MS, ENDPOINTS, rowOf, receiptOf, snapshotOf, bookOf, myRatingOf, dishIdOk, RTDB_KEY_UNSAFE, editFieldsOk };
});
