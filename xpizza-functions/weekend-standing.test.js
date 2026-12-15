'use strict';
const { withPath } = require('./test/_ref-path');   // the SDK's path API on fake refs
/**
 * B12b commit 2 · Codex #890 P1 (advisor ruling 2026-12-15) — THE WEEKEND DECLINE NEEDS A POSITIVELY FRESH CLASSIFICATION.
 *
 * The card weekend check answers 400 weekend_only (a decline) only for a NEW admission. The classifier's `willIssueFreshUrl: true`
 * also covers states where nothing is positively known (a referenced attempt whose record is missing, an unrecognised hosted_state),
 * which the menu / choices / extras gates rightly refuse as retryable. A decline is not retryable, so the weekend check reads a
 * second, positive answer from the SAME classification — `admissionStanding(cls)`:
 *   'fresh'     no order · an order with no attempt · a 'created' attempt whose KNOWN expiry is past the callback grace
 *   'existing'  the classifier's own non-fresh outcomes (reuse, in_progress, already_paid, closed, conflict)
 *   'unknown'   everything else, including an object the classifier did not produce ⇒ 503 menu_updating + Retry-After at the handler
 *
 *   WS-FRESH      the three certain states, from the real acquire writer
 *   WS-EXISTING   the classifier's non-fresh outcomes
 *   WS-UNKNOWN    missing referenced attempt · unrecognised hosted_state · failed_create · 'created' with no URL (unexpired, and with no expiry)
 *   WS-FORGED     {} · null · a look-alike { willIssueFreshUrl: true } · a spread copy of a certain result ⇒ 'unknown' (the marker cannot be forged)
 *   WS-CANONICAL  a canonical-tagged order keeps its standing through the bindingFormat copy — in catalog/d4b-bindings.test.js, on its real canonical record
 *   WS-PARITY     the classifier's result objects are BYTE-IDENTICAL to the pre-marker ones (own keys, JSON), so every other gate
 *                 (order control, menu, choices, extras, payer email) answers exactly as before
 * The handler side (503, never weekend_only) is test/weekend-existing-attempt.emulator.test.js (WE-MISSING, WE-MYSTERY, WE-MALFORMED).
 * Run: node weekend-standing.test.js
 */
const assert = require('assert');
const HC = require('./pixelpay-hosted-charge');
const { acquireHostedAttempt, classifyHostedAttempt } = HC;
const OCS = require('./order-control-state');
const GI = require('./catalog/group-intake');
const PE = require('./payer-email');

function makeDb(initial = {}) {
  const root = JSON.parse(JSON.stringify(initial));
  const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
  const getAt = (p) => { if (!p) return root; let n = root; for (const k of p.split('/')) { if (n == null) return null; n = n[k]; } return n === undefined ? null : n; };
  const setAt = (p, val) => { const a = p.split('/'); let n = root; for (let i = 0; i < a.length - 1; i++) { if (n[a[i]] == null || typeof n[a[i]] !== 'object') n[a[i]] = {}; n = n[a[i]]; } const l = a[a.length - 1]; if (val === null) delete n[l]; else n[l] = val; };
  const ref = (p = '') => (withPath({
    async once() { return { val: () => clone(getAt(p)) }; },
    async transaction(fn) { fn(null); const cur = clone(getAt(p)); const nx = fn(cur); if (nx === undefined) return { committed: false, snapshot: { val: () => cur } }; setAt(p, clone(nx)); return { committed: true, snapshot: { val: () => clone(getAt(p)) } }; },
    async update(patch) { if (!p) { for (const [k, v] of Object.entries(patch)) setAt(k, clone(v)); return; } setAt(p, Object.assign({}, getAt(p) || {}, clone(patch))); },
    async set(v) { setAt(p, clone(v)); },
    async remove() { setAt(p, null); },
  }, p));
  return { ref, getAt };
}

const NOW = 1_000_000_000;
const GRACE = 15 * 60 * 1000;
const FP = 'fp-abc';
const PENDING = { order_id: 'O1', status: 'pending_payment', payment_status: 'pending', payment_method: 'online', total: 299, total_cents: 29900 };

// The REAL writer makes the order and its attempt ('creating'); a state is then reached by the one write its real path makes.
async function world(patch) {
  const db = makeDb({});
  const acq = await acquireHostedAttempt(db, 'O1', PENDING, FP, NOW, [], () => 'AT1', () => 'TOK1');
  assert.strictEqual(acq.outcome, 'claimed', 'the real acquire claims a fresh attempt');
  const at = db.getAt('orders/O1/active_attempt_id');
  assert.strictEqual(typeof at, 'string');
  if (patch) await patch(db, at);
  return db;
}
const created = (extra) => async (db, at) => db.ref(`payment_attempts/${at}`).update({ hosted_state: 'created', hosted_checkout_url: 'https://pay/X', updated_at: NOW, ...extra });   // index.js persistCreated's write
const state = (st) => async (db, at) => db.ref(`payment_attempts/${at}`).update({ hosted_state: st });

const STATES = [
  // name, how it is reached, standing, the classifier's result BEFORE the marker existed (byte-identical pin)
  ['no order', null, 'fresh', { willIssueFreshUrl: true }],
  ['an order with no attempt', async (db) => db.ref('orders/O1').update({ active_attempt_id: null }), 'fresh', { willIssueFreshUrl: true }],
  ['created, known expiry past the grace', created({ hosted_expires_at: NOW - GRACE - 1 }), 'fresh', { willIssueFreshUrl: true }],
  ['live created checkout', created({ hosted_expires_at: NOW + 10000 }), 'existing', { willIssueFreshUrl: false, outcome: 'reuse' }],
  ['creating', async () => {}, 'existing', { willIssueFreshUrl: false, outcome: 'in_progress' }],
  ['created, expired inside the grace', created({ hosted_expires_at: NOW - 1 }), 'existing', { willIssueFreshUrl: false, outcome: 'in_progress' }],
  ['created, expiry exactly at the end of the grace', created({ hosted_expires_at: NOW - GRACE }), 'existing', { willIssueFreshUrl: false, outcome: 'in_progress' }],
  ['created with a URL and no known expiry', created({ hosted_expires_at: null }), 'existing', { willIssueFreshUrl: false, outcome: 'in_progress' }],
  ['attempt paid', state('paid'), 'existing', { willIssueFreshUrl: false, outcome: 'already_paid' }],
  ['order confirmed', async (db) => db.ref('orders/O1').update({ payment_status: 'confirmed' }), 'existing', { willIssueFreshUrl: false, outcome: 'already_paid' }],
  ['attempt voided', state('voided'), 'existing', { willIssueFreshUrl: false, outcome: 'closed' }],
  ['order cancelled', async (db) => db.ref('orders/O1').update({ status: 'cancelled' }), 'existing', { willIssueFreshUrl: false, outcome: 'closed' }],
  ['another cart on the order (binding conflict)', async (db) => db.ref('orders/O1').update({ payment_fingerprint: 'OTHER' }), 'existing', { willIssueFreshUrl: false, outcome: 'conflict' }],
  ['a referenced attempt whose record is MISSING', async (db, at) => db.ref(`payment_attempts/${at}`).remove(), 'unknown', { willIssueFreshUrl: true }],
  ['an UNRECOGNISED hosted_state', state('mystery'), 'unknown', { willIssueFreshUrl: true }],
  ['failed_create', state('failed_create'), 'unknown', { willIssueFreshUrl: true }],
  ['created, unexpired, with no URL', async (db, at) => db.ref(`payment_attempts/${at}`).update({ hosted_state: 'created', hosted_expires_at: NOW + 10000, hosted_checkout_url: null }), 'unknown', { willIssueFreshUrl: true }],
  ['created with no URL and no expiry', async (db, at) => db.ref(`payment_attempts/${at}`).update({ hosted_state: 'created', hosted_expires_at: null, hosted_checkout_url: null }), 'unknown', { willIssueFreshUrl: true }],
];

let pass = 0; const ok = (n) => { console.log(`  ✓ ${n}`); pass++; };

(async () => {
  assert.strictEqual(typeof HC.admissionStanding, 'function', '🔴 WS-API: pixelpay-hosted-charge exports admissionStanding');
  const seen = { fresh: 0, existing: 0, unknown: 0 };
  for (const [name, patch, standing, before] of STATES) {
    const db = name === 'no order' ? makeDb({}) : await world(patch);
    const cls = await classifyHostedAttempt(db, 'O1', FP, NOW);
    // WS-PARITY first: the result object is what it was — same own keys (no symbol, no hidden own property), same JSON
    assert.deepStrictEqual(cls, before, `🔴 WS-PARITY ${name}: the classifier's answer is unchanged`);
    assert.deepStrictEqual([Reflect.ownKeys(cls), JSON.stringify(cls)], [Reflect.ownKeys(before), JSON.stringify(before)], `🔴 WS-PARITY ${name}: byte-identical — no added own property`);
    // …so the other gates answer exactly as on the plain pre-marker object
    for (const d of ['paused', 'unavailable', 'menu_updating', 'weekend', null]) assert.deepStrictEqual(OCS.chargePreGate(d, cls), OCS.chargePreGate(d, before), `🔴 WS-PARITY ${name}: the pre-gate (${d})`);
    for (const issues of [{ removed: ['k'] }, { unclassifiable: ['k'], bare: [], rewardBare: [], parentBlocked: [] }, { bare: ['k'], rewardBare: [], parentBlocked: ['p'] }, { bare: [], rewardBare: [], parentBlocked: ['p'] }]) assert.deepStrictEqual(GI.chargeDecision(issues, cls), GI.chargeDecision(issues, before), `🔴 WS-PARITY ${name}: the group decision`);
    assert.strictEqual(await PE.refusesFresh(cls, {}, { PIXELPAY_PAYER_EMAIL_FALLBACK: '' }), await PE.refusesFresh(before, {}, { PIXELPAY_PAYER_EMAIL_FALLBACK: '' }), `🔴 WS-PARITY ${name}: the payer-email check`);
    const tag = standing === 'fresh' ? 'WS-FRESH' : standing === 'existing' ? 'WS-EXISTING' : 'WS-UNKNOWN';
    assert.strictEqual(HC.admissionStanding(cls), standing, `🔴 ${tag}: ${name} ⇒ '${standing}'`);
    seen[standing] += 1;
  }
  assert.deepStrictEqual(seen, { fresh: 3, existing: 10, unknown: 5 }, 'every state was judged');
  ok(`WS-FRESH / WS-EXISTING / WS-UNKNOWN: ${STATES.length} states from the real acquire writer, each with its standing`);
  ok('WS-PARITY: every result object is byte-identical to the pre-marker one; the pre-gate, the group decision and the payer-email check answer the same');

  {
    const certain = await classifyHostedAttempt(makeDb({}), 'O1', FP, NOW);
    assert.strictEqual(HC.admissionStanding(certain), 'fresh');
    for (const [label, forged] of [['{}', {}], ['null', null], ['undefined', undefined], ['a look-alike', { willIssueFreshUrl: true }], ['a spread copy', { ...certain }],
      ['a JSON copy', JSON.parse(JSON.stringify(certain))], ['a string', 'fresh'], ['an outcome nobody defined', { willIssueFreshUrl: false, outcome: 'whatever' }],
      ['non-fresh with no outcome', { willIssueFreshUrl: false }], ['a truthy non-boolean', { willIssueFreshUrl: 'true' }], ['fresh AND an outcome', Object.assign(await classifyHostedAttempt(makeDb({}), 'O1', FP, NOW), { outcome: 'reuse' })]]) {
      assert.strictEqual(HC.admissionStanding(forged), 'unknown', `🔴 WS-FORGED: ${label} ⇒ 'unknown'`);
    }
    ok('WS-FORGED: {}, null, a look-alike, a copy, an undefined outcome ⇒ unknown — only the classifier can say fresh');
  }

  console.log(`weekend-standing: OK (${pass})`);
})().catch((e) => { console.error(e); process.exit(1); });
