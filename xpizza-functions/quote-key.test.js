'use strict';
// PLAN-quote-token-secret r3 §5 A–D — THE QUOTE KEY RULE, AND ITS TWO BACKSTOPS, DIRECTLY.
// A: usableKey — the one statement of «a key is a string of at least 32 UTF-8 bytes».
// B: the verifier refuses to compute anything with an unusable key (key_unavailable, HMAC never called).
// C: the signer refuses the same (throws quote_key_unusable, HMAC never called).
// D: with a usable key every authenticated answer is the RELEASED verifier's answer, for tokens from the real issuer.
// Run: node quote-key.test.js
const assert = require('node:assert');
const crypto = require('node:crypto');
const path = require('path');
const Module = require('module');
const { execFileSync } = require('child_process');
const { usableKey, MIN_KEY_BYTES } = require('./quote-key');
const { signQuoteToken, verifyQuoteToken } = require('./quote-token');
const { issueQuote, EXPIRY_MS } = require('./quote-issue');
const { MENU_BY_RESTAURANT, EXTRAS_BY_RESTAURANT } = require('./menu-pricing');
const { CARTS } = require('./parity-carts.fixture');
const QTK = require('./test/_quote-test-key');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const KEY = QTK.testKey('quote-key');
const OTHER = QTK.testKey('quote-key-other');
const T = (rid) => require('./test/_code-tables').seedPair({ restaurantId: rid, menu: { ...MENU_BY_RESTAURANT[rid] }, extras: { ...EXTRAS_BY_RESTAURANT[rid] } });   // B5: tables state their pair (the code seed's)
const b64u = (buf) => Buffer.from(buf).toString('base64url');
// a token forged the way the RELEASED signer would have made it under `key` (any key, even an empty one)
const forged = (payload, key) => { const body = Buffer.from(JSON.stringify(payload)); return `${b64u(body)}.${b64u(crypto.createHmac('sha256', key).update(body).digest())}`; };

// every HMAC this process computes from here on is counted
let hmacCalls = 0;
const realHmac = crypto.createHmac;
crypto.createHmac = function counted(...a) { hmacCalls += 1; return realHmac.apply(this, a); };
const hmacDuring = (fn) => { const before = hmacCalls; const out = fn(); return { out, calls: hmacCalls - before }; };

const E_ACUTE_16 = 'é'.repeat(16);   // 16 characters, 32 bytes
const UNUSABLE = [['missing', undefined], ['null', null], ['empty', ''], ['31 bytes', 'k'.repeat(31)], ['15 two-byte characters + 1 (31 bytes)', `${'é'.repeat(15)}k`],
  ['a number', 12345678901234567890123456789012], ['an object', { length: 64 }], ['a Buffer of 32 bytes', Buffer.alloc(32, 1)], ['an array', ['k'.repeat(32)]]];

// ── A. THE RULE ────────────────────────────────────────────────────────────────────────────────────────────────────────
{
  assert.strictEqual(MIN_KEY_BYTES, 32, '🔴 QK-A-MIN: the minimum is 32 bytes');
  assert.strictEqual(usableKey('k'.repeat(31)), null, '🔴 QK-A-31: 31 bytes is refused');
  for (const [label, v] of UNUSABLE) assert.strictEqual(usableKey(v), null, `🔴 QK-A-UNUSABLE: ${label} is not a usable key`);
  assert.strictEqual(usableKey('k'.repeat(32)), 'k'.repeat(32), '🔴 QK-A-32: 32 bytes is usable, returned as given');
  assert.strictEqual(usableKey(E_ACUTE_16), E_ACUTE_16, '🔴 QK-A-BYTES-OVER: 16 two-byte characters are 32 BYTES — usable (bytes are counted, not characters)');
  assert.strictEqual(usableKey('é'.repeat(15)), null, '🔴 QK-A-BYTES-UNDER: 15 two-byte characters are 30 bytes — refused');
  assert.strictEqual(usableKey(`${'k'.repeat(30)}é`), `${'k'.repeat(30)}é`, '🔴 QK-A-BYTES-EDGE: 31 characters that are 32 bytes — usable');
  assert.strictEqual(usableKey(KEY), KEY, 'a test key is usable');
  ok('usableKey: a string of at least 32 UTF-8 bytes, returned as given; anything else is null');
}

// ── B. THE VERIFIER'S BACKSTOP ─────────────────────────────────────────────────────────────────────────────────────────
{
  const payload = { rid: 'x_pizza', net_total_cents: 1, expires_at: 2_000_000 };
  for (const [label, bad] of UNUSABLE) {
    const sameKeyToken = typeof bad === 'string' ? forged(payload, bad) : forged(payload, '');   // a well-formed token signed with that very key (the empty-key forgery included)
    for (const [what, token] of [['a token signed with that same key', sameKeyToken], ['garbage', 'not-a-token'], ['a token from a good key', forged(payload, KEY)]]) {
      const r = hmacDuring(() => verifyQuoteToken(token, bad, 1_000_000));
      assert.deepStrictEqual(r.out, { ok: false, reason: 'key_unavailable', payload: null }, `🔴 QK-B-UNAVAILABLE: key ${label}, ${what} ⇒ key_unavailable`);
      assert.strictEqual(r.calls, 0, `🔴 QK-B-NO-HMAC: key ${label}, ${what} ⇒ no HMAC was computed`);
    }
  }
  // the forgery this closes: under the released verifier an EMPTY key verified a token anyone can compute
  const emptyForgery = forged(payload, '');
  assert.deepStrictEqual(verifyQuoteToken(emptyForgery, '', 1_000_000).reason, 'key_unavailable', '🔴 QK-B-EMPTY-FORGERY: a token signed with the empty key is never accepted');
  const goodToken = forged(payload, KEY);
  const good = hmacDuring(() => verifyQuoteToken(goodToken, KEY, 1_000_000));
  assert.deepStrictEqual([good.out.ok, good.out.reason, good.calls], [true, 'ok', 1], '🔴 QK-B-ONE-HMAC: a usable key verifies with exactly one HMAC');
  ok(`verifyQuoteToken: every unusable key (${UNUSABLE.length}) answers key_unavailable before any HMAC; a usable key computes exactly one`);
}

// ── C. THE SIGNER'S BACKSTOP ───────────────────────────────────────────────────────────────────────────────────────────
{
  for (const [label, bad] of UNUSABLE) {
    const r = hmacDuring(() => { try { signQuoteToken({ a: 1 }, bad); return 'signed'; } catch (e) { return e && e.message; } });
    assert.strictEqual(r.out, 'quote_key_unusable', `🔴 QK-C-THROWS: signing with a key that is ${label} throws quote_key_unusable`);
    assert.strictEqual(r.calls, 0, `🔴 QK-C-NO-HMAC: signing with a key that is ${label} computes no HMAC`);
  }
  const s = hmacDuring(() => signQuoteToken({ a: 1 }, KEY));
  assert.deepStrictEqual([s.out, s.calls], [forged({ a: 1 }, KEY), 1], '🔴 QK-C-SIGNS: a usable key signs exactly as before (one HMAC, the same bytes)');
  ok('signQuoteToken: every unusable key throws quote_key_unusable before any HMAC; a usable key signs the same bytes as before');
}

// ── the issuer: a usable key ⇒ a token; an unusable one ⇒ the price with no token and ONE line (the helper's role, pinned once) ──
{
  const items = CARTS.x_pizza[0];
  const lines = []; const keepWarn = console.warn; console.warn = (...a) => lines.push(String(a[0]));
  try {
    const withKey = issueQuote({ items, rid: 'x_pizza', tables: T('x_pizza'), nowMs: 1_000_000, key: KEY });
    assert.ok(withKey.ok && typeof withKey.quote_token === 'string', '🔴 QK-ISSUE-TOKEN: a usable key issues a token');
    assert.strictEqual(verifyQuoteToken(withKey.quote_token, KEY, 1_000_001).ok, true, 'and it verifies under that key');
    for (const [label, bad] of UNUSABLE) {
      const q = issueQuote({ items, rid: 'x_pizza', tables: T('x_pizza'), nowMs: 1_000_000, key: bad });
      assert.deepStrictEqual([q.ok, q.quote_token, q.net_total_cents], [true, null, withKey.net_total_cents], `🔴 QK-ISSUE-NO-TOKEN: a key that is ${label} ⇒ the same price, NO token`);
    }
    assert.deepStrictEqual(lines.filter((l) => /quote_token/.test(l)), ['quote_token_key_missing'], '🔴 QK-ISSUE-ONE-LINE: one quote_token_key_missing line per process, however many quotes');
  } finally { console.warn = keepWarn; }
  ok('issueQuote: a usable key issues a token; a short, empty or absent key issues the same price with no token and one line');
}
// ── E (unit side; the handlers' side is test/offer-audience.emulator.test.js QK-E / QK-F): what the two readers of a verdict do with key_unavailable ──
{
  const { gateConfirmedNet } = require('./token-gate');
  const items = CARTS.x_pizza[0]; const tables = T('x_pizza');
  const q = issueQuote({ items, rid: 'x_pizza', tables, nowMs: 1_000_000, key: KEY });
  const gate = (secret, enforce, token = q.quote_token) => gateConfirmedNet({ token, expectedNetCents: q.net_total_cents, submittedCart: items, rid: 'x_pizza', tables, secret, enforce, nowMs: 1_000_001 });
  for (const enforce of [false, true]) {
    const good = gate(KEY, enforce);
    assert.deepStrictEqual([good.action, good.chargeNet], ['charge', q.net_total_cents], `premise: a usable key accepts the token (enforce ${enforce})`);
    assert.strictEqual(gate(OTHER, enforce).action, 'refuse_invalid', `🔴 QK-E-GATE-OTHER-KEY: a token signed with a different usable key is refused (enforce ${enforce})`);
    for (const [label, bad] of UNUSABLE) {
      const g = gate(bad, enforce);
      assert.deepStrictEqual([g.action, g.chargeNet === undefined || g.chargeNet === null], ['refuse_invalid', true],
        `🔴 QK-E-GATE-REFUSES: key ${label}, enforce ${enforce}: a SENT token is refused — never the grace path, never rescued by its valid ceiling (${JSON.stringify(g).slice(0, 120)})`);
    }
  }
  ok(`the gate: a sent token with no usable key (${UNUSABLE.length} kinds) is refuse_invalid under grace and enforcement, even with a valid ceiling`);
}
{
  const OW = require('./marketing/offer-wire');
  const base = JSON.parse(Buffer.from(issueQuote({ items: CARTS.x_pizza[0], rid: 'x_pizza', tables: T('x_pizza'), nowMs: 1_000_000, key: KEY }).quote_token.split('.')[0], 'base64url').toString('utf8'));
  const aud = { kind: 'new', ids: { kv: require('./marketing/audience-core').KV, p: 'a'.repeat(64) }, sel: { offer_id: 'o1', rev: 1, discount_cents: 5000 } };
  const tok = (key) => forged({ ...base, customer_id: 'u1', aud }, key);
  assert.deepStrictEqual(OW.placementAudOf(tok(KEY), KEY, 1_000_001), { state: 'valid', aud, customer_id: 'u1' }, 'premise: under a usable key the audience block is believed');
  for (const [label, bad] of UNUSABLE) {
    for (const [what, t] of [['signed with the key in force', tok(KEY)], ['signed with that same unusable key', typeof bad === 'string' ? tok(bad) : tok('')]]) {
      assert.deepStrictEqual(OW.placementAudOf(t, bad, 1_000_001), { state: 'none' }, `🔴 QK-E-AUD-NONE: key ${label}, a token ${what}: the audience block is NOT believed`);
    }
  }
  ok('placementAudOf: with no usable key an audience block is never believed (state none), whoever signed the token');
}
{
  // the issuer takes its key ONLY as an argument: the process environment is never a source
  const out = execFileSync(process.execPath, ['-e', `
    const { issueQuote } = require(${JSON.stringify(require.resolve('./quote-issue'))});
    const { MENU_BY_RESTAURANT, EXTRAS_BY_RESTAURANT } = require(${JSON.stringify(require.resolve('./menu-pricing'))});
    const { CARTS } = require(${JSON.stringify(require.resolve('./parity-carts.fixture'))});
    console.warn = () => {};
    const q = issueQuote({ items: CARTS.x_pizza[0], rid: 'x_pizza', tables: require(${JSON.stringify(require.resolve('./test/_code-tables'))}).seedPair({ restaurantId: 'x_pizza', menu: MENU_BY_RESTAURANT.x_pizza, extras: EXTRAS_BY_RESTAURANT.x_pizza }), nowMs: 1 });
    process.stdout.write(JSON.stringify([q.ok, q.quote_token]));`],
  { env: { ...process.env, QUOTE_TOKEN_SECRET: KEY, QUOTE_TOKEN_KEY_V1: KEY }, encoding: 'utf8' });
  assert.deepStrictEqual(JSON.parse(out), [true, null], '🔴 QK-ISSUE-ARG-ONLY: with both variables set and no key argument, no token is issued');
  ok('issueQuote reads no environment variable: a key in the environment and none in the call issues no token');
}

// ── D. THE AUTHENTICATED RESULTS ARE THE RELEASED VERIFIER'S ────────────────────────────────────────────────────────────
{
  // the released verifier, loaded from the released commit's own bytes (never a re-typed copy)
  const RELEASED = '1402a9a81cb4111a3368a676668ed38aa2e24d2b';
  const src = execFileSync('git', ['show', `${RELEASED}:xpizza-functions/quote-token.js`], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 24 });
  const m = new Module(path.join(__dirname, 'quote-token.released.js'), module); m.filename = path.join(__dirname, 'quote-token.released.js'); m.paths = module.paths;
  m._compile(src, m.filename);
  const released = m.exports.verifyQuoteToken;
  assert.notStrictEqual(released, verifyQuoteToken, 'premise — two verifiers');

  const NOW = 1_000_000;
  const quote = (extra) => issueQuote({ items: CARTS.x_pizza[0], rid: 'x_pizza', tables: T('x_pizza'), nowMs: NOW, key: KEY, ...extra }).quote_token;
  const plain = quote({});
  // the block quote-issue.test.js signs (audShapeOk, the issuer's own check, accepts it — else the issuer signs nothing)
  const audBlock = { kind: 'new', sel: { offer_id: 'of_x', rev: 2, discount_cents: 0 }, ids: { p: 'a'.repeat(64), e: 'b'.repeat(64), kv: 'v1' } };
  assert.ok(require('./marketing/audience-core').audShapeOk(audBlock), 'premise — a well-formed audience block');
  assert.ok(typeof plain === 'string', 'premise — the real issuer issued a token');
  const cases = [['fresh', plain, NOW + 1, 'ok'], ['expired at the boundary', plain, NOW + EXPIRY_MS, 'expired'], ['a non-finite clock', plain, NaN, 'bad_clock'], ['no clock', plain, undefined, 'bad_clock'],
    ['one flipped byte in the signature', `${plain.slice(0, -2)}${plain.slice(-2) === 'AA' ? 'BB' : 'AA'}`, NOW + 1, 'bad_signature'],
    ['one flipped byte in the body', `${plain[0] === 'e' ? 'f' : 'e'}${plain.slice(1)}`, NOW + 1, 'bad_signature'],
    ['signed with another 32-byte key', issueQuote({ items: CARTS.x_pizza[0], rid: 'x_pizza', tables: T('x_pizza'), nowMs: NOW, key: OTHER }).quote_token, NOW + 1, 'bad_signature'],
    ['garbage', 'nope', NOW + 1, 'bad_format'], ['an empty token', '', NOW + 1, 'bad_format']];
  {
    const withAud = quote({ aud: audBlock, customerId: 'u1' });
    assert.ok(typeof withAud === 'string', 'premise — the real issuer signed an audience block');
    cases.push(['fresh, with an audience block', withAud, NOW + 1, 'ok'], ['expired, with an audience block', withAud, NOW + EXPIRY_MS, 'expired']);
  }
  let sawExpiredAud = false;
  for (const [label, token, now, reason] of cases) {
    const mine = verifyQuoteToken(token, KEY, now);
    assert.strictEqual(mine.reason, reason, `🔴 QK-D-REASON: ${label} ⇒ ${reason}`);
    assert.deepStrictEqual(mine, released(token, KEY, now), `🔴 QK-D-SAME-AS-RELEASED: ${label} — the whole answer equals the released verifier's`);
    if ('expired_aud' in mine) { sawExpiredAud = true; assert.deepStrictEqual(mine.expired_aud, audBlock, '🔴 QK-D-EXPIRED-AUD: an expired audience token still surfaces its signed block'); }
  }
  assert.ok(sawExpiredAud, '🔴 QK-D-EXPIRED-AUD-SEEN: the expired-with-audience case ran');
  ok(`with a usable key, ${cases.length} cases (tokens from the real issuer) answer exactly as the released verifier at ${RELEASED.slice(0, 9)}`);
}
console.log(`\nquote-key: OK (${n})`);
