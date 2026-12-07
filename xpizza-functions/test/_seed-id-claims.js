'use strict';
// G7a A0 — how a TEST WORLD gets its id claims: through the owner's REAL seed (tools/id-claims-seed-core.js runSeed: read → plan →
// apply), never a hand-written marker. A world calls this once, AFTER it has written whatever brands / restaurants it starts with and
// BEFORE its first create — exactly the order production has (the seed runs once, right after the A0 deploy).
//   await seedIdClaims(db)            a world with no Firestore side (the seed then sees no Firestore restaurants id)
//   await seedIdClaims(db, fs)        a world with a Firestore fake / emulator: its restaurants ids are read like production's
// It REFUSES (throws) when the plan is not clean — a test world with a conflict or an uncovered id is a broken fixture, not a pass.
// The seed runs with the branch-write switch OFF, as in production (deploy → switch OFF → seed → enable): a world that already has
// the switch ON is seeded with it OFF and gets it back, in that order. Its key listing is the in-memory handle's own keys for a
// fake (and for a rules-test handle, which carries no database URL of its own), and the REAL shallow REST read
// (tools/rtdb-shallow.js) for an Admin emulator handle.
const { runSeed, WRITES_SWITCH, FS_PAGE, DRAIN_MS } = require('../tools/id-claims-seed-core');
const { shallowKeys } = require('../tools/rtdb-shallow');
const { idPager } = require('../tools/firestore-ids');
const keysOf = (db) => (db.app && db.app.options && typeof db.app.options.databaseURL === 'string'
  ? shallowKeys(db.app)
  : async (path) => { const v = (await db.ref(path).once('value')).val(); return v !== null && typeof v === 'object' ? Object.keys(v) : []; });

const NO_FIRESTORE = { collection: () => ({ listDocuments: async () => [] }) };
// the Firestore restaurants ids, PAGED as production pages them: the real REST pager (tools/firestore-ids.js) for an Admin
// emulator handle; for an in-memory fake, its own listing served FS_PAGE ids at a time behind page tokens.
const fsPagerOf = (fs) => {
  if (process.env.FIRESTORE_EMULATOR_HOST && fs && typeof fs.listCollections === 'function') return idPager({ options: { projectId: process.env.GCLOUD_PROJECT || 'demo-xpizza' } }, 'restaurants', FS_PAGE);
  return async (token) => {
    const all = (await fs.collection('restaurants').listDocuments()).map((r) => r.id).sort();
    const from = token ? Number(token) : 0;
    return { ids: all.slice(from, from + FS_PAGE), next: from + FS_PAGE < all.length ? String(from + FS_PAGE) : null };
  };
};

// `now` stamps the marker's `at`; a test world runs on logical time (several suites trap Date.now), so the default is a fixed 1.
// The runbook's two --apply runs (Codex #633 P1): the first, DRAIN_MS earlier on the world's clock, arms the drain and must answer
// drain_wait; the second, at `now`, seeds. A world with an unexpired brand lease at `now` is refused by the seed, as in production.
async function seedIdClaims(db, fs = NO_FIRESTORE, { now = () => 1, names = true } = {}) {
  const was = (await db.ref(WRITES_SWITCH).once('value')).val();
  if (was === true) await db.ref(WRITES_SWITCH).set(false);
  const io = { db, fsPage: fsPagerOf(fs), keys: keysOf(db) };
  const t = now();
  const armed = await runSeed(io, { apply: true, now: () => t - DRAIN_MS });
  if (armed.refused !== 'drain_wait') throw new Error(`seedIdClaims: the first --apply must arm the drain, got ${JSON.stringify({ refused: armed.refused, active: armed.active })}`);
  const { plan, result, refused } = await runSeed(io, { apply: true, now: () => t });
  if (!result || !result.seeded) {
    throw new Error(`seedIdClaims: the test world did not seed cleanly — ${refused ? `refused ${refused}` : `conflicts ${JSON.stringify(plan.conflicts)}, uncovered ${JSON.stringify(plan.uncovered)}`}`);
  }
  // G6 S3 (Codex #702): the runbook's NEXT step inside the same window — the owner's REAL name seed (every existing brand and branch
  // name gets its reservation; until its marker no create and no rename runs). `names: false` leaves a world name-UNSEEDED.
  if (names) await seedNames(db, t, { switchHandled: true });
  if (was === true) await db.ref(WRITES_SWITCH).set(true);
  return result;
}

// the owner's REAL name seed alone (`brands-admin seed-names --apply`), with the write switch off as the runbook has it
async function seedNames(db, nowMs = 1, { switchHandled = false } = {}) {
  const was = switchHandled ? null : (await db.ref(WRITES_SWITCH).once('value')).val();
  if (was === true) await db.ref(WRITES_SWITCH).set(false);
  const lines = [];
  const rc = await require('../brands/brands-admin-core').runBrandsAdmin({ rtdb: db, op: 'seed-names', apply: true, nowMs, log: (l) => lines.push(l) });
  if (was === true) await db.ref(WRITES_SWITCH).set(true);
  if (rc !== 0) throw new Error(`seedNames: the name seed refused this test world — ${lines.join(' ')}`);
}

// the same, returning the world — for `const db = await seeded(fakeRtdb({...}))`
const seeded = async (db, fs, opts) => { await seedIdClaims(db, fs, opts); return db; };

module.exports = { seedIdClaims, seedNames, seeded, keysOf, fsPagerOf, NO_FIRESTORE };
