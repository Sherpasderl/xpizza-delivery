// Customer app — the native shell's bootstrap (PLAN-capp-native-shell §1.2; BUILD-ORDER N2). The runtime comes from the REAL
// manifest (platform/sites.json → PLATFORM.appRuntime(), the D3 block); the shell is the REAL shell.html's own module list.
// Key values are never printed (assert.ok on equality). Run: node --test customer-app/capp-boot.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = join(HERE, '..');
const require = createRequire(import.meta.url);
const { JSDOM } = createRequire(join(ROOT, 'xpizza-functions/x.js'))('jsdom');
const Boot = require('./capp-boot.js');
const CappSignupApi = require('./capp-signup-api.js');
const M = require(join(ROOT, 'xpizza-functions/platform-manifest.js'));
const LOCK = JSON.parse(readFileSync(join(ROOT, 'platform/native/vendor/sdk-lock.json'), 'utf8'));
const RT0 = M.PLATFORM.appRuntime();
const RT = (x = {}) => ({ mode: 'native', ...RT0, sdk_base: `./vendor/firebasejs/${LOCK.version}/`, flags: {}, ...x });
const res = (status, body, etag) => ({ status, headers: { get: (h) => (h === 'ETag' ? etag || null : null) }, json: async () => { if (body === 'bad') throw new Error('not json'); return body; } });
// a fake CappShellUI that captures the mount options (the unit cells); the integration cell mounts the REAL one
const capture = () => { const c = {}; return { c, CappShellUI: { mount: (doc, opts) => { c.doc = doc; c.opts = opts; return { fake: true }; } } }; };

test('N2: the order endpoint list is EXACTLY capp-api.js\'s (one source) — the always-on list, plus the S2-checkout ones behind sdkPay', () => {
  const used = [...new Set([...readFileSync(join(HERE, 'capp-api.js'), 'utf8').matchAll(/\bE\.([a-zA-Z]+)/g)].map((m) => m[1]))].sort();
  const sdk = new Set(Boot.SDK_ENDPOINTS || []);
  assert.deepEqual([...Boot.ORDER_ENDPOINTS].sort(), used.filter((n) => !sdk.has(n)), '🔴 the boot builds a different endpoint set than capp-api calls');
  const unbuilt = used.filter((n) => sdk.has(n) === false && !Boot.ORDER_ENDPOINTS.includes(n));
  assert.deepEqual(unbuilt, [], '🔴 every endpoint capp-api calls is built by the boot (always-on, or behind sdkPay)');
  assert.ok(used.some((n) => sdk.has(n)), 'premise: capp-api calls the S2-checkout endpoints');
});

test('§P-EP (V-6/V-7): the private read is built by the boot on the ONE functions host — runtime.orderPrivate, apart from capp-api\'s endpoint list', () => {
  const r = Boot.runtimeFor(RT(), CappSignupApi);
  assert.equal(r.orderPrivate, `${RT0.functions_base}/getOrderPrivate`, '🔴 §P-EP: the shell\'s private read endpoint');
  assert.equal('getOrderPrivate' in r.endpoints, false, 'never in capp-api\'s list (N2)');
});

test('N2: the runtime from the REAL manifest block — every endpoint on the ONE functions host; the keys passed through; every flag DARK when absent', () => {
  assert.ok(RT0 && typeof RT0.functions_base === 'string', 'premise: the manifest carries the app runtime (D3)');
  const r = Boot.runtimeFor(RT(), CappSignupApi);
  assert.deepEqual(Object.keys(r.endpoints).sort(), [...Boot.ORDER_ENDPOINTS].sort());
  for (const [n, u] of Object.entries(r.endpoints)) assert.equal(u, `${RT0.functions_base}/${n}`);
  assert.ok(r.intakeKey === RT0.intake_key && r.mapsKey === RT0.maps_key, 'the intake and Maps keys come from the manifest');
  for (const k of ['signup', 'intlPhone', 'guestCardOnly', 'schedulingLive', 'ratings', 'sdkPay']) assert.equal(k in r, false, `🔴 ${k} must be absent (dark) without its flag`);
  const on = Boot.runtimeFor(RT({ flags: { signup: true, intlPhone: true, guestCardOnly: true, schedulingLive: true, ratings: true, sdkPay: true } }), CappSignupApi);
  assert.deepEqual([on.intlPhone, on.guestCardOnly, on.schedulingLive, on.ratings], [true, true, true, true]);
  // D4 F4 (PLAN r12 §1.1 / §1.2): getPayAdjust / respondPayAdjust (consent: dropped) and continueSdkPayment (3DS continuation: dropped at
  // launch) are never served by D4 — not in the runtime, so the consent block stays inert (payEp() null)
  const SDK_EP = ['placeSdkOrder', 'placeSdkStatus', 'cancelSdkPending', 'listCards', 'removeCard', 'sdkPayStatus', 'recoverOrderAccess'];
  for (const dead of ['getPayAdjust', 'respondPayAdjust', 'continueSdkPayment']) assert.equal(dead in on.sdkPay.endpoints, false, `🔴 F4-DEAD: ${dead} is not served by D4`);
  assert.deepEqual(on && on.sdkPay, { endpoints: Object.fromEntries(SDK_EP.map((n) => [n, `${RT0.functions_base}/${n}`])) }, '🔴 S2: sdkPay reaches the runtime with its endpoints on the ONE functions host (CONTRACT-sdk-customer §3; CONTRACT-sdk-checkout r3 §1.3, §2, §4, §5, §6, §8, §9)');
  assert.deepEqual(Object.keys(on.signup.endpoints), [...CappSignupApi.ENDPOINTS], 'signup endpoints = CappSignupApi.ENDPOINTS');
  for (const [n, u] of Object.entries(on.signup.endpoints)) assert.equal(u, `${RT0.functions_base}/${n}`);
  assert.ok(on.signup.firebase === RT0.firebase, 'the Firebase web config is the manifest\'s');
  const truthy = Boot.runtimeFor(RT({ flags: { signup: 'yes', intlPhone: 1, ratings: 'true', sdkPay: 'true' } }), CappSignupApi);
  assert.equal('signup' in truthy || 'intlPhone' in truthy || 'ratings' in truthy || 'sdkPay' in truthy, false, 'only a literal true flips a flag');
});

test('Pedido recibido: the help WhatsApp derives from the ONE manifest key (runtime.support_whatsapp, E.164) — digits only, malformed ⇒ absent; the tracker links pass through only as exact https origins; the RTDB base is availability_base', () => {
  assert.equal(RT0.support_whatsapp, '+50497952893', 'premise: the owner-confirmed number in platform/sites.json');
  const r = Boot.runtimeFor(RT({ track_bases: { x_pizza: 'https://xpizzatrack.netlify.app', la_musa: 'https://lamusatrack.netlify.app', bad: 'http://x.test', worse: 'https://a.test/path' } }), CappSignupApi);
  assert.equal(r.supportWhatsapp, '50497952893', '🔴 PR-help: the wa.me digits come from runtime.support_whatsapp');
  assert.equal(r.rtdbBase, RT0.availability_base);
  assert.deepEqual(r.trackBases, { x_pizza: 'https://xpizzatrack.netlify.app', la_musa: 'https://lamusatrack.netlify.app' }, '🔴 PR-share: only exact https origins');
  for (const bad of ['97952893', '+504 9795 2893', 50497952893, '']) assert.equal('supportWhatsapp' in Boot.runtimeFor(RT({ support_whatsapp: bad }), CappSignupApi), false, `malformed ${JSON.stringify(bad)} ⇒ absent`);
  const { support_whatsapp: _s, ...noHelp } = RT0;
  assert.equal('supportWhatsapp' in Boot.runtimeFor({ ...RT(), ...noHelp, support_whatsapp: undefined }, CappSignupApi), false, 'absent ⇒ no help control');
});
test('store-update: the installed app\'s store = runtime.store_urls by ITS platform (native only; https + the platform\'s store host) — the website, an unknown platform or a bad URL ⇒ none', () => {
  const SU = { ios: 'https://apps.apple.com/app/id1234567890', android: 'https://play.google.com/store/apps/details?id=hn.sherpa.app' };
  assert.deepEqual(Boot.storeFor({ mode: 'native', store_urls: SU }, 'ios'), { name: 'App Store', url: SU.ios }, '🔴 SU-boot: iOS ⇒ App Store');
  assert.deepEqual(Boot.storeFor({ mode: 'native', store_urls: SU }, 'android'), { name: 'Google Play', url: SU.android }, '🔴 SU-boot: Android ⇒ Google Play');
  assert.equal(Boot.storeFor({ mode: 'web', store_urls: SU }, 'ios'), null, 'the website never');
  assert.equal(Boot.storeFor({ mode: 'native', store_urls: SU }, null), null, 'no platform ⇒ none');
  assert.equal(Boot.storeFor({ mode: 'native', store_urls: { ios: 'http://apps.apple.com/x' } }, 'ios'), null, 'http ⇒ none');
  assert.equal(Boot.storeFor({ mode: 'native', store_urls: { ios: 'https://evil.test/x' } }, 'ios'), null, 'a foreign host ⇒ none');
  assert.equal(Boot.storeFor({ mode: 'native', store_urls: { android: SU.android } }, 'ios'), null, 'no entry for this platform ⇒ none');
  assert.equal(Boot.runtimeFor(RT({ mode: 'native' }), CappSignupApi).native, true); assert.equal('native' in Boot.runtimeFor(RT({ mode: 'web' }), CappSignupApi), false);
});
test('N2: fetchEnvelope — getPublicMenu with the rid in the PATH, If-None-Match, 200 / 304 / 5xx / network / bad JSON', async () => {
  const calls = []; let next;
  const { c, CappShellUI } = capture();
  Boot.boot({}, { runtime: RT(), CappShellUI, CappSignupApi, fetch: async (u, i) => { calls.push([u, i]); return next(); } });
  const E = c.opts.fetchEnvelope;
  next = () => res(200, { rid: 'r_1', menu: 1 }, '"e1"');
  assert.deepEqual(await E('r_1', null), { status: 200, body: { rid: 'r_1', menu: 1 }, etag: '"e1"' });
  assert.equal(calls[0][0], `${RT0.functions_base}/${RT0.menu_endpoint}/menu/r_1`); assert.deepEqual(calls[0][1].headers, {}); assert.equal(calls[0][1].cache, 'no-store');
  next = () => res(304, null, '"e1"');
  assert.deepEqual(await E('r_1', '"e1"'), { status: 304, etag: '"e1"' }); assert.deepEqual(calls[1][1].headers, { 'If-None-Match': '"e1"' });
  next = () => res(503); assert.deepEqual(await E('r_1', null), { status: 503 });
  next = () => { throw new Error('offline'); }; assert.deepEqual(await E('r_1', null), { status: 0 });
  next = () => res(200, 'bad'); assert.deepEqual(await E('r_1', null), { status: 0 });
  await E('a/b?c', null); assert.equal(calls.at(-1)[0], `${RT0.functions_base}/${RT0.menu_endpoint}/menu/a%2Fb%3Fc`, 'the rid is path-encoded');
});

test('V4-WEB (PLAN-capp-v6-gaps-r4; advisor 11-26: intlPhone ON at launch): the WEBSITE release command packages with --flags …intlPhone', () => {
  const cmd = (readFileSync(join(HERE, 'netlify.toml'), 'utf8').match(/command\s*=\s*"([^"]*package-capp[^"]*)"/) || [])[1] || '';
  assert.ok(cmd, 'premise: the web release command runs the packager');
  const flags = ((cmd.match(/--flags\s+(\S+)/) || [])[1] || '').split(',');
  assert.ok(flags.includes('intlPhone'), `🔴 V4-WEB: the website ships without the international phone picker (${flags.join(',')})`);
  assert.ok(flags.includes('guestCardOnly') && flags.includes('signup'), 'today\'s flags kept');
});
test('V1-BOOT: booted from the REAL manifest runtime, fetchDirectory requests the deployed directory function on the ONE functions host', async () => {
  const calls = [], b = capture();
  Boot.boot({}, { runtime: RT(), CappShellUI: b.CappShellUI, CappSignupApi, fetch: async (u) => { calls.push(u); return res(200, { ok: 1 }, '"d"'); } });
  const r = await b.c.opts.fetchDirectory(null);
  assert.equal(r.status, 200, '🔴 V1-BOOT: the real runtime cannot reach the directory (status 0: Inicio shows «No pudimos cargar los restaurantes»)');
  assert.deepEqual(calls, [`${RT0.functions_base}/getRestaurantDirectory`], 'ONE request, to the deployed function');
});
// C-8 Part A (advisor 12-11; Codex #801 P2 ⇒ advisor ruling 6c): fetchClock = the clock's OWN read of the directory — the same URL,
// UNCONDITIONAL (no If-None-Match: a 304 has no body, so no clock), cache 'no-store' (never the HTTP cache); the body as served, and
// NOTHING read from the headers (a cross-origin page can read only the CORS-safelisted headers + Access-Control-Expose-Headers, and
// the directory exposes ETag alone — an Age header is unreadable in a browser, so the clock never relied on one). No endpoint ⇒ no
// request. The REAL directory 200 (fixtures/s7a2, 5f D-9) carries server_now and the handler's own Expose-Headers.
// a BROWSER-EQUIVALENT header view (rule 29: no stub laxer than production): the safelisted response headers + those the response
// itself exposes; every other header reads null, exactly as `Response.headers.get` does on a cross-origin CORS response
const SAFELISTED = ['cache-control', 'content-language', 'content-length', 'content-type', 'expires', 'last-modified', 'pragma'];
const corsHeaders = (m) => {
  const exp = String(Object.entries(m).find(([k]) => k.toLowerCase() === 'access-control-expose-headers')?.[1] || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  return { get: (h) => { const k = String(h).toLowerCase(); if (!SAFELISTED.includes(k) && !exp.includes(k)) return null; const e = Object.entries(m).find(([x]) => x.toLowerCase() === k); return e ? e[1] : null; } };
};
test('C8A-BOOT: fetchClock — the directory URL, unconditional, no-store; { status, body } only; no endpoint ⇒ { status: 0 } and no request', async () => {
  const DIR = JSON.parse(readFileSync(join(HERE, 'fixtures/s7a2/directory.json'), 'utf8')).scenarios.complete;
  const served = { ...DIR.headers, Age: '7' };   // a CDN-style Age on the wire: unreadable cross-origin
  assert.equal(corsHeaders(served).get('Age'), null, 'premise: the browser view hides Age (not exposed)');
  assert.equal(corsHeaders(served).get('etag'), DIR.headers.ETag, 'premise: the exposed ETag reads');
  const calls = [];
  const b = capture(); Boot.boot({}, { runtime: RT({ directory_endpoint: 'dirX' }), CappShellUI: b.CappShellUI, CappSignupApi,
    fetch: async (u, init) => { calls.push([u, init]); return { status: 200, headers: corsHeaders(served), json: async () => DIR.body }; } });
  assert.equal(typeof b.c.opts.fetchClock, 'function', '🔴 C8A-BOOT: the shell is handed fetchClock');
  const r = await b.c.opts.fetchClock();
  assert.equal(calls[0][0], `${RT0.functions_base}/dirX`, 'the directory endpoint');
  assert.deepEqual(calls[0][1], { method: 'GET', cache: 'no-store' }, '🔴 unconditional (no If-None-Match), no-store');
  assert.deepEqual(r, { status: 200, body: DIR.body }, '🔴 C8A-BOOT: the served body (server_now in it) and nothing from the headers');
  assert.equal(r.body.server_now, DIR.body.server_now);
  const f = capture(); Boot.boot({}, { runtime: RT({ directory_endpoint: 'dirX' }), CappShellUI: f.CappShellUI, CappSignupApi, fetch: async () => { throw new Error('offline'); } });
  assert.deepEqual(await f.c.opts.fetchClock(), { status: 0 }, 'a network failure ⇒ status 0');
  const j = capture(); Boot.boot({}, { runtime: RT({ directory_endpoint: 'dirX' }), CappShellUI: j.CappShellUI, CappSignupApi, fetch: async () => res(304) });
  assert.deepEqual(await j.c.opts.fetchClock(), { status: 304 }, 'a non-200 ⇒ its status, no body');
  const a = capture(); const n0 = calls.length; Boot.boot({}, { runtime: RT({ directory_endpoint: undefined }), CappShellUI: a.CappShellUI, CappSignupApi, fetch: async (u) => { calls.push([u]); return res(200, {}); } });
  assert.deepEqual(await a.c.opts.fetchClock(), { status: 0 }); assert.equal(calls.length, n0, 'no endpoint ⇒ no request');
});
test('N2: fetchDirectory — no endpoint configured ⇒ { status: 0 } with NO request (the drawn directory failure); configured ⇒ its URL', async () => {
  const calls = [];
  const a = capture(); Boot.boot({}, { runtime: RT({ directory_endpoint: undefined }), CappShellUI: a.CappShellUI, CappSignupApi, fetch: async (u) => { calls.push(u); return res(200, {}); } });   // V-1: the real runtime now carries it — the defensive path, by hand
  assert.deepEqual(await a.c.opts.fetchDirectory(null), { status: 0 }); assert.equal(calls.length, 0);
  const b = capture(); Boot.boot({}, { runtime: RT({ directory_endpoint: 'dirX' }), CappShellUI: b.CappShellUI, CappSignupApi, fetch: async (u) => { calls.push(u); return res(200, { ok: 1 }, '"d"'); } });
  assert.deepEqual(await b.c.opts.fetchDirectory(null), { status: 200, body: { ok: 1 }, etag: '"d"' }); assert.equal(calls[0], `${RT0.functions_base}/dirX`);
});

test('Codex #496: readPublic hands the caller\'s abort signal to the REAL fetch (the request and its body abort with it); without one, nothing changes', async () => {
  const calls = []; const { c, CappShellUI } = capture();
  Boot.boot({}, { runtime: RT(), CappShellUI, CappSignupApi, fetch: async (u, i) => { calls.push([u, i]); return res(200, null); } });
  const ac = new AbortController();
  await c.opts.readPublic('https://rtdb.test/order_tracking/tok_abcdefgh12.json', { signal: ac.signal });
  await c.opts.readPublic('https://rtdb.test/x.json');
  assert.equal(calls[0][1].signal, ac.signal, '🔴 C496-SIGNAL: the transport receives the abort signal');
  assert.deepEqual(calls[1][1], { method: 'GET', cache: 'no-store' }, 'a read without a signal is unchanged');
});
test('N2: readAvailability is FAIL-OPEN null and never guesses an availability identity (advisor ruling; the envelope will carry it — LAUNCH BLOCKER)', async () => {
  let fetched = 0; const { c, CappShellUI } = capture();
  Boot.boot({}, { runtime: RT(), CappShellUI, CappSignupApi, fetch: async () => { fetched++; return res(200, { anything: false }); } });
  assert.equal(await c.opts.readAvailability('r_1', { dishes: [] }), null, '🔴 availability must stay fail-open until the identity is served');
  assert.equal(fetched, 0, 'no RTDB read while it cannot be mapped');
});

test('N2: loadSdk imports the BUNDLED SDK (the vendored, locked version) — never gstatic', async () => {
  const imported = []; const { c, CappShellUI } = capture();
  Boot.boot({}, { runtime: RT(), CappShellUI, CappSignupApi, importModule: async (p) => { imported.push(p); return p.endsWith('firebase-app.js') ? { initializeApp: 'IA' } : { auth: 'AM' }; } });
  const sdk = await c.opts.loadSdk();
  assert.deepEqual(imported, [`./vendor/firebasejs/${LOCK.version}/firebase-app.js`, `./vendor/firebasejs/${LOCK.version}/firebase-auth.js`]);
  assert.ok(imported.every((p) => !/gstatic|https?:/.test(p)), '🔴 a runtime SDK fetch');
  assert.deepEqual(sdk, { initializeApp: 'IA', authMod: { auth: 'AM' } });
  assert.equal('auth' in c.opts, false, 'no auth instance passed — the shell owns its CappAuthState under runtime.signup');
});

test('N2: other mount options pass through unchanged; no runtime ⇒ no mount', () => {
  const { c, CappShellUI } = capture(); const storage = {}, onEvent = () => {};
  Boot.boot({ d: 1 }, { runtime: RT(), CappShellUI, CappSignupApi, storage, onEvent, now: () => 5 });
  assert.equal(c.opts.storage, storage); assert.equal(c.opts.now(), 5); assert.deepEqual(c.doc, { d: 1 });
  for (const k of ['fetch', 'importModule', 'CappShellUI', 'CappSignupApi']) assert.equal(k in c.opts, false, `${k} is the boot's, not the shell's`);
  let mounted = 0; const none = { mount: () => { mounted++; } };
  assert.equal(Boot.boot({}, { CappShellUI: none, CappSignupApi }), null); assert.equal(Boot.boot({}, { runtime: { flags: {} }, CappShellUI: none, CappSignupApi }), null);
  for (const mode of [undefined, '', 'desktop', 'Web']) assert.equal(Boot.boot({}, { runtime: RT({ mode }), CappShellUI: none, CappSignupApi }), null, `an invalid mode ${JSON.stringify(mode)} never mounts (never a guessed mode)`);
  assert.equal(mounted, 0);
  for (const mode of ['web', 'native']) assert.ok(Boot.boot({}, { runtime: RT({ mode }), CappShellUI: { mount: () => ({ ok: mode }) }, CappSignupApi }), `${mode} mounts`);
});

test('N2: the REAL shell.html modules + the boot (auto-run on CAPP_RUNTIME) paint the shell with EVERY request still pending — no awaited network at boot', () => {
  const shell = readFileSync(join(HERE, 'shell.html'), 'utf8');
  const scripts = [...shell.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.includes('capp-shell-ui.js') && scripts.at(-1) === 'capp-shell-ui.js', 'premise: shell.html loads the shell last');
  const dom = new JSDOM(shell.replace(/<script src="[^"]+"><\/script>/g, '').replace(/<link [^>]+>/g, ''), { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://localhost/' });
  const w = dom.window; let requests = 0;
  w.fetch = () => { requests++; return new Promise(() => {}); };   // the network never answers
  w.setInterval = () => 0;
  for (const f of scripts) w.eval(readFileSync(join(HERE, f), 'utf8'));
  w.CAPP_RUNTIME = RT({ directory_endpoint: 'dirX' });
  w.eval(readFileSync(join(HERE, 'capp-boot.js'), 'utf8'));
  assert.ok(w.CappBoot && w.CappBoot.instance, '🔴 the boot did not mount the shell');
  assert.ok(w.document.querySelector('.tabbar'), 'the shell painted (its tab bar) before any response');
  assert.ok(w.document.querySelector('#app').innerHTML.length > 100);
  assert.ok(requests >= 1, 'premise: the directory request went out (and is still pending)');
  dom.window.close();
});

test('D-4a: the boot turns URL routing on for the WEBSITE only — native keeps today\'s navigation (no routing option)', () => {
  const w = capture(); Boot.boot({}, { runtime: RT({ mode: 'web' }), CappShellUI: w.CappShellUI, CappSignupApi });
  assert.equal(w.c.opts.routing, true, '🔴 the web boot must enable routing');
  const n = capture(); Boot.boot({}, { runtime: RT({ mode: 'native' }), CappShellUI: n.CappShellUI, CappSignupApi });
  assert.equal('routing' in n.c.opts, false, '🔴 native must not route');
});
test('C-2 (the Chrome batch found it): EVERY flag the boot reads is one the packager can ship — package-capp FLAGS = the boot\'s `f.<flag> === true` set (one source; a flag the packager refuses can never be turned on)', () => {
  const read = [...new Set([...readFileSync(join(HERE, 'capp-boot.js'), 'utf8').matchAll(/\bf\.([A-Za-z]+) === true/g)].map((m) => m[1]))].sort();
  const { FLAGS } = require('../platform/native/package-capp.js');
  assert.ok(read.length >= 5, `premise: the boot's flags (${read.join(', ')})`);
  assert.deepEqual([...FLAGS].sort(), read, '🔴 FL-1: the packager ships exactly the flags the boot reads');
});

// owner 11-14 (PLAN-capp-web-signin r0): the WEBSITE runtime with `signup` hands the shell the SAME sign-in config as native — the
// manifest's Firebase web config + CappSignupApi's endpoints on the functions base (same server, no new endpoint)
test('web sign-in: a web-mode runtime with the signup flag carries the sign-in config exactly as native', () => {
  const web = Boot.runtimeFor(RT({ mode: 'web', flags: { signup: true, guestCardOnly: true } }), CappSignupApi);
  const nat = Boot.runtimeFor(RT({ flags: { signup: true, guestCardOnly: true } }), CappSignupApi);
  assert.ok(web.signup, '🔴 WEB-SIGNIN: the web runtime offers member sign-in');
  assert.deepEqual(web.signup, nat.signup, 'the same config on both targets (one flow)');
  assert.ok(web.signup.firebase === RT0.firebase && Object.keys(web.signup.endpoints).length === CappSignupApi.ENDPOINTS.length, 'the manifest\'s Firebase config + every sign-in endpoint');
  assert.equal('signup' in Boot.runtimeFor(RT({ mode: 'web', flags: { guestCardOnly: true } }), CappSignupApi), false, 'no flag ⇒ no sign-in (today\'s web build)');
});

// PLAN-capp-push r1 (owner 11-14): the `push` flag reaches the shell ONLY on the native build (web push: no — iOS web needs an installed PWA)
test('push flag: native + flag ⇒ runtime.push; the web build NEVER (even flagged); no flag ⇒ absent (dark)', () => {
  assert.equal(Boot.runtimeFor(RT({ flags: { push: true } }), CappSignupApi).push, true, '🔴 PUSH-FLAG: native + flag');
  assert.equal('push' in Boot.runtimeFor(RT({ mode: 'web', flags: { push: true } }), CappSignupApi), false, '🔴 PUSH-FLAG: never on the web (owner Q5)');
  assert.equal('push' in Boot.runtimeFor(RT(), CappSignupApi), false, 'no flag ⇒ dark');
  assert.equal('push' in Boot.runtimeFor(RT({ flags: { push: 'true' } }), CappSignupApi), false, 'only a literal true');
});

test('SETTINGS-BOOT (Codex r1 P2-9, advisor ruling (a)): the shell\'s «Abrir Ajustes» event opens THIS app\'s settings through the first-party AppSettings plugin; absent (web) ⇒ nothing, never a throw; every event still reaches the host', async () => {
  const seen = [], opened = [];
  const win = { Capacitor: { Plugins: { AppSettings: { open: async () => { opened.push(1); } } } } };
  const { c, CappShellUI } = capture();
  Boot.boot({}, { runtime: RT(), CappShellUI, CappSignupApi, win, onEvent: (n, d) => seen.push([n, d]) });
  c.opts.onEvent('open-os-settings', {});
  assert.equal(opened.length, 1, '🔴 SETTINGS-BOOT: open-os-settings ⇒ AppSettings.open()');
  c.opts.onEvent('help', { x: 1 });
  assert.equal(opened.length, 1, 'any other event opens nothing');
  assert.deepEqual(seen, [['open-os-settings', {}], ['help', { x: 1 }]], 'every event still reaches the host\'s own onEvent');
  for (const w of [{}, { Capacitor: {} }, { Capacitor: { Plugins: {} } }, { Capacitor: { Plugins: { AppSettings: { open: async () => { throw new Error('denied'); } } } } }]) {
    const k = capture(); Boot.boot({}, { runtime: RT({ mode: 'web' }), CappShellUI: k.CappShellUI, CappSignupApi, win: w });
    assert.doesNotThrow(() => k.c.opts.onEvent('open-os-settings', {}), 'no plugin / a failing plugin ⇒ quietly nothing');
  }
  await Promise.resolve();
});

// C-3 (PLAN-capp-C3-card-removal-r2 §3.3, ✓370-1): the saved-cards screen's OWN runtime field — ONE emission point, from the `cards` flag
// WITH sign-in (members only), on both targets; independent of sdkPay (the website removes a card with the SDK checkout off)
// C-1 (PLAN-capp-C1-account-deletion r0 §3.1 + r3 §6): «Eliminar mi cuenta» is DARK behind its own runtime field — ONE emission point,
// from the `accountDelete` flag WITH sign-in (members only), on both targets. The deleteAccount endpoint rides runtime.signup (ENDPOINTS)
test('C1-17: runtime.accountDelete — accountDelete + signup ⇒ true; accountDelete alone, a non-literal flag, or signup alone ⇒ absent; runtime.signup carries the deleteAccount endpoint', () => {
  for (const mode of ['web', 'native']) {
    const r = Boot.runtimeFor(RT({ mode, flags: { accountDelete: true, signup: true } }), CappSignupApi);
    assert.equal(r.accountDelete, true, `🔴 C1-17: ${mode}: accountDelete + signup did not turn the deletion row on`);
    assert.equal(r.signup.endpoints.deleteAccount, `${RT0.functions_base}/deleteAccount`, `🔴 C1-17: ${mode}: runtime.signup lacks the deleteAccount endpoint`);
  }
  assert.equal('accountDelete' in Boot.runtimeFor(RT({ flags: { accountDelete: true } }), CappSignupApi), false, '🔴 C1-17: accountDelete without signup emitted the row (members only)');
  assert.equal('accountDelete' in Boot.runtimeFor(RT({ flags: { accountDelete: 'true', signup: true } }), CappSignupApi), false, 'only a literal true flips it');
  assert.equal('accountDelete' in Boot.runtimeFor(RT({ flags: { signup: true } }), CappSignupApi), false, '🔴 C1-17: the row is on without its flag');
});
test('C3-17: runtime.cards — cards + signup ⇒ exactly { listCards, removeCard } on the functions host; cards alone ⇒ none; sdkPay alone ⇒ none; the sdkPay block unchanged', () => {
  const want = { endpoints: { listCards: `${RT0.functions_base}/listCards`, removeCard: `${RT0.functions_base}/removeCard` } };
  for (const mode of ['web', 'native']) {
    const r = Boot.runtimeFor(RT({ mode, flags: { cards: true, signup: true } }), CappSignupApi);
    assert.deepEqual(r.cards, want, `🔴 C3-17: ${mode}: cards + signup does not emit exactly the two card endpoints`);
    assert.equal('sdkPay' in r, false, `${mode}: the cards flag never turns on the SDK checkout`);
  }
  assert.equal('cards' in Boot.runtimeFor(RT({ flags: { cards: true } }), CappSignupApi), false, '🔴 C3-17: cards without signup emitted runtime.cards (members only)');
  assert.equal('cards' in Boot.runtimeFor(RT({ flags: { cards: 'true', signup: true } }), CappSignupApi), false, 'only a literal true flips it');
  const pay = Boot.runtimeFor(RT({ flags: { sdkPay: true, signup: true } }), CappSignupApi);
  assert.equal('cards' in pay, false, '🔴 C3-17: runtime.cards emitted under sdkPay');
  assert.deepEqual(Object.keys(pay.sdkPay.endpoints), ['placeSdkOrder', 'placeSdkStatus', 'cancelSdkPending', 'listCards', 'removeCard', 'sdkPayStatus', 'recoverOrderAccess'], 'the sdkPay block is byte-identical (rule 27)');
});

test('ARR-B1 runtime.promiseWindow: only a literal true ⇒ { endpoint: <functions host>/quotePromise }; absent (dark) otherwise; the order endpoints unchanged', () => {
  const off = Boot.runtimeFor(RT(), CappSignupApi);
  assert.equal('promiseWindow' in off, false, '🔴 dark without its flag');
  for (const v of ['true', 1, 'yes']) assert.equal('promiseWindow' in Boot.runtimeFor(RT({ flags: { promiseWindow: v } }), CappSignupApi), false, `only a literal true (${JSON.stringify(v)})`);
  const on = Boot.runtimeFor(RT({ flags: { promiseWindow: true } }), CappSignupApi);
  assert.deepEqual(on.promiseWindow, { endpoint: `${RT0.functions_base}/quotePromise` }, '🔴 the ONE functions host');
  assert.deepEqual(on.endpoints, off.endpoints, 'the order endpoint list is untouched (quotePromise is not an always-on endpoint — it is not served before the gate opens)');
});
