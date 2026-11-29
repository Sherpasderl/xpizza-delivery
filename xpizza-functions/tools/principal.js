'use strict';
// The credential's IDENTITY for the owner CLIs (moved verbatim from tools/order-control.js — one source, rule 4; PAYOUTS S2 adds the
// source next to the email, r2 §4.3). A service-account key names itself (client_email); a user ADC token is asked of Google's tokeninfo
// endpoint — never a typed name. Under the emulator there is no credential.
//   resolvePrincipalInfo() → { email, source: 'service_account' | 'user_token' | 'emulator' }
//   resolvePrincipal()     → the email (order-control's audit field, unchanged)
async function resolvePrincipalInfo() {
  if (process.env.FIREBASE_DATABASE_EMULATOR_HOST) return { email: 'emulator (no credential)', source: 'emulator' };
  const { GoogleAuth } = require('google-auth-library');
  const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/cloud-platform'] });
  const creds = await auth.getCredentials().catch(() => ({}));
  if (creds && creds.client_email) return { email: creds.client_email, source: 'service_account' };
  const token = await (await auth.getClient()).getAccessToken();
  const t = token && (token.token || token);
  const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(t)}`);
  const j = r.ok ? await r.json() : {};
  if (j && typeof j.email === 'string' && j.email) return { email: j.email, source: 'user_token' };
  throw new Error('the credential has no email identity (re-run `gcloud auth application-default login`)');
}
async function resolvePrincipal() { return (await resolvePrincipalInfo()).email; }

module.exports = { resolvePrincipalInfo, resolvePrincipal };
