'use strict';
// Production dependencies for the SDK coordinator. Until SDK_PP_CONFIG holds a parsed, enabled config (D4 S0 below),
// production uses an UNCONFIGURED adapter: every call fails, which the adapter contract normalises to `unknown` / `inconclusive`
// — it can only LOCK, never decline, approve, capture or void. No SDK order can be created until the endpoint slice ships.
const { makeAdapter } = require('./psp-adapter');
const { voidEligible, cancelVoidEligible } = require('./void-eligibility');

const UNCONFIGURED = Object.freeze({
  pspAuthorize: async () => { throw new Error('sdk psp adapter not configured'); },
  pspCapture: async () => { throw new Error('sdk psp adapter not configured'); },
  pspVoid: async () => { throw new Error('sdk psp adapter not configured'); },
  pspStatus: async () => { throw new Error('sdk psp adapter not configured'); },
  pspDeleteToken: async () => { throw new Error('sdk psp adapter not configured'); },
});

// The go-live materializer (ruling #9 A) is the shared confirm-and-materialize, registered ONCE by the composition root with
// confirm dependencies that carry NO refund capability (a closed kitchen parks the order for a person; its money exits only
// through this coordinator). Unregistered ⇒ every go-live fails closed: the order stays placed and the sweeper alerts.
let goLiveImpl = null;
function setSdkGoLive(fn) {
  if (typeof fn !== 'function') throw new Error('sdk go-live: a function is required');
  if (goLiveImpl) throw new Error('sdk go-live: already registered');
  goLiveImpl = fn;
}
async function goLive(dp, orderId) {
  if (!goLiveImpl) throw new Error('sdk go-live: not registered');
  return goLiveImpl(dp.db, orderId);
}

// D4 S0: the REAL PixelPay impl only for a strictly parsed SDK_PP_CONFIG whose mode is not off; a missing, placeholder or
// malformed value keeps UNCONFIGURED (above). `ppNamespace` is the config's stable environment discriminator for the
// per-attempt provider reference (C5); unconfigured ⇒ no attempt can dispatch, so the value is never used then.
// S-1 (PLAN-capp-S1-admission r4 §2.5.2): through THE classifier (config-health) — configReason travels with the deps (the sweeper
// raises the alert for it; every handler fails closed on anything but ok without one)
function sdkPsp() {
  const H = require('./config-health');
  const { reason, cfg } = H.classifyConfig(H.readSecretResult(require('./secrets').SDK_PP_CONFIG));
  if (!cfg) return { psp: makeAdapter(UNCONFIGURED), ppNamespace: 'unconfigured', ppMode: 'off', configReason: reason };
  return { psp: makeAdapter(require('./pixelpay-adapter').makePixelPayImpl(cfg)), ppNamespace: cfg.namespace, ppMode: cfg.mode, configReason: reason };   // ppMode: the PARSED mode (the drain's gate)
}
function productionDeps(db) {
  const { psp, ppNamespace, ppMode, configReason } = sdkPsp();
  return { db, psp, ppNamespace, ppMode, configReason, clock: () => Date.now(), voidEligible, cancelVoidEligible, releaseResources: (dp, id, o) => require('./release').releaseSdkOrder(dp, id, o), goLive };
}
module.exports = { productionDeps, UNCONFIGURED, setSdkGoLive };
