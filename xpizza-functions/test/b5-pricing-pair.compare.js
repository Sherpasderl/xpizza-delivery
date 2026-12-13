'use strict';
// B5 pricing pair as data — THE VERDICT over two captures of test/b5-pricing-pair.capture.js (heavy slot; not CI).
//   node test/b5-pricing-pair.compare.js <base.json> <tip.json>
// base.json: the BASE handlers, states today + migrated (its handlers on a version THIS TIP published) + today@<outage> ×3.
// tip.json: this tip, states today, today_again, populated, migrated, rolled_back, drift, today@<outage> ×3, migrated@<outage> ×3.   B5_VOLATILE_FILE overrides the table's path (the self-test plants one).
//  1. NO-OP: in EVERY state the tip's responses, stored orders / attempts / ledger lines and the PUBLIC MENU BODY equal the base's
//     on every leaf outside the literal volatile table (test/b5-pricing-pair.volatile.json — exact paths with reasons; PLAN r4 §1).
//     `--propose` (after the two files) prints what the table and the must-compare list still lack, and exits.
//  2. SHADOW: one event per priced request, of the right class; `migrated` is equal everywhere; every state whose ACTIVE version
//     states no pair (`today`, `populated`, `rolled_back`) names it — the pair comes from the version only.
//  3. LATENCY: the tip's p95 per endpoint against the base's (advisor 12-07: report it; above 5 ms ⇒ stop and report).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const [baseFile, tipFile] = process.argv.slice(2);
assert.ok(baseFile && tipFile, 'usage: b5-pricing-pair.compare.js <base.json> <tip.json>');
const base = JSON.parse(fs.readFileSync(baseFile, 'utf8'));
const tip = JSON.parse(fs.readFileSync(tipFile, 'utf8'));
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const TIP_STATES = ['today', 'today_again', 'populated', 'migrated', 'rolled_back', 'drift'];
// an OUTAGE state is `<data state>@<health>`: the weekend matrix alone, on a process that priced nothing before, with a planted outage
const HEALTHS = ['gate_fail', 'fs_down', 'pointer_fail'];
const dataOf = (st) => st.split('@')[0]; const healthOf = (st) => st.split('@')[1] || null;
const MIGRATED_DATA = new Set(['migrated', 'drift']);   // the states whose ACTIVE version is the migration publication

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
const BINDING_NAME = /cents|total|price|amount|charged|subtotal|tax|discount|cost|balance|reserved|delta|qty|count|key|fingerprint|^fp$|^k$|^c$|status|state|error|blocked|comped|redeemed|description|name$|items_text|lifetime_ms|net|model|type$/i;

assert.ok(base.states && base.states.today && base.states.migrated, 'premise: the base capture has states today and migrated');
for (const cap of [base, tip]) for (const [st, v] of Object.entries(cap.states)) assert.strictEqual(v.meta && v.meta.random, 'real outside the seed publish', `premise ${st}: the capture ran its requests on the real random source`);
for (const cap of [base, tip]) for (const [st, v] of Object.entries(cap.states)) assert.strictEqual(v.meta && v.meta.clock, 'real outside a now-on-a-day request', `premise ${st}: the capture's clock was moved for single requests only and checked real after each`);
for (const st of [...TIP_STATES, ...HEALTHS.flatMap((h) => [`today@${h}`, `migrated@${h}`])]) assert.ok(tip.states && tip.states[st], `premise: the tip capture has state ${st}`);
for (const h of HEALTHS) assert.ok(base.states[`today@${h}`], `premise: the base capture has the outage state today@${h}`);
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

// FIRST, the version each order was really PRICED from (the comparisons below rely on it): the state's ACTIVE version, in every state of both captures (a stale
// in-process cache would stamp another state's version — the 12-07 finding)
for (const [who, cap] of [['base', base], ['tip', tip]]) for (const [st, S] of Object.entries(cap.states)) for (const rid of ['x_pizza', 'la_musa']) {
  const want = S.meta[rid].active_version; assert.ok(/^<[a-z_]+:v[12]>$/.test(want), `premise ${who} ${st} ${rid}: the active version is one this state published (${want})`);
  const stamped = Object.entries(S.cells).filter(([c, v]) => c.startsWith(`${rid} |`) && v.order && v.order.menu_version_id !== undefined);
  if (!healthOf(st)) assert.ok(stamped.length >= 5, `premise ${who} ${st} ${rid}: orders carry the version that priced them (${stamped.length})`);
  for (const [c, v] of stamped) assert.strictEqual(v.order.menu_version_id, want, `🔴 DIFF-PRICED-FROM-ACTIVE ${who} ${st} | ${c}: the order was priced from ${v.order.menu_version_id}, the state's active version is ${want}`);
  assert.strictEqual(want, MIGRATED_DATA.has(dataOf(st)) ? `<${rid}:v2>` : `<${rid}:v1>`, `🔴 DIFF-PRICED-FROM-ACTIVE ${who} ${st} ${rid}: the active version`);
}
ok('every stored order, in every state of both captures, was priced from that state\'s active version (v2 only after the migration publication)');
// WHICH version priced an order is a fact of the STATE (v1, or v2 after the migration publication), proven exactly by
// DIFF-PRICED-FROM-ACTIVE below. Across states it is compared as «the state's active version» — the three exact leaves, nothing else.
const VERSION_LEAVES = new Set(['/order/menu_version_id', '/order/items/#/menu_version_id', '/order/factura_items/#/menu_version_id']);
const strip = (S) => { const out = {}; const act = new Set(['x_pizza', 'la_musa'].map((r) => JSON.stringify(S.meta[r].active_version)));
  for (const [cell, v] of Object.entries(S.cells)) { const kept = {}; for (const [p, val] of leaves(v)) if (!TIP_ONLY.test(p) && !volatile.has(shape(p))) kept[p] = VERSION_LEAVES.has(shape(p)) && act.has(val) ? '"<active>"' : val; out[cell] = kept; } return out; };
const B = strip(base.states.today);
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
  // r4 §7: the stored ledger lines — a cell with PAID lines and a cell with a COMPED line, per founder
  const linesOf = (c) => (cells[c] && cells[c].alloc && Array.isArray(cells[c].alloc.lines) ? cells[c].alloc.lines : []);
  assert.ok(linesOf(`${rid} | plain | cash`).length >= 1 && linesOf(`${rid} | plain | cash`).every((l) => l.comped !== true && Number.isSafeInteger(l.line_gross_cents) && l.line_gross_cents > 0), `premise ${rid}: a plain order stores its paid ledger lines`);
  assert.ok(linesOf(`${rid} | reward | cash`).some((l) => l.comped === true && l.line_gross_cents === 0) && linesOf(`${rid} | reward | cash`).some((l) => l.comped !== true), `premise ${rid}: a redeemed order stores its paid lines AND its comped line`);
  // Codex #738 P2-5: the in-app card's own record (payment_sdk/{orderId}) — its money and its frozen allocation — approved AND declined
  for (const tag of ['approved', 'declined']) { const hits = orderCells.filter((c) => c.startsWith(rid) && c.includes('sdk') && c.includes(tag) && cells[c].sdk);
    assert.ok(hits.length >= 1, `premise ${rid}: an SDK ${tag} cell holds its payment_sdk record (${orderCells.filter((c) => c.startsWith(rid) && c.includes('sdk')).join(' ; ')})`);
    for (const c of hits) { const r = cells[c].sdk; assert.ok(Number.isSafeInteger(r.fulfillment_total_cents) && r.fulfillment_total_cents > 0 && r.ledger && typeof r.ledger === 'object' && Array.isArray(r.ledger.lines) && r.ledger.lines.length >= 1, `premise ${rid} | ${c}: the SDK record carries its amount and its frozen allocation with lines (${JSON.stringify(r).slice(0, 300)})`); } }
}
// the weekend gate, through the handlers: the weekend-only dishes are pickup dishes, and app pickup is card only — so the CARD cells
// carry the gate's decision (the cash cells are refused `pickup_card_only` before it, and stay in the matrix as that refusal)
{ const cells = base.states.today.cells; const wk = cells['x_pizza | weekend-only scheduled weekday | online'];
  assert.ok(wk && wk.res.status === 400 && wk.res.json.error === 'weekend_only', 'premise: a weekend-only dish scheduled for a weekday is refused weekend_only today');
  assert.strictEqual(statusOf(cells['x_pizza | weekend-only scheduled weekend | online']), 200, 'premise: …and accepted for a weekend day');
  for (const c of ['x_pizza | weekend-only scheduled weekday | cash', 'x_pizza | weekend-only scheduled weekend | cash']) assert.deepStrictEqual([statusOf(cells[c]), cells[c].res.json.error], [400, 'pickup_card_only'], `premise: ${c} is the app's pickup-card-only refusal`); }
// r4 §6 / r5 §1 / Codex #738 P2-7 — THE ROLLBACK PREMISE: the BASE handlers on a version THIS TIP published (the pair and the
// policy on the record, the snapshot and the mirror) answer exactly as they do today — the public-menu endpoint included.
{ const BM = strip(base.states.migrated);
  assert.deepStrictEqual(Object.keys(BM).sort(), Object.keys(B).sort(), 'base migrated: the same cells');
  for (const rid of ['x_pizza', 'la_musa']) assert.deepStrictEqual(BM[`${rid} | public menu`], B[`${rid} | public menu`], `🔴 DIFF-BASE-ON-TIP-DATA public menu ${rid}: the base's public-menu endpoint answers differently on a tip-published version — STOP AND REPORT`);
  for (const cell of Object.keys(B)) assert.deepStrictEqual(BM[cell], B[cell], `🔴 DIFF-BASE-ON-TIP-DATA ${cell}: the base handlers answer differently on a tip-published version — a rollback of the code would not be safe`);
  ok(`the base handlers on a tip-published (migrated) version: ${cellNames.length} cells byte-identical to their answers today, the public-menu endpoint included`); }
for (const st of ['today', 'populated', 'migrated', 'rolled_back', 'drift']) {
  const T = strip(tip.states[st]);
  assert.deepStrictEqual(Object.keys(T).sort(), Object.keys(B).sort(), `${st}: the same cells`);
  for (const rid of ['x_pizza', 'la_musa']) assert.deepStrictEqual(T[`${rid} | public menu`], B[`${rid} | public menu`], `🔴 DIFF-PUBLIC-MENU ${st} ${rid}: the public menu body differs from the base — STOP AND REPORT (advisor 12-07), do not adapt this cell`);
  for (const cell of Object.keys(B)) assert.deepStrictEqual(T[cell], B[cell], `🔴 DIFF-NOOP ${st} | ${cell}: the tip's response / stored order / attempt / ledger lines differ from the base`);
  ok(`${st}: ${cellNames.length} cells byte-identical to the base handlers on every non-volatile leaf — responses, stored orders (reward stamp included), attempts, ledger lines, the public menu body`);
}

// ── THE OUTAGE MATRIX (PLAN r4 §4): a plain and a weekend-only dish × now / scheduled × weekday / weekend × both endpoints ──
// healthy column (the cells above, compared in every state): what the base answers today
{ const c = base.states.today.cells; const err = (k) => (c[k] && c[k].res.json && c[k].res.json.error) || null;
  for (const rid of ['x_pizza', 'la_musa']) for (const wl of ['weekday', 'weekend']) assert.strictEqual(statusOf(c[`${rid} | plain now on a ${wl} | cash`]), 200, `premise ${rid}: a plain order for now on a ${wl} is accepted (the moved clock is a working clock)`);
  assert.deepStrictEqual([statusOf(c['x_pizza | weekend-only now on a weekday | online']), err('x_pizza | weekend-only now on a weekday | online'), statusOf(c['x_pizza | weekend-only now on a weekend | online'])], [400, 'weekend_only', 200], 'premise: a weekend-only dish ordered for now is refused on a weekday and accepted on a weekend day'); }
for (const h of HEALTHS) {
  const bst = base.states[`today@${h}`]; const BH = strip(bst); const names = Object.keys(BH);
  assert.ok(names.length >= 28 && names.every((k) => / (scheduled|now on a) (weekday|weekend) \| (cash|online)$/.test(k)), `premise ${h}: the outage state holds the weekend matrix alone (${names.length} cells)`);
  for (const [who, S, st] of [['base', bst, `today@${h}`], ['tip', tip.states[`today@${h}`], `today@${h}`], ['tip', tip.states[`migrated@${h}`], `migrated@${h}`]]) {
    const hm = S.meta.health; assert.ok(hm && hm.fault === h && hm.failed_reads >= 1, `premise ${who} ${st}: the planted outage was hit by the handlers (${JSON.stringify(hm)})`);
    if (h === 'gate_fail') assert.ok((hm.warned.menu_gates_read_failed || 0) >= 1, `premise ${who} ${st}: the gate reader saw its read fail (${JSON.stringify(hm.warned)})`);
    // the restriction is never OPEN in an outage: a weekend-only dish for a weekday is refused by every tree, in every outage
    for (const [cell, v] of Object.entries(S.cells)) if (/weekend-only (scheduled|now on a) weekday \| online$/.test(cell)) assert.ok(statusOf(v) >= 400, `🔴 DIFF-OUTAGE-OPEN ${who} ${st} | ${cell}: a weekend-only dish was accepted for a weekday during an outage (${statusOf(v)})`);
  }
  // WHAT THE BASE DOES IN THIS OUTAGE (plan addendum A4, advisor 12-07) — asserted on the base, and the tip must equal it below:
  //  · gate read fails / Firestore down: a DELIVERY order is refused, retryably, with exactly 503 menu_updating — its pickup-only
  //    check cannot be read (catalog/pickup-backstop.js, fail closed); a PICKUP order is priced and accepted (from last-good, or
  //    the mirror alone when Firestore is down) — r1 §1(b)'s cold-mirror premise holds for pickup;
  //  · only the pointer read fails: delivery orders are accepted too.
  { const bc = bst.cells; const ans = (k) => [statusOf(bc[k]), (bc[k].res.json && bc[k].res.json.error) || null];
    const delivery = names.filter((k) => /\| plain (scheduled|now on a) (weekday|weekend) \| (cash|online)$/.test(k));
    assert.strictEqual(delivery.length, 16, `premise ${h}: 8 plain delivery cells per founder (${delivery.length})`);
    for (const k of delivery) assert.deepStrictEqual(ans(k), h === 'pointer_fail' ? [200, null] : [503, 'menu_updating'], `premise ${h} | ${k}: the base ${h === 'pointer_fail' ? 'accepts a delivery order' : 'refuses a delivery order retryably (its pickup-only check cannot be read)'}`);
    for (const rid of ['x_pizza', 'la_musa']) for (const wl of ['weekday', 'weekend']) { const k = `${rid} | plain pickup now on a ${wl} | online`;
      assert.deepStrictEqual(ans(k), [200, null], `premise ${h} | ${k}: the base prices and accepts a pickup order through this outage (${JSON.stringify(bc[k].res.json).slice(0, 160)})`);
      assert.ok(bc[k].order && Number.isSafeInteger(bc[k].order.total_cents) && bc[k].order.total_cents > 0, `premise ${h} | ${k}: and stores it PRICED (${bc[k].order && bc[k].order.total_cents})`); } }
  for (const st of [`today@${h}`, `migrated@${h}`]) {
    const T = strip(tip.states[st]);
    assert.deepStrictEqual(Object.keys(T).sort(), names.slice().sort(), `${st}: the same cells`);
    for (const cell of names) assert.deepStrictEqual(T[cell], BH[cell], `🔴 DIFF-OUTAGE ${st} | ${cell}: during the outage the tip answers or stores differently from the base`);
  }
  ok(`outage «${h}»: ${names.length} cells — the tip on today's data AND on migrated data equals the base on every non-volatile leaf; the weekend restriction is never open`);
}

// ── the state each run was really in ──
const MODE = { x_pizza: 'name', la_musa: 'id' }; const MODEL = { x_pizza: 'count_once', la_musa: 'qty' };
for (const rid of ['x_pizza', 'la_musa']) {
  const legacy = { key_mode: MODE[rid], extras_model: null, weekend_policy: null };
  const M = (st) => tip.states[st].meta[rid];
  for (const st of ['today', 'populated', 'rolled_back']) assert.deepStrictEqual([M(st).record, M(st).snapshot, M(st).mirror, M(st).active_is_first], [legacy, legacy, legacy, true], `🔴 DIFF-META ${st} ${rid}: the active version, snapshot and mirror are the legacy ones`);
  for (const st of TIP_STATES) assert.strictEqual(M(st).profile.pricing_extras_model, null, `🔴 DIFF-META ${st} ${rid}: nothing ever writes a model onto the profile`);
  for (const mst of ['migrated', 'drift']) { const mg = M(mst);
  for (const c of ['record', 'snapshot', 'mirror']) { assert.deepStrictEqual([mg[c].key_mode, mg[c].extras_model, mg[c].weekend_policy && mg[c].weekend_policy.authored], [MODE[rid], MODEL[rid], true], `🔴 DIFF-META migrated ${rid}: the ${c} carries the pair and an authored policy`);
    assert.strictEqual(mg[c].weekend_policy.keys, mg.record.weekend_policy.keys, `🔴 DIFF-META migrated ${rid}: the ${c}'s policy has the record's keys`); }
  assert.deepStrictEqual([mg.active_is_first, mg.versions, M('rolled_back').versions], [false, 2, 2], `premise ${rid} ${mst}: it serves its second version; rolled_back published twice`); }
  // r5 §3: a publication from a source that states NOTHING writes what the base writes — the same fields on the record, the
  // snapshot and the mirror, the same content hashes and counts; the migration publication adds exactly the two fields
  const bs = base.states.today.meta[rid].stored;
  assert.ok(bs && bs.record_fields.length >= 5 && bs.snapshot_fields.length >= 3 && bs.mirror_fields.length >= 4 && bs.content.every((x) => x !== null), `premise ${rid}: the base's stored fields are in the capture (${JSON.stringify(bs)})`);
  for (const st of ['today', 'populated']) assert.deepStrictEqual(M(st).stored, bs, `🔴 DIFF-PUBLISH-LEGACY ${st} ${rid}: a publication from a source that states nothing stores exactly what the base stores`);
  assert.deepStrictEqual(base.states.migrated.meta[rid].stored, M('migrated').stored, `premise ${rid}: both migrated captures hold the same tip-published version`);
  for (const [f, added] of [['record_fields', ['extras_model', 'weekend_policy']], ['snapshot_fields', ['extras_model', 'weekend_policy']], ['mirror_fields', ['extras_model', 'weekend_policy']]])
    assert.deepStrictEqual(M('migrated').stored[f].filter((k) => !bs[f].includes(k)).sort(), added, `🔴 DIFF-PUBLISH-ADDS migrated ${rid}: the migration publication adds exactly ${added.join(' + ')} to the ${f.replace('_fields', '')}`);
  assert.deepStrictEqual(M('migrated').stored.content, bs.content, `🔴 DIFF-PUBLISH-ADDS migrated ${rid}: the menu and extras hashes and the counts are the base's`);
  // r4 §6: where the source is populated, the editor's draft states the model — the BASE's save handler refuses it (why A deploys
  // before the population), the tip's saves it
  const dsv = (cap, st) => cap.states[st].meta[rid].draft_save;
  assert.ok(dsv(base, 'migrated') && dsv(base, 'migrated').status >= 400 && dsv(base, 'migrated').error === 'structure_unexplained', `premise ${rid} (r4 §6): the base's save handler refuses a draft that states the model (${JSON.stringify(dsv(base, 'migrated'))})`);
  for (const st of ['populated', 'migrated', 'rolled_back']) assert.deepStrictEqual(dsv(tip, st), { status: 200, error: null }, `🔴 DIFF-DRAFT-SAVE ${st} ${rid}: the tip saves a draft that states the model`);
  for (const st of ['today', 'drift']) assert.strictEqual(dsv(tip, st), null, `premise ${st} ${rid}: the source states no model, so there is no such draft`);
}
assert.ok(tip.states.migrated.meta.x_pizza.record.weekend_policy.keys > 0 && tip.states.migrated.meta.la_musa.record.weekend_policy.keys === 0, '🔴 DIFF-META: X. Pizza\'s policy has keys; La Musa\'s is authored and empty');
ok('today / populated / rolled_back serve the legacy version and store what the base stores; migrated and drift carry the pair and the authored policy on the record, snapshot and mirror; a draft stating the model is refused by the base and saved by the tip');

// ── 2. SHADOW ──
for (const c of Object.keys(base.states.today.cells)) { const v = base.states.today.cells[c]; assert.deepStrictEqual([(v.res || v).shadow || [], (v.again || {}).shadow || []], [[], []], `premise: the base logs no comparison (${c})`); }
const counts = {};
for (const st of Object.keys(tip.states).filter((x) => x !== 'today_again')) {
  const paired = MIGRATED_DATA.has(dataOf(st));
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
        if (!paired) assert.deepStrictEqual([e.outcome, e.path], ['mismatch', 'pair.missing.no_pair'], `🔴 DIFF-SHADOW-NO-PAIR ${st} | ${cell}: the active version states no pair, so the comparison names it — a populated source or profile supplies none (${JSON.stringify(e)})`);
        if (paired) assert.strictEqual(e.outcome, 'equal', `🔴 DIFF-SHADOW-MIGRATED ${st} | ${cell}: after the migration publication every comparison is equal (${JSON.stringify(e)})`);
        if (/\| extras \|/.test(cell) || /old form/.test(cell)) assert.strictEqual(e.extras, true, `🔴 DIFF-EVENT-EXTRAS ${st} | ${cell}`);
        if (/\| plain \|/.test(cell)) assert.strictEqual(e.extras, false, `🔴 DIFF-EVENT-EXTRAS ${st} | ${cell}`);
        if (/\| (reward|plain|extras) \| (cash|online|card)$/.test(cell) && want === 'placement') assert.strictEqual(e.recipe, e.outcome === 'equal', `🔴 DIFF-EVENT-RECIPE ${st} | ${cell}: a member's placement stored a recipe`);
        if (/old form/.test(cell) && want === 'placement') assert.strictEqual(e.recipe, false, `🔴 DIFF-EVENT-RECIPE ${st} | ${cell}: a guest's placement stores no recipe`);
        if (want !== 'placement') assert.strictEqual(e.recipe, false, `🔴 DIFF-EVENT-RECIPE ${st} | ${cell}: only a placement is a recipe placement`);
        counts[st][e.outcome] += 1; counts[st][e.class] += 1;
      }
    };
    judge(v.res || v, false);
    if (v.again) { assert.strictEqual(v.again.status, 200, `premise ${st} | ${cell}: the repeated order is answered 200`); judge(v.again, true); }
  }
  if (healthOf(st)) assert.ok(counts[st].placement >= 4 && counts[st].refusal >= 1, `🔴 DIFF-CLASSES ${st}: placements and refusals were compared during the outage (${JSON.stringify(counts[st])})`);
  else assert.ok(counts[st].placement >= 20 && counts[st].quote >= 8 && counts[st].refusal >= 4 && counts[st].replay >= 2, `🔴 DIFF-CLASSES ${st}: every class occurs (${JSON.stringify(counts[st])})`);
}
assert.ok(counts.populated.equal === 0 && counts.rolled_back.equal === 0 && counts.migrated.mismatch === 0 && counts.migrated.equal > 0 && counts.today.equal === 0 && counts.drift.mismatch === 0 && counts.drift.equal > 0 && HEALTHS.every((h) => counts[`migrated@${h}`].mismatch === 0 && counts[`migrated@${h}`].equal > 0 && counts[`today@${h}`].equal === 0), `🔴 DIFF-SHADOW-COUNTS ${JSON.stringify(counts)}`);
ok(`the shadow: one event per priced request with the right class (placement / quote / refusal / replay); today / populated / rolled_back name the missing pair; migrated, drift and migrated-in-an-outage are equal everywhere (${counts.migrated.equal} + ${counts.drift.equal} + ${HEALTHS.reduce((a, h) => a + counts[`migrated@${h}`].equal, 0)} comparisons)`);

// ── 3. LATENCY ──
const p = (xs, q) => { const s = [...xs].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : NaN; };
const msOf = (cells) => Object.entries(cells).filter(([c]) => !/public menu/.test(c)).map(([, v]) => (v.res || v).ms).filter(Number.isFinite);
// like for like: the SAME state (today) on both trees, each a cold process; the migrated state's figures are printed beside it
const bm = msOf(base.states.today.cells); const tm = msOf(tip.states.today.cells); { const mg = msOf(tip.states.migrated.cells); const bg = msOf(base.states.migrated.cells); console.log(`  latency, migrated state: base p50 ${p(bg, 0.5).toFixed(1)} / p95 ${p(bg, 0.95).toFixed(1)} ms; tip p50 ${p(mg, 0.5).toFixed(1)} / p95 ${p(mg, 0.95).toFixed(1)} ms`); }
assert.ok(bm.length >= 40 && tm.length >= 40, 'premise: durations were captured');
const d95 = p(tm, 0.95) - p(bm, 0.95); const d50 = p(tm, 0.5) - p(bm, 0.5);
console.log(`  latency (whole request, ${bm.length} base / ${tm.length} tip samples): p50 ${p(bm, 0.5).toFixed(1)} → ${p(tm, 0.5).toFixed(1)} ms (Δ ${d50.toFixed(1)}), p95 ${p(bm, 0.95).toFixed(1)} → ${p(tm, 0.95).toFixed(1)} ms (Δ ${d95.toFixed(1)})`);
assert.ok(d95 <= 5, `🔴 DIFF-LATENCY: the p95 delta is ${d95.toFixed(1)} ms (> 5 ms) — STOP AND REPORT (advisor 12-07)`);
ok(`latency: the tip's p95 is within 5 ms of the base's (Δ p95 ${d95.toFixed(1)} ms, Δ p50 ${d50.toFixed(1)} ms)`);

console.log(`\nb5-pricing-pair compare: OK (${n})`);
