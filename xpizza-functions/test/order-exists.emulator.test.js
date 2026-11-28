'use strict';
// D4-c5 phase 1 — every existing-order refusal through the REAL handlers on the RTDB + Firestore emulators, composed
// with BOTH brands' real order pages. Run: PATH="/opt/homebrew/opt/openjdk/bin:$PATH" npm run test:order-exists
//
// For each case (both restaurants) the order under test is made by the REAL writer — createOrder / chargeOnlineOrder
// themselves, then the state the later writers leave (the real cancelOrderCore; the KDS / driver / webhook field
// writes) — and the retried request goes through the real handler. Recorded per case: the HTTP status and body, the
// ordered RTDB + Firestore call sequence the handler issued, and the set of database paths it changed.
//
// REPRODUCE-FIRST. ORDER_EXISTS_CAPTURE=<file>, run inside a checkout of the integration parent f17466e (whose seven
// emitters are byte-identical to the plan's bb37684 — order-exists-census.guard.test.js), asserts today's self-heal
// literal on every refusal, drives the real page with it (→ the page MINTS a second id), and writes the trace. That
// file is frozen as test/order-exists-base.golden.json — never regenerate it from the candidate.
// CANDIDATE (default): every case's status, call sequence and changed-path set must EQUAL the base's — the refusal
// paths add no read and change no write, and every success / read-failure control is unchanged — and ONLY the body of
// the refusals differs, exactly as plan §1/§2 prescribe; the real page then sends exactly ONE request.
// The seventh emitter, :832 client_update_race, needs the client floor ON: its cases run in a second phase with the floor
// written (codex build r1 SF — recorded and composed like the other six).
require('./_emulator-required')('database', 'firestore');

const DR = require('./_delivery-read');   // S3a: the declared envío config read
const OE_HARNESS = (e) => e.db === 'rtdb' && e.op === 'remove' && e.path === 'rate_limits';   // the suite's own cleanup, recorded ahead of the request
const assert = require('assert');
const LD = require('./_ledger-declared');   // LEDGER S1: the declared snapshot writes (exact leaves, value-checked)
const http = require('http');
const path = require('path');
const fsys = require('fs');
const express = require('express');
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';
process.env.MAKE_SECRET = process.env.MAKE_SECRET || 'oe-secret';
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
let FAIL_CLASSIFY = false; let FAIL_ACQUIRE = false;
require.cache[hc] = { id: hc, filename: hc, loaded: true, children: [], paths: [], exports: { ...realHC,
  classifyHostedAttempt: async (...a) => { if (FAIL_CLASSIFY) throw new Error('UNAVAILABLE (injected classify failure)'); return realHC.classifyHostedAttempt(...a); },
  acquireHostedAttempt: async (...a) => { if (FAIL_ACQUIRE) throw new Error('UNAVAILABLE (injected acquire failure)'); return realHC.acquireHostedAttempt(...a); } } };

// 1D add-product B (PB-2 ruling (A)): the frozen f17466e base is the render-OFF path — render is PINNED off for it; the
// render-ON companion below re-runs every case with it on and asserts the exact delta (test/_render-delta.js)
const RP = require('./_render-pin');
const RD = require('./_render-delta');
// §3 serialization r1 (codex): the DECLARED delta (test/_serial3-delta.js) — the order-independent content key, bound to the
// content the request persisted where it did, else the declared unbound mode; (the factura's item_order comes from the gate reader's cached snapshot — no new read)
const SD = require('./_serial3-delta');
// FINDING-hosted-charge-recover-race: the claim fix's ONE declared I/O delta (catalog/_hosted-claim-delta.js) — the hosted attempt
// claim is an exclusive `transaction` where the base did an `update` of the same fields; mapped for CARD cases only, counted, pinned.
const { preExclusiveClaimOps, prePendingSweepOps, prePendingSweepChanged } = require('../catalog/_hosted-claim-delta');
const PS_DELTA = {};   // #10 pending-sweep B3: the rotation of an ISSUED checkout pushes ONE dispatcher alert — the declared, counted delta (card ROTATE cases only)
const CLAIM_DELTA = { n: 0 };
// PLAN-3a-order-owner r1 (ecff209bb, Codex #172 P1-a): the ownership probe (`once orders/<oid>`) runs right after the uid check.
// Its DECLARED deltas against the frozen base, CARD cases only, each named and counted (the base is NOT recaptured):
//   HOIST — a pure reorder: the probe moved back to its base slot (catalog/_probe-hoist-delta.js, shared with d4b-charge-trace);
//   R1_EARLY — the probe now refuses BEFORE the bookkeeping («a foreign member … writes nothing»): the calls are EXACTLY the
//     base's first `keep` calls; the changed set is EXACTLY the base's own pre-bookkeeping card refusal's (the malformed-tag
//     cell, same rid: only the harness's `remove rate_limits` leaves — no rate-limit transaction runs), i.e. the base's minus
//     the content stamp (recent_order_content/…), which is the one named family it may drop;
//   (the malformed binding tag is decided on the hoisted probe's snapshot — r1b, pixelpay-hosted-charge.js malformedBindingOf —
//     so that refusal reads the order ONCE, as in the base: its cells take NO delta)
const { preProbeHoistOps } = require('../catalog/_probe-hoist-delta');
const HOIST_DELTA = { n: 0 };
const R1_EARLY = new Map([
  ['card order of ANOTHER restaurant', { keep: 4, stamp: ['at', 'order_id', 'payment_method'] }],   // the probe refuses on sameRestaurant (409 conflict)
  ['card order PROBE read FAILS', { keep: 3, stamp: ['at'] }],                                       // the probe throws (500); a failed read is never recorded
  // r1b (advisor ruling (b)): the malformed tag is decided on the probe's snapshot, so the degraded (classify-failed) path refuses
  // right after the probe — the base's first 3 calls + the base's probe (its LAST call: the base refused at the degraded check)
  ['card malformed binding tag, CLASSIFY FAILS (degraded probe)', { keep: 3, probe: true, stamp: ['at'] }],
]);
const R1_SEEN = { early: 0 };
function r1Expected(c, g, L, golden, rid) {
  const e = R1_EARLY.get(c.name);
  if (e) {
    assert.ok(g.ops.length > e.keep, `${L}: premise — the base continued past the refusal point`);
    const ref = golden.cases[`card malformed binding tag (classify snapshot) | ${rid}`];
    assert.ok(ref && ref.changed.length > 0 && ref.changed.every((p) => /^rate_limits\//.test(p)), `${L}: premise — the base's pre-bookkeeping refusal changed only the harness's rate_limits leaves`);
    const dropped = g.changed.filter((p) => !ref.changed.includes(p));
    assert.deepStrictEqual(dropped.map((p) => (/^recent_order_content\/<key>\/[0-9a-f]{32}\/(\w+)$/.exec(p) || [])[1] || p), e.stamp, `${L}: the base's changes beyond the reference are EXACTLY its content-stamp leaves ${JSON.stringify(e.stamp)}`);
    R1_SEEN.early += 1;
    const last = g.ops[g.ops.length - 1];
    if (e.probe) assert.ok(last && last.db === 'rtdb' && last.op === 'once' && last.path === 'orders/<oid>', `${L}: premise — the base's last call is the order probe`);
    return { ops: [...g.ops.slice(0, e.keep), ...(e.probe ? [last] : [])], changed: ref.changed };
  }
  return g;
}
const POST_OF = new WeakMap();
const LEDGER_OF = new WeakMap();   // LEDGER S1: recorded result → the VERIFIED declared snapshot leaves it wrote (normalized; test/_ledger-declared)
const SENT_OF = new WeakMap();   // recorded result → the body the request POSTED (what the content stamp hashed)   // recorded result → the order record after the request (the content a stamp may bind to)
let S3_BOUND = 0, S3_UNBOUND = 0, S3_DIFF = 0;
// R1c — THE CATALOG CACHE CLOCK, installed BEFORE index.js loads (test/_catalog-clock.js): no catalog cache refills inside
// this run unless the test advances it, so the only catalog traffic set aside is the COLD load (test/_render-delta.js
// makeColdOnly); a GATE / CTX re-read stays in every comparison. Replaces R1b's wall-time-bounded makeCacheFill.
// the WALL clock, with an offset only the R1c sensitivity cell moves (installed before index.js, like
// pselfupdate-mirror-trace's controlled clock): every per-instance cache still on the default clock captures THIS function,
// so a cache the catalog clock failed to hook WOULD follow the jump — which is what the cell detects
const REAL_NOW = Date.now.bind(Date);
let WALL_OFFSET = 0;
Date.now = () => REAL_NOW() + WALL_OFFSET;
const CLOCK = require('./_catalog-clock').install();
// the request-path CONFIG readers (client floor, extras mode; 30 s TTLs on the wall clock) are WARMED right before every recorded
// request, recorder off — a TTL that expired mid-suite under load re-read inside a random case's recording (test/_config-warm.js)
const CFG = require('./_config-warm').install();
const FILL = RD.makeColdOnly(['x_pizza', 'la_musa'], CLOCK);
const COLD_OF = new WeakMap();   // recorded result → the rids its request cold-loaded (CLOCK.coldSince)   // from before the first recorded request: the floor's wall-time budget covers the whole run
const app = require('../index.js');
const admin = require('firebase-admin');
const rtdb = admin.database();
const fs = admin.firestore();
const { cancelOrderCore } = require('../cancel-order-core');
const { buildPublishCandidate } = require('../tools/publish-version');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { sourceRefOf, canonicalize } = require('../catalog/source-store');
const { publishVersion } = require('../catalog/catalog-publish');
const { backfillIdentities } = require('../catalog/identity-backfill');
const { catalogSnapshot } = require('../catalog/generate-form-bundle');
const { getActivePointer } = require('../catalog/catalog-firestore');
const { makeRtdbMirror } = require('../catalog/mirror-rtdb');

const CAPTURE = process.env.ORDER_EXISTS_CAPTURE || '';
const GOLDEN = path.join(__dirname, 'order-exists-base.golden.json');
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
// the plan §1 string — written out here (not required from ../order-exists) so this file runs unchanged at the base
const DETAIL = 'Ya hay un pedido en curso con este número. Revisá tu pedido o pago anterior antes de volver a intentar.';
const ENUM = new Set(['method', 'closed', 'cart', 'cart_unverifiable', 'binding_format_invalid', 'client_update_race', 'conflict']);

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('order-exists(emulator): FAILED — exited without completing'); process.exitCode = 1; } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ── the recorder (the d4b-charge-trace recipe): every RTDB + Firestore call the handler issues, in order ─────────────
let REC = null;
// R1b: every recorded call's result is tracked IN FLIGHT; a recording ends at QUIESCENCE (no call in flight and none
// recorded for 300 ms, hard cap 15 s → loud), not after a fixed sleep that a slow machine outruns — see test/_quiescence.js
const Q = require('./_quiescence').makeQuiescence();
const CTL = require('./_order-control-trace');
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
patchChain(fs.collection('a'), ['get', 'add', 'listDocuments'], fsDescribe);   // listDocuments: the restaurant registry's read (R1c, codex P2)
patchChain(fs, ['getAll', 'runTransaction'], (self, nm, a) => (nm === 'getAll' ? { db: 'fs', op: nm, paths: docPaths(a) } : { db: 'fs', op: nm, path: '' }));

// a read failure injected on ONE path (the RTDB Reference prototype's `once`)
const onceProto = (() => { let p = Object.getPrototypeOf(rtdb.ref('x')); while (p && !Object.prototype.hasOwnProperty.call(p, 'once')) p = Object.getPrototypeOf(p); return p; })();
const realOnce = onceProto.once;
async function failingReadsOf(pathEq, fn) {
  onceProto.once = function (...a) { if (rel(this.toString()) === pathEq) return Promise.reject(new Error('UNAVAILABLE (injected read failure)')); return realOnce.apply(this, a); };
  try { return await fn(); } finally { onceProto.once = realOnce; }
}

// the :832 race (as test/client-floor-http.emulator.test.js drives it): the order exists at the floor's admission probe
// and is GONE at the create decision — the nth read of the order path removes it first
async function vanishingOrderAt(pathEq, nth, fn) {
  let k = 0;
  onceProto.once = async function (...a) { if (rel(this.toString()) === pathEq && ++k === nth) await rtdb.ref(pathEq).remove(); return realOnce.apply(this, a); };
  try { return await fn(); } finally { onceProto.once = realOnce; }
}
const H_LOW = { 'x-client-app': 'orders', 'x-client-deployment': 'orders-xpizza', 'x-client-build': 'b1', 'x-client-compat': '1' };
const H_EQ = { 'x-client-app': 'orders', 'x-client-deployment': 'orders-xpizza', 'x-client-build': 'b2', 'x-client-compat': '2' };
const FLOOR = 2;

// ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────
async function seed(rid) {
  await sourceRefOf(fs, rid).set(canonicalize(buildSourceFromCode(rid)));
  const { input } = buildPublishCandidate(rid, { activeVersionId: null }, { source_sha: `oe-${rid}` });
  await publishVersion(fs, rid, input, { expected: { activeVersionId: null }, mirror: makeRtdbMirror(rtdb) });
  await backfillIdentities(fs, rid, catalogSnapshot(rid), { captured: await getActivePointer(fs, rid) });
}
let LAST_HDR = {};      // LEDGER S1: the headers the request sent (the snapshot's mode evidence)
let LAST_SENT = null;   // §3 r2: the body the request actually POSTED — the stamp's real input (bound cases bind to it)
function post(handler, body, headers = {}) {
  LAST_SENT = body; LAST_HDR = headers;
  return new Promise((resolve, reject) => {
    const w = express(); w.use(express.json()); w.use(handler);
    const s = http.createServer(w).listen(0, '127.0.0.1', async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${s.address().port}/`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.MAKE_SECRET}`, ...headers }, body: JSON.stringify(body) });
        const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (_) {}
        s.close(() => resolve({ status: r.status, json: j, text: t }));
      } catch (e) { s.close(() => reject(e)); }
    });
  });
}
const OPEN = { open: true, start: '00:00', end: '24:00' };
const identityFor = (rid) => ({ name: `Rest ${rid}`, phone: '+50400000000', active: true, hub_lat: 14.1, hub_lng: -87.2, delivery_radius_km: 8, version: 1,
  hours: { sun: OPEN, mon: OPEN, tue: OPEN, wed: OPEN, thu: OPEN, fri: OPEN, sat: OPEN } });
let PH = 0;
const phoneFor = () => `9944${String(PH += 1).padStart(4, '0')}`;
function bodyFor(rid, oid, method, { qty = 1, redeem = false, phone }) {
  const s = catalogSnapshot(rid);
  const it = s.items.find((i) => (rid === 'x_pizza' ? i.key === 'Carnivora' : i.key === 'dimsum_01'));
  const items = rid === 'x_pizza' ? [{ name: it.display.name, qty, price: it.price, extras: [] }] : [{ id: it.key, name: it.display.name, cat: it.display.cat, qty, price: it.price, extras: [] }];
  const rd = rid === 'x_pizza' ? { type: 'free_pizza_choice', item_id: 'Margherita', name: 'Margherita' } : { type: 'points_ala_carte', items: [{ id: 'rice_white', qty: 1, name: 'Arroz' }] };
  return { restaurant_id: rid, order_id: oid, customer_name: 'Order Exists', customer_phone: phone, customer_email: 'oe@example.com', items_text: `${qty}x ${it.display.name}`, order_type: 'pickup', payment_method: method, items, ...(redeem ? { redeem: rd } : {}) };
}
const send = async (rid, oid, method, opts) => {
  await rtdb.ref('rate_limits').remove();   // every request is 127.0.0.1 — the per-IP limit is reset between requests (test env only)
  return post(method === 'online' ? app.chargeOnlineOrder : app.createOrder, bodyFor(rid, oid, method, opts), { 'x-firebase-id-token': `u_${rid}`, ...(opts.hdr || {}) });
};

// flatten a tree into leaf paths → JSON value
function leaves(v, pre = '', out = new Map()) {
  if (v && typeof v === 'object') { for (const k of Object.keys(v)) leaves(v[k], pre ? `${pre}/${k}` : k, out); } else out.set(pre, JSON.stringify(v));
  return out;
}
const tree = async () => leaves((await rtdb.ref().get()).val() || {});

// one recorded request; request-local ids normalised
async function traced(c, rid, setupState) {
  const before = await tree();
  const pre = (await rtdb.ref(`orders/${c.oid}`).get()).val() || {};
  // R1b: the pause-switch reader cache (10 s from read initiation) put in a KNOWN state — WARM — with the recorder OFF,
  // right before the request. It was left to timing: the case's setup warmed it, and under load setup + the tree read
  // outran the 10 s TTL, so the handler re-read order_control/<rid>/current — one call the pre-c4 golden never had.
  await CTL.controlWarm(rtdb, rid);
  await CFG.warm();   // the client floor + extras mode caches: freshly read, OUTSIDE the recording (test/_config-warm.js)
  await require('./_catalog-clock').warmPhoneFlag(rtdb);   // the phone flag (30 s, never-awaited refresh) freshly read with the recorder OFF — no refresh lands inside the recording (advisor ruling B, 2026-11-01)
  const mark = CLOCK.loads().length;   // R1c: which rids THIS request cold-loads — observed, not inferred from the trace's shape
  REC = [];
  const r = await c.request(rid, setupState);
  await Q.quiescent();   // R1b: every fire-and-forget write the handler issued has SETTLED inside the recording (was a fixed wait(300))
  const calls = REC; REC = null;
  const cold = CLOCK.coldSince(mark);
  const after = await tree();
  const post_ = (await rtdb.ref(`orders/${c.oid}`).get()).val() || {};
  const subs = [];
  for (const o of [pre, post_]) for (const [k, v] of Object.entries(o)) if (/attempt_id$|poll_token$|tracking_token$|claim_id$/.test(k) && typeof v === 'string' && v.length >= 8) subs.push([v, `<${k}>`]);
  subs.push([c.oid, '<oid>'], [`u_${rid}`, '<uid>']);
  const norm = (s) => subs.reduce((acc, [from, to]) => acc.split(from).join(to), String(s))
    .replace(/\/-[A-Za-z0-9_-]{19}/g, '/<push>')
    .replace(/(restaurants\/[^/]+\/identity\/[^/]+\/ids\/)[^/?]+/g, '$1<id>')
    .replace(/(rate_limits\/[^/]+\/)[^/]+/g, '$1<key>')
    .replace(/(recent_order_content\/)[^/]+/g, '$1<key>');
  const ops = calls.map((x) => ({ ...x, ...(x.path !== undefined ? { path: norm(x.path) } : {}), ...(x.paths ? { paths: x.paths.map(norm).sort() } : {}), ...(x.keys ? { keys: x.keys.map(norm) } : {}) }));
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter((k) => before.get(k) !== after.get(k)).map(norm).sort();
  const body = r.json ? JSON.parse(norm(JSON.stringify(r.json)).replace(/https:\/\/pay\.test\/[^"]+/g, '<checkout_url>')) : null;
  // request-local random tokens a body can carry that live on records other than the order (e.g. the attempt's poll_token)
  if (body) for (const k of ['poll_token', 'tracking_token', 'attempt_id']) if (typeof body[k] === 'string') body[k] = `<${k}>`;
  const out = { status: r.status, body, ops, changed, raw: r.json };
  COLD_OF.set(out, cold);   // beside the result, not in it: the result's shape is what the goldens hold
  POST_OF.set(out, post_);
  SENT_OF.set(out, LAST_SENT);
  // LEDGER S1 (cb008ac98): the DECLARED snapshot writes — ledger_alloc/<oid> (cash create) and the hosted claim's
  // payment_attempts/<aid>/ledger — each VERIFIED equal to the real writer's (alloc-snapshot of the STORED order)
  {
    const oid = c.oid;   // this suite's traced() takes the case; its order id is c.oid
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

// ── the cases: setup (the real writers) → the retried request (the real handler) ─────────────────────────────────
// kind: 'refusal' (a covered emitter; base = a legacy literal), 'terminal' (terminal-safe — the literal stays),
//       'control' (a success / read-failure outcome — identical everywhere)
// want: the candidate body for a refusal; `site` names the emitter (f17466e line → plan bb37684 line)
const CASES = [];
const def = (name, o) => CASES.push({ name, ...o });
const cashMade = async (rid, oid, phone, opts = {}) => { const r = await send(rid, oid, 'cash', { phone, ...opts }); assert.strictEqual(r.status, 200, `setup cash ${oid}: ${r.text.slice(0, 160)}`); return (await rtdb.ref(`orders/${oid}`).get()).val(); };
const cardMade = async (rid, oid, phone, opts = {}) => { const r = await send(rid, oid, 'online', { phone, ...opts }); assert.strictEqual(r.status, 200, `setup card ${oid}: ${r.text.slice(0, 160)}`); return (await rtdb.ref(`orders/${oid}`).get()).val(); };
const otherRid = (rid) => (rid === 'x_pizza' ? 'la_musa' : 'x_pizza');
const kdsStatus = (oid, status) => rtdb.ref(`orders/${oid}/status`).set(status);   // the KDS / driver app's own status write
const realCancel = async (oid) => {
  const r = await cancelOrderCore({ db: rtdb, voidOrRefund: async () => ({ ok: true, outcome: 'voided' }), alert: async () => {}, serverTimestamp: Date.now() },
    { orderId: oid, actor: 'test', reason: 'test', now: Date.now(), claimId: `claim-${oid}` });
  assert.ok(r.status === 200, `setup: the real cancelOrderCore cancelled ${oid}: ${JSON.stringify(r)}`);
};

// createOrder — :818 (plan :808), the classifier
def('cash idempotent retry (same cart)', { kind: 'control', path: 'cash', setup: async (rid, oid, ph) => cashMade(rid, oid, ph), request: (rid, s) => send(rid, s.oid, 'cash', { phone: s.ph }) });
def('cash live order, price/cart change', { kind: 'refusal', path: 'cash', site: '818 (808) cart', want: 'cart', setup: async (rid, oid, ph) => cashMade(rid, oid, ph), request: (rid, s) => send(rid, s.oid, 'cash', { phone: s.ph, qty: 2 }) });
def('cash live order, reward change', { kind: 'refusal', path: 'cash', site: '818 (808) cart', want: 'cart', setup: async (rid, oid, ph) => cashMade(rid, oid, ph, { redeem: true }), request: (rid, s) => send(rid, s.oid, 'cash', { phone: s.ph }) });
def('live ONLINE order retried on cash', { kind: 'refusal', path: 'cash', site: '818 (808) method', want: 'method', setup: async (rid, oid, ph) => cardMade(rid, oid, ph), request: (rid, s) => send(rid, s.oid, 'cash', { phone: s.ph }) });
for (const ps of ['confirmed', 'manual_review']) {
  def(`cash order payment_status ${ps}`, { kind: 'refusal', path: 'cash', site: '818 (808) closed', want: 'closed', setup: async (rid, oid, ph) => { await cashMade(rid, oid, ph); await rtdb.ref(`orders/${oid}/payment_status`).set(ps); }, request: (rid, s) => send(rid, s.oid, 'cash', { phone: s.ph }) });
}
for (const st of ['delivered', 'completed']) {
  def(`TERMINAL-SAFE cash ${st}`, { kind: 'terminal', path: 'cash', setup: async (rid, oid, ph) => { await cashMade(rid, oid, ph); await kdsStatus(oid, st); }, request: (rid, s) => send(rid, s.oid, 'cash', { phone: s.ph }) });
}
def('TERMINAL-SAFE cash cancelled (real cancelOrderCore)', { kind: 'terminal', path: 'cash', setup: async (rid, oid, ph) => { await cashMade(rid, oid, ph); await realCancel(oid); }, request: (rid, s) => send(rid, s.oid, 'cash', { phone: s.ph }) });
def('TERMINAL-SAFE card_delivery delivered', { kind: 'terminal', path: 'cash', method: 'card_delivery', setup: async (rid, oid, ph) => { const r = await send(rid, oid, 'card_delivery', { phone: ph }); assert.strictEqual(r.status, 200, r.text); await kdsStatus(oid, 'delivered'); }, request: (rid, s) => send(rid, s.oid, 'card_delivery', { phone: s.ph }) });
def('near-miss: delivered cash order WITH a redemption', { kind: 'refusal', path: 'cash', site: '818 (808) closed', want: 'closed', setup: async (rid, oid, ph) => { await cashMade(rid, oid, ph, { redeem: true }); await kdsStatus(oid, 'delivered'); }, request: (rid, s) => send(rid, s.oid, 'cash', { phone: s.ph, redeem: true }) });
def('near-miss: delivered cash order WITH payment_status refunded', { kind: 'refusal', path: 'cash', site: '818 (808) closed', want: 'closed', setup: async (rid, oid, ph) => { await cashMade(rid, oid, ph); await kdsStatus(oid, 'delivered'); await rtdb.ref(`orders/${oid}/payment_status`).set('refunded'); }, request: (rid, s) => send(rid, s.oid, 'cash', { phone: s.ph }) });
def('near-miss: cancelled cash order WITH a cancel_claim_id (a cancel in flight)', { kind: 'refusal', path: 'cash', site: '818 (808) closed', want: 'closed', setup: async (rid, oid, ph) => { await cashMade(rid, oid, ph); await kdsStatus(oid, 'cancelled'); await rtdb.ref(`orders/${oid}/cancel_claim_id`).set('c-inflight'); }, request: (rid, s) => send(rid, s.oid, 'cash', { phone: s.ph }) });
def('near-miss: terminal-safe-looking order of ANOTHER restaurant (cash)', { kind: 'refusal', path: 'cash', site: '818 (808) restaurant', want: 'conflict', crossRestaurant: true, setup: async (rid, oid, ph) => { await cashMade(otherRid(rid), oid, ph); await kdsStatus(oid, 'delivered'); }, request: (rid, s) => send(rid, s.oid, 'cash', { phone: s.ph }) });
def('near-miss: terminal-safe-looking card_delivery order retried on cash (method)', { kind: 'refusal', path: 'cash', site: '818 (808) method', want: 'method', setup: async (rid, oid, ph) => { const r = await send(rid, oid, 'card_delivery', { phone: ph }); assert.strictEqual(r.status, 200, r.text); await kdsStatus(oid, 'delivered'); }, request: (rid, s) => send(rid, s.oid, 'cash', { phone: s.ph }) });
// :832 (plan :822) — needs the client floor ON; these cases run in a second phase, after the floor is written and the
// instance's floor cache has expired (one TTL)
def('cash below-floor request, order VANISHES before the create decision (client_update_race)', { kind: 'refusal', path: 'cash', site: '832 (822) race', want: 'client_update_race', floor: true,
  setup: async (rid, oid, ph) => cashMade(rid, oid, ph, { hdr: H_EQ }),
  request: (rid, s) => vanishingOrderAt(`orders/${s.oid}`, 2, () => send(rid, s.oid, 'cash', { phone: s.ph, hdr: H_LOW })) });
def('cash existence read FAILS', { kind: 'control', path: 'cash', setup: async (rid, oid, ph) => cashMade(rid, oid, ph), request: (rid, s) => failingReadsOf(`orders/${s.oid}`, () => send(rid, s.oid, 'cash', { phone: s.ph })) });

// chargeOnlineOrder — :1504 / :1698 / :1706 / :1813 / :1817 (plan :1494 / :1688 / :1696 / :1803 / :1807), and the success controls
const att = async (oid) => (await rtdb.ref(`orders/${oid}/active_attempt_id`).get()).val();
def('card live checkout REUSE (same cart)', { kind: 'control', path: 'card', setup: async (rid, oid, ph) => cardMade(rid, oid, ph), request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph }) });
def('card IN PROGRESS (attempt creating)', { kind: 'control', path: 'card', setup: async (rid, oid, ph) => { await cardMade(rid, oid, ph); await rtdb.ref(`payment_attempts/${await att(oid)}/hosted_state`).set('creating'); }, request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph }) });
def('card ROTATE (checkout expired)', { kind: 'control', path: 'card', setup: async (rid, oid, ph) => { await cardMade(rid, oid, ph); await rtdb.ref(`payment_attempts/${await att(oid)}/hosted_expires_at`).set(1); }, request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph }) });
def('card ALREADY PAID', { kind: 'control', path: 'card', setup: async (rid, oid, ph) => { await cardMade(rid, oid, ph); await rtdb.ref(`orders/${oid}/payment_status`).set('confirmed'); }, request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph }) });
def('card changed binding × PAID (already_paid wins)', { kind: 'control', path: 'card', setup: async (rid, oid, ph) => { await cardMade(rid, oid, ph); await rtdb.ref(`orders/${oid}/payment_status`).set('confirmed'); }, request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph, qty: 2 }) });
def('card changed binding × LIVE checkout', { kind: 'refusal', path: 'card', site: '1813 (1803) acquire conflict', want: 'conflict', setup: async (rid, oid, ph) => cardMade(rid, oid, ph), request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph, qty: 2 }) });
def('card changed binding × CREATING', { kind: 'refusal', path: 'card', site: '1813 (1803) acquire conflict', want: 'conflict', setup: async (rid, oid, ph) => { await cardMade(rid, oid, ph); await rtdb.ref(`payment_attempts/${await att(oid)}/hosted_state`).set('creating'); }, request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph, qty: 2 }) });
def('card changed binding × POINTER WITHOUT ATTEMPT', { kind: 'refusal', path: 'card', site: '1813 (1803) acquire conflict', want: 'conflict', setup: async (rid, oid, ph) => { await cardMade(rid, oid, ph); await rtdb.ref(`payment_attempts/${await att(oid)}`).remove(); }, request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph, qty: 2 }) });
def('card changed binding WITH a reward hold this call owns (cleanup)', { kind: 'refusal', path: 'card', site: '1813 (1803) acquire conflict', want: 'conflict', setup: async (rid, oid, ph) => cardMade(rid, oid, ph), request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph, qty: 2, redeem: true }) });
def('card order CANCELLED', { kind: 'refusal', path: 'card', site: '1817 (1807) acquire closed', want: 'closed', setup: async (rid, oid, ph) => { await cardMade(rid, oid, ph); await kdsStatus(oid, 'cancelled'); }, request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph }) });
def('card order REFUNDED', { kind: 'refusal', path: 'card', site: '1817 (1807) acquire closed', want: 'closed', setup: async (rid, oid, ph) => { await cardMade(rid, oid, ph); await rtdb.ref(`orders/${oid}/payment_status`).set('refunded'); }, request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph }) });
def('card attempt VOIDED', { kind: 'refusal', path: 'card', site: '1817 (1807) acquire closed', want: 'closed', setup: async (rid, oid, ph) => { await cardMade(rid, oid, ph); await rtdb.ref(`payment_attempts/${await att(oid)}/hosted_state`).set('voided'); }, request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph }) });
def('card malformed binding tag (classify snapshot)', { kind: 'refusal', path: 'card', site: '1504 (1494) classify binding', want: 'binding_format_invalid', setup: async (rid, oid, ph) => { await cardMade(rid, oid, ph); await rtdb.ref(`orders/${oid}/fp_format`).set('bogus'); }, request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph }) });
def('card malformed binding tag, CLASSIFY FAILS (degraded probe)', { kind: 'refusal', path: 'card', site: '1706 (1696) degraded binding', want: 'binding_format_invalid', setup: async (rid, oid, ph) => { await cardMade(rid, oid, ph); await rtdb.ref(`orders/${oid}/fp_format`).set('bogus'); }, request: async (rid, s) => { FAIL_CLASSIFY = true; try { return await send(rid, s.oid, 'online', { phone: s.ph }); } finally { FAIL_CLASSIFY = false; } } });
def('card order of ANOTHER restaurant', { kind: 'refusal', path: 'card', site: '1698 (1688) restaurant', want: 'conflict', crossRestaurant: true, setup: async (rid, oid, ph) => cardMade(otherRid(rid), oid, ph), request: (rid, s) => send(rid, s.oid, 'online', { phone: s.ph }) });
def('card CLASSIFY FAILS on a live checkout (fail-open → reuse)', { kind: 'control', path: 'card', setup: async (rid, oid, ph) => cardMade(rid, oid, ph), request: async (rid, s) => { FAIL_CLASSIFY = true; try { return await send(rid, s.oid, 'online', { phone: s.ph }); } finally { FAIL_CLASSIFY = false; } } });
def('card order PROBE read FAILS', { kind: 'control', path: 'card', setup: async (rid, oid, ph) => cardMade(rid, oid, ph), request: async (rid, s) => { FAIL_CLASSIFY = true; try { return await failingReadsOf(`orders/${s.oid}`, () => send(rid, s.oid, 'online', { phone: s.ph })); } finally { FAIL_CLASSIFY = false; } } });
def('card ACQUIRE FAILS', { kind: 'control', path: 'card', setup: async (rid, oid, ph) => cardMade(rid, oid, ph), request: async (rid, s) => { FAIL_ACQUIRE = true; try { return await send(rid, s.oid, 'online', { phone: s.ph, qty: 2 }); } finally { FAIL_ACQUIRE = false; } } });

// the legacy literal each refusal carried at the base (card: by site)
const legacyFor = (c) => (c.path === 'cash' ? 'order_conflict' : (/closed/.test(c.site) ? 'Order closed' : 'Order conflict'));

// ── the real pages, composed with the real handler's answer ─────────────────────────────────────────────────────
// The FIRST charge request of a real page is answered with the exact status + body the handler just returned; any
// resend gets a 200. Then every retry timer runs out. Returns the order ids the page sent.
let H = null;
async function pageSends(dir, c, firstStatus, firstBody) {
  const B = H.BRAND[dir];
  const w = H.loadForm(dir);
  const sends = [];
  const idle = new Promise(() => {});
  w.__respond = (url, init) => {
    if (url.includes('/menu/')) return H.res(H.envelope(B.rid, { dishes: [], extras: [] }));
    if (url.includes('quoteOrder')) return H.res({ ok: true, total_cents: 1, net_total_cents: 1 });
    if (/createOrder|chargeOnlineOrder/.test(url)) {
      const body = JSON.parse((init && init.body) || '{}');
      sends.push({ url, order_id: body.order_id });
      if (sends.length === 1) return Promise.resolve({ ok: firstStatus >= 200 && firstStatus < 300, status: firstStatus, headers: { get: () => null }, json: () => Promise.resolve(firstBody), text: () => Promise.resolve(JSON.stringify(firstBody)) });
      return H.res(/chargeOnlineOrder/.test(url) ? { ok: true, checkout_url: 'https://pay.test/ok', order_id: body.order_id } : { ok: true, order_id: body.order_id, tracking_token: 't' });
    }
    return idle;
  };
  await H.settle();
  const dish = w.liveMenuGlobalGet('MENU').find((d) => d.price > 0 && !d.variantOf && !(w.itemIsLauncher && w.itemIsLauncher(d)));
  w.chg(dish.id, 1); w.requestServerQuote(); await H.settle();
  assert.ok(w.buildOrder(), `${dir}: premise — the page composes an order`);
  const p = c.path === 'card' ? (w.selectPay('online'), w.processPixelPay()) : w.submitOrder('confirmed');
  if (p && p.catch) p.catch(() => {});
  await H.settle(); await H.settle();
  assert.ok(sends[0] && sends[0].url.includes(c.path === 'card' ? 'chargeOnlineOrder' : 'createOrder'), `${dir}/${c.name}: premise — the page reached the handler`);
  return sends;
}

(async () => {
  H = await import(path.join(__dirname, '..', '..', 'form-harness.mjs'));
  for (const rid of ['x_pizza', 'la_musa']) { await seed(rid); await rtdb.ref(`restaurants/${rid}/identity`).set(identityFor(rid)); }
  await rtdb.ref('config/redemption_enabled').set(true);
  for (const rid of ['x_pizza', 'la_musa']) await rtdb.ref(`user_rewards/u_${rid}/${rid}`).set({ balance: 100000, reserved: 0 });

  const results = {};
  const onResults = {};   // the render-ON companion (its own map: the base comparison below sees exactly the base's cases)
  let ci = 0;
  const runCase = async (c, into = results) => {
    for (const rid of ['x_pizza', 'la_musa']) {
      ci += 1;
      const oid = `oe_${String(ci).padStart(3, '0')}_${rid}`;
      const ph = phoneFor();
      await c.setup(rid, oid, ph);
      into[`${c.name} | ${rid}`] = await traced({ ...c, oid }, rid, { oid, ph });
    }
  };
  for (const c of CASES.filter((x) => !x.floor)) await runCase(c);
  // RENDER-ON COMPANION: every (non-floor) case again with render ON — setup AND request, the steady state after the flip
  await RP.withRender(true, async () => { for (const c of CASES.filter((x) => !x.floor)) await runCase(c, onResults); });   // traced() warms the switch cache (R1b) for both passes
  // phase 2 — the client floor ON (it stays on; the page compositions below never reach a handler)
  await rtdb.ref('platform_config/client_floor/orders').set(FLOOR);
  await wait(require('../client-floor').FLOOR_TTL_MS + 1500);
  for (const c of CASES.filter((x) => x.floor)) await runCase(c);

  const golden = CAPTURE ? null : JSON.parse(fsys.readFileSync(GOLDEN, 'utf8'));
  const pageChecks = [];
  // every failing check is COLLECTED and reported together at the end, so a mutant's log names each cell that kills it
  // (e.g. a reverted body is caught by the body assertion AND, independently, by the page composition)
  const FAILS = [];
  const check = (fn) => { try { fn(); } catch (e) { FAILS.push(e.message.split('\n')[0]); } };
  for (const c of CASES) {
    for (const rid of ['x_pizza', 'la_musa']) {
      const key = `${c.name} | ${rid}`;
      const r = results[key];
      const L = `${key}`;
      check(() => {
      if (CAPTURE) {
        // REPRODUCE-FIRST at the base: every covered refusal answers today's self-heal literal
        if (c.kind === 'refusal' || c.kind === 'terminal') {
          assert.strictEqual(r.status, 409, `${L}: base 409 (${JSON.stringify(r.body)})`);
          assert.strictEqual(r.raw.error, legacyFor(c), `${L}: base answers the legacy literal`);
        }
      } else {
        const g = golden.cases[key];
        assert.ok(g, `${L}: present in the frozen base trace`);
        assert.strictEqual(r.status, g.status, `🔴 ${L}: status changed (${g.status} → ${r.status})`);
        // codex r2 P2 — the mode is DECLARED from what the case IS: a refusal, a changed cart or a vanished order stamps content
        // it does not persist (unbound); every other case is bound to the content it POSTED (the stamp's real input — e.g.
        // ACQUIRE FAILS stamps its qty-2 cart although the order keeps qty 1)
        const mode = (c.kind === 'refusal' || /chang|VANISH/i.test(c.name)) ? 'unbound' : 'bound';
        const declared = c.path === 'card' && R1_EARLY.has(c.name);
        const gx = c.path === 'card' ? r1Expected(c, g, L, golden, rid) : g;   // r1's named deltas (the base is NOT recaptured)
        const RO = c.path === 'card' ? prePendingSweepOps(L, r.ops, PS_DELTA) : r.ops;
        const rOps = c.path === 'card' ? preExclusiveClaimOps(declared ? RO : preProbeHoistOps(RO, HOIST_DELTA), CLAIM_DELTA) : r.ops;   // the claim fix's declared delta (card only), then S3a's declared strip
        const cs = SD.compareShape(DR.without(rOps, L, { ignore: OE_HARNESS }), gx.ops, { mode, content: SD.stampContent({ route: c.path === 'card' ? 'chargeOnlineOrder' : 'createOrder', sent: SENT_OF.get(r), post: POST_OF.get(r) }), route: c.path === 'card' ? 'chargeOnlineOrder' : 'createOrder', label: L });
        if (cs.bound) S3_BOUND += 1; else S3_UNBOUND += 1;
        if (JSON.stringify(DR.without(r.ops, L, { ignore: OE_HARNESS })) !== JSON.stringify(g.ops)) S3_DIFF += 1;
        assert.deepStrictEqual(cs.actual, cs.expected, `🔴 ${L}: the handler's database CALL SEQUENCE changed — a refusal must add no read and move no write — ${RD.opsDiff(cs.expected, cs.actual)}`);
        if (/ROTATE/.test(c.name)) assert.ok((LEDGER_OF.get(r) || []).length > 0, `🔴 ${L}: the rotated attempt carries S1's declared snapshot (non-vacuity)`);
        const ch = SD.changedShape(c.path === 'card' ? prePendingSweepChanged(L, r.changed, PS_DELTA) : r.changed, expectedChangedLedger(expectedChangedS1d(gx.changed, { versioned: FIXTURES_VERSIONED }), r), { content: SD.stampContent({ route: c.path === 'card' ? 'chargeOnlineOrder' : 'createOrder', sent: SENT_OF.get(r), post: POST_OF.get(r) }), bound: cs.bound, route: c.path === 'card' ? 'chargeOnlineOrder' : 'createOrder', label: L });
        assert.deepStrictEqual(ch.actual, ch.expected, `🔴 ${L}: the set of database paths the request changed is not the base's (cleanup / writes must be identical) — extra ${JSON.stringify((ch.actual || []).filter((q) => !(ch.expected || []).includes(q)))} missing ${JSON.stringify((ch.expected || []).filter((q) => !(ch.actual || []).includes(q)))}`);
        if (c.kind === 'refusal') {
          assert.strictEqual(r.status, 409);
          assert.deepStrictEqual(Object.keys(r.raw), ['error', 'reason', 'detail', 'order_id'], `${L}: EXACTLY the four keys`);
          assert.deepStrictEqual(r.body, { error: 'order_exists', reason: c.want, detail: DETAIL, order_id: '<oid>' }, `${L}: the typed body, order_id = the request's own id`);
          assert.ok(ENUM.has(r.raw.reason), `${L}: reason in the closed enum`);
          assert.strictEqual(g.body.error, legacyFor(c), `${L}: and the base answered the legacy literal (reproduce-first)`);
          if (c.crossRestaurant) {
            const s = JSON.stringify(r.raw);
            for (const leak of [otherRid(rid), `Rest ${otherRid(rid)}`, 'restaurant', 'delivered', 'pending_payment', 'new']) assert.ok(!s.includes(leak), `🔴 ${L}: the body discloses "${leak}": ${s}`);
            assert.strictEqual(r.raw.reason, 'conflict');
          }
        } else {
          assert.deepStrictEqual(r.body, g.body, `🔴 ${L}: a ${c.kind} outcome's body changed`);
        }
      }
      });
      if (c.kind !== 'control') {
        for (const dir of ['xpizza-orders', 'la-musa-orders']) pageChecks.push({ c, key: `${L} → ${dir}`, mint: CAPTURE ? true : c.kind === 'terminal', p: pageSends(dir, c, r.status, r.raw) });
      }
    }
  }
  if (CAPTURE) {
    const out = { note: 'FROZEN — captured by test/order-exists.emulator.test.js run with ORDER_EXISTS_CAPTURE inside a checkout of f17466e; never regenerate from the candidate', cases: {} };
    for (const [k, r] of Object.entries(results)) out.cases[k] = { status: r.status, body: r.body, ops: r.ops, changed: r.changed };
    fsys.writeFileSync(CAPTURE, JSON.stringify(out, null, 1) + '\n');
    console.log(`order-exists: base trace written to ${CAPTURE} (${Object.keys(out.cases).length} cases)`);
  } else {
    check(() => assert.deepStrictEqual(Object.keys(results).sort(), Object.keys(golden.cases).sort(), 'the same cases as the base'));
  }
  // ── RENDER-ON COMPANION (1D add-product B, PB-2 ruling (A)): each case == its render-OFF run of THIS process — status,
  // body, changed paths, call sequence — except a card request carrying a reward (its render-OFF trace touches the
  // customer's reward balance), which gains exactly the bound-reuse probe's order read right after the customer check:
  // none of these orders carries a bound charge-input fingerprint, so the probe stops there and the current path runs.
  let probed = 0; let fill = null;
  if (!CAPTURE) {
    const carriesReward = (r, rid) => r.ops.some((e) => e.db === 'rtdb' && e.path === `user_rewards/<uid>/${rid}`);
    for (const c of CASES.filter((x) => !x.floor)) {
      for (const rid of ['x_pizza', 'la_musa']) {
        const key = `${c.name} | ${rid}`; const off = results[key]; const on = onResults[key];
        check(() => {
          const L = `${key} (render ON)`;
          assert.ok(on, `${L}: ran`);
          assert.strictEqual(on.status, off.status, `🔴 ${L}: status (${off.status} → ${on.status})`);
          assert.deepStrictEqual(on.body, off.body, `🔴 ${L}: body`);
          assert.deepStrictEqual(on.changed.map(RD.contentHash), off.changed.map(RD.contentHash), `🔴 ${L}: the changed-path set`);
          // set aside on both sides, unrelated to render: the client floor's read (30 s, real clock, as the d4b / quote
          // companions do) and the process's ONE COLD catalog load per restaurant (test/_render-delta.js makeColdOnly);
          // under the R1c catalog clock no other catalog refill can be due, so any GATE / CTX re-read stays IN and shows
          const noFill = (r, side) => FILL.strip(DR.without(r.ops, `${L}${side}`, { ignore: OE_HARNESS }), rid, r, `${L}${side}`, { ignore: (e) => e.db === 'rtdb' && e.op === 'remove' && e.path === 'rate_limits', cold: COLD_OF.get(r) });
          const offOps = RD.normOps(noFill(off, ' [render-OFF side]')); const onOps = RD.normOps(noFill(on, ''));
          if (c.path === 'card' && carriesReward(off, rid)) { RD.assertInserted(offOps, onOps, RD.afterUidCheck(offOps, L), RD.PROBE_ABSENT(), L); probed += 1; }
          else RD.assertSameOps(offOps, onOps, L);
        });
      }
    }
    check(() => assert.ok(probed > 0, 'render-ON companion: premise — at least one card request carries a reward (the delta is exercised)'));
    check(() => { fill = FILL.assertBounded('render-ON companion'); });
  }
  if (!CAPTURE) check(() => assert.deepStrictEqual({ hoist: HOIST_DELTA.n, early: R1_SEEN.early }, { hoist: 28, early: 6 }, '🔴 r1/r1b declared deltas: the hoist maps exactly the 28 reordered card cells, and 6 early refusals (r1 ×4, r1b ×2)'));
  if (!CAPTURE) check(() => { const by = PS_DELTA.rotationAlertByLabel || {}; const ap = PS_DELTA.alertPathsByLabel || {}; const pp = PS_DELTA.pointerPathByLabel || {}; const one = (o) => Object.values(o).every((v) => v === 1);
    assert.ok(Object.keys(by).length === 2 && one(by), `🔴 the declared rotation-alert delta (#10 B3; advisor ruling 11-28): exactly 2 card case(s) rotate an issued checkout, ONE push each (${Object.keys(by).length}: ${JSON.stringify(by).slice(0, 400)})`);
    assert.deepStrictEqual(Object.keys(ap).sort(), Object.keys(by).sort(), `🔴 the rotation alert's RECORD is dropped from the changed paths in exactly the cases whose sequence carried its push`);
    assert.ok(one(ap) && one(pp) && Object.keys(by).every((k) => pp[k] === 1), `🔴 the pointer time (orders/<oid>/active_attempt_at) is dropped once per case, in every rotation (${Object.keys(pp).length} case(s))`); });
  if (!CAPTURE) check(() => assert.ok(CLAIM_DELTA.n > 0, `non-vacuity: the declared exclusive-claim delta was applied (${CLAIM_DELTA.n} mapping(s)) — the ROTATE cases claim a fresh attempt`));
  if (!CAPTURE) { check(() => assert.ok(S3_DIFF > 0, 'non-vacuity: WITHOUT the §3 declared delta at least one case differs from the base')); console.log(`  ✓ §3 r1 declared delta: ${S3_DIFF} case(s) differ only by the declared delta — ${S3_BOUND} content-bound, ${S3_UNBOUND} unbound (one key per request)`); }
  const caseFails = FAILS.length;
  const kinds = (k) => CASES.filter((c) => c.kind === k).length * 2;
  if (!caseFails) ok(`${CAPTURE ? 'BASE' : 'CANDIDATE'}: ${Object.keys(results).length} real-handler cases (both restaurants) — ${kinds('refusal')} covered refusals, ${kinds('terminal')} terminal-safe controls, ${kinds('control')} success / read-failure controls` +
    (CAPTURE ? ' — every refusal answers today\'s self-heal literal' : ' — status, ordered RTDB+Firestore call sequence and changed-path set EQUAL the base on every case; only the refusals\' body changed, to EXACTLY {error:"order_exists", reason ∈ enum, detail, order_id}; terminal-safe and controls byte-identical'));
  if (!caseFails && !CAPTURE) ok(`render-ON companion: ${Object.keys(onResults).length} cases re-run with render ON (setup + request) — status, body and changed paths equal the render-OFF run; the call sequence equal too, except the ${probed} card request(s) carrying a reward: + exactly the bound-reuse probe's order read after the customer check (shipped render: ${RP.SHIPPED}; the base cells ran PINNED off); client-floor read + the ONE COLD catalog load per restaurant set aside on both sides (R1c catalog clock: no other refill can be due) — ${JSON.stringify(fill && fill.seen)} (floor wall-time budget ${fill && fill.budget})`);

  const sends = await Promise.all(pageChecks.map((x) => x.p));
  await wait(1500 + 3000 + 300);   // every retry timer a page could have armed has run out
  await H.settle();
  let minted = 0; let once = 0;
  pageChecks.forEach((x, i) => check(() => {
    const ids = sends[i].map((s) => s.order_id);
    if (x.mint) { assert.strictEqual(ids.length, 2, `${x.key}: the page resends on the literal (${ids})`); assert.notStrictEqual(ids[0], ids[1], `${x.key}: …under a FRESH id`); minted += 1; }
    else { assert.strictEqual(ids.length, 1, `🔴 COMPOSITION ${x.key}: the page must NOT resubmit on order_exists (${ids})`); once += 1; }
  }));
  H.closeAll();
  if (FAILS.length) throw new Error(`${FAILS.length} failing check(s):\n  - ${FAILS.join('\n  - ')}`);

  // ── R1c — THE CATALOG CLOCK REACHES THE LIVE SINGLETONS, in both directions (sensitivity) ──────────────────────────────
  // The same recorded control request three times: (a) as is → no catalog Firestore read (premise: steady state);
  // (b) after the WALL clock jumps 61 s (past every catalog TTL) with the catalog clock still → STILL none — wall time no
  //     longer drives these caches (r1c mutants: a hook that stops injecting the clock turns this RED);
  // (c) after the CATALOG clock advances 45 s (the pointer TTL) → the request leads with exactly the pointer re-read(s),
  //     `get`+`getAll restaurants/x_pizza/meta/active_version`, and no other catalog read — the hook drives the singletons.
  if (!CAPTURE) {
    // a FRESH cash order (no setup request): it runs the intake gate AND pricing, so both pointer caches are consulted —
    // an idempotent retry could answer before pricing and read no catalog whatever the clock says. The clock moves right
    // before the recorded request.
    const fresh = { request: (rid, st) => send(rid, st.oid, 'cash', { phone: st.ph, hdr: H_EQ }) };   // current-compat client (the controls' headers)
    const once = async (move = () => {}) => { ci += 1; const oid = `oe_clk_${String(ci).padStart(3, '0')}`; const ph = phoneFor(); move(); const r = await traced({ ...fresh, oid }, 'x_pizza', { oid, ph }); assert.strictEqual(r.status, 200, `R1c premise — the fresh cash order was accepted (${r.status} ${JSON.stringify(r.raw)})`); return r; };
    const catalogOps = (r) => r.ops.filter((o) => o.db === 'fs');
    const P = 'restaurants/x_pizza/meta/active_version';
    const steady = await once();
    assert.deepStrictEqual(catalogOps(steady), [], `🔴 R1C-CLOCK steady: a steady-state request read a catalog document — a cache refilled on the wall time the suite took so far (${JSON.stringify(catalogOps(steady))})`);
    // +301 s: past EVERY catalog TTL, the registry's 300 s included (codex R1c P2: 61 s could not reach it)
    const wall = await once(() => { WALL_OFFSET += 301000; });
    assert.deepStrictEqual(catalogOps(wall), [], `🔴 R1C-CLOCK wall: the wall clock moved 301 s (catalog clock still) and a catalog cache or the registry refilled — real time still drives it: ${JSON.stringify(catalogOps(wall))}`);
    const adv = await once(() => CLOCK.advance(45000));
    const got = catalogOps(adv);
    const pairs = got.length / 2;
    const isPointerPair = (k) => got[2 * k].op === 'get' && got[2 * k].path === P && got[2 * k + 1].op === 'getAll' && JSON.stringify(got[2 * k + 1].paths) === JSON.stringify([P]);
    assert.ok(Number.isInteger(pairs) && pairs === 2 && [...Array(pairs).keys()].every(isPointerPair),
      `🔴 R1C-CLOCK advance: advancing the catalog clock 45 s must make the next request re-read the active_version pointer exactly twice (the pricing reader AND the gate reader, both 45 s) and nothing else: ${JSON.stringify(got)}`);
    // the REGISTRY (5 min): the catalog clock past its TTL → exactly ONE live listDocuments('restaurants') (its background
    // refresh, settled inside the recording), seen both at Firestore and by the hook's observer — plus the pointers again
    const regMark = CLOCK.loads().filter((x) => x.kind === 'registry').length;
    const reg = await once(() => CLOCK.advance(300000));
    const regGot = catalogOps(reg);
    const lists = regGot.filter((o) => o.op === 'listDocuments');
    const ptr = regGot.filter((o) => o.op !== 'listDocuments');
    assert.ok(lists.length === 1 && lists[0].path === 'restaurants', `🔴 R1C-REGISTRY: advancing the catalog clock past the registry TTL (300 s) must make the LIVE registry refresh exactly once (listDocuments restaurants): ${JSON.stringify(regGot)}`);
    assert.strictEqual(CLOCK.loads().filter((x) => x.kind === 'registry').length - regMark, 1, '🔴 R1C-REGISTRY: the hook observed the live registry refresh exactly once');
    assert.ok(ptr.length === 4 && [0, 2].every((k) => ptr[k].op === 'get' && ptr[k].path === P && ptr[k + 1].op === 'getAll' && JSON.stringify(ptr[k + 1].paths) === JSON.stringify([P])),
      `🔴 R1C-CLOCK advance: past the registry TTL the request re-reads exactly the 2 pointers besides the registry list: ${JSON.stringify(regGot)}`);
    CLOCK.assertBuilt(RD.CLOCKED, 'R1c sensitivity');
    ok(`R1c catalog clock: a steady request reads no catalog doc; wall clock +301 s → still none (real time no longer drives the caches or the registry); catalog clock +45 s → exactly ${pairs} active_version pointer re-read(s), nothing else; +300 s → the live registry refreshes exactly once (listDocuments) + the 2 pointers; the live singletons — registry included — were built through the hook (${JSON.stringify(CLOCK.built())})`);
  }
  ok(CAPTURE
    ? `BASE, composed with both brands' real pages: every covered refusal's real answer makes the page MINT a second order id and resend (${minted} page runs) — the defect, reproduced`
    : `CANDIDATE, composed with both brands' real pages: every covered refusal's real answer → exactly ONE request, no mint (${once} page runs); the terminal-safe controls still self-heal (${minted} page runs)`);

  // ═════════ §3 r4 (codex r4 P2): END TO END — a real-shaped PRICED request through the FULL chargeOnlineOrder (acquireHostedAttempt
  //           writes the pending record) → that persisted record → the ACTUAL confirmDeps (lifted verbatim, COLD gate reader) + the
  //           real guard. The legacy cash sibling is stamped AFTER X's intake, as a createOrder instance still on the previous deploy
  //           would (the mixed old/new window: only then is a legacy stamp the latest, so only then does the legacy key decide). ═════════
  {
    const OD = require('../order-dedup'); const { holdIfDuplicateSibling } = require('../materialize-guard'); const { createGateReader } = require('../catalog/menu-gates');
    const srcIdx = fsys.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
    const CD = srcIdx.slice(srcIdx.indexOf('function confirmDeps(db) {'), srcIdx.indexOf('function runConfirm('));
    let coldReads = 0;
    const cold = createGateReader({ getVersionId: async () => { coldReads += 1; return null; }, getMenu: async () => { coldReads += 1; return null; } });
    const scope = new Proxy({ gateReader: () => cold, paymentAlert: async () => {} }, { has: (t, k) => typeof k === 'string' && k !== 'confirmDeps' && !(k in globalThis), get: (t, k) => (k in t ? t[k] : () => {}) });
    const confirmDeps = new Function('scope', `with (scope) { ${CD}\n return confirmDeps; }`)(scope);
    const quiet = async (fn) => { const logs = []; const w = console.warn; console.warn = (...a) => logs.push(a.join(' ')); try { return { r: await fn(), logs }; } finally { console.warn = w; } };
    const rid = 'x_pizza', snap = catalogSnapshot(rid);
    const it = (k) => snap.items.find((i) => i.key === snap.structure.item_order[k]);
    const A = it(0), B = it(3), Z = it(5);
    const line = (d, q) => `${q}x ${d.display.name} (L${d.price})`;
    const AB = `${line(A, 2)} | ${line(B, 1)}`, BA = `${line(B, 1)} | ${line(A, 2)}`;   // AB = menu order (a pre-§3 client)
    const itemsBA = [{ name: B.display.name, qty: 1, price: B.price, extras: [] }, { name: A.display.name, qty: 2, price: A.price, extras: [] }];
    const args = (phone, t) => ({ phone, itemsText: t, orderType: 'pickup', scheduledFor: null });
    // X: the REAL writer, a priced [B,A] cart
    const checkout = async (oid) => {
      const phone = phoneFor();
      await rtdb.ref('rate_limits').remove();
      const r = await post(app.chargeOnlineOrder, { restaurant_id: rid, order_id: oid, customer_name: 'E2E', customer_phone: phone, customer_email: 'e2e@example.com', items_text: BA, order_type: 'pickup', payment_method: 'online', items: itemsBA }, { 'x-firebase-id-token': `u_${rid}`, ...H_EQ });   // a current-compat client (the suite arms the floor)
      assert.strictEqual(r.status, 200, `premise — the priced checkout opens (${r.status} ${JSON.stringify(r.json)})`);
      return (await rtdb.ref(`orders/${oid}`).get()).val();
    };
    // Y: a live CASH order stamped under the pre-§3 VERBATIM key of the MENU-ordered text, after X's intake
    const legacySibling = async (rec, yid, ytext) => {
      await rtdb.ref(`orders/${yid}`).set({ order_id: yid, status: 'preparing', customer_phone: rec.customer_phone, items_text: ytext, order_type: 'pickup', payment_method: 'cash', restaurant_id: rid });
      await rtdb.ref(`recent_order_content/${OD.rateLimitKey(rec.customer_phone)}/${OD.orderContentKeyVerbatim(args(rec.customer_phone, AB))}`).set({ at: Date.now() + 1000, order_id: yid, payment_method: 'cash' });
    };
    const confirmAndGuard = async (oid) => { await rtdb.ref(`orders/${oid}/payment_status`).set('confirmed'); const rec = (await rtdb.ref(`orders/${oid}`).get()).val(); return quiet(() => holdIfDuplicateSibling(confirmDeps(rtdb), oid, rec, Date.now())); };

    // 1. held
    { const oid = 'e2e_r4_held';
      const rec = await checkout(oid);
      assert.strictEqual(rec.items_text, BA, 'premise — the persisted text is the posted [B,A]');
      assert.strictEqual(rec.content_key, OD.orderContentKey(args(rec.customer_phone, BA)), '🔴 the REAL writer persisted content_key');
      assert.deepStrictEqual(rec.content_legacy_order, [1, 0], '🔴 the REAL writer persisted the menu-order permutation ([B,A] → [A,B]) — a warm snapshot at intake, real-shaped priced lines');
      assert.ok(!('content_key_legacy_reason' in rec) && !('content_key_legacy' in rec), 'no reason, no free-floating key');
      await legacySibling(rec, 'e2e_r4_held_Y', AB);
      const { r } = await confirmAndGuard(oid);
      const after = (await rtdb.ref(`orders/${oid}`).get()).val();
      assert.strictEqual(r, true, '🔴 END TO END: the persisted record through the ACTUAL confirmDeps (cold) + the real guard → HELD');
      assert.strictEqual(after.payment_status, 'manual_reconciliation'); assert.strictEqual(after.sibling_order_id, 'e2e_r4_held_Y');
      assert.strictEqual(coldReads, 0, 'the cold side made ZERO catalog reads'); }
    // 2. (a) the stamp points at an UNRELATED live cash order → not held, logged
    { const oid = 'e2e_r4_unrelated';
      const rec = await checkout(oid);
      await legacySibling(rec, 'e2e_r4_unrelated_Y', line(Z, 1));
      const { r, logs } = await confirmAndGuard(oid);
      assert.strictEqual(r, false, '🔴 an unrelated live cash sibling → NOT held');
      assert.strictEqual((await rtdb.ref(`orders/${oid}/payment_status`).get()).val(), 'confirmed', 'the paid order is untouched');
      assert.ok(logs.some((l) => l.includes('"reason":"sibling_content_mismatch"') && l.includes(`"order_id":"${oid}"`)), 'logged'); }
    // 3. (b) a corrupted persisted permutation → today's behaviour + a log, never a false hold
    { const oid = 'e2e_r4_corrupt';
      await checkout(oid);
      await rtdb.ref(`orders/${oid}/content_legacy_order`).set([0, 0]);
      const rec = (await rtdb.ref(`orders/${oid}`).get()).val();
      await legacySibling(rec, 'e2e_r4_corrupt_Y', AB);
      const { r, logs } = await confirmAndGuard(oid);
      assert.strictEqual(r, false, 'a corrupted permutation → the permuted legacy sibling is not found (today\'s behaviour)');
      assert.ok(logs.some((l) => l.includes('"reason":"invalid_legacy_order"') && l.includes(`"order_id":"${oid}"`)), 'logged'); }
    ok(`§3 r4 END TO END (x_pizza, priced "${BA}"): the full chargeOnlineOrder persisted content_key + content_legacy_order [1,0]; that record through the ACTUAL confirmDeps (cold, 0 catalog reads) + the real guard → HELD against a legacy [A,B] cash sibling; an unrelated sibling → not held + logged; a corrupted permutation → fallback + logged`);
  }

  { const b = CFG.built(); assert.ok(b.floor === 1 && b.extras === 1, `🔴 config-warm premise: the live client-floor / extras-mode readers were built through the hook exactly once each (${JSON.stringify(b)})`); ok(`config warm: the client floor + extras mode readers (1 each, hooked) were freshly read before every recorded request`); }
  FINISHED = true;
  console.log(`\norder-exists(emulator): OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error('order-exists(emulator) FAILED:', e && e.stack || e); process.exit(1); });
