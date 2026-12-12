'use strict';
// MERIT (PLAN-5f-merit-rebase r3 §B / r5) — the OWNER's one-time, create-only backfill of `onboarded_at` for branches that existed before
// the stamp shipped (a branch created through materialize is stamped at creation; legacy / seeded / restored ones stay unstamped, and
// therefore have no level — fail-closed — until this runs). Nothing is guessed: the date is the owner's, from their own records.
//   node tools/merit-onboarded.js --project <id> list                                   every registered branch: stamped / unstamped
//   node tools/merit-onboarded.js --project <id> stamp --rid <rid> --date YYYY-MM-DD    PREVIEW (writes nothing)
//   node tools/merit-onboarded.js --project <id> stamp --rid <rid> --date YYYY-MM-DD --apply
// The write is ONE transaction on restaurants/{rid}/identity: refused unless the identity exists and has NO onboarded_at (create-only,
// checked INSIDE the transaction), and it bumps `version` by 1 in the same write, so a concurrent version-CAS writer that read the
// pre-stamp version is refused as stale instead of overwriting the stamp (Codex #272 P2-d). Decided from the transaction's LAST run
// (the Admin SDK's first call sees the cached value — null when cold — never trusted). Prints rids, dates and counts only.
const { hnDateISO } = require('../lib/hn-date');
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const realDate = (d) => DATE_RE.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

/* dateRefusal(date, nowMs) → null | code : a real ISO date, not in the future (HN) */
function dateRefusal(date, nowMs) {
  if (typeof date !== 'string' || !realDate(date)) return 'bad_date';
  if (date > hnDateISO(nowMs)) return 'future_date';
  return null;
}

/* readStamp(db, rid) → { exists, onboarded_at|null } */
async function readStamp(db, rid) {
  const id = (await db.ref(`restaurants/${rid}/identity`).once('value')).val();
  return { exists: isObj(id), onboarded_at: isObj(id) && typeof id.onboarded_at === 'string' ? id.onboarded_at : null };
}

/* stamp(db, { rid, date, nowMs }) → { ok: true, version } | { ok: false, code } */
async function stamp(db, { rid, date, nowMs }) {
  const bad = dateRefusal(date, nowMs); if (bad) return { ok: false, code: bad };
  let decided = null; let version = null;
  const tx = await db.ref(`restaurants/${rid}/identity`).transaction((cur) => {
    if (!isObj(cur)) { decided = 'no_identity'; return cur; }
    if (cur.onboarded_at !== undefined) { decided = 'already_stamped'; return cur; }
    if (!Number.isSafeInteger(cur.version) || cur.version < 0) { decided = 'bad_version'; return cur; }
    decided = 'write'; version = cur.version + 1;
    return { ...cur, onboarded_at: date, version };
  }, undefined, false);
  if (decided !== 'write' || !tx || !tx.committed) return { ok: false, code: decided || 'not_committed' };
  return { ok: true, version };
}

module.exports = { dateRefusal, readStamp, stamp };

if (require.main === module) {
  const { requireProject } = require('./require-project');
  const PROJECT_ID = requireProject({ requireFlag: true });   // FIRST: a wrong / unstated project exits 2 before anything is touched
  const argv = process.argv.slice(2);
  const val = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const cmd = ['list', 'stamp'].find((c) => argv.includes(c));
  const usage = (msg) => { console.error(`merit-onboarded: ${msg}\n  see the header of tools/merit-onboarded.js for usage`); process.exit(1); };
  if (!cmd) usage('a command is required: list | stamp');
  const admin = require('firebase-admin');
  const { RTDB_URL } = require('../catalog/mirror-rtdb');
  admin.initializeApp({ projectId: PROJECT_ID, databaseURL: RTDB_URL });
  const db = admin.database();
  const done = (code) => { admin.app().delete().finally(() => process.exit(code)); };
  (async () => {
    if (cmd === 'list') {
      const { createRestaurantRegistry, makeFirestoreRegistryReader } = require('../catalog/restaurant-registry');
      const r = await createRestaurantRegistry({ listIds: makeFirestoreRegistryReader(admin.firestore()) }).readNow();
      if (!r || r.ok !== true || !Array.isArray(r.ids)) { console.error('registry unavailable'); return done(1); }
      let un = 0;
      for (const rid of r.ids) { const s = await readStamp(db, rid); if (!s.onboarded_at) un += 1; console.log(`${rid}  ${s.exists ? (s.onboarded_at || 'UNSTAMPED') : 'NO IDENTITY'}`); }
      console.log(`branches: ${r.ids.length}  unstamped: ${un}`);
      return done(0);
    }
    const rid = val('--rid'); const date = val('--date');
    if (!rid || !date) usage('stamp needs --rid and --date YYYY-MM-DD');
    const bad = dateRefusal(date, Date.now()); if (bad) { console.error(`refused: ${bad}`); return done(1); }
    const s = await readStamp(db, rid);
    if (!s.exists) { console.error('refused: no_identity'); return done(1); }
    if (s.onboarded_at) { console.error(`refused: already_stamped (${s.onboarded_at})`); return done(1); }
    if (!argv.includes('--apply')) { console.log(`PREVIEW: ${rid} onboarded_at ← ${date}  (writes nothing; add --apply)`); return done(0); }
    const r = await stamp(db, { rid, date, nowMs: Date.now() });
    if (!r.ok) { console.error(`refused: ${r.code}`); return done(1); }
    console.log(`STAMPED: ${rid} onboarded_at = ${date} (identity version ${r.version})`);
    return done(0);
  })().catch((e) => { console.error(`merit-onboarded: failed (${(e && e.code) || 'error'})`); done(1); });
}
