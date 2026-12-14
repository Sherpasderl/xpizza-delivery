'use strict';
// The FREE-WEEK world (PLAN-merit-rewards-r4 §2.4), shared by marketing/anuncio-free-week.test.js and the Anuncio ledger cells (r5 §2,
// §8 step 8): the Anuncio world (test/_anuncio-world.js) + the merit doc the REAL nightly wrote (test/_merit-seed.js) + the merit config
// through its REAL Sherpa-admin writer. Test-only; synthetic ids.
const assert = require('assert');
const SEED = require('./_merit-seed');
const { at, world, rated, produce } = require('./_anuncio-world');
const clone = (v) => (v == null ? null : JSON.parse(JSON.stringify(v)));
const RID = 'tb_sur';
// the merit doc the REAL nightly writes (November 2026 ⇒ Cumbre), built ONCE
let MERIT = null;
async function meritDoc() {
  if (!MERIT) { const w = await SEED.world(); await SEED.nightly(w, SEED.hn(2026, 12, 2, 5, 30)); MERIT = clone(w.rtdb.get(`merit/current/by_rid/${SEED.RID}`)); }
  return MERIT;
}
// an eligible tb_sur, onboarded 2026-10-01, with the real nightly's Cumbre doc and the merit config through its real writer
async function freeWorld({ config = SEED.APPROVED, doc = true } = {}) {
  const db = await world();
  await rated(db, RID, '2026-11-20', Array(11).fill(5)); await produce(db, RID, at('2026-11-21', 4.5));
  await rated(db, 'zt_uno', '2026-11-20', Array(11).fill(5)); await produce(db, 'zt_uno', at('2026-11-21', 4.5));
  db.set(`restaurants/${RID}/identity/onboarded_at`, '2026-10-01');
  if (doc) { const d = await meritDoc(); assert.strictEqual(d.level, 'cumbre', 'premise: the nightly published Cumbre'); db.set(`merit/current/by_rid/${RID}`, d); }
  if (config) {
    db.set('platform_admins/uAdmin', true);
    const r = await require('../merit/config-admin').setMeritConfigCore({ db, verifyIdToken: async () => ({ uid: 'uAdmin' }) },
      { method: 'POST', body: { expected_version: config.version - 1, config }, get: (h) => (h.toLowerCase() === 'authorization' ? 'Bearer a' : undefined) });
    assert.strictEqual(r.status, 200, `premise: merit config ${JSON.stringify(r.body)}`);
  }
  return db;
}
const COMP = (q = '2026-Q4') => ({ kind: 'merit_free_week', quarter: q, level_month: '2026-11' });

module.exports = { RID, meritDoc, freeWorld, COMP };
