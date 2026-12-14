'use strict';
// PAYOUTS S8b-L (PLAN r5 §5 P6) — TEST-ONLY: a recording wrapper around an RTDB `db` (the honest model's, or any Admin-shaped one), a
// Proxy over db.ref(...) as pagos-reads' `counted`. The shared _honest-rtdb-model.js is NOT changed. It records, in order:
//   { op: once|get|set|update|push|remove|transaction|query, path, value } — every write API's payload; a remove as value null (compared by
//   PATH); a transaction's every callback PROPOSAL ({ op: 'proposal', path, seen, value }) and its committed RESULT ({ op: 'transaction',
//   path, committed, value }); a query as its chain (orderBy*/startAt/endAt/equalTo/limitTo*). Equal traces ⇒ equal I/O.
// Never required by production code (a test helper, like _honest-rtdb-model).
const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
const QUERY = new Set(['orderByChild', 'orderByKey', 'orderByValue', 'startAt', 'startAfter', 'endAt', 'endBefore', 'equalTo', 'limitToFirst', 'limitToLast']);

function ioTraced(db) {
  const trace = [];
  const wrap = (r, path, chain) => new Proxy(r, { get(t, k) {
    if (QUERY.has(k)) return (...a) => wrap(t[k](...a), path, [...chain, [k, ...a.map(clone)]]);
    if (k === 'once' || k === 'get') return async (...a) => { const s = await t[k](...a); trace.push({ op: chain.length ? 'query' : k, path, chain: chain.length ? chain : undefined, value: clone(s && s.val ? s.val() : null) }); return s; };
    if (k === 'set' || k === 'update') return (v, ...a) => { trace.push({ op: k, path, value: clone(v) }); return t[k](v, ...a); };
    if (k === 'push') return (v, ...a) => { trace.push({ op: 'push', path, value: clone(v) }); return t.push(v, ...a); };
    if (k === 'remove') return (...a) => { trace.push({ op: 'remove', path, value: null }); return t.remove(...a); };
    if (k === 'transaction') return async (fn, ...a) => {
      const out = await t.transaction((cur) => { const v = fn(cur); trace.push({ op: 'proposal', path, seen: clone(cur), value: clone(v) }); return v; }, ...a);
      trace.push({ op: 'transaction', path, committed: !!(out && out.committed), value: clone(out && out.snapshot && out.snapshot.val ? out.snapshot.val() : null) });
      return out;
    };
    if (k === 'child') return (p) => wrap(t.child(p), `${path}/${p}`, chain);
    return typeof t[k] === 'function' ? t[k].bind(t) : t[k];
  } });
  return { db: new Proxy(db, { get(t, k) { return k === 'ref' ? (p = '') => wrap(t.ref(p), p, []) : (typeof t[k] === 'function' ? t[k].bind(t) : t[k]); } }), trace };
}

module.exports = { ioTraced };
