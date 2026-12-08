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

const CAPTURE = Symbol.for('sherpa.b5.shadowCapture'); const OWN_COPY = Object.freeze({ own: true });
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
  if (isObj(body)) Object.defineProperty(body, CAPTURE, { value: OWN_COPY, enumerable: false });   // a run's own copy is never captured again
  const items = Array.isArray(body && body.items) ? body.items : [];
  captured.stamps.forEach((st, i) => {
    const it = items[i]; if (!st || !isObj(it)) return;
    if (st.s) it[STAMP] = st.s;
    if (st.x && Array.isArray(it.extras)) st.x.forEach((xs, j) => { if (xs && isObj(it.extras[j])) it.extras[j][STAMP] = xs; });
  });
  return body;
}

// Called by resolveLines (catalog/resolve-lines.js) on entry — the ONE point every priced request passes, after any earlier
// stamping step and before its own. The capture rides the request's body as a hidden symbol; the first one wins (a handler that
// resolves twice is compared from its first resolution). Never throws.
function captureAt(body) {
  try { if (isObj(body) && body[CAPTURE] === undefined) Object.defineProperty(body, CAPTURE, { value: captureBody(body), enumerable: false }); } catch (_) { /* a frozen body: no capture, no event */ }
}
// The redemption the handler's own summary is built with (index.js buildRewardStamp) rides the cart array the same hidden way,
// as text — so the shadow's two summaries are built with THAT redemption, each from its own copy. Never throws.
const REDEMPTION = Symbol.for('sherpa.b5.shadowRedemption');
function noteSummaryRedemption(items, redemption) {
  try { if (Array.isArray(items)) Object.defineProperty(items, REDEMPTION, { value: redemption == null ? null : JSON.stringify(redemption), enumerable: false, configurable: true }); } catch (_) { /* never */ }
}
// THE ENDPOINT'S OWN INPUTS (Codex #738 P2-3) — noted by the two functions that compute the money, so the shadow compares with
// exactly what the endpoint computed with, never a second derivation: ledger/alloc-lines.js linesFor notes the redemption it
// prices the allocation with (the order record's canonical — comped lines included), and compute-server-net.js notes the reward,
// the envío context and the offer of the net it computes. Hidden on the cart array; the LAST note wins (the final computation);
// a run on the shadow's own copy notes nothing that is ever read. Never throws.
const LEDGER_REDEMPTION = Symbol.for('sherpa.b5.shadowLedgerRedemption'); const NET_ARGS = Symbol.for('sherpa.b5.shadowNetArgs');
function noteLedgerRedemption(items, redemption) {
  try { if (Array.isArray(items)) Object.defineProperty(items, LEDGER_REDEMPTION, { value: redemption == null ? null : JSON.stringify(redemption), enumerable: false, configurable: true }); } catch (_) { /* never */ }
}
// the envío context and the offer are SERVER objects recognised by identity (never by shape), so they ride as they are; the reward as text
function noteNetArgs(items, { reward = null, deliveryContext = null, offer = null } = {}) {
  try { if (Array.isArray(items)) Object.defineProperty(items, NET_ARGS, { value: Object.freeze({ reward: reward == null ? null : JSON.stringify(reward), deliveryContext, offer }), enumerable: false, configurable: true }); } catch (_) { /* never */ }
}
const capturedOf = (body) => { const c = isObj(body) ? body[CAPTURE] : undefined; return c && c !== OWN_COPY ? c : null; };

// ── the tables the NEW resolution prices with ─────────────────────────────────────────────────────────────────────────────
// ⇒ { tables, pair } | { missing: why }.  The prices, labels and metadata are the served ones; only the pair is added.
function newTablesOf(tables) {
  const meta = MP.pricingMetaOfTables(tables) || {};
  const r = PM.resolvePricingMeta({ record: { key_mode: MP.keyModeOfTables(tables), extras_model: meta.extras_model } });   // the version's own pair, or missing — nothing else is read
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
  out.summary = MP.summaryLines(items, rid, input.summaryRedemption ? JSON.parse(JSON.stringify(input.summaryRedemption)) : null, tables);
  if (Number.isFinite(input.fulfillmentMs)) {
    if (side === 'old') out.weekend = { violation: MP.weekendOnlyViolation(items, rid, input.fulfillmentMs, input.gates ? input.gates.weekend : null) };
    else out.weekend = MP.weekendDecision(items, rid, input.fulfillmentMs, newWeekendPolicy(input.gates, tables), tables);
  }
  const rec = require('./reorder-normalize').normalizeReorderItemsWithPrices(items, rid, tables);
  out.recipe = rec.items; out.recipe_prices = rec.snapshot;
  // the allocation WITH the redemption the endpoint's own ledger call priced with (its comped lines included), each run its own copy
  const redemption = input.redemption ? JSON.parse(JSON.stringify(input.redemption)) : null;
  out.alloc = require('./ledger/alloc-lines').pricedLinesOf(items, rid, tables, redemption);
  const QT = require('./quote-token');
  out.cart = QT.normalizeCartForFingerprint(items, rid, keyMode);
  // the NET the endpoint computed (the signed money: net total + components) from ITS reward, envío and offer — the same function
  const na = input.net || null; const reward = na && na.reward ? JSON.parse(na.reward) : null;
  if (na) { const net = require('./compute-server-net').computeServerNet({ items, reward, deliveryContext: na.deliveryContext, rid, tables, offer: na.offer });
    out.net = net.error ? { error: String(net.error) } : { net_total_cents: net.net_total_cents, components: net.components }; }
  // the fingerprints: the quote's cart fingerprint (it binds the reward), and the payment fingerprint over this run's own money
  // with the reservation's fingerprint folded in as the handlers fold it
  const cents = out.net && Number.isSafeInteger(out.net.net_total_cents) ? out.net.net_total_cents : (t.error ? null : Math.round(t.total * 100));
  out.fp = { cart: out.cart ? QT.cartFingerprint(out.cart, reward) : null,
    payment: cents === null ? null : require('./pixelpay-charge').orderFingerprint('shadow', cents, '', redemption ? `rf:${require('./rewards-redeem').redemptionFingerprint(redemption)}` : '') };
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

// The comparison is pure CPU run before the response (measured: ~0.1 ms for a 3-line cart, ~0.7 ms at 40 lines, both runs).
// It is BOUNDED: a cart past MAX_COMPARED_LINES is not compared at all (`skipped`), so its cost can never grow with a hostile body.
const MAX_COMPARED_LINES = 100;
// ⇒ { outcome: 'equal' | 'mismatch' | 'failed' | 'skipped', path? } — never throws
function compareRequest(input) {
  try {
    if (input.captured && input.captured.stamps.length > MAX_COMPARED_LINES) return { outcome: 'skipped', path: 'lines.over_bound' };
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
// begin(res, { endpoint, restaurantId, body, tables }) once the handler holds its tables; the request is CAPTURED when its
// lines are resolved (captureAt); set({...}) as the handler learns more (fulfillmentMs, gates, recipeStored); the redemption and the
// net's inputs arrive from the functions that compute them (noteLedgerRedemption, noteNetArgs);
// mark('placement') where THIS request created the order. The event is emitted ONCE, synchronously, by the first of
// res.json / res.send / res.end — before the response leaves, so the comparison never depends on CPU after the response.
// A request that never reached line resolution emits nothing (it was never priced).
// The CLASS: a marked placement is `placement`. Otherwise it is read from the response the handler is about to send —
//   a quote endpoint: `quote` when the answer is 2xx and not { ok: false }, else `refusal`;
//   an order endpoint: `replay` when the answer is 2xx and not { ok: false } (an idempotent retry, a reused or in-progress
//   checkout — answered from the existing order), else `refusal`.
const RECORDERS = new WeakMap();
const NOOP = Object.freeze({ set() {}, mark() {} });
const hasExtras = (body) => Array.isArray(body && body.items) && body.items.some((it) => isObj(it) && Array.isArray(it.extras) && it.extras.length > 0);

function begin(res, { endpoint: named, sdkEndpoint = null, restaurantId, body, tables, log = console.log }) {
  try {
    if (!res || typeof res !== 'object' || RECORDERS.has(res) || !tables) return NOOP;
    // ONE handler serves both card routes; the in-app route is the one whose middleware set the literal mark (index.js placeSdkApp)
    const endpoint = typeof sdkEndpoint === 'string' && res.locals && res.locals.sdkMode === true ? sdkEndpoint : named;
    const quote = endpoint === 'quoteOrder' || endpoint === 'quoteRedemption';
    const state = { cls: null, recipeStored: false,
      input: { restaurantId, tables, captured: null, fulfillmentMs: undefined, gates: null, redemption: null, summaryRedemption: null, net: null } };
    const orderId = typeof (body && body.order_id) === 'string' ? body.order_id.slice(0, 64) : null;
    let done = false;
    const emit = (answer) => {
      if (done) return; done = true;
      try {
        const captured = capturedOf(body); if (!captured) return;   // its lines were never resolved: not a priced request
        state.input.captured = captured;
        const cartArr = Array.isArray(body && body.items) ? body.items : null;
        const noted = cartArr ? cartArr[REDEMPTION] : undefined; if (typeof noted === 'string') state.input.summaryRedemption = JSON.parse(noted);
        const led = cartArr ? cartArr[LEDGER_REDEMPTION] : undefined; if (typeof led === 'string') state.input.redemption = JSON.parse(led);
        if (cartArr && cartArr[NET_ARGS]) state.input.net = cartArr[NET_ARGS];
        const extras = hasExtras(JSON.parse(captured.json));
        const okAnswer = Number(res.statusCode || 200) < 300 && !(isObj(answer) && answer.ok === false);
        const cls = state.cls === 'placement' ? 'placement' : (okAnswer ? (quote ? 'quote' : 'replay') : 'refusal');
        const r = compareRequest(state.input);
        log('pricing_mode_compare', JSON.stringify({ rid: typeof restaurantId === 'string' ? restaurantId.slice(0, 64) : null, endpoint, class: cls, extras,
          recipe: cls === 'placement' && state.recipeStored === true && r.outcome === 'equal', order_id: orderId, outcome: r.outcome, ...(r.path ? { path: r.path } : {}) }));
      } catch (_) { /* the shadow never affects the request */ }
    };
    for (const m of ['json', 'send', 'end']) {
      if (typeof res[m] !== 'function') continue;
      const orig = res[m];
      res[m] = function shadowed(...args) { emit(m === 'json' ? args[0] : undefined); return orig.apply(this, args); };
    }
    const rec = {
      set(more) { try { if (isObj(more)) for (const k of ['fulfillmentMs', 'gates']) if (k in more) state.input[k] = more[k]; if (isObj(more) && more.recipeStored === true) state.recipeStored = true; } catch (_) { /* never */ } },
      mark(cls) { if (cls === 'placement') state.cls = cls; },
    };
    RECORDERS.set(res, rec);
    return rec;
  } catch (_) { return NOOP; }
}
const of = (res) => (res && typeof res === 'object' && RECORDERS.get(res)) || NOOP;

module.exports = { MAX_COMPARED_LINES, begin, of, captureAt, noteSummaryRedemption, noteLedgerRedemption, noteNetArgs, compareRequest, pricedResultOf, newTablesOf, newWeekendPolicy, firstDiff, captureBody, ownCopy };
