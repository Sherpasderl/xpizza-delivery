'use strict';
// PLATFORM F2 Q1 (PLAN-F2-query-rules §1.5–1.7) — the narrow-rules transform's CONTRACT. Run: node tools/f2-narrow-rules.test.js
// Pure + deterministic; changes ONLY the allowlisted leaves; refuses a drifted source expression; every other leaf byte-equal;
// variants N-human / N-full; R-pre = the input; R-post = an alias of N-human; every artifact passes the device-exclusion guard
// (N-full with exactly its pinned device alternative).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const N = require('./f2-narrow-rules');
const { violations } = require('../device-exclusion.guard.test.js');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const BASE = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'xpizza-reference', 'database.rules.json'), 'utf8'));
const deepFreeze = (o) => { if (o && typeof o === 'object') { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; };
const leaves = (rules) => { const out = new Map(); (function w(x, p) { for (const [k, v] of Object.entries(x)) { if (k.startsWith('.')) out.set(`${p}/${k}`, JSON.stringify(v)); else if (v && typeof v === 'object') w(v, `${p}/${k}`); } })(rules, ''); return out; };

// ── purity + determinism ──
const frozen = deepFreeze(JSON.parse(JSON.stringify(BASE)));
const a = N.narrow(frozen, 'N-human'); const b = N.narrow(frozen, 'N-human');
assert.strictEqual(JSON.stringify(a), JSON.stringify(b), 'deterministic');
assert.strictEqual(JSON.stringify(frozen), JSON.stringify(BASE), 'the input is unmodified');
ok('pure (a deep-frozen input works and is unchanged) and deterministic');

// ── only the allowlisted leaves change ──
for (const variant of ['N-human', 'N-full']) {
  const out = N.narrow(BASE, variant);
  const L0 = leaves(BASE.rules); const L1 = leaves(out.rules);
  const changed = [...new Set([...L0.keys(), ...L1.keys()])].filter((k) => L0.get(k) !== L1.get(k)).sort();
  assert.deepStrictEqual(changed, [...N.CHANGED_LEAVES(variant)].sort(), `${variant}: exactly the allowlisted leaves change`);
}
ok(`only the allowlisted leaves change (N-human ${N.CHANGED_LEAVES('N-human').length}, N-full ${N.CHANGED_LEAVES('N-full').length}); every other leaf (validators, indexes, payment protection, driver writes, Q0 exclusions) byte-equal`);

// ── rules hardening (PLAN-rules-driver-terminal-hardening r1.1 §2.3): the order-status VALIDATOR is narrowed like its grant ──
{
  const GLOBAL_KITCHEN = "root.child('kitchen').child(auth.uid).exists()";
  const SCOPED = "root.child('restaurants').child(root.child('orders').child($order_id).child('restaurant_id').val()).child('kitchen_staff').child(auth.uid).exists()";
  const v0 = BASE.rules.orders.$order_id.status['.validate'];
  assert.ok(typeof v0 === 'string' && v0.includes(GLOBAL_KITCHEN), 'RH-F2-PREMISE the canonical status .validate exists and carries the global kitchen exemption');
  assert.ok(BASE.rules.orders.$order_id.status['.write'].includes("&& (newData.exists() || root.child('dispatchers').child(auth.uid).exists() || " + GLOBAL_KITCHEN + ')'), 'RH-F2-PREMISE the canonical status .write carries the delete conjunct');
  for (const variant of ['N-human', 'N-full']) {
    assert.ok(N.CHANGED_LEAVES(variant).includes('/orders/$order_id/status/.validate'), `RH-F2-VALIDATE-CHANGED ${variant}`);
    const st = N.narrow(BASE, variant).rules.orders.$order_id.status;
    for (const leaf of ['.write', '.validate']) {
      assert.ok(!st[leaf].includes(GLOBAL_KITCHEN), `RH-F2-NO-GLOBAL-KITCHEN ${variant} ${leaf}`);
      assert.ok(st[leaf].includes(SCOPED), `RH-F2-SCOPED-KITCHEN ${variant} ${leaf}`);
    }
    assert.strictEqual(st['.validate'], v0.replaceAll(GLOBAL_KITCHEN, `(root.child('orders').child($order_id).child('restaurant_id').isString() && ${SCOPED})`), `RH-F2-VALIDATE-EXACT ${variant}`);
  }
  const dv = JSON.parse(JSON.stringify(BASE)); dv.rules.orders.$order_id.status['.validate'] += ' && true';
  assert.throws(() => N.narrow(dv, 'N-human'), /source drift at \/orders\/\$order_id\/status\/\.validate/, 'RH-F2-VALIDATE-DRIFT');
  ok('rules hardening: the status .validate is a pinned changed leaf; its kitchen exemption (and the .write delete conjunct\'s) narrows to the order\'s restaurant kitchen_staff in N-human and N-full; drift refused');
}

// ── source drift is refused ──
const drift = JSON.parse(JSON.stringify(BASE)); drift.rules.orders['.read'] += ' && true';
assert.throws(() => N.narrow(drift, 'N-human'), /source drift at \/orders\/\.read/);
const pre = JSON.parse(JSON.stringify(BASE)); pre.rules.orders.$order_id['.read'] = 'auth != null';
assert.throws(() => N.narrow(pre, 'N-human'), /source drift at \/orders\/\$order_id\/\.read/, 'a leaf expected ABSENT that exists is drift too');
assert.throws(() => N.narrow(BASE, 'N-bogus'), /unknown variant/);
ok('a drifted source expression (changed, or present where ABSENT was pinned) is REFUSED; an unknown variant is refused');

// ── variants ──
const H = N.narrow(BASE, 'N-human'); const F = N.narrow(BASE, 'N-full');
assert.ok(!JSON.stringify(H).includes("child('managers')") && JSON.stringify(F).includes("child('managers')"), 'managers only in N-full');
assert.ok(!JSON.stringify(H).includes('auth.token.handheld === true') && JSON.stringify(F).includes('auth.token.handheld === true'), 'the device clause only in N-full');
assert.strictEqual(JSON.stringify(N.narrow(BASE, 'R-post')), JSON.stringify(H), 'R-post is an alias of N-human');
assert.strictEqual(JSON.stringify(N.narrow(BASE, 'R-pre')), JSON.stringify(BASE), 'R-pre is the input (base + Q0 + indexes)');
// premise: the Q1 indexes are in the base — plus TRACKER FIXES' three terminal-timestamp indexes (tracker-reconcile discovery, codex r2 P2-1)
// — plus LEDGER S4's three nightly-rebuild window indexes (PLAN-5f-ledger-shadow-s1-r3 §3: refunded_at, fulfilled_offline_at, extra_payment_review)
// — plus S-3's deletion discovery index (PLAN-capp-C1-account-deletion r3 §4.2: customer_uid)
assert.deepStrictEqual(BASE.rules.orders['.indexOn'], ['status', 'created_at', 'order_type', 'restaurant_id', 'delivered_by_driver_uid', 'delivered_by_uid', 'delivered_at', 'cancelled_at', 'completed_at', 'refunded_at', 'fulfilled_offline_at', 'extra_payment_review', 'customer_uid'], 'premise: Q1 indexes (+ the tracker terminal-timestamp indexes) are in the base');
ok('variants: managers + device clause only in N-full; R-post === N-human; R-pre === base (+Q0 +indexes)');

// ── S1 + G2 (PLAN-2e-S1-G2-rules-r1; convergence r9 §3-S, §3-R G2 gap, §8.6) ──
{
  const G = "auth != null && auth.token.handheld !== true && auth.token.customer !== true && root.child('driver_accounts').child(auth.uid).child('deactivated').val() !== true";
  const DISP = "root.child('dispatchers').child(auth.uid).exists()";
  const CONTROL = "auth.token.handheld === true && auth.token.customer !== true && auth.token.rid === $rid && auth.token.rid.length > 0 && root.child('restaurants').child(auth.token.rid).child('handhelds').child(auth.uid).child('kind').val() === 'handheld' && root.child('restaurants').child(auth.token.rid).child('handhelds').child(auth.uid).child('revoked').val() === false";
  assert.strictEqual(BASE.rules.drivers['.read'], G, 'S1-PREMISE the base /drivers read is the global staff read G');
  assert.ok(!('.read' in (BASE.rules.drivers.$driver_id || {})) && !(BASE.rules.order_control && BASE.rules.order_control.$rid), 'S1-PREMISE no per-driver read and no order_control/$rid in the base');
  for (const [variant, R] of [['N-human', H], ['N-full', F]]) {
    assert.strictEqual(R.rules.drivers['.read'], `${G} && ${DISP}`, `S1-DRIVERS-LIST ${variant}: the whole /drivers list is dispatchers only`);
    assert.strictEqual(R.rules.drivers.$driver_id['.read'], `${G} && (${DISP} || auth.uid === $driver_id)`, `S1-DRIVER-SELF ${variant}: a driver reads only its own record`);
    for (const leaf of ['/drivers/.read', '/drivers/$driver_id/.read']) assert.ok(N.CHANGED_LEAVES(variant).includes(leaf), `S1-CHANGED ${variant} ${leaf}`);
  }
  assert.ok(!('$rid' in H.rules.order_control), 'G2-CONTROL-ABSENT-N-HUMAN: N-human has no order_control/$rid node at all (no device read, no empty node)');
  assert.ok(!N.CHANGED_LEAVES('N-human').includes('/order_control/$rid/.read'), 'G2-CONTROL-NOT-CHANGED-N-HUMAN');
  assert.strictEqual(F.rules.order_control.$rid['.read'], CONTROL, 'G2-CONTROL-N-FULL: the device reads its OWN registered, non-revoked rid only');
  assert.strictEqual(F.rules.order_control['.read'], BASE.rules.order_control['.read'], 'G2-CONTROL-PARENT: the dispatcher grant on order_control/.read is unchanged');
  assert.deepStrictEqual(N.DEVICE_ALTERNATIVES.map((d) => d.leaf), ['/orders/.read', '/order_control/$rid/.read'], 'G2-DEVICE-ALTERNATIVES: exactly the two pinned device leaves');
  assert.strictEqual(N.DEVICE_ALTERNATIVES.find((d) => d.leaf === '/order_control/$rid/.read').alternative, CONTROL, 'G2-DEVICE-ALTERNATIVE-EXACT');
  const dd = JSON.parse(JSON.stringify(BASE)); dd.rules.drivers['.read'] += ' && true';
  assert.throws(() => N.narrow(dd, 'N-human'), /source drift at \/drivers\/\.read/, 'S1-DRIVERS-DRIFT');
  const dc = JSON.parse(JSON.stringify(BASE)); dc.rules.order_control.$rid = { '.read': 'auth != null' };
  assert.throws(() => N.narrow(dc, 'N-full'), /source drift at \/order_control\/\$rid\/\.read/, 'G2-CONTROL-DRIFT: a base order_control/$rid read is drift');
  ok('S1/G2: /drivers list = dispatchers, a driver reads only itself (both variants); order_control/$rid device read in N-full ONLY, exact, pinned in DEVICE_ALTERNATIVES; drift refused');
}

// ── every artifact satisfies the device-exclusion contract (N-full with exactly its pinned device alternative) ──
assert.deepStrictEqual(violations(H.rules), [], 'N-human passes the guard with no device alternative');
assert.deepStrictEqual(violations(F.rules, N.DEVICE_ALTERNATIVES), [], 'N-full passes with its pinned device alternative');
assert.ok(violations(F.rules).length > 0, 'non-vacuity: N-full WITHOUT the pinned device list fails (the device clause is a real alternative)');
for (const [k, v] of leaves(F.rules)) if (k.endsWith('/.read') || k.endsWith('/.write')) assert.ok(!/\?/.test(String(v).replace(/'[^']*'/g, '')), `no ternary in ${k}`);
ok('N-human and N-full both satisfy the Q0 per-alternative device contract; N-full only with its pinned device alternative; no ternaries');

// ── the committed artifacts match the transform ──
for (const [variant, file] of [['N-human', 'N-human.rules.json'], ['N-full', 'N-full.rules.json']]) {
  const p = path.join(__dirname, '..', '..', 'xpizza-reference', 'f2-narrow', file);
  assert.ok(fs.existsSync(p), `committed artifact ${file} exists`);
  assert.strictEqual(fs.readFileSync(p, 'utf8'), N.serialize(N.narrow(BASE, variant)), `${file} equals narrow(base, '${variant}') — regenerate with: node tools/f2-narrow-rules.js --write`);
}
ok('the committed artifacts xpizza-reference/f2-narrow/{N-human,N-full}.rules.json equal the transform of the current base');

console.log(`f2-narrow-rules: OK (${n})`);
