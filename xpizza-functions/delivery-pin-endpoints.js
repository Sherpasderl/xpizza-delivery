'use strict';
// V-6 delivery PIN endpoints (PLAN-capp-v6-gaps-r4 V-6; PLAN-delivery-pin-r1 §2.2–2.4) — the HTTP shells over delivery-pin.js's cores.
//   verifyDeliveryPin   POST { order_id, pin }  driver (Bearer ID token): not handheld, not svc-assigner, not deactivated; the core checks
//                       the delivery TASK ownership — 200 / 400 / 403 / 409 / 422 {attempts_left} / 423
//   deliveryPinState    GET|POST order_id       the same driver checks — { state: not_required | bypassed | open | cleared | locked } (no PIN)
//   overrideDeliveryPin POST { order_id, reason, note }  a DISPATCHER (the recon secret is refused) — audited clearance for the current
//                       task owner
// Logs carry codes only (never a PIN, an order id or a uid). deps = { getAuth, getDatabase, authorizeDispatcher, now? }
const DP = require('./delivery-pin');
const OID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function makePinEndpoints(deps) {
  const now = () => (deps.now ? deps.now() : Date.now());
  async function driverUid(req, db) {
    const h = req.get('authorization') || ''; const tok = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    if (!tok) return null;
    let dec; try { dec = await deps.getAuth().verifyIdToken(tok); } catch (_) { return null; }
    if (!dec || !dec.uid || dec.handheld === true || dec.uid === 'svc-assigner') return null;
    if ((await db.ref(`driver_accounts/${dec.uid}/deactivated`).once('value')).val() === true) return null;
    return dec.uid;
  }
  const orderIdOf = (req) => { const v = (req.body && req.body.order_id) || (req.query && req.query.order_id); return typeof v === 'string' && OID_RE.test(v) ? v : null; };
  const wrap = (name, fn) => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { const out = await fn(req); if (out.status >= 400) console.log(`${name}: ${out.status}`); return res.status(out.status).json(out.body); }   // logs: the status code only (pii-log)
    catch (e) { console.error(`${name}: failed`, e && e.code ? e.code : 'error'); return res.status(500).json({ ok: false }); }
  };
  const verifyDeliveryPin = wrap('verifyDeliveryPin', async (req) => {
    if (req.method !== 'POST') return { status: 405, body: { ok: false } };
    const db = deps.getDatabase(); const uid = await driverUid(req, db); if (!uid) return { status: 401, body: { ok: false, reason: 'unauthenticated' } };
    const oid = orderIdOf(req); if (!oid) return { status: 400, body: { ok: false, reason: 'bad_request' } };
    return DP.verifyCore(db, { uid, orderId: oid, pin: req.body && req.body.pin, now: now() });
  });
  const deliveryPinState = wrap('deliveryPinState', async (req) => {
    if (req.method !== 'GET' && req.method !== 'POST') return { status: 405, body: { ok: false } };
    const db = deps.getDatabase(); const uid = await driverUid(req, db); if (!uid) return { status: 401, body: { ok: false, reason: 'unauthenticated' } };
    const oid = orderIdOf(req); if (!oid) return { status: 400, body: { ok: false, reason: 'bad_request' } };
    return DP.stateCore(db, { uid, orderId: oid });
  });
  const overrideDeliveryPin = wrap('overrideDeliveryPin', async (req) => {
    if (req.method !== 'POST') return { status: 405, body: { ok: false } };
    const a = await deps.authorizeDispatcher(req);
    if (!a || !a.ok) return { status: (a && a.code) || 401, body: { ok: false, reason: 'unauthenticated' } };
    if (a.byKind === 'recon_secret' || !a.uid) return { status: 403, body: { ok: false, reason: 'forbidden' } };
    const oid = orderIdOf(req); if (!oid) return { status: 400, body: { ok: false, reason: 'bad_request' } };
    return DP.overrideCore(deps.getDatabase(), { by: a.uid, orderId: oid, reason: req.body && req.body.reason, note: req.body && req.body.note, now: now() });
  });
  return { verifyDeliveryPin, deliveryPinState, overrideDeliveryPin };
}
module.exports = { makePinEndpoints };
