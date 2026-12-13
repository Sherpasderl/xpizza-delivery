'use strict';
// B5 (PLAN-5f-B5-pricing-keying r4 §2, §3, §8) — A THIRD RESTAURANT, neither founder, in each valid pair. Its menu is a founder's real
// seed re-homed under another id (minus the founder-only badge fields the validator ties to a shipped form), published by the real
// publisher and read back by the real public menu, pricing resolver and gate reader; its carts come from the real app serializer and
// — for a quantity-2 extra — the real quantity-capable order page booted against ITS menu.
// COMMIT B: there is no code rule to compare with — each pair is judged absolutely, from the restaurant's OWN version:
//   name + count_once   the app's cart is charged dish + extra per unit; the stored recipe option is { name, count };
//   id + count_once     the same charge; the recipe option is { id, qty } (the form the app's reader matches by ID);
//   id + qty            a quantity-2 extra is charged at its quantity; the same body under id + count_once once.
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
const RL = require('./resolve-lines');
const AL = require('../ledger/alloc-lines');
const RN = require('../reorder-normalize');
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
  for (const c of src.structure.categories) if (typeof c.name !== 'string') c.name = `Sección ${c.id}`;   // B12: a restaurant with no shipped form is drawn by the customer app, which prints category names — so they are required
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
// the request exactly as the order endpoints treat it: the real intake resolution (which stamps each line's pricing key — never cloned
// afterwards), then the real total, ledger lines and stored recipe, all from the restaurant's own tables
const run = (W, body) => quiet(async () => {
  const b = clone(body); const resolution = RL.resolveLines(RID, b, W.tables);
  return { resolution, total: MP.computeServerTotal(b.items, RID, W.tables), ledger: (() => { try { return AL.pricedLinesOf(b.items, RID, W.tables, null); } catch (e) { return { threw: String(e && e.message) }; } })(), recipe: RN.normalizeReorderItems(b.items, RID, W.tables) };
});
const optionsOf = (r) => r.recipe.flatMap((l) => l.options || []);

(async () => {
  let ID; let NM; let QT; let QBODY;
  // the app's cart in `third`: the dish twice, each with the extra once ⇒ 2 × (dish + extra), whatever the pair
  const appTotal = (W) => { const x = W.menu.extrasFor(W.dish.key)[0].price; assert.ok(Number.isInteger(W.dish.price) && W.dish.price > 0 && Number.isInteger(x) && x > 0, 'premise: a priced dish with a priced extra'); return 2 * (W.dish.price + x); };
  // ── name + count_once ──
  {
    const W = NM = await third('x_pizza', 'count_once');
    assert.deepStrictEqual(MP.pairOfTables(W.tables), { key_mode: 'name', extras_model: 'count_once' }, '🔴 THIRD-PAIR name + count_once: the tables carry ITS pair, from its version');
    const r = await run(W, W.body);
    assert.strictEqual(r.ledger && r.ledger.threw, undefined, '🔴 THIRD-LEDGER-PAIR: the ledger prices each line with THIS charge\'s tables, pair included (it has no rule of its own to fall back on)');
    assert.deepStrictEqual([r.resolution, r.total.error, r.total.total], [{ ok: true }, null, appTotal(W)], `🔴 THIRD-NAME-COUNT: the app's cart resolves and is charged dish + extra per unit (${JSON.stringify(r.total).slice(0, 120)})`);
    assert.strictEqual(r.ledger.lines.reduce((a, l) => a + l.line_gross_cents, 0), appTotal(W) * 100, '🔴 THIRD-NAME-COUNT: the ledger lines sum to the same charge');
    assert.ok(optionsOf(r).length > 0 && optionsOf(r).every((op) => typeof op.name === 'string' && Number.isInteger(op.count) && op.id === undefined), `🔴 THIRD-RECIPE-NAME: a name-keyed recipe option is { name, count } (${JSON.stringify(r.recipe[0])})`);
    ok('name + count_once: priced from its own version\'s pair; the stored recipe is { name, count }');
  }
  // ── id + count_once ──
  {
    const W = ID = await third('la_musa', 'count_once');
    assert.deepStrictEqual(MP.pairOfTables(W.tables), { key_mode: 'id', extras_model: 'count_once' }, '🔴 THIRD-PAIR id + count_once');
    const r = await run(W, W.body);
    assert.deepStrictEqual([r.resolution, r.total.error, r.total.total], [{ ok: true }, null, appTotal(W)], '🔴 THIRD-ID-COUNT: the app\'s cart is charged dish + extra per unit');
    const ex = W.menu.extrasFor(W.dish.key)[0];
    assert.ok(optionsOf(r).length > 0 && optionsOf(r).every((op) => op.id === String(ex.id) && Number.isInteger(op.qty) && op.name === undefined && Object.keys(op).length === 2), `🔴 THIRD-RECIPE-ID: under an id key mode the option is { id, qty } — the form the app's reader matches by ID, never an id in a field called name (${JSON.stringify(r.recipe)})`);
    ok('id + count_once: priced from its own pair; the recipe option is { id, qty }');
  }
  // ── id + qty, with a quantity-2 extra from the real quantity-capable page booted against the THIRD's menu ──
  {
    const W = QT = await third('la_musa', 'qty');
    assert.deepStrictEqual(MP.pairOfTables(W.tables), { key_mode: 'id', extras_model: 'qty' }, '🔴 THIRD-PAIR id + qty');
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
    const x = W.menu.extrasFor(W.dish.key)[0].price; const dishQty = body.items.find((it) => (it.extras || []).length).qty;
    const r = await run(W, body);
    assert.deepStrictEqual([r.resolution, r.total.error], [{ ok: true }, null], 'premise: the page order resolves and prices');
    assert.strictEqual(body.items.length, 1, 'premise: the page order is the one dish line');
    assert.strictEqual(r.total.total, dishQty * (W.dish.price + 2 * x), `🔴 THIRD-ID-QTY: under qty the extra is priced at its stated quantity (${r.total.total})`);
    assert.strictEqual(r.ledger.lines.reduce((a, l) => a + l.line_gross_cents, 0), r.total.total * 100, '🔴 THIRD-ID-QTY: the ledger lines carry the same charge');
    // the same quantity-2 order under id + count_once: the stated quantity is ignored — charged once
    const c = await run(ID, { ...formBody, restaurant_id: RID, order_id: 'third_q2c' });
    assert.deepStrictEqual([c.total.error, c.total.total, c.ledger.lines.reduce((a, l) => a + l.line_gross_cents, 0)], [null, dishQty * (W.dish.price + x), dishQty * (W.dish.price + x) * 100], '🔴 THIRD-ID-COUNT-QTY2: under count_once a quantity-2 body is charged once (total and ledger)');
    assert.strictEqual(r.total.total - c.total.total, x * dishQty, `🔴 THIRD-ID-QTY: the two models differ by exactly one more of that extra per dish (${c.total.total} → ${r.total.total})`);
    assert.ok(optionsOf(c).every((op) => typeof op.id === 'string' && op.name === undefined), '🔴 THIRD-RECIPE-ID: { id, qty } for the page\'s body too');
    ok('id + qty: a real quantity-2 order is priced at its quantity; the same body under count_once once — the model is the version\'s, nothing in code');
  }
  // ── the ledger, the recipe number and the refusals, per pair (PLAN r3 §1, r4 §2, r0 §4, r1 §8) ──
  {
    const CB = require('./canonical-binding');
    // every cart below is the app's own serialized line (W.body: a dish with one extra — one line per instance where the menu is
    // served per instance, one quantity-2 line otherwise), with only its extras
    // list repeated or its extra's quantity set — the two things a quantity-capable page and a per-instance page each send
    const lineOf = (W) => clone(W.body.items.find((it) => Array.isArray(it.extras) && it.extras.length === 1));
    const repeated = (W, k) => { const it = lineOf(W); it.extras = Array.from({ length: k }, () => clone(it.extras[0])); return it; };
    const atQty = (W, q) => { const it = lineOf(W); it.extras[0].qty = q; return it; };
    const plain = (W) => { const it = lineOf(W); delete it.extras; return it; };
    const priced = (W, items) => { const nt = { tables: W.tables, pair: MP.pairOfTables(W.tables) }; return { nt, t: MP.computeServerTotal(clone(items), RID, nt.tables) }; };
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
      const led = await quiet(async () => AL.pricedLinesOf(clone(cart), RID, whole.nt.tables, null)).catch((e) => assert.fail(`🔴 PAIR-PRICE-SUM ${name}: the ledger prices each line with THIS charge's tables, pair included — threw: ${String(e && e.message).slice(0, 100)}`));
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
    { const rec = await quiet(async () => RN.normalizeReorderItems(clone(QBODY.items), RID, QT.tables));
      const withOpt = rec.find((l) => l.options); assert.ok(withOpt, 'premise: the page order stored a line with an option');
      assert.ok(withOpt.options.some((o) => o.qty === 2) && withOpt.options.every((o) => typeof o.id === 'string' && Number.isInteger(o.qty) && Object.keys(o).length === 2), `🔴 PAIR-RECIPE-IDQTY: a reorder under id + qty keeps { id, qty } (${JSON.stringify(withOpt.options)})`); }
    // each option form goes through the canonical converter and keeps its form (name => { name, count }; id => { id, qty })
    for (const [W, name, idForm] of [[NM, 'name + count_once', false], [ID, 'id + count_once', true], [QT, 'id + qty', true]]) {
      const rec = (await run(W, W.body)).recipe; assert.ok(rec.some((l) => (l.options || []).length), `premise ${name}: a recipe with an option`);
      const objects = []; const seen = new Set();
      const add = (kind, legacyKey) => { const k = JSON.stringify([kind, legacyKey]); if (!seen.has(k)) { seen.add(k); objects.push({ kind, legacyKey, canonicalId: `c-${kind}-${legacyKey}` }); } };
      for (const l of rec) { add('dish', l.key); for (const op of l.options || []) add('extra', idForm ? op.id : op.name); }
      const out = CB.canonicalRecipeLines(clone(rec), { usableAsIdentity: true, objects });
      assert.strictEqual(out.ok, true, `🔴 PAIR-CANONICAL-FORMS ${name}: the recipe converts (${JSON.stringify(out).slice(0, 120)})`);
      assert.ok(out.lines.some((l) => (l.options || []).length) && out.lines.every((l) => (l.options || []).every((op) => (idForm ? op.name === undefined : op.id === undefined))), `🔴 PAIR-CANONICAL-FORMS ${name}: the ${idForm ? 'id' : 'name'} form stays the ${idForm ? 'id' : 'name'} form`);
    }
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
    ok('per pair: quantity and repeated extras priced by the model, Σ per item = cart = ledger lines; the recipe number and its cap; each form converts and keeps its form; the readers of a recipe option are the listed ones');
  }
  // ── the canonical order binding keys a cart by the mode of the tables that PRICE the request — never a restaurant default ──
  {
    const CB = require('./canonical-binding');
    // one line that carries BOTH an id and a name, each naming a different dish of the same restaurant
    const ctx = { usableAsIdentity: true, availability: 'available', attached: true, objects: [{ kind: 'dish', legacyKey: 'tb_a', canonicalId: 'c-a' }, { kind: 'dish', legacyKey: 'Plato B', canonicalId: 'c-b' },
      { kind: 'extra', legacyKey: 'tb_x', canonicalId: 'c-x' }, { kind: 'extra', legacyKey: 'Extra Y', canonicalId: 'c-y' }] };
    const items = [{ id: 'tb_a', name: 'Plato B', qty: 1, extras: [{ id: 'tb_x', name: 'Extra Y', qty: 1 }] }];
    const idsOf = (km) => { const r = CB.canonicalCartNorm(items, 'tb_third', ctx, km); return r.ok ? JSON.stringify(r.norm) : r; };
    const byId = idsOf('id'), byName = idsOf('name');
    assert.ok(typeof byId === 'string' && byId.includes('c-a') && byId.includes('c-x') && !byId.includes('c-b') && !byId.includes('c-y'), `🔴 THIRD-BINDING-MODE: under key mode «id» the binding names the dish and the extra the ID prices (${JSON.stringify(byId)})`);
    assert.ok(typeof byName === 'string' && byName.includes('c-b') && byName.includes('c-y') && !byName.includes('c-a') && !byName.includes('c-x'), `🔴 THIRD-BINDING-MODE: under «name» the ones the NAME prices (${JSON.stringify(byName)})`);
    for (const km of [undefined, null, 'slug']) assert.deepStrictEqual(idsOf(km), { ok: false, reason: 'cart_unverifiable', detail: 'unfingerprintable_cart' }, `🔴 THIRD-BINDING-NO-DEFAULT: key mode ${km} ⇒ the cart is unverifiable — no restaurant default`);
    const fp = (km) => CB.canonicalOrderFingerprint({ orderId: 'o1', totalCents: 100, items, redemption: null, rid: 'tb_third', context: ctx, keyMode: km });
    assert.ok(fp('id').ok && fp('name').ok && fp('id').fp !== fp('name').fp, '🔴 THIRD-BINDING-MODE: the order fingerprint differs with the mode (it binds what was priced)');
    assert.strictEqual(fp(undefined).ok, false, '🔴 THIRD-BINDING-NO-DEFAULT: no mode ⇒ no fingerprint');
    // …and both order endpoints hand it the mode of the tables that priced the request
    const idx = require('fs').readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
    const calls = [...idx.matchAll(/CB\.canonicalOrderFingerprint\(\{[^]*?\}\)\)/g)].map((m) => m[0]);
    assert.strictEqual(calls.length, 2, 'premise: createOrder and chargeOnlineOrder each bind once');
    for (const c of calls) assert.ok(/keyMode: keyModeOfTables\(pricingTables\)/.test(c) && /context: contextOfTables\(pricingTables\)/.test(c), '🔴 THIRD-BINDING-CALLERS: the endpoint binds with the key mode and the context of the SAME pricing tables');
    ok('the canonical binding keys the cart by the stated mode (id vs name name different dishes); no mode ⇒ unverifiable; both endpoints pass the pricing tables\' mode');
  }

  FINISHED = true;
  console.log(`\npricing-pair-third: OK (${n})`);
})().catch((e) => { console.error('pricing-pair-third FAILED:', e && (e.stack || e.message)); process.exit(1); });
