'use strict';
// The REAL PixelPay impl behind the SDK adapter contract (PLAN-sdk-d4-r4 S0). makeAdapter (psp-adapter.js) wraps it: a throw,
// a timeout or a malformed answer is `unknown` / `inconclusive` there. This module adds the wire calls and an EVIDENCE-FIRST
// mapping: an outcome other than unknown / inconclusive comes only from the spec'd success shape or from an envelope recorded
// in the PixelPay sandbox (EVIDENCE below, filled from payments/sdk/fixtures/pixelpay). HTTP status alone never decides.
// Config: ONE secret (SDK_PP_CONFIG, payments/sdk/secrets.js), parsed strictly; the hosted checkout's env config is never read.
// Only the pure crypto of pixelpay.js is shared. Logging: one allowlisted diagnostic per call — never a token, card field,
// customer field, header, signature or body.
const PP = require('../../pixelpay');

const DEADLINE_MS = 15000;
const MODES = Object.freeze(['sandbox', 'production']);
const NAMESPACES = Object.freeze(['prod', 'staging', 'sandbox']);
const PAIRS = Object.freeze({ production: ['prod'], sandbox: ['sandbox', 'staging'] });
const CONFIG_KEYS = Object.freeze(['mode', 'namespace', 'endpoint', 'app_url', 'key_id', 'auth_hash', 'secret', 'merchant_email', 'gw_token']);
const VOID_REASON = 'sherpa_cancel_hold';

// Recorded sandbox evidence (payments/sdk/fixtures/pixelpay, recorded 2026-11-12, schema-redacted). Each matcher is the EXACT
// envelope shape a fixture shows; anything else stays `unknown` / `inconclusive` (it can only lock, never decide).
const isObjJ = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const keysAre = (o, ks) => isObjJ(o) && Object.keys(o).length === ks.length && ks.every((k) => Object.prototype.hasOwnProperty.call(o, k));
// status words PROVEN by a fixture (status-authorized.json, status-captured.json); a 412 «Error al encontrar el cobro» is never evidence
const STATUS_WORDS = Object.freeze({ authorized: 'authorized', paid: 'captured' });
// decline codes PROVEN by a fixture (auth-declined.json: '05'); a code is added only from recorded evidence
const DECLINE_CODES = Object.freeze(['05']);
// the RECORDED amount-less status shape (status-authorized.json / status-captured.json): exactly these data keys
const AMOUNTLESS_STATUS_KEYS = Object.freeze(['attemps', 'history', 'status']);
const EVIDENCE = Object.freeze({
  // fixtures/pixelpay/auth-challenge.json: a server token auth the bank challenges
  challenge: Object.freeze([(status, j) => status === 202 && isObjJ(j) && j.success === true && keysAre(j.data, ['payment_uuid', 'transaction_type', 'payload']) && j.data.transaction_type === 'songbird' && isStr(j.data.payment_uuid)]),
  // fixtures/pixelpay/auth-declined.json — definitive ONLY for an evidence-proven code with response_incomplete false (Codex r2):
  // any other code, an incomplete or an approved flag ⇒ unknown (locked for a person / the status path), never a decline
  decline: Object.freeze([(status, j) => (status === 402 && isObjJ(j) && j.success === false && isObjJ(j.data) && j.data.transaction_type === 'auth' && j.data.response_approved === false && j.data.response_incomplete === false && DECLINE_CODES.includes(j.data.response_code) ? { code: j.data.response_code } : null)]),
  // fixtures/pixelpay/capture-over-auth.json
  captureDecline: Object.freeze([(status, j) => (status === 402 && isObjJ(j) && j.success === false && j.message === 'El monto enviado es mayor al monto autorizado' && j.data == null ? { code: 'over_authorized' } : null)]),
  voidRefused: Object.freeze([]),   // none recorded: a refused void stays unknown (a person)
  // Codex r2: ONLY the recorded amount-less shape is amount-less (the state only, bound to the requested uuid; row 19). Any other
  // shape must CARRY a well-formed amount (and, if present, a uuid) — passed through so boundStatus compares it; else null.
  status: (j) => {
    if (!isObjJ(j) || j.success !== true || !isObjJ(j.data) || !Object.prototype.hasOwnProperty.call(STATUS_WORDS, j.data.status)) return null;
    const d = j.data;
    const state = STATUS_WORDS[d.status];
    if (Object.keys(d).sort().join(',') === AMOUNTLESS_STATUS_KEYS.join(',')) return { state };
    const cents = parseLempiras(d.transaction_approved_amount);
    if (cents == null) return null;
    if (d.payment_uuid !== undefined && !isStr(d.payment_uuid)) return null;
    return { state, amount_cents: cents, ...(d.payment_uuid !== undefined ? { uuid: d.payment_uuid } : {}) };
  },
});

const isStr = (v) => typeof v === 'string' && v.length > 0;
function parseConfig(raw) {
  let c; try { c = JSON.parse(String(raw || '')); } catch (_) { return null; }
  if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
  const keys = Object.keys(c);
  if (keys.length !== CONFIG_KEYS.length || !CONFIG_KEYS.every((k) => keys.includes(k))) return null;
  if (!MODES.includes(c.mode) || !NAMESPACES.includes(c.namespace)) return null;
  if (!(PAIRS[c.mode] || []).includes(c.namespace)) return null;   // S-1 (PLAN-capp-S1-admission r4 §2.4.2): production ⇔ prod; sandbox ⇔ sandbox | staging
  for (const k of ['endpoint', 'app_url', 'key_id', 'auth_hash', 'secret', 'merchant_email']) if (!isStr(c[k])) return null;
  if (c.gw_token !== null && !isStr(c.gw_token)) return null;
  let u; try { u = new URL(c.endpoint); } catch (_) { return null; }
  if (u.protocol !== 'https:') return null;
  return Object.freeze({ ...c, endpoint: c.endpoint.replace(/\/+$/, '') });
}

// integer cents ⇄ the provider's 2-decimal lempira STRING (strict both ways)
const toLempiras = (cents) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
// the provider's amount: a NUMBER (the recorded sandbox envelopes) or a STRING, ≤ 2 decimals, < 1,000,000 lempiras; converted
// through its own decimal text (never float arithmetic), so 1.5 ⇒ 150 and 0.1 + 0.2 (…00000004) is refused
const AMOUNT_RE = /^(0|[1-9]\d{0,5})(\.\d{1,2})?$/;
function parseLempiras(v) {
  const t = typeof v === 'number' ? (Number.isFinite(v) && v >= 0 ? String(v) : '') : typeof v === 'string' ? v : '';
  if (!AMOUNT_RE.test(t)) return null;
  const [w, f = ''] = t.split('.');
  return Number(w) * 100 + Number(f.padEnd(2, '0'));
}

// card-cleanup (PLAN (3b), advisor-approved): the provider TOKEN DELETE is the EXACT wire request the probes prove — the real
// @pixelpay/sdk-core 2.5.2 Tokenization.deleteCard sent through axios 1.17.0 (test/fixtures/pixelpay-sdk-2.5.2/sdk-delete-wire.json):
// DELETE {endpoint}/api/v2/tokenization/card/{token}?lang=es&from=sdk-javascript&sdk_version=2.5.2 (no env: the proven live request
// sets none — sandbox mode adds env=sandbox as setupSandbox does), these headers IN THIS ORDER, no body. Sent with node's http(s)
// client (not fetch: fetch adds headers of its own). provider-delete-request.test.js proves equality on a loopback server.
const SDK_VERSION = '2.5.2';
const TOKEN_RE = /^[A-Za-z0-9-]{8,128}$/;   // the token goes into the path raw (as the SDK does) — so only this charset is ever sent
function deleteTokenRequest(cfg, token) {
  if (!TOKEN_RE.test(String(token))) throw new Error('pixelpay-adapter: refusing a token outside the provider charset');
  const q = `lang=es&from=sdk-javascript&sdk_version=${SDK_VERSION}${cfg.mode === 'sandbox' ? '&env=sandbox' : ''}`;
  const headers = [['Accept', 'application/json'], ['Content-Type', 'application/json'], ['x-auth-key', cfg.key_id], ['x-auth-hash', cfg.auth_hash]];
  if (cfg.gw_token) headers.push(['x-gw-access-token', cfg.gw_token]);
  headers.push(['User-Agent', `axios/1.17.0`], ['Accept-Encoding', 'gzip, compress, deflate, br']);
  return { method: 'DELETE', url: `${cfg.endpoint}/api/v2/tokenization/card/${token}?${q}`, headers };
}
function sendRaw({ method, url, headers }, deadlineMs) {
  return new Promise((resolve) => {
    let done = false; const finish = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? require('https') : require('http');
    // RAW headers in the proven order: node does not add Host / Connection for a raw list, so they are appended exactly as the SDK's
    // request carries them (sdk-delete-wire.json) — without Host an HTTP/1.1 server answers its own 400 before any handler runs
    const flat = []; for (const [k, v] of headers) flat.push(k, v);
    flat.push('Host', u.host, 'Connection', 'keep-alive');
    const rq = lib.request({ method, hostname: u.hostname, port: u.port || undefined, path: `${u.pathname}${u.search}`, headers: flat }, (rs) => {
      const chunks = []; rs.on('data', (c) => chunks.push(c));
      rs.on('end', () => {
        let buf = Buffer.concat(chunks); const enc = String(rs.headers['content-encoding'] || '').toLowerCase(); const z = require('zlib');
        try { buf = enc === 'gzip' ? z.gunzipSync(buf) : enc === 'deflate' ? z.inflateSync(buf) : enc === 'br' ? z.brotliDecompressSync(buf) : buf; } catch (_) { /* undecodable: no json */ }
        let json = null; try { json = JSON.parse(buf.toString('utf8')); } catch (_) { json = null; }
        finish({ status: rs.statusCode, json });
      });
      rs.on('error', () => finish({ status: null, json: null }));
    });
    const timer = setTimeout(() => { rq.destroy(); finish({ status: null, json: null }); }, deadlineMs);
    rq.on('error', () => finish({ status: null, json: null }));
    rq.end();
  });
}

function makePixelPayImpl(cfg, { fetchImpl = fetch, deadlineMs = DEADLINE_MS, log = console } = {}) {
  const sandbox = cfg.mode === 'sandbox';
  const diag = (call, http_status, outcome, code, op_id) => { try { log.info(`sdkpp ${JSON.stringify({ call, http_status, outcome, code: code || null, op_id: op_id || null })}`); } catch (_) { /* logging never decides */ } };

  // ONE deadline over connect + response + the FULL body read; a failure of any kind resolves to { status: null }
  async function post(action, body, sigFields, extra = {}) {
    const headers = { 'x-auth-key': cfg.key_id, 'x-auth-hash': cfg.auth_hash, 'Content-Type': 'application/json', Accept: 'application/json', ...extra };
    if (cfg.gw_token) headers['x-gw-access-token'] = cfg.gw_token;
    if (sigFields) headers['x-client-signature'] = PP.clientSignature(cfg.secret, sigFields);
    const payload = sandbox ? { ...body, env: 'sandbox' } : body;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), deadlineMs);
    try {
      const r = await fetchImpl(`${cfg.endpoint}/api/v2/transaction/${action}`, { method: 'POST', headers, body: JSON.stringify(payload), signal: ac.signal });
      const text = await r.text();
      let json = null; try { json = JSON.parse(text); } catch (_) { json = null; }
      return { status: r.status, json };
    } catch (_) { return { status: null, json: null }; } finally { clearTimeout(timer); }
  }
  const data = (j) => (j && typeof j.data === 'object' && j.data !== null && !Array.isArray(j.data) ? j.data : null);
  const match = (list, status, json) => { for (const f of list) { const m = f(status, json); if (m) return m; } return null; };

  return {
    async pspAuthorize({ token, amount_cents, op_id, ref, authentication_identifier, payer }) {
      const amount = toLempiras(amount_cents);
      const body = { card_token: token, order_id: ref, order_currency: 'HNL', order_amount: amount, customer_name: payer && payer.name };
      if (payer && isStr(payer.email)) body.customer_email = payer.email;   // an order without an email sends none (never a made-up one)
      if (isStr(authentication_identifier)) body.authentication_identifier = authentication_identifier;
      const { status, json } = await post('auth', body, [cfg.key_id, ref, cfg.app_url]);
      let out = { outcome: 'unknown' };
      const d = data(json);
      if (status === 200 && json && json.success === true && d && isStr(d.payment_uuid) && (d.response_approved === undefined || d.response_approved === true)) {
        const cents = parseLempiras(d.transaction_approved_amount);
        if (cents === amount_cents) out = { outcome: 'approved', uuid: d.payment_uuid, amount_cents: cents };
      } else if (match(EVIDENCE.challenge, status, json)) out = { outcome: 'requires_action', uuid: d && isStr(d.payment_uuid) ? d.payment_uuid : undefined };
      else { const m = match(EVIDENCE.decline, status, json); if (m) out = { outcome: 'definitive_decline', code: m.code || null }; }
      diag('auth', status, out.outcome, out.code, op_id);
      return out;
    },
    async pspCapture({ uuid, amount_cents, op_id }) {
      const amount = toLempiras(amount_cents);
      const { status, json } = await post('capture', { payment_uuid: uuid, transaction_approved_amount: amount }, [cfg.key_id, amount, uuid, cfg.app_url]);
      let out = { outcome: 'unknown' };
      const d = data(json);
      if (status === 200 && json && json.success === true && d && d.payment_uuid === uuid && parseLempiras(d.transaction_approved_amount) === amount_cents) out = { outcome: 'captured', uuid, amount_cents };
      else { const m = match(EVIDENCE.captureDecline, status, json); if (m) out = { outcome: 'declined', code: m.code || null }; }
      diag('capture', status, out.outcome, out.code, op_id);
      return out;
    },
    async pspVoid({ uuid, op_id, ref }) {
      let out = { outcome: 'unknown' };
      let status = null;
      if (sandbox || isStr(ref)) {
        const body = { payment_uuid: uuid, void_reason: VOID_REASON };
        const extra = {};
        if (!sandbox) { body.void_signature = PP.voidSignature(cfg.merchant_email, ref, cfg.secret); extra['x-auth-user'] = PP.platformUser(cfg.merchant_email); }
        const res = await post('void', body, null, extra);
        status = res.status;
        const d = data(res.json);
        if (status === 200 && res.json && res.json.success === true && d && d.payment_uuid === uuid) out = { outcome: 'voided', uuid };
        else if (match(EVIDENCE.voidRefused, status, res.json)) out = { outcome: 'refused', uuid };
      }
      diag('void', status, out.outcome, null, op_id);
      return out;
    },
    // card-cleanup: the provider token delete (the drain) — the status decides; never the token / response body in a log
    async pspDeleteToken({ token }) {
      const r = await sendRaw(deleteTokenRequest(cfg, token), deadlineMs);
      diag('delete_token', r.status, r.status === 200 ? 'ok' : 'other', null, null);
      return { status: Number.isInteger(r.status) ? r.status : 0, success: !!(r.json && r.json.success === true) };
    },
    async pspStatus({ uuid }) {
      const { status, json } = await post('status', { payment_uuid: uuid }, [cfg.key_id, uuid, cfg.app_url]);
      let out = { state: 'inconclusive', uuid };
      const ev = status === 200 && EVIDENCE.status ? EVIDENCE.status(json) : null;
      // the requested uuid unless the provider named one (then it must equal it: the wrapper rejects any other); an amount, when
      // present, is passed through for boundStatus to compare; absent only for the recorded amount-less shape (row 19)
      if (ev) out = { state: ev.state, uuid: ev.uuid !== undefined ? ev.uuid : uuid, ...(ev.amount_cents !== undefined ? { amount_cents: ev.amount_cents } : {}) };
      diag('status', status, out.state, null, null);
      return out;
    },
  };
}

module.exports = { deleteTokenRequest, SDK_VERSION, TOKEN_RE, parseConfig, makePixelPayImpl, toLempiras, parseLempiras, EVIDENCE, DEADLINE_MS, CONFIG_KEYS, VOID_REASON };
