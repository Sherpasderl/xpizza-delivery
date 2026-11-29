'use strict';
// test/_id-token-fixture.js — ID tokens for emulator suites that have no Auth emulator (Codex #499 P2-1; rule 29: a stub is never laxer
// than production). `issue` mints a token in Firebase's own claim shape; `verify` is a STRICT stand-in for getAuth().verifyIdToken:
// everything the Admin SDK checks except the signature (fixtures are unsigned) — structure, issuer, audience (THIS project), subject,
// issued-at, expiry — and it returns the token's OWN claims (plus uid = sub), never an invented one. So a token that is expired, minted
// for another project, or missing the `customer` claim behaves exactly as it does in production: rejected, or decoded without the claim.
//   issue(uid, { customer, project, expInS, iatAgoS, claims })   customer: true by default; pass `undefined` to omit the claim
//   verify(token)            → the decoded claims | throws { code: 'auth/argument-error' | 'auth/id-token-expired' }
//   authStub(real)           → the firebase-admin/auth exports with getAuth().verifyIdToken = verify
const project = () => process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || 'demo-xpizza';
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const B64URL = /^[A-Za-z0-9_-]+$/;
const fail = (code) => Object.assign(new Error(code), { code });

function issue(uid, opts = {}) {
  const o = { customer: true, project: project(), expInS: 3600, iatAgoS: 5, claims: {}, ...opts };
  const nowS = Math.floor(Date.now() / 1000);
  const payload = { iss: `https://securetoken.google.com/${o.project}`, aud: o.project, auth_time: nowS - o.iatAgoS, user_id: uid, sub: uid, iat: nowS - o.iatAgoS, exp: nowS + o.expInS,
    ...('customer' in opts && opts.customer === undefined ? {} : { customer: o.customer }), ...o.claims };
  return `${b64u({ alg: 'RS256', typ: 'JWT', kid: 'fixture' })}.${b64u(payload)}.fixture-unsigned`;
}

async function verify(token) {
  if (typeof token !== 'string') throw fail('auth/argument-error');
  const parts = token.split('.');
  if (parts.length !== 3 || !parts.every((p) => p && B64URL.test(p))) throw fail('auth/argument-error');
  let h; let p;
  try { h = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); p = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch (_) { throw fail('auth/argument-error'); }
  const obj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!obj(h) || !obj(p) || h.alg !== 'RS256') throw fail('auth/argument-error');
  const pr = project(); const nowS = Date.now() / 1000;
  if (p.aud !== pr || p.iss !== `https://securetoken.google.com/${pr}`) throw fail('auth/argument-error');            // a foreign project's token
  if (typeof p.sub !== 'string' || !p.sub || p.sub.length > 128 || (p.user_id !== undefined && p.user_id !== p.sub)) throw fail('auth/argument-error');
  if (!Number.isInteger(p.iat) || !Number.isInteger(p.exp) || p.iat > nowS + 1) throw fail('auth/argument-error');
  if (p.exp <= nowS) throw fail('auth/id-token-expired');
  return { ...p, uid: p.sub };   // the token's own claims — `customer` is there only if the token carries it
}

const authStub = (real) => ({ ...real, getAuth: () => ({ verifyIdToken: verify }) });

module.exports = { issue, verify, authStub };
