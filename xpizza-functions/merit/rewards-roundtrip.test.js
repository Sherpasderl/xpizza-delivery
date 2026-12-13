'use strict';
// PLAN-merit-rewards-r4 §1 — «unchanged ⇒ no write» must hold for a node as the REAL database returns it (Codex #811 #6). The fake
// keeps insertion order; the installed Admin SDK returns a node's children in its own (key) order. The SDK round trip here is real and
// network-free: an OFFLINE firebase-admin database serves its own local write back through once('value') (the SDK's node serialization).
//   RR-SAME    the merit_rewards node the REAL nightly wrote, round-tripped through the SDK ⇒ sameRewards true (only computed_at ignored)
//   RR-NIGHT   the next night over the round-tripped node writes NOTHING to merit_rewards (computed_at kept)
// Run: node merit/rewards-roundtrip.test.js
const assert = require('assert');
const admin = require('firebase-admin');
const { sameRewards } = require('./rewards');
const SEED = require('../test/_merit-seed');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const app = admin.initializeApp({ projectId: 'demo-merit-rt', databaseURL: 'http://127.0.0.1:9/?ns=demo-merit-rt' }, 'merit-rt');
const sdb = admin.database(app); sdb.goOffline();
let seq = 0;
async function roundTrip(v) { const r = sdb.ref(`rt/${++seq}`); r.set(v).catch(() => {}); return (await r.once('value')).val(); }
const DEC2 = SEED.hn(2026, 12, 2, 5, 30); const DEC3 = SEED.hn(2026, 12, 3, 5, 30);

(async () => {
  const w = await SEED.world(); await SEED.nightly(w, DEC2);
  const node = w.rtdb.get(`merit_rewards/by_rid/${SEED.RID}`);
  assert.ok(node && node.level === 'cumbre', 'premise: the real nightly wrote the node');
  const back = await roundTrip(node);
  await cell('RR-SAME: the SDK round trip of the nightly\'s node is the same rewards', async () => {
    assert.notStrictEqual(JSON.stringify(back), JSON.stringify(node), 'premise: the SDK reorders the children (the fake does not)');
    assert.deepStrictEqual(back, node, 'premise: the same values');
    assert.strictEqual(sameRewards(back, { ...node, computed_at: node.computed_at + 1 }), true, '🔴 RR-SAME: key order is not a change');   // kills_with: rr-order-sensitive
  });
  await cell('RR-NIGHT: the next night over the SDK-ordered node writes nothing to merit_rewards', async () => {
    w.rtdb.set(`merit_rewards/by_rid/${SEED.RID}`, back);
    await SEED.nightly(w, DEC3);
    assert.strictEqual(w.rtdb.get(`merit_rewards/by_rid/${SEED.RID}/computed_at`), node.computed_at, '🔴 RR-NIGHT: an unchanged node was rewritten');
  });
  await app.delete();
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`rewards-roundtrip: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
