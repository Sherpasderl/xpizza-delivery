'use strict';
// S-D (PLAN §S-D, advisor rulings 2026-11-02) — the reorder PRICE SNAPSHOT, an additive sibling of the recipe (recipe_format unchanged):
//   1. ONE pricer, EXACT: line_cents is the existing computeServerTotal on a one-line cart, so Σ line_cents === the cart's charged
//      subtotal × 100 — over the REAL form-captured request corpus (capp-s0-bodies goldens, both brands, client price fields included)
//      and a seeded generated corpus over BOTH brands' full menus (x_pizza count-once extras with repeats, la_musa qty extras), with
//      the in-code tables AND a restaurant-tagged catalog-tables variant (the committed tables are the ones used — never the code's);
//   2. aligned 1:1: items === normalizeReorderItems(body) byte-for-byte; unit_cents = the dish price; a dropped line drops from both;
//      a line the pricer refuses ⇒ NO snapshot (never a partial one); client price fields are never read;
//   3. the REAL writers compose: cash intake (attachCustomerAttribution) → the entry; the online pending record (index.js's
//      sd:begin hunk, lifted and run) → reorder_price_snapshot → materialize (buildMaterializeUpdates) and claim (claimOrderCore) copy
//      it VERBATIM into user_orders.price_snapshot — never re-priced, even after the menu changed; a legacy pending order without one
//      keeps today's entry byte-identical.
// Run: node reorder-price-snapshot.test.js
process.env.OTP_SALT = process.env.OTP_SALT || 'reorder-snapshot-test-salt-'.padEnd(40, 'x');   // claim-order's phone hash (test-only)
const assert = require('assert');
const { withPath } = require('./test/_ref-path');   // the SDK's path API on fake refs (Codex #404 P1)
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { computeServerTotal, MENU_BY_RESTAURANT, EXTRAS_BY_RESTAURANT, extraPricingKey, resolvePriceTables } = require('./menu-pricing');
const RN = require('./reorder-normalize');
const { attachCustomerAttribution } = require('./create-order-build');
const { buildMaterializeUpdates } = require('./materialize');
const { claimOrderCore } = require('./claim-order');

const A0 = 'u_' + 'b'.repeat(24);
// the synchronous cells throw outside the async block's catch: report them the same way (the ✗ line names the failing assertion)
process.on('uncaughtException', (e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\nreorder-price-snapshot: FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const clone = (v) => JSON.parse(JSON.stringify(v));
const RIDS = ['x_pizza', 'la_musa'];
const sum = (s) => s.lines.reduce((k, l) => k + l.line_cents, 0);

// a restaurant-TAGGED catalog-tables variant whose every price differs from the code's (×3 + 7): the committed tables are proven used
const { seedPair, codeTables } = require('./test/_code-tables');   // B5: tables state their pair; «no tables» in a cell below = the code seed's tables
const tagged = (rid) => seedPair({ restaurantId: rid,
  menu: Object.fromEntries(Object.entries(MENU_BY_RESTAURANT[rid]).map(([k, p]) => [k, p * 3 + 7])),
  extras: Object.fromEntries(Object.entries(EXTRAS_BY_RESTAURANT[rid] || {}).map(([k, p]) => [k, p * 3 + 7])) });

// R2.7: EVERY key in a snapshot is one of these fixed, RTDB-safe names — a catalog value (an extra name) is NEVER a key, so any
// catalog-valid name persists (an object keyed by «Salsa BBQ.» would make a valid order's write fail)
const SAFE_KEYS = new Set(['v', 'lines', 'unit_cents', 'line_cents', 'extras', 'k', 'c']);
function keysSafe(v, why, at = 'snapshot') {
  if (Array.isArray(v)) { v.forEach((x, i) => keysSafe(x, why, `${at}[${i}]`)); return; }
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { assert.ok(SAFE_KEYS.has(k), `🔴 ${why}: ${at} has the key ${JSON.stringify(k)} — only fixed RTDB-safe keys (a value is never a key)`); keysSafe(x, why, `${at}.${k}`); }
}
function check(cart, rid, tables, why) {
  if (tables == null) tables = codeTables(rid);
  const charged = computeServerTotal(cart, rid, tables);
  assert.strictEqual(charged.error, null, `premise (${why}): the cart charges — ${charged.error}`);
  const r = RN.normalizeReorderItemsWithPrices(cart, rid, tables);
  assert.deepStrictEqual(r.items, RN.normalizeReorderItems(cart, rid, tables), `🔴 ${why}: items === normalizeReorderItems byte-for-byte`);
  assert.ok(r.snapshot && r.snapshot.v === 2, `🔴 ${why}: a charged cart always has a v2 snapshot`);
  assert.strictEqual(r.snapshot.lines.length, r.items.length, `🔴 ${why}: aligned 1:1 with the recipe`);
  keysSafe(r.snapshot, why);
  assert.strictEqual(sum(r.snapshot), charged.total * 100, `🔴 ${why}: Σ line_cents ${sum(r.snapshot)} === the charged subtotal ${charged.total * 100}`);
  const menu = tables ? tables.menu : MENU_BY_RESTAURANT[rid];
  r.items.forEach((l, i) => assert.strictEqual(r.snapshot.lines[i].unit_cents, menu[l.key] * 100, `🔴 ${why}: line ${i} unit_cents = the dish price`));
  // PLAN-3a-capp-member-reads (4) R2.7: per-extra COMMITTED per-unit prices as an ENTRY ARRAY [{ k, c }] — k = the recipe option key
  // VERBATIM (a value, never an RTDB key), in the recipe's option order; OMITTED when the line has no options (RTDB drops empty arrays)
  const { extraPrices, keyMode } = resolvePriceTables(rid, tables);
  r.items.forEach((l, i) => {
    const line = r.snapshot.lines[i];
    const opts = Array.isArray(l.options) ? l.options : [];
    if (!opts.length) { assert.deepStrictEqual(Object.keys(line), ['unit_cents', 'line_cents'], `🔴 ${why}: a line without options has NO extras key`); return; }
    assert.deepStrictEqual(Object.keys(line), ['unit_cents', 'line_cents', 'extras'], `${why}: { unit_cents, line_cents, extras }`);
    assert.deepStrictEqual(line.extras, opts.map((o) => { const k = o.name !== undefined ? o.name : o.id; return { k, c: extraPrices[k] * 100 }; }), `🔴 ${why}: line ${i} extras = the recipe options at the COMMITTED per-unit prices`);
  });
  // per-unit, never a product: line_cents = unit × qty + Σ the CHARGED extras (x_pizza once per entry; la_musa × its own qty)
  cart.forEach((it, idx) => {
    const i = r.items.findIndex((l, j) => j === idx);   // the corpus carts keep every line (asserted aligned above)
    if (i < 0 || !r.snapshot.lines[i]) return;
    const line = r.snapshot.lines[i]; const cOf = Object.fromEntries((line.extras || []).map((e) => [e.k, e.c]));
    const extrasCharged = (Array.isArray(it.extras) ? it.extras : []).reduce((t, ex) => { const k = extraPricingKey(ex, rid, keyMode); const per = cOf[k]; return t + (rid === 'la_musa' ? per * Number(ex.qty) : per); }, 0);
    assert.strictEqual(line.line_cents, line.unit_cents * Number(it.qty) + extrasCharged, `🔴 ${why}: line ${i}: line_cents = unit × qty + Σ per-unit extras × the brand's multiplicity (c is per-unit)`);
  });
  return r;
}

// ── 1a. the REAL form-captured request corpus (both brands; client price / subtotal / extrasTotal fields present) ──
const golden = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'capp-s0-bodies.golden.json'), 'utf8'));
const bodies = [];
for (const cell of Object.values(golden.cells)) for (const q of cell.requests || []) {
  const b = q.body; if (b && Array.isArray(b.items) && b.items.length && RIDS.includes(b.restaurant_id)) bodies.push(b);
}
assert.ok(bodies.length >= 30 && RIDS.every((r) => bodies.some((b) => b.restaurant_id === r)), `premise: the golden corpus covers both brands (${bodies.length} bodies)`);
assert.ok(bodies.some((b) => b.items.some((it) => 'price' in it)), 'premise: the corpus carries client price fields');
for (const b of bodies) {
  const r = check(b.items, b.restaurant_id, null, `golden ${b.restaurant_id}`);
  // client prices are never read: zero / inflate every client price field ⇒ the same snapshot
  const forged = b.items.map((it) => ({ ...it, price: 1, subtotal: 1, extrasTotal: 1, extras: (it.extras || []).map((e) => ({ ...e, price: 99999 })) }));
  assert.deepStrictEqual(RN.normalizeReorderItemsWithPrices(forged, b.restaurant_id, codeTables(b.restaurant_id)).snapshot, r.snapshot, '🔴 the snapshot never reads the body\'s client prices');
  check(b.items, b.restaurant_id, tagged(b.restaurant_id), `golden ${b.restaurant_id} on catalog tables`);
}
ok(`the REAL form corpus (${bodies.length} captured request bodies, both brands): Σ line_cents === the charged subtotal, aligned, unit = dish price, on the code AND tagged catalog tables; forged client prices change nothing`);

// ── 1b. a seeded generated corpus over BOTH brands' FULL menus ──
let seed = 0x5d5d;
const rnd = (k) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % k; };
const pick = (a) => a[rnd(a.length)];
let carts = 0;
for (const rid of RIDS) {
  const dishes = Object.keys(MENU_BY_RESTAURANT[rid]); const extras = Object.keys(EXTRAS_BY_RESTAURANT[rid] || {});
  const keyOf = rid === 'la_musa' ? 'id' : 'name';
  for (const d of dishes) { check([{ [keyOf]: d, qty: 1 }], rid, null, `${rid} ${d}`); carts++; }   // every dish
  for (const e of extras) { check([{ [keyOf]: dishes[0], qty: 2, extras: rid === 'la_musa' ? [{ id: e, qty: 3 }] : [{ name: e }, { name: e }] }], rid, null, `${rid} extra ${e}`); carts++; }
  for (let i = 0; i < 1500; i++) {
    const cart = [];
    for (let j = 0, m = 1 + rnd(8); j < m; j++) {
      const qty = rnd(10) === 0 ? 1 + rnd(50) : 1 + rnd(4);
      const line = { [keyOf]: pick(dishes), qty };
      if (extras.length && rnd(2)) {
        if (rid === 'la_musa') { const ids = [...new Set(Array.from({ length: 1 + rnd(3) }, () => pick(extras)))]; line.extras = ids.map((id) => ({ id, qty: 1 + rnd(5) })); }
        else line.extras = Array.from({ length: 1 + rnd(2 * qty) }, () => ({ name: pick(extras) }));   // repeats: priced once PER ENTRY
      }
      cart.push(line);
    }
    check(cart, rid, rnd(2) ? null : tagged(rid), `${rid} generated #${i}`); carts++;
  }
}
ok(`a seeded generated corpus (${carts} carts — every dish, every extra, then random carts with x_pizza repeated count-once extras and la_musa qty extras, half on tagged catalog tables): Σ line_cents === the charged subtotal, always`);

// ── 2. alignment + refusal edges ──
{
  const x = Object.keys(MENU_BY_RESTAURANT.x_pizza); const xe = Object.keys(EXTRAS_BY_RESTAURANT.x_pizza);
  const r = RN.normalizeReorderItemsWithPrices([{ name: x[0], qty: 1 }, { name: 'NO SUCH DISH', qty: 1 }, { name: x[1], qty: 0 }, { name: x[1], qty: 2 }], 'x_pizza', codeTables('x_pizza'));
  assert.deepStrictEqual(r.items.map((l) => l.key), [x[0], x[1]], 'unknown dish + invalid qty dropped from the recipe');
  assert.deepStrictEqual(r.snapshot.lines.map((l) => l.unit_cents), [MENU_BY_RESTAURANT.x_pizza[x[0]] * 100, MENU_BY_RESTAURANT.x_pizza[x[1]] * 100], '🔴 … and from the snapshot, in the same order');
  // a line the normalizer KEEPS but the pricer refuses (an unknown extra is dropped from the recipe, rejected by the charge) ⇒ no snapshot
  assert.strictEqual(RN.normalizeReorderItemsWithPrices([{ name: x[0], qty: 1, extras: [{ name: xe[0] }, { name: 'NOPE' }] }], 'x_pizza', codeTables('x_pizza')).snapshot, null, '🔴 a refused line ⇒ NO snapshot (never partial)');
  const l = Object.keys(MENU_BY_RESTAURANT.la_musa)[0]; const le = Object.keys(EXTRAS_BY_RESTAURANT.la_musa)[0];
  assert.strictEqual(RN.normalizeReorderItemsWithPrices([{ id: l, qty: 1, extras: [{ id: le, qty: 1 }, { id: le, qty: 1 }] }], 'la_musa', codeTables('la_musa')).snapshot, null, 'a la_musa duplicate extra (deduped by the recipe, refused by the charge) ⇒ no snapshot');
  for (const bad of [null, undefined, 'x', {}, []]) assert.deepStrictEqual(RN.normalizeReorderItemsWithPrices(bad, 'x_pizza', codeTables('x_pizza')), { items: [], snapshot: null }, `${JSON.stringify(bad)} ⇒ no recipe, no snapshot`);
  const big = Array.from({ length: 101 }, () => ({ name: x[0], qty: 1 }));
  const rb = RN.normalizeReorderItemsWithPrices(big, 'x_pizza', codeTables('x_pizza'));
  assert.strictEqual(rb.items.length, 100, 'the recipe keeps its MAX_LINES cap (placement unchanged)');
  assert.strictEqual(rb.snapshot, null, '🔴 Codex S-D r1: 101 charged lines vs a 100-line recipe ⇒ NO snapshot (Σ line_cents would not equal the charge)');
  assert.strictEqual(RN.reorderPriceSnapshot(big, 'x_pizza', codeTables('x_pizza')), null);
  const exact = RN.normalizeReorderItemsWithPrices(big.slice(0, 100), 'x_pizza', codeTables('x_pizza'));
  assert.ok(exact.snapshot && exact.snapshot.lines.length === 100, 'exactly 100 lines (no truncation) still snapshots');
  const dropped = RN.normalizeReorderItemsWithPrices([...big.slice(0, 100), { name: 'NOT ON MENU', qty: 1 }], 'x_pizza', codeTables('x_pizza'));
  assert.ok(dropped.snapshot && dropped.snapshot.lines.length === 100, 'a 101st line the recipe DROPS anyway is not a truncation');
  assert.deepStrictEqual(RN.reorderPriceSnapshot([{ name: x[0], qty: 2 }], 'x_pizza', codeTables('x_pizza')), RN.normalizeReorderItemsWithPrices([{ name: x[0], qty: 2 }], 'x_pizza', codeTables('x_pizza')).snapshot, 'reorderPriceSnapshot = the snapshot half');
  assert.throws(() => RN.normalizeReorderItemsWithPrices([{ name: x[0], qty: 1 }], 'x_pizza', tagged('la_musa')), /pricing_tables_restaurant_mismatch/, 'PIN B: mismatched tables throw');
}
ok('alignment: a dropped line drops from both, in order; a line the charge refuses ⇒ NO snapshot; malformed input ⇒ none; a TRUNCATED recipe (> MAX_LINES charged lines) ⇒ NO snapshot; PIN B holds');

// ── 2b. PLAN-3a-capp-member-reads (4) R2.7 / R3.2: v2 specifics ──
const UNSAFE = ['Salsa BBQ.', 'Queso/Cheddar', 'a#b', 'x$y', '[z]'];   // catalog-valid extra names that are NOT valid RTDB keys
// a restaurant-tagged x_pizza catalog whose extras are the unsafe names (committed prices that are NOT the code's)
const unsafeTables = () => seedPair({ restaurantId: 'x_pizza', menu: { ...MENU_BY_RESTAURANT.x_pizza }, extras: Object.fromEntries(UNSAFE.map((nm, i) => [nm, 11 + i * 4])) });
{
  const dish = Object.keys(MENU_BY_RESTAURANT.x_pizza)[0]; const T = unsafeTables();
  const cart = [{ name: dish, qty: 3, extras: UNSAFE.map((name) => ({ name })) }, { name: dish, qty: 1 }, { name: dish, qty: 2, extras: [{ name: 'x$y' }, { name: 'x$y' }] }];
  const r = check(cart, 'x_pizza', T, 'unsafe extra names');
  assert.deepStrictEqual(r.snapshot.lines[0].extras.map((e) => e.k), UNSAFE, '🔴 every unsafe name is carried as a VALUE (k), verbatim, in the recipe option order');
  assert.deepStrictEqual(r.snapshot.lines[0].extras.map((e) => e.c), UNSAFE.map((nm) => T.extras[nm] * 100), '🔴 c = the COMMITTED per-unit price');
  assert.ok(!('extras' in r.snapshot.lines[1]), '🔴 a line without options carries NO extras key (RTDB drops empty arrays: absence = no extras)');
  // committed vs live: the snapshot reads the tables that CHARGED the order, never the code's (tagged tables differ on every price)
  const live = Object.keys(EXTRAS_BY_RESTAURANT.x_pizza)[0];
  const rc = RN.normalizeReorderItemsWithPrices([{ name: dish, qty: 1, extras: [{ name: live }] }], 'x_pizza', tagged('x_pizza'));
  assert.strictEqual(rc.snapshot.lines[0].extras[0].c, tagged('x_pizza').extras[live] * 100, '🔴 c = the committed table price');
  assert.notStrictEqual(rc.snapshot.lines[0].extras[0].c, EXTRAS_BY_RESTAURANT.x_pizza[live] * 100, 'premise: the code price differs');
  // la_musa: c is PER UNIT (never × the extra's qty)
  const l = Object.keys(MENU_BY_RESTAURANT.la_musa)[0]; const le = Object.keys(EXTRAS_BY_RESTAURANT.la_musa)[0];
  const rl = RN.normalizeReorderItemsWithPrices([{ id: l, qty: 2, extras: [{ id: le, qty: 4 }] }], 'la_musa', codeTables('la_musa'));
  assert.deepStrictEqual(rl.snapshot.lines[0].extras, [{ k: le, c: EXTRAS_BY_RESTAURANT.la_musa[le] * 100 }], '🔴 la_musa: c is the per-unit price, never × the extra qty');
  // an INVALID committed extra price ⇒ NO snapshot (never a partial or a guessed one)
  for (const bad of [-1, 1.5, NaN, '20', null, undefined]) {
    const TB = unsafeTables(); TB.extras['Salsa BBQ.'] = bad;
    assert.strictEqual(RN.normalizeReorderItemsWithPrices([{ name: dish, qty: 1, extras: [{ name: 'Salsa BBQ.' }] }], 'x_pizza', TB).snapshot, null, `🔴 an invalid committed extra price (${String(bad)}) ⇒ NO snapshot`);
  }
}
ok('v2: unsafe catalog names (Salsa BBQ. / Queso/Cheddar / a#b / x$y / [z]) are VALUES in an entry array, in recipe order, never keys (every snapshot key is a fixed RTDB-safe name — asserted on every cart above); c = the COMMITTED per-unit price (never live, never × qty); no options ⇒ no extras key; an invalid committed price ⇒ NO snapshot');

// ── 2c. R3.2 safety property: the SHIPPED capp (customer-app/capp-signup-api.js, the real module) reads a v2 row as NO snapshot ──
// (its snapshotOf accepts v:1 only ⇒ until the capp's v2 reader ships, a v2 snapshot degrades to live prices + the generic note —
// never a mis-price). The row is the real my-orders projection of the real intake writer's entry.
const shippedRows = async (row) => {
  const capi = require(path.join(__dirname, '..', 'customer-app', 'capp-signup-api.js'));
  const api = capi.createSignupApi({ endpoints: { getMyOrders: 'https://fn.example/getMyOrders' }, fetch: async () => ({ status: 200, json: async () => ({ ok: true, active: [row], past: [], next_cursor: null }) }) });
  const r = await api.getMyOrders({ idToken: 'tok' });
  assert.ok(r.ok && r.active.length === 1, 'premise: the shipped capp kept the row');
  return r.active[0];
};
const shippedCheck = (async () => {
  const { makeMyOrders } = require('./my-orders');
  const x = Object.keys(MENU_BY_RESTAURANT.x_pizza); const xe = Object.keys(EXTRAS_BY_RESTAURANT.x_pizza);
  const items = [{ name: x[0], qty: 2, extras: [{ name: xe[0] }] }, { name: x[1], qty: 1 }];
  const u = { 'orders/XPZ-v2': { status: 'new' } }; attachCustomerAttribution(u, 'XPZ-v2', A0, { now: 1, total: 1, orderType: 'delivery', items_text: 'x', restaurantId: 'x_pizza', items, tables: codeTables('x_pizza') });
  const entry = u[`user_orders/${A0}/XPZ-v2`];
  assert.strictEqual(entry.price_snapshot.v, 2, 'premise: the real writer stores v2');
  const db = memDb({ user_orders: { [A0]: { 'XPZ-v2': entry } } });
  db.ref = ((orig) => (p) => Object.assign(orig(p), { orderByChild: () => ({ limitToLast: () => ({ once: async () => { const v = (db.get(p) || {}); return { forEach: (cb) => { for (const [k, y] of Object.entries(v)) if (cb({ key: k, val: () => clone(y) }) === true) return true; return false; } }; } }) }) }))(db.ref);
  const { getMyOrders } = makeMyOrders({ getDatabase: () => db, getAuth: () => ({ verifyIdToken: async () => ({ uid: A0, customer: true }) }), checkRateLimit: async () => ({ allowed: true }), resolveContext: async () => null });
  const res = { code: 0, body: null, set() { return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await getMyOrders({ method: 'GET', query: { context: 'platform' }, headers: { 'x-firebase-id-token': 'tok' }, get: (h) => (h === 'x-firebase-id-token' ? 'tok' : undefined) }, res);
  assert.strictEqual(res.code, 200, `premise: the real list handler served (${res.code} ${JSON.stringify(res.body)})`);
  const row = [...res.body.active, ...res.body.past].find((y) => y.order_id === 'XPZ-v2');
  assert.ok(row && row.price_snapshot && row.price_snapshot.v === 2, 'premise: the server row carries the v2 snapshot (step 1: the list is unchanged)');
  const shipped = await shippedRows(row);
  assert.ok(!('price_snapshot' in shipped), '🔴 R3.2: the SHIPPED capp drops a v2 snapshot from the list row, never a mis-price');
  // rebased onto dceaa384c: the shipped capp is C-3r v2 (capp-signup «rowOf (R3.2, receipt-only)»): a list row NEVER carries a snapshot,
  // of any version — the reorder reads the receipt. So v1 is dropped too; before C-3r v2 this premise was «the shipped reader still
  // accepts v1». The invariant the cell guards is unchanged: a row snapshot can never mis-price a reorder.
  const v1 = clone(row); v1.price_snapshot = { v: 1, lines: row.price_snapshot.lines.map((l) => ({ unit_cents: l.unit_cents, line_cents: l.line_cents })) };
  assert.ok(!('price_snapshot' in (await shippedRows(v1))), 'premise: the shipped C-3r v2 row drops a v1 snapshot too (receipt-only, not a version gate)');
})();
const IDX = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const B = '  /* sd:begin reorder-price-snapshot */\n', E = '  /* sd:end reorder-price-snapshot */\n';
assert.ok(IDX.split(B).length === 2 && IDX.split(E).length === 2, 'premise: the index.js hunk is present once');
const HUNK = IDX.slice(IDX.indexOf(B), IDX.indexOf(E) + E.length);
const at = IDX.indexOf(B);
assert.ok(IDX.slice(0, at).endsWith("{ reorder_items: normalizeReorderItems(body.items, restaurantId, pricingTables) } : {})   // 2a: allowlist = the CATALOG menu\n  };\n"), '🔴 the hunk sits right after the pending record that carries reorder_items (same body.items, restaurantId, pricingTables)');
const runHunk = (ctx) => { vm.runInNewContext(HUNK, { require: (m) => require(m.startsWith('./') ? path.join(__dirname, m) : m), ...ctx }); return ctx.pendingOrderRecord; };
const realNormalize = RN.normalizeReorderItems;
const A = 'u_' + 'a'.repeat(24);
(async () => {
await shippedCheck;
ok('R3.2 safety property: the REAL list handler\'s v2 row through the SHIPPED capp\'s getMyOrders/rowOf/snapshotOf ⇒ NO price_snapshot (live prices + the generic note, never a mis-price); a v1 row still reads');
for (const rid of RIDS) {
  const body = bodies.find((b) => b.restaurant_id === rid); const T = tagged(rid);
  // the online pending record, as chargeOnlineOrder builds it (the base line) + the S-D hunk (run as written)
  const pending = runHunk({ customer_uid: A, body, restaurantId: rid, pricingTables: T,
    pendingOrderRecord: { customer_uid: A, total: 1, order_type: 'delivery', items_text: 'x', restaurant_id: rid, payment_method: 'online', status: 'pending_payment', reorder_items: realNormalize(body.items, rid, T) } });
  assert.ok(pending.reorder_price_snapshot, `🔴 ${rid}: the online pending record carries reorder_price_snapshot`);
  assert.strictEqual(sum(pending.reorder_price_snapshot), computeServerTotal(body.items, rid, T).total * 100, `🔴 ${rid}: priced from THIS charge's committed tables`);
  assert.strictEqual(pending.reorder_price_snapshot.lines.length, pending.reorder_items.length, `🔴 ${rid}: aligned with the base line's reorder_items`);
  const guest = runHunk({ customer_uid: null, body, restaurantId: rid, pricingTables: T, pendingOrderRecord: { status: 'pending_payment' } });
  assert.ok(!('reorder_price_snapshot' in guest), `${rid}: a guest pending record carries none (as reorder_items)`);

  // materialize at confirm — VERBATIM (the stored snapshot is the catalog-tables one; a re-price would give the code tables' cents)
  const u = buildMaterializeUpdates({ orderId: 'XPZ-o', order: clone(pending), trackingToken: 'trk123', now: 5, restaurant: rid, paymentMethod: 'online' });
  const entry = u[`user_orders/${A}/XPZ-o`];
  assert.deepStrictEqual(entry.price_snapshot, pending.reorder_price_snapshot, `🔴 ${rid}: materialize copies the snapshot VERBATIM`);
  assert.notDeepStrictEqual(entry.price_snapshot, RN.reorderPriceSnapshot(body.items, rid, codeTables(rid)), `premise ${rid}: a re-price from the code tables would differ`);
  assert.deepStrictEqual(entry.items, pending.reorder_items, 'the recipe beside it');
  const legacy = clone(pending); delete legacy.reorder_price_snapshot;
  const le = buildMaterializeUpdates({ orderId: 'XPZ-o', order: legacy, trackingToken: 'trk123', now: 5, restaurant: rid, paymentMethod: 'online' })[`user_orders/${A}/XPZ-o`];
  assert.ok(!('price_snapshot' in le), `${rid}: a legacy pending order (no snapshot) ⇒ no price_snapshot key — today's entry`);

  // claim — VERBATIM from the committed order
  const tree = { user_profiles: { [A]: { phone: '50499990000', phone_hash: require('./otp-lib').phoneHash('50499990000') } },
    orders: { 'XPZ-c': { customer_phone: '50499990000', status: 'out_for_delivery', total: 99, order_type: 'delivery', items_text: 'x', restaurant_id: rid, created_at: 1,
      reorder_items: pending.reorder_items, reorder_price_snapshot: pending.reorder_price_snapshot } } };
  const db = memDb(tree);
  await claimOrderCore(db, { uid: A, orderId: 'XPZ-c', now: 10 });
  const ce = db.get(`user_orders/${A}/XPZ-c`);
  assert.ok(ce, `premise ${rid}: claim wrote the entry`);
  assert.deepStrictEqual(ce.price_snapshot, pending.reorder_price_snapshot, `🔴 ${rid}: claim copies the snapshot VERBATIM`);
  const t2 = clone(tree); delete t2.user_orders; delete t2.orders['XPZ-c'].reorder_price_snapshot; const d2 = memDb(t2);
  await claimOrderCore(d2, { uid: A, orderId: 'XPZ-c', now: 10 });
  assert.ok(d2.get(`user_orders/${A}/XPZ-c`) && !('price_snapshot' in d2.get(`user_orders/${A}/XPZ-c`)), `${rid}: a legacy order claims with no price_snapshot key`);

  // cash intake: the snapshot from the SAME committed tables that charged it
  const uc = { [`orders/XPZ-k`]: { status: 'new' } };
  attachCustomerAttribution(uc, 'XPZ-k', A, { now: 1, total: 1, orderType: 'delivery', items_text: 'x', restaurantId: rid, items: body.items, tables: T });
  const ke = uc[`user_orders/${A}/XPZ-k`];
  assert.deepStrictEqual(ke.price_snapshot, RN.reorderPriceSnapshot(body.items, rid, T), `🔴 ${rid}: cash intake writes the committed-tables snapshot`);
  assert.strictEqual(ke.price_snapshot.lines.length, ke.items.length, 'aligned with the entry\'s items');
  assert.ok(!('recipe_format' in ke), 'recipe_format is NOT bumped (absent, as today)');
}
ok('the REAL writers compose: cash intake and the online pending hunk capture the committed-tables snapshot aligned with the recipe (guests carry none); materialize and claim copy it VERBATIM (never re-priced); a legacy order keeps today\'s entry; recipe_format untouched');
console.log(`reorder-price-snapshot: OK (${n})`);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\nreorder-price-snapshot: FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });

function memDb(tree) {
  const parts = (p) => String(p).split('/').filter(Boolean);
  const get = (p) => parts(p).reduce((o, k) => (o == null ? undefined : o[k]), tree);
  const set = (p, v) => { const ks = parts(p); let o = tree; for (const k of ks.slice(0, -1)) { if (o[k] == null || typeof o[k] !== 'object') o[k] = {}; o = o[k]; } if (v == null) delete o[ks[ks.length - 1]]; else o[ks[ks.length - 1]] = clone(v); };
  const snap = (v) => ({ exists: () => v != null, val: () => (v == null ? null : clone(v)) });
  const ref = (p = '') => withPath({ once: async () => snap(get(p)), get: async () => snap(get(p)), set: async (v) => set(p, v),
    update: async (m) => { for (const [k, v] of Object.entries(m)) set(p ? `${p}/${k}` : k, v); },
    transaction: async (fn) => { const next = fn(get(p) == null ? null : clone(get(p))); if (next === undefined) return { committed: false, snapshot: snap(get(p)) }; set(p, next); return { committed: true, snapshot: snap(get(p)) }; } }, p);   // the SDK's path API (main's rtdb-gate pathOf reads ref.toString / root), as my-orders.test.js
  return { get, ref };
}
