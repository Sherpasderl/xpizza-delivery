'use strict';
// B5 (PLAN r1 §7, r5 §1 / §3) — the REAL editCatalog handler: extras_model and the weekend-policy statement are SERVER-OWNED
// on every draft save, exactly as key_mode is. A draft loaded BEFORE the migration populated them saves with the stored
// values restored (the founders' real case); a draft that changes, adds or removes either is refused and writes nothing; and
// a restaurant that has neither saves byte-for-byte as today.
// The Firestore stub below is the S1a handler test's, verbatim (catalog/frozen-keys-handler.test.js) — as strict as production.
// Run: node catalog/pricing-pair-handler.test.js
const assert = require('assert');
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'x'.repeat(32);
const { editCatalogCore } = require('./edit-catalog-handler');
const { validateSource } = require('./source-store');
const { buildSourceFromCode } = require('../tools/seed-source-store');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('pricing-pair-handler: FAILED — exited without completing'); process.exitCode = 1; } });

const T0 = '2026-11-08T10:00:00.000000Z';
const T1 = '2026-11-08T11:00:00.000000Z';
const clone = (o) => JSON.parse(JSON.stringify(o));

// A per-document Firestore stub as strict as production (codex S1a r3): every document has its own data and revision; a write
// batch checks EVERY precondition first — update needs the document (NOT_FOUND 5) and, when given, its revision
// (FAILED_PRECONDITION 9); create needs it absent (ALREADY_EXISTS 6) — and then applies all of it or none. Updates merge fields;
// creates persist their data (the id high-water mark included). The draft lives at restaurants/{rid}/meta/source (a draft
// write must be conditional); the live version is built by the production builder from the seeded source. `race` runs once,
// right after a read of the named path — a concurrent writer landing between the handler's read and its commit.
function stub(rid, sourceDoc, liveSource = null, { docs: extra = {}, race = {} } = {}) {
  const SRC = `restaurants/${rid}/meta/source`;
  const docs = new Map([[SRC, { data: clone(sourceDoc), updateTime: T0 }], [`restaurants/${rid}/meta/active_version`, { data: { version: 'v-live' }, updateTime: T0 }]]);
  for (const [p, d] of Object.entries(extra)) docs.set(p, { data: clone(d), updateTime: T0 });
  const state = { docs, writes: [], get source() { return docs.get(SRC); } };
  const live = liveSource || buildSourceFromCode(rid);   // the published version (a renamed one where a cell says so)
  const fail = (code, m) => { const e = new Error(m); e.code = code; return e; };
  let seq = 0;
  const commit = async (ops) => {
    for (const op of ops) {
      const cur = docs.get(op.path);
      if (op.kind === 'create') { if (cur) throw fail(6, `ALREADY_EXISTS ${op.path}`); continue; }
      if (!cur) throw fail(5, `NOT_FOUND ${op.path}`);
      if (op.path === SRC && !(op.pre && op.pre.lastUpdateTime !== undefined)) throw fail(9, 'FAILED_PRECONDITION: an unconditional draft write');
      if (op.pre && op.pre.lastUpdateTime !== undefined && op.pre.lastUpdateTime !== cur.updateTime) throw fail(9, `FAILED_PRECONDITION ${op.path}`);
    }
    const rev = T1.replace(/0{6}Z$/, `${String(seq++).padStart(6, '0')}Z`);   // a FRESH revision per commit, shared by its writes (first = T1)
    for (const op of ops) {
      const cur = docs.get(op.path);
      docs.set(op.path, { data: op.kind === 'create' ? clone(op.data) : { ...cur.data, ...clone(op.data) }, updateTime: rev });
      state.writes.push(op.path);
    }
    return ops.map(() => ({ writeTime: rev }));
  };
  const doc = (path) => ({
    path,
    get: async () => {
      const d = docs.get(path);
      const snap = d ? { exists: true, data: () => clone(d.data), updateTime: d.updateTime } : { exists: false, data: () => undefined, updateTime: undefined };
      if (race[path]) { const r = race[path]; delete race[path]; r(docs); }
      return snap;
    },
    update: async (data, pre) => (await commit([{ kind: 'update', path, data, pre }]))[0],
    create: async (data) => (await commit([{ kind: 'create', path, data }]))[0],
  });
  return {
    state,
    readActiveBuilt: async () => {
      const inputs = require('./source-store').sourceToBuildInputs(live);
      const built = require('./form-menu-source').buildCatalogV2(rid, { formData: inputs.formData, priceTable: inputs.priceTable, keyMode: inputs.keyMode });
      return { built: { ...built, extras: inputs.extras }, versionId: 'v-live', extraRecords: built.extras };
    },
    doc,
    collection: (c) => ({ doc: (d) => ({ collection: (c2) => ({ doc: (d2) => doc(`${c}/${d}/${c2}/${d2}`) }) }) }),
    batch: () => { const ops = []; return { update: (ref, data, pre) => { ops.push({ kind: 'update', path: ref.path, data, pre }); }, create: (ref, data) => { ops.push({ kind: 'create', path: ref.path, data }); }, commit: () => commit(ops) }; },
  };
}
const allow = async () => ({ ok: true, uid: 'u_owner', role: 'owner', actor: 'o@x.hn' });
// the add-product I/O (catalog/add-product-io.js shape): the profile's mode, the id high-water mark, and the identity registry's
// key rows — RETIRED holds the names used before; an unknown key mode throws exactly as production does
const RETIRED = new Set();
const RESERVED_IO = { doc: undefined, fail: false, reads: 0 }; const PUBLISH_THROWS = { err: null };   // S1c (codex r1 P2-2): the activation's typed refusals   // S1c: the reserved-key set the io reads
const addProductOf = (db, mode) => ({
  readKeyMode: async () => mode,
  hwmRef: (rid) => (db ? db.doc(`restaurants/${rid}/meta/display_id_hwm`) : { path: null, get: async () => ({ exists: false, data: () => undefined }) }),   // the production path (add-product-io hwmRefOf)
  registryKeysTaken: async (_rid, keys, keyMode) => {
    if (keyMode !== 'name' && keyMode !== 'id') throw new Error(`registryKeysTaken: unknown key mode ${JSON.stringify(keyMode)}`);
    return new Set([...new Set(keys)].filter((k) => RETIRED.has(k)));
  },
  syncKds: async () => ({ pending: false, written: false, reason: 'superseded' }),   // production's shape when another publish won
  readReservedKeys: async () => { RESERVED_IO.reads += 1; if (RESERVED_IO.fail) throw new Error('UNAVAILABLE'); return require('./reserved-keys').reservedKeySet(RESERVED_IO.doc); },   // S1c: production's shape (add-product-io)
});
const save = (db, rid, source, mode = rid === 'la_musa' ? 'id' : 'name') => editCatalogCore({ db, authorize: allow, readActiveBuilt: db.readActiveBuilt, addProduct: addProductOf(db, mode) }, { restaurantId: rid, source, baseSourceUpdateTime: db.state.source.updateTime }, {});
const itemOf = (s, key) => s.items.find((i) => i.key === key);

const MODEL = { x_pizza: 'count_once', la_musa: 'qty' };   // the founders' pairs as data (r0 §1.1)
const populated = (src, rid) => { const s = clone(src); s.extras_model = MODEL[rid]; s.structure.weekend_policy = { authored: true }; return s; };
const brief = (r) => JSON.stringify(r && r.body).slice(0, 220);

(async () => {
  for (const RID of ['x_pizza', 'la_musa']) {
    // COMMIT B: the seed emits the full shape; the PRE-MIGRATION shape (a draft the founders loaded before the populate) is the seed without the two fields
    const full = buildSourceFromCode(RID); const seed = clone(full); delete seed.extras_model; delete seed.structure.weekend_policy; const pop = populated(seed, RID);
    assert.deepStrictEqual(pop, full, `premise ${RID}: populating the pre-migration shape gives exactly the seed`);

    // ── today, byte for byte: a restaurant with neither field ──
    {
      const db = stub(RID, seed);
      const r = await save(db, RID, clone(seed));
      assert.strictEqual(r.status, 200, `🔴 OWNED-LEGACY-SAVE ${RID}: a legacy draft over a legacy source saves (${brief(r)})`);
      const saved = db.state.source.data;
      assert.strictEqual('extras_model' in saved, false, `🔴 OWNED-LEGACY-SAVE ${RID}: no extras_model appears`);
      assert.strictEqual('weekend_policy' in saved.structure, false, `🔴 OWNED-LEGACY-SAVE ${RID}: no statement appears`);
      ok(`${RID}: neither field stored ⇒ the save is today's (nothing added)`);
    }

    // ── the founders' real case: a draft loaded BEFORE population, saved AFTER it (the active version is still legacy) ──
    {
      const db = stub(RID, pop, seed);
      const r = await save(db, RID, clone(seed));
      assert.strictEqual(r.status, 200, `🔴 OWNED-OLD-DRAFT ${RID}: a pre-population draft saves over the populated source (${brief(r)})`);
      const saved = db.state.source.data;
      assert.strictEqual(saved.extras_model, MODEL[RID], `🔴 OWNED-OLD-DRAFT ${RID}: the stored extras_model is restored`);
      assert.deepStrictEqual(saved.structure.weekend_policy, { authored: true }, `🔴 OWNED-OLD-DRAFT ${RID}: the stored statement is restored`);
      assert.strictEqual(r.body.source.extras_model, MODEL[RID], 'the canonical saved source comes back with the model');
      assert.deepStrictEqual(r.body.source.structure.weekend_policy, { authored: true }, 'and with the statement');
      assert.strictEqual('weekend_only_cats' in saved.structure, 'weekend_only_cats' in seed.structure, `🔴 OWNED-CATS-UNTOUCHED ${RID}: the weekend list is neither added nor dropped`);
      assert.doesNotThrow(() => validateSource(saved, RID));
      ok(`${RID}: a draft loaded before the migration saves with the stored model and statement restored; weekend_only_cats untouched`);
    }

    // ── an echo of the stored values ──
    {
      const db = stub(RID, pop, seed);
      const r = await save(db, RID, clone(pop));
      assert.strictEqual(r.status, 200, `🔴 OWNED-ECHO ${RID}: echoing the stored values saves (${brief(r)})`);
      assert.strictEqual(db.state.source.data.extras_model, MODEL[RID]);
      assert.deepStrictEqual(db.state.source.data.structure.weekend_policy, { authored: true });
      ok(`${RID}: an echo of both saves`);
    }

    // ── refused, nothing written ──
    const refused = async (label, stored, draft, error) => {
      const db = stub(RID, stored, seed);
      const r = await save(db, RID, draft);
      assert.strictEqual(r.status, 409, `🔴 ${label} ${RID}: refused (${r.status} ${brief(r)})`);
      assert.strictEqual(r.body.error, error, `🔴 ${label} ${RID}: with its own code`);
      assert.strictEqual(db.state.writes.length, 0, `🔴 ${label} ${RID}: nothing written`);
    };
    const other = MODEL[RID] === 'qty' ? 'count_once' : 'qty';
    await refused('OWNED-MODEL-CHANGE', pop, { ...clone(pop), extras_model: other }, 'extras_model_server_owned');
    await refused('OWNED-MODEL-ADD', seed, { ...clone(seed), extras_model: MODEL[RID] }, 'extras_model_server_owned');
    const withPolicy = (src, v) => { const s = clone(src); s.structure.weekend_policy = v; return s; };
    await refused('OWNED-STATEMENT-FALSE', pop, withPolicy(pop, { authored: false }), 'weekend_policy_server_owned');
    await refused('OWNED-STATEMENT-KEYS', pop, withPolicy(pop, { authored: true, keys: ['x'] }), 'weekend_policy_server_owned');
    await refused('OWNED-STATEMENT-NULL', pop, withPolicy(pop, null), 'weekend_policy_server_owned');
    await refused('OWNED-STATEMENT-ADD', seed, withPolicy(seed, { authored: true }), 'weekend_policy_server_owned');
    ok(`${RID}: a draft that changes or adds the model, or changes / removes / adds the statement, is refused 409 and writes nothing`);
  }
  FINISHED = true;
  console.log(`\npricing-pair-handler: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
