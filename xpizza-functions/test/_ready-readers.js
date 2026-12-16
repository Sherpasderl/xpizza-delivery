'use strict';
// G6 S5a — TEST SETUP ONLY, for cells that are NOT about readiness and only need «a brand that is on» (races, leases, reads,
// renames): the readers a brand activation is handed, answering READY for the four facts whose real writers live in other
// stores (the certified publication, the monitor's observation of that generation, the config projection, the router's check).
// `base` supplies the rest — a suite's real team / menu readers (branches/readiness-readers.js portalReaders) pass through.
// The readiness RULE itself is proven from the real writers of every fact in admin/admin-activate.test.js
// (test/_activation-world.js), never through this file. An existing suite that used `{ teamCount: async () => 1 }` uses this.
const READY_GENERATION = 1;
const readyReaders = (base = {}) => ({
  teamCount: async () => 1,
  ...base,
  catalog: async () => ({ published: true, certified: true, generation: READY_GENERATION }),
  integrity: async () => ({ generation: READY_GENERATION, state: 'ok', obs_ms: Number.MAX_SAFE_INTEGER, open_violations: 0 }),
  config: async () => 'in_sync',
  routing: async () => true,
});
module.exports = { readyReaders };
