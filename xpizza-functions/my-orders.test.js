'use strict';
const { withPath } = require('./test/_ref-path');   // the SDK's path API on fake refs (Codex #404 P1)
// NOTE-getMyOrders (approved 2026-11-01) — the capp «Pedidos» history read, getMyOrders. History entries come from the REAL writers
// (create-order-build.attachCustomerAttribution at intake, materialize.buildMaterializeUpdates at confirm, claim-order.claimOrderCore)
// and statuses from the REAL status-mirror decision; the handler runs over an in-memory RTDB whose ordered queries match production
// (orderByChild sorts by the child then the key; endBefore(value, key) is strict; limitToLast). Every read is logged, so "ONE
// bounded query, no fan-out" is asserted, not assumed. Run: node my-orders.test.js
process.env.OTP_SALT = process.env.OTP_SALT || 'my-orders-test-salt-'.padEnd(40, 'x');
const assert = require('assert');
const { makeMyOrders } = require('./my-orders');
const { attachCustomerAttribution } = require('./create-order-build');
const { buildMaterializeUpdates } = require('./materialize');
const { claimOrderCore } = require('./claim-order');
const { decideStatusMirror } = require('./status-mirror');
const { MENU_BY_RESTAURANT } = require('./menu-pricing');
const { codeTables } = require('./test/_code-tables');   // B5: the recipe writer takes tables that state their pair — the code seed's here

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { process.stderr.write('🔴 my-orders: FAILED — exited without completing (a hang)\n'); process.exitCode = 1; } });
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function fakeDb() {
  const tree = {}; const reads = []; const failGets = new Set();   // failGets: paths whose leaf read rejects (a transport failure)
  const parts = (p) => String(p).split('/').filter(Boolean);
  const get = (p) => parts(p).reduce((o, k) => (o == null ? undefined : o[k]), tree);
  const set = (p, v) => { const ks = parts(p); let o = tree; for (const k of ks.slice(0, -1)) { if (o[k] == null || typeof o[k] !== 'object') o[k] = {}; o = o[k]; } if (v === null || v === undefined) delete o[ks[ks.length - 1]]; else o[ks[ks.length - 1]] = clone(v); };
  const snapOf = (v, ordered = null) => { const c = clone(v); return {
    exists: () => c != null, val: () => (c == null ? null : clone(c)),
    forEach: (cb) => { for (const [k, x] of (ordered || Object.entries(c || {}))) { if (cb({ key: k, val: () => clone(x) }) === true) return true; } return false; },
  }; };
  // RTDB orderByChild ordering: null/absent < false < true < numbers < strings < objects, ties by key (lexicographic)
  const rank = (v) => (v == null ? 0 : v === false ? 1 : v === true ? 2 : typeof v === 'number' ? 3 : typeof v === 'string' ? 4 : 5);
  const cmp = (a, b) => (rank(a.v) - rank(b.v)) || (a.v < b.v ? -1 : a.v > b.v ? 1 : 0) || (a.k < b.k ? -1 : a.k > b.k ? 1 : 0);
  const query = (p, child) => {
    const q = { end: null, last: null, ops: [] };
    const api = {
      endBefore: (v, k) => { q.end = { v: v === undefined ? null : v, k }; q.ops.push('endBefore'); return api; },
      limitToLast: (m) => { q.last = m; q.ops.push('limitToLast'); return api; },
      once: async () => {
        reads.push({ kind: 'query', path: p, child, end: q.end, last: q.last, ops: q.ops.slice() });
        let rows = Object.entries(get(p) || {}).map(([k, x]) => ({ k, x, v: x && typeof x === 'object' ? x[child] : undefined }));
        rows.sort((a, b) => cmp({ v: a.v, k: a.k }, { v: b.v, k: b.k }));
        if (q.end) rows = rows.filter((r) => cmp({ v: r.v, k: r.k }, { v: q.end.v, k: q.end.k }) < 0);
        if (q.last != null) rows = rows.slice(Math.max(0, rows.length - q.last));
        return snapOf(Object.fromEntries(rows.map((r) => [r.k, r.x])), rows.map((r) => [r.k, r.x]));
      },
    };
    return api;
  };
  // Firebase REJECTS undefined anywhere in a written value (set / update / a transaction's result) — it never drops the key
  // (Codex #888 P3: JSON cloning hid a writer that emitted `pickup_time: undefined`). null stays legal (a delete).
  const noUndef = (v, at, op) => {
    if (v === undefined) throw new Error(`Reference.${op} failed: value argument contains undefined in property '${String(at).split('/').filter(Boolean).join('.')}'`);
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) noUndef(x, `${at}/${k}`, op);
  };
  const ref = (p = '') => (withPath({
    get: async () => { reads.push({ kind: 'get', path: p }); if (failGets.has(p)) throw new Error('read failed'); return snapOf(get(p)); },
    once: async () => { reads.push({ kind: 'get', path: p }); if (failGets.has(p)) throw new Error('read failed'); return snapOf(get(p)); },
    set: async (v) => { noUndef(v, p, 'set'); set(p, v); }, update: async (m) => { noUndef(m, p, 'update'); for (const [k, v] of Object.entries(m)) set(p ? `${p}/${k}` : k, v); },
    transaction: async (fn) => { const next = fn(clone(get(p)) ?? null); if (next === undefined) return { committed: false, snapshot: snapOf(get(p)) }; noUndef(next, p, 'transaction'); set(p, next); return { committed: true, snapshot: snapOf(get(p)) }; },
    orderByChild: (c) => query(p, c),
  }, p));
  return { tree, reads, failGets, get, set, ref };
}

const A = 'u_' + 'a'.repeat(24), B = 'u_' + 'b'.repeat(24);
const TOK = { [`tok-${A}`]: { uid: A, customer: true }, [`tok-${B}`]: { uid: B, customer: true }, 'tok-staff': { uid: 'staff1' } };
const auth = { verifyIdToken: async (t) => { if (!TOK[t]) throw new Error('bad token'); return TOK[t]; } };
// the D4-a context, in the shape the context source produces, whose legacyKeys are each brand's REAL menu keys (itemPricingKey:
// the dish NAME for x_pizza, the dish ID for la_musa) — so the per-brand key shape is exercised, never hand-guessed
const cidOf = (rid, k) => `${rid}-dish-${Object.keys(MENU_BY_RESTAURANT[rid]).indexOf(k)}`;
const usableCtx = (rid) => ({ availability: 'available', attached: true, usableAsIdentity: true,
  objects: Object.keys(MENU_BY_RESTAURANT[rid]).map((k) => ({ kind: 'dish', legacyKey: k, canonicalId: cidOf(rid, k) })) });
const withIds = (rid, items) => items.map((l) => ({ ...l, dish_id: cidOf(rid, l.key) }));
function harness(db, { limitedFor = () => false, contextFor = usableCtx } = {}) {
  const rl = []; const ctxCalls = [];
  const { getMyOrders } = makeMyOrders({ getDatabase: () => db, getAuth: () => auth,
    checkRateLimit: async (_db, bucket, key) => { rl.push({ bucket, key }); return limitedFor(key) ? { allowed: false, retryAfterSec: 7 } : { allowed: true, retryAfterSec: 0 }; },
    resolveContext: async (rid) => { ctxCalls.push(rid); return contextFor(rid); } });
  const call = async ({ method = 'GET', token, query = { context: 'platform' }, body, rawBody } = {}) => {
    const headers = token ? { 'x-firebase-id-token': token } : {};
    const req = { method, query, body, rawBody, headers, ip: '9.9.9.9', get: (h) => headers[String(h).toLowerCase()] };
    const res = { h: {}, set(k, v) { res.h[k] = v; return res; }, status(c) { res.code = c; return res; }, json(b) { res.body = b; return res; } };
    await getMyOrders(req, res); return res;
  };
  return { call, rl, ctxCalls };
}
// the REAL writers
const intake = async (db, uid, id, { now, items = [{ name: 'Margherita', qty: 1 }], status = 'new', rid = 'x_pizza', total = 250 } = {}) => {
  const u = { [`orders/${id}`]: { status, restaurant_id: rid } };
  attachCustomerAttribution(u, id, uid, { now, total, orderType: 'delivery', items_text: `${items.length}x Pizza`, restaurantId: rid, tables: codeTables(rid), items });
  await db.ref().update(u);
};
const confirm = async (db, uid, id, { now }) => {
  const order = { customer_uid: uid, total: 410, order_type: 'pickup', items_text: '1x Hawaiana', restaurant_id: 'x_pizza', payment_method: 'online',
    reorder_items: [{ key: 'Margherita', qty: 2 }], status: 'pending_payment' };
  const u = buildMaterializeUpdates({ orderId: id, order, trackingToken: 'trk' + id.slice(-6), now, restaurant: 'x_pizza', paymentMethod: 'online' });
  await db.ref().update(Object.fromEntries(Object.entries(u).filter(([k]) => k.startsWith('user_orders/'))));
};
const mirror = async (db, uid, id, status) => { const d = decideStatusMirror(id, uid, db.get(`user_orders/${uid}/${id}`) != null, status); if (d) await db.ref(d.path).set(d.value); };

(async () => {
  // ── 1. member-only: token in the x-firebase-id-token HEADER; non-customer / bad / missing ⇒ 401; a tombstone ⇒ 403 ──
  {
    const db = fakeDb(); const { call } = harness(db);
    await intake(db, A, 'XPZ-1', { now: 1000 });
    for (const [why, o] of [['no token', {}], ['a bad token', { token: 'nope' }], ['a non-customer (staff) token', { token: 'tok-staff' }],
      ['the token in the QUERY, not the header', { query: { context: 'platform', token: `tok-${A}` } }]]) {
      const r = await call(o); assert.ok(r.code === 401 || r.code === 400, `🔴 ${why} ⇒ ${r.code}`); assert.ok(!r.body.active, `${why}: no data`);
    }
    assert.strictEqual((await call({})).code, 401, 'no token ⇒ 401');
    assert.strictEqual((await call({ token: 'tok-staff' })).code, 401, '🔴 a non-customer token ⇒ 401');
    for (const tomb of [`deleted_uids/${A}`, `user_private/${A}/deleted_at`, `user_profiles/${A}/deleting_at`]) {
      const d2 = fakeDb(); await intake(d2, A, 'XPZ-1', { now: 1000 }); d2.set(tomb, 5);
      const r = await harness(d2).call({ token: `tok-${A}` });
      assert.strictEqual(r.code, 403, `🔴 ${tomb} ⇒ 403`); assert.deepStrictEqual(r.body, { ok: false, reason: 'deleted' });
    }
    const r = await call({ token: `tok-${A}` }); assert.strictEqual(r.code, 200); assert.strictEqual(r.h['Cache-Control'], 'no-store');
  }
  ok('member-only: the ID token is read from the x-firebase-id-token header; missing / bad / non-customer ⇒ 401; any of the three tombstones ⇒ 403 deleted; no-store');

  // ── 2. strict request: exactly ?context=platform[&limit][&cursor], GET, no body ──
  {
    const db = fakeDb(); const { call } = harness(db); const t = `tok-${A}`;
    const bad = [{ query: {} }, { query: { context: 'x_pizza' } }, { query: { context: 'platform', uid: B } }, { query: { context: 'platform', phone: '1' } },
      { body: { uid: B } }, { query: { context: 'platform', limit: '0' } }, { query: { context: 'platform', limit: '51' } }, { query: { context: 'platform', limit: '2.5' } },
      { query: { context: 'platform', limit: 'abc' } }, { query: { context: 'platform', limit: ['5', '6'] } }, { query: { context: 'platform', cursor: '!!' } },
      { query: { context: 'platform', cursor: Buffer.from('[1,"../x"]').toString('base64url') } }, { query: { context: 'platform', cursor: Buffer.from('{"ts":1}').toString('base64url') } },
      { query: { context: 'platform', cursor: Buffer.from('["1","XPZ-1"]').toString('base64url') } }];
    for (const o of bad) { const r = await call({ token: t, ...o }); assert.strictEqual(r.code, 400, `🔴 ${JSON.stringify(o)} ⇒ ${r.code}`); assert.deepStrictEqual(r.body, { ok: false, reason: 'bad_request' }); }
    assert.strictEqual((await call({ token: t, method: 'POST' })).code, 405);
    // Codex r1 P2: ANY non-empty raw body is refused — `{}` / `[]` included (they parse to an empty object / array)
    for (const [why, o] of [['{}', { body: {}, rawBody: Buffer.from('{}') }], ['[]', { body: [], rawBody: Buffer.from('[]') }], ['a parsed [] alone', { body: [] }],
      ['whitespace', { body: {}, rawBody: Buffer.from(' ') }], ['a string body', { body: 'x' }]]) {
      const r = await call({ token: t, ...o }); assert.strictEqual(r.code, 400, `🔴 a ${why} body ⇒ ${r.code}`);
    }
    assert.strictEqual(db.reads.filter((x) => x.kind === 'query').length, 0, 'a refused request never queries');
    for (const o of [{}, { body: {} }, { body: {}, rawBody: Buffer.alloc(0) }, { body: undefined }]) assert.strictEqual((await call({ token: t, ...o })).code, 200, `a body-less GET passes (${JSON.stringify(o)})`);
  }
  ok('strict request: GET only; exactly context=platform plus optional limit (integer 1..50) and a well-formed cursor; any other key, a body or a malformed value ⇒ 400 with ZERO queries');

  // ── 3. the REAL writers + the status mirror ⇒ the active / past split, newest first, the exact projection ──
  {
    const db = fakeDb(); const { call } = harness(db);
    await intake(db, A, 'XPZ-new', { now: 1100 });                                  // cash intake: status new ⇒ active
    await confirm(db, A, 'XPZ-onl', { now: 1200 }); await mirror(db, A, 'XPZ-onl', 'preparing');   // online at confirm ⇒ preparing ⇒ active
    await intake(db, A, 'XPZ-sch', { now: 1300, status: 'scheduled' });           // scheduled ⇒ active
    await intake(db, A, 'XPZ-del', { now: 1050 }); await mirror(db, A, 'XPZ-del', 'delivered');   // delivered ⇒ past
    await intake(db, A, 'XPZ-can', { now: 1010 }); await mirror(db, A, 'XPZ-can', 'cancelled');   // cancelled ⇒ past
    await intake(db, A, 'XPZ-cmp', { now: 1001 }); await mirror(db, A, 'XPZ-cmp', 'completed');   // completed ⇒ past
    // claim-order: a guest order bound to A by the phone match (non-terminal ⇒ no credit) writes its entry
    const OTP = require('./otp-lib');
    db.set(`user_profiles/${A}`, { phone: '50499990000', phone_hash: OTP.phoneHash('50499990000') });
    db.set('orders/XPZ-clm', { customer_phone: '50499990000', status: 'out_for_delivery', total: 99, order_type: 'delivery', items_text: '1x Agua', restaurant_id: 'la_musa', reorder_items: [], created_at: 1 });
    const cl = await claimOrderCore(db, { uid: A, orderId: 'XPZ-clm', now: 1250 });
    assert.ok(cl && cl.status !== 403, `premise: the claim binds (${JSON.stringify(cl)})`);
    assert.ok(db.get(`user_orders/${A}/XPZ-clm`), 'premise: claim-order wrote the entry');
    const r = await call({ token: `tok-${A}` });
    assert.strictEqual(r.code, 200, JSON.stringify(r.body));
    assert.deepStrictEqual(r.body.active.map((x) => x.order_id), ['XPZ-sch', 'XPZ-clm', 'XPZ-onl', 'XPZ-new'], '🔴 active = non-terminal, newest first');
    assert.deepStrictEqual(r.body.past.map((x) => x.order_id), ['XPZ-del', 'XPZ-can', 'XPZ-cmp'], '🔴 past = delivered / cancelled / completed, newest first');
    assert.strictEqual(r.body.next_cursor, null);
    const KEYS = ['driver_first_name', 'items', 'items_text', 'order_id', 'order_type', 'restaurant', 'status', 'tender_method', 'total', 'ts'];   // tender_method: owner 12-14 cash-cancel rule, always present ('cash' | 'card' | null)   // driver_first_name: (5) 5c, always present (null unless a fulfilled delivery)
    for (const row of [...r.body.active, ...r.body.past]) {
      const e = db.get(`user_orders/${A}/${row.order_id}`);
      const snap = e.price_snapshot !== undefined;   // S-D: the additive price snapshot passes through verbatim when stored
      assert.deepStrictEqual(Object.keys(row).sort(), snap ? [...KEYS, 'price_snapshot'].sort() : KEYS, `🔴 ${row.order_id}: the projection is exactly the whitelist`);
      assert.deepStrictEqual(row, { order_id: row.order_id, ts: e.ts, total: e.total, order_type: e.order_type, restaurant: e.restaurant, status: e.status, items_text: e.items_text, items: withIds(e.restaurant, e.items || []), driver_first_name: null, tender_method: null, ...(snap ? { price_snapshot: e.price_snapshot } : {}) }, `${row.order_id}: the stored values (+ each line's dish_id)`);
    }
    assert.deepStrictEqual(r.body.active.find((x) => x.order_id === 'XPZ-onl').items, [{ key: 'Margherita', qty: 2, dish_id: cidOf('x_pizza', 'Margherita') }], 'the confirm-time recipe');
    const cash = r.body.active.find((x) => x.order_id === 'XPZ-new');
    assert.ok(cash.price_snapshot && cash.price_snapshot.v === 2 && cash.price_snapshot.lines.length === cash.items.length, '🔴 S-D: the cash intake\'s price snapshot reaches the Row, aligned with items');
    assert.strictEqual(r.body.active.find((x) => x.order_id === 'XPZ-clm').restaurant, 'la_musa', 'each row names its store (multi-restaurant)');
  }
  ok('real writers (intake / confirm / claim + the status mirror): active = new / preparing / scheduled / out_for_delivery, past = delivered / cancelled / completed, newest first; each row is EXACTLY the whitelist with the stored values');

  // ── 4. isolation: the uid comes ONLY from the token; another account's history is unreachable ──
  {
    const db = fakeDb(); const { call } = harness(db);
    await intake(db, A, 'XPZ-a', { now: 10 }); await intake(db, B, 'XPZ-b', { now: 20 });
    const r = await call({ token: `tok-${A}` });
    assert.deepStrictEqual([...r.body.active, ...r.body.past].map((x) => x.order_id), ['XPZ-a'], '🔴 only the caller\'s own entries');
    assert.deepStrictEqual(db.reads.filter((x) => x.kind === 'query').map((x) => x.path), [`user_orders/${A}`]);
  }
  ok('isolation: the caller\'s own node only (the uid comes from the verified token, never a parameter)');

  // ── 5. paging: 45 entries (ties on ts), limit 20 ⇒ 20 + 20 + 5, no duplicate, no gap, the RTDB order; a stable cursor ──
  {
    const db = fakeDb(); const { call } = harness(db);
    const ids = [];
    for (let i = 0; i < 45; i += 1) { const id = `XPZ-p${String(i).padStart(2, '0')}`; ids.push(id); await intake(db, A, id, { now: 5000 + Math.floor(i / 3) }); await mirror(db, A, id, 'delivered'); }
    const expected = ids.slice().sort((a, b) => (db.get(`user_orders/${A}/${b}`).ts - db.get(`user_orders/${A}/${a}`).ts) || (a < b ? 1 : -1));
    const got = []; let cursor; let pages = 0;
    do {
      const r = await call({ token: `tok-${A}`, query: { context: 'platform', limit: '20', ...(cursor ? { cursor } : {}) } });
      assert.strictEqual(r.code, 200, JSON.stringify(r.body));
      got.push(...r.body.past.map((x) => x.order_id)); cursor = r.body.next_cursor; pages += 1;
      assert.ok(pages <= 3, 'bounded');
    } while (cursor);
    assert.strictEqual(pages, 3); assert.deepStrictEqual(got, expected, '🔴 every entry exactly once, newest first (ts desc, key desc on ties)');
    const first = await call({ token: `tok-${A}` });
    assert.strictEqual(first.body.past.length, 20, 'default limit 20');
    const fifty = await call({ token: `tok-${A}`, query: { context: 'platform', limit: '50' } });
    assert.strictEqual(fifty.body.past.length, 45); assert.strictEqual(fifty.body.next_cursor, null, 'no cursor past the end');
  }
  ok('paging: 45 entries with tied timestamps ⇒ 20 + 20 + 5 via the opaque cursor, every entry exactly once in RTDB order; default 20, max 50; null cursor at the end');

  // ── 6. ONE bounded query, no fan-out: the only reads are the tombstone checks and ONE user_orders query (limit + 1) ──
  {
    const db = fakeDb(); const { call } = harness(db);
    for (let i = 0; i < 30; i += 1) await intake(db, A, `XPZ-q${i}`, { now: 100 + i });
    db.reads.length = 0;
    await call({ token: `tok-${A}`, query: { context: 'platform', limit: '10' } });
    const qs = db.reads.filter((x) => x.kind === 'query');
    assert.strictEqual(qs.length, 1, '🔴 exactly one query');
    assert.deepStrictEqual({ path: qs[0].path, child: qs[0].child, last: qs[0].last }, { path: `user_orders/${A}`, child: 'ts', last: 11 }, '🔴 orderByChild(ts).limitToLast(limit + 1)');
    const gets = db.reads.filter((x) => x.kind === 'get').map((x) => x.path).sort();
    const rows = Array.from({ length: 10 }, (_, i) => `orders/XPZ-q${29 - i}/display_number`);
    assert.deepStrictEqual(gets, [`deleted_uids/${A}`, `user_private/${A}/deleted_at`, `user_profiles/${A}/deleting_at`, ...rows].sort(), '🔴 no other read: the tombstone checks + ONE display_number leaf read per RETURNED row (never the probe row, never a whole order; NO payment_method read — no row here is cancelled)');
  }
  ok('bounded reads: ONE orderByChild(ts).limitToLast(limit + 1) query on the caller\'s node; then only the three tombstone checks (R2.1) and one display_number leaf read per returned row (≤ limit); no tender read for a non-cancelled row');

  // ── 7. the projection is a WHITELIST (an internal field never leaves); S-D forward-compat: additive recipe fields pass through ──
  {
    const db = fakeDb(); const { call } = harness(db);
    await intake(db, A, 'XPZ-w', { now: 1 });
    db.set(`user_orders/${A}/XPZ-w/customer_phone`, '50499990000'); db.set(`user_orders/${A}/XPZ-w/internal_note`, 'x');
    db.set(`user_orders/${A}/XPZ-w/recipe_format`, 2); db.set(`user_orders/${A}/XPZ-w/items/0/unit_cents`, 15000); db.set(`user_orders/${A}/XPZ-w/items/0/priced`, true);
    const row = (await call({ token: `tok-${A}` })).body.active[0];
    assert.ok(!('customer_phone' in row) && !('internal_note' in row), '🔴 an internal field leaked');
    assert.strictEqual(row.recipe_format, 2, 'recipe_format passes through when present');
    assert.deepStrictEqual(row.items[0], { key: 'Margherita', qty: 1, unit_cents: 15000, priced: true, dish_id: cidOf('x_pizza', 'Margherita') }, 'S-D: an additive per-line field reaches the capp unchanged');
    db.set(`user_orders/${A}/XPZ-w/items`, 'not-an-array'); db.set(`user_orders/${A}/XPZ-w/items_text`, 7);
    const r2 = (await call({ token: `tok-${A}` })).body.active[0];
    assert.deepStrictEqual(r2.items, []); assert.strictEqual(r2.items_text, null, 'malformed fields normalize, never pass through');
  }
  ok('the projection is a whitelist (customer_phone / any internal field never leaves); S-D forward-compat: recipe_format and additive per-line recipe fields pass through as stored; malformed items / items_text normalize');

  // ── 8. DOCUMENTED current behaviour (advisor 2026-11-01, backlog): status-mirror is fail-open, so a stale non-terminal status stays
  //    ACTIVE — the server returns the stored truth, no time cutoff; a reconciler fixes it at the source later ──
  {
    const db = fakeDb(); const { call } = harness(db);
    await intake(db, A, 'XPZ-stale', { now: 1 }); await mirror(db, A, 'XPZ-stale', 'out_for_delivery');
    db.set(`user_orders/${A}/XPZ-null`, { ts: 2, total: 1, order_type: 'delivery', restaurant: 'x_pizza', status: null, items: [] });
    const r = await call({ token: `tok-${A}` });
    assert.deepStrictEqual(r.body.active.map((x) => x.order_id), ['XPZ-stale'], 'a stale non-terminal status is reported ACTIVE (no time cutoff at launch)');
    assert.deepStrictEqual(r.body.past.map((x) => x.order_id), ['XPZ-null'], 'a null / unknown status is past');
  }
  ok('documented: a stale non-terminal status (status-mirror fail-open) stays ACTIVE — the stored truth, no time cutoff (backlog: a source reconciler); a null status is past');

  // ── 9. rate limit: per VERIFIED uid (unspoofable), its own bucket ⇒ 429 with Retry-After, before any history read ──
  {
    const db = fakeDb(); const { call, rl } = harness(db, { limitedFor: (k) => k === A });
    await intake(db, A, 'XPZ-r', { now: 1 }); db.reads.length = 0;
    const r = await call({ token: `tok-${A}` });
    assert.strictEqual(r.code, 429); assert.strictEqual(r.h['Retry-After'], '7'); assert.deepStrictEqual(r.body, { ok: false, reason: 'rate_limited' });
    assert.deepStrictEqual(rl.at(-1), { bucket: 'my_orders', key: A }, '🔴 the limiter keys on the verified uid, its own bucket');
    assert.strictEqual(db.reads.filter((x) => x.kind === 'query').length, 0, 'no history read when limited');
    assert.strictEqual((await harness(fakeDb(), { limitedFor: () => true }).call({})).code, 401, 'auth first: an unauthenticated call is 401, never charged to a bucket');
  }
  ok('rate limit: per verified uid in its own my_orders bucket ⇒ 429 + Retry-After with no history read; unauthenticated calls are 401 first');

  // ── 10. approved delta (1): each line's CANONICAL dish id, from the server's one resolver, for BOTH brands (name-keyed / id-keyed) ──
  {
    const db = fakeDb(); const { call, ctxCalls } = harness(db);
    const xKey = Object.keys(MENU_BY_RESTAURANT.x_pizza)[1], lKey = Object.keys(MENU_BY_RESTAURANT.la_musa)[1];
    await intake(db, A, 'XPZ-x', { now: 20, rid: 'x_pizza', items: [{ name: xKey, qty: 2 }] });
    await intake(db, A, 'LMS-l', { now: 30, rid: 'la_musa', items: [{ id: lKey, name: 'anything', qty: 1 }] });
    await intake(db, A, 'XPZ-y', { now: 10, rid: 'x_pizza', items: [{ name: 'Margherita', qty: 1 }] });
    const r = (await call({ token: `tok-${A}` })).body;
    const by = Object.fromEntries(r.active.map((x) => [x.order_id, x]));
    assert.deepStrictEqual(by['XPZ-x'].items, [{ key: xKey, qty: 2, dish_id: cidOf('x_pizza', xKey) }], '🔴 x_pizza (name-keyed): the canonical id, the stored key kept');
    assert.deepStrictEqual(by['LMS-l'].items, [{ key: lKey, qty: 1, dish_id: cidOf('la_musa', lKey) }], '🔴 la_musa (id-keyed): the canonical id, the stored key kept');
    assert.deepStrictEqual(ctxCalls.slice().sort(), ['la_musa', 'x_pizza'], 'ONE context resolution per DISTINCT restaurant on the page');
    // a key the context does not map ⇒ null; an unusable context / a throwing resolver ⇒ every line null (never guessed, never the key)
    db.set(`user_orders/${A}/XPZ-y/items/0/key`, 'Gone From The Menu');
    const r2 = (await harness(db).call({ token: `tok-${A}` })).body.active.find((x) => x.order_id === 'XPZ-y');
    assert.strictEqual(r2.items[0].dish_id, null, '🔴 an unmapped key ⇒ dish_id null');
    for (const contextFor of [(rid) => ({ ...usableCtx(rid), usableAsIdentity: false }), () => { throw new Error('ctx'); }, () => undefined]) {
      const r3 = (await harness(db, { contextFor }).call({ token: `tok-${A}` })).body;
      assert.ok([...r3.active, ...r3.past].every((x) => x.items.every((l) => l.dish_id === null)), '🔴 an unusable / failing context ⇒ dish_id null on every line');
    }
  }
  ok('canonical dish ids (approved delta): x_pizza name-keys and la_musa id-keys both resolve through the ONE identity map to the store\'s canonical id, the stored key kept; unmapped key / unusable / throwing context ⇒ null; one resolution per restaurant');

  // ── 11. approved delta (2): display_number from orders/{id}, only when stamped (a finite number) — never the long id ──
  {
    const db = fakeDb(); const { call } = harness(db);
    await intake(db, A, 'XPZ-d1', { now: 3 }); await intake(db, A, 'XPZ-d2', { now: 2 }); await intake(db, A, 'XPZ-d3', { now: 1 });
    db.set('orders/XPZ-d1/display_number', 47); db.set('orders/XPZ-d3/display_number', '48');
    const rows = Object.fromEntries((await call({ token: `tok-${A}` })).body.active.map((x) => [x.order_id, x]));
    assert.strictEqual(rows['XPZ-d1'].display_number, 47, 'a stamped number');
    assert.ok(!('display_number' in rows['XPZ-d2']), '🔴 unstamped ⇒ absent (never the long id)');
    assert.ok(!('display_number' in rows['XPZ-d3']), 'a non-number stamp ⇒ absent');
  }
  ok('display_number (approved delta): present only when orders/{id}/display_number is a finite number; absent when unstamped or malformed — never the long id');

  // ══ RECEIPT detail mode (NOTE-getMyOrders-receipt, approved 2026-11-01): ?context=platform&order_id=X ══
  // Orders come from the REAL intake chain: storedCtx (a minted server envío ctx) → DW.withDelivery (the breakdown with envío + tip)
  // → pricedLineItems (x_pizza's factura-priced lines) → buildCreateOrderUpdates → attachCustomerAttribution — exactly createOrder's
  // order (a pickup carries createOrder's fields.pickup_time, 'standard' by default). The online-card case (Codex #888 P3) runs
  // chargeOnlineOrder's OWN pending writer — the pendingOrderRecord literal + its pickup / delivery tail, LIFTED from index.js and run
  // as written — then the REAL confirm patch (buildMaterializeUpdates) over the STORED pending order. The fake DB rejects undefined.
  const P = require('./delivery/delivery-pricing'); const DW = require('./delivery/delivery-wire');
  const { pricedLineItems } = require('./factura/pricing'); const { EXTRAS_BY_RESTAURANT } = require('./menu-pricing');
  const { buildCreateOrderUpdates } = require('./create-order-build');
  const IDX = require('fs').readFileSync(require('path').join(__dirname, 'index.js'), 'utf8');
  const lift = (from, to) => { assert.ok(IDX.split(from).length === 2, `premise: index.js has «${from.trim().slice(0, 50)}» once`); const a = IDX.indexOf(from); const b = IDX.indexOf(to, a); assert.ok(b > a, 'premise: the hunk closes'); return IDX.slice(a, b + to.length); };
  const PENDING_SRC = lift('  const pendingOrderRecord = {\n', '\n  };\n');
  const PENDING_TAIL = lift("  if (orderType === 'delivery') {\n    pendingOrderRecord.lat = lat;\n", '    pendingOrderRecord.pickup_time = fields.pickup_time;\n  }\n');
  assert.ok(PENDING_SRC.includes("payment_method: 'online',") && PENDING_SRC.includes("status: 'pending_payment',"), 'premise: the lifted literal is the online pending record');
  const placeOnline = async (db, uid, id, { rid, type, now, body, bd, fp, fields, dq }) => {
    const pending = require('vm').runInNewContext(`(function () {\n${PENDING_SRC}${PENDING_TAIL}  return pendingOrderRecord;\n})()`, {
      orderId: id, fields, DW, dq, effTotal: bd.total_cents / 100, total_cents: bd.total_cents, subtotal_cents: bd.subtotal_cents, tax_cents: bd.tax_cents, effBreakdown: bd,
      OFW: require('./marketing/offer-wire'), OFP: require('./marketing/offer-price'), onlineRewardStamp: {}, redemptionCanonical: null, groupCapabilities: () => ({ render: false }),
      CI: require('./catalog/charge-inputs'), body: { items: body }, orderType: type, now, restaurantId: rid, menuOrderVersionOf: () => null, pricingTables: codeTables(rid), facturaPriced: fp,   // B5-B: the tables that priced the charge, as the cash path's
      customer_uid: uid, normalizeReorderItems: require('./reorder-normalize').normalizeReorderItems, lat: type === 'delivery' ? 14.07 : null, lng: type === 'delivery' ? -87.19 : null });
    await db.ref(`orders/${id}`).set(pending);   // the hidden pending order (no history entry yet)
    assert.strictEqual(db.get(`user_orders/${uid}/${id}`), undefined, 'premise: a pending online order has no history entry');
    await db.ref().update(buildMaterializeUpdates({ orderId: id, order: db.get(`orders/${id}`), trackingToken: 'tk' + id.slice(-4), now: now + 1, restaurant: rid, paymentMethod: 'online' }));
  };
  const place = async (db, uid, id, { rid = 'x_pizza', type = 'delivery', pay = 'cash', tip = 0, now = 100, items } = {}) => {
    const ctx = type === 'delivery' ? P.storedCtx({ delivery_snapshot: { mode: 'delivery', policy_version: 1, km: 3.2, band: 1, promo: null }, delivery_cents: 4000, promo_discount_cents: 500, ...(tip ? { tip_cents: tip } : {}) }) : null;
    const bd = DW.withDelivery({ ctx }, { total_cents: 30000, subtotal_cents: 26087, tax_cents: 3913 });
    const body = items || (rid === 'x_pizza' ? [{ name: 'Margherita', qty: 2, extras: [{ name: 'Mozzarella' }] }] : [{ id: Object.keys(MENU_BY_RESTAURANT.la_musa)[0], name: 'x', qty: 1 }]);
    const fp = rid === 'x_pizza' ? pricedLineItems(body, MENU_BY_RESTAURANT.x_pizza, EXTRAS_BY_RESTAURANT.x_pizza) : { items: null, error: null };
    const fields = { customer_name: 'Ana', customer_phone: '50499990000', items_text: '2x Margherita', notes: 'sin cebolla', ...(type === 'delivery' ? { address_detected: 'Col. Palmira', address_details: 'casa azul', address_area: 'Palmira' } : { pickup_time: 'standard' }) };
    if (pay === 'online') return placeOnline(db, uid, id, { rid, type, now, body, bd, fp, fields, dq: { ctx } });
    const u = buildCreateOrderUpdates({ orderId: id, orderType: type, now, trackingToken: 'tk' + id.slice(-4), total: bd.total_cents / 100, lat: type === 'delivery' ? 14.07 : null, lng: type === 'delivery' ? -87.19 : null,
      fields: { ...fields, payment_method: pay },
      hubSnap: { hub_lat: 1, hub_lng: 2, restaurant_name: 'R', restaurant_phone: '1' }, restaurantId: rid, priceBreakdown: bd, facturaPriced: fp, cashTenderedCents: pay === 'cash' ? 50000 : null });
    attachCustomerAttribution(u, id, uid, { now, total: bd.total_cents / 100, orderType: type, items_text: '2x Margherita', restaurantId: rid, tables: codeTables(rid), items: body });
    await db.ref().update(u);
    return u;
  };
  const rcpt = (call, token, id, extra = {}) => call({ token, query: { context: 'platform', order_id: id, ...extra } });

  // ── R1. x_pizza delivery, cash, tip + envío: priced lines, the full breakdown, the cash tender, the OWN address (never coordinates) ──
  {
    const db = fakeDb(); const { call } = harness(db);
    await place(db, A, 'XPZ-r1', { tip: 2000 }); db.set('orders/XPZ-r1/display_number', 47);
    const r = await rcpt(call, `tok-${A}`, 'XPZ-r1');
    assert.strictEqual(r.code, 200, JSON.stringify(r.body));
    const o = db.get('orders/XPZ-r1');
    assert.deepStrictEqual(r.body.receipt, {
      order_id: 'XPZ-r1', display_number: 47, ts: 100, restaurant: 'x_pizza', order_type: 'delivery', status: 'new',
      lines: o.items.map((l) => ({ qty: l.qty, description: l.description, line_cents: l.line_gross_cents })), items_text: '2x Margherita',
      totals: { subtotal_cents: 26087, tax_cents: 3913, delivery_cents: 4000, promo_discount_cents: 500, tip_cents: 2000, total_cents: o.total_cents },
      tender: { method: 'cash', cash_tendered_cents: 50000 },
      address: { detected: 'Col. Palmira', details: 'casa azul', area: 'Palmira' },
      price_snapshot: db.get(`user_orders/${A}/XPZ-r1`).price_snapshot,   // (4) R3.2 step 1 (R8)
      driver_first_name: null,   // (5) 5c: status new ⇒ not a fulfilled delivery ⇒ null
      track_token: o.tracking_token,   // V-3: a live own order carries its canonical token
    }, '🔴 the x_pizza delivery cash receipt');
    assert.ok(typeof o.tracking_token === 'string' && o.tracking_token, 'premise: createOrder stored a tracking token');
    assert.strictEqual(o.total_cents, 30000 + 4000 - 500 + 2000, 'premise: the REAL breakdown (food + net envío + tip)');
  }
  ok('receipt R1: x_pizza delivery cash with tip + envío ⇒ factura-priced lines, the full breakdown (present keys), the cash tender, the own address — never coordinates; live ⇒ its track_token (V-3)');

  // ── R2. la_musa pickup, card on delivery: NO priced lines (lines null ⇒ the capp shows items_text), food totals only, «Tarjeta», no address ──
  {
    const db = fakeDb(); const { call } = harness(db);
    await place(db, A, 'LMS-r2', { rid: 'la_musa', type: 'pickup', pay: 'card_delivery' });
    const rc = (await rcpt(call, `tok-${A}`, 'LMS-r2')).body.receipt;
    assert.strictEqual(rc.lines, null, '🔴 no platform factura ⇒ lines null (brand-agnostic BY DATA)');
    assert.strictEqual(rc.items_text, '2x Margherita');
    assert.deepStrictEqual(rc.totals, { subtotal_cents: 26087, tax_cents: 3913, total_cents: 30000 }, 'absent envío / tip are omitted, never 0-filled');
    assert.deepStrictEqual(rc.tender, { method: 'card' }, '🔴 card ⇒ «Tarjeta» only, no digits, no reference');
    assert.ok(!('address' in rc), 'pickup ⇒ no address'); assert.ok(!('display_number' in rc), 'unstamped ⇒ absent');
  }
  ok('receipt R2: la_musa pickup card-on-delivery ⇒ lines null + items_text, food totals only (absent keys omitted), tender card with no digits, no address');

  // ── R3. online card (confirm patch): tender card; the receipt reads the CONFIRMED order ──
  {
    const db = fakeDb(); const { call } = harness(db);
    await place(db, A, 'XPZ-r3', { type: 'pickup', pay: 'online' });
    const rc = (await rcpt(call, `tok-${A}`, 'XPZ-r3')).body.receipt;
    assert.deepStrictEqual(rc.tender, { method: 'card' }); assert.strictEqual(rc.lines.length, 1);
  }
  ok('receipt R3: an online card order (the real confirm patch) ⇒ tender card, priced lines');

  // ── T1. tender_method on the LIST row (owner 12-14 cash-cancel rule: capp's cold-opened past receipt is right on first paint) ──
  // RULING B (advisor 12-14, Codex #888 P2): RESOLVED ONLY FOR status cancelled — ONE payment_method leaf read per CANCELLED row
  // (fnOf's bounded pattern), ZERO for every other row (their tender_method is null). Orders from the REAL writers (createOrder's
  // builder; chargeOnlineOrder's pending writer + the confirm patch); a legacy order (no payment_method), a malformed stored value
  // and a FAILED read ⇒ null (unknown keeps capp's refund line). The SAME derivation as the receipt's tender.method.
  {
    const db = fakeDb(); const { call } = harness(db); const t = `tok-${A}`;
    await place(db, A, 'XPZ-tc', { pay: 'cash', now: 100 });                                 // the case: a cancelled CASH order
    await place(db, A, 'LMS-td', { rid: 'la_musa', type: 'pickup', pay: 'card_delivery', now: 110 });
    await place(db, A, 'XPZ-to', { type: 'pickup', pay: 'online', now: 120 });
    await intake(db, A, 'XPZ-tl', { now: 130 });                                           // legacy: no payment_method stored
    await place(db, A, 'XPZ-tx', { pay: 'cash', now: 140 }); db.set('orders/XPZ-tx/payment_method', 'constructor');   // malformed
    await place(db, A, 'XPZ-tf', { pay: 'cash', now: 150 }); db.failGets.add('orders/XPZ-tf/payment_method');           // the read fails
    const CANCELLED = ['XPZ-tc', 'LMS-td', 'XPZ-to', 'XPZ-tl', 'XPZ-tx', 'XPZ-tf'];
    for (const id of CANCELLED) await mirror(db, A, id, 'cancelled');
    await place(db, A, 'XPZ-ta', { pay: 'cash', now: 160 });                                 // active (new)
    await place(db, A, 'XPZ-tv', { pay: 'cash', now: 170 }); await mirror(db, A, 'XPZ-tv', 'delivered');
    await place(db, A, 'XPZ-tp', { type: 'pickup', pay: 'online', now: 180 }); await mirror(db, A, 'XPZ-tp', 'completed');
    const OTHER = ['XPZ-ta', 'XPZ-tv', 'XPZ-tp'];
    assert.strictEqual(db.get('orders/XPZ-tc/payment_method'), 'cash', 'premise: createOrder stored the tender');
    assert.strictEqual(db.get('orders/XPZ-to/payment_method'), 'online', 'premise: the online pending writer stored the tender');
    assert.strictEqual(db.get('orders/LMS-td/pickup_time'), 'standard', 'premise: the pickup carries pickup_time (the production record)');
    assert.strictEqual(db.get('orders/XPZ-tl/payment_method'), undefined, 'premise: the legacy order has no tender');
    for (const id of OTHER) assert.ok(db.get(`orders/${id}/payment_method`), `premise: ${id} HAS a stored tender (null on its row is the rule, not missing data)`);
    db.reads.length = 0;
    const r = await call({ token: t });
    const pmReads = db.reads.filter((x) => x.kind === 'get' && /\/payment_method$/.test(x.path)).map((x) => x.path).sort();
    assert.deepStrictEqual(pmReads, CANCELLED.map((id) => `orders/${id}/payment_method`).sort(), '🔴 TM-READS: exactly ONE payment_method leaf read per CANCELLED row and ZERO for any other row');
    assert.ok(!db.reads.some((x) => x.kind === 'get' && /^orders\/[^/]+$/.test(x.path)), '🔴 TM-READS: never a whole order');
    const rows = Object.fromEntries([...r.body.active, ...r.body.past].map((x) => [x.order_id, x]));
    const want = { 'XPZ-tc': 'cash', 'LMS-td': 'card', 'XPZ-to': 'card', 'XPZ-tl': null, 'XPZ-tx': null, 'XPZ-tf': null, 'XPZ-ta': null, 'XPZ-tv': null, 'XPZ-tp': null };
    assert.strictEqual(Object.keys(rows).length, Object.keys(want).length, 'premise: every order is on the page');
    for (const [id, m] of Object.entries(want)) {
      assert.ok('tender_method' in rows[id], `🔴 TM: ${id} carries tender_method (always present)`);
      assert.strictEqual(rows[id].tender_method, m, `🔴 TM: ${id} ⇒ ${m}`);
      assert.ok(!('cash_tendered_cents' in rows[id]) && !('tender' in rows[id]), `TM: ${id} — no other tender data on the row`);
    }
    for (const id of CANCELLED.filter((x) => x !== 'XPZ-tf')) {
      const rc = (await rcpt(call, t, id)).body.receipt;
      assert.strictEqual(rows[id].tender_method, rc.tender.method, `🔴 TM: ${id} — the cancelled row and its receipt agree (one derivation)`);
    }
    assert.ok(r.body.past.some((x) => x.order_id === 'XPZ-tc' && x.tender_method === 'cash'), '🔴 TM: the cancelled cash order is a PAST row with tender cash');
  }
  ok('tender_method (owner 12-14, ruling B): resolved ONLY for a cancelled row — one payment_method leaf read each, the receipt\'s derivation (cash; card on delivery and online ⇒ card; legacy / malformed / failed read ⇒ null); every other row is null with NO read; no digits, no other tender data');

  // ── R3b. the EXPORTED projectReceipt is the handler's own projector (advisor 11-14: capp composes it, never a replica) ──
  {
    const { projectReceipt } = require('./my-orders');
    assert.strictEqual(typeof projectReceipt, 'function', 'premise: projectReceipt is exported');
    const db = fakeDb(); const { call } = harness(db);
    await place(db, A, 'XPZ-x1', { tip: 2000 }); db.set('orders/XPZ-x1/display_number', 9);
    await place(db, A, 'LMS-x2', { rid: 'la_musa', type: 'pickup', pay: 'card' });
    await place(db, A, 'XPZ-x3', { type: 'pickup', pay: 'online' });
    for (const id of ['XPZ-x1', 'LMS-x2', 'XPZ-x3']) {
      const r = await rcpt(call, `tok-${A}`, id);
      assert.strictEqual(r.code, 200, `premise ${id}: the handler served the receipt`);
      assert.deepStrictEqual(projectReceipt(id, db.get(`user_orders/${A}/${id}`), db.get(`orders/${id}`)), r.body.receipt, `🔴 ${id}: the exported projectReceipt equals the handler's receipt`);
    }
  }
  ok('receipt R3b: the exported projectReceipt over the stored entry + order equals the handler\'s served receipt (delivery cash, pickup card, online)');

  // ── R4. ownership: another account's id, a missing history entry, a missing order, a mismatched customer_uid ⇒ ONE uniform 404 ──
  {
    const db = fakeDb(); const { call } = harness(db);
    await place(db, B, 'XPZ-b');                                                    // B's order
    await place(db, A, 'XPZ-noentry'); db.set(`user_orders/${A}/XPZ-noentry`, null);   // A's order, no history entry
    await place(db, A, 'XPZ-noorder'); db.set('orders/XPZ-noorder', null);             // the entry, no order
    await place(db, A, 'XPZ-mism'); db.set('orders/XPZ-mism/customer_uid', B);         // the entry, but the order names B
    const bodies = [];
    for (const id of ['XPZ-b', 'XPZ-noentry', 'XPZ-noorder', 'XPZ-mism', 'XPZ-never']) {
      const r = await rcpt(call, `tok-${A}`, id); assert.strictEqual(r.code, 404, `🔴 ${id} ⇒ ${r.code}`); bodies.push(JSON.stringify(r.body));
    }
    assert.strictEqual(new Set(bodies).size, 1, '🔴 one uniform 404 body (no existence oracle)'); assert.deepStrictEqual(JSON.parse(bodies[0]), { ok: false, reason: 'not_found' });
    assert.strictEqual((await rcpt(call, `tok-${B}`, 'XPZ-b')).code, 200, 'the owner reads it');
  }
  ok('receipt R4: another account\'s order, a missing history entry, a missing order, a customer_uid mismatch and an unknown id ⇒ ONE uniform 404; the owner gets 200');

  // ── R5. strict: order_id validated; order_id excludes limit / cursor; the auth gates apply ──
  {
    const db = fakeDb(); const { call } = harness(db); await place(db, A, 'XPZ-s');
    for (const extra of [{ order_id: '../x' }, { order_id: '' }, { order_id: 'a'.repeat(65) }, { order_id: 'XPZ-s', limit: '5' }, { order_id: 'XPZ-s', cursor: Buffer.from('[1,"XPZ-s"]').toString('base64url') }]) {
      const r = await call({ token: `tok-${A}`, query: { context: 'platform', ...extra } }); assert.strictEqual(r.code, 400, `🔴 ${JSON.stringify(extra)} ⇒ ${r.code}`);
    }
    assert.strictEqual((await call({ query: { context: 'platform', order_id: 'XPZ-s' } })).code, 401);
    db.set(`deleted_uids/${A}`, 1); assert.strictEqual((await rcpt(call, `tok-${A}`, 'XPZ-s')).code, 403);
  }
  ok('receipt R5: a malformed order_id, or order_id with limit / cursor ⇒ 400; no token ⇒ 401; a tombstone ⇒ 403');

  // ── R6. exactly TWO point reads (the entry + the order) beyond the tombstone checks; no query ──
  {
    const db = fakeDb(); const { call } = harness(db); await place(db, A, 'XPZ-c'); db.reads.length = 0;
    await rcpt(call, `tok-${A}`, 'XPZ-c');
    assert.strictEqual(db.reads.filter((x) => x.kind === 'query').length, 0, 'no query');
    assert.deepStrictEqual(db.reads.filter((x) => x.kind === 'get').map((x) => x.path).sort(), [`deleted_uids/${A}`, `orders/XPZ-c`, `user_orders/${A}/XPZ-c`, `user_private/${A}/deleted_at`, `user_profiles/${A}/deleting_at`].sort(), '🔴 exactly the entry + the order (+ the three tombstone checks, R2.1)');
  }
  ok('receipt R6: exactly two point reads (user_orders/{uid}/{id} + orders/{id}) beyond the tombstone checks — no query, no fan-out');

  // ── R7. the whitelist: no PII / token / payment reference / coordinate ever leaves; malformed lines ⇒ null ──
  {
    const db = fakeDb(); const { call } = harness(db); await place(db, A, 'XPZ-w2');
    db.set('orders/XPZ-w2/payment_reference', 'PX-123'); db.set('orders/XPZ-w2/card_last4', '4242'); db.set('orders/XPZ-w2/guest_verified', { phone: '1' });
    const leaks = ['50499990000', 'Ana', 'PX-123', '4242', '14.07', '-87.19', 'sin cebolla', 'factura', 'hub_', 'guest_verified', 'customer_uid', 'maps_link'];
    const BASE = ['address', 'driver_first_name', 'items_text', 'lines', 'order_id', 'order_type', 'price_snapshot', 'restaurant', 'status', 'tender', 'totals', 'ts'];   // + the line's (4) price_snapshot and (5) driver_first_name
    // live (V-3): the whitelist + exactly track_token, the stored value
    const live = (await rcpt(call, `tok-${A}`, 'XPZ-w2')).body.receipt;
    for (const leak of leaks) assert.ok(!JSON.stringify(live).includes(leak), `🔴 the live receipt leaked ${leak}`);
    assert.deepStrictEqual(Object.keys(live).sort(), [...BASE, 'track_token'].sort());
    assert.strictEqual(live.track_token, db.get('orders/XPZ-w2/tracking_token'));
    // terminal (the order AND its history row, through the REAL status-mirror): the original whitelist, no token at all
    db.set('orders/XPZ-w2/status', 'delivered'); await mirror(db, A, 'XPZ-w2', 'delivered');
    assert.strictEqual(db.get(`user_orders/${A}/XPZ-w2/status`), 'delivered', 'premise: the row mirrored terminal');
    const rc = (await rcpt(call, `tok-${A}`, 'XPZ-w2')).body.receipt;
    const flat = JSON.stringify(rc);
    for (const leak of [...leaks, db.get('orders/XPZ-w2/tracking_token')]) assert.ok(!flat.includes(leak), `🔴 the receipt leaked ${leak}`);
    assert.deepStrictEqual(Object.keys(rc).sort(), BASE, '🔴 R7: the terminal receipt is exactly the whitelist');
    db.set('orders/XPZ-w2/items', [{ qty: 'two', description: 5 }]);
    assert.strictEqual((await rcpt(call, `tok-${A}`, 'XPZ-w2')).body.receipt.lines, null, 'malformed priced lines ⇒ null (never passed through)');
  }
  ok('receipt R7: a whitelist — no phone, name, payment reference, card digits, coordinates, notes, factura or hub field; the tracking token only while live (V-3), never once terminal; malformed lines ⇒ null');

  // ══ V-3 (PLAN-capp-v6-gaps-r4, advisor GO 11-27): the receipt's track_token — the members' cross-device «Ver seguimiento» ══
  const TOMBS = [`deleted_uids/${A}`, `user_private/${A}/deleted_at`, `user_profiles/${A}/deleting_at`];
  // ── V3S-LIVE: a live own order (cash intake; online after the REAL confirm patch) ⇒ its canonical token ──
  {
    const db = fakeDb(); const { call } = harness(db);
    await place(db, A, 'XPZ-v1'); await place(db, A, 'XPZ-v2', { type: 'pickup', pay: 'online' });
    for (const id of ['XPZ-v1', 'XPZ-v2']) {
      const tok = db.get(`orders/${id}/tracking_token`);
      assert.ok(typeof tok === 'string' && tok, `premise ${id}: the real writer stored a token`);
      assert.strictEqual((await rcpt(call, `tok-${A}`, id)).body.receipt.track_token, tok, `🔴 V3S-LIVE ${id}: the live own order carries its token`);
    }
    assert.ok(!JSON.stringify((await call({ token: `tok-${A}` })).body).includes('track_token'), '🔴 V3S-LIVE: the LIST never carries a token');
  }
  ok('V3S-LIVE: a live own order (cash intake; online after the real confirm patch) ⇒ track_token = the stored token; the list mode never carries one');

  // ── V3S-FINAL: the CANONICAL order is terminal while the history row still says live (status-mirror lags) ⇒ no token ──
  {
    const db = fakeDb(); const { call } = harness(db);
    for (const st of ['delivered', 'completed', 'cancelled']) {
      const id = `XPZ-f${st.slice(0, 3)}`; await place(db, A, id);
      db.set(`orders/${id}/status`, st);   // the terminal write (driver completion / cancel); the mirror has NOT run
      assert.strictEqual(db.get(`user_orders/${A}/${id}/status`), 'new', `premise ${id}: the list row still says live`);
      const rc = (await rcpt(call, `tok-${A}`, id)).body.receipt;
      assert.strictEqual(rc.status, st, `premise ${id}: the receipt reads the canonical order`);
      assert.ok(!('track_token' in rc), `🔴 V3S-FINAL ${st}: no token, whatever the list row says`);
    }
  }
  ok('V3S-FINAL: a canonical delivered / completed / cancelled order ⇒ no track_token key, even while its history row still says live');

  // ── V3S-PRELIVE: pre-live (pending_payment, scheduled, releasing) or no stored token ⇒ the key is ABSENT (never null) ──
  {
    const db = fakeDb(); const { call } = harness(db);
    for (const st of ['pending_payment', 'scheduled', 'releasing']) {
      const id = `XPZ-p${st.slice(0, 3)}`; await place(db, A, id); db.set(`orders/${id}/status`, st);
      assert.ok(db.get(`orders/${id}/tracking_token`), `premise ${id}: a token IS stored (only the status gates it)`);
      assert.ok(!('track_token' in (await rcpt(call, `tok-${A}`, id)).body.receipt), `🔴 V3S-PRELIVE ${st}: no token before the order is live`);
    }
    // the REAL scheduled hold (buildScheduledOrderRecord strips the token until release)
    const { buildScheduledOrderRecord } = require('./create-order-build');
    const bd = DW.withDelivery({ ctx: null }, { total_cents: 30000, subtotal_cents: 26087, tax_cents: 3913 });
    const items = [{ name: 'Margherita', qty: 2, extras: [{ name: 'Mozzarella' }] }];
    const u = buildScheduledOrderRecord({ orderId: 'XPZ-sch', orderType: 'pickup', now: 100, trackingToken: 'tk-sch', total: 300, lat: null, lng: null,
      fields: { customer_name: 'Ana', customer_phone: '50499990000', items_text: '2x Margherita', notes: '', payment_method: 'cash', pickup_time: 'standard' },
      hubSnap: { hub_lat: 1, hub_lng: 2, restaurant_name: 'R', restaurant_phone: '1' }, restaurantId: 'x_pizza', priceBreakdown: bd,
      facturaPriced: pricedLineItems(items, MENU_BY_RESTAURANT.x_pizza, EXTRAS_BY_RESTAURANT.x_pizza), cashTenderedCents: 50000, scheduledFor: 5000, releaseAt: 4000 });
    attachCustomerAttribution(u, 'XPZ-sch', A, { now: 100, total: 300, orderType: 'pickup', items_text: '2x Margherita', restaurantId: 'x_pizza', tables: codeTables('x_pizza'), items });
    await db.ref().update(u);
    assert.strictEqual(db.get('orders/XPZ-sch/status'), 'scheduled', 'premise: the real hold');
    assert.ok(!('track_token' in (await rcpt(call, `tok-${A}`, 'XPZ-sch')).body.receipt), '🔴 V3S-PRELIVE: the real scheduled hold ⇒ no token');
    // a live order with no usable stored token ⇒ absent, never null / ''
    for (const [why, v] of [['missing', null], ['empty', ''], ['not a string', 7]]) {
      await place(db, A, 'XPZ-nt'); db.set('orders/XPZ-nt/tracking_token', v);
      const rc = (await rcpt(call, `tok-${A}`, 'XPZ-nt')).body.receipt;
      assert.ok(!('track_token' in rc), `🔴 V3S-PRELIVE: a ${why} stored token ⇒ the key is absent`);
    }
  }
  ok('V3S-PRELIVE: pending_payment / scheduled / releasing (token stored or not), the real scheduled hold, and a live order without a usable stored token ⇒ the track_token key is absent');

  // ── V3S-FOREIGN: another member's LIVE order ⇒ the uniform 404, no token; its owner gets it ──
  {
    const db = fakeDb(); const { call } = harness(db); await place(db, B, 'XPZ-fb');
    const r = await rcpt(call, `tok-${A}`, 'XPZ-fb');
    assert.strictEqual(r.code, 404); assert.deepStrictEqual(r.body, { ok: false, reason: 'not_found' }, '🔴 V3S-FOREIGN: no token, no oracle');
    assert.strictEqual((await rcpt(call, `tok-${B}`, 'XPZ-fb')).body.receipt.track_token, db.get('orders/XPZ-fb/tracking_token'), 'premise: the owner gets the token');
    db.set('orders/XPZ-fb/customer_uid', A);   // the order names A, but the history entry is B's
    assert.strictEqual((await rcpt(call, `tok-${A}`, 'XPZ-fb')).code, 404, '🔴 V3S-FOREIGN: no history entry of the caller ⇒ 404');
  }
  ok('V3S-FOREIGN: another member\'s live order ⇒ the uniform 404 (no token); the owner\'s read carries it; an order naming the caller without the caller\'s history entry ⇒ 404');

  // ── V3S-TOMB: a tombstoned caller ⇒ 403, no token (premise: the same live order carries one before) ──
  {
    for (const tomb of TOMBS) {
      const db = fakeDb(); const { call } = harness(db); await place(db, A, 'XPZ-tb');
      assert.ok((await rcpt(call, `tok-${A}`, 'XPZ-tb')).body.receipt.track_token, 'premise: the live order carries a token');
      db.set(tomb, 5);
      const r = await rcpt(call, `tok-${A}`, 'XPZ-tb');
      assert.strictEqual(r.code, 403); assert.deepStrictEqual(r.body, { ok: false, reason: 'deleted' }, `🔴 V3S-TOMB ${tomb}: no token`);
    }
  }
  ok('V3S-TOMB: each of the three tombstones ⇒ 403 deleted with no token (premise: the same live order carries one before)');

  // ── R8. PLAN-3a-capp-member-reads (4) R3.2 step 1: the receipt carries the member's OWN entry's price_snapshot VERBATIM (v2 since (4),
  // the real intake writer's), only past the ownership check; a legacy entry without one ⇒ no key; the LIST is unchanged (step 3 later) ──
  {
    const RN = require('./reorder-normalize');
    const db = fakeDb(); const { call } = harness(db);
    const xItems = [{ name: 'Margherita', qty: 2, extras: [{ name: 'Mozzarella' }] }, { name: 'Margherita', qty: 1 }];
    await place(db, A, 'XPZ-ps', { items: xItems }); await place(db, B, 'XPZ-psb', { items: xItems });
    const want = db.get(`user_orders/${A}/XPZ-ps`).price_snapshot;
    assert.ok(want && want.v === 2 && want.lines.length === 2 && Array.isArray(want.lines[0].extras) && !('extras' in want.lines[1]), 'premise: the REAL intake writer stored a v2 snapshot (an extras line + a plain line)');
    assert.deepStrictEqual(want, RN.reorderPriceSnapshot(xItems, 'x_pizza', codeTables('x_pizza')), 'premise: it is the writer\'s snapshot');
    const rc = (await rcpt(call, `tok-${A}`, 'XPZ-ps')).body.receipt;
    assert.deepStrictEqual(rc.price_snapshot, want, '🔴 the receipt carries the entry\'s price_snapshot VERBATIM');
    const other = await rcpt(call, `tok-${A}`, 'XPZ-psb');
    assert.strictEqual(other.code, 404, 'another account\'s order ⇒ the uniform 404'); assert.ok(!JSON.stringify(other.body).includes('price_snapshot'), '🔴 … carrying no snapshot');
    db.set(`user_orders/${A}/XPZ-ps/price_snapshot`, null);
    assert.ok(!('price_snapshot' in (await rcpt(call, `tok-${A}`, 'XPZ-ps')).body.receipt), 'a legacy entry without a snapshot ⇒ no price_snapshot key (never null-filled)');
    await place(db, A, 'XPZ-ps2', { items: xItems });
    const row = [...(await call({ token: `tok-${A}` })).body.active, ...(await call({ token: `tok-${A}` })).body.past].find((x) => x.order_id === 'XPZ-ps2');
    assert.deepStrictEqual(row.price_snapshot, db.get(`user_orders/${A}/XPZ-ps2`).price_snapshot, 'step 1 is additive: the LIST row still carries it (dropped only in step 3, after the capp ships)');
  }
  ok('receipt R8 ((4) R3.2 step 1): the receipt carries the member\'s own entry price_snapshot (v2, from the real intake writer) VERBATIM; another account ⇒ the uniform 404 with none; a legacy entry ⇒ no key; the list is unchanged');

  // ── M1. PLAN-3a-capp-member-reads R2.1 (security, Codex r1 #2): the ONE member predicate (member-auth.memberUidOf) gates BOTH modes —
  //        a customer token that is ALSO a handheld token ⇒ 401 (the rules' handheld !== true); user_profiles/{uid}/deleting_at (the
  //        inactivity sweep's claim) ⇒ 403 deleted, like the two existing tombstones. Neither reads any history.
  {
    const db = fakeDb(); const { call } = harness(db); await place(db, A, 'XPZ-m1');
    TOK['tok-hh'] = { uid: A, customer: true, handheld: true };
    for (const [mode, run] of [['list', () => call({ token: 'tok-hh' })], ['receipt', () => rcpt(call, 'tok-hh', 'XPZ-m1')]]) {
      db.reads.length = 0;
      const r = await run();
      assert.strictEqual(r.code, 401, `🔴 ${mode}: a customer+handheld token ⇒ 401`);
      assert.deepStrictEqual(r.body, { ok: false, reason: 'unauthenticated' });
      assert.ok(!db.reads.some((x) => String(x.path).startsWith('user_orders/') || String(x.path).startsWith('orders/')), `🔴 ${mode}: no history read for a handheld token`);
    }
    delete TOK['tok-hh'];
    db.set(`user_profiles/${A}/deleting_at`, 1700000000000);
    for (const [mode, run] of [['list', () => call({ token: `tok-${A}` })], ['receipt', () => rcpt(call, `tok-${A}`, 'XPZ-m1')]]) {
      db.reads.length = 0;
      const r = await run();
      assert.strictEqual(r.code, 403, `🔴 ${mode}: user_profiles/{uid}/deleting_at ⇒ 403`);
      assert.deepStrictEqual(r.body, { ok: false, reason: 'deleted' });
      assert.ok(!db.reads.some((x) => String(x.path).startsWith('user_orders/') || String(x.path).startsWith('orders/')), `🔴 ${mode}: no history read while deleting`);
    }
  }
  ok('M1 (R2.1): both modes — a customer+handheld token ⇒ 401, user_profiles/{uid}/deleting_at ⇒ 403 deleted; neither reads any history');

  // ── D. PLAN-3a-capp-member-reads (5) 5c: driver_first_name — the rider's first name SNAPSHOTTED at delivery (delivered_by_first_name,
  //       written by the REAL writeDeliveryAttribution), served ONLY to the order's owner (orders/{id}.customer_uid re-checked per row), ONLY
  //       for a delivered / completed DELIVERY order; else null. Never the surname, display_name, uid or phone ──
  {
    const DA = require('./driver-attribution');
    const deliver = async (db, uid, id, { type = 'delivery', status = 'delivered', driver = 'drvH' } = {}) => {
      await place(db, uid, id, { type });
      db.set(`orders/${id}/status`, status); await mirror(db, uid, id, status);
      db.set(`tasks/${id}_delivery/assigned_driver_id`, driver);
      if (status === 'delivered' || status === 'completed') await DA.captureDeliveryAttributionAndDelete(db, id);
    };
    const db = fakeDb(); const { call } = harness(db);
    db.set('driver_accounts/drvH', { enabled: true, first_name: 'Hermez' });
    db.set('drivers/drvZ', { display_name: 'Zeta Gómez Pérez', name: 'zeta' });   // a driver with NO first_name
    db.set('drivers/drvH', { name: 'hermez', display_name: 'Hermez Talavera' });
    await deliver(db, A, 'XPZ-d1');                                       // A's delivered delivery by Hermez
    await deliver(db, A, 'XPZ-d2', { driver: 'drvZ' });                   // A's delivered delivery by a driver without a first name
    await deliver(db, A, 'XPZ-d3', { type: 'pickup' });                   // a pickup
    await deliver(db, A, 'XPZ-d4', { status: 'out_for_delivery' });       // not delivered yet
    assert.strictEqual(db.get('orders/XPZ-d1/delivered_by_first_name'), 'Hermez', 'premise: the real writer snapshotted the first name');
    assert.strictEqual(db.get('orders/XPZ-d2/delivered_by_name'), 'Zeta Gómez Pérez', 'premise: the cascade name exists for d2');
    const rows = Object.fromEntries((await call({ token: `tok-${A}` })).body.past.concat((await call({ token: `tok-${A}` })).body.active).map((r) => [r.order_id, r]));
    assert.strictEqual(rows['XPZ-d1'].driver_first_name, 'Hermez', '🔴 the owner\'s delivered delivery carries driver_first_name');
    assert.strictEqual(rows['XPZ-d2'].driver_first_name, null, '🔴 no first_name ⇒ null — never the display_name / username (delivered_by_name)');
    assert.strictEqual(rows['XPZ-d3'].driver_first_name, null, 'a pickup ⇒ null');
    assert.strictEqual(rows['XPZ-d4'].driver_first_name, null, 'not delivered yet ⇒ null');
    assert.strictEqual((await rcpt(call, `tok-${A}`, 'XPZ-d1')).body.receipt.driver_first_name, 'Hermez', '🔴 the receipt carries it for the owner');
    assert.strictEqual((await rcpt(call, `tok-${A}`, 'XPZ-d2')).body.receipt.driver_first_name, null, 'receipt: no first_name ⇒ null');
    assert.strictEqual((await rcpt(call, `tok-${A}`, 'XPZ-d3')).body.receipt.driver_first_name, null, 'receipt: a pickup ⇒ null');
    // a rename after the delivery: the order keeps the snapshot (point-in-time, like delivered_by_name)
    db.set('driver_accounts/drvH/first_name', 'Ermes');
    assert.strictEqual((await rcpt(call, `tok-${A}`, 'XPZ-d1')).body.receipt.driver_first_name, 'Hermez', '🔴 the snapshot survives a later rename (never read live from driver_accounts)');
    assert.strictEqual((await call({ token: `tok-${A}` })).body.past.find((r) => r.order_id === 'XPZ-d1').driver_first_name, 'Hermez', '🔴 list: the snapshot survives a later rename');
    // cross-account: B's (corrupted) history index naming A's order ⇒ the per-row customer_uid re-check serves NO name
    db.set('user_orders/' + B + '/XPZ-d1', db.get('user_orders/' + A + '/XPZ-d1'));
    const bRow = (await call({ token: `tok-${B}` })).body.past.find((r) => r.order_id === 'XPZ-d1');
    assert.ok(bRow, 'premise: the corrupted entry is listed for B');
    assert.strictEqual(bRow.driver_first_name, null, '🔴 cross-account: the order\'s customer_uid is not the caller ⇒ no name');
    assert.strictEqual((await rcpt(call, `tok-${B}`, 'XPZ-d1')).code, 404, 'the receipt stays the uniform 404 for another account');
    // a malformed stored snapshot is never served
    db.set('orders/XPZ-d1/delivered_by_first_name', 'Ana Pérez 2');
    assert.strictEqual((await rcpt(call, `tok-${A}`, 'XPZ-d1')).body.receipt.driver_first_name, null, 'a malformed snapshot ⇒ null');
    for (const leak of ['Talavera', 'Gómez', 'drvH', 'drvZ', 'delivered_by'])
      assert.ok(!JSON.stringify(rows).includes(leak), `🔴 never the surname / display_name / driver uid / internal field (${leak})`);
  }
  ok('D (5c): driver_first_name = the snapshotted first name for the OWNER\'s delivered delivery (list + receipt); null without a first_name (never the display_name), for a pickup or an undelivered order; a later rename never changes it; another account gets no name; no surname / uid leaks');

  FINISHED = true;
  console.log(`\nmy-orders: OK (${n})`);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\nmy-orders: FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });
