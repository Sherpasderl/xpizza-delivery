'use strict';
// Portal 2a Task 5 — the WEEKEND GATE sourced from the catalog, not a static code Set.
// B5 commit B: the static code Set is DELETED. An unknown policy is never «today's list»: it is the tables' published policy, else a refusal.
// Run: node catalog/menu-gates.test.js
//
// MONEY-ADJACENT: this is a PRE-CHARGE gate. It decides whether an order is accepted at all, so its
// failure modes matter as much as its verdicts. The migration must (a) return the identical verdict
// while store == code, and (b) actually TRACK a store edit — a static set would keep enforcing
// yesterday's menu after a portal change, which is the silent-drift landmine this phase exists to kill.
const assert = require('assert');
const { createGateReader, weekendOnlyKeysFrom } = require('./menu-gates');
const { weekendOnlyViolation } = require('../menu-pricing');
const { codeTables, withWeekend } = require('../test/_code-tables');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { sourceToBuildInputs } = require('./source-store');
const { buildCatalogV2 } = require('./form-menu-source');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
// A hung await inside the async block below would drain the event loop and let node exit 0 with the
// suite half-run — a HANG indistinguishable from a PASS. This pins the finish line to the exit code.
let FINISHED = false;
process.on('exit', (code) => {
  if (code === 0 && !FINISHED) { console.error('menu-gates: FAILED — the suite exited without completing (a hang or an early return)'); process.exitCode = 1; }
});

const MON = Date.UTC(2026, 8, 7, 18, 0, 0);   // a Monday in Honduras (UTC-6)
const SAT = Date.UTC(2026, 8, 12, 18, 0, 0);  // a Saturday
const builtFor = (rid, mutate) => {
  const s = buildSourceFromCode(rid); if (mutate) mutate(s);
  const { priceTable, formData, keyMode } = sourceToBuildInputs(s);
  return buildCatalogV2(rid, { formData, priceTable, keyMode });
};

// B5 commit B: the code holds NO weekend list. What is weekend-only comes from the catalog alone: the gate read's own set, or —
// when that read knows nothing — the policy the pricing tables carry from the version they were built from. Unknown from both ⇒
// a weekday order is refused (retryable), never accepted and never judged by a list in code.
const viol = (items, rid, ms, known, tables) => weekendOnlyViolation(items, rid, ms, known, tables);
const T = (rid) => codeTables(rid);                                   // tables with the pair, NO weekend policy (unknown)
const REFUSED = { refused: 'menu_updating' };
// the expected set, derived independently of the module under test: every dish whose category is a weekend-only category
const expectedWeekend = (built) => built.items.filter((i) => (built.structure.weekend_only_cats || []).includes(i.display.cat)).map((i) => i.key).sort();

// ── (a) THE CATALOG'S OWN SET ──────────────────────────────────────────────────────────────────
{
  const built = builtFor('x_pizza');
  const keys = weekendOnlyKeysFrom('x_pizza', built);
  assert.ok(keys.size > 0 && keys.has('Margherita NY'), 'premise: the seeded catalog restricts something');
  assert.deepStrictEqual([...keys].sort(), expectedWeekend(built), 'the derived set is exactly the dishes of the weekend-only categories');
  ok(`the catalog-derived weekend set is exactly the dishes of its weekend-only categories (${keys.size} items)`);
  for (const it of built.items) {
    const restricted = keys.has(it.key);
    assert.deepStrictEqual(viol([{ name: it.key }], 'x_pizza', MON, keys, T('x_pizza')), { violation: restricted ? it.key : null }, `${it.key} on a weekday`);
    assert.deepStrictEqual(viol([{ name: it.key }], 'x_pizza', SAT, keys, T('x_pizza')), { violation: null }, `${it.key} on a weekend`);
  }
  ok(`every one of the ${built.items.length} dishes: blocked on a weekday exactly when its category is weekend-only; never on a weekend`);
  // la_musa states its policy and lists nothing: a KNOWN «none», not an unknown
  const lm = builtFor('la_musa');
  assert.strictEqual(weekendOnlyKeysFrom('la_musa', lm).size, 0, 'la_musa has no weekend-only categories');
  assert.deepStrictEqual(viol([{ id: 'dimsum_01' }], 'la_musa', MON, weekendOnlyKeysFrom('la_musa', lm), T('la_musa')), { violation: null });
  ok('a restaurant with no weekend-only category: nothing is restricted');
}

// ── (b) A STORE EDIT MUST FLIP ENFORCEMENT — the whole point ───────────────────────────────────
{
  const edited = builtFor('x_pizza', (s) => { s.structure.weekend_only_cats = ['individual']; });
  const keys = weekendOnlyKeysFrom('x_pizza', edited);
  assert.ok(keys.has('Margherita'), 'a store edit makes an individual pizza weekend-only');
  assert.ok(!keys.has('Margherita NY'), 'and releases the NY ones');
  assert.deepStrictEqual(viol([{ name: 'Margherita' }], 'x_pizza', MON, keys, T('x_pizza')), { violation: 'Margherita' }, 'the edit is ENFORCED on a weekday');
  assert.deepStrictEqual(viol([{ name: 'Margherita NY' }], 'x_pizza', MON, keys, T('x_pizza')), { violation: null }, 'and the old restriction is lifted');
  ok('a store edit flips enforcement both ways');
}
{
  const none = weekendOnlyKeysFrom('x_pizza', builtFor('x_pizza', (s) => { s.structure.weekend_only_cats = []; }));
  assert.strictEqual(none.size, 0);
  assert.deepStrictEqual(viol([{ name: 'Margherita NY' }], 'x_pizza', MON, none, T('x_pizza')), { violation: null }, 'clearing the gate releases everything');
  ok('clearing weekend_only_cats releases every item (the gate is data, not code)');
}

// ── (c) THE VERDICT WHEN THE GATE READ KNOWS NOTHING: the tables' own published policy, else refuse ──
{
  const NY = ['Margherita NY'];
  const pol = withWeekend('x_pizza', NY);
  assert.deepStrictEqual(viol([{ name: 'Margherita NY' }], 'x_pizza', MON, null, pol), { violation: 'Margherita NY' }, 'the tables\' policy enforces on a weekday');
  assert.deepStrictEqual(viol([{ name: 'Margherita' }], 'x_pizza', MON, null, pol), { violation: null });
  assert.deepStrictEqual(viol([{ name: 'Margherita NY' }], 'x_pizza', SAT, null, pol), { violation: null });
  assert.deepStrictEqual(viol([{ name: 'Margherita NY' }], 'x_pizza', MON, null, withWeekend('x_pizza', [])), { violation: null }, 'a published «none» is known');
  for (const [label, tables] of [['no policy on the tables', T('x_pizza')], ['no tables', null], ['no tables (undefined)', undefined]]) {
    for (const name of ['Margherita NY', 'Margherita']) assert.deepStrictEqual(viol([{ name }], 'x_pizza', MON, null, tables), REFUSED, `🔴 ${label}: a weekday order is refused, whatever it holds (${name})`);
    assert.deepStrictEqual(viol([{ name: 'Margherita NY' }], 'x_pizza', SAT, null, tables), { violation: null }, `${label}: Fri–Sun nothing is restricted, so it proceeds`);
  }
  // the gate read's own answer wins over the tables' policy (it is the fresher read)
  assert.deepStrictEqual(viol([{ name: 'Margherita NY' }], 'x_pizza', MON, new Set(), pol), { violation: null }, 'a known set from the gate read wins');
  // a malformed «known» is not knowledge: it falls to the tables' policy and, with none, refuses — it never throws
  for (const bad of [Promise.resolve(new Set()), 'Margherita NY', 42, [], {}]) {
    assert.deepStrictEqual(viol([{ name: 'Margherita NY' }], 'x_pizza', MON, bad, pol), { violation: 'Margherita NY' }, `a malformed key set (${typeof bad}) ⇒ the tables' policy`);
    assert.deepStrictEqual(viol([{ name: 'Margherita NY' }], 'x_pizza', MON, bad, T('x_pizza')), REFUSED, `a malformed key set (${typeof bad}) and no policy ⇒ refused, never thrown`);
  }
  assert.deepStrictEqual(viol(null, 'x_pizza', MON, null, null), { violation: null }, 'no items ⇒ nothing to judge');
  // the code holds no list at all
  assert.strictEqual(require('../menu-pricing').X_PIZZA_WEEKEND_ONLY, undefined, '🔴 the in-code weekend list is deleted');
  ok('unknown gate read ⇒ the tables\' published policy; unknown from both ⇒ a weekday order is refused (retryable), a weekend one proceeds; no list in code');
}

// ── THE READER: what a read KNOWS — a Set, or null (unknown). Never a list from code, never a throw ──
(async () => {
  {
    let calls = 0;
    const reader = createGateReader({ getMenu: async () => { calls++; throw new Error('firestore down'); } });
    const keys = await reader.getWeekendOnlyKeys('x_pizza', 'v-1');
    assert.strictEqual(keys, null, 'a read failure knows nothing');
    assert.deepStrictEqual(viol([{ name: 'Margherita NY' }], 'x_pizza', MON, keys, withWeekend('x_pizza', ['Margherita NY'])), { violation: 'Margherita NY' }, 'and the tables\' policy still enforces');
    assert.deepStrictEqual(viol([{ name: 'Margherita' }], 'x_pizza', MON, keys, T('x_pizza')), REFUSED, 'with no policy anywhere the order is refused — the gate never opens');
    ok('fail-safe: a catalog read failure knows nothing (null) — the tables\' policy enforces, else the order is refused');
  }
  {
    let calls = 0;
    const built = builtFor('x_pizza');
    const reader = createGateReader({ getMenu: async () => { calls++; return built; } });
    for (let i = 0; i < 5; i++) await reader.getWeekendOnlyKeys('x_pizza', 'v-7');
    assert.strictEqual(calls, 1, 'five orders on the same version → ONE read (versions are immutable)');
    await reader.getWeekendOnlyKeys('x_pizza', 'v-8');
    assert.strictEqual(calls, 2, 'a new version re-reads');
    ok('version-keyed cache: one read per version, not per order (immutability makes this safe)');
  }
  {
    const reader = createGateReader({ getMenu: () => new Promise(() => {}), deadlineMs: 30 });
    const t0 = Date.now();
    const keys = await reader.getWeekendOnlyKeys('x_pizza', 'v-9');
    assert.ok(Date.now() - t0 < 2000, 'must time out, not hang the order');
    assert.strictEqual(keys, null, 'and know nothing');
    ok('bounded: a hung read times out and knows nothing — a pre-charge gate can never hang an order');
  }
  // ── UNAUTHORED != EMPTY != STATED ──
  {
    const legacy = builtFor('x_pizza');
    delete legacy.structure.weekend_only_cats; delete legacy.structure.weekend_policy;     // a version from before either field existed
    assert.strictEqual(weekendOnlyKeysFrom('x_pizza', legacy).size, 0, 'the pure derivation does yield empty...');
    assert.strictEqual(await createGateReader({ getMenu: async () => legacy }).getWeekendOnlyKeys('x_pizza', 'v-legacy'), null,
      '🔴 GATES-POLICY-UNSTATED: ...but the READER treats an ABSENT field with no statement as unknown, never as an open gate');
    const cleared = builtFor('x_pizza', (st) => { st.structure.weekend_only_cats = []; });
    assert.strictEqual((await createGateReader({ getMenu: async () => cleared }).getWeekendOnlyKeys('x_pizza', 'v-c')).size, 0,
      'an EXPLICIT empty array is authored intent and does release everything');
    const stated = builtFor('x_pizza'); delete stated.structure.weekend_only_cats;          // the statement, and no list
    assert.strictEqual(require('./weekend-policy').isStatement(stated.structure.weekend_policy), true, 'premise: the seeded source states its policy');
    const st = await createGateReader({ getMenu: async () => stated }).getWeekendOnlyKeys('x_pizza', 'v-s');
    assert.ok(st instanceof Set && st.size === 0, 'a STATED policy with no list is a known «none»');
    ok('absent field + no statement ⇒ unknown (null); an explicit [] ⇒ none; a statement with no list ⇒ none');
  }

  // ── The PRODUCTION entry point: it resolves the active version itself and never throws ────────
  {
    let pointerCalls = 0, menuCalls = 0;
    const built = builtFor('x_pizza');
    const reader = createGateReader({
      getVersionId: async () => { pointerCalls++; return 'v-42'; },
      getMenu: async () => { menuCalls++; return built; },
    });
    const keys = await reader.weekendOnlyKeysFor('x_pizza');
    assert.deepStrictEqual([...keys].sort(), expectedWeekend(built), 'the catalog\'s set through the prod path');
    const ig = await reader.intakeGatesFor('x_pizza');
    assert.ok(ig.weekend instanceof Set, '🔴 GATES-POLICY-KNOWN: the intake gates carry the set the healthy read knows');
    assert.deepStrictEqual([...ig.weekend].sort(), expectedWeekend(built), '🔴 GATES-POLICY-KNOWN: and it is the catalog\'s set');
    for (let i = 0; i < 4; i++) await reader.weekendOnlyKeysFor('x_pizza');
    assert.strictEqual(pointerCalls, 1, 'the pointer is TTL-cached — 5 orders, 1 pointer read');
    assert.strictEqual(menuCalls, 1, 'and 1 structure read');
    ok('production path resolves active_version itself: 5 orders → 1 pointer read + 1 structure read');
  }
  {
    // Every prod failure mode knows nothing. NONE may throw — a throw here escapes the handler as a 500 on the order path.
    let flatReads = 0;
    const cases = [
      ['pointer read throws', { getVersionId: async () => { throw new Error('pointer down'); }, getMenu: async () => builtFor('x_pizza') }],
      ['pointer hangs',       { getVersionId: () => new Promise(() => {}), getMenu: async () => builtFor('x_pizza'), deadlineMs: 30 }],
      ['flat layout (null)',  { getVersionId: async () => null, getMenu: async () => { flatReads++; throw new Error('should not be read'); } }],
      ['structure read fails',{ getVersionId: async () => 'v-1', getMenu: async () => { throw new Error('structure down'); } }],
      ['no pointer wired',    { getMenu: async () => builtFor('x_pizza') }],
    ];
    const silence = console.warn; console.warn = () => {};
    try {
      for (const [label, opts] of cases) {
        const keys = await createGateReader(opts).weekendOnlyKeysFor('x_pizza');
        assert.strictEqual(keys, null, `${label} → unknown`);
        assert.deepStrictEqual(viol([{ name: 'Margherita NY' }], 'x_pizza', MON, keys, withWeekend('x_pizza', ['Margherita NY'])), { violation: 'Margherita NY' }, `${label} → the tables' policy still enforces`);
        assert.deepStrictEqual(viol([{ name: 'Margherita NY' }], 'x_pizza', MON, keys, T('x_pizza')), REFUSED, `${label} → with no policy, refused`);
      }
    } finally { console.warn = silence; }
    assert.strictEqual(flatReads, 0, 'a flat (un-migrated) restaurant must short-circuit, not pay for a doomed structure read on every order');
    ok(`every production failure mode (${cases.length}) knows nothing without throwing — enforcement comes from the tables' policy, else a refusal`);
  }

  // GATE INDEPENDENCE.
  {
    const laMusa = builtFor('la_musa');
    assert.strictEqual(Array.isArray(laMusa.structure.weekend_only_cats), false, 'premise: la_musa lists no weekend category');
    const r = createGateReader({ getVersionId: async () => 'v1', getMenu: async () => laMusa });
    const gates = await r.gatesFor('la_musa', 'v1');
    assert.ok(gates.weekend instanceof Set && gates.weekend.size === 0, 'the weekend gate is answered on its own: the stated policy with no list = none');
    assert.notStrictEqual(gates.redeem, null, 'and the REDEMPTION gate must still be answered — one gate must not disable the others');
    const noRedeem = builtFor('x_pizza'); delete noRedeem.structure.redeem_eligible_cats; delete noRedeem.structure.redeem_eligible_items;
    const g2 = await createGateReader({ getVersionId: async () => 'v2', getMenu: async () => noRedeem }).gatesFor('x_pizza', 'v2');
    assert.strictEqual(g2.redeem, null, 'redemption unauthored → null');
    assert.deepStrictEqual([...g2.weekend].sort(), expectedWeekend(noRedeem), 'while the weekend gate is still answered from the catalog');
    assert.strictEqual(gates.pickup, null, 'la_musa authors no pickup gate → null, not an empty set');
    assert.deepStrictEqual([...g2.pickup].sort(), [...weekendOnlyKeysFrom('x_pizza', noRedeem)].sort(), 'x_pizza authors pickup_only_cats (same cats as weekend today) → derived');
    ok('the gates are INDEPENDENT: an unauthored gate is unknown alone and never disables the others');
  }

  {
    // 1D add-product A §0b.1 — intakeGatesFor: the weekend answer IS weekendOnlyKeysFor's, path for path; `known` is the
    // snapshot's dish keys (or every code-known dish in fallback); absentFromMenu keys by the pricing key.
    const MG = require('./menu-gates');
    const built = { items: [{ key: 'Margherita NY', display: { cat: 'ny' } }, { key: 'Portal New', display: { cat: 'ny' } }, { key: 'Pepperoni', display: { cat: 'individual' } }],
      structure: { weekend_only_cats: ['ny'], pickup_only_cats: ['ny'] } };
    const paths = {
      'no pointer probe': { getMenu: async () => built },
      'pointer throws': { getMenu: async () => built, getVersionId: async () => { throw new Error('x'); } },
      'no version (flat)': { getMenu: async () => built, getVersionId: async () => null },
      'read fails': { getMenu: async () => { throw new Error('down'); }, getVersionId: async () => 'v1' },
      'unauthored weekend': { getMenu: async () => ({ items: built.items, structure: {} }), getVersionId: async () => 'v1' },
      authored: { getMenu: async () => built, getVersionId: async () => 'v1' },
    };
    const codeKnown = new Set(Object.keys(require('../menu-pricing').MENU_BY_RESTAURANT.x_pizza));
    const sorted = (s) => (s instanceof Set ? [...s].sort() : s);
    const silence = console.warn; console.warn = () => {};
    try {
      for (const [name, deps] of Object.entries(paths)) {
        const ig = await MG.createGateReader(deps).intakeGatesFor('x_pizza');
        assert.ok(ig.known instanceof Set, `${name}: a membership SET is always returned (never null)`);
        const wk = await MG.createGateReader(deps).weekendOnlyKeysFor('x_pizza');
        assert.deepStrictEqual(sorted(ig.weekend), sorted(wk), `${name}: the weekend answer is weekendOnlyKeysFor's`);
        if (name === 'authored') assert.deepStrictEqual(sorted(ig.weekend), ['Margherita NY', 'Portal New'], 'authored: the catalog\'s set');
        else assert.strictEqual(ig.weekend, null, `${name}: the weekend answer is unknown (null), never a list from code`);
        if (name === 'authored' || name === 'unauthored weekend') assert.deepStrictEqual([...ig.known].sort(), ['Margherita NY', 'Pepperoni', 'Portal New'], `${name}: known = the snapshot's keys`);
        else assert.deepStrictEqual([...ig.known].sort(), [...codeKnown].sort(), `${name}: known = every code-known dish (fallback)`);
      }
    } finally { console.warn = silence; }
    assert.deepStrictEqual([...MG.staticKnownFallback('r3_synthetic')], [], 'a brand with no code table knows nothing in fallback');
    const known = new Set(['Margherita NY']);
    assert.deepStrictEqual(MG.absentFromMenu([{ name: 'Margherita NY' }, { name: 'Portal New' }, { name: 'Portal New' }], 'x_pizza', known, 'name'), ['Portal New'], 'deduplicated, by the pricing key (name mode)');
    assert.deepStrictEqual(MG.absentFromMenu([{ id: 'dimsum_01', name: 'x' }], 'la_musa', new Set(['dimsum_01']), 'id'), [], 'id mode keys by id');
    assert.deepStrictEqual(MG.absentFromMenu([{ name: 'A' }], 'x_pizza', null, 'name'), ['A'], 'no membership → everything is unknown (fail closed)');
    assert.strictEqual(MG.MENU_UPDATING.retryable, true); assert.strictEqual(MG.MENU_UPDATING.error, 'menu_updating');
    ok('add-product A: intakeGatesFor\'s weekend answer equals weekendOnlyKeysFor\'s on every path; known = snapshot keys or code keys in fallback (none for a code-less brand); absentFromMenu keys by the pricing key and fails closed');
  }

  FINISHED = true;
  console.log(`menu-gates: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
