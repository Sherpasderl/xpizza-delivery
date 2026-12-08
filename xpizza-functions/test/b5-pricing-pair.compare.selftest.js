'use strict';
// B5 pricing pair as data — THE VERDICT TOOL'S OWN PLANTED-BUG RUN (heavy slot, after the real verdict; pure node, no emulator).
//   node test/b5-pricing-pair.compare.selftest.js <base.json> <tip.json>
// It takes the two REAL captures the slot just produced, plants ONE named defect into a copy (PLAN r4 §1's four, r4 §7's four,
// Codex #738 P2-5 / P2-7, and the randomness control), runs test/b5-pricing-pair.compare.js on the copy and requires it to go
// RED AT THE NAMED RULE. A plant that finds nothing to change is itself a failure (never a silent pass). The unplanted captures
// must pass first.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const [baseFile, tipFile] = process.argv.slice(2);
assert.ok(baseFile && tipFile, 'usage: b5-pricing-pair.compare.selftest.js <base.json> <tip.json>');
const COMPARE = path.join(__dirname, 'b5-pricing-pair.compare.js');
const TABLE_FILE = path.join(__dirname, 'b5-pricing-pair.volatile.json');
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b5-selftest-'));
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

function runCompare(base, tip, table = null) {
  const b = path.join(dir, 'base.json'); const t = path.join(dir, 'tip.json'); fs.writeFileSync(b, JSON.stringify(base)); fs.writeFileSync(t, JSON.stringify(tip));
  const env = { ...process.env }; delete env.B5_VOLATILE_FILE;
  if (table) { const tf = path.join(dir, 'table.json'); fs.writeFileSync(tf, JSON.stringify(table)); env.B5_VOLATILE_FILE = tf; }
  const r = cp.spawnSync(process.execPath, [COMPARE, b, t], { encoding: 'utf8', env, maxBuffer: 1 << 28 });
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}
// every object in `root` that owns `key` (depth first): fn(owner) ⇒ the number of owners visited
function each(root, key, fn) {
  let hits = 0;
  (function walk(v) { if (!v || typeof v !== 'object') return; if (!Array.isArray(v) && Object.prototype.hasOwnProperty.call(v, key)) { hits += 1; fn(v); } for (const k of Object.keys(v)) walk(v[k]); })(root);
  return hits;
}
const cellsOf = (cap, st) => cap.states[st].cells;
const TIP_STATES = ['today', 'today_again', 'populated', 'migrated', 'rolled_back'];
const inEvery = (tip, f) => TIP_STATES.reduce((a, st) => a + f(cellsOf(tip, st)), 0);
const rewardCell = (cells) => cells['la_musa | reward | cash'];

const PLANTS = [
  // ── r4 §1 ──
  ['a fingerprint that changes on every capture', 'DIFF-NONDETERMINISM', (base, tip) => each(cellsOf(tip, 'today_again'), 'payment_fingerprint', (o) => { o.payment_fingerprint = `${String(o.payment_fingerprint).slice(0, -1)}${String(o.payment_fingerprint).endsWith('0') ? '1' : '0'}`; })],
  ['a constant, wrong payment fingerprint on the tip', 'DIFF-NOOP', (base, tip) => inEvery(tip, (cells) => each(cells, 'payment_fingerprint', (o) => { o.payment_fingerprint = 'f'.repeat(64); }))],
  ['a money change that lives only inside the signed quote token', 'DIFF-NOOP', (base, tip) => inEvery(tip, (cells) => each(cells, 'quote_token_fields', (o) => { if (Number.isFinite(o.quote_token_fields.net_total_cents)) o.quote_token_fields.net_total_cents += 1; }))],
  ['a money leaf added to the volatile table (and made to differ)', 'DIFF-MONEY-IN-TABLE', (base, tip, table) => { table.volatile.push({ path: '/order/total_cents', reason: 'planted by the self-test: a money leaf must never be here' }); return each(cellsOf(tip, 'today_again'), 'order', (o) => { if (o.order && Number.isFinite(o.order.total_cents)) o.order.total_cents += 1; }); }],
  // ── r4 §7: the stored ledger lines ──
  ['one stored ledger line removed', 'DIFF-NOOP', (base, tip) => inEvery(tip, (cells) => { rewardCell(cells).alloc.lines.pop(); return 1; })],
  ['every stored ledger line dropped', 'DIFF-NOOP', (base, tip) => inEvery(tip, (cells) => { rewardCell(cells).alloc.lines = []; return 1; })],
  ['a ledger line\'s comped flag flipped', 'DIFF-NOOP', (base, tip) => inEvery(tip, (cells) => { const l = rewardCell(cells).alloc.lines.find((x) => x.comped === true); assert.ok(l, 'the reward cell has a comped line'); delete l.comped; return 1; })],
  ['two ledger lines swapped', 'DIFF-NOOP', (base, tip) => inEvery(tip, (cells) => { const ls = rewardCell(cells).alloc.lines; assert.ok(ls.length >= 2 && JSON.stringify(ls[0]) !== JSON.stringify(ls[ls.length - 1]), 'two distinct lines'); [ls[0], ls[ls.length - 1]] = [ls[ls.length - 1], ls[0]]; return 1; })],
  // ── Codex #738 P2-5: the in-app card's record ──
  ['the in-app card record\'s amount changed on the tip', 'DIFF-NOOP', (base, tip) => inEvery(tip, (cells) => each(cells, 'sdk', (o) => { if (o.sdk && Number.isFinite(o.sdk.fulfillment_total_cents)) o.sdk.fulfillment_total_cents += 1; }))],
  ['the in-app card record\'s frozen allocation changed on the tip', 'DIFF-NOOP', (base, tip) => inEvery(tip, (cells) => each(cells, 'sdk', (o) => { if (o.sdk && o.sdk.ledger && Array.isArray(o.sdk.ledger.lines) && o.sdk.ledger.lines[0]) o.sdk.ledger.lines[0].line_gross_cents += 1; }))],
  // (the record gone from every capture: its tabled clock leaves no longer occur, so the table itself goes stale — the first rule to see it)
  ['no in-app card record in either capture', 'DIFF-STALE-ENTRY', (base, tip) => [...Object.keys(base.states).map((st) => cellsOf(base, st)), ...TIP_STATES.map((st) => cellsOf(tip, st))].reduce((a, cells) => a + each(cells, 'sdk', (o) => { delete o.sdk; }), 0)],
  // ── Codex #738 P2-7: the base handlers on tip-published data ──
  ['the base handlers answer differently on a tip-published version', 'DIFF-BASE-ON-TIP-DATA', (base) => each(cellsOf(base, 'migrated'), 'payment_fingerprint', (o) => { o.payment_fingerprint = 'e'.repeat(64); })],
  ['the base\'s public-menu endpoint answers differently on a tip-published version', 'DIFF-BASE-ON-TIP-DATA public menu', (base) => { const m = cellsOf(base, 'migrated')['x_pizza | public menu']; return each(m, 'dish_id', (o) => { o.dish_id = `${o.dish_id}x`; }); }],
  // ── identity ids and the random source ──
  ['an identity id that differs between two captures', 'DIFF-NONDETERMINISM', (base, tip) => each(cellsOf(tip, 'today_again')['la_musa | public menu'], 'dish_id', (o) => { o.dish_id = `${o.dish_id}x`; })],
  ['the order endpoints\' randomness pinned (every tracking token equal across two captures)', 'DIFF-STALE-ENTRY', (base, tip) => { const a = cellsOf(tip, 'today'); const b = cellsOf(tip, 'today_again'); let k = 0;
    for (const c of Object.keys(a)) { const pa = []; each(a[c], 'tracking_token', (o) => pa.push(o.tracking_token)); let i = 0; k += each(b[c], 'tracking_token', (o) => { o.tracking_token = pa[i]; i += 1; }); } return k; }],
  ['an order priced from another state\'s cached version', 'DIFF-PRICED-FROM-ACTIVE', (base, tip) => { let k = 0; each(cellsOf(tip, 'migrated'), 'order', (o) => { if (k === 0 && o.order && o.order.menu_version_id === '<x_pizza:v2>') { o.order.menu_version_id = '<x_pizza:v1>'; k = 1; } }); return k; }],
  // ── the outage matrix, the drift state, what a publication stores, the draft save ──
  ['a weekend-only dish accepted for a weekday during an outage', 'DIFF-OUTAGE-OPEN', (base, tip) => { const c = cellsOf(tip, 'migrated@fs_down')['x_pizza | weekend-only now on a weekday | online']; c.res.status = 200; return 1; }],
  ['the tip stores a different total during an outage', 'DIFF-OUTAGE today@gate_fail', (base, tip) => { let k = 0; each(cellsOf(tip, 'today@gate_fail'), 'order', (o) => { if (k === 0 && o.order && Number.isFinite(o.order.total_cents)) { o.order.total_cents += 1; k = 1; } }); return k; }],
  ['a mismatch while the source no longer states the model (drift)', 'DIFF-SHADOW-MIGRATED drift', (base, tip) => { let k = 0; each(cellsOf(tip, 'drift'), 'shadow', (o) => { if (k === 0 && Array.isArray(o.shadow) && o.shadow[0]) { o.shadow[0].outcome = 'mismatch'; o.shadow[0].path = 'total:number>number'; k = 1; } }); return k; }],
  ['a legacy publication stores one more field', 'DIFF-PUBLISH-LEGACY', (base, tip) => { tip.states.today.meta.x_pizza.stored.record_fields.push('zz_planted'); return 1; }],
  ['the migration publication adds a third field', 'DIFF-PUBLISH-ADDS', (base, tip) => { for (const cap of [base, tip]) cap.states.migrated.meta.la_musa.stored.record_fields.push('zz_planted'); return 1; }],
  ['the tip refuses a draft that states the model', 'DIFF-DRAFT-SAVE', (base, tip) => { tip.states.migrated.meta.la_musa.draft_save = { status: 400, error: 'structure_unexplained' }; return 1; }],
  ['a comparison that failed is counted as fine', 'DIFF-NO-FAILED', (base, tip) => { let k = 0; each(cellsOf(tip, 'migrated'), 'shadow', (o) => { if (k === 0 && Array.isArray(o.shadow) && o.shadow[0]) { o.shadow[0].outcome = 'failed'; k = 1; } }); return k; }],
  ['a mismatch after the migration', 'DIFF-SHADOW-MIGRATED', (base, tip) => { let k = 0; each(cellsOf(tip, 'migrated'), 'shadow', (o) => { if (k === 0 && Array.isArray(o.shadow) && o.shadow[0]) { o.shadow[0].outcome = 'mismatch'; o.shadow[0].path = 'total:number>number'; k = 1; } }); return k; }],
];

const clean = runCompare(read(baseFile), read(tipFile));
assert.strictEqual(clean.status, 0, `premise: the unplanted captures pass the verdict\n${clean.out.slice(-1500)}`);
ok('the unplanted captures pass');
for (const [label, want, plant] of PLANTS) {
  const base = read(baseFile); const tip = read(tipFile); const table = read(TABLE_FILE);
  const before = JSON.stringify([base, tip, table]);
  const touched = plant(base, tip, table);
  assert.ok(touched >= 1 && JSON.stringify([base, tip, table]) !== before, `🔴 SELFTEST-PLANT «${label}»: the plant changed nothing — it proves nothing`);
  const r = runCompare(base, tip, table);
  assert.ok(r.status !== 0, `🔴 SELFTEST-SURVIVED «${label}»: the verdict tool passed a planted defect`);
  assert.ok(r.out.includes(want), `🔴 SELFTEST-WRONG-RULE «${label}»: it went red, but not at «${want}»\n${r.out.split('\n').filter((l) => /🔴|premise/.test(l)).slice(0, 3).join('\n')}`);
  ok(`${label} ⇒ ${want}`);
}
fs.rmSync(dir, { recursive: true, force: true });
console.log(`\nb5-pricing-pair compare self-test: OK (${n})`);
