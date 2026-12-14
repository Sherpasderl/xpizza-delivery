// Customer app — THE ONE HOST of the multi-store shell, for the WEB site and the NATIVE app alike (PLAN-capp-desktop-website r2
// D-1; was the native shell's bootstrap, PLAN-capp-native-shell §1.2 / N2). The packaged shell (platform/native/package-capp.js,
// --target web | native: shell.html published AS index.html) loads the SAME customer-app modules, a generated CAPP_RUNTIME (the
// platform orders deployment's `runtime` block from platform/sites.json + the build's flags + its mode), then this file. It
// builds the shell's transports and runtime from that DATA and calls CappShellUI.mount(document, opts). Brand-agnostic (no
// restaurant id, name or host in this file — guarded). The web and native builds differ only in their stamp (deployment id,
// env) and runtime.mode; native-only behaviour (Preferences, the store-update UX) keys on runtime.mode === 'native'.
//
// boot(doc, opts) → the CappShellUI instance (or null with no / an invalid runtime)
//   opts.runtime  { mode: 'web' | 'native', functions_base, menu_endpoint, availability_base, intake_key, maps_key, firebase,
//                   directory_endpoint?, sdk_base, flags: { signup?, intlPhone?, guestCardOnly?, schedulingLive?, ratings?, sdkPay? } }   absent flag ⇒ dark
//   opts.fetch, opts.importModule (the dynamic import; tests inject), opts.CappShellUI, opts.CappSignupApi, and every other
//   CappShellUI.mount option (storage, now, timers, win, uiOpts, onEvent) passed through unchanged
// Transports (the CappShellUI contract):
//   fetchDirectory(etag)       the directory endpoint, If-None-Match ⇒ { status, body?, etag? }; none configured ⇒ { status: 0 }
//                              (the shell's drawn directory failure) — the endpoint is not wired yet (5f)
//   fetchEnvelope(rid, etag)   getPublicMenu's /menu/<rid> (the rid in the PATH), If-None-Match ⇒ { status, body?, etag? }
//   readAvailability(rid, menu) the RTDB restaurants/<rid>/item_availability node (no-store) mapped by CappAvailability onto the
//                              menu's dish keys via the envelope's availability identity (menu.availIdentity, 5f marker 1d.3) and
//                              the synced avail-key.js + availability-reducer.js — the forms' decision. An envelope WITHOUT the
//                              identity (older), a failed read or an unreadable body ⇒ null = FAIL-OPEN (every dish available;
//                              the server refuses a sold dish at intake). Never a guessed identity.
//   loadSdk()                  the BUNDLED Firebase SDK (platform/native/vendor, sha-pinned) — never gstatic at runtime
// auth: not passed — under runtime.signup the shell creates its own CappAuthState (capp-shell-ui startAuth); without it, the
// shell's documented unresolved state (never assumed guest).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    root.CappBoot = api;
    // the opening animation «wake» (OWNER 11-01): the INSTALLED app only — started BEFORE the mount, so a READY during it is heard
    if (root.CAPP_RUNTIME && root.document && root.CAPP_RUNTIME.mode === 'native' && root.CappSplash) { try { root.CappSplash.start({ doc: root.document, win: root }); } catch (_) {} }
    if (root.CAPP_RUNTIME && root.document) root.CappBoot.instance = api.boot(root.document, { runtime: root.CAPP_RUNTIME });
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // the order endpoints the app calls (capp-api.js's E.*) — capp-boot.test.mjs pins this list EQUAL to capp-api's
  const MODES = Object.freeze(['web', 'native']);
  const ORDER_ENDPOINTS = Object.freeze(['quoteOrder', 'createOrder', 'chargeOnlineOrder', 'paymentStatus', 'requestCheckoutCode', 'verifyCheckoutCode', 'getMyLastTip']);   // getMyLastTip: rule 20 (3a, the header token)
  // S2 (sdkPay): the checkout endpoints (CONTRACT-sdk-checkout r3) D4 serves. D4 F4 (PLAN r12 §1.1 / §1.2): the adjustment consent
  // (getPayAdjust / respondPayAdjust) and the 3DS continuation (continueSdkPayment) were dropped — never served, so never in the runtime
  // (capp-shell-ui's consent block stays, inert: payEp() is null without them)
  const SDK_ENDPOINTS = Object.freeze(['placeSdkOrder', 'placeSdkStatus', 'cancelSdkPending', 'listCards', 'removeCard', 'sdkPayStatus', 'recoverOrderAccess']);
  // C-3 (PLAN-capp-C3-card-removal-r2 §3.3): the saved-cards screen's own endpoints — independent of sdkPay; members only (sign-in)
  const CARDS_ENDPOINTS = Object.freeze(['listCards', 'removeCard']);
  const g = typeof self !== 'undefined' ? self : {};
  const pick = (o, name) => o[name] || g[name];
  const avail = (o) => { const A = pick(o, 'CappAvailability'), R = pick(o, 'availabilityReducer'), K = pick(o, 'availKey');
    return A && R && typeof K === 'function' ? A.createAvailability({ availKey: K, decide: R.decide }) : null; };

  const STORE = Object.freeze({ ios: { host: 'apps.apple.com', name: 'App Store' }, android: { host: 'play.google.com', name: 'Google Play' } });
  function platformOf() { try { const C = g.Capacitor, p = C && typeof C.getPlatform === 'function' ? C.getPlatform() : null; return STORE[p] ? p : null; } catch (_) { return null; } }
  function storeFor(rt, plat = platformOf()) {
    if (rt.mode !== 'native' || !plat || !rt.store_urls || typeof rt.store_urls !== 'object') return null;
    const u = rt.store_urls[plat]; let ok = false; try { const x = new URL(u); ok = x.protocol === 'https:' && x.hostname === STORE[plat].host; } catch (_) { ok = false; }
    return ok ? { name: STORE[plat].name, url: u } : null;
  }
  function runtimeFor(rt, CappSignupApi) {
    const base = rt.functions_base, f = rt.flags || {};
    const url = (name) => `${base}/${name}`;
    return {
      endpoints: Object.fromEntries(ORDER_ENDPOINTS.map((n) => [n, url(n)])),
      orderPrivate: url('getOrderPrivate'),   // §P (5f's owner-checked, no-store read): the SHELL's, never capp-api's (N2: the endpoint list is capp-api's own)
      intakeKey: rt.intake_key, mapsKey: rt.maps_key || undefined,
      ...(rt.mode === 'native' ? { native: true } : {}),   // the INSTALLED app (store-update state 4: a build change on this device)
      // «Pedido recibido»: the public tracking reads (order number) on the RTDB base; the per-context tracker links; the help WhatsApp
      ...(typeof rt.availability_base === 'string' && rt.availability_base ? { rtdbBase: rt.availability_base } : {}),
      ...(rt.track_bases && typeof rt.track_bases === 'object' && !Array.isArray(rt.track_bases) ? { trackBases: Object.fromEntries(Object.entries(rt.track_bases).filter(([, v]) => typeof v === 'string' && /^https:\/\/[a-z0-9.-]+$/.test(v))) } : {}),
      ...(typeof rt.support_whatsapp === 'string' && /^\+[1-9]\d{7,14}$/.test(rt.support_whatsapp) ? { supportWhatsapp: rt.support_whatsapp.slice(1) } : {}),
      // the native store-update (MOCKUP-capp-native-store-update): the INSTALLED app's own store, from runtime.store_urls by its
      // platform — absent (web, no listing yet, an unknown platform) ⇒ no store sheet (today's shared notice stays)
      ...(storeFor(rt) ? { store: storeFor(rt) } : {}),
      ...(f.schedulingLive === true ? { schedulingLive: true } : {}),
      ...(f.intlPhone === true ? { intlPhone: true } : {}),
      ...(f.guestCardOnly === true ? { guestCardOnly: true } : {}),
      ...(f.ratings === true ? { ratings: true } : {}),
      ...(f.push === true && rt.mode === 'native' ? { push: true } : {}),   // PLAN-capp-push r1: the client core (capp-push.js) — NATIVE only, dark until the mockup + 3a's callables   // C-2: the rating sheet + its entries (dark until the rating server is live)
      // S2: the in-app card screens + their endpoints (CONTRACT-sdk-customer §3 + CONTRACT-sdk-checkout r3; dark until D4 is live)
      ...(f.sdkPay === true ? { sdkPay: { endpoints: Object.fromEntries(SDK_ENDPOINTS.map((n) => [n, url(n)])) } } : {}),
      ...(f.signup === true ? { signup: { firebase: rt.firebase, endpoints: Object.fromEntries(CappSignupApi.ENDPOINTS.map((n) => [n, url(n)])) } } : {}),
      ...(f.cards === true && f.signup === true ? { cards: { endpoints: Object.fromEntries(CARDS_ENDPOINTS.map((n) => [n, url(n)])) } } : {}),   // dark: package-capp's CARDS_GATE
      ...(f.accountDelete === true && f.signup === true ? { accountDelete: true } : {}),   // C-1 «Eliminar mi cuenta» (members only; its endpoint rides runtime.signup) — dark: package-capp's ACCOUNT_DELETE_GATE
      // the checkout arrival window (owner 12-13): 2f's quotePromise on the ONE functions host — dark: package-capp's PROMISE_GATE
      ...(f.promiseWindow === true ? { promiseWindow: { endpoint: url('quotePromise') } } : {}),
    };
  }

  // one conditional GET ⇒ the transport shape; any throw ⇒ status 0 (network failure)
  async function conditional(fetchFn, href, etag) {
    try {
      const res = await fetchFn(href, { method: 'GET', cache: 'no-store', headers: etag ? { 'If-None-Match': etag } : {} });
      const tag = res.headers && typeof res.headers.get === 'function' ? res.headers.get('ETag') : null;
      if (res.status === 304) return { status: 304, etag: tag || etag || undefined };
      if (res.status !== 200) return { status: res.status };
      let body; try { body = await res.json(); } catch (_) { return { status: 0 }; }
      return { status: 200, body, ...(tag ? { etag: tag } : {}) };
    } catch (_) { return { status: 0 }; }
  }

  // C-8 Part A (BUILD-capp-C8-r4 §3A + advisor 12-11): the server clock's OWN read of the directory — UNCONDITIONAL (a 304 has no body,
  // so no clock), cache 'no-store' (never the HTTP cache, so nothing is replayed). No header is read (Codex #801: cross-origin, only
  // ETag is exposed — an Age header would be unreadable); a stale relay is bounded by capp-clock's round-trip window
  async function clockRead(fetchFn, href) {
    try {
      const res = await fetchFn(href, { method: 'GET', cache: 'no-store' });
      if (res.status !== 200) return { status: res.status };
      let body; try { body = await res.json(); } catch (_) { return { status: 0 }; }
      return { status: 200, body };
    } catch (_) { return { status: 0 }; }
  }

  function boot(doc, opts) {
    const o = opts || {}, rt = o.runtime;
    if (!rt || typeof rt.functions_base !== 'string' || !rt.functions_base || !MODES.includes(rt.mode)) return null;   // never a guessed mode
    const CappShellUI = pick(o, 'CappShellUI'), CappSignupApi = pick(o, 'CappSignupApi');
    const fetchFn = o.fetch || (typeof fetch === 'function' ? fetch.bind(g) : null);
    const importModule = o.importModule || ((p) => import(p));
    const sdk = String(rt.sdk_base || '');
    const { runtime: _r, fetch: _f, importModule: _i, CappShellUI: _c, CappSignupApi: _s, CappAvailability: _a, availabilityReducer: _ar, availKey: _ak, ...pass } = o;
    const mapper = avail(o);
    return CappShellUI.mount(doc, {
      ...pass,
      // the shell's events: «Abrir Ajustes» (MOCKUP-capp-push r1 F2c; Codex r1 P2-9) opens THIS app's settings through the first-party
      // AppSettings plugin (the native package's; absent on the web ⇒ nothing, never a throw); every event still reaches the host's own
      onEvent: (n, d) => {
        if (n === 'open-os-settings') { try { const W = o.win || g, P = W.Capacitor && W.Capacitor.Plugins ? W.Capacitor.Plugins.AppSettings : null; if (P && typeof P.open === 'function') Promise.resolve(P.open()).catch(() => {}); } catch (_) {} }
        if (typeof pass.onEvent === 'function') pass.onEvent(n, d);
      },
      runtime: runtimeFor(rt, CappSignupApi),
      // D-4a Phase 1: the WEBSITE reflects / hydrates URLs; the native shell keeps today's navigation exactly (mode native ⇒ off)
      ...(rt.mode === 'web' ? { routing: true } : {}),
      fetchDirectory: (etag) => (typeof rt.directory_endpoint === 'string' && rt.directory_endpoint
        ? conditional(fetchFn, `${rt.functions_base}/${rt.directory_endpoint}`, etag) : Promise.resolve({ status: 0 })),
      fetchClock: () => (typeof rt.directory_endpoint === 'string' && rt.directory_endpoint
        ? clockRead(fetchFn, `${rt.functions_base}/${rt.directory_endpoint}`) : Promise.resolve({ status: 0 })),
      fetchEnvelope: (rid, etag) => conditional(fetchFn, `${rt.functions_base}/${rt.menu_endpoint}/menu/${encodeURIComponent(rid)}`, etag),
      readAvailability: async (rid, menu) => {
        if (!mapper || !menu || !menu.availIdentity || typeof rid !== 'string' || !rid) return null;   // no identity ⇒ fail-open, no read
        mapper.observe(menu);   // the key history BEFORE the read, every time (a failed read still records it — the forms' rule)
        try {
          const res = await fetchFn(`${rt.availability_base}/restaurants/${encodeURIComponent(rid)}/item_availability.json`, { method: 'GET', cache: 'no-store' });
          if (!res || res.status !== 200) return null;
          return mapper.soldKeys(menu, await res.json());
        } catch (_) { return null; }
      },
      readPublic: (href, init) => fetchFn(href, { method: 'GET', cache: 'no-store', ...(init && init.signal ? { signal: init.signal } : {}) }),   // the public tracking reads; Codex #496: a caller's abort signal reaches the fetch (and so its body)
      loadSdk: () => Promise.all([importModule(`${sdk}firebase-app.js`), importModule(`${sdk}firebase-auth.js`)])
        .then(([app, authMod]) => ({ initializeApp: app.initializeApp, authMod })),
    });
  }

  return { boot, runtimeFor, storeFor, ORDER_ENDPOINTS, SDK_ENDPOINTS, MODES };
});
