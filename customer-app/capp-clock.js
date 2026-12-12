// Customer app C-8 Part A (BUILD-capp-C8-r4 §3A + the advisor's 12-11 addendum; owner Q-clock YES 12-09) — the ONE server clock behind
// «Cierra en N min». Pure, UMD, brand-agnostic (every restaurant, rule 6d). Never awaited on first paint (rule 7).
//
//   createServerClock({ storage, now, perf }) → { sample(r, sent, recv), serverNow(), valid() }
//     sample    takes ONLY a fresh directory 200's `server_now` (integer ms, 5f D-9): never a 304 / non-200, never a response with an
//               `Age` > 0 (an HTTP cache replay), never a round trip under 20 ms (a local cache hit, not a network trip) or over 10 s
//               (the offset's error is half the round trip). offset = server_now − (sent + recv) / 2, both on the WALL clock (it
//               survives a reload). Persisted { v:1, offset_ms, sampled_at } — no monotonic value is ever persisted or compared
//               across documents.
//     serverNow the server's time now (ms), or null: no offset; older than 24 h from sampled_at (or sampled «in the future»: the wall
//               clock moved back while the app was closed); or the device wall clock moved inside THIS document — base = wall −
//               monotonic, recorded at the sample / the load, moved by more than 2 s ⇒ dropped in memory AND storage
//   soonMinutes(hours, ms) → N (1..30, rounded up) while the store is open within 30 min of its closing on the day of `ms`; null
//               otherwise (31 min or more, at / after the closing, before opening, a closed day, unreadable hours, no time). The hours
//               are the config's [h1,m1,h2,m2] | null ×7 (Sun..Sat), read device-local exactly as capp-ui / capp-home read them.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CappClock = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const KEY = 'capp:server_clock';
  const VALID_MS = 24 * 3600 * 1000, JUMP_MS = 2000, RTT_MIN_MS = 20, RTT_MAX_MS = 10000, SOON_MIN = 30;

  function createServerClock(opts) {
    const o = opts || {}, storage = o.storage || null;
    const now = typeof o.now === 'function' ? o.now : () => Date.now();
    const perf = typeof o.perf === 'function' ? o.perf : null;
    let off = null, base = null, loaded = false;
    const baseNow = () => (perf ? Number(now()) - Number(perf()) : null);
    function drop() {
      off = null; base = null;
      try { if (storage && storage.getItem(KEY) !== null) storage.removeItem(KEY); } catch (_) {}
    }
    function load() {
      loaded = true;
      let rec = null;
      try { const s = storage && storage.getItem(KEY); rec = s ? JSON.parse(s) : null; } catch (_) { rec = null; }
      if (rec && typeof rec === 'object' && rec.v === 1 && Number.isFinite(rec.offset_ms) && Number.isFinite(rec.sampled_at)) {
        off = { offset_ms: rec.offset_ms, sampled_at: rec.sampled_at }; base = baseNow();
      } else drop();   // absent: a no-op; unreadable / another version: removed
    }
    function sample(r, sent, recv) {
      if (!r || r.status !== 200 || !r.body || typeof r.body !== 'object') return false;
      const s = r.body.server_now;
      if (!Number.isSafeInteger(s) || s <= 0) return false;
      if (Number.isFinite(r.age) && r.age > 0) return false;
      const rtt = Number(recv) - Number(sent);
      if (!(rtt >= RTT_MIN_MS && rtt <= RTT_MAX_MS)) return false;
      loaded = true;
      off = { offset_ms: s - (Number(sent) + Number(recv)) / 2, sampled_at: Number(recv) };
      base = baseNow();
      try { if (storage) storage.setItem(KEY, JSON.stringify({ v: 1, offset_ms: off.offset_ms, sampled_at: off.sampled_at })); } catch (_) {}
      return true;
    }
    function serverNow() {
      if (!loaded) load();
      if (!off) return null;
      const t = Number(now()), age = t - off.sampled_at;
      if (!(age >= -JUMP_MS && age <= VALID_MS)) { drop(); return null; }
      if (base !== null && Math.abs(baseNow() - base) > JUMP_MS) { drop(); return null; }
      return t + off.offset_ms;
    }
    return { sample, serverNow, valid: () => serverNow() !== null };
  }

  function soonMinutes(hours, ms) {
    if (!Number.isFinite(ms)) return null;
    const d = new Date(ms), h = hours && hours[d.getDay()];
    if (!Array.isArray(h) || h.length !== 4) return null;
    const mid = new Date(ms); mid.setHours(0, 0, 0, 0);
    const open = mid.getTime() + (h[0] * 60 + h[1]) * 60000, close = mid.getTime() + (h[2] * 60 + h[3]) * 60000;
    if (ms < open || ms >= close) return null;
    const n = Math.ceil((close - ms) / 60000);
    return n <= SOON_MIN ? n : null;
  }

  return { createServerClock, soonMinutes, KEY, VALID_MS, JUMP_MS, RTT_MIN_MS, RTT_MAX_MS, SOON_MIN };
});
