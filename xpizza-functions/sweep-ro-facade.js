'use strict';
// SC2 (PLAN-gcp-cost-fixes r8 §2): the read-only RTDB facade. The shadow CANDIDATE path touches RTDB ONLY through
// this facade. It exposes the value-ordered query builder (orderByChild/orderByKey/orderByValue + startAt/startAfter/
// endAt/endBefore/equalTo + limitToFirst/limitToLast) and the two terminal reads (once / get). EVERY other property —
// a mutator (set/update/remove/push/transaction/runTransaction/setPriority/onDisconnect), or an escape to a writable
// handle (ref/child/parent/root/push) — THROWS. So "the candidate performs zero writes / transactions" holds BY
// CONSTRUCTION, independent of the SC3 runtime counters: there is simply no reachable path from the facade to a writer.
//
// This is deliberately strict: the candidate only needs db.ref(path).orderByChild('status')…once('value') and
// db.ref('orders/'+id).once('value'). Anything outside that read surface is a bug in the candidate and must fail loudly.

const READ_TERMINALS = new Set(['once', 'get']);
const QUERY_CHAIN = new Set([
  'orderByChild', 'orderByKey', 'orderByValue',
  'startAt', 'startAfter', 'endAt', 'endBefore', 'equalTo',
  'limitToFirst', 'limitToLast',
]);
// Named so a mutant that tries to reach a writer gets a precise, greppable failure.
const FORBIDDEN_HINT = 'SC2: the read-only facade forbids this; the candidate may only read (once/get) and build value-ordered queries';

// [#743 P2-10] A Firebase DataSnapshot is itself an escape hatch: it carries a WRITABLE `.ref` (and, via forEach, child
// snapshots each with their own `.ref`), so handing the raw snapshot to the candidate would reopen a path to a writer.
// Rule 6c: REMOVE that surface rather than proxy it. once/get resolve to a DETACHED snapshot exposing ONLY val() — the
// plain value is read ONCE here (RTDB's val() already returns a copy) and closed over, so there is no `.ref`, no forEach,
// and nothing that can re-reach the live tree. The candidate only ever calls snap.val(), so nothing else is needed.
function detachSnap(snap) {
  const v = snap == null ? null : snap.val();
  return { val: () => v };
}

function roWrap(node, label) {
  // `node` is a real Firebase Query/Reference. We never hand it out directly; only the Proxy below escapes.
  // Every delegation calls a STATICALLY NAMED method on `node` (node.once / node.orderByChild / …), never a computed
  // `node[prop]`, so a static auditor (the census) sees only known read/query methods and no opaque write. The lookup
  // tables below are plain objects, not `node`, so reading from them is not a node access.
  const reads = {
    // [#746-4] REJECT the callback form. detachSnap only wraps the PROMISE result; a success callback is invoked by the
    // SDK with the ORIGINAL live snapshot (writable .ref, forEach), bypassing the detach. The candidate reads ONLY via
    // the promise form — once('value') / get() — so a success/failure callback (any extra arg) is a bug and must fail loudly.
    once: (...a) => {
      if (a.length > 1) throw new Error(`${FORBIDDEN_HINT} (once takes only an event type; a success/failure callback would receive the live snapshot — use the promise form) (on ${label})`);
      return Promise.resolve(node.once(...a)).then(detachSnap);   // [#743 P2-10] detached value only — no .ref escape
    },
    get: (...a) => {
      if (a.length > 0) throw new Error(`${FORBIDDEN_HINT} (get takes no callback; use the promise form) (on ${label})`);
      return Promise.resolve(node.get(...a)).then(detachSnap);
    },
  };
  const chain = {
    orderByChild: (...a) => roWrap(node.orderByChild(...a), `${label}.orderByChild`),
    orderByKey: (...a) => roWrap(node.orderByKey(...a), `${label}.orderByKey`),
    orderByValue: (...a) => roWrap(node.orderByValue(...a), `${label}.orderByValue`),
    startAt: (...a) => roWrap(node.startAt(...a), `${label}.startAt`),
    startAfter: (...a) => roWrap(node.startAfter(...a), `${label}.startAfter`),
    endAt: (...a) => roWrap(node.endAt(...a), `${label}.endAt`),
    endBefore: (...a) => roWrap(node.endBefore(...a), `${label}.endBefore`),
    equalTo: (...a) => roWrap(node.equalTo(...a), `${label}.equalTo`),
    limitToFirst: (...a) => roWrap(node.limitToFirst(...a), `${label}.limitToFirst`),
    limitToLast: (...a) => roWrap(node.limitToLast(...a), `${label}.limitToLast`),
  };
  const handler = {
    get(_t, prop) {
      if (prop === '__roFacade') return true;                 // a marker the tests/guards can assert
      if (typeof prop === 'symbol') return undefined;         // no Symbol.iterator etc. — nothing to iterate
      if (Object.prototype.hasOwnProperty.call(reads, prop)) return reads[prop];       // once / get
      if (Object.prototype.hasOwnProperty.call(chain, prop)) return chain[prop];       // a value-ordered query step
      throw new Error(`${FORBIDDEN_HINT} (attempted \`${String(prop)}\` on ${label})`);
    },
    set() { throw new Error(`${FORBIDDEN_HINT} (attempted assignment on ${label})`); },
    deleteProperty() { throw new Error(`${FORBIDDEN_HINT} (attempted delete on ${label})`); },
    has(_t, prop) { return READ_TERMINALS.has(prop) || QUERY_CHAIN.has(prop) || prop === '__roFacade'; },
  };
  return new Proxy(Object.create(null), handler);
}

// Wrap a db handle so the only thing the candidate can do is db.ref(path) → a read-only node.
function roDb(db) {
  return {
    ref(path) {
      if (typeof path !== 'string' || path === '') {
        throw new Error('SC2: the read-only facade requires an explicit string path (no root/child navigation)');
      }
      return roWrap(db.ref(path), `ref(${path})`);
    },
  };
}

module.exports = { roDb, roWrap, detachSnap, READ_TERMINALS, QUERY_CHAIN, FORBIDDEN_HINT };
