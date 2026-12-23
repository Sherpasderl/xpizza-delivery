// S2-checkout — the SDK card placement INSIDE capp-api's placement machinery (advisor design A–D, 11-08; CONTRACT-sdk-checkout r3):
// the durable record is written BEFORE any dispatch and never holds a token / PAN / CVV (card_ref is display only; no sent_body);
// a placement whose answer is unknown is resolved by placeSdkStatus — never a new attempt; a live 'sdk' record goes to the status
// first (place() included); «Probar otra tarjeta» = the same order_id, a new attempt_id, only after a definitive decline; the cash
// switch = cancelSdkPending ⇒ safe_to_switch ⇒ createOrder with a NEW order_id and replaces_order_id. Server bodies come from the
// strict test fake (exact keys per outcome). Every call records the stored placement AT CALL TIME. Every cell across a RELOAD.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { placeResp, cancelPending, noSdkOrder, namespaceRefusal, SDK_ORDER_ID_RE } from './test/fake-sdk-checkout.mjs';
import { realSdkServer } from './test/real-sdk-server.mjs';
import { createClock } from './test-clock.mjs';
const require = createRequire(import.meta.url);
const C = require('./capp-checkout.js');
const A = require('./capp-api.js');

const E = { quoteOrder: 'https://fn.test/quoteOrder', createOrder: 'https://fn.test/createOrder', chargeOnlineOrder: 'https://fn.test/chargeOnlineOrder', paymentStatus: 'https://fn.test/paymentStatus',
  verifyCheckoutCode: 'https://fn.test/verifyCheckoutCode', placeSdkOrder: 'https://fn.test/placeSdkOrder', placeSdkStatus: 'https://fn.test/placeSdkStatus', cancelSdkPending: 'https://fn.test/cancelSdkPending', listCards: 'https://fn.test/listCards', sdkPayStatus: 'https://fn.test/sdkPayStatus' };
const OPEN_ALL = Array.from({ length: 7 }, () => [11, 0, 22, 0]);
const at = (h, m = 0) => new Date(2026, 9, 26, h, m, 0, 0).getTime();
const KEY = 'capp:rid_a:pending_place';
function memStorage() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m }; }
function server(script, storage) {
  const calls = [];
  const fetch = async (url, init) => {
    const ep = Object.keys(E).filter((k) => url.startsWith(E[k])).sort((a, b) => E[b].length - E[a].length)[0];
    calls.push({ ep, url, method: (init && init.method) || 'GET', body: init && init.body ? JSON.parse(init.body) : null, headers: (init && init.headers) || {}, placeAtCall: storage.getItem(KEY) });
    { const nr = namespaceRefusal(ep, calls[calls.length - 1].body); if (nr) return { status: nr.status, ok: false, json: async () => nr.json }; }   // the server's namespace, before the script
    const q = script[ep] || []; const r = q.length > 1 ? q.shift() : q[0];
    if (!r) throw new Error(`unscripted ${ep}`);
    if (r === 'network') throw new TypeError('Failed to fetch');
    const res = typeof r === 'function' ? await r(calls[calls.length - 1]) : r;
    return { status: res.status, ok: res.status >= 200 && res.status < 300, json: async () => res.json };
  };
  return { fetch, calls, of: (ep) => calls.filter((c) => c.ep === ep) };
}
let RNG = 0;
const ANA = { uid: 'u_ana', idToken: null, getIdToken: async () => JWT };
const JWT = (() => { const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'); return `${b({ alg: 'RS256' })}.${b({ sub: 'u_ana', user_id: 'u_ana', exp: Math.floor(at(23) / 1000) })}.sig`; })();   // the real writer's claims: a Firebase ID token names its user (sub = user_id — Codex #193's sink reads it)
function rig({ script, storage = memStorage(), member = ANA, guestCardOnly = false, rid = 'rid_a', subtle, pw = false } = {}) {
  const srv = server(script, storage); const clock = { t: at(12) };
  const make = () => A.createApi({ config: { restaurantId: rid, orderIdPrefix: 'TA', pendingPayKey: 'ta_pending_pay', endpoints: E, hours: OPEN_ALL, sdkCheckout: true, ...(guestCardOnly ? { guestCardOnly: true } : {}), ...(pw ? { promiseWindow: { endpoint: 'https://fn.test/quotePromise', tzOffsetMin: -360 } } : {}) },   // the app's setting under the SDK checkout
    fetch: srv.fetch, storage, now: () => clock.t, sleep: async () => {}, ...(subtle ? { subtle } : {}), randomBytes: (k) => Uint8Array.from({ length: k }, () => { RNG = (RNG * 1103515245 + 12345) >>> 0; return (RNG >>> 16) & 255; }),
    setInterval: () => 0, clearInterval: () => {}, member: () => member });
  return { api: make(), reload: make, srv, storage, clock };
}
const ITEMS = [{ id: 'margherita', name: 'Margherita', dish_id: 'd_1', qty: 1, price: 250, subtotal: 250, extras: [], extrasTotal: 0 }];
const CTX = { restaurantId: 'rid_a', items: ITEMS, itemsText: '1x Margherita (L250)', member: null };
const flowOf = (pay = 'online') => { const f = C.freshFlow(null); C.setPin(f, 15.5, -88, true); Object.assign(f, { details: 'Portón', name: 'Ana', phone: '99990000', pay }); C.chooseTip(f, 20); return f; };
const GUEST_KEY = 'a'.repeat(64);   // a guest ticket always carries its phone_key (verifyCheckoutCode, Codex r4 P1)
const SAVED = { kind: 'saved', card_id: 'CV4242000000000000AB' };
const NEW = { kind: 'new', sdk_token: 'SDK-TOKEN-SECRET', save: true, authentication_identifier: null, display: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2028 } };
const args = (card = SAVED, extra = {}) => ({ flow: flowOf('online'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500, card, ...extra });
const rec = (s) => JSON.parse(s.getItem(KEY) || 'null');
const R = (outcome, f) => ({ status: 200, json: placeResp(outcome, f) });
const PLACED = (oid) => R('placed', { order_id: oid, tracking_token: 'tok_abcdefgh12', card: { brand: 'visa', last4: '4242' } });
// the server answers with THE attempt it was asked about (a made-up id would be laxer than the server — and is refused as stale)
const DECLINED = (oid, b = 'retryable', att) => R('declined', { order_id: oid, attempt_id: att, decline: b, pay_deadline_at: at(12, 15) });
const PENDING = (oid) => R('bank_pending', { order_id: oid, attempt_id: 'x'.repeat(16) });

test('the durable record BEFORE the dispatch: sdk, the attempt, dispatched + unresolved — and never the token, never a body', async () => {
  const { api, srv } = rig({ script: { placeSdkOrder: [(c) => PLACED(c.body.order_id)] } });
  const out = await api.placeSdk(args(NEW));
  const call = srv.of('placeSdkOrder')[0];
  assert.ok(call, 'premise: one placement');
  const at0 = JSON.parse(call.placeAtCall || 'null');
  assert.ok(at0 && at0.sdk === true && at0.attempt_id === call.body.attempt_id && at0.attempt_state === 'sent' && at0.dispatched === 1 && at0.unresolved === true, `🔴 SDK-rec: recorded before the dispatch (${call.placeAtCall})`);
  assert.ok(!/SDK-TOKEN-SECRET|sdk_token|sent_body/.test(call.placeAtCall), '🔴 SDK-rec: the record never holds a token or a body');
  assert.deepEqual(at0.card_ref, { kind: 'new', brand: 'visa', last4: '4242' }, 'card_ref is display only');
  assert.equal(call.body.card.sdk_token, 'SDK-TOKEN-SECRET', 'the token goes to the server, once');
  assert.equal(out.kind, 'placed', 'premise');
});

test('placed: the order goes live; the record is cleared; the card label comes back (frame 8); a member sends Authorization: Bearer', async () => {
  const { api, srv, storage } = rig({ script: { placeSdkOrder: [(c) => PLACED(c.body.order_id)] } });
  const out = await api.placeSdk(args(SAVED));
  assert.deepEqual([out.kind, out.tracking_token, out.card && out.card.last4], ['placed', 'tok_abcdefgh12', '4242'], '🔴 SDK-placed');
  assert.equal(rec(storage), null, '🔴 SDK-placed: the record is cleared');
  assert.match(srv.of('placeSdkOrder')[0].headers.Authorization || '', /^Bearer \S+/, '🔴 SDK-auth: member Bearer (contract §1.1)');
  assert.deepEqual(srv.of('placeSdkOrder')[0].body.card, { kind: 'saved', card_id: 'CV4242000000000000AB' }, 'the saved card by id');
});

test('declined: the sheet\'s bucket; the record stays, the attempt FINAL; «Probar otra tarjeta» = the SAME order_id, a NEW attempt_id — across a reload', async () => {
  const { api, reload, srv, storage } = rig({ script: { placeSdkOrder: [(c) => DECLINED(c.body.order_id, 'retryable', c.body.attempt_id), (c) => PLACED(c.body.order_id)] } });
  const d = await api.placeSdk(args(SAVED));
  assert.deepEqual([d.kind, d.bucket], ['sdk_declined', 'retryable'], '🔴 SDK-decl: the bucket');
  const r1 = rec(storage);
  assert.ok(r1 && r1.attempt_state === 'declined' && r1.unresolved === false, '🔴 SDK-decl: the attempt is final, the order kept');
  const out = await reload().placeSdk(args(NEW));
  const [a, b] = srv.of('placeSdkOrder').map((c) => c.body);
  assert.equal(b.order_id, a.order_id, '🔴 SDK-retry: the SAME order');
  assert.notEqual(b.attempt_id, a.attempt_id, '🔴 SDK-retry: a NEW attempt');
  assert.equal(out.kind, 'placed');
});

test('unknown (a network error, an unreadable body, a 5xx): NEVER a new attempt — the status decides; still unknown ⇒ sdk_pending, the record unresolved', async () => {
  for (const bad of ['network', { status: 200, json: { outcome: 'approved' } }, { status: 503, json: {} }]) {
    const { api, srv, storage } = rig({ script: { placeSdkOrder: [bad], placeSdkStatus: ['network'] } });
    const out = await api.placeSdk(args(SAVED));
    assert.equal(srv.of('placeSdkOrder').length, 1, `🔴 SDK-unknown: one dispatch only (${JSON.stringify(bad)})`);
    assert.equal(srv.of('placeSdkStatus').length, 1, '🔴 SDK-unknown: the status is asked');
    assert.equal(out.kind, 'sdk_pending', '🔴 SDK-unknown: pending, never declined, never placed');
    const r = rec(storage); assert.ok(r && r.unresolved === true && r.attempt_state === 'sent', 'the record stays unresolved');
  }
});

test('a live SDK attempt: placeSdk AND place() go to placeSdkStatus first — no dispatch of any kind (a reload, a new tap, cash)', async () => {
  const { api, reload, srv } = rig({ script: { placeSdkOrder: ['network'], placeSdkStatus: ['network'] } });
  await api.placeSdk(args(SAVED));
  const n = srv.calls.length;
  const a = await reload().placeSdk(args(NEW));
  const b = await reload().place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500 });
  assert.equal(srv.of('placeSdkOrder').length, 1, '🔴 SDK-live: placeSdk never dispatches over a live attempt');
  assert.equal(srv.of('createOrder').length + srv.of('chargeOnlineOrder').length, 0, '🔴 SDK-live: place() never dispatches over a live SDK attempt');
  assert.ok(srv.calls.length > n && srv.calls.slice(n).every((c) => c.ep === 'placeSdkStatus'), '🔴 SDK-live: only status reads');
  assert.deepEqual([a.kind, b.kind], ['sdk_pending', 'sdk_pending'], '🔴 SDK-live: both answer from the status (still unknown ⇒ pending)');
});

test('a live SDK attempt the status answers: placed ⇒ placed (no dispatch), across a reload', async () => {
  const { api, reload, srv } = rig({ script: { placeSdkOrder: ['network'], placeSdkStatus: ['network', (c) => PLACED(new URL(c.url).searchParams.get('order_id'))] } });
  await api.placeSdk(args(SAVED));
  const out = await reload().placeSdk(args(SAVED));
  assert.equal(out.kind, 'placed', '🔴 SDK-live: the status\'s placed is the outcome');
  assert.equal(srv.of('placeSdkOrder').length, 1, 'no second dispatch');
});

// Codex #865 P1: 2f WIRE §3 — the placed body (placeSdkOrder AND the placeSdkStatus poll) carries the saved window. Flag OFF: still placed,
// the outcome byte-for-byte today's (no promise key). Flag ON: placed + the saved window, read by the ONE reader (capp-arrival)
test('PW-SDK-2 (Codex #865 P1): a placed reply with WIRE §3 keys ⇒ placed, flag OFF and ON, fresh and via the status poll', async () => {
  const W = { lo: 1736301600000, hi: 1736302500000 };
  const PW_PLACED = (oid, replay) => ({ status: 200, json: placeResp('placed', { order_id: oid, tracking_token: 'tok_abcdefgh12', card: { brand: 'visa', last4: '4242' }, promised_window: W, promised_window_reason: null }, { replay }) });
  for (const pw of [false, true]) {
    const a = rig({ pw, script: { placeSdkOrder: [(c) => PW_PLACED(c.body.order_id, false)] } });
    const o1 = await a.api.placeSdk(args(SAVED));
    assert.equal(o1.kind, 'placed', `🔴 PW-SDK-2: fresh placed (flag ${pw ? 'ON' : 'OFF'}) — never sdk_pending`);
    assert.equal(rec(a.storage), null, 'the record is cleared');
    const b = rig({ pw, script: { placeSdkOrder: ['network'], placeSdkStatus: [(c) => PW_PLACED(new URL(c.url).searchParams.get('order_id'), true)] } });
    const o2 = await b.api.placeSdk(args(SAVED));
    assert.equal(o2.kind, 'placed', `🔴 PW-SDK-2: status placed (flag ${pw ? 'ON' : 'OFF'}) — never sdk_pending`);
    for (const o of [o1, o2]) {
      if (pw) assert.deepEqual(o.promise, { win: W }, '🔴 PW-SDK-2: flag ON carries the saved window through sdkApply');
      else assert.equal('promise' in o, false, 'flag OFF: no promise key (today\'s outcome)');
      for (const k of ['promised_window', 'promised_window_reason']) assert.equal(k in o, false, `the raw wire key ${k} never leaks into the outcome`);
    }
  }
});

test('expired: safe_to_switch ⇒ released (back to checkout); not safe ⇒ kept, keep polling', async () => {
  const s1 = rig({ script: { placeSdkOrder: [(c) => R('expired', { order_id: c.body.order_id, safe_to_switch: true })] } });
  const o1 = await s1.api.placeSdk(args(SAVED));
  assert.deepEqual([o1.kind, o1.safe], ['sdk_expired', true], '🔴 SDK-exp: safe'); assert.equal(rec(s1.storage), null, '🔴 SDK-exp: released');
  const s2 = rig({ script: { placeSdkOrder: [(c) => R('expired', { order_id: c.body.order_id, safe_to_switch: false })] } });
  const o2 = await s2.api.placeSdk(args(SAVED));
  assert.deepEqual([o2.kind, o2.safe], ['sdk_expired', false], '🔴 SDK-exp: not yet safe'); assert.ok(rec(s2.storage), '🔴 SDK-exp: kept');
});

test('the cash switch (§5): cancelSdkPending ⇒ safe ⇒ released, then createOrder with a NEW order_id and replaces_order_id; not safe ⇒ no cash', async () => {
  const s = rig({ script: { placeSdkOrder: [(c) => DECLINED(c.body.order_id, 'hard', c.body.attempt_id)], cancelSdkPending: [{ status: 200, json: cancelPending(true, true) }], createOrder: [(c) => ({ status: 200, json: { ok: true, order_id: c.body.order_id, tracking_token: 'tt' } })] } });
  await s.api.placeSdk(args(SAVED));
  const old = s.srv.of('placeSdkOrder')[0].body.order_id;
  const sw = await s.api.sdkSwitchToCash(old);
  assert.deepEqual([sw.kind, sw.replaces], ['sdk_switched', old], '🔴 SDK-switch: safe ⇒ switched'); assert.equal(rec(s.storage), null, 'released');
  const out = await s.api.place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500, replacesOrderId: old });
  const co = s.srv.of('createOrder')[0].body;
  assert.ok(co.order_id !== old && co.replaces_order_id === old, `🔴 SDK-switch: a NEW order replacing the old one (${co.order_id} / ${co.replaces_order_id})`);
  assert.equal(out.kind, 'placed');
  const n = rig({ script: { placeSdkOrder: [(c) => DECLINED(c.body.order_id, 'hard', c.body.attempt_id)], cancelSdkPending: [{ status: 200, json: cancelPending(true, false) }] } });
  await n.api.placeSdk(args(SAVED));
  const sw2 = await n.api.sdkSwitchToCash(n.srv.of('placeSdkOrder')[0].body.order_id);
  assert.equal(sw2.kind, 'sdk_pending', '🔴 SDK-switch: not yet safe ⇒ poll, never cash'); assert.ok(rec(n.storage), 'kept');
});

test('guests (§1.2): the checkout ticket as X-Sherpa-Order-Ticket, bound to the order; no ticket ⇒ nothing sent; a saved card ⇒ refused locally; adjust_grant returned only on placement', async () => {
  const g = rig({ member: null, guestCardOnly: true, script: { placeSdkOrder: [(c) => ({ status: 200, json: placeResp('placed', { order_id: c.body.order_id, tracking_token: 'tok_abcdefgh12', card: { brand: 'visa', last4: '4242' }, adjust_grant: 'grant-1' }) })] } });
  const none = await g.api.placeSdk(args(NEW));
  assert.equal(none.kind, 'guest_ticket_invalid', '🔴 SDK-guest: no ticket ⇒ nothing sent'); assert.equal(g.srv.calls.length, 0);
  const id = g.api.orderIdForCode({ flow: flowOf('online'), sdk: true });   // D4 F1: the SDK card's ticket is bound to an sdk_ id
  const tk = { ticket: 'tk_1', order_id: id, expires_at: at(12, 10), phone: '+504 9999-0000', phone_key: GUEST_KEY };
  assert.equal((await g.api.placeSdk(args(SAVED, { checkoutTicket: tk }))).kind, 'sdk_bad_card', '🔴 SDK-guest: a saved card is never a guest\'s');
  const out = await g.api.placeSdk(args(NEW, { checkoutTicket: tk }));
  assert.equal(g.srv.of('placeSdkOrder')[0].headers['X-Sherpa-Order-Ticket'], 'tk_1', '🔴 SDK-guest: the ticket header');
  assert.equal(g.srv.of('placeSdkOrder')[0].body.card.save, false, 'a guest never saves');
  assert.deepEqual([out.kind, out.adjust_grant], ['placed', 'grant-1'], '🔴 SDK-guest: the adjust grant from the placing request');
});

test('unavailable / not_allowed / a refusal before any attempt: nothing pending — the record is settled (no lock), the next tap may attempt again', async () => {
  const u = rig({ script: { placeSdkOrder: [(c) => R('unavailable', { retry_after_s: 120 }), (c) => PLACED(c.body.order_id)] } });
  const o = await u.api.placeSdk(args(SAVED));
  assert.deepEqual([o.kind, o.retry_after_s], ['sdk_unavailable', 120], '🔴 SDK-unavail');
  const r = rec(u.storage); assert.ok(r && r.unresolved === false && r.attempt_state === 'none', '🔴 SDK-unavail: no unresolved attempt');
  assert.equal((await u.api.placeSdk(args(SAVED))).kind, 'placed', 'a later tap places');
  const c = rig({ script: { placeSdkOrder: [{ status: 400, json: { error: 'Restaurant closed' } }] } });
  assert.equal((await c.api.placeSdk(args(SAVED))).kind, 'closed', 'the common refusals');
});

test('reads: listCards (members only, Bearer) and sdkPayStatus (a member\'s Bearer since C-9b), validated', async () => {
  const s = rig({ script: { listCards: [{ status: 200, json: { cards: [{ card_id: 'CV4242000000000000AB', brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2028, expired: false }] } }], sdkPayStatus: [payFlag({}, 60)] } });   // C-9b r2: the real wrapper (her Bearer verified)
  assert.equal((await s.api.listCards()).cards.length, 1); assert.match(s.srv.of('listCards')[0].headers.Authorization || '', /^Bearer /, '🔴 SDK-cards: Bearer');
  assert.deepEqual(await s.api.sdkPayStatus(), { available: false, retry_after_s: 60 }, 'the availability');
  assert.equal(await rig({ member: null, script: {} }).api.listCards(), null, '🔴 SDK-cards: a guest has no saved cards (no call)');
});

test('a DISPATCHED placement of another tender (an unresolved hosted card / a cash send) is never paid over by the SDK — resolved first; an undispatched identity (the guest code\'s) is reused', async () => {
  const s = rig({ script: { chargeOnlineOrder: ['network'], paymentStatus: [{ status: 200, json: { ok: true, state: 'pending' } }] } });
  await s.api.place({ flow: flowOf('online'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500 });
  assert.ok(rec(s.storage) && rec(s.storage).dispatched === 1 && rec(s.storage).sdk !== true, 'premise: a dispatched hosted card, unresolved');
  const out = await s.api.placeSdk(args(SAVED));
  assert.equal(s.srv.of('placeSdkOrder').length, 0, '🔴 SDK-legacy: never paid over a dispatched placement');
  assert.notEqual(out.kind, 'placed', 'resolved, not placed');
});
// vclock F-3 (advisor 11-14): the dispatched-placement check sits BEFORE the authority check — with no authority, the dispatched hosted
// card still resolves (its own pay-stash credentials need none), never «offline» / «guest_ticket_invalid»; nothing sent either way
test('F-3: a DISPATCHED hosted card with NO member token at the SDK tap is resolved first — never «offline», nothing sent', async () => {
  const s = rig({ member: { uid: 'u_ana', idToken: null, getIdToken: async () => null }, script: { chargeOnlineOrder: ['network'], paymentStatus: [{ status: 200, json: { ok: true, state: 'pending' } }] } });
  await s.api.place({ flow: flowOf('online'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500 });
  const id = rec(s.storage).order_id;
  assert.ok(rec(s.storage).dispatched === 1 && rec(s.storage).sdk !== true, 'premise: a dispatched hosted card, unresolved');
  const out = await s.api.placeSdk(args(SAVED));
  assert.equal(s.srv.of('placeSdkOrder').length, 0, '🔴 SDK-legacy-noauth: nothing sent');
  assert.deepEqual([out.kind, out.order_id], ['existing_order', id], '🔴 SDK-legacy-noauth: a member without a token is resolved, never «offline»');
});
test('F-3: a guest whose keyed ticket EXPIRED at the SDK tap, over a DISPATCHED hosted card, is resolved first — never «guest_ticket_invalid», nothing sent', async () => {
  const g = rig({ member: null, guestCardOnly: true, script: { chargeOnlineOrder: ['network'], paymentStatus: [{ status: 200, json: { ok: true, state: 'pending' } }] } });
  const id = g.api.orderIdForCode({ flow: flowOf('online') });
  const tk = { ticket: 'tk_1', order_id: id, expires_at: at(12, 10), phone: '+504 9999-0000', phone_key: GUEST_KEY };
  await g.api.place({ flow: flowOf('online'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500, checkoutTicket: tk });
  assert.ok(rec(g.storage).order_id === id && rec(g.storage).dispatched === 1 && rec(g.storage).sdk !== true, 'premise: the guest\'s dispatched hosted card, unresolved');
  g.clock.t = at(12, 11);   // the ticket expired: its phone_key still names the principal, but it authorizes nothing
  const out = await g.api.placeSdk(args(NEW, { checkoutTicket: tk }));
  assert.equal(g.srv.of('placeSdkOrder').length, 0, '🔴 SDK-legacy-noauth: nothing sent (guest)');
  assert.deepEqual([out.kind, out.order_id], ['existing_order', id], '🔴 SDK-legacy-noauth: a guest with an expired ticket is resolved, never «guest_ticket_invalid»');
});

// ── Codex HIGH r1 on S2-checkout (codex-capp-s2-checkout-r1.txt): every finding reproduced first ──
const DECL_OF = (oid, att, b = 'retryable') => R('declined', { order_id: oid, attempt_id: att, decline: b, pay_deadline_at: at(12, 15) });
const slowMember = () => { let rel = []; const m = { uid: 'u_ana', idToken: null, getIdToken: () => new Promise((r) => rel.push(() => r(JWT))) }; return { m, release: () => { const x = rel; rel = []; x.forEach((f) => f()); } }; };

test('Codex r1 P1-1: two concurrent SDK placements ⇒ ONE dispatch (the placement lock; the attempt re-checked right before the POST)', async () => {
  const { api, srv } = rig({ script: { placeSdkOrder: ['network'], placeSdkStatus: ['network'] } });
  await Promise.all([api.placeSdk(args(SAVED)), api.placeSdk(args(NEW))]);
  assert.equal(srv.of('placeSdkOrder').length, 1, '🔴 SDK-race: one POST for one order, never two attempts in flight');
});

test('Codex r1 P1-1: a cash placement and an SDK placement racing never both reach the server for the same order', async () => {
  const { api, srv } = rig({ script: { createOrder: ['network'], placeSdkOrder: ['network'], placeSdkStatus: ['network'], paymentStatus: [{ status: 200, json: { ok: true, state: 'pending' } }] } });
  await Promise.all([api.place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500 }), api.placeSdk(args(SAVED))]);
  const ids = (ep) => srv.of(ep).map((c) => c.body.order_id);
  const both = ids('createOrder').filter((id) => ids('placeSdkOrder').includes(id));
  assert.deepEqual(both, [], '🔴 SDK-race: never cash AND card for one order');
});

test('Codex r1 P1-1: a torn-down page (alive() false by dispatch time) never POSTs', async () => {
  const { m, release } = slowMember();
  const { api, srv } = rig({ member: m, script: { placeSdkOrder: [(c) => PLACED(c.body.order_id)] } });
  let alive = true; const p = api.placeSdk(args(SAVED, { alive: () => alive }));
  await new Promise((r) => setImmediate(r)); alive = false; release();
  const out = await p;
  assert.equal(srv.of('placeSdkOrder').length, 0, '🔴 SDK-alive: no POST after teardown'); assert.equal(out.kind, 'superseded');
});

test('Codex r1 P1-2: a delayed answer about attempt A never settles attempt B (settlement bound to the current attempt)', async () => {
  let aId = null;
  const { api, srv, storage } = rig({ script: { placeSdkOrder: [(c) => { aId = c.body.attempt_id; return DECL_OF(c.body.order_id, aId); }, 'network'], placeSdkStatus: [(c) => DECL_OF(new URL(c.url).searchParams.get('order_id'), aId)] } });
  await api.placeSdk(args(SAVED));                       // A declined
  const out = await api.placeSdk(args(NEW));             // B dispatched, unknown ⇒ the status says «declined» — about A
  const b = srv.of('placeSdkOrder')[1].body.attempt_id;
  assert.notEqual(b, aId, 'premise: B is a new attempt');
  const r = rec(storage);
  assert.ok(r && r.attempt_id === b && r.attempt_state === 'sent' && r.unresolved === true, `🔴 SDK-stale: B stays in flight (${JSON.stringify(r && { a: r.attempt_id, s: r.attempt_state })})`);
  assert.equal(out.kind, 'sdk_pending', '🔴 SDK-stale: a stale answer is not B\'s outcome');
});

test('Codex r1 P1-3: cash over a DISPATCHED SDK order, from ANY entry point (place()), goes through the switch — cancelSdkPending ⇒ safe ⇒ a NEW id with replaces_order_id; not safe ⇒ no cash', async () => {
  const s = rig({ script: { placeSdkOrder: [(c) => DECL_OF(c.body.order_id, c.body.attempt_id)], cancelSdkPending: [{ status: 200, json: cancelPending(true, true) }], createOrder: [(c) => ({ status: 200, json: { ok: true, order_id: c.body.order_id, tracking_token: 'tt' } })] } });
  await s.api.placeSdk(args(SAVED));
  const old = s.srv.of('placeSdkOrder')[0].body.order_id;
  const out = await s.api.place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500 });
  assert.equal(s.srv.of('cancelSdkPending').length, 1, '🔴 SDK-cash-fence: the switch first');
  const co = s.srv.of('createOrder')[0];
  assert.ok(co && co.body.order_id !== old && co.body.replaces_order_id === old, '🔴 SDK-cash-fence: a NEW order replacing the SDK one');
  assert.equal(out.kind, 'placed');
  const n = rig({ script: { placeSdkOrder: [(c) => DECL_OF(c.body.order_id, c.body.attempt_id)], cancelSdkPending: [{ status: 200, json: cancelPending(true, false) }] } });
  await n.api.placeSdk(args(SAVED));
  const o2 = await n.api.place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500 });
  assert.equal(n.srv.of('createOrder').length, 0, '🔴 SDK-cash-fence: not yet safe ⇒ never cash'); assert.equal(o2.kind, 'sdk_pending');
});

test('Codex r1 P2-6: a quote refusal (quote_invalid / quote_required / price_increased) is pre-admission — the attempt released, a requote; never a bank poll', async () => {
  for (const err of ['quote_invalid', 'quote_required', 'price_increased']) {
    const s = rig({ script: { placeSdkOrder: [{ status: 409, json: { error: err } }], placeSdkStatus: [{ status: 404, json: {} }] } });
    const out = await s.api.placeSdk(args(SAVED));
    assert.equal(s.srv.of('placeSdkStatus').length, 0, `🔴 SDK-quote: no status poll (${err})`);
    assert.equal(out.kind, 'replay_requote', `🔴 SDK-quote: a requote (${err})`);
    const r = rec(s.storage); assert.ok(r && r.attempt_state === 'none' && r.unresolved === false, `the attempt released (${err})`);
  }
});

test('Codex r1 P2-7: the legacy recovery of a retained SDK order (resolveExisting / resolveStatus) asks the SDK resolver — a declined one included', async () => {
  const s = rig({ script: { placeSdkOrder: [(c) => DECL_OF(c.body.order_id, c.body.attempt_id)], placeSdkStatus: [(c) => DECL_OF(new URL(c.url).searchParams.get('order_id'), JSON.parse(s.storage.getItem(KEY)).attempt_id)] } });
  await s.api.placeSdk(args(SAVED));
  const id = s.srv.of('placeSdkOrder')[0].body.order_id;
  const out = await s.reload().resolveStatus(id);
  assert.equal(s.srv.of('placeSdkStatus').length, 1, '🔴 SDK-recover: the SDK resolver');
  assert.equal(out.kind, 'sdk_declined', '🔴 SDK-recover: its outcome, never the generic recovery sheet');
});

test('Codex r1 P2-8: the legacy closing / 12-h expiry never deletes an UNRESOLVED SDK attempt', async () => {
  const s = rig({ script: { placeSdkOrder: ['network'], placeSdkStatus: ['network'] } });
  await s.api.placeSdk(args(SAVED));
  s.clock.t += 30 * 3600e3;
  const api2 = s.reload();
  assert.ok(api2.sdkLive(), '🔴 SDK-expiry: the attempt is still live');
  assert.ok(rec(s.storage), '🔴 SDK-expiry: the record is kept');
});

test('Codex r1 P2-9: a cash switch that was not yet safe is REMEMBERED — a later status «expired, safe» completes the switch (sdk_switched + the old id)', async () => {
  const s = rig({ script: { placeSdkOrder: [(c) => DECL_OF(c.body.order_id, c.body.attempt_id)], cancelSdkPending: [{ status: 200, json: cancelPending(true, false) }], placeSdkStatus: [(c) => R('expired', { order_id: new URL(c.url).searchParams.get('order_id'), safe_to_switch: true })] } });
  await s.api.placeSdk(args(SAVED));
  const id = s.srv.of('placeSdkOrder')[0].body.order_id;
  assert.equal((await s.api.sdkSwitchToCash(id)).kind, 'sdk_pending', 'premise: not yet safe');
  const out = await s.reload().sdkStatus(id);
  assert.deepEqual([out.kind, out.replaces], ['sdk_switched', id], '🔴 SDK-switch-intent: the switch completes once safe');
});

test('Codex r1 P1-1: a placement racing a cash switch whose cancel is still in flight waits for it — never an attempt on the order being cancelled', async () => {
  let releaseCancel = null;
  const s = rig({ script: { placeSdkOrder: [(c) => DECL_OF(c.body.order_id, c.body.attempt_id), (c) => PLACED(c.body.order_id)],
    cancelSdkPending: [() => new Promise((r) => { releaseCancel = () => r({ status: 200, json: cancelPending(true, true) }); })] } });
  await s.api.placeSdk(args(SAVED));
  const old = s.srv.of('placeSdkOrder')[0].body.order_id;
  const sw = s.api.sdkSwitchToCash(old);
  await new Promise((r) => setImmediate(r));
  const pl = s.api.placeSdk(args(NEW));
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(s.srv.of('placeSdkOrder').length, 1, '🔴 SDK-lock: no attempt while the switch is in flight');
  releaseCancel(); await sw; await pl;
  assert.ok(s.srv.of('placeSdkOrder').slice(1).every((c) => c.body.order_id !== old), '🔴 SDK-lock: never an attempt on the order being cancelled');
});

// ── Codex narrow r2 (codex-capp-s2-checkout-r2.txt) ──
const ticks = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const OK_CASH_FN = (c) => ({ status: 200, json: { ok: true, order_id: c.body.order_id, tracking_token: 'tt' } });

test('Codex r2 P1: a place() WAITING behind an SDK operation is registered at once — a later queued SDK retry never POSTs while that place()\'s cancelSdkPending is in flight', async () => {
  let relPost = null, relCancel = null;
  const s = rig({ script: { placeSdkOrder: [(c) => new Promise((r) => { relPost = () => r(DECL_OF(c.body.order_id, c.body.attempt_id)); }), (c) => PLACED(c.body.order_id)],
    cancelSdkPending: [() => new Promise((r) => { relCancel = () => r({ status: 200, json: cancelPending(true, true) }); })], createOrder: [OK_CASH_FN] } });
  const a = s.api.placeSdk(args(SAVED)); await ticks();
  const b = s.api.place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500 });
  const c = s.api.placeSdk(args(NEW));
  await ticks(); relPost(); await a; await ticks(12);
  assert.ok(relCancel, 'premise: the cash switch\'s cancel is in flight');
  assert.equal(s.srv.of('placeSdkOrder').length, 1, '🔴 SDK-queue: no SDK retry while the cancel is in flight');
  relCancel(); await b; await c;
});

test('advisor r3 A: after a PRE-ADMISSION refusal the order is still an SDK order — cash ALWAYS goes through cancelSdkPending; the server\'s «never admitted» answer (safe_to_switch:true, nothing cancelled) ⇒ a NEW cash order with replaces_order_id', async () => {
  const s = rig({ script: { placeSdkOrder: [{ status: 409, json: { error: 'quote_invalid' } }], cancelSdkPending: [{ status: 200, json: noSdkOrder() }], createOrder: [OK_CASH_FN] } });   // r3b A1: the server's «no SDK order» answer
  await s.api.placeSdk(args(SAVED));
  const old = s.srv.of('placeSdkOrder')[0].body.order_id;
  const out = await s.api.place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500 });
  assert.equal(s.srv.of('cancelSdkPending').length, 1, '🔴 SDK-server-decides: the switch, always (no client-side admission guess)');
  const co = s.srv.of('createOrder')[0];
  assert.ok(co && co.body.order_id !== old && co.body.replaces_order_id === old, '🔴 SDK-server-decides: a NEW cash order replacing it');
  assert.equal(out.kind, 'placed');
});

test('Codex r3 P1-1 repro: quote_invalid → cash (switched) whose answer is LOST → reload: the cash retry re-sends ITS order (no second cancel); a card tap never pays over that dispatched cash order', async () => {
  const s = rig({ script: { placeSdkOrder: [{ status: 409, json: { error: 'quote_invalid' } }], cancelSdkPending: [{ status: 200, json: noSdkOrder() }], createOrder: ['network', OK_CASH_FN] } });
  await s.api.placeSdk(args(SAVED));
  await s.api.place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500 });   // the cash send's answer is lost
  const cashId = s.srv.of('createOrder')[0].body.order_id;
  const card = await s.reload().placeSdk(args(NEW));
  assert.equal(s.srv.of('placeSdkOrder').length, 1, '🔴 SDK-r3: no card attempt over the dispatched cash order');
  void card;
  const again = await s.reload().place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500 });
  assert.equal(s.srv.of('cancelSdkPending').length, 1, '🔴 SDK-r3: the cash retry never cancels again (it is a cash order now)');
  assert.equal(s.srv.of('createOrder')[1] && s.srv.of('createOrder')[1].body.order_id, cashId, '🔴 SDK-r3: the retry re-sends THE SAME cash order (idempotent)');
  assert.equal(again.kind, 'placed');
});

test('Codex r3 P2-3 repro: SDK A in flight, SDK B queued, then place() C — ONE FIFO queue: A, B, C all finish, in order (no deadlock)', async () => {
  let relA = null; const order = [];
  const s = rig({ script: { placeSdkOrder: [(c) => new Promise((r) => { relA = () => r(DECL_OF(c.body.order_id, c.body.attempt_id)); }), (c) => { order.push('B'); return DECL_OF(c.body.order_id, c.body.attempt_id); }],
    cancelSdkPending: [() => { order.push('C-cancel'); return { status: 200, json: cancelPending(true, true) }; }], createOrder: [(c) => { order.push('C-cash'); return OK_CASH_FN(c); }] } });
  const a = s.api.placeSdk(args(SAVED)); await ticks();
  const b = s.api.placeSdk(args(NEW)); const c = s.api.place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500 });
  await ticks(); relA();
  // deadlock = QUIET with the queue unsettled: the virtual clock drains until nothing is left to run (PLAN-capp-virtual-clock step 9)
  // — never a 2 s real cap racing the work under load (the rig's sleep is instant; capp-api's request timeouts never need to fire)
  let settled = false; Promise.all([a, b, c]).then(() => { settled = true; });
  await createClock(0).drain();
  const done = settled ? 'done' : 'stuck';
  assert.equal(done, 'done', '🔴 SDK-fifo: no deadlock — every queued operation completes');
  assert.deepEqual(order, ['B', 'C-cancel', 'C-cash'], '🔴 SDK-fifo: first in, first out');
});

test('Codex r2 P2 (guard): once an attempt WAS admitted (declined), a later pre-admission refusal keeps the server order — cash still goes through the switch', async () => {
  const s = rig({ script: { placeSdkOrder: [(c) => DECL_OF(c.body.order_id, c.body.attempt_id), { status: 409, json: { error: 'quote_invalid' } }], cancelSdkPending: [{ status: 200, json: cancelPending(true, true) }], createOrder: [OK_CASH_FN] } });
  await s.api.placeSdk(args(SAVED)); await s.api.placeSdk(args(NEW));
  await s.api.place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500 });
  assert.equal(s.srv.of('cancelSdkPending').length, 1, '🔴 SDK-preadmit: an admitted order is always switched');
});

// ── Codex narrow r4 ──
test('Codex r4 P2-1: a LOST cancelSdkPending reply never strands the switch — the resolver re-sends the idempotent cancel (through the money queue, the stored inputs kept) until safe; across a reload', async () => {
  const s = rig({ script: { placeSdkOrder: [(c) => DECL_OF(c.body.order_id, c.body.attempt_id)], cancelSdkPending: ['network', { status: 200, json: cancelPending(true, true) }], placeSdkStatus: [{ status: 404, json: {} }] } });
  await s.api.placeSdk(args(SAVED));
  const id = s.srv.of('placeSdkOrder')[0].body.order_id;
  const first = await s.api.sdkSwitchToCash(id, { flow: flowOf('cash'), ctx: CTX });
  assert.equal(first.kind, 'sdk_pending', 'premise: the cancel reply was lost');
  const body0 = rec(s.storage).switch_body;
  const out = await s.reload().sdkResolve(id);
  assert.equal(s.srv.of('cancelSdkPending').length, 2, '🔴 SDK-cancel-retry: the cancel is re-sent (never a status that cannot answer)');
  assert.deepEqual([out.kind, out.replaces], ['sdk_switched', id], '🔴 SDK-cancel-retry: the switch completes once safe');
  assert.ok(out.body && body0 && JSON.stringify(out.body) === body0, '🔴 SDK-cancel-retry: the stored cash inputs kept');
});

test('Codex r3 P1-2 regression: a settlement write that FAILS, a reload, a later quote refusal — cash is still the switch (cancel + a NEW replacement order), never a direct createOrder', async () => {
  const storage = memStorage(); let failOnce = true;
  const set = storage.setItem; storage.setItem = (k, v) => { if (failOnce && k === KEY && /"attempt_state":"declined"/.test(v)) { failOnce = false; throw new Error('quota'); } return set(k, v); };
  const s = rig({ storage, script: { placeSdkOrder: [(c) => DECL_OF(c.body.order_id, c.body.attempt_id), { status: 409, json: { error: 'quote_invalid' } }],
    placeSdkStatus: [(c) => DECL_OF(new URL(c.url).searchParams.get('order_id'), JSON.parse(storage.getItem(KEY)).attempt_id)],
    cancelSdkPending: [{ status: 200, json: cancelPending(true, true) }], createOrder: [OK_CASH_FN] } });
  await s.api.placeSdk(args(SAVED));
  assert.equal(failOnce, false, 'premise: the settlement write failed once');
  const id = s.srv.of('placeSdkOrder')[0].body.order_id;
  const api2 = s.reload();
  await api2.placeSdk(args(NEW));                       // the attempt still «sent» ⇒ its status (declined) settles it
  await api2.placeSdk(args(NEW));                       // a new attempt ⇒ 409 quote_invalid (pre-admission)
  const out = await api2.place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500 });
  assert.equal(s.srv.of('cancelSdkPending').length, 1, '🔴 SDK-r3-p12: the cancellation');
  const co = s.srv.of('createOrder')[0];
  assert.ok(co && co.body.order_id !== id && co.body.replaces_order_id === id, '🔴 SDK-r3-p12: a NEW replacement order');
  assert.equal(out.kind, 'placed');
});

// ── D4 client follow-ups F1 (PLAN-capp-d4-client-followups r0): the order-id NAMESPACE — the server's own regex, imported ──
const CASH = (x = {}) => ({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500, ...x });
test('F1: an SDK placement POSTs an id in the server\'s sdk_ namespace; cash and the hosted card never send one', async () => {
  const s = rig({ script: { placeSdkOrder: [(c) => PLACED(c.body.order_id)], createOrder: [OK_CASH_FN], chargeOnlineOrder: ['network'], paymentStatus: [{ status: 200, json: { ok: true, state: 'pending' } }] } });
  const o0 = await s.api.placeSdk(args(SAVED));
  const posted = s.srv.of('placeSdkOrder').map((c) => c.body.order_id);
  assert.ok(posted.length === 1 && SDK_ORDER_ID_RE.test(posted[0]), `🔴 F1-NS-SDK: ONE SDK POST, its id in the sdk_ namespace (the server regex) (${posted})`);
  assert.equal(o0.kind, 'placed', 'the server admits it');
  await s.api.place(CASH());
  await s.reload().place({ flow: flowOf('online'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500 });
  const std = [...s.srv.of('createOrder'), ...s.srv.of('chargeOnlineOrder')].map((c) => c.body.order_id);
  assert.equal(std.length, 2, 'premise: a cash send and a hosted card send');
  assert.ok(std.every((id) => /^TA\d{6}-\d{6}-/.test(id)), `🔴 F1-NS-STD: cash / hosted send the restaurant prefix, never sdk_ (${std})`);
});
test('F1: a namespace MISMATCH on an UNDISPATCHED record re-mints in the tender\'s namespace (both directions); the old id is never sent', async () => {
  const s = rig({ script: { placeSdkOrder: [(c) => PLACED(c.body.order_id)] } });
  const std = s.api.orderIdForCode({ flow: flowOf('cash') });
  assert.ok(std && !std.startsWith('sdk_') && rec(s.storage).dispatched === 0, 'premise: an undispatched std identity');
  await s.api.placeSdk(args(SAVED));
  const sent = s.srv.of('placeSdkOrder')[0].body.order_id;
  assert.ok(sent !== std && SDK_ORDER_ID_RE.test(sent), `🔴 F1-REMINT: std → sdk_ before the dispatch (${std} → ${sent})`);
  const g = rig({ member: null, guestCardOnly: true, script: { chargeOnlineOrder: [(c) => ({ status: 200, json: { checkout_url: 'https://pay.test/x', poll_token: 'pt' } })] } });
  const id0 = g.api.orderIdForCode({ flow: flowOf('online'), sdk: true });
  assert.match(id0, SDK_ORDER_ID_RE, 'premise: an undispatched sdk_ identity');
  const tk = { ticket: 'tk_1', order_id: id0, expires_at: at(12, 10), phone: '+504 9999-0000', phone_key: GUEST_KEY };
  const out = await g.api.place({ flow: flowOf('online'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500, checkoutTicket: tk });
  assert.equal(g.srv.of('chargeOnlineOrder').length, 0, '🔴 F1-REMINT: the sdk_ id is never sent to the hosted charge');
  assert.equal(out.kind, 'guest_ticket_invalid', '🔴 F1-REMINT: the guest\'s ticket was bound to the old id ⇒ the existing re-ask (no new mechanism)');
  assert.ok(!rec(g.storage).order_id.startsWith('sdk_'), '🔴 F1-REMINT: the record now holds a std id');
});
test('F1: a DISPATCHED record is never re-minted — its id is kept and it is resolved first', async () => {
  const s = rig({ script: { chargeOnlineOrder: ['network'], paymentStatus: [{ status: 200, json: { ok: true, state: 'pending' } }] } });
  await s.api.place({ flow: flowOf('online'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500 });
  const id = rec(s.storage).order_id;
  await s.api.placeSdk(args(SAVED));
  assert.equal(rec(s.storage) && rec(s.storage).order_id, id, '🔴 F1-NEVER-REMINT: a dispatched std record keeps its id');
  assert.equal(s.api.orderIdForCode({ flow: flowOf('online'), sdk: true }), id, '🔴 F1-NEVER-REMINT: the guest code binds to the dispatched order, never a re-mint over it');
  assert.equal(rec(s.storage).order_id, id, '🔴 F1-NEVER-REMINT: the dispatched record is untouched');
  const d = rig({ script: { placeSdkOrder: [(c) => DECL_OF(c.body.order_id, c.body.attempt_id), (c) => PLACED(c.body.order_id)] } });
  await d.api.placeSdk(args(SAVED));
  const sid = rec(d.storage).order_id;
  await d.api.placeSdk(args(NEW));
  assert.deepEqual(d.srv.of('placeSdkOrder').map((c) => c.body.order_id), [sid, sid], '🔴 F1-NEVER-REMINT: «Probar otra tarjeta» stays on the dispatched sdk_ order');
});
test('F1: the guest\'s ticket id IS the dispatched id (orderIdForCode mints in the SDK namespace for the SDK card)', async () => {
  const g = rig({ member: null, guestCardOnly: true, script: { placeSdkOrder: [(c) => PLACED(c.body.order_id)] } });
  const id = g.api.orderIdForCode({ flow: flowOf('online'), sdk: true });
  const out = await g.api.placeSdk(args(NEW, { checkoutTicket: { ticket: 'tk_1', order_id: id, expires_at: at(12, 10), phone: '+504 9999-0000', phone_key: GUEST_KEY } }));
  assert.equal(out.kind, 'placed', 'premise: placed');
  assert.equal(g.srv.of('placeSdkOrder')[0].body.order_id, id, '🔴 F1-TICKET: the ticket-bound id is the one dispatched');
  assert.match(id, SDK_ORDER_ID_RE, '🔴 F1-TICKET: in the sdk_ namespace');
});

// ── D4 F2: 409 attempt_unknown — the REAL placeSdkStatus core (status-endpoint.js) over the honest RTDB model answers it: the order
// exists as an SDK order, no attempt and no PSP-call record (the server journals both BEFORE any PixelPay call) ⇒ proven «no money moved» ──
const { makeHonestDb } = require('../xpizza-functions/_honest-rtdb-model.js');
const { placeSdkStatusCore } = require('../xpizza-functions/payments/sdk/status-endpoint.js');
function realStatus(clock) {
  const db = makeHonestDb({}, { now: () => clock.t });
  const deps = { db, clock: () => clock.t, verifyIdToken: async (t) => { if (t === JWT) return { uid: 'u_ana' }; throw new Error('bad token'); } };
  // the order the server created before the attempt was journaled (the attempt_unknown window)
  const create = (oid) => db.ref(`orders/${oid}`).set({ payment_flow: 'sdk_auth_v1', status: 'pending_payment', customer_uid: 'u_ana', restaurant_id: 'rid_a', total_cents: 31500, pay_deadline_at: clock.t + 15 * 60e3 });
  const answer = async (c) => { const h = c.headers || {}; const r = await placeSdkStatusCore(deps, { headers: { authorization: h.Authorization, 'x-sherpa-order-ticket': h['X-Sherpa-Order-Ticket'] }, query: { order_id: new URL(c.url).searchParams.get('order_id') } }); return { status: r.status, json: r.body }; };
  return { db, create, answer };
}
test('F2: attempt_unknown (the real status core) ⇒ the SAME attempt re-sent ONCE, body identical (saved card); never a decline, never a new attempt', async () => {
  let st = null;
  const s = rig({ script: { placeSdkOrder: [async (c) => { await st.create(c.body.order_id); throw new TypeError('Failed to fetch'); }, (c) => PLACED(c.body.order_id)], placeSdkStatus: [(c) => st.answer(c)] } });
  st = realStatus(s.clock);
  const first = await s.api.placeSdk(args(SAVED));
  assert.equal(s.srv.of('placeSdkStatus').length, 1, 'premise: the status was asked');
  assert.deepEqual([first.kind, first.order_id], ['sdk_resend', s.srv.of('placeSdkOrder')[0].body.order_id], '🔴 F2-RESEND-KIND: attempt_unknown ⇒ sdk_resend (never pending forever, never a decline)');
  const out = await s.api.sdkResend(args(SAVED));
  const [a, b] = s.srv.of('placeSdkOrder').map((c) => c.body);
  assert.equal(s.srv.of('placeSdkOrder').length, 2, '🔴 F2-RESEND-ONCE: exactly one re-send');
  assert.deepEqual([b.order_id, b.attempt_id], [a.order_id, a.attempt_id], '🔴 F2-SAME-ATTEMPT: the same order AND the same attempt_id');
  assert.deepEqual(b, a, '🔴 F2-SAME-BODY: the re-sent body is the first one, byte for byte (saved card)');
  assert.equal(out.kind, 'placed');
});
test('F2 + Codex r1 P2-2: attempt_unknown forever ⇒ at most 3 re-sends, then Q-B (settled none, the SAME order, a card again) — never «pending with resends:3»; a re-send without a fresh 409 sends nothing', async () => {
  let st = null;
  const s = rig({ script: { placeSdkOrder: [async (c) => { await st.create(c.body.order_id); throw new TypeError('Failed to fetch'); }, 'network'], placeSdkStatus: [(c) => st.answer(c)] } });
  st = realStatus(s.clock);
  let out = await s.api.placeSdk(args(SAVED));
  for (let i = 0; i < 6 && out.kind === 'sdk_resend'; i++) out = await s.api.sdkResend(args(SAVED));
  assert.equal(s.srv.of('placeSdkOrder').length, 4, '🔴 F2-BOUNDED: the first send + 3 re-sends, never more');
  assert.deepEqual([out.kind, out.order_id], ['sdk_reenter_card', s.srv.of('placeSdkOrder')[0].body.order_id], '🔴 F2-QB-BUDGET: the budget spent ⇒ Q-B on the same order, never a decline');
  { const r = rec(s.storage); assert.ok(r && r.attempt_state === 'none' && r.unresolved === false && r.doubt === true, '🔴 F2-QB-BUDGET: settled none, the doubt kept (refusals stay held)'); }
  const n = s.srv.of('placeSdkOrder').length;
  await s.api.sdkResend(args(SAVED));
  assert.equal(s.srv.of('placeSdkOrder').length, n, '🔴 F2-ONLY-ON-409: no fresh attempt_unknown ⇒ nothing sent');
});
test('F2: a 409 with any OTHER error stays the unknown it was (pending) — no re-send', async () => {
  const s = rig({ script: { placeSdkOrder: ['network'], placeSdkStatus: [{ status: 409, json: { error: 'conflict' } }] } });
  const out = await s.api.placeSdk(args(SAVED));
  assert.equal(out.kind, 'sdk_pending', '🔴 F2-OTHER-409: unchanged behaviour');
  await s.api.sdkResend(args(SAVED));
  assert.equal(s.srv.of('placeSdkOrder').length, 1, '🔴 F2-OTHER-409: nothing re-sent');
});
test('F2 / Q-B (advisor 11-12): a NEW card whose token is gone (reload) ⇒ the attempt settled none, the SAME sdk_ order, the card sheet — the next card a NEW attempt_id', async () => {
  let st = null;
  const s = rig({ script: { placeSdkOrder: [async (c) => { await st.create(c.body.order_id); throw new TypeError('Failed to fetch'); }, (c) => PLACED(c.body.order_id)], placeSdkStatus: [(c) => st.answer(c)] } });
  st = realStatus(s.clock);
  assert.equal((await s.api.placeSdk(args(NEW))).kind, 'sdk_resend', 'premise: attempt_unknown');
  const a = s.srv.of('placeSdkOrder')[0].body;
  const api2 = s.reload();
  assert.equal((await api2.sdkStatus(a.order_id)).kind, 'sdk_resend', 'premise: the reloaded page hears the same 409');
  const out = await api2.sdkResend({});   // the token lived in the old page only
  assert.deepEqual([out.kind, out.order_id], ['sdk_reenter_card', a.order_id], '🔴 F2-QB: the card sheet again, on the same order');
  assert.equal(s.srv.of('placeSdkOrder').length, 1, '🔴 F2-QB: nothing re-sent without the card');
  const r = rec(s.storage); assert.ok(r && r.order_id === a.order_id && r.attempt_state === 'none' && r.unresolved === false, '🔴 F2-QB: the attempt settled none, the order kept');
  assert.equal((await api2.placeSdk(args(NEW))).kind, 'placed');
  const b = s.srv.of('placeSdkOrder')[1].body;
  assert.ok(b.order_id === a.order_id && b.attempt_id !== a.attempt_id, '🔴 F2-QB: the same sdk_ order, a NEW attempt_id');
});

// ── D4 F3: the cash switch — a NEW std id + replaces_order_id; the stored inputs never carry the SDK id; the server's replaces answers ──
const switched = (cash) => rig({ script: { placeSdkOrder: [(c) => DECL_OF(c.body.order_id, c.body.attempt_id)], cancelSdkPending: ['network', { status: 200, json: cancelPending(true, true) }], placeSdkStatus: [{ status: 404, json: {} }], createOrder: cash } });
test('F3: after a switch (a reload mid-switch included) the cash order is a NEW std id replacing the sdk_ one; the stored switch inputs carry no order id', async () => {
  const s = switched([OK_CASH_FN]);
  await s.api.placeSdk(args(SAVED));
  const old = s.srv.of('placeSdkOrder')[0].body.order_id;
  assert.equal((await s.api.sdkSwitchToCash(old, { flow: flowOf('cash'), ctx: CTX })).kind, 'sdk_pending', 'premise: the cancel reply was lost');
  const sb = JSON.parse(rec(s.storage).switch_body);
  assert.ok(!('order_id' in sb) && !('replaces_order_id' in sb), `🔴 F3-INPUTS: switch_body is inputs only (${Object.keys(sb).filter((k) => /order_id/.test(k))})`);
  const sw = await s.reload().sdkResolve(old);
  assert.deepEqual([sw.kind, sw.replaces], ['sdk_switched', old], 'premise: the switch completes after the reload');
  const out = await s.reload().place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500, replacesOrderId: old });
  const co = s.srv.of('createOrder')[0].body;
  assert.ok(co.order_id !== old && !co.order_id.startsWith('sdk_') && co.replaces_order_id === old, `🔴 F3-NEW-ID: a NEW std id replacing the sdk_ order (${co.order_id} / ${co.replaces_order_id})`);
  assert.equal(out.kind, 'placed');
});
test('F3: createOrder 409 previous_payment_unresolved ⇒ back to the SDK order\'s status (never an error sheet); the same cash id is sent again once it is safe', async () => {
  const s = switched([{ status: 409, json: { error: 'previous_payment_unresolved' } }, OK_CASH_FN]);
  await s.api.placeSdk(args(SAVED));
  const old = s.srv.of('placeSdkOrder')[0].body.order_id;
  await s.api.sdkSwitchToCash(old, { flow: flowOf('cash'), ctx: CTX }); await s.api.sdkResolve(old);
  const out = await s.api.place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500, replacesOrderId: old });
  assert.deepEqual([out.kind, out.order_id], ['sdk_pending', old], '🔴 F3-UNRESOLVED: the SDK order\'s status again, never an error');
  const first = s.srv.of('createOrder')[0].body.order_id;
  assert.equal((await s.api.place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500, replacesOrderId: old })).kind, 'placed');
  assert.equal(s.srv.of('createOrder')[1].body.order_id, first, '🔴 F3-UNRESOLVED: the SAME cash identity once safe (idempotent)');
});
test('F3: createOrder 503 replaces_unavailable (retryable) ⇒ the normal retry (offline), the same cash identity next', async () => {
  const s = switched([{ status: 503, json: { error: 'replaces_unavailable', retryable: true } }, OK_CASH_FN]);
  await s.api.placeSdk(args(SAVED));
  const old = s.srv.of('placeSdkOrder')[0].body.order_id;
  await s.api.sdkSwitchToCash(old, { flow: flowOf('cash'), ctx: CTX }); await s.api.sdkResolve(old);
  const out = await s.api.place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500, replacesOrderId: old });
  assert.equal(out.kind, 'offline', '🔴 F3-503: the normal retry');
  assert.equal((await s.api.place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500, replacesOrderId: old })).kind, 'placed');
  const [a, b] = s.srv.of('createOrder').map((c) => c.body.order_id);
  assert.equal(b, a, '🔴 F3-503: the same cash identity re-sent');
});

// ── D4 F5: sdkPayStatus PER RESTAURANT (advisor Q2 ruled 11-12) — the REAL sdkPayStatus wrapper (endpoints.js → sdk-pay-flag.js) over the honest RTDB model:
// the request names the restaurant; the answer is memoized per restaurant (read synchronously at first paint) ──
// C-9b r2 (Codex #748, rule 29): answered by the REAL sdkPayStatus wrapper, routed by the headers the client SENT — a member's answer is hers
// only when that wrapper verified her (`auth: 'member'`); the core alone never says so
const payFlag = (restaurants, retry = 120) => { const real = realSdkServer({ clock: { t: at(12) }, members: { [JWT]: 'u_ana' } });
  const ready = real.db.ref('platform_config/sdk_pay').update({ retry_after_s: retry, restaurants });
  return async (c) => { await ready; const r = await real.callHandler('sdkPayStatus', 'GET', c.headers || {}, null, Object.fromEntries(new URL(c.url).searchParams)); return { status: r.status, json: r.json }; }; };
test('F5: sdkPayStatus asks for THIS restaurant; two restaurants are answered and cached independently; the cache reads with no network', async () => {
  const storage = memStorage(), flag = payFlag({ rid_a: true });
  const a = rig({ storage, rid: 'rid_a', script: { sdkPayStatus: [flag] } }), b = rig({ storage, rid: 'rid_b', script: { sdkPayStatus: [flag] } });
  assert.equal(a.api.sdkPayCached(), null, 'premise: nothing cached yet');
  const ra = await a.api.sdkPayStatus(), rb = await b.api.sdkPayStatus();
  assert.equal(new URL(a.srv.of('sdkPayStatus')[0].url).searchParams.get('restaurant_id'), 'rid_a', '🔴 F5-QUERY: the request carries the restaurant\'s own id');
  assert.equal(new URL(b.srv.of('sdkPayStatus')[0].url).searchParams.get('restaurant_id'), 'rid_b', '🔴 F5-QUERY: …each its own');
  assert.deepEqual([ra, rb], [{ available: true, retry_after_s: 120 }, { available: false, retry_after_s: 120 }], 'the server\'s per-restaurant answers');
  const n = a.srv.calls.length + b.srv.calls.length;
  assert.deepEqual([a.reload().sdkPayCached().available, b.reload().sdkPayCached().available], [true, false], '🔴 F5-PER-RID: cached per restaurant, read after a reload');
  assert.equal(a.srv.calls.length + b.srv.calls.length, n, '🔴 F5-SYNC: the cached read makes no request');
});
test('F5: a placement «unavailable» flips ONLY that restaurant\'s cache, until retry_after_s — then unknown (the server decides again)', async () => {
  const storage = memStorage(), flag = payFlag({ rid_a: true, rid_b: true });
  const a = rig({ storage, rid: 'rid_a', script: { sdkPayStatus: [flag], placeSdkOrder: [() => R('unavailable', { retry_after_s: 60 })] } }), b = rig({ storage, rid: 'rid_b', script: { sdkPayStatus: [flag] } });
  await a.api.sdkPayStatus(); await b.api.sdkPayStatus();
  assert.equal((await a.api.placeSdk(args(SAVED))).kind, 'sdk_unavailable', 'premise');
  assert.deepEqual([a.api.sdkPayCached().available, b.api.sdkPayCached().available], [false, true], '🔴 F5-FLIP: only this restaurant');
  a.clock.t += 61e3;
  assert.equal(a.api.sdkPayCached(), null, '🔴 F5-FLIP: past retry_after_s the cached «false» no longer decides');
});

// ── C-9a (BUILD-capp-C9 r3 §3.1–3.4, advisor split 12-05): the card path's cached availability belongs to the IDENTITY that asked —
// keyed by its stamp (`capp:{rid}:sdk_pay:{guest | u:<uid>}`), written only while that identity (stamp + the shell's generation) is
// still the one that asked, by the TWO writers (the status read and a placement's «unavailable»). Answers from the REAL sdkPayStatusCore
const C9_BEA_JWT = (() => { const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'); return `${b({ alg: 'RS256' })}.${b({ sub: 'u_bea', user_id: 'u_bea', exp: Math.floor(at(23) / 1000) })}.sig`; })();
const C9_BEA = { uid: 'u_bea', idToken: null, getIdToken: async () => C9_BEA_JWT };
function rigWho({ script, storage = memStorage(), who = { m: ANA, gen: 0 }, rid = 'rid_a', guestCardOnly = false } = {}) {
  const srv = server(script, storage); const clock = { t: at(12) };
  const make = () => A.createApi({ config: { restaurantId: rid, orderIdPrefix: 'TA', pendingPayKey: 'ta_pending_pay', endpoints: E, hours: OPEN_ALL, sdkCheckout: true, ...(guestCardOnly ? { guestCardOnly: true } : {}) },
    fetch: srv.fetch, storage, now: () => clock.t, sleep: async () => {}, randomBytes: (k) => Uint8Array.from({ length: k }, () => { RNG = (RNG * 1103515245 + 12345) >>> 0; return (RNG >>> 16) & 255; }),
    setInterval: () => 0, clearInterval: () => {}, member: () => who.m, identityGen: () => who.gen });
  return { api: make(), reload: make, srv, storage, clock, who };
}
const sdkPayKeys = (storage) => [...storage._m.keys()].filter((k) => /:sdk_pay/.test(k)).sort();
const deferred = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };
const deferAnswer = (d, answer) => async (c) => { await d.p; return answer(c); };

test('C9-6: each identity reads and writes ONLY its own stamped entry — a guest\'s answer is never a member\'s, nor the reverse', async () => {
  const storage = memStorage(), who = { m: null, gen: 0 };
  const s = rigWho({ storage, who, script: { sdkPayStatus: [payFlag({ rid_a: false })] } });
  assert.equal((await s.api.sdkPayStatus()).available, false, 'premise: the real core answers «false» for this restaurant');
  assert.deepEqual(sdkPayKeys(storage), ['capp:rid_a:sdk_pay:guest'], '🔴 C9-6: the guest\'s answer is stored under the guest stamp');
  who.m = ANA; who.gen++;
  assert.equal(s.api.sdkPayCached(), null, '🔴 C9-6: a stamp\'s entry is never read by another stamp (the member sees no cached answer)');
  assert.equal(s.reload().sdkPayCached(), null, '🔴 C9-6: …nor after a reload');
  who.m = null;
  assert.equal(s.reload().sdkPayCached().available, false, 'the guest still reads her own entry');
});

test('C9-7: a DEFERRED answer for member A that lands after a switch to B writes nothing — the status read AND a placement «unavailable»', async () => {
  { // the status read
    const storage = memStorage(), who = { m: ANA, gen: 1 }, d = deferred();
    const s = rigWho({ storage, who, script: { sdkPayStatus: [deferAnswer(d, payFlag({ rid_a: false }))] } });
    const pending = s.api.sdkPayStatus();
    await new Promise((r) => setImmediate(r));
    who.m = C9_BEA; who.gen++;   // the switch (the shell bumps memberGen at every switch)
    d.open(); const out = await pending;
    assert.equal(out, null, '🔴 C9-7: the late answer is not this identity\'s (returned as no answer: the UI keeps what it has)');
    assert.deepEqual(sdkPayKeys(storage), [], '🔴 C9-7: a late A answer never writes under B (nor under A)');
    assert.equal(s.api.sdkPayCached(), null, 'B\'s seed is unchanged (unknown)');
  }
  { // a placement whose answer is «unavailable» (sdkAnswer → sdkApply)
    const storage = memStorage(), who = { m: ANA, gen: 1 }, d = deferred();
    const s = rigWho({ storage, who, script: { placeSdkOrder: [deferAnswer(d, () => R('unavailable', { retry_after_s: 60 }))] } });
    const pending = s.api.placeSdk(args(SAVED));
    for (let i = 0; i < 5 && !s.srv.of('placeSdkOrder').length; i++) await new Promise((r) => setImmediate(r));
    assert.equal(s.srv.of('placeSdkOrder').length, 1, 'premise: A\'s placement is in flight');
    who.m = C9_BEA; who.gen++;
    d.open(); assert.equal((await pending).kind, 'sdk_unavailable', 'premise: the server said «unavailable»');
    assert.deepEqual(sdkPayKeys(storage), [], '🔴 C9-7: a late A answer never writes under B — the placement\'s «unavailable» included');
  }
  { // control: with no identity change, the placement's «unavailable» IS stored, under the member's stamp
    const storage = memStorage(), who = { m: ANA, gen: 1 };
    const s = rigWho({ storage, who, script: { placeSdkOrder: [() => R('unavailable', { retry_after_s: 60 })] } });
    assert.equal((await s.api.placeSdk(args(SAVED))).kind, 'sdk_unavailable');
    assert.deepEqual(sdkPayKeys(storage), ['capp:rid_a:sdk_pay:u:u_ana'], '🔴 C9-7: the asking member\'s own answer is stored under her stamp');
    assert.equal(s.api.sdkPayCached().available, false);
  }
});

test('C9-8: guest → member → guest during ONE await — the stamp is «guest» again, but the generation moved: the answer is dropped', async () => {
  const storage = memStorage(), who = { m: null, gen: 0 }, d = deferred();
  const s = rigWho({ storage, who, script: { sdkPayStatus: [deferAnswer(d, payFlag({ rid_a: false }))] } });
  const pending = s.api.sdkPayStatus();
  await new Promise((r) => setImmediate(r));
  who.m = ANA; who.gen++; who.m = null; who.gen++;   // admitted, then gone
  d.open();
  assert.equal(await pending, null, '🔴 C9-8: a round-trip identity change drops the answer');
  assert.deepEqual(sdkPayKeys(storage), [], '🔴 C9-8: nothing written');
});

test('C9-12: a guest under card-only (cfg.guestCardOnly) — her read sends no credentials, and her seed reads only `…:sdk_pay:guest`', async () => {
  const storage = memStorage(), who = { m: null, gen: 0 };
  const s = rigWho({ storage, who, guestCardOnly: true, script: { sdkPayStatus: [payFlag({ rid_a: false })] } });
  await s.api.sdkPayStatus();
  const call = s.srv.of('sdkPayStatus')[0];
  assert.equal(Object.keys(call.headers).filter((h) => /^authorization$/i.test(h)).length, 0, '🔴 C9-12: a guest\'s read carries no Authorization');
  assert.doesNotMatch(call.url, /token|Bearer|eyJ/, 'no credential in the URL');
  assert.deepEqual(sdkPayKeys(storage), ['capp:rid_a:sdk_pay:guest'], '🔴 C9-12: a guest reads only the guest entry (written there)');
  // a member's entry on the same device (written by the real writer as that member) is never her seed
  const m = rigWho({ storage, who: { m: ANA, gen: 0 }, script: { sdkPayStatus: [payFlag({ rid_a: true })] } });
  await m.api.sdkPayStatus();
  assert.deepEqual([s.reload().sdkPayCached().available, m.reload().sdkPayCached().available], [false, true], '🔴 C9-12: each seed reads its own stamp');
});

test('C9-17 (Codex #687 P2-2, r3 §3.3): a DESTROYED transport never writes nor answers — its late «false» never replaces a newer mount\'s «true»', async () => {
  { // the status read: the old store unmounts (destroy) while its read is in flight; the NEW mount (same identity, same generation) caches «true»
    const storage = memStorage(), who = { m: ANA, gen: 1 }, d = deferred();
    const old = rigWho({ storage, who, script: { sdkPayStatus: [deferAnswer(d, payFlag({ rid_a: false })), payFlag({ rid_a: true })] } });
    const pending = old.api.sdkPayStatus();
    await new Promise((r) => setImmediate(r));
    old.api.destroy();
    const nu = old.reload();
    assert.equal((await nu.sdkPayStatus()).available, true, 'premise: the new mount\'s real answer is «true», cached');
    d.open();
    assert.equal(await pending, null, '🔴 C9-17: a destroyed instance answers nothing');
    assert.equal(nu.sdkPayCached().available, true, '🔴 C9-17: the destroyed instance\'s late «false» never replaces the new mount\'s «true»');
    assert.deepEqual(sdkPayKeys(storage), ['capp:rid_a:sdk_pay:u:u_ana'], 'one entry, the member\'s');
  }
  { // a placement whose «unavailable» lands after its store was destroyed
    const storage = memStorage(), who = { m: ANA, gen: 1 }, d = deferred();
    const s = rigWho({ storage, who, script: { placeSdkOrder: [deferAnswer(d, () => R('unavailable', { retry_after_s: 60 }))] } });
    const pending = s.api.placeSdk(args(SAVED));
    for (let i = 0; i < 5 && !s.srv.of('placeSdkOrder').length; i++) await new Promise((r) => setImmediate(r));
    assert.equal(s.srv.of('placeSdkOrder').length, 1, 'premise: the placement is in flight');
    s.api.destroy();
    d.open(); await pending.catch(() => null);
    assert.deepEqual(sdkPayKeys(storage), [], '🔴 C9-17: a destroyed instance never writes — the placement\'s «unavailable» included');
  }
});

test('C9-15: the availability has exactly TWO writers — sdkPayStatus and sdkApply — and both pass the identity they captured', () => {
  const src = require('node:fs').readFileSync(new URL('./capp-api.js', import.meta.url), 'utf8');
  const fnRe = /(?:async\s+)?function\s+(\w+)\s*\(/g, fns = []; for (let m; (m = fnRe.exec(src));) fns.push({ at: m.index, name: m[1] });
  const calls = []; const callRe = /memoSdkPay\(([^)]*)\)/g;
  for (let m; (m = callRe.exec(src));) { const before = src.slice(Math.max(0, m.index - 30), m.index); if (/const\s+$/.test(before) || /=\s*$/.test(before)) continue; const f = fns.filter((x) => x.at < m.index).pop(); calls.push({ fn: f && f.name, args: m[1] }); }
  assert.deepEqual(calls.map((c) => c.fn).sort(), ['sdkApply', 'sdkPayStatus'], '🔴 C9-15: two writers, both bound');
  for (const c of calls) assert.match(c.args, /,\s*ident0\s*$/, `🔴 C9-15: ${c.fn} passes the identity captured at its request's start`);
  assert.match(src, /SDK_PAY_RE\s*=\s*\/\^capp:\[\^:\]\+:sdk_pay/, 'ONE exported pattern');
  assert.ok(A.SDK_PAY_RE instanceof RegExp && A.SDK_PAY_RE.test('capp:r:sdk_pay') && A.SDK_PAY_RE.test('capp:r:sdk_pay:guest') && A.SDK_PAY_RE.test('capp:r:sdk_pay:u:x') && !A.SDK_PAY_RE.test('capp:r:sdk_pay_x'), '🔴 C9-15: SDK_PAY_RE matches every stamp and the pre-C-9 key');
});

// ── C-9b (BUILD-capp-C9 r3 §3 steps 5–6, advisor GO 12-08; on S-1's admission): the member's status read carries its Bearer (sdkHeaders'
// member branch — a header, never the URL, never a log), so the server answers HER admission; a member whose token can't be read goes out
// unauthenticated and gets the public answer, which is NEVER stored — a public «false» becomes her DENIAL MARKER (fail closed, no expiry),
// and only her next authenticated answer replaces it. Every answer here is the REAL sdkPayStatus wrapper's (endpoints.js: statusIdentity →
// memberToken → cappEligibleUid → sdkPayStatusCore), routed by the headers the client actually SENT (never preselected).
const c9bStatus = (real) => async (c) => { const r = await real.callHandler('sdkPayStatus', 'GET', c.headers, null, { restaurant_id: new URL(c.url).searchParams.get('restaurant_id') }); return { status: r.status, json: r.json }; };
const c9bReal = (clock) => realSdkServer({ clock, members: { [JWT]: 'u_ana', [C9_BEA_JWT]: 'u_bea' }, rids: ['rid_a'] });
const c9bRestrict = (real, uids) => real.db.ref('platform_config/sdk_pay').update({ admit_mode: 'restricted', admit_uids: uids });
const c9bAuth = (call) => Object.entries(call.headers || {}).filter(([h]) => /^authorization$/i.test(h)).map(([, v]) => v);
const C9B_ANA_NOTOKEN = () => ({ uid: 'u_ana', idToken: null, getIdToken: async () => null });   // her token can't be read (offline SDK, expired, …)
const c9bEntry = (storage, stamp) => { const v = storage.getItem(`capp:rid_a:sdk_pay:${stamp}`); return v == null ? null : JSON.parse(v); };
function c9bRig({ who, storage = memStorage(), guestCardOnly = false } = {}) {
  const clock = { t: at(12) }; const real = c9bReal(clock);
  const s = rigWho({ storage, who, guestCardOnly, script: { sdkPayStatus: [c9bStatus(real)] } });
  s.clock.t = clock.t; return { ...s, real, rclock: clock };
}

test('C9-1: every S-1 status shape parses (never null) — `admission` open / off / operator_only (admitted and refused), and the pre-S-1 shape without it', async () => {
  for (const [label, setup, who, want] of [
    ['open', async () => {}, { m: ANA, gen: 0 }, { available: true, admission: 'open' }],
    ['off', (real) => real.db.ref('platform_config/sdk_pay/restaurants/rid_a').set(null), { m: ANA, gen: 0 }, { available: false, admission: 'off' }],
    ['operator_only, admitted', (real) => c9bRestrict(real, ['u_ana']), { m: ANA, gen: 0 }, { available: true, admission: 'operator_only' }],
    ['operator_only, refused', (real) => c9bRestrict(real, ['u_bea']), { m: ANA, gen: 0 }, { available: false, admission: 'operator_only' }],
  ]) {
    const s = c9bRig({ who });
    await setup(s.real);
    const out = await s.api.sdkPayStatus();
    const sent = await s.srv.of('sdkPayStatus')[0];
    const body = (await c9bStatus(s.real)(sent)).json;
    assert.equal(body.admission, want.admission, `premise (${label}): the real wrapper's shape`);
    assert.ok(out, `🔴 C9-1: every S-1 status shape parses (${label})`);
    assert.equal(out.available, want.available, `🔴 C9-1: every S-1 status shape parses — the availability read (${label})`);
  }
  { // an older server: the global (rid-less) body, exactly as the real core answers it — no `admission`
    const real = c9bReal({ t: at(12) });
    const { sdkPayStatusCore: core } = require('../xpizza-functions/payments/sdk/sdk-pay-flag.js');
    const old = async () => ({ status: 200, json: await core(real.db, undefined) });
    const s = rigWho({ who: { m: null, gen: 0 }, script: { sdkPayStatus: [old] } });
    const out = await s.api.sdkPayStatus();
    assert.ok(out && out.available === true && !('admission' in (await old()).json), '🔴 C9-1: every S-1 status shape parses (the pre-S-1 shape, no admission)');
  }
});

test('C9-2: the operator\'s read carries its Bearer — a cached «false» is replaced by HER authenticated «true», stored under her stamp', async () => {
  const storage = memStorage();
  storage.setItem('capp:rid_a:sdk_pay:u:u_ana', JSON.stringify({ available: false, retry_after_s: 120, at: at(12) }));
  const s = c9bRig({ storage, who: { m: ANA, gen: 0 } });
  await c9bRestrict(s.real, ['u_ana']);
  assert.equal(s.api.sdkPayCached().available, false, 'premise: her cached «false»');
  const out = await s.api.sdkPayStatus();
  const call = s.srv.of('sdkPayStatus')[0];
  assert.deepEqual(c9bAuth(call), [`Bearer ${JWT}`], '🔴 C9-2: the operator\'s read carries its Bearer');
  assert.equal(out.available, true, '🔴 C9-2: the server answered HER admission (operator_only, admitted)');
  assert.deepEqual(sdkPayKeys(storage), ['capp:rid_a:sdk_pay:u:u_ana']);
  assert.equal(c9bEntry(storage, 'u:u_ana').available, true, '🔴 C9-2: her authenticated answer is stored under her stamp');
  assert.equal(s.reload().sdkPayCached().available, true, 'read back after a reload');
});

test('C9-3: a non-operator member and the public, under operator_only — «false» in the status read, the same decision as the placement (S-1 §2.2)', async () => {
  const s = c9bRig({ who: { m: C9_BEA, gen: 0 } });
  await c9bRestrict(s.real, ['u_ana']);
  assert.equal((await s.api.sdkPayStatus()).available, false, 'C9-3: a member not on the list');
  assert.deepEqual(c9bAuth(s.srv.of('sdkPayStatus')[0]), [`Bearer ${C9_BEA_JWT}`], 'her own Bearer was sent');
  const g = c9bRig({ who: { m: null, gen: 0 } });
  await c9bRestrict(g.real, ['u_ana']);
  assert.equal((await g.api.sdkPayStatus()).available, false, 'C9-3: the public');
});

test('C9-18 (advisor 12-08): the Bearer goes ONLY as a header, ONLY for a member — a guest, a guest under card-only, and a member whose token can\'t be read send NO Authorization; no token in any URL or log', async (t) => {
  const logged = []; for (const k of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, k, (...a) => { logged.push(a.map(String).join(' ')); });
  const rows = [['a guest (no session)', { m: null, gen: 0 }, false, []], ['a guest under card-only', { m: null, gen: 0 }, true, []], ['a member whose token can\'t be read', { m: C9B_ANA_NOTOKEN(), gen: 0 }, false, []], ['a member', { m: ANA, gen: 0 }, false, [`Bearer ${JWT}`]]];
  for (const [label, who, guestCardOnly, want] of rows) {
    const s = c9bRig({ who, guestCardOnly });
    await s.api.sdkPayStatus();
    const call = s.srv.of('sdkPayStatus')[0];
    assert.deepEqual(c9bAuth(call), want, `🔴 C9-18: ${label} — ${want.length ? 'its Bearer' : 'no Authorization header'}`);
    assert.equal(Object.keys(call.headers).filter((h) => /^x-sherpa-order-ticket$|^x-firebase-id-token$/i.test(h)).length, 0, `🔴 C9-18: ${label} — no other credential on the status read`);
    assert.ok(!call.url.includes(JWT) && !/token|auth/i.test(new URL(call.url).search), `🔴 C9-18: ${label} — no token in the URL`);
  }
  assert.ok(!logged.some((l) => l.includes(JWT) || l.includes('Bearer')), '🔴 C9-18: no token in any log');
});

test('C9-9: a member whose token can\'t be read — the public «false» is NEVER stored as her answer: it becomes her DENIAL MARKER (replacing a cached «true»), held, with no expiry', async () => {
  const storage = memStorage();
  storage.setItem('capp:rid_a:sdk_pay:u:u_ana', JSON.stringify({ available: true, retry_after_s: 120, at: at(12) }));
  const s = c9bRig({ storage, who: { m: C9B_ANA_NOTOKEN(), gen: 0 } });
  await c9bRestrict(s.real, ['u_ana']);   // she IS the operator — the public answer says nothing about her
  const out = await s.api.sdkPayStatus();
  assert.deepEqual(c9bAuth(s.srv.of('sdkPayStatus')[0]), [], 'premise: unauthenticated (no Authorization)');
  assert.deepEqual(out, { available: false, retry_after_s: 120, held: true }, '🔴 C9-9b: the mount receives «unavailable», held');
  const e = c9bEntry(storage, 'u:u_ana');
  assert.ok(e && e.denied === true && !('available' in e), `🔴 C9-9: the fallback is never stored (her entry is the denial marker, not the public answer: ${JSON.stringify(e)})`);
  assert.deepEqual(sdkPayKeys(storage), ['capp:rid_a:sdk_pay:u:u_ana'], '🔴 C9-9: nothing stored under any other stamp');
  assert.deepEqual(s.reload().sdkPayCached(), { available: false, held: true }, '🔴 C9-9b: a remount after a denied fallback is unavailable at first paint (no `until`)');
  s.clock.t += 3600e3;
  assert.deepEqual(s.reload().sdkPayCached(), { available: false, held: true }, '🔴 C9-9d: a marked member never decays to usable after retry_after');
});

test('C9-9c/9e: while she is marked, ANOTHER public answer never clears it — a public «false» (any retry) or a public «true» reaches her as «unavailable», held; only HER authenticated success replaces the marker', async () => {
  const storage = memStorage(), who = { m: C9B_ANA_NOTOKEN(), gen: 0 };
  const s = c9bRig({ storage, who });
  await c9bRestrict(s.real, ['u_ana']);
  await s.api.sdkPayStatus();
  assert.equal(c9bEntry(storage, 'u:u_ana').denied, true, 'premise: marked');
  await s.real.db.ref('platform_config/sdk_pay/retry_after_s').set(30);
  assert.deepEqual(await s.api.sdkPayStatus(), { available: false, retry_after_s: 30, held: true }, '🔴 C9-9c: a second public denial keeps her held');
  assert.equal(c9bEntry(storage, 'u:u_ana').denied, true, '🔴 C9-9c: only an authenticated success clears the marker');
  await s.real.db.ref('platform_config/sdk_pay').update({ admit_mode: 'open', admit_uids: null });   // the public answer is now «true»
  assert.deepEqual(await s.api.sdkPayStatus(), { available: false, retry_after_s: 30, held: true }, '🔴 C9-9e: a public yes never reaches a marked member');
  assert.equal(c9bEntry(storage, 'u:u_ana').denied, true, '🔴 C9-9e: …and never clears her marker');
  who.m = ANA;   // her token is readable again (same member, same generation)
  await c9bRestrict(s.real, ['u_ana']);
  const ok = await s.api.sdkPayStatus();
  assert.deepEqual(c9bAuth(s.srv.of('sdkPayStatus').at(-1)), [`Bearer ${JWT}`], 'premise: authenticated');
  assert.equal(ok.available, true, 'her own answer');
  assert.deepEqual([c9bEntry(storage, 'u:u_ana').available, 'denied' in c9bEntry(storage, 'u:u_ana')], [true, false], '🔴 C9-9c: her authenticated success replaces the marker');
});

// Codex #748 P2: a Bearer SENT is not a member VERIFIED — the server's resolver falls back to public (200) on a failed or late (1.5 s) verification.
// Only the server's explicit `auth: 'member'` makes an answer hers; anything else is public and takes the marker path
const C9_ANA_BADSIG = JWT.replace(/\.sig$/, '.forged');   // her claims, a signature the server rejects
test('C9-20 (Codex #748 P2): a marked member\'s Bearer that the server could NOT verify (rejected, or timed out at 1.5 s) gets a PUBLIC answer — the marker survives a public «false» and a public «true»; only a server-confirmed member answer lifts it', async () => {
  const storage = memStorage(), who = { m: C9B_ANA_NOTOKEN(), gen: 0 };
  const s = c9bRig({ storage, who });
  await c9bRestrict(s.real, ['u_ana']);
  await s.api.sdkPayStatus();
  assert.equal(c9bEntry(storage, 'u:u_ana').denied, true, 'premise: marked');
  // (1) verification FAILS: her token is readable, sent, and rejected ⇒ the server answers the public «false»
  who.m = { uid: 'u_ana', idToken: null, getIdToken: async () => C9_ANA_BADSIG };
  const r1 = await s.api.sdkPayStatus();
  assert.deepEqual(c9bAuth(s.srv.of('sdkPayStatus').at(-1)), [`Bearer ${C9_ANA_BADSIG}`], 'premise: a Bearer WAS sent');
  assert.equal((await c9bStatus(s.real)(await s.srv.of('sdkPayStatus').at(-1))).json.auth, undefined, 'premise: the real wrapper did not confirm her');
  assert.deepEqual(r1, { available: false, retry_after_s: 120, held: true }, '🔴 C9-20: a rejected Bearer\'s public «false» reaches her held');
  assert.equal(c9bEntry(storage, 'u:u_ana').denied, true, '🔴 C9-20: a rejected Bearer never replaces the marker');
  await s.real.db.ref('platform_config/sdk_pay').update({ admit_mode: 'open', admit_uids: null });   // the public answer is now «true»
  assert.deepEqual(await s.api.sdkPayStatus(), { available: false, retry_after_s: 120, held: true }, '🔴 C9-20: a rejected Bearer\'s public «true» never reaches a marked member');
  assert.equal(c9bEntry(storage, 'u:u_ana').denied, true, '🔴 C9-20: …and never clears the marker');
  // (2) verification TIMES OUT: her real token, the verifier stalled past the 1.5 s deadline ⇒ the public answer (still «true»)
  who.m = ANA; s.real.stallVerify(JWT, true);
  const t0 = Date.now(); const r2 = await s.api.sdkPayStatus();
  assert.ok(Date.now() - t0 >= 1400, 'premise: the server waited out its identity deadline');
  assert.deepEqual(c9bAuth(s.srv.of('sdkPayStatus').at(-1)), [`Bearer ${JWT}`], 'premise: her valid Bearer WAS sent');
  assert.deepEqual(r2, { available: false, retry_after_s: 120, held: true }, '🔴 C9-20: a timed-out verification\'s public «true» reaches her held');
  assert.equal(c9bEntry(storage, 'u:u_ana').denied, true, '🔴 C9-20: a timed-out verification never replaces the marker');
  // (3) only a CONFIRMED member answer lifts it
  s.real.stallVerify(JWT, false); await c9bRestrict(s.real, ['u_ana']);
  const ok = await s.api.sdkPayStatus();
  assert.equal((await c9bStatus(s.real)(await s.srv.of('sdkPayStatus').at(-1))).json.auth, 'member', 'premise: the real wrapper confirmed her');
  assert.equal(ok.available, true, 'her own answer');
  assert.deepEqual([c9bEntry(storage, 'u:u_ana').available, 'denied' in c9bEntry(storage, 'u:u_ana')], [true, false], '🔴 C9-20: a server-confirmed answer replaces the marker');
});

test('C9-21 (Codex #748 P2, server): the status body says `auth: \'member\'` ONLY for a verified eligible member — never for a guest, a rejected or late Bearer, or the rid-less global read; it never carries the uid', async () => {
  const real = c9bReal({ t: at(12) });
  const get = async (headers, q = { restaurant_id: 'rid_a' }) => (await real.callHandler('sdkPayStatus', 'GET', headers, null, q)).json;
  const ok = await get({ authorization: `Bearer ${JWT}` });
  assert.equal(ok.auth, 'member', '🔴 C9-21: a verified member\'s answer is confirmed');
  assert.ok(!JSON.stringify(ok).includes('u_ana'), '🔴 C9-21: the uid never goes out');
  assert.equal((await get({})).auth, undefined, '🔴 C9-21: a guest is never confirmed');
  assert.equal((await get({ authorization: `Bearer ${C9_ANA_BADSIG}` })).auth, undefined, '🔴 C9-21: a rejected Bearer is never confirmed');
  assert.equal((await get({ authorization: `Bearer ${JWT}` }, {})).auth, undefined, '🔴 C9-21: the rid-less global read resolves no identity');
  real.stallVerify(JWT, true);
  assert.equal((await get({ authorization: `Bearer ${JWT}` })).auth, undefined, '🔴 C9-21: a late verification is never confirmed');
});

test('C9-9f: an UNMARKED member\'s public «true» is returned and NOT stored; a guest\'s answers are stored under `guest` as before', async () => {
  const storage = memStorage();
  const s = c9bRig({ storage, who: { m: C9B_ANA_NOTOKEN(), gen: 0 } });
  assert.deepEqual(await s.api.sdkPayStatus(), { available: true, retry_after_s: 120 }, 'the public «true» (open), returned as is');
  assert.deepEqual(sdkPayKeys(storage), [], '🔴 C9-9: the fallback is never stored (a public yes says nothing about this member)');
  const g = c9bRig({ storage, who: { m: null, gen: 0 } });
  await c9bRestrict(g.real, ['u_ana']);
  assert.equal((await g.api.sdkPayStatus()).available, false);
  assert.deepEqual(sdkPayKeys(storage), ['capp:rid_a:sdk_pay:guest'], 'a guest\'s answer: her own entry, unchanged behaviour');
  assert.equal(c9bEntry(storage, 'guest').available, false);
});

// ── Codex capp-d4-client r1 P2-7: placement through the REAL server — intake (exact envelope, a production 20-char card_id), replay,
// admit, finishSdk + the coordinator, the status / cancel cores — with a fake PSP that COUNTS authorizations, and 3a's fence modelled ──
const CARD20 = 'CV4242000000000000AB';
const SAVED20 = { kind: 'saved', card_id: CARD20 };
const CARD20B = 'CB5555000000000000CD';
const JWT_B = (() => { const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'); return `${b({ alg: 'RS256' })}.${b({ sub: 'u_bea', user_id: 'u_bea', exp: Math.floor(at(23) / 1000), b: 1 })}.sig`; })();
const BEA = { uid: 'u_bea', idToken: null, getIdToken: async () => JWT_B };
function realRig({ storage = memStorage(), member = ANA, guestCardOnly = false, privateFields = null, members = { [JWT]: 'u_ana', [JWT_B]: 'u_bea' } } = {}) {
  const clock = { t: at(12) }; const who = { m: member };
  const real = realSdkServer({ clock, privateFields, members, rids: ['rid_a'], cards: { u_ana: { [CARD20]: { token: 'tok_saved_1', brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 } }, u_bea: { [CARD20B]: { token: 'tok_saved_b', brand: 'visa', last4: '5555', exp_month: 12, exp_year: 2030 } } } });
  const calls = [];
  const sdkFetch = real.fetchFor(E, async (url) => { throw new Error(`unscripted ${url}`); });
  // each answer's body is kept as the client read it (c.resp) — a cell can assert what the parser received, not only what it did
  const fetch = async (url, init) => { const c = { url, body: init && init.body ? JSON.parse(init.body) : null }; calls.push(c); const r = await sdkFetch(url, init);
    if (r && typeof r.json === 'function') { const j0 = r.json; r.json = async () => { const v = await j0.call(r); c.resp = v; return v; }; } return r; };
  const make = () => A.createApi({ config: { restaurantId: 'rid_a', orderIdPrefix: 'TA', pendingPayKey: 'ta_pending_pay', endpoints: E, hours: OPEN_ALL, sdkCheckout: true, ...(guestCardOnly ? { guestCardOnly: true } : {}) },
    fetch, storage, now: () => clock.t, sleep: async () => {}, randomBytes: (k) => Uint8Array.from({ length: k }, () => { RNG = (RNG * 1103515245 + 12345) >>> 0; return (RNG >>> 16) & 255; }),
    setInterval: () => 0, clearInterval: () => {}, member: () => who.m });
  const posted = () => calls.filter((c) => c.url.startsWith(E.placeSdkOrder)).map((c) => c.body);
  return { api: make(), reload: make, real, clock, storage, posted, calls, who };
}
test('P2-7: a saved card (a production 20-char card_id) places through the REAL intake + finish + coordinator — ONE authorization, at the stored total', async () => {
  const s = realRig();
  const out = await s.api.placeSdk(args(SAVED20));
  assert.equal(out.kind, 'placed', `🔴 REAL-PLACED: the production intake admits the app's body (${JSON.stringify(out)})`);
  assert.equal(s.real.authorizations(), 1, '🔴 REAL-PLACED: one authorization');
  assert.equal(s.real.psp.calls.find((c) => c.action === 'authorize').amount_cents, 31500, 'at the stored total');
  assert.equal(rec(s.storage), null, 'the record is cleared');
});
test('Codex r1 P1 (the two-hold sequence): A lost and parked before its claim; attempt_unknown; the re-send B refused (extra_not_allowed) ⇒ HELD — the customer\'s next tap never mints; A authorizes ⇒ exactly ONE authorization, ONE sdk_ id', async () => {
  const s = realRig();
  s.real.loseNext(); const releaseA = s.real.pauseGate();
  const first = await s.api.placeSdk(args(SAVED20));
  assert.equal(first.kind, 'sdk_resend', `premise: A's response lost, the order exists without an attempt ⇒ attempt_unknown (${JSON.stringify(first)})`);
  s.real.arm({ extrasRefuseFresh: 'extra_not_allowed', extrasDenied: [{ item: 'Margherita', extra: 'Pepperoni' }] });
  const b = await s.api.sdkResend(args(SAVED20));
  const held = rec(s.storage);
  await s.api.placeSdk(args(SAVED20));   // the customer taps again (the r1 defect: a NEW sdk_ id, a second hold)
  releaseA(); await s.real.settled();
  const fin = await s.api.sdkStatus(s.posted()[0].order_id);
  // the money first: whatever else, ONE authorization and ONE sdk_ order
  assert.equal(s.real.authorizations(), 1, `🔴 P1-ONE-AUTH: exactly one authorization (${s.real.authorizations()})`);
  assert.equal(new Set(s.posted().map((x) => x.order_id)).size, 1, '🔴 P1-ONE-ID: never a second sdk_ id');
  assert.deepEqual([b.kind, b.held], ['sdk_pending', true], `🔴 P1-HOLD: a re-send's refusal proves nothing about A — held (${JSON.stringify(b)})`);
  assert.ok(held && held.sdk === true && held.attempt_state === 'sent' && held.doubt === true, '🔴 P1-HOLD: the attempt stays in flight, in doubt');
  assert.equal(fin.kind, 'placed', 'A placed the order');
});
test('Codex r1 P2-4: a never-created order (status 404) is NOT released on a 404 — after 3 reads over 2 min the cancel; its safe answer fences the id ⇒ a NEW sdk_ id places; the old id stays dead', async () => {
  const s = realRig();
  s.real.arm({ extrasRefuseFresh: 'extra_not_allowed' }); s.real.loseNext();
  const o1 = await s.api.placeSdk(args(SAVED20));
  const old = s.posted()[0];
  assert.equal(o1.kind, 'sdk_pending', '🔴 P2-4: refused before the create, the response lost ⇒ the 404 holds (never a release on one 404)');
  assert.ok(rec(s.storage) && rec(s.storage).order_id === old.order_id, '🔴 P2-4: one 404 never releases');
  s.clock.t += 61e3; assert.equal((await s.api.sdkStatus(old.order_id)).kind, 'sdk_pending', '🔴 P2-4: still held (2 reads)');
  s.clock.t += 61e3; const o3 = await s.api.sdkStatus(old.order_id);
  assert.deepEqual([o3.kind, o3.safe], ['sdk_expired', true], `🔴 P2-4: the window passed ⇒ the cancel's safe answer releases (${JSON.stringify(o3)})`);
  assert.equal(rec(s.storage), null, 'released');
  assert.equal((await s.api.placeSdk(args(SAVED20))).kind, 'placed');
  const nu = s.posted()[1];
  assert.ok(nu.order_id !== old.order_id && SDK_ORDER_ID_RE.test(nu.order_id), '🔴 P2-4-REMINT: a NEW sdk_ id after the release');
  const late = await s.real.fetchFor(E, () => null)(E.placeSdkOrder, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${JWT}` }, body: JSON.stringify(old) });
  const OE = require('../xpizza-functions/order-exists.js');
  assert.deepEqual([late.status, await late.json()], [409, OE.orderExistsBody('closed', old.order_id)], '🔴 P2-4-FENCE (the REAL fence, PLAN-sdk-fence-r1 §2b): a late original with the old id ⇒ 409 order_exists closed');
  assert.equal(s.real.authorizations(), 1, '🔴 P2-4: one authorization');
});
test('Q-B through the REAL server: the budget spent ⇒ a NEW attempt on the SAME order with the record\'s own inputs — ONE authorization', async () => {
  const s = realRig();
  s.real.loseNext(); const releaseA = s.real.pauseGate();
  let out = await s.api.placeSdk(args(NEW));
  for (let i = 0; i < 6 && out.kind === 'sdk_resend'; i++) { s.real.arm({ extrasRefuseFresh: 'extra_not_allowed' }); out = await s.api.sdkResend(args(NEW)); if (out.kind === 'sdk_pending') out = await s.api.sdkStatus(s.posted()[0].order_id); }
  assert.equal(out.kind, 'sdk_reenter_card', `premise: Q-B (${JSON.stringify(out)})`);
  const inputs = s.api.sdkInputs(s.posted()[0].order_id);
  assert.ok(inputs && !('card' in inputs) && !JSON.stringify(inputs).includes('SDK-TOKEN-SECRET'), '🔴 P2-3: the stored inputs carry no card / token');
  assert.deepEqual([inputs.lat, inputs.lng, inputs.tip_cents, inputs.expected_net_cents], [15.5, -88, 2000, 31500], '🔴 P2-3: the economics the order is bound to');
  releaseA(); await s.real.settled();
  const placed = await s.api.sdkStatus(s.posted()[0].order_id);
  const again = placed.kind === 'placed' ? placed : await s.reload().placeSdk(args(NEW));
  assert.equal(again.kind, 'placed', `the order is placed once (${JSON.stringify(again)})`);
  assert.equal(new Set(s.posted().map((x) => x.order_id)).size, 1, '🔴 QB-REAL: one sdk_ order');
  assert.equal(s.real.authorizations(), 1, '🔴 QB-REAL: exactly one authorization');
});

test('Codex r1 P2-5: the SDK order WINS after its cash replacement was refused previous_payment_unresolved ⇒ that never-created cash record is cleaned; not once the cash identity was re-dispatched', async () => {
  const mk = (cash) => rig({ script: { placeSdkOrder: [(c) => DECL_OF(c.body.order_id, c.body.attempt_id)], cancelSdkPending: [{ status: 200, json: cancelPending(true, true) }],
    createOrder: cash, placeSdkStatus: [(c) => PLACED(new URL(c.url).searchParams.get('order_id'))] } });
  const s = mk([{ status: 409, json: { error: 'previous_payment_unresolved' } }]);
  await s.api.placeSdk(args(SAVED)); const x = s.srv.of('placeSdkOrder')[0].body.order_id;
  await s.api.sdkSwitchToCash(x, { flow: flowOf('cash'), ctx: CTX });
  assert.equal((await s.api.place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500, replacesOrderId: x })).kind, 'sdk_pending', 'premise: refused, back to the SDK order');
  assert.equal(rec(s.storage).replaced_unresolved, x, 'premise: the refused cash identity is marked');
  assert.equal((await s.api.sdkStatus(x)).kind, 'placed', 'premise: the SDK order won');
  assert.equal(rec(s.storage), null, '🔴 P2-5: the refused, never-created cash record is gone — the next order starts fresh');
  const n = mk([{ status: 409, json: { error: 'previous_payment_unresolved' } }, 'network']);
  await n.api.placeSdk(args(SAVED)); const x2 = n.srv.of('placeSdkOrder')[0].body.order_id;
  await n.api.sdkSwitchToCash(x2, { flow: flowOf('cash'), ctx: CTX });
  await n.api.place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500, replacesOrderId: x2 });
  await n.api.place({ flow: flowOf('cash'), ctx: CTX, sig: 'sig1', expectedNetCents: 31500, replacesOrderId: x2 });   // re-dispatched: its answer lost
  await n.api.sdkStatus(x2);
  const kept = rec(n.storage);
  assert.ok(kept && kept.order_id !== x2 && kept.replaced_unresolved == null, '🔴 P2-5-GUARD: a re-dispatched cash identity (fate unknown) is never dropped');
});

// ── Codex capp-d4-client r2 (advisor rulings 11-13) ──
test('Codex r2 P1 (the account switch): A parked → B signs in → B is refused LOCALLY (no request); A back ⇒ X resolves by A\'s own status — ONE authorization, never released by B', async () => {
  const s = realRig();
  s.real.loseNext(); const releaseA = s.real.pauseGate();
  assert.equal((await s.api.placeSdk(args(SAVED20))).kind, 'sdk_resend', 'premise: A\'s X parked before its claim, attempt_unknown');
  const x = s.posted()[0].order_id;
  s.who.m = BEA;   // the account switch
  const n0 = s.calls.length; const outs = [];
  for (let i = 0; i < 5; i++) { s.clock.t += 61e3; const k = (await s.api.placeSdk(args({ kind: 'saved', card_id: CARD20B }))).kind; outs.push(k); if (k === 'placed') break; }   // B taps until it places (the r2 client: Y)
  outs.push((await s.api.sdkStatus(x)).kind, (await s.api.sdkResolve(x)).kind);
  const n1 = s.calls.length;
  releaseA(); await s.real.settled();
  s.who.m = ANA;   // A is back
  const fin = await s.api.sdkStatus(x);
  // the money first: ONE authorization (the r2 client — B's 404 window cancels under B's credentials ⇒ releases, B places Y, A places X ⇒ 2)
  assert.equal(s.real.authorizations(), 1, `🔴 R2-P1-ONE-AUTH: exactly one authorization (${s.real.authorizations()})`);
  assert.ok(outs.every((k) => k === 'held_other_account'), `🔴 R2-P1-LOCAL: every B action is refused locally (${outs})`);
  assert.equal(n1, n0, '🔴 R2-P1-LOCAL: B made no request at all');
  assert.equal(fin.kind, 'placed', '🔴 R2-P1: X resolves through A\'s own status once A is back');
});
test('Codex r2 P2-3: a DISPATCHED SDK record is never dropped locally — an item refusal whose cancel failed, and an «unavailable» — kept across a reload past the local expiry; the status route survives', async () => {
  for (const [label, script] of [['item refusal + failed cancel', { placeSdkOrder: [{ status: 409, json: { error: 'extra_not_allowed', lines: [] } }], cancelSdkPending: ['network'], placeSdkStatus: [{ status: 404, json: { error: 'not_found' } }] }],
    ['unavailable', { placeSdkOrder: [() => R('unavailable', { retry_after_s: 120 })], placeSdkStatus: [{ status: 404, json: { error: 'not_found' } }] }]]) {
    const s = rig({ script });
    const o = await s.api.placeSdk(args(SAVED));
    const id = s.srv.of('placeSdkOrder')[0].body.order_id;
    assert.ok(o.kind !== 'placed', `premise (${label})`);
    s.clock.t = at(22, 30);   // past the record's local expiry (the closing time), the member's token still valid
    const api2 = s.reload();
    assert.ok(rec(s.storage) && rec(s.storage).order_id === id, `🔴 R2-P2-3 (${label}): the record survives the local expiry`);
    assert.equal(api2.sdkLive(), id, `🔴 R2-P2-3 (${label}): the reload finds it (its recovery route)`);
    const r = await api2.resolveStatus(id);
    assert.ok(s.srv.of('placeSdkStatus').length >= 1 && r.kind !== 'existing_order', `🔴 R2-P2-3 (${label}): resolved by ITS status, never the generic existing-order sheet (${r.kind})`);
  }
});
test('Codex r2 P2-4 (guest): an absent guest order answers 401 (the REAL status core) — the same window; the cancel WITH the order-bound ticket fences it ⇒ safe ⇒ a NEW sdk_ id; the late original ⇒ 409 closed', async () => {
  const s = realRig({ member: null, guestCardOnly: true });
  const flow = flowOf('online');
  const id = s.api.orderIdForCode({ flow, sdk: true });
  const bodyFor = (oid) => C.orderBody(flow, { ...CTX, orderId: oid });
  const tkFor = async (oid) => { const b = bodyFor(oid); return { ticket: await s.real.issueTicket({ phone: b.customer_phone, orderId: oid, body: b }), order_id: oid, expires_at: at(12, 14), phone: b.customer_phone, phone_key: await s.api.phoneKeyOf(b.customer_phone) }; };
  const tk = await tkFor(id);
  s.real.arm({ extrasRefuseFresh: 'extra_not_allowed' }); s.real.loseNext();
  const o1 = await s.api.placeSdk(args(NEW, { flow, checkoutTicket: tk }));
  assert.equal(o1.kind, 'sdk_pending', '🔴 R2-P2-4: the 401 holds (never a release on one 401)');
  const old = s.posted()[0];
  s.clock.t += 61e3; assert.equal((await s.api.sdkStatus(id, { checkoutTicket: tk })).kind, 'sdk_pending', 'still held');
  s.clock.t += 61e3; const o3 = await s.api.sdkStatus(id, { checkoutTicket: tk });
  assert.deepEqual([o3.kind, o3.safe], ['sdk_expired', true], `🔴 R2-P2-4: the window passed ⇒ the ticket cancel fences the absent order ⇒ safe (${JSON.stringify(o3)})`);
  assert.ok(s.calls.some((c) => c.url.startsWith(E.cancelSdkPending)), 'the cancel was made');
  const id2 = s.api.orderIdForCode({ flow, sdk: true });
  assert.ok(id2 !== id && SDK_ORDER_ID_RE.test(id2), '🔴 R2-P2-4: a NEW sdk_ id');
  assert.equal((await s.api.placeSdk(args(NEW, { flow, checkoutTicket: await tkFor(id2) }))).kind, 'placed');
  const late = await s.real.fetchFor(E, () => null)(E.placeSdkOrder, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Sherpa-Order-Ticket': tk.ticket }, body: JSON.stringify(old) });
  const OE = require('../xpizza-functions/order-exists.js');
  assert.deepEqual([late.status, await late.json()], [409, OE.orderExistsBody('closed', id)], '🔴 R2-P2-4: the late original ⇒ 409 order_exists closed (the guest\'s fence)');
  assert.equal(s.real.authorizations(), 1, '🔴 R2-P2-4: one authorization');
});

// ── asm15 contract (advisor 11-30): 5f's §P placement fields ride the SDK placed answer (index.js:2256: Object.assign(fin.body,
// placementFields(…))) — { pin? } for a capp delivery at / above the PIN threshold, { order_key? } for every capp GUEST order. The REAL
// order-private module (with its whole require closure) and the handler's own mode / header readers are loaded from asm15's tip ──
const { refLoader } = await import('./test/ref-require.mjs');
const ROOT15 = new URL('..', import.meta.url).pathname, P15 = refLoader(ROOT15, '0bccdef54199463c9858eea4d8cf3a4a47becf5c');
const PC = require('./capp-pay-card.js');
const OP15 = P15.require('xpizza-functions/order-private.js'), LA15 = P15.require('xpizza-functions/ledger/alloc-snapshot.js'), CF15 = P15.require('xpizza-functions/client-floor.js');
const privateFields15 = (db, { orderId, record, body, headers, guest, now }) => OP15.placementFields(db, { orderId, record, mode: LA15.modeOf({ sdk: true, body, clientHdr: CF15.readClientHeaders({ headers }) }), guest, now });
test('SDK-PRIV (asm15 §P): a GUEST\'s high-value in-app card delivery through the REAL server + 5f\'s REAL placement fields — the placed answer carrying pin + order_key is ACCEPTED as sent (never rejected into a status re-read that loses them)', async () => {
  const s = realRig({ member: null, guestCardOnly: true, privateFields: privateFields15 });
  const flow = flowOf('online'), x = s.api.orderIdForCode({ flow, sdk: true }), b = C.orderBody(flow, { ...CTX, orderId: x });
  const tk = { ticket: await s.real.issueTicket({ phone: b.customer_phone, orderId: x, body: b }), order_id: x, expires_at: at(12, 14), phone: b.customer_phone, phone_key: await s.api.phoneKeyOf(b.customer_phone) };
  const out = await s.api.placeSdk(args(NEW, { flow, checkoutTicket: tk, expectedNetCents: 200000 }));   // food ≥ L 1,500 (the default threshold)
  const keys = (await s.real.db.ref('order_guest_keys').once('value')).val() || {}, pin = (await s.real.db.ref(`delivery_pins/${x}`).once('value')).val();
  assert.ok(Object.values(keys).some((k) => k && k.order_id === x) && pin && /^\d{4,6}$/.test(String(pin.pin)), `premise: the real server minted the guest key and issued a PIN for ${x} (both ride its 200 answer)`);
  assert.equal(out.kind, 'placed', 'the order is placed');
  // the answer must be ACCEPTED as sent: a rejected one falls back to placeSdkStatus (capp-api :1046), whose body has no §P fields — the
  // once-only order_key and the PIN would be silently lost
  const reread = s.calls.filter((c) => c.url.startsWith(E.placeSdkStatus)).length;
  assert.equal(reread, 0, `🔴 SDK-PRIV: the placed answer carrying the §P fields was rejected — ${reread} status re-read(s); its order_key / pin are lost`);
  // Codex #554 P2: the PARSED placed answer holds both fields, the very ones the server minted (an answer that lost them must fail here)
  const got = s.calls.filter((c) => c.url.startsWith(E.placeSdkOrder) && c.resp).map((c) => PC.readPlacement(c.resp)).find((r) => r.outcome === 'placed') || {};
  assert.ok(got.pin === pin.pin && typeof got.order_key === 'string' && Object.keys(keys).includes(OP15.keyHash(got.order_key)), '🔴 SDK-PRIV-FIELDS: the parsed placed answer carries the minted pin and order_key');
  assert.equal(s.real.authorizations(), 1, 'one authorization');
});

test('SDK-PRIV-CARRY (asm15 §P, Codex #554 P1 → the §P slice): the SDK placed OUTCOME carries the minted pin + order_key to the shell (capp-api :899), exactly as sent', async () => {
  const s = realRig({ member: null, guestCardOnly: true, privateFields: privateFields15 });
  const flow = flowOf('online'), x = s.api.orderIdForCode({ flow, sdk: true }), b = C.orderBody(flow, { ...CTX, orderId: x });
  const tk = { ticket: await s.real.issueTicket({ phone: b.customer_phone, orderId: x, body: b }), order_id: x, expires_at: at(12, 14), phone: b.customer_phone, phone_key: await s.api.phoneKeyOf(b.customer_phone) };
  const out = await s.api.placeSdk(args(NEW, { flow, checkoutTicket: tk, expectedNetCents: 200000 }));
  const keys = (await s.real.db.ref('order_guest_keys').once('value')).val() || {}, pin = (await s.real.db.ref(`delivery_pins/${x}`).once('value')).val();
  assert.equal(out.kind, 'placed', 'premise: placed');
  assert.equal(out.pin, pin && pin.pin, '🔴 SDK-PRIV-CARRY: the outcome carries the PIN the server issued');
  assert.ok(typeof out.order_key === 'string' && Object.keys(keys).includes(OP15.keyHash(out.order_key)), '🔴 SDK-PRIV-CARRY: the outcome carries the minted guest key');
});

// ── Codex capp-d4-client r3 (advisor 11-13): a guest's principal is its ticket PHONE ──
test('Codex r3 P1 (guest phone switch): A\'s original lost BEFORE the create; guest B verifies a ticket for the SAME id ⇒ B refused LOCALLY (zero requests); A\'s ticket resolves X — ONE authorization', async () => {
  const s = realRig({ member: null, guestCardOnly: true });
  const tkFor = async (flow, oid) => { const b = C.orderBody(flow, { ...CTX, orderId: oid }); return { ticket: await s.real.issueTicket({ phone: b.customer_phone, orderId: oid, body: b }), order_id: oid, expires_at: at(12, 14), phone: b.customer_phone, phone_key: await s.api.phoneKeyOf(b.customer_phone) }; };
  const flowA = flowOf('online');
  const x = s.api.orderIdForCode({ flow: flowA, sdk: true });
  const tkA = await tkFor(flowA, x);
  s.real.loseNext(); const releaseA = s.real.pauseGate('intake');
  await s.api.placeSdk(args(NEW, { flow: flowA, checkoutTicket: tkA }));
  const recA = rec(s.storage);
  assert.ok(recA && !JSON.stringify(recA).includes(tkA.phone.replace(/\D/g, '').slice(-8)), '🔴 R3-P1-PII: the record never holds the phone (rule 20)');
  const flowB = flowOf('online'); Object.assign(flowB, { name: 'Beto', phone: '88887777' });
  let tkB = await tkFor(flowB, x);   // guest B, a valid ticket bound to the SAME order id
  const n0 = s.calls.length; const outs = [];
  for (let i = 0; i < 6; i++) {
    s.clock.t += 61e3;
    const k = (await s.api.placeSdk(args(NEW, { flow: flowB, checkoutTicket: tkB }))).kind; outs.push(k);
    if (k === 'placed') break;
    if (k === 'guest_ticket_invalid' || k === 'sdk_expired') tkB = await tkFor(flowB, s.api.orderIdForCode({ flow: flowB, sdk: true }));   // (the r2 client: B re-verifies for its new id)
  }
  const n1 = s.calls.length;
  releaseA(); await s.real.settled();
  const fin = await s.api.sdkStatus(x, { checkoutTicket: tkA });
  assert.equal(s.real.authorizations(), 1, `🔴 R3-P1-ONE-AUTH: exactly one authorization (${s.real.authorizations()})`);
  assert.ok(outs.every((k) => k === 'held_other_account'), `🔴 R3-P1-LOCAL: every guest-B action is refused locally (${outs})`);
  assert.equal(n1, n0, '🔴 R3-P1-LOCAL: guest B made no request at all');
  assert.equal(fin.kind, 'placed', '🔴 R3-P1: X resolves through A\'s own ticket');
  assert.equal(recA.owner, `g:${tkA.phone_key}`, '🔴 R3-P1-KEY: A\'s record is bound to A\'s phone KEY');
});

// ── Codex capp-d4-client r4 (advisor 11-13): a guest ticket WITHOUT a valid phone_key fails CLOSED ──
const FAILING_SUBTLE = { digest: async () => { throw new Error('digest unavailable'); } };
test('Codex r4 P1 (B): guest B\'s ticket carries no phone_key (a failed derivation) ⇒ foreign to A\'s keyed record — refused LOCALLY, zero requests; ONE authorization', async () => {
  const s = realRig({ member: null, guestCardOnly: true });
  const tkFor = async (flow, oid, keyed = true) => { const b = C.orderBody(flow, { ...CTX, orderId: oid }); return { ticket: await s.real.issueTicket({ phone: b.customer_phone, orderId: oid, body: b }), order_id: oid, expires_at: at(12, 14), phone: b.customer_phone, phone_key: keyed ? await s.api.phoneKeyOf(b.customer_phone) : null }; };
  const flowA = flowOf('online');
  const x = s.api.orderIdForCode({ flow: flowA, sdk: true });
  const tkA = await tkFor(flowA, x);
  s.real.loseNext(); const releaseA = s.real.pauseGate('intake');
  await s.api.placeSdk(args(NEW, { flow: flowA, checkoutTicket: tkA }));
  const flowB = flowOf('online'); Object.assign(flowB, { name: 'Beto', phone: '88887777' });
  let tkB = await tkFor(flowB, x, false);   // what a failed derivation handed over (the r4 client)
  const n0 = s.calls.length; const outs = [];
  for (let i = 0; i < 6; i++) {
    s.clock.t += 61e3;
    const k = (await s.api.placeSdk(args(NEW, { flow: flowB, checkoutTicket: tkB }))).kind; outs.push(k);
    if (k === 'placed') break;
    if (k === 'guest_ticket_invalid' || k === 'sdk_expired') tkB = await tkFor(flowB, s.api.orderIdForCode({ flow: flowB, sdk: true }), false);
  }
  const n1 = s.calls.length;
  releaseA(); await s.real.settled();
  const fin = await s.api.sdkStatus(x, { checkoutTicket: tkA });
  assert.equal(s.real.authorizations(), 1, `🔴 R4-P1-ONE-AUTH: exactly one authorization (${s.real.authorizations()})`);
  assert.ok(outs.every((k) => k === 'held_other_account'), `🔴 R4-P1-LOCAL: an unkeyed guest is foreign to every keyed record (${outs})`);
  assert.equal(n1, n0, '🔴 R4-P1-LOCAL: no request');
  assert.equal(fin.kind, 'placed', 'X resolves through A\'s own ticket');
});
test('Codex r4 P1 (A): a digest failure on A\'s OWN first verification ⇒ no ticket (the normal retry); a keyless ticket can never dispatch SDK — nothing recorded as sent, nothing sent', async () => {
  const s = rig({ member: null, guestCardOnly: true, subtle: FAILING_SUBTLE, script: { verifyCheckoutCode: [{ status: 200, json: { ok: true, checkout_ticket: 'ct_' + 'a'.repeat(32) } }] } });
  const id = s.api.orderIdForCode({ flow: flowOf('online'), sdk: true });
  const v = await s.api.verifyCheckoutCode({ phone: '+50499990000', cartFp: 'f'.repeat(64), code: '123456', orderId: id });
  assert.deepEqual([v.ok, v.kind, 'ticket' in v], [undefined, 'offline', false], '🔴 R4-P1-VERIFY: a failed derivation is the normal retry, never a keyless ticket');
  const out = await s.api.placeSdk(args(NEW, { checkoutTicket: { ticket: 'ct_' + 'a'.repeat(32), order_id: id, expires_at: at(12, 10), phone: '+50499990000', phone_key: null } }));
  assert.equal(out.kind, 'guest_ticket_invalid', '🔴 R4-P1-NODISPATCH: a keyless ticket re-verifies');
  assert.equal(s.srv.of('placeSdkOrder').length, 0, '🔴 R4-P1-NODISPATCH: nothing sent');
  const r = rec(s.storage); assert.ok(!r || (Number(r.dispatched) || 0) === 0 && r.sdk !== true, '🔴 R4-P1-NODISPATCH: no SDK record dispatched');
});

// ── Codex capp-d4-client r5 (advisor 11-13) ──
test('Codex r5 P2-a: an SDK record with a MISSING or LEGACY owner (_guest) is never used or released — every entry point answers the recovery sheet, no request (a bounded, visible exit)', async () => {
  for (const legacy of ['_guest', undefined, 'g:?']) {
    const s = rig({ script: { placeSdkOrder: ['network'], placeSdkStatus: ['network'] } });
    await s.api.placeSdk(args(SAVED));
    const r0 = rec(s.storage); const id = r0.order_id;
    if (legacy === undefined) delete r0.owner; else r0.owner = legacy;
    s.storage.setItem(KEY, JSON.stringify(r0));
    const n0 = s.srv.calls.length;
    const api2 = s.reload();
    const outs = [await api2.placeSdk(args(SAVED)), await api2.place(CASH()), await api2.sdkStatus(id), await api2.sdkSwitchToCash(id, { flow: flowOf('cash'), ctx: CTX }), await api2.sdkResolve(id), await api2.sdkResend(args(SAVED))].map((o) => o.kind);
    assert.ok(outs.every((k) => k === 'existing_order'), `🔴 R5-LEGACY (${legacy}): the recovery sheet everywhere (${outs})`);
    assert.equal(s.srv.calls.length, n0, `🔴 R5-LEGACY (${legacy}): no request`);
    assert.equal(rec(s.storage) && rec(s.storage).order_id, id, `🔴 R5-LEGACY (${legacy}): never released`);
  }
});
test('Codex r5 P2-b: the shared SDK authority (sdkHeaders) refuses a keyless guest ticket — no status, no cancel, even with no local record', async () => {
  const s = rig({ member: null, guestCardOnly: true, script: { placeSdkStatus: [{ status: 200, json: placeResp('bank_pending', { order_id: 'sdk_261026-120000-ABCDEFGH', attempt_id: 'x'.repeat(16) }) }], cancelSdkPending: [{ status: 200, json: cancelPending(true, true) }] } });
  const id = 'sdk_261026-120000-ABCDEFGH';
  const tk = { ticket: 'ct_' + 'a'.repeat(32), order_id: id, expires_at: at(12, 10), phone: '+50499990000', phone_key: null };
  assert.equal(rec(s.storage), null, 'premise: no local record');
  await s.api.sdkStatus(id, { checkoutTicket: tk });
  await s.api.sdkSwitchToCash(id, { checkoutTicket: tk, flow: flowOf('online'), ctx: CTX });
  assert.equal(s.srv.of('placeSdkStatus').length + s.srv.of('cancelSdkPending').length, 0, '🔴 R5-HEADERS: a keyless ticket authorizes nothing');
  await s.api.sdkStatus(id, { checkoutTicket: { ...tk, phone_key: GUEST_KEY } });
  assert.equal(s.srv.of('placeSdkStatus').length, 1, 'non-vacuity: the same ticket WITH its key is sent');
});

// ── C-3 saved cards (PLAN-capp-C3-card-removal-r2 §3.2): the module-level transport, ONE bound over the fetch AND the body read ──────
const E3 = { ...E, removeCard: 'https://fn.test/removeCard' };
const answer = (status, body) => async () => ({ status, ok: status >= 200 && status < 300, json: async () => (body instanceof Error ? Promise.reject(body) : body) });
function cardsReal() {
  const clock = { t: at(12) };
  const real = realSdkServer({ clock, members: { [JWT]: 'u_ana', [JWT_B]: 'u_bea' } });
  return { real, fetch: real.fetchFor(E3, async (url) => { throw new Error(`unscripted ${url}`); }), H: { Authorization: `Bearer ${JWT}` } };
}
test('C3-16a: cardsRead / createApi().listCards accept ONLY a 200 object whose cards is an array — anything else, and a hang (12 s), is null', async () => {
  for (const [label, f] of [['{cards:{}}', answer(200, { cards: {} })], ['{cards:null}', answer(200, { cards: null })], ["{cards:'x'}", answer(200, { cards: 'x' })],
    ['a non-object body', answer(200, 'cards')], ['non-JSON', answer(200, new SyntaxError('Unexpected token'))], ['200 without cards', answer(200, {})], ['an array body', answer(200, [])],
    ['a 500', answer(500, { cards: [] })], ['a network error', async () => { throw new TypeError('Failed to fetch'); }]]) {
    assert.equal(await A.cardsRead(f, E3.listCards, {}), null, `🔴 C3-16a: cardsRead accepted ${label}`);
    const s = rig({ script: { listCards: [{ status: 0 }] } });
    const api = A.createApi({ config: { restaurantId: 'rid_a', orderIdPrefix: 'TA', pendingPayKey: 'ta_pending_pay', endpoints: E3, hours: OPEN_ALL, sdkCheckout: true }, fetch: f, storage: s.storage, now: () => s.clock.t, sleep: async () => {}, setInterval: () => 0, clearInterval: () => {}, member: () => ANA });
    assert.equal(await api.listCards(), null, `🔴 C3-16a: createApi().listCards accepted ${label}`);
  }
  assert.deepEqual(await A.cardsRead(answer(200, { cards: [] }), E3.listCards, {}), { cards: [] }, 'a confirmed empty list is accepted');
  const clk = createClock(0); let done = false, out = 'pending';
  A.cardsRead(() => new Promise(() => {}), E3.listCards, {}, { timers: clk }).then((v) => { out = v; done = true; });
  await clk.flush(11_999); assert.equal(done, false, 'premise: still waiting before the bound');
  await clk.flush(1); assert.deepEqual([done, out], [true, null], '🔴 C3-16a: a hung read is not bounded at 12 s');
  const c2 = createClock(0); let o2 = 'pending';
  A.cardsRead(answer(200, new Promise(() => {})), E3.listCards, {}, { timers: c2 }).then((v) => { o2 = v; });
  A.cardsRead(async () => ({ status: 200, ok: true, json: () => new Promise(() => {}) }), E3.listCards, {}, { timers: c2 }).then((v) => { o2 = v; });
  await c2.flush(12_000); assert.equal(o2, null, '🔴 C3-16a: a hung BODY read is not bounded');
});
test('C3-33: cardRemove maps ONLY 200 {removed:true} to removed and 404 to gone — through the REAL handlers; everything else is failed', async () => {
  const r = cardsReal(); const id = await r.real.saveCard('u_ana', { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 }, 'tok_c33');
  assert.equal(await A.cardRemove(r.fetch, E3.removeCard, r.H, 'Z'.repeat(20)), 'gone', '🔴 C3-33: the real 404 (an id never this member\'s) is not «gone»');
  assert.equal((await r.real.callHandler('removeCard', 'GET', r.H, { card_id: id })).status, 405, 'premise: the real wrapper answers 405 to a GET');
  const viaGet = async (url, init) => r.fetch(url, { ...init, method: 'GET' });
  assert.equal(await A.cardRemove(viaGet, E3.removeCard, r.H, id), 'failed', '🔴 C3-33: a 405 is not failed');
  assert.equal(await A.cardRemove(r.fetch, E3.removeCard, { Authorization: 'Bearer nope' }, id), 'failed', '🔴 C3-33: a 401 is not failed');
  for (const [label, f] of [['200 {}', answer(200, {})], ['200 {removed:false}', answer(200, { removed: false })], ['200 non-object', answer(200, 'ok')], ['200 non-JSON', answer(200, new SyntaxError('x'))],
    ['500', answer(500, { error: 'internal' })], ['network', async () => { throw new TypeError('Failed to fetch'); }]])
    assert.equal(await A.cardRemove(f, E3.removeCard, r.H, id), 'failed', `🔴 C3-33: ${label} is not failed`);
  assert.ok(r.real.cardsNode && (await r.real.cardsNode('u_ana')).cards[id], 'premise: nothing above removed the card');
  assert.equal(await A.cardRemove(r.fetch, E3.removeCard, r.H, id), 'removed', '🔴 C3-33: the real 200 {removed:true} is not «removed»');
  const n = await r.real.cardsNode('u_ana');
  assert.ok(!n.cards || !n.cards[id], 'the real node lost the card'); assert.equal(n.removed_ids[id], true, 'removed_ids');
  assert.equal(await A.cardRemove(r.fetch, E3.removeCard, r.H, id), 'removed', 'a repeat is the owner\'s idempotent 200');
  const sent = []; await A.cardRemove(async (u, init) => { sent.push(init); return r.fetch(u, init); }, E3.removeCard, r.H, 'Y'.repeat(20));
  assert.deepEqual([sent[0].method, JSON.parse(sent[0].body)], ['POST', { card_id: 'Y'.repeat(20) }], 'one POST {card_id}');
  const clk = createClock(0); let out = 'pending';
  r.real.holdNext('removeCard'); A.cardRemove(r.fetch, E3.removeCard, r.H, 'X'.repeat(20), { timers: clk }).then((v) => { out = v; });
  await clk.flush(12_000); assert.equal(out, 'failed', '🔴 C3-33: a held remove is not bounded at 12 s');
  const c2 = createClock(0); let o2 = 'pending';
  r.real.holdBody('removeCard'); A.cardRemove(r.fetch, E3.removeCard, r.H, 'X'.repeat(20), { timers: c2 }).then((v) => { o2 = v; });
  await c2.flush(12_000); assert.equal(o2, 'failed', '🔴 C3-33: a held remove BODY is not bounded at 12 s');
});
// C3-13 (PLAN-capp-C3-card-removal-r2, Q4 «no checkout invalidation hook»): a checkout still holding a list that names a card removed in
// Cuenta places it ⇒ the REAL intake refuses (409 saved_card_unavailable) ⇒ sdk_card_unavailable — nothing is authorized
test('C3-13: a stale checkout list placing a card removed through the real removeCard ⇒ the real 409 ⇒ sdk_card_unavailable; zero authorizations', async () => {
  const s = realRig();
  const rm = await s.real.callHandler('removeCard', 'POST', { Authorization: `Bearer ${JWT}` }, { card_id: CARD20 });
  assert.deepEqual([rm.status, rm.json], [200, { removed: true }], 'premise: the real handler removed the card');
  const out = await s.api.placeSdk(args(SAVED20));
  assert.equal(out.kind, 'sdk_card_unavailable', `🔴 C3-13: a removed saved card is not refused as unavailable (${JSON.stringify(out)})`);
  assert.equal(s.real.authorizations(), 0, '🔴 C3-13: a removed saved card was authorized');
});

// Codex #557-9: the SDK rig's server closure is the LANE BASE's tree (test/real-sdk-server.mjs requires the working tree); only its
// injected privateFields closure is asm15-pinned. The equivalence is established here, not claimed: since the rebase onto the deployed
// main (asm15 7d63f41b3), EVERY server module the rig requires is blob-identical to asm15 0bccdef54 — no known difference is left
// (0bccdef54 → 7d63f41b3 changed only an emulator test and the mutants catalogue under xpizza-functions/). A difference is red here.
// ── S-1 (PLAN-capp-S1-admission r4 §2.2 / §3 harness, #666-3): the SAME decoded credentials through the status read (the REAL endpoints.js
// wrapper: memberToken → cappEligibleUid) and the placement (B1 authorize with the REAL attributionUid, then index.js's own customer_uid
// resolution through cappEligibleUid → admit). Under a restriction to u_ana, «eligible» must mean the same thing on both paths.
test('S1-4b: identical credentials produce identical eligibility (status read ≡ placement, per decoded state)', async () => {
  const rows = [
    ['a valid member (customer claim)', { [JWT]: 'u_ana' }, null, true],
    ['a non-customer token for the same uid', { [JWT]: { uid: 'u_ana' } }, null, false],
    ['a handheld token for the same uid', { [JWT]: { uid: 'u_ana', customer: true, handheld: true } }, null, null],
    ['a deleted account (deleted_uids)', { [JWT]: 'u_ana' }, 'deleted_uids/u_ana', false],
    ['a pending deletion (deleting_at)', { [JWT]: 'u_ana' }, 'user_profiles/u_ana/deleting_at', false],
  ];
  for (const [label, members, tomb, want] of rows) {
    const s = realRig({ members });
    await s.real.db.ref('platform_config/sdk_pay').update({ admit_mode: 'restricted', admit_uids: ['u_ana'] });
    if (tomb) await s.real.db.ref(tomb).set(1);
    const sdkFetch = s.real.fetchFor(E, async (url) => { throw new Error(`unscripted ${url}`); });
    const st = await sdkFetch(`${E.sdkPayStatus}?restaurant_id=rid_a`, { method: 'GET', headers: { Authorization: `Bearer ${JWT}` } });
    const available = (await st.json()).available;
    await s.api.placeSdk(args(SAVED20));
    const placed = s.real.authorizations() > 0;
    if (want !== null) assert.equal(available, want, `S1-4b: the status read for ${label}`);
    assert.equal(placed, available, `S1-4b: identical credentials produce identical eligibility (${label}: status ${available}, placed ${placed})`);
  }
});
test('SDK-RIG-PIN (#557-9): the SDK rig\'s server closure = asm15 (every module blob-identical, one exact asm16 blob)', () => {
  const { execFileSync } = require('node:child_process');
  const R = new URL('..', import.meta.url).pathname, blob = (ref, f) => { try { return execFileSync('git', ['rev-parse', `${ref}:${f}`], { cwd: R, encoding: 'utf8' }).trim(); } catch (_) { return null; } };
  const src = require('node:fs').readFileSync(new URL('./test/real-sdk-server.mjs', import.meta.url), 'utf8');
  const mods = [...new Set([...src.matchAll(/require\(`\$\{FN\}([^`]+)`\)/g)].map((m) => m[1]))];
  assert.ok(mods.length >= 15, `premise: the rig's server modules (${mods.length})`);
  // ONE exact known difference (advisor 12-02): asm16 moves the shared fake _honest-rtdb-model.js (5f 5bb3272a4, 3a S5/S8);
  // it is allowed ONLY at asm16's final blob (2e/asm16 cb895797a). Any other blob of it, or of any module, stays red.
  // + ONE exact S8b-L blob (advisor 12-05): payments/sdk/finish.js at 0fc2e0cd8 — the SDK record's frozen snapshot carries the priced lines
  // (v2); test:s8bl-parity proves the SDK path byte-equal to the base f5580bbe8 apart from v2 + lines. Any other blob of it stays red.
  // REPLACED (3a payouts S10, advisor-approved honest-model commit): _honest-rtdb-model.js at its limitToLast blob — limitToLast on an
  // orderByChild query + a second limit refused, proven against the RTDB emulator (test:honest-model-ltl); the rig's own queries are unchanged.
  // REPLACED (3a payouts one-clock, advisor 12-09): its one-clock blob — the ONLY change is an OPTIONAL local-clock hook for a transaction's
  // returned snapshot; SDK-RIG-ONECLOCK below PROVES the rig never sets it and that without it the model is byte-identical to the S10 blob.
  // + capp C-9b S-1 (PLAN-capp-S1-admission r4, 1d9d5ec84; asm18 union): the four modules S-1 edits, each allowed ONLY at its exact S-1 blob.
  // C-9b r2 50147b954: endpoints.js `auth: 'member'` (capp sign-off via the advisor, 12-09: the only diff is sdkPayStatusHttp adding auth:'member' for a
  // verified member; covered by C9-21 (rig + emulator E-S1-4), C9-20, the sdkPayStatus reads cell and mutant c9b-11; no other rig module is stale)
  // REPLACED (asm20, advisor ruling): finish.js 3a4a144b → fcdb3c93f = B5 commit A's ONE added line (a NON-enumerable createdOrder flag on the
  // answer, read only by the pricing shadow); the answer's bytes are unchanged. git diff 3a4a144b fcdb3c93f is that single line.
  // REPLACED BACK (asm21, 2e): B5 commit B (29e64d11f, Codex #745) deletes that line with the shadow it fed (nothing else reads createdOrder),
  // so finish.js returns to 3a4a144b — the blob capp B5-RO (55ba90f34, rides with commit B) pins. The H8 merge had kept main's asm20 pin.
  // REPLACED + ADDED (5f deleted_uids r3, advisor 12-22; Codex #1045/#1046): member-auth.js at its gated-tomb blob (readTomb through the rtdb-gate,
  // TOMB_UNKNOWN, answerTombUnknown, identityDeadline) and delivery/delivery-wire.js at its blob (quoteDeliveryFor's tomb read through readTomb,
  // 2 lines). S1-4b's «deleted account» and «pending deletion» rows stay green on the rig (status read ≡ placement).
  const KNOWN = { '_honest-rtdb-model.js': 'e03bc62cfa5f49da6115c6d6e615e60c0e6734a7', 'payments/sdk/finish.js': '3a4a144b9a1250c6f32d02e6dfbd28ae9ea2a9d4',
    'member-auth.js': 'd25212271f9a9ce38216e68793f40572395f12ac', 'delivery/delivery-wire.js': 'dc6df693a1a5f38718cf7eb1d792d3d301c767fb', 'payments/sdk/cards.js': 'f24d046ee66a7cbbacf9172b8962593c9bfbfd78',
    'payments/sdk/endpoints.js': '39a17c802871bc2d7b6ceba2058c94840448bfac', 'payments/sdk/intake.js': '0ec80148da0154dadff1a32a86b39f90a168e197' };
  const diff = mods.filter((m) => { const h = blob('HEAD', `xpizza-functions/${m}`); return !h || (h !== blob('0bccdef54199463c9858eea4d8cf3a4a47becf5c', `xpizza-functions/${m}`) && h !== KNOWN[m]); });
  assert.deepEqual(diff, [], '🔴 SDK-RIG-PIN: a rig server module differs from asm15 (and from its one known asm16 blob)');
});

// SDK-RIG-ONECLOCK (3a payouts one-clock, advisor 12-09): the proof behind SDK-RIG-PIN's one-clock model blob, as a cell. (1) No rig
// source names the local-clock hook (the token is built at run time, so this cell's own text never matches); (2) WITHOUT the hook the
// new model and the S10 blob it replaced (64eccab78) run one sentinel / transaction / increment / abort / multi-path script to
// BYTE-IDENTICAL results and trees; (3) non-vacuity: WITH the hook the new model's transaction snapshot differs from the stored value.
test('SDK-RIG-ONECLOCK: the rig never sets the local-clock hook; without it the one-clock model = the S10 blob byte for byte', async () => {
  const { execFileSync } = require('node:child_process');
  const fsx = require('node:fs'); const pathx = require('node:path'); const Mod = require('node:module');
  const R = new URL('..', import.meta.url).pathname; const HOOK = ['local', 'Now'].join('');
  for (const f of ['customer-app/test/real-sdk-server.mjs', 'customer-app/capp-api-sdk.test.mjs']) {
    const src = fsx.readFileSync(pathx.join(R, f), 'utf8');
    assert.ok(/makeHonestDb\(/.test(src), `premise: ${f} builds the rig's honest model`);
    assert.ok(!src.includes(HOOK), `🔴 SDK-RIG-ONECLOCK: ${f} names the local-clock hook — the rig's model would no longer equal the S10 blob`);
  }
  const FN = pathx.join(R, 'xpizza-functions', '_honest-rtdb-model.js');
  const m = new Mod(FN); m.filename = FN; m.paths = Mod._nodeModulePaths(pathx.dirname(FN));
  m._compile(execFileSync('git', ['show', '64eccab780bc8f35b5d5bebbfca1cf3a24ce35a2'], { cwd: R, encoding: 'utf8' }), FN);
  const OLD = m.exports.makeHonestDb; const NEW = require(FN).makeHonestDb;
  assert.notEqual(OLD, NEW, 'premise: two distinct model instances');
  const SV = { '.sv': 'timestamp' }; const INC = (n) => ({ '.sv': { increment: n } });
  const script = async (mk) => {
    let t = 1000; const db = mk({ c: { n: 5 } }, { now: () => (t += 7) }); const out = [];
    await db.ref('a').set({ at: SV, k: 1 });
    for (const [p, fn] of [['o/1', (cur) => ({ ...(cur || {}), created_at: SV, hits: INC(2) })], ['o/1', (cur) => (cur ? { ...cur, again: SV, hits: INC(1) } : { first: SV })],
      ['c', (cur) => ({ ...(cur || {}), n: INC(3) })], ['o/1', () => undefined]]) {
      const r = await db.ref(p).transaction(fn); out.push([p, r.committed, r.snapshot ? r.snapshot.val() : null]);
    }
    await db.ref().update({ 'u/1/at': SV, 'u/2': { v: 1 } });
    out.push((await db.ref('o/1').once()).val(), db.root);
    return JSON.stringify(out);
  };
  const [was, now] = [await script(OLD), await script(NEW)];
  assert.ok(/"created_at":\d+/.test(was) && /"hits":\d+/.test(was), `premise: the script resolves sentinels and increments (${was.slice(0, 200)})`);
  assert.equal(now, was, '🔴 SDK-RIG-ONECLOCK: without the hook the one-clock model differs from the S10 blob');
  const db = NEW({}, { now: () => 2000, [HOOK]: () => 1950 });
  const r = await db.ref('x').transaction(() => ({ c: SV }));
  assert.deepEqual([r.snapshot.val().c, db.root.x.c], [1950, 2000], 'non-vacuity: WITH the hook the returned snapshot is the local estimate, the store the server clock');
});

// ── weekend_only (advisor 12-14): the in-app card send's 400 weekend_only is an ITEM refusal like extra_not_allowed — the dispatched
// record is RELEASED through cancelSdkPending (never left live), and the outcome names the dish ──
test('WK-SDK-1 placeSdkOrder 400 weekend_only ⇒ { kind: weekend_only, item }, the SDK record released by its cancel', async () => {
  const { weekendRefusal } = await import('./test/weekend-refusal.mjs');
  const WK = weekendRefusal('Margherita NY');
  const s = rig({ script: { placeSdkOrder: [WK], cancelSdkPending: [{ status: 200, json: cancelPending(true, true) }] } });
  const o = await s.api.placeSdk(args(SAVED));
  assert.deepEqual([o.kind, o.item], ['weekend_only', 'Margherita NY'], `🔴 WK-SDK-KIND (${JSON.stringify(o)})`);
  assert.equal(s.srv.of('cancelSdkPending').length, 1, '🔴 WK-SDK-REL: the dispatched record is cancelled (released), as every item refusal');
  assert.equal(s.api.sdkLive(), null, '🔴 WK-SDK-REL: nothing left live');
});
// Codex #874 P1 (advisor 12-14): placeSdkOrder is the SAME handler as the hosted send (index.js placeSdkApp.use(chargeOnlineApp)), so its
// weekend check also reaches an existing attempt. The release stays safe BY THE SERVER'S FENCE: it happens only on cancelSdkPending's
// safe_to_switch:true (payments/sdk/switch-endpoint.js — durable state read after a create-once cancelled record; a placed order 409
// already_placed; a failed fence 503). An admitted attempt is never safe ⇒ the client HOLDS (sdk_pending), never releases, never re-mints
test('WK-SDK-HELD (Codex #874 P1) weekend_only on an attempt the cancel does NOT clear (409 already_placed / not safe) ⇒ held, the same id, never released', async () => {
  const { weekendRefusal } = await import('./test/weekend-refusal.mjs');
  const WK = weekendRefusal('Margherita NY');
  for (const [what, cancel] of [['already_placed', { status: 409, json: { error: 'already_placed' } }], ['not safe', { status: 200, json: cancelPending(true, false) }]]) {
    const s = rig({ script: { placeSdkOrder: [WK], cancelSdkPending: [cancel] } });
    const o = await s.api.placeSdk(args(SAVED));
    assert.notEqual(o.kind, 'weekend_only', `🔴 ${what}: never the repair gate over a live attempt (WK-SDK-HELD) ${JSON.stringify(o)}`);
    assert.equal(s.srv.of('cancelSdkPending').length, 1, `premise (${what}): the server's cancel was asked`);
    assert.ok(s.api.sdkLive(), `🔴 ${what}: the attempt stays live / held — never released (WK-SDK-HELD)`);
  }
});
