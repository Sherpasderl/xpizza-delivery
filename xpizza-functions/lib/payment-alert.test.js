'use strict';
// fix/payment-alert-log-kind (advisor 11-19, rule 20; D4c-grill/alert-log-kind/KIND-TABLE.md). paymentAlert's console line carried the
// whole alert detail (order ids, attempt ids, …) to Cloud Logging. The dispatcher_alerts record keeps the detail for the person; the
// console carries only the KIND. A failed record write logs the kind + the error CODE (never the message: it can echo a path holding an
// id), flagged «money» for the one-shot money kinds the table found with no durable twin, so a lost money alert is still visible.
//   PA-NO-DETAIL   a real call with an id-bearing detail: no detail value reaches console (success)
//   PA-FAIL        the record write fails: still swallowed; the console says the kind + the code, no detail value, no message
//   PA-MONEY       a class-(3) money kind's failure line carries the «money» flag; an operational kind's does not
//   PA-RECORD      the pushed record is unchanged (type, the FULL detail, created_at)
//   PA-MIRROR      Codex #195: the caller path catalog-publish writeMirror logs no detail on a failed mirror write either
// Run: node lib/payment-alert.test.js
const assert = require('assert');
const { paymentAlert } = require('./payment-alert');
const { ServerValue } = require('firebase-admin/database');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const DETAIL = { orderId: 'ORD-SECRET-7', attemptId: 'ATT-SECRET-9', hosted_order_id: 'ORD-SECRET-7-ATT-SECRET-9', total: 299 };
const capture = async (fn) => {
  const lines = []; const ow = console.warn; const oe = console.error; const ol = console.log;
  console.warn = (...a) => lines.push(['warn', a]); console.error = (...a) => lines.push(['error', a]); console.log = (...a) => lines.push(['log', a]);
  try { await fn(); } finally { console.warn = ow; console.error = oe; console.log = ol; }
  return lines;
};
const flat = (lines) => JSON.stringify(lines.map(([, a]) => a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x)))));
const okDb = (pushed) => ({ ref: (p) => ({ push: async (v) => { pushed.push([p, v]); } }) });
const badDb = () => ({ ref: () => ({ push: async () => { const e = new Error('PERMISSION_DENIED at /dispatcher_alerts/ORD-SECRET-7'); e.code = 'PERMISSION_DENIED'; throw e; } }) });

(async () => {
  {
    const pushed = [];
    const lines = await capture(() => paymentAlert(okDb(pushed), 'hosted_stale_no_callback', DETAIL));
    const s = flat(lines);
    for (const v of ['ORD-SECRET-7', 'ATT-SECRET-9', '299']) assert.ok(!s.includes(v), `🔴 PA-NO-DETAIL: the console carries a detail value (${v}): ${s}`);
    assert.deepStrictEqual(lines, [['warn', ['paymentAlert[hosted_stale_no_callback]']]], 'PA-NO-DETAIL: one console line, the kind only');
    ok('PA-NO-DETAIL: a real alert with ids in its detail logs only its kind');
    assert.deepStrictEqual(pushed, [['dispatcher_alerts', { type: 'payment_hosted_stale_no_callback', detail: DETAIL, created_at: ServerValue.TIMESTAMP }]], '🔴 PA-RECORD: the record keeps the FULL detail');
    ok('PA-RECORD: the dispatcher_alerts record is unchanged (type, full detail, created_at)');
  }
  {
    let threw = false; let lines;
    try { lines = await capture(() => paymentAlert(badDb(), 'reconcile_breaches', DETAIL)); } catch (_) { threw = true; }
    assert.strictEqual(threw, false, 'PA-FAIL: a failed write is swallowed');
    const s = flat(lines);
    for (const v of ['ORD-SECRET-7', 'ATT-SECRET-9', 'dispatcher_alerts/']) assert.ok(!s.includes(v), `🔴 PA-FAIL: the failure line leaks (${v}): ${s}`);
    assert.deepStrictEqual(lines.filter(([k]) => k === 'error'), [['error', ['paymentAlert[reconcile_breaches]: write failed', 'PERMISSION_DENIED']]], '🔴 PA-FAIL: kind + code, no money flag on an operational kind');
    ok('PA-FAIL: a failed record write logs the kind + the error code — no detail, no message');
  }
  {
    for (const k of ['cancel_manual_review', 'materialized_into_inactive_restaurant', 'refund_audit_write_failed', 'expired_attempt_rotated']) {
      const lines = await capture(() => paymentAlert(badDb(), k, DETAIL));
      assert.deepStrictEqual(lines.filter(([x]) => x === 'error'), [['error', [`paymentAlert[${k}]: write failed (money)`, 'PERMISSION_DENIED']]], `🔴 PA-MONEY: ${k} carries the money flag`);
    }
    ok('PA-MONEY: the one-shot money kinds (KIND-TABLE class 3) flag a lost write as «money»');
  }
  {
    // Codex #195: the CALLER path — catalog-publish's writeMirror, on a failed mirror write, raises catalog_mirror_write_failed through the
    // payment-alert callback; its own console line must carry no detail either (restaurant id, version, an error message that can hold a path)
    const { writeMirror } = require('../catalog/catalog-publish');
    const pushed = [];
    const failing = async () => { const e = new Error('PERMISSION_DENIED at /catalog_snapshot/rid-SECRET-3 v-SECRET-4'); e.code = 'PERMISSION_DENIED'; throw e; };
    let out;
    const lines = await capture(async () => { out = await writeMirror(failing, (k, d) => paymentAlert(okDb(pushed), k, d), 'rid-SECRET-3', { version: 'v-SECRET-4' }); });
    const s = flat(lines);
    for (const v of ['rid-SECRET-3', 'v-SECRET-4', 'catalog_snapshot/']) assert.ok(!s.includes(v), `🔴 PA-MIRROR: the mirror-failure path logs a detail value (${v}): ${s}`);
    assert.strictEqual(out.mirrored, false, 'PA-MIRROR premise: the mirror write failed, the flip stands');
    assert.deepStrictEqual(pushed.map(([p, v]) => [p, v.type, v.detail && v.detail.restaurantId]), [['dispatcher_alerts', 'payment_catalog_mirror_write_failed', 'rid-SECRET-3']], 'PA-MIRROR: the record still carries the detail for the person');
    ok('PA-MIRROR: catalog-publish writeMirror\'s failure path logs no detail (kind + code only); the alert record keeps it');
  }
  console.log(`payment-alert: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
