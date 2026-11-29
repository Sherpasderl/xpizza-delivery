// C-7 multi-tab (PLAN-capp-multitab-gate-r7 §5 «Chrome slot») — TWO REAL TABS of ONE browser profile on the packaged bundle, the REAL
// Firebase Auth SDK (gstatic, passed through) and a per-uid fake of ITS network (identitytoolkit / securetoken), so Ana and Bob are two
// real SDK users sharing one persistence. Every other request leaving 127.0.0.1 goes to the SBS fixture router; an UNMAPPED one fails.
//   node review/capp-sbs/twotab.mjs --repo <tree> --sha <HEAD> --out <dir> [--only t1,t3] [--headful]
// Each cell drives the UI the customer drives (real pointer taps, typed digits) and asserts what the plan's acceptance states. Every
// localStorage / IndexedDB write of every tab is logged (a page shim → console → here) with its time, so C3's (b) is a log, not a claim.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { router, memberExtra, chainExtra, CLOCK_SHIM, sbsNow, DIRECTORY_ENDPOINT } from './fixtures.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const REPO = path.resolve(arg('--repo')), SHA = arg('--sha'), OUT = path.resolve(arg('--out'));
const ONLY = (arg('--only', '') || '').split(',').filter(Boolean), HEADFUL = process.argv.includes('--headful');
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
fs.mkdirSync(path.join(OUT, 'img'), { recursive: true });

// ── the bundle: package-capp at SHA (the production web flags), written once ──
const PKG = path.join(OUT, 'pkg-web');
if (!fs.existsSync(path.join(PKG, 'index.html'))) {
  const P = createRequire(import.meta.url)(path.join(REPO, 'platform/native/package-capp.js'));
  const B = P.build({ sha: SHA, root: REPO, target: 'web', env: 'production', flags: ['guestCardOnly', 'ratings', 'schedulingLive', 'signup'] });
  for (const [rel, buf] of B.files) { const f = path.join(PKG, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); }
}
// ── the server: Netlify's DEFAULT caching (no _headers in the bundle): HTML `public, max-age=0, must-revalidate` — a page the browser MAY
// keep in its back/forward cache, as in production (never the SBS harness's no-store, which would hide C3) ──
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webp': 'image/webp' };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); let f = path.normalize(path.join(PKG, decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname)));
  if (!f.startsWith(PKG)) { res.writeHead(404); return res.end(); }
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(PKG, 'index.html');
  let body = fs.readFileSync(f);
  if (f === path.join(PKG, 'capp-runtime.js')) {   // as the SBS harness: the directory endpoint (production has none yet)
    const s = body.toString(), o = s.replace('"menu_endpoint":"getPublicMenu"', `"menu_endpoint":"getPublicMenu","directory_endpoint":"${DIRECTORY_ENDPOINT}"`);
    if (o === s) { res.writeHead(500); return res.end('runtime anchor'); } body = Buffer.from(o);
  }
  // TT_MUTANT=c3 (a RED proof of the harness itself, never a run's verdict): the served shell without C3's restore-reload
  if (process.env.TT_MUTANT === 'c3' && f === path.join(PKG, 'capp-shell-ui.js')) {
    const s = body.toString(), o = s.replace('const onPageShow = (e) => { if (e && e.persisted === true)', 'const onPageShow = (e) => { if (false)');
    if (o === s) { res.writeHead(500); return res.end('mutant anchor'); } body = Buffer.from(o);
  }
  const html = path.extname(f) === '.html';
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': html ? 'public, max-age=0, must-revalidate' : 'public, max-age=31536000, immutable' });
  res.end(body);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

// ── the fake Firebase Auth NETWORK, per uid (the SDK itself is real) ──
const NOW_S = () => Math.floor(sbsNow() / 1000);
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const USERS = { u_ana: { email: 'ana.perez@gmail.com', name: 'Ana Pérez', phone: '+50496123344' }, u_bob: { email: 'bob.reyes@gmail.com', name: 'Bob Reyes', phone: '+50499990001' } };
let TTL = 3600;   // C3: a SHORT token life, so a restored SDK would refresh (the delayed init/refresh the plan forces)
const idTok = (uid) => `${b64u({ alg: 'RS256', kid: 'tt', typ: 'JWT' })}.${b64u({ iss: 'https://securetoken.google.com/xpizza-delivery', aud: 'xpizza-delivery', auth_time: NOW_S() - 60, user_id: uid, sub: uid, iat: NOW_S(), exp: NOW_S() + TTL, customer: true, firebase: { identities: {}, sign_in_provider: 'custom' } })}.sig`;
const uidOfTok = (t) => { try { return JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url').toString()).user_id || null; } catch (_) { return null; } };
const json = (body, status = 200) => ({ status, body, type: 'application/json', headers: [] });
const authLog = [];
function authNet(req, u) {
  if ((u.host === 'identitytoolkit.googleapis.com' || u.host === 'securetoken.googleapis.com') && req.method === 'OPTIONS') {   // the SDK's CORS preflight
    const ask = Object.entries(req.headers || {}).find(([k]) => k.toLowerCase() === 'access-control-request-headers');
    return { status: 204, body: '', type: 'text/plain', headers: [{ name: 'Access-Control-Allow-Methods', value: 'GET,POST,OPTIONS' }, { name: 'Access-Control-Allow-Headers', value: ask ? ask[1] : 'content-type' }] };
  }
  let body = {}; try { body = req.postData ? (u.host === 'securetoken.googleapis.com' ? Object.fromEntries(new URLSearchParams(req.postData)) : JSON.parse(req.postData)) : {}; } catch (_) { body = {}; }
  if (u.host === 'identitytoolkit.googleapis.com' && u.pathname.endsWith('/accounts:signInWithCustomToken')) {
    const uid = String(body.token || '').replace(/^ct:/, ''); if (!USERS[uid]) return json({ error: { code: 400, message: 'INVALID_CUSTOM_TOKEN' } }, 400);
    authLog.push([Date.now(), 'signIn', uid]); return json({ kind: 'identitytoolkit#VerifyCustomTokenResponse', idToken: idTok(uid), refreshToken: `r:${uid}`, expiresIn: String(TTL), isNewUser: false });
  }
  if (u.host === 'identitytoolkit.googleapis.com' && u.pathname.endsWith('/accounts:lookup')) {
    const uid = uidOfTok(body.idToken); if (!USERS[uid]) return json({ error: { code: 400, message: 'INVALID_ID_TOKEN' } }, 400);
    return json({ kind: 'identitytoolkit#GetAccountInfoResponse', users: [{ localId: uid, email: USERS[uid].email, emailVerified: true, providerUserInfo: [], validSince: '0', lastLoginAt: String(sbsNow()), createdAt: '1' }] });
  }
  if (u.host === 'securetoken.googleapis.com') {
    const uid = String(body.refresh_token || '').replace(/^r:/, ''); if (!USERS[uid]) return json({ error: { code: 400, message: 'INVALID_REFRESH_TOKEN' } }, 400);
    authLog.push([Date.now(), 'refresh', uid]); const t = idTok(uid);
    return json({ access_token: t, id_token: t, expires_in: String(TTL), token_type: 'Bearer', refresh_token: `r:${uid}`, user_id: uid, project_id: 'xpizza-delivery' });
  }
  return null;
}
// the sign-in sheet's server (signup endpoints): the phone names the account; Bob is an EXISTING, complete account
const PHONE_UID = { '+50496123344': 'u_ana', '+50499990001': 'u_bob' };
const signupNet = (req, u) => {
  if (!u.host.endsWith('cloudfunctions.net')) return null;
  let b = {}; try { b = req.postData ? JSON.parse(req.postData) : {}; } catch (_) { b = {}; }
  if (u.pathname.endsWith('/requestOtp')) return json({ ok: true, cooldown: 30 });
  if (u.pathname.endsWith('/verifyOtp')) { authLog.push([Date.now(), 'verifyOtp', JSON.stringify(b)]); const uid = PHONE_UID[b.phone]; if (!uid) return json({ ok: false, reason: 'bad_code' });
    return json({ ok: true, token: `ct:${uid}`, is_new: false, name: USERS[uid].name, completion: 'complete', profile: { name: USERS[uid].name, email: USERS[uid].email } }); }
  return null;
};
// the member reads: the uid in the request's token decides whose data answers (Ana: the SBS member world; Bob: an empty account)
const tokOf = (req) => { const h = Object.entries(req.headers || {}).find(([k]) => /^(authorization|x-firebase-id-token)$/i.test(k)); return h ? uidOfTok(String(h[1]).replace(/^Bearer /, '')) : null; };
// Ana's book (getMyProfile): fixtures/addr's real-writer body on the tree under test (as scenes-owed's addrFx), then the SBS member world
const FAVS = JSON.parse(fs.readFileSync(path.join(REPO, 'customer-app/fixtures/c1b/favorites-contract.json'), 'utf8')).scenarios;
const ADDR = JSON.parse(fs.readFileSync(path.join(REPO, 'customer-app/fixtures/addr/addr.json'), 'utf8')).scenarios;
const ANA = chainExtra((req, u) => (u.host.endsWith('cloudfunctions.net') && u.pathname.endsWith('/getMyProfile') && req.method === 'GET' ? json(ADDR.profile_default_casa.body, ADDR.profile_default_casa.status) : null), memberExtra({ favorites: 'read_empty' }));
const bobNet = (req, u) => {
  if (!u.host.endsWith('cloudfunctions.net') || tokOf(req) !== 'u_bob') return null;
  if (u.pathname.endsWith('/getMyOrders')) return json({ ok: true, active: [], past: [], next_cursor: null });
  if (u.pathname.endsWith('/getMyProfile')) return json({ ok: false, reason: 'unavailable' }, 503);
  if (u.pathname.endsWith('/getMyFavorites')) return json(FAVS.read_empty.body, FAVS.read_empty.status);   // the real my-favorites body for an account with none   // no real-writer body for Bob: his book read FAILS (the app's offline path) — never Ana's
  return null;   // anything else Bob reads is UNMAPPED (recorded) — never answered with Ana's data
};
const ROUTE = router({ extra: chainExtra(authNet, signupNet, bobNet, (req, u) => (tokOf(req) === 'u_bob' ? null : ANA(req, u))) });

// ── Chrome + a minimal CDP client (as sbs.mjs) ──
const udd = fs.mkdtempSync(path.join(os.tmpdir(), 'capp-2tab-'));
const chrome = spawn(CHROME, [...(HEADFUL ? [] : ['--headless=new']), '--remote-debugging-port=0', `--user-data-dir=${udd}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=420,900'], { stdio: 'ignore' });
let port = null; for (let i = 0; i < 100 && !port; i++) { await new Promise((r) => setTimeout(r, 100)); try { port = fs.readFileSync(path.join(udd, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch (_) {} }
if (!port) throw new Error('Chrome did not start');
const ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const ws = new WebSocket(ver.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0; const pend = new Map(), handlers = new Set();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { const p = pend.get(d.id); pend.delete(d.id); d.error ? p.j(new Error(`${p.m}: ${d.error.message}`)) : p.r(d.result); } else for (const h of handlers) h(d); };
const send = (method, params = {}, sessionId) => new Promise((r, j) => { const id = ++seq; pend.set(id, { r, j, m: method }); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// every storage write, from every document of every tab: [t, tab, kind, key, value (truncated)] — installed before any page script
const WLOG_SHIM = `(() => { const out = (k, key, v) => { try { console.debug('WLOG ' + JSON.stringify([Date.now(), k, String(key), v == null ? null : String(v).slice(0, 300)])); } catch (_) {} };
  const S = Storage.prototype, set = S.setItem, rm = S.removeItem, clr = S.clear;
  S.setItem = function (k, v) { if (this === localStorage) out('ls.set', k, v); return set.call(this, k, v); };
  S.removeItem = function (k) { if (this === localStorage) out('ls.rm', k, null); return rm.call(this, k); };
  S.clear = function () { if (this === localStorage) out('ls.clear', '*', null); return clr.call(this); };
  const O = IDBObjectStore.prototype;
  for (const f of ['put', 'add']) { const g = O[f]; O[f] = function (v, k) { out('idb.' + f, this.name + ':' + (k == null ? (v && (v.fbase_key || v.key)) : k), (() => { try { return JSON.stringify(v); } catch (_) { return '?'; } })()); return g.apply(this, arguments); }; }
  for (const f of ['delete', 'clear']) { const g = O[f]; O[f] = function (k) { out('idb.' + f, this.name + ':' + k, null); return g.apply(this, arguments); }; }
})();`;
const wlog = [], unmapped = [], nav = [], trace = [];
let ctx = null;
async function tab(name) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId: ctx });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const S = (m, p) => send(m, p, sessionId);
  await S('Page.enable'); await S('Runtime.enable');
  await S('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK_SHIM + '\n' + WLOG_SHIM });
  await S('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await S('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  const t = { name, S, sessionId, targetId, docs: 0, bf: [] };
  handlers.add(async (d) => {
    if (d.sessionId !== sessionId) return;
    if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'debug') { const a = d.params.args[0] && d.params.args[0].value; if (typeof a === 'string' && a.startsWith('WLOG ')) { const [ts, k, key, v] = JSON.parse(a.slice(5)); wlog.push([ts, name, k, key, v]); } }
    if (d.method === 'Runtime.consoleAPICalled' && (d.params.type === 'error' || d.params.type === 'warning')) trace.push([Date.now(), name, 'console.' + d.params.type, d.params.args.map((x) => x.value || x.description || '').join(' ').slice(0, 300)]);
    if (d.method === 'Runtime.exceptionThrown') trace.push([Date.now(), name, 'exception', String((d.params.exceptionDetails.exception && d.params.exceptionDetails.exception.description) || d.params.exceptionDetails.text).slice(0, 300)]);
    if (d.method === 'Page.frameNavigated' && !d.params.frame.parentId) { t.docs++; nav.push([Date.now(), name, d.params.frame.url.slice(0, 80), d.params.type || '']); }
    if (d.method === 'Page.backForwardCacheNotUsed') t.bf.push(d.params.notRestoredExplanations.map((x) => x.reason));
    if (d.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = d.params;
    try {
      const u = new URL(request.url); if (!request.url.startsWith(ORIGIN)) trace.push([Date.now(), name, request.method, request.url.slice(0, 120)]);
      if (request.url.startsWith(ORIGIN) || u.protocol === 'data:' || u.protocol === 'blob:' || u.host === 'www.gstatic.com') return void await S('Fetch.continueRequest', { requestId });
      if (u.host === 'pay.hosted.test') return void await S('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }], body: Buffer.from('<!doctype html><meta charset="utf-8"><title>Pago</title><h1>Pasarela de pago (prueba)</h1>').toString('base64') });
      const hit = await ROUTE(request);
      if (!hit) { unmapped.push(`${name}: ${request.method} ${request.url.slice(0, 140)}`); return void await S('Fetch.fulfillRequest', { requestId, responseCode: 599, responseHeaders: [], body: '' }); }
      const body = typeof hit.body === 'string' || Buffer.isBuffer(hit.body) ? hit.body : JSON.stringify(hit.body ?? null);
      await S('Fetch.fulfillRequest', { requestId, responseCode: hit.status || 200, responseHeaders: [{ name: 'Content-Type', value: hit.type || 'application/json' }, { name: 'Access-Control-Allow-Origin', value: ORIGIN }, { name: 'Access-Control-Allow-Credentials', value: 'true' }, ...(hit.headers || [])], body: Buffer.from(body).toString('base64') });
    } catch (e) { try { await S('Fetch.failRequest', { requestId, errorReason: 'Failed' }); } catch (_) {} }
  });
  t.eval = async (expr) => { const r = await S('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(`${name} eval: ${(r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text}`); return r.result.value; };
  t.until = async (expr, ms = 15000, label = expr) => { const t0 = Date.now(); for (;;) { if (await t.eval(`!!(${expr})`).catch(() => false)) return; if (Date.now() - t0 > ms) throw new Error(`${name}: timed out waiting for ${label}`); await sleep(60); } };
  t.go = (url) => S('Page.navigate', { url });
  t.tap = async (sel) => {   // a REAL pointer tap at the element's centre
    const c = await t.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('tap: no ' + ${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await S('Input.dispatchMouseEvent', { type, x: c.x, y: c.y, button: 'left', clickCount: 1 });
  };
  t.paste = async (sel, text) => { await t.tap(sel); await S('Input.insertText', { text }); };   // one insertion (a paste / an OS code autofill) — the browser's own input path
  t.type = async (sel, text) => { await t.tap(sel); for (const ch of text) { await S('Input.dispatchKeyEvent', { type: 'char', text: ch }); await sleep(40); } };   // a person's pace: the code boxes advance focus per digit
  t.shot = async (file) => { const r = await S('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(OUT, 'img', file), Buffer.from(r.data, 'base64')); };
  t.front = () => S('Page.bringToFront');
  return t;
}
// ── the app's own surfaces (selectors from capp-shell-ui / capp-signup — the UI the customer uses) ──
const app = {
  ready: (t) => t.until(`document.querySelector('.tabbar [data-tab="home"]')`, 20000, 'the shell'),
  who: (t) => t.eval(`(() => { const p = (() => { try { return JSON.parse(localStorage.getItem('capp:member_owner')); } catch (_) { return localStorage.getItem('capp:member_owner'); } })(); return { owner: localStorage.getItem('capp:member_owner'), text: document.body.innerText }; })()`),
  addToCart: async (t) => { await t.front(); await t.until(`document.querySelector('.rlist .rcard[data-rid="x_pizza"]')`, 10000, 'Inicio\'s store list'); await t.tap('.rlist .rcard[data-rid="x_pizza"]'); await t.until(`document.querySelector('.qty-add-btn[data-act="inc"]')`, 15000, 'a dish «+»'); await t.tap('.qty-add-btn[data-act="inc"]'); await sleep(600); },
  home: async (t) => { await t.front(); for (let i = 0; i < 6 && !(await t.eval(`!!document.querySelector('.tabbar [data-tab="home"]')`)); i++) { await t.eval('history.back()'); await sleep(400); }
    await t.tap('.tabbar [data-tab="home"]'); await t.until(`document.querySelector('.rlist .rcard[data-rid="x_pizza"]')`, 8000, 'Inicio\'s store list'); },
  signIn: async (t, phone8) => {
    await t.front();
    for (let i = 0; ; i++) {   // a tap that lands before the shell hydrates is dropped: tap the tab again (≤ 3)
      await t.tap('.tabbar [data-tab="account"]');
      try { await t.until(`document.querySelector('.guestcard .primary')`, 1500, 'the guest Cuenta'); break; } catch (e) { if (i >= 2) throw e; }
    }
    await t.tap('.guestcard .primary');
    await t.until(`document.querySelector('#su-host.open #su-phone')`, 15000, 'the sign-in sheet'); await t.type('#su-host #su-phone', phone8); await t.tap('#su-host [data-su="phone-go"]');
    await t.until(`document.querySelector('#su-host [data-su-otp="0"]')`, 10000, 'the code boxes'); await t.paste('#su-host [data-su-otp="0"]', '482913');
    await sleep(300);   // a full code may submit on its own; otherwise «Verificar» once it is enabled
    if (!(await t.eval(`!!document.querySelector('#su-host [data-su="finish"]')`)) && await t.eval(`!!document.querySelector('#su-host [data-su="verify"]:not([disabled])')`)) await t.tap('#su-host [data-su="verify"]');
    await t.until(`document.querySelector('#su-host [data-su="finish"]')`, 15000, '«Listo»');
  },
  finish: (t) => t.tap('#su-host [data-su="finish"]'),
  signOut: async (t) => { await t.front(); await t.tap('.tabbar [data-tab="account"]'); await t.until(`document.querySelector('[data-act="signout"]')`, 10000, '«Cerrar sesión»'); await t.tap('[data-act="signout"]'); },
};
const anaSeed = (t) => t.eval(`(async () => { localStorage.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_ana' })); return true; })()`);

// ── the cells ──
const results = [];
async function cell(id, label, fn) {
  if (ONLY.length && !ONLY.includes(id)) return;
  ctx = (await send('Target.createBrowserContext')).browserContextId; wlog.length = 0; nav.length = 0; trace.length = 0; authLog.length = 0; const um0 = unmapped.length; TTL = 3600;
  const tabs = []; const mk = async (n) => { const t = await tab(n); tabs.push(t); return t; };
  const r = { id, label, ok: false, checks: [], error: null };
  const check = (c, what) => { r.checks.push([!!c, what]); if (!c) throw new Error(`✗ ${what}`); };
  try { await fn({ mk, check, r }); r.ok = true; } catch (e) { r.error = String(e.message || e); r.dump = {}; for (const t of tabs) r.dump[t.name] = await t.eval(`[location.href, document.body.innerText.slice(0, 600), [...document.querySelectorAll('.tabbar [data-tab]')].map((x) => x.dataset.tab + (x.getAttribute('aria-current') || x.className)).join(' '), [...document.querySelectorAll('[data-su-otp]')].map((x) => x.value).join('|'), (document.querySelector('[data-su=verify]') || {}).disabled, document.activeElement && (document.activeElement.id || document.activeElement.getAttribute('data-su-otp'))]`).catch((x) => String(x)); }
  r.unmapped = unmapped.slice(um0); r.trace = trace.slice(); r.nav = nav.slice(); r.auth = authLog.slice(); r.wlog = wlog.slice(); r.bf = Object.fromEntries(tabs.map((t) => [t.name, t.bf]));
  for (const t of tabs) { try { await t.shot(`${id}-${t.name}-end.png`); } catch (_) {} }
  await send('Target.disposeBrowserContext', { browserContextId: ctx }).catch(() => {});
  results.push(r); console.log(`${r.ok && !r.unmapped.length ? 'PASS' : 'FAIL'} ${id}: ${label}${r.error ? ' — ' + r.error : ''}${r.unmapped.length ? ` — ${r.unmapped.length} unmapped` : ''}`);
}
const signedIn = async (t, phone8) => { await t.go(ORIGIN + '/'); await app.ready(t); await app.signIn(t, phone8); await app.finish(t); await t.until(`localStorage.getItem('capp:member_owner') && localStorage.getItem('capp:member_owner').startsWith('u:')`, 10000, 'a member stamp'); };

// T1: B signs in while A has a cart ⇒ A reloads as Bob; Ana's cart is invisible to him
await cell('t1', 'Ana in A with a cart; B: Ana signs out, Bob signs in ⇒ A reloads as Bob, Ana\'s cart invisible', async ({ mk, check, r }) => {
  const A = await mk('A'); await signedIn(A, '96123344'); await app.home(A); await app.addToCart(A);
  check(await A.eval(`localStorage.getItem('capp:x_pizza:cart') !== null`), 'premise: Ana\'s cart persisted in A');
  const B = await mk('B'); await B.go(ORIGIN + '/'); await app.ready(B);
  check((await B.eval(`localStorage.getItem('capp:member_owner')`)) === 'u:u_ana', 'premise: B opens as Ana (one browser = one person)');
  const docsA = A.docs; await app.signOut(B); await B.until(`localStorage.getItem('capp:member_owner') !== 'u:u_ana'`, 10000, 'B signed out'); await app.ready(B);
  await app.home(B); await app.signIn(B, '99990001'); await app.finish(B);
  await B.until(`localStorage.getItem('capp:member_owner') === 'u:u_bob'`, 10000, 'Bob\'s stamp');
  await A.until(`document.readyState === 'complete' && document.querySelector('.tabbar [data-tab="home"]')`, 20000, 'A after'); await sleep(1500);
  check(A.docs > docsA, 'A reloaded (a new document)');
  const a = await app.who(A); check(a.owner === 'u:u_bob', `A ends as Bob (owner ${a.owner})`);
  check(!/Ana/.test(a.text), 'A shows nothing of Ana');
  await app.home(A); await A.tap('.rlist .rcard[data-rid="x_pizza"]'); await sleep(1200);
  check((await A.eval(`localStorage.getItem('capp:x_pizza:cart')`)) === null, 'Bob\'s boot dropped Ana\'s cart record from the device (C2)');
  check((await A.eval(`(document.querySelector('#cart-bar .cart-pill-text') || {}).textContent`)) === 'Tu pedido', 'Ana\'s cart is invisible to Bob in A (the pill is the EMPTY cart\'s «Tu pedido», capp-ui.js:490 — no line count)');
});
// T2: the reverse — B signs out ⇒ A follows to guest, nothing of Ana on show
await cell('t2', 'Ana in A and B; B signs out ⇒ A follows to guest, nothing of Ana', async ({ mk, check }) => {
  const A = await mk('A'); await signedIn(A, '96123344'); await app.home(A);
  const B = await mk('B'); await B.go(ORIGIN + '/'); await app.ready(B);
  await app.signOut(B); await B.until(`localStorage.getItem('capp:member_owner') !== 'u:u_ana'`, 10000, 'B signed out'); await app.ready(B);
  await A.until(`localStorage.getItem('capp:member_owner') !== 'u:u_ana'`, 10000, 'the device leaves Ana'); await sleep(2500);
  await A.tap('.tabbar [data-tab="account"]').catch(() => {}); await sleep(800);
  const a = await app.who(A); check(!/Ana P/.test(a.text), 'A shows nothing of Ana'); check(await A.eval(`!!document.querySelector('.guestcard')`), 'A is the guest Cuenta');
});
// T3: a GUEST tab follows a sign-in in another tab (its guest cart is adopted by the signer — PLAN C2)
await cell('t3', 'guest A with a cart; B signs Bob in ⇒ A follows as Bob', async ({ mk, check, r }) => {
  const A = await mk('A'); await A.go(ORIGIN + '/'); await app.ready(A); await app.addToCart(A);
  const B = await mk('B'); await B.go(ORIGIN + '/'); await app.ready(B); await app.signIn(B, '99990001'); await app.finish(B);
  await B.until(`localStorage.getItem('capp:member_owner') === 'u:u_bob'`, 10000, 'Bob\'s stamp');
  await sleep(2500); await A.until(`document.querySelector('.tabbar [data-tab="home"]')`, 20000, 'A after');
  await A.front(); await A.tap('.tabbar [data-tab="account"]'); await A.until(`/Bob Reyes/.test(document.body.innerText)`, 8000, 'Bob\'s name on A\'s Cuenta').catch(() => {});
  r.profA = await A.eval(`localStorage.getItem('capp:member_profile')`); r.profB = await B.eval(`localStorage.getItem('capp:member_profile')`); r.keysA = await A.eval(`Object.keys(localStorage).sort().join(' ')`);
  const a = await app.who(A); check(a.owner === 'u:u_bob', `A follows as Bob (owner ${a.owner})`); check(/Bob Reyes/.test(a.text), 'A\'s Cuenta is Bob\'s (his name)');
});
// T4 (C3, #347-1): Ana → the hosted pay page → B: Bob signs in → A Back ⇒ (a) no frame of Ana, (b) no write of Ana's auth/user record
// after Bob's sign-in (short token life: a resumed SDK would refresh), (c) A ends as Bob
await cell('t4', 'C3 bfcache: Ana → hosted pay → (B: Bob signs in) → Back', async ({ mk, check, r }) => {
  TTL = 40;
  const A = await mk('A'); await signedIn(A, '96123344'); await app.home(A);
  await A.go('https://pay.hosted.test/checkout?o=XP-T4'); await A.until(`location.host === 'pay.hosted.test'`, 10000, 'the pay page');
  const B = await mk('B'); await B.go(ORIGIN + '/'); await app.ready(B); await app.signOut(B); await B.until(`localStorage.getItem('capp:member_owner') !== 'u:u_ana'`, 10000, 'B signed out'); await app.ready(B);
  await app.home(B); await app.signIn(B, '99990001'); await app.finish(B); await B.until(`localStorage.getItem('capp:member_owner') === 'u:u_bob'`, 10000, 'Bob\'s stamp');
  const tBob = Date.now(); r.tBob = tBob;
  await A.front(); const frames = []; await A.S('Page.navigateToHistoryEntry', { entryId: (await A.S('Page.getNavigationHistory')).entries.slice(-2)[0].id });
  const t0 = Date.now(); while (Date.now() - t0 < 6000) { frames.push(await A.eval(`[location.host, document.body ? document.body.innerText.slice(0, 2000) : '']`).catch(() => ['?', ''])); await sleep(40); }
  await sleep(process.env.TT_T4_WAIT ? +process.env.TT_T4_WAIT : 45000);   // past Ana's 40 s token life: a resumed SDK would refresh and re-persist her (TT_T4_WAIT: a quiet-box dev run of the mechanics only)
  r.restored = A.bf.length === 0 ? 'bfcache USED (or no event)' : `not restored: ${JSON.stringify(A.bf)}`;
  check(!frames.some(([h, txt]) => h.startsWith('127.0.0.1') && /Ana/.test(txt)), '(a) no frame of Ana\'s personal presentation after Back');
  const anaW = wlog.filter(([ts, tb, k, key, v]) => ts > tBob && /u_ana|Ana P/.test(`${key} ${v}`) && !/^ls\.rm|^idb\.delete/.test(k));
  r.anaWrites = anaW; check(anaW.length === 0, `(b) no write of Ana's auth/user record after Bob's sign-in (${anaW.length})`);
  check(!authLog.some(([ts, k, uid]) => ts > tBob && uid === 'u_ana'), '(b) no Ana sign-in / token refresh after Bob\'s sign-in (the auth network log)');
  r.bfRestored = nav.some(([, tb, , ty]) => tb === 'A' && ty === 'BackForwardCacheRestore'); check(r.bfRestored, 'premise: Chrome restored A FROM the bfcache (the case C3 guards)');
  // (c) what A PRESENTS (the device stamp is Bob's whatever A shows — it is not evidence on its own)
  await A.front(); await A.tap('.tabbar [data-tab="account"]').catch(() => {}); await A.until(`/Bob Reyes/.test(document.body.innerText)`, 8000, 'Bob on A').catch(() => {});
  const a = await app.who(A); check(/Bob Reyes/.test(a.text) && !/Ana P/.test(a.text), '(c) the restored A ends as Bob (his Cuenta, nothing of Ana)');
});
// T5 (C4): B mid-sheet (SDK signed in, «Listo» not yet tapped) ⇒ A neither admits nor signs out; after «Listo» A follows
await cell('t5', 'C4 two-tab sign-in mid-sheet, then «Listo»', async ({ mk, check }) => {
  const A = await mk('A'); await A.go(ORIGIN + '/'); await app.ready(A);
  const B = await mk('B'); await B.go(ORIGIN + '/'); await app.ready(B); await app.signIn(B, '99990001');   // the sheet at «Listo»
  await sleep(3000);
  check(await B.eval(`!!document.querySelector('#su-host.open [data-su="finish"]')`), 'B still mid-sheet (its sign-in not undone by A)');
  const mid = await app.who(A); check(!/Bob/.test(mid.text), 'A did not admit the unfinished sign-in');
  await app.finish(B); await B.until(`localStorage.getItem('capp:member_owner') === 'u:u_bob'`, 10000, 'Bob\'s stamp'); await sleep(2500);
  await A.front(); await A.tap('.tabbar [data-tab="account"]').catch(() => {}); await A.until(`/Bob Reyes/.test(document.body.innerText)`, 8000, 'Bob\'s name on A').catch(() => {});
  const a = await app.who(A); check(a.owner === 'u:u_bob', `after «Listo» A follows as Bob (owner ${a.owner})`); check(/Bob Reyes/.test(a.text), 'after «Listo» A\'s Cuenta is Bob\'s');
});

fs.writeFileSync(path.join(OUT, 'twotab.json'), JSON.stringify({ origin: ORIGIN, sha: SHA, results }, null, 1));
console.log(`twotab: ${results.filter((x) => x.ok && !x.unmapped.length).length}/${results.length} pass · unmapped ${unmapped.length} · ${path.join(OUT, 'twotab.json')}`);
try { await send('Browser.close'); } catch (_) {} chrome.kill(); server.close(); await sleep(500); try { fs.rmSync(udd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (_) {}
process.exit(results.every((x) => x.ok && !x.unmapped.length) ? 0 : 1);
