'use strict';
// S7a directory — the production readers, each the ONE shared reader of its value. pricingView is NOT built here: it is
// directory/pricing-view.js makePricingView({ rtdb }) (Q-D: the quote's own delivery-wire.loadPricing read), injected by the ONE later
// commit that wires the directory on a base that contains both the train and the customer-app line.
const { activityWithSource } = require('../catalog/public-menu');
const { loadSchedule } = require('../schedule/load-schedule');
const { readCustomerAppPlatform } = require('./platform-config');
const { createPlatformConfigReader } = require('../platform-config/reader');

function makeDirectoryDeps({ rtdb, registry, pricingView, offers = {}, sponsoredDeps = {}, meritDeps = {} }) {
  if (typeof pricingView !== 'function') throw new Error('makeDirectoryDeps: pricingView (the Sherpa delivery readers) is required');
  const activity = activityWithSource(rtdb);
  const platformConfig = createPlatformConfigReader();   // V-5: ONE reader per instance (its last-known-good is the display policy)
  return {
    readRegistry: () => registry.readNow(),
    readPlatform: () => readCustomerAppPlatform(rtdb),
    activity,
    loadSchedule: (rid) => loadSchedule(rtdb, rid),
    readPresentation: async (rid) => (await rtdb.ref(`restaurants/${rid}/presentation`).once('value')).val(),
    pricingView,
    readStats: async (rid) => (await rtdb.ref(`public_stats/${rid}`).once('value')).val(),   // S-B step 4: the store's published counts
    // the store's live offers as a home-chip hint (advisor 11-14): 3a's ONE flag reader — synchronous, non-blocking (its memo), null when
    // offers are off or on any trouble. `offers` = test seams only (memo / inflight / now); production passes none.
    offerFlag: (rid) => require('../catalog/offers-serve').offerFlagOf(rid, { rtdb, ...offers }),
    // the platform's «Patrocinado» read (3a's Q6, marketing/sponsored-serve): never throws, never awaits (its own week-keyed memo);
    // `sponsoredDeps` = test seams only (memo / inflight / now / switchState)
    sponsored: () => require('../marketing/sponsored-serve').sponsoredOf({ rtdb, ...sponsoredDeps }),
    // V-5 (PLAN-capp-v6-gaps-r4; owner 11-27): is this restaurant's Sherpa-set `rewards` section ON? The projection through the ONE reader,
    // FRESH only (Codex #442 #1, the plan's «false on any read error»): a last-known-good served for an unreadable / malformed read is OFF;
    // absent, null, malformed, unreadable — all OFF
    // PLAN-merit-rewards-r4 §4: the merit rewards root through 3a's ONE memoized reader (display only); `meritDeps` = test seams only
    merit: () => require('../merit/rewards-serve').meritRewardsOf({ rtdb, ...meritDeps }),
    rewardsOn: async (rid) => { const r = await platformConfig.read(rtdb, rid); return !!(r && r.ok && r.fresh === true && r.fields && r.fields.rewards !== null && typeof r.fields.rewards === 'object'); },
  };
}

module.exports = { makeDirectoryDeps };
