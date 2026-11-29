'use strict';
// PLAN-5f-pending-sweep r3 (owner 11-19, advisor-gated) on the SIMPLER base. Past the hosted window, a pending_payment order the sweep would
// otherwise leave forever either:
//   • is DISCARDED (D1, provably never paid): over its FULL attempt history no attempt ever stored a checkout URL, every attempt is a
//     definitive never-issue (failed_create gateway_rejected / quote_gate_refused) or there are none, and there is no payment evidence —
//     ONE guarded order transaction to the «Descartar» end state (status cancelled, payment_status abandoned) + abandoned_by / abandoned_at;
//   • or is PARKED for a person: ONE guarded order transaction to manual_reconciliation + sweep_park { reason, at }. Nothing else — no
//     attempt write, no reward hold, no alert, nothing to resume (the hold is already safe while parked; the panel and the daily re-raise
//     surface it).
//   SX-WINDOW     the window (max of the order, its pointer time and the attempt) + 45 + 15 min; unknown age is past it
//   SX-D1         the never-issued classifier: ONLY «PixelPay was never called» qualifies (advisor 11-19 after Codex #207); anything that reached it parks
//   SX-EVIDENCE   the REAL retire writer stores the create evidence as DATA for the person; it never decides a discard
//   SX-DISCARD    the discard: one guarded transaction, the «Descartar» end state, nothing else written
//   SX-PARK       the park: one guarded transaction, manual_reconciliation + sweep_park, nothing else written
//   SX-GUARDED    both are no-ops on any order that moved since the sweep judged it (resolver claim, confirmation, parked, terminal,
//                 rotated pointer, a new pointer time, a cancel claim, paid evidence on the order)
//   SX-EXIT       exitPastWindow: the stale-hosted reason always parks; otherwise the FULL history (one order_id query) decides
// Run: node payments/sweep-exit.test.js
const assert = require('assert');
const SX = require('./sweep-exit');
const { HOSTED_TTL_MS } = require('../pixelpay-hosted-charge');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const M = 60000; const NOW = 1_800_000_000_000;
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

function makeDb(initial = {}) {
  const root = clone(initial); const log = [];
  const getAt = (p) => { let x = root; for (const k of p.split('/')) { if (x == null) return null; x = x[k]; } return x === undefined ? null : x; };
  const setAt = (p, v) => { const a = p.split('/'); let x = root; for (let i = 0; i < a.length - 1; i++) { if (x[a[i]] == null) x[a[i]] = {}; x = x[a[i]]; } x[a[a.length - 1]] = v; };
  const ref = (p) => ({
    async update(patch) { log.push(['update', p]); setAt(p, Object.assign({}, getAt(p) || {}, clone(patch))); },
    async once() { return { val: () => clone(getAt(p)) }; },
    async transaction(fn) { fn(null); const cur = clone(getAt(p)); const nx = fn(cur); if (nx === undefined) return { committed: false, snapshot: { val: () => cur } }; log.push(['tx', p]); setAt(p, clone(nx)); return { committed: true, snapshot: { val: () => clone(getAt(p)) } }; },
    orderByChild(c) { return { equalTo(v) { return { async once() { const all = getAt(p) || {}; const out = {}; for (const [k, r] of Object.entries(all)) if (r && r[c] === v) out[k] = r; log.push(['query', p, c]); return { val: () => clone(Object.keys(out).length ? out : null) }; } }; } }; },
  });
  return { ref, getAt, log };
}
const ORDER = { order_id: 'O1', status: 'pending_payment', payment_method: 'online', payment_status: 'pending', total: 299, created_at: NOW - 3 * 3600000, active_attempt_id: 'A1' };
const EV = { success: false, url_present: false, http: 422 };   // the stored create evidence of a PROVEN rejection (Codex #203 P1-2)
const REJ = (o = {}) => ({ order_id: 'O1', hosted_state: 'failed_create', failed_create_reason: '{"code":"rejected"}', create_evidence: EV, hosted_order_id: 'O1-A1', hosted_created_at: NOW - 3 * 3600000, ...o });
const GATE = { order_id: 'O1', hosted_state: 'failed_create', failed_create_reason: 'quote_gate_refused', hosted_order_id: 'O1-A1', hosted_created_at: NOW - 3 * 3600000 };   // PixelPay never called

(async () => {
  {
    assert.strictEqual(SX.WINDOW_MS, HOSTED_TTL_MS + 15 * M, 'SX-WINDOW: the hosted TTL + the 15-min callback grace');
    const o = (age) => ({ created_at: NOW - age });
    assert.strictEqual(SX.pastWindow(o(SX.WINDOW_MS), null, NOW), false, '🔴 SX-WINDOW: exactly at the window is still inside');
    assert.strictEqual(SX.pastWindow(o(SX.WINDOW_MS + 1), null, NOW), true, '🔴 SX-WINDOW: one ms past the window is past it');
    assert.strictEqual(SX.pastWindow({ ...o(10 * SX.WINDOW_MS), active_attempt_at: NOW - 5 * M }, null, NOW), false, '🔴 SX-WINDOW: a fresh pointer time restarts the window');
    assert.strictEqual(SX.pastWindow({}, null, NOW), true, '🔴 SX-WINDOW: an unknown age is past the window');
    ok('SX-WINDOW: max(created_at, active_attempt_at, hosted_created_at) + 45 + 15 min; at the bound inside; unknown age is past');
  }
  {
    const D1 = SX.neverIssued;
    assert.strictEqual(D1([]), true, '🔴 SX-D1: no attempt at all ⇒ PixelPay was never called');
    assert.strictEqual(D1([REJ({ failed_create_reason: 'quote_gate_refused', create_evidence: undefined })]), true, '🔴 SX-D1: our gate refused BEFORE PixelPay was called ⇒ never issued');
    assert.strictEqual(D1([REJ({ failed_create_reason: 'quote_gate_refused', create_evidence: undefined }), REJ({ failed_create_reason: 'quote_gate_refused', create_evidence: undefined })]), true, 'SX-D1: a history of gate refusals only');
    assert.strictEqual(D1([REJ()]), false, '🔴 SX-D1: an attempt that REACHED PixelPay parks, whatever it answered — even a stored clean rejection (advisor 11-19, Codex #207: no response parsing decides a discard)');
    assert.strictEqual(D1([REJ({ create_evidence: undefined })]), false, '🔴 SX-D1: a historical error-only record parks');
    for (const [label, a] of [
      ['a stored checkout URL', REJ({ hosted_checkout_url: 'https://pay/x' })],
      ['a created attempt', REJ({ hosted_state: 'created', failed_create_reason: undefined, create_evidence: undefined })],
      ['a creating attempt (a crash mid-call)', REJ({ hosted_state: 'creating', failed_create_reason: undefined, create_evidence: undefined })],
      ['a network failure (PixelPay may have created it)', REJ({ failed_create_reason: 'network', create_evidence: undefined })],
      ['an empty gateway answer', REJ({ failed_create_reason: '{}', create_evidence: undefined })],
      ['a malformed reason', REJ({ failed_create_reason: '{oops', create_evidence: undefined })],
      ['no reason', REJ({ failed_create_reason: undefined, create_evidence: undefined })],
      ['a payment id', REJ({ payment_uuid: 'U1' })],
      ['a verified callback', REJ({ hosted_callback_verified: true })],
      ['a verified capture', REJ({ capture_verified: true })],
      ['an unverified callback', REJ({ unverified_callbacks: { k: { at: 1 } } })],
      ['a paid time', REJ({ paid_at: 1 })],
      ['a paid state', REJ({ hosted_state: 'paid' })],
      ['an unknown state', REJ({ hosted_state: 'mystery' })],
      ['a malformed record', null],
    ]) {
      assert.strictEqual(D1([REJ({ failed_create_reason: 'quote_gate_refused', create_evidence: undefined }), a]), false, `🔴 SX-D1: ${label} anywhere in the history ⇒ NOT provably unpaid`);
    }
    // EACH piece of evidence decides BY ITSELF (asm15 confirm: three planted bugs on these checks survived, because every row above also fails
    // the «our gate refused» test, which masked them). Here the attempt IS a gate refusal — the one shape that qualifies — and carries exactly
    // ONE piece of evidence that money may have moved: it must park.
    const GATE = (over) => REJ({ failed_create_reason: 'quote_gate_refused', create_evidence: undefined, ...over });
    assert.strictEqual(D1([GATE({})]), true, 'premise: a bare gate refusal qualifies');
    for (const [label, over] of [['a stored checkout URL', { hosted_checkout_url: 'https://pay/x' }], ['a payment id', { payment_uuid: 'U1' }], ['a verified callback', { hosted_callback_verified: true }],
      ['a verified capture', { capture_verified: true }], ['a paid time', { paid_at: 1 }], ['an unverified callback', { unverified_callbacks: { k: { at: 1 } } }]]) {
      assert.strictEqual(D1([GATE(over)]), false, `🔴 SX-D1: a gate refusal that carries ${label} is NOT provably unpaid (the evidence alone parks it)`);
    }
    ok('SX-D1: provably never issued ONLY when PixelPay was never called (our gate refused / no attempts); anything that reached PixelPay parks');
  }
  {
    // SX-EVIDENCE (Codex #203 P1-2): the evidence is written by the REAL issuance + retire writers, from the adapter's answer — never PII
    const { issueHostedCheckout, retireUnissuedAttempt } = require('../hosted-charge-flow');
    const issueWith = async (answer) => {
      const db = makeDb({ payment_attempts: { A1: { order_id: 'O1', hosted_state: 'creating', hosted_order_id: 'O1-A1' } } });
      await issueHostedCheckout({ attemptId: 'A1', orderId: 'O1', totalCents: 29900, toLempiras: (c) => (c / 100).toFixed(2), chargeRequest: { pixelpayOrderId: 'O1-A1', email: 'secret@x.hn' },
        createCheckout: async () => answer, persistCreated: async () => { throw new Error('must not persist'); }, releaseHold: async () => {},
        retireAttempt: (aid, reason, ev) => retireUnissuedAttempt(db, aid, reason, NOW, ev), now: NOW, log: { error() {} } });
      return db.getAt('payment_attempts/A1');
    };
    const rejected = await issueWith({ ok: false, httpStatus: 422, url: null, errors: { code: 'invalid_amount' }, raw: { success: false, errors: { code: 'invalid_amount' } } });
    assert.deepStrictEqual(rejected.create_evidence, { success: false, url_present: false, http: 422 }, '🔴 SX-EVIDENCE: a genuine rejection stores its proof');
    assert.strictEqual(SX.neverIssued([rejected]), false, '🔴 SX-EVIDENCE: even a genuine rejection reached PixelPay ⇒ parks (the evidence is data for the person)');
    const faulty = await issueWith({ ok: false, httpStatus: 500, url: 'https://pay/x', errors: { code: 'oops' }, raw: { success: true, url: 'https://pay/x', errors: { code: 'oops' } } });
    assert.deepStrictEqual([faulty.create_evidence.url_present, SX.neverIssued([faulty])], [true, false], '🔴 SX-EVIDENCE: Codex\'s fault (success:true + a URL + errors) is never discarded');
    const nested = await issueWith({ ok: false, httpStatus: 200, url: null, errors: { code: 'x' }, raw: { success: false, data: { checkout: { link: 'https://pay/y' } } } });
    assert.deepStrictEqual([nested.create_evidence.url_present, SX.neverIssued([nested])], [true, false], '🔴 SX-EVIDENCE: a URL ANYWHERE in the answer (nested) is evidence a checkout may exist');
    // Codex #207's two injected shapes: a protocol-relative and an escaped URL nested in a success:false answer ⇒ park (never parsed into a discard)
    const protoRel = await issueWith({ ok: false, httpStatus: 422, url: null, errors: { code: 'x' }, raw: { success: false, data: { link: '//pay.example/abc' } } });
    const escaped = await issueWith({ ok: false, httpStatus: 422, url: null, errors: { code: 'x' }, raw: { success: false, data: { link: 'https:\\/\\/pay.example\\/abc' } } });
    assert.deepStrictEqual([SX.neverIssued([protoRel]), SX.neverIssued([escaped])], [false, false], '🔴 SX-EVIDENCE: Codex #207\'s protocol-relative / escaped URL shapes park');
    assert.ok(!JSON.stringify([rejected, faulty, nested]).includes('secret@x.hn'), 'SX-EVIDENCE: no PII is stored');
    ok('SX-EVIDENCE: the real retire writer stores { success, url_present, http } as DATA; every attempt that reached PixelPay parks (Codex #207 shapes too)');
  }
  const run = async (fn, orderOver = {}, extra = {}) => {
    const db = makeDb({ orders: { O1: { ...ORDER, ...orderOver } }, payment_attempts: { A1: GATE, ...extra } });
    const r = await fn(db, { orderId: 'O1', order: ORDER, now: NOW, reason: 'sweep_unclassified' });
    return { db, r };
  };
  {
    const { db, r } = await run(SX.discardNeverIssued);
    assert.strictEqual(r, true, 'SX-DISCARD: the discard lands');
    assert.deepStrictEqual(db.getAt('orders/O1'), { ...ORDER, status: 'cancelled', payment_status: 'abandoned', abandoned_by: 'sweep_never_issued', abandoned_at: NOW },
      '🔴 SX-DISCARD: the «Descartar» end state (cancelled / abandoned) + abandoned_by / abandoned_at, nothing else');
    assert.deepStrictEqual([db.log.map((e) => `${e[0]} ${e[1]}`), db.getAt('payment_attempts/A1')], [['tx orders/O1'], GATE], '🔴 SX-DISCARD: ONE order transaction; the attempt history is untouched');
    ok('SX-DISCARD: one guarded transaction to cancelled / abandoned (abandoned_by sweep_never_issued); nothing else written');
  }
  {
    const { db, r } = await run(SX.parkForPerson);
    assert.strictEqual(r, true, 'SX-PARK: the park lands');
    assert.deepStrictEqual(db.getAt('orders/O1'), { ...ORDER, payment_status: 'manual_reconciliation', sweep_park: { reason: 'sweep_unclassified', at: NOW } }, '🔴 SX-PARK: manual_reconciliation + sweep_park, nothing else');
    assert.deepStrictEqual([db.log.map((e) => `${e[0]} ${e[1]}`), db.getAt('payment_attempts/A1')], [['tx orders/O1'], GATE], '🔴 SX-PARK: ONE order transaction — no attempt write, no hold, no alert');
    ok('SX-PARK: one guarded transaction to manual_reconciliation + sweep_park { reason, at }; nothing else');
  }
  {
    for (const fn of [SX.discardNeverIssued, SX.parkForPerson]) {
      for (const [label, over] of [['a resolver claim', { payment_status: 'resolving_refund', resolving_phase: 'side_effect_started' }], ['a confirmation', { payment_status: 'confirmed' }],
        ['already parked', { payment_status: 'manual_reconciliation' }], ['a terminal order', { status: 'cancelled' }], ['a rotated pointer', { active_attempt_id: 'A2' }],
        ['a new pointer time (a same-pointer recovery)', { active_attempt_at: NOW - M }], ['a cancel claim', { cancel_claim_id: 'c1' }], ['paid evidence on the order', { paid_during_resolve: true }],
        ['an H0 evidence key', { paid_evidence: { A9: { kind: 'paid_superseded' } } }]]) {
        const { db, r } = await run(fn, over);
        assert.deepStrictEqual([r, db.getAt('orders/O1')], [false, { ...ORDER, ...over }], `🔴 SX-GUARDED: ${fn.name} on ${label} ⇒ no-op, nothing written`);
      }
    }
    ok('SX-GUARDED: discard and park are no-ops on a moved order (resolver / confirmed / parked / terminal / rotated / recovered / cancel claim / paid evidence / H0 key)');
  }
  {
    // exitPastWindow: the stale-hosted reason (an ISSUED checkout) always parks; otherwise the FULL history decides
    const a = await run((db, x) => SX.exitPastWindow(db, { ...x, reason: 'stale_no_callback' }));
    assert.deepStrictEqual([a.r, a.db.getAt('orders/O1/payment_status'), a.db.log.some((e) => e[0] === 'query')], ['parked', 'manual_reconciliation', false], '🔴 SX-EXIT: an issued-expired checkout parks (D2), no history read');
    const b = await run((db, x) => SX.exitPastWindow(db, x));
    assert.deepStrictEqual([b.r, b.db.getAt('orders/O1/status'), b.db.getAt('orders/O1/payment_status')], ['discarded', 'cancelled', 'abandoned'], '🔴 SX-EXIT: a never-issued history is discarded');
    assert.ok(b.db.log.some((e) => e[0] === 'query' && e[1] === 'payment_attempts' && e[2] === 'order_id'), 'SX-EXIT: ONE indexed order_id query of the full history');
    const c = await run((db, x) => SX.exitPastWindow(db, x), {}, { A0: REJ({ hosted_state: 'expired', hosted_checkout_url: 'https://pay/old', failed_create_reason: undefined, create_evidence: undefined }) });
    const e = await run((db, x) => SX.exitPastWindow(db, x), {}, { A0: REJ() });
    assert.deepStrictEqual([e.r, e.db.getAt('orders/O1/payment_status')], ['parked', 'manual_reconciliation'], '🔴 SX-EXIT: an attempt that reached PixelPay (a clean stored rejection) anywhere in the history ⇒ parked');
    assert.deepStrictEqual([c.r, c.db.getAt('orders/O1/payment_status')], ['parked', 'manual_reconciliation'], '🔴 SX-EXIT: ONE earlier issued attempt (a rotation) anywhere in the history ⇒ parked, never discarded');
    const d = await run((db, x) => SX.exitPastWindow(db, x), { status: 'cancelled' });
    assert.strictEqual(d.r, 'noop', 'SX-EXIT: a moved order ⇒ noop');
    ok('SX-EXIT: stale-hosted parks; a never-issued FULL history is discarded; one issued attempt anywhere parks; a moved order is a no-op');
  }
  console.log(`sweep-exit: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
