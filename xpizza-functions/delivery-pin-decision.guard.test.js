'use strict';
// delivery-pin-decision.guard.test.js — the static guard the rollout CLI ships behind (PLAN-5f-pin-config-validator-rollout r1 §3):
// `canary_ok` cannot exist in a tree where the PIN decision still trusts a client header. The decision's two modules read the order
// snapshot's RESOLVED mode (entry-mode.js normalizes the body the snapshot is built from) and never the deployment evidence; and the
// setting has ONE validator (no second domain anywhere). Run: node delivery-pin-decision.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const code = (f) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');   // comments may name the old evidence

for (const f of ['delivery-pin.js', 'order-private.js', 'delivery-pin-config.js', 'delivery-pin-admin.js']) {
  assert.ok(!/client_deployment|clientHdr|x-client-deployment|CAPP_DEPLOYMENT|isAppDeployment/.test(code(f)), `🔴 ${f} reads the client's deployment evidence again`);
}
const dp = code('delivery-pin.js');
assert.ok(/const appDelivery = \(snap\) => !!snap && typeof snap === 'object' && snap\.mode !== 'direct' && snap\.order_type === 'delivery';/.test(dp), '🔴 appDelivery is the resolved-mode predicate');
assert.ok(/const decide = \(snapshot, cfg\) => appDelivery\(snapshot\) && /.test(dp), '🔴 decide() starts from appDelivery');
assert.ok(/DP\.appDelivery\(snap\)/.test(code('order-private.js')), '🔴 placementFields takes the same predicate');
ok('the PIN decision (delivery-pin.js, order-private.js) reads the snapshot\'s resolved mode, never a client header');

// ONE validator: the domain's numbers live in delivery-pin-config.js only
assert.ok(/PC\.effective\(raw\)/.test(dp) && !/isSafeInteger\(x\) && x >= 3 && x <= 10/.test(dp) && !/okCents/.test(dp), '🔴 the readers go through delivery-pin-config (no second copy of a domain check)');
for (const f of ['delivery-pin.js', 'delivery-pin-admin.js', 'order-private.js', 'delivery-pin-endpoints.js']) {
  assert.ok(!/\b(150000|2000000)\b/.test(code(f)) && !/>= ?3\b[^\n]*<= ?10\b/.test(code(f)), `🔴 ${f} restates the setting's domain`);
}
const admin = code('delivery-pin-admin.js');
assert.ok(!/function validate\(/.test(admin) && /PC\.parseRequest\(req\.body\)/.test(admin), '🔴 the writer has its own validator again');
ok('one validator: the writers and the readers take the domain from delivery-pin-config.js');

// the rollout node has exactly two writers, and the callable is not one of them
assert.ok(!/rollout:/.test(admin.slice(admin.indexOf('async function setDeliveryPinConfig'), admin.indexOf('return { getDeliveryPinConfig, setDeliveryPinConfig }'))), '🔴 setDeliveryPinConfig writes the rollout');
assert.ok(/next = \{[^\n]*rollout: \{ stage,/.test(admin.slice(admin.indexOf('async function setRolloutCore'))), '🔴 the stage is written by setRolloutCore');
const idx = code('index.js');
assert.ok(!/setRolloutCore/.test(idx), '🔴 the stage move is exported as a function: it is the owner\'s CLI only');
assert.ok(/makePinAdmin\(\{ verifyIdToken: \(t\) => getAuth\(\)\.verifyIdToken\(t\), getDatabase, readRegistry: \(\) => restaurantRegistry\(\)\.readNow\(\) \}\)/.test(idx), '🔴 the callable is wired with the FRESH registry read');
assert.ok(/await require\('\.\/delivery-pin-config-audit'\)\.projectPending\(db\);/.test(idx), '🔴 the daily sweep projects the pending audit payloads');
ok('the stage has one writer (the owner\'s CLI core), never an export; the callable gets the fresh registry; the sweep projects pending audit');

// no rules change: the three rules files this slice could touch are byte-identical to the base it was built on
{
  const cp = require('child_process'); const root = path.join(__dirname, '..');
  const BASE = fs.readFileSync(path.join(__dirname, 'tools', 'pin-rollout-base.txt'), 'utf8').trim();
  // asm16 assembly (advisor 12-02, cross-lane test fix): reviewed members change these three rules files; each is allowed ONLY at the
  // exact blob of their PURE composition — git merge-file of (asm16 tip before the member, main 7d63f41b3, the member), proven by
  // asm16-assembly/prove-rules.js (proofs/). Members composed here: B7 d6a7f4ba1 (5f) + payouts S5+S8 7f7052d4c (3a, one tip; proofs/rules-B7-S5-S8.json). One entry per file,
  // REPLACED (never accumulated) when another member composes in. Any other rules change stays red; never re-based to «whatever HEAD has».
  // REPLACED (advisor 12-03) by 3a payouts S11 #599 fold: the asm16 composition (4d8b46a6b / 68a796bc4 / a86683101) + ONLY the index-only
  // node ledger_settings/payees/log .indexOn ["payee","rid"] (proof: D4c-grill/NOTE-payouts-s11-fold-rules-pin.diff); 2e re-proves at compose.
  // REPLACED (3a payouts S8b, r5 §8 / Codex #613-6): the S11 FINAL blobs (fff47833 / 01beec61 / 6611fdc5) + ONLY the index-only node
  // ledger/payout/fiscal_queue .indexOn ["tried_at"] (proof: D4c-grill/NOTE-payouts-s8b-rules-pin.diff); 2e re-proves at compose.
  // REPLACED (3a payouts S10, the attribution lock commit): the S8b FINAL blobs (ad812ed2 / b5b97204 / 36b03b15) + ONLY the
  // orders/{id}/delivered_by_uid .validate lock (proof: D4c-grill/NOTE-payouts-s10-rules-pin.diff part 1); 2e re-proves at compose.
  // REPLACED (3a payouts S10 itself): the lock blobs + ONLY the server-only disputes/* + dispute_uploads/* nodes (.read/.write false,
  // .indexOn) (proof: D4c-grill/NOTE-payouts-s10-rules-pin.diff part 2); 2e re-proves at compose.
  const B7_RULES = {
    // REPLACED (asm18, 2e): the asm17 composition + PAYOUTS S7–S10 / one-clock (3a, ace46d42b: payout-batch, dispute and
    // orders/*/delivered_by_uid lock nodes; proof D4c-grill/asm18-assembly/proofs/rules-asm18-3a.json) + G6 S3 (5f, 925eb355f: admin_ops,
    // server-only). Proven the PURE merge-file(ours 81f8fcd5e, base 0ba19b623 = the true merge-base, 5f 925eb355f) == staged:
    // proofs/rules-asm18-5f.json; the narrow files equal tools/f2-narrow-rules.js --write. The asm18-3a blobs (f205b839 / acf9f811 /
    // b868d509) and 5f's LANE blobs (09685d35 / 4abb2a51 / ef52ddd6) are retired.
    // REPLACED (3a merit group, M1 rewards r4 §1): the asm18 blob 190391d6 + ONLY the merit_rewards node (dispatcher read, .write false)
    // (proof: D4c-grill/NOTE-merit-rewards-rules-pin.diff); 2e re-proves at compose.
    // REPLACED (3a merit group slot, M0–M2): the narrow files are NOT unchanged — tools/f2-narrow-rules.js --write of the pinned canonical
    // d39e6171 adds ONLY the same merit_rewards node to each (proof: D4c-grill/NOTE-merit-rewards-narrow-pin.diff; tools/f2-narrow-rules.test.js).
    // REPLACED (3a min-version gate, PLAN-driver-min-version-gate r2): the asm18 blobs above (190391d6 / 442bb543 / 8cb94330) + ONLY
    // the driver_build/{uid} node (own-uid live-shift build report) and the config/driver_min_version .validate (positive integer);
    // narrow files = tools/f2-narrow-rules.js --write (proof: D4c-grill/NOTE-min-version-rules-pin.diff); 2e re-proves at compose.
    // COMPOSED (asm20 step 5, 2e re-proof): the merged files carry BOTH layers. min-version's lines onto the merit side are byte-identical
    // to its lines onto 1402a9a81, the merit side's delta vs 1402a9a81 is unchanged since step 3 (cost touches no rules), and
    // tools/f2-narrow-rules.js --write reproduces the merged narrow files byte-for-byte.
    'xpizza-reference/database.rules.json': '150500a048492e44f1d9fb78477d93018a98ca83',
    'xpizza-reference/f2-narrow/N-full.rules.json': '981d4be3ebb9420c2ba555307b02f1f684135ee7',
    'xpizza-reference/f2-narrow/N-human.rules.json': 'd11d4c19412339203fb5cfc44a1f991e76067fb6',
  };
  for (const f of ['xpizza-reference/database.rules.json', 'xpizza-reference/f2-narrow/N-full.rules.json', 'xpizza-reference/f2-narrow/N-human.rules.json']) {
    const base = cp.execFileSync('git', ['show', `${BASE}:${f}`], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 27 });
    const disk = fs.readFileSync(path.join(root, f), 'utf8');
    if (disk === base) continue;
    const blob = cp.execFileSync('git', ['hash-object', '--stdin'], { cwd: root, input: disk, encoding: 'utf8' }).trim();
    assert.strictEqual(blob, B7_RULES[f], `🔴 ${f} differs from ${BASE} and is not the reviewed members' composed blob: this slice changes no rule`);
  }
  ok(`no rules change: the three rules files are byte-identical to ${BASE}, or exactly the reviewed members' composed blob`);
}
// the slice's inverse for index.js (consumed by the own pins of the per-site layers that landed before it: entry-mode, psweep, bdisc)
{
  const INV = require('./tools/pinrollout-module-inverse'); const cp = require('child_process');
  const raw = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const base = cp.execFileSync('git', ['show', `${INV.BASE}:xpizza-functions/index.js`], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 27 });
  assert.notStrictEqual(raw, base, 'non-vacuity — index.js carries the pin-rollout edits');
  assert.strictEqual(INV.unapplyPinRollout('index.js', require('./tools/p2aiso-module-inverse').unapplyP2aIsoModule('index.js', require('./tools/payouts-module-inverse').unapplyPayouts('index.js', require('./tools/g6s1-module-inverse').unapplyG6S1('index.js', require('./tools/s1-module-inverse').unapplyS1Admission('index.js', require('./tools/d9-inverse').unapplyD9('index.js', require('./tools/merit-index-inverse').unapplyMeritIndex('index.js', require('./tools/gcp-cost-p1a-inverse').unapplyGcpCostP1a('index.js', require('./tools/minver-inverse').unapplyMinVersion('index.js', require('./tools/duid-inverse').unapplyDuidGate('index.js', raw)))))))))), base, `🔴 index.js minus the pin-rollout hunks is not ${INV.BASE}:index.js`);
  for (const h of INV.HUNKS) { const k = Math.floor(h.now.length / 2); assert.throws(() => INV.unapplyPinRollout('index.js', raw.replace(h.now, h.now.slice(0, k) + '\u0000' + h.now.slice(k + 1))), /occurs 0 times/, '🔴 a byte inside a hunk is not noticed'); }
  ok(`index.js minus the ${INV.HUNKS.length} pin-rollout hunks is ${INV.BASE}:index.js byte-for-byte; a changed byte is refused`);
}
console.log(`delivery-pin-decision.guard: OK (${n})`);
