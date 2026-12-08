'use strict';
// B5 COMMIT A (PLAN-5f-B5-pricing-keying r1 §3 / §5, r2, r3 §1, r4 §4 / §5 / §7) — THE PRICING SHADOW.
//
// Today a request is priced by two restaurant literals (the key mode's default and the extras model). Commit B replaces them
// with DATA: the pair the catalog version states, else the restaurant profile's, else nothing (fail closed). Before that flip,
// every priced request proves the two agree: the SAME pure pricing functions run twice on the SAME captured request —
//   OLD  on the tables the request was served, exactly as the handler prices it (the result the customer gets);
//   NEW  on a private copy of those tables that carries the resolved pair (menu-pricing.js TABLES_PAIR) and takes its weekend
//        policy from data —
// and the two COMPLETE results are compared: line keys, quantities and prices, the total, the summary lines, the weekend
// decision, the reorder recipe and its price snapshot, the ledger's allocation lines, the cart the quote fingerprint hashes,
// the fiscal fence and lines. Any difference is a mismatch. ONE code-only event per logical request:
//   pricing_mode_compare { rid, endpoint, class: placement|quote|refusal|replay, extras, recipe, order_id, outcome, path? }
//
// Rules this file keeps:
//   · ISOLATION — each run gets its OWN deep copy of the captured body. Line resolution writes pricing-key stamps onto the
//     lines and a stamp overrides later key selection, so a shared cart would let one run decide the other.
//   · NEVER AFFECTS THE REQUEST — everything runs inside try/catch after the handler's own result is final; a throw is
//     `outcome: 'failed'`. Nothing here is awaited and nothing is read: pure CPU on what the request already holds.
//   · NOTHING PERSONAL — the event carries the restaurant, the endpoint, flags, the order id and the first differing PATH with
//     the two value KINDS. Never a cart, a name, a price or a phone.
const MP = require('./menu-pricing');
const PM = require('./catalog/pricing-meta');
const WP = require('./catalog/weekend-policy');

const STAMP = MP.PRICING_KEY_STAMP;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// ── capture: the request as the handler held it right before line resolution ──────────────────────────────────────────────
// A JSON copy drops symbols, so the stamps an EARLIER step wrote (the grace-key resolution) are recorded beside it and
// re-applied to each run's own copy — both runs then start from exactly what the handler's line resolution started from.
function captureBody(body) {
  const items = Array.isArray(body && body.items) ? body.items : [];
  const stamps = items.map((it) => (isObj(it) ? { s: typeof it[STAMP] === 'string' ? it[STAMP] : null, x: Array.isArray(it.extras) ? it.extras.map((ex) => (isObj(ex) && typeof ex[STAMP] === 'string' ? ex[STAMP] : null)) : null } : null));
  return { json: JSON.stringify(body === undefined ? null : body), stamps };
}
function ownCopy(captured) {
  const body = JSON.parse(captured.json);
  const items = Array.isArray(body && body.items) ? body.items : [];
  captured.stamps.forEach((st, i) => {
    const it = items[i]; if (!st || !isObj(it)) return;
    if (st.s) it[STAMP] = st.s;
    if (st.x && Array.isArray(it.extras)) st.x.forEach((xs, j) => { if (xs && isObj(it.extras[j])) it.extras[j][STAMP] = xs; });
  });
  return body;
}

// ── the tables the NEW resolution prices with ─────────────────────────────────────────────────────────────────────────────
// ⇒ { tables, pair } | { missing: why }.  The prices, labels and metadata are the served ones; only the pair is added.
function newTablesOf(tables) {
  const meta = MP.pricingMetaOfTables(tables) || {};
  const r = PM.resolvePricingMeta({ record: { key_mode: MP.keyModeOfTables(tables), extras_model: meta.extras_model }, profile: meta.profile });
  if (r.missing) return { missing: r.why };
  const t = { restaurantId: tables.restaurantId, menu: tables.menu, extras: tables.extras };
  MP.attachTablesKeyMode(t, r.key_mode); MP.attachTablesLabels(t, MP.labelsOfTables(tables)); MP.attachTablesPricingMeta(t, meta);
  MP.attachShadowPair(t, r);
  return { tables: t, pair: { key_mode: r.key_mode, extras_model: r.extras_model } };
}

// the weekend policy the NEW resolution knows: this request's healthy gate read, else the tables that priced it, else unknown
function newWeekendPolicy(gates, tables) {
  const g = gates && gates.weekendPolicy;
  if (g && g.known === true && g.keys && typeof g.keys.has === 'function') return g;
  return WP.readPublished((MP.pricingMetaOfTables(tables) || {}).weekend_policy);
}

// ── the compared result: everything the pair can change, from the SAME functions the handlers call ────────────────────────
// `side`: 'old' | 'new'.  Pure and synchronous.  A refusal at line resolution ends the result there, as it ends the request.
function pricedResultOf(side, input, tables, pair) {
  const rid = input.restaurantId;
  const body = ownCopy(input.captured);
  const out = {};
  const rl = require('./catalog/resolve-lines').resolveLines(rid, body, tables);
  out.resolution = rl && rl.ok ? 'ok' : String((rl && rl.code) || 'refused');
  if (!rl || !rl.ok) return out;
  const items = Array.isArray(body.items) ? body.items : [];
  const keyMode = MP.keyModeOfTables(tables);
  const model = MP.extrasModelInForce(rid, tables);
  const menu = isObj(tables.menu) ? tables.menu : {}; const xp = isObj(tables.extras) ? tables.extras : {};
  const priceOf = (table, k) => (typeof k === 'string' && Object.prototype.hasOwnProperty.call(table, k) ? table[k] : null);
  out.lines = items.map((it) => {
    const key = MP.itemPricingKey(it, rid, keyMode);
    const one = MP.computeServerTotal([it], rid, tables);
    return { key: key == null ? null : key, qty: it && it.qty, unit: priceOf(menu, key), line: one.error ? { error: one.error } : one.total,
      extras: (Array.isArray(it && it.extras) ? it.extras : []).map((ex) => { const k = MP.extraPricingKey(ex, rid, keyMode); return { key: k == null ? null : k, n: model === 'qty' ? (ex && ex.qty) : 1, price: priceOf(xp, k) }; }) };
  });
  const t = MP.computeServerTotal(items, rid, tables);
  out.total = t.error ? { error: t.error } : t.total;
  out.summary = MP.summaryLines(items, rid, input.summaryRedemption || null, tables);
  if (Number.isFinite(input.fulfillmentMs)) {
    if (side === 'old') out.weekend = { violation: MP.weekendOnlyViolation(items, rid, input.fulfillmentMs, input.gates ? input.gates.weekend : null) };
    else out.weekend = MP.weekendDecision(items, rid, input.fulfillmentMs, newWeekendPolicy(input.gates, tables), tables);
  }
  const rec = require('./reorder-normalize').normalizeReorderItemsWithPrices(items, rid, tables);
  out.recipe = rec.items; out.recipe_prices = rec.snapshot;
  out.alloc = require('./ledger/alloc-lines').pricedLinesOf(items, rid, tables, input.redemption || null);
  out.cart = require('./quote-token').normalizeCartForFingerprint(items, rid, keyMode);
  // the fiscal fence + lines (the platform factura pricer is name + count-once by construction)
  const EL = require('./factura/eligibility');
  if (EL.usesPlatformFactura(rid)) {
    let fence;
    if (side === 'old') { try { EL.assertFiscalKeyMode(rid, keyMode); fence = true; } catch (_) { fence = false; } }
    else fence = pair.key_mode === 'name' && pair.extras_model === 'count_once';
    out.fiscal = { fence, lines: fence ? require('./factura/pricing').pricedLineItems(items, menu, xp, MP.labelsOfTables(tables)) : null };
  }
  return out;
}

// ── comparison: whole, canonical, first differing path ────────────────────────────────────────────────────────────────────
const kindOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : v instanceof Set ? 'set' : typeof v);
const canon = (v) => (v instanceof Set ? [...v].sort() : v instanceof Map ? [...v.entries()].sort() : v);
function firstDiff(a, b, path = '') {
  a = canon(a); b = canon(b);
  if (a === undefined && b === undefined) return null;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return { path: `${path}.length`, kinds: ['number', 'number'] };
    for (let i = 0; i < a.length; i += 1) { const d = firstDiff(a[i], b[i], `${path}[${i}]`); if (d) return d; }
    return null;
  }
  if (isObj(a) && isObj(b)) {
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) { const d = firstDiff(a[k], b[k], path ? `${path}.${k}` : k); if (d) return d; }
    return null;
  }
  if (Object.is(a, b)) return null;
  return { path: path || '(root)', kinds: [kindOf(a), kindOf(b)] };
}
// a path names FIELDS and POSITIONS only; a data-keyed segment (a menu key) can never appear, because no compared object is
// keyed by data — and it is bounded anyway.
const safePath = (p) => String(p).replace(/[^A-Za-z0-9_.[\]()]/g, '?').slice(0, 120);

// ⇒ { outcome: 'equal' | 'mismatch' | 'failed', path? } — never throws
function compareRequest(input) {
  try {
    const nt = newTablesOf(input.tables);
    if (nt.missing) return { outcome: 'mismatch', path: `pair.missing.${safePath(nt.missing)}` };
    const oldR = pricedResultOf('old', input, input.tables, null);
    const newR = pricedResultOf('new', input, nt.tables, nt.pair);
    const d = firstDiff(oldR, newR);
    return d ? { outcome: 'mismatch', path: `${safePath(d.path)}:${d.kinds.join('>')}` } : { outcome: 'equal' };
  } catch (e) {
    return { outcome: 'failed', path: safePath(String((e && e.message) || e).split(/[:\s]/)[0] || 'error') };
  }
}

// ── the request-scoped recorder ───────────────────────────────────────────────────────────────────────────────────────────
// begin(res, { endpoint, restaurantId, body, tables }) at the point the handler resolves its lines; set({...}) as the handler
// learns more (fulfillmentMs + gates, redemption, recipeStored); mark(cls) on the paths that are not a refusal. The event is
// emitted ONCE, synchronously, by the first of res.json / res.send / res.end — before the response leaves, so the comparison
// never depends on CPU after the response. A request that never reached begin() emits nothing (it was never priced).
const RECORDERS = new WeakMap();
const NOOP = Object.freeze({ set() {}, mark() {} });
const hasExtras = (body) => Array.isArray(body && body.items) && body.items.some((it) => isObj(it) && Array.isArray(it.extras) && it.extras.length > 0);

function begin(res, { endpoint, restaurantId, body, tables, log = console.log }) {
  try {
    if (!res || typeof res !== 'object' || RECORDERS.has(res) || !tables) return NOOP;
    const state = { cls: 'refusal', recipeStored: false,
      input: { restaurantId, tables, captured: captureBody(body), fulfillmentMs: undefined, gates: null, redemption: null, summaryRedemption: null } };
    const extras = hasExtras(body);
    const orderId = typeof (body && body.order_id) === 'string' ? body.order_id.slice(0, 64) : null;
    let done = false;
    const emit = () => {
      if (done) return; done = true;
      try {
        const r = compareRequest(state.input);
        log('pricing_mode_compare', JSON.stringify({ rid: typeof restaurantId === 'string' ? restaurantId.slice(0, 64) : null, endpoint, class: state.cls, extras,
          recipe: state.cls === 'placement' && state.recipeStored === true && r.outcome === 'equal', order_id: orderId, outcome: r.outcome, ...(r.path ? { path: r.path } : {}) }));
      } catch (_) { /* the shadow never affects the request */ }
    };
    for (const m of ['json', 'send', 'end']) {
      if (typeof res[m] !== 'function') continue;
      const orig = res[m];
      res[m] = function shadowed(...args) { emit(); return orig.apply(this, args); };
    }
    const rec = {
      set(more) { try { if (isObj(more)) for (const k of ['fulfillmentMs', 'gates', 'redemption', 'summaryRedemption']) if (k in more) state.input[k] = more[k]; if (isObj(more) && more.recipeStored === true) state.recipeStored = true; } catch (_) { /* never */ } },
      mark(cls) { if (cls === 'placement' || cls === 'quote' || cls === 'replay' || cls === 'refusal') state.cls = cls; },
    };
    RECORDERS.set(res, rec);
    return rec;
  } catch (_) { return NOOP; }
}
const of = (res) => (res && typeof res === 'object' && RECORDERS.get(res)) || NOOP;

module.exports = { begin, of, compareRequest, pricedResultOf, newTablesOf, newWeekendPolicy, firstDiff, captureBody, ownCopy };
