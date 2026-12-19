// Customer app S7a-2 (PLAN-capp-S7a r1-r3.4, APPROVED; MOCKUP-capp-S7a-states APPROVED 2026-10-27) — the multi-store SHELL host:
// Inicio, Buscar and store entry over the directory (capp-directory), the ONE shared menu cache (capp-menu-cache), store-entry
// eligibility (capp-eligibility), the shell navigation (capp-shell-nav) and the store mount (capp-ui, configured by capp-shell's
// configFor). Brand-agnostic (no restaurant id or name in this file — guarded). DARK: only the undeployed shell.html loads it.
//
// mount(doc, opts)
//   opts.fetchDirectory(etag|null) → Promise<{ status, body?, etag? }>       the directory transport (status 0 = network failure)
//   opts.fetchEnvelope(rid, etag|null) → Promise<{ status, body?, etag? }>   getPublicMenu
//   opts.readAvailability(rid, menu) → Promise<iterable of sold dish keys | null>   the live availability read (null = failed ⇒
//        FAIL-OPEN: every dish available, exactly as the forms' loadAvailability; the server refuses at intake)
//   opts.runtime { endpoints, intakeKey, mapsKey }   the app deployment's transport (configFor's runtime)
//   opts.auth  a CappAuthState instance (absent ⇒ unresolved — never assumed guest)
//   runtime.schedulingLive  S4's ONE switch (frame 3 B's second sentence, «Programar pedido», and the store's scheduling via
//                           configFor); absent ⇒ off. Replaces the former opts.schedulingLive (one source)
//   opts.storage, opts.now (ms), opts.timers, opts.win, opts.uiOpts (passed through to CappUI.mount: apiOpts, geolocation, …)
//   opts.onEvent(name, detail)  the controls whose screens land in later slices ('tab' orders / account, 'addr', 'loc-on')
//
// Paint is never awaited (r3.3-F6): the stored directory and stored menus paint at once as PRESENTATION; every read runs after.
// A store row enters ONLY while its eligibility is verified (< 60 s) AND its menu body is in hand; otherwise the tap is HELD (the
// drawn pressed state) and opens the moment both are true — a tombstone releases it, a failed directory shows frame 7.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CappShellUI = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DIR_EVERY_MS = 60 * 1000, AVAIL_EVERY_MS = 30 * 1000, MENU_LRU = 8, RECENT_MAX = 5;
  const MENU_KEY = (rid) => `capp:menu:${rid}`, AVAIL_KEY = (rid) => `capp:avail:${rid}`, LRU_KEY = 'capp:menu:lru', RECENT_KEY = 'capp:recent', LOC_KEY = 'capp:guest_loc';
  const g = typeof self !== 'undefined' ? self : {};
  // r3 (owner 11-19, Codex #173 → rule 36: wipe + restart): the device data of whoever holds the app. MEMBER_REC = the UNKEYED records
  // (no uid in them); UID_REC = the per-uid ones (the uid in the key); the profile cache and the completion mark carry it in the value.
  // OWNER_KEY stamps whose the unkeyed records are: 'guest' or 'u:{uid}'
  const OWNER_KEY = 'capp:member_owner', COMPLETE_KEY = 'capp:member_complete', SNAPSHOT_KEY = 'sherpa_reload_snapshot';
  const MEMBER_REC = /^capp:(?:active_order|pin:[A-Za-z0-9_-]{1,64}|guest_orders|rate_nudge|rate_done|return|guest_loc|recent|store_handoff|[^:]+:(?:pending_place|pending_pay|placed|cart|sent_order))$/;   // V-3 (c): guest_orders, the guest's own list
  const UID_REC = /^capp:(?:addr|fav):(.+)$/;
  const pick = (opts, name, file) => opts[name] || g[name] || (typeof require === 'function' ? require(file) : null);

  function mount(doc, opts) {
    const o = opts || {};
    const CappDirectory = pick(o, 'CappDirectory', './capp-directory.js'), CappEligibility = pick(o, 'CappEligibility', './capp-eligibility.js');
    let CappSplash = null; try { CappSplash = pick(o, 'CappSplash', './capp-splash.js'); } catch (_) { CappSplash = null; }   // the native package only
    const CappMenuCache = pick(o, 'CappMenuCache', './capp-menu-cache.js'), CappMenu = pick(o, 'CappMenu', './capp-menu.js');
    const CappUI = pick(o, 'CappUI', './capp-ui.js'), CappShell = pick(o, 'CappShell', './capp-shell.js');
    const CappClock = pick(o, 'CappClock', './capp-clock.js');   // C-8 Part A: the ONE server clock («Cierra en N min»)
    const CappShellNav = pick(o, 'CappShellNav', './capp-shell-nav.js'), CappHome = pick(o, 'CappHome', './capp-home.js');
    const logoOff = CappHome.logoFallback(doc);   // SBS asm9 D6: a failed logo ⇒ the initials plate (home cards + the store avatar); removed on destroy (Codex P3)
    const CappOrder = pick(o, 'CappOrder', './capp-order.js');   // «Pedido recibido» (the host's order screen)
    const CappRate = pick(o, 'CappRate', './capp-rate.js');   // C-2: the post-delivery rating sheet (presenter)
    const CappPayAdjust = pick(o, 'CappPayAdjust', './capp-pay-adjust.js');
    // MOCKUP-capp-push r1 (owner-approved 11-14): the push UI — the NATIVE package only (runtime.push, set by the boot for native);
    // absent ⇒ nothing below is loaded or drawn, every screen byte-identical (loaded at its first use: pushCore)
    let CappPush = null;   // S2: the total changes after the card hold (presenter)
    // the native store-update: an INSTALLED app with a store to update from never reloads its bundled assets (that cannot update it)
    // and the store sheet replaces the shared «Actualización pendiente» notice — a no-reload adapter for the shared coordinator
    if (o.runtime && o.runtime.store) { try { const SC = o.SherpaClient || g.SherpaClient; if (SC && !SC.inert && typeof SC.registerAdapter === 'function') SC.registerAdapter({ canReload: () => false, notice: () => {} }); } catch (_) {} }
    const CappCheckout = pick(o, 'CappCheckout', './capp-checkout.js'), CappDeviceAccount = pick(o, 'CappDeviceAccount', './capp-device-account.js');
    const win = o.win || doc.defaultView;
    // capp-dark §3: the shell's own live map (the Inicio pin editor) follows the OS — one subscription, the same instance restyled
    const Theme = o.CappTheme || g.CappTheme || null;
    const themeStyles = () => (Theme && win ? Theme.mapStyles(win) : null);
    let pinMapRef = () => null;
    // §4: the installed app's status-bar icons follow the theme — once at boot, then on every REAL change (the subscription's media
    // event or its resume re-read): exactly one native call per flip. The web has no such plugin (no-op)
    const syncBar = () => { try { const sb = win && win.Capacitor && win.Capacitor.Plugins ? win.Capacitor.Plugins.StatusBar : null; if (!Theme || !sb || typeof sb.setStyle !== 'function') return; const p = sb.setStyle({ style: Theme.barStyle(win) }); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch (_) {} };
    const unTheme = Theme && win ? Theme.subscribe(win, () => { syncBar(); const pm = pinMapRef(); if (pm && pm.m && typeof pm.m.setOptions === 'function') { try { pm.m.setOptions({ styles: themeStyles() }); } catch (_) {} } }) : null;
    syncBar();
    const rawStorage = o.storage !== undefined ? o.storage : (() => { try { return win.localStorage; } catch (_) { return null; } })();
    // r3: THE device store everything in the app goes through (the store, capp-api, push, the directory). A GATED boot (its unkeyed
    // records stamped to a member, or not stamped at all) neither reads nor writes them until its identity settles; a LEAVING app
    // writes no member record at all (the wipe below goes to the raw store). Device records (menus, push's own queue) are untouched
    // leaving (r3 restart): this mount is leaving the device — declared before the boot path, which settles and stamps (advisor 11-20)
    let mixOut = () => false;   // Codex #523: true (and the page is ending) once the identity is mixed — bound below, where the SDK is known
    let gate = 'open', myStamp = null, unstamped = false, leaving = false;   // gate: 'held' | 'open' | 'sealed' · myStamp: the stamp THIS mount owns (set by the boot / settle / admission)
    // unstamped (Codex #189 P2-3): this mount's stamp could not be PERSISTED (quota) — member records fail closed; never an ownership change
    const hidden = (k) => gate === 'held' && MEMBER_REC.test(String(k));
    // Codex #687 P2-1: the card path's cached availability (capp-api SDK_PAY_RE, every restaurant) is an identity's record — inside the SAME
    // ownership fence (a stale tab's late answer is refused and the tab restarts), never written after another identity owns the device
    const sdkPayRec = (k) => { const A = pick(o, 'CappApi', './capp-api.js'), re = A && A.SDK_PAY_RE; return !!re && re.test(k); };
    const memberKey = (k) => MEMBER_REC.test(k) || UID_REC.test(k) || sdkPayRec(k) || k === 'capp:member_profile' || k === COMPLETE_KEY || k === OWNER_KEY;
    // Codex #178 #1 (P1, the cross-tab stale writer): a member record is written / removed ONLY while the device's stamp is still THIS
    // mount's — another tab left (its wipe removed the stamp) or another identity owns the device now ⇒ refused, and this tab seals itself
    // and restarts (staleLeave). ONE check, here
    const stale = (k) => memberKey(k) && rawGet(OWNER_KEY) !== myStamp;
    // C2 (PLAN-capp-multitab-gate-r7; #240 P1-2's local residual): every UNKEYED member record carries its WRITER — stored as
    // { o: <this mount's stamp>, v: <the value> } — and reads back ONLY under that same stamp. localStorage has no cross-tab atomicity:
    // a stale tab's write can land after another identity's stamp (between its check above and its write); that record is invisible to
    // the new identity and dropped at its boot. The per-uid records (the uid in the key) and the device records are unchanged
    const tagged = (v) => JSON.stringify({ o: myStamp, v: String(v) });
    const untag = (raw, stamp) => {
      if (raw == null || stamp == null) return null;
      let r = null; try { r = JSON.parse(raw); } catch (_) { return null; }
      return r && typeof r === 'object' && r.o === stamp && typeof r.v === 'string' ? r.v : null;
    };
    const storage = rawStorage ? {
      getItem: (k) => (hidden(k) ? null : MEMBER_REC.test(String(k)) ? untag(rawStorage.getItem(k), myStamp) : rawStorage.getItem(k)),
      setItem: (k, v) => { k = String(k); if (((gate === 'sealed' || unstamped) && memberKey(k)) || hidden(k) || (memberKey(k) && mixOut())) return; if (stale(k)) { staleLeave(); return; } rawStorage.setItem(k, MEMBER_REC.test(k) ? tagged(v) : v); },
      removeItem: (k) => { k = String(k); if (((gate === 'sealed' || unstamped) && memberKey(k)) || hidden(k) || (memberKey(k) && mixOut())) return; if (stale(k)) { staleLeave(); return; } rawStorage.removeItem(k); },
      key: (i) => rawStorage.key(i),
      get length() { return rawStorage.length; },
    } : null;
    const rawGet = (k) => { try { return rawStorage ? rawStorage.getItem(k) : null; } catch (_) { return null; } };
    const rawDel = (k) => { try { rawStorage.removeItem(k); } catch (_) {} };
    const rawKeys = () => { const ks = []; try { for (let i = 0; rawStorage && i < rawStorage.length; i++) { const k = rawStorage.key(i); if (k) ks.push(k); } } catch (_) {} return ks; };
    const unkeyedHeld = () => rawKeys().some((k) => MEMBER_REC.test(k));
    // state 4 (MOCKUP-capp-native-store-update): the INSTALLED app on a NEW build (its stamp vs the last build this device ran) ⇒ the
    // cart says «App actualizada…» once (closed ⇒ gone); the device's build is recorded at once (a reopen is never «updated» again)
    let appUpdated = false, curBuild = null;
    // the store round trip (MOCKUP-capp-native-store-update state 4; Codex store-update r1 #2): leaving for the store records WHICH
    // store's cart to come back to; the NEW build reopens that store with its cart open (the cart and any unresolved placement live in
    // their own durable records, untouched — the mount's reconciliation resumes the order's verification). One-shot, 24 h.
    const HANDOFF_KEY = 'capp:store_handoff', HANDOFF_MS = 24 * 3600e3;
    // the handoff records the build it left FROM: any later launch on a DIFFERENT build restores it (an offline first launch never
    // loses it — Codex store-update r2 #2); it is cleared only once the destination store has actually mounted
    function keepHandoff(rid) { try { if (storage && typeof rid === 'string') storage.setItem(HANDOFF_KEY, JSON.stringify({ v: 1, rid, at: Number(nowMs()), build: curBuild })); } catch (_) {} }
    function pendingHandoff() {
      let h = null; try { h = storage ? JSON.parse(storage.getItem(HANDOFF_KEY) || 'null') : null; } catch (_) { h = null; }
      const age = h && Number.isFinite(h.at) ? Number(nowMs()) - h.at : NaN;
      if (!h || h.v !== 1 || typeof h.rid !== 'string' || !(age >= 0 && age < HANDOFF_MS)) { if (h) clearHandoff(); return null; }
      return typeof h.build === 'string' && curBuild && h.build !== curBuild ? h.rid : null;   // not updated yet ⇒ kept, nothing restored
    }
    function clearHandoff() { try { if (storage) storage.removeItem(HANDOFF_KEY); } catch (_) {} }
    if (o.runtime && o.runtime.native === true) {
      try {
        const SC = o.SherpaClient || g.SherpaClient, b = SC && SC.identity && typeof SC.identity.build === 'string' ? SC.identity.build : null, st = storage;
        curBuild = b;
        if (b && st) { const last = st.getItem('capp:app_build'); if (last && last !== b) appUpdated = true; if (last !== b) st.setItem('capp:app_build', b); }
      } catch (_) { appUpdated = false; }
    }
    const nowMs = typeof o.now === 'function' ? o.now : () => Date.now();
    const clock = () => new Date(nowMs());
    const T = o.timers || { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t), setInterval: (f, ms) => setInterval(f, ms), clearInterval: (t) => clearInterval(t) };
    const runtime = o.runtime || {};
    // C3 (PLAN-capp-multitab-gate-r7; #347-1): the WEBSITE's back/forward cache — registered FIRST. A restored document would resume its
    // old JS (the old member, the old SDK instance, which can re-persist the OLD user into the shared persistence), so it never resumes:
    // it reloads into whoever holds the browser now. On the way IN (pagehide, persisted) the shell seals its device store, drops the
    // member and stops its own timers, synchronously — nothing of it writes or presents while frozen. Native: one webview, no bfcache
    const onPageShow = (e) => { if (e && e.persisted === true) { try { (o.reload || (() => win.location.reload()))(); } catch (_) {} } };
    const onPageHide = (e) => {
      if (!e || e.persisted !== true || dead) return;
      gate = 'sealed';
      memberGen++;   // Codex #427 #4: every admission still waiting on its token is void — with or without a member yet
      try { if (S.member) dropMember(); } catch (_) {}
      try { clearTokenTimers(); stopOrder(); T.clearInterval(dirTimer); clockOff(); } catch (_) {}
      try { if (availTimer !== null) { T.clearInterval(availTimer); availTimer = null; } availSeq++; } catch (_) {}   // the mounted store's availability polling too
      try { closePay(); if (toastT !== null) { T.clearTimeout(toastT); toastT = null; } } catch (_) {}   // the pay stream + its tick, the toast
    };
    const bfcache = runtime.native !== true && !!win && typeof win.addEventListener === 'function';
    if (bfcache) { win.addEventListener('pageshow', onPageShow); win.addEventListener('pagehide', onPageHide); }
    // PLAN-capp-desktop-website r2 D-2: the ONE breakpoint (capp-view.js, ≥ 1024 px ⇒ the APPROVED v6 desktop). Read synchronously
    // HERE so `.desk` is on #app before the first paint; a settled crossing re-renders the mounted store in place (state kept)
    // PLAN-capp-desktop-D4a-routing r2 (APPROVED, Phase 1 = URL REFLECTION): with o.routing (the web boot) the URL FOLLOWS the
    // screen by replaceState (the history STATE and the search kept — the single sentinel stays the sentinel, return evidence is
    // never stripped) and a cold / reloaded / new-tab URL is HYDRATED once; never a pushState, never Forward. Off (native, tests)
    // ⇒ nothing here runs
    const CappRoutes = pick(o, 'CappRoutes', './capp-routes.js');
    const routing = o.routing === true && !!CappRoutes && !!win && !!win.history && !!win.location;
    let pendingRoute = null, navGen = 0, hydrating = false, storeRoute = { step: 'store' }, booted = false, bootMode = 'none';
    const bootPath = routing ? String(win.location.pathname || '/') : '/';   // read BEFORE any paint could reflect over it
    // V-11 (PLAN-capp-v6-gaps-r4; v6 P:1491-1500, P:2104, P:2117): a tab that ARRIVES on a restaurant's direct link (/r/{rid}) stays in that
    // store's world — no tab bar / desktop nav, the «Enviado por Sherpa» credit on the order screen, «Hacer otro pedido» back to that store —
    // until the customer leaves it (any app tab). It STARTS when the cold link actually mounts its store: while the link is still resolving
    // Inicio keeps its chrome (a user navigation cancels the pending link, D-4a). Kept for the tab (sessionStorage), so a reload inside the
    // link world (its order screen) stays in it
    const ENTRY_KEY = 'capp:entry';
    const ssGet = () => { try { return win.sessionStorage.getItem(ENTRY_KEY); } catch (_) { return null; } };
    const ssSet = (v) => { try { if (v) win.sessionStorage.setItem(ENTRY_KEY, v); else win.sessionStorage.removeItem(ENTRY_KEY); } catch (_) {} };
    let entryLink = (() => { const r0 = routing ? CappRoutes.parse(bootPath) : null; return routing && !(r0 && r0.name === 'store') && ssGet() === 'link'; })();
    function enterLink() { entryLink = true; ssSet('link'); }
    const entryOf = () => (entryLink ? 'link' : 'app');
    function leaveLink() { if (!entryLink) return; entryLink = false; ssSet(null); }
    let navQuiet = 0;   // the shell's OWN hops (a placed order's screen, a reload onto it) are not the customer leaving the link world
    const quietly = (f) => { navQuiet++; try { return f(); } finally { navQuiet--; } };
    const CappView = pick(o, 'CappView', './capp-view.js');
    const view = CappView ? CappView.createView(win, { timers: T }) : null;
    // G6: with the runtime's signup config (runtime.signup = { firebase, endpoints }) the shell owns the auth: the Firebase adapter
    // (its SDK loaded only AFTER the first paint) feeding CappAuthState, and the in-app sign-in sheet. Absent ⇒ exactly as before
    // (the host's opts.auth, 'signin' as a host event)
    // FLIP PRECONDITION (advisor 2026-10-27): runtime.signup stays ABSENT until G7's member Cuenta is APPROVED-HELD — a sign-in from
    // Cuenta lands on the member's Cuenta, which G7 draws
    const SU = runtime.signup && runtime.signup.firebase && runtime.signup.endpoints ? runtime.signup : null;
    let auth = o.auth || null, fbAuth = null, signup = null;
    // r3: the boot's GATE — whose are the unkeyed records? A guest's ('guest') paint at once; a member's, or nobody's (no stamp), wait for
    // the first settled identity (settleOwner). Nothing on the device yet ⇒ a guest's device. Without sign-up the only identity is a guest
    let settled = false, bootDone = false;
    { const own = rawGet(OWNER_KEY); myStamp = own;
      // Codex #178 #4: a MEMBER's stamp gates the boot even with no records yet (whatever is built before the settle would be hers)
      if (own !== 'guest' && (unkeyedHeld() || /^u:/.test(own || ''))) gate = 'held';
      else if (own === null) stampAs('guest'); }
    if (!SU) settleOwner(null);
    const authNow = () => { try { return auth ? auth.state() : 'unresolved'; } catch (_) { return 'unresolved'; } };
    // PLAN-capp-store-promo-feeinfo r0: a MOUNTED store reads the same tri-state (its header's promo pill / «Envío gratis») and is
    // told when it changes — the shell's own repaint never reaches a store's #app
    // the ADMITTED identity's tri-state (Codex promo r1 #1 + the advisor's home ruling): 'member' only once S.member is applied — the
    // identity the checkout sends with — never the raw session; a session not (yet) admitted claims nothing. ONE rule: Inicio's promo
    // (vm.promoAuth) and a mounted store's header (its authState) both read it
    // Codex promo r2 P2-A: 'member' needs a USABLE token by the TRANSPORT's own predicate (CappApi.tokenUsable — what x-firebase-id-token
    // is built from); an admitted member without one is 'unresolved' (reserved, nothing claimed) until the token arrives
    // Codex promo r3: the ONE predicate WITH expiry (CappApi.tokenUsable — the transport's own header rule) at the shell's clock
    const apiMod = () => pick(o, 'CappApi', './capp-api.js');
    const usable = (m) => { const A = apiMod(); return A && typeof A.tokenUsable === 'function' ? A.tokenUsable(m, nowMs()) : null; };
    const admittedAuth = () => (S.member ? (usable(S.member) ? 'member' : 'unresolved') : authNow() === 'guest' ? 'guest' : 'unresolved');
    const storeAuth = () => { if (S.store && typeof S.store.ui.authChanged === 'function') S.store.ui.authChanged(); };
    const emit = (name, detail) => { try { (o.onEvent || (() => {}))(name, detail); } catch (_) {} };
    const $ = (id) => doc.getElementById(id);
    const app = $('app');
    const readJ = (k) => { try { const v = storage && storage.getItem(k); return v ? JSON.parse(v) : null; } catch (_) { return null; } };
    const writeJ = (k, v) => { try { const s = JSON.stringify(v); storage.setItem(k, s); return storage.getItem(k) === s; } catch (_) { return false; } };
    let dead = false, rebuild = true;

    const S = { tab: 'home', cuisine: '', filters: new Set(), q: '', recent: (readJ(RECENT_KEY) || []).filter((x) => typeof x === 'string').slice(0, RECENT_MAX),
      held: null, heldErr: false, store: null, layer: null, locDenied: false, loc: null, neutral: null, ret: null, retAssoc: null, order: null };
    let awaitOrderRoute = null;   // a /r/{rid}/pago reload waiting for its order's owner to resolve (identityChanged)
    // ── the guest location (r1 §2.3, owned by the SHELL, persisted per device): { lat, lng, confirmed, source: 'gps'|'pin', v } ──
    function loadLoc() { const l = readJ(LOC_KEY); if (l && Number.isFinite(l.lat) && Number.isFinite(l.lng) && (l.source === 'gps' || l.source === 'pin')) S.loc = { lat: l.lat, lng: l.lng, confirmed: l.confirmed === true, source: l.source, v: Number(l.v) || 1 }; }
    loadLoc();
    function setLoc(lat, lng, source) {
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
      if (S.loc && S.loc.lat === lat && S.loc.lng === lng && S.loc.source === source) return;
      S.loc = { lat, lng, confirmed: true, source, v: (S.loc ? S.loc.v : 0) + 1 }; S.locDenied = false;
      writeJ(LOC_KEY, S.loc);
      S.locPick = 'device';   // C-DIR-1: a pin / GPS fix chosen now takes over from a saved address
    }
    const geoApi = () => (o.geolocation !== undefined ? o.geolocation : (win && win.navigator && win.navigator.geolocation) || null);
    // «Usar mi ubicación actual» (OWNER 2026-10-21: a detected fix is confirmed); denied / failed ⇒ the drawn locrow, NO fallback pin
    function geolocate(okMsg) {
      const g = geoApi(), deny = () => { if (dead) return; S.locDenied = true; schedule(); };
      if (!g || typeof g.getCurrentPosition !== 'function') return deny();
      try { g.getCurrentPosition((pos) => { if (dead) return; setLoc(pos.coords.latitude, pos.coords.longitude, 'gps'); toast(okMsg); schedule(); }, deny, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }); } catch (_) { deny(); }
    }
    let toastT = null;
    function toast(msg) { const t = $('toast'); if (!t || dead) return; t.textContent = msg; t.classList.add('on'); if (toastT !== null) T.clearTimeout(toastT); toastT = T.setTimeout(() => { toastT = null; if (!dead) t.classList.remove('on'); }, 4000); }

    // ── the menus: ONE cache; a validated fresh body is persisted (LRU of MENU_LRU stores) and seeded as presentation at boot ──
    const validateBody = (rid, b) => { if (!b || b.rid !== rid) return false; CappMenu.adaptMenu(b); return true; };
    function persist(rid, rec) {
      if (!writeJ(MENU_KEY(rid), rec)) return;
      const lru = [rid, ...(readJ(LRU_KEY) || []).filter((x) => x !== rid)];
      for (const old of lru.slice(MENU_LRU)) { try { storage.removeItem(MENU_KEY(old)); storage.removeItem(AVAIL_KEY(old)); } catch (_) {} }
      writeJ(LRU_KEY, lru.slice(0, MENU_LRU));
    }
    const cache = CappMenuCache.createMenuCache({ fetchEnvelope: o.fetchEnvelope, now: nowMs, validateBody, persist });
    const elig = CappEligibility.createEligibility({ now: nowMs });
    const dir = CappDirectory.createDirectory({ fetchDirectory: o.fetchDirectory, storage, now: nowMs, eligibility: elig });
    const cfgOf = (entry) => CappShell.configFor(entry, runtime);
    // ── C-8 Part A (BUILD-capp-C8-r4 §3A + advisor 12-11; owner Q-clock YES 12-09): «Cierra en N min» on the ONE server clock ──
    // The offset comes ONLY from the clock's own unconditional directory read (o.fetchClock, the boot's no-store GET): after first paint,
    // and at a visible resume, only while there is no valid offset — never from the directory store's conditional reads (a 304 has no
    // body) nor from a menu envelope. No fetchClock ⇒ no clock ⇒ today's «cierra 9:00 p.m.» everywhere. The line is recomputed each
    // VISIBLE minute (the timer is stopped while hidden) and at once on a resume; a repaint happens only when a fact changed
    const srv = CappClock && typeof o.fetchClock === 'function' ? CappClock.createServerClock({ storage, now: nowMs,
      perf: typeof o.perfNow === 'function' ? o.perfNow : (win && win.performance && typeof win.performance.now === 'function' ? () => win.performance.now() : null) }) : null;
    const srvNow = () => (srv ? srv.serverNow() : null);
    const clockSig = (rows, sn) => (sn == null ? '' : rows.map((r) => CappClock.soonMinutes(r.cfg && r.cfg.hours, sn)).join(','));
    let shownSig = '', clockBusy = false;
    function clockTick() {
      if (dead || !srv) return;   // hidden: the timer is stopped (clockOff) — the ONE place that keeps a hidden page from ticking
      if (S.store) { if (S.store.ui && typeof S.store.ui.tickClock === 'function') S.store.ui.tickClock(); return; }
      if (clockSig(dir.view().rows.map((r) => ({ cfg: cfgOf(r.entry) })), srvNow()) !== shownSig) schedule();
    }
    function clockRead() {
      if (!srv || clockBusy || dead || srv.valid()) return;
      clockBusy = true;
      const sent = Number(nowMs());
      Promise.resolve().then(() => o.fetchClock()).then((r) => { clockBusy = false; const recv = Number(nowMs()); if (!dead && srv.sample(r, sent, recv)) clockTick(); }, () => { clockBusy = false; });
    }
    const views = new Map();   // rid → { body, view } (adapted once per body)
    function viewOf(rid, entry) {
      const e = cache.peek(rid); if (!e || !e.body) return null;
      const memo = views.get(rid); if (memo && memo.body === e.body) return memo.view;
      let view = null;
      try { const menu = CappMenu.adaptMenu(e.body); view = { menu, sections: CappUI.viewSections(menu, cfgOf(entry) || {}) }; } catch (_) { view = null; }
      views.set(rid, { body: e.body, view });
      return view;
    }
    const subscribed = new Set();
    function loadMenus() {
      for (const r of dir.view().rows) {
        if (r.gone) continue;
        if (!subscribed.has(r.rid)) { subscribed.add(r.rid); cache.seed(r.rid, readJ(MENU_KEY(r.rid))); cache.subscribe(r.rid, () => { schedule(); checkHeld(); tryRoute(); }); }   // a stored menu seeds once its row is known (a no-op when held in memory)
        cache.get(r.rid);   // directory order = visible stores first; the cache's global concurrency (3) and dedupe apply
      }
    }

    // ── availability (r3.3-F2): per MOUNTED store, sequence-guarded, fail-open; the last good map persisted with the menu ──
    const avail = new Map();   // rid → Set of sold dish keys (the Set the mount reads at render AND action time)
    const availOf = (rid) => { if (!avail.has(rid)) avail.set(rid, new Set((readJ(AVAIL_KEY(rid)) || []).filter((x) => typeof x === 'string'))); return avail.get(rid); };
    let availSeq = 0, availTimer = null;
    async function readAvail(rid, menu) {
      let keys = null;
      try { keys = typeof o.readAvailability === 'function' ? await o.readAvailability(rid, menu) : null; } catch (_) { keys = null; }
      return keys == null ? null : [...keys].map(String);
    }
    async function pollAvail() {
      const st = S.store; if (!st) return;
      const seq = ++availSeq;
      const keys = await readAvail(st.rid, st.ui.menu);
      if (seq !== availSeq || dead || S.store !== st) return;   // superseded, or the store was left
      const set = availOf(st.rid); set.clear();
      if (keys) { for (const k of keys) set.add(k); writeJ(AVAIL_KEY(st.rid), [...set]); }   // failed ⇒ every dish available (fail-open)
      st.ui.availabilityUpdated();
    }

    // ── the store mount ──
    // the store's shareable URL: the route's own path (ids-first, D-4a) on this page's origin
    const storeUrl = (rid) => { try { const path = CappRoutes ? CappRoutes.format({ name: 'store', rid, step: 'store' }) : null; return path && win && win.location ? win.location.origin + path : null; } catch (_) { return null; } };
    function mountStore(entry, freshBody, carried) {
      const row = dir.view().rows.find((r) => r.rid === entry.rid);
      const cfg = row && cfgOf(row.entry), e = freshBody ? { body: freshBody, state: 'fresh' } : cache.peek(entry.rid);
      if (!cfg || !e || !e.body) return false;
      const uo = o.uiOpts || {};
      // r3.3-F2: only a FRESH-verified body authorizes ordering (cached-first is for PAINT only — Codex s7a2 r1 #3): a presentation
      // or STALE body mounts BROWSE-ONLY, its revalidation is started, and the fresh one turns it live in place
      const orderable = e.state === 'fresh';
      if (!orderable) cache.get(entry.rid);
      const apiOpts = { storage, ...(uo.apiOpts || {}), identityGen: () => memberGen };   // C-9a: the ONE identity generation (every admission, seal, drop, switch)
      const updOpts = { appUpdated: () => appUpdated, onAppUpdatedSeen: () => { appUpdated = false; } };   // the store's records live in the shell's storage (one device store)
      // a mount NEVER reads location.search itself: only the store that OWNS a hosted-checkout return gets it, once
      const ret = S.ret && S.ret.rid === entry.rid && !freshBody ? S.ret : null; if (ret) S.ret = null;
      // C-1a: the store's social row, FROZEN per mount — the rating (CappHome's one source), the share target (the store's own URL)
      const social = { rating: CappHome.ratingHtml(row.entry && row.entry.ratings, nowMs()), shareUrl: storeUrl(entry.rid), isFav: () => isFav(entry.rid) };   // C-1b: the member's heart reads the book live
      // ONE clock (PLAN-capp-virtual-clock P1): the store UI runs on the shell's timers unless the host gave it its own
      const ui = CappUI.mount(doc, { ...uo, ...(uo.timers ? {} : { timers: T }), ...updOpts, ...(srv ? { serverNow: srvNow, CappClock } : {}), social, rewards: !!(row.entry && row.entry.rewards === true),   /* V-5: THIS restaurant's rewards section (its directory row) */ ...(view ? { view, deskChrome: storeChrome, deskBrand: CappHome.brandLockHtml, deskTerms: () => { const l = legalVm(); return l && CappHome.legalUrl(l.terms) ? l.terms : null; } } : {}), guestCardOnly: runtime.guestCardOnly === true,
        onRoute: (r) => { if (!S.store || S.store.ui !== ui || !r) return; if (pendingRoute && pendingRoute.mounted && r.step !== 'store') cancelRoute(); storeRoute = r; reflect(); if (pendingRoute && pendingRoute.mounted) tryRoute(); }, ...(S.member ? { member: S.member } : {}), authState: admittedAuth, search: ret ? ret.search : '', apiOpts, orderable, deviceAccount: () => CappDeviceAccount.read(storage), beforeCheckout: () => adoptBeforeCheckout(), envelope: e.body, config: cfg, unavailable: availOf(entry.rid), now: clock, history: nav.adapterFor(entry), seedPin: () => seedNow(), addressPicker: addressPicker(),
        readAvailability: () => readAvail(entry.rid, ui && ui.menu),
        onCartChange: (snap) => { writeJ(cfg.cartKey, snap); if (typeof uo.onCartChange === 'function') uo.onCartChange(snap); },
        onEvent: (name, detail) => { if (name === 'menu_reload') { if (S.store && S.store.ui === ui) reloadMenu(S.store); return; } if (name === 'outcome') { settleRet(entry.rid, detail); return; } if (name === 'signin' && SU) { openSignin(detail || {}); return; } if (name === 'fav') { setFav(entry.rid, !!(detail && detail.on)); return; } if (name === 'back') { nav.back(); return; } if (name === 'home') { nav.tab({ name: 'home' }); return; } if (name === 'pin') { setLoc(detail.lat, detail.lng, detail.source === 'gps' ? 'gps' : 'pin'); return; } if (name === 'store-open') { if (runtime.store && detail && detail.url === runtime.store.url) { keepHandoff(entry.rid); openExternal(runtime.store.url); } return; } if ((name === 'placed') && detail && detail.order) showOrder(entry.rid, detail); emit(name, { rid: entry.rid, ...(detail || {}) }); } });
      S.store = { rid: entry.rid, ui, entry, body: e.body, fp: null, adopt: null };
      watchMenu(S.store);
      const carry = !carried && S.carry && S.carry.rid === entry.rid ? S.carry.snap : null; S.carry = null;   // «+» from Pedidos whose persist failed
      const snap = carried || carry || readJ(cfg.cartKey); if (snap) ui.restore(snap);   // an adoption carries the IN-MEMORY cart (Codex s7a2 r1 #1)
      const ro = !carried && S.reorder && S.reorder.rid === entry.rid ? S.reorder : null;
      if (ro) {   // «Volver a pedir»: replaces the cart (v6) through the store's own restore, refused where the store refuses an edit
        S.reorder = null;
        const r = ui.replaceCart({ ...reorderSnap(ui.menu, ro.lines, snap, ro.ps), rid: entry.rid });
        if (r && !r.locked && !r.blocked && !r.cleared) S.reorderOpen = entry.rid;
      }
      if (entry.dish) ui.openDetail(entry.dish);
      // the return's AUTHORITATIVE outcome settles the stored handoff (S7a-1 r3 §2 / r3.1 N3: never on anything else)
      // …and the association is KEPT: a LATER terminal outcome of this store (a status read, a recovery) settles it too (Codex s7a2 r1 #4)
      if (ret) S.retAssoc = { rid: entry.rid, handoff: ret.handoff };
      if (ret && ui.returning && typeof ui.returning.then === 'function') ui.returning.then((out) => settleRet(entry.rid, out), () => {});
      pollAvail(); availTimer = T.setInterval(pollAvail, AVAIL_EVERY_MS);
      firstReady();   // «wake»: a store painted (a cold link straight into it) is a settled first screen
      return true;
    }
    // the mounted surface is NEVER remounted or re-priced while the customer is in it ([r2] ruling): a verified body enables the
    // ordering controls in place; if its CONTENT FINGERPRINT differs, the surface keeps the body it was entered with and the fresh
    // one is ADOPTED at the next transition where the menu is not visible — checkout entry (below) or the next store entry
    // no WebCrypto / a bad body ⇒ null ⇒ treated as CHANGED (adopted at checkout entry: the safe direction, never a silent re-price)
    const fpOf = (body) => Promise.resolve().then(() => CappCheckout.menuFingerprint(body)).catch(() => null);
    function watchMenu(st) {
      const check = async () => {
        const e = cache.peek(st.rid);
        if (S.store !== st || !e || !e.body || e.state !== 'fresh' || e.body === st.body) { if (S.store === st && e && e.body === st.body && e.state === 'fresh') { st.ui.setOrderable(true); tryRoute(); } return; }
        const [a, b] = await Promise.all([st.fp || (st.fp = fpOf(st.body)), fpOf(e.body)]);
        if (S.store !== st) return;
        st.adopt = a && b && a === b ? null : e.body;   // same content ⇒ nothing to adopt
        st.ui.setOrderable(true); tryRoute();
      };
      st.unwatch = cache.subscribe(st.rid, () => { check(); });
      check();
    }
    // S3 A2 (OWNER-APPROVED MOCKUP-item-s3-refusals.html): the store asked for the fresh menu after the server's menu_changed. A changed
    // body is adopted at once through adoptInto (the mount rebuilt, the IN-MEMORY cart carried; what no longer exists is dropped and
    // the cart sheet says so); an unchanged one opens the cart as it is. A locked mount is never torn down (adoptInto's own rule).
    function reloadMenu(st) {
      cache.revalidate(st.rid).then((e) => {
        if (S.store !== st) return;
        if (e && e.state === 'fresh' && e.body && e.body !== st.body) { st.adopt = e.body; if (!(st.ui.lockedNow && st.ui.lockedNow()) && adoptInto(st)) { S.store.ui.openCart(); return; } }
        st.ui.openCart();
      }, () => {});
    }
    function adoptBeforeCheckout() {
      const st = S.store; if (!st || !st.adopt) return true;
      // D-4a §4 (Codex r1 P1-4): adoption never discards a lock — a locked mount is never torn down here (its lock path runs)
      if (st.ui.lockedNow && st.ui.lockedNow()) return true;
      if (!adoptInto(st)) return true;
      S.store.ui.openCart();
      return false;
    }
    // the staged fresh body adopted: the mount rebuilt on it, carrying the cart AS IT IS NOW → the new store record (or null)
    function adoptInto(st) {
      const body = st.adopt;
      // the cart (with its last-seen prices) is carried onto the fresh body; the cart sheet discloses any changed line (frame 13)
      // BEFORE the quote — the customer continues from there (continuing is acceptance)
      if (availTimer !== null) { T.clearInterval(availTimer); availTimer = null; }
      if (typeof st.unwatch === 'function') st.unwatch();
      const carried = st.ui.snapshot();   // the cart as it is NOW (never only the stored copy: a failed persistence must lose nothing)
      st.ui.destroy(); S.store = null;
      if (!mountStore(st.entry, body, carried)) return null;
      return S.store;
    }
    // ── G6: the in-app sign-in ──
    function openSignin(d) {
      if (!SU || !signup) { emit('signin', d); return; }   // no shell auth ⇒ the host's, as before
      // S4 frame G (owner: B), only under schedulingLive: a guest tapping «Programar» gets the drawn sheet with the guest exit kept (the
      // order stays ASAP) and only the subtitle changed; without the flag, exactly as G6
      const gate = d.ctx === 'schedule' && runtime.schedulingLive === true;
      signup.open({ ctx: d.ctx || null, prefill: d.prefill || null, memberOnly: d.ctx === 'schedule' && !gate, ...(gate ? { scheduleGate: true } : {}) });
    }
    // Codex G6 r1 #2 / r2 (an ALLOW-list, closed by construction): capp:member_complete {v:1, uid} is written ONLY at «Listo» — a new
    // account's completion, or an existing account the server confirmed complete. A RESTORED session becomes a member ONLY when the
    // mark names its uid; anything else (no mark — e.g. a crash between the SDK persisting the uid and «Listo» —, another uid) is
    // signed out and never applied, restore after restore until the sign-out is CONFIRMED (the 'guest' callback). An ordinary sign-out
    // clears the mark. (The app has never been live: no session predates the mark — nothing to grandfather.)
    const completeUid = () => { try { const v = JSON.parse(storage.getItem(COMPLETE_KEY) || 'null'); return v && v.v === 1 && typeof v.uid === 'string' ? v.uid : null; } catch (_) { return null; } };
    const markComplete = (uid) => { try { storage.setItem(COMPLETE_KEY, JSON.stringify({ v: 1, uid })); } catch (_) {} pendingDone(uid); };
    // C4 (PLAN-capp-multitab-gate-r7; #240-1): the shared PENDING-SIGN-IN markers — DEVICE records { uid, attempt, at } each signing tab
    // writes inside its queue slot BEFORE the SDK call (the uid is the custom token's own claim: it only names the marker) and removes at
    // «Listo» or when the sheet undoes it. Meanwhile another tab seeing that SDK user neither admits it nor signs it out. Past PENDING_MS
    // a marker counts as abandoned (the signing tab closed mid-sheet) and the next tab undoes it — a sign-up left open longer starts over.
    // Codex #427 #3 / #428 #1: EACH attempt under its OWN key (capp:signin_pending:<attempt>) — tabs cannot lock each other, so there is
    // no shared record to read-modify-write: a write never erases another attempt. A tab removes only the attempts IT wrote; the legacy
    // single record (capp:signin_pending) is still read
    const PENDING_KEY = 'capp:signin_pending', PENDING_PRE = PENDING_KEY + ':', PENDING_MS = 10 * 60e3;
    const pendingRec = (k) => { try { const v = JSON.parse(rawGet(k) || 'null'); return v && typeof v === 'object' && typeof v.uid === 'string' && Number.isFinite(v.at) ? { uid: v.uid, at: v.at, key: k } : null; } catch (_) { return null; } };
    const pendingList = () => rawKeys().filter((k) => k === PENDING_KEY || k.startsWith(PENDING_PRE)).map(pendingRec).filter(Boolean);
    const pendingLive = (x) => { const age = Number(nowMs()) - x.at; return age >= 0 && age < PENDING_MS; };
    const pendingFresh = (uid) => pendingList().some((x) => x.uid === uid && pendingLive(x));
    const myAttempts = new Map();   // uid → Set(attempt): the markers THIS tab wrote
    const pendingDel = (k) => { try { storage.removeItem(k); } catch (_) {} };
    function pendingDone(uid) {   // only this tab's own attempts for `uid` (another tab's stay)
      const own = myAttempts.get(uid); if (!own) return; myAttempts.delete(uid);
      for (const a of own) pendingDel(PENDING_PRE + a);
    }
    function pendingDropStale(uid) { for (const x of pendingList()) if (x.uid === uid && !pendingLive(x)) pendingDel(x.key); }   // an abandoned one, any tab's
    const pendingMark = {
      set(token) {
        let uid = null; try { const p = pick(o, 'CappApi', './capp-api.js').jwtPayload(token); uid = p && typeof p.uid === 'string' && p.uid ? p.uid : null; } catch (_) { uid = null; }
        if (!uid) return null;
        const attempt = Math.random().toString(36).slice(2, 12);
        for (const x of pendingList()) if (!pendingLive(x)) pendingDel(x.key);   // abandoned markers go (a delete never erases a live one)
        try { storage.setItem(PENDING_PRE + attempt, JSON.stringify({ uid, attempt, at: Number(nowMs()) })); } catch (_) {}
        if (!myAttempts.has(uid)) myAttempts.set(uid, new Set()); myAttempts.get(uid).add(attempt);
        return uid;
      },
      clear(uid) { if (typeof uid === 'string' && uid) pendingDone(uid); },   // only ITS markers (another tab's stay)
    };
    const clearComplete = () => { try { storage.removeItem(COMPLETE_KEY); } catch (_) {} };
    // ── r3 (owner 11-19; Codex #173 → rule 36): the device's data belongs to ONE identity at a time ──
    // The FIRST settled identity (a guest, or a member her completion mark names) is checked against the stamp: 'guest' is anyone's (a
    // guest who signs in keeps her cart and location), 'u:{uid}' only that member's. A mismatch — or no stamp at all — wipes it before
    // anything of it is read (a gated boot read nothing of it: no restart); the per-uid records of anyone else go either way
    let seenUid = null;
    function dropUidKeyed(keep) {
      for (const k of rawKeys()) { const m = UID_REC.exec(k); if (m && m[1] !== keep) rawDel(k); }
      for (const k of [CappDeviceAccount.PROFILE_KEY, COMPLETE_KEY]) {
        const raw = rawGet(k); if (raw === null) continue;
        let v = null; try { v = JSON.parse(raw); } catch (_) { v = null; }
        if (!keep || !v || v.uid !== keep) rawDel(k);
      }
    }
    // C-9a (BUILD-capp-C9 r3 §3.2): the card path's cached availability is an identity's answer — purged with it, across EVERY restaurant
    // (mounted or not), synchronously inside the transition: all of it on a wipe, every other stamp's (and the pre-C-9 key) on a stamp
    function purgeSdkPay(keep) {
      const A = pick(o, 'CappApi', './capp-api.js'), re = A && A.SDK_PAY_RE; if (!re) return;   // pick, not apiMod: the boot's first stamp runs before apiMod exists
      for (const k of rawKeys()) { const m = re.exec(k); if (m && (!keep || m[1] !== keep)) rawDel(k); }
    }
    function wipeIdentity(keep) {
      purgeSdkPay(null);
      for (const k of rawKeys()) if (MEMBER_REC.test(k)) rawDel(k);
      dropUidKeyed(keep); rawDel(OWNER_KEY);
      try { const ss = win && win.sessionStorage; if (ss) ss.removeItem(SNAPSHOT_KEY); } catch (_) {}   // a self-update snapshot (cart + flow) never outlives her
    }
    function settleOwner(uid) {
      if (settled || leaving) return; settled = true;   // a tab that left never settles: no stamp, no mismatch wipe (advisor 11-20)
      const id = uid ? 'u:' + uid : 'guest', own = rawGet(OWNER_KEY);
      const mismatch = own !== 'guest' && own !== id && unkeyedHeld();
      if (mismatch) wipeIdentity(uid); else dropUidKeyed(uid);
      stampAs(id);   // stamped only AFTER the check (or the wipe)
      for (const k of rawKeys()) if (MEMBER_REC.test(k) && untag(rawGet(k), myStamp) === null) rawDel(k);   // C2: a record another identity wrote is dropped
      if (gate !== 'held') return;
      gate = 'open'; if (!bootDone) return;   // settled before the boot ran: its steps run as on any open boot
      // the gated boot's held steps: on a MATCH, what the boot deferred (the location, the searches, a payment return, the active order,
      // the cold route, the store handoff) and a held store tap, once; on a MISMATCH the held tap is dropped (it was made before the wipe)
      // a payment return opened on a MISMATCH was the wiped identity's: never processed, its search stripped (nothing re-fires)
      if (mismatch) { S.held = null; if (win && win.history && win.location && win.location.search) { try { win.history.replaceState(win.history.state, '', win.location.pathname + win.location.hash); } catch (_) {} } }
      S.recent = (readJ(RECENT_KEY) || []).filter((x) => typeof x === 'string').slice(0, RECENT_MAX);
      loadLoc(); if (!mismatch) bootReturnNow(); bootSteps(); checkHeld(); renderNow();
    }
    // a member admitted here: the stamp names her (her session settled first — a 'guest' stamp is adopted, as a guest's sign-in keeps)
    // r3 (identity, advisor 11-20): once LEAVING, nothing stamps — the ONE place every admission stamps; a late one (a sheet's «Listo», an
    // offer's sign-in) never rewrites the device's stamp, which by then is another identity's (its records would be re-labelled as this one's)
    function ownBy(uid) { if (leaving) return; seenUid = uid; if (!settled) settleOwner(uid); else stampAs('u:' + uid); }
    function stampAs(id) {
      const prev = myStamp;
      try { rawStorage.setItem(OWNER_KEY, id); } catch (_) {}
      // Codex #189 P2-3: only a stamp the device HOLDS is this mount's; a failed write keeps the device's own (no stale ⇒ no restart)
      const held = rawGet(OWNER_KEY); unstamped = held !== id; myStamp = unstamped ? held : id;
      purgeSdkPay(id);   // C-9a: no other stamp's availability survives a stamp (guest → member included, which does not wipe)
      // C2 adoption (as today: a guest who signs in keeps her cart and location): THIS tab's guest records become the member's — only
      // the ones tagged 'guest' at this moment; a guest record a stale tab writes later stays a guest's (invisible to her)
      if (!unstamped && prev === 'guest' && /^u:/.test(id)) {
        for (const k of rawKeys()) { if (!MEMBER_REC.test(k)) continue; const v = untag(rawGet(k), 'guest'); if (v !== null) { try { rawStorage.setItem(k, JSON.stringify({ o: id, v })); } catch (_) {} } }
      }
    }
    // Codex #178 #1: the device's stamp moved under this tab (another tab left, or another identity owns it): this tab writes no member
    // record from here on and starts again at the root — NO wipe (what is on the device now is not this tab's to delete)
    function staleLeave() {
      if (leaving) return;
      leaving = true; gate = 'sealed';
      memberGen++;   // Codex #429: EVERY seal voids pending admissions (with or without a member yet) — the premise of applyMember's ONE post-token check
      const own = rawGet(OWNER_KEY); swap(own && own.startsWith('u:') ? 'switch' : 'signout');
      if (S.member) dropMember();
      const go = o.replace || ((u) => win.location.replace(u));
      try { go(win.location.origin + '/'); } catch (_) {}
    }
    // Codex #523 (owner 11-29 «Reload right away»): the exit for a MIXED identity — immediate, never awaited, never refused. Sealed FIRST
    // (no member record lands after this line); the phone's push token is handed to the core's forget() — its owed record and pending op
    // are durable before it awaits anything, so the next boot finishes the invalidation — then her memory goes (dropMember), the device
    // forgets her records (only while it is still this mount's) and the page reloads at the root: no late callback has a page to land in
    // Codex #531 P1-1: it runs ONCE and SUPERSEDES an ordinary leave still awaiting its push exit (a hung unregister never holds it):
    // leaveGen voids that leave's continuation, which then does nothing more
    let mixing = false, leaveGen = 0;
    function mixExit() {
      // a SEALED tab already left (its leave or a stale leave called location.replace): nothing more — it supersedes only a PENDING leave
      if (mixing || gate === 'sealed') return;
      const c = sdkNow(), nu = c ? c.uid : null;
      mixing = true; leaveGen++; leaving = true; gate = 'sealed'; memberGen++; swap(nu ? 'switch' : 'signout');
      const pc = runtime.push === true && SU ? pushCore() : null;
      if (pc && pc.available()) { const h = pc.held(); if (pc.owed() || (h && h.live && h.owner !== nu)) { S.pushPrefs = null; S.pushReady = null; pc.forget().catch(() => {}); } }
      if (S.member) dropMember();
      if (rawGet(OWNER_KEY) === myStamp) wipeIdentity(nu);
      const go = o.replace || ((u) => win.location.replace(u));
      try { go(win.location.origin + '/'); } catch (_) {}
    }
    // Codex #178 #2 (P1): the SDK's user is not the admitted member (it switched before the listener ran) — that IS the switch
    // Codex #427 #6: an OWED invalidation (a refused exit left no live token) is waited for FIRST, as every exit does (pushAuthExit)
    const switchPre = (nu) => { const c = runtime.push === true ? pushCore() : null; if (c && c.available() && c.owed()) return pushForget(); const h = c && c.available() ? c.held() : null; return h && h.live && h.owner !== nu ? pushForget() : null; };
    // Codex #189 #1: no user at all (the SDK signed out first) is the sign-out, as the 'guest' callback would be
    function identityMoved(nu) { if (leaving || !seenUid) return; if (!nu) leave('signout', null, () => pushAuthExit()); else if (nu !== seenUid) leave('switch', nu, () => switchPre(nu)); }
    // Codex #197 (P1, the CLASS): THE ONE place the app reads a member's ID token from the SDK (capp-guards' census pins it) — the
    // answer names the user it belongs to ({ token, uid }: the adapter's idTokenOwned; null = the read failed). Asked synchronously
    // (the token queue's order is the callers' order)
    function sdkTokenAnswer() { if (!fbAuth) return Promise.resolve(null); let p; try { p = fbAuth.idTokenOwned(); } catch (_) { p = null; } return Promise.resolve(p).then((x) => x || null, () => null); }
    // the token for a request made FOR `uid` — every member request outside the transport takes it HERE: an answer naming another user
    // (or none: signed out) is the leave (#189's rule) and no token; a failed read is no token
    async function ownedMemberToken(uid) {
      if (typeof uid !== 'string' || !uid) return null;
      const o = await sdkTokenAnswer();
      if (o && (o.uid || null) !== uid) { identityMoved(o.uid || null); return null; }
      return o && typeof o.token === 'string' && o.token ? o.token : null;
    }
    // the overlay (MOCKUP-capp-identity-restart): the whole screen in the app's background, a small ring and one line; every tap blocked
    function swap(kind) {
      let el = $('swap');
      if (!kind) { if (el) el.remove(); app.removeAttribute('inert'); return; }
      if (!el) { el = doc.createElement('div'); el.id = 'swap'; el.className = `app swap${app.classList.contains('dark') ? ' dark' : ''}`; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite'); (app.parentNode || doc.body).appendChild(el); }
      el.innerHTML = `<span class="ring" aria-hidden="true"></span><p>${kind === 'switch' ? 'Cambiando de cuenta…' : kind === 'delete' ? 'Eliminando tu cuenta…' : 'Cerrando sesión…'}</p>`;
      app.setAttribute('inert', '');
    }
    // the admitted member LEFT: the overlay, the push exit (pre; false = the sign-out was refused ⇒ nothing changes), then the device
    // writes nothing more, forgets every record of hers and the app starts again at its root (no search, no hash: a payment return
    // never re-fires) — nothing of hers survives in memory. keep: the incoming member's own per-uid records (a switch)
    async function leave(kind, keep, pre) {
      if (leaving) return true;
      leaving = true; swap(kind);
      if (!S.member) memberGen++;   // Codex #236 P2: an admission still waiting on its token never lands in a leaving tab (a mounted member's timers stay hers until the exit is confirmed, #178 #3)
      const lg = ++leaveGen;
      let ok = true; try { if (pre) ok = (await pre()) !== false; } catch (_) { ok = false; }
      if (lg !== leaveGen) return true;   // Codex #531 P1-1: superseded — the mixed exit sealed, wiped and reloaded meanwhile
      if (!ok && mixedNow()) { leaving = false; mixExit(); return true; }   // Codex #523 (owner «Reload right away»): a refused SWITCH never leaves the SDK on another user — the exit goes on, the invalidation stays OWED for the next boot
      if (!ok) { leaving = false; swap(null); schedule(); return false; }   // the exit was refused (the SDK is hers, or no one's): she is still the member, every cache kept — repainted: the push exit cleared her Notificaciones state under the cover (Codex #549)
      // the exit is confirmed: her identity ends in memory (the one hook, dropMember — every in-flight read, token and timer of hers is
      // void) BEFORE the seal and the wipe (Codex #178 #3: never before the exit is confirmed)
      if (S.member) dropMember();
      gate = 'sealed';
      if (rawGet(OWNER_KEY) === myStamp) wipeIdentity(keep);   // Codex #189 P2-2: re-validated after pre() — a stale tab wipes nothing
      if (kind === 'delete' && delLeft) { try { win.sessionStorage.setItem(LEFT_KEY, delLeft); } catch (_) {} }   // C-1: the next boot's one toast (no identifier)
      const go = o.replace || ((u) => win.location.replace(u));
      try { go(win.location.origin + '/'); } catch (_) {}
      return true;
    }
    async function signedIn(d) {
      markComplete(d.uid); if (dead || leaving || gate === 'sealed') return;   // Codex #428 #3: its completion write found the device another's (stale ⇒ leaving): stop here
      ownBy(d.uid);
      CappDeviceAccount.remember(storage, d.phone);   // §4c: the device marker (full E.164), kept across ordinary sign-outs
      CappDeviceAccount.rememberProfile(storage, d);   // the member's own profile, for a RESTORED session's autofill
      await applyMember(d);
    }
    // Codex G6 r1 #1: EVERY non-member transition (a sign-out, a close mid-completion, a switch) reaches the mounted checkout — its
    // member context (and so its token) never outlives the session
    let memberGen = 0;
    let ownSignIn = null;   // Codex #427 #2: the uid of THIS tab's own offer sign-in while it is in flight — its outcome is offerCreate's
    function dropMember() { memberGen++; clearTokenTimers(); S.member = null; S.rewardsHeld = null; if (S.store) S.store.ui.setMember(null); identityChanged(); }
    // the member the store mounts / fills from: the profile + the member token the transport sends
    async function applyMember(p) {
      // Codex G6 r1 #3: applied only if, after the token's await, nothing has changed — no sign-out / switch in between, and the
      // session is still THIS uid's
      // Codex #428 #2: a sealed (bfcache / leaving) document admits no one — a late auth callback starts nothing (not even a token read).
      // ONE guard per risk (advisor 11-26, rule 6c): this START check refuses NEW admissions; work already PENDING is voided by the
      // generation (every seal bumps memberGen — onPageHide, leave() — so the post-token `gen !== memberGen` check below covers it). A
      // second sealed check after the token is an exact duplicate of that bump: do not re-add it (it would mask c7mt-24 / g6-14)
      if (gate === 'sealed') return;
      if (owedHold(p)) return;   // Codex #531 P1-2: another member's phone invalidation is still owed ⇒ held under the cover
      const gen = ++memberGen, uid = p.uid; clearTokenTimers();   // a new identity: the old one's token timers are cancelled
      const idToken = await ownedMemberToken(uid);
      if (dead || gen !== memberGen) return;
      const u = auth && auth.state() === 'member' && auth.user ? auth.user() : null;
      if (!u || u.uid !== uid) return;
      // getIdTokenOwned: the transport asks the SDK at send time, through the ONE accessor (Codex #197); idToken = the fallback
      // S-picker: with the runtime intlPhone the member's number stays E.164 (its own country); off ⇒ the local 8 digits, as before
      S.member = { uid: p.uid, name: p.name || '', phone: runtime.intlPhone === true ? String(p.phone || '') : String(p.phone || '').replace(/\D/g, '').replace(/^504/, ''), email: p.email || '', ...(typeof p.promos === 'boolean' ? { promos: p.promos } : {}), idToken: null, getIdTokenOwned: () => sdkTokenAnswer(), onMoved: (nu) => identityMoved(nu), onTokenChange: onMemberToken };
      { const A = apiMod(); if (A && typeof A.acceptToken === 'function') A.acceptToken(S.member, idToken, nowMs()); }   // the ONE setter (an unusable token is refused)
      if (S.store) S.store.ui.setMember(S.member);   // §4c: back on the SAME checkout step, filled in
      identityChanged();
      schedule();
      if (usable(S.member)) armExpiry(); else retryToken(gen, uid, 0);
      if (S.pushTap) pushTapRun();
    }
    // Codex promo r3: the member's identity-guarded token notifier — fired ONLY by CappApi.acceptToken (the transport's fresh token, the
    // retry's, admission's): the claim follows in place on Inicio (a repaint) and a mounted store (patchAuth), and the expiry re-arms
    function onMemberToken(m) {
      if (dead || !m || S.member !== m) return;
      armExpiry(); storeAuth(); schedule();
    }
    let tokTimer = null, expTimer = null;   // HANDLES (Codex promo r3): cancelled on a sign-out, a new identity and destroy()
    function clearTokenTimers() { if (tokTimer !== null) { T.clearTimeout(tokTimer); tokTimer = null; } if (expTimer !== null) { T.clearTimeout(expTimer); expTimer = null; } }
    // when the usable token reaches exp − skew the claim is withdrawn in place (reserved) and a refresh is tried
    function armExpiry() {
      if (expTimer !== null) { T.clearTimeout(expTimer); expTimer = null; }
      const A = apiMod(), m = S.member, t = usable(m); if (!A || !t) return;
      const gen = memberGen, uid = m.uid, at = A.tokenExpMs(t) - A.TOKEN_SKEW_MS;
      expTimer = T.setTimeout(() => {
        expTimer = null; if (dead || gen !== memberGen || !S.member || S.member.uid !== uid) return;
        if (usable(S.member)) { armExpiry(); return; }   // Codex promo r4 #2: fired EARLY (timer drift) ⇒ re-arm for the remaining time
        storeAuth(); schedule(); retryToken(gen, uid, 0);
      }, Math.max(0, at - nowMs()));
    }
    // Codex promo r2 P2-A: an admitted member whose token failed is retried (bounded); when it arrives, the SAME identity is re-handed to
    // the store (setMember, same uid ⇒ the header patched in place) and Inicio repaints — the claim upgrades, nothing re-renders
    const TOKEN_RETRY_MS = [2000, 10000, 30000];
    function retryToken(gen, uid, i) {
      if (tokTimer !== null) T.clearTimeout(tokTimer);
      tokTimer = T.setTimeout(async () => {
        tokTimer = null;
        const live = () => !dead && gen === memberGen && S.member && S.member.uid === uid;
        if (!live() || usable(S.member)) return;
        // Codex #193: the OWNED read — the SDK's user is checked against hers; another user (or none) is the leave, never its token on her
        const t = await ownedMemberToken(uid);   // another SDK user (or none) ⇒ the leave inside; never its token on her
        if (!live() || usable(S.member)) return;
        const A = apiMod();
        if (!(A && A.acceptToken(S.member, t, nowMs())) && i + 1 < TOKEN_RETRY_MS.length) retryToken(gen, uid, i + 1);   // accepted ⇒ the notifier patches
      }, TOKEN_RETRY_MS[i]);
    }
    // ── G7 (MOCKUP-capp-member-cuenta-APPROVED-2026-10-27): the MEMBER's Cuenta, in the shell, under runtime.signup (G6's flag; absent ⇒
    //    the member's Cuenta stays the host's event, byte for byte) ──
    let suApi = null, suMod = null;   // suMod: the signup-api MODULE (C-3r v2: its snapshotOf, the reorder's alignment check; C-DIR-1: its bookOf, the cached book's one shape rule)
    const promosOv = { uid: null, v: null };   // frame 1b: the optimistic value while setPromos is in flight
    let signingOut = false;
    const phoneShown = (ph) => { const P = typeof CappPhone !== 'undefined' ? CappPhone : (o.CappPhone || null); const raw = String(ph || ''); if (!raw || !P) return raw;
      const q = P.parseE164(raw.startsWith('+') ? raw : '+' + P.DEFAULT_CC + P.digits(raw)); return q ? P.display(q.cc, P.format(q.cc, q.national)) : raw; };
    // the Cuenta's data: a member (S.member — the cached profile at once, frame 4a; a uid only ⇒ the placeholders, frame 4b), or, while the
    // session resolves, the profile on this device (decision 7: no height change on resolving); otherwise null ⇒ the guest's Cuenta
    // Codex G7 r1 #2 (privacy) + #5: cached data is SHOWN only for the uid the SDK's auth state names (with that uid's completion mark),
    // independent of the ID token; before the SDK answers, a profile on this device draws only the member GEOMETRY as neutral
    // placeholders (78 px, ruling A — no reflow). The switch is live only for the APPLIED member; a settled member with no stored
    // consent draws it OFF + dimmed (ruling (ii), OWNER-PENDING); while loading, frame 4b's ON-dimmed placeholder
    // Codex #519 / #523 → OWNER 11-29 «Reload right away» (his 11-24 rule: one browser = one person): the identity is MIXED while the SDK's
    // user NOW — fbAuth.current(), never the shell's cached auth state — is not the applied member (a refused switch, a withheld callback,
    // another tab's sign-in, a sign-out in flight). The first check that sees it ends the page AT ONCE (mixExit): no member record is written
    // from that moment (the device store's checkpoint), her memory goes, the device forgets her records and the app reloads at its root
    const sdkNow = () => { const id = fbAuth && typeof fbAuth.current === 'function' ? fbAuth.current() : null; return id ? { uid: id } : null; };
    const mixedNow = () => { if (!SU || !S.member || !fbAuth) return false; const c = sdkNow(); return !c || c.uid !== S.member.uid; };
    mixOut = () => { if (!mixedNow()) return false; mixExit(); return true; };
    function acctVm() {
      if (!SU || signingOut) return null;
      const st = authNow(); let p = null, applied = false;
      if (st === 'member') {
        const u = auth && auth.user ? auth.user() : null, uid = u && u.uid;
        if (uid && completeUid() === uid) {
          applied = !!S.member && S.member.uid === uid;
          p = applied ? S.member : CappDeviceAccount.readProfile(storage, uid) || { uid };
        }
      } else if (st === 'unresolved') { const pk = CappDeviceAccount.peekProfile(storage); if (pk) p = { uid: pk.uid }; }
      if (!p) return null;
      const placeholder = !(p.name || p.phone || p.email);
      const ov = promosOv.uid && promosOv.uid === p.uid ? promosOv.v : null;
      return { placeholder, name: p.name || '', phone: phoneShown(p.phone), email: p.email || '', promos: applied && typeof p.promos === 'boolean' ? (typeof ov === 'boolean' ? ov : p.promos) : null,
        settled: applied, version: typeof CAPP_SYSTEM_VERSION !== 'undefined' ? CAPP_SYSTEM_VERSION : (o.version || '') };
    }
    async function togglePromos() {
      const m = S.member; if (!m || typeof m.promos !== 'boolean' || !suApi || promosOv.uid) return;
      const v = !m.promos, uid = m.uid; promosOv.uid = uid; promosOv.v = v; renderNow();   // optimistic
      let ok = false, got = v; try { const tok = await ownedMemberToken(uid); const r = tok ? await suApi.setPromos({ idToken: tok, value: v }) : null; ok = !!r && r.ok === true; if (ok && typeof r.value === 'boolean') got = r.value; } catch (_) { ok = false; }
      promosOv.uid = null; promosOv.v = null;
      if (dead || !S.member || S.member.uid !== uid) return;
      // the committed value read back by the server (contract §6) is what the switch and the cache keep
      if (ok) { S.member.promos = got; const c = CappDeviceAccount.readProfile(storage, uid); if (c) CappDeviceAccount.rememberProfile(storage, { ...c, promos: got }); }
      renderNow(); if (!ok) toast('No se guardó el cambio. Intentá de nuevo.');   // frame 1b: back to its value
    }
    // «Cerrar sesión» (no confirm) / «Olvidar este teléfono» (frame 2, then also the device marker): the guest's Cuenta at once (frame 3);
    // the 'guest' callback clears the profile cache + the completion mark once the SDK confirms; a rejected sign-out restores the member
    async function signOutNow({ forget = false } = {}) {
      if (!fbAuth) return;
      if (forget) CappDeviceAccount.forget(storage);
      // r3: the quiet overlay at once, then the restart; the server forgets THIS device's token while the session's ID token is still
      // valid (rule 20). A rejected sign-out changes nothing: the overlay goes, she is still the member
      signingOut = true;
      const uid0 = S.member ? S.member.uid : null;   // Codex #534 #1: the SDK step signs out only HER — a user who took the SDK meanwhile is never signed out (his exit is the reload's)
      // KNOWN-LIMIT (owner-accepted 11-30, Codex #541): another tab's storage event can install a user inside Firebase's own async sign-out,
      // after signOutIf's check — that user is signed out (nothing of hers is exposed; he signs in again). A fix needs Firebase internals
      const ok = await leave('signout', null, async () => { if ((await pushAuthExit()) === false) return false; try { await fbAuth.signOutIf(uid0); return true; } catch (_) { return false; } });   // G5: no sign-out while the phone still holds her token
      signingOut = false; if (!ok) renderNow();
    }
    // ── push (MOCKUP-capp-push r1): a MEMBER's, on a native phone (the token is registered under the member's ID token) ──
    let push = null;
    function pushCore() {
      if (push || runtime.push !== true || !SU) return push;
      CappPush = pick(o, 'CappPush', './capp-push.js');
      const cap = win && win.Capacitor, plugin = cap && cap.Plugins ? cap.Plugins.PushNotifications || null : null;
      const platform = cap && typeof cap.getPlatform === 'function' ? cap.getPlatform() : null;
      // Codex r1 P1-1: every call is sent ONLY under the token OWNER's own session (the core hands each call its owner); a register
      // also needs that owner still admitted. Another identity now ⇒ nothing is sent (never B's token for A's token / consent)
      const withTok = (fn, member) => async (b, c) => { const tok = await tokFor(c && c.owner, { member }); return tok && suApi ? suApi[fn]({ idToken: tok, ...b }) : { ok: false, reason: 'owner_gone' }; };
      push = CappPush.createPush({ enabled: true, plugin, platform, storage, now: () => Number(nowMs()), appBuild: typeof CAPP_SYSTEM_VERSION !== 'undefined' ? CAPP_SYSTEM_VERSION : (o.version || ''),
        api: { register: withTok('pushRegister', true), unregister: withTok('pushUnregister', false) } });
      push.onTap((x) => { S.pushTap = x.order_id; pushTapRun(); });
      return push;
    }
    const pushUi = () => !!(S.member && pushCore() && push.available());
    // MOCKUP-capp-notificaciones 2b (owner 11-16): ONE «Notificaciones» row on the member's Cuenta and its grouped screen, for EVERY
    // member (the web too — advisor 11-16: a strict subset of 2b, no phone rows without the app's push). The screen carries G7's ONE
    // email + WhatsApp consent (acctVm's promos / settled, written by togglePromos → setPromos — unchanged) beside the push prefs
    const cappPush = () => CappPush || (CappPush = pick(o, 'CappPush', './capp-push.js'));
    const notifsOk = () => !!(SU && S.member);
    function notifsVm() {
      const a = acctVm() || {};
      return { ...(pushUi() ? { app: true, ...pushVm() } : {}), promos: typeof a.promos === 'boolean' ? a.promos : null, settled: !!a.settled };
    }
    // Codex r1 P1-1: the ID token FOR `uid` — the session (and, for a member action, the admitted member) must be that uid both before
    // the token read and after it; a switch in between ⇒ null, nothing sent. The result of a call is re-checked by its caller
    async function tokFor(uid, { member = true } = {}) {
      const mine = () => { const u = auth && auth.user ? auth.user() : null; return !dead && !!u && u.uid === uid && (!member || (!!S.member && S.member.uid === uid)); };
      if (typeof uid !== 'string' || !uid || !fbAuth || !mine()) return null;
      const tok = await ownedMemberToken(uid);
      return tok && mine() ? tok : null;
    }
    // the member's prefs as the server last answered (null until read) — per uid; a device that is not registered shows both off
    function pushVm() {
      const st = push.state(), pr = S.pushPrefs && S.member && S.pushPrefs.uid === S.member.uid ? S.pushPrefs : null, on = st.state === 'granted' && st.registered;
      // Codex r1 P2-6: inert until THIS visit's permission AND prefs reads succeeded for this member (pushRefresh) — never a guess
      const ready = !!S.member && S.pushReady === S.member.uid;
      return { granted: on, denied: st.state === 'denied', pedidos: on && (pr ? pr.pedidos : true), promociones: on && (pr ? pr.promociones : false), busy: !!(S.pushBusy || S.pushDown || !ready) };
    }
    // the server's prefs, kept per uid — a LATE read never replaces newer committed prefs (Codex r1 P2-6: rev order)
    const keepPrefs = (r) => {
      if (!S.member || !r || r.ok !== true || !r.prefs || !Number.isSafeInteger(r.prefs.rev)) return;
      const cur = S.pushPrefs && S.pushPrefs.uid === S.member.uid && Number.isSafeInteger(S.pushPrefs.rev) ? S.pushPrefs : null;
      if (cur && r.prefs.rev < cur.rev) return;
      S.pushPrefs = { uid: S.member.uid, pedidos: r.prefs.pedidos === true, promociones: r.prefs.promociones === true, rev: r.prefs.rev };
    };
    // «Pedido recibido»: the soft card once per order (decided at its first paint), the order line once push is on
    function pushOrder(od) {
      if (!pushUi()) return {};
      const v = pushVm();
      if (od.pushAsk === undefined) od.pushAsk = push.shouldOffer({ ordersPlaced: 1 });
      if (od.pushAsk) push.markOffered();
      return { pushLine: v.granted && v.pedidos ? CappPush.COPY.orderLinePush : '', pushAsk: od.pushAsk && !v.granted && !v.denied ? CappPush.askHtml() : '' };
    }
    // the screen's visit: the OS permission now (changed in Ajustes?) + the member's prefs from the server
    // Codex r2 P2-6: each visit is a generation — only the CURRENT visit's reads count (a late read of an earlier visit never frees
    // this visit's switches while its own reads are still out)
    let pushVisit = 0;
    async function pushRefresh() {
      const uid = S.member && S.member.uid; if (!uid) return;
      const visit = ++pushVisit;
      S.pushReady = null;   // inert while this visit's reads are out (Codex r1 P2-6)
      const perm = await push.permission();
      let r = null; try { const tok = await tokFor(uid); r = tok && suApi ? await suApi.pushGetPrefs({ idToken: tok }) : null; } catch (_) { r = null; }
      if (dead || !S.member || S.member.uid !== uid || visit !== pushVisit) return;
      // 3a e73a605a2: an unreadable policy (503) ⇒ the switches stay as last known, inert, with no error copy; a good read frees them.
      // Codex r1 P2-6: live only when BOTH reads succeeded; a registered device whose prefs are missing stays inert (never a guess) —
      // a device not yet opted in needs none (its switches are off and ARE the opt-in)
      if (r && r.ok === true) { S.pushDown = false; if (r.prefs) keepPrefs(r); if (perm != null && (r.prefs || !push.state().registered)) S.pushReady = uid; }
      else if (r && r.reason === 'unavailable') S.pushDown = true;
      if (S.tab === 'notifs') renderNow();
    }
    // the person's ONE change (k → val) on the server's prefs, a rev CAS (3a e73a605a2): a stale rev ⇒ the 409's CURRENT prefs are kept
    // and the change is re-applied on them once — never a blind overwrite of what another device set. true | false | null (gone)
    async function pushApply(k, val, base) {
      const uid = S.member.uid; let cur = base;
      for (let i = 0; i < 2; i++) {
        let r = null; try { const tok = await tokFor(uid); r = tok && suApi ? await suApi.pushSetPrefs({ idToken: tok, pedidos: cur.pedidos, promociones: cur.promociones, [k]: val, expected_rev: cur.rev }) : null; } catch (_) { r = null; }
        if (dead || !S.member || S.member.uid !== uid) return null;
        if (r && r.ok === true) { keepPrefs(r); return true; }
        if (!(r && r.reason === 'stale_prefs' && r.prefs)) return false;
        keepPrefs({ ok: true, prefs: r.prefs }); cur = r.prefs;
        if (cur[k] === val) return true;   // another device already set what the person asked for
      }
      return false;
    }
    // opt-in (the card's «Activar avisos», or a switch turned on before push is on): enable, then make sure the person's own choice
    // stands — a register never rewrites existing prefs (3a e73a605a2), so a choice it did not carry is applied by setPrefs
    async function pushEnable(prefs, k) {
      const uid = S.member && S.member.uid; S.pushBusy = true; renderNow();
      const r = await push.enable(prefs, { owner: uid });   // the token is registered FOR uid (Codex r1 P1-1)
      // another identity now: nothing of A's is applied, and a token minted for A while B is here is invalidated at once
      if (dead || !S.member || S.member.uid !== uid) { S.pushBusy = false; if (!dead) pushAuthExit(); return r; }
      let ok = r.ok;
      if (ok) { keepPrefs(r.server); const sp = r.server.prefs; if (sp[k] !== prefs[k]) ok = (await pushApply(k, prefs[k], sp)) === true; }
      S.pushBusy = false;
      if (dead || !S.member || S.member.uid !== uid) return r;
      if (ok) toast(CappPush.COPY.toastOn);   // after opt-in: the toast only (MOCKUP frame 1d)
      else if (r.ok) toast('No se guardó el cambio. Intentá de nuevo.');
      return { ...r, ok };
    }
    async function pushPref(k) {
      if (S.pushBusy || S.pushDown || !S.member || S.pushReady !== S.member.uid) return;
      const v = pushVm(); if (v.denied) return;
      const val = !v[k];
      if (!v.granted) { if (val) await pushEnable({ pedidos: v.pedidos, promociones: v.promociones, [k]: true }, k); renderNow(); return; }   // the switch IS the consent (owner Q4)
      const uid = S.member.uid, pr = S.pushPrefs && S.pushPrefs.uid === uid && Number.isSafeInteger(S.pushPrefs.rev) ? S.pushPrefs : null;
      const base = { pedidos: v.pedidos, promociones: v.promociones, rev: pr ? pr.rev : 0 };
      S.pushBusy = true; S.pushPrefs = { uid, ...base, [k]: val }; renderNow();   // optimistic
      const ok = await pushApply(k, val, base);
      S.pushBusy = false;
      if (ok === null) return;
      if (!ok && S.pushPrefs && S.pushPrefs.rev === base.rev) S.pushPrefs = { uid, ...base };   // never saved ⇒ back to its value
      renderNow(); if (ok !== true) toast('No se guardó el cambio. Intentá de nuevo.');   // G7 frame 1b's words
    }
    function pushAct(a, t) {
      if (a === 'sub-notifs') { if (notifsOk()) nav.go({ name: 'notifs' }); return; }
      if (a === 'notifs-back') { nav.back(); return; }
      if (!pushUi()) return;
      if (a === 'push-later') { push.snooze(); if (S.order) S.order.pushAsk = false; renderNow(); return; }
      if (a === 'push-on') { if (S.pushBusy) return; const od = S.order; pushEnable({ pedidos: true, promociones: false }, 'pedidos').then((r) => { if (od && (r.ok || r.reason === 'denied')) od.pushAsk = false; if (!dead) renderNow(); }); return; }
      if (a === 'push-pref') { if (t.getAttribute('aria-disabled') !== 'true') pushPref(t.dataset.k === 'promociones' ? 'promociones' : 'pedidos'); return; }
      if (a === 'push-settings') { emit('open-os-settings', {}); return; }   // the host opens the phone's Ajustes (owner Q5)
    }
    // a tapped order push: the device's live order ⇒ its screen; else the member's receipt — held until the member is admitted
    // Codex r1 P2-8: a past order not in «Pedidos»' cache is resolved by its OWN detail read (the receipt carries its row's fields);
    // refused / failed ⇒ «Pedidos» (honest, nothing guessed)
    function pushTapRun() {
      const id = S.pushTap; if (!id || !S.member) return;
      S.pushTap = null;
      const od = activeOrder();
      if (od && od.order_id === id) { nav.go({ name: 'order' }); return; }
      if (receiptRowOf(id)) { nav.go({ name: 'receipt', oid: id }); return; }
      const uid = S.member.uid;
      readReceipt(id).then((d) => { if (dead || !S.member || S.member.uid !== uid) return; if (d) nav.go({ name: 'receipt', oid: id }); else nav.tab({ name: 'orders' }); });
    }
    // bounded (3 s) — a hung network never holds the sign-out; the phone's invalidation already ran (it never waits on the server) and
    // what the server has not confirmed stays in the core's durable record (Codex r1 P1-2)
    // G5 (PLAN-capp-multitab-gate-r7 §4, ✓366-5): the exit waits for the PHONE's invalidation of every owed token (the core's durable
    // owed record), on its own bound — a timeout is a failure; false ⇒ the exit is REFUSED (the record stays, the next exit retries). The
    // server's unregister keeps running on its own, best-effort, and never gates the exit
    async function pushForget() {
      if (!push || !push.available()) return true;
      S.pushPrefs = null; S.pushReady = null;
      push.forget().catch(() => {});
      const ok = await Promise.race([push.nativeDone().then((x) => x === true, () => false), new Promise((r) => T.setTimeout(() => r(false), 3000))]);
      return ok && !push.owed();
    }
    // Codex r1 P1-4: THE one auth-transition hook — every way an identity ends (the shell's sign-out, the SDK's own sign-out ⇒ guest,
    // a uid switch, a session without its completion mark) forgets the device's live token for ITS owner: whenever the session is no
    // longer an admitted member who owns it. Push never shipped before the owner field, so a token with no owner is no one's here
    function pushAuthExit() {
      const c = runtime.push === true && SU ? pushCore() : null;
      if (!c || !c.available()) return Promise.resolve(true);
      if (c.owed()) return pushForget();   // G5: an invalidation still owed (a failed one, or before a restart) — checked FIRST, every exit
      if (!c.held().live) return Promise.resolve(true);
      const u = auth && auth.user ? auth.user() : null, owner = c.held().owner;
      if (!signingOut && u && u.uid && owner === u.uid && S.member && S.member.uid === u.uid && completeUid() === u.uid) return Promise.resolve();
      return pushForget();
    }
    // the held invalidations (an app closed mid-sign-out), retried after the first paint and never awaited by anything: ≤ 8 records
    // (the core's PENDING_MAX), the whole retry capped at 5 s — the server step goes only under each record owner's own session
    // Codex #531 P1-2 — ONE rule, at the one admission (applyMember): a DIFFERENT member is never admitted while a previous member's
    // phone invalidation is owed (her token may still reach this phone: the server's copy can only be removed under her own session,
    // and a register moves the token to its new owner only once he opts in). The restart cover stays and the core's settle() is
    // retried (offline ⇒ it waits: nothing can be ordered offline anyway); admitted once the phone's step has succeeded. The SAME
    // member returning resumes at once (her debt keeps its background retry). owed.owner null (a deleted account's debt) is no one's
    const OWED_RETRY_MS = [0, 2000, 10000, 30000];
    let owedP = null;
    // Codex #534 #2: the phone's step is owed AND a record whose SERVER half is still owed belongs to someone else (a deletion's records are
    // server-done: nothing of hers can be delivered, so they never hold anyone; an ownerless record with its server half owed still does)
    function owedOther(uid) { const c = runtime.push === true && SU ? pushCore() : null; return !!(c && c.available() && c.owed()) && c.owedTo().some((o) => o !== uid); }
    function owedHold(p) {
      if (!owedOther(p.uid)) { owedLift(); return false; }
      const h = owedP = { uid: p.uid }; memberGen++; swap('switch');
      const step = (i) => T.setTimeout(async () => {
        if (dead || leaving || gate === 'sealed' || owedP !== h) return;
        const c = pushCore();
        await Promise.race([c.settle().then(() => c.nativeDone(), () => false), new Promise((r) => T.setTimeout(r, 8000))]);
        if (dead || leaving || gate === 'sealed' || owedP !== h) return;
        if (owedOther(h.uid)) { step(Math.min(i + 1, OWED_RETRY_MS.length - 1)); return; }
        owedLift(); applyMember(p);
      }, OWED_RETRY_MS[i]);
      step(0);
      return true;
    }
    function owedLift() { if (!owedP) return; owedP = null; if (!leaving && gate !== 'sealed') swap(null); }
    function pushSettleSoon() {
      const c = runtime.push === true && SU ? pushCore() : null;
      if (!c || !c.available() || !c.held().pending) return;
      T.setTimeout(() => { if (!dead) Promise.race([c.settle().catch(() => {}), new Promise((r) => T.setTimeout(r, 5000))]); }, 0);
    }
    function startAuth() {
      if (!SU || fbAuth || dead) return;
      const CappAuthFirebase = pick(o, 'CappAuthFirebase', './capp-auth-firebase.js'), CappAuthState = pick(o, 'CappAuthState', './capp-auth-state.js'), CappSignup = pick(o, 'CappSignup', './capp-signup.js'), CappSignupApi = pick(o, 'CappSignupApi', './capp-signup-api.js');
      suMod = CappSignupApi;
      fbAuth = CappAuthFirebase.createFirebaseAuth({ config: SU.firebase, loadSdk: o.loadSdk });
      auth = CappAuthState.createAuthState({ subscribe: fbAuth.subscribe, timers: T });
      auth.onChange((st) => {
        storeAuth();
        if (S.xorder && !xLive(S.xorder.gen, S.xorder.uid)) { xDrop(); if (S.tab === 'xorder' && !S.store) nav.tab({ name: 'orders' }); }   // Codex #494 #1
        // r3 (owner 11-19): a member ADMITTED here left — a sign-out (ours or the SDK's) or another account — ⇒ the restart, never an
        // in-place reset (the push exit first: the device forgets her token while a session still can)
        const u0 = st === 'member' && auth.user ? auth.user() : null;
        if (seenUid && st === 'guest') { leave('signout', null, () => pushAuthExit()); return; }
        if (seenUid && u0 && u0.uid && u0.uid !== seenUid) { const nu = u0.uid; leave('switch', nu, () => switchPre(nu)); return; }
        if (st === 'guest') settleOwner(null);
        if (st === 'guest') { CappDeviceAccount.forgetProfile(storage); clearComplete(); pushAuthExit(); pushSettleSoon(); }   // a CONFIRMED sign-out: no personal data stays on show
        if (st !== 'member') { owedLift(); dropMember(); schedule(); return; }
        const u = auth.user && auth.user();
        // Codex G7 r1 #2: a cached profile of ANOTHER uid than the session's is purged (never shown, never kept)
        { const pk = CappDeviceAccount.peekProfile(storage); if (pk && u && u.uid && pk.uid !== u.uid) CappDeviceAccount.forgetProfile(storage); }
        // the sheet in progress owns its outcome: a member only at «Listo» (its 'signed-in'), never by the SDK's callback mid-flow
        if (signup && signup.state.open) { schedule(); return; }
        if (ownSignIn && u && u.uid === ownSignIn) { schedule(); return; }   // Codex #427 #2: so is this tab's own offer sign-in (never a follower's drop)
        // a RESTORED session without THIS uid's completion mark: never a member; signed out (a rejected sign-out is retried at the next
        // restore — nothing is cleared until the 'guest' callback confirms it)
        // (Codex r1 P1-4: the device's token is forgotten FIRST, while this session's token is still valid — bounded, then signed out)
        // C4: ANOTHER tab's sign-in still in progress (a fresh pending marker for this very user): never admitted here, never signed out —
        // its «Listo» stamps the device (this tab follows by reload), its cancel signs it out there; past the TTL it is undone here, scoped
        const inFlight = !!(u && u.uid && completeUid() !== u.uid && pendingFresh(u.uid));
        if (inFlight && seenUid) { leave('signout', null, () => pushAuthExit()); return; }
        if (inFlight) { dropMember(); schedule(); return; }
        if (u && u.uid && completeUid() !== u.uid) pendingDropStale(u.uid);   // an abandoned marker (past the TTL) goes with the undo below
        if (u && u.uid && completeUid() !== u.uid && seenUid) { const x = u.uid; leave('signout', null, () => pushAuthExit().then((ok) => (ok === false ? false : fbAuth.signOutIf(x).then(() => true, () => true)))); return; }
        if (u && u.uid && completeUid() !== u.uid) { const x = u.uid; dropMember(); pushAuthExit().then((ok) => { if (ok !== false) return fbAuth.signOutIf(x).catch(() => {}); }); schedule(); return; }
        if (u && u.uid) settleOwner(u.uid);   // r3: her completion mark names her ⇒ the device's data is checked against the stamp
        // a session the SDK RESTORED (no sheet ran): the cached profile of THIS uid, at once (cached-first)
        // a token another person owns (a live switch, OR a cold restore as someone else — Codex r1 P1-4) is forgotten before admission
        { const c = runtime.push === true ? pushCore() : null, h = c && c.available() ? c.held() : null; if (h && h.live && h.owner !== (u && u.uid)) pushForget(); }
        if (u && u.uid && (!S.member || S.member.uid !== u.uid)) { ownBy(u.uid); const c = CappDeviceAccount.readProfile(storage, u.uid); applyMember(c || { uid: u.uid }); pushSettleSoon(); return; }
        pushSettleSoon();
        schedule();
      });
      // the sheet's own host: an .app layer (the theme tokens live on .app) OUTSIDE the store mount's #app, transparent until open
      const host = doc.createElement('div'); host.className = 'app su-host'; host.id = 'su-host';
      (app.parentNode || doc.body).appendChild(host);
      const syncDark = () => { host.classList.toggle('dark', app.classList.contains('dark')); host.classList.toggle('desk', app.classList.contains('desk')); };   // D-2: the sheet follows the viewport too
      syncDark();
      signup = CappSignup.createSignup({ doc, host: { addEventListener: (...a) => host.addEventListener(...a), contains: (n) => host.contains(n), querySelector: (q) => host.querySelector(q), set innerHTML(v) { syncDark(); host.classList.toggle('open', !!v); host.innerHTML = v; }, get innerHTML() { return host.innerHTML; } },
        api: (suApi = CappSignupApi.createSignupApi({ endpoints: SU.endpoints, fetch: o.signupFetch, timers: T })), auth: fbAuth, pending: pendingMark, memberToken: (uid) => ownedMemberToken(uid), google: o.google || null, timers: T, now: nowMs,
        ...(runtime.intlPhone === true ? { intlPhone: true, CappPhone: typeof CappPhone !== 'undefined' ? CappPhone : o.CappPhone } : {}),   // part B (b): the in-sheet country pane
        openDocument,   // C-2: the sheet's «Términos» / «Política de privacidad» open through the shell's ONE opener
        onEvent: (n, d) => { if (n === 'signed-in') signedIn(d); } });
      // Codex r1 P2-7: the push core (and its TAP listener) at startup — a cold start from a tapped push lands on Inicio and the tap
      // is queued (S.pushTap) until the member is admitted
      if (runtime.push === true) pushCore();
    }
    function settleRet(rid, out) {
      const a = S.retAssoc; if (!a || a.rid !== rid) return;
      let done = false; try { done = CappShell.settleHandoff(storage, out, a.handoff); } catch (_) { done = false; }
      if (done) S.retAssoc = null;
    }
    function unmountStore() {
      const st = S.store; if (!st) return;
      if (availTimer !== null) { T.clearInterval(availTimer); availTimer = null; }
      availSeq++; if (typeof st.unwatch === 'function') st.unwatch(); st.ui.destroy(); S.store = null; rebuild = true;   // #app holds the store's markup: the next shell paint rebuilds it
    }

    // ── D-4a: reflection (pathname only) + one cold hydration, cancelled by any user navigation (Codex r2 #5) ──
    function replacePath(path) {
      if (!routing || typeof path !== 'string') return;
      try { if (path !== win.location.pathname) win.history.replaceState(win.history.state, '', path + win.location.search + win.location.hash); } catch (_) { /* never breaks the app */ }
    }
    function pathNow() {
      try {
        if (S.store) return CappRoutes.format({ name: 'store', rid: S.store.rid, ...storeRoute });
        if (S.neutral) return '/';
        // the order screen lives on its order flow's URL (D-3 r3 table: «Checkout, tip, outcome and tracker» = /r/{rid}/pago)
        if (S.tab === 'order' && S.order) return CappRoutes.format({ name: 'store', rid: S.order.rid, step: 'pago' });
        if (S.tab === 'receipt' || S.tab === 'xorder') return CappRoutes.format({ name: 'orders' });   // V-3 (b): the cross-device view is a step of «Pedidos» too   // a past order's receipt is a step of «Pedidos» (no URL of its own)
        if (S.tab === 'addresses' || S.tab === 'addredit') return CappRoutes.format({ name: 'account' });   // C-DIR-1: «Direcciones» is a step of «Cuenta» (no URL of its own); V-10 its edit step too
        if (S.tab === 'cards') return CappRoutes.format({ name: 'account' });   // C-3: «Tarjetas guardadas» is a step of «Cuenta» (no URL of its own)
        if (S.tab === 'notifs' || S.tab === 'delacct' || S.tab === 'legal') return CappRoutes.format({ name: 'account' });   // «Notificaciones» is a step of Cuenta (no URL of its own)
        return CappRoutes.format({ name: S.tab === 'search' ? 'search' : S.tab === 'account' ? 'account' : S.tab === 'orders' ? 'orders' : 'home' });
      } catch (_) { return null; }   // an id outside the ONE domain is never written: the URL stays as it is
    }
    function reflect() { setTitle(); if (routing && booted && !pendingRoute) replacePath(pathNow()); }   // never before the boot's hydration decision
    // C-6a (D-3 r3 §0): the tab title follows the screen, with the URL — «Thing — what it is · Sherpa» (CappHome.titleOf, the copy)
    function titleNow() {
      const platform = dir.view().platform;
      if (S.store) {
        const row = dir.view().rows.find((r) => r.rid === S.store.rid), st = storeRoute || {};
        let dish = null; if (st.step === 'plato' && st.dish) { try { const d = S.store.ui.menu.dish(st.dish); dish = d ? d.name : null; } catch (_) { dish = null; } }
        return CappHome.titleOf({ screen: 'store', step: st.step, store: (row && row.entry && row.entry.name) || '', dish, platform });
      }
      if (S.tab === 'order' && S.order) return CappHome.titleOf({ screen: 'order', status: S.order.status });
      if (S.tab === 'orders' || S.tab === 'receipt' || S.tab === 'xorder') return CappHome.titleOf({ screen: 'orders' });
      if (S.tab === 'search') return CappHome.titleOf({ screen: 'search', q: S.q || '' });
      if (S.tab === 'account' || S.tab === 'addresses' || S.tab === 'addredit' || S.tab === 'cards' || S.tab === 'delacct' || S.tab === 'legal') return CappHome.titleOf({ screen: 'account' });
      if (S.tab === 'notifs') return CappHome.titleOf({ screen: 'notifs' });
      return CappHome.titleOf({ screen: 'home', platform });
    }
    // C-6b: a dish row's ‹ › follow its scroll — ‹ off at the start, › off at the end (or with nothing to scroll): never a dead arrow
    function rowArrows(row) {
      for (const r of row ? [row] : [...app.querySelectorAll('.hsec .hrow.dishes')]) {
        const sec = r.closest('.hsec'), prev = sec && sec.querySelector('[data-act="rowprev"]'), next = sec && sec.querySelector('[data-act="rownext"]');
        if (prev) prev.disabled = !(r.scrollLeft > 0);
        if (next) next.disabled = !(r.scrollLeft + r.clientWidth < r.scrollWidth - 1);
      }
    }
    const onRowScroll = (e) => { const r = e.target; if (r && r.classList && r.classList.contains('hrow') && r.classList.contains('dishes')) rowArrows(r); };
    if (app && typeof app.addEventListener === 'function') app.addEventListener('scroll', onRowScroll, true);
    function setTitle() { try { const t = titleNow(); if (doc && typeof t === 'string' && doc.title !== t) doc.title = t; } catch (_) {} }
    // a user navigation cancels BOTH held intents — the cold link (pendingRoute) and the deferred /pago (awaitOrderRoute, Codex Pedidos r3)
    function cancelRoute() { if (pendingRoute || awaitOrderRoute) { pendingRoute = null; awaitOrderRoute = null; navGen++; } }
    function subscribeMenu(rid) { if (!subscribed.has(rid)) { subscribed.add(rid); cache.seed(rid, readJ(MENU_KEY(rid))); cache.subscribe(rid, () => { schedule(); checkHeld(); tryRoute(); }); } }
    function hydrate() {
      const r = CappRoutes.parse(bootPath);
      if (!r) { replacePath('/'); return; }   // unknown ⇒ Inicio, silently (no new copy)
      if (r.name === 'search' || r.name === 'account' || r.name === 'orders') { nav.tab({ name: r.name }); return; }
      if (r.name !== 'store') return;
      // a reload on an active order's own URL ⇒ its order screen (the device's record), never a fresh checkout
      if (r.step === 'pago' && activeOrder() && S.order.rid === r.rid) { if (ssGet() === 'link') entryLink = true; quietly(() => { if (nav.tab({ name: 'orders' })) nav.go({ name: 'order' }); }); return; }   // V-11: a reload onto the link's order stays in its world
      // Codex Pedidos r2: the device's record for THIS store whose owner is not resolved yet (a member session restoring) ⇒ the route
      // decision WAITS for the identity (identityChanged), then lands on the order or falls back to the store
      if (r.step === 'pago' && S.order && S.order.rid === r.rid && ownerNow() === null && !CappOrder.FINAL.has(S.order.status)) { awaitOrderRoute = { r, gen: navGen }; return; }
      pendingRoute = { r, gen: ++navGen, mounted: false };
      subscribeMenu(r.rid); cache.get(r.rid);
      tryRoute();
    }
    // every async continuation re-checks the generation: a stale directory / menu / adoption result never acts
    function tryRoute() {
      const p = pendingRoute; if (!p || p.gen !== navGen || dead) return;
      if (p.mounted) { continueRoute(p); return; }
      const rid = p.r.rid, st = dir.state(rid), v = dir.view(), e = cache.peek(rid);
      // CONFIRMED absence only: tombstoned, or a fresh COMPLETE directory that does not list it; offline / 503 / partial / cold /
      // expired eligibility / the missing endpoint are unverified ⇒ the link stays pending (and retries with every update)
      if (st === 'gone' || (st === 'unknown' && v.verified && !v.partial && !v.pending)) { pendingRoute = null; replacePath('/'); if (!S.store) renderNow(); return; }
      if (st === 'enterable' && e && e.body) {
        p.mounted = true; hydrating = true;
        let ok = false; try { ok = nav.go({ name: 'store', rid, dish: null }, saveScreen()); } finally { hydrating = false; }
        if (!ok || !S.store || S.store.rid !== rid || p.gen !== navGen) { if (pendingRoute === p) pendingRoute = null; reflect(); return; }
        enterLink();   // V-11: the cold link reached its store — the link world begins
        continueRoute(p);
      }
    }
    function continueRoute(p) {
      const st = S.store; if (!st || st.rid !== p.r.rid || p.gen !== navGen) { if (pendingRoute === p) pendingRoute = null; return; }
      const step = p.r.step;
      if (step === 'plato') {
        // Codex r2 NEW P2: the dish is resolved against the VERIFIED FRESH body — the staged adoption body, else the mounted one once
        // orderable; only a presentation body so far ⇒ wait (watchMenu calls back)
        const fresh = st.adopt || (st.ui.orderable() ? st.body : null);
        if (!fresh) return;
        let has = false; try { has = !!CappMenu.adaptMenu(fresh).dish(p.r.dish); } catch (_) { has = false; }
        pendingRoute = null;
        if (!has) { storeRoute = { step: 'store' }; reflect(); return; }
        // Codex code r1 P2: a staged CHANGED body under a lock can't be adopted now ⇒ stay PENDING (never open on stale prices);
        // retried on every store report / menu update until the lock resolves
        if (st.adopt && st.ui.lockedNow && st.ui.lockedNow()) { pendingRoute = p; return; }
        const cur = st.adopt ? adoptInto(st) : st;
        if (cur && cur.ui) cur.ui.resumeTo('plato', p.r.dish);
        reflect(); return;
      }
      // Codex code r1 P2: /pago on a PRESENTATION menu (not orderable, no lock) can't run yet ⇒ keep the intent; the fresh menu
      // (watchMenu ⇒ tryRoute) runs it. A lock runs now (recoverLocked needs no fresh menu)
      if (step === 'pago' && !st.ui.orderable() && !(st.ui.lockedNow && st.ui.lockedNow())) return;
      pendingRoute = null;
      if (step === 'pedido' || step === 'pago') st.ui.resumeTo(step);
      reflect();
    }
    let reorderGen = 0;   // C-3r v2: the «Volver a pedir» tap generation — any navigation (onShow) and any cart action advance it
    // ── the shell navigation (one history owner) ──
    const nav = CappShellNav.createShellNav({ win, home: { name: 'home' },
      onShow: (entry, x) => {
        if (mixOut()) return;   // Codex #523: a link, a push tap or a store mount never opens under a mixed identity
        if (!hydrating && !navQuiet && ['home', 'search', 'orders', 'account'].includes(entry.name)) leaveLink();   // V-11: an app tab leaves the link world
        if (!hydrating) cancelRoute();   // any user navigation cancels a pending cold link
        reorderGen++;   // … and voids a «Volver a pedir» tap still awaiting its receipt (Codex backfill P2: a round trip to the same tab)
        if (entry.name !== 'xorder') xDrop();   // V-3 (b) + Codex #494 #4/#5: memory-only — a tracker AND a pending «Ver seguimiento» read end on any navigation, before every early return
        if (entry.name === 'store') { storeRoute = { step: 'store' }; if (!mountStore(entry)) T.setTimeout(() => nav.back(), 0); else if (S.reopenCart === entry.rid && S.store) { S.reopenCart = null; clearHandoff(); S.store.ui.openCart(); S.store.ui.resumeVerification(); } else if (S.reorderOpen === entry.rid && S.store) { S.reorderOpen = null; S.store.ui.openCart(); toast('Pedido cargado en tu carrito'); } reflect(); return; }
        if (entry.name !== 'store') { S.reorder = null; S.held = null; S.carry = null; }
        if (entry.name !== 'delacct' && S.del) { S.del = null; unguardDel(); }   // C-1: the step's state is made at each open and dropped on leave
        if (entry.name !== 'addredit' && S.aedit && !aeditBusy()) aeditDrop();   // V-10: made at each open, dropped on leave
        if (entry.name !== 'addresses' && S.addrErr === 'dir') S.addrErr = null;   // r3: the sand line leaves with its list   // the customer went elsewhere: a held tap / «Volver a pedir» is void (Codex VP r2 #3)
        if (entry.name === 'order') { S.tab = 'order'; resumeOrder(); renderNow(); return; }
        if (entry.name === 'addresses') { if (!(S.member && S.book)) { T.setTimeout(() => nav.tab({ name: 'account' }), 0); return; } S.tab = 'addresses'; dirShown = CappHome.bookOrder(S.book.addresses, S.book.sel); renderNow(); return; }   // C-DIR-1: frozen per open, in use first
        if (entry.name === 'addredit') { if (!(S.member && S.book && S.aedit)) { T.setTimeout(() => nav.tab({ name: 'account' }), 0); return; } S.tab = 'addredit'; renderNow(); return; }   // V-10: no edit open ⇒ Cuenta
        if (entry.name === 'cards') { if (!cardsOn()) { T.setTimeout(() => nav.tab({ name: 'account' }), 0); return; } S.tab = 'cards'; cardsLoad(false); renderNow(); return; }   // C-3: one read per open
        if (entry.name === 'legal') { S.tab = 'legal'; renderNow(); askLegal(); return; }   // C-2: a step of Cuenta (members and guests)
        if (entry.name === 'delacct') { if (!delOn()) { T.setTimeout(() => nav.tab({ name: 'account' }), 0); return; } S.tab = 'delacct'; S.del = delOpen(); renderNow(); return; }   // C-1: dark ⇒ bounce
        if (entry.name === 'xorder') { if (!S.xorder) { T.setTimeout(() => nav.tab({ name: 'orders' }), 0); return; } S.tab = 'xorder'; renderNow(); return; }
        if (entry.name === 'receipt') { if (!openReceipt(entry.oid)) { T.setTimeout(() => nav.tab({ name: 'orders' }), 0); return; } S.tab = 'receipt'; renderNow(); return; }
        if (entry.name === 'notifs') { if (!notifsOk()) { T.setTimeout(() => nav.back(), 0); return; } S.tab = 'notifs'; if (pushUi()) pushRefresh(); renderNow(); return; }
        if (entry.name === 'orders') { S.tab = 'orders'; guestRefresh(); loadOrders(); resumeOrder(); dir.visit(); renderNow(); return; }
        S.tab = entry.name; dir.visit(); dir.revalidate(); loadMenus();
        renderNow(x && x.restored ? x.restored : null);
      },
      onLeave: () => unmountStore() });

    // a store / dish tap: in now when eligible with a menu in hand; otherwise HELD until both (or released by a tombstone / failure)
    function enter(rid, dish) {
      cancelRoute();   // a tap is a user navigation
      if (S.reorder && S.reorder.rid !== rid) S.reorder = null;   // «Volver a pedir» belongs to ITS store's tap only
      if (S.carry && S.carry.rid !== rid) S.carry = null;
      if (dir.state(rid) === 'gone') return;
      S.held = { rid, dish: dish || null }; S.heldErr = false;
      { const pe = cache.peek(rid); if (pe && pe.state === 'failed') cache.get(rid); }   // frame 15: a failed menu is re-fetched before its sheet is ever shown
      if (checkHeld()) return;
      renderNow();   // the drawn pressed state
      if (dir.state(rid) !== 'enterable') dir.revalidate();
      cache.get(rid);
    }
    function checkHeld() {
      const h = S.held; if (!h || S.store) return false;
      if (gate === 'held') return false;   // r3: a gated boot holds the tap (pressed) until its identity settles (settleOwner)
      const st = dir.state(h.rid), e = cache.peek(h.rid);
      if (st === 'unknown' && dir.view().phase === 'cold') return false;   // the directory has not answered yet (a return entered at boot): wait
      if (st === 'gone' || st === 'unknown') { S.held = null; S.reorder = null; S.carry = null; schedule(); return false; }
      if (st === 'enterable' && e && e.body) {
        S.held = null;
        if (S.q && S.tab === 'search') remember(S.q);
        nav.go({ name: 'store', rid: h.rid, dish: h.dish }, saveScreen());
        return true;
      }
      // S7a-2 frame 15: an enterable store whose menu did not load (no load in flight) ⇒ the app's error sheet over Inicio, the row
      // kept in its pressed state; «Reintentar» re-fetches (the hold stays), «Cerrar» releases it
      if (st === 'enterable' && e && e.state === 'failed' && !cache.pending(h.rid)) { if (S.layer !== 'menuerr') openLayer('menuerr'); return false; }
      const v = dir.view();
      if (st !== 'enterable' && v.failed && !v.pending) { S.held = null; S.reorder = null; S.carry = null; S.heldErr = true; schedule(); }   // r3.3-F1: frame 7 for the held tap
      return false;
    }
    dir.subscribe(() => { loadMenus(); checkHeld(); schedule(); tryRoute(); });
    function remember(q) { const t = String(q).trim(); if (!t) return; S.recent = [t, ...S.recent.filter((x) => x !== t)].slice(0, RECENT_MAX); writeJ(RECENT_KEY, S.recent); }

    // ── render: the shell screens (a mounted store owns #app) ──
    // ── «PEDIDOS» (v6 ordersHtml; NOTE-capp-pedidos-build + the advisor's rulings): the member's orders from getMyOrders (member-only,
    // the token in its header; a guest has none) + THIS device's active order (S.order, its local record). One read per visit, newest
    // first, generation-guarded (a sign-out / switch mid-read never paints another member's rows) ──
    let ordersGen = 0;
    // Codex Pedidos r1: requests AND results are bound to the ADMITTED uid — every identity transition invalidates them (identityChanged);
    // before admission (an unresolved / restoring session) nothing is declared: the screen WAITS and loads once the member is admitted.
    // ONE page of 20 (advisor ruling: v6 draws no «load more»; next_cursor is not followed)
    async function loadOrders() {
      const gen = ++ordersGen, who = ownerNow();
      if (who === null || (authNow() === 'member' && !S.member)) { S.ordersRead = { phase: 'loading', active: [], past: [], who: null }; return; }   // wait for admission
      if (!S.member || !suApi || !fbAuth) { S.ordersRead = { phase: 'ready', active: [], past: [], who }; return; }   // a guest: no history
      const uid = S.member.uid;
      S.ordersRead = { phase: 'loading', active: [], past: [], who };
      const tok = await ownedMemberToken(uid);
      const r = tok ? await suApi.getMyOrders({ idToken: tok, limit: 20 }) : { ok: false, reason: 'unauthenticated' };
      const cur = auth && auth.user ? auth.user() : null;   // the uid it was issued for = the CURRENT admitted one AND the SDK's session
      if (dead || gen !== ordersGen || !S.member || S.member.uid !== uid || !cur || cur.uid !== uid) return;   // another identity now: not theirs
      S.ordersRead = r.ok ? { phase: 'ready', active: r.active, past: r.past, who } : { phase: 'error', active: [], past: [], who };
      if (S.tab === 'orders' && !S.store) renderNow();
      if (r.ok) { prefetchReceipts(); readPedidosRatings(); }
    }
    const DAYS3 = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'], MON3 = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
    function hnParts(ms) {
      try { const p = {}; for (const x of new Intl.DateTimeFormat('en-US', { timeZone: 'America/Tegucigalpa', year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms))) p[x.type] = x.value;
        return { y: +p.year, mo: +p.month, d: +p.day, wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday), h: +p.hour % 24, mi: +p.minute }; } catch (_) { return null; }
    }
    // v6's own formats: fmtT «7:05 p.m.» (P:1187), an order's `when` «hoy · 7:05 p.m.» / «sáb 11 oct · …», a row's date «Sáb 11 oct»
    const fmtT = (h, m) => `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'a.m.' : 'p.m.'}`;
    const dayText = (p) => `${DAYS3[p.wd]} ${p.d} ${MON3[p.mo - 1]}`;
    function whenOf(ms) { const p = hnParts(ms), n = hnParts(Number(nowMs())); if (!p) return null; return `${n && p.y === n.y && p.mo === n.mo && p.d === n.d ? 'hoy' : dayText(p)} · ${fmtT(p.h, p.mi)}`; }
    function dateOf(ms) { const p = hnParts(ms); if (!p) return null; const t = dayText(p); return t[0].toUpperCase() + t.slice(1); }
    function ordersVm(rows) {
      const storeOfRid = (rid) => { const r = rows.find((x) => x.rid === rid); return r ? CappHome.storeOf(r) : null; };
      const rd = S.ordersRead && S.ordersRead.who === ownerNow() ? S.ordersRead : { phase: 'loading', active: [], past: [] };
      const local = activeOrder();
      const statusText = (status, mode) => { const v = CappOrder.fromTracking({ status }, mode); return v ? CappOrder.statusCopy({ status: v.status, mode, storeName: '' }).t || '' : ''; };
      const active = [];
      // the server's own row, when it lists this order: its items_text verbatim wins over the device snapshot (Codex Pedidos r1 #5)
      const twin = local ? rd.active.concat(rd.past).find((r) => r.order_id === local.order_id) : null;
      // Codex Pedidos r2 P2: the device's order reached a FINAL state ⇒ the same order's cached server row (still «active» there) is stale
      const finalId = S.order && S.order.owner && S.order.owner === ownerNow() && CappOrder.FINAL.has(S.order.status) ? S.order.order_id : null;
      if (local) { const st = storeOfRid(local.rid); if (st) active.push({ store: st, oid: local.order_id, numText: local.display_number ? `Orden #${local.display_number}` : null, whenText: whenOf(local.placedAt),
        total: local.total, itemsLine: twin && typeof twin.items_text === 'string' ? twin.items_text : (local.lines || []).map((d) => `${d.n}× ${d.name}`).join(', '), statusText: local.scheduled ? CappOrder.SCHED.C.t : CappOrder.statusCopy({ status: local.status || 'new', mode: local.mode, driver: local.driver, stacked: local.stacked, storeName: local.storeName }).t, trackable: true }); }
      for (const r of rd.active) {
        if ((local && r.order_id === local.order_id) || r.order_id === finalId) continue;
        const st = storeOfRid(r.restaurant); if (!st) continue;   // a store the directory no longer lists: not drawn (reported)
        active.push({ store: st, oid: r.order_id, numText: r.display_number ? `Orden #${r.display_number}` : null, whenText: whenOf(r.ts), total: r.total, itemsLine: r.items_text, statusText: CappOrder.PRE_LIVE.has(r.status) ? (r.status === 'pending_payment' ? CappOrder.PAYPEND.t : CappOrder.SCHED.C.t) : statusText(r.status, r.order_type || 'delivery'), ...(r.status === 'pending_payment' ? { payNote: CappOrder.PAYPEND.line } : {}), trackable: !!(S.member && suApi && fbAuth) && (!CappOrder.PRE_LIVE.has(r.status) || r.status === 'pending_payment') });   // V-3 (b): «Ver seguimiento» reads its receipt · Codex #494 #3: a pre-live order has no tracker and is never shown as done (pending_payment: no line yet — owner mockup owed)
      }
      const past = rd.past.map((r) => { const st = storeOfRid(r.restaurant); return st ? { store: st, oid: r.order_id, dateText: dateOf(r.ts), total: r.total, itemsLine: r.items_text, again: reorderable(recipeOf(r.items, r.recipe_format)), rateHtml: rowRateHtml(r) } : null; }).filter(Boolean);
      const again = rd.phase === 'ready' ? againGroups(rows, rd.past) : [];
      // V-3 (c) frame 3: a GUEST's list is THIS phone's snapshot (no server history) — the live order stays the active card above; every
      // other row is past, with ONE exception line when it is not a plain finished order: «Cancelado», or «Sin seguimiento» + the last
      // status the phone OBSERVED (past tense) when the phone can no longer follow it — never a delivery it did not see
      if (ownerNow() === 'guest') {
        const gp = guestOrdersRead().filter((g) => !(local && g.order_id === local.order_id)).map((g) => {
          const st = storeOfRid(g.rid); if (!st) return null;
          const x = g.last_status === 'cancelled' ? ['Cancelado'] : CappOrder.FINAL.has(g.last_status) || guestHeld(g.order_id) ? null : ['Sin seguimiento', CappOrder.pastStatusText(g.last_status, g.type)];
          return { store: st, oid: g.order_id, dateText: dateOf(g.placed_at), total: g.total, itemsLine: g.items_line, again: false, guest: true, x };
        }).filter(Boolean);
        return { phase: 'ready', active, past: gp, againReady: false, again: [], guest: true };
      }
      return { phase: rd.phase, active, past, againReady: past.some((p) => p.again), again };
    }
    // MOCKUP-capp-native-store-update state 1 (owner: A + B): the INSTALLED app with a store, when the host says a newer store build
    // exists (o.updateAvailable — the «latest native build» signal; none wired yet ⇒ never shown). A (Inicio line): hidden by the
    // customer's tap until the next local day; B (Cuenta row): while the update exists
    const UPD_KEY = 'capp:update_hidden_day';
    const dayOf = (ms) => { try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Tegucigalpa', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms)); } catch (_) { return null; } };
    const updateOn = () => { try { return !!runtime.store && typeof o.updateAvailable === 'function' && o.updateAvailable() === true; } catch (_) { return false; } };
    function updateVm() {
      if (!updateOn()) return { updateLine: false, updateRow: null };
      let hidden = null; try { hidden = storage && storage.getItem(UPD_KEY); } catch (_) { hidden = null; }
      return { updateLine: hidden !== dayOf(Number(nowMs())), updateRow: runtime.store.name };
    }
    // the top bar's two live facts — ONE source for Inicio's vm and the store page's bar (C-6c)
    const addrVm = () => { const sv = savedInUse(), busy = !!S.addrPick || gate === 'held'; return sv ? { short: sv.label, line: `${sv.label} · ${sv.detected}`, busy } : { short: 'Tu ubicación', line: S.loc ? 'Tu ubicación' : bookLoad() === 'pending' ? 'cargando tu dirección' : 'Agregá tu dirección', busy }; };   /* book-state Q4 (a): the SPOKEN label while the book loads — nothing changes on screen */   // r3: busy = a pick in flight (the pill waits)   // v6 :1507-1508
    const memberInitial = () => (authNow() === 'member' && S.member && S.member.name ? String(S.member.name).trim().charAt(0).toUpperCase() || null : null);
    // C-6c (D-3 r3 frame 2a): the desktop store page carries the shell's top bar — no tab is current there
    const storeChrome = () => CappHome.desknavHtml({ tab: 'store', q: '', addr: addrVm(), memberInitial: memberInitial(), entry: entryOf() });
    // C-1a (PLAN-capp-c1-build r0 §3, no pop-in): a Home card's rating is FROZEN for the visit — taken the first time that card is
    // painted in this Home visit (a cold list paints each card WITH its rating in one shot); a revalidation that brings new ratings
    // while Home stays visible inserts nothing; the next Home entry (any other tab rendered in between) adopts them
    let homeSeen = null;
    function seenRatingsOf(r) {
      if (!homeSeen.has(r.rid)) homeSeen.set(r.rid, r.entry && r.entry.ratings && typeof r.entry.ratings === 'object' ? r.entry.ratings : null);
      return homeSeen.get(r.rid);
    }
    function vm() {
      const v = dir.view();
      if (S.tab !== 'home') { homeSeen = null; pvVisit = null; S.pvPage = 0; } else if (!homeSeen) homeSeen = new Map();   // C1b-P3: the «Para vos» page is per visit too
      const rows = S.heldErr ? [] : v.rows.map((r) => {
        const cfg = cfgOf(r.entry) || {}, e = cache.peek(r.rid);
        return { ...r, cfg, view: viewOf(r.rid, r.entry), menuState: e ? e.state : null, held: !!S.held && S.held.rid === r.rid, ...(homeSeen ? { seenRatings: seenRatingsOf(r) } : {}) };
      });
      const nCart = v.rows.reduce((a, r) => { const c = cfgOf(r.entry); const s = c && readJ(c.cartKey); return a + (s && Array.isArray(s.lines) ? s.lines.reduce((n, l) => n + (Number(l.qty) || 0), 0) : 0); }, 0);
      return { ...updateVm(), entry: entryOf(), desk: !!(view && view.desk()), featPage: S.featPage || 0, pvPage: S.pvPage || 0, legal: legalVm(), legalPending: legalPending(), memberInitial: memberInitial(), signupOn: !!SU, orders: ordersVm(v.rows), receiptOk: !!(S.member && suApi && fbAuth) || ownerNow() === 'guest',   // V-3 (c): a guest's row opens its snapshot receipt (frames 4 / 5)
       helpOk: !!supportWa(), ordersTab: S.ordersTab || 'past', phase: S.heldErr ? 'error' : v.phase, partial: !S.heldErr && v.partial, rows, platform: v.platform, now: clock(), serverNow: (shownSig = clockSig(rows, srvNow()), srvNow()), auth: authNow(), promoAuth: admittedAuth(), cuisine: S.cuisine, filters: S.filters,
        schedulingLive: runtime.schedulingLive === true, outOfZone: !S.heldErr && CappHome.allOutOfZone(v.rows, locNow()), addr: addrVm(), dir: dirVm(), locDenied: S.locDenied && !S.loc, tab: S.tab, cartN: nCart, live: liveDot(), paraVos: S.tab === 'home' && !S.heldErr ? paraVosOf(rows) : [], q: S.q, recent: S.recent, ...(SU && S.tab === 'account' ? { acct: acctVm(), cardsRow: cardsOn(), delRow: runtime.accountDelete === true && !!SU, notifRow: { title: cappPush().COPY.screenTitle, sub: cappPush().rowSub(notifsVm()) } } : {}) };
    }
    // the in-place re-render keeps every scroll position and the focused control (no jump, no lost caret)
    function saveScreen() {
      const sc = app.querySelector('.scroller, .results'), rows = {};
      for (const r of app.querySelectorAll('.hsec')) { const h = r.querySelector('.hrow'); if (h) rows[r.getAttribute('aria-label')] = h.scrollLeft; }
      const a = doc.activeElement;
      return { top: sc ? sc.scrollTop : 0, rows, q: S.q, focus: a && app.contains(a) ? (a.id ? `#${a.id}` : a.dataset && a.dataset.act ? `[data-act="${a.dataset.act}"]${a.dataset.rid ? `[data-rid="${a.dataset.rid}"]` : ''}${a.dataset.card ? `[data-card="${CSS_ESC(a.dataset.card)}"]` : ''}${a.dataset.val !== undefined ? `[data-val="${a.dataset.val}"]` : ''}` : null) : null,
        caret: a && a.id === 'gq' ? [a.selectionStart, a.selectionEnd] : null };
    }
    function restoreScreen(s) {
      if (!s) return;
      const sc = app.querySelector('.scroller, .results'); if (sc) sc.scrollTop = s.top || 0;
      for (const r of app.querySelectorAll('.hsec')) { const h = r.querySelector('.hrow'), x = s.rows && s.rows[r.getAttribute('aria-label')]; if (h && x) h.scrollLeft = x; }
      if (s.focus) { const el = app.querySelector(s.focus); if (el) { try { el.focus({ preventScroll: true }); if (s.caret && el.setSelectionRange) el.setSelectionRange(s.caret[0], s.caret[1]); } catch (_) {} } }
    }
    // «wake» (OWNER 11-01): the shell's ONE «first screen ready» — the native overlay fades on it (capp-splash.js); no-op elsewhere
    let readySent = false;
    const firstReady = () => { if (readySent) return; readySent = true; if (CappSplash) CappSplash.signalReady(doc, win); };
    function renderNow(restored) {
      if (dead || mixOut() || S.store) return;
      const keep = restored || (app.firstElementChild ? saveScreen() : null);
      if (restored && typeof restored.q === 'string') S.q = restored.q;
      const v = vm();
      const layer = $('layer'), toastEl = $('toast');
      const scr = app.querySelector(':scope > .screen');
      // Codex #505 P1: the cross-device view (tracker or the payment-pending waiting view, which has no stream) is drawn ONLY while xLive
      // holds — a withheld SDK switch drops it here, before anything of hers renders
      const html = S.neutral ? CappHome.neutralReturnHtml(S.neutral.order) : S.tab === 'order' && S.order ? orderScreenHtml(v) : S.tab === 'receipt' && S.receipt ? receiptScreenHtml(v) : S.tab === 'xorder' && S.xorder ? xorderScreenHtml(v) : S.tab === 'cards' && S.cards ? CappHome.shellWrap({ ...v, tab: 'account' }, cardMod('CappPayCheckout', './capp-pay-checkout.js').cardsStepHtml(cardsStepVm())) : S.tab === 'delacct' && S.del ? CappHome.shellWrap(v, CappHome.deleteStepHtml(S.del)) : S.tab === 'legal' ? CappHome.shellWrap(v, CappHome.legalStepHtml({ state: legalState() })) : S.tab === 'addredit' && S.aedit ? CappHome.shellWrap({ ...v, tab: 'account' }, CappHome.addrEditHtml(aeditVm())) : S.tab === 'addresses' && S.book ? CappHome.addressesHtml({ ...v, tab: 'account', dir: { rows: dirShown || [], sel: savedSelId(), ...pickVm('dir') } }) : S.tab === 'notifs' && notifsOk() ? CappHome.shellWrap(v, cappPush().screenHtml(notifsVm())) : S.tab === 'orders' ? CappHome.ordersHtml(v) : S.tab === 'search' ? CappHome.searchHtml(v) : S.tab === 'account' && (runtime.guestCardOnly === true || SU) ? (v.acct ? CappHome.accountMemberHtml(v) : CappHome.accountGuestHtml(v)) : CappHome.homeHtml(v);
      if (scr && layer && toastEl && !rebuild) scr.innerHTML = html;   // the open layer (a live pin map) and a showing toast are never rebuilt
      else { rebuild = false; app.innerHTML = `<div class="screen">${html}</div><div class="layer" id="layer"></div><div class="toast" id="toast" role="status" aria-live="polite"></div>`; renderLayer(); }
      restoreScreen(keep);
      reconcilePay();   // S2: the adjustment sheet follows what is now on screen
      containLayer();   // C-5 r2: a rebuilt screen behind an open sheet stays inert
      reflect();
      if (S.tab === 'home' && !S.store && !S.neutral) { askLegal(); rowArrows(); askRateNudge(); }
      else if (S.tab === 'account') askLegal();   // C-2: the legal row's URLs, asked while Cuenta shows (cached-first, never awaited)
      // «wake»: the first SETTLED screen painted (anything but Inicio's cold «Cargando restaurantes…») ⇒ the ONE READY
      if (!(S.tab === 'home' && !S.neutral && v.phase !== 'ready' && v.phase !== 'error')) firstReady();
    }
    // ── «PEDIDO RECIBIDO» (v6 orderHtml via CappOrder; owner 2026-11-01: build what v6 draws) ──
    // A placed order leaves «Enviando» for this SHELL screen: the store mount is left (Inicio under it, so back ⇒ Inicio), the order
    // as SENT (capp-ui's snapshot) + the store's directory data. «Orden #N»: the forms' own order-number module (synced bytes) reads
    // order_tracking/{token}/display_number — capped, else hidden, never the long id. C → R flips at its own boundary (one handle).
    let orderNum = null, orderFlipT = null, orderStream = null, orderGen = 0;
    const FLS = () => (typeof FormLiveStatus !== 'undefined' ? FormLiveStatus : o.FormLiveStatus);
    // RTDB REST streaming (EventSource): a 'put' replaces the value at `path`, a 'patch' merges into it — folded into ONE record
    function applyRtdb(rec, type, path, data) {
      const segs = String(path || '/').split('/').filter(Boolean);
      if (!segs.length) return type === 'put' ? (data && typeof data === 'object' ? { ...data } : null) : { ...(rec || {}), ...(data && typeof data === 'object' ? data : {}) };
      const root = { ...(rec || {}) }; let cur = root;
      for (let i = 0; i < segs.length - 1; i++) { const k = segs[i]; cur[k] = cur[k] && typeof cur[k] === 'object' ? { ...cur[k] } : {}; cur = cur[k]; }
      const last = segs[segs.length - 1];
      if (type === 'put') { if (data === null) delete cur[last]; else cur[last] = data; } else cur[last] = { ...(cur[last] && typeof cur[last] === 'object' ? cur[last] : {}), ...(data && typeof data === 'object' ? data : {}) };
      return root;
    }
    function streamOrder(od) {
      const ES = o.EventSource || (win && win.EventSource), base = typeof runtime.rtdbBase === 'string' ? runtime.rtdbBase : null;
      if (typeof ES !== 'function' || !base || od.scheduled || typeof od.token !== 'string' || !CappOrder.TOKEN_RE.test(od.token)) return;
      let es; try { es = new ES(`${base}/order_tracking/${encodeURIComponent(od.token)}.json`); } catch (_) { return; }
      orderStream = es; let rec = null, epoch = null; const gen = orderGen;
      const apply = (ev) => {
        if (dead || gen !== orderGen || S.order !== od) return;
        let m = null; try { m = JSON.parse(ev.data); } catch (_) { return; }
        if (!m || typeof m !== 'object' || typeof m.path !== 'string') return;
        rec = applyRtdb(rec, ev.type, m.path, m.data);
        const v = CappOrder.fromTracking(rec, od.mode); if (!v) return;
        const was = privWanted(od), ep = rec && rec.mx && Number.isFinite(rec.mx.epoch) ? rec.mx.epoch : null;
        Object.assign(od, v);
        pwTrack(od, rec);   // the arrival window: the record's promise + live display
        saveActive(); guestSnap(od);   // V-3 (c): the OBSERVED status (and number) reach the guest's list
        if (CappOrder.FINAL.has(v.status)) { closeStream(); rememberRateCandidate(od); dropPin(od.order_id); od.key = null; }   // V-6: the PIN leaves at FINAL
        else if (privWanted(od) && (!was || ep !== epoch)) privRead(od);   // §P: entering out / arriving, or another assignment
        epoch = ep; trackEpoch = ep;   // V-7: contactFor shows a contact only under the epoch it was served with (the ONE binding)
        if ((S.tab === 'order' || S.tab === 'orders') && !S.store) renderNow();   // a final status also clears the Pedidos card (Codex r1)
      };
      es.addEventListener('put', apply); es.addEventListener('patch', apply);
      es.addEventListener('cancel', () => closeStream()); es.addEventListener('auth_revoked', () => closeStream());
    }
    function closeStream() { if (orderStream) { try { orderStream.close(); } catch (_) {} } orderStream = null; closePay(); }
    // ── S2: the total changes after the card hold (CONTRACT-sdk-customer r4; runtime.sdkPay — dark until D4). The order's customer-safe
    // projection order_pay_view/{token} streams beside order_tracking (absent ⇒ no adjustment UI, §1.1); the newest seq wins (§1.2);
    // GET getPayAdjust anchors the countdown on the server's clock, monotonic (§1.4); POST respondPayAdjust answers with the member's ID
    // token (§3.2). A guest holds no adjust grant until the SDK checkout ships ⇒ the view only (read-only, no calls). Nothing here decides
    // money: the view does — a failed call changes nothing (the server decides, the stream follows). Never persisted (the device record).
    let payStream = null, payTickT = null;
    const payEp = () => { const e = runtime.sdkPay && runtime.sdkPay.endpoints; return e && typeof e.getPayAdjust === 'string' && typeof e.respondPayAdjust === 'string' ? e : null; };
    const payOn = () => !!(CappPayAdjust && payEp());
    // getPayAdjust / respondPayAdjust are platform functions ⇒ the forms' canonical wrapper (pselfupdate-wrapper-lint): the page loads
    // sherpa-client.js first, so the fallback arm is dead
    function sherpaFetch(u, o){ var S = win && win.SherpaClient; return (S && typeof S.fetch === 'function') ? S.fetch(u, o) : fetch(u, o); }
    const payFetchFn = () => (typeof o.payFetch === 'function' ? o.payFetch : win && ((win.SherpaClient && typeof win.SherpaClient.fetch === 'function') || typeof win.fetch === 'function') ? sherpaFetch : null);
    const mono = () => { try { const pf = win && win.performance; return pf && typeof pf.now === 'function' ? pf.now() : Number(nowMs()); } catch (_) { return Number(nowMs()); } };
    const payOf = (od) => { if (!od.payAdj) od.payAdj = { view: null, help: false, dismissed: {}, anchor: null, busy: false, seen: null, getting: false }; return od.payAdj; };
    // the anchor belongs to ONE adjustment (Codex r1 #2): another adjustment's — say an expired one's — never counts
    const payLeft = (p) => { const c = p && p.view && p.view.consent; return p && p.anchor && c && p.anchor.id === c.adjustment_id ? p.anchor.left - (mono() - p.anchor.at) : null; };
    function takeView(od, v) {
      const p = payOf(od);
      if (!v || typeof v !== 'object' || !Number.isInteger(v.seq) || (p.view && v.seq < p.view.seq)) return false;   // §1.2: never an older snapshot
      p.view = v; return true;
    }
    function anchorPay(od, serverNow) {
      const p = payOf(od), c = p.view && p.view.consent;
      if (c && c.outcome === 'pending' && Number.isInteger(c.expires_at) && Number.isFinite(serverNow)) p.anchor = { at: mono(), left: c.expires_at - serverNow, id: c.adjustment_id };
    }
    async function payHeaders() { if (!S.member || !fbAuth) return null; const t = await ownedMemberToken(S.member.uid); return t ? { Authorization: `Bearer ${t}` } : null; }
    // §1.4: GET on the first sight of a pending consent, on every stream (re)open, when the app becomes visible and on resume; a failed
    // GET keeps the last anchor and is retried by the next of those (Codex r1 #4). A reply's timing comes WITH its view: a stale view
    // (an older seq) brings no anchor (Codex r1 #3)
    async function payGet(od) {
      const ep = payEp(), f = payFetchFn(), p = payOf(od); if (!ep || !f || typeof od.order_id !== 'string') return;
      if (p.getting) { p.again = true; return; }   // one GET at a time; a request meanwhile (a newer adjustment) runs once it ends (Codex r2 #1)
      p.getting = true;
      const h = await payHeaders();
      const gen = orderGen; let r = null;
      if (h) { try { const res = await f(`${ep.getPayAdjust}?order_id=${encodeURIComponent(od.order_id)}`, { headers: h }); r = res && res.ok ? await res.json() : null; } catch (_) { r = null; } }
      p.getting = false;
      const again = p.again === true; p.again = false;
      if (dead || gen !== orderGen || S.order !== od) return;
      if (r && takeView(od, r.view)) { anchorPay(od, r.server_now); const c = p.view.consent; if (c) p.seen = c.adjustment_id; }
      if (r) paintPay(od);
      if (again && h) repay(od);
    }
    const payPending = (od) => { const c = od && od.payAdj && od.payAdj.view && od.payAdj.view.consent; return !!c && c.outcome === 'pending'; };
    function repay(od) { if (payOn() && od && S.order === od && payPending(od)) payGet(od); }
    async function payRespond(od, accept) {
      const ep = payEp(), f = payFetchFn(), p = payOf(od), c = p.view && p.view.consent;
      if (!ep || !f || !c || p.busy || typeof od.order_id !== 'string') return;
      const h = await payHeaders(); if (!h) return;
      p.busy = true; paintPay(od);
      const gen = orderGen; let r = null;
      try { const res = await f(ep.respondPayAdjust, { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify({ order_id: od.order_id, adjustment_id: c.adjustment_id, accept }) }); r = res && res.ok ? await res.json() : null; } catch (_) { r = null; }
      if (dead || gen !== orderGen || S.order !== od) return;
      p.busy = false;
      if (r && takeView(od, r.view)) anchorPay(od, r.server_now);   // a stale reply brings neither its view nor its timing (Codex r1 #3)
      paintPay(od);
    }
    function streamPay(od) {
      const ES = o.EventSource || (win && win.EventSource), base = typeof runtime.rtdbBase === 'string' ? runtime.rtdbBase : null;
      if (!payOn() || payStream || typeof ES !== 'function' || !base || typeof od.token !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(od.token)) return;
      let es; try { es = new ES(`${base}/order_pay_view/${encodeURIComponent(od.token)}.json`); } catch (_) { return; }
      payStream = es; let rec = null; const gen = orderGen;
      const apply = (ev) => {
        if (dead || gen !== orderGen || S.order !== od) return;
        let m = null; try { m = JSON.parse(ev.data); } catch (_) { return; }
        if (!m || typeof m !== 'object' || typeof m.path !== 'string') return;
        rec = applyRtdb(rec, ev.type, m.path, m.data);
        if (!takeView(od, rec)) return;
        const p = payOf(od), c = p.view.consent;
        // §1.4: anchor on the first sight of a pending consent (and on every resume — resumeOrder)
        if (c && c.outcome === 'pending' && p.seen !== c.adjustment_id) payGet(od);   // `seen` is set only by a successful GET
        paintPay(od);
      };
      es.addEventListener('put', apply); es.addEventListener('patch', apply);
      es.addEventListener('open', () => { if (!dead && gen === orderGen) repay(od); });   // a (re)connect re-anchors (§1.4)
      es.addEventListener('cancel', () => closePay()); es.addEventListener('auth_revoked', () => closePay());
    }
    function closePay() { if (payStream) { try { payStream.close(); } catch (_) {} } payStream = null; if (payTickT !== null) { T.clearTimeout(payTickT); payTickT = null; } }
    function payFrame(od) {
      const p = od && od.payAdj; if (!payOn() || !p || !p.view) return null;
      return CappPayAdjust.frameOf(p.view, od.status, { help: p.help, dismissed: p.dismissed, left: payLeft(p), readOnly: !S.member });
    }
    // S2-checkout 8 (v7): an order placed with the in-app card shows ITS card before any projection exists — the same rows, from the card
    // the placement returned (display only: brand + last4) and the total as sent; the projection, once streamed, takes over
    const sdkCardOk = (c) => !!c && ['visa', 'mastercard', 'amex', 'other'].includes(c.brand) && typeof c.last4 === 'string' && /^\d{4}$/.test(c.last4);
    function payPieces(od) {
      const fr = payFrame(od);
      if (fr) return { notice: CappPayAdjust.noticeHtml(od.payAdj.view, fr), rows: CappPayAdjust.payHtml(od.payAdj.view), statusSub: fr.statusSub };
      if (!CappPayAdjust || !runtime.sdkPay || !sdkCardOk(od.sdkCard) || !Number.isFinite(od.total)) return null;
      return { notice: '', rows: CappPayAdjust.payHtml({ v: 1, seq: 0, total_cents: Math.round(od.total * 100), revision: 0, card: { brand: od.sdkCard.brand, last4: od.sdkCard.last4 }, consent: null, notice: null }), statusSub: null };
    }
    function paySheetHtml() {
      const od = S.order, fr = od ? payFrame(od) : null; if (!fr || !fr.sheet) return '';
      const h = CappPayAdjust.sheetHtml(od.payAdj.view, fr, { left: payLeft(od.payAdj) }, od.storeName);
      return od.payAdj.busy ? h.replace(/ data-act="adj-(accept|keep)"/g, ' data-act="adj-$1" disabled') : h;
    }
    // the sheet follows the frame: opened over the order screen when the view asks (never over another open sheet), closed when not;
    // the consent's minute line re-paints at each minute boundary of the anchored deadline (and F at zero)
    // the sheet follows the frame AND the screen: reconciled at the end of every render (an order-status change — a cancellation, Codex
    // r1 P1 —, entering the order screen, Codex r1 #5) and whenever another sheet closes; never over another open sheet
    function reconcilePay() {
      if (dead || !payOn()) return;
      const od = S.order, fr = od && S.tab === 'order' && !S.store ? payFrame(od) : null, want = !!(fr && fr.sheet);
      if (want) { if (S.layer === 'payadj') renderLayer(); else if (!S.layer) openLayer('payadj'); } else if (S.layer === 'payadj') closeLayer(false);
    }
    function paintPay(od) {
      if (dead || S.order !== od) return;
      const fr = payFrame(od);
      if (S.tab === 'order' && !S.store) renderNow(); else reconcilePay();
      if (payTickT !== null) { T.clearTimeout(payTickT); payTickT = null; }
      const left = payLeft(od.payAdj);
      if (fr && fr.sheet === 'consent' && Number.isFinite(left) && left > 0) payTickT = T.setTimeout(() => { payTickT = null; paintPay(od); }, Math.max(250, left % 60000 || 60000));
    }
    function payAct(a) {
      const od = S.order, p = od && od.payAdj; if (!od || !p || !payOn()) return false;
      if (a === 'adj-more') { p.help = true; paintPay(od); return true; }
      if (a === 'adj-ok') { p.help = false; paintPay(od); return true; }
      if (a === 'adj-accept') { payRespond(od, true); return true; }
      if (a === 'adj-keep') {
        const fr = payFrame(od);
        if (fr && fr.sheet === 'declined') { p.dismissed[p.view.consent.adjustment_id] = true; paintPay(od); }   // G: the decline is final ⇒ F, no call
        else payRespond(od, false);
        return true;
      }
      return false;
    }
    // v6's «Llega a – b» / «Listo para recoger a – b»: S5's own window (form-live-status, synced bytes) — the placement window from the
    // restaurant's public prep (measured ▸ configured ▸ neutral) + its drive fallback (the capp runs no Directions); painted at once from
    // the neutral prep (no pop-in), refined IN PLACE when the public prep lands
    // the arrival window (owner 12-13; mockup GgaCRCbiV2bBRx6VDczuGe frames 3–6, 9) — under runtime.promiseWindow (the dark flag) the
    // phone computes NO window: od.pw = { promised, display, late } from the placement reply (capp-api's `promise`) and then from
    // order_tracking (display_window tightens / slips; late = display.hi > promised.hi), formatted by capp-arrival.js in the order's
    // SERVED zone (od.tz). No promise anywhere (a legacy order) ⇒ no window line (unknown, never a guess)
    const pwOn = () => !!(runtime.promiseWindow && typeof runtime.promiseWindow.endpoint === 'string' && runtime.promiseWindow.endpoint);
    let ARS = null; const arS = () => ARS || (ARS = pick(o, 'CappArrival', './capp-arrival.js'));
    // Codex #865 P2-4: RTDB stores no nulls — a no-time order's record holds only its *_reason, and a live estimate may land later as
    // display_window alone. ANY promise field present ⇒ the record speaks (readTracking reads display_window whatever the rest); none ⇒ a
    // legacy record keeps what the placement reply said
    const PW_FIELDS = ['promised_window', 'promised_window_reason', 'promised_ready_window', 'promised_ready_window_reason', 'display_window'];
    const hasPromiseField = (r) => !!r && typeof r === 'object' && PW_FIELDS.some((k) => Object.prototype.hasOwnProperty.call(r, k));
    // the ONE tracking step for both trackers (this phone's order, and «Ver seguimiento» for another device's — Codex #865 P2-5)
    const pwTrack = (od, rec) => { if (pwOn() && hasPromiseField(rec)) od.pw = arS().readTracking(rec, od.mode); };
    // the zone the window is read in: the store's SERVED schedule (the directory entry), never the phone's
    const pwTz = (e) => (e && e.schedule && Number.isFinite(e.schedule.tz_offset_min) ? e.schedule.tz_offset_min : null);
    function pwView(od) {
      if (!pwOn() || !od || !od.pw) return {};
      const A = arS(), t = od.pw, l = A.lines(t.display, { where: 'order', mode: od.mode, nowMs: Number(nowMs()), tzOffsetMin: od.tz });
      if (l.none) return { pw: { none: true } };
      const late = t.late ? A.rangeText(t.promised, od.tz) : null;
      return { pw: { k: l.inline.slice(0, l.inline.length - l.range.length).trim(), v: l.range }, ...(late ? { pwLate: late } : {}) };
    }
    function windowOrder(od) {
      if (pwOn()) return;   // the server's window only (od.pw)
      const F = FLS(); if (!F || od.scheduled) return;
      const pickup = od.mode !== 'delivery', anchor = od.placedAt;
      const paint = (pub) => { const w = F.windowFor({ stage: 'placement', anchorMs: anchor, prep: F.prepFor(pub, anchor, Number(nowMs())), driveMin: F.LIVE_STATUS.DRIVE_FALLBACK_MIN, pickup }); od.windowText = w ? F.fmtRange(w.low, w.high) : null; };
      paint(null);
      const base = typeof runtime.rtdbBase === 'string' ? runtime.rtdbBase : null;
      if (!base || typeof o.readPublic !== 'function' || !od.rid) return;
      const gen = orderGen;
      Promise.resolve().then(() => o.readPublic(`${base}/restaurants/${encodeURIComponent(od.rid)}/public.json`)).then((r) => (r && r.ok ? r.json() : null)).then((pub) => {
        if (dead || gen !== orderGen || S.order !== od || !pub) return; paint(pub); if (S.tab === 'order' && !S.store) renderNow();
      }).catch(() => {});
    }
    const OrderNumberMod = () => (typeof OrderNumber !== 'undefined' ? OrderNumber : o.OrderNumber);
    const trackBaseOf = (rid) => { const b = runtime.trackBases && runtime.trackBases[rid]; return typeof b === 'string' && /^https:\/\/[a-z0-9.-]+$/.test(b) ? b : null; };
    const supportWa = () => (typeof runtime.supportWhatsapp === 'string' && /^\d{8,15}$/.test(runtime.supportWhatsapp) ? runtime.supportWhatsapp : null);
    // C-5: the ONE «tengo un problema con mi pedido» link — the platform's support number (config), the order number when known
    const helpWaUrl = (num) => { const n = supportWa(); return n ? `https://wa.me/${n}?text=${encodeURIComponent('Hola, tengo un problema con mi pedido' + (num ? ' #' + num : ''))}` : null; };
    function openHelp(h) { if (!supportWa()) return; S.help = { num: h.num || null, storeName: h.storeName || '', windowText: h.windowText || null }; openLayer('help'); const el = doc.getElementById('help-h'); if (el) el.focus(); }
    // THE DEVICE'S ACTIVE ORDER (advisor ruling 2: token + the sent snapshot, device-only, until final or 24 h — not «history»): written
    // at placement and on every live change, restored at boot (the Pedidos active card, a reload of its URL), dropped when final / expired
    const ACTIVE_KEY = 'capp:active_order', ACTIVE_MS = 24 * 3600e3;
    // Codex Pedidos r1: the record has an OWNER (the admitted uid, or «guest» on this device) — another identity never sees or restores
    // it (a shared phone: Bob never opens Ana's order); a guest's record is dropped when a DIFFERENT member signs in unless that member
    // claimed THIS order (the frame-7 offer); the 24 h bound is LIVE (checked on every read), derived from placedAt, never a stored exp
    const ownerNow = () => (S.member && S.member.uid ? `u:${S.member.uid}` : authNow() === 'unresolved' || authNow() === 'member' ? null : 'guest');
    const validAge = (od) => { const t = Number(nowMs()); return !!od && Number.isFinite(od.placedAt) && od.placedAt <= t + 5 * 60e3 && t - od.placedAt < ACTIVE_MS; };
    function dropActive() { const od = S.order; if (od) dropPin(od.order_id); S.order = null; try { if (storage) storage.removeItem(ACTIVE_KEY); } catch (_) {} }
    // ── §P / V-6 (PLAN-capp-v6-gaps-r4 §P + V-6; server asm15 order-private.js): the delivery PIN and a guest's ORDER KEY, both returned
    // ONCE by the placement. The KEY rides the active-order record (S.order.key, a guest's only: wiped with the record — terminal, expiry,
    // another identity, a claim). The PIN lives OUTSIDE the order record, in capp:pin:{oid} = { pin, owner } (a member record: the storage
    // shim seals it, owner-tags it and guards it in a mix), written ONLY by acceptPin and read only at paint time (S.order never holds it).
    // The server sends no PIN while the feature is off ⇒ nothing is written or shown.
    const PIN_RE = /^\d{4}$/, OKEY_RE = /^[0-9a-f]{64}$/;
    const pinKey = (oid) => `capp:pin:${oid}`;
    // #433-1: a PIN lands only in the live order OBJECT it was asked for (a dropped / restored / replaced record is another object), for the
    // identity that asked — one fence; the plan's pinGen counter is subsumed (every bump site drops, finals or re-owns it). A sealed / leaving
    // tab is the storage shim's ONE guard (capp:pin:* is a member record: refused while sealed, P3-SEAL), never re-checked here (6c)
    const pinCap = () => ({ od: S.order, owner: ownerNow() });
    // THE fence of every §P answer (the PIN and V-7's contact): the live, non-final order object it was asked for, of the identity that asked
    // Codex #557 ruling 2: the LIFECYCLE boundary — a dead, leaving or sealed tab takes no §P answer, shows no contact, retries nothing
    // (the storage shim still guards the device record; this guards memory, the paint and the timers)
    const lifeOk = () => !dead && !leaving && gate !== 'sealed';
    const fenced = (cap) => { const od = S.order; return lifeOk() && od && od === cap.od && cap.owner !== null && ownerNow() === cap.owner && od.owner === cap.owner && !CappOrder.FINAL.has(od.status) ? od : null; };
    function acceptPin(cap, pin) {
      const od = fenced(cap);
      if (!od || typeof od.order_id !== 'string' || typeof pin !== 'string' || !PIN_RE.test(pin)) return false;
      return writeJ(pinKey(od.order_id), { pin, owner: cap.owner });
    }
    function pinFor(od) { if (!od || typeof od.order_id !== 'string' || od.owner !== ownerNow()) return null; const r = readJ(pinKey(od.order_id)); return r && typeof r.pin === 'string' && PIN_RE.test(r.pin) && r.owner === od.owner ? r.pin : null; }
    function dropPin(oid) { privStop(); S.priv = null; if (typeof oid === 'string') { try { if (storage) storage.removeItem(pinKey(oid)); } catch (_) {} } }
    // §P the owner-checked private read (getOrderPrivate: GET, no-store): a member by its own token (ownedMemberToken, the one SDK token
    // reader), a guest by its order KEY in x-capp-order-key — NEVER the tracking token, never in the URL. One in flight per order; asked on
    // entering out / arriving, on an assignment-epoch change and on a resume; retries 3 s / 9 s, then the next trigger. 200 ⇒ the PIN through
    // acceptPin (the driver: V-7). A 404 (not the owner, a lost key, not deployed, terminal) deletes NOTHING on a live order — the device's
    // PIN goes only when the tracker shows FINAL (P3-404-LIVE); 5xx / offline ⇒ nothing.
    const PRIV_RETRY_MS = [3000, 9000];
    let privFlight = null, privT = null, trackEpoch = null;   // trackEpoch: the shown order's tracker mx.epoch (the stream's)
    // V-7 (r4 §P.3; ruling A 11-30): the driver's contact — MEMORY only (S.priv), bound to the order object, its owner and the assignment
    // EPOCH it was served with — contactFor is the ONE binding: another epoch hides it at once (the read is asked again). Shown only for an
    // E.164 phone (nothing otherwise, no guess)
    const E164_RE = /^\+[1-9]\d{7,14}$/;
    // Codex #557 P1-1: a FENCED answer replaces the contact state — set by a valid one, CLEARED by an absent / invalid one (consent withdrawn)
    function acceptPriv(cap, d) {
      const od = fenced(cap); if (!od) return false;
      const ok = !!d && typeof d === 'object' && typeof d.phone === 'string' && E164_RE.test(d.phone) && Number.isFinite(d.epoch);
      const had = !!S.priv; S.priv = ok ? { od, owner: cap.owner, epoch: d.epoch, phone: d.phone } : null; return ok || had;
    }
    const contactFor = (od) => { const p = S.priv; return lifeOk() && p && p.od === od && p.owner === ownerNow() && p.epoch === trackEpoch && privWanted(od) ? p : null; };
    const privEp = () => (typeof runtime.orderPrivate === 'string' && runtime.orderPrivate ? runtime.orderPrivate : null);
    function privStop() { if (privT !== null) { T.clearTimeout(privT); privT = null; } privFlight = null; }
    // Codex #557-2: memory and timers leave with the order screen's live work (seal, teardown, close, another identity); the device PIN stays
    function privOff() { privStop(); S.priv = null; }
    async function privRead(od, i = 0) {
      const ep = privEp(), f = payFetchFn();
      if (!ep || !f || !lifeOk() || !od || S.order !== od || typeof od.order_id !== 'string' || CappOrder.FINAL.has(od.status)) return;
      if (privFlight && privFlight.oid === od.order_id) { privFlight.again = true; return; }   // #557-7: one in flight; the newer trigger is served after it
      const cap = pinCap(); if (cap.owner === null || od.owner !== cap.owner) return;
      if (i === 0 && privT !== null) { T.clearTimeout(privT); privT = null; }   // a new trigger replaces a pending retry
      const me = privFlight = { oid: od.order_id, again: false };
      // Codex #558: THE request identity — this flight (a stop / seal / close / newer start replaces it), the order object, its owner and the
      // lifecycle; checked after the token wait (before anything is sent) and before acceptance, retry or refresh: a stopped read never lands
      const mine = () => privFlight === me && lifeOk() && S.order === od && ownerNow() === cap.owner;
      let headers = null, st = 0, j = null;
      if (cap.owner.startsWith('u:')) { const tok = await ownedMemberToken(cap.owner.slice(2)); if (!mine()) return; headers = tok ? { 'x-firebase-id-token': tok } : null; }
      else if (typeof od.key === 'string' && OKEY_RE.test(od.key)) headers = { 'x-capp-order-key': od.key };
      if (headers) { try { const r = await f(`${ep}?order_id=${encodeURIComponent(od.order_id)}`, { method: 'GET', headers }); st = r.status; try { j = await r.json(); } catch (_) { j = null; } } catch (_) { st = 0; } }
      if (!mine()) return;   // stopped / sealed / another order or identity: nothing of it lands, nothing retries
      privFlight = null;
      if (st === 200 && j && j.ok === true) { const x = acceptPin(cap, j.pin), y = acceptPriv(cap, j.driver); if ((x || y) && S.tab === 'order' && !S.store) renderNow(); }   // THE fence (#433-1)
      // a 4xx is a refusal (nothing changes on a live order); nothing to ask with / another order now ⇒ no retry; a newer trigger supersedes it
      else if (!me.again && S.order === od && headers && !(st >= 400 && st < 500) && i < PRIV_RETRY_MS.length) privT = T.setTimeout(() => { privT = null; privRead(od, i + 1); }, PRIV_RETRY_MS[i]);
      if (me.again && S.order === od) privRead(od);   // #557-7: the trigger that arrived while this read was out
    }
    const privWanted = (od) => !!od && (od.status === 'out' || od.status === 'arriving');
    // the order THIS identity may see now, or null (an expired one is dropped on the spot)
    // C-3r G4 (v6 tabbar): the «Pedidos» dot = THIS device's active order — activeOrder()'s predicate WITHOUT its side effects (a
    // render never stops or drops a record)
    const liveDot = () => { const od = S.order; return !!(od && !CappOrder.FINAL.has(od.status) && validAge(od) && od.owner && od.owner === ownerNow()); };
    function activeOrder() {
      const od = S.order; if (!od || CappOrder.FINAL.has(od.status)) return null;
      if (!validAge(od)) { stopOrder(); dropActive(); return null; }
      return od.owner && od.owner === ownerNow() ? od : null;
    }
    function saveActive() {
      const od = S.order; if (!storage) return;
      try { if (!od || CappOrder.FINAL.has(od.status) || !validAge(od) || !od.owner) { storage.removeItem(ACTIVE_KEY); return; }
        const { payAdj: _pa, ...keep } = od;   // S2: the projection is live state, never the device record
        storage.setItem(ACTIVE_KEY, JSON.stringify({ v: 1, order: { ...keep, grant: null }, exp: od.placedAt + ACTIVE_MS })); } catch (_) {}
    }
    // ── V-3 (c) (PLAN-capp-v6-gaps-r4; MOCKUP-capp-pedidos-states frames 3-5, owner-approved 11-27): the GUEST's «Los de este teléfono» —
    // a device snapshot of each order THIS phone placed as a guest: the receipt's own fields only (no token of any kind, no PIN, no phone),
    // the newest 20, an UNKEYED member record (owner-tagged 'guest', C-7 C2) — so a sign-in's stamp drops it and a member never sees it.
    // last_status is written ONLY from an OBSERVED value (the placement's 'new', then the live tracker's); never inferred from an expiry
    const GUEST_ORDERS_KEY = 'capp:guest_orders', GUEST_ORDERS_MAX = 20;
    const itemsLineOf = (lines) => (Array.isArray(lines) ? lines : []).filter((l) => l && typeof l.name === 'string' && Number.isFinite(l.n)).map((l) => `${l.n}× ${l.name}`).join(', ');
    function guestOrdersRead() {
      const r = readJ(GUEST_ORDERS_KEY);
      return r && r.v === 1 && Array.isArray(r.rows) ? r.rows.filter((x) => x && typeof x.order_id === 'string' && typeof x.rid === 'string' && Number.isFinite(x.placed_at) && typeof x.last_status === 'string') : [];
    }
    // written at the placement, on every OBSERVED tracker value and on an observed order number — nothing else
    function guestSnap(od) {
      if (!od || od.owner !== 'guest' || typeof od.order_id !== 'string' || !storage) return;
      const rows = guestOrdersRead().filter((x) => x.order_id !== od.order_id);
      const prev = guestOrdersRead().find((x) => x.order_id === od.order_id);
      const st = typeof od.status === 'string' ? od.status : 'new';
      const row = { order_id: od.order_id, rid: od.rid, display_number: od.display_number != null ? od.display_number : null, items_line: itemsLineOf(od.lines),
        total: Number.isFinite(od.total) ? od.total : null, placed_at: od.placedAt, type: od.mode === 'pickup' ? 'pickup' : 'delivery',
        last_status: st, last_status_at: prev && prev.last_status === st ? prev.last_status_at : Number(nowMs()) };
      writeJ(GUEST_ORDERS_KEY, { v: 1, rows: [row, ...rows].sort((a, b) => b.placed_at - a.placed_at).slice(0, GUEST_ORDERS_MAX) });
    }
    function restoreActive() {
      let r = null; try { r = storage ? JSON.parse(storage.getItem(ACTIVE_KEY) || 'null') : null; } catch (_) { r = null; }
      const o2 = r && r.order;
      const ok = r && r.v === 1 && o2 && typeof o2 === 'object' && typeof o2.rid === 'string' && typeof o2.order_id === 'string' && typeof o2.owner === 'string'
        && Number.isFinite(r.exp) && r.exp === o2.placedAt + ACTIVE_MS && validAge(o2) && !CappOrder.FINAL.has(o2.status);
      if (!ok) {
        // Codex #494 #6: the LOCAL record expires 24 h after placement, tracking 24 h after the terminal state — a guest's non-final order
        // gets ONE bounded read of its tracking before the token is gone (memory only); what it observes is the row's last status
        if (o2 && typeof o2 === 'object' && o2.owner === 'guest' && ownerNow() === 'guest' && typeof o2.order_id === 'string' && typeof o2.token === 'string'
          && CappOrder.TOKEN_RE.test(o2.token) && !CappOrder.FINAL.has(o2.status)) { const { key: _k, ...ox } = o2; guestTrack = { od: ox, done: false, busy: false }; }   // #558-4: never the key
        try { if (storage && r) storage.removeItem(ACTIVE_KEY); } catch (_) {}
        if (o2 && typeof o2.order_id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(o2.order_id)) { try { if (storage) storage.removeItem(pinKey(o2.order_id)); } catch (_) {} }   // #557-5: no orphan PIN
        guestRefresh(); return;
      }
      S.order = { ...o2, grant: null, offerDone: true, payAdj: null, key: o2.owner === 'guest' && typeof o2.key === 'string' && OKEY_RE.test(o2.key) ? o2.key : null };   // shown only to its owner (activeOrder)
    }
    // ONE attempt, ≤ 4 s, the tracking token only in the RTDB path (as the live stream; never an ID token, never logged). Started at the
    // restore (or, if it could not start then, on «Pedidos»): an observed status ⇒ guestSnap; a gone node (24 h after terminal), a timeout or
    // an error ⇒ «Sin seguimiento» (the attempt is spent)
    let guestTrack = null;
    const GUEST_READ_MS = 4000;
    function guestRefresh() {
      const g = guestTrack, base = typeof runtime.rtdbBase === 'string' ? runtime.rtdbBase : null;
      if (!g || g.done || g.busy || dead) return;
      if (typeof o.readPublic !== 'function' || !base) { g.done = true; return; }   // nothing can be read: the row is what the phone last saw
      g.busy = true;
      // Codex #495 #3: the REQUEST (and its body) is aborted at 4 s — not just the wait; the ONE attempt is spent on a timeout or an error
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      const bound = new Promise((res) => T.setTimeout(() => res(undefined), GUEST_READ_MS));
      const read = Promise.resolve().then(() => o.readPublic(`${base}/order_tracking/${encodeURIComponent(g.od.token)}.json`, ac ? { signal: ac.signal } : undefined)).then((x) => (x && x.ok ? x.json() : undefined)).catch(() => undefined);
      Promise.race([read, bound]).then((rec) => {
        if (ac && rec === undefined) ac.abort();   // the 4 s bound won (or the read failed): the request and its body are aborted
        g.busy = false; g.done = true; if (dead || guestTrack !== g || ownerNow() !== 'guest') return;
        if (rec === undefined) { if (S.tab === 'orders') renderNow(); return; }   // unanswered (offline / slow / aborted): «Sin seguimiento», never retried
        const v = rec === null ? null : CappOrder.fromTracking(rec, g.od.mode);
        if (v) guestSnap({ ...g.od, status: v.status });   // an OBSERVED status — never inferred from the expiry
        if (S.tab === 'orders') renderNow();
      });
    }
    const guestHeld = (oid) => !!(guestTrack && guestTrack.busy && guestTrack.od.order_id === oid);   // the row's line waits for its read in flight (≤ 4 s, no pop-in)
    // ── C-1b (PLAN-capp-c1-build r0 §5 option C; 3a's getMyFavorites / setFavorite): the MEMBER's book — favorites (newest first)
    // + recently ordered restaurants. Cached-first per member (capp:fav:<uid>: rids and dates only, rule 20 minimal), ONE read after
    // paint; a sign-out or a member switch REMOVES the previous member's book from the device. Hearts reflect it live; the «Para
    // vos» row is frozen per Inicio visit (no row inserted into a visible Inicio) ──
    const FAV_KEY = (uid) => `capp:fav:${uid}`;
    // Codex HIGH r1 (asm9b): favGen = the identity GENERATION (bumped on every identity change), captured at favIdentity's read and
    // re-validated after its awaits — a mismatch drops silently. A write needs no generation (Codex #531 A): every identity change
    // reloads the page, so a write only has to stop once her memory is gone (favConf).
    // Codex HIGH r2 (advisor 11-13) — the model: favConf = CONFIRMED, the last server truth (the cached book, then reads and
    // successful writes); favPend: rid → { want } = at most ONE write in flight per rid, later taps only move «want» (coalesced) and
    // the settled write is followed by «want» only when it differs from confirmed; S.fav (what every reader shows) = confirmed
    // overlaid with the wishes of the rids with pending work. A read updates CONFIRMED only for the rids with no write pending or
    // settled since it started (favEnd: rid → the clock its last write settled at). A failure clears the rid's pending ⇒ the UI falls
    // back to confirmed. The device keeps CONFIRMED only (never an unconfirmed wish)
    let favGen = 0, pvVisit = null, favClock = 0, favConf = null;
    const favPend = new Map(), favEnd = new Map();
    S.fav = null;
    const RIDRE = /^[a-z0-9][a-z0-9_-]{1,39}$/;
    function favParse(v) {
      if (!v || typeof v !== 'object' || v.v !== 1 || !Array.isArray(v.favorites) || !Array.isArray(v.recent)) return null;
      return { favorites: v.favorites.filter((x) => typeof x === 'string' && RIDRE.test(x)), recent: v.recent.filter((x) => x && RIDRE.test(String(x.rid)) && Number.isSafeInteger(x.last_at)).map((x) => ({ rid: x.rid, last_at: x.last_at })) };
    }
    const withFav = (list, rid, on) => { const rest = list.filter((x) => x !== rid); return on ? [rid, ...rest] : rest; };
    // the view + the device copy + the surfaces, after every change of confirmed or pending
    function favShow() {
      if (!favConf) { S.fav = null; return; }
      let favorites = favConf.favorites;
      for (const [rid, p] of favPend) favorites = withFav(favorites, rid, p.want);
      S.fav = { who: favConf.who, favorites, recent: favConf.recent };
      writeJ(FAV_KEY(favConf.who), { v: 1, favorites: favConf.favorites, recent: favConf.recent });
      storeHeart(); schedule();
    }
    function favIdentity() {
      const uid = S.member && S.member.uid ? S.member.uid : null;
      if (favConf && favConf.who === uid) return;
      favGen++; favConf = null; S.fav = null; favPend.clear(); favEnd.clear();
      if (pvVisit !== null) pvVisit = [];   // mid-visit: the row is frozen EMPTY (no insertion; a signed-out member's row leaves at once)
      if (!uid || !suApi || !fbAuth) return;
      const c = favParse(readJ(FAV_KEY(uid)));
      favConf = { who: uid, favorites: c ? c.favorites : [], recent: c ? c.recent : [] };
      S.fav = { who: uid, favorites: favConf.favorites, recent: favConf.recent };
      const gen = favGen;
      T.setTimeout(async () => {   // after paint: never awaited by a render
        if (dead || gen !== favGen) return;
        const tok = await ownedMemberToken(uid);
        if (!tok || dead || gen !== favGen) return;
        const start = favClock;   // a write pending now, or settled after this point, may postdate the snapshot
        const r = await suApi.getMyFavorites({ idToken: tok });
        if (dead || gen !== favGen || !r || r.ok !== true || !favConf) return;
        const keep = (rid) => favPend.has(rid) || (favEnd.get(rid) || 0) > start;
        let favorites = r.favorites.filter((x) => !keep(x));
        for (const rid of [...favConf.favorites].reverse()) if (keep(rid)) favorites = [rid, ...favorites];   // those rids stay as confirmed
        favConf = { who: uid, favorites, recent: r.recent }; favShow();
      }, 0);
    }
    const isFav = (rid) => !!(S.fav && S.fav.favorites.includes(rid));
    function storeHeart() { try { if (S.store && S.store.ui && typeof S.store.ui.socialUpdated === 'function') S.store.ui.socialUpdated(); } catch (_) {} }
    function setFav(rid, on) {
      if (!favConf || !S.member || !suApi || !fbAuth || !RIDRE.test(String(rid))) return;
      const p = favPend.get(rid);
      if (p) { p.want = on; favShow(); return; }   // a write is in flight: the wish is coalesced, sent when it settles (if still needed)
      if (favConf.favorites.includes(rid) === on) { favShow(); return; }   // already confirmed so
      favPend.set(rid, { want: on }); favShow();
      favPump(rid);
    }
    async function favPump(rid) {
      for (;;) {
        const p = favPend.get(rid); if (!p) return;
        const on = p.want;
        if (favConf.favorites.includes(rid) === on) { favPend.delete(rid); favShow(); return; }   // nothing left to send
        const tok = await ownedMemberToken(favConf.who);
        if (dead || !favConf) return;   // her memory went (the identity ended): never dispatched
        const r = tok ? await suApi.setFavorite({ idToken: tok, rid, on }) : { ok: false, reason: 'unauthenticated' };
        if (dead || !favConf) return;   // an answer after her memory went is dropped (no apply, no toast)
        favEnd.set(rid, ++favClock);
        if (!r || r.ok !== true) {
          favPend.delete(rid); favShow();   // the UI falls back to confirmed
          // the 50 cap: OWNER-APPROVED copy 11-14 (was the 11-13 placeholder); the other failure is the app's calm retry line
          toast(r && r.reason === 'too_many' ? 'Llegaste a 50 favoritos. Quitá uno para guardar otro.' : 'No pudimos guardar tu favorito. Intentá de nuevo.');
          return;
        }
        favConf = { ...favConf, favorites: withFav(favConf.favorites, rid, typeof r.on === 'boolean' ? r.on : on) };   // the server's read-back
      }
    }
    // the per-visit «Para vos» list: favorites first (newest first), then the recent restaurants not among them; only listed stores
    function paraVosOf(rows) {
      if (!pvVisit && !S.fav) { pvVisit = []; return []; }   // rule 7: decided at the visit's FIRST paint — not admitted yet ⇒ none this visit
      if (!S.fav) return [];
      if (!pvVisit) {
        const listed = new Set(rows.filter((r) => !r.gone).map((r) => r.rid)), rec = new Map(S.fav.recent.map((x) => [x.rid, x.last_at]));
        const ids = [...S.fav.favorites, ...S.fav.recent.map((x) => x.rid).filter((x) => !S.fav.favorites.includes(x))].filter((x, i, a) => listed.has(x) && a.indexOf(x) === i);
        pvVisit = ids.map((rid) => { const p = rec.has(rid) ? hnParts(rec.get(rid)) : null; return { rid, again: p ? `${p.d} ${MON3[p.mo - 1]}` : null }; });
      }
      return pvVisit.map((x) => { const row = rows.find((r) => r.rid === x.rid); return row ? { r: CappHome.storeOf(row), fav: isFav(x.rid), again: x.again } : null; }).filter(Boolean);
    }
    // ── C-DIR-1 (PLAN-capp-direcciones r0 + rulings 11-13; 3a S-ADDR-1 / S-ADDR-2): the member's ADDRESS BOOK. Cached-first per member
    // (capp:addr:<uid>: the served fields only), ONE getMyProfile read after paint; a sign-out or a member switch REMOVES the previous
    // member's book from the device. «en uso» = default_address, persisted through useMyAddress (optimistic; a refusal reverts with
    // the approved G7 line). The «Direcciones» screen and the sheet render a FROZEN copy per open (a read never inserts a row into a
    // visible list — rule 7). The location in use: the saved address while S.locPick is 'saved'; a pin / GPS fix chosen after it takes over
    const ADDR_KEY = (uid) => `capp:addr:${uid}`;
    const ADDR_ACTS = new Set(['addr', 'addr-use', 'addr-new', 'loc-use', 'addr-edit']);   // V-10: the pencil waits too
    // direcciones r3 (owner 11-18: the CONFIRM-FIRST prototype, APPROVED; PLAN-3a-addr-rev @805a5015): «en uso» = the SERVER's
    // default_address and its revision. A pick sends { id, expected_rev, expected_default } (what this device last SAW from the server)
    // and NOTHING switches until the 200. ONE pick in flight (S.addrPick): its row spins, every other address control is disabled. Every
    // non-200 — offline, the 12 s transport cap, a refusal, a 409 (whose body is trusted for nothing but «stale») — ends in ONE owned
    // re-read (idTokenOwned, its uid = the book's): the pick is the re-read's selection ⇒ success; else the sand line on the list where it
    // was made (S.addrErr) and the re-read book is the device's. A pick the identity change overtook is void
    let bookGen = 0, bookSeq = 0, dirShown = null;
    S.book = null; S.locPick = null; S.addrPick = null; S.addrErr = null;
    const bookSave = () => { if (S.book && S.book.who) writeJ(ADDR_KEY(S.book.who), { v: 2, addresses: S.book.addresses, default_address: S.book.sel, default_address_rev: S.book.rev }); };
    const bookSel = () => (S.book && S.book.sel ? S.book.addresses.find((a) => a.id === S.book.sel) || null : null);
    const savedInUse = () => (S.member && S.locPick === 'saved' ? bookSel() : null);
    const savedSelId = () => { const a = savedInUse(); return a ? a.id : null; };
    const locNow = () => { const a = savedInUse(); return a ? { lat: a.lat, lng: a.lng, confirmed: true, source: 'saved' } : S.loc; };
    const dirVm = () => (S.member && S.book ? { labels: S.book.addresses.map((a) => a.label).join(' · '), load: S.book.load || null } : null);   // v6 :2162
    const pickVm = (surface) => ({ pend: S.addrPick ? S.addrPick.id : null, err: S.addrErr === surface, load: bookLoad() });
    // C-DIR-1 seed (advisor ruling (A), 11-14): the store's checkout is seeded from the SAVED address in use (its pin confirmed, its label /
    // detected / details) so it agrees with the pill; otherwise from the device location, exactly as before (guests unchanged). Read LIVE
    // at checkout entry: after a sign-out / switch there is no book, so nothing of the previous member can seed
    // C-DIR-1 (b) + r3: the «Entregar en» sheet over a store's checkout — the member's book in its order (in use first), the ONE renderer
    // (CappHome.addrSheetHtml, v6's exact rows + the pick's state), and use(id), which only STARTS the pick: the store hears the outcome
    // through ui.addrSettled (a 200 ⇒ the seed of the address now in use). A guest has no rows (the store never offers «Cambiar» to one)
    function addressPicker() {   // a function declaration: a store mounted during boot (a restored route) reaches it before this line runs
      return { rows: () => (S.member && S.book ? CappHome.bookOrder(S.book.addresses, S.book.sel) : []), sel: () => savedSelId(),
        sheetHtml: (dir) => CappHome.addrSheetHtml({ ...dir, ...pickVm('sheet') }), pending: () => !!S.addrPick,
        use: (id) => selectAddr(id, 'sheet'),   // Codex #173 #12 (6c): ONE validation — selectAddr's
        dismiss: () => { if (S.addrErr === 'sheet') S.addrErr = null; } };
    }
    const savedSeed = () => { const a = savedInUse(); return a ? { lat: a.lat, lng: a.lng, confirmed: true, saved: { id: a.id, label: a.label, detected: a.detected, details: a.details } } : null; };
    const seedNow = () => savedSeed() || S.loc;
    // a served book (getMyProfile's or the device copy's) with its revision — a book without a valid revision is no book (never guessed)
    const bookFrom = (uid, b) => (b && Array.isArray(b.addresses) && Number.isSafeInteger(b.default_address_rev) && b.default_address_rev >= 0
      ? { who: uid, addresses: b.addresses, sel: b.default_address, rev: b.default_address_rev } : null);
    // the OWNED read: the token's SDK user must still be the book's member when it arrives — a switch landing mid-read never fetches (or
    // stores) another member's book under hers (Codex #153 #1). A read that started before a pick settled never overrides that pick
    // Codex #173 #7: an owned-token wait is BOUNDED by the transport's own cap (CappSignupApi.TIMEOUT_MS): a held SDK never holds the
    // picker — on expiry it is no token (a pick settles as UNKNOWN ⇒ the owned re-read, bounded the same way); a late token lands on nothing
    function ownedToken(uid) {
      return new Promise((res) => {
        let done = false, t = null; const end = (v) => { if (done) return; done = true; if (t !== null) T.clearTimeout(t); res(v); };
        t = T.setTimeout(() => end(null), suMod && suMod.TIMEOUT_MS > 0 ? suMod.TIMEOUT_MS : 12000);
        ownedMemberToken(uid).then(end, () => end(null));   // asked NOW (the token queue's order is the reads' order); another user ⇒ the leave

      });
    }
    async function readBook(gen, uid) {
      const seq0 = bookSeq;
      const own = await ownedToken(uid);
      if (dead || gen !== bookGen) return null;
      if (!own) return bookFailed(uid);
      const r = await suApi.getMyProfile({ idToken: own });
      if (dead || gen !== bookGen || !S.book || S.book.who !== uid) return null;
      if (r && r.ok === true) S.rewardsHeld = { uid, v: r.rewardsHeld === true || r.rewardsHeld === false ? r.rewardsHeld : null };   // C-1 r1 §3.8: the owned read's (independent of the book's parse), memory only, frozen into the step at open
      const b = r && r.ok === true ? bookFrom(uid, r.book) : null; if (!b) return bookFailed(uid);
      if (seq0 !== bookSeq) return b;
      const filling = !!S.book.load;   // Q5: a list opened while the book was not known fills in place ONCE (a KNOWN list stays frozen)
      S.book = b;
      if (filling && dirShown) dirShown = CappHome.bookOrder(b.addresses, b.sel);
      if (S.locPick !== 'device') S.locPick = S.book.sel ? 'saved' : null;
      bookSave(); bookPaint(); return b;
    }
    // book-state (PLAN-capp-book-state r0, owner 11-23): S.book.load — 'pending' (the first read in flight) | 'failed' (it ended without a
    // book) — exists ONLY on the placeholder of a book never known on this phone; a KNOWN book (a v2 copy or a served read) has none, so a
    // failed re-read after a pick never marks a known book. Every renderer reads it through bookLoad(); none decides it
    const bookLoad = () => (S.member && S.book && S.book.load) || null;
    const bookPaint = () => { if (S.layer === 'addr') bookPatchSheet(); schedule(); };
    const addrSheetVm = () => (S.member && S.book ? { rows: dirShown || S.book.addresses, sel: savedSelId(), ...pickVm('inicio') } : null);
    // Codex #271 P2: the book landing / failing / retrying under an OPEN «Entregar en» sheet patches ITS book part IN PLACE — the sheet
    // node (no replayed entrance) and the focused control survive. Only the saved rows, the loading line and the unreadable line change;
    // «Usar mi ubicación actual» and «Agregar dirección» are KEPT (their state attributes refreshed). A focused control that left (the
    // «Reintentar» link) hands focus to «Usar mi ubicación actual»
    function bookPatchSheet() {
      const L = $('layer'), sh = L && L.querySelector('.sheet'), nav = sh && sh.querySelector('nav');
      const t = doc.createElement('div'); t.innerHTML = CappHome.addrSheetHtml(addrSheetVm());
      const fsh = t.querySelector('.sheet'), fnav = fsh && fsh.querySelector('nav'), anchor = nav && nav.querySelector('[data-act="loc-use"]');
      if (!fnav || !anchor) return renderLayer();
      const KEEP = new Set(['loc-use', 'addr-new']), had = doc.activeElement;
      for (const x of [...sh.children]) if (x.classList.contains('sandline')) x.remove();
      for (const x of [...fsh.children]) if (x.classList.contains('sandline')) sh.insertBefore(x, nav);
      for (const x of [...nav.children]) if (!KEEP.has(x.dataset.act)) x.remove();
      for (const x of [...fnav.children]) {
        const o = KEEP.has(x.dataset.act) ? nav.querySelector(`[data-act="${x.dataset.act}"]`) : null;
        if (!o) { nav.insertBefore(x, anchor); continue; }
        for (const a of ['class', 'aria-disabled', 'aria-busy']) { if (x.hasAttribute(a)) o.setAttribute(a, x.getAttribute(a)); else o.removeAttribute(a); }
      }
      if (had && !had.isConnected) anchor.focus();
    }
    function bookFailed(uid) { if (S.book && S.book.who === uid && S.book.load) { S.book.load = 'failed'; bookPaint(); } return null; }
    function bookRetry() {   // Q3: «Reintentar» — ONE read per tap; no timer, no loop
      if (!S.book || S.book.load !== 'failed') return;
      S.book.load = 'pending'; bookPaint(); readBook(bookGen, S.book.who);
    }
    function bookIdentity() {
      const uid = S.member && S.member.uid ? S.member.uid : null;
      if (S.book && S.book.who === uid) return;
      if (S.book && S.book.who) { try { storage && storage.removeItem(ADDR_KEY(S.book.who)); } catch (_) {} }
      bookGen++; S.book = null; dirShown = null; S.locPick = null; S.addrPick = null; S.addrErr = null; aeditIdentity();   // V-10: the edit leaves with its book
      if (!uid || !suApi || !fbAuth || !suMod || typeof suMod.bookOf !== 'function') return;
      const c = readJ(ADDR_KEY(uid)), cb = c && c.v === 2 ? bookFrom(uid, suMod.bookOf(c)) : null;   // a v1 copy (no revision) waits for the read
      S.book = cb || { who: uid, addresses: [], sel: null, rev: null, load: 'pending' };   // book-state: NOT LOADED YET — never drawn as an empty book
      if (S.book.sel) S.locPick = 'saved';
      const gen = bookGen;
      T.setTimeout(() => { if (!dead && gen === bookGen) readBook(gen, uid); }, 0);   // after paint: never awaited by a render
    }
    function selectAddr(id, surface) {
      if (S.addrPick || !S.member || !S.book || !S.book.addresses.some((a) => a.id === id) || !suApi || !fbAuth) return false;
      // Codex #173 #8: the address already in use is picked like any other — through the server's CAS (the write is the fence a late
      // older write meets; its 200 puts the saved address back in use over a device location)
      if (!Number.isSafeInteger(S.book.rev)) return false;   // the server's pair is not known yet (the first read has not landed)
      const uid = S.book.who, gen = bookGen, body = { id, expected_rev: S.book.rev, expected_default: S.book.sel };
      S.addrErr = null; S.addrPick = { id, surface }; bookSeq++; pickPaint();
      (async () => {
        const own = await ownedToken(uid);
        const live = () => !dead && gen === bookGen && !!S.addrPick;   // an identity change voids it (bookGen); only ONE pick can be in flight
        let r = { ok: false, reason: 'offline' };
        if (live() && own) r = await suApi.useMyAddress({ idToken: own, ...body });
        if (!live()) return;
        let won = false, adopted = false;
        if (r.ok === true && r.default_address === id && Number.isSafeInteger(r.default_address_rev)) {
          S.book = { ...S.book, sel: id, rev: r.default_address_rev }; won = true;
        } else {
          const b = await readBook(gen, uid);
          if (!live()) return;
          won = !!(b && b.sel === id); adopted = !!b && S.book === b;
        }
        S.addrPick = null; bookSeq++;
        if (won) { S.locPick = 'saved'; bookSave(); } else S.addrErr = surface;
        if (S.layer === 'addr' && won) closeLayer();
        pickPaint(won, adopted);
      })();
      return true;
    }
    // the pick's state reaches every surface: the shell's (Inicio, «Direcciones», its sheet) and an open store's (its sheet, «Cambiar»;
    // a 200 re-seeds its checkout — never a dispatched flow, the store's own rule)
    function pickPaint(settled, adopted) {
      if (S.layer === 'addr') renderLayer();   // Codex #173 #9: Inicio's open «Entregar en» sheet repaints too (a screen render keeps the layer)
      schedule();
      const ui = S.store && S.store.ui;
      if (ui && typeof ui.addrSettled === 'function') { try { ui.addrSettled(settled === true ? seedNow() : settled === false ? false : undefined, settled === false && adopted ? savedSeed() : undefined); } catch (_) {} }
    }
    // ── V-10 (PLAN-capp-v6-gaps-r4; MOCKUP-capp-address-edit C9wiJNfW, owner-approved 11-27; 3a editMyAddress / deleteMyAddress): edit or
    // delete ONE saved address — «Editar dirección», a step of Cuenta under «Direcciones» (no URL of its own), and the confirm sheet.
    // Every write sends the pair this device last SAW from the server (a read or its own 200 — never a 409 body). ONE write in flight
    // (S.aedit.busy / S.adel.busy): every exit is inert while it runs. A non-200 ends in ONE owned re-read (readBook — the device's book
    // from then on): the address gone ⇒ a delete landed / an edit has nothing left to edit («Esta dirección ya no existe.»); a 409 with the
    // address still there ⇒ the sand line, the typed values kept (Q6), one more tap sends with the fresh pair; anything else ⇒ the calm
    // error line. Deleting the address in use clears «en uso»: nothing is picked for the person (Q3) — the device location takes over
    S.aedit = null; S.adel = null; S.pinFor = null;   // pinFor: 'aedit' while the pin editor works for the edit step (frame 3)
    const SU_EDIT = () => (suMod && typeof suMod.editFieldsOk === 'function' ? suMod.editFieldsOk : null);
    // the edit's changed fields — only what differs from the stored entry; the pin unit whole (the stored detected text kept, Q4)
    function aeditFields(e) {
      const f = {}, label = e.label.trim(), details = e.details.trim();
      if (label !== e.a.label) f.label = label;
      if (details !== (e.a.details || '')) f.details = details;
      if (e.lat !== e.a.lat || e.lng !== e.a.lng) { f.detected = e.a.detected; f.lat = e.lat; f.lng = e.lng; }
      return f;
    }
    const aeditDirty = (e) => { const f = aeditFields(e), ok = SU_EDIT(); return Object.keys(f).length > 0 && !!ok && ok(f); };   // Q2: disabled until a VALID change
    const aeditVm = () => { const e = S.aedit; return { label: e.label, details: e.details, detected: e.a.detected, dirty: aeditDirty(e), refBad: aeditRefBad(e), busy: e.busy, err: e.err, conflict: e.conflict, mapSvg: CappUI.MAP_SVG }; };
    const aeditPaint = () => { if (!dead && S.tab === 'addredit') renderNow(); };
    // B3 (Codex #481 #5): a CHANGED reference under 3 letters is marked in place (the stored one is the server's: never flagged)
    const aeditRefBad = (e) => { const d = e.details.trim(); return d !== (e.a.details || '') && d.length < 3; };
    const aeditBusy = () => !!((S.aedit && S.aedit.busy) || (S.adel && S.adel.busy));
    // the step's ONE Back seam (Codex #481 #2 / #3): refused while its write is out; with its edit map up, Back closes the map (back on
    // the step). The edit map is the step's own: torn down with it, and its answer never reaches the device's location (pin-done)
    let aeditGuard = null;
    const unguardAedit = () => { const u = aeditGuard; aeditGuard = null; if (u) u(); };
    function aeditDrop() { S.aedit = null; S.adel = null; unguardAdel(); unguardAedit(); if (S.pinFor === 'aedit') { S.pinFor = null; if (S.layer === 'pin') closeLayer(false); } }
    // a 409's re-read entry (Codex #481 #4): what the person CHANGED stays typed; what they did not is the re-read's — never re-sent
    function aeditAdopt(e, a) {
      const mine = aeditFields(e);
      if (!('label' in mine)) e.label = a.label;
      if (!('details' in mine)) e.details = a.details || '';
      if (!('lat' in mine)) { e.lat = a.lat; e.lng = a.lng; }
      e.a = a;
    }
    function aeditOpen(id) {
      if (S.addrPick || aeditBusy() || !S.member || !S.book || S.book.load || !Number.isSafeInteger(S.book.rev)) return;   // never replaces an editor whose write is out
      const a = S.book.addresses.find((x) => x.id === id); if (!a) return;
      S.aedit = { id, uid: S.book.who, gen: bookGen, a, label: a.label, details: a.details || '', lat: a.lat, lng: a.lng, busy: false, err: false, conflict: false };
      unguardAedit(); aeditGuard = nav.guardBack(() => { if (!S.aedit) return 'none'; if (S.aedit.busy) return 'blocked'; if (S.pinFor === 'aedit' && S.layer === 'pin') { S.pinFor = null; closeLayer(); return 'closed'; } return 'none'; });
      nav.go({ name: 'addredit' });
    }
    // the outcome every non-200 shares: ONE owned re-read; the address gone ⇒ 'gone'; still there ⇒ the re-read entry (or null: no read)
    async function addrReread(gen, uid, id) {
      const b = await readBook(gen, uid);
      if (!b) return { b: null };
      const a = b.addresses.find((x) => x.id === id);
      return a ? { b, a } : { b, gone: true };
    }
    // back to «Direcciones» with the book as it now stands (frozen anew, in use first) and ONE toast
    function aeditLeave(msg) {
      if (S.layer === 'adel') closeLayer(false);
      aeditDrop(); bookSeq++;
      dirShown = S.book ? CappHome.bookOrder(S.book.addresses, S.book.sel) : null;
      if (S.tab === 'addredit') nav.back(); else schedule();
      toast(msg);
    }
    async function aeditSave() {
      const e = S.aedit; if (!e || e.busy || S.adel || !aeditDirty(e) || !S.book || S.book.who !== e.uid || !Number.isSafeInteger(S.book.rev)) return;
      const gen = bookGen, uid = e.uid, id = e.id, fields = aeditFields(e), body = { id, fields, expected_rev: S.book.rev, expected_default: S.book.sel };
      const live = () => !dead && gen === bookGen && S.aedit === e && !!S.member && S.member.uid === uid;
      e.busy = true; e.err = false; e.conflict = false; bookSeq++; aeditPaint();   // 4a
      const own = await ownedToken(uid); if (!live()) return;
      const r = own ? await suApi.editMyAddress({ idToken: own, ...body }) : { ok: false, reason: 'offline' };
      if (!live()) return;
      if (r.ok === true) {
        const entry = { ...S.book.addresses.find((x) => x.id === id), ...fields };
        S.book = { ...S.book, addresses: S.book.addresses.map((x) => (x.id === id ? entry : x)), sel: r.default_address, rev: r.default_address_rev };
        bookSave(); if (S.book.sel === id && S.locPick === 'saved') pickPaint(true);   // the address in use moved: a store re-seeds from it
        return aeditLeave('Dirección guardada.');   // 4b
      }
      const o = await addrReread(gen, uid, id);
      if (!live()) return;
      if (o.gone) return aeditLeave('Esta dirección ya no existe.');
      e.busy = false;
      if (r.reason === 'stale' && o.b) { aeditAdopt(e, o.a); e.conflict = true; } else e.err = true;   // 6 (the typed values stay, Q6) / 5
      bookSeq++; aeditPaint();
    }
    let adelGuard = null;
    const unguardAdel = () => { const u = adelGuard; adelGuard = null; if (u) u(); };
    function adelOpen() {
      const e = S.aedit; if (!e || e.busy || S.layer || !S.book) return;
      S.adel = { busy: false, err: false, conflict: false };
      openLayer('adel');
      unguardAdel(); adelGuard = nav.guardBack(() => { if (!S.adel) return 'none'; if (S.adel.busy) return 'blocked'; adelClose(); return 'closed'; });   // the ONE Back seam
      const h = $('adel-h'); if (h && typeof h.focus === 'function') h.focus();
    }
    function adelClose(restore = true) {
      if (S.adel && S.adel.busy) return;   // every exit is inert while the call is in flight
      S.adel = null; unguardAdel();
      if (S.layer === 'adel') closeLayer(restore);
    }
    const adelVm = () => { const e = S.aedit, d = S.adel; return { label: e.a.label, detected: e.a.detected, inUse: !!S.book && S.book.sel === e.id, busy: d.busy, err: d.err, conflict: d.conflict }; };
    async function adelConfirm() {
      const e = S.aedit, d = S.adel; if (!e || !d || d.busy || !S.book || S.book.who !== e.uid || !Number.isSafeInteger(S.book.rev)) return;   // ONE POST per tap burst
      const gen = bookGen, uid = e.uid, id = e.id, body = { id, expected_rev: S.book.rev, expected_default: S.book.sel };
      const live = () => !dead && gen === bookGen && S.aedit === e && S.adel === d && !!S.member && S.member.uid === uid;
      d.busy = true; d.err = false; d.conflict = false; bookSeq++; renderLayer(); aeditPaint();
      const own = await ownedToken(uid); if (!live()) return;
      const r = own ? await suApi.deleteMyAddress({ idToken: own, ...body }) : { ok: false, reason: 'offline' };
      if (!live()) return;
      let wasInUse = false;
      if (r.ok === true) {
        wasInUse = S.book.sel === id;
        S.book = { ...S.book, addresses: S.book.addresses.filter((x) => x.id !== id), sel: r.default_address, rev: r.default_address_rev };
        bookSave();
      } else {
        const o = await addrReread(gen, uid, id);
        if (!live()) return;
        if (!o.gone) { d.busy = false; if (r.reason === 'stale' && o.b) { aeditAdopt(e, o.a); d.conflict = true; } else d.err = true; bookSeq++; renderLayer(); aeditPaint(); return; }
        wasInUse = S.locPick === 'saved' && !S.book.sel;
      }
      if (S.locPick === 'saved' && !S.book.sel) { S.locPick = null; wasInUse = true; }   // 8c: nothing in use ⇒ the device location (never an auto-pick, Q3)
      unguardAdel();
      if (wasInUse) pickPaint(true);   // an open store hears it: its seed is the device location now
      aeditLeave('Dirección eliminada.');   // 8b
    }
    function aeditIdentity() {   // a sign-out / switch: nothing of the previous member's edit survives, no wait sends, no answer lands
      if (!S.aedit && !S.adel) return;
      if (S.layer === 'adel') closeLayer(false);
      aeditDrop(); if (S.tab === 'addredit') nav.tab({ name: 'account' });
    }
    // ── C-3 «Tarjetas guardadas» (PLAN-capp-C3-card-removal-r2 §3; MOCKUP-capp-card-removal v2, owner-approved 11-24): a step of Cuenta —
    // the member's saved cards (ONE GET per open) and the confirm sheet (ONE POST per tap burst). Memory only: no card data is ever stored.
    // Every await re-checks the identity and the generation — and, for the remove, the sheet's sequence — BEFORE the request and AFTER the
    // answer: a token wait or an answer that outlives its member sends / applies nothing. Dark until runtime.cards (package-capp CARDS_GATE)
    const cardMod = (n, f) => pick(o, n, f);
    // ── C-1 «Eliminar mi cuenta» (PLAN-capp-C1-account-deletion r0/r1/r3 §3; MOCKUP-capp-account-delete Bh3hojNd): a step of Cuenta with no
    // URL of its own. Dark until runtime.accountDelete (package-capp ACCOUNT_DELETE_GATE); members only, and only once the member is applied.
    // Frozen at open (rule 7, no reflow): the points line (S.rewardsHeld, memory only) and the privacy link (an https URL, else none)
    const delOn = () => !!(SU && suApi && runtime.accountDelete === true && S.member);
    const delOpen = () => { const uid = S.member.uid, rh = S.rewardsHeld && S.rewardsHeld.uid === uid ? S.rewardsHeld.v : null, l = legalVm();
      return { uid, points: rh === true || rh === false ? rh : null, refused: false, busy: false, error: false, privacy: l && CappHome.legalUrl(l.privacy) ? l.privacy : null }; };
    const LEFT_KEY = 'capp:left';
    let delSeq = 0, delGuard = null, delLeft = null;
    const delPaint = () => { if (!dead && S.tab === 'delacct') renderNow(); };
    const unguardDel = () => { const u = delGuard; delGuard = null; if (u) u(); };
    // a bounded wait: the value, or `fallback` once ms pass (a late answer is then ignored by the op check)
    const within = (p, ms, fallback) => new Promise((res) => { let done = false; const t = T.setTimeout(() => { done = true; res(fallback); }, ms); Promise.resolve(p).then((v) => { if (!done) { T.clearTimeout(t); res(v); } }, () => { if (!done) { T.clearTimeout(t); res(fallback); } }); });
    // r0 §3.3 / r1 §3.5-3.6 / r3 §3.2: ONE request per tap burst (the synchronous latch), every exit inert while it runs (the Back seam,
    // the tabs, «Cancelar»); each await re-checks the op, the member and the shell. No client pre-check: the server answers 409
    async function delConfirm() {
      const d = S.del; if (!d || d.busy || d.refused || !delOn() || S.member.uid !== d.uid) return;
      const op = ++delSeq, uid = d.uid;
      const live = () => !dead && !leaving && S.del === d && d.op === op && !!S.member && S.member.uid === uid;
      d.op = op; d.busy = true; d.error = false; delPaint();
      unguardDel(); delGuard = nav.guardBack(() => (S.del && S.del.busy ? 'blocked' : 'none'));
      const fail = () => { d.busy = false; d.error = true; unguardDel(); delPaint(); };   // frame 5 — no automatic retry
      const tok = await within(tokFor(uid), 12000, null);   // another user ⇒ tokFor's own leave runs; nothing is sent
      if (!live()) return; if (!tok) return fail();
      const r = await suApi.deleteAccount({ idToken: tok });   // bounded inside (25 s)
      if (!live()) return;
      if (r.ok) return void delTeardown(uid, r.state);
      if (r.reason === 'order_in_progress') { d.busy = false; d.refused = true; unguardDel(); delPaint(); return; }   // frame 3
      if (r.reason === 'unauthenticated') { unguardDel(); d.busy = false; return void signOutNow(); }   // the identity ended: the sign-out leave, no deletion toast
      // 403 / 5xx / 503 / offline / the 25 s bound: ONE status read makes the outcome certain (never a re-send)
      const tok2 = await within(tokFor(uid), 12000, null);
      if (!live()) return; if (!tok2) return fail();
      const s = await suApi.deletionStatus({ idToken: tok2 });   // bounded inside (12 s)
      if (!live()) return;
      if (s.state === 'deleted' || s.state === 'requested') return void delTeardown(uid, s.state);
      fail();   // active / pending / unknown: frame 5 (truthful: nothing confirmed)
    }
    // r1 §3.7 + r3 §3.2: the account is gone (or requested) server-side, so the exit is never refused: the device marker, push (G5's
    // record, the phone step bounded 3 s), the SDK sign-out (bounded 3 s; boot heals the SDK), then leave's wipe + restart; the next boot toasts
    function delTeardown(uid, state) {
      delLeft = state === 'requested' ? 'requested' : 'deleted';
      leave('delete', null, async () => {
        CappDeviceAccount.forget(storage);
        const c = runtime.push === true && SU ? pushCore() : null;
        if (c && c.available()) { S.pushPrefs = null; S.pushReady = null; c.forgetDeleted(uid).catch(() => {}); await within(c.nativeDone(), 3000, false); }
        await within(fbAuth.signOutIf(uid), 3000, false);   // Codex #534 #1: only the deleted account's session
        return true;
      });
    }
    const cardsEp = () => { const e = runtime.cards && runtime.cards.endpoints; return e && typeof e.listCards === 'string' && typeof e.removeCard === 'string' ? e : null; };
    const cardsOn = () => !!(SU && S.member && cardsEp() && payFetchFn());
    let cardsGen = 0, cardGuard = null;
    const cardsCurrent = (gen, uid) => !dead && !leaving && gen === cardsGen && !!S.member && S.member.uid === uid;
    const unguardCard = () => { const u = cardGuard; cardGuard = null; if (u) u(); };
    const cardsPaint = () => { if (!dead && S.tab === 'cards') renderNow(); };
    const cardsStepVm = () => ({ rows: S.cards.rows, load: S.cards.load, inert: !!(S.cardRm && S.cardRm.busy) });
    // silent: the quiet re-read after a removal — the list stays as it is while it runs, and a failed one keeps the pruned list
    function cardsLoad(silent) {
      if (!cardsOn()) return;
      const gen = ++cardsGen, uid = S.member.uid;
      if (!silent || !S.cards || S.cards.who !== uid) S.cards = { who: uid, load: 'pending', rows: [], tails: {} };
      (async () => {
        const tok = await ownedToken(uid);
        if (!cardsCurrent(gen, uid)) return;   // a token that outlived its member: no request
        const list = tok ? await cardMod('CappApi', './capp-api.js').cardsRead(payFetchFn(), cardsEp().listCards, { Authorization: `Bearer ${tok}` }, { timers: T }) : null;
        if (!cardsCurrent(gen, uid)) return;   // a late answer of a gone member: dropped
        if (!list) { if (S.cards.load) { S.cards.load = 'failed'; cardsPaint(); } return; }
        const tails = {};
        for (const c of list.cards) if (c && typeof c.card_id === 'string' && typeof c.last4 === 'string') tails[c.card_id] = c.last4;
        const held = silent && cardsFocusHeld();
        S.cards = { who: uid, load: null, rows: cardMod('CappPayCard', './capp-pay-card.js').cardsVm(list).rows, tails };
        cardsPaint();
        if (held) focusCardsTarget();
        if (silent) S.cardsFocus = null;
      })();
    }
    // the focus after a removal (✓374-2): a LOGICAL target — the card after the removed one, else the one before, else «Volver» —
    // resolved against the list as it stands after EACH render (the prune's, then the re-read's while focus has not moved)
    function focusCardsTarget() {
      const f = S.cardsFocus; if (!f || dead) return;
      const has = (id) => !!id && !!S.cards && S.cards.rows.some((c) => c.card_id === id);
      f.sel = has(f.after) ? `[data-act="card-rm"][data-card="${CSS_ESC(f.after)}"]` : has(f.before) ? `[data-act="card-rm"][data-card="${CSS_ESC(f.before)}"]` : '[data-act="cards-back"]';
      const el = app.querySelector(f.sel); if (el && typeof el.focus === 'function') el.focus();
    }
    const cardsFocusHeld = () => {
      const f = S.cardsFocus, ae = doc.activeElement, step = app.querySelector('.cards-step');
      return !!f && !!step && (!ae || ae === doc.body || (step.contains(ae) && !!f.sel && ae.matches(f.sel)));
    };
    function cardRmOpen(id) {
      if (S.layer || !S.cards || S.cards.load || !S.cards.rows.some((c) => c.card_id === id)) return;
      S.cardRm = { id, busy: false, err: false };
      openLayer('cardrm');
      layerOpener = { ...(layerOpener || {}), fb: '[data-act="cards-back"]' };   // the opener gone ⇒ «Volver»
      unguardCard();
      cardGuard = nav.guardBack(() => { if (!S.cardRm) return 'none'; if (S.cardRm.busy) return 'blocked'; cardRmClose(); return 'closed'; });   // the ONE Back seam
      focusCardHeading();   // Codex #408 P2: focus moves INTO the dialog (the opener is captured by openLayer first)
    }
    function cardRmClose(restore = true) {
      if (S.cardRm && S.cardRm.busy) return;   // every exit is inert while the call is in flight (frame 4a)
      S.cardRm = null; unguardCard();
      if (S.layer === 'cardrm') closeLayer(restore);
    }
    const focusCardHeading = () => { const h = $('cardrm-h'); if (h && typeof h.focus === 'function') h.focus(); };
    async function cardRmConfirm() {
      const r = S.cardRm; if (!r || r.busy || !cardsOn()) return;   // the synchronous latch: ONE POST per tap burst — the state-level guard (the 4a disabled pill also blocks a second tap; this one does not depend on the markup)
      const id = r.id, gen = cardsGen, uid = S.member.uid;
      const live = () => cardsCurrent(gen, uid) && S.cardRm === r;   // the same member, generation and sheet (a closed / torn-down sheet is another object)
      r.busy = true; r.err = false; renderLayer(); cardsPaint(); focusCardHeading();   // 4a
      const tok = await ownedToken(uid);   // bounded (12 s)
      if (!live()) return;   // the member, the generation or the sheet moved while waiting: NO request
      const out = tok ? await cardMod('CappApi', './capp-api.js').cardRemove(payFetchFn(), cardsEp().removeCard, { Authorization: `Bearer ${tok}` }, id, { timers: T }) : 'failed';
      if (!live()) return;   // a late answer: ignored (no toast, no prune)
      if (out === 'failed') { r.busy = false; r.err = true; renderLayer(); cardsPaint(); focusCardHeading(); return; }   // frame 6 — no automatic retry
      // 'removed' or 'gone' (404: already gone / never this member's): the row leaves, one toast, a quiet re-read
      const rows = S.cards.rows, i = rows.findIndex((c) => c.card_id === id), tails = { ...S.cards.tails }; delete tails[id];
      S.cardsFocus = { after: i >= 0 && rows[i + 1] ? rows[i + 1].card_id : null, before: i > 0 ? rows[i - 1].card_id : null, sel: null };
      S.cards = { ...S.cards, rows: rows.filter((c) => c.card_id !== id), tails };
      S.cardRm = null; unguardCard(); layerOpener = null;
      if (S.layer === 'cardrm') closeLayer(false);
      cardsPaint(); focusCardsTarget();
      toast('Tarjeta quitada.');
      cardsLoad(true);
    }
    // a new identity (sign-out, a switch): nothing of the previous member's cards survives — no wait sends, no answer lands
    function cardsIdentity() {
      cardsGen++; S.cards = null; S.cardsFocus = null;
      S.cardRm = null;
      unguardCard();
      if (S.layer === 'cardrm') closeLayer(false);
      if (S.tab === 'cards') nav.tab({ name: 'account' });
    }
    function identityChanged() {
      privStop(); S.priv = null;   // V-6 / V-7: the previous identity's read is not retried, its driver contact gone
      bookIdentity();   // C-DIR-1: the previous member's book leaves the device and every surface
      cardsIdentity();   // C-3
      if (S.del) { S.del = null; unguardDel(); } if (S.tab === 'delacct') nav.tab({ name: 'account' });   // C-1: the step leaves with its member
      if (S.tab === 'addresses' && !(S.member && S.book)) nav.tab({ name: 'account' });
      favIdentity();
      ordersGen++; S.ordersRead = null;   // any in-flight history read is void; nothing of the previous identity is shown
      rateGen++; rateCache.clear(); if (S.layer === 'rate') { S.rate = null; closeLayer(); }   // C-2: nothing of the previous identity's ratings
      S.held = null; S.reorder = null; S.carry = null;   // Codex VP r1 #2: a held tap / «Volver a pedir» of the previous identity never lands
      xDrop(); if (S.tab === 'xorder' && !S.store) nav.tab({ name: 'orders' });   // V-3 (b): another identity never sees her cross-device tracker
      receiptGen++; prefetchGen++; S.receipt = null; receiptCache.clear(); receiptInflight.clear(); if (S.tab === 'receipt' && !S.store) nav.tab({ name: 'orders' });   // nor a receipt of hers
      const od = S.order, who = ownerNow();
      if (od && who !== null && od.owner !== who) {
        if (od.owner === 'guest' && who && who.startsWith('u:') && od.claimedBy === who) { dropPin(od.order_id); od.owner = who; od.key = null; saveActive(); }   // claimed via the offer (the server revokes its guest keys); #557-5: the guest-owned PIN record goes — the member's read brings it back
        else if (od.owner === 'guest' && who && who.startsWith('u:')) { stopOrder(); dropActive(); }                       // a different member
        else stopOrder();                                                                                                   // hidden, kept for its owner
      }
      if (who && who.startsWith('u:')) { try { if (storage) storage.removeItem(GUEST_ORDERS_KEY); } catch (_) {} }   // V-3 (c): a sign-in wipes the guest's «Los de este teléfono» (plan: wiped by sign-in)
      if (S.tab === 'order' && !activeOrder()) { if (S.order && CappOrder.FINAL.has(S.order.status) && S.order.owner === who) { /* its final screen stays */ } else nav.tab({ name: 'home' }); }
      if (awaitOrderRoute && who !== null) {   // the deferred /r/{rid}/pago: its order now (owned), else the store as a cold link
        const aw = awaitOrderRoute, rr = aw.r; awaitOrderRoute = null;
        // Codex Pedidos r3: the intent carries its navigation generation — any navigation since it was deferred voids it
        if (aw.gen === navGen) {
          if (activeOrder() && S.order.rid === rr.rid) { if (ssGet() === 'link') entryLink = true; quietly(() => { if (nav.tab({ name: 'orders' })) nav.go({ name: 'order' }); }); return; }   // V-11: not a leave; the link world restored as the immediate path does (Codex #442 #2)
          pendingRoute = { r: rr, gen: ++navGen, mounted: false }; subscribeMenu(rr.rid); cache.get(rr.rid); tryRoute();
        }
      }
      // Codex Pedidos r2: the admitted owner's order resumes its live stream where it is shown (Pedidos / its screen)
      if ((S.tab === 'orders' || S.tab === 'order') && activeOrder()) resumeOrder();
      if (S.tab === 'orders' && !S.store) { loadOrders(); renderNow(); }
    }
    function resumeOrder() { const od = activeOrder(); if (od && privWanted(od)) privRead(od); if (od && orderStream) { repay(od); return; } if (!od || orderStream) return; if (!od.windowText) windowOrder(od); streamOrder(od); streamPay(od); if (od.payAdj) od.payAdj.seen = null; }
    function stopOrder() { orderGen++; privOff(); closeStream(); if (orderNum) { try { orderNum.stop(); } catch (_) {} } orderNum = null; if (orderFlipT !== null) { T.clearTimeout(orderFlipT); orderFlipT = null; } }
    function showOrder(rid, d) {
      stopOrder();
      const prev = S.order; if (prev && typeof prev.order_id === 'string' && prev.order_id !== (d.order_id || null)) dropPin(prev.order_id);   // #558-2: a replaced order's PIN goes with its record
      const row = dir.view().rows.find((r) => r.rid === rid), e = (row && row.entry) || {};
      S.order = { ...d.order, rid, order_id: d.order_id || null, token: typeof d.tracking_token === 'string' ? d.tracking_token : null, status: 'new',
        storeName: e.name || '', branch: e.branch || '', storeAddr: e.pickup_addr || '', display_number: null,
        hubLat: Number.isFinite(e.hub_lat) ? e.hub_lat : null, hubLng: Number.isFinite(e.hub_lng) ? e.hub_lng : null,   // V-9: the pickup directions
        grant: d.signup_grant && typeof d.signup_grant.token === 'string' ? { token: d.signup_grant.token, expires_at: d.signup_grant.expires_at } : null, offerDone: false,
        sdkCard: sdkCardOk(d.card) ? { brand: d.card.brand, last4: d.card.last4 } : null,   // S2-checkout 8: the placed card (display only)
        placedAt: Number(nowMs()), windowText: null, driver: null, stacked: false, doneAt: null, owner: ownerNow() || 'guest',
        // the arrival window: the SAVED promise the placement reply carried (no pop-in) + the served zone it is read in
        ...(pwOn() ? { tz: pwTz(e),
          ...(d.promise && typeof d.promise === 'object' && 'win' in d.promise ? { pw: { promised: d.promise.win || null, display: d.promise.win || null, late: false } } : {}) } : {}) };
      S.order.key = S.order.owner === 'guest' && typeof d.order_key === 'string' && OKEY_RE.test(d.order_key) ? d.order_key : null;   // §P: a guest's only
      windowOrder(S.order); streamOrder(S.order); streamPay(S.order); saveActive(); guestSnap(S.order);   // V-3 (c): a guest's order joins its list
      if (typeof d.pin === 'string') acceptPin(pinCap(), d.pin);   // V-6: the placement's PIN (returned once)
      const ON = OrderNumberMod(), base = typeof runtime.rtdbBase === 'string' ? runtime.rtdbBase : null;
      if (ON && base && typeof o.readPublic === 'function' && !S.order.scheduled) {
        const mine = S.order;
        orderNum = ON.createOrderNumber({ base, read: (u) => o.readPublic(u), setTimeout: T.setTimeout, clearTimeout: T.clearTimeout,
          paint: (state, n) => { if (dead || S.order !== mine) return; mine.display_number = state === 'number' ? n : (mine.display_number || null); saveActive(); if (state === 'number') guestSnap(mine); if (S.tab === 'order' && !S.store) renderNow(); } });
        orderNum.start(S.order.token);
      }
      if (S.order.scheduled && Number.isFinite(S.order.scheduledFor)) {
        const at = S.order.scheduledFor + CappOrder.REVIEW_AFTER_MS - Number(nowMs());
        if (at > 0 && at < 2147483647) orderFlipT = T.setTimeout(() => { orderFlipT = null; if (!dead && S.tab === 'order' && !S.store) renderNow(); }, at + 1);
      }
      quietly(() => { if (nav.tab({ name: 'home' })) nav.go({ name: 'order' }); });   // V-11: not a leave
    }
    // the live order screen's context — ONE source for this phone's order and V-3 (b)'s cross-device tracker (advisor 11-28, tenet 4)
    const liveCtx = (v) => ({ entry: entryOf(), now: Number(nowMs()), dark: app.classList.contains('dark'), helpOk: !!supportWa(), desk: !!v.desk });
    function orderScreenHtml(v) {
      const od = S.order;
      return CappHome.shellWrap(v, CappOrder.orderHtml({ ...od, pin: pinFor(od) }, { ...liveCtx(v), contact: !!contactFor(od),
        shareOk: !!(od.token && trackBaseOf(od.rid)), receiptOpen: !!S.orderReceipt, offerHtml: offerHtml(od), rateHtml: orderRateHtml(od), pay: payPieces(od), ...pushOrder(od), ...pwView(od) }));
    }
    // MOCKUP-capp-guest-checkout frame 7 (owner 10-27) in v6's .rw slot: a GUEST whose card order returned a live signup grant (the
    // phone already verified — no second code), under the shell's own sign-in (runtime.signup); «Ahora no» hides it for this order
    function offerHtml(od) {
      if (!SU || !signup || S.member || od.offerDone || !od.grant) return '';
      return CappUI.accountOfferHtml({ grant: od.grant, now: Number(nowMs()), phone: od.phone, email: od.email });
    }
    let offerBusy = false;
    async function offerCreate() {
      const od = S.order; if (!od || !od.grant || offerBusy || !suApi || !fbAuth) return;
      const em = app.querySelector('#offer-email'), email = em ? String(em.value || '').trim() : od.email;
      offerBusy = true;
      let uid = null, r = null, pendUid = null;
      // C5 (PLAN-capp-multitab-gate-r7): the offer's sign-in is live only while this tab, its identity, its order and its device stamp
      // are the ones it started with — checked before the redeem is sent and inside the adapter's queue slot (C1: skipped at its turn, or
      // undone scoped to its uid when it lands stale); a reply landing after a leave signs nothing in (the SDK is never flipped by a tab that left)
      // Codex #427 #1: also the device's CURRENT shared stamp and the SDK's CURRENT user, read inside the slot — another tab's admission
      // is seen at once, never only after its storage event reaches this tab (the SDK may be the offer's own new user once it landed)
      const g0 = memberGen, stamp0 = myStamp, sdk0 = fbAuth.current();
      const liveOffer = () => !dead && !leaving && memberGen === g0 && S.order === od && myStamp === stamp0 && rawGet(OWNER_KEY) === stamp0
        && (fbAuth.current() === sdk0 || (!!ownSignIn && fbAuth.current() === ownSignIn));
      try {
        // G3: who is redeeming — the admitted member's own token, or a tab SETTLED as a guest; anything else sends nothing
        const tok = S.member ? await ownedToken(S.member.uid) : null;
        const who = S.member ? (tok ? { idToken: tok } : null) : authNow() === 'guest' ? { asGuest: true } : null;
        if (who && liveOffer()) r = await suApi.redeemSignupGrant({ grant: od.grant.token, email, name: od.name || '', ...who });
        if (r && r.ok && r.token) uid = await fbAuth.signInWithCustomToken(r.token, { live: liveOffer, before: () => { pendUid = ownSignIn = pendingMark.set(r.token); } });   // liveness: the slot's
      } catch (_) { uid = null; }
      ownSignIn = null;
      if (!uid && pendUid) pendingDone(pendUid);   // C4: an undone / failed sign-in leaves no marker
      offerBusy = false;
      if (dead || S.order !== od) return;
      // Codex #428 #3: re-checked AFTER the slot resolved — another tab's ownership can land between the slot's last check and here: the
      // landed sign-in is undone (scoped to its uid) and never admitted
      if (typeof uid === 'string' && uid && rawGet(OWNER_KEY) !== stamp0) { fbAuth.signOutIf(uid).catch(() => {}); pendingDone(uid); uid = null; }
      if (!uid && r && r.ok && r.token && !liveOffer()) return;   // a stale tab (another identity holds the device): nothing more here — its leave follows
      if (typeof uid === 'string' && uid) { od.offerDone = true; od.claimedBy = `u:${uid}`; await signedIn({ uid, name: (r && r.name) || od.name || '', phone: od.phoneWire, email: email || null, isNew: !!(r && r.isNew) }); if (!dead && S.tab === 'order' && !S.store) renderNow(); return; }
      // a grant the server would not redeem (expired, consumed): the approved sign-in sheet, pre-filled — never a dead control
      od.offerDone = true; renderNow(); openSignin({ ctx: 'account', prefill: od.phoneWire || null });
    }
    function orderAct(a) {
      const od = S.order; if (!od) return false;
      // v6: the app's close ⇒ «Pedidos» (data-tab="orders"); «Hacer otro pedido» ⇒ Inicio. The order stays ACTIVE (its record kept);
      // only the live work pauses — reopening it resumes the stream
      if (a === 'order-close') { stopOrder(); nav.tab({ name: 'orders' }); return true; }
      if (a === 'order-rate') { if (od.order_id) openRate(od.order_id); return true; }   // C-2: «Valorar tu pedido» / «Ver tu calificación»
      if (a === 'order-again') { stopOrder(); if (entryLink && od.rid) { enter(od.rid, null); return true; } nav.tab({ name: 'home' }); return true; }   // V-11 (v6 P:2117): the link's store
      if (a === 'order-receipt') { S.orderReceipt = !S.orderReceipt; renderNow(); return true; }
      if (a === 'order-call' || a === 'order-wa-driver') { const p = contactFor(od); if (p) openExternal(a === 'order-call' ? `tel:${p.phone}` : `https://wa.me/${p.phone.slice(1)}`); return true; }   // V-7: built HERE (the wa.me CSP exemption is the shell's)
      if (a === 'order-help') { openHelp({ num: od.display_number, storeName: od.storeName, windowText: CappOrder.FINAL.has(od.status) ? null : od.windowText }); return true; }   // C-5
      if (a === 'order-share') {
        const b = trackBaseOf(od.rid); if (!b || !od.token) return true;
        const url = `${b}/${encodeURIComponent(od.token)}`, nv = win && win.navigator;
        try { if (nv && nv.clipboard && typeof nv.clipboard.writeText === 'function') nv.clipboard.writeText(url).catch(() => {}); } catch (_) {}
        toast('Link de seguimiento copiado'); return true;
      }
      return false;
    }
    // ── a past order's RECEIPT (v6: a Pedidos past row opens the order screen in its past state, its «Resumen del pedido» open). The
    // screen draws AT ONCE from the row (store, status, items_text, total); the receipt read (getMyOrders ?order_id, NOTE-getMyOrders-
    // receipt) fills the lines, the envío / descuento / propina, the tender and the address. Bound to the identity like the history
    // read; kept per identity for an instant reopen. A refused / failed read leaves the row's screen (no new copy)
    // C-6a: the footer's Términos / Privacidad — the platform's legal URLs (getSignupConfig, the sign-in sheet's own source): held in
    // MEMORY once known and persisted opportunistically (a failed write never loses them — Codex C-6a r1 #4); asked ONCE per session at
    // idle, and only if — at that moment — the desktop Inicio still shows and the shell is alive (r1 #3)
    const LEGAL_KEY = 'capp:legal';
    let legalAsked = false, legalMem = null, legalSettled = false;
    const legalVm = () => { if (legalMem) return legalMem; const l = readJ(LEGAL_KEY); return l && typeof l === 'object' ? { terms: l.terms, privacy: l.privacy } : null; };
    const legalPending = () => !!suApi && typeof suApi.config === 'function' && !legalSettled && !legalVm();
    const onDeskHome = () => !dead && S.tab === 'home' && !S.store && !S.neutral && !!view && view.desk();
    // C-2: the gate widened to «desktop Inicio OR Cuenta showing» (Cuenta's legal row + its step) — the same ask, the same cache
    const legalWanted = () => gate !== 'sealed' && (onDeskHome() || (!dead && !S.store && !S.neutral && (S.tab === 'account' || S.tab === 'legal')));   // never while sealed (C-7 C3: nothing written while frozen)
    // the step's ONE state: both URLs known (https) ⇒ ready; else in flight ⇒ pending; else (failed, legal_ready:false) ⇒ failed (frame 3b)
    const legalState = () => { const l = legalVm(); return l && CappHome.legalUrl(l.privacy) && CappHome.legalUrl(l.terms) ? 'ready' : legalSettled ? 'failed' : 'pending'; };
    function legalRetry() { if (legalState() !== 'failed') return; legalAsked = false; legalSettled = false; renderNow(); askLegal(); }
    function askLegal() {
      if (legalAsked || !suApi || typeof suApi.config !== 'function' || !legalWanted()) return;
      legalAsked = true;
      const later = (f) => (win && typeof win.requestIdleCallback === 'function' ? win.requestIdleCallback(f, { timeout: 2000 }) : T.setTimeout(f, 200));
      later(() => {
        if (!legalWanted()) { legalAsked = false; return; }   // left Inicio / the desk / Cuenta before idle: nothing dispatched; asked again on return
        suApi.config().then((c) => {
          if (gate === 'sealed') return;   // an answer landing in a sealed (bfcache) page writes nothing; a restored page reloads
          legalSettled = true;
          if (dead || !c || c.ok !== true || c.legalReady !== true) { if (!dead && legalWanted()) renderNow(); return; }   // no legal ⇒ the reserved slots go (C-2: frame 3b)
          const next = { terms: c.termsUrl, privacy: c.privacyUrl }, changed = JSON.stringify(legalVm()) !== JSON.stringify(next);
          legalMem = next; writeJ(LEGAL_KEY, next);
          if (changed && legalWanted()) renderNow();
        }, () => { legalSettled = true; if (!dead && legalWanted()) renderNow(); });
      });
    }
    let receiptGen = 0; const receiptCache = new Map(), receiptInflight = new Map();
    // the receipt's head row: «Pedidos»' cached row, else one built from the order's own kept receipt (a tapped push — P2-8)
    function receiptRowOf(oid) {
      const who = ownerNow(), rd = S.ordersRead && S.ordersRead.who === who ? S.ordersRead : null;
      const row = rd && typeof oid === 'string' ? rd.past.find((r) => r.order_id === oid) : null;
      if (row) return row;
      const d = typeof oid === 'string' ? receiptCache.get(oid) : null;
      return d ? { order_id: d.order_id, restaurant: d.restaurant, ts: d.ts, order_type: d.order_type, status: d.status, display_number: d.display_number, items_text: d.items_text,
        total: d.totals && Number.isSafeInteger(d.totals.total_cents) ? d.totals.total_cents / 100 : null } : null;
    }
    function openReceipt(oid) {
      const who = ownerNow();
      if (who === 'guest') {   // V-3 (c) frames 4 / 5: the phone's own snapshot — no request, nothing secret in it
        const g = guestOrdersRead().find((x) => x.order_id === oid); if (!g) return false;
        S.receipt = { oid, who, row: { order_id: g.order_id, restaurant: g.rid, order_type: g.type, status: g.last_status, display_number: g.display_number, items_text: g.items_line, total: g.total, ts: g.placed_at }, data: null, failed: false, guest: g };
        return true;
      }
      const row = receiptRowOf(oid);
      if (!row || !S.member || CappOrder.PRE_LIVE.has(row.status)) return false;   // Codex #494 #3: a pre-live order has no done receipt
      S.receipt = { oid, who, row, data: receiptCache.get(oid) || null, failed: false };
      if (!S.receipt.data) loadReceipt(S.receipt);
      return true;
    }
    // ONE read per order per identity: the open and the idle prefetch share it (in flight or kept); null = refused / failed / stale
    function readReceipt(oid) {
      if (receiptCache.has(oid)) return Promise.resolve(receiptCache.get(oid));
      if (receiptInflight.has(oid)) return receiptInflight.get(oid);
      const gen = receiptGen, uid = S.member && S.member.uid;
      if (!uid || !suApi || !fbAuth) return Promise.resolve(null);
      const p = (async () => {
        const tok = await ownedMemberToken(uid);
        const r = tok ? await suApi.getReceipt({ idToken: tok, orderId: oid }) : { ok: false, reason: 'unauthenticated' };
        const cur = sdkNow();   // Codex #519: the SDK's user NOW
        if (dead || gen !== receiptGen || !S.member || S.member.uid !== uid || !cur || cur.uid !== uid) return null;   // another identity now: not theirs
        if (!r.ok) return null;
        receiptCache.set(oid, r.receipt); return r.receipt;
      })();
      receiptInflight.set(oid, p); p.then(() => { if (receiptInflight.get(oid) === p) receiptInflight.delete(oid); });
      return p;
    }
    async function loadReceipt(rc) {
      const d = await readReceipt(rc.oid);
      if (dead || S.receipt !== rc) return;
      if (d) rc.data = d; else rc.failed = true;   // a refused / failed read: the row's own tail (nothing guessed)
      if (S.tab !== 'receipt' || S.store) return;
      // the held tail goes IN PLACE of its marker — nothing already drawn is touched (advisor 11-01, option A)
      const mark = app.querySelector('[data-rc-tail]');
      if (mark) { const tpl = doc.createElement('template'); tpl.innerHTML = CappOrder.orderHtml(receiptVm(rc), { ...receiptCtx(), tailOnly: true }); mark.replaceWith(tpl.content); }
      else renderNow();
    }
    // advisor 11-01 (3a): once «Pedidos» has painted, at idle, the first ≤ 5 past rows' receipts — ONE at a time, the same kept
    // receipts, void on any identity change — so the usual first open is complete at once. Bounded: never the whole list
    const PREFETCH_MAX = 5;
    const idle = (f) => (win && typeof win.requestIdleCallback === 'function' ? win.requestIdleCallback(f, { timeout: 2000 }) : T.setTimeout(f, 200));
    let prefetchGen = 0;
    // ── C-2 · THE RATING SHEET (PLAN §C-2; MOCKUP-capp-desktop-D3 r3 §9.2; advisor rulings 11-02) ── an ADMITTED member's own orders only
    // (the server has no guest path), behind runtime.ratings (dark until the owner turns it on). Reads: getMyRating per order, cached per
    // uid; the Pedidos rows read at most RATE_READS per view, sequentially at idle, their line's box reserved; the delivered order screen
    // reads its order at idle with the button's box reserved. The ONE nudge: the newest delivered order THIS device placed, once per order
    // id ever, at idle on Inicio — never over a store / checkout or an open sheet. «Ahora no» / Enviar retire the order from the nudge.
    const RATE_READS = 5, RATE_WINDOW_MS = 7 * 24 * 3600e3, RATE_SEEN_MS = 8 * 24 * 3600e3;
    const RATE_NUDGE_KEY = 'capp:rate_nudge', RATE_DONE_KEY = 'capp:rate_done', RATE_DONE_MAX = 20;
    const rateCache = new Map(); let rateGen = 0, rateNudgeTried = false, pedidosGen = 0, pedidosRun = Promise.resolve();
    const rateUid = () => (runtime.ratings === true && !!CappRate && !!suApi && !!fbAuth && S.member && S.member.uid ? S.member.uid : null);
    const doneOf = (st) => st === 'delivered' || st === 'collected';
    // ONE read per order per uid: a read in flight is shared (its promise); 'queued' reserves an entry's box before its read starts
    function readRating(oid) {
      const uid = rateUid(); if (!uid) return Promise.resolve(null);
      const hit = rateCache.get(oid);
      if (hit && hit.who === uid) { if (hit.phase === 'ready') return Promise.resolve(hit); if (hit.phase === 'pending') return hit.p; }   // failed / queued ⇒ read
      const gen = rateGen;
      const p = (async () => {
        const tok = await ownedMemberToken(uid);
        const r = tok ? await suApi.getMyRating({ idToken: tok, orderId: oid }) : { ok: false };
        if (dead || gen !== rateGen || rateUid() !== uid) return null;
        rateCache.set(oid, r.ok ? { phase: 'ready', who: uid, canRate: r.canRate, rating: r.rating, editableUntil: r.editableUntil } : { phase: 'failed', who: uid });
        return r.ok ? rateCache.get(oid) : null;
      })();
      rateCache.set(oid, { phase: 'pending', who: uid, p });
      return p;
    }
    // the entry state of one order: null (nothing drawn) | 'pending' | 'rate' | 'rated' | 'late'
    function rateState(oid) {
      const e = rateCache.get(oid); if (!e || e.who !== rateUid()) return null;
      if (e.phase === 'pending' || e.phase === 'queued') return 'pending';
      if (e.phase !== 'ready') return null;
      if (e.rating) return 'rated';
      if (e.canRate) return 'rate';
      return Number.isFinite(e.editableUntil) ? 'late' : null;   // fulfilled, window over, never rated; not fulfilled / closed ⇒ nothing
    }
    function orderRateHtml(od) {
      const uid = rateUid();
      if (!uid || !od || od.owner !== `u:${uid}` || !doneOf(od.status) || !od.order_id) return '';
      const e = rateCache.get(od.order_id);
      if (!e || e.who !== uid) {   // its read at idle; the button's box reserved meanwhile
        rateCache.set(od.order_id, { phase: 'queued', who: uid });
        idle(async () => { await readRating(od.order_id); if (!dead && S.tab === 'order' && S.order === od && !S.store) renderNow(); });
      }
      return CappRate.ctaHtml(rateState(od.order_id));
    }
    // a past row inside the window (by its placement time — the server decides) gets a line; beyond the read cap, nothing
    const rowRateable = (r) => doneOf((CappOrder.fromTracking({ status: r.status }, r.order_type || 'delivery') || {}).status) && Number(nowMs()) - r.ts < RATE_SEEN_MS;
    function rowRateHtml(r) {
      if (!rateUid() || !rowRateable(r)) return '';
      const st = rateState(r.order_id), e = rateCache.get(r.order_id);
      return st ? CappRate.lineHtml(st, r.order_id, e && e.rating && Number.isInteger(e.rating.store) ? e.rating.store : null) : '';
    }
    function readPedidosRatings() {
      const rd = S.ordersRead; if (!rateUid() || !rd || rd.phase !== 'ready') return;
      // a row still unread (never read, or queued by a view that was left) — at most RATE_READS for THIS view
      const unread = (id) => { const e = rateCache.get(id); return !e || e.phase === 'queued'; };
      const ids = rd.past.filter((r) => rowRateable(r) && unread(r.order_id)).slice(0, RATE_READS).map((r) => r.order_id);
      if (!ids.length) return;
      const gen = rateGen, view = ++pedidosGen, uid = rateUid(); for (const id of ids) rateCache.set(id, { phase: 'queued', who: uid });
      if (S.tab === 'orders' && !S.store) renderNow();   // the lines' boxes reserved before any read lands
      // Codex C-2 r1 #2: ONE chain for every view — a new view's batch starts only after the previous one's read in flight, and a
      // superseded view's batch stops (its unread rows stay queued for the next view, inside that view's cap)
      pedidosRun = pedidosRun.then(() => new Promise((done) => idle(async () => {
        for (const id of ids) {
          if (dead || gen !== rateGen || view !== pedidosGen || S.tab !== 'orders' || S.store) break;
          await readRating(id);
          if (!dead && gen === rateGen && view === pedidosGen && S.tab === 'orders' && !S.store) renderNow();
        }
        done();
      })));
    }
    // what the sheet needs of an order: its store (names its dishes from the store's own menu), number, mode, purchased dish ids
    // C-2 rider name (advisor 11-14, source (a)): the rider's first name comes ONLY from the order's Pedidos ROW (getMyOrders already sent
    // it — no extra read, no pop-in); any other path (the live order, the nudge) without that row ⇒ none (the sheet's fallback)
    function rateCtxOf(oid) {
      const od = S.order;
      const rd = S.ordersRead, row = rd && rd.past ? rd.past.concat(rd.active).find((r) => r.order_id === oid) : null;
      const driver = row && typeof row.driver_first_name === 'string' ? row.driver_first_name : null;
      if (od && od.order_id === oid) return { oid, rid: od.rid, num: od.display_number || null, mode: od.mode, dishIds: (od.lines || []).map((l) => l && l.dish_id), driver };
      if (row) return { oid, rid: row.restaurant, num: row.display_number || null, mode: row.order_type === 'pickup' ? 'pickup' : 'delivery', dishIds: (row.items || []).map((l) => l && l.dish_id), driver };
      const c = rateCandidate();
      return c && c.order_id === oid ? { oid, rid: c.rid, num: c.num || null, mode: c.mode, dishIds: c.dish_ids || [], driver: null } : null;
    }
    async function openRate(oid, { nudge = false } = {}) {
      const uid = rateUid(), ctx = rateCtxOf(oid); if (!uid || !ctx) return false;
      const gen = rateGen;
      const pk = cache.peek(ctx.rid);   // the store's menu names its dishes: the cached one, else its load
      const [e, ent] = await Promise.all([readRating(oid), Promise.resolve(pk && pk.body ? pk : cache.get(ctx.rid)).catch(() => null)]);
      if (dead || gen !== rateGen || rateUid() !== uid || !e) { if (!nudge && !dead) toast('No pudimos abrir tu calificación. Intentá de nuevo.'); return false; }
      if (nudge && (e.rating || !e.canRate)) return false;
      if (!e.rating && !e.canRate) return false;
      if (nudge && (S.store || S.layer || S.tab !== 'home' || S.neutral)) return false;   // never over a store / checkout or an open sheet
      let menu = null; try { menu = ent && ent.body ? CappMenu.adaptMenu(ent.body) : null; } catch (_) { menu = null; }
      const row = dir.view().rows.find((r) => r.rid === ctx.rid), storeName = row ? CappHome.storeOf(row).name : '';
      const dishes = CappRate.dishesOf(ctx.dishIds, (id) => { const d = menu && menu.dish(id); return d ? d.name : null; });
      S.rate = { ctx, storeName, dishes, initial: e.rating, value: CappRate.fromRating(e.rating), editable: e.canRate === true, sending: false, error: null };
      openLayer('rate'); if (nudge) layerOpener = null;   // a nudge has no opener: nothing to give focus back to
      const h = doc.getElementById('rate-h'); if (h) h.focus();
      return true;
    }
    const rateVm = () => ({ storeName: S.rate.storeName, num: S.rate.ctx.num, dishes: S.rate.dishes, delivery: S.rate.ctx.mode === 'delivery', driverName: S.rate.ctx.driver || null, value: S.rate.value, initial: S.rate.initial, editable: S.rate.editable, sending: S.rate.sending, error: S.rate.error, note: S.rate.note || null });
    // a tap re-renders the sheet and keeps focus on the same control (the comment keeps its caret)
    function rerenderRate() {
      const ae = doc.activeElement, ds = ae && ae.dataset ? { act: ae.dataset.act, id: ae.dataset.id, val: ae.dataset.val, field: ae.dataset.field } : null;
      const caret = ae && ae.id === 'rate-comment' ? [ae.selectionStart, ae.selectionEnd] : null;
      renderLayer();
      const L = $('layer'); if (!L || !ds) return;
      const sel = ds.field ? `[data-field="${ds.field}"]` : ds.act ? `[data-act="${ds.act}"]${ds.id ? `[data-id="${CSS_ESC(ds.id)}"]` : ''}${ds.val ? `[data-val="${ds.val}"]` : ''}` : null;
      const el = sel ? L.querySelector(sel) : null; if (el) { el.focus(); if (caret) try { el.setSelectionRange(caret[0], caret[1]); } catch (_) {} }
    }
    const CSS_ESC = (v) => String(v).replace(/["\\]/g, '\\$&');
    function syncRateSend() {
      const b = $('layer') && $('layer').querySelector('[data-act="rate-send"]'); if (!b || !S.rate) return;
      b.disabled = !(S.rate.editable && !S.rate.sending && Object.keys(CappRate.fieldsToSend(S.rate.initial, S.rate.value, S.rate.dishes.map((d) => d.id))).length);
    }
    function closeRate() { const oid = S.rate && S.rate.ctx.oid; S.rate = null; closeLayer(false); if (oid) markRateDone(oid); if ((S.tab === 'orders' || S.tab === 'order') && !S.store) renderNow(); restoreOpener(); }   // focus back AFTER the screen re-render
    const RATE_ERR = { window_closed: 'Ya no se puede calificar este pedido.', not_fulfilled: 'Todavía no podés calificar este pedido.' };   // OWNER-PENDING
    async function sendRate() {
      const R = S.rate, uid = rateUid(); if (!R || !uid || R.sending || !R.editable) return;
      const fields = CappRate.fieldsToSend(R.initial, R.value, R.dishes.map((d) => d.id)); if (!Object.keys(fields).length) return;
      R.sending = true; R.error = null; R.note = null; rerenderRate();
      const gen = rateGen;
      const tok = await ownedMemberToken(uid);
      const r = tok ? await suApi.rateOrder({ idToken: tok, orderId: R.ctx.oid, fields }) : { ok: false, reason: 'unauthenticated' };
      if (dead || gen !== rateGen || S.rate !== R) return;
      R.sending = false;
      if (!r.ok) { R.error = RATE_ERR[r.reason] || 'No pudimos enviar tu calificación. Intentá de nuevo.'; rerenderRate(); return; }   // OWNER-PENDING
      // Codex C-2 r1 #1: the SERVER's record is the truth — re-read it (a write may have dropped the dish votes: dishes:'unavailable')
      const prev = rateCache.get(R.ctx.oid); rateCache.delete(R.ctx.oid);
      const fresh = await readRating(R.ctx.oid);
      if (dead || gen !== rateGen || S.rate !== R) return;
      if (!fresh) {   // the re-read failed: the writer's own merge, WITHOUT any vote it said it did not keep
        const base = R.initial || { store: null, dishes: {}, delivery: null, comment: null };
        rateCache.set(R.ctx.oid, { phase: 'ready', who: uid, canRate: true, rating: { ...base, ...fields, dishes: r.dishesUnavailable ? base.dishes || {} : fields.dishes || base.dishes || {} }, editableUntil: prev && prev.phase === 'ready' ? prev.editableUntil : null });
      }
      if (r.dishesUnavailable && fields.dishes) {   // disclosed IN the sheet: the rest is saved, the dish votes are not (OWNER-PENDING)
        const e = rateCache.get(R.ctx.oid);
        R.initial = e && e.rating; R.value = CappRate.fromRating(R.initial); R.error = null; R.note = 'Guardamos tu calificación, pero no pudimos guardar tu opinión de los platos.';
        rerenderRate(); if ((S.tab === 'orders' || S.tab === 'order') && !S.store) renderNow(); return;
      }
      closeRate(); toast('Gracias por tu calificación');   // OWNER-PENDING
    }
    function rateAct(a, t) {
      if (a === 'rate-open') { if (t.dataset.oid) openRate(t.dataset.oid); return true; }
      if (!S.rate || S.layer !== 'rate') return false;
      const v = S.rate.value, n = Number(t.dataset.val);
      if (a === 'rate-star' && S.rate.editable && n >= 1 && n <= 5) { v.store = n; rerenderRate(); return true; }
      if (a === 'rate-dish' && S.rate.editable && (n === 1 || n === -1) && t.dataset.id) { const id = t.dataset.id; if (v.dishes[id] === n) delete v.dishes[id]; else v.dishes[id] = n; rerenderRate(); return true; }
      if (a === 'rate-del' && S.rate.editable && (n === 1 || n === -1)) { v.delivery = v.delivery === n ? null : n; rerenderRate(); return true; }
      if (a === 'rate-later') { closeRate(); return true; }
      if (a === 'rate-send') { sendRate(); return true; }
      return false;
    }
    // the nudge's record: the newest delivered order THIS device placed for a member (order id + what the sheet needs; no personal data)
    function rememberRateCandidate(od) {
      if (!storage || !od || !doneOf(od.status) || typeof od.owner !== 'string' || !od.owner.startsWith('u:') || !od.order_id || rateDone().includes(od.order_id)) return;
      try { storage.setItem(RATE_NUDGE_KEY, JSON.stringify({ v: 1, owner: od.owner, order_id: od.order_id, rid: od.rid, mode: od.mode, num: od.display_number || null,
        dish_ids: (od.lines || []).map((l) => l && l.dish_id).filter((x) => typeof x === 'string'), at: Number(nowMs()) })); } catch (_) {}
    }
    function rateCandidate() {
      let c = null; try { c = storage ? JSON.parse(storage.getItem(RATE_NUDGE_KEY) || 'null') : null; } catch (_) { c = null; }
      return c && c.v === 1 && typeof c.order_id === 'string' && typeof c.rid === 'string' && typeof c.owner === 'string' && Number.isFinite(c.at) ? c : null;
    }
    function rateDone() { let d = null; try { d = storage ? JSON.parse(storage.getItem(RATE_DONE_KEY) || '[]') : []; } catch (_) { d = []; } return Array.isArray(d) ? d.filter((x) => typeof x === 'string') : []; }
    function markRateDone(oid) {
      if (!storage) return;
      try { const d = rateDone().filter((x) => x !== oid); d.push(oid); storage.setItem(RATE_DONE_KEY, JSON.stringify(d.slice(-RATE_DONE_MAX)));
        const c = rateCandidate(); if (c && c.order_id === oid) storage.removeItem(RATE_NUDGE_KEY); } catch (_) {}
    }
    function askRateNudge() {
      if (rateNudgeTried) return;
      const uid = rateUid(); if (!uid) return;   // tried again once the member is admitted
      rateNudgeTried = true;
      const c = rateCandidate();
      if (!c || c.owner !== `u:${uid}` || rateDone().includes(c.order_id) || Number(nowMs()) - c.at > RATE_SEEN_MS) return;
      idle(async () => {
        if (dead || rateUid() !== uid) return;
        const e = await readRating(c.order_id);
        if (e && (e.rating || !e.canRate)) { markRateDone(c.order_id); return; }   // rated already / closed: never nudged again
        if (e) openRate(c.order_id, { nudge: true });
      });
    }
    function prefetchReceipts() {
      const rd = S.ordersRead, gen = ++prefetchGen, rg = receiptGen;
      if (!rd || rd.phase !== 'ready' || !S.member || !suApi || !fbAuth) return;
      const ids = rd.past.slice(0, PREFETCH_MAX).map((r) => r.order_id);
      idle(async () => {
        for (const id of ids) {
          if (dead || gen !== prefetchGen || rg !== receiptGen) return;
          await readReceipt(id);
        }
      });
    }
    function receiptVm(rc) {
      const d = rc.data, row = rc.row, tt = d ? d.totals : {}, c = (k) => (Number.isSafeInteger(tt[k]) ? tt[k] / 100 : null);
      const mode = (d ? d.order_type : row.order_type) === 'pickup' ? 'pickup' : 'delivery';
      const live = CappOrder.fromTracking({ status: d ? d.status : row.status }, mode);
      const e = (dir.view().rows.find((x) => x.rid === row.restaurant) || {}).entry || {};
      const a = d && d.address ? d.address : null;
      // V-3 (c): a guest snapshot already holds the APP's status words (the tracker's observed value) — never re-read as a server status
      return { mode, status: rc.guest ? rc.guest.last_status : live ? live.status : mode === 'delivery' ? 'delivered' : 'collected',   // v6: a past order with no status ⇒ its done state
        storeName: e.name || '', branch: e.branch || '', storeAddr: e.pickup_addr || '',
        display_number: row.display_number != null ? row.display_number : d && d.display_number != null ? d.display_number : null,   // the row's first: the head is drawn before the receipt lands
        lines: d && d.lines ? d.lines.map((l) => ({ n: l.qty, name: l.description, extras: '', total: l.line_cents / 100 })) : CappOrder.textLines(d ? d.items_text : row.items_text),
        fee: c('delivery_cents'), redeem: c('promo_discount_cents'), tip: c('tip_cents'), total: c('total_cents') != null ? c('total_cents') : row.total,
        // before the receipt lands the HEAD is the row's: a CANCELLED row carries its tender (3a tender_method, resolved only for cancelled
        // rows), so a cancelled cash order is right on first paint; unknown ⇒ null (the refund line stays — owner 12-14)
        pay: d ? d.tender.method : row.status === 'cancelled' ? row.tender_method || null : null, addr: a ? a.detected || a.area || '' : '', details: a && a.details ? a.details : '',
        placedText: placedTextOf(d && Number.isFinite(d.ts) ? d.ts : row.ts),   // Q3 (owner 11-27): a past receipt's order line ends with WHEN it was placed
        ...(rc.guest ? guestReceiptVm(rc.guest, mode) : {}) };
    }
    function placedTextOf(ms) { const p = hnParts(ms); return p ? `${dateOf(ms)}, ${fmtT(p.h, p.mi)}` : null; }
    // V-3 (c): the guest receipt's view — only what the phone knows; «Sin seguimiento» once the phone can no longer follow a non-final order
    function guestReceiptVm(g, mode) {
      const lp = hnParts(g.last_status_at), at = lp ? fmtT(lp.h, lp.mi) : null, fin = CappOrder.FINAL.has(g.last_status);
      const following = !!(S.order && S.order.order_id === g.order_id && activeOrder());
      return { itemsLine: g.items_line, doneAt: fin ? at : null,
        guest: { placedText: placedTextOf(g.placed_at), typeText: mode === 'pickup' ? 'Recoger en tienda' : 'A domicilio', expired: !fin && !following && !guestHeld(g.order_id), last: g.last_status, lastText: CappOrder.pastStatusText(g.last_status), lastAt: at } };
    }
    const receiptCtx = () => ({ entry: entryOf(), past: true, now: Number(nowMs()), dark: app.classList.contains('dark'), helpOk: !!supportWa() });
    function receiptScreenHtml(v) {
      const rc = S.receipt;
      return CappHome.shellWrap(v, CappOrder.orderHtml(receiptVm(rc), { ...receiptCtx(), hold: !rc.guest && !rc.data && !rc.failed }));
    }
    function receiptAct(a) {
      const rc = S.receipt; if (!rc) return;
      if (a === 'order-close') { nav.back(); return; }               // v6: the close ⇒ «Pedidos»
      if (a === 'order-again') { nav.tab({ name: 'home' }); return; }  // «Hacer otro pedido» ⇒ Inicio
      if (a === 'order-help') { const v = receiptVm(rc); openHelp({ num: v.display_number, storeName: v.storeName, windowText: null }); }   // C-5
      // 'order-receipt': a past order's summary stays open (v6)
    }
    // ── V-3 (b) (PLAN-capp-v6-gaps-r4; design (A), advisor 11-28; 3a fb308456f): a member's order placed on ANOTHER device — «Ver
    // seguimiento» on its server card does ONE fresh receipt read; the server adds track_token only for the caller's own LIVE order. A
    // token ⇒ S.xorder: a MEMORY-ONLY view (never saved, no pay-adjust, no offer, no share) streamed from order_tracking/{token} through
    // the same renderer; this phone's own S.order is never touched. No token (it went final meanwhile) ⇒ the receipt opens and the list
    // refreshes. An answer landing after an identity change / a leave is dropped (xGen + receiptGen + the uid)
    S.xorder = null; let xGen = 0, xStream = null;
    function xDrop() { xGen++; xPrivStop(); if (xStream) { try { xStream.close(); } catch (_) {} } xStream = null; S.xorder = null; }
    // Codex #557-4: the cross-device tracker's §P — HER token only (a member's view), through THE same identity test (xLive) after every
    // await and the shared lifecycle boundary; the PIN and the contact live on the memory-only view object (never saved, never in the
    // receipt cache), the contact bound to the tracker epoch it was served with. Asked at open (the PIN from order time), on entering
    // out / arriving, on an epoch change and on a foreground return; one in flight, a newer trigger served after it, retries 3 s / 9 s
    let xPrivT = null, xFlight = null;
    function xPrivStop() { if (xPrivT !== null) { T.clearTimeout(xPrivT); xPrivT = null; } xFlight = null; }
    async function xPrivRead(xo, i = 0) {
      const ep = privEp(), f = payFetchFn();
      if (!ep || !f || !lifeOk() || !xo || S.xorder !== xo || !xLive(xo.gen, xo.uid) || CappOrder.FINAL.has(xo.status)) return;
      if (xFlight && xFlight.xo === xo) { xFlight.again = true; return; }
      if (i === 0 && xPrivT !== null) { T.clearTimeout(xPrivT); xPrivT = null; }
      const me = xFlight = { xo, again: false }, here = () => xFlight === me && lifeOk() && S.xorder === xo && xLive(xo.gen, xo.uid);   // #558: the request identity
      let st = 0, j = null;
      const tok = await ownedMemberToken(xo.uid);
      if (tok && here()) { try { const r = await f(`${ep}?order_id=${encodeURIComponent(xo.oid)}`, { method: 'GET', headers: { 'x-firebase-id-token': tok } }); st = r.status; try { j = await r.json(); } catch (_) { j = null; } } catch (_) { st = 0; } }
      if (!here()) return;
      xFlight = null;
      if (st === 200 && j && j.ok === true && !CappOrder.FINAL.has(xo.status)) {
        if (typeof j.pin === 'string' && PIN_RE.test(j.pin)) xo.pin = j.pin;
        const d = j.driver; xo.contact = d && typeof d === 'object' && typeof d.phone === 'string' && E164_RE.test(d.phone) && Number.isFinite(d.epoch) ? { epoch: d.epoch, phone: d.phone } : null;   // replaced (#557-1)
        if (S.tab === 'xorder' && !S.store) renderNow();
      } else if (!me.again && tok && !(st >= 400 && st < 500) && i < PRIV_RETRY_MS.length) xPrivT = T.setTimeout(() => { xPrivT = null; xPrivRead(xo, i + 1); }, PRIV_RETRY_MS[i]);
      if (me.again && S.xorder === xo) xPrivRead(xo);
    }
    const xContact = (xo) => { const c = xo && xo.contact; return lifeOk() && c && c.epoch === xo.ep && privWanted(xo) && xLive(xo.gen, xo.uid) ? c : null; };
    // Codex #494 #1 / #495 #1 (P1): THE one test — the same request, the same admitted member AND the SDK's user NOW (fbAuth.current(),
    // never the shell's cached auth state: a switch whose callback is withheld still counts) is that member. Read after every await, at
    // every stream update and at the auth change
    function xLive(gen, uid) { if (dead || gen !== xGen || !S.member || S.member.uid !== uid) return false; const cur = fbAuth && typeof fbAuth.current === 'function' ? fbAuth.current() : null; return cur === uid; }
    async function openXorder(oid) {
      const rd = S.ordersRead && S.ordersRead.who === ownerNow() ? S.ordersRead : null, row = rd ? rd.active.find((r) => r.order_id === oid) : null;
      if (!row || !S.member || !suApi || !fbAuth) return;
      xDrop(); const gen = xGen, rg = receiptGen, uid = S.member.uid;
      const live = () => rg === receiptGen && xLive(gen, uid);
      const tok = await ownedMemberToken(uid); if (!live()) return;
      const r = tok ? await suApi.getReceipt({ idToken: tok, orderId: oid }) : { ok: false, reason: 'unauthenticated' };
      if (!live()) return;
      // MOCKUP-capp-payment-pending (owner 11-29, Q1 B): still confirming ⇒ the order screen's WAITING state from this one receipt read —
      // memory-only, no stream, no token; never a done receipt. The same identity test (xLive) guards it until it is left
      if (r.ok && r.receipt.status === 'pending_payment') { const { track_token: _t0, ...pd } = r.receipt; S.xorder = { ...receiptVm({ row, data: pd }), oid, rid: row.restaurant, token: null, gen, uid, payPending: true }; nav.go({ name: 'xorder' }); return; }
      const t = r.ok && typeof r.receipt.track_token === 'string' && CappOrder.TOKEN_RE.test(r.receipt.track_token) ? r.receipt.track_token : null;
      if (!t) {   // final in the meantime (or unreadable): the receipt — never a tracker without a live token
        if (r.ok) { const { track_token: _t, ...keep } = r.receipt; receiptCache.set(oid, keep); }
        loadOrders(); nav.go({ name: 'receipt', oid }); return;
      }
      const { track_token: _t2, ...data } = r.receipt;
      const xo = S.xorder = { ...receiptVm({ row, data }), oid, rid: row.restaurant, token: t, gen, uid };
      if (pwOn()) { const dr = dir.view().rows.find((x) => x.rid === row.restaurant); xo.tz = pwTz(dr && dr.entry); }   // Codex #865 P2-5: its served zone
      const lv = CappOrder.fromTracking({ status: data.status }, xo.mode); if (lv) Object.assign(xo, lv);
      nav.go({ name: 'xorder' });
      if (S.xorder === xo) { xStreamStart(xo); xPrivRead(xo); }   // the render gate may have dropped it during the navigation: never stream a dropped view; #557-4: §P from order time
    }
    function xStreamStart(xo) {
      const ES = o.EventSource || (win && win.EventSource), base = typeof runtime.rtdbBase === 'string' ? runtime.rtdbBase : null;
      if (typeof ES !== 'function' || !base || !CappOrder.TOKEN_RE.test(xo.token)) return;
      let es; try { es = new ES(`${base}/order_tracking/${encodeURIComponent(xo.token)}.json`); } catch (_) { return; }
      xStream = es; let rec = null;
      const apply = (ev) => {
        if (S.xorder !== xo) return;
        if (!xLive(xo.gen, xo.uid)) { xDrop(); if (S.tab === 'xorder' && !S.store) nav.tab({ name: 'orders' }); return; }   // Codex #495 #1: the SAME predicate, at every update
        let m = null; try { m = JSON.parse(ev.data); } catch (_) { return; }
        if (!m || typeof m !== 'object' || typeof m.path !== 'string') return;
        rec = applyRtdb(rec, ev.type, m.path, m.data);
        const v = CappOrder.fromTracking(rec, xo.mode); if (!v) return;
        const was = privWanted(xo), ep0 = xo.ep, ep = rec && rec.mx && Number.isFinite(rec.mx.epoch) ? rec.mx.epoch : null;
        Object.assign(xo, v); xo.ep = ep; pwTrack(xo, rec);   // Codex #865 P2-5: the same window + late line as the placing phone
        if (CappOrder.FINAL.has(v.status)) { try { es.close(); } catch (_) {} if (xStream === es) xStream = null; xPrivStop(); xo.pin = null; xo.contact = null; }   // its final state stays on screen (no PIN, no contact)
        else if (privWanted(xo) && (!was || ep !== ep0)) xPrivRead(xo);   // #557-4: entering out / arriving, or another assignment
        if (S.tab === 'xorder' && !S.store) renderNow();
      };
      es.addEventListener('put', apply); es.addEventListener('patch', apply);
      es.addEventListener('cancel', () => { try { es.close(); } catch (_) {} }); es.addEventListener('auth_revoked', () => { try { es.close(); } catch (_) {} });
    }
    function xorderScreenHtml(v) {
      const xo = S.xorder;
      return CappHome.shellWrap({ ...v, tab: 'orders' }, CappOrder.orderHtml(xo, { ...liveCtx(v), contact: !!xContact(xo), shareOk: false, receiptOpen: !!S.orderReceipt, ...pwView(xo) }));
    }
    function xorderAct(a) {
      const xo = S.xorder; if (!xo) return;
      if (a === 'order-close') { nav.tab({ name: 'orders' }); return; }
      if (a === 'order-again') { nav.tab({ name: 'home' }); return; }
      if (a === 'order-receipt') { S.orderReceipt = !S.orderReceipt; renderNow(); return; }
      if (a === 'order-call' || a === 'order-wa-driver') { const c = xContact(xo); if (c) openExternal(a === 'order-call' ? `tel:${c.phone}` : `https://wa.me/${c.phone.slice(1)}`); return; }   // #557-4
      if (a === 'order-help') openHelp({ num: xo.display_number, storeName: xo.storeName, windowText: null });
    }
    // ── «Volver a pedir» (v6 Pedidos; advisor 11-01: enabled BY DATA, never by brand). A past row is reorderable when its recipe lines
    // carry the store's canonical dish_id (getMyOrders' approved delta; null = not resolvable ⇒ disclosed, never guessed). The pill
    // replaces that store's cart with the order (v6 reorder: same dishes, same options; what no longer fits the live menu is dropped
    // and COUNTED — the cart's «N platos ya no están disponibles»), opens the store and its cart. The tab lists, per store, the past
    // dishes still on its live menu; «+» adds one to that store's cart. A store whose lines are all null has no pill and no section.
    // A cart mid-placement (a pending placement / payment record, a frozen or unreadable cart) is NEVER overwritten.
    const RECIPE_MAX = 100;
    // Codex VP r1 #3/#4: the options' meaning comes from the row's DATA — recipe_format absent = the legacy recipe (normalizeReorderItems):
    // { name, count } matched by the extra's NAME only, { id, qty } by its legacy ID only; any other format (e.g. the dormant canonical
    // one) is not rebuilt here ⇒ every line unavailable (disclosed). A present but malformed options container ⇒ that line unavailable
    function recipeOf(items, format) {
      const out = [];
      (Array.isArray(items) ? items.slice(0, RECIPE_MAX) : []).forEach((l, si) => {
        if (!l || typeof l !== 'object' || !Number.isInteger(l.qty) || l.qty < 1 || l.qty > 50) return;
        let ok = format === undefined || format === null;
        const dish = typeof l.dish_id === 'string' && l.dish_id ? l.dish_id : null;
        const options = [];
        if (l.options !== undefined && !Array.isArray(l.options)) ok = false;
        for (const op of Array.isArray(l.options) ? l.options : []) {
          if (op && typeof op.name === 'string' && Number.isInteger(op.count) && op.id === undefined) options.push({ by: 'name', v: op.name, n: op.count });
          else if (op && typeof op.id === 'string' && Number.isInteger(op.qty) && op.name === undefined) options.push({ by: 'id', v: op.id, n: op.qty });
          else ok = false;   // malformed ⇒ the line cannot be rebuilt faithfully
        }
        out.push({ dish_id: ok ? dish : null, qty: l.qty, options, si });   // si: the source line (S-D's snapshot is aligned to it)
      });
      return out;
    }
    const reorderable = (lines) => lines.some((l) => l.dish_id);
    const UNKNOWN = '\u0000';   // a key no menu serves: hydrate drops the line and COUNTS it (the one disclosure path)
    // C-3r G1 (advisor 11-13, option A; after Codex C-3r r1 P2): S-D's v1 snapshot proves a past price ONLY for an OPTION-LESS instance
    // (unit = unit_cents exactly). An instance WITH extras is seeded from the live menu (no note) — never a past dish price + a live
    // extra presented as «antes» (an invented configured price). C-3r v2 (3a's (4), §4.3): a v2 line carries each extra's committed
    // per-unit cents by the recipe option key (extras:[{ k, c }]) ⇒ an instance WITH extras is exact too, component-wise; an option with
    // no matching k ⇒ that instance is seeded live (never a partial past). No snapshot line ⇒ the live price
    function reorderSnap(menu, lines, prev, ps) {
      const out = lines.map((l, i) => {
        const ex = Array.from({ length: l.qty }, () => ({})), optOf = {};
        let key = l.dish_id || UNKNOWN;
        if (l.dish_id) {
          const offered = menu.extrasFor(l.dish_id);
          for (const op of l.options) {
            const e = offered.find((x) => (x.extra_key ? x.extra_key === op.v : (op.by === 'name' ? x.name === op.v : String(x.id) === op.v)));   // strictly by the recorded kind · S2b §5: by the KEY when the menu serves extra_keys (never rebound by name)
            if (!e || op.n < 1 || op.n > l.qty) { key = UNKNOWN; break; }   // an option the menu no longer offers / cannot carry ⇒ unavailable
            optOf[e.key] = op.v;   // the menu extra → its recipe option key (the v2 snapshot's k)
            for (let k = 0; k < op.n; k++) ex[k][e.key] = 1;
          }
        }
        // Codex VP r1 #6: the prices on show NOW are what the customer saw — so a later change is disclosed by the cart's priceChanges()
        const d = key !== UNKNOWN ? menu.dish(key) : null, c = (v) => Math.round(Number(v) * 100);
        const past = ps && ps.lines[l.si], pb = past && Number.isSafeInteger(past.unit_cents) ? past.unit_cents : null, live = d ? c(d.price) : 0;
        const pex = past && ps.v === 2 ? new Map((past.extras || []).map((e) => [e.k, e.c])) : null;   // v2: the committed extra cents by k
        const liveX = (x) => Object.fromEntries(Object.keys(x).map((k) => [k, c(menu.extra(k).price)]));
        const seenOf = (x) => {
          const ks = Object.keys(x);
          if (pb === null) return { b: live, x: liveX(x) };
          if (!ks.length) return { b: pb, x: {} };
          if (pex && ks.every((k) => pex.has(optOf[k]))) return { b: pb, x: Object.fromEntries(ks.map((k) => [k, pex.get(optOf[k])])) };   // v2: exact
          return { b: live, x: liveX(x) };   // v1 (or an unmatched option): the configuration is seeded live — no invented «antes»
        };
        const seen = d ? ex.map(seenOf) : undefined;
        return { key, qty: l.qty, ex, added: i + 1, ...(seen ? { seen } : {}) };
      });
      return { v: 2, lines: out, ...(prev && (prev.mode === 'pickup' || prev.mode === 'delivery') ? { mode: prev.mode } : {}) };
    }
    function pastRow(oid) { const rd = S.ordersRead && S.ordersRead.who === ownerNow() ? S.ordersRead : null; return rd ? rd.past.find((r) => r.order_id === oid) || null : null; }
    // C-3r v2 (PLAN-3a-capp-member-reads R3.2 / R4.3): the snapshot is RECEIPT-ONLY — read through readReceipt (cached, de-duplicated; a
    // prefetched receipt makes the tap request-free) under its own deadline; a failure or timeout ⇒ live prices WITHOUT a historical note
    // (never blocked). ONE check runs before applying EITHER outcome: the same tap generation, the same owner and member, the same auth
    // user, and the customer still where they tapped (no other tab, no store opened) — a late success and a late fallback both drop
    const RECEIPT_WAIT_MS = 1500;
    const withDeadline = (p, ms) => new Promise((res) => { const h = T.setTimeout(() => res(null), ms); Promise.resolve(p).then((v) => { T.clearTimeout(h); res(v); }, () => { T.clearTimeout(h); res(null); }); });
    async function reorder(oid) {
      const r = pastRow(oid); if (!r) return;
      const lines = recipeOf(r.items, r.recipe_format); if (!reorderable(lines)) return;
      const gen = ++reorderGen, who = ownerNow(), uid = S.member && S.member.uid, tab = S.tab;
      const rc = await withDeadline(readReceipt(oid), RECEIPT_WAIT_MS);
      const cur = sdkNow();   // Codex #519: the SDK's user NOW
      if (dead || gen !== reorderGen || ownerNow() !== who || !S.member || S.member.uid !== uid || !cur || cur.uid !== uid || S.tab !== tab || S.store) return;
      const ps = rc && suMod && typeof suMod.snapshotOf === 'function' ? suMod.snapshotOf(rc.price_snapshot, r.items) : null;
      S.reorder = { rid: r.restaurant, lines, ps };
      enter(r.restaurant, null);
    }
    // the tab: per store (the past rows' order), the distinct past dishes its LIVE menu still serves (a variant line ⇒ its launcher)
    function againGroups(rows, past) {
      const groups = [];
      for (const r of past) {
        const lines = recipeOf(r.items, r.recipe_format); if (!reorderable(lines)) continue;
        const row = rows.find((x) => x.rid === r.restaurant); if (!row) continue;
        const view = viewOf(row.rid, row.entry); if (!view) continue;
        let g = groups.find((x) => x.rid === row.rid);
        if (!g) groups.push(g = { rid: row.rid, store: CappHome.storeOf({ ...row, cfg: cfgOf(row.entry) || {}, view }), items: [] });
        for (const l of lines) {
          if (!l.dish_id) continue;
          let hit = null;
          for (const sec of view.sections) for (const it of sec.items) if (!hit && (it.id === l.dish_id || (it.group && it.group.choices.some((c) => c.id === l.dish_id)))) hit = it;
          if (hit && !g.items.some((x) => x.id === hit.id)) g.items.push(hit);
        }
      }
      return groups.filter((g) => g.items.length);
    }
    // «+» on a past dish (v6 add-past): one more of it in THAT store's cart; the customer stays on «Pedidos» («Agregado · {store}»).
    // Advisor ruling 2026-11-02: EXACTLY the store's own cart-write path (CappUI.createCartCore — the functions and guards a «+» inside
    // the store runs): the store's preconditions (a FRESH menu, the dish orderable and not sold out), its lock predicate, its restore
    // (reconcile first; a purchased cart cleared), its mutation (frozen ⇒ refused; the order-text cap) and its persistence (never while
    // frozen), in its order. Anything the store would refuse or disclose ⇒ the store itself opens and decides. Nothing beyond a tap in the store
    function addPast(rid, key) {
      reorderGen++;   // a newer cart action voids a pending reorder: its late cart replacement never discards this dish (Codex backfill P2)
      const row = dir.view().rows.find((x) => x.rid === rid), cfg = row && cfgOf(row.entry), view = row && viewOf(rid, row.entry), e = cache.peek(rid);
      const A = apiMod();
      if (!cfg || !view || !A || !(e && e.state === 'fresh') || availOf(rid).has(key)) return enter(rid, key);   // the store's own «+» preconditions (a sold-out dish ⇒ its store)
      let api = null;
      try { api = A.createApi({ config: CappUI.apiConfigOf(cfg), CappCheckout, storage, ...((o.uiOpts && o.uiOpts.apiOpts) || {}), now: () => Number(nowMs()) }); } catch (_) { return enter(rid, key); }
      const core = CappUI.createCartCore({ menu: view.menu, cfg, api: () => api, mods: () => true, CappCart: pick(o, 'CappCart', './capp-cart.js'), CappSerialize: pick(o, 'CappSerialize', './capp-serialize.js') });
      // the store's own ORDER: its mount restores first (reconcile — a purchased cart cleared), then a tap mutates (frozen ⇒ refused)
      const rr = core.restore(readJ(cfg.cartKey));
      if (rr.blocked || (rr.hydrated && (rr.hydrated.dropped || rr.hydrated.trimmed))) return enter(rid, key);   // the store draws its own disclosure — never a silently shortened (or trimmed, G2) cart
      if (!core.mutate((c) => c.inc(key), true).ok) return enter(rid, key);   // frozen / not addable (a launcher) / the text cap: the store
      const snap = core.snapshotFor(rr.mode || 'delivery');
      // the store's notifyCart → the shell's onCartChange. A FAILED persist: the store's own «+» keeps the edit in its live cart —
      // so does this one: the in-memory cart goes to the store as its mount's carried cart (the adoption path), no «Agregado»
      if (!core.frozenNow() && !writeJ(cfg.cartKey, snap)) { S.carry = { rid, snap }; return enter(rid, null); }
      toast(`Agregado · ${row.entry.name || ''}`); renderNow();
    }
    function openExternal(url) { try { if (win && typeof win.open === 'function') win.open(url, '_blank', 'noopener'); } catch (_) {} }
    // the shell's ONE document opener (BUILD-ORDER C-1 / C-2): a platform legal URL, https only (never a dead or unsafe link). Web: a new
    // tab. The native app (C-4): the in-app browser sheet (@capacitor/browser); the plugin absent or refusing ⇒ the system opener
    function openDocument(url) {
      if (!CappHome.legalUrl(url)) return;
      let B = null; try { B = runtime.native === true && win && win.Capacitor && win.Capacitor.Plugins ? win.Capacitor.Plugins.Browser || null : null; } catch (_) { B = null; }
      if (!B || typeof B.open !== 'function') return void openExternal(url);
      try { Promise.resolve(B.open({ url })).catch(() => openExternal(url)); } catch (_) { openExternal(url); }
    }
    // ── the location layers ──
    let pinGen = 0, pinMap = null, pinDraft = null;
    pinMapRef = () => pinMap;
    function renderLayer() {
      const L = $('layer'); if (!L) return;
      pinGen++; pinMap = null;   // any open pin map is obsolete
      L.innerHTML = S.layer === 'payadj' ? paySheetHtml() : S.layer === 'help' && S.help ? CappOrder.helpSheetHtml(S.help) : S.layer === 'rate' && S.rate ? CappRate.sheetHtml(rateVm()) : S.layer === 'forget' ? CappHome.forgetSheetHtml() : S.layer === 'cardrm' && S.cardRm && S.cards ? cardMod('CappPayCheckout', './capp-pay-checkout.js').cardRemoveSheetHtml({ last4: S.cards.tails[S.cardRm.id], busy: S.cardRm.busy, err: S.cardRm.err }) : S.layer === 'adel' && S.adel && S.aedit ? CappHome.addrDelSheetHtml(adelVm()) : S.layer === 'menuerr' ? menuErrHtml() : S.layer === 'addr' ? CappHome.addrSheetHtml(addrSheetVm()) : S.layer === 'softask' ? CappHome.softaskHtml() : S.layer === 'pin' ? CappHome.pinEditorHtml(CappUI.MAP_SVG, !!runtime.mapsKey) : '';
      if (S.layer !== 'pin') return;
      const firstHub = dir.view().rows.map((r) => r.entry).find((e) => Number.isFinite(e.hub_lat) && Number.isFinite(e.hub_lng));
      pinDraft = S.pinFor === 'aedit' && S.aedit ? { lat: S.aedit.lat, lng: S.aedit.lng } : locNow() ? { lat: locNow().lat, lng: locNow().lng } : null;   // the editor's VIEW starts on the city when there is no location — never a pin; V-10: on the edited address's pin
      const center = pinDraft || (firstHub ? { lat: firstHub.hub_lat, lng: firstHub.hub_lng } : null);
      const el = L.querySelector('[data-gmap="pin"]'), p = el && center ? CappUI.loadMapsFor(doc, runtime.mapsKey) : null;
      if (!p) return;
      const gen = pinGen;
      p.then((gm) => {
        if (dead || gen !== pinGen || !el.isConnected) return;
        const m = new gm.Map(el, { center, zoom: 17, disableDefaultUI: true, clickableIcons: false, gestureHandling: 'greedy', keyboardShortcuts: true, styles: themeStyles() });   // capp-dark §3
        pinMap = { gen, m };
        m.addListener('idle', () => { if (gen !== pinGen || dead) return; const c = m.getCenter(); if (c) pinDraft = { lat: c.lat(), lng: c.lng() }; });
      }).catch(() => {});
    }
    function menuErrHtml() {
      const h = S.held, row = h ? dir.view().rows.find((r) => r.rid === h.rid) : null;   // the name is data (the directory's, as on the row)
      return CappUI.errSheetHtml({ title: `No pudimos abrir ${row ? CappHome.storeOf(row).name : ''}`, body: 'Su menú no cargó. Revisá tu conexión e intentá de nuevo.', icon: 'warn',
        acts: [{ act: 'menu-retry', label: 'Reintentar', primary: true }, { act: 'menu-close', label: 'Cerrar' }] });
    }
    // C-5 r2 (Codex C-5 r1): the help and rating sheets are CONTAINED modals — the screen behind is inert while one is open, Tab stays
    // inside (onKey), and every close path gives focus back to the control that opened it (the opener, refound in the current DOM)
    const MODAL = new Set(['help', 'rate', 'payadj', 'cardrm', 'adel']);
    let layerOpener = null, lastTap = null;   // lastTap: the control a click came from (a click does not always focus it — Safari)
    function containLayer() {
      const scr = app.querySelector(':scope > .screen'); if (!scr) return;
      if (MODAL.has(S.layer)) { scr.setAttribute('inert', ''); scr.setAttribute('aria-hidden', 'true'); } else { scr.removeAttribute('inert'); scr.removeAttribute('aria-hidden'); }
    }
    function restoreOpener() {
      const op = layerOpener; layerOpener = null; if (!op || dead) return;
      const el = (op.act ? app.querySelector(`[data-act="${op.act}"]${op.oid ? `[data-oid="${CSS_ESC(op.oid)}"]` : ''}${op.card ? `[data-card="${CSS_ESC(op.card)}"]` : ''}`) : null) || (op.fb ? app.querySelector(op.fb) : null);   // C-3: the card's own control, else its fallback
      if (el && typeof el.focus === 'function') el.focus();
    }
    function openLayer(k) {
      if (mixOut()) return;   // Codex #523: a late completion (a rating menu, a push answer) opens no sheet of hers
      if (k === 'addr') dirShown = S.member && S.book ? CappHome.bookOrder(S.book.addresses, S.book.sel) : null;   // C-DIR-1: the sheet's rows are frozen per open (rule 7), in use first
      if (MODAL.has(k) && !MODAL.has(S.layer)) { const ae = doc.activeElement; layerOpener = (ae && ae.dataset && ae.dataset.act ? { act: ae.dataset.act, oid: ae.dataset.oid || null, card: ae.dataset.card || null } : null) || lastTap; }
      S.layer = k; renderLayer(); containLayer();
    }
    function closeLayer(restore = true) { const was = S.layer; S.layer = null; if (was === 'addr' && S.addrErr === 'inicio') S.addrErr = null; renderLayer(); containLayer(); if (restore && MODAL.has(was)) restoreOpener(); if (was !== 'payadj') reconcilePay(); }
    let pending = null;
    const raf = win && typeof win.requestAnimationFrame === 'function' ? (f) => win.requestAnimationFrame(f) : (f) => T.setTimeout(f, 16);
    function schedule() { if (pending || dead) return; pending = true; raf(() => { pending = null; renderNow(); }); }

    // ── controls ──
    function onClick(ev) {
      if (dead || mixOut()) return;
      const t = ev.target && ev.target.closest ? ev.target.closest('[data-act]') : null;
      if (!t || !app.contains(t) || t.disabled) return;
      if (S.store && !t.closest('.desknav')) return;   // a mounted store owns its page — except the shell's own top bar (C-6c)
      const a = t.dataset.act;
      if (!t.closest('#layer')) lastTap = { act: a, oid: t.dataset.oid || null, card: t.dataset.card || null };   // C-5 r2: where a sheet's focus returns
      if (a && a.startsWith('rate-') && rateAct(a, t)) return;   // C-2: the rating sheet and the Pedidos rows' entries
      if ((S.addrPick || gate === 'held') && ADDR_ACTS.has(a)) return;   // r3: ONE pick in flight — every address control waits for the server's answer
      if (a === 'addr' && S.store) { nav.tab({ name: 'home' }); if (!S.store && S.tab === 'home') openLayer('addr'); return; }   // the address is the shell's: Inicio, with its sheet up
      // the Cuenta tab: with the guest rules ON (runtime.guestCardOnly), a guest's (and an unresolved) is frame 5b; a member's is a
      // later slice. Flag absent ⇒ exactly the S7a-2 behaviour: a host event (Codex guest r1 #3)
      if (a === 'tab' && ((S.del && S.del.busy) || aeditBusy())) return;   // C-1 4a: every exit is inert while the deletion is in flight — V-10 4a too (Codex #481 #2)
      if (a === 'tab') { const id = t.dataset.tab; if (id === 'account' && !SU && (runtime.guestCardOnly !== true || authNow() === 'member')) { emit('tab', { tab: id }); return; }   // G7: under runtime.signup the Cuenta is the shell's
        if (id === 'home' || id === 'search' || id === 'account' || id === 'orders') { if (S.tab === id && nav.depth() === 1) return; nav.tab({ name: id }); } else emit('tab', { tab: id }); return; }
      if (S.tab === 'receipt' && a.startsWith('order-')) return void receiptAct(a);
      if (S.tab === 'xorder' && a.startsWith('order-')) return void xorderAct(a);   // V-3 (b)
      if (a.startsWith('order-') && orderAct(a)) return;
      if (a.startsWith('adj-') && payAct(a)) return;   // S2
      if (a === 'orders-retry') { loadOrders(); return renderNow(); }   // V-3 (frames 1b / 1c): the history read again (the loading line meanwhile)
      if (a === 'otab') { S.ordersTab = t.dataset.val === 'again' ? 'again' : 'past'; return renderNow(); }   // v6 Pedidos tabs
      if (a === 'reorder') return reorder(t.dataset.oid);
      if (a === 'add-past') return addPast(t.dataset.rid, t.dataset.id);
      if (a === 'go-receipt') { if (t.dataset.oid) nav.go({ name: 'receipt', oid: t.dataset.oid }); return; }   // v6: a past row opens its receipt
      if (a === 'go-order') { const od = activeOrder(); if (od && t.dataset.oid === od.order_id) nav.go({ name: 'order' }); else if (t.dataset.oid) openXorder(t.dataset.oid); return; }   // the device's active order ⇒ its live screen; V-3 (b) another device's ⇒ the cross-device view
      if (a === 'orders-help') {   // C-5: the active card's order — this device's, else the server's row
        const od = S.order && S.order.order_id === t.dataset.oid ? S.order : null, rd = S.ordersRead, row = !od && rd && rd.active ? rd.active.find((r) => r.order_id === t.dataset.oid) : null;
        const st = row ? (dir.view().rows.find((x) => x.rid === row.restaurant) || null) : null;
        openHelp({ num: od ? od.display_number : row ? row.display_number : null, storeName: od ? od.storeName : st ? CappHome.storeOf(st).name : '', windowText: od && !CappOrder.FINAL.has(od.status) ? od.windowText : null }); return; }
      if (a === 'help-wa') { const u = helpWaUrl(S.help && S.help.num); S.help = null; closeLayer(); if (u) openExternal(u); return; }
      if (a === 'help-close') { S.help = null; closeLayer(); return; }
      if ((a === 'app-update' || a === 'app-update-row') && updateOn()) {
        if (a === 'app-update') { try { const d = dayOf(Number(nowMs())); if (d && storage) storage.setItem(UPD_KEY, d); } catch (_) {} }
        openExternal(runtime.store.url); renderNow(); return;
      }
      if (a === 'offer-create') { offerCreate(); return; }
      if (a === 'offer-skip') { if (S.order) { S.order.offerDone = true; renderNow(); } return; }
      if (a === 'signin') { openSignin({ ctx: t.dataset.ctx || 'account' }); return; }
      if (a === 'help') { emit('help', {}); return; }
      if (a === 'site-help') { const n = supportWa(); if (n) openExternal(`https://wa.me/${n}`); return; }   // C-6a: the footer's Ayuda — the platform's support chat (Codex C-6a r1 #1)
      if (a === 'sub-notifs' || a === 'notifs-back' || a.startsWith('push-')) return void pushAct(a, t);
      if (a === 'promos') { if (t.getAttribute('aria-disabled') !== 'true') togglePromos(); return; }   // G7 frame 1 / 1b
      if (a === 'signout') return void signOutNow();
      if (a === 'forget') return openLayer('forget');   // G7 frame 2
      if (a === 'forget-confirm') { closeLayer(); return void signOutNow({ forget: true }); }
      if (a === 'fav-card') { const rid = t.dataset.rid; setFav(rid, !isFav(rid)); return; }   // C-1b: the «Para vos» card's heart, in place
      if (a === 'open-store') return enter(t.dataset.rid, null);
      if (a === 'open-dish') return enter(t.dataset.rid, t.dataset.id);
      if (a === 'cuisine') { S.cuisine = t.dataset.val || ''; S.featPage = 0; return renderNow(); }
      if (a === 'filter') { const k = t.dataset.val; if (S.filters.has(k)) S.filters.delete(k); else S.filters.add(k); S.featPage = 0; return renderNow(); }
      if (a === 'clearfilters') { S.cuisine = ''; S.filters.clear(); S.featPage = 0; return renderNow(); }
      // C-6b: the desktop Inicio rows — «Destacados» paged by 4, «Ver todo» → «Todos los restaurantes», ‹ on the dish rows
      if (a === 'feat-prev' || a === 'feat-next') { S.featPage = Math.max(0, (S.featPage || 0) + (a === 'feat-next' ? 1 : -1)); return renderNow(); }
      if (a === 'pv-prev' || a === 'pv-next') { S.pvPage = Math.max(0, (S.pvPage || 0) + (a === 'pv-next' ? 1 : -1)); return renderNow(); }   // C1b-P3 (the home clamps)
      if (a === 'seeall') { const el = app.querySelector('section[aria-label="Todos los restaurantes"]'); if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start', behavior: 'smooth' }); return; }
      if (a === 'rowprev') { const row = t.closest('.hsec') && t.closest('.hsec').querySelector('.hrow'); if (row && row.scrollBy) row.scrollBy({ left: -Math.round(row.clientWidth * 0.8), behavior: 'smooth' }); return; }
      if (a === 'rownext') { const row = t.closest('.hsec') && t.closest('.hsec').querySelector('.hrow'); if (row && row.scrollBy) row.scrollBy({ left: Math.round(row.clientWidth * 0.8), behavior: 'smooth' }); return; }
      if (a === 'menu-retry') { closeLayer(); if (S.held) cache.get(S.held.rid); return; }   // frame 15: the row stays held until the menu answers
      if (a === 'menu-close') { S.held = null; S.reorder = null; S.carry = null; cancelRoute(); closeLayer(); return renderNow(); }
      if (a === 'menus-retry') { loadMenus(); return renderNow(); }   // frame 16
      if (a === 'dir-retry') { S.heldErr = false; dir.revalidate(); return renderNow(); }
      if (a === 'recent') { S.q = t.dataset.q; return renderNow(); }
      if (a === 'clearq') { S.q = ''; renderNow(); const i = $('gq'); if (i) i.focus(); return; }
      if (a === 'neutral-home') { S.neutral = null; return renderNow(); }
      if (a === 'addr') return openLayer('addr');
      if (a === 'lclose') { S.pinFor = null; return closeLayer(); }   // «Cancelar» on the pin editor: the guest location is unchanged
      if (a === 'addr-new') { if (bookLoad()) return; return openLayer('pin'); }   // book-state Q2: no add while the book is not known (a duplicate)
      if (a === 'book-retry') return void bookRetry();
      if (a === 'addresses') return void nav.go({ name: 'addresses' });   // C-DIR-1: the member's «Direcciones» (v6 :2170)
      if (a === 'addresses-back') return void nav.back();
      if (a === 'cards') return void nav.go({ name: 'cards' });   // C-3: «Tarjetas guardadas»
      if (a === 'order-nav') { const od = S.order, u = od ? CappOrder.navUrl(t.dataset.to, od.hubLat, od.hubLng) : null; return void openDocument(u); }   // V-9: «Maps» / «Waze»
      if (a === 'legal') return void nav.go({ name: 'legal' });   // C-2 «Privacidad y términos»
      if (a === 'legal-back') return void nav.back();
      if (a === 'legal-doc') { const l = legalVm(); return void openDocument(l && (t.dataset.doc === 'terms' ? l.terms : l.privacy)); }   // an inert row has no https URL: openDocument refuses (one guard)
      if (a === 'legal-retry') return void legalRetry();
      if (a === 'del-acct') { if (delOn()) nav.go({ name: 'delacct' }); return; }   // C-1: opens only once the member is applied (no tap before)
      if (a === 'del-back' || a === 'del-cancel') { if (!(S.del && S.del.busy)) nav.back(); return; }
      if (a === 'del-privacy') return void openDocument(S.del && S.del.privacy);
      if (a === 'del-confirm') return void delConfirm();
      if (a === 'cards-back') return void nav.back();
      if (a === 'cards-retry') { cardsLoad(false); return void cardsPaint(); }
      if (a === 'addr-edit') return void aeditOpen(t.dataset.id);   // V-10 frame 1: the live pencil
      if (a === 'aedit-back') { if (S.aedit && S.aedit.busy) return; return void nav.back(); }   // 4a: inert while saving
      if (a === 'aedit-save') return void aeditSave();
      if (a === 'aedit-del') { if (S.aedit && !S.aedit.busy) adelOpen(); return; }
      if (a === 'aedit-pin') { if (S.aedit && !S.aedit.busy) { S.pinFor = 'aedit'; openLayer('pin'); } return; }   // frame 3: the existing pin editor
      if (a === 'adel-confirm') return void adelConfirm();
      if (a === 'adel-cancel') return void adelClose();   // «Cancelar», the scrim, the grab — ignored while busy
      if (a === 'card-rm') return void cardRmOpen(t.dataset.card);
      if (a === 'card-rm-confirm') return void cardRmConfirm();
      if (a === 'card-rm-cancel') return void cardRmClose();   // «Cancelar», the scrim, the grab — ignored while busy
      if (a === 'addr-use') return void selectAddr(t.dataset.id, S.layer === 'addr' ? 'inicio' : 'dir');   // v6 :2264 — r3: confirm-first
      if (a === 'loc-use') { if (!readJ('capp:loc_asked')) return openLayer('softask'); closeLayer(); return geolocate('Usando tu ubicación actual'); }
      if (a === 'loc-allow') { writeJ('capp:loc_asked', true); closeLayer(); return geolocate('Ubicación activada'); }
      if (a === 'loc-deny') { writeJ('capp:loc_asked', true); S.locDenied = true; closeLayer(); return renderNow(); }
      if (a === 'loc-on') return geolocate('Ubicación activada');
      if (a === 'pin-done') {
        const live = pinMap && pinMap.gen === pinGen ? pinMap.m.getCenter() : null;
        const d = live ? { lat: live.lat(), lng: live.lng() } : pinDraft;
        const own = S.pinFor; S.pinFor = null;
        closeLayer();
        if (own === 'aedit') { if (S.aedit && d && Number.isFinite(d.lat) && Number.isFinite(d.lng)) { S.aedit.lat = d.lat; S.aedit.lng = d.lng; } return renderNow(); }   // V-10 frame 3: back to the step, «Guardar» live
        if (d && Number.isFinite(d.lat) && Number.isFinite(d.lng)) { setLoc(d.lat, d.lng, 'pin'); toast('Pin confirmado'); }
        return renderNow();
      }
      emit(a, {});
    }
    function aeditRefMark(el) {   // B3 in place (the caret stays): the field's .bad and its ONE error line, from the shared markup
      const f = el.closest('.fld'), bad = aeditRefBad(S.aedit); if (!f) return;
      f.classList.toggle('bad', bad); const er = f.querySelector('.err');
      if (bad && !er) f.insertAdjacentHTML('beforeend', CappHome.addrRefErrHtml()); else if (!bad && er) er.remove();
    }
    function onInput(ev) {
      if (dead || mixOut() || S.store) return;
      const el = ev.target; if (!el || !el.dataset) return;
      if (el.dataset.field === 'rate-comment' && S.rate) { S.rate.value.comment = el.value; syncRateSend(); return; }   // C-2: typed in place
      if ((el.dataset.field === 'aedit-label' || el.dataset.field === 'aedit-ref') && S.aedit && !S.aedit.busy) {   // V-10: typed in place
        if (el.dataset.field === 'aedit-label') S.aedit.label = el.value; else { S.aedit.details = el.value; aeditRefMark(el); }
        const b = app.querySelector('[data-act="aedit-save"]'); if (b) b.disabled = !aeditDirty(S.aedit);
        return;
      }
      if (el.dataset.field !== 'q') return;
      S.q = el.value; renderNow();
    }
    function onVisible() { if (doc.visibilityState === 'hidden') clockOff(); if (doc.visibilityState === 'visible') { clockOn(); clockTick(); clockRead(); repay(S.order); const od = activeOrder(); if (od && privWanted(od)) privRead(od); if (S.tab === 'xorder' && S.xorder) xPrivRead(S.xorder); } if (doc.visibilityState === 'visible' && !S.store) { dir.revalidate(); loadMenus(); } }   // S2 §1.4: re-anchor
    doc.addEventListener('click', onClick);
    doc.addEventListener('input', onInput);
    // C-2 / C-5: Escape dismisses the rating sheet («Ahora no») and the help sheet
    const onKey = (ev) => {
      if (dead || mixOut() || !MODAL.has(S.layer)) return;
      if (ev.key === 'Escape') { if (S.layer === 'cardrm') return void cardRmClose(); if (S.layer === 'payadj') { if (S.order && S.order.payAdj && S.order.payAdj.help) payAct('adj-ok'); return; } if (S.layer === 'rate' && S.rate) closeRate(); else { S.help = null; closeLayer(); } return; }
      if (ev.key !== 'Tab') return;   // C-5 r2: Tab cycles INSIDE the open sheet
      const L = $('layer'), f = L ? [...L.querySelectorAll('button:not([disabled]),textarea:not([disabled]),input:not([disabled]),a[href]')] : [];
      if (!f.length) { const h = L && L.querySelector('[tabindex="-1"]'); if (h) { ev.preventDefault(); h.focus(); } return; }   // C-3 4a: nothing enabled ⇒ the heading holds focus
      const first = f[0], last = f[f.length - 1], ae = doc.activeElement, atStart = ae === first || (ae && (ae.id === 'help-h' || ae.id === 'rate-h' || ae.id === 'cardrm-h'));
      if (!L.contains(ae)) { ev.preventDefault(); first.focus(); }
      else if (ev.shiftKey && atStart) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && ae === last) { ev.preventDefault(); first.focus(); }
    };
    doc.addEventListener('keydown', onKey);
    doc.addEventListener('visibilitychange', onVisible);
    // Codex #178 #1: another tab moved the device's stamp (it left, or another identity was admitted there) ⇒ this tab restarts at once
    // (a storage event never fires for this tab's own writes)
    const onStorage = (e) => { if (dead || leaving || !e || (e.key !== OWNER_KEY && e.key !== null)) return; if (rawGet(OWNER_KEY) !== myStamp) staleLeave(); };
    if (win && typeof win.addEventListener === 'function') win.addEventListener('storage', onStorage);
    const dirTimer = T.setInterval(() => { if (!S.store && doc.visibilityState !== 'hidden') dir.revalidate(); }, DIR_EVERY_MS);
    // C-8 Part A: the VISIBLE minute — running only while the page is visible (cleared on hidden, started once on a visible resume;
    // Codex #801 P3: never a timer that wakes only to return early)
    let clockTimer = null;
    function clockOn() { if (srv && !dead && clockTimer === null) clockTimer = T.setInterval(clockTick, 60000); }
    function clockOff() { if (clockTimer !== null) { T.clearInterval(clockTimer); clockTimer = null; } }
    if (doc.visibilityState !== 'hidden') clockOn();
    const unAuth = auth && typeof auth.onChange === 'function' ? auth.onChange(() => { storeAuth(); schedule(); }) : null;

    // ── boot: paint from storage (presentation) at once; then every read ──
    dir.boot();
    if (srv) raf(() => clockRead());   // C-8 Part A: the clock read waits for the first paint (rule 7), and only without a valid offset
    for (const r of dir.view().rows) cache.seed(r.rid, readJ(MENU_KEY(r.rid)));
    // ── a hosted-checkout return (S7a-1 r2 §1.5 / r3 §2): its owner from EXACT local records only. One owner ⇒ that store is entered
    //    with the return (held until it is enterable); none / several on a fresh return ⇒ the neutral surface (frame 11); a stored
    //    handoff with no owner never re-shows it on later boots (it is kept, untouched, for its authoritative outcome) ──
    function bootReturnNow() {
      const search = o.search !== undefined ? String(o.search || '') : (win && win.location ? win.location.search : '');
      // candidates: the stored directory, the menu LRU, and every store that holds a placement / pay record on this device (a cold
      // boot has no directory yet); ownership itself is decided by resolveOwner on the EXACT records
      const held = []; try { for (let i = 0; storage && i < storage.length; i++) { const m = /^capp:([^:]+):(pending_pay|pending_place)$/.exec(storage.key(i) || ''); if (m) held.push(m[1]); } } catch (_) {}
      const rids = [...new Set([...dir.view().rows.map((r) => r.rid), ...(readJ(LRU_KEY) || []), ...held])];
      let br = null; try { br = CappShell.bootReturn({ search, storage, rids, now: nowMs }); } catch (_) { br = null; }
      bootMode = br ? br.mode : 'error';   // D-4a §3 (Codex code r1 P2): hydration is gated on THIS, never on UI flags
      if (br && br.strip && win && win.history && win.location) { try { win.history.replaceState(win.history.state, '', win.location.pathname + win.location.hash); } catch (_) {} }
      if (br && br.handoff && br.owner) {
        const h = br.handoff, q = new URLSearchParams({ pay: h.pay }); if (h.order) q.set('order', h.order); if (h.t) q.set('t', h.t);
        S.ret = { rid: br.owner, search: '?' + q.toString(), handoff: h };
      } else if (br && br.handoff && (br.mode === 'persisted' || br.mode === 'memory')) S.neutral = { order: br.handoff.order };
    }
    if (gate === 'open') bootReturnNow();   // r3: a GATED boot shows nothing of a return until its identity settles (bootIdentity)
    app.classList.add('app');
    if (view) app.classList.toggle('desk', view.desk());   // D-2: BEFORE the first paint (no pop-in)
    const unView = view ? view.subscribe((d) => {
      if (dead) return;
      app.classList.toggle('desk', d);
      const h = $('su-host'); if (h) h.classList.toggle('desk', d);
      if (S.store && S.store.ui && typeof S.store.ui.setView === 'function') S.store.ui.setView(d);   // the store's view-conditional DOM
      else renderNow();   // Codex C-6b r1 #1: the shell's desk-only DOM (H1 row, grids, footer) follows the crossing — state + scroll kept
    }) : null;
    renderNow();
    dir.revalidate();
    loadMenus();
    // Codex code r2 (inverted, one check): a pending cold link is retried ONLY while the user has done NOTHING since hydration began
    // — ANY gesture (a tap, a key, typing; in the store or the shell: its search, a category, a sheet, an in-app back, a blocked
    // exit) cancels it through the same cancelRoute / navGen, BEFORE any retry can fire. The router itself dispatches no events.
    // r3: on a GATED boot the hydration waits for the identity — a gesture made while it waits voids the cold link the same way
    const USER_INTENT = ['pointerdown', 'click', 'keydown', 'input'];
    let gestured = false;
    const onUserIntent = () => { if (dead) return; if (gate === 'held') gestured = true; if (pendingRoute || awaitOrderRoute) cancelRoute(); };
    // the boot's member-scoped steps: at once on an open boot; on a GATED one, once its identity settles on the stamp's owner (settleOwner)
    function bootSteps() {
      if (S.ret) enter(S.ret.rid, null);
      // D-4a §3: a payment return OWNS the boot (S.ret / S.neutral) — hydration runs only when the boot found NO return
      booted = true;
      restoreActive();   // the device's active order, before the boot's route decision (a reload of /r/{rid}/pago lands on it)
      if (routing && !gestured && (bootMode === 'none' || bootMode === 'invalid')) hydrate(); else reflect();
      // back from the store on a NEW build (state 4): the store left for, its cart open — never on a payment return (that owns the boot)
      if (!S.ret && !S.neutral) { const rid = pendingHandoff(); if (rid) { appUpdated = true; S.reopenCart = rid; enter(rid); } }   // ANY return (persisted / memory / resumed, owned or not) owns the boot
    }
    if (gate === 'open') bootSteps(); else setTitle();
    bootDone = true;
    // a device Back leaves the sentinel: the nav (its listener runs first) re-pushes it — inheriting the PREVIOUS entry's URL — and
    // a blocked back renders nothing; this listener re-reflects the screen actually shown (pathname only)
    const onPopReflect = () => { if (dead) return; cancelRoute(); reflect(); };   // a device Back is a user navigation (Codex code r1 P1): it cancels a held cold link too
    if (routing && typeof win.addEventListener === 'function') win.addEventListener('popstate', onPopReflect);
    if (routing && (gate === 'held' || pendingRoute || awaitOrderRoute) && typeof doc.addEventListener === 'function') for (const ev of USER_INTENT) doc.addEventListener(ev, onUserIntent, true);
    if (SU) raf(() => startAuth());   // G6: the Auth SDK after the first paint (never awaited by it)
    { let left = null; try { left = win.sessionStorage.getItem(LEFT_KEY); if (left !== null) win.sessionStorage.removeItem(LEFT_KEY); } catch (_) { left = null; }   // C-1 4c: once
      if (left === 'deleted' || left === 'requested') raf(() => toast(left === 'deleted' ? 'Tu cuenta fue eliminada.' : 'Estamos eliminando tu cuenta.')); }

    return {
      nav, dir, cache, eligibility: elig, state: S, render: renderNow, store: () => S.store,
      // §4c for the sign-in flow (G6): set the marker at sign-in; ONLY «Cerrar sesión y olvidar este teléfono» / deletion forgets it
      rememberAccount: (e164) => CappDeviceAccount.remember(storage, e164), forgetAccount: () => CappDeviceAccount.forget(storage),
      destroy() {
        dead = true; xDrop(); unguardCard(); if (bfcache) { win.removeEventListener('pageshow', onPageShow); win.removeEventListener('pagehide', onPageHide); } clearTokenTimers(); stopOrder(); if (typeof logoOff === 'function') logoOff(); if (typeof unTheme === 'function') { try { unTheme(); } catch (_) {} } unmountStore(); T.clearInterval(dirTimer); clockOff(); if (typeof unAuth === 'function') unAuth(); if (unView) unView(); if (view) view.destroy(); if (routing && typeof win.removeEventListener === 'function') win.removeEventListener('popstate', onPopReflect); if (win && typeof win.removeEventListener === 'function') win.removeEventListener('storage', onStorage); if (typeof doc.removeEventListener === 'function') for (const ev of USER_INTENT) doc.removeEventListener(ev, onUserIntent, true);
        doc.removeEventListener('click', onClick); doc.removeEventListener('input', onInput); doc.removeEventListener('keydown', onKey); doc.removeEventListener('visibilitychange', onVisible); if (app && typeof app.removeEventListener === 'function') app.removeEventListener('scroll', onRowScroll, true); nav.destroy();
      },
    };
  }

  return { mount, DIR_EVERY_MS, AVAIL_EVERY_MS, MENU_LRU };
});
