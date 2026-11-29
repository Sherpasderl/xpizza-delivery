'use strict';
// B1 (Codex #418): the platform-config CLI through its REAL entry (tools/platform-config-admin.js, a child process), with firebase-admin
// replaced in-process (test/_pc-admin-stub.js) by the fakes, the RTDB built by the REAL writers (seed → source → generate). Asserts the
// ACTUAL exit codes:
//   CLI-EQUAL          shadow on a founder generated from its own legacy values → exit 0
//   CLI-DIFFERS        shadow after an authored change to one section → exit 1
//   CLI-BAD-ARGS       `--rid=x_pizza` (equals form) → refused, exit 2
//   CLI-WRONG-PROJECT  `--project` other than the repo's own (.firebaserc) → refused by the project guard, non-zero, with ZERO client
//                      constructions and ZERO reads (the preload counts them; Codex #419)
// Run: node platform-config/cli.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { makeHonestDb } = require('../_honest-rtdb-model');
const { makeDb: makeFs } = require('../catalog/firestore-fake');
const A = require('./admin-core');
const SRC = require('./source');
const L = require('./legacy-seed');

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const ROOT = path.join(__dirname, '..'); const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-cli-'));
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GCLOUD_PROJECT|GOOGLE_CLOUD_PROJECT|FIREBASE_CONFIG|CLOUDSDK_CORE_PROJECT|FIREBASE_|GOOGLE_APPLICATION_CREDENTIALS)/.test(k)));
function cli(args, world) {
  const wf = path.join(DIR, `w${n}-${Math.random().toString(36).slice(2)}.json`); fs.writeFileSync(wf, JSON.stringify({ rtdb: world || {} }));
  const cf = `${wf}.calls`;
  const r = spawnSync(process.execPath, ['-r', './test/_pc-admin-stub.js', 'tools/platform-config-admin.js', ...args], { cwd: ROOT, env: { ...ENV, PC_WORLD: wf, PC_CALLS: cf }, encoding: 'utf8', timeout: 30000 });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}`, calls: fs.existsSync(cf) ? JSON.parse(fs.readFileSync(cf, 'utf8')) : null };
}
async function founderWorld(change) {
  const fsx = makeFs(); const db = makeHonestDb({});
  await A.seed({ fs: fsx, apply: true, now: 1 }, 'x_pizza'); await A.generate({ fs: fsx, db, apply: true, now: 2 }, 'x_pizza');
  if (change) {
    const cur = await SRC.readPlatformSource(fsx, 'x_pizza'); const f = JSON.parse(JSON.stringify(L.legacyFieldsFor('x_pizza'))); change(f);
    await SRC.writePlatformSource(fsx, 'x_pizza', f, { expectedVersion: cur.version, by: 'test', now: 3 }); await A.generate({ fs: fsx, db, apply: true, now: 4 }, 'x_pizza');
  }
  return db.root;
}
const PROJECT = JSON.parse(fs.readFileSync(path.join(ROOT, '.firebaserc'), 'utf8')).projects.default;

(async () => {
  await cell('CLI-EQUAL: shadow on a founder generated from its own legacy values → exit 0', async (L2) => {
    const r = cli(['shadow', '--project', PROJECT, '--rid', 'x_pizza'], await founderWorld());
    assert.ok(r.calls && r.calls.initializeApp === 1 && r.calls.rtdb_ref >= 1, `${L2}: premise, the counter sees a real run (${JSON.stringify(r.calls)})`);
    assert.strictEqual(r.code, 0, `🔴 ${L2}: exit ${r.code} ${r.out.slice(0, 300)}`);
    assert.ok(/x_pizza: shadow_equal/.test(r.out), `${L2}: premise, the real shadow ran (${r.out.slice(0, 200)})`);
  });
  await cell('CLI-DIFFERS: shadow after an authored ready_time change → exit 1', async (L2) => {
    const r = cli(['shadow', '--project', PROJECT, '--rid', 'x_pizza'], await founderWorld((f) => { f.ready_time.cold_start_min += 1; }));
    assert.ok(/x_pizza: shadow_differs .*ready_time=differs/.test(r.out), `${L2}: premise (${r.out.slice(0, 200)})`);
    assert.strictEqual(r.code, 1, `🔴 ${L2}: exit ${r.code}`);
  });
  await cell('CLI-BAD-ARGS: the equals form --rid=x_pizza is refused → exit 2', async (L2) => {
    const r = cli(['shadow', '--project', PROJECT, '--rid=x_pizza']);
    assert.strictEqual(r.code, 2, `🔴 ${L2}: exit ${r.code} ${r.out.slice(0, 200)}`);
    assert.ok(/REFUSED/.test(r.out), `${L2}: the refusal is printed`);
  });
  await cell('CLI-WRONG-PROJECT: a --project other than the repo\'s own is refused by the project guard (non-zero, no client)', async (L2) => {
    const r = cli(['shadow', '--project', 'some-other-project', '--rid', 'x_pizza'], await founderWorld());
    assert.ok(r.code !== 0 && r.code !== null, `🔴 ${L2}: exit ${r.code}`);
    assert.ok(/project_guard_refused/.test(r.out), `${L2}: the guard's refusal (${r.out.slice(0, 200)})`);
    assert.deepStrictEqual(r.calls, { initializeApp: 0, firestore: 0, database: 0, rtdb_ref: 0, fs_access: 0 }, `🔴 ${L2}: NO client and NO read before the refusal`);
  });
  fs.rmSync(DIR, { recursive: true, force: true });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`platform-config-cli: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
