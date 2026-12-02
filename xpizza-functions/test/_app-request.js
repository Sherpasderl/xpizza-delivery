'use strict';
// test/_app-request.js — what the REAL customer app sends with an order (entry-mode r1, advisor 11-28 Option A; rule 29: a test request
// is never laxer than production). The app ALWAYS stamps its deployment headers, and an order placed without a verified identity is
// a guest order (card only, with a checkout ticket). Emulator suites used to post a shortcut the app never sends — a body marked
// entry_mode:'app' with no app header and no identity — which the server now treats, correctly, as an app guest.
//   APP_HEADERS            the app's client headers, read from the platform manifest (no literal deployment id here)
//   forBody(body, hdr)     the headers for one request: an app-marked body gets APP_HEADERS; an app-marked ORDER (it has an order_id)
//                          with no identity of its own is placed by DEFAULT_MEMBER (a signed-in customer), unless the cell asks for a
//                          guest with { 'x-test-app-guest': '1' } (stripped before sending). A cell's own headers always win.
//                          A body that is not app-marked (a form request) is returned untouched.
const { PLATFORM, PLATFORM_CONTEXT } = require('../platform-manifest');
const appDep = PLATFORM.sites.deployments.find((d) => d.app === 'orders' && d.context === PLATFORM_CONTEXT);
if (!appDep) throw new Error('_app-request: the manifest has no platform orders deployment');
const APP_HEADERS = Object.freeze({ 'x-client-app': 'orders', 'x-client-deployment': appDep.id, 'x-client-build': 'capp-test', 'x-client-compat': String(PLATFORM.maxCompat('orders')) });
const DEFAULT_MEMBER = 'u_app_member_default';
const TOKEN = 'x-firebase-id-token';
const GUEST = 'x-test-app-guest';
const lower = (h) => Object.fromEntries(Object.entries(h || {}).map(([k, v]) => [k.toLowerCase(), v]));
function forBody(body, hdr = {}) {
  const own = { ...(hdr || {}) };
  const isAppBody = !!body && typeof body === 'object' && body.entry_mode === 'app';
  const l = lower(own);
  const guest = l[GUEST] !== undefined;
  for (const k of Object.keys(own)) if (k.toLowerCase() === GUEST) delete own[k];
  if (!isAppBody) return own;
  const placesOrder = body.order_id !== undefined;
  const hasIdentity = l[TOKEN] !== undefined;
  return { ...APP_HEADERS, ...(placesOrder && !guest && !hasIdentity ? { [TOKEN]: DEFAULT_MEMBER } : {}), ...own };
}
const memberHeaders = (uid = DEFAULT_MEMBER) => ({ ...APP_HEADERS, [TOKEN]: uid });
const guestHeaders = () => ({ ...APP_HEADERS });
module.exports = { APP_HEADERS, DEFAULT_MEMBER, forBody, memberHeaders, guestHeaders };
