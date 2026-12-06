'use strict';
// THE SHERPA-ADMIN ENDPOINT WRAPPER (G6 S1 D-1, PLAN-5f-G6-B13-admin-cores r0 §1) — every «Restaurantes» admin endpoint is built by
// adminEndpoint(spec), so none can skip a step. The steps, in this order, each answering before the next runs:
//   1 method   POST only                                   → 405 method_not_allowed
//   2 admit    access/platform-admin.js (the ONE gate)      → 401 / 403 / 503, exactly the gate's reply
//   3 body     a JSON object, then spec.parse(body)         → 400 { error: 'bad_request', field? }
//   4 core     spec.core({ db, fs, uid, now }, args)        → its { status, body }; a throw is an outage (503), logged by code only
//
// spec = { name, kind: 'read', parse(body) → { ok: true, args } | { ok: false, field? }, core }.
// A WRITER (kind 'write') is refused at registration: a write is admitted only together with its audit step (plan r1 §6 + r2 §4 +
// r3 §1: intent → proof inside the mutation → record), and that step is built with its first real writers (advisor D6, 2026-12-02).
// Until then no writer can be registered through this wrapper at all — with or without an audit spec.
const { admit, reply, UNAVAILABLE } = require('../access/platform-admin');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const NAME_RE = /^[a-z][A-Za-z]{2,40}$/;

function adminEndpoint(spec) {
  if (!isObj(spec) || typeof spec.name !== 'string' || !NAME_RE.test(spec.name)) throw new Error('adminEndpoint: a name is required');
  if (typeof spec.parse !== 'function' || typeof spec.core !== 'function') throw new Error(`adminEndpoint: ${spec.name} needs parse and core`);
  if (spec.kind === 'write') throw new Error(`adminEndpoint: ${spec.name} is a writer — a writer registers only with the audit step (not built yet)`);
  if (spec.kind !== 'read') throw new Error(`adminEndpoint: ${spec.name} must declare kind 'read'`);
  const { name, parse, core } = spec;
  return async function endpoint(deps, req) {
    if (!req || req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
    const a = await admit({ verifyIdToken: deps.verifyIdToken, db: deps.db }, req);
    if (a.fail) return a.fail;
    const body = req.body === undefined || req.body === null ? {} : req.body;
    if (!isObj(body)) return reply(400, { error: 'bad_request' });
    let p;
    try { p = parse(body); } catch (_) { p = null; }
    if (!isObj(p) || p.ok !== true) return reply(400, { error: 'bad_request', ...(isObj(p) && typeof p.field === 'string' ? { field: p.field } : {}) });
    try {
      const out = await core({ db: deps.db, fs: deps.fs, uid: a.uid, now: deps.now || (() => Date.now()) }, p.args);
      if (!isObj(out) || !Number.isInteger(out.status) || !isObj(out.body)) throw new Error('bad_core_reply');
      return out;
    } catch (e) {
      try { console.error(`${name}: failed`, e && typeof e.code === 'string' ? e.code : 'error'); } catch (_) { /* a log never blocks */ }
      return UNAVAILABLE();
    }
  };
}

// body has exactly these keys (required ⊆ keys ⊆ required ∪ optional)
function exactBody(body, required, optional = []) {
  const keys = Object.keys(body);
  return required.every((k) => Object.prototype.hasOwnProperty.call(body, k)) && keys.every((k) => required.includes(k) || optional.includes(k));
}

module.exports = { adminEndpoint, exactBody, reply, UNAVAILABLE };
