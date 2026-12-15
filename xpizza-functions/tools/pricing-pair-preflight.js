#!/usr/bin/env node
'use strict';
// B5 (PLAN-5f-B5-pricing-keying r0 §3, r1 §1, r4 §6, r5 §4) — the READ-ONLY preflight for the pricing pair and the weekend policy.
// OWNER-RUN. Reads only; prints restaurant ids, field NAMES, yes / no and counts — never a menu, a price or a key.
//
//   node tools/pricing-pair-preflight.js --project xpizza-delivery --gate populate     (before the populate tool)
//   node tools/pricing-pair-preflight.js --project xpizza-delivery --gate flip         (the datastore gate for commit B)
//   node tools/pricing-pair-preflight.js --project xpizza-delivery --gate readiness    (B12b: before the release that reads «menú publicado» from the publication)
//
// For every restaurant profile it reads: the profile, the menu source, the ACTIVE version record, the active snapshot document
// and the realtime mirror — and says, for each, whether the pair (key_mode + extras_model) and the weekend policy are there.
//   --gate populate   passes when every ACTIVE restaurant has a valid key mode on its profile that its source agrees with
//                     (what the populate tool needs).
//   --gate flip       passes when every ACTIVE restaurant's active version, snapshot AND mirror each carry a valid pair and a
//                     well-formed weekend policy, all three agreeing (the same pair, the same policy KEYS). The pair is read
//                     from the version only — a profile never supplies one.
//   --gate readiness  B12b. Branch readiness now reads «menú publicado» from the publication and its pair, no longer from the
//                     kitchen-list node menus/{id}. Two COUNTS, both of which must be 0 (ids and counts only are printed):
//                       · menu but no publication — an id that has a kitchen-list node and NO active version;
//                       · active version without a full pair — an active version whose record, snapshot and mirror do not all
//                         carry the agreeing pair and weekend policy (the same verdict the reader uses).
//                     Every catalog is counted, active or not: readiness is asked when a branch is OPENED.
// «The pair equals what prices the restaurant today» is NOT checked by this revision: since the flip there is no code rule to
// compare with (pricing reads the pair it is given). That comparison is a mandatory runbook step run from the revision that
// still holds the code rule, BEFORE this revision is deployed (advisor 2026-12-08). This tool reads no code literal.
// Last-good is a per-instance in-memory copy, not a datastore fact: it is not here (the emulator cells and the cold-mirror
// rehearsal cover it). Exit code 0 = the gate passes, 3 = it does not, 2 = bad arguments.
const PM = require('../catalog/pricing-meta');
const WP = require('../catalog/weekend-policy');
const { sourceRefOf } = require('../catalog/source-store');
const { activePointerRef } = require('../catalog/catalog-firestore');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const { carrierOf, publishedWithPair } = require('../catalog/pricing-carriers');   // the ONE verdict, shared with activation readiness — no copy here
// PURE: one restaurant's row.
function assess(rid, { profile, source, record, snapshot, mirror, activeVersionId }) {
  const p = isObj(profile) ? profile : {}; const s = isObj(source) ? source : null;
  const row = { rid, active: p.active === true, has_version: activeVersionId != null,
    profile: { key_mode: PM.MODES.includes(p.pricing_key_mode) },   // the mode add-product already trusts; the profile holds no pair and supplies none
    source: { present: !!s, key_mode_agrees: !!s && PM.MODES.includes(p.pricing_key_mode) && s.key_mode === p.pricing_key_mode, pair: !!s && PM.validPair(s.key_mode, s.extras_model), statement: !!s && WP.isStatement(s.structure && s.structure.weekend_policy) },
    };
  const v = publishedWithPair({ record, snapshot, mirror, activeVersionId });
  row.version = v.version; row.snapshot = v.snapshot; row.mirror = v.mirror; row.resolves = v.resolves;
  row.gate_populate = row.profile.key_mode && row.source.key_mode_agrees;
  row.gate_flip = v.ok;
  return row;
}

async function run({ fs, rtdb, gate }) {
  if (gate !== 'populate' && gate !== 'flip' && gate !== 'readiness') return { ok: false, refused: 'bad_arguments', detail: '--gate is populate | flip | readiness' };
  const profiles = await fs.collection('restaurants').get();
  const rows = [];
  for (const d of profiles.docs) {
    const rid = d.id; const profile = d.data() || {};
    const [srcSnap, ptrSnap, snapSnap, mirrorSnap] = await Promise.all([sourceRefOf(fs, rid).get(), activePointerRef(fs, rid).get(),
      fs.collection('restaurants').doc(rid).collection('meta').doc('active_snapshot').get(), rtdb.ref(`catalog_snapshot/${rid}`).once('value')]);
    const activeVersionId = ptrSnap.exists ? ((ptrSnap.data() || {}).version || null) : null;
    const recSnap = activeVersionId ? await fs.collection('restaurants').doc(rid).collection('versions').doc(activeVersionId).get() : null;
    rows.push(assess(rid, { profile, source: srcSnap.exists ? srcSnap.data() : null, record: recSnap && recSnap.exists ? recSnap.data() : null,
      snapshot: snapSnap.exists ? snapSnap.data() : null, mirror: mirrorSnap.val(), activeVersionId }));
  }
  if (gate === 'readiness') {
    const menus = (await rtdb.ref('menus').once('value')).val(); const listed = isObj(menus) ? Object.keys(menus).filter((k) => k !== '_meta' && menus[k] != null) : [];
    const byRid = new Map(rows.map((r) => [r.rid, r]));
    const versionOf = async (rid) => { if (byRid.has(rid)) return byRid.get(rid).has_version; const p = await activePointerRef(fs, rid).get(); return p.exists && ((p.data() || {}).version || null) != null; };
    const menuNoPublication = []; for (const rid of listed.sort()) if (!(await versionOf(rid))) menuNoPublication.push(rid);
    const versionNoPair = rows.filter((r) => r.has_version && !r.gate_flip).map((r) => r.rid).sort();
    return { ok: true, gate, rows, catalogs: rows.length, kitchen_lists: listed.length, menu_without_publication: menuNoPublication, version_without_pair: versionNoPair,
      failing: [...new Set([...menuNoPublication, ...versionNoPair])], pass: menuNoPublication.length === 0 && versionNoPair.length === 0 };
  }
  const active = rows.filter((r) => r.active);
  const failing = active.filter((r) => !(gate === 'populate' ? r.gate_populate : r.gate_flip)).map((r) => r.rid);
  return { ok: true, gate, rows, active: active.length, failing, pass: active.length > 0 && failing.length === 0 };
}

const yn = (b) => (b ? 'yes' : 'NO ');
function describe(r) {
  const c = (x) => (x.present ? `pair ${yn(x.pair)} policy ${yn(x.policy)}${x.policy_keys == null ? '' : ` (${x.policy_keys} keys)`}` : 'ABSENT');
  return [`${r.rid}  active ${yn(r.active)}  resolves ${r.resolves}`,
    `    profile   key mode ${yn(r.profile.key_mode)}`,
    `    source    ${r.source.present ? `key mode agrees ${yn(r.source.key_mode_agrees)}  pair ${yn(r.source.pair)}  statement ${yn(r.source.statement)}` : 'ABSENT'}`,
    `    version   ${c(r.version)}`, `    snapshot  ${c(r.snapshot)}`, `    mirror    ${c(r.mirror)}`].join('\n');
}

module.exports = { assess, run, describe, carrierOf };

if (require.main === module) {
  const argv = process.argv.slice(2);
  const val = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const { requireProject } = require('./require-project');
  const PROJECT_ID = requireProject({ requireFlag: true });
  const admin = require('firebase-admin');
  const { RTDB_URL } = require('../catalog/mirror-rtdb');
  admin.initializeApp({ projectId: PROJECT_ID, databaseURL: RTDB_URL });
  run({ fs: admin.firestore(), rtdb: admin.database(), gate: val('--gate') })
    .then((r) => {
      if (!r.ok) { console.error(`pricing-pair-preflight: REFUSED — ${r.refused}: ${r.detail}`); process.exit(2); }
      for (const row of r.rows) console.log(describe(row));
      if (r.gate === 'readiness') {
        console.log(`\nmenu but no publication: ${r.menu_without_publication.length}${r.menu_without_publication.length ? ` — ${r.menu_without_publication.join(', ')}` : ''}`);
        console.log(`active version without a full pair: ${r.version_without_pair.length}${r.version_without_pair.length ? ` — ${r.version_without_pair.join(', ')}` : ''}`);
        console.log(`pricing-pair-preflight: gate «readiness» ${r.pass ? 'PASSES' : 'DOES NOT PASS — the release STOPS'} — ${r.catalogs} catalog(s), ${r.kitchen_lists} kitchen list(s)`);
        process.exit(r.pass ? 0 : 3);
      }
      console.log(`\npricing-pair-preflight: gate «${r.gate}» ${r.pass ? 'PASSES' : 'DOES NOT PASS'} — ${r.active} active restaurant(s)${r.failing.length ? `; failing: ${r.failing.join(', ')}` : ''}`);
      process.exit(r.pass ? 0 : 3);
    })
    .catch((e) => { console.error(`pricing-pair-preflight: FAILED — ${require('./populate-pricing-pair').codeOf(e)}`); process.exit(1); });   // a code, never a message (it could quote data)
}
