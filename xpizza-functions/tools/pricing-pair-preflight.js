#!/usr/bin/env node
'use strict';
// B5 (PLAN-5f-B5-pricing-keying r0 §3, r1 §1, r4 §6, r5 §4) — the READ-ONLY preflight for the pricing pair and the weekend policy.
// OWNER-RUN. Reads only; prints restaurant ids, field NAMES, yes / no and counts — never a menu, a price or a key.
//
//   node tools/pricing-pair-preflight.js --project xpizza-delivery --gate populate     (before the populate tool)
//   node tools/pricing-pair-preflight.js --project xpizza-delivery --gate flip         (the datastore gate for commit B)
//
// For every restaurant profile it reads: the profile, the menu source, the ACTIVE version record, the active snapshot document
// and the realtime mirror — and says, for each, whether the pair (key_mode + extras_model) and the weekend policy are there.
//   --gate populate   passes when every ACTIVE restaurant has a valid key mode on its profile that its source agrees with
//                     (what the populate tool needs).
//   --gate flip       passes when every ACTIVE restaurant's active version, snapshot AND mirror each carry a valid pair and a
//                     well-formed weekend policy, all three agreeing (the same pair, the same policy KEYS), and the pair equals
//                     what prices it today. The pair is read from the version only — a profile never supplies one.
// Last-good is a per-instance in-memory copy, not a datastore fact: it is not here (the emulator cells and the cold-mirror
// rehearsal cover it). Exit code 0 = the gate passes, 3 = it does not, 2 = bad arguments.
const PM = require('../catalog/pricing-meta');
const WP = require('../catalog/weekend-policy');
const { sourceRefOf } = require('../catalog/source-store');
const { activePointerRef } = require('../catalog/catalog-firestore');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// one carrier (a version record, the snapshot, the mirror): does it hold a valid pair and a well-formed policy?
function carrierOf(doc) {
  if (!isObj(doc)) return { present: false, pair: false, policy: false };
  return { present: true, pair: PM.validPair(doc.key_mode, doc.extras_model), policy: !!WP.readPublished(doc.weekend_policy),
    key_mode: PM.MODES.includes(doc.key_mode) ? doc.key_mode : null, extras_model: PM.MODELS.includes(doc.extras_model) ? doc.extras_model : null,
    policy_keys: WP.readPublished(doc.weekend_policy) ? WP.readPublished(doc.weekend_policy).keys.size : null,
    // the policy's key SET, as a digest of the normalized (sorted, de-duplicated) keys: carriers are compared by it, and it is never printed
    policy_digest: WP.readPublished(doc.weekend_policy) ? require('crypto').createHash('sha256').update(JSON.stringify([...WP.readPublished(doc.weekend_policy).keys].map(String).sort())).digest('hex') : null };
}
// PURE: one restaurant's row. `today` = the pair that prices it today ({ key_mode, extras_model }), handed in by the caller.
function assess(rid, { profile, source, record, snapshot, mirror, activeVersionId }, today) {
  const p = isObj(profile) ? profile : {}; const s = isObj(source) ? source : null;
  const row = { rid, active: p.active === true, has_version: activeVersionId != null,
    profile: { key_mode: PM.MODES.includes(p.pricing_key_mode) },   // the mode add-product already trusts; the profile holds no pair and supplies none
    source: { present: !!s, key_mode_agrees: !!s && PM.MODES.includes(p.pricing_key_mode) && s.key_mode === p.pricing_key_mode, pair: !!s && PM.validPair(s.key_mode, s.extras_model), statement: !!s && WP.isStatement(s.structure && s.structure.weekend_policy) },
    version: carrierOf(record), snapshot: carrierOf(snapshot), mirror: carrierOf(mirror) };
  const res = PM.resolvePricingMeta({ record: isObj(record) ? record : {} });   // the version record only — never the profile
  row.resolves = res.missing ? `missing:${res.why}` : res.source;
  row.equals_today = !res.missing && !!today && res.key_mode === today.key_mode && res.extras_model === today.extras_model;
  const carriers = [row.version, row.snapshot, row.mirror];
  const agree = carriers.every((c) => c.pair && c.policy) && new Set(carriers.map((c) => `${c.key_mode}/${c.extras_model}/${c.policy_digest}`)).size === 1;   // the SAME keys, not merely as many (Codex #738 P2-4)
  const sameVersion = isObj(snapshot) && isObj(mirror) && snapshot.version === activeVersionId && mirror.version === activeVersionId;
  row.gate_populate = row.profile.key_mode && row.source.key_mode_agrees;
  row.gate_flip = agree && sameVersion && res.source === 'version' && row.equals_today;
  return row;
}

async function run({ fs, rtdb, gate, todayOf }) {
  if (gate !== 'populate' && gate !== 'flip') return { ok: false, refused: 'bad_arguments', detail: '--gate is populate | flip' };
  const profiles = await fs.collection('restaurants').get();
  const rows = [];
  for (const d of profiles.docs) {
    const rid = d.id; const profile = d.data() || {};
    const [srcSnap, ptrSnap, snapSnap, mirrorSnap] = await Promise.all([sourceRefOf(fs, rid).get(), activePointerRef(fs, rid).get(),
      fs.collection('restaurants').doc(rid).collection('meta').doc('active_snapshot').get(), rtdb.ref(`catalog_snapshot/${rid}`).once('value')]);
    const activeVersionId = ptrSnap.exists ? ((ptrSnap.data() || {}).version || null) : null;
    const recSnap = activeVersionId ? await fs.collection('restaurants').doc(rid).collection('versions').doc(activeVersionId).get() : null;
    rows.push(assess(rid, { profile, source: srcSnap.exists ? srcSnap.data() : null, record: recSnap && recSnap.exists ? recSnap.data() : null,
      snapshot: snapSnap.exists ? snapSnap.data() : null, mirror: mirrorSnap.val(), activeVersionId }, todayOf(rid, profile)));
  }
  const active = rows.filter((r) => r.active);
  const failing = active.filter((r) => !(gate === 'populate' ? r.gate_populate : r.gate_flip)).map((r) => r.rid);
  return { ok: true, gate, rows, active: active.length, failing, pass: active.length > 0 && failing.length === 0 };
}

const yn = (b) => (b ? 'yes' : 'NO ');
function describe(r) {
  const c = (x) => (x.present ? `pair ${yn(x.pair)} policy ${yn(x.policy)}${x.policy_keys == null ? '' : ` (${x.policy_keys} keys)`}` : 'ABSENT');
  return [`${r.rid}  active ${yn(r.active)}  resolves ${r.resolves}  equals today ${yn(r.equals_today)}`,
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
  const MP = require('../menu-pricing');
  // what prices a restaurant TODAY (commit A): the recorded key mode else the code default, and the code's extras model
  const todayOf = (rid, profile) => ({ key_mode: MP.effectiveKeyMode(rid, PM.MODES.includes(profile.pricing_key_mode) ? profile.pricing_key_mode : undefined), extras_model: MP.extrasModelInForce(rid, null) });
  run({ fs: admin.firestore(), rtdb: admin.database(), gate: val('--gate'), todayOf })
    .then((r) => {
      if (!r.ok) { console.error(`pricing-pair-preflight: REFUSED — ${r.refused}: ${r.detail}`); process.exit(2); }
      for (const row of r.rows) console.log(describe(row));
      console.log(`\npricing-pair-preflight: gate «${r.gate}» ${r.pass ? 'PASSES' : 'DOES NOT PASS'} — ${r.active} active restaurant(s)${r.failing.length ? `; failing: ${r.failing.join(', ')}` : ''}`);
      process.exit(r.pass ? 0 : 3);
    })
    .catch((e) => { console.error(`pricing-pair-preflight: FAILED — ${require('./populate-pricing-pair').codeOf(e)}`); process.exit(1); });   // a code, never a message (it could quote data)
}
