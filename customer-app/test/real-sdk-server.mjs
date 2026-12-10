// TEST-ONLY: the SDK checkout server as PRODUCTION runs it, in-process (Codex capp-d4-client r1 P2-7: never laxer than production).
// placeSdkOrder = chargeOnlineOrder's SDK branch (index.js §A2 B1 → B2 → B4) composed from the REAL cores: intake.authorize (the exact
// envelope, the sdk_ namespace, a 20-char saved card_id), intake.replay (a KNOWN attempt answers), intake.admit (the availability flag),
// finish.finishSdk (create-once order, the binding re-check, the C6 subject, placeOriginal at the STORED total) and the handler's own
// refusal mapping (acquireRefusal: extras-intake / order-exists bodies). placeSdkStatus / cancelSdkPending are their real cores. Money
// goes through the real coordinator to a fake PSP whose authorize calls are COUNTED. The honest RTDB model holds every write.
// What the handler computes from its own pricing reads is fed from the body the client sent: total_cents = the client's
// expected_net_cents (the server quote it stands behind), the fingerprint = the REAL orderFingerprint over (id, total, items_text, tip).
// Controls a cell may use: arm(flags) — the handler's deferred refusal flags for the NEXT request (e.g. { extrasRefuseFresh:
// 'extra_not_allowed' }); pauseGate() — the next finish waits at its gate (after the create-once order, BEFORE any attempt is claimed)
// until release(); loseNext() — the next placeSdkOrder reaches the server but its response is lost (the client sees a network error —
// once that request is parked at a paused gate, or at once); issueTicket() — a guest's REAL checkout ticket record bound to an order id.
// SAVED CARDS (C-3): listCards / removeCard go through the REAL HTTP wrappers (endpoints.js makeHandlers: the method check, the 500 on a
// throw) over the real cores, so 401 / 404 / 405 / 200 are production's. saveCard() writes a card through the real completeVault,
// expire() through the real markExpired. holdNext(name) parks the next request until released; loseAfterCommit(name) lets the real
// handler commit, then the client sees a network error; holdBody(name) answers the status but never resolves json().
// THE FENCE — the REAL one (train asm8 merge obligation, advisor 11-13): payments/sdk/fence.js through the real finishSdk (its read before
// the first write and again right after the create-once order) and the real cancelSdkPendingCore (the fence FIRST, then the re-read by the
// verified owner key; a failed write / read ⇒ 503). The capp lane's line-for-line mirror (fence.js @ ef889136 / switch-endpoint.js @
// 10db81aa) is DELETED — a model can mask the real thing.
// GO-LIVE: production's is index.js's live write (the emulator suite); here it
// writes ONLY the tracking token — the one field the status answer reads before it says «placed» (status.js: «no token yet ⇒ keep polling»).
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const FN = '../../xpizza-functions/';
const { makeHonestDb } = require(`${FN}_honest-rtdb-model.js`);
const { makeAdapter } = require(`${FN}payments/sdk/psp-adapter.js`);
const { makeFakePsp } = require(`${FN}payments/sdk/fake-adapter.js`);
const INTAKE = require(`${FN}payments/sdk/intake.js`);
const { finishSdk } = require(`${FN}payments/sdk/finish.js`);
const { placeSdkStatusCore } = require(`${FN}payments/sdk/status-endpoint.js`);
const { cancelSdkPendingCore } = require(`${FN}payments/sdk/switch-endpoint.js`);
const { attributionUid } = require(`${FN}create-order-build.js`);   // S-1 (#666-3): the REAL attribution predicate, never a permissive stub
const { cappEligibleUid } = require(`${FN}member-auth.js`);          // S-1: THE eligibility step (index.js's card handler resolves customer_uid with it)
const { orderFingerprint } = require(`${FN}pixelpay-charge.js`);
const TIP = require(`${FN}tip.js`);
const EI = require(`${FN}catalog/extras-intake.js`);
const OE = require(`${FN}order-exists.js`);
const DW = require(`${FN}delivery/delivery-wire.js`);
const FENCE = require(`${FN}payments/sdk/fence.js`);
const G = require(`${FN}checkout-guest-lib.js`);
const CARDS = require(`${FN}payments/sdk/cards.js`);
const { makeHandlers } = require(`${FN}payments/sdk/endpoints.js`);
const { createHash } = require('node:crypto');
process.env.OTP_SALT = process.env.OTP_SALT || 'test-salt-'.padEnd(40, 'x');   // the server tests' convention (checkout-guest-gate.test.js:7)
const OTP = require(`${FN}otp-lib.js`);
const { normalizePhone } = require(`${FN}whatsapp.js`);

const NO_FLAGS = Object.freeze({ controlRefuseFresh: false, menuRefuseFresh: false, choiceRefuseFresh: false, extrasRefuseFresh: null, cartBlocked: [], refuseFresh: false, payerRefuseFresh: false });

// members: { [idToken]: uid | decoded } — a uid string is a VALID member ({ uid, customer: true }, the claims a real member token
// carries); an object is an EXPLICIT decoded state (S-1 #666-3: e.g. { uid } a non-customer token) — the verifier hands back exactly it;
// a tombstone is a REAL node (deleted_uids/{uid}, user_private/{uid}/deleted_at, user_profiles/{uid}/deleting_at) seeded by the cell; cards: { [uid]: { [card_id]: { token, brand, last4, exp_month, exp_year } } }; rids: the allowlist
// privateFields (optional): index.js's step AFTER finishSdk (asm15 index.js:2256, 5f's §P placement fields) — on a 200 body, the REAL
// order-private placementFields' answer is merged in, exactly as the handler does; a cell passes asm15's real module (refLoader)
export function realSdkServer({ clock, members = {}, cards = {}, rids = [], pspScript = {}, privateFields = null } = {}) {
  const seedCards = {};
  for (const [uid, cs] of Object.entries(cards)) seedCards[uid] = { cards: Object.fromEntries(Object.entries(cs).map(([id, c]) => [id, { token_hash: `h_${id}`, ...c }])) };
  const db = makeHonestDb({ platform_config: { sdk_pay: { available: true, retry_after_s: 120, restaurants: Object.fromEntries(rids.map((r) => [r, true])) } }, customer_cards: seedCards }, { now: () => clock.t });
  const psp = makeFakePsp(pspScript);
  const decodedOf = (m) => (typeof m === 'string' ? { uid: m, customer: true } : { ...m });
  // C-9b r2 (Codex #748): a stalled verifier (Firebase slow) — `stallVerify(token, true)`: that token's verification never settles
  const stalled = new Set();
  const verifyIdToken = async (t) => { if (stalled.has(t)) return new Promise(() => {}); if (Object.prototype.hasOwnProperty.call(members, t)) return decodedOf(members[t]); throw new Error('auth_invalid'); };
  const deps = { db, psp: makeAdapter(psp.impl), clock: () => clock.t, voidEligible: () => false, ppNamespace: 'sandbox', releaseResources: async () => {},
    goLive: async (dp, id) => { await db.ref(`orders/${id}/tracking_token`).set(`tok_${id.replace(/[^A-Za-z0-9]/g, '').slice(-12)}`); },
    verifyIdToken, isTombstoned: async (uid) => (await db.ref('deleted_uids/' + uid).once('value')).exists(), attributionUid, deadlineMs: 1500,
    normalizePhone, phoneHash: (d) => OTP.phoneHash(d), cartFpFromBody: G.cartFpFromBody };   // the handler's guest intake deps (index.js:1506)
  let armed = { ...NO_FLAGS }; let gate = null; let loseNext = false; let parked = null; const inflight = [];
  const H = makeHandlers(() => deps); const holds = {}; const lose = {}; const bodyHolds = {};
  // the handler's req/res, as the Functions framework hands them (headers by lower-case name, the method, the parsed JSON body)
  async function viaHandler(name, method, headers, body, query) {
    const hh = hdrs(headers); let status = 200, out;
    const req = { method, get: (k) => hh[k.toLowerCase()], body: body || undefined, query: query || {} };
    const res = { set: () => res, type: () => res, status: (c) => { status = c; return res; }, json: (b) => { out = b; return res; }, end: (t) => { out = JSON.parse(t); return res; } };   // end: sdkPayStatus's own path (S-1)
    await H[name](req, res);
    return { status, json: out };
  }
  async function cardsCall(name, method, headers, body) {
    if (holds[name]) { const w = holds[name]; holds[name] = null; await w; }
    const r = await viaHandler(name, method, headers, body);
    if (lose[name]) { lose[name] = false; throw new TypeError('Failed to fetch'); }   // the handler COMMITTED; the response is lost
    if (bodyHolds[name]) { bodyHolds[name] = false; return { status: r.status, ok: r.status >= 200 && r.status < 300, json: () => new Promise(() => {}) }; }
    return { status: r.status, ok: r.status >= 200 && r.status < 300, json: async () => r.json };
  }
  const hdrs = (h) => Object.fromEntries(Object.entries(h || {}).map(([k, v]) => [k.toLowerCase(), v]));

  async function placeSdkOrder(req) {
    const flags = armed; armed = { ...NO_FLAGS };
    const myGate = gate; gate = null;
    const body = JSON.parse(JSON.stringify(req.body || {}));
    const r = { headers: hdrs(req.headers), body };
    const a = await INTAKE.authorize(r, deps);                                                       // B1
    if (a.refuse) return a.refuse;
    // index.js: the member's customer_uid is resolved AGAIN from the token B1 left in x-firebase-id-token, through THE eligibility step
    // (S-1 §2.2: app mode; any failure ⇒ null) — the uid replay and admit receive, exactly as the handler passes them
    let uid = null;
    if (a.kind === 'member') { try { uid = await cappEligibleUid(db, 'app', await verifyIdToken(r.headers['x-firebase-id-token'])); } catch (_) { uid = null; } }
    // a guest's identity is the ticket's (index.js cappGuest.guest: phone + phone_hash) — finish's guestPhoneHash, the order's guest_verified
    const tk = a.kind === 'guest' ? (await db.ref(`checkout_tickets/${G.ticketKey(body.checkout_ticket)}`).once('value')).val() : null;
    const guest = tk ? { phone: tk.phone, phone_hash: tk.phone_hash } : null;
    const rp = await INTAKE.replay(deps, { orderId: body.order_id, attemptId: body.attempt_id, uid, guestPhoneHash: guest ? guest.phone_hash : null });   // B2: a KNOWN attempt
    if (rp) return rp;
    const ad = await INTAKE.admit(deps, { restaurantId: body.restaurant_id, scheduledFor: body.scheduled_for == null ? null : body.scheduled_for, uid });   // S-1: the SAME identity
    if (ad) return ad;
    if (myGate && myGate.at === 'intake') { myGate.mark(); await myGate.wait; }   // pauseIntake(): parked BEFORE finish — the order still absent
    const total = body.expected_net_cents;
    const pendingOrderRecord = { order_id: body.order_id, restaurant_id: body.restaurant_id, status: 'pending_payment', payment_status: 'pending', payment_method: 'online',
      order_type: body.order_type, customer_name: body.customer_name, customer_phone: body.customer_phone, items_text: body.items_text, total: total / 100, total_cents: total,
      created_at: clock.t, ...(uid ? { customer_uid: uid } : {}), ...(guest ? { guest_verified: guest } : {}), ...(TIP.ofBody(body) > 0 ? { tip_cents: TIP.ofBody(body) } : {}) };
    const fin = await finishSdk(deps, {                                                                // B4
      orderId: body.order_id, kind: uid ? 'member' : 'guest', uid, guestPhoneHash: guest ? guest.phone_hash : null, attemptId: body.attempt_id, card: body.card,
      replacesOrderId: body.replaces_order_id == null ? null : body.replaces_order_id, pendingOrderRecord,
      fingerprint: orderFingerprint(body.order_id, total, body.items_text, TIP.extraOf(body)), tipCents: TIP.ofBody(body), nowTs: clock.t, flags,
      runGate: async () => {
        if (myGate && myGate.at !== 'intake') { myGate.mark(); await myGate.wait; }
        return { refuse: null, provenance: null };
      },
      deliveryResume: (o) => DW.deliveryResumeRefusal(db, o, DW.loadPricing(db)),
      answerRefusal: (x) => ({ answer: refusalAnswer(x, body.order_id, flags) }),
    });
    if (!fin.answer && privateFields && fin.status === 200 && fin.body && typeof fin.body === 'object') Object.assign(fin.body, await privateFields(db, { orderId: body.order_id, record: pendingOrderRecord, body, headers: r.headers, guest, now: clock.t }));
    return fin.answer || { status: fin.status, body: fin.body };
  }
  // index.js acquireRefusal, the outcomes a finish can hand it
  function refusalAnswer(acq, orderId, flags) {
    if (acq.outcome === 'item_unavailable') return { status: 400, body: { error: 'item_unavailable', blocked: acq.blocked || [] } };
    if (acq.outcome === 'conflict' && (acq.reason === 'extra_not_allowed' || acq.reason === 'eligibility_unavailable')) {
      const xr = { outcome: acq.reason === 'extra_not_allowed' ? 'denied' : 'unavailable', denied: acq.reason === 'extra_not_allowed' ? (flags.extrasDenied || []) : [] };
      return { status: EI.refusalStatus(xr), body: { ...EI.refusalBody(xr), order_id: orderId } };
    }
    if (acq.outcome === 'conflict') return { status: 409, body: OE.orderExistsBody(acq.reason || 'conflict', orderId) };
    return { status: 409, body: OE.orderExistsBody('closed', orderId) };
  }
  const json = (r) => ({ status: r.status, json: r.body });
  // the fetch the app's createApi takes: routes the SDK endpoints; anything else ⇒ `other` (the cell's own script)
  function fetchFor(E, other) {
    return async (url, init) => {
      const method = (init && init.method) || 'GET', headers = (init && init.headers) || {}, body = init && init.body ? JSON.parse(init.body) : null;
      const u = new URL(url);
      let res = null;
      if (E.listCards && url.startsWith(E.listCards)) return cardsCall('listCards', method, headers, body);
      if (E.removeCard && url.startsWith(E.removeCard)) return cardsCall('removeCard', method, headers, body);
      if (url.startsWith(E.placeSdkOrder)) {
        const lose = loseNext; loseNext = false;
        const p = placeSdkOrder({ headers, body }); inflight.push(p);
        if (lose) { p.catch(() => {}); await Promise.race([p.catch(() => {}), parked || Promise.resolve()]); throw new TypeError('Failed to fetch'); }   // the server goes on; the response is lost
        res = json(await p);
      } else if (url.startsWith(E.placeSdkStatus)) res = json(await placeSdkStatusCore(deps, { headers: hdrs(headers), query: { order_id: u.searchParams.get('order_id') } }));
      else if (url.startsWith(E.cancelSdkPending)) res = json(await cancelSdkPendingCore(deps, { headers: hdrs(headers), body: body || {} }));
      else if (url.startsWith(E.sdkPayStatus)) { const q = u.searchParams.get('restaurant_id'); res = await viaHandler('sdkPayStatus', 'GET', headers, null, q === null ? {} : { restaurant_id: q }); }   // S-1: the REAL wrapper (its identity step)
      if (res) return { status: res.status, ok: res.status >= 200 && res.status < 300, json: async () => res.json };
      return other(url, init);
    };
  }
  return {
    db, psp, deps, fetchFor, fenceKey: FENCE.fenceKey, ownerOf: FENCE.ownerOf,
    // a guest's checkout ticket, as verifyCheckoutCode stores it (checkout-guest-lib ticketRecord), bound to orderId and the body's cart
    issueTicket: async ({ phone, orderId, body }) => {
      const t = G.newTicketId();
      const rec = G.ticketRecord({ phone, phoneHash: OTP.phoneHash(normalizePhone(phone)), rid: body.restaurant_id, cartFp: await G.cartFpFromBody(body), orderId, now: clock.t });
      await db.ref(`checkout_tickets/${G.ticketKey(t)}`).set(rec);
      return t;
    },
    authorizations: () => psp.callCount('authorize'),
    arm: (f) => { armed = { ...NO_FLAGS, ...f }; },
    pauseGate: (at = 'gate') => { let release, mark; const wait = new Promise((r) => { release = r; }); parked = new Promise((r) => { mark = r; }); gate = { wait, mark, at }; return () => release(); },
    loseNext: () => { loseNext = true; },
    settled: () => Promise.allSettled(inflight),
    // a member's card, written by the REAL vault completion (a new save at generation 0); returns its card_id
    saveCard: async (uid, display, token) => {
      const h = createHash('sha256').update(token).digest('hex');
      const r = await CARDS.completeVault(deps, { uid, token, token_hash: h, display, vault_gen: 0 });
      if (r.outcome !== 'created' && r.outcome !== 'reused') throw new Error(`saveCard: ${r.outcome}`);
      return (await db.ref(`customer_cards/${uid}/by_hash/${h}`).once('value')).val();
    },
    expire: (uid, token) => CARDS.markExpired(deps, uid, createHash('sha256').update(token).digest('hex')),
    cardsNode: async (uid) => (await db.ref(`customer_cards/${uid}`).once('value')).val(),
    stallVerify: (t, on) => { if (on) stalled.add(t); else stalled.delete(t); },
    callHandler: (name, method, headers, body, query) => viaHandler(name, method, headers, body, query),   // C-9b: a GET's query (sdkPayStatus's restaurant_id)
    holdNext: (name) => { let release; holds[name] = new Promise((r) => { release = r; }); return () => release(); },
    loseAfterCommit: (name) => { lose[name] = true; },
    holdBody: (name) => { bodyHolds[name] = true; },
  };
}
