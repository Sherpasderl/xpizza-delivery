'use strict';
// B5 COMMIT A — the pricing shadow (pricing-shadow.js; PLAN r1 §3 / §5, r2, r3 §1, r4 §4 / §5 / §7).
// Everything here comes from the real writers: the catalogs are published by the real publisher from the real seed sources,
// served by the real public-menu builder, turned into carts by the customer app's own modules (capp-menu / capp-cart /
// capp-serialize) and — for an extra at quantity 2, which the app cannot produce — by the real La Musa order page. The
// tables come from the real catalog reader + pricing resolver, the gates from the real gate reader.
//   A. migrated (the pair + the policy on the version): every cart, weekday and weekend, gate healthy or failed ⇒ EQUAL
//   B. before the populate (no pair anywhere) ⇒ mismatch `pair.missing.no_pair` (what commit B would refuse)
//   C. populated profile, legacy version: X. Pizza equal with a healthy gate; a restaurant whose live version states no
//      weekend policy mismatches on a WEEKDAY at `weekend…` (commit B would refuse it) and is equal Fri–Sun
//   D. every part of the compared result is live: the OTHER extras model, the OTHER key mode, a different policy — each a
//      mismatch at its own path; quantity 2 from the real form prices differently under the two models
//   E. isolation: the two runs and the handler never share a cart object; the handler's body is never touched
//   F. the recorder: ONE event per request, emitted before the response leaves, the class / extras / recipe / order_id
//      flags, never throws, and never carries anything from the cart
// Run: node pricing-shadow.test.js
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { makeDb } = require('./catalog/firestore-fake');
const { publishVersion } = require('./catalog/catalog-publish');
const { buildSourceCandidate } = require('./catalog/candidate-validate');
const { buildSourceFromCode } = require('./tools/seed-source-store');
const { buildPublicMenu } = require('./catalog/public-menu');
const { createCatalogReader } = require('./catalog/catalog');
const { createPricingResolver } = require('./catalog/pricing-tables');
const { createGateReader } = require('./catalog/menu-gates');
const { previewVersion } = require('./catalog/catalog-publish');
const CF = require('./catalog/catalog-firestore');
const MP = require('./menu-pricing');
const SH = require('./pricing-shadow');
const { adaptMenu } = require(path.join(ROOT, 'customer-app/capp-menu.js'));
const { createCart } = require(path.join(ROOT, 'customer-app/capp-cart.js'));
const { serialize } = require(path.join(ROOT, 'customer-app/capp-serialize.js'));
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('pricing-shadow: FAILED — exited without completing'); process.exitCode = 1; } });
const quiet = async (f) => { const l = console.log, w = console.warn, e = console.error; console.log = () => {}; console.warn = () => {}; console.error = () => {}; try { return await f(); } finally { console.log = l; console.warn = w; console.error = e; } };
const clone = (o) => JSON.parse(JSON.stringify(o));
const quietSync = (f) => { const l = console.log, w = console.warn, e = console.error; console.log = () => {}; console.warn = () => {}; console.error = () => {}; try { return f(); } finally { console.log = l; console.warn = w; console.error = e; } };
const MODE = { x_pizza: 'name', la_musa: 'id' }; const MODEL = { x_pizza: 'count_once', la_musa: 'qty' };
const WEEKDAY = Date.UTC(2026, 11, 9, 20);    // Wed 2026-12-09 14:00 Honduras
const WEEKEND = Date.UTC(2026, 11, 12, 20);   // Sat 2026-12-12 14:00 Honduras
assert.deepStrictEqual([new Date(WEEKDAY - 6 * 3600000).getUTCDay(), new Date(WEEKEND - 6 * 3600000).getUTCDay()], [3, 6], 'premise: a Wednesday and a Saturday in Honduras');

// state: 'pre' (legacy version, no pair anywhere) | 'profile' (legacy version; the profile populated — it supplies NOTHING) |
//        'pair_only' (the version states the pair but no weekend policy) | 'migrated' (the pair and the policy on the version)
async function world(rid, state, model = MODEL[rid]) {
  const fs = makeDb(); const src = buildSourceFromCode(rid);
  if (state === 'migrated' || state === 'pair_only') src.extras_model = model;
  if (state === 'migrated') src.structure.weekend_policy = { authored: true };
  const { inputs, built } = buildSourceCandidate(rid, src);
  await fs.collection('restaurants').doc(rid).set({ name: rid, pricing_key_mode: MODE[rid], active: true, ...(state === 'pre' ? {} : { pricing_extras_model: model }) });
  await quiet(() => publishVersion(fs, rid, { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: `sh-${state}`, key_mode: built.key_mode, ...(built.extras_model ? { extras_model: built.extras_model } : {}) }, { expected: { activeVersionId: null } }));
  const m = await quiet(() => buildPublicMenu(fs, rid, { known: new Set([rid]), isActive: async () => true }));
  const env = { rid: m.rid, representation_version: m.representation_version, menu: m.body };
  const menu = adaptMenu(env);
  const tables = await quiet(() => createPricingResolver({ reader: createCatalogReader({ getRestaurantDocs: (r) => CF.getRestaurantDocs(fs, r) }), alarm: () => {} }).getPricingTables(rid));
  const gateReader = createGateReader({ getVersionId: (r) => CF.getActiveVersionId(fs, r), getMenu: (r, v) => previewVersion(fs, r, v) });
  const healthy = await quiet(() => gateReader.intakeGatesFor(rid));
  const failed = await quiet(() => createGateReader({ getVersionId: async () => { throw new Error('UNAVAILABLE'); }, getMenu: async () => null }).intakeGatesFor(rid));
  return { rid, fs, env, menu, tables, healthy, failed };
}
const restricted = (m, d) => m.weekendOnlyCats.has(String(d.cat)) || m.pickupOnlyCats.has(String(d.cat));
function carts(W) {
  const m = W.menu; const out = [];
  const plain = m.dishes.find((d) => !d.launcher && !restricted(m, d)); { const c = createCart(m); c.inc(plain.key); c.inc(plain.key); out.push(['plain ×2', c]); }
  const conf = m.dishes.find((d) => !d.launcher && m.extrasFor(d.key).length >= 2 && !restricted(m, d));
  assert.ok(conf, `premise ${W.rid}: a dish with two extras`);
  { const [e1, e2] = m.extrasFor(conf.key); const c = createCart(m); c.add(conf.key, [e1.key], 2); c.add(conf.key, [e1.key, e2.key], 1); out.push(['extras (repeated across instances)', c]); }
  const g = Object.values(m.groups)[0];
  if (g) { const c = createCart(m); c.add(g.choices[0], [], 1); c.add(g.choices[1], [], 2); out.push(['launcher choices', c]); }
  const wk = m.dishes.find((d) => !d.launcher && m.weekendOnlyCats.has(String(d.cat)));
  if (wk) { const c = createCart(m); c.inc(wk.key); c.inc(plain.key); out.push(['weekend-only + plain', c]); }
  return out.map(([label, c]) => [label, serialize(c, m)]);
}
const bodyOf = (W, ser, extra = {}) => ({ restaurant_id: W.rid, order_id: `sh_${W.rid}_1`, customer_name: 'Shadow', order_type: 'delivery', payment_method: 'cash', items: clone(ser.items), items_text: ser.items_text, ...extra });
const inputOf = (W, body, { ms = WEEKDAY, gates = W.healthy, tables = W.tables } = {}) => ({ restaurantId: W.rid, tables, captured: SH.captureBody(body), fulfillmentMs: ms, gates });
const cmp = (W, body, o) => quiet(async () => SH.compareRequest(inputOf(W, body, o)));

(async () => {
  const WORLDS = {};
  for (const rid of ['x_pizza', 'la_musa']) for (const st of ['pre', 'profile', 'pair_only', 'migrated']) WORLDS[`${rid}/${st}`] = await world(rid, st);

  // ── A ──
  for (const rid of ['x_pizza', 'la_musa']) {
    const W = WORLDS[`${rid}/migrated`]; const cs = carts(W);
    assert.ok(W.healthy.weekendPolicy && W.healthy.weekendPolicy.known === true, `🔴 GATES-POLICY-KNOWN ${rid}: the healthy gate read knows the policy`);
    assert.strictEqual(W.failed.weekendPolicy == null, true, `premise ${rid}: a failed gate read knows nothing by itself`);
    let seenViolation = false;
    for (const [label, ser] of cs) for (const [dn, ms] of [['weekday', WEEKDAY], ['weekend', WEEKEND]]) for (const [gn, gates] of [['gate healthy', W.healthy], ['gate failed', W.failed], ['no gate yet', null]]) {
      const body = bodyOf(W, ser);
      const r = await cmp(W, body, { ms, gates });
      assert.deepStrictEqual(r, { outcome: 'equal' }, `🔴 SHADOW-EQUAL ${rid} · ${label} · ${dn} · ${gn}: ${JSON.stringify(r)}`);
      const o = await quiet(async () => SH.pricedResultOf('old', inputOf(W, body, { ms, gates }), W.tables, null));
      assert.strictEqual(o.resolution, 'ok'); assert.ok(Number.isInteger(o.total) && o.total > 0, `premise ${rid} · ${label}: the cart prices`);
      assert.ok(Array.isArray(o.recipe) && o.recipe.length > 0 && o.recipe_prices && o.alloc.lines && o.alloc.lines.length > 0 && Array.isArray(o.summary) && o.cart, `premise ${rid} · ${label}: the recipe, its prices, the ledger lines, the summary and the fingerprint cart are all in the compared result`);
      if (o.weekend && o.weekend.violation) seenViolation = true;
    }
    if (rid === 'x_pizza') assert.ok(seenViolation, '🔴 SHADOW-WEEKEND-PREMISE: a weekend-only dish on a weekday is a violation in BOTH runs (and they agree on its name)');
    if (W.rid === 'x_pizza') { const o = SH.pricedResultOf('old', inputOf(W, bodyOf(W, cs[0][1])), W.tables, null); assert.ok(o.fiscal && o.fiscal.fence === true && Array.isArray(o.fiscal.lines) ? true : o.fiscal && o.fiscal.lines, 'premise: the fiscal fence and lines are in the compared result where the platform factura applies'); }
    ok(`${rid} migrated: ${cs.length} real carts × weekday / weekend × gate healthy / failed / absent — the data-driven result equals today's, whole`);
  }

  // ── B ──
  for (const rid of ['x_pizza', 'la_musa']) {
    const W = WORLDS[`${rid}/pre`];
    const r = await cmp(W, bodyOf(W, carts(W)[0][1]));
    assert.deepStrictEqual(r, { outcome: 'mismatch', path: 'pair.missing.no_pair' }, `🔴 SHADOW-MISSING ${rid}: no pair on the version or the profile is a mismatch that names why (${JSON.stringify(r)})`);
    ok(`${rid} before the populate: «pair.missing.no_pair» — the state commit B would refuse is visible, never silently equal`);
  }

  // ── C ──
  {
    // NO PROFILE FALLBACK (advisor 12-07 on Codex #738 P1-1): a populated profile beside a legacy version supplies nothing
    for (const rid of ['x_pizza', 'la_musa']) { const P = WORLDS[`${rid}/profile`];
      for (const [label, ser] of carts(P)) assert.deepStrictEqual(await cmp(P, bodyOf(P, ser)), { outcome: 'mismatch', path: 'pair.missing.no_pair' }, `🔴 SHADOW-NO-PROFILE ${rid} · ${label}: the pair comes from the version only`); }
    // the pair on the version but NO weekend policy stated: what the migration publication closes
    const X = WORLDS['x_pizza/pair_only']; const xc = carts(X);
    for (const [label, ser] of xc) for (const ms of [WEEKDAY, WEEKEND]) assert.deepStrictEqual(await cmp(X, bodyOf(X, ser), { ms }), { outcome: 'equal' }, `🔴 SHADOW-PAIR-ONLY x_pizza · ${label}: the version's pair, its weekend list authored on the version (the healthy gate knows it)`);
    const out = await cmp(X, bodyOf(X, xc[0][1]), { ms: WEEKDAY, gates: X.failed });
    assert.deepStrictEqual(out, { outcome: 'mismatch', path: 'weekend.refused:undefined>string' }, `🔴 SHADOW-POLICY-OUTAGE x_pizza: with the gate read failed and no policy on the tables, a weekday order is one commit B would refuse (${JSON.stringify(out)})`);
    assert.deepStrictEqual(await cmp(X, bodyOf(X, xc[0][1]), { ms: WEEKEND, gates: X.failed }), { outcome: 'equal' }, '🔴 SHADOW-POLICY-OUTAGE x_pizza: Fri–Sun nothing is restricted, so it is equal');
    const L = WORLDS['la_musa/pair_only']; const lc = carts(L);
    assert.strictEqual(L.healthy.weekendPolicy, null, '🔴 GATES-POLICY-UNSTATED: a version that authors no weekend list and states no policy says nothing about it');
    const wd = await cmp(L, bodyOf(L, lc[0][1]), { ms: WEEKDAY });
    assert.deepStrictEqual(wd, { outcome: 'mismatch', path: 'weekend.refused:undefined>string' }, `🔴 SHADOW-UNSTATED-POLICY la_musa: «unauthored» is no longer «none» — a weekday order on a version that states no policy is a mismatch (${JSON.stringify(wd)})`);
    assert.deepStrictEqual(await cmp(L, bodyOf(L, lc[0][1]), { ms: WEEKEND }), { outcome: 'equal' }, '🔴 SHADOW-UNSTATED-POLICY la_musa: Fri–Sun it is equal');
    ok('a populated profile supplies nothing (pair.missing); the pair without a stated policy: equal where the version authors its list, a weekday mismatch at «weekend.refused» where nothing states the policy (or in an outage), and only there');
  }

  // ── D: each part of the result is live ──
  {
    const L = WORLDS['la_musa/migrated']; const X = WORLDS['x_pizza/migrated'];
    const withPair = (W, pair, metaPatch = null) => { const t = { restaurantId: W.rid, menu: W.tables.menu, extras: W.tables.extras }; MP.attachTablesKeyMode(t, pair.key_mode); MP.attachTablesLabels(t, MP.labelsOfTables(W.tables)); MP.attachTablesPricingMeta(t, { ...clone(MP.pricingMetaOfTables(W.tables)), ...(metaPatch || {}) }); MP.attachShadowPair(t, pair); return t; };
    const diff = async (W, body, pair, opts = {}) => quiet(async () => { const input = inputOf(W, body, opts); return SH.firstDiff(SH.pricedResultOf('old', input, W.tables, null), SH.pricedResultOf('new', input, withPair(W, pair, opts.metaPatch), pair)); });
    // quantity 2 on an extra, from the writer that can produce it: the real La Musa order page
    const cap = await import(path.join(ROOT, 'xpizza-functions/contract/capp/capture.mjs')); const fh = await import(path.join(ROOT, 'form-harness.mjs'));
    let formBody;
    { const { w } = await quiet(() => cap.boot('la-musa-orders', L.env));
      try {
        const d = L.menu.dishes.find((x) => !x.launcher && L.menu.extrasFor(x.key).length >= 1 && !restricted(L.menu, x)); const ex = L.menu.extrasFor(d.key)[0];
        w.chg(d.id, 1); await fh.settle(); w.openDetailModal(d.id); await fh.settle(); w.chgDetailExtra(String(ex.id), d.id, 2); await fh.settle(); w.closeDetailModal(); await fh.settle();
        assert.strictEqual(w.buildOrder(), true, 'premise: the live page built the order');
        formBody = clone(w.eval('currentOrder'));
      } finally { fh.closeAll(); } }
    assert.ok(formBody.items.some((it) => (it.extras || []).some((e) => e.qty === 2)), 'premise: the form\'s own order carries an extra at quantity 2');
    assert.deepStrictEqual(await cmp(L, formBody), { outcome: 'equal' }, '🔴 SHADOW-FORM-QTY2: the real form\'s quantity-2 order is equal under the migrated pair');
    const dm = await diff(L, formBody, { key_mode: 'id', extras_model: 'count_once' });
    assert.deepStrictEqual(dm, { path: 'alloc.lines[0].line_gross_cents', kinds: ['number', 'number'] }, `🔴 SHADOW-LIVE-MODEL: the OTHER extras model prices a quantity-2 extra differently, and the comparison names the first differing field (${JSON.stringify(dm)})`);
    // …and through the WHOLE comparison, from data alone: the same menu published by the real publisher with the other model.
    // Today's code prices it by its literal; the new side by what the version says — so the request is a mismatch.
    { const O = await world('la_musa', 'migrated', 'count_once');
      assert.deepStrictEqual([MP.pricingMetaOfTables(O.tables).extras_model, MP.shadowPairOf(O.tables)], ['count_once', undefined], 'premise: the served tables carry the version\'s model as data and NO pair in force');
      const nt = SH.newTablesOf(O.tables);
      assert.deepStrictEqual([nt.pair, MP.shadowPairOf(nt.tables), MP.extrasModelInForce('la_musa', nt.tables), MP.extrasModelInForce('la_musa', O.tables)], [{ key_mode: 'id', extras_model: 'count_once' }, { key_mode: 'id', extras_model: 'count_once' }, 'count_once', 'qty'], '🔴 SHADOW-DATA-WINS: the new side\'s tables carry the pair the DATA resolves to; the served tables keep today\'s rule');
      assert.deepStrictEqual(await cmp(O, formBody), { outcome: 'mismatch', path: 'alloc.lines[0].line_gross_cents:number>number' }, '🔴 SHADOW-DATA-WINS: a version whose data states the other model is a mismatch for the real quantity-2 order'); }
    // …and with the per-line detail equal, the other outputs still catch it on their own
    { const input = inputOf(L, formBody); const o = await quiet(async () => SH.pricedResultOf('old', input, L.tables, null)); const nn = await quiet(async () => SH.pricedResultOf('new', input, withPair(L, { key_mode: 'id', extras_model: 'count_once' }), { key_mode: 'id', extras_model: 'count_once' }));
      for (const part of ['lines', 'total', 'summary', 'recipe', 'recipe_prices', 'alloc']) assert.ok(SH.firstDiff(o[part], nn[part]), `🔴 SHADOW-LIVE-PART ${part}: this part of the result differs on its own under the other model`); }
    // the OTHER key mode: nothing resolves
    const dk = await diff(X, bodyOf(X, carts(X)[0][1]), { key_mode: 'id', extras_model: 'count_once' });
    assert.ok(dk, `🔴 SHADOW-LIVE-MODE: the OTHER key mode is a mismatch (${JSON.stringify(dk)})`);
    // a different POLICY on the tables (gate failed ⇒ the tables decide): a weekend-only dish on a weekday
    const wkCart = carts(X).find(([l]) => l.startsWith('weekend-only'))[1];
    const dp = await diff(X, bodyOf(X, wkCart), { key_mode: 'name', extras_model: 'count_once' }, { gates: X.failed, metaPatch: { weekend_policy: { authored: true, keys: [] } } });
    assert.deepStrictEqual(dp && dp.path, 'weekend.violation', `🔴 SHADOW-LIVE-POLICY: a policy that drops the restriction is a mismatch at the weekend decision (${JSON.stringify(dp)})`);
    ok('each part is live: the other extras model (a real quantity-2 form order) differs in lines, total, summary, recipe, prices and ledger lines; the other key mode and a different policy each mismatch');
  }

  // ── E: isolation ──
  {
    const W = WORLDS['la_musa/migrated']; const body = bodyOf(W, carts(W)[1][1]);
    body.items[0][MP.PRICING_KEY_STAMP] = body.items[0].id;   // a stamp an earlier step wrote (as the grace-key resolution does)
    const before = JSON.stringify(body); const stampsBefore = body.items.map((it) => it[MP.PRICING_KEY_STAMP]);
    const seen = []; const RLp = require.resolve('./catalog/resolve-lines'); const real = require(RLp);
    require.cache[RLp].exports = { ...real, resolveLines: (rid, b, t) => { seen.push({ b, items: b.items, stamp0: b.items[0][MP.PRICING_KEY_STAMP] }); return real.resolveLines(rid, b, t); } };
    let r; try { r = await cmp(W, body); } finally { require.cache[RLp].exports = real; }
    assert.deepStrictEqual(r, { outcome: 'equal' });
    assert.strictEqual(seen.length, 2, '🔴 SHADOW-ISOLATED: line resolution ran once per run');
    assert.ok(seen[0].b !== seen[1].b && seen[0].items !== seen[1].items && seen[0].items[0] !== seen[1].items[0], '🔴 SHADOW-ISOLATED: the two runs never share a cart object');
    assert.ok(seen.every((s) => s.b !== body && s.items !== body.items), '🔴 SHADOW-ISOLATED: neither run is handed the handler\'s body');
    assert.deepStrictEqual(seen.map((s) => s.stamp0), [body.items[0].id, body.items[0].id], '🔴 SHADOW-STAMPS-CARRIED: a stamp written BEFORE the capture reaches both runs (they start where the handler\'s resolution started)');
    assert.strictEqual(JSON.stringify(body), before, '🔴 SHADOW-NO-TOUCH: the handler\'s body is unchanged');
    assert.deepStrictEqual(body.items.map((it) => it[MP.PRICING_KEY_STAMP]), stampsBefore, '🔴 SHADOW-NO-TOUCH: no stamp is written onto the handler\'s lines');
    ok('isolation: each run resolves its own deep copy; earlier stamps are carried to both; the handler\'s body and stamps are untouched');
  }

  // ── F: the recorder ──
  {
    const RL = require('./catalog/resolve-lines');
    const W = WORLDS['x_pizza/migrated']; const ser = carts(W)[1][1];
    const mkRes = () => { const calls = []; const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { calls.push(['json', b]); return this; }, send(b) { calls.push(['send', b]); return this; }, end() { calls.push(['end']); return this; } }; res.calls = calls; return res; };
    // the handler's order: begin (it holds its tables) → resolveLines (the capture) → what it learns → the response
    const run = ({ endpoint = 'createOrder', setup = () => {}, respond = (res) => res.status(200).json({ ok: true }), resolve = true, world = W, body: bodyIn = null } = {}) => {
      const events = []; const res = mkRes(); const body = bodyIn || bodyOf(world, ser, { order_id: 'ord_F_1' });
      const order = []; const log = (name, json) => { order.push('event'); events.push([name, JSON.parse(json)]); };
      const origJson = res.json; res.json = function j(x) { order.push('response'); return origJson.call(this, x); };
      const rec = SH.begin(res, { endpoint, restaurantId: world.rid, body, tables: world.tables, log });
      if (resolve) assert.strictEqual(RL.resolveLines(world.rid, body, world.tables).ok, true, 'premise: the lines resolve');
      setup(rec, res, body); respond(res); return { events, res, order, rec, body }; };
    const a = run({ setup: (rec) => { rec.set({ fulfillmentMs: WEEKDAY, gates: W.healthy, recipeStored: true }); rec.mark('placement'); } });
    assert.deepStrictEqual(a.events, [['pricing_mode_compare', { rid: 'x_pizza', endpoint: 'createOrder', class: 'placement', extras: true, recipe: true, order_id: 'ord_F_1', outcome: 'equal' }]], `🔴 REC-EVENT: one event, exactly these fields (${JSON.stringify(a.events)})`);
    assert.deepStrictEqual(a.order, ['event', 'response'], '🔴 REC-BEFORE-RESPONSE: the event is emitted before the response leaves (never on CPU after it)');
    a.res.json({ again: true }); a.res.end();
    assert.strictEqual(a.events.length, 1, '🔴 REC-ONCE: one event per request, whatever the handler calls afterwards');
    assert.deepStrictEqual(Object.keys(a.body), Object.keys(bodyOf(W, ser)), '🔴 REC-CAPTURE-HIDDEN: the capture adds no enumerable field to the request body');
    assert.strictEqual(JSON.stringify(a.body), JSON.stringify(bodyOf(W, ser, { order_id: 'ord_F_1' })), '🔴 REC-CAPTURE-HIDDEN: the body serialises exactly as before');
    // the class, read from the answer when this request did not create the order
    const cls = (o) => { const e = run(o).events; return e.length ? e[0][1].class : null; };
    assert.strictEqual(cls({}), 'replay', '🔴 REC-CLASS-REPLAY: an order endpoint answering 200 ok WITHOUT having created the order is a replay — never a placement');
    assert.strictEqual(cls({ respond: (res) => res.status(202).json({ ok: true, in_progress: true }) }), 'replay');
    assert.strictEqual(cls({ respond: (res) => res.status(400).json({ ok: false, error: 'weekend_only' }) }), 'refusal', '🔴 REC-CLASS-REFUSAL: a refused order');
    assert.strictEqual(cls({ respond: (res) => res.status(503).json({ error: 'menu_updating' }) }), 'refusal');
    assert.strictEqual(cls({ respond: (res) => res.status(200).json({ ok: false, error: 'x' }) }), 'refusal', '🔴 REC-CLASS-REFUSAL: a 200 { ok: false } is a refusal');
    assert.strictEqual(cls({ endpoint: 'quoteOrder' }), 'quote', '🔴 REC-CLASS-QUOTE');
    assert.strictEqual(cls({ endpoint: 'quoteRedemption', respond: (res) => res.status(200).json({ ok: false, error: 'pricing_unavailable' }) }), 'refusal', '🔴 REC-CLASS-QUOTE: a soft-failed quote is a refusal');
    assert.strictEqual(run({ setup: (rec) => rec.mark('placement') }).events[0][1].recipe, false, '🔴 REC-RECIPE: recipe is true only when the placement stored one');
    assert.strictEqual(run({ setup: (rec) => rec.set({ recipeStored: true }) }).events[0][1].recipe, false, '🔴 REC-RECIPE: a replay is never a recipe placement');
    for (const m of ['send', 'end']) assert.strictEqual(run({ respond: (res) => res[m]('x') }).events.length, 1, `🔴 REC-EVERY-EXIT: res.${m} emits`);
    assert.strictEqual(run({ resolve: false }).events.length, 0, '🔴 REC-NOT-PRICED: a request refused before its lines were resolved emits nothing');
    { const r = run({}); assert.strictEqual(SH.of(r.res), r.rec); assert.doesNotThrow(() => { SH.of({}).set({ fulfillmentMs: 1 }); SH.of(null).mark('placement'); }); }
    // a second begin on the same response never double-wraps
    { const events = []; const res = mkRes(); const body = bodyOf(W, ser); const log = (nm, j) => events.push(JSON.parse(j));
      SH.begin(res, { endpoint: 'createOrder', restaurantId: W.rid, body, tables: W.tables, log }); SH.begin(res, { endpoint: 'createOrder', restaurantId: W.rid, body, tables: W.tables, log }); RL.resolveLines(W.rid, body, W.tables); res.json({});
      assert.strictEqual(events.length, 1, '🔴 REC-ONE-RECORDER: a second begin on one response is ignored'); }
    // no tables ⇒ never priced ⇒ no event, and the response object is not even wrapped
    // the in-app card route names itself: ONE handler serves both card routes, and the shadow (not the handler) reads the route's own
    // mark — the literal true that route's middleware sets — so the handler's branch structure is untouched
    { const ev = (locals, extra) => { const events = []; const res = mkRes(); if (locals) res.locals = locals; const body = bodyOf(W, ser);
        SH.begin(res, { endpoint: 'chargeOnlineOrder', ...extra, restaurantId: W.rid, body, tables: W.tables, log: (nm, x) => events.push(JSON.parse(x)) }); RL.resolveLines(W.rid, body, W.tables); res.json({}); return events.map((e) => e.endpoint); };
      const sdk = { sdkEndpoint: 'placeSdkOrder' };
      assert.deepStrictEqual([ev({ sdkMode: true }, sdk), ev({ sdkMode: false }, sdk), ev(undefined, sdk), ev({ sdkMode: 'true' }, sdk), ev({ sdkMode: 1 }, sdk), ev({ sdkMode: true }, {})],
        [['placeSdkOrder'], ['chargeOnlineOrder'], ['chargeOnlineOrder'], ['chargeOnlineOrder'], ['chargeOnlineOrder'], ['chargeOnlineOrder']],
        '🔴 REC-SDK-ENDPOINT: the event names the in-app card route only on the literal true mark, and only when the handler states that route\'s name'); }
    { const events = []; const res = mkRes(); const j = res.json; SH.begin(res, { endpoint: 'createOrder', restaurantId: W.rid, body: bodyOf(W, ser), tables: null, log: (nm, x) => events.push(x) }); res.json({}); assert.deepStrictEqual([events.length, res.json === j], [0, true], '🔴 REC-NO-TABLES: no tables ⇒ no recorder'); }
    // the FIRST resolution is the one compared (a handler that resolves twice)
    { const body = bodyOf(W, ser); SH.captureAt(body); const first = JSON.stringify(SH.captureBody(body)); body.items.push(clone(body.items[0])); SH.captureAt(body);
      const events = []; const res = mkRes(); SH.begin(res, { endpoint: 'createOrder', restaurantId: W.rid, body, tables: W.tables, log: (nm, x) => events.push(JSON.parse(x)) }); res.json({ ok: true });
      assert.strictEqual(events.length, 1); assert.notStrictEqual(JSON.stringify(SH.captureBody(body)), first, 'premise: the body changed after its first resolution'); }
    // a failure inside the comparison is `failed`, the response is untouched; a throwing logger is swallowed
    { const bad = Object.create(W.tables, { restaurantId: { value: W.rid, enumerable: true }, extras: { value: W.tables.extras, enumerable: true }, menu: { get() { throw new Error('boom: secret detail'); }, enumerable: true } });   // the served metadata, a menu that throws when read
      const events = []; const res = mkRes(); const body = bodyOf(W, ser); SH.begin(res, { endpoint: 'quoteOrder', restaurantId: W.rid, body, tables: bad, log: (nm, j) => events.push(JSON.parse(j)) }); SH.captureAt(body);
      res.status(200).json({ ok: true, total: 5 });
      assert.deepStrictEqual([events[0].outcome, res.calls], ['failed', [['json', { ok: true, total: 5 }]]], `🔴 REC-NEVER-AFFECTS: a throw inside the comparison is «failed» and the response is exactly the handler's (${JSON.stringify(events[0])})`);
      assert.ok(!/secret/.test(JSON.stringify(events[0])), '🔴 REC-NO-DETAIL: a failure carries a code-like token, never a message');
      const res2 = mkRes(); const body2 = bodyOf(W, ser); SH.begin(res2, { endpoint: 'quoteOrder', restaurantId: W.rid, body: body2, tables: W.tables, log: () => { throw new Error('logger down'); } }); SH.captureAt(body2);
      assert.doesNotThrow(() => res2.json({ ok: true })); assert.deepStrictEqual(res2.calls, [['json', { ok: true }]], '🔴 REC-NEVER-AFFECTS: a throwing logger is swallowed'); }
    // the summary is compared WITH the redemption the handler's own summary used (noted on the cart array, hidden)
    { const seen = []; const real = MP.summaryLines; const red = { model: 'add_free', items: [{ name: 'Regalo', qty: 1 }] };
      MP.summaryLines = (items, rid, r, t) => { seen.push(r); return real(items, rid, r, t); };
      let r; try { r = run({ setup: (rec, res, body) => { SH.noteSummaryRedemption(body.items, red); assert.deepStrictEqual([Object.keys(body.items).length, JSON.stringify(body.items)], [body.items.length, JSON.stringify(clone(body.items))], '🔴 REC-REDEMPTION-HIDDEN: the note adds nothing visible to the cart'); } }); } finally { MP.summaryLines = real; }
      assert.deepStrictEqual([r.events[0][1].outcome, seen.length, seen], ['equal', 2, [red, red]], `🔴 REC-REDEMPTION: both summaries are built with the handler's redemption (${JSON.stringify(seen)})`);
      assert.ok(seen[0] !== seen[1] && seen[0] !== red && seen[1] !== red, '🔴 REC-REDEMPTION: each run gets its own copy');
      const none = []; MP.summaryLines = (items, rid, r0, t) => { none.push(r0); return real(items, rid, r0, t); }; try { run({}); } finally { MP.summaryLines = real; }
      assert.deepStrictEqual(none, [null, null], '🔴 REC-REDEMPTION: no note ⇒ none'); }
    // Codex #738 P2-3 — the shadow compares with THE ENDPOINT'S OWN redemption, reward, envío and offer: noted by the functions that
    // compute the money (the ledger's linesFor, computeServerNet), driven here as the handlers drive them.
    for (const rid of ['x_pizza', 'la_musa']) {
      const WR = WORLDS[`${rid}/migrated`]; const RR = require('./rewards-redeem'); const AL = require('./ledger/alloc-lines'); const CSN = require('./compute-server-net'); const RC = require('./rewards-redeem-config');
      const serR = carts(WR)[0][1]; const probe = bodyOf(WR, serR);
      // the reward: the server's own computation over a real cart (the first dish it accepts)
      let red = null;
      for (const k of Object.keys(WR.tables.menu)) { const redeem = rid === 'la_musa' ? { type: RC.REDEMPTION_CONFIG.la_musa.reward, items: [{ id: k, qty: 1 }] } : { type: RC.REDEMPTION_CONFIG.x_pizza.reward, item_id: k };   // the key the tables price by
        const r = RR.computeRedemption({ redeem, items: clone(probe.items), restaurantId: rid, tables: WR.tables }); if (r && r.ok) { red = r; break; } }
      assert.ok(red && red.canonical && red.model === 'add_free', `premise ${rid}: the server computes a reward for this menu`);
      const red0 = JSON.stringify(red);   // the reward as the server computed it, before anything was handed it
      const seenAlloc = []; const seenNet = []; const realP = AL.pricedLinesOf; const realN = CSN.computeServerNet;
      const drive = (opts = {}) => run({ world: WR, body: bodyOf(WR, serR, { order_id: `ord_R_${rid}` }), setup: (rec, res, body) => {
        const before = JSON.stringify(body.items);
        const net = realN({ items: body.items, reward: red, deliveryContext: null, rid, tables: WR.tables });   // the endpoint's net (token gate / quote issuer)
        assert.ok(Number.isSafeInteger(net.net_total_cents), `premise ${rid}: the net prices (${JSON.stringify(net)})`);
        if (opts.ledger !== false) AL.linesFor({ record: { restaurant_id: rid, redemption: red.canonical, total_cents: net.net_total_cents }, body, restaurantId: rid, tables: WR.tables });   // the endpoint's ledger call (its result is not this cell's subject)
        assert.deepStrictEqual([JSON.stringify(body.items), Object.keys(body.items).length, Object.getOwnPropertySymbols(body.items).filter((y) => Object.getOwnPropertyDescriptor(body.items, y).enumerable).length], [before, body.items.length, 0], '🔴 SHADOW-INPUTS-HIDDEN: the notes add nothing visible to the cart (no enumerable key, string or symbol)');
        assert.ok(Object.getOwnPropertySymbols(body.items).length >= 1, 'premise: the notes are there');
        AL.pricedLinesOf = (items, r0, t, rd) => { const out = realP(items, r0, t, rd); seenAlloc.push({ rd, out }); return out; };
        CSN.computeServerNet = (a) => { const out = realN(a); seenNet.push({ a, out }); return out; };
        rec.mark('placement'); return net; } });
      let ev; try { ev = quietSync(() => drive()); } finally { AL.pricedLinesOf = realP; CSN.computeServerNet = realN; }
      assert.strictEqual(ev.events[0][1].outcome, 'equal', `🔴 SHADOW-REDEEMED-EQUAL ${rid}: a redeemed placement on a migrated version is equal (${JSON.stringify(ev.events[0][1])})`);
      assert.deepStrictEqual([seenAlloc.length, seenAlloc.map((x) => x.rd)], [2, [red.canonical, red.canonical]], `🔴 SHADOW-LEDGER-REDEMPTION ${rid}: both allocations are priced with the redemption the ledger call used`);
      assert.ok(seenAlloc[0].rd !== seenAlloc[1].rd, '🔴 SHADOW-LEDGER-REDEMPTION: each run gets its own copy');
      for (const x of seenAlloc) assert.ok(Array.isArray(x.out.lines) && x.out.lines.some((l) => l.comped === true && l.line_gross_cents === 0) && x.out.lines.some((l) => l.comped !== true), `🔴 SHADOW-ALLOC-COMPED ${rid}: the compared allocation holds the paid lines AND the comped line (${JSON.stringify(x.out)})`);
      assert.deepStrictEqual([seenNet.length, seenNet.map((x) => x.a.reward), new Set(seenNet.map((x) => x.out.net_total_cents)).size], [2, [clone(red), clone(red)], 1], `🔴 SHADOW-NET-INPUTS ${rid}: both nets are computed with the endpoint's reward`);
      // the compared result carries the net, its components and both fingerprints; the cart fingerprint BINDS the reward
      const input = { restaurantId: rid, tables: WR.tables, captured: SH.captureBody(bodyOf(WR, serR)), redemption: red.canonical, net: { reward: JSON.stringify(red), deliveryContext: null, offer: null } };
      const full = quietSync(() => SH.pricedResultOf('old', input, WR.tables, null)); const bare = quietSync(() => SH.pricedResultOf('old', { ...input, redemption: null, net: { reward: null, deliveryContext: null, offer: null } }, WR.tables, null));
      assert.ok(full.net && Number.isSafeInteger(full.net.net_total_cents) && full.net.components && full.fp && /^[0-9a-f]{64}$/.test(full.fp.cart) && /^[0-9a-f]{64}$/.test(full.fp.payment), `🔴 SHADOW-RESULT-COMPLETE ${rid}: the net, its components and both fingerprints are in the compared result`);
      assert.ok(full.fp.cart !== bare.fp.cart && full.fp.payment !== bare.fp.payment, `🔴 SHADOW-FP-BINDS-REWARD ${rid}: the fingerprints of a redeemed request are not those of the same cart without the reward`);
      // no ledger call, no net (a refusal before either): nothing noted ⇒ nothing invented
      const seen0 = []; AL.pricedLinesOf = (items, r0, t, rd) => { seen0.push(rd); return realP(items, r0, t, rd); };
      try { quietSync(() => run({ world: WR, body: bodyOf(WR, serR) })); } finally { AL.pricedLinesOf = realP; }
      assert.deepStrictEqual(seen0, [null, null], '🔴 SHADOW-LEDGER-REDEMPTION: no ledger call ⇒ no redemption');
      // BYTE IDENTITY (advisor 12-07): the two money functions that carry a note line return exactly what they return without it,
      // log exactly the same lines, and leave their arguments exactly as they found them.
      {
        const observe = (withNotes) => {
          const realL = SH.noteLedgerRedemption; const realNt = SH.noteNetArgs;
          if (!withNotes) { SH.noteLedgerRedemption = () => {}; SH.noteNetArgs = () => {}; }
          const logs = []; const cl = console.log, cw = console.warn, ce = console.error;
          console.log = (...x) => logs.push(['log', ...x]); console.warn = (...x) => logs.push(['warn', ...x]); console.error = (...x) => logs.push(['error', ...x]);
          try {
            const body = bodyOf(WR, serR, { order_id: `ord_I_${rid}` }); const reward = JSON.parse(red0); const record = { restaurant_id: rid, redemption: JSON.parse(red0).canonical, total_cents: 1 };
            const out = [];
            for (const rw of [reward, null]) out.push(realN({ items: body.items, reward: rw, deliveryContext: null, rid, tables: WR.tables }));
            for (const rc of [record, { restaurant_id: rid, total_cents: 1 }, null]) out.push(AL.linesFor({ record: rc, body, restaurantId: rid, tables: WR.tables }));
            return { out: JSON.stringify(out), logs: JSON.stringify(logs), args: JSON.stringify([body, reward, record]), noted: Object.getOwnPropertySymbols(body.items).length };
          } finally { console.log = cl; console.warn = cw; console.error = ce; SH.noteLedgerRedemption = realL; SH.noteNetArgs = realNt; }
        };
        const withN = observe(true); const without = observe(false);
        assert.deepStrictEqual([withN.noted >= 2, without.noted], [true, 0], 'premise: one run noted, the other could not');
        assert.strictEqual(withN.out, without.out, `🔴 NOTE-BYTE-IDENTICAL ${rid}: computeServerNet and linesFor return the same bytes with the note line as without it`);
        assert.strictEqual(withN.logs, without.logs, `🔴 NOTE-BYTE-IDENTICAL ${rid}: and log the same lines`);
        assert.strictEqual(withN.args, without.args, `🔴 NOTE-BYTE-IDENTICAL ${rid}: and leave the body, the reward and the record as they found them`);
        assert.strictEqual(JSON.stringify(red), red0, `🔴 NOTE-BYTE-IDENTICAL ${rid}: the reward the earlier cells handed the real functions is still as the server computed it`);
        // a cart array that cannot take a note (frozen) changes nothing either
        const frozen = bodyOf(WR, serR); Object.freeze(frozen.items);
        let fz; assert.doesNotThrow(() => { fz = JSON.stringify(realN({ items: frozen.items, reward: null, deliveryContext: null, rid, tables: WR.tables })); }, `🔴 NOTE-NEVER-THROWS ${rid}: a cart that cannot be marked is still priced`);
        assert.strictEqual(fz, JSON.stringify(realN({ items: clone(frozen.items), reward: null, deliveryContext: null, rid, tables: WR.tables })), `🔴 NOTE-NEVER-THROWS ${rid}: a frozen cart is priced the same`);
      }
    }
    // BOUNDED: a cart past the bound is `skipped`, never compared (its cost cannot grow with the body); at the bound it is compared
    { const big = (k) => { const b0 = bodyOf(W, ser); b0.items = Array.from({ length: k }, () => clone(b0.items[0])); return b0; };
      assert.deepStrictEqual(SH.compareRequest({ restaurantId: W.rid, tables: W.tables, captured: SH.captureBody(big(SH.MAX_COMPARED_LINES + 1)) }), { outcome: 'skipped', path: 'lines.over_bound' }, '🔴 REC-BOUNDED: over the bound ⇒ skipped');
      assert.strictEqual((await cmp(W, big(SH.MAX_COMPARED_LINES))).outcome, 'equal', '🔴 REC-BOUNDED: at the bound ⇒ compared'); }
    // NO AWAIT anywhere: the event and the response happen in the SAME synchronous turn as the handler's res.json call
    { let later = false; Promise.resolve().then(() => { later = true; }); const r = run({});
      assert.deepStrictEqual([r.events.length, r.res.calls.length, later], [1, 1, false], '🔴 REC-NO-AWAIT: nothing is deferred — no microtask ran between the handler\'s call and the response'); }
    // nothing from the cart reaches the event — on a mismatch either
    { const P = WORLDS['x_pizza/pre']; const body = bodyOf(P, carts(P)[1][1], { customer_name: 'Zeferino Quintanilla', customer_phone: '99887766' });
      const r = run({ world: P, body }); const raw = JSON.stringify(r.events[0][1]);
      assert.strictEqual(r.events[0][1].outcome, 'mismatch');
      const leak = [...new Set(body.items.flatMap((it) => [it.name, it.item_key, ...(it.extras || []).map((e) => e.name)]).filter(Boolean)), 'Zeferino', '99887766', body.items_text.slice(0, 12)];
      for (const x of leak) assert.ok(!raw.includes(x), `🔴 REC-NOTHING-PERSONAL: the event never carries «${x.slice(0, 6)}…»`);
      assert.deepStrictEqual(Object.keys(r.events[0][1]).sort(), ['class', 'endpoint', 'extras', 'order_id', 'outcome', 'path', 'recipe', 'rid'], '🔴 REC-FIELDS: a mismatch adds only `path`'); }
    ok('the recorder: one event per priced request before the response; placement only when marked, else replay / quote / refusal from the answer; every exit; never throws; never carries cart or customer data');
  }
  FINISHED = true;
  console.log(`\npricing-shadow: OK (${n})`);
})().catch((e) => { console.error('pricing-shadow FAILED:', e && (e.stack || e.message)); process.exit(1); });
