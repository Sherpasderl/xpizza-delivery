// Behavioral smoke test for the KDS inline module (the render/handler GLUE that node --check can't
// prove). Loads the REAL inline <script type="module"> from index.html, rewrites only its imports
// (firebase CDN stripped; XPD stubbed; the local pure modules kept real), runs it under a minimal DOM
// shim, drives one order through the subscription, and asserts the CONFIRMED-WRITE contract behaviorally:
//   • empezar → setOrderStatus('preparing')
//   • listo   → setOrderStatus('ready'); the local Completed bump commits ONLY after the write RESOLVES
//   • pickup completion → the 'completed' write is DEFERRED past the blue beat (COMPLETING_MS) — coalescing
//       safeguard so the 'ready'→'completed' pair can't be merged and drop the pickup-ready WhatsApp
//   • recall / toggleItem / prioritize → ZERO setOrderStatus (LOCAL only)
// Run: node kds-smoke.test.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createCancelAckSet } from './cancel-ack-set.js';

const dir = fileURLToPath(new URL('./', import.meta.url));
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

// ── minimal DOM shim ──────────────────────────────────────────────────────────
class ClassList {
  constructor() { this.s = new Set(); }
  add(...c) { c.forEach(x => x && this.s.add(x)); }
  remove(...c) { c.forEach(x => this.s.delete(x)); }
  toggle(c, f) { const on = f === undefined ? !this.s.has(c) : !!f; on ? this.s.add(c) : this.s.delete(c); return on; }
  contains(c) { return this.s.has(c); }
}
class El {
  constructor(id) { this.id = id; this._text = ''; this._html = ''; this.classList = new ClassList(); this.disabled = false; this.style = { setProperty() {}, removeProperty() {} }; this.dataset = {}; this.children = []; this.offsetWidth = 0; }
  set textContent(v) { this._text = v; } get textContent() { return this._text; }
  set innerHTML(v) { this._html = v; } get innerHTML() { return this._html; }
  querySelectorAll() { return []; }        // augmentTickets checkbox injection → no-op in the shim
  querySelector() { return null; }
  addEventListener() {} removeEventListener() {}
  insertBefore() {} appendChild() {} remove() { }
  setAttribute() {} removeAttribute() {}
  hasAttribute() { return true; }   // scheduled-screen treated as hidden in the shim (screen closed)
  closest() { return null; }
  cloneNode() { return new El(this.id); }
  focus() {} click() {}
}
const els = new Map();
const getEl = (id) => { if (!els.has(id)) els.set(id, new El(id)); return els.get(id); };
const doc = {
  getElementById: getEl,
  querySelector: () => new El('q'),
  querySelectorAll: () => [],
  createElement: () => new El('c'),
  addEventListener: () => {},
  body: new El('body'),
  get title() { return this._t || ''; }, set title(v) { this._t = v; },
  visibilityState: 'visible',
};
class MO { observe() {} disconnect() {} }

// ── XPD stub (controllable setOrderStatus) ──
// setOrderStatus's KDS return contract (#2): true = wrote · false = ownership-skip. resolveWrite() resolves
// a normal write (true); resolveSkip() resolves an ownership-skip (false); rejectWrite() throws.
const calls = [];
let resolveWrite, resolveSkip, rejectWrite;
// KDS Phase 2b — the Disponibilidad panel's reads + the ONE atomic availability write, all spyable here.
const availCalls = [];                 // { rid, rawKey, available, uid } per setItemAvailability
let resolveAvail, rejectAvail;
const XPD = {
  KDS_RESTAURANT_ID: 'x_pizza',
  initDelivery() {}, onAuth(cb) { Promise.resolve().then(() => cb({ uid: 'u1' })); },
  isKitchen: async () => true,
  signIn: async () => {}, signOutUser: async () => {},
  subscribeToOrders(cb) { XPD._ordersCb = cb; return () => {}; },
  subscribeScheduledOrders(cb) { XPD._schedCb = cb; cb({}); return () => {}; },   // Programados (read-only) — empty in the smoke
  subscribeToOrderTimeline() { return () => {}; },
  subscribeReadyTimeThreshold() { return () => {}; },
  setOrderStatus(id, status) { calls.push({ id, status }); return new Promise((res, rej) => { resolveWrite = () => res(true); resolveSkip = () => res(false); rejectWrite = () => rej(new Error('boom')); }); },
  // 2b panel: manifest + flags subscriptions (drive via XPD._manifestCb / XPD._flagsCb), and the atomic write.
  subscribeMenuManifest(rid, cb) { XPD._manifestRid = rid; XPD._manifestCb = cb; return () => { XPD._manifestUnsub = true; }; },
  subscribeItemAvailability(rid, cb) { XPD._flagsRid = rid; XPD._flagsCb = cb; return () => { XPD._flagsUnsub = true; }; },
  setItemAvailability(rid, rawKey, available, uid) { availCalls.push({ rid, rawKey, available, uid }); return new Promise((res, rej) => { resolveAvail = () => res(); rejectAvail = () => rej(new Error('denied')); }); },
  // KDS cancelados cross-device ack — drive via XPD._cancelAcksCb; write/remove are spied in `calls`.
  // F2 Q2: per-order listeners over the REAL cancel-ack set; XPD._cancelAcksCb(map) sets the SERVER state and delivers each live
  // listener its own entry (as onValue would) — a newly attached listener gets the current state immediately.
  createKdsCancelAcks(onChange) {
    const live = new Map();
    XPD._ackServer = XPD._ackServer || {};
    XPD._cancelAcksCb = (m) => { XPD._ackServer = m || {}; for (const [id, h] of live) h(XPD._ackServer[id] || null); };
    XPD._ackRelease = () => { const h = XPD._ackHeld || []; XPD._ackHeld = []; XPD._ackHold = false; for (const f of h) f(); };
    const set = createCancelAckSet({
      // XPD._ackHold = true parks a newly attached listener's FIRST delivery until XPD._ackRelease() (an UNREAD window)
      listen: (id, onVal) => {
        live.set(id, onVal);
        const first = () => { if (live.get(id) === onVal) onVal(XPD._ackServer[id] || null); };
        if (XPD._ackHold) (XPD._ackHeld = XPD._ackHeld || []).push(first); else queueMicrotask(first);
        return () => { if (live.get(id) === onVal) live.delete(id); };
      },
      onChange,
    });
    const teardown = set.teardown;
    set.teardown = () => { XPD._cancelAcksUnsub = true; teardown(); };
    return set;
  },
  writeCancelAck(id) { calls.push({ fn: 'writeCancelAck', id }); return Promise.resolve(); },
  removeCancelAck(id) { calls.push({ fn: 'removeCancelAck', id }); return Promise.resolve(); },
};

// ── globals the module touches at top level ──
const store = {};
globalThis.window = globalThis;
globalThis.document = doc;
globalThis.location = { hostname: 'localhost' };                 // unknown host → nudge inert
try { Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true }); } catch (_) {}  // no wakeLock
globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
globalThis.setInterval = () => 0; globalThis.clearInterval = () => {};
// Controllable setTimeout: queue callbacks so the test can deterministically drive the post-resolve
// completion beat (blue "Completando" → green "Completado" → local bump). flushTimers() drains the queue,
// including callbacks scheduled by earlier callbacks (the sequence nests two setTimeouts).
const timerQ = [];
globalThis.setTimeout = (fn) => { if (typeof fn === 'function') timerQ.push(fn); return 0; };
globalThis.clearTimeout = () => {};
const flushTimers = () => { while (timerQ.length) { const fn = timerQ.shift(); try { fn(); } catch (_) {} } };
globalThis.requestAnimationFrame = () => 0;
globalThis.MutationObserver = MO;
globalThis.AudioContext = class { constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; } createOscillator() { return { connect() {}, start() {}, stop() {}, frequency: { value: 0, setValueAtTime() {} }, type: '' }; } createGain() { return { connect() {}, gain: { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} } }; } resume() { return Promise.resolve(); } };
globalThis.initializeApp = () => ({});
globalThis.__XPD = XPD;

// ── window.availKey — in the real page this is the classic <script src="avail-key.js"> global the module
//    reads. Load the REAL avail-key.js (UMD-lite → sets globalThis.availKey) so the panel keys match prod. ──
await import('data:text/javascript,' + encodeURIComponent(readFileSync(new URL('./avail-key.js', import.meta.url), 'utf8')));
assert.equal(typeof globalThis.availKey, 'function', 'avail-key.js classic-script global loaded (window.availKey)');
// window.availabilityReducer — the OTHER classic <script src="availability-reducer.js"> global the module's
// isItemOff() reads (the shared any_false reducer). The smoke was missing this load (pre-existing gap), which
// tripped the availability section before it could reach the rest; load the REAL file so the globals match prod.
await import('data:text/javascript,' + encodeURIComponent(readFileSync(new URL('./availability-reducer.js', import.meta.url), 'utf8')));
assert.equal(typeof globalThis.availabilityReducer?.decide, 'function', 'availability-reducer.js classic-script global loaded (window.availabilityReducer)');

// ── load + rewrite the inline module ──
const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');

// FULL CLASSIFIER-SET WIRING (advisor gate check): the server cancel-ack must be consulted EVERYWHERE the
// local completedSet bump is — opState, bandClass, locallyBumped (deriveTab/completedTabVisible live in
// card-model.js, covered by card-model.test.mjs). opState + locallyBumped are ALSO runtime-proven by the
// device-B render below; bandClass's completed-band HTML short-circuits on op, so pin its wiring here.
assert.ok(html.includes("if (completedSet.has(o.id) || cancelAcks[o.id] || o.estado === KDS_STATUS.ARCHIVADO) return 'completed';"), 'opState consults cancelAcks');
assert.ok(html.includes('const completed = completedSet.has(order.id) || cancelAcks[order.id] || order.estado === KDS_STATUS.ARCHIVADO;'), 'bandClass consults cancelAcks');
assert.ok(html.includes('const locallyBumped = (completedSet.has(id) || cancelAcks[id]) && order.estado !== KDS_STATUS.ARCHIVADO;'), 'locallyBumped consults cancelAcks');
ok('full classifier set wired: opState + bandClass + locallyBumped consult (completedSet || cancelAcks)');
let mod = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
mod = mod
  .replace(/import\s*\{\s*initializeApp\s*\}\s*from\s*['"][^'"]+['"];?/, '')
  .replace(/import \* as XPD from '\.\/xpizza-delivery\.js\?v=\d+';/, 'const XPD = globalThis.__XPD;')
  .replace(/from '\.\/ready-nudge\.js\?v=\d+'/, `from '${new URL('./ready-nudge.js', import.meta.url).href}'`)
  .replace(/from '\.\/rail-count\.js\?v=\d+'/, `from '${new URL('./rail-count.js', import.meta.url).href}'`)
  .replace(/from '\.\/scheduled-view\.js\?v=\d+'/, `from '${new URL('./scheduled-view.js', import.meta.url).href}'`)
  .replace(/from '\.\/card-model\.js\?v=\d+'/, `from '${new URL('./card-model.js', import.meta.url).href}'`);

await import('data:text/javascript,' + encodeURIComponent(mod));
await new Promise((r) => setImmediate(r));   // let onAuth microtask + startOrdersSubscription run
ok('inline module evaluated + subscription wired (no reference errors at runtime)');

// ── drive one preparing order through the subscription ──
const ORDER = { order_id: 'PZX-1', status: 'preparing', customer_name: 'Ana', items_text: '1x Margherita', created_at: Date.now(), order_type: 'pickup' };
XPD._ordersCb({ 'PZX-1': ORDER });
ok('render() ran for a live order (Open tab)');
assert.equal(getEl('count-open').textContent, 1, 'order appears in the Open count');
assert.equal(getEl('count-completed').textContent, 0, 'not completed yet');
ok('Open=1, Completed=0 before any action');

// ── empezar → setOrderStatus('preparing') ──
calls.length = 0;
window.empezar('PZX-1');
await new Promise((r) => setImmediate(r));
assert.deepEqual(calls, [{ id: 'PZX-1', status: 'preparing' }], 'empezar writes ONLY status:preparing');
resolveWrite(); await new Promise((r) => setImmediate(r));
ok('empezar → setOrderStatus(preparing), single write');

// ══ PICKUP-SPLIT — Listo ('ready', notify) and Entregado ('completed', earn) are TWO deliberate steps ══
// (a) PICKUP Listo → writes ONLY 'ready' (fires notifyPickupReady WhatsApp), STAYS on the active board,
//     writes NO 'completed' → NO earn/consume on an uncollected order (the money-gate invariant).
const flush2 = () => { flushTimers(); flushTimers(); };
calls.length = 0;
window.listo('PZX-1');                                   // PZX-1 is a PICKUP (order_type:'pickup')
await new Promise((r) => setImmediate(r));
assert.deepEqual(calls, [{ id: 'PZX-1', status: 'ready' }], 'PICKUP Listo writes ONLY status:ready (notify)');
resolveWrite(); await new Promise((r) => setImmediate(r));
XPD._ordersCb({ 'PZX-1': { ...ORDER, status: 'ready' } });   // server echoes 'ready' → card becomes op 'listo'
flush2();   // there is NO deferred completion beat for a pickup Listo — nothing should fire
assert.deepEqual(calls, [{ id: 'PZX-1', status: 'ready' }], 'PICKUP Listo does NOT write completed — NO earn at Listo');
assert.equal(getEl('count-completed').textContent, 0, 'PICKUP Listo does NOT bump — stays on the active board');
assert.equal(getEl('count-open').textContent, 1, '"Listo · esperando recogida" — still Open, awaiting Entregado');
ok('(a) PICKUP Listo → ready only, stays on board, NO completed write / NO earn');

// (b) PICKUP Entregado (on the READY pickup) → the ONE 'completed' write (server earns+consumes) → green → bump.
calls.length = 0;
window.entregado('PZX-1');
await new Promise((r) => setImmediate(r));   // blue beat shown; the completed write is DEFERRED past COMPLETING_MS
assert.deepEqual(calls, [], 'Entregado shows the blue beat first — the completed write is deferred');
assert.equal(getEl('count-completed').textContent, 0, 'blue beat is IN the Open pool — not yet bumped');
flushTimers();   // COMPLETING_MS → the ONE completed write fires
assert.deepEqual(calls, [{ id: 'PZX-1', status: 'completed' }], 'Entregado writes status:completed EXACTLY ONCE (earn fires here, once)');
assert.equal(getEl('count-completed').textContent, 0, 'not bumped until the completed write resolves (fail-closed gate)');
resolveWrite(); await new Promise((r) => setImmediate(r));   // completed resolves true → past the gate → green queued
flushTimers();   // green → bump
assert.equal(getEl('count-completed').textContent, 1, 'bumped to Completados only AFTER Entregado completes');
assert.equal(getEl('count-open').textContent, 0, 'left the active board on Entregado');
ok('(b) PICKUP Entregado → completed written ONCE (earn once) → bump to Completados');

// (c) DELIVERY listo → UNCHANGED: writes ONLY 'ready', then the LOCAL completion beat (NO 'completed' write —
//     the driver owns 'delivered') → local bump. Proves the pickup split does NOT leak into delivery.
const DEL = { order_id: 'PZX-DEL', status: 'preparing', customer_name: 'Deli', items_text: '1x Margherita', created_at: Date.now(), order_type: 'delivery' };
XPD._ordersCb({ 'PZX-DEL': DEL });
calls.length = 0;
window.listo('PZX-DEL');
await new Promise((r) => setImmediate(r));
assert.deepEqual(calls, [{ id: 'PZX-DEL', status: 'ready' }], 'DELIVERY listo writes ONLY status:ready');
resolveWrite(); await new Promise((r) => setImmediate(r));   // ready resolves → startCompletion shows blue (LOCAL only)
flushTimers();   // COMPLETING_MS beat — a DELIVERY writes NOTHING here (no 'completed'); green queued
assert.deepEqual(calls, [{ id: 'PZX-DEL', status: 'ready' }], 'DELIVERY writes NO completed — the driver owns delivered (byte-unchanged)');
flushTimers();   // green → bump (local)
assert.equal(getEl('count-completed').textContent, 1, 'DELIVERY bumps locally after the beat (unchanged), with NO completed write');
ok('(c) DELIVERY listo → ready + LOCAL beat (no completed write) → bump; pickup split does NOT leak into delivery');

// restore a PZX-1-only snapshot (drop PZX-DEL) for the recall/toggle/error cases below. PZX-1 is in
// completedSet from (b) → renders as completed until recalled.
XPD._ordersCb({ 'PZX-1': { ...ORDER, status: 'ready' } });

// ── recall → LOCAL un-bump, ZERO status write (never reverts /orders.status) ──
calls.length = 0;
window.recall('PZX-1');
await new Promise((r) => setImmediate(r));
assert.equal(calls.filter(c => c.status !== undefined).length, 0, 'recall performs NO setOrderStatus');
assert.ok(calls.some(c => c.fn === 'removeCancelAck' && c.id === 'PZX-1'), 'recall clears the server cancel-ack (symmetric un-archive) — not a /orders write');
assert.equal(getEl('count-open').textContent, 1, 'recall returns the ticket to Open (local)');
assert.equal(getEl('count-completed').textContent, 0, 'no longer completed');
ok('recall → local un-bump + removeCancelAck, ZERO status write (never reverts ready)');

// ── toggleItem + prioritize → LOCAL only, ZERO status write ──
calls.length = 0;
window.toggleItem('PZX-1', 0);
window.prioritize('PZX-1');
await new Promise((r) => setImmediate(r));
assert.equal(calls.length, 0, 'toggleItem + prioritize perform NO setOrderStatus');
ok('toggleItem + prioritize → LOCAL only, ZERO status write');

// ── error path: a rejected listo write must NOT bump to Completed ──
XPD._ordersCb({ 'PZX-1': { ...ORDER, status: 'preparing' } });   // back to prep so listo issues a real 'ready' write
calls.length = 0;
window.listo('PZX-1');
await new Promise((r) => setImmediate(r));
rejectWrite(); await new Promise((r) => setImmediate(r));
assert.equal(getEl('count-completed').textContent, 0, 'failed write NEVER commits the Completed bump');
assert.equal(getEl('count-open').textContent, 1, 'ticket stays in Open after a failed write');
ok('failed listo write → NO Completed bump, ticket stays Open (error path, no divergence)');

// ══ V-6 (advisor 11-27): cancelled is terminal in the RULES — a kitchen tap racing a cancel is now REJECTED (it used to un-cancel).
// The card shows the cancellation, never a «No se pudo guardar · Reintentar» strip (a retry would be refused again), no spinner, no loop.
{
  XPD._ordersCb({ 'PZX-CX': { order_id: 'PZX-CX', status: 'new', customer_name: 'Beto', items_text: '1x Hawaiana', created_at: Date.now(), order_type: 'pickup' } });
  calls.length = 0;
  window.empezar('PZX-CX'); await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, [{ id: 'PZX-CX', status: 'preparing' }], 'premise: the tap issued the write');
  XPD._ordersCb({ 'PZX-CX': { order_id: 'PZX-CX', status: 'cancelled', customer_name: 'Beto', items_text: '1x Hawaiana', created_at: Date.now(), order_type: 'pickup' } });   // the cancel lands
  rejectWrite(); await new Promise((r) => setImmediate(r));   // the rules refuse the racing write (PERMISSION_DENIED)
  const g = getEl('ticket-grid').innerHTML;
  assert.ok(g.includes('Cancelado — no preparar'), '🔴 V6-KDS-CANCEL-RACE: the card shows the cancellation');
  assert.ok(!g.includes(`retryWrite('PZX-CX')`), '🔴 V6-KDS-CANCEL-RACE: no retry strip on a cancelled card (a retry would be refused again)');
  assert.equal(calls.length, 1, '🔴 V6-KDS-CANCEL-RACE: no automatic retry');
  ok('V6-KDS-CANCEL-RACE: a tap rejected because the order was cancelled → the cancellation shows, no retry strip, no loop');
}


// ══ ★1 header-tap interaction surface — the card HEADER is the tap target (buttons removed) ══
// The reskin replaced the chunky Empezar/Completar buttons with a header tap. Prove the new surface
// (window.headerTap) routes through the SAME confirmed-write helper: advance ONLY after the write
// resolves, a rejected write doesn't advance, and the per-item ring stays progress-only (zero writes).
const tick = () => new Promise((r) => setImmediate(r));

// header-tap on a NUEVO ticket → Empezar (setOrderStatus 'preparing')
const N = { order_id: 'PZX-2', status: 'new', customer_name: 'Beto', items_text: '1x Diávola', created_at: Date.now(), order_type: 'pickup' };
XPD._ordersCb({ 'PZX-2': N });
calls.length = 0;
window.headerTap('PZX-2');
await tick();
assert.deepEqual(calls, [{ id: 'PZX-2', status: 'preparing' }], 'headerTap on NUEVO → setOrderStatus(preparing), single write');
resolveWrite(); await tick();
ok('headerTap on the NUEVO header → Empezar via the confirmed-write helper');

// header-tap on an EN-PREPARACIÓN pickup → Listo (writes 'ready' ONLY, stays on board), then Entregado → completed
const P = { order_id: 'PZX-3', status: 'preparing', customer_name: 'Cata', items_text: '1x Margherita', created_at: Date.now(), order_type: 'pickup' };
XPD._ordersCb({ 'PZX-3': P });
calls.length = 0;
window.headerTap('PZX-3');
await tick();
assert.deepEqual(calls, [{ id: 'PZX-3', status: 'ready' }], 'headerTap on PREP pickup → Listo → setOrderStatus(ready), single write');
assert.equal(getEl('count-completed').textContent, 0, 'header-tap does NOT bump to Completed until the ready write RESOLVES');
resolveWrite(); await tick();
XPD._ordersCb({ 'PZX-3': { ...P, status: 'ready' } });   // server echoes ready → op 'listo'
flush2();   // no deferred completion beat for a pickup Listo
assert.deepEqual(calls, [{ id: 'PZX-3', status: 'ready' }], 'PICKUP Listo writes NO completed — stays "esperando recogida", NO earn');
assert.equal(getEl('count-completed').textContent, 0, 'not bumped at Listo — waits for Entregado');
// Entregado on the ready pickup → the ONE completed write → bump
calls.length = 0;
window.entregado('PZX-3');
await tick();
flushTimers();   // blue beat → completed write fires
assert.deepEqual(calls, [{ id: 'PZX-3', status: 'completed' }], 'Entregado writes status:completed EXACTLY ONCE (earn once)');
resolveWrite(); await tick();
flushTimers();   // green → bump
assert.equal(getEl('count-completed').textContent, 1, 'bumped to Completed only AFTER Entregado completes');
ok('headerTap PREP pickup → Listo (ready, stays); Entregado → completed once → bump (split)');

// header-tap with a REJECTED write → the ticket must NOT advance (no divergence)
const R = { order_id: 'PZX-4', status: 'preparing', customer_name: 'Dani', items_text: '1x Pepperoni', created_at: Date.now(), order_type: 'pickup' };
XPD._ordersCb({ 'PZX-3': P, 'PZX-4': R });      // PZX-3 stays completed; PZX-4 is a fresh Open prep ticket
calls.length = 0;
window.headerTap('PZX-4');
await tick();
assert.deepEqual(calls, [{ id: 'PZX-4', status: 'ready' }], 'headerTap issues the ready write');
rejectWrite(); await tick();
assert.equal(getEl('count-completed').textContent, 1, 'a REJECTED header-tap write NEVER bumps to Completed (still just PZX-3)');
assert.equal(getEl('count-open').textContent, 1, 'PZX-4 stays Open after the rejected header-tap write');
ok('headerTap with a rejected write → does NOT advance (confirmed-write, no divergence)');

// per-item check via the ring surface → LOCAL only, ZERO writes (ring is progress-only, never auto-ready)
calls.length = 0;
window.toggleItem('PZX-4', 0);
await tick();
assert.equal(calls.length, 0, 'per-item check performs NO setOrderStatus (ring progress-only; never auto-fires ready)');
ok('per-item ring check → ZERO status write (progress-only, explicit completion preserved)');

// ══ 2b hold-to-complete — the hold GATE decides fire (≥700ms) vs cancel (<700ms) ══
// The Completar CTA is a press-and-hold: pointerdown arms a 700ms timer that fires the SAME
// commitStatusWrite('listo') EXACTLY once; a release/leave/cancel before 700ms disarms it (token guard) so
// the timer callback no-ops → ZERO writes. The ring sweep itself is CSS/on-device; here we drive the
// timer-gated fire-vs-cancel decision via the controllable timer + the exposed hold API.
const HP = { order_id: 'PZX-HOLD', status: 'preparing', customer_name: 'Hold', items_text: '1x Margherita', created_at: Date.now(), order_type: 'pickup' };

// (a) a hold RELEASED before the threshold writes NOTHING (cancelled hold → 0 setOrderStatus)
XPD._ordersCb({ 'PZX-HOLD': HP });
calls.length = 0;
window.__holdBegin('PZX-HOLD');    // pointerdown → arms the 700ms timer
window.__holdCancel('PZX-HOLD');   // released before 700ms → disarm
flushTimers();                      // the armed timer callback runs, sees it's disarmed → no-op
await tick();
assert.equal(calls.length, 0, 'a hold released before 700ms writes NOTHING (below-threshold hold → 0 setOrderStatus)');
ok('2b hold gate: below-threshold hold (released early) → ZERO status write');

// (b) a COMPLETED hold on a PREP pickup fires EXACTLY one 'ready' write (Listo) — stays on the board, NO earn
XPD._ordersCb({ 'PZX-HOLD': HP });   // re-open (still preparing)
calls.length = 0;
window.__holdBegin('PZX-HOLD');      // pointerdown → arms the timer
flushTimers();                        // reach 700ms → the timer fires holdFire → (prep) listo → commitStatusWrite('listo')
await tick();
assert.deepEqual(calls, [{ id: 'PZX-HOLD', status: 'ready' }], 'a completed hold on a PREP pickup fires EXACTLY one setOrderStatus(ready) — Listo');
resolveWrite(); await tick();
XPD._ordersCb({ 'PZX-HOLD': { ...HP, status: 'ready' } });   // server echoes ready → op 'listo'
flush2();
assert.deepEqual(calls, [{ id: 'PZX-HOLD', status: 'ready' }], 'held PICKUP Listo writes NO completed — stays on board, NO earn');
assert.equal(getEl('count-completed').textContent, 0, 'held PICKUP Listo does NOT bump');

// (c) a COMPLETED hold on the READY pickup → holdFire routes to ENTREGADO → the ONE completed write → bump.
// (flushTimers is greedy — the 700ms hold timer fires holdFire→entregado→startCompletion, which queues the
//  blue-beat timer that the SAME flush then drains → the completed write; the beat is verified separately above.)
calls.length = 0;
window.__holdBegin('PZX-HOLD');      // pointerdown on the "Entregado" CTA → arms the timer
flushTimers();                        // 700ms → holdFire → (ready pickup) entregado → startCompletion → beat → completed write
await tick();
assert.deepEqual(calls, [{ id: 'PZX-HOLD', status: 'completed' }], 'the held Entregado writes status:completed EXACTLY ONCE (earn once) — the hold routes to entregado for a ready pickup');
resolveWrite(); await tick(); flushTimers();   // completed resolves → green → bump
assert.equal(getEl('count-completed').textContent, 1, 'after resolve + beat, the held Entregado bumps to Completados');
ok('2b hold gate: held Listo → ready (stays); held Entregado (ready pickup) → completed once → bump (split routing via holdFire)');

// ══ headerState golden — TIME-BASED aging on EVERY card (aging-warn restored; prep = light blue) ══
// Drive orders of known age through the real render and read data-s off the rendered card. Precedence:
// aging-late(15m+) > aging-warn(8–15m) > prep(<8m, light blue) > nuevo(<8m, gray) — so aging escalates
// by TIME and aging-warn/late WIN over the prep tint.
const AGE = (m) => Date.now() - m * 60000;
XPD._ordersCb({
  'PZX-PREP': { order_id: 'PZX-PREP', status: 'preparing', customer_name: 'Fresh Prep', items_text: '1x Margherita', created_at: AGE(2) },
  'PZX-WARN': { order_id: 'PZX-WARN', status: 'preparing', customer_name: 'Warn Prep',  items_text: '1x Margherita', created_at: AGE(10) },
  'PZX-LATE': { order_id: 'PZX-LATE', status: 'preparing', customer_name: 'Late Prep',  items_text: '1x Margherita', created_at: AGE(20) },
  'PZX-NEW':  { order_id: 'PZX-NEW',  status: 'new',        customer_name: 'Fresh New',  items_text: '1x Margherita', created_at: AGE(2) },
});
const gridHtml = getEl('ticket-grid').innerHTML;
const dataS = (id) => (gridHtml.match(new RegExp(`data-s="([^"]+)" id="card-${id}"`)) || [, '(none)'])[1];
assert.equal(dataS('PZX-PREP'), 'prep',  'a freshly-started order (<8m) → prep (light blue)');
assert.equal(dataS('PZX-NEW'),  'nuevo', 'a fresh new order (<8m) → nuevo (gray)');
assert.equal(dataS('PZX-WARN'), 'warn',  'an 8–15m preparing order → warn (amber) — aging-warn RESTORED + beats prep');
assert.equal(dataS('PZX-LATE'), 'late',  'a 15m+ preparing order → late (red) — beats prep');
ok('headerState: time-based aging on every card — fresh-prep=prep, 8–15m=warn, 15m+=late, warn/late beat prep');

// ══ "Recuperar Ticket" gating (fix #2a) — ONLY on a locally-bumped card, NOT a server-delivered one ══
// A locally-bumped card (this session's completedSet member) shows the recall button; a server-delivered
// order (estado Archivado, not a local bump) does NOT — recall is local-only and would be a no-op there.
const REC = { order_id: 'PZX-REC', status: 'preparing', customer_name: 'Local Bump', items_text: '1x Margherita', created_at: Date.now(), order_type: 'pickup' };
XPD._ordersCb({ 'PZX-REC': REC });
calls.length = 0;
window.listo('PZX-REC'); await tick(); resolveWrite(); await tick();                 // Listo → 'ready' written (stays)
XPD._ordersCb({ 'PZX-REC': { ...REC, status: 'ready' } });                            // echo ready → op 'listo'
window.entregado('PZX-REC'); await tick(); flushTimers(); resolveWrite(); await tick(); flushTimers();   // Entregado → 'completed' → bump PZX-REC locally
XPD._ordersCb({
  'PZX-REC': { order_id: 'PZX-REC', status: 'preparing', customer_name: 'Local Bump', items_text: '1x Margherita', created_at: Date.now(), order_type: 'pickup' },
  'PZX-DEL': { order_id: 'PZX-DEL', status: 'delivered', customer_name: 'Server Delivered', items_text: '1x Pepperoni', created_at: Date.now(), order_type: 'pickup' },
});
window.setTab('completed'); await tick();
const compHtml = getEl('ticket-grid').innerHTML;
assert.ok(compHtml.includes(`recall('PZX-REC')`) && compHtml.includes('recall-btn'), 'locally-bumped card → "Recuperar Ticket" shown');
assert.ok(!compHtml.includes(`recall('PZX-DEL')`), 'server-delivered card → NO "Recuperar Ticket" button (recall would be a no-op)');
calls.length = 0;
window.recall('PZX-DEL'); await tick();
assert.equal(calls.filter(c => c.status !== undefined).length, 0, 'recall on a server-delivered non-member performs NO status write (local no-op, never reverts status)');
ok('Recuperar Ticket gated to locally-bumped cards; server-delivered → no button + recall is a local no-op');

// ══ Tile-Fill chevron expander — FULL render (measure-based; no count-slice); toggle writes NO status ══
// NOTE: the OVERFLOW measure (fade/chevron reveal) is layout-behavioral (scrollHeight/clientHeight are 0
// under this DOM shim), so it's verified on-device; here we assert the invariants that DON'T need layout:
// all items always render (no truncation), the chevron is a distinct toggleExpand control, and expanding
// releases the cap (.expanded) — all with ZERO status writes.
window.setTab('open'); await tick();
window.setLayoutMode('fill'); await tick();
XPD._ordersCb({ 'PZX-BIG': { order_id: 'PZX-BIG', status: 'new', customer_name: 'Big Order', items_text: '1x A | 1x B | 1x C | 1x D | 1x E', created_at: Date.now(), order_type: 'pickup' } });
const countItems = () => (getEl('ticket-grid').innerHTML.match(/class="card-item"/g) || []).length;
const collapsedHtml = getEl('ticket-grid').innerHTML;
assert.equal(countItems(), 5, 'Tile Fill renders ALL 5 items (no count-slice) — full renderItems string');
assert.ok(collapsedHtml.includes(`toggleExpand(event,'PZX-BIG')`) && collapsedHtml.includes('class="more'), 'collapsed → a subtle .more chevron with its OWN toggleExpand onclick (distinct control)');
assert.ok(collapsedHtml.includes('#i-chevd'), 'collapsed chevron points DOWN (#i-chevd)');
calls.length = 0;
window.toggleExpand({ stopPropagation() {}, preventDefault() {} }, 'PZX-BIG');
await tick();
const expandedHtml = getEl('ticket-grid').innerHTML;
assert.equal(countItems(), 5, 'expanded → still all 5 items');
assert.ok(/class="tk[^"]*\bexpanded\b/.test(expandedHtml), 'expanding releases the cap (card gets .expanded)');
assert.ok(expandedHtml.includes('#i-chevu') && expandedHtml.includes('Ver menos'), 'expanded chevron points UP (#i-chevu, "Ver menos")');
assert.equal(calls.length, 0, 'the expander performs NO setOrderStatus (never a status write)');
window.toggleExpand({ stopPropagation() {}, preventDefault() {} }, 'PZX-BIG'); await tick();   // collapse back
window.setLayoutMode('flex'); await tick();
assert.equal(countItems(), 5, 'Flex Rail shows all items (unchanged)');
assert.ok(!getEl('ticket-grid').innerHTML.includes('class="more'), 'Flex Rail → no chevron');
ok('Tile-Fill chevron: full render + distinct toggleExpand control + .expanded release; ZERO status write');

// ══ #2 — ownership-skip (setOrderStatus → false) does NOT commit local state (no false-success bump) ══
window.setTab('open'); await tick();
XPD._ordersCb({ 'PZX-SKIP': { order_id: 'PZX-SKIP', status: 'preparing', customer_name: 'Not Ours', items_text: '1x Margherita', created_at: Date.now(), order_type: 'pickup' } });
const openBefore = getEl('count-open').textContent, compBefore = getEl('count-completed').textContent;
calls.length = 0;
window.listo('PZX-SKIP');
await tick();
assert.deepEqual(calls, [{ id: 'PZX-SKIP', status: 'ready' }], 'the write is attempted');
resolveSkip();   // server returns false (ownership-skip) — NOT written
await tick();
assert.equal(getEl('count-completed').textContent, compBefore, 'a false (ownership-skip) write does NOT bump to Completados');
assert.equal(getEl('count-open').textContent, openBefore, 'the card stays in the Open pool (frozen at `from`, no divergence)');
assert.ok(getEl('ticket-grid').innerHTML.includes(`dismissWrite('PZX-SKIP')`), 'shows a dismissable ownership-skip notice (no retry-loop write)');
ok('#2 ownership-skip (false) → NO local commit / NO bump; frozen with a dismissable notice');

// ══ #9 + PICKUP-SPLIT — listo() on an already-ready order NEVER earns a pickup ══
// (a) an already-ready PICKUP → listo() is a NO-OP (a stray "Listo" on a ready pickup writes NOTHING and
//     never publishes 'completed' → no earn); Entregado is the separate earn action.
XPD._ordersCb({ 'PZX-RDY': { order_id: 'PZX-RDY', status: 'ready', customer_name: 'Already Ready', items_text: '1x Margherita', created_at: Date.now(), order_type: 'pickup' } });
calls.length = 0;
window.listo('PZX-RDY');   // op 'listo' + pickup → NO-OP (never a 'completed' write)
await tick(); flush2();
assert.deepEqual(calls, [], '#9 listo() on a ready PICKUP writes NOTHING — no ready re-write, and NEVER a completed write (no earn)');
assert.equal(getEl('count-completed').textContent, 0, 'a ready pickup is NOT bumped by listo() — only Entregado bumps it');
// Entregado on the ready pickup → the ONE completed write → bump.
calls.length = 0;
window.entregado('PZX-RDY'); await tick(); flushTimers();
assert.deepEqual(calls, [{ id: 'PZX-RDY', status: 'completed' }], '#9 Entregado on the ready pickup writes status:completed ONCE (earn once)');
resolveWrite(); await tick(); flushTimers();
assert.equal(getEl('count-completed').textContent, 1, 'bumps to Completados after Entregado completes');
ok('#9 already-ready PICKUP: listo() is a no-op (never earns); Entregado writes completed once → bump');

// (b) an already-ready DELIVERY → the #9 skip still applies: listo() → LOCAL completion beat (NO 'completed'
//     write; driver owns 'delivered') → bump. UNCHANGED.
XPD._ordersCb({ 'PZX-RDD': { order_id: 'PZX-RDD', status: 'ready', customer_name: 'Ready Delivery', items_text: '1x Margherita', created_at: Date.now(), order_type: 'delivery' } });
calls.length = 0;
window.listo('PZX-RDD');   // op 'listo' + delivery → #9: straight to the LOCAL beat (no ready re-write, no completed write)
await tick(); flushTimers(); flushTimers();
assert.deepEqual(calls, [], '#9 already-ready DELIVERY → NO status write at all (local beat only; driver owns delivered)');
assert.equal(getEl('count-completed').textContent >= 1, true, 'the ready delivery bumps LOCALLY via the beat (unchanged), with zero writes');
ok('#9 already-ready DELIVERY: listo() → local beat only, ZERO writes → bump (unchanged)');

// ══ FIX 2 — Archivar shows ONLY in the Abiertos tab; a cancelled card in Completados has no Archivar ══
window.setLayoutMode('flex'); await tick();
XPD._ordersCb({ 'PZX-CX': { order_id: 'PZX-CX', status: 'cancelled', customer_name: 'Kevin', items_text: '1x Carnívora', created_at: Date.now(), order_type: 'delivery' } });
window.setTab('open'); await tick();
assert.ok(getEl('ticket-grid').innerHTML.includes(`archiveCancel('PZX-CX')`), 'Abiertos: a cancelled card shows the Archivar button');
window.archiveCancel('PZX-CX');   // local bump → moves to Completados (op completed, estado still Cancelado)
await tick();
window.setTab('completed'); await tick();
const compHtml2 = getEl('ticket-grid').innerHTML;
assert.ok(!compHtml2.includes(`archiveCancel('PZX-CX')`), 'Completados: the cancelled+archived card has NO Archivar button');
assert.ok(compHtml2.includes(`recall('PZX-CX')`), 'Completados: it shows Recuperar Ticket (recall) instead');
ok('FIX 2 Archivar gated to Abiertos; Completados cancelled card → Recuperar only (no Archivar, nothing clips)');

// ══ Phase B — horizontal 1/2 Rails: mode wiring (accept + persist r1/r2) + render-skips-pagination ══
// The rail LAYOUT itself (grid-auto-flow/column, viewport÷N heights, scroll-inside) is BEHAVIORAL CSS —
// scrollHeight/clientHeight are 0 under this DOM shim, so it's verified on-device/headless. Here we assert
// the two invariants that DON'T need real layout: the mode string round-trips, and rail mode mounts the
// FULL ordered pool (no PAGE_SIZE=12 slice) while the pager modes still paginate.
const railStore = globalThis.localStorage;
window.setLayoutMode('r2'); await tick();
assert.equal(railStore.getItem('xpizza_kds_layout'), 'r2', 'setLayoutMode("r2") persists to localStorage xpizza_kds_layout');
window.setLayoutMode('r1'); await tick();
assert.equal(railStore.getItem('xpizza_kds_layout'), 'r1', 'r1 accepted + persisted');
window.setLayoutMode('r3'); await tick();
assert.equal(railStore.getItem('xpizza_kds_layout'), 'flex', 'r3 removed (3 Rails dropped) → falls back to flex');
window.setLayoutMode('bogus'); await tick();
assert.equal(railStore.getItem('xpizza_kds_layout'), 'flex', 'an unknown mode falls back to flex (accept-list guard)');
ok('Phase B mode wiring: setLayoutMode accepts + persists r1/r2; rejects r3/unknown → flex');

// Feed a fresh pool of 15 OPEN tickets (> PAGE_SIZE=12) and count mounted cards per mode.
const bigPool = {};
for (let i = 1; i <= 15; i++) bigPool['PZR-' + i] = { order_id: 'PZR-' + i, status: 'new', customer_name: 'R' + i, items_text: '1x Margarita', created_at: Date.now() - i * 1000, order_type: 'pickup' };
XPD._ordersCb(bigPool);
window.setTab('open'); await tick();
const cardCount = () => (getEl('ticket-grid').innerHTML.match(/id="card-PZR-/g) || []).length;
calls.length = 0;   // isolate the layout-switch write-count from the prior completion block's 'completed' write
window.setLayoutMode('flex'); await tick();
assert.equal(cardCount(), 12, 'Flex Rail (pager mode) paginates to PAGE_SIZE=12 — UNCHANGED');
window.setLayoutMode('r2'); await tick();
assert.equal(cardCount(), 15, 'rail mode mounts the FULL 15-ticket pool (no PAGE_SIZE slice)');
window.setLayoutMode('r1'); await tick();
assert.equal(cardCount(), 15, 'r1 also mounts the full pool');
assert.equal(calls.length, 0, 'switching layout modes performs ZERO setOrderStatus (presentational only)');
window.setLayoutMode('flex'); await tick();   // restore
ok('Phase B render path: rail mounts the FULL pool (no pagination); pager modes still slice to PAGE_SIZE');

// ══════════ KDS Phase 2b — Disponibilidad panel (item "86") behavioral smoke ══════════
// The panel is the KDS's SECOND write surface. Prove: category-grouped render from the manifest; the
// unpublished-menu calm placeholder; a toggle emits the ONE atomic setItemAvailability write (host-derived
// rid + the audit uid) and ZERO setOrderStatus (a DIFFERENT helper — the order-status contract is untouched);
// optimistic UI; revert-on-failure with a calm notice. startAvailPanel already ran in onAuth (uid 'u1').
const K = (raw) => globalThis.availKey(raw);
assert.equal(typeof XPD._manifestCb, 'function', 'startAvailPanel subscribed to the manifest');
assert.equal(typeof XPD._flagsCb, 'function', 'startAvailPanel subscribed to the flags');
assert.equal(XPD._manifestRid, 'x_pizza', 'panel subscribes with the host-derived rid (host-agnostic)');

// unpublished menu → a calm placeholder, NOT an error
XPD._manifestCb(null); await tick();
assert.ok(getEl('avail-panel').innerHTML.includes('Menú no publicado'), 'unpublished manifest → calm "Menú no publicado" placeholder');
ok('2b panel: unpublished manifest → calm placeholder (no error)');

// publish a manifest + one 86'd flag → grouped render, off-row struck through
XPD._manifestCb([
  { key: 'Margherita', label: 'Margherita', category: 'individual' },
  { key: 'Pepperoni',  label: 'Pepperoni',  category: 'individual' },
  { key: 'Carnivora NY', label: 'Carnivora NY', category: 'ny' },
]);
XPD._flagsCb({ [K('Pepperoni')]: { available: false, updated_at: 1 } });
await tick();
let ph = getEl('avail-panel').innerHTML;
assert.ok(ph.includes('<div class="cat">Individual</div>') && ph.includes('<div class="cat">Ny</div>'), 'items grouped by category with prettified headers');
assert.ok(/<div class="avrow off[^"]*" data-key="Pepperoni">[\s\S]*?<span class="sw off">/.test(ph), 'the 86\'d item (Pepperoni) → .avrow.off + .sw.off (struck through)');
assert.ok(/<div class="avrow" data-key="Margherita">[\s\S]*?<span class="sw">/.test(ph), 'an available item (Margherita) → plain .avrow + .sw (toggle ON)');
ok('2b panel: category-grouped render; absent flag ⇒ ON, explicit false ⇒ OFF (struck)');

// feed a live ticket so we can prove the board is untouched by a toggle
XPD._ordersCb({ 'PZX-AV': { order_id: 'PZX-AV', status: 'new', customer_name: 'Zoe', items_text: '1x Margherita', created_at: Date.now(), order_type: 'pickup' } });
const openWas = getEl('count-open').textContent;

// toggle an ON item → setItemAvailability(rid, rawKey, false, uid) — ONE atomic write, ZERO setOrderStatus
availCalls.length = 0; calls.length = 0;
window.toggleAvail('Margherita');
await tick();
assert.deepEqual(availCalls, [{ rid: 'x_pizza', rawKey: 'Margherita', available: false, uid: 'u1' }], 'toggle ON→OFF emits ONE setItemAvailability(rid, key, false, uid) — host-derived rid + audit uid');
assert.equal(calls.length, 0, 'a toggle performs ZERO setOrderStatus (availability is a DIFFERENT helper; the order-status contract is untouched)');
assert.equal(getEl('count-open').textContent, openWas, 'the ticket board is unaffected by a toggle (separate DOM subtree)');
// optimistic: the row flips to OFF immediately, before the write resolves
assert.ok(/<div class="avrow off[^"]*" data-key="Margherita">/.test(getEl('avail-panel').innerHTML), 'optimistic UI — Margherita shows OFF before the write resolves');
resolveAvail(); await tick();
assert.ok(/<div class="avrow off[^"]*" data-key="Margherita">/.test(getEl('avail-panel').innerHTML), 'after a resolved write the optimistic OFF stays (flags sub reconciles canonically)');
ok('2b panel: toggle → ONE atomic setItemAvailability + ZERO setOrderStatus; optimistic flip holds on success');

// toggle a currently-OFF item → available:true, then REJECT → revert + a calm notice
availCalls.length = 0; calls.length = 0;
window.toggleAvail('Pepperoni');
await tick();
assert.deepEqual(availCalls, [{ rid: 'x_pizza', rawKey: 'Pepperoni', available: true, uid: 'u1' }], 'toggle OFF→ON emits setItemAvailability(..., true, uid)');
assert.ok(!/<div class="avrow off[^"]*" data-key="Pepperoni">/.test(getEl('avail-panel').innerHTML) && /data-key="Pepperoni"/.test(getEl('avail-panel').innerHTML), 'optimistic — Pepperoni flips ON (no longer struck) before the write resolves');
rejectAvail(); await tick();
assert.ok(/<div class="avrow off[^"]*" data-key="Pepperoni">/.test(getEl('avail-panel').innerHTML), 'a REJECTED write REVERTS Pepperoni back to OFF (no divergence)');
assert.equal(getEl('avail-note').hidden, false, 'a denied write shows the calm "Sin permiso" notice');
assert.equal(calls.length, 0, 'still ZERO setOrderStatus across the failed toggle');
ok('2b panel: write denial → optimistic REVERT + calm notice; never a status write, never a crash');

// ══ DELIVERY completion stays LOCAL — the completion beat writes NO status (the driver owns 'delivered') ══
// The other half of the pickup-completion contract: startCompletion publishes status='completed' ONLY for a
// PICKUP. A DELIVERY order (order_type !== 'pickup') skips that write entirely and runs a purely LOCAL
// blue→green→bump beat — so the ready write is the ONLY setOrderStatus, and the bump follows the local beat.
window.setLayoutMode('flex'); await tick();
window.setTab('open'); await tick();
XPD._ordersCb({ 'PZX-DLV': { order_id: 'PZX-DLV', status: 'preparing', customer_name: 'Delivery Dora', items_text: '1x Margherita', created_at: Date.now(), order_type: 'delivery' } });
calls.length = 0;
const dlvCompletedBefore = Number(getEl('count-completed').textContent);
window.listo('PZX-DLV');
await tick();
assert.deepEqual(calls, [{ id: 'PZX-DLV', status: 'ready' }], 'a delivery listo writes ONLY status:ready');
resolveWrite(); await tick();   // ready resolves → startCompletion runs, but for a DELIVERY it skips the completed write
assert.equal(calls.length, 1, 'DELIVERY completion writes NO extra status:completed (the driver owns the terminal delivered)');
assert.equal(getEl('count-completed').textContent, dlvCompletedBefore, 'not bumped yet — the beat is purely local, awaiting the timers');
flushTimers();   // purely-local blue→green→bump
assert.equal(Number(getEl('count-completed').textContent), dlvCompletedBefore + 1, 'the delivery bump happens after the LOCAL beat only (no completed write)');
assert.equal(calls.length, 1, 'still exactly ONE write (ready) across the whole delivery completion');
ok('DELIVERY completion → purely local blue→green→bump beat, ZERO extra status write (only pickups publish completed)');

// ══ Recall during the ENTREGADO beat abandons → NO completed write (invariant #3, now on the Entregado path) ══
// The deferred 'completed' write (issued by startCompletion for the Entregado of a ready pickup) is guarded by
// the recall check. If the kitchen recalls DURING the blue "Completando" beat, the blue-beat timer must see
// completionSeq cleared and issue NO status:completed write at all — no earn on an abandoned handover.
{
  const RCB = { order_id: 'PZX-RCB', status: 'preparing', customer_name: 'Recall Beat', items_text: '1x Margherita', created_at: Date.now(), order_type: 'pickup' };
  XPD._ordersCb({ 'PZX-RCB': RCB });
  const compBeforeRCB = Number(getEl('count-completed').textContent);
  window.listo('PZX-RCB'); await tick(); resolveWrite(); await tick();   // Listo → ready
  XPD._ordersCb({ 'PZX-RCB': { ...RCB, status: 'ready' } });              // echo ready → op 'listo'
  calls.length = 0;
  window.entregado('PZX-RCB'); await tick();   // Entregado → startCompletion → blue beat (completed write DEFERRED)
  assert.deepEqual(calls, [], 'Entregado shows the blue beat; the completed write is deferred');
  window.recall('PZX-RCB'); await tick();      // RECALL mid-beat → clears completionSeq before the timer fires
  flushTimers();   // blue-beat timer runs → recall-guard sees completionSeq cleared → issues NO write
  assert.equal(calls.filter(c => c.status !== undefined).length, 0, 'a recall during the Entregado pre-write delay issues NO status:completed write (invariant #3)');
  assert.equal(Number(getEl('count-completed').textContent), compBeforeRCB, 'the recalled ticket is NOT bumped to Completados (no phantom complete)');
  ok('recall during the Entregado beat abandons the completion — ZERO completed write (invariant #3)');
}

// ══ Fail-closed — the ENTREGADO 'completed' write that ownership-skips (false) does NOT bump (invariant #1) ══
// After the blue beat, if the Entregado 'completed' write returns !== true (ownership-skip), fail closed —
// clear completionSeq, surface the skip strip, keep the card in Open, NEVER bump (no earn on a failed write).
{
  const FC = { order_id: 'PZX-FC', status: 'preparing', customer_name: 'Fail Closed', items_text: '1x Margherita', created_at: Date.now(), order_type: 'pickup' };
  XPD._ordersCb({ 'PZX-FC': FC });
  const compBeforeFC = Number(getEl('count-completed').textContent);
  window.listo('PZX-FC'); await tick(); resolveWrite(); await tick();   // Listo → ready
  XPD._ordersCb({ 'PZX-FC': { ...FC, status: 'ready' } });              // echo ready → op 'listo'
  calls.length = 0;
  window.entregado('PZX-FC'); await tick();
  flushTimers();   // blue-beat timer → issues the deferred completed write
  assert.deepEqual(calls, [{ id: 'PZX-FC', status: 'completed' }], 'Entregado issues the deferred completed write after the beat');
  resolveSkip(); await tick();   // the completed write returns FALSE (ownership-skip)
  assert.equal(Number(getEl('count-completed').textContent), compBeforeFC, 'a false (ownership-skip) completed write does NOT bump (fail-closed) → no earn');
  assert.ok(getEl('ticket-grid').innerHTML.includes('card-PZX-FC'), 'the card stays rendered in the Open pool');
  assert.ok(getEl('ticket-grid').innerHTML.includes(`dismissWrite('PZX-FC')`) && getEl('ticket-grid').innerHTML.includes('No se pudo completar'), 'shows the dismissable "No se pudo completar" skip strip');
  ok('fail-closed: an Entregado completed write that ownership-skips → NO bump, skip strip, card stays Open (invariant #1)');
}

// ══ KDS cancelados cross-device ack — the 2-device fix, through the REAL module wiring ══
{
  const tick = () => new Promise((r) => setImmediate(r));
  // A fresh CANCELLED order starts in OPEN (stop-cooking) until archived — today's behavior.
  const C = { order_id: 'PZX-C', status: 'cancelled', customer_name: 'Dani', items_text: '1x Napoli', created_at: Date.now(), order_type: 'delivery' };
  XPD._ordersCb({ 'PZX-C': C }); XPD._cancelAcksCb({}); await tick();
  assert.equal(getEl('count-open').textContent, 1, 'a fresh cancelled order starts in OPEN (stop-cooking)');
  assert.equal(getEl('count-completed').textContent, 0, 'not completed until archived');

  // Archivar on THIS device → writes the server ack + optimistic local move to Completados, NO /orders write.
  calls.length = 0;
  window.archiveCancel('PZX-C'); await tick();
  assert.ok(calls.some(c => c.fn === 'writeCancelAck' && c.id === 'PZX-C'), 'archiveCancel writes the server cancel-ack (cross-device truth)');
  assert.equal(calls.filter(c => c.status !== undefined).length, 0, 'archiveCancel performs NO /orders status write');
  assert.equal(getEl('count-open').textContent, 0, 'archived cancelado leaves Open');
  assert.equal(getEl('count-completed').textContent, 1, 'archived cancelado is in Completados');
  ok('archiveCancel → writeCancelAck + local move to Completados (no status write)');

  // DEVICE-B: a cancelled order archived on ANOTHER device — only the SERVER ACK arrives here (no local bump).
  //   It must classify to Completados, NOT resurface in Open (the bug being fixed).
  const D = { order_id: 'PZX-D', status: 'cancelled', customer_name: 'Eli', items_text: '1x Funghi', created_at: Date.now(), order_type: 'delivery' };
  XPD._ordersCb({ 'PZX-D': D });                                  // fresh snapshot — NO local completedSet bump for D
  XPD._cancelAcksCb({ 'PZX-D': { at: Date.now(), by: 'other-device' } });
  await tick();
  assert.equal(getEl('count-open').textContent, 0, 'device-B: a server-acked cancelado does NOT resurface in Open (the fix)');
  assert.equal(getEl('count-completed').textContent, 1, 'device-B: the server ack alone classifies it to Completados');
  ok('cancel-ack: device-B server ack alone → Completados (no local bump) — the 2-device fix');

  // device-B rendering: the acked card shows in Completados with COMPLETED treatment + a "Recuperar" button.
  // The recall button is gated `op === 'completed' && locallyBumped`, so this one assertion proves BOTH the
  // opState completed-term AND the locallyBumped cancelAck-term fire on the non-acking device (no local bump).
  window.setTab('completed'); await tick();
  const compB = getEl('ticket-grid').innerHTML;
  assert.ok(compB.includes('card-PZX-D'), 'device-B: the acked cancelado renders in the Completados tab');
  assert.ok(compB.includes(`recall('PZX-D')`) && compB.includes('recall-btn'), 'device-B: shows "Recuperar" (opState=completed + locallyBumped via the ack, no local completedSet member)');
  window.setTab('open'); await tick();
  ok('cancel-ack: device-B renders completed + "Recuperar" (opState + locallyBumped cancelAck terms fire at runtime)');

  // Recall on device B → removeCancelAck (symmetric). The local completedSet never had it; removing the ack
  //   (echoed back as an empty map) is what returns it to Open across devices.
  calls.length = 0;
  window.recall('PZX-D'); await tick();
  assert.ok(calls.some(c => c.fn === 'removeCancelAck' && c.id === 'PZX-D'), 'recall removes the server cancel-ack (symmetric un-archive)');
  assert.equal(calls.filter(c => c.status !== undefined).length, 0, 'recall performs NO /orders status write');
  XPD._cancelAcksCb({});                                          // server echo: the ack is gone
  await tick();
  assert.equal(getEl('count-open').textContent, 1, 'after the ack-removal echo, the cancelado returns to Open cross-device');
  assert.equal(getEl('count-completed').textContent, 0, 'no longer completed once the ack is cleared');
  ok('cancel-ack: recall → removeCancelAck → (echo) back to Open (symmetric cross-device round-trip)');
}

// ══ ACKING-DEVICE CONVERGENCE (codex REVISE — the dual-overlay gap) ══
// Device A archives → BOTH a local completedSet bump (optimistic) AND the server ack. When ANOTHER device
// recalls, the server ack is removed; A's subscription must RECONCILE away A's now-stale LOCAL bump so A
// converges back to Open too (not just device B). Also: the optimistic bump must survive until A's own write
// echoes, and the reconcile must PURGE localStorage so a reopen can't resurrect Completed.
{
  const tick = () => new Promise((r) => setImmediate(r));
  const X = { order_id: 'PZX-X', status: 'cancelled', customer_name: 'Fede', items_text: '1x Cuatro Quesos', created_at: Date.now(), order_type: 'delivery' };
  XPD._ordersCb({ 'PZX-X': X }); await tick();
  // A archives → optimistic local bump + writeCancelAck (pending; not yet echoed)
  calls.length = 0;
  window.archiveCancel('PZX-X'); await tick();
  assert.ok(calls.some(c => c.fn === 'writeCancelAck' && c.id === 'PZX-X'), 'A: Archivar writes the ack');
  assert.equal(getEl('count-completed').textContent, 1, 'A: optimistic move to Completados is instant (ack not yet echoed)');
  // a pre-echo render (orders refresh) must NOT wipe the optimistic bump — the pendingAcks guard
  XPD._ordersCb({ 'PZX-X': X }); await tick();
  assert.equal(getEl('count-completed').textContent, 1, 'A: a render BEFORE the echo preserves the optimistic bump (pendingAcks guard — the instant move stays instant)');
  // the echo confirms the ack → pending cleared, the bump is now ack-backed
  XPD._cancelAcksCb({ 'PZX-X': { at: Date.now(), by: 'A' } }); await tick();
  assert.equal(getEl('count-completed').textContent, 1, 'A: still archived after the echo (now ack-backed)');
  // ANOTHER device recalls → the server ack is REMOVED → A must reconcile its stale local bump → back to Open
  XPD._cancelAcksCb({}); await tick();
  assert.equal(getEl('count-open').textContent, 1, 'A CONVERGES: the stale local bump is reconciled away once the server ack is gone (the fix — not just device B)');
  assert.equal(getEl('count-completed').textContent, 0, 'A: no longer shows Completed after the cross-device recall');
  // reopen-safety: the reconcile also PURGED the bump from localStorage, so a close+reopen cannot resurrect it
  assert.ok(!JSON.parse(store['xpizza_kds_completed'] || '[]').includes('PZX-X'), 'A: the stale bump is purged from localStorage too → cannot resurrect Completed on reopen');
  ok('cancel-ack: ACKING device converges to Open on a cross-device recall + localStorage purged (dual-overlay reconcile, reopen-safe)');
}

// ══ F2 Q2 — PER-ID READINESS (codex F2q plan r1 P1-9): a locally archived cancelado whose ack listener is RE-ATTACHED and still
//    UNREAD must keep its local archive — a missing ack counts as a recall only once THAT id's absence is CONFIRMED ══
{
  const tick = () => new Promise((r) => setImmediate(r));
  const Y = { order_id: 'PZX-Y', status: 'cancelled', customer_name: 'Gabi', items_text: '1x Hawaiana', created_at: Date.now(), order_type: 'delivery' };
  XPD._ordersCb({ 'PZX-Y': Y }); await tick();
  window.archiveCancel('PZX-Y'); await tick();
  XPD._cancelAcksCb({ 'PZX-Y': { at: Date.now(), by: 'A' } }); await tick();
  assert.equal(getEl('count-completed').textContent, 1, 'premise: PZX-Y archived, ack-backed');
  XPD._ordersCb({}); await tick();                                   // PZX-Y leaves the feed → its ack listener is detached
  XPD._ackHold = true;
  XPD._ordersCb({ 'PZX-Y': Y }); await tick();                        // …and returns → a FRESH listener, still UNREAD
  assert.equal(getEl('count-completed').textContent, 1, 'UNREAD ack: the local archive is KEPT (never treated as a recall before THIS id\'s absence is confirmed)');
  assert.equal(getEl('count-open').textContent, 0, 'UNREAD ack: the cancelado does not falsely resurface in Open');
  XPD._ackRelease(); await tick();                                   // the server state arrives: the ack is still there
  assert.equal(getEl('count-completed').textContent, 1, 'after the delivery (ack present) it stays archived');
  XPD._cancelAcksCb({}); await tick();                                // a CONFIRMED absence (another device recalled)
  assert.equal(getEl('count-open').textContent, 1, 'a CONFIRMED absence for this id → the recall converges to Open');
  ok('cancel-ack (F2 Q2): an UNREAD re-attached listener never drops a local archive; only a confirmed absence for THAT id recalls');
}

console.log(`kds-smoke: OK (${n} cases)`);
