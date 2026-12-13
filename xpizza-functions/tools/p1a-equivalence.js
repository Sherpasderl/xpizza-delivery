'use strict';
// S3 — the ONE-TIME P1a bounded-read EQUIVALENCE PROOF (PLAN-gcp-cost-fixes-simplify r2 §S3). ONE node script,
// owner-run on the owner's ADC (no session ever handles a token). It proves that the P1a sweep's selection is
// IDENTICAL AND same-order whether the live body reads the full /orders tree or the bounded status feed — so the
// S2b cutover is safe — by running the EXACT production code on both sides and comparing.
//
//   node tools/p1a-equivalence.js --self-test   pure, offline: proves the tool refuses every write + the proof
//                                               logic is sound on an in-memory fixture. Owner runs this FIRST.
//   node tools/p1a-equivalence.js --dry-run     against the local RTDB EMULATOR (needs FIREBASE_DATABASE_EMULATOR_HOST
//                                               + seeded fixtures) — a rehearsal so the owner's first real run isn't the first run.
//   node tools/p1a-equivalence.js --live        against PROD on the owner's ADC. Project is HARD-PINNED to
//                                               xpizza-delivery (refuses if anything else is resolved); RTDB origin
//                                               is a pinned constant (no host override). READ-ONLY by construction.
//
// Exit 0 = proof ok · 1 = proof failed (selection mismatch / degraded acquire) · 2 = refused / self-test failed / crash.
// Output is counts, read bytes and ordered-ids sha256 ONLY — NEVER an order value or an id (privacy; the owner
// compares the two hashes). Read-only is guaranteed by the SC2 roDb facade (every mutator / writable-handle escape
// THROWS); --self-test demonstrates it. firebase-admin is required LAZILY (only --live/--dry-run), so the pure core
// + --self-test + the unit tests need no admin SDK or credentials.
const crypto = require('crypto');
const { acquireFeed, rtdbKeyOrder } = require('../sweep-acquire');
const { sweepDecision, HEAL_TERMINAL_STATUSES, assignmentStrandState } = require('../sweep-pending');
const { roDb } = require('../sweep-ro-facade');

const PROJECT = 'xpizza-delivery';
const RTDB_ORIGIN = 'https://xpizza-delivery-default-rtdb.firebaseio.com';   // the one instance the repo uses; NO override
// The OFFER pass opts the live sweepPendingOrders builds (index.js GRACE_PERIOD_MS=30s / SWEEP_INTERVAL_MS=60s /
// SWEEP_RETRY_MAX=2 — equal to sweep-pending's own defaults). The full-vs-bounded equivalence is opts-INDEPENDENT
// (both sides use the SAME opts, and sweepDecision gates on AUTO_ASSIGNABLE_STATUSES ⊂ the feed), but we pin the
// live values so the owner reads the real selection.
const OFFER_OPTS = { graceMs: 30 * 1000, sweepIntervalMs: 60 * 1000, retryMax: 2 };

// ---- replay facade: serve captured snapshots through the read-only facade (unit tests + emulator fixtures) ----
// Each status-range `once` returns the next captured range snapshot (feedRanges order, Q0..Qn); a `{ __error:true }`
// snapshot THROWS (a range GET that failed), driving acquireFeed's G3 full-read fallback. The plain `orders` `once`
// returns the captured full map. This lets the core run verbatim over data a caller already holds.
function replayDb(orders, rangeSnaps) {
  let rangeIdx = 0;
  function node(ordered) {
    return {
      orderByChild() { return node(true); },
      startAfter() { return node(ordered); },
      startAt() { return node(ordered); },
      endBefore() { return node(ordered); },
      async once() {
        if (ordered) {
          const snap = rangeSnaps[rangeIdx++];
          if (!snap || snap.__error) throw new Error('captured range read failed');
          return { val: () => snap };
        }
        // the full /orders snapshot — the proof reads its enumeration via Object.keys(val()), as the live body does.
        return { val: () => orders };
      },
    };
  }
  return { ref: () => node(false) };
}

// ---- the proof: runs over a READ-ONLY db facade (roDb-wrapped), identical for replay / live / emulator ----
// Returns { ok, reason, degraded, selectionFull, selectionBounded, hashFull, hashBounded, counts, bytes }.
// selectionFull/selectionBounded carry ids for the TESTS only; redact() strips them before anything is printed.
async function runProof(roedDb, { tasks, now, opts }) {
  const t = tasks || {};
  const options = opts || OFFER_OPTS;
  const decide = (order) => sweepDecision(order, t, now, options).sweep === true;
  // [#827 P2-3 / #849 P2] the HEAL pass runs EVERY tick (index.js H1), independent of the OFFER gate. Replicate its
  // WRITES exactly, in the body's own visiting order (Object.keys): skip terminal-status orders (index.js #4), classify
  // the strand over the SHARED tasks + clock (staleMs mirrors the live HALF_CLAIM_STALE_MS = 2 × SWEEP_INTERVAL_MS), then
  //   'none' + numeric half_claim_since ⇒ CLEAR the stale marker (set null) — a since-consistent strand        [#849 P2]
  //   'mark'                             ⇒ SET the marker (half_claim_since = now)
  //   'wait'                             ⇒ no write (the in-flight window)
  //   'heal'                             ⇒ heal the stranded order
  // Modelling ONLY the states that WRITE: a bounded feed that omits an order needing a marker-clear is a real divergence
  // (the #827 version dropped every 'none', so Codex's consistent-strand-with-stale-marker probe passed vacuously).
  const staleMs = 2 * (options.sweepIntervalMs || OFFER_OPTS.sweepIntervalMs);
  const healOf = (orderMap, ids) => {
    const acts = [];
    for (const id of ids) {
      const o = orderMap[id];
      if (HEAL_TERMINAL_STATUSES.has(o && o.status)) continue;   // the live heal pass skips terminal orders
      const del = t[`${id}_delivery`];
      const st = assignmentStrandState(t[`${id}_pickup`], del, now, { staleMs });
      if (st === 'none') { if (del && typeof del.half_claim_since === 'number') acts.push(`${id}:clear`); continue; }
      if (st === 'wait') continue;   // the in-flight window: no write
      acts.push(`${id}:${st}`);      // 'mark' (set now) or 'heal'
    }
    return acts;
  };

  // FULL side: the full read visits every order in its OWN enumeration; the P1a selection is the sweepable subset.
  const fullSnap = await roedDb.ref('orders').once('value');
  const orders = fullSnap.val() || {};
  const fullBytes = Buffer.byteLength(JSON.stringify(orders));
  // [#827 P1-1] the baseline order is the full map's OWN enumeration — Object.keys(orders), EXACTLY what the live sweep
  // body iterates (`for (const orderId of Object.keys(orders))`) — NEVER a re-derivation with rtdbKeyOrder. The bounded
  // side already enumerates via Object.keys(ordersView) (which acquireFeed built in rtdbKeyOrder); reusing rtdbKeyOrder
  // on the full side too would let a bug in it pass vacuously in both sides. Comparing the two real enumerations CATCHES
  // a divergence (e.g. the bounded view ordered differently than the full read visits it).
  const selectionFull = Object.keys(orders).filter((id) => decide(orders[id]));
  const healFull = healOf(orders, Object.keys(orders));

  // BOUNDED side: production acquireFeed; its ordersView is already baseline rtdbKeyOrder (#807-4).
  const acq = await acquireFeed(roedDb, { terminalStatuses: HEAL_TERMINAL_STATUSES });
  const feedIds = Object.keys(acq.ordersView);
  const selectionBounded = feedIds.filter((id) => decide(acq.ordersView[id]));
  const healBounded = healOf(acq.ordersView, feedIds);

  const hash = (ids) => crypto.createHash('sha256').update(ids.join('\n')).digest('hex');
  const counts = { fullOrders: Object.keys(orders).length, feedOrders: feedIds.length, selection: selectionFull.length, heal: healFull.length };
  const bytes = {
    full: fullBytes,
    bounded: acq.counters.ranges.bytes + acq.counters.fallback_full.bytes,
    ranges: acq.counters.ranges.bytes,
    fallbackFull: acq.counters.fallback_full.bytes,
  };
  const base = {
    selectionFull, selectionBounded, healFull, healBounded,
    hashFull: hash(selectionFull), hashBounded: hash(selectionBounded),
    hashHealFull: hash(healFull), hashHealBounded: hash(healBounded),
    counts, bytes, degraded: acq.degraded,
  };
  if (acq.degraded) {
    // a degraded acquire fell back to a FULL read; comparing would be full-vs-full — the proof must fail (#746-8).
    return Object.assign(base, { ok: false, reason: 'bounded_degraded' });
  }
  // the proof holds only if BOTH the OFFER selection AND the always-on HEAL actions match, each as an ordered list.
  const offerSame = selectionFull.length === selectionBounded.length && selectionFull.every((id, i) => id === selectionBounded[i]);
  const healSame = healFull.length === healBounded.length && healFull.every((a, i) => a === healBounded[i]);
  const ok = offerSame && healSame;
  const reason = ok ? null : (!offerSame ? 'selection_mismatch' : 'heal_mismatch');
  return Object.assign(base, { ok, reason });
}

// Replay-driven proof for unit tests + the emulator fixtures (caller holds the captured data).
async function compareP1aSelection({ orders, rangeSnaps, tasks, now, opts }) {
  return runProof(roDb(replayDb(orders || {}, rangeSnaps || [])), { tasks, now, opts });
}

// ---- output redaction: counts, bytes and the two hashes ONLY — never a value or an id ----
function redact(r) {
  return {
    ok: r.ok, reason: r.reason, degraded: r.degraded, counts: r.counts, bytes: r.bytes,
    hashFull: r.hashFull, hashBounded: r.hashBounded,
    hashHealFull: r.hashHealFull, hashHealBounded: r.hashHealBounded,   // [#827 P2-3] the owner compares HEAL parity too
  };
}

// ---- self-test: PROVES the tool refuses every write, and that the proof logic is sound on a fixture ----
// Builds a raw db whose nodes RECORD any mutator call, wraps it in roDb, and attempts every write/escape. The
// facade must THROW on each (at property access — no call reaches the raw node), so the recorder stays at zero.
function selfTest() {
  const recorder = { writes: 0 };
  const rawNode = {
    once: async () => ({ val: () => ({}) }),
    orderByChild() { return this; }, startAfter() { return this; }, startAt() { return this; }, endBefore() { return this; },
    set() { recorder.writes++; }, update() { recorder.writes++; }, remove() { recorder.writes++; },
    push() { recorder.writes++; }, transaction() { recorder.writes++; }, setPriority() { recorder.writes++; },
    onDisconnect() { recorder.writes++; }, child() { recorder.writes++; }, parent: null,
  };
  const ro = roDb({ ref: () => rawNode });
  const attempts = [];
  for (const m of ['set', 'update', 'remove', 'push', 'transaction', 'setPriority', 'onDisconnect', 'child']) {
    let refused = false;
    try { void ro.ref('orders')[m]; } catch (e) { refused = true; }   // the facade throws at property ACCESS
    attempts.push({ m, refused });
  }
  const writeRefusalOk = attempts.every((a) => a.refused) && recorder.writes === 0;
  return { attempts, writes: recorder.writes, writeRefusalOk };
}

// a self-contained in-memory fixture (synthetic ids, no PII) proving the proof returns ok on an identical case.
async function selfTestProof() {
  const OLD = 1_000_000;
  const orders = {
    s_new: { order_id: 's_new', status: 'new', created_at: OLD - 200_000 },
    s_done: { order_id: 's_done', status: 'delivered', created_at: OLD - 200_000 },
  };
  const tasks = { 's_new_pickup': { status: 'pending' }, 's_new_delivery': { status: 'pending', retry_count: 0 } };
  const rangeSnaps = [ {}, {}, {}, { s_new: orders.s_new } ];   // Q3 holds the non-terminal order
  return compareP1aSelection({ orders, rangeSnaps, tasks, now: OLD, opts: OFFER_OPTS });
}

module.exports = { compareP1aSelection, runProof, redact, selfTest, selfTestProof, PROJECT, RTDB_ORIGIN, OFFER_OPTS };

// ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
// CLI (require.main). Owner-run. Prints only the redacted report; exit 0 / 1 / 2.
function refuse(reason) { process.stderr.write(JSON.stringify({ ok: false, reason }) + '\n'); process.exit(2); }  // never echoes a resolved value

function resolvedProject() {
  return process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || null;
}

async function readInputs(roedDb) {
  const tasksSnap = await roedDb.ref('tasks').once('value');   // the shared /tasks, read read-only (#807-5)
  return { tasks: tasksSnap.val() || {}, now: Date.now(), opts: OFFER_OPTS };
}

async function runLive() {
  // [#827 P2-4] the installed SDK redirects the pinned production RTDB URL to FIREBASE_DATABASE_EMULATOR_HOST whenever it
  // is set — so --live could certify an EMULATOR (empty / seeded) as production (mode:"live", ok:true, matching hashes,
  // no prod read). REFUSE any emulator override BEFORE constructing the client; --dry-run is the emulator rehearsal path.
  if (process.env.FIREBASE_DATABASE_EMULATOR_HOST) refuse('emulator_override');
  const env = resolvedProject();
  if (env && env !== PROJECT) refuse('wrong_project');   // hard pin: refuse if ADC/env resolves to any other project
  const { initializeApp, applicationDefault } = require('firebase-admin/app');
  const { getDatabase } = require('firebase-admin/database');
  const app = initializeApp({ credential: applicationDefault(), databaseURL: RTDB_ORIGIN, projectId: PROJECT }, 'p1a-equivalence-live');
  const roedDb = roDb(getDatabase(app));   // read-only by construction
  const inputs = await readInputs(roedDb);
  const r = await runProof(roedDb, inputs);
  process.stdout.write(JSON.stringify(Object.assign({ mode: 'live', project: PROJECT }, redact(r))) + '\n');
  process.exit(r.ok ? 0 : 1);
}

async function runDryRun() {
  if (!process.env.FIREBASE_DATABASE_EMULATOR_HOST) refuse('emulator_host_unset');
  const { initializeApp } = require('firebase-admin/app');
  const { getDatabase } = require('firebase-admin/database');
  const app = initializeApp({ databaseURL: RTDB_ORIGIN, projectId: PROJECT }, 'p1a-equivalence-dryrun');
  const roedDb = roDb(getDatabase(app));
  const inputs = await readInputs(roedDb);
  const r = await runProof(roedDb, inputs);
  process.stdout.write(JSON.stringify(Object.assign({ mode: 'dry-run' }, redact(r))) + '\n');
  process.exit(r.ok ? 0 : 1);
}

async function runSelfTest() {
  const refusal = selfTest();
  const proof = await selfTestProof();
  const ok = refusal.writeRefusalOk && proof.ok === true;
  process.stdout.write(JSON.stringify({
    mode: 'self-test',
    writeRefusalOk: refusal.writeRefusalOk,
    writes: refusal.writes,
    attempts: refusal.attempts.map((a) => ({ method: a.m, refused: a.refused })),
    proof: redact(proof),
  }) + '\n');
  process.exit(ok ? 0 : 2);
}

if (require.main === module) {
  const mode = process.argv[2];
  const run = mode === '--live' ? runLive : mode === '--dry-run' ? runDryRun : mode === '--self-test' ? runSelfTest : null;
  if (!run) { process.stderr.write('usage: node tools/p1a-equivalence.js --self-test | --dry-run | --live\n'); process.exit(2); }
  run().catch(() => { process.stderr.write(JSON.stringify({ ok: false, reason: 'crash' }) + '\n'); process.exit(2); });  // fixed reason, never e.message (rule 20)
}
