'use strict';
// LEDGER S1 (PLAN-5f-ledger-shadow-s1-r3 §1) — the DECLARED additive writes of the frozen allocation snapshot, for the goldens and frozen
// traces that compare today's handlers with a BASE that predates S1:
//   cash create (held / ASAP)   ledger_alloc/<oid>                 = snapshotOf(stored order, modeOf(request))
//   hosted card claim           payment_attempts/<aid>/ledger      = withCommittedCreatedAt(snapshotOf(order record), order created_at)
//   SDK record create           payment_sdk/<oid>/ledger           = snapshotOf(order, modeOf({ sdk: true }))
// EXACT paths only — never a prefix or a wildcard: the declared keys are the LEAVES the REAL writer (ledger/alloc-snapshot) derives
// from the STORED order, and the WRITTEN subtree at that root must equal them exactly (an extra, missing or different leaf fails);
// every other byte of a golden stays compared. Each caller also asserts non-vacuity (the path IS present where S1 writes it).
const assert = require('assert');
const LA = require('../ledger/alloc-snapshot');

const leaves = (v, pre = '', out = new Map()) => {
  if (v && typeof v === 'object') { for (const k of Object.keys(v)) leaves(v[k], pre ? `${pre}/${k}` : k, out); } else out.set(pre, v);
  return out;
};
// RTDB keeps no null leaf and no empty object: the stored form
const stored = (v) => { if (v === null || typeof v !== 'object') return v; if (Array.isArray(v)) return v.map(stored); const o = {}; for (const [k, x] of Object.entries(v)) { const y = stored(x); if (y !== null && !(typeof y === 'object' && !Object.keys(y).length)) o[k] = y; } return Object.keys(o).length ? o : null; };

// the expected snapshot subtree for a STORED order (created_at already resolved) — the real writer's output
// headers: the request's HTTP headers — read by the REAL reader (client-floor readClientHeaders), as the handler reads them
const clientHdrOf = (headers) => require('../client-floor').readClientHeaders({ headers: Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), v])) });
function expectedSnapshot(order, { body = {}, headers = null, clientHdr = null, sdk = false, hosted = false } = {}) {
  const hdr = clientHdr || clientHdrOf(headers);
  const mode = sdk ? LA.modeOf({ sdk: true }) : LA.modeOf({ body, clientHdr: hdr });
  let snap = LA.snapshotOf(order, mode);
  if (hosted) snap = LA.withCommittedCreatedAt(snap, order.created_at);
  return stored(snap);
}

// a flat Map(path → value) (a DB «leaves» tree) → the subtree at `root` as an object (null when absent)
// decode: for a leaves map that stores STRINGIFIED values (JSON.stringify per leaf), pass JSON.parse
function subtreeOf(flat, root, decode = (v) => v) {
  let out = null;
  for (const [k, v0] of flat) { const v = decode(v0);
    if (!k.startsWith(`${root}/`)) continue;
    out = out || {}; let n = out; const parts = k.slice(root.length + 1).split('/');
    for (let i = 0; i < parts.length - 1; i += 1) n = n[parts[i]] = n[parts[i]] || {};
    n[parts[parts.length - 1]] = v;
  }
  return out;
}

// The written subtree at `root` (read from the stored DB state) must EQUAL `expected` exactly; returns the declared leaf keys
// `${root}/<leaf>` (the only keys a caller may strip). `label` names the cell in the failure message (the 🔴 marker).
// createdAtSkewMs (the HOSTED snapshot only): its created_at is the order time the claim COMMITTED against (withCommittedCreatedAt), which
// may differ from the stored order's by the server-time estimate (Codex #110 r2 accepted residual) — so it is checked as a safe integer
// within that bound; EVERY other leaf stays exact
// PAYOUTS S8b-L: a v2 snapshot may carry the order's priced `lines` (built from the request's cart + the catalog tables, which this sync
// helper cannot re-read). When the WRITTEN snapshot carries them they must pass the REAL validator (ledger/alloc-snapshot validateLines)
// AND the writer's L3 binding against the EXPECTED snapshot's own money (Σ paid − its offer = its food); they are then declared leaf by
// leaf like every other key. A leaves-map read (lines/0/qty …) is folded back into the array RTDB returns.
const denseArray = (v) => (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length && Object.keys(v).every((k, i) => k === String(i)) ? Object.keys(v).map((k) => v[k]) : v);
function withWrittenLines(expected, w, label) {
  if (!w || typeof w !== 'object' || w.lines === undefined) return expected;
  const lines = denseArray(w.lines);
  assert.doesNotThrow(() => LA.validateLines(lines), `🔴 ${label}: the written lines pass the snapshot validator`);
  const paid = lines.filter((l) => l.comped !== true).reduce((a, l) => a + l.line_gross_cents, 0);
  const offer = expected.offer && Number.isSafeInteger(expected.offer.discount_cents) ? expected.offer.discount_cents : 0;
  assert.strictEqual(paid - offer, require('../food-total').foodParts(expected).food, `🔴 ${label}: the written lines are bound to the snapshot's food (L3)`);
  return { ...expected, lines };
}
function declaredLeaves({ root, written, expected: expected0, label, createdAtSkewMs = null }) {
  assert.ok(expected0 && typeof expected0 === 'object', `🔴 ${label}: premise — the real writer derives a snapshot for ${root}`);
  const w0 = stored(written); const w = w0 && typeof w0 === 'object' && w0.lines !== undefined ? { ...w0, lines: denseArray(w0.lines) } : w0;
  const expected = withWrittenLines(expected0, w, label);
  if (createdAtSkewMs !== null) {
    assert.ok(w && Number.isSafeInteger(w.created_at) && Math.abs(w.created_at - expected.created_at) <= createdAtSkewMs, `🔴 ${label}: the hosted snapshot's created_at is the committed order time (±${createdAtSkewMs} ms)`);
    const { created_at: _a, ...wr } = w; const { created_at: _b, ...ex } = expected;
    assert.deepStrictEqual(wr, ex, `🔴 ${label}: the S1 snapshot at ${root} is EXACTLY the real writer's (alloc-snapshot of the stored order; created_at bounded above)`);
  } else {
    assert.deepStrictEqual(w, expected, `🔴 ${label}: the S1 snapshot at ${root} is EXACTLY the real writer's (alloc-snapshot of the stored order)`);
  }
  return [...leaves(expected).keys()].map((k) => `${root}/${k}`);
}

const HOSTED_SKEW_MS = 60000;
module.exports = { HOSTED_SKEW_MS, expectedSnapshot, declaredLeaves, withWrittenLines, subtreeOf, clientHdrOf, leaves, stored };
