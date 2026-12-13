'use strict';
/**
 * MERIT REWARDS (PLAN-merit-rewards-r4 §1, §2.3): merit_rewards/by_rid/{rid} under the REAL canonical rules (xpizza-reference/database.rules.json).
 * The node is a DISPLAY projection written ONLY by the server (the merit nightly, Admin SDK, rules bypassed); Central reads it.
 *   MRW-DISPATCHER-READS   a dispatcher reads a restaurant's node and the root (one shared listener per restaurant)
 *   MRW-NO-CLIENT-WRITE    a dispatcher, a customer and a merchant owner can never write it (set / update / delete)
 *   MRW-OTHERS-NO-READ     an unauthenticated client, a customer and a handheld-claimed dispatcher uid cannot read it
 * Run: npm run test:merit-rules
 */
require('./_emulator-required')('database');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');

const RULES = fs.readFileSync(path.join(__dirname, '..', '..', 'xpizza-reference', 'database.rules.json'), 'utf8');
const DISP = 'u_tbmrwdisp0000000000000'; const CUST = 'u_tbmrwcust0000000000000'; const OWNER = 'u_tbmrwownr0000000000000';
const RID = 'tb_rest_mrw';
const NODE = { level: 'cumbre', month: '2026-11', badge: true, app_section: true, ranking_signal: true, priority_support: true, free_anuncio_week: true, source_rev: 1, config_version: 1, computed_at: 1797000000000 };

(async () => {
  const env = await initializeTestEnvironment({ projectId: 'demo-xpizza-merit-rules', database: { rules: RULES } });
  let n = 0; let FINISHED = false;
  process.on('exit', (c) => { if (c === 0 && !FINISHED) { process.stderr.write('🔴 merit-rewards-rules: exited without completing\n'); process.exitCode = 1; } });
  const ok = async (label, pr) => { try { await assertSucceeds(pr); } catch (e) { throw new Error(`🔴 ${label} — ${e && e.message}`); } console.log(`  ok ${++n} ${label}`); };
  const no = async (label, pr) => { try { await assertFails(pr); } catch (e) { throw new Error(`🔴 ${label} — ${e && e.message}`); } console.log(`  ok ${++n} ${label}`); };
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.database();
    await db.ref('/').set(null);
    await db.ref(`dispatchers/${DISP}`).set({ name: 'Central' });
    await db.ref(`brand_members/${RID}/owners/${OWNER}`).set({ granted_at: 1, granted_by: 'x' });
    await db.ref(`merit_rewards/by_rid/${RID}`).set(NODE);
  });
  const disp = env.authenticatedContext(DISP).database();
  const handheld = env.authenticatedContext(DISP, { handheld: true }).database();
  const cust = env.authenticatedContext(CUST, { customer: true }).database();
  const owner = env.authenticatedContext(OWNER).database();
  const anon = env.unauthenticatedContext().database();

  await ok('MRW-DISPATCHER-READS: a dispatcher reads a restaurant node', disp.ref(`merit_rewards/by_rid/${RID}`).once('value'));
  await ok('MRW-DISPATCHER-READS: … and the root', disp.ref('merit_rewards').once('value'));
  await no('MRW-NO-CLIENT-WRITE: a dispatcher cannot set', disp.ref(`merit_rewards/by_rid/${RID}`).set({ ...NODE, priority_support: false }));
  await no('MRW-NO-CLIENT-WRITE: a dispatcher cannot update a leaf', disp.ref(`merit_rewards/by_rid/${RID}`).update({ badge: false }));
  await no('MRW-NO-CLIENT-WRITE: a dispatcher cannot delete', disp.ref(`merit_rewards/by_rid/${RID}`).remove());
  await no('MRW-NO-CLIENT-WRITE: a merchant owner cannot write', owner.ref(`merit_rewards/by_rid/${RID}`).set(NODE));
  await no('MRW-NO-CLIENT-WRITE: a customer cannot write', cust.ref(`merit_rewards/by_rid/${RID}/badge`).set(true));
  await no('MRW-OTHERS-NO-READ: unauthenticated', anon.ref(`merit_rewards/by_rid/${RID}`).once('value'));
  await no('MRW-OTHERS-NO-READ: a customer', cust.ref(`merit_rewards/by_rid/${RID}`).once('value'));
  await no('MRW-OTHERS-NO-READ: a merchant owner (the portal reads through its callable)', owner.ref(`merit_rewards/by_rid/${RID}`).once('value'));
  await no('MRW-OTHERS-NO-READ: a handheld token on a dispatcher uid', handheld.ref(`merit_rewards/by_rid/${RID}`).once('value'));
  await env.cleanup();
  FINISHED = true;
  console.log(`merit-rewards-rules: OK (${n})`);
})().catch((e) => { console.error(e && e.message ? e.message : e); process.exit(1); });
