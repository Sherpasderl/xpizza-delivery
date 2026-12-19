'use strict';
// G6 S3 (owner 2026-12-07, Codex #712) — NO OP STEP WRITES AROUND THE DEADLINE CHECK.
// branch-store.js closes every «a holder past its lease writes late» case with ONE mechanism: `fresh` (renew-and-verify the lease,
// then the deadline check) on the line right before the write. That holds only while EVERY write of EVERY op step has it, so
// this guard reads the STEPS object and requires, for each line that writes to the database:
//   the previous code line (comments and blank lines skipped) is `if (!(await fresh(db, op, callId, clk…))) return …` — or
//   `if (!(await guard())) return …` where the step defines `guard` as exactly that call.
// «Previous line, a single-line `if … return`» means: same block, nothing awaited in between.
// And so a NEW helper cannot hide a write, every awaited callee in STEPS must be on one of the lists below (reader / lock /
// writer / a local closure whose own body is checked by this same scan) — an unknown one fails until it is classified.
// Run: node branches/branch-store-fresh.guard.test.js
const assert = require('assert');
const { readFileSync } = require('fs');
const { join } = require('path');

const WRITES = [/\btxn\(db,/, /\bremoveOwned\(db,/, /\bremoveIfSame\(db,/, /\bCLAIMS\.claimId\(/, /\bCLAIMS\.releaseClaim\(/, /\bCLAIMS\.retireClaim\(/, /\.transaction\(/, /\.set\(/, /\.update\(/, /\.remove\(/, /\.push\(\)/, /\bfx\.(closeCatalog|closeRoster|settleRoster|revokeDevices|tombstoneProjection|removeConfig)\(/];   // fx.* (B13 S5b): delete_brand's effects outside this store — writes like any other
const FRESH = /^\s*if \(!\(await (fresh\(db, op, callId, clk(, [^()]*(\{[^()]*\})?[^()]*)?\)|guard\(\))\)\) return\b/;
const GUARD_DEF = 'const guard = () => fresh(db, op, callId, clk);';
// every awaited callee inside STEPS — the lock's own fenced transactions, readers, the writers above, and the steps' closures
const READERS = ['val', 'branchNameTaken', 'CLAIMS.seeded', 'CLAIMS.ownsClaim', 'CLAIMS.incOf', 'boundOf', 'readinessFacts', 'READY.branchFacts', 'READY.evaluateReadiness', 'liveOrders', 'renamed', 'anyOrders', 'fx.catalogPublished'];
const LOCK = ['fresh', 'guard', 'fail', 'finish'];
const WRITERS = ['txn', 'removeOwned', 'removeIfSame', 'CLAIMS.releaseClaim', 'CLAIMS.retireClaim', 'db.ref', 'fx.closeCatalog', 'fx.closeRoster', 'fx.settleRoster', 'fx.closeDevices', 'fx.openDevices', 'fx.revokeDevices', 'fx.tombstoneProjection', 'fx.removeConfig'];
const CLOSURES = ['claim', 'undoCreate', 'refuse', 'untouched', 'reopen'];   // reopen (B13 S5b): the brand delete's undo of the shut device registries — defined inside STEPS, so its body is under this scan;   // untouched (G6 S5a, Codex #914 / #920): each activation step's READ of its own first target — defined inside STEPS, so its body is under this scan
// B5: the pricing admission (admitOnce, defined above STEPS) is the one helper a step awaits that writes outside STEPS; its own
// body is held to the same rule below (ADMIT-ONCE-FRESH), so naming it here hides nothing
const HELPERS = ['admitOnce'];
const KNOWN = new Set([...READERS, ...LOCK, ...WRITERS, ...CLOSURES, ...HELPERS]);

const isCode = (l) => l.trim() !== '' && !l.trim().startsWith('//');
// THE CHECK, as a function, so the probes below exercise this code
function unguarded(src) {
  const a = src.indexOf('const STEPS = {'); const b = src.indexOf('// ── public writers');
  if (a < 0 || b < a) return ['the STEPS object was not found'];
  const lines = src.slice(a, b).split('\n'); const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    if (!isCode(l)) continue;
    for (const m of l.matchAll(/await ([A-Za-z_.]+)\(/g)) if (!KNOWN.has(m[1])) out.push(`unclassified awaited call ${m[1]}(): ${l.trim().slice(0, 90)}`);
    if (/\bguard\b/.test(l) && /const guard\b/.test(l) && !l.includes(GUARD_DEF)) out.push(`guard is not fresh: ${l.trim().slice(0, 90)}`);
    if (!WRITES.some((w) => w.test(l))) continue;
    let j = i - 1; while (j >= 0 && !isCode(lines[j])) j -= 1;
    if (!(j >= 0 && FRESH.test(lines[j]))) out.push(`write with no fresh() on the line before: ${l.trim().slice(0, 90)}`);
  }
  return out;
}

const src = readFileSync(join(__dirname, 'branch-store.js'), 'utf8');
assert.deepStrictEqual(unguarded(src), [], '🔴 FRESH-BEFORE-EVERY-WRITE: an op step writes without the deadline check right before it');
const writes = src.slice(src.indexOf('const STEPS = {'), src.indexOf('// ── public writers')).split('\n').filter((l) => isCode(l) && WRITES.some((w) => w.test(l))).length;
assert.ok(writes >= 30, `🔴 FRESH-BEFORE-EVERY-WRITE: the scan saw only ${writes} writes — it no longer reads the op steps`);
// `fresh` itself: the renewal AND the deadline, nothing else
assert.ok(src.includes('const fresh = async (db, op, callId, clk, step, plan) => (await renew(db, op, callId, clk, step, plan)) && inTime(op, clk);'), '🔴 FRESH-IS-RENEW-AND-DEADLINE: fresh is no longer the renewal plus the deadline check');
assert.ok(src.includes('const inTime = (op, clk) => clk() <= op.lease.until - MARGIN_MS;'), '🔴 FRESH-IS-RENEW-AND-DEADLINE: the deadline is no longer lease.until − MARGIN_MS on the holder\'s clock');
console.log(`  ✓ 1 every write of every op step (${writes}) is made right after fresh(); every awaited call is classified`);

// B5 ADMIT-ONCE-FRESH: admitOnce's body — its one effect (PRICING_ADMIT.admit) sits on the line right after fresh(), its plan write IS a
// fresh() call, and it awaits nothing else but fail()
function admitUnguarded(text) {
  const a = text.indexOf('async function admitOnce(db, op, callId, clk) {'); const b = a < 0 ? -1 : text.indexOf('\n}\n', a);
  if (a < 0 || b < 0) return ['admitOnce was not found'];
  const lines = text.slice(a, b).split('\n'); const out = [];
  for (let i = 1; i < lines.length; i += 1) {
    const l = lines[i]; if (!isCode(l)) continue;
    for (const m of l.matchAll(/await ([A-Za-z_.]+)\(/g)) if (!['fresh', 'PRICING_ADMIT.admit'].includes(m[1])) out.push(`unclassified awaited call ${m[1]}(): ${l.trim().slice(0, 90)}`);
    if (/\brenew\(/.test(l)) out.push(`a bare renew: ${l.trim().slice(0, 90)}`);
    if (!/PRICING_ADMIT\.admit\(/.test(l) && !WRITES.some((w) => w.test(l))) continue;
    let j = i - 1; while (j >= 0 && !isCode(lines[j])) j -= 1;
    if (!(j >= 0 && FRESH.test(lines[j]))) out.push(`write with no fresh() on the line before: ${l.trim().slice(0, 90)}`);
  }
  if (!lines.some((l) => /PRICING_ADMIT\.admit\(/.test(l))) out.push('the admission write was not found');
  return out;
}
assert.deepStrictEqual(admitUnguarded(src), [], '🔴 ADMIT-ONCE-FRESH: the pricing admission writes without the deadline check right before it');
assert.ok(/write with no fresh/.test(admitUnguarded(src.replace("  if (!(await fresh(db, op, callId, clk))) return LOST;\n  if (!(await PRICING_ADMIT", "  if (!(await PRICING_ADMIT")).join('\n')), '🔴 ADMIT-ONCE-FRESH: the scan misses an admission with its fresh() removed');
assert.ok(/a bare renew/.test(admitUnguarded(src.replace("if (!(await fresh(db, op, callId, clk, null, { ...plan, admit: 'done' }))) return LOST;", "if (!(await renew(db, op, callId, clk, null, { ...plan, admit: 'done' }))) return LOST;")).join('\n')), '🔴 ADMIT-ONCE-FRESH: the scan misses a bare renew');
console.log('  ✓ 1b admitOnce (B5): the admission is made right after fresh(), its plan write is a fresh() call, no bare renew');

// probes: the check sees each way around it
const wrap = (body) => `const STEPS = {\n  async x(db, op, callId, clk) {\n${body}\n  },\n};\n// ── public writers\n`;
const P = [
  ['a write after a read', '    if (!(await fresh(db, op, callId, clk))) return LOST;\n    const d = await val(db, `a`);\n    await txn(db, `a`, () => 1);', /write with no fresh/],
  ['a write right after a block', '    if (x) {\n      if (!(await fresh(db, op, callId, clk))) return LOST;\n    }\n    await txn(db, `a`, () => 1);', /write with no fresh/],
  ['a bare renew before the write', '    if (!(await renew(db, op, callId, clk))) return LOST;\n    await txn(db, `a`, () => 1);', /unclassified awaited call renew|write with no fresh/],
  ['a guard that is not fresh', '    const guard = () => renew(db, op, callId, clk);\n    if (!(await guard())) return LOST;\n    await txn(db, `a`, () => 1);', /guard is not fresh/],
  ['a raw SDK write', '    await db.ref(`a`).set(1);', /write with no fresh/],
  ['a second write on one check', '    if (!(await fresh(db, op, callId, clk))) return LOST;\n    await txn(db, `a`, () => 1);\n    await removeIfSame(db, `b`, 1);', /write with no fresh/],
  ['a new helper', '    if (!(await fresh(db, op, callId, clk))) return LOST;\n    await writeSomething(db, 1);', /unclassified awaited call writeSomething/],
];
for (const [what, body, re] of P) assert.ok(unguarded(wrap(body)).some((f) => re.test(f)), `🔴 PROBE ${what}: not flagged`);
assert.deepStrictEqual(unguarded(wrap('    if (!(await fresh(db, op, callId, clk, \'planned\', { rids }))) return LOST;\n    // a comment\n    const w = await txn(db, `a`, () => 1);\n    const guard = () => fresh(db, op, callId, clk);\n    if (!(await guard())) return { ok: false };\n    return CLAIMS.claimId(db, 1);')), [], '🔴 PROBE control: a guarded step is flagged');
console.log(`  ✓ 2 ${P.length} probes (a read in between, a block in between, a bare renew, a weaker guard, a raw write, two writes on one check, an unknown helper) are each flagged; the control passes`);
console.log('\nbranch-store-fresh.guard: OK (2)');
