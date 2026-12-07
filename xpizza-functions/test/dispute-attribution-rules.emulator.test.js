'use strict';
/**
 * PAYOUTS S10 (PLAN-payouts-s10-FINAL §2.9) — THE ATTRIBUTION LOCK, its own commit: orders/$order_id/delivered_by_uid/.validate
 * "newData.val() === data.val()" under the REAL canonical database rules (xpizza-reference/database.rules.json), written by the clients that
 * make the writes (a dispatcher) and by the server (the Admin SDK, rules bypassed — the Piece-1 CAS, driver-attribution.js, unchanged).
 *   RULE-CREATE-REFUSED          a dispatcher creates the leaf on an order without it ⇒ refused
 *   RULE-OVERWRITE-REFUSED       a dispatcher overwrites a stamped leaf ⇒ refused
 *   RULE-MULTIPATH-PARENT        a multipath parent update orders/{id} carrying a different leaf ⇒ refused
 *   RULE-WHOLE-ORDER-SET         a whole-order set with a DIFFERENT leaf ⇒ refused; with the SAME leaf ⇒ allowed
 *   RULE-LEAF-DELETE-SUCCEEDS    .validate is not evaluated on a delete: the leaf delete SUCCEEDS, and S10's ONE evidence predicate then
 *                                reads «absent ⇒ review» (the dispute opens as review: payouts/dispute.test.js MISSING-EVIDENCE)
 *   RULE-SERVER-CAS-WRITES       the server's writeDeliveryAttribution still stamps an absent leaf (first-writer-wins), and never clobbers
 *   RULE-EXISTING-DISPATCHER-EDITS  ordinary dispatcher order edits that do not touch the leaf stay allowed
 * Run: npm run test:dispute-rules
 */
require('./_emulator-required')('database');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { writeDeliveryAttribution } = require('../driver-attribution');
const DM = require('../payouts/dispute-model');

const RULES = fs.readFileSync(path.join(__dirname, '..', '..', 'xpizza-reference', 'database.rules.json'), 'utf8');
const DISP = 'u_tbdspdisp0000000000000'; const DRV = 'u_tbdspdrv00000000000000'; const DRV2 = 'u_tbdspdrv20000000000000';
const RID = 'tb_rest_dsp';
const T = 1797000000000;

(async () => {
  const env = await initializeTestEnvironment({ projectId: 'demo-xpizza-dispute', database: { rules: RULES } });
  let n = 0; let FINISHED = false;
  process.on('exit', (c) => { if (c === 0 && !FINISHED) { process.stderr.write('🔴 dispute-attribution-rules: exited without completing\n'); process.exitCode = 1; } });
  const ok = async (label, pr) => { try { await assertSucceeds(pr); } catch (e) { throw new Error(`🔴 ${label} — ${e && e.message}`); } console.log(`  ok ${++n} ${label}`); };
  const no = async (label, pr) => { try { await assertFails(pr); } catch (e) { throw new Error(`🔴 ${label} — ${e && e.message}`); } console.log(`  ok ${++n} ${label}`); };
  const eq = (label, a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`🔴 ${label} — ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`); console.log(`  ok ${++n} ${label}`); };
  const asAdmin = async (fn) => { let v; await env.withSecurityRulesDisabled(async (ctx) => { v = await fn(ctx.database()); }); return v; };
  const order = (x = {}) => ({ restaurant_id: RID, status: 'delivered', order_type: 'delivery', payment_method: 'cash', created_at: T, delivered_at: T + 3600000, total: 300, ...x });
  await asAdmin(async (db) => {
    await db.ref('/').set(null);
    await db.ref(`dispatchers/${DISP}`).set({ name: 'Central' });
    await db.ref('orders').set({
      tb_nostamp: order(), tb_stamped: order({ delivered_by_uid: DRV }), tb_multi: order({ delivered_by_uid: DRV }), tb_whole: order({ delivered_by_uid: DRV }),
      tb_del: order({ delivered_by_uid: DRV }), tb_cas: order(), tb_edit: order({ delivered_by_uid: DRV, status: 'out_for_delivery' }),
    });
  });
  const disp = env.authenticatedContext(DISP).database();
  const leaf = (id) => asAdmin(async (db) => (await db.ref(`orders/${id}/delivered_by_uid`).once('value')).val());

  await no('RULE-CREATE-REFUSED: a dispatcher cannot create the stamp', disp.ref('orders/tb_nostamp/delivered_by_uid').set(DRV));   // kills_with: s10-12 (create and overwrite are ONE predicate; this assertion runs first)
  await no('RULE-OVERWRITE-REFUSED: a dispatcher cannot overwrite the stamp', disp.ref('orders/tb_stamped/delivered_by_uid').set(DRV2));
  eq('RULE-OVERWRITE-REFUSED: the stamp is unchanged', await leaf('tb_stamped'), DRV);
  await no('RULE-MULTIPATH-PARENT: a parent multipath update carrying a different stamp is refused', disp.ref('orders/tb_multi').update({ delivered_by_uid: DRV2, total: 301 }));
  await no('RULE-MULTIPATH-PARENT: … nor through a root multipath update', disp.ref().update({ 'orders/tb_multi/delivered_by_uid': DRV2 }));
  const whole = await asAdmin(async (db) => (await db.ref('orders/tb_whole').once('value')).val());
  await no('RULE-WHOLE-ORDER-SET: a whole-order set with a DIFFERENT stamp is refused', disp.ref('orders/tb_whole').set({ ...whole, delivered_by_uid: DRV2 }));
  await ok('RULE-WHOLE-ORDER-SET: a whole-order set with the SAME stamp is allowed', disp.ref('orders/tb_whole').set({ ...whole, total: 302 }));
  await ok('RULE-LEAF-DELETE-SUCCEEDS: .validate is not evaluated on a delete', disp.ref('orders/tb_del/delivered_by_uid').remove());
  eq('RULE-LEAF-DELETE-SUCCEEDS: the evidence predicate reads «absent ⇒ review»', await asAdmin(async (db) => DM.eligibilityOf(await DM.readDeliveryEvidence(db, 'tb_del'))), 'review');
  await asAdmin((db) => writeDeliveryAttribution(db, 'tb_cas', DRV));
  eq('RULE-SERVER-CAS-WRITES: the server CAS stamps an absent leaf', await leaf('tb_cas'), DRV);
  await asAdmin((db) => writeDeliveryAttribution(db, 'tb_cas', DRV2));
  eq('RULE-SERVER-CAS-WRITES: … first-writer-wins (never clobbered)', await leaf('tb_cas'), DRV);
  await ok('RULE-EXISTING-DISPATCHER-EDITS: a dispatcher status edit (no stamp change) stays allowed', disp.ref('orders/tb_edit/status').set('delivered'));
  await ok('RULE-EXISTING-DISPATCHER-EDITS: a dispatcher parent update without the stamp stays allowed', disp.ref('orders/tb_edit').update({ total: 303 }));
  FINISHED = true;
  await env.cleanup();
  console.log(`dispute-attribution-rules: ${n} checks OK`);
  process.exit(0);
})().catch((e) => { console.error(e && e.message); process.exit(1); });
