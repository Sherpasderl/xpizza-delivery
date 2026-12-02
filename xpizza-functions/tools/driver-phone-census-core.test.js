'use strict';
// V-7 driver phone census — tools/driver-phone-census-core.js: counts per contact source, by the SAME source rule and the SAME
// normalizer the customer read uses; no phone, digits, name or uid in the output. Run: node tools/driver-phone-census-core.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const C = require('./driver-phone-census-core');
const { contactSource } = require('../driver-contact');
const { toE164 } = require('../phone/e164');

// the failing cell's id first (the planted-bug runner reads it)
process.on('uncaughtException', (e) => { const m = /(DPC-[A-Z0-9-]+)/.exec(String((e && e.message) || '')); if (m) console.error(`✗ ${m[1]}`); console.error(e); process.exit(1); });
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const active = (phone) => ({ onboarding_state: 'active', phone: '+50411110000', profile: { name: 'Zulma Perfil', phone } });

// ── 1. aggregate: source by the read's own rule; normalize by the read's own normalizer ──
const accounts = {
  drvA: active('+504 9999-1234'),                         // profile, normalizes
  drvB: active('9999-1234'),                              // profile, bare 8 → no contact
  drvC: { onboarding_state: 'profile_submitted', profile: { name: 'Zulma Pendiente', phone: '+50499990001' } },   // not approved → the legacy record decides
  drvD: active('504 9999 0002'),                          // profile, country digits without «+» → no contact
  drvE: { onboarding_state: 'pending', phone: '+50499990003' },   // invitation phone only: never a source
  drvF: active(''),                                       // an empty profile phone → the legacy record
};
const drivers = {
  drvB: { name: 'Zulma Legado', phone: '+50488880000' },  // ignored: the profile is the source (no fallback)
  drvC: { name: 'Zulma Legado', phone: '0050488880001' }, // legacy, «00» → normalizes
  drvF: { name: 'Zulma Legado', phone: 'llamar a Central' },   // legacy, not a number
  drvG: { name: 'Zulma Legado', phone: '88880002' },      // legacy only, bare 8
  drvH: { name: 'Zulma Legado' },                         // no phone anywhere
  drvI: 'not-an-object',
};
const r = C.aggregate({ accounts, drivers });
assert.deepStrictEqual(r, {
  drivers_total: 9, no_phone: 3,
  by_source: {
    profile: { with_phone: 3, normalize: 1, dont: 2, classes: { 'accept:qualified:504': 1, 'accept:bare8': 1, 'reject:cc_digits_no_plus': 1 } },
    legacy: { with_phone: 3, normalize: 1, dont: 2, classes: { 'accept:prefix00:504': 1, 'reject:bare_other': 1, 'accept:bare8': 1 } },
  },
  totals: { with_phone: 6, normalize: 2, dont: 4 },
}, 'DPC-AGGREGATE');
ok('aggregate: the union of both nodes; profile only when approved; no fallback to the legacy phone; the invitation phone is never a source');

// ── 2. the census agrees with the read, uid by uid ──
for (const uid of new Set([...Object.keys(accounts), ...Object.keys(drivers)])) {
  const one = C.aggregate({ accounts: { [uid]: accounts[uid] }, drivers: { [uid]: drivers[uid] } });
  const c = contactSource(accounts[uid] && typeof accounts[uid] === 'object' ? accounts[uid] : null, drivers[uid] && typeof drivers[uid] === 'object' ? drivers[uid] : null);
  assert.deepStrictEqual([one.totals.normalize, one.totals.with_phone], [toE164(c.phone) ? 1 : 0, c.source ? 1 : 0], `DPC-SAME-AS-READ ${uid}`);
}
ok('each driver counts as «normalize» exactly when the customer read would serve a phone for it');

// ── 3. counts only ──
const out = JSON.stringify(r);
for (const leak of ['9999', '8888', '1111', 'Zulma', 'drvA', 'drvB', 'drvG', 'Central', '+']) assert.ok(!out.includes(leak), `DPC-NO-LEAK ${leak}`);
for (const empty of [{}, { accounts: null, drivers: null }, { accounts: [], drivers: 'x' }]) assert.deepStrictEqual(C.aggregate(empty).drivers_total, 0, 'DPC-EMPTY');
ok('the output carries no phone, digits, name or uid; absent / malformed nodes count zero');

// ── 4. strict args; the CLI is read-only and pins the project before any client ──
assert.deepStrictEqual([C.parseArgs([]), C.parseArgs(['--project', 'tb-proj']), C.parseArgs(['--project=tb-proj'])], [{ ok: true }, { ok: true }, { ok: true }], 'DPC-ARGS');
for (const bad of [['--apply'], ['--write'], ['--days', '7'], ['x']]) assert.strictEqual(C.parseArgs(bad).ok, false, `DPC-ARGS-REFUSED ${bad}`);
const cli = fs.readFileSync(path.join(__dirname, 'driver-phone-census.js'), 'utf8');
// a refusal never repeats what was typed: an operator who pastes a phone where an argument goes must not see it printed back (rule 20).
// The REAL CLI, run as the owner runs it; every one of these refuses before any client exists (exit 2), so nothing is read.
{
  const { spawnSync } = require('child_process');
  const PROJECT = require('./require-project').expectedProject();
  const PHONE = '+50499991234';
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, GOOGLE_APPLICATION_CREDENTIALS: path.join(__dirname, 'no-such-credentials.json') };
  for (const argv of [['--project', PROJECT, PHONE], [PHONE], ['--project', PHONE], [`--project=${PHONE}`], ['--project', PROJECT, '--project', PHONE], ['--project', PROJECT, `--phone=${PHONE}`]]) {
    const r = spawnSync(process.execPath, [path.join(__dirname, 'driver-phone-census.js'), ...argv], { env, encoding: 'utf8', timeout: 60000 });
    const said = `${r.stdout}${r.stderr}`;
    assert.strictEqual(r.status, 2, `DPC-REFUSAL-NO-ECHO: ${argv.length} args must be refused with exit 2 (got ${r.status})`);
    assert.ok(/REFUSED/.test(said), 'DPC-REFUSAL-NO-ECHO: the refusal says so');
    if (C.parseArgs(argv).ok) assert.ok(/project_guard_refused/.test(said), 'DPC-REFUSAL-MARKER: a project refusal carries the shared project_guard_refused marker');
    for (const leak of [PHONE, '99991234', '9999']) assert.ok(!said.includes(leak), 'DPC-REFUSAL-NO-ECHO: the refusal repeats the typed argument');
  }
  assert.strictEqual([['--project', PHONE], [`--project=${PHONE}`], ['--project', PROJECT, '--project', PHONE]].filter((a) => C.parseArgs(a).ok).length, 3, 'DPC-REFUSAL-MARKER: non-vacuity — three of the runs above are refused by the project guard');
  for (const bad of [[PHONE], ['--x', PHONE], [`--phone=${PHONE}`]]) assert.ok(!JSON.stringify(C.parseArgs(bad)).includes('9999'), 'DPC-REFUSAL-NO-ECHO: parseArgs carries the argument');
  ok('a refused run (stray argument, wrong or repeated project) exits 2 and prints nothing that was typed');
}
assert.ok(cli.indexOf('requireProject({ requireFlag: true })') > 0 && cli.indexOf('requireProject({ requireFlag: true })') < cli.indexOf('initializeApp'), 'DPC-PROJECT-FIRST');
assert.deepStrictEqual(cli.match(/\.(set|update|remove|push|transaction)\(/g), null, 'DPC-READ-ONLY: no write call in the CLI');
assert.deepStrictEqual((cli.match(/\.ref\('([^']+)'\)/g) || []).sort(), [".ref('driver_accounts')", ".ref('drivers')"], 'DPC-TWO-READS');
ok('args: only --project; the CLI states the project before any client, reads two nodes and has no write call');

console.log(`driver-phone-census-core: OK (${n})`);
