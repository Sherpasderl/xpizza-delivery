'use strict';
// PLAN-5f-earn-tombstone r0 (Codex #214 P2-6, an existing gap; advisor APPROVED 11-19). A reversal that runs BEFORE the (delayed / retried)
// completion earn found no earn_${orderId}, wrote nothing, and the late earn then credited a reversed order for good. Both decisions now
// live in the ONE user_rewards/{uid}/{rid} transaction each writer already runs: the reversal decides INSIDE it and, when nothing was
// earned, writes a 0-delta reverse_${orderId} TOMBSTONE; creditNode aborts an earn whose reverse_ is present. Whichever commits second sees
// the first.
//   ET-DELAYED   Codex's repro: reverse a never-earned order, then the REAL creditEarnForOrder (the late trigger) ⇒ nothing credited
//   ET-NO-NODE   a member with no rewards node yet: the tombstone creates it at 0; the late earn still credits nothing
//   ET-RACE      the two transactions interleaved both ways (the honest model's beforeTx hook, AFTER each writer's own pre-checks)
//   ET-SAME      earn then reverse ⇒ today's clawback, byte-identical; a repeated reverse is an idempotent no-op
//   ET-DELETED   a deleted uid ⇒ no node created by either path, incl. a deletion racing the tombstone (post-commit purge)
//   ET-RESIDUAL  Codex #215: the post-commit purge (or its deletion read) FAILS ⇒ ok:false (the repair stays); the REAL healLedgerRepair
//                retry then purges the residual node before reporting healed; a purge that fails again keeps it pending
// Run: node rewards-earn-tombstone.test.js
const assert = require('assert');
const { creditEarnForOrder, reverseEarnForOrder } = require('./rewards-earn');
const { makeHonestDb: makeDb } = require('./_honest-rtdb-model');
const { healLedgerRepair } = require('./cancel-order-core');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const ORDER = { customer_uid: 'u1', restaurant_id: 'x_pizza', items: [{ qty: 2 }] };   // computeEarn ⇒ +2 punches
const NODE = (db) => db.getAt('user_rewards/u1/x_pizza');
const quiet = async (f) => { const e = console.error, w = console.warn; console.error = () => {}; console.warn = () => {}; try { return await f(); } finally { console.error = e; console.warn = w; } };

(async () => {
  {
    // ET-DELAYED: an existing member (balance 5 from an earlier order)
    const db = makeDb({ user_rewards: { u1: { x_pizza: { balance: 5, lifetime: 5, ledger: { earn_OLD: { type: 'earn', delta: 5, ts: 1, config_version: 1 } } } } } });
    assert.deepStrictEqual(await reverseEarnForOrder(db, { orderId: 'O1', order: ORDER, now: 100 }), { reversed: false, ok: true }, '🔴 ET-DELAYED: a never-earned reversal is still a legit no-op for the caller (the repair journal\'s ok-discriminator)');
    const r = await creditEarnForOrder(db, { orderId: 'O1', order: ORDER, now: 200 });
    const nd = NODE(db);
    assert.deepStrictEqual([r.credited, nd.balance, nd.lifetime, nd.ledger.earn_O1], [false, 5, 5, undefined], '🔴 ET-DELAYED: the late earn credits NOTHING on a reversed order');
    assert.deepStrictEqual([nd.ledger.reverse_O1 && nd.ledger.reverse_O1.type, nd.ledger.reverse_O1 && nd.ledger.reverse_O1.delta], ['clawback', 0], 'ET-DELAYED: a 0-delta reverse_O1 tombstone');
    ok('ET-DELAYED: reverse first ⇒ a 0-delta tombstone; the delayed REAL earn credits nothing');
  }
  {
    // ET-NO-NODE: the first-order member — no rewards node at all
    const db = makeDb({});
    await reverseEarnForOrder(db, { orderId: 'O1', order: ORDER, now: 100 });
    assert.deepStrictEqual([NODE(db) && NODE(db).balance, NODE(db) && NODE(db).lifetime, NODE(db) && NODE(db).ledger.reverse_O1.delta], [0, 0, 0], '🔴 ET-NO-NODE: the tombstone creates the node at 0');
    const r = await creditEarnForOrder(db, { orderId: 'O1', order: ORDER, now: 200 });
    assert.deepStrictEqual([r.credited, NODE(db).balance], [false, 0], '🔴 ET-NO-NODE: the late earn still credits nothing');
    ok('ET-NO-NODE: a member with no node ⇒ the tombstone creates it at 0; the late earn credits nothing');
  }
  {
    // ET-RACE (a): the earn's transaction starts, and the WHOLE reversal lands right before it ⇒ the earn sees the tombstone
    let db; let fired = false;
    db = makeDb({}, { beforeTx: async (p) => { if (fired || p !== 'user_rewards/u1/x_pizza') return; fired = true; await reverseEarnForOrder(db, { orderId: 'O1', order: ORDER, now: 150 }); } });
    const r = await creditEarnForOrder(db, { orderId: 'O1', order: ORDER, now: 200 });
    assert.ok(fired, 'ET-RACE premise: the reversal ran inside the earn\'s window');
    assert.deepStrictEqual([r.credited, NODE(db).balance, NODE(db).ledger.earn_O1], [false, 0, undefined], '🔴 ET-RACE: reversal first ⇒ the earn aborts');
    // ET-RACE (b): the reversal's transaction starts (AFTER its own pre-checks), and the WHOLE earn lands right before it ⇒ a real clawback
    let db2; let fired2 = false;
    db2 = makeDb({ user_rewards: { u1: { x_pizza: { balance: 5, lifetime: 5 } } } }, { beforeTx: async (p) => { if (fired2 || p !== 'user_rewards/u1/x_pizza') return; fired2 = true; await creditEarnForOrder(db2, { orderId: 'O1', order: ORDER, now: 150 }); } });
    const rv = await reverseEarnForOrder(db2, { orderId: 'O1', order: ORDER, now: 200 });
    const nd = db2.getAt('user_rewards/u1/x_pizza');
    assert.ok(fired2, 'ET-RACE premise: the earn ran inside the reversal\'s window');
    assert.deepStrictEqual([rv.reversed, nd.balance, nd.lifetime, nd.ledger.earn_O1.delta, nd.ledger.reverse_O1.delta], [true, 5, 7, 2, -2], '🔴 ET-RACE: earn first ⇒ the reversal claws it back (never a credit without a reversal)');
    ok('ET-RACE: interleaved both ways ⇒ either the earn aborts or the reversal claws it back');
  }
  {
    // ET-SAME: earn then reverse — today's behaviour, exactly
    const db = makeDb({});
    assert.deepStrictEqual(await creditEarnForOrder(db, { orderId: 'O1', order: ORDER, now: 100 }), { credited: true, delta: 2 });
    assert.deepStrictEqual(await reverseEarnForOrder(db, { orderId: 'O1', order: ORDER, now: 200 }), { reversed: true, ok: true });
    const nd = NODE(db);
    assert.deepStrictEqual([nd.balance, nd.lifetime, Object.keys(nd.ledger).sort(), nd.ledger.reverse_O1.delta, nd.ledger.reverse_O1.type], [0, 2, ['earn_O1', 'reverse_O1'], -2, 'clawback'], '🔴 ET-SAME: the clawback is unchanged');
    const before = JSON.stringify(NODE(db));
    assert.deepStrictEqual(await reverseEarnForOrder(db, { orderId: 'O1', order: ORDER, now: 300 }), { reversed: false, ok: true });
    assert.strictEqual(JSON.stringify(NODE(db)), before, 'ET-SAME: a repeated reversal changes nothing');
    // the clamp: reclaim only balance − reserved
    const dbc = makeDb({ user_rewards: { u1: { x_pizza: { balance: 3, reserved: 2, lifetime: 9, ledger: { earn_O1: { type: 'earn', delta: 2, ts: 1, config_version: 1 } } } } } });
    await reverseEarnForOrder(dbc, { orderId: 'O1', order: ORDER, now: 200 });
    assert.deepStrictEqual([dbc.getAt('user_rewards/u1/x_pizza/balance'), dbc.getAt('user_rewards/u1/x_pizza/ledger/reverse_O1/delta')], [2, -1], 'ET-SAME: the clamp (never below reserved) is unchanged');
    ok('ET-SAME: earn then reverse ⇒ today\'s clawback (keys, delta, clamp, lifetime); a repeat is a no-op');
  }
  {
    // ET-DELETED: a deleted uid — neither path creates a node
    const db = makeDb({ deleted_uids: { u1: 1 } });
    await reverseEarnForOrder(db, { orderId: 'O1', order: ORDER, now: 100 });
    await creditEarnForOrder(db, { orderId: 'O1', order: ORDER, now: 200 });
    assert.strictEqual(db.getAt('user_rewards/u1'), null, '🔴 ET-DELETED: no node for a deleted uid');
    // a deletion landing between the tombstone's pre-check and its commit ⇒ the post-commit re-check purges the created node
    const db2 = makeDb({});
    let reads = 0;
    const shim = { ref: (p) => (p === 'deleted_uids/u1' ? Object.assign(Object.create(db2.ref(p)), { get: async () => { reads += 1; return { val: () => (reads >= 2 ? 1 : null) }; } }) : db2.ref(p)) };   // the model's REAL ref (its path API: main's gatedGet reads the path), only its get scripted
    await quiet(() => reverseEarnForOrder(shim, { orderId: 'O1', order: ORDER, now: 100 }));
    assert.deepStrictEqual([db2.getAt('user_rewards/u1'), reads], [null, 2], '🔴 ET-DELETED: a deletion racing the tombstone ⇒ the created node is purged');
    ok('ET-DELETED: a deleted uid gets no node from either path, incl. a deletion racing the tombstone');
  }
  {
    // ET-RESIDUAL (Codex #215): a deletion races the tombstone and the compensation then FAILS — the purge write, or the deletion read
    const REC = { order_id: 'O1', uid: 'u1', rid: 'x_pizza', earn_failed: true, redemption_failed: false, redemption_mode: 'reverse', attempts: 0 };
    const heal = (db) => quiet(() => healLedgerRepair({ db, alert: async () => {} }, 'O1', REC, 300));
    for (const variant of ['purge-write-fails', 'deletion-read-fails']) {
      let reads = 0; let failPurge = variant === 'purge-write-fails' ? 1 : 0; let db;
      db = makeDb({}, {
        beforeRead: async (p) => {
          if (p !== 'deleted_uids/u1') return;
          reads += 1;
          if (reads === 2) { await db.ref('deleted_uids/u1').set(1); if (variant === 'deletion-read-fails') throw new Error('read failed'); }   // the deletion lands between the pre-check and the re-check
        },
        beforeWrite: async (p, v) => { if (p === 'user_rewards/u1' && v === null && failPurge > 0) { failPurge -= 1; throw new Error('purge failed'); } },
      });
      const r = await quiet(() => reverseEarnForOrder(db, { orderId: 'O1', order: ORDER, now: 100 }));
      assert.deepStrictEqual([r.ok, !!db.getAt('user_rewards/u1')], [false, true], `🔴 ET-RESIDUAL: ${variant} ⇒ ok:false (the repair obligation stays) and the residual node is there`);
      // a retry whose purge fails AGAIN stays pending
      if (variant === 'purge-write-fails') { failPurge = 1; assert.strictEqual(await heal(db), 'pending', `🔴 ET-RESIDUAL: ${variant}: a retry whose purge fails again stays pending`); }
      assert.strictEqual(await heal(db), 'healed', `ET-RESIDUAL: ${variant}: the retry heals`);
      assert.strictEqual(db.getAt('user_rewards/u1'), null, `🔴 ET-RESIDUAL: ${variant}: the REAL healLedgerRepair retry purged the residual node before reporting healed`);
    }
    ok('ET-RESIDUAL: a failed compensation ⇒ ok:false; the real repair retry purges the residual node (pending while the purge keeps failing)');
  }
  console.log(`rewards-earn-tombstone: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
