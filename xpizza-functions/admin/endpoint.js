'use strict';
// THE SHERPA-ADMIN ENDPOINT WRAPPER (G6 S1 D-1, PLAN-5f-G6-B13-admin-cores r0 §1) — every «Restaurantes» admin endpoint is built by
// adminEndpoint(spec), so none can skip a step. The steps, in this order, each answering before the next runs:
//   1 method   POST only                                   → 405 method_not_allowed
//   2 admit    access/platform-admin.js (the ONE gate)      → 401 / 403 / 503, exactly the gate's reply
//   3 body     a JSON object, then spec.parse(body)         → 400 { error: 'bad_request', field? }
//   4 core     spec.core({ db, fs, uid, now }, args)        → its { status, body }; a throw is an outage (503), logged by code only
//
// spec = { name, kind: 'read' | 'write', parse(body) → { ok: true, args } | { ok: false, field? }, core, prepare? }.
//   prepare(ctx, args) → args (G6 S4): a WRITER's read-only step between the body and the intent, for what the audit target needs
//   and only the server can choose (adminCreateBrand: the brand id allocated from the name). It writes nothing; a throw ⇒ 503.
// A WRITER (kind 'write') registers only WITH its audit spec, and then every attempt is audited (admin/audit.js; plan r1 §6 +
// r2 §4 + r3 §1):
//   audit = { store: 'rtdb' | 'firestore',
//             target(ctx, args)     → { brand_id?, rid? }      whom the change is about (ids only)
//             targetPath(args)      → the node / document of the op's FIRST durable write (where its proof and a void compete)
//             summary(args)         → field NAMES and numbers only (never the body)
//             fenceAbsent?          → true: the target node may not exist yet and the attempt itself can create it (publish: the
//                                     first projection) — the sweep's void then lands on the absent node too
//             markSettled?          → true: the op's own writer may void its proof (create: a definitive refusal) — the sweep marks
//                                     the proof it settles as committed, so that void can never undo it
//             present(ctx, args)?   → false ⇒ 404 not_found BEFORE the intent: an op whose proof target must already exist
//                                     (Codex #636 P2-4: a void needs a node to land on; see admin/audit.js) }
//   3b intent  admin_audit_outbox/{key} is written BEFORE the core runs; a failure to write it ⇒ 503, the core never runs
//   4  core    spec.core({ db, fs, uid, now, audit: { key, month } }, args) → { status, body, audit: { committed: true, priorRev, newRev }
//                                                                                        | { committed: false, code } }
//              the core writes the proof for `key` in the SAME transaction as its change, and refuses `audit_voided` on a void
//   5  record  the wrapper closes the intent with what the core answered. A core that THREW is an outage (503) and its row
//              stays for the sweep, which decides from the proof. A record write that fails after a commit never changes the
//              answer: the row stays, and the sweep writes the record from the proof.
const { admit, reply, UNAVAILABLE } = require('../access/platform-admin');
const AUDIT = require('./audit');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const NAME_RE = /^[a-z][A-Za-z]{2,40}$/;

const write0 = (spec) => spec.kind === 'write';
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
  if (spec.prepare !== undefined && !(write0(spec) && typeof spec.prepare === 'function')) throw new Error(`adminEndpoint: ${spec.name} — prepare is a writer's function`);
  const write = spec.kind === 'write';
  return async function endpoint(deps, req) {
    if (!req || req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
    let claims = null;   // the verified token, kept only for the caller's display name (below)
    const a = await admit({ verifyIdToken: async (t) => { claims = await deps.verifyIdToken(t); return claims; }, db: deps.db }, req);
    if (a.fail) return a.fail;
    const body = req.body === undefined || req.body === null ? {} : req.body;
    if (!isObj(body)) return reply(400, { error: 'bad_request' });
    let p;
    try { p = parse(body); } catch (_) { p = null; }
    if (!isObj(p) || p.ok !== true) return reply(400, { error: 'bad_request', ...(isObj(p) && typeof p.field === 'string' ? { field: p.field } : {}) });
    const now = deps.now || (() => Date.now());
    const ctx = { db: deps.db, fs: deps.fs, uid: a.uid, now, actorName: displayName(claims), ...(typeof deps.randomToken === 'function' ? { randomToken: deps.randomToken } : {}),
      ...(deps.adminAuth ? { adminAuth: deps.adminAuth } : {}),   // B13 S5b: the Auth admin a brand delete revokes devices through
      ...(typeof deps.routingReader === 'function' ? { routingReader: deps.routingReader } : {}) };   // G6 S5a: the seam G1's router check fills (admin/functions.js passes none)
    let key = null; let row = null; let missing = false; let closing = false;
    if (write) {
      try {
        if (spec.prepare) { const prepared = await spec.prepare(ctx, p.args); if (!isObj(prepared)) throw new Error('bad_prepare'); p = { ok: true, args: prepared }; }
        if (typeof au.present === 'function' && (await au.present(ctx, p.args)) !== true) missing = true;
        else if (au.closingOk !== true && (await brandClosing(deps.db, await au.target(ctx, p.args)))) closing = true;
        else {
        key = (deps.newAuditKey || AUDIT.newKey)();
        row = await AUDIT.openIntent(deps.db, { key, actorUid: a.uid, op: name, target: await au.target(ctx, p.args), summary: au.summary(p.args), store: au.store, targetPath: au.targetPath(p.args), at: now(), ...(au.fenceAbsent === true ? { fenceAbsent: true } : {}), ...(au.markSettled === true ? { markSettled: true } : {}) });
        }
      } catch (e) {
        try { console.error(`${name}: intent failed`, e && typeof e.code === 'string' ? e.code : 'error'); } catch (_) { /* a log never blocks */ }
        return UNAVAILABLE();   // no intent ⇒ the core never runs: nothing can commit unaudited
      }
      if (missing) return reply(404, { error: 'not_found' });   // nothing attempted: no intent, no core
      if (closing) return reply(409, { error: 'brand_closing' });   // B13 S5b: the brand is being deleted — nothing attempted
    }
    try {
      const out = await core(write ? { ...ctx, audit: { key, month: row ? row.month : undefined } } : ctx, p.args);
      if (!isObj(out) || !Number.isInteger(out.status) || !isObj(out.body)) throw new Error('bad_core_reply');
      if (!write) return out;
      const verdict = out.audit;
      if (!isObj(verdict) || typeof verdict.committed !== 'boolean') throw new Error('bad_core_reply');   // an unaudited answer is an outage; the sweep decides from the proof
      try { await AUDIT.closeIntent(deps.db, key, row, verdict, now()); } catch (e) {
        try { console.error(`${name}: audit record deferred`, e && typeof e.code === 'string' ? e.code : 'error'); } catch (_) { /* a log never blocks */ }
      }
      return reply(out.status, out.body);
    } catch (e) {
      try { console.error(`${name}: failed`, e && typeof e.code === 'string' ? e.code : 'error'); } catch (_) { /* a log never blocks */ }
      return UNAVAILABLE();
    }
  };
}

// B13 S5b (delta Q-B) — ONE check for every Sherpa-admin WRITE that does not run under the brand's lifecycle lock (config init /
// section / publish, and the rest alike): the brand its audit target names carries `closing` while its delete is in flight ⇒ the
// write is refused before anything is attempted. The lifecycle writes are serialized by the lock the delete holds; the delete's own
// endpoint opts out (`closingOk`: its retry must reach its own op). `target` = { brand_id? , rid? } (ids only).
async function brandClosing(db, target) {
  if (!isObj(target)) return false;
  const read = async (p) => (await db.ref(p).once('value')).val();
  let brandId = typeof target.brand_id === 'string' && target.brand_id ? target.brand_id : null;
  if (!brandId && typeof target.rid === 'string' && target.rid) {
    const b = (await read(`restaurants/${target.rid}/identity/brand_id`)) || (await read(`restaurants/${target.rid}/draft/brand_id`));
    brandId = typeof b === 'string' && b ? b : target.rid;   // a legacy singleton is its own brand
  }
  return brandId ? (await read(`brands/${brandId}/closing`)) != null : false;
}

// the admin's DISPLAY NAME from the verified token's `name` claim — what «guardada por …» prints (advisor 2026-12-04). A name only:
// anything that looks like an email or carries a phone number, has no letter, or is not a short printable line, is no name ⇒ null (the UI prints «Sherpa»). Never the uid.
function displayName(claims) {
  // NFKC first (Codex #659): compatibility forms — fullwidth digits and letters — become their plain ones, and that normalized
  // form is what is stored
  const n = isObj(claims) && typeof claims.name === 'string' ? claims.name.normalize('NFKC').trim() : '';
  // a NAME: it has a letter, and carries no phone number — fewer than 7 NUMERIC characters of any kind in all (decimal digits of any
  // script, and circled / dingbat digits, which survive NFKC), however they are grouped («+504 9999-1234», «Ana 9999 1234»:
  // Codex #643 P2, #659, #660) — and no email
  return n.length >= 1 && n.length <= 80 && !n.includes('@') && !/[\u0000-\u001f\u007f]/.test(n) && /\p{L}/u.test(n) && (n.match(/\p{N}/gu) || []).length < 7 ? n : null;
}

// body has exactly these keys (required ⊆ keys ⊆ required ∪ optional)
function exactBody(body, required, optional = []) {
  const keys = Object.keys(body);
  return required.every((k) => Object.prototype.hasOwnProperty.call(body, k)) && keys.every((k) => required.includes(k) || optional.includes(k));
}

module.exports = { displayName, adminEndpoint, exactBody, reply, UNAVAILABLE };
