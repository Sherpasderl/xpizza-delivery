'use strict';
// B5 pricing pair as data — THE VERDICT over two captures of test/b5-pricing-pair.capture.js (heavy slot; not CI).
//   node test/b5-pricing-pair.compare.js <base.json> <tip.json>
// base.json: the BASE handlers, state today. tip.json: this tip, states today, today_again, populated, migrated, rolled_back.
//  1. NO-OP: in EVERY state the tip's responses, stored orders / attempts / ledger lines and the PUBLIC MENU BODY equal the base's
//     on every leaf outside the literal volatile table (test/b5-pricing-pair.volatile.json — exact paths with reasons; PLAN r4 §1).
//     `--propose` (after the two files) prints what the table and the must-compare list still lack, and exits.
//  2. SHADOW: one event per priced request, of the right class; `migrated` is equal everywhere; `today` names the missing pair;
//     `populated` / `rolled_back` are equal except where the legacy version states no weekend policy (a weekday order).
//  3. LATENCY: the tip's p95 per endpoint against the base's (advisor 12-07: report it; above 5 ms ⇒ stop and report).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const [baseFile, tipFile] = process.argv.slice(2);
assert.ok(baseFile && tipFile, 'usage: b5-pricing-pair.compare.js <base.json> <tip.json>');
const base = JSON.parse(fs.readFileSync(baseFile, 'utf8'));
const tip = JSON.parse(fs.readFileSync(tipFile, 'utf8'));
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const TIP_STATES = ['today', 'today_again', 'populated', 'migrated', 'rolled_back'];

function leaves(v, p = '', out = new Map()) {
  if (v && typeof v === 'object') { const ks = Object.keys(v); if (!ks.length) out.set(p, Array.isArray(v) ? '[]' : '{}'); for (const k of ks) leaves(v[k], `${p}/${k}`, out); }
  else out.set(p, JSON.stringify(v));
  return out;
}
// array positions and the ids this harness mints per cell (an order id used as a database key) are folded; nothing else is
const shape = (p) => p.replace(/\/\d+(?=\/|$)/g, '/#').replace(/\/(rsv_)?(b5_[a-z_]+_\d+|sdk_\d{6}-\d{6}-[0-9A-Z]{8})(_\d+)?(?=\/|$)/g, '/<id>');
const TIP_ONLY = /(^|\/)(shadow|ms)(\/|$)/;   // the shadow's events and the duration: what the tip adds to a capture, judged in parts 2 and 3
// PLAN r4 §1 [ruled]: volatility is a LITERAL table of exact leaf paths, each with its reason — never learned, never a name
// expression. MUST_COMPARE names every money / binding leaf by exact path. Both live in test/b5-pricing-pair.volatile.json.
const TABLE = JSON.parse(fs.readFileSync(path.join(__dirname, 'b5-pricing-pair.volatile.json'), 'utf8'));
const VOLATILE = new Map(TABLE.volatile.map((e) => [e.path, e.reason])); const MUST_COMPARE = new Set(TABLE.must_compare);
assert.ok(TABLE.volatile.every((e) => typeof e.path === 'string' && e.path.startsWith('/') && typeof e.reason === 'string' && e.reason.length >= 12) && VOLATILE.size === TABLE.volatile.length, 'the volatile table: exact paths, each once, each with its reason');
// a leaf whose NAME says money, quantity, key, fingerprint or decision must be classified: in MUST_COMPARE, never silently outside both lists
const BINDING_NAME = /cents|total|price|amount|charged|subtotal|tax|discount|cost|balance|reserved|delta|qty|count|key|fingerprint|^fp$|^k$|^c$|status|state|error|blocked|comped|redeemed|description|name$|items_text|lifetime_ms|net|model|type$/i;

assert.ok(base.states && base.states.today, 'premise: the base capture has state today');
for (const st of TIP_STATES) assert.ok(tip.states && tip.states[st], `premise: the tip capture has state ${st}`);
assert.notStrictEqual(base.fn, tip.fn, 'premise: the two captures ran different handler trees');

// ── 1. NO-OP ──
const cellShape = (k) => shape(k.replace(/^\/[^/]+/, ''));
const a = leaves(tip.states.today.cells); const b = leaves(tip.states.today_again.cells);
const keysOf = (m) => [...m.keys()].filter((k) => !TIP_ONLY.test(k)).sort();
assert.deepStrictEqual(keysOf(a).map(shape), keysOf(b).map(shape), '🔴 DIFF-SAME-LEAVES: two captures of the same state have the same leaves');
const ka = keysOf(a); const kb = keysOf(b);
const differing = new Set(ka.filter((k, i) => a.get(k) !== b.get(kb[i])).map(cellShape));
const allShapes = new Set(ka.map(cellShape));
const unexpected = [...differing].filter((p) => !VOLATILE.has(p)).sort();
const stale = [...VOLATILE.keys()].filter((p) => !differing.has(p)).sort();
const bound = [...VOLATILE.keys()].filter((p) => MUST_COMPARE.has(p) || BINDING_NAME.test(p.split('/').pop())).sort();
// (the public-menu cell is the endpoint's whole answer: every leaf of it is compared unless the table names it, so it needs no list)
const unclassified = [...allShapes].filter((p) => !p.startsWith('/endpoint/') && BINDING_NAME.test(p.split('/').pop()) && !MUST_COMPARE.has(p) && !VOLATILE.has(p)).sort();
const absent = [...MUST_COMPARE].filter((p) => !allShapes.has(p)).sort();
if (process.argv.includes('--propose')) { console.log(JSON.stringify({ differing_not_in_table: unexpected, table_entries_that_did_not_differ: stale, binding_leaves_unclassified: unclassified, must_compare_absent: absent }, null, 1)); process.exit(0); }
assert.deepStrictEqual(unexpected, [], '🔴 DIFF-NONDETERMINISM (a): a leaf differs between two captures of one state and is not in the volatile table — the cause is found and fixed, it is never absorbed');
assert.deepStrictEqual(stale, [], '🔴 DIFF-STALE-ENTRY (b): a volatile-table entry did not differ between the two captures');
assert.deepStrictEqual(bound, [], '🔴 DIFF-MONEY-IN-TABLE (c): a money / binding leaf is in the volatile table');
assert.deepStrictEqual(unclassified, [], '🔴 DIFF-UNCLASSIFIED: a money / binding-named leaf is in neither list');
assert.deepStrictEqual(absent, [], '🔴 DIFF-MUST-COMPARE-PRESENT: a must-compare leaf occurs in no cell');
for (const need of ['/order/payment_fingerprint', '/wallet/reservations/<id>/fp', '/wallet/reservations/<id>/order_fingerprint', '/quote_token_fields/cart_fingerprint', '/quote_token_fields/net_total_cents', '/quote_token_fields/lifetime_ms', '/alloc/lines/#/line_gross_cents', '/alloc/lines/#/comped'])
  assert.ok(MUST_COMPARE.has(need), `🔴 DIFF-MUST-COMPARE: ${need} is compared (the three fingerprints, the token's bound fields, the ledger lines)`);
const volatile = new Set(VOLATILE.keys());
ok(`volatility is the literal table (${VOLATILE.size} exact paths, each differed); ${MUST_COMPARE.size} money / binding leaves are compared, none is in the table, none is unclassified`);

const strip = (cells) => { const out = {}; for (const [cell, v] of Object.entries(cells)) { const kept = {}; for (const [p, val] of leaves(v)) if (!TIP_ONLY.test(p) && !volatile.has(shape(p))) kept[p] = val; out[cell] = kept; } return out; };
const B = strip(base.states.today.cells);
const cellNames = Object.keys(B); const orderCells = cellNames.filter((c) => !/public menu|quoteOrder|quoteRedemption/.test(c));
const statusOf = (v) => (v.res ? v.res.status : v.status);
const succeeded = cellNames.filter((c) => statusOf(base.states.today.cells[c]) === 200).length; const refused = cellNames.filter((c) => statusOf(base.states.today.cells[c]) >= 400).length;
assert.ok(cellNames.length >= 40 && succeeded >= 24 && refused >= 4, `premise: a real matrix with successes AND refusals (${cellNames.length} cells, ${succeeded} ok, ${refused} refused)`);
for (const rid of ['x_pizza', 'la_musa']) {
  const cells = base.states.today.cells;
  const allocs = orderCells.filter((c) => c.startsWith(rid) && cells[c].alloc).map((c) => JSON.stringify(cells[c].alloc));
  assert.ok(allocs.length >= 2, `premise ${rid}: stored ledger lines are in the capture (${allocs.length})`);
  assert.ok(cells[`${rid} | reward | cash`] && statusOf(cells[`${rid} | reward | cash`]) === 200, `premise ${rid}: a redeemed order was placed`);
  assert.ok(cells[`${rid} | plain | cash`].order && cells[`${rid} | plain | cash`].order.summary_lines, `premise ${rid}: an order WITHOUT a redemption stores its reward stamp too`);
  assert.ok(cells[`${rid} | public menu`] && cells[`${rid} | public menu`].endpoint, `premise ${rid}: the public-menu ENDPOINT's answer is in the capture`);
}
{ const wk = base.states.today.cells['x_pizza | weekend-only scheduled weekday | cash']; assert.ok(wk && wk.res.status === 400 && wk.res.json.error === 'weekend_only', 'premise: a weekend-only dish scheduled for a weekday is refused weekend_only today');
  assert.strictEqual(statusOf(base.states.today.cells['x_pizza | weekend-only scheduled weekend | cash']), 200, 'premise: …and accepted for a weekend day'); }
for (const st of ['today', 'populated', 'migrated', 'rolled_back']) {
  const T = strip(tip.states[st].cells);
  assert.deepStrictEqual(Object.keys(T).sort(), Object.keys(B).sort(), `${st}: the same cells`);
  for (const rid of ['x_pizza', 'la_musa']) assert.deepStrictEqual(T[`${rid} | public menu`], B[`${rid} | public menu`], `🔴 DIFF-PUBLIC-MENU ${st} ${rid}: the public menu body differs from the base — STOP AND REPORT (advisor 12-07), do not adapt this cell`);
  for (const cell of Object.keys(B)) assert.deepStrictEqual(T[cell], B[cell], `🔴 DIFF-NOOP ${st} | ${cell}: the tip's response / stored order / attempt / ledger lines differ from the base`);
  ok(`${st}: ${cellNames.length} cells byte-identical to the base handlers on every non-volatile leaf — responses, stored orders (reward stamp included), attempts, ledger lines, the public menu body`);
}

// ── the state each run was really in ──
const MODE = { x_pizza: 'name', la_musa: 'id' }; const MODEL = { x_pizza: 'count_once', la_musa: 'qty' };
for (const rid of ['x_pizza', 'la_musa']) {
  const legacy = { key_mode: MODE[rid], extras_model: null, weekend_policy: null };
  const M = (st) => tip.states[st].meta[rid];
  for (const st of ['today', 'populated', 'rolled_back']) assert.deepStrictEqual([M(st).record, M(st).snapshot, M(st).mirror, M(st).active_is_first], [legacy, legacy, legacy, true], `🔴 DIFF-META ${st} ${rid}: the active version, snapshot and mirror are the legacy ones`);
  assert.deepStrictEqual([M('today').profile.pricing_extras_model, M('populated').profile.pricing_extras_model, M('rolled_back').profile.pricing_extras_model], [null, MODEL[rid], MODEL[rid]], `🔴 DIFF-META ${rid}: the profile's model per state`);
  const mg = M('migrated');
  for (const c of ['record', 'snapshot', 'mirror']) { assert.deepStrictEqual([mg[c].key_mode, mg[c].extras_model, mg[c].weekend_policy && mg[c].weekend_policy.authored], [MODE[rid], MODEL[rid], true], `🔴 DIFF-META migrated ${rid}: the ${c} carries the pair and an authored policy`);
    assert.strictEqual(mg[c].weekend_policy.keys, mg.record.weekend_policy.keys, `🔴 DIFF-META migrated ${rid}: the ${c}'s policy has the record's keys`); }
  assert.deepStrictEqual([mg.active_is_first, mg.versions, M('rolled_back').versions], [false, 2, 2], `premise ${rid}: migrated serves its second version; rolled_back published twice`);
}
assert.ok(tip.states.migrated.meta.x_pizza.record.weekend_policy.keys > 0 && tip.states.migrated.meta.la_musa.record.weekend_policy.keys === 0, '🔴 DIFF-META: X. Pizza\'s policy has keys; La Musa\'s is authored and empty');
ok('today / populated / rolled_back serve the legacy version; migrated carries the pair and the authored policy on the record, snapshot and mirror');

// ── 2. SHADOW ──
for (const c of Object.keys(base.states.today.cells)) { const v = base.states.today.cells[c]; assert.deepStrictEqual([(v.res || v).shadow || [], (v.again || {}).shadow || []], [[], []], `premise: the base logs no comparison (${c})`); }
const UNSTATED = 'weekend.refused:undefined>string';
const counts = {};
for (const st of ['today', 'populated', 'migrated', 'rolled_back']) {
  counts[st] = { equal: 0, mismatch: 0, placement: 0, quote: 0, refusal: 0, replay: 0 };
  for (const [cell, v] of Object.entries(tip.states[st].cells)) {
    if (/public menu/.test(cell)) continue;
    const rid = cell.split(' | ')[0]; const isQuote = /quoteOrder|quoteRedemption/.test(cell);
    const judge = (res, expectReplay) => {
      const ev = res.shadow || []; const okAnswer = res.status < 300 && !(res.json && res.json.ok === false);
      assert.ok(ev.length <= 1, `🔴 DIFF-ONE-EVENT ${st} | ${cell}: at most one comparison per request (${ev.length})`);
      if (okAnswer) assert.strictEqual(ev.length, 1, `🔴 DIFF-ONE-EVENT ${st} | ${cell}: a priced request that succeeded logged exactly one comparison`);
      for (const e of ev) {
        const want = !okAnswer ? 'refusal' : isQuote ? 'quote' : expectReplay ? 'replay' : 'placement';
        assert.strictEqual(e.class, want, `🔴 DIFF-CLASS ${st} | ${cell}: ${JSON.stringify(e)}`);
        assert.strictEqual(e.rid, rid, `🔴 DIFF-EVENT-RID ${st} | ${cell}`);
        assert.ok(e.outcome === 'equal' || e.outcome === 'mismatch', `🔴 DIFF-NO-FAILED ${st} | ${cell}: a comparison failed or was skipped (${JSON.stringify(e)})`);
        if (st === 'today') assert.deepStrictEqual([e.outcome, e.path], ['mismatch', 'pair.missing.no_pair'], `🔴 DIFF-SHADOW-TODAY ${cell}: with no pair anywhere the comparison names it (${JSON.stringify(e)})`);
        if (st === 'migrated') assert.strictEqual(e.outcome, 'equal', `🔴 DIFF-SHADOW-MIGRATED ${cell}: after the migration publication every comparison is equal (${JSON.stringify(e)})`);
        if (st === 'populated' || st === 'rolled_back') assert.ok(e.outcome === 'equal' || (rid === 'la_musa' && !isQuote && e.path === UNSTATED), `🔴 DIFF-SHADOW-${st.toUpperCase()} ${cell}: equal, or — only where the legacy version states no weekend policy — a weekday order (${JSON.stringify(e)})`);
        if (/\| extras \|/.test(cell) || /old form/.test(cell)) assert.strictEqual(e.extras, true, `🔴 DIFF-EVENT-EXTRAS ${st} | ${cell}`);
        if (/\| plain \|/.test(cell)) assert.strictEqual(e.extras, false, `🔴 DIFF-EVENT-EXTRAS ${st} | ${cell}`);
        if (/\| reward \| (cash|online)$/.test(cell) && want === 'placement') assert.strictEqual(e.recipe, e.outcome === 'equal', `🔴 DIFF-EVENT-RECIPE ${st} | ${cell}: a member's placement stored a recipe`);
        if (want !== 'placement') assert.strictEqual(e.recipe, false, `🔴 DIFF-EVENT-RECIPE ${st} | ${cell}: only a placement is a recipe placement`);
        counts[st][e.outcome] += 1; counts[st][e.class] += 1;
      }
    };
    judge(v.res || v, false);
    if (v.again) { assert.strictEqual(v.again.status, 200, `premise ${st} | ${cell}: the repeated order is answered 200`); judge(v.again, true); }
  }
  assert.ok(counts[st].placement >= 20 && counts[st].quote >= 8 && counts[st].refusal >= 4 && counts[st].replay >= 2, `🔴 DIFF-CLASSES ${st}: every class occurs (${JSON.stringify(counts[st])})`);
}
assert.ok(counts.populated.equal > 0 && counts.rolled_back.equal > 0 && counts.migrated.mismatch === 0 && counts.today.equal === 0, `🔴 DIFF-SHADOW-COUNTS ${JSON.stringify(counts)}`);
ok(`the shadow: one event per priced request with the right class (placement / quote / refusal / replay); today names the missing pair; migrated is equal everywhere (${counts.migrated.equal} comparisons); populated / rolled_back differ only where the legacy version states no weekend policy`);

// ── 3. LATENCY ──
const p = (xs, q) => { const s = [...xs].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : NaN; };
const msOf = (cells) => Object.entries(cells).filter(([c]) => !/public menu/.test(c)).map(([, v]) => (v.res || v).ms).filter(Number.isFinite);
const bm = msOf(base.states.today.cells); const tm = msOf(tip.states.migrated.cells);
assert.ok(bm.length >= 40 && tm.length >= 40, 'premise: durations were captured');
const d95 = p(tm, 0.95) - p(bm, 0.95); const d50 = p(tm, 0.5) - p(bm, 0.5);
console.log(`  latency (whole request, ${bm.length} base / ${tm.length} tip samples): p50 ${p(bm, 0.5).toFixed(1)} → ${p(tm, 0.5).toFixed(1)} ms (Δ ${d50.toFixed(1)}), p95 ${p(bm, 0.95).toFixed(1)} → ${p(tm, 0.95).toFixed(1)} ms (Δ ${d95.toFixed(1)})`);
assert.ok(d95 <= 5, `🔴 DIFF-LATENCY: the p95 delta is ${d95.toFixed(1)} ms (> 5 ms) — STOP AND REPORT (advisor 12-07)`);
ok(`latency: the tip's p95 is within 5 ms of the base's (Δ p95 ${d95.toFixed(1)} ms, Δ p50 ${d50.toFixed(1)} ms)`);

console.log(`\nb5-pricing-pair compare: OK (${n})`);
