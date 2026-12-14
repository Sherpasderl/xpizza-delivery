// Customer app — the checkout ARRIVAL WINDOW (owner 12-13: checkout shows AND saves the server's window, Uber Eats style; mockup
// GgaCRCbiV2bBRx6VDczuGe approved with its 4 recs). The ONE place the capp reads the server's window (2f WIRE-promise-window §1–§7; the
// quote's NESTED handler shape ruled by the advisor 12-13). Pure, UMD, brand-agnostic (every restaurant, rule 6d); never awaited on first
// paint (rule 7). The phone never computes a window: it only reads, formats and carries the server's (rule 11, no straight-line ETA).
//
//   win(w)                   { lo, hi } when both are finite and lo < hi; else null (no-time)
//   readQuote(resp)          the quote → { win, token }. resp = { display_window: { lo, hi, reason }, promise_token, exp }. Any non-null
//                            reason ⇒ no-time AND no token (the customer never sees a half-trusted time). The token is OPAQUE: never decoded.
//   readPlaced(resp, mode)   a placement reply (createOrder / chargeOnlineOrder, delayed confirmation included) → the saved window or null:
//                            delivery reads promised_window, pickup promised_ready_window (never the other's); a *_reason ⇒ null
//   readTracking(rec, mode)  order_tracking/{token} → { promised, display, late }: promised is fixed; display_window is separate (tightens
//                            or slips) and falls back to the promise on a record without one; late = display.hi > promised.hi (strict)
//   rangeText(w, tzMin)      «7:40 – 7:55 p.m.» (the period once) / «11:50 a.m. – 12:05 p.m.»; local to the SERVED zone (the schedule's
//                            tz_offset_min), never the device; no zone ⇒ null (never a guessed zone)
//   lines(w, { where, mode, nowMs, tzOffsetMin })
//                            the mockup copy: checkout «Llega hoy» / «Listo hoy» (frames 1, 2); order + tracker «Llega» / «Listo» today
//                            (frames 3, 4); «… mañana» (frames 8, 9); beyond tomorrow v6's token «Llega sáb 19 dic · 5:00 – 5:30 p.m.»
//                            (advisor 12-13; `inline` is the one-line form, the · only before a date); no-time ⇒ «Hora por confirmar» (7)
//   lateNote(t, tzMin)       «Va un poco tarde. Antes: <promised>» when t.late (frame 6), else null
//   keyOf({ restaurantId, destination, mode, slot, cartSig })
//                            the quote's identity — what the server binds the token to (restaurant, mode, destination, slot, and the exact
//                            item count it derives from the cart: the capp keys the cart's signature, never its own count); destination is
//                            the caller's opaque string, required for delivery, ignored for pickup (sent as null, 2f §1a); null when there
//                            is nothing to quote
//   createPromiseStore({ now, maxAgeMs })
//                            put(key, quote) · cached(key) → { win } | undefined (cold: the caller keeps the line's height, empty —
//                            never «Hora por confirmar» while loading) · attach(body, key) → adds body.promise_token ONLY when the live
//                            token was quoted for `key` (capp-confirm-quote's rule: a token for another order is worse than none — the
//                            server would recompute anyway, but the window shown would not be the one saved). ONE live token (the latest
//                            quote); the display cache keeps up to CACHE_MAX keys for maxAgeMs (device clock both ways, so skew-free).
//                            Expiry is the server's call: a token past its exp is still sent (the writer recomputes).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CappArrival = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const MIN = 60000, DAY = 86400000, CACHE_MAX = 8, MAX_AGE_MS = 10 * MIN;
  const NOTIME = 'Hora por confirmar';
  // v6's own date token (capp-shell-ui dayText: «sáb 11 oct»)
  const DOW = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'], MON3 = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
  const isObj = (x) => !!x && typeof x === 'object';

  const win = (w) => (isObj(w) && isNum(w.lo) && isNum(w.hi) && w.lo < w.hi ? { lo: w.lo, hi: w.hi } : null);

  function readQuote(resp) {
    const d = isObj(resp) && isObj(resp.display_window) ? resp.display_window : null;
    const w = d && d.reason == null ? win(d) : null;
    const token = w && typeof resp.promise_token === 'string' && resp.promise_token ? resp.promise_token : null;
    return { win: w, token };
  }

  const FIELD = { delivery: 'promised_window', pickup: 'promised_ready_window' };
  function promisedOf(r, mode) {
    const f = FIELD[mode];
    if (!f || !isObj(r) || r[f + '_reason'] != null) return null;
    return win(r[f]);
  }
  const readPlaced = (resp, mode) => promisedOf(resp, mode);

  function readTracking(rec, mode) {
    const promised = promisedOf(rec, mode);
    const display = (isObj(rec) && win(rec.display_window)) || promised;
    return { promised, display, late: !!(promised && display && display.hi > promised.hi) };
  }

  const local = (ms, tz) => { const d = new Date(ms + tz * MIN); return { h: d.getUTCHours(), m: d.getUTCMinutes(), dow: d.getUTCDay(), date: d.getUTCDate(), mo: d.getUTCMonth(), day: Math.floor((ms + tz * MIN) / DAY) }; };
  const hm = (l) => `${(l.h % 12) || 12}:${String(l.m).padStart(2, '0')}`;
  const ap = (l) => (l.h < 12 ? 'a.m.' : 'p.m.');
  function rangeText(w, tz) {
    const v = win(w);
    if (!v || !isNum(tz)) return null;
    const a = local(v.lo, tz), b = local(v.hi, tz);
    return ap(a) === ap(b) ? `${hm(a)} – ${hm(b)} ${ap(b)}` : `${hm(a)} ${ap(a)} – ${hm(b)} ${ap(b)}`;
  }

  function lines(w, o) {
    const opt = o || {}, v = win(w), range = rangeText(v, opt.tzOffsetMin);
    if (!range || !isNum(opt.nowMs) || !FIELD[opt.mode]) return { lead: null, range: null, none: true, text: NOTIME };
    const s = local(v.lo, opt.tzOffsetMin), off = s.day - local(opt.nowMs, opt.tzOffsetMin).day;
    const verb = opt.mode === 'pickup' ? 'Listo' : 'Llega';
    const far = off > 1, day = off <= 0 ? (opt.where === 'checkout' ? 'hoy' : '') : off === 1 ? 'mañana' : `${DOW[s.dow]} ${s.date} ${MON3[s.mo]}`;
    const lead = day ? `${verb} ${day}` : verb;
    return { lead, range, none: false, inline: `${lead}${far ? ' · ' : ' '}${range}` };
  }

  function lateNote(t, tz) {
    if (!isObj(t) || !t.late) return null;
    const r = rangeText(t.promised, tz);
    return r ? `Va un poco tarde. Antes: ${r}` : null;
  }

  function keyOf(q) {
    const o = q || {}, str = (x) => typeof x === 'string' && x !== '';
    if (!str(o.restaurantId) || !FIELD[o.mode] || !str(o.cartSig)) return null;
    const dest = o.mode === 'pickup' ? null : str(o.destination) ? o.destination : undefined;
    const slot = o.slot == null ? null : isNum(o.slot) ? o.slot : undefined;
    if (dest === undefined || slot === undefined) return null;
    return JSON.stringify([o.restaurantId, o.mode, dest, slot, o.cartSig]);
  }

  function createPromiseStore(opts) {
    const o = opts || {};
    const now = typeof o.now === 'function' ? o.now : () => Date.now();
    const maxAge = isNum(o.maxAgeMs) && o.maxAgeMs > 0 ? o.maxAgeMs : MAX_AGE_MS;
    const cache = new Map();    // key → { win, at } (insertion order = age)
    // Codex #865 P2-3: a token PER KEY (was: only the latest quote's) — returning to a cached selection (delivery → pickup → delivery) shows
    // that key's window AND sends that key's token. The display age never drops a token: the server alone judges its expiry (⇒ recompute)
    const tokens = new Map();   // key → token | null (insertion order = age; the same bound as the display cache)
    const trim = (m) => { while (m.size > CACHE_MAX) m.delete(m.keys().next().value); };
    function put(key, quote) {
      if (key == null) return false;
      const q = isObj(quote) ? quote : {};
      cache.delete(key); cache.set(key, { win: win(q.win), at: Number(now()) }); trim(cache);
      tokens.delete(key); tokens.set(key, typeof q.token === 'string' && q.token ? q.token : null); trim(tokens);
      return true;
    }
    function cached(key) {
      const e = key == null ? null : cache.get(key);
      if (!e) return undefined;
      if (Number(now()) - e.at > maxAge) { cache.delete(key); return undefined; }
      return { win: e.win };
    }
    function attach(body, key) {
      const tok = isObj(body) && key != null ? tokens.get(key) : null;
      if (!tok) return false;
      body.promise_token = tok;
      return true;
    }
    return { put, cached, attach, size: () => cache.size };
  }

  return { win, readQuote, readPlaced, readTracking, rangeText, lines, lateNote, keyOf, createPromiseStore, NOTIME, CACHE_MAX, MAX_AGE_MS };
});
