'use strict';
// delivery-pin-config.test.js — the ONE validator of the delivery PIN setting and the rollout stage rule
// (PLAN-5f-pin-config-validator-rollout r0 §2.1–2.2, r1 §2). PURE.
//   PC-DOMAIN     every boundary of the writers' domain, and the error code each one answers
//   PC-KEYS       unknown keys — `rollout` and `pending_audit` included — are bad_request; an empty rid map is stored as absent
//   PC-EFFECTIVE  the readers, field by field: a bad number ⇒ its default + its warning code, and NEVER changes who is enforced
//   PC-PARITY     for every in-domain config the reader returns the stored numbers (the grid)
//   PC-STAGE      dark / canary_ok / all_ok; an absent or malformed rollout is dark
//   PC-MERGE      the merged node (a partial update keeps the stored selector)
//   PC-VIEW       the wire view: rev, strict selectors, updated_by_name null, pending_audit never shown
//   PC-SUMMARY    the audit summary holds field names and counts only
// Run: node delivery-pin-config.test.js
const assert = require('assert');
const PC = require('./delivery-pin-config');
const DP = require('./delivery-pin');

let n = 0; const fails = [];
function cell(label, fn) { try { fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }

cell('PC-DOMAIN: the threshold, attempts and selector boundaries', (L) => {
  const err = (b) => { const r = PC.parseSettings(b); return r.error || 'ok'; };
  assert.deepStrictEqual([9900, 10000, 10050, 2000000, 2000100, 0, -100, 150000.5, '150000', null, NaN].map((v) => err({ min_food_cents: v })),
    ['bad_threshold', 'ok', 'bad_threshold', 'ok', 'bad_threshold', 'bad_threshold', 'bad_threshold', 'bad_threshold', 'bad_threshold', 'bad_threshold', 'bad_threshold'], `🔴 ${L}: threshold`);
  assert.deepStrictEqual([2, 3, 10, 11, 5.5, '5', null].map((v) => err({ max_attempts: v })), ['bad_attempts', 'ok', 'ok', 'bad_attempts', 'bad_attempts', 'bad_attempts', 'bad_attempts'], `🔴 ${L}: attempts`);
  assert.deepStrictEqual([true, false, 'true', 1, null].map((v) => err({ enforce_all: v })), ['ok', 'ok', 'bad_selector', 'bad_selector', 'bad_selector'], `🔴 ${L}: enforce_all is a strict boolean`);
  assert.deepStrictEqual([{ a: true }, { a: false }, { a: 1 }, { 'a/b': true }, { A: true }, ['a'], 'a', null, {}].map((v) => err({ enforce_rids: v })),
    ['ok', 'bad_selector', 'bad_selector', 'bad_selector', 'bad_selector', 'bad_selector', 'bad_selector', 'bad_selector', 'ok'], `🔴 ${L}: enforce_rids is { rid: true } only`);
  const many = Object.fromEntries(Array.from({ length: PC.MAX_RIDS + 1 }, (_, i) => [`r${i}`, true]));
  assert.strictEqual(err({ enforce_rids: many }), 'bad_selector', `🔴 ${L}: more than ${PC.MAX_RIDS} rids`);
  assert.deepStrictEqual([PC.DEFAULT_MIN_FOOD_CENTS, PC.DEFAULT_MAX_ATTEMPTS, PC.okThreshold(PC.DEFAULT_MIN_FOOD_CENTS), PC.okAttempts(PC.DEFAULT_MAX_ATTEMPTS)], [150000, 5, true, true], `🔴 ${L}: the defaults are inside the domain`);
});

cell('PC-KEYS: unknown and server-held keys are bad_request; an empty rid map is stored as absent; the CAS field', (L) => {
  for (const k of ['rollout', 'pending_audit', 'version', 'updated_by', 'updated_at', 'surprise']) assert.deepStrictEqual(PC.parseSettings({ [k]: 1 }), { error: 'bad_request' }, `🔴 ${L}: ${k}`);
  for (const b of [null, undefined, 'x', 7, []]) assert.deepStrictEqual(PC.parseSettings(b), { error: 'bad_request' }, `🔴 ${L}: ${JSON.stringify(b)}`);
  assert.deepStrictEqual(PC.parseSettings({ enforce_rids: {} }), { ok: true, changes: { enforce_rids: null } }, `🔴 ${L}: empty ⇒ absent`);
  assert.deepStrictEqual(PC.parseSettings({}), { ok: true, changes: {} }, `🔴 ${L}: nothing to set is well-formed`);
  assert.deepStrictEqual(PC.parseRequest({ expected_rev: 2, max_attempts: 4 }), { ok: true, expected: 2, changes: { max_attempts: 4 } }, `🔴 ${L}: the request`);
  for (const e of [undefined, -1, 1.5, '1', null]) assert.deepStrictEqual(PC.parseRequest({ expected_rev: e, max_attempts: 4 }), { error: 'bad_request' }, `🔴 ${L}: expected_rev ${JSON.stringify(e)}`);
  assert.deepStrictEqual(PC.parseRequest({ expected_version: 0 }), { error: 'bad_request' }, `🔴 ${L}: the old CAS field name is not accepted`);
  assert.deepStrictEqual(PC.parseRequest({ expected_rev: 0, rollout: { stage: 'all_ok' } }), { error: 'bad_request' }, `🔴 ${L}: rollout named in a body`);
});

cell('PC-EFFECTIVE: field by field — a bad number falls back alone and never changes who is enforced', (L) => {
  const sel = { enforce_all: true, enforce_rids: { r_a: true } };
  assert.deepStrictEqual(PC.effective(null), { cfg: { min_food_cents: 150000, max_attempts: 5 }, warn: [] }, `🔴 ${L}: absent ⇒ the defaults, no warning`);
  for (const bad of [1, 9900, 10050, 2000100, 'lots', -5, null]) {
    const e = PC.effective({ min_food_cents: bad, max_attempts: 7, ...sel });
    assert.deepStrictEqual([e.cfg.min_food_cents, e.cfg.max_attempts, e.warn, DP.pinEnforced(e.cfg, 'r_a'), DP.pinEnforced(e.cfg, 'r_other')], [150000, 7, ['threshold'], true, true], `🔴 ${L}: threshold ${JSON.stringify(bad)}`);
  }
  for (const bad of [0, 2, 11, 'x', 4.5]) {
    const e = PC.effective({ min_food_cents: 90000, max_attempts: bad, enforce_rids: { r_a: true } });
    assert.deepStrictEqual([e.cfg.min_food_cents, e.cfg.max_attempts, e.warn, DP.pinEnforced(e.cfg, 'r_a'), DP.pinEnforced(e.cfg, 'r_other')], [90000, 5, ['attempts'], true, false], `🔴 ${L}: attempts ${JSON.stringify(bad)}`);
  }
  assert.deepStrictEqual(PC.effective({ min_food_cents: 1, max_attempts: 99 }).warn, ['threshold', 'attempts'], `🔴 ${L}: both`);
  // the selectors exactly as the rules read them: only a strict true enforces, whatever shape is stored
  for (const [raw, rid, want] of [[{ enforce_all: 'true' }, 'r_a', false], [{ enforce_all: 1 }, 'r_a', false], [{ enforce_rids: { r_a: 'true' } }, 'r_a', false], [{ enforce_rids: { r_a: false } }, 'r_a', false],
    [{ enforce_rids: 'r_a' }, 'r_a', false], [{ enforce_rids: { r_a: true } }, 'r_a', true], [{ enforce_all: true, min_food_cents: 'x' }, 'r_a', true]]) {
    assert.strictEqual(DP.pinEnforced(PC.effective(raw).cfg, rid), want, `🔴 ${L}: ${JSON.stringify(raw)}`);
  }
  for (const raw of ['x', 7, true, ['a']]) {
    const e = PC.effective(raw);
    assert.deepStrictEqual([e.cfg, e.warn, DP.pinEnforced(e.cfg, 'r_a')], [{ min_food_cents: 150000, max_attempts: 5 }, ['malformed'], false], `🔴 ${L}: a non-object node ${JSON.stringify(raw)}`);
  }
  const pass = PC.effective({ version: 4, updated_by: 'u', updated_at: 9, rollout: { stage: 'all_ok' }, pending_audit: { 4: { op: 'pin_config_set' } } }).cfg;
  assert.deepStrictEqual([pass.version, pass.updated_by, pass.updated_at, pass.rollout, 'pending_audit' in pass], [4, 'u', 9, { stage: 'all_ok' }, false], `🔴 ${L}: pass-through, pending_audit never read`);
});

cell('PC-PARITY: every in-domain config is read back exactly as stored (grid)', (L) => {
  let k = 0;
  for (const t of [10000, 10100, 150000, 999900, 2000000]) for (const a of [3, 5, 10]) for (const all of [undefined, true, false]) for (const rids of [undefined, { r_a: true }]) {
    const raw = { min_food_cents: t, max_attempts: a, ...(all === undefined ? {} : { enforce_all: all }), ...(rids ? { enforce_rids: rids } : {}) };
    const p = PC.parseSettings(raw); assert.ok(p.ok, `premise: the writer accepts ${JSON.stringify(raw)}`);
    const e = PC.effective(PC.mergeSettings(null, p.changes));
    assert.deepStrictEqual([e.cfg, e.warn], [raw, []], `🔴 ${L}: ${JSON.stringify(raw)}`); k += 1;
  }
  assert.strictEqual(k, 90, 'the grid ran');
});

cell('PC-STAGE: the selector must fit the stage; absent / malformed rollout is dark', (L) => {
  const S = (all, rids) => ({ enforce_all: all, rids });
  const canary = { r_a: true, r_b: true };
  assert.deepStrictEqual([S(false, []), S(false, ['r_a']), S(true, [])].map((s) => PC.stageAllows('dark', s, {})), [true, false, false], `🔴 ${L}: dark`);
  assert.deepStrictEqual([S(false, []), S(false, ['r_a']), S(false, ['r_a', 'r_b']), S(false, ['r_a', 'r_c']), S(true, []), S(true, ['r_a'])].map((s) => PC.stageAllows('canary_ok', s, canary)),
    [true, true, true, false, false, false], `🔴 ${L}: canary_ok — a subset of the canary only, never enforce_all`);
  assert.strictEqual(PC.stageAllows('canary_ok', S(false, ['r_a']), {}), false, `🔴 ${L}: canary_ok with an empty canary allows no restaurant`);
  assert.deepStrictEqual([S(true, []), S(false, ['r_z']), S(true, ['r_z'])].map((s) => PC.stageAllows('all_ok', s, {})), [true, true, true], `🔴 ${L}: all_ok`);
  assert.strictEqual(PC.stageAllows('surprise', S(false, ['r_a']), canary), false, `🔴 ${L}: an unknown stage is dark`);
  for (const node of [null, {}, { rollout: 'all_ok' }, { rollout: { stage: 'ALL_OK' } }, { rollout: { stage: 'all_ok', canary_rids: { r_a: false } } }, { rollout: { stage: 'canary_ok', canary_rids: ['r_a'] } }, { rollout: { canary_rids: { r_a: true } } }]) {
    assert.deepStrictEqual(PC.rolloutOf(node), { stage: 'dark', canary_rids: {} }, `🔴 ${L}: ${JSON.stringify(node)} ⇒ dark`);
  }
  assert.deepStrictEqual(PC.rolloutOf({ rollout: { stage: 'canary_ok', canary_rids: { r_a: true } } }), { stage: 'canary_ok', canary_rids: { r_a: true } }, `🔴 ${L}: a valid rollout`);
  assert.deepStrictEqual(PC.rolloutOf({ rollout: { stage: 'all_ok' } }), { stage: 'all_ok', canary_rids: {} }, `🔴 ${L}: all_ok needs no canary`);
});

cell('PC-MERGE: a partial update keeps the stored selector; null removes; the registry check names the unknown rids', (L) => {
  const cur = { min_food_cents: 90000, enforce_all: true, enforce_rids: { r_a: true }, version: 3, rollout: { stage: 'all_ok' } };
  const m = PC.mergeSettings(cur, { max_attempts: 4 });
  assert.deepStrictEqual([PC.selectorOf(m), m.max_attempts, m.rollout, m.version], [{ enforce_all: true, rids: ['r_a'] }, 4, { stage: 'all_ok' }, 3], `🔴 ${L}: merged`);
  assert.deepStrictEqual(PC.selectorOf(PC.mergeSettings(cur, { enforce_rids: null, enforce_all: false })), { enforce_all: false, rids: [] }, `🔴 ${L}: cleared`);
  assert.deepStrictEqual(cur.enforce_rids, { r_a: true }, `🔴 ${L}: the input node is not mutated`);
  assert.deepStrictEqual([PC.unknownRids(['r_a', 'r_x'], new Set(['r_a'])), PC.unknownRids(['r_a'], ['r_a']), PC.unknownRids(['r_a'], null)], [['r_x'], [], ['r_a']], `🔴 ${L}: unknownRids (no registry ⇒ nothing is known)`);
  assert.deepStrictEqual([{ enforce_all: 'true' }, { enforce_rids: { r_a: false } }, { enforce_rids: 'x' }, { enforce_all: true, enforce_rids: { r_a: true } }, {}].map(PC.selectorWellFormed), [false, false, false, true, true], `🔴 ${L}: a stored malformed selector is never kept by a writer`);
});

cell('PC-VIEW: one node ⇒ the whole wire view', (L) => {
  assert.deepStrictEqual(PC.view(null), { config: { min_food_cents: 150000, max_attempts: 5, enforce_all: false, enforce_rids: {} }, rollout: { stage: 'dark', canary_rids: {} }, rev: 0, updated_at: null, updated_by_name: null }, `🔴 ${L}: absent`);
  const v = PC.view({ min_food_cents: 90000, max_attempts: 4, enforce_all: 'true', enforce_rids: { r_a: true, r_b: false }, rollout: { stage: 'canary_ok', canary_rids: { r_a: true } }, version: 7, updated_by: 'adm_1', updated_at: 99, pending_audit: { 7: {} } });
  assert.deepStrictEqual(v, { config: { min_food_cents: 90000, max_attempts: 4, enforce_all: false, enforce_rids: { r_a: true } }, rollout: { stage: 'canary_ok', canary_rids: { r_a: true } }, rev: 7, updated_at: 99, updated_by_name: null }, `🔴 ${L}: present`);
  assert.ok(!JSON.stringify(v).includes('adm_1') && !JSON.stringify(v).includes('pending_audit'), `🔴 ${L}: no uid, no pending_audit on the wire`);
});

cell('PC-SUMMARY: field names and counts only', (L) => {
  const s = PC.summaryOf({ min_food_cents: 150000 }, { min_food_cents: 90000, enforce_rids: { r_secret_rid: true }, rollout: { stage: 'canary_ok', canary_rids: { r_secret_rid: true } } });
  assert.deepStrictEqual(s, { fields: ['min_food_cents', 'enforce_rids', 'rollout'], enforce_rids_count: 1, canary_count: 1 }, `🔴 ${L}: ${JSON.stringify(s)}`);
  assert.ok(!/r_secret_rid|90000|150000|canary_ok/.test(JSON.stringify(s)), `🔴 ${L}: a value leaked into the summary`);
  assert.deepStrictEqual(PC.summaryOf({ max_attempts: 5 }, { max_attempts: 5 }).fields, [], `🔴 ${L}: nothing changed`);
});

if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
console.log(`delivery-pin-config: OK (${n})`);
