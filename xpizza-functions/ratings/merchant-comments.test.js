'use strict';
const { withPath } = require('../test/_ref-path');   // the SDK's path API on fake refs (Codex #404 P1)
// S-A(d) (NOTE-S-Ad-merchant-comments-build, approved 2026-11-02) — getMerchantRatingComments(rid, cursor), the P-1 merchant view.
// Orders from the REAL intake writers, the REAL fulfilment stamp (which now writes rating_index), the REAL rateOrderCore (v2 comment,
// edit, withdraw), the REAL deletion updater and a deleted_uids tombstone; authorization through the REAL access/membership
// resolveAccess + can(); an in-memory RTDB whose transactions run the updater first on null (Admin SDK) and whose orderByKey /
// startAfter / limitToFirst query logs every read, so the bounded-work claims are asserted, not assumed.
// Run: node ratings/merchant-comments.test.js
process.env.OTP_SALT = process.env.OTP_SALT || 'merchant-comments-test-salt-'.padEnd(40, 'x');
const assert = require('assert');
const path = require('path');
const FN = path.join(__dirname, '..');
const V2 = require('./rating-v2');
const { rateOrderCore } = require('./rate-order');
const { stampRatingFulfilment } = require('./rating-fulfilment');
const MC = require('./merchant-comments');
const { buildCreateOrderUpdates, attachCustomerAttribution } = require(path.join(FN, 'create-order-build'));
const { publishedTables } = require('../test/_published-tables');   // B5: tables as production serves them (the real publisher + resolver)
const { MENU_BY_RESTAURANT } = require(path.join(FN, 'menu-pricing'));

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { process.stderr.write('🔴 merchant-comments: FAILED — exited without completing (a hang)\n'); process.exitCode = 1; } });
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function fakeDb(seed = {}) {
  const tree = clone(seed); const reads = [];
  const parts = (p) => String(p).split('/').filter(Boolean);
  const get = (p) => parts(p).reduce((o, k) => (o == null ? undefined : o[k]), tree);
  const set = (p, v) => { const ks = parts(p); let o = tree; for (const k of ks.slice(0, -1)) { if (o[k] == null || typeof o[k] !== 'object') o[k] = {}; o = o[k]; } if (v === null || v === undefined) delete o[ks[ks.length - 1]]; else o[ks[ks.length - 1]] = clone(v); };
  const prune = (v) => { if (v === null || typeof v !== 'object') return v; if (Array.isArray(v)) return v.map(prune); const o = {}; for (const [k, x] of Object.entries(v)) { const p = prune(x); if (p !== null && p !== undefined && !(typeof p === 'object' && !Object.keys(p).length)) o[k] = p; } return o; };
  const snap = (v, ordered) => ({ exists: () => v != null, val: () => (v == null ? null : clone(v)),
    forEach: (cb) => { for (const [k, x] of (ordered || Object.entries(v || {}))) if (cb({ key: k, val: () => clone(x) }) === true) return true; return false; } });
  const ref = (p = '') => (withPath({
    get: async () => { reads.push({ kind: 'get', path: p }); return snap(get(p)); },
    once: async () => { reads.push({ kind: 'get', path: p }); return snap(get(p)); },
    set: async (v) => set(p, prune(v)), update: async (m) => { for (const [k, v] of Object.entries(m)) set(p ? `${p}/${k}` : k, prune(v)); },
    orderByKey: () => { const q = { after: undefined, first: undefined, ops: [] }; const api = {
      startAfter: (k) => { q.after = k; q.ops.push('startAfter'); return api; }, limitToFirst: (m) => { q.first = m; q.ops.push('limitToFirst'); return api; },
      once: async () => {
        reads.push({ kind: 'query', path: p, after: q.after, first: q.first, ops: q.ops.slice() });
        let rows = Object.entries(get(p) || {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        if (q.after !== undefined) rows = rows.filter(([k]) => k > q.after);
        if (q.first !== undefined) rows = rows.slice(0, q.first);
        return snap(rows.length ? Object.fromEntries(rows) : null, rows);
      } }; return api; },
    orderByChild: (c) => ({ equalTo: (v) => ({ once: async () => { const rows = Object.entries(get(p) || {}).filter(([, r]) => r && r[c] === v); return snap(rows.length ? Object.fromEntries(rows) : null); } }) }),
    transaction: async (fn) => {
      const actual = clone(get(p)) ?? null;
      let next = fn(null);
      if (next === undefined) return { committed: false, snapshot: snap(get(p)) };
      if (actual !== null) { next = fn(actual); if (next === undefined) return { committed: false, snapshot: snap(get(p)) }; }
      set(p, prune(next)); return { committed: true, snapshot: snap(get(p)) };
    },
  }, p));
  return { tree, reads, get, set, ref };
}

// the tenants (the access/membership facts resolveAccess reads): x_pizza and la_musa are separate brands
const g = { granted_at: 1, granted_by: 'x' };
const SEED = {
  brands: { x_pizza: { name: 'X', active: true, locations: { x_pizza: 'member' }, activation: { state: 'legacy', since: 1 } },
    la_musa: { name: 'M', active: true, locations: { la_musa: 'member' }, activation: { state: 'legacy', since: 1 } } },
  restaurants: { x_pizza: { identity: { brand_id: 'x_pizza' }, kitchen_staff: { cookX: true } }, la_musa: { identity: { brand_id: 'la_musa' } } },
  brand_members: { x_pizza: { owners: { ownerX: g }, managers: { x_pizza: { mgrX: g } } }, la_musa: { owners: { ownerM: g } } },
  dispatchers: { disp1: true },
};
const A = 'u_' + 'a'.repeat(24), B = 'u_' + 'b'.repeat(24);
const CUST = { [`tok-${A}`]: { uid: A, customer: true }, [`tok-${B}`]: { uid: B, customer: true } };
const verifyIdToken = async (t) => {
  if (CUST[t]) return CUST[t];
  if (t === 'hh') return { uid: 'dev1', handheld: true };
  if (/^[a-zA-Z0-9]+$/.test(t) && t !== 'bad') return { uid: t };
  throw new Error('bad token');
};
const usableCtx = (rid) => ({ usableAsIdentity: true, objects: Object.keys(MENU_BY_RESTAURANT[rid]).map((k, i) => ({ kind: 'dish', legacyKey: k, canonicalId: `${rid}-dish-${i}` })) });
async function place(db, uid, id, rid = 'x_pizza') {
  const body = rid === 'x_pizza' ? [{ name: 'Margherita', qty: 1 }] : [{ id: Object.keys(MENU_BY_RESTAURANT.la_musa)[0], name: 'x', qty: 1 }];
  const u = buildCreateOrderUpdates({ orderId: id, orderType: 'pickup', now: 1, trackingToken: 'tk' + id.slice(-4), total: 300, lat: null, lng: null,
    fields: { customer_name: 'Ana', customer_phone: '50499990000', items_text: '1x', notes: '', payment_method: 'cash' }, hubSnap: { hub_lat: 1, hub_lng: 2, restaurant_name: 'R', restaurant_phone: '1' },
    restaurantId: rid, priceBreakdown: { total_cents: 30000, subtotal_cents: 26087, tax_cents: 3913 }, facturaPriced: { items: null }, cashTenderedCents: 30000 });
  if (uid) attachCustomerAttribution(u, id, uid, { now: 1, total: 300, orderType: 'pickup', items_text: '1x', restaurantId: rid, items: body, tables: await publishedTables(rid) });
  await db.ref().update(u);
}
const fulfil = async (db, id, now) => { db.set(`orders/${id}/status`, 'delivered'); return stampRatingFulfilment(db, { orderId: id, status: 'delivered', eventTime: now }); };
const rate = (db, uid, body, now) => rateOrderCore(db, { body, idToken: `tok-${uid}`, now, verifyIdToken, resolveContext: async (rid) => usableCtx(rid) });
// a rated order, all through the real writers
async function rated(db, uid, id, { rid = 'x_pizza', at, comment, store = 5 }) {
  await place(db, uid, id, rid); await fulfil(db, id, at);
  const r = await rate(db, uid, { order_id: id, store, delivery: 1, ...(comment !== undefined ? { comment } : {}) }, at + 1000);
  assert.strictEqual(r.httpStatus, 200, `premise: rated ${id} — ${JSON.stringify(r.body)}`);
}

const rl = [];
const policyOk = (cfg) => !!cfg && Number.isSafeInteger(cfg.windowMs) && cfg.windowMs > 0 && Number.isSafeInteger(cfg.max) && cfg.max > 0;
const handler = (db, { limited = false, salt } = {}) => MC.makeMerchantRatingComments({ getDatabase: () => db, getAuth: () => ({ verifyIdToken }),
  checkRateLimit: async (_d, bucket, key, cfg) => { assert.ok(policyOk(cfg), `🔴 checkRateLimit(${bucket}) called without a valid policy — production fails OPEN there`); rl.push({ bucket, key, cfg }); return limited ? { allowed: false, retryAfterSec: 9 } : { allowed: true, retryAfterSec: 0 }; },
  salt: salt === undefined ? () => process.env.OTP_SALT : salt }).getMerchantRatingComments;
async function call(h, { token, query, method = 'GET', body } = {}) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  const req = { method, query: query || {}, body, headers, get: (k) => headers[String(k).toLowerCase()] };
  const res = { h: {}, set(k, v) { res.h[k] = v; return res; }, status(c) { res.code = c; return res; }, json(b) { res.body = b; return res; } };
  await h(req, res); return res;
}
const FORBIDDEN = /order|XPZ|LMS|owner|uid|delivery|token|dish|rated|edited|fulfil|state|rev|legacy|restaurant|_at\b|\b\d{13}\b/i;

(async () => {
  // ── 1. authorization: the caller's membership ON THAT rid (resolveAccess + can 'stats.read'), BEFORE any rating read ──
  {
    const db = fakeDb(SEED); await rated(db, A, 'XPZ-1', { at: 1000, comment: 'Muy rica' });
    const h = handler(db);
    for (const [who, tok, want] of [['an owner of x_pizza', 'ownerX', 200], ['a manager of x_pizza', 'mgrX', 200], ['the la_musa owner (an AUTHORIZED member of ANOTHER tenant)', 'ownerM', 403],
      ['a dispatcher', 'disp1', 403], ['x_pizza kitchen staff', 'cookX', 403], ['a stranger', 'nobody', 403], ['a customer', `tok-${A}`, 403], ['a handheld', 'hh', 403],
      ['a bad token', 'bad', 401], ['no token', null, 401]]) {
      const before = db.reads.filter((r) => /^(rating_index|ratings_v2)/.test(r.path)).length;
      const r = await call(h, { token: tok, query: { rid: 'x_pizza' } });
      assert.strictEqual(r.code, want, `🔴 ${who} ⇒ ${r.code} (want ${want}) ${JSON.stringify(r.body)}`);
      if (want !== 200) assert.strictEqual(db.reads.filter((x) => /^(rating_index|ratings_v2)/.test(x.path)).length, before, `🔴 ${who}: refused BEFORE any rating read`);
    }
    const out = fakeDb(SEED); const real = out.ref.bind(out); out.ref = (p) => (String(p).startsWith('brand_members') ? { once: async () => { throw new Error('outage'); }, get: async () => { throw new Error('outage'); } } : real(p));
    assert.strictEqual((await call(handler(out), { token: 'ownerX', query: { rid: 'x_pizza' } })).code, 503, 'a membership read outage ⇒ 503, never a lower role');
  }
  ok('authorization: owner / manager of THAT rid ⇒ 200; an authorized member of ANOTHER tenant, a dispatcher, kitchen staff, a stranger, a customer, a handheld ⇒ 403 with ZERO rating reads; a bad / missing token ⇒ 401; a membership outage ⇒ 503');

  // ── 2. strict request ──
  {
    const db = fakeDb(SEED); const h = handler(db);
    for (const q of [{}, { rid: 'X Pizza' }, { rid: 'x_pizza', page: '2' }, { rid: 'x_pizza', uid: A }, { rid: ['x_pizza', 'la_musa'] }, { rid: 'x_pizza', cursor: '!!' }, { rid: 'x_pizza', cursor: 'abc' }])
      assert.strictEqual((await call(h, { token: 'ownerX', query: q })).code, 400, `🔴 ${JSON.stringify(q)} ⇒ 400`);
    assert.strictEqual((await call(h, { token: 'ownerX', query: { rid: 'x_pizza' }, method: 'POST' })).code, 405);
    assert.strictEqual((await call(handler(db, { limited: true }), { token: 'ownerX', query: { rid: 'x_pizza' } })).code, 429, 'rate-limited per caller');
    assert.ok(rl.some((x) => x.bucket === 'merchant_rating_comments' && x.key === 'ownerX'), 'the limiter keys on the verified uid');
    assert.strictEqual((await call(handler(db, { salt: () => 'short' }), { token: 'ownerX', query: { rid: 'x_pizza' } })).code, 503, 'no usable OTP_SALT ⇒ 503 (fail closed)');
  }
  ok('strict request: GET only; exactly rid (+ optional cursor); malformed / extra keys ⇒ 400; per-uid rate limit ⇒ 429; no usable secret ⇒ 503');

  // ── 3. only LIVE comments of non-tombstoned owners, THIS rid, no identity — through the real writers ──
  {
    const db = fakeDb(SEED);
    await rated(db, A, 'XPZ-live', { at: 5000, comment: 'Excelente pizza', store: 5 });
    await rated(db, A, 'XPZ-edit', { at: 4000, comment: 'Primera versión', store: 3 });
    await rated(db, B, 'XPZ-wd', { at: 3000, comment: 'La retiré' });
    await rated(db, B, 'XPZ-del', { at: 2000, comment: 'Cuenta borrada' });
    await rated(db, B, 'XPZ-nocom', { at: 1500, store: 4 });                       // a rating with no comment
    await rated(db, A, 'XPZ-blank', { at: 1400, comment: '   ' });                 // whitespace only (parseRequest trims to empty)
    await rated(db, A, 'LMS-1', { rid: 'la_musa', at: 6000, comment: 'Otro tenant' });
    assert.strictEqual((await rate(db, B, { order_id: 'XPZ-wd', action: 'withdraw' }, 3500)).httpStatus, 200, 'premise: withdrawn');
    await V2.ratingRef(db, 'XPZ-del').transaction(V2.deletionUpdater({}));           // account deletion: redacted in place
    assert.strictEqual((await rate(db, A, { order_id: 'XPZ-edit', comment: 'Mejoró mucho', store: 4 }, 4500)).httpStatus, 200, 'premise: edited');
    // a foreign-rid node planted under x_pizza's index (a stale / corrupt entry) is never served
    db.set(`rating_index/x_pizza/${V2.indexKey(9000, 'LMS-1')}`, 'LMS-1');
    const r = await call(handler(db), { token: 'ownerX', query: { rid: 'x_pizza' } });
    assert.strictEqual(r.code, 200, JSON.stringify(r.body));
    assert.deepStrictEqual(r.body.comments, [{ comment: 'Excelente pizza', store: 5 }, { comment: 'Mejoró mucho', store: 4 }], '🔴 live comments only, newest fulfilment first, the EDITED text');
    assert.deepStrictEqual(Object.keys(r.body).sort(), ['comments', 'cursor', 'ok']);
    for (const c of r.body.comments) assert.deepStrictEqual(Object.keys(c).sort(), ['comment', 'store'], '🔴 exactly { comment, store }');
    assert.ok(!FORBIDDEN.test(JSON.stringify(r.body.comments)), `🔴 no identity / order / timestamp anywhere: ${JSON.stringify(r.body.comments)}`);
    assert.strictEqual(r.body.cursor, null, 'the index is exhausted ⇒ cursor null');
    assert.strictEqual(r.h['Cache-Control'], 'no-store');
    // the owner is tombstoned AFTER rating (deleted_uids, permanent) ⇒ gone on the next call, before any redaction ran
    db.set(`deleted_uids/${A}`, 5);
    const r2 = await call(handler(db), { token: 'mgrX', query: { rid: 'x_pizza' } });
    assert.deepStrictEqual(r2.body.comments, [], '🔴 a tombstoned owner\'s comments disappear immediately (readCountable)');
    const lm = await call(handler(fakeDb({ ...SEED, ...clone(db.tree), deleted_uids: {} })), { token: 'ownerM', query: { rid: 'la_musa' } });
    assert.deepStrictEqual(lm.body.comments, [{ comment: 'Otro tenant', store: 5 }], 'la_musa sees ONLY its own');
  }
  ok('content: ONLY live comments (withdrawn / deleted / tombstoned-owner / comment-less / blank excluded), the edited text, newest fulfilment first, a foreign-rid node under this index never served, exactly { comment, store } — no order id, identity, delivery, dish, date or key; each tenant sees only its own');

  // ── 4. bounded work + the opaque, bound cursor ──
  {
    const db = fakeDb(SEED);
    for (let i = 0; i < 25; i++) await rated(db, A, `XPZ-c${String(i).padStart(2, '0')}`, { at: 100000 - i * 10, comment: `c${i}` });
    // 500 STALE entries (no node) fulfilled earlier: sparse pages must advance the cursor without a full-history scan
    for (let i = 0; i < 500; i++) db.set(`rating_index/x_pizza/${V2.indexKey(50000 - i, `XPZ-s${i}`)}`, `XPZ-s${i}`);
    for (let i = 0; i < 3; i++) await rated(db, B, `XPZ-o${i}`, { at: 1000 - i, comment: `o${i}` });   // live comments BEHIND the stale run
    const h = handler(db);
    let cursor = null; const seen = []; let calls = 0; const perCall = [];
    do {
      const mark = db.reads.length;
      const r = await call(h, { token: 'ownerX', query: { rid: 'x_pizza', ...(cursor ? { cursor } : {}) } });
      assert.strictEqual(r.code, 200, JSON.stringify(r.body)); calls++;
      const rs = db.reads.slice(mark);
      const q = rs.filter((x) => x.kind === 'query');
      assert.strictEqual(q.length, 1, 'ONE index query per call'); assert.strictEqual(q[0].path, 'rating_index/x_pizza'); assert.strictEqual(q[0].first, MC.CANDIDATES);
      perCall.push(rs.filter((x) => x.path.startsWith('ratings_v2/')).length);
      assert.ok(r.body.comments.length <= MC.PAGE, 'at most PAGE comments');
      seen.push(...r.body.comments.map((c) => c.comment));
      cursor = r.body.cursor;
      assert.ok(calls < 40, '🔴 the cursor must terminate');
    } while (cursor);
    assert.deepStrictEqual(seen, [...Array.from({ length: 25 }, (_, i) => `c${i}`), 'o0', 'o1', 'o2'], '🔴 every live comment once, in order, across pages — incl. those BEHIND 500 stale entries');
    assert.ok(perCall.every((k) => k <= MC.CANDIDATES), `🔴 ≤ CANDIDATES node reads per call (${perCall})`);
    assert.ok(calls >= Math.ceil(528 / MC.CANDIDATES), 'the 500 stale entries were walked page by page (empty pages advance the cursor)');

    // the cursor is bound to { rid, uid } and authenticated
    const first = await call(h, { token: 'ownerX', query: { rid: 'x_pizza' } });
    const c1 = first.body.cursor; assert.ok(c1, 'premise: a continuation cursor');
    assert.strictEqual((await call(h, { token: 'mgrX', query: { rid: 'x_pizza', cursor: c1 } })).code, 400, '🔴 another USER\'s cursor ⇒ 400');
    const dbM = fakeDb({ ...SEED, brand_members: { ...SEED.brand_members, la_musa: { owners: { ownerM: g, ownerX: g } } } });
    assert.strictEqual((await call(handler(dbM), { token: 'ownerX', query: { rid: 'la_musa', cursor: c1 } })).code, 400, '🔴 a cursor from another RID ⇒ 400 (same caller, authorized there)');
    const raw = Buffer.from(c1, 'base64url'); raw[raw.length - 1] ^= 1;
    assert.strictEqual((await call(h, { token: 'ownerX', query: { rid: 'x_pizza', cursor: raw.toString('base64url') } })).code, 400, '🔴 a tampered cursor ⇒ 400');
    assert.strictEqual((await call(handler(db, { salt: () => 'another-salt-'.padEnd(40, 'y') }), { token: 'ownerX', query: { rid: 'x_pizza', cursor: c1 } })).code, 400, 'a rotated OTP_SALT invalidates cursors (harmless: short-lived)');
    assert.notStrictEqual((await call(h, { token: 'ownerX', query: { rid: 'x_pizza' } })).body.cursor, c1, 'sealing is randomized (no stable token to correlate)');
  }
  ok(`bounded: ONE index query of ${MC.CANDIDATES} keys per call, ≤ ${MC.CANDIDATES} node reads, ≤ ${MC.PAGE} comments; 500 stale entries walked page by page (empty pages still advance) — every live comment exactly once, in order; the cursor is sealed (no order id), bound to { rid, uid }, tamper-evident, and void after an OTP_SALT rotation`);

  // ── 5. the index writer: idempotent, healed on 'kept', never for a deleted node ──
  {
    const db = fakeDb(SEED); await place(db, A, 'XPZ-ix');
    assert.strictEqual(await fulfil(db, 'XPZ-ix', 7000), 'stamped');
    const key = V2.indexKey(7000, 'XPZ-ix');
    assert.deepStrictEqual(db.get('rating_index/x_pizza'), { [key]: 'XPZ-ix' }, 'the stamp writes the index entry (rid + fulfilled_at from the committed node)');
    db.set('rating_index/x_pizza', null);                                       // a crash between the stamp and the index write
    assert.strictEqual(await fulfil(db, 'XPZ-ix', 9999), 'kept', 'premise: the retry keeps the first stamp');
    assert.deepStrictEqual(db.get('rating_index/x_pizza'), { [key]: 'XPZ-ix' }, '🔴 the retry (kept) HEALS the entry, keyed by the ORIGINAL fulfilment');
    await fulfil(db, 'XPZ-ix', 9999);
    assert.strictEqual(Object.keys(db.get('rating_index/x_pizza')).length, 1, 'idempotent: no duplicate');
    await place(db, A, 'XPZ-dx'); await fulfil(db, 'XPZ-dx', 8000); db.set('rating_index/x_pizza', null);
    await V2.ratingRef(db, 'XPZ-dx').transaction(V2.deletionUpdater({}));
    await fulfil(db, 'XPZ-dx', 8100);
    assert.ok(!db.get('rating_index/x_pizza'), 'a deleted node is never (re-)indexed');
    for (const [why, args] of [['a bad id', [7000, '../x']], ['a non-integer time', [1.5, 'XPZ-1']], ['a negative time', [-1, 'XPZ-1']]]) assert.strictEqual(V2.indexKey(...args), null, why);
    assert.ok(V2.INDEX_KEY_RE.test(key) && key.length === 13 + 1 + 'XPZ-ix'.length);
  }
  ok('the index writer: the fulfilment stamp indexes from the COMMITTED node; a retry (kept) heals a lost entry under the ORIGINAL key; idempotent; a deleted node is never indexed');

  // ── 6. Codex run 3: the cursor, DETERMINISTICALLY — sealed (not an encoding), bound, tamper-evident, and sized for the largest payload ──
  {
    const { deriveKey, seal, open } = MC._cursor;
    const key = deriveKey(process.env.OTP_SALT), other = deriveKey('another-salt-'.padEnd(40, 'z'));
    const k = `${'1'.repeat(13)}-XPZ-00042`;
    const c = seal(key, { v: 1, rid: 'x_pizza', uid: 'ownerX', k });
    assert.strictEqual(open(key, c, 'x_pizza', 'ownerX'), k, 'round-trip');
    const raw = Buffer.from(c, 'base64url');
    const plainBytes = Buffer.from(JSON.stringify({ v: 1, rid: 'x_pizza', uid: 'ownerX', k }), 'utf8');
    assert.notDeepStrictEqual(raw.subarray(28), plainBytes, '🔴 the body is CIPHERTEXT, not the plaintext encoding');
    assert.notStrictEqual(c, plainBytes.toString('base64url')); assert.ok(raw.subarray(28).indexOf(Buffer.from('XPZ-00042')) < 0, 'the order id bytes do not appear in clear');
    for (const [why, args] of [['the wrong key', [other, c, 'x_pizza', 'ownerX']], ['the wrong rid', [key, c, 'la_musa', 'ownerX']], ['the wrong uid', [key, c, 'x_pizza', 'mgrX']]])
      assert.strictEqual(open(...args), null, `🔴 ${why} ⇒ refused`);
    for (let i = 0; i < raw.length; i += 7) { const t = Buffer.from(raw); t[i] ^= 1; assert.strictEqual(open(key, t.toString('base64url'), 'x_pizza', 'ownerX'), null, `🔴 a tampered byte at ${i} ⇒ refused`); }
    assert.notStrictEqual(seal(key, { v: 1, rid: 'x_pizza', uid: 'ownerX', k }), c, 'a fresh IV each seal');
    // the BOUNDARY: the longest rid, a 128-char uid (worst-case JSON escaping too) and a 64-char order id ⇒ accepted by CURSOR_RE and round-trips
    const longK = `${'9'.repeat(13)}-${'O'.repeat(64)}`;
    for (const uid of ['U'.repeat(128), '\u0001'.repeat(128)]) {
      const big = seal(key, { v: 1, rid: 'r'.repeat(40), uid, k: longK });
      assert.ok(MC.CURSOR_RE.test(big), `🔴 the largest cursor (${big.length} chars) is accepted (bound ${MC.MAX_CURSOR_CHARS})`);
      assert.strictEqual(open(key, big, 'r'.repeat(40), uid), longK, 'and round-trips');
    }
    assert.ok(!MC.CURSOR_RE.test('A'.repeat(MC.MAX_CURSOR_CHARS + 1)), 'one char beyond the derived bound is refused');
    // and through the HANDLER: a 128-char member uid gets page 2 (Codex: page 2 returned 400 before)
    const UIDL = 'Q'.repeat(128);
    const db = fakeDb({ ...SEED, brand_members: { ...SEED.brand_members, x_pizza: { owners: { ownerX: g, [UIDL]: g }, managers: SEED.brand_members.x_pizza.managers } } });
    for (let i = 0; i < 70; i++) db.set(`rating_index/x_pizza/${V2.indexKey(50000 - i, `XPZ-${'z'.repeat(50)}${String(i).padStart(4, '0')}`)}`, `XPZ-${'z'.repeat(50)}${String(i).padStart(4, '0')}`);
    const p1 = await call(handler(db), { token: UIDL, query: { rid: 'x_pizza' } });
    assert.strictEqual(p1.code, 200, JSON.stringify(p1.body)); assert.ok(p1.body.cursor, 'premise: a continuation');
    const p2 = await call(handler(db), { token: UIDL, query: { rid: 'x_pizza', cursor: p1.body.cursor } });
    assert.strictEqual(p2.code, 200, `🔴 page 2 for a 128-char uid + long order ids ⇒ ${p2.code} ${JSON.stringify(p2.body)}`);
  }
  ok('Codex run 3: the cursor — round-trips; its body is ciphertext (≠ the plaintext encoding, no order-id bytes in clear); the wrong key / rid / uid ⇒ refused; EVERY tampered byte position ⇒ refused; a fresh IV per seal; the length bound is DERIVED from the largest payload (128-char uid at worst-case escaping, 40-char rid, 64-char order id) and page 2 works through the handler for such a caller');

  // ════ Calificaciones v2 S2 (PLAN-3a-merchant-reviews-v2 r6.1 §2, r6.2 §1 + §3, r5 §2): v1 serves the PRE-cut-over band only.
  // A node is served iff post_cutover !== true AND disclosure !== 1 AND (no cut-over exists, or rated_at < cut-over − 1 h). Every rating
  // below is written by the REAL rateOrder and the cut-over by the REAL config writer; nothing is hand-seeded on a rating node. ════
  const RC = require('./ratings-config');
  const H = 60 * 60 * 1000, C = 50 * H, M = RC.CUTOVER_MARGIN_MS;
  const ACK = { at: 1_700_000_000_000, by: 'owner', policy_url: 'https://sherpa.example/privacidad' };
  const enable = async (db, stamp = C) => { const r = await RC.writeRatingsConfig(db, { payload: { disclosure_v: 1, policy_ack: ACK }, stamp }); assert.strictEqual(r.ok, true, 'premise: the real config writer enabled disclosure'); };
  // a rating first submitted at `at` (fulfilled 1 h before), through the real writers; disclosure asks for the stamp
  async function ratedAt(db, uid, id, at, { comment, store = 4, disclosure } = {}) {
    await place(db, uid, id); await fulfil(db, id, at - H);
    const r = await rate(db, uid, { order_id: id, store, comment, ...(disclosure !== undefined ? { disclosure } : {}) }, at);
    assert.strictEqual(r.httpStatus, 200, `premise: rated ${id} — ${JSON.stringify(r.body)}`);
  }
  const texts = async (h, tok = 'ownerX') => { const r = await call(h, { token: tok, query: { rid: 'x_pizza' } }); assert.strictEqual(r.code, 200, `premise: v1 answered 200 (${JSON.stringify(r.body)})`); return r.body.comments.map((c) => c.comment).sort(); };
  const CUT_LEAF = `${RC.PATH}/disclosure_cutover_at`;
  const cutReads = (db) => db.reads.filter((r) => r.path === CUT_LEAF).length;

  // ── 30. before go-live (no cut-over): v1 is unchanged — every anonymous comment served ──
  {
    const db = fakeDb(SEED);
    await ratedAt(db, A, 'XPZ-g1', 10 * H, { comment: 'Antes uno' });
    await ratedAt(db, B, 'XPZ-g2', 49.5 * H, { comment: 'Antes dos', disclosure: 1 });   // dark: disclosure asked but not stamped
    assert.deepStrictEqual(await texts(handler(db)), ['Antes dos', 'Antes uno'], 'before go-live: v1 unchanged — every anonymous comment is served');
  }
  ok('S2: before go-live (no cut-over at either read) v1 serves exactly what it served before');

  // ── 31. after go-live: v1 never returns a post-cut-over rating, whatever its disclosure ──
  {
    const db = fakeDb(SEED);
    await ratedAt(db, A, 'XPZ-pre', C - 3 * H, { comment: 'Anónimo previo' });
    await enable(db);
    await ratedAt(db, A, 'XPZ-p0', C + H, { comment: 'Posterior sin nombre', disclosure: 0 });
    await ratedAt(db, B, 'XPZ-p1', C + 2 * H, { comment: 'Posterior con nombre', disclosure: 1 });
    assert.deepStrictEqual(await texts(handler(db)), ['Anónimo previo'], 'v1 never returns a post-cutover rating: pre served; post disclosure 0 and 1 absent');
  }
  ok('S2: after go-live v1 serves only the pre-cut-over band; post-cut-over ratings (disclosed or not) never appear');

  // ── 32. the margin edge (r6.1 P1-1): rated_at = cut-over − margin − 1 ⇒ served; = cut-over − margin exactly ⇒ not ──
  {
    const db = fakeDb(SEED);
    await ratedAt(db, A, 'XPZ-e1', C - M - 1, { comment: 'Justo antes del margen' });
    await ratedAt(db, B, 'XPZ-e2', C - M, { comment: 'En el margen' });
    await ratedAt(db, A, 'XPZ-e3', C - 1, { comment: 'Un ms antes' });
    await enable(db);
    assert.deepStrictEqual(await texts(handler(db)), ['Justo antes del margen'], 'the margin edge: cutover − MARGIN − 1 in v1; cutover − MARGIN exactly (and later) NOT in v1');
  }
  ok('S2: the 1 h margin — rated_at < cut-over − 1 h served; the boundary and the last hour are never served');

  // ── 33. r6.2: a STAMPED rating whose instance clock was slow (rated_at in the pre band) is never served ──
  {
    const db = fakeDb(SEED);
    await enable(db);
    await ratedAt(db, A, 'XPZ-sk', C - 3 * H, { comment: 'Reloj atrasado' });   // written AFTER activation by a 3 h slow instance
    assert.strictEqual(db.get('ratings_v2/XPZ-sk/post_cutover'), true, 'premise: the writer stamped it');
    assert.deepStrictEqual(await texts(handler(db)), [], 'v1 never serves a post_cutover-stamped rating (skewed clock, pre-band rated_at)');
    // a rating written during a config OUTAGE before go-live is stamped too: never served by v1, even with no cut-over
    const g = fakeDb(SEED);
    await place(g, A, 'XPZ-out'); await fulfil(g, 'XPZ-out', H);
    const out = { ...g, ref: (p) => (String(p).startsWith(RC.PATH) ? { ...g.ref(p), get: async () => { throw new Error('outage'); }, once: async () => { throw new Error('outage'); } } : g.ref(p)) };
    assert.strictEqual((await rateOrderCore(out, { body: { order_id: 'XPZ-out', store: 3, comment: 'Durante la caída' }, idToken: `tok-${A}`, now: 2 * H, verifyIdToken, resolveContext: async (rid) => usableCtx(rid) })).httpStatus, 200, 'premise: written during the outage');
    assert.deepStrictEqual(await texts(handler(g)), [], 'v1 never serves a post_cutover-stamped rating (written during a config outage, before go-live)');
  }
  ok('S2 (r6.2): the post_cutover stamp wins — a skewed-clock or outage-written rating is never served by v1');

  // ── 34. an edit never crosses the line: a pre-cut-over rating re-rated after the cut-over stays in v1 (the basis is rated_at) ──
  {
    const db = fakeDb(SEED);
    await ratedAt(db, A, 'XPZ-ed', C - 3 * H, { comment: 'Versión uno' });
    await enable(db);
    assert.strictEqual((await rate(db, A, { order_id: 'XPZ-ed', comment: 'Versión dos', disclosure: 1 }, C + H)).httpStatus, 200, 'premise: re-rated after the cut-over');
    assert.deepStrictEqual(await texts(handler(db)), ['Versión dos'], 'an edit never crosses the line: a pre-cutover rating re-rated after stays in v1');
  }
  ok('S2: an edit after the cut-over never moves a rating out of the pre band (rated_at, not edited_at)');

  // ── 35. fail closed: the cut-over read throws, or the stored cut-over is malformed ⇒ 503, never a page ──
  {
    for (const bad of ['x', 0, -1, 1.5]) {
      const db = fakeDb(SEED);
      await ratedAt(db, A, 'XPZ-m', 10 * H, { comment: 'Anónimo' });
      db.set(RC.PATH, { disclosure_v: 1, policy_ack: ACK, disclosure_cutover_at: bad });   // a state the real writer never produces
      const r = await call(handler(db), { token: 'ownerX', query: { rid: 'x_pizza' } });
      assert.deepStrictEqual([r.code, r.body.reason], [503, 'unavailable'], `a malformed cutover (${JSON.stringify(bad)}) at the first read ⇒ 503`);
    }
    const db = fakeDb(SEED);
    await ratedAt(db, A, 'XPZ-t', 10 * H, { comment: 'Anónimo' });
    const real = db.ref.bind(db);
    db.ref = (p) => (p === CUT_LEAF ? { once: async () => { throw new Error('outage'); }, get: async () => { throw new Error('outage'); } } : real(p));
    const r = await call(handler(db), { token: 'ownerX', query: { rid: 'x_pizza' } });
    assert.deepStrictEqual([r.code, r.body.reason], [503, 'unavailable'], 'v1 fails closed: the cutover read throws ⇒ 503, never 200');
  }
  ok('S2: v1 fails closed — an unreadable or malformed cut-over ⇒ 503');

  // ── 36. in-flight activation (r6.1 P1-2): absent at the first read, committed DURING the candidate reads ⇒ the re-read sees it ──
  {
    const db = fakeDb(SEED);
    await ratedAt(db, A, 'XPZ-if1', C - 3 * H, { comment: 'Previo' });
    await ratedAt(db, B, 'XPZ-if2', C - 30 * 60 * 1000, { comment: 'En la última media hora' });   // no stamp: written before activation
    const real = db.ref.bind(db); let armed = true;
    db.ref = (p) => {
      if (armed && String(p).startsWith('ratings_v2/')) { armed = false; return { ...real(p), once: async (...a) => { await enable(db); return real(p).once(...a); } }; }
      return real(p);
    };
    assert.deepStrictEqual(await texts(handler(db)), ['Previo'], 'in-flight activation: the re-read sees the cutover and drops the margin-band candidate');
    // and a call whose re-read finds a MALFORMED cut-over ⇒ 503
    const g = fakeDb(SEED);
    await ratedAt(g, A, 'XPZ-if3', 10 * H, { comment: 'Previo' });
    const rg = g.ref.bind(g); let arm2 = true;
    g.ref = (p) => { if (arm2 && String(p).startsWith('ratings_v2/')) { arm2 = false; g.set(RC.PATH, { disclosure_v: 1, policy_ack: ACK, disclosure_cutover_at: 'x' }); } return rg(p); };
    const r = await call(handler(g), { token: 'ownerX', query: { rid: 'x_pizza' } });
    assert.strictEqual(r.code, 503, 'a malformed cutover at the RE-read ⇒ 503');
  }
  ok('S2: an activation committed during the scan is caught by the post-scan re-read (the rule applied to the read candidates); a malformed re-read ⇒ 503');

  // ── 37. absence is never cached; a valid cut-over is memoized — the read bounds (r6.2 §3) asserted by a read spy ──
  {
    const db = fakeDb(SEED);
    await ratedAt(db, A, 'XPZ-b1', C - 3 * H, { comment: 'Previo' });
    await ratedAt(db, B, 'XPZ-b2', C - 30 * 60 * 1000, { comment: 'Margen' });
    const h = handler(db);
    let r0 = cutReads(db);
    assert.deepStrictEqual(await texts(h), ['Margen', 'Previo'], 'premise: call 1 before go-live serves both');
    assert.strictEqual(cutReads(db) - r0, 2, 'read bounds: before activation (absent at both reads) ⇒ +2 leaf reads');
    await enable(db);
    r0 = cutReads(db);
    assert.deepStrictEqual(await texts(h), ['Previo'], 'absence never cached: call 2 after activation applies the rule');
    assert.strictEqual(cutReads(db) - r0, 1, 'read bounds: after activation, cold (no memo) ⇒ +1');
    r0 = cutReads(db);
    assert.deepStrictEqual(await texts(h), ['Previo'], 'premise: call 3 still applies the rule');
    assert.strictEqual(cutReads(db) - r0, 0, 'read bounds: after activation, memoized ⇒ +0');
    // absent at the first read, present at the re-read ⇒ +2, then memoized
    const g = fakeDb(SEED);
    await ratedAt(g, A, 'XPZ-b3', C - 3 * H, { comment: 'Previo' });
    const rg = g.ref.bind(g); let arm = true;
    g.ref = (p) => { if (arm && String(p).startsWith('ratings_v2/')) { arm = false; return { ...rg(p), once: async (...a) => { await enable(g); return rg(p).once(...a); } }; } return rg(p); };
    const hg = handler(g);
    r0 = cutReads(g); await texts(hg);
    assert.strictEqual(cutReads(g) - r0, 2, 'read bounds: absent at the first read, present at the re-read ⇒ +2');
    r0 = cutReads(g); await texts(hg);
    assert.strictEqual(cutReads(g) - r0, 0, 'read bounds: the re-read\'s valid cutover is memoized ⇒ +0 next');
  }
  ok('S2 (r6.2 §3): absence is never cached; read bounds +2 (absent) / +1 (cold, present) / +0 (memoized) / +2 then memoized');

  // ── 38. r5 §2 + Codex r1 P1: the real writer can store disclosure 1 ONLY with post_cutover — so v1's disclosure skip is defence in
  //        depth behind the stamp. Every config the writer can read (the real enable, and raw ones it never produces: v1 with no
  //        cut-over, a malformed cut-over) ⇒ a disclosure-1 request is either stored 0 or stamped; v1 serves neither a disclosed row ──
  {
    for (const [label, cfg] of [['the real enable', null], ['v1 + ack, no cut-over (raw)', { disclosure_v: 1, policy_ack: ACK }], ['a malformed cut-over (raw)', { disclosure_v: 1, policy_ack: ACK, disclosure_cutover_at: 'x' }]]) {
      const db = fakeDb(SEED);
      if (cfg) db.set(RC.PATH, cfg); else await enable(db);
      await ratedAt(db, A, 'XPZ-ds', C + H, { comment: 'Pidió nombre', disclosure: 1 });
      const nd = { d: db.get('ratings_v2/XPZ-ds/disclosure'), p: db.get('ratings_v2/XPZ-ds/post_cutover') };
      assert.ok(nd.d === 0 || nd.p === true, `disclosed ⇒ stamped (${label}): ${JSON.stringify(nd)}`);
      if (nd.d === 1) assert.deepStrictEqual(await texts(handler(db)), [], `a disclosed rating is never served by v1 (${label})`);
    }
  }
  ok('S2 (r5 §2): the real writer never stores a disclosed rating without post_cutover; a disclosed rating never reaches v1');

  FINISHED = true;
  console.log(`merchant-comments: OK (${n})`);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\n`); process.stderr.write(`merchant-comments: FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });
