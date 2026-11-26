'use strict';
// B1 (PLAN-brand-agnostic-convergence r9 §3-A rollback rule, #334-8): the config-plane READER accepts UNKNOWN sections — it ignores
// them, validates every KNOWN section strictly, and logs the unknown section NAMES (names only, never values) — so a section written
// for a later slice can never make a deployed reader reject the whole projection. The projection is built by the real writer's
// encoding (rtdb-encoding.encodeFields) from the real legacy seed (legacy-seed.legacyFieldsFor), over the honest RTDB model.
//   B1-UNKNOWN-IGNORED     a projection with an extra section → ok, fresh, the fields are the KNOWN sections only (identical)
//   B1-UNKNOWN-LOGGED      one line `platform_config_unknown_sections {"rid":…,"sections":[…]}` — names only, no values
//   B1-UNKNOWN-LOG-ONCE   (Codex #417/#418) 50 reader INSTANCES reading one (rid, section set) → ONE line per process; a new set → +1;
//                          another rid → +1
//   B1-UNKNOWN-LOG-BOUND  the per-process set is bounded: after UNKNOWN_LOG_MAX newer keys a repeat of the first logs again
//   B1-UNKNOWN-NAME-SAFE   an unknown key that is not a plain section name is logged as «(invalid)», never echoed
//   B1-KNOWN-STRICT        an invalid KNOWN section is still malformed (cold ⇒ unavailable; never trusted)
//   B1-MISSING-KNOWN       a missing KNOWN section is still malformed
//   B1-PRIOR-READER-COLD   (§3-A test) both founders populated by the REAL seed → source → generate; the PREVIOUS release's reader —
//                          its files at PRIOR_REF, loaded in this test — on a COLD start against THAT output: ok, the same fields as the new reader
//   B1-PRIOR-READER-HAZARD premise of the rollback rule: that prior reader REJECTS a projection carrying a new section (why no new
//                          section is written until this reader is on every consumer)
// Run: node platform-config/reader-compat.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { makeHonestDb } = require('../_honest-rtdb-model');
const { encodeFields } = require('./rtdb-encoding');
const L = require('./legacy-seed');
const R = require('./reader');
const A = require('./admin-core');
const { makeDb: makeFs } = require('../catalog/firestore-fake');
const PRIOR_REF = 'eb177fe58002bde86dfa29247229284ecf449eca';   // the release the plane shipped in (main at B1's base)

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const X = L.legacyFieldsFor('x_pizza');
const proj = (fields) => ({ schema_version: 1, source_version: 3, generated_at: 5, fields });
const dbWith = (p) => makeHonestDb({ restaurants: { x_pizza: { platform_config: p } } });
const capture = () => { const out = []; const o = console.log; console.log = (...a) => { out.push(a.map(String).join(' ')); }; return { out, done: () => { console.log = o; } }; };
// the PRIOR release's reader: its plane files at PRIOR_REF, written to a temp dir, required from there (its own siblings)
function priorReader() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b1-prior-reader-'));
  for (const f of ['reader.js', 'schema.js', 'projection.js', 'rtdb-encoding.js', 'source.js']) {
    fs.writeFileSync(path.join(dir, f), execFileSync('git', ['show', `${PRIOR_REF}:xpizza-functions/platform-config/${f}`], { cwd: __dirname, encoding: 'utf8' }));
  }
  return require(path.join(dir, 'reader.js'));
}

(async () => {
  await cell('B1-UNKNOWN-IGNORED: an extra section → ok, fresh, the known fields only', async (L2) => {
    const rd = R.createPlatformConfigReader();
    const c = capture(); let r; try { r = await rd.read(dbWith(proj({ ...encodeFields(X), future_section: { a: 1, b: 'secret-ish' } })), 'x_pizza'); } finally { c.done(); }
    assert.ok(r.ok && r.fresh, `🔴 ${L2}: ${JSON.stringify(r).slice(0, 160)}`);
    assert.deepStrictEqual(r.fields, X, `🔴 ${L2}: the fields are exactly the known sections`);
  });
  await cell('B1-UNKNOWN-LOGGED: one line naming the unknown sections — names only, no values', async (L2) => {
    const rd = R.createPlatformConfigReader();
    const c = capture(); try { await rd.read(dbWith(proj({ ...encodeFields(X), future_b: { v: 'VALUE_MUST_NOT_LOG' }, future_a: 7 })), 'x_pizza'); } finally { c.done(); }
    assert.deepStrictEqual(c.out, ['platform_config_unknown_sections {"rid":"x_pizza","sections":["future_a","future_b"]}'], `🔴 ${L2}: ${JSON.stringify(c.out)}`);
  });
  await cell('B1-UNKNOWN-LOG-ONCE: 50 reader INSTANCES, one (rid, set) → 1 line per process; a new set → +1; another rid → +1', async (L2) => {
    const c = capture(); try {
      const d1 = dbWith(proj({ ...encodeFields(X), once_a: 1 })); for (let i = 0; i < 50; i++) await R.createPlatformConfigReader().read(d1, 'x_pizza');
      await R.createPlatformConfigReader().read(dbWith(proj({ ...encodeFields(X), once_a: 1, once_b: 2 })), 'x_pizza');
      await R.createPlatformConfigReader().read(makeHonestDb({ restaurants: { la_musa: { platform_config: proj({ ...encodeFields(L.legacyFieldsFor('la_musa')), once_a: 1 }) } } }), 'la_musa');
    } finally { c.done(); }
    assert.deepStrictEqual(c.out, ['platform_config_unknown_sections {"rid":"x_pizza","sections":["once_a"]}', 'platform_config_unknown_sections {"rid":"x_pizza","sections":["once_a","once_b"]}', 'platform_config_unknown_sections {"rid":"la_musa","sections":["once_a"]}'], `🔴 ${L2}: ${JSON.stringify(c.out)}`);
  });
  await cell('B1-UNKNOWN-LOG-BOUND: the dedupe set is bounded — after UNKNOWN_LOG_MAX newer keys, a repeat of the first logs again', async (L2) => {
    const rd = R.createPlatformConfigReader(); const read = (k) => rd.read(dbWith(proj({ ...encodeFields(X), [k]: 1 })), 'x_pizza');
    const c = capture(); try {
      await read('bound_first'); await read('bound_first');
      for (let i = 0; i < R.UNKNOWN_LOG_MAX; i++) await read(`bound_k${i}`);
      await read('bound_first');
    } finally { c.done(); }
    const firsts = c.out.filter((l) => l.includes('"bound_first"')).length;
    assert.strictEqual(firsts, 2, `🔴 ${L2}: first logged ${firsts}× (deduped while held, again after eviction)`);
    assert.strictEqual(c.out.length, R.UNKNOWN_LOG_MAX + 2, `${L2}: one line per distinct key otherwise`);
  });
  await cell('B1-UNKNOWN-NAME-SAFE: a key that is not a plain section name is logged as «(invalid)»', async (L2) => {
    const rd = R.createPlatformConfigReader();
    const c = capture(); try { await rd.read(dbWith(proj({ ...encodeFields(X), 'Weird Key <x>': 1 })), 'x_pizza'); } finally { c.done(); }
    assert.deepStrictEqual(c.out, ['platform_config_unknown_sections {"rid":"x_pizza","sections":["(invalid)"]}'], `🔴 ${L2}: ${JSON.stringify(c.out)}`);
  });
  await cell('B1-KNOWN-STRICT: an invalid KNOWN section is still malformed (cold ⇒ unavailable)', async (L2) => {
    const rd = R.createPlatformConfigReader();
    const bad = { ...encodeFields(X), ready_time: { cold_start_min: 0, has_items_schema: true }, future_section: 1 };
    assert.deepStrictEqual(await rd.read(dbWith(proj(bad)), 'x_pizza'), { ok: false, reason: 'unavailable' }, `🔴 ${L2}`);
  });
  await cell('B1-MISSING-KNOWN: a missing KNOWN section is still malformed', async (L2) => {
    const rd = R.createPlatformConfigReader();
    const { ready_time: _drop, ...rest } = encodeFields(X);
    assert.deepStrictEqual(await rd.read(dbWith(proj({ ...rest, future_section: 1 })), 'x_pizza'), { ok: false, reason: 'unavailable' }, `🔴 ${L2}`);
  });
  await cell('B1-PRIOR-READER-COLD: both founders via the REAL seed → generate; the previous release\'s reader, cold, agrees with the new one', async (L2) => {
    for (const rid of ['x_pizza', 'la_musa']) {
      const fsx = makeFs(); const db = makeHonestDb({});
      assert.strictEqual((await A.seed({ fs: fsx, apply: true, now: 1 }, rid)).state, 'seeded', `${L2}: premise, ${rid} seeded`);
      assert.strictEqual((await A.generate({ fs: fsx, db, apply: true, now: 2 }, rid)).state, 'written', `${L2}: premise, ${rid} generated`);
      const P = priorReader();
      const pa = await P.createPlatformConfigReader().read(db, rid); const nb = await R.createPlatformConfigReader().read(db, rid);
      assert.ok(pa.ok && pa.fresh, `🔴 ${L2}: ${rid} prior ${JSON.stringify(pa).slice(0, 120)}`);
      assert.deepStrictEqual([pa.fields, pa.source_version], [nb.fields, nb.source_version], `🔴 ${L2}: ${rid} prior and new agree`);
      assert.deepStrictEqual(nb.fields, L.legacyFieldsFor(rid), `${L2}: ${rid} the generated projection carries the founder's values`);
    }
  });
  await cell('B1-PRIOR-READER-HAZARD: the previous reader rejects a projection carrying a new section (why none is written yet)', async (L2) => {
    const P = priorReader();
    assert.deepStrictEqual(await P.createPlatformConfigReader().read(dbWith(proj({ ...encodeFields(X), future_section: 1 })), 'x_pizza'), { ok: false, reason: 'unavailable' }, `${L2}: premise`);
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`reader-compat: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
