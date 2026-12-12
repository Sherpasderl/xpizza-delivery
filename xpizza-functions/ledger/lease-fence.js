'use strict';
// LEDGER — the incarnation lease + THE fence (moved VERBATIM out of payouts/fiscal-worker.js, Codex #621-3, which re-imports it; one source,
// shared with the Anuncio producer, PLAN-anuncio-ledger r5 §3.2). A worker takes ITS OWN lease node; every progress write it makes is a
// transaction that stamps the incarnation and aborts when the node already carries a strictly higher one.
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const int = (x) => Number.isSafeInteger(x);

// the takeover: ONE transaction that bumps the incarnation ⇒ inc | null (leased elsewhere)
async function takeLeaseAt(db, path, leaseMs, invocationId, now) {
  let inc = null;
  await db.ref(path).transaction((cur) => {
    const prev = isObj(cur) && int(cur.inc) ? cur.inc : 0;
    if (isObj(cur) && int(cur.until) && cur.until > now && cur.invocation_id !== invocationId) { inc = null; return undefined; }
    inc = prev + 1; return { invocation_id: invocationId, inc, until: now + leaseMs };
  });
  return inc;
}

// THE fence: a transaction on ONE node ⇒ 'written' | 'noop' | 'stale'. fn(cur) ⇒ the next value (inc stamped here) or undefined (no-op).
// A no-op returns the CURRENT value (an identity write), never undefined: the Admin SDK's first call sees the cached value — null when
// uncached — and an undefined there would abort before the server's value is ever compared. Only a strictly higher inc aborts, and an inc
// only grows, so a cached higher inc is a real one.
async function fencedWrite(db, path, inc, fn) {
  let res = 'noop';
  await db.ref(path).transaction((cur) => {
    if (isObj(cur) && int(cur.inc) && cur.inc > inc) { res = 'stale'; return undefined; }
    const next = fn(cur);
    if (next === undefined) { res = 'noop'; return cur; }
    res = 'written'; return { ...next, inc };
  });
  return res;
}

module.exports = { takeLeaseAt, fencedWrite };
