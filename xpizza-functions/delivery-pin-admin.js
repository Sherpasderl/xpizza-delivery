'use strict';
// V-6 the PIN setting (PLAN-capp-v6-gaps-r4 V-6 «Setting»): platform_config/delivery_pin = { min_food_cents, max_attempts, enforce_all,
// enforce_rids: { [rid]: true }, version, updated_by, updated_at }, read / written by a Sherpa ADMIN through the Envío gate admit()
// (delivery/pricing-admin-core.js) with a CAS on `version` — like the delivery-fee table. Never per-brand code: restaurants are DATA keys.
//   getDeliveryPinConfig  GET  → { ok, config, version }   (the effective values: an absent node shows the defaults, version 0)
//   setDeliveryPinConfig  POST { expected_version, min_food_cents?, max_attempts?, enforce_all?, enforce_rids? } → 200 | 400 | 403 | 409
// deps = { verifyIdToken, getDatabase, now? }
const DP = require('./delivery-pin');
const { admit } = require('./delivery/pricing-admin-core');
const RID_RE = /^[a-z0-9_]{1,64}$/;
const KEYS = new Set(['expected_version', 'min_food_cents', 'max_attempts', 'enforce_all', 'enforce_rids']);

function validate(b) {
  if (!b || typeof b !== 'object' || Object.keys(b).some((k) => !KEYS.has(k))) return null;
  if (!Number.isSafeInteger(b.expected_version) || b.expected_version < 0) return null;
  const out = {};
  if (b.min_food_cents !== undefined) { if (!Number.isSafeInteger(b.min_food_cents) || b.min_food_cents < 0 || b.min_food_cents > 1e9) return null; out.min_food_cents = b.min_food_cents; }
  if (b.max_attempts !== undefined) { if (!Number.isSafeInteger(b.max_attempts) || b.max_attempts < 3 || b.max_attempts > 10) return null; out.max_attempts = b.max_attempts; }
  if (b.enforce_all !== undefined) { if (typeof b.enforce_all !== 'boolean') return null; out.enforce_all = b.enforce_all; }
  if (b.enforce_rids !== undefined) {
    if (!b.enforce_rids || typeof b.enforce_rids !== 'object' || Array.isArray(b.enforce_rids)) return null;
    const e = Object.entries(b.enforce_rids); if (e.length > 200 || e.some(([k, v]) => !RID_RE.test(k) || v !== true)) return null;
    out.enforce_rids = e.length ? b.enforce_rids : null;
  }
  return { expected: b.expected_version, set: out };
}

function makePinAdmin(deps) {
  const now = () => (deps.now ? deps.now() : Date.now());
  const answer = (res, r) => { res.set('Cache-Control', 'no-store'); return res.status(r.status).json(r.body); };
  async function gate(req) { const db = deps.getDatabase(); const a = await admit({ verifyIdToken: deps.verifyIdToken, db }, req); return a.fail ? { fail: a.fail } : { db, uid: a.uid }; }
  async function getDeliveryPinConfig(req, res) {
    try {
      if (req.method !== 'GET') return answer(res, { status: 405, body: { ok: false } });
      const g = await gate(req); if (g.fail) return answer(res, g.fail);
      const raw = (await g.db.ref('platform_config/delivery_pin').once('value')).val() || {};
      const { cfg } = await DP.readPinConfig(g.db);
      return answer(res, { status: 200, body: { ok: true, config: { min_food_cents: cfg.min_food_cents, max_attempts: cfg.max_attempts, enforce_all: cfg.enforce_all === true, enforce_rids: cfg.enforce_rids || {} }, version: Number.isSafeInteger(raw.version) ? raw.version : 0 } });
    } catch (e) { console.error('getDeliveryPinConfig: failed', e && e.code ? e.code : 'error'); return answer(res, { status: 500, body: { ok: false } }); }
  }
  async function setDeliveryPinConfig(req, res) {
    try {
      if (req.method !== 'POST') return answer(res, { status: 405, body: { ok: false } });
      const g = await gate(req); if (g.fail) return answer(res, g.fail);
      const v = validate(req.body); if (!v) return answer(res, { status: 400, body: { ok: false, error: 'bad_request' } });
      let out = { status: 409, body: { ok: false, error: 'version_conflict' } };
      await g.db.ref('platform_config/delivery_pin').transaction((cur) => {
        if (cur === null && v.expected !== 0) { out = { status: 409, body: { ok: false, error: 'version_conflict', version: 0 } }; return null; }   // a cold local cache: let the server re-run
        const ver = cur && Number.isSafeInteger(cur.version) ? cur.version : 0;
        if (ver !== v.expected) { out = { status: 409, body: { ok: false, error: 'version_conflict', version: ver } }; return undefined; }
        out = { status: 200, body: { ok: true, version: ver + 1 } };
        return { ...(cur || {}), ...v.set, version: ver + 1, updated_by: g.uid, updated_at: now() };
      });
      console.log(`setDeliveryPinConfig: ${out.status}`);   // a code only
      return answer(res, out);
    } catch (e) { console.error('setDeliveryPinConfig: failed', e && e.code ? e.code : 'error'); return answer(res, { status: 500, body: { ok: false } }); }
  }
  return { getDeliveryPinConfig, setDeliveryPinConfig };
}
module.exports = { makePinAdmin };
