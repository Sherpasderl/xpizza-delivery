'use strict';
// B12 (PLAN-5f-B12-deformed-builder r1 §3, r4 §1) — THE FOUNDERS' BYTES DID NOT MOVE.
// tools/b12-baseline-golden/ holds, for each form-seeded restaurant and each switch state, every output of the real build /
// publish / serve / edit sequence as its exact serialized text, captured ONCE at the B12 base commit. This guard
//   1. refuses any change to those files (their sha256 list, and the list's own sha256 pinned here);
//   2. runs the SAME capture against THIS tree and compares by string equality, output by output — so property order,
//      absent-vs-false and number formatting all count;
//   3. runs it twice, so a capture that was not deterministic could not pass by luck.
// The suites that compare two paths of one implementation cannot see a change made inside the shared builder; this can.
// Run: node tools/b12-baseline.guard.test.js
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { captureAll, SWITCHES } = require('../test/_b12-baseline-capture');

const DIR = path.join(__dirname, 'b12-baseline-golden');
const SUMS_SHA256 = '7b0a0807c5967404c465bea4efdef194ebfc8f88af98f9e14d459447892f8d79';
const BASE_COMMIT = 'c3d3d28331802649ca55397c5e0199475b76038c';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

const parse = (text) => { const L = text.split('\n'); const out = new Map(); for (let i = 0; i + 1 < L.length; i += 2) out.set(JSON.parse(L[i]), L[i + 1]); return out; };

{
  const sums = fs.readFileSync(path.join(DIR, 'SHA256SUMS'), 'utf8');
  assert.strictEqual(sha(sums), SUMS_SHA256, '🔴 the baseline\'s checksum list changed — the baseline is immutable');
  const listed = sums.trim().split('\n').map((l) => l.split('  '));
  const onDisk = fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).sort();
  assert.deepStrictEqual(listed.map(([, f]) => f), onDisk, '🔴 the baseline holds exactly the listed files');
  assert.strictEqual(onDisk.length, 2 * SWITCHES.length, 'premise — two restaurants × every switch state');
  for (const [sum, f] of listed) assert.strictEqual(sha(fs.readFileSync(path.join(DIR, f), 'utf8')), sum, `🔴 baseline file ${f} changed — the baseline is immutable`);
  assert.ok(fs.readFileSync(path.join(DIR, 'SOURCE'), 'utf8').includes(BASE_COMMIT) && fs.readFileSync(path.join(DIR, 'SOURCE'), 'utf8').includes(SUMS_SHA256), '🔴 the baseline states the commit it was captured from and its checksum');
  ok(`the baseline is intact: ${onDisk.length} files, captured at ${BASE_COMMIT.slice(0, 9)}`);
}
{
  const here = path.join(__dirname, '..');
  const a = captureAll(here); const b = captureAll(here);
  assert.deepStrictEqual(Object.keys(a).sort(), Object.keys(b).sort());
  for (const f of Object.keys(a)) assert.strictEqual(a[f], b[f], `🔴 the capture is not deterministic (${f})`);
  ok('the capture is deterministic (two runs, identical bytes)');
  let outputs = 0; let renameStates = 0;
  for (const f of Object.keys(a).sort()) {
    const base = fs.readFileSync(path.join(DIR, f), 'utf8');
    if (a[f] !== base) {
      const want = parse(base); const got = parse(a[f]);
      assert.deepStrictEqual([...got.keys()], [...want.keys()], `🔴 ${f}: the set of outputs differs from the baseline`);
      for (const [k, v] of want) {
        if (got.get(k) === v) continue;
        let i = 0; while (i < v.length && v[i] === got.get(k)[i]) i += 1;
        assert.fail(`🔴 ${f} » ${k}: differs from the baseline at character ${i}\n  baseline: …${v.slice(Math.max(0, i - 60), i + 80)}\n  this tree: …${got.get(k).slice(Math.max(0, i - 60), i + 80)}`);
      }
    }
    assert.strictEqual(a[f], base, `🔴 ${f}: differs from the baseline`);
    outputs += parse(base).size;
  }
  assert.ok(outputs > 400, `premise — the comparison covered the outputs (${outputs})`);
  // the capture reached the real successes it is there for (not a wall of refusals)
  for (const f of Object.keys(a)) {
    const o = parse(a[f]);
    for (const step of ['1-price', '2-add', '3-move', '5-remove']) for (const part of ['save', 'publish']) assert.strictEqual(JSON.parse(o.get(`${step}.${part}`)).status, 200, `premise — ${f} » ${step}.${part} succeeded`);
    assert.strictEqual(JSON.parse(o.get('4-remove-undeclared.save')).status, 400, `premise — ${f}: the undeclared removal is refused`);
    // Codex #860: the frozen-extra case. In the state that renames an extra, the rename and the later edit both go through, and the
    // server's record of the kept key (frozen_extra_keys) is in the store after each — so a build that drops it cannot match these bytes.
    const renames = (SWITCHES.find(([name]) => f.endsWith(`.${name}.json`)) || [])[2];
    if (renames && renames.renameExtra) {
      for (const step of ['6-extra-rename', '7-price-after-rename']) {
        for (const part of ['save', 'publish']) assert.strictEqual(JSON.parse(o.get(`${step}.${part}`)).status, 200, `premise — ${f} » ${step}.${part} succeeded`);
        assert.ok(/"frozen_extra_keys":\{"[^"]+":\{/.test(o.get(`${step}.store`)), `🔴 B12-BASELINE-FROZEN-EXTRA: ${f} » ${step}: the renamed extra's kept key is recorded in the stored catalog`);
      }
      renameStates += 1;
    } else assert.ok(!o.has('6-extra-rename.save'), `premise — ${f}: only the rename state renames`);
    for (const k of o.keys()) if (/served-menu|form-bundle|pricing-tables|priced-order|version-menu/.test(k)) assert.ok(!/^\{"threw"/.test(o.get(k)), `premise — ${f} » ${k} was produced, not thrown`);
  }
  assert.strictEqual(renameStates, 2, 'premise — the frozen-extra case ran for both restaurants');
  ok(`both restaurants, ${SWITCHES.length} switch states (one renames an extra: frozen_extra_keys), ${outputs} outputs: byte-identical to the baseline`);
}
console.log(`\nb12-baseline.guard: OK (${n})`);
