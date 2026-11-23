'use strict';
// MERIT B (PLAN-merit-server-r0 §2) — the Sherpa-admin write of platform_config/merit (merchants never read or write it; they see only
// getMerchantLevel's targets). AUTH: a verified ID token (customer / handheld refused) → platform_admins/{uid} === true, read BEFORE
// anything else (the pricing writer's rule; a failed admin read is 503, never a lower role). WRITE: POST { expected_version, config } —
// config must pass merit/config.validate AND carry version = expected_version + 1; ONE transaction re-checks the stored version (a CAS:
// another admin's save in between ⇒ 409 version_conflict, nothing written). GET returns the stored config (or null) with its validity.
const { verifiedContext } = require('../portal/ops-core');
const { validate } = require('./config');

const PATH = 'platform_config/merit';
const reply = (status, body) => ({ status, body });
const uidOk = (u) => typeof u === 'string' && u.length >= 1 && u.length <= 128;   // the pricing writer's rule

async function admit(deps, req) {
  const v = await verifiedContext({ verifyIdToken: deps.verifyIdToken }, req);
  if (v.fail) return { fail: v.fail };
  if (!uidOk(v.ctx.uid)) return { fail: reply(403, { error: 'not_authorized' }) };
  let admin;
  try { admin = (await deps.db.ref(`platform_admins/${v.ctx.uid}`).once('value')).val(); } catch (_) { return { fail: reply(503, { error: 'unavailable', retryable: true }) }; }
  if (admin !== true) return { fail: reply(403, { error: 'not_authorized' }) };
  return { uid: v.ctx.uid };
}

async function getMeritConfigCore(deps, req) {
  if (!req || req.method !== 'GET') return reply(405, { error: 'method_not_allowed' });
  const a = await admit(deps, req); if (a.fail) return a.fail;
  let raw;
  try { raw = (await deps.db.ref(PATH).once('value')).val(); } catch (_) { return reply(503, { error: 'unavailable', retryable: true }); }
  const v = validate(raw);
  return reply(200, { config: raw === undefined ? null : raw, valid: v.ok, ...(v.ok ? {} : { problem: v.problem }) });
}

async function setMeritConfigCore(deps, req) {
  if (!req || req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  const a = await admit(deps, req); if (a.fail) return a.fail;
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const expected = body.expected_version;
  if (!Number.isInteger(expected) || expected < 0) return reply(400, { error: 'bad_request', field: 'expected_version' });
  const v = validate(body.config);
  if (!v.ok) return reply(400, { error: 'bad_request', field: 'config', problem: v.problem });
  if (v.cfg.version !== expected + 1) return reply(400, { error: 'bad_request', field: 'config.version', problem: 'must be expected_version + 1' });
  let decided = null;
  let tx;
  try {
    tx = await deps.db.ref(PATH).transaction((cur) => {
      const stored = cur && Number.isInteger(cur.version) ? cur.version : 0;
      if (stored !== expected) { decided = 'conflict'; return undefined; }
      decided = 'write'; return v.cfg;
    });
  } catch (_) { return reply(503, { error: 'unavailable', retryable: true }); }
  if (decided === 'conflict' || !tx || !tx.committed) return reply(409, { error: 'version_conflict' });
  console.log('merit_config_set', JSON.stringify({ actor_uid: a.uid, version: v.cfg.version }));
  return reply(200, { version: v.cfg.version });
}

module.exports = { getMeritConfigCore, setMeritConfigCore, PATH };
