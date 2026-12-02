'use strict';
// D4-c4 "Pausar pedidos" — every enforcement seam through the REAL handlers on the RTDB + Firestore emulators, composed with
// BOTH brands' real order pages (PLAN-D4c4 rev 13 §3/§3a/§0.2/§0.4/§0.5/§8). Run: PATH="/opt/homebrew/opt/openjdk/bin:$PATH" npm run test:order-control
//
// Each case's state is made by the REAL writers (createOrder / chargeOnlineOrder themselves, the KDS / webhook field
// writes) and the request goes through the real handler — createOrder, chargeOnlineOrder, the scheduled sweep
// (sweepScheduledReleases.run) and the manual release (releaseScheduledOrder). Every case runs under each switch state:
//   absent · open (paused:false) · expired (paused, until in the past) · paused (no end) · paused_until (future until) ·
//   unknown_read (the switch read fails) · unknown_malformed ({paused:"true", until:"123"})
// Recorded per case: status, response BODY, the relevant headers (Retry-After), the ordered RTDB + Firestore call
// sequence, and the set of changed database paths.
//
// REPRODUCE-FIRST / BASELINE. ORDER_CONTROL_CAPTURE=<file>, run inside a checkout of e1aeb3f (no pause switch), records
// every case — the switch node is inert there, so every state behaves as today. That file is frozen as
// test/order-control-base.golden.json — never regenerate it from the candidate.
// CANDIDATE (default):
//   · every case that must be UNCHANGED (any switch state for an existing-order answer, a reuse, in_progress,
//     already_paid; OPEN / absent / expired-until for everything) EQUALS the baseline: status, body, headers, call
//     sequence (minus ONLY the added control read — and createOrder's existing-order paths add NONE), changed paths;
//   · every case that must be REFUSED (fresh intake while paused / unknown; a classifier failure while paused / unknown;
//     the race guard) answers EXACTLY 423 ordering_paused or the retryable 503 (+ Retry-After 2), wrote NOTHING to orders /
//     payment_attempts / rate limits, and left reward holds as the plan says (this call's own released; an existing
//     payable checkout's kept) — while the baseline ADMITTED it (reproduce-first);
//   · the scheduled seam holds (control_held {at, cause}), auto-resumes at `until` and releases; an expired slot keeps
//     today's block; the manual release is refused without clearing a block; a stale releasing claim is held.
require('./_emulator-required')('database', 'firestore');

const DR = require('./_delivery-read');   // S3a: the declared envío config read
const assert = require('assert');
const LD = require('./_ledger-declared');   // LEDGER S1: the declared snapshot writes (exact leaves, value-checked)
const http = require('http');
const path = require('path');
const fsys = require('fs');
const express = require('express');
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
process.env.MAKE_SECRET = process.env.MAKE_SECRET || 'oc-secret';
process.env.RECON_SECRET = process.env.RECON_SECRET || 'oc-recon-secret';
process.env.PIXELPAY_RETURN_URL_LA_MUSA = process.env.PIXELPAY_RETURN_URL_LA_MUSA || 'https://lamusa.test';
const realWhatsapp = require('../whatsapp');
const wr = require.resolve('../whatsapp');
require.cache[wr] = { id: wr, filename: wr, loaded: true, children: [], paths: [], exports: { ...realWhatsapp, isEnabledForRestaurant: async () => false, sendMessage: async () => ({ ok: true }) } };
const ph = require.resolve('../pixelpay-hosted');
const realHosted = require('../pixelpay-hosted');
require.cache[ph] = { id: ph, filename: ph, loaded: true, children: [], paths: [], exports: { ...realHosted, createHostedCharge: async (r) => ({ ok: true, url: `https://pay.test/${r.pixelpayOrderId}` }) } };
const fa = require.resolve('firebase-admin/auth');
const realAuth = require('firebase-admin/auth');
require.cache[fa] = { id: fa, filename: fa, loaded: true, children: [], paths: [], exports: { ...realAuth, getAuth: () => ({ verifyIdToken: async (t) => ({ uid: String(t), customer: true }) }) } };
const hc = require.resolve('../pixelpay-hosted-charge');
const realHC = require('../pixelpay-hosted-charge');
let FAIL_CLASSIFY = false; let DRIFT = null;
// 1D add-product B (PB-2 ruling (A)): the race drift is keyed on the CALL SITE, not on a call count. With render ON the
// bound-reuse probe (catalog/bound-reuse.js) calls this same classifier BEFORE the gate's classify; a one-shot hook would
// fire there and the race would never reach the gate. DRIFT_AT names the site it fires at — 'gate' (the race under test)
// or 'bound-reuse' (the in-suite MUTANT below, which must turn the own-hold assertion RED).
let DRIFT_AT = 'gate';
const classifySite = (stack) => (/[\\/]catalog[\\/]bound-reuse\.js:/.test(stack) ? 'bound-reuse' : 'gate');
require.cache[hc] = { id: hc, filename: hc, loaded: true, children: [], paths: [], exports: { ...realHC,
  // the race: the REAL classification, then the order/attempt drifts (as a concurrent writer would) before the acquire
  classifyHostedAttempt: async (...a) => { const site = classifySite(new Error().stack); if (FAIL_CLASSIFY) throw new Error('UNAVAILABLE (injected classify failure)'); const r = await realHC.classifyHostedAttempt(...a); if (DRIFT && site === DRIFT_AT) await DRIFT(a[1]); return r; } } };

// 1D add-product B (PB-2 ruling (A)): the frozen e1aeb3f baseline is the render-OFF path — render is PINNED off for it;
// the render-ON companion re-runs the cases with it on and asserts the exact delta (test/_render-delta.js)
const RP = require('./_render-pin');
const RD = require('./_render-delta');
// §3 serialization r1 (codex): the DECLARED delta (test/_serial3-delta.js) — the order-independent content key (bound to
// the content the request persisted, else the declared unbound mode) and (the factura's item_order comes from the gate reader's cached snapshot — no new read)
const SD = require('./_serial3-delta');
// FINDING-hosted-charge-recover-race: the claim fix's ONE declared I/O delta (catalog/_hosted-claim-delta.js) — mapped for CARD
// cases only, counted, pinned (non-vacuous).
const { preExclusiveClaimOps, prePendingSweepOps, prePendingSweepChanged } = require('../catalog/_hosted-claim-delta');
const PS_DELTA = {};   // #10 pending-sweep B3: the rotation of an ISSUED checkout pushes ONE dispatcher alert — the declared, counted delta (card ROTATE cases only)
const CLAIM_DELTA = { n: 0 };
// PLAN-3a-order-owner r1 (ecff209bb, Codex #172 P1-a): the DECLARED probe-hoist delta — a pure reorder: the ownership probe's
// one `once orders/<oid>` moved back to its base slot before comparing (catalog/_probe-hoist-delta.js, shared with
// d4b-charge-trace and order-exists; strict anchors, otherwise unchanged ⇒ red); CARD cases only; the base is NOT recaptured
const { preProbeHoistOps } = require('../catalog/_probe-hoist-delta');
const HOIST_DELTA = { n: 0 };
let S3_KEYS = 0, S3_PROV = 0;   // §3 r3: card cases whose pending order's persisted content keys were checked
const POST_OF = new WeakMap();
const LEDGER_OF = new WeakMap();   // LEDGER S1: recorded result → the VERIFIED declared snapshot leaves it wrote (normalized; test/_ledger-declared)
const SENT_OF = new WeakMap();   // recorded result → the body the request POSTED (what the content stamp hashed)
let S3_DIFF = 0;
// R1c — THE CATALOG CACHE CLOCK, installed BEFORE index.js loads (test/_catalog-clock.js): no catalog cache refills inside
// this run unless the test advances it, so the only catalog traffic set aside is the COLD load (test/_render-delta.js
// makeColdOnly); a GATE / CTX re-read stays in every comparison. Replaces R1b's wall-time-bounded makeCacheFill.
const CLOCK = require('./_catalog-clock').install();
const FILL = RD.makeColdOnly(['x_pizza', 'la_musa'], CLOCK);
const COLD_OF = new WeakMap();   // recorded result → the rids its request cold-loaded (CLOCK.coldSince)   // from before the first recorded request: the floor's wall-time budget covers the whole run
const app = require('../index.js');
const admin = require('firebase-admin');
const rtdb = admin.database();
const fs = admin.firestore();
const SCHED = require('../scheduled-orders');
const { buildPublishCandidate } = require('../tools/publish-version');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { sourceRefOf, canonicalize } = require('../catalog/source-store');
const { publishVersion } = require('../catalog/catalog-publish');
const { backfillIdentities } = require('../catalog/identity-backfill');
const { catalogSnapshot } = require('../catalog/generate-form-bundle');
const { getActivePointer } = require('../catalog/catalog-firestore');
const { makeRtdbMirror } = require('../catalog/mirror-rtdb');
// the candidate's reader cache is reset between cases (absent at the baseline — the switch does not exist there)
let OC = null; try { OC = require('../order-control'); } catch (_) { OC = null; }
const resetReader = () => { if (OC) OC._resetForTests(); };

const CAPTURE = process.env.ORDER_CONTROL_CAPTURE || '';
const GOLDEN = path.join(__dirname, 'order-control-base.golden.json');
// the §5 strings — written out here (not required) so this file runs unchanged at the baseline
const PAUSED_BODY = { error: 'ordering_paused', detail: 'Este restaurante no está recibiendo pedidos en este momento. Probá de nuevo más tarde.' };
const UNAV_BODY = { error: 'Service temporarily unavailable', detail: 'Tuvimos un problema momentáneo, probá de nuevo.', retryable: true };

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('order-control(emulator): FAILED — exited without completing'); process.exitCode = 1; } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ── the recorder (the d4b-charge-trace / order-exists recipe) ─────────────────────────────────────────────────────────
let REC = null;
// R1b: every recorded call's result is tracked IN FLIGHT; a recording ends at QUIESCENCE (no call in flight and none
// recorded for 300 ms, hard cap 15 s → loud), not after a fixed sleep that a slow machine outruns — see test/_quiescence.js
const Q = require('./_quiescence').makeQuiescence();
const rel = (u) => { try { return decodeURIComponent(new URL(u).pathname).replace(/^\//, ''); } catch (_) { return String(u); } };
function patchChain(obj, names, describe) {
  const done = new Set();
  for (let p = Object.getPrototypeOf(obj); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    for (const nm of names) {
      if (done.has(nm) || !Object.prototype.hasOwnProperty.call(p, nm) || typeof p[nm] !== 'function') continue;
      done.add(nm);
      const orig = p[nm];
      p[nm] = function (...a) { if (REC) REC.push(describe(this, nm, a)); return Q.track(orig.apply(this, a), nm); };   // R1b: in-flight counted
    }
  }
}
const writeShape = (v) => (v && typeof v === 'object' ? { keys: Object.keys(v).sort() } : { type: v === null ? 'null' : typeof v });
patchChain(rtdb.ref('x'), ['get', 'once', 'set', 'update', 'remove', 'transaction', 'push'], (self, nm, a) => ({ db: 'rtdb', op: nm, path: rel((self.ref || self).toString()),
  ...((nm === 'update' || nm === 'set' || (nm === 'push' && a.length)) ? writeShape(a[0]) : {}) }));
const fsDescribe = (self, nm, a) => ({ db: 'fs', op: nm, path: self.path !== undefined ? self.path : (self._queryOptions ? `${self._queryOptions.parentPath.relativeName}/${self._queryOptions.collectionId}?query` : '?'),
  ...((nm === 'set' || nm === 'update' || nm === 'create' || nm === 'add') ? writeShape(a[0]) : {}) });
const docPaths = (a) => a.filter((d) => d && typeof d === 'object' && typeof d.path === 'string' && typeof d.get === 'function').map((d) => d.path);
patchChain(fs.doc('a/b'), ['get', 'set', 'update', 'create', 'delete', 'listCollections'], fsDescribe);
patchChain(fs.collection('a').where('x', '==', 1), ['get'], fsDescribe);
patchChain(fs.collection('a'), ['get', 'add'], fsDescribe);
patchChain(fs, ['getAll', 'runTransaction'], (self, nm, a) => (nm === 'getAll' ? { db: 'fs', op: nm, paths: docPaths(a) } : { db: 'fs', op: nm, path: '' }));
const WRITE_OPS = new Set(['set', 'update', 'remove', 'transaction', 'push', 'create', 'delete', 'add', 'runTransaction']);
const isControlRead = (o) => o.db === 'rtdb' && /^order_control\//.test(o.path);
// the baseline was captured with the test's own per-request `remove rate_limits` inside the recording — not a handler op
const isTestOp = (o) => o.db === 'rtdb' && o.op === 'remove' && o.path === 'rate_limits';
// a TTL-cached config read (the client floor) refreshes on its own clock, not the request's — excluded on BOTH sides
const isCacheRefresh = (o) => o.db === 'rtdb' && /^platform_config\/client_floor\//.test(o.path);
// per-product extras (DECLARED, exact): the extras MODE read is a TTL-cached config read like the floor — set aside, but asserted
// on its own: at most ONE plain read per request, and with the mode absent (off) the version's eligibility DOCUMENT is never read
const isExtrasModeRead = (o) => o.db === 'rtdb' && o.path === 'platform_config/extras_eligibility';
function assertExtrasDeclared(key, ops) {
  const m = ops.filter(isExtrasModeRead);
  assert.ok(m.length <= 1 && m.every((o) => o.op === 'get' || o.op === 'once'), `🔴 ${key}: the extras mode read is at most one plain read (${JSON.stringify(m)})`);
  assert.ok(!ops.some((o) => /\/meta\/extras_eligibility$/.test(String(o.path || ''))), `🔴 ${key}: no eligibility-document read while the mode is off`);
}
// R3-FIX D12 (DECLARED, exact): a scheduled PICKUP released without a display-name snapshot — every order in this frozen
// baseline predates it — names its brand from the LIVE identity: exactly two reads, display_name then name, right after the
// release's hours read. checkD12 asserts that shape where it is due and its absence everywhere else; only then are they
// stripped, so nothing else can hide behind the declaration.
const isD12Read = (o) => o.db === 'rtdb' && o.op === 'once' && /^restaurants\/[^/]+\/identity\/(display_name|name)$/.test(o.path);
// ORCHESTRATION O1a §5 (DECLARED, exact): the scheduled-release sweep reads restaurants/<rid>/identity/active ONCE (the INACTIVE
// hold), after the pause return and before the release's hours read. The frozen baseline (5e1d0002, 2026-10-08) predates O1a, so the
// read is asserted where it is due — exactly one plain read, for THIS restaurant, before the hours read — and absent on every other
// admitted case; only then is it stripped, so nothing else can hide behind the declaration (the golden is NOT re-captured).
const isO1aActiveRead = (o) => o.db === 'rtdb' && o.op === 'once' && /^restaurants\/[^/]+\/identity\/active$/.test(o.path);
function checkO1a(key, ops) {
  const rid = key.split(' | ')[2];
  const found = ops.filter((o) => /\/identity\/active$/.test(String(o.path || '')));
  if (!/^SCHEDULED sweep release \|/.test(key)) { assert.deepStrictEqual(found.map((o) => o.path), [], `🔴 ${key}: an identity/active read where O1a makes none`); return; }
  assert.strictEqual(found.length, 1, `🔴 ${key}: O1a's INACTIVE-hold read — exactly one (got ${found.length})`);
  assert.deepStrictEqual([found[0].db, found[0].op, found[0].path], ['rtdb', 'once', `restaurants/${rid}/identity/active`], `🔴 ${key}: O1a's INACTIVE-hold read — ONE plain read of THIS restaurant's identity/active`);
  const at = ops.indexOf(found[0]), hrs = ops.findIndex((o) => o.path === `restaurants/${rid}/identity/hours`);
  assert.ok(hrs === -1 || at < hrs, `🔴 ${key}: O1a's read precedes the release's hours read`);
}
// sensitivity (pure): a missing / doubled / foreign-restaurant / non-plain / misplaced O1a read, and one on another case, are each caught
{
  const act = (rid, op = 'once') => ({ db: 'rtdb', op, path: `restaurants/${rid}/identity/active` });
  const hours = { db: 'rtdb', op: 'once', path: 'restaurants/x_pizza/identity/hours' };
  const K = 'SCHEDULED sweep release | open | x_pizza';
  assert.doesNotThrow(() => checkO1a(K, [act('x_pizza'), hours]));
  for (const [label, bad] of [['missing', [hours]], ['doubled', [act('x_pizza'), act('x_pizza'), hours]], ['foreign rid', [act('la_musa'), hours]],
    ['not a plain read', [act('x_pizza', 'transaction'), hours]], ['after hours', [hours, act('x_pizza')]]]) {
    assert.throws(() => checkO1a(K, bad), /O1a/, `O1a sensitivity: ${label}`);
  }
  assert.throws(() => checkO1a('createOrder ok | open | x_pizza', [act('x_pizza')]), /O1a makes none/, 'O1a sensitivity: a read on another case');
}
// codex D12 r1 P2-2: a REFUSED request (paused / unavailable / race / a refused scheduled release) makes NO brand read either
function assertNoD12(key, ops) {
  assert.deepStrictEqual(ops.filter(isD12Read).map((o) => o.path), [], `🔴 ${key}: an identity brand read where D12 makes none`);
}
// D12b (DECLARED, exact): a request that writes a tracking record now also writes the additive public
// order_tracking.restaurant_display_name — exactly ONE extra changed path, and only where the baseline wrote that record
// (its order_tracking/<tracking_token>/restaurant_id). Every other case's changed-path set is byte-identical.
const D12B_TRACK = 'order_tracking/<tracking_token>/restaurant_display_name';
function expectedChangedD12b(goldenChanged) {
  const wroteTracking = goldenChanged.includes('order_tracking/<tracking_token>/restaurant_id');
  return expectedChangedSD(wroteTracking ? [...goldenChanged, D12B_TRACK].sort() : goldenChanged);
}
// S-D (DECLARED, exact; 3a 1fd123ff, NOTE-S-D-price-snapshot-build §1, confirmed 2026-11-08): wherever the baseline wrote the MEMBER's
// order-history entry (user_orders/<uid>/<oid>), it now also carries price_snapshot {v, lines/<n>/unit_cents, line_cents} — the
// fixtures' carts are one line, so exactly these three paths. No member entry → nothing extra (guests write neither).
const SD_USER_SNAP = ['user_orders/<uid>/<oid>/price_snapshot/lines/0/line_cents', 'user_orders/<uid>/<oid>/price_snapshot/lines/0/unit_cents', 'user_orders/<uid>/<oid>/price_snapshot/v'];
// ONLINE: the pending order carries reorder_price_snapshot beside reorder_items (index.js sd:begin — same customer_uid condition), so
// exactly where the baseline wrote orders/<oid>/reorder_items it now also writes these three paths (materialize copies them at confirm).
const SD_ORDER_SNAP = ['orders/<oid>/reorder_price_snapshot/lines/0/line_cents', 'orders/<oid>/reorder_price_snapshot/lines/0/unit_cents', 'orders/<oid>/reorder_price_snapshot/v'];
// (4) R2.7 (PLAN-3a-capp-member-reads): v:2 — a recipe line with options also writes lines/<n>/extras/<m>/{k, c}, exactly where the
// baseline wrote that recipe's <n>/options/<m>/… (derived from the baseline's own paths, never assumed)
const extrasFrom = (paths, recipe, snap) => [...new Set(paths.map((p) => p.match(new RegExp(`^${recipe}/(\\d+)/options/(\\d+)/`))).filter(Boolean).map((m) => `${m[1]}/${m[2]}`))]
  .flatMap((nm) => { const [l, e] = nm.split('/'); return [`${snap}/lines/${l}/extras/${e}/c`, `${snap}/lines/${l}/extras/${e}/k`]; });
function expectedChangedSD(goldenChanged) {
  let out = goldenChanged;
  if (out.includes('user_orders/<uid>/<oid>/ts')) out = [...out, ...SD_USER_SNAP, ...extrasFrom(goldenChanged, 'user_orders/<uid>/<oid>/items', 'user_orders/<uid>/<oid>/price_snapshot')];
  if (out.some((p) => p.startsWith('orders/<oid>/reorder_items/'))) out = [...out, ...SD_ORDER_SNAP, ...extrasFrom(goldenChanged, 'orders/<oid>/reorder_items', 'orders/<oid>/reorder_price_snapshot')];
  return out === goldenChanged ? goldenChanged : out.sort();
}
// sensitivity (pure): the declaration admits exactly that one path, only where the tracking record was written
{
  const g = ['order_tracking/<tracking_token>/order_id', 'order_tracking/<tracking_token>/restaurant_id', 'orders/<oid>/status'];
  assert.deepStrictEqual(expectedChangedD12b(g), [...g, D12B_TRACK].sort());
  assert.deepStrictEqual(expectedChangedD12b(['orders/<oid>/status']), ['orders/<oid>/status'], 'no tracking record → no extra path');
  assert.notDeepStrictEqual([...g, D12B_TRACK, 'order_tracking/<tracking_token>/other'].sort(), expectedChangedD12b(g), 'a second extra path is NOT admitted');
  const m = ['orders/<oid>/status', 'user_orders/<uid>/<oid>/ts'];
  assert.deepStrictEqual(expectedChangedSD(m), [...m, ...SD_USER_SNAP].sort(), 'S-D: a member entry admits exactly the three snapshot paths');
  assert.deepStrictEqual(expectedChangedSD(['orders/<oid>/status']), ['orders/<oid>/status'], 'S-D: no member entry → nothing extra');
  assert.notDeepStrictEqual([...m, ...SD_USER_SNAP, 'user_orders/<uid>/<oid>/price_snapshot/lines/1/unit_cents'].sort(), expectedChangedSD(m), 'S-D: a further snapshot path is NOT admitted');
  const o = ['orders/<oid>/reorder_items/0/qty', 'orders/<oid>/status'];
  assert.deepStrictEqual(expectedChangedSD(o), [...o, ...SD_ORDER_SNAP].sort(), 'S-D: a pending order with reorder_items admits exactly the three order-level snapshot paths');
}
// S1d D4 (DECLARED, exact; PLAN-portal-item-edit r6 §2.5 "each order line stores item_key and menu_version_id (additive)"): wherever
// the baseline wrote a factura / paid line (orders/<oid>/(items|factura_items)/<n>/qty) or a summary line (…/summary_lines/<n>/qty),
// that line now also carries item_key; the line and the order (where the baseline wrote orders/<oid>/created_at) also carry
// menu_version_id — on a VERSIONED route all of them (a flat-route order stores a null version, which writes no path). Whether the
// route is versioned comes from the FIXTURE's provenance, never from the observed paths (codex S1d r1 #4). Nothing else is admitted.
const FIXTURES_VERSIONED = true;   // every order in these suites is priced from a catalog published through publishVersion
// LEDGER S1: the golden's change set + EXACTLY the verified declared snapshot leaves of this request (LEDGER_OF; never a prefix)
function expectedChangedLedger(expected, r) {
  const add = (LEDGER_OF.get(r) || []).filter((q) => !expected.includes(q));
  return add.length ? [...expected, ...add].sort() : expected;
}
// LEDGER S1: the order's own create update carries exactly ONE declared key more, ledger_alloc/<oid> — removed from THAT update's key
// list only when the write was verified (LEDGER_OF); every other op and key stays compared
function stripLedger(ops, r) {
  if (!(LEDGER_OF.get(r) || []).some((q) => q.startsWith('ledger_alloc/<oid>/'))) return ops;
  let n = 0;
  const out = ops.map((o) => (o.op === 'update' && Array.isArray(o.keys) && o.keys.includes('ledger_alloc/<oid>') && o.keys.includes('orders/<oid>')
    ? (n += 1, { ...o, keys: o.keys.filter((k) => k !== 'ledger_alloc/<oid>') }) : o));
  assert.strictEqual(n, 1, `🔴 ledger S1: exactly ONE create update carries ledger_alloc/<oid> (got ${n})`);
  return out;
}
function expectedChangedS1d(goldenChanged, { versioned }) {
  const add = [];
  for (const p of goldenChanged) {
    const m = /^(orders\/<oid>\/(?:items|factura_items)\/\d+)\/qty$/.exec(p);
    if (m) add.push(`${m[1]}/item_key`);
    const s = /^((?:orders\/<oid>|order_tracking\/<tracking_token>)\/summary_lines\/\d+)\/qty$/.exec(p);
    if (s) add.push(`${s[1]}/item_key`);
  }
  if (versioned) {
    for (const p of goldenChanged) { const m = /^(orders\/<oid>\/(?:items|factura_items)\/\d+)\/qty$/.exec(p); if (m) add.push(`${m[1]}/menu_version_id`); }
    if (goldenChanged.includes('orders/<oid>/created_at')) add.push('orders/<oid>/menu_version_id');
  }
  return add.length ? [...goldenChanged, ...add].sort() : goldenChanged;
}
// sensitivity (pure): exactly those paths, only where the line / order was written; the version all-or-nothing
{
  const g = ['orders/<oid>/created_at', 'orders/<oid>/items/0/qty', 'order_tracking/<tracking_token>/summary_lines/0/qty'];
  assert.deepStrictEqual(expectedChangedS1d(g, { versioned: false }), [...g, 'orders/<oid>/items/0/item_key', 'order_tracking/<tracking_token>/summary_lines/0/item_key'].sort(), 'S1d: flat route — item_key only');
  assert.deepStrictEqual(expectedChangedS1d(g, { versioned: true }), [...g, 'orders/<oid>/items/0/item_key', 'orders/<oid>/items/0/menu_version_id', 'order_tracking/<tracking_token>/summary_lines/0/item_key', 'orders/<oid>/menu_version_id'].sort(), 'S1d: versioned — + the version on the line and the order');
  assert.deepStrictEqual(expectedChangedS1d(['orders/<oid>/status'], { versioned: true }), ['orders/<oid>/status'], 'S1d: no line / order written → nothing admitted');
  // codex S1d r1 #4: losing EVERY menu_version_id on a versioned fixture is a failure, not a different expectation
  const want = expectedChangedS1d(g, { versioned: FIXTURES_VERSIONED });
  const lost = want.filter((p) => !/menu_version_id$/.test(p));
  assert.notDeepStrictEqual(lost, want, '🔴 S1d: a versioned fixture whose orders lost every menu_version_id must not match');
}
function checkD12(key, ops, goldenOps) {
  const rid = key.split(' | ')[2];
  const found = ops.filter(isD12Read).map((o) => o.path);
  const released = /^SCHEDULED/.test(key) && goldenOps.some((o) => o.op === 'update' && Array.isArray(o.keys) && o.keys.some((k) => /^order_tracking\//.test(k)));
  if (!released) { assertNoD12(key, ops); return; }
  assert.deepStrictEqual(found, [`restaurants/${rid}/identity/display_name`, `restaurants/${rid}/identity/name`], `🔴 ${key}: D12's release reads — exactly display_name then name, for THIS restaurant`);
  const at = ops.findIndex(isD12Read);
  assert.strictEqual(ops[at - 1] && ops[at - 1].path, `restaurants/${rid}/identity/hours`, `🔴 ${key}: D12's reads follow the release's hours read`);
}
// sensitivity (pure): a planted brand read on a REFUSED request, and a wrong shape on a release, are each caught
{
  const brand = (rid, f) => ({ db: 'rtdb', op: 'once', path: `restaurants/${rid}/identity/${f}` });
  const hours = { db: 'rtdb', op: 'once', path: 'restaurants/x_pizza/identity/hours' };
  const relGold = [{ op: 'update', keys: ['order_tracking/<tracking_token>'] }];
  assert.throws(() => assertNoD12('cash | paused | x_pizza', [brand('x_pizza', 'name')]), /makes none/, 'sensitivity: a brand read planted on a refused request');
  assert.doesNotThrow(() => checkD12('SCHEDULED sweep release | open | x_pizza', [hours, brand('x_pizza', 'display_name'), brand('x_pizza', 'name')], relGold));
  for (const bad of [[hours, brand('x_pizza', 'display_name')], [hours, brand('x_pizza', 'display_name'), brand('x_pizza', 'name'), brand('x_pizza', 'name')],
    [hours, brand('x_pizza', 'name'), brand('x_pizza', 'display_name')], [hours, brand('la_musa', 'display_name'), brand('la_musa', 'name')], [brand('x_pizza', 'display_name'), brand('x_pizza', 'name'), hours]]) {
    assert.throws(() => checkD12('SCHEDULED sweep release | open | x_pizza', bad, relGold), /D12's/, 'sensitivity: a missing / extra / reordered / foreign / misplaced release read');
  }
}

const onceProto = (() => { let p = Object.getPrototypeOf(rtdb.ref('x')); while (p && !Object.prototype.hasOwnProperty.call(p, 'once')) p = Object.getPrototypeOf(p); return p; })();
const realOnce = onceProto.once;
let FAIL_PREFIX = null;   // a read failure injected on every path under this prefix
onceProto.once = function (...a) { if (FAIL_PREFIX && rel(this.toString()).startsWith(FAIL_PREFIX)) return Promise.reject(new Error('UNAVAILABLE (injected read failure)')); return realOnce.apply(this, a); };
async function vanishingOrderAt(pathEq, nth, fn) {
  let k = 0; const prev = onceProto.once;
  onceProto.once = async function (...a) { if (rel(this.toString()) === pathEq && ++k === nth) await rtdb.ref(pathEq).remove(); return prev.apply(this, a); };
  try { return await fn(); } finally { onceProto.once = prev; }
}
const H_LOW = { 'x-client-app': 'orders', 'x-client-deployment': 'orders-xpizza', 'x-client-build': 'b1', 'x-client-compat': '1' };
const H_EQ = { 'x-client-app': 'orders', 'x-client-deployment': 'orders-xpizza', 'x-client-build': 'b2', 'x-client-compat': '2' };
const FLOOR = 2;

// ── the switch states ──────────────────────────────────────────────────────────────────────────────────────────────
const STATES = {
  absent: null,
  open: () => ({ paused: false, version: 2, op_id: 'op-open' }),
  expired: () => ({ paused: true, until: Date.now() - 1000, version: 3, op_id: 'op-exp' }),
  paused: () => ({ paused: true, version: 4, op_id: 'op-p' }),
  paused_until: () => ({ paused: true, until: Date.now() + 3600000, version: 5, op_id: 'op-pu' }),
  unknown_read: () => ({ paused: false, version: 6, op_id: 'op-ur' }),   // stored OPEN — but the read fails
  unknown_malformed: () => ({ paused: 'true', until: '123', version: 7, op_id: 'op-m' }),
};
const ADMIT = new Set(['absent', 'open', 'expired']);
const KIND = { paused: 'paused', paused_until: 'paused', unknown_read: 'unavailable', unknown_malformed: 'unavailable' };
async function setSwitch(rid, state) {
  FAIL_PREFIX = null;
  const v = STATES[state];
  if (v === null) await rtdb.ref(`order_control/${rid}`).remove();
  else await rtdb.ref(`order_control/${rid}/current`).set(v());
  resetReader();
  if (state === 'unknown_read') FAIL_PREFIX = 'order_control/';
}

// ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────
async function seed(rid) {
  await sourceRefOf(fs, rid).set(canonicalize(buildSourceFromCode(rid)));
  const { input } = buildPublishCandidate(rid, { activeVersionId: null }, { source_sha: `oc-${rid}` });
  await publishVersion(fs, rid, input, { expected: { activeVersionId: null }, mirror: makeRtdbMirror(rtdb) });
  await backfillIdentities(fs, rid, catalogSnapshot(rid), { captured: await getActivePointer(fs, rid) });
}
let LAST_SENT = null;   // §3 r2: the body the request actually POSTED — the stamp's real input (bound cases bind to it)
let LAST_HDR = {};      // LEDGER S1: the headers it sent (the snapshot's mode evidence, read by the real client-floor reader)
function post(handler, body, headers = {}) {
  LAST_SENT = body; LAST_HDR = headers;
  return new Promise((resolve, reject) => {
    const w = express(); w.use(express.json()); w.use(handler);
    const s = http.createServer(w).listen(0, '127.0.0.1', async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${s.address().port}/`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.MAKE_SECRET}`, ...headers }, body: JSON.stringify(body) });
        const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (_) {}
        s.close(() => resolve({ status: r.status, json: j, text: t, headers: { 'retry-after': r.headers.get('retry-after') } }));
      } catch (e) { s.close(() => reject(e)); }
    });
  });
}
const OPENH = { open: true, start: '00:00', end: '24:00' };
const HOURS = { sun: OPENH, mon: OPENH, tue: OPENH, wed: OPENH, thu: OPENH, fri: OPENH, sat: OPENH };
const identityFor = (rid) => ({ name: `Rest ${rid}`, phone: '+50400000000', active: true, hub_lat: 14.1, hub_lng: -87.2, delivery_radius_km: 8, version: 1, hours: HOURS });
let PH = 0;
const phoneFor = () => `9955${String(PH += 1).padStart(4, '0')}`;
function bodyFor(rid, oid, method, { qty = 1, redeem = false, phone, scheduledFor = null }) {
  const s = catalogSnapshot(rid);
  const it = s.items.find((i) => (rid === 'x_pizza' ? i.key === 'Carnivora' : i.key === 'dimsum_01'));
  const items = rid === 'x_pizza' ? [{ name: it.display.name, qty, price: it.price, extras: [] }] : [{ id: it.key, name: it.display.name, cat: it.display.cat, qty, price: it.price, extras: [] }];
  const rd = rid === 'x_pizza' ? { type: 'free_pizza_choice', item_id: 'Margherita', name: 'Margherita' } : { type: 'points_ala_carte', items: [{ id: 'rice_white', qty: 1, name: 'Arroz' }] };
  return { restaurant_id: rid, order_id: oid, customer_name: 'Order Control', customer_phone: phone, customer_email: 'oc@example.com', items_text: `${qty}x ${it.display.name}`, order_type: 'pickup', payment_method: method, items,
    ...(redeem ? { redeem: rd } : {}), ...(scheduledFor ? { scheduled_for: scheduledFor } : {}) };
}
const send = async (rid, oid, method, opts) => {
  const rec = REC; REC = null;   // the test's own reset is not recorded as the handler's
  await rtdb.ref('rate_limits').remove();   // every request is 127.0.0.1 — the per-IP limit is reset between requests (test env only)
  REC = rec;
  return post(method === 'online' ? app.chargeOnlineOrder : app.createOrder, bodyFor(rid, oid, method, opts), { 'x-firebase-id-token': `u_${rid}`, ...(opts.hdr || {}) });
};
function leaves(v, pre = '', out = new Map()) {
  if (v && typeof v === 'object') { for (const k of Object.keys(v)) leaves(v[k], pre ? `${pre}/${k}` : k, out); } else out.set(pre, JSON.stringify(v));
  return out;
}
const tree = async () => leaves((await rtdb.ref().get()).val() || {});

async function traced(oid, rid, request) {
  const prevFail = FAIL_PREFIX; FAIL_PREFIX = null;
  await rtdb.ref('rate_limits').remove();   // before the snapshot: the request's own reset (in send) is then a no-op
  const before = await tree();
  const pre = (await rtdb.ref(`orders/${oid}`).get()).val() || {};
  FAIL_PREFIX = prevFail;
  await require('./_catalog-clock').warmPhoneFlag(rtdb);   // the phone flag (30 s, never-awaited refresh) freshly read with the recorder OFF — no refresh lands inside the recording (advisor ruling B, 2026-11-01)
  const mark = CLOCK.loads().length;   // R1c: which rids THIS request cold-loads — observed, not inferred from the trace's shape
  REC = [];
  const r = await request();
  await Q.quiescent();   // R1b: every fire-and-forget write the handler issued has SETTLED inside the recording (was a fixed wait(300))
  const calls = REC; REC = null;
  const cold = CLOCK.coldSince(mark);
  FAIL_PREFIX = null;
  const after = await tree();
  const post_ = (await rtdb.ref(`orders/${oid}`).get()).val() || {};
  const subs = [];
  for (const o of [pre, post_]) for (const [k, v] of Object.entries(o)) if (/attempt_id$|poll_token$|tracking_token$|claim_id$/.test(k) && typeof v === 'string' && v.length >= 8) subs.push([v, `<${k}>`]);
  subs.push([oid, '<oid>'], [`u_${rid}`, '<uid>']);
  const norm = (s) => subs.reduce((acc, [from, to]) => acc.split(from).join(to), String(s))
    .replace(/\/-[A-Za-z0-9_-]{19}/g, '/<push>')
    .replace(/versions\/v-\d+-[0-9a-f]+/g, 'versions/<v>')   // the catalog version id is minted per run (publishVersion)
    .replace(/(restaurants\/[^/]+\/identity\/[^/]+\/ids\/)[^/?]+/g, '$1<id>')
    .replace(/(rate_limits\/[^/]+\/)[^/]+/g, '$1<key>')
    .replace(/(recent_order_content\/)[^/]+/g, '$1<key>');
  const ops = calls.map((x) => ({ ...x, ...(x.path !== undefined ? { path: norm(x.path) } : {}), ...(x.paths ? { paths: x.paths.map(norm).sort() } : {}), ...(x.keys ? { keys: x.keys.map(norm) } : {}) }));
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter((k) => before.get(k) !== after.get(k)).map(norm).sort();
  const body = r.json ? JSON.parse(norm(JSON.stringify(r.json)).replace(/https:\/\/pay\.test\/[^"]+/g, '<checkout_url>')) : null;
  if (body) for (const k of ['poll_token', 'tracking_token', 'attempt_id']) if (typeof body[k] === 'string') body[k] = `<${k}>`;
  const out = { status: r.status, body, headers: r.headers || {}, ops, changed, raw: r.json };
  COLD_OF.set(out, cold);   // beside the result, not in it: the result's shape is what the goldens hold
  POST_OF.set(out, post_);
  SENT_OF.set(out, LAST_SENT);
  // LEDGER S1 (cb008ac98): the DECLARED snapshot writes of this request — ledger_alloc/<oid> (cash create) and the hosted claim's
  // payment_attempts/<aid>/ledger — each VERIFIED equal to the real writer's (alloc-snapshot of the STORED order, the posted body,
  // the sent headers); only those exact normalized leaves may join a golden's expected change set
  {
    const decl = []; const body0 = LAST_SENT || {}; const hdrs = LAST_HDR || {};
    // only a snapshot THIS request wrote (a leaf differs before → after): an earlier case's snapshot on a reused id is not this request's
    const touched = (root) => [...new Set([...before.keys(), ...after.keys()])].some((k) => k.startsWith(`${root}/`) && before.get(k) !== after.get(k));
    const ra = touched(`ledger_alloc/${oid}`) ? LD.subtreeOf(after, `ledger_alloc/${oid}`, JSON.parse) : null;   // this suite's leaves are JSON-stringified (Codex #120 #1)
    if (ra) decl.push(...LD.declaredLeaves({ root: `ledger_alloc/${oid}`, written: ra, expected: LD.expectedSnapshot(post_, { body: body0, headers: hdrs }), label: `ledger_alloc ${oid}` }));
    for (const [aid, a] of Object.entries(LD.subtreeOf(after, 'payment_attempts', JSON.parse) || {})) {
      if (a && a.order_id === oid && a.ledger && touched(`payment_attempts/${aid}/ledger`)) decl.push(...LD.declaredLeaves({ root: `payment_attempts/${aid}/ledger`, written: a.ledger, expected: LD.expectedSnapshot(post_, { body: body0, headers: hdrs, hosted: true }), label: `attempt ledger ${oid}`, createdAtSkewMs: LD.HOSTED_SKEW_MS }));
    }
    LEDGER_OF.set(out, decl.map(norm).filter((q) => changed.includes(q)));
  }
  return out;
}

// ── the cases ─────────────────────────────────────────────────────────────────────────────────────────────────────
// expect: 'same' (unchanged in every switch state) | 'fresh' (refused when paused / unknown) | 'classify_failed' (503 when
// paused / unknown) | 'race' (the armed race guard refuses with the request's kind)
const CASES = [];
const def = (name, o) => CASES.push({ name, ...o });
const cashMade = async (rid, oid, phone, opts = {}) => { const r = await send(rid, oid, 'cash', { phone, ...opts }); assert.strictEqual(r.status, 200, `setup cash ${oid}: ${r.text.slice(0, 160)}`); };
const cardMade = async (rid, oid, phone, opts = {}) => { const r = await send(rid, oid, 'online', { phone, ...opts }); assert.strictEqual(r.status, 200, `setup card ${oid}: ${r.text.slice(0, 160)}`); };
const att = async (oid) => (await rtdb.ref(`orders/${oid}/active_attempt_id`).get()).val();
const resv = async (rid, oid) => (await rtdb.ref(`user_rewards/u_${rid}/${rid}/reservations/${oid}`).get()).val();

// createOrder
def('cash FRESH order', { path: 'cash', expect: 'fresh', setup: async () => {}, request: (rid, s) => send(rid, s.oid, 'cash', { phone: s.ph }) });
def('card_delivery FRESH order', { path: 'cash', expect: 'fresh', setup: async () => {}, request: (rid, s) => send(rid, s.oid, 'card_delivery', { phone: s.ph }) });
def('cash FRESH order with a reward', { path: 'cash', expect: 'fresh', setup: async () => {}, request: (rid, s) => send(rid, s.oid, 'cash', { phone: s.ph, redeem: true }) });
def('cash MATCHING retry of an accepted order', { path: 'cash', expect: 'same', noControlRead: true, setup: async (rid, oid, ph) => cashMade(rid, oid, ph), request: (rid, s) => send(rid, s.oid, 'cash', { phone: s.ph }) });
def('cash existing order, cart changed (order_exists)', { path: 'cash', expect: 'same', noControlRead: true, setup: async (rid, oid, ph) => cashMade(rid, oid, ph), request: (rid, s) => send(rid, s.oid, 'cash', { phone: s.ph, qty: 2 }) });
def('cash TERMINAL-SAFE delivered order (legacy literal)', { path: 'cash', expect: 'same', noControlRead: true, compose: 'mint', setup: async (rid, oid, ph) => { await cashMade(rid, oid, ph); await rtdb.ref(`orders/${oid}/status`).set('delivered'); }, request: (rid, s) => send(rid, s.oid, 'cash', { phone: s.ph }) });
def('cash below-floor request, order VANISHES before the create decision (:839 client_update_race)', { path: 'cash', expect: 'same', noControlRead: true, floor: true,
  setup: async (rid, oid, ph) => cashMade(rid, oid, ph, { hdr: H_EQ }), request: (rid, s) => vanishingOrderAt(`orders/${s.oid}`, 2, () => send(rid, s.oid, 'cash', { phone: s.ph, hdr: H_LOW })) });
// chargeOnlineOrder
def('card FRESH checkout', { path: 'card', expect: 'fresh', setup: async () => {}, request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph }) });
def('card FRESH checkout with a reward (nothing reserved)', { path: 'card', expect: 'fresh', setup: async () => {}, request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph, redeem: true }) });
def('card REUSE of a live checkout', { path: 'card', expect: 'same', setup: async (rid, oid, ph) => cardMade(rid, oid, ph), request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph }) });
def('card REUSE of a live checkout holding a reward (the hold stays)', { path: 'card', expect: 'same', setup: async (rid, oid, ph) => cardMade(rid, oid, ph, { redeem: true }), request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph, redeem: true }) });
def('card IN PROGRESS (attempt creating)', { path: 'card', expect: 'same', setup: async (rid, oid, ph) => { await cardMade(rid, oid, ph); await rtdb.ref(`payment_attempts/${await att(oid)}/hosted_state`).set('creating'); }, request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph }) });
def('card ALREADY PAID', { path: 'card', expect: 'same', setup: async (rid, oid, ph) => { await cardMade(rid, oid, ph); await rtdb.ref(`orders/${oid}/payment_status`).set('confirmed'); }, request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph }) });
def('card existing checkout, cart changed (order_exists)', { path: 'card', expect: 'same', setup: async (rid, oid, ph) => cardMade(rid, oid, ph), request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph, qty: 2 }) });
def('card CLASSIFIER FAILS on a live checkout', { path: 'card', expect: 'classify_failed', setup: async (rid, oid, ph) => cardMade(rid, oid, ph),
  request: async (rid, s) => { FAIL_CLASSIFY = true; try { return await send(rid, s.oid, 'online', { phone: s.ph }); } finally { FAIL_CLASSIFY = false; } } });
// the race guard: classified reuse / in_progress, then the state drifts to a fresh issuance before the acquire
const drifting = (fn) => async (rid, s) => { DRIFT = async () => { DRIFT = null; await fn(s); }; try { return await send(rid, s.oid, 'online', { phone: s.ph, ...(s.redeem ? { redeem: true } : {}) }); } finally { DRIFT = null; } };
def('RACE reuse → ROTATE (checkout expires)', { path: 'card', expect: 'race', setup: async (rid, oid, ph) => cardMade(rid, oid, ph),
  request: drifting(async (s) => rtdb.ref(`payment_attempts/${await att(s.oid)}/hosted_expires_at`).set(1)) });
def('RACE reuse → INSTALL (lock pointer cleared)', { path: 'card', expect: 'race', setup: async (rid, oid, ph) => cardMade(rid, oid, ph),
  request: drifting(async (s) => rtdb.ref(`orders/${s.oid}/active_attempt_id`).remove()) });
def('RACE reuse → RECOVER (attempt record gone)', { path: 'card', expect: 'race', setup: async (rid, oid, ph) => cardMade(rid, oid, ph),
  request: drifting(async (s) => rtdb.ref(`payment_attempts/${await att(s.oid)}`).remove()) });
def('RACE in_progress → ROTATE (create failed)', { path: 'card', expect: 'race', setup: async (rid, oid, ph) => { await cardMade(rid, oid, ph); await rtdb.ref(`payment_attempts/${await att(oid)}/hosted_state`).set('creating'); },
  request: drifting(async (s) => rtdb.ref(`payment_attempts/${await att(s.oid)}/hosted_state`).set('failed_create')) });
def('RACE with a REUSED reward hold (kept)', { path: 'card', expect: 'race', hold: 'reused', redeem: true, setup: async (rid, oid, ph) => cardMade(rid, oid, ph, { redeem: true }),
  request: drifting(async (s) => rtdb.ref(`payment_attempts/${await att(s.oid)}/hosted_expires_at`).set(1)) });
def('RACE with a RE-RESERVED reward hold (released)', { path: 'card', expect: 'race', hold: 're_reserved', redeem: true,
  setup: async (rid, oid, ph) => { await cardMade(rid, oid, ph, { redeem: true }); const r = await resv(rid, oid); await rtdb.ref(`user_rewards/u_${rid}/${rid}`).update({ [`reservations/${oid}/state`]: 'released', reserved: 0 }); assert.ok(r); },
  request: drifting(async (s) => rtdb.ref(`payment_attempts/${await att(s.oid)}/hosted_expires_at`).set(1)) });
def('RACE with a CREATED reward hold (released)', { path: 'card', expect: 'race', hold: 'created', redeem: true,
  setup: async (rid, oid, ph) => { await cardMade(rid, oid, ph, { redeem: true }); await rtdb.ref(`user_rewards/u_${rid}/${rid}`).update({ [`reservations/${oid}`]: null, reserved: 0 }); },
  request: drifting(async (s) => rtdb.ref(`payment_attempts/${await att(s.oid)}/hosted_expires_at`).set(1)) });

// ── the real pages, composed with the real handler's answers ──────────────────────────────────────────────────────
let H = null;
// the FIRST charge request gets the recorded answer; a resend goes to the REAL handler (so a minted resubmit meets the switch)
async function pageRun(dir, c, rid, first, { realResend = false, method = 'cash', repeat = false } = {}) {
  const B = H.BRAND[dir];
  const w = H.loadForm(dir);
  const sends = [];
  const idle = new Promise(() => {});
  w.__respond = (url, init) => {
    if (url.includes('/menu/')) return H.res(H.envelope(B.rid, { dishes: [], extras: [] }));
    if (url.includes('quoteOrder')) return H.res({ ok: true, total_cents: 1, net_total_cents: 1 });
    if (/createOrder|chargeOnlineOrder/.test(url)) {
      const body = JSON.parse((init && init.body) || '{}');
      const k = sends.length; sends.push({ url, order_id: body.order_id, answer: null });
      const respond = (st, b) => { sends[k].answer = { status: st, body: b }; return Promise.resolve({ ok: st >= 200 && st < 300, status: st, headers: { get: () => null }, json: () => Promise.resolve(b), text: () => Promise.resolve(JSON.stringify(b)) }); };
      if (k === 0 || repeat) return respond(first.status, first.raw);
      if (!realResend) return respond(200, { ok: true, order_id: body.order_id, tracking_token: 't' });
      // the resubmit through the REAL handler, with the restaurant (the brand of THIS page) under the switch
      return send(rid, body.order_id, 'cash', { phone: phoneFor() }).then((r) => respond(r.status, r.json));
    }
    return idle;
  };
  await H.settle();
  const dish = w.liveMenuGlobalGet('MENU').find((d) => d.price > 0 && !d.variantOf && !(w.itemIsLauncher && w.itemIsLauncher(d)));
  w.chg(dish.id, 1); w.requestServerQuote(); await H.settle();
  assert.ok(w.buildOrder(), `${dir}: premise — the page composes an order`);
  const p = method === 'card' ? (w.selectPay('online'), w.processPixelPay()) : w.submitOrder('confirmed');
  if (p && p.catch) p.catch(() => {});
  await H.settle(); await H.settle();
  return sends;
}

(async () => {
  H = await import(path.join(__dirname, '..', '..', 'form-harness.mjs'));
  for (const rid of ['x_pizza', 'la_musa']) { await seed(rid); await rtdb.ref(`restaurants/${rid}/identity`).set(identityFor(rid)); }
  await rtdb.ref('config/redemption_enabled').set(true);
  for (const rid of ['x_pizza', 'la_musa']) await rtdb.ref(`user_rewards/u_${rid}/${rid}`).set({ balance: 100000, reserved: 0 });

  const results = {};
  let ci = 0;
  // `into` / `setupRender`: the render-ON companion's own maps, and the render its SETUP runs under (default: the request's)
  const runCase = async (c, into = results, { setupRender = null } = {}) => {
    for (const state of Object.keys(STATES)) {
      for (const rid of ['x_pizza', 'la_musa']) {
        ci += 1;
        const oid = `oc_${String(ci).padStart(4, '0')}_${rid}`;
        const ph = phoneFor();
        await setSwitch(rid, 'absent'); FAIL_PREFIX = null;
        if (setupRender === null) await c.setup(rid, oid, ph);   // the REAL writers, with the switch absent
        else await RP.withRender(setupRender, () => c.setup(rid, oid, ph));
        await setSwitch(rid, state);
        const holdBefore = c.hold ? await resv(rid, oid) : null;
        const r = await traced(oid, rid, () => c.request(rid, { oid, ph, redeem: !!c.redeem }));
        FAIL_PREFIX = null;
        r.holdBefore = holdBefore; r.holdAfter = c.hold ? await resv(rid, oid) : null;
        r.orderAfter = (await rtdb.ref(`orders/${oid}`).get()).val();
        into[`${c.name} | ${state} | ${rid}`] = r;
        await setSwitch(rid, 'absent');
      }
    }
  };
  for (const c of CASES.filter((x) => !x.floor)) await runCase(c);
  // ── RENDER-ON COMPANION runs (asserted after the baseline comparison) ─────────────────────────────────────────────
  //   ON  — every (non-floor) case, setup AND request with render ON: the steady state after the flip;
  //   ONT — every reward case issued with render OFF and retried with render ON: the orders in flight across the flip;
  //   MUT — the hold-release races with render ON and the drift MOVED to bound-reuse's classify: must go RED.
  const onRes = {}; const ontRes = {}; const mutRes = {};
  const isRewardCase = (c) => !!c.redeem || /reward/.test(c.name);
  const isHoldRelease = (c) => c.hold === 're_reserved' || c.hold === 'created';
  await RP.withRender(true, async () => {
    for (const c of CASES.filter((x) => !x.floor)) await runCase(c, onRes);
    for (const c of CASES.filter((x) => !x.floor && isRewardCase(x))) await runCase(c, ontRes, { setupRender: false });
    DRIFT_AT = 'bound-reuse';
    try { for (const c of CASES.filter(isHoldRelease)) await runCase(c, mutRes); } finally { DRIFT_AT = 'gate'; }
  });
  await rtdb.ref('platform_config/client_floor/orders').set(FLOOR);
  await wait(require('../client-floor').FLOOR_TTL_MS + 1500);
  for (const c of CASES.filter((x) => x.floor)) await runCase(c);
  await rtdb.ref('platform_config/client_floor/orders').remove();
  await wait(require('../client-floor').FLOOR_TTL_MS + 1500);

  // ── the scheduled seam (real sweep + real manual release) ──────────────────────────────────────────────────────
  const sched = {};
  const slotFor = () => { const now = Date.now(); for (let k = 2; k < 400; k++) { const t = Math.ceil((now + k * 15 * 60000) / (15 * 60000)) * 15 * 60000; if (SCHED.validateScheduledFor(HOURS, t, now, 'pickup').valid) return t; } throw new Error('no valid slot'); };
  const schedMade = async (rid, oid) => {
    const r = await send(rid, oid, 'cash', { phone: phoneFor(), scheduledFor: slotFor() });
    assert.strictEqual(r.status, 200, `setup scheduled ${oid}: ${r.text.slice(0, 200)}`);
    const o = (await rtdb.ref(`orders/${oid}`).get()).val();
    assert.strictEqual(o.status, 'scheduled', `setup: ${oid} is held as scheduled`);
    await rtdb.ref(`orders/${oid}/release_at`).set(Date.now() - 1000);   // due now (the slot itself is still valid)
  };
  const sweep = () => app.sweepScheduledReleases.run({});
  const manual = (oid) => post(app.releaseScheduledOrder, { order_id: oid }, { Authorization: `Bearer ${process.env.RECON_SECRET}` });
  const parkOthers = async () => {   // only the order under test is due
    const all = (await rtdb.ref('orders').orderByChild('status').equalTo('scheduled').once('value')).val() || {};   // once (as the sweep): get() refuses an un-indexed query on this namespace
    const u = {}; for (const id of Object.keys(all)) u[`orders/${id}/release_at`] = Date.now() + 365 * 86400000;
    if (Object.keys(u).length) await rtdb.ref().update(u);
  };
  for (const state of Object.keys(STATES)) {
    for (const rid of ['x_pizza', 'la_musa']) {
      const oid = `ocs_${state}_${rid}`;
      await setSwitch(rid, 'absent'); await parkOthers();
      await schedMade(rid, oid);
      await setSwitch(rid, state);
      const r = await traced(oid, rid, () => sweep().then(() => ({ status: 0, json: null })));
      r.orderAfter = (await rtdb.ref(`orders/${oid}`).get()).val();
      results[`SCHEDULED sweep release | ${state} | ${rid}`] = r;
      sched[`sweep|${state}|${rid}`] = r;
      await setSwitch(rid, 'absent');
      await rtdb.ref(`orders/${oid}/release_at`).set(Date.now() + 365 * 86400000);
    }
  }

  const golden = CAPTURE ? null : JSON.parse(fsys.readFileSync(GOLDEN, 'utf8'));
  if (process.env.ORDER_CONTROL_DUMP) fsys.writeFileSync(process.env.ORDER_CONTROL_DUMP, JSON.stringify(results, null, 1));
  if (process.env.ORDER_CONTROL_DUMP_RENDER_ON) fsys.writeFileSync(process.env.ORDER_CONTROL_DUMP_RENDER_ON, JSON.stringify({ on: onRes, ont: ontRes, mut: mutRes }, null, 1));
  const FAILS = [];
  const check = (fn) => { try { fn(); } catch (e) { FAILS.push(e.message.split('\n')[0]); } };
  // THIS call's own hold: reserved BY this call and then released (PB-2 ruling (A)). `state === 'released'` alone is vacuous
  // for the re-reserved case — its setup already left the hold released, so a call that never reserved passes too. So
  // the hold's own transition counter must have moved by exactly 2 (reserve +1, release +1) and the call must have
  // issued exactly those two transactions on the customer's reward balance.
  const assertOwnHoldReleased = (r, rid, key) => {
    assert.strictEqual(r.holdAfter && r.holdAfter.state, 'released', `🔴 ${key}: THIS call's own hold is released (never left held)`);
    const seq0 = (r.holdBefore && r.holdBefore.seq) || 0;
    assert.strictEqual(r.holdAfter.seq, seq0 + 2, `🔴 ${key}: THIS call reserved the hold and released it (seq ${seq0} → ${r.holdAfter.seq}, want ${seq0 + 2})`);
    const tx = r.ops.filter((o) => o.db === 'rtdb' && o.op === 'transaction' && o.path === `user_rewards/<uid>/${rid}`);
    assert.strictEqual(tx.length, 2, `🔴 ${key}: exactly the reserve + release transactions on the reward balance (got ${tx.length})`);
  };
  const stripControl = (ops, label) => DR.without(ops, label, { ignore: isTestOp, ...(/^SCHEDULED sweep release/.test(label) ? { expected: 0 } : {}) }).filter((o) => !isControlRead(o) && !isTestOp(o) && !isCacheRefresh(o) && !isExtrasModeRead(o) && !isD12Read(o) && !isO1aActiveRead(o));   // DRYRUN (2e): + 5f's O1a INACTIVE-hold read (b85245ef) on S3a's DR.without form
  const goldOps = (ops) => ops.filter((o) => !isTestOp(o) && !isCacheRefresh(o) && !isExtrasModeRead(o));   // the frozen golden predates the envío read
  const tally = { same: 0, refused: 0 };
  let O1A_SEEN = 0;   // O1a §5: the six declared cells, counted
  for (const [key, r] of Object.entries(results)) {
    const [name, state] = key.split(' | ');
    const c = CASES.find((x) => x.name === name) || { name, expect: 'scheduled' };
    check(() => {
      if (CAPTURE) {
        assert.ok(!r.ops.some(isControlRead), `${key}: the baseline reads no switch`);
        return;
      }
      assertExtrasDeclared(key, r.ops);
      const g = golden.cases[key];
      assert.ok(g, `${key}: present in the frozen baseline`);
      const refused = c.expect !== 'same' && !ADMIT.has(state);
      if (!refused) {
        // UNCHANGED — status, body, headers, call sequence (minus only the control read), changed paths
        assert.strictEqual(r.status, g.status, `🔴 ${key}: status changed (${g.status} → ${r.status})`);
        assert.deepStrictEqual(r.body, g.body, `🔴 ${key}: body changed`);
        assert.deepStrictEqual(r.headers, g.headers, `🔴 ${key}: headers changed`);
        checkD12(key, r.ops, g.ops);
        checkO1a(key, r.ops);
        const s3c = SD.stampContent({ route: c.path === 'card' ? 'chargeOnlineOrder' : 'createOrder', sent: SENT_OF.get(r), post: POST_OF.get(r) });   // the content the route stamped (createOrder: posted; charge: posted + server reward lines)
        // codex r2 P2 — the mode is DECLARED from what the case IS (a changed cart / a vanished order stamps content it does not persist)
        const mode = /chang|VANISH/i.test(c.name) ? 'unbound' : 'bound';
        if (/FRESH/.test(c.name)) assert.ok((LEDGER_OF.get(r) || []).length > 0, `🔴 ${key}: the fresh placement writes S1's declared snapshot (non-vacuity)`);
        const cs = SD.compareShape(c.path === 'card' ? preExclusiveClaimOps(preProbeHoistOps(stripLedger(stripControl(prePendingSweepOps(key, r.ops, PS_DELTA), key), r), HOIST_DELTA), CLAIM_DELTA) : stripLedger(stripControl(r.ops, key), r), goldOps(g.ops), { mode, content: s3c, route: c.path === 'card' ? 'chargeOnlineOrder' : 'createOrder', label: key });
        if (JSON.stringify(stripLedger(stripControl(r.ops, key), r)) !== JSON.stringify(goldOps(g.ops))) S3_DIFF += 1;
        assert.deepStrictEqual(cs.actual, cs.expected, `🔴 ${key}: the call sequence changed beyond the control read — ${RD.opsDiff(cs.expected, cs.actual)}`);
        if (/^SCHEDULED sweep release \|/.test(key)) {
          O1A_SEEN += 1;
          // NEGATIVE (in-suite, O1a §5): the declaration strips exactly O1a's read — an unexpected extra read on the same cell is still a diff
          const planted = [...r.ops, { db: 'rtdb', op: 'once', path: `restaurants/${key.split(' | ')[2]}/identity/unexpected` }];
          const neg = SD.compareShape(c.path === 'card' ? preExclusiveClaimOps(stripControl(planted, key), CLAIM_DELTA) : stripControl(planted, key), goldOps(g.ops),   /* DRYRUN (2e): S3a's stripControl(ops, label) — the label sets DR.without's expected:0 on SCHEDULED cells; without it the negative THROWS instead of diffing */ { mode, content: s3c, route: c.path === 'card' ? 'chargeOnlineOrder' : 'createOrder', label: `${key} (negative)` });
          assert.notDeepStrictEqual(neg.actual, neg.expected, `🔴 ${key}: NEGATIVE — an unexpected extra read must still turn the cell RED`);
        }
        const ch = SD.changedShape(c.path === 'card' ? prePendingSweepChanged(key, r.changed, PS_DELTA) : r.changed, expectedChangedLedger(expectedChangedS1d(expectedChangedD12b(g.changed), { versioned: FIXTURES_VERSIONED }), r), { content: s3c, bound: cs.bound, route: c.path === 'card' ? 'chargeOnlineOrder' : 'createOrder', label: key });
        // §3 r3 (codex r3 P1): a card request that wrote its pending order PERSISTED the content keys of the content it stamped
        const post = POST_OF.get(r) || {};
        if (c.path === 'card' && cs.bound && s3c && post.payment_method === 'online' && post.items_text === s3c.itemsText) {
          S3_KEYS += 1;
          assert.strictEqual(post.content_key, require('../order-dedup').orderContentKey(s3c), `🔴 ${key}: the pending order persists content_key = the stamped content's key`);
          assert.ok((post.content_legacy_order != null) !== (typeof post.content_key_legacy_reason === 'string'), `🔴 ${key}: exactly one of content_legacy_order / content_key_legacy_reason (${JSON.stringify([post.content_legacy_order, post.content_key_legacy_reason])})`);
          assert.ok(!('content_key_legacy' in post), `🔴 ${key}: no free-floating legacy key is stored (r4)`);
          if (post.content_legacy_order != null) assert.ok(require('../order-dedup').legacyKeyByOrder(s3c, post.content_legacy_order, post.reward_text_appended || null), `🔴 ${key}: the persisted permutation is a valid permutation of the order's own lines`);
        }
        // §3 r5: a request that redeemed and wrote its order persisted EXACTLY what its server appended (provenance), on both routes
        const sentB = SENT_OF.get(r) || {};
        if (cs.bound && post.redemption && sentB.redeem && typeof sentB.items_text === 'string' && post.items_text !== sentB.items_text) {
          S3_PROV += 1;
          assert.strictEqual(typeof post.reward_text_appended, 'string', `🔴 ${key}: a redeemed order persists reward_text_appended`);
          assert.strictEqual(post.items_text, sentB.items_text + post.reward_text_appended, `🔴 ${key}: reward_text_appended is EXACTLY the persisted text minus the posted one`);
        }
        assert.deepStrictEqual(ch.actual, ch.expected, `🔴 ${key}: the changed-path set changed (beyond D12b's declared tracking field)`);
        const reads = r.ops.filter(isControlRead);
        if (c.noControlRead) assert.strictEqual(reads.length, 0, `🔴 ${key}: an existing-order / :839 answer must read NO switch (§0.5)`);
        else assert.ok(reads.every((o) => o.op === 'once' && /^order_control\/[^/]+\/current$/.test(o.path)), `${key}: only reads of order_control/<rid>/current`);
        tally.same += 1;
        return;
      }
      // REFUSED — the baseline admitted it
      assertNoD12(key, r.ops);   // codex D12 r1 P2-2: refused requests (incl. a refused scheduled release) make NO brand read
      const kind = c.expect === 'classify_failed' ? 'unavailable' : KIND[state];
      const want = kind === 'paused' ? { status: 423, body: PAUSED_BODY, ra: null } : { status: 503, body: UNAV_BODY, ra: '2' };
      if (c.expect === 'scheduled') return;   // asserted below
      assert.ok(g.status >= 200 && g.status < 300, `${key}: reproduce-first — the baseline ADMITTED it (${g.status})`);
      assert.strictEqual(r.status, want.status, `🔴 ${key}: ${want.status} expected, got ${r.status} ${JSON.stringify(r.raw)}`);
      assert.deepStrictEqual(r.raw, want.body, `🔴 ${key}: the exact refusal body`);
      assert.deepStrictEqual(Object.keys(r.raw), Object.keys(want.body), `${key}: the exact key set and order`);
      assert.strictEqual(r.headers['retry-after'], want.ra, `${key}: Retry-After`);
      if (c.expect === 'race') {
        // the drift itself is the concurrent writer's write; the refused request ran no CAS and claimed no attempt
        assert.ok(!r.ops.some((o) => o.db === 'rtdb' && o.op === 'transaction' && o.path === 'orders/<oid>'), `🔴 ${key}: the CAS never ran (refused BEFORE it)`);
        assert.ok(!r.ops.some((o) => o.db === 'rtdb' && o.op === 'update' && /^payment_attempts\//.test(o.path)), `🔴 ${key}: no attempt was claimed`);
        if (c.hold === 'reused') assert.strictEqual(r.holdAfter && r.holdAfter.state, 'reserved', `🔴 ${key}: an existing payable checkout's hold stays HELD`);
        if (c.hold === 're_reserved' || c.hold === 'created') assertOwnHoldReleased(r, key.split(' | ')[2], key);
      } else {
        assert.ok(!r.ops.some((o) => WRITE_OPS.has(o.op) && !isTestOp(o)), `🔴 ${key}: refused BEFORE any write (${JSON.stringify(r.ops.filter((o) => WRITE_OPS.has(o.op)))})`);
        assert.deepStrictEqual(r.changed, [], `🔴 ${key}: nothing changed`);
      }
      tally.refused += 1;
    });
  }

  if (!CAPTURE) check(() => assert.strictEqual(O1A_SEEN, 6, `🔴 O1a §5: exactly the 6 SCHEDULED sweep release cells (absent/open/expired × x_pizza/la_musa) were compared (got ${O1A_SEEN})`));

  // ── RENDER-ON COMPANION (1D add-product B, PB-2 ruling (A)) ─────────────────────────────────────────────────────────
  // Each render-ON result is compared with the render-OFF result of the SAME case, state and restaurant in THIS process
  // (itself == the frozen baseline above). What render ON changes, by the code that changes it:
  //   • a card request with a reward runs the bound-reuse probe right after the customer check (catalog/bound-reuse.js):
  //       – a live checkout ISSUED with render ON whose hold is still THIS order's (the reuse cases) → the FULL probe answers
  //         the bound reuse: the render-OFF prefix + exactly the probe, ending there; the render-OFF reuse's status and
  //         body; READ-ONLY (nothing changed, the hold untouched). The race cell's drift never fires: the gate never runs;
  //       – a render-ON order whose hold is NOT this order's (the hold-release races) → the full probe returns null, then
  //         the render-OFF trace unchanged (+ the probe inserted), the same race refusal, the own hold released;
  //       – no bound fingerprint (a fresh order, or an order issued with render OFF) → + exactly the probe's order read;
  //   • a reward order is written with its charge-input fingerprint (index.js: charge_inputs_fp) → + that one path when
  //     the request wrote the order's binding;
  //   • everything else — every cash case, every card case without a reward — byte-equal to the render-OFF run.
  // THE CATALOG CACHE TRAFFIC: under the R1c catalog clock (installed before index.js) no catalog cache refills inside this
  // run, so the only catalog traffic set aside — on BOTH sides, like the floor's cached read (isCacheRefresh) — is the
  // process's ONE COLD load per restaurant, leading the first request that met it (test/_render-delta.js makeColdOnly).
  // A GATE / CTX re-read is never set aside: it stays in the comparison and shows.
  let companion = { on: 0, ont: 0, probed: 0, bound: 0, mut: 0 };
  if (!CAPTURE) {
    const NO = (ops) => RD.normOps(ops.filter((o) => !isTestOp(o) && !isCacheRefresh(o) && !isExtrasModeRead(o)));   // inputs already through DR.without
    const REUSE_REF = 'card REUSE of a live checkout holding a reward (the hold stays)';
    const BOUND = new Set([REUSE_REF, 'RACE with a REUSED reward hold (kept)']);
    const compare = (pass, key, on, c, steady) => {
      const [, state, rid] = key.split(' | ');
      const off = results[key];
      const L = `${key} (render ON${steady ? '' : ', issued with render OFF'})`;
      assert.ok(off && on, `${L}: ran on both sides`);
      const offOps = NO(FILL.strip(DR.without(off.ops, `${L} [render-OFF side]`, { ignore: isTestOp }), rid, off, `${L} [render-OFF side]`, { ignore: isTestOp, cold: COLD_OF.get(off) })); const onOps = NO(FILL.strip(DR.without(on.ops, L, { ignore: isTestOp }), rid, on, L, { ignore: isTestOp, cold: COLD_OF.get(on) }));   // S3a: the declared envío read is set aside first (it leads the request)
      const reward = c.path === 'card' && isRewardCase(c);
      if (steady && BOUND.has(c.name)) {
        const ref = results[`${REUSE_REF} | ${state} | ${rid}`];
        assert.strictEqual(on.status, ref.status, `🔴 ${L}: the bound reuse answers the render-OFF reuse's status`);
        assert.deepStrictEqual(on.body, ref.body, `🔴 ${L}: the bound reuse answers the render-OFF reuse's body`);
        assert.deepStrictEqual(on.headers, ref.headers, `🔴 ${L}: headers`);
        assert.deepStrictEqual(on.changed, [], `🔴 ${L}: the bound reuse is READ-ONLY (nothing changed)`);
        assert.deepStrictEqual(on.holdAfter, on.holdBefore, `🔴 ${L}: the hold is untouched (still this order's, reserved)`);
        RD.assertShortCircuit(offOps, onOps, RD.afterOrderProbe(offOps, L), RD.PROBE_FULL(rid), L);
        companion.bound += 1;
        return;
      }
      assert.strictEqual(on.status, off.status, `🔴 ${L}: status (${off.status} → ${on.status})`);
      assert.deepStrictEqual(on.body, off.body, `🔴 ${L}: body`);
      assert.deepStrictEqual(on.headers, off.headers, `🔴 ${L}: headers`);
      assert.strictEqual(on.holdAfter && on.holdAfter.state, off.holdAfter && off.holdAfter.state, `🔴 ${L}: the hold ends as with render OFF`);
      const wroteBinding = reward && off.changed.includes('orders/<oid>/payment_fingerprint');
      if (wroteBinding) assert.strictEqual(typeof (on.orderAfter && on.orderAfter.charge_inputs_fp), 'string', `${L}: premise — the order carries its bound charge-input fingerprint`);
      const wantChanged = [...off.changed, ...(wroteBinding ? ['orders/<oid>/charge_inputs_fp'] : [])].map(RD.contentHash).sort();
      assert.deepStrictEqual(on.changed.map(RD.contentHash).sort(), wantChanged, `🔴 ${L}: the changed-path set`);
      if (!reward) { RD.assertSameOps(offOps, onOps, L); return; }
      const full = steady && isHoldRelease(c), probe = full ? RD.PROBE_FULL(rid) : RD.PROBE_ABSENT();
      RD.assertInserted(offOps, onOps, full ? RD.afterOrderProbe(offOps, L) : RD.afterUidCheck(offOps, L), probe, L);
      companion.probed += 1;
      if (isHoldRelease(c) && !ADMIT.has(state)) assertOwnHoldReleased(on, rid, L);   // §0b.4 with render ON
      if (c.hold === 'reused' && !ADMIT.has(state)) assert.strictEqual(on.holdAfter && on.holdAfter.state, 'reserved', `🔴 ${L}: an existing payable checkout's hold stays HELD`);
    };
    for (const [key, on] of Object.entries(onRes)) { const c = CASES.find((x) => x.name === key.split(' | ')[0]); check(() => { compare('ON', key, on, c, true); companion.on += 1; }); }
    for (const [key, on] of Object.entries(ontRes)) { const c = CASES.find((x) => x.name === key.split(' | ')[0]); check(() => { compare('ONT', key, on, c, false); companion.ont += 1; }); }
    // the MUTANT: the drift at bound-reuse's classify → every refused hold-release race must FAIL the own-hold assertion
    for (const [key, r] of Object.entries(mutRes)) {
      const [, state, rid] = key.split(' | ');
      if (ADMIT.has(state)) continue;
      check(() => {
        assert.throws(() => assertOwnHoldReleased(r, rid, key), /THIS call/, `🔴 MUTANT ${key}: with the drift at bound-reuse's classify the own-hold assertion must go RED — it stayed green`);
        companion.mut += 1;
      });
    }
    check(() => assert.ok(companion.probed > 0 && companion.bound > 0 && companion.mut === 16, `render-ON companion: premise — the probe, the bound reuse and all 16 mutant cells exercised (${JSON.stringify(companion)})`));
    check(() => { companion.fill = FILL.assertBounded('render-ON companion'); });
  }

  // the scheduled holds (candidate)
  if (!CAPTURE) {
    for (const rid of ['x_pizza', 'la_musa']) {
      for (const state of Object.keys(STATES)) {
        const r = sched[`sweep|${state}|${rid}`];
        check(() => {
          if (ADMIT.has(state)) { assert.ok(['new'].includes(r.orderAfter.status), `${rid}/${state}: released (${r.orderAfter.status})`); assert.strictEqual(r.orderAfter.control_held, undefined); return; }
          const cause = KIND[state];
          assert.strictEqual(r.orderAfter.status, 'scheduled', `🔴 sweep ${rid}/${state}: HELD, not released`);
          assert.strictEqual(r.orderAfter.release_claim_id, undefined, 'release ownership cleared'); assert.strictEqual(r.orderAfter.releasing_since, undefined);
          assert.deepStrictEqual(Object.keys(r.orderAfter.control_held).sort(), ['at', 'cause']);
          assert.strictEqual(r.orderAfter.control_held.cause, cause, `sweep ${rid}/${state}: cause ${cause}`);
          assert.ok(!r.orderAfter.tracking_token && !r.orderAfter.materialized_at && !r.orderAfter.released_at, 'NO materialization');
          assert.ok(!r.changed.some((p) => /^(tasks|order_tracking)\//.test(p)), 'no task / tracking written');
        });
      }
    }
  }

  // ── the scheduled scenarios (candidate only; the baseline has no switch) ────────────────────────────────────────
  if (!CAPTURE) {
    for (const rid of ['x_pizza', 'la_musa', 'r3_synthetic']) {
      await check2(async () => {
        if (rid === 'r3_synthetic') {
          // a THIRD synthetic restaurant at the real release seam: its own identity, a scheduled order written the shape
          // createOrder writes, paused through the same switch — held, then released after the resume, no code change
          await rtdb.ref('restaurants/r3_synthetic/identity').set(identityFor('r3_synthetic'));
          await parkOthers();
          const base = (await rtdb.ref('orders/ocs_open_x_pizza').get()).val();
          await rtdb.ref('orders/ocs3_r3').set({ ...base, order_id: 'ocs3_r3', restaurant_id: 'r3_synthetic', status: 'scheduled', scheduled_for: slotFor(), release_at: Date.now() - 1000,
            tracking_token: null, materialized_at: null, released_at: null, release_claim_id: null, releasing_since: null });
          await rtdb.ref('order_control/r3_synthetic/current').set({ paused: true, version: 1, op_id: 'op-r3' }); resetReader();
          await sweep();
          let o = (await rtdb.ref('orders/ocs3_r3').get()).val();
          assert.strictEqual(o.status, 'scheduled'); assert.strictEqual(o.control_held.cause, 'paused');
          await rtdb.ref('order_control/r3_synthetic/current').set({ paused: false, version: 2, op_id: 'op-r3b' }); resetReader();
          await sweep();
          o = (await rtdb.ref('orders/ocs3_r3').get()).val();
          assert.strictEqual(o.status, 'new', 'released after the resume'); assert.strictEqual(o.control_held, undefined, 'marker cleared');
          return;
        }
        // hold → AUTO-RESUME at until (no writer) → release; the marker cleared
        const oid = `ocs_auto_${rid}`;
        await setSwitch(rid, 'absent'); await parkOthers(); await schedMade(rid, oid);
        const until = Date.now() + 2500;
        await rtdb.ref(`order_control/${rid}/current`).set({ paused: true, until, version: 9, op_id: 'op-auto' }); resetReader();
        await sweep();
        let o = (await rtdb.ref(`orders/${oid}`).get()).val();
        assert.strictEqual(o.status, 'scheduled', `${rid}: held while paused until`); assert.strictEqual(o.control_held.cause, 'paused');
        const heldAt = o.control_held.at;
        await sweep();   // a second sweep while still paused: the marker is DEDUPLICATED (its `at` kept)
        o = (await rtdb.ref(`orders/${oid}`).get()).val();
        assert.strictEqual(o.control_held.at, heldAt, `${rid}: control_held deduplicated`);
        await wait(until - Date.now() + 200);
        await sweep();   // the SAME cached node, `until` now past → OPEN: released, no writer touched the switch
        o = (await rtdb.ref(`orders/${oid}`).get()).val();
        assert.strictEqual(o.status, 'new', `${rid}: auto-resumed → released`); assert.strictEqual(o.control_held, undefined, `${rid}: the marker is cleared on release`);
        const sw = (await rtdb.ref(`order_control/${rid}/current`).get()).val();
        assert.strictEqual(sw.op_id, 'op-auto', 'the switch itself was never written');
        // an EXPIRED slot while held → today's block-and-alert on resume, the marker cleared
        const oid2 = `ocs_exp_${rid}`;
        await setSwitch(rid, 'absent'); await parkOthers(); await schedMade(rid, oid2);
        await setSwitch(rid, 'paused'); await sweep();
        o = (await rtdb.ref(`orders/${oid2}`).get()).val(); assert.strictEqual(o.control_held.cause, 'paused');
        await rtdb.ref(`orders/${oid2}/scheduled_for`).set(Date.now() - 6 * 3600000);   // the slot passed while held
        await setSwitch(rid, 'absent'); await sweep();
        o = (await rtdb.ref(`orders/${oid2}`).get()).val();
        assert.strictEqual(o.status, 'scheduled'); assert.strictEqual(o.scheduled_blocked, true, `${rid}: today's block`); assert.strictEqual(o.blocked_reason, 'missed_window');
        assert.strictEqual(o.control_held, undefined, `${rid}: the pause marker is replaced by today's block`);
        // MANUAL release while paused: refused, NOTHING changed (an unrelated block stays)
        const before = (await rtdb.ref(`orders/${oid2}`).get()).val();
        await setSwitch(rid, 'paused');
        const m = await manual(oid2);
        assert.strictEqual(m.status, 423); assert.deepStrictEqual(m.json, PAUSED_BODY);
        assert.deepStrictEqual((await rtdb.ref(`orders/${oid2}`).get()).val(), before, `${rid}: a refused manual release changes nothing (scheduled_blocked kept)`);
        await setSwitch(rid, 'unknown_malformed');
        const m2 = await manual(oid2);
        assert.strictEqual(m2.status, 503); assert.deepStrictEqual(m2.json, UNAV_BODY); assert.strictEqual(m2.headers['retry-after'], '2');
        assert.deepStrictEqual((await rtdb.ref(`orders/${oid2}`).get()).val(), before);
        // a STALE releasing claim (owner died mid-release) is recovered INTO the hold, not materialized
        const oid3 = `ocs_stale_${rid}`;
        await setSwitch(rid, 'absent'); await parkOthers(); await schedMade(rid, oid3);
        await rtdb.ref(`orders/${oid3}`).update({ status: 'releasing', release_claim_id: 'dead-owner', releasing_since: Date.now() - 600000 });
        await setSwitch(rid, 'unknown_read');
        await sweep(); FAIL_PREFIX = null;
        o = (await rtdb.ref(`orders/${oid3}`).get()).val();
        assert.strictEqual(o.status, 'scheduled', `${rid}: stale releasing → held`); assert.strictEqual(o.control_held.cause, 'unavailable');
        assert.strictEqual(o.release_claim_id, undefined); assert.ok(!o.materialized_at);
        await setSwitch(rid, 'absent');
        await rtdb.ref(`orders/${oid3}/release_at`).set(Date.now() + 365 * 86400000);
      });
    }
  }
  async function check2(fn) { try { await fn(); } catch (e) { FAILS.push(e.message.split('\n')[0]); } }

  if (CAPTURE) {
    const out = { note: 'FROZEN — captured by test/order-control.emulator.test.js run with ORDER_CONTROL_CAPTURE inside a checkout of e1aeb3f (no pause switch); never regenerate from the candidate', cases: {} };
    for (const [k, r] of Object.entries(results)) out.cases[k] = { status: r.status, body: r.body, headers: r.headers, ops: r.ops, changed: r.changed };
    fsys.writeFileSync(CAPTURE, JSON.stringify(out, null, 1) + '\n');
    console.log(`order-control: baseline written to ${CAPTURE} (${Object.keys(out.cases).length} cases)`);
  } else {
    check(() => assert.deepStrictEqual(Object.keys(results).sort(), Object.keys(golden.cases).sort(), 'the same cases as the baseline'));
    if (!CAPTURE) check(() => { const by = PS_DELTA.rotationAlertByLabel || {}; const ap = PS_DELTA.alertPathsByLabel || {}; const pp = PS_DELTA.pointerPathByLabel || {}; const one = (o) => Object.values(o).every((v) => v === 1);
      assert.ok(Object.keys(by).length === 24 && one(by), `🔴 the declared rotation-alert delta (#10 B3; advisor ruling 11-28): exactly 24 card case(s) rotate an issued checkout, ONE push each (${Object.keys(by).length}: ${JSON.stringify(by).slice(0, 400)})`);
      assert.deepStrictEqual(Object.keys(ap).sort(), Object.keys(by).sort(), `🔴 the rotation alert's RECORD is dropped from the changed paths in exactly the cases whose sequence carried its push`);
      assert.ok(one(ap) && one(pp) && Object.keys(by).every((k) => pp[k] === 1), `🔴 the pointer time (orders/<oid>/active_attempt_at) is dropped once per case, in every rotation (${Object.keys(pp).length} case(s))`); });
    if (!CAPTURE) check(() => assert.ok(CLAIM_DELTA.n > 0, `non-vacuity: the declared exclusive-claim delta was applied (${CLAIM_DELTA.n} mapping(s))`));
    if (!CAPTURE) check(() => assert.strictEqual(HOIST_DELTA.n, 130, `🔴 the declared probe-hoist delta maps exactly the 130 reordered card cells (${HOIST_DELTA.n} mapping(s))`));
  }
  // collected (not thrown) so it never masks the per-cell failures that would explain it
  if (!CAPTURE) check(() => assert.ok(S3_DIFF > 0, 'non-vacuity: WITHOUT the §3 declared delta at least one UNCHANGED case differs from the baseline'));
  if (!CAPTURE) check(() => assert.ok(S3_KEYS > 0, 'non-vacuity: at least one card case checked the persisted content keys (r3)'));
  if (!CAPTURE) console.log(`  ✓ §3 r3 persisted content keys: ${S3_KEYS} card case(s)`);
  if (!CAPTURE) check(() => assert.ok(S3_PROV > 0, 'non-vacuity: at least one redeemed case checked its reward provenance (r5)'));
  if (!CAPTURE) console.log(`  ✓ §3 r5 reward provenance: ${S3_PROV} redeemed case(s), cash and card`);
  if (!CAPTURE && S3_DIFF > 0) { console.log(`  ✓ §3 r1 declared delta: ${S3_DIFF} case(s) differ from the baseline only by it (content key bound to the POSTED content or the unbound mode)`); }
  if (!FAILS.length) ok(`${CAPTURE ? 'BASELINE' : 'CANDIDATE'}: ${Object.keys(results).length} real-handler cases (${CASES.length} cases + the scheduled sweep × ${Object.keys(STATES).length} switch states × both restaurants)` +
    (CAPTURE ? ' — the switch node is inert at e1aeb3f; every state behaves as today' : ` — ${tally.same} UNCHANGED (status, body, headers, call sequence minus ONLY the control read, changed paths == baseline; the existing-order / :839 answers read NO switch); ${tally.refused} REFUSED with the exact 423 / 503 (+ Retry-After 2), nothing written, reward holds as planned — where the baseline admitted`));
  if (!CAPTURE && !FAILS.length) ok(`render-ON companion (shipped render: ${RP.SHIPPED}; the baseline cells ran PINNED off): ${companion.on} cases with render ON + ${companion.ont} reward cases issued with render OFF, retried ON — cash and non-reward card byte-equal to the render-OFF run; ${companion.probed} reward card requests = the render-OFF trace + exactly the bound-reuse probe after the customer check (own hold reserved+released on every refused hold-release race, §0b.4); ${companion.bound} live render-ON reward checkouts answered by the bound reuse — the render-OFF reuse's status + body, read-only, the probe then nothing; MUTANT (drift at bound-reuse's classify): all ${companion.mut} refused hold-release races RED; catalog cache fill set aside on ${JSON.stringify(companion.fill.seen)} recorded requests (wall-time budget ${companion.fill.budget} per restaurant)`);
  if (!CAPTURE && !FAILS.length) ok('scheduled: PAUSED / UNKNOWN hold with control_held {at, cause} (deduplicated), no materialization; AUTO-RESUME at until with no writer → released, marker cleared; an expired slot → today\'s block; a manual release refused (423 / 503 + Retry-After) changing NOTHING; a stale releasing claim held; a THIRD synthetic restaurant held and released through the same seam');

  // ── composition with both brands' real pages ────────────────────────────────────────────────────────────────────
  if (!CAPTURE) {
    let composed = 0;
    for (const rid of ['x_pizza', 'la_musa']) {
      const dir = rid === 'x_pizza' ? 'xpizza-orders' : 'la-musa-orders';
      // the chain: a terminal-safe order's legacy literal → the page MINTS a fresh id → that resubmit meets the PAUSE → 423, nothing written
      const lit = results[`cash TERMINAL-SAFE delivered order (legacy literal) | paused | ${rid}`];
      await check2(async () => {
        assert.strictEqual(lit.status, 409); assert.strictEqual(lit.raw.error, 'order_conflict');
        await setSwitch(rid, 'paused');
        const sends = await pageRun(dir, null, rid, lit, { realResend: true });
        await wait(1500 + 3000 + 600); await H.settle();
        assert.strictEqual(sends.length, 2, `${dir}: literal → exactly ONE minted resubmit (${sends.map((s) => s.order_id)})`);
        assert.notStrictEqual(sends[0].order_id, sends[1].order_id, 'the page minted a fresh id (the legacy self-heal, unchanged)');
        assert.strictEqual(sends[1].answer.status, 423, `🔴 ${dir}: the minted resubmit met the pause → 423 (${JSON.stringify(sends[1].answer)})`);
        assert.strictEqual((await rtdb.ref(`orders/${sends[1].order_id}`).get()).val(), null, `🔴 ${dir}: NO order was written for the minted id`);
        await setSwitch(rid, 'absent');
        composed += 1;
      });
      // every refusal's real answer → the real page sends exactly once
      for (const [k, method] of [[`cash FRESH order | paused | ${rid}`, 'cash'], [`cash FRESH order | unknown_malformed | ${rid}`, 'cash'], [`card FRESH checkout | paused_until | ${rid}`, 'card'], [`RACE reuse → ROTATE (checkout expires) | paused | ${rid}`, 'card'], [`card FRESH checkout | unknown_read | ${rid}`, 'card']]) {
        const r = results[k];
        await check2(async () => {
          const sends = await pageRun(dir, null, rid, r, { method, repeat: true });   // the switch stays as it was: every request meets it
          await wait(method === 'cash' && r.status === 503 ? 1500 + 3000 + 600 : 400); await H.settle();
          const want = method === 'cash' && r.status === 503 ? 3 : 1;   // a cash 503 keeps today's retry loop (same id)
          assert.strictEqual(sends.length, want, `🔴 COMPOSITION ${k} → ${dir}: ${want} request(s), saw ${sends.length}`);
          assert.strictEqual(new Set(sends.map((s) => s.order_id)).size, 1, `${k} → ${dir}: never a new order id`);
          composed += 1;
        });
      }
    }
    H.closeAll();
    if (!FAILS.length) ok(`composed with BOTH brands' real pages (${composed} page runs): the terminal-safe legacy literal → the page mints → the resubmit meets the pause → 423 with NO order written; every real refusal (423 / 503, fresh and race) → no new order id, no resend beyond today's cash 503 retry`);
  } else H.closeAll();

  if (FAILS.length) throw new Error(`${FAILS.length} failing check(s):\n  - ${FAILS.join('\n  - ')}`);
  FINISHED = true;
  console.log(`\norder-control(emulator): OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error('order-control(emulator) FAILED:', e && e.stack || e); process.exit(1); });
