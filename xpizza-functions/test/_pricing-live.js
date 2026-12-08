'use strict';
// B5 commit B — test worlds in which a branch is ACTIVATED run after the pricing migration: the platform's activation
// flag is set, through the REAL writer Sherpa's tool uses (branches/pricing-admit.js setLive ← tools/pricing-meta-live.js).
// A world that does not call this is a platform where the flag was never set: every activation is refused there.
const assert = require('assert');
const { setLive } = require('../branches/pricing-admit');
async function live(db) {
  const r = await setLive(db);
  assert.strictEqual(r.live, true, 'premise: the activation flag is set');
  return db;
}
module.exports = { live };
