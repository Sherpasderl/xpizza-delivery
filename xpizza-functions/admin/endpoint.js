'use strict';
// THE SHERPA-ADMIN ENDPOINT WRAPPER (G6 S1 D-1, PLAN-5f-G6-B13-admin-cores r0 §1) — every «Restaurantes» admin endpoint is built by
// adminEndpoint(spec), so none can skip a step. The steps, in this order, each answering before the next runs:
//   1 method   POST only                                   → 405 method_not_allowed
//   2 admit    access/platform-admin.js (the ONE gate)      → 401 / 403 / 503, exactly the gate's reply
//   3 body     a JSON object, then spec.parse(body)         → 400 { error: 'bad_request', field? }
//   4 core     spec.core({ db, fs, uid, now }, args)        → its { status, body }; a throw is an outage (503), logged by code only
//
// spec = { name, kind: 'read' | 'write', parse(body) → { ok: true, args } | { ok: false, field? }, core }.
// A WRITER (kind 'write') registers only WITH its audit spec, and then every attempt is audited (admin/audit.js; plan r1 §6 +
// r2 §4 + r3 §1):
//   audit = { store: 'rtdb' | 'firestore',
//             target(ctx, args)     → { brand_id?, rid? }      whom the change is about (ids only)
//             targetPath(args)      → the node / document of the op's FIRST durable write (where its proof and a void compete)
//             summary(args)         → field NAMES and numbers only (never the body) }
//   3b intent  admin_audit_outbox/{key} is written BEFORE the core runs; a failure to write it ⇒ 503, the core never runs
//   4  core    spec.core({ db, fs, uid, now, audit: { key } }, args) → { status, body, audit: { committed: true, priorRev, newRev }
//                                                                                        | { committed: false, code } }
//              the core writes the proof for `key` in the SAME transaction as its change, and refuses `audit_voided` on a void
//   5  record  the wrapper closes the intent with what the core answered. A core that THREW is an outage (503) and its row
//              stays for the sweep, which decides from the proof. A record write that fails after a commit never changes the
//              answer: the row stays, and the sweep writes the record from the proof.
const { admit, reply, UNAVAILABLE } = require('../access/platform-admin');
const AUDIT = require('./audit');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const NAME_RE = /^[a-z][A-Za-z]{2,40}$/;

function adminEndpoint(spec) {
  if (!isObj(spec) || typeof spec.name !== 'string' || !NAME_RE.test(spec.name)) throw new Error('adminEndpoint: a name is required');
  if (typeof spec.parse !== 'function' || typeof spec.core !== 'function') throw new Error(`adminEndpoint: ${spec.name} needs parse and core`);
  if (spec.kind !== 'read' && spec.kind !== 'write') throw new Error(`adminEndpoint: ${spec.name} must declare kind 'read' or 'write'`);
  const au = spec.audit;
  if (spec.kind === 'write' && !(isObj(au) && (au.store === 'rtdb' || au.store === 'firestore') && [au.target, au.targetPath, au.summary].every((f) => typeof f === 'function'))) {
    throw new Error(`adminEndpoint: ${spec.name} is a writer — a writer registers only with its audit spec`);
  }
  if (spec.kind === 'read' && au !== undefined) throw new Error(`adminEndpoint: ${spec.name} is a read — a read carries no audit spec`);
  const { name, parse, core } = spec;
  const write = spec.kind === 'write';
  return async function endpoint(deps, req) {
    if (!req || req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
    const a = await admit({ verifyIdToken: deps.verifyIdToken, db: deps.db }, req);
    if (a.fail) return a.fail;
    const body = req.body === undefined || req.body === null ? {} : req.body;
    if (!isObj(body)) return reply(400, { error: 'bad_request' });
    let p;
    try { p = parse(body); } catch (_) { p = null; }
    if (!isObj(p) || p.ok !== true) return reply(400, { error: 'bad_request', ...(isObj(p) && typeof p.field === 'string' ? { field: p.field } : {}) });
    const now = deps.now || (() => Date.now());
    const ctx = { db: deps.db, fs: deps.fs, uid: a.uid, now };
    let key = null; let row = null;
    if (write) {
      try {
        key = (deps.newAuditKey || AUDIT.newKey)();
        row = await AUDIT.openIntent(deps.db, { key, actorUid: a.uid, op: name, target: await au.target(ctx, p.args), summary: au.summary(p.args), store: au.store, targetPath: au.targetPath(p.args), at: now() });
      } catch (e) {
        try { console.error(`${name}: intent failed`, e && typeof e.code === 'string' ? e.code : 'error'); } catch (_) { /* a log never blocks */ }
        return UNAVAILABLE();   // no intent ⇒ the core never runs: nothing can commit unaudited
      }
    }
    try {
      const out = await core(write ? { ...ctx, audit: { key } } : ctx, p.args);
      if (!isObj(out) || !Number.isInteger(out.status) || !isObj(out.body)) throw new Error('bad_core_reply');
      if (!write) return out;
      const verdict = out.audit;
      if (!isObj(verdict) || typeof verdict.committed !== 'boolean') throw new Error('bad_core_reply');   // an unaudited answer is an outage; the sweep decides from the proof
      try { await AUDIT.closeIntent(deps.db, key, row, verdict); } catch (e) {
        try { console.error(`${name}: audit record deferred`, e && typeof e.code === 'string' ? e.code : 'error'); } catch (_) { /* a log never blocks */ }
      }
      return reply(out.status, out.body);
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
