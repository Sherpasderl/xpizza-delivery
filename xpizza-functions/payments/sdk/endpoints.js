'use strict';
// D4 S7 (a) (NOTE-sdk-d4-S7-plan.md) — the SDK payment HTTP / trigger wrappers. THIN by design: a wrapper checks the method, hands
// its core exactly its inputs and answers the core's { status, body }; every decision is in the core. A core that throws answers
// 500 { error: 'internal' } (logged by name, never the message). makeHandlers(depsOf) is the testable seam; functions.js binds it
// per handler (PSP deps ONLY for status and switch; plain deps + the SDK_OTP_SENDER sender elsewhere). placeSdkOrder is index.js's (the hosted
// card handler's SDK branch), not here.

// the SDK_OTP_SENDER secret: { instance_id, token } as JSON; anything else ⇒ null (the recovery core answers 503)
function parseSender(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  let v; try { v = JSON.parse(raw); } catch (_) { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  return typeof v.instance_id === 'string' && v.instance_id && typeof v.token === 'string' && v.token ? { instance_id: v.instance_id, token: v.token } : null;
}

function makeHandlers(depsOf) {
  const http = (name, method, run) => async (req, res) => {
    if (req.method !== method) { res.set('Allow', method); return res.status(405).json({ error: 'method_not_allowed' }); }
    let out;
    try { out = await run(depsOf(), req); } catch (e) { console.error(`${name}: failed`, e && e.name); return res.status(500).json({ error: 'internal' }); }
    if (out.noStore) res.set('Cache-Control', 'no-store');   // #436 P2-7: a credential-bearing answer (recovery)
    return res.status(out.status).json(out.body);
  };
  const headersOf = (req) => ({ authorization: req.get('authorization'), 'x-sherpa-order-ticket': req.get('x-sherpa-order-ticket') });
  return {
    placeSdkStatus: http('placeSdkStatus', 'GET', (d, req) => require('./status-endpoint').placeSdkStatusCore(d, { headers: headersOf(req), query: { order_id: req.query && req.query.order_id } })),
    cancelSdkPending: http('cancelSdkPending', 'POST', (d, req) => require('./switch-endpoint').cancelSdkPendingCore(d, { headers: headersOf(req), body: req.body || {} })),
    listCards: http('listCards', 'GET', (d, req) => require('./cards').listCardsCore(d, { headers: headersOf(req) })),
    removeCard: http('removeCard', 'POST', (d, req) => require('./cards').removeCardCore(d, { headers: headersOf(req), body: req.body || {} })),
    sdkPayStatus: async (req, res) => sdkPayStatusHttp(depsOf, req, res),   // S-1: its own response path (below)
    sdkConfigReadiness: http('sdkConfigReadiness', 'GET', (d, req) => require('./readiness').sdkConfigReadinessCore(d, req)),   // S-1: Sherpa-admin only; no-store
    recoverOrderAccess: http('recoverOrderAccess', 'POST', (d, req) => require('./recovery').recoverOrderAccessCore(d, { ip: req.ip, body: req.body || {} })),
    processSdkRecovery: async (event) => { try { await require('./recovery').processRecoveryEntry(depsOf(), event.params.id); } catch (e) { console.error('processSdkRecovery: failed', e && e.name); } },
    sweepSdkRecovery: async () => { try { await require('./recovery').processRecoveryQueue(depsOf()); } catch (e) { console.error('sweepSdkRecovery: failed', e && e.name); } },
  };
}

// S-1 (PLAN-capp-S1-admission r4 §2.2.2 / §2.3.3) — the public card-availability read, per caller. The answer depends on WHO asks, so
// it is never cached or revalidated: Cache-Control + Vary are set FIRST (before the 405 and 500 exits), and the body goes out through
// res.end — Express's send() is where an ETag is generated and a fresh conditional GET turned into a bodyless 304, so this endpoint
// never emits one (no other endpoint's path changes). ?restaurant_id absent ⇒ the GLOBAL flag, as before (no identity read).
// A Bearer is resolved through the ONE eligibility step (app mode) inside the same 1500 ms deadline the card handler uses; any
// failure or a late answer ⇒ public (null) — never an error; only a resolved member's body carries `auth: 'member'` (C-9b r2).
const IDENTITY_DEADLINE_MS = 1500;
async function statusIdentity(d, req) {
  const headers = { authorization: req.get('authorization') };
  if (typeof headers.authorization !== 'string') return null;
  let timer;
  try {
    return await Promise.race([
      (async () => { const dec = await require('./cards').memberToken(d, headers); return dec ? require('../../member-auth').cappEligibleUid(d.db, 'app', dec) : null; })(),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), IDENTITY_DEADLINE_MS); }),
    ]);
  } catch (_) { return null; } finally { clearTimeout(timer); }
}
async function sdkPayStatusHttp(depsOf, req, res) {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Authorization');
  const endStatusJson = (status, body) => res.status(status).type('application/json').end(JSON.stringify(body));
  if (req.method !== 'GET') { res.set('Allow', 'GET'); return endStatusJson(405, { error: 'method_not_allowed' }); }
  let body;
  try {
    const d = depsOf();
    const rid = req.query ? req.query.restaurant_id : undefined;
    const uid = rid === undefined ? null : await statusIdentity(d, req);
    body = await require('./sdk-pay-flag').sdkPayStatusCore(d.db, rid, uid);
    // C-9b r2 (Codex #748 P2): `auth: 'member'` ONLY when THIS read verified an eligible member — the client's one proof an answer is
    // hers (a Bearer sent but rejected or late is answered public, without it). Never the uid
    if (typeof uid === 'string') body = { ...body, auth: 'member' };
  } catch (e) { console.error('sdkPayStatus: failed', e && e.name); return endStatusJson(500, { error: 'internal' }); }
  return endStatusJson(200, body);
}

module.exports = { makeHandlers, parseSender };
