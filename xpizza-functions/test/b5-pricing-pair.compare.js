'use strict';
// B5 COMMIT B (no code default) — THE VERDICT over two captures of test/b5-pricing-pair.capture.js (heavy slot; not CI).
//   node test/b5-pricing-pair.compare.js <base.json> <tip.json>
// The data of every state is built by commit A's REAL tools (KM_DATA_FN) — what production holds when B is deployed.
// base.json: commit A's handlers — states migrated, migrated_tip, rolled_paired, today, migrated@<outage> ×3.
// tip.json: commit B's handlers — migrated, migrated_again, migrated_tip, rolled_paired, drift, today, populated, rolled_back,
//           migrated@<outage> ×3, today@<outage> ×3.   B5_VOLATILE_FILE overrides the table's path (the self-test plants one).
//  1. EQUAL: wherever the active version carries its pair, B's responses, stored orders / attempts / ledger lines / card records,
//     the PUBLIC MENU BODY and the number of writes and charge calls equal A's on every leaf outside the literal volatile table.
//     A's handlers on a version B published, and after B's rollback to a paired version, answer as on A's own.
//  2. OUTAGES on migrated data: B equals A; the weekend restriction is never open.
//  3. NO PAIR (today, populated, rolled_back): each endpoint answers its row (PLAN r4 §9, addendum A5) and NOTHING is written
//     or charged.
//  4. B logs no pricing comparison.   5. LATENCY: B's p95 against A's on migrated (above 5 ms ⇒ stop and report).
// (The commit-A verdict — B5's no-op against the pre-B5 base — lives in the commit-A revision of this file.)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const [baseFile, tipFile] = process.argv.slice(2);
assert.ok(baseFile && tipFile, 'usage: b5-pricing-pair.compare.js <base.json> <tip.json>');
const base = JSON.parse(fs.readFileSync(baseFile, 'utf8'));
const tip = JSON.parse(fs.readFileSync(tipFile, 'utf8'));
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const RIDS = ['x_pizza', 'la_musa'];
const RESOLVING = ['migrated', 'migrated_tip', 'rolled_paired', 'drift'];   // the active version carries its pair: B must equal A
const UNPAIRED = ['today', 'populated', 'rolled_back'];                     // it does not: B prices nothing
const BASE_STATES = ['migrated', 'migrated_tip', 'rolled_paired', 'today'];
// an OUTAGE state is `<data state>@<health>`: the weekend matrix alone, on a process that priced nothing before, with a planted outage
const HEALTHS = ['gate_fail', 'fs_down', 'pointer_fail'];
const dataOf = (st) => st.split('@')[0]; const healthOf = (st) => st.split('@')[1] || null;
const PAIRED = new Set([...RESOLVING, 'migrated_again']);   // the data states whose ACTIVE version is the migration publication
const prices = (who, st) => who === 'base' || PAIRED.has(dataOf(st));   // commit A prices every state; commit B only a paired version

function leaves(v, p = '', out = new Map()) {
  if (v && typeof v === 'object') { const ks = Object.keys(v); if (!ks.length) out.set(p, Array.isArray(v) ? '[]' : '{}'); for (const k of ks) leaves(v[k], `${p}/${k}`, out); }
  else out.set(p, JSON.stringify(v));
  return out;
}
// array positions and the ids this harness mints per cell (an order id used as a database key) are folded; nothing else is
// (an in-app card operation is keyed `<order id>:L1:auth:1`, an attempt by the attempt id this harness sends)
const shape = (p) => p.replace(/\/\d+(?=\/|$)/g, '/#').replace(/\/(rsv_)?(b5_[a-z_]+_\d+|sdk_\d{6}-\d{6}-[0-9A-Z]{8})(_\d+)?(?=\/|:|$)/g, '/<id>').replace(/\/att_b5pair_\d{10}(?=\/|$)/g, '/<att>');
// what a capture holds BESIDE the compared answer — the shadow's events and the request's duration (parts 2 and 3) — by EXACT
// position in a cell, never by a name anywhere in a path (r4 §1)
const BESIDE = ['/res/shadow', '/res/ms', '/again/shadow', '/again/ms', '/shadow', '/ms'];
const besideCell = (p) => BESIDE.some((x) => p === x || p.startsWith(`${x}/`));
const TIP_ONLY = { test: (p) => besideCell(p) || besideCell(p.replace(/^\/[^/]+/, '')) };   // a path inside a cell, or one that still leads with its cell name
// PLAN r4 §1 [ruled]: volatility is a LITERAL table of exact leaf paths, each with its reason — never learned, never a name
// expression. MUST_COMPARE names every money / binding leaf by exact path. Both live in test/b5-pricing-pair.volatile.json.
const TABLE = JSON.parse(fs.readFileSync(process.env.B5_VOLATILE_FILE || path.join(__dirname, 'b5-pricing-pair.volatile.json'), 'utf8'));
const VOLATILE = new Map(TABLE.volatile.map((e) => [e.path, e.reason])); const MUST_COMPARE = new Set(TABLE.must_compare);
assert.ok(TABLE.volatile.every((e) => typeof e.path === 'string' && e.path.startsWith('/') && typeof e.reason === 'string' && e.reason.length >= 12) && VOLATILE.size === TABLE.volatile.length, 'the volatile table: exact paths, each once, each with its reason');
// a leaf whose NAME says money, quantity, key, fingerprint or decision must be classified: in MUST_COMPARE, never silently outside both lists
// The name rule is never loosened. A leaf it catches that is NOT money is excepted by its EXACT PATH, with its reason (advisor 12-07):
const NAME_EXCEPTIONS = new Map([['/order/charged_at', 'the TIME the charge was recorded — a timestamp; the amount charged is /order/total_cents and /charged/#/…, both compared']]);
const BINDING_NAME = /cents|total|price|amount|charged|subtotal|tax|discount|cost|balance|reserved|delta|qty|count|key|fingerprint|^fp$|^k$|^c$|status|state|error|blocked|comped|redeemed|description|name$|items_text|lifetime_ms|net|model|type$|fee|commission|payout|tip|refund|liability|points|paid|lempira/i;

for (const st of [...BASE_STATES, ...HEALTHS.map((h) => `migrated@${h}`)]) assert.ok(base.states && base.states[st], `premise: the base capture has state ${st}`);
for (const cap of [base, tip]) for (const [st, v] of Object.entries(cap.states)) assert.strictEqual(v.meta && v.meta.random, 'real outside the seed publish', `premise ${st}: the capture ran its requests on the real random source`);
for (const cap of [base, tip]) for (const [st, v] of Object.entries(cap.states)) assert.strictEqual(v.meta && v.meta.clock, 'real outside a now-on-a-day request', `premise ${st}: the capture's clock was moved for single requests only and checked real after each`);
for (const st of [...RESOLVING, 'migrated_again', ...UNPAIRED, ...HEALTHS.flatMap((h) => [`today@${h}`, `migrated@${h}`])]) assert.ok(tip.states && tip.states[st], `premise: the tip capture has state ${st}`);
assert.notStrictEqual(base.fn, tip.fn, 'premise: the two captures ran different handler trees');

// ── 1. NO-OP ──
const cellShape = (k) => shape(k.replace(/^\/[^/]+/, ''));
const a = leaves(tip.states.migrated.cells); const b = leaves(tip.states.migrated_again.cells);
const keysOf = (m) => [...m.keys()].filter((k) => !TIP_ONLY.test(k)).sort();
assert.deepStrictEqual(keysOf(a).map(shape), keysOf(b).map(shape), '🔴 DIFF-SAME-LEAVES: two captures of the same state have the same leaves');
const ka = keysOf(a); const kb = keysOf(b);
const differing = new Set(ka.filter((k, i) => a.get(k) !== b.get(kb[i])).map(cellShape));
const allShapes = new Set(ka.map(cellShape));
const unexpected = [...differing].filter((p) => !VOLATILE.has(p)).sort();
const stale = [...VOLATILE.keys()].filter((p) => !differing.has(p)).sort();
const bound = [...VOLATILE.keys()].filter((p) => MUST_COMPARE.has(p) || (BINDING_NAME.test(p.split('/').pop()) && !NAME_EXCEPTIONS.has(p))).sort();
assert.deepStrictEqual([...NAME_EXCEPTIONS.keys()].filter((p) => !VOLATILE.has(p) || MUST_COMPARE.has(p)), [], 'a name exception is an exact path that IS in the volatile table (never a must-compare leaf)');
// (the public-menu cell is the endpoint's whole answer: every leaf of it is compared unless the table names it)
const unclassified = [...allShapes].filter((p) => !p.startsWith('/endpoint/') && BINDING_NAME.test(p.split('/').pop()) && !MUST_COMPARE.has(p) && !VOLATILE.has(p)).sort();
const absent = [...MUST_COMPARE].filter((p) => !allShapes.has(p)).sort();
if (process.argv.includes('--propose')) { console.log(JSON.stringify({ differing_not_in_table: unexpected, table_entries_that_did_not_differ: stale, binding_leaves_unclassified: unclassified, must_compare_absent: absent }, null, 1)); process.exit(0); }
assert.deepStrictEqual(unexpected, [], '🔴 DIFF-NONDETERMINISM (a): a leaf differs between two captures of one state and is not in the volatile table — the cause is found and fixed, it is never absorbed');
assert.deepStrictEqual(stale, [], '🔴 DIFF-STALE-ENTRY (b): a volatile-table entry did not differ between the two captures');
assert.deepStrictEqual(bound, [], '🔴 DIFF-MONEY-IN-TABLE (c): a money / binding leaf is in the volatile table');
assert.deepStrictEqual(unclassified, [], '🔴 DIFF-UNCLASSIFIED: a money / binding-named leaf is in neither list');
assert.deepStrictEqual(absent, [], '🔴 DIFF-MUST-COMPARE-PRESENT: a must-compare leaf occurs in no cell');
for (const need of ['/order/payment_fingerprint', '/order/charge_inputs_fp', '/endpoint/menu/dishes/#/dish_id', '/sdk/fulfillment_total_cents', '/wallet/reservations/<id>/fp', '/wallet/reservations/<id>/order_fingerprint', '/quote_token_fields/cart_fingerprint', '/quote_token_fields/net_total_cents', '/quote_token_fields/lifetime_ms', '/alloc/lines/#/line_gross_cents', '/alloc/lines/#/comped'])
  assert.ok(MUST_COMPARE.has(need), `🔴 DIFF-MUST-COMPARE: ${need} is compared (the fingerprints, the identity ids, the token's bound fields, the ledger lines, the in-app card record)`);
const volatile = new Set(VOLATILE.keys());
ok(`volatility is the literal table (${VOLATILE.size} exact paths, each differed); ${MUST_COMPARE.size} money / binding leaves are compared, none is in the table, none is unclassified`);

// FIRST, the version each order was really PRICED from: the state's ACTIVE version, in every state of both captures (a stale
// in-process cache would stamp another state's version — the 12-07 finding). A tree that prices nothing in a state stores nothing.
for (const [who, cap] of [['base', base], ['tip', tip]]) for (const [st, S] of Object.entries(cap.states)) for (const rid of RIDS) {
  const want = S.meta[rid].active_version; assert.ok(/^<[a-z_]+:v[123]>$/.test(want), `premise ${who} ${st} ${rid}: the active version is one this state published (${want})`);
  assert.strictEqual(want, PAIRED.has(dataOf(st)) ? `<${rid}:v2>` : `<${rid}:v1>`, `🔴 DIFF-PRICED-FROM-ACTIVE ${who} ${st} ${rid}: the active version`);
  const stamped = Object.entries(S.cells).filter(([c, v]) => c.startsWith(`${rid} |`) && v.order && v.order.menu_version_id !== undefined);
  if (!healthOf(st) && prices(who, st)) assert.ok(stamped.length >= 5, `premise ${who} ${st} ${rid}: orders carry the version that priced them (${stamped.length})`);
  for (const [c, v] of stamped) assert.strictEqual(v.order.menu_version_id, want, `🔴 DIFF-PRICED-FROM-ACTIVE ${who} ${st} | ${c}: the order was priced from ${v.order.menu_version_id}, the state's active version is ${want}`);
}
ok('every stored order, in every state of both captures, was priced from that state\'s active version');
const VERSION_LEAVES = new Set(['/order/menu_version_id', '/order/items/#/menu_version_id', '/order/factura_items/#/menu_version_id']);
const strip = (S) => { const out = {}; const act = new Set(RIDS.map((r) => JSON.stringify(S.meta[r].active_version)));
  for (const [cell, v] of Object.entries(S.cells)) { const kept = {}; for (const [p, val] of leaves(v)) if (!TIP_ONLY.test(p) && !volatile.has(shape(p))) kept[p] = VERSION_LEAVES.has(shape(p)) && act.has(val) ? '"<active>"' : val; out[cell] = kept; } return out; };
// THE REFERENCE: commit A's handlers on the migrated data (what production serves the moment before B is deployed)
const A = base.states.migrated.cells; const B = strip(base.states.migrated);
const cellNames = Object.keys(B); const orderCells = cellNames.filter((c) => !/public menu|quoteOrder|quoteRedemption/.test(c));
const statusOf = (v) => (v.res ? v.res.status : v.status);
const succeeded = cellNames.filter((c) => statusOf(A[c]) === 200).length; const refused = cellNames.filter((c) => statusOf(A[c]) >= 400).length;
assert.ok(cellNames.length >= 40 && succeeded >= 24 && refused >= 4, `premise: a real matrix with successes AND refusals (${cellNames.length} cells, ${succeeded} ok, ${refused} refused)`);
for (const rid of RIDS) {
  const allocs = orderCells.filter((c) => c.startsWith(rid) && A[c].alloc).map((c) => JSON.stringify(A[c].alloc));
  assert.ok(allocs.length >= 2, `premise ${rid}: stored ledger lines are in the capture (${allocs.length})`);
  assert.ok(A[`${rid} | reward | cash`] && statusOf(A[`${rid} | reward | cash`]) === 200, `premise ${rid}: a redeemed order was placed`);
  assert.ok(A[`${rid} | public menu`] && A[`${rid} | public menu`].status === 200 && A[`${rid} | public menu`].endpoint, `premise ${rid}: the public-menu ENDPOINT's answer is in the capture`);
  const linesOf = (c) => (A[c] && A[c].alloc && Array.isArray(A[c].alloc.lines) ? A[c].alloc.lines : []);
  assert.ok(linesOf(`${rid} | plain | cash`).length >= 1 && linesOf(`${rid} | plain | cash`).every((l) => l.comped !== true && Number.isSafeInteger(l.line_gross_cents) && l.line_gross_cents > 0), `premise ${rid}: a plain order stores its paid ledger lines`);
  assert.ok(linesOf(`${rid} | reward | cash`).some((l) => l.comped === true && l.line_gross_cents === 0) && linesOf(`${rid} | reward | cash`).some((l) => l.comped !== true), `premise ${rid}: a redeemed order stores its paid lines AND its comped line`);
  for (const tag of ['approved', 'declined']) { const hits = orderCells.filter((c) => c.startsWith(rid) && c.includes('sdk') && c.includes(tag) && A[c].sdk);
    assert.ok(hits.length >= 1, `premise ${rid}: an SDK ${tag} cell holds its payment_sdk record`);
    for (const c of hits) { const r = A[c].sdk; assert.ok(Number.isSafeInteger(r.fulfillment_total_cents) && r.fulfillment_total_cents > 0 && r.ledger && Array.isArray(r.ledger.lines) && r.ledger.lines.length >= 1, `premise ${rid} | ${c}: the SDK record carries its amount and its frozen allocation`); } }
}
{ const wk = A['x_pizza | weekend-only scheduled weekday | online'];
  assert.ok(wk && wk.res.status === 400 && wk.res.json.error === 'weekend_only', 'premise: a weekend-only dish scheduled for a weekday is refused weekend_only');
  assert.strictEqual(statusOf(A['x_pizza | weekend-only scheduled weekend | online']), 200, 'premise: …and accepted for a weekend day'); }

// ── 1. EQUAL WHERE THE VERSION CARRIES ITS PAIR ──
// base: A's handlers on a version B PUBLISHED (migrated_tip) and after B's ROLLBACK to a paired version (rolled_paired) answer as on
// A's own migration version — B's publications are what A's were, and A stays a safe code-rollback target.
for (const st of ['migrated_tip', 'rolled_paired']) { const X = strip(base.states[st]);
  assert.deepStrictEqual(Object.keys(X).sort(), cellNames.slice().sort(), `base ${st}: the same cells`);
  for (const cell of cellNames) assert.deepStrictEqual(X[cell], B[cell], `🔴 DIFF-BASE-ON-TIP-DATA ${st} | ${cell}: commit A's handlers answer differently on data commit B wrote — a rollback of the code would not be safe`);
  ok(`commit A's handlers on ${st === 'migrated_tip' ? 'a version commit B published' : 'a paired version commit B rolled back to'}: ${cellNames.length} cells byte-identical to their answers on A's own migration version`); }
for (const st of RESOLVING) {
  const T = strip(tip.states[st]);
  assert.deepStrictEqual(Object.keys(T).sort(), cellNames.slice().sort(), `${st}: the same cells`);
  for (const rid of RIDS) assert.deepStrictEqual(T[`${rid} | public menu`], B[`${rid} | public menu`], `🔴 DIFF-PUBLIC-MENU ${st} ${rid}: the public menu body differs from commit A's — STOP AND REPORT, do not adapt this cell`);
  for (const cell of cellNames) assert.deepStrictEqual(T[cell], B[cell], `🔴 DIFF-NOOP ${st} | ${cell}: commit B's response / stored order / attempt / ledger lines / card record differ from commit A's`);
  assert.deepStrictEqual(tip.states[st].meta.writes, base.states.migrated.meta.writes, `🔴 DIFF-WRITES ${st}: commit B wrote a different number of orders / attempts / ledger rows / card records, or made a different number of charge calls`);
  ok(`${st}: ${cellNames.length} cells byte-identical to commit A on every non-volatile leaf — responses, stored orders, attempts, ledger lines, the card record, the public menu body; the same writes and charge calls`);
}
{ const w = base.states.migrated.meta.writes; assert.ok(w && w.orders >= 20 && w.payment_attempts >= 4 && w.ledger_alloc >= 4 && w.payment_sdk >= 2 && w.hosted_charges >= 4 && w.psp_calls >= 2, `premise: the write counters count (a priced state wrote ${JSON.stringify(w)})`); }

// ── 2. THE OUTAGE MATRIX on migrated data: commit B equals commit A; the weekend restriction is never open ──
for (const h of HEALTHS) {
  const bst = base.states[`migrated@${h}`]; const BH = strip(bst); const names = Object.keys(BH); const tst = tip.states[`migrated@${h}`];
  assert.ok(names.length >= 28 && names.every((k) => / (scheduled|now on a) (weekday|weekend) \| (cash|online)$/.test(k)), `premise ${h}: the outage state holds the weekend matrix alone (${names.length} cells)`);
  for (const [who, S] of [['base', bst], ['tip', tst]]) {
    const hm = S.meta.health; assert.ok(hm && hm.fault === h && hm.failed_reads >= 1, `premise ${who} migrated@${h}: the planted outage was hit by the handlers (${JSON.stringify(hm)})`);
    if (h === 'gate_fail') assert.ok((hm.warned.menu_gates_read_failed || 0) >= 1, `premise ${who} migrated@${h}: the gate reader saw its read fail`);
    for (const [cell, v] of Object.entries(S.cells)) if (/weekend-only (scheduled|now on a) weekday \| online$/.test(cell)) assert.ok(statusOf(v) >= 400, `🔴 DIFF-OUTAGE-OPEN ${who} migrated@${h} | ${cell}: a weekend-only dish was accepted for a weekday during an outage — STOP AND REPORT`);
  }
  { const bc = bst.cells; const ans = (k) => [statusOf(bc[k]), (bc[k].res.json && bc[k].res.json.error) || null];
    const delivery = names.filter((k) => /\| plain (scheduled|now on a) (weekday|weekend) \| (cash|online)$/.test(k));
    assert.strictEqual(delivery.length, 16, `premise ${h}: 8 plain delivery cells per founder (${delivery.length})`);
    for (const k of delivery) assert.deepStrictEqual(ans(k), h === 'pointer_fail' ? [200, null] : [503, 'menu_updating'], `premise ${h} | ${k}: commit A ${h === 'pointer_fail' ? 'accepts a delivery order' : 'refuses a delivery order retryably'}`);
    for (const rid of RIDS) for (const wl of ['weekday', 'weekend']) { const k = `${rid} | plain pickup now on a ${wl} | online`;
      assert.deepStrictEqual(ans(k), [200, null], `premise ${h} | ${k}: commit A prices and accepts a pickup order through this outage`);
      assert.ok(bc[k].order && Number.isSafeInteger(bc[k].order.total_cents) && bc[k].order.total_cents > 0, `premise ${h} | ${k}: and stores it PRICED`); } }
  const T = strip(tst);
  assert.deepStrictEqual(Object.keys(T).sort(), names.slice().sort(), `migrated@${h}: the same cells`);
  for (const cell of names) assert.deepStrictEqual(T[cell], BH[cell], `🔴 DIFF-OUTAGE migrated@${h} | ${cell}: during the outage commit B answers or stores differently from commit A`);
  assert.deepStrictEqual(tst.meta.writes, bst.meta.writes, `🔴 DIFF-WRITES migrated@${h}: the writes and charge calls differ`);
  ok(`outage «${h}» on migrated data: ${names.length} cells — commit B equals commit A on every non-volatile leaf; the weekend restriction is never open`);
}

// ── 3. A VERSION WITHOUT ITS PAIR IS NEVER PRICED (PLAN r4 §9, addendum A5) — each endpoint's row, and ZERO writes ──
const ZERO = { orders: 0, payment_attempts: 0, ledger_alloc: 0, payment_sdk: 0, hosted_charges: 0, psp_calls: 0 };
const ROW_ORDER = [503, { error: 'pricing_unavailable', retryable: true }]; const ROW_QUOTE = [200, { ok: false, error: 'pricing_unavailable' }]; const ROW_MENU = [503, { error: 'public_menu_unavailable', retryable: true }];
const A0 = base.states.today.cells;   // commit A on the same un-migrated data: which cells it PRICED, and which it refused before pricing
const pricedByA = (res) => res.status === 200 && !(res.json && res.json.ok === false);
const tally = {};
for (const st of UNPAIRED) {
  const S = tip.states[st]; tally[st] = { order_rows: 0, quote_rows: 0, same_refusal: 0 };
  assert.deepStrictEqual(Object.keys(S.cells).sort(), Object.keys(A0).sort(), `${st}: the same cells as commit A captured`);
  for (const [cell, v] of Object.entries(S.cells)) {
    if (/public menu/.test(cell)) { assert.deepStrictEqual([v.status, v.endpoint], ROW_MENU, `🔴 DIFF-MISSING-MENU ${st} | ${cell}: a version without its pair is not served — 503 public_menu_unavailable, retryable`); continue; }
    const isQuote = /quoteOrder|quoteRedemption/.test(cell); const row = isQuote ? ROW_QUOTE : ROW_ORDER;
    const judge = (res, was, which) => {
      const got = [res.status, res.json]; const isRow = JSON.stringify(got) === JSON.stringify(row);
      assert.ok(!pricedByA(res), `🔴 DIFF-MISSING-PRICED ${st} | ${cell}${which}: a version without its pair was PRICED (${JSON.stringify(got).slice(0, 200)})`);
      if (pricedByA(was)) assert.deepStrictEqual(got, row, `🔴 DIFF-MISSING-ROW ${st} | ${cell}${which}: a request commit A priced must answer ${JSON.stringify(row)}`);
      else assert.ok(isRow || JSON.stringify(got) === JSON.stringify([was.status, was.json]), `🔴 DIFF-MISSING-ROW ${st} | ${cell}${which}: a request commit A refused before pricing keeps that refusal, or answers the row (${JSON.stringify(got).slice(0, 200)} vs ${JSON.stringify([was.status, was.json]).slice(0, 200)})`);
      tally[st][isRow ? (isQuote ? 'quote_rows' : 'order_rows') : 'same_refusal'] += 1;
    };
    judge(v.res || v, A0[cell].res || A0[cell], '');
    if (v.again) judge(v.again, A0[cell].again, ' (again)');
    // nothing stored for this request, whatever it answered
    for (const k of ['order', 'attempt', 'alloc', 'sdk', 'charged']) assert.ok(v[k] === undefined || v[k] === null, `🔴 DIFF-MISSING-STORED ${st} | ${cell}: ${k} was stored for a request on a version without its pair`);
    if (v.wallet) assert.deepStrictEqual([v.wallet.reserved, v.wallet.reservations === undefined], [0, true], `🔴 DIFF-MISSING-STORED ${st} | ${cell}: reward points were reserved`);
  }
  assert.deepStrictEqual(S.meta.writes, ZERO, `🔴 DIFF-MISSING-ZERO-WRITES ${st}: orders / attempts / ledger rows / card records were written or a charge was called on a version without its pair (${JSON.stringify(S.meta.writes)})`);
  assert.ok(tally[st].order_rows >= 16 && tally[st].quote_rows >= 8, `premise ${st}: the rows were really exercised (${JSON.stringify(tally[st])})`);
  ok(`${st} (no pair on the active version): ${tally[st].order_rows} order requests → 503 pricing_unavailable, ${tally[st].quote_rows} quotes → 200 ok:false, ${tally[st].same_refusal} kept commit A's earlier refusal; the public menu 503; zero orders, attempts, ledger rows, card records and charge calls`);
}
for (const h of HEALTHS) { const S = tip.states[`today@${h}`];
  for (const [cell, v] of Object.entries(S.cells)) { assert.ok(statusOf(v) >= 400, `🔴 DIFF-MISSING-PRICED today@${h} | ${cell}: a version without its pair was priced during an outage`);
    for (const k of ['order', 'attempt', 'alloc', 'sdk']) assert.ok(v[k] === undefined || v[k] === null, `🔴 DIFF-MISSING-STORED today@${h} | ${cell}: ${k} was stored`); }
  assert.ok(Object.keys(S.cells).length >= 28, `premise today@${h}: the outage matrix ran`);
  assert.deepStrictEqual(S.meta.writes, ZERO, `🔴 DIFF-MISSING-ZERO-WRITES today@${h}: something was written or charged (${JSON.stringify(S.meta.writes)})`); }
ok('a version without its pair in each of the three outages: every request refused, zero writes, zero charge calls');

// ── the state each run was really in ──
const MODE = { x_pizza: 'name', la_musa: 'id' }; const MODEL = { x_pizza: 'count_once', la_musa: 'qty' };
for (const rid of RIDS) {
  const legacy = { key_mode: MODE[rid], extras_model: null, weekend_policy: null };
  for (const [who, cap] of [['base', base], ['tip', tip]]) for (const st of Object.keys(cap.states)) { const M = cap.states[st].meta[rid]; const d = dataOf(st);
    assert.strictEqual(M.profile.pricing_extras_model, null, `🔴 DIFF-META ${who} ${st} ${rid}: nothing ever writes a model onto the profile`);
    if (!PAIRED.has(d)) { assert.deepStrictEqual([M.record, M.snapshot, M.mirror, M.active_is_first], [legacy, legacy, legacy, true], `🔴 DIFF-META ${who} ${st} ${rid}: the active version, snapshot and mirror are the un-migrated ones`); continue; }
    for (const c of ['record', 'snapshot', 'mirror']) { assert.deepStrictEqual([M[c].key_mode, M[c].extras_model, M[c].weekend_policy && M[c].weekend_policy.authored], [MODE[rid], MODEL[rid], true], `🔴 DIFF-META ${who} ${st} ${rid}: the ${c} carries the pair and the authored policy`);
      assert.strictEqual(M[c].weekend_policy.keys, M.record.weekend_policy.keys, `🔴 DIFF-META ${who} ${st} ${rid}: the ${c}'s policy has the record's keys`); }
    assert.deepStrictEqual([M.active_is_first, M.versions], [false, d === 'rolled_paired' ? 3 : 2], `premise ${who} ${st} ${rid}: it serves its second version`);
  }
  assert.deepStrictEqual(tip.states.rolled_back.meta[rid].versions, 2, `premise ${rid}: rolled_back published twice and serves the first`);
  // commit B's publisher stores what commit A's stored for the same source: the same fields on the record, the snapshot and the
  // mirror, the same content hashes and counts
  const sa = base.states.migrated.meta[rid].stored;
  assert.ok(sa && sa.record_fields.includes('extras_model') && sa.record_fields.includes('weekend_policy') && sa.content.every((x) => x !== null), `premise ${rid}: commit A's stored fields are in the capture`);
  for (const [who, cap] of [['base', base], ['tip', tip]]) assert.deepStrictEqual(cap.states.migrated_tip.meta[rid].stored, sa, `🔴 DIFF-B-PUBLISH-SAME ${who} ${rid}: the migration version commit B publishes stores exactly what commit A's stored`);
  assert.deepStrictEqual(tip.states.migrated.meta[rid].stored, sa, `premise ${rid}: both migrated captures hold the same version`);
  const dsv = (st) => tip.states[st].meta[rid].draft_save;
  for (const st of ['populated', 'migrated', 'rolled_back']) assert.deepStrictEqual(dsv(st), { status: 200, error: null }, `🔴 DIFF-DRAFT-SAVE ${st} ${rid}: commit B saves a draft that states the model`);
}
assert.ok(tip.states.migrated.meta.x_pizza.record.weekend_policy.keys > 0 && tip.states.migrated.meta.la_musa.record.weekend_policy.keys === 0, '🔴 DIFF-META: X. Pizza\'s policy has keys; La Musa\'s is authored and empty');
ok('today / populated / rolled_back serve the un-migrated version; migrated, migrated_tip, rolled_paired and drift carry the pair and the authored policy on the record, snapshot and mirror; commit B\'s publication stores what commit A\'s did');

// ── 4. NO COMPARISON LEFT: commit A logs one per priced request, commit B none ──
const eventsOf = (cap) => Object.values(cap.states).reduce((s, S) => s + Object.values(S.cells).reduce((t, v) => t + (((v.res || v).shadow || []).length) + (((v.again || {}).shadow || []).length), 0), 0);
assert.ok(eventsOf(base) >= 40, `premise: the capture hears commit A's comparison events (${eventsOf(base)})`);
assert.strictEqual(eventsOf(tip), 0, '🔴 DIFF-B-NO-SHADOW: commit B logged a pricing comparison — the code rule it compared against is deleted');
ok(`commit A logged ${eventsOf(base)} comparisons; commit B logs none`);

// ── 5. LATENCY (migrated, like for like; the figure is trusted only from a lone run at load < 3 — advisor 12-08) ──
const p = (xs, q) => { const s = [...xs].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : NaN; };
const msOf = (cells) => Object.entries(cells).filter(([c]) => !/public menu/.test(c)).map(([, v]) => (v.res || v).ms).filter(Number.isFinite);
const bm = msOf(base.states.migrated.cells); const tm = msOf(tip.states.migrated.cells);
assert.ok(bm.length >= 40 && tm.length >= 40, 'premise: durations were captured');
const d95 = p(tm, 0.95) - p(bm, 0.95); const d50 = p(tm, 0.5) - p(bm, 0.5);
console.log(`  latency (whole request, ${bm.length} A / ${tm.length} B samples): p50 ${p(bm, 0.5).toFixed(1)} → ${p(tm, 0.5).toFixed(1)} ms (Δ ${d50.toFixed(1)}), p95 ${p(bm, 0.95).toFixed(1)} → ${p(tm, 0.95).toFixed(1)} ms (Δ ${d95.toFixed(1)})`);
assert.ok(d95 <= 5, `🔴 DIFF-LATENCY: the p95 delta is ${d95.toFixed(1)} ms (> 5 ms) — STOP AND REPORT`);
ok(`latency: commit B's p95 is within 5 ms of commit A's (Δ p95 ${d95.toFixed(1)} ms, Δ p50 ${d50.toFixed(1)} ms)`);

console.log(`\nb5-pricing-pair compare: OK (${n})`);
