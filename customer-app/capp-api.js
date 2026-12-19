// Customer app S2a (PLAN-capp-S2-r4 §5.2) — THE TRANSPORT: quote, the placement identity, cash, card, the hosted-checkout
// return, and recovery. Every quote / createOrder / chargeOnlineOrder call goes through SherpaClient.fetch (§2.4: the X-Client-*
// headers, the money latch, 426 terminal) — a guard pins that no identity endpoint is fetched directly. Brand-agnostic: every
// restaurant difference (id, order-id prefix, stash key, endpoint URLs, hours) is CONFIG — no restaurant literal (guarded).
//
// THE PLACEMENT IDENTITY (r2–r4, Codex P1 #9 / P2): ONE order_id per placement. The unresolved placement is persisted to
// `capp:{restaurant_id}:pending_place` = { order_id, method, body_sig, expected_net_cents, totals, dispatched, unresolved, card,
// admitted, issued, checkout_url, checkout_at, ts, last_send, expires_at } BEFORE the first send. BEFORE EVERY send the record of THAT outgoing identity is re-written and
// re-read (S2a r2 P1 #3): absent, expired or replaced ⇒ the send is STOPPED and the placement goes to recovery; a failed
// write ⇒ no send. A fresh id is minted ONLY when there is no live record, which happens only after a proven-safe outcome
// cleared it (the EXHAUSTIVE list, §5.2) — and every clearing removes the record ONLY if it still holds the resolved order_id
// (S2a r2 P1 #2: an old return / a delayed response never deletes a newer placement):
//   1 cash 200 / idempotent 200 ⇒ placed           5 (S1) cash legacy 409 order_conflict ⇒ cleared, ONE resend on a fresh id
//   2 card paymentStatus paid / scheduled_paid      6 (S2) paymentStatus cancelled / failed ⇒ cleared (the next placement mints)
//   3 card 409 Already paid ⇒ paid_unverified       7 the hard expiry: max(min(closing, ts + 12 h), last_send + 60 min)
//   4 card paymentStatus closed_refunded ⇒ refund sheet (and the pay stash)
//   + a 426 answering the FIRST dispatch with no 202 / admission ever seen (refused before any server write; rule iii below)
// NEVER cleared by a reload, a cart edit / discard, dismissing a sheet, order_exists (any reason), order_context_changed,
// verifying / pending / scheduled_review / the poll timeout, a 403, a network failure or a 5xx. If in doubt, never mint: the
// customer is sent to the existing order. 60 min = the server's hosted-checkout window (HOSTED_TTL_MS, 45 min) + 15 min margin,
// pinned by a test against the real server export.
//
// MONEY WRITES ARE NEVER AUTO-RETRIED (DECISIONS 2026-10-24, S2a r2 P1 #4): createOrder and chargeOnlineOrder are sent ONCE per
// tap. THE DISPATCH RULE (S2a r3, advisor ruling on Codex r2):
//   (i)   BEFORE every send, the confirmed write of that identity records the send: dispatched + 1, unresolved: true (and
//         card: true, sticky, for a charge). A failed write ⇒ no send. A reload or a storage failure mid-flight therefore
//         always finds the send unresolved.
//   (ii)  ONLY a fully parsed, definitive server response moves the record out of unresolved. Anything else — a network error,
//         a 5xx, a 202, a body that cannot be read or parsed, a 200 missing its fields — leaves it unresolved. A card identity
//         with an unresolved send is NEVER charged again: recovery is one poll with the creds, else the recovery sheet. Cash
//         stays available (the customer's «Reintentar» re-sends the SAME id: idempotent server-side, no gateway).
//   (iii) a refusal may CLEAR the record (the 426 floor) ONLY when it answers the FIRST dispatch and no 202 / admission was ever
//         seen; otherwise the identity is kept and the placement goes to recovery.
//   `unresolved` and the economics belong to the CARD send (S2a r4): a cash dispatch never sets or settles `unresolved`, and once a
//   charge was dispatched a cash attempt never overwrites the economics — a cash answer says nothing about the earlier charge.
//   LOCK_INTERRUPTED_CARD (owner policy) additionally refuses cash on an interrupted card order.
// Only quotes (read-only) retry.
// A CHANGED placement never resumes an older checkout at new numbers (S2a r2 P1 #1): the server returns a live checkout at its
// STORED economics before any gate, so when an ISSUED card placement's economics (cartSig or the expected net) differ, the
// existing placement is resolved first; still live ⇒ it is RESUMED through the STORED credentials only — a redirect to the
// stored checkout URL (while inside its hosted window) showing the ORIGINAL economics; nothing is re-sent (a re-send could
// meet an expired attempt and mint a fresh checkout at the old pin). No usable credentials ⇒ the recovery sheet.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CappApi = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  // ── the member token: ONE predicate, ONE setter (Codex promo r2 P2-A + r3) ──
  // tokenUsable(m, now) — the token the transport attaches as x-firebase-id-token, or null: a non-empty JWT whose `exp` is later than
  //   now + TOKEN_SKEW_MS (only the exp claim is read; never the signature — the server verifies). The promo claim («Envío gratis», the
  //   member state of the pill) reads THE SAME function, so the screen and the header can never disagree; no usable token ⇒ the server
  //   prices a guest ⇒ the screen claims nothing.
  // acceptToken(m, t, now) — the ONLY way a fresh token reaches a member: a usable one is stored and the member's identity-guarded
  //   onTokenChange(m) fires (the shell patches Inicio + the store in place); an unusable one is refused.
  const TOKEN_SKEW_MS = 60 * 1000;
  const TOKEN_MAX_AHEAD_MS = 48 * 3600 * 1000;   // plausibility (Codex promo r4 #4): an ID token lives 1 h; anything past now + 48 h is refused
  const B64URL = /^[A-Za-z0-9_-]+$/;
  const segJson = (seg) => {
    const b = seg.replace(/-/g, '+').replace(/_/g, '/'), pad = b + '==='.slice((b.length + 3) % 4);
    const v = JSON.parse(typeof atob === 'function' ? atob(pad) : Buffer.from(pad, 'base64').toString('binary'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  };
  // the payload of a STRUCTURALLY valid JWT — the ONE structure rule every token read goes through (6c, DECISIONS:5643) — FAIL CLOSED:
  // exactly three non-empty base64url segments, header and payload JSON objects; anything else ⇒ null
  function jwtPayload(t) {
    if (typeof t !== 'string' || !t) return null;
    const parts = t.split('.'); if (parts.length !== 3 || !parts.every((p) => p && B64URL.test(p))) return null;
    try { return segJson(parts[0]) ? segJson(parts[1]) : null; } catch (_) { return null; }
  }
  // the exp, ms: a finite integer whose ms value is finite; anything else ⇒ null (unusable)
  function tokenExpMs(t) {
    const pl = jwtPayload(t), exp = pl && pl.exp;
    return typeof exp === 'number' && Number.isInteger(exp) && Number.isFinite(exp * 1000) ? exp * 1000 : null;
  }
  // the user a token NAMES (Codex #193): its `sub` — and `user_id`, when present, must agree; anything else ⇒ null. A consistency check on
  // our own token at the sink (never trust: the server verifies the signature)
  function tokenUid(t) {
    const pl = jwtPayload(t), s = pl && pl.sub;
    return typeof s === 'string' && s && (pl.user_id === undefined || pl.user_id === s) ? s : null;
  }
  function tokenUsable(m, now) {
    const t = m && typeof m.idToken === 'string' && m.idToken ? m.idToken : null; if (!t) return null;
    const e = tokenExpMs(t), n = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
    return e !== null && e > n + TOKEN_SKEW_MS && e <= n + TOKEN_MAX_AHEAD_MS ? t : null;
  }
  function acceptToken(m, t, now) {
    if (!m || typeof m !== 'object' || !tokenUsable({ idToken: t }, now)) return false;
    if (m.idToken === t) return true;
    try { m.idToken = t; } catch (_) { return false; }
    if (typeof m.onTokenChange === 'function') { try { m.onTokenChange(m); } catch (_) {} }
    return true;
  }

  const HOSTED_CHECKOUT_MS = 45 * 60 * 1000;             // the server's hosted-checkout window (HOSTED_TTL_MS, pinned by a test)
  const CAPP_SEND_GRACE_MS = HOSTED_CHECKOUT_MS + 15 * 60 * 1000;
  // POLICY (advisor ruling 2026-10-26, Codex r4): an interrupted card payment LOCKS its order in the app — no card AND no cash
  // attempt on it, only recovery, until it resolves or the record expires. `false` (cash stays available) is NOT safe today: the
  // server's cash absence-check and write are not atomic against a still-running card acquisition (payments backlog, beside
  // DECISIONS:2306); flip only once that server-side exclusion lands. The lock-off path stays tested for that day.
  const LOCK_INTERRUPTED_CARD = true;
  const MAX_PLACEMENT_MS = 12 * 60 * 60 * 1000;
  const MAX_TRIES = 3;                                   // READ-ONLY calls only (the quote): 2 retries, 1.5 s then 3 s
  const BACKOFF_MS = (attempt) => attempt * 1500;
  const IN_PROGRESS_TRIES = 8;                           // 202 in_progress: re-send the SAME identity, bounded
  const SDK_MAX_RESENDS = 3;                             // D4 F2: re-sends of ONE attempt after 409 attempt_unknown, then Q-B (a card again)
  const SDK_ABSENT_READS = 3, SDK_ABSENT_MS = 2 * 60 * 1000;   // Codex r1 P2-4: status 404s (no order) for this long ⇒ the cancel, never a re-mint
  const POLL_DEADLINE_MS = 90000, POLL_EVERY_MS = 2500;  // the forms' return cadence
  const CANCEL_CHECK_MS = 5000;                          // the forms' single bounded check on a cancel return
  const ID_CHARS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';   // the forms' genOrderId suffix charset
  const SDK_NS = 'sdk_';                                 // D4 F1: the SDK order-id namespace prefix (the server's SDK_ORDER_ID_RE)
  const nsOfId = (id) => (typeof id === 'string' && id.indexOf(SDK_NS) === 0 ? 'sdk' : 'std');
  const PAID_STATES = new Set(['paid', 'scheduled_paid']);
  const CONFIRMING_STATES = new Set(['verifying', 'pending', 'scheduled_review']);
  const pad2 = (n) => String(n).padStart(2, '0');
  // C-3 saved cards (PLAN-capp-C3-card-removal-r2 §3.2): ONE timer bounds the whole exchange — the fetch AND the body read. On expiry the
  // call settles once ({ network: true }); whatever arrives later is dropped here. A member's list read and the remove share it
  const CARDS_MS = 12000;
  function cardsExchange(fetchFn, url, init, { timeoutMs = CARDS_MS, timers } = {}) {
    const T = timers || { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (h) => clearTimeout(h) };
    return new Promise((resolve) => {
      let done = false, h = null;
      const settle = (v) => { if (done) return; done = true; if (h !== null) T.clearTimeout(h); resolve(v); };
      h = T.setTimeout(() => settle({ network: true }), timeoutMs);
      (async () => { const r = await fetchFn(url, init); let j = null; try { j = await r.json(); } catch (_) { j = null; } return { status: r.status, json: j && typeof j === 'object' && !Array.isArray(j) ? j : null }; })()
        .then(settle, () => settle({ network: true }));
    });
  }
  // GET listCards ⇒ { cards: [...] } only on a 200 object whose cards is an array (today's acceptance rule); anything else ⇒ null
  async function cardsRead(fetchFn, url, headers, o) {
    const r = await cardsExchange(fetchFn, url, { method: 'GET', headers: { 'Content-Type': 'application/json', ...(headers || {}) } }, o);
    return !r.network && r.status === 200 && r.json && Array.isArray(r.json.cards) ? r.json : null;
  }
  // POST removeCard { card_id } ⇒ 'removed' (exactly 200 { removed: true }) | 'gone' (404: never this member's, or already gone) | 'failed'
  async function cardRemove(fetchFn, url, headers, cardId, o) {
    const r = await cardsExchange(fetchFn, url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(headers || {}) }, body: JSON.stringify({ card_id: cardId }) }, o);
    if (r.network) return 'failed';
    if (r.status === 404) return 'gone';
    return r.status === 200 && r.json && r.json.removed === true ? 'removed' : 'failed';
  }

  // ── config: { restaurantId, orderIdPrefix, pendingPayKey, endpoints: { quoteOrder, createOrder, chargeOnlineOrder, paymentStatus },
  //             hours } — all DATA from the host's store config
  function createApi(opts) {
    const o = opts || {};
    const cfg = o.config || {};
    const C = o.CappCheckout || (root && root.CappCheckout) || require('./capp-checkout.js');
    const CQ = o.createConfirmQuote || (root && root.createConfirmQuote) || require('./capp-confirm-quote.js').createConfirmQuote;
    // the checkout arrival window (owner 12-13; 2f WIRE-promise-window): the ONE reader (capp-arrival.js) — only under the dark runtime
    // flag promiseWindow (package-capp's PROMISE_GATE); absent ⇒ no read, no promise_token, no window on an outcome (today's bytes)
    const PW_EP = cfg.promiseWindow && typeof cfg.promiseWindow.endpoint === 'string' && cfg.promiseWindow.endpoint ? cfg.promiseWindow.endpoint : null;
    const AR = PW_EP ? (o.CappArrival || (root && root.CappArrival) || require('./capp-arrival.js')) : null;
    // the forms' canonical wrapper (pselfupdate-wrapper-lint): the page loads sherpa-client.js first, so the fallback arm is dead
    function sherpaFetch(u, o){ var S = root && root.SherpaClient; return (S && typeof S.fetch === 'function') ? S.fetch(u, o) : fetch(u, o); }
    const sfetch = o.fetch || sherpaFetch;
    const storage = o.storage || (() => { try { return root.localStorage; } catch (_) { return null; } })();
    const now = o.now || (() => Date.now());
    const sleep = o.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    // the cancel return's single bounded check: its OWN timer (a backoff sleep must never shorten it)
    const timeout = o.timeout || ((ms) => new Promise((r) => { const h = setTimeout(r, ms); if (h && typeof h.unref === 'function') h.unref(); }));
    const cryptoApi = (root && root.crypto) || (typeof globalThis !== 'undefined' ? globalThis.crypto : null);
    const subtle = o.subtle || (cryptoApi && cryptoApi.subtle) || null;   // injectable (a digest failure is a tested path: Codex r4 P1)
    const randomBytes = o.randomBytes || ((n) => { const b = new Uint8Array(n); cryptoApi.getRandomValues(b); return b; });
    const memberOf = typeof o.member === 'function' ? o.member : () => o.member || null;
    let dead = false;   // destroy() (its store unmounted): this instance never again accepts or sends a member token
    // Codex #489: THE one predicate — may a credential of member `m` still be accepted or SENT? Read at every await boundary and at the
    // final SYNCHRONOUS dispatch of every member-token transport (post, lastTip, sdkCall): a teardown after the token resolved sends nothing
    const live = (m) => !dead && memberOf() === m;
    const memberAuth = new WeakMap();   // an SDK headers object → the member whose Bearer it carries (sdkHeaders writes, sdkCall reads)
    const lockInterruptedCard = typeof o.lockInterruptedCard === 'boolean' ? o.lockInterruptedCard : LOCK_INTERRUPTED_CARD;
    const cq = o.confirmQuote || CQ({ now, setInterval: o.setInterval, clearInterval: o.clearInterval, requote: o.requote });
    const PLACE_KEY = `capp:${cfg.restaurantId}:pending_place`;
    const PAY_KEY = cfg.pendingPayKey;
    const E = cfg.endpoints || {};
    // S7a-1 (PLAN-capp-S7a r3/r3.1): HOSTED by the multi-store shell ⇔ the shell supplies the per-store cart snapshot key and the
    // completion-marker key. Absent (direct link, every S1-S4 suite) ⇒ every path below is the S2 path, unchanged.
    const CART_KEY = cfg.cartKey || null, PLACED_KEY = cfg.placedKey || null;
    const HOSTED = !!(CART_KEY && PLACED_KEY);
    // Codex r1 P1-1: page latches (hosted). markerSuspect ⇒ an UNVERIFIED marker could not be removed: no placement this page.
    // Codex r2 P1-1 / New 1: purchased = cart_gen → order_id of every PURCHASED cart this page has seen a placed marker for —
    // recorded BEFORE any removal step (a partial reconciliation keeps it; a restart re-derives it from the marker, which stays
    // until its removal is verified). A cart of THAT generation is never dispatched again; a new cart (a new gen) places normally.
    let markerSuspect = false;
    const purchased = new Map();

    // ── storage (every access guarded: unavailable storage reads as empty and refuses writes) ──
    const readJSON = (k) => { try { const v = storage && storage.getItem(k); return v ? JSON.parse(v) : null; } catch (_) { return null; } };
    const writeJSON = (k, v) => { try { if (!storage) return false; const s = JSON.stringify(v); storage.setItem(k, s); return storage.getItem(k) === s; } catch (_) { return false; } };
    const removeKey = (k) => { try { if (storage) storage.removeItem(k); } catch (_) {} };
    // S7a-1 r3 §1.5: FAILURE-AWARE variants, used ONLY by the hosted reconciliation / freeze / handoff paths (the helpers above are
    // unchanged): a read error or unparseable value is NOT absence; a write is verified byte for byte; a removal is verified absent
    function readStrict(k) {
      try { if (!storage) return { ok: false }; const v = storage.getItem(k); if (v === null || v === undefined) return { ok: true, value: null }; return { ok: true, value: JSON.parse(v) }; } catch (_) { return { ok: false }; }
    }
    function writeStrict(k, v) { try { if (!storage) return false; const s = JSON.stringify(v); storage.setItem(k, s); return storage.getItem(k) === s; } catch (_) { return false; } }
    function removeStrict(k) { try { if (!storage) return false; storage.removeItem(k); return storage.getItem(k) === null; } catch (_) { return false; } }
    const newGen = () => { const b = randomBytes(8); let r = ''; for (const x of b) r += ID_CHARS[x % 32]; return r; };

    // ── the order id: the forms' genOrderId scheme (prefix + yymmdd-hhmmss + 8 CSPRNG chars), on the injected clock ──
    // D4 F1: an SDK card order lives in the server's `sdk_` NAMESPACE (payments/sdk/order-id.js: placeSdkOrder admits only it, every other
    // creator refuses it) — ns 'sdk' swaps the restaurant prefix for SDK_NS; same clock, same CSPRNG, same charset
    function genOrderId(ns) {
      const d = new Date(now());
      const b = randomBytes(8); let r = ''; for (const x of b) r += ID_CHARS[x % 32];
      return `${ns === 'sdk' ? SDK_NS : cfg.orderIdPrefix}${String(d.getFullYear()).slice(-2)}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}-${r}`;
    }

    // ── the placement record ──
    function expiresAtOf(ts, lastSend) {
      const closing = C.closingAt(cfg.hours, new Date(ts));
      const inner = closing === null ? ts + MAX_PLACEMENT_MS : Math.min(closing, ts + MAX_PLACEMENT_MS);
      return Math.max(inner, lastSend + CAPP_SEND_GRACE_MS);
    }
    // every read checks the expiry first: past it the record is deleted and the placement counts as resolved
    function readPlace() {
      const r = readJSON(PLACE_KEY);
      if (!r || typeof r !== 'object' || typeof r.order_id !== 'string' || !Number.isFinite(r.expires_at)) { if (r !== null) removeKey(PLACE_KEY); return null; }
      if (now() >= r.expires_at && !sdkUnresolved(r)) { removeKey(PLACE_KEY); return null; }   // Codex r1 P2-8: never an SDK attempt still in doubt
      return r;
    }
    // an SDK placement whose money is still in doubt (an attempt in flight, or a cash switch waiting for safe_to_switch) — kept past the
    // legacy closing / 12-h expiry until an AUTHORITATIVE answer resolves it (contract §4: elapsed time never decides)
    // Codex r2 P2-3 (advisor): a DISPATCHED SDK placement is never dropped by the local expiry — it lives until an authoritative end
    // (placed, or safe_to_switch:true): its server order may still hold or take money, and its status / cancel route must survive reloads
    function sdkUnresolved(r) { return !!r && r.sdk === true && (Number(r.dispatched) > 0 || r.attempt_state === 'sent' || r.switch_intent === true); }
    // a clearing outcome removes the record ONLY while it still holds THAT order (a newer placement is never deleted)
    function clearPlace(id) {
      const r = readJSON(PLACE_KEY);
      if (r && typeof r === 'object' && r.order_id === id) removeKey(PLACE_KEY);
    }
    // S7a-1 r3 §1.6: a placement ENDS (placed / released) ⇒ hosted: the verified completion marker FIRST, then the guarded clear;
    // a failed marker keeps the lock (recovery retries) and returns false — the caller keeps every piece of recovery evidence.
    // Not hosted ⇒ exactly clearPlace(id).
    // Codex r1 P1-4: the generation comes ONLY from THIS order's own evidence (its record, its stash — never the current cart,
    // never null). No evidence of this order on file ⇒ nothing of it is left to settle (a late answer for an order already
    // reconciled): nothing written, nothing cleared. Another order's marker is FINISHED first (reconciled), never overwritten.
    function resolvePlace(id, outcome) {
      if (!HOSTED) { clearPlace(id); return true; }
      const pr = readStrict(PLACE_KEY), ps = readStrict(PAY_KEY);
      if (!pr.ok || !ps.ok) return false;
      const r = pr.value && pr.value.order_id === id ? pr.value : null, s = ps.value && ps.value.order_id === id ? ps.value : null;
      const gen = (r && typeof r.cart_gen === 'string' && r.cart_gen) || (s && typeof s.cart_gen === 'string' && s.cart_gen) || null;
      if (!gen) return !r && !s;   // evidence without a generation ⇒ held (the freeze stays, §1.4)
      const m = readStrict(PLACED_KEY); if (!m.ok) return false;
      if (m.value && m.value.order_id !== id && !reconcile().ok) return false;
      // an UNVERIFIED marker never drives reconciliation: removed fail-closed (P1-1) — an unremovable one latches this page
      if (!writeStrict(PLACED_KEY, { order_id: id, cart_gen: gen, outcome, at: now() })) { if (!removeStrict(PLACED_KEY)) markerSuspect = true; return false; }
      clearPlace(id);
      return true;
    }
    // Codex r1 P1-2: an end whose marker did not land is reported UNSETTLED (the shell never treats it as terminal)
    const settledOf = (ok) => (ok ? {} : { unsettled: true });
    const fail = (code) => { const e = new Error(code); e.code = code; return e; };
    // a live record is re-written for THIS outgoing identity, then re-read: absent / expired / replaced ⇒ placement_lost
    function patchPlace(id, fields) {
      const r = readPlace();
      if (!r || r.order_id !== id) throw fail('placement_lost');
      Object.assign(r, typeof fields === 'function' ? fields(r) : fields || {});
      if (!writeJSON(PLACE_KEY, r)) throw fail('placement_write_failed');
      const back = readPlace();
      if (!back || back.order_id !== id) throw fail('placement_lost');
      return back;
    }
    // BEFORE EVERY send (rule i): the send itself — dispatched + 1, unresolved — with `last_send` (and the expiry it extends),
    // persisted and re-read for the specific outgoing identity
    function confirmSend(id, method, fields) {
      const t = now();
      return patchPlace(id, (cur) => ({ ...(fields || {}), dispatched: (Number(cur.dispatched) || 0) + 1, ...(method === 'online' ? { unresolved: true } : {}), card: cur.card === true || method === 'online',
        last_send: t, expires_at: expiresAtOf(cur.ts, t) }));
    }
    // rule ii: a definitive answer moves the record out of unresolved (a failed write leaves it unresolved — the safe side)
    const settle = (id) => { try { patchPlace(id, { unresolved: false }); } catch (_) {} };
    // a fresh record (a new id) — only when there is no live one; `ns` = the namespace of the tender that will dispatch it (D4 F1)
    function mintPlace(method, p, ns, carry) {
      const t = now();
      // the namespace IS the id's prefix (nsOfId): no second field to drift; a std record stays byte-identical to the base
      const r = { order_id: genOrderId(ns), method, ...(carry || {}), body_sig: p.sig == null ? null : String(p.sig), expected_net_cents: num(p.expectedNetCents),
        totals: p.totals || null, dispatched: 0, unresolved: false, card: false, admitted: false, issued: false, ts: t, last_send: t, expires_at: expiresAtOf(t, t) };
      if (!writeJSON(PLACE_KEY, r)) throw fail('placement_write_failed');
      return r;
    }
    const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
    // D4 F1 — THE namespace rule, before ANY dispatch: the live record when its id is in the tender's namespace; an UNDISPATCHED record in
    // the other namespace is re-minted (today's fresh-mint transition; its cart generation carried, so the freeze moves to the new id); a
    // DISPATCHED one is never re-minted — returned as is (the callers resolve a dispatched record by its own status before this point)
    function placeFor(method, p, ns) {
      const live = readPlace();
      if (!live) return mintPlace(method, p, ns);
      if (nsOfId(live.order_id) === ns || Number(live.dispatched) > 0) return live;
      return mintPlace(method, p, ns, typeof live.cart_gen === 'string' && live.cart_gen ? { cart_gen: live.cart_gen } : null);
    }
    // S4 (Codex r1 #2): identities whose send got a DEFINITIVE answer this page — the replay window is closed for them even when the
    // record's sched_pending:false could not be written (a refused slot is never re-sent)
    const schedSettled = new Set();
    // the record as the UI sees it: a definitive answer held only in memory reads as closed
    function readPlaceView() { const r = readPlace(); return r && schedSettled.has(r.order_id) && r.sched_pending === true ? { ...r, sched_pending: false } : r; }
    // Codex G7 r1 #1 / r2: a RETAINED send — dispatched, its answer still uncertain, its exact body recorded (every send under
    // schedulingLive, ASAP included) — with its OWNER (the member uid, or GUEST_OWNER). The lock, the replay and its endpoint come from
    // THIS record only, never from the current flow; null ⇒ none
    // a record's sent_body is replayable: it parses to an object carrying THIS record's order_id (the replay's own acceptance test)
    function replayable(r) { if (!r || typeof r.sent_body !== 'string') return false; try { const b = JSON.parse(r.sent_body); return !!b && typeof b === 'object' && b.order_id === r.order_id; } catch (_) { return false; } }
    function retainedSend() {
      if (cfg.schedulingLive !== true) return null;
      const r = readPlace();
      if (!r || !(Number(r.dispatched) > 0) || r.sched_pending !== true || schedSettled.has(r.order_id) || typeof r.sent_body !== 'string') return null;
      let b = null; try { b = JSON.parse(r.sent_body); } catch (_) { b = null; }
      if (!b || typeof b !== 'object' || b.order_id !== r.order_id) return null;
      return { order_id: r.order_id, body: b, owner: typeof r.owner === 'string' ? r.owner : null, method: methodOf(b) };
    }
    const uidNow = () => { const m = memberOf(); return m && typeof m.uid === 'string' ? m.uid : null; };
    const GUEST_OWNER = '_guest';   // a guest's own retained send (card-only) — its guest retry is the owner's
    const ownerNow = () => uidNow() || GUEST_OWNER;
    // Codex G7 r2: the ONE tender rule — the endpoint is a function of the exact bytes sent (createOrder ⇔ cash, chargeOnlineOrder ⇔ online)
    const methodOf = (body) => (body && body.payment_method === 'online' ? 'online' : 'cash');
    // the retained send belongs to someone else (a guest now, or another member): never replayed, never re-identified — a local refusal
    // Codex r2 P1 (advisor option 1, the G7 pattern): an SDK placement is BOUND to the principal that dispatched it (`owner`: the member
    // uid, else GUEST_OWNER — a guest's authority is its order-bound ticket, enforced by the server). Another principal on this device is
    // refused LOCALLY, before any request: no status, cancel, release, re-send or placement under foreign credentials — X resolves only
    // through its own principal's answers, once that principal is back
    // Codex r3 P1: a GUEST's principal is the PHONE its order-bound ticket was verified for — never the literal GUEST_OWNER (any guest).
    // The server fences under its salted p_<phone_hash>, which the device cannot compute; the device keys the same identity by
    // `phone_key` (SHA-256 of the ticket phone's digits, made at verify time) and stores ONLY that key (rule 20: never the phone)
    // Codex r4 P1 — FAIL CLOSED: a guest ticket WITHOUT a valid phone_key (a failed derivation) is the principal GUEST_UNKEYED: foreign to
    // every keyed record and never able to dispatch; no ticket at all ⇒ null (no principal, and no authority to send anything)
    const GUEST_UNKEYED = 'g:?';
    const KEY_RE = /^[0-9a-f]{64}$/;
    const sdkPrincipal = (p) => { const u = uidNow(); if (u) return u; const t = p && p.checkoutTicket; if (!t) return null; return typeof t.phone_key === 'string' && KEY_RE.test(t.phone_key) ? `g:${t.phone_key}` : GUEST_UNKEYED; };
    // foreign: an SDK record bound to another principal than the CURRENT one. A guest without a ticket has no principal here — and no
    // authority to send anything either (sdkHeaders ⇒ the recovery sheet), so nothing is refused that could reach the server
    function sdkForeign(id, p) { const r = readPlace(); const cur = sdkPrincipal(p); return !!(r && r.sdk === true && typeof r.owner === 'string' && cur !== null && r.owner !== cur && (id == null || r.order_id === id)); }
    const HELD_OTHER = () => ({ kind: 'held_other_account', local: true });
    // Codex r5 P2-a: an SDK record whose owner is missing or legacy (GUEST_OWNER, an unkeyed or malformed guest key) belongs to no principal
    // this build can prove — never used, never released; every SDK entry point answers the recovery sheet (no request): a bounded,
    // visible exit. (No released build wrote one: the SDK owner field was born on this branch and sdkPay was never on in a release.)
    const validOwner = (o) => typeof o === 'string' && o !== '' && o !== GUEST_OWNER && o !== GUEST_UNKEYED && (o.indexOf('g:') === 0 ? /^g:[0-9a-f]{64}$/.test(o) : true);
    function sdkLegacy(id) { const r = readPlace(); return !!(r && r.sdk === true && (id == null || r.order_id === id) && !validOwner(r.owner)); }
    function retainedByOther(p) { const rs = retainedSend(); return (!!rs && rs.owner !== ownerNow()) || (cfg.sdkCheckout === true && sdkForeign(null, p)); }   // the SDK check only with the SDK checkout on (the base's reads unchanged)
    // owner 11-13: the held sheet names an SDK card hold in its own copy — read from the one placement record (an SDK record never carries a
    // scheduled sent_body, so the two holds never overlap)
    const heldBySdk = (p) => cfg.sdkCheckout === true && sdkForeign(null, p);
    // the economics a placement stands behind: the cart signature (cart / mode / pin / tip / auth) and the agreed net
    const sameEconomics = (r, p) => r.body_sig === (p.sig == null ? null : String(p.sig)) && r.expected_net_cents === num(p.expectedNetCents);

    // ── the pay stash: the minimal legacy shape { order_id, t, order, form, ts } under the config's key ──
    const readPay = () => readJSON(PAY_KEY);
    const credsFor = (id) => { const s = readPay(); return s && s.order_id === id && typeof s.t === 'string' && s.t ? s.t : null; };
    // the forms' clearPendingPayFor: remove only THIS order's stash (or an unusable one); another order's is kept
    function clearPayFor(id) {
      const raw = (() => { try { return storage && storage.getItem(PAY_KEY); } catch (_) { return null; } })();
      if (raw === null || raw === undefined) return;
      let s; try { s = JSON.parse(raw); } catch (_) { s = undefined; }
      const sid = s && typeof s === 'object' ? s.order_id : undefined;
      if (typeof sid === 'string' && sid !== '' && sid !== id) return;
      removeKey(PAY_KEY);
    }

    // ── wire ──
    // the member token AT SEND TIME (G6, advisor 2026-10-27): the Auth SDK's getIdToken() answers from its cache while the token is
    // valid and refreshes it silently once expired (an ID token lives 1 h); bounded — a hang falls back to the token read at sign-in.
    // A guest (no member) never asks.
    const TOKEN_WAIT_MS = 2000;
    async function memberToken(m) {
      if (!m) return null;
      const current = () => live(m);   // Codex promo r4 #1: the identity, revalidated after EVERY await — and a destroyed instance is no
      // one's (an unmounted store's in-flight read outlives dropMember, which reaches only a MOUNTED store)
      if (typeof m.getIdTokenOwned === 'function') {
        // Codex #178 #2 (P1): the token's OWN SDK user must be the member it is for — another user (the SDK switched before the host heard)
        // ⇒ no token at all, the member is marked moved (post refuses to send) and the host is told; never the token of whoever the SDK holds
        const o = await Promise.race([Promise.resolve().then(() => m.getIdTokenOwned()).then((x) => x || null, () => null), timeout(TOKEN_WAIT_MS).then(() => null)]);
        // Codex #189 #1: an ANSWER naming another user — or none (signed out) — is the same refusal; only a failed read (null) keeps the cache
        if (o && (o.uid || null) !== m.uid) { m.moved = true; if (typeof m.onMoved === 'function') { try { m.onMoved(o.uid || null); } catch (_) {} } return null; }
        if (!current()) return null;
        if (o && typeof o.token === 'string' && o.token) acceptToken(m, o.token, now());
      } else if (typeof m.getIdToken === 'function') {
        const fresh = await Promise.race([Promise.resolve().then(() => m.getIdToken()).then((t) => (typeof t === 'string' && t ? t : null), () => null), timeout(TOKEN_WAIT_MS).then(() => null)]);
        if (!current()) return null;   // signed out / switched during the await ⇒ no token is accepted or sent
        if (fresh) acceptToken(m, fresh, now());   // the ONE setter: stored only if usable, and the screen is told
      }
      if (!current() || m.moved) return null;
      const t = tokenUsable(m, now());   // never an expired token (Codex promo r3): usable, or no header at all
      // Codex #193 (P1): THE sink — every member request (post, the SDK checkout's Bearer, the last-tip read) takes its token HERE; a token
      // whose user is not this member (or that names none) never leaves, whatever path cached it: the #178 #2 refusal (moved, the host told)
      const tu = t ? tokenUid(t) : null;
      if (t && tu !== m.uid) { m.moved = true; if (typeof m.onMoved === 'function') { try { m.onMoved(tu); } catch (_) {} } return null; }
      return t;
    }
    const headersFor = (extra, token) => { const h = { 'Content-Type': 'application/json', ...(extra || {}) }; if (token) h['x-firebase-id-token'] = token; return h; };
    async function post(url, body, extraHeaders) {
      const m = memberOf(), tok = await memberToken(m);
      if (m && m.moved) throw new Error('capp-api: the SDK user is not this member — not sent');   // Codex #178 #2: refused, never dispatched
      const token = live(m) ? tok : null;   // Codex promo r5: the identity AGAIN after the await, nothing awaited before the dispatch
      const r = await sfetch(url, { method: 'POST', headers: headersFor(extraHeaders, token), body: JSON.stringify(body) });
      let j = null; try { j = await r.json(); } catch (_) { j = null; }
      const parsed = !!j && typeof j === 'object';
      return { status: r.status, json: parsed ? j : {}, parsed };   // `parsed` false ⇒ never a definitive answer (rule ii)
    }
    // ONE send; a thrown fetch is reported, never retried
    async function sendOnce(url, body, extraHeaders) { try { return await post(url, body, extraHeaders); } catch (e) { return { network: true, error: e }; } }
    // READ-ONLY calls only (the quote): network / 5xx (incl. 503) ⇒ up to MAX_TRIES with backoff
    async function withRetry(fn) {
      let last = null;
      for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
        try { const r = await fn(); if (r.status < 500) return r; last = r; } catch (e) { last = { network: true, error: e }; }
        if (attempt < MAX_TRIES) await sleep(BACKOFF_MS(attempt));
      }
      return last;
    }
    const ref4 = (id) => String(id || '').slice(-4).toUpperCase();   // the forms' «Referencia #ABCD»

    // ── quote: a newer request always wins (parent §7 «Stale async quote») ──
    let qseq = 0; let latest = null;
    async function quote(f, ctx) {
      const seq = ++qseq;
      const body = C.quoteBody(f, ctx);
      const sig = await C.cartSig(f, ctx);   // captured when the request is SENT
      const tipCents = C.tipCentsOf(f);
      const r = await withRetry(() => post(E.quoteOrder, body, ctx.headers));
      if (seq !== qseq) return { kind: 'superseded' };
      if (!r || r.network) return { kind: 'offline' };
      const j = r.json;
      if (r.status === 200 && j.ok === true) { latest = { resp: j, sig, tipCents }; cq.store(j, sig); return { kind: 'ok', record: latest }; }
      if (r.status >= 500) return { kind: 'try_again' };
      const err = j.error;
      if (err === 'outside_delivery_bands') return { kind: 'out_of_zone' };
      const ir = itemRefusal(r.status, j); if (ir) return ir;   // S3: menu_changed (fail-soft 200) / extra_not_allowed / pickup_only_item
      if (err === 'pin_required') return { kind: 'pin' };
      if (err === 'rate_limited' || r.status === 429) return { kind: 'try_again' };
      if (r.status === 426) return { kind: 'update_required' };
      return { kind: 'refused', error: err || null };   // delivery_pricing_invalid / tip_* / bad_cart / …: a generic refusal
    }
    const latestQuote = () => latest;

    // ── the arrival window (WIRE §1a / §1b / §3): quotePromise beside quoteOrder (in parallel — the price never waits on it); a newer
    // read wins; the reply is cached for its key (restaurant, mode, destination, slot, cart signature); retries exhausted / offline /
    // refused ⇒ no-time, a FINAL answer («Hora por confirmar», advisor 12-13) — never while the read is in flight (cold ⇒ undefined)
    const ps = AR ? AR.createPromiseStore({ now }) : null;
    const promiseKey = (f, ctx, sig) => (AR && f && ctx ? AR.keyOf({ restaurantId: ctx.restaurantId, mode: f.mode, cartSig: sig == null ? null : String(sig),
      destination: f.mode === 'delivery' && f.pin && Number.isFinite(f.pin.lat) && Number.isFinite(f.pin.lng) ? JSON.stringify([f.pin.lat, f.pin.lng]) : null,
      slot: f.time === 'schedule' && Number.isFinite(f.slot) ? f.slot : null }) : null);
    let pseq = 0;
    async function quotePromise(f, ctx) {
      if (!ps) return null;
      const seq = ++pseq;
      // Codex #865 P2-2: the body AND its key from ONE snapshot, before any await (cartSig reads the cart synchronously at the call; the
      // selection may change while it hashes — the key is the selection SENT, never the flow's later state)
      const s0 = { mode: f.mode, time: f.time, slot: f.slot, pin: f.pin ? { lat: f.pin.lat, lng: f.pin.lng } : null };
      const del = s0.mode === 'delivery';
      const body = { restaurant_id: ctx.restaurantId, mode: s0.mode, destination: del && s0.pin ? { lat: s0.pin.lat, lng: s0.pin.lng } : null,
        slot: s0.time === 'schedule' && Number.isFinite(s0.slot) ? s0.slot : null, items: ctx.items };
      const sigP = C.cartSig(f, ctx), ctx0 = { restaurantId: ctx.restaurantId };
      const key = promiseKey(s0, ctx0, await sigP);
      if (key == null) return null;
      const r = await withRetry(() => post(PW_EP, body, ctx.headers));
      if (seq !== pseq) return { kind: 'superseded' };
      if (r && !r.network && r.status === 200 && r.parsed) { ps.put(key, AR.readQuote(r.json)); return { kind: 'ok' }; }
      ps.put(key, { win: null, token: null });
      return { kind: !r || r.network || r.status >= 500 ? 'offline' : 'refused' };
    }
    const promiseFor = (f, ctx, sig) => (ps ? ps.cached(promiseKey(f, ctx, sig)) : undefined);
    // the snapshotted token, top-level beside quote_token, ONLY for the key it was quoted for (else nothing: the server recomputes)
    const promiseAttach = (body, p) => { if (ps && p) ps.attach(body, promiseKey(p.flow, p.ctx, p.sig)); };
    // the SAVED window a placement reply carries (WIRE §3: the mode's field, or null + its reason); a reply without either carries none
    const promiseOf = (j) => {
      if (!AR || !j || typeof j !== 'object') return {};
      if (Object.prototype.hasOwnProperty.call(j, 'promised_window')) return { promise: { win: AR.readPlaced(j, 'delivery') } };
      if (Object.prototype.hasOwnProperty.call(j, 'promised_ready_window')) return { promise: { win: AR.readPlaced(j, 'pickup') } };
      return {};
    };

    // ── resolve-first: an existing order is never re-purchased and never minted over ──
    async function pollOnce(id, t) {
      try {
        const r = await sfetch(`${E.paymentStatus}?order_id=${encodeURIComponent(id)}&t=${encodeURIComponent(t)}`, { method: 'GET' });
        if (r.status === 403) return { forbidden: true };
        let j = {}; try { j = await r.json(); } catch (_) { j = {}; }
        return { state: r.ok && j.state ? j.state : 'pending', json: j };
      } catch (_) { return { state: 'pending', json: {}, network: true }; }
    }
    // a poll state (payment-poll-state.js) → the outcome, applying the clearing rules to THAT order only
    // §4 (Codex r6): a successful GUEST placement returns a SIGNUP GRANT (phone_hash-bound, single-use, 15 min) — carried on the placed
    // outcome for the post-order account offer (frame 7); anything malformed is dropped (the offer then falls back to a normal signup)
    const grantOf = (j) => (cfg.guestCardOnly === true && !memberOf() && j && j.signup_grant && typeof j.signup_grant.token === 'string' && j.signup_grant.token
      && Number.isFinite(j.signup_grant.expires_at) ? { signup_grant: { token: j.signup_grant.token, expires_at: j.signup_grant.expires_at } } : {});
    // the grant THIS order's charge returned (its stash), read before the stash is cleared; anything stale or malformed is dropped
    function stashedGrant(id) { const s = readPay(); return s && s.order_id === id ? grantOf(s) : {}; }
    // §P (asm15 order-private.js placementFields): the placement's PRIVATE fields — the delivery PIN and a guest's order key, returned
    // ONCE (createOrder / the hosted pending write / the SDK finish); only their exact shapes are kept, anything else is dropped. The hosted
    // ones ride THIS order's pay stash across the redirect (a member record: sealed, owner-tagged) and leave with it
    const privOf = (j) => ({ ...(j && typeof j.pin === 'string' && /^\d{4}$/.test(j.pin) ? { pin: j.pin } : {}), ...(j && typeof j.order_key === 'string' && /^[0-9a-f]{64}$/.test(j.order_key) ? { order_key: j.order_key } : {}) });
    function stashedPriv(id) { const s = readPay(); return s && s.order_id === id ? privOf(s) : {}; }
    // Codex #557-6: an AUTHORITATIVE terminal payment outcome (cancelled / failed / refunded) drops the private fields from THIS order's stash;
    // the rest of the record (the reconciliation evidence) stays exactly as each outcome's own rule keeps or clears it
    function stripPayPriv(id) { const s = readPay(); if (!s || s.order_id !== id || !('pin' in s || 'order_key' in s)) return; const { pin: _p, order_key: _k, ...rest } = s; writeJSON(PAY_KEY, rest); }
    function outcomeOfState(id, st, j) {
      // Codex r1 P1-2: the stash (the recovery credentials) is cleared ONLY once the completion is durable
      if (PAID_STATES.has(st)) { const g = { ...stashedGrant(id), ...stashedPriv(id), ...promiseOf(j) }; const ok = resolvePlace(id, 'placed'); if (ok) clearPayFor(id); return { ...g, kind: 'placed', order_id: id, scheduled: st === 'scheduled_paid', tracking_token: (j && j.tracking_token) || null, scheduled_for: (j && j.scheduled_for) || null, ...settledOf(ok) }; }
      if (st === 'closed_refunded') { stripPayPriv(id); const ok = resolvePlace(id, 'released'); if (ok) clearPayFor(id); return { kind: 'refunded', order_id: id, refunded_total_cents: j && Number.isFinite(j.refunded_total_cents) ? j.refunded_total_cents : null, ...settledOf(ok) }; }
      if (st === 'cancelled' || st === 'failed') { stripPayPriv(id); const ok = resolvePlace(id, 'released'); return { kind: 'payment_failed', order_id: id, state: st, ...settledOf(ok) }; }   // (S2): the next placement mints
      // S4 r1 §3.5 (row 9, approved): `scheduled_review` = PAID, the slot under manual review — terminal, never «confirming with the
      // bank»; no re-send, no payment action (the record stays: paid means no new payment)
      if (st === 'scheduled_review' && cfg.schedulingLive === true) return { kind: 'scheduled_review', order_id: id };
      return { kind: 'confirming', order_id: id, state: CONFIRMING_STATES.has(st) ? st : 'pending' };   // creds kept, no payment offer
    }
    // S4: a scheduled placement's slot — the server's answer, else (an idempotent 200 carries none, r1 §3.4) the body that was sent
    const scheduledOf = (j, body) => (cfg.schedulingLive === true && (j.scheduled === true || Number.isFinite(body && body.scheduled_for))
      ? { scheduled: true, scheduled_for: Number.isFinite(j.scheduled_for) ? j.scheduled_for : body.scheduled_for } : {});
    const recoverySheet = (id) => ({ kind: 'existing_order', order_id: id, reference: ref4(id) });   // no mint, no payment action
    // S2b r1 P1-1 / P2-5: a cancel return the server still calls pending (or one without usable creds) LOCKS the order — kept on
    // its record (`pay_pending`), so a dismissal or a reload never re-opens payment: only the poll and the pending held state
    const pendingSheet = (id) => ({ kind: 'payment_failed', order_id: id, state: 'cancelled', clearable: false });
    // r2 P1-1: the lock is held IN MEMORY for this page first, so a failed write still fails closed (a reload derives it from the
    // S2a record: a card attempt that may hold a checkout needs a definitive poll before any send — place() below)
    let memLock = null;
    function lockPending(id) {
      memLock = id;
      const r = readPlace();
      if (r && r.order_id === id) { try { patchPlace(id, { pay_pending: true }); } catch (_) {} return; }
      if (r) return;   // a newer placement is never replaced
      const t = now();
      writeJSON(PLACE_KEY, { order_id: id, method: 'online', card: true, issued: true, unresolved: false, dispatched: 1, pay_pending: true, ts: t, last_send: t, expires_at: expiresAtOf(t, t) });
    }
    // a locked CASH record has no bank to wait on: its held state is the recovery sheet, never the pending one (r4 ruling)
    // Codex r1 P2-6: this page holds a payment lock (its in-memory lock, or a record the server still calls pending) — the hosted
    // mount reports device back `blocked` rather than letting the shell tear the store down over it
    // Codex r3 #5: the record is read STRICTLY here — an unreadable record is UNKNOWN, and unknown holds the lock (readPlace, which
    // reads a failure as absence, is unchanged for every S2 caller)
    function placeStrict() {
      const pr = readStrict(PLACE_KEY); if (!pr.ok) return { ok: false };
      const r = pr.value;
      const live = r && typeof r === 'object' && typeof r.order_id === 'string' && Number.isFinite(r.expires_at) && (now() < r.expires_at || sdkUnresolved(r)) ? r : null;
      return { ok: true, value: live };
    }
    function holdsLock() { if (memLock) return true; const ps = placeStrict(); if (!ps.ok) return true; return !!(ps.value && ps.value.pay_pending === true); }
    const cashRec = (id) => { const r = readPlace(); return !!(r && r.order_id === id && r.card !== true); };
    async function lockedOutcome(id) {
      const t = credsFor(id);
      if (!t) return cashRec(id) ? recoverySheet(id) : pendingSheet(id);
      const p = await pollOnce(id, t);
      if (p.forbidden) return recoverySheet(id);
      if (p.state === 'pending') return pendingSheet(id);
      if (memLock === id) memLock = null;
      return outcomeOfState(id, p.state, p.json);   // a definitive answer releases the lock (cancelled / failed clear the record)
    }
    // S7a-2 (Codex s7a2 r1 #1-2): the STATUS of a placement this page may hold a lock on — a locked order goes through lockedOutcome,
    // whose definitive poll RELEASES the lock (pending → paid ⇒ the customer can leave); any other through resolveExisting
    function resolveStatus(id) {
      const live = readPlace();
      if (live && live.order_id === id && live.sdk === true) return sdkStatus(id, null);   // Codex r1 P2-7: a retained SDK order — its OWN resolver, a decline included (the same read, no extra one)
      if (memLock === id || (live && live.order_id === id && live.pay_pending === true)) return lockedOutcome(id);
      return resolveExisting(id);
    }
    async function resolveExisting(id) {
      const t = credsFor(id);
      if (t) {
        const p = await pollOnce(id, t);
        if (!p.forbidden) return outcomeOfState(id, p.state, p.json);
      }
      return recoverySheet(id);
    }

    // S3 (D4c-grill/item-s1/S3-DESIGN.md D2): the item refusals — resolve-lines.js resolutionRefusal (409 menu_changed; the quote's
    // fail-soft 200), extras-intake.js (409 extra_not_allowed + its denied { item, extra } lines), S2's 409 pickup_only_item + item_key
    const deniedLines = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x.item === 'string' && typeof x.extra === 'string').map((x) => ({ item: x.item, extra: x.extra })) : []);
    // Codex S3 r1 P1-1 (advisor): an item refusal is definitive and pre-mutation (nothing created, no checkout issued, no SDK claim),
    // and its recovery CHANGES the cart — so the placement is RELEASED (the cart unfrozen at the next reconcile), never left frozen
    const ITEM_REFUSALS = new Set(['menu_changed', 'extra_not_allowed', 'pickup_only', 'weekend_only']);
    function itemRefusal(status, j) {
      if (!j || typeof j !== 'object') return null;
      if (j.error === 'menu_changed' && (status === 409 || status === 200)) return { kind: 'menu_changed' };
      if (j.error === 'extra_not_allowed' && status === 409) return { kind: 'extra_not_allowed', lines: deniedLines(j.lines) };
      if (j.error === 'pickup_only_item' && status === 409) return { kind: 'pickup_only', item_key: typeof j.item_key === 'string' ? j.item_key : null };
      return null;
    }
    // the refusals both order paths share → an outcome, or null when the path must handle it
    function commonRefusal(r) {
      const j = r.json || {};
      { const ir = itemRefusal(r.status, j); if (ir && r.status === 409) return ir; }
      // weekend_only (advisor 12-14): both order handlers' 400 before any write or reserve — an ITEM refusal (definitive, pre-mutation), the
      // dish named by `item` (the line's name or its pricing key); `message` is never read (the app builds the sentence from its menu)
      if (r.status === 400 && j.error === 'weekend_only') return { kind: 'weekend_only', item: typeof j.item === 'string' && j.item ? j.item : null };
      if (r.status === 426) return { kind: 'update_required' };
      if (r.status === 400 && (j.error === 'Restaurant closed' || (j.error === 'Bad Request' && j.detail === 'Cerrado — programá tu pedido'))) return { kind: 'closed' };
      if (r.status === 400 && j.error === 'Bad Request' && typeof j.detail === 'string' && j.detail.indexOf('Outside delivery zone') === 0) return { kind: 'out_of_zone' };
      // S4 N1: the server refused the slot (validateScheduledFor) — nothing was created or charged
      if (cfg.schedulingLive === true && r.status === 400 && j.error === 'Bad Request' && typeof j.detail === 'string' && j.detail.indexOf('Invalid scheduled time (') === 0) return { kind: 'slot_refused' };
      if (r.status === 423 && j.error === 'ordering_paused') return { kind: 'paused', detail: j.detail || null };
      // §3.3 / §4 / §4b: the server's capp-guest gate (the reason codes of the confirmed wire contract)
      if (r.status === 400 && (j.error === 'guest_cash_not_allowed' || j.error === 'guest_email_required' || j.error === 'guest_ticket_invalid')) return { kind: j.error };
      return null;
    }
    // PLAN-capp-marketing-offers r0 Q4 (advisor 11-14): 5f's 409 offer_changed, three forms (fixtures/offer-changed, 5f's REAL refusals).
    // The GATE's (token-gate.js applyConfirmedNetGate, cash + card) carries net_total_cents: the server's NEW charge, higher than the one
    // the customer confirmed — kept as the server's number, never charged without their consent. The CAP holds (cash index.js, card
    // offer-usage afterGate) carry none ⇒ re-quote, never a guessed total. Every form is refused before any write or money (§1.2)
    function offerChangedOf(status, j) {
      if (status !== 409 || !j || typeof j !== 'object' || j.error !== 'offer_changed') return null;
      return Number.isSafeInteger(j.net_total_cents) && j.net_total_cents > 0 ? { form: 'gate', requote: true, net_total_cents: j.net_total_cents } : { form: 'cap', requote: true };
    }
    const isExisting = (r) => r.status === 409 && (r.json.error === 'order_exists' || r.json.error === 'order_context_changed');
    // rule ii: a FULLY parsed, definitive answer; everything else is unresolved (the outcome is unknown)
    function definitive(method, r) {
      if (!r || r.network) return false;
      if (r.status === 426) return true;                                   // the floor: refused before any write (the status is the contract)
      if (!r.parsed) return false;
      const j = r.json;
      if (r.status === 200) return method === 'cash' ? j.ok === true : typeof j.checkout_url === 'string' && !!j.checkout_url && typeof j.poll_token === 'string' && !!j.poll_token;
      if (r.status === 202) return false;                                  // admitted: a checkout is being created
      if (r.status === 500) return method === 'online' && j.error === 'Payment not configured';
      if (r.status > 500) return false;
      return typeof j.error === 'string' && j.error !== '';
    }
    const placeErr = (e, id) => (e && e.code === 'placement_write_failed' ? { kind: 'stash_failed', order_id: id }
      : e && e.code === 'placement_lost' ? null : { kind: 'error', order_id: id, error: String((e && e.message) || e) });

    // ── one placement ──
    // p: { flow, ctx: { restaurantId, items, itemsText, member, headers }, sig, expectedNetCents, totals, sheet }
    // S7a-1 r3 §1.3: ORDERED, idempotent reconciliation of a completion marker — FIRST the guarded clear of THAT order's record,
    // then the matching-generation cart (placed ⇒ removed; released ⇒ unfrozen), then the marker. Any failure stops (ok:false).
    function reconcile() {
      if (!HOSTED) return { ok: true, done: 'none' };
      const m = readStrict(PLACED_KEY); if (!m.ok) return { ok: false, step: 'read_marker' };
      const mk = m.value;
      // a marker without a generation is not evidence (Codex r1 P1-4): removed, nothing else touched (the freeze stays, §1.4)
      if (!mk || typeof mk !== 'object' || typeof mk.order_id !== 'string' || typeof mk.cart_gen !== 'string' || !mk.cart_gen) return mk == null ? { ok: true, done: 'none' } : (removeStrict(PLACED_KEY) ? { ok: true, done: 'none' } : { ok: false, step: 'clear_marker' });
      if (mk.outcome === 'placed') purchased.set(mk.cart_gen, mk.order_id);   // r2 P1-1: before ANY removal step
      const pr = readStrict(PLACE_KEY); if (!pr.ok) return { ok: false, step: 'read_place' };
      if (pr.value && pr.value.order_id === mk.order_id && !removeStrict(PLACE_KEY)) return { ok: false, step: 'clear_place' };
      const cr = readStrict(CART_KEY); if (!cr.ok) return { ok: false, step: 'read_cart' };
      const c = cr.value;
      let cart = 'kept';
      if (c && c.cart_gen === mk.cart_gen && c.frozen_for === mk.order_id) {
        if (mk.outcome === 'placed') { if (!removeStrict(CART_KEY)) return { ok: false, step: 'clear_cart' }; cart = 'cleared'; }
        else { const { frozen_for, ...rest } = c; if (!writeStrict(CART_KEY, rest)) return { ok: false, step: 'unfreeze_cart' }; cart = 'unfrozen'; }
      }
      if (!removeStrict(PLACED_KEY)) return { ok: false, step: 'clear_marker' };
      return { ok: true, done: mk.outcome, order_id: mk.order_id, cart_gen: mk.cart_gen, cart };
    }
    // the cart's freeze (hosted): { frozen, order_id, live } — live = its placement record still exists. Codex r1 P1-3: a read
    // error is NOT an unfrozen cart — unknown ⇒ frozen (placement blocked)
    function cartFreeze() {
      if (!HOSTED) return { frozen: false };
      const cr = readStrict(CART_KEY); if (!cr.ok) return { frozen: true, unknown: true, order_id: null, live: false };
      const c = cr.value;
      if (!c || typeof c !== 'object' || typeof c.frozen_for !== 'string') return { frozen: false };
      const ps = placeStrict(); if (!ps.ok) return { frozen: true, unknown: true, order_id: c.frozen_for, live: false };   // r3 #5
      return { frozen: true, order_id: c.frozen_for, live: !!(ps.value && ps.value.order_id === c.frozen_for) };
    }
    // the capp-guest rules at a dispatch: identity read NOW (memberOf), the tender read NOW (p.flow.pay), the ticket valid NOW
    // id: the order identity about to be sent — the ticket is bound to it (contract amendment 2026-10-27); another id (a healed /
    // re-minted identity) needs a new code
    function guestGate(p, { ticket, id = null }) {
      if (cfg.guestCardOnly !== true || memberOf()) return null;
      if (!p.flow || p.flow.pay !== 'online') return { kind: 'guest_cash_not_allowed', local: true };
      if (ticket && !ticketValid(p.checkoutTicket)) return { kind: 'guest_ticket_invalid', local: true };
      if (ticket && id !== null && p.checkoutTicket.order_id !== id) return { kind: 'guest_ticket_invalid', local: true };
      return null;
    }
    // the hosted (multi-store shell) preconditions of ANY placement — shared by place() and placeSdk(): reconciliation complete, a
    // purchased cart never re-dispatched, a frozen cart whose lock expired never unlocked (nothing sent on any of them)
    function hostedGate(p) {
      if (!HOSTED) return null;
      if (markerSuspect) return { kind: 'offline', reconcile: 'marker_unverified' };   // P1-1: fail closed until a fresh mount
      const rc = reconcile();
      if (!rc.ok) return { kind: 'offline', reconcile: rc.step };   // blocked until reconciliation completes (nothing sent)
      // P1-1 (r2): a PURCHASED cart is never re-dispatched (new identity or not) — bound to its generation; a cart that carries no
      // generation is unknown ⇒ blocked once any purchase is on record here
      const cg = p.cartSnapshot && typeof p.cartSnapshot.cart_gen === 'string' && p.cartSnapshot.cart_gen ? p.cartSnapshot.cart_gen : null;
      if (purchased.size && (cg === null || purchased.has(cg))) return recoverySheet(cg === null ? [...purchased.values()].pop() : purchased.get(cg));
      const fz = cartFreeze();
      if (fz.unknown) return { kind: 'offline', reconcile: 'read_cart' };   // P1-3: unknown freeze state ⇒ blocked
      // r3 §1.4: a frozen cart whose lock expired with no marker NEVER unlocks — the drawn recovery sheet, never a new placement
      if (fz.frozen && !fz.live) return recoverySheet(fz.order_id);
      return null;
    }
    // S7a-1 r3.1 N7: hosted ⇒ a VERIFIED freeze of the purchased cart is a precondition of the FIRST dispatch of an identity (shared)
    function freezeFirst(rec, p) {
      if (!HOSTED || Number(rec.dispatched) > 0) return { rec };
      const sr = readStrict(CART_KEY); if (!sr.ok) return { stop: { kind: 'offline', order_id: rec.order_id, freeze_failed: true } };   // P1-3
      const snap = sr.value && typeof sr.value === 'object' ? sr.value : {};
      const cs = p.cartSnapshot && Array.isArray(p.cartSnapshot.lines) ? p.cartSnapshot : null;
      const gen = rec.cart_gen || (cs && typeof cs.cart_gen === 'string' && cs.cart_gen) || ((!snap.frozen_for || snap.frozen_for === rec.order_id) && typeof snap.cart_gen === 'string' && snap.cart_gen) || newGen();
      if (!writeStrict(CART_KEY, { ...snap, v: cs ? cs.v : snap.v, rid: cfg.restaurantId, mode: p.flow && p.flow.mode, lines: cs ? cs.lines : snap.lines, cart_gen: gen, frozen_for: rec.order_id })) return { stop: { kind: 'offline', order_id: rec.order_id, freeze_failed: true } };
      return { rec: rec.cart_gen !== gen ? patchPlace(rec.order_id, { cart_gen: gen }) : rec };
    }
    // Codex r3 (advisor B): with the SDK checkout on, ONE FIFO queue for EVERY money operation (place(), placeSdk(), the cash switch) — no
    // cross-waiting between structures, so no deadlock by construction. With it off, place() IS placeLegacy (the base, VP-base)
    const SDK_Q = cfg.sdkCheckout === true;
    let moneyChain = Promise.resolve();
    function enqueue(fn) { const run = moneyChain.then(fn, fn); moneyChain = run.then(() => {}, () => {}); return run; }
    const place = SDK_Q ? (p) => enqueue(() => placeLegacy(p)) : (p) => placeLegacy(p);
    async function placeLegacy(p) {
      // Codex G7 r1 #1 / r2 (advisor (a)): another account's unresolved send (scheduled or ASAP) is on this device ⇒ refused HERE — before any gate,
      // record write or request; it places normally once that record resolves or expires
      if (cfg.sdkCheckout === true) { const r0 = readPlace(); if (r0 && sdkLegacy(r0.order_id)) return recoverySheet(r0.order_id); }   // Codex r5 P2-a (SDK on only: the base's reads unchanged)
      if (retainedByOther(p)) return { kind: 'held_other_account', local: true };
      let method = p.flow.pay === 'online' ? 'online' : 'cash';
      // PLAN-capp-signin-required §3.2: an app GUEST (cfg.guestCardOnly, no member NOW) never maps to cash — refused before any record,
      // lock or send (and re-checked before EVERY dispatch below, Codex guest r1 #1)
      { const g0 = guestGate(p, { ticket: false }); if (g0) return g0; }
      { const hg = hostedGate(p); if (hg) return hg; }
      let live = readPlace();
      // S2-checkout (advisor design A): a live SDK attempt is resolved by ITS status first — never a dispatch of any kind over it
      if (live && live.sdk === true && live.attempt_state === 'sent') return sdkStatus(live.order_id, p);
      // Codex r1 P1-3: cash from ANY entry point over a DISPATCHED SDK order is the §5 switch — cancelSdkPending ⇒ safe_to_switch ⇒ a NEW
      // order carrying replaces_order_id; not yet safe ⇒ nothing is sent. Another tender over it ⇒ its status
      if (live && live.sdk === true && Number(live.dispatched) > 0) {
        if (method !== 'cash') return sdkStatus(live.order_id, p);
        const sw = await sdkSwitchInner(live.order_id, p);
        if (!sw || sw.kind !== 'sdk_switched') return sw;
        p = { ...p, replacesOrderId: live.order_id };
        { const hg = hostedGate(p); if (hg) return hg; }   // the released marker reconciled (the cart unfrozen) before the new identity
        live = readPlace();
      }
      if (memLock) return lockedOutcome(memLock);                                         // this page's lock (even if its write failed)
      if (live && live.pay_pending === true) return lockedOutcome(live.order_id);   // locked: zero writes until a definitive poll
      if (live && live.card === true && live.unresolved && (method === 'online' || lockInterruptedCard)) return resolveExisting(live.order_id);   // rule ii: never charged again
      // S2b r2 P1-1: a card attempt that may hold a checkout (admitted / issued) ⇒ a DEFINITIVE poll before ANY send for its id —
      // the dispatch rule applied on boot, so a lost pay_pending write cannot re-open payment after a reload
      if (live && live.card === true && (live.issued || live.admitted) && (method === 'online' || lockInterruptedCard)) {
        const t = credsFor(live.order_id);
        if (!t) return recoverySheet(live.order_id);
        const pr = await pollOnce(live.order_id, t);
        if (pr.forbidden) return recoverySheet(live.order_id);
        if (pr.state === 'pending' && method === 'online' && live.issued) return resume(live);   // back to ITS checkout — never a send
        const out = outcomeOfState(live.order_id, pr.state, pr.json);
        // placed / refunded / confirming — and (Codex r2 New 2) an UNSETTLED end: its marker did not land, so the record is still
        // A's and the loop below would re-dispatch A; it is returned, never re-sent
        if (out.kind !== 'payment_failed' || out.unsettled) return out;
        // cancelled / failed: cleared ⇒ a NEW placement (falls through and mints)
      }
      let expected = p.expectedNetCents;
      let healed = false; let silentRetried = false;
      // S4 r1 §3.4 (under schedulingLive): a retained identity re-sends the EXACT body it first sent (`sent_body`) — never rebuilt from
      // the current flow (an edited slot never rides a possibly-landed order); the accepted-price resend is the one refresh
      let priorSends = 0, fresh = false, body = null, replay = false;
      for (let guard = 0; guard < 4; guard++) {
        if (typeof p.alive === 'function' && !p.alive()) return { kind: 'superseded' };   // r2 P2-3: a torn-down page never sends
        // Codex guest r1 #1 / #5: immediately before EVERY dispatch — the first and every resend (a price acceptance, a healed id) —
        // the CURRENT identity, tender and ticket: a guest (possibly just signed out) sends only card WITH a valid ticket. Existing
        // payments were resolved above first (polls, locks, resume never need a ticket)
        { const g = guestGate(p, { ticket: true }); if (g) return g; }
        let rec;
        try {
          rec = placeFor(method, p, 'std');
          if (nsOfId(rec.order_id) !== 'std') return resolveStatus(rec.order_id);   // D4 F1: a dispatched sdk_ order is never sent to createOrder / chargeOnlineOrder
          priorSends = Number(rec.dispatched) || 0;   // S4: a retained identity (already dispatched by an earlier attempt)
          // Codex cash-chips r2 P1-1: the caller's no-quote allowance (freshOk:false) is for a REPLAY of the recorded body only — anything
          // that would build a FRESH body is refused here, before any freeze / dispatch is recorded for this send
          // (Codex cash-chips r3) granted ONLY when sent_body PARSES to an object whose order_id is this record's — the same test the replay
          // itself applies — so an unreadable / "null" / foreign body can never fall through to a fresh build under the retained id
          if (p.freshOk === false && !(cfg.schedulingLive === true && !fresh && priorSends > 0 && rec.sched_pending === true && !schedSettled.has(rec.order_id) && replayable(rec))) return { kind: 'replay_requote', order_id: rec.order_id, local: true };
          // Codex amendment r1 P2: the ticket ↔ order-id binding BEFORE anything is recorded for this identity (the freeze, confirmSend) —
          // a refused attempt leaves the record un-dispatched, so the re-verify binds to THIS id and the next place() sends it
          { const g = guestGate(p, { ticket: true, id: rec.order_id }); if (g) return g; }
          // S4 r1 §3.4 (under schedulingLive): a retained identity whose earlier send is UNCERTAIN (sched_pending, no definitive answer)
          // re-sends the EXACT bytes it first sent (`sent_body`: the quote token and ceiling included — no refresh mid-uncertainty, Codex
          // r1 #3); otherwise the FINAL outgoing body (after cq.send) is persisted and VERIFIED before anything is dispatched — a failed
          // write sends nothing (the drawn «Sin conexión», Codex r1 #2). The accepted-price resend is the one refresh
          body = null; replay = false;
          if (cfg.schedulingLive === true) {
            if (!fresh && priorSends > 0 && rec.sched_pending === true && !schedSettled.has(rec.order_id) && typeof rec.sent_body === 'string') {
              try { const b = JSON.parse(rec.sent_body); if (b && typeof b === 'object' && b.order_id === rec.order_id) { body = b; replay = true; } } catch (_) { /* unreadable ⇒ the rebuilt body */ }
            }
            if (!replay) { body = withReplaces(C.orderBody(p.flow, { ...p.ctx, orderId: rec.order_id }), p); cq.send(body, p.sig, expected); promiseAttach(body, p); }
            // Codex S4 r2 (G=B): the account rule on the OUTGOING / replayed body BEFORE anything is recorded for this send (no
            // dispatched++, no card / unresolved lock, no cart freeze) — an earlier uncertain send keeps its record exactly as it was
            if (body.scheduled_for != null && !memberOf()) return { kind: 'schedule_needs_account', order_id: rec.order_id, local: true };
            // Codex G7 r2: the tender is the OUTGOING body's — first send, replay, healed or accepted-price retry alike — and a cash body
            // never leaves without a member (guestCardOnly): refused before anything is recorded for this send
            method = methodOf(body);
            if (cfg.guestCardOnly === true && !memberOf() && method === 'cash') return { kind: 'guest_cash_not_allowed', local: true };
            if (replay) { if (num(body.expected_net_cents) !== null) expected = body.expected_net_cents; }   // the replayed bytes' ceiling is what this send stands behind
            else {
              try { rec = patchPlace(rec.order_id, { sent_body: JSON.stringify(body), sched_pending: true, owner: ownerNow() }); } catch (_) { return { kind: 'offline', order_id: rec.order_id }; }
              if (rec.sent_body !== JSON.stringify(body) || rec.sched_pending !== true || rec.owner !== ownerNow()) return { kind: 'offline', order_id: rec.order_id };
              schedSettled.delete(rec.order_id);
            }
          }
          // S7a-1 r3.1 N7: hosted ⇒ a VERIFIED freeze of the purchased cart before the FIRST dispatch of an identity (freezeFirst, shared)
          { const fr = freezeFirst(rec, p); if (fr.stop) return fr.stop; rec = fr.rec; }
          // an un-issued identity carries the economics of the body actually sent (an issued one keeps its checkout's, and a cash
          // attempt never overwrites a charge's); the method is the record's first one once a charge was ever dispatched (`card` is sticky)
          rec = confirmSend(rec.order_id, method, rec.issued || (rec.card && method !== 'online') ? {} : { ...(rec.card ? {} : { method }), body_sig: p.sig == null ? null : String(p.sig), expected_net_cents: num(expected), totals: p.totals || rec.totals || null });
          if (rec.replaced_unresolved != null) rec = patchPlace(rec.order_id, { replaced_unresolved: null });   // D4 P2-5: a new dispatch ⇒ its fate is unknown again
        } catch (e) { const pe = placeErr(e, rec && rec.order_id); return pe || (rec ? resolveExisting(rec.order_id) : { kind: 'error', error: 'placement_lost' }); }
        const id = rec.order_id;
        if (body === null) {   // the flag absent: today's build, byte for byte
          body = withReplaces(C.orderBody(p.flow, { ...p.ctx, orderId: id }), p);
          if (cfg.guestCardOnly === true && !memberOf() && p.checkoutTicket) body.checkout_ticket = p.checkoutTicket.ticket;   // §4 (consumed at placement by the server)
          cq.send(body, p.sig, expected);
          promiseAttach(body, p);
        } else if (cfg.guestCardOnly === true && !memberOf() && p.checkoutTicket) body.checkout_ticket = p.checkoutTicket.ticket;   // S4: the ticket is read NOW, never replayed
        method = methodOf(body);   // (the flag-absent body is the flow's — the same tender; one rule either way)
        const r = method === 'cash' ? await dispatchBody(p, body) : await sendCard(id, body, p);
        if (r && r.stop) return r.stop;
        if (!definitive(method, r)) return method === 'cash' ? { kind: 'offline', order_id: id } : resolveExisting(id);   // rule ii
        if (cfg.schedulingLive === true) { schedSettled.add(id); try { patchPlace(id, { sched_pending: false }); } catch (_) {} }   // S4: a definitive answer ends the replay window (memory first)
        const j = r.json;
        if (r.status === 426) {                                                           // rule iii
          const cur = readPlace();
          if (cur && cur.order_id === id && Number(cur.dispatched) === 1 && cur.admitted !== true) { const ok = resolvePlace(id, 'released'); return { kind: 'update_required', order_id: id, ...settledOf(ok) }; }
          return { ...(await resolveExisting(id)), update_required: true };               // an earlier send / admission may land: kept UNRESOLVED
        }
        // Codex #874 P1 (advisor fold): chargeOnlineOrder re-checks the weekend on an EXISTING attempt (index.js:1886 runs after the
        // classifier — in_progress / reuse / paid reach it), so on the HOSTED card send weekend_only proves only that THIS request stopped.
        // Rule iii's shape: released (below, as every item refusal) ONLY when it answers the FIRST-EVER dispatch of this id and nothing was
        // admitted — no attempt can exist under an id never sent; any resend is HELD before the settle (kept UNRESOLVED, no new id) and
        // the hosted resolver decides. Cash: createOrder answers an existing id before its weekend check, nothing written ⇒ released
        // (rule iii's test, written in its own words: the 426 line above stays byte-identical and the mutant registry anchors stay unique)
        if (method === 'online' && r.status === 400 && j && j.error === 'weekend_only') {
          const rec = readPlace(), firstSend = !!rec && rec.order_id === id && rec.admitted !== true && Number(rec.dispatched) === 1;
          if (!firstSend) return resolveExisting(id);
        }
        if (method === 'online' && r.status === 200) return cardIssued(id, body, j);   // settles only once the creds are stored
        if (method === 'online') settle(id);                                              // a cash answer never settles a charge
        if (method === 'cash') {
          if (r.status === 200) { const ok = resolvePlace(id, 'placed'); return { ...grantOf(j), ...privOf(j), ...promiseOf(j), kind: 'placed', order_id: j.order_id || id, tracking_token: j.tracking_token || null, idempotent: !!j.idempotent, ...scheduledOf(j, body), ...settledOf(ok) }; }
          // D4 F3 (payments/sdk/replaces.js): the replaced SDK order is not yet placed nor safe_to_switch — refused before any write; the
          // switch is not safe yet ⇒ back to THAT order's status (the poll), never an error. This cash identity is kept and re-sent once safe
          if (r.status === 409 && j.error === 'previous_payment_unresolved' && typeof body.replaces_order_id === 'string') {
            try { patchPlace(id, { replaced_unresolved: body.replaces_order_id }); } catch (_) {}   // Codex r1 P2-5: refused pre-write — never created
            return { kind: 'sdk_pending', order_id: body.replaces_order_id, switching: true };
          }
          if (r.status === 409 && j.error === 'order_conflict') {
            if (replay) return { kind: 'replay_requote', order_id: id };   // Codex cash-chips r2 P1-1: a replay is never healed onto a rebuilt body
            if (healed) return { kind: 'error', order_id: id, error: 'order_conflict' };
            healed = true; clearPlace(id); continue;   // (S1): proven terminal-safe — ONE resend on a fresh id
          }
        } else {
          if (r.status === 409 && j.error === 'Already paid') return alreadyPaid(id);
        }
        if (isExisting(r)) return resolveExisting(id);
        const cr = commonRefusal(r);
        if (cr && ITEM_REFUSALS.has(cr.kind)) { const ok = resolvePlace(id, 'released'); return { ...cr, order_id: id, ...settledOf(ok) }; }
        if (cr) return { ...cr, order_id: id };
        // r3 P2-3: a late answer after teardown is PERSISTED above (settle / issue / clear) but never rendered — no price sheet
        if (typeof p.alive === 'function' && !p.alive()) return { kind: 'superseded', order_id: id };
        // advisor ruling (Codex cash-chips r1 P1-1): a RETAINED REPLAY sends ONLY the recorded body — a quote refusal (stale /
        // invalid / a higher price) of the replayed bytes is never rebuilt from the live flow nor re-priced over it: the definitive
        // answer above already ended the replay window (the lock is released), so the customer re-confirms a validated checkout
        if (replay && cq.classify(j)) return { kind: 'replay_requote', order_id: id };
        // PLAN-capp-marketing-offers Q4: 5f's 409 offer_changed, typed — on the EXISTING generic path until the sheet is approved
        { const oc = offerChangedOf(r.status, j); if (oc) return { kind: 'error', order_id: id, status: r.status, error: 'offer_changed', offer_changed: oc }; }
        const rj = await cq.handleRejection({ err: j, shownCents: expected, hasReward: false, retried: silentRetried, sheet: p.sheet });
        if (rj && rj.handled) {
          if (!rj.resend) return { kind: rj.declined ? 'price_declined' : 'error', order_id: id };
          if (typeof rj.expectedNetCents === 'number') expected = rj.expectedNetCents;   // the body now stands behind THIS number
          if (typeof p.onExpected === 'function') { try { p.onExpected(expected); } catch (_) {} }   // the UI shows the ceiling it sends
          if (rj.silent) silentRetried = true;
          fresh = true;   // S4: the accepted-price resend refreshes sent_body at THAT dispatch
          continue;   // the SAME identity (mintNewOrderId is reward-only, never in S2)
        }
        if (method === 'online' && r.status === 500) return { kind: 'payment_not_completed', order_id: id };   // 'Payment not configured'
        return { kind: 'error', order_id: id, status: r.status, error: j.error || null };
      }
      return { kind: 'error', error: 'loop_guard' };
    }
    // r2 P1 #1 RESUME, through the stored credentials ONLY: the stored checkout URL while it is inside its hosted window (from
    // when this placement first saw it), with the ORIGINAL economics — never a re-send, never the new quote
    function resume(live) {
      const id = live.order_id;
      if (typeof live.checkout_url !== 'string' || !live.checkout_url || !Number.isFinite(live.checkout_at) || now() >= live.checkout_at + HOSTED_CHECKOUT_MS) return recoverySheet(id);
      return { kind: 'redirect', order_id: id, url: live.checkout_url, resumed: true, expected_net_cents: live.expected_net_cents, totals: live.totals || null };
    }
    // 202 in_progress ⇒ admitted (recorded); the SAME identity re-sent by THIS instance, bounded, EVERY re-send a new confirmed
    // dispatch (rule i); exhausted ⇒ the 202 stands (unresolved ⇒ recovery)
    // THE order dispatch (Codex guest r2 #1): every network send of an order — the first, a resend, and sendCard's own in-progress
    // re-sends — goes through here, and the guest rules (identity, tender, ticket, read NOW) are checked at the wire
    // Codex G7 r2: the ONLY path to the order endpoints — the URL is a function of the exact body being sent (methodOf), never of a
    // caller's tender; a cash body without a member (guestCardOnly) is refused here as well (the backstop of place()'s check)
    async function dispatchBody(p, body) {
      const url = methodOf(body) === 'online' ? E.chargeOnlineOrder : E.createOrder;
      if (methodOf(body) === 'cash' && cfg.guestCardOnly === true && !memberOf()) return { stop: { kind: 'guest_cash_not_allowed', order_id: body.order_id, local: true } };
      // S4 (Codex r1 #1; owner G=B): scheduling requires an account — a non-member's body carrying scheduled_for is never sent
      if (cfg.schedulingLive === true && body.scheduled_for != null && !memberOf()) return { stop: { kind: 'schedule_needs_account', order_id: body.order_id, local: true } };
      const g = guestGate(p, { ticket: true, id: body.order_id }); if (g) return { stop: g };
      return sendOnce(url, body, p.ctx.headers);
    }
    async function sendCard(id, body, p) {
      const alive = p.alive;
      for (let i = 0; i < IN_PROGRESS_TRIES; i++) {
        if (i > 0 && typeof alive === 'function' && !alive()) return { stop: { kind: 'superseded', order_id: id } };   // r3 P2-3: a torn-down page never re-sends (the record keeps its 202: admitted)
        if (i > 0) { const g = guestGate(p, { ticket: true, id }); if (g) return { stop: g }; }   // before the re-send is even recorded
        if (i > 0) { try { confirmSend(id, 'online'); } catch (e) { return { stop: placeErr(e, id) || await resolveExisting(id) }; } }
        const r = await dispatchBody(p, body);
        if (r.network || r.status !== 202 || !r.parsed) return r;
        try { patchPlace(id, { admitted: true }); } catch (e) { return { stop: placeErr(e, id) || await resolveExisting(id) }; }
        await sleep(BACKOFF_MS(Math.min(i + 1, 2)));   // never poll without a token, never mint — re-send
      }
      return { status: 202, json: { status: 'in_progress' }, parsed: true };
    }
    // fresh / reuse 200: persist the creds AFTER the response and BEFORE the redirect (a failed write ⇒ no redirect, and the
    // send stays UNRESOLVED: the checkout exists but cannot be polled)
    function cardIssued(id, body, j) {
      // Codex guest r1 #4: the contract's SIGNUP GRANT arrives with chargeOnlineOrder's success — kept WITH this order's recovery state
      // (the pay stash) across the redirect, and handed to the placed outcome from there
      if (!writeJSON(PAY_KEY, { order_id: id, t: j.poll_token, order: body, form: null, ts: now(), ...grantOf(j), ...privOf(j), ...(HOSTED ? { rid: cfg.restaurantId, cart_gen: (readPlace() || {}).cart_gen || null } : {}) })) return { kind: 'stash_failed', order_id: id };   // the send stays unresolved
      const r = readPlace();
      const seenAt = r && r.order_id === id && r.checkout_url === j.checkout_url && Number.isFinite(r.checkout_at) ? r.checkout_at : now();
      try { patchPlace(id, { issued: true, checkout_url: j.checkout_url, checkout_at: seenAt, unresolved: false }); } catch (_) {}   // a reused checkout keeps the time it was first seen
      return { kind: 'redirect', order_id: id, url: j.checkout_url };
    }
    // 409 Already paid: payment recovery, never «Pago no completado», never a new payment
    async function alreadyPaid(id) {
      const t = credsFor(id);
      if (t) {
        const p = await pollOnce(id, t);
        if (!p.forbidden) return outcomeOfState(id, p.state, p.json);
      }
      const ok = resolvePlace(id, 'placed');   // (3): the server has said the order is paid; no token ⇒ never poll
      return { kind: 'paid_unverified', order_id: id, ...settledOf(ok) };
    }

    // ── S2-checkout: the SDK card placement INSIDE this machinery (advisor design A–D, 11-08; CONTRACT-sdk-checkout r3) ──
    // ONE recovery path: the same pending_place record, minted / patched the same way. Before EVERY dispatch the attempt is recorded
    // (sdk: true, attempt_id, attempt_state 'sent', dispatched + 1, unresolved) — never a token, PAN or CVV and never the body (card_ref is
    // display only: a new card's body carries its SDK token). An answer that is not a contract outcome is UNKNOWN: placeSdkStatus decides,
    // never a new attempt (the only resend is the SAME attempt_id, which the server answers as a retransmission). A live 'sdk' attempt is
    // resolved by its status before anything else, place() included. «Probar otra tarjeta» = the same order, a new attempt, only after a
    // definitive decline. The cash switch = cancelSdkPending ⇒ safe_to_switch ⇒ released, then place() with replacesOrderId (a NEW id).
    const PC = o.CappPayCard || (root && root.CappPayCard) || (typeof require === 'function' ? require('./capp-pay-card.js') : null);
    // Codex r1 P2-3: the NON-card checkout inputs the server order is bound to (recipient, pin, details, tip, cart, the agreed ceiling) — kept
    // with the record so a reload rebuilds the SAME economics for the same-id retry. Never the card, a token, a ticket or an id
    const INPUT_DROP = ['order_id', 'replaces_order_id', 'checkout_ticket', 'quote_token', 'promise_token', 'card', 'attempt_id'];
    function inputsOf(body) { const b = { ...body }; for (const k of INPUT_DROP) delete b[k]; return JSON.stringify(b); }
    function sdkInputs(id) { const r = readPlace(); if (!r || r.order_id !== id || typeof r.sdk_inputs !== 'string') return null; try { const b = JSON.parse(r.sdk_inputs); return b && typeof b === 'object' ? b : null; } catch (_) { return null; } }
    const withReplaces = (body, p) => (p && typeof p.replacesOrderId === 'string' && p.replacesOrderId && body && body.payment_method !== 'online' ? { ...body, replaces_order_id: p.replacesOrderId } : body);
    const cardRef = (c) => (c && c.kind === 'saved' ? { kind: 'saved', card_id: c.card_id } : c && c.kind === 'new' && c.display ? { kind: 'new', brand: c.display.brand, last4: c.display.last4 } : null);
    // contract §1: a member's Bearer ID token; a guest's checkout ticket bound to THIS order; else no authority (null)
    async function sdkHeaders(p, id) {
      const m = memberOf();
      if (m) { const tok = await memberToken(m); if (!tok || memberOf() !== m) return null; const h = { Authorization: `Bearer ${tok}` }; memberAuth.set(h, m); return h; }   // sdkCall is the ONE lifetime gate (Codex #489)
      const t = p && p.checkoutTicket;   // Codex r5 P2-b: the shared SDK authority — a guest ticket without a valid phone_key sends NOTHING
      return ticketValid(t) && typeof t.phone_key === 'string' && KEY_RE.test(t.phone_key) && (id == null || t.order_id === id) ? { 'X-Sherpa-Order-Ticket': t.ticket } : null;
    }
    async function sdkCall(method, url, body, headers) {
      { const hm = headers ? memberAuth.get(headers) : undefined; if (hm && !live(hm)) return { network: true }; }   // Codex #489: nothing sent (an unknown, never a decline)
      try {
        const r = await sfetch(url, { method, headers: { 'Content-Type': 'application/json', ...(headers || {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
        let j = null; try { j = await r.json(); } catch (_) { j = null; }
        return { status: r.status, json: j && typeof j === 'object' && !Array.isArray(j) ? j : null };
      } catch (_) { return { network: true }; }
    }
    // an attempt that ended with nothing in flight (declined, or never claimed): the record stays (the same order), unlocked
    // settlement is bound to THE attempt it answers (Codex r1 P1-2): a write only while the record still holds that attempt
    function settleSdk(id, state, attemptId) {
      const cur = readPlace();
      if (!cur || cur.order_id !== id || (attemptId != null && cur.attempt_id !== attemptId)) return false;
      try { patchPlace(id, { attempt_state: state, unresolved: false }); return true; } catch (_) { return false; }
    }
    // an answer about an EARLIER attempt than the record's current one says nothing about the current one
    function staleAttempt(id, out) {
      if (typeof out.attempt_id !== 'string') return false;
      const cur = readPlace();
      return !!cur && cur.order_id === id && typeof cur.attempt_id === 'string' && cur.attempt_id !== out.attempt_id;
    }
    // Codex r1 P2-5: the SDK order WON after its cash replacement was refused 409 previous_payment_unresolved — that cash identity was never
    // created server-side (refused before any write) and has not been dispatched since (a re-dispatch clears the mark). Guarded to exactly
    // that record: it ends as the purchase of its cart (the cart the winner paid for), so a later order mints fresh
    function dropRefusedReplacement(winnerId) {
      const cur = readPlace();
      if (!cur || cur.order_id === winnerId || cur.replaced_unresolved !== winnerId || cur.card === true || cur.sdk === true) return;
      resolvePlace(cur.order_id, 'placed');
    }
    function sdkApply(id, out, ident0) {
      if ((out.outcome === 'declined' || out.outcome === 'bank_pending' || out.outcome === 'action_required') && staleAttempt(id, out)) return { kind: 'sdk_pending', order_id: id, stale: true };
      switch (out.outcome) {
        case 'placed': { const ok = resolvePlace(id, 'placed'); dropRefusedReplacement(id); return { kind: 'placed', order_id: id, tracking_token: out.tracking_token, card: { ...out.card }, sdk: true, ...(typeof out.adjust_grant === 'string' ? { adjust_grant: out.adjust_grant } : {}), ...privOf(out), ...promiseOf(out), ...settledOf(ok) }; }
        case 'declined': settleSdk(id, 'declined', out.attempt_id); return { kind: 'sdk_declined', order_id: id, bucket: out.decline };
        case 'action_required': return { kind: 'sdk_pending', order_id: id, challenge: out.challenge };
        case 'bank_pending': return { kind: 'sdk_pending', order_id: id };
        case 'under_review': return { kind: 'sdk_review', order_id: id };
        case 'expired': {
          if (out.safe_to_switch !== true) return { kind: 'sdk_expired', order_id: id, safe: false };
          const cur = readPlace(), intent = !!cur && cur.order_id === id && cur.switch_intent === true;   // Codex r1 P2-9: a remembered cash switch
          const ok = resolvePlace(id, 'released');
          let body = null; try { body = cur && typeof cur.switch_body === 'string' ? JSON.parse(cur.switch_body) : null; } catch (_) { body = null; }
          return intent ? { kind: 'sdk_switched', replaces: id, ...(body ? { body } : {}), ...settledOf(ok) } : { kind: 'sdk_expired', order_id: id, safe: true, ...settledOf(ok) };
        }
        case 'unavailable': settleSdk(id, 'none'); memoSdkPay({ available: false, retry_after_s: out.retry_after_s }, ident0); return { kind: 'sdk_unavailable', order_id: id, retry_after_s: out.retry_after_s };
        case 'not_allowed': settleSdk(id, 'none'); return { kind: 'sdk_not_allowed', order_id: id, reason: out.reason };
        default: return { kind: 'sdk_pending', order_id: id };
      }
    }
    // the durable-state resolver (§4): unknown stays unknown (pending) — never declined, never placed, never a new attempt
    async function sdkStatus(id, p, ident0 = identNow()) {   // C-9a: a chained read keeps its caller's identity
      if (sdkLegacy(id)) return recoverySheet(id);
      if (sdkForeign(id, p)) return HELD_OTHER();
      if (!E.placeSdkStatus || !PC) return { kind: 'sdk_pending', order_id: id };
      const h = await sdkHeaders(p, id); if (!h) return recoverySheet(id);   // no authority to read it (a lost guest ticket ⇒ §1.3 recovery)
      const r = await sdkCall('GET', `${E.placeSdkStatus}?order_id=${encodeURIComponent(id)}`, null, h);
      if (!r.network && r.status === 409 && r.json && r.json.error === 'attempt_unknown') return attemptUnknown(id);
      // Codex r2 P2-4: an absent GUEST order answers 401 guest_auth_required (never 404) — the same bounded window, its cancel carrying the
      // order-bound ticket (sdkHeaders); the 401 itself never releases
      if (!r.network && (r.status === 404 || (r.status === 401 && r.json && r.json.error === 'guest_auth_required' && !memberOf()))) return sdkAbsent(id, p);
      if (r.network || r.status !== 200 || !r.json) return { kind: 'sdk_pending', order_id: id };
      noteNotAbsent(id);
      const out = PC.readPlacement(r.json);
      return out.outcome === 'invalid' ? { kind: 'sdk_pending', order_id: id } : sdkApply(id, out, ident0);
    }
    // D4 F2 (DECISIONS 4445; advisor 11-12): 409 attempt_unknown is the server's PROOF that no authorization happened for the order's
    // attempt — it answers it only when ONE read shows no attempt AND no PSP-call record, and it journals both BEFORE any PixelPay
    // call. The ruled action: re-send the SAME attempt (sdkResend). Only for THIS record's own in-flight attempt; one fresh 409
    // authorizes one re-send (in memory: a reload hears the server again); SDK_MAX_RESENDS on the record bounds it; past it, the
    // normal poll — never a decline, never a new attempt here
    const unknownAttempt = new Map();
    // Codex r1 P1 / advisor contract 11-12: an attempt the server once called unknown is IN DOUBT for the life of the record — its original
    // request may still be in flight (no server fence for it until a cancel's safe answer). In doubt, no refusal ever releases or settles
    // the placement (sdkAnswer): only an authoritative end does. Q-B (Codex P2-2): once the same-attempt budget is spent — or the card is
    // gone (sdkResendInner) — the attempt is settled 'none' on the SAME order and a card is asked for again (a NEW attempt_id)
    function attemptUnknown(id) {
      const cur = readPlace();
      if (!cur || cur.order_id !== id || cur.sdk !== true || cur.attempt_state !== 'sent' || typeof cur.attempt_id !== 'string') return { kind: 'sdk_pending', order_id: id };
      if (cur.doubt !== true) { try { patchPlace(id, { doubt: true }); } catch (_) {} }
      if ((Number(cur.resends) || 0) >= SDK_MAX_RESENDS) { unknownAttempt.delete(id); settleSdk(id, 'none', cur.attempt_id); return { kind: 'sdk_reenter_card', order_id: id }; }
      unknownAttempt.set(id, cur.attempt_id);
      return { kind: 'sdk_resend', order_id: id, resends: Number(cur.resends) || 0 };
    }
    // Codex r1 P2-4: the server holds NO SDK order under this id (status 404). Never a re-mint on a 404 alone: after SDK_ABSENT_READS reads
    // over SDK_ABSENT_MS, the cancel — the server fences the id (3a, RUNBOOK-d4 §5 gate 0) — and only its safe answer releases; the next
    // attempt then mints a NEW sdk_ id (the old one is dead)
    function noteNotAbsent(id) { const cur = readPlace(); if (cur && cur.order_id === id && cur.absent_since != null) { try { patchPlace(id, { absent_since: null, absent_reads: 0 }); } catch (_) {} } }
    async function sdkAbsent(id, p) {
      const cur = readPlace();
      if (!cur || cur.order_id !== id || cur.sdk !== true) return { kind: 'sdk_pending', order_id: id };
      const since = Number.isFinite(cur.absent_since) ? cur.absent_since : now(), reads = (Number(cur.absent_reads) || 0) + 1;
      try { patchPlace(id, { absent_since: since, absent_reads: reads, doubt: true }); } catch (_) {}
      if (reads < SDK_ABSENT_READS || now() - since < SDK_ABSENT_MS) return { kind: 'sdk_pending', order_id: id };
      const rel = await sdkRelease(id, p);
      return rel.ok ? { kind: 'sdk_expired', order_id: id, safe: true, ...settledOf(rel.settled) } : { kind: 'sdk_pending', order_id: id };
    }
    // THE release (advisor contract 11-12): ONLY cancelSdkPending's safe_to_switch:true ends an SDK placement this side — never a refusal,
    // a 404, a timeout, a 401 / 503 or a network error. Released ⇒ the record is gone, so the next attempt mints a NEW sdk_ id
    async function sdkRelease(id, p) {
      if (sdkLegacy(id) || sdkForeign(id, p) || !E.cancelSdkPending || !PC) return { ok: false };
      const h = await sdkHeaders(p, id); if (!h) return { ok: false };
      const r = await sdkCall('POST', E.cancelSdkPending, { order_id: id }, h);
      if (r.network || r.status !== 200 || !r.json || PC.switchStep(r.json) !== 'cash') return { ok: false };
      return { ok: true, settled: resolvePlace(id, 'released') };
    }
    // the card the attempt was made with, rebuilt: a saved card from the record's card_ref (exact); a new card only while the page still
    // holds ITS token (the record never stores one) — anything else ⇒ null
    function attemptCard(ref, c) {
      if (ref && ref.kind === 'saved' && typeof ref.card_id === 'string') return { kind: 'saved', card_id: ref.card_id };
      if (ref && ref.kind === 'new' && c && c.kind === 'new' && typeof c.sdk_token === 'string' && c.sdk_token && c.display && c.display.brand === ref.brand && c.display.last4 === ref.last4) return c;
      return null;
    }
    const sdkResend = (p) => enqueue(() => sdkResendInner(p || {}));
    async function sdkResendInner(p) {
      const ident0 = identNow();   // C-9a
      { const r0 = readPlace(); if (r0 && sdkLegacy(r0.order_id)) return recoverySheet(r0.order_id); }
      if (sdkForeign(null, p)) return HELD_OTHER();
      if (!E.placeSdkOrder || !PC) return { kind: 'sdk_unavailable', local: true };
      const cur = readPlace(), id = cur ? cur.order_id : null;
      if (!cur || cur.sdk !== true || cur.attempt_state !== 'sent' || unknownAttempt.get(id) !== cur.attempt_id) return cur ? { kind: 'sdk_pending', order_id: id } : { kind: 'offline' };
      unknownAttempt.delete(id);
      const attemptId = cur.attempt_id;
      // advisor Q-B (11-12): the card cannot be rebuilt (a new card's token gone with a reload, or no inputs) ⇒ the attempt settled 'none',
      // the SAME sdk_ order kept, the card sheet again — the next card is a NEW attempt on it (finishSdk reuses the order: 3a, Q1)
      const card = attemptCard(cur.card_ref, p.card);
      if (!card || !p.flow || !p.ctx) { settleSdk(id, 'none', attemptId); return { kind: 'sdk_reenter_card', order_id: id }; }
      const h = await sdkHeaders(p, id);
      if (typeof p.alive === 'function' && !p.alive()) return { kind: 'superseded' };
      if (!h) return memberOf() ? { kind: 'offline', order_id: id } : { kind: 'guest_ticket_invalid', local: true };
      const now2 = readPlace();   // re-checked after the one await: still THIS attempt, still in flight
      if (!now2 || now2.order_id !== id || now2.attempt_id !== attemptId || now2.attempt_state !== 'sent') return { kind: 'sdk_pending', order_id: id };
      { const g = guestGate(p, { ticket: true, id }); if (g) return g; }
      const base = C.orderBody(p.flow, { ...p.ctx, orderId: id });
      if (cfg.guestCardOnly === true && !memberOf() && p.checkoutTicket) base.checkout_ticket = p.checkoutTicket.ticket;
      cq.send(base, p.sig, p.expectedNetCents);
      promiseAttach(base, p);   // the arrival window: placeSdkOrder carries it too (PROMISE_GATE records 2f's placeSdkOrder support)
      const body = PC.placeBody(base, card, attemptId, { guest: !memberOf() }, typeof p.replacesOrderId === 'string' ? p.replacesOrderId : null);
      if (!body) { settleSdk(id, 'none', attemptId); return { kind: 'sdk_reenter_card', order_id: id }; }
      try { confirmSend(id, 'online', { resends: (Number(now2.resends) || 0) + 1 }); } catch (e) { return placeErr(e, id) || { kind: 'offline', order_id: id }; }
      return sdkAnswer(id, await sdkCall('POST', E.placeSdkOrder, body, h), attemptId, p, ident0);
    }
    const placeSdk = (p) => enqueue(() => placeSdkInner(p));
    async function placeSdkInner(p) {
      const ident0 = identNow();   // C-9a
      { const r0 = readPlace(); if (r0 && sdkLegacy(r0.order_id)) return recoverySheet(r0.order_id); }   // Codex r5 P2-a
      if (retainedByOther(p)) return HELD_OTHER();   // before the token read, before any request (Codex r2 P1 / r3 P1)
      // Codex r4 P1: no SDK dispatch without a principal to bind it to — a guest whose ticket carries no valid phone_key re-verifies (the
      // normal ticket retry), and nothing is recorded or sent
      { const pr = sdkPrincipal(p); if (pr === null || pr === GUEST_UNKEYED) return memberOf() ? { kind: 'offline', local: true } : { kind: 'guest_ticket_invalid', local: true }; }
      if (!E.placeSdkOrder || !PC) return { kind: 'sdk_unavailable', local: true };
      // the authority FIRST (the one await before the dispatch, Codex r1 P1-1): everything after it is checked and sent with no await between
      const h = await sdkHeaders(p, null);
      if (typeof p.alive === 'function' && !p.alive()) return { kind: 'superseded' };
      if (retainedByOther(p)) return { kind: 'held_other_account', local: true };
      { const g0 = guestGate(p, { ticket: false }); if (g0) return g0; }
      { const hg = hostedGate(p); if (hg) return hg; }
      const live = readPlace();
      if (live && live.sdk === true && live.attempt_state === 'sent') return sdkStatus(live.order_id, p, ident0);   // in flight: status first
      if (live && live.sdk !== true && Number(live.dispatched) > 0) return resolveExisting(live.order_id);   // a DISPATCHED placement of another tender is never paid over
      if (!h) return memberOf() ? { kind: 'offline', order_id: live ? live.order_id : null } : { kind: 'guest_ticket_invalid', local: true };
      let rec;
      try { rec = placeFor('online', p, 'sdk'); } catch (e) { return placeErr(e, null) || { kind: 'error', error: 'placement_lost' }; }
      if (nsOfId(rec.order_id) !== 'sdk') return resolveExisting(rec.order_id);   // D4 F1: a dispatched std order is never paid over (never re-minted)
      { const g = guestGate(p, { ticket: true, id: rec.order_id }); if (g) return g; }
      const attemptId = PC.newAttemptId(randomBytes);
      const base = C.orderBody(p.flow, { ...p.ctx, orderId: rec.order_id });
      if (cfg.guestCardOnly === true && !memberOf() && p.checkoutTicket) base.checkout_ticket = p.checkoutTicket.ticket;
      cq.send(base, p.sig, p.expectedNetCents);
      promiseAttach(base, p);   // the arrival window: placeSdkOrder carries it too (PROMISE_GATE records 2f's placeSdkOrder support)
      const body = PC.placeBody(base, p.card, attemptId, { guest: !memberOf() }, typeof p.replacesOrderId === 'string' ? p.replacesOrderId : null);
      if (!body) return { kind: 'sdk_bad_card', order_id: rec.order_id, local: true };
      try {
        const fr = freezeFirst(rec, p); if (fr.stop) return fr.stop; rec = fr.rec;
        // rule i: the attempt recorded and re-read BEFORE the dispatch (a failed write ⇒ no dispatch)
        rec = confirmSend(rec.order_id, 'online', { sdk: true, owner: sdkPrincipal(p), attempt_id: attemptId, attempt_state: 'sent', card_ref: cardRef(p.card), sdk_inputs: inputsOf(base), body_sig: p.sig == null ? null : String(p.sig), expected_net_cents: num(p.expectedNetCents), totals: p.totals || rec.totals || null });
      } catch (e) { return placeErr(e, rec.order_id) || { kind: 'offline', order_id: rec.order_id }; }
      const id = rec.order_id;
      if (typeof p.onDispatch === 'function') { try { p.onDispatch(id); } catch (_) {} }   // the UI keeps the sent order for a reload (Codex r1 P1-4)
      return sdkAnswer(id, await sdkCall('POST', E.placeSdkOrder, body, h), attemptId, p, ident0);
    }
    // a placeSdkOrder answer for (id, attemptId) — the first send and an attempt_unknown re-send alike
    async function sdkAnswer(id, r, attemptId, p, ident0) {
      if (r.network || r.status >= 500 || !r.json) return sdkStatus(id, p, ident0);                        // unknown ⇒ the status, never a new attempt
      if (r.status === 200) { const out = PC.readPlacement(r.json); return out.outcome === 'invalid' ? sdkStatus(id, p, ident0) : sdkApply(id, out, ident0); }
      // Codex r1 P1: a refusal of a request whose attempt is IN DOUBT (a re-send, or any send on a record the server once called unknown)
      // proves nothing about the original — held: the attempt stays in flight and the status decides (never released, never settled)
      { const cur = readPlace(); if (cur && cur.order_id === id && (cur.doubt === true || Number(cur.resends) > 0)) return { kind: 'sdk_pending', order_id: id, held: true }; }
      // Codex r1 P2-6: a quote refusal is pre-admission (nothing claimed): the attempt released, the checkout re-quotes
      if (cq.classify(r.json)) { settleSdk(id, 'none', attemptId); return { kind: 'replay_requote', order_id: id }; }
      // CONTRACT A3: the saved card is not the caller's usable card — refused before any claim or write: the attempt released, the card re-chosen
      if (r.status === 409 && r.json && r.json.error === 'saved_card_unavailable') { settleSdk(id, 'none', attemptId); return { kind: 'sdk_card_unavailable', order_id: id }; }
      const cr = commonRefusal({ status: r.status, json: r.json, parsed: true });
      // an item refusal changes the cart, so the order cannot be reused: it ends ONLY through the cancel's safe answer (then a NEW sdk_ id);
      // not yet safe ⇒ held (the status decides)
      if (cr && ITEM_REFUSALS.has(cr.kind)) { const rel = await sdkRelease(id, p); return rel.ok ? { ...cr, order_id: id, ...settledOf(rel.settled) } : { kind: 'sdk_pending', order_id: id, held: true }; }   // Codex r2 P2-3: nothing settled before the release
      if (cr) { settleSdk(id, 'none', attemptId); return { ...cr, order_id: id }; }                   // the intake gates refuse before any claim
      if (r.status === 401 || r.status === 404) return recoverySheet(id);
      return sdkStatus(id, p, ident0);
    }
    // §5 «Pagar en efectivo»: cash only once the SERVER says safe_to_switch (advisor r3 A: an order that ever touched the SDK path is ALWAYS
    // switched — never a client-side guess about admission; a never-admitted / unknown order answers safe_to_switch:true); otherwise poll
    // (never cash). A switch not yet safe is
    // REMEMBERED on the record (Codex r1 P2-9) and completes when a later status says «expired, safe»
    const sdkSwitchToCash = (id, p) => enqueue(() => sdkSwitchInner(id, p));
    async function sdkSwitchInner(id, p) {
      if (sdkLegacy(id)) return recoverySheet(id);
      if (sdkForeign(id, p)) return HELD_OTHER();
      if (!E.cancelSdkPending || !PC) return { kind: 'sdk_pending', order_id: id };
      const h = await sdkHeaders(p, id); if (!h) return recoverySheet(id);
      // BEFORE the request: a crash keeps the intent — and the cash order's inputs (Codex r2 P2: a reload completes the SAME transition)
      // D4 F3: INPUTS only — never the SDK order's id (nor a replaces): it restores the flow, and can never be sent as an order body
      let sb = null; try { if (p && p.flow && p.ctx) { const b = C.orderBody({ ...p.flow, pay: 'cash' }, { ...p.ctx, orderId: id }); delete b.order_id; delete b.replaces_order_id; sb = JSON.stringify(b); } } catch (_) { sb = null; }
      try { patchPlace(id, { switch_intent: true, ...(sb ? { switch_body: sb } : {}) }); } catch (_) {}
      const r = await sdkCall('POST', E.cancelSdkPending, { order_id: id }, h);
      if (r.status === 409 && r.json && r.json.error === 'already_placed') return sdkStatus(id, p);
      if (r.network || r.status !== 200 || !r.json || PC.switchStep(r.json) !== 'cash') return { kind: 'sdk_pending', order_id: id, switching: true };
      const cur = readPlace(); let body = null;   // the stored cash inputs travel with the completion (a reload restores the flow from them)
      try { body = cur && cur.order_id === id && typeof cur.switch_body === 'string' ? JSON.parse(cur.switch_body) : null; } catch (_) { body = null; }
      const ok = resolvePlace(id, 'released');
      return { kind: 'sdk_switched', replaces: id, ...(body ? { body } : {}), ...settledOf(ok) };
    }
    async function listCards() {
      if (!E.listCards || !memberOf()) return null;
      const h = await sdkHeaders(null, null); if (!h) return null;
      const r = await sdkCall('GET', E.listCards, null, h);
      return !r.network && r.status === 200 && r.json && Array.isArray(r.json.cards) ? r.json : null;
    }
    // D4 F5 (advisor Q2 ruled 11-12): THIS restaurant's availability (?restaurant_id=: the flag ∩ its allowlist entry — the placement gate),
    // memoized PER restaurant so the checkout's first paint reads it synchronously (cached-first; the request is a silent revalidation). A
    // cached «false» stands only until its retry_after_s — then unknown again (the server decides). An older server ignores the query
    // C-9a (BUILD-capp-C9 r3 §3.1–3.4): the answer belongs to the IDENTITY that asked — keyed by its stamp (`guest` | `u:<uid>`), never
    // read by another stamp; written only while that identity (stamp + the shell's generation, `o.identityGen`) is still the one that
    // asked, captured BEFORE the request's first await (identNow). The shell purges every SDK_PAY_RE key on its identity transitions
    const stampOf = () => { const u = uidNow(); return u ? 'u:' + u : 'guest'; };
    const identGen = typeof o.identityGen === 'function' ? o.identityGen : () => 0;
    const identNow = () => ({ stamp: stampOf(), gen: identGen() });
    // Codex #687 P2-2 (r3 §3.3): a DESTROYED instance (its store unmounted; the shell's generation does not move) is never the identity that
    // asked — no cache write and no status answer after destroy(). ONE check: both writers (memoSdkPay) and the status return read it
    const sameIdent = (a, b) => !dead && !!a && !!b && a.stamp === b.stamp && a.gen === b.gen;
    const sdkPayKey = (stamp) => `capp:${cfg.restaurantId}:sdk_pay:${stamp}`;
    // C-9b (r3 §3.5): ONE writer of the entry — an answer `{available, retry_after_s}`, or a member's DENIAL MARKER `{denied: true}` (a public
    // «false» she received because her token could not be read: fail closed until HER authenticated answer replaces it)
    const memoSdkPay = (a, ident0) => { if (!sameIdent(ident0, identNow())) return; writeJSON(sdkPayKey(ident0.stamp), a.denied === true ? { denied: true, at: now() } : { available: a.available, retry_after_s: a.retry_after_s, at: now() }); };
    const sdkPayMarked = (stamp) => { const v = readJSON(sdkPayKey(stamp)); return !!v && v.denied === true; };
    function sdkPayCached() {
      const v = readJSON(sdkPayKey(stampOf()));
      if (v && v.denied === true) return { available: false, held: true };   // C-9b: the marker — no `until`, it never lapses on retry_after_s
      if (!v || typeof v.available !== 'boolean' || !Number.isFinite(v.at) || !Number.isInteger(v.retry_after_s)) return null;
      if (v.available === false && now() >= v.at + v.retry_after_s * 1000) return null;
      return { available: v.available, retry_after_s: v.retry_after_s, ...(v.available === false ? { until: v.at + v.retry_after_s * 1000 } : {}) };   // Codex r1 P2-6: the false's end
    }
    async function sdkPayStatus() {
      if (!E.sdkPayStatus) return null;
      const ident0 = identNow();
      // C-9b (r3 §3.5): a member's read carries HER Bearer — through sdkHeaders' member branch only (a header; never the URL, never a log), so
      // the server answers her admission. Her token unreadable ⇒ the read goes out with NO credentials (the public answer, never an error)
      const m = memberOf();
      const h = m ? await sdkHeaders(null, null) : null;
      if (!sameIdent(ident0, identNow()) || (m && m.moved)) return null;   // another identity now (or the SDK's user is not this member): nothing sent
      const r = await sdkCall('GET', `${E.sdkPayStatus}?restaurant_id=${encodeURIComponent(cfg.restaurantId)}`, null, h || {});
      const a = !r.network && r.status === 200 && r.json && typeof r.json.available === 'boolean' && Number.isInteger(r.json.retry_after_s) ? { available: r.json.available, retry_after_s: r.json.retry_after_s } : null;   // `admission` (S-1) accepted, unused
      if (!sameIdent(ident0, identNow())) return null;   // C-9a: another identity now — not its answer (no answer: the UI keeps what it has)
      if (!a) return null;
      // C-9b r2 (Codex #748 P2): an answer is HERS only when the server says it verified her (`auth: 'member'`) — a Bearer SENT is not enough:
      // the server answers public on a rejected or late verification. Anything else is public and takes the marker path
      const mine = r.json.auth === 'member';
      // a guest's answer, or the member's OWN, is stored (replacing any marker). A member's PUBLIC answer is never stored as hers: a «false»
      // marks her (fail closed); while marked, ANY public answer reaches her as «unavailable», held (no expiry at the UI); a public «true» for
      // an unmarked member is returned and not stored
      const own = !m || mine, marked = !own && (a.available === false || sdkPayMarked(ident0.stamp));
      const store = own ? a : a.available === false ? { denied: true } : null;
      if (store) memoSdkPay(store, ident0);
      return marked ? { available: false, retry_after_s: a.retry_after_s, held: true } : a;
    }
    // the UI's resolver (poll / resume): a record with a pending cash switch is resolved by RE-SENDING the idempotent cancelSdkPending (Codex r4
    // P2-1: a lost cancel reply never strands it — the status of a cancelled order cannot answer the switch), through the money queue; the
    // stored cash inputs (switch_body) are kept (patchPlace merges). Anything else: its status
    function sdkResolve(id, p) {
      const cur = readPlace();
      if (cur && cur.order_id === id && cur.sdk === true && cur.switch_intent === true) return enqueue(() => sdkSwitchInner(id, p));
      return sdkStatus(id, p);
    }
    // the live SDK attempt this device holds (boot / resume ⇒ the status first)
    function sdkLive() { const r = readPlace(); return sdkUnresolved(r) ? r.order_id : null; }

    // ── the hosted-checkout return: ?pay=complete|cancel&order=&t= ──
    async function handleReturn(search) {
      const q = new URLSearchParams(search || '');
      const pay = q.get('pay');
      if (!pay) return null;
      const s = readPay();
      let id = q.get('order'); let t = q.get('t');
      if (s && (!id || s.order_id === id)) { id = id || s.order_id; t = t || s.t; }
      if (pay === 'cancel') {
        // no usable creds: never «Tu banco no autorizó» without an authoritative answer — recovery, locked (S2b r1 P2-5)
        // OWNER (B), 2026-10-26: NO record and NO creds ⇒ the pending sheet once, nothing locked (a cancel almost surely charged
        // nothing); ANY record on file (cash or card, r3 P2-5) keeps the fail-closed lock
        if (!id || !t) { const r = readPlace(); const lid = r ? r.order_id : null; if (lid) lockPending(lid); return lid && r.card !== true ? recoverySheet(lid) : pendingSheet(lid || id || null); }
        const p = await Promise.race([pollOnce(id, t), timeout(CANCEL_CHECK_MS).then(() => ({ state: 'pending', json: {} }))]);
        // the authoritative poll state wins (P2 #5); a server that still says pending LOCKS the order (the pending held state)
        if (p && !p.forbidden && p.state !== 'pending') return outcomeOfState(id, p.state, p.json);
        lockPending(id);
        return pendingSheet(id);
      }
      if (pay !== 'complete' || !id || !t) return { kind: 'confirming', order_id: id || null, state: 'pending' };
      const deadline = now() + POLL_DEADLINE_MS;
      while (now() < deadline) {
        const p = await pollOnce(id, t);
        if (p.forbidden) return recoverySheet(id);
        if (p.state !== 'pending') {
          const out = outcomeOfState(id, p.state, p.json);
          if (out.kind !== 'confirming' || p.state === 'verifying' || p.state === 'scheduled_review') return out;
        }
        await sleep(POLL_EVERY_MS);
      }
      return { kind: 'confirming', order_id: id, state: 'timeout' };   // the webhook confirms later; creds kept
    }

    // ── §4: the guest's checkout code (PLAN-capp-signin-required r5.4; the CONFIRMED wire contract, advisor 2026-10-27) — WhatsApp
    //    only; the ticket is bound to phone + restaurant + cart fingerprint + the order id and expires (TICKET_TTL_MS). Never retried by itself ──
    const TICKET_TTL_MS = 15 * 60 * 1000;
    function ticketValid(t) { return !!t && typeof t.ticket === 'string' && t.ticket && Number.isFinite(t.expires_at) && now() < t.expires_at; }
    const secs = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v)) : null);
    // the deployment identity (X-Client-*): SherpaClient adds it only on ITS identity endpoints, and the server gates these two on
    // X-Client-Deployment (advisor 2026-10-27) — so they carry it here, from the same module; unstamped ⇒ {} (inert)
    const clientIdentity = () => { const S = root && root.SherpaClient; try { const h = S && typeof S.headers === 'function' ? S.headers() : null; return h && typeof h === 'object' ? h : {}; } catch (_) { return {}; } };
    // S4 P2: quoteOrder's `schedule_only` read (1d19ea94): app-scoped, its own limiter; never a pricing call. A plain result — the
    // served schedule, or null (any failure / 429 ⇒ the schedule in hand stays; the server validates at placement)
    async function scheduleOnly() {
      if (cfg.schedulingLive !== true || !E.quoteOrder) return null;
      const r = await sendOnce(E.quoteOrder, { schedule_only: true, entry_mode: C.ENTRY_MODE, restaurant_id: cfg.restaurantId });
      return !r.network && r.parsed && r.status === 200 && r.json.ok === true && r.json.schedule && typeof r.json.schedule === 'object' ? r.json.schedule : null;
    }
    async function requestCheckoutCode({ phone, cartFp }) {
      if (!E.requestCheckoutCode) return { kind: 'offline' };
      const r = await sendOnce(E.requestCheckoutCode, { phone_e164: phone, restaurant_id: cfg.restaurantId, cart_fp: cartFp }, clientIdentity());
      if (r.network || !r.parsed) return { kind: 'offline' };
      const j = r.json;
      if (r.status === 200 && j.ok === true) return { ok: true, resendInS: secs(j.resend_in_s) ?? 60 };
      if (r.status === 429 && j.error === 'rate_limited') return { kind: 'rate_limited', retryInS: secs(j.retry_in_s) ?? 600 };
      if (r.status === 502 && j.error === 'send_failed') return { kind: 'send_failed', attempt: secs(j.attempt) ?? 1, max: secs(j.max_attempts) ?? 3 };
      if (r.status === 400 && j.error === 'country_not_allowed') return { kind: 'country_not_allowed' };
      return { kind: 'offline' };
    }
    // the identity the next place() dispatches under — the live record's, else one minted NOW (place reuses it: readPlace() ||
    // mintPlace); the checkout ticket is bound to it. A failed write ⇒ null (nothing to bind; the caller retries)
    // D4 F1: minted in the namespace of the tender the guest pays with (p.sdk ⇔ the in-app SDK card); a later namespace re-mint unbinds the
    // ticket ⇒ the existing guest_ticket_invalid re-ask
    function orderIdForCode(p) {
      try { return placeFor(p && p.flow && p.flow.pay === 'online' ? 'online' : 'cash', p || {}, p && p.sdk === true ? 'sdk' : 'std').order_id; } catch (_) { return null; }
    }
    // Codex r3 P1: the device's key for a guest phone (the SDK record's principal) — SHA-256 over the phone's digits; null ⇒ none
    async function phoneKeyOf(phone) {
      const d = String(phone || '').replace(/\D/g, ''); if (!d) return null;
      try { const h = await subtle.digest('SHA-256', Uint8Array.from(`capp-guest-phone\n${d}`, (c) => c.charCodeAt(0))); return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, '0')).join(''); } catch (_) { return null; }
    }
    async function verifyCheckoutCode({ phone, cartFp, code, orderId }) {
      if (!E.verifyCheckoutCode || typeof orderId !== 'string' || !orderId) return { kind: 'offline' };
      const r = await sendOnce(E.verifyCheckoutCode, { phone_e164: phone, restaurant_id: cfg.restaurantId, cart_fp: cartFp, order_id: orderId, code }, clientIdentity());
      if (r.network || !r.parsed) return { kind: 'offline' };
      const j = r.json;
      // Codex r4 P1: a ticket is handed over ONLY with its phone_key — a failed derivation is the normal retry (never a keyless ticket)
      if (r.status === 200 && j.ok === true && typeof j.checkout_ticket === 'string' && j.checkout_ticket) { const phone_key = await phoneKeyOf(phone); if (!phone_key) return { kind: 'offline' };
        return { ok: true, ticket: { ticket: j.checkout_ticket, phone, phone_key, cart_fp: cartFp, order_id: orderId, expires_at: now() + TICKET_TTL_MS } }; }
      if (r.status === 400 && (j.error === 'code_wrong' || j.error === 'code_expired')) return { kind: j.error };
      if (r.status === 429 && j.error === 'too_many_attempts') return { kind: 'too_many_attempts', retryInS: secs(j.retry_in_s) ?? 600 };
      return { kind: 'offline' };
    }

    // PLAN-capp-tip-step r6 → RULE 20 (advisor 11-13; 3a's getMyLastTip, PLAN-3a-capp-member-reads r4): the member's LAST TIP — ONE
    // GET of the endpoint with the ID token in the x-firebase-id-token HEADER (never a URL or a body: the old RTDB REST read put it in
    // the URL's auth query parameter). A UX hint: any failure / another identity ⇒ cents null (the step's L 20). Answers { uid, cents } so the caller binds it
    // to the identity it was read for; nothing is stored on the device.
    async function lastTip() {
      const m = memberOf();
      if (!m || typeof m.uid !== 'string' || !m.uid || typeof E.getMyLastTip !== 'string' || !E.getMyLastTip) return { uid: m && m.uid != null ? String(m.uid) : null, cents: null };
      const tok = await memberToken(m);
      if (!tok || !live(m)) return { uid: m.uid, cents: null };
      try {
        const r = await sfetch(`${E.getMyLastTip}?context=platform`, { method: 'GET', headers: { 'x-firebase-id-token': tok } });
        if (!r || r.status !== 200 || memberOf() !== m) return { uid: m.uid, cents: null };
        let j = null; try { j = await r.json(); } catch (_) { j = null; }
        const c = j && typeof j === 'object' && j.ok === true ? j.cents : undefined;
        return { uid: m.uid, cents: Number.isSafeInteger(c) && c >= 0 && c <= 200000 ? c : null };
      } catch (_) { return { uid: m.uid, cents: null }; }
    }

    // the order body a card send stashed (the return restores the checkout from it)
    function stashedOrder(id) { const s = readPay(); return s && s.order_id === id && s.order && typeof s.order === 'object' ? s.order : null; }

    return { quote, latestQuote, quotePromise, promiseFor, place, placeSdk, sdkResend, sdkStatus, sdkResolve, sdkSwitchToCash, sdkLive, sdkInputs, listCards, sdkPayStatus, sdkPayCached, lastTip, handleReturn, resolveExisting, resolveStatus, requestCheckoutCode, verifyCheckoutCode, orderIdForCode, phoneKeyOf, scheduleOnly, ticketValid, TICKET_TTL_MS, readPlace: readPlaceView, clearPlace, genOrderId, expiresAtOf, credsFor, stashedOrder,
      reconcile, cartFreeze, holdsLock, newGen, readStrict, writeStrict, removeStrict, hosted: HOSTED,
      confirmQuote: cq, PLACE_KEY, retainedSend, retainedByOther, heldBySdk, destroy() { dead = true; } };
  }

  // C-9a: EVERY availability key — each stamp's AND the pre-C-9 unstamped one (group 1 = the stamp, undefined for the old key). The
  // shell's identity transitions purge by it (one source)
  const SDK_PAY_RE = /^capp:[^:]+:sdk_pay(?::(guest|u:.+))?$/;
  return { createApi, SDK_PAY_RE, cardsRead, cardRemove, tokenUsable, acceptToken, tokenExpMs, jwtPayload, tokenUid, TOKEN_SKEW_MS, TOKEN_MAX_AHEAD_MS, CAPP_SEND_GRACE_MS, HOSTED_CHECKOUT_MS, MAX_PLACEMENT_MS, MAX_TRIES, LOCK_INTERRUPTED_CARD };
});
