// build-code.pin.test.js — PLAN-driver-min-version-gate (advisor ruling 12-13): BUILD_CODE (index.html) is the integer the server floor
// compares, so it MUST move whenever SYSTEM_VERSION moves, or the floor means nothing. The {version → code} table below is the pin:
//   PIN-1  SYSTEM_VERSION has an entry, and BUILD_CODE equals it (a version bump without a table row / code bump is RED);
//   PIN-2  the table's codes are positive integers, strictly increasing in release order (a reused / lowered code is RED);
//   PIN-3  the host wiring: build-sync is driven from each trigger exactly once (record, tasks, three accepts, foreground, the SW
//          controller change, the floor subscription) and the worker URL carries BUILD_CODE.
// To release: bump SYSTEM_VERSION, append its row with the next code, set BUILD_CODE to it. Run: node build-code.pin.test.js
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const TABLE = [
  ['2.6.1', 1],   // the first build that reports (PLAN-driver-min-version-gate A+C)
  ['2.7.0', 2],   // asm20 composition: 2f's 2.7.0 (whole-content money lock) + the min-version gate
];
const __dir = dirname(fileURLToPath(import.meta.url));
const HTML = readFileSync(join(__dir, 'index.html'), 'utf8');
let n = 0; const ok = (l) => console.log(`  ok ${++n} ${l}`);
const one = (re, label) => { const m = [...HTML.matchAll(re)]; assert.equal(m.length, 1, `${label}: exactly one (found ${m.length})`); return m[0]; };

const version = one(/^const SYSTEM_VERSION = '([^']+)';$/gm, 'SYSTEM_VERSION')[1];
const code = Number(one(/^const BUILD_CODE = (\d+);$/gm, 'BUILD_CODE')[1]);
const row = TABLE.find(([v]) => v === version);
assert.ok(row, `🔴 PIN-1: SYSTEM_VERSION ${version} has no {version → code} row — bump BUILD_CODE and add the row`);
assert.equal(code, row[1], `🔴 PIN-1: BUILD_CODE ${code} ≠ the pinned code ${row[1]} for ${version}`);
ok(`PIN-1: SYSTEM_VERSION ${version} ↔ BUILD_CODE ${code}`);

TABLE.forEach(([, c], i) => {
  assert.ok(Number.isSafeInteger(c) && c > 0, `🔴 PIN-2: code ${c} is a positive integer`);
  if (i) assert.ok(c > TABLE[i - 1][1], `🔴 PIN-2: code ${c} must exceed the previous release's ${TABLE[i - 1][1]}`);
});
assert.equal(new Set(TABLE.map(([v]) => v)).size, TABLE.length, 'one row per version');
ok('PIN-2: the codes are positive integers, strictly increasing');

for (const [re, label] of [
  [/if \(buildSync\) buildSync\.onDriver\(driverState\);/g, 'onDriver'],
  [/if \(buildSync\) buildSync\.onTasks\(allTasks\);/g, 'onTasks'],
  [/visibilityState === 'visible' && buildSync\) buildSync\.onForeground\(\)/g, 'onForeground'],
  [/buildSync\.onFloor\(v\)/g, 'onFloor'],
  [/navigator\.serviceWorker\.addEventListener\('controllerchange'/g, 'controllerchange'],
  [/navigator\.serviceWorker\.register\(`sw\.js\?b=\$\{BUILD_CODE\}`\)/g, 'the worker URL carries BUILD_CODE'],
  [/^  startBuildSync\(\); /gm, 'startBuildSync in subscribeToFirebase'],
  [/report: \(shiftId\) => reportDriverBuild\(fb, db, uid, shiftId, BUILD_CODE\)/g, 'the report carries BUILD_CODE'],
]) one(re, `🔴 PIN-3: ${label}`);
assert.equal([...HTML.matchAll(/if \(buildSync\) buildSync\.onAccept\(\);/g)].length, 3, '🔴 PIN-3: all three accept paths re-report');
ok('PIN-3: build-sync is driven from every trigger exactly once (three accepts); the worker URL and the report carry BUILD_CODE');

console.log(`build-code.pin: OK (${n})`);
