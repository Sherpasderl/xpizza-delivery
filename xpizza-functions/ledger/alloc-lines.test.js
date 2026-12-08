'use strict';
// PAYOUTS S8b-L (PLAN-payouts-s8b-L-proof r5; Codex #619 APPROVED) — the priced item lines of the allocation snapshot (v2), the pure and the
// honest-model cells. The writer cells run where the writers run: the cash sites on the emulator (test:ledger-s1), the hosted and SDK
// sites over the honest model (ledger/ledger-s1-sites.test.js). Every cell runs (a failure is recorded, the file exits 1 at the end), so a
// planted mutant shows every assertion it breaks.
// Run: node ledger/alloc-lines.test.js
const assert = require('assert');
const MP = require('../menu-pricing');
const LA = require('./alloc-snapshot');
const AL = require('./alloc-lines');
const PJ = require('./projector');
const RB = require('./rebuild');
const EV = require('./evidence');
const { makeHonestDb } = require('../_honest-rtdb-model');
const { buildCreateOrderUpdates } = require('../create-order-build');
const DW = require('../delivery/delivery-wire');
const P = require('../delivery/delivery-pricing');

let n = 0; const failed = [];
async function cell(label, fn) { try { await fn(); console.log(`  ✓ ${++n} ${label}`); } catch (e) { console.error(`  ✗ ${label}`); console.error(`  ✗ ${(e && e.message) || e}`); failed.push(label); } }
const stored = (v) => { if (v === null || typeof v !== 'object') return v; if (Array.isArray(v)) return v.map(stored); const o = {}; for (const [k, x] of Object.entries(v)) { const y = stored(x); if (y !== null && !(typeof y === 'object' && !Array.isArray(y) && !Object.keys(y).length)) o[k] = y; } return o; };

// pricing tables in the catalog's own shape (menu / extras + the attached key mode and labels)
// B5: tables state their PAIR (key mode + extras model) — pricing reads both from them, never from the restaurant id
const tablesOf = (rid, km, labels = { m1: 'Pizza Uno', m2: 'Pizza Dos', r1: 'Pizza Regalo' }, model = 'count_once') => { const t = { restaurantId: rid, menu: { m1: 100, m2: 80, r1: 120 }, extras: { e1: 10, e2: 20 } }; MP.withPair(t, { key_mode: km, extras_model: model }); MP.attachTablesLabels(t, labels); return t; };
const cart = (km, eq) => [{ [km]: 'm1', qty: 2, extras: [{ [km]: 'e1', qty: eq }] }, { [km]: 'm2', qty: 1 }];
// an order record shaped as createOrder's builder writes it, whose food equals the cart's priced total (L3 binds them)
function recordFor(totalLempiras, extra = {}) {
  const food = totalLempiras * 100; const tax = Math.round(food * 3 / 23); const sub = food - tax;
  return { restaurant_id: 'tb_rest', created_at: 1797000000000, payment_method: 'cash', order_type: 'pickup', total_cents: food, subtotal_cents: sub, tax_cents: tax, ...extra };
}

(async () => {
  // ── L1 (advisor 12-04; B5 commit B): computeServerTotal against an INDEPENDENT recorded baseline (the d9c4d90bf pricer's totals and errors).
  //    What selected a column there was the restaurant id; since B5 it is the PAIR the tables state — the id decides nothing. ──
  await cell('PRICE-CROSS (L1): pair (id + qty / id + count_once / name + count_once) × two restaurant ids, extras of qty 1 and 3 — computeServerTotal\'s { total, error } equals the RECORDED d9c4d90bf baseline for that pair, errors included, whatever the restaurant id', async () => {
    const PAIRS = { 'id/qty': { 1: 290, 3: 310 }, 'id/count_once': { 1: 290, 3: 290 }, 'name/count_once': { 1: 290, 3: 290 } };
    const of = (rid, km, model) => tablesOf(rid, km, undefined, model);
    for (const rid of ['la_musa', 'tb_rest']) for (const [k, byEq] of Object.entries(PAIRS)) { const [km, model] = k.split('/');
      for (const eq of [1, 3]) assert.deepStrictEqual(MP.computeServerTotal(cart(km, eq), rid, of(rid, km, model)), { total: byEq[eq], error: null }, `🔴 PRICE-CROSS: the recorded total for the pair (${rid}/${k}/${eq})`); }
    assert.throws(() => of('la_musa', 'name', 'qty'), /pricing_pair_invalid/, '🔴 PRICE-CROSS: name + qty is not a pair (qty requires id)');
    // the #616 probe: id-keyed count-once tables, one item + an extra of qty 3 prices 110 (the extra counted once), not 130
    assert.deepStrictEqual(MP.computeServerTotal([{ id: 'm1', qty: 1, extras: [{ id: 'e1', qty: 3 }] }], 'tb_rest', of('tb_rest', 'id', 'count_once')), { total: 110, error: null }, '🔴 PRICE-CROSS: computeServerTotal unchanged (#616 probe 110)');
    const ERR = { unknown: [[{ x: 'zz', qty: 1 }], 'unknown menu item: zz', 'unknown menu item: zz'], qty: [[{ x: 'm1', qty: 0 }], 'invalid quantity for m1', 'invalid quantity for m1'],
      dup: [[{ x: 'm1', qty: 1, extras: [{ x: 'e1', qty: 1 }, { x: 'e1', qty: 1 }] }], 'duplicate extra e1', null], uextra: [[{ x: 'm1', qty: 1, extras: [{ x: 'zz', qty: 1 }] }], 'unknown extra: zz', 'unknown extra: zz'],
      eqty: [[{ x: 'm1', qty: 1, extras: [{ x: 'e1', qty: 99 }] }], 'invalid quantity for extra e1', null], nonarr: [[{ x: 'm1', qty: 1, extras: 'x' }], 'invalid extras for m1', null] };
    for (const rid of ['la_musa', 'tb_rest']) for (const pk of Object.keys(PAIRS)) for (const [k, [c, qtyErr, onceErr]] of Object.entries(ERR)) {
      const [km, model] = pk.split('/');
      const items = JSON.parse(JSON.stringify(c).replace(/"x"/g, JSON.stringify(km)));
      const want = model === 'qty' ? qtyErr : onceErr; const got = MP.computeServerTotal(items, rid, of(rid, km, model));
      assert.strictEqual(got.error, want, `🔴 PRICE-CROSS: the recorded error for the pair (${rid}/${pk}/${k})`);
      if (want) assert.ok(Number.isNaN(got.total), `🔴 PRICE-CROSS: computeServerTotal unchanged (${rid}/${pk}/${k} NaN)`);
    }
  });
  await cell('PRICE-SUM (L1, advisor 12-04): over the REAL menu tables (both code-seeded restaurants, each of the three valid pairs), Σ computeServerTotal([item]) === computeServerTotal(cart), and Σ the priced lines === the cart total — computeServerTotal is purely per item (any future cross-item logic turns THIS red)', async () => {
    const carts = [];
    for (const rid of ['x_pizza', 'la_musa']) {
      const menu = MP.MENU_BY_RESTAURANT[rid]; const extras = MP.EXTRAS_BY_RESTAURANT[rid] || {};
      const keys = Object.keys(menu); const ex = Object.keys(extras);
      assert.ok(keys.length >= 3 && ex.length >= 2, `premise: ${rid} has real items and extras`);
      const mk = (f) => [{ [f]: keys[0], qty: 2, extras: [{ [f]: ex[0], qty: 3 }, { [f]: ex[1], qty: 1 }] }, { [f]: keys[1], qty: 1 }, { [f]: keys[2], qty: 3, extras: [{ [f]: ex[1], qty: 2 }] }];
      for (const [km, model] of [['id', 'qty'], ['id', 'count_once'], ['name', 'count_once']]) {   // the REAL prices in the catalog's table shape, each valid pair, labelled
        const t = MP.attachTablesLabels(MP.withPair({ restaurantId: rid, menu, extras }, { key_mode: km, extras_model: model }), Object.fromEntries(keys.map((k) => [k, `L ${k}`.slice(0, 120)])));
        carts.push([rid, t, mk(km)]);
      }
    }
    for (const [rid, t, cart] of carts) {
      const whole = MP.computeServerTotal(cart, rid, t); assert.ok(whole.error === null && whole.total > 0, `premise: ${rid} cart prices (${whole.error})`);
      const sum = cart.reduce((a, it) => a + MP.computeServerTotal([it], rid, t).total, 0);
      assert.strictEqual(sum, whole.total, `🔴 PRICE-SUM: Σ per-item = the cart total (${rid}, ${JSON.stringify(MP.pairOfTables(t))})`);
      { const l = AL.pricedLinesOf(cart, rid, t, null); assert.strictEqual(l.lines && l.lines.reduce((a, x) => a + x.line_gross_cents, 0), whole.total * 100, `🔴 PRICE-SUM: Σ the priced lines = the cart total (${rid}, ${MP.keyModeOfTables(t)})`); }
    }
  });
  await cell('REWARD-EXTRA-LABEL (Codex #638 P2-1): a REDEEMED catalog extra that was RENAMED (La Musa rice_white), published and read through the REAL catalog publish / reader / pricing resolver, keeps the order\'s lines — its comped line labelled by THE intake\'s resolver (freeLineLabel, the x: namespace)', async () => {
    const { makeDb } = require('../catalog/firestore-fake'); const { publishVersion } = require('../catalog/catalog-publish');
    const { buildSourceCandidate } = require('../catalog/candidate-validate'); const { buildSourceFromCode } = require('../tools/seed-source-store');
    const { createCatalogReader } = require('../catalog/catalog'); const { createPricingResolver } = require('../catalog/pricing-tables'); const CF = require('../catalog/catalog-firestore');
    const quiet = async (fn) => { const l = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = l; } };
    const src = JSON.parse(JSON.stringify(buildSourceFromCode('la_musa'))); const rw = src.extras.find((x) => x.key === 'rice_white');
    assert.ok(rw && (src.structure.redeem_eligible_extras || []).includes('rice_white'), 'premise: rice_white is a La Musa reward-eligible extra');
    rw.display.name = 'Arroz Blanco de la casa'; src.frozen_extra_keys = { rice_white: { display_id: String(rw.display.id), field: 'name' } };
    const { inputs, built } = buildSourceCandidate('la_musa', src);
    const input = { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: 'p21', ...(built.key_mode == null ? {} : { key_mode: built.key_mode }), ...(built.extras_model == null ? {} : { extras_model: built.extras_model }), ...(built.frozen_keys == null ? {} : { frozen_keys: built.frozen_keys }), ...(built.frozen_extra_keys == null ? {} : { frozen_extra_keys: built.frozen_extra_keys }) };
    const db = makeDb(); await quiet(() => publishVersion(db, 'la_musa', input, { expected: { activeVersionId: null } }));
    const T = await quiet(() => createPricingResolver({ reader: createCatalogReader({ getRestaurantDocs: (r) => CF.getRestaurantDocs(db, r) }), alarm: () => {} }).getPricingTables('la_musa'));
    const PT = require('../catalog/paid-text');
    assert.strictEqual(PT.freeLineLabel(T, 'rice_white'), 'Arroz Blanco de la casa', 'premise: the published tables carry the renamed extra\'s server label (x: namespace)');
    const dish = Object.keys(T.menu).find((k) => (MP.labelsOfTables(T) || {})[k]); assert.ok(dish, 'premise: a labelled La Musa dish');
    const cart = [{ id: dish, name: dish, qty: 1 }];
    for (const red of [{ model: 'add_free', free_item_key: 'rice_white' }, { model: 'add_free', items: [{ free_item_key: 'rice_white', qty: 2 }] }]) {
      const r = AL.pricedLinesOf(cart, 'la_musa', T, red);
      assert.ok(r.lines, `🔴 REWARD-EXTRA-LABEL: the lines survive a redeemed renamed extra (why=${r.why})`);
      const comp = r.lines.find((l) => l.comped === true);
      assert.deepStrictEqual(comp && [comp.description, comp.item_key, comp.line_gross_cents], [PT.freeLineLabel(T, 'rice_white'), 'rice_white', 0], '🔴 REWARD-EXTRA-LABEL: the comped line carries freeLineLabel\'s label');
    }
  });
  await cell('LINES-ID-EXTRAS (L1): each line is priced by THE unchanged computeServerTotal over that one item — an id-keyed la_musa cart with an extra of qty 3 prices its line at the same cents computeServerTotal charges', async () => {
    const t = tablesOf('la_musa', 'id', undefined, 'qty'); const r = AL.pricedLinesOf(cart('id', 3), 'la_musa', t, null);
    assert.deepStrictEqual(r.lines, [{ qty: 2, description: 'Pizza Uno', line_gross_cents: 23000, item_key: 'm1' }, { qty: 1, description: 'Pizza Dos', line_gross_cents: 8000, item_key: 'm2' }], '🔴 LINES-ID-EXTRAS: the shared pricer\'s line cents');
    assert.strictEqual(r.lines.reduce((s, l) => s + l.line_gross_cents, 0), MP.computeServerTotal(cart('id', 3), 'la_musa', t).total * 100, 'Σ lines = the charged total');
  });
  // ── L2 / L4: the labels ──
  await cell('LINES-LABEL-GAP (L2): a label gap on ANY line — a paid one, or a ZERO-value comped reward line — nulls the lines for the WHOLE order (never a half-drawn list)', async () => {
    const paidGap = AL.pricedLinesOf(cart('id', 1), 'tb_rest', tablesOf('tb_rest', 'id', { m1: 'Pizza Uno' }), null);
    const compGap = AL.pricedLinesOf(cart('id', 1), 'tb_rest', tablesOf('tb_rest', 'id', { m1: 'Pizza Uno', m2: 'Pizza Dos' }), { model: 'add_free', free_item_key: 'r1' });
    assert.deepStrictEqual([paidGap.lines, paidGap.why, compGap.lines, compGap.why], [null, 'label_gap', null, 'label_gap'], '🔴 LINES-LABEL-GAP: lines null for the whole order');
  });
  await cell('LINES-REDEMPTION (L4): each redeemed item is its OWN comped line at 0 under its CATALOG label — never the client\'s display name; a multiset keeps each quantity', async () => {
    const t = tablesOf('tb_rest', 'id');
    const one = AL.pricedLinesOf(cart('id', 1), 'tb_rest', t, { model: 'add_free', free_item_key: 'r1', name: 'MI PIZZA GRATIS (cliente)' });
    const multi = AL.pricedLinesOf(cart('id', 1), 'tb_rest', t, { model: 'add_free', items: [{ free_item_key: 'r1', qty: 2, name: 'otro nombre' }, { free_item_key: 'm2', qty: 1 }] });
    assert.deepStrictEqual([one.lines.slice(-1), multi.lines.slice(-2)], [[{ qty: 1, description: 'Pizza Regalo', line_gross_cents: 0, item_key: 'r1', comped: true }],
      [{ qty: 2, description: 'Pizza Regalo', line_gross_cents: 0, item_key: 'r1', comped: true }, { qty: 1, description: 'Pizza Dos', line_gross_cents: 0, item_key: 'm2', comped: true }]], '🔴 LINES-REDEMPTION: the catalog label');
  });
  // ── §5: the bounds (count + bytes), the binding, never a throw, no await ──
  const MODE_APP = LA.modeOf({ body: { entry_mode: 'app' }, clientHdr: { app: 'capp', deployment: 'orders-app' } });
  const linesN = (k, comped = 0) => [...Array.from({ length: k - comped }, (_, i) => ({ qty: 1, description: `L${i}`, line_gross_cents: 100, item_key: `k${i}` })), ...Array.from({ length: comped }, (_, i) => ({ qty: 1, description: `R${i}`, line_gross_cents: 0, item_key: `r${i}`, comped: true }))];
  const pricerOf = (lines) => () => ({ lines, why: null });
  await cell('LINES-CAP-BOUNDARY (§5): exactly 100 lines (paid + comped together) are kept; 101 ⇒ lines null; one paid + one comped (the #617 case) are kept', async () => {
    const keep = (lines) => AL.linesFor({ record: recordFor(lines.filter((l) => !l.comped).length), items: [{}], restaurantId: 'tb_rest', pricer: pricerOf(lines) });
    assert.deepStrictEqual([keep(linesN(100, 1)) && keep(linesN(100, 1)).length, keep(linesN(101, 1)), keep(linesN(2, 1)) && keep(linesN(2, 1)).length], [100, null, 2], '🔴 LINES-CAP-BOUNDARY: 100 kept, 101 null');
  });
  await cell('LINES-BYTES-BOUNDARY (§5, #618): with every other guard met (≤ 100 lines, all labeled ≤ 120 chars, Σ bound), JSON UTF-8 sizes of exactly 32,767 and 32,768 bytes are kept, 32,769 ⇒ lines null (the budget is inclusive)', async () => {
    // labels are bounded at 120 chars by the validator, so the budget is reached with 3-byte UTF-8 labels across lines: full lines carry
    // 120 × «€»; ONE line is padded with «€» plus ASCII to hit the exact byte count (deviation from the plan's ONE-label fixture: a single
    // 32 KB label would fail the 120-char bound first, so it could not isolate the byte budget)
    const N = 80; const size = (ls) => Buffer.byteLength(JSON.stringify(ls), 'utf8');
    const sized = (target) => {
      const lines = Array.from({ length: N }, (_, i) => ({ qty: 1, description: 'a', line_gross_cents: 100, item_key: `k${i}` }));
      let rem = target - size(lines); if (rem < 0) throw new Error('premise: base too big');
      for (const l of lines) {
        if (rem >= 359) { l.description = '€'.repeat(120); rem -= 359; continue; }
        const need = rem + 1; let x = Math.floor(need / 3); let y = need - 3 * x; while (x + y > 120 && x > 0) { x -= 1; y += 3; }
        l.description = '€'.repeat(x) + 'a'.repeat(y); rem = 0; break;
      }
      return lines;
    };
    const out = [32767, 32768, 32769].map((b) => { const lines = sized(b); assert.strictEqual(size(lines), b, `premise: exactly ${b} bytes`); LA.validateLines(lines);
      return AL.linesFor({ record: recordFor(N), items: [{}], restaurantId: 'tb_rest', pricer: pricerOf(lines) }) === null ? 'null' : 'kept'; });
    assert.deepStrictEqual(out, ['kept', 'kept', 'null'], '🔴 LINES-BYTES-BOUNDARY: over 32,768 bytes ⇒ null');
  });
  await cell('LINES-BIND (L3): lines are kept only when Σ paid line cents − the snapshot\'s own offer discount = the snapshot\'s food; a drifted line (+100) ⇒ lines null', async () => {
    const good = [{ qty: 1, description: 'A', line_gross_cents: 30000, item_key: 'a' }];
    const drift = [{ qty: 1, description: 'A', line_gross_cents: 30100, item_key: 'a' }];
    assert.deepStrictEqual([AL.linesFor({ record: recordFor(300), items: [{}], restaurantId: 'tb_rest', pricer: pricerOf(good) }), AL.linesFor({ record: recordFor(300), items: [{}], restaurantId: 'tb_rest', pricer: pricerOf(drift) })],
      [good, null], '🔴 LINES-BIND: Σ disagrees ⇒ lines null');
  });
  await cell('LINES-OFFER (unit, §4): a FOOD offer frozen on the record — lines Σ 30,000 (the GROSS cart) − the snapshot\'s offer 5,000 = its food 25,000 ⇒ kept; the same lines with no offer ⇒ null', async () => {
    const OFFER = { offer_id: 'of_1', rev: 1, type: 'pct', name: 'N', discount_cents: 5000, waived_envio_cents: 0, funded_by: 'restaurant', audience: 'all', audience_kind: 'all' };
    const lines = [{ qty: 1, description: 'A', line_gross_cents: 30000, item_key: 'a' }];
    const withOffer = AL.linesFor({ record: recordFor(250, { offer: OFFER }), items: [{}], restaurantId: 'tb_rest', pricer: pricerOf(lines) });
    const noOffer = AL.linesFor({ record: recordFor(250), items: [{}], restaurantId: 'tb_rest', pricer: pricerOf(lines) });
    assert.ok(LA.snapshotOf(recordFor(250, { offer: OFFER }), MODE_APP).offer.discount_cents === 5000, 'premise: the snapshot freezes the offer');
    assert.deepStrictEqual([withOffer, noOffer], [lines, null], '🔴 LINES-OFFER: Σ paid − the snapshot\'s offer = its food');
  });
  await cell('LINES-NEVER-THROW + NO-AWAIT (R3 / §5): a throwing pricer ⇒ null (never a throw); linesFor returns synchronously (not a thenable)', async () => {
    const r = AL.linesFor({ record: recordFor(1), items: [{}], restaurantId: 'tb_rest', pricer: () => { throw new Error('boom'); } });
    const s = AL.linesFor({ record: recordFor(290), items: cart('id', 1), restaurantId: 'tb_rest', tables: tablesOf('tb_rest', 'id') });
    assert.deepStrictEqual([r, Array.isArray(s), !!s && typeof s.then === 'function'], [null, true, false], '🔴 LINES-NEVER-THROW: null, synchronous');
  });
  // ── R2 / R3: the snapshot contract ──
  const MODE = LA.modeOf({ body: { entry_mode: 'app' }, clientHdr: { app: 'capp', deployment: 'orders-app' } });
  await cell('VAL-PERSISTED + R3 (§2): snapshotOf(record, mode, lines) is v2 WITH the lines; as RTDB stores it (null leaves dropped) it still validates and the projector reads it; bad lines ⇒ v2 WITHOUT lines, never FALLBACK', async () => {
    const rec = recordFor(290); const lines = AL.linesFor({ record: rec, items: cart('id', 1), restaurantId: 'tb_rest', tables: tablesOf('tb_rest', 'id') });
    const snap = LA.snapshotOf(rec, MODE, lines); const bad = LA.snapshotOf(rec, MODE, [{ qty: 0, description: 'x', line_gross_cents: 1, item_key: 'k' }]);
    LA.validate(stored(snap));
    assert.deepStrictEqual([snap.v, snap.lines && snap.lines.length, bad.v, bad.lines, bad.mode], [2, 2, 2, undefined, 'app'], '🔴 LINES-FAIL-EQUIV: never FALLBACK (snapshotOf given invalid lines)');
    assert.strictEqual(PJ.projectOrder({ orderId: 'o', order: { status: 'delivered', created_at: rec.created_at }, alloc: stored(snap) }, { rateBp: 1000 }).reasons.includes('no_snapshot'), false, 'the projector reads it');
  });
  await cell('VAL-ARRAY-ELSEWHERE (R2): an array at ANY other key still makes the snapshot FALLBACK', async () => {
    const snap = LA.snapshotOf(recordFor(1), MODE, [{ qty: 1, description: 'A', line_gross_cents: 100, item_key: 'a' }]); LA.validate(snap);
    const refused = (v) => { try { LA.validate(v); return false; } catch (_) { return true; } };
    assert.deepStrictEqual([refused({ ...snap, tip_cents: [1] }), refused({ ...snap, food: { ...snap.food, lines: snap.lines } }), refused({ ...snap, evidence: [snap.lines] })], [true, true, true], '🔴 VAL-ARRAY-ELSEWHERE: still refused');
  });
  // ── R1: the projector (and every alloc reader) through allocVersionKnown ──
  await cell('PROJ-V1-V2 (R1): equivalent v1 and v2 inputs — the same order, v2 adding only `lines` — project to identical journals, status and reasons', async () => {
    const rec = recordFor(290); const v2 = LA.snapshotOf(rec, MODE, AL.linesFor({ record: rec, items: cart('id', 1), restaurantId: 'tb_rest', tables: tablesOf('tb_rest', 'id') }));
    const { lines, ...rest } = v2; const v1 = { ...rest, v: 1 };   // eslint-disable-line no-unused-vars
    const proj = (alloc) => PJ.projectOrder({ orderId: 'o', order: { status: 'delivered', created_at: rec.created_at, delivered_at: rec.created_at + 1 }, alloc }, { rateBp: 1000 });
    assert.ok(Array.isArray(lines), 'premise: v2 carries lines');
    assert.deepStrictEqual(proj(v2), proj(v1), '🔴 PROJ-V1-V2: identical projection');
  });
  await cell('PROJ-V-UNKNOWN (R1): a v3 snapshot is still refused (snapshot_unparsed)', async () => {
    const v3 = { ...LA.snapshotOf(recordFor(1), MODE), v: 3 };
    assert.deepStrictEqual(PJ.projectOrder({ orderId: 'o', order: { status: 'delivered', created_at: 1 }, alloc: v3 }, { rateBp: 1000 }).reasons, ['snapshot_unparsed'], '🔴 PROJ-V-UNKNOWN: v3 refused');
  });
  await cell('EV-V2 (R1, plan gap, advisor 12-04): a v2 snapshot is Sherpa-collected exactly like its v1 twin (S3\'s evidence reader asks allocVersionKnown); v3 is not', async () => {
    const order = { status: 'delivered', delivered_at: 5, order_type: 'delivery' }; const v2 = { v: 2, mode: 'app' }; const v1 = { v: 1, mode: 'app' };
    assert.deepStrictEqual([EV.sherpaCollected(order, v1), EV.sherpaCollected(order, v2), EV.sherpaCollected(order, { v: 3, mode: 'app' })], [true, true, false], '🔴 EV-V2: a v2 snapshot is Sherpa-collected');
  });
  // ── R6: the rebuild dedupe (the ONE lifted rebuild.js hunk) ──
  const base = LA.snapshotOf(recordFor(290), MODE);
  const L1 = [{ qty: 1, description: 'A', line_gross_cents: 29000, item_key: 'a' }]; const L2 = [{ qty: 1, description: 'B', line_gross_cents: 29000, item_key: 'b' }];
  const att = (...snaps) => Object.fromEntries(snaps.map((s, i) => [`a${i}`, { ledger: s }]));
  // the d9c4d90bf dedupe, verbatim (the Rule-27 oracle for v1-only attempt sets)
  const canonOld = (v) => (Array.isArray(v) ? `[${v.map(canonOld).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonOld(v[k])}`).join(',')}}` : JSON.stringify(v === undefined ? null : v));
  const OLD = (alloc, sdk, order, attempts) => { if (alloc) return alloc; if (sdk && sdk.ledger) return sdk.ledger; const act = order && attempts[order.active_attempt_id]; if (act && act.ledger) return act.ledger; const all = [...new Map(Object.values(attempts).filter((a) => a && a.ledger).map((a) => [canonOld(a.ledger), a.ledger])).values()]; return all.length === 1 ? all[0] : null; };
  await cell('RB-DEDUPE-V1V2 (R6): a v1 and a v2 attempt with EQUAL economics are ONE (resolved, not ambiguous)', async () => {
    const r = RB.snapshotOf(null, null, {}, att({ ...base, v: 1 }, { ...base, lines: L1 }));
    assert.ok(r && r.mode === 'app' && r.lines === undefined, '🔴 RB-DEDUPE-V1V2: resolved');
  });
  await cell('RB-DEDUPE-LINES-CONFLICT (R6): equal economics, DIFFERENT lines ⇒ resolved WITHOUT lines (never an arbitrary pick); identical lines are kept', async () => {
    const conflict = RB.snapshotOf(null, null, {}, att({ ...base, lines: L1 }, { ...base, lines: L2 })); const same = RB.snapshotOf(null, null, {}, att({ ...base, lines: L1 }, { ...base, lines: L1 }));
    assert.deepStrictEqual([!!conflict, conflict && conflict.lines, same && same.lines], [true, undefined, L1], '🔴 RB-DEDUPE-LINES-CONFLICT: lines null on a conflict');
  });
  await cell('RB-DEDUPE-ECON-CONFLICT (R6): DIFFERENT economics are still ambiguous ⇒ null', async () => {
    assert.strictEqual(RB.snapshotOf(null, null, {}, att(base, { ...base, total_cents: base.total_cents + 1 })), null, '🔴 RB-DEDUPE-ECON-CONFLICT: ambiguous');
  });
  await cell('RB-DEDUPE-V1-EQUIV (Rule 27): for v1-only attempt sets the dedupe is identical to the d9c4d90bf snapshotOf — one attempt, two equal, two different, an active attempt, the SDK record, ledger_alloc first', async () => {
    const v1 = { ...base, v: 1 }; const other = { ...v1, total_cents: v1.total_cents + 1 };
    const cases = [[null, null, {}, att(v1)], [null, null, {}, att(v1, v1)], [null, null, {}, att(v1, other)], [null, null, { active_attempt_id: 'a1' }, att(v1, other)], [null, { ledger: other }, {}, att(v1)], [v1, { ledger: other }, {}, att(other)], [null, null, {}, {}]];
    for (const [i, c] of cases.entries()) assert.deepStrictEqual(RB.snapshotOf(...c), OLD(...c), `🔴 RB-DEDUPE-V1-EQUIV: case ${i}`);
  });
  // ── P6: the recording wrapper (TEST-ONLY) and its probe ──
  await cell('TRACE-PROBE (P6, #618): the recording wrapper sees every payload — transaction / set / update / push storing 100 vs 200 differ; remove is compared by PATH (a/x vs a/y differ), recorded as { op: \'remove\', path, value: null }; two removes of one path are equal', async () => {
    const { ioTraced } = require('./_io-trace');
    const run = async (fn) => { const db = makeHonestDb({}, { now: () => 1 }); const r = ioTraced(db); await fn(r.db); return JSON.stringify(r.trace); };
    for (const op of ['transaction', 'set', 'update', 'push']) {
      const w = (v) => async (db) => { if (op === 'transaction') await db.ref('a/t').transaction(() => ({ total_cents: v })); else if (op === 'set') await db.ref('a/s').set({ total_cents: v }); else if (op === 'update') await db.ref('a').update({ u: { total_cents: v } }); else await db.ref('a/p').push({ total_cents: v }); };
      assert.notStrictEqual(await run(w(100)), await run(w(200)), `🔴 TRACE-PROBE: ${op} payloads are seen`);
    }
    const rx = await run(async (db) => db.ref('a/x').remove()); const ry = await run(async (db) => db.ref('a/y').remove()); const rx2 = await run(async (db) => db.ref('a/x').remove());
    assert.deepStrictEqual([rx !== ry, rx === rx2, JSON.parse(rx)[0]], [true, true, { op: 'remove', path: 'a/x', value: null }], '🔴 TRACE-PROBE: remove by path');
  });

  if (failed.length) { process.stderr.write(`\nledger/alloc-lines: FAILED ${failed.length} cell(s): ${failed.join(' | ')}\n`); process.exit(1); }
  console.log(`\nledger/alloc-lines: OK (${n})`);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\nledger/alloc-lines: FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });
