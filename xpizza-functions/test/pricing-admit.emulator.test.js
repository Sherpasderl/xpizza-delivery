/**
 * B5 commit B — the activation gate (test/_pricing-admit-scenarios.js: rehearsals R1–R4, R6 and the crash → revoke → resume cells)
 * over the REAL RTDB emulator (Admin SDK, incl. its cached-null transaction pass and its real transaction ordering on the gate's one
 * node). The same scenarios run on the in-memory fake in branches/pricing-admit.test.js.
 *   npm run test:pricing-admit
 */
require('./_emulator-required')('database');

const admin = require('firebase-admin');
const { runScenarios } = require('./_pricing-admit-scenarios');

(async () => {
  const NS = 'demo-xpizza-pricing-admit';   // its own namespace: a clean database, no other suite's data (the gate's node is platform-wide)
  const app = admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'demo-xpizza', databaseURL: `http://${process.env.FIREBASE_DATABASE_EMULATOR_HOST}?ns=${NS}` }, 'pricing-admit');
  const db = app.database();
  // EVERY scenario starts on an EMPTY namespace, as it does on the in-memory fake (a fresh database each): the gate's node and the
  // open-activation count are platform-wide, and one scenario deliberately leaves a record that is never released.
  const fresh = async () => { await db.ref().set(null); await require('./_seed-id-claims').seedIdClaims(db); return db; };   // + the owner's REAL id-claim seed, before the scenario creates
  const r = await runScenarios(fresh, { perScenarioMs: 30000 });
  if (r.failed.length) { console.error(`\npricing-admit.emulator: FAIL (${r.failed.length}/${r.total})`); process.exit(1); }
  console.log(`\npricing-admit.emulator: OK (${r.done})`);
  process.exit(0);
})().catch((e) => { console.error('pricing-admit.emulator FAILED:', e); process.exit(1); });
