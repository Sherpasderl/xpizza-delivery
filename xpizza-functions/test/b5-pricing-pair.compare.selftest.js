'use strict';
// B5 pricing pair as data — THE VERDICT TOOL'S OWN PLANTED-BUG RUN (heavy slot, after the real verdict; pure node, no emulator).
//   node test/b5-pricing-pair.compare.selftest.js <base.json> <tip.json>
// It takes the two REAL captures the slot just produced (COMMIT B: base = commit A's handlers, tip = commit B's), plants ONE named
// defect into a copy (the volatile table, the ledger lines, the card record, A on B's data, the outages, and every way a version
// without its pair could be priced, stored or charged), runs test/b5-pricing-pair.compare.js on the copy and requires it to go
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
const EQ = ['migrated', 'migrated_again', 'migrated_tip', 'rolled_paired', 'drift'];   // the tip states whose version carries its pair
const inEvery = (tip, f) => EQ.reduce((a, st) => a + f(cellsOf(tip, st)), 0);
const rewardCell = (cells) => cells['la_musa | reward | cash'];
const first = (cells, key, fn) => { let k = 0; each(cells, key, (o) => { if (k === 0 && fn(o)) k = 1; }); return k; };

const PLANTS = [
  // ── the volatile table and the money leaves (r4 §1) ──
  ['a fingerprint that changes on every capture', 'DIFF-NONDETERMINISM', (base, tip) => each(cellsOf(tip, 'migrated_again'), 'payment_fingerprint', (o) => { o.payment_fingerprint = `${String(o.payment_fingerprint).slice(0, -1)}${String(o.payment_fingerprint).endsWith('0') ? '1' : '0'}`; })],
  ['a constant, wrong payment fingerprint on commit B', 'DIFF-NOOP', (base, tip) => inEvery(tip, (cells) => each(cells, 'payment_fingerprint', (o) => { o.payment_fingerprint = 'f'.repeat(64); }))],
  ['a money change that lives only inside the signed quote token', 'DIFF-NOOP', (base, tip) => inEvery(tip, (cells) => each(cells, 'quote_token_fields', (o) => { if (Number.isFinite(o.quote_token_fields.net_total_cents)) o.quote_token_fields.net_total_cents += 1; }))],
  ['a money leaf added to the volatile table (and made to differ)', 'DIFF-MONEY-IN-TABLE', (base, tip, table) => { table.volatile.push({ path: '/order/total_cents', reason: 'planted by the self-test: a money leaf must never be here' }); return each(cellsOf(tip, 'migrated_again'), 'order', (o) => { if (o.order && Number.isFinite(o.order.total_cents)) o.order.total_cents += 1; }); }],
  // ── the stored ledger lines (r4 §7) ──
  ['one stored ledger line removed', 'DIFF-NOOP', (base, tip) => inEvery(tip, (cells) => { rewardCell(cells).alloc.lines.pop(); return 1; })],
  ['every stored ledger line dropped', 'DIFF-NOOP', (base, tip) => inEvery(tip, (cells) => { rewardCell(cells).alloc.lines = []; return 1; })],
  ['a ledger line\'s comped flag flipped', 'DIFF-NOOP', (base, tip) => inEvery(tip, (cells) => { const l = rewardCell(cells).alloc.lines.find((x) => x.comped === true); assert.ok(l, 'the reward cell has a comped line'); delete l.comped; return 1; })],
  ['two ledger lines swapped', 'DIFF-NOOP', (base, tip) => inEvery(tip, (cells) => { const ls = rewardCell(cells).alloc.lines; assert.ok(ls.length >= 2 && JSON.stringify(ls[0]) !== JSON.stringify(ls[ls.length - 1]), 'two distinct lines'); [ls[0], ls[ls.length - 1]] = [ls[ls.length - 1], ls[0]]; return 1; })],
  // ── the in-app card's record ──
  ['the in-app card record\'s amount changed on commit B', 'DIFF-NOOP', (base, tip) => inEvery(tip, (cells) => each(cells, 'sdk', (o) => { if (o.sdk && Number.isFinite(o.sdk.fulfillment_total_cents)) o.sdk.fulfillment_total_cents += 1; }))],
  ['the in-app card record\'s frozen allocation changed on commit B', 'DIFF-NOOP', (base, tip) => inEvery(tip, (cells) => each(cells, 'sdk', (o) => { if (o.sdk && o.sdk.ledger && Array.isArray(o.sdk.ledger.lines) && o.sdk.ledger.lines[0]) o.sdk.ledger.lines[0].line_gross_cents += 1; }))],
  ['no in-app card record in either capture', 'DIFF-STALE-ENTRY', (base, tip) => [...Object.keys(base.states).map((st) => cellsOf(base, st)), ...Object.keys(tip.states).map((st) => cellsOf(tip, st))].reduce((a, cells) => a + each(cells, 'sdk', (o) => { delete o.sdk; }), 0)],
  // ── commit A's handlers on data commit B wrote ──
  ['commit A answers differently on a version commit B published', 'DIFF-BASE-ON-TIP-DATA migrated_tip', (base) => each(cellsOf(base, 'migrated_tip'), 'payment_fingerprint', (o) => { o.payment_fingerprint = 'e'.repeat(64); })],
  ['commit A\'s public menu differs after commit B\'s rollback to a paired version', 'DIFF-BASE-ON-TIP-DATA rolled_paired', (base) => each(cellsOf(base, 'rolled_paired')['x_pizza | public menu'], 'dish_id', (o) => { o.dish_id = `${o.dish_id}x`; })],
  // ── identity ids, the random source, the version that priced ──
  ['an identity id that differs between two captures', 'DIFF-NONDETERMINISM', (base, tip) => each(cellsOf(tip, 'migrated_again')['la_musa | public menu'], 'dish_id', (o) => { o.dish_id = `${o.dish_id}x`; })],
  ['the order endpoints\' randomness pinned (every tracking token equal across two captures)', 'DIFF-STALE-ENTRY', (base, tip) => { const a = cellsOf(tip, 'migrated'); const b = cellsOf(tip, 'migrated_again'); let k = 0;
    for (const c of Object.keys(a)) { const pa = []; each(a[c], 'tracking_token', (o) => pa.push(o.tracking_token)); let i = 0; k += each(b[c], 'tracking_token', (o) => { o.tracking_token = pa[i]; i += 1; }); } return k; }],
  ['an order priced from another state\'s cached version', 'DIFF-PRICED-FROM-ACTIVE', (base, tip) => first(cellsOf(tip, 'drift'), 'order', (o) => { if (o.order && o.order.menu_version_id === '<x_pizza:v2>') { o.order.menu_version_id = '<x_pizza:v1>'; return true; } return false; })],
  ['commit B\'s public menu body differs from commit A\'s', 'DIFF-PUBLIC-MENU drift', (base, tip) => first(cellsOf(tip, 'drift')['x_pizza | public menu'], 'price', (o) => { if (Number.isFinite(o.price)) { o.price += 1; return true; } return false; })],
  // ── outages on migrated data ──
  ['a weekend-only dish accepted for a weekday during an outage', 'DIFF-OUTAGE-OPEN', (base, tip) => { const c = cellsOf(tip, 'migrated@fs_down')['x_pizza | weekend-only now on a weekday | online']; c.res.status = 200; return 1; }],
  ['commit B stores a different total during an outage', 'DIFF-OUTAGE migrated@gate_fail', (base, tip) => first(cellsOf(tip, 'migrated@gate_fail'), 'order', (o) => { if (o.order && Number.isFinite(o.order.total_cents)) { o.order.total_cents += 1; return true; } return false; })],
  ['commit B makes one more charge call on migrated data', 'DIFF-WRITES migrated', (base, tip) => { tip.states.migrated.meta.writes.hosted_charges += 1; return 1; }],
  // ── a version without its pair is never priced ──
  ['an order accepted on a version without its pair', 'DIFF-MISSING-PRICED today', (base, tip) => { const c = cellsOf(tip, 'today')['x_pizza | plain | cash']; c.res = { status: 200, json: { ok: true } }; return 1; }],
  ['the order refusal is not retryable', 'DIFF-MISSING-ROW populated', (base, tip) => { const c = cellsOf(tip, 'populated')['la_musa | plain | cash']; assert.strictEqual(c.res.json.retryable, true, 'the cell holds the row'); delete c.res.json.retryable; return 1; }],
  ['a quote fails hard instead of soft', 'DIFF-MISSING-ROW today', (base, tip) => { const c = cellsOf(tip, 'today')['x_pizza | plain | quoteOrder']; assert.strictEqual(c.status, 200, 'the cell holds the soft row'); c.status = 503; return 1; }],
  ['an order row stored for a refused request', 'DIFF-MISSING-STORED rolled_back', (base, tip) => { cellsOf(tip, 'rolled_back')['la_musa | plain | cash'].order = { total_cents: 1 }; return 1; }],
  ['a ledger row written while every response refused', 'DIFF-MISSING-ZERO-WRITES today', (base, tip) => { tip.states.today.meta.writes.ledger_alloc = 1; return 1; }],
  ['a charge called while every response refused', 'DIFF-MISSING-ZERO-WRITES populated', (base, tip) => { tip.states.populated.meta.writes.hosted_charges = 1; return 1; }],
  ['the public menu served for a version without its pair', 'DIFF-MISSING-MENU today', (base, tip) => { cellsOf(tip, 'today')['la_musa | public menu'] = { status: 200, endpoint: { dishes: [] } }; return 1; }],
  ['a version without its pair priced during an outage', 'DIFF-MISSING-PRICED today@fs_down', (base, tip) => { const cells = cellsOf(tip, 'today@fs_down'); const k = Object.keys(cells)[0]; cells[k].res.status = 200; return 1; }],
  // ── what the states hold, what commit B publishes, the draft save, the deleted comparison ──
  ['a mirror without the model counted as migrated', 'DIFF-META tip drift', (base, tip) => { tip.states.drift.meta.la_musa.mirror.extras_model = null; return 1; }],
  ['commit B\'s publication stores one more field', 'DIFF-B-PUBLISH-SAME', (base, tip) => { tip.states.migrated_tip.meta.x_pizza.stored.record_fields.push('zz_planted'); return 1; }],
  ['commit B refuses a draft that states the model', 'DIFF-DRAFT-SAVE', (base, tip) => { tip.states.migrated.meta.la_musa.draft_save = { status: 400, error: 'structure_unexplained' }; return 1; }],
  ['commit B still logs a pricing comparison', 'DIFF-B-NO-SHADOW', (base, tip) => { cellsOf(tip, 'migrated')['x_pizza | plain | cash'].res.shadow = [{ class: 'placement', outcome: 'equal' }]; return 1; }],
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
