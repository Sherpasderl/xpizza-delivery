'use strict';
const { withPath } = require('../test/_ref-path');   // the SDK's path API on fake refs (Codex #404 P1)
// H1a test helper — a tiny in-memory RTDB stand-in (ref().once/set/update/remove/transaction) for the merchant unit tests.
// It mirrors the Admin SDK surface the merchant modules use, nothing more. `failReads` makes the next reads under a prefix
// throw (an injected outage); `onTxn` lets a test interleave a write between a transaction's read and its commit.
// `afterUpdater(path, proposed)` (one-shot, additive) runs AFTER the updater and BEFORE the compare-and-put, so a write it commits makes
// the compare fail and the updater RE-RUN on that value — RTDB's real retry (onTxn runs before the updater and can never prove one).
const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
const parts = (p) => String(p).split('/').filter(Boolean);

function createFakeDb(initial = {}) {
  let root = clone(initial) || {};
  const failReads = new Set();
  const hooks = { onTxn: null, afterUpdater: null };

  function get(path) {
    let cur = root;
    for (const k of parts(path)) { if (cur === null || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, k)) return null; cur = cur[k]; }   // OWN keys only, like the real database: a path segment that matches an inherited name (constructor, __proto__) reads null (Codex #824 P2)
    return clone(cur);
  }
  function put(path, val) {
    const ks = parts(path);
    if (!ks.length) { root = clone(val) || {}; return; }
    let cur = root;
    for (const k of ks.slice(0, -1)) { if (cur[k] === null || typeof cur[k] !== 'object') cur[k] = {}; cur = cur[k]; }
    const last = ks[ks.length - 1];
    if (val === null || val === undefined) delete cur[last]; else cur[last] = clone(val);
  }
  function guard(path) { for (const p of failReads) if (String(path).startsWith(p)) throw new Error(`injected read failure: ${path}`); }

  function ref(path = "") {
    return withPath({
      async once() { guard(path); const v = get(path); return { val: () => v, exists: () => v !== null }; },
      // an equality query over direct children (orderByChild(k).equalTo(v).once()), as the Admin SDK returns it: matches or null
      orderByChild(k) { return { equalTo(v, ...x) { if (x.length) throw new Error('fake-db: equalTo(value, key) is not modelled (the key tie-break is ignored here) — refused, never silently laxer'); return { async once() {
        guard(path); const all = get(path) || {};
        const hit = Object.fromEntries(Object.entries(all).filter(([, c]) => c !== null && typeof c === 'object' && c[k] === v));
        const out = Object.keys(hit).length ? hit : null; return { val: () => out, exists: () => out !== null };
      } }; },
      // offer-audience (additive): the LAST n children ordered by child `k` (the SDK's order: absent / non-number values first, then
      // numbers ascending; ties by key) — orderByChild('ts').limitToLast(n), as my-orders reads user_orders
      limitToLast(nLast) { if (typeof nLast !== 'number' || !Number.isInteger(nLast) || nLast <= 0) throw new Error('limitToLast: First argument must be a positive integer (fake-db, as the SDK)'); return { async once() {
        guard(path); const all = get(path) || {};
        const rank = (c) => (c !== null && typeof c === 'object' && typeof c[k] === 'number' ? [1, c[k]] : [0, 0]);
        const ents = Object.entries(all).sort(([ka, a], [kb, b]) => { const x = rank(a), y = rank(b); return x[0] - y[0] || x[1] - y[1] || (ka < kb ? -1 : ka > kb ? 1 : 0); }).slice(-nLast);
        const out = ents.length ? Object.fromEntries(ents) : null; return { val: () => out, exists: () => out !== null };
      } }; } }; },
      // key-ordered range reads — ONE builder (PLAN-5f-merit-rebase r1 P2-1 / r5): orderByKey() then startAt / startAfter / endAt /
      // endBefore / limitToFirst / limitToLast, refusing at CONSTRUCTION what the Admin SDK refuses (a limit that is not a positive integer,
      // a second limit of either kind, a second start or end, a non-string bound, a second orderBy — _fake-db.test.js FDB-PARITY probes the
      // real SDK). Keys compare as strings, so an integer-like child key or bound (the SDK orders those numerically) is REFUSED before any
      // filter or limit — never silently mis-ordered. Callers: offer-audience (endBefore + limitToFirst; startAfter pages), merit (limitToLast).
      orderByKey() {
        const INT = /^-?\d+$/;
        const q = (st) => {
          const bound = (side, name, k, open, extra) => {
            if (extra.length) throw new Error(`Query: When ordering by key, you may only pass one argument to ${name}() (fake-db, as the SDK)`);
            if (st[side]) throw new Error(`${name}: ${side === 'start' ? 'Starting' : 'Ending'} point was already set (fake-db, as the SDK)`);
            if (typeof k !== 'string') throw new Error(`${name}: when ordering by key the bound must be a string (fake-db, as the SDK)`);
            if (INT.test(k)) throw new Error(`fake-db: an integer-like key bound (${name}) is not modelled — the SDK orders those numerically`);
            return q({ ...st, [side]: { k, open } });
          };
          const limit = (name, n, from) => {
            if (st.limit) throw new Error(`${name}: Limit was already set (fake-db, as the SDK)`);
            if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) throw new Error(`${name}: First argument must be a positive integer (fake-db, as the SDK)`);
            return q({ ...st, limit: { n, from } });
          };
          return {
            startAt: (k, ...x) => bound('start', 'startAt', k, false, x), startAfter: (k, ...x) => bound('start', 'startAfter', k, true, x),
            endAt: (k, ...x) => bound('end', 'endAt', k, false, x), endBefore: (k, ...x) => bound('end', 'endBefore', k, true, x),
            limitToFirst: (n) => limit('limitToFirst', n, 'first'), limitToLast: (n) => limit('limitToLast', n, 'last'),
            orderByKey() { throw new Error("orderByKey: You can't combine multiple orderBy calls (fake-db, as the SDK)"); },
            async once() {
              guard(path); const all = get(path) || {};
              if (Object.keys(all).some((kk) => INT.test(kk))) throw new Error(`fake-db: integer-like child keys under ${path} are not modelled — the SDK orders those numerically`);
              let ents = Object.entries(all).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
              if (st.start) ents = ents.filter(([kk]) => (st.start.open ? kk > st.start.k : kk >= st.start.k));
              if (st.end) ents = ents.filter(([kk]) => (st.end.open ? kk < st.end.k : kk <= st.end.k));
              if (st.limit) ents = st.limit.from === 'first' ? ents.slice(0, st.limit.n) : ents.slice(-st.limit.n);
              const out = ents.length ? Object.fromEntries(ents) : null; return { val: () => out, exists: () => out !== null };
            },
          };
        };
        return q({});
      },
      async set(v) { put(path, v); },
      async remove() { put(path, null); },
      async update(obj) { for (const [k, v] of Object.entries(obj)) put(`${path}/${k}`, v); },
      async transaction(fn) {
        guard(path);
        for (let attempt = 0; attempt < 5; attempt++) {
          const before = get(path);
          if (hooks.onTxn) { const h = hooks.onTxn; hooks.onTxn = null; await h(path); }
          const now = get(path);
          const out = fn(clone(now));
          if (out === undefined) return { committed: false, snapshot: { val: () => now } };
          if (hooks.afterUpdater) { const h = hooks.afterUpdater; hooks.afterUpdater = null; await h(path, clone(out)); }
          if (JSON.stringify(now) !== JSON.stringify(get(path))) continue; // concurrent change → retry, like RTDB
          put(path, out);
          void before;
          return { committed: true, snapshot: { val: () => get(path) } };
        }
        throw new Error('transaction retries exhausted');
      },
    }, path);
  }
  return { ref, get, put, failReads, hooks };
}

module.exports = { createFakeDb };
