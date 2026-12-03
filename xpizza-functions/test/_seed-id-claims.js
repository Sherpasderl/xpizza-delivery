'use strict';
// G7a A0 — how a TEST WORLD gets its id claims: through the owner's REAL seed (tools/id-claims-seed-core.js runSeed: read → plan →
// apply), never a hand-written marker. A world calls this once, AFTER it has written whatever brands / restaurants it starts with and
// BEFORE its first create — exactly the order production has (the seed runs once, right after the A0 deploy).
//   await seedIdClaims(db)            a world with no Firestore side (the seed then sees no Firestore restaurants id)
//   await seedIdClaims(db, fs)        a world with a Firestore fake / emulator: its restaurants ids are read like production's
// It REFUSES (throws) when the plan is not clean — a test world with a conflict or an uncovered id is a broken fixture, not a pass.
const { runSeed } = require('../tools/id-claims-seed-core');

const NO_FIRESTORE = { collection: () => ({ listDocuments: async () => [] }) };

// `now` stamps only the marker's `at`; a test world runs on logical time (several suites trap Date.now), so the default is a fixed 1.
async function seedIdClaims(db, fs = NO_FIRESTORE, { now = () => 1 } = {}) {
  const { plan, result } = await runSeed({ db, fs }, { apply: true, now });
  if (!result || !result.seeded) {
    throw new Error(`seedIdClaims: the test world did not seed cleanly — conflicts ${JSON.stringify(plan.conflicts)}, uncovered ${JSON.stringify(plan.uncovered)}`);
  }
  return result;
}

// the same, returning the world — for `const db = await seeded(fakeRtdb({...}))`
const seeded = async (db, fs, opts) => { await seedIdClaims(db, fs, opts); return db; };

module.exports = { seedIdClaims, seeded, NO_FIRESTORE };
