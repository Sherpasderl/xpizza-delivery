'use strict';
// B5 (PLAN-5f-B5-pricing-keying r4 §2, §3, §8) — A THIRD RESTAURANT, neither founder, in each valid pair. Its menu is a founder's real
// seed re-homed under another id (minus the founder-only badge fields the validator ties to a shipped form), published by the real
// publisher and read back by the real public menu, pricing resolver and gate reader; its carts come from the real app serializer and
// — for a quantity-2 extra — the real quantity-capable order page booted against ITS menu.
//   name + count_once   the data-driven result equals what today's code computes, whole;
//   id + count_once     prices equal; the ONE difference is the stored recipe's option field: today's code writes the id inside
//                       the field called `name` (the app's reader matches `name` by NAME, so the option would be lost) — the
//                       pair writes { id, qty }, the form the reader matches by ID;
//   id + qty            also prices a quantity-2 extra twice, which today's code (it knows no third restaurant) does once: the
//                       comparison says so, and the preflight's «equals today» refuses it — commit A never serves it silently.
// Run: node catalog/pricing-pair-third.test.js
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const { makeDb } = require('./firestore-fake');
const { publishVersion } = require('./catalog-publish');
const { buildSourceCandidate } = require('./candidate-validate');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { buildPublicMenu } = require('./public-menu');
const { createCatalogReader } = require('./catalog');
const { createPricingResolver } = require('./pricing-tables');
const CF = require('./catalog-firestore');
const SH = require('../pricing-shadow');
const MP = require('../menu-pricing');
const { adaptMenu } = require(path.join(ROOT, 'customer-app/capp-menu.js'));
const { createCart } = require(path.join(ROOT, 'customer-app/capp-cart.js'));
const { serialize } = require(path.join(ROOT, 'customer-app/capp-serialize.js'));
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('pricing-pair-third: FAILED — exited without completing'); process.exitCode = 1; } });
const quiet = async (f) => { const l = console.log, w = console.warn, e = console.error; console.log = () => {}; console.warn = () => {}; console.error = () => {}; try { return await f(); } finally { console.log = l; console.warn = w; console.error = e; } };
const clone = (o) => JSON.parse(JSON.stringify(o));
const RID = 'tb_third';
const WEEKDAY = Date.UTC(2026, 11, 9, 20);

async function third(from, model) {
  const fs = makeDb(); const src = clone(buildSourceFromCode(from));
  src.restaurant_id = RID; src.extras_model = model; src.structure.weekend_policy = { authored: true };
  delete src.structure.badges; delete src.structure.badge_priority; for (const it of src.items) { delete it.tags; if (it.display) { delete it.display.badge; delete it.display.badges; delete it.display.tags; } }
  const { inputs, built } = buildSourceCandidate(RID, src);
  await fs.collection('restaurants').doc(RID).set({ name: 'Third', pricing_key_mode: src.key_mode, pricing_extras_model: model, active: true });
  await quiet(() => publishVersion(fs, RID, { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: 'third', key_mode: built.key_mode, extras_model: built.extras_model }, { expected: { activeVersionId: null } }));
  const m = await quiet(() => buildPublicMenu(fs, RID, { known: new Set([RID]), isActive: async () => true }));
  const env = { rid: m.rid, representation_version: m.representation_version, menu: m.body }; const menu = adaptMenu(env);
  const tables = await quiet(() => createPricingResolver({ reader: createCatalogReader({ getRestaurantDocs: (r) => CF.getRestaurantDocs(fs, r) }), alarm: () => {} }).getPricingTables(RID));
  const dish = menu.dishes.find((x) => !x.launcher && menu.extrasFor(x.key).length >= 1 && !menu.weekendOnlyCats.has(String(x.cat)) && !menu.pickupOnlyCats.has(String(x.cat)));
  assert.ok(dish, 'premise: a dish with an extra');
  const cart = createCart(menu); cart.add(dish.key, [menu.extrasFor(dish.key)[0].key], 2); const ser = serialize(cart, menu);
  const body = { restaurant_id: RID, order_id: 'third_1', items: clone(ser.items), items_text: ser.items_text };
  return { env, menu, tables, dish, body, pair: { key_mode: src.key_mode, extras_model: model } };
}
const input = (W, body) => ({ restaurantId: RID, tables: W.tables, captured: SH.captureBody(body), fulfillmentMs: WEEKDAY, gates: null });
const sides = (W, body) => quiet(async () => { const nt = SH.newTablesOf(W.tables); return { nt, o: SH.pricedResultOf('old', input(W, body), W.tables, null), nn: SH.pricedResultOf('new', input(W, body), nt.tables, nt.pair) }; });
const PARTS = ['resolution', 'lines', 'total', 'summary', 'weekend', 'recipe', 'recipe_prices', 'alloc', 'cart'];
const differing = (o, nn) => PARTS.filter((p) => SH.firstDiff(o[p], nn[p]));

(async () => {
  let ID; let NM; let QT; let QBODY;
  // ── name + count_once ──
  {
    const W = NM = await third('x_pizza', 'count_once');
    assert.deepStrictEqual([MP.keyModeOfTables(W.tables), MP.pricingMetaOfTables(W.tables).extras_model], ['name', 'count_once'], 'premise: the third\'s tables carry ITS pair, from its version');
    const { nt, o, nn } = await sides(W, W.body);
    assert.deepStrictEqual(nt.pair, W.pair, '🔴 THIRD-PAIR name + count_once: the pair resolves from the version');
    assert.deepStrictEqual(differing(o, nn), [], '🔴 THIRD-NAME-COUNT: the data-driven result equals today\'s, whole');
    assert.deepStrictEqual(await quiet(async () => SH.compareRequest(input(W, W.body))), { outcome: 'equal' }, '🔴 THIRD-NAME-COUNT: the comparison is equal');
    assert.ok(nn.recipe[0].options.every((op) => typeof op.name === 'string' && Number.isInteger(op.count) && op.id === undefined), `🔴 THIRD-RECIPE-NAME: a name-keyed recipe option is { name, count } (${JSON.stringify(nn.recipe[0])})`);
    ok('name + count_once: equal whole; the stored recipe is { name, count }');
  }
  // ── id + count_once ──
  {
    const W = ID = await third('la_musa', 'count_once');
    const { nt, o, nn } = await sides(W, W.body);
    assert.deepStrictEqual(nt.pair, { key_mode: 'id', extras_model: 'count_once' }, '🔴 THIRD-PAIR id + count_once');
    assert.deepStrictEqual(differing(o, nn), ['recipe'], '🔴 THIRD-ID-COUNT: prices, lines, total, summary, ledger lines and the fingerprint cart are equal — only the stored recipe\'s form differs');
    const ex = W.menu.extrasFor(W.dish.key)[0];
    assert.ok(o.recipe[0].options.every((op) => typeof op.name === 'string' && op.id === undefined) && o.recipe[0].options[0].name === String(ex.id), `premise (the defect): today's code writes the extra's ID inside the field called name (${JSON.stringify(o.recipe[0].options)})`);
    assert.deepStrictEqual(nn.recipe[0].options, [{ id: String(ex.id), qty: 1 }], `🔴 THIRD-RECIPE-ID: under an id key mode the option is { id, qty } — the form the app's reader matches by ID (${JSON.stringify(nn.recipe[0].options)})`);
    assert.ok(nn.recipe.every((l) => l.options.every((op) => op.name === undefined && Number.isInteger(op.qty))), '🔴 THIRD-RECIPE-ID: never an id in a field called name');
    assert.deepStrictEqual(nn.recipe_prices, o.recipe_prices, '🔴 THIRD-RECIPE-PRICES: the price snapshot is keyed the same either way');
    const r = await quiet(async () => SH.compareRequest(input(W, W.body)));
    assert.deepStrictEqual([r.outcome, /^recipe\[0\]\.options\[0\]\./.test(r.path)], ['mismatch', true], `🔴 THIRD-ID-COUNT: the comparison names the recipe option (${JSON.stringify(r)})`);
    ok('id + count_once: every price output equal; the recipe option is { id, qty } instead of an id in `name`');
  }
  // ── id + qty, with a quantity-2 extra from the real quantity-capable page booted against the THIRD's menu ──
  {
    const W = QT = await third('la_musa', 'qty');
    const cap = await import(path.join(ROOT, 'xpizza-functions/contract/capp/capture.mjs')); const fh = await import(path.join(ROOT, 'form-harness.mjs'));
    let formBody;
    { const { w } = await quiet(() => cap.boot('la-musa-orders', W.env));
      try { const ex = W.menu.extrasFor(W.dish.key)[0];
        w.chg(W.dish.id, 1); await fh.settle(); w.openDetailModal(W.dish.id); await fh.settle(); w.chgDetailExtra(String(ex.id), W.dish.id, 2); await fh.settle(); w.closeDetailModal(); await fh.settle();
        assert.strictEqual(w.buildOrder(), true, 'premise: the page built an order against the third restaurant\'s menu');
        formBody = clone(w.eval('currentOrder'));
      } finally { fh.closeAll(); } }
    assert.ok(formBody.items.some((it) => (it.extras || []).some((e) => e.qty === 2)), 'premise: the page\'s own order carries an extra at quantity 2');
    const body = QBODY = { ...formBody, restaurant_id: RID, order_id: 'third_q2' };
    const { nt, o, nn } = await sides(W, body);
    assert.deepStrictEqual(nt.pair, { key_mode: 'id', extras_model: 'qty' }, '🔴 THIRD-PAIR id + qty');
    const xl = nn.lines.find((l) => l.extras.length); const xo = o.lines.find((l) => l.extras.length);
    assert.deepStrictEqual([xl.extras[0].n, xo.extras[0].n], [2, 1], '🔴 THIRD-ID-QTY: the data prices the extra at its quantity; today\'s code, which knows no third restaurant, once');
    assert.strictEqual(nn.total - o.total, xl.extras[0].price * xl.qty, `🔴 THIRD-ID-QTY: the totals differ by exactly one more of that extra per dish (${o.total} → ${nn.total})`);
    const r = await quiet(async () => SH.compareRequest(input(W, body)));
    assert.strictEqual(r.outcome, 'mismatch', `🔴 THIRD-ID-QTY: commit A's comparison reports it (${JSON.stringify(r)})`);
    // …and the release gate refuses it: the pair is not what prices this restaurant today
    const PF = require('../tools/pricing-pair-preflight');
    const row = PF.assess(RID, { profile: { active: true, pricing_key_mode: 'id', pricing_extras_model: 'qty' }, source: null, record: { key_mode: 'id', extras_model: 'qty', weekend_policy: { authored: true, keys: [] } }, snapshot: null, mirror: null, activeVersionId: 'v1' },
      { key_mode: MP.effectiveKeyMode(RID, 'id'), extras_model: MP.extrasModelInForce(RID, null) });
    assert.deepStrictEqual([row.resolves, row.equals_today, row.gate_flip], ['version', false, false], '🔴 THIRD-ID-QTY-GATE: the preflight\'s «equals today» refuses a pair today\'s code does not price');
    // the same quantity-2 order under id + count_once: charged once, recipe { id, qty }
    const c = await sides(ID, { ...formBody, restaurant_id: RID, order_id: 'third_q2c' });
    assert.deepStrictEqual(differing(c.o, c.nn), ['recipe'], '🔴 THIRD-ID-COUNT-QTY2: a quantity-2 body under count_once is charged once by both — only the recipe\'s form differs');
    assert.ok(c.nn.recipe.every((l) => l.options.every((op) => typeof op.id === 'string' && op.name === undefined)), '🔴 THIRD-RECIPE-ID: { id, qty } for the form\'s body too');
    ok('id + qty: a real quantity-2 order is priced at its quantity by the data, once by today\'s code — reported by the comparison and refused by the release gate');
  }
  // ── the ledger, the recipe number and the refusals, per pair (PLAN r3 §1, r4 §2, r0 §4, r1 §8) ──
  {
    const AL = require('../ledger/alloc-lines'); const CB = require('./canonical-binding'); const RN = require('../reorder-normalize');
    // every cart below is the app's own serialized line (W.body: a dish with one extra — one line per instance where the menu is
    // served per instance, one quantity-2 line otherwise), with only its extras
    // list repeated or its extra's quantity set — the two things a quantity-capable page and a per-instance page each send
    const lineOf = (W) => clone(W.body.items.find((it) => Array.isArray(it.extras) && it.extras.length === 1));
    const repeated = (W, k) => { const it = lineOf(W); it.extras = Array.from({ length: k }, () => clone(it.extras[0])); return it; };
    const atQty = (W, q) => { const it = lineOf(W); it.extras[0].qty = q; return it; };
    const plain = (W) => { const it = lineOf(W); delete it.extras; return it; };
    const priced = (W, items) => { const nt = SH.newTablesOf(W.tables); return { nt, t: MP.computeServerTotal(clone(items), RID, nt.tables) }; };
    for (const [W, name] of [[NM, 'name + count_once'], [ID, 'id + count_once'], [QT, 'id + qty']]) {
      const qtyModel = W.pair.extras_model === 'qty'; const L = lineOf(W).qty; const x = W.menu.extrasFor(W.dish.key)[0].price;
      assert.ok(Number.isInteger(L) && L >= 1 && Number.isInteger(x) && x > 0, `premise ${name}: the app's line is a dish with a priced extra (${L}, ${x})`);
      const base = await quiet(async () => priced(W, [plain(W)])); assert.strictEqual(base.t.error, null, `premise ${name}: the plain line prices`);
      assert.deepStrictEqual(base.nt.pair, W.pair, `premise ${name}: priced under ITS pair`);
      // an extra at quantity 2: charged at its quantity under qty, once under count_once
      const q2 = await quiet(async () => priced(W, [atQty(W, 2)]));
      assert.deepStrictEqual([q2.t.error, q2.t.total - base.t.total], [null, L * x * (qtyModel ? 2 : 1)], `🔴 PAIR-PRICE-QTY ${name}: an extra at quantity 2 is charged ${qtyModel ? 'twice' : 'once'} per dish`);
      // the same extra entered twice: one charge per entry under count_once; refused under qty
      const r2 = await quiet(async () => priced(W, [repeated(W, 2)]));
      if (qtyModel) assert.ok(/^duplicate extra /.test(String(r2.t.error)) && Number.isNaN(r2.t.total), `🔴 PAIR-PRICE-DUP ${name}: a repeated extra is refused (${r2.t.error})`);
      else assert.deepStrictEqual([r2.t.error, r2.t.total - base.t.total], [null, L * x * 2], `🔴 PAIR-PRICE-DUP ${name}: a repeated extra is charged once per entry`);
      // PRICE-SUM under the pair: Σ per item = the whole cart; Σ the ledger's priced lines = the cart total
      const cart = [atQty(W, 2), ...(qtyModel ? [] : [repeated(W, 2)]), plain(W)];
      const whole = await quiet(async () => priced(W, cart)); assert.strictEqual(whole.t.error, null, `premise ${name}: the cart prices`);
      const sum = await quiet(async () => cart.reduce((a, it) => a + MP.computeServerTotal([clone(it)], RID, whole.nt.tables).total, 0));
      assert.strictEqual(sum, whole.t.total, `🔴 PAIR-PRICE-SUM ${name}: Σ per-item = the cart total`);
      const led = await quiet(async () => AL.pricedLinesOf(clone(cart), RID, whole.nt.tables, null));
      assert.strictEqual(led.lines && led.lines.reduce((a, l) => a + l.line_gross_cents, 0), whole.t.total * 100, `🔴 PAIR-PRICE-SUM ${name}: Σ the ledger's priced lines = the cart total (${led.why})`);
      assert.strictEqual(led.lines[0].line_gross_cents, q2.t.total * 100, `🔴 PAIR-LEDGER-MODEL ${name}: the ledger prices the quantity-2 line with THIS restaurant's model`);
      // the stored recipe's NUMBER: the extra's quantity under qty; the number of entries, capped at the line quantity, under count_once
      const recipe = (items) => quiet(async () => RN.normalizeReorderItems(clone(items), RID, whole.nt.tables)[0].options);
      const form = (num) => (W.pair.key_mode === 'id' ? [{ id: String(W.menu.extrasFor(W.dish.key)[0].id), qty: num }] : [{ name: W.menu.extrasFor(W.dish.key)[0].name, count: num }]);
      assert.deepStrictEqual(await recipe([atQty(W, 2)]), form(qtyModel ? 2 : 1), `🔴 PAIR-RECIPE-NUMBER ${name}: an extra at quantity 2 is stored as ${qtyModel ? 'its quantity' : 'one entry'}`);
      if (!qtyModel) {
        assert.deepStrictEqual(await recipe([repeated(W, L)]), form(L), `🔴 PAIR-RECIPE-NUMBER ${name}: as many entries as the line quantity are stored as that number (${L})`);
        assert.deepStrictEqual(await recipe([repeated(W, L + 1)]), form(L), `🔴 PAIR-RECIPE-CAP ${name}: a number above the line quantity never leaves the writer (${L + 1} entries on a quantity-${L} line ⇒ ${L})`);
      }
    }
    // id + qty, the real quantity-2 page order: the recipe keeps { id, qty }
    { const nt = SH.newTablesOf(QT.tables); const rec = await quiet(async () => RN.normalizeReorderItems(clone(QBODY.items), RID, nt.tables));
      const withOpt = rec.find((l) => l.options); assert.ok(withOpt, 'premise: the page order stored a line with an option');
      assert.ok(withOpt.options.some((o) => o.qty === 2) && withOpt.options.every((o) => typeof o.id === 'string' && Number.isInteger(o.qty) && Object.keys(o).length === 2), `🔴 PAIR-RECIPE-IDQTY: a reorder under id + qty keeps { id, qty } (${JSON.stringify(withOpt.options)})`); }
    // both option forms through the canonical converter give the same lines, apart from the field that holds the key
    { const { o, nn } = await sides(ID, ID.body);   // today's (name-form) recipe and the pair's (id-form) recipe of ONE order
      const keys = new Set(); for (const l of nn.recipe) { keys.add(`dish ${l.key}`); for (const op of l.options || []) keys.add(`extra ${op.id}`); }
      const context = { usableAsIdentity: true, objects: [...keys].map((k) => { const [kind, legacyKey] = k.split(' '); return { kind, legacyKey, canonicalId: `c-${kind}-${legacyKey}` }; }) };
      const a = CB.canonicalRecipeLines(clone(o.recipe), context); const b = CB.canonicalRecipeLines(clone(nn.recipe), context);
      assert.deepStrictEqual([a.ok, b.ok], [true, true], 'premise: both forms convert');
      const flat = (ls) => ls.map((l) => ({ key: l.key, qty: l.qty, options: (l.options || []).map((op) => [op.id !== undefined ? op.id : op.name, op.qty !== undefined ? op.qty : op.count]) }));
      assert.deepStrictEqual(flat(b.lines), flat(a.lines), '🔴 PAIR-CANONICAL-FORMS: both option forms convert to the same canonical lines');
      assert.ok(b.lines.some((l) => (l.options || []).length) && b.lines.every((l) => (l.options || []).every((op) => op.name === undefined)), '🔴 PAIR-CANONICAL-FORMS: the id form stays the id form'); }
    // no other server module opens a stored recipe's options: every file that reads `.options` off an object, with what it means there
    { const fsx = require('fs'); const FN = path.join(__dirname, '..');
      const READS = { 'reorder-normalize.js': 'the recipe writer and the price-snapshot builder', 'catalog/canonical-binding.js': 'canonicalRecipeLines, the dormant canonical converter',
        'catalog/choice-transitions.js': 'a menu CHOICE group\'s options (publish review), not a recipe', 'catalog/review-lines.js': 'the review page\'s own choice rows, not a recipe',
        'contract/scenario-state.js': 'the contract harness\'s size counter (counts, never opens an option)' };
      const found = [];
      (function walk(dir) { for (const e of fsx.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue; const full = path.join(dir, e.name);
        if (e.isDirectory()) { if (full !== path.join(FN, 'test')) walk(full); continue; }
        if (!/\.(js|mjs|cjs)$/.test(e.name) || /\.test\.|-module-inverse\.js$/.test(e.name)) continue;
        const src = fsx.readFileSync(full, 'utf8').replace(/app(\(\))?\.options\b/g, '');   // firebase-admin's app options are not a recipe
        if (/[\w\])]\.options\b/.test(src)) found.push(path.relative(FN, full));
      } })(FN);
      assert.deepStrictEqual(found.sort(), Object.keys(READS).sort(), '🔴 PAIR-RECIPE-READERS: a new module reads `.options` — if it opens a stored recipe it must accept BOTH option forms; add it here with what it reads'); }
    ok('per pair: quantity and repeated extras priced by the model, Σ per item = cart = ledger lines; the recipe number and its cap; both forms convert alike; the readers of a recipe option are the listed ones');
  }
  FINISHED = true;
  console.log(`\npricing-pair-third: OK (${n})`);
})().catch((e) => { console.error('pricing-pair-third FAILED:', e && (e.stack || e.message)); process.exit(1); });
