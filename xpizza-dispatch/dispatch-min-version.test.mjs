// dispatch-min-version.test.mjs — PLAN-driver-min-version-gate r2 B (manual Dispatch EXEMPT, owner rule 38): Central shows a visible
// «app desactualizada» warning on any on-shift driver the server gate would skip, so the owner hand-assigns knowingly.
//   CM-PARITY  outdatedApp() agrees with the SERVER gate's buildOk (xpizza-functions/driver-build-gate.js) over the whole matrix
//              (one rule, two runtimes — a drifted copy is RED);
//   CM-OFF     floor absent / malformed ⇒ never flagged (Central never cries wolf; the server's keyed alert covers a bad floor);
//   CM-SHIFT   off-shift drivers are never flagged (nothing to place);
//   CM-ALERT   the keyed driver_min_version_invalid alert gets a titled card (invalid vs unavailable).
// Run: node dispatch-min-version.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { outdatedApp, OUTDATED_LABEL, minVersionAlertContent } from './dispatch-min-version.js';

const require = createRequire(import.meta.url);
const BG = require('../xpizza-functions/driver-build-gate.js');
let n = 0; const ok = (l) => console.log(`  ok ${++n} ${l}`);

const recs = [null, { build_code: 4, shift_id: 's1' }, { build_code: 5, shift_id: 's1' }, { build_code: 6, shift_id: 's1' }, { build_code: 9, shift_id: 's0' }, { build_code: '9', shift_id: 's1' }];
const drivers = [{ active: true, status: 'available', current_shift_id: 's1' }, { active: true, status: 'assigned', current_shift_id: 's1' }];
for (const rec of recs) for (const d of drivers) {
  assert.equal(outdatedApp(5, rec, d), !BG.buildOk(5, rec, d.current_shift_id), `🔴 CM-PARITY: ${JSON.stringify(rec)} disagrees with the server gate`);
}
ok('CM-PARITY: «app desactualizada» ⇔ the server gate would skip the driver (whole matrix)');

for (const f of [null, undefined, 0, -1, 2.5, '5', true]) assert.equal(outdatedApp(f, null, drivers[0]), false, `🔴 CM-OFF: floor ${JSON.stringify(f)} never flags`);
ok('CM-OFF: an absent or malformed floor never flags anyone');

for (const d of [{ active: false, status: 'off_shift', current_shift_id: null }, { active: true, status: 'available', current_shift_id: null }, null]) {
  assert.equal(outdatedApp(5, null, d), false, `🔴 CM-SHIFT: ${JSON.stringify(d)} (no live shift) is never flagged`);
}
assert.equal(OUTDATED_LABEL, 'app desactualizada');
ok('CM-SHIFT: a driver without a live shift is never flagged; the label is «app desactualizada»');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const inv = minVersionAlertContent({ type: 'driver_min_version_invalid', reason: 'invalid' }, esc);
assert.equal(inv.title, 'Versión mínima de la app inválida');
assert.match(inv.detail, /asignación automática detenida/);
const una = minVersionAlertContent({ type: 'driver_min_version_invalid', reason: 'unavailable' }, esc);
assert.match(una.detail, /no se pudo leer/i);
assert.equal(minVersionAlertContent({ type: 'driver_min_version_invalid', reason: '<x>' }, esc).detail, inv.detail, 'an unknown reason reads as invalid (never rendered raw)');
ok('CM-ALERT: the keyed alert has a titled card; an unknown reason never renders raw');

// ── CM-HOST: the REAL Central render paths (lifted from index.html): the picker row and the roster meta line ──
{
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const escapeHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[c]));
  const span = html.slice(html.indexOf('let knumSeq = 0;'), html.indexOf("}).join('');", html.indexOf('let knumSeq = 0;')) + "}).join('');".length);
  const rows = (floor, builds, drivers) => {
    let captured = ''; const sink = {}; Object.defineProperty(sink, 'innerHTML', { set(v) { captured = v; } });
    new Function('$', 'drivers', 'ordersByDriver', 'hasPushReachability', 'formatDistance', 'getDotClass', 'escapeHtml', 'outdatedApp', 'OUTDATED_LABEL', 'minVersionFloor', 'driverBuilds', span)(
      () => sink, drivers, {}, () => true, () => '1 km', () => '', escapeHtml, outdatedApp, OUTDATED_LABEL, floor, builds);
    return Object.fromEntries([...captured.matchAll(/<button type="button"[\s\S]*?<\/button>/g)].map((m) => [(m[0].match(/data-driver-uid="([^"]*)"/) || [])[1], m[0]]));
  };
  const drv = (uid, shift) => ({ uid, driver: { status: 'available', name: uid, active: true, current_shift_id: shift }, distBase: 1, distCust: 1, stale: false });
  const r = rows(5, { dOk: { build_code: 5, shift_id: 's1' }, dOld: { build_code: 4, shift_id: 's1' } }, [drv('dOk', 's1'), drv('dOld', 's1'), drv('dNone', 's1')]);
  assert.match(r.dOld, /<span class="confirm-reason">app desactualizada<\/span>/, '🔴 CM-HOST: the picker flags a below-floor driver');
  assert.match(r.dNone, /app desactualizada/, '🔴 CM-HOST: the picker flags an unreported on-shift driver');
  assert.doesNotMatch(r.dOk, /app desactualizada/, 'an at-floor current-shift driver is not flagged');
  assert.doesNotMatch(r.dOld, /disabled/, '🔴 CM-HOST: the flagged row stays assignable (manual placement is EXEMPT)');
  assert.match(r.dOld, /aria-label="[^"]*app desactualizada"/, 'the screen-reader summary names it');
  const off = rows(null, {}, [drv('dNone', 's1')]);
  assert.doesNotMatch(off.dNone, /app desactualizada/, '🔴 CM-HOST: no floor ⇒ no badge');
  const block = html.slice(html.indexOf('let metaText;'), html.indexOf('// min-version gate: the automatic routes skip this driver'));
  const meta = (floor, builds, d) => new Function('d', 'uid', 'gpsDark', 'hasPushReachability', 'hasOrders', 'ordersForDriver', 'pausaLabel', 'statusLabel', 'outdatedApp', 'OUTDATED_LABEL', 'minVersionFloor', 'driverBuilds',
    `${block}; return metaText;`)(d, 'dOld', false, () => true, false, { length: 0 }, () => 'En pausa', 'STATUS', outdatedApp, OUTDATED_LABEL, floor, builds);
  const d = { active: true, status: 'available', current_shift_id: 's1' };
  assert.equal(meta(5, { dOld: { build_code: 4, shift_id: 's1' } }, d), 'Libre · app desactualizada', '🔴 CM-HOST: the roster meta line appends the warning');
  assert.equal(meta(null, {}, d), 'Libre', 'no floor ⇒ the meta line is unchanged');
}
ok('CM-HOST: the real picker row and roster meta line show «app desactualizada» for skipped drivers; the row stays assignable; no floor ⇒ unchanged');

console.log(`dispatch-min-version: OK (${n})`);
