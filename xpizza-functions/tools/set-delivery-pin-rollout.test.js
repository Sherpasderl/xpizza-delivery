'use strict';
// The owner's delivery-PIN rollout CLI (PLAN-5f-pin-config-validator-rollout r0 §2.2): its arguments, its report lines (names and counts
// only) and the project guard. The stage move itself (the transaction, the refusals) is delivery-pin-admin.test.js PA-ROLLOUT / PA-RACE.
// Run: node tools/set-delivery-pin-rollout.test.js
const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');
const C = require('./set-delivery-pin-rollout-core');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

assert.deepStrictEqual(C.parseArgs(['--project', 'p', '--stage', 'dark']), { stage: 'dark', canary_rids: {}, apply: false }, '🔴 RC-DRY: a dry run by default');
assert.deepStrictEqual(C.parseArgs(['--stage=all_ok', '--apply']), { stage: 'all_ok', canary_rids: {}, apply: true }, '🔴 RC-APPLY: --apply is the only way to write');
assert.deepStrictEqual(C.parseArgs(['--stage', 'canary_ok', '--canary', 'r_a, r_b']), { stage: 'canary_ok', canary_rids: { r_a: true, r_b: true }, apply: false }, '🔴 RC-CANARY: the canary list');
for (const [argv, re] of [[[], /--stage must be one of dark \| canary_ok \| all_ok/], [['--stage', 'live'], /--stage must be one of/], [['--stage', 'canary_ok'], /needs --canary/],
  [['--stage', 'dark', '--canary', 'r_a'], /only for --stage canary_ok/], [['--stage', 'canary_ok', '--canary', 'r_a,r_a'], /distinct, well-formed/], [['--stage', 'canary_ok', '--canary', 'R A'], /distinct, well-formed/],
  [['--stage', 'canary_ok', '--canary', ''], /comma-separated list/], [['--stage', 'dark', '--stage', 'all_ok'], /given twice/], [['--stage', 'dark', '--force'], /unknown argument --force/], [['--stage', 'dark', '--apply=yes'], /takes no value/]]) {
  const r = C.parseArgs(argv); assert.ok(r.error && re.test(r.error), `🔴 RC-ARGS: ${JSON.stringify(argv)} ⇒ ${JSON.stringify(r)}`);
}
ok('arguments: dry run unless --apply; --stage required and known; --canary only with canary_ok, distinct well-formed ids; unknown / repeated arguments refused');

assert.deepStrictEqual(C.report({ ok: true, applied: false, rev: 4, stage: 'canary_ok', canary_count: 2, selector: { enforce_all: false, enforce_rids_count: 1 } }), ['stage canary_ok · canary restaurants 2 · enforce_all false · enforced restaurants 1 · rev 4 (current; nothing written)']);
assert.ok(/\(written\)$/.test(C.report({ ok: true, applied: true, rev: 5, stage: 'all_ok', canary_count: 0, selector: { enforce_all: true, enforce_rids_count: 0 } })[0]));
assert.deepStrictEqual(C.report({ ok: false, error: 'selector_outside_stage', enforce_all: true, outside: ['r_b'] }), ['REFUSED selector_outside_stage — enforcement is on outside the new stage. Clear it first through setDeliveryPinConfig: enforce_all=false; remove from enforce_rids: r_b']);
assert.deepStrictEqual(C.report({ ok: false, error: 'bad_canary', unknown: ['r_zz'] }), ['REFUSED bad_canary — not registered restaurants: r_zz']);
assert.deepStrictEqual(C.report({ ok: false, error: 'unavailable' }), ['REFUSED unavailable']);
ok('report: one line per result — the stage, counts and the rev; a refusal names what to clear first');

// the CLI: the project guard runs FIRST (no --project ⇒ refused before any client), then the arguments
const CLI = path.join(__dirname, 'set-delivery-pin-rollout.js');
const env = { ...process.env }; delete env.GOOGLE_CLOUD_PROJECT; delete env.GCLOUD_PROJECT;
const noProject = spawnSync(process.execPath, [CLI, '--stage', 'dark'], { encoding: 'utf8', env });
assert.ok(noProject.status !== 0 && !/DRY RUN|APPLY/.test(noProject.stdout), `🔴 no --project must refuse before anything runs (${noProject.status} ${noProject.stdout.slice(0, 120)})`);
const inherited = spawnSync(process.execPath, [CLI, '--stage', 'dark'], { encoding: 'utf8', env: { ...env, GOOGLE_CLOUD_PROJECT: 'xpizza-delivery' } });
assert.ok(inherited.status !== 0 && !/DRY RUN|APPLY/.test(inherited.stdout), '🔴 an inherited project (no explicit --project flag) must refuse');
ok('the CLI refuses without an explicit --project, before any client is built');

const src = require('fs').readFileSync(CLI, 'utf8');
assert.ok(src.indexOf('requireProject({ requireFlag: true })') < src.indexOf("require('firebase-admin')") && src.indexOf('parseArgs(process.argv.slice(2))') < src.indexOf("require('firebase-admin')"), '🔴 the guard and the arguments come before firebase-admin');
assert.ok(/setRolloutCore\(\{ db, readRegistry: \(\) => registry\.readNow\(\) \}/.test(src), '🔴 the CLI uses the shared core with a FRESH registry read');
assert.ok(!/\.set\(|\.update\(|\.transaction\(|\.remove\(/.test(src), '🔴 the CLI itself writes nothing: every write is the core\'s one transaction');
ok('the CLI is a thin shell over setRolloutCore (fresh registry read; no write of its own)');
console.log(`set-delivery-pin-rollout: OK (${n})`);
