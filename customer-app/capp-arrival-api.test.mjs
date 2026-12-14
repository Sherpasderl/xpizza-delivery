// Checkout arrival window — the TRANSPORT (capp-api.js) under the dark runtime flag promiseWindow (advisor 12-13): the quotePromise read
// (2f WIRE §1a: POST { restaurant_id, mode, destination {lat,lng}|null, slot, items }; the reply = the handler's nested body, from the
// REAL-writer fixture), the token attached at placement ONLY for the quote's key (top-level promise_token, beside quote_token — §3), the
// placement reply's saved window carried on the placed outcome, and flag OFF ⇒ today's bytes (no call, no field). Light: no emulator.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const C = require('./capp-checkout.js');
const A = require('./capp-api.js');
const FX = JSON.parse(readFileSync(new URL('./fixtures/arrival/arrival.json', import.meta.url), 'utf8'));

const E = { quoteOrder: 'https://fn.test/quoteOrder', createOrder: 'https://fn.test/createOrder', chargeOnlineOrder: 'https://fn.test/chargeOnlineOrder', paymentStatus: 'https://fn.test/paymentStatus' };
const PW = 'https://fn.test/quotePromise';
const OPEN_ALL = Array.from({ length: 7 }, () => [0, 0, 23, 59]);
function memStorage() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m }; }
function server(script) {
  const calls = [];
  const fetch = async (url, init) => {
    const key = url === PW ? 'quotePromise' : Object.keys(E).find((k) => url.startsWith(E[k]));
    calls.push({ ep: key, body: init && init.body ? JSON.parse(init.body) : null });
    const q = script[key] || []; const r = q.length > 1 ? q.shift() : q[0];
    if (!r) throw new Error(`unscripted ${key}`);
    if (r === 'network') throw new TypeError('Failed to fetch');
    const res = typeof r === 'function' ? await r(calls.at(-1)) : r;
    return { status: res.status, ok: res.status >= 200 && res.status < 300, json: async () => res.json };
  };
  return { fetch, calls, of: (ep) => calls.filter((c) => c.ep === ep) };
}
let RNG = 0;
function rig({ script, flag = true, clock = { t: FX.now } } = {}) {
  const srv = server(script), storage = memStorage();
  const api = A.createApi({ config: { restaurantId: 'rid_a', orderIdPrefix: 'TA', pendingPayKey: 'ta_pending_pay', endpoints: E, hours: OPEN_ALL, ...(flag ? { promiseWindow: { endpoint: PW } } : {}) },
    fetch: srv.fetch, storage, now: () => clock.t, sleep: async () => {}, randomBytes: (k) => Uint8Array.from({ length: k }, () => (RNG++ * 7) % 256), setInterval: () => 0, clearInterval: () => {} });
  return { api, srv, clock };
}
const ITEMS = [{ id: 'margherita', name: 'Margherita', dish_id: 'd_1', qty: 1, price: 250, subtotal: 250, extras: [], extrasTotal: 0 }];
const CTX = { restaurantId: 'rid_a', items: ITEMS, itemsText: '1x Margherita (L250)', member: null };
const flowOf = (mode = 'delivery') => { const f = C.freshFlow(null); f.mode = mode; C.setPin(f, 15.5, -88, true); Object.assign(f, { details: 'Portón', name: 'Ana', phone: '99990000', pay: 'cash' }); return f; };
const Q = (k) => ({ status: 200, json: FX.quote[k].body });
const OK_CASH = (extra = {}) => ({ status: 200, json: { ok: true, order_id: 'X', tracking_token: 'tt', ...extra } });
const placeArgs = (f, sig) => ({ flow: f, ctx: CTX, sig, expectedNetCents: 31500 });

test('AW-1 flag OFF: no quotePromise call, no promise_token on the placement, no window on the outcome — today\'s bytes', async () => {
  const { api, srv } = rig({ flag: false, script: { createOrder: [OK_CASH(FX.placement.delivery_asap.body)] } });
  const f = flowOf();
  assert.equal(await api.quotePromise(f, CTX), null, '🔴 dark: no read');
  assert.equal(srv.of('quotePromise').length, 0);
  assert.equal(api.promiseFor(f, CTX, await C.cartSig(f, CTX)), undefined, 'nothing cached');
  const out = await api.place(placeArgs(f, await C.cartSig(f, CTX)));
  assert.equal(out.kind, 'placed');
  assert.equal('promise_token' in srv.of('createOrder')[0].body, false, '🔴 no field on the wire');
  assert.equal('promise' in out, false, '🔴 no window carried (the shell keeps today\'s windowOrder)');
});

test('AW-2 the quotePromise request: WIRE §1a body — delivery {lat,lng}; pickup destination null; scheduled slot; the cart items as quoteOrder sends them', async () => {
  const { api, srv } = rig({ script: { quotePromise: [Q('delivery_asap'), Q('pickup_asap'), Q('delivery_scheduled')] } });
  await api.quotePromise(flowOf('delivery'), CTX);
  await api.quotePromise(flowOf('pickup'), CTX);
  const s = flowOf('delivery'); s.time = 'schedule'; s.slot = FX.slot;
  await api.quotePromise(s, CTX);
  const [d, p, sc] = srv.of('quotePromise').map((c) => c.body);
  assert.deepEqual(d, { restaurant_id: 'rid_a', mode: 'delivery', destination: { lat: 15.5, lng: -88 }, slot: null, items: ITEMS }, '🔴 delivery');
  assert.deepEqual(p, { restaurant_id: 'rid_a', mode: 'pickup', destination: null, slot: null, items: ITEMS }, '🔴 pickup: destination null');
  assert.equal(sc.slot, FX.slot, '🔴 scheduled: the slot start (epoch ms)');
});

test('AW-3 the reply is cached for its key (cached-first); a no-time reply caches no-time; retries exhausted / offline ⇒ no-time (final, advisor 12-13)', async () => {
  const { api } = rig({ script: { quotePromise: [Q('delivery_asap'), Q('notime_prep'), 'network'] } });
  const f = flowOf(), sig = await C.cartSig(f, CTX);
  assert.equal(api.promiseFor(f, CTX, sig), undefined, 'cold before the read (the line stays empty, never «Hora por confirmar»)');
  const r = await api.quotePromise(f, CTX);
  assert.equal(r.kind, 'ok');
  assert.deepEqual(api.promiseFor(f, CTX, sig), { win: A_win(FX.quote.delivery_asap.body) }, '🔴 warm');
  await api.quotePromise(f, CTX);
  assert.deepEqual(api.promiseFor(f, CTX, sig), { win: null }, '🔴 no-time is an answer');
  const ctx2 = { ...CTX, items: [{ ...ITEMS[0], qty: 3, subtotal: 750 }] }, sig2 = await C.cartSig(f, ctx2);   // a fresh key: nothing cached
  assert.equal(api.promiseFor(f, ctx2, sig2), undefined, 'premise: cold');
  const off = await api.quotePromise(f, ctx2);
  assert.equal(off.kind, 'offline');
  assert.deepEqual(api.promiseFor(f, ctx2, sig2), { win: null }, '🔴 offline after the retries ⇒ «Hora por confirmar»');
});
function A_win(body) { return { lo: body.display_window.lo, hi: body.display_window.hi }; }

test('AW-4 a newer quotePromise wins: a superseded reply is never cached', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  let arrived; const held = new Promise((r) => { arrived = r; });   // the older request's ARRIVAL at the server (an event, never a real sleep)
  const { api, srv } = rig({ script: { quotePromise: [async () => { arrived(); await gate; return Q('notime_prep'); }, Q('delivery_asap')] } });
  const f = flowOf(), sig = await C.cartSig(f, CTX);
  // the server scripts its replies by ARRIVAL order, and each read first awaits a real SHA-256 digest whose thread-pool completion order is
  // not fixed: start the newer read only once the OLDER request is held at the server, or the newer one can take the gated reply and the
  // cell stalls (the 12-14 «3 fails» = AW-4 cancelled + the rest; reproduced by delaying one digest). Newer-wins itself is the CALL-time seq
  const first = api.quotePromise(f, CTX);
  await held;
  assert.equal(srv.of('quotePromise').length, 1, 'premise: the older request is held at the server');
  const second = await api.quotePromise(f, CTX);
  release();
  assert.equal((await first).kind, 'superseded', '🔴 the older read is dropped');
  assert.equal(second.kind, 'ok');
  assert.deepEqual(api.promiseFor(f, CTX, sig), { win: A_win(FX.quote.delivery_asap.body) }, '🔴 the newer reply stands');
});

test('AW-5 placement: promise_token attached ONLY for the quoted key (top-level, beside quote_token); a changed cart sends none', async () => {
  const { api, srv } = rig({ script: { quotePromise: [Q('delivery_asap')], createOrder: [OK_CASH(FX.placement.delivery_asap.body)] } });
  const f = flowOf(), sig = await C.cartSig(f, CTX);
  await api.quotePromise(f, CTX);
  await api.place(placeArgs(f, sig));
  assert.equal(srv.of('createOrder')[0].body.promise_token, FX.quote.delivery_asap.body.promise_token, '🔴 the snapshotted token rides the placement');
  const { api: api2, srv: srv2 } = rig({ script: { quotePromise: [Q('delivery_asap')], createOrder: [OK_CASH()] } });
  const g = flowOf(); await api2.quotePromise(g, CTX);
  const ctx2 = { ...CTX, items: [{ ...ITEMS[0], qty: 2, subtotal: 500 }] };
  await api2.place({ flow: g, ctx: ctx2, sig: await C.cartSig(g, ctx2), expectedNetCents: 31500 });
  assert.equal('promise_token' in srv2.of('createOrder')[0].body, false, '🔴 another cart ⇒ no token (the server recomputes; never a token for a different order)');
});

test('AW-6 the placed outcome carries the SAVED window from the reply (delivery / pickup / no-time); a reply without the field carries none', async () => {
  const run = async (body, mode = 'delivery') => { const { api } = rig({ script: { createOrder: [OK_CASH(body)] } }); const f = flowOf(mode); return api.place(placeArgs(f, await C.cartSig(f, CTX))); };
  const d = await run(FX.placement.delivery_asap.body);
  assert.deepEqual(d.promise, { win: FX.placement.delivery_asap.body.promised_window }, '🔴 «Pedido recibido» paints from the reply, no pop-in');
  const p = await run(FX.placement.pickup_asap.body, 'pickup');
  assert.deepEqual(p.promise, { win: FX.placement.pickup_asap.body.promised_ready_window }, '🔴 pickup');
  const n = await run(FX.placement.notime_prep.body);
  assert.deepEqual(n.promise, { win: null }, '🔴 no-time ⇒ «Hora por confirmar»');
  const legacy = await run({});
  assert.equal('promise' in legacy, false, 'no field in the reply ⇒ nothing carried (the shell reads order_tracking)');
});

// Codex #865 P2-2: the request body and its cache key come from ONE snapshot taken before any await — a slot changed while the cart
// signature hashes never files slot A's token under slot B (placement at B would carry A's commitment)
test('AW-8 (Codex #865 P2-2): the key is the SENT selection — a slot change during the hash never caches the old token under the new slot', async () => {
  const { api, srv } = rig({ script: { quotePromise: [Q('delivery_scheduled')], createOrder: [OK_CASH(FX.placement.delivery_scheduled.body)] } });
  const SA = FX.slot, SB = FX.slot + 3600e3;
  const f = flowOf(); f.time = 'schedule'; f.slot = SA;
  const pending = api.quotePromise(f, CTX);
  f.slot = SB;   // the customer picks another slot while the request is being built
  await pending;
  assert.equal(srv.of('quotePromise')[0].body.slot, SA, 'premise: slot A was asked');
  const sig = await C.cartSig(f, CTX);
  assert.equal(api.promiseFor(f, CTX, sig), undefined, '🔴 AW-8: slot B is cold (never slot A\'s window)');
  await api.place(placeArgs(f, sig));
  assert.equal('promise_token' in srv.of('createOrder')[0].body, false, '🔴 AW-8: placing at slot B carries NO token (slot A\'s would commit the wrong hour)');
  f.slot = SA;
  assert.deepEqual(api.promiseFor(f, CTX, sig), { win: A_win(FX.quote.delivery_scheduled.body) }, 'slot A holds its own window');
});

// Codex #865 P2-3: a token per selection key — delivery → pickup → delivery shows the cached delivery window AND sends its token
test('AW-9 (Codex #865 P2-3): the round trip delivery → pickup → delivery keeps each key\'s token; placement sends the delivery one', async () => {
  const { api, srv } = rig({ script: { quotePromise: [Q('delivery_asap'), Q('pickup_asap')], createOrder: [OK_CASH(FX.placement.delivery_asap.body)] } });
  const d = flowOf('delivery'), p = flowOf('pickup'), sig = await C.cartSig(d, CTX);
  await api.quotePromise(d, CTX);
  await api.quotePromise(p, CTX);   // the pickup quote is the latest
  assert.notEqual(FX.quote.pickup_asap.body.promise_token, FX.quote.delivery_asap.body.promise_token, 'premise: two tokens');
  assert.deepEqual(api.promiseFor(d, CTX, sig), { win: A_win(FX.quote.delivery_asap.body) }, 'back on delivery: the cached window (no re-ask)');
  await api.place(placeArgs(d, sig));
  assert.equal(srv.of('quotePromise').length, 2, 'no third read');
  assert.equal(srv.of('createOrder')[0].body.promise_token, FX.quote.delivery_asap.body.promise_token, '🔴 AW-9: the delivery window shown ⇒ the delivery token sent');
});

// ── the config path: runtime.promiseWindow (capp-boot) → the store config (capp-shell configFor, with the SERVED zone the window is
// formatted in) → the transport's config (capp-ui apiConfigOf). The directory entry is the committed REAL-handler fixture (s7a2).
const CappShell = require('./capp-shell.js');
const DIR = JSON.parse(readFileSync(new URL('./fixtures/s7a2/directory.json', import.meta.url), 'utf8')).scenarios.complete.body.restaurants;
const RT = { endpoints: E, intakeKey: 'k' };
test('AW-7 configFor: runtime.promiseWindow ⇒ { endpoint } + the served zone (schedule.tz_offset_min); absent ⇒ neither; apiConfigOf passes it through', () => {
  const entry = DIR.find((r) => r.schedule && Number.isFinite(r.schedule.tz_offset_min));
  assert.ok(entry, 'premise: a served entry with a zone');
  const off = CappShell.configFor(entry, RT);
  assert.equal('promiseWindow' in off, false, '🔴 dark');
  const on = CappShell.configFor(entry, { ...RT, promiseWindow: { endpoint: PW } });
  assert.deepEqual(on.promiseWindow, { endpoint: PW, tzOffsetMin: entry.schedule.tz_offset_min }, '🔴 the endpoint + the SERVED zone (never the device\'s)');
  assert.deepEqual(CappShell.configFor({ ...entry, schedule: null }, { ...RT, promiseWindow: { endpoint: PW } }).promiseWindow, { endpoint: PW, tzOffsetMin: null }, 'no served zone ⇒ null (the window then reads «Hora por confirmar», never a guessed zone)');
  for (const bad of [{ endpoint: '' }, { endpoint: 5 }, true, 'x']) assert.equal('promiseWindow' in CappShell.configFor(entry, { ...RT, promiseWindow: bad }), false, `malformed ${JSON.stringify(bad)} ⇒ dark`);
  const CappUI = require('./capp-ui.js');
  assert.deepEqual(CappUI.apiConfigOf(on).promiseWindow, on.promiseWindow, '🔴 the transport sees it');
  assert.equal('promiseWindow' in CappUI.apiConfigOf(off), false);
});
