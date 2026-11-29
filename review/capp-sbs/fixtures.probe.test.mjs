// The S2 SBS fixtures are as strict as the contract (Codex capp r1/r2 P2): every placeSdkOrder violation of CONTRACT-sdk-checkout §2.1
// is refused (the route throws ⇒ unmapped ⇒ the SBS run fails), never «placed»; §1.1 authority and A3 ownership answer as the contract
// says. The positive side — the REAL client's body passes — is every S2 placement scene of `sbs.mjs --set s2`.
// Run: node --test review/capp-sbs/fixtures.probe.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { s2Extra, memberToken, memberExtra, placeBodyViolations, router } from './fixtures.mjs';

const CF = 'https://us-central1-p.cloudfunctions.net/';
const AUTH = { Authorization: `Bearer ${memberToken()}` };
const ORDER = { order_id: 'XP-1', restaurant_id: 'la_musa', customer_name: 'Ana', customer_phone: '96123344', items_text: '1x Pan de ajo', order_type: 'delivery', items: [{ name: 'Pan de ajo', qty: 1 }] };
const BASE = { ...ORDER, attempt_id: 'att_' + 'a'.repeat(32), replaces_order_id: null };
const SAVED = { kind: 'saved', card_id: 'c_visa' };
const NEW = { kind: 'new', sdk_token: 'tok_x', save: true, authentication_identifier: null, display: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2099 } };
const place = (body, headers = AUTH) => { const x = s2Extra({}); try { const r = x({ method: 'POST', headers, postData: JSON.stringify(body) }, new URL(CF + 'placeSdkOrder')); return r ? r.status : 'unmapped'; } catch (e) { return 'refused: ' + e.message; } };

test('placeSdkOrder: the valid shapes are placed (saved + new)', () => {
  assert.equal(place({ ...BASE, card: SAVED }), 200);
  assert.equal(place({ ...BASE, card: NEW }), 200);
});

test('placeSdkOrder: every §2.1 VALUE violation is refused, never placed (Codex r2 P2 #1)', () => {
  const bad = {
    'sdk_token null': { ...BASE, card: { ...NEW, sdk_token: null } },
    'sdk_token empty': { ...BASE, card: { ...NEW, sdk_token: '' } },
    'save "yes"': { ...BASE, card: { ...NEW, save: 'yes' } },
    'authentication_identifier 42': { ...BASE, card: { ...NEW, authentication_identifier: 42 } },
    'display {}': { ...BASE, card: { ...NEW, display: {} } },
    'display extra key': { ...BASE, card: { ...NEW, display: { ...NEW.display, cvv: '123' } } },
    'display.brand': { ...BASE, card: { ...NEW, display: { ...NEW.display, brand: 'diners' } } },
    'display.last4': { ...BASE, card: { ...NEW, display: { ...NEW.display, last4: '42' } } },
    'display.exp_month 13': { ...BASE, card: { ...NEW, display: { ...NEW.display, exp_month: 13 } } },
    'display.exp_year past': { ...BASE, card: { ...NEW, display: { ...NEW.display, exp_year: 2001 } } },
    'display.exp_year 2-digit': { ...BASE, card: { ...NEW, display: { ...NEW.display, exp_year: 28 } } },
    'saved card_id empty': { ...BASE, card: { kind: 'saved', card_id: '' } },
    'saved extra key': { ...BASE, card: { ...SAVED, x: 1 } },
    'card.kind': { ...BASE, card: { kind: 'wallet' } },
    'attempt_id short': { ...BASE, attempt_id: 'x', card: SAVED },
    'attempt_id charset': { ...BASE, attempt_id: 'att_' + '!'.repeat(20), card: SAVED },
    'replaces_order_id absent': (() => { const { replaces_order_id, ...b } = BASE; return { ...b, card: SAVED }; })(),
    'replaces_order_id 7': { ...BASE, replaces_order_id: 7, card: SAVED },
    'a client amount': { ...BASE, amount_cents: 100, card: SAVED },
    'order_type': { ...BASE, order_type: 'drone', card: SAVED },
    'order_id format': { ...BASE, order_id: 'XP 1/..', card: SAVED },
    'items empty': { ...BASE, items: [], card: SAVED },
    'restaurant_id': { ...BASE, restaurant_id: '', card: SAVED },
  };
  for (const [what, body] of Object.entries(bad)) assert.match(String(place(body)), /^refused: placeSdkOrder 400/, `🔴 FX-2.1 ${what}: refused`);
});

test('placeSdkOrder: each priced-order field the server requires (validateOrderPayload, read from index.js) is required here', () => {
  const missing = placeBodyViolations({ attempt_id: BASE.attempt_id, replaces_order_id: null, card: SAVED }).filter((v) => v.startsWith('missing '));
  assert.ok(missing.length >= 5, `premise: the server's required list was read (${missing.join(', ')})`);
  for (const f of missing.map((v) => v.slice('missing '.length))) {
    const { [f]: _, ...b } = BASE;
    assert.match(String(place({ ...b, card: SAVED })), /^refused: placeSdkOrder 400/, `🔴 FX-2.1 missing ${f}: refused`);
  }
});

test('§1.1 authority and A3 ownership', () => {
  assert.equal(place({ ...BASE, card: SAVED }, {}), 401, 'no token ⇒ 401');
  assert.equal(place({ ...BASE, card: SAVED }, { Authorization: 'Bearer nope' }), 401, 'a foreign token ⇒ 401');
  assert.equal(place({ ...BASE, card: { kind: 'saved', card_id: 'c_other' } }), 409, 'A3: not this member\'s card ⇒ the identical 409');
});

// Codex asm9b P3: the last-tip route answers as the REAL handler does (my-last-tip.js @990cf8c4, read from git with its member-auth),
// over Codex's schedule — every method, and stored values inside and outside the handler's CENTS_MAX bound.
// Mutants (harness-local: the shared catalogue may not name the harness, SBS-1): from xpizza-functions,
//   node tools/mutation-sweep.js --mutants=../../review/capp-sbs/fixtures.mutants.json   (a leading «.» resolves from tools/)
test('getMyLastTip: the fixture = the real handler (405 for a non-GET; null outside 0..CENTS_MAX)', async () => {
  const { execFileSync } = await import('node:child_process'), { mkdtempSync, writeFileSync } = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const { createRequire } = await import('node:module');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lasttip-'));
  for (const f of ['my-last-tip.js', 'member-auth.js']) writeFileSync(path.join(dir, f), execFileSync('git', ['show', `990cf8c4:xpizza-functions/${f}`], { cwd: new URL('../..', import.meta.url).pathname }));
  const H = createRequire(path.join(dir, 'x.js'))('./my-last-tip.js');
  const real = async (method, stored) => {
    const snap = (v) => ({ val: () => (v === undefined ? null : v), exists: () => v !== undefined });
    const db = { ref: (p) => ({ once: async () => snap(p === 'user_private/u_ana/last_tip' && stored !== undefined ? { cents: stored } : undefined) }) };
    const { getMyLastTip } = H.makeMyLastTip({ getDatabase: () => db, getAuth: () => ({ verifyIdToken: async (t) => (t === memberToken() ? { uid: 'u_ana', customer: true } : Promise.reject(new Error('bad'))) }), checkRateLimit: async () => ({ allowed: true }) });
    let out = null; const res = { set() {}, status: (s) => ({ json: (b) => { out = { status: s, body: b }; } }) };
    await getMyLastTip({ method, query: { context: 'platform' }, body: undefined, get: (h) => (h === 'x-firebase-id-token' ? memberToken() : undefined) }, res);
    return out;
  };
  const fixture = (method, stored) => {
    const r = memberExtra({ lastTip: stored === undefined ? null : stored })({ method, headers: { 'x-firebase-id-token': memberToken() } }, new URL(CF + 'getMyLastTip?context=platform'));
    return { status: r.status, body: r.body };
  };
  assert.equal(H.CENTS_MAX, 200000, 'premise: the handler\'s bound');
  for (const method of ['GET', 'POST', 'PUT', 'DELETE', 'PATCH']) for (const stored of [undefined, 0, 1250, 200000, 200001, -1, 12.5]) {
    assert.deepEqual(fixture(method, stored), await real(method, stored), `🔴 P3: ${method} with stored ${stored} — the fixture answers as the handler`);
  }
});

// s7a2 alignment, commit 2 (advisor 11-17): the SBS quote reads the pricing node the order path's own way — delivery-wire loadPricing over the
// node the REAL writer committed (pricing-admin-core), so free delivery is OFF by policy (addendum A) for a member too, never derived from the
// directory's promo. A member's x_pizza delivery inside the 4 km band: L 45, no promo discount.
test('quoteOrder (SBS): a MEMBER\'s delivery is priced by the real loadPricing — L 45, promo_discount_cents 0 (no free delivery by policy)', async () => {
  const pin = { lat: 15.5164, lng: -88.0398, confirmed: true };   // ~1 km north of x_pizza's hub (the directory row's)
  const r = await router({})({ url: CF + 'quoteOrder', method: 'POST', headers: { 'x-firebase-id-token': memberToken() },
    postData: JSON.stringify({ restaurant_id: 'x_pizza', entry_mode: 'app', mode: 'delivery', pin, items: [{ name: 'Carnivora', qty: 1 }] }) });
  assert.equal(r && r.status, 200, `premise: a priced quote (${r && r.status} ${r && r.body})`);
  const b = typeof r.body === 'string' ? JSON.parse(r.body) : r.body;
  assert.ok(b.ok === true && b.delivery, `premise: the envío is quoted ${JSON.stringify(b).slice(0, 200)}`);
  assert.equal(b.delivery.delivery_cents, 4500, 'the first band');
  assert.equal(b.delivery.promo_discount_cents, 0, '🔴 SBS-QUOTE-POLICY: no free delivery for a member — the order path forces it off (delivery-wire loadPricing)');
});

// Codex #138 r1 (both P2, stub laxer than prod): the favorites routes answer as the LIVE handler does (xpizza-functions/my-favorites.js,
// with its member-auth and platform-manifest RID_RE), in the handler's own ORDER — method, then the payload, then the token, then (on
// only) the restaurant's identity/name. The real side runs over an empty member world whose restaurants are the harness's provisioned
// two (fixtures.mjs PROV: x_pizza, la_musa — their identity/name seeded), so the 200 bodies meet the read_empty / set_on / set_off scenarios.
test('getMyFavorites / setFavorite: the fixture = the live handler over a method × payload × token × rid schedule (Codex #138)', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(new URL('../../xpizza-functions/x.js', import.meta.url).pathname);
  const H = req('./my-favorites.js');
  // rule 29 (asm15, 2e): the fake refs carry the Admin SDK's PATH API (toString / root / key, and a Query's .ref) — the member-auth
  // tombstone gate (lib/rtdb-gate pathOf) reads it exactly as in production; a laxer stub made the live handler answer 503
  const { withPath } = req('./test/_ref-path.js');
  const SEEDED = { x_pizza: 'X Pizza', la_musa: 'La Musa' };
  const empty = { exists: () => false, val: () => null, forEach: () => false };
  const db = { ref: (p) => { const r = withPath({
    once: async () => { const m = /^restaurants\/([^/]+)\/identity\/name$/.exec(p); const v = m && Object.hasOwn(SEEDED, m[1]) ? SEEDED[m[1]] : null; return { exists: () => v != null, val: () => v, forEach: () => false }; },
    orderByChild: () => ({ ref: r, limitToLast: () => ({ ref: r, once: async () => empty }) }),
    transaction: async (fn) => { fn(null); return { committed: true }; } }, p); return r; } };
  const { getMyFavorites, setFavorite } = H.makeMyFavorites({ getDatabase: () => db, checkRateLimit: async () => ({ allowed: true }),
    getAuth: () => ({ verifyIdToken: async (t) => (t === memberToken() ? { uid: 'u_ana', customer: true } : Promise.reject(new Error('bad'))) }) });
  const TOK = { member: memberToken(), none: undefined, foreign: 'nope' };
  const real = async (ep, method, qs, postData, tok) => {
    const u = new URL(CF + ep + qs), query = {};
    for (const k of new Set(u.searchParams.keys())) { const all = u.searchParams.getAll(k); query[k] = all.length > 1 ? all : all[0]; }
    let body; if (postData !== undefined) body = JSON.parse(postData);
    let out = null; const res = { set() {}, status: (s) => ({ json: (b) => { out = { status: s, body: b }; } }) };
    await (ep === 'getMyFavorites' ? getMyFavorites : setFavorite)({ method, query, body, rawBody: postData !== undefined ? Buffer.from(postData) : undefined,
      get: (h) => (h === 'x-firebase-id-token' ? tok : undefined) }, res);
    return out;
  };
  const fixture = (ep, method, qs, postData, tok, scenario) => {
    const r = memberExtra({ favorites: scenario })({ method, headers: tok === undefined ? {} : { 'x-firebase-id-token': tok }, ...(postData !== undefined ? { postData } : {}) }, new URL(CF + ep + qs));
    return r ? { status: r.status, body: typeof r.body === 'string' ? JSON.parse(r.body) : r.body } : 'unmapped';
  };
  let n = 0;
  for (const method of ['GET', 'POST', 'PUT']) for (const qs of ['?context=platform', '', '?context=x_pizza', '?context=platform&x=1', '?context=platform&context=platform'])
    for (const postData of [undefined, '{"a":1}']) for (const [tn, tok] of Object.entries(TOK)) {
      n++; assert.deepEqual(fixture('getMyFavorites', method, qs, postData, tok, 'read_empty'), await real('getMyFavorites', method, qs, postData, tok), `🔴 FAV-ORDER get ${method} ${qs} body=${postData} token=${tn}`);
    }
  const bodies = [{ context: 'platform', rid: 'x_pizza', on: true }, { context: 'platform', rid: 'la_musa', on: false }, { context: 'platform', rid: 'missing_shop', on: true },
    { context: 'platform', rid: 'missing_shop', on: false }, { context: 'platform', rid: '', on: true }, { context: 'platform', rid: '', on: false }, { context: 'platform', rid: 'X_PIZZA', on: true },
    { context: 'platform', rid: 'a', on: true }, { context: 'platform', rid: 'x'.repeat(41), on: false }, { context: 'platform', rid: 'x_pizza', on: true, extra: 1 }, { context: 'platform', rid: 'x_pizza' },
    { context: 'platform', rid: 'x_pizza', on: 'yes' }, { context: 'x_pizza', rid: 'x_pizza', on: true }, { rid: 'x_pizza', on: true }, [], 'x', null, {}];
  for (const method of ['POST', 'GET', 'PUT']) for (const b of bodies) for (const [tn, tok] of Object.entries(TOK)) {
    const pd = JSON.stringify(b); n++;
    assert.deepEqual(fixture('setFavorite', method, '', pd, tok, 'read_empty'), await real('setFavorite', method, '', pd, tok), `🔴 FAV-SET setFavorite ${method} ${pd} token=${tn}`);
  }
  assert.ok(n > 200, `premise: the schedule ran (${n})`);
});

// slot 11-18 (advisor): OW-rider24 ran with getMyFavorites UNMAPPED — riderFx built a bare memberExtra(). Every MEMBER-seeded owed /
// owed2 scene's own router answers the favorites read the signed-in app makes (a scene whose fixture is not on this tip is reported, not run).
test('owed / owed2: every MEMBER-seeded scene\'s router answers getMyFavorites (slot 11-18, OW-rider24)', async () => {
  const { OWED_SCENES } = await import('./scenes-owed.mjs'), { OWED2_SCENES } = await import('./scenes-owed2.mjs'), { MEMBER_SEED } = await import('./fixtures.mjs');
  const seed = MEMBER_SEED(), gaps = [], off = [];
  for (const sc of [...OWED_SCENES, ...OWED2_SCENES].filter((s) => s.seed === seed)) {
    let r; try { r = router(typeof sc.fixtures === 'function' ? sc.fixtures() : (sc.fixtures || {})); } catch (e) { if (/is not on this tip/.test(e.message)) { off.push(sc.name); continue; } throw e; }
    const res = await r({ method: 'GET', url: 'https://us-central1-xpizza-delivery.cloudfunctions.net/getMyFavorites?context=platform', headers: { 'x-firebase-id-token': memberToken() } });
    if (!res) gaps.push(sc.name);
  }
  console.log(`# FAV-MAPPED off-tip (not run here): ${off.join(', ') || 'none'}`);
  assert.deepEqual(gaps, [], '🔴 FAV-MAPPED: member scenes whose router leaves getMyFavorites unmapped');
});
