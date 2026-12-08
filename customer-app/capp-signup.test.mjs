// Customer app G6 (PLAN-capp-signin-required r5.4; advisor scope 2026-10-27): the in-app sign-in / sign-up — the ONE Firebase Auth
// adapter (a fake SDK here), its feed into CappAuthState, and (later in this file) the signup panes against the proposed wire.
// Run: node --test customer-app/capp-signup.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createFirebaseAuth } = require('./capp-auth-firebase.js');
const { createAuthState } = require('./capp-auth-state.js');

// a fake of the two SDK modules: one auth object, onAuthStateChanged fires with the persisted user (restore) after init
function fakeSdk({ persisted = null, failLoad = false } = {}) {
  const calls = { load: 0, init: [], persistence: [], customToken: [], signOut: 0 };
  let listeners = [], user = persisted;
  const auth = { get currentUser() { return user ? { uid: user, getIdToken: async (f) => `id:${user}:${f ? 'fresh' : 'cached'}` } : null; } };
  const emit = () => { for (const l of listeners) l(user ? { uid: user } : null); };
  const authMod = {
    browserLocalPersistence: 'LOCAL', getAuth: () => auth,
    setPersistence: async (a, p) => { calls.persistence.push(p); },
    onAuthStateChanged: (a, next) => { listeners.push(next); Promise.resolve().then(() => next(user ? { uid: user } : null)); return () => { listeners = listeners.filter((x) => x !== next); }; },
    signInWithCustomToken: async (a, t) => { calls.customToken.push(t); user = t.replace(/^ct:/, ''); emit(); return { user: { uid: user } }; },
    signOut: async () => { calls.signOut++; user = null; emit(); },
  };
  const loadSdk = async () => { calls.load++; if (failLoad) throw new Error('sdk load failed'); return { initializeApp: (cfg, name) => { calls.init.push([cfg.apiKey, name]); return {}; }, authMod }; };
  return { loadSdk, calls };
}
const tick = () => new Promise((r) => setImmediate(r));
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await tick(); };
const CFG = { apiKey: 'k_test', authDomain: 'x.test', projectId: 'p' };

test('G6 auth adapter: nothing loads until asked; ONE initialization with the RUNTIME\'s config, local persistence; a persisted session is restored by the first callback', async () => {
  const S = fakeSdk({ persisted: 'u1' });
  const fb = createFirebaseAuth({ config: CFG, loadSdk: S.loadSdk });
  assert.equal(S.calls.load, 0, 'never loaded at construction (no awaited network on paint)');
  const seen = []; fb.subscribe((u) => seen.push(u)); fb.subscribe(() => {});
  await settle();
  assert.equal(S.calls.load, 1, 'one load, shared'); assert.deepEqual(S.calls.init, [['k_test', 'capp']]); assert.deepEqual(S.calls.persistence, ['LOCAL']);
  assert.deepEqual(seen, [{ uid: 'u1' }], 'the cached session is restored');
  assert.deepEqual(await fb.idTokenOwned(), { token: 'id:u1:cached', uid: 'u1' }); assert.deepEqual(await fb.idTokenOwned(true), { token: 'id:u1:fresh', uid: 'u1' });
  assert.equal(fb.idToken, undefined, 'Codex #197: the adapter has NO unowned token read (the token always comes with its user)');
});
test('G6 auth adapter → CappAuthState: unresolved until the first callback (never guest); a custom token signs in ⇒ member; an ordinary sign-out ⇒ guest; a failed SDK ⇒ unavailable (never guest)', async () => {
  const S = fakeSdk();
  const fb = createFirebaseAuth({ config: CFG, loadSdk: S.loadSdk });
  const st = createAuthState({ subscribe: fb.subscribe, timers: { setTimeout: () => 0, clearTimeout: () => {} } });
  assert.equal(st.state(), 'unresolved');
  await settle(); assert.equal(st.state(), 'guest');
  assert.equal(await fb.signInWithCustomToken('ct:u9'), 'u9'); await settle();
  assert.deepEqual([st.state(), st.user()], ['member', { uid: 'u9' }]);
  await fb.signOut(); await settle(); assert.equal(st.state(), 'guest');
  const F = fakeSdk({ failLoad: true });
  const ff = createFirebaseAuth({ config: CFG, loadSdk: F.loadSdk });
  const st2 = createAuthState({ subscribe: ff.subscribe, timers: { setTimeout: () => 0, clearTimeout: () => {} } });
  await settle(); assert.equal(st2.state(), 'unavailable', '🔴 a failed SDK is never a guest');
  assert.equal(st2.retry(), true); await settle(); assert.equal(F.calls.load, 2, '«Reintentar» re-loads the SDK');
  await assert.rejects(createFirebaseAuth({ config: null, loadSdk: S.loadSdk }).signInWithCustomToken('ct:x'), /no firebase config/);
});

// ── C1 (PLAN-capp-multitab-gate-r7 §2 C1, #347-4): the adapter's ONE queue of SDK identity transitions ───────────────────────────────
// a fake SDK whose custom-token sign-ins are HELD until the cell releases them (a slow network), logging the order the SDK sees
function gatedSdk() {
  const log = [], held = []; let user = null, listeners = [];
  const emit = () => { for (const l of listeners) l(user ? { uid: user } : null); };
  const auth = { get currentUser() { return user ? { uid: user, getIdToken: async () => `id:${user}` } : null; } };
  const authMod = { browserLocalPersistence: 'LOCAL', getAuth: () => auth, setPersistence: async () => {},
    onAuthStateChanged: (a, next) => { listeners.push(next); return () => { listeners = listeners.filter((x) => x !== next); }; },
    signInWithCustomToken: (a, t) => { const u = t.replace(/^ct:/, ''); log.push(`in:${u}`); return new Promise((res) => held.push({ u, go: () => { user = u; log.push(`done:${u}`); emit(); res({ user: { uid: u } }); } })); },
    signOut: async () => { log.push(`out:${user}`); user = null; emit(); } };
  return { loadSdk: async () => ({ initializeApp: () => ({}), authMod }), log, held, who: () => user,
    release: async (u) => { await settle(); const i = held.findIndex((h) => h.u === u); assert.ok(i >= 0, `premise: ${u}'s sign-in reached the SDK`); held.splice(i, 1)[0].go(); await settle(); } };
}
test('C1: Ana\'s sheet closes mid-sign-in, Bob signs in — the transitions run ONE at a time in call order; Ana\'s is compensated (scoped to her uid) INSIDE her slot, before Bob\'s starts; the browser ends as Bob', async () => {
  const G = gatedSdk(); const fb = createFirebaseAuth({ config: CFG, loadSdk: G.loadSdk });
  let ana = true;
  const pa = fb.signInWithCustomToken('ct:ana', { live: () => ana });
  await settle(); ana = false;   // Ana closes her sheet while her call is in flight
  const pb = fb.signInWithCustomToken('ct:bob', { live: () => true });
  await settle();
  assert.deepEqual(G.log, ['in:ana'], '🔴 C1-QUEUE: Bob\'s sign-in reached the SDK while Ana\'s was still running');
  await G.release('ana'); await G.release('bob');
  assert.equal(await pa, null, 'a compensated attempt answers no user');
  assert.equal(await pb, 'bob');
  assert.deepEqual(G.log, ['in:ana', 'done:ana', 'out:ana', 'in:bob', 'done:bob'], '🔴 C1-COMPENSATE: Ana\'s scoped sign-out did not run inside her slot, before Bob\'s sign-in');
  assert.equal(G.who(), 'bob', '🔴 C1: the browser does not end as Bob');
});
test('C1: an attempt closed BEFORE its turn never reaches the SDK; a sign-out queued behind a sign-in runs after it; signOutIf signs out only its own uid', async () => {
  const G = gatedSdk(); const fb = createFirebaseAuth({ config: CFG, loadSdk: G.loadSdk });
  let bob = true;
  const pa = fb.signInWithCustomToken('ct:ana', { live: () => true });
  const pb = fb.signInWithCustomToken('ct:bob', { live: () => bob });
  await settle(); bob = false;
  await G.release('ana'); await settle();
  assert.equal(await pb, null, 'skipped');
  assert.deepEqual(G.log, ['in:ana', 'done:ana'], '🔴 C1-SKIP: an attempt closed before its turn reached the SDK');
  assert.equal(await pa, 'ana');
  const pc = fb.signInWithCustomToken('ct:cleo', { live: () => true });
  const po = fb.signOut();
  await settle();
  assert.deepEqual(G.log.slice(2), ['in:cleo'], '🔴 C1-ORDER: a sign-out queued behind a sign-in ran before it');
  await G.release('cleo'); await po; await pc;
  assert.deepEqual(G.log.slice(2), ['in:cleo', 'done:cleo', 'out:cleo'], 'the sign-out ran after the sign-in');
  const pd = fb.signInWithCustomToken('ct:dan', { live: () => true }); await G.release('dan'); await pd;
  await fb.signOutIf('ana');
  assert.equal(G.who(), 'dan', '🔴 C1-SCOPED: signOutIf signed out another user');
  await fb.signOutIf('dan');
  assert.equal(G.who(), null, 'signOutIf signs out its own uid');
});

// ── the signup sheet (capp-signup.js) against fakes of the transport + the auth adapter, rendered in jsdom ──
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = join(HERE, '..');
const { JSDOM } = createRequire(join(ROOT, 'xpizza-functions/x.js'))('jsdom');
const { createSignup, COPY } = require('./capp-signup.js');
const { createSignupApi } = require('./capp-signup-api.js');

function fakeApi(o = {}) {
  const calls = [];
  const rec = (n, r) => async (a) => { calls.push([n, a]); const v = typeof r === 'function' ? r(a) : r; return v; };
  return { calls, of: (n) => calls.filter((c) => c[0] === n).map((c) => c[1]),
    config: rec('config', o.config || { ok: true, termsUrl: 'https://legal.test/t', privacyUrl: 'https://legal.test/p', legalReady: true, googleEnabled: false, googleClientId: null }),
    requestOtp: rec('requestOtp', { ok: true, cooldown: 30 }),
    verifyOtp: rec('verifyOtp', o.verify || { ok: true, token: 'ct:u_new', isNew: true, name: null, completion: 'needed', profile: null }),
    googleStart: rec('googleStart', o.googleStart || { ok: false, reason: 'google_unconfigured' }),
    googleSignIn: rec('googleSignIn', o.googleSignIn || { ok: false, reason: 'bad_token' }),
    completeProfile: rec('completeProfile', o.complete || { ok: true }) };
}
// the REAL adapter (capp-auth-firebase.js: its C1 queue, its scoped compensation) over a fake SDK — never a hand-built adapter double,
// which would be laxer than production (it had no queue and an unscoped sign-out)
function fakeAuth() {
  const calls = { ct: [], out: 0 }; let uid = null, hold = null;
  const auth = { get currentUser() { return uid ? { uid, getIdToken: async () => `id:${uid}` } : null; } };
  const authMod = { browserLocalPersistence: 'LOCAL', getAuth: () => auth, setPersistence: async () => {}, onAuthStateChanged: () => () => {},
    signInWithCustomToken: async (a, t) => { const h = hold; hold = null; if (h) await h(); calls.ct.push(t); uid = t.replace(/^ct:/, ''); return { user: { uid } }; },
    signOut: async () => { calls.out++; uid = null; } };
  const fb = createFirebaseAuth({ config: CFG, loadSdk: async () => ({ initializeApp: () => ({}), authMod }) });
  Object.defineProperty(fb, 'uid', { get: () => uid });
  return Object.assign(fb, { calls, holdNext: (h) => { hold = h; } });
}
function sheet(o = {}) {
  const w = new JSDOM('<!doctype html><body><div id="h"></div></body>', { pretendToBeVisual: true }).window;
  const host = w.document.getElementById('h'); const api = fakeApi(o); const auth = fakeAuth(); const events = [];
  if (o.holdSignIn) auth.holdNext(() => new Promise((r) => { o.holdSignIn.release = r; }));   // the SDK's sign-in waits for the cell
  // the host's owned accessor as production's (Codex #197): a token only for the user the SDK holds — another uid ⇒ none
  const su = createSignup({ doc: w.document, host, api, auth, memberToken: async (u) => (auth.uid && auth.uid === u ? `id:${u}` : null), google: o.google || null, ...(o.intl ? { intlPhone: true, CappPhone: require('./capp-phone.js') } : {}), timers: o.timers || { setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {} }, ...(o.now ? { now: o.now } : {}), onEvent: (n, d) => events.push([n, d]) });
  const q = (s) => host.querySelector(s), qa = (s) => [...host.querySelectorAll(s)];
  const txt = (s) => { const el = q(s); return el ? el.textContent.replace(/\s+/g, ' ').trim() : null; };
  const click = async (s) => { const el = q(s); assert.ok(el, `premise: ${s}`); assert.ok(!el.disabled, `premise: ${s} enabled`); el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await settle(); };
  const type = async (s, v) => { const el = q(s); assert.ok(el, `premise: ${s}`); el.value = v; el.dispatchEvent(new w.Event('input', { bubbles: true })); await settle(); };
  const code = async (c) => { const el = q('[data-su-otp="0"]'); el.value = c; el.dispatchEvent(new w.Event('input', { bubbles: true })); await settle(); };
  const check = async (id) => { const el = q('#' + id); el.checked = true; el.dispatchEvent(new w.Event('change', { bubbles: true })); await settle(); };
  return { w, host, su, api, auth, events, q, qa, txt, click, type, code, check };
}

test('G6 sheet — a NEW phone account: phone → code → email → name + Términos → «¡Perfil creado!» → «Listo» = signed-in (the transport\'s calls, in order)', async () => {
  const b = sheet(); b.su.open({ ctx: 'checkout' }); await settle();
  assert.equal(b.txt('.sg .h1'), 'Entrá a tu cuenta'); assert.equal(b.txt('.sg .bm'), 'Sherpa');
  assert.ok(b.q('[data-su="phone-go"]').disabled, 'disabled until 8 digits');
  assert.equal(b.q('[data-su="google"]'), null, 'Google off in the config ⇒ no button'); assert.equal(b.qa('.sg button').some((x) => /correo/i.test(x.textContent)), false, '«Continuar con correo» is G6b (not drawn)');
  assert.equal(b.txt('[data-su="guest"]'), 'Prefiero seguir como invitado');
  await b.type('#su-phone', '9999 0000'); assert.equal(b.q('#su-phone').value, '9999-0000');
  await b.click('[data-su="phone-go"]');
  assert.deepEqual(b.api.of('requestOtp'), [{ phone: '+50499990000' }]);
  assert.equal(b.txt('.sg .h1'), 'Ingresá el código'); assert.match(b.txt('.sg .sub'), /\+504 9999-0000/);
  assert.match(b.txt('[data-su-left]'), /^Reenviar en 0:(29|30)$/, 'the prototype\'s countdown');
  await b.code('482913'); await b.click('[data-su="verify"]');
  assert.deepEqual(b.api.of('verifyOtp'), [{ phone: '+50499990000', code: '482913' }]); assert.deepEqual(b.auth.calls.ct, ['ct:u_new']);
  assert.equal(b.txt('.sg .h1'), 'Tu correo');
  await b.type('#su-email', 'ana@'); assert.deepEqual(b.qa('.chip').map((c) => c.textContent), ['ana@gmail.com', 'ana@hotmail.com', 'ana@yahoo.com']);
  assert.ok(b.q('[data-su="email-go"]').disabled);
  await b.click('.chip[data-v="ana@gmail.com"]'); await b.click('[data-su="email-go"]');
  assert.equal(b.txt('.sg .h1'), '¿Cómo te llamás?');
  assert.deepEqual(b.qa('.checks a').map((a) => a.getAttribute('href')), ['https://legal.test/t', 'https://legal.test/p']);
  await b.type('#su-name', 'Ana Pérez'); assert.ok(b.q('[data-su="save"]').disabled, '🔴 Términos are required');
  await b.check('su-terms'); await b.click('[data-su="save"]');
  assert.deepEqual(b.api.of('completeProfile'), [{ idToken: 'id:u_new', email: 'ana@gmail.com', name: 'Ana Pérez', promos: false }]);
  assert.equal(b.txt('.sg .h1'), '¡Perfil creado!');
  await b.click('[data-su="finish"]');
  assert.deepEqual(b.events, [['signed-in', { uid: 'u_new', name: 'Ana Pérez', phone: '+50499990000', email: 'ana@gmail.com', isNew: true, promos: false }], ['done', {}]]);
  assert.equal(b.host.innerHTML, '', 'closed'); assert.equal(b.auth.calls.out, 0, 'a completed account stays signed in');
});
test('G6 sheet — an EXISTING complete account: «¡Hola de nuevo, Ana!» (no completion panes); ✕ on that pane = «Listo» (the member is applied)', async () => {
  const b = sheet({ verify: { ok: true, token: 'ct:u_ana', isNew: false, name: 'Ana Pérez', completion: 'complete', profile: { name: 'Ana Pérez', email: 'ana@gmail.com' } } });
  b.su.open({ prefill: '+50499990000' }); await settle();
  assert.equal(b.q('#su-phone').value, '9999-0000', '«Entrá de nuevo»: the device marker pre-fills the phone');
  await b.click('[data-su="phone-go"]'); await b.code('111111'); await b.click('[data-su="verify"]');
  assert.equal(b.txt('.sg .h1'), '¡Hola de nuevo, Ana!'); assert.equal(b.api.of('completeProfile').length, 0);
  assert.ok(b.txt('.sg .sub').endsWith('Tus pedidos siguen aquí.') && !/ecompensa/.test(b.txt('.sg .sub')), `🔴 V5-WELCOME: the welcome promises rewards (${b.txt('.sg .sub')})`);   // V-5: no general promise
  await b.click('[data-su="close"]');
  assert.deepEqual(b.events, [['signed-in', { uid: 'u_ana', name: 'Ana Pérez', phone: '+50499990000', email: 'ana@gmail.com', isNew: false }], ['done', {}]], '🔴 ✕ on the done pane still signs the member in');
});
test('G6 sheet — code errors: the approved lines (wrong / expired / too many with minutes) and the forms\' generic line; the boxes clear', async () => {
  for (const [r, line] of [[{ ok: false, reason: 'code_wrong' }, COPY.codeErr.code_wrong], [{ ok: false, reason: 'code_expired' }, COPY.codeErr.code_expired],
    [{ ok: false, reason: 'too_many_attempts', retryInS: 540 }, 'Demasiados intentos. Probá de nuevo en 9 min.'], [{ ok: false, reason: 'offline' }, 'Código incorrecto o vencido']]) {
    const b = sheet({ verify: r }); b.su.open({}); await settle();
    await b.type('#su-phone', '99990000'); await b.click('[data-su="phone-go"]'); await b.code('123456'); await b.click('[data-su="verify"]');
    assert.equal(b.txt('.inline.err'), line, `${r.reason}`); assert.equal(b.qa('[data-su-otp]').every((x) => x.value === ''), true);
    assert.equal(b.auth.calls.ct.length, 0, 'never signed in');
  }
});
test('G6 sheet — closing MID-completion signs out (never a member without the Términos); a late verify after a close lands nothing; member-only ⇒ no guest link', async () => {
  const b = sheet(); b.su.open({}); await settle();
  await b.type('#su-phone', '99990000'); await b.click('[data-su="phone-go"]'); await b.code('123456'); await b.click('[data-su="verify"]');
  assert.equal(b.txt('.sg .h1'), 'Tu correo', 'premise: signed in, completion needed');
  await b.click('[data-su="close"]');
  assert.equal(b.auth.calls.out, 1, '🔴 the sign-in is undone'); assert.deepEqual(b.events, [['closed', {}]]);
  let release; const late = sheet({ verify: () => new Promise((r) => { release = r; }) });
  late.su.open({}); await settle(); await late.type('#su-phone', '99990000'); await late.click('[data-su="phone-go"]'); await late.code('123456');
  late.q('[data-su="verify"]').dispatchEvent(new late.w.MouseEvent('click', { bubbles: true })); await settle();
  await late.click('[data-su="close"]'); release({ ok: true, token: 'ct:u_late', isNew: true, completion: 'needed' }); await settle();
  assert.deepEqual(late.auth.calls.ct, [], '🔴 a verify answering after the close never signs in'); assert.equal(late.host.innerHTML, '');
  const g = sheet(); g.su.open({ ctx: 'checkout', memberOnly: true }); await settle();
  assert.equal(g.q('[data-su="guest"]'), null, 'a member-only gate has no guest path');
  const g2 = sheet(); g2.su.open({ ctx: 'checkout' }); await settle(); await g2.click('[data-su="guest"]');
  assert.deepEqual(g2.events, [['guest', {}]]);
});

test('G6 transport — `context:\'platform\'` on every call (never a restaurant id); the member token header; reasons pass through; a hang is bounded ⇒ offline', async () => {
  const sent = []; let hang = false;
  const fetch = async (u, i) => { sent.push({ u, i }); if (hang) return new Promise(() => {});
    const ep = u.split('?')[0].split('/').pop();
    const j = ep === 'getSignupConfig' ? { ok: true, terms_url: 't', privacy_url: 'p', legal_ready: true, google_enabled: true, google_client_id: 'gid' }
      : ep === 'verifyOtp' ? { ok: false, reason: 'too_many_attempts', retry_in_s: 540 } : { ok: true, cooldown: 30 };
    return { status: 200, json: async () => j }; };
  const EP = Object.fromEntries(['requestOtp', 'verifyOtp', 'getSignupConfig', 'googleStart', 'googleSignIn', 'completeProfile', 'redeemSignupGrant'].map((k) => [k, `https://fn.test/${k}`]));
  const api = createSignupApi({ endpoints: EP, fetch, timeoutMs: 20 });
  assert.deepEqual(await api.config(), { ok: true, termsUrl: 't', privacyUrl: 'p', legalReady: true, googleEnabled: true, googleClientId: 'gid' });
  assert.equal(sent[0].u, 'https://fn.test/getSignupConfig?context=platform'); assert.equal(sent[0].i.method, 'GET');
  await api.requestOtp({ phone: '+50499990000' });
  assert.deepEqual(JSON.parse(sent[1].i.body), { phone: '+50499990000', context: 'platform' }, '🔴 the platform wire: requestOtp');
  assert.deepEqual(await api.verifyOtp({ phone: '+50499990000', code: '1' }), { ok: false, reason: 'too_many_attempts', retryInS: 540 });
  await api.completeProfile({ idToken: 'id:u1', email: 'a@b.co', name: 'Ana', promos: true });
  assert.equal(sent[3].i.headers['x-firebase-id-token'], 'id:u1', '🔴 completeProfile carries the member token');
  assert.deepEqual(JSON.parse(sent[3].i.body), { context: 'platform', email: 'a@b.co', accept_terms: true, promos: true, name: 'Ana' });
  for (const s of sent) assert.equal(/restaurant_id/.test(String(s.i.body || '') + s.u), false, '🔴 never a restaurant id');
  hang = true;
  assert.deepEqual(await api.requestOtp({ phone: '+50499990000' }), { ok: false, reason: 'offline' }, 'bounded');
});
test('G6 sheet — a custom-token sign-in that lands AFTER the close is undone (signed out); nothing is emitted for it', async () => {
  const hold = {}; const b = sheet({ holdSignIn: hold }); b.su.open({}); await settle();
  await b.type('#su-phone', '99990000'); await b.click('[data-su="phone-go"]'); await b.code('123456');
  b.q('[data-su="verify"]').dispatchEvent(new b.w.MouseEvent('click', { bubbles: true })); await settle();
  assert.equal(typeof hold.release, 'function', 'premise: the sign-in is in flight');
  await b.click('[data-su="close"]'); hold.release(); await settle();
  assert.equal(b.auth.uid, null, '🔴 a mint for a closed sheet is signed out'); assert.equal(b.auth.calls.out, 1);
  assert.deepEqual(b.events, [['closed', {}]]);
});
test('G6 sheet — «Prefiero seguir como invitado» only where a checkout is behind the sheet (advisor 2026-10-27, the prototype): never from Cuenta', async () => {
  for (const ctx of ['checkout', 'checkout-returning', 'code', 'refusal']) {
    const b = sheet(); b.su.open({ ctx }); await settle();
    assert.equal(b.txt('[data-su="guest"]'), 'Prefiero seguir como invitado', `shown for ${ctx}`);
  }
  for (const ctx of ['account', 'reauth', 'schedule', null]) {
    const b = sheet(); b.su.open({ ctx }); await settle();
    assert.equal(b.q('[data-su="guest"]'), null, `🔴 no guest link for ${ctx}`);
  }
});
test('Codex G6 r1 #4 — A verified, Back ×2, then B: nothing of A (name / email / consent) reaches B\'s panes or B\'s profile', async () => {
  const A = { ok: true, token: 'ct:u_a', isNew: false, name: 'Ana Pérez', completion: 'complete', profile: { name: 'Ana Pérez', email: 'ana@gmail.com' } };
  const B = { ok: true, token: 'ct:u_b', isNew: true, name: null, completion: 'needed', profile: null };
  const seq = [A, B]; const b = sheet({ verify: () => seq.shift() }); b.su.open({ ctx: 'checkout' }); await settle();
  await b.type('#su-phone', '99990000'); await b.click('[data-su="phone-go"]'); await b.code('111111'); await b.click('[data-su="verify"]');
  assert.equal(b.txt('.sg .h1'), '¡Hola de nuevo, Ana!', 'premise: A');
  await b.click('[data-su="back"]'); await b.click('[data-su="back"]');
  assert.equal(b.txt('.sg .h1'), 'Entrá a tu cuenta', 'premise: back on the phone pane');
  await b.type('#su-phone', '88880000'); await b.click('[data-su="phone-go"]'); await b.code('222222'); await b.click('[data-su="verify"]');
  assert.equal(b.txt('.sg .h1'), 'Tu correo');
  assert.equal(b.q('#su-email').value, '', '🔴 B never inherits A\'s email');
  await b.type('#su-email', 'beto@correo.com'); await b.click('[data-su="email-go"]');
  assert.equal(b.q('#su-name').value, '', '🔴 B never inherits A\'s name');
  assert.equal(b.q('#su-terms').checked, false, 'nor A\'s consent');
  await b.type('#su-name', 'Beto'); await b.check('su-terms'); await b.click('[data-su="save"]'); await b.click('[data-su="finish"]');
  assert.deepEqual(b.api.of('completeProfile'), [{ idToken: 'id:u_b', email: 'beto@correo.com', name: 'Beto', promos: false }]);
  assert.deepEqual(b.events.filter((e) => e[0] === 'signed-in'), [['signed-in', { uid: 'u_b', name: 'Beto', phone: '+50488880000', email: 'beto@correo.com', isNew: true, promos: false }]], 'B\'s profile only');
});
test('Codex G6 r3 — a COMPLETE account leaves the sheet as «Listo» by any exit: done → Back → ✕ (phone and Google), the profile saved → Back → ✕; an incomplete one is still undone', async () => {
  const A = { ok: true, token: 'ct:u_a', isNew: false, name: 'Ana Pérez', completion: 'complete', profile: { name: 'Ana Pérez', email: 'ana@gmail.com' } };
  const b = sheet({ verify: A }); b.su.open({ ctx: 'checkout' }); await settle();
  await b.type('#su-phone', '99990000'); await b.click('[data-su="phone-go"]'); await b.code('111111'); await b.click('[data-su="verify"]');
  assert.equal(b.txt('.sg .h1'), '¡Hola de nuevo, Ana!', 'premise');
  await b.click('[data-su="back"]'); await b.click('[data-su="back"]'); await b.type('#su-phone', '88887777');   // the field edited, never verified
  await b.click('[data-su="close"]');
  assert.deepEqual(b.events, [['signed-in', { uid: 'u_a', name: 'Ana Pérez', phone: '+50499990000', email: 'ana@gmail.com', isNew: false }], ['done', {}]], '🔴 a complete account\'s exit = «Listo» (with the VERIFIED number)');
  assert.equal(b.auth.calls.out, 0, 'never signed out');
  // the host's teardown (navigation / back gesture) follows the same rule
  const t = sheet({ verify: A }); t.su.open({ ctx: 'checkout' }); await settle();
  await t.type('#su-phone', '99990000'); await t.click('[data-su="phone-go"]'); await t.code('111111'); await t.click('[data-su="verify"]'); await t.click('[data-su="back"]');
  t.su.close(); await settle();
  assert.equal(t.events[0][0], 'signed-in', 'a teardown of a complete account = «Listo»');
  // Google, linked to a complete account
  const g = sheet({ config: { ok: true, termsUrl: null, privacyUrl: null, legalReady: true, googleEnabled: true, googleClientId: 'gid' },
    googleStart: { ok: true, nonce: 'n1' }, googleSignIn: { ok: true, linked: true, token: 'ct:u_g', isNew: false, name: 'Gabi', completion: 'complete', profile: { name: 'Gabi', email: 'gabi@gmail.com' } },
    google: { getIdToken: async () => 'gid-token' } });
  g.su.open({ ctx: 'checkout' }); await settle(); await g.click('[data-su="google"]'); await settle();
  assert.equal(g.txt('.sg .h1'), '¡Hola de nuevo, Gabi!', 'premise: Google, complete');
  await g.click('[data-su="back"]'); await g.click('[data-su="close"]');
  assert.equal(g.events[0][0], 'signed-in'); assert.equal(g.events[0][1].uid, 'u_g', '🔴 Google: the same rule');
  // a NEW account whose profile was saved: complete from there on
  const n = sheet(); n.su.open({ ctx: 'checkout' }); await settle();
  await n.type('#su-phone', '99990000'); await n.click('[data-su="phone-go"]'); await n.code('123456'); await n.click('[data-su="verify"]');
  await n.type('#su-email', 'ana@gmail.com'); await n.click('[data-su="email-go"]'); await n.type('#su-name', 'Ana'); await n.check('su-terms'); await n.click('[data-su="save"]');
  assert.equal(n.txt('.sg .h1'), '¡Perfil creado!'); await n.click('[data-su="back"]'); await n.click('[data-su="close"]');
  assert.equal(n.events[0][0], 'signed-in', 'saved ⇒ complete ⇒ «Listo»'); assert.equal(n.auth.calls.out, 0);
  // INCOMPLETE → Back → ✕ ⇒ undone (unchanged)
  const i = sheet(); i.su.open({ ctx: 'checkout' }); await settle();
  await i.type('#su-phone', '99990000'); await i.click('[data-su="phone-go"]'); await i.code('123456'); await i.click('[data-su="verify"]');
  await i.click('[data-su="back"]'); await i.click('[data-su="close"]');
  assert.deepEqual(i.events, [['closed', {}]]); assert.equal(i.auth.calls.out, 1, '🔴 an incomplete sign-in is still undone');
  // a guest choice after a complete sign-in: the customer declined — that session is undone, no member
  const q = sheet({ verify: A }); q.su.open({ ctx: 'checkout' }); await settle();
  await q.type('#su-phone', '99990000'); await q.click('[data-su="phone-go"]'); await q.code('111111'); await q.click('[data-su="verify"]');
  await q.click('[data-su="back"]'); await q.click('[data-su="back"]'); await q.click('[data-su="guest"]');
  assert.deepEqual(q.events, [['guest', {}]]); assert.equal(q.auth.calls.out, 1);
});
test('Codex G6 r4 — ONE finalization: «Listo» then the host\'s close ×2 ⇒ exactly one signed-in; a guest exit after a sign-in is final (no signed-in after the sign-out)', async () => {
  const A = { ok: true, token: 'ct:u_a', isNew: false, name: 'Ana Pérez', completion: 'complete', profile: { name: 'Ana Pérez', email: 'ana@gmail.com' } };
  const b = sheet({ verify: A }); b.su.open({ ctx: 'checkout' }); await settle();
  await b.type('#su-phone', '99990000'); await b.click('[data-su="phone-go"]'); await b.code('111111'); await b.click('[data-su="verify"]');
  await b.click('[data-su="finish"]'); b.su.close(); b.su.close(); await settle();
  assert.deepEqual(b.events.map((e) => e[0]), ['signed-in', 'done'], '🔴 finalized once: a later close never re-finishes');
  const g = sheet({ verify: A }); g.su.open({ ctx: 'checkout' }); await settle();
  await g.type('#su-phone', '99990000'); await g.click('[data-su="phone-go"]'); await g.code('111111'); await g.click('[data-su="verify"]');
  await g.click('[data-su="back"]'); await g.click('[data-su="back"]'); await g.click('[data-su="guest"]'); g.su.close(); await settle();
  assert.deepEqual(g.events.map((e) => e[0]), ['guest'], '🔴 no signed-in after the guest exit (its sign-out stands)'); assert.equal(g.auth.calls.out, 1);
  // a re-open is a fresh sheet again (the latch belongs to one opening)
  g.su.open({ ctx: 'checkout' }); await settle(); assert.equal(g.txt('.sg .h1'), 'Entrá a tu cuenta');
});
test('S4 frame G = B (only with the host\'s scheduleGate, i.e. schedulingLive): the drawn sheet, ONLY the subtitle «Para programar tu pedido necesitás una cuenta.», the guest exit kept; without it, G6 as before', async () => {
  const g = sheet(); g.su.open({ ctx: 'schedule', scheduleGate: true }); await settle();
  assert.equal(g.txt('.sg .h1'), 'Entrá a tu cuenta'); assert.equal(g.txt('.sg .sub'), 'Para programar tu pedido necesitás una cuenta.', '🔴 G = B');
  assert.equal(g.txt('[data-su="guest"]'), 'Prefiero seguir como invitado', '🔴 the guest exit kept (the order stays ASAP)');
  await g.click('[data-su="guest"]'); assert.deepEqual(g.events, [['guest', {}]]);
  const o = sheet(); o.su.open({ ctx: 'schedule', memberOnly: true }); await settle();
  assert.equal(o.txt('.sg .sub'), 'Guardá tus datos y pedí más rápido la próxima vez.'); assert.equal(o.q('[data-su="guest"]'), null, 'G6 unchanged without the gate');
});

// ── the sign-in sheet's country picker (MOCKUP-capp-member-cuenta-APPROVED-2026-10-27 part B, option (b)) — under runtime.intlPhone ──
test('Part B (b): under intlPhone the .cc is a BUTTON; the country list is a PANE inside the sheet (← Atrás back to the phone); the approved rows, Honduras checked', async () => {
  const b = sheet({ intl: true }); b.su.open({ ctx: 'account' }); await settle();
  const cc = b.q('.phonerow button.cc');
  assert.ok(cc, '🔴 SP-cc: the .cc is a button'); assert.equal(cc.textContent.trim(), '+504'); assert.equal(cc.getAttribute('aria-label'), 'País del número: Honduras +504'); assert.ok(cc.querySelector('svg'));
  await b.click('.phonerow button.cc');
  assert.equal(b.txt('.sg .h1'), 'País del número', '🔴 SP-pane: the country list is a pane of THIS sheet');
  assert.equal(b.txt('.sg .sub'), 'Solo cambia el código de tu WhatsApp. Entregamos únicamente en Honduras.');
  // PLAN-capp-picker-served-countries r1: the rows = the SERVER's countries (xpizza-functions/phone-countries.js), in the picker's order
  const SRV = require('../xpizza-functions/phone-countries.js').COUNTRIES.map((c) => c.cc);
  const rows = b.qa('.sg .clist .crow').map((r) => r.dataset.cc);
  assert.deepEqual(new Set(rows), new Set(SRV), '🔴 PS-su: the sign-in pane offers exactly the server\'s countries');
  assert.equal(rows.length, SRV.length); assert.ok(!rows.includes('507') && !rows.includes('501'), '🔴 PS-su: no Panamá, no Belice');
  assert.deepEqual([b.txt('.crow.on .nm'), b.txt('.crow.on .code')], ['Honduras', '+504']); assert.ok(b.q('.crow.on svg'));
  assert.ok(b.q('[data-su="back"]'), 'the sheet\'s own ← Atrás'); assert.equal(b.w.document.querySelectorAll('.sheet').length, 1, 'never a second sheet');
  await b.click('[data-su="back"]');
  assert.equal(b.txt('.sg .h1'), 'Entrá a tu cuenta', 'Atrás ⇒ the phone pane');
});
test('Part B (b): picking a country returns to the phone pane with its code, its length and format; E.164 on the wire (request, verify, the signed-in phone)', async () => {
  const b = sheet({ intl: true, verify: { ok: true, token: 'ct:u_us', isNew: false, name: 'Ann', completion: 'complete', profile: { name: 'Ann', email: 'a@b.co' } } }); b.su.open({ ctx: 'account' }); await settle();
  await b.click('.phonerow button.cc'); await b.click('.crow[data-cc="1"]');
  assert.equal(b.txt('.sg .h1'), 'Entrá a tu cuenta', '🔴 SP-pick: back on the phone pane');
  assert.equal(b.q('.phonerow button.cc').textContent.trim(), '+1', '🔴 SP-pick: the chosen code'); assert.equal(b.q('#su-phone').getAttribute('placeholder'), '(555) 123-4567');
  await b.type('#su-phone', '30555512349'); assert.equal(b.q('#su-phone').value, '(305) 555-1234', '🔴 SP-len: the country\'s length and format');
  await b.click('[data-su="phone-go"]');
  assert.deepEqual(b.api.of('requestOtp'), [{ phone: '+13055551234' }], '🔴 SP-wire: E.164 of the chosen country');
  assert.match(b.txt('.sg .sub'), /\+1 \(305\) 555-1234/);
  await b.code('482913'); await b.click('[data-su="verify"]');
  assert.deepEqual(b.api.of('verifyOtp'), [{ phone: '+13055551234', code: '482913' }]);
  await b.click('[data-su="finish"]');
  assert.equal(b.events.find((e) => e[0] === 'signed-in')[1].phone, '+13055551234');
});
test('Part B (b): a device marker\'s full E.164 pre-fills ITS country; without intlPhone the sheet keeps the «+504» span and the 8-digit field, byte for byte', async () => {
  const b = sheet({ intl: true }); b.su.open({ ctx: 'checkout-returning', prefill: '+13055551234' }); await settle();
  assert.equal(b.q('.phonerow button.cc').textContent.trim(), '+1', '🔴 SP-prefill: the marker\'s country'); assert.equal(b.q('#su-phone').value, '(305) 555-1234');
  const off = sheet(); off.su.open({ ctx: 'account' }); await settle();
  assert.equal(off.q('.phonerow button.cc'), null); assert.equal(off.q('.phonerow span.cc').textContent, '+504');
});

// Codex G7 r1 #6 / r2: EVERY transport call site, PARSED (acorn — a regex is bypassed by `call ('…')`): each use of the transport's
// `call` (or any alias of it) must be a direct call whose first argument is E.<a listed key> or a template that begins with exactly
// one; a literal URL, a computed E[...], an unlisted key, an alias call or any other use of `call` (passed, .call/.apply) is a violation.
const acorn = createRequire(join(ROOT, 'xpizza-functions/x.js'))('acorn');
function endpointViolations(src, listed) {
  const ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script' });
  const kids = (n) => Object.values(n).flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v) => v && typeof v.type === 'string');
  const all = []; (function walk(n, parent, key) { all.push({ n, parent, key }); for (const [k, v] of Object.entries(n)) for (const c of (Array.isArray(v) ? v : [v])) if (c && typeof c.type === 'string') walk(c, n, k); })(ast, null, null);
  const names = new Set(['call']);   // the transport's function and every alias bound to it, transitively
  for (let grew = true; grew;) { grew = false; for (const { n } of all) if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init && n.init.type === 'Identifier' && names.has(n.init.name) && !names.has(n.id.name)) { names.add(n.id.name); grew = true; } }
  const isE = (x) => x && x.type === 'MemberExpression' && x.object.type === 'Identifier' && x.object.name === 'E';
  const keyOf = (a) => (a && isE(a) && !a.computed && a.property.type === 'Identifier' ? a.property.name
    : a && a.type === 'TemplateLiteral' && a.quasis[0].value.cooked === '' && a.expressions.length && isE(a.expressions[0]) && !a.expressions[0].computed ? a.expressions[0].property.name : null);
  const bad = [], called = new Set();
  for (const { n, parent, key } of all) {
    if (isE(n) && n.computed) bad.push('computed E[...]');
    if (isE(n) && !n.computed && !listed.includes(n.property.name)) bad.push('unlisted E.' + n.property.name);
    if (n.type !== 'Identifier' || !names.has(n.name)) continue;
    if (parent && parent.type === 'FunctionDeclaration' && key === 'id') continue;                        // async function call(…)
    if (parent && parent.type === 'VariableDeclarator') continue;                                        // an alias binding (its uses are checked)
    if (parent && parent.type === 'CallExpression' && key === 'callee') {
      const k = keyOf(parent.arguments[0]);
      if (k === null) bad.push('call(' + src.slice(parent.arguments[0] ? parent.arguments[0].start : parent.start, (parent.arguments[0] || parent).end).slice(0, 40) + ')');
      else if (listed.includes(k)) called.add(k);
      continue;
    }
    bad.push('other use of ' + n.name);                                                                  // passed as a value, .call / .apply, …
  }
  for (const k of listed) if (!called.has(k)) bad.push('never called: ' + k);
  return bad;
}
test('runtime.signup endpoints: ENDPOINTS is the ONE source — every transport call site sends to an E.<listed key>, every key is called (G7 setPromos included); bypasses FAIL the guard', async () => {
  const { ENDPOINTS, createSignupApi } = require('./capp-signup-api.js');
  const src = readFileSync(join(HERE, 'capp-signup-api.js'), 'utf8');
  assert.deepEqual(endpointViolations(src, ENDPOINTS), [], '🔴 SU-endpoints: every call site uses a listed endpoint');
  assert.ok(ENDPOINTS.includes('setPromos'));
  // negative controls: the guard SEES a bypass (a literal URL, a computed key, an unlisted key)
  const inject = (line) => src.replace('return {\n      CONTEXT,', `async function bypass() { return ${line}; }\n    return {\n      CONTEXT,`);
  assert.notEqual(inject('x'), src, 'premise: the injection point exists');
  assert.ok(endpointViolations(inject("call('https://outside.test')"), ENDPOINTS).length > 0, 'control: a literal URL fails the guard');
  assert.ok(endpointViolations(inject("call(E['unlisted'])"), ENDPOINTS).length > 0, 'control: a computed key fails the guard');
  assert.ok(endpointViolations(inject('call(E.unlisted)'), ENDPOINTS).length > 0, 'control: an unlisted key fails the guard');
  assert.ok(endpointViolations(inject("call ('https://outside.test')"), ENDPOINTS).length > 0, '🔴 SU-endpoints control: the SPACED literal form fails the guard');
  assert.ok(endpointViolations(inject("call(E[ENDPOINTS[0]])"), ENDPOINTS).length > 0, 'control: a computed member fails the guard');
  assert.ok(endpointViolations(inject("(() => { const c = call; return c('https://outside.test'); })()"), ENDPOINTS).length > 0, '🔴 SU-endpoints control: an ALIASED call fails the guard');
  assert.ok(endpointViolations(inject("call.call(null, 'https://outside.test')"), ENDPOINTS).length > 0, 'control: call.call fails the guard');
  // runtime: every method, driven against a recording fetch, requests ONLY the listed endpoints
  const seen = [], EP = Object.fromEntries(ENDPOINTS.map((k) => [k, 'https://ep.test/' + k]));
  const a = createSignupApi({ endpoints: EP, fetch: async (u) => { seen.push(String(u).split('?')[0]); return { status: 200, json: async () => ({ ok: true }) }; } });
  await a.config(); await a.requestOtp({ phone: '+50496123344' }); await a.verifyOtp({ phone: '+50496123344', code: '123456' }); await a.googleStart({ sessionId: 's' });
  await a.googleSignIn({ sessionId: 's', idToken: 't' }); await a.completeProfile({ idToken: 't', email: 'a@b.test', name: 'A', promos: true }); await a.setPromos({ idToken: 't', value: true });
  await a.redeemSignupGrant({ grant: 'g', email: 'a@b.test', name: 'A', promos: false, asGuest: true });
  await a.getMyOrders({ idToken: 't', limit: 20 });   // «Pedidos» (NOTE-getMyOrders): the member's history read
  await a.getMyRating({ idToken: 't', orderId: 'XPZ-1234' }); await a.rateOrder({ idToken: 't', orderId: 'XPZ-1234', fields: { store: 5 } });   // C-2
  await a.getMyProfile({ idToken: 't' }); await a.useMyAddress({ idToken: 't', id: 'a_abcdef', expected_rev: 0, expected_default: null });   // C-DIR-1 (3a S-ADDR-1 / S-ADDR-2; r3: the selection CAS)
  await a.deleteMyAddress({ idToken: 't', id: 'a_abcdef', expected_rev: 0, expected_default: null }); await a.editMyAddress({ idToken: 't', id: 'a_abcdef', fields: { label: 'Casa' }, expected_rev: 0, expected_default: null });   // V-10
  await a.getMyFavorites({ idToken: 't' }); await a.setFavorite({ idToken: 't', rid: 'x_pizza', on: true });   // C-1b
  await a.pushRegister({ idToken: 't', token: 'fcm_t', platform: 'ios', app_build: '1', install_id: 'install-census-0001', pedidos: true, promociones: false }); await a.pushUnregister({ idToken: 't', token: 'fcm_t' });   // PLAN-capp-push §6b
  await a.pushSetPrefs({ idToken: 't', pedidos: true, promociones: false, expected_rev: 0 }); await a.pushGetPrefs({ idToken: 't' });
  await a.deleteAccount({ idToken: 't' }); await a.deletionStatus({ idToken: 't' });   // C-1 (S-3's deleteAccount: POST + GET)
  assert.deepEqual([...new Set(seen)].sort(), Object.values(EP).sort(), '🔴 SU-endpoints: the requests are exactly the listed endpoints');
});
// ── C-2 (PLAN §C-2; 3a's getMyRating 1958b8ed + the S-A1 writer rateOrder): the member transport's two rating calls, against the REAL
// servers' bodies copied verbatim into fixtures/c2/rating-contract.json (rule 29 — never hand-made shapes) ──
const RC = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/c2/rating-contract.json'), 'utf8'));
const rateApi = (reply, seen = []) => createSignupApi({ endpoints: { getMyRating: 'https://ep.test/getMyRating', rateOrder: 'https://ep.test/rateOrder' },
  fetch: async (u, init) => { seen.push({ u: String(u), init }); const r = typeof reply === 'function' ? reply(u, init) : reply; return { status: r.status, json: async () => JSON.parse(JSON.stringify(r.body)) }; } });
test('C-2 getMyRating: every state the sheet renders maps field by field (3a\'s real bodies) — not fulfilled / unrated / rated / edited / past window / withdrawn / deleted / a v1 thumb', async () => {
  const G = RC.getMyRating, want = {
    not_fulfilled: { rating: null, canRate: false, editableUntil: null },
    unrated: { rating: null, canRate: true, editableUntil: 604801000 },
    rated: { rating: { store: 4, dishes: { 'x_pizza-dish-7': 1 }, delivery: -1, comment: 'Rica', legacyThumb: null, ratedAt: 2000, editedAt: null }, canRate: true, editableUntil: 604801000 },
    edited: { rating: { store: 4, dishes: { 'x_pizza-dish-7': 1 }, delivery: -1, comment: 'Riquísima', legacyThumb: null, ratedAt: 2000, editedAt: 3000 }, canRate: true, editableUntil: 604801000 },
    past_window: { rating: { store: 4, dishes: { 'x_pizza-dish-7': 1 }, delivery: -1, comment: 'Riquísima', legacyThumb: null, ratedAt: 2000, editedAt: 3000 }, canRate: false, editableUntil: 604801000 },
    withdrawn: { rating: null, canRate: true, editableUntil: 604801000 },
    deleted: { rating: null, canRate: false, editableUntil: null },
    v1_thumb: { rating: { store: null, dishes: {}, delivery: null, comment: null, legacyThumb: 1, ratedAt: 2000, editedAt: null }, canRate: false, editableUntil: null },
  };
  for (const [k, w] of Object.entries(want)) assert.deepEqual(await rateApi(G[k]).getMyRating({ idToken: 't', orderId: 'XPZ-1234' }), { ok: true, ...w }, `🔴 RT-1: ${k}`);
});
test('C-2 getMyRating: GET ?order_id ALONE (the endpoint refuses any other key), the token in its header, no body; 403 ⇒ not_allowed, 429 ⇒ rate_limited, 400 / a malformed 200 ⇒ failed — never a guess', async () => {
  const seen = []; await rateApi(RC.getMyRating.unrated, seen).getMyRating({ idToken: 'tok', orderId: 'XPZ-1234' });
  assert.equal(seen.length, 1); assert.equal(seen[0].u, 'https://ep.test/getMyRating?order_id=XPZ-1234', '🔴 RT-2: the exact query');
  assert.deepEqual(seen[0].init, { method: 'GET', headers: { 'x-firebase-id-token': 'tok' } }, '🔴 RT-2: the token in the header, no body');
  assert.deepEqual(await rateApi(RC.getMyRating.generic_403).getMyRating({ idToken: 't', orderId: 'XPZ-1234' }), { ok: false, reason: 'not_allowed' });
  assert.deepEqual(await rateApi(RC.getMyRating.rate_limited).getMyRating({ idToken: 't', orderId: 'XPZ-1234' }), { ok: false, reason: 'rate_limited' });
  assert.deepEqual(await rateApi(RC.getMyRating.bad_request).getMyRating({ idToken: 't', orderId: 'XPZ-1234' }), { ok: false, reason: 'failed' });
  const r = RC.getMyRating.rated.body;
  for (const [why, body] of [['can_rate missing', { ...r, can_rate: undefined }], ['a store of 6', { ...r, rating: { ...r.rating, store: 6 } }], ['dishes as an array', { ...r, rating: { ...r.rating, dishes: [1] } }],
    ['a vote of 0', { ...r, rating: { ...r.rating, dishes: { a: 0 } } }], ['a 501-char comment', { ...r, rating: { ...r.rating, comment: 'x'.repeat(501) } }], ['a negative until', { ...r, editable_until: -5 }]])
    assert.deepEqual(await rateApi({ status: 200, body: body }).getMyRating({ idToken: 't', orderId: 'XPZ-1234' }), { ok: false, reason: 'failed' }, `🔴 RT-2: ${why} ⇒ failed, never a guess`);
  const none = []; const a = rateApi(RC.getMyRating.unrated, none);
  assert.equal((await a.getMyRating({ orderId: 'XPZ-1234' })).reason, 'unauthenticated'); assert.equal((await a.getMyRating({ idToken: 't', orderId: '../x' })).reason, 'bad_request');
  assert.equal(none.length, 0, 'nothing sent without a token or with a bad id');
});
test('C-2 rateOrder: POST { order_id, …fields } with the token; 3a\'s every answer mapped; a body the writer would refuse is refused HERE, never sent', async () => {
  const seen = []; const a = rateApi(RC.rateOrder.recorded, seen);
  assert.deepEqual(await a.rateOrder({ idToken: 'tok', orderId: 'XPZ-1234', fields: { store: 5, dishes: { 'x_pizza-dish-7': 1 }, comment: 'Rica' } }), { ok: true, dishesUnavailable: false });
  assert.equal(seen[0].u, 'https://ep.test/rateOrder'); assert.equal(seen[0].init.method, 'POST'); assert.equal(seen[0].init.headers['x-firebase-id-token'], 'tok');
  assert.deepEqual(JSON.parse(seen[0].init.body), { order_id: 'XPZ-1234', store: 5, dishes: { 'x_pizza-dish-7': 1 }, comment: 'Rica' }, '🔴 RT-3: exactly the set fields');
  const R = RC.rateOrder, call = (k) => rateApi(R[k]).rateOrder({ idToken: 't', orderId: 'XPZ-1234', fields: { store: 4 } });
  assert.deepEqual(await call('dishes_unavailable'), { ok: true, dishesUnavailable: true });
  for (const k of ['window_closed', 'not_fulfilled', 'not_rated', 'dish_not_purchased']) assert.deepEqual(await call(k), { ok: false, reason: k }, `🔴 RT-3: ${k}`);
  assert.deepEqual(await call('generic_403'), { ok: false, reason: 'not_allowed' }); assert.equal((await call('unavailable')).ok, false);
  const none = []; const b = rateApi(R.recorded, none);
  for (const [why, f] of [['no field', {}], ['a store of 6', { store: 6 }], ['a 0.5 store', { store: 4.5 }], ['an unknown key', { stars: 5 }], ['a vote of 0', { dishes: { a: 0 } }], ['a 501-char comment', { comment: 'x'.repeat(501) }],
    ['a bad dish id', { dishes: { 'a/b': 1 } }], ['31 dishes', { dishes: Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`d${i}`, 1])) }], ['a delivery of 2', { delivery: 2 }]])
    assert.deepEqual(await b.rateOrder({ idToken: 't', orderId: 'XPZ-1234', fields: f }), { ok: false, reason: 'bad_request' }, `🔴 RT-3: ${why} refused locally`);
  assert.equal(none.length, 0, '🔴 RT-3: no refusable body ever reaches the server');
});

// ── C-3r G1 (advisor 11-13): S-D's v1 price_snapshot reaches the reorder ONLY aligned 1:1 with the row's items. The row comes from the
// REAL writers: attachCustomerAttribution (user_orders entry + reorderPriceSnapshot) → my-orders.js projectRow (the served Row) ──
test('C-3r v2 rowOf (R3.2, receipt-only): a list row NEVER carries price_snapshot — the real writer\'s snapshot rides the row on the wire, the capp drops it (the reorder reads the receipt)', async () => {
  const FN = createRequire(join(ROOT, 'xpizza-functions/x.js'));
  const CB = FN('./create-order-build.js'), MO = FN('./my-orders.js');
  const u = { 'orders/XP-1': { status: 'new' } };
  CB.attachCustomerAttribution(u, 'XP-1', 'u_ana', { now: 1000, total: 648, orderType: 'pickup', items_text: '2x Margherita', restaurantId: 'x_pizza', items: [{ name: 'Margherita', qty: 2, extras: [{ name: 'Mozzarella' }] }], tables: await FN('./test/_published-tables.js').publishedTables('x_pizza') });
  const entry = u['user_orders/u_ana/XP-1'];
  assert.ok(entry.price_snapshot && entry.price_snapshot.v === 2 && entry.price_snapshot.lines.length === 1, `premise: the real writer stores a snapshot on the entry (v2 since my-orders-3a, 11-28) — ${JSON.stringify(entry.price_snapshot)}`);
  const { createSignupApi } = require('./capp-signup-api.js');
  const served = (e) => createSignupApi({ endpoints: { getMyOrders: 'https://ep.test/getMyOrders' }, fetch: async () => ({ status: 200, json: async () => JSON.parse(JSON.stringify({ ok: true, active: [], past: [MO.projectRow('XP-1', e)], next_cursor: null })) }) })
    .getMyOrders({ idToken: 't' }).then((r) => r.past[0]);
  const row = await served(entry);
  assert.ok(row && row.order_id === 'XP-1', 'premise: the row itself survives');
  assert.equal(row.price_snapshot, undefined, '🔴 C3R-V2-LIST: the list row carries no price_snapshot (receipt-only)');
});

// ── C-3r v2 (PLAN-3a-capp-member-reads R2.7 / R3.2 / §4.3; advisor 11-14): the receipt carries 3a's price_snapshot v2 — the fixture is
// 3a's REAL writer + getMyOrders handler (fixtures/c3r-v2/gen-c3r-v2.mjs at feat/snapshot-v2-3a): { v:2, lines:[{ unit_cents,
// line_cents, extras?:[{ k, c }] }] }. receiptOf keeps a well-formed v1 / v2 snapshot; snapshotOf(ps, items) keeps it only ALIGNED 1:1
// with the row's items. Anything else ⇒ dropped (the reorder then shows live prices without a historical note) ──
const C3V2 = JSON.parse(readFileSync(join(HERE, 'fixtures/c3r-v2/c3r-v2.json'), 'utf8')).scenarios['XP-V1'];
test('C-3r v2 receipt: 3a\'s real v2 receipt keeps its price_snapshot exactly; v1 still reads; a malformed snapshot is dropped; snapshotOf keeps it only aligned with the row\'s items', async () => {
  const { createSignupApi, snapshotOf } = require('./capp-signup-api.js');
  const rcpt = (ps) => createSignupApi({ endpoints: { getMyOrders: 'https://ep.test/getMyOrders' }, fetch: async () => ({ status: 200, json: async () => JSON.parse(JSON.stringify({ ...C3V2.receipt.body, receipt: { ...C3V2.receipt.body.receipt, price_snapshot: ps } })) }) })
    .getReceipt({ idToken: 't', orderId: 'XP-V1' }).then((r) => r.receipt);
  assert.deepEqual(C3V2.receipt.body.receipt.price_snapshot, C3V2.price_snapshot, 'premise: the handler served the writer\'s snapshot verbatim');
  assert.deepEqual((await rcpt(C3V2.price_snapshot)).price_snapshot, C3V2.price_snapshot, '🔴 C3R-V2-RCPT: the v2 snapshot survives the receipt');
  const v1 = { v: 1, lines: [{ unit_cents: 29900, line_cents: 64800 }] };
  assert.deepEqual((await rcpt(v1)).price_snapshot, v1, 'an order written before v2: its v1 snapshot still reads');
  const L = C3V2.price_snapshot.lines[0];
  const bad = {
    'k not a string': { v: 2, lines: [{ ...L, extras: [{ k: 5, c: 5000 }] }] },
    'c fractional': { v: 2, lines: [{ ...L, extras: [{ k: 'Mozzarella', c: 50.5 }] }] },
    'c negative': { v: 2, lines: [{ ...L, extras: [{ k: 'Mozzarella', c: -1 }] }] },
    'extras an object (never the RTDB-keyed shape)': { v: 2, lines: [{ ...L, extras: { Mozzarella: 5000 } }] },
    'another version': { ...C3V2.price_snapshot, v: 3 },
    'a fractional unit': { v: 2, lines: [{ ...L, unit_cents: 299.5 }] },
  };
  for (const [k, ps] of Object.entries(bad)) assert.equal((await rcpt(ps)).price_snapshot, undefined, `🔴 C3R-V2-RCPT ${k}: dropped`);
  assert.equal(typeof snapshotOf, 'function', '🔴 C3R-V2-ALIGN: the module exposes the alignment check');
  assert.deepEqual(snapshotOf(C3V2.price_snapshot, C3V2.items), C3V2.price_snapshot, '🔴 C3R-V2-ALIGN: aligned 1:1 ⇒ kept');
  assert.equal(snapshotOf(C3V2.price_snapshot, [...C3V2.items, C3V2.items[0]]), null, '🔴 C3R-V2-ALIGN: misaligned ⇒ null');
  const noEx = { v: 2, lines: [{ unit_cents: L.unit_cents, line_cents: L.line_cents }] };
  assert.deepEqual(snapshotOf(noEx, C3V2.items), noEx, 'absent extras = none (RTDB drops an empty array) — kept as no extras, never invented');
});

// PLAN-capp-virtual-clock r0 step 0, P2 (advisor 11-13): the resend countdown reads the INJECTED now() (the shell's clock), never
// Date.now — exact under a virtual clock: 0:29 at the send, 0:09 twenty seconds later, the button at 29 s
test('VC-P2 the resend countdown follows the injected now(): «Reenviar en 0:29» → 0:09 after 20 s → «Reenviar código» at 29 s', async () => {
  let t = 5e6; const ticks = [];
  const b = sheet({ now: () => t, timers: { setTimeout: () => 0, clearTimeout: () => {}, setInterval: (f) => { ticks.push(f); return ticks.length; }, clearInterval: () => {} } });
  b.su.open({ ctx: 'checkout' }); await settle();
  await b.type('#su-phone', '9999 0000'); await b.click('[data-su="phone-go"]');
  assert.equal(b.txt('[data-su-left]'), 'Reenviar en 0:29', '🔴 VC-P2: the countdown starts from the injected now');
  t += 20000; ticks.at(-1)(); await settle();
  assert.equal(b.txt('[data-su-left]'), 'Reenviar en 0:09', '🔴 VC-P2: the tick reads the injected now');
  t += 9000; ticks.at(-1)(); await settle();
  assert.ok(b.q('[data-su="resend"]'), '🔴 VC-P2: at 29 s the resend button');
});

// ── C-DIR-1 (PLAN-capp-direcciones r0, advisor 11-13/11-14): the member's address book — 3a's S-ADDR-1 getMyProfile (GET ?context=platform,
// the token in the header) and S-ADDR-2 useMyAddress (POST ?context=platform) — r3: the SELECTION CAS of PLAN-3a-addr-rev (body EXACTLY
// { id, expected_rev, expected_default }, 409 stale_address). The fixture is the REAL writer (the frozen form's saveAddress / deleteAddress)
// + 3a's REAL handlers (fixtures/addr/gen-addr.mjs at feat/addr-rev-3a @805a5015), their bodies served verbatim ──
const ADX = JSON.parse(readFileSync(join(HERE, 'fixtures/addr/addr.json'), 'utf8'));
const addrApi = (respond, sent = []) => require('./capp-signup-api.js').createSignupApi({ endpoints: { getMyProfile: 'https://ep.test/getMyProfile', useMyAddress: 'https://ep.test/useMyAddress', deleteMyAddress: 'https://ep.test/deleteMyAddress', editMyAddress: 'https://ep.test/editMyAddress' },
  fetch: async (u, i) => { sent.push({ u, i }); const r = respond(u, i); return { status: r.status, json: async () => JSON.parse(JSON.stringify(r.body)) }; } });
test('C-DIR-1 getMyProfile: the served book → { addresses: [{ id, label, detected, details, lat, lng }], default_address } in the server\'s order; a malformed entry dropped; a default naming none ⇒ null; GET ?context=platform, the token in the header only', async () => {
  const sent = [], served = ADX.scenarios.profile_default_casa;
  const r = await addrApi(() => served, sent).getMyProfile({ idToken: 'tok' });
  assert.equal(r.ok, true, '🔴 DIR-API: the profile read');
  assert.deepEqual(r.book.addresses, served.body.addresses.map((a) => ({ id: a.id, label: a.label, detected: a.detected, details: a.details, lat: a.lat, lng: a.lng })), '🔴 DIR-API: the book, field by field, in the server\'s order');
  assert.equal(r.book.default_address, ADX.ids.casa, '🔴 DIR-API: «en uso» = default_address');
  assert.equal(r.book.default_address_rev, 0, '🔴 DIR-API r3: the selection\'s revision, as served');
  const nr = JSON.parse(JSON.stringify(served)); delete nr.body.default_address_rev;
  assert.equal((await addrApi(() => nr).getMyProfile({ idToken: 'tok' })).book.default_address_rev, null, '🔴 DIR-API r3: no revision ⇒ null (the caller treats that book as no book — never guessed as 0)');
  assert.deepEqual([sent[0].u, sent[0].i.method, sent[0].i.headers['x-firebase-id-token'], sent[0].i.body], ['https://ep.test/getMyProfile?context=platform', 'GET', 'tok', undefined], 'GET, the token in its header, no body');
  const bad = JSON.parse(JSON.stringify(served)); bad.body.addresses[0].lat = 'x'; bad.body.addresses.push({ id: 'zz', label: 'X', detected: 'Y', details: '', lat: 1, lng: 1 });
  const rb = await addrApi(() => bad).getMyProfile({ idToken: 'tok' });
  assert.deepEqual(rb.book.addresses.map((a) => a.id), [served.body.addresses[1].id], '🔴 DIR-API: a malformed entry (a non-number lat, a bad id) is dropped, never repaired');
  const nd = JSON.parse(JSON.stringify(served)); nd.body.default_address = 'a_ffffffffff';
  assert.equal((await addrApi(() => nd).getMyProfile({ idToken: 'tok' })).book.default_address, null, '🔴 DIR-API: a default naming no served entry ⇒ null');
  assert.deepEqual((await addrApi(() => ADX.scenarios.profile_empty).getMyProfile({ idToken: 'tok' })).book, { addresses: [], default_address: null, default_address_rev: ADX.scenarios.profile_empty.body.default_address_rev }, 'an empty book');
  assert.deepEqual(await addrApi(() => ({ status: 403, body: { ok: false, reason: 'deleted' } })).getMyProfile({ idToken: 'tok' }), { ok: false, reason: 'deleted' }, 'a refusal is a failure, never a guessed book');
});
test('C-DIR-1 useMyAddress (r3 CAS): POST ?context=platform, body EXACTLY { id, expected_rev, expected_default }, the token in the header; 200 ⇒ the pick + its new rev; ANY 409 ⇒ stale (its body never trusted); 404 ⇒ not_found; a malformed body never leaves the device', async () => {
  const sent = [], C = ADX.ids.casa, Tb = ADX.ids.trabajo;
  const ok = await addrApi(() => ADX.scenarios.use_trabajo, sent).useMyAddress({ idToken: 'tok', id: Tb, expected_rev: 0, expected_default: C });
  assert.deepEqual(ok, { ok: true, default_address: Tb, default_address_rev: 1 }, '🔴 DIR-API r3: the persisted «en uso» and its new revision');
  assert.deepEqual([sent[0].u, sent[0].i.method, sent[0].i.headers['x-firebase-id-token'], JSON.parse(sent[0].i.body)], ['https://ep.test/useMyAddress?context=platform', 'POST', 'tok', ADX.scenarios.use_trabajo.req], '🔴 DIR-API r3: EXACTLY the request the real handler was recorded answering');
  assert.deepEqual(await addrApi(() => ADX.scenarios.use_trabajo_again).useMyAddress({ idToken: 'tok', id: Tb, expected_rev: 0, expected_default: C }), { ok: false, reason: 'stale' }, '🔴 DIR-API r3: a 409 naming MY id at a higher rev is STILL stale — never success (owner 11-18)');
  assert.deepEqual(await addrApi(() => ADX.scenarios.use_trabajo_late).useMyAddress({ idToken: 'tok', id: Tb, expected_rev: 0, expected_default: C }), { ok: false, reason: 'stale' }, 'any 409 ⇒ stale');
  assert.deepEqual(await addrApi(() => ADX.scenarios.use_unknown).useMyAddress({ idToken: 'tok', id: 'a_000000000000', expected_rev: 2, expected_default: C }), { ok: false, reason: 'not_found' }, '🔴 DIR-API: an id the book does not hold');
  const none = [];
  for (const bad of [{ id: 'not-an-id', expected_rev: 0, expected_default: C }, { id: Tb, expected_rev: -1, expected_default: C }, { id: Tb, expected_rev: 1.5, expected_default: C }, { id: Tb, expected_rev: 0, expected_default: 'x' }, { id: Tb, expected_rev: 0 }])
    assert.deepEqual(await addrApi(() => ADX.scenarios.use_trabajo, none).useMyAddress({ idToken: 'tok', ...bad }), { ok: false, reason: 'bad_request' }, `a malformed body never leaves the device: ${JSON.stringify(bad)}`);
  assert.equal(none.length, 0, 'no request for a malformed body');
});

// V-10 (3a deleteMyAddress 6cf7bfe92 + editMyAddress 0d09c0357 — the fixture's ADDR ref): the same CAS on both writes
test('V10-API deleteMyAddress: POST ?context=platform, body EXACTLY { id, expected_rev, expected_default }; 200 ⇒ the selection after it (the selected entry ⇒ null + rev bump; another ⇒ untouched); a 200 whose pair breaks that rule is NOT success; ANY 409 ⇒ stale; a malformed body never leaves the device', async () => {
  const sent = [], C = ADX.ids.casa, Tb = ADX.ids.trabajo;
  assert.deepEqual(await addrApi(() => ADX.scenarios.v10_del_trabajo, sent).deleteMyAddress({ idToken: 'tok', ...ADX.scenarios.v10_del_trabajo.req }), { ok: true, default_address: C, default_address_rev: 0 }, '🔴 V10-API: another entry ⇒ the pair untouched');
  assert.deepEqual([sent[0].u, sent[0].i.method, sent[0].i.headers['x-firebase-id-token'], JSON.parse(sent[0].i.body)], ['https://ep.test/deleteMyAddress?context=platform', 'POST', 'tok', ADX.scenarios.v10_del_trabajo.req], '🔴 V10-API: EXACTLY the recorded request');
  assert.deepEqual(await addrApi(() => ADX.scenarios.v10_del_casa).deleteMyAddress({ idToken: 'tok', ...ADX.scenarios.v10_del_casa.req }), { ok: true, default_address: null, default_address_rev: 1 }, '🔴 V10-API: the selected entry ⇒ cleared + bumped');
  assert.deepEqual(await addrApi(() => ADX.scenarios.v10_del_trabajo).deleteMyAddress({ idToken: 'tok', id: C, expected_rev: 0, expected_default: C }), { ok: false, reason: 'failed' }, '🔴 V10-API: a 200 that leaves the deleted selection in place is never success');
  assert.deepEqual(await addrApi(() => ADX.scenarios.v10_del_stale_forms).deleteMyAddress({ idToken: 'tok', ...ADX.scenarios.v10_del_stale_forms.req }), { ok: false, reason: 'stale' }, '🔴 V10-API: a 409 ⇒ stale, its body never trusted');
  assert.deepEqual(await addrApi(() => ADX.scenarios.v10_del_unknown).deleteMyAddress({ idToken: 'tok', ...ADX.scenarios.v10_del_unknown.req }), { ok: false, reason: 'not_found' }, 'an id the book does not hold');
  const none = [];
  for (const bad of [{ id: 'x', expected_rev: 0, expected_default: C }, { id: Tb, expected_rev: -1, expected_default: C }, { id: Tb, expected_rev: 0 }])
    assert.deepEqual(await addrApi(() => ADX.scenarios.v10_del_trabajo, none).deleteMyAddress({ idToken: 'tok', ...bad }), { ok: false, reason: 'bad_request' }, `a malformed body never leaves: ${JSON.stringify(bad)}`);
  assert.equal(none.length, 0, 'no request for a malformed body');
});
test('V10-API editMyAddress: body EXACTLY { id, fields, expected_rev, expected_default }, fields ⊂ { label 1–40, details 3–200 } ∪ the pin unit WHOLE; 200 ⇒ the selection unchanged, the rev bumped only for the selected entry; ANY 409 ⇒ stale; a field set the handler refuses never leaves the device', async () => {
  const sent = [], C = ADX.ids.casa, Tb = ADX.ids.trabajo;
  assert.deepEqual(await addrApi(() => ADX.scenarios.v10_edit_trabajo, sent).editMyAddress({ idToken: 'tok', ...ADX.scenarios.v10_edit_trabajo.req }), { ok: true, default_address: C, default_address_rev: 0 }, '🔴 V10-API: another entry ⇒ the rev untouched');
  assert.deepEqual([sent[0].u, JSON.parse(sent[0].i.body)], ['https://ep.test/editMyAddress?context=platform', ADX.scenarios.v10_edit_trabajo.req], '🔴 V10-API: EXACTLY the recorded request');
  assert.deepEqual(await addrApi(() => ADX.scenarios.v10_edit_casa_pin).editMyAddress({ idToken: 'tok', ...ADX.scenarios.v10_edit_casa_pin.req }), { ok: true, default_address: C, default_address_rev: 1 }, '🔴 V10-API: the selected entry\'s pin ⇒ the rev bumped');
  assert.deepEqual(await addrApi(() => ADX.scenarios.v10_edit_stale).editMyAddress({ idToken: 'tok', ...ADX.scenarios.v10_edit_stale.req }), { ok: false, reason: 'stale' }, '🔴 V10-API: a 409 ⇒ stale');
  const none = [];
  for (const fields of [{}, { label: '' }, { label: 'x'.repeat(41) }, { details: 'ab' }, { lat: 15.5, lng: -88 }, { detected: 'x', lat: 91, lng: 0 }, { label: 'Casa', phone: '1' }])
    assert.deepEqual(await addrApi(() => ADX.scenarios.v10_edit_trabajo, none).editMyAddress({ idToken: 'tok', id: Tb, fields, expected_rev: 0, expected_default: C }), { ok: false, reason: 'bad_request' }, `a refused field set never leaves: ${JSON.stringify(fields)}`);
  assert.equal(none.length, 0, 'no request for a refused field set');
});

// ── C-1b (3a's getMyFavorites + setFavorite, my-favorites.js @990cf8c4): the member transport, against the REAL handler's bodies
// generated into fixtures/c1b/favorites-contract.json (3a's own fake RTDB + the real intake writer; rule 29 — never hand-made) ──
const FC = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/c1b/favorites-contract.json'), 'utf8'));
const favApi = (reply, seen = []) => require('./capp-signup-api.js').createSignupApi({ endpoints: { getMyFavorites: 'https://ep.test/getMyFavorites', setFavorite: 'https://ep.test/setFavorite' },
  fetch: async (u, init) => { seen.push({ u: String(u), init }); const r = typeof reply === 'function' ? reply(u, init) : reply; return { status: r.status, json: async () => JSON.parse(JSON.stringify(r.body)) }; } });
test('C-1b getMyFavorites: a GET ?context=platform with the token in the HEADER; the favorites (newest first), more, and the recent restaurants survive field by field; a refusal is a reason', async () => {
  const S = FC.scenarios, seen = [];
  const r = await favApi(S.read_full, seen).getMyFavorites({ idToken: 'tok' });
  assert.deepEqual(r, { ok: true, favorites: ['x_pizza', 'la_musa'], more: false, recent: S.read_full.body.recent }, '🔴 FAV-READ: the real body');
  assert.equal(seen[0].u, 'https://ep.test/getMyFavorites?context=platform', '🔴 FAV-READ (rule 20): no token in the URL');
  assert.equal(seen[0].init.method, 'GET'); assert.equal(seen[0].init.headers['x-firebase-id-token'], 'tok', '🔴 FAV-READ: the header token'); assert.equal(seen[0].init.body, undefined, 'no body');
  assert.deepEqual(await favApi(S.read_empty).getMyFavorites({ idToken: 'tok' }), { ok: true, favorites: [], more: false, recent: [] });
  for (const k of ['unauth', 'deleted']) assert.equal((await favApi(S[k]).getMyFavorites({ idToken: 'tok' })).ok, false, k);
  assert.equal((await favApi(S.deleted).getMyFavorites({ idToken: 'tok' })).reason, 'deleted');
  const junk = { status: 200, body: { ok: true, favorites: ['x_pizza', 'NOT A RID', 7], more: 'yes', recent: [{ rid: 'la_musa', last_at: 'x' }, { rid: 'la_musa', last_at: 5 }] } };
  assert.deepEqual(await favApi(junk).getMyFavorites({ idToken: 'tok' }), { ok: true, favorites: ['x_pizza'], more: false, recent: [{ rid: 'la_musa', last_at: 5 }] }, '🔴 FAV-READ: a malformed entry is dropped, never guessed');
  assert.deepEqual(await favApi(S.read_full).getMyFavorites({}), { ok: false, reason: 'unauthenticated' }, 'no token ⇒ no request');
});
test('C-1b setFavorite: a POST { context, rid, on } with the header token; 200 ⇒ { ok, on }; 409 too_many / 404 unknown_restaurant / 403 deleted are their reasons', async () => {
  const S = FC.scenarios, seen = [];
  assert.deepEqual(await favApi(S.set_on, seen).setFavorite({ idToken: 'tok', rid: 'x_pizza', on: true }), { ok: true, on: true }, '🔴 FAV-SET: on');
  assert.deepEqual(JSON.parse(seen[0].init.body), { context: 'platform', rid: 'x_pizza', on: true }, '🔴 FAV-SET: the contract body');
  assert.equal(seen[0].u, 'https://ep.test/setFavorite'); assert.equal(seen[0].init.headers['x-firebase-id-token'], 'tok', '🔴 FAV-SET: the header token');
  assert.deepEqual(await favApi(S.set_off).setFavorite({ idToken: 'tok', rid: 'la_musa', on: false }), { ok: true, on: false });
  assert.deepEqual(await favApi(S.set_too_many).setFavorite({ idToken: 'tok', rid: 'x_pizza', on: true }), { ok: false, reason: 'too_many' }, '🔴 FAV-SET: the cap');
  assert.deepEqual(await favApi(S.set_unknown).setFavorite({ idToken: 'tok', rid: 'no_such_rid', on: true }), { ok: false, reason: 'unknown_restaurant' });
  assert.deepEqual(await favApi(S.deleted).setFavorite({ idToken: 'tok', rid: 'x_pizza', on: true }), { ok: false, reason: 'deleted' });
  for (const bad of [{ rid: 'X PIZZA', on: true }, { rid: 'x_pizza', on: 'yes' }]) assert.deepEqual(await favApi(S.set_on).setFavorite({ idToken: 'tok', ...bad }), { ok: false, reason: 'bad_request' }, 'refused locally');
});

// G3 client (PLAN-capp-multitab-gate-r7 §4 G3): the redemption names who redeems — EXACTLY ONE of the admitted member's ID token (the
// signup endpoints' own header) or as_guest; neither or both ⇒ nothing is sent
test('G3-CLIENT: redeemSignupGrant sends exactly one identity — a member\'s token header XOR as_guest; neither or both sends nothing', async () => {
  const seen = [];
  const a = createSignupApi({ endpoints: { redeemSignupGrant: 'https://ep.test/redeemSignupGrant' }, fetch: async (u, init) => { seen.push(init); return { status: 200, json: async () => ({ ok: true, token: 'ct:u1', uid: 'u1' }) }; } });
  const base = { grant: 'g', email: 'a@b.test', name: 'A', promos: false };
  await a.redeemSignupGrant({ ...base, asGuest: true });
  assert.deepEqual([JSON.parse(seen[0].body).as_guest, seen[0].headers['x-firebase-id-token']], [true, undefined], '🔴 G3-GUEST: a guest redemption is not as_guest, or carries a token');
  await a.redeemSignupGrant({ ...base, idToken: 'id_tok' });
  assert.deepEqual([JSON.parse(seen[1].body).as_guest, seen[1].headers['x-firebase-id-token']], [undefined, 'id_tok'], '🔴 G3-MEMBER: a member redemption does not carry exactly its token');
  for (const who of [{}, { idToken: 'id_tok', asGuest: true }, { idToken: '' }, { asGuest: 'yes' }]) {
    const out = await a.redeemSignupGrant({ ...base, ...who });
    assert.equal(seen.length, 2, `🔴 G3-NONE: a redemption naming neither (or both) was sent (${JSON.stringify(who)})`);   // the send first: its own property
    assert.deepEqual(out, { ok: false, reason: 'bad_request' }, `${JSON.stringify(who)} is refused locally`);
  }
});
