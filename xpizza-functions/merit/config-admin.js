'use strict';
// MERIT B (PLAN-merit-server-r0 §2) — the Sherpa-admin write of platform_config/merit (merchants never read or write it; they see only
// getMerchantLevel's targets). AUTH: a verified ID token (customer / handheld refused) → platform_admins/{uid} === true, read BEFORE
// anything else (the pricing writer's rule; a failed admin read is 503, never a lower role). WRITE: POST { expected_version, config } —
// config must pass merit/config.validate AND carry version = expected_version + 1; ONE transaction re-checks the stored version (a CAS:
// another admin's save in between ⇒ 409 version_conflict, nothing written). GET returns the stored config (or null) with its validity.
const { verifiedContext } = require('../portal/ops-core');
const { validate, versionOk, MAX_VERSION, splitStored } = require('./config');
const { isPathUid } = require('../access/membership');   // r1 P1-2: the ONE path-safe uid rule

const PATH = 'platform_config/merit';
const reply = (status, body) => ({ status, body });
// r1 P2-4 — the identity audit (the delivery-pricing precedent, pricing-admin-core.js:10; dpao's bounded-actor ruling): the actor lives
// in a BOUNDED history inside this server-only node, written in the SAME CAS transaction — never in a log line.
const HISTORY_MAX = 20;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const entryOk = (e) => isObj(e) && Object.keys(e).sort().join() === 'actor_uid,at,new_version,prev_version' && isPathUid(e.actor_uid)
  && (e.prev_version === 0 || versionOk(e.prev_version)) && versionOk(e.new_version) && Number.isSafeInteger(e.at) && e.at >= 0;
const historyOk = (h) => Array.isArray(h) && h.length <= HISTORY_MAX && h.every(entryOk);

async function admit(deps, req) {
  const v = await verifiedContext({ verifyIdToken: deps.verifyIdToken }, req);
  if (v.fail) return { fail: v.fail };
  if (!isPathUid(v.ctx.uid)) return { fail: reply(403, { error: 'not_authorized' }) };   // a '/'-bearing uid would alias platform_admins/<admin>: refused before any ref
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
  const { config, history } = splitStored(raw);
  const v = validate(config);
  return reply(200, { config: config === undefined ? null : config, valid: v.ok, ...(v.ok ? {} : { problem: v.problem }),
    ...(historyOk(history) && history.length ? { history } : {}) });
}

async function setMeritConfigCore(deps, req) {
  if (!req || req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  const a = await admit(deps, req); if (a.fail) return a.fail;
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const expected = body.expected_version;
  if (!Number.isSafeInteger(expected) || expected < 0 || expected >= MAX_VERSION) return reply(400, { error: 'bad_request', field: 'expected_version' });   // r1 P3
  const v = validate(body.config);
  if (!v.ok) return reply(400, { error: 'bad_request', field: 'config', problem: v.problem });
  if (v.cfg.version !== expected + 1) return reply(400, { error: 'bad_request', field: 'config.version', problem: 'must be expected_version + 1' });
  let decided = null;
  let tx;
  try {
    // r1 S1: the Admin SDK's FIRST call sees the cached value (null on a cold instance) — never abort on it: return the OBSERVED value
    // unchanged (the server confirms it or re-runs us with its value) and decide from the LAST run; applyLocally=false keeps the
    // speculative value away from same-process readers
    tx = await deps.db.ref(PATH).transaction((cur) => {
      const stored = cur && versionOk(cur.version) ? cur.version : 0;   // an unsafe stored version reads as 0: an admin can recover it
      if (stored !== expected) { decided = 'conflict'; return cur; }
      decided = 'write';
      const kept = cur && historyOk(cur.history) ? cur.history : [];   // a malformed history is reset, never carried
      return { ...v.cfg, history: [{ actor_uid: a.uid, prev_version: stored, new_version: v.cfg.version, at: (deps.now || Date.now)() }, ...kept].slice(0, HISTORY_MAX) };
    }, undefined, false);
  } catch (_) { return reply(503, { error: 'unavailable', retryable: true }); }
  if (decided !== 'write' || !tx || !tx.committed) return reply(409, { error: 'version_conflict' });
  console.log('merit_config_set', JSON.stringify({ version: v.cfg.version }));   // the actor is in the node's history, never in a log
  return reply(200, { version: v.cfg.version });
}

module.exports = { getMeritConfigCore, setMeritConfigCore, PATH };
