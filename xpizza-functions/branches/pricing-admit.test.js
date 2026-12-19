'use strict';
// B5 commit B — the activation gate (test/_pricing-admit-scenarios.js: rehearsals R1–R4, R6 and the crash → revoke → resume
// cells) over the in-memory Admin-SDK fake (incl. its cached-null first transaction pass). The SAME scenarios run on the REAL
// RTDB in test/pricing-admit.emulator.test.js.   Run: node branches/pricing-admit.test.js   (one scenario: … 'R2:')
const { fakeRtdb } = require('../test/_fake-rtdb-sdk');
const { runScenarios } = require('../test/_pricing-admit-scenarios');
const { seeded } = require('../test/_seed-id-claims');   // every world runs the owner's REAL id-claim seed before its first create

(async () => {
  const r = await runScenarios(() => seeded(fakeRtdb({})), { perScenarioMs: Number(process.env.RACE_SCENARIO_MS) || 20000, only: process.argv[2] || null });
  if (r.failed.length) { console.error(`\npricing-admit: FAIL (${r.failed.length}/${r.total})`); process.exit(1); }
  console.log(`\npricing-admit: OK (${r.done})`);
  process.exit(0);
})().catch((e) => { console.error('pricing-admit FAILED:', e); process.exit(1); });
