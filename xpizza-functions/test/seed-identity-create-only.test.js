'use strict';
// SEED-CREATE-ONLY (PLAN-5f-merit-rebase-r4 §D / r5; Codex #275 P3): the legacy Phase-0 seed (seed_identity.js) creates an identity
// ATOMICALLY create-only. Its old read-then-whole-set clobbered an identity created between the read and the write; now ONE transaction
// writes only over null and keeps any existing node byte-identical, deciding «written» / «exists» from its LAST run (the Admin SDK's
// first call sees the cached value — null when cold — so the speculative pass must never be trusted). It stamps NO onboarded_at
// (legacy branches are stamped by the owner's create-only backfill). Run: node test/seed-identity-create-only.test.js
const assert = require('assert');
const { makeHonestDb } = require('../_honest-rtdb-model');
const { seedOne, IDENTITIES } = require('../seed_identity');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
(async () => {
  const id = { ...IDENTITIES.x_pizza, whatsapp_instance: 'instance_test' };   // its env-sourced instance id, defined for the model
  {
    const db = makeHonestDb({});
    assert.strictEqual(await seedOne(db, 'x_pizza', id), 'written', '🔴 SEED-CREATE-ONLY: an absent identity is written');
    assert.deepStrictEqual((await db.ref('restaurants/x_pizza/identity').once('value')).val(), id, '🔴 SEED-CREATE-ONLY: the seeded payload');
    assert.ok(!('onboarded_at' in id), '🔴 SEED-CREATE-ONLY: the legacy seed stamps no onboarded_at');
  }
  ok('an absent identity is written whole (no onboarded_at: legacy)');
  {
    const other = { ...id, name: 'CREATED MEANWHILE', version: 7 };
    // another writer creates the identity AFTER the seed's existence check and BEFORE its write: for the old read-then-set that is the
    // gap before set() (beforeWrite); for the transaction it lands before the commit (beforeTx) — injected once, at either point
    const inject = async (p, a, b) => { const api = b || a; if (p === 'restaurants/x_pizza/identity' && !api.done) { api.done = true; api.setAt(p, other); } };
    const db = makeHonestDb({}, { beforeTx: (p, api) => inject(p, api), beforeWrite: (p, v, api) => inject(p, v, api) });
    assert.strictEqual(await seedOne(db, 'x_pizza', id), 'exists', '🔴 SEED-CREATE-ONLY: an identity created meanwhile is reported as existing');
    assert.deepStrictEqual((await db.ref('restaurants/x_pizza/identity').once('value')).val(), other, '🔴 SEED-CREATE-ONLY: … and never clobbered');
  }
  ok('an identity created between the read and the write is never clobbered (one transaction, decided from its last run)');
  {
    const existing = { ...id, version: 3, onboarded_at: '2026-01-01' };
    const db = makeHonestDb({ restaurants: { x_pizza: { identity: existing } } });
    assert.strictEqual(await seedOne(db, 'x_pizza', id), 'exists', '🔴 SEED-CREATE-ONLY: a cold instance (null first pass) still sees the existing node');
    assert.deepStrictEqual((await db.ref('restaurants/x_pizza/identity').once('value')).val(), existing, '🔴 SEED-CREATE-ONLY: existing node byte-identical');
  }
  ok('on a cold instance the speculative null pass never overwrites an existing identity');
  console.log(`\nseed-identity-create-only: OK (${n})`);
})().catch((e) => { console.error('seed-identity-create-only FAILED:', e && e.stack || e); process.exit(1); });
